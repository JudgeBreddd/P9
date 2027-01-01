// S1: the login page's Enroll button waits for its request. Two quick taps asked the desktop for two approvals; a refusal must leave it usable.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { chromium } from '@playwright/test';
import { createAuth } from '../apps/server/auth.mjs';
import { openLedger } from '../apps/server/ledger.mjs';
import { remoteDaemon as start, passkeyDevice as device, createPasskey, enrollDevice } from './helpers.mjs';

test('S1: the Enroll button is off while its request waits and back on after a refusal', { timeout: 60000 }, async (t) => {
  const server = await start(t);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const { page } = await device(browser, server, 'phone-s1');
  let hits = 0, release;
  const gate = new Promise((resolve) => { release = resolve; });
  await page.route('**/auth/enroll', async (route) => { hits++; await gate; await route.fulfill({ status: 403, contentType: 'application/json', body: '{"error":"refused"}' }); });
  await page.goto(server.origin + '/login');
  await page.fill('#name', 'phone-s1');
  await page.evaluate(() => { const button = document.getElementById('enroll'); button.click(); button.click(); });
  await new Promise((resolve) => setTimeout(resolve, 500));
  assert.equal(hits, 1, 'two taps sent one request');
  assert.equal(await page.locator('#enroll').isDisabled(), true, 'disabled while the request waits');
  release();
  await page.waitForFunction(() => document.getElementById('status').textContent.startsWith('Refused'), null, { timeout: 10000 });
  assert.equal(await page.locator('#enroll').isDisabled(), false, 'usable again after the refusal');
});

// O149: at 390 px wide the Device name box ran past the right edge (an input's width counts only its content, a button's counts
// its padding and border too). Every field and button on the login page stays inside the screen.
test('O149: the login page fields and buttons fit a 390 px wide phone screen', { timeout: 60000 }, async (t) => {
  const server = await start(t);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await (await browser.newContext({ viewport: { width: 390, height: 844 } })).newPage();
  await page.goto(server.origin + '/login');
  const edges = await page.evaluate(() => ({ width: document.documentElement.clientWidth,
    right: Object.fromEntries(['login', 'name', 'enroll'].map((id) => [id, document.getElementById(id).getBoundingClientRect().right])) }));
  const png = await page.screenshot({ type: 'png' });
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT o149-login-390 ' + png.toString('base64'));
  for (const [id, right] of Object.entries(edges.right)) assert.ok(right <= edges.width, `#${id} ends at ${right} px, past the ${edges.width} px screen`);
  assert.equal(edges.right.name, edges.right.enroll, 'the Device name box ends where the button under it ends');
});

// A phone set up before the tailnet sign-in has its passkey under the machine's own name. The page asks for the other
// passkey only on a fresh tap (iOS may refuse a second sheet without one) and remembers it for the next sign-in.
test('login asks for the older passkey on the next tap and remembers it', { timeout: 60000 }, async (t) => {
  const server = await start(t);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.addInitScript(() => { navigator.credentials.get = async () => null; });
  const asked = [];
  await page.route('**/auth/login/options', async (route) => {
    asked.push(route.request().postDataJSON());
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ options: { challenge: 'AAAA', rpId: 'x' }, legacyAvailable: true }) });
  });
  await page.goto(server.origin + '/login');
  const tap = async (n) => {
    await page.click('#login');
    await page.waitForFunction((count) => document.getElementById('status').textContent.startsWith('Cancelled'), null, { timeout: 10000 });
    assert.equal(asked.length, n, 'one passkey sheet per tap');
  };
  await tap(1);
  assert.deepEqual(asked[0], {});
  assert.match(await page.textContent('#status'), /older passkey/);
  await tap(2);
  assert.deepEqual(asked[1], { legacy: true });
  await page.reload();
  await page.evaluate(() => localStorage.setItem('p9-passkey-legacy', '1'));
  await tap(3);
  assert.deepEqual(asked[2], { legacy: true }, 'the passkey that worked last is asked for first');
});

test('a refused older passkey and a new enrollment both send the next login back to the newer passkey', { timeout: 60000 }, async (t) => {
  const server = await start(t);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.addInitScript(() => {
    const buf = () => new Uint8Array([1]).buffer;
    const fake = (response) => ({ id: 'AQ', rawId: buf(), type: 'public-key', response, getClientExtensionResults: () => ({}) });
    navigator.credentials.get = async () => fake({ clientDataJSON: buf(), authenticatorData: buf(), signature: buf(), userHandle: null });
    navigator.credentials.create = async () => fake({ clientDataJSON: buf(), attestationObject: buf(), getTransports: () => [] });
  });
  const json = (body, status = 200) => ({ status, contentType: 'application/json', body: JSON.stringify(body) });
  const options = { challenge: 'AAAA', rpId: 'x', user: { id: 'AQ', name: 'p', displayName: 'p' } };
  await page.route('**/auth/login/options', (route) => route.fulfill(json({ options, legacyAvailable: true })));
  await page.route('**/auth/login/verify', (route) => route.fulfill(json({ error: 'login-refused' }, 403)));
  await page.goto(server.origin + '/login');
  const flag = () => page.evaluate(() => localStorage.getItem('p9-passkey-legacy'));

  await page.evaluate(() => localStorage.setItem('p9-passkey-legacy', '1'));
  await page.click('#login');
  await page.waitForFunction(() => document.getElementById('status').textContent.startsWith('Refused'), null, { timeout: 10000 });
  assert.match(await page.textContent('#status'), /newer passkey/);
  assert.equal(await flag(), '0');

  await page.evaluate(() => localStorage.setItem('p9-passkey-legacy', '1'));
  await page.route('**/auth/enroll', (route) => route.fulfill(json({ enrollment: 'e1', code: '123456' }, 201)));
  await page.route('**/auth/enroll/e1/options', (route) => route.fulfill(json({ options })));
  await page.route('**/auth/enroll/e1/verify', (route) => route.fulfill(json({ csrf: 'c' })));
  await page.route('**/next/**', (route) => route.fulfill({ status: 200, contentType: 'text/html', body: '<p>next</p>' }));
  await page.click('#enroll');
  await page.waitForURL('**/next/**', { timeout: 10000 });
  assert.equal(await flag(), null, 'enrolled again: the newer passkey is asked for first');
});

// Only the page that asked can finish: it sent its secret's hash with the ask.
test('a join is finished by the secret of the page that asked, not by its id alone; the login page sends both, and one that sends no hash joins as before', { timeout: 90000 }, async (t) => {
  const server = await start(t);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const dev = await device(browser, server, 'phone-secret'), secret = 'the page that asked', hash = createHash('sha256').update(secret).digest('base64url');
  const post = (route, body) => server.remote(route, { method: 'POST', body }), approve = async (id) => assert.equal((await server.desk('/devices/enrollments/' + id + '/approve', 'POST')).status, 200);
  assert.equal((await post('/auth/enroll', { name: 'phone-secret', secret })).status, 400);
  for (const bad of ['', 'x', hash + 'x', null, 1]) assert.equal((await post('/auth/enroll', { name: 'phone-secret', hash: bad })).status, 400, String(bad));
  const asked = await post('/auth/enroll', { name: 'phone-secret', hash }), id = asked.body.enrollment, at = '/auth/enroll/' + id;
  assert.equal(asked.status, 201, asked.text);
  await approve(id);
  const wrong = [undefined, {}, { secret: 'another page' }, { secret: hash }, { secret: [secret] }];
  for (const body of wrong) assert.deepEqual([(await post(at + '/options', body)).status, (await post(at + '/options', body)).body.error], [403, 'approval-required'], JSON.stringify(body));
  const other = (await post('/auth/enroll', { name: 'phone-two', hash: createHash('sha256').update('page two').digest('base64url') })).body.enrollment;
  assert.equal((await post(at + '/options', { secret: 'page two' })).status, 403, 'another request');
  assert.equal((await server.desk('/devices/enrollments/' + other + '/refuse', 'POST')).status, 200);
  assert.ok((await server.desk('/devices')).text.includes('enroll-wrong-secret'), 'the audit does not say it');
  // None of them used it up: the page that asked still gets its one set of options, and then finishes.
  const options = await post(at + '/options', { secret });
  assert.equal(options.status, 200, options.text);
  const passkey = await createPasskey(dev.page, options.body.options);
  for (const body of wrong.slice(1)) assert.equal((await post(at + '/verify', { ...passkey, ...body })).status, 403, JSON.stringify(body));
  const listed = (await server.desk('/devices')).text;
  assert.ok(listed.includes(id)); assert.ok(!listed.includes(hash) && !listed.includes(secret), 'the device list shows it');
  assert.equal((await post(at + '/verify', { ...passkey, secret })).status, 201);
  const after = (await server.desk('/devices')).text;
  assert.ok(after.includes('enrolled') && !after.includes(hash) && !after.includes(secret), 'the audit shows it');
  // The login page itself.
  const real = await device(browser, server, 'phone-page'), sent = [];
  real.page.on('request', (r) => { if (/\/auth\/enroll/.test(r.url())) sent.push([new URL(r.url()).pathname.split('/').at(-1), r.postDataJSON()]); });
  await real.page.goto(server.origin + '/login');
  await real.page.fill('#name', 'phone-page'); await real.page.click('#enroll');
  await real.page.waitForFunction(() => /^\d{6}$/.test(document.getElementById('code').textContent));
  await approve((await server.desk('/devices')).body.enrollments.find((e) => e.name === 'phone-page').id);
  await real.page.waitForURL('**/next/**', { timeout: 20000 });
  const [ask, ...rest] = sent, kept = rest[0][1].secret;
  assert.deepEqual(Object.keys(ask[1]).sort(), ['hash', 'name']);
  assert.match(kept, /^[\w-]{43}$/);
  assert.equal(createHash('sha256').update(kept).digest('base64url'), ask[1].hash);
  assert.ok(rest.every(([, body]) => body.secret === kept)); assert.equal(rest.at(-1)[0], 'verify');
  // A login page from before this sends no hash.
  const older = await device(browser, server, 'phone-older');
  await enrollDevice(server, older);
});

// Back a version and forward again with joins open: that P9 writes its rows with no column names, and reads these.
test('joins open while P9 goes back a version and forward again: the secret still counts, and one that P9 took joins by its id', async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), 'p9-join-')); t.after(() => rm(dir, { recursive: true, force: true }));
  const ledger = openLedger(path.join(dir, 'ledger.db')); t.after(() => ledger.db.close());
  const open = () => createAuth({ ledger, rpID: 'p9.localhost', origin: 'http://app.p9.localhost' });
  const mine = open().request({ name: 'phone', hash: createHash('sha256').update('mine').digest('base64url') }).enrollment, theirs = randomUUID();
  ledger.db.prepare("INSERT INTO enrollments VALUES (?, ?, ?, 'pending', NULL, ?, ?, NULL)").run(theirs, 'older', '123456', randomUUID(), Date.now());
  const auth = open();
  for (const id of [mine, theirs]) assert.equal(auth.approve(id).status, 200);
  assert.equal((await auth.enrollOptions(mine, {})).status, 403);
  assert.equal((await auth.enrollOptions(mine, { secret: 'mine' })).status, 200);
  assert.equal((await auth.enrollOptions(theirs, {})).status, 200);
});

// A phone that wakes may have no network for a moment: the page goes on asking.
test('the login page still joins after one of its requests gets no answer while it waits for approval', { timeout: 60000 }, async (t) => {
  const server = await start(t);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const { page } = await device(browser, server, 'phone-wakes');
  let asked = 0;
  await page.route('**/auth/enroll/*/options', (route) => (++asked === 2 ? route.abort() : route.fallback()));
  await page.goto(server.origin + '/login');
  await page.fill('#name', 'phone-wakes'); await page.click('#enroll');
  for (const end = Date.now() + 15000; asked < 2; await page.waitForTimeout(100)) assert.ok(Date.now() < end, 'it asked ' + asked + ' times');
  const { id } = (await server.desk('/devices')).body.enrollments.find((e) => e.name === 'phone-wakes');
  assert.equal((await server.desk('/devices/enrollments/' + id + '/approve', 'POST')).status, 200);
  await page.waitForURL('**/next/**', { timeout: 20000 });
});
