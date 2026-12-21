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

// O497: a once prompt or job that was not sent (agent not installed, project gone, a send that throws) stays listed,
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
