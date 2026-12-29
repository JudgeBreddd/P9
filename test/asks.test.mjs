// Asks (asks.mjs): ask_user and withdraw_ask, the /asks routes, delivery of an answer to the chat that asked, the switch.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createAsks } from '../apps/server/asks.mjs';
import { start, call, until, agent, connect, events, pause, rows } from './delegate-helpers.mjs';
import { ledgerPath } from './helpers.mjs';
import { authority, stillAuthorized } from '../apps/server/authority.mjs';

const said = (instance, chat, words) => until(instance, (e) => e.conversation === chat && e.data?.content?.text?.includes(words));

test('ask_user: off refuses, on returns at once; withdraw only by the asker; an answer starts a turn in an idle chat; answered twice is ask-closed', { timeout: 120000 }, async (t) => {
  const instance = await start(t);
  const a = await agent(t, instance), b = await agent(t, instance);
  assert.equal((await a.tool('ask_user', { question: 'Which colour?' })).error, 'asks-off');
  assert.deepEqual((await call(instance, '/asks')).body, { on: false, asks: [] }, 'off stores nothing');
  assert.deepEqual((await call(instance, '/asks/setting', 'POST', { on: 'yes' })).status, 400);
  assert.deepEqual((await call(instance, '/asks/setting', 'POST', { on: true })).body, { on: true });

  assert.equal((await a.tool('ask_user', { question: '   ', ifNoAnswer: 'wait' })).error, 'request-refused');
  assert.equal((await a.tool('ask_user', { question: 'Q', options: [], ifNoAnswer: 'wait' })).error, 'request-refused');
  const began = Date.now();
  const asked = await a.tool('ask_user', { question: 'Which colour?', recommended: 'Blue', options: ['Blue', 'Red'], why: 'It sets the theme.', ifNoAnswer: 'wait' });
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

  const later = await a.tool('ask_user', { question: 'Still needed?', ifNoAnswer: 'wait' });
  assert.equal((await a.tool('withdraw_ask', { askId: later.askId })).ask.state, 'withdrawn');
  const dismissed = await a.tool('ask_user', { question: 'Dismiss me', ifNoAnswer: 'wait' });
  const gone = await call(instance, `/asks/${dismissed.askId}/withdraw`, 'POST', {});
  assert.equal(gone.body.ask.withdrawnBy, 'user');
  await said(instance, a.conversation, 'dismissed your Ask without answering it: Dismiss me');
  assert.deepEqual((await call(instance, '/asks')).body.asks, [], 'answered and withdrawn are not open');
  assert.equal((await call(instance, '/asks?state=all')).body.asks.length, 3);
});

test('an answer steers into a working chat, and opens a new chat in the folder, in the asker\'s mode, when the asker, a chat the user started, is archived', { timeout: 120000 }, async (t) => {
  const instance = await start(t);
  await call(instance, '/asks/setting', 'POST', { on: true });
  const a = await agent(t, instance);
  await call(instance, `/chat/${a.conversation}/prompt`, 'POST', { text: 'mode', mode: 'Plan' });
  await said(instance, a.conversation, 'mode:plan');
  const first = await a.tool('ask_user', { question: 'First?', ifNoAnswer: 'wait' }), second = await a.tool('ask_user', { question: 'Second?', ifNoAnswer: 'wait' });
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

// A worker's Asks go with it. Nobody is left to need the answer once it is archived; only stopped, it may still need it.
test('a worker archived withdraws its open Ask, and one only stopped keeps it; a chat above it, at any depth, withdraws its Ask and no other chat does', { timeout: 180000 }, async (t) => {
  const instance = await start(t);
  await call(instance, '/asks/setting', 'POST', { on: true });
  const lead = await agent(t, instance, { mode: 'Auto' }), other = await agent(t, instance);
  const worker = async (by, key) => { const { cursor } = (await call(instance, '/chat/events?after=0')).body, made = await by.tool('open_chat', { text: 'mcp', key, title: key });
    assert.ok(made.chat, JSON.stringify(made)); const w = await connect(t, instance, made.chat, cursor); await by.done(made.chat); return w; };
  const asks = async (w, question) => { const got = await w.tool('ask_user', { question, ifNoAnswer: 'wait' }); assert.ok(got.askId, JSON.stringify(got)); return got.askId; };
  const ask = async (id) => (await call(instance, '/asks?state=all')).body.asks.find((a) => a.id === id);
  // An archive answers before its Asks are closed: it waits for the chat's settle macro first.
  const gone = async (id) => { for (let i = 0; i < 100 && (await ask(id)).state === 'open'; i += 1) await pause(50); return ask(id); };
  const told = async (id, question) => (await events(instance, id)).some((e) => ['user', 'note'].includes(e.type) && e.data?.text?.includes('withdrew your Ask') && e.data.text.includes(question));
  const w1 = await worker(lead, 'w1'), deep = await worker(w1, 'deep'), w2 = await worker(lead, 'w2');

  // Its lead, and the chat above its lead, withdraw a worker's Ask; the worker is told. Any other chat may not, its worker included.
  const near = await asks(w1, 'Near?'), far = await asks(deep, 'Far?'), leads = await asks(lead, 'The lead asks?');
  assert.equal((await other.tool('withdraw_ask', { askId: near })).error, 'not-your-ask', 'a chat in the same project');
  assert.equal((await w2.tool('withdraw_ask', { askId: near })).error, 'not-your-ask', 'a worker beside it');
  assert.equal((await w1.tool('withdraw_ask', { askId: leads })).error, 'not-your-ask', 'a worker, its lead\'s Ask');
  assert.equal((await lead.tool('withdraw_ask', { askId: near })).ask?.state, 'withdrawn');
  assert.equal((await lead.tool('withdraw_ask', { askId: far })).ask?.state, 'withdrawn');
  assert.ok(await told(w1.conversation, 'Near?') && await told(deep.conversation, 'Far?'), 'the asker was not told');
  assert.equal((await ask(leads)).state, 'open');

  // Stopped, by its lead or the user: the Ask stays, and its answer reaches the worker.
  const kept = await asks(w2, 'Still a real question?');
  assert.equal((await call(instance, `/chat/${w2.conversation}/stop`, 'POST')).status, 200);
  assert.equal((await rows(instance)).find((c) => c.id === w2.conversation).state, 'stopped');
  assert.equal((await ask(kept)).state, 'open', 'a stopped worker lost its Ask');
  assert.deepEqual((await call(instance, `/asks/${kept}/answer`, 'POST', { text: 'Yes', via: 'list' })).body.delivered, { chat: w2.conversation });

  // Archived, by the user or by a chat above it: the Ask goes.
  const last = await asks(deep, 'Which one, deep?'), mine = await asks(w1, 'Which one, near?');
  assert.equal((await call(instance, `/chat/${deep.conversation}/archive`, 'POST', { archived: true })).status, 200);
  assert.deepEqual([(await gone(last)).state, (await ask(last)).withdrawnBy, (await ask(mine)).state], ['withdrawn', 'p9', 'open']);
  let shut; // its own worker's agent is still ending for a moment
  for (let i = 0; i < 100 && (!shut || shut.error === 'chat-not-settled'); i += 1) { if (shut) await pause(100); shut = await lead.tool('archive_chat', { chat: w1.conversation }); }
  assert.ok(!shut.error, JSON.stringify(shut));
  assert.deepEqual([(await gone(mine)).state, (await ask(leads)).state], ['withdrawn', 'open']);
  console.log('PASS O625: archived withdraws, stopped keeps, a chat above withdraws');
});

// What a lead needs for that: the Ask's id where it looks its workers up, and to hear which questions an archive took off
// the list. Bringing the worker back brings them back. Under the agent lock it touches its own Asks only.
test('a lead finds a worker\'s open Ask in list_chats and withdraws it, not under the agent lock; an archive names the Asks it withdrew, and bringing the worker back opens them again', { timeout: 120000 }, async (t) => {
  const instance = await start(t);
  await call(instance, '/asks/setting', 'POST', { on: true });
  const project = (await call(instance, '/projects', 'POST', { name: 'Asks', work: { kind: 'new', parent: '', name: 'asks' } })).body.project.id;
  const lead = await agent(t, instance, { project, mode: 'Auto' }), other = await agent(t, instance, { project }), { chat } = await lead.tool('open_chat', { text: 'mcp', key: 'w' });
  const w = await connect(t, instance, chat, lead.cursor);
  await lead.done(chat);
  const listed = async (by) => (await by.tool('list_chats')).chats.find((c) => c.id === chat).asks;
  const open = async () => (await call(instance, '/asks')).body.asks.map((a) => a.question);
  const none = async () => { for (let i = 0; i < 100 && (await open()).length; i += 1) await pause(50); return open(); }; // closed just after the archive answers
  const settled = async (args) => { let got; for (let i = 0; i < 100 && (!got || got.error === 'chat-not-settled'); i += 1) { if (got) await pause(100); got = await lead.tool(...args); } assert.ok(!got.error, JSON.stringify(got)); return got; };
  assert.equal(await listed(lead), undefined);
  for (const question of ['No longer needed?', 'Which one?']) assert.ok((await w.tool('ask_user', { question, ifNoAnswer: 'wait' })).askId);

  const [first, second] = await listed(lead);
  assert.deepEqual([first.question, second.question], ['No longer needed?', 'Which one?']);
  assert.equal(await listed(other), undefined, 'a chat that did not start it sees its Asks');
  const own = await lead.tool('ask_user', { question: 'The lead asks?', ifNoAnswer: 'wait' });
  await call(instance, '/agent-lock', 'POST', { on: true });
  assert.equal((await lead.tool('withdraw_ask', { askId: first.id })).error, 'agent-lock-on');
  assert.equal((await lead.tool('withdraw_ask', { askId: own.askId })).ask?.state, 'withdrawn', 'its own');
  await call(instance, '/agent-lock', 'POST', { on: false });
  assert.equal((await lead.tool('withdraw_ask', { askId: first.id })).ask?.state, 'withdrawn');

  // The user archives it and presses Undo: only what the archive closed is open again.
  assert.equal((await call(instance, `/chat/${chat}/archive`, 'POST', { archived: true })).status, 200);
  assert.deepEqual(await none(), []);
  assert.equal((await call(instance, `/chat/${chat}/archive`, 'POST', { archived: false })).status, 200);
  assert.deepEqual(await open(), ['Which one?']);
  // Its lead, with both tools.
  const withdrawn = [{ id: second.id, chat, question: 'Which one?' }];
  assert.deepEqual((await settled(['archive_chat', { chat }])).withdrawn, withdrawn);
  assert.deepEqual(await none(), []);
  assert.equal((await settled(['archive_chat', { chat, archived: false }])).withdrawn, undefined);
  assert.deepEqual(await open(), ['Which one?']);
  assert.deepEqual((await settled(['stop_chat', { chat, close: true }])).withdrawn, withdrawn);
  assert.deepEqual(await none(), []);
  console.log('PASS O625: a lead finds, withdraws and hears of a worker\'s Asks; unarchive opens them again');
});

// Undo long after the Ask was made: its agent does not go on at once, the user gets the whole time again.
test('asks store: a chat brought back opens the Asks its archive closed, their time started over; one the agent went on from and a held one too, P9\'s own question and one withdrawn before not', async (t) => {
  const w = choosing(); t.after(() => w.asks.stop());
  const ask = (question, held) => w.asks.ask('c1', { question, recommended: 'Yes', ifNoAnswer: { minutes: 5 } }, undefined, held).askId;
  const timed = ask('Timed'), chose = ask('Chose'), held = ask('Held', true), before = ask('Before');
  w.asks.chose('c1', { askId: chose, choice: 'No' });
  w.asks.withdraw(before, 'agent', 'c1');
  const own = w.asks.raise('c1', { question: 'Go on?', options: ['Yes'], act: { kind: 'none' } });
  w.asks.closeAll('c1', w.clock);
  assert.deepEqual(w.asks.list().asks, []);
  w.clock += 60 * 60_000;
  const alerts = []; w.asks.opened((r) => alerts.push(r.id));
  w.asks.reopen('c1');
  assert.deepEqual(alerts, [held], 'only the held one, which the user has not seen, sends its alert');
  await new Promise((r) => setTimeout(r, 50));
  assert.deepEqual(w.sent, [], 'the timer ran at once');
  const due = { choice: 'Yes', at: new Date(w.clock + 5 * 60_000).toISOString() };
  assert.deepEqual([w.one(timed).ifNoAnswer, w.one(held).ifNoAnswer, w.one(chose).ifNoAnswer, w.one(chose).chose.choice], [due, due, undefined, 'No']);
  assert.deepEqual([timed, chose, held, before, own].map((id) => w.one(id).state), ['open', 'open', 'open', 'withdrawn', 'withdrawn']);
  assert.equal(w.one(timed).withdrawnBy, undefined);
});

// The user can go on writing to a worker they archived. What it asks then is a new question, and P9 runs the archive's
// hooks again at that turn's end.
test('a worker the user writes to after archiving it keeps the Ask it makes then', { timeout: 60000 }, async (t) => {
  const instance = await start(t);
  await call(instance, '/asks/setting', 'POST', { on: true });
  const db = new DatabaseSync(ledgerPath(instance), { timeout: 5000 }); t.after(() => db.close());
  const lead = await agent(t, instance, { mode: 'Auto' }), { chat } = await lead.tool('open_chat', { text: 'mcp', key: 'w' });
  const w = await connect(t, instance, chat, lead.cursor);
  await lead.done(chat);
  const { askId } = await w.tool('ask_user', { question: 'Asked after?', ifNoAnswer: 'wait' });
  const state = () => db.prepare('SELECT state FROM asks WHERE id = ?').get(askId).state;
  assert.equal((await call(instance, `/chat/${chat}/archive`, 'POST', { archived: true })).status, 200);
  for (let i = 0; i < 100 && state() === 'open'; i += 1) await pause(50); // closed just after the archive answers
  assert.equal(state(), 'withdrawn');
  // The archive ended its agent, and this test's tool connection with it: the row stands for the Ask of its next turn.
  db.prepare("UPDATE asks SET state = 'open', closed = NULL, withdrawnBy = NULL, at = ? WHERE id = ?").run(Date.now() + 1, askId);
  const { cursor } = (await call(instance, '/chat/events?after=0')).body;
  assert.equal((await call(instance, `/chat/${chat}/prompt`, 'POST', { text: 'hello' })).status < 300, true);
  await until(instance, (e) => e.conversation === chat && e.type === 'turn-end', cursor);
  await pause(500); // the hooks run just after the turn's end
  assert.equal((await rows(instance)).find((c) => c.id === chat).archived, true);
  assert.equal(state(), 'open');
});

test('an answer waits behind an approval the agent waits on, declining nothing; a stopped chat resumes with one', { timeout: 120000 }, async (t) => {
  const instance = await start(t);
  await call(instance, '/asks/setting', 'POST', { on: true });
  const a = await agent(t, instance);
  const first = await a.tool('ask_user', { question: 'First?', ifNoAnswer: 'wait' }), second = await a.tool('ask_user', { question: 'Second?', ifNoAnswer: 'wait' });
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
  const asks = createAsks({ chat, now: () => clock, leads: (caller) => caller === 'c0' });
  asks.setOn(true);
  const ids = [];
  for (let i = 0; i < 10; i++) ids.push(asks.ask('c1', { question: 'Q' + i, ifNoAnswer: 'wait' }).askId);
  assert.equal(asks.ask('c1', { question: 'one more', ifNoAnswer: 'wait' }).error, 'asks-full');
  assert.equal(asks.ask('c1', { question: 'Q', options: ['x'.repeat(121)], ifNoAnswer: 'wait' }).error, 'request-refused');
  assert.equal(asks.ask('c1', { question: 'Q', options: Array(7).fill('x'), ifNoAnswer: 'wait' }).error, 'request-refused');
  assert.equal(asks.ask('c1', { question: 'x'.repeat(501), ifNoAnswer: 'wait' }).error, 'request-refused');
  assert.equal(asks.ask('c1', { question: 'Q', why: 'x'.repeat(501), ifNoAnswer: 'wait' }).error, 'request-refused');
  assert.equal((await asks.answer(ids[0], { text: 'A', via: 'list' })).ask.state, 'answered');
  assert.deepEqual(sent, [['c1', 'Answer to your Ask: Q0\n\nA\n\nIf you already went another way, say so before you redo anything.']]);
  asks.withdraw(ids[1], 'agent', 'c1');
  // P9's own question stays the user's, from the chat it is about and from one above it.
  const raised = asks.raise('c1', { question: 'Go on?', options: ['Yes', 'No'], act: { kind: 'none' } });
  for (const caller of ['c1', 'c0']) assert.equal(asks.withdraw(raised, 'agent', caller).error, 'not-your-ask');
  assert.equal(asks.withdraw(raised, 'user').ask.state, 'withdrawn');
  clock += 7 * 24 * 60 * 60_000 - 1;
  assert.equal(asks.list({ all: true }).asks.length, 11, 'kept for 7 days');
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
  const { askId } = asks.ask('c1', { question: 'Q', ifNoAnswer: 'wait' });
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
  const { askId } = first.ask('c1', { question: 'Q', ifNoAnswer: 'wait' });
  db.prepare("UPDATE asks SET state = 'delivering', answer = 'A' WHERE id = ?").run(askId);
  pushed.length = 0;
  const again = createAsks({ chat });
  assert.deepEqual(pushed, [['c1', askId, 'open']]);
  assert.equal(again.list().asks[0].state, 'open');
});

// The agent's choice. A chat that records what it is sent; the clock is the test's, and a new store on the same
// database is a restart: its timer fires at once for an Ask past its time.
function choosing(over = {}) {
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE prefs (key TEXT PRIMARY KEY, value TEXT)');
  const w = { clock: Date.parse('2026-01-01T00:00:00Z'), sent: [], pushed: [], fail: null, at: { state: 'idle', archived: false, asks: [] }, asleep: null, wake: null, db, asks: null };
  const chat = { db, info: (id) => (id === 'c1' ? { id, provider: 'claude', folder: '/w', title: 'One', ...w.at } : null), note: async () => ({}), create: async () => ({ status: 201, conversation: 'n1' }),
    prompt: async (id, body, _, by) => { w.sent.push({ id, by: by ?? 'user', ...body }); return w.fail ?? { status: 202 }; }, askChanged: (id, ask) => w.pushed.push(ask), ...over };
  w.restart = () => { w.asks?.stop(); w.asks = createAsks({ chat, now: () => w.clock, asleep: () => w.asleep, wake: () => w.wake }); w.asks.setOn(true); };
  w.one = (id) => w.asks.list({ all: true }).asks.find((x) => x.id === id);
  w.later = async (minutes, done) => { w.clock += minutes * 60_000; w.restart(); for (let i = 0; i < 100 && !done(); i++) await new Promise((r) => setTimeout(r, 10)); assert.ok(done(), 'the timer did not do it: ' + JSON.stringify(w.sent)); };
  w.restart();
  return w;
}

test('asks store: ifNoAnswer is required; its choice defaults to the recommended answer or the ticked options, its time to 10 minutes', (t) => {
  const w = choosing(); t.after(() => w.asks.stop());
  const refused = (args) => assert.equal(w.asks.ask('c1', { question: 'Q', ...args }).error, 'request-refused', JSON.stringify(args));
  refused({}); refused({ ifNoAnswer: 'go' }); refused({ ifNoAnswer: [] }); refused({ ifNoAnswer: {} }); // no choice, and nothing recommended
  refused({ recommended: 'Blue', ifNoAnswer: { minutes: 0 } }); refused({ recommended: 'Blue', ifNoAnswer: { minutes: 1.5 } }); refused({ recommended: 'Blue', ifNoAnswer: { minutes: 10_081 } });
  refused({ recommended: 'Blue', ifNoAnswer: { choice: 'x'.repeat(801) } });
  const none = (args) => w.one(w.asks.ask('c1', { question: 'Q', ...args }).askId).ifNoAnswer;
  assert.deepEqual(none({ recommended: 'Blue', ifNoAnswer: {} }), { choice: 'Blue', at: '2026-01-01T00:10:00.000Z' });
  assert.deepEqual(none({ options: ['a', 'b', 'c'], pick: 'some', ticked: ['a', 'c'], ifNoAnswer: { minutes: 60 } }), { choice: 'a\nc', at: '2026-01-01T01:00:00.000Z' });
  assert.equal(none({ recommended: 'Blue', ifNoAnswer: 'wait' }), undefined);
});

test('asks store: with no answer, across a restart, P9 records the choice and tells the agent once; the Ask stays open; Keep it redoes nothing, another answer says change it', async (t) => {
  const w = choosing(); t.after(() => w.asks.stop());
  const make = () => w.asks.ask('c1', { question: 'Which colour?', recommended: 'Blue', options: ['Blue', 'Red'], ifNoAnswer: { minutes: 10 } }).askId;
  const kept = make(), changed = make(), waits = w.asks.ask('c1', { question: 'Delete it?', recommended: 'Yes', ifNoAnswer: 'wait' }).askId;
  w.clock += 9 * 60_000; w.restart();
  await new Promise((r) => setTimeout(r, 50));
  assert.deepEqual(w.sent, [], 'told before its time');
  await w.later(1, () => w.sent.length === 2 && w.one(changed).chose);
  assert.ok(w.sent.every((x) => x.id === 'c1' && x.by === 'p9' && !x.when), 'P9\'s own message, never the user\'s');
  assert.match(w.sent[0].text, /^\[p9\] No answer yet to your Ask: Which colour\?\n\nGo on with: Blue\n\n.*not the user's answer or approval\./);
  for (const id of [kept, changed]) assert.deepEqual([w.one(id).state, w.one(id).chose, w.one(id).ifNoAnswer], ['open', { choice: 'Blue', by: 'timer', at: '2026-01-01T00:10:00.000Z' }, undefined]);
  assert.equal(w.one(kept).agent, 'Claude');
  assert.equal(w.one(waits).chose, undefined, 'an Ask set to wait timed out');
  assert.equal(w.pushed.at(-1).chose.choice, 'Blue', 'every window is told');
  w.clock += 60 * 60_000; w.restart();
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(w.sent.length, 2, 'told again after a later restart');

  w.sent.length = 0;
  await w.asks.answer(kept, { text: 'Blue', via: 'chat' });
  await w.asks.answer(changed, { text: 'Red', via: 'chat' });
  await w.asks.answer(waits, { text: 'No', via: 'chat' });
  assert.deepEqual(w.sent.map((x) => x.text), ['Answer to your Ask: Which colour?\n\nThe user kept your choice: Blue\n\nNothing needs redoing.',
    'Answer to your Ask: Which colour?\n\nThe user picked: Red\n\nYou went with: Blue\n\nChange it, as a follow-up fix.',
    'Answer to your Ask: Delete it?\n\nNo\n\nIf you already went another way, say so before you redo anything.']);
  assert.ok(w.sent.every((x) => x.by === 'user'));
});

test('asks store: P9\'s timer message steers a running turn and never waits in a queue: behind an approval, or refused, it is tried a minute later; an agent it cannot reach has made no choice, and is told a minute later', async (t) => {
  const w = choosing(); t.after(() => w.asks.stop());
  const make = () => w.asks.ask('c1', { question: 'Q', recommended: 'Blue', ifNoAnswer: { minutes: 1 } }).askId;
  let id = make();
  w.at.state = 'turn';
  await w.later(1, () => w.one(id).chose);
  assert.equal(w.sent.at(-1).when, 'steer');
  const due = () => w.db.prepare('SELECT due FROM asks WHERE id = ?').get(id).due;
  const notYet = async (why) => { const { length } = w.sent, shown = w.pushed.length;
    await w.later(1, () => due() === w.clock + 60_000);
    await new Promise((r) => setTimeout(r, 20));
    assert.deepEqual([w.one(id).chose, w.pushed.length], [undefined, shown], why);
    return w.sent.slice(length); };
  id = make(); w.at.asks = [{}];
  assert.deepEqual(await notYet('an approval is open'), [], 'sent behind an approval');
  // No turn it can join (an agent without steering): refused, never queued.
  w.at.asks = []; w.fail = { status: 409, error: 'turn-running' };
  assert.deepEqual((await notYet('refused')).map((x) => x.when), ['steer']);
  w.fail = null;
  await w.later(1, () => w.one(id).chose && due() === null);
  // No place for it (agent lock, paused sprint, worker limit): later. A place it held is given back.
  id = make(); w.wake = { error: 'agent-lock-on' };
  assert.deepEqual(await notYet('the lock is on'), []);
  let released = 0; w.wake = { release: () => { released += 1; } };
  await w.later(1, () => w.one(id).chose && due() === null);
  assert.equal(released, 1); w.wake = null;
  id = make(); w.at = { state: 'idle', archived: false, asks: [] }; w.fail = { status: 500, error: 'agent-failed' };
  const before = w.sent.length;
  await w.later(1, () => w.sent.length > before);
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(w.one(id).chose, undefined, 'the Ask says the agent went on, and it was never told');
  assert.ok(w.one(id).ifNoAnswer, 'and it is not tried again');
  w.fail = null;
  await w.later(1, () => w.one(id).chose && !w.db.prepare('SELECT due FROM asks WHERE id = ?').get(id).due);
  // Paused by a closing sprint: later. Nobody left to go on: the timer goes and the Ask waits for the user.
  id = make(); w.asleep = { again: true };
  const quiet = w.sent.length;
  await w.later(1, () => Date.parse(w.one(id).ifNoAnswer?.at) === w.clock + 60_000);
  w.asleep = null; w.at.archived = true;
  await w.later(1, () => !w.one(id).ifNoAnswer);
  assert.deepEqual([w.sent.length, w.one(id).state, w.one(id).chose], [quiet, 'open', undefined]);
});

const dismissal = (q) => `[p9] The user dismissed your Ask without answering it: ${q}\n\nThat is not an answer: not a yes and not a no, and none will come. Do nothing that needed a yes; go on with the rest.`;
test('asks store: a dismissed Ask is no answer: its timer never fires, a permissions list stays as it was, and its agent is told once, in no turn when it already went on or P9 may start none', async (t) => {
  const remarks = [], w = choosing({ remark: async (id, text) => { remarks.push(text); return { status: 202 }; } });
  t.after(() => w.asks.stop());
  const settled = () => new Promise((r) => setTimeout(r, 20));
  const make = (question) => w.asks.ask('c1', { question, recommended: 'Yes', ifNoAnswer: { minutes: 10 } }).askId;
  const dismiss = async (id) => { w.sent.length = remarks.length = 0; const out = w.asks.withdraw(id, 'user'); await settled(); return { ...out, sent: w.sent.map(({ by, text }) => [by, text]), remarks: [...remarks] }; };
  const waits = make('Merge it?'), out = await dismiss(waits);
  assert.equal(out.ask.answer, undefined, 'dismissing stores no answer');
  assert.deepEqual([out.sent, out.remarks], [[['p9', dismissal('Merge it?')]], []], 'an agent that may have stopped to wait is told in a turn from P9');
  assert.equal(w.asks.withdraw(waits, 'user').error, 'ask-closed', 'a second press');
  assert.equal((await w.asks.answer(waits, { text: 'Yes', via: 'list' })).error, 'ask-closed');
  // Told with no turn: one that went on with its choice, and each hold the timer keeps too.
  const quiet = async (why, set, before = () => {}) => { const id = make(why); before(id); const was = { at: w.at, asleep: w.asleep, wake: w.wake, fail: w.fail }; set(); const got = await dismiss(id); Object.assign(w, was); return got; };
  for (const [why, set, before] of [['went on', () => {}, (id) => w.asks.chose('c1', { askId: id, choice: 'Yes' })],
    ['an approval is open', () => { w.at = { ...w.at, asks: [{}] }; }], ['its sprint closed', () => { w.asleep = { error: 'sprint-closed' }; }],
    ['agent lock, paused sprint, usage limit, worker limit', () => { w.wake = { error: 'agent-lock-on' }; }], ['archived', () => { w.at = { ...w.at, archived: true }; }]]) {
    const got = await quiet(why, set, before);
    assert.deepEqual([got.sent, got.remarks], [[], [dismissal(why)]], why);
  }
  const refused = await quiet('refused', () => { w.fail = { status: 409, error: 'folder-unavailable' }; });
  assert.deepEqual([refused.sent.length, refused.remarks], [1, [dismissal('refused')]], 'a refused message is kept for the next one');

  const list = (options) => w.asks.ask('c1', { question: 'Which?', options, ifNoAnswer: 'wait' }, 'p1').askId;
  await w.asks.answer(list(['Push', 'Install']), { text: 'Push', via: 'list' });
  w.asks.withdraw(list(['Push', 'Install']), 'user');
  assert.deepEqual(w.asks.perms('p1'), ['Push'], 'nothing allowed, nothing taken away');

  await settled(); w.sent.length = 0; w.clock += 60 * 60_000; w.restart();
  await new Promise((r) => setTimeout(r, 50));
  assert.deepEqual(w.sent, [], 'no timer goes on with a choice for a dismissed Ask');
});

test('asks store: a timer armed by a phone\'s request still runs once that phone is signed out', async (t) => {
  const got = [], w = choosing({ prompt: async (id, body) => { stillAuthorized(); got.push(body.text); return { status: 202 }; } }); t.after(() => w.asks.stop());
  const id = w.asks.ask('c1', { question: 'Q', recommended: 'Blue', ifNoAnswer: { minutes: 1 } }).askId;
  let signedIn = true;
  w.clock += 60_000;
  authority.run(() => signedIn, () => w.asks.ask('c1', { question: 'Arms it', ifNoAnswer: { choice: 'x' } }));
  signedIn = false;
  for (let i = 0; i < 100 && !got.length; i++) await new Promise((r) => setTimeout(r, 10));
  assert.equal(got.length, 1, 'the phone\'s sign-out stopped P9\'s timer');
  assert.equal(w.one(id).chose.choice, 'Blue');
});

test('asks store: chose_ask is the asker\'s alone and stops the timer; a permissions list never times out nor is chosen on; a held Ask\'s time starts when the user sees it', async (t) => {
  const w = choosing(); t.after(() => w.asks.stop());
  assert.equal(w.asks.unanswered('c1'), false);
  const id = w.asks.ask('c1', { question: 'Q', recommended: 'Blue', ifNoAnswer: { minutes: 1 } }).askId;
  assert.equal(w.asks.unanswered('c1'), true);
  assert.equal(w.asks.chose('c2', { askId: id, choice: 'Red' }).error, 'not-your-ask');
  assert.equal(w.asks.chose('c1', { askId: 'nope', choice: 'Red' }).error, 'ask-not-found');
  assert.equal(w.asks.chose('c1', { askId: id, choice: ' ' }).error, 'request-refused');
  assert.deepEqual(w.asks.chose('c1', { askId: id, choice: 'Red', why: 'It reads better.' }).ask.chose, { choice: 'Red', why: 'It reads better.', by: 'agent', at: '2026-01-01T00:00:00.000Z' });
  assert.equal(w.asks.unanswered('c1'), false, 'the agent went on: nothing waits for the user before it can');
  const list = w.asks.ask('c1', { question: 'Allow?', options: ['Run tests'], ifNoAnswer: { choice: 'Run tests', minutes: 1 } }, 'p1').askId;
  assert.equal(w.asks.chose('c1', { askId: list, choice: 'Run tests' }).error, 'request-refused');
  const held = w.asks.ask('c1', { question: 'Held', recommended: 'Yes', ifNoAnswer: { minutes: 5 } }, undefined, true).askId;
  w.clock += 60 * 60_000; w.restart();
  await new Promise((r) => setTimeout(r, 50));
  assert.deepEqual(w.sent, [], 'a timer ran on a chosen, a permissions or a held Ask');
  w.asks.release(held);
  assert.deepEqual(w.one(held).ifNoAnswer, { choice: 'Yes', at: new Date(w.clock + 5 * 60_000).toISOString() });
  assert.equal((await w.asks.answer(list, { text: 'Run tests', via: 'list' })).ask.state, 'answered');
  assert.equal(w.sent.at(-1).text, 'Answer to your Ask: Allow?\n\nRun tests');
  await w.asks.answer(id, { text: 'Red', via: 'capcom' });
  assert.match(w.sent.at(-1).text, /Capcom kept your choice: Red\n\n\(answered by your Capcom chat, not the user\)\n\nNothing needs redoing\./);
  assert.equal(w.asks.chose('c1', { askId: id, choice: 'Blue' }).error, 'ask-closed');
});

test('ask_user: with no answer P9 starts the agent\'s turn with its choice; chose_ask by another chat is refused; Keep it reaches the agent', { timeout: 120000 }, async (t) => {
  const instance = await start(t);
  await call(instance, '/asks/setting', 'POST', { on: true });
  const a = await agent(t, instance), b = await agent(t, instance);
  assert.equal((await a.tool('ask_user', { question: 'Which colour?', recommended: 'Blue' })).error, 'request-refused');
  const { askId } = await a.tool('ask_user', { question: 'Which colour?', recommended: 'Blue', options: ['Blue', 'Red'], ifNoAnswer: { minutes: 10 } });
  assert.equal((await b.tool('chose_ask', { askId, choice: 'Red' })).error, 'not-your-ask');
  // Its time is up: due is set back in the database, and the next Ask arms the timer again.
  const db = new DatabaseSync(ledgerPath(instance), { timeout: 5000 });
  try { db.prepare('UPDATE asks SET due = 1 WHERE id = ?').run(askId); } finally { db.close(); }
  const own = await a.tool('ask_user', { question: 'Which size?', ifNoAnswer: { choice: 'Small' } });
  await said(instance, a.conversation, 'echo:[p9] No answer yet to your Ask: Which colour?\n\nGo on with: Blue');
  await until(instance, (e) => e.type === 'ask' && e.data.id === askId && e.data.state === 'open' && e.data.chose?.choice === 'Blue');
  assert.equal((await a.tool('chose_ask', { askId: own.askId, choice: 'Large', why: 'It fits.' })).ask.chose.why, 'It fits.');
  assert.equal((await call(instance, `/asks/${askId}/answer`, 'POST', { text: 'Blue', via: 'list' })).status, 200);
  await said(instance, a.conversation, 'The user kept your choice: Blue\n\nNothing needs redoing.');
  assert.equal((await call(instance, `/asks/${own.askId}/answer`, 'POST', { text: 'Medium', via: 'list' })).status, 200);
  await said(instance, a.conversation, 'The user picked: Medium\n\nYou went with: Large\n\nChange it, as a follow-up fix.');
});

test('an Ask\'s timer leaves a chat the user stopped stopped: the Ask waits; once the user writes there again, the next timer runs', { timeout: 120000 }, async (t) => {
  const instance = await start(t);
  await call(instance, '/asks/setting', 'POST', { on: true });
  const a = await agent(t, instance), b = await agent(t, instance);
  const due = async (id) => {
    const db = new DatabaseSync(ledgerPath(instance), { timeout: 5000 });
    try { db.prepare('UPDATE asks SET due = 1 WHERE id = ?').run(id); } finally { db.close(); }
    await b.tool('ask_user', { question: 'Arms the timer', recommended: 'Yes', ifNoAnswer: {} });
  };
  const ask = async (question) => (await a.tool('ask_user', { question, recommended: 'Blue', ifNoAnswer: {} })).askId;
  const left = async (id) => {
    await due(id);
    await until(instance, (e) => e.type === 'ask' && e.data.id === id && e.data.state === 'open' && !e.data.ifNoAnswer && !e.data.chose);
    assert.equal((await events(instance, a.conversation)).some((e) => e.data?.content?.text?.includes('No answer yet')), false, 'it was not started again');
  };
  const first = await ask('Which colour?');
  await call(instance, `/chat/${a.conversation}/prompt`, 'POST', { text: 'slow' });
  await until(instance, (e) => e.conversation === a.conversation && e.type === 'user' && e.data.text === 'slow');
  assert.equal((await call(instance, `/chat/${a.conversation}/cancel`, 'POST', {})).status, 200);
  await until(instance, (e) => e.conversation === a.conversation && e.type === 'turn-end' && e.data.stopReason === 'cancelled');
  await left(first);
  const closed = await ask('Which font?'), later = await ask('Which size?');
  assert.equal((await call(instance, `/chat/${a.conversation}/stop`, 'POST', {})).status, 200);
  await left(closed);
  await call(instance, `/chat/${a.conversation}/prompt`, 'POST', { text: 'go on' });
  await said(instance, a.conversation, 'echo:go on');
  await due(later);
  await said(instance, a.conversation, 'echo:[p9] No answer yet to your Ask: Which size?');
});

// Each test sets an Ask's time back in the database and has another chat ask one, which arms the timer. next: when P9
// tries that Ask again (null: it does not).
async function timing(t, env, mode) {
  const instance = await start(t, env);
  await call(instance, '/asks/setting', 'POST', { on: true });
  const db = new DatabaseSync(ledgerPath(instance), { timeout: 5000 }); t.after(() => db.close());
  const a = await agent(t, instance, { mode }), b = await agent(t, instance);
  const next = (id) => db.prepare('SELECT due FROM asks WHERE id = ?').get(id).due;
  const due = async (id) => { db.prepare('UPDATE asks SET due = 1 WHERE id = ?').run(id);
    const armed = await b.tool('ask_user', { question: 'Arms the timer', recommended: 'Yes', ifNoAnswer: {} });
    await b.tool('withdraw_ask', { askId: armed.askId }); };
  const later = async (id) => { await due(id); for (let i = 0; i < 100 && next(id) === 1; i++) await new Promise((r) => setTimeout(r, 50)); assert.ok(next(id) > Date.now(), 'not left for a minute later: ' + next(id)); };
  const told = async (chat, question) => (await events(instance, chat)).filter((e) => e.type === 'user' && e.data.text?.includes('No answer yet to your Ask: ' + question)).length;
  const idleStop = async (chat) => { // unused for 3 h, so the idle stop takes it
    db.prepare('UPDATE events SET at = at - 10800000 WHERE conversation = ?').run(chat); db.prepare('UPDATE conversations SET created = created - 10800000 WHERE id = ?').run(chat);
    await call(instance, '/idle-stop', 'POST', { minutes: 61 });
    await until(instance, (e) => e.conversation === chat && e.type === 'stopped' && e.data.by === 'idle'); };
  return { instance, db, a, b, due, later, told, idleStop };
}

test('an Ask\'s timer waits while an approval is open; the user\'s answer then is the only word the agent gets', { timeout: 120000 }, async (t) => {
  const { instance, a, later, told } = await timing(t);
  const { askId } = await a.tool('ask_user', { question: 'Which colour?', recommended: 'Blue', options: ['Blue', 'Red'], ifNoAnswer: {} });
  await call(instance, `/chat/${a.conversation}/prompt`, 'POST', { text: 'permission' });
  const { hit } = await until(instance, (e) => e.conversation === a.conversation && e.type === 'approval');
  await later(askId);
  assert.equal((await call(instance, '/asks')).body.asks.find((x) => x.id === askId).chose, undefined, 'the Ask says it went on, and the agent was not told');
  assert.equal((await call(instance, `/chat/${a.conversation}/answer`, 'POST', { request: hit.data.request, answer: { optionId: 'allow' } })).status, 200);
  assert.equal((await call(instance, `/asks/${askId}/answer`, 'POST', { text: 'Red', via: 'list' })).status, 200);
  await said(instance, a.conversation, 'Answer to your Ask: Which colour?\n\nRed');
  await new Promise((r) => setTimeout(r, 1500));
  assert.equal(await told(a.conversation, 'Which colour?'), 0, 'told to go on with its choice after the user had answered');
});

test('an Ask\'s timer tells a stopped chat that fails to start once, not every minute; the Ask then waits for the user', { timeout: 120000 }, async (t) => {
  const { instance, db, a, due, later, told, idleStop } = await timing(t);
  const { askId } = await a.tool('ask_user', { question: 'Which colour?', recommended: 'Blue', ifNoAnswer: {} });
  await a.done(a.conversation).catch(() => {});
  await idleStop(a.conversation);
  db.prepare("UPDATE conversations SET session = 'gone' WHERE id = ?").run(a.conversation); // its agent refuses the resume
  await later(askId);
  await until(instance, (e) => e.conversation === a.conversation && e.type === 'stopped' && e.data.by !== 'idle');
  await due(askId);
  const next = () => db.prepare('SELECT due FROM asks WHERE id = ?').get(askId).due;
  for (let i = 0; i < 100 && next() === 1; i++) await new Promise((r) => setTimeout(r, 50));
  assert.equal(next(), null, 'it tries again every minute');
  assert.equal(await told(a.conversation, 'Which colour?'), 1);
  const ask = (await call(instance, '/asks')).body.asks.find((x) => x.id === askId);
  assert.equal(ask.chose, undefined, 'the Ask says it went on, and the agent never started');
});

test('an Ask\'s timer starts no worker in a paused sprint or past the worker limit; it tries again and goes once there is room', { timeout: 120000 }, async (t) => {
  const { instance, a, due, later, told, idleStop } = await timing(t, { P9_MAX_CHILDREN: '1' }, 'Auto');
  const { chat } = await a.tool('open_chat', { text: 'mcp', key: 'w' }), w = await connect(t, instance, chat);
  await a.done(chat);
  const { askId } = await w.tool('ask_user', { question: 'Which colour?', recommended: 'Blue', ifNoAnswer: {} });
  assert.deepEqual(await a.tool('pause_sprint'), { paused: true });
  await later(askId);
  assert.equal((await events(instance, chat)).some((e) => e.type === 'held'), false, 'kept for Resume, where the user\'s own answer would pass it');
  assert.equal((await a.tool('resume_sprint')).sent, 0);
  await idleStop(chat);
  const other = await a.tool('open_chat', { text: 'hello', key: 'other' });
  await a.done(other.chat);
  await later(askId);
  assert.equal(await told(chat, 'Which colour?'), 0, 'a stopped worker was started past the limit');
  assert.deepEqual((await a.tool('stop_chat', { chat: other.chat, close: true })).archived, [other.chat]);
  await due(askId);
  await said(instance, chat, 'echo:[p9] No answer yet to your Ask: Which colour?');
});

test('an Ask\'s timer waits for the turn to end where the agent takes no steering; the user\'s answer in that turn is the only word it gets', { timeout: 120000 }, async (t) => {
  const { instance, later, told } = await timing(t);
  fs.writeFileSync(path.join(instance.workspace, 'no-steering'), ''); // read as its agent starts
  const a = await agent(t, instance);
  const at = (await call(instance, '/chat/events?after=0&wait=0')).body.cursor;
  await call(instance, `/chat/${a.conversation}/prompt`, 'POST', { text: 'slow' });
  await until(instance, (e) => e.conversation === a.conversation && e.data?.content?.text === 'working', at);
  const { askId } = await a.tool('ask_user', { question: 'Which size?', recommended: 'Small', options: ['Small', 'Large'], ifNoAnswer: {} });
  await later(askId);
  assert.equal((await call(instance, '/asks')).body.asks.find((x) => x.id === askId).chose, undefined, 'the Ask says it went on, and the agent was not told');
  assert.ok(!(await events(instance, a.conversation)).some((e) => e.type === 'held' && e.data.text?.includes('No answer yet')), 'kept for the turn\'s end');
  assert.equal((await call(instance, `/asks/${askId}/answer`, 'POST', { text: 'Large', via: 'list' })).status, 200);
  assert.equal(await told(a.conversation, 'Which size?'), 0);
});

// A dismissal in the real daemon: how(chat, question) is every event that told the agent, [type, steered into a turn].
async function dismissing(t, env, mode) {
  const x = await timing(t, env, mode);
  const how = async (chat, question) => (await events(x.instance, chat)).filter((e) => ['user', 'note', 'held'].includes(e.type) && e.data.text?.includes(dismissal(question))).map((e) => [e.type, Boolean(e.data.steered)]);
  const dismiss = async (askId) => assert.equal((await call(x.instance, `/asks/${askId}/withdraw`, 'POST', {})).status, 200);
  const state = async (chat) => (await rows(x.instance)).find((c) => c.id === chat).state;
  const idle = async (chat) => { for (let i = 0; i < 200 && await state(chat) === 'turn'; i++) await new Promise((r) => setTimeout(r, 50)); assert.notEqual(await state(chat), 'turn'); };
  const still = () => new Promise((r) => setTimeout(r, 1500)); // long enough for a turn that should not start
  const wait = async (who, question) => (await who.tool('ask_user', { question, ifNoAnswer: 'wait' })).askId;
  return { ...x, how, dismiss, state, idle, still, wait };
}

test('a dismissed Ask starts the turn of an agent that stopped to wait, joins a running one, and starts none in a chat the user stopped; told once each time', { timeout: 120000 }, async (t) => {
  const { instance, a, how, dismiss, idle, still, wait } = await dismissing(t);
  const first = await wait(a, 'Which colour?');
  await idle(a.conversation);
  await dismiss(first);
  await said(instance, a.conversation, 'echo:' + dismissal('Which colour?'));
  await idle(a.conversation);
  assert.deepEqual(await how(a.conversation, 'Which colour?'), [['user', false]]);

  const at = (await call(instance, '/chat/events?after=0&wait=0')).body.cursor;
  await call(instance, `/chat/${a.conversation}/prompt`, 'POST', { text: 'slow' });
  await until(instance, (e) => e.conversation === a.conversation && e.data?.content?.text === 'working', at);
  await dismiss(await wait(a, 'Which font?'));
  await until(instance, (e) => e.conversation === a.conversation && e.type === 'user' && e.data.steered && e.data.text.includes('Which font?'), at);
  const later = await wait(a, 'Which size?');
  assert.equal((await call(instance, `/chat/${a.conversation}/cancel`, 'POST', {})).status, 200);
  await until(instance, (e) => e.conversation === a.conversation && e.type === 'turn-end' && e.data.stopReason === 'cancelled', at);
  await dismiss(later);
  await until(instance, (e) => e.conversation === a.conversation && e.type === 'note' && e.data.text.includes('Which size?'), at);
  await still();
  assert.deepEqual([await how(a.conversation, 'Which font?'), await how(a.conversation, 'Which size?')], [[['user', true]], [['note', false]]]);
  await call(instance, `/chat/${a.conversation}/prompt`, 'POST', { text: 'go on' });
  await said(instance, a.conversation, 'go on');
});

test('a dismissed Ask declines no open approval, and starts no worker in a paused sprint', { timeout: 120000 }, async (t) => {
  const { instance, a, how, dismiss, idle, still, wait } = await dismissing(t, {}, 'Auto');
  const { chat } = await a.tool('open_chat', { text: 'mcp', key: 'w' }), w = await connect(t, instance, chat);
  await a.done(chat);
  const paused = await wait(w, 'Which colour?');
  assert.deepEqual(await a.tool('pause_sprint'), { paused: true });
  await dismiss(paused);
  await still();
  assert.deepEqual(await how(chat, 'Which colour?'), [['note', false]]);
  const b = await agent(t, instance);
  await idle(b.conversation);
  const asked = await wait(b, 'Which font?');
  await call(instance, `/chat/${b.conversation}/prompt`, 'POST', { text: 'permission' });
  const { hit } = await until(instance, (e) => e.conversation === b.conversation && e.type === 'approval');
  await dismiss(asked);
  await still();
  assert.equal((await how(b.conversation, 'Which font?')).length, 1);
  assert.ok(!(await events(instance, b.conversation)).some((e) => e.type === 'answered'), 'the approval was declined');
  assert.equal((await call(instance, `/chat/${b.conversation}/answer`, 'POST', { request: hit.data.request, answer: { optionId: 'allow' } })).status, 200);
});

test('at its usage limit a chat gets no turn from a dismissed Ask or a timer, and still waits for the reset', { timeout: 120000 }, async (t) => {
  const { instance, a, how, dismiss, idle, still, wait, later, told } = await dismissing(t);
  await call(instance, '/limit-resume', 'POST', { on: true });
  const asked = await wait(a, 'Which colour?'), { askId } = await a.tool('ask_user', { question: 'Which font?', recommended: 'Mono', ifNoAnswer: {} });
  await idle(a.conversation);
  await call(instance, `/chat/${a.conversation}/prompt`, 'POST', { text: 'limit-error Your usage limit is reached, try again in 2 hours.' });
  await until(instance, (e) => e.conversation === a.conversation && e.type === 'limited');
  await idle(a.conversation);
  const limit = async () => (await call(instance, `/chat/${a.conversation}/limit`)).body.limit, before = await limit();
  assert.equal(before.waiting, true);
  await dismiss(asked);
  await later(askId);
  await still();
  assert.deepEqual([await how(a.conversation, 'Which colour?'), await told(a.conversation, 'Which font?'), await limit()], [[['note', false]], 0, before]);
});

test('asks store: a dismissal pressed on a phone reaches the agent once that phone is signed out', async (t) => {
  const got = [], w = choosing({ prompt: async (id, body) => { await pause(10); stillAuthorized(); got.push(body.text); return { status: 202 }; }, remark: async () => { got.push('remark'); } }); t.after(() => w.asks.stop());
  const id = w.asks.ask('c1', { question: 'Q', ifNoAnswer: 'wait' }).askId;
  let signedIn = true;
  authority.run(() => signedIn, () => w.asks.withdraw(id, 'user'));
  signedIn = false;
  await pause(50);
  assert.deepEqual(got, [dismissal('Q')]);
});

test('a dismissed Ask reaches an agent that takes no steering in a turn of its own, once the running one ends', { timeout: 120000 }, async (t) => {
  const { instance, how, dismiss, wait } = await dismissing(t);
  fs.writeFileSync(path.join(instance.workspace, 'no-steering'), ''); // read as its agent starts
  const a = await agent(t, instance);
  const at = (await call(instance, '/chat/events?after=0&wait=0')).body.cursor;
  await call(instance, `/chat/${a.conversation}/prompt`, 'POST', { text: 'slow 1\n' + 'x'.repeat(50) });
  await until(instance, (e) => e.conversation === a.conversation && /^x+$/.test(e.data?.content?.text ?? ''), at);
  await dismiss(await wait(a, 'Which size?'));
  await said(instance, a.conversation, 'echo:' + dismissal('Which size?'));
  assert.deepEqual((await how(a.conversation, 'Which size?')).filter(([type]) => type !== 'held'), [['user', false]]);
});

test('asks store: an Ask to merge a pull request closes once it is merged, starting no turn; one that only names it, or merges another, stays open', async () => {
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE prefs (key TEXT PRIMARY KEY, value TEXT)');
  const pushed = [], sent = [], changed = [], remarks = [];
  const chat = { db, info: (id) => ({ id, provider: 'claude', folder: '/w', title: 'One', state: 'idle' }), list: () => [{ id: 'c1', archived: false }], remark: async (id, text) => { remarks.push([id, text]); },
    prompt: async (id, body) => { sent.push(body.text); return { status: 202 }; }, note: async (id, text) => { sent.push(text); }, askChanged: (id, ask) => pushed.push([ask.id, ask.state, ask.withdrawnBy]) };
  const asks = createAsks({ chat, told: (kind, r) => changed.push([kind, r.id]) });
  asks.setOn(true);
  const pr = 'https://github.com/Owner/Repo/pull/7', ask = (more, held) => asks.ask('c1', { question: 'Merge #7?', ifNoAnswer: 'wait', ...more }, undefined, held).askId;
  for (const merges of ['#7', 'https://example.com/owner/repo/pull/7', pr + '/files', 7, [pr], 'https://github.com/../x/pull/1', 'https://github.com/owner/../pull/1']) assert.equal(asks.ask('c1', { question: 'Q', merges, ifNoAnswer: 'wait' }).error, 'request-refused', String(merges));
  const open = ask({ merges: pr }), held = ask({ merges: pr }, true), done = ask({ merges: pr });
  const names = ask({ question: 'Merge ' + pr + ' now, or fix the phone first?' }), other = ask({ merges: 'https://github.com/owner/repo/pull/70' });
  await asks.answer(done, { text: 'Yes', via: 'list' });
  pushed.length = sent.length = changed.length = 0;
  assert.deepEqual(asks.merging().sort(), [pr.toLowerCase(), 'https://github.com/owner/repo/pull/70'], 'each open merge Ask\'s pull request, once');
  asks.merged('owner/repo', '7');
  assert.deepEqual(asks.merging(), ['https://github.com/owner/repo/pull/70'], 'a closed Ask is still looked up');
  const state = (id) => { const { state, withdrawnBy } = db.prepare('SELECT state, withdrawnBy FROM asks WHERE id = ?').get(id); return [state, withdrawnBy]; };
  assert.deepEqual([open, held, done, names, other].map(state), [['withdrawn', 'merged'], ['withdrawn', 'merged'], ['answered', null], ['open', null], ['open', null]]);
  assert.deepEqual(pushed, [[open, 'withdrawn', 'merged'], [held, 'withdrawn', 'merged']]);
  assert.deepEqual(changed, [['changed', open], ['changed', held]]);
  const line = 'Pull request #7 was merged, so your Ask closed and no answer comes: Merge #7?';
  assert.deepEqual(remarks, [['c1', line], ['c1', line]], 'the asking chat is not told, or told twice');
  assert.equal(asks.list({ all: true }).asks.find((a) => a.id === open)?.merges, pr.toLowerCase(), 'the Ask does not say which pull request');
  asks.merged('owner/repo', 7); // seen again
  asks.reopen('c1'); // its chat brought back from the archive
  assert.deepEqual([state(open)[0], pushed.length, sent], ['withdrawn', 2, []]);
  // Merged while its chat was archived: looked up again, and closed, once the chat is back.
  const back = ask({ merges: pr }), looked = () => asks.merging().includes(pr.toLowerCase());
  asks.closeAll('c1', Date.now());
  assert.deepEqual(asks.merging(), [], 'an archived chat\'s Ask is still looked up');
  asks.merged('owner/repo', '7');
  asks.reopen('c1');
  assert.deepEqual([state(back)[0], looked()], ['open', true]);
  asks.merged('owner/repo', '7');
  assert.deepEqual([state(back), looked()], [['withdrawn', 'merged'], false]);
});
