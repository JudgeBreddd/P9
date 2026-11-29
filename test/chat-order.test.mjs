// O304: the chat list's `said` is when the owner last wrote in a chat. A message an agent sent (a worker's task, a notice
// from P9) and the agent's own work do not count; the desktop's list orders by it (panel.mjs), so only the owner moves a row.
import test from 'node:test';
import assert from 'node:assert/strict';
import { start, call, pause, events, rows, agent } from './delegate-helpers.mjs';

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
