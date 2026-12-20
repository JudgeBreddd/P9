// O162 (PRs an hour): the status answer's prs_per_hour is the items merged (P9's own merge record) per hour since
// Start, and the Sprint View draws that number. A record closed before the field existed draws no such row.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHooks } from '../apps/server/sprint-hooks.mjs';
import { budgetOf } from '../apps/server/sprint-files.mjs';
import { facts, usedText } from '../apps/web/src/sprint-view-rules.mjs';

// The Sprint page (next/sprint-page.tsx) draws facts(s) as its numbers beside the ring: [key, label, value].
const fact = (s, key) => facts(s).find((f) => f[0] === key);

const id = '55555555-5555-4555-8555-555555555555', w = '66666666-6666-4666-8666-666666666666';
const plan = '# Plan\n\n- [x] A1: one; role w1\n- [x] A2: two; role w1\n- [x] A3: three; role w1\n- [ ] A4: four; role w1\n';
const merged = (item) => ({ state: 'passed', commit: 'a'.repeat(40), fixes: 0, merged: true, at: 1 });

function hooksAt(startedAt, closed = null) {
  const chat = { lock: () => ({ on: false }), allowScripts: () => true, mergedNow: async () => undefined, gauge: () => null, startFolder: async () => '.',
    info: (c) => (c === id ? { title: 'S', provider: 'fake', project: 'p' } : c === w ? { title: 'w1', provider: 'fake', project: 'p', parent: id } : null),
    family: () => [{ id, project: 'p', title: 'S' }, { id: w, parent: id, key: 'w1' }], list: () => [],
    sprint: (c) => (c === w ? { reviews: { A1: merged(), A2: merged(), A3: merged(), A4: { state: 'passed', commit: 'b'.repeat(40), fixes: 0, at: 1 } } } : {}),
    sprintFiles: { exists: (c) => c === id, read: (_s, f) => (f === 'sprint.md' ? plan : null), folderOf: () => '.', log: () => {} },
    projects: { merge: () => true, started: () => ({ at: startedAt, by: 'owner', plan: null, scripts: [] }), closed: () => closed, prepOf: () => null, record: async () => ({ name: 'P' }) } };
  return createHooks({ chat, usage: () => null, stateOf: () => 'running', rolesOf: () => ({ error: 'none' }), allowed: async () => true });
}

test('Sprint View PRs an hour: merged items over hours since Start, from the status answer to the page; none on an older record', async () => {
  const got = await hooksAt(Date.now() - 2 * 3_600_000).status(id, id);
  assert.equal(got.done.merged, 3, JSON.stringify(got.done));
  assert.equal(got.prs_per_hour, Math.round((got.done.merged * 10) / (got.running_ms / 3_600_000)) / 10);
  assert.equal(got.prs_per_hour, 1.5);
  assert.deepEqual(fact(got, 'rate'), ['rate', 'PRs an hour', '1.5']);
  // Ten minutes in with 3 merged: the count so far (that hour's), not 18 an hour.
  assert.equal((await hooksAt(Date.now() - 600_000).status(id, id)).prs_per_hour, 3);
  // A record closed before O162 has no prs_per_hour: no row, never "undefined".
  const { prs_per_hour: _gone, ...old } = got;
  const rows = facts({ ...old, closed: { at: '2026-11-01T10:00:00.000Z', by: 'owner' } });
  assert.ok(!rows.some((f) => f[0] === 'rate') && !rows.flat().some((v) => /undefined/.test(v)), JSON.stringify(rows));
  console.log('PASS O162 PRs an hour: 3 merged in 2 h answers 1.5 and the page draws 1.5; 3 in 10 min answers 3; an older record draws no row');
});

// O162 (usage): the status answer's spent is the sum of every chat's spent (list_chats' fold), and the page draws it.
function hooksWith(spent, text = plan) {
  const chat = { lock: () => ({ on: false }), allowScripts: () => true, mergedNow: async () => undefined, gauge: (c) => ({ model: null, context: null, spent: spent[c] ?? null }), startFolder: async () => '.',
    info: (c) => (c === id ? { title: 'S', provider: 'fake', project: 'p' } : c === w ? { title: 'w1', provider: 'fake', project: 'p', parent: id } : null),
    family: () => [{ id, project: 'p', title: 'S' }, { id: w, parent: id, key: 'w1' }], list: () => [], sprint: () => ({}),
    sprintFiles: { exists: (c) => c === id, read: (_s, f) => (f === 'sprint.md' ? text : null), folderOf: () => '.', log: () => {} },
    projects: { merge: () => true, started: () => ({ at: Date.now() - 60_000, by: 'owner', plan: null, scripts: [] }), closed: () => null, prepOf: () => null, record: async () => ({ name: 'P' }) } };
  return createHooks({ chat, usage: () => null, stateOf: () => 'running', rolesOf: () => ({ error: 'none' }), allowed: async () => true });
}

test('Sprint View usage: the sum of the sprint\'s chats\' spent, from the status answer to the page; none reported, no cost, and an older record', async () => {
  const lead = { inputTokens: 1_200_000, outputTokens: 30_000, cachedTokens: 900_000, costUsd: 2.5, turns: 4, tokens: 'x' };
  const one = { inputTokens: 300_000, outputTokens: 15_000, cachedTokens: 100_000, costUsd: 0.75, turns: 2, tokens: 'x' };
  const got = await hooksWith({ [id]: lead, [w]: one }).status(id, id);
  assert.deepEqual(got.spent, { inputTokens: 1_500_000, outputTokens: 45_000, cachedTokens: 1_000_000, costUsd: 3.25, turns: 6 });
  assert.deepEqual(got.workers.map((x) => x.spent), [lead, one], 'each chat keeps its own spent');
  assert.equal(usedText(got.spent), '1.5M in · 45K out · 1M cached · $3.25');
  assert.deepEqual(fact(got, 'spent'), ['spent', 'Used', '1.5M in · 45K out · 1M cached · $3.25']);
  // A chat that has reported nothing adds nothing; a field one does not report (or a bad one) counts 0.
  const half = await hooksWith({ [w]: { inputTokens: 10, outputTokens: 5, cachedTokens: NaN, turns: 1 } }).status(id, id);
  assert.deepEqual(half.spent, { inputTokens: 10, outputTokens: 5, cachedTokens: 0, costUsd: 0, turns: 1 });
  assert.equal(usedText(half.spent), '10 in · 5 out · 0 cached', 'no cost reported: no cost shown, never $0.00');
  // No chat has reported any: null, and the page says so.
  const none = await hooksWith({}).status(id, id);
  assert.equal(none.spent, null);
  assert.deepEqual(fact(none, 'spent'), ['spent', 'Used', 'Nothing reported yet']);
  // A record closed before the usage total existed has no spent: no row, never "undefined".
  const { spent: _gone, ...old } = got;
  const oldRows = facts({ ...old, closed: { at: '2026-11-01T10:00:00.000Z', by: 'owner' } });
  assert.ok(!oldRows.some((f) => f[0] === 'spent') && !oldRows.flat().some((v) => /undefined/.test(v)), JSON.stringify(oldRows));
  console.log('PASS O162 usage: two chats sum to 1.5M in, 45K out, 1M cached, $3.25 on the page; a silent chat adds nothing; none reported says so; an older record draws no row');
});

// Budget: the plan's "Budget: $N" line (US dollars) is the sprint's budget; Used shows the cost against it.
test('Sprint View budget: the plan\'s Budget line reaches the status answer, and Used reads the cost of the budget', async () => {
  assert.deepEqual(['Budget: $40', 'budget: 12.5', 'Budget:$7', 'Budget: $1,000 USD', 'Budget: 40 dollars', 'x\r\nBudget: $40\r\n', 'Budget: $', 'Budget: $0', 'Budget: forty', 'Goal: x'].map(budgetOf),
    [40, 12.5, 7, 1000, 40, 40, null, null, null, null]);
  const budgeted = plan.replace('# Plan\n', '# Plan\n\nGoal: x\nBudget: $40\n');
  const lead = { inputTokens: 1_200_000, outputTokens: 30_000, cachedTokens: 900_000, costUsd: 11.65, turns: 4 };
  const got = await hooksWith({ [id]: lead }, budgeted).status(id, id);
  assert.equal(got.budget, 40);
  assert.deepEqual(fact(got, 'spent'), ['spent', 'Used', '1.2M in · 30K out · 900K cached · $11.65 of $40 budget (29%)']);
  assert.equal(usedText(null, 40), 'Nothing reported yet · $40 budget');
  assert.equal(usedText({ inputTokens: 10, outputTokens: 5, cachedTokens: 0 }, 12.5), '10 in · 5 out · 0 cached · no cost reported of $12.50 budget', 'tokens but no cost: never a $0.00 reading');
  // No Budget line: null, and Used reads as before.
  const plain = await hooksWith({ [id]: lead }).status(id, id);
  assert.equal(plain.budget, null);
  assert.equal(usedText(plain.spent, plain.budget), '1.2M in · 30K out · 900K cached · $11.65');
  console.log('PASS budget: "Budget: $40" gives budget 40 and Used "$11.65 of $40 budget (29%)"; no line gives null and the old text');
});
