// settings-modes: the Settings window on /next in real Electron, where a stand-in bridge cannot show it: main's settings
// handler and file, main's File protection warning, the daemon's lock, the Bento Pick refusals. The old screen's tests
// went to /next here and in next-live (the mode a new chat starts in; Unrestricted taking a Codex chat out of Plan); the
// old loosened-mode and New chats start in tests are covered by next-live-2 "the Permission control is the agent's
// modes" and "Settings → Chat Focus sets each agent's New chats start in", and next-live "the Permission control offers
// the agent's modes". The old mid-turn queued mode was the old screen's: /next sends the mode with every message.
import test from 'node:test';
import assert from 'node:assert/strict';
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { _electron } from '@playwright/test';
import { daemon, http, authenticated, root, versionSeen } from './helpers.mjs';
import { REPO } from '../apps/server/anymouse.mjs';
import { AZURE, FIXTURE, OTHERS } from './azure-fixture.mjs';
// Phase 18 row 2: the Settings page. Threat model row 15 case 4 (the settings IPC refuses any other shape and leaves the
// file alone) plus each setting surviving an app restart; the agent lock goes through the real daemon.

const look = (on, roles = {}) => ({ on, size: 48, claude: null, codex: null, system: null, top: null, pane: null, ...roles });
const PETS = { chat: look(true), dev: look(false), mission: look(false) };
const SKIPPER = { system: 'skipper' }, DEFAULT_PETS = { chat: look(false, SKIPPER), dev: look(false, SKIPPER), mission: look(false, SKIPPER) };
const DOCS_URL = 'https://github.com/' + REPO + '/blob/main/docs/guide.md'; // main.mjs loads only inside Electron
const fake = path.join(root, 'test/fake-acp-agent.mjs');
const call = (instance, route, method = 'GET', body) => http({ socketPath: path.join(instance.state, 'daemon.sock'), route, method,
  headers: { ...authenticated(instance.credentials), ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
  body: body === undefined ? undefined : JSON.stringify(body) }).then((result) => JSON.parse(result.text));


// The /next window in real Electron: main's settings handler and the saved file are the same for any screen. Covered
// elsewhere on /next: every Settings page and its saves (next-live-2 "the Settings window has the old six pages"), Updates
// (next-live-2 "the Maintenance group"), Pets and petdex (next-live-2 "pets are off by default"), Anymouse (next-live-2
// "Anymouse in the top bar"). Close on send was the old bell window's: /next's bell opens the chat itself.
test('Settings on /next: refused shapes leave the file alone; zoom, focus modes and the agent lock survive a restart; saves at once all keep', { timeout: 120000 }, async (t) => {
  const instance = await daemon(t, undefined, false, async () => ({ args: ['--acp-override', fake] }));
  const home = await mkdtemp(path.join(os.tmpdir(), 'p9-settings-')), profile = path.join(home, 'profile');
  t.after(() => rm(home, { recursive: true, force: true }));
  const opened = path.join(home, 'opened.txt'), browser = path.join(home, 'browser'), file = path.join(profile, 'p9-settings.json');
  await writeFile(browser, '#!/bin/sh\nprintf "%s\\n" "$1" > ' + opened + '\n');
  await chmod(browser, 0o755);
  await mkdir(profile); await versionSeen(profile);
  const env = { ...process.env, P9_OPEN_URL: browser, P9_NEXT: '1' }; delete env.ELECTRON_RUN_AS_NODE;
  const launch = async () => {
    const app = await _electron.launch({ args: [path.join(root, 'apps/desktop/start.cjs'), '--state', instance.state, '--user-data-dir=' + profile], env, chromiumSandbox: true, timeout: 20000 });
    const proc = app.process();
    t.after(async () => { await Promise.race([app.close(), new Promise((resolve) => setTimeout(resolve, 15000))]); proc.kill(); });
    const page = await app.firstWindow();
    await page.locator('[data-slot="focus-switcher"]').waitFor({ timeout: 30000 });
    return { app, page };
  };
  const zoomOf = (app) => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.getZoomFactor());
  const settings = async (page) => {
    await page.getByRole('button', { name: 'Settings', exact: true }).first().click();
    const win = page.locator('[data-slot="settings-window"]');
    await win.waitFor({ timeout: 15000 });
    return { win, go: (name) => win.getByRole('navigation', { name: 'Settings pages' }).getByRole('button', { name }).click() };
  };

  let { app, page } = await launch();
  // A new profile starts with the bundled Skipper as its System pet; removed, it stays removed (below).
  assert.deepEqual(await page.evaluate(() => window.p9.listPets().then((l) => l.pets)), [{ name: 'skipper', displayName: 'Skipper' }]);
  assert.deepEqual((await page.evaluate(() => window.p9.getSettings())).pet, DEFAULT_PETS);
  await page.evaluate(() => window.p9.removePet('skipper'));
  // Case 4: the handler itself, called as the shell's own frame, refuses every other shape and writes nothing.
  const refused = await app.evaluate(async ({ ipcMain, BrowserWindow }, PETS) => {
    const sender = BrowserWindow.getAllWindows()[0].webContents, handler = ipcMain._invokeHandlers.get('p9:settings');
    const event = { sender, senderFrame: sender.mainFrame }, good = { zoom: 1, closeOnSend: false, focus: { chat: true, dev: true, mission: true }, pet: PETS, name: 'Sam', xfer: { fileMiB: 512, files: 20000, sendGiB: 4 } };
    const chat = (change) => ({ ...good, pet: { ...good.pet, chat: { ...good.pet.chat, ...change } } });
    const bad = [{ ...good, extra: 1 }, { ...good, zoom: '2' }, { ...good, zoom: 4 }, { ...good, zoom: 0.1 }, { ...good, zoom: NaN },
      { ...good, closeOnSend: 1 }, { ...good, focus: { chat: true, dev: true } }, { ...good, focus: { chat: false, dev: false, mission: false } },
      { ...good, focus: { chat: true, dev: true, mission: true, x: true } }, [good], null, { ...good, pet: '../x' }, { ...good, pet: 5 },
      { ...good, pet: null }, { ...good, pet: 'good-pet' }, { ...good, pet: { claude: null, codex: null, system: null } }, { ...good, pet: { ...good.pet, x: good.pet.chat } },
      { ...good, pet: { chat: good.pet.chat, dev: good.pet.dev } }, chat({ codex: '../x' }), chat({ x: null }), chat({ size: 23 }), chat({ size: 129 }), chat({ size: 48.5 }),
      chat({ on: 1 }), chat({ top: [0.5] }), chat({ top: [2, 0] }), chat({ pane: 'x' }), chat({ pane: [0.1, NaN] }), chat({ top: { 0: 0.1, 1: 0.1, length: 2 } }),
      { ...good, name: 'x'.repeat(41) }, { ...good, name: 'Sam\u0007' }, { ...good, name: 'Sam\u200b' }, { ...good, name: 7 }, { ...good, startLast: false }, (({ name, ...rest }) => rest)(good),
      // Send files' limits (item 23): whole numbers from 1 to each ceiling, all three.
      { ...good, xfer: { ...good.xfer, fileMiB: 0 } }, { ...good, xfer: { ...good.xfer, fileMiB: 65537 } }, { ...good, xfer: { ...good.xfer, files: 1.5 } },
      { ...good, xfer: { fileMiB: 512, files: 20000 } }, (({ xfer, ...rest }) => rest)(good)];
    const out = [];
    for (const value of bad) out.push(await handler(event, value).then(() => 'accepted', (error) => error.message));
    out.push(await handler(event, good, good).then(() => 'accepted', (error) => error.message));
    return out;
  }, PETS);
  assert.deepEqual(refused, [...Array(40).fill('settings-refused'), 'ipc-sender-refused']);
  await assert.rejects(readFile(file), { code: 'ENOENT' });

  let { win, go } = await settings(page);
  await win.locator('[data-slot="zoom-value"]').filter({ hasText: '100%' }).waitFor();
  await win.getByTitle('Zoom in').click(); await win.getByTitle('Zoom in').click();
  await win.locator('[data-slot="zoom-value"]').filter({ hasText: '120%' }).waitFor();
  const lock = win.getByRole('checkbox', { name: 'Agent lock', exact: true });
  assert.equal(await lock.isChecked(), false);
  await lock.click();
  await page.waitForFunction(() => document.querySelector('[role="checkbox"][aria-label="Agent lock"]')?.getAttribute('aria-checked') === 'true', null, { timeout: 10000 });
  assert.equal((await call(instance, '/agent-lock')).on, true);
  // The real docs page, through main's fixed opener.
  await win.getByRole('button', { name: 'P9 docs on GitHub' }).click();
  let url = '';
  for (let i = 0; i < 50 && !url; i++) { url = await readFile(opened, 'utf8').catch(() => ''); if (!url) await new Promise((r) => setTimeout(r, 100)); }
  assert.equal(url.trim(), DOCS_URL);
  await go('Bento');
  const bento = win.getByRole('checkbox', { name: 'Bento' });
  await bento.click();
  await page.waitForFunction(() => document.querySelector('[role="checkbox"][aria-label="Bento"]')?.getAttribute('aria-checked') === 'false', null, { timeout: 10000 });
  await go('Dev Focus');
  // The last focus mode left on cannot be turned off: main refuses all off, so the Chat box is disabled.
  const dev = win.getByRole('checkbox', { name: 'Dev Focus' });
  await dev.click();
  await page.waitForFunction(() => document.querySelector('[role="checkbox"][aria-label="Dev Focus"]')?.getAttribute('aria-checked') === 'false', null, { timeout: 10000 });
  await go('Chat Focus');
  const chat = win.getByRole('checkbox', { name: 'Chat Focus' });
  await page.waitForFunction(() => { const b = document.querySelector('[role="checkbox"][aria-label="Chat Focus"]'); return b?.disabled || b?.hasAttribute('data-disabled'); }, null, { timeout: 5000 });
  assert.equal(await chat.isChecked(), true);
  await go('Dev Focus'); await dev.click();
  await page.waitForFunction(() => document.querySelector('[role="checkbox"][aria-label="Dev Focus"]')?.getAttribute('aria-checked') === 'true', null, { timeout: 10000 });
  assert.equal(await zoomOf(app), 1.2);
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT next-settings-real ' + (await page.screenshot()).toString('base64'));
  await page.keyboard.press('Escape');
  assert.deepEqual(await page.locator('[data-slot="focus-switcher"] button').allInnerTexts().then((l) => l.map((x) => x.trim())), ['Chat', 'Dev'], 'Bento off: its focus is gone');

  await app.close();
  ({ app, page } = await launch());
  assert.equal(await zoomOf(app), 1.2);
  ({ win, go } = await settings(page));
  await win.locator('[data-slot="zoom-value"]').filter({ hasText: '120%' }).waitFor();
  assert.equal(await win.getByRole('checkbox', { name: 'Agent lock', exact: true }).isChecked(), true);
  // The name is the account's (main.mjs accountName), so the test reads it back rather than guessing it.
  const kept = JSON.parse(await readFile(file, 'utf8'));
  assert.match(kept.name, /^[^\p{Cc}\p{Cf}]{0,40}$/u);
  assert.deepEqual({ zoom: kept.zoom, closeOnSend: kept.closeOnSend, focus: kept.focus, pet: kept.pet, xfer: kept.xfer },
    { zoom: 1.2, closeOnSend: false, focus: { chat: true, dev: true, mission: false, bento: false }, pet: DEFAULT_PETS, xfer: { fileMiB: 512, files: 20000, sendGiB: 4 } });
  assert.deepEqual(await page.evaluate(() => window.p9.listPets().then((l) => l.pets)), [], 'a removed Skipper is not put back');
  // Phase 18 review: saves in flight together (Ctrl = held down) all succeed, and the file ends on the last one.
  const saves = await page.evaluate((pet) => Promise.allSettled(Array.from({ length: 20 }, (_, i) =>
    window.p9.setSettings({ zoom: 1 + (i + 1) / 100, closeOnSend: true, focus: { chat: true, dev: true, mission: false }, pet, name: '', xfer: { fileMiB: 512, files: 20000, sendGiB: 4 } }))), PETS);
  assert.deepEqual(saves.map((s) => s.status), Array(20).fill('fulfilled'));
  assert.equal(JSON.parse(await readFile(file, 'utf8')).zoom, 1.2);
  assert.equal(await zoomOf(app), 1.2);
  console.log('PASS settings on /next: 41 bad IPC shapes refused, nothing written; zoom 1.2, Bento off, agent lock via the daemon, docs; all kept after a restart; 20 saves at once all kept in order');
});

// The /next window in real Electron: File protection goes through main's native warning and both settings live in the
// daemon, which next-live-2's Security test stands in for with a bridge. Open chats following Unrestricted on and off:
// next-live "Unrestricted mode moves the open chats to the loosest mode and back".
test('Security settings on /next: Unrestricted asks once through main\'s File protection warning, Keep changes nothing, Turn off frees all and new chats start loosened; off puts the defaults back; with protection already off it asks itself (threat model row 66)', { timeout: 120000 }, async (t) => {
  const instance = await daemon(t, undefined, false, async () => ({ args: ['--acp-override', fake] }));
  const home = await mkdtemp(path.join(os.tmpdir(), 'p9-sec-')), profile = path.join(home, 'profile');
  t.after(() => rm(home, { recursive: true, force: true }));
  await mkdir(profile); await versionSeen(profile);
  const env = { ...process.env, P9_NEXT: '1' }; delete env.ELECTRON_RUN_AS_NODE;
  const app = await _electron.launch({ args: [path.join(root, 'apps/desktop/start.cjs'), '--state', instance.state, '--user-data-dir=' + profile], env, chromiumSandbox: true, timeout: 20000 });
  const proc = app.process();
  t.after(async () => { await Promise.race([app.close(), new Promise((resolve) => setTimeout(resolve, 15000))]); proc.kill(); });
  const page = await app.firstWindow();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  // main's native warning, answered by the test (file-protection.test.mjs does the same).
  const answers = (list) => app.evaluate(({ dialog }, list) => {
    globalThis.asked = [];
    dialog.showMessageBox = async (_window, options) => { globalThis.asked.push(options.title); return { response: list.shift() ?? 0 }; };
  }, list);
  const asked = () => app.evaluate(() => globalThis.asked);
  const NAMES = ['Agent lock', 'File protection', 'Warn before Full access and Bypass permissions', 'Unrestricted mode'];
  const boxes = () => page.evaluate((names) => names.map((n) => document.querySelector(`[data-slot="settings-security"] [role="checkbox"][aria-label="${n}"]`)?.getAttribute('aria-checked') === 'true'), NAMES);
  const settled = (want) => page.waitForFunction(([names, want]) => JSON.stringify(names.map((n) => { const b = document.querySelector(`[data-slot="settings-security"] [role="checkbox"][aria-label="${n}"]`);
    return b && !b.hasAttribute('data-disabled') && b.getAttribute('aria-checked') === 'true'; })) === JSON.stringify(want), [NAMES, want], { timeout: 10000 });
  const click = (name) => page.locator('[data-slot="settings-security"]').getByRole('checkbox', { name, exact: true }).click();
  const daemonSide = async () => [(await call(instance, '/agent-lock')).on, (await call(instance, '/file-protection')).on];
  const local = () => page.evaluate(() => ['p9-mode-ok:Full access', 'p9-mode-ok:Bypass permissions', 'p9-mode-default:codex', 'p9-mode-default:claude'].map((k) => localStorage.getItem(k)));
  await page.locator('[data-slot="focus-switcher"]').waitFor({ timeout: 30000 });
  await page.getByRole('button', { name: 'Settings', exact: true }).first().click();
  await settled([false, true, true, false]);
  assert.equal(await page.locator('[data-slot="settings-security"] [role="checkbox"][aria-label="Ask before opening agent links"]').getAttribute('aria-checked'), 'true', 'agent links ask by default');
  // Unrestricted mode with the lock on: "Keep protection on" changes nothing at all.
  await click(NAMES[0]); await settled([true, true, true, false]);
  await answers([0]);
  await click(NAMES[3]); await settled([true, true, true, false]);
  assert.deepEqual([await asked(), await daemonSide(), await local()], [['Turn off file protection?'], [true, true], [null, null, null, null]]);
  // "Turn off protection": every restriction off, and new chats start in Full access and Bypass permissions.
  await answers([1]);
  await click(NAMES[3]); await settled([false, false, false, true]);
  assert.deepEqual([(await asked()).length, await daemonSide(), await local()], [1, [false, false], ['1', '1', 'Full access', 'Bypass permissions']]);
  if (!process.env.GITHUB_ACTIONS) { await page.waitForTimeout(400); console.log('P9_SHOT next-security-unrestricted ' + (await page.screenshot()).toString('base64')); }
  // Off: protection back on without asking, the warnings on, new chats in the agents' own modes; the lock stays off.
  await answers([]);
  await page.evaluate(() => localStorage.setItem('p9-link-ok', '1')); // "don't ask again" was pressed meanwhile
  await click(NAMES[3]); await settled([false, true, true, false]);
  assert.deepEqual([await asked(), await daemonSide(), await local()], [[], [false, true], [null, null, null, null]]);
  assert.equal(await page.evaluate(() => localStorage.getItem('p9-link-ok')), null, 'off asks before agent links again');
  // Protection already off: no native warning comes, so Unrestricted asks once itself; Cancel changes nothing.
  await answers([1]); await click(NAMES[1]); await settled([false, false, true, false]);
  // The page's confirm() is answered in the page: Playwright's dialog events in this Electron window are not reliable.
  await page.evaluate(() => { window.__confirms = []; window.confirm = (text) => { window.__confirms.push(text); return false; }; });
  await click(NAMES[3]); await settled([false, false, true, false]);
  const confirms = await page.evaluate(() => window.__confirms);
  assert.equal(confirms.length, 1); assert.match(confirms[0], /^Turn on Unrestricted mode\?/);
  assert.deepEqual([(await asked()).length, await daemonSide(), await local()], [1, [false, false], [null, null, null, null]]);
  assert.deepEqual(errors, []);
});

// BL6 on /next: Settings → Bento's Pick refuses the workspace folder itself and a folder outside, each with its own words, and
// keeps the path. The old wizard's Mission files step has no /next counterpart.
test('Pick on /next: the workspace folder itself and a folder outside get their own refusals in Settings → Bento (BL6)', { skip: process.platform === 'win32', timeout: 120000 }, async (t) => {
  const instance = await missionDaemon(t, true);
  const home = await mkdtemp(path.join(os.tmpdir(), 'p9-pick-')), profile = path.join(home, 'profile');
  t.after(() => rm(home, { recursive: true, force: true }));
  await mkdir(profile); await versionSeen(profile);
  const { app, page } = await launchOn(t, instance, profile);
  await page.getByRole('button', { name: 'Settings', exact: true }).first().click();
  const win = page.locator('[data-slot="settings-window"]');
  await win.getByRole('navigation', { name: 'Settings pages' }).getByRole('button', { name: 'Bento' }).click();
  const NAME = 'Folder of items waiting on you (optional)';
  const field = win.locator('[data-slot="bento-files"]').getByRole('textbox', { name: NAME });
  await field.waitFor({ timeout: 10000 });
  assert.equal(await field.inputValue(), 'needs-you');
  for (const [pick, text] of [[instance.workspace, 'That is the workspace folder itself. Pick a file or folder inside it.'], [instance.directory, 'That is outside the workspace.']]) {
    await pickNext(app, [pick]);
    await win.getByRole('button', { name: 'Pick ' + NAME }).click();
    await page.locator('[data-slot="toast"]').filter({ hasText: text }).first().waitFor({ timeout: 5000 });
  }
  assert.equal(await field.inputValue(), 'needs-you', 'a refused pick keeps the path');
  assert.equal(JSON.parse(await readFile(path.join(instance.directory, '.config', 'p9', 'settings.json'), 'utf8')).waiting, 'needs-you');
  if (!process.env.GITHUB_ACTIONS) { await page.waitForTimeout(400); console.log('P9_SHOT next-bento-pick-refused ' + (await page.screenshot()).toString('base64')); }
});

const MISSION_FILES = { primary: 'AGENTS.md', registry: 'mission/registry.json', waiting: 'needs-you' };
const missionDaemon = (t, signedIn, args = []) => daemon(t, undefined, false, async ({ directory, workspace }) => {
  const file = path.join(directory, '.config', 'p9', 'settings.json');
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, JSON.stringify(MISSION_FILES));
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
const pickNext = (app, filePaths) => app.evaluate(({ dialog }, filePaths) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths }); }, filePaths);


