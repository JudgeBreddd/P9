// Capcom's help chain and its Status bar: a worker's Ask goes to the back lane first (held, unseen by the user), which
// answers it or passes it to the user; the user's answer goes to the worker and reaches the lane as an event; archiving
// the worker closes its Asks. P9 watches a worker's recorded PR and tells the lane when it merges; a goal check that keeps
// failing is a lane event too. Both of Capcom's prompts can be edited in Settings.
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { start, call, agent, connect, until, events, rows } from './delegate-helpers.mjs';
import { DatabaseSync } from 'node:sqlite';
import { inView, ledgerPath } from './helpers.mjs';
import { openLedger } from '../apps/server/ledger.mjs';
import { createChat } from '../apps/server/chat.mjs';
import { createLifecycle } from '../apps/server/lifecycle.mjs';

const said = (instance, chat, words, after) => until(instance, (e) => e.conversation === chat && e.data?.content?.text?.includes(words), after);
const laneRow = (instance, front, after) => until(instance, (e) => e.conversation === front && e.type === 'lane', after);
const laneSaid = (instance, front, words, after) => until(instance, (e) => e.conversation === front && e.type === 'lane' && e.data.events.some((x) => x.includes(words)), after);
const reached = (instance, lane, id, after) => until(instance, (e) => e.conversation === lane && e.type === 'user' && (e.data?.text ?? '').includes(`(ask ${id})`), after);
// The lane's turn stays open while this file is there (fake-acp-agent.mjs), as a real lane's turn is while it reads an Ask.
const hold = (instance, on) => (on ? fs.writeFileSync(path.join(instance.workspace, 'lane-hold'), '') : fs.rmSync(path.join(instance.workspace, 'lane-hold'), { force: true }));
const cursor = async (instance) => (await call(instance, '/chat/events?after=0')).body.cursor;
const leaked = async (instance, front, after) => (await events(instance, front)).filter((e) => e.cursor > after
  && ((['user', 'note', 'held'].includes(e.type) && /\[p9\]/.test(e.data?.text ?? '')) || /^note:/.test(e.data?.content?.text ?? '')));
const bar = async (instance, front) => (await events(instance, front)).filter((e) => e.type === 'update' && e.data?.sessionUpdate === 'plan' && e.data._meta?.['p9/ledger']).at(-1)?.data.entries;

// Capcom with one worker W1 whose agent is connected (its MCP client), and the back lane's client.
async function setUp(t, instance) {
  await call(instance, '/asks/setting', 'POST', { on: true });
  const p = await agent(t, instance, { front: true });
  const made = await p.tool('open_chat', { text: 'hello', title: 'W1' });
  assert.ok(made.chat, JSON.stringify(made));
  const first = await laneRow(instance, p.conversation, p.cursor);
  const lane = first.hit.data.lane;
  await call(instance, `/chat/${lane}/prompt`, 'POST', { text: 'mcp' });
  const l = await connect(t, instance, lane, first.cursor);
  const mine = await laneRow(instance, p.conversation, first.cursor);
  // Its own MCP servers, from a plain 'mcp' once its brief and goal turn ended.
  await call(instance, `/chat/${made.chat}/prompt`, 'POST', { text: 'mcp' });
  const w = await connect(t, instance, made.chat, mine.cursor);
  const ended = await laneRow(instance, p.conversation, mine.cursor);
  return { p, l, w, worker: made.chat, lane, at: ended.cursor };
}

// Each test has a daemon of its own and mostly waits on it.
describe('Capcom Asks', { concurrency: 4 }, () => {
test('Capcom Asks: a worker\'s Ask waits for the back lane; passed on, the user sees it and answers the worker; the lane hears the answer; Capcom\'s chat gets nothing', { timeout: 180000 }, async (t) => {
  const instance = await start(t);
  const { p, l, w, worker, lane, at } = await setUp(t, instance);
  hold(instance, true);
  const asked = await w.tool('ask_user', { question: 'Pick a colour?', recommended: 'red', ifNoAnswer: 'wait' });
  assert.ok(asked.askId, JSON.stringify(asked));
  assert.match(asked.detail, /Capcom chat reads it first/);
  await reached(instance, lane, asked.askId, at);
  // Held: in no list, not even all, and no bell (no 'ask' event).
  assert.ok(!(await call(instance, '/asks')).body.asks.some((a) => a.id === asked.askId), 'the user sees a held Ask');
  assert.ok(!(await call(instance, '/asks?state=all')).body.asks.some((a) => a.id === asked.askId), 'state=all shows a held Ask');
  assert.ok(!(await events(instance, worker)).some((e) => e.type === 'ask'), 'a held Ask sent an ask event');
  assert.equal((await p.tool('ledger')).workers[worker].status, 'asked a question');
  // Only a Capcom chat passes Asks on.
  await assert.rejects(() => w.tool('pass_ask', { ask: asked.askId }), /Unknown tool/);
  assert.equal((await l.tool('pass_ask', { ask: 'nope' })).error, 'ask-not-found');
  assert.deepEqual(await l.tool('pass_ask', { ask: asked.askId }), { ask: asked.askId, passed: 'to the user' });
  await until(instance, (e) => e.type === 'ask' && e.data?.id === asked.askId && e.data.state === 'open');
  assert.ok((await call(instance, '/asks')).body.asks.some((a) => a.id === asked.askId), 'the passed Ask is not in the list');
  assert.equal((await l.tool('pass_ask', { ask: asked.askId })).error, 'ask-not-found', 'an Ask passed twice');
  hold(instance, false);
  const row = await laneSaid(instance, p.conversation, `W1 asks (ask ${asked.askId}): Pick a colour?`, at);
  assert.match(row.hit.data.events.find((x) => x.includes('asks (ask')), /It recommends: red\..*pass_ask \{ ask \}/);
  // The Status bar: W1's line needs the user.
  const needs = (await bar(instance, p.conversation)).find((x) => x.content.startsWith('W1'));
  assert.equal(needs._meta?.['p9/needs'], 'answer its Ask', JSON.stringify(needs));
  // The user answers: the worker gets it, the lane gets an event, and the bar line no longer needs the user.
  const before = await cursor(instance);
  assert.equal((await call(instance, `/asks/${asked.askId}/answer`, 'POST', { text: 'blue', via: 'list' })).status, 200);
  await said(instance, worker, 'Answer to your Ask: Pick a colour?', before);
  await laneSaid(instance, p.conversation, '[p9] The user answered W1\'s Ask "Pick a colour?": blue', before);
  assert.ok(!(await bar(instance, p.conversation)).find((x) => x.content.startsWith('W1'))._meta?.['p9/needs'], 'the answered Ask still shows as needed');
  assert.deepEqual(await leaked(instance, p.conversation, at), [], 'a worker\'s Ask reached Capcom\'s chat');
  // Dismissed instead: the lane hears that no answer comes.
  hold(instance, true);
  const next = await w.tool('ask_user', { question: 'Pick a font?', ifNoAnswer: 'wait' });
  await reached(instance, lane, next.askId, before);
  assert.deepEqual(await l.tool('pass_ask', { ask: next.askId }), { ask: next.askId, passed: 'to the user' });
  hold(instance, false);
  assert.equal((await call(instance, `/asks/${next.askId}/withdraw`, 'POST', {})).status, 200);
  await laneSaid(instance, p.conversation, '[p9] The user dismissed W1\'s Ask "Pick a font?" without answering it: neither a yes nor a no.', before);
  assert.equal((await p.tool('ledger')).workers[worker].status, 'its Ask was dismissed');
  assert.match((await bar(instance, p.conversation)).find((x) => x.content.startsWith('W1')).content, /its Ask was dismissed/);
  console.log('PASS Capcom Asks: held, passed on, answered or dismissed by the user, the lane told');
});

test('Capcom lanes: a worker\'s note to its Capcom while the back lane works enters the lane\'s running turn, as it would its lead\'s; Capcom\'s chat gets nothing', { timeout: 180000 }, async (t) => {
  const instance = await start(t);
  const { p, w, lane, at } = await setUp(t, instance);
  const steers = () => { try { return fs.readFileSync(path.join(instance.workspace, 'steers.log'), 'utf8'); } catch { return ''; } };
  hold(instance, true);
  const asked = await w.tool('ask_user', { question: 'Pick a colour?', ifNoAnswer: 'wait' });
  await reached(instance, lane, asked.askId, at);
  assert.equal((await rows(instance)).find((c) => c.id === p.conversation).state === 'turn', false, 'Capcom\'s own chat is working');
  assert.equal((await w.tool('send_chat', { chat: p.conversation, text: 'the branch is pushed', when: 'note' })).sent, 'as a note to its back lane');
  for (let i = 0; i < 100 && !steers().includes('the branch is pushed'); i += 1) await new Promise((resolve) => setTimeout(resolve, 50));
  assert.match(steers(), /\[p9\] W1 says: the branch is pushed/, 'the note did not enter the lane\'s running turn');
  // Not kept as a chat beside it would be: no row of its own, nothing waiting for the lane's next message.
  assert.deepEqual((await events(instance, lane)).filter((e) => e.cursor > at && ['note', 'held'].includes(e.type)).map((e) => e.type), []);
  hold(instance, false);
  await laneSaid(instance, p.conversation, `W1 asks (ask ${asked.askId})`, at);
  assert.deepEqual(await leaked(instance, p.conversation, at), [], 'the note reached Capcom\'s chat');
});

test('Capcom Asks: the lane answers an Ask itself, marked as Capcom\'s, and hears no answer event; archiving the worker withdraws its held Ask', { timeout: 180000 }, async (t) => {
  const instance = await start(t);
  const { p, l, w, worker, lane, at } = await setUp(t, instance);
  hold(instance, true);
  const asked = await w.tool('ask_user', { question: 'Tabs or spaces?', ifNoAnswer: 'wait' });
  await reached(instance, lane, asked.askId, at);
  const before = await cursor(instance);
  const out = await l.tool('pass_ask', { ask: asked.askId, answer: 'Spaces, as the repo does.' });
  assert.ok(!out.error, JSON.stringify(out));
  const got = await said(instance, worker, 'Answer to your Ask: Tabs or spaces?', before);
  assert.match(got.hit.data.content.text, /Spaces, as the repo does\.\n\n\(answered by your Capcom chat, not the user\)/);
  await new Promise((r) => setTimeout(r, 1000));
  assert.ok(!(await events(instance, p.conversation)).some((e) => e.cursor > before && e.type === 'lane' && e.data.events.some((x) => x.includes('The user answered'))), 'Capcom\'s own answer came back as the user\'s');
  hold(instance, false);
  await laneSaid(instance, p.conversation, `ask ${asked.askId}`, at);
  // A held Ask closes with its worker.
  hold(instance, true);
  const second = await w.tool('ask_user', { question: 'Which branch?', ifNoAnswer: 'wait' });
  await reached(instance, lane, second.askId, before);
  assert.ok(!(await p.tool('archive_chat', { chat: worker })).error);
  const closed = (await call(instance, '/asks?state=all')).body.asks.find((a) => a.id === second.askId);
  assert.equal(closed?.state, 'withdrawn', JSON.stringify(closed));
  assert.equal((await l.tool('pass_ask', { ask: second.askId })).error, 'ask-not-found');
  hold(instance, false);
  console.log('PASS Capcom Asks: the lane answered as Capcom; the archive withdrew the held Ask');
});

test('Capcom Asks: a lane turn that ends without passing an Ask on shows it to the user; withdrawn, its Status line no longer needs the user', { timeout: 180000 }, async (t) => {
  const instance = await start(t);
  const { p, w, at } = await setUp(t, instance);
  const asked = await w.tool('ask_user', { question: 'Left held?', ifNoAnswer: 'wait' });
  await laneSaid(instance, p.conversation, `ask ${asked.askId}`, at); // the lane's turn ended, with no pass_ask
  await until(instance, (e) => e.type === 'ask' && e.data?.id === asked.askId && e.data.state === 'open', at);
  assert.ok((await call(instance, '/asks')).body.asks.some((a) => a.id === asked.askId), 'a held Ask the lane left is not in the list');
  assert.equal((await bar(instance, p.conversation)).find((x) => x.content.startsWith('W1'))._meta?.['p9/needs'], 'answer its Ask');
  assert.equal((await call(instance, `/asks/${asked.askId}/withdraw`, 'POST', {})).status, 200);
  assert.ok(!(await bar(instance, p.conversation)).find((x) => x.content.startsWith('W1'))._meta?.['p9/needs'], 'a withdrawn Ask still needs the user');
  console.log('PASS Capcom Asks: a left Ask opened for the user; withdrawn, the bar let it go');
});

test('Capcom titles: Capcom\'s chat and its back lane keep their names after their agents title them', { timeout: 180000 }, async (t) => {
  const instance = await start(t);
  const p = await agent(t, instance, { front: true });
  await p.tool('open_chat', { text: 'hello', title: 'W1' });
  const lane = (await laneRow(instance, p.conversation, p.cursor)).hit.data.lane;
  // The lane is in no list: its title is read from P9's store.
  const titleOf = async (id) => { const db = new DatabaseSync(ledgerPath(instance), { timeout: 5000 }); try { return db.prepare('SELECT title FROM conversations WHERE id = ?').get(id).title; } finally { db.close(); } };
  const before = { front: await titleOf(p.conversation), lane: await titleOf(lane) };
  assert.match(before.lane, /^Back lane: /);
  for (const id of [p.conversation, lane]) {
    const at = await cursor(instance);
    await call(instance, `/chat/${id}/prompt`, 'POST', { text: 'title Launchbay slow first startup' });
    await until(instance, (e) => e.conversation === id && (e.data?.sessionUpdate ?? e.data?.update?.sessionUpdate) === 'session_info_update', at); // the agent sent its title
  }
  await new Promise((r) => setTimeout(r, 500));
  assert.deepEqual({ front: await titleOf(p.conversation), lane: await titleOf(lane) }, before);
  console.log('PASS Capcom titles: kept', JSON.stringify(before));
});

test('Capcom Status: a recorded PR shows "merge PR #N" with its link; P9 sees it merged and tells the lane; a goal check failing 3 times is a lane event and worker_goal clears it', { timeout: 180000 }, async (t) => {
  // A stand-in gh on PATH answers the PR's state from a file the test writes.
  const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'gh-')), state = path.join(bin, 'state');
  fs.writeFileSync(state, 'open\n');
  fs.writeFileSync(path.join(bin, 'gh'), `#!/bin/sh\ncat '${state}'\n`, { mode: 0o755 });
  const instance = await start(t, { PATH: bin + path.delimiter + process.env.PATH, P9_PR_EVERY_MS: '300' });
  await call(instance, '/asks/setting', 'POST', { on: true });
  const p = await agent(t, instance, { front: true });
  const made = await p.tool('open_chat', { text: 'hello', title: 'W1' });
  const first = await laneRow(instance, p.conversation, p.cursor);
  const pr = 'https://github.com/owner/repo/pull/7';
  assert.equal((await p.tool('ledger', { chat: made.chat, status: 'PR open', pr: 'https://example.com/pull/7' })).error, 'request-refused');
  assert.equal((await p.tool('ledger', { chat: made.chat, pr })).error, 'request-refused', 'a pr without a status');
  assert.equal((await p.tool('ledger', { chat: made.chat, status: 'PR open', pr })).workers[made.chat].pr, pr);
  const line = (await bar(instance, p.conversation)).find((x) => x.content.startsWith('W1'));
  assert.deepEqual(line._meta, { 'p9/needs': 'merge PR #7', 'p9/link': pr });
  const { askId: mergeAsk } = await p.tool('ask_user', { question: 'Merge PR #7?', merges: pr, ifNoAnswer: 'wait' });
  const { askId: aboutIt } = await p.tool('ask_user', { question: `Should ${pr} also cover the phone?`, ifNoAnswer: 'wait' });
  assert.ok(mergeAsk && aboutIt);
  fs.writeFileSync(state, 'merged\n');
  await laneSaid(instance, p.conversation, `W1's PR ${pr} was merged`, first.cursor);
  const w = (await p.tool('ledger')).workers[made.chat];
  assert.equal(w.prState, 'merged');
  // The Ask to merge it closed by itself; the one that only names it is still the user's.
  const asks = async () => (await call(instance, '/asks?state=all')).body.asks;
  assert.deepEqual((await asks()).map((a) => [a.id, a.state, a.withdrawnBy]).sort(), [[mergeAsk, 'withdrawn', 'merged'], [aboutIt, 'open', undefined]].sort());
  assert.deepEqual((await bar(instance, p.conversation)).find((x) => x.content.startsWith('W1'))._meta, { 'p9/link': pr }, 'a merged PR still needs the user');
  // The goal: checks 1 and 2 say nothing, the 3rd is a lane event naming why; worker_goal clears it.
  await call(instance, `/chat/${made.chat}/prompt`, 'POST', { text: '/goal ship it' });
  await said(instance, made.chat, 'goal sent', first.cursor);
  let after = await cursor(instance);
  await call(instance, `/chat/${made.chat}/prompt`, 'POST', { text: 'goal-check 2 waits on the other machine' });
  await laneSaid(instance, p.conversation, 'ended its turn: checked 2', after);
  assert.ok(!(await events(instance, p.conversation)).some((e) => e.cursor > after && e.type === 'lane' && e.data.events.some((x) => x.includes('goal check'))), 'told after 2 checks');
  after = await cursor(instance);
  await call(instance, `/chat/${made.chat}/prompt`, 'POST', { text: 'goal-check 3 waits on the other machine' });
  await laneSaid(instance, p.conversation, 'W1\'s goal check found its goal not met 3 times: waits on the other machine. If it waits on something it cannot finish alone, worker_goal { chat } clears it', after);
  assert.equal((await p.tool('worker_goal', { chat: 'nope' })).error, 'chat-not-found');
  assert.deepEqual(await p.tool('worker_goal', { chat: made.chat }), { chat: made.chat, goal: 'cleared' });
  await until(instance, (e) => e.conversation === made.chat && e.data?.sessionUpdate === 'session_info_update' && e.data._meta?.jetbrains?.air?.goal === null, after);
  assert.equal((await rows(instance)).find((c) => c.id === made.chat).goal ?? null, null);
  // A new goal from the lane counts its failed checks from 0: its 3rd is an event again.
  assert.deepEqual(await p.tool('worker_goal', { chat: made.chat, goal: 'ship it again' }), { chat: made.chat, goal: 'set' });
  after = await cursor(instance);
  await call(instance, `/chat/${made.chat}/prompt`, 'POST', { text: 'goal-check 3 still waits' });
  await laneSaid(instance, p.conversation, 'W1\'s goal check found its goal not met 3 times: still waits', after);
  console.log('PASS Capcom Status: PR line, merge event, goal event, worker_goal');
});

test('merge Asks: P9 reads an open one\'s pull request, once however many name it; a failed read or a close leaves it; merged closes it with no turn, and the reading stops', { timeout: 180000 }, async (t) => {
  // A stand-in gh: each pull request's state from a file (none: the read fails), every read of one on a line in reads.
  const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'gh-')), log = path.join(bin, 'reads');
  fs.writeFileSync(log, '');
  fs.writeFileSync(path.join(bin, 'gh'), `#!/bin/sh\ncase "$2" in repos/owner/repo/pulls/*) echo "\${2##*/}" >> '${log}'; cat '${bin}'/"\${2##*/}";; *) exit 1;; esac\n`, { mode: 0o755 });
  const set = (number, state) => fs.writeFileSync(path.join(bin, number), state + '\n');
  const reads = () => fs.readFileSync(log, 'utf8').split('\n').filter(Boolean), of = (number) => reads().filter((n) => n === number).length;
  const wait = async (what, done) => { for (const end = Date.now() + 30_000; !await done();) { assert.ok(Date.now() < end, what + ': ' + reads().join(' ')); await new Promise((r) => setTimeout(r, 50)); } };
  const passes = async (count) => { const from = of('8'); await wait('more reads', () => of('8') >= from + count); };
  const instance = await start(t, { PATH: bin + path.delimiter + process.env.PATH, P9_PR_EVERY_MS: '300' });
  await call(instance, '/asks/setting', 'POST', { on: true });
  // Two plain chats, no Capcom and no recorded pull request.
  const a = await agent(t, instance), b = await agent(t, instance);
  const ask = async (who, question, number) => { const r = await who.tool('ask_user', { question, ifNoAnswer: 'wait', ...(number && { merges: 'https://github.com/owner/repo/pull/' + number }) }); assert.ok(r.askId, JSON.stringify(r)); return r.askId; };
  const state = async (id) => { const x = (await call(instance, '/asks?state=all')).body.asks.find((y) => y.id === id); return x.withdrawnBy ?? x.state; };
  const names = await ask(a, 'Should https://github.com/owner/repo/pull/7 also cover the phone?');
  await new Promise((r) => setTimeout(r, 1500));
  assert.deepEqual(reads(), [], 'read with no merge Ask open');
  const mine = await ask(a, 'Merge #7?', '7'), theirs = await ask(b, 'Merge the phone fix?', '7'), other = await ask(b, 'Merge #8?', '8');
  await passes(4); // no state yet: every read fails
  assert.deepEqual([await state(mine), await state(theirs), await state(other)], ['open', 'open', 'open'], 'a failed read');
  assert.ok(of('7') <= of('8') + 2, 'one read for both Asks: ' + reads().join(' '));
  set('7', 'closed'); set('8', 'open');
  await passes(3);
  assert.equal(await state(mine), 'open', 'closed without a merge');
  const at = await cursor(instance);
  set('7', 'merged');
  await wait('both close', async () => await state(mine) === 'merged' && await state(theirs) === 'merged');
  assert.deepEqual([await state(other), await state(names)], ['open', 'open']);
  const done = of('7');
  await passes(3);
  assert.equal(of('7'), done, 'still read after its Asks closed');
  assert.deepEqual([...await events(instance, a.conversation), ...await events(instance, b.conversation)].filter((e) => e.cursor > at && ['user', 'turn-end'].includes(e.type)), [], 'a turn started');
  assert.ok((await b.tool('withdraw_ask', { askId: other })).ask);
  const last = reads().length;
  await new Promise((r) => setTimeout(r, 1500));
  assert.ok(reads().length <= last + 1, 'still read with no merge Ask open'); // + 1: a read under way
});

test('Capcom prompts: both are editable and resettable; a lane edit reaches the lane once at its next event, a new lane is not told; a front edit is the next Capcom chat\'s system prompt', { timeout: 180000 }, async (t) => {
  const instance = await start(t);
  const shipped = (await call(instance, '/front')).body.prompts;
  assert.equal(shipped.lane.changed, false);
  assert.equal(shipped.lane.text, shipped.lane.shipped);
  assert.equal((await call(instance, '/front/setting', 'POST', { prompt: 'nope', text: 'x' })).status, 400);
  assert.equal((await call(instance, '/front/setting', 'POST', { prompt: 'lane', text: 'x'.repeat(20001) })).status, 400);
  assert.equal((await call(instance, '/front/setting', 'POST', { prompt: 'front', text: 'FRONT-EDIT be kind.' })).body.prompts.front.changed, true);
  assert.equal((await call(instance, '/front/setting', 'POST', { prompt: 'lane', text: 'LANE-EDIT-1' })).body.prompts.lane.text, 'LANE-EDIT-1');
  const p = await agent(t, instance, { front: true });
  await call(instance, `/chat/${p.conversation}/prompt`, 'POST', { text: 'tmp' });
  assert.match((await said(instance, p.conversation, 'tmp:', p.cursor)).hit.data.content.text, /FRONT-EDIT be kind\./);
  const made = await p.tool('open_chat', { text: 'hello', title: 'W1' });
  const first = await laneRow(instance, p.conversation, p.cursor);
  const lane = first.hit.data.lane;
  const told = async () => (await events(instance, lane)).filter((e) => e.type === 'user' && /the user changed your instructions/.test(e.data?.text ?? ''));
  assert.deepEqual(await told(), [], 'a new lane was told its prompt changed');
  await call(instance, '/front/setting', 'POST', { prompt: 'lane', text: 'LANE-EDIT-2' });
  await call(instance, `/chat/${made.chat}/prompt`, 'POST', { text: 'again' });
  const second = await laneRow(instance, p.conversation, first.cursor);
  assert.equal((await told()).length, 1);
  assert.match((await told())[0].data.text, /They now read, in place of your system prompt's:\nLANE-EDIT-2\]/);
  await call(instance, `/chat/${made.chat}/prompt`, 'POST', { text: 'more' });
  await laneRow(instance, p.conversation, second.cursor);
  assert.equal((await told()).length, 1, 'the lane was told twice');
  const reset = (await call(instance, '/front/setting', 'POST', { prompt: 'lane', text: null })).body.prompts.lane;
  assert.equal(reset.changed, false);
  assert.equal(reset.text, shipped.lane.shipped);
  console.log('PASS Capcom prompts: edited, told once, reset');
});

const prompts = (instance, body) => call(instance, '/front/setting', 'POST', body);
const has = async (instance) => (await call(instance, '/front')).body.has;
const hasNow = async (instance, want) => { for (let i = 0; i < 150; i += 1) { if (await has(instance) === want) return; await new Promise((r) => setTimeout(r, 100)); } assert.equal(await has(instance), want); };

test('Capcom prompt reload: the open chat takes an edited prompt after its turn, on the same session; its workers, mid-turn and with a background run, and its lane keep running', { timeout: 180000 }, async (t) => {
  const instance = await start(t);
  assert.equal(await has(instance), null, 'no Capcom chat is open');
  const { p, worker, lane } = await setUp(t, instance);
  const say = (chat, text) => call(instance, `/chat/${chat}/prompt`, 'POST', { text });
  const second = (await p.tool('open_chat', { text: 'hello', title: 'W2' })).chat;
  await p.done(second);
  await say(second, 'bg-marked-open');
  await said(instance, second, 'bg-marked-open working');
  await say(worker, 'gate');
  await said(instance, worker, 'gating');
  assert.equal(await has(instance), 'current');
  const session = (await events(instance, p.conversation)).find((e) => e.type === 'connected').data.session;
  assert.equal((await prompts(instance, { prompt: 'front', text: 'RELOADED be brief.' })).body.has, 'old', 'the open chat still has the prompt it started with');

  await say(p.conversation, 'late gate');
  const folder = instance.workspace, waiting = () => fs.readdirSync(folder, { recursive: true }).find((f) => String(f).endsWith('late-waiting'));
  for (let i = 0; i < 100 && !waiting(); i += 1) await new Promise((r) => setTimeout(r, 100));
  const from = await cursor(instance);
  assert.equal((await call(instance, '/front/reload', 'POST', {})).body.has, 'waiting', 'a running turn is waited for');
  await new Promise((r) => setTimeout(r, 1500));
  assert.equal(await has(instance), 'waiting');
  assert.ok(!(await events(instance, p.conversation)).some((e) => e.type === 'stopped'), 'the reload cut the turn');
  fs.writeFileSync(path.join(folder, path.dirname(waiting()), 'late-go'), '');
  const { hit } = await until(instance, (e) => e.conversation === p.conversation && e.type === 'resumed', from);
  assert.equal(hit.data.session, session, 'another session: the history is gone');
  assert.equal(hit.data.prompt, true);
  await hasNow(instance, 'current');
  await say(p.conversation, 'tmp');
  assert.match((await said(instance, p.conversation, 'tmp:', hit.cursor)).hit.data.content.text, /\[fresh\]RELOADED be brief\./);

  for (const id of [worker, second, lane]) assert.ok(!(await events(instance, id)).some((e) => ['stopped', 'exited'].includes(e.type)), 'the reload stopped ' + id);
  const row = async (id) => (await rows(instance)).find((c) => c.id === id);
  assert.equal((await row(worker)).state, 'turn');
  assert.notEqual((await row(second)).state, 'stopped');
  fs.writeFileSync(path.join(folder, 'go'), '');
  await said(instance, worker, 'gated', from);
  console.log('PASS Capcom prompt reload: waited, same session, new prompt, workers running');
});

test('Capcom prompt reload: a message sent as it restarts is answered on the new prompt; a Stop while it waits is a Stop; a stopped chat takes the prompt with its next message', { timeout: 180000 }, async (t) => {
  const instance = await start(t);
  const { p } = await setUp(t, instance);
  const id = p.conversation, say = (text) => call(instance, `/chat/${id}/prompt`, 'POST', { text });
  await prompts(instance, { prompt: 'front', text: 'SECOND prompt.' });
  let from = await cursor(instance);
  assert.equal((await call(instance, '/front/reload', 'POST', {})).body.has, 'waiting');
  assert.equal((await say('tmp')).status, 202, 'a message during the restart was refused');
  assert.match((await said(instance, id, 'tmp:', from)).hit.data.content.text, /\[fresh\]SECOND prompt\./);

  await prompts(instance, { prompt: 'front', text: 'THIRD prompt.' });
  from = await cursor(instance);
  await say('slow');
  await said(instance, id, 'working', from);
  assert.equal((await call(instance, '/front/reload', 'POST', {})).body.has, 'waiting');
  assert.equal((await call(instance, `/chat/${id}/stop`, 'POST', {})).status, 200);
  assert.equal(await has(instance), 'next');
  await new Promise((r) => setTimeout(r, 1500));
  assert.ok(!(await events(instance, id)).some((e) => e.cursor > from && e.type === 'resumed'), 'a stopped chat was started again');
  await say('tmp');
  assert.match((await said(instance, id, 'tmp:', from)).hit.data.content.text, /\[fresh\]THIRD prompt\./);
  const line = (await events(instance, id)).filter((e) => e.type === 'resumed').at(-1);
  assert.equal(line.data.prompt, true, 'the chat does not say it has the new prompt');
  assert.equal(await has(instance), 'current');
  console.log('PASS Capcom prompt reload: message meanwhile, Stop, next message');
});

// A reload has stopped the chat and is about to start it again: P9_RELOAD_MS holds it there.
const restarting = async (instance, id, text) => {
  await prompts(instance, { prompt: 'front', text });
  const from = await cursor(instance);
  assert.equal((await call(instance, '/front/reload', 'POST', {})).body.has, 'waiting');
  const { cursor: at } = await until(instance, (e) => e.conversation === id && e.type === 'stopped' && e.data.by === 'prompt', from);
  return at;
};

test('Capcom prompt reload: a Stop, a delete or a hand off while the chat restarts wins, and nothing starts again', { timeout: 180000 }, async (t) => {
  const instance = await start(t, { P9_RELOAD_MS: '1500' });
  fs.writeFileSync(path.join(instance.workspace, 'uuid-sessions'), ''); // Hand off takes only Claude-shaped session IDs
  await call(instance, '/file-protection', 'POST', { on: false });
  const undone = [];
  const quiet = async (id, at, what) => {
    await new Promise((r) => setTimeout(r, 4000));
    if ((await call(instance, '/chat/events?after=' + at)).body.events.some((e) => e.conversation === id && ['resumed', 'connected', 'error'].includes(e.type))) undone.push(what);
  };
  const one = (await agent(t, instance, { front: true })).conversation;
  let at = await restarting(instance, one, 'ONE prompt.');
  assert.equal((await call(instance, `/chat/${one}/stop`, 'POST', {})).status, 200);
  await quiet(one, at, 'a Stop');
  await call(instance, `/chat/${one}/prompt`, 'POST', { text: 'tmp' });
  assert.match((await said(instance, one, 'tmp:', at)).hit.data.content.text, /\[fresh\]ONE prompt\./);
  await hasNow(instance, 'current');
  await until(instance, (e) => e.conversation === one && e.type === 'turn-end', at);

  at = await restarting(instance, one, 'TWO prompt.');
  const handed = await call(instance, `/chat/${one}/handoff`, 'POST');
  assert.equal(handed.status, 200, JSON.stringify(handed.body));
  await quiet(one, at, 'a hand off');
  assert.equal((await call(instance, `/chat/${one}/delete`, 'POST', {})).status, 200);

  const two = (await agent(t, instance, { front: true })).conversation;
  at = await restarting(instance, two, 'THREE prompt.');
  assert.equal((await call(instance, `/chat/${two}/delete`, 'POST', {})).status, 200);
  await quiet(two, at, 'a delete');
  assert.deepEqual(undone, [], 'undone by the reload');
  console.log('PASS Capcom prompt reload: Stop, hand off and delete win');
});

test('Capcom prompt reload: a message whose GitHub lookup is still running when the reload starts waits for it and is answered on the new prompt', { timeout: 180000 }, async (t) => {
  const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'gh-'));
  t.after(() => fs.rmSync(bin, { recursive: true, force: true }));
  fs.writeFileSync(path.join(bin, 'gh'), `#!/bin/sh\ncase "$*" in *issueOrPullRequest*num*) touch '${bin}/asked'; sleep 1;; esac\necho '{"data":{"rateLimit":{"remaining":5000,"resetAt":"2099-01-01T00:00:00Z"},"repository":{}}}'\n`, { mode: 0o755 });
  const instance = await start(t, { PATH: bin + path.delimiter + process.env.PATH, P9_RELOAD_MS: '1000' });
  await call(instance, '/front/setting', 'POST', { on: true });
  const project = (await call(instance, '/projects', 'POST', { name: 'Shop', work: { kind: 'new', parent: '', name: 'shop' } })).body.project.id;
  const db = new DatabaseSync(ledgerPath(instance)); t.after(() => db.close()); db.exec('PRAGMA busy_timeout = 5000');
  db.prepare('INSERT INTO prefs (key, value) VALUES (?, ?)').run('project-github:' + project, JSON.stringify({ repo: 'example/shop', folder: 'checkout' }));
  const id = (await agent(t, instance, { front: true, project })).conversation;
  await prompts(instance, { prompt: 'front', text: 'LOOKED prompt.' });
  // The agent's close takes 2 seconds, so the lookup ends while the reload is still stopping it.
  for (const dir of [instance.workspace, path.join(instance.workspace, 'shop')]) if (fs.existsSync(dir)) fs.writeFileSync(path.join(dir, 'slow-close'), '');
  const from = await cursor(instance);
  fs.rmSync(path.join(bin, 'asked'), { force: true });
  const sending = call(instance, `/chat/${id}/prompt`, 'POST', { text: 'tmp', refs: [21] });
  for (let i = 0; i < 100 && !fs.existsSync(path.join(bin, 'asked')); i += 1) await new Promise((r) => setTimeout(r, 20));
  assert.ok(fs.existsSync(path.join(bin, 'asked')), 'GitHub was not asked');
  assert.equal((await call(instance, '/front/reload', 'POST', {})).body.has, 'waiting');
  const sent = await sending;
  assert.equal(sent.status, 202, JSON.stringify(sent.body));
  assert.match((await said(instance, id, 'tmp:', from)).hit.data.content.text, /\[fresh\]LOOKED prompt\./);
  console.log('PASS Capcom prompt reload: a message with a GitHub lookup');
});

test('Capcom prompt reload: P9 says when the open chat\'s agent does not show the commands it left running', { timeout: 120000 }, async (t) => {
  const instance = await start(t);
  await call(instance, '/front/setting', 'POST', { on: true });
  const seen = async () => { const { has, unseen } = (await call(instance, '/front')).body; return { has, unseen }; };
  const open = async (provider) => {
    const made = await call(instance, '/chat', 'POST', { provider, front: true });
    assert.equal(made.status, 201, JSON.stringify(made.body));
    const id = made.body.conversation, from = await cursor(instance);
    await call(instance, `/chat/${id}/prompt`, 'POST', { text: 'hello' });
    await until(instance, (e) => e.conversation === id && e.type === 'turn-end', from);
    return id;
  };
  const claude = await open('claude');
  await prompts(instance, { prompt: 'front', text: 'A prompt.' });
  assert.deepEqual(await seen(), { has: 'old', unseen: undefined });
  await call(instance, `/chat/${claude}/delete`, 'POST', {});
  await open('agy');
  await prompts(instance, { prompt: 'front', text: 'B prompt.' });
  assert.deepEqual(await seen(), { has: 'old', unseen: true });
  await call(instance, '/front/reload', 'POST', {});
  await hasNow(instance, 'current');
  console.log('PASS Capcom prompt reload: an agent without task marks is said');
});

test('Capcom prompt reload: work that can last hours is looked at every few seconds, not twice a second', { timeout: 60000 }, async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'p9-reload-')), ledger = openLedger(path.join(dir, 'p9.db'));
  const chat = createChat({ ledger, workspace: dir, adapterOverride: path.join(import.meta.dirname, 'fake-acp-agent.mjs'), instance: 'reload-' + process.pid, lifecycle: createLifecycle() });
  t.after(async () => { await chat.shutdown(); ledger.db.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  chat.setFrontOn(true);
  const made = await chat.create({ provider: 'claude', front: true });
  assert.equal(made.status, 201, JSON.stringify(made));
  const turnEnd = async () => { for (let i = 0; i < 200; i += 1) { if (ledger.db.prepare("SELECT 1 FROM events WHERE conversation = ? AND type = 'turn-end'").get(made.conversation)) return; await new Promise((r) => setTimeout(r, 50)); } throw new Error('no turn-end'); };
  assert.equal((await chat.prompt(made.conversation, { text: 'hello' })).status, 202);
  await turnEnd();
  assert.ok(!chat.setPrompt('front', 'NEW prompt.').error);
  let looks = 0, busy = true;
  assert.equal((await chat.reloadFront(() => { looks += 1; return busy; })).has, 'waiting');
  await new Promise((r) => setTimeout(r, 9000));
  assert.ok(looks >= 1 && looks <= 3, looks + ' looks in 9 seconds');
  assert.equal(chat.frontPrompt(), 'waiting');
  busy = false;
  for (let i = 0; i < 150 && chat.frontPrompt() !== 'current'; i += 1) await new Promise((r) => setTimeout(r, 100));
  assert.equal(chat.frontPrompt(), 'current');
  console.log('PASS Capcom prompt reload: looks', looks);
});

test('Capcom screens: the Status bar with a line that needs the user and its PR, the Asks panel with the worker\'s Ask, the prompt popover', { timeout: 240000 }, async (t) => {
  const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'gh-'));
  t.after(() => fs.rmSync(bin, { recursive: true, force: true }));
  fs.writeFileSync(path.join(bin, 'gh'), '#!/bin/sh\necho OPEN\n', { mode: 0o755 });
  const instance = await start(t, { PATH: bin + path.delimiter + process.env.PATH });
  const { p, l, w, worker } = await setUp(t, instance);
  assert.ok((await l.tool('ledger', { chat: worker, status: 'PR open, waiting on a colour', pr: 'https://github.com/acme/demo/pull/7' })).workers[worker].pr);
  hold(instance, true); // else the lane's turn may end first, which shows the Ask by itself
  const asked = await w.tool('ask_user', { question: 'Pick a colour?', recommended: 'red', options: ['red', 'blue'], ifNoAnswer: 'wait' });
  assert.deepEqual(await l.tool('pass_ask', { ask: asked.askId }), { ask: asked.askId, passed: 'to the user' });
  hold(instance, false);
  const { _electron } = await import('@playwright/test');
  const { versionSeen } = await import('./helpers.mjs');
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'p9-capcom-')), profile = path.join(home, 'profile');
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  fs.mkdirSync(profile, { recursive: true }); await versionSeen(profile);
  const env = { ...process.env, P9_NEXT: '1' }; delete env.ELECTRON_RUN_AS_NODE;
  const app = await _electron.launch({ args: [path.join(import.meta.dirname, '..', 'apps/desktop/start.cjs'), '--state', instance.state, '--user-data-dir=' + profile], env, chromiumSandbox: true, timeout: 20000 });
  const proc = app.process();
  t.after(async () => { await Promise.race([app.close(), new Promise((r) => setTimeout(r, 15000))]); proc.kill(); });
  const page = await app.firstWindow();
  await page.setViewportSize({ width: 1280, height: 900 });
  const shot = async (name) => {
    if (process.env.GITHUB_ACTIONS) return;
    for (const look of name.includes('prompt') ? ['light', 'dark'] : ['dark']) {
      await page.evaluate((d) => document.documentElement.classList.toggle('dark', d), look === 'dark');
      await page.waitForTimeout(400);
      console.log('P9_SHOT ' + name + (look === 'light' ? '-light ' : ' ') + (await page.screenshot({ type: 'png' })).toString('base64'));
    }
  };
  await page.locator('[data-slot="chat-dock"] textarea').first().waitFor({ timeout: 30000 });
  await page.locator('[data-slot="sidebar-thread-card"]', { has: page.locator('[data-slot="thread-title-icon"]') }).first().click();
  const bar = page.locator('[data-slot="goal-bar"]');
  await bar.getByText('Status').first().waitFor({ timeout: 20000 });
  await bar.locator('button').first().click();
  await bar.locator('[data-slot="goal-step-needs"]').first().waitFor();
  assert.equal(await bar.locator('[data-slot="goal-step-link"]').first().getAttribute('href'), 'https://github.com/acme/demo/pull/7');
  await shot('capcom-status-bar');
  const asksBtn = page.getByRole('button', { name: 'Asks (1)' }).first();
  if (!(await asksBtn.isVisible())) await page.getByRole('button', { name: 'Toggle side cards' }).click();
  await asksBtn.click(); // the worker's Ask counts in Capcom's own card
  const panel = page.locator('[data-slot="asks-panel"]');
  await panel.getByText('Pick a colour?').first().waitFor();
  await panel.getByText('From W1').first().waitFor();
  await shot('capcom-asks-panel');
  await page.getByRole('button', { name: 'Settings', exact: true }).first().click();
  const win = page.locator('[data-slot="settings-window"]');
  await win.locator('nav').getByRole('button', { name: 'Chat Focus', exact: true }).click();
  await win.locator('[data-slot="settings-front-prompt"][data-prompt="lane"]').click();
  await page.getByRole('dialog', { name: 'Back lane prompt', exact: true }).locator('textarea').waitFor();
  await shot('capcom-prompt-popover');
  await page.keyboard.press('Escape');
  // An edit closed without Save is kept and said, over a reload of the page too; then saved, and taken by the open chat.
  const btn = win.locator('[data-slot="settings-front-prompt"][data-prompt="front"]'), pop = page.locator('[data-slot="front-prompt-pop"]');
  await page.locator('[data-slot="front-prompt-pop"]').waitFor({ state: 'hidden' });
  await btn.click();
  await pop.locator('[data-has="current"]').waitFor();
  assert.equal(await pop.locator('[data-slot="popover-title"]').innerText(), await btn.innerText());
  assert.equal(await pop.locator('[data-slot="front-prompt-machine"]').innerText(), `Saves on ${(await call(instance, '/front')).body.machine}, for the chats that run there.`);
  await pop.locator('textarea').fill('x'.repeat(20001));
  await pop.getByRole('alert').getByText('20,001 characters').waitFor();
  assert.equal(await pop.locator('[data-slot="front-prompt-save"]').isDisabled(), true);
  // A long prompt in a short window: the text scrolls, and every button stays on screen.
  await page.setViewportSize({ width: 1280, height: 480 });
  await pop.locator('textarea').fill(Array.from({ length: 500 }, (_, i) => `Line ${String(i).padStart(4, '0')} of a very long prompt.....`).join('\n').slice(0, 20000));
  await pop.locator('[data-slot="front-prompt-unsaved"]').waitFor();
  await shot('capcom-prompt-long-short-window');
  for (const b of ['reset', 'discard', 'save']) await inView(page, pop.locator(`[data-slot="front-prompt-${b}"]`));
  await inView(page, pop.locator('textarea')); await inView(page, pop.locator('[data-slot="popover-title"]'));
  await page.setViewportSize({ width: 1280, height: 900 });
  await shot('capcom-prompt-long');
  for (const b of ['reset', 'discard', 'save']) await inView(page, pop.locator(`[data-slot="front-prompt-${b}"]`));
  await pop.locator('textarea').fill('You are my own Capcom. Be brief.');
  await pop.locator('[data-slot="front-prompt-unsaved"]').waitFor();
  // Under unsaved text the line says which prompt the chat has; with nothing unsaved it is the one shown.
  const line = pop.locator('[data-slot="front-prompt-has"]');
  assert.match(await line.innerText(), /has the last saved prompt\.$/);
  await shot('capcom-prompt-unsaved');
  await page.keyboard.press('Escape');
  await btn.getByText('(not saved)').waitFor();
  await shot('capcom-prompt-not-saved-button');
  assert.equal((await call(instance, '/front')).body.prompts.front.changed, false);
  await page.reload();
  await page.locator('[data-slot="chat-dock"] textarea').first().waitFor({ timeout: 30000 });
  await page.getByRole('button', { name: 'Settings', exact: true }).first().click();
  await win.locator('nav').getByRole('button', { name: 'Chat Focus', exact: true }).click();
  await btn.getByText('(not saved)').waitFor();
  // The machine renamed: the text is still there.
  const machine = (await call(instance, '/front')).body.machine;
  assert.equal((await call(instance, '/machine', 'POST', { name: 'Renamed desk' })).status, 200);
  await btn.click();
  await pop.locator('[data-slot="front-prompt-machine"]').getByText('Renamed desk').waitFor();
  await pop.locator('[data-slot="front-prompt-unsaved"]').waitFor();
  await page.keyboard.press('Escape');
  await page.reload();
  await page.locator('[data-slot="chat-dock"] textarea').first().waitFor({ timeout: 30000 });
  await page.getByRole('button', { name: 'Settings', exact: true }).first().click();
  await win.locator('nav').getByRole('button', { name: 'Chat Focus', exact: true }).click();
  await btn.getByText('(not saved)').waitFor();
  await call(instance, '/machine', 'POST', { name: machine });
  await btn.click();
  assert.equal(await pop.locator('textarea').inputValue(), 'You are my own Capcom. Be brief.');
  // A read that began before the save and answers after it does not put the old prompt back.
  await pop.getByText('Not saved yet').waitFor();
  await page.keyboard.press('Escape');
  await pop.waitFor({ state: 'hidden' });
  await app.evaluate(({ ipcMain }) => {
    const real = ipcMain._invokeHandlers.get('p9:chat'); ipcMain.removeHandler('p9:chat');
    global.__held = new Promise((r) => { global.__late = r; });
    ipcMain.handle('p9:chat', async (event, action, body) => {
      const got = await real(event, action, body);
      if (action === 'front' && global.__held) { const held = global.__held; global.__held = null; global.__reading = true; await held; }
      return action === 'front' && global.__unseen ? { ...got, body: { ...got.body, unseen: true } } : got;
    });
  });
  await btn.click();
  for (let i = 0; i < 100 && !(await app.evaluate(() => global.__reading)); i += 1) await page.waitForTimeout(50);
  assert.equal(await app.evaluate(() => global.__reading), true, 'opening the popover read nothing');
  await pop.locator('[data-slot="front-prompt-save"]').click();
  await pop.locator('[data-has="old"]').waitFor();
  await app.evaluate(() => { global.__late(); });
  await page.waitForTimeout(500);
  assert.equal(await pop.locator('textarea').inputValue(), 'You are my own Capcom. Be brief.');
  await pop.locator('[data-has="old"]').waitFor();
  await btn.getByText('(edited)').waitFor();
  await shot('capcom-prompt-saved-reload');
  // An agent that does not show the commands it left running: said before the press.
  assert.equal(await pop.getByText('P9 cannot see those for this agent').count(), 0);
  // Escape after Save, which took the focus with it as it turned off: only the popover closes.
  await page.keyboard.press('Escape');
  await pop.waitFor({ state: 'hidden' });
  await page.waitForTimeout(500); // a window closing with it would be gone by now
  assert.equal(await win.isVisible(), true, 'Escape after Save closed the whole Settings window');
  await app.evaluate(() => { global.__unseen = true; });
  await btn.click();
  await pop.getByText('P9 cannot see those for this agent').waitFor();
  await shot('capcom-prompt-unseen');
  await pop.getByRole('button', { name: 'Close', exact: true }).click();
  await pop.waitFor({ state: 'hidden' });
  await app.evaluate(() => { global.__unseen = false; });
  await btn.click();
  await pop.getByText('P9 cannot see those for this agent').waitFor({ state: 'hidden' });
  await call(instance, `/chat/${p.conversation}/prompt`, 'POST', { text: 'gate' });
  await said(instance, p.conversation, 'gating');
  await pop.locator('[data-slot="front-prompt-reload"]').click();
  await pop.locator('[data-has="waiting"]').waitFor();
  await shot('capcom-prompt-waiting');
  fs.writeFileSync(path.join(instance.workspace, 'go'), '');
  await pop.locator('[data-has="current"]').waitFor({ timeout: 20000 });
  assert.match(await line.innerText(), /has this prompt\.$/);
  await shot('capcom-prompt-current');
  await page.keyboard.press('Escape');
  await pop.waitFor({ state: 'hidden' });
  await page.keyboard.press('Escape');
  await page.locator('[data-slot="sidebar-thread-card"]', { has: page.locator('[data-slot="thread-title-icon"]') }).first().click(); // the page's reload may open another chat
  await page.getByText('This chat now has the new prompt.').first().waitFor({ timeout: 10000 });
  await shot('capcom-prompt-chat-line');
  assert.ok(p.conversation);
  console.log('PASS Capcom screens: Status bar, Asks panel, prompt popover');
});

test('Capcom Asks: a worker\'s own worker archived withdraws its open Ask, as a worker\'s does', { timeout: 180000 }, async (t) => {
  const instance = await start(t);
  const { w } = await setUp(t, instance);
  // A worker starting its own worker asks the user first: allowed.
  const at = await cursor(instance), opening = w.tool('open_chat', { text: 'hello', title: 'Reviewer' });
  const { hit } = await until(instance, (e) => e.conversation === w.conversation && e.type === 'approval', at);
  await call(instance, `/chat/${w.conversation}/answer`, 'POST', { request: hit.data.request, answer: { optionId: hit.data.options.find((o) => o.kind === 'allow_once').optionId } });
  const made = await opening;
  assert.ok(made.chat, JSON.stringify(made));
  await w.tool('wait_chat', { chat: made.chat });
  const from = await cursor(instance);
  await call(instance, `/chat/${made.chat}/prompt`, 'POST', { text: 'mcp' });
  const r = await connect(t, instance, made.chat, from);
  const asked = await r.tool('ask_user', { question: 'Read it all?', ifNoAnswer: 'wait' });
  const state = async () => (await call(instance, '/asks?state=all')).body.asks.find((a) => a.id === asked.askId)?.state;
  assert.equal(await state(), 'open', JSON.stringify(asked));
  await w.tool('wait_chat', { chat: made.chat });
  const gone = await w.tool('archive_chat', { chat: made.chat });
  assert.ok(!gone.error, JSON.stringify(gone));
  assert.equal(await state(), 'withdrawn');
  console.log('PASS Capcom Asks: a nested worker\'s Ask closes with it');
});
});
