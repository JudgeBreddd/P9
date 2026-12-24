// A chat that switched agents: telemetry gives each turn the agent it ran on, read from the ledger from its start, as a
// new build does, and one event at a time, as a running daemon does.
import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { mkdtemp, rm } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import { openLedger } from '../apps/server/ledger.mjs';
import { startTelemetry, project, derive, freshState } from '../apps/server/telemetry.mjs';

const X = 'aaaaaaaa-0000-4000-8000-00000000000a';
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

async function scratch(t) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'p9-switch-telemetry-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return { ledgerFile: path.join(dir, 'p9.db'), file: path.join(dir, 'telemetry.db') };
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

test('Switch telemetry: each turn is recorded with the agent it ran on, replayed from the ledger or seen as it happens', async (t) => {
  const { ledgerFile, file } = await scratch(t);
  const ledger = openLedger(ledgerFile);
  t.after(() => { try { ledger.db.close(); } catch {} });
  const state = freshState(), now = [];
  ledger.tap = (event) => now.push(...derive(state, project(event)));
  for (const event of [...LIFE, ...BACK]) live(ledger, X, event);
  const want = [['claude', 0, null], ['claude', 1, null], ['codex', 0, 'cdx-9'], ['claude', 0, null]];
  assert.deepEqual(now.map((row) => [row.provider, row.profile, row.model]), want, 'as it happened');
  const telemetry = startTelemetry({ ledgerFile, file });
  await telemetry.idle();
  assert.equal(telemetry.stats().lastError ?? null, null);
  await telemetry.close();
  const db = new DatabaseSync(file, { readOnly: true, timeout: 5000 });
  const rows = db.prepare('SELECT provider, profile, model, turn_number FROM turns ORDER BY key').all();
  db.close();
  assert.deepEqual(rows.map((row) => [row.provider, row.profile, row.model]), want, 'replayed');
  assert.deepEqual(rows.map((row) => row.turn_number), [1, 2, 3, 4]);
  // Nothing of the handover reaches the watcher.
  assert.ok(!JSON.stringify(project({ cursor: 1, conversation: X, type: 'switched', at: 1, data: LIFE[4][1] })).includes('xxxx'));
  console.log('PASS Switch telemetry: 4 turns as claude, claude on a profile, codex (cdx-9), claude, live and by replay');
});
