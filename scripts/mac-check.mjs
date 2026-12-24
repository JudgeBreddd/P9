// Runs the packaged Mac app as a person would: installs it from its .dmg, connects to a remote over the Mac's own ssh, closes
// and reopens the window, takes an update and finds the old version kept. For a throwaway Mac (GitHub's) after package:mac:
// it writes to /Applications, ~/.ssh and ~/.local/share/p9. The remote is this Mac: its own sshd on a spare port and a
// stand-in for P9's daemon that answers /health, since P9 does not run on a Mac yet.
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { createReadStream } from 'node:fs';
import { appendFile, chmod, mkdir, readFile, readdir, stat, writeFile } from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { _electron } from '@playwright/test';
import { shareRoot } from '../apps/desktop/rollback.mjs';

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

// The next version, as a release has it: the .zip and its latest-mac.yml.
const next = spawnSync('pnpm', ['dlx', 'electron-builder@26.15.3', '--mac', 'zip', '--' + process.arch, '--publish', 'never', '-c.detectUpdateChannel=false',
  '-c.directories.output=dist/mac-next', '-c.extraMetadata.version=' + NEXT, '-c.publish.provider=github', '-c.publish.owner=o', '-c.publish.repo=r'],
{ cwd: root, stdio: 'inherit', env: { ...process.env, CSC_FOR_PULL_REQUEST: 'true' } });
if (next.status !== 0) throw new Error('the next version did not build');

const dmg = (await readdir(path.join(root, 'dist', 'mac'))).find((name) => name.endsWith('.dmg')), app = '/Applications/P9 Event Horizon.app';
const volume = /(\/Volumes\/.*)$/m.exec(run('hdiutil', 'attach', '-nobrowse', '-readonly', path.join('dist', 'mac', dmg)))[1];
run('ditto', path.join(volume, 'P9 Event Horizon.app'), app);
run('hdiutil', 'detach', '-quiet', volume);
run('codesign', '--verify', '--deep', '--strict', app);
console.log('ok   ' + dmg + ' installed, its signature whole');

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
  const welcome = page.locator('[data-slot="mac-welcome"]');
  await welcome.waitFor({ timeout: 60000 });
  await shot('welcome');
  run('screencapture', '-x', path.join(out, 'screen-welcome.png'));
  await welcome.getByRole('button', { name: 'Connect to studio' }).click();
  await until('connected to a remote over ssh', () => page.evaluate(() => window.p9.getStatus()).then((r) => r.status === 'ok' && r.mode === 'server'));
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
  if (['idle', 'error'].includes((await state()).state)) await page.evaluate(() => window.p9.updates({ check: true }));
  await Promise.race([gone, sleep(180000).then(async () => { throw new Error('no update: ' + JSON.stringify(await state().catch(() => null))); })]);
  console.log('ok   Update now quit P9');
  const plist = (bundle) => run('/usr/libexec/PlistBuddy', '-c', 'Print :CFBundleShortVersionString', path.join(bundle, 'Contents', 'Info.plist')).trim();
  await until('the new version is in place', () => plist(app) === NEXT);
  if (plist(path.join(shareRoot(), 'previous.app')) !== version) throw new Error('the old version was not kept');
  console.log('ok   the old version is kept');
  await until('P9 opened again by itself', () => run('pgrep', '-f', exe));
  if (spawnSync('xattr', ['-p', 'com.apple.quarantine', app]).status === 0) throw new Error('the update carries a quarantine mark');
  console.log('ok   the update carries no quarantine mark');
  await sleep(12000);
  run('screencapture', '-x', path.join(out, 'screen-updated.png'));
  run('pgrep', '-f', exe);
  console.log('ok   the new version still runs');
} finally {
  spawnSync('sh', ['-c', 'cp "$HOME/Library/Application Support/"*/p9-update.log "$1/" 2>/dev/null; screencapture -x "$1/screen-last.png"', 'sh', out]);
  spawnSync('pkill', ['-f', exe]);
  sshd.kill(); daemon.close(); feed.close(); feed.closeAllConnections(); daemon.closeAllConnections();
}
process.exit(0);
