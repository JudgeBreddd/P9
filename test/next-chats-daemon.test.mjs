// /next in the desktop app with a real daemon and the fake agent: the waiting folder (old items quiet, a new one gets one
// notice, Skip, a file with no answer line), an agent's images (shown from data:, nothing remote fetched), a send while
// the folder picker is open, and a turn that ends with the window in the background (one notice, none on a replay).
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { _electron } from '@playwright/test';
import { welcomeWords } from '../apps/web/src/next/welcome-words.mjs';
import { jump } from './next-live-shared.mjs';
import { closeApp, daemon, http, authenticated, root, versionSeen } from './helpers.mjs';

const fake = path.join(root, 'test/fake-acp-agent.mjs');
const call = (instance, route, method = 'GET', body) => http({ socketPath: path.join(instance.state, 'daemon.sock'), route, method,
  headers: { ...authenticated(instance.credentials), ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
  body: body === undefined ? undefined : JSON.stringify(body) }).then((result) => JSON.parse(result.text || '{}'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function open(t, instance, saved) {
  const home = await mkdtemp(path.join(os.tmpdir(), 'p9-next-chats-')), profile = path.join(home, 'profile');
  t.after(() => rm(home, { recursive: true, force: true }));
  await mkdir(profile, { recursive: true }); await versionSeen(profile);
  if (saved) await writeFile(path.join(profile, 'p9-settings.json'), JSON.stringify(saved));
  const env = { ...process.env, P9_NEXT: '1' }; delete env.ELECTRON_RUN_AS_NODE;
  const app = await _electron.launch({ args: [path.join(root, 'apps/desktop/start.cjs'), '--state', instance.state, '--user-data-dir=' + profile], env, chromiumSandbox: true, timeout: 20000 });
  instance.beforeStop(() => closeApp(app)); // before the folder goes: hooks run in registration order
  const page = await app.firstWindow();
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.locator('[data-slot="chat-dock"] textarea').first().waitFor({ timeout: 30000 });
  const shot = async (name) => { if (!process.env.GITHUB_ACTIONS) { await page.waitForTimeout(400); console.log('P9_SHOT ' + name + ' ' + (await page.screenshot({ type: 'png' })).toString('base64')); } };
  return { app, page, shot };
}
const row = (page, text) => page.locator('[data-slot="sidebar-thread-card"]', { hasText: text });

test('/next desktop: the waiting folder: an old item waits quietly, a new one gets one notice, Skip, a file with no answer line is left as it was', { timeout: 120000 }, async (t) => {
  const instance = await daemon(t, undefined, false, async (paths) => {
    const w = paths.workspace;
    await mkdir(path.join(w, '_waiting'), { recursive: true }); await mkdir(path.join(w, 'hub'), { recursive: true });
    await writeFile(path.join(w, 'hub/registry.json'), JSON.stringify({ scripts: [], apps: [], pages: [] }));
    await writeFile(path.join(w, 'AGENTS.md'), '# Projects\n');
    await writeFile(path.join(w, '_waiting/old-question.md'), '# Old question\n\nA.\n\n**Project:** Example Project\n');
    await writeFile(path.join(paths.directory, 'settings.json'), JSON.stringify({ waiting: '_waiting', registry: 'hub/registry.json', primary: 'AGENTS.md' }));
    return { args: ['--acp-override', fake, '--settings', path.join(paths.directory, 'settings.json')] };
  });
  const { app, page, shot } = await open(t, instance);
  // The waiting folder is read every 20 s: the page's own clock goes on by one read, and this waits for its answer.
  await app.evaluate(({ ipcMain }) => { const h = ipcMain._invokeHandlers.get('p9:mission'); ipcMain.removeHandler('p9:mission'); global.__reads = 0;
    ipcMain.handle('p9:mission', async (...args) => { try { return await h(...args); } finally { global.__reads += 1; } }); });
  const reads = () => app.evaluate(() => global.__reads);
  const nextRead = async () => { const had = await reads(); await jump(page, 20000); for (let i = 0; i < 100 && await reads() === had; i++) await sleep(50); assert.ok(await reads() > had, 'the waiting folder was not read again'); await sleep(300); };
  await page.clock.install(); await page.reload(); await page.locator('[data-slot="chat-dock"] textarea').first().waitFor({ timeout: 30000 });
  const bell = page.locator('[data-slot="bell"]'), center = page.locator('[data-slot="notification-center"]'), win = page.locator('[data-slot="review-window"]');
  const rows = center.locator('[data-slot="center-waiting"]'), toast = page.locator('[data-slot="toast"]');
  // Every notice raised, kept after its toast has gone.
  await page.evaluate(() => { window.__said = []; new MutationObserver((list) => { for (const m of list) for (const n of m.addedNodes) if (n.nodeType === 1) for (const el of [n, ...n.querySelectorAll('[data-slot="toast"]')]) if (el.matches('[data-slot="toast"]')) window.__said.push(el.textContent); }).observe(document.body, { childList: true, subtree: true }); });
  const said = (text) => page.evaluate((text) => window.__said.filter((s) => s.includes(text)).length, text);
  const centerRows = async () => { await bell.click(); await rows.first().waitFor(); const r = await rows.allInnerTexts(); await page.keyboard.press('Escape'); await center.waitFor({ state: 'hidden' }); return r; };
  // There at the first read: quiet, a count in the bell only.
  await page.locator('[data-slot="bell"][aria-label^="Notification Center ("]').waitFor({ timeout: 30000 });
  assert.deepEqual(await centerRows(), ['1 item in _waiting/\nwaiting']);
  assert.equal(await said('need'), 0, 'an item there at the start made a notice');
  // An item a chat writes: the next read (every 20 s, on the page's own clock) raises one notice and a bell row.
  await writeFile(path.join(instance.workspace, '_waiting/new-question.md'), '# Made by the chat\n\nA.\n');
  await nextRead();
  await toast.filter({ hasText: '1 item needs you' }).waitFor({ timeout: 30000 });
  await shot('next-waiting-notice');
  assert.deepEqual(await centerRows(), ['1 item needs you\n_waiting/', '1 item in _waiting/\nwaiting'], 'the new item first; no project in its file, so no " · "');
  // The next read finds nothing new: no second notice.
  await nextRead();
  assert.equal(await said('needs you'), 1, 'one notice per new item, not one per read');
  // Its review window: no project, so "N of M" alone; Skip sends it to wait with the old one.
  await bell.click(); await rows.first().click();
  await win.locator('h2').filter({ hasText: /^\d of 2$/ }).waitFor();
  await win.locator('[data-slot="review-skip"]').click();
  if (await win.count()) await page.keyboard.press('Escape'); // Skip moves on to the next item, closing only after the last
  await win.waitFor({ state: 'detached' });
  assert.deepEqual(await centerRows(), ['2 items in _waiting/\nwaiting'], 'skipped: it waits with the old one');
  // The waiting list: the item naming a project shows "project · age" and its project in the title.
  await bell.click(); await rows.first().click();
  const list = win.locator('[data-slot="review-row"]');
  await list.nth(1).waitFor();
  assert.match(await list.filter({ hasText: 'Old question' }).innerText(), /Example Project · /);
  assert.doesNotMatch(await list.filter({ hasText: 'Made by the chat' }).innerText(), / · /);
  await list.filter({ hasText: 'Old question' }).click();
  await win.locator('h2').filter({ hasText: /^\d of 2 · Example Project$/ }).waitFor();
  await shot('next-waiting-review');
  await page.keyboard.press('Escape'); await win.waitFor({ state: 'detached' });
  // A file with no A. line: Save says why, and the file is not touched.
  const noLine = '# No answer line\n\nQ1:\nQ2:\n';
  await writeFile(path.join(instance.workspace, '_waiting/qa-lines.md'), noLine);
  await nextRead();
  await page.waitForFunction(() => window.__said.filter((s) => s.includes('needs you')).length === 2, null, { timeout: 30000 });
  await bell.click(); await rows.filter({ hasText: 'needs you' }).click(); // a new item's row opens that item
  await win.locator('[data-slot="review-file"]', { hasText: 'Q2:' }).waitFor();
  await win.locator('[data-slot="review-answer"]').fill('Q1 yes, Q2 yes');
  await win.locator('[data-slot="review-save"]').click();
  await toast.filter({ hasText: '_waiting/qa-lines.md has no empty answer line' }).waitFor({ timeout: 10000 });
  assert.equal(await readFile(path.join(instance.workspace, '_waiting/qa-lines.md'), 'utf8'), noLine);
  console.log('PASS /next waiting: old item quiet, one notice for a new one, Skip, project rows and title, no-answer-line file untouched');
});

test('/next desktop: an agent\'s images show at their real size from data:, an address-only image is never fetched, a file the agent viewed shows (threat model rows 26, 27)', { timeout: 120000 }, async (t) => {
  const instance = await daemon(t, undefined, false, async () => ({ args: ['--acp-override', fake] }));
  const { page, shot } = await open(t, instance);
  const asked = []; page.on('request', (request) => { if (!/^(data|p9|blob):/.test(request.url())) asked.push(request.url()); });
  const codex = (await call(instance, '/chat', 'POST', { provider: 'codex' })).conversation;
  await call(instance, `/chat/${codex}/prompt`, 'POST', { text: 'title Pictures' });
  await row(page, 'Pictures').click();
  await call(instance, `/chat/${codex}/prompt`, 'POST', { text: 'images' });
  const thread = page.locator('[data-slot="thread-messages"]');
  const sized = (n) => page.waitForFunction((n) => { const all = [...document.querySelectorAll('[data-slot="thread-messages"] img')]; return all.length >= n && all.every((i) => i.complete && i.naturalWidth); }, n, { timeout: 20000 });
  await sized(2);
  assert.deepEqual(await thread.locator('img').evaluateAll((list) => list.map((i) => [i.naturalWidth, i.naturalHeight, i.src.slice(0, 22)])),
    [[320, 200, 'data:image/png;base64,'], [120, 90, 'data:image/png;base64,']], 'the generated image and the reply\'s image, from data:');
  await thread.getByText('[image not shown: only PNG, JPEG, GIF or WebP up to 6 MB, 4 at a time]').waitFor();
  await shot('next-agent-images');
  // The view_image path: the daemon reads the file; the shot, its file:// twin and the reply's link show, the rest do not.
  await call(instance, `/chat/${codex}/prompt`, 'POST', { text: 'images from disk' });
  await sized(5);
  assert.deepEqual(await thread.locator('img').evaluateAll((list) => list.slice(2).map((i) => [i.naturalWidth, i.naturalHeight])), [[64, 48], [64, 48], [64, 48]]);
  assert.deepEqual(asked.filter((url) => /example\.com|never-read|fake\.png|big\.png/.test(url)), [], 'nothing fetched for an image');
  await shot('next-agent-images-disk');
  console.log('PASS /next agent images: 320x200 and 120x90 from data:, the address-only image not fetched, a viewed file shown 3 times at 64x48');
});

test('/next desktop: a message sent while the folder picker is open keeps the chat; a turn ending in the background makes one notice, a replay none (threat model row 21)', { timeout: 120000 }, async (t) => {
  const instance = await daemon(t, undefined, false, async () => ({ args: ['--acp-override', fake] }));
  await mkdir(path.join(instance.workspace, 'proj'), { recursive: true });
  const { app, page, shot } = await open(t, instance);
  // The folder race: the picker answers only after the first message went.
  await page.getByRole('button', { name: 'New chat', exact: true }).first().click();
  const folder = page.locator('[data-slot="chat-folder"] button');
  await folder.waitFor({ timeout: 15000 });
  const original = (await call(instance, '/chat')).conversations[0].id;
  await app.evaluate(({ dialog }) => { dialog.showOpenDialog = () => new Promise((resolve) => { globalThis.finishFolderPick = resolve; }); });
  await folder.click();
  const box = page.locator('[data-slot="chat-dock"] textarea').first();
  await box.fill('hello'); await box.press('Enter');
  await page.locator('[data-slot="thread-messages"]', { hasText: 'echo:hello' }).waitFor({ timeout: 20000 });
  await app.evaluate((_, selected) => globalThis.finishFolderPick({ canceled: false, filePaths: [selected] }), path.join(instance.workspace, 'proj'));
  await page.getByText('This chat has a message now, so it stays in its folder.').waitFor({ timeout: 15000 });
  await shot('next-folder-race');
  const left = (await call(instance, '/chat')).conversations.map((c) => c.id);
  assert.deepEqual(left, [original], 'the picked folder made no second chat and the first stayed');

  // A turn that ends with the window in the background: one OS notice in P9's words (agent, chat name), no reply text.
  const background = () => { window.__notes = []; document.hasFocus = () => false; window.Notification = class { constructor(title, o) { window.__notes.push([title, o.body]); } }; };
  await page.evaluate(background);
  const id = (await call(instance, '/chat', 'POST', { provider: 'claude' })).conversation;
  await call(instance, `/chat/${id}/prompt`, 'POST', { text: 'title Done later' });
  await row(page, 'Done later').waitFor({ timeout: 15000 });
  await page.waitForFunction(() => window.__notes.length > 0, null, { timeout: 15000 });
  await sleep(1000);
  assert.deepEqual(await page.evaluate(() => window.__notes), [['Claude finished', 'Done later']], 'one notice, agent and chat name only');
  // A reload replays that turn's end: no notice.
  await page.addInitScript(background);
  await page.reload(); await row(page, 'Done later').waitFor({ timeout: 30000 });
  await sleep(1500);
  assert.deepEqual(await page.evaluate(() => window.__notes), [], 'a replayed turn end made a notice');
  console.log('PASS /next folder race kept the chat; a background turn end made 1 notice, the replay none');
});

test('/next desktop: the model menu lists the agent\'s own models and a pick reaches it; / lists its commands, a scrolled list keeps its scroll over a turn; a new chat says how to start', { timeout: 120000 }, async (t) => {
  const instance = await daemon(t, undefined, false, async () => ({ args: ['--acp-override', fake] }));
  const id = (await call(instance, '/chat', 'POST', { provider: 'claude' })).conversation;
  await call(instance, `/chat/${id}/prompt`, 'POST', { text: 'title Models' });
  const { page, shot } = await open(t, instance);
  await row(page, 'Models').click();
  const trigger = page.locator('[data-slot="model-menu-trigger"]'), pop = page.locator('[data-slot="model-menu-popover"]');
  await trigger.click();
  for (const name of ['Default (recommended)', 'Opus', 'Haiku']) await pop.getByText(name, { exact: true }).waitFor({ timeout: 15000 });
  await pop.getByText('Opus', { exact: true }).click();
  await page.locator('[data-slot="model-menu-note"]').getByText('Opus pending: it applies with your next message.').waitFor();
  await page.keyboard.press('Escape');

  const box = page.locator('[data-slot="chat-dock"] textarea').first(), list = page.locator('[data-slot="slash-list"]');
  const shown = () => list.getByRole('button').evaluateAll((els) => els.map((e) => e.querySelector('b').textContent));
  await box.fill('/'); await list.waitFor();
  assert.deepEqual(await shown(), ['/compact', '/context', '/review'], 'the agent\'s own commands');
  // A list taller than its box scrolls, and a turn's redraw keeps the scroll and the rows.
  const short = await page.addStyleTag({ content: '[data-slot="slash-list"] { max-height: 40px !important; }' });
  const low = await list.evaluate((m) => { m.scrollTop = m.scrollHeight; m.firstElementChild.kept = 1; return m.scrollTop; });
  assert.ok(low > 0, 'the short list scrolls');
  await call(instance, `/chat/${id}/prompt`, 'POST', { text: 'hello' });
  await page.locator('[data-slot="thread-messages"]', { hasText: 'echo:hello' }).waitFor({ timeout: 20000 });
  await sleep(500);
  assert.deepEqual(await list.evaluate((m) => [m.scrollTop, m.firstElementChild.kept]), [low, 1], 'same rows, same scroll after the turn');
  await short.evaluate((el) => el.remove());

  await box.fill('model'); await box.press('Enter');
  await page.locator('[data-slot="thread-messages"]', { hasText: 'model:opus' }).waitFor({ timeout: 20000 });
  assert.equal((await trigger.innerText()).trim(), 'Opus · Medium (Default)', 'the menu names the model and effort now in use, the start effort marked as the old pill did');

  await page.getByRole('button', { name: 'New chat', exact: true }).first().click();
  const hint = page.locator('[data-slot="start-hint"]');
  await hint.waitFor({ timeout: 15000 });
  assert.equal(await hint.innerText(), 'Type your first message below to start.');
  assert.ok(await hint.evaluate((h) => h.scrollWidth <= h.clientWidth), 'the hint fits');
  await shot('next-models-new-chat');
  console.log('PASS /next models: 3 agent models, Opus picked and used; / lists 3 commands; a scrolled list kept its scroll over a turn; the start hint');
});

test('/next desktop: the window\'s file list and read take one string path; ../, links and locked names are refused (threat model row 23), a write is not the page\'s', { timeout: 120000 }, async (t) => {
  const instance = await daemon(t, undefined, false, async (paths) => {
    const w = paths.workspace;
    for (const dir of ['_' + 'private', 'proj']) await mkdir(path.join(w, dir), { recursive: true });
    await writeFile(path.join(w, 'proj/notes.md'), 'project notes\nline two\n');
    await writeFile(path.join(w, '_' + 'private/secret.md'), 'secret\n');
    await symlink(paths.directory, path.join(w, 'out'));
    return { args: ['--acp-override', fake] };
  });
  const { page } = await open(t, instance);
  const ask = (action, payload) => page.evaluate(([a, p]) => window.p9.mission(a, p), [action, payload]);
  const refused = { status: 400, body: { error: 'request-refused' } };
  for (const [action, payload] of [['list', { path: 7 }], ['read', {}], ['read', { path: ['proj/notes.md'] }], ['list', { path: '../' }], ['list', { path: 'out' }],
    ['read', { path: 'out/settings.json' }], ['list', { path: '_' + 'private' }], ['read', { path: '_' + 'private/secret.md' }], ['read', { path: 'proj/../_' + 'private/secret.md' }]]) {
    // A locked name goes back with the refusal, so the person is told which one; a ../ is refused before names are read.
    const lockedName = /^_private(\/|$)/.test(payload.path ?? '') ? { locked: '_' + 'private' } : {};
    assert.deepEqual(await ask(action, payload), { ...refused, body: { ...refused.body, ...lockedName } }, action + ' ' + JSON.stringify(payload));
  }
  assert.equal((await ask('read', { path: 'proj/notes.md' })).body.content, 'project notes\nline two\n');
  await assert.rejects(ask('write', { path: 'proj/notes.md', content: 'x' }), /ipc-sender-refused/);
  console.log('PASS /next file list and read: 9 bad paths refused, locked names named, a good read answered, write refused');
});

test('/next desktop: the events route refuses bad only= and until=; a chat ID the bridge will not narrow to still goes live; a stopped chat is read only when opened', { timeout: 150000 }, async (t) => {
  const instance = await daemon(t, undefined, false, async () => ({ args: ['--acp-override', fake] }));
  const ended = async (id) => { for (let i = 0; i < 300; i++) { if ((await call(instance, '/chat/events?after=0&only=' + id)).events.some((e) => e.type === 'turn-end')) return; await sleep(100); } throw new Error('no turn end'); };
  const make = async (title) => { const id = (await call(instance, '/chat', 'POST', { provider: 'claude' })).conversation;
    for (const text of ['hello', 'title ' + title]) { const n = (await call(instance, '/chat/events?after=0&only=' + id)).events.filter((e) => e.type === 'turn-end').length;
      await call(instance, `/chat/${id}/prompt`, 'POST', { text });
      for (let i = 0; i < 300 && (await call(instance, '/chat/events?after=0&only=' + id)).events.filter((e) => e.type === 'turn-end').length === n; i++) await sleep(100); }
    await ended(id); return id; };
  const old = await make('Old'), real = await make('Real');
  await call(instance, `/chat/${old}/stop`, 'POST');
  for (const q of ['only=x', 'only=' + real + '&until=-1', 'after=5&only=' + real + '&until=4', 'only=' + Array(101).fill(real).join(',')])
    assert.equal((await call(instance, '/chat/events?' + q)).error, 'request-refused', q);
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(path.join(instance.directory, '.local', 'state', 'p9-foundation', 'p9.db'), { timeout: 5000 });
  db.prepare("INSERT INTO conversations (id, provider, title, state, created) VALUES ('fixture-claude', 'claude', 'Fixture', 'idle', ?)").run(Date.now());
  db.close();

  const { app, page } = await open(t, instance);
  await app.evaluate(({ ipcMain }) => { const h = ipcMain._invokeHandlers.get('p9:chat'); ipcMain.removeHandler('p9:chat'); global.__only = [];
    ipcMain.handle('p9:chat', (e, action, body) => { if (action === 'events') global.__only.push(...(body?.only ?? [])); return h(e, action, body); }); });
  await page.reload();
  await row(page, 'Real').waitFor({ timeout: 30000 });
  await page.locator('[data-slot="chat-feed"]', { hasText: 'Chat live' }).waitFor({ timeout: 30000 });
  await row(page, 'Fixture').waitFor();
  await sleep(3000);
  assert.equal((await app.evaluate(() => global.__only)).includes(old), false, 'a stopped chat was read at launch');
  await row(page, 'Old').click();
  await page.locator('[data-slot="thread-messages"]', { hasText: 'echo:hello' }).waitFor({ timeout: 20000 });
  assert.ok((await app.evaluate(() => global.__only)).includes(old), 'the opened chat was read');
  await row(page, 'Fixture').click();
  await page.getByText('Type your first message below to start.').or(page.locator('[data-slot="thread-messages"]')).first().waitFor({ timeout: 15000 });
  await page.locator('[data-slot="chat-feed"]', { hasText: 'Chat live' }).waitFor();
  console.log('PASS /next events: 4 bad queries refused; a non-UUID chat listed and live; a stopped chat read only when opened');
});

test('/next desktop: the terminal is one of P9\'s own tmux shells through the desktop\'s relay; reopening keeps it, bad IDs are refused, exit then Refresh starts another (threat model row 13)', { skip: process.platform === 'win32' ? 'tmux' : false, timeout: 120000 }, async (t) => {
  const instance = await daemon(t, undefined, false, async () => ({ args: ['--tmux-socket', 'p9t-' + randomUUID().slice(0, 8)] }));
  t.after(() => call(instance, '/stop-all', 'POST').catch(() => {}));
  const { page, shot } = await open(t, instance);
  const state = page.locator('[data-slot="dev-terminal-state"]'), toggle = page.locator('[data-slot="sidebar-footer"], [data-sidebar="footer"]').getByRole('button', { name: 'Terminal' });
  const shows = (w) => page.waitForFunction((want) => document.querySelector('[data-slot="dev-terminal-screen"] .xterm-rows')?.textContent.replace(/ /g, ' ').includes(want), w, { timeout: 10000 });
  const type = async (line) => { await page.click('[data-slot="dev-terminal-screen"]'); await page.keyboard.type(line); await page.keyboard.press('Enter'); };
  await toggle.click();
  await state.filter({ hasText: /^Connected$/ }).waitFor({ timeout: 15000 });
  assert.deepEqual((await call(instance, '/terminals')).terminals.map((x) => x.state), ['running'], 'opening it started one shell');
  assert.equal(await page.getByRole('button', { name: 'Refresh', exact: true }).count(), 0, 'no Refresh while connected');
  await type('echo P9-DOCK-4""2'); await shows('P9-DOCK-42');
  await toggle.click(); await page.locator('[data-slot="dev-terminal"]').waitFor({ state: 'detached', timeout: 10000 });
  await toggle.click(); await state.filter({ hasText: /^Connected$/ }).waitFor({ timeout: 15000 });
  await type('echo P9-AGAIN-4""2'); await shows('P9-AGAIN-42');
  assert.equal((await call(instance, '/terminals')).terminals.length, 1, 'reopening kept the one shell');
  await assert.rejects(page.evaluate(() => window.p9.terminalOpen('../../devices/reset')), /ipc-sender-refused/);
  assert.equal(await page.evaluate(() => window.p9.terminal('stop', { id: 'x' })).then((r) => r.status), 400);
  await type('exit');
  const refresh = page.locator('[data-slot="dev-terminal"]').getByRole('button', { name: 'Refresh', exact: true });
  await refresh.waitFor({ timeout: 10000 });
  await shot('next-terminal-exited');
  await refresh.click();
  await state.filter({ hasText: /^Connected$/ }).waitFor({ timeout: 15000 });
  assert.deepEqual((await call(instance, '/terminals')).terminals.map((x) => x.state).sort(), ['running', 'stopped'], 'Refresh started a second shell after exit');
  console.log('PASS /next terminal: one shell on open, keys run, reopen keeps it, bad ID refused, exit then Refresh starts another');
});

test('/next desktop: a hidden terminal is said to still run, and the bar picks, makes and stops terminals, floating and docked', { skip: process.platform === 'win32' ? 'tmux' : false, timeout: 120000 }, async (t) => {
  const socket = 'p9t-' + randomUUID().slice(0, 8);
  const instance = await daemon(t, undefined, false, async () => ({ args: ['--tmux-socket', socket] }));
  t.after(() => call(instance, '/stop-all', 'POST').catch(() => {}));
  const { page, shot } = await open(t, instance);
  const dock = page.locator('[data-slot="dev-terminal"]'), picker = page.locator('[data-slot="terminal-picker"]');
  const choose = dock.getByRole('button', { name: 'Choose terminal' }), button = (name) => dock.getByRole('button', { name, exact: true });
  const toggle = page.locator('[data-slot="sidebar-footer"], [data-sidebar="footer"]').getByRole('button', { name: 'Terminal' });
  const connected = () => dock.locator('[data-slot="dev-terminal-state"]', { hasText: /^Connected$/ }).waitFor({ timeout: 15000 });
  const shows = (w) => page.waitForFunction((want) => document.querySelector('[data-slot="dev-terminal-screen"] .xterm-rows')?.textContent.includes(want), w, { timeout: 10000 });
  const running = async () => (await call(instance, '/terminals')).terminals.filter((x) => x.state === 'running').map((x) => x.id);
  const sessions = () => execFileSync('tmux', ['-L', socket, 'list-sessions', '-F', '#{session_name}'], { encoding: 'utf8' }).trim().split('\n');
  const notice = (text) => page.locator('[data-slot="toast"]', { hasText: text });
  const hide = async () => { await button('Hide the terminal').click(); await dock.waitFor({ state: 'detached' }); };
  await toggle.click(); await connected();
  await page.locator('[data-slot="dev-terminal-screen"]').click();
  await page.keyboard.type('echo first-4""2'); await page.keyboard.press('Enter'); await shows('first-42');
  const [first] = await running();
  // Stop is red before the pointer reaches it.
  const colour = (el) => getComputedStyle(el).color;
  assert.equal(await button('Stop terminal').evaluate(colour), await page.evaluate(() => { const s = document.createElement('i'); s.style.color = 'var(--destructive)'; document.querySelector('[data-slot="dev-terminal"]').append(s); const c = getComputedStyle(s).color; s.remove(); return c; }));
  await hide();
  await notice('Terminal still running').waitFor({ timeout: 5000 });
  assert.equal(await notice('Terminal still running').locator('[data-slot="toast-description"]').count(), 0, 'the notice is one line');
  await shot('terminal-hidden-one');
  await toggle.click(); await connected();
  await notice('still running').waitFor({ state: 'detached', timeout: 5000 });
  await button('New terminal').click();
  await page.waitForFunction(() => !/first-42/.test(document.querySelector('[data-slot="dev-terminal-screen"] .xterm-rows')?.textContent ?? 'first-42'), null, { timeout: 10000 });
  await connected();
  const second = (await running()).find((id) => id !== first);
  assert.ok(second, 'New made a second terminal');
  await hide();
  await notice('2 terminals still running').waitFor({ timeout: 5000 });
  await shot('terminal-hidden-two');

  // The notice's Open brings it back: both are in the picker. The older one is picked from the floating bar, whose drag leaves the menu alone.
  await notice('2 terminals still running').getByRole('button', { name: 'Open', exact: true }).click(); await connected();
  assert.equal(await dock.getAttribute('data-float'), 'true');
  await choose.click(); await picker.waitFor();
  assert.equal(await picker.getByRole('menuitemradio').count(), 2, 'both terminals are in the picker');
  await shot('terminal-float-picker');
  const at = await dock.boundingBox();
  await picker.getByRole('menuitemradio', { checked: false }).click();
  await picker.waitFor({ state: 'detached' });
  await connected(); await shows('first-42');
  assert.deepEqual(await dock.boundingBox(), at, 'picking did not move the floating terminal');
  await page.keyboard.type('echo typed-4""2'); await page.keyboard.press('Enter'); await shows('typed-42'); // the keys go to the picked one
  // Hidden with the older one shown, Open and the footer's Terminal both bring back that one, not the newest.
  await hide(); await notice('2 terminals still running').getByRole('button', { name: 'Open', exact: true }).click(); await connected(); await shows('typed-42');
  await hide(); await toggle.click(); await connected(); await shows('typed-42');
  // Every control is inside the floating terminal at its smallest width, Connected and not.
  await dock.evaluate((el) => { el.style.width = getComputedStyle(el).minWidth; });
  const fits = () => dock.evaluate((d) => { const r = d.getBoundingClientRect(); return [...d.querySelectorAll('button')].filter((b) => { const x = b.getBoundingClientRect(); return x.left < r.left || x.right > r.right; }).map((b) => b.ariaLabel || b.textContent); });
  assert.deepEqual(await fits(), []);
  assert.ok(await dock.locator('[data-slot="dev-terminal-state"]').evaluate((e) => e.scrollWidth <= e.clientWidth), 'Connected is whole');
  await shot('terminal-float-narrow');

  // Docked: the same picker; Stop asks, then ends the one shown, in the list and in tmux, and the other opens.
  await button('Dock the terminal').click();
  await page.waitForFunction(() => !document.querySelector('[data-slot="dev-terminal"]')?.dataset.float);
  await choose.click(); await picker.waitFor();
  await shot('terminal-dock-picker');
  await page.keyboard.press('Escape'); await picker.waitFor({ state: 'detached' });
  const asked = [], yes = [false, false, true, true];
  page.on('dialog', (d) => { asked.push(d.message()); void (yes.shift() ? d.accept() : d.dismiss()); });
  // Pressed twice and dismissed: both still run.
  await button('Stop terminal').dblclick(); await sleep(500);
  assert.deepEqual(asked, Array(2).fill('Stop this terminal? Whatever runs in it ends.'));
  assert.equal((await running()).length, 2, 'a dismissed question stops nothing');
  // What is typed next goes to the terminal, not to the Stop button, which a space or Enter would press.
  await page.keyboard.type('echo after-4""2'); await page.keyboard.press('Enter'); await shows('after-42');
  assert.equal(asked.length, 2, 'typing after the question asks nothing');
  await button('Stop terminal').hover();
  await shot('terminal-stop-hover');
  await button('Stop terminal').click();
  for (let i = 0; i < 100 && (await running()).includes(first); i++) await sleep(100);
  assert.deepEqual(await running(), [second]);
  const left = sessions();
  assert.ok(left.some((s) => s.includes(second)) && !left.some((s) => s.includes(first)), 'tmux: ' + left);
  await page.waitForFunction(() => !/after-42/.test(document.querySelector('[data-slot="dev-terminal-screen"] .xterm-rows')?.textContent ?? 'after-42'), null, { timeout: 10000 });
  await connected();
  await page.keyboard.type('echo next-4""2'); await page.keyboard.press('Enter'); await shows('next-42');
  assert.equal(asked.length, 3, 'typing after a yes asks nothing');
  await choose.click(); await picker.waitFor();
  assert.equal(await picker.getByRole('menuitemradio').count(), 1, 'the stopped terminal left the picker');
  await page.keyboard.press('Escape'); await picker.waitFor({ state: 'detached' });
  // The last one stopped: nothing runs, so hiding says nothing. Every control still fits beside Refresh.
  await button('Stop terminal').click();
  await dock.getByText('No terminal open', { exact: true }).waitFor({ timeout: 10000 });
  // With none left, keys go nowhere: no question, and no terminal is made.
  await page.keyboard.type('a b'); await page.keyboard.press('Enter'); await sleep(500);
  assert.equal(asked.length, 4); assert.deepEqual(await running(), []);
  assert.ok(await dock.getByText('No terminal open', { exact: true }).isVisible());
  assert.ok(await button('Stop terminal').isDisabled() && await choose.isDisabled());
  await button('Float the terminal').click();
  await dock.evaluate((el) => { el.style.width = getComputedStyle(el).minWidth; });
  await button('Refresh').waitFor();
  assert.deepEqual(await fits(), []);
  assert.equal(await dock.locator('[data-slot="dev-terminal-state"]').getAttribute('title'), 'No terminal open', 'the cut text is whole in its title');
  await hide(); await sleep(1000);
  assert.equal(await notice('still running').count(), 0, 'nothing runs, so nothing is said');
});

test('/next desktop: with no terminal backend the terminal says so with the reason, and Refresh says the same', { timeout: 120000 }, async (t) => {
  const instance = await daemon(t, undefined, false, async () => ({ args: ['--terminal-platform', 'none'] }));
  const { page, shot } = await open(t, instance);
  await page.locator('[data-slot="sidebar-footer"], [data-sidebar="footer"]').getByRole('button', { name: 'Terminal' }).click();
  const dock = page.locator('[data-slot="dev-terminal"]'), state = page.locator('[data-slot="dev-terminal-state"]');
  const reason = "Terminal isn't available on this computer yet: P9 has no terminal for this system yet.";
  await dock.getByText(reason).waitFor({ timeout: 15000 });
  const seen = async () => [await state.innerText(), (await dock.innerText()).replace(/\u00a0/g, ' ')];
  const first = await seen();
  assert.equal(first[0], "Terminal isn't available on this computer yet.");
  assert.doesNotMatch(first.join(' '), /Not connected|closed/i, 'never Not connected or closed');
  await shot('next-terminal-unavailable');
  await dock.getByRole('button', { name: 'Refresh', exact: true }).click(); await sleep(500);
  assert.deepEqual(await seen(), first, 'Refresh says the same');
  assert.deepEqual(await call(instance, '/terminals', 'POST', {}), { error: 'terminal-unavailable', reason: 'P9 has no terminal for this system yet.' });
  console.log('PASS /next terminal, no backend: ' + JSON.stringify(first));
});

// Settings > Chat Focus > Notices, on a real daemon: main's p9:chat handler is wrapped so a test can hold, refuse or throw
// a read or a save (gates: held saves, released in order; reads: how the next reads answer).
const LABELS = { ready: 'Ready report', approval: 'Approval', question: 'Question', compacting: 'Compacting', ended: 'Turn ended', sprint: 'Sprint paused or resumed' };
async function notices(app, page) {
  await app.evaluate(({ ipcMain }) => { const real = ipcMain._invokeHandlers.get('p9:chat'); ipcMain.removeHandler('p9:chat');
    Object.assign(globalThis, { reads: [], gates: [], readHolds: [], holdSaves: false, refuseSet: null });
    ipcMain.handle('p9:chat', async (event, action, payload) => {
      if (action === 'notices' && !payload?.set) {
        const how = globalThis.reads.shift() || 'real';
        if (how === 'refuse') return { status: 500, body: { error: 'test-refused' } };
        if (how === 'throw') throw new Error('test-thrown');
        const answer = await real(event, action, payload); // a hung read is read now and answered late, so it is old by then
        if (how === 'hang') await new Promise((resolve) => globalThis.readHolds.push(resolve));
        return answer;
      }
      if (action === 'notices' && globalThis.refuseSet && payload?.set?.[globalThis.refuseSet]) {
        if (globalThis.holdSaves) await new Promise((resolve) => globalThis.gates.push(resolve));
        return { status: 500, body: { error: 'test-refused' } };
      }
      const answer = await real(event, action, payload);
      if (action === 'notices' && globalThis.holdSaves) await new Promise((resolve) => globalThis.gates.push(resolve));
      return answer;
    }); });
  const win = page.locator('[data-slot="settings-window"]'), box = win.locator('[data-slot="settings-notices"]');
  const button = (k) => box.getByRole('button', { name: LABELS[k], exact: true });
  return {
    box,
    reads: (list) => app.evaluate((_, l) => { globalThis.reads = l; }, list),
    hold: (on, refuse = null) => app.evaluate((_, [h, r]) => { globalThis.holdSaves = h; globalThis.refuseSet = r; }, [on, refuse]),
    release: () => app.evaluate(async () => { for (let i = 0; i < 200 && !globalThis.gates.length; i++) await new Promise((r) => setTimeout(r, 50)); globalThis.gates.shift()(); }),
    open: async () => {
      await page.getByRole('button', { name: 'Settings', exact: true }).first().click();
      await win.locator('nav').getByRole('button', { name: 'Chat Focus', exact: true }).click();
      await box.waitFor({ timeout: 15000 });
    },
    close: async () => { await page.keyboard.press('Escape'); await win.waitFor({ state: 'detached', timeout: 5000 }); },
    usable: () => page.waitForFunction(() => { const b = document.querySelector('[data-slot="settings-notices"] button[aria-label="Ready report"]'); return b && !b.disabled; }, null, { timeout: 10000 }),
    shown: () => box.evaluate((el, labels) => Object.fromEntries(Object.entries(labels).map(([k, l]) => [k, el.querySelector(`button[aria-label="${l}"]`)?.dataset.value])), LABELS),
    disabled: () => box.locator('button[aria-label]:disabled').count(),
    pick: async (k, v) => {
      await page.getByRole('menu').waitFor({ state: 'detached' });
      await button(k).click(); await page.getByRole('menuitemradio', { name: v === 'note' ? 'Note' : 'Message', exact: true }).click();
    },
  };
}

test('/next desktop: Settings > Notices: one row per worker notice read from P9, each save kept; picks saving one after another, or refused, end as P9 keeps them', { timeout: 150000 }, async (t) => {
  const instance = await daemon(t, undefined, false, async () => ({ args: ['--acp-override', fake] }));
  const { app, page, shot } = await open(t, instance);
  const n = await notices(app, page);
  const ends = async (why) => { // every save answered: the rows show what P9 keeps
    let kept, now; for (let i = 0; i < 50; i++) { kept = await call(instance, '/notices'); now = await n.shown(); if (JSON.stringify(kept) === JSON.stringify(now)) return kept; await sleep(200); }
    assert.deepEqual(now, kept, why);
  };
  await n.open(); await n.usable();
  assert.deepEqual(await n.shown(), { ready: 'note', approval: 'message', question: 'message', compacting: 'note', ended: 'note', sprint: 'note' });
  await n.pick('ended', 'message'); await n.pick('approval', 'note');
  assert.deepEqual(await ends('two saves'), { ready: 'note', approval: 'note', question: 'message', compacting: 'note', ended: 'message', sprint: 'note' });
  await n.close(); await page.reload(); await page.locator('[data-slot="chat-dock"] textarea').first().waitFor({ timeout: 30000 });
  await n.open(); await n.usable();
  assert.deepEqual(await n.shown(), await call(instance, '/notices'), 'read again after a reload');

  // Three rows saving one after another: every pick stays shown while the saves wait.
  await n.hold(true);
  await n.pick('ready', 'message'); await n.pick('question', 'note'); await n.pick('compacting', 'message');
  for (let i = 0; i < 3; i++) {
    const now = await n.shown();
    assert.deepEqual([now.ready, now.question, now.compacting], ['message', 'note', 'message'], 'a pick went back while saves waited (after ' + i + ' answers)');
    await n.release(); await sleep(300);
  }
  const kept = await ends('three rows');
  assert.deepEqual([kept.ready, kept.question, kept.compacting], ['message', 'note', 'message']);
  // Four rows, one refused: the refused one is back to what P9 has, the others kept, and it says Not saved.
  await n.hold(true, 'ended');
  await n.pick('ready', 'note'); await n.pick('question', 'message'); await n.pick('ended', 'note'); await n.pick('sprint', 'message');
  for (let i = 0; i < 4; i++) { await n.release(); await sleep(300); }
  const kept2 = await ends('four rows, one refused');
  assert.deepEqual([kept2.ready, kept2.question, kept2.ended, kept2.sprint], ['note', 'message', 'message', 'message']);
  await n.box.getByRole('alert').filter({ hasText: /^Not saved/ }).waitFor();
  // One row three times: the last pick stays shown until its own answer.
  await n.hold(true);
  await n.pick('ready', 'message'); await n.pick('ready', 'note'); await n.pick('ready', 'message');
  for (let i = 0; i < 3; i++) { assert.equal((await n.shown()).ready, 'message', 'after ' + i + ' answers the last pick is shown'); await n.release(); await sleep(300); }
  assert.equal((await ends('one row three times')).ready, 'message');
  await shot('next-notices');
  console.log('PASS /next notices: 6 rows read, saves kept, reload reads again; 3 held saves, 4 with one refused, one row 3 times all end as P9 keeps them');
});

test('/next desktop: Settings > Notices: a refused, thrown or hung first read says so and offers Try again; a reopen reads again; a late read never undoes a save', { timeout: 150000 }, async (t) => {
  const instance = await daemon(t, undefined, false, async () => ({ args: ['--acp-override', fake] }));
  const { app, page } = await open(t, instance);
  const n = await notices(app, page);
  const tryAgain = n.box.getByRole('button', { name: 'Try again', exact: true });
  const failed = async (why) => {
    await tryAgain.waitFor({ timeout: 15000 });
    const text = await n.box.innerText();
    assert.doesNotMatch(text, /Reading from P9/, why + ': still says Reading from P9');
    assert.match(text, /Could not read from P9\./, why);
    assert.equal(await n.disabled(), 6, why + ': rows usable without a read');
  };
  const good = async (why) => { await n.usable(); assert.doesNotMatch(await n.box.innerText(), /Could not read|Reading from P9/, why); };
  await n.reads(['refuse', 'refuse']); await n.open();
  await failed('refused read'); await tryAgain.click();
  await failed('second refused read'); await tryAgain.click();
  await good('a good read after two refused');
  await n.close();
  await n.reads(['throw']); await n.open();
  await failed('thrown read'); await tryAgain.click(); await good('after a thrown read');
  await n.close();
  await n.reads(['refuse']); await n.open(); await failed('refused before a reopen');
  await n.close(); await n.open(); await good('a reopened Settings kept the old failure');
  await n.close();
  // A hung read: failed after 10 s; Try again reads; a save; then the hung answer lands and changes nothing.
  await n.reads(['hang']); await n.open();
  await failed('hung read'); await tryAgain.click(); await good('after a hung read');
  const before = (await call(instance, '/notices')).ended, after = before === 'note' ? 'message' : 'note';
  await n.pick('ended', after);
  for (let i = 0; i < 50 && (await call(instance, '/notices')).ended !== after; i++) await sleep(200);
  await app.evaluate(() => { globalThis.readHolds.forEach((r) => r()); globalThis.readHolds = []; }); await sleep(500);
  assert.equal(await n.disabled(), 0, 'the late answer broke the rows');
  assert.equal((await n.shown()).ended, after, 'a late first read put back a value from before a save');
  console.log('PASS /next notices reads: refused twice, thrown, refused then reopened, hung then late: each says so, Try again reads, no save undone');
});

// The unused-chats check on a real daemon: checks the window missed and the save's own each get one quiet line in the bell,
// never a toast, and none is said again after a reload. Main's p9:chat handler is wrapped so a live page can be skipped
// (a catch-up then reads the checks), the read can fail once, or answer as an older P9 (a count, no ids).
test('/next desktop: words typed in a chat never sent to are still in its box when it is opened from Archived after the unused-chats check and a reload', { timeout: 120000 }, async (t) => {
  const instance = await daemon(t, undefined, false, async () => ({ args: ['--acp-override', fake] }));
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(path.join(instance.directory, '.local', 'state', 'p9-foundation', 'p9.db'), { timeout: 5000 });
  t.after(() => db.close());
  const empty = (await call(instance, '/chat', 'POST', { provider: 'claude' })).conversation;
  const { page } = await open(t, instance);
  const box = page.locator('[data-slot="chat-dock"] textarea').first(), group = page.locator('[data-slot="sidebar-archived-group"]');
  await box.waitFor(); await box.fill('half a thought');
  await sleep(1000); // kept a moment after typing
  const used = (await call(instance, '/chat', 'POST', { provider: 'claude' })).conversation;
  await call(instance, `/chat/${used}/prompt`, 'POST', { text: 'hello' });
  db.prepare('UPDATE events SET at = at - ? WHERE conversation = ?').run(100 * 3600_000, empty);
  db.prepare('UPDATE conversations SET created = created - ? WHERE id = ?').run(100 * 3600_000, empty);
  assert.equal((await call(instance, '/auto-archive', 'POST', { hours: 48 })).archived, 1);
  db.prepare("UPDATE conversations SET state = 'stopped' WHERE id = ?").run(empty); // as one whose agent was started and stopped
  await page.reload();
  await page.locator('[data-slot="sidebar-thread-card"][data-active="true"]').waitFor();
  assert.notEqual(await box.inputValue(), 'half a thought', 'the archived chat was opened by itself');
  await group.getByRole('button', { name: /^Archived/ }).click();
  await group.locator('[data-slot="sidebar-thread"]').click();
  await page.waitForFunction(() => document.querySelector('[data-slot="chat-dock"] textarea')?.value === 'half a thought', null, { timeout: 10000 });
});

test('/next desktop: words typed in a chat never sent to, then stopped, are still there after a reload', { timeout: 120000 }, async (t) => {
  const instance = await daemon(t, undefined, false, async () => ({ args: ['--acp-override', fake] }));
  const make = async () => (await call(instance, '/chat', 'POST', { provider: 'claude' })).conversation;
  await make(); await make();
  const { page, shot } = await open(t, instance);
  const box = page.locator('[data-slot="chat-dock"] textarea').first(), rows = page.locator('[data-slot="sidebar-thread"]');
  const pick = async (i) => { await rows.nth(i).click(); await rows.nth(i).locator('[data-slot="sidebar-thread-card"][data-active="true"]').waitFor(); };
  // The boxes this browser keeps, as [words, chat], once there are n of them.
  const kept = async (n) => {
    let got; for (const end = Date.now() + 10000; Date.now() < end; await sleep(100)) {
      got = await page.evaluate(() => new Promise((resolve, reject) => {
        const open = indexedDB.open('p9-next-drafts'); open.onerror = () => reject(open.error);
        open.onsuccess = () => { const db = open.result, out = [], req = db.transaction('chats').objectStore('chats').openCursor();
          req.onerror = () => reject(req.error);
          req.onsuccess = () => { const c = req.result; if (!c) { db.close(); return resolve(out); } out.push([c.value.text, c.key]); c.continue(); }; };
      }));
      if (got.length === n) break;
    }
    assert.equal(got.length, n, 'kept boxes: ' + JSON.stringify(got)); return Object.fromEntries(got);
  };
  await rows.nth(1).waitFor();
  await pick(0); await box.fill('half a thought');
  await pick(1); await box.fill('words of a deleted chat');
  const { 'half a thought': typed, 'words of a deleted chat': deleted } = await kept(2);
  const bare = await make(), used = await make();
  await call(instance, `/chat/${used}/prompt`, 'POST', { text: 'hello' });
  for (const id of [typed, bare]) await call(instance, `/chat/${id}/stop`, 'POST');
  await call(instance, `/chat/${deleted}/delete`, 'POST', {});
  await sleep(1000);
  await kept(2); // the page had the deleted chat's box until now: the reload is what drops it
  await page.reload();
  await page.locator('[data-slot="sidebar-thread-card"][data-active="true"]').waitFor();
  await sleep(1500);
  const seen = [];
  for (let i = 0; i < await rows.count(); i += 1) { await pick(i); seen.push(await box.inputValue()); }
  await pick(seen.indexOf('half a thought'));
  assert.deepEqual(seen.sort(), ['', 'half a thought'], 'the used chat and the one with words, not the empty or the deleted one');
  assert.deepEqual(await kept(1), { 'half a thought': typed }, 'the deleted chat\'s box is still kept');
  await shot('stopped-with-words-dark');
  // The left bar's picture is a dark one, so the light shot goes without it, as when it can't be loaded.
  await page.evaluate(() => { document.querySelector('[data-slot="space-art"] img')?.dispatchEvent(new Event('error')); document.documentElement.classList.remove('dark'); });
  await sleep(500);
  await shot('stopped-with-words-light');
});

test('/next desktop: Settings > Chats: Archive unused chats after is read from P9 and saved; each check is one bell line, no toast, none twice; a skipped page, a failed read or an older P9 counts each chat once', { timeout: 180000 }, async (t) => {
  const instance = await daemon(t, undefined, false, async () => ({ args: ['--acp-override', fake] }));
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(path.join(instance.directory, '.local', 'state', 'p9-foundation', 'p9.db'), { timeout: 5000 });
  t.after(() => db.close());
  const old = async (hours) => { // a chat whose last use was hours ago
    const { conversation } = await call(instance, '/chat', 'POST', { provider: 'claude' });
    await call(instance, `/chat/${conversation}/prompt`, 'POST', { text: 'hello' });
    const ended = async () => (await call(instance, '/chat/events?after=0&only=' + conversation)).events.some((e) => e.type === 'turn-end');
    for (let i = 0; i < 300 && !(await ended()); i += 1) await sleep(100);
    assert.ok(await ended(), 'the chat\'s turn did not end');
    db.prepare('UPDATE events SET at = at - ? WHERE conversation = ?').run(hours * 3600_000, conversation);
    db.prepare('UPDATE conversations SET created = created - ? WHERE id = ?').run(hours * 3600_000, conversation);
  };
  await old(100); await old(60);
  assert.equal((await call(instance, '/auto-archive', 'POST', { hours: 72 })).archived, 1);
  await old(100);
  assert.equal((await call(instance, '/auto-archive', 'POST', { hours: 72 })).archived, 1);
  await old(3); // archived chats stop on archive, so Stop idle chats below needs one idle chat that is not archived
  const { app, page, shot } = await open(t, instance);
  const watch = () => page.evaluate(() => { window.__toasts = 0; new MutationObserver((list) => { for (const m of list) for (const n of m.addedNodes) if (n.nodeType === 1 && /Archived \d/.test(n.textContent) && (n.matches('[data-slot="toast"]') || n.querySelector('[data-slot="toast"]'))) window.__toasts += 1; }).observe(document.body, { childList: true, subtree: true }); });
  await watch();
  const bell = page.locator('[data-slot="bell"]'), center = page.locator('[data-slot="notification-center"]');
  const lines = (text) => center.locator('[data-slot="center-notice"]', { hasText: text });
  const look = async (fn) => { await bell.click(); await center.waitFor(); try { return await fn(); } finally { await page.keyboard.press('Escape'); await center.waitFor({ state: 'hidden' }); } };
  const until = async (text, n = 1, timeout = 15000) => { // the bell shows n lines with text
    let got = 0; for (let end = Date.now() + timeout; Date.now() < end; await sleep(500)) if ((got = await look(() => lines(text).count())) === n) return;
    assert.equal(got, n, 'bell lines with ' + text);
  };
  await until('Archived 1 chat unused for 72 hours', 2);

  // Settings: read from P9, saved to it, and the save's own check named under the row.
  const win = page.locator('[data-slot="settings-window"]');
  await page.getByRole('button', { name: 'Settings', exact: true }).first().click();
  await win.locator('nav').getByRole('button', { name: 'Chat Focus', exact: true }).click();
  const pickBtn = (name) => win.getByRole('button', { name, exact: true });
  const settled = (name, want) => page.waitForFunction(([n, v]) => { const b = document.querySelector(`[data-slot="settings-window"] button[aria-label="${n}"]`); return b && !b.disabled && b.dataset.value === v; }, [name, want], { timeout: 10000 });
  const options = async (name) => { await page.getByRole('menu').waitFor({ state: 'detached' }); await pickBtn(name).click(); await page.getByRole('menuitemradio').first().waitFor(); const all = await page.getByRole('menuitemradio').allInnerTexts(); await page.keyboard.press('Escape'); await page.getByRole('menu').waitFor({ state: 'detached' }); return all; };
  const choose = async (name, item) => { await page.getByRole('menu').waitFor({ state: 'detached' }); await pickBtn(name).click(); await page.getByRole('menuitemradio', { name: item, exact: true }).click(); };
  await settled('Archive unused chats after', '72');
  assert.deepEqual(await options('Archive unused chats after'), ['Never', '24 hours', '48 hours', '72 hours', '7 days', '30 days', '90 days']);
  await choose('Archive unused chats after', '48 hours'); await settled('Archive unused chats after', '48');
  await win.getByText('Archived 1 chat unused for 48 hours. They are on the Archived page.', { exact: true }).waitFor();
  assert.equal((await call(instance, '/auto-archive')).hours, 48, 'P9 did not keep the setting');
  await settled('Stop idle chats after', '61');
  assert.deepEqual(await options('Stop idle chats after'), ['Never', '61 minutes', '2 hours', '4 hours', '1 day']);
  await choose('Stop idle chats after', '2 hours'); await settled('Stop idle chats after', '120');
  await win.getByText(/^Stopped [12] idle chats?\. A message starts one again\.$/).waitFor();
  assert.equal((await call(instance, '/idle-stop')).minutes, 120, 'P9 did not keep the stop setting');
  await win.locator('[data-slot="settings-chats"]').scrollIntoViewIfNeeded();
  await shot('next-archive-setting');
  const guesses = win.getByRole('checkbox', { name: 'Suggest my next message in Codex chats' });
  await guesses.click();
  for (let i = 0; i < 50 && !(await call(instance, '/next-message')).codex; i += 1) await sleep(100);
  assert.equal((await call(instance, '/next-message')).codex, true);
  assert.equal((await call(instance, '/next-message')).on, true, 'Claude\'s own switch stays as it was');
  await guesses.scrollIntoViewIfNeeded();
  await shot('next-guess-setting');
  await page.keyboard.press('Escape'); await win.waitFor({ state: 'detached', timeout: 5000 });
  await until('Archived 1 chat unused for 48 hours');
  assert.equal(await look(() => lines('Archived 1 chat unused for').count()), 3, 'one line per check');
  assert.equal(await page.evaluate(() => window.__toasts), 0, 'a check raised a toast');
  await page.reload(); await page.locator('[data-slot="chat-dock"] textarea').first().waitFor({ timeout: 30000 }); await sleep(1500);
  assert.equal(await look(() => lines('Archived').count()), 0, 'a check was said twice');
  await watch();

  // The wrap: a live page with the check's events is replaced by a full page of stand-ins (the window fell behind), so
  // a catch-up reads the checks; the read may fail once first; an older P9 answers its newest check as a count.
  await app.evaluate(({ ipcMain }) => { const h = ipcMain._invokeHandlers.get('p9:chat'); ipcMain.removeHandler('p9:chat');
    Object.assign(global, { __jump: null, __failRead: false, __old: false });
    const stand = Array.from({ length: 500 }, () => ({ type: 'noop', conversation: '00000000-0000-4000-8000-000000000000', data: {} }));
    ipcMain.handle('p9:chat', async (e, action, body) => {
      const read = action === 'autoArchive' && !Object.keys(body || {}).length;
      if (read && global.__failRead) { global.__failRead = false; return { status: 503, body: { error: 'unavailable' } }; }
      const r = await h(e, action, body);
      if (read && global.__old && r?.body?.checks) { const { checks, ...rest } = r.body; const last = checks.at(-1); return { ...r, body: { ...rest, last: { hours: last.hours, at: last.at, count: last.ids.length } } }; }
      if (action !== 'events' || !body?.wait || !global.__jump) return r;
      const arch = r?.body?.events?.filter((ev) => ev.type === 'archived') ?? [];
      if (global.__jump === 'next') { global.__jump = null; return { ...r, body: { ...r.body, events: stand } }; }
      if (!arch.length) return r;
      if (global.__jump === 'one') { global.__jump = 'next'; let one = false; return { ...r, body: { ...r.body, events: r.body.events.filter((ev) => ev.type !== 'archived' || (!one && (one = true))) } }; }
      global.__jump = null; return { ...r, body: { ...r.body, events: stand } };
    }); });
  const jumped = async (n, how) => {
    for (let i = 0; i < n; i += 1) await old(100);
    await sleep(1000); // the chats' own events in first
    await app.evaluate((_, how) => { global.__jump = how; }, how);
    assert.equal((await call(instance, '/auto-archive', 'POST', { hours: 48 })).archived, n);
    for (let i = 0; i < 150 && await app.evaluate(() => global.__jump); i += 1) await sleep(100);
    assert.equal(await app.evaluate(() => global.__jump), null, 'the stand-in page was not taken');
  };
  await jumped(2, 'drop');
  await until('Archived 2 chats unused for 48 hours');
  await app.evaluate(() => { global.__failRead = true; });
  await jumped(1, 'drop');
  await until('Archived 1 chat unused for 48 hours');
  assert.equal(await app.evaluate(() => global.__failRead), false, 'the read did not fail first');
  await app.evaluate(() => { global.__old = true; });
  await jumped(3, 'one'); // one chat's event live, then the older P9's count after the catch-up
  await until('Archived 3 chats unused for 48 hours');
  assert.equal(await look(() => center.locator('[data-slot="center-notice"]', { hasText: /Archived [4-9] chats/ }).count()), 0, 'a chat counted twice');
  assert.equal(await page.evaluate(() => window.__toasts), 0, 'a check raised a toast');

  // A P9 without the setting: Settings says so, and asks once per opening.
  await app.evaluate(({ ipcMain }) => { const h = ipcMain._invokeHandlers.get('p9:chat'); ipcMain.removeHandler('p9:chat'); global.__asked = 0;
    ipcMain.handle('p9:chat', (e, action, body) => { if (action === 'autoArchive') { global.__asked += 1; return { status: 404, body: { error: 'not-found' } }; } return h(e, action, body); }); });
  await sleep(1000);
  const before = await app.evaluate(() => global.__asked);
  await page.getByRole('button', { name: 'Settings', exact: true }).first().click();
  await win.locator('nav').getByRole('button', { name: 'Chat Focus', exact: true }).click();
  await win.getByText('does not have this setting yet', { exact: false }).first().waitFor({ timeout: 10000 });
  await sleep(2000);
  assert.equal(await app.evaluate(() => global.__asked) - before, 1, 'Settings asked a P9 without the setting more than once');
  console.log('PASS /next archive: 2 missed checks + the save = 3 bell lines, no toast, none after reload; skipped page, failed read, older P9 each counted once; a P9 without it asked once');
});

test('an empty chat\'s greeting: the day, the hour and the chat pick it, and it reads well with and without a name', () => {
  const at = (month, day, hour) => new Date(2026, month - 1, day, hour), seeds = Array.from({ length: 200 }, (_, i) => 'chat-' + i);
  const all = (when, name) => new Set(seeds.map((s) => welcomeWords(when, name, s)));
  assert.deepEqual([...all(at(12, 25, 9), 'Sam')], ['Merry Christmas, Sam']);
  assert.deepEqual([...all(at(1, 1, 9), '')], ['Happy New Year']);
  for (const [hour, named, bare] of [[4, 'Up late, Sam?', 'Up late?'], [5, 'Good morning, Sam', 'Good morning'], [12, 'Good afternoon, Sam', 'Good afternoon'], [17, 'Good evening, Sam', 'Good evening'], [22, 'Up late, Sam?', 'Up late?']]) {
    assert.ok(all(at(6, 3, hour), 'Sam').has(named), named); assert.ok(all(at(6, 3, hour), '').has(bare), bare);
  }
  assert.ok(all(at(6, 3, 9), 'Sam').has('Back at it, Sam?'));
  for (const s of all(at(6, 3, 9), '')) assert.match(s, /^[A-Z][A-Za-z ]+\??$/, 'no gap or stray comma without a name');
  assert.ok(all(at(6, 3, 9), '$&').has('Back at it, $&?'), 'a name is put in as typed');
  assert.equal(welcomeWords(at(6, 3, 9), 'Sam', 'chat-1'), welcomeWords(at(6, 3, 9), 'Sam', 'chat-1'));
});

test('/next desktop: an empty chat greets by name over a message box in the middle, which slides down on the first message with its draft, file and focus', { timeout: 120000 }, async (t) => {
  const instance = await daemon(t, undefined, false, async () => ({ args: ['--acp-override', fake] }));
  const { app, page, shot } = await open(t, instance, { zoom: 1, closeOnSend: false, focus: { chat: true, dev: true, mission: true }, name: 'Sam' });
  const dock = page.locator('[data-slot="chat-dock"]').first(), box = dock.locator('textarea').first(), hello = page.locator('[data-slot="chat-welcome"] h2');
  // Where the box comes to rest: a rect read during the slide is still on its way.
  const under = () => dock.evaluate(async (d) => { await Promise.allSettled(d.getAnimations().map((a) => a.finished)); return Math.round(d.parentElement.getBoundingClientRect().bottom - d.getBoundingClientRect().bottom); });
  const slides = () => page.evaluate(() => window.__slides);
  const newest = async () => (await call(instance, '/chat')).conversations.map((c) => c.id);
  const fresh = async () => {
    const had = await newest();
    await page.getByRole('button', { name: 'New chat', exact: true }).first().click();
    let id; for (let i = 0; !id && i < 75; i++) { id = (await newest()).find((x) => !had.includes(x)); if (!id) await sleep(200); }
    await page.locator(`[data-slot="thread-scroll"][data-thread-chat="${id}"]`).waitFor({ timeout: 15000 }); await hello.waitFor({ timeout: 15000 });
    return id;
  };
  // Every slide the box makes: how far up it starts.
  await page.evaluate(() => { window.__slides = []; const was = Element.prototype.animate; Element.prototype.animate = function (frames, o) { if (this.dataset?.slot === 'chat-dock') window.__slides.push(frames[0].transform); return was.call(this, frames, o); }; });

  // The first chat, made with none open on a plain weekday morning: its words are picked for it, then and there.
  await page.evaluate(() => { const Real = window.__Date = Date; window.Date = class extends Real { constructor(...a) { a.length ? super(...a) : super(2026, 5, 3, 9); } }; });
  const first = await fresh();
  const words = await hello.innerText();
  await page.evaluate(() => { window.Date = window.__Date; });
  assert.equal(words, welcomeWords(new Date(2026, 5, 3, 9), 'Sam', first), 'the first chat has words of its own');
  assert.match(words, /, Sam\??$/, 'Settings\' name is in the greeting');
  const gap = await under(), room = await page.evaluate(() => document.querySelector('[data-slot="chat-dock"]').parentElement.clientHeight);
  assert.ok(gap > room / 4 && gap < room / 2, `the box waits near the middle (${gap} of ${room}px under it)`);
  const [h, d] = [await hello.boundingBox(), await dock.boundingBox()];
  assert.ok(h.y + h.height <= d.y && d.y - h.y < 200, 'the greeting sits just over the box: ' + JSON.stringify({ h, d, style: await page.locator('[data-slot="thread-column"]').getAttribute('style') }));
  const b = await dock.locator('[data-slot="composer"]').first().boundingBox();
  assert.ok(Math.abs(h.x + h.width / 2 - b.x - b.width / 2) < 2, 'on its centre line');
  await shot('welcome-desktop-dark-empty');
  await page.evaluate(() => document.documentElement.classList.remove('dark')); await shot('welcome-desktop-light-empty');
  await page.evaluate(() => document.documentElement.classList.add('dark'));

  // The chats read again: the box and the greeting stay where they are, every frame.
  await page.evaluate(() => { const el = document.querySelector('[data-slot="chat-dock"]'); window.__tops = new Set(); const look = () => { if (!window.__tops) return; window.__tops.add(Math.round(el.getBoundingClientRect().top) + ':' + document.querySelectorAll('[data-slot="chat-welcome"] h2').length); requestAnimationFrame(look); }; look(); });
  await page.getByRole('button', { name: 'Reload chats', exact: true }).click();
  await sleep(1500);
  const tops = await page.evaluate(() => { const t = [...window.__tops]; window.__tops = null; return t; });
  assert.equal(tops.length, 1, 'a reload moved the box or took the greeting: ' + tops); assert.deepEqual(await slides(), []);

  // A short window: the room under the box goes before the greeting does.
  await page.setViewportSize({ width: 1280, height: 480 }); await sleep(300);
  const cut = await hello.evaluate((el) => el.getBoundingClientRect().top - el.closest('[data-slot="thread-scroll"]').getBoundingClientRect().top);
  assert.ok(cut >= 0, `the greeting is cut off by ${-cut}px`);
  await page.setViewportSize({ width: 1280, height: 900 }); await sleep(300);

  // A first message P9 refuses: the box slides back up with its words.
  await app.evaluate(({ ipcMain }) => { const h = global.__chat = ipcMain._invokeHandlers.get('p9:chat'); ipcMain.removeHandler('p9:chat');
    ipcMain.handle('p9:chat', async (e, action, body) => { if (action !== 'prompt') return h(e, action, body); await new Promise((r) => setTimeout(r, 600)); return { status: 409, body: { error: 'provider-refused' } }; }); });
  await box.fill('not today'); await box.press('Enter');
  for (let i = 0; (await slides()).length < 2 && i < 50; i++) await sleep(100);
  assert.deepEqual((await slides()).map((s) => /\(-/.test(s) ? 'down' : 'up'), ['down', 'up']);
  await hello.waitFor(); await sleep(400);
  assert.ok(await under() > room / 4); assert.equal(await box.inputValue(), 'not today');
  await app.evaluate(({ ipcMain }) => { ipcMain.removeHandler('p9:chat'); ipcMain.handle('p9:chat', global.__chat); });
  await page.evaluate(() => { window.__slides = []; });

  // The chat gets its first message from elsewhere while a draft, a file and the caret are in the box.
  await box.fill('half a thought');
  await box.evaluate((el) => {
    window.__box = el;
    const data = new DataTransfer(); data.items.add(new File(['words'], 'notes.txt', { type: 'text/plain' }));
    el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
  });
  await dock.locator('[data-slot="attach-chip"]').waitFor({ timeout: 10000 });
  await box.focus(); await box.evaluate((el) => el.setSelectionRange(4, 4));
  assert.equal(await hello.innerText(), words, 'typing does not change the greeting');
  // While there is room over it, a taller draft grows the box upward: what is under the pointer on its foot stays there.
  const foot = await under();
  await box.fill('one\ntwo\nthree'); await sleep(200);
  assert.equal(await under(), foot, 'a taller draft moved the foot of the box');
  await box.fill('half a thought'); await box.evaluate((el) => el.setSelectionRange(4, 4)); await sleep(200);
  await call(instance, `/chat/${first}/prompt`, 'POST', { text: 'from the desk' });
  await page.locator('[data-slot="thread-messages"]', { hasText: 'echo:from the desk' }).waitFor({ timeout: 20000 });
  assert.equal(await hello.count(), 0);
  assert.ok(Math.abs(await under()) < 2, 'the box is at the bottom');
  assert.deepEqual(await page.evaluate(() => { const el = document.querySelector('[data-slot="chat-dock"] textarea'); return [el === window.__box, document.activeElement === el, el.value, el.selectionStart]; }), [true, true, 'half a thought', 4], 'the same box, with its focus, draft and caret');
  assert.equal(await dock.locator('[data-slot="attach-chip"]').count(), 1, 'its file came along');
  const [slide, ...more] = await slides();
  assert.match(slide, /^translateY\(-\d/, 'it slid down from the middle'); assert.deepEqual(more, [], 'once');

  // Another chat opened is no slide, either way.
  await fresh();
  assert.ok(await under() > room / 4);
  await page.locator('[data-slot="sidebar-thread-card"]').last().click(); // the older chat, under the new one
  await page.locator('[data-slot="thread-messages"]', { hasText: 'echo:from the desk' }).waitFor({ timeout: 15000 });
  assert.ok(Math.abs(await under()) < 2); assert.equal((await slides()).length, 1, 'a switch between chats slid the box');

  // Reduced motion: it is just there. The picture is the moment after the first message.
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await fresh();
  await box.fill('hello there'); await box.press('Enter');
  await page.locator('[data-slot="thread-messages"]', { hasText: 'echo:hello there' }).waitFor({ timeout: 20000 });
  assert.ok(Math.abs(await under()) < 2); assert.equal((await slides()).length, 1, 'reduced motion still slid');
  await shot('welcome-desktop-dark-sent');
  await page.evaluate(() => document.documentElement.classList.remove('dark')); await shot('welcome-desktop-light-sent');

  // An empty chat in the split view's right pane has its own box in the middle.
  await fresh();
  await page.locator('[data-slot="sidebar-thread-card"]').last().click();
  await page.locator('[data-slot="thread-messages"]', { hasText: 'echo:from the desk' }).waitFor({ timeout: 15000 });
  await page.locator('[data-slot="sidebar-thread-card"]').first().click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Split view' }).click();
  const right = page.locator('[data-slot="split-pane"]');
  await right.locator('[data-slot="chat-welcome"] h2').waitFor({ timeout: 15000 });
  const [low, high] = [await under(), await right.locator('[data-slot="chat-dock"]').evaluate((d) => d.parentElement.getBoundingClientRect().bottom - d.getBoundingClientRect().bottom)];
  assert.ok(Math.abs(low) < 2 && high > room / 4, `left ${low}px, right ${high}px under the box`);
});
