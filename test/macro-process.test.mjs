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
import { createProcessRunner } from '../apps/server/macro-process.mjs';

const W = process.platform === 'win32';
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const lifecycle = { begin: () => () => {}, refusal: () => 'stopping' };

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
const make = (s, proc) => createMacros({ db: s.db, home: path.join(s.dir, 'projects'), record: async (id) => id === s.project, link: s.link, lifecycle,
  tmux: null, proc, ensureServer: async () => { throw new Error('no unit here'); }, serverState: async () => 'inactive' });
async function saved(s, macros, command) {
  const result = await macros.save(s.project, randomUUID(), { name: 'Build', kind: 'command', command });
  assert.equal(result.status, 200, JSON.stringify(result));
  return result.macro;
}
const row = (s, id) => s.db.prepare('SELECT * FROM macro_runs WHERE id = ?').get(id);
async function ended(s, macros, id) {
  for (let i = 0; i < 200; i++) {
    await macros.tick().catch(() => {});
    if (!['starting', 'running', 'ending'].includes(row(s, id).state)) return row(s, id);
    await wait(100);
  }
  throw new Error('the run never ended');
}
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };

test('macro process: exit 0 ends exited, exit 3 ends failed with its output noted; the list says saved, never refused', async (t) => {
  const s = await setup(), proc = createProcessRunner(), macros = make(s, proc);
  const ok = await saved(s, macros, 'echo all-good'), bad = await saved(s, macros, 'echo broke-here; exit 3'); // the same in sh and PowerShell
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
  const notes = s.db.prepare("SELECT data FROM said WHERE type = 'note'").all().map((r) => r.data);
  assert.equal(notes.length, 1);
  assert.match(notes[0], /broke-here/);
  const list = macros.runs(s.chat);
  assert.equal(list.refused, undefined, 'command macros are not refused without tmux');
  assert.equal(list.saved, true);
  assert.deepEqual(await proc.sessions(), [], 'every ended run is let go');
});

test('macro process: Stop ends the run and what it started, keeping its output; the daemon stop ends runs; a restart finds a run lost', async (t) => {
  const s = await setup(), proc = createProcessRunner(), macros = make(s, proc);
  const kid = path.join(s.dir, 'kid');
  // The run starts a second process of its own and records its id, then waits.
  const command = W ? `$p = Start-Process -PassThru -WindowStyle Hidden powershell -ArgumentList '-NoProfile','-Command','Start-Sleep 300'; Set-Content -Path '${kid}' -Value $p.Id; echo started-up; Start-Sleep 300`
    : `sh -c 'echo $$ > "${kid}"; exec sleep 300' & echo started-up; wait`;
  const m = await saved(s, macros, command);
  const r = await macros.run(s.chat, m.id, 'click', m.rev);
  assert.equal(r.status, 201, JSON.stringify(r));
  let pid = 0;
  for (let i = 0; i < 100 && !pid; i++) { pid = Number((await readFile(kid, 'utf8').catch(() => '')).trim()) || 0; if (!pid) await wait(100); }
  assert.ok(pid && alive(pid), 'the started process runs');
  await wait(300); // its echo reaches the kept output
  await macros.tick();
  assert.equal(row(s, r.run.id).state, 'running');
  const stopped = await macros.stop(s.chat, m.id);
  assert.equal(stopped.status, 200, JSON.stringify(stopped));
  assert.equal(stopped.run.state, 'stopped');
  assert.match(stopped.run.tail ?? '', /started-up/, 'a stopped run keeps its output: there was no terminal to watch');
  for (let i = 0; i < 50 && alive(pid); i++) await wait(100);
  assert.equal(alive(pid), false, 'Stop ends the process the run started too');

  // The daemon's stop ends its runs, as Stop does.
  const one = await saved(s, macros, W ? 'Start-Sleep 300' : 'sleep 300');
  const before = await macros.run(s.chat, one.id, 'click', one.rev);
  assert.equal(await macros.shutdown(), 'stopped');
  assert.equal(row(s, before.run.id).state, 'stopped');

  // A restart: a run the old daemon started is not this one's, so it ends lost.
  const again = await saved(s, macros, W ? 'Start-Sleep 300' : 'sleep 300');
  const live = await macros.run(s.chat, again.id, 'click', again.rev);
  t.after(() => proc.kill('p9m-' + live.run.id).catch(() => {}));
  const after = make(s, createProcessRunner());
  await after.recovered();
  assert.equal(row(s, live.run.id).state, 'lost');
});
