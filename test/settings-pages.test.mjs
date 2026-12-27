// settings-pages: Settings → General's Maintenance group and Settings → Bento's files, through the desktop app on /next.
import test from 'node:test';
import assert from 'node:assert/strict';
import { chmod, mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { _electron } from '@playwright/test';
import { daemon, root } from './helpers.mjs';
import { REPO } from '../apps/server/anymouse.mjs';
const fake = path.join(root, 'test/fake-acp-agent.mjs');
const settingsOpen = async (page) => {
  await page.getByRole('button', { name: 'Settings', exact: true }).first().click();
  const win = page.locator('[data-slot="settings-window"]');
  await win.waitFor({ timeout: 10000 });
  return win;
};

// MT1: Settings → General's Maintenance, through the desktop app. Main's confirm answers Cancel here, so Restart and Repair
// show they asked without stopping the test's daemon (the restart itself: maintenance.test.mjs). The fixes' Ctrl K
// entries: next-live-3's "Ctrl+K starts a chat on each agent" test.
test('Settings → Maintenance: Reload, Restart, Repair and Rebuild each do their job; Rebuild only in a source checkout; main refuses a bad docs section', { timeout: 180000 }, async (t) => {
  const instance = await daemon(t);
  const home = await mkdtemp(path.join(os.tmpdir(), 'p9-maintenance-'));
  const opened = path.join(home, 'opened.txt'), built = path.join(home, 'built.txt'), browser = path.join(home, 'browser'), build = path.join(home, 'build');
  await writeFile(browser, '#!/bin/sh\nprintf "%s\\n" "$1" >> ' + opened + '\n');
  await writeFile(build, '#!/bin/sh\npwd >> ' + built + '\n');
  await chmod(browser, 0o755); await chmod(build, 0o755);
  const lines = async (file) => (await readFile(file, 'utf8').catch(() => '')).split('\n').filter(Boolean);
  const until = async (check, what) => {
    for (const end = Date.now() + 10000; !await check(); await new Promise((resolve) => setTimeout(resolve, 100))) if (Date.now() > end) throw new Error('timed out: ' + what);
  };
  const shown = (page) => page.locator('[data-slot="focus-switcher"]').waitFor({ timeout: 30000 });
  const launch = async (extra = {}) => {
    const env = { ...process.env, P9_NEXT: '1', P9_OPEN_URL: browser, P9_BUILD: build, ...extra }; delete env.ELECTRON_RUN_AS_NODE;
    const app = await _electron.launch({ args: [path.join(root, 'apps/desktop/start.cjs'), '--state', instance.state, '--user-data-dir=' + path.join(home, 'profile' + Object.keys(extra).length)], env, chromiumSandbox: true, timeout: 20000 });
    const proc = app.process();
    t.after(async () => { await Promise.race([app.close(), new Promise((resolve) => setTimeout(resolve, 15000))]); proc.kill(); });
    const page = await app.firstWindow();
    // A packaged build ignores P9_NEXT; its part drives main through the bridge only.
    if (extra.P9_PACKAGED) await page.waitForFunction(() => !!window.p9?.rebuild, null, { timeout: 30000 }); else await shown(page);
    return { app, page };
  };
  const ipc = (app, channel, ...args) => app.evaluate(({ ipcMain, BrowserWindow }, [channel, args]) => {
    const sender = BrowserWindow.getAllWindows()[0].webContents;
    return ipcMain._invokeHandlers.get(channel)({ sender, senderFrame: sender.mainFrame }, ...args).then(() => 'accepted', (error) => error.message);
  }, [channel, args]);

  const { app, page } = await launch();
  assert.equal(await page.evaluate(() => window.p9.source), true, 'a source checkout');
  await app.evaluate(({ dialog }) => { globalThis.asked = []; dialog.showMessageBox = async (_window, options) => { globalThis.asked.push(options.title); return { response: 0 }; }; });
  // Every guide section main allows is a heading in docs/guide.md, and main opens one.
  const allowed = JSON.parse(/GUIDE_SECTIONS = Object\.freeze\((\[[^\]]*\])\)/.exec(await readFile(path.join(root, 'apps/desktop/main.mjs'), 'utf8'))[1].replaceAll("'", '"'));
  const slugs = (await readFile(path.join(root, 'docs/guide.md'), 'utf8')).match(/^#{2,3} .*$/gm).map((h) => h.replace(/^#+ /, '').toLowerCase().replace(/[^\w\- ]/g, '').replaceAll(' ', '-'));
  assert.deepEqual(allowed.filter((s) => !slugs.includes(s)), [], 'every allowed section is a heading in docs/guide.md');
  assert.equal(await page.evaluate(() => window.p9.openDocs('maintenance').then(() => 'opened')), 'opened');
  await until(async () => (await lines(opened)).length === 1, 'the guide section opened');
  assert.deepEqual(await lines(opened), ['https://github.com/' + REPO + '/blob/main/docs/guide.md#maintenance']);
  // The page's own refusals: a section not in the guide's list, a second argument, arguments where none are taken.
  assert.deepEqual([await ipc(app, 'p9:open-docs', 'nope'), await ipc(app, 'p9:open-docs', 'https://evil.example/'), await ipc(app, 'p9:open-docs', 'maintenance', 'x'),
    await ipc(app, 'p9:open-docs', ['maintenance']), await ipc(app, 'p9:rebuild', 1), await ipc(app, 'p9:repair-service', 'x'), await ipc(app, 'p9:restart-service', {})],
  Array(7).fill('ipc-sender-refused'));
  assert.equal((await lines(opened)).length, 1, 'nothing more opened');

  const win = await settingsOpen(page), group = win.locator('[data-slot="settings-maintenance"]');
  await group.waitFor();
  const fix = (name) => group.getByRole('button', { name, exact: true });
  for (const name of ['Reload', 'Restart', 'Repair', 'Rebuild']) assert.equal(await fix(name).count(), 1, name + ' is in the group');
  await group.scrollIntoViewIfNeeded();
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT settings-maintenance ' + (await page.screenshot({ type: 'png' })).toString('base64'));
  // Restart and Repair ask first (Cancel here).
  await fix('Restart').click(); await fix('Repair').click();
  await until(() => app.evaluate(() => globalThis.asked.length === 2), 'two confirms');
  assert.deepEqual(await app.evaluate(() => globalThis.asked), ['Restart P9?', 'Repair P9?']);
  // Reload loads the window again; Rebuild runs the build in this checkout, then loads the window again.
  const reloads = async (go) => { await Promise.all([page.waitForEvent('load', { timeout: 20000 }), go()]); await shown(page); };
  await reloads(() => fix('Reload').click());
  await reloads(async () => (await settingsOpen(page)).locator('[data-slot="settings-maintenance"]').getByRole('button', { name: 'Rebuild', exact: true }).click());
  assert.deepEqual((await lines(built)).map((dir) => path.resolve(dir)), [path.resolve(root)]);

  // A packaged build: main refuses Rebuild.
  const packaged = await launch({ P9_PACKAGED: '1' });
  assert.equal(await packaged.page.evaluate(() => window.p9.source), false);
  assert.equal(await ipc(packaged.app, 'p9:rebuild'), 'ipc-sender-refused');
  assert.equal((await lines(built)).length, 1, 'nothing more built');
  console.log('PASS Maintenance: Restart and Repair ask, Reload and Rebuild load the window again, Rebuild only from source; bad docs sections refused');
});

// ST1, ST2: Settings → Bento's files against a real daemon: each row saves to settings.json (the old file kept as .bak), a
// refused value stays with the reason, Pick fills a path, and a restart reads them back. The rows' names, tips and Pick
// buttons on a stub: next-live-3's "the Settings window has the old six pages" test.
test('Settings → Bento files: rows save to settings.json and survive a restart; refused values stay with the reason (ST1, ST2)', { skip: process.platform === 'win32', timeout: 180000 }, async (t) => {
  const instance = await missionDaemon(t, true);
  const file = path.join(instance.directory, '.config', 'p9', 'settings.json'), notes = path.join(instance.directory, 'notes');
  const profile = path.join(await mkdtemp(path.join(os.tmpdir(), 'p9-mission-files-')), 'profile');
  let { app, page } = await launchOn(t, instance, profile);
  const NAMES = { primary: 'Main project folder (optional)', registry: 'Buttons, apps and pages file (optional)', scripts_root: /^Folder your buttons run in/, space: 'Extra sections file (optional)',
    page_schemes: /^Extra link types/, notes_roots: /^Notes folders/, waiting: 'Folder of items waiting on you (optional)' };
  let files;
  const box = (key) => files.getByRole('textbox', { name: NAMES[key] });
  const disk = async () => JSON.parse(await readFile(file, 'utf8'));
  const until = async (check, what) => {
    for (let i = 0; i < 100; i++) { if (await check()) return; await new Promise((resolve) => setTimeout(resolve, 100)); }
    throw new Error('timed out: ' + what);
  };
  const set = async (key, value) => { await box(key).fill(value); await box(key).blur(); };
  const bento = async () => {
    const win = await settingsOpen(page);
    await win.getByRole('button', { name: 'Bento', exact: true }).click();
    files = win.locator('[data-slot="bento-files"]');
    await files.waitFor({ timeout: 10000 });
  };
  await bento();
  assert.equal(await box('primary').inputValue(), MISSION_FILES.primary);
  assert.equal(await box('waiting').inputValue(), MISSION_FILES.waiting);

  // ST1: each row saves when it is left; the file is what parseSettings accepts.
  const above = path.dirname(instance.workspace);
  await set('scripts_root', above);
  await set('page_schemes', 'obsidian, zotero');
  await set('notes_roots', 'vault = ' + notes);
  const want = { ...MISSION_FILES, scripts_root: above, page_schemes: ['obsidian', 'zotero'], notes_roots: { vault: notes } };
  await until(async () => JSON.stringify(await disk()) === JSON.stringify(want), 'three rows saved');
  // A value the daemon refuses stays in its box with the reason under it, and the file is left alone.
  await set('scripts_root', 'relative/dir');
  await files.getByText(/^Not saved: /).waitFor({ timeout: 5000 });
  assert.equal(await box('scripts_root').inputValue(), 'relative/dir');
  assert.equal(await box('scripts_root').getAttribute('aria-invalid'), 'true');
  assert.deepEqual(await disk(), want);
  // ST2: the wizard's paths, by Pick and by typing.
  await app.evaluate(({ dialog }, filePaths) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths }); }, [path.join(instance.workspace, 'inbox')]);
  await files.getByRole('button', { name: 'Pick Folder of items waiting on you (optional)' }).click();
  await until(async () => (await disk()).waiting === 'inbox', 'waiting picked');
  await until(async () => await box('waiting').inputValue() === 'inbox', 'the box shows the pick');
  await set('primary', 'needs-you/AGENTS.md');
  await until(async () => (await disk()).primary === 'needs-you/AGENTS.md', 'primary typed');
  assert.deepEqual(JSON.parse(await readFile(file + '.bak', 'utf8')), { ...want, waiting: 'inbox' }, 'the file before the last save');
  // A good value clears the reason.
  await set('scripts_root', above);
  await until(async () => !(await files.getByText(/^Not saved: /).count()), 'the reason cleared');
  assert.equal(await box('scripts_root').getAttribute('aria-invalid'), null);
  const saved = { ...want, waiting: 'inbox', primary: 'needs-you/AGENTS.md' };
  assert.deepEqual(await disk(), saved);
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT settings-bento-files ' + (await page.screenshot({ type: 'png' })).toString('base64'));

  // A restart reads them back from the daemon's file.
  await Promise.race([app.close(), new Promise((resolve) => setTimeout(resolve, 15000))]);
  ({ app, page } = await launchOn(t, instance, profile));
  await bento();
  for (const [key, value] of Object.entries({ ...saved, page_schemes: 'obsidian, zotero', notes_roots: 'vault = ' + notes })) assert.equal(await box(key).inputValue(), value, key);
  // Emptying an optional row removes its key.
  await set('scripts_root', '');
  await until(async () => !('scripts_root' in await disk()), 'scripts_root removed');
  console.log('PASS Settings → Bento files: rows save and survive a restart, refused values stay with the reason');
});

const MISSION_FILES = { primary: 'AGENTS.md', registry: 'mission/registry.json', waiting: 'needs-you' };
const missionDaemon = (t, signedIn, args = []) => daemon(t, undefined, false, async ({ directory, workspace }) => {
  const file = path.join(directory, '.config', 'p9', 'settings.json');
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, JSON.stringify(MISSION_FILES));
  await mkdir(path.join(directory, 'notes'));
  await writeFile(path.join(workspace, 'AGENTS.md'), '# Top\n');
  await mkdir(path.join(workspace, 'mission')); await mkdir(path.join(workspace, 'needs-you')); await mkdir(path.join(workspace, 'inbox'));
  await writeFile(path.join(workspace, 'mission/registry.json'), '{"scripts":[],"apps":[],"pages":[]}');
  if (signedIn) { await mkdir(path.join(directory, '.claude'), { recursive: true }); await writeFile(path.join(directory, '.claude', '.credentials.json'), '{}'); }
  return { args: ['--acp-override', fake, ...args] };
});
const launchOn = async (t, instance, profile) => {
  const env = { ...process.env, P9_NEXT: '1' }; delete env.ELECTRON_RUN_AS_NODE;
  const app = await _electron.launch({ args: [path.join(root, 'apps/desktop/start.cjs'), '--state', instance.state, '--user-data-dir=' + profile], env, chromiumSandbox: true, timeout: 20000 });
  const proc = app.process();
  t.after(async () => { await Promise.race([app.close(), new Promise((resolve) => setTimeout(resolve, 15000))]); proc.kill(); });
  const page = await app.firstWindow();
  await page.locator('[data-slot="focus-switcher"]').waitFor({ timeout: 30000 });
  return { app, page };
};


