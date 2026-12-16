// O304: the chat list's `said` is when the owner last wrote in a chat. A message an agent sent (a worker's task, a notice
// from P9) and the agent's own work do not count; the desktop's list orders by it (panel.mjs) and by raised, below.
import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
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
test('raised is the newest turn end, question, approval or turn-ending error; output and the other events do not set it', async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'p9-chat-raised-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const ledger = openLedger(path.join(dir, 'ledger.db')), db = ledger.db;
  const chat = createChat({ ledger, workspace: dir, adapterOverride: path.join(import.meta.dirname, 'fake-acp-agent.mjs'), instance: 'raised-' + process.pid, lifecycle: createLifecycle() });
  t.after(() => chat.shutdown());
  const id = (n) => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
  const add = (c, type, data, at) => db.prepare('INSERT INTO events (conversation, type, data, at) VALUES (?, ?, ?, ?)').run(c, type, JSON.stringify(data), at);
  for (const [n, provider] of [[1, 'claude'], [2, 'codex'], [3, 'claude'], [4, 'codex'], [5, 'claude'], [6, 'codex']]) db.prepare('INSERT INTO conversations (id, provider, title, state, created) VALUES (?, ?, ?, ?, ?)').run(id(n), provider, 'Chat ' + n, 'idle', 100);
  add(id(1), 'user', { text: 'go' }, 200); add(id(1), 'turn-end', { stopReason: 'end_turn' }, 300);
  add(id(1), 'update', { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'late' } }, 400); add(id(1), 'stopped', {}, 500);
  add(id(2), 'user', { text: 'go' }, 200); add(id(2), 'question', { request: 'q', message: 'Where?', form: null }, 350); add(id(2), 'note', { text: 'hi', from: 'p9' }, 450);
  add(id(3), 'user', { text: 'go' }, 200); add(id(3), 'approval', { request: 'r', toolCall: { title: 'Write' }, options: [] }, 360); add(id(3), 'answered', { request: 'r', answer: { outcome: { outcome: 'cancelled' } } }, 370);
  add(id(4), 'user', { text: 'go' }, 200); add(id(4), 'update', { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'working' } }, 600);
  add(id(5), 'user', { text: 'go' }, 200); add(id(5), 'error', { message: 'Usage limit reached', ends: true }, 380); // the turn died: it needs the user
  add(id(6), 'user', { text: 'go' }, 200); add(id(6), 'error', { message: 'A warning mid-turn' }, 390); // the turn goes on
  const raised = Object.fromEntries(chat.list().map((c) => [c.id, c.raised]));
  assert.deepEqual([1, 2, 3, 4, 5, 6].map((n) => raised[id(n)]), [300, 350, 360, null, 380, null], 'a turn end, a question, an approval, an error that ended the turn; output and an error mid-turn set nothing');
  console.log('PASS raised: turn end, question, approval and a turn-ending error only (6 chats, claude and codex)');
});

// A run nobody prompted (the agent woke on its own when a background task finished) that goes quiet has ended: it leaves
// an unprompted turn-end, so the list lifts the chat as for any turn end.
test('raised: a run the agent started on its own lifts the chat when it ends', { timeout: 120000 }, async (t) => {
  const instance = await start(t, { P9_UNPROMPTED_QUIET_MS: '1000' });
  const id = (await call(instance, '/chat', 'POST', { provider: 'claude' })).body.conversation;
  await call(instance, `/chat/${id}/prompt`, 'POST', { text: 'bg-run' });
  let ends = [];
  for (let i = 0; i < 150 && ends.length < 2; i += 1) { await pause(100); ends = (await events(instance, id)).filter((e) => e.type === 'turn-end'); }
  assert.ok((await events(instance, id)).some((e) => e.type === 'update' && e.data?.toolCallId === 'resume-1'), 'the agent woke on its own');
  assert.equal(ends.length, 2, 'the prompted turn ended, then the run it started on its own');
  assert.equal(ends[1].data.unprompted, true);
  assert.equal((await rows(instance)).find((c) => c.id === id).raised, ends[1].at, 'raised is the self-started run\'s end');
  console.log('PASS raised: a self-started run ends with a turn-end that lifts the chat (1 chat)');
});

// A self-started run ends once, whichever end comes first: unpromptedEnd is its one writer (in process, short timers).
async function inProcess(t, name, provider, quietMs = 1000) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'p9-' + name + '-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  Object.assign(process.env, { P9_TEST_HOME: dir, P9_UNPROMPTED_QUIET_MS: String(quietMs) });
  const chat = createChat({ ledger: openLedger(path.join(dir, 'ledger.db')), workspace: dir, adapterOverride: path.join(import.meta.dirname, 'fake-acp-agent.mjs'), instance: name + '-' + process.pid, lifecycle: createLifecycle() });
  delete process.env.P9_TEST_HOME; delete process.env.P9_UNPROMPTED_QUIET_MS;
  t.after(() => chat.shutdown());
  const id = (await chat.create({ provider })).conversation;
  const seen = [];
  let cursor = 0;
  const read = async () => { const page = await chat.events(cursor, 500); cursor = page.cursor; seen.push(...page.events.filter((e) => e.conversation === id)); return seen; };
  const until = async (match, what) => { for (const end = Date.now() + 20000; Date.now() < end; await pause(50)) if ((await read()).some(match)) return; assert.fail('timed out: ' + what); };
  return { chat, dir, id, seen, read, until };
}
const own = (seen) => seen.filter((e) => e.type === 'turn-end' && e.data.unprompted);

test('a self-started run ends once: a Codex turn of its own (a steer past the turn end) is not ended again by the quiet time', { timeout: 60000 }, async (t) => {
  const { chat, dir, id, seen, read, until } = await inProcess(t, 'ghost-once', 'codex');
  assert.equal((await chat.prompt(id, { text: 'tools 1' })).status, 202);
  await until((e) => e.type === 'update' && e.data?.sessionUpdate === 'tool_call' && e.data.status === 'in_progress', 'a tool is running');
  await writeFile(path.join(dir, 'steer-wait'), '1500'); // the steer reaches the agent after its turn ended: startedNewTurn
  assert.equal((await chat.prompt(id, { text: 'nudge' })).when, 'steer');
  await until((e) => e.type === 'update' && e.data?.content?.text === 'got:nudge', 'the agent took the steer as a turn of its own');
  await pause(13000); // past the 1 s quiet time and the 10 s ghost timer
  await read();
  assert.equal(own(seen).length, 1, 'the run Codex started on its own ended ' + own(seen).length + ' times');
  console.log('PASS ghost once: the Codex run of its own ended once');
});

test('a self-started run ends once: Stop on a marked Claude run ends it once, and the agent\'s closing tool result and end mark after the Stop start nothing', { timeout: 60000 }, async (t) => {
  const { chat, id, seen, read, until } = await inProcess(t, 'stop-marked-once', 'claude');
  assert.equal((await chat.prompt(id, { text: 'bg-marked-open' })).status, 202);
  await until((e) => e.type === 'update' && e.data?.content?.text === 'bg-marked-open working', 'the marked run is working');
  assert.equal((await chat.cancel(id)).status, 200);
  await until((e) => e.type === 'update' && e.data?.toolCallId === 'resume-1' && e.data.status === 'failed', 'the agent closed the stopped tool call');
  await pause(3000); // past the 1 s quiet time
  await read();
  assert.deepEqual(own(seen).map((e) => e.data.stopReason), ['cancelled'], 'the stopped run ended other than once, by the Stop');
  console.log('PASS stop once: the marked run ended once, cancelled');
});

test('a self-started run ends once: a Codex turn of its own with a silent command past 10 s ends after the command, not before', { timeout: 60000 }, async (t) => {
  const { chat, dir, id, seen, read, until } = await inProcess(t, 'ghost-tool', 'codex', 15000);
  assert.equal((await chat.prompt(id, { text: 'tools 1' })).status, 202);
  await until((e) => e.type === 'update' && e.data?.sessionUpdate === 'tool_call' && e.data.status === 'in_progress', 'a tool is running');
  await writeFile(path.join(dir, 'steer-wait'), '1500'); // the steer reaches the agent after its turn ended: startedNewTurn
  assert.equal((await chat.prompt(id, { text: 'ghost-tool' })).when, 'steer');
  await until((e) => e.type === 'update' && e.data?.toolCallId === 'ghost-1' && e.data.status === 'in_progress', 'the turn of its own runs a command');
  await until((e) => e.type === 'update' && e.data?.toolCallId === 'ghost-1' && e.data.status === 'completed', 'the command finished');
  const done = seen.find((e) => e.type === 'update' && e.data?.toolCallId === 'ghost-1' && e.data.status === 'completed');
  assert.equal(own(seen).filter((e) => e.cursor < done.cursor).length, 0, 'the run was ended while its command was still running');
  await pause(12000); // past the 10 s ghost timer after the last update, under the 15 s quiet time
  await read();
  assert.equal(own(seen).length, 1, 'the run Codex started on its own ended ' + own(seen).length + ' times');
  console.log('PASS ghost tool: the Codex run of its own ended once, after its command');
});

// archive_chat's busy check inside the real chat.stop: asked before each chat below id and before id; a chat it names is
// left as it is and the stop ends there, with the chats before it already stopped.
test('chat.stop with a busy check: a chat it names is not stopped, nor the chat above it', async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'p9-stop-busy-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const ledger = openLedger(path.join(dir, 'ledger.db')), db = ledger.db;
  const chat = createChat({ ledger, workspace: dir, adapterOverride: path.join(import.meta.dirname, 'fake-acp-agent.mjs'),
    instance: 'stop-busy-' + process.pid, lifecycle: createLifecycle() });
  t.after(() => chat.shutdown());
  const [top, c1, c2] = [1, 2, 3].map((n) => '00000000-0000-4000-8000-' + String(n).padStart(12, '0'));
  const add = db.prepare('INSERT INTO conversations (id, provider, title, state, created, parent) VALUES (?, ?, ?, ?, ?, ?)');
  for (const [id, parent] of [[top, null], [c1, top], [c2, top]]) add.run(id, 'claude', 'Chat', 'idle', Date.now(), parent);
  const state = (id) => db.prepare('SELECT state FROM conversations WHERE id = ?').get(id).state;
  const asked = [];
  const result = await chat.stop(top, {}, null, (id) => { asked.push(id); return id === c1 ? { error: 'chat-working', chat: id } : null; });
  assert.deepEqual(result, { status: 409, refused: { error: 'chat-working', chat: c1 } });
  assert.deepEqual(asked, [c2, c1], 'each chat below is asked about right before its stop, the newest first');
  assert.deepEqual([state(c2), state(c1), state(top)], ['stopped', 'idle', 'idle'], 'only the chat before the named one was stopped');
  assert.equal((await chat.stop(top)).status, 200, 'with no check, the same stop goes through');
  assert.deepEqual([state(c2), state(c1), state(top)], ['stopped', 'stopped', 'stopped']);
});
