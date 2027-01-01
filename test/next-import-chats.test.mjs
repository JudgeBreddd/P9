// The question about the chats from before P9, Settings' part of it, and where such chats show, in a desktop window and on a
// signed-in phone, each on a real daemon with made-up chats.
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { chatRoutes } from '../apps/desktop/chat-routes.mjs';
import { createFakeStore } from '../apps/web/src/next/fake-store.mjs';
import { createLiveStore } from '../apps/web/src/next/live-store.mjs';
import { bringIn, broughtText, foundText, leftText, outsideText, usedText } from '../apps/web/src/next/import-words.mjs';
import { passkeyDevice, enrollDevice } from './helpers.mjs';
import { startPeer } from './link-peers.mjs';
import { bridge, openDist, until as state, waitFor } from './next-live-shared.mjs';
import { oldHome } from './old-chats-helpers.mjs';

const until = async (what, fn) => { for (const end = Date.now() + 30000; !await fn();) { assert.ok(Date.now() < end, what); await new Promise((r) => setTimeout(r, 150)); } };
const shot = async (page, name) => {
  // The test's own folder is not a path for a picture.
  await page.evaluate(() => { for (const el of document.querySelectorAll('[data-slot="import-outside"] li span:first-child')) el.textContent = 'garden'; });
  await page.evaluate(() => { const dialog = document.querySelector('[data-slot="remote-folders"]'); if (!dialog) return;
    const tidy = (el) => { for (const node of el.childNodes) node.nodeType === 3 ? node.data = node.data.replace(/(?:\/[^\s?/]+)+\/(?=garden)/g, '/srv/').replace(/ on \S+\?$/, ' on this computer?') : tidy(node); }; tidy(dialog); });
  for (const mode of ['light', 'dark']) {
    await page.evaluate((dark) => document.documentElement.classList.toggle('dark', dark), mode === 'dark'); await page.waitForTimeout(400);
    if (!process.env.GITHUB_ACTIONS) console.log(`P9_SHOT ${name}-${mode} ` + (await page.screenshot({ type: 'png' })).toString('base64'));
  }
};
async function machine(t, name) {
  const peer = await startPeer(t, name, null, { agents: true }), root = fs.realpathSync.native(peer.workspace), old = oldHome(path.dirname(root));
  const shop = old.folder(path.join(root, 'corner-shop'), '.git/'), away = old.folder(path.join(old.home, 'garden'), '.git/');
  for (const [n, title] of ['Fix the zebra cart', 'Add a wish list', 'Speed up checkout'].entries()) old.claude(shop, [title, { agent: 'Done.' }, 'And the tests', { agent: 'They pass.' }], { days: n + 2 });
  for (const n of [1, 2, 3]) old.codex(away, ['Plan bed ' + n, { agent: 'Tulips.' }, 'Thanks'], { days: n + 2 });
  old.claude(shop, ['Only one message']);
  return { peer, old, shop, away, state: async () => (await peer.desk('/import-chats')).body, list: async () => (await peer.desk('/chat')).body.conversations };
}
// Short waits: a wrong selector fails in seconds.
async function desktop(browser, server, peer, setup = { writable: true, claude: true, tmux: true }, app = 0) { // app: the desktop app, whose /setup answers after so many tries
  const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 } })).newPage(), errors = [], calls = [], routes = chatRoutes(['claude', 'codex']);
  page.setDefaultTimeout(10000); page.on('pageerror', (e) => errors.push(e.message));
  await page.exposeFunction('__chat', async (action, payload) => {
    calls.push(action);
    if (action === 'setup') return app > 0 && app-- > 1 ? { status: 503, body: { error: 'daemon-unavailable' } } : { status: 200, body: setup };
    const { op = randomUUID(), ...rest } = payload, route = routes[action]?.(rest);
    if (!route) return { status: 400, body: { error: 'request-refused' } };
    return peer.desk(route[1], route[0], route[2], { 'x-p9-op': op }).then((r) => ({ status: r.status, body: r.body ?? {} }), () => ({ status: 503, body: { error: 'daemon-unavailable' } }));
  });
  await page.addInitScript(() => { const kept = { zoom: 1, closeOnSend: false, focus: { chat: true, dev: true, bento: true }, pet: {}, name: '' };
    window.p9 = { version: '0.2.0', firstRun: true, getSettings: async () => kept, setSettings: async (s) => s, mission: async () => ({ status: 200, body: { queue: [] } }), chat: (action, payload) => window.__chat(action, payload ?? {}) }; });
  if (app) await page.addInitScript(() => { window.p9.workspaceChange = async () => ({ changed: false }); });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  return { page, errors, calls };
}
const question = (page) => page.locator('[data-slot="import-ask"]'), part = (page) => page.locator('[data-slot="settings-import"]');

describe('bringing in earlier chats', { concurrency: 3 }, () => {
test('the words', () => {
  assert.equal(foundText({ chats: 84, from: ['Claude Code', 'Codex'] }), "P9 found 84 chats from Claude Code and Codex. It copies them in, and looks in their folders to sort them into projects. Claude Code or Codex, whichever you use next, reads them to learn from them, even if that sends them to another company. That uses your plan or API key. Your originals aren't changed.");
  assert.equal(foundText({ chats: 1, from: ['Codex'] }), "P9 found 1 chat from Codex. It copies it in, and looks in its folder to find its project. Claude Code or Codex, whichever you use next, reads it to learn from it, even if that sends it to another company. That uses your plan or API key. Your originals aren't changed.");
  assert.equal(broughtText({ chats: 84, failed: 0, projects: 9 }), "84 chats brought in. Find them in search or on their project's page.");
  assert.equal(broughtText({ chats: 1, failed: 2, projects: 0 }), '1 chat brought in. Find it in search. 2 chats could not be copied; try again in Settings > General.');
  assert.equal(broughtText({ chats: 0, failed: 0, projects: 0 }), 'Nothing new.');
  assert.equal(broughtText({ chats: 0, failed: 3 }), '3 chats could not be copied; try again in Settings > General.');
  assert.equal(outsideText([{ chats: 40 }, { chats: 1 }, { chats: 1 }]), "42 chats are from 3 folders P9 can't open yet.");
  assert.equal(usedText(1, 'garden'), '1 chat moved to the project garden.'); assert.equal(usedText(0), 'No chats were waiting for that folder.');
  assert.equal(leftText({ automated: 1187, here: 4, short: 1 }), 'Left out: 1,187 automated runs, 1 chat with one message.'); assert.equal(leftText({ here: 4 }), '');
});

test('a yes asks for the import again only when a look was in its way, so chats taken out meanwhile stay out', async () => {
  const run = async (statuses, ends) => { let asked = 0, read = 0; const said = await bringIn(async () => ({ status: statuses[asked++] }), async () => ends[read++]); return [asked, said?.[0] ?? null]; };
  const find = { ended: { do: 'find' } }, remove = { ended: { do: 'remove' } }, bring = { ended: { do: 'bring', chats: 2 } };
  assert.deepEqual(await run([409, 202], [find, bring]), [2, '2 chats brought in. Find them in search.'], 'after a look');
  assert.deepEqual(await run([202], [remove]), [1, null], 'taken out in another window before this one read the end');
  assert.deepEqual(await run([409], [bring]), [1, '2 chats brought in. Find them in search.'], 'another window brought them in');
  assert.match((await run([409], [remove]))[1], /were not brought in/); assert.match((await run([503], [find]))[1], /were not brought in/);
  assert.match((await run([202], [null]))[1], /stopped answering/);
  assert.equal((await run([202], [{ ...bring, outside: [{ folder: '/a', chats: 3 }] }]))[1], "2 chats brought in. Find them in search. 3 chats are from 1 folder P9 can't open yet. Settings > General has the button to use it.");
});

test('earlier chats in the window: light rows, listed once opened in any window, and the daemon is told again when it did not hear', { timeout: 30000 }, async (t) => {
  const old = Array.from({ length: 300 }, (_, n) => ({ id: 'old' + n, title: 'Old ' + n, provider: 'claude', project: 'p1', state: 'idle', created: 1000 + n, said: 1000 + n, used: 1000 + n, sent: true, imported: true }));
  let told = 0;
  const b = bridge({ list: [{ id: 'now', title: 'Now', provider: 'claude', state: 'idle', created: 5000, said: 5000, used: 5000, sent: true }, ...old], history: [],
    act: (action, body) => action === 'importChats' && body.opened ? ++told < 2 ? { status: 503, body: {} } : { status: 200, body: { ok: true } } : null });
  const store = createLiveStore(createFakeStore(), b.bridge, 5000).start(); t.after(() => { store.stop(); b.push(); });
  const first = await state(store, (s) => s.past?.length === 300);
  assert.deepEqual([first.chats.map((c) => c.id), first.past[0].id], [['now'], 'old299']);
  assert.deepEqual(Object.keys(first.past[0]).sort(), ['agent', 'agentId', 'archived', 'id', 'pinned', 'projectId', 'projectName', 'saidAt', 'state', 'title', 'updated', 'usedAt']);
  const from = performance.now(); for (let n = 0; n < 50; n++) store.getState(); console.log('P9_NOTE getState with 300 earlier chats, ms each: ' + ((performance.now() - from) / 50).toFixed(2));
  b.push({ cursor: 9, conversation: 'old1', type: 'opened', at: 9000, data: {} }); // opened in another window
  const next = await state(store, (s) => s.past.length === 299);
  assert.deepEqual(next.chats.map((c) => [c.id, c.saidAt]), [['now', 5000], ['old1', 1001]], 'listed at its own date');
  store.selectChat('old2');
  await waitFor(() => told === 2, 'told again');
  assert.ok(store.getState().chats.some((c) => c.id === 'old2'));
});

test('a yes brings them in: on the project page and in search, in the sidebar once opened; Settings shows the rest and takes them out', { timeout: 180000 }, async (t) => {
  const [{ server, browser }, m] = await Promise.all([openDist(t), machine(t, 'home')]), { page, errors } = await desktop(browser, server, m.peer);
  await question(page).waitFor({ timeout: 30000 });
  assert.equal(await question(page).locator('p').innerText(), "P9 found 6 chats from Claude Code and Codex. It copies them in, and looks in their folders to sort them into projects. Claude Code or Codex, whichever you use next, reads them to learn from them, even if that sends them to another company. That uses your plan or API key. Your originals aren't changed.");
  assert.equal(await question(page).evaluate((box) => box === document.activeElement), true, 'a key typed as it comes up presses nothing');
  await shot(page, 'import-ask');
  await question(page).getByRole('button', { name: 'Bring them in' }).click();
  await question(page).waitFor({ state: 'detached' });
  await page.getByText("6 chats brought in. Find them in search or on their project's page. 3 chats are from 1 folder P9 can't open yet. Settings > General has the button to use it.").first().waitFor({ timeout: 30000 });
  await until('all in', async () => { const s = await m.state(); return !s.running && s.imported === 6; });

  const side = page.locator('[data-slot="sidebar-thread"]').filter({ hasText: 'Fix the zebra cart' });
  const box = page.getByPlaceholder('Search chats and projects...');
  await until('search knows them', async () => { await box.fill(''); await box.fill('zebra'); await page.waitForTimeout(700); return await page.getByRole('option').filter({ hasText: 'Fix the zebra cart' }).count() > 0; });
  assert.equal(await side.count(), 0, 'not in the sidebar yet');
  await shot(page, 'import-search');
  await page.keyboard.press('Escape'); await box.fill(''); await box.blur();
  const commands = page.locator('[data-slot="next-commands"]'); await page.keyboard.press('Control+k'); await commands.waitFor();
  assert.equal(await commands.getByText('Fix the zebra cart').count(), 0, 'nothing typed: only listed chats');
  await page.keyboard.type('zebra'); await commands.getByText('Fix the zebra cart').waitFor(); await page.keyboard.press('Escape'); await commands.waitFor({ state: 'detached' });

  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await part(page).getByText('Left out: 1 chat with one message.').waitFor({ timeout: 15000 });
  await part(page).getByText('It looks in their folders to sort them into projects.').waitFor();
  await part(page).getByText("3 chats are from 1 folder P9 can't open yet.").waitFor();
  await part(page).getByRole('button', { name: 'Check for new ones' }).click();
  await part(page).getByText('Nothing new.', { exact: true }).waitFor({ timeout: 15000 });
  await part(page).getByRole('button', { name: 'Show folders' }).click();
  assert.match(await part(page).locator('li').innerText(), /garden\s+3 chats/);
  await part(page).scrollIntoViewIfNeeded(); await shot(page, 'import-settings');
  await page.keyboard.press('Escape');

  await box.fill('zebra'); await page.getByRole('option').filter({ hasText: 'Fix the zebra cart' }).first().click();
  await page.getByText('They pass.').first().waitFor({ timeout: 15000 });
  await until('told to the daemon', async () => (await m.list()).filter((c) => !c.imported).length === 1);
  assert.equal(await side.count(), 1, 'in the sidebar from now on');
  await shot(page, 'import-opened');
  await page.locator('[data-slot="breadcrumb-column"]').getByRole('button', { name: 'corner-shop' }).click();
  await until('all three on the project page', async () => await page.locator('[data-slot="project-chat"]').count() === 3);
  assert.equal(await page.locator('[data-slot="sidebar-thread"]').count(), 1, 'the other two are only there');
  assert.deepEqual((await page.locator('[data-slot="project-chat"] > span:first-child').allInnerTexts()), ['Fix the zebra cart', 'Add a wish list', 'Speed up checkout'], 'newest first');
  await page.waitForTimeout(500); await page.locator('[data-slot="project-chat"]').last().scrollIntoViewIfNeeded(); await shot(page, 'import-project');

  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await part(page).getByRole('button', { name: 'Remove…' }).click();
  await part(page).getByText("Removes 6 imported chats, the projects made for them and what P9 learned from them. Chats and projects you have used since then stay. Your originals aren't touched.").waitFor();
  assert.equal((await m.state()).imported, 6, 'one press removes nothing');
  await shot(page, 'import-remove');
  await part(page).getByRole('button', { name: 'Remove', exact: true }).click();
  await part(page).getByText('6 chats removed.').waitFor({ timeout: 15000 });
  assert.equal(await part(page).getByRole('button', { name: 'Remove…' }).count(), 0); assert.deepEqual(await m.list(), []);
  assert.deepEqual(errors, []);
});

test('Not now, on a phone too, is asked once; nothing to bring in and the open setup wizard ask nothing', { timeout: 180000 }, async (t) => {
  const [{ server, browser }, m, bare] = await Promise.all([openDist(t), machine(t, 'home'), startPeer(t, 'bare', null)]);
  const phone = await passkeyDevice(browser, m.peer, 'pocket', { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true }), session = await enrollDevice(m.peer, phone);
  await phone.context.addCookies([{ name: 'p9s', value: session.token, url: m.peer.origin, httpOnly: true, secure: true, sameSite: 'Strict' }]);
  await phone.context.addInitScript(() => { Object.defineProperty(navigator, 'onLine', { get: () => true, configurable: true }); });
  await phone.page.goto(m.peer.origin + '/next/'); await phone.page.evaluate((csrf) => sessionStorage.setItem('p9-csrf', csrf), session.csrf); await phone.page.reload();
  await question(phone.page).waitFor({ timeout: 30000 }); await shot(phone.page, 'import-ask-phone');

  // A computer still being set up: the wizard first, then the question.
  const fresh = await desktop(browser, server, m.peer, { writable: true, claude: false, tmux: true });
  await fresh.page.getByRole('dialog').first().waitFor({ timeout: 30000 }); await fresh.page.waitForTimeout(1500);
  assert.equal(await question(fresh.page).count(), 0, 'not over the wizard');
  await fresh.page.locator('[data-slot="setup-wizard"]').getByRole('button', { name: 'Skip' }).click();
  await question(fresh.page).waitFor({ timeout: 10000 });
  // Nothing left to set up, and P9 answers late: no question before the folder screen or over it, one after Start.
  const ready = await desktop(browser, server, m.peer, { workspace: '/work/P9', writable: true, claude: true, tmux: true, settingsPresent: false, found: {} }, 3), folder = ready.page.locator('[data-slot="setup-wizard"]');
  await folder.getByText('Your workspace').waitFor({ timeout: 30000 }); await ready.page.waitForTimeout(1500);
  assert.equal(await question(ready.page).count(), 0, 'not over the folder screen');
  assert.equal(ready.calls.includes('importChats'), false, 'no look yet: that screen can change the folder, and with it what is found');
  await folder.getByRole('button', { name: 'Start', exact: true }).click(); await question(ready.page).waitFor({ timeout: 10000 });

  await question(phone.page).getByRole('button', { name: 'Not now' }).click();
  await until('kept', async () => (await m.state()).asked); assert.equal((await m.state()).imported, 0);
  const again = await desktop(browser, server, m.peer), none = await desktop(browser, server, bare);
  await until('it looked', async () => (await bare.desk('/import-chats')).body.asked);
  await again.page.getByRole('button', { name: 'Settings', exact: true }).waitFor(); await again.page.waitForTimeout(1500);
  assert.equal(await question(again.page).count() + await question(none.page).count(), 0);
  // P9 answers nothing at all: Settings says so instead of leaving the part out.
  await none.page.evaluate(() => { const chat = window.p9.chat; window.p9.chat = (action, payload) => action === 'importChats' ? Promise.resolve({ status: 503, body: {} }) : chat(action, payload); });
  await none.page.getByRole('button', { name: 'Settings', exact: true }).click();
  await none.page.getByText('Earlier chats: P9 did not answer; try again in a moment.').waitFor({ timeout: 20000 });
  await phone.page.getByRole('button', { name: 'Open threads sidebar', exact: true }).click();
  await phone.page.getByRole('button', { name: 'Settings', exact: true }).click();
  await part(phone.page).getByRole('button', { name: 'Bring them in' }).click();
  await part(phone.page).getByText('6 chats brought in.').waitFor({ timeout: 30000 });
  assert.equal(await phone.page.locator('[data-slot="remote-folders"]').count(), 0);
  await part(phone.page).getByRole('button', { name: 'Show folders' }).click();
  await part(phone.page).scrollIntoViewIfNeeded(); await shot(phone.page, 'import-settings-phone');
  await part(phone.page).getByRole('button', { name: 'Use this folder' }).click(); await dialog(phone.page).getByRole('button', { name: 'Use this folder' }).waitFor(); await shot(phone.page, 'use-folder-ask-phone');
  await dialog(phone.page).getByRole('button', { name: 'Use this folder' }).click();
  await part(phone.page).getByText("3 chats moved to the project garden.").waitFor({ timeout: 15000 });
});

test('Settings checks for newer chats and reuses an approved outside project', { timeout: 180000 }, async (t) => {
  const [{ server, browser }, m] = await Promise.all([openDist(t), machine(t, 'home')]);
  const made = await m.peer.desk('/projects', 'POST', { name: 'Garden', work: { kind: 'linked', folder: m.away } });
  assert.equal(made.status, 201);
  const { page, errors } = await desktop(browser, server, m.peer);
  await question(page).getByRole('button', { name: 'Not now' }).click({ timeout: 30000 });
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await part(page).getByRole('button', { name: 'Bring them in' }).click();
  await part(page).getByText('6 chats brought in.').waitFor({ timeout: 30000 });
  m.old.codex(m.away, ['Plan the pond', { agent: 'Lilies.' }, 'Thanks']);
  await part(page).getByRole('button', { name: 'Check for new ones' }).click();
  await part(page).getByText('1 chat brought in.').waitFor({ timeout: 30000 });
  const garden = (await m.list()).filter((chat) => chat.folder === m.away);
  assert.equal(garden.length, 4);
  assert.ok(garden.every((chat) => chat.project === made.body.project.id));
  assert.equal(await page.locator('[data-slot="remote-folders"]').count(), 0);
  assert.deepEqual(errors, []);
});

const dialog = (page) => page.locator('[data-slot="remote-folders"]');
test('Use this folder makes the project and moves the waiting chats in; its page takes the yes back and gives it again, a chat of it too', { timeout: 180000 }, async (t) => {
  const [{ server, browser }, m] = await Promise.all([openDist(t), machine(t, 'home')]), { page, errors, calls } = await desktop(browser, server, m.peer);
  await question(page).getByRole('button', { name: 'Bring them in' }).click({ timeout: 30000 });
  await until('all in', async () => { const s = await m.state(); return !s.running && s.imported === 6; });
  const garden = async () => (await m.peer.desk('/projects')).body.projects.find((p) => p.name === 'garden');
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  // The folders' real names are being looked up: a name may still change, so nothing can be pressed until the answer, or its failure.
  await page.evaluate(() => { const chat = window.p9.chat; window.p9.chat = (action, payload) => action === 'importChats' && payload?.do === 'folders' ? new Promise((answer) => { window.answer = () => { window.p9.chat = chat; answer({ status: 503, body: {} }); }; }) : chat(action, payload); });
  await part(page).getByRole('button', { name: 'Show folders' }).click();
  const press = part(page).getByRole('button', { name: 'Use this folder' });
  await press.waitFor(); assert.equal(await press.isEnabled(), false, 'not before the answer');
  await page.evaluate(() => window.answer()); await until('can be pressed', () => press.isEnabled());
  await press.scrollIntoViewIfNeeded(); await shot(page, 'use-folder-settings');
  await press.click();
  await dialog(page).getByText('Puts the 3 waiting chats in a project for this folder. Every chat in that project can work in it until you take it back on the project\'s page.').waitFor();
  assert.match(await dialog(page).innerText(), new RegExp(m.away.replace(/[\\/.]/g, '\\$&')), 'the folder by its whole path');
  assert.equal(await dialog(page).getByRole('button', { name: 'Cancel' }).evaluate((b) => b === document.activeElement), true, 'Enter as it comes up says no');
  await shot(page, 'use-folder-ask');
  await dialog(page).getByRole('button', { name: 'Cancel' }).click(); await dialog(page).waitFor({ state: 'detached' });
  assert.equal(await garden(), undefined); assert.equal((await m.state()).outside.length, 1, 'Cancel saves nothing'); assert.equal(calls.includes('allowProjectFolder'), false);
  await press.click(); await dialog(page).getByRole('button', { name: 'Use this folder' }).click();
  await part(page).getByText("3 chats moved to the project garden.").waitFor({ timeout: 15000 });
  assert.equal(await part(page).locator('[data-slot="import-outside"]').count(), 0, 'nothing waits');
  const made = await garden(); assert.deepEqual([made.outside, made.chats, (await m.state()).imported], ['allowed', 3, 6]);
  
  assert.equal(await page.locator('[data-slot="toast"]:not([data-ending-style])').filter({ hasText: "P9 can't open yet" }).count(), 0, 'the notice that they wait is gone');
  await shot(page, 'use-folder-done'); await page.keyboard.press('Escape');
  await page.locator('[data-slot="bell"]').click(); await page.locator('[data-slot="notification-center"]').waitFor();
  assert.equal(await page.locator('[data-slot="center-notice"]').filter({ hasText: "P9 can't open yet" }).count(), 0, 'nor kept'); await page.keyboard.press('Escape');

  const box = page.getByPlaceholder('Search chats and projects...'), chat = page.getByRole('option').filter({ hasText: 'Plan bed 1' }).first();
  await until('search knows it', async () => { await box.fill(''); await box.fill('Plan bed'); await page.waitForTimeout(700); return await chat.count() > 0; });
  await chat.click();
  const crumb = page.locator('[data-slot="breadcrumb-column"]').getByRole('button', { name: 'garden' }), line = page.locator('[data-slot="project-folder-yes"]'), card = page.locator('[data-slot="project-folder"]');
  await crumb.click();
  await line.getByText('Outside the workspace. Every chat in this project can work in it until you take it back.').waitFor(); await shot(page, 'folder-allowed');
  await line.getByRole('button', { name: 'Take it back…' }).click(); await shot(page, 'folder-take-back');
  assert.equal((await garden()).outside, 'allowed', 'one press takes nothing back');
  await line.getByRole('button', { name: 'Cancel' }).click(); await line.getByRole('button', { name: 'Take it back…' }).click();
  await line.getByRole('button', { name: 'Take it back', exact: true }).click();
  await card.getByText('Folder not allowed').waitFor(); assert.equal((await garden()).outside, 'taken'); await shot(page, 'folder-taken');
  await page.locator('[data-slot="project-page"]').getByRole('button', { name: 'New chat' }).click();
  await page.getByText("This project's folder is not allowed: it was taken back. Allow it again on the project's page to start a chat.").first().waitFor(); await shot(page, 'folder-new-chat');
  assert.equal((await garden()).chats, 3, 'no chat was made'); await crumb.click(); await card.getByText('Folder not allowed').waitFor();
  await card.getByRole('button', { name: 'Allow again' }).click(); await dialog(page).getByRole('button', { name: 'Cancel' }).click(); await dialog(page).waitFor({ state: 'detached' });
  assert.equal((await garden()).outside, 'taken', 'Cancel gives nothing');
  await card.getByRole('button', { name: 'Allow again' }).click(); await shot(page, 'folder-allow-again'); await dialog(page).getByRole('button', { name: 'Use this folder' }).click();
  await line.getByRole('button', { name: 'Take it back…' }).waitFor(); assert.equal((await garden()).outside, 'allowed');

  // Taken back elsewhere, one of its chats asks for the project's yes, not one of its own.
  await m.peer.desk(`/projects/${made.id}/folder`, 'POST', { allow: false });
  await page.reload(); await box.waitFor({ timeout: 30000 });
  await until('found again', async () => { await box.fill(''); await box.fill('Plan bed'); await page.waitForTimeout(700); return await chat.count() > 0; });
  await chat.click(); await page.getByRole('button', { name: 'Confirm working folder' }).click({ timeout: 15000 });
  await dialog(page).getByText('Every chat in this project can work in this one folder', { exact: false }).waitFor();
  await dialog(page).getByRole('button', { name: 'Use this folder' }).click();
  await until('allowed from the chat', async () => (await garden()).outside === 'allowed'); assert.equal(calls.includes('allowFolder'), false);
  await page.getByRole('button', { name: 'Confirm working folder' }).waitFor({ state: 'detached' });
  assert.deepEqual(errors, []);
});

test('a folder that holds the workspace asks in red; on a phone, Use this folder and Locate say what they open', { timeout: 180000 }, async (t) => {
  const [{ server, browser }, m] = await Promise.all([openDist(t), machine(t, 'home')]), top = m.old.home;
  const say = async () => { const shown = await m.peer.desk('/project-folder', 'POST', { path: top, check: true }); assert.equal(shown.body.wide, true); await m.peer.desk('/project-folder', 'POST', { path: top, token: shown.body.token }); };
  await say(); const made = await m.peer.desk('/projects', 'POST', { name: 'Everything', work: { kind: 'linked', folder: top } }); assert.equal(made.status, 201, made.text);
  const id = made.body.project.id, outside = async () => (await m.peer.desk('/projects/' + id)).body.project.outside;
  assert.equal((await m.peer.desk(`/projects/${id}/folder`, 'POST', { allow: false })).body.project.outside, 'taken');
  await m.peer.desk('/chat', 'POST', { provider: 'claude', folder: '' }).then((r) => m.peer.desk(`/chat/${r.body.conversation}/project`, 'POST', { project: id }));
  const phone = await passkeyDevice(browser, m.peer, 'pocket', { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true }), session = await enrollDevice(m.peer, phone);
  await phone.context.addCookies([{ name: 'p9s', value: session.token, url: m.peer.origin, httpOnly: true, secure: true, sameSite: 'Strict' }]);
  await phone.context.addInitScript(() => { Object.defineProperty(navigator, 'onLine', { get: () => true, configurable: true }); });
  phone.page.setDefaultTimeout(10000);
  await phone.page.goto(m.peer.origin + '/next/'); await phone.page.evaluate((csrf) => sessionStorage.setItem('p9-csrf', csrf), session.csrf); await phone.page.reload();
  await question(phone.page).getByRole('button', { name: 'Not now' }).click({ timeout: 30000 });
  const { page, errors } = await desktop(browser, server, m.peer);
  for (const [at, name] of [[page, ''], [phone.page, '-phone']]) {
    await at.getByTitle("Open this project's page").first().click({ timeout: 30000 });
    const card = at.locator('[data-slot="project-folder"]');
    await card.getByText('If you locate a folder outside the workspace, every chat in this project can work in it until you take it back.').waitFor();
    await at.evaluate((top) => { for (const el of document.querySelectorAll('[data-slot="project-folder"] div')) if (!el.children.length) el.textContent = el.textContent.replace(top, '/srv'); }, top);
    await shot(at, 'folder-locate' + name);
    await card.getByRole('button', { name: 'Allow again' }).click();
    await dialog(at).getByRole('button', { name: 'Use this folder' }).click();
    await dialog(at).getByText("Every chat in this project can work in this one folder until you take it back on the project's page.", { exact: false }).waitFor();
    await dialog(at).getByText('Open all of ', { exact: false }).first().waitFor(); assert.match(await dialog(at).innerText(), /Every chat in this project can work in this one folder/);
    assert.match(await dialog(at).getAttribute('class'), /border-destructive/); assert.equal(await outside(), 'taken', 'shown, not answered');
    await shot(at, 'folder-wide' + name);
    if (!name) { await dialog(at).getByRole('button', { name: 'Cancel' }).click(); await dialog(at).waitFor({ state: 'detached' }); assert.equal(await outside(), 'taken'); }
    else { await dialog(at).locator('button').last().click(); await until('allowed from the phone', async () => await outside() === 'allowed'); }
  }
  await phone.page.locator('[data-slot="project-folder-yes"]').getByRole('button', { name: 'Take it back…' }).click(); await shot(phone.page, 'folder-take-back-phone');
  assert.deepEqual(errors, []);
});
});
