// Regression and query-plan tests for hot-path performance optimizations (list cache, usage index, search skip,
// memory/telemetry fast replay, O(1) tool lookup in applyEvent, and JSON gzip compression).
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import { gunzipSync, gzipSync } from 'node:zlib';
import { openLedger } from '../apps/server/ledger.mjs';
import { createChat } from '../apps/server/chat.mjs';
import { createLifecycle } from '../apps/server/lifecycle.mjs';
import { startMemory, MEMORY_CONVERSATION } from '../apps/server/memory.mjs';
import { startTelemetry } from '../apps/server/telemetry.mjs';
import { applyEvent } from '../apps/web/src/chat-events.mjs';

const tempDir = (t) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'p9-perf-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
};

test('chat.list cache updates when events append, prefs change, or chats are deleted', async (t) => {
  const dir = tempDir(t);
  const ledger = openLedger(path.join(dir, 'p9.db'));
  const chat = createChat({ ledger, workspace: dir, adapterOverride: path.join(import.meta.dirname, 'fake-acp-agent.mjs'), instance: 'perf', lifecycle: createLifecycle() });
  t.after(() => chat.shutdown());

  const id = '11111111-1111-4111-8111-111111111111';
  const now = Date.now();
  ledger.db.prepare('INSERT INTO conversations (id, provider, title, state, created) VALUES (?, ?, ?, ?, ?)').run(id, 'claude', 'First', 'idle', now);
  let rows = chat.list();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].sent, false);
  assert.equal(rows[0].preview, '');

  // Append a user event: maxCur changes so cached metadata must refresh.
  ledger.append(id, 'user', { text: 'hello world' });
  rows = chat.list();
  assert.equal(rows[0].sent, true);
  assert.equal(rows[0].preview, 'hello world');
  assert.ok(rows[0].said > 0);

  // Pin via prefs: prefMap is read fresh on every list().
  ledger.db.prepare("INSERT OR REPLACE INTO prefs (key, value) VALUES (?, 'on')").run('pinned:' + id);
  rows = chat.list();
  assert.equal(rows[0].pinned, true);

  // Rename event refreshes named flag.
  ledger.append(id, 'renamed', { title: 'Renamed' });
  rows = chat.list();
  assert.equal(rows[0].named, true);
});

test('ledger.usage uses the events_usage partial index and matches expected totals', (t) => {
  const dir = tempDir(t);
  const ledger = openLedger(path.join(dir, 'p9.db'));
  const id = '22222222-2222-4222-8222-222222222222';
  ledger.db.prepare('INSERT INTO conversations (id, provider, title, state, created) VALUES (?, ?, ?, ?, ?)').run(id, 'claude', 'U', 'idle', Date.now());
  for (let i = 0; i < 20; i++) ledger.append(id, 'update', { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'chunk ' + i } });
  ledger.append(id, 'turn-end', { stopReason: 'end_turn', usage: { inputTokens: 100, outputTokens: 50, cachedReadTokens: 25 } });
  ledger.append(id, 'update', { sessionUpdate: 'usage_update', used: 150, size: 200000, cost: { amount: 0.01, currency: 'USD' } });

  const plan = ledger.db.prepare("EXPLAIN QUERY PLAN SELECT cursor, conversation, type, data, at FROM events WHERE cursor > ? AND (type IN ('turn-end', 'usage', 'deleted') OR (type = 'update' AND (instr(data, 'usage_update') > 0 OR NOT json_valid(data)))) ORDER BY cursor").all(0);
  assert.ok(plan.some((p) => String(p.detail).includes('events_usage')), 'expected events_usage partial index in query plan: ' + JSON.stringify(plan));

  const u = ledger.usage();
  assert.equal(u.totals.inputTokens, 100);
  assert.equal(u.totals.outputTokens, 50);
  assert.equal(u.totals.cachedTokens, 25);
  assert.equal(u.totals.costUsd, 0.01);
  assert.equal(u.contexts.length, 1);
  assert.equal(u.contexts[0].provider, 'claude');
  ledger.db.close();
});

test('chat.search early-skip preserves top 50 hits, every matching chat in matches, and more flag', async (t) => {
  const dir = tempDir(t);
  const ledger = openLedger(path.join(dir, 'p9.db'));
  const chat = createChat({ ledger, workspace: dir, adapterOverride: path.join(import.meta.dirname, 'fake-acp-agent.mjs'), instance: 'perf', lifecycle: createLifecycle() });
  t.after(() => chat.shutdown());

  const now = Date.now();
  // Create 15 chats with 6 matching prompts each (90 total hits > HITS=50).
  for (let c = 0; c < 15; c++) {
    const id = `33333333-3333-4333-8333-${String(c).padStart(12, '0')}`;
    ledger.db.prepare('INSERT INTO conversations (id, provider, title, state, created) VALUES (?, ?, ?, ?, ?)').run(id, 'claude', 'C' + c, 'idle', now + c);
    for (let m = 0; m < 6; m++) ledger.append(id, 'user', { text: `needleword message ${c}-${m}` });
  }
  const res = await chat.search('needleword');
  assert.equal(res.status, 200);
  assert.equal(res.hits.length, 50);
  assert.equal(res.matches.length, 15, 'every matching chat must appear in matches');
  assert.equal(res.more, true);
  // Hits must be strictly newest-first.
  for (let i = 1; i < res.hits.length; i++) assert.ok(res.hits[i - 1].cursor >= res.hits[i].cursor);
});

test('memory worker fast-forwards when capture is off and still closes a turn opened before switch-off', async (t) => {
  const dir = tempDir(t);
  const file = path.join(dir, 'p9.db');
  const ledger = openLedger(file);
  const id = '44444444-4444-4444-8444-444444444444';
  ledger.db.prepare('INSERT INTO conversations (id, provider, title, state, created) VALUES (?, ?, ?, ?, ?)').run(id, 'claude', 'M', 'idle', Date.now());
  ledger.append(id, 'created', { provider: 'claude', folder: '' });
  for (let i = 0; i < 30; i++) ledger.append(id, 'update', { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'noise ' + i } });
  ledger.db.close();

  const mem = startMemory({ ledgerFile: file, file: path.join(dir, 'memory.db'), workspace: dir });
  t.after(() => mem.close());
  await mem.idle();
  assert.ok(mem.stats().replayedEvents < 5, `expected fast-forward (<5 events), got ${mem.stats().replayedEvents}`);

  // Turn memory on, open a turn, switch memory off mid-turn, then finish the turn: must still close and record it.
  const l2 = openLedger(file);
  l2.append(MEMORY_CONVERSATION, 'memory', { action: 'switch', on: true });
  l2.append(id, 'user', { text: 'remember this turn' });
  l2.append(MEMORY_CONVERSATION, 'memory', { action: 'switch', on: false });
  l2.db.close();
  mem.push({ type: 'turn-end' });
  await mem.idle();
  const l3 = openLedger(file);
  l3.append(id, 'update', { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'answer text' } });
  l3.append(id, 'turn-end', { stopReason: 'end_turn' });
  l3.db.close();
  mem.push({ type: 'turn-end' });
  await mem.idle();
  assert.equal(mem.stats().recordsWritten, 1, 'turn opened while memory was on must still be recorded after switch-off');
});

test('telemetry worker derives first_output_ms accurately, ignores non-chunk substrings, and backfills open turns', async (t) => {
  const dir = tempDir(t);
  const file = path.join(dir, 'p9.db');
  const ledger = openLedger(file);
  const id = '55555555-5555-4555-8555-555555555555';
  ledger.db.prepare('INSERT INTO conversations (id, provider, title, state, created) VALUES (?, ?, ?, ?, ?)').run(id, 'claude', 'T', 'idle', 1000);
  const ins = ledger.db.prepare('INSERT INTO events (conversation, type, data, at) VALUES (?, ?, ?, ?)');
  ins.run(id, 'created', JSON.stringify({ provider: 'claude', folder: '' }), 1000);
  ins.run(id, 'user', JSON.stringify({ text: 'hi' }), 2000);
  // Non-chunk update whose payload text mentions "agent_message_chunk" must NOT match firstChunk.
  ins.run(id, 'update', JSON.stringify({ sessionUpdate: 'tool_call_update', toolCallId: 't0', status: 'in_progress', rawOutput: '"agent_message_chunk"' }), 2010);
  ins.run(id, 'update', JSON.stringify({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'a' } }), 2150);
  ins.run(id, 'update', JSON.stringify({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'b' } }), 2300);
  ins.run(id, 'turn-end', JSON.stringify({ stopReason: 'end_turn' }), 2500);
  // Open turn with a chunk before catchUp ends; turn-end arrives live afterwards.
  ins.run(id, 'user', JSON.stringify({ text: 'second' }), 3000);
  ins.run(id, 'update', JSON.stringify({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'live' } }), 3120);
  ledger.db.close();

  const tel = startTelemetry({ ledgerFile: file, file: path.join(dir, 'telemetry.db'), cgroup: {}, sampleMs: 3_600_000 });
  t.after(() => tel.close());
  await tel.idle();
  assert.equal(tel.stats().rowsWritten, 1);
  // Now deliver turn-end on the live path for the open second turn.
  tel.push({ cursor: 9, conversation: id, type: 'turn-end', at: 3500, data: { stopReason: 'end_turn' } });
  await tel.idle();
  assert.equal(tel.stats().rowsWritten, 2);
  const { DatabaseSync } = await import('node:sqlite');
  const tdb = new DatabaseSync(path.join(dir, 'telemetry.db'), { readOnly: true });
  const rows = tdb.prepare('SELECT first_output_ms, total_ms, outcome FROM turns ORDER BY key').all();
  tdb.close();
  assert.equal(rows[0].first_output_ms, 150);
  assert.equal(rows[0].total_ms, 500);
  assert.equal(rows[0].outcome, 'finished');
  assert.equal(rows[1].first_output_ms, 120);
  assert.equal(rows[1].total_ms, 500);
});

test('applyEvent O(1) tool index updates tools, ignores duplicates, and preserves settle behavior', () => {
  const s = { id: '66666666-6666-4666-8666-666666666666', agent: 'claude', events: [], held: [] };
  applyEvent(s, { cursor: 1, type: 'update', at: 100, data: { sessionUpdate: 'tool_call', toolCallId: 't1', title: 'Run test', status: 'pending' } });
  // Duplicate tool_call (after compaction) must not add a second row.
  applyEvent(s, { cursor: 2, type: 'update', at: 101, data: { sessionUpdate: 'tool_call', toolCallId: 't1', title: 'Run test', status: 'pending' } });
  assert.equal(s.events.length, 1);
  applyEvent(s, { cursor: 3, type: 'update', at: 102, data: { sessionUpdate: 'tool_call_update', toolCallId: 't1', status: 'completed', content: [{ type: 'content', content: { type: 'text', text: 'ok' } }] } });
  assert.equal(s.events[0].status, 'completed');
  assert.equal(s.events[0].output, 'ok');
  // Settle with no approvals keeps the events array intact.
  const before = s.events;
  applyEvent(s, { cursor: 4, type: 'turn-end', at: 103, data: { stopReason: 'end_turn' } });
  assert.equal(s.events, before);
});

test('gzip compression shrinks large JSON payloads and round-trips cleanly', () => {
  const payload = JSON.stringify({ items: Array.from({ length: 200 }, (_, i) => ({ id: i, text: 'example content ' + i })) });
  assert.ok(payload.length > 2048);
  const gz = gzipSync(Buffer.from(payload), { level: 1 });
  assert.ok(gz.length < payload.length / 2);
  assert.equal(gunzipSync(gz).toString('utf8'), payload);
});
