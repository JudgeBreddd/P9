// Continue on phone (PH1), the phone's own message queue (PH2), the narrowed replay (PH3) and the plan and cards (PH4). The phone page never asks
// which agent a chat runs, so each check runs on a Claude chat and a Codex chat (the fake agent serves both).
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { mkdir, writeFile } from 'node:fs/promises';
import { chromium } from '@playwright/test';
import { Client } from '../node_modules/.pnpm/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js';
import { StdioClientTransport } from '../node_modules/.pnpm/node_modules/@modelcontextprotocol/sdk/dist/esm/client/stdio.js';
import { randomUUID } from 'node:crypto';
import { remoteDaemon, passkeyDevice, enrollDevice, http, authenticated, root } from './helpers.mjs';

async function setup(paths) {
  await mkdir(path.join(paths.workspace, 'hub'), { recursive: true });
  await writeFile(path.join(paths.workspace, 'hub', 'registry.json'), JSON.stringify({ scripts: [], apps: [], pages: [] }));
  await writeFile(path.join(paths.directory, 'settings.json'), JSON.stringify({ registry: 'hub/registry.json', hub: 'hub', server_host: 'test-server' }));
  return { args: ['--settings', path.join(paths.directory, 'settings.json')] };
}
// The dev space has no network, so Chromium reports navigator.onLine false: the page is told it is online (or not) by
// window.__on, which survives a reload.
async function phoneOn(t) {
  const server = await remoteDaemon(t, { setup, args: ['--acp-override', path.join(root, 'test/fake-acp-agent.mjs')] });
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const device = await passkeyDevice(browser, server, 'phone-continue');
  const session = await enrollDevice(server, device);
  await device.context.addCookies([{ name: 'p9s', value: session.token, url: server.origin, httpOnly: true, secure: true, sameSite: 'Strict' }]);
  await device.context.addInitScript(() => {
    window.__on = true;
    Object.defineProperty(navigator, 'onLine', { get: () => window.__on, configurable: true });
  });
  await device.page.goto(server.origin + '/phone/');
  await device.page.evaluate((csrf) => sessionStorage.setItem('p9-csrf', csrf), session.csrf);
  await device.page.reload();
  await device.page.setViewportSize({ width: 390, height: 844 });
  return { ...device, server, session };
}
const until = async (check, what) => {
  for (let i = 0; i < 100; i++) { if (await check()) return; await new Promise((resolve) => setTimeout(resolve, 100)); }
  throw new Error('timed out: ' + what);
};
const call = (server, route, body) => http({ socketPath: server.credentials.socketPath, route, method: 'POST',
  headers: { ...authenticated(server.credentials), 'content-type': 'application/json', 'x-p9-op': randomUUID() }, body: JSON.stringify(body) });
const setOnline = (page, on) => page.evaluate((on) => { window.__on = on; dispatchEvent(new Event(on ? 'online' : 'offline')); }, on);
// Back to the Chats list from a chat (the tab bar is gone inside one).
async function toList(page) {
  if (await page.locator('[data-back]').count()) await page.click('[data-back]');
  await page.waitForSelector('#chatList', { state: 'visible' });
}
// A new chat for `agent`: the + sheet makes it and the chat screen opens on it; returns its id.
async function newChat(page, agent) {
  await toList(page);
  const before = await page.inputValue('#conversation');
  await page.click('#newChat'); await page.click(`#sheet [data-new="${agent}"]`);
  await page.waitForFunction((was) => { const v = document.querySelector('#conversation').value; return v && v !== was; }, before, { timeout: 10000 });
  await page.waitForSelector('#composer', { state: 'visible' });
  return page.inputValue('#conversation');
}
// Opens chat `id` from the list, as a tap on its row.
async function pick(page, id) {
  await toList(page); await page.click(`[data-chat="${id}"]`);
  await page.waitForSelector('#composer', { state: 'visible' });
}

// Correction 7: a link that meets sign-in still opens its chat. The server's redirect to /login keeps the fragment (the
// browser carries it), and the login page passes on only an exact #chat=<uuid>: any other fragment is dropped.
test('PH1: sign-in lands on /next at the linked chat, and drops any fragment that is not #chat=<uuid>', { timeout: 120000 }, async (t) => {
  const { page, context, server } = await phoneOn(t);
  const shown = () => page.locator('[data-thread-chat]').first().getAttribute('data-thread-chat').catch(() => null);
  const signIn = async (where, landing) => {
    // Leave the open phone page first: signed out, its next read's 401 sends it to the login page, which raced this goto on CI.
    await page.goto('about:blank');
    await context.clearCookies();
    await page.goto(server.origin + where);
    await page.waitForURL(server.origin + '/login' + where.slice(where.indexOf('#')), { timeout: 10000 });
    await page.click('#login');
    await page.waitForURL(server.origin + landing, { timeout: 15000 });
    await page.locator('[data-thread-chat]').first().waitFor({ timeout: 15000 });
  };
  const ids = {};
  for (const agent of ['claude', 'codex']) ids[agent] = JSON.parse((await call(server, '/chat', { provider: agent })).text).conversation;
  await call(server, '/chat', { provider: 'claude' }); // the newest, the default pick, so the linked chat shows only through the link
  for (const agent of ['claude', 'codex']) {
    await signIn('/next/#chat=' + ids[agent], '/next/#chat=' + ids[agent]);
    await until(async () => (await shown()) === ids[agent], `the linked ${agent} chat is shown after sign-in`);
  }
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT next-linked-after-sign-in ' + (await page.screenshot()).toString('base64'));
  for (const hash of ['#chat=' + ids.claude + '&next=https://evil.example', '#https://evil.example/', '#chat=../../x']) {
    await signIn('/phone' + hash, '/next/');
    assert.equal(new URL(page.url()).hash, '');
  }
});

// O125 (4), Reviewer FIX1 on #367: the phone strip's age ticks on a fake clock, and its one timer runs only while an open
// chat has a queue: it stops when the queue empties and when the chat closes, and starts again when a message is queued.
test('O125 tick: the phone strip\'s oldest wait advances; its timer stops on an empty queue and a closed chat, and restarts', { timeout: 120000 }, async (t) => {
  const { page } = await phoneOn(t);
  const other = await newChat(page, 'claude'), id = await newChat(page, 'claude');
  await setOnline(page, false);
  await page.clock.install();
  const tick = () => page.evaluate(() => document.querySelector('#queued').dataset.tick ?? '');
  const summary = () => page.textContent('#queued summary');
  assert.equal(await tick(), '', 'no queue, no timer');
  await page.fill('#prompt', 'kept here'); await page.click('#composer button');
  await page.waitForSelector('#queued:not([hidden])');
  assert.equal(await summary(), '1 queued, oldest waiting <1 min ▸');
  assert.equal(await tick(), 'on', 'a queue starts the timer');
  await page.clock.runFor(2 * 60000 + 1000);
  assert.equal(await summary(), '1 queued, oldest waiting 2 min ▸', 'the age advances with nothing else redrawing');
  await page.locator('[data-unqueue]').dispatchEvent('click');
  await page.waitForSelector('#queued[hidden]', { state: 'attached' });
  assert.equal(await tick(), '', 'an empty queue stops the timer');
  await page.click('#composer button');
  await page.waitForSelector('#queued:not([hidden])');
  assert.equal(await tick(), 'on', 'a message queued again restarts it');
  // A hidden tab skips ticks; back on screen the age is current at once, not a tick late.
  const hide = (hidden) => page.evaluate((hidden) => { Object.defineProperty(document, 'hidden', { get: () => hidden, configurable: true }); if (!hidden) document.dispatchEvent(new Event('visibilitychange')); }, hidden);
  await hide(true); await page.clock.runFor(3 * 60000 + 1000);
  assert.equal(await summary(), '1 queued, oldest waiting <1 min ▸', 'hidden: no redraw');
  await hide(false);
  assert.equal(await summary(), '1 queued, oldest waiting 3 min ▸', 'visible again: the age is current at once');
  // Another chat with nothing queued: the timer stops; back on this chat it runs again (one timer).
  await pick(page, other);
  assert.equal(await tick(), '', 'a chat with no queue: no timer');
  await pick(page, id);
  assert.equal(await tick(), 'on', 'back on the queued chat');
  assert.equal(await summary(), '1 queued, oldest waiting 3 min ▸');
  await toList(page);
  await page.clock.runFor(15001);
  assert.equal(await tick(), '', 'a closed chat stops the timer at its next tick');
  console.log('PASS O125 tick: <1 min -> 2 min on the fake clock; timer off when empty, on again; current on return from hidden; follows a chat switch; off after the chat closed');
});

test('O267: a message the phone\'s full storage refuses is not queued and stays in the box; Take back refused by storage keeps it queued', { timeout: 120000 }, async (t) => {
  const { page } = await phoneOn(t);
  const id = await newChat(page, 'claude');
  await setOnline(page, false);
  await page.waitForSelector('#stale:not([hidden])');
  await page.evaluate(() => { const set = window.o267set = Storage.prototype.setItem; Storage.prototype.setItem = function (key, value) { if (String(key).startsWith('p9-queue:')) throw new DOMException('full', 'QuotaExceededError'); return set.call(this, key, value); }; });
  await page.fill('#prompt', 'no room'); await page.click('#composer button');
  await page.waitForSelector('#composerNote:not([hidden])');
  assert.match(await page.textContent('#composerNote'), /storage is full/);
  assert.equal(await page.inputValue('#prompt'), 'no room', 'still in the box');
  assert.equal(await page.locator('#queued').isHidden(), true, 'not queued');
  assert.equal(await page.evaluate((key) => localStorage.getItem(key), 'p9-queue:' + id), null);
  // Online, the daemon answering turn-running (the phone queues it for the turn's end): the same refusal.
  await page.fill('#prompt', ''); await setOnline(page, true); await page.waitForSelector('#stale', { state: 'hidden' });
  // The answer comes after the box was changed to other words. O262: the queue refuses it, so the send stays on its card (its record
  // is removed only once its message is stored elsewhere), and the box keeps the new words whole.
  let answer; const answered = new Promise((done) => { answer = done; });
  await page.route('**/chat/*/prompt', async (route) => { await answered; await route.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify({ error: 'turn-running' }) }); });
  await page.evaluate(() => { document.querySelector('#composerNote').hidden = true; });
  // Round 3: the new words start with the sent ones ("look" in "lookup failed"): they are not the sent message, so it still comes back.
  await page.fill('#prompt', 'look'); await page.click('#composer button');
  await page.fill('#prompt', 'lookup failed'); answer();
  await page.waitForSelector('#composerNote:not([hidden])');
  assert.match(await page.textContent('#composerNote'), /storage for P9 is full\. Your message stays on its card/);
  assert.equal(await page.inputValue('#prompt'), 'lookup failed', 'the box keeps the new words whole');
  assert.match(await page.textContent('#sending'), /look/, 'the send stays on its card');
  assert.equal(await page.locator('#queued').isHidden(), true, 'not queued');
  await page.unroute('**/chat/*/prompt');
  await page.click('#sending [data-take]'); // taken back: above the new words
  await page.waitForFunction(() => document.querySelector('#sending').hidden, null, { timeout: 10000 });
  assert.equal(await page.inputValue('#prompt'), 'look\nlookup failed', 'the sent words came back above the new ones');
  // Take back that storage refuses to record: the message stays queued (a reopened app would send it), not also in the box.
  await page.evaluate(() => { Storage.prototype.setItem = window.o267set; });
  await page.fill('#prompt', ''); await setOnline(page, false); await page.waitForSelector('#stale:not([hidden])');
  await page.evaluate(() => { document.querySelector('#composerNote').hidden = true; });
  await page.fill('#prompt', 'keep me'); await page.click('#composer button');
  await page.waitForSelector('#queued:not([hidden]) [data-unqueue]', { state: 'attached' });
  await page.evaluate(() => { const set = Storage.prototype.setItem, rm = Storage.prototype.removeItem, no = (key) => { if (String(key).startsWith('p9-queue:')) throw new DOMException('denied', 'QuotaExceededError'); };
    Storage.prototype.setItem = function (key, value) { no(key); return set.call(this, key, value); }; Storage.prototype.removeItem = function (key) { no(key); return rm.call(this, key); }; });
  await page.locator('[data-unqueue]').dispatchEvent('click');
  await page.waitForSelector('#composerNote:not([hidden])');
  assert.match(await page.textContent('#composerNote'), /Not taken back: this phone's storage refused the change/);
  assert.equal(await page.inputValue('#prompt'), '', 'not back in the box while it is still queued');
  assert.match(await page.evaluate((key) => localStorage.getItem(key), 'p9-queue:' + id), /keep me/);
  assert.equal(await page.locator('#queued [data-unqueue]').count(), 1, 'still listed');
});

// #547 review: a chat still loading (or failed) kept the last chat's attachments on screen, and a chip's ✕ removed a file
// from this chat's list.
test('O267b: a chat that is loading or failed shows its own attachments, not the last chat\'s', { timeout: 120000 }, async (t) => {
  const { page } = await phoneOn(t);
  const send = async (text) => { await page.fill('#prompt', text); await page.click('#composer button'); };
  const id = await newChat(page, 'claude');
  await send('hello stub'); await page.waitForSelector('#events article:has-text("echo:hello stub")', { timeout: 10000 });
  const other = await newChat(page, 'claude');
  await send('other'); await page.waitForSelector('#events article:has-text("echo:other")', { timeout: 10000 });
  await toList(page);
  await page.reload();
  await page.waitForFunction((id) => [...document.querySelectorAll('#conversation option')].some((o) => o.value === id), id, { timeout: 20000 });
  await page.route((url) => url.pathname === '/chat/events' && url.searchParams.get('only') === id, (route) => route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: 'daemon-unavailable' }) }));
  await page.click(`[data-chat="${other}"]`);
  await page.waitForSelector('#events article:has-text("echo:other")', { timeout: 15000 });
  await page.setInputFiles('#attachInput', { name: 'dot.png', mimeType: 'image/png', buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64') });
  await page.waitForSelector('#attached img[alt="dot.png"]', { timeout: 10000 });
  await page.click('[data-bar="chat"] [data-back]');
  await page.click(`[data-chat="${id}"]`);
  await until(async () => /Chat is unavailable/.test(await page.evaluate(() => document.querySelector('#events .empty')?.textContent ?? '')), 'the failed chat');
  assert.equal(await page.locator('#attached img').count(), 0, 'no chip from the other chat');
  assert.equal(await page.isHidden('#attached'), true);
});

// O267b (CAT-2 round 13): the first read waited on GET /agents, so one that never answered held the chat list on Loading.
// The list draws without it; when it lands, the open chat's Mode list is drawn again with the agent's modes.
test('O267b: a GET /agents that never answers does not hold the chat list', { timeout: 120000 }, async (t) => {
  const { page } = await phoneOn(t);
  const id = await newChat(page, 'claude');
  await page.fill('#prompt', 'hello agents'); await page.click('#composer button');
  await page.waitForSelector('#events article:has-text("echo:hello agents")', { timeout: 10000 });
  await toList(page);
  let release; const held = new Promise((resolve) => { release = resolve; });
  await page.route((url) => url.pathname === '/agents', async (route) => { await held; return route.continue(); });
  await page.reload();
  await page.locator(`#chatList [data-chat="${id}"]`).first().waitFor({ timeout: 15000 });
  await page.click(`#chatList [data-chat="${id}"]`);
  await page.waitForSelector('#events article:has-text("echo:hello agents")', { timeout: 15000 });
  assert.equal(await page.locator('#mode option').count(), 1, 'no modes before GET /agents answers');
  release();
  await page.waitForFunction(() => document.querySelectorAll('#mode option').length > 1, null, { timeout: 15000 });
});

// O37 (threat model row 18): the phone colours a reply's complete code blocks too, and leaves an unknown language plain.
// phone-2 (the plan itself never showed, only the approval buttons): Claude's plan call arrives
// empty and its plan comes after it, in the update and in the approval. The phone shows the plan before any choice is tapped.
// O267 round 4: the daemon keeps an operation's answer and replays it to a retry under the same ID, so a queued message
// refused with turn-running takes a new ID for its next try; under the old one it would get the refusal back for ever.
test('O267: a queued message refused with turn-running tries again under a new operation ID, and goes', { timeout: 120000 }, async (t) => {
  const { page } = await phoneOn(t);
  const id = await newChat(page, 'claude');
  await setOnline(page, false);
  await page.waitForSelector('#stale:not([hidden])');
  await page.fill('#prompt', 'after the turn'); await page.click('#composer button');
  await page.waitForSelector('#queued:not([hidden]) [data-unqueue]', { state: 'attached' });
  const ops = [], at = [];
  await page.route('**/chat/*/prompt', async (route) => {
    ops.push(route.request().headers()['x-p9-op']); at.push(Date.now());
    if (ops.length <= 2) await route.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify({ error: 'turn-running' }) });
    else await route.continue();
  });
  await setOnline(page, true);
  await page.waitForFunction((key) => !localStorage.getItem(key) || localStorage.getItem(key) === '[]', 'p9-queue:' + id, { timeout: 20000 });
  assert.equal(ops.length, 3, 'two refused tries, then one that went: ' + JSON.stringify(ops));
  assert.equal(new Set(ops).size, 3, 'each try after a refusal has its own operation ID: ' + JSON.stringify(ops));
  // Round 4: each fresh ID spends one of the phone's operations, so the waits grow (2 s, then 4 s).
  assert.ok(at[1] - at[0] >= 1900 && at[2] - at[1] >= 3900, `the waits grow: ${at[1] - at[0]} ms, ${at[2] - at[1]} ms`);
  // Round 4: the daemon has the message once.
  await page.waitForSelector('#events article:has-text("echo:after the turn")', { timeout: 10000 });
  await page.waitForTimeout(1500);
  assert.equal(await page.locator('#events article', { hasText: 'echo:after the turn' }).count(), 1, 'one copy in the chat');
  await page.unroute('**/chat/*/prompt');
});

// O267 round 4: storage that refuses the new ID keeps the stored one: the next try uses the ID a reload would use.
// Review 5: as the daemon does, every try under the stored ID gets its recorded refusal back (no copy while storage is full);
// once storage takes writes again, a fresh ID is stored before it is used, and the message goes once.
test('O267: a new operation ID storage refuses is not used; the next try keeps the stored one', { timeout: 120000 }, async (t) => {
  const { page } = await phoneOn(t);
  const id = await newChat(page, 'claude');
  await setOnline(page, false);
  await page.waitForSelector('#stale:not([hidden])');
  await page.fill('#prompt', 'keep my id'); await page.click('#composer button');
  await page.waitForSelector('#queued:not([hidden]) [data-unqueue]', { state: 'attached' });
  const key = 'p9-queue:' + id, stored = await page.evaluate((k) => JSON.parse(localStorage.getItem(k))[0].qid, key);
  await page.evaluate(() => { const set = window.o267set = Storage.prototype.setItem; Storage.prototype.setItem = function (k, value) { if (String(k).startsWith('p9-queue:')) throw new DOMException('full', 'QuotaExceededError'); return set.call(this, k, value); }; });
  const ops = [], kept = [];
  await page.route('**/chat/*/prompt', async (route) => {
    const op = route.request().headers()['x-p9-op']; ops.push(op);
    if (op === stored) return route.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify({ error: 'turn-running' }) });
    kept.push(await page.evaluate((k) => JSON.parse(localStorage.getItem(k) ?? '[]')[0]?.qid, key));
    await route.continue();
  });
  await setOnline(page, true);
  await until(async () => ops.length >= 2, 'two tries while storage is full');
  assert.deepEqual(ops, [stored, stored], 'both tries under the stored ID, each refused as the daemon replays it');
  assert.match(await page.textContent('#composerNote'), /storage is full/);
  assert.equal(await page.locator('#events article', { hasText: 'echo:keep my id' }).count(), 0, 'nothing sent while storage is full');
  await page.evaluate(() => { Storage.prototype.setItem = window.o267set; });
  await page.waitForSelector('#events article:has-text("echo:keep my id")', { timeout: 40000 });
  const fresh = ops.at(-1);
  assert.notEqual(fresh, stored, 'the try that went has a new ID');
  assert.deepEqual(kept, [fresh], 'that ID was in storage before it was used');
  await page.waitForTimeout(1500);
  assert.equal(await page.locator('#events article', { hasText: 'echo:keep my id' }).count(), 1, 'one copy in the chat');
  await page.unroute('**/chat/*/prompt');
});

test('Code colours on the phone: a ts, python, json and shell reply coloured in Azure; an unknown language stays plain', { timeout: 120000 }, async (t) => {
  const { page } = await phoneOn(t);
  await newChat(page, 'claude');
  const fence = (lang, code) => '```' + lang + '\n' + code + '\n```\n\n';
  await page.fill('#prompt', 'Four blocks:\n\n' + fence('ts', 'const n: number = 42; // note\nfunction f(x: string) { return "s"; }') + fence('python', 'def f(x):\n    return True')
    + fence('json', '{"a": 1, "ok": null}') + fence('sh', 'pnpm install "./app"  # build') + fence('zz', 'plain = 1'));
  await page.click('#composer button');
  const reply = page.locator('#events article[data-kind=agent]').last();
  await reply.locator('code.language-sh .cc-comment').first().waitFor({ timeout: 15000 });
  await reply.locator('code.language-json .cc-const').first().waitFor({ timeout: 15000 });
  await page.evaluate(() => { const h = document.documentElement; h.classList.add('dark'); h.dataset.theme = 'p9-event-horizon-azure'; });
  const seen = await reply.evaluate((m) => [...m.querySelectorAll('pre code')].map((c) => [c.className, c.querySelectorAll('span').length > 0]));
  assert.deepEqual(seen, [['language-ts', true], ['language-python', true], ['language-json', true], ['language-sh', true], ['language-zz', false]]);
  assert.equal(await reply.locator('code.language-ts .cc-keyword').first().evaluate((s) => getComputedStyle(s).color), 'rgb(183, 122, 255)');
  await page.waitForTimeout(300);
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT phone-code-colours-azure ' + (await page.screenshot()).toString('base64'));
});

// O180: a card pinned while the reader is at the bottom unhides the chip row above the chat; the last line of the reply stays in view.
test('O180: the last reply line stays in view when the pinned chip row appears', { timeout: 150000 }, async (t) => {
  const { page, server } = await phoneOn(t);
  const id = await newChat(page, 'claude');
  // The phone takes one send at a time (a tap while one is on its way is refused), so each send waits until the phone has
  // dropped its p9-sending key: the tap writes it before its first await, and the send's end clears it just before the guard.
  const send = async (text) => {
    await page.fill('#prompt', text); await page.click('#composer button');
    await page.waitForFunction((key) => localStorage.getItem(key) === null, 'p9-sending:' + id, { timeout: 15000 });
  };
  await send('mcp');
  let entry;
  await until(async () => (entry = (await server.desk('/chat/events?after=0&only=' + id)).body.events.find((e) => e.data?.content?.text?.startsWith('mcp:'))), 'mcp entry');
  const [mcp] = JSON.parse(entry.data.content.text.slice(4));
  const client = new Client({ name: 'p9-test', version: '1' });
  await client.connect(new StdioClientTransport({ command: mcp.command, args: mcp.args, env: Object.fromEntries(mcp.env.map(({ name, value }) => [name, value])) }));
  t.after(() => client.close());
  await send(Array.from({ length: 60 }, (_, i) => 'line ' + (i + 1) + ' of a message taller than the phone').join('\n')); // a chat that scrolls
  await send('many steps');
  await page.waitForFunction(() => /All steps done\./.test(document.querySelector('#events')?.lastElementChild?.textContent ?? ''), null, { timeout: 30000 });
  assert.ok(await page.locator('#chips').isHidden(), 'no chip row before the card');
  // The reader is at the bottom: the reply's last line is inside the scroller.
  const gap = () => page.evaluate(() => {
    const body = document.querySelector('#chatBody'), last = document.querySelector('#events').lastElementChild;
    return { below: Math.round(last.getBoundingClientRect().bottom - body.getBoundingClientRect().bottom), fromEnd: Math.round(body.scrollHeight - body.scrollTop - body.clientHeight) };
  });
  await until(async () => (await gap()).fromEnd <= 1, 'at the bottom before the card');
  assert.ok(await page.evaluate(() => { const body = document.querySelector('#chatBody'); return body.scrollHeight > body.clientHeight + 200; }), 'the chat is taller than its scroller');
  await client.callTool({ name: 'pin_card', arguments: { id: 'report', kind: 'markdown', text: 'Worker report: PR #180' } });
  await page.waitForFunction(() => /1 pinned/.test(document.querySelector('#chips')?.textContent ?? ''), null, { timeout: 15000 });
  await page.waitForTimeout(300); // every observer and frame after the chip row shows has run
  const after = await gap();
  assert.ok(after.below <= 1 && after.fromEnd <= 1, 'the last reply line is in view after the chip row shows: ' + JSON.stringify(after));
  // And when the chip row closes again, the reader stays at the bottom.
  await page.click('#chips [data-chip-close]');
  await page.waitForSelector('#chips', { state: 'hidden', timeout: 5000 });
  await page.waitForTimeout(300);
  const closed = await gap();
  assert.ok(closed.below <= 1 && closed.fromEnd <= 1, 'still at the bottom after the chip row hides: ' + JSON.stringify(closed));
});
