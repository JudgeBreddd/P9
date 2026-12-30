// The parts of a Reload over an update that a browser test cannot reach at will: the loader with a page stood in for, and the
// store's word on what is in no box and not on the server.
import test from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as wait } from 'node:timers/promises';
import { A, B, HISTORY, LIST, bridge, ev, opened, waitFor } from './next-live-shared.mjs';

// The page the loader runs in. kept: its session storage; full: that refuses a write.
const kept = {}, seen = { loads: 0, stops: 0, focused: 0, full: false }, body = { inert: false };
const stand = { sessionStorage: { getItem: (k) => kept[k] ?? null, setItem: (k, v) => { if (seen.full) throw new Error('full'); kept[k] = v; }, removeItem: (k) => { delete kept[k]; } },
  history: { state: null, replaceState() {} }, location: { pathname: '/next/', reload: () => { seen.loads++; } }, window: { stop: () => { seen.stops++; } },
  document: { body, querySelector: () => null, querySelectorAll: () => [], activeElement: { focus: () => { seen.focused++; } } } };
const { beforeLogin, cantKeep, writesOut } = await import('../apps/web/src/next/phone-chat.mjs'), { load, loadUpdate } = await import('../apps/web/src/next/new-build.ts');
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

test('Reload: a load the browser stops gives the page back after 10 seconds, with nothing left for a later one, and a second press meanwhile is the same load', async (t) => {
  await onPage(t);
  const one = load(), two = load();
  await wait(500);
  assert.deepEqual([seen.loads, body.inert, Object.keys(kept).sort()], [1, true, ['p9-picks-back', 'p9-view-back']]);
  assert.deepEqual([await one, await two], [[], []]);
  assert.deepEqual([seen, body.inert, kept], [{ loads: 1, stops: 1, focused: 1, full: false }, false, {}]);
  void load();
  await wait(100);
  assert.equal(seen.loads, 2, 'and it can be pressed again');
  await wait(10_100);
});

test('Reload: what goes on its way while the drafts are written stops it, once', async (t) => {
  await onPage(t, () => { assert.equal(body.inert, true); writesOut.n = 1; });
  assert.deepEqual(await load(), [SENDING]);
  assert.deepEqual([seen.loads, seen.focused, body.inert, kept], [0, 1, false, {}]);
});

test('Reload: drafts whose write throws or never ends are named within seconds, and the page is given back', { timeout: 30000 }, async (t) => {
  let how = () => { throw new Error('no'); };
  await onPage(t, () => how());
  assert.deepEqual(await load(), [NO_ROOM]);
  const left = () => { throw new Error('no'); };
  how = () => {};
  cantKeep.add(left);
  assert.deepEqual(await load(), [UNKEPT]);
  cantKeep.delete(left);
  how = () => new Promise(() => {});
  const from = Date.now();
  assert.deepEqual(await load(), [UNKEPT]);
  assert.ok(Date.now() - from < 7000);
  assert.deepEqual([seen.loads, body.inert], [0, false]);
});

test('Reload: picks the browser has no room for are named, not dropped', async (t) => {
  await onPage(t);
  seen.full = true;
  assert.deepEqual(await load(), ['the mode, model, effort or speed picked for a next message']);
  assert.deepEqual([seen.loads, body.inert], [0, false]);
});

test('an update\'s own load looks first with the page open, and goes only when nothing is lost', async (t) => {
  let out = true; const shut = [];
  await onPage(t, () => { shut.push(body.inert); }, () => out);
  assert.deepEqual(await loadUpdate(), [SENDING]);
  assert.deepEqual([shut, seen.loads, seen.focused], [[false], 0, 0]);
  out = false;
  void loadUpdate();
  await wait(100);
  assert.equal(seen.loads, 1);
  await wait(10_100);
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

test('live store: the mode, model and pickers picked come back after a load, once, in their chat, and not on another agent', async (t) => {
  const picks = { [A]: { key: 'claude', picks: { modePick: 'Plan', modelPick: 'deep', pick: { effort: 'high' } } }, [B]: { key: 'claude', picks: { modePick: 'Plan' } } }, held = { 'p9-picks-back': JSON.stringify(picks) };
  const was = Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage');
  Object.defineProperty(globalThis, 'sessionStorage', { configurable: true, value: { getItem: (k) => held[k] ?? null, setItem() {}, removeItem: (k) => { delete held[k]; } } });
  t.after(() => { if (was) Object.defineProperty(globalThis, 'sessionStorage', was); else delete globalThis.sessionStorage; });
  const { createLiveStore } = await import('../apps/web/src/next/live-store.mjs?picks'), { createSeededFakeStore } = await import('../apps/web/src/next/demo-store.mjs');
  const effort = { id: 'effort', name: 'Effort', category: 'thought_level', current: 'low', options: [{ value: 'low', name: 'Low' }, { value: 'high', name: 'High' }] }, model = { current: 'quick', options: [{ value: 'quick', name: 'Quick' }, { value: 'deep', name: 'Deep' }] };
  const b = bridge({ lists: () => ({ claude: { state: 'ok', at: 9.9e12, model, pickers: [effort] } }) }), s = createLiveStore(createSeededFakeStore(), b.bridge, 5000);
  t.after(() => { s.stop(); b.push(); });
  assert.deepEqual(s.picksNow(), picks, 'a second load before the chats are in keeps them');
  s.start();
  await waitFor(() => s.getState().chats.some((c) => c.id === A), 'the chats');
  assert.deepEqual(s.picksNow(), { [A]: picks[A] }, 'B is on codex');
  assert.deepEqual(held, {});
});
