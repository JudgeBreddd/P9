// GET /chat (chat.list()) on a ledger the size of a long-used one: 36 chats over 200 MB. The phone lists again whenever a
// turn ends or a chat asks something, so list() must stay quick. Each row carries waiting (a question or approval not
// answered since the last turn ended) and preview (the first line of the last thing said), both by the phone's own
// digest() rule, so a chat whose events the phone has not read yet shows the same line as one it has.
import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { mkdtemp, rm } from 'node:fs/promises';
import { openLedger } from '../apps/server/ledger.mjs';
import { recordWait } from '../apps/server/limit-resume.mjs';
import { createChat } from '../apps/server/chat.mjs';
import { createLifecycle } from '../apps/server/lifecycle.mjs';

test('GET /chat on 36 chats over 200 MB: waiting and preview by the phone\'s rule, timed', { timeout: 300000 }, async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'p9-chat-list-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const ledger = openLedger(path.join(dir, 'ledger.db'));
  const db = ledger.db;
  let listSql = '';
  const origPrepare = db.prepare.bind(db);
  db.prepare = (sql) => { if (/AS named/.test(sql)) listSql = sql; return origPrepare(sql); };
  const chat = createChat({ ledger, workspace: dir, adapterOverride: path.join(import.meta.dirname, 'fake-acp-agent.mjs'),
    instance: 'list-' + process.pid, lifecycle: createLifecycle() });
  db.prepare = origPrepare;
  t.after(() => chat.shutdown());

  const id = (n) => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
  const conversation = db.prepare('INSERT INTO conversations (id, provider, title, state, created) VALUES (?, ?, ?, ?, ?)');
  const event = db.prepare('INSERT INTO events (conversation, type, data, at) VALUES (?, ?, ?, ?)');
  const add = (c, type, data) => event.run(c, type, JSON.stringify(data), Date.now());
  const say = (c, text) => add(c, 'update', { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } });
  const tool = (c) => add(c, 'update', { sessionUpdate: 'tool_call', toolCallId: 't', title: 'Read', content: [{ type: 'text', text: 'x'.repeat(8000) }] });
  const words = 'The build passed on the second try after the cache was cleared and the test ran again on the server '.split(' ');
  // Each turn: the prompt, three tool calls with their output (most of a real ledger's bytes), a streamed reply, its end.
  const turn = (c, n) => {
    add(c, 'user', { text: 'Prompt ' + n });
    for (let k = 0; k < 3; k++) tool(c);
    for (const word of words) say(c, word + ' ');
    say(c, '\nSecond line of turn ' + n);
    add(c, 'turn-end', {});
  };
  db.exec('BEGIN');
  for (let c = 1; c <= 36; c++) {
    conversation.run(id(c), 'claude', 'Chat ' + c, 'idle', Date.now());
    for (let n = 0; n < 230; n++) turn(id(c), n);
  }
  // The newest chats end in the cases a list has to tell apart.
  say(id(1), 'Warning: something the agent program printed\n\n'); // a warning is not the reply (agentWarning)
  tool(id(2)); // a tool call after the reply: the reply stays the last thing said
  // Claude writes usage and session updates after a turn ends, before the next prompt; they start no turn.
  event.run(id(3), 'update', JSON.stringify({ sessionUpdate: 'usage_update', used: 1 }), Date.now() - 3600e3);
  event.run(id(3), 'update', JSON.stringify({ sessionUpdate: 'session_info_update', title: 'x' }), Date.now() - 1800e3);
  // An unprompted run (a background task's report) between the last end and the prompt: its output starts nothing once a prompt follows.
  event.run(id(3), 'update', JSON.stringify({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Task done' } }), Date.now() - 1200e3);
  event.run(id(3), 'update', JSON.stringify({ sessionUpdate: 'usage_update', used: 2, cost: { amount: 0.1, currency: 'USD' } }), Date.now() - 1100e3);
  add(id(3), 'user', { text: 'A prompt with no reply yet\nand a second line' }); // the prompt is the last thing said
  db.prepare("UPDATE conversations SET state = 'turn' WHERE id = ?").run(id(3)); // #978: its turn is running
  // An error with no ends (a retried 529) does not end the turn, as the client's rule: the agent works on, the prompt stays its start.
  event.run(id(3), 'error', JSON.stringify({ message: 'API Error: 529 Overloaded' }), Date.now() + 60e3);
  event.run(id(3), 'update', JSON.stringify({ sessionUpdate: 'tool_call', toolCallId: 'r3', title: 'Read' }), Date.now() + 61e3);
  // Two unprompted runs and no prompt: the open run counts from its own first output, not the first run's.
  event.run(id(9), 'update', JSON.stringify({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Run one' } }), Date.now() - 1200e3);
  event.run(id(9), 'update', JSON.stringify({ sessionUpdate: 'usage_update', used: 2, cost: { amount: 0.1, currency: 'USD' } }), Date.now() - 1100e3);
  const secondRun = Date.now() - 60e3;
  event.run(id(9), 'update', JSON.stringify({ sessionUpdate: 'tool_call', toolCallId: 'r2', title: 'Read' }), secondRun);
  say(id(9), 'Run two');
  db.prepare("UPDATE conversations SET state = 'turn' WHERE id = ?").run(id(9));
  // An error with ends closes the turn: the agent's output after it counts from that output, not from the prompt before it.
  const afterEnds = Date.now() + 102e3;
  event.run(id(10), 'user', JSON.stringify({ text: 'Prompt that failed' }), Date.now() + 100e3);
  event.run(id(10), 'error', JSON.stringify({ message: 'The prompt failed', ends: true }), Date.now() + 101e3);
  event.run(id(10), 'update', JSON.stringify({ sessionUpdate: 'tool_call', toolCallId: 'r10', title: 'Read' }), afterEnds);
  db.prepare("UPDATE conversations SET state = 'turn' WHERE id = ?").run(id(10));
  // An Ask raises its chat once, when asked; its answer or withdrawal does not.
  const asked = Date.now() + 200e3;
  event.run(id(11), 'ask', JSON.stringify({ id: 'a11', chat: id(11), question: 'Which one?', state: 'open' }), asked);
  event.run(id(12), 'ask', JSON.stringify({ id: 'a12', chat: id(12), question: 'Which one?', state: 'answered', answer: 'This' }), Date.now() + 300e3);
  event.run(id(12), 'ask', JSON.stringify({ id: 'b12', chat: id(12), question: 'And this?', state: 'withdrawn', withdrawnBy: 'agent' }), Date.now() + 301e3);
  add(id(4), 'approval', { request: 'r4', toolCall: { title: 'Write' }, options: [] }); // open: waiting
  add(id(5), 'approval', { request: 'r5', toolCall: { title: 'Write' }, options: [] });
  add(id(5), 'answered', { request: 'r5', answer: { outcome: { outcome: 'selected', optionId: 'allow' } } }); // answered
  add(id(6), 'question', { request: 'r6', form: {} }); add(id(6), 'interrupted', {}); // its turn ended: not waiting
  add(id(7), 'user', { text: 'go' }); say(id(7), 'x'.repeat(300)); add(id(7), 'turn-end', {}); // a reply's first line is cut near 100 characters
  add(id(2), 'renamed', { title: 'Mine' }); // #1250: named
  conversation.run(id(37), 'codex', 'Never used', 'idle', Date.now()); // no events at all
  db.exec('COMMIT');
  const bytes = db.prepare('SELECT page_count * page_size AS n FROM pragma_page_count(), pragma_page_size()').get().n;
  assert.ok(bytes > 200e6, 'the ledger is over 200 MB: ' + bytes);

  // #1250: named reads events_renamed. Without it, EXISTS walked every event of each chat never renamed (624 ms of 700 on a
  // 4.2M-event ledger); these chats have too few events for the timing below to show it, so the plan is checked.
  const times = [];
  for (let i = 0; i < 7; i++) { const start = performance.now(); chat.list(); times.push(performance.now() - start); }
  times.sort((a, b) => a - b);
  console.log('P9_TIME chat-list ' + JSON.stringify({ chats: 37, mb: Math.round(bytes / 1e6), events: db.prepare('SELECT count(*) AS n FROM events').get().n,
    medianMs: Math.round(times[3]), maxMs: Math.round(times[6]) }));
  assert.ok(times[3] < 250, 'list() median ' + times[3] + ' ms on 36 chats over 200 MB');
  assert.ok(listSql, 'chat.mjs prepared the list metadata query');
  const plan = db.prepare('EXPLAIN QUERY PLAN ' + listSql).all().map((row) => row.detail).join('; ');
  assert.match(plan, /USING (COVERING )?INDEX events_renamed/, plan);

  const rows = new Map(chat.list().map((row) => [row.id, row]));
  const line = 'The build passed on the second try after the cache was cleared and the test ran again on the server';
  assert.equal(rows.get(id(1)).preview, line);
  assert.equal(rows.get(id(2)).preview, line);
  assert.equal(rows.get(id(3)).preview, 'A prompt with no reply yet');
  assert.equal(rows.get(id(8)).preview, line);
  assert.equal(rows.get(id(7)).preview, 'x'.repeat(99) + '…');
  assert.equal(rows.get(id(37)).preview, '');
  assert.deepEqual([1, 2].map((n) => rows.get(id(n)).named), [false, true]);
  assert.deepEqual([4, 5, 6, 8].map((n) => rows.get(id(n)).waiting), [true, false, false, false]);
  // #978: a running chat carries its open turn's start (its prompt, past any page a window reads); an idle one none.
  assert.equal(rows.get(id(3)).turnAt, db.prepare("SELECT at FROM events WHERE conversation = ? AND type = 'user' ORDER BY cursor DESC LIMIT 1").get(id(3)).at);
  assert.equal(rows.get(id(9)).turnAt, secondRun);
  assert.equal(rows.get(id(2)).turnAt, null);
  assert.equal(rows.get(id(10)).turnAt, afterEnds);
  assert.equal(rows.get(id(11)).raised, asked);
  assert.equal(rows.get(id(12)).raised, db.prepare("SELECT at FROM events WHERE conversation = ? AND type = 'turn-end' ORDER BY cursor DESC LIMIT 1").get(id(12)).at);

});

// A caller that needs a few chats (the archived check before a send, a sprint's workers, idle-stop) reads only those rows,
// and idle-stop's set is the running chats with every chat above them, never the whole ledger.
test('list(plans, only) reads just those chats; liveFamily is the busy chats, those waiting for a usage reset, and their leads', async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'p9-chat-only-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const ledger = openLedger(path.join(dir, 'ledger.db'));
  const chat = createChat({ ledger, workspace: dir, adapterOverride: path.join(import.meta.dirname, 'fake-acp-agent.mjs'),
    instance: 'only-' + process.pid, lifecycle: createLifecycle() });
  t.after(() => chat.shutdown());
  const add = ledger.db.prepare('INSERT INTO conversations (id, provider, title, state, created, parent, archived) VALUES (?, ?, ?, ?, ?, ?, ?)');
  add.run('lead', 'claude', 'Lead', 'idle', 1, null, 0);
  add.run('worker', 'claude', 'Worker', 'turn', 2, 'lead', 0);
  add.run('done', 'claude', 'Done', 'idle', 3, null, 1);
  for (let n = 0; n < 50; n++) add.run('other' + n, 'claude', 'Other ' + n, 'idle', 10 + n, null, 0);
  assert.equal(chat.list().length, 53);
  assert.deepEqual(chat.list(undefined, ['done']).map((c) => [c.id, c.archived]), [['done', true]]);
  assert.deepEqual(chat.list(undefined, ['lead', 'worker']).map((c) => c.id).sort(), ['lead', 'worker']);
  assert.deepEqual(chat.list(undefined, []), []);
  assert.deepEqual([...chat.liveFamily()].sort(), ['lead', 'worker']);
  add.run('lead2', 'claude', 'Lead 2', 'idle', 4, null, 0);
  add.run('waits', 'claude', 'Waits', 'stopped', 5, 'lead2', 0);
  recordWait(ledger.db, 'waits', { provider: 'claude', window: 'five_hour', resetsAt: Date.now() + 3600_000, busy: false }, 'claude');
  assert.deepEqual([...chat.liveFamily()].sort(), ['lead', 'worker'], 'the setting is off: nothing waits');
  ledger.db.prepare("INSERT INTO prefs (key, value) VALUES ('limit-resume', 'on')").run();
  assert.deepEqual([...chat.liveFamily()].sort(), ['lead', 'lead2', 'waits', 'worker']);
});
