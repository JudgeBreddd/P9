// p9 doctor (#807): what is wrong with P9 on this computer, one line per check in plain words, and the fix for each ✗.
// It reads the service (systemd unit or scheduled task), the logs and the update record directly, so it works with no
// server running. The fixes it can make (restart, repair, go back to the last version that started) it asks about one
// by one; the rest name the log to read and the issue to file. The app's bug reports carry the same text.
import { execFile, spawn } from 'node:child_process';
import { access, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { createInterface } from 'node:readline/promises';
import os from 'node:os';
import path from 'node:path';
import { health, windowsTask, restartLinuxService, repairLinuxService, restartWindowsTask, repairWindowsTask, watchLimit, missingLibrary, unitFor } from './teh.mjs';
import { shareRoot, readState, writeState, rolledBack, launcherCommand, sanitize } from '../apps/desktop/rollback.mjs';
import { issueLink } from '../apps/server/anymouse.mjs';

export const VERSION = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8')).version;
const read = (file) => readFile(file, 'utf8').catch(() => '');
const firstLine = (text) => text.split(/\r?\n/).find(Boolean) ?? '';

// The app's profile folders: the installed app's, then a source run's (Electron's own name).
export function profiles(platform = process.platform, env = process.env, home = os.homedir()) {
  const base = platform === 'win32' ? env.APPDATA || path.join(home, 'AppData', 'Roaming') : env.XDG_CONFIG_HOME || path.join(home, '.config');
  return [path.join(base, 'P9 Event Horizon'), path.join(base, 'Electron')];
}

// The real computer: everything diagnose() and the fixes read or run. A test passes its own.
export function computer({ state, platform = process.platform, env = process.env } = {}) {
  const share = shareRoot(platform, env);
  const resources = path.join(env.LOCALAPPDATA || '', 'Programs', 'P9 Event Horizon', 'resources');
  return {
    platform, state, share, profiles: profiles(platform, env), version: VERSION, read,
    exists: (file) => access(file).then(() => true, () => false),
    health: () => health(state),
    service: async () => {
      if (platform === 'win32') {
        const task = await windowsTask();
        return { name: 'the scheduled task P9 Foundation', installed: !!task, running: task?.state === 'Running', detail: task ? String(task.state).toLowerCase() : 'missing' };
      }
      const out = await new Promise((resolve) => execFile('systemctl', ['--user', 'show', unitFor(state), '-p', 'LoadState,ActiveState,SubState,Result'],
        { timeout: 10000 }, (error, stdout) => resolve(error ? '' : stdout)));
      const unit = Object.fromEntries(out.split('\n').filter((line) => line.includes('=')).map((line) => line.split('=')));
      return { name: 'the user service ' + unitFor(state), installed: unit.LoadState === 'loaded', running: unit.ActiveState === 'active',
        detail: [unit.ActiveState, unit.SubState, unit.Result].filter(Boolean).join(', ') || 'unknown' };
    },
    watch: () => watchLimit(platform),
    // The daemon's own log: daemon.log beside the state folder on Windows (install-windows.ps1), the journal on Linux.
    daemonLog: platform === 'win32' ? path.join(path.dirname(state), 'daemon.log') : `journalctl --user -u ${unitFor(state)}`,
    // An app still running would hold its files while an older installer replaces them.
    appRunning: () => platform !== 'win32' ? Promise.resolve(false) : new Promise((resolve) => execFile('tasklist', ['/FI', 'IMAGENAME eq P9 Event Horizon.exe', '/NH'],
      { windowsHide: true, timeout: 10000 }, (error, stdout) => resolve(!error && stdout.includes('P9 Event Horizon.exe')))),
    fixes: {
      restart: () => (platform === 'win32' ? restartWindowsTask(state) : restartLinuxService(state)),
      repair: () => (platform === 'win32' ? repairWindowsTask(resources).then((ok) => (ok ? {} : { error: 'repair-failed' })) : repairLinuxService(state)),
      // The launcher the app uses for its own rollback (apps/desktop/rollback.mjs), started the same way; it waits for this
      // process to exit, runs the kept installer of `to` and starts the app. Windows only: on Linux the launcher needs
      // the AppImage's path, which only the running app knows.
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

// One line per check: { ok, text, fix?, act?, log? }. act names a fix the doctor can make (restart, repair, rollback).
export async function diagnose(c) {
  const lines = [];
  const service = await c.service();
  if (!service.installed) {
    lines.push({ ok: false, text: `P9's background service is not installed (${service.name}).`, ...(c.platform === 'win32'
      ? { act: 'repair', fix: 'Repair it: P9 registers its scheduled task again and starts it.' }
      : { fix: 'Install it from the P9 folder: node scripts/install-service.mjs <workspace folder>, or run P9\'s installer again.' }) });
  } else if (!service.running) {
    lines.push({ ok: false, text: `P9's background service is installed but not running (${service.detail}).`, act: 'repair',
      fix: 'Repair it: P9 starts the service again from its own settings.', log: c.daemonLog });
  } else lines.push({ ok: true, text: `P9's background service is running (${service.name}).` });

  const WORDS = { ENOENT: 'nothing is running at its address', ECONNREFUSED: 'nothing is running at its address', timeout: 'no answer in 2 s',
    unhealthy: 'it answered with an error', dropped: 'the answer broke off' };
  const answer = await c.health().catch((error) => ({ error: WORDS[error.code] ?? WORDS[error.message] ?? error.code ?? error.message }));
  if (answer.error) {
    lines.push({ ok: false, text: `The server on this computer is not answering (${answer.error}).`, log: c.daemonLog,
      ...(service.running ? { act: 'restart', fix: 'Restart it.' } : { fix: 'Fix the service above first.' }) });
    const missing = c.platform === 'linux' && missingLibrary(await c.read(path.join(c.share, 'service-install.log')));
    if (missing) lines.push({ ok: false, text: `A system library P9 needs is missing (${missing}).`, fix: `Install it: sudo apt install ${missing}` });
  } else if (answer.version !== c.version) {
    lines.push({ ok: false, text: `The server runs P9 ${answer.version}, but P9 ${c.version} is installed here.`, act: 'restart',
      fix: 'Restart it, so it runs the installed version.' });
  } else lines.push({ ok: true, text: `The server answers: P9 ${answer.version}.` });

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
        ...(canGoBack ? { act: 'rollback', rollback: { from, to, profile }, fix: `Go back to P9 ${to} now (P9 does it on its own after the second failed start). Quit P9 first.` }
          : { fix: to ? `P9 goes back to ${to} on its own after the second failed start.` : 'No earlier version started healthy here, so there is nothing to go back to: reinstall P9.' }) });
    } else if (start.healthy[0]) lines.push({ ok: true, text: `The last update started healthy (P9 ${start.healthy[0]}).` });
    const back = await c.read(path.join(c.share, 'rollback.json'));
    try { const record = JSON.parse(back); lines.push({ ok: true, text: `P9 last went back from ${record.from} to ${record.to} (${record.at}); ${record.from} is skipped.`, log: path.join(c.share, 'rollback.log') }); } catch {}
    try {
      const host = JSON.parse(await c.read(path.join(profile, 'p9-server.json')))?.host;
      if (typeof host === 'string' && host) lines.push({ ok: true, text: `The app uses Server mode on ${host}: these checks cover this computer only. Run p9 doctor on ${host} too.` });
    } catch {}
    break; // the first profile with an update record is the app's
  }

  const watches = await c.watch();
  if (watches?.warning) lines.push({ ok: false, text: `The file-watch limit is low (${watches.limit}): a few chats can use it up.`, fix: watches.warning.replace(/^.*?Raise it: /, 'Raise it: ') });
  return lines;
}

export const format = (lines) => lines.map((line) => `${line.ok ? '✓' : '✗'} ${line.text}`
  + (line.fix ? `\n    Fix: ${line.fix}` : '') + (line.log ? `\n    Log: ${line.log}` : '')).join('\n') + '\n';

// GitHub's prefilled bug form with the doctor's text, names and keys removed (the rollback report's sanitize).
export const issue = (lines, text, platform = process.platform) => issueLink({ template: 'bug.yml', title: 'p9 doctor: ' + (lines.find((line) => !line.ok)?.text ?? 'a problem'),
  what: 'p9 doctor found a problem it could not fix (the output is below).', version: VERSION,
  install: platform === 'win32' ? 'Windows installer (x64)' : 'Other', doctor: sanitize(text) }, 'doctor', '[cut to fit a link]').link;

// The agents on PATH that can take the doctor's text as their first prompt (P9 covers every agent it runs).
export async function agentsOnPath(env = process.env, platform = process.platform, exists = (file) => access(file).then(() => true, () => false)) {
  const found = [];
  for (const name of ['claude', 'codex']) {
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
    const result = await c.fixes[line.act](line.rollback).catch((error) => ({ error: error.message }));
    out(result?.error ? `  Not fixed: ${result.error}${result.detail ? ' (' + result.detail + ')' : ''}\n` : '  Done.\n');
    if (result?.error) left.push(line);
    if (line.act === 'rollback' && !result?.error) { out('P9 is going back now; it opens when the install is done.\n'); return 0; }
  }
  if (!left.length) { out(lines.every((l) => l.ok) ? 'Nothing wrong found.\n' : 'Run p9 doctor again to check.\n'); return lines.every((l) => l.ok) ? 0 : 1; }
  out(`\nNot fixed here. Read the log named above, or file an issue (names, addresses and keys are removed; read it before you send):\n${issue(left, text, c.platform)}\n`);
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
  return new Promise((resolve) => spawn(agent, [platform === 'win32' ? `"${prompt}"` : prompt], { stdio: 'inherit', shell: platform === 'win32' })
    .on('exit', resolve).on('error', (error) => { process.stderr.write(`p9: ${agent} did not start: ${error.message}\n`); resolve(); }));
}

// p9 doctor [--yes] from scripts/p9.mjs. Prompts only at a terminal.
export async function main({ state, yes = false }) {
  const tty = process.stdin.isTTY && process.stdout.isTTY;
  const rl = tty ? createInterface({ input: process.stdin, output: process.stdout }) : null;
  try {
    return await runDoctor({ c: computer({ state }), yes, ask: rl && ((question) => rl.question(question)), agents: tty ? await agentsOnPath() : [],
      launch: (agent, text) => { rl.close(); return startAgent(agent, text); } });
  } finally { rl?.close(); }
}
