// The parts of a Reload over an update that a browser test cannot reach at will: the loader with a page stood in for, and the
// store's word on what is in no box and not on the server.
import test from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as wait } from 'node:timers/promises';
import { lastModels, lastPickers, listsAt } from '../apps/web/src/model-lists.mjs';
import { A, B, C, HISTORY, LIST, bridge, ev, opened, waitFor } from './next-live-shared.mjs';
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
  Object.assign(writesOut, { n: 0, going, picksNow: () => ({ a: { key: 'claude', picks: { modePick: 'Plan' } } }) });
  if (keep) beforeLogin.add(keep);
  t.after(() => {
    beforeLogin.delete(keep); Object.assign(writesOut, { n: 0, going: undefined, picksNow: undefined });
    for (const [k, d] of was) if (d) Object.defineProperty(globalThis, k, d); else delete globalThis[k];
  });
};
const SENDING = 'what is being sent or stopped right now', UNKEPT = 'your unsent messages (P9 could not keep them)', NO_ROOM = 'your unsent messages and unsaved file edits (this window has no room to keep them)';

// Moves the clock on by hand, with what waits on a promise done before and after.
const clock = (t) => { t.mock.timers.enable({ apis: ['setTimeout'] }); const rest = async () => { for (let i = 0; i < 20; i++) await new Promise(setImmediate); };
  return async (ms) => { await rest(); t.mock.timers.tick(ms); await rest(); }; };

test('Reload: a load that does not get through gives the page back after 30 seconds, with nothing left for a later one, and a second press meanwhile is the same load', async (t) => {
  await onPage(t);
  const on = clock(t), one = load(), two = load();
  await on(29_999);
  assert.deepEqual([seen.loads, body.inert, Object.keys(kept).sort()], [1, true, ['p9-picks-back', 'p9-view-back']]);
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

test('Reload: picks the browser has no room for are named, not dropped', async (t) => {
  await onPage(t);
  seen.full = true;
  assert.deepEqual(await load(), { lost: ['the mode, model, effort or speed picked for a next message'] });
  assert.deepEqual([seen.loads, body.inert], [0, false]);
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

// The page draws its saved chat list first: an older state of each chat, whose newest events end on what is picked now.
const option = (...v) => v.map((value) => ({ value, name: value }));
const model = (current) => ({ current, options: option('quick', 'deep') }), effort = (current) => ({ id: 'effort', name: 'Effort', category: 'thought_level', current, options: option('low', 'high') });
const ran = (n, mode, m, e) => [ev(n, A, 'mode', { name: mode }), ev(n + 1, A, 'config', { model: model(m), pickers: [effort(e)] })];
const PICKED = { modePick: 'Plan', modelPick: 'deep', pick: { effort: 'high' } };
const phone = async (t, tail, saved, { list = LIST, history = HISTORY, lists, others = {}, picked = PICKED } = {}) => {
  const session = { 'p9-picks-back': JSON.stringify({ [A]: { key: 'claude', picks: picked }, [B]: { key: 'claude', picks: { modePick: 'Plan' } } }) };
  const local = saved ? { 'p9-phone-cache-v1': JSON.stringify({ v: 1, active: A, conversations: saved, tails: { ...(tail && { [A]: { events: tail } }), ...others } }) } : {};
  const kept = (o) => ({ getItem: (k) => o[k] ?? null, setItem: (k, v) => { o[k] = v; }, removeItem: (k) => { delete o[k]; } });
  const as = { sessionStorage: kept(session), localStorage: kept(local), document: { hidden: false, visibilityState: 'visible', hasFocus: () => true, addEventListener() {}, removeEventListener() {}, querySelector: (q) => (q.includes('p9-remote') ? {} : null) } };
  const was = Object.keys(as).map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)]);
  for (const [k, value] of Object.entries(as)) Object.defineProperty(globalThis, k, { configurable: true, writable: true, value });
  t.after(() => { for (const [k, d] of was) if (d) Object.defineProperty(globalThis, k, d); else delete globalThis[k]; });
  const { createLiveStore } = await import('../apps/web/src/next/live-store.mjs?' + t.name.replace(/\W/g, '')), { createSeededFakeStore } = await import('../apps/web/src/next/demo-store.mjs');
  for (const known of [lastModels, lastPickers, listsAt]) for (const a in known) delete known[a]; // shared by every store of this file
  let open; const listed = new Promise((r) => { open = r; });
  const b = bridge({ list, history, lists, act: (a) => a === 'agents' ? { status: 200, body: { agents: [{ id: 'claude', name: 'Claude', modes: option('Manual', 'Plan') }, { id: 'codex', name: 'Codex', modes: option('Manual', 'Plan') }] } } : a === 'prompt' && { status: 202, body: {} } });
  const s = createLiveStore(createSeededFakeStore(), async (a, body) => { if (a === 'list') await listed; return b.bridge(a, body); }, 5000);
  t.after(() => { s.stop(); b.push(); });
  return { b, s, session, open };
};
// An agent's lists from before it began to offer deep, high and fast, and the server's now.
const offers = (at, more) => ev(at, more ? C : A, 'config', { model: { current: 'quick', options: option('quick') }, ...(more && { pickers: [{ ...effort('low'), options: option('low') }] }) });
const TODAY = () => ({ claude: { state: 'ok', at: 9.9e12, model: model('quick'), pickers: [effort('low'), { id: 'fast', name: 'Fast', category: 'model_config', current: 'off', options: option('off', 'on') }] } });
const NOW = [...HISTORY.slice(0, -1), ...ran(9, 'Manual', 'quick', 'low')], OLD = [...HISTORY.slice(0, -1), ...ran(9, 'Plan', 'deep', 'high')];

for (const [what, tail, saved, over = {}] of [
  ['with no saved list', null, null, { lists: () => ({ claude: { state: 'ok', at: 9.9e12, model: model('quick'), pickers: [effort('low')] } }) }],
  ['over a saved state that ends on them', OLD, LIST],
  ['over a saved state with a change of agent in it', [HISTORY[0], ev(2, A, 'switched', { from: 'codex', to: 'claude' }), ...HISTORY.slice(2, -1), ...ran(9, 'Manual', 'quick', 'low')], LIST],
  ['over a saved chat with no messages kept, and no model list yet', null, LIST],
  ['while the agent\'s newest list is of another chat, on a model with no effort', null, null, { lists: () => ({ claude: { state: 'ok', at: 9.9e12, model: model('quick'), pickers: [] } }) }],
  ['over saved messages from before the agent offered that model', [...HISTORY.slice(0, -1), offers(9)], LIST, { history: [...HISTORY.slice(0, -1), offers(9)], lists: TODAY }],
  ['with a speed, over another saved chat from before the agent offered that model, effort and speed', HISTORY, LIST, { history: HISTORY, lists: TODAY, others: { [C]: { events: [offers(9, true)] } }, picked: { ...PICKED, pick: { effort: 'high', fast: 'on' } } }],
  ['over a saved chat on another agent', OLD, LIST.map((c) => (c.id === A ? { ...c, provider: 'codex' } : c))],
]) test(`live store: the mode, model and effort picked come back ${what}, once, in their chat, and go with the message`, async (t) => {
  const picked = over.picked ?? PICKED, { b, s, session, open } = await phone(t, tail, saved, { history: NOW, ...over });
  assert.deepEqual(s.picksNow()[A].picks, picked, 'a second load before the chats are in keeps them');
  s.start();
  await wait(60); // the saved list is drawn, and its open chat may be read, before the list is in
  assert.deepEqual(s.picksNow()[A].picks, picked, 'the saved list ends none');
  if (saved?.find((c) => c.id === A).provider === 'claude') assert.doesNotMatch(s.getState().modelMenu.note, /no longer/i);
  assert.ok(session['p9-picks-back']);
  open();
  await waitFor(() => s.getState().chats.find((c) => c.id === A)?.messages.length && !session['p9-picks-back'], 'the chats');
  await waitFor(() => s.getState().modelConfig.effort === 'high', 'the menu');
  assert.deepEqual(Object.keys(s.picksNow()), [A], 'B is on codex');
  assert.deepEqual(s.picksNow()[A].picks, picked);
  const { permission, effort: e, modelId } = s.getState().modelConfig;
  assert.deepEqual([permission, e, modelId], ['Plan', 'high', 'deep'], 'the menu says them');
  assert.equal(await s.sendMessage(A, 'go'), null);
  const sent = b.calls.findLast(([a]) => a === 'prompt')[1];
  assert.deepEqual([sent.mode, sent.model, sent.config], ['Plan', 'deep', picked.pick]);
});

test('live store: a setting picked before the chats are in stays picked, also one the saved list calls current', async (t) => {
  const { b, s, open } = await phone(t, NOW, LIST, { history: OLD, picked: { modePick: null, pick: {} } });
  s.start();
  await waitFor(() => s.getState().modelMenu.permissions?.length && s.getState().modelMenu.efforts.length, 'the saved list');
  s.setModelConfig({ permission: 'Manual' }); s.setModelConfig({ modelId: 'quick' }); s.setModelConfig({ effort: 'low' });
  open();
  await waitFor(() => s.getState().live.ready && !s.getState().chats.find((c) => c.id === A).loading, 'the chats');
  await wait(60);
  assert.equal(await s.sendMessage(A, 'go'), null);
  const sent = b.calls.findLast(([a]) => a === 'prompt')[1];
  assert.deepEqual([sent.mode, sent.model, sent.config], ['Manual', 'quick', { effort: 'low' }]);
});

test('live store: a pick that came back and is sent before the chats are in goes with the message', async (t) => {
  const { b, s, open } = await phone(t, OLD, LIST, { history: NOW });
  s.start();
  await waitFor(() => s.getState().chats.some((c) => c.id === A), 'the saved list');
  void s.sendMessage(A, 'go');
  await wait(60); open();
  await waitFor(() => b.calls.some(([a]) => a === 'prompt'), 'the send');
  const sent = b.calls.findLast(([a]) => a === 'prompt')[1];
  assert.deepEqual([sent.mode, sent.model, sent.config], ['Plan', 'deep', { effort: 'high' }]);
});

// A page with this machine and a linked one, FAR, whose chat is B. session: its storage; each page has its own code, as after a load.
const desk = async (t, n, session, status) => {
  const was = Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage');
  Object.defineProperty(globalThis, 'sessionStorage', { configurable: true, writable: true, value: { getItem: (k) => session[k] ?? null, setItem: (k, v) => { session[k] = v; }, removeItem: (k) => { delete session[k]; } } });
  t.after(() => { if (was) Object.defineProperty(globalThis, 'sessionStorage', was); else delete globalThis.sessionStorage; });
  const { createLiveStore } = await import(`../apps/web/src/next/live-store.mjs?${t.name.replace(/\W/g, '')}${n}`);
  const act = (a) => a === 'agents' ? { status: 200, body: { agents: [{ id: 'claude', name: 'Claude', modes: option('Manual', 'Plan') }] } } : a === 'prompt' ? { status: 202, body: { held: 'h9' } }
    : a === 'asks' ? { status: 200, body: { asks: [{ id: 'q1', chat: B, state: 'open', at: 1, title: 'Which?', questions: [] }] } } : null;
  const own = bridge({ list: [LIST[0]], act: (a) => a !== 'asks' && act(a) }), far = bridge({ act, list: [{ ...LIST[0], id: B, title: 'FAR' }], history: [ev(1, B, 'user', { text: 'Hello' }), ev(2, B, 'mode', { name: 'Manual' })] });
  let machines = [{ id: 'desk', name: 'Desk', local: true, status: 'connected' }, { id: 'rig', name: 'Rig', local: false, status }];
  const heard = new Set(), multi = createMultiStore(createLiveStore(createFakeStore(), own.bridge, 5000).start(), { primary: () => machines[0], list: () => machines, get: (id) => machines.find((m) => m.id === id) ?? null, connectable: () => machines.filter((m) => m.status === 'connected'), picked: () => null, stop() {}, transportOf: () => far.bridge, subscribe: (fn) => { heard.add(fn); return () => heard.delete(fn); } }, { createStore: createLiveStore });
  multi.subscribe(() => {});
  t.after(() => { multi.stop(); own.push(); far.push(); });
  await waitFor(() => multi.getState().chats.some((c) => c.id === A), 'this machine');
  const link = (status) => { machines = [machines[0], { ...machines[1], status }]; for (const fn of heard) fn(machines); };
  const openFar = async () => { await waitFor(() => multi.getState().chats.some((c) => c.id === B), 'far listed'); multi.selectChat(B); await waitFor(() => multi.getState().chats.find((c) => c.id === B)?.messages?.length && multi.getState().modelMenu.permissions.length, 'far read'); };
  return { multi, far, link, openFar };
};

for (const shown of [true, false]) test(`several machines: what waits in a chat whose machine is away is ${shown ? 'named, and its pick' : 'still picked with another chat open, and'} comes back after a Reload once the machine does, and goes with the message`, async (t) => {
  const one = await desk(t, 1, {}, 'connected');
  await one.openFar();
  one.multi.setModelConfig({ permission: 'Plan' });
  await one.multi.sendMessage(B, 'look', 'user', { files: [{ name: 'shot.png', mimeType: 'image/png', data: 'iVBO' }] });
  await waitFor(() => one.multi.allOpenAsks().length, 'its Ask');
  if (!shown) one.multi.selectChat(A);
  one.link('offline');
  if (shown) assert.deepEqual([one.multi.getState().activeChatId, one.multi.heldFiles(), one.multi.allOpenAsks().map((a) => a.id)], [B, true, ['q1']]);
  const picks = one.multi.picksNow();
  assert.equal(picks[B]?.picks.modePick, 'Plan');
  const two = await desk(t, 2, { 'p9-picks-back': JSON.stringify(picks) }, 'offline');
  assert.equal(two.multi.picksNow()[B]?.picks.modePick, 'Plan', 'a second load while it is away keeps it');
  two.link('connected');
  await two.openFar();
  assert.equal(two.multi.getState().modelConfig.permission, 'Plan');
  await two.multi.sendMessage(B, 'go');
  assert.equal(two.far.calls.findLast(([a]) => a === 'prompt')[1].mode, 'Plan');
});
