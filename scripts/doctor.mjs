// p9 doctor: what is wrong with P9 on this computer, one line per check in plain words, and the fix for each ✗.
// It reads the service (systemd unit or scheduled task), the logs and the update record directly, so it works with no
// server running. The fixes it can make (restart, repair, go back to the last version that started) it asks about one
// by one; the rest name the log to read and the issue to file. The app's bug reports carry the same text.
import { execFile, spawn } from 'node:child_process';
import { access, mkdir, mkdtemp, readFile, readdir, readlink, rename, stat, statfs, writeFile } from 'node:fs/promises';
import { createInterface } from 'node:readline/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { health, daemonRequest, windowsTask, restartLinuxService, repairLinuxService, restartWindowsTask, repairWindowsTask, watchLimit, missingLibrary, unitFor } from './teh.mjs';
import { shareRoot, readState, writeState, rolledBack, launcherCommand, sanitize } from '../apps/desktop/rollback.mjs';
import { issueLink } from '../apps/server/anymouse.mjs';
import { unitOf, windowsTaskName, windowsStateRoot } from '../apps/server/windows.mjs';
import { LABEL, installedPlist, macPlaces, macStatus } from '../apps/server/launchd.mjs';
import { CATALOG } from '../apps/server/agents.mjs';
import { NODE_FIXED, older } from '../apps/server/deps.mjs';
import { SCHEMA } from '../apps/server/ledger.mjs';
import { probeServer } from '../apps/desktop/remote.mjs';
import { newer, triedBefore } from '../apps/server/update.mjs';
import { updateServer } from '../apps/desktop/server-update.mjs';
import { SLICE } from '../apps/server/process-tree.mjs';
import { readLimit, sliceFile } from '../apps/server/memory-limit.mjs';
import { serverUpdateNotice } from '../packages/protocol/index.mjs';

export const VERSION = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8')).version;
const read = (file) => readFile(file, 'utf8').catch(() => '');
const firstLine = (text) => text.split(/\r?\n/).find(Boolean) ?? '';
const json = (text) => { try { return JSON.parse(text); } catch { return null; } };
// A shell word that pastes as is (sh): one single-quoted string.
const quote = (text) => `'${String(text).replace(/'/g, "'\\''")}'`;
const when = (ms) => new Date(ms).toLocaleString('sv-SE').slice(0, 16);
const arg = (line, name) => { const m = new RegExp(`--${name} (?:"([^"]*)"|(\\S+))`).exec(line); return m ? m[1] ?? m[2] : undefined; };

// The P9 daemons installed here: Linux user units whose ExecStart runs P9's server (other p9-* units on a machine are
// timers and scripts), Windows scheduled tasks named P9*, a Mac's one LaunchAgent (launchd.mjs). A drop-in's ExecStart wins over the unit's, as in systemd.
function installedUnits(platform, env) {
  const run = (file, args) => new Promise((resolve) => execFile(file, args, { encoding: 'utf8', timeout: 15000, windowsHide: true }, (error, stdout) => resolve(error ? '' : stdout)));
  if (platform === 'win32') {
    const powershell = path.join(env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    return run(powershell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', "Get-ScheduledTask -TaskName 'P9*' -ErrorAction SilentlyContinue | ForEach-Object { $_.TaskName }"])
      .then((out) => out.split(/\r?\n/).map((name) => name.trim()).filter(Boolean).map((unit) => ({ unit })));
  }
  if (platform === 'darwin') return installedPlist().then((plist) => (plist ? [{ unit: LABEL, workspace: plist.workspace, state: macPlaces().state }] : []));
  return run('systemctl', ['--user', 'list-unit-files', 'p9-*.service', '--no-legend']).then(async (list) => {
    const names = list.split('\n').map((line) => line.split(/\s+/)[0]).filter((name) => /^p9-[a-z0-9-]+\.service$/.test(name));
    if (!names.length) return [];
    const exec = {}, runtime = env.XDG_RUNTIME_DIR || `/run/user/${process.getuid?.()}`;
    let unit = null;
    for (const line of (await run('systemctl', ['--user', 'cat', ...names])).split('\n')) {
      const header = /^# (\/\S+)$/.exec(line);
      if (header) unit = path.basename(header[1].endsWith('.service') ? header[1] : path.dirname(header[1])).replace(/\.d$/, '');
      else if (unit && line.startsWith('ExecStart=')) exec[unit] = line.slice('ExecStart='.length) || exec[unit];
    }
    return Object.entries(exec).filter(([, line]) => /apps[\\/]server[\\/]main\.mjs|p9-launch/.test(line)).map(([name, line]) => ({ unit: name,
      workspace: arg(line, 'workspace'), ownership: arg(line, 'ownership'), state: arg(line, 'state')?.replace('%t', runtime) }));
  });
}

// The app's profile folders: the installed app's, then a source run's (Electron's own name).
export function profiles(platform = process.platform, env = process.env, home = os.homedir()) {
  const base = platform === 'win32' ? env.APPDATA || path.join(home, 'AppData', 'Roaming') : platform === 'darwin' ? path.join(home, 'Library', 'Application Support') : env.XDG_CONFIG_HOME || path.join(home, '.config');
  return [path.join(base, 'P9 Event Horizon'), path.join(base, 'Electron')];
}

// The real computer: everything diagnose() and the fixes read or run. A test passes its own.
// from: where the state folder came from, said on the header line ('from --state', 'the default').
// deep: false skips the database's whole-file check, a synchronous read that would freeze the app's window (its bug note).
export function computer({ state, from = 'the default', platform = process.platform, env = process.env, deep: full = true } = {}) {
  const share = shareRoot(platform, env), home = os.homedir();
  const resources = path.join(env.LOCALAPPDATA || '', 'Programs', 'P9 Event Horizon', 'resources');
  return {
    platform, state, from, share, home, profiles: profiles(platform, env), version: VERSION, read,
    // The copy of P9 this doctor runs from, and its node: the server's /health names the copy it runs (from), so the two compare.
    root: fileURLToPath(new URL('..', import.meta.url)).replace(/[\\/]$/, ''), nodeVersion: process.version,
    write: (file, text) => writeWhole(file, text),
    unit: platform === 'win32' ? windowsTaskName(unitOf(state)) : platform === 'darwin' ? LABEL : unitFor(state),
    units: () => installedUnits(platform, env),
    // What the install fix runs: this node and the install-service.mjs beside this file (P9's copy ships both).
    node: process.execPath, installer: fileURLToPath(new URL('./install-service.mjs', import.meta.url)),
    // The workspace install.sh recorded (--headless writes it in run/start); null when nothing recorded one.
    workspace: async () => {
      const m = /^workspace='((?:[^']|'\\'')*)'/m.exec(await read(path.join(share, 'run', 'start')));
      return m ? m[1].replace(/'\\''/g, "'") : null;
    },
    list: (dir) => readdir(dir).then((names) => Promise.all(names.map((name) => stat(path.join(dir, name)).then((s) => ({ name, mtime: s.mtimeMs }), () => null))), () => [])
      .then((files) => files.filter(Boolean)),
    exists: (file) => access(file).then(() => true, () => false),
    health: () => health(state),
    // The update this server holds in memory (update.mjs status()): a server older than last-try.json keeps only this.
    updateJob: () => daemonRequest(state, 'GET', '/update/status', undefined, undefined, 5000).then((r) => r.body?.job ?? null, () => null),
    // The newest release for this server (update.mjs check); null from a server older than the check.
    updateCheck: () => daemonRequest(state, 'GET', '/update/latest', undefined, undefined, 20000).then((r) => (r.status === 200 ? r.body : null)),
    service: async () => {
      if (platform === 'win32') {
        const task = await windowsTask(state);
        return { name: `the scheduled task ${windowsTaskName(unitOf(state))}`, installed: !!task, running: task?.state === 'Running', detail: task ? String(task.state).toLowerCase() : 'missing' };
      }
      if (platform === 'darwin') return { name: 'the login item ' + LABEL, ...await macStatus() };
      const out = await new Promise((resolve) => execFile('systemctl', ['--user', 'show', unitFor(state), '-p', 'LoadState,ActiveState,SubState,Result'],
        { timeout: 10000 }, (error, stdout) => resolve(error ? '' : stdout)));
      const unit = Object.fromEntries(out.split('\n').filter((line) => line.includes('=')).map((line) => line.split('=')));
      return { name: 'the user service ' + unitFor(state), installed: unit.LoadState === 'loaded', running: unit.ActiveState === 'active',
        detail: [unit.ActiveState, unit.SubState, unit.Result].filter(Boolean).join(', ') || 'unknown' };
    },
    watch: () => watchLimit(platform),
    // The service and its files, Linux only: restarts, linger, who holds the daemon's lock, folder owners, free disk, and the
    // version kept beside this checkout for going back (update-swap.mjs keeps <root>.previous).
    system: platform !== 'linux' ? async () => null : async () => {
      const sh = (cmd, args) => new Promise((resolve) => execFile(cmd, args, { timeout: 10000 }, (error, stdout) => resolve(error ? '' : stdout)));
      const unit = Object.fromEntries((await sh('systemctl', ['--user', 'show', unitFor(state), '-p', 'NRestarts,MainPID']))
        .split('\n').filter((line) => line.includes('=')).map((line) => line.split('=')));
      const ownership = path.join(home, '.local', 'state', unitOf(state)), lock = path.join(ownership, 'daemon.lock');
      // Held at all: /proc/locks lists a flock by the file's inode, under the pid that took it (P9's flock helper, gone since).
      // Who holds it now: the processes with the file open. The service's own daemon among them is the healthy case.
      const ino = await stat(lock).then((st) => st.ino, () => null);
      const held = ino && new RegExp(`^\\d+: FLOCK .* [0-9a-f]+:[0-9a-f]+:${ino} `, 'm').test(await read('/proc/locks'));
      const pids = held ? (await readdir('/proc').catch(() => [])).filter((name) => /^\d+$/.test(name)) : [];
      const opens = async (pid) => (await Promise.all((await readdir(`/proc/${pid}/fd`).catch(() => [])).map((fd) => readlink(`/proc/${pid}/fd/${fd}`).catch(() => '')))).includes(lock);
      const holders = (await Promise.all(pids.map(async (pid) => ((await opens(pid)) ? Number(pid) : 0)))).filter(Boolean);
      const holder = holders.includes(Number(unit.MainPID)) ? 0 : holders[0];
      const dirs = [ownership, share, path.dirname(state)];
      const owners = (await Promise.all(dirs.map((dir) => stat(dir).then((st) => ({ dir, uid: st.uid }), () => null)))).filter(Boolean);
      const disk = (await Promise.all([ownership, share].map((dir) => statfs(dir).then((st) => ({ dir, free: st.bavail * st.bsize, size: st.blocks * st.bsize }), () => null)))).filter(Boolean);
      const root = fileURLToPath(new URL('..', import.meta.url)).replace(/\/$/, '');
      const previous = json(await read(path.join(root + '.previous', 'package.json')))?.version ?? null;
      return { restarts: Number(unit.NRestarts) || 0, mainPid: Number(unit.MainPID) || 0, uid: process.getuid(),
        linger: /Linger=yes/.test(await sh('loginctl', ['show-user', os.userInfo().username, '-p', 'Linger'])),
        lock: holder ? { pid: holder, name: firstLine(await read(`/proc/${holder}/comm`)) || 'unknown' } : null, owners, disk, previous };
    },
    journal: (n) => platform === 'darwin' ? read(macPlaces().log).then((text) => text.trimEnd().split('\n').slice(-n).join('\n')) : platform !== 'linux' ? Promise.resolve('') : new Promise((resolve) => execFile('journalctl', ['--user', '-u', unitFor(state), '-n', String(n), '--no-pager', '-o', 'cat'],
      { timeout: 10000 }, (error, stdout) => resolve(error ? '' : stdout.trimEnd()))),
    // The server's own setup check (workspace, settings, sign-ins, programs): the doctor reads it instead of redoing it.
    setup: () => daemonRequest(state, 'GET', '/setup', undefined, undefined, 8000).then((r) => r.body?.workspace ? r.body : null, () => null),
    // The agents' own programs (Claude Code, Codex, Antigravity), as the Updates popover reads them: version, the newest, the commands.
    programs: () => daemonRequest(state, 'GET', '/setup/programs', undefined, undefined, 30000).then((r) => (r.status === 200 ? r.body.programs : null), () => null),
    // Server mode: is a P9 on that host (ssh with keys or an agent only, 8 s at most; remote.mjs's own probe).
    probe: (host) => probeServer(host),
    // The chat database: its schema and kept copies always; the whole-file check (17 s for 2 GB) only when deep.
    database: async (deep) => {
      const dir = platform === 'win32' ? windowsStateRoot(env) : path.join(home, '.local', 'state', unitOf(state)), file = path.join(dir, 'p9.db');
      if (!(await access(file).then(() => true, () => false))) return null;
      const backups = (await readdir(dir).catch(() => [])).filter((name) => /^p9\.db\.v\d+\.bak$/.test(name)).sort((a, b) => /\d+/.exec(a)[0] - /\d+/.exec(b)[0]);
      const migrating = await access(file + '.migrating').then(() => true, () => false);
      try {
        const { DatabaseSync } = await import('node:sqlite');
        const db = new DatabaseSync(file, { readOnly: true });
        try { return { file, backups, migrating, version: db.prepare('PRAGMA user_version').get().user_version, check: deep && full ? db.prepare('PRAGMA quick_check(5)').all().map((r) => r.quick_check).join('; ') : null }; }
        finally { db.close(); }
      } catch (error) { return { file, backups, migrating, error: error.message }; }
    },
    // Memory, Linux only: P9's use against the cap on p9.slice, the kernel's pressure, swap, /tmp when it is in RAM, the chats'
    // temp folders, and programs running in the service's own group (outside the 4 GiB space each chat gets).
    memory: platform !== 'linux' ? async () => null : async () => {
      const sh = (cmd, args) => new Promise((resolve) => execFile(cmd, args, { timeout: 10000, maxBuffer: 1 << 22 }, (error, stdout) => resolve(error ? '' : stdout)));
      const show = async (name, props) => Object.fromEntries((await sh('systemctl', ['--user', 'show', name, '-p', props]))
        .split('\n').filter((line) => line.includes('=')).map((line) => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)]));
      const unit = await show(unitFor(state), 'MemoryCurrent,MemoryHigh,MemoryMax,MainPID,ControlGroup'), slice = await show(SLICE, 'MemoryCurrent,MemoryHigh,MemoryMax,ControlGroup');
      const bytes = (v) => (/^\d+$/.test(v ?? '') ? Number(v) : null);
      // The cap is on p9.slice (install-service.mjs), which holds the daemon and every chat; a unit with its own cap and no slice one uses that.
      const capped = bytes(slice.MemoryHigh) ?? bytes(slice.MemoryMax) ? slice : unit;
      const psi = await read('/proc/pressure/memory'), avg = (kind) => Number(new RegExp(`^${kind} avg10=[\\d.]+ avg60=([\\d.]+)`, 'm').exec(psi)?.[1] ?? NaN);
      const info = await read('/proc/meminfo'), kb = (name) => Number(new RegExp(`^${name}:\\s+(\\d+)`, 'm').exec(info)?.[1] ?? 0) * 1024;
      const tmpfs = (await read('/proc/mounts')).split('\n').some((line) => /^\S+ \/tmp tmpfs /.test(line));
      const disk = tmpfs ? await statfs('/tmp').catch(() => null) : null;
      const ownership = path.join(home, '.local', 'state', unitOf(state));
      const chatTmpDir = path.join(ownership, 'tmp'), { bytes: chatTmp, why: chatTmpWhy } = await folderSize(chatTmpDir);
      // The service's own group: every process but the daemon is something P9 started outside a chat's capped space.
      const main = Number(unit.MainPID), procs = unit.ControlGroup ? (await read(path.join('/sys/fs/cgroup', unit.ControlGroup, 'cgroup.procs'))).split('\n').map(Number).filter((pid) => pid && pid !== main) : [];
      const outside = (await Promise.all(procs.map(async (pid) => {
        const st = await read(`/proc/${pid}/status`);
        return { name: /^Name:\s+(.+)$/m.exec(st)?.[1] ?? String(pid), bytes: Number(/^VmRSS:\s+(\d+)/m.exec(st)?.[1] ?? 0) * 1024 };
      }))).filter((p) => p.bytes);
      const idle = await daemonRequest(state, 'GET', '/idle-stop', undefined, undefined, 5000).then((r) => r.body?.minutes ?? null, () => null);
      return { current: bytes(capped.MemoryCurrent), high: bytes(capped.MemoryHigh), max: bytes(capped.MemoryMax), some: avg('some'), full: avg('full'),
        swap: { total: kb('SwapTotal'), used: kb('SwapTotal') - kb('SwapFree') }, ram: kb('MemTotal'),
        tmp: disk && { used: (disk.blocks - disk.bfree) * disk.bsize, size: disk.blocks * disk.bsize }, chatTmp, chatTmpWhy, chatTmpDir, outside, idle,
        limit: await readLimit({ file: sliceFile(home) }).catch(() => null),
        slice: await sliceEvidence(slice.ControlGroup ? path.join('/sys/fs/cgroup', slice.ControlGroup) : null) };
    },
    // The daemon's own log: daemon.log beside the state folder on Windows (install-windows.ps1) and a Mac, the journal on Linux.
    daemonLog: platform !== 'linux' ? path.join(path.dirname(state), 'daemon.log') : `journalctl --user -u ${unitFor(state)}`,
    // An app still running would hold its files while an older installer replaces them.
    appRunning: () => platform !== 'win32' ? Promise.resolve(false) : new Promise((resolve) => execFile('tasklist', ['/FI', 'IMAGENAME eq P9 Event Horizon.exe', '/NH'],
      { windowsHide: true, timeout: 10000 }, (error, stdout) => resolve(!error && stdout.includes('P9 Event Horizon.exe')))),
    fixes: {
      // The desktop's own server update (server-update.mjs), the packaged path: this server downloads the release.
      update: (version, tell) => updateServer({ state, check: () => health(state), version, checkout: null, host: 'this server', tell }),
      restart: () => (platform === 'win32' ? restartWindowsTask(state) : restartLinuxService(state)),
      repair: () => (platform === 'win32' ? repairWindowsTask(resources, undefined, unitOf(state)).then((ok) => (ok ? {} : { error: 'repair-failed' })) : repairLinuxService(state)),
      // The launcher the app uses for its own rollback (apps/desktop/rollback.mjs), started the same way; it waits for this
      // process to exit, runs the kept installer of `to` and starts the app. Windows only: on Linux the launcher needs
      // the AppImage's path, which only the running app knows.
      // A process still holding the daemon's lock (an old P9 that did not exit): asked to stop, then the service starts.
      end: async (pid) => { try { process.kill(pid, 'SIGTERM'); } catch (error) { return { error: error.code === 'ESRCH' ? 'it had already stopped' : error.message }; }
        await new Promise((resolve) => setTimeout(resolve, 3000)); return platform === 'win32' ? {} : restartLinuxService(state); },
      rollback: async ({ from, to, profile }) => {
        const file = path.join(profile, 'update-state.json'), start = readState(file);
        rolledBack(start, from);
        writeState(file, start);
        const { file: hop, args, env: hopEnv } = launcherCommand({ to, from, platform, env, share, exe: path.join(resources, '..', 'P9 Event Horizon.exe') });
        return new Promise((resolve) => {
          const child = spawn(hop, args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, env: hopEnv });
          let output = '';
          child.stdout.on('data', (data) => { output += data; if (/launcher pid \d+/.test(output)) resolve({}); });
          child.on('error', (error) => resolve({ error: error.message }));
          child.on('exit', (code) => setTimeout(() => resolve({ error: 'the launcher did not start (exit ' + code + ')' }), 1000));
        });
      },
    },
  };
}

// A failed update in plain words: what happened, the fix, and how to confirm it. Most failures are cleared by a restart (the
// server keeps a failed try in memory and the app does not send that version again until it is cleared), then a connect.
// A release whose files name another version is that release's fault: nothing here fixes it, so it is a note, not a ✗.
export function updateFailure(t, running) {
  const asked = `The update to P9 ${t.version}, asked on ${when(t.at)},`, retry = 'Restart P9 on this server (it forgets the failed try), then update again: run p9 doctor, or press Update in Settings on the phone.';
  const confirm = `Confirm: p9 doctor shows "The server answers: P9 ${t.version}."`;
  if (t.error === 'version-mismatch') return { ok: true, mark: '!', text: `${asked} was refused: its files say they are P9 ${t.found ?? '(no readable version)'}. `
    + `That release was built wrong; this computer is fine and keeps running P9 ${running}.`, fix: `Nothing to do here. Connect from an app newer than ${t.version} once one is out; it updates this server.` };
  const said = {
    'download-failed': `could not download that version (${t.detail ?? 'no reason given'}).`,
    incomplete: 'arrived incomplete from the app.', 'unpack-failed': 'arrived as an archive that does not unpack.',
    'build-failed': 'did not build; the log shows the step that broke.',
    'dependency-check-failed': 'stopped: the check for the programs that version needs did not run.',
    'press-stopped': 'was stopped before the switch, or a newer one took its place.',
    'turn-never-ended': 'gave up waiting for a chat\'s turn to end.', 'restart-not-started': 'built, but the switch to it could not be started.',
    'update-failed': `stopped on an error (${t.detail ?? 'no detail'}).`,
  }[t.error] ?? (t.error ? `failed while switching to it (${t.error}).` : `stopped while ${t.phase} and said nothing more.`);
  const before = t.error === 'download-failed' ? 'Check that this server can reach github.com. ' : t.error === 'turn-never-ended' ? 'Stop the chat that is still working. ' : '';
  return { ok: false, text: `This server runs P9 ${running}. ${asked} ${said}`, act: 'restart', fix: before + retry + ' ' + confirm };
}

// The service and its files in plain words; every ✗ says how to confirm its fix.
export function systemLines(m, { unit, headless, user = 'you' } = {}) {
  if (!m) return [];
  const lines = [];
  if (m.restarts >= 3) lines.push({ ok: false, text: `P9's service has restarted ${m.restarts} times on its own: it keeps crashing.`, journal: 20,
    fix: `Its last lines are below. If they name a missing program or file, fix that; otherwise file the issue this doctor offers. Confirm: systemctl --user show ${unit} -p NRestarts stays the same for 10 minutes.` });
  if (headless && !m.linger) lines.push({ ok: false, text: 'P9 stops when you log out of this server: your user\'s services end with your last session.',
    fix: `Run: sudo loginctl enable-linger ${user}. Confirm: loginctl show-user ${user} -p Linger shows Linger=yes.` });
  if (m.lock && m.lock.pid !== m.mainPid) lines.push({ ok: false, key: 'lock', text: `Another process (${m.lock.name}, PID ${m.lock.pid}) holds P9's lock, so the service cannot start its own P9.`,
    act: 'end', pid: m.lock.pid, fix: `End it, then restart the service (kill ${m.lock.pid}; systemctl --user restart ${unit}). Confirm: p9 doctor shows "The server answers".` });
  for (const o of m.owners.filter((o) => o.uid !== m.uid)) lines.push({ ok: false, text: `P9's folder ${o.dir} belongs to another user, so P9 cannot write to it.`,
    fix: `Run: sudo chown -R ${user}: ${o.dir}. Confirm: ls -ld ${o.dir} shows ${user}.` });
  for (const d of m.disk.filter((d, i, all) => d.free < 2 ** 30 && all.findIndex((x) => x.size === d.size && x.free === d.free) === i))
    lines.push({ ok: false, text: `The disk holding ${d.dir} has ${(d.free / 2 ** 20).toFixed(0)} MB free: P9 cannot save chats or update.`,
      fix: `Free some space on it (df -h ${d.dir} shows the disk). Confirm: p9 doctor no longer shows this line.` });
  if (m.previous) lines.push({ ok: true, text: `P9 ${m.previous} is kept here to go back to if an update goes wrong.` });
  return lines;
}

const GB = (n) => (n / 2 ** 30).toFixed(1) + ' GB';
// The server's setup answer (GET /setup), in the doctor's words. null (no answer) adds nothing: the server line says why.
export function setupLines(s) {
  if (!s) return [];
  const lines = [], confirm = ' Confirm: p9 doctor no longer shows this line.';
  if (!s.writable) lines.push({ ok: false, text: `P9 cannot write to its workspace folder ${s.workspace}.`, fix: 'Give your user write access to that folder, or pick another one in P9\'s setup.' + confirm });
  if (s.settingsInvalid) lines.push({ ok: false, text: `P9's settings file ${s.settingsFile} cannot be read: ${s.settingsError}.`, fix: 'Fix that file (P9\'s setup shows the same error), or move it aside and let setup write a new one.' + confirm });
  // Say where it looked. Missing is a note: the person sets these paths.
  for (const [key, what] of [['agentsFile', 'primary'], ['registryFile', 'registry']]) if (s[key] === false && s.proposed?.[what])
    lines.push({ ok: true, mark: '!', text: `P9 looked for its ${what} file at ${path.join(s.workspace, s.proposed[what])} and found nothing there.`, fix: 'If it lives somewhere else, set its path in P9\'s setup (settings.json); P9 can also create a starter one there.' });
  const agents = CATALOG.filter((a) => s.dependencies?.some((d) => d.id === a.id) || a.id in s);
  const signed = agents.filter((a) => s[a.id]), not = agents.filter((a) => !s[a.id]);
  const how = (a) => `${a.name}: ${a.login.command}`;
  // A note, not a ✗: a chat through a provider profile brings its own key and starts with no sign-in here.
  if (agents.length && !signed.length) lines.push({ ok: true, mark: '!', text: 'No agent is signed in on this computer: only chats through a provider profile can start.', fix: `To use an agent's own account, sign it in (P9's setup does it too): ${not.map(how).join('; ')}. Confirm: p9 doctor shows "Signed in:".` });
  else if (signed.length) lines.push({ ok: true, text: `Signed in: ${signed.map((a) => a.name).join(', ')}.` + (not.length ? ` Not signed in: ${not.map(how).join('; ')}.` : '') });
  // Programs P9 needs that are not part of it (tmux for terminals, ssh...); an agent's own program is in programLines.
  for (const d of (s.dependencies ?? []).filter((d) => !d.ok && !CATALOG.some((a) => a.id === d.id)))
    lines.push({ ok: false, text: `Missing: ${d.why}`, fix: (d.command ? `Run: ${d.command}.` : `Install ${d.id}.`) + confirm });
  return lines;
}

// Each agent program P9 runs (GET /setup/programs): P9 comes with none, so a missing, old or outdated one is a note with its
// official command. A note, not a ✗: an agent nobody uses may stay uninstalled.
export function programLines(programs) {
  const confirm = ' Confirm: p9 doctor no longer shows this line.';
  return (programs ?? []).map((p) => p.error === 'not-installed' ? { ok: true, mark: '!', text: `${p.name} is not installed on this computer (P9 runs your own copy).`, fix: `Install it in a terminal: ${p.install}.` + confirm }
    : p.error === 'no-version' ? { ok: true, mark: '!', text: `${p.name} did not say its version.`, fix: `Reinstall it in a terminal: ${p.install}.` + confirm }
    : p.error === 'too-old' ? { ok: true, mark: '!', text: `${p.name} ${p.version} is too old for P9.`, fix: `Update it in a terminal: ${p.update}.` + confirm }
    : p.latest && older(p.version, p.latest) ? { ok: true, mark: '!', text: `${p.name} ${p.latest} is out (this computer has ${p.version}).`, fix: `Update it in a terminal: ${p.update}.` + confirm }
    : { ok: true, text: `${p.name} ${p.version}` + (p.latest ? ', the newest.' : '.') });
}

// The chat database (p9.db): it opens, its schema is one this P9 reads, a cut-off update, a damaged file, and the copy a rollback uses.
export function databaseLines(d) {
  if (!d) return [];
  const kept = d.backups.length ? ` The copy a rollback uses: ${d.backups.at(-1)}.` : '';
  if (d.error) return [{ ok: false, text: `P9's chat database ${d.file} does not open: ${d.error}.`, fix: 'Do not delete it. File an issue with this text.' + kept + ' Confirm: p9 doctor shows "P9\'s chat database opens".' }];
  const lines = [];
  if (d.migrating) lines.push({ ok: true, mark: '!', text: 'A database update was cut off part way.', fix: 'Restart P9: on its next start it puts back the copy taken before the update, then updates again.' });
  if (d.version > SCHEMA) lines.push({ ok: false, text: `P9's chat database is schema ${d.version}; this P9 reads up to ${SCHEMA}: a newer P9 wrote it.`, fix: 'Install the newer P9 again. Confirm: p9 doctor shows "P9\'s chat database opens".' });
  else if (d.check && d.check !== 'ok') lines.push({ ok: false, text: `P9's chat database is damaged: ${d.check.slice(0, 200)}.`, fix: 'Stop P9 and copy p9.db somewhere safe before anything else; then file an issue with this text.' + kept + ' Confirm: p9 doctor shows "P9\'s chat database opens".' });
  else lines.push({ ok: true, text: `P9's chat database opens (schema ${d.version}${d.check ? ', checked in full' : ''}).` + kept });
  return lines;
}

// A file written whole or not at all (a kill mid-write leaves the old one), readable by its owner only: the repairs
// record holds the doctor's text before it is scrubbed.
export async function writeWhole(file, text) {
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file + '.tmp', text, { mode: 0o600 });
  await rename(file + '.tmp', file);
}

// A folder's size by du, bounded: 5 s at most, one file system. A folder that is not there holds 0; one not measured is
// null, with why (out of time, or du failed).
export async function folderSize(dir, { du = 'du', timeout = 5000 } = {}) {
  const run = await new Promise((resolve) => execFile(du, ['-sxb', dir], { timeout }, (error, stdout) => resolve({ out: error ? '' : stdout, killed: !!error?.killed })));
  if (run.out) return { bytes: Number(run.out.split('\t')[0]) || 0 };
  if (!(await access(dir).then(() => true, () => false))) return { bytes: 0 };
  return { bytes: null, why: run.killed ? 'not measured within 5 s' : 'not measured (du failed)' };
}

// What the kernel says p9.slice holds (its cgroup folder dir) and who holds it: real use against cache, swap, the cap's
// events, the slice's own pressure, its 5 largest groups (the service, each chat's scope) and processes. Bounded: the
// slice's direct groups only, the processes of the 50 largest, 400 processes at most. null without a folder.
export async function sliceEvidence(dir, { proc = '/proc' } = {}) {
  if (!dir) return null;
  const at = (...parts) => read(path.join(dir, ...parts));
  const numbers = (text) => Object.fromEntries(text.split('\n').map((line) => line.split(' ')).filter(([k, v]) => k && /^\d+$/.test(v ?? '')).map(([k, v]) => [k, Number(v)]));
  const names = (await readdir(dir, { withFileTypes: true }).catch(() => [])).filter((e) => e.isDirectory()).map((e) => e.name);
  // A chat's scope by its chat id's first 8 characters: the full name is long, and sanitize() would read it as a key.
  const short = (name) => name.replace(/^p9-chat-[0-9a-f]+-([0-9a-f]{8})[0-9a-f-]*\.scope$/, 'chat $1');
  // Every direct group's size (one small file each), largest first; only the 50 largest have their processes read.
  const sized = (await Promise.all(names.map(async (name) => ({ dir: name, name: short(name), bytes: Number(await at(name, 'memory.current')) || 0 }))))
    .sort((a, b) => b.bytes - a.bytes);
  const groups = await Promise.all(sized.slice(0, 50).map(async (g) => ({ ...g, pids: (await at(g.dir, 'cgroup.procs')).split('\n').filter(Boolean) })));
  const pids = groups.flatMap((g) => g.pids.map((pid) => [pid, g.name])).slice(0, 400);
  const procs = (await Promise.all(pids.map(async ([pid, group]) => {
    const st = await read(path.join(proc, pid, 'status'));
    return { name: /^Name:\s+(.+)$/m.exec(st)?.[1] ?? pid, group, bytes: Number(/^VmRSS:\s+(\d+)/m.exec(st)?.[1] ?? 0) * 1024 };
  }))).filter((p) => p.bytes);
  const top = (list) => list.sort((a, b) => b.bytes - a.bytes).slice(0, 5);
  const swap = await at('memory.swap.current');
  return { stat: numbers(await at('memory.stat')), events: numbers(await at('memory.events')), swap: /^\d+/.test(swap) ? Number(swap) : null,
    pressure: (await at('memory.pressure')).split('\n').filter(Boolean).map((line) => line.split(' ').slice(0, 3).join(' ')).join(' | '),
    groups: sized.slice(0, 5).map(({ name, bytes }) => ({ name, bytes })), procs: top(procs) };
}

// Which limit applies, in words: P9's automatic one, the person's pick in Settings, or one P9 did not set and leaves alone.
export const limitWords = (l) => ({ automatic: l?.past ? `automatic, from an older P9 (${l.max}; this P9 brings it up to date when it starts)` : `automatic (${l?.max} of RAM)`, percent: `${l?.percent}% of RAM, picked in Settings`,
  env: `${l?.max}, from P9_MEMORY_MAX at the install`, other: `${l?.max}, set by hand${l?.dropIn ? ` or in ${l.dropIn}` : ''}: P9 leaves it alone` })[l?.kind] ?? null;

// The figures behind every memory ✗, shown under the first one: the issue reader cannot ask the machine afterwards.
export function memoryEvidence(m) {
  const s = m.slice, n = (v) => (v == null ? 'unread' : GB(v));
  const cap = m.high != null ? `cap ${GB(m.high)} (MemoryHigh: P9 is slowed down at it, not stopped)` : m.max != null ? `cap ${GB(m.max)} (MemoryMax: P9 is killed at it)` : 'no cap read';
  const limit = limitWords(m.limit), out = [`P9's memory: ${n(m.current)}, ${cap}.${limit ? ` The limit is ${limit}.` : ''}`];
  if (s?.stat && 'anon' in s.stat) out.push(`Of that: anon ${n(s.stat.anon)} (real use), file ${n(s.stat.file)} (cache, ${n(s.stat.inactive_file)} of it inactive; shmem and tmpfs ${n(s.stat.shmem)}); in swap ${n(s.swap)}.`);
  if (s?.events && 'high' in s.events) out.push(`Since the slice started: throttled at the cap ${s.events.high} times, at the hard limit ${s.events.max ?? 0}, killed ${s.events.oom_kill ?? 0}.`);
  out.push(`Pressure: in P9's slice ${s?.pressure || 'unread'}; this computer, last minute: some ${Number.isFinite(m.some) ? m.some.toFixed(0) + '%' : 'unread'}, full ${Number.isFinite(m.full) ? m.full.toFixed(0) + '%' : 'unread'}.`);
  if (s?.groups?.length) out.push('Largest groups: ' + s.groups.map((g) => `${g.name} ${GB(g.bytes)}`).join(', ') + '.');
  if (s?.procs?.length) out.push('Largest processes: ' + s.procs.map((p) => `${p.name} (${p.group}) ${GB(p.bytes)}`).join(', ') + '.');
  out.push(`Swap: ${GB(m.swap.used)} of ${GB(m.swap.total)}${m.ram ? `; RAM ${GB(m.ram)}` : ''}. ` + (m.tmp ? `/tmp is in RAM: ${GB(m.tmp.used)} of ${GB(m.tmp.size)}.` : '/tmp is on disk.')
    + ` Chats' temp folders: ${m.chatTmp == null ? m.chatTmpWhy ?? 'not measured' : GB(m.chatTmp)}.`);
  return out;
}

// Memory in plain words: a full cap freezes the daemon, idle chats fill swap, chat temp work fills /tmp.
// One ✓ line when all is well, else a ✗ line per problem, each with its fix and how to confirm it.
export function memoryLines(m, headless) {
  if (!m) return [];
  const lines = [], confirm = 'Confirm: p9 doctor shows "Memory is fine".', cap = m.high ?? m.max;
  const pressure = Number.isFinite(m.some) && m.some >= 10;
  // The working set: the cache the kernel can drop (inactive_file) does not slow P9 down, so it does not count when read.
  const dropped = Number.isFinite(m.slice?.stat?.inactive_file) ? m.slice.stat.inactive_file : 0, used = m.current == null ? null : m.current - dropped;
  if (cap && used != null && used >= cap * 0.9) lines.push({ ok: false, key: 'memory-cap', text: `P9 (its service and chats) uses ${GB(used)}${dropped ? ' (cache it can drop left out)' : ''} of its ${GB(cap)} cap: near it, P9 slows down and stops answering.`,
    act: 'restart', fix: `Stop chats you are not using, or restart P9 (chats resume on their next prompt). ${confirm}` });
  if (pressure) lines.push({ ok: false, key: 'memory-pressure', text: `This computer is short of memory: programs waited for it ${m.some.toFixed(0)}% of the last minute${m.full >= 1 ? ` (all of them, ${m.full.toFixed(0)}%)` : ''}.`,
    fix: `Stop chats you are not using, or close other programs; if it keeps coming back, add RAM. Confirm: p9 doctor shows "Memory is fine" (pressure under 10%).` });
  if (m.swap.total && m.swap.used / m.swap.total >= 0.8) lines.push({ ok: false, key: 'swap', text: `Swap is ${Math.round(100 * m.swap.used / m.swap.total)}% full (${GB(m.swap.used)} of ${GB(m.swap.total)}): this computer is out of RAM.`,
    fix: `Stop chats you are not using, or restart P9 to free what idle chats hold. ${confirm}` });
  const big = m.outside.filter((p) => p.bytes >= 256 * 2 ** 20), total = m.outside.reduce((sum, p) => sum + p.bytes, 0);
  if (total >= 2 ** 30) lines.push({ ok: false, key: 'memory-outside', text: `Programs P9 started are using ${GB(total)} outside the capped space each chat gets (${big.map((p) => `${p.name} ${GB(p.bytes)}`).join(', ') || m.outside.length + ' programs'}).`,
    act: 'restart', fix: `Restart P9; a program that outlives the restart is still listed here: end it (kill <pid>). ${confirm}` });
  if (m.tmp && m.tmp.used >= m.tmp.size * 0.5 && m.tmp.used >= 2 ** 30) lines.push({ ok: false, key: 'tmp', text: `/tmp is in RAM and holds ${GB(m.tmp.used)} of ${GB(m.tmp.size)}: that memory is gone until the files are deleted.`,
    fix: `Delete what you do not need in /tmp (ls -la /tmp shows what is there). ${confirm}` });
  const agents = m.outside.filter((p) => /^(claude|codex|agy|gemini|opencode)/.test(p.name));
  if (agents.length && total < 2 ** 30) lines.push({ ok: true, mark: '!', text: `${agents.length} chat agent${agents.length > 1 ? 's run' : ' runs'} outside the capped space each chat gets (${agents.map((p) => `${p.name} ${GB(p.bytes)}`).join(', ')}): ${agents.length > 1 ? 'their' : 'its'} memory has no 4 GB limit.`,
    fix: 'Nothing to do while memory is fine. If this computer runs short, restart P9.' });
  // On disk unless /tmp above is in RAM; a note, since it costs disk space, not memory.
  if (m.chatTmp >= 5 * 2 ** 30) lines.push({ ok: true, mark: '!', text: `The chats' temporary folders hold ${GB(m.chatTmp)} of disk.`,
    fix: `Archive chats you are done with: P9 deletes an archived chat's folder within an hour. They are in ${m.chatTmpDir}.` });
  if (m.idle === 0 && (headless || lines.some((line) => !line.ok))) lines.push({ ok: false, text: `"Stop idle chats after" is Never: chats nobody uses keep their memory${headless ? ' on this server' : ''}.`,
    fix: 'In P9, Settings > Chats > "Stop idle chats after": pick 61 minutes. Confirm: p9 doctor no longer shows this line.' });
  const bad = lines.find((line) => !line.ok);
  if (bad) bad.evidence = memoryEvidence(m);
  else {
    const figures = [Number.isFinite(m.some) && `pressure ${m.some.toFixed(0)}%`, m.current != null && `P9 uses ${GB(m.current)}${cap ? ` of ${GB(cap)}` : ''}`, limitWords(m.limit) && `limit ${limitWords(m.limit)}`].filter(Boolean);
    lines.unshift(figures.length ? { ok: true, text: `Memory is fine (${figures.join(', ')}).` }
      : { ok: true, mark: '–', text: 'Memory could not be read: neither the pressure nor P9\'s use was readable.' });
  }
  return lines;
}

// Two paths are one install of P9 when they name the same folder (Windows ignores case), or two versions side by side in
// one daemon folder: a packaged install stages each version in <share>/daemon/<version>, and its restart starts the
// version daemon/current names, so the version line and its restart apply.
export const sameInstall = (a, b, platform) => {
  const p = platform === 'win32' ? path.win32 : path.posix;
  const n = (x) => { const r = p.resolve(x).replace(/[\\/]$/, ''); return platform === 'win32' ? r.toLowerCase() : r; };
  const [x, y] = [n(a), n(b)];
  return x === y || (p.dirname(x) === p.dirname(y) && p.basename(p.dirname(x)) === 'daemon');
};

// The doctor and the service run different copies (a second copy took over the p9 command). The versions decide
// only the advice; a same-version second copy is a note (a dev checkout on purpose). No act: a restart starts the same copy.
function copiesLine(c, answer) {
  const ours = c.root, theirs = answer.from;
  const base = `Two copies of P9 here: this doctor runs P9 ${c.version} from ${ours}, the server runs P9 ${answer.version} from ${theirs}.`;
  const theirDoctor = `node ${quote(path.join(theirs, 'scripts', 'p9.mjs'))} doctor`, confirm = 'Confirm: p9 doctor no longer shows "Two copies of P9 here".';
  if (answer.version === c.version) return { ok: true, mark: '!', key: 'copies', text: base, fix: `Nothing to do if you meant to run this copy. The doctor of the copy the service runs: ${theirDoctor}.` };
  if (newer(answer.version, c.version)) return { ok: false, key: 'copies', text: base + ' The p9 command runs an older copy than the service.',
    fix: `A restart does not help: the service already runs the newer copy. Check with it: ${theirDoctor}. To make p9 run it, point the p9 command at ${path.join(theirs, 'scripts', 'p9.mjs')}`
      + (c.platform === 'win32' ? '' : ` (~/.local/bin/p9; scripts/install.sh run from ${theirs} writes it)`) + `, then remove ${ours} if nothing uses it. ${confirm}` };
  return { ok: false, key: 'copies', text: base + ' The service runs an older copy than this doctor.',
    fix: `A restart does not help: it starts ${theirs} again. If ${ours} is the copy you want, install the service from it`
      + (c.platform === 'win32' ? ' (run its installer)' : c.platform === 'darwin' ? ' (open that P9 app)' : ` (${quote(c.node)} ${quote(c.installer)} followed by your workspace folder)`) + `; otherwise check with the service's copy: ${theirDoctor}. ${confirm}` };
}

// One line per check: { ok, text, fix?, act?, log? }. act names a fix the doctor can make (restart, repair, rollback).
// mark: a line's own sign in place of ✓/✗ (the header has none, a skipped check has –).
export async function diagnose(c) {
  const kind = c.platform === 'win32' ? 'task' : 'service';
  const lines = [{ ok: true, mark: '', text: `Checking P9 at ${c.state} (${kind} ${c.unit}, ${c.from}).` }];
  // A check that throws says so: a crashed check must not read as one that found nothing.
  const unchecked = (what) => (error) => { lines.push({ ok: true, mark: '–', text: `Could not check ${what}: ${error?.message ?? error}.` }); return null; };
  const service = await c.service(), units = await c.units();
  const mine = units.find((u) => u.unit === c.unit), others = units.filter((u) => u.unit !== c.unit);
  // The daemon's log, only where there is one: the journal of an installed unit, daemon.log once written.
  const daemonLog = c.platform !== 'linux' ? ((await c.exists(c.daemonLog)) ? c.daemonLog : undefined) : service.installed ? c.daemonLog : undefined;
  if (!service.installed && others.length) {
    // Asked about a name that is not installed while P9 is, under another: no install fix, which would make a second P9.
    const states = others.filter((u) => u.state).map((u) => `p9 doctor --state ${quote(u.state)}`);
    lines.push({ ok: false, text: `P9 is installed as ${others.map((u) => u.unit).join(' and ')}; the doctor checked ${c.unit} (${c.from}).`,
      ...(states.length ? { fix: `To check ${states.length > 1 ? 'one of them' : 'it'}: ` + states.join(' or ') } : {}) });
  } else if (!service.installed) {
    const name = unitOf(c.state), workspace = c.platform === 'linux' ? await c.workspace() : null, here = c.platform === 'linux' && await c.exists(c.installer);
    const command = here && [quote(c.node), quote(c.installer), ...(name !== 'p9-foundation' ? ['--unit', name] : [])].join(' ');
    lines.push({ ok: false, key: 'service', text: `P9's background service is not installed (${service.name}).`, ...(c.platform !== 'linux'
      ? { act: 'repair', fix: `Repair it: P9 ${c.platform === 'win32' ? 'registers its scheduled task' : 'sets up its login item'} again and starts it. Confirm: p9 doctor shows "The server answers: P9 ${c.version}."` }
      : { fix: (!command ? 'Run P9\'s installer again.' : workspace ? `Install it: ${command} ${quote(workspace)}`
        : `P9 did not record which workspace folder this install used. Install it with ${command} followed by your workspace folder, or run P9's installer again.`),
        confirm: `p9 doctor shows "The server answers: P9 ${c.version}."` }) });
  } else if (!service.running) {
    lines.push({ ok: false, key: 'service', text: `P9's background service is installed but not running (${service.detail}).`, act: 'repair',
      fix: `Repair it: P9 starts the service again from its own settings. Confirm: p9 doctor shows "The server answers: P9 ${c.version}."`
        // An update keeps chats' agents running while P9 restarts (apps/server/holders.mjs); with P9 down they stop on their own within 20 min.
        + (c.platform === 'linux' ? ' To stop every chat agent and what it started now: systemctl --user stop p9.slice' : ''), log: daemonLog });
  } else lines.push({ ok: true, text: `P9's background service is running (${service.name}).` });

  const WORDS = { ENOENT: 'nothing is running at its address', ECONNREFUSED: 'nothing is running at its address', timeout: 'no answer in 2 s',
    unhealthy: 'it answered with an error', dropped: 'the answer broke off' };
  const answer = await c.health().catch((error) => ({ error: WORDS[error.code] ?? WORDS[error.message] ?? error.code ?? error.message }));
  const memory = await c.memory?.().catch(unchecked('memory')), squeezed = memory && Number.isFinite(memory.some) && memory.some >= 10;
  // A daemon starved of memory answers late, not never; the restart is still the fix, the memory lines say why.
  if (answer.error === WORDS.timeout && squeezed) answer.error = `answering slowly: memory pressure ${memory.some.toFixed(0)}%`;
  if (answer.error && !service.installed) lines.push({ ok: true, mark: '–', text: 'The server check is skipped: it needs the service above.' });
  else if (answer.error) {
    lines.push({ ok: false, key: 'server', text: squeezed && answer.error.startsWith('answering slowly') ? `The server on this computer is ${answer.error}.` : `The server on this computer is not answering (${answer.error}).`, log: daemonLog,
      ...(service.running ? { act: 'restart', fix: `Restart it. Confirm: p9 doctor shows "The server answers: P9 ${c.version}."` } : { fix: 'Fix the service above first.' }) });
  }
  if (answer.error) {
    const missing = c.platform === 'linux' && missingLibrary(await c.read(path.join(c.share, 'service-install.log')));
    if (missing) lines.push({ ok: false, text: `A system library P9 needs is missing (${missing}).`, fix: `Install it: sudo apt install ${missing}, then restart P9 (systemctl --user restart ${c.unit}). Confirm: p9 doctor shows "The server answers: P9 ${c.version}."` });
  } else if (c.root && answer.from && !sameInstall(answer.from, c.root, c.platform)) {
    // The doctor is another copy than the one the service runs. A restart starts the same copy again (and drops
    // every chat), so the fix is which copy runs, never a restart.
    lines.push({ ok: true, text: `The server answers: P9 ${answer.version}.` + (answer.node ? ` It runs on Node ${answer.node}.` : '') }, copiesLine(c, answer));
  } else if (answer.version !== c.version) {
    lines.push({ ok: false, key: 'version', text: `The server runs P9 ${answer.version}, but P9 ${c.version} is installed here.`, act: 'restart',
      fix: `Restart it, so it runs the installed version. Confirm: p9 doctor shows "The server answers: P9 ${c.version}."` });
  } else lines.push({ ok: true, text: `The server answers: P9 ${answer.version}.` + (answer.node ? ` It runs on Node ${answer.node}.` : '') });
  // An update by hand can leave the service on the old Node (an older install.sh's printed line restarts without moving it).
  if (answer.node && older(answer.node, NODE_FIXED)) {
    const from = answer.from ?? c.root, mover = c.platform === 'linux' && from && await c.exists(path.join(from, 'scripts', 'service-node.mjs'));
    lines.push({ ok: false, key: 'node', text: `The server runs on Node ${answer.node}, which has a critical security flaw (CVE-2026-143945), fixed in ${NODE_FIXED}.`,
      fix: (mover ? `In ${from} run: node scripts/service-node.mjs --restart (if it names a Node of your own, update that Node first).` : 'Update P9: its newest version brings the fixed Node.') + ` Confirm: p9 doctor shows a server on Node ${NODE_FIXED} or newer.` });
  }
  // Which copy of P9 is which: the issue reader needs both folders, and the node, to tell a stale copy from a stale service.
  if (c.root && !lines.some((l) => l.key === 'copies')) lines.push({ ok: true, mark: '', text: answer.from
    ? (path.resolve(answer.from) === path.resolve(c.root) ?`This doctor and the server run the same copy of P9: ${c.root} (doctor's node ${c.nodeVersion}).`
      : `This doctor and the server run the same install of P9: the doctor from ${c.root}, the server from ${answer.from} (doctor's node ${c.nodeVersion}).`)
    : `This doctor runs P9 ${c.version} from ${c.root} (node ${c.nodeVersion}); the server did not say which copy it runs.` });

  // A server older than the apps connecting to it: the last update an app asked for did not finish. The record is the job
  // the server holds in memory, else last-try.json (update.mjs); before both, a job log newer than the swap's result.json.
  if (mine && c.platform !== 'win32') {
    const folder = path.join(mine.ownership ?? path.join(c.home, '.local', 'state', unitOf(c.state)), 'update');
    const result = json(await c.read(path.join(folder, 'result.json'))), live = answer.error ? null : await c.updateJob?.();
    const tried = live?.version ? { ...live, at: live.started } : json(await c.read(path.join(folder, 'last-try.json')));
    const running = answer.version ?? (result?.ok ? result.version : null), done = (id) => result?.ok && result.id === id;
    const logs = (await c.list(folder)).filter((f) => f.name.endsWith('.log')).sort((a, b) => b.mtime - a.mtime);
    if (tried?.version && !done(tried.id) && !(running && !newer(tried.version, running))) {
      const log = path.join(folder, tried.id + '.log');
      // A live job is trusted however long it runs (its turn wait lasts up to two hours, update.mjs); the hour is for a record.
      if (tried.phase !== 'failed' && (live?.version || Date.now() - tried.at < 60 * 60_000)) lines.push({ ok: true, text: `An update to P9 ${tried.version} is under way (${tried.phase}, since ${when(tried.at)}).` });
      else lines.push({ log, key: 'update', ...updateFailure(tried, running ?? '(version unknown)') });
    } else if (logs[0] && !tried && !done(logs[0].name.slice(0, -4)) && logs[0].mtime > (result?.at ?? 0)) {
      lines.push({ ok: true, mark: '!', text: `An app asked this server to update on ${when(logs[0].mtime)} and the update did not finish. This server runs P9 ${running ?? '(version unknown)'}, `
        + 'which does not record the version asked for or why it stopped, and it has restarted since, so that is lost.',
        fix: 'Nothing to do if P9 works. To try again, connect from the app; the next update records both.', log: path.join(folder, logs[0].name) });
    }
  }

  // A newer release than the server runs: a note with the update as its act, asked after the fixes (runDoctor). Not while
  // an update runs or for a version it already tried (triedBefore, as the desktop; the record above says those, with a restart as the fix), nor for a server that cannot update itself.
  if (c.updateCheck && answer.error && service.installed) lines.push({ ok: true, mark: '–', text: 'The check for a newer P9 is skipped: it needs the server above.' });
  else if (c.updateCheck && !answer.error) {
    const offer = await c.updateCheck().catch(unchecked('for a newer P9'));
    if (offer?.error) lines.push({ ok: true, mark: '–', text: `Could not check for a newer P9: ${offer.error}.` });
    else if (offer?.newer && offer.supported && !offer.tried && !(offer.job && offer.job.phase !== 'failed') && !triedBefore({ job: offer.job }, offer.latest))
      lines.push({ ok: true, mark: '!', key: 'release', act: 'update', update: offer.latest, text: `P9 ${offer.latest} is out; this server runs P9 ${offer.version}.`,
        fix: 'p9 doctor updates it when run in a terminal: it asks at the end. Or press Update in Settings on the phone. The update waits for running turns to finish, then restarts.' });
  }

  for (const profile of c.profiles) {
    const file = path.join(profile, 'update-state.json');
    if (!await c.exists(file)) continue;
    const start = readState(file), log = path.join(profile, 'p9-update.log');
    const failing = Object.entries(start.failed).find(([version]) => !start.healthy.includes(version));
    if (failing) {
      const [from, count] = failing, to = start.healthy.find((version) => version !== from);
      const why = firstLine(await c.read(path.join(c.share, 'failed-start.log')))
        || firstLine((await c.read(log)).split(/\r?\n/).filter((line) => line.includes('not healthy')).at(-1) ?? '').replace(/^\S+ /, '');
      const canGoBack = to && c.platform === 'win32' && await c.exists(path.join(c.share, 'launcher', 'p9-launch.ps1'));
      lines.push({ ok: false, text: `The update to P9 ${from} failed ${count} of 2 starts${why ? ': ' + why : ''}.`, log,
        ...(canGoBack ? { act: 'rollback', rollback: { from, to, profile }, fix: `Go back to P9 ${to} now (P9 does it on its own after the second failed start). Quit P9 first. Confirm: p9 doctor shows "The last update started healthy".` }
          : { fix: to ? `P9 goes back to ${to} on its own after the second failed start. Confirm: p9 doctor shows "The last update started healthy".` : 'No earlier version started healthy here, so there is nothing to go back to: reinstall P9. Confirm: p9 doctor shows "The last update started healthy".' }) });
    } else if (start.healthy[0]) lines.push({ ok: true, text: `The last update started healthy (P9 ${start.healthy[0]}).` });
    // The updater's last state is an error about a release's missing update file (latest.yml and kin): GitHub's side, not this computer.
    const recent = (await c.read(log)).split(/\r?\n/).slice(-40);
    if (/ state error\b/.test(recent.findLast((l) => / state \w+/.test(l)) ?? '') && recent.some((l) => /latest[\w-]*\.yml/.test(l) && /404|Cannot find/i.test(l)))
      lines.push({ ok: true, mark: '!', text: 'The update channel is broken on GitHub\'s side: the newest release went out without its update file.', fix: 'Nothing to do on this computer. The next release fixes it; P9 keeps running the version it has.', log });
    const back = await c.read(path.join(c.share, 'rollback.json'));
    try { const record = JSON.parse(back); lines.push({ ok: true, text: `P9 last went back from ${record.from} to ${record.to} (${record.at}); ${record.from} is skipped.`, log: path.join(c.share, 'rollback.log') }); } catch {}
    try {
      const host = JSON.parse(await c.read(path.join(profile, 'p9-server.json')))?.host;
      if (typeof host === 'string' && host) {
        const there = await c.probe?.(host);
        lines.push(there === 'no-p9' ? { ok: false, text: `The app uses Server mode on ${host}, but no P9 is running on ${host}.`, fix: `Run p9 doctor on ${host} (it starts or repairs the service there), or pick the right computer in Settings > Server. Confirm: p9 doctor shows "P9 is there".` }
          : there === 'unreachable' ? { ok: true, mark: '!', text: `The app uses Server mode on ${host}, and this computer could not reach it over ssh without a password.`, fix: `If the app connects fine, ${host} needs a password or a key this check does not have. Run p9 doctor on ${host} too.` }
          : { ok: true, text: `The app uses Server mode on ${host}${there === 'p9' ? ', and P9 is there' : ''}: these checks cover this computer only. Run p9 doctor on ${host} too.` });
      }
    } catch {}
    break; // the first profile with an update record is the app's
  }

  const system = systemLines(await c.system?.().catch(unchecked('the service\'s files')), { unit: c.unit, headless: c.platform === 'linux' && !!(await c.workspace?.()), user: os.userInfo().username });
  for (const line of system.filter((l) => l.journal)) line.tail = await c.journal?.(line.journal);
  lines.push(...system);
  lines.push(...memoryLines(memory, c.platform === 'linux' && !!(await c.workspace?.())));
  // The server's setup check only when it answers; the database check in full only when it does not (17 s for 2 GB).
  if (!answer.error) lines.push(...setupLines(await c.setup?.()), ...programLines(await c.programs?.()));
  lines.push(...databaseLines(await c.database?.(Boolean(answer.error)).catch(unchecked('the chat database'))));

  const watches = await c.watch();
  if (watches?.warning) lines.push({ ok: false, text: `The file-watch limit is low (${watches.limit}): a few chats can use it up.`, fix: watches.warning.replace(/^.*?Raise it: /, 'Raise it: ') + ' Confirm: p9 doctor no longer shows this line.' });
  return lines;
}

export const format = (lines) => lines.map((line) => `${line.mark ?? (line.ok ? '✓' : '✗')} ${line.text}`.trimStart()
  + (line.fix ? `\n    ${line.mark === '!' ? 'Note' : 'Fix'}: ${line.fix}` : '') + (line.confirm ? `\n    Confirm: ${line.confirm}` : '') + (line.log ? `\n    Log: ${line.log}` : '')
  + (line.evidence?.length ? '\n' + line.evidence.map((l) => '      ' + l).join('\n') : '')
  + (line.tail ? '\n' + line.tail.split('\n').map((l) => '      ' + l).join('\n') : '')).join('\n') + '\n';

// GitHub's prefilled bug form with the doctor's text, names and keys removed (the rollback report's sanitize), title too.
// Too long for a link: the ✓ lines go first, so the ✗ lines and the evidence under them stay whole; then the end is cut.
export function issue(lines, text, platform = process.platform) {
  const params = (doctor) => ({ template: 'bug.yml', title: sanitize('p9 doctor: ' + (lines.find((line) => !line.ok)?.text ?? 'a problem')),
    what: 'p9 doctor found a problem it could not fix (the output is below).', version: VERSION,
    install: platform === 'win32' ? 'Windows installer (x64)' : 'Other', doctor: sanitize(doctor) });
  const first = issueLink(params(text), 'doctor', '[cut to fit a link]');
  if (!first.cut) return first.link;
  const all = text.split('\n'), kept = all.filter((l) => !l.startsWith('✓ '));
  return issueLink(params(kept.join('\n') + `\n[${all.length - kept.length} ✓ lines left out to fit a link]`), 'doctor', '[cut to fit a link]').link;
}

// Repairs this doctor made, kept for a day in <share>/doctor-repairs.json (the last 5 runs that made one): the next run's
// issue carries what the ✗ lines showed before them, and a repair that did not clear its line is not offered again within the hour.
const REPAIRS = 'doctor-repairs.json';
const pastRuns = async (c) => {
  const runs = json(await c.read(path.join(c.share, REPAIRS)));
  return (Array.isArray(runs) ? runs : []).filter((run) => Array.isArray(run?.actions) && typeof run.report === 'string' && Date.now() - Date.parse(run.at) < 24 * 3600_000);
};
// One check across runs: its key, else its text with the figures taken out (a disk's free MB moves between two reads).
const keyOf = (line) => line.key ?? line.text.replace(/\d[\d.,]*/g, '#');
const said = (a) => `- ${a.act} for "${a.text}": ${a.result}`;

// Every agent P9 runs, and the arguments before the first prompt of an interactive session (agy's -i: its bare
// prompt would be a print run that exits). agentsOnPath offers those on PATH.
export const FIRST_PROMPT = { claude: [], codex: [], agy: ['-i'] };
export async function agentsOnPath(env = process.env, platform = process.platform, exists = (file) => access(file).then(() => true, () => false)) {
  const found = [];
  for (const name of Object.keys(FIRST_PROMPT)) {
    for (const dir of (env.PATH ?? env.Path ?? '').split(path.delimiter).filter(Boolean)) {
      const hits = await Promise.all((platform === 'win32' ? ['.exe', '.cmd'] : ['']).map((ext) => exists(path.join(dir, name + ext))));
      if (hits.some(Boolean)) { found.push(name); break; }
    }
  }
  return found;
}

// The command: the report, then each fix the doctor can make, asked one by one (yes: all of them, unasked), then the
// issue link and the agents for what is left. ask(question) resolves the answer, or is null when nobody can answer.
// Every repair is checked again: "Done." only when the checks, run again, no longer show its line; each repair runs once a
// run, and one that left its line (or another) wrong is not offered for that line again within the hour (a restart
// repeated on every run drops every chat each time).
export async function runDoctor({ c, out = (text) => process.stdout.write(text), ask = null, yes = false, agents = [], launch = () => {} }) {
  // Frozen before any repair: a repair that makes a ✗ look fine afterwards must not take what it showed out of the issue.
  const lines = await diagnose(c), text = format(lines), at = new Date().toISOString();
  out(text);
  const past = await pastRuns(c), left = [], actions = [], ran = new Set();
  const failedBefore = past.flatMap((run) => run.actions.map((a) => ({ ...a, at: run.at }))).filter((a) => Date.now() - Date.parse(a.at) < 3600_000);
  let now = null; // the checks run again after the last repair
  for (const line of lines.filter((l) => !l.ok)) {
    if (now && !now.some((l) => !l.ok && keyOf(l) === keyOf(line))) { out(`  Cleared by the repair above: ${line.text}\n`); continue; }
    if (!line.act || !(yes || ask)) { left.push(line); continue; }
    if (ran.has(line.act)) { out(`  Not offered again: the ${line.act} already ran in this run and this is still wrong: ${line.text}\n`); left.push(line); continue; }
    const tried = failedBefore.find((a) => a.act === line.act && a.after?.includes(keyOf(line)));
    if (tried) { out(`  Not offered: the ${line.act} at ${tried.at} did not clear this: ${line.text}\n`); left.push(line); continue; }
    const go = yes || /^y/i.test((await ask(`Fix "${line.text}"? y/n `)) ?? '');
    if (!go) { left.push(line); continue; }
    if (line.act === 'rollback' && await c.appRunning()) { out('  Not done: quit P9 first, then run p9 doctor again.\n'); left.push(line); continue; }
    const result = await c.fixes[line.act](line.rollback ?? line.pid).catch((error) => ({ error: error.message }));
    ran.add(line.act);
    if (line.act === 'rollback' && !result?.error) { out('P9 is going back now; it opens when the install is done.\n'); return 0; }
    let outcome, after;
    if (result?.error) {
      outcome = `not fixed: ${result.error}${result.detail ? ' (' + result.detail + ')' : ''}`;
      after = [keyOf(line)];
    } else {
      now = await diagnose(c);
      after = now.filter((l) => !l.ok).map(keyOf);
      const still = now.find((l) => !l.ok && keyOf(l) === keyOf(line));
      outcome = still ? `not fixed: after the ${line.act} the check still shows "${still.text}"` : 'done, checked again';
    }
    out(outcome.startsWith('done') ? '  Done.\n' : `  ${outcome[0].toUpperCase()}${outcome.slice(1)}\n`);
    if (!outcome.startsWith('done')) left.push(line);
    actions.push({ act: line.act, key: keyOf(line), text: line.text, result: outcome, after });
  }
  // The update is no ✗ line: asked once at the end, at a terminal only, also under --yes (--yes fixes what is wrong; an update needs a yes).
  const release = lines.find((l) => l.act === 'update');
  if (release && ask && /^y/i.test((await ask(`Update P9 on this server to ${release.update}? It waits for running turns to finish, then restarts. y/n `)) ?? '')) {
    const printed = new Set();
    const result = await c.fixes.update(release.update, (event) => {
      const words = serverUpdateNotice(event)?.a.txt;
      if (words && !printed.has(words)) { printed.add(words); out(`  ${words}\n`); }
    }).catch((error) => ({ phase: 'failed', error: error.message }));
    // current, unknown: nothing was told; the server changed meanwhile or stopped answering.
    if (!printed.size) out(`  Not updated (${result?.phase ?? 'no answer'}). Run p9 doctor again to check.\n`);
  }
  if (actions.length) await c.write?.(path.join(c.share, REPAIRS), JSON.stringify([...past, { at, report: format(lines.filter((l) => !l.ok)), actions }].slice(-5)))
    .catch((error) => out(`  (The repairs were not recorded: ${error.message}.)\n`));
  if (!left.length) { out(lines.every((l) => l.ok) ? (lines.some((l) => l.mark === '!') ? 'Nothing to fix on this computer.\n' : 'Nothing wrong found.\n') : 'Run p9 doctor again to check.\n'); return lines.every((l) => l.ok) ? 0 : 1; }
  // The issue carries what the lines point to: the journal's last lines and each failed job's log tail.
  // A line that already shows the journal (its tail) carries it in the text; a second copy would push the job logs out of the link.
  const journal = left.some((l) => l.journal || l.log === c.daemonLog) && !left.some((l) => l.tail) ? await c.journal?.(20) : '';
  const tails = await Promise.all(left.filter((l) => l.log && l.log !== c.daemonLog && l.log.endsWith('.log')).map(async (l) => `\n${path.basename(l.log)}, last lines:\n` + (await c.read(l.log)).trimEnd().split(/\r?\n/).slice(-20).join('\n')));
  // The lines above are from before any repair; what each repair did, and the last two earlier runs' ✗ lines from before theirs.
  const repairs = actions.length ? '\nRepairs in this run (the lines above are from before them):\n' + actions.map(said).join('\n') + '\n' : '';
  const earlier = past.slice(-2).map((run) => `\nEarlier run ${run.at}, before its repairs:\n${run.report}${run.actions.map(said).join('\n')}\n`).join('');
  const report = text + repairs + earlier + (journal ? `\nService log, last lines:\n${journal}\n` : '') + tails.join('');
  out(`\nNot fixed here. ${left.some((l) => l.log) ? 'Read the log named above, or file' : 'File'} an issue (names, addresses and keys are removed; read it before you send):\n${issue(left, report, c.platform)}\n`);
  if (ask && agents.length) {
    const pick = ((await ask(`Fix with an agent? (${agents.join('/')}/n) `)) ?? '').trim().toLowerCase();
    if (agents.includes(pick)) await launch(pick, text);
  }
  return 1;
}

// The agent, interactive in this terminal, told where the doctor's output is. The text goes in a file, not the command
// line: on Windows an npm agent is a .cmd, run through cmd.exe, which would read the output's quotes and symbols as its own.
export async function startAgent(agent, text, platform = process.platform) {
  const file = path.join(await mkdtemp(path.join(os.tmpdir(), 'p9-doctor-')), 'p9-doctor.txt');
  await writeFile(file, text, { mode: 0o600 });
  const prompt = `P9's doctor (p9 doctor) found problems on this computer. Its output is in ${file}. Read it, explain each problem `
    + 'in plain words, propose the fix, and ask before you change anything.';
  return new Promise((resolve) => spawn(agent, [...FIRST_PROMPT[agent], platform === 'win32' ? `"${prompt}"` : prompt], { stdio: 'inherit', shell: platform === 'win32' })
    .on('exit', resolve).on('error', (error) => { process.stderr.write(`p9: ${agent} did not start: ${error.message}\n`); resolve(); }));
}

// p9 doctor [--yes] from scripts/p9.mjs. Prompts only at a terminal.
export async function main({ state, from, yes = false }) {
  const tty = process.stdin.isTTY && process.stdout.isTTY;
  const rl = tty ? createInterface({ input: process.stdin, output: process.stdout }) : null;
  try {
    return await runDoctor({ c: computer({ state, from }), yes, ask: rl && ((question) => rl.question(question)), agents: tty ? await agentsOnPath() : [],
      launch: (agent, text) => { rl.close(); return startAgent(agent, text); } });
  } finally { rl?.close(); }
}
