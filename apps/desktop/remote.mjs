// Server mode (threat model row 50): the window talks to a P9 daemon on another machine through the user's own ssh.
// One `ssh -N` forwards the server daemon's Unix socket, its Dev Focus editor's (editor.sock) and its macro preview's (pv.sock), to
// sockets in an owner-only folder here; that folder also gets the server's desktop.json, socket path rewritten, so every daemonRequest(state, ...) works unchanged.
// ssh is run with fixed argv (no shell here) and BatchMode: keys or an agent only, never a password prompt. A remote with no
// key gets one login with the password (ssh-login.mjs, threat model row 78); every call here then rides it (ControlPath).
// After that login the person may say yes to P9's own key (row 79): every call then offers it too (sshOptions).
// Windows: its OpenSSH has no control master, so the login's password is held in memory instead (sshCall).
import { spawn, execFile } from 'node:child_process';
import { lstat, mkdir, readdir, readFile, rm, writeFile, chmod } from 'node:fs/promises';
import { existsSync, mkdirSync, lstatSync, chmodSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import net from 'node:net';
import { createHash, randomBytes } from 'node:crypto';
import { health, forgetCredentials, RESTART_UNIT, RESTART_GRACE } from '../server/daemon-client.mjs';
import { LABEL } from '../server/launchd.mjs';
// The admin password's shape (row I2): one line, at most 1024 characters. Also remote-install.mjs's.
export const PASSWORD = (value) => typeof value === 'string' && value.length > 0 && value.length <= 1024 && !/[\0\r\n]/.test(value);

// A Host alias or host name: no leading dash (ssh would read it as an option), no spaces, no shell characters.
export const HOST = /^[A-Za-z0-9_][A-Za-z0-9_.@-]{0,252}$/;
// The owner-only folder for that login's control socket (and its askpass helper while it asks); %C: ssh's hash of the host.
export const CONTROL_DIR = path.join(process.env.XDG_RUNTIME_DIR || os.tmpdir(), 'p9-ssh-' + (process.getuid?.() ?? 0));
const WINDOWS = process.platform === 'win32';
// Where a forward ends here: daemon.sock and editor.sock in the state folder, or on Windows a named pipe per state folder
// (its OpenSSH cannot listen on a Unix socket, and node there reaches only pipes by path).
export const forwardPath = (state, name, windows = WINDOWS) => windows
  ? '\\\\.\\pipe\\p9-remote-' + createHash('sha256').update(state.toLowerCase()).digest('hex').slice(0, 20) + '-' + name
  : path.join(state, name + '.sock');
// A free loopback port; the ssh after it refuses a taken one (ExitOnForwardFailure) and the connect is retried.
const freePort = () => new Promise((resolve, reject) => {
  const probe = net.createServer().once('error', reject).listen(0, '127.0.0.1', () => { const { port } = probe.address(); probe.close(() => resolve(port)); });
});
// Review 2 M2: only our own real folder, as sshLogin checks; one another user made first (os.tmpdir() when XDG_RUNTIME_DIR
// is unset) could hold a socket that answers as the server, so then no sharing at all.
// Kept once true under XDG_RUNTIME_DIR (review item 27), a folder only this user can write in; under os.tmpdir() a cleaner
// could remove ours and another user make it again, so there it is checked on every ssh start.
let owned = false;
const ownControl = () => {
  if (owned) return true;
  try {
    mkdirSync(CONTROL_DIR, { recursive: true, mode: 0o700 });
    const folder = lstatSync(CONTROL_DIR);
    if (!folder.isDirectory() || folder.uid !== process.getuid()) return false;
    chmodSync(CONTROL_DIR, 0o700);
    owned = !!process.env.XDG_RUNTIME_DIR && CONTROL_DIR.startsWith(process.env.XDG_RUNTIME_DIR + path.sep);
    return true;
  } catch { return false; }
};
// Windows' OpenSSH has no control master. P9_SSH_NO_MASTER=1 takes that path on any platform, so the tests can run it
// (source checkouts only, as P9_SSH: a packaged main.mjs removes it).
export const noMaster = () => WINDOWS || process.env.P9_SSH_NO_MASTER === '1';
const control = () => noMaster() ? [] : ['-o', 'ControlPath=' + (ownControl() ? CONTROL_DIR + '/%C' : 'none')];
// U6 (threat model row 50 U6): trust on first use. An unknown host key is accepted and recorded; a changed one still refuses (CHANGED).
export const TOFU = ['-o', 'StrictHostKeyChecking=accept-new'];
const SSH_OPTIONS = ['-o', 'BatchMode=yes', ...TOFU, '-o', 'ConnectTimeout=10', '-o', 'ServerAliveInterval=15', '-o', 'ServerAliveCountMax=3'];
// Row 79: P9's own key (main sets the path; ssh-login.mjs makes it only after a yes). Any IdentityFile on the command line
// stops ssh trying its default key files, so the ones that exist are listed first, in ssh's order: the person's keys still go first.
let KEY = null;
export const useKey = (file) => { KEY = file; };
// The environment every ssh here starts with: this app's own. The daemon passes the allow-list its other programs get.
let ENV = () => process.env;
export const useEnv = (make) => { ENV = make; };
export const sshEnv = () => ENV();
const DEFAULT_KEYS = ['id_rsa', 'id_ecdsa', 'id_ecdsa_sk', 'id_ed25519', 'id_ed25519_sk', 'id_xmss', 'id_dsa'];
const identity = () => KEY && existsSync(KEY)
  ? [...DEFAULT_KEYS.map(k => path.join(os.homedir(), '.ssh', k)).filter(existsSync), KEY].flatMap(f => ['-o', 'IdentityFile=' + f]) : [];
export const sshOptions = () => [...SSH_OPTIONS, ...control(), ...identity()];
// What ssh writes when key-only login is refused or the host key is not known yet: then the password window can log in.
export const LOGIN = /Permission denied|Host key verification failed|No more authentication methods/;
// Row 78: the host key differs from the one known_hosts has. Checked before LOGIN (it ends in the same failed line): never a
// password window or a yes, only ssh-host-key-changed and the known_hosts line ssh pointed at (printable, at most 300 long).
export const CHANGED = /REMOTE HOST IDENTIFICATION HAS CHANGED/;
export const knownHostsLine = (err) => { const m = /Offending \S+ key in ([^\x00-\x1f\x7f]{1,300}):(\d{1,7})$/m.exec(err); return m ? { file: m[1], line: Number(m[2]) } : null; };
const changed = (err) => Object.assign(new Error('ssh-host-key-changed'), { knownHosts: knownHostsLine(err) });
// Why an ssh read failed: key-only login refused is the password window's cue. keysOnly: this ssh cannot ask through P9
// (askable below), so a remote that refuses every key needs one from this computer (ssh-key-needed), and how to add one; an
// unknown host key there is not that, so it stays server-unreachable.
const KEYLESS = /Permission denied|No more authentication methods/;
// ssh names what the remote would take: one that lists no kind of password login can't be opened with a password.
const NO_PASSWORD = /Permission denied \((?![^)]*(?:password|keyboard-interactive))[^)]*\)/;
export const sshFailure = (err, keysOnly = false) => CHANGED.test(err) ? changed(err)
  : Object.assign(new Error(!LOGIN.test(err) ? 'server-unreachable' : !keysOnly ? 'ssh-login-needed' : KEYLESS.test(err) ? 'ssh-key-needed' : 'server-unreachable'), { noPassword: NO_PASSWORD.test(err) });
// With no control master the password goes through SSH_ASKPASS_REQUIRE=force, OpenSSH 8.4 and later. Windows 10's own ssh
// (OpenSSH_for_Windows_7.7p1) is older and would read a hidden console instead, so there P9 stays keys only. `ssh -V` once
// per ssh program; a version it cannot read counts as too old. A -V that fails, times out or can't start (an antivirus scan on first run)
// counts as too old for that connect only: it is not kept, so the next connect reads it again.
export const asksForce = (version) => { const m = /OpenSSH\S*?_(\d+)\.(\d+)/.exec(version); return !!m && Number(m[1]) * 100 + Number(m[2]) >= 804; };
const versions = new Map();
const askable = (ssh) => {
  if (!noMaster()) return Promise.resolve(true); // the control master's login has no such need
  if (!versions.has(ssh)) versions.set(ssh, new Promise((resolve) => execFile(ssh, ['-V'], { timeout: 10000, windowsHide: true, env: ENV() }, (error, out, err) => {
    if (error) versions.delete(ssh);
    resolve(asksForce(String(err) + String(out)));
  })).catch(() => { versions.delete(ssh); return false; }));
  return versions.get(ssh);
};

// SECURITY.md "Server mode ssh passwords": with no control master, the password the login used is held here, in memory,
// per host, for the window session, and given to each later ssh call to that host through a fresh askpass. Forgotten when
// ssh itself fails a connect to that host (connectServer) and when P9 quits (main.mjs). Never on a command line, in the env or a file.
const held = new Map();
export const holdPassword = (host, password) => { if (noMaster() && HOST.test(host) && PASSWORD(password)) held.set(host, password); };
export const forgetPassword = (host) => { if (host === undefined) held.clear(); else held.delete(host); };
export const holdsPassword = (host) => held.has(host);

// SSH_ASKPASS (row 78). ssh runs the helper, this app run as Node; it sends ssh's prompt and a newline to P9 over a socket
// with a random name (a Unix socket, 0600, in this user's own folder; Windows: a named pipe) and writes the answer on its
// stdout, a pipe to ssh. No answer: it exits 1, which stops ssh asking. P9 answers only after the newline, so a client that
// can only read (another Windows user's default access to a pipe) gets nothing. Windows runs a .cmd, and cmd reads its
// command line as commands, so ssh's prompt is never given to it there (ASKING keeps keyboard-interactive text away too).
// answer(prompt) -> the text, or null. -> { env, close() }, or null when the folder is not this user's own.
const HELPER = "const c=require('net').connect(process.argv[3]);let o='';c.on('connect',()=>c.write(String(process.argv[2]||'').replace(/[\\r\\n]/g,' ')+'\\n'));"
  + "c.setEncoding('utf8').on('data',d=>{o+=d});c.on('end',()=>{if(!o)process.exit(1);process.stdout.write(o+'\\n')});c.on('error',()=>process.exit(1))";
const q = (s) => "'" + String(s).replaceAll("'", "'\\''") + "'";
// The Windows helper: cmd reads %name% as a variable even in quotes, so a % in the app's path or TEMP is doubled.
export const askpassCmd = (exec, script, sock) => { const p = (s) => '"' + String(s).replaceAll('%', '%%') + '"'; return '@set ELECTRON_RUN_AS_NODE=1\r\n@' + p(exec) + ' ' + p(script) + ' "" ' + p(sock) + '\r\n'; };
// A window force-stopped mid-login leaves its askpass files (ask-<id>, .cmd, .js, .sock) and the login's ask-<id>.log
// here. At start, those older than an hour go: a login is killed after 5 minutes and removes its own, so another P9's
// login in progress is never one of them (a tunnel's helper is used only at its login). Only this user's own folder is
// swept; the control sockets beside them are left. A file that will not go (busy on Windows) is skipped.
// A link job's folder, link-<pid>-<id>, holds the other machine's credentials: it goes once that process is gone, whatever its age.
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (error) { return error.code !== 'ESRCH'; } };
export async function sweepAsks(dir = CONTROL_DIR, now = Date.now()) {
  if (!WINDOWS) { const folder = await lstat(dir).catch(() => null); if (!folder?.isDirectory() || folder.uid !== process.getuid()) return []; }
  const names = (await readdir(dir).catch(() => [])).filter((n) => /^(ask-[0-9a-f]+(\.(cmd|js|sock|log))?|link-\d+-[0-9a-f]+)$/.test(n)), gone = [];
  for (const name of names) {
    const file = path.join(dir, name), st = await lstat(file).catch(() => null);
    const job = /^link-(\d+)-/.exec(name);
    if (!st || (job ? !st.isDirectory() || alive(Number(job[1])) : st.isDirectory() || now - st.mtimeMs <= 3600_000)) continue;
    try { await rm(file, { force: true, recursive: !!job }); gone.push(name); } catch (error) { console.error('p9: ' + name + ' was not removed:', error.code ?? error.message); }
  }
  return gone;
}
export async function askpass(answer, dir = CONTROL_DIR) {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  if (!WINDOWS) { // Windows: os.tmpdir() is the user's own; it has no uid to check
    const folder = await lstat(dir);
    if (!folder.isDirectory() || folder.uid !== process.getuid()) return null; // another user's folder: never ours to use
    await chmod(dir, 0o700);
  }
  const id = randomBytes(12).toString('hex'), base = path.join(dir, 'ask-' + id);
  const sock = WINDOWS ? '\\\\.\\pipe\\p9-askpass-' + id : base + '.sock', helper = WINDOWS ? base + '.cmd' : base;
  const server = net.createServer((c) => {
    let prompt = '', asked = false;
    c.setEncoding('utf8').on('error', () => {}).on('data', async (d) => {
      if (asked) return;
      prompt += d;
      if (prompt.length > 4096) return c.destroy();
      if (!prompt.includes('\n')) return;
      asked = true;
      const text = await Promise.resolve(answer(prompt.slice(0, Math.min(prompt.indexOf('\n'), 2000)))).catch(() => null);
      c.end(typeof text === 'string' ? text : '');
    });
  });
  await new Promise((resolve, reject) => server.once('error', reject).listen(sock, resolve));
  const close = () => { server.close(); return Promise.all([helper, base + '.js', ...(WINDOWS ? [] : [sock])].map((f) => rm(f, { force: true }))); };
  try {
    if (!WINDOWS) await chmod(sock, 0o600);
    await writeFile(base + '.js', HELPER, { mode: 0o600 });
    await writeFile(helper, WINDOWS ? askpassCmd(process.execPath, base + '.js', sock)
      :'#!/bin/sh\nELECTRON_RUN_AS_NODE=1 exec ' + q(process.execPath) + ' ' + q(base + '.js') + ' "$1" ' + q(sock) + '\n', { mode: 0o700 });
  } catch (error) { await close(); throw error; }
  return { env: { SSH_ASKPASS: helper, SSH_ASKPASS_REQUIRE: 'force', DISPLAY: process.env.DISPLAY || ':0' }, close };
}
// The options a call with a held password runs with, before the rest (ssh takes an option's first value): it may ask, once,
// and only for password login, so a server's keyboard-interactive text never reaches the Windows helper. Not publickey:
// keys were already tried (BatchMode), and the helper never sees ssh's prompt, so a key's passphrase question would get
// the server password. The askpass listens until that ssh ends (for the tunnel, the whole connection) and answers once.
export const PASSWORD_ONLY = ['-o', 'PreferredAuthentications=password'];
export const ASKING = ['-o', 'BatchMode=no', '-o', 'NumberOfPasswordPrompts=1', ...PASSWORD_ONLY];
// Every ssh call to host goes through here: run (execFile or spawn) with ssh and argv as given, plus, when a password is held
// for host, ASKING and an askpass that answers it once from memory, closed when ssh ends. -> the child. An ssh that can't start
// gives its error to callback, or throws without one, whichever way node reports it.
export async function sshCall(run, ssh, host, argv, options = {}, callback) {
  const password = held.get(host);
  let given = false;
  const ask = password ? await askpass(() => given ? null : (given = true, password)).catch(() => null) : null;
  options = { windowsHide: true, env: ENV(), ...options };
  let child;
  try { child = run(ssh, ask ? [...ASKING, ...argv] : argv, ask ? { ...options, env: { ...options.env, ...ask.env } } : options, ...(callback ? [callback] : [])); }
  catch (error) {
    await ask?.close().catch(() => {});
    if (!callback) throw error;
    callback(error, '', '');
    return {};
  }
  child.on('error', () => {}); // an ssh that can't start says so before a caller that awaits this can listen
  if (ask) child.once('close', () => ask.close().catch(() => {}));
  return child;
}
// Whether an execFile error is ssh's own (it exits 255, was stopped, or never ran) and not the other machine's answer.
export const sshFailed = (error) => typeof error.code !== 'number' || error.code === 255;
// What the server runs over ssh: its runtime folder, then its desktop credentials. The server's login shell expands $XDG_RUNTIME_DIR;
// a non-tty ssh session can come without it (seen on a server), so systemd's own default /run/user/<uid> stands in.
// exit 0: a server that answers always succeeds, so an ssh failure is server-unreachable and a missing file is server-no-p9.
// Background mode (threat model row I1: no service there, by the person's choice or because linger was refused): with no
// service's desktop.json and the background marker there, READ starts P9 with its start script first (it does nothing while
// one runs) and reads the folder that one uses. So every connect, a reconnect too, starts a P9 that stopped when idle.
const RUN = '"$HOME/.local/share/p9/run"';
// REREAD: the same read that starts nothing, for the credentials again after a 401 (#517 review 4: a Disconnect and turn
// off landing while it runs stays off).
// MAC: a Mac has no runtime folder of its own, and P9 there keeps its files in the user's .p9 folder (apps/server/launchd.mjs macPlaces).
const MAC = 'if [ ! -e "$r/p9-foundation/desktop.json" ] && [ -e "$HOME/.p9/p9-foundation/desktop.json" ] && [ "$(uname -s)" = Darwin ]; then r="$HOME/.p9"; fi; ';
const read = (up) => 'r="${XDG_RUNTIME_DIR:-/run/user/$(id -u)}"; b=' + RUN + '; if [ ! -e "$r/p9-foundation/desktop.json" ] && [ -f "$b/background" ]; then r="$b";' + (up ? ' sh "$b/start" up >&2 || true;' : '') + ' fi; ' + MAC
  + 'printf "%s\\n" "$r"; if [ "$r" = "$b" ] && grep -qx slim=1 "$b/start" 2>/dev/null; then echo slim; fi; cat "$r/p9-foundation/desktop.json" 2>/dev/null; exit 0';
export const READ = read(true), REREAD = read(false);

// The machine menu's state for a saved remote that is not in use: is a P9 running there? It checks desktop.json exists, never
// reads it (the cookie stays there). Fixed argv, no shell here, BatchMode, 4 s to connect, 8 s in all; only three words come back.
// A background-mode P9 (row I1) counts as there: it may be stopped, and connecting starts it.
export const PROBE = 'r="${XDG_RUNTIME_DIR:-/run/user/$(id -u)}"; ' + MAC + '{ test -e "$r/p9-foundation/desktop.json" || test -f ' + RUN + '/background; } && echo p9; exit 0';
export const probeServer = (host, ssh = 'ssh') => new Promise(resolve => sshCall(execFile, ssh, host, ['-o', 'BatchMode=yes', ...TOFU, '-o', 'ConnectTimeout=4', ...control(), ...identity(), host, PROBE], { timeout: 8000 },
  (error, out) => resolve(error ? 'unreachable' : out.trim() === 'p9' ? 'p9' : 'no-p9')));

// Host aliases from ~/.ssh/config (no wildcards, no negations), for the Settings list. Include files are not followed.
// ponytail: Include lines are skipped; a host only in an included file can still be typed in.
export async function sshHosts(file = path.join(os.homedir(), '.ssh', 'config')) {
  const text = await readFile(file, 'utf8').catch(() => '');
  const hosts = text.split('\n').map(line => /^\s*Host\s+(.+)$/i.exec(line)?.[1].trim().split(/\s+/) ?? []).flat();
  return [...new Set(hosts.filter(h => HOST.test(h)))];
}

// Whom ssh would log in to for host, as its own questions name it (`ssh -G`: the person's config applied, nothing connected),
// and whether another machine is on the way. An answer it cannot read counts as proxied, with a name no question has.
export const sshTarget = (host, ssh = 'ssh') => new Promise((resolve) => execFile(ssh, ['-G', host], { timeout: 10000, windowsHide: true, env: ENV() }, (error, out) => {
  const has = (key) => new RegExp('^' + key + ' (.+)$', 'm').exec(error ? '' : out)?.[1].trim(), via = (key) => (has(key) ?? 'none') !== 'none';
  const user = has('user'), name = has('hostkeyalias') ?? has('hostname');
  resolve(user && name ? { user, host: name, proxied: via('proxyjump') || via('proxycommand') } : { user: '', host: '', proxied: true });
}));

// Where a host's forward lives: the same path on every reconnect, so main's state folder stays valid across a drop.
export const serverFolder = (host, runtime = process.env.XDG_RUNTIME_DIR || os.tmpdir()) => path.join(runtime, 'p9-server', host);

function readServer(host, ssh, signal, script) {
  // 60 s: a background start waits up to 30 s for its daemon.
  return new Promise((resolve, reject) => sshCall(execFile, ssh, host, [...sshOptions(), host, script], { timeout: 60000, maxBuffer: 65536, signal }, (error, out, err) => {
    // No ssh program on this computer: said as such, not as an unreachable remote.
    // answered: ssh got in and the shell there failed (ssh's own failures exit 255), as Windows' does with this script.
    // An abort (P9 quits, or a newer attempt) is not ssh refusing: it keeps a held password (connectServer).
    if (error) return error.code === 'ENOENT' ? reject(new Error('ssh-missing')) : error.name === 'AbortError' ? reject(error) : askable(ssh).then((asks) => reject(Object.assign(sshFailure(err, !asks), { answered: typeof error.code === 'number' && error.code !== 255 })));
    // U8: a slim line before the JSON marks the Temporary remote's small P9 (remote-install.mjs slimScript).
    let [runtime, ...rest] = out.split('\n');
    const slim = rest[0] === 'slim';
    if (slim) rest = rest.slice(1);
    let credentials;
    try { credentials = JSON.parse(rest.join('\n')); } catch { return reject(new Error('server-no-p9')); }
    if (!/^\/[\w./-]+$/.test(runtime) || runtime.includes('..') || typeof credentials?.cookie !== 'string' || typeof credentials.csrf !== 'string') return reject(new Error('server-no-p9'));
    resolve({ remoteSocket: runtime + '/p9-foundation/daemon.sock', remoteEditor: runtime + '/p9-foundation/editor.sock', remotePreview: runtime + '/p9-foundation/pv.sock', credentials: { cookie: credentials.cookie, csrf: credentials.csrf }, background: runtime.endsWith('/.local/share/p9/run'), slim });
  }).then((child) => child.stdin?.end())); // PowerShell as the login shell there may wait for its end
}

// remoteMode(host, action): Keep P9 running there, Yes ('keep': linger for the user's own account, then the service) or No
// ('release': the service off, then the background daemon); start's own steps (scripts/background.sh). Fixed argv, BatchMode.
// password: keep only, the admin password the person typed (row I2), for loginctl enable-linger <user> where linger needs an
// admin: stdin's first line, never the command. -> { phase, command? }: phase 'ok' | 'refused' (linger needs an admin there;
// command: the one the password would run) | 'wrong-password' | 'not-allowed' | 'no-start' (a P9 installed before this) | 'mac' (one way to run there) | 'full' (U8: a slim
// Temporary P9 there, which Keep replaces with the full one: main.mjs runs the full install) | 'failed'.
export function remoteMode(host, action, ssh = 'ssh', password = null) {
  if (!HOST.test(host) || !['keep', 'release'].includes(action) || (password !== null && (action !== 'keep' || !PASSWORD(password)))) return Promise.resolve({ phase: 'failed' });
  const command = '[ "$(uname -s)" != Darwin ] || { echo P9_MODE mac; exit 0; }; b=' + RUN + '; [ -f "$b/start" ] || { echo P9_MODE no-start; exit 0; }; sh "$b/start" ' + action + (password !== null ? ' admin' : '');
  return new Promise(resolve => {
    sshCall(execFile, ssh, host, [...sshOptions(), host, command], { timeout: 180000 }, (error, out) => {
      const admin = /^P9_ADMIN (wrong-password|not-allowed)$/m.exec(out ?? '')?.[1];
      const phase = admin ?? /^P9_(?:KEEP|RELEASE|MODE) (ok|refused|no-start|mac|full)$/m.exec(out ?? '')?.[1] ?? 'failed';
      const shown = /^P9_ADMIN command (loginctl enable-linger [\w.-]+)$/m.exec(out ?? '')?.[1];
      resolve({ phase, ...(phase === 'refused' && shown && { command: shown }) });
    }).then(child => {
      child.stdin?.on('error', () => {});
      child.stdin?.end(password !== null ? password + '\n' : '');
    });
  });
}

// remoteDeps(host): tmux or ssh missing on a remote that runs P9 (row 61 on a remote). The remote's start script computes
// the command (deps.mjs there). No password: { phase: 'admin', command } to show, or 'none'; with one, that command run
// through p9_admin there: 'ok', 'wrong-password', 'not-allowed' or 'failed'. Fixed argv, BatchMode, the password on stdin.
export function remoteDeps(host, ssh = 'ssh', password = null) {
  if (!HOST.test(host) || (password !== null && !PASSWORD(password))) return Promise.resolve({ phase: 'failed' });
  const command = 'b=' + RUN + '; [ -f "$b/start" ] || { echo P9_DEPS no-start; exit 0; }; sh "$b/start" deps' + (password !== null ? ' admin' : '');
  return new Promise(resolve => {
    sshCall(execFile, ssh, host, [...sshOptions(), host, command], { timeout: password !== null ? 600000 : 60000 }, (error, out) => {
      const admin = /^P9_ADMIN (wrong-password|not-allowed)$/m.exec(out ?? '')?.[1];
      const shown = password === null && /^P9_ADMIN command (.+)$/m.exec(out ?? '')?.[1];
      resolve(admin ? { phase: admin } : shown ? { phase: 'admin', command: shown } : { phase: /^P9_DEPS (ok|none)$/m.exec(out ?? '')?.[1] ?? 'failed' });
    }).then(child => {
      child.stdin?.on('error', () => {});
      child.stdin?.end(password !== null ? password + '\n' : '');
    });
  });
}

// A Mac's P9 is a LaunchAgent (apps/server/launchd.mjs, whose bootout and reload these are in sh): onMac(steps) runs them there and
// ends, before anything that is Linux's. $s is the service, $p its plist, which the app writes at its first start; without one,
// or with nobody logged in on the Mac's own screen (no gui/<uid> to load it into), there is nothing P9 can start from here.
// Logged in as root it finds no plist, so root's launchd is never touched.
// Every variable is quoted and nothing relies on word splitting: the login shell there is zsh.
const onMac = (steps) => 'if [ "$(uname -s)" = Darwin ]; then g="gui/$(id -u)"; s="$g/' + LABEL + '"; p="$HOME/Library/LaunchAgents/' + LABEL + '.plist"; [ "$(id -u)" != 0 ] || p=; '
  + 'there() { launchctl print "$s" >/dev/null 2>&1; }; '
  // bootout answers before the daemon has gone, and a bootstrap before then is refused: launchd is asked until it has.
  + 'out() { launchctl bootout "$s" >/dev/null 2>&1; i=0; while there; do i=$((i+1)); [ "$i" -lt 60 ] || return 1; sleep 0.5; done; }; '
  + 'up() { launchctl enable "$s" >/dev/null 2>&1; i=0; while [ "$i" -lt 10 ]; do if there; then launchctl kickstart "$s" >/dev/null 2>&1 && return 0; '
  + 'else launchctl bootstrap "$g" "$p" >/dev/null 2>&1 && return 0; fi; i=$((i+1)); sleep 0.5; done; return 1; }; ' + steps + ' fi; ';

// startServer(host): Start P9 there, for a remote that answered without a running P9 (never a terminal command, row I1).
// Its user service if one is installed and P9 is not in background mode, else the background start script. Fixed argv, BatchMode.
// -> 'ok' | 'none' (nothing to start there: Install P9 there) | 'mac' (a Mac whose P9 can't be started from here) | 'failed' (signal aborted too).
export function startServer(host, ssh = 'ssh', signal = undefined) {
  if (!HOST.test(host)) return Promise.resolve('failed');
  const command = onMac('if [ -f "$p" ] && up; then echo P9_START ok; else echo P9_START mac; fi; exit 0;')
    + 'b=' + RUN + '; export XDG_RUNTIME_DIR="${XDG_RUNTIME_DIR:-/run/user/$(id -u)}"; '
    + 'if [ -e "$HOME/.config/systemd/user/p9-foundation.service" ] && [ ! -f "$b/background" ]; then systemctl --user start p9-foundation.service >/dev/null 2>&1; '
    + 'elif [ -f "$b/start" ]; then sh "$b/start" up >/dev/null 2>&1; else echo P9_START none; exit 0; fi && echo P9_START ok || echo P9_START failed';
  return new Promise(resolve => sshCall(execFile, ssh, host, [...sshOptions(), host, command], { timeout: 60000, signal }, (error, out) =>
    resolve(/^P9_START (ok|none|mac)$/m.exec(out ?? '')?.[1] ?? 'failed')));
}

// O8 stopServer(host): Disconnect turns P9 off there (the owner's 2026-11-03 decision), Always on
// and Temporary alike: its user service where one is installed and P9 is not in background mode (stopped, not disabled, so
// it starts again at the remote's next boot), else the background start script's stop. The daemon's own stop (main.mjs
// SIGTERM) ends its agents, terminals and editor. Fixed argv, BatchMode. -> 'ok' | 'none' (no P9 there to stop) | 'failed'.
export function stopServer(host, ssh = 'ssh') {
  if (!HOST.test(host)) return Promise.resolve('failed');
  const command = onMac('if [ ! -f "$p" ]; then echo P9_STOP none; elif out; then echo P9_STOP ok; else echo P9_STOP failed; fi; exit 0;')
    + 'b=' + RUN + '; export XDG_RUNTIME_DIR="${XDG_RUNTIME_DIR:-/run/user/$(id -u)}"; '
    + 'if [ -e "$HOME/.config/systemd/user/p9-foundation.service" ] && [ ! -f "$b/background" ]; then systemctl --user stop p9-foundation.service >/dev/null 2>&1; '
    + 'elif [ -f "$b/start" ]; then sh "$b/start" stop >/dev/null 2>&1; else echo P9_STOP none; exit 0; fi && echo P9_STOP ok || echo P9_STOP failed';
  return new Promise(resolve => sshCall(execFile, ssh, host, [...sshOptions(), host, command], { timeout: 60000 }, (error, out) =>
    resolve(/^P9_STOP (ok|none)$/m.exec(out ?? '')?.[1] ?? 'failed')));
}

// restartServer(host): Restart P9 there, with what runs it there (as startServer picks): its user service where one is installed
// and P9 is not in background mode (Always on), restarted as the local one is (teh.mjs RESTART_UNIT: a hung daemon killed after
// the grace); else the background start script's restart (Temporary, the slim P9 too), which has no unit. Fixed argv, BatchMode.
// XDG_RUNTIME_DIR as startServer sets it: a non-tty ssh session can come without it, and systemctl --user needs it.
export function restartServer(host, ssh = 'ssh') {
  if (!HOST.test(host)) return Promise.resolve(false);
  const command = onMac('[ -f "$p" ] && out && up; exit;')
    + 'b=' + RUN + '; export XDG_RUNTIME_DIR="${XDG_RUNTIME_DIR:-/run/user/$(id -u)}"; '
    + 'if [ -e "$HOME/.config/systemd/user/p9-foundation.service" ] && [ ! -f "$b/background" ]; then set -- p9-foundation.service ' + RESTART_GRACE + '; ' + RESTART_UNIT + '; '
    + 'elif [ -f "$b/start" ]; then sh "$b/start" restart >/dev/null 2>&1; else exit 1; fi';
  return new Promise(resolve => sshCall(execFile, ssh, host, [...sshOptions(), host, command], { timeout: (RESTART_GRACE + 90) * 1000 }, error => resolve(!error)));
}

// connectServer({ host }) -> { state, host, close(), check(), background, slim }. slim: the small Temporary P9 there (U8). background: P9 there runs in background mode (row I1). check() is /health, re-reading the credentials after a server restart. state is a folder holding daemon.sock and editor.sock (the forwards) and desktop.json.
// editor.sock answers only once Dev Focus has asked the server's daemon to start its editor (POST /dev/editor); ssh connects each forwarded socket when it is used.
// editor: false leaves the editor and preview forwards off (the move's tunnel has no use for them). A server older than the
// preview has no pv.sock: its forward stays unused (preview-ipc.mjs says server-old). pv.sock, not preview.sock: no name is
// longer than editor.sock's, so a state folder near the Unix socket path limit still fits. tcp has no preview forward: a
// loopback port would let any local process reach it for the whole connection (preview-ipc.mjs says so on Windows).
// folder: where the forward's files go instead of the host's usual folder, so a second connection to it never takes the first one's.
// onDrop runs when the tunnel ends without close() (lid closed, network gone, server restarted); the caller reconnects.
// signal: aborted when P9 quits, so a forward still waiting for /health is ended too, never left running on its own.
// tcp (Windows): ssh forwards a loopback port to each server socket (Windows OpenSSH has no local Unix socket forward)
// and a relay here carries socketPath's connections to it. Any local process can
// reach the port; the server daemon's cookie still guards every route (threat model row 50, Windows).
// A connect that ssh itself refused forgets the password held for host; the next one asks again. Not one that logged in
// and found no P9 (or none answering yet, or a shell that can't run the read: answered), nor an abort: setUp starts or installs P9 there with the same password.
const SSH_REFUSED = new Set(['ssh-login-needed', 'ssh-host-key-changed', 'ssh-key-needed', 'server-unreachable']);
export const connectServer = (options) => connectOnce(options).catch((error) => { if (SSH_REFUSED.has(error.message) && !error.answered) forgetPassword(options.host); throw error; });
async function connectOnce({ host, ssh = 'ssh', runtime = process.env.XDG_RUNTIME_DIR || os.tmpdir(), editor = true, onDrop = () => {}, signal, tcp = WINDOWS, folder = null }) {
  if (typeof host !== 'string' || !HOST.test(host)) throw new Error('server-host-refused');
  const { remoteSocket, remoteEditor, remotePreview, credentials, background, slim } = await readServer(host, ssh, signal, READ);
  const state = folder ?? serverFolder(host, runtime), parent = path.dirname(state);
  await mkdir(state, { recursive: true, mode: 0o700 });
  await chmod(parent, 0o700); await chmod(state, 0o700);
  const socketPath = forwardPath(state, 'daemon', tcp && WINDOWS), editorSocket = forwardPath(state, 'editor', tcp && WINDOWS), previewSocket = forwardPath(state, 'pv', tcp && WINDOWS);
  await rm(socketPath, { force: true });
  await rm(editorSocket, { force: true });
  await rm(previewSocket, { force: true });
  const save = c => writeFile(path.join(state, 'desktop.json'), JSON.stringify({ ...c, socketPath }), { mode: 0o600 });
  await save(credentials);
  // A restarted server daemon has new credentials, so its /health answers 401; the forward itself survives (one ssh channel per
  // connection). A 401 re-reads them, one read at a time, and asks once more. O248: only a 401: a slow link's late answer
  // (then a 2 s timeout) started an ssh login each time, and the machine menu and Dev Focus waited 15-20 s on it. 10 s, as
  // every other daemon request has: a dead daemon still fails at once (the forward closes).
  // ms bounds the whole check, the 401's ssh read and the second ask included (the request's own timeout is per quiet spell:
  // a trickling answer runs past it). ponytail: a check given up on still ends on its request's own timeout, unseen. A re-read
  // that lands after the tunnel closed saves nothing (the folder may be a newer connection's by then), none starts or runs
  // on after it, and it starts no P9 there (REREAD).
  let reading = null;
  const check = (ms = 10000) => {
    let timer;
    return Promise.race([health(state, ms).catch(async (error) => {
      if (error.status !== 401 || closed) throw error;
      reading ??= readServer(host, ssh, ended.signal, REREAD).then(r => closed || save(r.credentials)).finally(() => { reading = null; });
      await reading;
      return health(state, ms);
    }), new Promise((resolve, reject) => { timer = setTimeout(reject, ms, new Error('timeout')); })]).finally(() => clearTimeout(timer));
  };
  // Not -N: over a password login's control master (row 78) an ssh -N hands its forwards to the master and exits at once, so
  // the tunnel looked dead and P9 never connected. A session waiting on stdin keeps this ssh alive for as long as the
  // connection (its exit is still the drop), and the remote cat ends when it closes.
  const ends = [[socketPath, remoteSocket], ...(editor ? [[editorSocket, remoteEditor]] : []), ...(editor && !tcp ? [[previewSocket, remotePreview]] : [])];
  const relays = [], forwards = [];
  for (const [local, remote] of ends) {
    if (!tcp) { forwards.push('-L', local + ':' + remote); continue; }
    const port = await freePort();
    forwards.push('-L', '127.0.0.1:' + port + ':' + remote);
    const relay = net.createServer(client => {
      const far = net.connect(port, '127.0.0.1');
      client.pipe(far).pipe(client);
      far.on('error', () => client.destroy());
      client.on('error', () => far.destroy());
    });
    await new Promise((resolve, reject) => relay.once('error', reject).listen(local, resolve));
    relays.push(relay);
  }
  const unrelay = () => { for (const relay of relays.splice(0)) relay.close(); };
  // The master keeps a forward it was handed until cancelled, and takes the same one again as already there: one a
  // tunnel before this left (a crash, an older P9) would hold the path with its socket file gone. Cancelled first, then.
  const cancel = () => noMaster() || tcp ? null : new Promise(resolve => execFile(ssh, [...sshOptions(), '-O', 'cancel', ...forwards, host], { timeout: 10000, windowsHide: true, env: ENV() }, () => resolve()));
  await cancel();
  const child = await sshCall(spawn, ssh, host, [...sshOptions(), '-o', 'ExitOnForwardFailure=yes', '-o', 'StreamLocalBindUnlink=yes', '-o', 'StreamLocalBindMask=0177',
    ...forwards, host, 'exec cat >/dev/null'], { stdio: ['pipe', 'ignore', 'ignore'], signal });
  child.on('error', () => {}); // the abort's AbortError; exit follows
  child.stdin.on('error', () => {});
  let closed = false, exited = false, ready = false;
  const ended = new AbortController();
  const remove = () => { forgetCredentials(state); return rm(state, { recursive: true, force: true }); };
  const close = async () => { closed = true; if (!exited) child.kill(); unrelay(); await cancel(); await remove(); };
  // Before ready, the loop below sees exited and closes (awaited); only a drop removes the folder here.
  child.on('exit', () => { exited = true; ended.abort(); unrelay(); if (!closed && ready) { closed = true; remove().catch(() => {}); onDrop(); } });
  // Ready when the server daemon answers /health through the forward; 15 s, the same wait the installer gives a fresh daemon
  // (a deadline: a check can take up to 10 s).
  for (const end = Date.now() + 15000; Date.now() < end;) {
    if (exited || signal?.aborted) break;
    if (await check(Math.max(1, Math.min(10000, end - Date.now()))).then(h => h.status === 'ok', () => false) && !exited && !signal?.aborted) { ready = true; return { state, host, close, check, background, slim }; }
    await new Promise(resolve => setTimeout(resolve, 250));
  }
  await close();
  throw new Error('server-not-answering');
}
