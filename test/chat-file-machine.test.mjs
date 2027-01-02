// A file linked in a chat's reply is read and saved on the machine that chat runs on. Two real daemons, linked, and a real
// window on the first one: each has its own workspace, some files at the same path with other words in them.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { chmod, mkdir, mkdtemp, readFile, readdir, realpath, rename, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { _electron, chromium } from '@playwright/test';
import { chatRoutes, NEXT_ACTIONS } from '../apps/desktop/chat-routes.mjs';
import { createPeerChat } from '../apps/desktop/peer-chat.mjs';
import { explorerWords } from '../apps/desktop/dev-folder.mjs';
import { openWords, saveWords } from '../apps/web/src/helpers-later.mjs';
import { createMultiStore } from '../apps/web/src/next/multi-store.mjs';
import { fileHome, fileTab } from '../apps/web/src/next/panel-tabs.mjs';
import { closeApp, enrollDevice, passkeyDevice, root } from './helpers.mjs';
import { linkPeers, startPeer } from './link-peers.mjs';
import { fileText, fileTextIs, fillFile } from './file-text.mjs';
import { putAway } from './next-live-shared.mjs';

const madePicture = async (t) => {
  const browser = await chromium.launch(); t.after(() => browser.close()); const page = await browser.newPage({ viewport: { width: 640, height: 420 } });
  await page.setContent('<body style="margin:0;height:100vh;display:grid;place-items:center;font:600 34px sans-serif;color:#fff;background:linear-gradient(135deg,#135,#2a8)">A made-up picture</body>'); return page.screenshot();
};
const put = async (peer, name, text) => { const file = path.join(peer.workspace, name); await mkdir(path.dirname(file), { recursive: true }); await writeFile(file, text); };
const on = (peer, name) => readFile(path.join(peer.workspace, name), 'utf8').catch(() => null);
const until = async (check, what, ms = 15000) => { for (const end = Date.now() + ms; !await check();) { assert.ok(Date.now() < end, 'timeout: ' + what); await new Promise((r) => setTimeout(r, 100)); } };

const shot = async (page, name) => {
  if (process.env.GITHUB_ACTIONS) return;
  for (const look of ['light', 'dark']) { await page.evaluate((d) => document.documentElement.classList.toggle('dark', d), look === 'dark'); await page.waitForTimeout(400); console.log(`P9_SHOT ${name}-${look} ` + (await page.screenshot()).toString('base64')); }
};

// here: the window's own machine; far: the linked one. A chat on each, whose reply names the files.
async function twoMachines(t, text, more = {}, mode = undefined, ready = async () => {}) {
  const here = await startPeer(t, 'here', null, { agents: true }), far = await startPeer(t, 'far', null, { agents: true, ...more });
  await here.desk('/machine', 'POST', { name: 'Desk' }); await far.desk('/machine', 'POST', { name: 'Shelf' });
  assert.equal((await linkPeers(here, far)).status, 200); await ready(far);
  const chat = async (peer, title) => {
    const id = (await peer.desk('/chat', 'POST', { provider: 'claude' })).body.conversation;
    await peer.desk(`/chat/${id}/rename`, 'POST', { title });
    await peer.desk(`/chat/${id}/prompt`, 'POST', { text, mode });
    await until(async () => (await peer.desk('/chat/events?after=0&only=' + id)).text.includes('echo:' + text.slice(0, 5)), 'the reply');
    return id;
  };
  return { here, far, chats: { here: await chat(here, 'Chat on the desk'), far: await chat(far, 'Chat on the shelf') } };
}

async function openWindow(t, peer, more = {}) {
  const top = await mkdtemp(path.join(os.tmpdir(), 'p9-far-file-'));
  const env = { ...process.env, P9_NEXT: '1', ...more }; delete env.ELECTRON_RUN_AS_NODE;
  const app = await _electron.launch({ args: [path.join(root, 'apps/desktop/start.cjs'), '--state', peer.state, '--user-data-dir=' + path.join(top, 'profile')], env, timeout: 20000 });
  t.after(() => closeApp(app));
  const page = await app.firstWindow();
  const open = (title) => page.locator('[data-slot="sidebar-thread"]', { hasText: title }).click({ timeout: 40000 });
  const link = (p) => page.locator(`[data-reply] [data-path="${p}"][data-path-link]`).first();
  return { app, page, open, link };
}

test('a chat\'s file link opens and saves the file on the machine the chat runs on', { timeout: 240000 }, async (t) => {
  const { here, far } = await twoMachines(t, 'see `docs/same.txt`, `docs/far-only.txt`, `docs/gone.txt`, `docs/paper.pdf` and `docs/lost.txt` now');
  for (const [name, text] of [['same.txt', 'the shelf copy\n'], ['far-only.txt', 'only on the shelf\n'], ['gone.txt', 'soon gone\n'], ['paper.pdf', '%PDF-1.4\n'], ['lost.txt', 'soon lost\n']]) await put(far, 'docs/' + name, text);
  await put(here, 'docs/same.txt', 'the desk copy\n'); await put(here, 'docs/gone.txt', 'the desk still has it\n');
  const opener = await openedList(), { page, open, link } = await openWindow(t, here, opener.env);
  const text = page.locator('[data-slot="file-text"]'), editor = page.locator('[data-slot="file-editor"]');
  const toast = (words) => page.locator('[data-slot="toast-title"]', { hasText: words }).first().waitFor({ timeout: 15000 });
  const save = async (words) => { await fillFile(text, words); await text.press('Control+s'); };
  await open('Chat on the shelf');
  await link('docs/same.txt').click({ timeout: 30000 });
  await fileTextIs(page, 'the shelf copy\n', { timeout: 15000 });
  await editor.locator('[data-slot="file-machine"]').getByText('on Shelf').waitFor();
  await shot(page, 'window-open');
  await save('edited in the window\n');
  await toast('Saved docs/same.txt on Shelf');
  assert.equal(await on(far, 'docs/same.txt'), 'edited in the window\n', 'the save went to the chat\'s machine');
  assert.equal(await on(here, 'docs/same.txt'), 'the desk copy\n', 'the window\'s own copy is left alone');
  // A draft here, then the other machine's chat and its file of the same name: neither text is in the other's window.
  await fillFile(text, 'a draft for the shelf\n');
  await open('Chat on the desk');
  await link('docs/same.txt').click({ timeout: 30000 });
  await fileTextIs(page, 'the desk copy\n', { timeout: 15000 });
  assert.equal(await editor.locator('[data-slot="file-machine"]').count(), 0);
  await save('desk edit\n');
  await until(async () => await on(here, 'docs/same.txt') === 'desk edit\n', 'the desk\'s copy saved');
  assert.deepEqual([await on(here, 'docs/same.txt'), await on(far, 'docs/same.txt')], ['desk edit\n', 'edited in the window\n']);
  await open('Chat on the shelf');
  await link('docs/same.txt').click({ timeout: 30000 });
  await fileTextIs(page, 'a draft for the shelf\n', { timeout: 15000 });
  await text.press('Control+s');
  await until(async () => await on(far, 'docs/same.txt') === 'a draft for the shelf\n', 'the draft saved there');
  assert.equal(await on(here, 'docs/same.txt'), 'desk edit\n');
  await putAway(page);
  await link('docs/far-only.txt').click();
  await fileTextIs(page, 'only on the shelf\n', { timeout: 10000 });
  await putAway(page);
  // Gone there since the reply, though this window's machine has one of that name.
  await rename(path.join(far.workspace, 'docs/gone.txt'), path.join(far.workspace, 'moved.txt'));
  await link('docs/gone.txt').click();
  await toast('docs/gone.txt is not on Shelf any more.');
  await shot(page, 'window-missing-toast');
  assert.equal(await editor.count(), 0, 'nothing opened in its place');
  await link('docs/paper.pdf').click();
  await until(async () => (await opener.list()).length === 1, 'the pdf opened here');
  assert.match((await opener.list())[0], /^pdf:.*[\\/]paper\.pdf$/);
  // Gone while it is open: said as a file that is not there, by its machine.
  await link('docs/lost.txt').click();
  await fileTextIs(page, 'soon lost\n', { timeout: 10000 });
  await rename(path.join(far.workspace, 'docs/lost.txt'), path.join(far.workspace, 'moved-too.txt'));
  await save('typed after\n');
  await editor.getByText('This file is no longer on Shelf\'s disk').waitFor({ timeout: 10000 });
  await toast('docs/lost.txt is no longer on Shelf. Your text is still here.');
  await shot(page, 'window-gone-while-open');
  await fileTextIs(page, 'typed after\n');
  assert.equal(await on(here, 'docs/lost.txt'), null, 'nothing made on this machine');
  await editor.getByRole('button', { name: 'Discard' }).click();
  await editor.getByText('This file is not on Shelf.', { exact: true }).waitFor({ timeout: 10000 });
  await shot(page, 'window-missing');
  await putAway(page);
  // Unlinked there while the file is open: the save is refused, the text stays, and no copy here is touched.
  await link('docs/same.txt').click();
  await fileTextIs(page, 'a draft for the shelf\n', { timeout: 10000 });
  await fillFile(text, 'typed after the unlink\n');
  const desk = (await far.desk('/machines/links')).body.links[0].machineId;
  assert.equal((await far.desk('/machines/links/' + desk + '/unlink', 'POST')).status, 200);
  await text.press('Control+s');
  await toast(/Could not save docs\/same\.txt on Shelf: the link to Shelf is gone or needs checking/);
  await shot(page, 'window-unlinked');
  await fileTextIs(page, 'typed after the unlink\n');
  assert.deepEqual([await on(here, 'docs/same.txt'), await on(far, 'docs/same.txt')], ['desk edit\n', 'a draft for the shelf\n']);
});

// What the app hands to this computer's own apps, as kind:path, one a line, in place of opening it.
async function openedList() {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'p9-opener-')), log = path.join(dir, 'log'), run = path.join(dir, 'open.sh');
  await writeFile(log, ''); await writeFile(run, `#!/bin/sh\nprintf '%s\\n' "$1" >> '${log}'\n`); await chmod(run, 0o755);
  return { env: { P9_OPEN_URL: run }, list: async () => (await readFile(log, 'utf8')).split('\n').filter(Boolean) };
}

test('files outside the workspace of a linked machine open in this window to read only, a slow one can be stopped, and a refusal says why', { timeout: 240000 }, async (t) => {
  const at = ((dir) => (...name) => path.join(dir, ...name))(await realpath(await mkdtemp(path.join(os.tmpdir(), 'p9-made-up-')))), hold = path.join(await mkdtemp(path.join(os.tmpdir(), 'p9-hold-')), 'h');
  await mkdir(at('.ssh'));
  const shelf = { 'note.txt': 'words on the shelf\n', 'shot.png': await madePicture(t), 'doc.pdf': '%PDF-1.4 shelf', 'held.pdf': '%PDF-1.4 slow', 'sheet.docx': 'PK made up', '.ssh/plan.txt': 'closed words', '.ssh/plan.pdf': 'closed words', 'late.txt': 'late' };
  for (const [name, data] of Object.entries(shelf)) await writeFile(at(...name.split('/')), data);
  const { here, far } = await twoMachines(t, 'Files: ' + Object.keys(shelf).map((n) => '`' + at(...n.split('/')) + '`').join(' and ') + ' and `docs/reports` and `../beside.txt`',
    { env: { P9_HOLD_OPEN: hold, NODE_OPTIONS: '--import=' + pathToFileURL(path.resolve('test/hold-open.mjs')) } }, 'Bypass permissions', async (peer) => { await put(peer, 'docs/reports/x.txt', 'x'); await put(peer, '../beside.txt', 'beside'); });
  const opener = await openedList(), { app, page, open, link } = await openWindow(t, here, opener.env), editor = page.locator('[data-slot="file-editor"]');
  const toast = (words) => page.locator('[data-slot="toast-title"]', { hasText: words }).first(), says = (words) => toast(words).waitFor({ timeout: 15000 });
  const copied = async () => (await readdir(path.join(await app.evaluate(({ app: a }) => a.getPath('userData')), 'opened'), { recursive: true }).catch(() => [])).filter((n) => /\.\w+$/.test(n)).map((n) => path.basename(n));
  await open('Chat on the shelf');
  await link(at('note.txt')).click({ timeout: 30000 }); await editor.getByText('words on the shelf').waitFor({ timeout: 15000 });
  await editor.getByText('Read-only: on Shelf, outside its workspace.').filter({ visible: true }).first().waitFor({ timeout: 10000 });
  assert.equal(await editor.getByRole('button', { name: /^(Save|Run|Discard)$/ }).count(), 0); await shot(page, 'window-outside-text'); await putAway(page);
  await link(at('shot.png')).click(); await editor.locator('img').waitFor({ timeout: 15000 }); await shot(page, 'window-outside-picture'); await putAway(page);
  await link(at('doc.pdf')).click(); await until(async () => (await opener.list()).length === 1, 'the pdf opened');
  await link(at('sheet.docx')).click(); await until(async () => (await opener.list()).length === 2, 'the document handed to its app');
  const handed = (await opener.list()).map((l) => [l.slice(0, l.indexOf(':')), l.slice(l.indexOf(':') + 1)]);
  assert.deepEqual(handed.map(([kind, file]) => [kind, path.basename(file)]), [['pdf', 'doc.pdf'], ['other', 'sheet.docx']]);
  assert.deepEqual(await Promise.all(handed.map(([, file]) => readFile(file, 'utf8'))), ['%PDF-1.4 shelf', 'PK made up']); assert.ok(handed.every(([, file]) => !file.startsWith(at())), 'a copy on this computer');
  // Slow to come: its message has a Stop, and after it nothing opens, even when the file's last piece comes.
  await writeFile(hold + '.on', ''); await link(at('held.pdf')).click(); await says(at('held.pdf') + ' is coming from Shelf.'); await shot(page, 'window-coming');
  await page.getByRole('button', { name: 'Stop', exact: true }).last().click(); await says('P9 stopped ' + at('held.pdf') + '. Nothing was opened.'); await toast('is coming from Shelf').waitFor({ state: 'detached', timeout: 5000 }); await shot(page, 'window-stopped');
  await writeFile(hold + '.go', ''); await page.waitForTimeout(1500);
  assert.deepEqual([(await opener.list()).length, (await copied()).sort()], [2, ['doc.pdf', 'sheet.docx']]);
  await link(at('held.pdf')).click(); await until(async () => (await opener.list()).length === 3, 'the next click opens it');
  // Each refusal in its own words, with the machine's name.
  await link(at('.ssh', 'plan.txt')).click(); const KEYS = 'P9 keeps the usual sign-in and key files on Shelf closed. It goes by a file\'s name and place, not by what is in it.';
  await editor.getByText(KEYS).waitFor({ timeout: 15000 }); await shot(page, 'window-refused-key'); await putAway(page);
  await link(at('.ssh', 'plan.pdf')).click(); await says(KEYS);
  await link('docs/reports').click(); await says('docs/reports is a folder on Shelf. Files shows only the machine this window is on.'); await shot(page, 'window-refused-folder');
  // Agents locked while a piece is read: the reason, not only that it did not open.
  const WHY = /A file outside the workspace on Shelf opens only while this chat is in .*Bypass permissions.*, its parent chat too, with the agent lock off\. A mode set during a turn counts once it ends\.$/;
  for (const end of ['.on', '.waiting', '.go']) await rename(hold + end, hold + end + '.old'); await writeFile(at('held.pdf'), '%PDF-1.4 changed'); await writeFile(hold + '.on', '');
  await link(at('held.pdf')).click(); await until(() => existsSync(hold + '.waiting'), 'the piece to be read');
  assert.equal((await far.desk('/agent-lock', 'POST', { on: true })).status, 200); await writeFile(hold + '.go', ''); await says(WHY);
  await link(at('late.txt')).click(); await says(/late\.txt is not on Shelf any more, or closed to this chat\. A file outside/); await says(WHY); await shot(page, 'window-refused-mode');
  await link('../beside.txt').click(); await says(/beside\.txt is not on Shelf any more, or closed to this chat\./);
  assert.equal(await editor.count(), 0); assert.equal((await opener.list()).length, 3);
});

// An Ask listed from another chat: its links are that chat's, on its machine, whichever chat is open. Archived, it keeps them.
test('a link in an Ask opens on the machine of the chat that asked, and its localhost is not taken for this window\'s', { timeout: 240000 }, async (t) => {
  const { here, far, chats } = await twoMachines(t, 'ready');
  await put(here, 'docs/same.txt', 'the desk copy\n'); await put(far, 'docs/same.txt', 'the shelf copy\n');
  const db = (peer) => { const d = new DatabaseSync(path.join(peer.directory, '.local', 'state', 'p9-foundation', 'p9.db'), { timeout: 5000 }); t.after(() => d.close()); return d; };
  const [desk, shelf] = [db(here), db(far)];
  const ask = (d, id, chat, question) => d.prepare("INSERT INTO asks (id, chat, folder, provider, question, at, state) VALUES (?, ?, '', 'claude', ?, ?, 'open')").run(id, chat, question, Date.now());
  const [SHELF, DESK, OLD] = [1, 2, 3].map((n) => `aaaaaaaa-0000-4000-8000-00000000000${n}`);
  const old = (await here.desk('/chat', 'POST', { provider: 'claude' })).body.conversation;
  ask(shelf, SHELF, chats.far, 'Shelf: read docs/same.txt and http://localhost:5173/ first?');
  ask(desk, DESK, chats.here, 'Desk: read http://localhost:5173/ first?');
  ask(desk, OLD, old, 'Old: read docs/same.txt first?');
  assert.equal((await here.desk(`/chat/${old}/archive`, 'POST', { archived: true })).status, 200);
  const { app, page, open } = await openWindow(t, here);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1600, 900));
  await open('Chat on the desk');
  const list = async () => { const at = page.locator('[data-slot="asks-panel"]'); if (!await at.isVisible()) await page.getByRole('button', { name: 'Asks (3)' }).click({ timeout: 30000 }); await at.waitFor(); };
  await list().finally(() => shot(page, 'ask-two-machines'));
  const of = (words) => page.locator('[data-slot="asks-panel"] [data-ask-open]').filter({ hasText: words });
  const linkAsk = page.locator('[data-slot="link-ask"]'), beside = linkAsk.getByRole('button', { name: 'Open beside the chat' });
  for (const [words, n] of [['Desk:', 1], ['Shelf:', 0], ['Desk:', 1]]) {
    await of(words).locator('a').click();
    await linkAsk.getByText('http://localhost:5173/').waitFor();
    assert.equal(await beside.count(), n, words);
    await linkAsk.getByRole('button', { name: 'Cancel' }).click();
    await linkAsk.waitFor({ state: 'hidden' });
  }
  await of('Shelf:').locator('[data-path-link]').click({ timeout: 30000 });
  await fileTextIs(page, 'the shelf copy\n', { timeout: 15000 });
  await page.locator('[data-slot="file-editor"] [data-slot="file-machine"]').getByText('on Shelf').waitFor();
  await putAway(page);
  await list();
  await of('Old:').locator('[data-path-link]').click({ timeout: 30000 });
  await fileTextIs(page, 'the desk copy\n', { timeout: 15000 });
  await putAway(page);
  await list();
  // Dismissed here, closed there: on the machine that holds it.
  await of('Shelf:').getByRole('button', { name: 'Dismiss' }).click();
  await until(() => shelf.prepare('SELECT withdrawnBy AS by FROM asks WHERE id = ?').get(SHELF).by === 'user', 'the shelf\'s Ask dismissed');
  await of('Shelf:').waitFor({ state: 'detached' });
});

test('the chat\'s machine stops answering while its file is open: the window names it, keeps the text and saves nothing', { timeout: 180000 }, async (t) => {
  const { here, far } = await twoMachines(t, 'see `docs/same.txt` now');
  await put(here, 'docs/same.txt', 'the desk copy\n'); await put(far, 'docs/same.txt', 'the shelf copy\n');
  const { page, open, link } = await openWindow(t, here);
  const text = page.locator('[data-slot="file-text"]');
  await open('Chat on the shelf');
  await link('docs/same.txt').click({ timeout: 30000 });
  await fileTextIs(page, 'the shelf copy\n', { timeout: 15000 });
  await fillFile(text, 'typed while it was away\n');
  const gone = new Promise((r) => far.child.once('exit', r)); far.child.kill('SIGKILL'); await gone;
  await text.press('Control+s');
  await page.locator('[data-slot="toast-title"]', { hasText: /Could not save docs\/same\.txt on Shelf: P9 on Shelf did not answer/ }).first().waitFor({ timeout: 90000 });
  if (await text.count()) await fileTextIs(page, 'typed while it was away\n');
  assert.deepEqual([await on(here, 'docs/same.txt'), await on(far, 'docs/same.txt')], ['the desk copy\n', 'the shelf copy\n']);
});

// The window can be on another P9 when it comes back (Remote Connect), with the same storage: a tab and its unsaved text stay
// with the machine they were on. Here what a window on the linked machine kept is put in this window's storage.
test('a file tab and its typed text kept by a window on another P9 stay with that machine\'s file', { timeout: 240000 }, async (t) => {
  const { here, far, chats } = await twoMachines(t, 'see `docs/same.txt` now');
  await put(here, 'docs/same.txt', 'the desk copy\n'); await put(far, 'docs/same.txt', 'the shelf copy\n'); await put(here, 'docs/old.txt', 'old on the desk\n');
  const shelf = (await here.desk('/machines/links')).body.links[0].machineId, hash = (await far.desk('/files?path=docs/same.txt')).body.hash, oldHash = (await here.desk('/files?path=docs/old.txt')).body.hash;
  assert.ok(hash && oldHash);
  const { app, page, open } = await openWindow(t, here);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1600, 900));
  await open('Chat on the shelf');
  const kept = (tab, drafts) => page.evaluate(([chat, tab, drafts]) => {
    localStorage.setItem('p9-next-tabs', JSON.stringify([[chat, { tabs: [tab], front: tab.id, open: true }]]));
    localStorage.setItem('p9-next-file-drafts', JSON.stringify({ drafts, shown: null }));
  }, [chats.far, tab, drafts]);
  const text = page.locator('[data-slot="file-text"]'), tab = { id: 'file:docs/same.txt', kind: 'file', path: 'docs/same.txt', on: '', own: shelf, name: 'Shelf' };
  await kept(tab, [['\0docs/same.txt', { text: 'typed on the shelf\n', saved: 'the shelf copy\n', hash }, shelf]]);
  await page.reload(); await open('Chat on the shelf');
  await fileTextIs(page, 'typed on the shelf\n', { timeout: 30000 });
  await page.locator('[data-slot="file-machine"]').getByText('on Shelf').waitFor();
  await page.locator('[data-slot="tab-unsaved"]').waitFor();
  await until(async () => { await text.press('Control+s'); await page.waitForTimeout(500); return await on(far, 'docs/same.txt') === 'typed on the shelf\n'; }, 'saved on its machine', 30000);
  assert.equal(await on(here, 'docs/same.txt'), 'the desk copy\n');
  // A tab from before tabs had a machine, with text typed in this window's own file: it stays that file, saved too.
  await kept({ id: 'file:docs/old.txt', kind: 'file', path: 'docs/old.txt' }, [['\0docs/old.txt', { text: 'typed before\n', saved: 'old on the desk\n', hash: oldHash }]]);
  await page.reload(); await open('Chat on the shelf');
  await fileTextIs(page, 'typed before\n', { timeout: 30000 });
  await page.locator('[data-slot="tab-unsaved"]').waitFor();
  await text.press('Control+s');
  await until(async () => await on(here, 'docs/old.txt') === 'typed before\n', 'saved here');
  await page.locator('[data-slot="tab-unsaved"]').waitFor({ state: 'detached' });
  await fileTextIs(page, 'typed before\n');
  assert.equal(await on(far, 'docs/old.txt'), null);
});

// The phone page has no app behind it: it reaches the linked machine itself, with a pass from the machine it is signed in to.
test('a phone opens and saves a chat\'s file on the machine the chat runs on, and never its own machine\'s copy instead', { timeout: 240000 }, async (t) => {
  const { here, far } = await twoMachines(t, 'see `docs/same.txt` and `docs/gone.txt` now');
  for (const [peer, words] of [[here, 'the desk copy\n'], [far, 'the shelf copy\n']]) await put(peer, 'docs/same.txt', words);
  await put(here, 'docs/gone.txt', 'the desk still has it\n'); await put(far, 'docs/gone.txt', 'soon gone\n');
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const device = await passkeyDevice(browser, here, 'field-phone', { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true }), { page, context } = device;
  const session = await enrollDevice(here, device);
  await context.addCookies([{ name: 'p9s', value: session.token, url: here.origin, httpOnly: true, secure: true, sameSite: 'Strict' }]);
  await context.addInitScript(() => { Object.defineProperty(navigator, 'onLine', { get: () => true, configurable: true }); });
  await page.goto(here.origin + '/next/');
  await page.evaluate((csrf) => sessionStorage.setItem('p9-csrf', csrf), session.csrf);
  await page.reload();
  await page.getByRole('button', { name: 'Open threads sidebar' }).click({ timeout: 30000 });
  await page.locator('[data-slot="sidebar-thread"]', { hasText: 'Chat on the shelf' }).click({ timeout: 40000 });
  const text = page.locator('[data-slot="file-text"]'), link = (p) => page.locator(`[data-reply] [data-path="${p}"][data-path-link]`).first();
  const toast = (words) => page.locator('[data-slot="toast-title"]', { hasText: words }).first().waitFor({ timeout: 15000 });
  await link('docs/same.txt').click({ timeout: 30000 });
  await fileTextIs(page, 'the shelf copy\n', { timeout: 15000 });
  await page.locator('[data-slot="file-machine"]').getByText('on Shelf').waitFor();
  await shot(page, 'phone-open');
  await fillFile(text, 'edited on the phone\n'); await text.press('Control+s');
  await toast('Saved docs/same.txt on Shelf');
  assert.deepEqual([await on(here, 'docs/same.txt'), await on(far, 'docs/same.txt')], ['the desk copy\n', 'edited on the phone\n']);
  await putAway(page);
  await rename(path.join(far.workspace, 'docs/gone.txt'), path.join(far.workspace, 'moved.txt'));
  await link('docs/gone.txt').click();
  await toast('docs/gone.txt is not on Shelf any more.');
  await shot(page, 'phone-missing-toast');
  await link('docs/same.txt').click();
  await fileTextIs(page, 'edited on the phone\n', { timeout: 15000 });
  // The sign-in ends with text typed: after signing in again it is back on screen, still for that machine's file.
  await fillFile(text, 'typed before the sign-in\n');
  // The page's keyboard, not text.press: another refused request may take the page to the login first, with no editor left to press in.
  await context.clearCookies(); await page.keyboard.press('Control+s');
  await page.waitForURL(/\/login/, { timeout: 30000 });
  await context.addCookies([{ name: 'p9s', value: session.token, url: here.origin, httpOnly: true, secure: true, sameSite: 'Strict' }]);
  await page.evaluate((csrf) => sessionStorage.setItem('p9-csrf', csrf), session.csrf);
  await page.goto(here.origin + '/next/');
  await fileTextIs(page, 'typed before the sign-in\n', { timeout: 30000 });
  await page.locator('[data-slot="file-machine"]').getByText('on Shelf').waitFor();
  await until(async () => { await text.press('Control+s'); await page.waitForTimeout(500); return await on(far, 'docs/same.txt') === 'typed before the sign-in\n'; }, 'the kept text saved there', 30000);
  assert.equal(await on(here, 'docs/same.txt'), 'the desk copy\n');
  await putAway(page);
  await page.getByRole('button', { name: 'Open threads sidebar' }).click({ timeout: 30000 });
  await page.locator('[data-slot="sidebar-thread"]', { hasText: 'Chat on the shelf' }).click({ timeout: 40000 });
  // Changed there while it is open: the notice leaves the choice of text clear, and its own window opens over the editor.
  const over = (sel) => page.locator(sel).first().evaluate((el) => { const r = el.getBoundingClientRect(); return el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)); });
  await link('docs/same.txt').click({ timeout: 30000 });
  await fileTextIs(page, 'typed before the sign-in\n', { timeout: 15000 });
  await put(far, 'docs/same.txt', 'edited on the phone\n');
  await fillFile(text, 'mine\n'); await text.press('Control+s');
  await toast('docs/same.txt on Shelf changed on disk');
  assert.equal(await over('[data-slot="file-conflict"] button:last-child'), true, 'Save mine over it can be pressed');
  await shot(page, 'phone-conflict');
  await page.getByRole('button', { name: 'Load disk version' }).click();
  await fileTextIs(page, 'edited on the phone\n');
  // Unlinked there while it is open: refused, the text stays, neither copy is touched.
  await fillFile(text, 'typed after the unlink\n');
  const desk = (await far.desk('/machines/links')).body.links[0].machineId;
  assert.equal((await far.desk('/machines/links/' + desk + '/unlink', 'POST')).status, 200);
  await text.press('Control+s');
  await toast(/Could not save docs\/same\.txt on Shelf/);
  await shot(page, 'phone-unlinked');
  // The notice is over the full-screen editor, not under it, and leaves the editor's own close button clear.
  assert.equal(await over('[data-slot="toast-title"]'), true, 'the notice is on top');
  assert.equal(await over('[data-slot="file-editor"] [data-slot="dialog-close"]'), true, 'the editor can still be closed');
  await page.locator('[data-slot="toast-close"]').first().click();
  await fileTextIs(page, 'typed after the unlink\n');
  assert.deepEqual([await on(here, 'docs/same.txt'), await on(far, 'docs/same.txt')], ['the desk copy\n', 'edited on the phone\n']);
});

test('a chat\'s file call goes to its own machine or is refused, never to another one', async () => {
  const asked = [], store = (name, chats) => ({ start() { return this; }, stop() {}, subscribe: () => () => {}, allOpenAsks: () => [],
    getState: () => ({ chats, activeChatId: null, projects: [], archivedProjects: [], openAsks: [], live: { ready: true } }),
    chatCall: async (id, action, body) => { asked.push([name, id, action, body]); return { status: 200, body: {} }; } });
  let machines = [{ id: 'here', local: true, status: 'connected' }, { id: 'far', status: 'connected' }], link = true, changed;
  const farChats = [{ id: 'c' }], multi = createMultiStore(store('here', []), { primary: () => machines[0], list: () => machines, get: (id) => machines.find((m) => m.id === id), transportOf: () => () => {}, subscribe: (fn) => { changed = fn; return () => {}; },
    connectable: () => machines, picked: () => null }, { createStore: () => store('far', farChats), linked: async () => link });
  multi.getState();
  const read = (machine = 'far', action = 'fileRead') => multi.chatFile('c', machine, action, { path: 'a.txt' }).then((r) => [r.status, r.body.error]);
  assert.deepEqual(await read(), [200, undefined]);
  assert.deepEqual(asked.splice(0), [['far', 'c', 'fileRead', { path: 'a.txt' }]]);
  assert.deepEqual(await read('here'), [400, 'request-refused']);
  assert.deepEqual(await read('far', 'gitWrite'), [400, 'request-refused'], 'files only');
  assert.deepEqual(await read('stranger'), [401, 'not-linked']);
  link = false; assert.deepEqual(await read(), [401, 'not-linked'], 'unlinked while the file is open');
  link = null; assert.deepEqual(await read(), [503, 'link-unknown']);
  link = true; machines = [machines[0], { ...machines[1], status: 'offline' }]; changed();
  assert.deepEqual(await read(), [503, 'daemon-unavailable']);
  assert.deepEqual(asked, [], 'no machine was asked');
});

// Paths only: no Windows ran here. A window on Windows sends what this table lets out, whatever its own machine's paths are.
test('a file call to another machine carries a path in its workspace, never a full path of Windows or Linux', () => {
  const { fileRead, fileImage, fileSave } = chatRoutes([]), hash = 'a'.repeat(64);
  assert.ok(['fileRead', 'fileImage', 'fileSave'].every((a) => NEXT_ACTIONS.includes(a)));
  assert.deepEqual(fileRead({ path: 'docs/a b.txt' }), ['GET', '/files?path=docs%2Fa+b.txt']);
  assert.deepEqual(fileImage({ path: 'docs/a.png' }), ['GET', '/files/image?path=docs%2Fa.png']);
  assert.deepEqual(fileSave({ path: 'docs/a.txt', hash, content: 'x' }), ['PUT', '/files', { path: 'docs/a.txt', hash, content: 'x' }]);
  assert.ok(fileRead({ path: '~notes.txt' }), 'a name that only starts with ~');
  for (const file of ['D:\\work\\a.txt', 'c:/a.txt', 'C:a.txt', '\\\\server\\share\\a.txt', '\\a.txt', '/srv/a.txt', '~', '~/.config/a.txt', '~\\a.txt', '../a.txt', 'docs\\..\\..\\a.txt', 'docs/../a.txt', ':chat-files/x/a.txt', ':project-files/x/a.txt', 'a\0b', '', 5]) {
    for (const route of [fileRead, fileImage]) assert.equal(route({ path: file }), false, String(file));
    assert.equal(fileSave({ path: file, hash, content: 'x' }), false, String(file));
  }
  for (const more of [{ root: '/srv' }, { project: 'p' }, { chat: 'c' }]) { assert.equal(fileRead({ path: 'a.txt', ...more }), false); assert.equal(fileSave({ path: 'a.txt', hash, content: 'x', ...more }), false); }
  assert.equal(fileSave({ path: 'a.txt', hash: 'short', content: 'x' }), false);
  // A read may name a file a chat links outside the workspace, by its chat or project; a save only by the chat that linked it.
  const id = '00000000-0000-4000-8000-0000000000c1';
  assert.deepEqual(fileRead({ path: '/srv/a.txt', source: id }), ['GET', '/files?path=%2Fsrv%2Fa.txt&source=' + id]);
  for (const more of [{ source: id }, { chat: id }]) { assert.ok(fileImage({ path: 'D:\\a.png', ...more })); assert.equal(fileRead({ path: 'a.txt', ...more }), false); }
  assert.deepEqual(fileSave({ path: '/srv/a.txt', source: id, hash, content: 'x' }), ['PUT', '/files', { path: '/srv/a.txt', source: id, hash, content: 'x' }]);
  for (const more of [{ chat: id }, { source: 'c' }, { source: id, root: '/srv' }]) assert.equal(fileSave({ path: '/srv/a.txt', hash, content: 'x', ...more }), false);
  assert.equal(fileSave({ path: 'a.txt', source: id, hash, content: 'x' }), false);
  assert.ok(fileRead({ path: 'a.txt', project: id })); assert.equal(fileRead({ path: '/srv/a.txt', project: id }), false);
});

test('which machine a chat\'s file is on: its own, this window\'s, or not known', () => {
  const machines = [{ id: 'here', local: true, name: 'Desk' }, { id: 'far', name: 'Shelf' }];
  assert.deepEqual(fileHome({ machineId: 'far', machineName: 'Shelf' }, machines), { on: 'far', name: 'Shelf' });
  assert.deepEqual(fileHome({ machineId: 'here' }, machines), { on: '', name: 'Desk', own: 'here' });
  assert.deepEqual(fileHome({ machineId: 'far' }, []), { on: 'far', name: 'another machine' }, 'an unlisted machine is not this one');
  assert.equal(fileHome(undefined, machines), null, 'a chat not in the list: not known');
  assert.deepEqual(fileHome({}, [{ id: 'local', local: true, name: 'This computer' }]), { on: '', name: undefined }, 'its id is not read yet');
  assert.deepEqual(fileHome({}, undefined), { on: '', name: undefined }, 'one machine');
  assert.deepEqual([fileTab('a.txt', 0, { on: 'far', name: 'Shelf' }).id, fileTab('a.txt').id], ['file:far:a.txt', 'file:a.txt'], 'two tabs for two copies');
});

test('why a file did not open names the machine, and a storage fault still reads as one', () => {
  assert.equal(openWords('not-found', 'Shelf', true), 'This file is not on Shelf.');
  assert.equal(openWords('not-found'), 'This file is not on the computer P9 runs on.');
  assert.equal(openWords('daemon-unavailable', 'Shelf', true), 'Shelf did not answer, so P9 cannot open this file now.');
  assert.equal(openWords('storage-unavailable', 'Shelf', true), 'Not readable on Shelf: storage-unavailable');
  assert.equal(openWords('storage-unavailable', 'Desk'), 'Not readable: storage-unavailable');
  assert.equal(openWords('request-refused', 'Shelf', true), 'Shelf did not open this file: a locked or protected name, too big, or not a text file.');
  for (const error of ['not-linked', 'link-unknown', 'chat-moved']) assert.ok(!saveWords({ status: 400, body: { error } }, 'Shelf').includes('('), 'no code after ' + error);
  assert.match(saveWords({ status: 400, body: { error: 'chat-moved' } }, 'Shelf'), /copy your text, then open the file from the chat again/);
  assert.equal(saveWords({ status: 503, body: { kind: 'failed', code: 'EBUSY' } }), 'it is open in another program, or you may not change it (EBUSY)');
  for (const code of ['EIO', 'EACCES']) assert.match(saveWords({ status: 500, body: { kind: 'failed', reason: 'durability-uncertain', code } }), /may or may not have saved; try again \(durability-uncertain\)/);
  assert.equal(openWords('constructor'), 'Not readable: constructor');
  for (const words of [openWords('network-path'), saveWords({ status: 403, body: { error: 'network-path' } }), explorerWords('network-path')]) assert.match(words, /only in the workspace, your home folder, the chat's folders or a mapped drive whose computer can be found/);
});

test('a linked machine takes the window\'s session for a workspace file, and nothing past its own rules', { timeout: 90000 }, async (t) => {
  const here = await startPeer(t, 'here'), far = await startPeer(t, 'far');
  assert.equal((await linkPeers(here, far)).status, 200);
  await put(far, 'docs/a.txt', 'the shelf copy\n'); await put(far, '.env', 'KEY=1\n');
  const outside = path.join(await mkdtemp(path.join(os.tmpdir(), 'p9-out-')), 'x.txt'); await writeFile(outside, 'outside\n');
  const peer = (await here.desk('/machines/links')).body.links[0].machineId;
  const window = createPeerChat({ daemonRequest: async (_state, method, route, body) => here.desk(route, method, body) });
  const ask = (method, route, body) => window.request(null, peer, method, route, body);
  const read = (file) => ask('GET', '/files?' + new URLSearchParams({ path: file }));
  const got = await read('docs/a.txt');
  assert.deepEqual([got.status, got.body.content], [200, 'the shelf copy\n']);
  assert.equal((await ask('PUT', '/files', { path: 'docs/a.txt', hash: got.body.hash, content: 'saved\n' })).status, 200);
  assert.equal(await on(far, 'docs/a.txt'), 'saved\n');
  assert.equal((await ask('PUT', '/files', { path: 'docs/a.txt', hash: got.body.hash, content: 'late\n' })).status, 409, 'an old hash is a conflict');
  for (const file of ['.env', outside, '../x.txt']) assert.equal((await read(file)).status, 400, file);
  // A missing file is said to be missing, and nothing more; the link's Read only level is for agents, not the owner's window.
  const none = await read('docs/none.txt');
  assert.deepEqual([none.status, none.body], [404, { error: 'not-found' }]);
  const back = (await far.desk('/machines/links')).body.links[0].machineId;
  assert.equal((await far.desk('/machines/links/' + back + '/level', 'POST', { level: 'read' })).status, 200);
  const again = await read('docs/a.txt');
  assert.deepEqual([again.status, (await ask('PUT', '/files', { path: 'docs/a.txt', hash: again.body.hash, content: 'at Read only\n' })).status], [200, 200]);
  // File protection turned off opens nothing outside the workspace to this session: that takes a chat in Unrestricted mode (linked-window-files).
  await far.desk('/file-protection', 'POST', { on: false });
  assert.equal((await read(outside)).status, 400);
  await here.desk('/machines/links/' + peer + '/unlink', 'POST');
  const cut = await read('docs/a.txt');
  assert.notEqual(cut.status, 200, 'an unlinked machine answers nothing');
});
