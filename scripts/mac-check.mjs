// Runs the packaged Mac app as a person would: installs it from its .dmg, finds P9's daemon running on this Mac, kills it,
// uses a terminal and Dev Focus's editor, connects to a remote over the Mac's own ssh, closes and reopens the window, takes an update, moves the app
// away and uninstalls the service. For a throwaway Mac (GitHub's) after package:mac: it writes to /Applications, the ssh, LaunchAgents
// and .local folders in the home folder. The remote is this Mac too: its own sshd on a spare port and a stand-in that answers
// /health as a remote's P9 does.
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { createReadStream, existsSync } from 'node:fs';
import { appendFile, chmod, mkdir, readFile, readdir, stat, writeFile } from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { _electron } from '@playwright/test';
import { EDITOR_COMMIT, EDITOR_DIR } from '../apps/desktop/editor-host.mjs';
import { shareRoot } from '../apps/desktop/rollback.mjs';
import { daemonRequest, health } from '../apps/server/daemon-client.mjs';
import { macPlaces, macStatus, readPlist } from '../apps/server/launchd.mjs';

if (process.platform !== 'darwin' || !process.env.RUNNER_TEMP) throw new Error('for-a-throwaway-mac');
const root = path.resolve(import.meta.dirname, '..'), home = os.homedir(), out = path.join(process.env.RUNNER_TEMP, 'mac-check');
const version = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8')).version, NEXT = '99.0.0';
const run = (file, ...args) => execFileSync(file, args, { encoding: 'utf8', cwd: root });
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const until = async (what, ok, ms = 60000) => {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(500)) if (await Promise.resolve().then(ok).catch(() => false)) return console.log('ok   ' + what);
  throw new Error(what + ': not in ' + ms / 1000 + ' s');
};
await mkdir(out, { recursive: true });

// The next version, as a release has it: the .zip and its latest-mac.yml. Its daemon says the new version too.
const carried = path.join(root, '.build', 'daemon-extra', 'package.json');
await writeFile(carried, JSON.stringify({ ...JSON.parse(await readFile(carried, 'utf8')), version: NEXT }, null, 2) + '\n');
const bundled = path.join(root, '.build', 'daemon-extra', 'apps', 'server', 'main.mjs'), code = await readFile(bundled, 'utf8'); // /health's version is inlined here
if (!code.includes(`"${version}"`)) throw new Error('no version in the daemon bundle');
await writeFile(bundled, code.replaceAll(`"${version}"`, `"${NEXT}"`));
const next = spawnSync('pnpm', ['dlx', 'electron-builder@26.15.3', '--mac', 'zip', '--' + process.arch, '--publish', 'never', '-c.detectUpdateChannel=false',
  '-c.directories.output=dist/mac-next', '-c.extraMetadata.version=' + NEXT, '-c.publish.provider=github', '-c.publish.owner=o', '-c.publish.repo=r'],
{ cwd: root, stdio: 'inherit', env: { ...process.env, CSC_FOR_PULL_REQUEST: 'true' } });
if (next.status !== 0) throw new Error('the next version did not build');

const dmg = (await readdir(path.join(root, 'dist', 'mac'))).find((name) => name.endsWith('.dmg')), app = '/Applications/P9 Event Horizon.app';
const volume = /(\/Volumes\/.*)$/m.exec(run('hdiutil', 'attach', '-nobrowse', '-readonly', path.join('dist', 'mac', dmg)))[1];
run('ditto', path.join(volume, 'P9 Event Horizon.app'), app);
run('hdiutil', 'detach', '-force', '-quiet', volume); // read-only and already copied: a busy volume is no reason to fail
run('codesign', '--verify', '--deep', '--strict', app);
console.log('ok   ' + dmg + ' installed, its signature whole');
const inside = (bundle, ...parts) => path.join(bundle, 'Contents', 'Resources', ...parts), node = inside(app, 'daemon', 'node');
const signer = spawnSync('codesign', ['-dv', '--verbose=2', node], { encoding: 'utf8' }).stderr;
if (!signer.includes('TeamIdentifier=HX7739G8FX')) throw new Error("Node lost nodejs.org's signature:\n" + signer);
console.log("ok   the daemon's Node keeps nodejs.org's signature; " + run(inside(app, 'tmux', 'tmux'), '-V').trim());

// This run's update comes from this machine, not from GitHub; the changed file is signed again.
const feed = http.createServer((req, res) => {
  const file = path.join(root, 'dist', 'mac-next', path.basename(decodeURIComponent(new URL(req.url, 'http://x').pathname)));
  stat(file).then(({ size }) => { res.writeHead(200, { 'content-length': size }); createReadStream(file).pipe(res); }, () => { res.writeHead(404); res.end(); });
});
await new Promise((resolve) => feed.listen(0, '127.0.0.1', resolve));
await writeFile(path.join(app, 'Contents', 'Resources', 'app-update.yml'), `provider: generic\nurl: http://127.0.0.1:${feed.address().port}\nupdaterCacheDirName: p9-updater\n`);
run('codesign', '--force', '--sign', '-', app);

// The remote: ssh to this Mac as this user, and what a background-mode P9 leaves there.
const ssh = path.join(home, '.ssh'), keys = path.join(out, 'keys'), p9 = path.join(home, '.local', 'share', 'p9', 'run', 'p9-foundation');
await mkdir(ssh, { recursive: true, mode: 0o700 });
await mkdir(keys, { recursive: true, mode: 0o700 });
for (const name of ['host', 'user']) run('ssh-keygen', '-q', '-t', 'ed25519', '-N', '', '-f', path.join(keys, name));
await writeFile(path.join(keys, 'sshd'), `Port 2222\nListenAddress 127.0.0.1\nHostKey ${keys}/host\nAuthorizedKeysFile ${keys}/user.pub\nStrictModes no\nUsePAM no\nPidFile none\n`);
await appendFile(path.join(ssh, 'config'), `\nHost studio\n  HostName 127.0.0.1\n  Port 2222\n  IdentityFile ${keys}/user\n`);
await chmod(path.join(ssh, 'config'), 0o600);
const sshd = spawn('/usr/sbin/sshd', ['-D', '-e', '-f', path.join(keys, 'sshd')], { stdio: 'inherit' });
const cookie = 'mac-check';
await mkdir(p9, { recursive: true });
await writeFile(path.join(p9, 'desktop.json'), JSON.stringify({ cookie, csrf: 'mac-check' }));
await writeFile(path.join(p9, '..', 'start'), 'exit 0\n');
await writeFile(path.join(p9, '..', 'background'), '');
const daemon = http.createServer((req, res) => {
  const health = req.url === '/health', known = (req.headers.cookie ?? '').includes(cookie);
  res.writeHead(!known ? 401 : health ? 200 : 404, { 'content-type': 'application/json' });
  res.end(JSON.stringify(known && health ? { status: 'ok', version, phase: 11, writes: 'guarded', workspace: home, boot: 'mac-check' } : { error: 'not-here' }));
});
await new Promise((resolve, reject) => daemon.once('error', reject).listen(path.join(p9, 'daemon.sock'), resolve));

const places = macPlaces();
// An update that was made ready earlier and never installed: this run's own must still get in.
const skipped = path.join(shareRoot(), 'next', 'skipped.app');
await mkdir(path.dirname(skipped), { recursive: true });
run('ditto', app, skipped);
const exe = path.join(app, 'Contents', 'MacOS', 'P9 Event Horizon');
let p9app;
try {
  p9app = await _electron.launch({ executablePath: exe, timeout: 60000 });
  const page = await p9app.firstWindow(), shot = (name) => page.screenshot({ path: path.join(out, name + '.png') });
  // P9 finds the update about 10 s after it opens; its Update now box is answered only when this check gets to it.
  await p9app.evaluate(({ dialog }) => {
    const real = dialog.showMessageBox.bind(dialog);
    dialog.showMessageBox = async (...args) => {
      if (args.at(-1).buttons?.[0] !== 'Update now') return real(...args);
      while (!globalThis.updateNow) await new Promise((resolve) => setTimeout(resolve, 200));
      return { response: 0 };
    };
  });
  const status = () => page.evaluate(() => window.p9.getStatus());
  await until("P9 runs on this Mac, and the window is on it", async () => { const r = await status(); return r.status === 'ok' && r.mode !== 'server'; }, 120000);
  const first = await health(places.state);
  if (first.version !== version || first.workspace !== path.join(home, 'P9')) throw new Error('not this daemon: ' + JSON.stringify(first));
  await sleep(3000);
  await shot('first-open');
  run('screencapture', '-x', path.join(out, 'screen-first-open.png'));
  const pid = (await macStatus()).pid;
  process.kill(pid, 'SIGKILL');
  await until('a killed daemon comes back by itself', async () => (await health(places.state)).boot !== first.boot);

  // A terminal in the app's own tmux: what is typed runs and its answer shows, and it outlives the daemon.
  const made = await daemonRequest(places.state, 'POST', '/terminals', {});
  if (made.status >= 300) throw new Error('no terminal: ' + JSON.stringify(made));
  const tmux = () => run('ps', '-axo', 'pid=,command=').split('\n').filter((line) => line.includes(inside(app, 'tmux', 'tmux')) || /\btmux\b.*new-session/.test(line)).map((line) => line.trim().split(' ')[0]).join();
  await until('a terminal opens', async () => (await daemonRequest(places.state, 'GET', '/terminals')).body.terminals.length === 1);
  const before = tmux(), boot = (await health(places.state)).boot;
  console.log('     tmux: ' + before);
  process.kill((await macStatus()).pid, 'SIGTERM');
  await until('the daemon stopped and came back', async () => (await health(places.state)).boot !== boot);
  await until('the terminal outlived it', async () => before && tmux() === before && (await daemonRequest(places.state, 'GET', '/terminals')).body.terminals.length === 1);
  await sleep(2000);
  await shot('local');

  // Dev Focus on this Mac: the editor server the app carried is installed, Command 2 opens it, and its terminal is a shell.
  // The wizard opens by itself on a Mac with no agent signed in; skipped here as its own button does.
  const product = path.join(EDITOR_DIR, 'codium-server', 'product.json');
  await until('the editor server came with the app', async () => JSON.parse(await readFile(product, 'utf8')).commit === EDITOR_COMMIT, 120000);
  await page.evaluate(() => localStorage.setItem('p9-welcome-skipped', '1'));
  await page.reload();
  const isDev = (each) => each.url().startsWith('p9://dev/'), devPage = () => p9app.windows().find(isDev);
  await sleep(3000);
  await page.keyboard.press('Meta+2');
  await until('Command 2 opens Dev Focus', () => devPage()?.evaluate(() => !!window.devFocusReady && !!document.querySelector('.monaco-workbench')), 120000);
  const typed = path.join(home, 'P9', 'from-the-editor.txt');
  await devPage().evaluate((file) => {
    const { v } = window.devFocus, terminal = v.window.createTerminal({ name: 'P9 check' });
    terminal.show();
    terminal.sendText('echo p9-$((40+2)) > "' + file + '"; echo p9-$((40+2))-done; umask');
  }, typed);
  await until("the editor's terminal runs a command", async () => await readFile(typed, 'utf8') === 'p9-42\n');
  await sleep(2000);
  await devPage().screenshot({ path: path.join(out, 'dev-focus.png') });
  // The daemon's own editor, which a window on another machine uses: one more, on its socket.
  const asked = await daemonRequest(places.state, 'POST', '/dev/editor', {}, undefined, 60000);
  if (asked.status !== 200 || asked.body.commit !== EDITOR_COMMIT) throw new Error("the daemon's editor: " + JSON.stringify({ status: asked.status, error: asked.body.error, message: asked.body.message }));
  const editors = () => run('ps', '-axo', 'pid=,command=').split('\n').filter((line) => line.includes(path.join(EDITOR_DIR, 'codium-server'))).map((line) => line.trim());
  if (editors().length < 2) throw new Error('two editors expected: ' + editors().join('\n'));
  console.log("ok   the daemon starts its own editor");
  await page.keyboard.press('Meta+1');

  // The call Settings > Remote Connect makes; the window loads again on that machine.
  await page.evaluate(() => { void window.p9.server('studio'); });
  await until('connected to a remote over ssh', () => status().then((r) => r.status === 'ok' && r.mode === 'server'));
  await sleep(3000);
  await shot('connected');

  const visible = () => p9app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().map((w) => w.isVisible()).join());
  await p9app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0].close(); });
  await until('closing the window leaves P9 running', async () => await visible() === 'false');
  run('open', app);
  await until('opening P9 again brings the window back', async () => await visible() === 'true');

  const state = () => page.evaluate(() => window.p9.updates());
  await p9app.evaluate(() => { globalThis.updateNow = true; });
  const gone = new Promise((resolve) => p9app.process().once('exit', resolve));
  // P9 may have found the update by itself and be closing already: then there is no window left to ask.
  if (['idle', 'error'].includes((await state().catch(() => null))?.state)) await page.evaluate(() => window.p9.updates({ check: true }));
  await Promise.race([gone, sleep(180000).then(async () => { throw new Error('no update: ' + JSON.stringify(await state().catch(() => null))); })]);
  console.log('ok   Update now quit P9');
  const plist = (bundle) => run('/usr/libexec/PlistBuddy', '-c', 'Print :CFBundleShortVersionString', path.join(bundle, 'Contents', 'Info.plist')).trim();
  await until('the new version is in place', () => plist(app) === NEXT);
  if (existsSync(skipped)) throw new Error('the update made ready earlier is still on the disk');
  console.log('ok   the update made ready earlier is gone');
  if (plist(path.join(shareRoot(), 'previous.app')) !== version) throw new Error('the old version was not kept');
  console.log('ok   the old version is kept');
  await until('P9 opened again by itself', () => run('pgrep', '-f', exe));
  if (spawnSync('xattr', ['-p', 'com.apple.quarantine', app]).status === 0) throw new Error('the update carries a quarantine mark');
  console.log('ok   the update carries no quarantine mark');
  await sleep(12000);
  run('screencapture', '-x', path.join(out, 'screen-updated.png'));
  run('pgrep', '-f', exe);
  console.log('ok   the new version still runs');
  await until('the update brought the daemon with it', async () => (await health(places.state)).version === NEXT, 120000);
  if (readPlist(await readFile(places.plist, 'utf8')).version !== NEXT) throw new Error('the plist names the old version');

  // The old window's editor and the old daemon's ended with them; the reopened window has not opened Dev Focus.
  await until('no editor is left behind', () => editors().length === 0);

  // P9 in the Trash: launchd must not start a program that is gone again and again.
  spawnSync('pkill', ['-f', exe]);
  const aside = app.replace('.app', ' aside.app');
  run('mv', app, aside);
  process.kill((await macStatus()).pid, 'SIGKILL');
  await sleep(5000);
  const away = await macStatus();
  await sleep(45000);
  const later = await macStatus();
  console.log('     app moved away: ' + JSON.stringify({ away, later }));
  if (later.running || later.runs > away.runs + 1) throw new Error('launchd keeps trying');
  console.log('ok   with the app gone, launchd leaves it alone');
  run('mv', aside, app);
  await until('the app back in its place, the daemon runs again', async () => (await health(places.state)).version === NEXT);
  console.log(run(node, inside(app, 'daemon', 'scripts', 'uninstall-service.mjs')).trim());
  if ((await macStatus()).loaded || spawnSync('test', ['-e', places.plist]).status === 0) throw new Error('the service is still there');
  console.log('ok   uninstalled: no service, no plist');
} finally {
  spawnSync('sh', ['-c', 'cp "$HOME/Library/Application Support/"*/p9-update.log "$HOME/.p9/daemon.log" "$HOME/.local/share/p9/service-install.log" "$HOME/Library/LaunchAgents/"com.judgebreddd* "$1/" 2>/dev/null; launchctl print "gui/$(id -u)/com.judgebreddd.p9" > "$1/launchd.txt" 2>&1; ps -axo pid,ppid,command > "$1/ps.txt"; screencapture -x "$1/screen-last.png"', 'sh', out]);
  spawnSync('pkill', ['-f', exe]);
  sshd.kill(); daemon.close(); feed.close(); feed.closeAllConnections(); daemon.closeAllConnections();
}
process.exit(0);
