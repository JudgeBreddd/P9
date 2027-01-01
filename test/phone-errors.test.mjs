// The phone's /next sends its own uncaught errors to the daemon, which writes one
// P9_PHONE_ERROR line each to its journal (stderr). Threat model row O128. The real phone page through the real remote
// listener; the errors are raised in the page itself.
import test from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from '@playwright/test';
import { remoteDaemon, passkeyDevice, enrollDevice } from './helpers.mjs';
import { setup } from './next-phone-shared.mjs';
import { createPhoneErrors } from '../apps/server/phone-errors.mjs';
import { phoneReturn } from '../apps/web/src/next/phone-return.mjs';

async function signedInPage(browser, server, name) {
  const device = await passkeyDevice(browser, server, name);
  const session = await enrollDevice(server, device);
  await device.context.addCookies([{ name: 'p9s', value: session.token, url: server.origin, httpOnly: true, secure: true, sameSite: 'Strict' }]);
  await device.page.goto(server.origin + '/next/');
  // The dev space has no network, so Chromium thinks it is offline: the CDP conditions set navigator.onLine (see phone.test).
  const cdp = await device.context.newCDPSession(device.page);
  const setOffline = async (offline) => {
    await device.context.setOffline(offline);
    await cdp.send('Network.emulateNetworkConditions', { offline, latency: 1, downloadThroughput: -1, uploadThroughput: -1 });
  };
  await setOffline(false);
  await device.page.evaluate((csrf) => sessionStorage.setItem('p9-csrf', csrf), session.csrf);
  await device.page.reload();
  return { ...device, session, setOffline };
}

test('O128: the phone sends the structure of its uncaught errors, rejections and failed loads to the journal, never their text; offline ones later; capped, authed, one line each', { timeout: 120000 }, async (t) => {
  const server = await remoteDaemon(t);
  let journal = '';
  server.child.stderr.on('data', (chunk) => { journal += chunk; });
  // The daemon writes its line before it answers, but the line comes over the stderr pipe and the answer over the socket:
  // the test can hold the 204 before the line (CI job 133954343975). So a read after a POST waits for the line, and only
  // complete lines count (a chunk can end mid-line).
  const lines = (device, match = () => true) => journal.split('\n').slice(0, -1).filter((line) => line.startsWith('P9_PHONE_ERROR '))
    .map((line) => JSON.parse(line.slice(15))).filter((line) => line.device === device && match(line));
  const until = async (check, what) => { for (let i = 0; i < 100; i++) { if (check()) return; await new Promise((r) => setTimeout(r, 100)); } assert.fail(what + '\njournal: ' + journal.slice(-3000)); };
  const SECRET = /private draft words/;
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const phone = await signedInPage(browser, server, 'o128-phone');
  await phone.page.locator('[data-slot]').first().waitFor({ state: 'attached', timeout: 20000 }); // /next has drawn
  const device = phone.session.device;
  // A script of P9's own origin that throws, rejects with an Error and rejects with a plain string, each carrying
  // unquoted private text. The query keeps it off the service worker, so the test serves it.
  await phone.page.route('**/_astro/o128-throw.js?t=1', (route) => route.fulfill({ contentType: 'text/javascript', body: [
    "setTimeout(() => { throw new Error('o128 private draft words thrown'); });",
    "void Promise.reject(new Error('o128 private draft words rejected'));",
    "void Promise.reject('o128 private draft words plain');"].join('\n') }));

  // 1. A thrown error, two rejections and a script that fails to load: one line each, structure only.
  // The browser's own notice about a resize that waits a frame comes first, and is not reported.
  await phone.page.evaluate(() => new Promise((done) => {
    const box = document.body.appendChild(document.createElement('div')); let n = 0;
    const seen = new ResizeObserver(() => { if (n++ < 3) box.style.height = n * 10 + 'px'; });
    addEventListener('error', (e) => { if (e.message.startsWith('ResizeObserver loop')) { seen.disconnect(); box.remove(); done(); } });
    seen.observe(box);
  }));
  await phone.page.evaluate(() => {
    for (const src of ['/_astro/o128-throw.js?t=1', '/_astro/o128-missing.js']) { const script = document.createElement('script'); script.src = src; document.head.append(script); }
  });
  const thrownOf = (l) => l.kind === 'error' && l.name === 'Error', rejectedOf = (l) => l.kind === 'rejection' && l.name === 'Error';
  const plainOf = (l) => l.kind === 'rejection' && l.name === 'string', missingOf = (l) => l.kind === 'load' && l.file === '/_astro/o128-missing.js';
  await until(() => [thrownOf, rejectedOf, plainOf, missingOf].every((f) => lines(device, f).length), 'four lines');
  const [thrown, rejected, plain, missing] = [thrownOf, rejectedOf, plainOf, missingOf].map((f) => lines(device, f)[0]);
  const info = JSON.stringify({ thrown, rejected, plain, missing });
  for (const line of [thrown, rejected, plain, missing]) {
    assert.deepEqual(Object.keys(line).sort(), ['app', 'device', 'file', 'frames', 'kind', 'name', 'page', 'sw'], 'no text field ' + info);
    assert.equal(line.page, '/next/', info);
    assert.match(line.app, /\.js$/, 'the app build: its own file name ' + info);
    assert.ok(Array.isArray(line.frames) && line.frames.length <= 5, info);
  }
  for (const line of [thrown, rejected]) assert.match(line.frames[0] ?? '', /^\/_astro\/o128-throw\.js:\d+:\d+$/, 'the throwing frame, path and position ' + info);
  assert.deepEqual(plain.frames, [], 'a plain value has no stack ' + info);
  assert.equal(lines(device).length, 4, 'one line each');
  assert.doesNotMatch(journal, SECRET, 'no message text in the journal');

  // 1b. The service worker's own failure, raised inside the worker through its tell(): the page reports it as kind sw,
  // structure only.
  const worker = phone.context.serviceWorkers()[0] ?? await phone.context.waitForEvent('serviceworker', { timeout: 20000 });
  await phone.page.evaluate(() => navigator.serviceWorker.ready);
  await worker.evaluate(() => { const e = new TypeError('o128 private draft words sw'); tell(e); });
  await until(() => lines(device, (l) => l.kind === 'sw').length === 1, 'the service worker line');
  const swLine = lines(device, (l) => l.kind === 'sw')[0];
  assert.equal(swLine.name, 'TypeError', JSON.stringify(swLine));
  assert.match(swLine.sw, /\.js$/, 'the worker build ' + JSON.stringify(swLine));
  assert.doesNotMatch(journal, SECRET, 'no worker message text in the journal');

  // 2. Offline: the report waits on the phone as structure only, then goes once it is back online.
  // The tab holds the token of an older sign-in: the one kept at the last sign-in goes first.
  await phone.page.evaluate(() => { const real = Storage.prototype.getItem; Storage.prototype.getItem = function (key) { return this === sessionStorage && key === 'p9-csrf' ? 'an-older-sign-in' : real.call(this, key); }; });
  await phone.setOffline(true);
  await phone.page.evaluate(() => { setTimeout(() => { const e = new Error('o128 private draft words offline'); e.name = 'OfflineCheck'; throw e; }); });
  await phone.page.waitForTimeout(1500);
  const offlineOf = (l) => l.name === 'OfflineCheck';
  assert.equal(lines(device, offlineOf).length, 0, 'not sent while offline');
  const stored = await phone.page.evaluate(() => localStorage.getItem('p9-phone-errors') ?? '');
  assert.match(stored, /OfflineCheck/, 'kept on the phone');
  assert.doesNotMatch(stored, SECRET, 'the stored report has no message text');
  // The first send after reconnecting gets no answer (the network is not back yet at that instant: here the context is
  // online one step before the CDP conditions are): the phone keeps the report and tries again by itself.
  let refused = 0;
  await phone.context.route('**/phone-error', (route) => (refused++ ? route.fallback() : route.abort('internetdisconnected')));
  await phone.setOffline(false);
  await until(() => lines(device, offlineOf).length === 1, 'the offline report after reconnecting');
  assert.ok(refused >= 2, 'the first send after reconnecting failed, a later one went: ' + refused);
  await phone.page.waitForTimeout(500);
  assert.equal(lines(device, offlineOf).length, 1, 'sent once');
  assert.doesNotMatch(await phone.page.evaluate(() => localStorage.getItem('p9-phone-errors') ?? ''), /OfflineCheck/, 'cleared once sent');
  await phone.context.unroute('**/phone-error');

  // 3. The route itself (a second device, so its minute starts clean).
  const other = await signedInPage(browser, server, 'o128-other');
  const post = (body, session = other.session) => server.remote('/phone-error', { method: 'POST', session, body });
  // No session, and a wrong CSRF token, write nothing.
  const anon = await server.remote('/phone-error', { method: 'POST', body: { kind: 'error', name: 'AnonCheck' } });
  assert.equal(anon.status, 401, anon.text);
  const forged = await post({ kind: 'error', name: 'ForgedCheck' }, { token: other.session.token, csrf: 'x'.repeat(43) });
  assert.equal(forged.status, 403, forged.text);
  // A body over 4 KB is refused.
  const big = await post({ kind: 'error', name: 'BigCheck', pad: 'x'.repeat(5000) });
  assert.equal(big.status, 413, big.text);
  // A hand-made report: text fields, a name with ESC and a newline, a quoted page, foreign and wordy frames. Only fields
  // matching their pattern are written; the rest is dropped, so nothing of the text reaches the journal.
  const frames = ['/a.js:1:2', 'http://elsewhere/x.js:1:2', '/b private draft words:1:2', '/c.js:3', ...Array.from({ length: 7 }, (_, i) => `/d${i}.js:${i}:1`)];
  const odd = await post({ kind: 'odd', name: 'Bad\u001b[31m\nP9_READY', message: 'o128 private draft words', stack: 'Error: private draft words',
    page: '/phone/"private draft words"', file: '/x.js\nP9_READY', app: 'a b', sw: 'v1', frames });
  assert.equal(odd.status, 204, odd.text);
  await until(() => lines(other.session.device).length, 'the odd line');
  const [oddLine] = lines(other.session.device);
  assert.deepEqual(oddLine, { device: other.session.device, kind: 'error', name: 'other', page: '', file: '', app: '', sw: 'v1',
    frames: ['/a.js:1:2', '/d0.js:0:1', '/d1.js:1:1', '/d2.js:2:1', '/d3.js:3:1'] }, String(JSON.stringify(oddLine)));
  assert.ok(!journal.split('\n').some((line) => line.startsWith('P9_READY') && journal.indexOf(line) > journal.indexOf(other.session.device)), 'no forged line');
  // 12 quick reports: 10 lines in the minute (the odd one counted), then one dropped line and 429s.
  const statuses = [];
  for (let i = 0; i < 12; i++) statuses.push((await post({ kind: 'error', name: 'BurstCheck' })).status);
  // The dropped line is written after the 9 burst lines, down the same pipe: once it is here, they all are.
  const dropped = () => journal.split('\n').slice(0, -1).filter((line) => line.startsWith('P9_PHONE_ERRORS_DROPPED ') && line.includes(other.session.device));
  await until(() => dropped().length, 'the dropped line ' + JSON.stringify(statuses));
  assert.equal(lines(other.session.device, (l) => l.name === 'BurstCheck').length, 9, 'with the odd line, 10 lines in the minute ' + JSON.stringify(statuses));
  assert.equal(statuses.filter((s) => s === 429).length, 3, JSON.stringify(statuses));
  assert.equal(dropped().length, 1, 'one dropped line');
  assert.ok(!/AnonCheck|ForgedCheck|BigCheck/.test(journal), 'refused reports wrote nothing');
  assert.doesNotMatch(journal, SECRET, 'no message text anywhere in the journal');
  console.log('PASS O128 phone errors: 4 kinds plus a service worker failure as structure only, no text stored or sent, offline later, 401/403/413, patterns enforced, 10 a minute');
});

test('a return to P9 is one line of numbers: nothing else a phone sends is written, and returns and errors each have their own 10 a minute', () => {
  const lines = [], report = createPhoneErrors((line) => lines.push(line), () => 1000);
  const good = { kind: 'return', away: 64, dropped: false, answerMs: 412, drawnMs: 655, tries: 1, missed: 12 };
  assert.equal(report('phone-1', JSON.stringify({ ...good, title: 'private words', chat: 'c1' })).status, 204);
  assert.equal(lines.pop(), 'P9_PHONE_RETURN {"away":64,"dropped":false,"answerMs":412,"drawnMs":655,"tries":1,"missed":12}');
  assert.equal(report('phone-1', JSON.stringify({ kind: 'return', away: 'private words', dropped: 'private words', answerMs: -1, drawnMs: null, tries: 1.5, missed: ['private words'] })).status, 204);
  assert.equal(lines.pop(), 'P9_PHONE_RETURN {"away":null,"dropped":false,"answerMs":null,"drawnMs":null,"tries":null,"missed":null}');
  for (let i = 0; i < 9; i++) report('phone-1', JSON.stringify(good));
  assert.equal(lines.filter((l) => l.startsWith('P9_PHONE_RETURN ')).length, 8, '10 in the minute');
  assert.equal(report('phone-1', JSON.stringify(good)).status, 429);
  assert.equal(report('phone-1', JSON.stringify({ kind: 'error', name: 'Error' })).status, 204, 'an error still has its place');
  assert.ok(!lines.some((l) => l.startsWith('P9_PHONE_ERRORS_DROPPED')), 'no error was dropped, and no device is named');
});

test('the return timer: one line each, counted from the return or the dropped page\'s start; left before it was drawn gives null; no storage gives none', (t) => {
  const put = (k, value) => { const had = Object.getOwnPropertyDescriptor(globalThis, k); Object.defineProperty(globalThis, k, { value, configurable: true, writable: true }); t.after(() => had ? Object.defineProperty(globalThis, k, had) : delete globalThis[k]); };
  const kept = new Map(), frames = [], sent = [];
  put('localStorage', { getItem: (k) => kept.get(k) ?? null, setItem: (k, v) => kept.set(k, String(v)), removeItem: (k) => kept.delete(k) });
  put('requestAnimationFrame', (fn) => frames.push(fn)); put('setTimeout', (fn) => fn());
  let at = 0; put('performance', { now: () => at }); let date = 1_000_000; put('Date', { now: () => date });
  const paint = () => { for (const fn of frames.splice(0)) fn(); }, send = (n) => sent.push(n);
  const first = phoneReturn(send);
  first.asked(); first.answered(); first.caughtUp(5); first.drawn(); paint();
  assert.deepEqual(sent, [], 'a first open is no return');
  // Hidden for a minute: two tries, the first with no answer.
  first.hide(100); date += 60_000; at = 5000; first.show(103);
  first.asked(); at = 5400; first.asked(); first.drawn(); paint();
  assert.deepEqual(sent, [], 'not drawn before it has caught up');
  at = 5500; first.answered(); at = 5600; first.answered(); first.asked(); first.caughtUp(110); first.caughtUp(500); first.drawn(); at = 5700; first.drawn(); paint();
  assert.deepEqual(sent.splice(0), [{ away: 60, dropped: false, answerMs: 500, drawnMs: 700, tries: 2, missed: 7 }]);
  first.drawn(); paint(); assert.deepEqual(sent, [], 'one line');
  // Left again with nothing answered.
  first.hide(110); date += 3000; first.show(110); first.asked(); first.hide(110);
  assert.deepEqual(sent.splice(0), [{ away: 3, dropped: false, answerMs: null, drawnMs: null, tries: 1, missed: null }]);
  // The system drops the page; the new one counts from its own start, and from what the old one had read.
  date += 900_000; at = 800; const second = phoneReturn(send);
  second.asked(); second.answered(); second.caughtUp(840); at = 1200; second.drawn(); paint();
  assert.deepEqual(sent.splice(0), [{ away: 900, dropped: true, answerMs: 800, drawnMs: 1200, tries: 1, missed: 730 }]);
  put('localStorage', null);
  second.hide(1); second.show(1); second.asked(); second.answered(); second.caughtUp(2); second.drawn(); paint();
  assert.deepEqual(sent, []);
});

test('a phone coming back to /next writes one return line, for a short absence, one of 500 events or more, a first request with no answer, and a page opened anew', { timeout: 180000 }, async (t) => {
  const server = await remoteDaemon(t, { setup });
  let journal = ''; server.child.stderr.on('data', (chunk) => { journal += chunk; });
  const lines = () => journal.split('\n').slice(0, -1).filter((line) => line.startsWith('P9_PHONE_RETURN ')).map((line) => JSON.parse(line.slice(16)));
  const chat = (await server.desk('/chat', 'POST', { provider: 'claude' })).body.conversation;
  const say = async (text) => assert.equal((await server.desk('/chat/' + chat + '/prompt', 'POST', { text })).status, 202);
  await say('words before');
  const browser = await chromium.launch(); t.after(() => browser.close());
  const { page, context } = await signedInPage(browser, server, 'return-phone');
  const shown = (text) => page.getByText(text, { exact: true }).waitFor({ timeout: 30000 });
  await shown('echo:words before');
  const next = async (what) => { const n = seen; for (let i = 0; i < 300 && lines().length <= n; i++) await new Promise((r) => setTimeout(r, 100)); assert.equal(lines().length, n + 1, 'one line for ' + what + '\n' + journal.slice(-2000)); seen = n + 1; return lines()[n]; };
  let seen = 0;
  // signedInPage opened the page twice, which is a return of its own.
  const reload = await next('the reload'); assert.equal(reload.dropped, true, JSON.stringify(reload));
  // The page as the phone's system leaves it: hidden, with no network until it is shown again.
  const hidden = (on) => page.evaluate((v) => { Object.defineProperty(document, 'hidden', { value: v, configurable: true }); document.dispatchEvent(new Event('visibilitychange')); }, on);
  const away = async () => { await hidden(true); await context.route('**/chat/events**', (route) => route.abort()); };
  const back = async () => { await context.unroute('**/chat/events**'); await hidden(false); };
  const whole = (line, what) => {
    assert.deepEqual(Object.keys(line), ['away', 'dropped', 'answerMs', 'drawnMs', 'tries', 'missed'], what);
    for (const k of ['away', 'answerMs', 'drawnMs', 'tries', 'missed']) assert.ok(Number.isSafeInteger(line[k]), what + ': ' + JSON.stringify(line));
    assert.ok(line.drawnMs >= line.answerMs && line.tries >= 1, what + ': ' + JSON.stringify(line));
    console.log('RETURN ' + what + ' ' + JSON.stringify(line));
  };
  await away(); await say('words while away'); await page.waitForTimeout(3000); await back();
  await shown('echo:words while away');
  const short = await next('a short absence'); whole(short, 'short');
  assert.ok(!short.dropped && short.away >= 2 && short.missed > 0 && short.missed < 500, JSON.stringify(short));
  await away(); await say('tool flood 600');
  for (let i = 0; i < 300; i++) { if ((await server.desk('/chat')).body.conversations.find((c) => c.id === chat)?.state === 'idle') break; await page.waitForTimeout(100); }
  await say('words after many'); await page.waitForTimeout(2000); await back();
  await shown('echo:words after many');
  const long = await next('500 events or more'); whole(long, 'long');
  assert.ok(!long.dropped && long.missed >= 500, JSON.stringify(long));
  // The first requests on return fail, the open chat's own and the live poll's: the next poll is the second try.
  await away(); await say('words behind a failure'); await page.waitForTimeout(1000);
  await context.unroute('**/chat/events**');
  const failed = new Set(); await context.route('**/chat/events**', (route) => { const own = route.request().url().includes('only='); if (failed.has(own)) return route.fallback(); failed.add(own); return route.abort(); });
  await hidden(false);
  await shown('echo:words behind a failure');
  const second = await next('failed first requests'); whole(second, 'failed');
  assert.ok(second.tries >= 2 && second.answerMs >= 500, JSON.stringify(second));
  await context.unroute('**/chat/events**');
  await hidden(true); await say('words before the reopen'); await page.reload();
  await shown('echo:words before the reopen');
  const anew = await next('a page opened anew'); whole(anew, 'dropped');
  assert.equal(anew.dropped, true);
  // Offline: an error waits on the phone, and 25 returns left before they were drawn do not push it out.
  await context.route('**/phone-error', (route) => route.abort());
  await page.evaluate(() => { setTimeout(() => { const e = new Error('words'); e.name = 'WaitingCheck'; throw e; }); });
  const waiting = () => page.evaluate(() => JSON.parse(localStorage.getItem('p9-phone-errors') ?? '[]').map((r) => r.name ?? r.kind));
  for (let i = 0; i < 100 && !(await waiting()).length; i++) await page.waitForTimeout(50);
  for (let i = 0; i < 25; i++) { await hidden(true); await hidden(false); }
  await page.waitForTimeout(500);
  const left = await waiting();
  assert.ok(left.includes('WaitingCheck') && left.length === 10, JSON.stringify(left));
  assert.doesNotMatch(journal, /words|return-phone/, 'no text and no device name');
});
