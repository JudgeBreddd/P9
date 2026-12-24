import test from 'node:test';
import assert from 'node:assert/strict';
import { start, call, until, events } from './delegate-helpers.mjs';
import { chatRoutes } from '../apps/desktop/chat-routes.mjs';
import { escapeDoes, ESC_FRESH, msSince, stamp } from '../apps/web/src/composer.mjs';
import { recalled } from '../apps/web/src/next/prompt-recall.mjs';
import { stopSaid } from '../apps/web/src/helpers.mjs';

// P9 stopped running turns with nobody pressing Stop, and the ledger could not say which client sent the cancel. Every
// client cancel now names what sent it, and the daemon writes that on the turn's end.
const ID = '00000000-0000-4000-8000-0000000000a5';
const ended = async (instance, chat) => (await events(instance, chat)).filter((e) => e.type === 'turn-end' && e.data.stopReason === 'cancelled');

test('O405: a cancel reason lands on its turn-end, a cancel with none says unnamed, a bad one is refused', { timeout: 120000 }, async (t) => {
  const instance = await start(t);
  for (const provider of ['claude', 'codex']) {
    const make = async (title) => (await call(instance, '/chat', 'POST', { provider, title })).body.conversation;
    const [named, bare] = [await make('Named stop'), await make('Bare stop')];
    for (const chat of [named, bare]) {
      assert.equal((await call(instance, `/chat/${chat}/prompt`, 'POST', { text: 'slow' })).status, 202);
      await until(instance, (e) => e.conversation === chat && e.type === 'update' && e.data.content?.text?.startsWith('working'));
    }
    assert.equal((await call(instance, `/chat/${named}/cancel`, 'POST', { reason: 'Not A Reason!' })).status, 400, provider + ': a reason that is not a short name was taken');
    assert.equal((await call(instance, `/chat/${named}/cancel`, 'POST', { reason: 'escape-key' })).status, 200);
    assert.equal((await call(instance, `/chat/${bare}/cancel`, 'POST')).status, 200, provider + ': an old client with no body could not stop');
    for (const [chat, reason] of [[named, 'escape-key'], [bare, 'unnamed']]) {
      await until(instance, (e) => e.conversation === chat && e.type === 'turn-end');
      assert.deepEqual((await ended(instance, chat)).map((e) => e.data.reason), [reason], provider + ': the turn-end does not say what stopped it');
    }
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

test('O405: Escape stops after a recent act, asks again after none, and leaves a composition or popup alone', () => {
  const fresh = { popup: false, idle: 500 }, key = { isComposing: false };
  assert.equal(escapeDoes(key, fresh), 'stop', 'a meant Escape did not stop');
  assert.equal(escapeDoes(key, { ...fresh, idle: ESC_FRESH + 1 }), 'again', 'Escape with no recent key or pointer press did not ask again');
  assert.equal(escapeDoes(key, { ...fresh, idle: msSince(null) }), 'again', 'Escape with no act in this window did not ask again');
  assert.equal(escapeDoes({ isComposing: true }, fresh), 'pass', 'Escape while composing was taken from the input method');
  assert.equal(escapeDoes(key, { ...fresh, popup: true }), 'pass', 'Escape with a popup open was taken from the popup');
});

test('O405: the end-of-turn line says what stopped the turn in words, never the raw reason', () => {
  assert.equal(stopSaid({ stopReason: 'cancelled', reason: 'escape-key' }, ': '), 'Stopped by Escape.');
  assert.equal(stopSaid({ stopReason: 'cancelled', reason: 'phone-stop' }, ' · '), 'Stopped from the phone.');
  assert.equal(stopSaid({ stopReason: 'cancelled', reason: 'unnamed' }, ': '), 'Turn ended: cancelled');
  assert.equal(stopSaid({ stopReason: 'cancelled', reason: 'toString' }, ': '), 'Turn ended: cancelled');
  assert.equal(stopSaid({ stopReason: 'max_tokens' }, ' · '), 'Turn ended · max_tokens');
});

test('Up and Down in the box: the prompt brought back stays found when Show earlier puts older prompts in front or a new one is sent', () => {
  const [zero, one, two, three, four] = ['zero', 'one', 'two', 'three', 'four'].map(text => ({ text }));
  const sent = [two, three];
  assert.equal(recalled(sent, '', null), 2, 'an empty box starts past the newest');
  assert.equal(recalled(sent, 'two', two), 0, 'on the prompt brought back');
  assert.equal(recalled([zero, one, ...sent], 'two', two), 2, 'older prompts in front: still on it');
  assert.equal(recalled([...sent, four], 'two', two), 0, 'a queued message sent meanwhile: still on it');
  assert.equal(recalled(sent, 'my own words', two), -1, 'other words in the box: no recall');
});

test('O612: the time since a moment holds through a wall clock set back, and counts time asleep', (t) => {
  const wall = Date.now.bind(Date), steady = performance.now.bind(performance);
  let wallAhead = 0, steadyAhead = 0;
  t.mock.method(Date, 'now', () => wall() + wallAhead);
  t.mock.method(performance, 'now', () => steady() + steadyAhead);
  const at = stamp();
  steadyAhead = 5000; wallAhead = -10000;
  assert.ok(msSince(at) >= 5000, 'a wall clock set back made the moment recent again');
  steadyAhead = 0; wallAhead = 5000; // asleep: the monotonic clock stood still
  assert.ok(msSince(at) >= 5000, 'time asleep did not count');
});
