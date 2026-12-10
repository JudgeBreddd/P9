import test from 'node:test';
import assert from 'node:assert/strict';
import { start, call, until, events } from './delegate-helpers.mjs';
import { chatRoutes } from '../apps/desktop/chat-routes.mjs';
import { escapeMeant, ESC_FRESH } from '../apps/web/src/composer.mjs';

// P9 stopped running turns with nobody pressing Stop, and the ledger could not say which client sent the cancel. Every
// client cancel now names what sent it, and the daemon writes that on the turn's end.
const ID = '00000000-0000-4000-8000-0000000000a5';
const ended = async (instance, chat) => (await events(instance, chat)).filter((e) => e.type === 'turn-end' && e.data.stopReason === 'cancelled');

test('O405: a cancel reason lands on its turn-end, a cancel with none says unnamed, a bad one is refused', { timeout: 120000 }, async (t) => {
  const instance = await start(t);
  const make = async (title) => (await call(instance, '/chat', 'POST', { provider: 'claude', title })).body.conversation;
  const [named, bare] = [await make('Named stop'), await make('Bare stop')];
  for (const chat of [named, bare]) {
    assert.equal((await call(instance, `/chat/${chat}/prompt`, 'POST', { text: 'slow' })).status, 202);
    await until(instance, (e) => e.conversation === chat && e.type === 'update' && e.data.content?.text?.startsWith('working'));
  }
  assert.equal((await call(instance, `/chat/${named}/cancel`, 'POST', { reason: 'Not A Reason!' })).status, 400, 'a reason that is not a short name was taken');
  assert.equal((await call(instance, `/chat/${named}/cancel`, 'POST', { reason: 'escape-key' })).status, 200);
  assert.equal((await call(instance, `/chat/${bare}/cancel`, 'POST')).status, 200, 'an old client with no body could not stop');
  for (const [chat, reason] of [[named, 'escape-key'], [bare, 'unnamed']]) {
    await until(instance, (e) => e.conversation === chat && e.type === 'turn-end');
    assert.deepEqual((await ended(instance, chat)).map((e) => e.data.reason), [reason], 'the turn-end does not say what stopped it');
  }
});

test('O405: a stop on a run nobody prompted writes its reason too', { timeout: 120000 }, async (t) => {
  const instance = await start(t);
  const chat = (await call(instance, '/chat', 'POST', { provider: 'claude', title: 'Unprompted stop' })).body.conversation;
  assert.equal((await call(instance, `/chat/${chat}/prompt`, 'POST', { text: 'background quiet' })).status, 202);
  await until(instance, (e) => e.conversation === chat && e.type === 'update' && e.data.toolCallId === 'bg-2');
  assert.equal((await call(instance, `/chat/${chat}/cancel`, 'POST', { reason: 'phone-stop' })).status, 200);
  assert.deepEqual((await ended(instance, chat)).filter((e) => e.data.unprompted).map((e) => e.data.reason), ['phone-stop']);
});

test('O405: the window route passes a cancel reason on and refuses a bad one', () => {
  const { cancel } = chatRoutes([]);
  assert.deepEqual(cancel({ id: ID, reason: 'stop-button' }), ['POST', `/chat/${ID}/cancel`, { reason: 'stop-button' }]);
  assert.deepEqual(cancel({ id: ID }), ['POST', `/chat/${ID}/cancel`, {}]);
  assert.equal(cancel({ id: ID, reason: 'x'.repeat(41) }), false);
  assert.equal(cancel({ id: ID, reason: 7 }), false);
});

test('O405: Escape cancels only with focus, a recent act, no composition and no popup', () => {
  const now = 100000, meant = { focused: true, popup: false, acted: now - 500, now }, key = { isComposing: false };
  assert.equal(escapeMeant(key, meant), true, 'a meant Escape did not cancel');
  assert.equal(escapeMeant(key, { ...meant, acted: now - ESC_FRESH - 1 }), false, 'Escape with no recent key or pointer press cancelled');
  assert.equal(escapeMeant(key, { ...meant, acted: 0 }), false, 'Escape with no act in this window cancelled');
  assert.equal(escapeMeant({ isComposing: true }, meant), false, 'Escape while composing cancelled');
  assert.equal(escapeMeant(key, { ...meant, focused: false }), false, 'Escape with the window not focused cancelled');
  assert.equal(escapeMeant(key, { ...meant, popup: true }), false, 'Escape with a popup open cancelled');
});
