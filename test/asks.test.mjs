// Asks (asks.mjs): ask_user and withdraw_ask, the /asks routes, delivery of an answer to the chat that asked, the switch.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createAsks } from '../apps/server/asks.mjs';
import { start, call, until, agent, events } from './delegate-helpers.mjs';

const said = (instance, chat, words) => until(instance, (e) => e.conversation === chat && e.data?.content?.text?.includes(words));

test('ask_user: off refuses, on returns at once; withdraw only by the asker; an answer starts a turn in an idle chat; answered twice is ask-closed', { timeout: 120000 }, async (t) => {
  const instance = await start(t);
  const a = await agent(t, instance), b = await agent(t, instance);
  assert.equal((await a.tool('ask_user', { question: 'Which colour?' })).error, 'asks-off');
  assert.deepEqual((await call(instance, '/asks')).body, { on: false, asks: [] }, 'off stores nothing');
  assert.deepEqual((await call(instance, '/asks/setting', 'POST', { on: 'yes' })).status, 400);
  assert.deepEqual((await call(instance, '/asks/setting', 'POST', { on: true })).body, { on: true });

  assert.equal((await a.tool('ask_user', { question: '   ' })).error, 'request-refused');
  assert.equal((await a.tool('ask_user', { question: 'Q', options: [] })).error, 'request-refused');
  const began = Date.now();
  const asked = await a.tool('ask_user', { question: 'Which colour?', recommended: 'Blue', options: ['Blue', 'Red'], why: 'It sets the theme.' });
  assert.ok(asked.askId && Date.now() - began < 5000, JSON.stringify(asked));
  const pushed = (await until(instance, (e) => e.type === 'ask' && e.data.id === asked.askId)).hit;
  assert.equal(pushed.conversation, a.conversation);
  assert.equal(pushed.data.state, 'open');
  const listed = (await call(instance, '/asks?chat=' + a.conversation)).body.asks;
  assert.equal(listed.length, 1);
  assert.deepEqual(listed[0].options, ['Blue', 'Red']);
  assert.ok(listed[0].title && listed[0].age >= 0 && listed[0].folder !== undefined, JSON.stringify(listed[0]));

  assert.equal((await b.tool('withdraw_ask', { askId: asked.askId })).error, 'not-your-ask');
  assert.equal((await call(instance, `/asks/${asked.askId}/answer`, 'POST', { text: 'Red', via: 'email' })).status, 400);
  const answered = await call(instance, `/asks/${asked.askId}/answer`, 'POST', { text: 'Red', via: 'widget:Inbox' });
  assert.equal(answered.status, 200, JSON.stringify(answered.body));
  assert.deepEqual(answered.body.delivered, { chat: a.conversation });
  assert.equal(answered.body.ask.state, 'answered');
  await said(instance, a.conversation, 'echo:Answer to your Ask: Which colour?\n\nRed\n\n(answered from Inbox)');
  assert.equal((await call(instance, `/asks/${asked.askId}/answer`, 'POST', { text: 'Blue', via: 'list' })).body.error, 'ask-closed');
  assert.equal((await a.tool('withdraw_ask', { askId: asked.askId })).error, 'ask-closed');
  assert.equal((await call(instance, '/asks/nope/answer', 'POST', { text: 'x', via: 'list' })).status, 404);

  const later = await a.tool('ask_user', { question: 'Still needed?' });
  assert.equal((await a.tool('withdraw_ask', { askId: later.askId })).ask.state, 'withdrawn');
  const dismissed = await a.tool('ask_user', { question: 'Dismiss me' });
  const gone = await call(instance, `/asks/${dismissed.askId}/withdraw`, 'POST', {});
  assert.equal(gone.body.ask.withdrawnBy, 'user');
  await until(instance, (e) => e.conversation === a.conversation && ['user', 'note'].includes(e.type) && e.data?.text?.includes('dismissed your Ask without answering it: Dismiss me'));
  assert.deepEqual((await call(instance, '/asks')).body.asks, [], 'answered and withdrawn are not open');
  assert.equal((await call(instance, '/asks?state=all')).body.asks.length, 3);
});

test('an answer steers into a working chat, and opens a new chat in the folder, in the asker\'s mode, when the asker is archived', { timeout: 120000 }, async (t) => {
  const instance = await start(t);
  await call(instance, '/asks/setting', 'POST', { on: true });
  const a = await agent(t, instance);
  await call(instance, `/chat/${a.conversation}/prompt`, 'POST', { text: 'mode', mode: 'Plan' });
  await said(instance, a.conversation, 'mode:plan');
  const first = await a.tool('ask_user', { question: 'First?' }), second = await a.tool('ask_user', { question: 'Second?' });
  await call(instance, `/chat/${a.conversation}/prompt`, 'POST', { text: 'cwd' });
  const reply = (await said(instance, a.conversation, 'cwd:')).hit.data.content.text, folder = reply.slice(reply.indexOf('/'));
  await call(instance, `/chat/${a.conversation}/prompt`, 'POST', { text: 'gate' });
  await said(instance, a.conversation, 'gating');
  const answered = await call(instance, `/asks/${first.askId}/answer`, 'POST', { text: 'Yes', via: 'chat' });
  assert.equal(answered.status, 200, 'answered while the turn runs: ' + JSON.stringify(answered.body));
  fs.writeFileSync(path.join(folder, 'go'), '');
  await said(instance, a.conversation, 'Answer to your Ask: First?\n\nYes');
  for (let i = 0; i < 50 && (await call(instance, `/chat/${a.conversation}/archive`, 'POST', { archived: true })).status !== 200; i++) // refused while its turn still runs
    await new Promise((r) => setTimeout(r, 200));

  const moved = await call(instance, `/asks/${second.askId}/answer`, 'POST', { text: 'None of these', via: 'list' });
  assert.equal(moved.status, 200, JSON.stringify(moved.body));
  assert.equal(moved.body.delivered.opened, true);
  assert.notEqual(moved.body.delivered.chat, a.conversation);
  const hit = (await said(instance, moved.body.delivered.chat, 'Answer to your Ask: Second?\n\nNone of these')).hit;
  assert.match(hit.data.content.text, new RegExp('carries on the work of chat ' + a.conversation));
  assert.ok((await events(instance, moved.body.delivered.chat)).some((e) => e.type === 'ask' && e.data.id === second.askId && e.data.state === 'answered'),
    'the archived asker\'s update goes on the new chat');
  await call(instance, `/chat/${moved.body.delivered.chat}/prompt`, 'POST', { text: 'mode', when: 'queue' });
  await said(instance, moved.body.delivered.chat, 'mode:plan');
});

test('an answer waits behind an approval the agent waits on, declining nothing; a stopped chat resumes with one', { timeout: 120000 }, async (t) => {
  const instance = await start(t);
  await call(instance, '/asks/setting', 'POST', { on: true });
  const a = await agent(t, instance);
  const first = await a.tool('ask_user', { question: 'First?' }), second = await a.tool('ask_user', { question: 'Second?' });
  await call(instance, `/chat/${a.conversation}/prompt`, 'POST', { text: 'permission' });
  const { hit: approval, cursor } = await until(instance, (e) => e.conversation === a.conversation && e.type === 'approval');
  assert.equal((await call(instance, `/asks/${first.askId}/answer`, 'POST', { text: 'Yes', via: 'list' })).status, 200);
  await new Promise((r) => setTimeout(r, 1000));
  assert.ok(!(await events(instance, a.conversation)).some((e) => e.cursor > cursor && e.type === 'answered'), 'the approval is still pending');
  assert.equal((await call(instance, `/chat/${a.conversation}/answer`, 'POST', { request: approval.data.request, answer: { optionId: 'allow' } })).status, 200);
  await said(instance, a.conversation, 'permission:allow');
  await said(instance, a.conversation, 'echo:Answer to your Ask: First?\n\nYes');

  for (let i = 0; i < 50 && (await call(instance, `/chat/${a.conversation}/stop`, 'POST')).status !== 200; i++) await new Promise((r) => setTimeout(r, 200));
  const stopped = await call(instance, `/asks/${second.askId}/answer`, 'POST', { text: 'No', via: 'list' });
  assert.deepEqual(stopped.body.delivered, { chat: a.conversation }, JSON.stringify(stopped.body));
  await said(instance, a.conversation, 'echo:Answer to your Ask: Second?\n\nNo');
});

// The store alone, on a clock it is handed: the open limit and the pruning of closed Asks after 7 days.
test('asks store: at most 10 open per chat; answered and withdrawn are pruned after 7 days, open ones stay', async () => {
  let clock = Date.parse('2026-01-01T00:00:00Z');
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE prefs (key TEXT PRIMARY KEY, value TEXT)');
  const pushed = [], sent = [];
  const chat = { db, info: (id) => (id === 'c1' ? { id, provider: 'claude', folder: '/w', title: 'One', state: 'idle' } : null), list: () => [{ id: 'c1', archived: false }],
    prompt: async (id, body) => { sent.push([id, body.text]); return { status: 202 }; }, note: async () => ({}), askChanged: (id, ask) => pushed.push([id, ask.state]) };
  const asks = createAsks({ chat, now: () => clock });
  asks.setOn(true);
  const ids = [];
  for (let i = 0; i < 10; i++) ids.push(asks.ask('c1', { question: 'Q' + i }).askId);
  assert.equal(asks.ask('c1', { question: 'one more' }).error, 'asks-full');
  assert.equal(asks.ask('c1', { question: 'Q', options: ['x'.repeat(121)] }).error, 'request-refused');
  assert.equal(asks.ask('c1', { question: 'Q', options: Array(7).fill('x') }).error, 'request-refused');
  assert.equal(asks.ask('c1', { question: 'x'.repeat(501) }).error, 'request-refused');
  assert.equal(asks.ask('c1', { question: 'Q', why: 'x'.repeat(501) }).error, 'request-refused');
  assert.equal((await asks.answer(ids[0], { text: 'A', via: 'list' })).ask.state, 'answered');
  assert.deepEqual(sent, [['c1', 'Answer to your Ask: Q0\n\nA']]);
  asks.withdraw(ids[1], 'agent', 'c1');
  clock += 7 * 24 * 60 * 60_000 - 1;
  assert.equal(asks.list({ all: true }).asks.length, 10, 'kept for 7 days');
  clock += 2;
  const left = asks.list({ all: true }).asks;
  assert.equal(left.length, 8);
  assert.ok(left.every((x) => x.state === 'open'));
  assert.deepEqual(pushed.at(-1), ['c1', 'withdrawn']);
  asks.setOn(false);
  assert.equal(asks.list().asks.length, 8, 'turned off: the Asks already open stay listed and answerable');
});

test('asks store: a failed delivery opens the Ask again and says so; meanwhile a second answer is ask-delivering; a chat it opened is used again', async () => {
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE prefs (key TEXT PRIMARY KEY, value TEXT)');
  let alive = true, fail = null, made = 0;
  const pushed = [], sent = [];
  const info = (id) => (id === 'c1' ? { id, provider: 'claude', folder: '/w', title: 'One', state: 'idle', mode: 'Plan', asks: [], archived: !alive } : id === 'n1' && made ? { id, state: 'idle', archived: false } : null);
  const chat = { db, info, note: async () => ({}), askChanged: (id, ask) => pushed.push([id, ask.state]),
    create: async () => { made += 1; return { status: 201, conversation: 'n1' }; },
    prompt: async (id, body) => { sent.push([id, body]); return fail ? fail : { status: 202 }; } };
  const asks = createAsks({ chat });
  asks.setOn(true);
  const { askId } = asks.ask('c1', { question: 'Q' });
  let release;
  fail = new Promise((r) => { release = r; });
  const pending = asks.answer(askId, { text: 'A', via: 'list' });
  assert.equal((await asks.answer(askId, { text: 'B', via: 'list' })).error, 'ask-delivering');
  assert.equal(asks.withdraw(askId, 'agent', 'c1').error, 'ask-delivering');
  release({ status: 500, error: 'agent-failed' });
  assert.equal((await pending).error, 'agent-failed');
  assert.deepEqual(pushed.at(-1), ['c1', 'open'], 'every window is told it is open again');
  assert.equal(asks.list().asks[0].state, 'open');

  alive = false; fail = { status: 500, error: 'agent-failed' };
  assert.equal((await asks.answer(askId, { text: 'B', via: 'list' })).error, 'agent-failed');
  fail = null;
  const done = await asks.answer(askId, { text: 'C', via: 'list' });
  assert.deepEqual(done.delivered, { chat: 'n1', opened: true });
  assert.equal(made, 1, 'the chat opened for the failed delivery is used again');
  assert.equal(sent.at(-1)[1].mode, 'Plan');
  assert.deepEqual(pushed.slice(-2), [['c1', 'answered'], ['n1', 'answered']], 'the archived asker and the new chat both end answered');
});

test('asks store: a P9 restart in the middle of a delivery opens the Ask again and pushes that to open windows', () => {
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE prefs (key TEXT PRIMARY KEY, value TEXT)');
  const pushed = [];
  const chat = { db, info: (id) => (id === 'c1' ? { id, provider: 'claude', folder: '/w', title: 'One', state: 'idle' } : null), note: async () => ({}),
    askChanged: (id, ask) => pushed.push([id, ask.id, ask.state]), prompt: async () => ({ status: 202 }) };
  const first = createAsks({ chat });
  first.setOn(true);
  const { askId } = first.ask('c1', { question: 'Q' });
  db.prepare("UPDATE asks SET state = 'delivering', answer = 'A' WHERE id = ?").run(askId);
  pushed.length = 0;
  const again = createAsks({ chat });
  assert.deepEqual(pushed, [['c1', askId, 'open']]);
  assert.equal(again.list().asks[0].state, 'open');
});
