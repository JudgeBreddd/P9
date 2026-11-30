// U11 Macros (SECURITY.md § Macros): every order of up to 4 events through macroStep, with the world it acts on (the
// run's tmux session) simulated beside it, checked against the table's invariants after each step.
import test from 'node:test';
import assert from 'node:assert/strict';
import { macroStep } from '../apps/server/macros.mjs';

const LIVE = ['starting', 'running', 'stopping'];
// Each event as the engine meets it. tx2: tmux has started the session (only while a start is in flight).
const EVENTS = {
  click: (w) => ({ type: 'run', trigger: 'click' }),
  secondClick: (w) => ({ type: 'run', trigger: 'phone' }),
  key: (w) => ({ type: 'run', trigger: 'key' }),
  tx2: (w) => (w.spawning ? (w.spawning = false, w.session = 'alive', { type: 'tx2' }) : null),
  deadOk: (w) => (w.session === 'alive' ? (w.session = 'dead', { type: 'dead', code: 0 }) : null),
  deadFail: (w) => (w.session === 'alive' ? (w.session = 'dead', { type: 'dead', code: 3 }) : null),
  missing: (w) => (w.session = 'none', { type: 'missing' }), // killed outside P9, or not made yet
  stop: () => ({ type: 'stop' }),
  stopAll: () => ({ type: 'stop' }),
  message: () => ({ type: 'message' }),
  // A daemon restart: a start in flight is lost with it; boot then sees the session as it is.
  restart: (w) => (w.spawning = false, { type: w.session === 'dead' ? 'dead' : w.session === 'alive' ? 'alive' : 'gone', code: 3 }),
};

function walk(order) {
  const w = { record: null, session: 'none', spawning: false, notes: 0, failed: 0, stoppedEarly: false };
  for (const name of order) {
    const before = w.record, event = EVENTS[name](w);
    if (!event) continue;
    const out = macroStep(before, event), state = out.record?.state, was = before?.state, at = `${order.join(' > ')} at ${name}`;
    if (out.refused) {
      assert.ok(LIVE.includes(was), 'only a live run refuses: ' + at);
      assert.equal(out.refused.quiet, event.trigger === 'key', 'a key refusal is quiet, no other: ' + at);
      assert.deepEqual(out, { record: before, effects: [], refused: out.refused }, at);
      continue;
    }
    if (out.effects.includes('insert')) { assert.ok(!LIVE.includes(was), 'no second run while one is live: ' + at); w.stoppedEarly = false; }
    if (event.type === 'missing' && was === 'starting') assert.deepEqual(out.effects, [], 'R1: a poll never ends a starting run: ' + at);
    if (event.type === 'stop' && was === 'starting') w.stoppedEarly = true;
    if (w.stoppedEarly) assert.notEqual(state, 'running', 'a run stopped while starting never runs: ' + at);
    for (const effect of out.effects) {
      if (effect === 'spawn') w.spawning = true;
      if (effect === 'kill') w.session = 'none';
      if (effect === 'note') w.notes += 1;
    }
    if (state === 'failed' && was !== 'failed') w.failed += 1;
    assert.equal(out.effects.includes('note'), state === 'failed' && was !== 'failed', 'a note only on the step to failed: ' + at);
    assert.equal(w.notes, w.failed, 'one note per failed run: ' + at);
    if (was && state !== was && state !== 'starting') assert.ok(out.effects.includes('emit'), 'every change is told (a start, by its reply): ' + at);
    if (out.record && !LIVE.includes(state) && !w.spawning) assert.equal(w.session, 'none', 'no session left behind: ' + at);
    w.record = out.record;
  }
  return w.record?.state ?? 'none';
}

test('macroStep: every order of up to 4 events keeps the run table\'s invariants', () => {
  const names = Object.keys(EVENTS), ends = new Set();
  let count = 0;
  const go = (order) => {
    if (order.length) { ends.add(walk(order)); count += 1; }
    if (order.length < 4) for (const name of names) go([...order, name]);
  };
  go([]);
  assert.equal(count, 11 + 11 ** 2 + 11 ** 3 + 11 ** 4);
  assert.deepEqual([...ends].sort(), ['failed', 'lost', 'none', 'ok', 'running', 'starting', 'stopped', 'stopping']);
});

test('macroStep: the table rows the engine relies on', () => {
  const at = (state) => ({ state, code: null });
  assert.deepEqual(macroStep(null, { type: 'run', trigger: 'click' }).effects, ['insert', 'spawn']);
  assert.deepEqual(macroStep(at('starting'), { type: 'missing' }).effects, [], 'R1');
  assert.equal(macroStep(at('starting'), { type: 'gone' }).record.state, 'lost', 'boot: a start that never made its session');
  assert.deepEqual(macroStep(at('stopping'), { type: 'tx2' }), { record: at('stopped'), effects: ['end', 'emit', 'kill'] });
  assert.deepEqual(macroStep(at('running'), { type: 'dead', code: 127 }), { record: { state: 'failed', code: 127 }, effects: ['end', 'note', 'emit', 'kill'] });
  assert.deepEqual(macroStep(at('running'), { type: 'dead', code: 0 }).effects, ['end', 'emit', 'kill']);
  assert.deepEqual(macroStep(at('running'), { type: 'run', trigger: 'key' }).refused, { status: 409, error: 'running', quiet: true });
  assert.deepEqual(macroStep(at('failed'), { type: 'dead', code: 3 }).effects, [], 'an ended run is never ended again');
});
