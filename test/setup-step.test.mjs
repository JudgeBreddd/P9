// O301 part 4: a remote's setup item is told once per item per remote until its command changes (helpers.mjs setupStep).
// Walks every order of up to four events and checks the rules of the design note on each step.
import test from 'node:test';
import assert from 'node:assert/strict';
import { setupStep, setupShown } from '../apps/web/src/helpers.mjs';

const item = (id, command) => ({ id, why: id + ' why', command });
const R = (...items) => ({ type: 'update', phase: 'done', missing: items });
const EVENTS = {
  'R(c1)': () => R(item('sandbox', 'c1')),
  'R(c2)': () => R(item('sandbox', 'c2')),
  'R-': () => R(),
  'U': () => ({ type: 'update', phase: 'done' }), // an older daemon's done: no missing array
  'U-rb': () => ({ type: 'update', phase: 'rolled-back' }),
  'E': () => ({ type: 'update', phase: 'building', missing: [] }),
  'X(current)': rec => ({ type: 'dismiss', setup: setupShown(rec) }),
  'X(stale)': () => ({ type: 'dismiss', setup: [item('sandbox', 'old')] }),
  'L': null, // a reload: the record is read back as it was; the alert is drawn from it
};
const names = Object.keys(EVENTS);

function walk(order) {
  let rec = {}, dismissed = false; // dismissed: X(current) came after the item's command last changed
  for (const name of order) {
    const before = JSON.stringify(rec), make = EVENTS[name], why = order.join(' ') + ' at ' + name;
    if (!make) { rec = JSON.parse(before); continue; }
    const { record, told } = setupStep(rec, make(rec)), had = rec.sandbox, now = record.sandbox;
    if (['X(stale)', 'U', 'U-rb', 'E'].includes(name)) assert.equal(JSON.stringify(record), before, 'changes nothing: ' + why);
    // Told exactly when the item is new or its command changed: never twice for one command, never skipped.
    const fresh = !!now && (!had || had.command !== now.command);
    assert.deepEqual(told, fresh ? ['sandbox'] : [], 'told once per command: ' + why);
    if (fresh || !now) dismissed = false;
    if (name === 'X(current)' && had?.state === 'shown') dismissed = true;
    // Never lost: after a report listing it, the item is shown, or dismissed only by the user.
    if (name.startsWith('R(')) assert.ok(now?.command === name.slice(2, 4), 'listed: ' + why);
    if (now) assert.equal(now.state, dismissed ? 'dismissed' : 'shown', 'shown unless the user dismissed it: ' + why);
    if (name === 'R-') assert.equal(now, undefined, 'fixed: absent: ' + why);
    assert.equal(setupShown(record).length, now?.state === 'shown' ? 1 : 0, 'the alert is the shown items: ' + why);
    rec = record;
  }
}

test('setupStep: every order of up to four events keeps the rules (told once until the command changes, never lost)', () => {
  let n = 0;
  const go = (order) => { if (order.length) { walk(order); n++; } if (order.length < 4) for (const e of names) go([...order, e]); };
  go([]);
  assert.equal(n, 9 + 81 + 729 + 6561);
  console.log('PASS setup-step walks', n);
});

test('setupStep: the table, cell by cell', () => {
  const s = (c, state = 'shown') => ({ sandbox: { command: c, why: 'sandbox why', state } });
  const step = (rec, ev) => setupStep(rec, ev);
  assert.deepEqual(step({}, R(item('sandbox', 'c1'))), { record: s('c1'), told: ['sandbox'] }, 'absent + R(c): shown, told');
  assert.deepEqual(step(s('c1'), R(item('sandbox', 'c1'))).told, [], 'shown + same command: not told');
  assert.deepEqual(step(s('c1', 'dismissed'), R(item('sandbox', 'c1'))), { record: s('c1', 'dismissed'), told: [] }, 'dismissed + same command: quiet');
  assert.deepEqual(step(s('c1', 'dismissed'), R(item('sandbox', 'c2'))), { record: s('c2'), told: ['sandbox'] }, 'a new command is told again');
  assert.deepEqual(step(s('c1'), R()).record, {}, 'R-: fixed, absent');
  for (const phase of ['done', 'rolled-back']) assert.deepEqual(step(s('c1'), { type: 'update', phase }).record, s('c1'), 'no array: nothing, ' + phase);
  for (const phase of ['checking', 'building', 'installing']) assert.deepEqual(step(s('c1'), { type: 'update', phase, missing: [] }).record, s('c1'), 'early: nothing, ' + phase);
  assert.deepEqual(step(s('c1'), { type: 'dismiss', setup: [item('sandbox', 'c1')] }).record, s('c1', 'dismissed'), 'X(current): dismissed');
  assert.deepEqual(step(s('c2'), { type: 'dismiss', setup: [item('sandbox', 'c1')] }).record, s('c2'), 'X(stale): nothing');
  assert.equal(step({}, { type: 'update', phase: 'done', missing: [{ why: 'no id' }, null] }).told.length, 0, 'items with no id are dropped');
  assert.deepEqual(step({}, R({ id: 'tmux', why: 'w' })).record, { tmux: { command: '', why: 'w', state: 'shown' } }, 'an item with no command');
  assert.deepEqual(setupShown({ tmux: { command: '', why: 'w', state: 'shown' } }), [{ id: 'tmux', why: 'w', command: null }]);
});

test('setupStep: two items in one report; one fixed while the other stays listed', () => {
  let { record, told } = setupStep({}, R(item('tmux', 't1'), item('sandbox', 'c1')));
  assert.deepEqual(told, ['tmux', 'sandbox'], 'both told in one notice');
  ({ record } = setupStep(record, { type: 'dismiss', setup: setupShown(record) }));
  assert.deepEqual(Object.values(record).map(v => v.state), ['dismissed', 'dismissed']);
  ({ record, told } = setupStep(record, R(item('sandbox', 'c1'))));
  assert.deepEqual([Object.keys(record), told], [['sandbox'], []], 'tmux fixed goes absent; sandbox stays dismissed, quiet');
  ({ record, told } = setupStep(record, R(item('tmux', 't1'), item('sandbox', 'c1'))));
  assert.deepEqual(told, ['tmux'], 'tmux came back: told; sandbox still quiet');
  assert.deepEqual(setupShown(record).map(m => m.id), ['tmux'], 'the alert lists only the shown item');
});
