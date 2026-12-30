// U11 command macros with no tmux (apps/server/macro-process.mjs, the runner Windows uses): the same run, Stop and poll
// as macros.mjs gives tmux runs, against real child processes. Runs on Linux (the user's shell) and in the Windows CI
// step (PowerShell), with each command written for the shell it meets.
import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import { createMacros } from '../apps/server/macros.mjs';
import { createProcessRunner, windowsInterpreter } from '../apps/server/macro-process.mjs';
import { shebang } from '../apps/server/macros.mjs';
import { createLifecycle } from '../apps/server/lifecycle.mjs';
import { endTree } from '../apps/server/process-tree.mjs';

const W = process.platform === 'win32';
// On GitHub's Windows machines the first cmdlet of every new PowerShell (echo and Start-Sleep are cmdlets) takes 12 to
// 26 s, and twice that on a slow one. The waits there are four times as long, and only the first test runs an ordinary
// `echo`: the others' commands call .NET, so what they check does not wait for that.
const SLOW = W ? 4 : 1;
// PowerShell: starts a second process that sleeps, with no window, and writes its id to file.
const startKid = (file) => `$p = [Diagnostics.Process]::Start([Diagnostics.ProcessStartInfo]@{ FileName = 'powershell'; Arguments = '-NoProfile -Command [Threading.Thread]::Sleep(300000)'; WindowStyle = 'Hidden' }); [IO.File]::WriteAllText('${file}', $p.Id)`;
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function setup() {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'p9-proc-'));
  const project = randomUUID(), chat = randomUUID();
  await mkdir(path.join(dir, 'projects', project), { recursive: true });
  const db = new DatabaseSync(path.join(dir, 'ledger.db'));
  db.exec('CREATE TABLE IF NOT EXISTS prefs (key TEXT PRIMARY KEY, value TEXT); CREATE TABLE said (chat TEXT, type TEXT, data TEXT)');
  const link = {
    row: (id) => (id === chat ? { id: chat, project, folder: 'site', state: 'active' } : null), cwd: async () => dir, projectFolder: async () => dir,
    lock: () => () => {},
    record: (id, type, data) => db.prepare('INSERT INTO said VALUES (?, ?, ?)').run(id, type, JSON.stringify(data)),
    park: (id, text) => { db.prepare("INSERT INTO said VALUES (?, 'note', ?)").run(id, text); return () => {}; }, publish: () => {},
  };
  return { dir, project, chat, db, link };
}
// tmux: null, as on Windows: only the runner can run a command.
const make = (s, proc) => createMacros({ db: s.db, home: path.join(s.dir, 'projects'), record: async (id) => id === s.project, link: s.link, lifecycle: createLifecycle(),
  tmux: null, proc, ensureServer: async () => { throw new Error('no unit here'); }, serverState: async () => 'inactive' });
async function saved(s, macros, command) {
  const result = await macros.save(s.project, randomUUID(), { name: 'Build', kind: 'command', command });
  assert.equal(result.status, 200, JSON.stringify(result));
  return result.macro;
}
const row = (s, id) => s.db.prepare('SELECT * FROM macro_runs WHERE id = ?').get(id);
// A failure says what the run showed, so a Windows-only red can be read from the CI log alone.
const said = async (s, id) => { const r = row(s, id); return JSON.stringify({ state: r?.state, code: r?.code, out: await s.proc?.capture(r).catch((e) => String(e)) }); };
async function ended(s, macros, id) {
  for (let i = 0; i < 200 * SLOW; i++) {
    await macros.tick().catch(() => {});
    if (!['starting', 'running', 'ending'].includes(row(s, id).state)) return row(s, id);
    await wait(100);
  }
  throw new Error('the run never ended: ' + await said(s, id));
}
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const pidIn = async (file) => { for (let i = 0; i < 100 * SLOW; i++) { const pid = Number((await readFile(file, 'utf8').catch(() => '')).trim()) || 0; if (pid) return pid; await wait(100); } return 0; };
// Every run a test starts is ended when it ends, whatever failed first.
const ender = (t, proc) => t.after(async () => { for (const session of await proc.sessions()) await proc.kill(session).catch(() => {}); });

test('macro process: exit 0 ends exited, exit 3 ends failed with its output noted; the list says saved, never refused', async (t) => {
  const s = await setup(), proc = (s.proc = createProcessRunner()), macros = make(s, proc);
  ender(t, proc);
  const ok = await saved(s, macros, 'echo "all-good"'), bad = await saved(s, macros, 'echo broke-here; exit 3'); // the same in sh and PowerShell
  const a = await macros.run(s.chat, ok.id, 'click', ok.rev);
  assert.equal(a.status, 201, JSON.stringify(a));
  assert.deepEqual(macros.output(s.chat, ok.id), { status: 409, error: 'output-at-end' }, 'no terminal to open while it runs');
  const first = await ended(s, macros, a.run.id);
  assert.equal(first.state, 'exited');
  assert.equal(first.code, 0);
  assert.match(first.tail, /all-good/, 'the saved output');
  const b = await macros.run(s.chat, bad.id, 'click', bad.rev);
  const second = await ended(s, macros, b.run.id);
  assert.equal(second.state, 'failed');
  assert.equal(second.code, 3);
  // A native command's own code, which Windows PowerShell's -Command alone would turn into 1.
  const native = await saved(s, macros, W ? 'cmd /c exit 4' : 'sh -c "exit 4"');
  const c = await macros.run(s.chat, native.id, 'click', native.rev);
  assert.equal((await ended(s, macros, c.run.id)).code, 4);
  const notes = s.db.prepare("SELECT data FROM said WHERE type = 'note'").all().map((r) => r.data);
  assert.equal(notes.length, 2);
  assert.match(notes[0], /broke-here/);
  const list = macros.runs(s.chat);
  assert.equal(list.refused, undefined, 'command macros are not refused without tmux');
  assert.equal(list.saved, true);
  assert.deepEqual(await proc.sessions(), [], 'every ended run is let go');
});

test('macro process: inputs arrive as separate arguments with a ; kept as text; a macro without them gets none', async (t) => {
  const s = await setup(), proc = (s.proc = createProcessRunner()), macros = make(s, proc);
  ender(t, proc);
  const show = W ? '"n=" + $args.Count; $args | ForEach-Object { "[$_]" }' : 'echo "n=$#"; printf "[%s]\\n" "$@"';
  const save = (args) => macros.save(s.project, randomUUID(), { name: 'Args', kind: 'command', command: show, ...(args && { args }) }).then((r) => r.macro);
  const m = await save(['PR', 'Row']), typed = 'a b; echo hacked';
  const a = await macros.run(s.chat, m.id, 'click', m.rev, undefined, undefined, [typed, 'two;']);
  assert.equal(a.status, 201, JSON.stringify(a));
  const got = await ended(s, macros, a.run.id);
  assert.match(got.tail, /n=2\r?\n\[a b; echo hacked\]\r?\n\[two;\]/, await said(s, a.run.id));
  assert.doesNotMatch(got.tail, /^hacked/m);
  const plain = await save();
  const b = await macros.run(s.chat, plain.id, 'click', plain.rev);
  assert.match((await ended(s, macros, b.run.id)).tail, /n=0/);
});

test('macro process: a #!/usr/bin/env python3 script runs with python (mapped on Windows); other #! lines keep the shell there', async (t) => {
  const s = await setup(), proc = (s.proc = createProcessRunner()), macros = make(s, proc);
  ender(t, proc);
  const m = await macros.save(s.project, randomUUID(), { name: 'Py', kind: 'command', command: '#!/usr/bin/env python3\nimport sys\nprint("py-says", sys.argv[1:])', args: ['Word'] }).then((r) => r.macro);
  const a = await macros.run(s.chat, m.id, 'click', m.rev, undefined, undefined, ['a b;']);
  assert.equal(a.status, 201, JSON.stringify(a));
  const got = await ended(s, macros, a.run.id);
  assert.equal(got.state, 'exited', await said(s, a.run.id));
  assert.match(got.tail, /py-says \['a b;'\]/);
  assert.deepEqual(shebang('#! /bin/bash -e\r\necho'), ['/bin/bash', '-e']);
  assert.equal(shebang('echo #!/bin/sh'), null);
  assert.deepEqual([['/usr/bin/env', 'python3'], ['/usr/bin/env', '-S python3 -u'], ['C:\\Python\\python.exe'], ['/bin/bash'], ['/usr/bin/node'], ['/usr/bin/perl'], null].map(windowsInterpreter),
    ['python', 'python', 'python', 'bash', 'node', null, null]);
});

test('macro process: Stop ends the run and what it started, keeping its output; the daemon stop ends runs; a restart finds a run lost', async (t) => {
  const s = await setup(), proc = (s.proc = createProcessRunner()), macros = make(s, proc);
  ender(t, proc);
  const kid = path.join(s.dir, 'kid');
  t.after(async () => { const pid = await pidIn(kid); if (pid && alive(pid)) process.kill(pid, 'SIGKILL'); });
  // The run starts a second process of its own and records its id, then waits.
  const command = W ? `${startKid(kid)}; 'started-up'; [Threading.Thread]::Sleep(300000)`
    : `trap 'echo stopping-now; exit 0' TERM; sh -c 'echo $$ > "${kid}"; exec sleep 300' & echo started-up; wait`;
  const m = await saved(s, macros, command);
  const r = await macros.run(s.chat, m.id, 'click', m.rev);
  assert.equal(r.status, 201, JSON.stringify(r));
  const pid = await pidIn(kid);
  assert.ok(pid && alive(pid), 'the started process runs: ' + await said(s, r.run.id));
  await wait(300); // its echo reaches the kept output
  await macros.tick();
  assert.equal(row(s, r.run.id).state, 'running');
  const stopped = await macros.stop(s.chat, m.id);
  assert.equal(stopped.status, 200, JSON.stringify(stopped));
  assert.equal(stopped.run.state, 'stopped');
  assert.match(stopped.run.tail ?? '', /started-up/, 'a stopped run keeps its output: there was no terminal to watch');
  if (!W) assert.match(stopped.run.tail, /stopping-now/, 'what it wrote while stopping is kept too');
  for (let i = 0; i < 50 && alive(pid); i++) await wait(100);
  assert.equal(alive(pid), false, 'Stop ends the process the run started too');

  // The daemon's stop ends its runs, as Stop does.
  const one = await saved(s, macros, W ? 'Start-Sleep 300' : 'sleep 300');
  const before = await macros.run(s.chat, one.id, 'click', one.rev);
  assert.equal(await macros.shutdown(), 'stopped');
  assert.equal(row(s, before.run.id).state, 'stopped');

  assert.equal((await macros.run(s.chat, one.id, 'click', one.rev)).error, 'daemon-stopping', 'nothing starts once the daemon stops');

  // A restart: a run the old daemon started is not this one's, so it ends lost.
  const runner = createProcessRunner(), before2 = make(s, runner);
  ender(t, runner);
  const live = await before2.run(s.chat, one.id, 'click', one.rev);
  assert.equal(live.status, 201, JSON.stringify(live));
  const after = make(s, createProcessRunner());
  await after.recovered();
  assert.equal(row(s, live.run.id).state, 'lost');
});

test('macro process: a run ends when its shell ends, and so does what it left running', async (t) => {
  const s = await setup(), proc = (s.proc = createProcessRunner()), macros = make(s, proc);
  ender(t, proc);
  const kid = path.join(s.dir, 'left');
  t.after(async () => { const pid = await pidIn(kid); if (pid && alive(pid)) process.kill(pid, 'SIGKILL'); });
  const command = W ? `${startKid(kid)}; 'left-behind'`
    : `sh -c 'echo $$ > "${kid}"; exec sleep 300' > /dev/null 2>&1 & while [ ! -s "${kid}" ]; do sleep 0.05; done; echo left-behind`; // the shell ends only once the left process has said its pid
  const m = await saved(s, macros, command);
  const r = await macros.run(s.chat, m.id, 'click', m.rev);
  assert.equal(r.status, 201, JSON.stringify(r));
  const pid = await pidIn(kid);
  assert.ok(pid, 'the left process started: ' + await said(s, r.run.id));
  const end = await ended(s, macros, r.run.id);
  assert.equal(end.state, 'exited');
  assert.match(end.tail, /left-behind/);
  for (let i = 0; i < 50 && alive(pid); i++) await wait(100);
  assert.equal(alive(pid), false, 'nothing it started outlives the run, so no Stop is needed for it');
});

test('macro process: the daemon stop waits for a launch already admitted, then stops it', async (t) => {
  const s = await setup(), proc = createProcessRunner();
  ender(t, proc);
  let open;
  const gate = new Promise((resolve) => { open = resolve; });
  const macros = make(s, { ...proc, launch: async (spec) => { await gate; return proc.launch(spec); } }); // a launch paused before its process starts
  const m = await saved(s, macros, W ? 'Start-Sleep 300' : 'sleep 300');
  const running = macros.run(s.chat, m.id, 'click', m.rev);
  await wait(50);
  const stopping = macros.shutdown();
  open();
  const r = await running;
  assert.equal(r.status, 201, JSON.stringify(r));
  assert.equal(await stopping, 'stopped');
  assert.equal(row(s, r.run.id).state, 'stopped');
  assert.deepEqual(await proc.sessions(), [], 'no run is left once the daemon stop answers');
});

// The shell's end found its tree not yet confirmed stopped (cleanup-failed): the poll tries again, so the
// run still ends with its code and output instead of staying Running.
test('macro process: a cleanup that fails once at the shell\'s end is tried again by the poll, and the run ends', async (t) => {
  let tries = 0;
  const s = await setup(), proc = createProcessRunner({ end: async (tree) => (++tries === 1 ? 'cleanup-failed' : endTree(tree)) }), macros = make(s, proc);
  ender(t, proc);
  const m = await saved(s, macros, W ? "'done-once'; exit 3" : 'echo done-once; exit 3');
  const r = await macros.run(s.chat, m.id, 'click', m.rev);
  assert.equal(r.status, 201, JSON.stringify(r));
  const end = await ended(s, macros, r.run.id);
  assert.equal(end.state, 'failed'); assert.match(end.tail, /done-once/);
  assert.ok(tries >= 2, `cleanup tried ${tries} time(s)`);
});
