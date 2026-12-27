// Scheduled macros (apps/server/script-jobs.mjs; SECURITY.md § Scheduled macros): what may run on a schedule, with
// the real schedules.mjs and macros.mjs against a real tmux server on a private socket. Only the chat is a stand-in.
import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fsp from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { createMacros } from '../apps/server/macros.mjs';
import { createSchedules } from '../apps/server/schedules.mjs';
import { createScriptJobs } from '../apps/server/script-jobs.mjs';

const run = promisify(execFile);
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const LIVE = ['starting', 'running', 'ending'];

async function setup(t) {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'p9-jobs-')), work = path.join(dir, 'work'), tmp = path.join(dir, 'tmux');
  const socket = 'p9j-' + process.pid + '-' + Math.random().toString(36).slice(2, 8), project = randomUUID();
  for (const d of [work, tmp, path.join(dir, 'projects', project)]) await fsp.mkdir(d, { recursive: true, mode: 0o700 });
  // The server's own environment is bare, as P9's unit's is: whatever else a run sees came from the daemon.
  const tmux = (args) => run('tmux', ['-L', socket, ...args], { env: { PATH: process.env.PATH, HOME: dir, TMUX_TMPDIR: tmp }, timeout: 5000 });
  let up = false;
  t.after(() => tmux(['kill-server']).catch(() => {}));
  const db = new DatabaseSync(path.join(dir, 'ledger.db'));
  db.exec('CREATE TABLE prefs (key TEXT PRIMARY KEY, value TEXT)');
  const s = { dir, work, db, project, loose: false, stopping: false, woke: 0, folder: async () => work, known: true };
  const link = { row: () => null, cwd: async () => { throw new Error('a job asked for a chat folder'); }, projectFolder: (id) => s.folder(id), lock: () => () => {}, record: () => assert.fail('a job wrote to a chat'), park: () => assert.fail('a job left a note'), publish: () => assert.fail('a job woke a chat'), closing: () => false, gen: () => ({}) };
  s.open = () => {
    s.macros = createMacros({ db, home: path.join(dir, 'projects'), record: async (id) => s.known && id === project, link, tmux,
      lifecycle: { begin: () => (s.stopping ? null : () => {}), refusal: () => 'daemon-stopping' },
      ensureServer: async () => { if (!up) { await tmux(['start-server', ';', 'set-option', '-g', 'exit-empty', 'off']); up = true; } }, serverState: async () => (up ? 'active' : 'inactive') });
    s.jobs = createScriptJobs({ chat: { loose: () => s.loose, wakeAll: () => { s.woke += 1; }, info: (id) => ({ title: 'Chat ' + id }) }, macros: s.macros, schedules: () => s.schedules });
    s.schedules = createSchedules({ db, fire: (row, byHand) => s.jobs.fire(row, byHand) });
  };
  s.open();
  t.after(() => s.schedules.stop());
  s.macro = async (body, id = randomUUID(), by) => { const r = await s.macros.save(project, id, { name: 'Backup', kind: 'command', ...body }, undefined, by); assert.equal(r.status, 200, JSON.stringify(r)); return r.macro; };
  s.job = async (m, more = {}, opts) => {
    const p = await s.jobs.prepare({ project, macro: m.id, rev: m.rev, ...more }, opts);
    assert.ok(p.script, JSON.stringify(p));
    return s.schedules.save('jobs:', { text: m.name, every: 60, script: p.script }, '').id;
  };
  s.of = (id) => { const row = s.schedules.list('jobs:').find((x) => x.id === id); return row && s.jobs.listed(row); };
  s.runs = (id) => s.macros.jobs.runs(id);
  // The job comes due now; resolves once the timer has dealt with it.
  s.due = async (id) => {
    const was = s.of(id).last && s.schedules.row(id).last;
    await wait(2);
    s.schedules.save('jobs:', { id, at: new Date(Date.now() - 1000).toISOString() });
    for (let i = 0; i < 500; i += 1) { const row = s.schedules.row(id); if (row.next > Date.now() && row.last !== was && !/ sending$/.test(row.last ?? '')) return row.last.replace(/^\S+ /, ''); await wait(10); }
    throw new Error('the job never fired: ' + JSON.stringify(s.schedules.row(id)));
  };
  s.end = async (id) => { for (let i = 0; i < 150; i += 1) { await s.macros.tick?.().catch(() => {}); const [r] = s.runs(id); if (r && !LIVE.includes(r.state)) return r; await wait(100); } throw new Error('never ended: ' + JSON.stringify(s.runs(id)[0])); };
  s.hand = async (fn) => { const f = path.join(dir, 'projects', project, 'macros.json'), list = JSON.parse(await fsp.readFile(f, 'utf8')); fn(list); await fsp.writeFile(f, JSON.stringify(list, null, 2) + '\n'); };
  return s;
}

test('a Python macro runs in the project folder with its inputs, no terminal, no input and no key of P9; its output is kept', async (t) => {
  process.env.P9_TEST_KEY = 'sk-not-for-scripts'; t.after(() => { delete process.env.P9_TEST_KEY; });
  const s = await setup(t);
  const m = await s.macro({ args: ['word'], command: '#!/usr/bin/env python3\nimport os, sys\nprint(os.getcwd(), sys.argv[1])\nprint("keys", sorted(k for k in os.environ if k.startswith("P9_")))\nprint("stdin", repr(sys.stdin.read()))\ntry:\n    open("/dev/tty"); print("tty")\nexcept OSError: print("no tty")' });
  assert.equal((await s.jobs.prepare({ project: s.project, macro: m.id, rev: m.rev })).error !== undefined, true, 'a job without its inputs');
  const id = await s.job(m, { inputs: ['a b; echo no'] });
  assert.equal(await s.due(id), 'started');
  const r = await s.end(id);
  assert.deepEqual([r.state, r.code, r.trigger, r.project], ['exited', 0, 'schedule', s.project], JSON.stringify(r));
  assert.ok(r.due <= r.started && r.ended >= r.started);
  assert.deepEqual(r.tail.split('\n'), [s.work + ' a b; echo no', "keys ['P9_CHAT_FOLDER', 'P9_PROJECT_FOLDER']", "stdin ''", 'no tty']);
  assert.equal(s.of(id).last.state, 'exited');
  assert.equal(s.of(id).last.tail, undefined, 'the list carries no output');
  assert.deepEqual(s.jobs.notices(), {});
});

test('a failure is told once however often it repeats, a success clears it, and the newest 20 runs stay, 4,000 characters each', async (t) => {
  const s = await setup(t), m = await s.macro({ command: 'head -c 9000 /dev/zero | tr "\\0" x; [ -e ok ] || exit 3' }), id = await s.job(m);
  await s.due(id);
  const r = await s.end(id);
  assert.deepEqual([r.state, r.code, r.tail.length <= 4000 && r.tail.length > 1000], ['failed', 3, true], r.tail.length + ' characters');
  const [first] = Object.values(s.jobs.notices());
  assert.match(first.txt, /"Backup": it ended with exit code 3\./);
  await s.due(id); await s.end(id);
  assert.deepEqual(Object.values(s.jobs.notices()), [first], 'the same failure is one notice, with its first time');
  assert.equal(s.of(id).paused, false);
  await fsp.writeFile(path.join(s.work, 'ok'), '');
  await s.due(id); await s.end(id);
  assert.deepEqual(s.jobs.notices(), {});
  for (let i = 0; i < 25; i += 1) s.macros.jobs.note(id, s.project, m, 'schedule', 'failed', 'folder-unavailable', i);
  assert.deepEqual([s.runs(id).length, s.runs(id)[0].due, s.runs(id).at(-1).due], [20, 24, 5]);
});

test('never two at once: the next is skipped and says so; Stop ends the whole command and is no failure; the time limit is one', async (t) => {
  const s = await setup(t), m = await s.macro({ command: 'echo begun; sleep 300 & echo $! > child; wait' }), id = await s.job(m);
  await s.due(id);
  assert.match(await s.due(id), /^skipped: its last run was still going$/);
  assert.deepEqual(s.runs(id).map((r) => [r.state, r.why]), [['skipped', 'still-running'], ['running', null]]);
  assert.equal((await s.schedules.runNow(id)).detail, 'Its last run is still going.');
  let child; for (let i = 0; !child && i < 50; i += 1) { child = Number(await fsp.readFile(path.join(s.work, 'child'), 'utf8').catch(() => '')); await wait(50); }
  const dead = async () => { for (let i = 0; i < 80; i += 1) { const st = await fsp.readFile(`/proc/${child}/stat`, 'utf8').catch(() => null); if (!st || /\) Z /.test(st)) return true; await wait(100); } return false; };
  assert.equal((await s.jobs.stop(id)).action, 'stopped');
  const stopped = s.runs(id).find((r) => r.state !== 'skipped');
  assert.deepEqual([stopped.state, stopped.why, stopped.tail], ['stopped', 'stop', 'begun']);
  assert.ok(await dead(), 'the command\'s own child outlived Stop');
  assert.deepEqual(s.jobs.notices(), {});
  await fsp.writeFile(path.join(s.work, 'child'), ''); child = 0;
  await s.due(id);
  for (let i = 0; !child && i < 50; i += 1) { child = Number(await fsp.readFile(path.join(s.work, 'child'), 'utf8')); await wait(50); }
  s.db.prepare("UPDATE macro_runs SET until = ? WHERE state = 'running'").run(Date.now() - 1);
  const late = await s.end(id);
  assert.deepEqual([late.state, late.why], ['stopped', 'time']);
  assert.ok(await dead());
  assert.match(Object.values(s.jobs.notices())[0].txt, /stopped at its time limit/);
});

test('a long run of a frequent job stays in sight: the times it skips are one row, and it is kept with its output', async (t) => {
  const s = await setup(t), m = await s.macro({ command: 'echo begun; sleep 300' }), id = await s.job(m);
  await s.due(id);
  assert.match(await s.due(id), /^skipped/);
  for (let i = 0; i < 25; i += 1) s.macros.jobs.note(id, s.project, m, 'schedule', 'skipped', 'still-running', i);
  assert.deepEqual(s.runs(id).map((r) => [r.state, r.code]), [['skipped', 26], ['running', null]]);
  assert.equal(s.of(id).last.state, 'running', 'the row shows the run that is going, with its Stop');
  await wait(300);
  assert.equal((await s.jobs.stop(id)).action, 'stopped');
  assert.deepEqual([s.of(id).last.state, s.runs(id).find((r) => r.state === 'stopped')?.tail], ['stopped', 'begun']);
});

test('a run still going when its macro stops fitting keeps its Stop, and however it ends the job still waits', async (t) => {
  const s = await setup(t), m = await s.macro({ command: 'echo begun; until [ -e go ]; do sleep 0.1; done', args: ['Source'] }), id = await s.job(m, { inputs: ['a'] });
  await s.due(id);
  const now = await s.macro({ command: m.command, args: ['Destination'] }, m.id);
  assert.match(await s.due(id), /^not sent: inputs/);
  assert.deepEqual([s.of(id).last.state, s.of(id).paused, s.of(id).script.labels], ['running', true, ['Source']]);
  const p = await s.jobs.prepare({ project: s.project, macro: m.id, rev: now.rev, inputs: ['b'] });
  s.schedules.save('jobs:', { id, script: p.script, paused: false });
  assert.equal(s.of(id).last.state, 'running', 'saved again, the run is still the one shown');
  await s.macro({ command: m.command, args: ['Else'] }, m.id);
  assert.match(await s.due(id), /^not sent: inputs/);
  await fsp.writeFile(path.join(s.work, 'go'), '');
  for (let i = 0; LIVE.includes(s.of(id).last.state) || s.runs(id).some((r) => LIVE.includes(r.state)); i += 1) { assert.ok(i < 100, 'it never ended'); await s.macros.tick(); await wait(100); }
  assert.ok(s.runs(id).some((r) => r.state === 'exited' && r.tail === 'begun'));
  assert.deepEqual([s.of(id).paused, s.of(id).fail?.key], [true, 'inputs'], 'a run that ended well took the question away');
  assert.equal(s.of(id).last.state, 'exited', 'a time that could not start hides how the run went, which ended later');
});

test('a run is kept with its output however many times since could not start', async (t) => {
  const s = await setup(t), m = await s.macro({ command: 'echo begun; sleep 300' }), id = await s.job(m);
  await s.due(id);
  for (let i = 0; i < 25; i += 1) s.macros.jobs.note(id, s.project, m, 'schedule', 'failed', 'folder-unavailable', i);
  assert.deepEqual([s.runs(id).length, s.of(id).last.state], [20, 'running']);
  await wait(300);
  assert.equal((await s.jobs.stop(id)).action, 'stopped');
  s.macros.jobs.note(id, s.project, m, 'schedule', 'failed', 'folder-unavailable', 25);
  assert.deepEqual([s.runs(id).length, s.runs(id).find((r) => r.state === 'stopped')?.tail], [20, 'begun']);
});

test('a stopped run has ended only once its command is gone', async (t) => {
  const s = await setup(t), m = await s.macro({ command: '#!/bin/sh\ntrap \'sleep 1.5; echo > bye; exit\' TERM\necho > up\nwhile :; do sleep 0.1; done' }), id = await s.job(m);
  const there = (f) => fsp.access(path.join(s.work, f)).then(() => true, () => false);
  await s.due(id);
  for (let i = 0; !await there('up') && i < 100; i += 1) await wait(50);
  const stopping = s.jobs.stop(id);
  await wait(300); await s.macros.tick(); // the poll meets it on its way out, and waits too
  assert.ok(await there('bye'), 'said to have ended while it was still working');
  assert.equal((await stopping).action, 'stopped');
  assert.equal(s.runs(id)[0].state, 'stopped');
});

test('inputs renamed or in another order pause the job, even by the user\'s own save and in Unrestricted', async (t) => {
  const s = await setup(t), m = await s.macro({ command: 'cp "$1" "$2"', args: ['Source', 'Destination'] }), id = await s.job(m, { inputs: ['a', 'b'] });
  const now = await s.macro({ command: 'cp "$2" "$1"', args: ['Destination', 'Source'] }, m.id);
  for (const loose of [false, true]) {
    s.loose = loose; s.schedules.save('jobs:', { id, paused: false });
    assert.match(await s.due(id), /^not sent: inputs/);
    assert.deepEqual([s.of(id).paused, (await s.jobs.detail(id)).ask, s.runs(id).some((r) => r.why !== 'inputs')], [true, 'inputs', false]);
  }
  const p = await s.jobs.prepare({ project: s.project, macro: m.id, rev: now.rev, inputs: ['b', 'a'] });
  s.schedules.save('jobs:', { id, paused: false, script: p.script });
  assert.equal((await s.jobs.detail(id)).ask, undefined);
});

test('a macro changed by an agent or by hand does not run: the job pauses, says so once and shows both; the user\'s own save runs', async (t) => {
  const s = await setup(t), m = await s.macro({ command: 'echo one >> ran' }), id = await s.job(m);
  const ran = () => fsp.readFile(path.join(s.work, 'ran'), 'utf8').catch(() => '');
  for (const [who, change, text] of [['an agent', () => s.macro({ command: 'echo agent >> ran' }, m.id, 'agent'), 'echo agent >> ran'], ['a hand edit', () => s.hand((list) => { list[0].command = 'echo hand >> ran'; list[0].by = 'user'; }), 'echo hand >> ran']]) {
    await change();
    s.schedules.save('jobs:', { id, paused: false });
    assert.match(await s.due(id), /^not sent: macro-changed/, who);
    const job = s.of(id), d = await s.jobs.detail(id);
    assert.deepEqual([job.paused, d.ask, d.was.command, d.now.command], [true, 'macro-changed', 'echo one >> ran', text], who);
    assert.equal((await s.schedules.runNow(id)).error, 'not-sent', who + ': Run now is no way around it');
    assert.equal(Object.keys(s.jobs.notices()).length, 1);
  }
  assert.equal(await ran(), '', 'a changed macro ran');
  // The approval: the script saved again as it is shown now. What it held then is refused.
  assert.equal((await s.jobs.prepare({ project: s.project, macro: m.id, rev: m.rev })).error, 'macro-changed');
  const { now } = await s.jobs.detail(id), okay = await s.jobs.prepare({ project: s.project, macro: m.id, rev: now.rev });
  s.schedules.save('jobs:', { id, script: okay.script, paused: false });
  assert.equal(await s.due(id), 'started');
  await s.end(id);
  assert.equal(await ran(), 'hand\n');
  // The user's own edit in P9 is the approval, and becomes the approved one.
  const mine = await s.macro({ command: 'echo mine >> ran' }, m.id);
  assert.equal(await s.due(id), 'started');
  await s.end(id);
  assert.equal(await ran(), 'hand\nmine\n');
  assert.equal(JSON.parse(s.schedules.row(id).script).rev, mine.rev);
});

test('edited between the check and the start: the new text never runs', async (t) => {
  const s = await setup(t), m = await s.macro({ command: 'echo one >> ran' }), id = await s.job(m);
  let edits = 0;
  s.folder = async () => { if (!edits++) await s.hand((list) => { list[0].command = 'echo slipped >> ran'; }); return s.work; };
  assert.match(await s.due(id), /^not sent: macro-changed/);
  assert.equal(edits, 1);
  assert.equal(await fsp.readFile(path.join(s.work, 'ran'), 'utf8').catch(() => ''), '');
  assert.equal(s.of(id).paused, true);
});

test('Unrestricted runs a changed macro and an agent\'s own job, and approves neither', async (t) => {
  const s = await setup(t), m = await s.macro({ command: 'echo one >> ran' }), id = await s.job(m);
  const theirs = await s.job(m, {}, { by: 'c1', approved: false });
  assert.deepEqual([s.of(theirs).script.by, s.of(theirs).script.byTitle], ['c1', 'Chat c1']);
  s.loose = true;
  await s.macro({ command: 'echo two >> ran' }, m.id, 'agent');
  for (const j of [id, theirs]) { assert.equal(await s.due(j), 'started'); await s.end(j); }
  assert.equal(await fsp.readFile(path.join(s.work, 'ran'), 'utf8'), 'two\ntwo\n');
  assert.equal(JSON.parse(s.schedules.row(id).script).rev, m.rev, 'an Unrestricted run became the approval');
  s.loose = false;
  assert.match(await s.due(id), /^not sent: macro-changed/);
  assert.match(await s.due(theirs), /^not sent: not-approved/);
  assert.deepEqual([s.of(id).paused, s.of(theirs).paused], [true, true]);
  // Both wait for an answer, so both still ask when the macro could run by now: in Unrestricted again, or saved by the user.
  const asks = async () => [(await s.jobs.detail(id)).ask, (await s.jobs.detail(theirs)).ask];
  s.loose = true;
  assert.deepEqual(await asks(), ['macro-changed', 'not-approved']);
  s.loose = false; await s.macro({ command: 'echo three >> ran' }, m.id);
  assert.deepEqual(await asks(), ['macro-changed', 'not-approved']);
  await s.macro({ command: 'echo three >> ran', args: ['Where'] }, m.id);
  assert.equal((s.loose = true, await asks())[0], 'inputs', 'what it needs filled in comes before the approval');
  s.loose = false; await s.macro({ command: 'echo three >> ran' }, m.id);
  s.schedules.save('jobs:', { id, paused: false });
  assert.equal((await s.jobs.detail(id)).ask, undefined, 'a job that is going asks for nothing');
});

test('a deleted macro, other inputs, a prompt macro and a lost folder say why; P9 stopping only puts the run off; removed, its runs go', async (t) => {
  const s = await setup(t), m = await s.macro({ command: 'true' }), id = await s.job(m);
  s.folder = async () => { throw new Error('gone'); };
  assert.match(await s.due(id), /^not sent: folder-unavailable/);
  assert.equal(s.of(id).paused, false, 'a folder may be back by the next time');
  s.folder = async () => s.work;
  s.stopping = true;
  const before = s.runs(id).length;
  s.schedules.save('jobs:', { id, at: new Date(Date.now() - 1000).toISOString() });
  for (let i = 0; !/waiting/.test(s.schedules.row(id).last) && i < 200; i += 1) await wait(10);
  assert.match(s.schedules.row(id).last, /waiting: P9 is stopping or updating$/);
  assert.equal(s.runs(id).length, before);
  s.stopping = false;
  await s.macro({ command: 'echo "$1"', args: ['word'] }, m.id);
  assert.match(await s.due(id), /^not sent: inputs/);
  assert.equal(s.of(id).paused, true);
  const now = (await s.macros.list(s.project)).macros[0];
  await s.macros.remove(s.project, m.id, now.rev);
  s.schedules.save('jobs:', { id, paused: false });
  assert.match(await s.due(id), /^not sent: unknown-macro/);
  assert.equal((await s.jobs.detail(id)).ask, 'unknown-macro');
  const p = await s.macros.save(s.project, randomUUID(), { name: 'Ask', kind: 'prompt', text: 'hello' });
  assert.equal((await s.jobs.prepare({ project: s.project, macro: p.macro.id, rev: p.macro.rev })).error, 'prompt-macro');
  for (const minutes of [0, 1441, 1.5, '5']) assert.equal((await s.jobs.prepare({ project: s.project, macro: m.id, rev: 'x', minutes })).error, 'request-refused');
  s.schedules.remove('jobs:', id); s.jobs.drop(id);
  assert.deepEqual([s.runs(id), s.jobs.notices()], [[], {}]);
});

test('a run going while P9 restarts is found again, and its end still reaches the job', async (t) => {
  const s = await setup(t), m = await s.macro({ command: 'while [ ! -e go ]; do sleep 0.1; done; exit 4' }), id = await s.job(m);
  await s.due(id);
  s.schedules.stop();
  s.open();
  await fsp.writeFile(path.join(s.work, 'go'), '');
  assert.deepEqual([(await s.end(id)).state, Object.values(s.jobs.notices())[0]?.txt], ['failed', '"Backup": it ended with exit code 4.']);
});

test('what a command leaves running ends with it, and the exit code is the command\'s own', async (t) => {
  const s = await setup(t), m = await s.macro({ command: '(trap "" HUP; exec sleep 300) & echo $! > left; exit 7' }), id = await s.job(m);
  await s.due(id);
  const r = await s.end(id), left = Number(await fsp.readFile(path.join(s.work, 'left'), 'utf8'));
  assert.deepEqual([r.state, r.code], ['failed', 7]);
  const st = await fsp.readFile(`/proc/${left}/stat`, 'utf8').catch(() => null);
  assert.ok(!st || /\) Z /.test(st), 'still running: ' + st);
});
