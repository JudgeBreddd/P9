// O304: the chat list's `said` is when the owner last wrote in a chat. A message an agent sent (a worker's task, a notice
// from P9) and the agent's own work do not count; the desktop's list orders by it (panel.mjs) and by raised, below.
import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { mkdtemp, rm } from 'node:fs/promises';
import { start, call, pause, events, rows, agent } from './delegate-helpers.mjs';
import { openLedger } from '../apps/server/ledger.mjs';
import { createChat } from '../apps/server/chat.mjs';
import { createLifecycle } from '../apps/server/lifecycle.mjs';

test('O304: said is the owner\'s newest message; an agent\'s message to a worker and the agent\'s work do not set it', { timeout: 120000 }, async (t) => {
  const instance = await start(t);
  await call(instance, '/file-protection', 'POST', { on: false }); // so open_chat below does not ask first
  const row = async (id) => (await rows(instance)).find((c) => c.id === id);
  const ends = async (id) => (await events(instance, id)).filter((e) => e.type === 'turn-end').length;
  const ended = async (id, n = 1) => { for (let i = 0; i < 300 && await ends(id) < n; i += 1) await pause(100); assert.ok(await ends(id) >= n, 'no turn-end'); };
  const unsent = (await call(instance, '/chat', 'POST', { provider: 'claude' })).body.conversation;
  assert.equal((await row(unsent)).said, null, 'a chat never written in has no said');
  const a = await agent(t, instance), parent = a.conversation, worker = (await a.tool('open_chat', { text: 'hello', key: 'w' })).chat;
  await ended(parent); await ended(worker);
  const mine = (await events(instance, parent)).find((e) => e.type === 'user');
  const lead = await row(parent), kid = await row(worker);
  assert.equal(lead.said, mine.at, 'the owner\'s message sets it');
  assert.ok(lead.used > lead.said, 'the agent\'s work after it moves used, not said');
  assert.equal(kid.sent, true); assert.equal(kid.said, null, 'a task an agent sent is not the owner\'s');
  await call(instance, `/chat/${worker}/prompt`, 'POST', { text: 'hello' }); await ended(worker, 2);
  const now = await row(worker);
  assert.ok(now.said > lead.said, 'the owner writes in the worker: it has a said, newer than its parent\'s');
  assert.equal((await row(parent)).said, lead.said, 'and the parent\'s did not move');
  console.log('PASS O304: said set by the owner\'s message only (3 chats)');
});

test('O304: a message queued behind a running turn counts from when it was sent, not from when the agent took it', { timeout: 120000 }, async (t) => {
  const instance = await start(t);
  const row = async (id) => (await rows(instance)).find((c) => c.id === id);
  const of = async (id, type) => (await events(instance, id)).filter((e) => e.type === type);
  const id = (await call(instance, '/chat', 'POST', { provider: 'claude' })).body.conversation;
  await call(instance, `/chat/${id}/prompt`, 'POST', { text: 'tools 1' }); // one tool call of 3 s
  const queued = await call(instance, `/chat/${id}/prompt`, 'POST', { text: 'later', when: 'queue' });
  assert.ok(queued.body.held, 'held behind the running turn: ' + queued.text);
  const [held] = await of(id, 'held');
  assert.equal((await row(id)).said, held.at, 'said is the queued message\'s send');
  for (let i = 0; i < 300 && (await of(id, 'turn-end')).length < 2; i += 1) await pause(100);
  const taken = (await of(id, 'user')).find((e) => e.data.held?.includes(queued.body.held));
  assert.ok(taken && taken.at > held.at, 'the agent took it later, in a user event that names it');
  assert.equal((await row(id)).said, held.at, 'and its delivery did not move said');
  console.log('PASS O304: a queued message counts from its send (1 chat)');
});

// raised: when the chat last ended a turn or asked the user something (a question or an approval), for every agent; the
// list moves a chat up by it as by said. The agent's output, a stop or a note never sets it.
test('raised is the newest turn end, question or approval; output and the other events do not set it', async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'p9-chat-raised-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const ledger = openLedger(path.join(dir, 'ledger.db')), db = ledger.db;
  const chat = createChat({ ledger, workspace: dir, adapterOverride: path.join(import.meta.dirname, 'fake-acp-agent.mjs'), instance: 'raised-' + process.pid, lifecycle: createLifecycle() });
  t.after(() => chat.shutdown());
  const id = (n) => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
  const add = (c, type, data, at) => db.prepare('INSERT INTO events (conversation, type, data, at) VALUES (?, ?, ?, ?)').run(c, type, JSON.stringify(data), at);
  for (const [n, provider] of [[1, 'claude'], [2, 'codex'], [3, 'claude'], [4, 'codex']]) db.prepare('INSERT INTO conversations (id, provider, title, state, created) VALUES (?, ?, ?, ?, ?)').run(id(n), provider, 'Chat ' + n, 'idle', 100);
  add(id(1), 'user', { text: 'go' }, 200); add(id(1), 'turn-end', { stopReason: 'end_turn' }, 300);
  add(id(1), 'update', { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'late' } }, 400); add(id(1), 'stopped', {}, 500);
  add(id(2), 'user', { text: 'go' }, 200); add(id(2), 'question', { request: 'q', message: 'Where?', form: null }, 350); add(id(2), 'note', { text: 'hi', from: 'p9' }, 450);
  add(id(3), 'user', { text: 'go' }, 200); add(id(3), 'approval', { request: 'r', toolCall: { title: 'Write' }, options: [] }, 360); add(id(3), 'answered', { request: 'r', answer: { outcome: { outcome: 'cancelled' } } }, 370);
  add(id(4), 'user', { text: 'go' }, 200); add(id(4), 'update', { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'working' } }, 600);
  const raised = Object.fromEntries(chat.list().map((c) => [c.id, c.raised]));
  assert.deepEqual([raised[id(1)], raised[id(2)], raised[id(3)], raised[id(4)]], [300, 350, 360, null], 'a turn end, a question, an approval; output alone sets nothing');
  console.log('PASS raised: turn end, question and approval only (4 chats, claude and codex)');
});
