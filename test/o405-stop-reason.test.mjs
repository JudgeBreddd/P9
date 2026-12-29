import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import * as acp from '@agentclientprotocol/sdk/unstable';
import { createChat } from '../apps/server/chat.mjs';
import { openLedger } from '../apps/server/ledger.mjs';
import { createLifecycle } from '../apps/server/lifecycle.mjs';
import { root } from './helpers.mjs';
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

// A stop the agent could not be told of. The writes to the agent are answered by the test: true reaches it, an Error does not.
async function stopSetup(t) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'p9-stop-')), ledger = openLedger(path.join(dir, 'ledger.db'));
  const chat = createChat({ ledger, workspace: dir, adapterOverride: path.join(root, 'test/fake-acp-agent.mjs'), instance: 'stop-' + path.basename(dir), lifecycle: createLifecycle() });
  t.after(() => chat.shutdown());
  let holder = acp.client({ name: 'x' }).connect({ readable: new ReadableStream(), writable: new WritableStream() }).agent;
  while (!Object.hasOwn(holder, 'notify')) holder = Object.getPrototypeOf(holder);
  const answers = [], notify = holder.notify;
  t.mock.method(holder, 'notify', async function (method, params) {
    if (method !== 'session/cancel' || !answers.length) return notify.call(this, method, params);
    const answer = await answers.shift();
    if (answer instanceof Error) throw answer;
    return notify.call(this, method, params);
  });
  const id = (await chat.create({ provider: 'claude' })).conversation, seen = [];
  let cursor = 0;
  const wait = async (check, what) => {
    for (const end = Date.now() + 20000; Date.now() < end;) {
      const page = await chat.events(cursor, 200);
      cursor = page.cursor; seen.push(...page.events);
      const hit = seen.find(check);
      if (hit) return hit;
    }
    assert.fail('timed out: ' + what + ' ' + JSON.stringify(seen.map((e) => e.type)));
  };
  const gating = () => seen.filter((e) => e.data?.content?.text === 'gating').length;
  const turn = async () => { const n = gating(); assert.equal((await chat.prompt(id, { text: 'gate' })).status, 202); await wait(() => gating() > n, 'the turn runs'); };
  const go = () => writeFile(path.join(dir, 'go'), '');
  const cutBy = () => JSON.parse(ledger.db.prepare('SELECT value FROM prefs WHERE key = ?').get('cut-by:' + id)?.value ?? 'null');
  return { chat, ledger, dir, id, seen, wait, turn, go, cutBy, answers, fail: () => new Error('EPIPE'), ends: () => seen.filter((e) => e.type === 'turn-end') };
}

test('a stop that did not reach the agent leaves the turn running: the next message goes in, for a Stop and for a send now', { timeout: 60000 }, async (t) => {
  for (const kind of ['stop', 'now']) {
    const s = await stopSetup(t);
    await s.turn();
    const first = await s.chat.prompt(s.id, { text: 'first', when: 'queue' });
    await s.chat.prompt(s.id, { text: 'second', when: 'queue' });
    s.answers.push(s.fail());
    if (kind === 'stop') await assert.rejects(s.chat.cancel(s.id, 'Lead', undefined, 'stop-chat'), /EPIPE/);
    else assert.deepEqual(await s.chat.unhold(s.id, { held: first.held, now: true }).then((r) => [r.status, r.error]), [502, 'cancel-failed']);
    assert.equal(s.chat.cutting(s.id), false, kind);
    assert.equal(s.cutBy(), null, kind + ': the next prompt would say it was cut');
    const next = await s.chat.prompt(s.id, { text: 'ordinary' });
    assert.equal(next.status, 202, kind + ': ' + JSON.stringify(next));
    await s.go();
    await s.wait((e) => e.type === 'user' && e.data.text.startsWith('first'), 'what waited went out, first in line');
    assert.ok(s.seen.some((e) => e.type === 'user' && e.data.text.includes('ordinary')), 'the ordinary message went in');
    assert.deepEqual([s.ends()[0].data.stopReason, s.ends()[0].data.reason], ['end_turn', undefined], kind);
    assert.ok(!s.seen.some((e) => e.type === 'unheld'), kind + ': a message was handed back');
  }
});

test('a second stop that did not reach the agent takes nothing from the one that did, before it or beside it', { timeout: 60000 }, async (t) => {
  for (const overlap of [false, true]) {
    const s = await stopSetup(t);
    await s.turn();
    const late = Promise.withResolvers();
    let failing;
    if (overlap) { s.answers.push(late.promise, true); failing = s.chat.cancel(s.id, 'Two', undefined, 'second'); failing.catch(() => {}); }
    assert.equal((await s.chat.cancel(s.id, 'One', undefined, 'first')).status, 200);
    if (!overlap) { s.answers.push(late.promise); failing = s.chat.cancel(s.id, 'Two', undefined, 'second'); failing.catch(() => {}); }
    late.resolve(s.fail());
    await assert.rejects(failing, /EPIPE/);
    assert.deepEqual([s.chat.cutting(s.id), s.cutBy()], [true, 'One']);
    assert.equal((await s.chat.prompt(s.id, { text: 'ordinary' })).error, 'turn-stopping');
    await s.go();
    assert.equal((await s.wait((e) => e.type === 'turn-end', 'the end')).data.reason, 'first');
  }
});

test('a Stop that did not reach the agent leaves a send now that did: the turn is cut for it, and a message is not told that P9 is stopping', { timeout: 60000 }, async (t) => {
  const s = await stopSetup(t);
  await s.turn();
  const held = await s.chat.prompt(s.id, { text: 'waits', when: 'queue' }), sendNow = Promise.withResolvers();
  s.answers.push(sendNow.promise, s.fail());
  const now = s.chat.unhold(s.id, { held: held.held, now: true });
  await assert.rejects(s.chat.cancel(s.id, undefined, undefined, 'stop-button'), /EPIPE/);
  sendNow.resolve(true);
  assert.equal((await now).status, 200);
  assert.equal(s.chat.cutting(s.id), true);
  assert.equal((await s.chat.prompt(s.id, { text: 'ordinary' })).error, 'turn-running');
  await s.go();
  assert.equal((await s.wait((e) => e.type === 'turn-end', 'the end')).data.reason, 'send-now');
});

test('a stop that did not reach the agent puts back the line on an earlier cut that still waited', { timeout: 60000 }, async (t) => {
  const s = await stopSetup(t), old = { by: 'Old', earlier: true };
  await s.turn();
  s.ledger.db.prepare('INSERT INTO prefs (key, value) VALUES (?, ?)').run('cut-by:' + s.id, JSON.stringify(old));
  s.answers.push(s.fail());
  await assert.rejects(s.chat.cancel(s.id, 'One', undefined, 'first'), /EPIPE/);
  assert.deepEqual(s.cutBy(), old);
  await s.go();
  await s.wait((e) => e.type === 'turn-end', 'the end');
});

test('a stop that fails after its turn has ended takes nothing from the next turn\'s own stop', { timeout: 60000 }, async (t) => {
  const s = await stopSetup(t);
  await s.turn();
  const late = Promise.withResolvers();
  s.answers.push(late.promise, true);
  const failing = s.chat.cancel(s.id, 'Two', undefined, 'late');
  failing.catch(() => {});
  await s.go();
  await s.wait((e) => e.type === 'turn-end', 'the first end');
  await rm(path.join(s.dir, 'go'));
  await s.turn();
  assert.equal((await s.chat.cancel(s.id, 'One', undefined, 'own')).status, 200);
  late.resolve(s.fail());
  await assert.rejects(failing, /EPIPE/);
  assert.deepEqual([s.chat.cutting(s.id), s.cutBy()], [true, 'One']);
  assert.equal((await s.chat.prompt(s.id, { text: 'ordinary' })).error, 'turn-stopping');
  await s.go();
  await s.wait(() => s.ends().length === 2, 'the second end');
  assert.equal(s.ends()[1].data.reason, 'own');
});

// A worker whose start waits in its last check of the parent, until checked is resolved.
async function startingWorker(t) {
  const s = await stopSetup(t), made = await s.chat.create({ provider: 'claude' }, undefined, { parent: s.id, key: 'kid' }), worker = made.conversation;
  assert.ok(worker, JSON.stringify(made));
  await writeFile(path.join(s.dir, 'log-prompts'), '');
  let started = false;
  const checking = Promise.withResolvers(), checked = Promise.withResolvers(), parent = s.chat.actionParent;
  t.mock.method(s.chat, 'actionParent', async (...args) => {
    if (started) { checking.resolve(); await checked.promise; }
    return parent(...args);
  });
  const sent = await s.chat.prompt(worker, { text: 'gate', mode: 'Plan' });
  started = true; // the start now takes its snapshot of the folder, and checks the parent once more after it
  assert.equal(sent.status, 202, JSON.stringify(sent));
  await checking.promise;
  const unsent = async () => assert.ok(!existsSync(path.join(s.dir, 'prompts.log')), 'the agent got ' + (await readFile(path.join(s.dir, 'prompts.log'), 'utf8').catch(() => '')));
  return { ...s, worker, checked, unsent };
}

test('a Stop while a worker\'s start still checks its parent sends no prompt, also when the agent could not be told', { timeout: 60000 }, async (t) => {
  for (const reached of [true, false]) {
    const s = await startingWorker(t);
    if (!reached) s.answers.push(s.fail());
    const stop = await s.chat.cancel(s.worker, undefined, undefined, 'stop-button').catch((error) => error.message);
    assert.deepEqual(stop, reached ? { status: 200, ok: true } : 'EPIPE');
    assert.equal(s.chat.cutting(s.worker), true);
    s.checked.resolve();
    const end = await s.wait((e) => e.conversation === s.worker && e.type === 'turn-end', 'the start ends');
    assert.deepEqual([end.data.stopReason, end.data.reason], ['cancelled', 'stop-button']);
    await s.unsent();
  }
});

test('a worker\'s chat closed while its start still checks its parent hands the message back', { timeout: 60000 }, async (t) => {
  const s = await startingWorker(t), closed = s.chat.stop(s.worker);
  s.checked.resolve();
  await closed;
  const back = await s.wait((e) => e.conversation === s.worker && e.type === 'unheld', 'the message is handed back');
  assert.deepEqual([back.data.text, back.data.why], ['gate', 'stopped']);
  await s.unsent();
});
