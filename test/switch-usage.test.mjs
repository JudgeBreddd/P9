// A chat that switched agents: each turn's tokens and cost stay with the agent that ran it (the plan's totals or a
// provider profile's row), and each session keeps its own running cost.
// Read from the ledger from its start, as a new build does, and one event at a time, as a running daemon does.
import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { mkdtemp, rm } from 'node:fs/promises';
import { openLedger } from '../apps/server/ledger.mjs';

const X = 'aaaaaaaa-0000-4000-8000-00000000000a', Y = 'bbbbbbbb-0000-4000-8000-00000000000b';
const FAR = { id: 'far', name: 'Far Cloud', model: 'glm-5.3' };
const end = (inputTokens) => ['turn-end', { stopReason: 'end_turn', usage: { inputTokens, outputTokens: 1, cachedReadTokens: 0, totalTokens: inputTokens + 1 } }];
const cost = (amount, used = 10) => ['update', { sessionUpdate: 'usage_update', used, size: 1000, cost: { amount, currency: 'USD' } }];
// The chat's life: Claude, a profile's model, Codex, then back on Claude in the session it left (its cost runs on from 2).
const LIFE = [
  ['created', { provider: 'claude', title: 'Chat', folder: '' }],
  ['user', { text: 'one' }], cost(2), end(1000),
  ['switched', { from: 'claude', to: 'claude', profile: FAR, mode: 'Manual', by: 'user', handover: 'x'.repeat(2000) }],
  ['user', { text: 'two' }], cost(3), end(500),
  ['switched', { from: 'claude', fromProfile: FAR, to: 'codex', mode: 'Read-only', by: 'user', handover: 'y' }],
  ['config', { model: { current: 'cdx-9', options: [] } }],
  ['user', { text: 'three' }], cost(5, 70), end(200),
  ['switched', { from: 'codex', to: 'claude', mode: 'Manual', by: 'user', resumes: true }],
];
const BACK = [['user', { text: 'four' }], cost(2.5, 20), end(100)];
const WANT = { totals: { inputTokens: 1300, outputTokens: 3, cachedTokens: 0, costUsd: 7.5 }, samples: 3,
  profiles: [{ id: 'far', name: 'Far Cloud', inputTokens: 500, outputTokens: 1, cachedTokens: 0, costUsd: 3, turns: 1 }] };
const seen = (ledger) => { const { totals, samples, profiles } = ledger.usage(); return { totals, samples, profiles }; };

async function scratch(t) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'p9-switch-usage-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return { ledgerFile: path.join(dir, 'p9.db') };
}
// The chat's row and profile as the switch leaves them, with each event.
function live(ledger, id, [type, data]) {
  if (type === 'created') ledger.db.prepare("INSERT INTO conversations (id, provider, title, state, created) VALUES (?, ?, 'Chat', 'idle', 1)").run(id, data.provider);
  if (type === 'switched') {
    ledger.db.prepare('UPDATE conversations SET provider = ? WHERE id = ?').run(data.to, id);
    if (data.profile) ledger.db.prepare('INSERT OR REPLACE INTO prefs (key, value) VALUES (?, ?)').run('profile:' + id, JSON.stringify(data.profile));
    else ledger.db.prepare('DELETE FROM prefs WHERE key = ?').run('profile:' + id);
  }
  return ledger.append(id, type, data);
}
const again = (ledger, file) => { ledger.db.exec('DELETE FROM checkpoints'); ledger.db.close(); return openLedger(file); };

test('Switch usage: a switched chat\'s turns stay with the agent that ran them and each session keeps its cost, read from the start or as it happens, and after the chat is deleted', async (t) => {
  const { ledgerFile } = await scratch(t);
  let ledger = openLedger(ledgerFile);
  t.after(() => { try { ledger.db.close(); } catch {} });
  // As it happens: the usage view is read after every event.
  for (const event of [...LIFE, ...BACK]) { live(ledger, X, event); ledger.usage(); }
  assert.deepEqual(seen(ledger), WANT, 'read as it happened');
  assert.deepEqual(ledger.usage().contexts, [{ conversation: X, provider: 'claude', used: 20, size: 1000 }]);
  // From the start: the chat is on Claude now, and its profile and Codex turns are still theirs.
  ledger = again(ledger, ledgerFile);
  assert.deepEqual(seen(ledger), WANT, 'read from the start');
  assert.deepEqual(ledger.usage().contexts, [{ conversation: X, provider: 'claude', used: 20, size: 1000 }]);
  // The chat's own spend counts every session it had: 2.5 on Claude, 3 on the profile, 5 on Codex.
  const { usage: own, into } = ledger.spent(X);
  assert.deepEqual([own.inputTokens, own.costUsd, own.turns], [1800, 10.5, 4]);
  // A second chat switches and has not had a turn since: the agent it left no longer fills its context meter.
  for (const event of [['created', { provider: 'claude', title: 'Chat', folder: '' }], ['user', { text: 'a' }], cost(1, 400), end(10)]) live(ledger, Y, event);
  assert.equal(ledger.usage().contexts.find((c) => c.conversation === Y)?.used, 400);
  live(ledger, Y, ['switched', { from: 'claude', to: 'codex', mode: 'Read-only', by: 'user' }]);
  assert.equal(ledger.usage().contexts.find((c) => c.conversation === Y), undefined, 'the old agent\'s context meter outlived the switch');
  live(ledger, Y, ['user', { text: 'b' }]); live(ledger, Y, cost(4, 30)); live(ledger, Y, end(20));
  const both = { totals: { inputTokens: 1330, outputTokens: 5, cachedTokens: 0, costUsd: 12.5 }, samples: 5, profiles: WANT.profiles };
  assert.deepEqual(seen(ledger), both);
  assert.equal(ledger.spent(X, into).usage.costUsd, 10.5);
  // Deleted: what it spent stays where it was spent, in the running totals and for a build that reads from the start.
  const { usage } = ledger.remove(X);
  ledger.append(X, 'deleted', { usage });
  assert.deepEqual(seen(ledger), both, 'after the delete');
  ledger = again(ledger, ledgerFile);
  assert.deepEqual(seen(ledger), both, 'after the delete, read from the start');
  assert.deepEqual(ledger.usage().contexts.map((c) => [c.conversation, c.provider, c.used]), [[Y, 'codex', 30]]);
  console.log('PASS Switch usage: plan 1300 in / $7.50 and the profile 500 in / $3 as it happened, from the start and after the delete; the chat itself $10.50 over 4 turns; a switch empties the context meter');
});

test('Switch usage: a chat deleted while it is on a profile, its other events already blanked by the old-chat cleanup, leaves the plan\'s share and the profile\'s where they were', async (t) => {
  const { ledgerFile } = await scratch(t);
  let ledger = openLedger(ledgerFile);
  t.after(() => { try { ledger.db.close(); } catch {} });
  for (const event of LIFE.slice(0, 8)) { live(ledger, X, event); ledger.usage(); }
  const want = { totals: { inputTokens: 1000, outputTokens: 1, cachedTokens: 0, costUsd: 2 }, samples: 1, profiles: WANT.profiles };
  assert.deepEqual(seen(ledger), want, 'before the delete');
  // The cleanup blanks first: the chat's switches must still be there for the delete to split its spend by agent.
  assert.ok(ledger.blank(X, 1000) > 0, 'the cleanup blanked nothing');
  const { usage } = ledger.remove(X);
  assert.deepEqual([usage.inputTokens, usage.costUsd], [500, 3], 'the event\'s own figures are the profile\'s');
  assert.deepEqual(usage.parts.map((p) => [p.profile, p.inputTokens, p.costUsd, p.samples]), [[null, 1000, 2, 1]], 'the plan\'s share is its one other part');
  ledger.append(X, 'deleted', { usage });
  assert.deepEqual(seen(ledger), want, 'after the delete');
  ledger = again(ledger, ledgerFile);
  assert.deepEqual(seen(ledger), want, 'after the delete, read from the start');
  console.log('PASS Switch usage: deleted on a profile after the cleanup: plan 1000 in / $2 in parts, the profile 500 in / $3 as the event\'s own, the same read from the start');
});
