// Dev Focus editor host: VSCodium's remote extension host (REH), started by the desktop on loopback only.
// It runs extensions, terminals and language servers as you; their direct disk writes are "runs as you, not guarded" (SECURITY.md surface 5).
import { spawn, spawnSync } from 'node:child_process';
import { appendFile, chmod, lstat, mkdir, mkdtemp, readdir, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { createHash, randomBytes } from 'node:crypto';
import { createReadStream, createWriteStream, existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { childEnv } from '../server/child-env.mjs';
import { descendants, processStart, SLICE, stillAlive, windowsJobCommand } from '../server/process-tree.mjs';

// os.homedir(), not a named import: the server's test daemon swaps os.homedir for its fixture home (test/home-fixture.mjs).
const home = os.homedir(), win = process.platform === 'win32', mac = process.platform === 'darwin';
// Windows: per user under %LOCALAPPDATA%\P9 (no admin), beside the daemon's own state.
export const EDITOR_DIR = win ? path.join(process.env.LOCALAPPDATA ?? path.join(home, 'AppData', 'Local'), 'P9') : path.join(home, '.local', 'share', 'p9');
// The one VSCodium REH P9 is tested with (1.121.03429, docs/guide.md has the download and its SHA-256).
export const EDITOR_COMMIT = '824c4c46a288b839f13b24022655329c2aeb9f81';
// D5 (threat model row 52): the REH download for each system and processor, with the SHA-256 VSCodium publishes beside it
// (the guide has x64's). P9_EDITOR_SERVER_URL/_SHA256 are for tests only; they give no more than P9_EDITOR_HOST already does.
const REH = 'https://github.com/VSCodium/vscodium/releases/download/1.121.03429/vscodium-reh-';
// VSCodium builds no server for Windows on Arm: Windows 11 there runs the x64 one, node.exe included, under its own emulation.
const WINDOWS_REH = [REH + 'win32-x64-1.121.03429.tar.gz', 'a51e6290115ac813ea547d406162db56737de575ebe64a6ebd37c08b6b98ae6b'];
export const EDITOR_DOWNLOADS = {
  x64: [REH + 'linux-x64-1.121.03429.tar.gz', '9b27e6957f7cca9b52686eb9866db131e75d37d180ea5ba0f6cdf44b799f75d9'],
  arm64: [REH + 'linux-arm64-1.121.03429.tar.gz', '30713cc768ac2727731484d6fcc93b56a1cc0a102dc4c9bc92eff1d7c4d37282'],
  'darwin-x64': [REH + 'darwin-x64-1.121.03429.tar.gz', '3d1c8fe48cfa968a8bf36216da46904e04fb15942c6a3dc9823426c8e2ed267e'],
  'darwin-arm64': [REH + 'darwin-arm64-1.121.03429.tar.gz', 'e0b41d232c072fa6ed33c3a965838eead015fa02a6a8eede2c734aaa45398c1b'],
  'win32-x64': WINDOWS_REH,
  'win32-arm64': WINDOWS_REH,
};
export const OPEN_LOG = win ? path.join(EDITOR_DIR, 'state', 'open-in-vscode.jsonl') : path.join(home, '.local', 'state', 'p9', 'open-in-vscode.jsonl');
const LOOPBACK = '127.0.0.1';
// Windows 11's own tar by its full path: Git's tar, when it is first on PATH, reads C:\ as the name of a remote machine.
const TAR = win ? path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe') : 'tar';

// O250, O258: the editor keeps its open files and file tree under its address, 127.0.0.1:<port>, so an editor's port is the
// same at each start. Listens on the first free of: kept (the ports it had before, the last one first), one picked from its
// name and the next 19 (less others, the ports kept for other editors), then any (never one of others). With a server, it
// stays listening (the remote editor's relay); without, the port is only found free and handed to the editor host.
export async function stablePort(name, kept = [], others = new Set(), server = null) {
  const listener = server ?? net.createServer();
  const near = 20000 + createHash('sha256').update(String(name)).digest().readUInt16BE(0) % 12000;
  let refused = null;
  for (const port of [...kept, ...Array.from({ length: 20 }, (_, i) => near + i).filter(p => !others.has(p)), 0, 0, 0]) {
    refused = await new Promise(resolve => listener.once('error', resolve).listen(port, LOOPBACK, () => resolve(null)));
    // Any port (0) can be another editor's kept one: the system knows only the ports listened on now.
    if (!refused && others.has(listener.address().port)) { refused = new Error('port-kept'); await new Promise(resolve => listener.close(resolve)); }
    if (!refused) break;
  }
  if (refused) throw refused;
  const port = listener.address().port;
  if (!server) await new Promise(resolve => listener.close(resolve));
  return port;
}

// ponytail: the host dies with the app (Phase 9 makes sessions persistent).
// Windows: the host runs in a Job Object made at process creation (scripts/windows-host.ps1 -Mode Job, as chats do); the
// PowerShell owner holds the only job handle, so ending it closes the handle and Windows kills the whole tree.
const windowsHosts = new Map();
// A Mac has neither a scope nor a job: the host leads its own process group, and what it started is listed (ps) when it stops.
const macHosts = new Map();
const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
// Ends the process at pid, its group and all it started, terminals that left the group included: SIGTERM, then SIGKILL for
// what is left after a second. Synchronous, and true only when ps confirms that nothing is left. start: its start time, when
// the pid comes from a file and may be another program's by now: nothing is signalled unless ps confirms it is the same one.
export function endHostTree(pid, start = null) {
  const under = descendants(pid), all = [{ pid, start: start ?? processStart(pid) }, ...under ?? []];
  let left = stillAlive(all);
  if (!left && start) return false;
  if (left && !left.some((each) => each.pid === pid)) return true;
  for (const signal of ['SIGTERM', 'SIGKILL']) {
    for (const each of [-pid, ...(left ?? [{ pid }]).map((p) => p.pid)]) try { process.kill(each, signal); } catch { /* already gone */ }
    for (let tries = 0; tries < 10 && (left = stillAlive(all))?.length !== 0; tries++) pause(100);
  }
  return under !== null && left?.length === 0;
}
// A P9 that crashed leaves its Mac editor running (Linux's service manager and Windows' job end theirs). Each running editor
// has a record in its data folder; one whose P9 is gone is ended at the next start. One whose P9 still runs is left alone.
const RECORD = /^host-[\w-]+\.json$/;
export function endLeftHosts(data) {
  for (const name of readdirSync(data).filter((each) => RECORD.test(each))) {
    const file = path.join(data, name);
    let host = null;
    try { host = JSON.parse(readFileSync(file, 'utf8')); } catch { /* cut short by the crash: nothing to go by */ }
    const known = Number.isSafeInteger(host?.pid) && host.pid > 1 && host.start;
    if (known && stillAlive([{ pid: host.owner, start: host.ownerStart }])?.length !== 0) continue;
    if (!known || endHostTree(host.pid, host.start)) rmSync(file, { force: true });
  }
}
// Stops the host's scope and waits; if systemd cannot stop it in time, kills everything in it, with systemd or without. Synchronous so a quit handler can use it.
// The .scope suffix matters: a bare name means name.service, which does not exist, and the stop silently does nothing.
// unit: a bare name is the desktop's scope; a name ending in .service is the daemon's editor (startEditorHost service).
export function stopEditorHost(unit) {
  const full = unit.endsWith('.service') ? unit : unit + '.scope';
  if (win) {
    const owner = windowsHosts.get(unit);
    windowsHosts.delete(unit);
    if (!owner) return true;
    owner.kill('SIGKILL');
    // libuv's signal 0 reads the exit code, so a dead owner whose handle Node still holds reads as gone.
    // ponytail: this waits for the owner only. Windows ends the job's processes just after (measured 0-10 ms, 6 runs on
    // Windows desktop, 2026-10-17); waiting for them too would need the owner to hand back a job handle.
    for (let tries = 0; tries < 50; tries++) {
      try { process.kill(owner.pid, 0); } catch { return true; }
      pause(100);
    }
    console.error('p9: editor host ' + unit + ' may have survived its job owner being killed');
    return false;
  }
  if (mac) {
    const host = macHosts.get(unit);
    macHosts.delete(unit);
    if (!host) return true;
    const ended = endHostTree(host.child.pid);
    if (ended) rmSync(host.record, { force: true });
    else console.error('p9: editor host ' + unit + ' may have survived SIGKILL');
    return ended;
  }
  const stopped = spawnSync('systemctl', ['--user', 'stop', full], { stdio: 'ignore', timeout: 10000 });
  if (stopped.status === 0) return true;
  spawnSync('systemctl', ['--user', 'kill', '--signal=SIGKILL', full], { stdio: 'ignore', timeout: 5000 });
  // Last resort without systemd: the kernel kills everything in the scope's cgroup, then the cgroup itself says whether it emptied.
  // The path is known because the host is started with --slice=SLICE (process-tree.mjs). ponytail: if this fails too, nothing a user process
  // can do is left; the quit goes on and the host may run until logout (logged, SECURITY.md). Not done: refusing the quit
  // (event.preventDefault in will-quit) would trap the user in an app that cannot close.
  // A process started outside the user manager (over SSH, or GitHub's runner service) has no user@ in its own cgroup;
  // systemd's standard path for this user's manager is the fallback.
  const slice = readFileSync('/proc/self/cgroup', 'utf8').match(/^0::(.*\/user@\d+\.service)\//m)?.[1]
    ?? '/user.slice/user-' + process.getuid() + '.slice/user@' + process.getuid() + '.service';
  const scope = slice && path.join('/sys/fs/cgroup', slice, SLICE, full);
  if (scope && existsSync(path.dirname(scope))) {
    try { writeFileSync(path.join(scope, 'cgroup.kill'), '1'); } catch {}
    for (let tries = 0; tries < 20; tries++) {
      // populated counts the whole subtree, so a process left in a child cgroup still reads as running.
      let events = '';
      try { events = readFileSync(path.join(scope, 'cgroup.events'), 'utf8'); } catch (error) { if (error.code === 'ENOENT') return true; }
      if (/^populated 0$/m.test(events)) return true;
      pause(100);
    }
  }
  console.error('p9: editor host ' + unit + ' may have survived stop, kill and cgroup.kill');
  return false;
}

// Writes the dev view lets through to the host's data folder are unguarded, so the real path must be a plain file there:
// not a symlink, and not a hardlink (a second name for a workspace file). ponytail: checked just before the write; a link
// swapped in between wins, and only code already running as the user could plant one.
// kind 'name' (rename, delete, mkdir act on the last name itself, never through it): only the real folder is checked.
export async function hostWritable(data, file, kind = 'write') {
  if (typeof file !== 'string' || !path.isAbsolute(file)) return false;
  const [root, parent] = await Promise.all([realpath(data), realpath(path.dirname(file))]).catch(() => []);
  if (!parent || !(parent + path.sep).startsWith(root + path.sep)) return false;
  if (kind === 'name') return true;
  const found = await lstat(path.join(parent, path.basename(file))).catch(error => (error.code === 'ENOENT' ? null : undefined));
  return found === null || (found !== undefined && found.isFile() && found.nlink === 1);
}

// The caller may pick the unit name first, so it can register the quit handler before the host exists.
// socket: a Unix socket path instead of a loopback port (the daemon's editor for Server mode, reached through the tunnel).
// port: the loopback port (stablePort's); 0 is any. Taken by the time the host listens, the start fails with editor-host-port-taken.
export async function startEditorHost({ host = process.env.P9_EDITOR_HOST ?? path.join(EDITOR_DIR, 'codium-server'), address = LOOPBACK, data = path.join(EDITOR_DIR, 'editor'),
  unit = 'p9-editor-host-' + randomBytes(4).toString('hex'), timeout = 30000, signal, socket, port: listen = 0, service = false } = {}) {
  if (address !== LOOPBACK) throw new Error('editor-host-loopback-only');
  if (process.platform !== 'linux' && !win && !mac) throw new Error('editor-host-unsupported-platform');
  const commit = JSON.parse(await readFile(path.join(host, 'product.json'), 'utf8')).commit;
  if (commit !== EDITOR_COMMIT) throw new Error('editor-host-commit-mismatch');
  await mkdir(data, { recursive: true, mode: 0o700 });
  if (win) userOnly(data, true); else await chmod(data, 0o700);
  if (mac) endLeftHosts(data);
  // The token goes in an owner-only file: any local user can read a process's argv. A new file each start, so an old
  // file's looser mode never carries over.
  const token = randomBytes(32).toString('hex'), tokenFile = path.join(data, 'connection-token');
  await rm(tokenFile, { force: true });
  await writeFile(tokenFile, token, { mode: 0o600, flag: 'wx' });
  if (win) userOnly(tokenFile);
  // A transient scope or service (Linux) or Job Object (Windows) holds the whole tree (extension host, pty host, language servers),
  // so stopping it leaves nothing behind; a Mac has endHostTree. Windows and a Mac run the REH's node directly: its
  // bin/codium-server only does that, and Windows' .cmd would need a shell.
  // service (Linux, the daemon's editor): a scope keeps its starter's NoNewPrivileges and umask, and the daemon's unit has
  // NoNewPrivileges=yes and UMask=0077, so sudo failed in a Dev Focus terminal and its files came out owner-only. A transient
  // service is started by the user's systemd instead, with neither and with the user's login umask, like the Terminal tab's
  // tmux server (terminals.mjs). The whole editor server gets it, extensions included: they run as the user anyway, as in an
  // editor the user starts. --pipe keeps the server's output on this child, which lives until the service ends; env -i
  // gives the service exactly childEnv(), as the scope had. Agents' tool shells stay in their scopes, flag and umask kept.
  // A Mac's daemon has the same umask, from its plist, and no such flag: a sh gives the editor the usual one and becomes it.
  const usualUmask = service && mac ? ['/bin/sh', '-c', 'umask 022; exec "$@"', 'sh'] : [];
  service &&= !win && !mac;
  const name = service ? unit + '.service' : unit;
  const server = win || mac ? [path.join(host, win ? 'node.exe' : 'node'), path.join(host, 'out', 'server-main.js')]
    : service ? ['systemd-run', '--user', '--pipe', '--quiet', '--collect', '--service-type=exec', '--same-dir', '--slice=' + SLICE, '--unit=' + name, '--',
      '/usr/bin/env', '-i', ...Object.entries(childEnv()).map(([key, value]) => key + '=' + value), path.join(host, 'bin', 'codium-server')]
      : ['systemd-run', '--user', '--scope', '--quiet', '--collect', '--slice=' + SLICE, '--unit=' + unit, path.join(host, 'bin', 'codium-server')];
  const argv = [...usualUmask, ...server,
    ...(socket ? ['--socket-path', socket] : ['--host', LOOPBACK, '--port', String(listen)]), '--connection-token-file', tokenFile, '--user-data-dir', path.join(data, 'data'),
    // Server state (workspaceStorage, which the Python extension writes on activation) defaults to ~/.vscodium-server, outside
    // the folder the dev view lets through; keep all of it in the owner-only data folder.
    '--server-data-dir', path.join(data, 'server'),
    '--extensions-dir', path.join(data, 'extensions'), '--disable-telemetry', '--accept-server-license-terms'];
  const full = win ? windowsJobCommand(argv) : argv;
  // signal: a quit before systemd has made the scope (so stopping it finds nothing) still kills the server itself.
  const child = spawn(full[0], full.slice(1), { shell: false, stdio: ['ignore', 'pipe', 'pipe'], env: childEnv(), signal, killSignal: 'SIGKILL', windowsHide: true, detached: mac });
  if (win) windowsHosts.set(unit, child);
  if (mac && child.pid) {
    const record = path.join(data, 'host-' + unit + '.json');
    macHosts.set(unit, { child, record });
    writeFileSync(record, JSON.stringify({ pid: child.pid, start: processStart(child.pid), owner: process.pid, ownerStart: processStart(process.pid) }), { mode: 0o600 });
    // It ended by itself: what is left of its group goes now, before the system gives its pid to another program.
    child.once('exit', () => { try { process.kill(-child.pid, 'SIGKILL'); } catch { /* none left */ } macHosts.delete(unit); rmSync(record, { force: true }); });
  }
  const port = await new Promise((resolve, reject) => {
    let output = '';
    const timer = setTimeout(() => reject(new Error('editor-host-timeout')), timeout);
    // A port taken between the pick and the listen: the host logs the error and keeps running without listening.
    const taken = () => { if (!socket && /Error: listen (EADDRINUSE|EACCES)/.test(output)) { clearTimeout(timer); reject(new Error('editor-host-port-taken')); } };
    child.stdout.on('data', chunk => {
      output += chunk;
      const match = /Extension host agent listening on (\S+)\s/.exec(output);
      if (match) { clearTimeout(timer); resolve(socket ? null : Number(match[1])); } else taken();
    });
    child.stderr.on('data', chunk => { output += chunk; taken(); });
    child.once('error', error => { clearTimeout(timer); reject(error); });
    child.once('exit', code => { clearTimeout(timer); reject(new Error('editor-host-exited: ' + code + ' ' + output.slice(-400))); });
  }).then(port => { if (signal?.aborted) throw new Error('editor-host-quit'); return port; })
    .catch(error => { stopEditorHost(name); throw error; });
  child.stdout.resume();
  child.stderr.resume();
  return { port, socket, token, commit, unit, data, alive: () => child.exitCode === null && child.signalCode === null, stop: () => stopEditorHost(name) };
}

// Why Dev Focus did not start, as the page names it: the editor server is missing, is another release, or (anything else)
// failed to start. Only the first two can be fixed with the install button.
export const editorProblem = error => error?.code === 'ENOENT' && /product\.json/.test(error.message) ? 'missing'
  : error?.message === 'editor-host-commit-mismatch' ? 'other-release' : 'failed';
export const editorDownload = (platform = process.platform, arch = process.arch) => {
  if (process.env.P9_EDITOR_SERVER_URL) return [process.env.P9_EDITOR_SERVER_URL, process.env.P9_EDITOR_SERVER_SHA256];
  return EDITOR_DOWNLOADS[platform === 'linux' ? arch : platform + '-' + arch] ?? null;
};

// Server mode's Dev Focus (threat model row 50): the server's daemon runs one REH on an owner-only Unix socket in its state
// folder, and the desktop reaches it through the tunnel's second forward. Its own data folder, so an editor the desktop app
// runs on the same computer never shares its token file. One start or install at a time; a host that exited starts again.
export function daemonEditor({ socket, unit, host, data = path.join(EDITOR_DIR, 'editor-server'), start = startEditorHost, install = installEditorHost }) {
  let queue = Promise.resolve(), running = null;
  const name = win || mac ? unit : unit + '.service'; // as startEditorHost names it: only Linux has a service
  const serial = job => (queue = queue.then(job, job));
  return {
    start: () => serial(async () => {
      if (running?.alive()) return running;
      // A daemon that died left its editor's service behind, whose fixed name a new one cannot take, and maybe its socket,
      // which the REH will not bind over. systemd removes the state folder on a crash, so the socket alone does not say.
      stopEditorHost(name);
      running = null;
      await rm(socket, { force: true });
      running = await start({ host, data, unit, socket, service: true });
      // The REH binds with the user's umask; owner-only like daemon.sock (the state folder is 0700 as well).
      await chmod(socket, 0o600);
      return running;
    }),
    install: () => serial(async () => {
      if (running?.alive()) throw new Error('editor-running');
      return install();
    }),
    writable: async (file, kind) => Boolean(running?.alive()) && hostWritable(data, file, kind),
    stop: () => { if (running) stopEditorHost(name); running = null; },
  };
}

// Windows refuses to move a folder while a program holds a file in it, and an antivirus reads each file just written: tried
// again for up to 30 s there, then the refusal stands.
async function moved(from, to) {
  for (let tries = 1; ; tries++) {
    try { return await rename(from, to); } catch (error) {
      if (!win || tries >= 60 || !['EPERM', 'EACCES', 'EBUSY'].includes(error.code)) throw error;
      await new Promise(resolve => setTimeout(resolve, 500));
    }
  }
}

// Installs the pinned REH into dir/codium-server: download to a temp folder inside dir, check the SHA-256 while writing,
// unpack with tar (no shell), check product.json's commit, then move any old folder aside (kept) and rename the new one in.
// Any failure leaves the existing install as it was and no temp folder behind.
export async function installEditorHost({ dir = EDITOR_DIR, download = editorDownload(), max = 200 * 1024 * 1024, timeout = 600000 } = {}) {
  if (!download) throw new Error('editor-download-unavailable');
  const [url, sha256] = download;
  await mkdir(dir, { recursive: true, mode: 0o700 });
  // P9 quit during an install leaves its temp folder: the name carries the process id, and one whose process is gone is removed.
  for (const name of await readdir(dir)) {
    const pid = Number(/^\.editor-download-(\d+)-/.exec(name)?.[1]);
    if (!pid) continue;
    try { process.kill(pid, 0); } catch (error) {
      if (error.code === 'ESRCH') await rm(path.join(dir, name), { recursive: true, force: true }).catch(() => {});
    }
  }
  const temp = await mkdtemp(path.join(dir, '.editor-download-' + process.pid + '-'));
  try {
    const file = path.join(temp, 'reh.tar.gz'), hash = createHash('sha256');
    // An absolute path is the copy the installed app carries (item 16, all but a source checkout): read from disk, checked the same way as a download.
    const source = path.isAbsolute(url) ? createReadStream(url)
      : await fetch(url, { signal: AbortSignal.timeout(timeout) }).then(response => response.ok && response.body ? Readable.fromWeb(response.body) : null, () => null);
    if (!source) throw new Error('editor-download-failed');
    let size = 0;
    await pipeline(source, async function* (chunks) {
      for await (const chunk of chunks) {
        if ((size += chunk.length) > max) throw new Error('editor-download-too-big');
        hash.update(chunk);
        yield chunk;
      }
    }, createWriteStream(file, { mode: 0o600 })).catch(error => { throw new Error(error.message === 'editor-download-too-big' ? error.message : 'editor-download-failed'); });
    if (hash.digest('hex') !== sha256) throw new Error('editor-download-mismatch');
    const target = path.join(temp, 'codium-server');
    await mkdir(target);
    const code = await new Promise(resolve => spawn(TAR, ['-xzf', file, '-C', target], { shell: false, stdio: 'ignore', windowsHide: true })
      .once('error', () => resolve(-1)).once('exit', resolve));
    if (code !== 0) throw new Error('editor-unpack-failed');
    const commit = await readFile(path.join(target, 'product.json'), 'utf8').then(text => JSON.parse(text).commit, () => null);
    if (commit !== EDITOR_COMMIT) throw new Error('editor-host-commit-mismatch');
    const final = path.join(dir, 'codium-server');
    if (existsSync(final)) await moved(final, final + '.replaced-' + Date.now());
    await moved(target, final);
    return { installed: final };
  } finally {
    await rm(temp, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); // retries: Windows, as moved()
  }
}

// Windows' 0o700 and 0o600 do nothing: replace the ACL with one full-control entry for the current user, inherited by
// what is created inside (a file's grant has no inheritance flags: with them, icacls leaves its ACL empty). whoami.exe by full path (a Git Bash or MSYS whoami on PATH has no /user).
function userOnly(target, folder = false) {
  const who = spawnSync(path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'whoami.exe'), ['/user', '/fo', 'csv', '/nh'], { encoding: 'utf8', timeout: 10000, windowsHide: true });
  const sid = /"(S-1-[\d-]+)"/.exec(who.stdout ?? '')?.[1];
  if (!sid) throw new Error('editor-host-acl: no user SID');
  // /reset first: /inheritance:r drops only inherited entries, so an explicit grant on a folder left from before would stay.
  for (const args of [['/reset'], ['/inheritance:r', '/grant:r', '*' + sid + (folder ? ':(OI)(CI)F' : ':F')]]) {
    const grant = spawnSync('icacls', [target, ...args, '/q'], { encoding: 'utf8', timeout: 10000, env: childEnv(), windowsHide: true });
    if (grant.status !== 0) throw new Error('editor-host-acl: ' + (grant.stderr || grant.stdout).trim());
  }
}

// Windows' code.cmd is a batch file (a shell would be needed to run it); Code.exe sits one folder above it and takes -g too.
export function windowsCode(environment = process.env) {
  const dirs = (Object.entries(environment).find(([key]) => key.toLowerCase() === 'path')?.[1] ?? '').split(';').filter(Boolean);
  for (const dir of dirs) if (existsSync(path.join(dir, 'code.cmd')) && existsSync(path.join(dir, '..', 'Code.exe'))) return path.resolve(dir, '..', 'Code.exe');
  return 'Code.exe';
}

// "Open in VS Code": one click opens the file at the line and appends why to a log the retirement gate counts.
// Containment is checked on real paths, so a symlink inside the workspace cannot point VS Code outside it. A name with a
// colon-number part (notes:12) is refused: code -g would read it as a line number. On Windows any colon after the drive
// is refused: it names an NTFS alternate stream (a.txt:x).
export async function openInCode({ workspace, name, line, reason, code = process.env.P9_CODE ?? (win ? windowsCode() : mac ? '/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code' : '/usr/bin/code') }) {
  if (typeof name !== 'string' || !Number.isSafeInteger(line) || line < 1 || typeof reason !== 'string' || !reason.trim() || reason.length > 500) return { ok: false, error: 'request-refused' };
  const [real, file] = await Promise.all([realpath(workspace), realpath(path.resolve(workspace, name))]).catch(() => []);
  if (!file || !file.startsWith(real + path.sep) || file.split(':').slice(1).some(part => /^\d+$/.test(part))
    || (win && file.slice(2).includes(':'))) return { ok: false, error: 'request-refused' };
  // Logged before the spawn, so a click that opens VS Code is always counted.
  await mkdir(path.dirname(OPEN_LOG), { recursive: true, mode: 0o700 });
  await appendFile(OPEN_LOG, JSON.stringify({ time: new Date().toISOString(), file: name, line, reason: reason.trim() }) + '\n', { mode: 0o600 });
  const error = await new Promise(resolve => {
    const child = spawn(code, ['-g', file + ':' + line], { shell: false, detached: true, stdio: 'ignore' });
    child.once('spawn', () => { child.unref(); resolve(null); });
    child.once('error', resolve);
  });
  if (error) return { ok: false, error: error.code ?? 'spawn-failed' };
  return { ok: true };
}
