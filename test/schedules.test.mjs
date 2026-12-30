// #266 FIX1 (O140): schedules.run reads each due prompt again just before it is sent, so one paused, changed or removed
// while an earlier one is still being sent goes as it is now, or not at all.
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { createSchedules, nextClock } from '../apps/server/schedules.mjs';
import { openLedger } from '../apps/server/ledger.mjs';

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

// Days and a clock time, on this computer's clock (New York here: 2027 goes forward on March 14, back on November 7).
const inZone = async (zone, fn) => { const was = process.env.TZ; process.env.TZ = zone; try { return await fn(); } finally { if (was === undefined) delete process.env.TZ; else process.env.TZ = was; } };
const until = async (ok) => { for (let i = 0; !ok() && i < 200; i += 1) await new Promise((r) => setTimeout(r, 10)); await new Promise((r) => setTimeout(r, 40)); };
const ALL = [0, 1, 2, 3, 4, 5, 6];

test('clock times: weekdays only, the same day when still to come, and each clock change runs it exactly once', () => inZone('America/New_York', () => {
  const utc = (s) => Date.parse(s), next = (clock, after) => new Date(nextClock(clock, utc(after))).toISOString();
  const week = { time: '06:00', days: [1, 2, 3, 4, 5] };
  assert.equal(next(week, '2027-01-08T10:59:59Z'), '2027-01-08T11:00:00.000Z', 'Friday, a second before');
  assert.equal(next(week, '2027-01-08T11:00:00Z'), '2027-01-11T11:00:00.000Z', 'at its own time: the next is Monday');
  for (const off of ['2027-01-09T17:00:00Z', '2027-01-10T17:00:00Z']) assert.equal(next(week, off), '2027-01-11T11:00:00.000Z', 'over the weekend: Monday');
  assert.equal(next({ time: '00:00', days: [3] }, '2027-01-06T05:00:00Z'), '2027-01-13T05:00:00.000Z', 'one day a week');
  // Every run from the day before a change to the day after it.
  const runs = (time, from, to) => { const out = []; for (let at = nextClock({ time, days: ALL }, utc(from)); at < utc(to); at = nextClock({ time, days: ALL }, at)) out.push(new Date(at).toISOString()); return out; };
  assert.deepEqual(runs('02:30', '2027-03-13T05:00:00Z', '2027-03-16T04:00:00Z'), ['2027-03-13T07:30:00.000Z', '2027-03-14T07:00:00.000Z', '2027-03-15T06:30:00.000Z'], 'forward: 2:30 is skipped, so it runs at 3:00');
  assert.deepEqual(runs('01:30', '2027-11-06T04:00:00Z', '2027-11-09T05:00:00Z'), ['2027-11-06T05:30:00.000Z', '2027-11-07T05:30:00.000Z', '2027-11-08T06:30:00.000Z'], 'back: 1:30 comes twice, and it runs at the first');
  assert.equal(next({ time: '01:30', days: ALL }, '2027-11-07T06:10:00Z'), '2027-11-08T06:30:00.000Z', 'between the two 1:30s: not again that day');
}));

test('clock times: a run missed while P9 was off goes once, then on its day; one to come follows a new time zone', () => inZone('America/New_York', async () => {
  const db = new DatabaseSync(':memory:'), sent = [];
  let at = Date.parse('2027-01-04T12:00:00Z'); // Monday 07:00
  const open = () => createSchedules({ db, now: () => at, fire: async (row) => { sent.push(row.next); return { sent: 'started' }; } });
  let s = open();
  const job = s.save('o', { text: 'job', clock: { time: '06:00', days: [5, 1, 2, 3, 4] } }, 'o');
  assert.deepEqual([job.nextRun, job.clock, job.once, job.everyMinutes], ['2027-01-05T11:00:00.000Z', { time: '06:00', days: [1, 2, 3, 4, 5] }, undefined, undefined]);
  s.stop();
  at = Date.parse('2027-01-07T15:00:00Z'); // Thursday: three runs missed
  s = open();
  await until(() => sent.length);
  assert.deepEqual(sent, [Date.parse('2027-01-05T11:00:00Z')], 'missed runs go once');
  assert.equal(s.list('o')[0].nextRun, '2027-01-08T11:00:00.000Z');
  s.stop();
  process.env.TZ = 'America/Los_Angeles';
  s = open(); s.stop();
  assert.equal(s.list('o')[0].nextRun, '2027-01-08T14:00:00.000Z', 'six in the morning where the computer is now');
  assert.equal(sent.length, 1);
}));

test('clock times: what a save takes and refuses, and changing between the kinds of repeat', () => {
  const s = createSchedules({ db: new DatabaseSync(':memory:'), fire: async () => ({ sent: true }) }), clock = { time: '06:00', days: [1] };
  for (const bad of [{ time: '6:00', days: [1] }, { time: '24:00', days: [1] }, { time: '06:00', days: [] }, { time: '06:00', days: [7] }, { time: '06:00', days: [1, 1] }, { time: '06:00' }, { ...clock, zone: 'UTC' }, '06:00'])
    assert.equal(s.save('o', { text: 'x', clock: bad }, 'o').error, 'request-refused', JSON.stringify(bad));
  assert.equal(s.save('o', { text: 'x', clock, every: 5 }, 'o').error, 'request-refused');
  assert.equal(s.save('o', { text: 'x', clock, at: new Date().toISOString() }, 'o').error, 'request-refused');
  assert.ok(s.save('o', { text: 'x', clock }, 'o', true).nextRun);
  assert.deepEqual(s.list('o'), [], 'a dry save keeps nothing');
  const { id } = s.save('o', { text: 'x', clock }, 'o');
  assert.equal(s.save('o', { id, at: new Date().toISOString() }).error, 'request-refused', 'a start time beside a clock time');
  const every = s.save('o', { id, every: 60 });
  assert.deepEqual([every.everyMinutes, every.clock], [60, undefined]);
  const back = s.save('o', { id, clock });
  assert.deepEqual([back.everyMinutes, back.clock], [undefined, clock]);
  s.stop();
});

test('schedules: "again" keeps the run for a moment later, "pause" pauses a repeat, and a once script row stays with its result', async () => {
  const db = new DatabaseSync(':memory:'), fired = [];
  let answer = { error: 'daemon-stopping', again: true };
  const s = createSchedules({ db, fire: async (row) => { fired.push(row.id); return answer; } });
  const past = () => new Date(Date.now() - 1000).toISOString(), of = (id) => s.list('o').find((x) => x.id === id);
  const go = async (args) => { const n = fired.length, r = s.save('o', args, 'o'); await until(() => fired.length > n); return r.id; };
  const once = await go({ text: 'once', at: past(), script: { macro: 'm' } });
  assert.deepEqual([of(once).paused, /waiting: P9 is stopping/.test(of(once).last)], [false, true], JSON.stringify(of(once)));
  const soon = Date.parse(of(once).nextRun) - Date.now();
  assert.ok(soon > 5000 && soon <= 10_000, 'tried again in ' + soon + ' ms');
  answer = { sent: 'started' };
  await go({ id: once, at: past() });
  assert.deepEqual([of(once)?.paused, of(once)?.last.replace(/^\S+ /, '')], [true, 'started'], 'a once script row left the list');
  answer = { error: 'macro-changed', reason: 'why', pause: true };
  const every = await go({ text: 'every', at: past(), every: 60, script: { macro: 'm' } });
  assert.deepEqual([of(every).paused, of(every).last.replace(/^\S+ /, '')], [true, 'not sent: macro-changed (why)']);
  answer = { error: 'folder-unavailable' };
  await go({ id: every, at: past(), paused: false });
  assert.equal(of(every).paused, false, 'an error without pause keeps a repeat going');
  s.stop();
});

test('a chat deleted for good takes the schedules it keeps, and only those; a delete that fails halfway takes none', () => {
  const ledger = openLedger(':memory:'), { db } = ledger, s = createSchedules({ db, fire: async () => ({ sent: true }) }), at = new Date(Date.now() + 3600_000).toISOString();
  for (const id of ['gone', 'open']) db.prepare("INSERT INTO conversations (id, provider, title, state, created) VALUES (?, 'claude', ?, 'idle', 0)").run(id, id);
  const add = (owner, chat, text) => s.save(owner, { text, at }, chat);
  add('gone', 'gone', 'its agent, to itself'); add('user:gone', 'gone', 'the person, to it'); add('gone', 'open', 'its agent, to the open chat');
  add('open', 'gone', 'the open chat, to it'); add('user:open', 'open', 'the person, to the open chat'); add('jobs:', '', 'a job');
  const left = () => s.all().map((x) => x.text).sort(), before = left();
  db.exec("CREATE TRIGGER stuck BEFORE DELETE ON conversations BEGIN SELECT RAISE(ABORT, 'stuck'); END");
  assert.throws(() => ledger.remove('gone'), /stuck/);
  assert.deepEqual(left(), before, 'a delete that failed took schedules');
  db.exec('DROP TRIGGER stuck'); db.exec("CREATE TRIGGER late BEFORE DELETE ON schedules BEGIN SELECT RAISE(ABORT, 'late'); END");
  assert.throws(() => ledger.remove('gone'), /late/);
  assert.ok(db.prepare("SELECT 1 FROM conversations WHERE id = 'gone'").get(), 'the chat went without its schedules');
  db.exec('DROP TRIGGER late');
  ledger.remove('gone'); s.stop();
  assert.deepEqual(left(), ['a job', 'the open chat, to it', 'the person, to the open chat']);
  db.close();
});
