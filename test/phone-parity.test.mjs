// The old phone's kept send: a send on its way or with no answer is its own record over the box, with Send again
// and Take back. /next keeps a send in its stored queue instead; these stay until that choice is made, then go with /phone/.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import crypto from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { chromium } from '@playwright/test';
import { remoteDaemon, passkeyDevice, enrollDevice, root } from './helpers.mjs';

// The dev space keeps no files: the picture goes out in the log as "P9_SHOT <name> <base64>" (not on GitHub).
const shot = async (page, name) => { const png = await page.screenshot({ animations: 'disabled' }); /* a sheet's slide-in is finished first */ if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT ' + name + ' ' + png.toString('base64')); };
async function setup(paths) {
  await mkdir(path.join(paths.workspace, 'hub'), { recursive: true });
  await mkdir(path.join(paths.workspace, 'proj', 'sub'), { recursive: true });
  await writeFile(path.join(paths.workspace, 'hub', 'registry.json'), JSON.stringify({ scripts: [], apps: [], pages: [] }));
  await writeFile(path.join(paths.directory, 'settings.json'), JSON.stringify({ registry: 'hub/registry.json', hub: 'hub', server_host: 'test-server' }));
  return { args: ['--settings', path.join(paths.directory, 'settings.json')] };
}
// The dev space has no network, so Chromium reports navigator.onLine false: the page is told it is online.
async function phoneOn(t) {
  const server = await remoteDaemon(t, { setup, args: ['--acp-override', path.join(root, 'test/fake-acp-agent.mjs')] });
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const device = await passkeyDevice(browser, server, 'phone-parity');
  const session = await enrollDevice(server, device);
  await device.context.addCookies([{ name: 'p9s', value: session.token, url: server.origin, httpOnly: true, secure: true, sameSite: 'Strict' }]);
  await device.context.addInitScript(() => Object.defineProperty(navigator, 'onLine', { get: () => true, configurable: true }));
  await device.page.goto(server.origin + '/phone/');
  await device.page.evaluate((csrf) => sessionStorage.setItem('p9-csrf', csrf), session.csrf);
  await device.page.reload();
  await device.page.setViewportSize({ width: 390, height: 844 });
  return { ...device, server, session };
}
// New chat is the Chats list's + (c1's shell): from a chat, back to the list first. Waits for the chat this tap made to
// be shown, not just any change: straight after a reload the page is still choosing its first chat, and a chat made
// then is a stub, drawn (with its mode) once its history is in.
async function newChat(page, agent, made201 = () => {}, folder = '') {
  const made = page.waitForResponse((response) => new URL(response.url()).pathname === '/chat' && response.request().method() === 'POST' && response.status() === 201, { timeout: 10000 });
  if (await page.isVisible('[data-bar="chat"] [data-back]')) await page.click('[data-bar="chat"] [data-back]');
  await page.click('#newChat');
  await page.click(`#sheet[open] [data-new="${agent}"]`);
  const id = String((await (await made).json()).conversation);
  made201();
  // Shown = the chat screen's link (set as it is drawn); the hidden select alone also names the newest chat on the list.
  await page.waitForFunction((id) => location.hash === '#chat=' + id && document.querySelector('#conversation').value === id && !document.querySelector('#events').textContent.includes('Loading'), id, { timeout: 10000 });
  if (folder) {
    await page.locator('[data-chat-folder]').click();
    let at = ''; for (const part of folder.split('/')) { at = [at, part].filter(Boolean).join('/'); await page.locator('[data-chat-folder-at="' + at + '"]').click(); }
    await page.locator('[data-chat-folder-select]').click();
    await page.waitForFunction((id) => location.hash.startsWith('#chat=') && location.hash !== '#chat=' + id, id, { timeout: 10000 });
    // The folder's chat replaces the first one (phone.ts: a new chat, then the hash, then its read): shown as above, not just named.
    const next = decodeURIComponent((await page.evaluate(() => location.hash)).slice(6));
    await page.waitForFunction((id) => document.querySelector('#conversation').value === id && !document.querySelector('#events').textContent.includes('Loading') && !document.querySelector('#sheet').open, next, { timeout: 10000 });
    return next;
  }
  return id;
}
const send = async (page, text) => { await page.fill('#prompt', text); await page.click('#composer button[type="submit"]'); };
// P4: a mode is picked as a thumb does it, from the pill's sheet.
// O262: a send with no answer yet is shown over the box (#sending), apart from it; Send again goes from there.
const pendingSend = (page, text) => page.waitForFunction((w) => { const el = document.querySelector('#sending'); return !el.hidden && el.textContent.includes(w); }, text, { timeout: 10000 });
const sendSettled = (page) => page.waitForFunction(() => document.querySelector('#sending').hidden, null, { timeout: 15000 });
const sendLabel = (page, text) => page.waitForFunction((want) => document.querySelector('#composer button[type="submit"]').textContent === want, text, { timeout: 15000 });
const said = (page, text) => page.waitForFunction((want) => [...document.querySelectorAll('#events .md')].some((el) => el.textContent.includes(want)), text, { timeout: 15000 });
// A deliberate tap on the composer's Stop. The phone ignores a tap within 700 ms of Send turning into Stop (it was a second
// tap meant for Send; next-live's waiting-message test covers it on /next), and here the swap is the send a moment ago: the tap comes after it.
const stopTap = async (page) => { await sendLabel(page, 'Stop'); await page.waitForTimeout(800); await page.click('#composer button[type="submit"]'); };
test('O55 round 2: a send that never gets its answer lets go at the deadline, keeps it apart from the box, and the retry sends it once', { timeout: 180000 }, async (t) => {
  const { page } = await phoneOn(t);
  await newChat(page, 'claude');
  // The daemon gets the first send and runs it, but its answer is held past the phone's deadline (the connection stays open).
  let release; const held = new Promise((resolve) => { release = resolve; });
  t.after(release);
  let first = true; const ops = [];
  page.on('request', (request) => { if (request.url().endsWith('/prompt')) ops.push(request.headers()['x-p9-op']); });
  await page.route((url) => url.pathname.endsWith('/prompt'), async (route) => {
    if (!first) return route.continue();
    first = false;
    // (route.fetch cannot resolve the .localhost name, so it goes to the loopback address with the page's own Host.)
    const request = route.request(), real = await route.fetch({ url: request.url().replace('app.p9.localhost', '127.0.0.1'), headers: { ...request.headers(), host: new URL(request.url()).host } });
    await held; await route.fulfill({ response: real }).catch(() => {});
  });
  await page.fill('#prompt', 'stalled once');
  await page.click('#composer button[type="submit"]');
  // Not before the deadline: the box is shut to a second tap meanwhile, and the send is kept over the box (O262), the box empty.
  await page.waitForFunction(() => !document.querySelector('#composerNote').hidden, null, { timeout: 60000 });
  assert.match(await page.textContent('#composerNote'), /Not sent yet/);
  await pendingSend(page, 'stalled once');
  assert.equal(await page.inputValue('#prompt'), '', 'the box is the next message');
  // The guard has let go: the same send again is the same operation, so the daemon replays what it already did.
  await page.click('#composer button[type="submit"]');
  await sendSettled(page);
  await page.waitForFunction(() => [...document.querySelectorAll('#events article[data-kind="agent"]')].some((el) => el.textContent.includes('stalled once')), null, { timeout: 15000 });
  await page.waitForTimeout(2000);
  release();
  const count = (kind) => page.evaluate((k) => [...document.querySelectorAll('#events article[data-kind="' + k + '"]')].reduce((sum, el) => sum + el.textContent.split('stalled once').length - 1, 0), kind);
  t.diagnostic('O55r2 ops: ' + ops.join(','));
  assert.equal(ops.length, 2, 'two posts');
  assert.equal(ops[0], ops[1], 'the retry reuses the operation ID');
  assert.equal(await count('user'), 1, 'the message shows once');
  assert.equal(await count('agent'), 1, 'one reply');
});

// O262: the box is only the next message. A send on its way, or with no answer, is its own record (its body, files and operation ID),
// shown over the box; nothing is ever cut out of the box, and Send again is that record, whatever was typed or attached since.
const lostAnswer = async (page) => { // the daemon gets the first send and runs it; its answer is lost on the way back
  let first = true;
  await page.route((url) => url.pathname.endsWith('/prompt'), async (route) => {
    if (!first) return route.continue();
    first = false;
    const request = route.request();
    await route.fetch({ url: request.url().replace('app.p9.localhost', '127.0.0.1'), headers: { ...request.headers(), host: new URL(request.url()).host } });
    await route.abort('connectionfailed');
  });
};
const userCount = (page, text) => page.evaluate((w) => [...document.querySelectorAll('#events article[data-kind="user"]')].reduce((sum, el) => sum + el.textContent.split(w).length - 1, 0), text);
const paste = (page, name) => page.evaluate(([b64, name]) => { const dt = new DataTransfer(), bin = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)); dt.items.add(new File([bin], name, { type: 'image/png' })); document.querySelector('#prompt').dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: dt })); }, ['iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', name]);

test('O262: words typed after a send with no answer stay in the box, and Send again is the same operation, so it arrives once', { timeout: 120000 }, async (t) => {
  const { page } = await phoneOn(t);
  await newChat(page, 'claude');
  const ops = [];
  page.on('request', (request) => { if (request.url().endsWith('/prompt')) ops.push(request.headers()['x-p9-op'] + ' ' + JSON.parse(request.postData()).text); });
  await lostAnswer(page);
  await send(page, 'first words');
  await page.waitForFunction(() => /Not sent yet/.test(document.querySelector('#composerNote').textContent), null, { timeout: 30000 });
  await page.focus('#prompt'); await page.keyboard.press('End'); await page.keyboard.type(' and more'); // typing on after the send
  await shot(page, 'o262-no-answer-yet');
  await page.click('#composer button[type="submit"]');
  await said(page, 'echo:first words');
  await page.waitForTimeout(2000); // a second run would have answered by now
  t.diagnostic('O262 ops: ' + ops.join(' | '));
  assert.equal(ops.length, 2, 'two posts: ' + ops.join(' | '));
  assert.equal(ops[1].split(' ')[0], ops[0].split(' ')[0], 'Send again was a new operation: ' + ops.join(' | '));
  assert.equal(await userCount(page, 'first words'), 1, 'the message arrived twice');
  assert.match(await page.inputValue('#prompt'), /and more/, 'the words typed since stay in the box');
});

test('O262: attachments changed after a send with no answer: Send again is the same operation with its own file, and the new file stays attached', { timeout: 120000 }, async (t) => {
  const { page } = await phoneOn(t);
  await newChat(page, 'claude');
  const posts = [];
  page.on('request', (request) => { if (request.url().endsWith('/prompt')) posts.push([request.headers()['x-p9-op'], (JSON.parse(request.postData()).images ?? []).length]); });
  await lostAnswer(page);
  await paste(page, 'one.png');
  await page.waitForFunction(() => document.querySelectorAll('#attached .chip-img').length === 1, null, { timeout: 10000 });
  await send(page, 'with a file');
  await page.waitForFunction(() => /Not sent yet/.test(document.querySelector('#composerNote').textContent), null, { timeout: 30000 });
  await paste(page, 'two.png'); // another file, attached after the lost answer
  await page.waitForSelector('#attached .chip-img img[alt="two.png"]', { timeout: 10000 });
  await page.click('#composer button[type="submit"]');
  await said(page, 'echo:with a file');
  await page.waitForTimeout(2000);
  t.diagnostic('O262 posts: ' + JSON.stringify(posts));
  assert.equal(posts.length, 2, 'two posts: ' + JSON.stringify(posts));
  assert.equal(posts[1][0], posts[0][0], 'Send again was a new operation: ' + JSON.stringify(posts));
  assert.deepEqual(posts.map(([, images]) => images), [1, 1], 'each try carries the one file sent with it');
  assert.equal(await userCount(page, 'with a file'), 1, 'the message arrived twice');
  assert.equal(await page.evaluate(() => document.querySelectorAll('#attached .chip-img').length), 1, 'the file attached since stays in the box');
});
test('O262 review: a draft typed in another tab, in another chat, while a send has no answer leaves that send kept, and Send again is the same operation', { timeout: 150000 }, async (t) => {
  const { page, context, server } = await phoneOn(t);
  const other = await newChat(page, 'claude'), id = await newChat(page, 'claude');
  const ops = [];
  page.on('request', (request) => { if (request.url().endsWith('/prompt')) ops.push(request.headers()['x-p9-op']); });
  // Tab B is open before the send (it read this phone's storage before the send was in it), on the other chat.
  const tab = await context.newPage();
  await tab.goto(server.origin + '/phone/#chat=' + other);
  await tab.waitForFunction((other) => document.querySelector('#conversation').value === other, other, { timeout: 15000 });
  await lostAnswer(page);
  await send(page, 'kept from another tab');
  await page.waitForFunction(() => /Not sent yet/.test(document.querySelector('#composerNote').textContent), null, { timeout: 30000 });
  // While the send has no answer, B types a draft in the other chat.
  await tab.fill('#prompt', 'a draft in the other chat');
  await tab.waitForTimeout(1000); // its draft is written
  await page.reload();
  await page.waitForFunction((id) => document.querySelector('#conversation').value === id, id, { timeout: 15000 });
  await pendingSend(page, 'kept from another tab');
  await page.click('#sending [data-retry]');
  await sendSettled(page);
  await said(page, 'echo:kept from another tab');
  await page.waitForTimeout(2000);
  assert.equal(ops.length, 2, 'two posts: ' + ops.join(' | '));
  assert.equal(ops[1], ops[0], 'Send again was a new operation');
  assert.equal(await userCount(page, 'kept from another tab'), 1, 'the message arrived twice');
  await tab.reload(); await tab.waitForFunction((other) => document.querySelector('#conversation').value === other, other, { timeout: 15000 });
  assert.equal(await tab.inputValue('#prompt'), 'a draft in the other chat', 'the other tab kept its own draft');
});

test('O262 review: a send whose file is gone from the phone asks P9 what became of it: an answer it got settles it, with no second post', { timeout: 120000 }, async (t) => {
  const { page } = await phoneOn(t);
  const id = await newChat(page, 'claude');
  const posts = [], lookups = [];
  page.on('request', (request) => { const path = new URL(request.url()).pathname; if (path.endsWith('/prompt')) posts.push(path); if (path.startsWith('/operation/')) lookups.push(path); });
  await lostAnswer(page);
  await paste(page, 'gone.png');
  await page.waitForFunction(() => document.querySelectorAll('#attached .chip-img').length === 1, null, { timeout: 10000 });
  await send(page, 'its file went away');
  await page.waitForFunction(() => /Not sent yet/.test(document.querySelector('#composerNote').textContent), null, { timeout: 30000 });
  // Its file leaves this phone (as when another tab sent it, or the store never took it before a reload).
  await page.evaluate((id) => localStorage.setItem('p9-attached-sent', JSON.stringify(JSON.parse(localStorage.getItem('p9-sending:' + id)).files)), id);
  await page.click('#sending [data-retry]');
  await sendSettled(page);
  await page.waitForTimeout(2000);
  assert.equal(posts.length, 1, 'one post: the retry asked instead of sending again');
  assert.equal(lookups.length, 1, 'the retry asked P9 once');
  assert.equal(await userCount(page, 'its file went away'), 1, 'the message arrived once');
  assert.equal(await page.inputValue('#prompt'), '', 'nothing came back to the box');
});
// O262 round 3: a late answer for an old send removes only its own record, never a newer send another tab made in the same chat.
// O262 round 4: and it puts nothing anywhere: a late refusal does not put the old text back in the box (a refusal) or in the queue
// (turn-running: the queue is shared, so either tab would send it again), since the other tab took it back.
for (const [late, status] of [['turn-running', 409], ['bad-request', 400]]) test(`O262 round 3: a late answer (${late}) for a send taken back in another tab leaves that tab's newer send kept, and the box and queue as they were`, { timeout: 150000 }, async (t) => {
  const { page, context, server, session } = await phoneOn(t);
  const id = await newChat(page, 'claude');
  let release; const held = new Promise((resolve) => { release = resolve; }); t.after(() => release());
  await page.route((url) => url.pathname.endsWith('/prompt'), async (route) => { await held; await route.fulfill({ status, contentType: 'application/json', body: JSON.stringify({ error: late }) }).catch(() => {}); });
  await send(page, 'the older one');
  await pendingSend(page, 'the older one');
  const tab = await context.newPage();
  await tab.goto(server.origin + '/phone/#chat=' + id);
  await tab.evaluate((csrf) => sessionStorage.setItem('p9-csrf', csrf), session.csrf); // a tab's own sign-in token, as phoneOn gives the first
  await tab.reload();
  await tab.waitForFunction((id) => document.querySelector('#conversation').value === id, id, { timeout: 15000 });
  await pendingSend(tab, 'the older one');
  await tab.click('#sending [data-take]'); // tab B: no answer yet, so it takes the message back
  await tab.waitForFunction(() => document.querySelector('#sending').hidden, null, { timeout: 10000 });
  await lostAnswer(tab); // B's new send lands; its answer is lost
  await send(tab, 'the newer one');
  await pendingSend(tab, 'the newer one');
  const newer = await tab.evaluate((id) => JSON.parse(localStorage.getItem('p9-sending:' + id)).op, id);
  release(); // A's answer for the older send arrives late
  await page.waitForFunction(() => !document.querySelector('#sending').textContent.includes('the older one'), null, { timeout: 15000 });
  await page.waitForTimeout(500);
  const kept = await page.evaluate((id) => localStorage.getItem('p9-sending:' + id), id);
  assert.ok(kept, 'the older send\'s answer erased the newer send');
  assert.equal(JSON.parse(kept).op, newer, 'the newer send\'s record was written over');
  assert.equal(JSON.parse(kept).body.text, 'the newer one');
  assert.equal(await page.inputValue('#prompt'), '', 'the old send came back to this tab\'s box');
  assert.equal(await page.evaluate((id) => JSON.parse(localStorage.getItem('p9-drafts') ?? '{}')[id] ?? null, id), null, 'the old send came back to the stored draft');
  await page.waitForTimeout(2000); // a queued copy would go from either tab (the queue is shared storage)
  assert.equal(await userCount(tab, 'the older one'), 0, 'the old send went again from the queue');
  assert.equal(await page.evaluate((id) => localStorage.getItem('p9-queue:' + id), id), null, 'the old send was queued to go again');
});

// O262 round 5: a late 202 for a send with a file, taken back in another tab: the file went, so it leaves that tab's box too.
test('O262 round 5: a late 202 for a send taken back in another tab marks its file sent, so the other tab cannot send it again', { timeout: 150000 }, async (t) => {
  const { page, context, server, session } = await phoneOn(t);
  const id = await newChat(page, 'claude');
  let release; const held = new Promise((resolve) => { release = resolve; }); t.after(() => release());
  await page.route((url) => url.pathname.endsWith('/prompt'), async (route) => { await held; await route.fulfill({ status: 202, contentType: 'application/json', body: '{}' }).catch(() => {}); });
  await paste(page, 'went.png');
  await page.waitForFunction(() => document.querySelectorAll('#attached .chip-img').length === 1, null, { timeout: 10000 });
  await send(page, 'with a file');
  await pendingSend(page, 'with a file');
  const file = await page.evaluate((id) => JSON.parse(localStorage.getItem('p9-sending:' + id)).files[0], id);
  const tab = await context.newPage();
  await tab.goto(server.origin + '/phone/#chat=' + id);
  await tab.evaluate((csrf) => sessionStorage.setItem('p9-csrf', csrf), session.csrf);
  await tab.reload();
  await tab.waitForFunction((id) => document.querySelector('#conversation').value === id, id, { timeout: 15000 });
  await pendingSend(tab, 'with a file');
  await tab.click('#sending [data-take]');
  await tab.waitForFunction(() => document.querySelector('#sending').hidden && document.querySelectorAll('#attached .chip-img').length === 1, null, { timeout: 10000 });
  release(); // A's 202 arrives after B took the message back
  await tab.waitForFunction(() => document.querySelectorAll('#attached .chip-img').length === 0, null, { timeout: 15000 });
  assert.ok((await page.evaluate(() => JSON.parse(localStorage.getItem('p9-attached-sent') ?? '[]'))).includes(file), 'the sent file was not tombstoned');
  assert.equal(await tab.inputValue('#prompt'), 'with a file', 'the taken-back text stays in the other tab\'s box');
});

test('O262 round 3: a retry refused by the lock (423) keeps its send and operation ID, and Send again arrives once', { timeout: 150000 }, async (t) => {
  const { page } = await phoneOn(t);
  await newChat(page, 'claude');
  const ops = [];
  page.on('request', (request) => { if (request.url().endsWith('/prompt')) ops.push(request.headers()['x-p9-op']); });
  await lostAnswer(page); // the first try lands, its answer is lost
  await send(page, 'kept through a lock');
  await page.waitForFunction(() => /Not sent yet/.test(document.querySelector('#composerNote').textContent), null, { timeout: 30000 });
  // The device is locked before the retry: the lock answers in front of the daemon's operations.
  await page.route((url) => url.pathname.endsWith('/prompt'), (route) => route.fulfill({ status: 423, contentType: 'application/json', body: '{"error":"locked"}' }), { times: 1 });
  await page.click('#sending [data-retry]');
  await page.waitForFunction(() => /did not take this try/.test(document.querySelector('#composerNote').textContent), null, { timeout: 15000 });
  await pendingSend(page, 'kept through a lock');
  assert.equal(await page.inputValue('#prompt'), '', 'not put back in the box, where a send would be a new operation');
  await page.click('#sending [data-retry]');
  await sendSettled(page);
  await said(page, 'echo:kept through a lock');
  await page.waitForTimeout(2000);
  assert.equal(ops.length, 3, 'three posts: ' + ops.join(' | '));
  assert.equal(new Set(ops).size, 1, 'every try is the same operation: ' + ops.join(' | '));
  assert.equal(await userCount(page, 'kept through a lock'), 1, 'the message arrived twice');
});

// The record as keepSending stores a send; after a reload its memory-only parts (an artifact's editor state) are gone.
const keptSend = (page, id, extra) => page.evaluate(([id, extra]) => localStorage.setItem('p9-sending:' + id, JSON.stringify({ op: crypto.randomUUID(), body: { text: 'Comment on line 3: rename it' }, typed: 'Comment on line 3: rename it', files: [], pids: {}, picked: [], picks: [], ...extra })), [id, extra]);
test('O262 round 3: an artifact\'s comments kept over a reload: Take back puts their text in the box', { timeout: 120000 }, async (t) => {
  const { page } = await phoneOn(t);
  const id = await newChat(page, 'claude');
  await keptSend(page, id, { art: true });
  await page.reload();
  await page.waitForFunction((id) => document.querySelector('#conversation').value === id, id, { timeout: 15000 });
  await pendingSend(page, 'Comment on line 3');
  await page.click('#sending [data-take]');
  await sendSettled(page);
  assert.equal(await page.inputValue('#prompt'), 'Comment on line 3: rename it', 'the comments were deleted, not put in the box');
});

test('O262 round 3: a send whose file is gone, unknown to P9 (404): the note says the outcome is unknown, not that P9 never got it', { timeout: 120000 }, async (t) => {
  const { page } = await phoneOn(t);
  const id = await newChat(page, 'claude');
  await keptSend(page, id, { files: ['gone-file'] });
  await page.reload();
  await page.waitForFunction((id) => document.querySelector('#conversation').value === id, id, { timeout: 15000 });
  await pendingSend(page, 'Comment on line 3');
  await page.click('#sending [data-retry]'); // its file is not on this phone: P9 is asked, and has no answer for it
  await page.waitForFunction(() => !document.querySelector('#composerNote').hidden && document.querySelector('#composerNote').textContent, null, { timeout: 15000 });
  assert.match(await page.textContent('#composerNote'), /no answer for this message yet\. It may still arrive; check the chat before sending again/);
  await pendingSend(page, 'Comment on line 3'); // still kept
});

// O262 round 4: the build before O262 dropped a prompt's p9-pending ID only after a 202, so the chat's one kept ID can be an earlier
// send that landed. A kept send whose files are gone has no body to match, so it never takes that ID: it is not looked up (that answer
// would clear it as sent), and it stays on its card to be taken back.
test('O262 round 4: a send kept by the build before, its files gone, beside another send\'s kept ID: not settled by that ID, its card stays', { timeout: 120000 }, async (t) => {
  const { page } = await phoneOn(t);
  const id = await newChat(page, 'claude');
  const lookups = [];
  page.on('request', (request) => { if (new URL(request.url()).pathname.startsWith('/operation/')) lookups.push(request.url()); });
  await page.route((url) => url.pathname.startsWith('/operation/'), (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ state: 'done', status: 202, body: '{}' }) }));
  await page.evaluate((id) => {
    localStorage.setItem('p9-pending', JSON.stringify({ ['/chat/' + encodeURIComponent(id) + '/prompt\nan earlier send']: { id: crypto.randomUUID() } }));
    localStorage.setItem('p9-inflight', JSON.stringify({ [id]: { draft: JSON.stringify(['its file went', ['67:not-on-this-phone']]), sent: { text: 'its file went' } } }));
  }, id);
  await page.reload();
  await page.waitForFunction((id) => document.querySelector('#conversation').value === id, id, { timeout: 15000 });
  await pendingSend(page, 'its file went');
  await page.waitForTimeout(1000); // the file store is read
  await page.click('#sending [data-retry]');
  await page.waitForFunction(() => /no answer for this message yet/.test(document.querySelector('#composerNote').textContent), null, { timeout: 15000 });
  await page.waitForTimeout(1000);
  assert.equal(lookups.length, 0, 'the send was looked up by another send\'s ID: ' + lookups.join(' | '));
  await pendingSend(page, 'its file went'); // still kept, to be taken back
  assert.equal(await page.evaluate((id) => JSON.parse(localStorage.getItem('p9-sending:' + id) ?? 'null')?.op ?? null, id), '', 'it took an ID it cannot know is its own');
});

test('O262 round 3: Stop stays while a send has no answer and the agent is working', { timeout: 120000 }, async (t) => {
  const { page } = await phoneOn(t);
  await newChat(page, 'claude');
  const cancels = [];
  page.on('request', (request) => { if (request.url().endsWith('/cancel')) cancels.push(request.url()); });
  await lostAnswer(page); // the prompt reaches the daemon and the agent works on; its answer is lost
  await send(page, 'slow');
  await page.waitForFunction(() => /Not sent yet/.test(document.querySelector('#composerNote').textContent), null, { timeout: 30000 });
  await page.waitForFunction(() => !!document.querySelector('[data-bar="chat"] .run'), null, { timeout: 10000 });
  await pendingSend(page, 'slow');
  assert.equal(await page.getAttribute('#composer button[type="submit"]', 'data-stop'), 'true', 'Stop is gone while the send has no answer');
  await stopTap(page); // Send turned into Stop when the run showed, a moment ago
  await page.waitForFunction(() => !document.querySelector('[data-bar="chat"] .run'), null, { timeout: 15000 });
  assert.equal(cancels.length, 1, 'the tap stopped the turn');
});
