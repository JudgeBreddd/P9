// O164 FIX1 (legacy record): a sprint closed before done meant merged keeps its record as it was saved — done.passed,
// phases[].passed, reviews with no merged. The route answers it unchanged, and the render shows the old words and
// numbers: never "merged", never "undefined", and no count of it is merge evidence.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHooks } from '../apps/server/sprint-hooks.mjs';
import { tally, phaseText, byPhase, rolesWhy } from '../apps/web/src/sprint-view-rules.mjs';

// The record's shape as main saved it at Close: no merged anywhere, done counted the Reviewer's passed.
const id = '33333333-3333-4333-8333-333333333333', c1 = '44444444-4444-4444-8444-444444444444';
const record = {
  sprint: { id, title: 'Before the merge rule' },
  done: { passed: 1, ticked: 1, total: 2 },
  running_ms: 3_725_000,
  items: [
    { id: 'A1', text: 'the first thing', role: 'w1', ticked: true, review: { state: 'passed', commit: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', fixes: 0, at: 1 } },
    { id: 'A2', text: 'the second thing', role: 'w1', ticked: false, review: null }],
  phases: [{ title: 'Phase one', passed: 1, total: 2 }],
  phase_now: 0,
  workers: [{ chat: c1, key: 'w1', title: 'w1', model: 'claude', effort: 'low', state: 'stopped', waiting: false, work: { done: 1, total: 2 } }],
  scripts: { running: 0, additional: 0, waiting: 0 },
};

test('Sprint View legacy: a record saved before done meant merged answers unchanged and renders the old words', async () => {
  // The route: a closed sprint answers with its saved record as it is (sprint-hooks view), never reshaped.
  const chat = { lock: () => ({ on: false }), info: (c) => (c === id ? { title: 'S', provider: 'fake', project: 'p' } : c === c1 ? { title: 'w1', provider: 'fake', project: 'p', parent: id } : null),
    family: () => [{ id }], list: () => [{ id }], gauge: () => null, mergedNow: async () => null,
    sprintFiles: { exists: (c) => c === id, read: () => null, folderOf: () => '.', log: () => {} },
    projects: { merge: () => true, started: () => ({ at: 1, by: 'owner', plan: null, scripts: [] }), closed: () => ({ at: 2, by: 'owner', record }), prepOf: () => null, record: async () => null } };
  const hooks = createHooks({ chat, usage: () => null, stateOf: () => 'stopped', rolesOf: () => ({ error: 'none' }), allowed: async () => true });
  const got = await hooks.status(id, id); // as the sprint_status tool calls it (delegate.mjs: hooks.status(caller, args.sprint))
  assert.equal(got.closed.by, 'owner');
  assert.deepEqual(got.done, { passed: 1, ticked: 1, total: 2 }, 'the route answers the saved done shape as it is');
  assert.equal(got.done.merged, undefined);
  assert.equal(got.phases[0].passed, 1);
  assert.equal(got.items[0].review.merged, undefined);
  assert.equal(got.workers[0].work.done, 1);

  // What the Sprint page (next/sprint-page.tsx) draws from it: the old words and numbers, never "merged", never "undefined".
  const t = tally({ ...got, closed: { at: '2026-11-01T10:00:00.000Z', by: 'owner' } });
  assert.equal(t.head, '1 of 2 items passed review');
  assert.equal(t.doneWord, 'passed review');
  assert.equal(phaseText(got), '1 of 2 steps in Phase one, 0 of 1 phases');
  assert.equal(t.line, 'This record was saved before done meant merged: these counts are its reviews, not merge evidence. 1 item never passed review.');
  assert.doesNotMatch(JSON.stringify([t.head, t.line, phaseText(got)]), /undefined|\d merged/, 'no count is called a merge');
  // I1: a record saved before items carried a phase has no item.phase: the flat list, no plan view.
  assert.equal(byPhase(got), false);
  console.log('PASS Sprint View legacy: a pre-O164 closed record renders as "1 of 2 items passed review" with its saved numbers, unchanged by the route, never as merge evidence and never "undefined"');
});

// I1 plan view (web half): the answer's items[].phase (index into phases[]) groups the plan by phase. The nesting itself is
// drawn by next-live's Sprint page test ("plan by phase").
test('Sprint View plan view: a plan whose items carry a phase is drawn by phase; a plan of only the owner\'s lines is not', () => {
  const it = (id, phase, ticked) => ({ id, text: id + ': thing', role: 'w1', ticked, review: null, phase });
  const s = { ...record, done: { merged: 0, ticked: 1, total: 3 }, phase_now: 0, items: [it('Z1', null, false), it('A1', 0, true), it('A2', 0, false)],
    phases: [{ title: 'Phase one', merged: 0, total: 2, text: '- [x] A1', truncated: true }, { title: 'Phase two', merged: 0, total: 0, text: '', truncated: false }] };
  assert.equal(byPhase(s), true);
  assert.equal(phaseText(s), '0 of 2 steps in Phase one, 1 of 2 phases', 'a phase with no steps counts as done');
  assert.equal(phaseText({ ...s, phases: [{ title: '<b>', merged: 0, total: 1 }] }, (v) => v.replaceAll('<', '&lt;')), '0 of 1 steps in &lt;b>, 0 of 1 phases', 'the title goes through esc');
  // A plan of only the owner's lines has no Plan items to nest.
  const own = { ...record, done: { merged: 0, ticked: 0, total: 0 }, owner: { done: 0, total: 1, items: [{ id: 'O1', text: 'O1: look', done: false }] },
    items: [{ ...it('O1', 0, false), role: 'owner' }], phases: [{ title: 'Phase one', merged: 0, total: 0, text: '- [ ] O1: look; role owner', truncated: false }] };
  assert.equal(byPhase(own), false);
});

// Why a sprint's roles.json does not read, as Sprint Setup says it: missing, empty, no roles list, a row with no key, or
// the parse error itself.
test('rolesWhy names each way roles.json does not read', () => {
  const why = (text) => rolesWhy({ files: text === undefined ? [] : [{ name: 'roles.json', text }] });
  assert.deepEqual([why(undefined), why(' '), why('{"folder": "x"}'), why('{"roles": [{}]}')], ['it is missing', 'it is empty', 'it has no "roles" list', 'a row has no "key"']);
  assert.equal(why('{"roles": '), (() => { try { JSON.parse('{"roles": '); } catch (e) { return e.message; } })());
});
