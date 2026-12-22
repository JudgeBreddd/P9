// Synthetic ledger generator for scripts/bench/* when P9_BENCH_DB is not provided.
// Creates a realistic multi-chat ledger with streamed chunks, tool calls, usage updates, and archived chats.
import { openLedger } from '../../apps/server/ledger.mjs';
import { AGENT_IDS } from '../../apps/server/agents.mjs';

export function seedLedger(file, { chats = 24, archived = 8, chunksPerBig = 1200, chunksPerChat = 60 } = {}) {
  const [primaryAgent, secondaryAgent = primaryAgent] = AGENT_IDS;
  const ledger = openLedger(file);
  const { db } = ledger;
  const now = Date.now();
  const insertConv = db.prepare(
    'INSERT INTO conversations (id, provider, title, state, created, folder, project, archived, parent, key) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL)'
  );
  const insertEvent = db.prepare(
    'INSERT INTO events (conversation, type, data, at) VALUES (?, ?, ?, ?)'
  );
  const sampleWords = [
    'build', 'memory guard', 'telemetry replay', 'streaming chunks', 'search index',
    'latency budget', 'remote cache', 'ledger tail', 'startup bundle', 'mobile drawer',
  ];

  db.exec('BEGIN');
  try {
    for (let i = 0; i < chats; i += 1) {
      const id = `00000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`;
      const isArchived = i >= chats - archived ? 1 : 0;
      const baseAt = now - (chats - i) * 3_600_000;
      const provider = i % 3 === 0 ? secondaryAgent : primaryAgent;
      insertConv.run(id, provider, `Bench Chat ${i + 1}`, 'stopped', baseAt, '', null, isArchived);
      insertEvent.run(id, 'created', JSON.stringify({ provider, folder: '' }), baseAt);

      const turns = i === 0 ? Math.max(4, Math.floor(chunksPerBig / 40)) : Math.max(2, Math.floor(chunksPerChat / 20));
      const perTurn = i === 0 ? Math.max(10, Math.floor(chunksPerBig / turns)) : Math.max(4, Math.floor(chunksPerChat / turns));
      let t = baseAt + 1000;
      for (let turn = 0; turn < turns; turn += 1) {
        const phrase = sampleWords[(i + turn) % sampleWords.length];
        insertEvent.run(id, 'user', JSON.stringify({ text: `Check ${phrase} on turn ${turn + 1}` }), t);
        t += 200;
        const callId = `call-${i}-${turn}`;
        insertEvent.run(id, 'update', JSON.stringify({ sessionUpdate: 'tool_call', toolCallId: callId, title: 'Read file', status: 'in_progress' }), t);
        t += 150;
        insertEvent.run(id, 'update', JSON.stringify({ sessionUpdate: 'tool_call_update', toolCallId: callId, status: 'completed', content: [{ type: 'text', text: 'ok' }] }), t);
        t += 150;
        for (let k = 0; k < perTurn; k += 1) {
          insertEvent.run(id, 'update', JSON.stringify({
            sessionUpdate: 'agent_message_chunk',
            content: { type: 'text', text: `Chunk ${k} discussing ${phrase} and verifying steady frame times. ` },
          }), t);
          t += 10;
        }
        insertEvent.run(id, 'update', JSON.stringify({
          sessionUpdate: 'usage_update', used: 12000 + turn * 800, size: 200000, cost: { amount: 0.02 * (turn + 1), currency: 'USD' },
        }), t);
        t += 50;
        insertEvent.run(id, 'turn-end', JSON.stringify({
          stopReason: 'end_turn', usage: { inputTokens: 1500, outputTokens: 350, cachedReadTokens: 900 },
        }), t);
        t += 1000;
      }
      if (isArchived) insertEvent.run(id, 'archived', '{}', t + 500);
    }
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    ledger.db.close();
    throw error;
  }
  ledger.db.close();
  return file;
}
