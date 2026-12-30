// keep-warm.mjs: the one small message to a long chat waiting on an Ask, before its cache hour ends.
// The rules run on a fake clock and chat; the daemon run moves events back in the store instead of waiting.
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { createKeepWarm, hourCache, IDLE_WARM_TEXT, KEEP_WARM_TEXT } from '../apps/server/keep-warm.mjs';
import { createAsks } from '../apps/server/asks.mjs';
import { applyEvent } from '../apps/web/src/chat-events.mjs';
import { ENV } from '../apps/server/agents.mjs';
import { adapterEntry, createChat } from '../apps/server/chat.mjs';
import { openLedger } from '../apps/server/ledger.mjs';
import { createLifecycle } from '../apps/server/lifecycle.mjs';
import { idleStop } from '../apps/server/idle-stop.mjs';
import { start, call, pause, events, rows, agent, until } from './delegate-helpers.mjs';
import { daemon, restart, root, ledgerPath } from './helpers.mjs';

const MIN = 60_000;
function fake(t) {
  const db = new DatabaseSync(':memory:'); t.after(() => db.close());
  db.exec('CREATE TABLE prefs (key TEXT PRIMARY KEY, value TEXT); CREATE TABLE conversations (id TEXT, session TEXT); CREATE TABLE asks (id TEXT, chat TEXT, at INTEGER, state TEXT, chosen TEXT, act TEXT, due INTEGER, warmOff TEXT)');
  const s = { now: 1_000_000_000, asked: 0, info: { provider: 'claude' }, context: 120_000, live: true, over: false, held: false, asksOn: true, subagent: false, sent: [], lines: 0, warmed: 0, spellOver: false, job: false, hidden: false, hour: true,
    reply: { usage: { inputTokens: 100, cachedReadTokens: 119_000, cachedWriteTokens: 0 } } };
  s.asked = s.now;
  const chat = { db, info: () => s.info, contextUsed: () => s.context, overLimit: () => s.over, lastRequest: () => s.last, idleLive: () => (s.live ? ['c'] : []),
    ping: (id, text, compact) => { if (!s.live) return null; s.sent.push(text); s.last = s.now; if (compact) s.spellOver = true; return Promise.resolve(compact ? s.compacting : s.reply); }, warmed: () => { s.lines += 1; s.warmed += 1; },
    hidden: () => s.hidden, idleSpell: () => ({ warmed: s.warmed, over: s.spellOver }), idleOver: () => { s.spellOver = true; } };
  s.last = s.now;
  s.warm = createKeepWarm({ chat, now: () => s.now, asksOn: () => s.asksOn, held: () => s.held, hour: () => s.hour });
  s.ask = (more = {}) => { const a = { id: 'a', chat: 'c', at: s.asked, state: 'open', chosen: null, act: null, due: null, ...more };
    db.prepare('DELETE FROM asks').run(); db.prepare('INSERT INTO asks VALUES (?, ?, ?, ?, ?, ?, ?, NULL)').run(a.id, a.chat, a.at, a.state, a.chosen, a.act, a.due); };
  s.after = async (minutes) => { s.now += minutes * MIN; await s.warm.tick(() => s.subagent, () => s.job); return s.sent.length; };
  s.db = db;
  s.ask();
  return s;
}

describe('keep warm', { concurrency: 3 }, () => {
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

// The Claude adapter compacts a chat over 200,000 tokens at 54 minutes by itself. P9's own setting decides that, so each Claude
// agent starts with the adapter's timer out of reach. The adapter's real code: an update that renames or drops this fails here.
test("the Claude adapter's own idle compaction is off for every agent P9 starts", async () => {
  const { IdleCompaction } = await import(pathToFileURL(path.join(path.dirname(adapterEntry('claude')), 'idle-compaction.js')));
  const armed = (env) => {
    let delay = null;
    const timer = new IdleCompaction({ isBusy: () => false, contextTokens: () => 300_000, settings: () => ({}), compact: async () => {}, log: () => {} }, { env, setTimeout: (run, ms) => { delay = ms; return {}; } });
    timer.noteRequest({ cache_creation: { ephemeral_1h_input_tokens: 1 } }, 'one');
    timer.onIdle();
    return delay / MIN;
  };
  assert.ok(Math.abs(armed({}) - 54) < 1, 'left alone it compacts at 54 minutes');
  assert.ok(armed(ENV.claude) > 24 * 24 * 60, 'with what P9 starts it with, not for over 24 days');
});

// The same with "Compact long idle chats" on and no Ask: a chat the user started, 160,000 tokens.
function idle(t, change = () => {}) {
  const s = fake(t);
  s.db.prepare("DELETE FROM asks").run();
  s.warm.setCompacts(true);
  s.context = 160_000; s.compacting = { compacted: true };
  change(s);
  return s;
}
const worker = (s) => { s.info = { provider: 'claude', parent: 'lead' }; };

test('compacting on: a chat the user started is kept warm 3 times, then compacted once; a worker is compacted at once', async (t) => {
  const s = idle(t);
  assert.equal(await s.after(52), 0);
  assert.equal(await s.after(1), 1, 'at 53 minutes, before a plugin\'s 55');
  for (let i = 0; i < 9; i += 1) await s.after(53);
  assert.deepEqual(s.sent, [IDLE_WARM_TEXT, IDLE_WARM_TEXT, IDLE_WARM_TEXT, '/compact'], 'and no second compaction');
  for (const change of [worker, (x) => { x.info = { provider: 'claude', far: true }; }]) {
    const w = idle(t, change);
    assert.equal(await w.after(52), 0);
    await w.after(1);
    for (let i = 0; i < 3; i += 1) await w.after(53);
    assert.deepEqual(w.sent, ['/compact']);
  }
});

test('compacting on: a chat waiting on an Ask is kept warm for 8 hours, then compacted; the shorter ones only as before', async (t) => {
  for (const change of [() => {}, worker]) {
    const s = idle(t, change);
    s.ask();
    for (let i = 0; i < 12; i += 1) await s.after(53);
    assert.deepEqual(s.sent, [...Array(9).fill(KEEP_WARM_TEXT), '/compact'], 'the ninth at 7 h 57 min');
  }
  const short = idle(t, (s) => { s.context = 149_999; s.ask(); });
  for (let i = 0; i < 12; i += 1) await short.after(53);
  assert.deepEqual(short.sent, Array(9).fill(KEEP_WARM_TEXT), 'under 150,000: kept warm for its Ask, never compacted');
  const five = idle(t, (s) => { s.hour = false; s.ask(); });
  assert.equal(await five.after(53), 0);
  assert.equal(await five.after(2), 1, 'no hour cache known: its Ask is treated as with the setting off');
});

// The transcript Claude Code keeps of a session, each line a request: what it wrote to the 1-hour and the 5-minute cache.
const transcript = (home, session, writes) => {
  const dir = path.join(home, '.claude', 'projects', '-w');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, session + '.jsonl'), writes.map(([hour, five, more]) => JSON.stringify({ type: 'assistant', ...more, message: { usage: { cache_creation: { ephemeral_1h_input_tokens: hour, ephemeral_5m_input_tokens: five } } } })).join('\n') + '\n');
};
test('whether a chat has the 1-hour cache: its newest request that wrote to the cache says; not known is no', (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'p9-hour-')); t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  assert.equal(hourCache('s', home), false, 'no transcripts at all');
  for (const [want, name, writes] of [[true, 'plan', [[900, 0]]], [true, 'a read since', [[900, 0], [0, 0]]], [false, 'API key', [[0, 900]]], [false, 'past the plan since', [[900, 0], [0, 50]]], [false, 'only reads', [[0, 0]]],
    [false, "only a subagent's", [[900, 0, { isSidechain: true }]]], [false, 'empty', []]]) { transcript(home, 's', writes); assert.equal(hourCache('s', home), want, name); }
  for (const session of [null, undefined, 'other', '../-w/s']) assert.equal(hourCache(session, home), false);
});

test('compacting on: nothing is sent to a chat that must be left alone', async (t) => {
  const cases = {
    'setting off': (s) => s.warm.setCompacts(false), short: (s) => { s.context = 149_999; }, 'past the hour': (s) => { s.last -= 7 * MIN; },
    'mid-turn, queued, asking, background task, stopped': (s) => { s.live = false; }, 'a subagent mid-work': (s) => { s.subagent = true; }, 'a command left running': (s) => { s.job = true; },
    archived: (s) => { s.info = { ...s.info, archived: true }; }, 'lock, paused or closed sprint': (s) => { s.held = true; }, goal: (s) => { s.info = { ...s.info, goal: { condition: 'x' } }; },
    profile: (s) => { s.info = { ...s.info, profile: 'x' }; }, 'usage limit': (s) => { s.over = true; }, codex: (s) => { s.info = { ...s.info, provider: 'codex' }; }, "P9's own helper chat": (s) => { s.hidden = true; }, 'a 5-minute cache, or one not known': (s) => { s.hour = false; },
    "an Ask's timer due in 10 min": (s) => { s.ask({ due: s.now + 60 * MIN }); },
  };
  for (const [name, change] of Object.entries(cases)) for (const who of [() => {}, worker]) {
    const s = idle(t, who);
    change(s);
    assert.equal(await s.after(53), 0, name);
  }
});

test('compacting on: a keep-warm that did not work, or a failed compaction, ends it for that idle spell', async (t) => {
  for (const reply of [{ usage: { inputTokens: 100, cachedReadTokens: 40_000, cachedWriteTokens: 80_000 } }, { tool: true }, { error: 'timeout' }]) for (const asking of [false, true]) {
    const s = idle(t, (x) => { x.reply = reply; if (asking) x.ask(); });
    for (let i = 0; i < 12; i += 1) await s.after(53);
    assert.equal(s.sent.length, 1, 'no more, and no compaction');
    assert.equal(s.warm.kept('c'), false);
  }
  const failed = idle(t, (s) => { worker(s); s.compacting = { error: 'timeout' }; });
  for (let i = 0; i < 4; i += 1) await failed.after(53);
  assert.deepEqual(failed.sent, ['/compact']);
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
  const waiting = async (long = 'long context', ask = true) => {
    const a = await agent(t, instance);
    await call(instance, `/chat/${a.conversation}/prompt`, 'POST', { text: 'cwd' });
    const said = (await until(instance, (e) => e.conversation === a.conversation && e.data?.content?.text?.startsWith('cwd:'))).hit.data.content.text;
    a.folder = said.slice(said.indexOf('/'));
    for (const name of ['warm.log', 'warm-tool', 'warm-cold', 'warm-slow', 'compact.log', 'compact-slow', 'compact-fail', 'go']) fs.rmSync(path.join(a.folder, name), { force: true });
    await prompt(a.conversation, long, 'long');
    if (ask) a.ask = (await a.tool('ask_user', { question: 'Which colour?', ifNoAnswer: 'wait' })).askId;
    await settle(async () => (await count(a.conversation, 'turn-end')) === 3);
    return a;
  };
  const sends = (a, log = 'warm.log') => { try { return fs.readFileSync(path.join(a.folder, log), 'utf8').split('\n').filter(Boolean).length; } catch { return 0; } };
  const cache = (id, ...writes) => transcript(instance.directory, db.prepare('SELECT session FROM conversations WHERE id = ?').get(id).session, writes);
  const off = (a) => db.prepare('SELECT warmOff FROM asks WHERE id = ?').get(a.ask).warmOff;
  return { db, prompt, age, count, settle, waiting, sends, off, cache };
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

test('in the daemon, compacting on: 3 times warm, one compaction, the chat unmoved, then stopped; off for a new user', { timeout: 180000 }, async (t) => {
  const instance = await start(t, { P9_KEEP_WARM_MS: '200' });
  const { db, age, count, settle, waiting, sends, prompt, cache } = await tools(t, instance);
  const a = await waiting('long context', false), id = a.conversation, row = async () => (await rows(instance)).find((c) => c.id === id);
  assert.deepEqual((await call(instance, '/idle-compact')).body, { on: false });
  await prompt(id, 'env', 'env:');
  assert.ok((await events(instance, id)).some((e) => e.data?.content?.text?.includes('CLAUDE_AGENT_ACP_IDLE_COMPACT_DELAY_MS')), 'the agent is started with it, the setting off too');
  assert.equal((await call(instance, '/idle-compact', 'POST', { on: 'yes' })).status, 400);
  age(id);
  await pause(1000);
  assert.equal(sends(a) + sends(a, 'compact.log'), 0, 'off: nothing');
  assert.ok((await a.list()).every((name) => !/warm|setting|idle/.test(name)), 'no agent tool for it');
  await call(instance, '/agent-lock', 'POST', { on: true });
  assert.deepEqual((await call(instance, '/idle-compact', 'POST', { on: true })).body, { on: true });
  await pause(1000);
  assert.equal(sends(a), 0, 'locked: nothing');
  await call(instance, '/agent-lock', 'POST', { on: false });
  await pause(1000);
  assert.equal(sends(a), 0, 'nothing says its cache lasts an hour: nothing');
  const before = await row(), ends = await count(id, 'turn-end'), said = await count(id, 'user');
  cache(id, [900, 0]);
  for (const n of [1, 2, 3]) { assert.ok(await settle(async () => (await count(id, 'warm')) === n), 'warm ' + n); age(id); }
  assert.ok(await settle(async () => (await count(id, 'idle-compact')) === 1), 'compacted');
  const all = await events(instance, id), now = await row();
  assert.ok(all.filter((e) => e.type === 'warm').every((e) => e.data.idle));
  assert.deepEqual(all.find((e) => e.type === 'idle-compact').data, { from: 150010, to: 10 });
  assert.equal(all.findLast((e) => e.data?.sessionUpdate === 'usage_update').data.used, 10, 'the context meter gets the new size');
  assert.ok(!all.some((e) => e.data?.title === 'Compact conversation' || e.data?.text === '/compact'), 'nothing else of it in the chat');
  assert.deepEqual([await count(id, 'turn-end'), await count(id, 'user')], [ends, said]);
  assert.deepEqual([now.state, now.raised, now.used, now.preview], [before.state, before.raised - 3 * 56 * MIN, before.used, before.preview], 'not moved, not unread (this test moved it back three times), not use, for the list or for auto-archive');
  age(id);
  await pause(1000);
  assert.deepEqual([sends(a), sends(a, 'compact.log')], [3, 1], 'and nothing more');
  db.prepare('UPDATE conversations SET created = created - ? WHERE id = ?').run(300 * MIN, id);
  assert.equal((await call(instance, '/idle-stop', 'POST', { minutes: 61 })).status, 200);
  assert.ok(await settle(async () => (await row()).state === 'stopped'), 'the idle stop ends it: the compaction did not start its minutes again');
});

test('in the daemon, compacting on: a worker is compacted at once, its starter is not told, a message sent meanwhile goes right after; a failed one is not tried again', { timeout: 180000 }, async (t) => {
  const instance = await start(t, { P9_KEEP_WARM_MS: '200' });
  const { age, count, settle, waiting, sends, prompt, cache } = await tools(t, instance);
  const { folder } = await waiting('long context', false), lead = { ...await agent(t, instance, { mode: 'Auto' }), folder };
  await call(instance, '/idle-compact', 'POST', { on: true });
  const worker = async (key) => { const made = await lead.tool('open_chat', { text: 'cwd', key }), { chat } = made; assert.ok(chat, JSON.stringify(made)); await until(instance, (e) => e.conversation === chat && e.type === 'turn-end'); await prompt(chat, 'long context', 'long'); await settle(async () => (await count(chat, 'turn-end')) === 2); await pause(500); cache(chat, [900, 0]); return chat; };
  const five = await worker('w0');
  cache(five, [0, 900]);
  age(five);
  await pause(1000);
  assert.equal(await count(five, 'idle-compact'), 0, 'a 5-minute cache is long gone: nothing');
  const file = (name) => path.join(lead.folder, name), told = async () => (await events(instance, lead.conversation)).map((e) => e.type + ' ' + JSON.stringify(e.data).slice(0, 200));
  // What the starter hears of its workers' own turns comes some seconds after them: read once each one's has, and nothing new for a second.
  const quiet = async (workers) => { assert.ok(await settle(async () => (await told()).filter((e) => e.includes('ended its turn: long')).length >= workers), 'told of each'); for (let was = await told(); ;) { await pause(1000); const now = await told(); if (now.length === was.length) return now; was = now; } };

  const failing = await worker('w1'), heard = await quiet(2);
  fs.writeFileSync(file('compact-fail'), '');
  age(failing);
  assert.ok(await settle(async () => (await count(failing, 'idle-compact')) === 1));
  assert.deepEqual((await events(instance, failing)).find((e) => e.type === 'idle-compact').data, { off: 'failed' });
  age(failing);
  await pause(1000);
  assert.equal(sends(lead, 'compact.log'), 1, 'not again');
  assert.deepEqual(await told(), heard, 'the chat that started it hears nothing');
  fs.rmSync(file('compact-fail'));

  const slow = await worker('w2'), hears = await quiet(3);
  fs.writeFileSync(file('compact-slow'), '');
  age(slow);
  assert.ok(await settle(() => sends(lead, 'compact.log') === 2));
  assert.equal(sends(lead), 0, 'a worker is not kept warm first');
  assert.equal((await call(instance, '/idle-stop', 'POST', { minutes: 61 })).status, 200);
  await pause(300);
  assert.equal((await rows(instance)).find((c) => c.id === slow).state, 'running', 'not stopped in the middle of it');
  const sent = await call(instance, `/chat/${slow}/prompt`, 'POST', { text: 'hello after it' });
  assert.equal(sent.status, 202, 'taken at once, not kept waiting');
  assert.equal(await count(slow, 'held'), 1, 'and shown as waiting');
  assert.deepEqual(await told(), hears);
  fs.writeFileSync(file('go'), '');
  await until(instance, (e) => e.conversation === slow && e.data?.content?.text?.includes('echo:hello after it'));
  const all = await events(instance, slow), at = (match) => all.findIndex(match);
  assert.equal(all.filter((e) => e.type === 'user' && e.data.text === 'hello after it').length, 1);
  assert.ok(at((e) => e.type === 'idle-compact' && e.data.to === 10) < at((e) => e.type === 'user' && e.data.text === 'hello after it'), 'right after the compaction');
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
async function updating(t) {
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
  return { first, async swap(meanwhile = () => {}) {
    for (const folder of fs.readdirSync(path.join(runtime, 'p9-holders'))) {
      const pass = path.join(runtime, 'p9-holders', folder, 'pass.json');
      passes.push(pass);
      fs.writeFileSync(pass, JSON.stringify({ deadline: Date.now() + 120_000 }));
    }
    const exited = new Promise((r) => (first.child.exitCode !== null ? r() : first.child.once('exit', r)));
    first.child.kill('SIGTERM');
    await pause(500);
    meanwhile();
    await exited;
    const second = await restart(t, first, 'state-2');
    await pause(2000);
    for (const pass of passes) fs.rmSync(pass, { force: true }); // what the swap does when it is done
    return second;
  } };
}
const LINUX = { skip: process.platform !== 'linux' && 'holders are Linux only', timeout: 180000 };
test('an update: a message in flight ends first, and the plan limit is still known', LINUX, async (t) => {
  const { first, swap } = await updating(t);
  const one = await tools(t, first);
  await call(first, '/asks/setting', 'POST', { on: true });
  const limit = await one.waiting(), slow = await one.waiting();
  fs.writeFileSync(path.join(slow.folder, 'warm-slow'), '');
  one.age(slow.conversation);
  assert.ok(await one.settle(() => one.sends(slow) === 1), 'sent, not yet answered');
  await call(first, `/chat/${limit.conversation}/prompt`, 'POST', { text: 'long context over' });
  assert.ok(await one.settle(async () => (await one.count(limit.conversation, 'turn-end')) === 4));
  const second = await swap(() => fs.writeFileSync(path.join(slow.folder, 'go'), ''));
  assert.ok(!(await events(second, slow.conversation)).some((e) => e.data?.content?.text === 'ok'), 'the reply is not taken for the agent working on its own');
  one.age(limit.conversation);
  await pause(1500);
  assert.equal(one.sends(limit), 1, 'on extra usage, still');
});

test('an update that cuts a compaction: the header no longer says Compacting, and a message that waited goes once', LINUX, async (t) => {
  const { first, swap } = await updating(t), one = await tools(t, first);
  const [a, b] = [await one.waiting('long context', false), await one.waiting('long context', false)];
  await call(first, '/idle-compact', 'POST', { on: true });
  for (const c of [a, b]) {
    fs.writeFileSync(path.join(c.folder, 'compact-slow'), '');
    one.cache(c.conversation, [900, 0]);
    one.db.prepare('UPDATE conversations SET parent = ? WHERE id = ?').run('00000000-0000-4000-8000-0000000000aa', c.conversation);
    one.age(c.conversation);
    assert.ok(await one.settle(async () => (await one.count(c.conversation, 'idle-compacting')) === 1));
  }
  one.db.prepare('UPDATE conversations SET parent = NULL WHERE id = ?').run(b.conversation); // no such chat: its message would be refused
  assert.equal((await call(first, `/chat/${b.conversation}/prompt`, 'POST', { text: 'first' })).status, 202);
  const second = await swap(() => { for (const c of [a, b]) for (const name of ['compact-fail', 'go']) fs.writeFileSync(path.join(c.folder, name), ''); });
  const all = await events(second, a.conversation), s = { id: a.conversation, agent: 'claude', state: 'running', events: [], held: [] };
  for (const e of all) applyEvent(s, e);
  assert.ok(!all.some((e) => e.type === 'stopped'), 'the update kept its agent');
  assert.deepEqual([s.compacting, ...['idle-compacting', 'idle-compact'].map((type) => all.filter((e) => e.type === type).map((e) => e.data))], [false, [{}], [{ off: 'failed' }]], 'ended, and not tried again');
  assert.ok(!s.events.some((e) => /^Compacted/.test(e.text ?? '')), 'and no line');
  assert.ok(await one.settle(async () => (await saidIn(second, b.conversation)).length === 1), 'the message that waited');
  await pause(1500);
  assert.deepEqual(await saidIn(second, b.conversation), ['first'], 'once');
});

test('an update in the middle of it: the next P9 goes on with the count, then compacts', LINUX, async (t) => {
  const { first, swap } = await updating(t);
  const one = await tools(t, first), a = await one.waiting('long context', false), id = a.conversation;
  one.cache(id, [900, 0]);
  await call(first, '/idle-compact', 'POST', { on: true });
  for (const n of [1, 2]) { one.age(id); assert.ok(await one.settle(async () => (await one.count(id, 'warm')) === n)); }
  const second = await swap(), type = async (name) => (await events(second, id)).filter((e) => e.type === name);
  one.age(id);
  assert.ok(await one.settle(async () => (await type('warm')).length === 3));
  assert.equal((await type('warm'))[2].data.n, 3);
  one.age(id);
  assert.ok(await one.settle(async () => (await type('idle-compact')).length === 1));
  assert.equal((await type('warm')).length, 3);
});

// Chats another chat started, which P9 is compacting now (held until the file 'go').
async function compacting(t) {
  const instance = await start(t, { P9_KEEP_WARM_MS: '200' }), one = await tools(t, instance);
  const chat = async () => {
    const a = await one.waiting('long context', false), id = a.conversation;
    one.db.prepare('UPDATE conversations SET parent = ? WHERE id = ?').run('00000000-0000-4000-8000-0000000000aa', id);
    fs.writeFileSync(path.join(a.folder, 'compact-slow'), '');
    one.cache(id, [900, 0]);
    one.age(id);
    assert.ok(await one.settle(() => one.sends(a, 'compact.log') === 1));
    one.db.prepare('UPDATE conversations SET parent = NULL WHERE id = ?').run(id); // no such chat: its messages would be refused
    return { id, go: () => fs.writeFileSync(path.join(a.folder, 'go'), ''), send: async (text) => { const r = await call(instance, `/chat/${id}/prompt`, 'POST', { text }); assert.equal(r.status, 202); return r.body.held; } };
  };
  await call(instance, '/idle-compact', 'POST', { on: true });
  return { instance, one, chat };
}
const saidIn = async (instance, id) => (await events(instance, id)).filter((e) => e.type === 'user' && /^(first|second)$/.test(e.data.text)).map((e) => e.data.text);

test('a message sent now during a compaction goes first, with one row; a Stop then hands back what waits', { timeout: 180000 }, async (t) => {
  const { instance, one, chat } = await compacting(t), a = await chat();
  await a.send('first');
  const second = await a.send('second');
  assert.equal((await call(instance, `/chat/${a.id}/unhold`, 'POST', { held: second, now: true })).status, 200);
  const window = async (id = a.id) => { const s = { id, agent: 'claude', state: 'running', events: [], held: [] }; for (const e of await events(instance, id)) applyEvent(s, e); return s; };
  assert.equal((await window()).compacting, true, 'the header says Compacting');
  assert.deepEqual((await window()).held.map((h) => [h.text, h.compacting]), [['first', true], ['second', true]], 'one row each, waiting for the compaction');
  assert.equal(await one.count(a.id, 'idle-compact'), 0, 'it goes on');
  a.go();
  await one.settle(async () => (await saidIn(instance, a.id)).length === 2);
  assert.deepEqual(await saidIn(instance, a.id), ['second', 'first']);
  assert.ok((await events(instance, a.id)).find((e) => e.type === 'idle-compact').data.to);
  assert.deepEqual([(await window()).held, (await window()).compacting], [[], false]);

  const b = await chat();
  await b.send('first');
  assert.equal((await call(instance, `/chat/${b.id}/stop`, 'POST', {})).status, 200);
  await one.settle(async () => (await one.count(b.id, 'unheld')) === 1);
  assert.deepEqual((await events(instance, b.id)).filter((e) => e.type === 'unheld').map((e) => e.data.text), ['first']);
  await pause(500);
  assert.deepEqual(await saidIn(instance, b.id), [], 'handed back, not sent');
  assert.equal((await window(b.id)).compacting, false, 'a Stop ends it in the header too');
});

test('a P9 restart during a compaction sends the message that waited, once', { timeout: 180000 }, async (t) => {
  const { instance, one, chat } = await compacting(t), a = await chat();
  await a.send('first');
  const exited = new Promise((r) => instance.child.once('exit', r));
  instance.child.kill('SIGTERM');
  await exited;
  a.go();
  const second = await restart(t, instance, 'state-2');
  assert.ok(await one.settle(async () => (await saidIn(second, a.id)).length === 1), 'sent');
  await pause(1500);
  assert.deepEqual(await saidIn(second, a.id), ['first'], 'once');
});

// The daemon's own chats, with the stand-in agent, called with no HTTP between.
// Each has its own instance name: a shutdown stops every agent left under its name, so a shared one stops a neighbour's.
async function inside(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'p9-squeeze-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const ledger = openLedger(path.join(dir, 'ledger.db')), db = ledger.db;
  const chat = createChat({ ledger, workspace: dir, adapterOverride: path.join(root, 'test', 'fake-acp-agent.mjs'), instance: path.basename(dir), lifecycle: createLifecycle() });
  t.after(() => chat.shutdown());
  const all = (id) => db.prepare('SELECT type, data FROM events WHERE conversation = ? ORDER BY cursor').all(id).map((e) => ({ type: e.type, data: JSON.parse(e.data) }));
  const settle = async (check) => { for (let i = 0; i < 200 && !check(); i += 1) await pause(50); return check(); };
  const long = async () => { const id = (await chat.create({ provider: 'claude' })).conversation; assert.equal((await chat.prompt(id, { text: 'long context' })).status, 202);
    assert.ok(await settle(() => all(id).some((e) => e.type === 'turn-end') && chat.idleLive().includes(id)));
    db.prepare('UPDATE events SET at = at - ? WHERE conversation = ?').run(70 * MIN, id); db.prepare('UPDATE conversations SET created = created - ? WHERE id = ?').run(70 * MIN, id); return id; };
  const file = (name) => path.join(dir, name), stop = (more) => idleStop({ chat, db, job: () => false, ...more });
  const said = (id, text) => all(id).filter((e) => e.type === 'user' && e.data.text === text).length;
  return { chat, db, all, settle, long, file, stop, said };
}

test('nothing is started beside a message on its way in', { timeout: 60000 }, async (t) => {
  const { chat, long, settle, said } = await inside(t), id = await long();
  const sent = chat.prompt(id, { text: 'first' });
  assert.equal(chat.ping(id, '/compact', true), null);
  assert.equal((await sent).status, 202);
  assert.ok(await settle(() => said(id, 'first') === 1));
});

test('a call the agent makes after its compaction is recorded and cancelled; one from before it, sent again, is not', { timeout: 60000 }, async (t) => {
  const { chat, db, all, long, file } = await inside(t), id = await long();
  db.prepare('INSERT INTO events (conversation, type, data, at) VALUES (?, ?, ?, ?)').run(id, 'update', JSON.stringify({ sessionUpdate: 'tool_call', toolCallId: 'seen-1', title: 'Terminal', status: 'completed' }), Date.now());
  fs.writeFileSync(file('compact-more'), '');
  const reply = await chat.ping(id, '/compact', true), calls = all(id).filter((e) => e.data?.toolCallId);
  assert.deepEqual([reply.tool, reply.compacted], [true, true]);
  assert.deepEqual(calls.map((e) => [e.data.toolCallId, e.data._meta?.['p9/ledger'] ?? false]), [['seen-1', false], ['new-1', true]]);
  assert.ok(fs.existsSync(file('cancel-seen')));
});

test('during a compaction the memory guard may stop the chat, the idle stop never does; a message is not lost', { timeout: 60000 }, async (t) => {
  const { chat, long, settle, file, stop, said } = await inside(t), [a, b] = [await long(), await long()];
  fs.writeFileSync(file('compact-slow'), '');
  const first = chat.ping(a, '/compact', true), second = chat.ping(b, '/compact', true);
  assert.deepEqual(stop({}), [], 'the idle stop');
  // One waits behind b's compaction: b is in use now, so the guard takes only a.
  assert.equal((await chat.prompt(b, { text: 'first' })).status, 202);
  assert.deepEqual(stop({ oldest: 2 }), [a], 'the memory guard');
  // One sent to a as it stops goes once it has stopped.
  const sent = chat.prompt(a, { text: 'second' });
  assert.ok((await first).error || (await first).compacted === undefined);
  fs.writeFileSync(file('go'), '');
  assert.equal((await sent).status, 202);
  await second;
  assert.ok(await settle(() => said(a, 'second') === 1 && said(b, 'first') === 1), 'both sent');
  await pause(500);
  assert.deepEqual([said(a, 'second'), said(b, 'first')], [1, 1], 'once');
});

test('a chat P9 compacted shows one line, in place of how often it was kept warm', () => {
  const s = { id: 'c1', agent: 'claude', state: 'running', events: [], held: [], used: 1 }, at = new Date(2026, 0, 5, 14, 5).getTime();
  const told = (type, data) => { applyEvent(s, { conversation: 'c1', type, at, data }); return s.events.map((e) => e.text); };
  assert.deepEqual(told('warm', { n: 1, idle: true }), ['Kept warm once while idle']);
  assert.deepEqual(told('warm', { n: 3, idle: true }), ['Kept warm 3 times while idle']);
  const [line, ...more] = told('idle-compact', { from: 342_100, to: 47_900 });
  assert.match(line, /^Compacted while idle, 342k to 48k · /);
  assert.deepEqual(more, []);
  assert.equal(told('idle-compact', { off: 'failed' }).length, 1, 'one that failed shows nothing');
  assert.equal(s.used, 1, 'not use');
  assert.ok(!s.working);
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
});
