// Command macros where P9 has no tmux (Windows): each run is the daemon's own child process, PowerShell on Windows and
// the user's shell elsewhere. It answers macros.mjs in tmux's shape (a pane id per run, the pane list with dead and
// code, the end of its output, kill by session), so runs, Stop, the poll and the failed-run note work as with tmux.
// Unlike a tmux session, a run lives only as long as the daemon: after a restart its row is lost (the poll's rule for a
// run with no pane), and its output is kept, not shown live.
import { spawn, execFile } from 'node:child_process';
import { constants } from 'node:os';
import { childEnv } from './child-env.mjs';

const KEEP = 16000; // characters of output kept per run; the note keeps its last 40 lines

export function createProcessRunner({ platform = process.platform, shell = childEnv().SHELL || '/bin/sh' } = {}) {
  const runs = new Map(); // session -> { pane, child, out, dead, code, ended }
  let next = 0;
  const windows = platform === 'win32';
  // Resolves with the pane id once the process has started; rejects when it could not (a folder gone, no shell).
  const launch = ({ session, cwd, env, command }) => new Promise((resolve, reject) => {
    // UTF-8 first: PowerShell writes to a pipe in the console's code page, which the saved output would read wrong.
    const [file, args] = windows ? ['powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', '[Console]::OutputEncoding = [Text.Encoding]::UTF8\n' + command]] : [shell, ['-c', command]];
    // detached off Windows: the run is its own process group, so Stop ends what it started too.
    const child = spawn(file, args, { cwd, env: { ...childEnv(), ...env }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, detached: !windows });
    const run = { pane: '%' + next++, child, out: '', dead: false, code: null, ended: null };
    run.ended = new Promise((done) => child.on('close', (code, signal) => { run.dead = true; run.code = code ?? 128 + (constants.signals[signal] ?? 0); done(); }));
    const keep = (chunk) => { run.out = (run.out + chunk).slice(-KEEP); };
    child.stdout.setEncoding('utf8').on('data', keep); child.stderr.setEncoding('utf8').on('data', keep);
    child.on('error', (error) => { if (!runs.has(session)) reject(error); }); // after the start: close follows, and ends it
    child.once('spawn', () => { runs.set(session, run); resolve(run.pane); });
  });
  // The same answer as tmux's list-panes: a run that has ended is dead with its code until it is killed (removed).
  const panes = async () => ({ sessions: new Set(runs.keys()),
    panes: new Map([...runs].map(([session, r]) => [r.pane, { session, dead: r.dead, exited: r.dead, code: r.code ?? 0 }])) });
  const capture = async (row) => { const r = runs.get(row.session); if (!r || r.pane !== row.pane) throw new Error('not-this-run'); return r.out; };
  // Resolves once the run and what it started are gone; rejects if it is still alive 5 s on.
  async function kill(session) {
    const r = runs.get(session);
    if (!r) return;
    if (!r.dead) {
      if (windows) await new Promise((done) => execFile('taskkill', ['/pid', String(r.child.pid), '/T', '/F'], { windowsHide: true }, () => done()));
      else try { process.kill(-r.child.pid, 'SIGTERM'); } catch {}
      const timeout = new Promise((done) => setTimeout(done, 5000).unref());
      await Promise.race([r.ended, timeout]);
      if (!r.dead) { if (!windows) try { process.kill(-r.child.pid, 'SIGKILL'); } catch {} throw new Error('still-running'); }
    }
    runs.delete(session);
  }
  return { launch, panes, capture, kill, sessions: async () => [...runs.keys()] };
}
