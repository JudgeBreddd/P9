// The parts of a Reload over an update that a browser test cannot reach at will: the loader with a page stood in for, and the
// store's word on what is in no box and not on the server.
import test from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as wait } from 'node:timers/promises';
import { A, B, C, HISTORY, LIST, bridge, ev, opened, waitFor } from './next-live-shared.mjs';
import { createLiveStore } from '../apps/web/src/next/live-store.mjs';
import { createFakeStore } from '../apps/web/src/next/fake-store.mjs';
import { createMultiStore } from '../apps/web/src/next/multi-store.mjs';

// The page the loader runs in. kept: its session storage; full: that refuses a write.
const kept = {}, seen = { loads: 0, stops: 0, focused: 0, full: false }, body = { inert: false };
const stand = { sessionStorage: { getItem: (k) => kept[k] ?? null, setItem: (k, v) => { if (seen.full) throw new Error('full'); kept[k] = v; }, removeItem: (k) => { delete kept[k]; } },
  history: { state: null, replaceState() {} }, location: { pathname: '/next/', reload: () => { seen.loads++; } }, window: { stop: () => { seen.stops++; } },
  document: { body, querySelector: () => null, querySelectorAll: () => [], activeElement: { focus: () => { seen.focused++; } } } };
const { beforeLogin, cantKeep, writesOut } = await import('../apps/web/src/next/phone-chat.mjs'), { load } = await import('../apps/web/src/next/new-build.ts');
const onPage = async (t, keep, going) => {
  const was = Object.keys(stand).map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)]);
  for (const [k, value] of Object.entries(stand)) Object.defineProperty(globalThis, k, { value, configurable: true, writable: true });
  for (const k of Object.keys(kept)) delete kept[k];
  Object.assign(seen, { loads: 0, stops: 0, focused: 0, full: false });
  Object.assign(writesOut, { n: 0, going });
  if (keep) beforeLogin.add(keep);
  t.after(() => {
    beforeLogin.delete(keep); Object.assign(writesOut, { n: 0, going: undefined, picked: undefined });
    for (const [k, d] of was) if (d) Object.defineProperty(globalThis, k, d); else delete globalThis[k];
  });
};
const PICKED = 'the mode, model, effort or speed picked for a next message', SENDING = 'what is being sent or stopped right now', UNKEPT = 'your unsent messages (P9 could not keep them)', NO_ROOM = 'your unsent messages and unsaved file edits (this window has no room to keep them)';

// Moves the clock on by hand, with what waits on a promise done before and after.
const clock = (t) => { t.mock.timers.enable({ apis: ['setTimeout'] }); const rest = async () => { for (let i = 0; i < 20; i++) await new Promise(setImmediate); };
  return async (ms) => { await rest(); t.mock.timers.tick(ms); await rest(); }; };

test('Reload: a load that does not get through gives the page back after 30 seconds, with nothing left for a later one, and a second press meanwhile is the same load', async (t) => {
  await onPage(t);
  const on = clock(t), one = load(), two = load();
  await on(29_999);
  assert.deepEqual([seen.loads, body.inert, Object.keys(kept).sort()], [1, true, ['p9-view-back']]);
  await on(1);
  assert.deepEqual([await one, await two], [{ lost: [], late: true }, { lost: [], late: true }]);
  assert.deepEqual([seen, body.inert, kept], [{ loads: 1, stops: 1, focused: 1, full: false }, false, {}]);
  void load();
  await on(30_000);
  assert.equal(seen.loads, 2, 'and it can be pressed again');
});

test('Reload: what goes on its way while the drafts are written stops it, once', async (t) => {
  await onPage(t, () => { assert.equal(body.inert, true); writesOut.n = 1; });
  assert.deepEqual(await load(), { lost: [SENDING] });
  assert.deepEqual([seen.loads, seen.focused, body.inert, kept], [0, 1, false, {}]);
});

test('Reload: drafts whose write throws or never ends are named within seconds, and the page is given back', async (t) => {
  let how = () => { throw new Error('no'); };
  await onPage(t, () => how());
  assert.deepEqual(await load(), { lost: [NO_ROOM] });
  const left = () => { throw new Error('no'); };
  how = () => {};
  cantKeep.add(left);
  assert.deepEqual(await load(), { lost: [UNKEPT] });
  cantKeep.delete(left);
  how = () => new Promise(() => {});
  const on = clock(t), hangs = load();
  await on(5000);
  assert.deepEqual(await hangs, { lost: [UNKEPT] });
  assert.deepEqual([seen.loads, body.inert], [0, false]);
});

test('Reload: a pick stops it once, and a press after its words loads, also with no room to keep what was open', async (t) => {
  await onPage(t);
  writesOut.picked = () => true;
  seen.full = true;
  assert.deepEqual(await load(), { lost: [PICKED] });
  assert.deepEqual([seen.loads, body.inert], [0, false]);
  const on = clock(t), again = load([PICKED]);
  await on(30_000);
  assert.deepEqual([await again, seen.loads], [{ lost: [PICKED], late: true }, 1]);
});

test('a write counts until its answer; a link preview and a check of file paths are reads', async (t) => {
  await onPage(t);
  const { phoneRequest } = await import('../apps/web/src/next/phone-chat.mjs'), net = { baseUrl: 'https://far.example', csrf: () => 'x', fetch: async () => { counted.push(writesOut.n); return Response.json({}); } }, counted = [];
  for (const path of ['/chat/link-preview', '/chat/1/paths', '/chat/1/prompt']) await phoneRequest('POST', path, {}, net);
  await wait(20);
  assert.deepEqual([counted, writesOut.n], [[0, 0, 1], 0]);
});

const running = [{ ...LIST[0], state: 'turn' }, ...LIST.slice(1)], open = HISTORY.slice(0, -1);
const store = async (t, act, over = {}) => {
  const b = bridge({ history: open, list: running, act, ...over }), s = await opened(b);
  t.after(() => { s.stop(); b.push(); });
  return { b, s };
};

test('live store: a send is on its way until its answer, and a held message a Stop asked back until it is in its box', async (t) => {
  let answer; const slow = new Promise((r) => { answer = r; });
  const { b, s } = await store(t, async (a) => a === 'prompt' ? slow : a === 'cancel' && { status: 200, body: {} });
  assert.equal(s.going(), false);
  const sent = s.sendMessage(A, 'next');
  assert.equal(s.going(), true, 'a send');
  answer({ status: 202, body: { held: 'h1' } });
  await sent;
  b.push(ev(30, A, 'held', { id: 'h1', text: 'next', when: 'queue' }));
  await b.polled(30);
  assert.equal(s.going(), false, 'queued on the server');
  s.toggleThreadState(A);
  assert.equal(s.going(), true, 'a Stop');
  b.push(ev(31, A, 'turn-end', { stopReason: 'cancelled' }));
  await b.polled(31);
  assert.equal(s.going(), true, 'the turn ended, its message not back yet');
  const back = []; s.onPutBack((id, text) => back.push(text));
  b.push(ev(32, A, 'unheld', { id: 'h1', text: 'next', why: 'cancelled' }));
  await b.polled(32);
  await waitFor(() => !s.going(), 'nothing on its way');
  assert.deepEqual(back, ['next']);
});

for (const [what, ask] of [['Take back', (s) => s.unhold(A, 'h1')], ['Stop session', (s) => s.haltChat(A)], ['Stop sessions', (s) => s.stopAll()]]) {
  test(`live store: a held message is on its way from ${what} until it is in its box; a dropped one is not`, async (t) => {
    const { b, s } = await store(t, async () => ({ status: 200, body: {} }));
    b.push(ev(30, A, 'held', { id: 'h1', text: 'next', when: 'queue' }), ev(31, A, 'held', { id: 'h2', text: 'other', when: 'queue' }));
    await b.polled(31);
    void s.unhold(A, 'h2', { drop: true });
    assert.equal(s.going(), false, 'dropped');
    void ask(s);
    await wait(50);
    assert.equal(s.going(), true);
    b.push(ev(32, A, 'unheld', { id: 'h1', text: 'next', why: 'cancelled' }), ev(33, A, 'unheld', { id: 'h2', text: 'other', why: 'dropped' }));
    await b.polled(33);
    await waitFor(() => !s.going(), 'nothing on its way');
  });
}

for (const [what, ask, action] of [['Take back', (s) => s.unhold(A, 'h1'), 'unhold'], ['Stop', (s) => s.toggleThreadState(A), 'cancel'], ['Stop session', (s) => s.haltChat(A), 'stop'], ['Stop sessions', (s) => s.stopAll(), 'stopAll']]) {
  test(`live store: a held message is not on its way after a refused ${what}`, async (t) => {
    let refuse; const answer = new Promise((r) => { refuse = r; });
    const { b, s } = await store(t, async (a) => a === action ? answer : { status: 200, body: {} });
    b.push(ev(30, A, 'held', { id: 'h1', text: 'next', when: 'queue' }));
    await b.polled(30);
    void ask(s);
    assert.equal(s.going(), true);
    refuse({ status: 409, body: { error: 'refused' } });
    await waitFor(() => !s.going(), 'nothing on its way');
  });
}

test('live store: a queued message with a file says so until it is sent', async (t) => {
  const { b, s } = await store(t, async (a) => a === 'prompt' ? { status: 202, body: { held: 'h1' } } : { status: 200, body: {} });
  await s.sendMessage(A, 'look', 'user', { files: [{ name: 'shot.png', mimeType: 'image/png', data: 'iVBO' }] });
  assert.equal(s.heldFiles(), true);
  b.push(ev(30, A, 'user', { text: 'look', held: ['h1'] }));
  await b.polled(30);
  assert.equal(s.heldFiles(), false);
});

test('live store: files of queued messages that went out while the page slept are named no longer once their chat is read again; a waiting one and a chat not read yet stay named', async (t) => {
  const history = open.slice(), far = [ev(1, B, 'user', { text: 'Hello' })]; let n = 0;
  const { b, s } = await store(t, async (a) => a === 'prompt' ? { status: 202, body: { held: 'h' + ++n } } : { status: 200, body: {} }, { history });
  const file = { files: [{ name: 'shot.png', mimeType: 'image/png', data: 'iVBO' }] }, shows = (id) => waitFor(() => s.getState().activeChatId === id && s.getState().chats.find((c) => c.id === id)?.messages.length, 'the chat');
  const held = async (at, id, name) => { history.push(ev(at, id, 'held', { id: name, text: 'look', when: 'queue' })); b.push(history.at(-1)); await b.polled(at); };
  const again = async () => { await s.reload(); b.push(); await shows(A); await wait(30); }; // push: the wait from before the reload is over
  history.push(...far);
  await s.sendMessage(A, 'look', 'user', file); await held(30, A, 'h1');
  await again();
  assert.equal(s.heldFiles(), true, 'it still waits');
  history.push(ev(31, A, 'user', { text: 'look', held: ['h1'] })); // the page does not hear of it
  await again();
  assert.equal(s.heldFiles(), false, 'it went out');
  s.selectChat(B); await shows(B);
  await s.sendMessage(B, 'look', 'user', file); await held(32, B, 'h2');
  s.selectChat(A); await shows(A);
  history.push(ev(33, B, 'user', { text: 'look', held: ['h2'] }));
  await again();
  assert.equal(s.heldFiles(), true, 'B is not read again yet');
  s.selectChat(B); await shows(B);
  await waitFor(() => !s.heldFiles(), 'B is read');
});

const option = (...v) => v.map((value) => ({ value, name: value }));
const agents = (a) => a === 'agents' && { status: 200, body: { agents: [{ id: 'claude', name: 'Claude', modes: option('Manual', 'Plan') }] } };
const setUp = [ev(9, A, 'mode', { name: 'Manual' }), ev(10, A, 'config', { model: { current: 'quick', options: option('quick', 'deep') }, pickers: [{ id: 'effort', name: 'Effort', category: 'thought_level', current: 'low', options: option('low', 'high') }] })];
for (const [what, pick, back] of [['mode', { permission: 'Plan' }, { permission: 'Manual' }], ['model', { modelId: 'deep' }, { modelId: 'quick' }], ['effort', { effort: 'high' }, { effort: 'low' }]])
  test(`live store: a ${what} picked for a next message is named, also from another chat, and not once it is picked back or its chat is archived`, async (t) => {
    const { b, s } = await store(t, async (a) => agents(a) || { status: 200, body: {} }, { list: LIST, history: [...HISTORY, ...setUp] });
    await waitFor(() => s.getState().modelMenu.permissions.length && s.getState().modelMenu.efforts.length, 'the menu');
    assert.equal(s.picked(), false);
    s.setModelConfig(pick);
    assert.equal(s.picked(), true);
    s.setModelConfig(back);
    assert.equal(s.picked(), false, 'picked back');
    s.setModelConfig(pick);
    s.selectChat(B);
    assert.equal(s.picked(), true, 'another chat is open');
    b.push(ev(30, A, 'archived', { archived: true }));
    await b.polled(30);
    assert.equal(s.picked(), false, 'archived');
  });

test('live store: an effort picked in one chat stays named after a catch-up in which another chat of its agent reports none', async (t) => {
  const list = LIST.slice(0, 2).map((c) => ({ ...c, provider: 'claude' }));
  const { b, s } = await store(t, async (a) => agents(a) || { status: 200, body: {} }, { list, history: [...HISTORY, ...setUp, ev(11, B, 'config', { model: { current: 'plain', options: option('quick', 'deep', 'plain') }, pickers: [] })] });
  await waitFor(() => s.getState().modelMenu.efforts.length, 'the menu');
  s.setModelConfig({ effort: 'high' });
  s.selectChat(B);
  await waitFor(() => s.getState().activeChatId === B && s.getState().modelConfig.modelId === 'plain', 'B is read');
  assert.equal(s.picked(), true);
  await s.reload(); b.push();
  await waitFor(() => s.getState().modelConfig.modelId === 'plain', 'B is read again');
  assert.equal(s.picked(), true, 'A is not read again yet');
});

test('live store: a saved default model of a new chat is named while the chat is open, not once it is empty and in no list', async (t) => {
  const list = LIST.slice(0, 2), act = async (a) => agents(a) || (a === 'create' ? { status: 201, body: { conversation: C } } : { status: 200, body: a === 'newChatDefaults' ? { claude: { model: 'deep' } } : {} });
  const { b, s } = await store(t, act, { list, history: [...HISTORY, ...setUp] });
  await waitFor(() => s.getState().modelMenu.efforts.length, 'the menu');
  await s.addChat();
  await waitFor(() => s.getState().activeChatId === C, 'the new chat');
  assert.equal(s.picked(), true, 'it is open');
  s.selectChat(A);
  list.push({ ...LIST[2], archived: false, sent: false, state: 'stopped' });
  await s.reload(); b.push();
  await waitFor(() => s.getState().chats.length && !s.getState().chats.some((c) => c.id === C), 'the list without it');
  assert.equal(s.picked(), false);
});

// A page with this machine and a linked one, FAR, whose chat is B.
const desk = async (t) => {
  const act = (a) => agents(a) || (a === 'prompt' ? { status: 202, body: { held: 'h9' } }
    : a === 'asks' ? { status: 200, body: { asks: [{ id: 'q1', chat: B, state: 'open', at: 1, title: 'Which?', questions: [] }] } } : null);
  const own = bridge({ list: [LIST[0]], act: (a) => a !== 'asks' && act(a) }), far = bridge({ act, list: [{ ...LIST[0], id: B, title: 'FAR' }], history: [ev(1, B, 'user', { text: 'Hello' }), ev(2, B, 'mode', { name: 'Manual' })] });
  let machines = [{ id: 'desk', name: 'Desk', local: true, status: 'connected' }, { id: 'rig', name: 'Rig', local: false, status: 'connected' }];
  const heard = new Set(), multi = createMultiStore(createLiveStore(createFakeStore(), own.bridge, 5000).start(), { primary: () => machines[0], list: () => machines, get: (id) => machines.find((m) => m.id === id) ?? null, connectable: () => machines.filter((m) => m.status === 'connected'), picked: () => null, stop() {}, transportOf: () => far.bridge, subscribe: (fn) => { heard.add(fn); return () => heard.delete(fn); } }, { createStore: createLiveStore });
  multi.subscribe(() => {});
  t.after(() => { multi.stop(); own.push(); far.push(); });
  await waitFor(() => multi.getState().chats.some((c) => c.id === A) && multi.getState().chats.some((c) => c.id === B), 'both machines');
  multi.selectChat(B);
  await waitFor(() => multi.getState().chats.find((c) => c.id === B)?.messages?.length && multi.getState().modelMenu.permissions.length, 'the chat');
  return { multi, away: () => { machines = [machines[0], { ...machines[1], status: 'offline' }]; for (const fn of heard) fn(machines); } };
};

test('several machines: a pick, a file and a question in the open chat stay named when its machine goes away', async (t) => {
  const { multi, away } = await desk(t);
  assert.equal(multi.picked(), false);
  multi.setModelConfig({ permission: 'Plan' });
  await multi.sendMessage(B, 'look', 'user', { files: [{ name: 'shot.png', mimeType: 'image/png', data: 'iVBO' }] });
  await waitFor(() => multi.allOpenAsks().length, 'its Ask');
  away();
  assert.deepEqual([multi.getState().activeChatId, multi.picked(), multi.heldFiles(), multi.allOpenAsks().map((a) => a.id)], [B, true, true, ['q1']]);
});
