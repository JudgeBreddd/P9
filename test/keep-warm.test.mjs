// keep-warm.mjs: the one small message to a long chat waiting on an Ask, before its cache hour ends.
// The rules run on a fake clock and chat; the daemon run moves events back in the store instead of waiting.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createKeepWarm, KEEP_WARM_TEXT } from '../apps/server/keep-warm.mjs';
import { createAsks } from '../apps/server/asks.mjs';
import { applyEvent } from '../apps/web/src/chat-events.mjs';
import { idleStop } from '../apps/server/idle-stop.mjs';
import { start, call, pause, events, rows, agent, until } from './delegate-helpers.mjs';
import { daemon, restart, root, ledgerPath } from './helpers.mjs';

const MIN = 60_000;
function fake(t) {
  const db = new DatabaseSync(':memory:'); t.after(() => db.close());
  db.exec('CREATE TABLE prefs (key TEXT PRIMARY KEY, value TEXT); CREATE TABLE conversations (id TEXT, session TEXT); CREATE TABLE asks (id TEXT, chat TEXT, at INTEGER, state TEXT, chosen TEXT, act TEXT, due INTEGER, warmOff TEXT)');
  const s = { now: 1_000_000_000, asked: 0, info: { provider: 'claude' }, context: 120_000, live: true, over: false, held: false, asksOn: true, subagent: false, sent: [], lines: 0,
    reply: { usage: { inputTokens: 100, cachedReadTokens: 119_000, cachedWriteTokens: 0 } } };
  s.asked = s.now;
  const chat = { db, info: () => s.info, contextUsed: () => s.context, overLimit: () => s.over, lastRequest: () => s.last, idleLive: () => (s.live ? ['c'] : []),
    ping: (id, text) => { if (!s.live) return null; s.sent.push(text); s.last = s.now; return Promise.resolve(s.reply); }, warmed: () => { s.lines += 1; } };
  s.last = s.now;
  s.warm = createKeepWarm({ chat, now: () => s.now, asksOn: () => s.asksOn, held: () => s.held });
  s.ask = (more = {}) => { const a = { id: 'a', chat: 'c', at: s.asked, state: 'open', chosen: null, act: null, due: null, ...more };
    db.prepare('DELETE FROM asks').run(); db.prepare('INSERT INTO asks VALUES (?, ?, ?, ?, ?, ?, ?, NULL)').run(a.id, a.chat, a.at, a.state, a.chosen, a.act, a.due); };
  s.after = async (minutes) => { s.now += minutes * MIN; await s.warm.tick(() => s.subagent); return s.sent.length; };
  s.db = db;
  s.ask();
  return s;
}

test('one at 55 minutes, again 55 later, none after 8 hours; none past the hour (P9 was off)', async (t) => {
  const s = fake(t);
  assert.equal(await s.after(54), 0);
  assert.equal(await s.after(1), 1);
  assert.equal(s.sent[0], KEEP_WARM_TEXT);
  assert.equal(await s.after(54), 1);
  assert.equal(await s.after(1), 2);
  assert.equal(s.lines, 2);
  for (let i = 0; i < 10; i += 1) await s.after(55);
  assert.equal(s.sent.length, 8, 'the eighth, at 7 h 20 min, is the last under 8 h');
  const late = fake(t);
  assert.equal(await late.after(60), 0, 'the cache is gone: nothing is paid for');
  assert.equal(await late.after(55), 0);
});

test('none unless the chat is long, Claude, idle, not held, under the plan limit, and an Ask still waits', async (t) => {
  const cases = {
    'a subagent mid-work': (s) => { s.subagent = true; }, short: (s) => { s.context = 99_999; }, codex: (s) => { s.info = { provider: 'codex' }; }, profile: (s) => { s.info = { provider: 'claude', profile: 'x' }; },
    archived: (s) => { s.info = { provider: 'claude', archived: true }; }, goal: (s) => { s.info = { provider: 'claude', goal: { condition: 'x' } }; },
    'mid-turn, stopped or busy': (s) => { s.live = false; }, 'lock, pause or closed sprint': (s) => { s.held = true; }, 'plan limit or extra usage': (s) => { s.over = true; },
    'asks off': (s) => { s.asksOn = false; }, 'setting off': (s) => { s.db.prepare("INSERT INTO prefs VALUES ('keep-warm', 'off')").run(); },
    answered: (s) => s.ask({ state: 'answered' }), dismissed: (s) => s.ask({ state: 'withdrawn' }), chosen: (s) => s.ask({ chosen: 'Blue' }),
    "P9's own": (s) => s.ask({ act: '{}' }), 'held for the front chat': (s) => s.ask({ state: 'held' }),
    "the Ask's timer due in 10 min": (s) => s.ask({ due: s.now + 65 * MIN }),
  };
  for (const [name, change] of Object.entries(cases)) {
    const s = fake(t);
    change(s);
    assert.equal(await s.after(55), 0, name);
    assert.equal(s.warm.kept('c'), ['a subagent mid-work', 'mid-turn, stopped or busy', "the Ask's timer due in 10 min"].includes(name), name + ': kept from the idle stop');
  }
});

test('a tool call, a failure or a cold read ends it for the Asks open then', async (t) => {
  for (const [why, reply] of [['tool', { tool: true }], ['failed', { error: 'timeout' }], ['cold', { usage: { inputTokens: 100, cachedReadTokens: 40_000, cachedWriteTokens: 80_000 } }], ['cold', {}]]) {
    const s = fake(t);
    s.reply = reply;
    assert.equal(await s.after(55), 1);
    assert.equal(s.db.prepare('SELECT warmOff FROM asks').get().warmOff, why);
    assert.equal(s.lines, 0);
    assert.equal(await s.after(55), 1, why + ': no more');
  }
});

test('the idle stop spares a chat being kept warm; the memory guard does not', (t) => {
  const stopped = [], at = Date.now();
  const chat = { stopAfter: () => 61, idleLive: () => ['c'], list: () => [{ id: 'c', provider: 'claude', used: at - 3 * 60 * MIN, state: 'running' }], info: () => ({ state: 'running' }),
    isLive: () => true, stopIdle: (id) => { stopped.push(id); return true; }, warmedAt: () => undefined };
  const db = new DatabaseSync(':memory:'); t.after(() => db.close());
  const run = (more) => idleStop({ chat, db, job: () => false, ...more });
  assert.deepEqual(run({ kept: () => true }), []);
  assert.deepEqual(run({ kept: () => true, oldest: 1 }), ['c']);
  assert.deepEqual(run({ kept: () => false }), ['c']);
  chat.warmedAt = () => at - 30 * MIN;
  assert.deepEqual(run({}), [], 'the 61 minutes count from the last keep-warm message');
  assert.deepEqual(run({ oldest: 1 }), ['c']);
});

// A running daemon's chats that wait on an Ask, and what the stand-in agent was sent (files in the chats' shared folder).
async function tools(t, instance) {
  const db = new DatabaseSync(ledgerPath(instance), { timeout: 5000 }); t.after(() => db.close());
  await call(instance, '/asks/setting', 'POST', { on: true });
  const prompt = async (id, text, reply) => { await call(instance, `/chat/${id}/prompt`, 'POST', { text }); await until(instance, (e) => e.conversation === id && e.data?.content?.text?.startsWith(reply)); };
  const age = (id, minutes = 56) => db.prepare('UPDATE events SET at = at - ? WHERE conversation = ?').run(minutes * MIN, id);
  const count = async (id, type) => (await events(instance, id)).filter((e) => e.type === type).length;
  const settle = async (check) => { for (let i = 0; i < 100 && !(await check()); i += 1) await pause(100); return check(); };
  const waiting = async (long = 'long context') => {
    const a = await agent(t, instance);
    await call(instance, `/chat/${a.conversation}/prompt`, 'POST', { text: 'cwd' });
    const said = (await until(instance, (e) => e.conversation === a.conversation && e.data?.content?.text?.startsWith('cwd:'))).hit.data.content.text;
    a.folder = said.slice(said.indexOf('/'));
    for (const name of ['warm.log', 'warm-tool', 'warm-cold', 'warm-slow', 'go']) fs.rmSync(path.join(a.folder, name), { force: true });
    await prompt(a.conversation, long, 'long');
    a.ask = (await a.tool('ask_user', { question: 'Which colour?', ifNoAnswer: 'wait' })).askId;
    await settle(async () => (await count(a.conversation, 'turn-end')) === 3);
    return a;
  };
  const sends = (a) => { try { return fs.readFileSync(path.join(a.folder, 'warm.log'), 'utf8').split('\n').filter(Boolean).length; } catch { return 0; } };
  const off = (a) => db.prepare('SELECT warmOff FROM asks WHERE id = ?').get(a.ask).warmOff;
  return { db, prompt, age, count, settle, waiting, sends, off };
}

test('in the daemon: sent unseen, the chat unmoved, tokens counted; a tool call ends it; an answer sent meanwhile arrives; no agent can turn it on', { timeout: 180000 }, async (t) => {
  const instance = await start(t, { P9_KEEP_WARM_MS: '200' });
  fs.mkdirSync(path.join(instance.workspace, 'forks')); // the agent announces a fork point after every prompt, the keep-warm message too
  const { db, age, count, settle, waiting, sends, off } = await tools(t, instance);

  const a = await waiting();
  age(a.conversation);
  const before = (await rows(instance)).find((c) => c.id === a.conversation), turns = await count(a.conversation, 'turn-end');
  const points = async () => (await events(instance, a.conversation)).filter((e) => e.data?.sessionUpdate === 'cursor_update').length, had = await points();
  assert.ok(await settle(async () => (await count(a.conversation, 'warm')) === 1), 'sent');
  const all = await events(instance, a.conversation), now = (await rows(instance)).find((c) => c.id === a.conversation);
  assert.ok(!all.some((e) => e.data?.content?.text === 'ok' || (e.type === 'user' && e.data.text.startsWith("[p9] Keeping"))), 'nothing of it in the chat');
  assert.equal(await count(a.conversation, 'turn-end'), turns);
  assert.ok(had > 0, 'the chat\'s own turns have fork points');
  assert.equal(await points(), had, 'the keep-warm message\'s fork point is not the chat\'s');
  assert.deepEqual([now.state, now.used, now.raised, now.preview], [before.state, before.used, before.raised, before.preview], 'not use, not unread');
  assert.equal(all.find((e) => e.type === 'usage').data.usage.cachedReadTokens, 149000);
  assert.deepEqual(all.filter((e) => e.type === 'warm').map((e) => e.data.n), [1]);
  assert.ok(all.some((e) => e.data?._meta?.['p9/ledger'] && e.data._meta['_claude/rateLimit']?.unifiedWindows), 'the plan bars still get its reading');
  assert.equal((await call(instance, '/idle-stop', 'POST', { minutes: 61 })).status, 200);
  await pause(500);
  assert.ok(['idle', 'running'].includes((await rows(instance)).find((c) => c.id === a.conversation).state), 'not stopped for sitting idle');
  age(a.conversation);
  assert.ok(await settle(async () => (await count(a.conversation, 'warm')) === 2));
  assert.equal((await events(instance, a.conversation)).filter((e) => e.type === 'warm')[1].data.n, 2);

  // Off stops it at once, and no agent can turn it back on: it has no tool for it and no way into the route.
  assert.deepEqual((await call(instance, '/asks/setting', 'POST', { warm: false })).body, { warm: false });
  assert.equal((await call(instance, '/asks/setting', 'POST', { warm: 'yes' })).status, 400);
  assert.equal((await call(instance, '/asks')).body.warm, false);
  assert.ok((await a.list()).every((name) => !/warm|setting/.test(name)), 'no tool for it');
  age(a.conversation);
  await pause(1000);
  assert.equal(sends(a), 2, 'off');
  await call(instance, '/asks/setting', 'POST', { warm: true });
  assert.ok(await settle(() => sends(a) === 3));

  // The agent lock: nothing.
  await settle(async () => (await count(a.conversation, 'warm')) === 3);
  assert.equal((await call(instance, '/agent-lock', 'POST', { on: true })).status, 200);
  age(a.conversation);
  await pause(1000);
  assert.equal(sends(a), 3, 'locked');
  await call(instance, '/agent-lock', 'POST', { on: false });
  await call(instance, `/asks/${a.ask}/answer`, 'POST', { text: 'Blue', via: 'list' });

  const tooled = await waiting();
  fs.writeFileSync(path.join(tooled.folder, 'warm-tool'), '');
  age(tooled.conversation);
  assert.ok(await settle(() => off(tooled) === 'tool'));
  assert.ok((await events(instance, tooled.conversation)).some((e) => e.data?.toolCallId === 'warm-1' && e.data._meta?.['p9/ledger']), 'a call it made anyway stays on record, as P9\'s own');
  assert.equal(await count(tooled.conversation, 'warm'), 0);

  const slow = await waiting();
  fs.writeFileSync(path.join(slow.folder, 'warm-slow'), '');
  age(slow.conversation);
  assert.ok(await settle(() => sends(slow) === 1));
  const answered = call(instance, `/asks/${slow.ask}/answer`, 'POST', { text: 'Red', via: 'list' });
  await pause(300);
  fs.writeFileSync(path.join(slow.folder, 'go'), '');
  assert.equal((await answered).status, 200);
  await until(instance, (e) => e.conversation === slow.conversation && e.data?.content?.text?.includes('echo:Answer to your Ask: Which colour?\n\nRed'));

  const over = await waiting('long context over');
  age(over.conversation);
  await pause(1000);
  assert.equal(sends(over), 0, 'on extra usage');
});

test('a context size reported with no model call behind it (a reopened Claude chat) is not use, and does not put the keep-warm message off', { timeout: 120000 }, async (t) => {
  const instance = await start(t, { P9_KEEP_WARM_MS: '200' });
  const { db, count, settle, waiting } = await tools(t, instance);
  const a = await waiting('long context late');
  const readings = async () => (await events(instance, a.conversation)).filter((e) => e.data?.sessionUpdate === 'usage_update');
  assert.deepEqual((await readings()).map((e) => e.data._meta?.['p9/ledger'] ?? false), [false], 'one in a turn counts');
  const before = (await rows(instance)).find((c) => c.id === a.conversation);
  fs.writeFileSync(path.join(a.folder, 'report-context'), '');
  assert.ok(await settle(async () => (await readings()).length === 2));
  const late = (await readings())[1], after = (await rows(instance)).find((c) => c.id === a.conversation);
  assert.equal(late.data.used, 150001, 'the context meter gets it');
  assert.equal(late.data._meta?.['p9/ledger'], true);
  assert.deepEqual([after.state, after.used], [before.state, before.used]);
  db.prepare('UPDATE events SET at = at - ? WHERE conversation = ? AND cursor < ?').run(56 * MIN, a.conversation, late.cursor);
  assert.ok(await settle(async () => (await count(a.conversation, 'warm')) === 1), 'sent at 56 minutes from the last real request');
});

test('asking whether a chat may be sent to takes no worker place', (t) => {
  const db = new DatabaseSync(':memory:'); t.after(() => db.close());
  db.exec('CREATE TABLE prefs (key TEXT PRIMARY KEY, value TEXT)');
  let taken = 0;
  const chat = { db, info: () => ({ provider: 'claude' }), contextUsed: () => 120_000, overLimit: () => false, lastRequest: () => Date.now(), askChanged() {} };
  const asks = createAsks({ chat, wake: () => { taken += 1; return { release: () => { taken -= 1; } }; } });
  t.after(asks.stop);
  db.prepare("INSERT INTO prefs VALUES ('asks', 'on')").run();
  db.prepare("INSERT INTO asks (id, chat, folder, provider, question, at, state) VALUES ('a', 'c', '', 'claude', 'q', ?, 'open')").run(Date.now());
  assert.equal(asks.warm.kept('c'), true);
  assert.equal(taken, 0);
});

// Under an update's pass the daemon leaves its agents to the next one (a stand-in systemd, as in idle-stop.test.mjs).
test('an update: a message in flight ends first, and the plan limit is still known', { skip: process.platform !== 'linux' && 'holders are Linux only', timeout: 180000 }, async (t) => {
  const runtime = fs.mkdtempSync(path.join(os.tmpdir(), 'p9-run-')), bin = path.join(runtime, 'bin');
  fs.mkdirSync(path.join(runtime, 'systemd'));
  fs.writeFileSync(path.join(runtime, 'systemd', 'private'), '');
  fs.mkdirSync(bin);
  for (const [name, text] of [['systemd-run', 'while [ "$1" != -- ]; do shift; done; shift; exec "$@"\n'], ['systemctl', 'case " $* " in *" is-active "*) echo inactive; exit 3;; esac\n']]) {
    fs.writeFileSync(path.join(bin, name), '#!/bin/sh\n' + text); fs.chmodSync(path.join(bin, name), 0o755);
  }
  const passes = [];
  t.after(() => { for (const pass of passes) fs.rmSync(pass, { force: true }); }); // each holder stops once no daemon holds it
  t.after(() => fs.rmSync(runtime, { recursive: true, force: true }));
  const first = await daemon(t, undefined, false, async () => ({ args: ['--acp-override', path.join(root, 'test', 'fake-acp-agent.mjs')],
    path: bin + path.delimiter + process.env.PATH, env: { INVOCATION_ID: 'test', XDG_RUNTIME_DIR: runtime, P9_KEEP_WARM_MS: '200' } }));
  const one = await tools(t, first);
  await call(first, '/asks/setting', 'POST', { on: true });
  const limit = await one.waiting(), slow = await one.waiting();
  fs.writeFileSync(path.join(slow.folder, 'warm-slow'), '');
  one.age(slow.conversation);
  assert.ok(await one.settle(() => one.sends(slow) === 1), 'sent, not yet answered');
  await call(first, `/chat/${limit.conversation}/prompt`, 'POST', { text: 'long context over' });
  assert.ok(await one.settle(async () => (await one.count(limit.conversation, 'turn-end')) === 4));
  for (const folder of fs.readdirSync(path.join(runtime, 'p9-holders'))) {
    const pass = path.join(runtime, 'p9-holders', folder, 'pass.json');
    passes.push(pass);
    fs.writeFileSync(pass, JSON.stringify({ deadline: Date.now() + 120_000 }));
  }
  const exited = new Promise((r) => (first.child.exitCode !== null ? r() : first.child.once('exit', r)));
  first.child.kill('SIGTERM');
  await pause(500);
  fs.writeFileSync(path.join(slow.folder, 'go'), '');
  await exited;
  const second = await restart(t, first, 'state-2');
  await pause(2000);
  for (const pass of passes) fs.rmSync(pass, { force: true }); // what the swap does when it is done
  assert.ok(!(await events(second, slow.conversation)).some((e) => e.data?.content?.text === 'ok'), 'the reply is not taken for the agent working on its own');
  one.age(limit.conversation);
  await pause(1500);
  assert.equal(one.sends(limit), 1, 'on extra usage, still');
});

test('a call recorded from a keep-warm message does not show the chat running', () => {
  const s = { id: 'c1', agent: 'claude', state: 'running', events: [], held: [] };
  applyEvent(s, { conversation: 'c1', type: 'update', at: 5, data: { sessionUpdate: 'tool_call', toolCallId: 'w', title: 'Terminal', kind: 'execute', status: 'pending', _meta: { 'p9/ledger': true } } });
  assert.ok(!s.working);
});

test('a keep-warm message never answered does not get a shutdown forced', { timeout: 120000 }, async (t) => {
  const instance = await start(t, { P9_KEEP_WARM_MS: '200' });
  const one = await tools(t, instance);
  const slow = await one.waiting();
  fs.writeFileSync(path.join(slow.folder, 'warm-slow'), '');
  one.age(slow.conversation);
  assert.ok(await one.settle(() => one.sends(slow) === 1), 'sent, not yet answered');
  const exited = new Promise((r) => instance.child.once('exit', r));
  instance.child.kill('SIGTERM');
  assert.equal(await exited, 0);
  assert.ok(one.db.prepare("SELECT 1 FROM prefs WHERE key = 'live-at-shutdown'").get(), 'what was running is written down');
  assert.equal(one.off(slow), null, 'a message a shutdown cut says nothing about the cache');
});
