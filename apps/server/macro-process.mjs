// Command macros where P9 has no tmux (Windows, macOS): each run is a process tree the daemon owns (process-tree.mjs:
// a kill-on-close Job Object on Windows, its own process group elsewhere), PowerShell on Windows and the user's shell
// elsewhere. It answers macros.mjs in tmux's shape (a pane id per run, the pane list with dead and code, the end of its
// output, kill by session), so runs, Stop, the poll and the failed-run note work as with tmux.
// The shell's end is the run's end: what it left running is ended with it, and the run counts as live until that is
// confirmed. Unlike a tmux session, a run lives only as long as the daemon: after a restart its row is lost, and its
// output is kept, not shown live.
import { constants } from 'node:os';
import { childEnv } from './child-env.mjs';
import { launchTree, endTree, system32 } from './process-tree.mjs';

const KEEP = 16000; // characters of output kept per run; the note keeps its last 40 lines
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms).unref());

// UTF-8 first: PowerShell writes to a pipe in the console's code page, which the saved output would read wrong.
// Windows PowerShell's -Command ends with 1 when the last command was a native one that failed, whatever its own code,
// so the last statement's result decides here: success 0, a native command's own code, else 1. A command's own exit
// ends it before this line.
// inputs: a macro's input values, read by the command as $args. They come through the environment (P9_INPUT_1..),
// never through the command text.
export const powershellLine = (command, inputs = 0) => '[Console]::OutputEncoding = [Text.Encoding]::UTF8\n'
  + (inputs ? '$args = @(' + Array.from({ length: inputs }, (_, i) => '$env:P9_INPUT_' + (i + 1)).join(', ') + ')\n' : '') + command
  + '\n$p9ok = $?; if ($p9ok) { exit 0 } elseif ($LASTEXITCODE) { exit $LASTEXITCODE } else { exit 1 }';

// Windows cannot start a "#!" line itself: a script whose line names one of these (directly or through env) runs with
// that interpreter from PATH; any other runs as PowerShell text, as a command without the line does.
const WINDOWS_INTERPRETERS = { python3: 'python', python: 'python', bash: 'bash', node: 'node' };
export const windowsInterpreter = (bang) => {
  const name = (p) => p?.split(/[\\/]/).pop().replace(/\.exe$/i, '');
  let n = name(bang?.[0]);
  if (n === 'env') n = name(bang[1]?.split(/\s+/).find((w) => w && !w.startsWith('-')));
  return Object.hasOwn(WINDOWS_INTERPRETERS, n ?? '') ? WINDOWS_INTERPRETERS[n] : null;
};
const quote = (s) => "'" + s.replace(/'/g, "''") + "'";

export function createProcessRunner({ platform = process.platform, shell = childEnv().SHELL || '/bin/sh', start = launchTree, end = endTree } = {}) {
  const runs = new Map(); // session -> { pane, tree, out, dead, code, closed }
  let next = 0;
  const windows = platform === 'win32';
  // Resolves with the pane id once the process has started; rejects when it could not (a folder gone, no shell).
  // inputs: the run's input values, each its own argument ($1.. and "$@" in sh, $argv in fish, $args in PowerShell).
  // file: the command saved as a script (macros.mjs), and shebang its "#!" line's [interpreter, argument]: elsewhere it
  // runs as "$SHELL <file>" or "<interpreter> <file>"; on Windows a mapped interpreter runs it, through PowerShell.
  const launch = ({ session, cwd, env, command, inputs = [], file = null, shebang = null }) => new Promise((resolve, reject) => {
    // PowerShell by its full path: a bare name would be looked for in the chat's folder first. -InputFormat None: it never
    // waits on the standard input it inherits through the host (else a run stays running with no output).
    const interp = windows && file && windowsInterpreter(shebang);
    const argv = windows ? [system32('WindowsPowerShell\\v1.0\\powershell.exe', childEnv()), '-NoLogo', '-NoProfile', '-NonInteractive', '-InputFormat', 'None', '-Command',
      powershellLine(interp ? `& ${quote(interp)} ${quote(file)} @args` : command, inputs.length)]
      : file ? [...(shebang ?? [shell]), file, ...inputs] : [shell, '-c', command, ...(/(^|\/)fish$/.test(shell) ? [] : [shell]), ...inputs];
    if (windows) env = { ...env, ...Object.fromEntries(inputs.map((v, i) => ['P9_INPUT_' + (i + 1), v])) };
    let tree;
    try { tree = start(argv, cwd, { stdio: ['ignore', 'pipe', 'pipe'], env }); } catch (error) { reject(error); return; }
    const { child } = tree;
    const run = { pane: '%' + next++, tree, out: '', dead: false, code: null, closed: null };
    const keep = (chunk) => { run.out = (run.out + chunk).slice(-KEEP); };
    child.stdout.setEncoding('utf8').on('data', keep); child.stderr.setEncoding('utf8').on('data', keep);
    run.closed = new Promise((done) => child.once('close', done));
    // Closed pipes are not the end: a process outside the tree could hold them, and one inside could close them early.
    child.once('exit', (code, signal) => { run.code = code ?? 128 + (constants.signals[signal] ?? 0); settle(run); });
    child.on('error', (error) => { if (!runs.has(session)) reject(error); }); // after the start, exit follows and ends it
    child.once('spawn', () => { runs.set(session, run); resolve(run.pane); });
  });
  // The shell has ended: end what it left and mark the run dead once that is confirmed. Not confirmed (cleanup-failed):
  // the next poll tries again, one try at a time.
  async function settle(run) {
    if (run.dead || run.code === null || run.settling) return;
    run.settling = true;
    try {
      if (await end(run.tree) !== 'stopped') return;
      await Promise.race([run.closed, wait(1000)]); // the last of its output
      run.dead = true;
    } finally { run.settling = false; }
  }
  // The same answer as tmux's list-panes: a run that has ended is dead with its code until it is killed (removed).
  const panes = async () => { for (const r of runs.values()) settle(r); return answer(); };
  const answer = () => ({ sessions: new Set(runs.keys()),
    panes: new Map([...runs].map(([session, r]) => [r.pane, { session, dead: r.dead, exited: r.dead, code: r.code ?? 0 }])) });
  const capture = async (row) => { const r = runs.get(row.session); if (!r || r.pane !== row.pane) throw new Error('not-this-run'); return r.out; };
  // Resolves with the run's kept output once it and what it started are gone; rejects while that cannot be confirmed.
  async function kill(session) {
    const r = runs.get(session);
    if (!r) return null;
    if (!r.dead) {
      if (await end(r.tree) !== 'stopped') throw new Error('still-running');
      await Promise.race([r.closed, wait(1000)]);
    }
    runs.delete(session);
    return r.out;
  }
  return { launch, panes, capture, kill, sessions: async () => [...runs.keys()] };
}
