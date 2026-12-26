// The live-chat transport moved out of controller.mjs (migration phase 3 part 2, PR 1): its idempotency rules, alone.
import test from 'node:test';
import assert from 'node:assert/strict';
import { liveCall } from '../apps/web/src/live-call.mjs';

test('live-call: a write retries under its one operation ID until the daemon answers, and is sent once per try', async () => {
  const seen = [];
  const answers = [{ status: 409, body: { error: 'outcome-unknown' } }, { status: 200, body: { ok: true } }];
  const chat = async (action, body) => { seen.push([action, body.op]); return answers.shift(); };
  const { r, body } = await liveCall(chat, 'prompt', { id: 'c1', text: 'hi' });
  assert.equal(r.status, 200, 'the second try gets the daemon answer');
  assert.equal(seen.length, 2, 'one retry, not more');
  assert.ok(body.op && seen.every(([, op]) => op === body.op), 'both tries carry the same operation ID');
});

test('live-call: reads carry no operation ID and are not retried', async () => {
  const seen = [];
  const chat = async (action, body) => { seen.push(body); return { status: 503, body: {} }; };
  const { r } = await liveCall(chat, 'list', {});
  assert.equal(r.status, 503);
  assert.deepEqual(seen, [{}], 'list is asked once, with no op');
});

test('live-call: a write the daemon never answers is settled by its deadline as outcome-unknown, with its one ID', async () => {
  let calls = 0;
  const chat = () => { calls += 1; return new Promise(() => {}); }; // the reply never comes
  const start = performance.now();
  const { r, body } = await liveCall(chat, 'prompt', { id: 'c1', text: 'hi' }, 1500);
  assert.ok(performance.now() - start >= 1400, 'the deadline, not the bridge, settled it');
  assert.equal(r.status, 409);
  assert.equal(r.body.error, 'outcome-unknown');
  assert.equal(r.body.operation, body.op, 'reported under the original operation ID');
  assert.equal(calls, 1, 'nothing was sent again');
});

test('live-call: Run now waits as long as a prompt does, since it starts an agent', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  let answer; const call = liveCall(() => new Promise((res) => { answer = res; }), 'runSchedule', { id: 's1' });
  t.mock.timers.tick(70000); // past every other action's 60 s
  answer({ status: 200, body: { action: 'sent' } });
  assert.equal((await call).r.status, 200, 'a slow start was called unsure while its answer was still on the way');
});

test('live-call: a link that dropped after the send went out stays unsure, and a plain drop after it does not send it back', async () => {
  const seen = [];
  const answers = [{ status: 503, body: { unsure: true } }, { status: 503, body: {} }, { status: 202, body: { ok: true } }];
  const chat = async (action, body) => { seen.push(body.op); return answers.shift(); };
  const { r, body } = await liveCall(chat, 'prompt', { id: 'c1', text: 'hi' }, 10000);
  assert.equal(r.status, 202, 'it kept asking until the daemon answered');
  assert.deepEqual(seen, [body.op, body.op, body.op], 'three tries, all under the one operation ID');
});
