// The parts of a Reload over an update that a browser test cannot reach at will: the loader with a page stood in for, and the
// store's word on what is in no box and not on the server.
import test from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as wait } from 'node:timers/promises';
import { lastModels, lastPickers, listsAt } from '../apps/web/src/model-lists.mjs';
import { A, B, HISTORY, LIST, bridge, ev, opened, waitFor } from './next-live-shared.mjs';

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
  assert.deepEqual([await one, await two], [[], []]);
  assert.deepEqual([seen, body.inert, kept], [{ loads: 1, stops: 1, focused: 1, full: false }, false, {}]);
  void load();
  await on(30_000);
  assert.equal(seen.loads, 2, 'and it can be pressed again');
});

test('Reload: what goes on its way while the drafts are written stops it, once', async (t) => {
  await onPage(t, () => { assert.equal(body.inert, true); writesOut.n = 1; });
  assert.deepEqual(await load(), [SENDING]);
  assert.deepEqual([seen.loads, seen.focused, body.inert, kept], [0, 1, false, {}]);
});

test('Reload: drafts whose write throws or never ends are named within seconds, and the page is given back', async (t) => {
  let how = () => { throw new Error('no'); };
  await onPage(t, () => how());
  assert.deepEqual(await load(), [NO_ROOM]);
  const left = () => { throw new Error('no'); };
  how = () => {};
  cantKeep.add(left);
  assert.deepEqual(await load(), [UNKEPT]);
  cantKeep.delete(left);
  how = () => new Promise(() => {});
  const on = clock(t), hangs = load();
  await on(5000);
  assert.deepEqual(await hangs, [UNKEPT]);
  assert.deepEqual([seen.loads, body.inert], [0, false]);
});

test('Reload: picks the browser has no room for are named, not dropped', async (t) => {
  await onPage(t);
  seen.full = true;
  assert.deepEqual(await load(), ['the mode, model, effort or speed picked for a next message']);
  assert.deepEqual([seen.loads, body.inert], [0, false]);
});

test('an update\'s own load looks first with the page open, goes only when nothing is lost, and does not try again by itself once it did not get through', async (t) => {
  let out = true; const shut = [], shown = [], { loadUpdate } = await import('../apps/web/src/next/new-build.ts?update');
  await onPage(t, () => { shut.push(body.inert); }, () => out);
  const on = clock(t), show = (lost) => shown.push([lost, body.inert]);
  await loadUpdate(show);
  assert.deepEqual([shown, shut, seen.loads, seen.focused], [[[[SENDING], false]], [false], 0, 0]);
  out = false; shown.length = 0;
  const going = loadUpdate(show);
  await on(0);
  assert.deepEqual([shown, seen.loads], [[[[], true]], 1], 'the line is there while it loads');
  await on(30_000); await going;
  shut.length = 0;
  await loadUpdate(show); await loadUpdate(show);
  assert.deepEqual([seen.loads, shut], [1, [false, false]], 'the page is not closed again');
  assert.deepEqual(shown.at(-1), [[], false], 'and the line stays');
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

// The page draws its saved chat list first: an older state of each chat, whose newest events end on what is picked now.
const option = (...v) => v.map((value) => ({ value, name: value }));
const model = (current) => ({ current, options: option('quick', 'deep') }), effort = (current) => ({ id: 'effort', name: 'Effort', category: 'thought_level', current, options: option('low', 'high') });
const ran = (n, mode, m, e) => [ev(n, A, 'mode', { name: mode }), ev(n + 1, A, 'config', { model: model(m), pickers: [effort(e)] })];
const PICKED = { modePick: 'Plan', modelPick: 'deep', pick: { effort: 'high' } };
const phone = async (t, tail, saved, { list = LIST, history = HISTORY, lists } = {}) => {
  const session = { 'p9-picks-back': JSON.stringify({ [A]: { key: 'claude', picks: PICKED }, [B]: { key: 'claude', picks: { modePick: 'Plan' } } }) };
  const local = saved ? { 'p9-phone-cache-v1': JSON.stringify({ v: 1, active: A, conversations: saved, tails: tail ? { [A]: { events: tail } } : {} }) } : {};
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
const NOW = [...HISTORY.slice(0, -1), ...ran(9, 'Manual', 'quick', 'low')], OLD = [...HISTORY.slice(0, -1), ...ran(9, 'Plan', 'deep', 'high')];

for (const [what, tail, saved, over = {}] of [
  ['with no saved list', null, null, { lists: () => ({ claude: { state: 'ok', at: 9.9e12, model: model('quick'), pickers: [effort('low')] } }) }],
  ['over a saved state that ends on them', OLD, LIST],
  ['over a saved state with a change of agent in it', [HISTORY[0], ev(2, A, 'switched', { from: 'codex', to: 'claude' }), ...HISTORY.slice(2, -1), ...ran(9, 'Manual', 'quick', 'low')], LIST],
  ['over a saved chat with no messages kept, and no model list yet', null, LIST],
  ['over a saved chat on another agent', OLD, LIST.map((c) => (c.id === A ? { ...c, provider: 'codex' } : c))],
]) test(`live store: the mode, model and effort picked come back ${what}, once, in their chat, and go with the message`, async (t) => {
  const { b, s, session, open } = await phone(t, tail, saved, { history: NOW, ...over });
  assert.deepEqual(s.picksNow()[A].picks, PICKED, 'a second load before the chats are in keeps them');
  s.start();
  await wait(60); // the saved list is drawn, and its open chat may be read, before the list is in
  assert.deepEqual(s.picksNow()[A].picks, PICKED, 'the saved list ends none');
  assert.ok(session['p9-picks-back']);
  open();
  await waitFor(() => s.getState().chats.find((c) => c.id === A)?.messages.length && !session['p9-picks-back'], 'the chats');
  await waitFor(() => s.getState().modelConfig.effort === 'high', 'the menu');
  assert.deepEqual(Object.keys(s.picksNow()), [A], 'B is on codex');
  assert.deepEqual(s.picksNow()[A].picks, PICKED);
  const { permission, effort: e, modelId } = s.getState().modelConfig;
  assert.deepEqual([permission, e, modelId], ['Plan', 'high', 'deep'], 'the menu says them');
  assert.equal(await s.sendMessage(A, 'go'), null);
  const sent = b.calls.findLast(([a]) => a === 'prompt')[1];
  assert.deepEqual([sent.mode, sent.model, sent.config], ['Plan', 'deep', { effort: 'high' }]);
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
