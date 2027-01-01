// Windows with no P9 window open, in an update of all linked machines (fleet-engine.mjs): this daemon downloads the release's
// own installer, checks it against that release's latest.yml as the app's updater does, waits for the running turns and
// starts it silently. The installer ends this daemon, puts the new one in place and starts it (scripts/installer.nsh).
// It runs outside the daemon's job, or it would end with it, and opens no window: nobody had one open.
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { childEnv } from './child-env.mjs';
import { system32, windowsJobCommand } from './process-tree.mjs';
import { RELEASE_FILES } from './update.mjs';
import { unitOf, windowsStateRoot, windowsTaskName } from './windows.mjs';

export const DOWNLOADS = 'https://github.com/JudgeBreddd/P9/releases/download/';
export const DOWNLOAD_MS = 60 * 60_000;
const MAX_INSTALLER = 1024 ** 3, INSTALL_MS = 15 * 60_000;
// A window tells the daemon every 5 s that it is open: one that is up is known by then, so it is asked and never closed.
const WINDOW_MS = 20_000;
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Only the daily daemon the installer itself put there: a source checkout, a dev daemon or a hand-started one is not its to replace.
export const installedDaemon = ({ state, platform = process.platform, node = process.execPath, root = windowsStateRoot() }) => platform === 'win32' && unitOf(state) === 'p9-foundation'
  && node.toLowerCase().startsWith(path.win32.join(root, 'daemon').toLowerCase() + '\\');

// electron-builder's file: each installer is a block under files: with its url and sha512 (scripts/merge-latest.mjs).
export function installerHash(text, version, name) {
  if (/^version: (.+)$/m.exec(text)?.[1] !== version) return null;
  const block = text.split(/^ {2}- /m).slice(1).find((part) => /^url: (.+)$/m.exec(part)?.[1] === name);
  return /^ +sha512: ([A-Za-z0-9+/]{86}==)$/m.exec(block ?? '')?.[1] ?? null;
}

// After the installer, whatever it ended with, the task is started: if it failed halfway, the daemon it ended comes back.
// A task already running stays as it is.
export function installCommand(file, env = childEnv()) {
  const quoted = (text) => "'" + text.replaceAll("'", "''") + "'";
  const script = `try { $p = Start-Process -FilePath ${quoted(file)} -ArgumentList '--updated','/S' -PassThru; $p.WaitForExit() } finally { & ${quoted(system32('schtasks.exe', env))} /Run /TN ${quoted(windowsTaskName('p9-foundation'))} }`;
  return [system32('WindowsPowerShell\\v1.0\\powershell.exe', env), '-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')];
}
export function launch(file) {
  const [command, ...args] = windowsJobCommand(installCommand(file), childEnv(), 'Hidden');
  return new Promise((resolve) => {
    const child = spawn(command, args, { env: childEnv(), stdio: 'ignore', windowsHide: true });
    child.once('error', () => resolve(false));
    child.once('exit', (code) => resolve(code === 0));
  });
}

// update: update.mjs. start(version, at, opened): opened() is true once a window is open here, which is then asked instead.
export function createWindowsUpdate({ ownership, update, downloads = DOWNLOADS, arch = process.arch, run = launch, up = () => process.uptime() * 1000, installMs = INSTALL_MS }) {
  const folder = path.join(ownership, 'update'), mark = path.join(folder, 'windows-install.json');
  let job = null; // { version, state, turns?, error? }
  const get = async (version, name, ms) => {
    const response = await fetch(`${downloads}v${version}/${name}`, { signal: AbortSignal.timeout(ms) });
    if (!response.ok) throw new Error('HTTP ' + response.status);
    return response;
  };
  async function install(mine, at, opened, wanted = async () => true) {
    const { version } = mine, name = `p9-event-horizon-${version}-${RELEASE_FILES['windows-' + arch]}`, file = path.join(folder, name);
    const fail = (error, detail = '') => { console.error(`p9 update to ${version} failed: ${error}${detail && ' (' + detail + ')'}`); Object.assign(mine, { state: 'failed', error }); };
    for (const old of await readdir(folder)) if (old.endsWith('.exe')) await rm(path.join(folder, old), { force: true });
    try {
      const want = installerHash(await (await get(version, 'latest.yml', 60_000)).text(), version, name);
      if (!want) return fail('installer-not-listed');
      const hash = createHash('sha512'); let size = 0;
      await pipeline((await get(version, name, DOWNLOAD_MS)).body, async function* (chunks) {
        for await (const chunk of chunks) { if ((size += chunk.length) > MAX_INSTALLER) throw new Error('too-large'); hash.update(chunk); yield chunk; }
      }, createWriteStream(file, { mode: 0o600 }));
      if (hash.digest('base64') !== want) { await rm(file, { force: true }); return fail('installer-changed'); }
    } catch (error) { await rm(file, { force: true }); return fail('download-failed', String(error.message).slice(0, 200)); }
    while (up() < WINDOW_MS) await wait(Math.min(1000, WINDOW_MS - up()));
    if (!await wanted()) return fail('press-stopped');
    mine.state = 'waiting-turns'; mine.turns = 0;
    const ended = await update.turnsEnd((n) => { mine.turns = n; }, () => !opened());
    if (opened()) { if (ended) update.letGo(); mine.state = 'window'; return; }
    if (!ended) return fail('turn-never-ended');
    // Before the start: the daemon that comes back, if it is still the old version, knows this approval was tried.
    await writeFile(mark, JSON.stringify({ version, at }), { mode: 0o600 });
    mine.state = 'restarting';
    if (!await run(file)) { update.letGo(); return fail('installer-not-started'); }
    await wait(installMs); // the installer ends this daemon long before
    update.letGo(); fail('install-not-finished');
  }
  return {
    async start(version, at, opened, wanted) {
      if (job && !['failed', 'window'].includes(job.state)) return { error: 'update-running' };
      await mkdir(folder, { recursive: true, mode: 0o700 });
      const tried = await readFile(mark, 'utf8').then(JSON.parse).catch(() => null);
      if (tried?.version === version && tried.at === at) return { error: 'install-not-finished' };
      const mine = job = { version, state: 'downloading' };
      void install(mine, at, opened, wanted).catch((error) => { update.letGo(); console.error('p9 update to ' + version + ': ' + (error?.message ?? error)); Object.assign(mine, { state: 'failed', error: 'install-failed' }); });
      return null;
    },
    // window: a window was opened meanwhile, so nothing was installed and it is asked.
    state: (version) => (job?.version === version ? { state: job.state, ...(job.state === 'waiting-turns' ? { turns: job.turns } : {}), ...(job.error ? { error: job.error } : {}) } : null),
  };
}
