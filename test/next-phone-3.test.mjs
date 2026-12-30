// The rest of next-phone.test.mjs (one file came close to CI's per-file time limit): offline and what is kept, a chat's
// reply and tools, swipes, notices and alerts.
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { writeFile } from 'node:fs/promises';
import { chromium } from '@playwright/test';
import { remoteDaemon, passkeyDevice, enrollDevice } from './helpers.mjs';
import { sticksOut } from './next-live-shared.mjs';
import { Client } from '../node_modules/.pnpm/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js';
import { StdioClientTransport } from '../node_modules/.pnpm/node_modules/@modelcontextprotocol/sdk/dist/esm/client/stdio.js';
import { setup, shot, both, signedIn, phonePage, phoneWithChat, closeNotices, bothThemes } from './next-phone-shared.mjs';

describe('a phone on /next, continued', { concurrency: 2 }, () => {
test('a phone with no chat open: Send starts one chat and sends the words once', { timeout: 120000 }, async (t) => {
  const server = await remoteDaemon(t, { setup });
  const { page, errors } = await phonePage(t, server, 'send-online');
  const box = page.getByRole('textbox', { name: 'Message composer' }), posts = [];
  await page.getByText('Loading chats…').waitFor({ state: 'detached', timeout: 30000 });
  page.on('request', (r) => { const at = new URL(r.url()).pathname; if (r.method() === 'POST' && /^\/chat(\/[^/]+\/prompt)?$/.test(at)) posts.push(at === '/chat' ? 'chat' : 'prompt'); });
  await box.fill('Hello from a phone');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await page.getByText('echo:Hello from a phone', { exact: true }).waitFor({ timeout: 30000 });
  assert.deepEqual(posts, ['chat', 'prompt']);
  assert.deepEqual(errors, []);
});

test('a phone offline with no chat open: Send starts no chat, keeps the words and says New chat waits', { timeout: 120000 }, async (t) => {
  const server = await remoteDaemon(t, { setup });
  const { page, errors } = await phonePage(t, server, 'send-offline');
  const box = page.getByRole('textbox', { name: 'Message composer' }), posts = [];
  await page.getByText('Loading chats…').waitFor({ state: 'detached', timeout: 30000 });
  page.on('request', (r) => { if (r.method() === 'POST' && new URL(r.url()).pathname === '/chat') posts.push(r.url()); });
  await page.evaluate(() => { Object.defineProperty(navigator, 'onLine', { get: () => false, configurable: true }); dispatchEvent(new Event('offline')); });
  await page.locator('[data-slot="offline-banner"]').waitFor({ timeout: 5000 });
  await box.fill('Hello there');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await page.locator('[data-slot="live-status"]', { hasText: 'Offline: New chat waits until this phone is online' }).waitFor({ timeout: 5000 });
  await page.waitForTimeout(500);
  assert.deepEqual(posts, []);
  assert.equal(await box.inputValue(), 'Hello there');
  assert.deepEqual(errors, []);
});

test('a phone\'s /next shows the black hole until it mounts, says Offline and holds New chat and Save while offline, and keeps a memory banner while P9 is near its cap', { timeout: 120000 }, async (t) => {
  const server = await remoteDaemon(t, { setup: async (paths) => { await writeFile(path.join(paths.workspace, 'plan.txt'), 'first line\n'); return setup(paths); } });
  const created = await server.desk('/chat', 'POST', { provider: 'claude' });
  assert.equal((await server.desk('/chat/' + created.body.conversation + '/prompt', 'POST', { text: 'hello from the desk' })).status, 202);
  const { page, errors } = await phonePage(t, server, 'next-shell');
  // The page as served carries the loading mark; the app's first render replaces it.
  assert.match(await page.evaluate(() => fetch('/next/').then((r) => r.text())), /<div id="boot" role="status" aria-label="Loading">(<!--[^]*?-->\s*)?<svg class="bh"/);
  await page.getByText('echo:hello from the desk', { exact: true }).waitFor({ timeout: 30000 });
  assert.equal(await page.locator('#boot').count(), 0, 'the loading mark is gone once the app is up');
  // P9 near its memory cap: the banner stays while the feed carries the notice, and goes when it stops.
  let memory = { txt: 'P9 is near its memory cap: close a chat or two.' };
  // A quiet poll is answered after 200 ms, so the notice is read from answers with no chat events, without a long wait.
  await page.route('**/chat/events*', async (route) => {
    const r = await route.fetch({ url: route.request().url().replace('app.p9.localhost', '127.0.0.1').replace(/(?<=[?&]wait=)\d+/, '200'), headers: { ...route.request().headers(), host: server.host } });
    const body = await r.json(); if (memory) body.memory = memory; else delete body.memory;
    await route.fulfill({ response: r, json: body });
  });
  const banner = page.locator('[data-slot="memory-banner"]');
  await banner.waitFor({ timeout: 40000 });
  assert.equal(await banner.innerText(), memory.txt);
  await shot(page, 'phone-next-memory');
  memory = null;
  await banner.waitFor({ state: 'detached', timeout: 40000 });
  await page.unrouteAll({ behavior: 'ignoreErrors' }); // a long poll still waiting is let go
  // Offline (the dev space has no network, so onLine is the test's): the banner says so, New chat and Save wait.
  const setOnline = (on) => page.evaluate((on) => { Object.defineProperty(navigator, 'onLine', { get: () => on, configurable: true }); dispatchEvent(new Event(on ? 'online' : 'offline')); }, on);
  const off = page.locator('[data-slot="offline-banner"]');
  await setOnline(false);
  await off.waitFor({ timeout: 5000 });
  assert.equal(await off.innerText(), 'Offline: showing stale data');
  await shot(page, 'phone-next-offline');
  await page.getByRole('button', { name: 'Open threads sidebar' }).click();
  const drawer = page.getByRole('dialog', { name: 'Chats' });
  assert.ok(await drawer.getByRole('button', { name: 'New chat', exact: true }).isDisabled(), 'New chat waits offline');
  await page.keyboard.press('Escape');
  await drawer.waitFor({ state: 'detached' });
  await page.locator('[data-slot="phone-nav"]').getByRole('button', { name: 'Files', exact: true }).click();
  await page.locator('[data-file="plan.txt"]').click();
  const editor = page.locator('[data-slot="file-editor"]');
  await editor.locator('[data-slot="file-text"]').fill('changed offline\n');
  const save = editor.getByRole('button', { name: 'Save', exact: true });
  assert.ok(await save.isDisabled(), 'Save waits offline');
  // Back online: the banner goes and Save works.
  await setOnline(true);
  await off.waitFor({ state: 'detached', timeout: 5000 });
  await save.click();
  await editor.getByText('saved', { exact: true }).waitFor();
  assert.deepEqual(errors, []);
});

test('a phone\'s /next keeps a message typed offline on this phone, through a reload, and sends it once; one sent past an approval declines it', { timeout: 120000 }, async (t) => {
  const server = await remoteDaemon(t, { setup });
  const created = await server.desk('/chat', 'POST', { provider: 'claude' });
  assert.equal(created.status, 201, created.text);
  const id = created.body.conversation, key = 'p9-queue:' + id;
  assert.equal((await server.desk('/chat/' + id + '/prompt', 'POST', { text: 'hello from the desk' })).status, 202);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const device = await passkeyDevice(browser, server, 'next-queue-' + Math.random().toString(36).slice(2, 7));
  const session = await enrollDevice(server, device);
  await device.context.addCookies([{ name: 'p9s', value: session.token, url: server.origin, httpOnly: true, secure: true, sameSite: 'Strict' }]);
  // Online or not is the test's, kept across a reload (the dev space has no network, so Chromium's own says offline).
  await device.context.addInitScript(() => { Object.defineProperty(navigator, 'onLine', { get: () => !localStorage.getItem('t-off'), configurable: true }); });
  const setOnline = (on) => page.evaluate((on) => { if (on) localStorage.removeItem('t-off'); else localStorage.setItem('t-off', '1'); dispatchEvent(new Event(on ? 'online' : 'offline')); }, on);
  const { page } = device;
  const errors = []; page.on('pageerror', (e) => errors.push(e.message));
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(server.origin + '/next/');
  await page.evaluate((csrf) => sessionStorage.setItem('p9-csrf', csrf), session.csrf);
  await page.reload();
  await page.getByText('echo:hello from the desk', { exact: true }).waitFor({ timeout: 30000 });
  const stored = () => page.evaluate((key) => JSON.parse(localStorage.getItem(key) ?? '[]'), key);
  const users = async (text) => (await server.desk('/chat/events?after=0&only=' + id)).body.events.filter((e) => e.type === 'user' && e.data?.text === text).length;
  const box = page.locator('[data-slot="chat-dock"] textarea').first(), queued = page.locator('[data-slot="queued-status"]');
  const prompts = [];
  await page.route('**/chat/*/prompt', async (route) => {
    prompts.push(route.request().headers()['x-p9-op']);
    // The daemon takes the first message, but its answer never reaches the phone.
    if (prompts.length === 1) { await route.fetch({ url: route.request().url().replace('app.p9.localhost', '127.0.0.1'), headers: { ...route.request().headers(), host: server.host } }); await route.abort(); } else await route.continue();
  });

  // Offline: the message is kept on this phone, with its time, and the box is cleared; nothing is sent.
  await setOnline(false);
  await box.fill('typed offline');
  await box.press('Enter');
  await page.getByText('Queued on this phone until it is online', { exact: true }).waitFor({ timeout: 10000 });
  assert.equal(await box.inputValue(), '');
  const kept = await stored();
  assert.deepEqual(kept.map((q) => q.text), ['typed offline']);
  assert.ok(Math.abs(Date.now() - kept[0].at) < 60000, 'kept with the time it was queued');
  assert.match(await queued.innerText(), /^1 queued, oldest waiting /);
  // One behind it queues too; Take back puts it in the box once storage no longer holds it.
  await box.fill('take me back');
  await box.press('Enter');
  await page.getByText('take me back', { exact: true }).waitFor();
  assert.deepEqual((await stored()).map((q) => q.text), ['typed offline', 'take me back']);
  await page.getByRole('button', { name: 'Take it back into the box' }).last().click(); // the newer one is drawn last
  await page.waitForFunction(() => document.querySelector('[data-slot="chat-dock"] textarea').value === 'take me back');
  assert.deepEqual((await stored()).map((q) => q.text), ['typed offline']);
  await box.fill('');
  // A queue left for a chat this phone does not list waits; it is never sent or dropped.
  const stray = 'p9-queue:' + crypto.randomUUID(), strayItem = JSON.stringify([{ qid: crypto.randomUUID(), text: 'for a chat not here', at: Date.now() }]);
  await page.evaluate(([k, v]) => localStorage.setItem(k, v), [stray, strayItem]);
  // It survives a reload.
  await page.reload();
  await page.getByText('Queued on this phone until it is online', { exact: true }).waitFor({ timeout: 30000 });
  await shot(page, 'phone-next-queued-offline');
  assert.equal(prompts.length, 0, 'nothing is sent while offline');

  // Back online: the first try is lost after the daemon took it; the retry carries the same operation ID, so it goes once.
  await setOnline(true);
  await page.getByText('echo:typed offline', { exact: true }).waitFor({ timeout: 30000 });
  await page.waitForFunction((key) => !localStorage.getItem(key), key, { timeout: 15000 });
  assert.ok(prompts.length >= 2, 'the lost one was asked again');
  assert.equal(new Set(prompts).size, 1, 'under its one operation ID: ' + prompts.join(' '));
  assert.equal(prompts[0], kept[0].qid, 'its qid is its operation ID');
  assert.equal(await users('typed offline'), 1, 'sent once');
  assert.equal(await page.evaluate((k) => localStorage.getItem(k), stray), strayItem, 'the other chat\'s queue is kept');
  assert.equal(await queued.count(), 0);
  await page.unroute('**/chat/*/prompt');
  // 0.1.8's desktop kept the same key as plain strings. After the upgrade such a message is sent once, not dropped, and a
  // send that got no answer goes again under the same operation ID, with nothing saved in between.
  const oldOps = [];
  await page.route('**/chat/*/prompt', (r) => { oldOps.push(r.request().headers()['x-p9-op']); return oldOps.length === 1 ? r.abort() : r.continue(); });
  await page.evaluate((k) => localStorage.setItem(k, JSON.stringify(['queued in 0.1.8'])), key);
  await page.reload();
  await page.getByText('echo:queued in 0.1.8', { exact: true }).waitFor({ timeout: 30000 });
  await page.waitForFunction((k) => !localStorage.getItem(k), key, { timeout: 15000 });
  await page.unroute('**/chat/*/prompt');
  assert.equal(await users('queued in 0.1.8'), 1, 'the 0.1.8 message is sent once');
  assert.equal(oldOps.length, 2, 'the unanswered send went again');
  assert.match(oldOps[0], /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
  assert.equal(oldOps[1], oldOps[0], 'under the same operation ID');
  // 0.1.8's phone kept {qid, text} and sent it under the ID p9-pending holds for that exact request. /next sends it
  // under that same ID, so one the daemon already took is replayed (the daemon's op ledger), not run twice.
  // The daemon took that send (a picked effort) before the update; the same words queued once more go as their own send.
  const oldOp = crypto.randomUUID(), words = 'queued on the 0.1.8 phone', oldBody = JSON.stringify({ text: words, config: { effort: 'high' }, when: 'queue' });
  const took = await page.evaluate(async ([path, body, op, csrf]) => (await fetch(path, { method: 'POST', headers: { 'content-type': 'application/json', 'x-p9-csrf': csrf, 'x-p9-op': op }, body })).status,
    ['/chat/' + encodeURIComponent(id) + '/prompt', oldBody, oldOp, session.csrf]);
  assert.equal(took, 202);
  // Its turn ends first: a turn still running answers the queued send turn-running, and that send goes again.
  await page.getByText('echo:' + words, { exact: true }).waitFor({ timeout: 30000 });
  const ops = [], bodies = [], replayed = [];
  await page.route('**/chat/*/prompt', (r) => { ops.push(r.request().headers()['x-p9-op']); bodies.push(r.request().postData()); return r.fallback(); });
  const seen = (res) => { if (/\/chat\/[^/]+\/prompt$/.test(res.url())) replayed.push(res.headers()['x-p9-replayed'] ?? ''); };
  page.on('response', seen);
  await page.evaluate(([k, entries, op, pk]) => { localStorage.setItem(k, JSON.stringify(entries)); localStorage.setItem('p9-pending', JSON.stringify({ [pk]: { id: op } })); },
    [key, [{ qid: crypto.randomUUID(), text: words, config: { effort: 'high' } }, { qid: crypto.randomUUID(), text: words, config: { effort: 'high' } }], oldOp, '/chat/' + encodeURIComponent(id) + '/prompt\n' + oldBody]);
  await page.reload();
  await page.waitForFunction((k) => !localStorage.getItem(k), key, { timeout: 30000 });
  assert.equal(ops[0], oldOp, 'the first goes under the 0.1.8 operation ID');
  assert.equal(bodies[0], oldBody, 'with the body 0.1.8 sent, byte for byte');
  assert.equal(replayed[0], '1', 'so the daemon replays it');
  assert.ok(ops.length >= 2 && ops.slice(1).every((op) => op !== oldOp), 'the second, same words, gets its own: ' + ops.join());
  await page.getByText('echo:' + words, { exact: true }).nth(1).waitFor({ timeout: 30000 });
  assert.equal(await users(words), 2, 'one run for each entry');
  assert.equal(await page.getByText(/^Not sent/).count(), 0);
  page.off('response', seen);
  await page.unroute('**/chat/*/prompt');

  // An approval is open: a message sent now declines it and goes, as on the desktop (it unsticks a chat waiting on the
  // person, which their scheduled messages rely on).
  await box.fill('permission');
  await box.press('Enter');
  const allow = page.getByRole('button', { name: 'Allow', exact: true });
  await allow.waitFor({ timeout: 30000 });
  await page.getByText('Sending a message declines this and sends the message instead.', { exact: true }).waitFor();
  await shot(page, 'phone-next-ask-declines');
  await box.fill('past the approval');
  await box.press('Enter');
  // The daemon's record: the agent saw the approval cancelled and the message reached it (into the turn or after it).
  const said = async (start) => (await server.desk('/chat/events?after=0&only=' + id)).body.events.some((e) => e.type === 'update' && e.data?.content?.text?.includes(start));
  for (let i = 0; i < 300 && !(await said('permission:cancelled') && (await said('got:past the approval') || await said('echo:past the approval'))); i++) await page.waitForTimeout(100);
  assert.ok(await said('permission:cancelled'), 'the agent saw the approval cancelled');
  assert.ok(await said('got:past the approval') || await said('echo:past the approval'), 'the message reached the agent');
  await allow.waitFor({ state: 'detached', timeout: 15000 });
  assert.deepEqual(await stored(), [], 'nothing waited on the phone');
  assert.equal(await users('past the approval'), 1);

  // A message already waiting on this phone holds until the ask is answered, so the card says that instead of declining.
  await box.fill('permission');
  await box.press('Enter');
  await allow.waitFor({ timeout: 30000 });
  await setOnline(false);
  await box.fill('held behind');
  await box.press('Enter');
  await setOnline(true);
  await page.getByText('Queued until you answer', { exact: true }).waitFor({ timeout: 15000 });
  await page.getByText('A message sent now waits on this phone and goes once you answer this.', { exact: true }).waitFor();
  assert.equal(await page.getByText('Sending a message declines this and sends the message instead.', { exact: true }).count(), 0);
  await shot(page, 'phone-next-ask-queued');
  await allow.click();
  for (let i = 0; i < 300 && !(await said('got:held behind') || await said('echo:held behind')); i++) await page.waitForTimeout(100);
  assert.ok(await said('got:held behind') || await said('echo:held behind'), 'the held message went once answered');
  assert.deepEqual(errors, []);
});

test('a phone\'s /next return key adds a new line in the message box, and Send sends it', { timeout: 120000 }, async (t) => {
  const { page, errors } = await phoneWithChat(t, 'next-return-newline', { hasTouch: true });
  assert.ok(await page.evaluate(() => matchMedia('(pointer: coarse)').matches), 'the page is a touch screen');
  const box = page.locator('[data-slot="chat-dock"] textarea[aria-label="Message composer"]');
  await box.tap();
  await box.pressSequentially('line one');
  await box.press('Enter');
  await box.pressSequentially('line two');
  assert.equal(await box.inputValue(), 'line one\nline two', 'return added a new line and sent nothing');
  await shot(page, 'phone-next-return-newline');
  await page.locator('[data-slot="chat-dock"]').getByRole('button', { name: 'Send', exact: true }).tap();
  await page.getByText(/echo:line one/).waitFor({ timeout: 15000 });
  assert.equal(await box.inputValue(), '');
  assert.deepEqual(errors, []);
});

test('a phone\'s /next keeps the unsent box and its file through a reload; a send clears what was kept', { timeout: 120000 }, async (t) => {
  const { page, errors, chat } = await phoneWithChat(t, 'next-kept-box');
  const box = page.locator('[data-slot="chat-dock"] textarea').first();
  await box.fill('half a thought');
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByRole('button', { name: 'Attach file' }).first().click()]);
  await chooser.setFiles({ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('notes') });
  await page.locator('[data-slot="attach-chip"]', { hasText: 'notes.txt' }).waitFor();
  // The app is killed while hidden: the page is told it is hidden, then reloaded.
  await page.evaluate(() => { Object.defineProperty(document, 'visibilityState', { get: () => 'hidden', configurable: true }); document.dispatchEvent(new Event('visibilitychange')); });
  await page.waitForTimeout(300);
  await page.reload();
  await page.getByText('echo:hello from the desk', { exact: true }).waitFor({ timeout: 30000 });
  await page.locator('[data-slot="attach-chip"]', { hasText: 'notes.txt' }).waitFor({ timeout: 10000 });
  assert.equal(await box.inputValue(), 'half a thought');
  await shot(page, 'phone-next-kept-box');
  // Typing beside a kept file writes the words only, never the file again.
  await page.evaluate(() => { const put = IDBObjectStore.prototype.put; window.puts = []; IDBObjectStore.prototype.put = function (...a) { window.puts.push(this.name); return put.apply(this, a); }; });
  await box.pressSequentially(' more', { delay: 500 });
  await page.waitForTimeout(700);
  const puts = await page.evaluate(() => window.puts);
  assert.ok(puts.includes('chats'), 'the words were written');
  assert.ok(!puts.includes('files'), 'the file was not written again: ' + puts);
  await box.fill('half a thought');
  // A box kept for a chat that no longer exists is dropped once the chat list is in.
  await page.evaluate(() => new Promise((resolve) => { const o = indexedDB.open('p9-next-drafts', 2); o.onsuccess = () => { const tx = o.result.transaction('chats', 'readwrite'); tx.objectStore('chats').put({ text: 'lost', chips: [] }, 'gone-chat'); tx.oncomplete = () => { o.result.close(); resolve(); }; }; }));
  await page.reload();
  await page.getByText('echo:hello from the desk', { exact: true }).waitFor({ timeout: 30000 });
  await page.waitForTimeout(800);
  const keys = await page.evaluate(() => new Promise((resolve) => { const o = indexedDB.open('p9-next-drafts', 2); o.onsuccess = () => { const r = o.result.transaction('chats').objectStore('chats').getAllKeys(); r.onsuccess = () => { o.result.close(); resolve(r.result); }; }; }));
  assert.ok(!keys.includes('gone-chat'), 'a gone chat\'s box is dropped: ' + keys);
  assert.equal(keys.length, 1, 'the open chat\'s box stays');
  await box.press('Enter');
  await page.waitForFunction((el) => el.value === '', await box.elementHandle(), { timeout: 30000 }); // the send empties the box
  await page.waitForTimeout(100); // well inside the 400 ms wait after typing: a box emptied by a send is written at once
  const left = await page.evaluate(() => new Promise((resolve) => { const o = indexedDB.open('p9-next-drafts', 2); o.onsuccess = () => { const r = o.result.transaction('chats').objectStore('chats').getAllKeys(); r.onsuccess = () => { o.result.close(); resolve(r.result); }; }; }));
  assert.deepEqual(left, [], 'the emptied box was written at once');
  await page.getByText(/^echo:half a thought/).first().waitFor({ timeout: 30000 });
  await page.reload();
  await page.getByText(/^echo:half a thought/).first().waitFor({ timeout: 30000 });
  await page.waitForTimeout(500);
  assert.equal(await box.inputValue(), '', 'a sent message is not kept');
  assert.equal(await page.locator('[data-slot="attach-chip"]').count(), 0);
  // The 0.1.8 phone page's unsent words (p9-draft) come back once in their chat's box, and stay through a reload.
  await page.evaluate((id) => localStorage.setItem('p9-draft', JSON.stringify({ id, text: 'typed in 0.1.8' })), chat);
  await page.reload();
  await page.waitForFunction((el) => el.value === 'typed in 0.1.8', await box.elementHandle(), { timeout: 30000 });
  assert.equal(await page.evaluate(() => localStorage.getItem('p9-draft')), null, 'the old key is read once');
  await page.reload();
  await page.waitForFunction((el) => el.value === 'typed in 0.1.8', await box.elementHandle(), { timeout: 30000 });
  // A box /next already holds for that chat is newer and wins; the old key still goes.
  await page.evaluate((id) => localStorage.setItem('p9-draft', JSON.stringify({ id, text: 'older words' })), chat);
  await page.reload();
  await page.waitForFunction(() => localStorage.getItem('p9-draft') === null, null, { timeout: 30000 });
  assert.equal(await box.inputValue(), 'typed in 0.1.8', 'the box /next kept wins');
  assert.deepEqual(errors, []);
});

// iOS Safari can drop a file input that is not in the page while its photo picker or camera is open, so the pick is lost.
// Chromium keeps it either way, so what is checked is where the input is, not only that the file arrives.
test('a phone\'s paperclip keeps its input in the page until the pick or the cancel, and says so when nothing could be attached', { timeout: 120000 }, async (t) => {
  const { page, errors } = await phoneWithChat(t, 'next-paperclip');
  const input = page.locator('body > input[type="file"]'), chips = page.locator('[data-slot="attach-chip"]'), says = page.locator('[data-slot="live-status"]');
  const open = async () => (await Promise.all([page.waitForEvent('filechooser'), page.getByRole('button', { name: 'Attach file' }).first().click()]))[0];
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
  let chooser = await open();
  assert.deepEqual([await input.count(), await input.isVisible()], [1, false], 'the input is in the page, hidden, while the picker is open');
  await chooser.setFiles({ name: 'image.png', mimeType: 'image/png', buffer: png });
  await chips.filter({ hasText: 'image.png' }).waitFor();
  assert.equal(await input.count(), 0, 'gone after the pick');
  // A plain cancel: the input goes and nothing is said.
  await open();
  await input.evaluate((el) => el.dispatchEvent(new Event('cancel', { bubbles: true })));
  assert.deepEqual([await input.count(), await says.count(), await chips.count()], [0, 0, 1], 'gone after a cancel, with nothing said');
  // A browser that never says cancel: the next pick takes the old input's place.
  await open();
  await open();
  assert.equal(await input.count(), 1, 'one input, however many picks were left open');
  // A pick that hands over no file, and a picture that cannot be read, both say so.
  await input.evaluate((el) => el.dispatchEvent(new Event('change', { bubbles: true })));
  await says.getByText('Nothing was added: the picker handed over no file. Try again.').waitFor();
  assert.equal(await input.count(), 0);
  await both(page, 'phone-next-pick-empty');
  chooser = await open();
  await chooser.setFiles({ name: 'broken.jpg', mimeType: 'image/jpeg', buffer: Buffer.from('not a picture') });
  await says.getByText(/^Not attached: broken\.jpg: /).waitFor();
  assert.equal(await chips.count(), 1);
  // A HEIC this browser cannot read goes as a file and says why it is not a picture.
  chooser = await open();
  await chooser.setFiles({ name: 'IMG_1.heic', mimeType: 'image/heic', buffer: Buffer.from('heic') });
  await says.getByText('IMG_1.heic is attached as a file, not a picture: it could not be read as a picture here.', { exact: true }).waitFor();
  await chips.filter({ hasText: 'IMG_1.heic' }).waitFor();
  await both(page, 'phone-next-pick-heic');
  // Where the browser reads HEIC, as Safari does, it is sent as a picture. A slow read says it is adding, over the old message.
  await page.locator('[data-slot="chat-dock"]').getByRole('button', { name: 'Send', exact: true }).click();
  await page.waitForFunction(() => !document.querySelector('[data-slot="attach-chip"]'), null, { timeout: 30000 });
  await page.evaluate((b64) => { const real = window.createImageBitmap.bind(window); window.heics = 0; window.made = []; window.createImageBitmap = async (f, ...a) => { const heic = f.type === 'image/heic'; if (heic && !window.heics++) await new Promise((ok) => setTimeout(ok, 1500)); const bmp = await real(heic ? new Blob([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))]) : f, ...a); window.made.push(bmp); return bmp; }; }, png.toString('base64'));
  chooser = await open();
  await chooser.setFiles({ name: 'IMG_2.heic', mimeType: 'image/heic', buffer: Buffer.from('heic') });
  await says.getByText('Adding…', { exact: true }).waitFor();
  await chips.filter({ hasText: 'IMG_2.jpg' }).waitFor();
  assert.equal(await says.count(), 0, 'nothing left to say once it is attached');
  await page.locator('[data-slot="chat-dock"] textarea').first().fill('from the camera');
  await page.locator('[data-slot="chat-dock"]').getByRole('button', { name: 'Send', exact: true }).click();
  await page.getByText(/^echo:from the camera\[image image\/jpeg \d+\]$/).waitFor({ timeout: 30000 });
  // Six at once: four go in, the two over the limit are refused without being read, and no decoded photo is kept in memory.
  await page.evaluate(() => { window.heics = 1; window.made = []; });
  chooser = await open();
  await chooser.setFiles([1, 2, 3, 4, 5, 6].map((n) => ({ name: `ROLL_${n}.heic`, mimeType: 'image/heic', buffer: Buffer.from('heic') })));
  await says.getByText('Not attached: Four images a message at most. Four images a message at most.', { exact: true }).waitFor();
  assert.deepEqual([await chips.count(), ...await page.evaluate(() => [window.heics - 1, window.made.length, window.made.filter((b) => b.width).length])], [4, 4, 8, 0], 'four read, each bitmap closed');
  assert.deepEqual(errors, []);
});

// A page killed after a send, before storage deleted the sent box, must not bring the
// sent words and file back (Send would send them again). Here storage never answers after the send, as on a page killed then.
test('a phone\'s /next does not bring a sent box back when the page died before storage deleted it', { timeout: 120000 }, async (t) => {
  const { page, errors } = await phoneWithChat(t, 'next-kept-sent');
  const box = page.locator('[data-slot="chat-dock"] textarea').first();
  await box.fill('sent once');
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByRole('button', { name: 'Attach file' }).first().click()]);
  await chooser.setFiles({ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('notes') });
  await page.locator('[data-slot="attach-chip"]', { hasText: 'notes.txt' }).waitFor();
  await page.waitForTimeout(800); // kept (400 ms after the last change)
  await page.evaluate(() => { indexedDB.open = () => ({}); });
  await box.press('Enter');
  await page.getByText(/^echo:sent once/).first().waitFor({ timeout: 30000 });
  await page.reload();
  await page.getByText(/^echo:sent once/).first().waitFor({ timeout: 30000 });
  await page.waitForTimeout(800);
  assert.equal(await box.inputValue(), '', 'the sent words came back');
  assert.equal(await page.locator('[data-slot="attach-chip"]').count(), 0, 'the sent file came back');
  const keys = await page.evaluate(() => new Promise((resolve) => { const o = indexedDB.open('p9-next-drafts', 2); o.onsuccess = () => { const r = o.result.transaction('chats').objectStore('chats').getAllKeys(); r.onsuccess = () => { o.result.close(); resolve(r.result); }; }; }));
  assert.deepEqual(keys, [], 'the sent box is deleted from storage on load');
  // A box typed after that is kept as before.
  await box.fill('a new thought');
  await page.waitForTimeout(800);
  await page.reload();
  await page.getByText(/^echo:sent once/).first().waitFor({ timeout: 30000 });
  await page.waitForFunction((el) => el.value === 'a new thought', await box.elementHandle(), { timeout: 10000 });
  // A mark left when the page died after storage deleted the box, before the mark was cleared, is dropped on load:
  // the same words typed later are kept.
  await box.fill('');
  await page.waitForTimeout(800);
  await page.evaluate(() => { const id = document.querySelector('[data-thread-chat]').getAttribute('data-thread-chat');
    localStorage.setItem('p9-next-drafts-cleared', JSON.stringify({ [id]: JSON.stringify(['repeat me', []]) + '[]' })); });
  await page.reload();
  await page.getByText(/^echo:sent once/).first().waitFor({ timeout: 30000 });
  await page.waitForTimeout(800);
  await box.fill('repeat me');
  await page.waitForTimeout(800);
  await page.reload();
  await page.getByText(/^echo:sent once/).first().waitFor({ timeout: 30000 });
  await page.waitForFunction((el) => el.value === 'repeat me', await box.elementHandle(), { timeout: 10000 }).catch(() => assert.fail('the box equal to a spent mark was dropped'));
  assert.deepEqual(errors, []);
});

test('a phone\'s /next keeps the words when the file cannot be stored, and does not try the file again until it changes', { timeout: 120000 }, async (t) => {
  const { page, errors } = await phoneWithChat(t, 'next-kept-full');
  const box = page.locator('[data-slot="chat-dock"] textarea').first();
  // Storage is full for files: each files write is aborted, as a write over the quota is.
  await page.evaluate(() => { const put = IDBObjectStore.prototype.put; window.fileTries = 0; IDBObjectStore.prototype.put = function (...a) { const r = put.apply(this, a); if (this.name === 'files') { window.fileTries++; this.transaction.abort(); } return r; }; });
  await box.fill('words beside a photo');
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByRole('button', { name: 'Attach file' }).first().click()]);
  await chooser.setFiles({ name: 'photo.txt', mimeType: 'text/plain', buffer: Buffer.from('photo') });
  await page.locator('[data-slot="attach-chip"]', { hasText: 'photo.txt' }).waitFor();
  await page.waitForTimeout(700);
  await box.pressSequentially(' and more', { delay: 500 });
  await page.waitForTimeout(700);
  assert.equal(await page.evaluate(() => window.fileTries), 1, 'the files were tried once, not again with each pause in typing');
  await page.reload();
  await page.getByText('echo:hello from the desk', { exact: true }).waitFor({ timeout: 30000 });
  await page.waitForTimeout(500);
  assert.equal(await box.inputValue(), 'words beside a photo and more', 'the words were kept');
  assert.equal(await page.locator('[data-slot="attach-chip"]').count(), 0);
  assert.deepEqual(errors, []);
});

test('a phone\'s card reads the plan each minute while it shows, and not behind the Chats list', { timeout: 120000 }, async (t) => {
  const { page, errors } = await phoneWithChat(t, 'next-usage-list');
  let reads = 0;
  await page.route(/\/usage$/, (route) => { reads++; return route.fulfill({ json: { state: 'ok', contexts: [], limits: { claude: { fiveHour: { usedPercent: 40, resetsAt: Date.now() + 9e6 } } } } }); });
  await page.clock.install();
  await page.reload();
  await page.getByText('echo:hello from the desk', { exact: true }).waitFor({ timeout: 30000 });
  await page.getByRole('button', { name: 'Open workspace panels', exact: true }).click();
  await page.locator('[data-slot="workspace-panel"] [data-slot="usage-pace"]').getByText('5h').first().waitFor({ timeout: 15000 });
  const minute = async () => { const was = reads; await page.clock.fastForward('01:01'); await page.waitForTimeout(500); return reads - was; };
  assert.equal(await minute(), 1, 'the card shows it');
  await page.goBack();
  const list = page.getByRole('dialog', { name: 'Chats' });
  await list.waitFor({ timeout: 10000 });
  assert.equal(await minute(), 0, 'the Chats list is over the card');
  assert.equal(await minute(), 0);
  await list.getByText('Claude', { exact: true }).first().click();
  await list.waitFor({ state: 'detached', timeout: 10000 });
  assert.equal(await minute(), 1, 'the card shows again');
  assert.deepEqual(errors, []);
});

test('a phone\'s /next Back on a chat opens the Chats list; Back from the list leaves', { timeout: 120000 }, async (t) => {
  const { page, errors } = await phoneWithChat(t, 'next-back-list');
  const drawer = page.getByRole('dialog', { name: 'Chats' });
  assert.equal(await drawer.count(), 0);
  // The entry Back takes is added at the first tap, not on load: Safari skips one a page added before any (an iPhone's Back
  // left P9 and loaded it again). Playwright's goBack does not skip it, so the test reads the entry itself.
  assert.equal(await page.evaluate(() => !!history.state?.p9chat), false, 'no entry before a tap');
  // A touchend or click that the browser does not count as a gesture (a scroll's end, Escape) does not add it either.
  // Chromium under test counts every synthetic touch, so the browser's word is stubbed for this part.
  await page.evaluate(() => { window.gesture = false; Object.defineProperty(navigator, 'userActivation', { configurable: true, get: () => ({ hasBeenActive: window.gesture }) });
    window.dispatchEvent(new Event('touchend')); window.dispatchEvent(new Event('click')); });
  await page.waitForTimeout(300);
  assert.equal(await page.evaluate(() => !!history.state?.p9chat), false, 'no entry after a touch that was no gesture');
  await page.evaluate(() => { delete navigator.userActivation; });
  await page.locator('[data-slot="thread-scroll"]').click({ position: { x: 20, y: 20 } });
  await page.waitForFunction(() => history.state?.p9chat === true, null, { timeout: 5000 });
  await page.goBack();
  await drawer.waitFor({ timeout: 10000 });
  assert.equal(new URL(page.url()).pathname, '/next/', 'still in P9');
  await shot(page, 'phone-next-back-list');
  // A chat picked from the list: Back opens the list again.
  await drawer.getByText('Claude', { exact: true }).first().click();
  await drawer.waitFor({ state: 'detached', timeout: 10000 });
  await page.goBack();
  await drawer.waitFor({ timeout: 10000 });
  assert.equal(new URL(page.url()).pathname, '/next/');
  // The list opened with the menu button: Back closes it, and the next Back opens it again.
  await drawer.getByText('Claude', { exact: true }).first().click();
  await drawer.waitFor({ state: 'detached', timeout: 10000 });
  await page.getByRole('button', { name: 'Open threads sidebar' }).click();
  await drawer.waitFor({ timeout: 10000 });
  await page.goBack();
  await drawer.waitFor({ state: 'detached', timeout: 10000 });
  assert.equal(new URL(page.url()).pathname, '/next/');
  await page.goBack();
  await drawer.waitFor({ timeout: 10000 });
  assert.deepEqual(errors, []);
});

test('a phone\'s /next shows Jump to latest once scrolled well up a chat, and one tap goes back to the bottom', { timeout: 150000 }, async (t) => {
  const { server, page, errors, chat } = await phoneWithChat(t, 'next-jump-latest');
  for (let i = 0; i < 12; i++) assert.equal((await server.desk('/chat/' + chat + '/prompt', 'POST', { text: 'line ' + i + ' ' + 'word '.repeat(60) })).status, 202);
  await page.getByText(/^echo:line 11 /).first().waitFor({ timeout: 60000 });
  const jump = page.getByRole('button', { name: 'Jump to the latest message' });
  assert.equal(await jump.count(), 0, 'not at the bottom');
  const scroller = page.locator('[data-slot="thread-scroll"]');
  await scroller.evaluate((el) => { el.scrollTop = 0; el.dispatchEvent(new Event('scroll')); });
  await jump.waitFor({ timeout: 5000 });
  await shot(page, 'phone-next-jump-latest');
  await jump.click();
  await page.waitForFunction(() => { const el = document.querySelector('[data-slot="thread-scroll"]'); return el.scrollHeight - el.scrollTop - el.clientHeight < 4; }, null, { timeout: 5000 });
  await jump.waitFor({ state: 'detached', timeout: 5000 });
  assert.deepEqual(errors, []);
});

test('a phone\'s /next shows the running turn\'s latest step over the box, wherever the chat is scrolled; Stop takes it away', { timeout: 120000 }, async (t) => {
  const { server, page, errors, chat } = await phoneWithChat(t, 'next-now-step');
  const now = page.locator('[data-slot="now-step"]');
  assert.equal(await now.count(), 0, 'nothing runs yet');
  assert.equal((await server.desk('/chat/' + chat + '/prompt', 'POST', { text: 'long step' })).status, 202);
  await now.waitFor({ timeout: 30000 });
  assert.equal(await now.innerText(), 'Building the app');
  // Blue, as everything running is (--ring).
  assert.equal(await now.evaluate((el) => { const i = el.appendChild(document.createElement('i')); i.style.color = 'var(--ring)'; const same = getComputedStyle(i).color === getComputedStyle(el).color; i.remove(); return same; }), true);
  await page.locator('[data-slot="thread-scroll"]').evaluate((el) => { el.scrollTop = 0; });
  assert.ok(await now.isVisible(), 'still in view scrolled up');
  await shot(page, 'phone-next-now-step');
  // A follow-up sent meanwhile waits for the turn's end; the step stays.
  const box = page.locator('[data-slot="chat-dock"] textarea').first();
  await box.fill('after the build');
  await box.press('Enter');
  await page.getByText('after the build', { exact: true }).first().waitFor({ timeout: 10000 });
  await page.waitForTimeout(500);
  assert.equal(await now.innerText(), 'Building the app', 'a held message does not hide the step');
  await server.desk('/chat/' + chat + '/cancel', 'POST', {});
  await now.waitFor({ state: 'detached', timeout: 30000 });
  // The next turn makes no step: the stopped turn's step is not shown for it.
  await page.waitForTimeout(500);
  assert.equal((await server.desk('/chat/' + chat + '/prompt', 'POST', { text: 'long quiet' })).status, 202);
  await page.waitForTimeout(1500);
  assert.equal(await now.count(), 0, 'no step from an earlier turn');
  await server.desk('/chat/' + chat + '/cancel', 'POST', {});
  assert.deepEqual(errors, []);
});

// The line stays between steps: going and coming back at each one moved the whole chat up and down a line every few
// seconds (seen on an iPhone). The spinner shows only while a step runs.
test('a phone\'s /next keeps the step line over the box between steps, so the chat does not jump', { timeout: 120000 }, async (t) => {
  const { server, page, errors, chat } = await phoneWithChat(t, 'next-now-step-gaps');
  const now = page.locator('[data-slot="now-step"]');
  assert.equal((await server.desk('/chat/' + chat + '/prompt', 'POST', { text: 'steps with gaps' })).status, 202);
  await now.waitFor({ timeout: 30000 });
  const seen = await page.evaluate(() => new Promise((done) => {
    const dock = document.querySelector('[data-slot="dock-column"]'), out = { heights: new Set(), running: new Set(), labels: new Set(), missing: 0 };
    const id = setInterval(() => {
      const line = document.querySelector('[data-slot="now-step"]');
      out.heights.add(Math.round(dock.getBoundingClientRect().height));
      if (!line) out.missing++; else { out.running.add(line.dataset.running === 'true'); out.labels.add(line.textContent); }
    }, 50);
    setTimeout(() => { clearInterval(id); done({ heights: [...out.heights], running: [...out.running], labels: out.labels.size, missing: out.missing }); }, 3000);
  }));
  assert.equal(seen.missing, 0, 'the line never goes while the turn runs');
  assert.deepEqual(seen.heights.length, 1, 'the box never changes height: ' + seen.heights.join(', '));
  assert.deepEqual(seen.running.sort(), [false, true], 'seen both while a step ran and between steps');
  assert.ok(seen.labels > 1, 'it moved on to later steps');
  await server.desk('/chat/' + chat + '/cancel', 'POST', {});
  await now.waitFor({ state: 'detached', timeout: 30000 });
  assert.deepEqual(errors, []);
});

// A phone has no New chats page and cannot read its defaults: the effort a new chat starts on, saved on the desktop,
// is marked from the daemon's own model lists (their mark), not the agent's start value.
test('a phone\'s /next model menu marks the effort saved as the New chats default on the desktop', { timeout: 120000 }, async (t) => {
  const { server, page, errors } = await phoneWithChat(t, 'next-start-mark');
  const saved = await server.desk('/start-defaults', 'POST', { set: { claude: { effort: 'high' } } });
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  await page.reload();
  await page.getByText('echo:hello from the desk', { exact: true }).waitFor({ timeout: 30000 });
  await page.getByRole('button', { name: 'Model and reasoning menu' }).first().click();
  const col = page.locator('[data-slot="model-reasoning-column"]');
  await col.locator('[data-effort="high"]').filter({ hasText: 'High (Default)' }).waitFor({ timeout: 15000 });
  assert.deepEqual(await col.locator('[data-effort]').evaluateAll(b => b.map(x => x.textContent.trim())), ['Low', 'Medium', 'High (Default)'], 'the saved effort, not the agent\'s own Medium');
  await shot(page, 'phone-next-start-mark');
  assert.deepEqual(errors, []);
});

// The old phone's controls, on /next's phone: the agent's speed (its Fast mode picker) goes with the next send; an optional
// question's choice starts at "No answer" and is left out of the reply; a loosened mode's warning is red at its edge and
// its Turn on is solid red, as the old phone's and the desktop's.
test('a phone\'s /next picks the agent\'s speed for the next send, starts an optional choice at No answer, and warns in red', { timeout: 120000 }, async (t) => {
  const { page, errors, chat } = await phoneWithChat(t, 'next-parity-pick');
  const posts = [];
  page.on('request', (r) => { if (r.method() === 'POST' && new URL(r.url()).pathname === `/chat/${chat}/prompt`) posts.push(r.postDataJSON()); });
  const trigger = page.getByRole('button', { name: 'Model and reasoning menu' }).first(), pop = page.locator('[data-slot="model-menu-popover"]');
  await trigger.click();
  const speed = pop.getByRole('group', { name: 'Response speed' });
  await speed.waitFor({ timeout: 15000 });
  assert.deepEqual(await speed.getByRole('button').allTextContents(), ['On', 'Off (Default)'], 'the fake agent\'s Fast mode options, its start value marked');
  await speed.getByRole('button', { name: 'On', exact: true }).click();
  await page.keyboard.press('Escape');
  const box = page.locator('[data-slot="chat-dock"] textarea').first();
  await box.fill('ask');
  await box.press('Enter');
  const form = page.locator('[data-slot="question-form"]');
  await form.waitFor({ timeout: 30000 });
  assert.equal(posts.at(-1)?.config?.fast, 'on', 'the speed went with the send');
  const colour = form.getByRole('group', { name: 'colour' });
  assert.deepEqual(await colour.getByRole('button').allTextContents(), ['No answer', 'red', 'blue']);
  assert.equal(await colour.getByRole('button', { name: 'No answer' }).getAttribute('aria-pressed'), 'true', 'an optional choice starts at No answer');
  await colour.getByRole('button', { name: 'red' }).click();
  await colour.getByRole('button', { name: 'No answer' }).click();
  assert.equal(await colour.getByRole('button', { name: 'No answer' }).getAttribute('aria-pressed'), 'true', 'and goes back to it');
  await shot(page, 'phone-next-optional-choice');
  await form.getByRole('button', { name: 'Submit answer' }).click();
  const said = page.getByText(/^ask:\{"action":"accept"/);
  await said.waitFor({ timeout: 30000 });
  assert.doesNotMatch(await said.textContent(), /colour/, 'No answer is left out of the reply');
  // A loosened mode asks first: the dialog's edge and Turn on are the red of its title.
  await trigger.click();
  await pop.locator('[data-slot="permissions-trigger"]').click();
  const panel = pop.locator('[data-slot="permissions-panel"]');
  await panel.locator('[title="Bypass permissions"]').click();
  const warn = page.locator('[data-slot="mode-ask"]');
  await warn.waitFor();
  const red = await warn.locator('h2').evaluate(h => getComputedStyle(h).color);
  const edge = await warn.evaluate(d => [getComputedStyle(d).borderTopColor, getComputedStyle(d).borderTopWidth, getComputedStyle(d).borderTopStyle]);
  assert.deepEqual(edge.slice(0, 2), [red, '2px'], 'a red edge: ' + JSON.stringify(edge));
  assert.equal(await warn.getByRole('button', { name: 'Turn on', exact: true }).evaluate(b => getComputedStyle(b).backgroundColor), red, 'Turn on is solid red');
  await shot(page, 'phone-next-mode-warning');
  await warn.getByRole('button', { name: 'Cancel', exact: true }).click();
  assert.deepEqual(errors, []);
});

// An agent's pictures on the phone: a tool's shows once, in view, while its steps stay folded; a tap opens a picture full
// screen and another tap closes it.
test('a phone\'s /next shows a tool\'s picture once while its steps stay folded, and opens and closes a picture full screen with a tap', { timeout: 120000 }, async (t) => {
  const { page, errors } = await phoneWithChat(t, 'next-parity-pictures', { hasTouch: true });
  const box = page.locator('[data-slot="chat-dock"] textarea').first(), send = page.locator('[data-slot="chat-dock"] button[aria-label="Send"]');
  await box.fill('images in steps');
  await send.tap(); // a touch screen's Enter is a new line
  const tool = page.locator('img[alt="Picture from a tool"]'); // inside its full-size button, so no img role of its own
  await tool.waitFor({ timeout: 30000 }).catch(async (e) => {
    const seen = await page.evaluate(() => ({ imgs: [...document.querySelectorAll('img')].map(i => [i.alt, i.src.slice(0, 40)]), text: document.querySelector('main')?.innerText.slice(-600) }));
    throw new Error(e.message.split('\n')[0] + ' | ' + JSON.stringify(seen) + ' | ' + JSON.stringify(errors));
  });
  assert.equal(await tool.count(), 1, 'the picture shows once');
  assert.ok(await tool.isVisible(), 'in view');
  assert.equal(await page.locator('[data-slot="step-group"] [aria-expanded="true"]').count(), 0, 'the steps stay folded');
  await shot(page, 'phone-next-tool-picture');
  await box.fill('images');
  await send.tap();
  const thumbs = page.getByRole('button', { name: 'Show the picture full size' });
  await page.waitForFunction(() => document.querySelectorAll('[aria-label="Show the picture full size"]').length >= 3, null, { timeout: 30000 });
  const view = page.locator('[data-slot="picture-view"]');
  await thumbs.last().tap();
  const big = view.locator('img').first();
  await big.waitFor();
  await view.evaluate((el) => Promise.all(el.getAnimations({ subtree: true }).map((a) => a.finished))); // it fades in as it opens
  const vp = page.viewportSize(), b = await view.boundingBox();
  assert.ok(b.width >= vp.width - 2 && b.height >= vp.height - 2, `full screen: ${JSON.stringify(b)} in ${JSON.stringify(vp)}`);
  await shot(page, 'phone-next-picture-full');
  await big.tap();
  await view.waitFor({ state: 'detached' });
  assert.deepEqual(errors, []);
});

// A long paste on the phone: over 5000 characters it goes as pasted.txt, four files a message (a fifth stays text in the
// box); offline, a message with a file is refused, not queued on the phone, and keeps its words and files.
test('a phone\'s /next sends a long paste as pasted.txt, four files a message, and refuses a file while offline', { timeout: 120000 }, async (t) => {
  const { page, errors, chat } = await phoneWithChat(t, 'next-parity-paste');
  const posts = [];
  page.on('request', (r) => { if (r.method() === 'POST' && new URL(r.url()).pathname === `/chat/${chat}/prompt`) posts.push(r.postDataJSON()); });
  const box = page.locator('[data-slot="chat-dock"] textarea').first(), chips = page.locator('[data-slot="attach-chip"]');
  const paste = (text) => box.evaluate((ta, text) => { ta.focus(); const dt = new DataTransfer(); dt.setData('text/plain', text); return !ta.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true })); }, text); // true: the page took it
  // A script's paste event inserts nothing itself, so "stays text" is the page leaving the paste to the browser.
  assert.equal(await paste('x'.repeat(5000)), false, '5000 characters are left to paste as text');
  await page.waitForTimeout(300);
  assert.equal(await chips.count(), 0, '5000 characters attach nothing');
  for (let i = 1; i <= 4; i++) { await paste(String(i).repeat(5001)); await chips.nth(i - 1).waitFor(); }
  assert.deepEqual(await chips.allTextContents(), Array(4).fill('pasted.txt'));
  await paste('5'.repeat(5001));
  await page.waitForFunction(() => document.querySelector('[data-slot="chat-dock"] textarea')?.value.length === 5001, null, { timeout: 5000 });
  assert.equal(await chips.count(), 4, 'a fifth file does not attach: it goes in the box as text');
  await box.fill('four pasted');
  await shot(page, 'phone-next-pasted');
  // Offline: refused, with the words and files kept.
  await page.evaluate(() => { Object.defineProperty(navigator, 'onLine', { get: () => false, configurable: true }); dispatchEvent(new Event('offline')); });
  const before = posts.length;
  await box.press('Enter');
  await page.getByText(/Not sent: attachments go only with a message sent now\. Send again when this phone is online\./).waitFor({ timeout: 10000 });
  assert.equal(posts.length, before, 'nothing went');
  assert.equal(await chips.count(), 4, 'the files are kept');
  assert.equal(await box.inputValue(), 'four pasted', 'the words are kept');
  assert.equal(await page.evaluate(() => Object.keys(localStorage).filter(k => k.startsWith('p9-queue:')).length), 0, 'not queued on the phone');
  await shot(page, 'phone-next-offline-file');
  // Online again, it goes with its four files.
  await page.evaluate(() => { Object.defineProperty(navigator, 'onLine', { get: () => true, configurable: true }); dispatchEvent(new Event('online')); });
  await box.press('Enter');
  for (let i = 0; i < 50 && posts.length === before; i++) await page.waitForTimeout(200);
  assert.equal(posts.at(-1)?.text, 'four pasted');
  assert.deepEqual((posts.at(-1)?.files ?? []).map(f => f.name), Array(4).fill('pasted.txt'));
  assert.deepEqual(errors, []);
});

test('a phone\'s /next starts a chat on a provider profile from an empty chat\'s model menu', { timeout: 150000 }, async (t) => {
  const { server, page, errors, session } = await phoneWithChat(t, 'next-profile-chat');
  const saved = await server.desk('/profiles', 'POST', { name: 'Far Cloud', baseUrl: 'https://models.example.test/api/', models: ['glm-5.3', 'kimi-k3:cloud'], key: 'sk-profile-test-phone-0001' });
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  // /profiles/names holds a profile's id, name and model names only, with a session; a model the profile does not list
  // makes no chat.
  const id = saved.body.profile.id, names = await server.remote('/profiles/names', { session });
  assert.deepEqual(names.body, { profiles: [{ id, name: 'Far Cloud', models: ['glm-5.3', 'kimi-k3:cloud'] }] });
  for (const never of ['models.example.test', 'sk-profile-test-phone-0001', 'baseUrl', 'secret', 'command']) assert.ok(!names.text.includes(never), 'the phone\'s read holds ' + never);
  assert.equal((await server.remote('/profiles/names')).status, 401);
  const before = (await server.desk('/chat')).body.conversations.length;
  assert.equal((await server.remote('/chat', { method: 'POST', session, body: { provider: 'claude', profile: id, model: 'not-a-listed-model' }, headers: { 'x-p9-op': crypto.randomUUID() } })).status, 400);
  assert.equal((await server.desk('/chat')).body.conversations.length, before, 'a refused profile chat was made');
  await page.reload();
  await page.getByText('echo:hello from the desk', { exact: true }).waitFor({ timeout: 30000 });
  await page.getByRole('button', { name: 'Open threads sidebar' }).click();
  await page.getByRole('dialog', { name: 'Chats' }).getByRole('button', { name: /^New chat/ }).click();
  // Words typed in the empty chat go with it to the chat that replaces it, and are kept under that one.
  await page.getByText('echo:hello from the desk', { exact: true }).waitFor({ state: 'detached', timeout: 10000 });
  const box = page.locator('[data-slot="chat-dock"] textarea').first();
  await box.fill('for the far cloud');
  await page.getByRole('button', { name: 'Model and reasoning menu' }).first().click();
  const tab = page.locator('[data-slot="model-menu-popover"]').getByRole('button', { name: 'Far Cloud', exact: true });
  await tab.waitFor({ timeout: 15000 });
  await tab.click();
  await shot(page, 'phone-next-profile-menu');
  // The rows still move after the tab is pressed, so a press now could land on the model above.
  const model = page.getByText('kimi-k3:cloud', { exact: true }).first(); await model.waitFor();
  await page.locator('[data-slot="model-menu-popover"]').evaluate((el) => Promise.all(el.getAnimations({ subtree: true }).map((a) => a.finished.catch(() => {}))));
  await model.click();
  const made = async () => (await server.desk('/chat')).body.conversations?.find((c) => c.profile?.name === 'Far Cloud');
  for (let i = 0; i < 50 && !(await made()); i++) await page.waitForTimeout(200);
  const chat = await made();
  assert.ok(chat, 'a chat on the profile was made');
  assert.equal(chat.profile.model, 'kimi-k3:cloud');
  await page.waitForFunction(() => document.querySelector('[data-slot="chat-dock"] textarea')?.value === 'for the far cloud', null, { timeout: 10000 });
  await page.waitForTimeout(700);
  const kept = await page.evaluate(() => new Promise((resolve) => { const o = indexedDB.open('p9-next-drafts', 2); o.onsuccess = () => { const st = o.result.transaction('chats').objectStore('chats'), v = st.getAll(), k = st.getAllKeys(); k.transaction.oncomplete = () => { o.result.close(); resolve(Object.fromEntries(k.result.map((key, n) => [key, v.result[n].text]))); }; }; }));
  assert.deepEqual(kept, { [chat.id]: 'for the far cloud' }, 'kept under the new chat only');
  assert.ok(!(await page.content()).includes('models.example.test'), 'the page holds the base URL');
  assert.deepEqual(errors, []);
});

// A touch drag drawn as the screen sends one: start, a few moves, end.
async function drag(page, from, to) {
  const cdp = await page.context().newCDPSession(page);
  const at = (x, y) => ({ touchPoints: [{ x, y }] });
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', ...at(from.x, from.y) });
  for (let i = 1; i <= 5; i++) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', ...at(from.x + (to.x - from.x) * i / 5, from.y + (to.y - from.y) * i / 5) });
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
}

// The left half, not the edge: the outer strip is iOS Safari's own Back swipe.
test('a phone\'s /next opens the Chats list on a swipe right from the left half, and not from the right half, the outer edge or a mostly-down one', { timeout: 120000 }, async (t) => {
  const { page, errors } = await phoneWithChat(t, 'next-edge-swipe', { hasTouch: true });
  const chats = page.getByRole('dialog', { name: 'Chats' });
  const y = 300;
  await drag(page, { x: 210, y }, { x: 380, y });
  await drag(page, { x: 8, y }, { x: 200, y });
  await drag(page, { x: 60, y }, { x: 110, y: y + 140 });
  await page.waitForTimeout(300);
  assert.equal(await chats.count(), 0, 'a swipe from the right half, from the outer 20 px, and one more down than right, leave the chat');
  // A window open over the page (an ask, a menu): a swipe on its backdrop at the edge, outside the window itself, leaves it.
  await page.evaluate(() => { const d = document.createElement('div'); d.id = 'over'; d.setAttribute('role', 'alertdialog'); d.style.cssText = 'position:fixed;left:40px;top:100px;width:200px;height:100px'; document.body.append(d); });
  await drag(page, { x: 60, y }, { x: 250, y: y + 10 });
  // Something scrolled sideways under the finger (a code block): the drag scrolls it back, the list stays shut.
  await page.evaluate(() => { document.getElementById('over').remove(); const w = document.createElement('div'); w.id = 'wide';
    w.style.cssText = 'position:fixed;left:0;top:250px;width:300px;height:120px;overflow-x:auto'; w.innerHTML = '<div style="width:900px;height:100px"></div>'; document.body.append(w); w.scrollLeft = 100; });
  await drag(page, { x: 60, y }, { x: 250, y: y + 10 });
  await page.waitForTimeout(300);
  assert.equal(await chats.count(), 0, 'not with a window open, nor on something scrolled sideways');
  await page.evaluate(() => document.getElementById('wide').remove());
  await drag(page, { x: 150, y }, { x: 300, y: y + 10 });
  await chats.waitFor({ timeout: 5000 });
  await shot(page, 'phone-next-edge-swipe');
  assert.deepEqual(errors, []);
});

// Alerts: the browser's own sign-up with a push company needs the internet and a person's yes, so both are stood in for;
// the page, the service worker's handlers and the daemon's routes are the real ones.
const pushStandIn = () => {
  window.asked = 0;
  let sub = null, said = localStorage.getItem('t-said') ?? 'default';
  Object.defineProperty(Notification, 'permission', { get: () => said, configurable: true });
  Notification.requestPermission = async () => { window.asked += 1; said = localStorage.getItem('t-answer') ?? 'granted'; localStorage.setItem('t-said', said); return said; };
  const b64 = (n, first) => btoa(String.fromCharCode(...Uint8Array.from({ length: n }, (_, i) => (i ? 7 : first)))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const made = (key) => ({ endpoint: 'https://fcm.googleapis.com/fcm/send/stand-in', options: { applicationServerKey: key },
    toJSON: () => ({ keys: { p256dh: b64(65, 4), auth: b64(16, 1) } }), unsubscribe: async () => { sub = null; return true; } });
  PushManager.prototype.getSubscription = async () => sub;
  PushManager.prototype.subscribe = async ({ applicationServerKey }) => (sub = made(applicationServerKey.buffer ?? applicationServerKey));
};

// The offer of alerts is a toast that stays until it is answered, so a toast that blocked the swipe blocked it for good.
test('a phone\'s /next opens the Chats list on a swipe beside a toast, and a swipe on the toast only dismisses it', { timeout: 120000 }, async (t) => {
  const { server, page, errors } = await phoneWithChat(t, 'next-swipe-toast', { hasTouch: true });
  const chats = page.getByRole('dialog', { name: 'Chats' }), toast = page.locator('[data-slot="toast"]');
  await page.context().addInitScript(pushStandIn);
  await page.reload();
  await page.getByText('echo:hello from the desk', { exact: true }).waitFor({ timeout: 30000 });
  // Another chat waits, so the offer comes up over this one.
  const other = (await server.desk('/chat', 'POST', { provider: 'claude' })).body.conversation;
  assert.equal((await server.desk('/chat/' + other + '/prompt', 'POST', { text: 'permission' })).status, 202);
  await toast.filter({ hasText: 'Get an alert when a chat needs you?' }).waitFor({ timeout: 30000 });
  await page.waitForTimeout(700); // its slide in
  await shot(page, 'phone-next-swipe-toast');
  await drag(page, { x: 150, y: 300 }, { x: 300, y: 310 });
  await chats.waitFor({ timeout: 5000 });
  await page.keyboard.press('Escape');
  await chats.waitFor({ state: 'detached', timeout: 5000 });
  const at = await toast.boundingBox(), y = at.y + at.height / 2;
  // Watched, not looked at after: a list that opened under the finger could be shut again by the same swipe's end.
  await page.evaluate(() => { window.opened = 0; new MutationObserver((all) => { for (const m of all) for (const n of m.addedNodes) if (n.nodeType === 1 && (n.matches('[role=dialog]:not([data-slot=toast])') || n.querySelector('[role=dialog]:not([data-slot=toast])'))) window.opened += 1; }).observe(document.body, { childList: true, subtree: true }); });
  await drag(page, { x: 60, y }, { x: 250, y });
  await toast.waitFor({ state: 'detached', timeout: 5000 });
  await page.waitForTimeout(300);
  assert.equal(await page.evaluate(() => window.opened), 0, 'the swipe that dismisses a toast does not open the Chats list, not even for a moment');
  assert.deepEqual(errors, []);
});

// The bar: nobody is sent to a terminal (ported from phone-no-terminal.test.mjs, the old phone page). tmux missing where P9
// runs: the phone cannot carry the admin password, so its Terminal says in words that this step is finished in the P9
// desktop app on a computer: no command, no terminal button, no Copy. The daemon's /terminals answers tmux-not-found (routed).
test('no terminal backend: a phone\'s /next Terminal says so with the daemon\'s reason, never Not connected, and New does not change it', { timeout: 120000 }, async (t) => {
  const server = await remoteDaemon(t, { setup, args: ['--terminal-platform', 'none'] });
  const { page, errors } = await phonePage(t, server, 'next-no-backend');
  await page.locator('[data-slot="phone-nav"]').getByRole('button', { name: 'Terminal', exact: true }).click();
  const note = page.locator('[data-slot="dev-terminal-note"]'), state = page.locator('[data-slot="dev-terminal-state"]');
  const want = "Terminal isn't available on this computer yet: P9 has no terminal for this system yet.";
  await note.filter({ hasText: want }).waitFor({ timeout: 20000 });
  const before = await state.innerText();
  assert.doesNotMatch(before, /Not connected/);
  const make = page.locator('[data-slot="dev-terminal"]').getByRole('button', { name: 'New terminal' });
  if (await make.isEnabled()) await make.click();
  await page.waitForTimeout(500);
  assert.equal(await note.innerText(), want);
  assert.equal(await state.innerText(), before);
  await shot(page, 'phone-next-no-backend');
  assert.deepEqual(errors, []);
});

test('tmux missing: a phone\'s /next Terminal says to finish setup in the P9 desktop app, with no command, terminal button or Copy', { timeout: 120000 }, async (t) => {
  const { page, errors } = await phoneWithChat(t, 'next-no-tmux');
  await page.route(/\/terminals(\?.*)?$/, (route) => route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: 'tmux-not-found' }) }));
  await page.locator('[data-slot="phone-nav"]').getByRole('button', { name: 'Terminal', exact: true }).click();
  const note = page.locator('[data-slot="dev-terminal-note"]');
  await note.waitFor({ timeout: 20000 });
  assert.equal(await note.innerText(), 'Terminals need tmux, and the computer P9 runs on does not have it. Installing it needs an admin password, so finish this step in the P9 desktop app on a computer: Settings → Setup → Terminal. Then press Refresh.');
  assert.equal(await page.locator('[data-slot="dev-terminal-state"]').innerText(), 'tmux not found', 'the bar is one short line');
  const shown = await page.locator('body').innerText();
  assert.doesNotMatch(shown, /sudo|apt|dnf|pacman|zypper|install tmux/, 'no command on the page');
  assert.doesNotMatch(shown, /Run in a terminal|\bCopy\b/, 'no terminal button, no Copy');
  await shot(page, 'phone-next-no-tmux');
  assert.deepEqual(errors, []);
});

// The service worker (apps/web/public/sw.js) keeps the build's /_astro/ files, so
// after the first load a next open, a reload or a new sign-in reads none of them again; and a page it did not take over (a hard
// reload) asks it to (pages/next.astro).
test('the phone\'s /next reads its app files once; a next open, a reload or a new sign-in reads none again, and a page the worker did not take over asks it to', { timeout: 120000 }, async (t) => {
  const server = await remoteDaemon(t, {});
  const { page } = await phonePage(t, server, 'next-load', { serviceWorkers: 'allow' });
  const context = page.context();
  let seen = [], kept = 0, loads = 0;
  context.on('requestfinished', async (request) => {
    const at = loads; // an answer still pending when the next load starts counts for the load it belonged to, not that one
    const response = await request.response().catch(() => null), sizes = await request.sizes().catch(() => null);
    if (at !== loads) return;
    if (response?.fromServiceWorker()) { if (new URL(request.url()).pathname.startsWith('/_astro/')) kept++; return; } // answered by the worker: not read over the network
    if (!response) return;
    seen.push({ url: new URL(request.url()).pathname, status: response.status(), kb: Math.max(0, sizes?.responseBodySize ?? 0) / 1024 }); // a cache hit says -1
  });
  const appKb = () => Math.round(seen.filter(r => r.url.startsWith('/_astro/') && r.status === 200).reduce((s, r) => s + r.kb, 0));
  const load = async (name, go) => {
    seen = []; kept = 0; loads++;
    await go();
    await page.waitForFunction(() => document.readyState === 'complete');
    await page.waitForTimeout(3000); // the phone keeps a live connection open: networkidle never comes
    const kb = appKb();
    console.log('P9_LOAD ' + JSON.stringify({ name, requests: seen.length, appKb: kb, kept }));
    assert.ok(kept > 0, name + ': the worker served the app files'); // so the 0 below is the worker's, not a load that read none
    return kb;
  };
  // phonePage loaded /next twice already (sign-in, then the CSRF reload); the worker takes the page over and keeps the files.
  await page.waitForFunction(() => navigator.serviceWorker.controller !== null, null, { timeout: 20000 });
  // The click-only code loads a little after the page (live-store.mjs run): the worker keeps it too, so it is read once like the rest.
  const clickCode = () => page.evaluate(async () => { for (const key of await caches.keys()) if ((await (await caches.open(key)).keys()).some((r) => /\/store-clicks[-.]/.test(r.url))) return true; return false; });
  for (let i = 0; !(await clickCode()); i++) { assert.ok(i < 100, 'the worker keeps the click-only code'); await page.waitForTimeout(200); }
  assert.equal(await load('next-open', () => page.goto(server.origin + '/next/')), 0, 'a next open reads no app file again');
  assert.equal(await load('reload', () => page.reload()), 0, 'a reload reads no app file again');
  assert.equal(await load('new-login', async () => { await page.goto(server.origin + '/login'); await page.goto(server.origin + '/next/'); }), 0, 'a new sign-in reads no app file again');
  // A hard reload leaves the page outside the worker; the page asks it to take over.
  const cdp = await context.newCDPSession(page);
  await cdp.send('Page.reload', { ignoreCache: true });
  await page.waitForFunction(() => performance.getEntriesByType('navigation')[0]?.type === 'reload' && document.readyState === 'complete', null, { timeout: 20000 });
  await page.waitForFunction(() => navigator.serviceWorker.controller !== null, null, { timeout: 10000 });
});

// A visual reply on the phone: inline at the reply's full width in the daemon's /frame/ page, P9's theme in it, a table's
// number columns right; full screen on tap, back with the close button. Light and dark are shot.
test('a phone draws a visual reply inline, full width, and opens it full screen', { timeout: 120000 }, async (t) => {
  const server = await remoteDaemon(t, { setup });
  const chat = (await server.desk('/chat', 'POST', { provider: 'claude' })).body.conversation;
  const F = '```';
  const text = `Here:\n\n| Step | Time |\n|---|---|\n| Build | 8.1 s |\n| Test | 820 ms |\n\n${F}html artifact Week\n<table><tr><th>Day</th><th>Runs</th></tr><tr><td>Mon</td><td data-num>12</td></tr></table><p>Read <a id="a" href="#">more</a> or <a id="b" href="/frame/?next">docs</a></p>\n${F}\n`;
  assert.equal((await server.desk('/chat/' + chat + '/prompt', 'POST', { text })).status, 202);
  const { page, errors } = await phonePage(t, server, 'visual');
  const visual = page.locator('[data-slot="visual"]');
  await visual.frameLocator('iframe').locator('#a').waitFor({ timeout: 30000 });
  assert.equal(await visual.locator('iframe').getAttribute('sandbox'), 'allow-scripts');
  const md = await page.locator('[data-md]').filter({ hasText: 'Build' }).boundingBox(), vb = await visual.locator('iframe').boundingBox();
  assert.ok(vb.width >= md.width - 2, `full width: ${vb.width} of ${md.width}`);
  assert.equal(await page.locator('[data-md] td', { hasText: '8.1 s' }).evaluate((c) => getComputedStyle(c).textAlign), 'right');
  assert.equal(await visual.frameLocator('iframe').locator('[data-num]').evaluate((c) => getComputedStyle(c).textAlign), 'right');
  for (const dark of [true, false]) {
    await visual.scrollIntoViewIfNeeded();
    await page.evaluate((d) => document.documentElement.classList.toggle('dark', d), dark);
    await page.waitForTimeout(500); // the theme's colour fade, and the frame's first paint once in view
    assert.equal(await visual.frameLocator('iframe').locator('#a').evaluate((a) => getComputedStyle(a).color), dark ? 'rgb(140, 166, 236)' : 'rgb(58, 95, 200)', 'a link is P9\'s blue');
    if (!process.env.GITHUB_ACTIONS) console.log(`P9_SHOT phone-visual-${dark ? 'dark' : 'light'} ` + (await page.screenshot()).toString('base64'));
  }
  await visual.getByRole('button', { name: 'Full screen: Week' }).tap().catch(() => visual.getByRole('button', { name: 'Full screen: Week' }).click());
  const view = page.locator('[data-slot="artifact-view"][data-full]');
  await view.waitFor({ timeout: 10000 });
  await page.frameLocator('[data-slot="artifact-view"] iframe').locator('#a').waitFor({ timeout: 15000 });
  await page.keyboard.press('Escape');
  await view.waitFor({ state: 'detached' });
  // A link in the visual loads another page in its frame: P9 puts the frame back and says so, and that is P9's own line,
  // not a failure for the agent to fix, so no report goes out.
  await visual.frameLocator('iframe').locator('#b').click();
  await visual.getByRole('alert').filter({ hasText: 'another page' }).waitFor({ timeout: 10000 });
  await page.waitForTimeout(3000);
  assert.equal(await page.getByText('A visual in your reply failed').count(), 0, 'a stopped navigation is not reported');
  assert.deepEqual(errors, []);
});

test('a phone shows the agent\'s guess as a line above the box: a tap puts it in the box and sends nothing, Send sends it once', { timeout: 120000 }, async (t) => {
  const server = await remoteDaemon(t, { setup });
  const id = (await server.desk('/chat', 'POST', { provider: 'claude' })).body.conversation;
  assert.equal((await server.desk('/chat/' + id + '/prompt', 'POST', { text: 'guess run the tests and tell me what failed' })).status, 202);
  const { device, session } = await signedIn(t, server, 'next-guess');
  const { page } = device;
  const errors = [], posts = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('request', (r) => { if (r.method() === 'POST' && r.url().endsWith('/prompt')) posts.push(r.postDataJSON().text); });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(server.origin + '/next/');
  await page.evaluate((csrf) => sessionStorage.setItem('p9-csrf', csrf), session.csrf);
  await page.reload();
  const line = page.locator('[data-slot="next-guess"]'), box = page.getByRole('textbox', { name: 'Message composer' });
  await line.waitFor({ timeout: 30000 });
  assert.equal(await line.innerText(), 'run the tests and tell me what failed');
  assert.ok((await line.boundingBox()).height >= 40, 'tall enough to tap');
  await shot(page, 'phone-next-guess');
  await line.click();
  assert.equal(await box.inputValue(), 'run the tests and tell me what failed');
  assert.equal(await box.evaluate((el) => el === document.activeElement), true, 'the keyboard opens');
  assert.equal(await line.count(), 0);
  await shot(page, 'phone-next-guess-taken');
  await page.waitForTimeout(500);
  assert.deepEqual(posts, [], 'a tap sends nothing');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await page.getByText('echo:run the tests and tell me what failed', { exact: true }).waitFor({ timeout: 30000 });
  assert.deepEqual(posts, ['run the tests and tell me what failed']);
  assert.equal(await line.count(), 0, 'a newer message is in the chat');
  assert.deepEqual(errors, []);
});

// At each iPhone size, without a keyboard, with one that shrinks the page (Android) and with one that lies over it (iOS,
// which scrolls what is visible instead): a notice is on screen and lies over none of these answers, with the
// thread at its end, and none of the message box's buttons, nor of the bars' at the top where 26rem is there to see.
async function noticeClear(page, answers, what, sizes = [[320, 568], [375, 667], [390, 844], [430, 932]], keyboards = ['', 'shrinks', 'lies over, at the top', 'lies over, scrolled']) {
  for (const [width, height] of sizes) for (const keyboard of keyboards) {
    const tall = keyboard === 'shrinks' ? height - 260 : height;
    await page.setViewportSize({ width, height: tall });
    // The page's own resize comes a frame later and works the keyboard out anew: past it before one is laid over.
    await page.waitForFunction(([w, h]) => innerWidth === w && innerHeight === h && Math.round(visualViewport.height) === h, [width, tall], { timeout: 5000 });
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))));
    await page.evaluate(async ([height, keyboard]) => {
      // As after a turn of the phone, so the page's tallest is this size's; the shrunk page keeps the full size's.
      if (!keyboard) dispatchEvent(new Event('orientationchange'));
      if (keyboard.startsWith('lies')) {
        document.documentElement.style.setProperty('--vvh', height - 260 + 'px');
        document.documentElement.style.setProperty('--vvtop', (keyboard.endsWith('top') ? 0 : 130) + 'px');
        document.body.classList.add('kbd');
      }
    }, [height, keyboard]);
    await page.waitForFunction((up) => document.body.classList.contains('kbd') === up, !!keyboard, { timeout: 5000 })
      .catch((e) => { throw new Error(`the page did not see its keyboard ${keyboard ? 'come' : 'go'}: ${what}, ${width}x${height}, ${keyboard || 'none'}`, { cause: e }); });
    await page.waitForTimeout(300);
    const under = await page.evaluate((answers) => {
      const dock = document.querySelector('[data-slot="chat-dock"]'), notices = [...document.querySelectorAll('[data-slot="toast"]')].map((n) => n.getBoundingClientRect());
      const root = document.documentElement.style, seen = parseFloat(root.getPropertyValue('--vvtop'));
      const end = () => { for (const s of document.querySelectorAll('.next-scroll')) s.scrollTop = 1e9; };
      const shown = (e) => e.getClientRects().length > 0, named = (b) => b.getAttribute('aria-label') || b.textContent.trim() || b.placeholder;
      const asked = [...document.querySelectorAll('[data-slot="ask-card"] button, [data-ask-open] button')].filter((b) => shown(b) && answers.includes(named(b)));
      const free = (b) => { const r = b.getBoundingClientRect(); return !notices.some((n) => r.left < n.right && n.left < r.right && r.top < n.bottom && n.top < r.bottom) && !document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)?.closest('[data-slot="toast"]'); };
      // Above a keyboard the answers may not all fit at once: each is scrolled to, as a finger would.
      const reach = (b) => { end(); if (document.body.classList.contains('kbd')) b.scrollIntoView({ block: 'end' }); return free(b); };
      const under = [...asked.filter((b) => !reach(b)), ...[...(parseFloat(root.getPropertyValue('--vvh')) < 416 ? [] : document.querySelectorAll('.next-topbar button, [data-slot="breadcrumb-column"] button')), ...dock.querySelectorAll('button, textarea')].filter((b) => shown(b) && !free(b))];
      end();
      return { notices: notices.filter((n) => n.top >= seen && n.bottom <= seen + parseFloat(root.getPropertyValue('--vvh'))).length, asked: asked.map(named), under: under.map(named), at: notices.map((n) => [n.top, n.bottom].map(Math.round)), box: Math.round(dock.getBoundingClientRect().top), answers: asked.map((b) => Math.round(b.getBoundingClientRect().top)) };
    }, answers);
    const where = `${what}, ${width}x${height}${keyboard ? ', a keyboard that ' + keyboard : ''}: ${JSON.stringify(under)}`;
    assert.equal(under.notices, 1, 'one notice on screen: ' + where);
    assert.deepEqual(under.asked.sort(), [...answers].sort(), 'the answers are there: ' + where);
    assert.deepEqual(under.under, [], 'nothing is under the notice: ' + where);
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await page.evaluate(() => dispatchEvent(new Event('orientationchange')));
}

test("on a phone, a notice leaves an Ask's answers free", { timeout: 120000 }, async (t) => {
  const server = await remoteDaemon(t, { setup });
  await server.desk('/asks/setting', 'POST', { on: true });
  const chat = (await server.desk('/chat', 'POST', { provider: 'claude' })).body.conversation;
  await server.desk('/chat/' + chat + '/prompt', 'POST', { text: 'mcp' });
  let entry;
  for (let after = 0, i = 0; !entry && i < 40; i++) {
    const { body } = await server.desk(`/chat/events?after=${after}&wait=2000`);
    after = body.cursor;
    const hit = body.events.find((e) => e.conversation === chat && e.data?.content?.text?.startsWith('mcp:'));
    if (hit) [entry] = JSON.parse(hit.data.content.text.slice(4));
  }
  const client = new Client({ name: 'p9-test', version: '1' });
  await client.connect(new StdioClientTransport({ command: entry.command, args: entry.args, env: Object.fromEntries(entry.env.map(({ name, value }) => [name, value])) }));
  t.after(() => client.close());
  const { device, session } = await signedIn(t, server, 'next-ask-notice');
  const { page } = device;
  await device.context.addInitScript(pushStandIn);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(server.origin + '/next/');
  await page.evaluate((csrf) => sessionStorage.setItem('p9-csrf', csrf), session.csrf);
  await page.reload();
  await page.locator('[data-slot="chat-dock"] textarea').first().waitFor({ timeout: 30000 });
  await client.callTool({ name: 'ask_user', arguments: { question: 'Ship tonight?', recommended: 'Wait', options: ['Ship', 'Wait'], ifNoAnswer: 'wait' } });
  const ask = page.locator('[data-ask-open]').first();
  await ask.waitFor({ timeout: 30000 });
  await page.locator('[data-slot="toast"]:not([data-starting-style])').filter({ hasText: 'Get an alert when a chat needs you?' }).waitFor({ timeout: 30000 });
  await noticeClear(page, ['Wait', 'Ship', 'None of these'], 'an open Ask');
  // Offline, a banner pushes the title row down, and the notice with it: a tap on the row's button opens the chat list.
  const setOnline = (on) => page.evaluate((on) => { Object.defineProperty(navigator, 'onLine', { get: () => on, configurable: true }); dispatchEvent(new Event(on ? 'online' : 'offline')); }, on);
  await setOnline(false);
  await page.locator('[data-slot="offline-banner"]').waitFor({ timeout: 5000 });
  await page.waitForTimeout(300);
  const spot = await page.getByRole('button', { name: 'Open threads sidebar' }).boundingBox();
  assert.ok((await page.locator('[data-slot="toast"]').boundingBox()).y >= spot.y + spot.height, 'the notice is below the button');
  await page.mouse.click(spot.x + spot.width / 2, spot.y + spot.height / 2);
  const list = page.getByRole('dialog', { name: 'Chats' });
  await list.waitFor({ timeout: 5000 });
  await page.keyboard.press('Escape');
  await list.waitFor({ state: 'detached', timeout: 5000 });
  await setOnline(true);
  await page.locator('[data-slot="offline-banner"]').waitFor({ state: 'detached', timeout: 15000 });
  // Answered, with the notice still up: the message box as it grows, by a suggested reply and by a file.
  await ask.getByRole('button', { name: 'Wait', exact: true }).click();
  await ask.waitFor({ state: 'detached', timeout: 15000 });
  await noticeClear(page, [], 'sideways', [[750, 342], [932, 430]], ['']);
  await server.desk('/chat/' + chat + '/prompt', 'POST', { text: 'guess run the tests and tell me what failed' });
  await page.locator('[data-slot="chat-dock"] [data-slot="next-guess"]').waitFor({ timeout: 20000 });
  await noticeClear(page, [], 'a suggested reply');
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByRole('button', { name: 'Attach file' }).first().click()]);
  await chooser.setFiles({ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('notes') });
  await page.locator('[data-slot="chat-dock"] [data-slot="attach-chip"]').waitFor({ timeout: 10000 });
  await noticeClear(page, [], 'a file attached');
});

// Usage, Files, Terminal and Bento have no message box: a notice there sits above the bottom tabs, on Terminal at the top
// (its keys are right above the tabs), and no frame of it, coming, staying or going (closed by its button), lies over a tab
// or takes its tap. While an iPhone's keyboard lies over the page, the notice is in the part still visible.
test("on a phone's Usage, Files, Terminal and Bento, a notice leaves the bottom tabs and the terminal's keys free, and is not behind a keyboard", { timeout: 120000 }, async (t) => {
  const server = await remoteDaemon(t, { setup });
  const id = (await server.desk('/chat', 'POST', { provider: 'claude' })).body.conversation;
  const { device, session } = await signedIn(t, server, 'next-tabs-notice');
  const { page } = device;
  await device.context.addInitScript(pushStandIn);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(server.origin + '/next/');
  await page.evaluate((csrf) => sessionStorage.setItem('p9-csrf', csrf), session.csrf);
  await page.reload();
  const tabs = page.locator('[data-slot="phone-nav"]'), tab = (name) => tabs.getByRole('button', { name, exact: true });
  await page.locator('[data-thread-chat]').first().waitFor({ timeout: 30000 });
  await tab('Usage').click();
  await page.locator('[data-slot="chat-dock"]').waitFor({ state: 'detached' });
  await page.evaluate(() => {
    const seen = window.__notice = { over: -Infinity, came: 0, left: 0, taps: 0 }, known = new WeakSet();
    const look = () => {
      const nav = document.querySelector('[data-slot="phone-nav"]').getBoundingClientRect();
      for (const n of document.querySelectorAll('[data-slot="toast"]')) {
        if (nav.height) seen.over = Math.max(seen.over, n.getBoundingClientRect().bottom - nav.top); // hidden while a resize reads as a keyboard
        if (!known.has(n)) { known.add(n); seen.came++; }
        if (n.hasAttribute('data-ending-style')) { seen.left++; if (getComputedStyle(n).pointerEvents !== 'none') seen.taps++; }
      }
    };
    const frame = () => { look(); requestAnimationFrame(frame); };
    frame();
    new MutationObserver(look).observe(document.body, { childList: true, subtree: true }); // from the moment one is there, before its first frame
  });
  await server.desk('/chat/' + id + '/prompt', 'POST', { text: 'permission' });
  const notice = page.locator('[data-slot="toast"]:not([data-starting-style])').filter({ hasText: 'Get an alert when a chat needs you?' });
  await notice.waitFor({ timeout: 30000 });
  const bad = [];
  // As iOS Safari does it: the page keeps its size, and only what is visible shrinks and moves.
  const keyboard = async (up) => {
    await page.evaluate((up) => {
      delete visualViewport.height; delete visualViewport.offsetTop;
      if (up) for (const [k, v] of [['height', innerHeight - 260], ['offsetTop', 130]]) Object.defineProperty(visualViewport, k, { get: () => v, configurable: true });
      visualViewport.dispatchEvent(new Event('resize'));
    }, up);
    await page.waitForFunction((up) => document.body.classList.contains('kbd') === up, up);
    await page.waitForTimeout(300);
  };
  for (const name of ['Usage', 'Files', 'Terminal', 'Bento']) {
    await tab(name).evaluate((b) => b.click()); // a tap under the notice would wait for it to go; what is covered is read below
    await tabs.locator('[aria-current="page"]', { hasText: name }).waitFor();
    if (name === 'Terminal') await page.locator('[data-slot="terminal-keys"]').waitFor({ timeout: 20000 });
    if (name !== 'Bento') await bothThemes(page, 'phone-next-notice-' + name.toLowerCase()); else await shot(page, `phone-next-notice-${name.toLowerCase()}-dark`);
    for (const [width, height] of [[844, 390], [320, 568], [390, 844]]) {
      await page.setViewportSize({ width, height });
      await page.waitForFunction((h) => innerHeight === h, height);
      await page.evaluate(() => dispatchEvent(new Event('orientationchange'))); // another size, not a keyboard, which hides the tabs
      await page.waitForFunction(() => !document.body.classList.contains('kbd'));
      await page.waitForTimeout(300);
      const at = await page.evaluate(() => {
        const nav = document.querySelector('[data-slot="phone-nav"]'), n = document.querySelector('[data-slot="toast"]').getBoundingClientRect();
        return { gap: Math.round(nav.getBoundingClientRect().top - n.bottom), top: n.top, covered: [...document.querySelectorAll((innerHeight < 416 ? '' : '.next-topbar button, [data-slot="dev-terminal"] > div:first-of-type button, ') + '[data-slot="phone-nav"] button, [data-slot="terminal-keys"] button')].filter((b) => { const r = b.getBoundingClientRect(); return r.width && [r.top + 2, r.top + r.height / 2].some((y) => !b.contains(document.elementFromPoint(r.x + r.width / 2, y))); }).map((b) => b.textContent) };
      });
      if (at.covered.length || (name === 'Terminal' ? at.top > 160 : at.gap < 4 || at.gap > 16) || at.top <= 0) bad.push(`${name}, ${width}x${height}: ${JSON.stringify(at)}`);
      if (width > height) { if (name === 'Terminal') await shot(page, 'phone-next-notice-terminal-sideways-dark'); continue; }
      await keyboard(true);
      const typing = await page.evaluate(() => {
        const n = document.querySelector('[data-slot="toast"]').getBoundingClientRect(), { offsetTop, height } = visualViewport;
        return { above: n.top - offsetTop, below: offsetTop + height - n.bottom, covered: [...document.querySelectorAll('[data-slot="terminal-keys"] button')].filter((b) => { const r = b.getBoundingClientRect(); return !b.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)); }).map((b) => b.textContent) };
      });
      if (typing.covered.length || typing.above < 0 || typing.below < 0) bad.push(`${name}, ${width}x${height}, a keyboard up: ${JSON.stringify(typing)}`);
      if (width === 390) await shot(page, `phone-next-notice-${name.toLowerCase()}-keyboard-dark`);
      await keyboard(false);
      // Its text is whole again once the keyboard is gone.
      const cut = await page.evaluate(() => { const n = document.querySelector('[data-slot="toast"]').getBoundingClientRect(); return [...document.querySelectorAll('[data-slot="toast-title"], [data-slot="toast-description"]')].map((e) => e.getBoundingClientRect()).some((r) => r.top < n.top || r.bottom > n.bottom); });
      if (cut) bad.push(`${name}, ${width}x${height}, a keyboard gone: its text is cut`);
    }
  }
  await tab('Chat').click();
  await page.locator('[data-slot="chat-dock"]').waitFor();
  await page.waitForTimeout(300);
  await shot(page, 'phone-next-notice-chat-dark');
  await page.setViewportSize({ width: 750, height: 342 });
  await page.evaluate(() => dispatchEvent(new Event('orientationchange')));
  await page.waitForTimeout(500);
  await shot(page, 'phone-next-notice-chat-sideways-dark');
  assert.deepEqual(bad, [], 'the notice sits just above the tabs (on Terminal at the top), over none of them and no key, and above a keyboard');
  await closeNotices(page);
  const seen = await page.evaluate(() => window.__notice);
  assert.ok(seen.came === 1 && seen.left > 0, `it was seen coming and leaving: ${JSON.stringify(seen)}`);
  assert.ok(seen.over <= 0, `the notice lay ${seen.over}px over the tabs`);
  assert.equal(seen.taps, 0, 'a leaving notice takes no tap');
});

test('a phone turns alerts on in Settings, picks what it gets, and turns them off; the first chat that waits offers it once', { timeout: 120000 }, async (t) => {
  const server = await remoteDaemon(t, { setup });
  const id = (await server.desk('/chat', 'POST', { provider: 'claude' })).body.conversation;
  const { device, session } = await signedIn(t, server, 'next-alerts');
  const { page } = device, errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await device.context.addInitScript(pushStandIn);
  // As an iPhone, whose own Settings hold how alerts look and sound, until the last step.
  await device.context.addInitScript(() => Object.defineProperty(navigator, 'userAgent', { get: () => (localStorage.getItem('t-linux') ? 'Mozilla/5.0 (X11; Linux x86_64)' : 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X)') }));
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(server.origin + '/next/');
  await page.evaluate((csrf) => sessionStorage.setItem('p9-csrf', csrf), session.csrf);
  await page.reload();
  const own = async () => (await server.remote('/push', { session })).body;
  const until = async (check, what) => { for (let i = 0; i < 100; i++) { if (await check()) return; await page.waitForTimeout(100); } throw new Error('timed out: ' + what); };
  assert.equal((await server.remote('/push')).status, 401, 'signed in only');
  assert.equal((await server.desk('/push')).status, 404, 'the desktop has no such route');
  assert.equal((await server.remote('/push/save', { method: 'POST', session, body: { subscription: { endpoint: 'https://127.0.0.1/x', keys: {} } } })).body.error, 'push-host-refused');
  assert.equal((await own()).on, false);

  // The offer comes when a chat first waits, and asks the browser only on its tap.
  const offer = page.locator('[data-slot="toast"]').filter({ hasText: 'Get an alert when a chat needs you?' });
  await page.locator('[data-thread-chat]').first().waitFor({ timeout: 30000 });
  assert.equal(await offer.count(), 0);
  assert.equal((await server.desk('/chat/' + id + '/prompt', 'POST', { text: 'permission' })).status, 202);
  await offer.waitFor({ timeout: 30000 });
  assert.equal(await page.evaluate(() => window.asked), 0, 'nothing is asked before the tap');
  assert.equal((await own()).waiting, 1);
  // The question it is about can be answered while the offer is up.
  await noticeClear(page, ['Allow', 'Reject'], 'a permission');
  await bothThemes(page, 'phone-next-alerts-offer');
  await page.setViewportSize({ width: 320, height: 308 });
  await page.waitForFunction(() => document.body.classList.contains('kbd'));
  await page.evaluate(() => { for (const s of document.querySelectorAll('.next-scroll')) s.scrollTop = 1e9; });
  await bothThemes(page, 'phone-next-alerts-offer-typing');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.reload();
  await page.getByRole('button', { name: 'Allow', exact: true }).waitFor({ timeout: 30000 });
  await page.waitForTimeout(1500);
  assert.equal(await offer.count(), 0, 'offered once');

  // Turned on from the offer, it says which part is set in P9 and which in the device's own Settings.
  await page.evaluate(() => localStorage.removeItem('p9-push-offered'));
  await page.reload();
  await offer.filter({ hasText: 'in P9, under Settings > Alerts' }).getByRole('button', { name: 'Turn on' }).click({ timeout: 30000 });
  await page.locator('[data-slot="toast"]').filter({ hasText: 'Alerts are on' }).filter({ hasText: 'in P9, under Settings > Alerts' }).filter({ hasText: "this device's own Settings app, under Notifications, then P9" }).waitFor({ timeout: 15000 });
  await bothThemes(page, 'phone-next-alerts-turned-on');
  await page.evaluate(() => { for (const k of ['p9-push', 't-said']) localStorage.removeItem(k); });
  await server.remote('/push/off', { method: 'POST', session, body: {} });
  await page.reload();
  await page.getByRole('button', { name: 'Allow', exact: true }).waitFor({ timeout: 30000 });

  const win = page.locator('[data-slot="settings-window"]'), alerts = win.locator('[data-slot="settings-alerts"]');
  const openAlerts = async () => {
    await page.getByRole('button', { name: 'Open threads sidebar', exact: true }).click();
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    await win.getByRole('navigation', { name: 'Settings pages' }).getByRole('button', { name: 'Alerts', exact: true }).click();
  };
  await openAlerts();
  await alerts.getByRole('button', { name: 'Turn on alerts' }).waitFor({ timeout: 15000 });
  assert.equal(await alerts.getByRole('checkbox').count(), 0, 'no switches while off');
  await bothThemes(page, 'phone-next-alerts-off');
  await alerts.getByRole('button', { name: 'Turn on alerts' }).click();
  const box = (name) => alerts.getByRole('checkbox', { name });
  await box('A chat needs you').waitFor({ timeout: 15000 });
  await alerts.getByText("Sound and banners are set in this device's own Settings app, under Notifications, then P9.").waitFor();
  assert.deepEqual(await Promise.all(['A chat needs you', 'A new Ask', 'A chat finished or failed'].map((n) => box(n).isChecked())), [true, true, false]);
  assert.equal(await page.evaluate(() => window.asked), 1);
  await box('A chat finished or failed').click();
  await until(async () => (await own()).finished === true, 'the switch is saved');
  await bothThemes(page, 'phone-next-alerts-on');
  assert.deepEqual(await sticksOut(page, '[data-slot="settings-window"]'), []);
  // The dev space reaches no push company: the page says so in words.
  await alerts.getByRole('button', { name: 'Send a test alert' }).click();
  await alerts.getByRole('alert').filter({ hasText: 'did not take the alert' }).waitFor({ timeout: 20000 });
  await alerts.getByRole('button', { name: 'Turn off' }).click();
  await alerts.getByRole('button', { name: 'Turn on alerts' }).waitFor({ timeout: 15000 });
  assert.equal((await own()).on, false);
  // A no is not asked again; the page says where to change it.
  await page.evaluate(() => { localStorage.setItem('t-answer', 'denied'); });
  await alerts.getByRole('button', { name: 'Turn on alerts' }).click();
  const blocked = alerts.getByText('Alerts are off for P9 on this device.', { exact: false });
  await blocked.first().waitFor({ timeout: 15000 });
  await alerts.getByRole('button', { name: 'Turn on alerts' }).waitFor({ state: 'detached', timeout: 15000 });
  assert.equal(await blocked.count(), 1, 'said once');
  await bothThemes(page, 'phone-next-alerts-blocked');
  // Any other browser: the words name the browser's settings, not an iPhone's.
  await page.evaluate(() => localStorage.setItem('t-linux', '1'));
  await page.reload();
  await openAlerts();
  await alerts.getByText('This browser blocks alerts from P9.', { exact: false }).waitFor({ timeout: 15000 });
  await page.evaluate(() => { localStorage.removeItem('t-answer'); localStorage.setItem('t-said', 'granted'); });
  await page.reload();
  await openAlerts();
  await alerts.getByRole('button', { name: 'Turn on alerts' }).click();
  await alerts.getByText("Sound and banners are set in this device's or browser's own notification settings.").waitFor({ timeout: 15000 });
  assert.deepEqual(errors, []);
});

test('an alert shows what the daemon sent; its tap opens that chat in the open page with no reload, or a new page when P9 is closed', { timeout: 120000 }, async (t) => {
  const server = await remoteDaemon(t, { setup });
  const made = async () => (await server.desk('/chat', 'POST', { provider: 'claude' })).body.conversation;
  const about = await made();
  await made(); // the newest, open by default
  const { page, errors } = await phonePage(t, server, 'next-alert-tap');
  const shown = () => page.locator('[data-thread-chat]').first().getAttribute('data-thread-chat').catch(() => null);
  const until = async (check, what) => { for (let i = 0; i < 150; i++) { if (await check()) return; await page.waitForTimeout(100); } throw new Error('timed out: ' + what); };
  await until(async () => ![null, about].includes(await shown()), 'another chat is open');
  const worker = page.context().serviceWorkers()[0] ?? await page.context().waitForEvent('serviceworker', { timeout: 20000 });
  // Only what the system would do is recorded: showing the notice, the icon's number, focusing a window, opening one.
  await worker.evaluate(() => {
    self.did = [];
    self.registration.showNotification = async (title, options) => { self.did.push(['shown', title, options.body, options.tag, options.data.chat]); };
    for (const name of ['setAppBadge', 'clearAppBadge']) self.navigator[name] = async (n) => { self.did.push(['badge', n ?? 0]); };
    WindowClient.prototype.focus = async function () { self.did.push(['focus', new URL(this.url).pathname]); return this; };
    self.clients.openWindow = async (url) => { self.did.push(['open', url]); return null; };
    self.fire = async (type, extra) => { const jobs = [], e = Object.assign(new Event(type), { ...extra, waitUntil: (job) => jobs.push(job) }); self.dispatchEvent(e); await Promise.all(jobs); return self.did.splice(0); };
  });
  const push = (text) => worker.evaluate((text) => self.fire('push', { data: { json: () => JSON.parse(text) } }), text);
  assert.deepEqual(await push(JSON.stringify({ title: 'Fix the login page', body: 'Needs your approval', chat: about, badge: 2 })), [['badge', 2], ['shown', 'Fix the login page', 'Needs your approval', about, about]]);
  assert.deepEqual((await push('not json')).map((d) => d[0]), ['shown'], 'never a silent push');
  const tap = (chat) => worker.evaluate((chat) => self.fire('notificationclick', { notification: { close() {}, data: { chat } } }), chat);
  await page.evaluate(() => { window.sameLoad = true; });
  // Settings is open over the chat: the tap closes it.
  await page.getByRole('button', { name: 'Open threads sidebar', exact: true }).click();
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.locator('[data-slot="settings-window"]').waitFor();
  assert.deepEqual(await tap(about), [['focus', '/next/']]);
  await until(async () => (await shown()) === about, 'the tapped chat opens');
  await page.locator('[data-slot="settings-window"]').waitFor({ state: 'detached', timeout: 10000 });
  assert.equal(await page.evaluate(() => window.sameLoad), true, 'no reload');
  assert.deepEqual(errors, []);
  await page.goto('about:blank');
  assert.deepEqual(await tap(about), [['open', '/next/#chat=' + about]]);
});

test('a phone\'s /next shows a chat a usage limit stopped its row with full-width buttons, and the drawer its clock', { timeout: 120000 }, async (t) => {
  const server = await remoteDaemon(t, { setup });
  const id = (await server.desk('/chat', 'POST', { provider: 'codex', title: 'Long build' })).body.conversation;
  assert.equal((await server.desk('/chat/' + id + '/prompt', 'POST', { text: 'limit-error Your usage limit is reached, try again in 2 hours.' })).status, 202);
  const { page, errors } = await phonePage(t, server, 'next-limit');
  const line = page.locator('[data-slot="limit-line"]'), wait = async () => (await server.desk('/chat/' + id + '/limit')).body.limit;
  await line.waitFor({ timeout: 30000 });
  assert.match(await line.locator('p').innerText(), /^Your Codex limit resets (at )?.+ \((in 2 h|in 1 h 59 m)\)$/);
  const boxes = await line.getByRole('button').evaluateAll((bs) => bs.map((b) => { const r = b.getBoundingClientRect(); return { text: b.textContent, fits: r.height >= 44 && r.width > 300 && r.right <= innerWidth }; }));
  assert.deepEqual(boxes, [{ text: 'Resume at reset', fits: true }, { text: 'Resume now', fits: true }]);
  await shot(page, 'phone-limit-off');
  await line.getByRole('button', { name: 'Resume at reset' }).click();
  await line.getByRole('button', { name: "Don't resume" }).waitFor({ timeout: 10000 });
  assert.equal((await wait()).waiting, true);
  await shot(page, 'phone-limit-waiting');
  await page.evaluate(() => document.documentElement.classList.toggle('dark'));
  await shot(page, 'phone-limit-waiting-other');
  await page.evaluate(() => document.documentElement.classList.toggle('dark'));
  await page.getByRole('button', { name: 'Open threads sidebar', exact: true }).click();
  await page.locator('[data-slot="thread-limit"]').waitFor({ timeout: 10000 });
  await shot(page, 'phone-limit-row');
  await page.keyboard.press('Escape');
  await line.getByRole('button', { name: "Don't resume" }).click();
  await line.getByRole('button', { name: 'Resume at reset' }).waitFor({ timeout: 10000 });
  assert.equal((await wait()).off, 'cancelled');
  // Armed from the desktop, it shows here with no reload.
  assert.equal((await server.desk('/chat/' + id + '/limit', 'POST', { action: 'at-reset' })).status, 200);
  await line.getByRole('button', { name: "Don't resume" }).waitFor({ timeout: 10000 });
  assert.deepEqual(errors, []);
});
});
