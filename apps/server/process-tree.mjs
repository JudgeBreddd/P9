import { spawn, execFile } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { childEnv } from './child-env.mjs';

const run = promisify(execFile);
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
// In the packaged app the desktop's copy of this module is in app.asar, which PowerShell cannot read; it uses the
// daemon's copy of the script, resources/daemon/scripts (release r2 R2-1). A no-op for the daemon and for source runs.
export const hostScript = (url) => fileURLToPath(new URL('../../scripts/windows-host.ps1', url)).replace(/app\.asar(?=[\\/])/, 'daemon');
const host = hostScript(import.meta.url);

// The systemd slice every P9 scope runs in: chats and button runs here, the Dev Focus editor host (apps/desktop/editor-host.mjs).
// One name, so the host's last-resort cgroup kill looks where the host was started (v0.1.6 moved the start to p9.slice and
// left the kill path on app.slice, so it never found the scope).
export const SLICE = 'p9.slice';
// A scope needs only this user's systemd manager, not the session bus: systemd-run --user and systemctl --user reach the
// manager on its own socket first, so a machine without dbus-user-session (a Proxmox container, say) still gets scopes.
export const hasUserManager = (runtime = process.env.XDG_RUNTIME_DIR) => process.platform === 'linux' && !!runtime
  && existsSync(path.join(runtime, 'systemd', 'private'));
// The 4 GB cap holds only when the user manager has the memory controller, which a container may not pass on to it. A
// layout other than systemd's usual one is assumed to have it, so P9 never warns on a guess.
export const memoryDelegated = (uid = process.getuid?.(), root = '/sys/fs/cgroup') => {
  try { return readFileSync(path.join(root, 'user.slice', `user-${uid}.slice`, `user@${uid}.service`, 'cgroup.controllers'), 'utf8').split(/\s+/).includes('memory'); }
  catch { return true; }
};

export const lookup = (environment, name) => Object.entries(environment).find(([key]) => key.toLowerCase() === name.toLowerCase())?.[1];
// A Windows system program by its full path, so a PATH entry of the same name is never run instead.
export const system32 = (file, environment = process.env) => path.win32.join(lookup(environment, 'SystemRoot') || 'C:\\Windows', 'System32', file);

// O23: with WSL installed, System32\bash.exe and WindowsApps\bash.exe are WSL launchers, and System32 comes early on PATH,
// so a bare bash or sh (a Mission button's cmd) ran in WSL, where Doctor hung. For those two names both folders are
// skipped and Git for Windows' own bin is the fallback; no Git Bash means command-not-found, never WSL.
const wslFolders = (environment) => [path.win32.join(lookup(environment, 'SystemRoot') || 'C:\\Windows', 'System32'),
  ...(lookup(environment, 'LOCALAPPDATA') ? [path.win32.join(lookup(environment, 'LOCALAPPDATA'), 'Microsoft', 'WindowsApps')] : [])]
  .map((folder) => path.win32.resolve(folder).toLowerCase());

export function resolveWindowsExecutable(executable, environment = process.env, fileExists = existsSync) {
  if (path.win32.isAbsolute(executable) || /[\\/]/.test(executable)) return executable;
  const pathValue = lookup(environment, 'path') ?? '';
  const suppliedExtension = path.win32.extname(executable).toLowerCase();
  if (suppliedExtension && !['.exe', '.com', '.cmd', '.bat'].includes(suppliedExtension)) throw new Error(`command-not-found:${executable}`);
  const extensions = suppliedExtension ? [''] : ['.exe', '.com', '.cmd', '.bat'];
  const unix = /^(bash|sh)(\.exe)?$/i.test(executable) ? executable.toLowerCase().replace(/\.exe$/, '') : null;
  const skip = unix ? wslFolders(environment) : [];
  for (const directory of pathValue.split(';').filter(Boolean)) {
    if (skip.includes(path.win32.resolve(directory).toLowerCase())) continue;
    for (const extension of extensions) {
      const candidate = path.win32.resolve(directory, executable + extension);
      if (fileExists(candidate)) return candidate;
    }
  }
  if (unix) {
    const git = path.win32.join(lookup(environment, 'ProgramFiles') || 'C:\\Program Files', 'Git', 'bin', unix + '.exe');
    if (fileExists(git)) return git;
  }
  throw new Error(`command-not-found:${executable}`);
}

// A .cmd or .bat (npm, pnpm) runs only through cmd.exe, which parses its line again (D3). Every part goes inside double
// quotes, where & | < > ^ are plain text, and a part holding a quote, % or a line break is refused, so nothing in it can
// end the quoting or expand a variable. verbatim: the caller passes the line unchanged (Node's windowsVerbatimArguments).
export function windowsArgv(argv, environment = process.env, fileExists = existsSync) {
  const executable = resolveWindowsExecutable(argv[0], environment, fileExists);
  if (!/\.(cmd|bat)$/i.test(executable)) return { argv: [executable, ...argv.slice(1)], verbatim: false };
  const parts = [executable, ...argv.slice(1)];
  if (parts.some((part) => /["%\r\n\0]/.test(part))) throw new Error(`unsafe-batch-argument:${path.win32.basename(executable)}`);
  const cmd = system32('cmd.exe', environment);
  return { argv: [cmd, '/d', '/s', '/v:off', '/c', '"' + parts.map((part) => `"${part}"`).join(' ') + '"'], verbatim: true };
}

// mode Job: the host waits on the child inside a kill-on-close Job Object (detach: what the child starts leaves it, W1).
// Console: it starts the child in a new console window and exits at once (a registry terminal button on Windows, D1).
// Launch: the same with no window, for an app or a page (W2). Both start the child outside the daemon's job.
// line: the caller's own command line after the executable, passed unchanged (a shell's /c line).
export function windowsJobCommand(argv, environment = childEnv(), mode = 'Job', detach = false, line = false) {
  const { argv: resolved, verbatim: batch } = windowsArgv(argv, environment), verbatim = batch || line;
  const payload = Buffer.from(JSON.stringify({ argv: resolved, env: environment, ...(verbatim ? { verbatim } : {}), ...(detach ? { detach } : {}) })).toString('base64');
  // PowerShell by its full path: a bare name is looked for in the child's working folder first.
  return [system32('WindowsPowerShell\\v1.0\\powershell.exe', environment), '-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
    '-File', host, '-Mode', mode, '-Payload', payload];
}

// Windows owns the process tree through a Job Object. Linux chat uses a systemd scope; other launches use a process group.
// hold (holders.mjs argv): a chat's agent runs under its holder, so it can outlive the daemon during an update. Scopes only.
export function launchTree(argv, cwd, { instance = 'run', prefix = 'p9-chat', scope = false, stdio = 'pipe', detach = false, env, verbatim = false, shared = false, hold = null } = {}) {
  let full = argv, unit = null, job = false, detached = true;
  // env (O48): names added for this one child after the allow list. Never a secret: on Windows it rides the command line.
  if (process.platform === 'win32') {
    full = windowsJobCommand(argv, { ...childEnv(), ...env }, 'Job', detach, verbatim);
    job = true;
    detached = false;
  } else if (scope && hasUserManager()) {
    unit = `${prefix}-${instance}-${randomUUID()}`;
    // ponytail: each chat is capped at 4 GiB; raise MemoryMax if a real session ever needs more.
    // shared: one process holds many chats (chat.mjs pools), so its cap is a share of the machine's memory, and an OOM kill
    // of one chat's command leaves the scope (and every other chat in it) running instead of stopping it.
    const limits = shared ? ['-p', 'MemoryMax=60%', '-p', 'OOMPolicy=continue'] : ['-p', 'MemoryMax=4G'];
    full = ['systemd-run', '--user', '--scope', '--quiet', '--collect', '--slice=' + SLICE, '--unit', unit, ...limits,
      '-p', 'TimeoutStopSec=2', '--', ...(hold ? hold(unit, argv) : argv)];
  }
  const child = spawn(full[0], full.slice(1), { cwd, env: { ...childEnv(), ...env }, shell: false, detached, stdio });
  return { child, unit, job };
}

// A failed query counts as active, so Stop never reports success it could not confirm.
async function scopeActive(unit) {
  try { return ['active', 'activating', 'deactivating', 'reloading'].includes((await run('systemctl', ['--user', 'is-active', unit + '.scope'], { env: childEnv(), timeout: 1000 })).stdout.trim()); }
  catch (error) {
    const state = String(error.stdout ?? '').trim();
    return !['inactive', 'failed', 'unknown'].includes(state);
  }
}

export async function stopScopes(prefix, instance, owned = new Set()) {
  // launchTree cannot create a scope without the bus either; Phase 9's gate separately requires the real bus.
  if (!hasUserManager()) return 'stopped';
  const active = async () => {
    try {
      const { stdout } = await run('systemctl', ['--user', 'list-units', '--plain', '--no-legend',
        '--state=active,activating,deactivating,reloading', `${prefix}-${instance}-*.scope`], { env: childEnv(), timeout: 1000 });
      return stdout.split('\n').map((line) => line.trim().split(/\s+/)[0]).filter((unit) => unit && !owned.has(unit));
    } catch { return null; }
  };
  let left = await active();
  if (left?.length) {
    await run('systemctl', ['--user', 'stop', ...left], { env: childEnv(), timeout: 2000 }).catch(() => {});
    for (let i = 0; i < 20 && (left = await active())?.length; i++) await wait(50);
  }
  return left?.length === 0 ? 'stopped' : 'cleanup-failed';
}

export async function endTree({ child, unit, job }) {
  if (unit) {
    await run('systemctl', ['--user', 'stop', unit + '.scope'], { env: childEnv(), timeout: 1000 }).catch(() => {});
    for (let i = 0; i < 20 && await scopeActive(unit); i++) await wait(50);
    return (await scopeActive(unit)) ? 'cleanup-failed' : 'stopped';
  }
  if (job) {
    if (child.exitCode === null && child.signalCode === null) child.kill();
    for (let i = 0; i < 40 && child.exitCode === null && child.signalCode === null; i++) await wait(25);
    // The PowerShell owner holds the only job handle. Its confirmed exit closes the handle and Windows kills the job.
    return child.exitCode !== null || child.signalCode !== null ? 'stopped' : 'cleanup-failed';
  }
  const alive = () => { try { process.kill(-child.pid, 0); return true; } catch (error) { return error.code === 'EPERM'; } };
  for (const signal of ['SIGTERM', 'SIGKILL']) {
    try { process.kill(-child.pid, signal); } catch { /* already gone */ }
    for (let i = 0; i < 20 && alive(); i++) await wait(25);
  }
  return alive() ? 'cleanup-failed' : 'stopped';
}
