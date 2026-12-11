// p9 doctor: what is wrong with P9 on this computer, one line per check in plain words, and the fix for each ✗.
// It reads the service (systemd unit or scheduled task), the logs and the update record directly, so it works with no
// server running. The fixes it can make (restart, repair, go back to the last version that started) it asks about one
// by one; the rest name the log to read and the issue to file. The app's bug reports carry the same text.
import { execFile, spawn } from 'node:child_process';
import { access, mkdtemp, readFile, readdir, readlink, stat, statfs, writeFile } from 'node:fs/promises';
import { createInterface } from 'node:readline/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { health, daemonRequest, windowsTask, restartLinuxService, repairLinuxService, restartWindowsTask, repairWindowsTask, watchLimit, missingLibrary, unitFor } from './teh.mjs';
import { shareRoot, readState, writeState, rolledBack, launcherCommand, sanitize } from '../apps/desktop/rollback.mjs';
import { issueLink } from '../apps/server/anymouse.mjs';
import { unitOf, windowsTaskName, windowsStateRoot } from '../apps/server/windows.mjs';
import { CATALOG } from '../apps/server/agents.mjs';
import { SCHEMA } from '../apps/server/ledger.mjs';
import { probeServer } from '../apps/desktop/remote.mjs';
import { newer } from '../apps/server/update.mjs';
import { SLICE } from '../apps/server/process-tree.mjs';

export const VERSION = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8')).version;
const read = (file) => readFile(file, 'utf8').catch(() => '');
const firstLine = (text) => text.split(/\r?\n/).find(Boolean) ?? '';
const json = (text) => { try { return JSON.parse(text); } catch { return null; } };
// A shell word that pastes as is (sh): one single-quoted string.
const quote = (text) => `'${String(text).replace(/'/g, "'\\''")}'`;
const when = (ms) => new Date(ms).toLocaleString('sv-SE').slice(0, 16);
const arg = (line, name) => { const m = new RegExp(`--${name} (?:"([^"]*)"|(\\S+))`).exec(line); return m ? m[1] ?? m[2] : undefined; };

// The P9 daemons installed here: Linux user units whose ExecStart runs P9's server (other p9-* units on a machine are
// timers and scripts), Windows scheduled tasks named P9*. A drop-in's ExecStart wins over the unit's, as in systemd.
function installedUnits(platform, env) {
  const run = (file, args) => new Promise((resolve) => execFile(file, args, { encoding: 'utf8', timeout: 15000, windowsHide: true }, (error, stdout) => resolve(error ? '' : stdout)));
  if (platform === 'win32') {
    const powershell = path.join(env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    return run(powershell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', "Get-ScheduledTask -TaskName 'P9*' -ErrorAction SilentlyContinue | ForEach-Object { $_.TaskName }"])
      .then((out) => out.split(/\r?\n/).map((name) => name.trim()).filter(Boolean).map((unit) => ({ unit })));
  }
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
  const base = platform === 'win32' ? env.APPDATA || path.join(home, 'AppData', 'Roaming') : env.XDG_CONFIG_HOME || path.join(home, '.config');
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
    unit: platform === 'win32' ? windowsTaskName(unitOf(state)) : unitFor(state),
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
    service: async () => {
      if (platform === 'win32') {
        const task = await windowsTask(state);
        return { name: `the scheduled task ${windowsTaskName(unitOf(state))}`, installed: !!task, running: task?.state === 'Running', detail: task ? String(task.state).toLowerCase() : 'missing' };
      }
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
    journal: (n) => platform !== 'linux' ? Promise.resolve('') : new Promise((resolve) => execFile('journalctl', ['--user', '-u', unitFor(state), '-n', String(n), '--no-pager', '-o', 'cat'],
      { timeout: 10000 }, (error, stdout) => resolve(error ? '' : stdout.trimEnd()))),
    // The server's own setup check (workspace, settings, sign-ins, programs): the doctor reads it instead of redoing it.
    setup: () => daemonRequest(state, 'GET', '/setup', undefined, undefined, 8000).then((r) => r.body?.workspace ? r.body : null, () => null),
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
      const unit = await show(unitFor(state), 'MemoryCurrent,MemoryHigh,MemoryMax,MainPID,ControlGroup'), slice = await show(SLICE, 'MemoryCurrent,MemoryHigh,MemoryMax');
      const bytes = (v) => (/^\d+$/.test(v ?? '') ? Number(v) : null);
      // The cap is on p9.slice (install-service.mjs), which holds the daemon and every chat; a unit with its own cap and no slice one uses that.
      const capped = bytes(slice.MemoryHigh) ?? bytes(slice.MemoryMax) ? slice : unit;
      const psi = await read('/proc/pressure/memory'), avg = (kind) => Number(new RegExp(`^${kind} avg10=[\\d.]+ avg60=([\\d.]+)`, 'm').exec(psi)?.[1] ?? NaN);
      const info = await read('/proc/meminfo'), kb = (name) => Number(new RegExp(`^${name}:\\s+(\\d+)`, 'm').exec(info)?.[1] ?? 0) * 1024;
      const tmpfs = (await read('/proc/mounts')).split('\n').some((line) => /^\S+ \/tmp tmpfs /.test(line));
      const disk = tmpfs ? await statfs('/tmp').catch(() => null) : null;
      const ownership = path.join(home, '.local', 'state', unitOf(state));
      const chatTmp = Number((await sh('du', ['-sb', path.join(ownership, 'tmp')])).split('\t')[0]) || 0;
      // The service's own group: every process but the daemon is something P9 started outside a chat's capped space.
      const main = Number(unit.MainPID), procs = unit.ControlGroup ? (await read(path.join('/sys/fs/cgroup', unit.ControlGroup, 'cgroup.procs'))).split('\n').map(Number).filter((pid) => pid && pid !== main) : [];
      const outside = (await Promise.all(procs.map(async (pid) => {
        const st = await read(`/proc/${pid}/status`);
        return { name: /^Name:\s+(.+)$/m.exec(st)?.[1] ?? String(pid), bytes: Number(/^VmRSS:\s+(\d+)/m.exec(st)?.[1] ?? 0) * 1024 };
      }))).filter((p) => p.bytes);
      const idle = await daemonRequest(state, 'GET', '/idle-stop', undefined, undefined, 5000).then((r) => r.body?.minutes ?? null, () => null);
      return { current: bytes(capped.MemoryCurrent), high: bytes(capped.MemoryHigh), max: bytes(capped.MemoryMax), some: avg('some'), full: avg('full'),
        swap: { total: kb('SwapTotal'), used: kb('SwapTotal') - kb('SwapFree') }, ram: kb('MemTotal'),
        tmp: disk && { used: (disk.blocks - disk.bfree) * disk.bsize, size: disk.blocks * disk.bsize }, chatTmp, chatTmpDir: path.join(ownership, 'tmp'), outside, idle };
    },
    // The daemon's own log: daemon.log beside the state folder on Windows (install-windows.ps1), the journal on Linux.
    daemonLog: platform === 'win32' ? path.join(path.dirname(state), 'daemon.log') : `journalctl --user -u ${unitFor(state)}`,
    // An app still running would hold its files while an older installer replaces them.
    appRunning: () => platform !== 'win32' ? Promise.resolve(false) : new Promise((resolve) => execFile('tasklist', ['/FI', 'IMAGENAME eq P9 Event Horizon.exe', '/NH'],
      { windowsHide: true, timeout: 10000 }, (error, stdout) => resolve(!error && stdout.includes('P9 Event Horizon.exe')))),
    fixes: {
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
  const asked = `The update to P9 ${t.version}, asked on ${when(t.at)},`, retry = 'Restart P9 on this server (it forgets the failed try), then connect from the app again.';
  const confirm = `Confirm: p9 doctor shows "The server answers: P9 ${t.version}."`;
  if (t.error === 'version-mismatch') return { ok: true, mark: '!', text: `${asked} was refused: its files say they are P9 ${t.found ?? '(no readable version)'}. `
    + `That release was built wrong; this computer is fine and keeps running P9 ${running}.`, fix: `Nothing to do here. Connect from an app newer than ${t.version} once one is out; it updates this server.` };
  const said = {
    'download-failed': `could not download that version (${t.detail ?? 'no reason given'}).`,
    incomplete: 'arrived incomplete from the app.', 'unpack-failed': 'arrived as an archive that does not unpack.',
    'build-failed': 'did not build; the log shows the step that broke.',
    'dependency-check-failed': 'stopped: the check for the programs that version needs did not run.',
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
  if (m.lock && m.lock.pid !== m.mainPid) lines.push({ ok: false, text: `Another process (${m.lock.name}, PID ${m.lock.pid}) holds P9's lock, so the service cannot start its own P9.`,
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
  // Programs P9 needs that are not part of it (tmux for terminals, ssh...); an agent's own program is in its sign-in above.
  for (const d of (s.dependencies ?? []).filter((d) => !d.ok && !CATALOG.some((a) => a.id === d.id)))
    lines.push({ ok: false, text: `Missing: ${d.why}`, fix: (d.command ? `Run: ${d.command}.` : `Install ${d.id}.`) + confirm });
  return lines;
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

// Memory in plain words: a full cap freezes the daemon, idle chats fill swap, chat temp work fills /tmp.
// One ✓ line when all is well, else a ✗ line per problem, each with its fix and how to confirm it.
export function memoryLines(m, headless) {
  if (!m) return [];
  const lines = [], confirm = 'Confirm: p9 doctor shows "Memory is fine".', cap = m.high ?? m.max;
  const pressure = Number.isFinite(m.some) && m.some >= 10;
  if (cap && m.current != null && m.current >= cap * 0.9) lines.push({ ok: false, text: `P9 (its service and chats) uses ${GB(m.current)} of its ${GB(cap)} cap: near it, P9 slows down and stops answering.`,
    act: 'restart', fix: `Stop chats you are not using, or restart P9 (chats resume on their next prompt). ${confirm}` });
  if (pressure) lines.push({ ok: false, text: `This computer is short of memory: programs waited for it ${m.some.toFixed(0)}% of the last minute${m.full >= 1 ? ` (all of them, ${m.full.toFixed(0)}%)` : ''}.`,
    fix: `Stop chats you are not using, or close other programs; if it keeps coming back, add RAM. Confirm: p9 doctor shows "Memory is fine" (pressure under 10%).` });
  if (m.swap.total && m.swap.used / m.swap.total >= 0.8) lines.push({ ok: false, text: `Swap is ${Math.round(100 * m.swap.used / m.swap.total)}% full (${GB(m.swap.used)} of ${GB(m.swap.total)}): this computer is out of RAM.`,
    fix: `Stop chats you are not using, or restart P9 to free what idle chats hold. ${confirm}` });
  const big = m.outside.filter((p) => p.bytes >= 256 * 2 ** 20), total = m.outside.reduce((sum, p) => sum + p.bytes, 0);
  if (total >= 2 ** 30) lines.push({ ok: false, text: `Programs P9 started are using ${GB(total)} outside the capped space each chat gets (${big.map((p) => `${p.name} ${GB(p.bytes)}`).join(', ') || m.outside.length + ' programs'}).`,
    act: 'restart', fix: `Restart P9; a program that outlives the restart is still listed here: end it (kill <pid>). ${confirm}` });
  if (m.tmp && m.tmp.used >= m.tmp.size * 0.5 && m.tmp.used >= 2 ** 30) lines.push({ ok: false, text: `/tmp is in RAM and holds ${GB(m.tmp.used)} of ${GB(m.tmp.size)}: that memory is gone until the files are deleted.`,
    fix: `Delete what you do not need in /tmp (ls -la /tmp shows what is there). ${confirm}` });
  const agents = m.outside.filter((p) => /^(claude|codex|agy|gemini|opencode)/.test(p.name));
  if (agents.length && total < 2 ** 30) lines.push({ ok: true, mark: '!', text: `${agents.length} chat agent${agents.length > 1 ? 's run' : ' runs'} outside the capped space each chat gets (${agents.map((p) => `${p.name} ${GB(p.bytes)}`).join(', ')}): ${agents.length > 1 ? 'their' : 'its'} memory has no 4 GB limit.`,
    fix: 'Nothing to do while memory is fine. If this computer runs short, restart P9.' });
  // On disk unless /tmp above is in RAM; a note, since it costs disk space, not memory.
  if (m.chatTmp >= 5 * 2 ** 30) lines.push({ ok: true, mark: '!', text: `The chats' temporary folders hold ${GB(m.chatTmp)} of disk.`,
    fix: `Archive chats you are done with: P9 deletes an archived chat's folder within an hour. They are in ${m.chatTmpDir}.` });
  if (m.idle === 0 && (headless || lines.some((line) => !line.ok))) lines.push({ ok: false, text: `"Stop idle chats after" is Never: chats nobody uses keep their memory${headless ? ' on this server' : ''}.`,
    fix: 'In P9, Settings > Chats > "Stop idle chats after": pick 61 minutes. Confirm: p9 doctor no longer shows this line.' });
  if (!lines.some((line) => !line.ok)) lines.unshift({ ok: true, text: `Memory is fine${Number.isFinite(m.some) ? ` (pressure ${m.some.toFixed(0)}%` : ' ('}${m.current != null ? `${Number.isFinite(m.some) ? ', ' : ''}P9 uses ${GB(m.current)}${cap ? ` of ${GB(cap)}` : ''}` : ''}).` });
  return lines;
}

// One line per check: { ok, text, fix?, act?, log? }. act names a fix the doctor can make (restart, repair, rollback).
// mark: a line's own sign in place of ✓/✗ (the header has none, a skipped check has –).
export async function diagnose(c) {
  const kind = c.platform === 'win32' ? 'task' : 'service';
  const lines = [{ ok: true, mark: '', text: `Checking P9 at ${c.state} (${kind} ${c.unit}, ${c.from}).` }];
  const service = await c.service(), units = await c.units();
  const mine = units.find((u) => u.unit === c.unit), others = units.filter((u) => u.unit !== c.unit);
  // The daemon's log, only where there is one: the journal of an installed unit, daemon.log once written.
  const daemonLog = c.platform === 'win32' ? ((await c.exists(c.daemonLog)) ? c.daemonLog : undefined) : service.installed ? c.daemonLog : undefined;
  if (!service.installed && others.length) {
    // Asked about a name that is not installed while P9 is, under another: no install fix, which would make a second P9.
    const states = others.filter((u) => u.state).map((u) => `p9 doctor --state ${quote(u.state)}`);
    lines.push({ ok: false, text: `P9 is installed as ${others.map((u) => u.unit).join(' and ')}; the doctor checked ${c.unit} (${c.from}).`,
      ...(states.length ? { fix: `To check ${states.length > 1 ? 'one of them' : 'it'}: ` + states.join(' or ') } : {}) });
  } else if (!service.installed) {
    const name = unitOf(c.state), workspace = c.platform === 'win32' ? null : await c.workspace(), here = c.platform !== 'win32' && await c.exists(c.installer);
    const command = here && [quote(c.node), quote(c.installer), ...(name !== 'p9-foundation' ? ['--unit', name] : [])].join(' ');
    lines.push({ ok: false, text: `P9's background service is not installed (${service.name}).`, ...(c.platform === 'win32'
      ? { act: 'repair', fix: `Repair it: P9 registers its scheduled task again and starts it. Confirm: p9 doctor shows "The server answers: P9 ${c.version}."` }
      : { fix: (!command ? 'Run P9\'s installer again.' : workspace ? `Install it: ${command} ${quote(workspace)}`
        : `P9 did not record which workspace folder this install used. Install it with ${command} followed by your workspace folder, or run P9's installer again.`),
        confirm: `p9 doctor shows "The server answers: P9 ${c.version}."` }) });
  } else if (!service.running) {
    lines.push({ ok: false, text: `P9's background service is installed but not running (${service.detail}).`, act: 'repair',
      fix: `Repair it: P9 starts the service again from its own settings. Confirm: p9 doctor shows "The server answers: P9 ${c.version}."`
        // An update keeps chats' agents running while P9 restarts (apps/server/holders.mjs); with P9 down they stop on their own within 20 min.
        + (c.platform === 'linux' ? ' To stop every chat agent and what it started now: systemctl --user stop p9.slice' : ''), log: daemonLog });
  } else lines.push({ ok: true, text: `P9's background service is running (${service.name}).` });

  const WORDS = { ENOENT: 'nothing is running at its address', ECONNREFUSED: 'nothing is running at its address', timeout: 'no answer in 2 s',
    unhealthy: 'it answered with an error', dropped: 'the answer broke off' };
  const answer = await c.health().catch((error) => ({ error: WORDS[error.code] ?? WORDS[error.message] ?? error.code ?? error.message }));
  const memory = await c.memory?.().catch(() => null), squeezed = memory && Number.isFinite(memory.some) && memory.some >= 10;
  // A daemon starved of memory answers late, not never; the restart is still the fix, the memory lines say why.
  if (answer.error === WORDS.timeout && squeezed) answer.error = `answering slowly: memory pressure ${memory.some.toFixed(0)}%`;
  if (answer.error && !service.installed) lines.push({ ok: true, mark: '–', text: 'The server check is skipped: it needs the service above.' });
  else if (answer.error) {
    lines.push({ ok: false, text: squeezed && answer.error.startsWith('answering slowly') ? `The server on this computer is ${answer.error}.` : `The server on this computer is not answering (${answer.error}).`, log: daemonLog,
      ...(service.running ? { act: 'restart', fix: `Restart it. Confirm: p9 doctor shows "The server answers: P9 ${c.version}."` } : { fix: 'Fix the service above first.' }) });
  }
  if (answer.error) {
    const missing = c.platform === 'linux' && missingLibrary(await c.read(path.join(c.share, 'service-install.log')));
    if (missing) lines.push({ ok: false, text: `A system library P9 needs is missing (${missing}).`, fix: `Install it: sudo apt install ${missing}, then restart P9 (systemctl --user restart ${c.unit}). Confirm: p9 doctor shows "The server answers: P9 ${c.version}."` });
  } else if (answer.version !== c.version) {
    lines.push({ ok: false, text: `The server runs P9 ${answer.version}, but P9 ${c.version} is installed here.`, act: 'restart',
      fix: `Restart it, so it runs the installed version. Confirm: p9 doctor shows "The server answers: P9 ${c.version}."` });
  } else lines.push({ ok: true, text: `The server answers: P9 ${answer.version}.` });

  // A server older than the apps connecting to it: the last update an app asked for did not finish. The record is the job
  // the server holds in memory, else last-try.json (update.mjs); before both, a job log newer than the swap's result.json.
  if (mine && c.platform !== 'win32') {
    const folder = path.join(mine.ownership ?? path.join(c.home, '.local', 'state', 'p9-foundation'), 'update');
    const result = json(await c.read(path.join(folder, 'result.json'))), live = answer.error ? null : await c.updateJob?.();
    const tried = live?.version ? { ...live, at: live.started } : json(await c.read(path.join(folder, 'last-try.json')));
    const running = answer.version ?? (result?.ok ? result.version : null), done = (id) => result?.ok && result.id === id;
    const logs = (await c.list(folder)).filter((f) => f.name.endsWith('.log')).sort((a, b) => b.mtime - a.mtime);
    if (tried?.version && !done(tried.id) && !(running && !newer(tried.version, running))) {
      const log = path.join(folder, tried.id + '.log');
      // A live job is trusted however long it runs (its turn wait lasts up to two hours, update.mjs); the hour is for a record.
      if (tried.phase !== 'failed' && (live?.version || Date.now() - tried.at < 60 * 60_000)) lines.push({ ok: true, text: `An update to P9 ${tried.version} is under way (${tried.phase}, since ${when(tried.at)}).` });
      else lines.push({ log, ...updateFailure(tried, running ?? '(version unknown)') });
    } else if (logs[0] && !tried && !done(logs[0].name.slice(0, -4)) && logs[0].mtime > (result?.at ?? 0)) {
      lines.push({ ok: true, mark: '!', text: `An app asked this server to update on ${when(logs[0].mtime)} and the update did not finish. This server runs P9 ${running ?? '(version unknown)'}, `
        + 'which does not record the version asked for or why it stopped, and it has restarted since, so that is lost.',
        fix: 'Nothing to do if P9 works. To try again, connect from the app; the next update records both.', log: path.join(folder, logs[0].name) });
    }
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

  const system = systemLines(await c.system?.().catch(() => null), { unit: c.unit, headless: c.platform === 'linux' && !!(await c.workspace?.()), user: os.userInfo().username });
  for (const line of system.filter((l) => l.journal)) line.tail = await c.journal?.(line.journal);
  lines.push(...system);
  lines.push(...memoryLines(memory, c.platform === 'linux' && !!(await c.workspace?.())));
  // The server's setup check only when it answers; the database check in full only when it does not (17 s for 2 GB).
  if (!answer.error) lines.push(...setupLines(await c.setup?.()));
  lines.push(...databaseLines(await c.database?.(Boolean(answer.error)).catch(() => null)));

  const watches = await c.watch();
  if (watches?.warning) lines.push({ ok: false, text: `The file-watch limit is low (${watches.limit}): a few chats can use it up.`, fix: watches.warning.replace(/^.*?Raise it: /, 'Raise it: ') + ' Confirm: p9 doctor no longer shows this line.' });
  return lines;
}

export const format = (lines) => lines.map((line) => `${line.mark ?? (line.ok ? '✓' : '✗')} ${line.text}`.trimStart()
  + (line.fix ? `\n    ${line.mark === '!' ? 'Note' : 'Fix'}: ${line.fix}` : '') + (line.confirm ? `\n    Confirm: ${line.confirm}` : '') + (line.log ? `\n    Log: ${line.log}` : '')
  + (line.tail ? '\n' + line.tail.split('\n').map((l) => '      ' + l).join('\n') : '')).join('\n') + '\n';

// GitHub's prefilled bug form with the doctor's text, names and keys removed (the rollback report's sanitize).
export const issue = (lines, text, platform = process.platform) => issueLink({ template: 'bug.yml', title: 'p9 doctor: ' + (lines.find((line) => !line.ok)?.text ?? 'a problem'),
  what: 'p9 doctor found a problem it could not fix (the output is below).', version: VERSION,
  install: platform === 'win32' ? 'Windows installer (x64)' : 'Other', doctor: sanitize(text) }, 'doctor', '[cut to fit a link]').link;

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
export async function runDoctor({ c, out = (text) => process.stdout.write(text), ask = null, yes = false, agents = [], launch = () => {} }) {
  const lines = await diagnose(c), text = format(lines);
  out(text);
  const left = [];
  for (const line of lines.filter((l) => !l.ok)) {
    if (!line.act || !(yes || ask)) { left.push(line); continue; }
    const go = yes || /^y/i.test((await ask(`Fix "${line.text}"? y/n `)) ?? '');
    if (!go) { left.push(line); continue; }
    if (line.act === 'rollback' && await c.appRunning()) { out('  Not done: quit P9 first, then run p9 doctor again.\n'); left.push(line); continue; }
    const result = await c.fixes[line.act](line.rollback ?? line.pid).catch((error) => ({ error: error.message }));
    out(result?.error ? `  Not fixed: ${result.error}${result.detail ? ' (' + result.detail + ')' : ''}\n` : '  Done.\n');
    if (result?.error) left.push(line);
    if (line.act === 'rollback' && !result?.error) { out('P9 is going back now; it opens when the install is done.\n'); return 0; }
  }
  if (!left.length) { out(lines.every((l) => l.ok) ? (lines.some((l) => l.mark === '!') ? 'Nothing to fix on this computer.\n' : 'Nothing wrong found.\n') : 'Run p9 doctor again to check.\n'); return lines.every((l) => l.ok) ? 0 : 1; }
  // The issue carries what the lines point to: the journal's last lines and each failed job's log tail.
  // A line that already shows the journal (its tail) carries it in the text; a second copy would push the job logs out of the link.
  const journal = left.some((l) => l.journal || l.log === c.daemonLog) && !left.some((l) => l.tail) ? await c.journal?.(20) : '';
  const tails = await Promise.all(left.filter((l) => l.log && l.log !== c.daemonLog && l.log.endsWith('.log')).map(async (l) => `\n${path.basename(l.log)}, last lines:\n` + (await c.read(l.log)).trimEnd().split(/\r?\n/).slice(-20).join('\n')));
  const report = text + (journal ? `\nService log, last lines:\n${journal}\n` : '') + tails.join('');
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
