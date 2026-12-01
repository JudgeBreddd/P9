// #653: a Linux chat that starts without its memory-capped scope (no user session bus) tells the user once per daemon run,
// as its own event type, so the agent's notes and the tests that count P9 notes are untouched.
import test from 'node:test';
import assert from 'node:assert/strict';
import { start, call, pause, events } from './delegate-helpers.mjs';
import { hasUserBus } from '../apps/server/process-tree.mjs';
import { UNCAPPED } from '../apps/server/chat.mjs';

test('#653: a chat with no memory cap says so once, through a stop and a second start', { timeout: 120000, skip: process.platform !== 'linux' || hasUserBus() ? 'needs Linux with no user bus (the dev space)' : false }, async (t) => {
  const instance = await start(t);
  const of = async (id, type) => (await events(instance, id)).filter((e) => e.type === type);
  const ended = async (id, n) => { for (let i = 0; i < 300 && (await of(id, 'turn-end')).length < n; i += 1) await pause(100); assert.equal((await of(id, 'turn-end')).length, n, 'turn-end ' + n); };
  const id = (await call(instance, '/chat', 'POST', { provider: 'claude' })).body.conversation;
  await call(instance, `/chat/${id}/prompt`, 'POST', { text: 'hello' });
  await ended(id, 1);
  assert.equal((await call(instance, `/chat/${id}/stop`, 'POST')).status < 300, true, 'stopped');
  await call(instance, `/chat/${id}/prompt`, 'POST', { text: 'hello' });
  await ended(id, 2);
  const told = await of(id, 'uncapped');
  assert.deepEqual(told.map((e) => [e.data.from, e.data.text]), [['p9', UNCAPPED]], 'one warning across two starts');
  assert.equal((await of(id, 'note')).length, 0, 'not a note');
  console.log('PASS #653: one uncapped warning across two starts');
});
