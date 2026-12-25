// A phone's /next: the message queue kept on this phone (storage that refuses a write, a refusal that needs a new operation
// ID, the oldest wait's age), each chat's own attachments, code colours in a reply, and the chat staying at its last line
// when the pinned cards show above the box.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { mkdir, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { chromium } from '@playwright/test';
import { Client } from '../node_modules/.pnpm/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js';
import { StdioClientTransport } from '../node_modules/.pnpm/node_modules/@modelcontextprotocol/sdk/dist/esm/client/stdio.js';
import { remoteDaemon, passkeyDevice, enrollDevice, root } from './helpers.mjs';
import { sticksOut } from './next-live-shared.mjs';

async function setup(paths) {
  await mkdir(path.join(paths.workspace, 'hub'), { recursive: true });
  await writeFile(path.join(paths.workspace, 'hub', 'registry.json'), JSON.stringify({ scripts: [], apps: [], pages: [] }));
  await writeFile(path.join(paths.directory, 'settings.json'), JSON.stringify({ registry: 'hub/registry.json', hub: 'hub', server_host: 'test-server' }));
  return { args: ['--settings', path.join(paths.directory, 'settings.json')] };
}
const shot = async (page, name) => { if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT ' + name + ' ' + (await page.screenshot()).toString('base64')); };
// A phone signed in on /next, on a chat the desk made and said hello in. Online or not is the test's (the dev space has no
// network, so Chromium's own says offline), kept across a reload.
async function phone(t, name, seed, contextOptions) {
  const server = await remoteDaemon(t, { setup, args: ['--acp-override', path.join(root, 'test/fake-acp-agent.mjs')] });
  seed?.(server);
  const made = await server.desk('/chat', 'POST', { provider: 'claude' });
  assert.equal(made.status, 201, made.text);
  const chat = made.body.conversation;
  assert.equal((await server.desk('/chat/' + chat + '/prompt', 'POST', { text: 'hello from the desk' })).status, 202);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const device = await passkeyDevice(browser, server, name + '-' + randomUUID().slice(0, 5), contextOptions);
  const session = await enrollDevice(server, device);
  await device.context.addCookies([{ name: 'p9s', value: session.token, url: server.origin, httpOnly: true, secure: true, sameSite: 'Strict' }]);
  await device.context.addInitScript(() => { Object.defineProperty(navigator, 'onLine', { get: () => !localStorage.getItem('t-off'), configurable: true }); });
  const { page } = device, errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(server.origin + '/next/');
  await page.evaluate((csrf) => sessionStorage.setItem('p9-csrf', csrf), session.csrf);
  await page.reload();
  await page.getByText('echo:hello from the desk', { exact: true }).waitFor({ timeout: 30000 });
  const setOnline = (on) => page.evaluate((on) => { if (on) localStorage.removeItem('t-off'); else localStorage.setItem('t-off', '1'); dispatchEvent(new Event(on ? 'online' : 'offline')); }, on);
  const box = page.locator('[data-slot="chat-dock"] textarea[aria-label="Message composer"]').first();
  const said = async (text) => (await server.desk('/chat/events?after=0&only=' + chat)).body.events.filter((e) => e.type === 'user' && e.data?.text === text).length;
  return { server, page, errors, chat, setOnline, box, said, key: 'p9-queue:' + chat, context: device.context };
}
// Storage that refuses every write to the phone's queue (a full phone), and its undo.
const refuseQueue = (page, alsoRemove = false) => page.evaluate((alsoRemove) => {
  const set = window.keptSet = Storage.prototype.setItem, rm = window.keptRemove = Storage.prototype.removeItem;
  const no = (k) => { if (String(k).startsWith('p9-queue:')) throw new DOMException('full', 'QuotaExceededError'); };
  Storage.prototype.setItem = function (k, v) { no(k); return set.call(this, k, v); };
  if (alsoRemove) Storage.prototype.removeItem = function (k) { no(k); return rm.call(this, k); };
}, alsoRemove);
const allowQueue = (page) => page.evaluate(() => { Storage.prototype.setItem = window.keptSet; Storage.prototype.removeItem = window.keptRemove; });
const turnRunning = { status: 409, contentType: 'application/json', body: JSON.stringify({ error: 'turn-running' }) };

// A link that meets sign-in still opens its chat: the redirect to /login keeps the fragment (the browser carries it), and
// the login page passes on only an exact #chat=<uuid>; any other fragment is dropped.
test('a phone\'s sign-in lands on /next at the linked chat, and drops any fragment that is not #chat=<uuid>', { timeout: 120000 }, async (t) => {
  const { page, context, server, errors } = await phone(t, 'next-sign-in-link');
  const shown = () => page.locator('[data-thread-chat]').first().getAttribute('data-thread-chat').catch(() => null);
  const signIn = async (where, landing) => {
    // Leave the open page first: signed out, its next read's 401 sends it to the login page, which raced this goto on CI.
    await page.goto('about:blank');
    await context.clearCookies();
    await page.goto(server.origin + where);
    await page.waitForURL(server.origin + '/login' + where.slice(where.indexOf('#')), { timeout: 10000 });
    await page.click('#login');
    await page.waitForURL(server.origin + landing, { timeout: 15000 });
    await page.locator('[data-thread-chat]').first().waitFor({ timeout: 15000 });
  };
  const ids = {};
  for (const agent of ['claude', 'codex']) ids[agent] = (await server.desk('/chat', 'POST', { provider: agent })).body.conversation;
  await server.desk('/chat', 'POST', { provider: 'claude' }); // the newest, the default pick, so the linked chat shows only through the link
  for (const agent of ['claude', 'codex']) {
    await signIn('/next/#chat=' + ids[agent], '/next/#chat=' + ids[agent]);
    for (const end = Date.now() + 10000; (await shown()) !== ids[agent];) { assert.ok(Date.now() < end, `the linked ${agent} chat is shown after sign-in`); await page.waitForTimeout(100); }
  }
  await shot(page, 'next-linked-after-sign-in');
  for (const hash of ['#chat=' + ids.claude + '&next=https://evil.example', '#https://evil.example/', '#chat=../../x']) {
    await signIn('/next/' + hash, '/next/');
    assert.equal(new URL(page.url()).hash, '');
  }
  assert.deepEqual(errors, []);
});

test('a phone\'s /next queue: Take back storage refuses keeps it queued; turn-running tries again under a new operation ID; a new ID storage refuses is not used; the oldest wait ticks', { timeout: 180000 }, async (t) => {
  const { page, errors, setOnline, box, said, key } = await phone(t, 'next-queue-storage');
  const stored = () => page.evaluate((key) => JSON.parse(localStorage.getItem(key) ?? '[]'), key);
  const takeBack = page.getByRole('button', { name: 'Take it back into the box' });
  const queue = async (text) => { await box.fill(text); await box.press('Enter'); await page.getByText('Queued on this phone until it is online', { exact: true }).waitFor({ timeout: 10000 }); };

  // Take back that storage refuses to record: the message stays queued (a reopened app would send it), not also in the box.
  await setOnline(false);
  await queue('keep me');
  await refuseQueue(page, true);
  await takeBack.click();
  await page.getByText('Not taken back: this phone\'s storage refused the change. It is still queued.', { exact: true }).waitFor({ timeout: 10000 });
  assert.equal(await box.inputValue(), '', 'not back in the box while it is still queued');
  assert.deepEqual((await stored()).map((q) => q.text), ['keep me']);
  assert.equal(await takeBack.count(), 1, 'still listed');
  await shot(page, 'phone-next-take-back-refused');
  await allowQueue(page);
  await takeBack.click();
  await page.waitForFunction(() => document.querySelector('[data-slot="chat-dock"] textarea').value === 'keep me');
  assert.deepEqual(await stored(), []);
  await box.fill('');

  // turn-running is final for an operation ID (the daemon replays its answer to a retry under the same one), so each try
  // after it has its own ID, after a wait that doubles (2 s, then 4 s); the message reaches the chat once.
  await queue('after the turn');
  const ops = [], at = [];
  await page.route('**/chat/*/prompt', async (route) => {
    ops.push(route.request().headers()['x-p9-op']); at.push(Date.now());
    if (ops.length <= 2) await route.fulfill(turnRunning); else await route.continue();
  });
  await setOnline(true);
  await page.getByText('echo:after the turn', { exact: true }).waitFor({ timeout: 30000 });
  await page.waitForFunction((key) => !localStorage.getItem(key), key, { timeout: 15000 });
  assert.equal(ops.length, 3, 'two refused tries, then one that went: ' + JSON.stringify(ops));
  assert.equal(new Set(ops).size, 3, 'each try after a refusal has its own operation ID: ' + JSON.stringify(ops));
  assert.ok(at[1] - at[0] >= 1900 && at[2] - at[1] >= 3900, `the waits grow: ${at[1] - at[0]} ms, ${at[2] - at[1]} ms`);
  assert.equal(await said('after the turn'), 1, 'one copy in the chat');
  await page.unroute('**/chat/*/prompt');

  // Storage that refuses the new ID keeps the stored one: every try under it gets its refusal back, the box says why, and
  // nothing reaches the chat. Once storage takes writes, a fresh ID is stored before it is used, and the message goes once.
  await setOnline(false);
  await queue('keep my id');
  const first = (await stored())[0].qid;
  await refuseQueue(page);
  const tries = [], kept = [];
  await page.route('**/chat/*/prompt', async (route) => {
    const op = route.request().headers()['x-p9-op']; tries.push(op);
    if (op === first) return route.fulfill(turnRunning);
    kept.push(await page.evaluate((key) => JSON.parse(localStorage.getItem(key) ?? '[]')[0]?.qid, key));
    await route.continue();
  });
  await setOnline(true);
  await page.getByText('Still queued: this phone\'s storage is full, so it cannot try again yet.', { exact: true }).waitFor({ timeout: 15000 });
  for (const end = Date.now() + 15000; tries.length < 2;) { assert.ok(Date.now() < end, 'two tries while storage is full'); await page.waitForTimeout(100); }
  assert.deepEqual(tries, [first, first], 'both tries under the stored ID');
  assert.equal(await said('keep my id'), 0, 'nothing sent while storage is full');
  await allowQueue(page);
  await page.getByText('echo:keep my id', { exact: true }).waitFor({ timeout: 40000 });
  const fresh = tries.at(-1);
  assert.notEqual(fresh, first, 'the try that went has a new ID');
  assert.deepEqual(kept, [fresh], 'that ID was in storage before it was used');
  assert.equal(await said('keep my id'), 1, 'one copy in the chat');
  await page.unroute('**/chat/*/prompt');

  // The oldest wait's age advances on the clock alone, with nothing else redrawing.
  await setOnline(false);
  await page.clock.install();
  await queue('waiting a while');
  const line = page.locator('[data-slot="queued-status"]');
  assert.equal(await line.innerText(), '1 queued, oldest waiting <1 min');
  await page.clock.runFor(2 * 60000 + 1000);
  await page.waitForFunction(() => document.querySelector('[data-slot="queued-status"]')?.textContent === '1 queued, oldest waiting 2 min', null, { timeout: 5000 });
  // Hidden, the clock is quiet; shown again, its next tick is current.
  await page.evaluate(() => Object.defineProperty(document, 'hidden', { get: () => true, configurable: true }));
  await page.clock.runFor(3 * 60000);
  assert.equal(await line.innerText(), '1 queued, oldest waiting 2 min', 'no tick while hidden');
  await page.evaluate(() => Object.defineProperty(document, 'hidden', { get: () => false, configurable: true }));
  await page.clock.runFor(1000);
  await page.waitForFunction(() => document.querySelector('[data-slot="queued-status"]')?.textContent === '1 queued, oldest waiting 5 min', null, { timeout: 5000 });
  // Taken back, the queue is empty: the line goes, and with it its clock.
  await takeBack.click();
  await line.waitFor({ state: 'detached', timeout: 5000 });
  assert.deepEqual(errors, []);
});

test('a phone\'s /next keeps each chat\'s attachments: another chat shows none of them, and they are there on coming back', { timeout: 120000 }, async (t) => {
  const { server, page, errors, chat } = await phone(t, 'next-own-files');
  const other = (await server.desk('/chat', 'POST', { provider: 'claude' })).body.conversation;
  assert.equal((await server.desk('/chat/' + chat + '/rename', 'POST', { title: 'First chat' })).status, 200);
  assert.equal((await server.desk('/chat/' + other + '/rename', 'POST', { title: 'Second chat' })).status, 200);
  const shown = () => page.locator('[data-slot="thread-scroll"]').getAttribute('data-thread-chat');
  const open = async (title, id) => {
    await page.getByRole('button', { name: 'Open threads sidebar' }).click();
    const drawer = page.getByRole('dialog', { name: 'Chats' });
    await drawer.getByText(title, { exact: true }).first().click();
    await drawer.waitFor({ state: 'detached', timeout: 10000 });
    await page.waitForFunction((id) => document.querySelector('[data-slot="thread-scroll"]')?.dataset.threadChat === id, id, { timeout: 10000 });
  };
  await open('First chat', chat);
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByRole('button', { name: 'Attach file' }).first().click()]);
  await chooser.setFiles({ name: 'dot.png', mimeType: 'image/png', buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64') });
  const chip = page.locator('[data-slot="attach-chip"]', { hasText: 'dot.png' });
  await chip.waitFor();
  // The other chat's read fails (503): it still shows none of the first chat's files while it waits.
  const failing = (url) => url.pathname.endsWith('/chat/events') && url.searchParams.get('only') === other;
  await page.route(failing, (route) => route.fulfill({ status: 503, contentType: 'application/json', body: '{"error":"daemon-unavailable"}' }));
  await open('Second chat', other);
  assert.equal(await shown(), other);
  assert.equal(await page.locator('[data-slot="attach-chip"]').count(), 0, 'no chip from the other chat while its read fails');
  await page.unroute(failing);
  assert.equal(await page.locator('[data-slot="attach-chip"]').count(), 0, 'no chip from the other chat');
  await shot(page, 'phone-next-other-chat-no-files');
  await open('First chat', chat);
  await chip.waitFor({ timeout: 5000 });
  assert.deepEqual(errors, []);
});

test('a phone\'s /next colours a reply\'s ts, python, json and shell code; an unknown language stays plain', { timeout: 120000 }, async (t) => {
  const { page, errors, box } = await phone(t, 'next-code-colours');
  const fence = (lang, code) => '```' + lang + '\n' + code + '\n```\n\n';
  await box.fill('Four blocks:\n\n' + fence('ts', 'const n: number = 42; // note\nfunction f(x: string) { return "s"; }') + fence('python', 'def f(x):\n    return True')
    + fence('json', '{"a": 1, "ok": null}') + fence('sh', 'pnpm install "./app"  # build') + fence('zz', 'plain = 1'));
  await box.press('Enter');
  const thread = page.locator('[data-slot="thread-scroll"]');
  // Each fence of the reply is a Code Block named by its language; Shiki colours the four it knows, and zz stays plain text.
  const blocks = thread.locator('[data-reply]').last().locator('[data-slot="code-block"]'), token = 'span[style*="--shiki-token"]';
  await blocks.nth(4).waitFor({ timeout: 15000 });
  await blocks.nth(3).locator(token).first().waitFor({ timeout: 15000 });
  const seen = [];
  for (let i = 0; i < 5; i++) {
    const b = blocks.nth(i);
    seen.push([(await b.getByRole('button', { name: /^Language: / }).getAttribute('aria-label')), (await b.locator(token).count()) > 0]);
  }
  assert.deepEqual(seen, [['Language: TypeScript', true], ['Language: Python', true], ['Language: JSON', true], ['Language: Bash', true], ['Language: Plain text', false]]);
  const colours = await blocks.first().evaluate((cb) => [...new Set([...cb.querySelectorAll('[data-slot="code-block-line-content"] span')].map((s) => getComputedStyle(s).color))]);
  assert.ok(colours.length > 1, 'a keyword is not the plain text colour: ' + colours);
  await blocks.nth(4).scrollIntoViewIfNeeded();
  await shot(page, 'phone-next-code-colours');
  assert.deepEqual(errors, []);
});

test('a phone\'s /next keeps the last reply line in view when the pinned cards show above the box, and when they fold away', { timeout: 150000 }, async (t) => {
  const { server, page, errors, chat, box } = await phone(t, 'next-pin-stick');
  const send = async (text, reply) => { await box.fill(text); await box.press('Enter'); await page.getByText(reply, { exact: false }).last().waitFor({ timeout: 15000 }); };
  await send('mcp', 'mcp:');
  const entry = (await server.desk('/chat/events?after=0&only=' + chat)).body.events.find((e) => e.data?.content?.text?.startsWith('mcp:'));
  const [mcp] = JSON.parse(entry.data.content.text.slice(4));
  const client = new Client({ name: 'p9-test', version: '1' });
  await client.connect(new StdioClientTransport({ command: mcp.command, args: mcp.args, env: Object.fromEntries(mcp.env.map(({ name, value }) => [name, value])) }));
  t.after(() => client.close());
  await send(Array.from({ length: 60 }, (_, i) => 'line ' + (i + 1) + ' of a message taller than the phone').join('\n'), 'line 60 of a message taller than the phone');
  const scroller = page.locator('[data-slot="thread-scroll"]');
  const fromEnd = () => scroller.evaluate((b) => Math.round(b.scrollHeight - b.scrollTop - b.clientHeight));
  const frames = () => page.evaluate(() => new Promise((ok) => requestAnimationFrame(() => requestAnimationFrame(ok))));
  const atEnd = async (what, ms = 5000) => { for (const end = Date.now() + ms; (await fromEnd()) > 1;) { assert.ok(Date.now() < end, what + ': ' + (await fromEnd()) + ' px from the end'); await page.waitForTimeout(100); } };
  assert.ok(await scroller.evaluate((b) => b.scrollHeight > b.clientHeight + 200), 'the chat is taller than its scroller');
  await atEnd('at the bottom before the card');
  const fold = page.locator('[data-slot="pinned-fold"]');
  assert.equal(await fold.count(), 0, 'no pinned line before the card');
  await client.callTool({ name: 'pin_card', arguments: { id: 'report', kind: 'markdown', text: 'Worker report: all green' } });
  await fold.getByText('1 pinned').waitFor({ timeout: 15000 });
  await page.waitForTimeout(300); // every observer and frame after the line shows has run
  await atEnd('the last reply line is in view after the pinned line shows');
  await shot(page, 'phone-next-pinned-at-bottom');
  // Turned to landscape and back (past 48rem wide, the chat is drawn anew): the new scroller is the one that follows.
  await page.setViewportSize({ width: 900, height: 400 });
  await page.waitForFunction(() => innerWidth === 900);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForFunction(() => innerWidth === 390);
  await atEnd('at the bottom after turning the phone');
  // Opened, the cards take more room; folded again, the reader is still at the bottom.
  await fold.locator('summary').click();
  await page.locator('[data-slot="pinned-card"]').waitFor();
  await frames(); // no new event comes to move it: the scroller's own resize must, before the next frame
  await atEnd('still at the bottom with the cards open', 0);
  await fold.locator('summary').click();
  await page.locator('[data-slot="pinned-card"]').waitFor({ state: 'hidden' });
  await frames(); // no new event comes to move it: the scroller's own resize must, before the next frame
  await atEnd('still at the bottom with the cards folded', 0);
  assert.deepEqual(errors, []);
});

// A busy coordinated chat: a turn running a long tool step, 30 messages waiting for it (plus one already delivered),
// a sprint card pinned. The oldest has waited 2 h 5 min (and half a minute, so the floor holds while the test runs).
const BUSY = '00000000-0000-4000-8000-000000010901', QUEUED = 30;
function seedBusy(server) {
  const db = new DatabaseSync(path.join(server.directory, '.local', 'state', 'p9-foundation', 'p9.db'));
  db.prepare('INSERT INTO conversations (id, provider, title, state, created) VALUES (?, ?, ?, ?, ?)').run(BUSY, 'claude', 'Busy lead', 'idle', Date.now());
  const event = db.prepare('INSERT INTO events (conversation, type, data, at) VALUES (?, ?, ?, ?)'), at = Date.now();
  const add = (type, data, when = at) => event.run(BUSY, type, JSON.stringify(data), when);
  add('card', { id: 'sprint', kind: 'note', text: 'SPRINT: 7 workers' });
  add('user', { text: 'Run the sprint' });
  add('update', { sessionUpdate: 'tool_call', toolCallId: 't1', title: 'Read the queue', status: 'completed' });
  add('update', { sessionUpdate: 'tool_call', toolCallId: 't2', title: 'Waiting on worker phone', status: 'in_progress' });
  add('held', { id: 'h-delivered', text: 'already delivered', when: 'queue' });
  add('user', { text: 'already delivered', steered: true, held: ['h-delivered'] });
  add('held', { id: 'h0', text: '[p9] worker 0 ended its turn and has a long note that runs past the width of a phone', when: 'queue' }, at - 125.5 * 60000);
  for (let i = 1; i < QUEUED; i++) add('held', { id: 'h' + i, text: `[p9] worker ${i} ended its turn and has a long note that runs past the width of a phone`, when: 'queue' });
  db.close();
}

test('a phone\'s /next keeps the box on screen in a busy chat with 30 queued, and says how long the oldest waited', { timeout: 120000 }, async (t) => {
  const { server, page, errors, box } = await phone(t, 'next-busy', seedBusy);
  await page.goto('about:blank'); // a cold load, not a reload: the link is used once, so a reload after it can open another chat
  await page.goto(server.origin + '/next/#chat=' + BUSY);
  await page.waitForFunction((id) => document.querySelector('[data-slot="thread-scroll"]')?.dataset.threadChat === id, BUSY, { timeout: 15000 });
  const line = page.locator('[data-slot="queued-status"]');
  await line.waitFor({ timeout: 15000 });
  assert.equal(await line.innerText(), QUEUED + ' queued, oldest waiting 2 h 5 min');
  const onScreen = () => box.evaluate((b) => { const r = b.getBoundingClientRect(), hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return { top: Math.round(r.top), bottom: Math.round(r.bottom), height: innerHeight, inside: r.height > 0 && r.top >= 0 && r.bottom <= innerHeight, hit: hit === b }; });
  const seen = await onScreen();
  assert.ok(seen.inside && seen.hit, 'the box is on screen with 30 queued: ' + JSON.stringify(seen));
  await box.focus();
  assert.ok(await box.evaluate((b) => document.activeElement === b), 'the box takes focus');
  await shot(page, 'phone-next-busy');
  assert.deepEqual(errors, []);
});

// A message waiting for the turn's end is edited from the phone: its pencil opens the editor with Save and Cancel to tap,
// return is a new line, and what goes at the turn's end is the edited text, once.
test('a touch phone\'s /next edits a message where it waits with Save and Cancel, and the edited words are sent', { timeout: 120000 }, async (t) => {
  const { server, page, errors, chat, said } = await phone(t, 'next-held-edit', undefined, { hasTouch: true });
  assert.ok(await page.evaluate(() => matchMedia('(pointer: coarse)').matches), 'the phone has a touch screen');
  assert.equal((await server.desk('/chat/' + chat + '/prompt', 'POST', { text: 'gate' })).status, 202);
  await page.getByText('gating', { exact: true }).waitFor({ timeout: 20000 });
  const { held } = (await server.desk('/chat/' + chat + '/prompt', 'POST', { text: 'then fix the docs', when: 'queue' })).body;
  assert.ok(held, 'it waits');
  const pencil = page.getByRole('button', { name: 'Edit it where it waits' }), editor = page.locator('[data-slot="held-edit"]');
  const save = page.getByRole('button', { name: 'Save', exact: true }), cancel = page.getByRole('button', { name: 'Cancel', exact: true });
  await pencil.waitFor({ timeout: 20000 });
  assert.ok((await pencil.boundingBox()).height >= 44, 'the pencil is big enough for a finger');
  await pencil.tap();
  await editor.fill('not kept');
  await cancel.tap();
  await editor.waitFor({ state: 'detached' });
  await page.getByText('then fix the docs', { exact: true }).waitFor();
  await pencil.tap();
  await editor.press('End'); await editor.press('Enter'); await editor.pressSequentially('and the tests');
  assert.equal(await editor.inputValue(), 'then fix the docs\nand the tests', 'return is a new line');
  for (const button of [save, cancel]) assert.ok((await button.boundingBox()).height >= 44, 'big enough for a finger');
  assert.deepEqual(await sticksOut(page, 'main'), [], 'the editor fits 390 px');
  for (const dark of [true, false]) {
    await page.evaluate((on) => document.documentElement.classList.toggle('dark', on), dark);
    await page.waitForTimeout(500); // the colours fade over
    await shot(page, 'phone-held-edit-' + (dark ? 'dark' : 'light'));
  }
  // Typed and not saved, it is still open after the page was dropped.
  await page.reload();
  await editor.waitFor({ timeout: 20000 });
  assert.equal(await editor.inputValue(), 'then fix the docs\nand the tests', 'the unsaved words are back');
  // No signal: told at once, the editor still open.
  await page.evaluate(() => localStorage.setItem('t-off', '1'));
  await save.tap();
  await page.getByText('was not saved: this phone is offline').waitFor({ timeout: 5000 });
  assert.ok(await editor.isEditable(), 'the editor stays open');
  await page.evaluate(() => localStorage.removeItem('t-off'));
  // The desk's save came first: the phone names its own buttons, and a second Save puts its words over it.
  assert.equal((await server.desk('/chat/' + chat + '/held-text', 'POST', { held, text: 'from the desk', was: 'then fix the docs' })).status, 200);
  await save.tap();
  await page.getByText('Save puts yours over it; Cancel keeps that one.').waitFor({ timeout: 20000 });
  await save.tap();
  await editor.waitFor({ state: 'detached' });
  assert.equal(await page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('p9-next-held-edits')).length), 0, 'a saved edit is not kept');
  await writeFile(path.join(server.workspace, 'go'), '');
  for (const end = Date.now() + 20000; !(await said('then fix the docs\nand the tests'));) { assert.ok(Date.now() < end, 'the edited message went'); await page.waitForTimeout(100); }
  assert.equal(await said('then fix the docs\nand the tests'), 1); assert.equal(await said('then fix the docs'), 0, 'the old words did not go');
  assert.deepEqual(errors, []);
});

// A save with no sure answer is remembered with the edit; a later save whose code did not load keeps that, so the note still
// says the words may have gone when the message leaves.
test('a phone\'s /next edit that may already be saved still says so after a save whose code did not load', { timeout: 120000 }, async (t) => {
  // The service worker would serve the file past page.route.
  const { server, page, errors, chat } = await phone(t, 'next-held-lost', undefined, { hasTouch: true, serviceWorkers: 'block' });
  assert.equal((await server.desk('/chat/' + chat + '/prompt', 'POST', { text: 'gate' })).status, 202);
  await page.getByText('gating', { exact: true }).waitFor({ timeout: 20000 });
  const { held } = (await server.desk('/chat/' + chat + '/prompt', 'POST', { text: 'then fix the docs', when: 'queue' })).body;
  const editor = page.locator('[data-slot="held-edit"]'), lost = () => page.evaluate(([k, h]) => JSON.parse(localStorage.getItem(k) ?? '{}')[h]?.lost, ['p9-next-held-edits:' + chat, held]);
  await page.route('**/held-text', (route) => route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: 'daemon-unavailable' }) }));
  await page.getByRole('button', { name: 'Edit it where it waits' }).click();
  await editor.fill('then fix the tests');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await page.getByText('got no sure answer').waitFor({ timeout: 20000 });
  assert.equal(await lost(), 'then fix the tests');
  await page.route(/\/store-clicks[-.][^/]*\.js(\?.*)?$/, (route) => route.abort());
  await page.reload();
  await editor.waitFor({ timeout: 20000 });
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await page.getByText('was not saved (this part of P9 did not load; if P9 was updated, reload the page). It is still open.').waitFor({ timeout: 10000 });
  await shot(page, 'phone-held-edit-no-code');
  assert.equal(await lost(), 'then fix the tests', 'still marked as maybe saved');
  assert.equal((await server.desk('/chat/' + chat + '/unhold', 'POST', { held, drop: true })).status, 200);
  await page.getByText('it may have gone with these words', { exact: false }).waitFor({ timeout: 20000 });
  assert.deepEqual(errors, []);
});

// An edited message needs its sender and its editor: a phone revoked (or locked) while the message waits stops the one it worded and
// the one it sent, whoever touched it last, and nothing else in the queue.
test('a phone revoked while messages wait sends neither the one it edited nor the one it sent', { timeout: 120000 }, async (t) => {
  const server = await remoteDaemon(t, { setup, args: ['--acp-override', path.join(root, 'test/fake-acp-agent.mjs')] });
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const session = await enrollDevice(server, await passkeyDevice(browser, server, 'held-' + randomUUID().slice(0, 5)));
  const other = await enrollDevice(server, await passkeyDevice(browser, server, 'lock-' + randomUUID().slice(0, 5)));
  const chat = (await server.desk('/chat', 'POST', { provider: 'claude' })).body.conversation;
  const events = async () => (await server.desk('/chat/events?after=0&only=' + chat)).body.events;
  const until = async (check, what) => { for (const end = Date.now() + 20000; !(await check());) { assert.ok(Date.now() < end, 'timed out: ' + what); await new Promise((r) => setTimeout(r, 50)); } };
  const onPhone = (route, body) => server.remote(route, { method: 'POST', session, body });
  const prompt = `/chat/${chat}/prompt`, held = `/chat/${chat}/held-text`;
  assert.equal((await server.desk(prompt, 'POST', { text: 'gate' })).status, 202);
  await until(async () => (await events()).some((e) => e.data?.content?.text === 'gating'), 'the turn');
  const desk = [];
  for (const text of ['desk alone', 'desk one', 'desk two', 'desk three']) desk.push((await server.desk(prompt, 'POST', { text, when: 'queue' })).body.held);
  const phones = (await onPhone(prompt, { text: 'phone one', when: 'queue' })).body.held;
  assert.ok(desk.every(Boolean) && phones, 'all five wait');
  assert.equal((await onPhone(held, { held: desk[1], text: 'desk one, by the phone', was: 'desk one' })).status, 200);
  // The desk's own edit on top of a phone's does not drop the phone from it.
  assert.equal((await onPhone(held, { held: desk[2], text: 'desk two, by the phone', was: 'desk two' })).status, 200);
  assert.equal((await server.desk(held, 'POST', { held: desk[2], text: 'desk two, by both', was: 'desk two, by the phone' })).status, 200);
  assert.equal((await server.desk(held, 'POST', { held: phones, text: 'phone one, by the desk', was: 'phone one' })).status, 200);
  assert.equal((await server.remote(held, { method: 'POST', session: other, body: { held: desk[3], text: 'desk three, by the other phone', was: 'desk three' } })).status, 200);
  assert.equal((await server.desk(`/devices/${session.device}/revoke`, 'POST')).status, 200);
  assert.equal((await server.desk(`/devices/${other.device}/lock`, 'POST')).status, 200);
  // It will not go, so the desk's next edit is refused, not taken and then dropped.
  const late = await server.desk(held, 'POST', { held: desk[1], text: 'the desk again', was: 'desk one, by the phone' });
  assert.deepEqual([late.status, late.body.error], [409, 'sender-signed-out']);
  assert.equal((await onPhone(held, { held: desk[0], text: 'after the revoke', was: 'desk alone' })).status, 401);
  await writeFile(path.join(server.workspace, 'go'), '');
  await until(async () => (await events()).some((e) => e.type === 'user' && /desk alone/.test(e.data.text)), 'the queue to go');
  const all = await events();
  assert.deepEqual(all.filter((e) => e.type === 'user').map((e) => e.data.text), ['gate', 'desk alone'], 'only the message no phone touched');
  assert.deepEqual(all.filter((e) => e.type === 'unheld').map((e) => [e.data.id, e.data.why]).sort(), [desk[1], desk[2], desk[3], phones].map((id) => [id, 'session-ended']).sort());
});
