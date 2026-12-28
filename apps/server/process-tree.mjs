import { spawn, execFile, spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, readlinkSync, rmSync, statSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import os from 'node:os';
import path from 'node:path';
import { childEnv } from './child-env.mjs';
import { NEAR_CAP, workingSet } from './heartbeat.mjs';
import { AUTOMATIC } from './memory-limit.mjs';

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
// This user's systemd manager in the cgroup tree, and p9.slice under it.
export const managerDir = (uid = process.getuid?.(), root = '/sys/fs/cgroup') => path.join(root, 'user.slice', `user-${uid}.slice`, `user@${uid}.service`);
export const sliceDir = () => (process.env.P9_TEST_HOME ? process.env.P9_TEST_SLICE : path.join(managerDir(), SLICE));
// All of P9's hard cap now, in bytes: what the kernel holds the slice to, or all RAM with no cap on it. A slice that is not
// there yet is taken at the automatic share.
export function hardCap(dir = sliceDir(), total = os.totalmem()) {
  try { const cap = readFileSync(path.join(dir, 'memory.max'), 'utf8').trim(); return cap === 'max' ? total : Math.min(total, Number(cap) || total); }
  catch { return total * AUTOMATIC / 100; }
}
// A scope needs only this user's systemd manager, not the session bus: systemd-run --user and systemctl --user reach the
// manager on its own socket first, so a machine without dbus-user-session (a Proxmox container, say) still gets scopes.
export const hasUserManager = (runtime = process.env.XDG_RUNTIME_DIR) => process.platform === 'linux' && !!runtime
  && existsSync(path.join(runtime, 'systemd', 'private'));
// The 4 GB cap holds only when the user manager has the memory controller, which a container may not pass on to it. A
// layout other than systemd's usual one is assumed to have it, so P9 never warns on a guess.
export const memoryDelegated = (uid = process.getuid?.(), root = '/sys/fs/cgroup') => {
  try { return readFileSync(path.join(managerDir(uid, root), 'cgroup.controllers'), 'utf8').split(/\s+/).includes('memory'); }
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
// Launch: the same with no window, for an app or a page (W2). Hidden: a console with no window, for a console program.
// All three start the child outside the daemon's job.
// line: the caller's own command line after the executable, passed unchanged (a shell's /c line).
// cap: the job's memory limit in bytes (0 none). status: a file the host rewrites every statusMs with the job's memory
// now and at its peak, its limit, how long ago it last hit the limit and its CPU time, and once more when the child exits.
export function windowsJobCommand(argv, environment = childEnv(), mode = 'Job', detach = false, line = false, { cap = 0, status = null, statusMs = 5000 } = {}) {
  const { argv: resolved, verbatim: batch } = windowsArgv(argv, environment), verbatim = batch || line;
  const payload = Buffer.from(JSON.stringify({ argv: resolved, env: environment, ...(verbatim ? { verbatim } : {}), ...(detach ? { detach } : {}),
    ...(cap ? { mem: cap } : {}), ...(status ? { status, statusMs } : {}) })).toString('base64');
  // PowerShell by its full path: a bare name is looked for in the child's working folder first.
  return [system32('WindowsPowerShell\\v1.0\\powershell.exe', environment), '-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
    '-File', host, '-Mode', mode, '-Payload', payload];
}

// ponytail: each agent tree is capped at 4 GiB; raise it if a real session ever needs more. On a small machine it is less:
// one chat never fills all of P9's own cap, so the kernel ends that chat's command and not the daemon. Windows has no cap
// on P9 as a whole. P9_AGENT_MEM_MAX (bytes) is for tests.
export const chatCap = (hard) => Math.floor(Math.min(4 * 1024 ** 3, 0.75 * hard));
export const agentCap = () => Number(process.env.P9_AGENT_MEM_MAX) || (process.platform === 'linux' ? chatCap(hardCap()) : 4 * 1024 ** 3);
// One process that holds many chats: most of P9's cap, slowed from three quarters of its own, with room left for the daemon.
export const poolCaps = (hard) => ({ max: Math.floor(0.8 * hard), high: Math.floor(0.6 * hard) });
// A tree's end counts as capped when the kernel killed it for memory (oom), a process in its job failed to allocate past
// the cap just before it ended (hit), or its memory when it was stopped (now: working set plus swap, workingSet)
// was where the heartbeat calls it near its cap (NEAR_CAP, 90%). Not 95%: a chat held at its MemoryHigh is reclaimed
// below it over and over, so at a Stop it can be a few percent under. Never a peak from an earlier turn: a scope or job
// can live for days.
export const atCap = (cap) => !!cap && !!(cap.oom || cap.hit || (cap.now > 0 && cap.max > 0 && cap.now >= cap.max * NEAR_CAP));
// How recent a job's last failed allocation must be, when its tree ends, to count as the reason it ended.
const HIT_MS = 10000;

// Windows owns the process tree through a Job Object. Linux chat uses a systemd scope; other launches use a process group.
// hold (holders.mjs argv): a chat's agent runs under its holder, so it can outlive the daemon during an update. Scopes only.
// watch (a chat's agent): its end can be read back. A Linux scope stays listed when it fails (no --collect), so endTree
// reads how it ended and its peak, then clears it; a Windows job writes a status file the heartbeat reads.
export function launchTree(argv, cwd, { instance = 'run', prefix = 'p9-chat', scope = false, stdio = 'pipe', detach = false, env, verbatim = false, shared = false, hold = null, watch = false } = {}) {
  let full = argv, unit = null, job = false, status = null, detached = true;
  // env (O48): names added for this one child after the allow list. Never a secret: on Windows it rides the command line.
  if (process.platform === 'win32') {
    // shared: one process holds many chats (chat.mjs pools), so its cap is a share of the machine's memory. A job counts
    // committed memory, stricter than Linux's resident cap, so other launches (a button's build) stay uncapped as before.
    const cap = !scope ? 0 : shared ? Math.floor(os.totalmem() * 0.6) : watch ? agentCap() : 0;
    if (watch) status = path.join(os.tmpdir(), `p9-job-${randomUUID()}.json`);
    full = windowsJobCommand(argv, { ...childEnv(), ...env }, 'Job', detach, verbatim,
      { cap, status, statusMs: Math.max(1000, Number(process.env.P9_HEARTBEAT_MS) || 5000) });
    job = true;
    detached = false;
  } else if (scope && hasUserManager()) {
    unit = `${prefix}-${instance}-${randomUUID()}`;
    // OOMPolicy: a command the kernel kills for memory ends alone; systemd's default would stop the chat it ran in too, and
    // every other chat in a shared scope.
    // MemoryHigh at 3/4 of the cap, for a chat only: a chat whose file reads fill its cache is slowed while the kernel drops
    // that cache, in its own scope; the slice has no throttle of its own, so the daemon is not (install-service.mjs). A
    // Mission run (a button's build) keeps only its hard cap.
    const cap = agentCap(), pool = shared && poolCaps(hardCap());
    const high = prefix === 'p9-chat' ? ['-p', `MemoryHigh=${Math.floor(cap * 0.75)}`, '-p', 'OOMPolicy=continue'] : [];
    const limits = shared ? ['-p', `MemoryMax=${pool.max}`, '-p', `MemoryHigh=${pool.high}`, '-p', 'OOMPolicy=continue'] : ['-p', `MemoryMax=${cap}`, ...high];
    full = ['systemd-run', '--user', '--scope', '--quiet', ...(watch ? [] : ['--collect']), '--slice=' + SLICE, '--unit', unit, ...limits,
      '-p', 'TimeoutStopSec=2', '--', ...(hold ? hold(unit, argv) : argv)];
  }
  const kills = unit && watch ? oomKills() : null;
  const child = spawn(full[0], full.slice(1), { cwd, env: { ...childEnv(), ...env }, shell: false, detached, stdio, windowsHide: true });
  return { child, unit, job, status, watch, kills };
}

// How many processes the kernel has killed for memory in all of P9's scopes, ended ones included; null when unreadable.
function oomKills() {
  try { return Number(readFileSync(path.join(managerDir(), SLICE, 'memory.events'), 'utf8').match(/^oom_kill (\d+)$/m)[1]); } catch { return null; }
}
// The agent itself was killed for memory: a SIGKILL P9 did not send (137 from its holder), and the kernel's count has risen
// since it started. Its scope goes with its last process, so nothing of its own is left to read.
const agentKilled = ({ child, kills }) => (child.signalCode === 'SIGKILL' || child.exitCode === 137) && kills != null && oomKills() > kills;

// How a watched scope is ending, read before it is stopped: a failed scope keeps Result and MemoryPeak until reset-failed.
// now: the live cgroup's working set (workingSet) plus what it has in swap, null once the cgroup is gone. max: the lower
// of MemoryHigh and MemoryMax, as the heartbeat reads it: a chat held at its MemoryHigh (with swap) and stopped there
// ended at its cap. The swap counts because the kernel holds it there by swapping it out, so its working set alone dips
// below 90% of the cap between reclaims and a Stop in such a dip read as not capped.
async function scopeCap(tree) {
  const { unit } = tree;
  try {
    const { stdout } = await run('systemctl', ['--user', 'show', '-p', 'Result,MemoryPeak,MemoryMax,MemoryHigh,ControlGroup', unit + '.scope'], { env: childEnv(), timeout: 1000 });
    const field = Object.fromEntries(stdout.split('\n').map((line) => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1).trim()]));
    let now = null;
    try {
      const dir = path.join('/sys/fs/cgroup', field.ControlGroup);
      const swap = (() => { try { return readFileSync(path.join(dir, 'memory.swap.current'), 'utf8'); } catch { return ''; } })();
      now = workingSet(readFileSync(path.join(dir, 'memory.current'), 'utf8'), readFileSync(path.join(dir, 'memory.stat'), 'utf8'), swap);
    } catch {}
    const peak = Number(field.MemoryPeak), caps = [field.MemoryMax, field.MemoryHigh].map(Number).filter((n) => Number.isFinite(n) && n > 0);
    return { oom: field.Result === 'oom-kill' || agentKilled(tree), hit: false, now, max: caps.length ? Math.min(...caps) : agentCap(), peak: Number.isFinite(peak) && peak > 0 ? peak : null };
  } catch { return null; }
}

// A process in a chat's scope that its agent no longer owns: one whose parent is outside the scope (a `nohup` or `setsid`
// job whose shell exited is handed to the user manager), other than the scope's first process (the agent, whose parent is
// P9 or, after an update kept it, the user manager). Its pid, or null. Stopping the chat stops the scope, so that job ends
// with it (idle-stop.mjs). dir: the scope's cgroup folder; proc: /proc (a test passes its own). within: only a job started
// in the last that many ms counts; one whose age cannot be read counts too.
export function scopeJob(dir, proc = '/proc', within = Infinity) {
  let pids = [];
  try { pids = readFileSync(path.join(dir, 'cgroup.procs'), 'utf8').split('\n').filter(Boolean); } catch { return null; }
  const procs = new Map(pids.map((pid) => [Number(pid), procStat(Number(pid), proc)]).filter(([, p]) => p && p.state !== 'Z'));
  // The first process by start time; a child started in the same clock tick has its parent in the scope anyway.
  const first = Math.min(...[...procs.values()].map((p) => Number(p.start)));
  let up = NaN;
  try { up = Number(readFileSync(path.join(proc, 'uptime'), 'utf8').split(' ')[0]) * 1000; } catch { /* no age: every job counts */ }
  // A start time is in ticks since boot, which Linux always gives as 100 a second.
  // ponytail: a container that shows its own uptime (LXC) makes a job look younger than it is, so it counts for longer, never shorter.
  for (const [pid, p] of procs) if (Number(p.start) !== first && !procs.has(p.ppid) && !(up - Number(p.start) * 10 > within)) return pid;
  return null;
}

// The status file a watched job's host wrote last: { mem, peak, limit, hit, cpu100ns }, or null when it never wrote one.
export function jobStatus(file) {
  try { return JSON.parse(readFileSync(file, 'utf8')); } catch { return null; }
}

// The processes under root, each with its start time and program name, so stillAlive can tell a leftover from a new
// process that reused its pid: /proc/<pid>/stat on Linux, ps on a Mac, an empty list on Windows. null when ps could not
// say, which endTree never reads as "none".
export function descendants(root, platform = process.platform) {
  if (platform === 'win32') return [];
  const all = running(null, platform);
  if (!all) return null;
  const found = [], queue = [root];
  while (queue.length) {
    const parent = queue.shift();
    for (const entry of all.values()) if (entry.ppid === parent && entry.state !== 'Z') { found.push(entry); queue.push(entry.pid); }
  }
  if (platform === 'darwin') return found.map(({ pid, start, name }) => ({ pid, start, name }));
  // The program's file name, not comm: a process can set comm to any text (process.title), and a script's is its file name.
  const program = (pid) => { try { return path.basename(readlinkSync(`/proc/${pid}/exe`)).replace(/ \(deleted\)$/, ''); } catch { return 'unknown'; } };
  return found.map(({ pid, start }) => ({ pid, start, name: program(pid) }));
}
// Those of the list that still run, or null when ps could not say.
export function stillAlive(list, platform = process.platform) {
  if (!list.length) return [];
  const now = running(list.map(({ pid }) => pid), platform);
  return now && list.filter(({ pid, start }) => now.get(pid)?.start === start && now.get(pid).state !== 'Z');
}
// When the process at pid started, as the lists above have it; null when it does not run.
export const processStart = (pid, platform = process.platform) => running([pid], platform)?.get(pid)?.start ?? null;
// Processes by pid: those asked for, or all of them.
function running(pids, platform) {
  if (platform === 'darwin') return psList(pids);
  pids ??= (() => { try { return readdirSync('/proc'); } catch { return []; } })().filter((name) => /^\d+$/.test(name)).map(Number);
  return new Map(pids.map((pid) => [pid, procStat(pid)]).filter(([, entry]) => entry));
}
// A Mac has no /proc. lstart is the start time to the second, in a fixed zone and language so two reads compare; comm is
// the program's path there. ps ends with 1 when none of the asked pids runs; any other failure is null, never "none".
// ponytail: one blocking ps (about 10 ms) per look, at a Stop only.
function psList(pids) {
  const { status, stdout, stderr } = spawnSync('/bin/ps', ['-ww', ...(pids ? ['-p', pids.join()] : ['-ax']), '-o', 'pid=,ppid=,pgid=,state=,lstart=,comm='],
    { encoding: 'utf8', timeout: 5000, maxBuffer: 32 * 1024 * 1024, env: { ...childEnv(), LC_ALL: 'C', TZ: 'UTC' } });
  if (status !== 0 && !(pids && status === 1 && !stdout.trim() && !stderr.trim())) return null;
  return new Map(stdout.split('\n').map((line) => line.match(/^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S)\S*\s+(\S+\s+\S+\s+\d+\s+[\d:]+\s+\d+)\s+(.*\S)/)).filter(Boolean)
    .map(([, pid, ppid, pgrp, state, start, comm]) => [Number(pid), { pid: Number(pid), ppid: Number(ppid), pgrp: Number(pgrp), state, start, name: path.basename(comm) }]));
}
export function procStat(pid, proc = '/proc') {
  try {
    const text = readFileSync(`${proc}/${pid}/stat`, 'utf8'), close = text.lastIndexOf(')');
    const rest = text.slice(close + 2).split(' ');
    return { pid, name: text.slice(text.indexOf('(') + 1, close), state: rest[0], ppid: Number(rest[1]), pgrp: Number(rest[2]), session: Number(rest[3]), start: rest[19] };
  } catch { return null; }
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

// Status files a killed daemon never got to delete (endTree does), a day after their last write.
export function sweepJobFiles(dir = os.tmpdir(), now = Date.now()) {
  let names = [];
  try { names = readdirSync(dir).filter((name) => /^p9-job-[\w-]+\.json(\.tmp)?$/.test(name)); } catch {}
  for (const name of names) {
    try { if (now - statSync(path.join(dir, name)).mtimeMs > 86400000) rmSync(path.join(dir, name), { force: true }); } catch {}
  }
}

// A watched tree gets tree.cap = { peak, max, oom } (bytes; oom when the kernel killed it for memory), or null when
// nothing could be read; the result is the same 'stopped' or 'cleanup-failed' as for any tree.
// before: descendants() read before the Stop, for a tree with no scope or job (null: it could not be read). Each signal goes to the group and to every
// listed process still alive, so one that left the group (setsid) gets the same SIGTERM, then SIGKILL; those that were
// outside the group are kept as tree.escaped, and one still alive after the SIGKILL makes the result cleanup-failed.
// ponytail: only what descendants() saw is listed: a double-forked daemon whose parent already exited was handed to init
// before the Stop, so it is neither listed nor signalled (that needs a subreaper). stillAlive checks the start time just
// before each kill; a pid reused in that gap could still be signalled.
export async function endTree(tree, before = [], platform = process.platform) {
  const { child, unit, job } = tree;
  if (unit) {
    if (tree.watch) tree.cap = await scopeCap(tree);
    await run('systemctl', ['--user', 'stop', unit + '.scope'], { env: childEnv(), timeout: 1000 }).catch(() => {});
    for (let i = 0; i < 20 && await scopeActive(unit); i++) await wait(50);
    const result = (await scopeActive(unit)) ? 'cleanup-failed' : 'stopped';
    if (tree.watch) {
      const reset = () => run('systemctl', ['--user', 'reset-failed', unit + '.scope'], { env: childEnv(), timeout: 1000 }).catch(() => {});
      await reset();
      // Still stopping (a child slow to end on SIGTERM): it fails at TimeoutStopSec, after this reset, so clear it then too.
      if (result === 'cleanup-failed') setTimeout(reset, 3000).unref();
    }
    return result;
  }
  if (job) {
    // Read before the kill: the host's last write comes after the job has emptied, when its memory says nothing.
    const before = tree.status && child.exitCode === null && child.signalCode === null ? jobStatus(tree.status) : null;
    if (child.exitCode === null && child.signalCode === null) child.kill();
    for (let i = 0; i < 40 && child.exitCode === null && child.signalCode === null; i++) await wait(25);
    if (tree.status) {
      const last = jobStatus(tree.status) ?? before;
      tree.cap = last ? { oom: false, hit: last.hit != null && last.hit <= HIT_MS, now: before?.mem ?? null, max: last.limit, peak: last.peak } : null;
      // A host still alive (cleanup-failed) may be mid-write; what it leaves is swept at the next start.
      for (const file of [tree.status, tree.status + '.tmp']) try { rmSync(file, { force: true }); } catch {}
    }
    // The PowerShell owner holds the only job handle. Its confirmed exit closes the handle and Windows kills the job.
    return child.exitCode !== null || child.signalCode !== null ? 'stopped' : 'cleanup-failed';
  }
  const group = () => { try { process.kill(-child.pid, 0); return true; } catch (error) { return error.code === 'EPERM'; } };
  // Read before any signal: the listed processes outside the agent's group left it.
  const left = () => before && stillAlive(before, platform), groups = before?.length ? running(before.map((p) => p.pid), platform) : null;
  tree.escaped = (left() ?? []).filter((p) => groups?.get(p.pid)?.pgrp !== child.pid);
  // What could not be listed counts as alive, so Stop never reports success it could not confirm; it gets no signal.
  const alive = () => group() || left()?.length !== 0;
  for (const signal of ['SIGTERM', 'SIGKILL']) {
    try { process.kill(-child.pid, signal); } catch { /* already gone */ }
    for (const { pid } of left() ?? []) try { process.kill(pid, signal); } catch { /* already gone */ }
    for (let i = 0; i < 20 && alive(); i++) await wait(25);
  }
  return alive() ? 'cleanup-failed' : 'stopped';
}
