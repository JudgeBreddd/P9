import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile, chmod, readdir, stat, utimes, symlink, link, copyFile, rm, realpath } from 'node:fs/promises';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { _electron } from '@playwright/test';
import { root, daemon, http, authenticated, ledgerPath } from './helpers.mjs';
import { sddl, userSid } from './win-acl.mjs';
import { editorFor } from './editor-fixture.mjs';
import { startEditorHost, stopEditorHost, hostWritable, openInCode, EDITOR_DIR, EDITOR_COMMIT } from '../apps/desktop/editor-host.mjs';
import { SLICE } from '../apps/server/process-tree.mjs';

const host = process.env.P9_EDITOR_HOST ?? path.join(EDITOR_DIR, 'codium-server');
const win = process.platform === 'win32';
const skip = !['linux', 'win32'].includes(process.platform) || !existsSync(host) ? 'needs the editor host at ' + host : false;
// Windows: remote URIs carry C:\x as /C:/x. Folder links are junctions (symlinks need Developer Mode or admin).
const uriPath = file => (win ? '/' + file.replaceAll('\\', '/') : file);
const folderLink = (target, link) => symlink(target, link, win ? 'junction' : undefined);
// A stand-in Windows host: the layout editor-host.mjs runs (node.exe, out\server-main.js), with a script that records its
// pid and args and never prints the listening line.
async function fakeWindowsHost(prefix) {
  const dir = await mkdtemp(path.join(os.tmpdir(), prefix));
  await mkdir(path.join(dir, 'out'));
  await writeFile(path.join(dir, 'product.json'), JSON.stringify({ commit: EDITOR_COMMIT }));
  await link(process.execPath, path.join(dir, 'node.exe')).catch(() => copyFile(process.execPath, path.join(dir, 'node.exe')));
  await writeFile(path.join(dir, 'out', 'server-main.js'), "const fs = require('fs'), path = require('path');\n"
    + "fs.writeFileSync(path.join(__dirname, '..', 'args'), process.argv.slice(2).join('\\n'));\n"
    + "fs.writeFileSync(path.join(__dirname, '..', 'pid'), String(process.pid));\nsetTimeout(() => {}, 60000);\n");
  return dir;
}
const alive = pid => { try { process.kill(pid, 0); return true; } catch { return false; } };
const evidence = process.env.P9_EVIDENCE;
const editorScopes = () => spawnSync('systemctl', ['--user', 'list-units', '--no-legend', '--plain', 'p9-editor-host-*.scope'], { encoding: 'utf8' }).stdout.split('\n').map(line => line.split(' ')[0]).filter(Boolean);
async function inotifyWatches(cgroup) {
  let count = 0;
  for (const pid of (await readFile(cgroup + '/cgroup.procs', 'utf8')).split('\n').filter(Boolean))
    for (const fd of await readdir('/proc/' + pid + '/fdinfo').catch(() => [])) count += ((await readFile('/proc/' + pid + '/fdinfo/' + fd, 'utf8').catch(() => '')).match(/^inotify wd:/gm) ?? []).length;
  return count;
}
const stage = name => process.env.P9_TRACE && console.error('stage', Math.round(performance.now()), name);

// The editor's own cancellation (an operation it dropped because a newer one replaced it): VS Code does not count it as an
// error (its isCancellationError: name and message both 'Canceled'), so neither do these tests. Anything else still fails them.
const canceled = error => error?.name === 'Canceled' && error.message === 'Canceled';

test('Phase 8: the editor host binds loopback only', { skip }, async () => {
  await assert.rejects(startEditorHost({ address: '0.0.0.0' }), /editor-host-loopback-only/);
});

test('Phase 8: a host that never starts is stopped, and its token file is owner-only', { skip: process.platform !== 'linux' }, async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'p9-fake-host-')), data = path.join(dir, 'data');
  await mkdir(path.join(dir, 'bin'));
  await writeFile(path.join(dir, 'product.json'), JSON.stringify({ commit: EDITOR_COMMIT }));
  await writeFile(path.join(dir, 'bin', 'codium-server'), '#!/bin/sh\nprintf "%s\\n" "$@" > ' + path.join(dir, 'args') + '\nsleep 60\n');
  await chmod(path.join(dir, 'bin', 'codium-server'), 0o755);
  await mkdir(data, { mode: 0o755 });
  await writeFile(path.join(data, 'connection-token'), 'old', { mode: 0o644 });
  const unit = 'p9-editor-host-test-' + process.pid;
  await assert.rejects(startEditorHost({ host: dir, data, unit, timeout: 1500 }), /editor-host-timeout/);
  assert.notEqual(spawnSync('systemctl', ['--user', 'is-active', unit + '.scope'], { encoding: 'utf8' }).stdout.trim(), 'active');
  assert.equal((await stat(data)).mode & 0o777, 0o700);
  assert.equal((await stat(path.join(data, 'connection-token'))).mode & 0o777, 0o600);

  // Every state folder the host writes (settings, extensions, workspaceStorage) sits inside the owner-only data folder,
  // which is the only non-workspace path the dev view lets writes through.
  const args = (await readFile(path.join(dir, 'args'), 'utf8')).split('\n');
  for (const flag of ['--user-data-dir', '--server-data-dir', '--extensions-dir']) assert.ok(args[args.indexOf(flag) + 1]?.startsWith(data + '/'), flag);
});

test('Phase 8: a quit while the host starts kills it, scope or not', { skip: process.platform !== 'linux' }, async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'p9-quit-host-'));
  await mkdir(path.join(dir, 'bin'));
  await writeFile(path.join(dir, 'product.json'), JSON.stringify({ commit: EDITOR_COMMIT }));
  await writeFile(path.join(dir, 'bin', 'codium-server'), '#!' + process.execPath + '\nsetTimeout(() => {}, 60000);\n');
  await chmod(path.join(dir, 'bin', 'codium-server'), 0o755);
  const unit = 'p9-editor-host-quit-' + process.pid;
  for (const delay of [0, 50, 300]) {
    // Checked right after the quit, as the app would leave it: Electron exits then, so the start timeout's own cleanup never runs.
    const quit = new AbortController(), started = startEditorHost({ host: dir, data: path.join(dir, 'data'), unit, timeout: 3000, signal: quit.signal });
    started.catch(() => {});
    await new Promise(resolve => setTimeout(resolve, delay));
    stopEditorHost(unit); quit.abort();
    await new Promise(resolve => setTimeout(resolve, 500));
    const left = spawnSync('systemctl', ['--user', 'is-active', unit + '.scope'], { encoding: 'utf8' }).stdout.trim() === 'active';
    await assert.rejects(started);
    spawnSync('systemctl', ['--user', 'reset-failed', unit + '.scope']);
    assert.equal(left, false, 'host scope still running after a quit at ' + delay + ' ms');
  }
});

test('Phase 8 (Windows): a host that never starts is stopped, and its data folder and token file are user-only', { skip: !win }, async () => {
  const dir = await fakeWindowsHost('p9-fake-host-'), data = path.join(dir, 'data'), sid = userSid();
  // A data folder and token left looser by something else: Everyone may read both.
  await mkdir(data);
  await writeFile(path.join(data, 'connection-token'), 'old');
  spawnSync('icacls', [data, '/grant', '*S-1-1-0:(OI)(CI)R'], { stdio: 'ignore' });
  assert.match(sddl(data), /;WD\)/);
  const unit = 'p9-editor-host-test-' + process.pid;
  await assert.rejects(startEditorHost({ host: dir, data, unit, timeout: 3000 }), /editor-host-timeout/);
  const pid = Number(await readFile(path.join(dir, 'pid'), 'utf8'));
  // Windows ends a job's processes just after its owner exits (stopEditorHost waits for the owner): allow 1 s.
  for (let waited = 0; alive(pid) && waited < 1000; waited += 10) await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(alive(pid), false, 'fake host ' + pid + ' still running 1 s after the stop');
  assert.equal(sddl(data).replace(/^O:.*?D:[A-Z]*/, ''), '(A;OICI;FA;;;' + sid + ')');
  assert.equal(sddl(path.join(data, 'connection-token')).replace(/^O:.*?D:[A-Z]*/, ''), '(A;;FA;;;' + sid + ')');
  assert.notEqual(await readFile(path.join(data, 'connection-token'), 'utf8'), 'old');
  const args = (await readFile(path.join(dir, 'args'), 'utf8')).split('\n');
  for (const flag of ['--user-data-dir', '--server-data-dir', '--extensions-dir']) assert.ok(args[args.indexOf(flag) + 1]?.startsWith(data + path.sep), flag);
});

test('Phase 8 (Windows): a quit while the host starts kills it', { skip: !win }, async () => {
  const dir = await fakeWindowsHost('p9-quit-host-'), unit = 'p9-editor-host-quit-' + process.pid;
  for (const delay of [0, 50, 300, 1500]) {
    await rm(path.join(dir, 'pid'), { force: true });
    const quit = new AbortController(), started = startEditorHost({ host: dir, data: path.join(dir, 'data'), unit, timeout: 5000, signal: quit.signal });
    started.catch(() => {});
    await new Promise(resolve => setTimeout(resolve, delay));
    stopEditorHost(unit); quit.abort();
    await assert.rejects(started);
    await new Promise(resolve => setTimeout(resolve, 1500)); // a host that was still starting would have written its pid by now
    const pid = existsSync(path.join(dir, 'pid')) ? Number(await readFile(path.join(dir, 'pid'), 'utf8')) : null;
    assert.equal(pid !== null && alive(pid), false, 'host ' + pid + ' still running after a quit at ' + delay + ' ms');
  }
});

test('Phase 8: unguarded host-folder writes take only plain files inside it', async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'p9-host-path-')), data = path.join(dir, 'data'), workspace = path.join(dir, 'ws');
  await mkdir(path.join(data, 'sub'), { recursive: true }); await mkdir(workspace);
  await writeFile(path.join(workspace, 'a.txt'), 'x'); await writeFile(path.join(data, 'plain.json'), '{}');
  // Windows without Developer Mode cannot make file symlinks; the hardlink and junction cases still run.
  const fileLinks = await symlink(path.join(workspace, 'a.txt'), path.join(data, 'sym.txt')).then(() => true, error => { if (!win) throw error; t.diagnostic('file symlink case not run: ' + error.code); return false; });
  await link(path.join(workspace, 'a.txt'), path.join(data, 'hard.txt'));
  await folderLink(workspace, path.join(data, 'dirlink'));
  assert.equal(await hostWritable(data, path.join(data, 'plain.json')), true);
  assert.equal(await hostWritable(data, path.join(data, 'sub', 'new.json')), true);
  for (const name of [...(fileLinks ? ['sym.txt'] : []), 'hard.txt', 'dirlink/a.txt', 'dirlink/new.txt', 'missing/new.txt']) assert.equal(await hostWritable(data, path.join(data, name)), false, name);
  assert.equal(await hostWritable(data, path.join(workspace, 'a.txt')), false);
  assert.equal(await hostWritable(data, 'relative.json'), false);
  // Rename, delete and mkdir act on the link itself, so a symlinked last name is fine; a path through a linked folder is not.
  for (const name of [...(fileLinks ? ['sym.txt'] : []), 'dirlink', 'sub/new']) assert.equal(await hostWritable(data, path.join(data, name), 'name'), true, name);
  for (const name of ['dirlink/a.txt', 'dirlink/sub']) assert.equal(await hostWritable(data, path.join(data, name), 'name'), false, name);
});

test('Phase 8: the host stops on quit even when systemctl fails', { skip: process.platform !== 'linux' }, async () => {
  const unit = 'p9-editor-host-nosystemctl-' + process.pid, bin = await mkdtemp(path.join(os.tmpdir(), 'p9-no-systemctl-'));
  // In the slice the real host starts in: the last-resort cgroup kill looks there, and only there.
  const host = spawn('systemd-run', ['--user', '--scope', '--quiet', '--collect', '--slice=' + SLICE, '--unit=' + unit, 'sleep', '60'], { stdio: 'ignore' });
  await new Promise(resolve => setTimeout(resolve, 1000));
  const state = () => spawnSync('systemctl', ['--user', 'is-active', unit + '.scope'], { encoding: 'utf8' }).stdout.trim();
  assert.equal(state(), 'active');
  await writeFile(path.join(bin, 'systemctl'), '#!/bin/sh\nexit 1\n');
  await chmod(path.join(bin, 'systemctl'), 0o755);
  const saved = process.env.PATH;
  process.env.PATH = bin + ':' + saved;
  let stopped;
  try { stopped = stopEditorHost(unit); } finally { process.env.PATH = saved; }
  if (state() === 'active') { host.kill('SIGKILL'); spawnSync('systemctl', ['--user', 'stop', unit + '.scope']); }
  assert.equal(stopped, true);
  assert.notEqual(state(), 'active');
});

test('Phase 8: Open in VS Code stays inside the real workspace', { skip: !['linux', 'win32'].includes(process.platform) }, async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'p9-open-')), workspace = path.join(dir, 'ws'), outside = path.join(dir, 'outside');
  await mkdir(workspace); await mkdir(outside);
  await writeFile(path.join(outside, 'secret.txt'), 'x');
  // On Windows "notes:12" is stream 12 of a file named notes; any stream name is refused there.
  await writeFile(path.join(workspace, 'notes:12'), 'x');
  if (win) await writeFile(path.join(workspace, 'notes.txt:side'), 'x');
  await folderLink(outside, path.join(workspace, 'linked'));
  const code = win ? path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'where.exe') : '/bin/true', reason = 'test';
  assert.deepEqual(await openInCode({ workspace, name: 'linked/secret.txt', line: 1, reason, code }), { ok: false, error: 'request-refused' });
  assert.deepEqual(await openInCode({ workspace, name: 'notes:12', line: 1, reason, code }), { ok: false, error: 'request-refused' });
  if (win) assert.deepEqual(await openInCode({ workspace, name: 'notes.txt:side', line: 1, reason, code }), { ok: false, error: 'request-refused' });
  assert.deepEqual(await openInCode({ workspace, name: 'missing.txt', line: 1, reason, code }), { ok: false, error: 'request-refused' });
});

test('Phase 8: Dev Focus edits real files through the guarded save', { skip, timeout: 240000 }, async t => {
  const instance = await daemon(t);
  const home = await mkdtemp(path.join(os.tmpdir(), 'p9-dev-home-'));
  const profile = path.join(home, 'profile'), fakeCode = path.join(home, win ? 'code.exe' : 'code'), opened = path.join(home, 'opened.txt');
  // Where the app keeps the editor host's data and its state: %LOCALAPPDATA%\P9 on Windows (pointed at home here).
  const hostData = win ? path.join(home, 'P9', 'editor') : path.join(home, '.local', 'share', 'p9', 'editor');
  const openLog = win ? path.join(home, 'P9', 'state', 'open-in-vscode.jsonl') : path.join(home, '.local', 'state', 'p9', 'open-in-vscode.jsonl');
  const homeEnv = win ? { LOCALAPPDATA: home } : { HOME: home };
  await writeFile(path.join(instance.workspace, 'sample.ts'), 'const count: number = "not a number";\nexport { count };\n');
  await writeFile(path.join(instance.workspace, 'race.txt'), 'disk version 1\n');
  await writeFile(path.join(instance.workspace, 'plain.txt'), 'before\n');
  await writeFile(path.join(instance.workspace, 'sneaky.txt'), 'disk version 1\n');
  if (win) {
    // A real exe (openInCode spawns without a shell), built with the C# compiler in .NET Framework 4, which Windows ships.
    const source = path.join(home, 'code.cs');
    await writeFile(source, 'class C { static void Main(string[] a) { System.IO.File.WriteAllText(System.AppDomain.CurrentDomain.BaseDirectory + "opened.txt", string.Join("\\n", a) + "\\n"); } }');
    const csc = spawnSync(path.join(process.env.SystemRoot ?? 'C:\\Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe'), ['/nologo', '/out:' + fakeCode, source], { encoding: 'utf8' });
    assert.equal(csc.status, 0, csc.stdout);
  } else {
    await writeFile(fakeCode, '#!/bin/sh\nprintf "%s\\n" "$@" > ' + opened + '\n');
    await chmod(fakeCode, 0o755);
  }
  // Phase 15: a dependency folder as big as a real one (the OOM was one inotify watch per folder) next to a few plain folders.
  for (let i = 0; i < 300; i++) await mkdir(path.join(instance.workspace, 'node_modules', 'pkg' + i, 'lib'), { recursive: true });
  for (const plain of ['src', 'docs', 'notes']) await mkdir(path.join(instance.workspace, plain), { recursive: true });
  // Phase 15: the Python debugger, installed the way a user would, from Open VSX (the host's own gallery) into the
  // editor host's extensions folder. ponytail: downloads about 10 MB each run; a cached .vsix if the gate must run offline.
  await writeFile(path.join(instance.workspace, 'debug_me.py'), 'total = 0\nfor n in range(1, 5):\n    total += n\nprint(total)\n');
  // ponytail: downloads debugpy (and ms-python.python, vscode-python-envs) from Open VSX every run, so this test needs the network; vendor the VSIX if gate runs go offline.
  const [installer, ...installerArgs] = win ? [path.join(host, 'node.exe'), path.join(host, 'out', 'server-main.js')] : [path.join(host, 'bin', 'codium-server')];
  const installed = spawnSync(installer, [...installerArgs, '--install-extension', 'ms-python.debugpy@2026.6.0',
    '--extensions-dir', path.join(hostData, 'extensions')], { encoding: 'utf8', env: { ...process.env, ...homeEnv }, timeout: 120000 });
  assert.match(installed.stdout, /'ms-python\.debugpy' v2026\.6\.0 was successfully installed/, installed.stderr);
  const hostsBefore = new Set(win ? [] : editorScopes());
  const env = { ...process.env, ...homeEnv, P9_EDITOR_HOST: host, P9_CODE: fakeCode, P9_NEXT: '1' }; delete env.ELECTRON_RUN_AS_NODE;
  const app = await _electron.launch({ args: [path.join(root, 'apps/desktop/start.cjs'), '--state', instance.state, '--user-data-dir=' + profile], env, chromiumSandbox: true, timeout: 20000 });
  const proc = app.process();
  t.after(async () => { await Promise.race([app.close(), new Promise(resolve => setTimeout(resolve, 15000))]); proc.kill(); });
  stage('const shell = await app.firstW'); const shell = await app.firstWindow();
  const focusDev = shell.getByRole('group', { name: 'Focus mode' }).getByRole('button', { name: 'Dev' });
  await focusDev.waitFor({ timeout: 60000 });
  const devWindow = app.waitForEvent('window', { predicate: page => page.url().startsWith('p9://dev/'), timeout: 60000 });
  await focusDev.click();
  stage('const dev = await devWindow;'); const dev = await devWindow;
  const errors = []; dev.on('pageerror', error => canceled(error) || errors.push(error.stack ?? error.message)); // the stack names where it came from
  await dev.waitForFunction(() => window.devFocusReady || document.querySelector('#status')?.textContent, null, { timeout: 120000 });
  assert.equal(await dev.locator('#status').textContent(), '');
  // The editor follows /next's theme: one picked in Settings → General → Theme gives it the theme's id and colours, and P9
  // gives back P9's.
  const editorBg = () => dev.evaluate(() => getComputedStyle(document.querySelector('.monaco-workbench')).getPropertyValue('--vscode-editor-background').trim());
  await dev.waitForFunction(() => document.querySelector('.monaco-workbench') && !document.documentElement.dataset.look, null, { timeout: 30000 });
  const p9Bg = await editorBg();
  const theme = async (name, id) => {
    // Dev Focus's sidebar may be shut: Settings opens from the Command list (Ctrl+K), there in every focus.
    await shell.keyboard.press('Control+k');
    await shell.getByRole('dialog').locator('input').fill('Settings');
    await shell.getByRole('option', { name: 'Settings', exact: true }).click();
    await shell.locator('[data-slot="settings-window"]').getByRole('button', { name: 'Theme' }).click();
    await shell.getByRole('menuitemradio', { name }).click();
    await shell.keyboard.press('Escape');
    await dev.waitForFunction(id => (document.documentElement.dataset.look ?? '') === id, id, { timeout: 20000 });
  };
  await theme('Midnight', 'midnight');
  await dev.waitForFunction(bg => getComputedStyle(document.querySelector('.monaco-workbench')).getPropertyValue('--vscode-editor-background').trim() !== bg, p9Bg, { timeout: 20000 });
  if (process.env.CI !== 'true') console.log('P9_SHOT dev-theme ' + (await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].capturePage()).toPNG().toString('base64'))));
  await theme('P9', '');
  await dev.waitForFunction(bg => getComputedStyle(document.querySelector('.monaco-workbench')).getPropertyValue('--vscode-editor-background').trim() === bg, p9Bg, { timeout: 20000 });
  stage('const config = await dev.evalu'); // The view sits over /next's Dev area, kept clear of the floating cards. (That a
  // dialog hides it and leaving Dev takes it down: next-live-2 '/next in the desktop app reads the real daemon…' and
  // next-live-3 '/next: Dev Focus lays the editor view over its area, steps aside under a dialog…'.)
  const devBounds = () => app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0], v = w.contentView.children.find(c => c.webContents?.getURL().startsWith('p9://dev/'));
    return { bounds: v.getBounds(), visible: v.getVisible(), zoom: w.webContents.getZoomFactor() }; });
  await shell.locator('[data-slot="dev-area"]').waitFor();
  let view = await devBounds();
  for (let i = 0; i < 75 && !view.visible; i++) { await new Promise(resolve => setTimeout(resolve, 200)); view = await devBounds(); }
  const area = await shell.evaluate(() => {
    const r = document.querySelector('[data-slot="dev-area"]').getBoundingClientRect(), cards = document.querySelector('[data-slot="right-panel-column"]')?.getBoundingClientRect();
    const right = cards?.width && cards.left < r.right ? Math.min(r.right, cards.left - 8) : r.right;
    return { x: Math.round(r.x), y: Math.round(r.y), width: Math.round(right - r.x), height: Math.round(r.height) };
  });
  assert.equal(view.visible, true, 'the editor view is shown');
  for (const k of ['x', 'y', 'width', 'height']) assert.ok(Math.abs(view.bounds[k] - Math.round(area[k] * view.zoom)) <= 1, `the view lies over the Dev area (${k}): ${JSON.stringify({ view, area })}`);
  stage('config'); const config = await dev.evaluate(() => window.p9dev.config());
  assert.equal(config.workspace, instance.workspace);
  stage('// watcher excludes'); // The watcher runs (plain folders watched) but skips the 600 node_modules folders.
  // ponytail: Linux only (inotify watches per cgroup); Windows has no per-folder watch to count.
  if (!win) {
    const hostUnit = editorScopes().find(unit => !hostsBefore.has(unit));
    const cgroup = '/sys/fs/cgroup' + spawnSync('systemctl', ['--user', 'show', hostUnit, '-p', 'ControlGroup', '--value'], { encoding: 'utf8' }).stdout.trim();
    let watches = 0;
    for (let i = 0; i < 60 && watches < 4; i++) { await new Promise(resolve => setTimeout(resolve, 500)); watches = await inotifyWatches(cgroup); }
    assert.ok(watches >= 4 && watches < 100, 'editor host inotify watches: ' + watches);
  }
  // The REH answers only with the token, and only on loopback.
  const origin = 'http://127.0.0.1:' + config.port;
  const resource = origin + '/vscode-remote-resource?path=' + encodeURIComponent(uriPath(path.join(instance.workspace, 'plain.txt')));
  assert.equal((await fetch(resource)).status, 403);
  assert.equal((await fetch(resource + '&tkn=' + 'f'.repeat(64))).status, 403);
  assert.equal(await (await fetch(resource + '&tkn=' + config.token)).text(), 'before\n');
  const lan = Object.values(os.networkInterfaces()).flat().find(address => address.family === 'IPv4' && !address.internal);
  if (lan) await assert.rejects(fetch(`http://${lan.address}:${config.port}/`), /fetch failed/);
  // Only the dev view may call its IPC; the shell's frame is refused.
  const refused = await app.evaluate(async ({ ipcMain, BrowserWindow }) => {
    const sender = BrowserWindow.getAllWindows()[0].webContents, frame = { sender, senderFrame: sender.mainFrame };
    const results = [];
    const channels = ['p9dev:config', 'p9dev:save', 'p9dev:open-in-code', 'p9dev:host-path', 'p9dev:open-folder', 'p9dev:mkdir', 'p9dev:rename', 'p9dev:delete', 'p9dev:renameFolder', 'p9dev:deleteFolder', 'p9dev:deletePermanently', 'p9dev:deleteFolderPermanently'];
    for (const channel of channels) {
      // The explorer's channels get a body their own key check takes, so only the sender check can refuse them.
      const body = { 'p9dev:mkdir': { path: 'race' }, 'p9dev:rename': { path: 'race.txt', to: 'race2.txt' }, 'p9dev:delete': { path: 'race.txt', hash: '0'.repeat(64) },
        'p9dev:renameFolder': { path: 'race', to: 'race2' }, 'p9dev:deleteFolder': { path: 'race' }, 'p9dev:deletePermanently': { path: 'race.txt', hash: '0'.repeat(64) },
        'p9dev:deleteFolderPermanently': { path: 'race' } }[channel];
      try { await ipcMain._invokeHandlers.get(channel)(frame, body ?? { path: 'race.txt', hash: '0'.repeat(64), content: 'x' }); results.push(false); }
      catch (error) { results.push(error.message === 'ipc-sender-refused'); }
    }
    return { results, channels: channels.length };
  });
  assert.deepEqual(refused.results, Array(refused.channels).fill(true));
  assert.deepEqual(await shell.evaluate(() => typeof window.p9dev), 'undefined');

  stage('// A normal save'); // A normal save reaches disk through the daemon.
  await dev.evaluate(async () => {
    const { v, open } = window.devFocus, editor = await open('plain.txt');
    await editor.edit(edit => edit.replace(new v.Range(0, 0, editor.document.lineCount, 0), 'after\n'));
    await editor.document.save();
  });
  assert.equal(await readFile(path.join(instance.workspace, 'plain.txt'), 'utf8'), 'after\n');
  // Long lines wrap at the window edge (lines ran on forever to the right).
  assert.equal(await dev.evaluate(() => window.devFocus.v.workspace.getConfiguration('editor').get('wordWrap')), 'on');
  if (evidence) { await writeFile(path.join(instance.workspace, 'long.txt'), 'word '.repeat(120) + '\n'); await dev.evaluate(() => window.devFocus.open('long.txt')); await dev.screenshot({ path: path.join(evidence, 'dev-wrap.png') }); }
  stage('// an image file'); // An image file shows as a picture (images were blocked).
  // It runs on p9://webview, walled off from the editor page and window.p9dev (threat model row 5).
  await writeFile(path.join(instance.workspace, 'pic.png'), Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFklEQVR4nGP8z8DAwMDAxMDAwMDAAAANHQEDasKb6QAAAABJRU5ErkJggg==', 'base64'));
  await dev.evaluate(() => { const { v, root } = window.devFocus; return v.commands.executeCommand('vscode.open', v.Uri.joinPath(v.Uri.parse(root.toString()), 'pic.png')); });
  let pic = [];
  for (let i = 0; i < 60 && !pic.some(([, w]) => w > 0); i++) {
    await new Promise(resolve => setTimeout(resolve, 250));
    for (const frame of dev.frames().filter(frame => frame !== dev.mainFrame()))
      pic = await frame.evaluate(() => [...document.images].map(img => [location.origin, img.naturalWidth, (() => { try { return typeof window.top.p9dev; } catch { return 'walled'; } })()])).catch(() => pic);
  }
  if (evidence) await dev.screenshot({ path: path.join(evidence, 'dev-image.png') });
  assert.ok(pic.some(([, w]) => w === 2), 'pic.png shows: ' + JSON.stringify(pic));
  assert.deepEqual(pic.find(([, w]) => w === 2), ['p9://webview', 2, 'walled'], 'the image preview is walled off from the editor page');
  // CRLF and BOM files get a save basis (their bytes match what the editor shows) and keep their line endings and BOM.
  await writeFile(path.join(instance.workspace, 'crlf.txt'), 'one\r\ntwo\r\n');
  await writeFile(path.join(instance.workspace, 'bom.txt'), '﻿one\n');
  const kept = await dev.evaluate(async () => {
    const { v, open } = window.devFocus, saved = [];
    for (const name of ['crlf.txt', 'bom.txt']) {
      const editor = await open(name);
      await editor.edit(edit => edit.insert(new v.Position(0, 0), 'zero'));
      saved.push(await editor.document.save());
    }
    return saved;
  });
  assert.deepEqual(kept, [true, true]);
  assert.equal(await readFile(path.join(instance.workspace, 'crlf.txt'), 'utf8'), 'zeroone\r\ntwo\r\n');
  assert.equal(await readFile(path.join(instance.workspace, 'bom.txt'), 'utf8'), '﻿zeroone\n');

  stage('// Race:'); // Race: the disk changes after the editor loaded the file; the save is refused, disk keeps the other writer's text, the draft stays.
  await dev.evaluate(async () => {
    const { v, open } = window.devFocus, editor = await open('race.txt');
    await editor.edit(edit => edit.replace(new v.Range(0, 0, editor.document.lineCount, 0), 'editor draft\n'));
  });
  await writeFile(path.join(instance.workspace, 'race.txt'), 'other writer\n');
  const race = await dev.evaluate(async () => {
    const { v } = window.devFocus, document = v.window.activeTextEditor.document;
    const saved = await document.save().catch(error => 'threw: ' + error.message);
    return { saved, dirty: document.isDirty, text: document.getText() };
  });
  assert.equal(await readFile(path.join(instance.workspace, 'race.txt'), 'utf8'), 'other writer\n');
  assert.equal(race.saved, false);
  assert.equal(race.dirty, true);
  assert.equal(race.text, 'editor draft\n');
  // That race was caught by VS Code's own mtime+size check. A writer that keeps the size and restores the mtime gets past it;
  // then only the guarded save stands between the draft and the disk: it refuses on the hash and keeps a recovery draft.
  const sneaky = path.join(instance.workspace, 'sneaky.txt');
  await dev.evaluate(async () => {
    const { v, open } = window.devFocus, editor = await open('sneaky.txt');
    await editor.edit(edit => edit.replace(new v.Range(0, 0, editor.document.lineCount, 0), 'editor draft 2\n'));
  });
  const before = await stat(sneaky);
  await writeFile(sneaky, 'other writer!!\n');
  await utimes(sneaky, before.atime, before.mtime);
  const guarded = await dev.evaluate(async () => {
    const document = window.devFocus.v.window.activeTextEditor.document;
    const saved = await document.save().catch(error => 'threw: ' + error.message);
    return { saved, dirty: document.isDirty, text: document.getText() };
  });
  assert.equal(await readFile(sneaky, 'utf8'), 'other writer!!\n');
  assert.deepEqual(guarded, { saved: false, dirty: true, text: 'editor draft 2\n' });
  const drafts = (await readdir(instance.recovery)).filter(name => name.startsWith('.p9-conflict-'));
  assert.equal(drafts.length, 1);
  assert.match(await readFile(path.join(instance.recovery, drafts[0]), 'utf8'), /editor draft 2/);
  // A read of the file while the draft is unsaved (a diff, an extension) does not move the hash the draft was based on.
  const reread = path.join(instance.workspace, 'reread.txt'), when = new Date('2026-01-01T00:00:00Z'); // put back exactly, below
  await writeFile(reread, 'disk version 1\n');
  await utimes(reread, when, when);
  await dev.evaluate(async () => {
    const { v, open } = window.devFocus, editor = await open('reread.txt');
    await editor.edit(edit => edit.replace(new v.Range(0, 0, editor.document.lineCount, 0), 'editor draft 3\n'));
  });
  await writeFile(reread, 'other writer!!\n');
  await utimes(reread, when, when);
  const reread3 = await dev.evaluate(async () => {
    const { v } = window.devFocus, document = v.window.activeTextEditor.document;
    await v.workspace.fs.readFile(document.uri);
    return { saved: await document.save().catch(error => 'threw: ' + error.message), dirty: document.isDirty };
  });
  assert.equal(await readFile(reread, 'utf8'), 'other writer!!\n');
  assert.deepEqual(reread3, { saved: false, dirty: true });
  // Nor does a read while the buffer is clean but stale (a same-size, same-mtime disk change VS Code's watcher cannot see):
  // the save basis is the text the editor shows, so an edit made on it is refused.
  const stale = path.join(instance.workspace, 'stale.txt');
  // A whole-second time put back exactly: restoring a stat's Date drops the sub-millisecond part, the editor then sees the
  // change and reloads the clean buffer, and the save after it is rightly allowed (failed once on CI, #583).
  await writeFile(stale, 'disk version 1\n');
  await utimes(stale, when, when);
  await dev.evaluate(() => window.devFocus.open('stale.txt'));
  await writeFile(stale, 'other writer!!\n');
  await utimes(stale, when, when);
  const stale4 = await dev.evaluate(async () => {
    const { v } = window.devFocus, editor = v.window.activeTextEditor, document = editor.document;
    await v.workspace.fs.readFile(document.uri);
    const shown = document.getText(); // still the old text: the change was not seen (#583 r2)
    await editor.edit(edit => edit.replace(new v.Range(0, 0, document.lineCount, 0), 'editor draft 4\n'));
    return { shown, saved: await document.save().catch(error => 'threw: ' + error.message), dirty: document.isDirty };
  });
  assert.equal(stale4.shown, 'disk version 1\n', 'the editor reloaded the buffer before the edit: the test, not the guard (#584 r1)');
  assert.equal(await readFile(stale, 'utf8'), 'other writer!!\n');
  assert.deepEqual(stale4, { shown: 'disk version 1\n', saved: false, dirty: true });

  stage('// Creating a file'); // New files go through the create-only route: a new name is made, then saves like any opened file;
  // a name already on disk is replaced by a guarded save (Save As after Replace), and a locked name is refused while File protection is on.
  await writeFile(path.join(instance.workspace, 'exists.txt'), 'disk only\n');
  // The replace is the guarded save, not a raw write: a name that links outside the workspace is still refused.
  await writeFile(path.join(home, 'outside.txt'), 'outside\n');
  await symlink(path.join(home, 'outside.txt'), path.join(instance.workspace, 'link.txt'));
  const created = await dev.evaluate(async () => {
    const { v, root } = window.devFocus, out = [];
    for (const [name, text] of [['new.txt', 'x'], ['new.txt', 'y'], ['exists.txt', 'replaced'], ['.env.new', 'KEY=1'], ['link.txt', 'through']]) {
      try { await v.workspace.fs.writeFile(v.Uri.joinPath(v.Uri.parse(root.toString()), name), new TextEncoder().encode(text)); out.push('written'); }
      catch (error) { out.push(error.message); }
    }
    return out;
  });
  assert.deepEqual(created.slice(0, 3), ['written', 'written', 'written']);
  assert.match(created[3], /could not create/);
  assert.match(created[4], /could not save|refused/);
  assert.equal(await readFile(path.join(home, 'outside.txt'), 'utf8'), 'outside\n');
  assert.equal(await readFile(path.join(instance.workspace, 'new.txt'), 'utf8'), 'y');
  assert.equal(await readFile(path.join(instance.workspace, 'exists.txt'), 'utf8'), 'replaced');
  assert.equal(existsSync(path.join(instance.workspace, '.env.new')), false);
  // Another name for a workspace file (a symlink outside it) fails closed instead of skipping the guarded save.
  const alias = path.join(home, 'alias');
  await folderLink(instance.workspace, alias);
  const aliased = await dev.evaluate(async alias => {
    const { v, root } = window.devFocus;
    try { await v.workspace.fs.writeFile(v.Uri.parse(root.toString()).with({ path: alias + '/plain.txt' }), new TextEncoder().encode('bypass\n')); return 'written'; }
    catch (error) { return error.message; }
  }, uriPath(alias));
  assert.match(aliased, /writes only inside the workspace/);
  assert.equal(await readFile(path.join(instance.workspace, 'plain.txt'), 'utf8'), 'after\n');
  // Nor does a symlink planted inside the editor host's own folder, whose writes otherwise pass through.
  // Windows: a hardlink (file symlinks need Developer Mode), removed after so plain.txt has one link again.
  const planted = path.join(hostData, 'planted.txt');
  await (win ? link : symlink)(path.join(instance.workspace, 'plain.txt'), planted);
  const viaHost = await dev.evaluate(async planted => {
    const { v, root } = window.devFocus;
    try { await v.workspace.fs.writeFile(v.Uri.parse(root.toString()).with({ path: planted }), new TextEncoder().encode('bypass\n')); return 'written'; }
    catch (error) { return error.message; }
  }, uriPath(planted));
  assert.match(viaHost, /not a plain file inside the editor host folder/);
  assert.equal(await readFile(path.join(instance.workspace, 'plain.txt'), 'utf8'), 'after\n');
  await rm(planted);
  // Nor does a folder link there: a delete through it would reach the workspace file.
  const linkedFolder = path.join(hostData, 'ws-link');
  await folderLink(instance.workspace, linkedFolder);
  const deleted = await dev.evaluate(async folderLink => {
    const { v, root } = window.devFocus;
    try { await v.workspace.fs.delete(v.Uri.parse(root.toString()).with({ path: folderLink + '/plain.txt' })); return 'deleted'; }
    catch (error) { return error.message; }
  }, uriPath(linkedFolder));
  assert.match(deleted, /real folder is outside the editor host folder/);
  assert.equal(await readFile(path.join(instance.workspace, 'plain.txt'), 'utf8'), 'after\n');
  // The guard was on before the workbench took input; subframes are held to p9://dev/; each session serves only its own origin.
  assert.equal(await dev.evaluate(() => document.querySelector('#workbench').inert), false);
  const locks = await app.evaluate(async ({ webContents, session }) => {
    const contents = webContents.getAllWebContents().find(item => item.getURL().startsWith('p9://dev/'));
    return { frames: contents.listenerCount('will-frame-navigate'), crossApp: (await contents.session.fetch('p9://app/')).status,
      crossDev: (await session.defaultSession.fetch('p9://dev/')).status, own: (await contents.session.fetch('p9://dev/')).status };
  });
  assert.deepEqual(locks, { frames: 1, crossApp: 404, crossDev: 404, own: 200 });

  stage('// TypeScript'); // TypeScript's language server reports the error; the terminal runs a shell.
  const lsp = await dev.evaluate(async () => {
    const { v, open } = window.devFocus, editor = await open('sample.ts');
    for (let i = 0; i < 120; i++) {
      const errors = v.languages.getDiagnostics(editor.document.uri).filter(d => d.severity === v.DiagnosticSeverity.Error);
      if (errors.length) return errors.map(d => d.message);
      await new Promise(resolve => setTimeout(resolve, 500));
    }
    return [];
  });
  assert.ok(lsp.some(message => /not assignable/.test(message)), JSON.stringify(lsp));
  const terminal = await dev.evaluate(async shellPath => {
    const { v } = window.devFocus, term = v.window.createTerminal({ name: 'P9 test', shellPath });
    term.show(); term.sendText('echo P9_TERMINAL_OK');
    return term.processId;
  }, win ? 'cmd.exe' : '/bin/sh');
  assert.ok(Number.isSafeInteger(terminal) && terminal > 0);
  // Ctrl+` hides and shows the terminal drawer (the workbench's panel).
  const panelShown = () => dev.evaluate(() => { const panel = document.querySelector('.part.panel'); return !!panel && panel.offsetParent !== null && panel.offsetHeight > 0; });
  assert.equal(await panelShown(), true);
  // The new terminal takes focus asynchronously; a key pressed before that lands nowhere.
  await dev.waitForFunction(() => document.activeElement?.classList.contains('xterm-helper-textarea'));
  await dev.keyboard.press('Control+Backquote');
  await dev.waitForFunction(() => { const panel = document.querySelector('.part.panel'); return !panel || panel.offsetParent === null || panel.offsetHeight === 0; });
  await dev.waitForFunction(() => document.activeElement?.className.includes('native-edit-context'));
  // From the editor, Playwright's CDP key never reaches the keybinding (Monaco's EditContext ignores it); real input does.
  // The editor takes focus before its keybindings are wired, so a key sent at once can land nowhere: resend, up to 5 times.
  for (let tries = 0; ; tries++) {
    await app.evaluate(({ webContents }) => {
      const contents = webContents.getAllWebContents().find(item => item.getURL().startsWith('p9://dev/'));
      contents.sendInputEvent({ type: 'keyDown', keyCode: '`', modifiers: ['control'] });
      contents.sendInputEvent({ type: 'keyUp', keyCode: '`', modifiers: ['control'] });
    });
    try { await dev.waitForFunction(() => document.querySelector('.part.panel')?.offsetHeight > 0, null, { timeout: 3000 }); break; }
    catch (error) { if (tries === 4) throw error; }
  }
  await dev.waitForTimeout(2000);
  stage('// File tree'); // The file tree was missing in Dev (the Explorer service was never loaded).
  await dev.evaluate(() => window.devFocus.v.commands.executeCommand('workbench.view.explorer'));
  await dev.waitForFunction(() => [...document.querySelectorAll('.explorer-folders-view .monaco-list-row')].some(row => row.textContent.includes('sample.ts')), null, { timeout: 15000 });
  if (evidence) {
    await mkdir(evidence, { recursive: true });
    await dev.evaluate(() => window.devFocus.open('sample.ts'));
    await dev.waitForTimeout(1500);
    await shell.screenshot({ path: path.join(evidence, 'dev-focus-shell.png') });
    await dev.screenshot({ path: path.join(evidence, 'dev-focus.png') });
  }

  stage('// Python debugger'); // debugpy stops at a breakpoint on line 4 and reads the loop's total there.
  const debugged = await dev.evaluate(async python => {
    const { v } = window.devFocus;
    const folder = v.workspace.workspaceFolders[0], file = v.Uri.joinPath(folder.uri, 'debug_me.py');
    v.debug.addBreakpoints([new v.SourceBreakpoint(new v.Location(file, new v.Position(3, 0)))]);
    const stopped = new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('the debugger never stopped')), 90000);
      const sub = v.debug.onDidChangeActiveStackItem(item => { if (item && 'frameId' in item) { clearTimeout(timer); sub.dispose(); resolve(item); } });
    });
    const started = await v.debug.startDebugging(folder, { type: 'debugpy', request: 'launch', name: 'P9 debug test', program: file.fsPath,
      python, console: 'internalConsole', justMyCode: true });
    const frame = await stopped;
    const [top] = (await frame.session.customRequest('stackTrace', { threadId: frame.threadId, levels: 1 })).stackFrames;
    const { scopes } = await frame.session.customRequest('scopes', { frameId: top.id });
    const { variables } = await frame.session.customRequest('variables', { variablesReference: scopes[0].variablesReference });
    await v.debug.stopDebugging(frame.session);
    return { started, type: frame.session.type, line: top.line, total: variables.find(item => item.name === 'total')?.value };
  }, win ? process.env.P9_PYTHON ?? path.join(process.env.LOCALAPPDATA, 'Programs', 'Python', 'Python312', 'python.exe') : '/usr/bin/python3');
  assert.deepEqual(debugged, { started: true, type: 'debugpy', line: 4, total: '10' });

  stage('// Extension gallery'); // The Extensions view searches Open VSX: a not-installed extension shows up (network).
  await dev.evaluate(() => window.devFocus.v.commands.executeCommand('workbench.extensions.search', 'redhat.vscode-yaml'));
  await dev.locator('.extension-list-item .name', { hasText: 'YAML' }).first().waitFor({ timeout: 45000 });
  await dev.waitForFunction(() => [...document.querySelectorAll('.extension-list-item img.icon')].some(img => img.complete && img.naturalWidth > 0), null, { timeout: 30000 });
  if (evidence) await dev.screenshot({ path: path.join(evidence, 'dev-extension-gallery.png') });
  // Its page shows the README text in the webview box (the box was empty).
  await dev.locator('.extension-list-item .name', { hasText: 'YAML' }).first().click();
  let readme = '';
  for (let i = 0; i < 60 && readme.length < 200; i++, await new Promise(resolve => setTimeout(resolve, 500)))
    for (const frame of dev.frames().filter(frame => frame.url().includes('/assets/fake-')))
      readme = await frame.evaluate(() => document.body?.innerText ?? '').catch(() => readme);
  assert.ok(readme.length >= 200 && /YAML/.test(readme), 'the extension page shows its README: ' + JSON.stringify(readme.slice(0, 200)));
  // Its README images show too (they were missing): badges and a raw.githubusercontent.com demo. One loaded with a real
  // size from each host is enough: a badge the outside site fails to draw is not P9's.
  let pics = [];
  const shown = () => pics.length >= 2 && ['img.shields.io', 'raw.githubusercontent.com'].every(host => pics.some(([from, w]) => from === host && w > 0));
  for (let i = 0; i < 60 && !shown(); i++, await new Promise(resolve => setTimeout(resolve, 500)))
    for (const frame of dev.frames().filter(frame => frame.url().includes('/assets/fake-')))
      pics = await frame.evaluate(() => [...document.images].map(img => [new URL(img.src).host, img.naturalWidth])).catch(() => pics);
  assert.ok(shown(), 'README images load: ' + JSON.stringify(pics));
  if (evidence) await dev.screenshot({ path: path.join(evidence, 'dev-extension-page.png') });

  stage('// Open in VS Code'); // Open in VS Code: the file and line reach code -g, and the reason is logged.
  assert.deepEqual(await dev.evaluate(() => window.p9dev.openInCode('sample.ts', 1, 'test reason')), { ok: true });
  assert.deepEqual(await dev.evaluate(() => window.p9dev.openInCode('../outside.txt', 1, 'x')), { ok: false, error: 'request-refused' });
  for (let i = 0; i < 20 && !existsSync(opened); i++) await new Promise(resolve => setTimeout(resolve, 100));
  assert.equal(await readFile(opened, 'utf8'), '-g\n' + path.join(instance.workspace, 'sample.ts') + ':1\n');
  const log = (await readFile(openLog, 'utf8')).trim().split('\n').map(line => JSON.parse(line));
  assert.deepEqual(log.map(({ file, line, reason }) => ({ file, line, reason })), [{ file: 'sample.ts', line: 1, reason: 'test reason' }]);

  stage('// Ctrl+Alt+1'); // Windows sends AltGr as Ctrl+Alt: AltGr+1 types in the editor and leaves the focus alone.
  await app.evaluate(({ webContents }) => webContents.getAllWebContents().find(contents => contents.getURL().startsWith('p9://dev/'))
    .sendInputEvent({ type: 'keyDown', keyCode: '1', modifiers: ['control', 'alt'] }));
  await new Promise(resolve => setTimeout(resolve, 300));
  assert.equal(await shell.locator('[data-slot="focus-switcher"] [aria-pressed="true"]').textContent(), 'Dev', 'Ctrl+Alt+1 (AltGr) left Dev Focus');
  stage('// Ctrl+1'); // Ctrl+1 inside the editor still switches focus.
  // Playwright's keys go straight to the page over CDP; sendInputEvent takes the real input path, so before-input-event sees it.
  await app.evaluate(({ webContents }) => webContents.getAllWebContents().find(contents => contents.getURL().startsWith('p9://dev/'))
    .sendInputEvent({ type: 'keyDown', keyCode: '1', modifiers: ['control'] }));
  await shell.locator('[data-slot="focus-switcher"] [aria-pressed="true"]', { hasText: 'Chat' }).waitFor({ timeout: 10000 });
  for (let i = 0; i < 25 && (await devBounds()).visible; i++) await new Promise(resolve => setTimeout(resolve, 200));
  assert.equal((await devBounds()).visible, false, 'Chat takes the editor view down');
  assert.deepEqual(errors, []);
  // A normal quit stops the editor host: its port no longer answers.
  await app.close();
  await assert.rejects(fetch(origin + '/version'), /fetch failed/);
});

// Open Folder (threat model row 41): inside the workspace opens at once; outside asks once, then saves go to that folder through
// the daemon's guarded save; a folder that holds the workspace asks in red, and Cancel opens nothing; p9 edit goes back to the workspace.
test('Dev Focus: Open Folder inside and outside the workspace', { skip: win && skip, timeout: 180000 }, async t => {
  const editor = win ? { host, path: process.env.PATH } : await editorFor(); // on Linux the fixtures' pinned release serves too
  if (!editor) return t.skip('needs the editor server (P9_EDITOR_HOST, or the fixtures reh.tar.gz)');
  const instance = await daemon(t, undefined, false, async () => ({ args: ['--acp-override', path.join(root, 'test/fake-acp-agent.mjs')] }));
  const home = await mkdtemp(path.join(os.tmpdir(), 'p9-dev-home-')), outside = path.join(instance.directory, 'outside');
  await mkdir(outside);
  await mkdir(path.join(instance.workspace, 'src'));
  await writeFile(path.join(outside, 'a.txt'), 'outside before\n');
  await writeFile(path.join(instance.workspace, 'src', 'b.txt'), 'inside before\n');
  const env = { ...process.env, ...(win ? { LOCALAPPDATA: home } : { HOME: home }), P9_EDITOR_HOST: editor.host, PATH: editor.path, P9_NEXT: '1' }; delete env.ELECTRON_RUN_AS_NODE;
  const app = await _electron.launch({ args: [path.join(root, 'apps/desktop/start.cjs'), '--state', instance.state, '--user-data-dir=' + path.join(home, 'profile')], env, chromiumSandbox: true, timeout: 20000 });
  const proc = app.process();
  t.after(async () => { await Promise.race([app.close(), new Promise(resolve => setTimeout(resolve, 15000))]); proc.kill(); });
  // The native picker answers with the next folder in line; the confirm says yes, or answer's button, and is counted.
  await app.evaluate(({ dialog }) => {
    globalThis.picks = []; globalThis.asked = []; globalThis.answer = 1;
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [globalThis.picks.shift()] });
    dialog.showMessageBox = async (_window, options) => { globalThis.asked.push(options.message); return { response: globalThis.answer }; };
  });
  const pick = folder => app.evaluate((_electron, folder) => { globalThis.picks.push(folder); }, folder);
  const asked = () => app.evaluate(() => globalThis.asked);
  const question = 'Open ' + outside + ' on ' + os.hostname() + '?', wideQuestion = 'Open all of ' + instance.directory + ' on ' + os.hostname() + '?';
  const nextPage = () => app.waitForEvent('window', { predicate: page => page.url().startsWith('p9://dev/'), timeout: 60000 });
  const ready = async page => { await page.waitForFunction(() => window.devFocusReady || document.querySelector('#status')?.textContent, null, { timeout: 120000 });
    assert.equal(await page.locator('#status').textContent(), ''); return page; };
  const shell = await app.firstWindow();
  const focusDev = shell.getByRole('group', { name: 'Focus mode' }).getByRole('button', { name: 'Dev' });
  await focusDev.waitFor({ timeout: 60000 });
  let page = nextPage();
  await focusDev.click();
  let dev = await ready(await page);
  const save = (name, text) => dev.evaluate(async ([name, text]) => {
    const { v, open } = window.devFocus, editor = await open(name);
    await editor.edit(edit => edit.replace(new v.Range(0, 0, editor.document.lineCount, 0), text));
    return editor.document.save();
  }, [name, text]);

  // Inside the workspace: File > Open Folder (the workbench's own command) opens it at once, with no question.
  await pick(path.join(instance.workspace, 'src'));
  page = nextPage();
  await dev.evaluate(() => { window.devFocus.v.commands.executeCommand('workbench.action.files.openFolder'); }); // not awaited there: the open replaces this page, and an evaluate still waiting on it fails (O293)
  dev = await ready(await page);
  assert.deepEqual(await asked(), []);
  let config = await dev.evaluate(() => window.p9dev.config());
  assert.deepEqual([config.workspace, config.folder], [instance.workspace, path.join(instance.workspace, 'src')]);
  assert.equal(await dev.evaluate(() => window.devFocus.root.path), uriPath(path.join(instance.workspace, 'src')));
  assert.equal(await save('src/b.txt', 'inside after\n'), true);
  assert.equal(await readFile(path.join(instance.workspace, 'src', 'b.txt'), 'utf8'), 'inside after\n');
  if (evidence) { await mkdir(evidence, { recursive: true }); await dev.screenshot({ path: path.join(evidence, 'dev-open-folder-inside.png') }); }

  // Outside: one question naming the folder, then the editor shows it and saves land there, not in the workspace.
  await pick(outside);
  page = nextPage();
  await dev.evaluate(() => { window.devFocus.v.commands.executeCommand('workbench.action.files.openFolder'); }); // not awaited there: the open replaces this page, and an evaluate still waiting on it fails (O293)
  dev = await ready(await page);
  assert.deepEqual(await asked(), [question]);
  config = await dev.evaluate(() => window.p9dev.config());
  assert.deepEqual([config.workspace, config.folder], [outside, outside]);
  assert.equal(await save('a.txt', 'outside after\n'), true);
  assert.equal(await readFile(path.join(outside, 'a.txt'), 'utf8'), 'outside after\n');
  assert.equal(existsSync(path.join(instance.workspace, 'a.txt')), false);
  // A whole folder renames and deletes there from the editor: Delete moves it to the system trash; Delete permanently
  // (useTrash false, VS Code's Shift+Delete) keeps nothing, in the trash or the recovery folder.
  await mkdir(path.join(outside, 'box')); await writeFile(path.join(outside, 'box', 'f.txt'), 'f\n');
  await mkdir(path.join(outside, 'gone')); await writeFile(path.join(outside, 'gone', 'g.txt'), 'g\n'); await writeFile(path.join(outside, 'gone.txt'), 'g\n');
  const recoveryBefore = await readdir(instance.recovery);
  assert.equal(await dev.evaluate(async () => {
    const { v } = window.devFocus, root = v.Uri.parse(window.devFocus.root.toString());
    try {
      await v.workspace.fs.rename(v.Uri.joinPath(root, 'box'), v.Uri.joinPath(root, 'box2'));
      await v.workspace.fs.delete(v.Uri.joinPath(root, 'box2'), { recursive: true, useTrash: true });
      await v.workspace.fs.delete(v.Uri.joinPath(root, 'gone'), { recursive: true, useTrash: false });
      await v.workspace.fs.delete(v.Uri.joinPath(root, 'gone.txt'), { recursive: false, useTrash: false });
      return 'done';
    } catch (error) { return error.message; }
  }), 'done');
  assert.deepEqual((await readdir(outside)).filter((name) => name.startsWith('box') || name.startsWith('gone')), []);
  const trash = path.join(instance.directory, '.local', 'share', 'Trash');
  assert.equal(await readFile(path.join(trash, 'files', 'box2', 'f.txt'), 'utf8'), 'f\n');
  assert.ok(existsSync(path.join(trash, 'info', 'box2.trashinfo')));
  assert.deepEqual((await readdir(path.join(trash, 'files'))).filter((name) => name.includes('gone')), [], 'Delete permanently: not in the trash');
  assert.deepEqual(await readdir(instance.recovery), recoveryBefore, 'nor in the recovery folder');
  if (evidence) { await mkdir(evidence, { recursive: true }); await dev.screenshot({ path: path.join(evidence, 'dev-open-folder-outside.png') }); }
  // A change on disk is still a conflict there; the disk keeps the other change.
  await writeFile(path.join(outside, 'a.txt'), 'changed on disk\n');
  assert.equal(await dev.evaluate(async () => { const { v, open } = window.devFocus, editor = await open('a.txt');
    await editor.edit(edit => edit.insert(new v.Position(0, 0), 'mine ')); return editor.document.save().then(ok => (ok ? 'saved' : 'refused'), error => error.message); }) !== 'saved', true, 'a stale save is refused');
  assert.equal(await readFile(path.join(outside, 'a.txt'), 'utf8'), 'changed on disk\n');

  // A folder that holds the workspace asks its own, wider question; Cancel opens nothing, and the open folder stays.
  await pick(instance.directory);
  await app.evaluate(() => { globalThis.answer = 0; });
  assert.deepEqual(await dev.evaluate(() => window.p9dev.openFolder()), { ok: false });
  await app.evaluate(() => { globalThis.answer = 1; });
  assert.equal((await dev.evaluate(() => window.p9dev.config())).folder, outside);
  assert.deepEqual(await asked(), [question, wideQuestion]);

  // p9 edit names a workspace file: Dev Focus goes back to the workspace and opens it there.
  page = nextPage();
  await app.evaluate(({ app }, file) => app.emit('second-instance', {}, [], '', { open: 'edit', path: file, line: 1 }), path.join(instance.workspace, 'note.txt'));
  dev = await ready(await page);
  config = await dev.evaluate(() => window.p9dev.config());
  assert.deepEqual([config.workspace, config.folder], [instance.workspace, null]);
  await dev.waitForFunction(() => window.devFocus.v.window.activeTextEditor?.document.uri.path.endsWith('/note.txt'), null, { timeout: 30000 });

  // The project menu's Open in Dev Focus: the chat's folder opens through the same checks, with no picker; asked again for the
  // folder already open, nothing opens again. A chat P9 does not know is refused with its reason; a bad id is not asked at all.
  const made = await http({ socketPath: path.join(instance.state, 'daemon.sock'), route: '/chat', method: 'POST',
    headers: { ...authenticated(instance.credentials), 'content-type': 'application/json' }, body: JSON.stringify({ provider: 'claude', folder: 'src' }) });
  assert.equal(made.status, 201, made.text);
  const chat = JSON.parse(made.text).conversation, picksBefore = await app.evaluate(() => globalThis.picks.length);
  page = nextPage();
  assert.deepEqual(await shell.evaluate(id => window.p9.devOpenChat(id), chat), { ok: true });
  dev = await ready(await page);
  config = await dev.evaluate(() => window.p9dev.config());
  assert.deepEqual([config.workspace, config.folder], [instance.workspace, path.join(instance.workspace, 'src')]);
  assert.deepEqual(await asked(), [question, wideQuestion], 'inside: no question');
  assert.equal(await app.evaluate(() => globalThis.picks.length), picksBefore, 'no picker');
  assert.deepEqual(await shell.evaluate(id => window.p9.devOpenChat(id), chat), { ok: true });
  assert.equal(await dev.evaluate(() => window.p9dev.config().then(c => c.folder)), path.join(instance.workspace, 'src'), 'the same page, still open');
  assert.deepEqual(await shell.evaluate(() => window.p9.devOpenChat('00000000-0000-4000-8000-000000000000')), { error: 'unknown-conversation', server: false });
  assert.match(await shell.evaluate(() => window.p9.devOpenChat('../x').then(() => 'answered', error => error.message)), /ipc-sender-refused/);
  // An In P9 project's chat opens its own files/ (inside P9's state); its project folder above stays refused.
  const call = (route, body) => http({ socketPath: path.join(instance.state, 'daemon.sock'), route, method: 'POST',
    headers: { ...authenticated(instance.credentials), 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const proj = JSON.parse((await call('/projects', { name: 'Own', work: { kind: 'p9' } })).text).project.id;
  const inP9 = await call('/chat', { provider: 'claude', project: proj });
  assert.equal(inP9.status, 201, inP9.text);
  const files = await realpath(path.join(path.dirname(ledgerPath(instance)), 'projects', proj, 'files'));
  page = nextPage();
  assert.deepEqual(await shell.evaluate(id => window.p9.devOpenChat(id), JSON.parse(inP9.text).conversation), { ok: true });
  dev = await ready(await page);
  assert.equal(await dev.evaluate(() => window.p9dev.config().then(c => c.folder)), files, 'an In P9 chat opens its project\'s files/');
  await pick(path.dirname(files));
  assert.deepEqual(await dev.evaluate(() => window.p9dev.openFolder()), { error: 'root-refused', server: false }, 'the project folder above files/ opened');
  console.log('PASS Open Folder: inside at once, outside after one question, saves there guarded, a folder holding the workspace asked in red and cancelled, p9 edit back to the workspace, a chat\'s folder from the project menu, an In P9 project\'s own files/ only');
});

// ---- Chunk 5: D11 (save only on Ctrl+S / Save, white dot while unsaved) ----
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const fixtures = path.join(root, '_private', 'fixtures');
// The dev space prints a failure's detail only when the whole run ends; print it where it happens too.
// The editor asks the extension gallery on start; with no network that rejects (not what these tests check).
const online = errors => errors.filter(error => !/EAI_AGAIN|ENOTFOUND|ECONNREFUSED/.test(error));
const logged = body => async t => { try { await body(t); } catch (error) { console.log('FAILED ' + (error.stack ?? error)); throw error; } };
// Prints the picture into the run's log (the dev space keeps no files) and, with P9_EVIDENCE, saves it.
async function shot(page, name) {
  const png = await page.screenshot({ type: 'jpeg', quality: 80 });
  console.log('SHOT ' + name + ' ' + png.toString('base64'));
  if (evidence) { await mkdir(evidence, { recursive: true }); await writeFile(path.join(evidence, name + '.jpg'), png); }
}
// again: { instance, home } of an earlier call, for the same daemon and profile after that app closed (a restart).
async function openDevFocus(t, editor, extra = {}, flags = [], again) {
  const instance = again?.instance ?? await daemon(t), home = again?.home ?? await mkdtemp(path.join(os.tmpdir(), 'p9-dev-home-'));
  const env = { ...process.env, HOME: home, PATH: editor.path, P9_EDITOR_HOST: editor.host, P9_NEXT: '1', ...extra }; delete env.ELECTRON_RUN_AS_NODE;
  const app = await _electron.launch({ args: [...flags, path.join(root, 'apps/desktop/start.cjs'), '--state', instance.state, '--user-data-dir=' + path.join(home, 'profile')], env, chromiumSandbox: true, timeout: 20000 });
  const proc = app.process();
  t.after(async () => { await Promise.race([app.close().catch(() => {}), sleep(15000)]); proc.kill(); });
  const shell = await app.firstWindow();
  // Dev Focus is opened from /next's focus switch.
  const focusDev = shell.getByRole('group', { name: 'Focus mode' }).getByRole('button', { name: 'Dev' });
  await focusDev.waitFor({ timeout: 60000 });
  const devWindow = app.waitForEvent('window', { predicate: page => page.url().startsWith('p9://dev/'), timeout: 60000 });
  await focusDev.click();
  const dev = await devWindow;
  const errors = []; dev.on('pageerror', error => canceled(error) || errors.push(error.stack ?? error.message));
  await dev.waitForFunction(() => window.devFocusReady || document.querySelector('#status')?.textContent, null, { timeout: 120000 });
  assert.equal(await dev.locator('#status').textContent(), '');
  return { instance, home, app, shell, dev, errors };
}

test('D11: Dev Focus saves only on Ctrl+S or Save; the tab shows a white dot while unsaved', { skip: process.platform !== 'linux', timeout: 240000 }, logged(async t => {
  const editor = await editorFor();
  if (!editor) return t.skip('needs the editor server (P9_EDITOR_HOST, or the fixtures reh.tar.gz)');
  const { instance, dev, errors } = await openDevFocus(t, editor, {});
  const plain = path.join(instance.workspace, 'plain.txt');
  await writeFile(plain, 'before\n');
  assert.equal(await dev.evaluate(() => window.devFocus.v.workspace.getConfiguration('files').get('autoSave')), 'off');
  await dev.evaluate(async () => {
    const { v, open } = window.devFocus, editor = await open('plain.txt');
    await editor.edit(edit => edit.insert(new v.Position(0, 0), 'typed '));
  });
  // The old behaviour wrote the edit one second after the last change; wait three times that, and a window change on top.
  await sleep(3500);
  assert.equal(await readFile(plain, 'utf8'), 'before\n', 'an edit is not on disk until Save');
  assert.equal(await dev.evaluate(() => window.devFocus.v.window.activeTextEditor.document.isDirty), true);
  const dot = await dev.evaluate(() => {
    const label = document.querySelector('.tab.dirty .tab-actions .action-label');
    return label && { color: getComputedStyle(label).color, mark: getComputedStyle(label, '::before').content };
  });
  assert.ok(dot, 'the edited tab is marked unsaved');
  assert.equal(dot.color, 'rgb(255, 255, 255)', 'the unsaved dot is white');
  assert.notEqual(dot.mark, 'none', 'the dot is drawn');
  await shot(dev, 'd11-unsaved-dot');
  // Ctrl+S saves, through the guarded save, and the dot goes.
  await dev.evaluate(() => window.devFocus.v.commands.executeCommand('workbench.action.focusActiveEditorGroup'));
  await dev.keyboard.press('Control+s');
  for (let i = 0; i < 60 && (await readFile(plain, 'utf8')) === 'before\n'; i++) await sleep(250);
  assert.equal(await readFile(plain, 'utf8'), 'typed before\n', 'Ctrl+S writes the edit');
  await dev.waitForFunction(() => !document.querySelector('.tab.dirty'), null, { timeout: 10000 });
  await shot(dev, 'd11-saved');
  // File > Save is the same command.
  await dev.evaluate(async () => { const { v } = window.devFocus; await v.window.activeTextEditor.edit(edit => edit.insert(new v.Position(0, 0), 'again ')); });
  await sleep(2500);
  assert.equal(await readFile(plain, 'utf8'), 'typed before\n');
  await dev.evaluate(() => window.devFocus.v.commands.executeCommand('workbench.action.files.save'));
  for (let i = 0; i < 60 && (await readFile(plain, 'utf8')) === 'typed before\n'; i++) await sleep(250);
  assert.equal(await readFile(plain, 'utf8'), 'again typed before\n', 'Save writes the edit');
  assert.deepEqual(online(errors), []);
}));

// F10 PR C2: Send to chat from Dev. A file from the file list's menu, the lines picked from the editor's menu and a tab's file
// go in the side chat's box as chips (the side chat opens if it was off); nothing is sent. The bridge takes only a plain name
// inside the folder served, in its exact shape, and only from the Dev page.
test('F10 C2: Send to chat from Dev puts the file or the lines picked in the chat beside the editor; bad names and other pages are refused', { skip: process.platform !== 'linux', timeout: 240000 }, logged(async t => {
  const editor = await editorFor();
  if (!editor) return t.skip('needs the editor server (P9_EDITOR_HOST, or the fixtures reh.tar.gz)');
  const instance = await daemon(t, undefined, false, async () => ({ args: ['--acp-override', path.join(root, 'test/fake-acp-agent.mjs')] }));
  const made = await http({ socketPath: path.join(instance.state, 'daemon.sock'), route: '/chat', method: 'POST',
    headers: { ...authenticated(instance.credentials), 'content-type': 'application/json' }, body: JSON.stringify({ provider: 'claude' }) });
  assert.equal(made.status, 201, made.text);
  await writeFile(path.join(instance.workspace, 'kept.md'), 'one\ntwo\nthree\nfour\n');
  await mkdir(path.join(instance.workspace, 'docs'), { recursive: true });
  await writeFile(path.join(instance.workspace, 'docs', 'deep.md'), 'deep\n');
  await writeFile(path.join(instance.workspace, 'tab.md'), 'tab\n');
  await writeFile(path.join(instance.workspace, 'pick.md'), 'a\nb\nc\n');
  const home = await mkdtemp(path.join(os.tmpdir(), 'p9-dev-home-'));
  const { app, shell, dev, errors } = await openDevFocus(t, editor, {}, [], { instance, home });
  // /next's quote chips in the chat beside the editor: a file's chip names it, its whole path (and its lines) on hover.
  const chips = () => shell.evaluate(() => [...document.querySelectorAll('[data-slot="chat-main"] [data-slot="quote-chip"]')].map(c => { const s = c.querySelector('span[title]'); return { title: s?.title, label: s?.textContent }; }));
  const chatShown = () => shell.evaluate(() => !!document.querySelector('[data-slot="chat-main"]')?.checkVisibility?.());
  const said = []; shell.on('console', m => said.push(m.type() + ' ' + m.text()));
  // On a miss, what each layer saw: the editor's notices, a direct call to the bridge, the page's chat and its status line.
  const why = async () => JSON.stringify({ notices: await dev.evaluate(() => [...document.querySelectorAll('.notification-list-item-message')].map(e => e.textContent)),
    direct: await dev.evaluate(() => window.p9dev.toChat({ name: 'kept.md' }).then(r => r, e => 'threw ' + e.message)),
    page: { chat: await chatShown(), status: await shell.evaluate(() => document.querySelector('[data-slot="live-status"]')?.textContent ?? null),
      kept: await shell.evaluate(() => localStorage.getItem('eh-dan-chat:dev')) },
    chipsAfter: await chips(), said: said.slice(-8) });
  const waitChips = async (n, what) => { for (let i = 0; i < 50; i++) { const got = await chips(); if (got.length >= n) return got; await sleep(100); } assert.fail(what + ': ' + JSON.stringify(await chips()) + ' ' + await why()); };
  assert.equal(await chatShown(), false, 'the chat beside the editor starts off');
  // A menu item takes a mouseup only 100 ms after it is drawn (the editor's menu.js: the right-click's own release must not
  // pick an item), and no event says when; a click before that is dropped. So wait past it.
  const pick = async label => { const item = dev.locator('.monaco-menu .action-item:not(.disabled) .action-label', { hasText: label }).first(); await item.waitFor({ timeout: 10000 }); await sleep(400); await item.click(); };

  // 1. The file list's menu on a file: the chat beside turns on, with the file's chip (the whole path, as the agent reads it).
  await dev.locator('.explorer-folders-view .monaco-list-row', { hasText: 'kept.md' }).first().click({ button: 'right' });
  await pick('Send to chat');
  let got = await waitChips(1, 'the file list\'s Send to chat');
  assert.deepEqual(got, [{ title: path.join(instance.workspace, 'kept.md'), label: 'kept.md' }]);
  assert.equal(await chatShown(), true, 'Send to chat turns the chat beside on');
  // 2. The editor's own menu, nothing picked: the whole file.
  await dev.evaluate(async () => { await window.devFocus.open('docs/deep.md'); });
  await dev.locator('.view-line', { hasText: 'deep' }).first().click({ button: 'right' });
  await pick('Send to chat');
  got = await waitChips(2, 'the editor\'s Send to chat');
  // 2b. F10 C2 selection: lines 2 and 3 picked (the pick ends at the start of line 4, which it does not take): the editor's menu
  // offers Send selection to chat, and the chip is those lines under 'file:2-3'.
  await dev.evaluate(async () => { const { v, open } = window.devFocus, ed = await open('kept.md'); ed.selection = new v.Selection(1, 0, 3, 0); });
  await dev.locator('.view-line', { hasText: 'two' }).first().click({ button: 'right' });
  await pick('Send selection to chat');
  got = await waitChips(3, 'the editor\'s Send selection to chat');
  assert.deepEqual(got[2], { title: path.join(instance.workspace, 'kept.md') + ':2-3', label: 'kept.md:2-3' });
  // 3. #612 r1 #4 (O293): a tab's own menu (right-click on the tab) sends that tab's file.
  await dev.evaluate(async () => { await window.devFocus.open('tab.md'); });
  await dev.locator('.tabs-container .tab', { hasText: 'tab.md' }).first().click({ button: 'right' });
  await pick('Send to chat');
  got = await waitChips(4, 'the tab menu\'s Send to chat');
  assert.equal(got[3].title, path.join(instance.workspace, 'tab.md'));
  // The command again on files already there adds nothing.
  await dev.evaluate(async () => { const { v, open } = window.devFocus, ed = await open('docs/deep.md'); await v.commands.executeCommand('p9.sendToChat', ed.document.uri); await v.commands.executeCommand('p9.sendToChat', ed.document.uri); });
  await sleep(300);
  got = await chips();
  assert.deepEqual(got.map(c => c.label), ['kept.md', 'deep.md', 'kept.md:2-3', 'tab.md'], 'no chip twice: ' + JSON.stringify(got));
  assert.equal(got[1].title, path.join(instance.workspace, 'docs', 'deep.md'));
  // #637 r1 #2, #3: Send selection to chat is in the command list too, with no menu's 'lines picked' condition. It takes one
  // range of lines: with only a caret, or two ranges picked, it adds nothing (not the whole file, not the first range) and the
  // editor says why.
  const notices = () => dev.evaluate(() => [...document.querySelectorAll('.notification-list-item-message')].map(e => e.textContent));
  const picked = [];
  for (const [sel, want] of [[[[0, 1, 0, 1]], 'Pick the lines to send first.'], [[[0, 0, 0, 1], [1, 0, 1, 1]], 'Pick one range of lines to send.']]) {
    await dev.evaluate(async sel => { const { v, open } = window.devFocus, ed = await open('pick.md'); ed.selections = sel.map(x => new v.Selection(...x)); await v.commands.executeCommand('p9.sendSelectionToChat'); }, sel);
    for (let i = 0; i < 30 && !(await notices()).some(x => x.includes(want)); i++) await sleep(100);
    picked.push({ want, said: (await notices()).some(x => x.includes(want)), chips: (await chips()).map(c => c.label) });
  }
  assert.deepEqual(picked, [{ want: 'Pick the lines to send first.', said: true, chips: ['kept.md', 'deep.md', 'kept.md:2-3', 'tab.md'] },
    { want: 'Pick one range of lines to send.', said: true, chips: ['kept.md', 'deep.md', 'kept.md:2-3', 'tab.md'] }], JSON.stringify(picked) + ' ' + JSON.stringify(await notices()));
  // Drawn, not only in the DOM: inside the chat beside the editor, on top at each chip's centre, not faded.
  const drawn = () => shell.evaluate(() => { const box = e => e && (r => ({ x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) }))(e.getBoundingClientRect());
    const s = box(document.querySelector('[data-slot="chat-main"]'));
    const op = e => { let o = 1; for (; e; e = e.parentElement) o *= +getComputedStyle(e).opacity; return o; };
    const top = c => { const r = c.getBoundingClientRect(), at = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2); return at && (c.contains(at) ? 'chip' : at.tagName + '.' + String(at.className).slice(0, 40)); };
    const chips = [...document.querySelectorAll('[data-slot="chat-main"] [data-slot="quote-chip"]')].map(c => ({ ...box(c), top: top(c), opacity: op(c), shown: c.checkVisibility() && op(c) > 0.5 && top(c) === 'chip' }));
    return { chat: s, chips, inside: !!s && chips.length > 0 && chips.every(c => c.shown && c.w > 0 && c.x >= s.x && c.x + c.w <= s.x + s.w && c.y >= s.y && c.y + c.h <= s.y + s.h) }; });
  const seen = await drawn();
  console.log('NOTE chat beside seen: ' + JSON.stringify(seen));
  assert.equal(seen.inside, true, 'the chips are drawn inside the chat beside the editor: ' + JSON.stringify(seen));
  // The Dev view is a separate view drawn over the page, which the check above cannot see; no chip may lie
  // under its place in the window.
  const devBounds = () => app.evaluate(({ BrowserWindow }) => { const v = BrowserWindow.getAllWindows()[0].contentView.children.find(c => c.webContents?.getURL().startsWith('p9://dev/')); return v && v.getVisible() ? v.getBounds() : null; });
  const devAt = await devBounds();
  // #626 r1 #3 (b): a missing or empty Dev view would pass the check below, so it must be there first.
  assert.ok(devAt && devAt.width > 0 && devAt.height > 0, 'the Dev view is shown: ' + JSON.stringify(devAt));
  const under = seen.chips.filter(c => c.x < devAt.x + devAt.width && c.x + c.w > devAt.x && c.y < devAt.y + devAt.height && c.y + c.h > devAt.y);
  assert.deepEqual(under, [], 'no chip under the Dev view ' + JSON.stringify(devAt));
  // Nothing was sent: the chat has no user event.
  const events = JSON.parse((await http({ socketPath: path.join(instance.state, 'daemon.sock'), route: '/chat/events?after=0&only=' + JSON.parse(made.text).conversation, headers: authenticated(instance.credentials) })).text).events;
  assert.ok(!events.some(e => e.type === 'user'), 'nothing sent');

  // The bridge's shape: a plain name inside the folder served, lines with their text; anything else is refused.
  const tries = await dev.evaluate(async () => {
    const out = [];
    for (const item of [{ name: '../outside.md' }, { name: '/etc/passwd' }, { name: 'docs//deep.md' }, { name: 'docs/./deep.md' }, { name: '' }, { name: 'kept.md', extra: 1 },
      { name: 'kept.md', from: 3, to: 2, text: 'x' }, { name: 'kept.md', from: 0, to: 1, text: 'x' }, { name: 'kept.md', from: 1, to: 1 }, { name: 'kept.md\0' }, 'kept.md'])
      out.push(await window.p9dev.toChat(item).then(r => JSON.stringify(r), e => /ipc-sender-refused/.test(e.message) ? 'refused' : e.message));
    return out;
  });
  assert.deepEqual(tries, Array(11).fill('refused'));
  const refused = await app.evaluate(async ({ ipcMain, BrowserWindow }) => {
    const sender = BrowserWindow.getAllWindows()[0].webContents;
    try { await ipcMain._invokeHandlers.get('p9dev:to-chat')({ sender, senderFrame: sender.mainFrame }, { name: 'kept.md' }); return false; } catch (error) { return error.message === 'ipc-sender-refused'; }
  });
  assert.equal(refused, true, 'the window\'s own page may not call it');
  assert.equal((await chips()).length, 4, 'no chip from a refused call');
  // #612 r1 #5: on Linux a backslash is a name's own character, not a separator.
  await writeFile(path.join(instance.workspace, '\\odd.md'), 'odd\n');
  assert.deepEqual(await dev.evaluate(() => window.p9dev.toChat({ name: '\\odd.md' }).then(r => r, e => e.message)), { ok: true });
  got = await waitChips(5, 'a name with a leading backslash');
  assert.equal(got[4].title, path.join(instance.workspace, '\\odd.md'));
  // Selection, the one cap: the message as the box builds it (every quote '> '-quoted, then the typed
  // text) must stay under the daemon's 100,000 characters. Text no message can hold is refused by the bridge; a pick that fits
  // alone but not as quoted (40,000 short lines), or not with the draft, is not added; a send over it is kept.
  // Each refusal is said in the chat's status line, drawn and clear of the Dev view, with the chat on the
  // editor's left too.
  const pane = shell.locator('[data-slot="dev-focus"]');
  await pane.getByRole('button', { name: 'Swap the editor and the chat' }).click();
  await shell.waitForFunction(() => document.querySelector('[data-slot="chat-main"]').getBoundingClientRect().right <= document.querySelector('[data-slot="dev-focus"]').getBoundingClientRect().left + 1, null, { timeout: 5000 });
  const boxSay = async () => { const at = await devBounds(), e = await shell.evaluate(() => { const e = document.querySelector('[data-slot="chat-main"] [data-slot="live-status"]'); if (!e) return null;
    const r = e.getBoundingClientRect(), on = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2); return { text: e.textContent, on: !!on && e.contains(on), x: r.x, y: r.y, w: r.width, h: r.height }; });
    return e && { ...e, clear: !!at && at.width > 0 && at.height > 0 && !(e.x < at.x + at.width && e.x + e.w > at.x && e.y < at.y + at.height && e.y + e.h > at.y) }; };
  const says = async (want, what) => { let s; for (let i = 0; i < 50 && !(s = await boxSay())?.text.includes(want); i++) await sleep(100);
    assert.ok(s?.text.includes(want) && s.on && s.clear, what + ': ' + JSON.stringify(s)); };
  const sideBox = shell.locator('[data-slot="chat-dock"] textarea[aria-label="Message composer"]');
  assert.deepEqual(await dev.evaluate(() => window.p9dev.toChat({ name: 'kept.md', from: 1, to: 1, text: 'x'.repeat(100001) })), { ok: false, error: 'too-long' });
  assert.deepEqual(await dev.evaluate(() => window.p9dev.toChat({ name: 'kept.md', from: 1, to: 40000, text: 'x\n'.repeat(40000) })), { ok: true });
  const notAdded = async what => { await says('Not added', what); assert.equal((await chips()).length, 5, what + ': no chip'); };
  await notAdded('40,000 quoted lines');
  // The box as sent (helpers' quoted): each quote '> '-quoted, then the typed text, a blank line between. Fill it to 5 under
  // the cap: a pick of 'one' (its quote 'path:1\none', 14+ characters quoted) no longer fits.
  const w = instance.workspace, texts = [path.join(w, 'kept.md'), path.join(w, 'docs', 'deep.md'), path.join(w, 'kept.md') + ':2-3\ntwo\nthree\n', path.join(w, 'tab.md'), path.join(w, '\\odd.md')];
  const base = texts.map(x => x.replace(/^/gm, '> ')).join('\n\n').length + 2;
  await sideBox.fill('y'.repeat(100000 - 5 - base));
  assert.equal(await boxSay(), null, 'typing clears what the box said');
  assert.deepEqual(await dev.evaluate(() => window.p9dev.toChat({ name: 'kept.md', from: 1, to: 1, text: 'one' })), { ok: true });
  await notAdded('a pick that fits alone but not with the draft');
  // At the cap it may be sent; one over it is not: the box keeps it and says why.
  await sideBox.fill('y'.repeat(100000 - base + 1));
  await sideBox.press('Enter');
  await says('Not sent: with its quotes it is over the 100,000 characters', 'a send over the cap');
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT f10-box-say ' + (await shell.locator('[data-slot="chat-main"]').screenshot()).toString('base64'));
  assert.equal((await sideBox.inputValue()).length, 100000 - base + 1, 'still in the box');
  assert.equal((await chips()).length, 5, 'the chips stay');
  await sideBox.fill('');
  const after = JSON.parse((await http({ socketPath: path.join(instance.state, 'daemon.sock'), route: '/chat/events?after=0&only=' + JSON.parse(made.text).conversation, headers: authenticated(instance.credentials) })).text).events;
  assert.ok(!after.some(e => e.type === 'user'), 'the message over the cap was not sent');
  await pane.getByRole('button', { name: 'Swap the editor and the chat' }).click();
  // With the chat beside turned off, Send to chat turns it back on, its chip drawn.
  await pane.getByRole('button', { name: 'Chat beside the editor' }).click();
  await shell.waitForFunction(() => !document.querySelector('[data-slot="chat-main"]')?.checkVisibility(), null, { timeout: 5000 });
  await dev.evaluate(() => window.p9dev.toChat({ name: 'pick.md' }));
  got = await waitChips(6, 'Send to chat with the chat off');
  assert.equal(got[5].title, path.join(instance.workspace, 'pick.md'));
  const over = await drawn();
  assert.equal(over.inside, true, 'the chip is drawn in the chat after it had been turned off: ' + JSON.stringify(over));
  assert.deepEqual(online(errors), []);
}));

// Changes > Open in Dev through the desktop's own handler (not a stand-in, as test/next-artifacts-desktop.test.mjs's
// path-and-line checks use): from Chat Focus /next goes to Dev, and the editor's active tab is the file with the cursor on
// the asked line, also when the file is already open at another line.
test('F10 B: Open in Dev leaves the file the active tab with the cursor on the asked line', { skip: process.platform !== 'linux', timeout: 240000 }, logged(async t => {
  const editor = await editorFor();
  if (!editor) return t.skip('needs the editor server (P9_EDITOR_HOST, or the fixtures reh.tar.gz)');
  // #626 r1 #3 (a): opened from the chat's Changes row (a click), not by calling the bridge: the row's line goes all the way to the cursor.
  const instance = await daemon(t, undefined, false, async ({ workspace }) => {
    await mkdir(path.join(workspace, 'proj'));
    await writeFile(path.join(workspace, 'proj', 'kept.md'), 'one\ntwo\nthree\nnew line\nfive\nsix\n');
    return { args: ['--acp-override', path.join(root, 'test/fake-acp-agent.mjs')] };
  });
  const call = (route, method = 'GET', body) => http({ socketPath: path.join(instance.state, 'daemon.sock'), route, method,
    headers: { ...authenticated(instance.credentials), ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body) }).then(r => JSON.parse(r.text));
  const id = (await call('/chat', 'POST', { provider: 'claude', folder: 'proj' })).conversation;
  await call('/chat/' + id + '/prompt', 'POST', { text: 'v2 diff out' });
  let ended = false;
  for (let i = 0; i < 100 && !(ended = (await call('/chat/events?after=0&only=' + id)).events.some(e => e.type === 'turn-end')); i++) await sleep(200);
  assert.ok(ended, 'the agent\'s edit turn ended');
  const home = await mkdtemp(path.join(os.tmpdir(), 'p9-dev-home-'));
  const { shell, dev, errors } = await openDevFocus(t, editor, {}, [], { instance, home });
  const file = path.join(instance.workspace, 'proj', 'kept.md');
  await writeFile(path.join(instance.workspace, 'other.md'), 'other\n');
  await dev.evaluate(() => window.devFocus.open('other.md'));
  const at = () => dev.evaluate(() => { const e = window.devFocus.v.window.activeTextEditor; return e ? { file: e.document.uri.path, line: e.selection.active.line + 1 } : null; });
  const until = async line => { let got; for (let i = 0; i < 60; i++) { got = await at(); if (got?.file.endsWith('/proj/kept.md') && got.line === line) return got; await sleep(150); } return got; };
  // /next: Chat Focus, the chat's Changes in the artifacts panel (the chat is the only one, so it is open).
  const focus = name => shell.waitForFunction(n => document.querySelector('[data-slot="focus-switcher"] [aria-pressed="true"]')?.textContent.trim() === n, name, { timeout: 10000 });
  await shell.getByRole('group', { name: 'Focus mode' }).getByRole('button', { name: 'Chat' }).click();
  await focus('Chat');
  // As next-artifacts-desktop does: the chat's card first.
  await shell.locator('[data-slot="sidebar-thread-card"]').first().click({ timeout: 30000 });
  const panel = shell.locator('[data-slot="artifacts-panel"]');
  // The window is under 1400 px wide, so /next starts with the workspace panels closed.
  const arts = shell.getByRole('button', { name: /^Artifacts \(\d+\)$/ });
  if (!(await arts.isVisible())) await shell.getByRole('button', { name: 'Toggle side cards' }).click({ timeout: 30000 });
  if (!(await panel.isVisible())) await arts.click({ timeout: 30000 });
  await panel.getByRole('tab', { name: /^Changes/ }).click();
  // The edit's hunk starts at 3 with one context row: its first changed line is 4.
  await panel.locator('[data-slot="changes-list"] > div').filter({ hasText: 'kept.md' }).getByRole('button', { name: 'Open in Dev' }).click({ timeout: 15000 });
  await focus('Dev');
  let got = await until(4);
  assert.deepEqual({ file: got?.file.endsWith('/proj/kept.md'), line: got?.line }, { file: true, line: 4 }, 'the file, the cursor on line 4: ' + JSON.stringify(got));
  await shot(dev, 'f10-open-in-dev-cursor');
  // Already open, at another line: a row always asks for its own first changed line, so this one is the bridge's call.
  assert.equal((await shell.evaluate(p => window.p9.openInDev(p, 6), file)).ok, true);
  got = await until(6);
  assert.deepEqual({ file: got?.file.endsWith('/proj/kept.md'), line: got?.line }, { file: true, line: 6 }, 'already open: the cursor moves to line 6: ' + JSON.stringify(got));
  assert.deepEqual(online(errors), []);
}));

// O268: with a GPU there, the editor terminal used the GPU renderer, which drew every letter tiny and faded in its cell (reported
// 2026-11-25). Software WebGL stands in for the GPU; the default must still draw the page renderer's rows at the terminal's size.
test('O268: the editor terminal uses the page renderer at its font size when WebGL is there (the GPU renderer is off by default; a renderer test, not a check of painted letters)', { skip: process.platform !== 'linux', timeout: 240000 }, logged(async t => {
  const editor = await editorFor();
  if (!editor) return t.skip('needs the editor server (P9_EDITOR_HOST, or the fixtures reh.tar.gz)');
  const { dev, errors } = await openDevFocus(t, editor, {}, ['--enable-unsafe-swiftshader', '--use-gl=angle', '--use-angle=swiftshader', '--ignore-gpu-blocklist']);
  assert.equal(await dev.evaluate(() => !!document.createElement('canvas').getContext('webgl2')), true, 'WebGL is there, as with a GPU');
  assert.equal(await dev.evaluate(() => window.devFocus.v.workspace.getConfiguration('terminal.integrated').get('gpuAcceleration')), 'off');
  await dev.evaluate(() => window.devFocus.v.commands.executeCommand('workbench.action.terminal.new'));
  // O267: a marker the shell prints (whatever its prompt looks like), found across the rows; the canvas checked in this terminal.
  await dev.evaluate(() => window.devFocus.v.commands.executeCommand('workbench.action.terminal.sendSequence', { text: 'echo p9-$((40+2))-ready\r' }));
  const row = dev.locator('.terminal-wrapper .xterm-rows > div', { hasText: /^p9-42-ready/ }).first();
  await row.waitFor({ timeout: 60000 });
  const drawn = await row.evaluate(el => ({ size: getComputedStyle(el).fontSize, family: getComputedStyle(el).fontFamily, webgl: !!el.closest('.xterm-screen')?.querySelector('canvas:not([class])') }));
  assert.deepEqual(drawn, { size: '14px', family: '"Droid Sans Mono", monospace, monospace', webgl: false }, 'page renderer rows at the terminal font size');
  await shot(dev, 'o268-terminal');
  assert.deepEqual(online(errors), []);
}));

// The editor terminal copies and pastes with the keys and the right click, as the editor does on its own: its copy and paste
// go through the page's clipboard (read and write), and the shell gets what was pasted.
test('Dev Focus: the editor terminal copies a selection out and pastes text in by keys and right click; the shell gets it', { skip: process.platform !== 'linux', timeout: 240000 }, logged(async t => {
  const editor = await editorFor();
  if (!editor) return t.skip('needs the editor server (P9_EDITOR_HOST, or the fixtures reh.tar.gz)');
  const { app, dev, errors } = await openDevFocus(t, editor);
  const clip = () => app.evaluate(({ clipboard }) => clipboard.readText());
  const setClip = text => app.evaluate(({ clipboard }, text) => clipboard.writeText(text), text);
  const saved = await clip();
  t.after(() => setClip(saved).catch(() => {}));
  const run = (command, ...args) => dev.evaluate(([command, args]) => window.devFocus.v.commands.executeCommand(command, ...args), [command, args]);
  const row = text => dev.locator('.terminal-wrapper .xterm-rows > div', { hasText: text }).first();
  await run('workbench.action.terminal.new');
  await run('workbench.action.terminal.sendSequence', { text: 'echo p9-$((40+2))-copied\r' });
  await row(/^p9-42-copied/).waitFor({ timeout: 60000 });
  await run('workbench.action.terminal.focus');
  // Copy: the selection goes to the clipboard.
  await setClip('before');
  await run('workbench.action.terminal.selectAll');
  await dev.keyboard.press('Control+Shift+C');
  for (let i = 0; i < 50 && !(await clip()).includes('p9-42-copied'); i++) await sleep(100);
  assert.match(await clip(), /p9-42-copied/, 'Ctrl+Shift+C put the selection on the clipboard');
  await run('workbench.action.terminal.clearSelection');
  // Paste by key: the shell runs what was pasted.
  await setClip('echo p9-$((40+3))-pasted');
  await dev.keyboard.press('Control+Shift+V');
  await sleep(300);
  await dev.keyboard.press('Enter');
  await row(/^p9-43-pasted/).waitFor({ timeout: 20000 });
  // Paste by right click (Windows' default for the editor terminal).
  await dev.evaluate(() => window.devFocus.v.workspace.getConfiguration('terminal.integrated').update('rightClickBehavior', 'copyPaste', true));
  await setClip('echo p9-$((40+4))-clicked');
  await dev.locator('.terminal-wrapper .xterm-screen').first().click({ button: 'right' });
  await sleep(300);
  await run('workbench.action.terminal.focus');
  await dev.keyboard.press('Enter');
  await row(/^p9-44-clicked/).waitFor({ timeout: 20000 });
  await shot(dev, 'editor-terminal-clipboard');
  assert.deepEqual(online(errors), []);
}));

// O294: Dev Focus has an editor area only while a tab is open. A file: the file list and the editor. A file and the chat:
// both, and the chat. The chat and no file: the file list and the chat, no editor area between them. Nothing: the editor's own
// empty page. The first check after the last tab closes pins the workbench internals the build leans on (apps/dev/client.js).
test('O294: no editor tab and the chat beside: the file list and the chat, no editor area; the divider sizes the list; Ctrl+B, the palette and a shell reload work; a file brings the editor back', { skip: process.platform !== 'linux', timeout: 540000 }, logged(async t => {
  const editor = await editorFor();
  if (!editor) return t.skip('needs the editor server (P9_EDITOR_HOST, or the fixtures reh.tar.gz)');
  let { instance, home, app, shell, dev, errors } = await openDevFocus(t, editor, {});
  const failures = [errors]; // of every app this test starts
  await writeFile(path.join(instance.workspace, 'note.txt'), 'note\n');
  // What shows: the editor page's parts (0 when hidden), the view's place in the window (main), /next's chat, pane and tab.
  const read = async () => ({
    ...await dev.evaluate(() => {
      const w = sel => { const el = document.querySelector(sel); return el && el.offsetParent !== null ? Math.round(el.getBoundingClientRect().width) : 0; };
      return { page: innerWidth, strip: w('.part.activitybar'), list: w('.part.sidebar'), editor: w('.part.editor'), tabs: window.devFocus.v.window.tabGroups.all.reduce((n, g) => n + g.tabs.length, 0) };
    }),
    view: await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].contentView.children.find(c => c.webContents?.getURL().startsWith('p9://dev/'))?.getBounds()),
    // /next: the chat beside the editor (0 when off), the pane's width, the stage both share, and the pane's tab.
    ...await shell.evaluate(() => { const c = document.querySelector('[data-slot="chat-main"]'), on = !!c?.checkVisibility(), s = c?.getBoundingClientRect(), pane = document.querySelector('[data-slot="dev-focus"]');
      return { chat: on ? Math.round(s.width) : 0, chatLeft: on ? Math.round(s.left) : 0, pane: Math.round(pane.getBoundingClientRect().width), stage: pane.parentElement.clientWidth, tab: document.querySelector('[data-slot="dev-tab"]').textContent, under: document.querySelector('[data-slot="dev-area"]').innerText.trim() }; }),
  });
  const until = async (what, ok) => { let got; for (let i = 0; i < 60; i++) { got = await read(); if (ok(got)) { await sleep(600); got = await read(); if (ok(got)) { console.log('NOTE ' + what + ': ' + JSON.stringify(got)); return got; } } await sleep(250); } assert.fail(what + ': ' + JSON.stringify(got)); };
  // What the owner sees: the editor view drawn into the shell's picture where main places it.
  const seen = async name => {
    const { view } = await read(), src = (await dev.screenshot({ type: 'jpeg', quality: 80 })).toString('base64');
    await shell.evaluate(({ at, src }) => { const img = Object.assign(document.createElement('img'), { id: 'o294paste', src: 'data:image/jpeg;base64,' + src }); Object.assign(img.style, { position: 'fixed', left: at.x / devicePixelRatio + 'px', top: at.y / devicePixelRatio + 'px', width: at.width / devicePixelRatio + 'px', height: at.height / devicePixelRatio + 'px', zIndex: 99999 }); document.body.append(img); return img.decode(); }, { at: view, src });
    // Saved, not printed like shot(): eight whole-window pictures in the log pushed this test's own result off its end.
    if (evidence) { await mkdir(evidence, { recursive: true }); await writeFile(path.join(evidence, name + '.jpg'), await shell.screenshot({ type: 'jpeg', quality: 80 })); }
    await shell.evaluate(() => document.querySelector('#o294paste').remove());
  };
  const pane = shell.locator('[data-slot="dev-focus"]');
  const chatSwitch = () => pane.getByRole('button', { name: 'Chat beside the editor' }).click();
  const swap = () => pane.getByRole('button', { name: 'Swap the editor and the chat' }).click();
  const closeAll = () => dev.evaluate(() => window.devFocus.v.commands.executeCommand('workbench.action.closeAllEditors'));
  // The chat takes the rest: /next's pane and chat share the stage edge to edge.
  const rest = got => got.chat > 0 && got.stage - got.pane - got.chat === 0;
  // under: nothing of the pane's own area is drawn beneath the view (the old shell's sample pane once showed in a gap).
  const filesOnly = got => got.tabs === 0 && got.editor === 0 && got.list > 0 && got.tab === 'Files' && got.page === got.strip + got.list && got.view.width === got.page && got.under === '';
  const whole = got => got.editor >= 220 && got.tab === 'Editor';
  // 1. Nothing open, the chat off: the editor's own empty page, as before.
  let got = await until('nothing open', g => g.tabs === 0 && g.chat === 0 && whole(g) && g.list > 0);
  await seen('o294-1-nothing-open');
  // 2. A file. 3. A file and the chat.
  await dev.evaluate(() => window.devFocus.open('note.txt'));
  await until('a file', g => g.tabs === 1 && whole(g));
  await seen('o294-2-file');
  await chatSwitch();
  const split = await until('a file and the chat', g => g.tabs === 1 && g.chat > 0 && whole(g));
  await seen('o294-3-file-chat');
  // 4. The chat and no file: the list keeps its width, the chat takes the rest, and the editor area is 0 px wide.
  await closeAll();
  got = await until('the chat, no file', filesOnly);
  assert.equal(got.list, split.list, 'the file list keeps its width');
  assert.ok(rest(got) && got.pane === got.view.width, 'the chat takes the rest: ' + JSON.stringify(got));
  assert.equal(await dev.evaluate(() => window.devFocus.layout.getSize('workbench.parts.editor').width), 0, 'the workbench itself has the editor area at 0');
  await seen('o294-4-chat-no-file');
  // The divider sizes the file list, both ways (the pane's grip, between it and the chat).
  const drag = async by => { const b = await shell.locator('[data-slot="dev-grip"]').boundingBox(), x = b.x + b.width / 2, y = b.y + b.height / 2; await shell.mouse.move(x, y); await shell.mouse.down(); await shell.mouse.move(x + by / 2, y, { steps: 4 }); await shell.mouse.move(x + by, y, { steps: 4 }); await shell.mouse.up(); };
  const start = got.list;
  await drag(100);
  got = await until('dragged wider', g => filesOnly(g) && g.list === start + 100);
  await seen('o294-5-wider');
  await drag(-160);
  got = await until('dragged narrower', g => filesOnly(g) && g.list === start - 60);
  await drag(-2000);
  got = await until('dragged to the narrowest', g => filesOnly(g) && g.list === 170);
  await drag(start - 170);
  got = await until('dragged back', g => filesOnly(g) && g.list === start);
  // Ctrl+B hides the file list (the icon strip stays, the chat takes the rest) and shows it again at its width.
  await dev.evaluate(() => window.devFocus.v.commands.executeCommand('workbench.files.action.focusFilesExplorer'));
  await dev.keyboard.press('Control+b');
  got = await until('the list hidden', g => g.list === 0 && g.editor === 0 && g.view.width === g.strip && rest(g) && g.tab === 'Files');
  await seen('o294-6-list-hidden');
  await dev.keyboard.press('Control+b');
  got = await until('the list shown again', g => filesOnly(g) && g.list === start);
  // The command palette opens inside the view.
  await dev.keyboard.press('F1');
  await dev.waitForFunction(() => document.querySelector('.quick-input-widget')?.offsetParent, null, { timeout: 15000 });
  await sleep(500);
  const box = await dev.evaluate(() => { const r = document.querySelector('.quick-input-widget').getBoundingClientRect(); return { left: Math.round(r.left), right: Math.round(r.right), page: innerWidth }; });
  await seen('o294-7-palette');
  assert.ok(box.left >= 0 && box.right <= box.page && box.right - box.left >= 200, 'the palette is inside the view: ' + JSON.stringify(box));
  await dev.keyboard.press('Escape');
  // #581 r2 (O293): leaving Dev Focus and coming back keeps the view's width to the pixel (it grew 2 to 6 px each time).
  const kept = got.view.width;
  await shell.keyboard.press('Control+1'); await sleep(300); await shell.keyboard.press('Control+2');
  got = await until('after a focus round-trip', g => filesOnly(g) && g.list === start && g.view.width === kept);
  // A reloaded /next learns what the editor shows from main: still the file list and the chat.
  await shell.reload();
  await shell.getByRole('group', { name: 'Focus mode' }).getByRole('button', { name: 'Dev' }).click({ timeout: 60000 });
  await pane.waitFor({ timeout: 30000 });
  got = await until('after a shell reload', g => filesOnly(g) && g.list === start && g.chat > 0);
  // A file from the list brings the editor area back beside the same file list, the 220 px minimum with it.
  await dev.locator('.explorer-folders-view .monaco-list-row', { hasText: 'note.txt' }).first().dblclick();
  got = await until('a file again', g => g.tabs === 1 && g.chat > 0 && whole(g) && g.list === start && g.editor === split.editor);
  assert.equal(await dev.evaluate(() => window.devFocus.layout.getSize('workbench.parts.editor').width >= 220 && !document.body.classList.contains('p9-files')), true);
  await seen('o294-8-file-again');
  // The last tab closed with the chat off: the whole view, the editor's empty page.
  await chatSwitch();
  await until('the chat off', g => g.chat === 0 && whole(g));
  await closeAll();
  got = await until('nothing open again', g => g.tabs === 0 && g.chat === 0 && whole(g) && g.list === start);
  // And the chat turned on with nothing open goes straight to the file list and the chat.
  await chatSwitch();
  await until('the chat on, nothing open', g => filesOnly(g) && g.list === start && g.chat > 0);
  // The panes swapped (the chat on the left): the same two, and the divider still sizes the file list.
  await swap();
  await until('the chat on the left', g => filesOnly(g) && g.list === start && g.chatLeft < g.view.x);
  await drag(-50);
  await until('dragged wider, the chat on the left', g => filesOnly(g) && g.list === start + 50 && g.chatLeft < g.view.x);
  await seen('o294-9-chat-left');
  // Both the icon strip and the file list hidden: nothing to show files-only, so the whole view (the editor's empty page, with
  // its own menu and palette) stays beside the chat, on either side (#581 r1).
  const hide = hidden => dev.evaluate(hidden => { for (const part of ['workbench.parts.sidebar', 'workbench.parts.activitybar']) window.devFocus.layout.setPartHidden(hidden, part); }, hidden);
  const bare = g => g.strip === 0 && g.list === 0 && g.chat > 0 && g.tab === 'Editor' && rest(g) && g.view.width >= 220;
  await hide(true);
  await until('both bars hidden, the chat on the left', g => bare(g) && g.chatLeft < g.view.x);
  await swap();
  await until('both bars hidden, the chat on the right', g => bare(g) && g.chatLeft > g.view.x);
  await hide(false);
  got = await until('the bars back', g => filesOnly(g) && g.chat > 0 && g.list === start + 50); // it came back 2 px narrower once (#583 r1)
  // The chat closed with no tab open: the view goes whole and the file list keeps its width.
  const wide = got.list;
  await chatSwitch();
  await until('the chat off from the file list', g => g.tabs === 0 && g.chat === 0 && whole(g) && g.list === wide);
  await chatSwitch();
  await until('the chat on again', g => filesOnly(g) && g.list === wide && g.chat > 0);
  // The whole editor's own edge resizes the file list (the chat off): the chat back on keeps that width, not the old one (#583 r1).
  await chatSwitch();
  await until('the chat off before the edge', g => g.tabs === 0 && g.chat === 0 && whole(g) && g.list === wide);
  await dev.evaluate(px => { const { layout } = window.devFocus, h = layout.getSize('workbench.parts.sidebar').height; layout.setSize('workbench.parts.sidebar', { width: px, height: h }); }, wide + 40);
  await until('the editor edge moved 40', g => g.tabs === 0 && g.chat === 0 && whole(g) && g.list === wide + 40);
  await chatSwitch();
  await until('the chat on after the edge', g => filesOnly(g) && g.list === wide + 40 && g.chat > 0);
  await chatSwitch();
  await until('the chat off, the edge back', g => g.chat === 0 && whole(g));
  await dev.evaluate(px => { const { layout } = window.devFocus, h = layout.getSize('workbench.parts.sidebar').height; layout.setSize('workbench.parts.sidebar', { width: px, height: h }); }, wide);
  await until('the editor edge back', g => g.tabs === 0 && g.chat === 0 && whole(g) && g.list === wide);
  await chatSwitch();
  await until('the chat on, the old width', g => filesOnly(g) && g.list === wide && g.chat > 0);
  // Zoomed in (what Settings does to /next and the editor page): the view's width in the window's pixels is no longer the
  // page's own width, and the file list still takes what the divider gives it (#581 r2). The keys move the divider 24 a press.
  const zoom = z => app.evaluate(({ webContents }, z) => { for (const w of webContents.getAllWebContents()) if (/^p9:\/\/(app|dev)\//.test(w.getURL())) w.setZoomFactor(z); }, z);
  const near = g => g.tabs === 0 && g.editor === 0 && g.list > 0 && g.tab === 'Files' && Math.abs(g.page - g.strip - g.list) <= 2 && g.chat > 0;
  for (const z of [1.25, 0.9]) {
    await zoom(z);
    got = await until('zoom ' + z, g => near(g) && Math.abs(g.view.width - g.page * z) <= 3);
    await shell.locator('[data-slot="dev-grip"]').focus();
    await shell.keyboard.press('ArrowRight'); await shell.keyboard.press('ArrowRight');
    const before = got.list;
    await until('zoom ' + z + ', the divider moved 48', g => near(g) && Math.abs(g.list - before - 48) <= 3 && Math.abs(g.view.width - g.page * z) <= 3);
    if (z > 1) await seen('o294-11-zoomed');
    await shell.keyboard.press('ArrowLeft'); await shell.keyboard.press('ArrowLeft');
    got = await until('zoom ' + z + ', the divider back', g => near(g) && Math.abs(g.list - before) <= 3);
    // #581 r2 (O293): leaving Dev Focus and coming back keeps the view's width to the pixel (it grew 2 to 6 px each time).
    const kept = got.view.width;
    for (let i = 1; i <= 2; i++) { await shell.keyboard.press('Control+1'); await sleep(300); await shell.keyboard.press('Control+2'); await until('zoom ' + z + ', Dev Focus again ' + i, near); }
    await sleep(1000);
    assert.equal((await read()).view.width, kept, 'zoom ' + z + ': two focus round-trips keep the view width');
  }
  await zoom(1);
  await until('zoom 1 again', g => filesOnly(g) && g.chat > 0);
  // A crashed editor page with the chat beside it stays down until the view is next placed; it is not rebuilt at once. Twice.
  const pages = () => app.evaluate(({ webContents }) => ({ gone: globalThis.o294gone ?? null, ids: webContents.getAllWebContents().filter(w => w.getURL().startsWith('p9://dev/')).map(w => w.id) }));
  for (const round of [1, 2]) {
    const { ids: [id] } = await pages();
    await app.evaluate(({ webContents }, id) => { const w = webContents.fromId(id); globalThis.o294gone = false; w.once('render-process-gone', () => { globalThis.o294gone = true; }); process.kill(w.getOSProcessId(), 'SIGKILL'); }, id); // forcefullyCrashRenderer left it running here
    await sleep(3000);
    assert.deepEqual(await pages(), { gone: true, ids: [id] }, 'crash ' + round + ': the editor page is gone and not rebuilt at once');
    const next = app.waitForEvent('window', { predicate: page => page.url().startsWith('p9://dev/'), timeout: 60000 });
    await chatSwitch(); // the chat off places the view, which opens the editor again
    dev = await next;
    await dev.waitForFunction(() => window.devFocusReady, null, { timeout: 120000 });
    await until('rebuilt after crash ' + round, g => g.tabs === 0 && g.chat === 0 && whole(g));
    await chatSwitch();
    await until('the chat on after crash ' + round, g => filesOnly(g) && g.chat > 0 && g.list === wide); // it came back 306 once (#583 r1)
  }
  // A restart (the same daemon and profile): a fresh editor page says what it shows, with a tab open and with none.
  await dev.evaluate(() => window.devFocus.open('note.txt'));
  await until('a file before the restart', g => g.tabs === 1 && g.chat > 0 && whole(g));
  for (const round of [1, 2]) {
    await app.close();
    ({ app, shell, dev, errors } = await openDevFocus(t, editor, {}, [], { instance, home }));
    failures.push(errors);
    // The first comes back with its tab (the editor and the chat), the second with none (the file list and the chat).
    if (round === 1) { await until('after restart 1, the tab back', g => g.tabs === 1 && g.chat > 0 && whole(g)); await closeAll(); await until('no tab before restart 2', g => filesOnly(g) && g.chat > 0); }
    else await until('after restart 2, no tab', g => filesOnly(g) && g.chat > 0);
  }
  await seen('o294-10-restarted');
  assert.deepEqual(online(failures.flat()), []);
}));

// The editor's own file list edge drags in every editor state of /next's Dev Focus. The editor terminal holds the editor area
// open at its least width, so with it showing and no file open the view is the whole editor beside the chat, not files-only
// (whose edge rests while the shell's divider sizes the list).
test('Dev Focus: with no file open and the editor terminal showing, the editor\'s file list edge drags; with a file open too', { skip: process.platform !== 'linux', timeout: 300000 }, logged(async t => {
  const editor = await editorFor();
  if (!editor) return t.skip('needs the editor server (P9_EDITOR_HOST, or the fixtures reh.tar.gz)');
  const { app, instance, shell, dev, errors } = await openDevFocus(t, editor);
  await writeFile(path.join(instance.workspace, 'note.txt'), 'note\n');
  const run = (command, ...args) => dev.evaluate(([command, args]) => window.devFocus.v.commands.executeCommand(command, ...args), [command, args]);
  // Wide enough that half the stage holds the file list past its least width beside the terminal's least editor area.
  await app.evaluate(({ BrowserWindow }) => { const b = BrowserWindow.getAllWindows()[0]; b.setSize(1920, b.getSize()[1]); });
  await shell.getByRole('button', { name: 'Chat beside the editor' }).click();
  await run('workbench.action.terminal.new');
  await dev.locator('.terminal-wrapper .xterm-rows').first().waitFor({ timeout: 60000 });
  const read = () => dev.evaluate(() => {
    const box = sel => document.querySelector(sel)?.getBoundingClientRect();
    const list = box('.part.sidebar'), area = box('.part.editor');
    return { list: Math.round(list.width), edge: Math.round(list.right), y: Math.round(list.top + list.height / 2), editor: Math.round(area?.width ?? 0), resting: document.body.classList.contains('p9-files'), tabs: window.devFocus.v.window.tabGroups.all.reduce((n, g) => n + g.tabs.length, 0) };
  });
  const until = async (what, ok) => { let got; for (let i = 0; i < 60; i++) { got = await read(); if (ok(got)) { await sleep(500); got = await read(); if (ok(got)) return got; } await sleep(250); } assert.fail(what + ': ' + JSON.stringify(got)); };
  // The edge, dragged with the mouse inside the editor view.
  const drag = async (at, by) => { await dev.mouse.move(at.edge, at.y); await dev.mouse.down(); await dev.mouse.move(at.edge + by / 2, at.y, { steps: 4 }); await dev.mouse.move(at.edge + by, at.y, { steps: 4 }); await dev.mouse.up(); };
  let got = await until('no file, the terminal showing', g => g.tabs === 0 && g.editor > 0 && g.list > 0);
  console.log('NOTE no file: ' + JSON.stringify(got));
  await drag(got, 60);
  got = await until('no file, the edge dragged 60 wider', g => g.tabs === 0 && Math.abs(g.list - got.list - 60) <= 2);
  await shot(dev, 'dev-edge-no-file');
  await dev.evaluate(() => window.devFocus.open('note.txt'));
  got = await until('a file open', g => g.tabs === 1 && g.editor > 0);
  // At least 60 past the list's least width after the first drag, so 40 narrower always has room.
  await drag(got, -40);
  got = await until('a file open, the edge dragged 40 narrower', g => g.tabs === 1 && Math.abs(g.list - got.list + 40) <= 2);
  await shot(dev, 'dev-edge-file-open');
  assert.deepEqual(online(errors), []);
}));

// A narrow window wraps the editor terminal's prompt over several rows; widened again, the cursor sits right after the prompt
// and what is typed shows there.
test('Dev Focus: the editor terminal\'s cursor sits right after the prompt when a narrow window wraps it and a wide one unwraps it', { skip: process.platform !== 'linux', timeout: 300000 }, logged(async t => {
  const editor = await editorFor();
  if (!editor) return t.skip('needs the editor server (P9_EDITOR_HOST, or the fixtures reh.tar.gz)');
  const { app, shell, dev, errors } = await openDevFocus(t, editor);
  const run = (command, ...args) => dev.evaluate(([command, args]) => window.devFocus.v.commands.executeCommand(command, ...args), [command, args]);
  const prompt = 'p9@host:the-arcane-stack-long-enough-to-wrap$ ';
  await shell.getByRole('button', { name: 'Chat beside the editor' }).click();
  await run('workbench.action.terminal.new');
  // The editor's shell integration wraps the prompt in a hidden marker that bash 5.3 counts as 8 columns when a wrapped
  // prompt unwraps (a bash bug). There the hook is unset, so the test checks P9's terminal; an older bash keeps the marker.
  await run('workbench.action.terminal.sendSequence', { text: `[ "\${BASH_VERSINFO[0]}\${BASH_VERSINFO[1]}" -ge 53 ] && unset PROMPT_COMMAND; PS1='${prompt}'\r` });
  // The rows as drawn, the cursor's row and how far along it the cursor sits.
  const screen = () => dev.evaluate(() => {
    const all = [...document.querySelectorAll('.terminal-wrapper .xterm-rows > div')], y = all.findIndex(r => r.querySelector('.xterm-cursor'));
    let x = -1;
    if (y >= 0) { x = 0; for (const n of all[y].childNodes) { if (n.querySelector?.('.xterm-cursor') || n.classList?.contains('xterm-cursor')) break; x += n.textContent.length; } }
    const rows = all.map(r => r.textContent.replaceAll('\u00a0', ' ').trimEnd());
    return { rows: rows.filter(Boolean), row: rows[y] ?? '', x };
  });
  const after = async what => {
    let got;
    for (let i = 0; i < 40; i++) { got = await screen(); if (got.row.endsWith('wrap$') && got.x === got.row.length + 1) return got; await sleep(100); }
    assert.fail(what + ', the cursor sits right after the prompt: ' + JSON.stringify(got));
  };
  const width = w => app.evaluate(({ BrowserWindow }, w) => { const b = BrowserWindow.getAllWindows()[0]; b.setSize(w, b.getSize()[1]); }, w);
  const whole = () => dev.locator('.terminal-wrapper .xterm-rows > div', { hasText: prompt.trim() }).first().waitFor({ timeout: 60000 });
  await width(1920);
  await whole();
  await after('wide');
  // Narrow by steps, as a hand drags the window's edge, until the prompt wraps, then wide again; then the same in one quick drag.
  for (const w of [1600, 1300, 1000, 800]) { await width(w); await sleep(120); }
  let got;
  for (let i = 0; i < 40 && (got = await screen()).rows.includes(prompt.trim()); i++) await sleep(100);
  assert.ok(!got.rows.includes(prompt.trim()), 'narrow, the prompt wraps: ' + JSON.stringify(got));
  await after('narrow');
  for (const w of [1000, 1300, 1600, 1920]) { await width(w); await sleep(120); }
  await whole();
  await after('wide again');
  for (let w = 1920; w >= 800; w -= 24) { await width(w); await sleep(16); }
  for (let w = 800; w <= 1920; w += 24) { await width(w); await sleep(16); }
  await width(1920);
  await whole();
  await after('dragged narrow and wide');
  await run('workbench.action.terminal.focus');
  // Brace expansion makes this `echo p9-46-typed` with no space typed, so where the terminal wraps cannot split the check.
  const typed = '{echo,p9-$((40+6))-typed}';
  await dev.keyboard.type(typed);
  const bare = s => s.replaceAll(' ', '');
  for (let i = 0; i < 40 && !bare((got = await screen()).rows.join('')).includes(bare(prompt + typed)); i++) await sleep(100);
  await shot(dev, 'dev-terminal-cursor-after-prompt');
  assert.ok(bare(got.rows.join('')).includes(bare(prompt + typed)), 'the typed text follows the whole prompt: ' + JSON.stringify(got));
  await dev.keyboard.press('Enter');
  await dev.locator('.terminal-wrapper .xterm-rows > div', { hasText: /^p9-46-typed/ }).first().waitFor({ timeout: 20000 });
  assert.deepEqual(online(errors), []);
}));
