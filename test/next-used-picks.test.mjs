// When a mode, model or effort picked in /next is used up: once the message that carried it no longer waits, and not
// before, whatever the page reads. The page's store runs against the daemon's own event store, on a phone and on a computer.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { remoteDaemon, root } from './helpers.mjs';
import { chatRoutes } from '../apps/desktop/chat-routes.mjs';
import { openLedger } from '../apps/server/ledger.mjs';
import { createFakeStore } from '../apps/web/src/next/fake-store.mjs';
import { createLiveStore } from '../apps/web/src/next/live-store.mjs';

const X = '11111111-1111-4111-8111-111111111111', pause = ms => new Promise(r => setTimeout(r, ms));
const opt = (...v) => v.map(value => ({ value, name: value })), kept = o => ({ getItem: k => o[k] ?? null, setItem: (k, v) => { o[k] = String(v); }, removeItem: k => { delete o[k]; }, key: i => Object.keys(o)[i] ?? null, get length() { return Object.keys(o).length; } });
const until = async (f, what) => { for (let i = 0; i < 1000; i++) { if (f()) return; await pause(10); } assert.fail('never: ' + what); };
const mode = name => ['mode', { name }], config = (model, effort) => ['config', { model: { current: model, options: opt('quick', 'deep') }, pickers: [{ id: 'effort', name: 'Effort', category: 'thought_level', current: effort, options: opt('low', 'high') }] }];
const user = (text, held) => ['user', { text, ...(held && { held: [held] }) }], end = ['turn-end', { stopReason: 'end_turn' }];
const tools = (n, by) => Array.from({ length: n }, (_, i) => ['update', { sessionUpdate: 'tool_call', toolCallId: by + i, title: 'Run', kind: 'execute', status: 'completed' }]);
const waits = (id, text = id) => ['held', { id, text, when: 'queue' }], back = (id, why = 'stopped', text = id) => ['unheld', { id, text, why }];
const FIRST = [user('one'), config('quick', 'low'), mode('Manual'), end];
// Set to another mode elsewhere, with a turn of n tool calls: more than one read holds, the report of the pick is cut off.
const elsewhere = (n = 0, m = 'Plan') => [user('elsewhere'), config('quick', 'low'), mode(m), ...tools(n, 'e'), end];
const LONG = { false: 230, true: 40 };

async function page(t, phone, first = FIRST, state = 'idle', peer = false) {
  const as = { sessionStorage: kept({}), localStorage: kept({}), document: { hidden: false, visibilityState: 'visible', hasFocus: () => true, addEventListener() {}, removeEventListener() {}, querySelector: q => phone && q.includes('p9-remote') ? {} : null } };
  const was = Object.keys(as).map(k => [k, Object.getOwnPropertyDescriptor(globalThis, k)]);
  for (const [k, value] of Object.entries(as)) Object.defineProperty(globalThis, k, { configurable: true, writable: true, value });
  t.after(() => { for (const [k, d] of was) if (d) Object.defineProperty(globalThis, k, d); else delete globalThis[k]; });
  const db = openLedger(':memory:'), add = (...e) => { for (const [type, data] of e) db.append(X, type, data); }; add(...first);
  const row = { id: X, provider: 'claude', title: 'One', folder: '/w', project: null, created: 1, used: 9e12, state, sent: true }, sent = [], gate = {};
  const top = () => db.tail([], undefined, 1).cursor; let stop = false, reply = { status: 202, body: { turn: 't' } }, asleep = false;
  const call = async (a, x) => {
    if (a === 'list') { await gate.list; return { status: 200, body: { conversations: [row], cursor: top() } }; }
    if (a === 'projects') return { status: 200, body: { projects: [] } };
    if (a === 'agents') return { status: 200, body: { agents: [{ id: 'claude', name: 'Claude', modes: opt('Manual', 'Plan', 'Auto') }] } };
    if (a === 'prompt') { sent.push(x); const now = reply; await gate.prompt; return now; }
    if (a === 'events' && x.only?.length) await gate.read;
    if (a === 'events' && x.only) return { status: 200, body: x.after ? db.of(x.only, x.after, x.until) : db.tail(x.only, x.until, x.tail) };
    if (a === 'events') { while (!stop && (asleep || top() <= x.after)) await pause(5); return { status: 200, body: { events: stop ? [] : db.after(x.after), cursor: top() } }; }
    return { status: 404, body: { error: 'not-found' } };
  };
  let s; const open = () => { const now = s = createLiveStore(createFakeStore(), call, 5000, undefined, undefined, undefined, peer).start(); t.after(() => { stop = true; now.stop(); }); }; open();
  const chat = () => s.getState().chats.find(c => c.id === X), hold = k => { let go; gate[k] = new Promise(r => { go = () => { gate[k] = null; r(); }; }); t.after(go); return go; };
  const ready = async () => { await until(() => s.getState().activeChatId === X && chat()?.loading === false && s.getState().modelMenu.permissions.length, 'the chat is read'); await pause(60); };
  const w = {
    add, row, hold, ready, sent, chat, store: () => s,
    menu: () => { const { permission, modelId, effort } = s.getState().modelConfig; return [permission, modelId, effort]; },
    said: () => chat().pickNote ?? '',
    pick: p => { s.setModelConfig(p); if (s.getState().modeAsk) s.answerMode('yes'); },
    // held: the ID the daemon says it waits under; none: it runs at once.
    send: async (text, held, body) => { reply = { status: 202, body: body ?? (held ? { held, when: 'queue' } : { turn: 't' }) }; if (held) add(waits(held, text)); assert.equal(await s.sendMessage(X, text), null); const { mode: m, model, config: c } = sent.at(-1); return [m, model, c?.effort]; },
    answer: held => { reply = { status: 202, body: { held, when: 'queue' } }; },
    refused: text => { reply = { status: 409, body: { error: 'agent-lock-on' } }; return s.sendMessage(X, text); },
    sleep: () => { asleep = true; }, wake: async (...e) => { asleep = true; add(...e); await s.reload(); await ready(); asleep = false; },
    // The app opened anew on the phone: its saved chats are on the screen while the list is held back.
    reopen: async () => { await pause(500); s.stop(); const go = hold('list'); open(); await until(() => s.getState().activeChatId === X, 'the saved chat'); return go; },
  };
  await until(chat, 'the list'); s.selectChat(X); await ready(); return w;
}
const LEFT = what => `${what} is no longer picked: its message left the queue.`;
const both = (name, run) => { for (const phone of [false, true]) test(`used picks: ${name} (${phone ? 'phone' : 'computer'})`, t => run(t, phone)); };

both('a pick sent straight away is over after a gap, however long the later turn', async (t, phone) => {
  for (const n of [5, LONG[phone]]) {
    const w = await page(t, phone); w.sleep();
    w.pick({ permission: 'Auto' }); w.pick({ modelId: 'deep' }); w.pick({ effort: 'high' }); await w.send('first');
    await w.wake(user('first'), config('deep', 'high'), mode('Auto'), end, ...elsewhere(n));
    assert.deepEqual([w.menu(), w.said(), await w.send('next')], [['Plan', 'quick', 'low'], '', ['Plan', undefined, undefined]], `${n} tool calls`);
  }
});

both('a pick whose message waited and ran is over, without a word while its turn can be read', async (t, phone) => {
  const w = await page(t, phone, FIRST, 'turn'); w.sleep();
  w.pick({ permission: 'Auto' }); await w.send('first', 'h1');
  await w.wake(user('first', 'h1'), mode('Auto'), end, ...elsewhere(5));
  assert.deepEqual([w.menu()[0], w.said(), (await w.send('next'))[0]], ['Plan', '', 'Plan']);
});

both('a pick whose message left the queue out of sight is over, and a line says so when the chat is on another', async (t, phone) => {
  for (const gone of [[user('first', 'h1'), mode('Auto'), end], [back('h1', 'refused', 'first')]]) {
    const w = await page(t, phone, FIRST, 'turn'); w.sleep();
    w.pick({ permission: 'Auto' }); await w.send('first', 'h1');
    await w.wake(...gone, ...elsewhere(LONG[phone]));
    assert.deepEqual([w.menu()[0], w.said()], ['Plan', LEFT('Auto')]);
    assert.equal((await w.send('next'))[0], 'Plan'); assert.equal(w.said(), '', 'it goes with the next send');
  }
  const w = await page(t, phone, FIRST, 'turn'); w.sleep();
  w.pick({ permission: 'Auto' }); await w.send('first', 'h1');
  await w.wake(user('first', 'h1'), mode('Auto'), end, ...elsewhere(LONG[phone], 'Auto'));
  assert.deepEqual([w.menu()[0], w.said()], ['Auto', ''], 'nothing to say: the chat is on it');
});

both('a pick stays while its message waits, whatever the chat did meanwhile', async (t, phone) => {
  for (const n of [5, LONG[phone]]) {
    const w = await page(t, phone, FIRST, 'turn'); w.sleep();
    w.pick({ permission: 'Auto' }); w.pick({ modelId: 'deep' }); w.pick({ effort: 'high' }); await w.send('first', 'h1');
    await w.wake(user('other'), config('deep', 'high'), mode('Auto'), end, ...elsewhere(n));
    assert.deepEqual([w.menu(), w.said(), await w.send('next', 'h2')], [['Auto', 'deep', 'high'], '', ['Auto', 'deep', 'high']], `${n} tool calls`);
  }
});

both('a pick whose message was handed back where the page can see it stays', async (t, phone) => {
  const awake = await page(t, phone, FIRST, 'turn');
  awake.pick({ permission: 'Plan' }); await awake.send('first', 'h1'); awake.add(back('h1', 'stopped', 'first')); await pause(80);
  assert.deepEqual([awake.menu()[0], (await awake.send('next'))[0]], ['Plan', 'Plan'], 'awake');
  const slept = await page(t, phone, FIRST, 'turn'); slept.sleep();
  slept.pick({ permission: 'Plan' }); await slept.send('first', 'h1');
  await slept.wake(mode('Plan'), mode('Auto'), back('h1', 'stopped', 'first'));
  assert.deepEqual([slept.menu()[0], (await slept.send('next'))[0]], ['Plan', 'Plan'], 'after a gap');
});

both('a pick made after the send, also the same one again, is a new one', async (t, phone) => {
  const again = async (w, during) => { // during: while the missed history is still on its way
    w.sleep(); w.pick({ permission: 'Auto' }); await w.send('first', 'h1');
    const repick = () => { w.pick({ permission: 'Plan' }); w.pick({ permission: 'Auto' }); }; if (!during) repick();
    const go = during && w.hold('read'), woke = w.wake(user('first', 'h1'), mode('Auto'), end, ...elsewhere(LONG[phone]));
    if (during) { await pause(80); repick(); go(); } await woke;
    assert.deepEqual([w.menu()[0], w.said(), (await w.send('next'))[0]], ['Auto', '', 'Auto'], during ? 'in the read' : 'before the gap');
  };
  await again(await page(t, phone, FIRST, 'turn'), false); await again(await page(t, phone, FIRST, 'turn'), true);
});

// The chat was in Plan before and is in Auto now, and its agent works: no older report of Plan ends a Plan picked now.
const EARLIER = [user('mine one'), mode('Plan'), end, user('mine two'), mode('Auto')];
for (const [when, run] of Object.entries({
  'before the page knows it is behind': async (w, sent) => { w.add(...EARLIER); await sent(); await w.wake(); },
  'while the list is on its way': async (w, sent) => { w.add(...EARLIER); const go = w.hold('list'), woke = w.wake(); await pause(60); await sent(); go(); await woke; },
  'while the missed history is on its way': async (w, sent) => { w.add(...EARLIER); const go = w.hold('read'), woke = w.wake(); await pause(80); await sent(); go(); await woke; },
})) both(`a pick sent ${when} stays for the next message`, async (t, phone) => {
  const w = await page(t, phone, FIRST, 'turn'); w.sleep();
  // On a computer nothing goes out while the history is read, so there only the pick is made then.
  await run(w, async () => { w.pick({ permission: 'Plan' }); if (!phone && when.includes('history')) return; assert.equal((await w.send('plan it', 'h1'))[0], 'Plan'); });
  assert.deepEqual([w.menu()[0], (await w.send('next', 'h2'))[0]], ['Plan', 'Plan']);
});

test('used picks: a pick sent from the saved list of a phone just opened stays for the next message', async (t) => {
  const w = await page(t, true, [...FIRST, ...EARLIER], 'turn'), go = await w.reopen();
  w.pick({ permission: 'Plan' }); assert.equal((await w.send('plan it', 'h1'))[0], 'Plan'); go(); await w.ready();
  assert.deepEqual([w.menu()[0], (await w.send('next', 'h2'))[0]], ['Plan', 'Plan']);
});

both('two sends in a row with different picks: the last one stays until its own message ran', async (t, phone) => {
  const w = await page(t, phone, FIRST, 'turn'); w.sleep();
  w.pick({ permission: 'Auto' }); await w.send('first', 'h1'); w.pick({ permission: 'Plan' }); await w.send('second', 'h2');
  await w.wake(user('first', 'h1'), mode('Auto'), ...tools(LONG[phone], 'f'));
  assert.deepEqual([w.menu()[0], w.said()], ['Plan', ''], 'the second still waits'); w.sleep();
  await w.wake(end, user('second', 'h2'), mode('Plan'), end, ...elsewhere(LONG[phone], 'Auto'));
  assert.deepEqual([w.menu()[0], w.said(), (await w.send('next'))[0]], ['Auto', LEFT('Plan'), 'Auto'], 'and then went');
});

both('a refused send used nothing', async (t, phone) => {
  const w = await page(t, phone); w.sleep(); w.pick({ permission: 'Plan' });
  assert.notEqual(await w.refused('first'), null);
  await w.wake(user('e'), mode('Plan'), end, ...elsewhere(5, 'Auto'));
  assert.equal(w.menu()[0], 'Plan');
});

both('a daemon that does not say how it took the message: the pick is kept, not lost', async (t, phone) => {
  const w = await page(t, phone, FIRST, 'turn'); w.sleep(); w.pick({ permission: 'Plan' }); await w.send('first', null, {});
  await w.wake(user('first'), mode('Plan'), end, ...elsewhere(LONG[phone], 'Auto'));
  assert.deepEqual([w.menu()[0], w.said(), (await w.send('next'))[0]], ['Plan', '', 'Plan']);
});

both('the same pick made again while the send is still on its way is a new one', async (t, phone) => {
  const w = await page(t, phone, FIRST, 'turn'); w.sleep(); w.pick({ permission: 'Auto' });
  const go = w.hold('prompt'), sent = w.send('first', 'h1'); await pause(30);
  w.pick({ permission: 'Plan' }); w.pick({ permission: 'Auto' }); go(); await sent;
  await w.wake(user('first', 'h1'), mode('Auto'), end, ...elsewhere(LONG[phone]));
  assert.deepEqual([w.menu()[0], w.said()], ['Auto', '']);
});

both('awake: a pick is over as its message goes, and one made again after the send outlives both messages', async (t, phone) => {
  const w = await page(t, phone, FIRST, 'turn');
  w.pick({ permission: 'Auto' }); await w.send('first', 'h1'); await pause(40);
  w.add(user('first', 'h1'), mode('Auto')); await pause(40); w.add(...elsewhere()); await pause(40);
  assert.deepEqual([w.menu()[0], w.said()], ['Plan', ''], 'used');
  const x = await page(t, phone, [...FIRST, user('running')], 'turn');
  x.pick({ permission: 'Auto' }); await x.send('first', 'h1'); x.pick({ permission: 'Plan' }); await x.send('second', 'h2'); x.pick({ permission: 'Auto' }); await pause(40);
  x.add(end, user('first', 'h1'), mode('Auto')); await pause(40); x.add(end, user('second', 'h2'), mode('Plan')); await pause(40);
  assert.deepEqual([x.menu()[0], (await x.send('third', 'h3'))[0]], ['Auto', 'Auto'], 'the third is the user\'s last pick');
});

both('awake: another message that takes the chat to the picked mode and back uses nothing while the pick\'s own waits', async (t, phone) => {
  const w = await page(t, phone, [...FIRST, user('running')], 'turn');
  w.pick({ permission: 'Auto' }); w.pick({ modelId: 'deep' }); await w.send('first', 'h1'); await pause(40);
  w.add(end, user('other'), config('deep', 'low'), mode('Auto')); await pause(40); w.add(end, user('more'), config('quick', 'low'), mode('Plan')); await pause(40);
  assert.deepEqual([w.menu().slice(0, 2), (await w.send('next', 'h2')).slice(0, 2)], [['Auto', 'deep'], ['Auto', 'deep']]);
});

both('awake: the mode the chat is in, picked while a message in another one waits, is for the next message', async (t, phone) => {
  const w = await page(t, phone, [...FIRST, user('running')], 'turn');
  w.pick({ permission: 'Auto' }); await w.send('first', 'h1'); w.pick({ permission: 'Manual' }); await pause(40);
  w.add(end, user('first', 'h1'), mode('Auto')); await pause(40);
  assert.deepEqual([w.menu()[0], (await w.send('next', 'h2'))[0]], ['Manual', 'Manual']);
});

// A chat on Auto whose agent works, and a message with Plan, a model and an effort waiting behind it.
const waiting = async (t, phone) => {
  const w = await page(t, phone, [user('one'), config('quick', 'low'), mode('Auto'), end, user('running')], 'turn');
  w.pick({ permission: 'Plan' }); w.pick({ modelId: 'deep' }); w.pick({ effort: 'high' });
  assert.deepEqual(await w.send('plan it', 'h1'), ALL); await pause(40); return w;
};
const ALL = ['Plan', 'deep', 'high'], ON = [config('deep', 'high'), mode('Plan')], failed = [['error', { message: 'Mode plan could not be set; nothing was sent.', ends: true }], back('h1', 'mode-failed', 'plan it')];
const notices = w => w.chat().messages.filter(m => /Mode is now/.test(m.divider ?? m.text ?? '')).map(m => m.divider ?? m.text);

both('the message is sent and its settings are not in yet: a second one goes with them too, and then they are over', async (t, phone) => {
  const w = await waiting(t, phone); w.add(end, user('plan it', 'h1')); await pause(60);
  assert.deepEqual([w.menu(), await w.send('second', 'h2')], [ALL, ALL]);
  const x = await waiting(t, phone); x.add(end, user('plan it', 'h1')); await pause(40); x.add(...ON); await pause(40);
  assert.deepEqual(notices(x), ['Mode is now Plan.'], 'said once');
  x.add(end, ...elsewhere(2, 'Auto')); await pause(60);
  assert.deepEqual([x.menu(), x.said(), await x.send('next')], [['Auto', 'quick', 'low'], '', ['Auto', undefined, undefined]], 'over');
});

both('the settings cannot be set: the picks are kept for the next try', async (t, phone) => {
  const w = await waiting(t, phone); w.add(end, user('plan it', 'h1')); await pause(40); w.add(...failed); await pause(60);
  assert.deepEqual([w.menu(), await w.send('plan it')], [ALL, ALL], 'awake');
  const x = await waiting(t, phone); x.sleep(); await x.wake(end, user('plan it', 'h1'), ...failed);
  assert.deepEqual([x.menu(), x.said(), await x.send('plan it')], [ALL, '', ALL], 'after a gap');
});

both('the history is read between the message and its settings: the picks stay until those are in', async (t, phone) => {
  const w = await waiting(t, phone); w.sleep(); await w.wake(end, user('plan it', 'h1'));
  assert.deepEqual([w.menu(), w.said()], [ALL, '']);
  w.add(...ON); await pause(40); w.add(end, ...elsewhere(2, 'Auto')); await pause(60);
  assert.deepEqual([w.menu(), w.said()], [['Auto', 'quick', 'low'], '']);
});

both('read with its settings in, the pick is over: another mode set before the turn says anything does not bring it back', async (t, phone) => {
  const w = await waiting(t, phone); w.sleep(); await w.wake(end, user('plan it', 'h1'), ...ON); w.add(mode('Auto')); await pause(60);
  assert.deepEqual([w.menu(), w.said()], [['Auto', 'deep', 'high'], '']);
});

both('the agent goes on with another model than the one picked: the pick is over with the turn\'s first output, or its end', async (t, phone) => {
  for (const first of [tools(1, 'o'), [end]]) {
    const w = await waiting(t, phone); w.add(end, user('plan it', 'h1'), config('quick', 'high'), mode('Plan')); await pause(40);
    assert.equal(w.menu()[1], 'deep', 'nothing said yet'); w.add(...first); await pause(40);
    assert.deepEqual(w.menu(), ['Plan', 'quick', 'high']);
  }
});

both('the message was sent before its own answer came: its picks still stay until its settings are in', async (t, phone) => {
  for (const [then, menu] of [[ON, ['Auto', 'quick', 'low']], [failed, ALL]]) {
    const w = await page(t, phone, [user('one'), config('quick', 'low'), mode('Auto'), end, user('running')], 'turn');
    w.pick({ permission: 'Plan' }); w.pick({ modelId: 'deep' }); w.pick({ effort: 'high' });
    const go = w.hold('prompt'), sent = w.send('plan it', 'h1'); await pause(30); w.add(end, user('plan it', 'h1')); await pause(40); go(); await sent;
    assert.deepEqual(w.menu(), ALL); w.add(...then); await pause(40);
    if (then === ON) { w.add(end, ...elsewhere(2, 'Auto')); await pause(60); }
    assert.deepEqual(w.menu(), menu);
  }
});

both('a plan approved in the message\'s own turn, read after a gap, does not bring Plan back', async (t, phone) => {
  const w = await waiting(t, phone); w.sleep(); await w.wake(end, user('plan it', 'h1'), ...ON, ...tools(2, 'p'), mode('Auto'));
  assert.deepEqual([w.menu()[0], w.said()], ['Auto', '']);
});

both('a reload asks about a pick of the mode the chat is in, made while a message in another one waits', async (t, phone) => {
  const w = await page(t, phone, [...FIRST, user('running')], 'turn');
  w.pick({ permission: 'Auto' }); await w.send('first', 'h1'); w.pick({ permission: 'Manual' }); await pause(40);
  assert.equal(w.store().picked(), true);
});

// The page's store on a real daemon with the stand-in agent, so the order of the events is the daemon's own.
test('used picks: with the daemon itself: a mode not set yet goes with the next message too, and one that fails is kept', { timeout: 60000 }, async (t) => {
  await page(t, false); // the window's globals
  const instance = await remoteDaemon(t, { setup: async () => ({ args: ['--acp-override', path.join(root, 'test/fake-acp-agent.mjs')] }) }), { desk } = instance;
  const id = (await desk('/chat', 'POST', { provider: 'claude' })).body.conversation;
  const routes = chatRoutes(['claude']), sent = [], file = name => path.join(instance.workspace, name), put = (name, text = '') => writeFile(file(name), text), drop = name => rm(file(name), { force: true });
  const s = createLiveStore(createFakeStore(), async (a, { op, ...x } = {}) => { if (a === 'prompt') sent.push(x); const r = routes[a]?.(x); return r ? desk(r[1], r[0], r[2]) : { status: 404, body: {} }; }, 5000).start();
  t.after(() => s.stop());
  const chat = () => s.getState().chats.find(c => c.id === id), permission = () => s.getState().modelConfig.permission, pick = p => { s.setModelConfig(p); if (s.getState().modeAsk) s.answerMode('yes'); };
  const send = async text => { assert.equal(await s.sendMessage(id, text), null); return sent.at(-1).mode; }, events = async () => (await desk(`/chat/events?after=0&only=${id}`)).body.events;
  // A turn that goes on until the file is dropped, then a message picked for another mode, waiting behind it.
  const behind = async (mode, text) => { await put('hold-tools'); await send('tools 1'); await until(() => chat().messages.length && s.getState().modelMenu.permissions.length, 'the turn'); await pause(300); pick({ permission: mode }); assert.equal(await send(text), mode); };
  await until(chat, 'the list'); s.selectChat(id); await until(() => s.getState().activeChatId === id && chat().loading === false && s.getState().modelMenu.permissions.length, 'the chat is read');
  pick({ permission: 'Auto' }); await send('hello'); await until(() => permission() === 'Auto' && chat().messages.some(m => /echo:hello/.test(JSON.stringify(m))), 'the first answer');
  await behind('Plan', 'plan it'); await drop('config-started'); await put('hang-mode', 'plan'); await drop('hold-tools');
  await until(() => existsSync(file('config-started')), 'the mode is being set'); await pause(100); assert.equal(permission(), 'Plan');
  await s.sendMessage(id, 'second'); assert.equal(sent.at(-1).mode, 'Plan', 'in the gap'); // the daemon, still starting, may hand it back
  await drop('hang-mode'); await until(() => /echo:plan it/.test(JSON.stringify(chat().messages)), 'it ran'); await pause(300);
  assert.deepEqual([permission(), s.picked()], ['Plan', false], 'in, so no longer picked');
  const all = await events(), at = f => all.findIndex(f);
  assert.ok(at(e => e.type === 'user' && e.data.text === 'plan it') < at(e => e.type === 'mode' && e.data.name === 'Plan'), 'the daemon writes the message before its mode');
  await put('fail-mode', 'default'); await behind('Manual', 'by hand'); await drop('hold-tools');
  await until(() => /could not be set/.test(JSON.stringify(chat())), 'it failed'); await pause(300);
  assert.equal(permission(), 'Manual', 'kept'); await drop('fail-mode'); assert.equal(await send('by hand'), 'Manual');
});

both('a paused sprint\'s Resume gives the message a new ID: the pick stays while that one waits', async (t, phone) => {
  const w = await page(t, phone, FIRST, 'turn'); w.sleep(); w.pick({ permission: 'Auto' }); await w.send('first', 'h1');
  await w.wake(back('h1', 'resumed', 'first'), ['held', { id: 'h9', text: 'first', when: 'queue', again: true }], ...elsewhere(LONG[phone]));
  assert.deepEqual([w.menu()[0], w.said()], ['Auto', '']);
});

test('used picks: a linked machine\'s chat follows the same rule', async (t) => {
  for (const waiting of [true, false]) {
    const w = await page(t, false, FIRST, 'turn', true); w.sleep(); w.pick({ permission: 'Auto' }); await w.send('first', 'h1');
    await w.wake(...(waiting ? [] : [user('first', 'h1'), mode('Auto'), end]), ...elsewhere(LONG.false));
    assert.equal(w.menu()[0], waiting ? 'Auto' : 'Plan');
  }
});

test('used picks: a message in the phone\'s own queue uses nothing until the daemon took it and it went', async (t) => {
  const w = await page(t, true, FIRST, 'turn'), nav = Object.getOwnPropertyDescriptor(globalThis, 'navigator'), line = onLine => Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { onLine } });
  t.after(() => Object.defineProperty(globalThis, 'navigator', nav));
  w.pick({ permission: 'Auto' }); line(false); w.answer('h1'); await w.store().sendMessage(X, 'first', 'user', { phone: true });
  w.add(user('other'), mode('Auto'), end, mode('Plan')); await pause(60);
  assert.deepEqual([w.sent.length, w.menu()[0]], [0, 'Auto'], 'still on the phone');
  line(true); w.add(waits('h1', 'first')); await until(() => w.sent.length === 1, 'it is sent'); await pause(40);
  assert.deepEqual([w.sent[0].mode, w.menu()[0]], ['Auto', 'Auto'], 'it waits at the daemon');
  w.sleep(); await w.wake(user('first', 'h1'), mode('Auto'), end, ...elsewhere(LONG.true));
  assert.deepEqual([w.menu()[0], w.said()], ['Plan', LEFT('Auto')]);
});
