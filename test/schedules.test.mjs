// #266 FIX1 (O140): schedules.run reads each due prompt again just before it is sent, so one paused, changed or removed
// while an earlier one is still being sent goes as it is now, or not at all.
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { createSchedules } from '../apps/server/schedules.mjs';

test('O140 FIX1 schedules: a prompt changed, paused or removed while an earlier one is being sent goes as it is now, or not at all', async () => {
  const sent = [];
  let hold, held = new Promise((resolve) => { hold = resolve; });
  const fire = async (row) => { sent.push(row.text); if (row.text === 'first') await held; return { sent: true }; };
  const s = createSchedules({ db: new DatabaseSync(':memory:'), fire });
  const past = (ms) => new Date(Date.now() - ms).toISOString();
  s.save('o', { text: 'first', at: past(4000) }, 'o');
  const second = s.save('o', { text: 'old', at: past(3000) }, 'o');
  const third = s.save('o', { text: 'gone', at: past(2000) }, 'o');
  const fourth = s.save('o', { text: 'stopped', at: past(1000) }, 'o');
  for (let i = 0; !sent.length && i < 100; i += 1) await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(sent, ['first']);
  assert.equal(s.save('o', { id: second.id, text: 'new' }).action, 'changed');
  assert.equal(s.remove('o', third.id).action, 'removed');
  assert.equal(s.save('o', { id: fourth.id, paused: true }).paused, true);
  hold();
  for (let i = 0; sent.length < 2 && i < 100; i += 1) await new Promise((r) => setTimeout(r, 10));
  await new Promise((r) => setTimeout(r, 100));
  s.stop();
  assert.deepEqual(sent, ['first', 'new'], 'a prompt read before the first was sent went as it was then');
  assert.deepEqual(s.list('o').map((x) => [x.text, x.paused]), [['stopped', true]]);
  console.log('PASS O140 FIX1 schedules: ' + JSON.stringify(sent));
});

// A failed schedule read keeps the last list and says so: next-live-2's Schedule a prompt dialog test.

// A once prompt or job that was not sent (agent not installed, project gone, a send that throws) stays listed,
// paused, with why in last, instead of leaving the list as if it went; Resume sends it again, and once sent it is gone.
test('O497 schedules: a once prompt that was not sent stays listed, paused, with its error; resumed and sent, it is gone', async () => {
  const sent = [];
  let fail = 'agent-not-installed';
  const fire = async (row) => { sent.push(row.text); if (fail === 'throw') throw new Error('boom'); return fail ? { error: fail } : { sent: true }; };
  const s = createSchedules({ db: new DatabaseSync(':memory:'), fire });
  const past = () => new Date(Date.now() - 1000).toISOString();
  const settle = async (n) => { for (let i = 0; sent.length < n && i < 100; i += 1) await new Promise((r) => setTimeout(r, 10)); await new Promise((r) => setTimeout(r, 50)); };
  const job = s.save('o', { text: 'job', at: past() }, 'o');
  await settle(1);
  let [row] = s.list('o');
  assert.deepEqual([row?.id, row?.paused, row?.once], [job.id, true, true], 'the unsent once prompt left the list, or is not paused: ' + JSON.stringify(row));
  assert.match(row.last, /^\S+ not sent: agent-not-installed$/);
  fail = 'throw';
  s.save('o', { id: job.id, paused: false });
  await settle(2);
  [row] = s.list('o');
  assert.deepEqual([row?.paused, row?.last?.replace(/^\S+ /, '')], [true, 'not sent: boom'], 'a send that threw: ' + JSON.stringify(row));
  fail = null;
  s.save('o', { id: job.id, paused: false });
  await settle(3);
  s.stop();
  assert.deepEqual(sent, ['job', 'job', 'job'], 'it went once per resume, never twice');
  assert.deepEqual(s.list('o'), [], 'a sent once prompt is still listed');
  console.log('PASS O497 schedules: kept paused with "agent-not-installed", then "boom", then sent and gone');
});

// A once row edited while its own send is under way keeps the edit: a send that went does not delete the new time or
// repeat, and one that failed does not pause a row just made recurring.
test('O497 schedules: an edit made while a once prompt is being sent is kept, sent or not', async () => {
  const sent = [];
  let hold, fail = null;
  const fire = async (row) => { sent.push(row.text); await new Promise((r) => { hold = r; }); return fail ? { error: fail } : { sent: true }; };
  const s = createSchedules({ db: new DatabaseSync(':memory:'), fire });
  const past = () => new Date(Date.now() - 1000).toISOString(), later = new Date(Date.now() + 3600_000).toISOString();
  const wait = async (n) => { for (let i = 0; sent.length < n && i < 100; i += 1) await new Promise((r) => setTimeout(r, 10)); };
  const settle = () => new Promise((r) => setTimeout(r, 50));
  const a = s.save('o', { text: 'a', at: past() }, 'o');
  await wait(1);
  assert.match(s.list('o')[0].last, / sending$/, 'not marked sending during its send');
  assert.equal(s.save('o', { id: a.id, at: later }).action, 'changed', 'an edit during the send was refused');
  hold(); await settle();
  let [row] = s.list('o');
  assert.deepEqual([row?.id, row?.nextRun, row?.last?.replace(/^\S+ /, '')], [a.id, later, 'sent'], 'a sent row edited to a new time is gone or lost it: ' + JSON.stringify(row));
  s.remove('o', a.id);
  fail = 'agent-not-installed';
  const b = s.save('o', { text: 'b', at: past() }, 'o');
  await wait(2);
  s.save('o', { id: b.id, every: 60, paused: false });
  hold(); await settle();
  s.stop();
  [row] = s.list('o');
  assert.deepEqual([row?.everyMinutes, row?.paused, row?.last?.replace(/^\S+ /, '')], [60, false, 'not sent: agent-not-installed'], 'a row made recurring during a failed send was paused: ' + JSON.stringify(row));
  console.log('PASS O497 schedules: an edit during the send kept its new time; one made recurring stayed running');
});

// A once row P9 stopped in the middle of sending may have gone: on the next start it says so instead of "sending".
test('O497 schedules: a once prompt cut off mid-send says on the next start that it is not known if it went', () => {
  const db = new DatabaseSync(':memory:');
  let s = createSchedules({ db, fire: () => ({ sent: true }) });
  const a = s.save('o', { text: 'a', at: new Date(Date.now() + 3600_000).toISOString(), paused: true }, 'o');
  s.stop();
  db.prepare("UPDATE schedules SET last = '2026-12-21T10:00:00.000Z sending' WHERE id = ?").run(a.id);
  s = createSchedules({ db, fire: () => ({ sent: true }) });
  s.stop();
  assert.equal(s.list('o')[0].last, '2026-12-21T10:00:00.000Z not known if sent: P9 stopped while sending');
  console.log('PASS O497 schedules: cut off mid-send reads "not known if sent" after a restart');
});

// Run now (the Library page) sends by the timer's own send: a repeat keeps its time and pause, a once prompt goes now instead of
// later, one not sent stays as it was, and a send under way is never doubled.
test('schedules: Run now sends once and leaves the rest of the schedule as it was', async () => {
  const sent = [];
  let fail = null, hold = null;
  const fire = async (row) => { sent.push(row.text); if (hold) await hold; return fail ? { error: fail } : { sent: true }; };
  const s = createSchedules({ db: new DatabaseSync(':memory:'), fire });
  const later = new Date(Date.now() + 3600_000).toISOString();
  const daily = s.save('o', { text: 'daily', at: later, every: 1440 }, 'o'), once = s.save('p', { text: 'once', at: later }, 'p');
  s.save('o', { id: daily.id, paused: true });
  const row = (id) => s.all().find((x) => x.id === id), was = row(daily.id);
  assert.deepEqual(s.all().map((x) => x.owner).sort(), ['o', 'p'], 'all: every owner, named');
  assert.deepEqual(await s.runNow(daily.id), { action: 'sent', id: daily.id });
  assert.deepEqual([row(daily.id).nextRun, row(daily.id).paused], [was.nextRun, true], 'Run now moved the next run or the pause');
  assert.match(row(daily.id).last, /^\S+ sent$/);
  fail = 'agent-not-installed';
  assert.deepEqual(await s.runNow(once.id), { error: 'not-sent', detail: 'agent-not-installed' });
  assert.deepEqual([row(once.id).paused, row(once.id).nextRun], [false, once.nextRun], 'a once prompt not sent is not as it was');
  fail = null;
  let go; hold = new Promise((r) => { go = r; });
  const first = s.runNow(once.id);
  assert.equal((await s.runNow(once.id)).error, 'schedule-busy', 'pressed twice, it was sent twice');
  go(); await first;
  assert.equal(row(once.id), undefined, 'a once prompt that went is still listed');
  assert.equal((await s.runNow(once.id)).error, 'schedule-not-found');
  s.stop();
  assert.deepEqual(sent, ['daily', 'once', 'once']);
});
