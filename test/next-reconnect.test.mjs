// Coming back to /next (live-store.mjs): the last screen stays with no message while P9 is asked again. After 30 s with the
// page on screen and no answer it says "Reconnecting…", or "P9 isn't answering" (with a notice) when something shows that it
// is P9 and not this device's network. A refusal shows at once.
import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { createLiveStore } from '../apps/web/src/next/live-store.mjs';
import { createSeededFakeStore } from '../apps/web/src/next/demo-store.mjs';
import { A, B, C, HISTORY, LIST, ev } from './next-live-shared.mjs';
import { openPhoneCache, readPhoneCache } from '../apps/web/src/next/phone-cache.mjs';
import { phoneChat, phoneRequest } from '../apps/web/src/next/phone-chat.mjs';
import { both, phoneWithChat } from './next-phone-shared.mjs';

const AGAIN = 'Reconnecting…', GONE = "P9 isn't answering. Retrying…", DOWN = { status: 503, body: { error: 'daemon-unavailable' } };
// The page's part that sends a return's line (a browser module), in its place here: the lines a test's page would send.
registerHooks({ resolve: (name, context, next) => name === '../phone-errors' ? { url: 'data:text/javascript,export const reportReturn = (n) => globalThis.returnLines?.push(n)', shortCircuit: true } : next(name, context) });
const settle = async () => { for (let i = 0; i < 8; i++) await new Promise(r => setImmediate(r)); };

// Mocked time, moved on by the function it returns. Not node's own mock: there the store's save timer stopped firing once
// two of its timers were due at the same moment.
function clock(put) {
  let now = Date.now(), n = 0; const due = new Map(), Real = Date;
  const set = (every) => (fn, ms = 0, ...args) => { const id = { n: ++n, unref: () => id, ref: () => id }; due.set(id, { at: now + Math.max(ms, 1), ms: Math.max(ms, 1), every, fn: () => fn(...args) }); return id; }, clear = (id) => { due.delete(id); };
  put('setTimeout', set(false)); put('setInterval', set(true)); put('clearTimeout', clear); put('clearInterval', clear);
  put('Date', class extends Real { constructor(...a) { super(...(a.length ? a : [now])); } static now() { return now; } });
  return (ms) => {
    for (const end = now + ms; ;) {
      const [id, d] = [...due].filter(([, d]) => d.at <= end).sort((a, b) => a[1].at - b[1].at || a[0].n - b[0].n)[0] ?? [];
      if (!d) { now = end; return; }
      now = d.at; if (d.every) d.at += d.ms; else due.delete(id);
      d.fn();
    }
  };
}

// A store on a page that can be hidden, on mocked time, and a P9 whose mode is 'up', 'down' (every call fails at once),
// 'hang' (no call is answered) or an answer every call gets. saved: the phone's saved list.
async function page(t, { mode = 'up', saved = null, left = null, act = () => undefined, over = (answer) => answer } = {}) {
  const put = (k, value) => { const had = Object.getOwnPropertyDescriptor(globalThis, k); Object.defineProperty(globalThis, k, { value, configurable: true, writable: true }); t.after(() => had ? Object.defineProperty(globalThis, k, had) : delete globalThis[k]); };
  const doc = Object.assign(new EventTarget(), { hidden: false, querySelector: s => saved !== null && s.includes('p9-remote') ? {} : null });
  put('document', doc);
  const win = new EventTarget(); for (const k of ['addEventListener', 'removeEventListener', 'dispatchEvent']) put(k, win[k].bind(win));
  const kept = new Map(saved ? [['p9-phone-cache-v1', JSON.stringify(saved)]] : []);
  if (left) kept.set('p9-left', left);
  put('requestAnimationFrame', fn => setTimeout(fn, 16)); const lines = []; put('returnLines', lines);
  put('localStorage', { getItem: k => kept.get(k) ?? null, setItem: (k, v) => kept.set(k, String(v)), removeItem: k => kept.delete(k) });
  const time = clock(put);
  const p = { mode, doc, calls: [], notices: [], lines, list: LIST.map(c => ({ ...c })), history: [...HISTORY], queued: [] };
  const waiting = new Set();
  const answer = async (action, body) => {
    p.calls.push([action, body]);
    if (p.mode === 'down') return DOWN;
    if (p.mode === 'hang') return new Promise(() => {});
    if (typeof p.mode === 'object') return p.mode;
    const own = act(action, body); if (own) return own;
    const cursor = Math.max(...p.history.map(e => e.cursor));
    if (action === 'list') return { status: 200, body: { conversations: p.list } };
    if (action === 'projects') return { status: 200, body: { projects: [] } };
    if (action === 'asks') return { status: 200, body: { asks: [] } };
    if (action === 'events' && body.only) return { status: 200, body: { cursor, events: p.history.filter(e => body.only.includes(e.conversation)) } };
    if (action === 'events') {
      if (!p.queued.length) await new Promise(res => { const done = () => { clearTimeout(timer); waiting.delete(done); res(); }, timer = setTimeout(done, body.wait); waiting.add(done); });
      if (p.mode === 'hang') return new Promise(() => {});
      if (p.mode !== 'up') return DOWN; // the link was cut under it
      const events = p.queued.splice(0);
      return { status: 200, body: { events, cursor: Math.max(body.after, ...events.map(e => e.cursor)) } };
    }
    return { status: 404, body: { error: 'not-found' } };
  };
  const store = createLiveStore(createSeededFakeStore(), over(answer));
  store.setNoticeFormatter(n => { p.notices.push(n.txt); return n; });
  t.after(() => store.stop());
  store.start();
  Object.assign(p, {
    store, live: () => store.getState().live, chat: (id = A) => store.getState().chats.find(c => c.id === id),
    // Time goes by in steps, so each answer is in before the next timer.
    tick: time, pass: async ms => { for (let at = 0; at < ms; at += 100) { time(100); await settle(); } },
    cut: async () => { for (const done of [...waiting]) done(); await settle(); }, // every open poll ends
    show: async on => { doc.hidden = !on; doc.dispatchEvent(new Event('visibilitychange')); await settle(); },
    polls: () => p.calls.filter(([a, b]) => a === 'events' && !b.only).length,
    lost: () => p.notices.filter(n => n.startsWith("P9 isn't answering")).length,
    push: async (...e) => { p.history.push(...e); p.queued.push(...e); await p.cut(); },
  });
  await settle();
  return p;
}

test('reconnect: a poll that fails as the page comes back, then answers, shows no line, no Chat offline and no notice', async (t) => {
  const p = await page(t), said = [];
  await p.pass(500);
  assert.equal(p.chat().messages.length > 0, true, 'the open chat is drawn');
  const drawn = p.chat().messages;
  p.store.subscribe(s => said.push([s.live.error, s.live.lost]));
  await p.show(false);
  p.mode = 'down'; await p.cut();
  await p.show(true);
  await p.pass(1500);
  assert.equal(p.live().error, null, 'nothing is said while P9 is asked again');
  assert.ok(p.live().offline, 'the store itself knows P9 did not answer');
  p.mode = 'up';
  await p.pass(1500);
  assert.equal(p.live().offline, false, 'back');
  assert.deepEqual(said.filter(([e, l]) => e || l), [], 'no line and no Chat offline at any time');
  assert.equal(p.lost(), 0, 'no notice');
  assert.deepEqual(p.chat().messages.map(m => m.text), drawn.map(m => m.text), 'the chat stays drawn');
});

for (const [how, mode] of [['fails', 'down'], ['hangs', 'hang']]) test(`reconnect: with no answer (a call ${how}) the line says Reconnecting… after 30 s on screen and what to check after 2 minutes, goes on the first good answer, and no notice is given`, async (t) => {
  const p = await page(t);
  await p.pass(500);
  p.mode = mode; await p.cut(); await p.show(false); await p.show(true);
  await p.pass(9500);
  if (how === 'fails') assert.ok(p.polls() >= 9, 'asked about every second: ' + p.polls());
  const polls = p.polls(); await p.pass(20000);
  assert.ok(p.polls() - polls <= 12, 'then every 2 s: ' + (p.polls() - polls));
  assert.deepEqual([p.live().error, p.live().slow, p.live().offline], [null, false, true], 'nothing said before 30 s');
  await p.pass(1000);
  assert.deepEqual([p.live().error, p.live().slow, p.live().lost, p.live().offline], [AGAIN, true, false, true], 'said after 30 s');
  await p.pass(89000);
  assert.equal(p.live().error, AGAIN);
  await p.pass(1000);
  assert.equal(p.live().error, "Reconnecting… Check this computer's connection. P9 may also be off.");
  p.mode = 'up'; await p.pass(21000);
  assert.deepEqual([p.live().error, p.live().slow, p.live().offline], [null, false, false], 'back');
  assert.deepEqual(p.notices, [], 'no notice, going or coming back');
});

test('reconnect: the address answering 502, 503 or 504 without P9 is P9 down: said after 30 s, one notice, one when back', async (t) => {
  for (const status of [502, 503, 504]) await t.test(String(status), async (t) => {
    const p = await page(t); await p.pass(500);
    p.mode = await phoneRequest('GET', '/chat', undefined, { csrf: () => 'tok', fetch: async () => new Response('<html>Bad Gateway</html>', { status }) });
    assert.deepEqual([p.mode.status, p.mode.gateway], [status, true]);
    await p.show(false); await p.show(true); await p.pass(29000);
    assert.deepEqual([p.live().error, p.live().lost, p.notices], [null, false, []], 'nothing before 30 s');
    await p.pass(1500);
    assert.deepEqual([p.live().error, p.live().lost, p.live().slow, p.lost()], [GONE, true, false, 1]);
    await p.pass(180000);
    assert.deepEqual([p.live().error, p.lost()], [GONE, 1], 'one notice, however long');
    p.mode = 'up'; await p.pass(3000);
    assert.deepEqual([p.live().error, p.live().lost, p.notices.length, p.notices.at(-1)], [null, false, 2, 'P9 is answering again.']);
  });
});

test('reconnect: P9\'s own 503 and a request that failed are not taken for a proxy\'s answer', async (t) => {
  const asked = (fetch) => phoneRequest('GET', '/chat', undefined, { csrf: () => 'tok', fetch });
  const own = await asked(async () => Response.json({ error: 'shutting-down' }, { status: 503 }));
  assert.deepEqual(own, { status: 503, body: { error: 'shutting-down' } });
  assert.deepEqual(await asked(async () => { throw new TypeError('Failed to fetch'); }), DOWN);
  assert.equal((await asked(async () => new Response('', { status: 500 }))).gateway, undefined);
  const p = await page(t); await p.pass(500);
  p.mode = own; await p.show(false); await p.show(true); await p.pass(29000);
  assert.equal(p.live().error, null);
  await p.pass(1500);
  assert.deepEqual([p.live().error, p.live().lost, p.notices], ['Cannot load chats (shutting-down). Retrying…', true, []], 'P9\'s own words, and it is not said to be gone');
});

test('reconnect: a proxy\'s answer from before the network went is no sign that P9 is down', async (t) => {
  const p = await page(t); await p.pass(500);
  p.mode = { status: 502, body: {}, gateway: true }; await p.show(false); await p.show(true); await p.pass(15000);
  p.mode = 'down'; await p.pass(60000);
  assert.deepEqual([p.live().error, p.live().lost, p.notices], [AGAIN, false, []]);
});

test('reconnect: on the desktop its own computer\'s P9 not answering is said to be down after 30 s; one over SSH is Reconnecting…', async (t) => {
  for (const host of [undefined, 'cedar']) await t.test(host ? 'over SSH' : 'this computer', async (t) => {
    const p = await page(t, { over: (answer) => { globalThis.window = { p9: { chat: answer } }; t.after(() => { delete globalThis.window; }); return answer; } });
    await p.pass(500);
    p.mode = { status: 503, body: { error: 'daemon-unavailable', ...(host && { host }) } }; await p.show(false); await p.show(true);
    await p.pass(29000);
    assert.deepEqual([p.live().error, p.notices], [null, []]);
    await p.pass(1500);
    assert.deepEqual([p.live().error, p.live().lost, p.lost()], host ? [AGAIN, false, 0] : [GONE, true, 1]);
    p.mode = 'up'; await p.pass(3000);
    assert.deepEqual([p.live().error, p.notices.length], [null, host ? 0 : 2]);
  });
});

test('reconnect: a long poll P9 holds for its 8 s is no silence, one never answered shows the line 30 s after that', async (t) => {
  const p = await page(t);
  await p.pass(30000);
  assert.deepEqual([p.live().error, p.live().offline, p.lost()], [null, false, 0]);
  await p.cut(); p.mode = 'hang'; await p.cut(); // the next poll is out, and nothing comes
  await p.pass(37000);
  assert.equal(p.live().error, null, 'its 8 s do not count');
  await p.pass(1500);
  assert.equal(p.live().error, AGAIN);
});

test('reconnect: an hour hidden with P9 down says nothing, and the 30 s start at the return', async (t) => {
  const p = await page(t);
  await p.pass(500);
  await p.show(false); p.mode = 'down'; await p.cut();
  for (let i = 0; i < 360; i++) { p.tick(10000); await settle(); }
  assert.deepEqual([p.live().error, p.lost()], [null, 0], 'hidden time does not count');
  await p.show(true);
  await p.pass(29500);
  assert.deepEqual([p.live().error, p.lost()], [null, 0]);
  await p.pass(1000);
  assert.deepEqual([p.live().error, p.lost()], [AGAIN, 0]);
  // Hidden and shown again: thirty more seconds.
  await p.show(false); await p.show(true);
  assert.equal(p.live().error, null, 'the count starts again');
  await p.pass(29000);
  assert.equal(p.live().error, null);
  await p.pass(1500);
  assert.deepEqual([p.live().error, p.lost()], [AGAIN, 0]);
});

test('reconnect: a return in the wait after a failure, and back online, ask P9 at once', async (t) => {
  const p = await page(t);
  await p.pass(500);
  for (const back of [() => p.show(true), async () => { globalThis.dispatchEvent(new Event('online')); await settle(); }]) {
    p.doc.hidden = true; p.mode = 'down'; await p.cut(); await p.pass(200);
    p.doc.hidden = false; const was = p.polls(); p.mode = 'up';
    await back();
    assert.equal(p.polls(), was + 1, 'asked before any time went by');
    assert.equal(p.calls.at(-1)[1].wait, 1, 'and to be answered at once');
    await p.pass(200);
    assert.equal(p.live().offline, false);
  }
});

const SAVED = { v: 1, at: 1, active: A, conversations: [LIST[0]], tails: { [A]: { events: [...HISTORY.slice(0, 7), ev(8, A, 'userAsk', {}), ev(8, A, 'approval', { request: 'r1', toolCall: { title: 'Edit x' }, options: [{ optionId: 'y', name: 'Allow', kind: 'allow_once' }] })] } } };

test('reconnect: a cold reopen shows the saved list and chat, answers nothing saved, then the fresh list takes its place', async (t) => {
  const p = await page(t, { mode: 'down', saved: SAVED });
  await p.pass(3000);
  assert.deepEqual([p.live().ready, p.live().saved, p.live().error], [false, true, null], 'saved, with no line and no loader');
  assert.deepEqual(p.store.getState().chats.map(c => c.id), [A]);
  const ask = p.chat().messages.find(m => m.ask);
  assert.ok(ask, 'the saved approval is drawn');
  assert.equal(p.store.answerApproval(A, ask.id, 'Allow'), false, 'a saved approval is not answered');
  assert.equal(p.store.answerAsk('any', 'yes', 'chat'), false, 'nor an Ask');
  p.store.selectChat(A); await settle();
  assert.ok(!p.calls.some(([a, b]) => a === 'answer' || a === 'answerAsk'), 'nothing sent');
  p.mode = 'up'; await p.pass(1500);
  assert.deepEqual([p.live().ready, p.live().saved, p.live().error], [true, false, null]);
  assert.deepEqual(p.store.getState().chats.map(c => c.id).sort(), LIST.map(c => c.id).sort(), 'the fresh list');
  assert.equal(p.chat().messages.at(-2)?.text ?? p.chat().messages.at(-1).text, 'Live commit is 4b33af2a.');
  assert.ok(!p.chat().messages.some(m => m.ask), 'the saved approval is gone');
});

test('reconnect: a cold open with nothing saved is still loading for 30 s, then says so; a first read that hangs too', async (t) => {
  for (const mode of ['down', 'hang']) await t.test(mode, async (t) => {
    const p = await page(t, { mode, saved: undefined });
    await p.pass(29500);
    assert.deepEqual([p.live().ready, p.live().saved, p.live().error], [false, false, null]);
    await p.pass(1000);
    assert.equal(p.live().error, AGAIN);
    p.mode = 'up'; await p.show(false); await p.show(true); await p.pass(200);
    assert.deepEqual([p.live().ready, p.live().error], [true, null], 'the return asks again, also past a read never answered');
  });
});

test('reconnect: signed out, not allowed, locked and out of date show at once', async (t) => {
  const REFUSED = [[401, 'signed-out', /refused this window \(signed-out\)/], [403, 'not-allowed', /refused this window \(not-allowed\)/], [423, 'locked', /Cannot load chats \(locked\)/], [404, 'daemon-outdated', /out of date/]];
  for (const [status, error, says] of REFUSED) await t.test(error, async (t) => {
    const p = await page(t); await p.pass(500);
    p.mode = { status, body: { error } }; await p.show(false); await p.show(true); await p.pass(100);
    assert.match(p.live().error ?? '', says); assert.equal(p.live().lost, true);
    p.mode = 'down'; await p.pass(1200);
    assert.equal(p.live().error, null, 'no answer after it is counted as any other');
    p.mode = 'up'; await p.pass(1200);
    assert.equal(p.live().offline, false);
  });
  for (const [status, error, says] of REFUSED) await t.test(error + ' at the first read', async (t) => {
    const cold = await page(t, { mode: { status, body: { error } } }); await cold.pass(100);
    assert.match(cold.live().error ?? '', says); assert.equal(cold.live().lost, true);
  });
});

test('reconnect: a send that fails in the 30 s says so at once, and its words go back', async (t) => {
  const p = await page(t), back = []; await p.pass(500);
  p.store.setComposer?.({ restore: (...a) => back.push(a) });
  p.mode = 'down'; await p.show(false); await p.show(true); await p.pass(200);
  p.store.sendMessage(A, 'hello?');
  await p.pass(1500);
  assert.equal(p.live().error, null, 'P9 itself is still being asked');
  assert.ok(p.chat().sendError, 'the send says it failed: ' + p.chat().sendError);
});

test('reconnect: an opened chat\'s own read that fails says so after 30 s, and is asked at once on a return', async (t) => {
  let refuse = true;
  const p = await page(t, { act: (a, b) => refuse && a === 'events' && b.only?.[0] === B ? DOWN : undefined });
  await p.pass(500);
  p.store.selectChat(B); await p.pass(29000);
  assert.deepEqual([p.chat(B).loading, p.chat(B).loadError], [true, null]);
  await p.pass(1500);
  assert.equal(p.chat(B).loadError, AGAIN);
  refuse = false; await p.show(false); await p.show(true);
  assert.deepEqual([p.chat(B).loading, p.chat(B).loadError], [false, null]);
});

const NAMED = (list) => list.map((c) => [c.id, c.projectName]);
const saved = () => readPhoneCache()?.conversations ?? null;
const project = (id, name, more) => ({ id, name, folder: '/w', work: { kind: 'p9' }, ...more });
const EMPTY = { v: 1, at: 1, active: null, conversations: [], tails: {} };

test('reconnect: the saved list is this machine\'s own: a linked one neither writes it nor draws it', async (t) => {
  const p = await page(t, { saved: SAVED }); await p.pass(500);
  assert.deepEqual(saved().map((c) => c.id), LIST.map((c) => c.id));
  p.store.stop(); // one store at a time on the mocked clock
  let up = false;
  const far = createLiveStore(createSeededFakeStore(), async (action, body) => !up ? DOWN : action === 'list' ? { status: 200, body: { cursor: 1, conversations: [{ ...LIST[1], id: '99999999-0000-4000-8000-000000000000' }] } }
    : action === 'events' && !body.wait ? { status: 200, body: { cursor: 1, events: [] } } : action === 'events' ? new Promise(() => {}) : { status: 404, body: {} }, undefined, undefined, undefined, undefined, true);
  t.after(() => far.stop());
  far.start(); await settle();
  assert.ok(!far.getState().chats.some((c) => LIST.some((l) => l.id === c.id)), 'it draws none of this machine\'s chats');
  up = true; await p.pass(3000);
  assert.deepEqual(far.getState().chats.map((c) => c.id), ['99999999-0000-4000-8000-000000000000'], 'its own list is in');
  assert.deepEqual(saved().map((c) => c.id), LIST.map((c) => c.id), 'and is not saved over this one\'s');
});

test('reconnect: nothing is saved while P9 is locked, until it gives a good answer', async (t) => {
  t.after(() => openPhoneCache(Infinity));
  const table = await import('../apps/desktop/chat-routes.mjs');
  const reply = (r) => new Response(JSON.stringify(r.body), { status: r.status });
  // The phone's own calls, answered by the harness's P9.
  const p = await page(t, { saved: EMPTY, over: (answer) => {
    const ask = phoneChat({ csrf: () => 'tok', fetch: async (url) => {
      const u = new URL(url, 'http://p9'), only = u.searchParams.getAll('only').flatMap((v) => v.split(',')).filter(Boolean);
      if (u.pathname === '/chat/events') return reply(await answer('events', { after: +u.searchParams.get('after'), wait: +u.searchParams.get('wait'), ...((u.searchParams.has('only') || !+u.searchParams.get('wait')) && { only }) }));
      return reply(await answer(u.pathname === '/chat' ? 'list' : u.pathname.slice(1), {}));
    } }, async () => ({ ...table, routes: table.chatRoutes([]) }));
    return ask;
  } });
  await p.pass(1000);
  assert.equal(saved()?.length, LIST.length, 'saved while P9 answers');
  p.mode = { status: 423, body: { error: 'locked' } }; await p.show(false); await p.show(true); await p.pass(500);
  assert.equal(saved(), null, 'gone with the lock');
  p.store.selectChat(B); await p.pass(3000); p.store.selectChat(A); await p.pass(3000);
  assert.equal(saved(), null, 'and nothing puts it back');
  p.mode = 'up'; await p.pass(3000); p.store.selectChat(B); await p.pass(1000);
  assert.equal(saved()?.length, LIST.length, 'saved again after a good answer');
  // A good answer to a request sent before the lock says nothing about now.
  let late; const old = phoneRequest('GET', '/chat', undefined, { csrf: () => 'tok', fetch: () => new Promise((res) => { late = () => res(reply({ status: 200, body: {} })); }) });
  await phoneRequest('GET', '/chat', undefined, { csrf: () => 'tok', fetch: async () => reply({ status: 423, body: { error: 'locked' } }) });
  late(); await old;
  p.store.selectChat(A); p.mode = 'hang'; await p.pass(1000);
  assert.equal(saved(), null, 'an answer from before the lock does not lift it');
});

for (const list of [null, SAVED]) test(`reconnect: a first list never answered is asked again after 60 s${list ? ', on a phone' : ''}, and its late answer changes nothing`, async (t) => {
  let late = null, hold = true;
  const first = list ? 'list' : 'events';
  const p = await page(t, { saved: list, act: (a) => hold && a === first ? new Promise((res) => { late = res; }) : undefined });
  const asked = () => p.calls.filter(([a]) => a === first).length;
  await p.pass(59000);
  assert.deepEqual([asked(), p.live().ready], [1, false], 'one request while it is still wanted');
  hold = false; await p.pass(4000);
  assert.equal(p.live().ready, true, 'asked again by itself');
  const ids = p.store.getState().chats.map((c) => c.id).sort();
  late({ status: 200, body: { cursor: 1, conversations: [], events: [] } }); await p.pass(500);
  assert.deepEqual(p.store.getState().chats.map((c) => c.id).sort(), ids);
});

test('reconnect: a chat\'s first read never answered is asked again after 60 s, and its late answer changes nothing', async (t) => {
  let late = null, hold = true;
  const p = await page(t, { act: (a, b) => hold && a === 'events' && b.only?.[0] === B ? new Promise((res) => { late = res; }) : undefined });
  const asked = () => p.calls.filter(([a, b]) => a === 'events' && b.only?.[0] === B).length;
  await p.pass(500); p.store.selectChat(B); await p.pass(59000);
  assert.deepEqual([asked(), p.chat(B).loading], [1, true], 'one request while it is still wanted');
  hold = false; await p.pass(4000);
  assert.deepEqual([asked(), p.chat(B).loading, p.chat(B).loadError], [2, false, null], 'asked again by itself');
  const drawn = p.chat(B).messages;
  late({ status: 200, body: { cursor: 1, events: [ev(1, B, 'user', { text: 'old words' })] } }); await p.pass(500);
  assert.deepEqual(p.chat(B).messages, drawn);
});

test('reconnect: every saved chat keeps its project\'s name and its place, through the fresh list and until the projects are read', async (t) => {
  let names = null;
  const p = await page(t, { mode: 'down', act: (a) => a === 'projects' ? names ? { status: 200, body: { projects: names } } : DOWN : undefined,
    saved: { ...SAVED, conversations: [{ ...LIST[0], projectName: 'Garden', projectIcon: 'rocket', projectColor: 'green' }, LIST[1], { ...LIST[2], project: 'p2' }] } });
  const drawn = () => NAMED(p.store.getState().chats), was = [[A, 'Garden'], [B, 'No project'], [C, '']];
  p.list[2].project = 'p2';
  assert.deepEqual(drawn().sort(), was.sort(), 'a name never saved is empty, not a made-up word');
  const order = drawn();
  p.mode = 'up'; await p.pass(2000);
  assert.equal(p.live().ready, true);
  const mark = (c) => [c.projectIcon, c.projectColor];
  assert.deepEqual([mark(p.chat(A)), mark(p.chat(C)), mark(saved().find((c) => c.id === A))], [['rocket', 'green'], [undefined, undefined], ['rocket', 'green']], 'and its icon and colour, drawn and saved again');
  assert.deepEqual(drawn(), order, 'the same rows in the same places, with the fresh list in and no projects yet');
  assert.deepEqual(p.store.getState().projects, [], 'the saved name makes no project to pick');
  assert.equal(saved().find((c) => c.id === A).projectName, 'Garden', 'the save made meanwhile keeps the name');
  assert.ok(!('projectName' in saved().find((c) => c.id === C)), 'and writes no empty one');
  names = [project('p1', 'Garden'), project('p2', 'Attic', { archived: true, icon: 'leaf' })]; await p.pass(3000);
  assert.deepEqual(drawn().sort(), [[A, 'Garden'], [B, 'No project'], [C, 'Attic']].sort());
  assert.equal(saved().find((c) => c.id === C).projectName, 'Attic', 'an archived chat and project too');
  assert.deepEqual([mark(p.chat(A)), mark(saved().find((c) => c.id === A)), mark(saved().find((c) => c.id === C))], Array(3).fill([undefined, undefined]), 'an icon taken away goes, and an archived project, drawn with none, saves none');
});

test('reconnect: the saved name follows a rename and a move, and goes with the project', async (t) => {
  let names = [project('p1', 'Garden'), project('p2', 'Kitchen')];
  const p = await page(t, { saved: EMPTY, act: (a) => a === 'projects' ? { status: 200, body: { projects: names } } : undefined });
  const of = (id) => { const c = saved().find((x) => x.id === id); return [c.project, c.projectName]; };
  await p.pass(1000); assert.deepEqual(of(A), ['p1', 'Garden']);
  names = [project('p1', 'Orchard'), names[1]];
  await p.push(ev(50, B, 'project', { project: 'p2' })); await p.pass(1000);
  assert.deepEqual([of(A), of(B)], [['p1', 'Orchard'], ['p2', 'Kitchen']]);
  await p.push(ev(51, A, 'project', { project: null })); await p.pass(1000);
  assert.deepEqual(of(A), [null, undefined], 'taken out of its project: none');
});

// The page a phone draws, on a real daemon. P9 down: every call to it from the page fails.
const PHONE = { colorScheme: 'dark' };
const cutOff = async (page, how = (r) => r.abort()) => { const on = (u) => /^\/(chat|asks|projects|machine)/.test(u.pathname), end = (r) => how(r).catch(() => {}); await page.route(on, end); return () => page.unroute(on, end); };
const turn = (page, hidden) => page.evaluate((hidden) => { Object.defineProperty(document, 'hidden', { value: hidden, configurable: true }); Object.defineProperty(document, 'visibilityState', { value: hidden ? 'hidden' : 'visible', configurable: true }); document.dispatchEvent(new Event('visibilitychange')); }, hidden);

// Time on the page's own clock, a second at a time, so each answer is in before the next timer.
const go = async (page, seconds) => { for (let i = 0; i < seconds; i++) { await page.clock.runFor(1000); await page.waitForTimeout(40); } };

for (const down of [false, true]) test(`a phone's /next back from another app keeps its screen for 30 s, then says ${down ? "P9 isn't answering, with one notice, when its address answers without it" : 'Reconnecting…, with no notice, when nothing answers'}`, { timeout: 120000 }, async (t) => {
  const { page, errors } = await phoneWithChat(t, down ? 'next-down' : 'next-back', PHONE);
  await page.clock.install(); await page.reload();
  const line = page.locator('[data-slot="live-status"]'), last = page.getByText('echo:hello from the desk', { exact: true }), toast = page.locator('[data-slot="toast"]');
  await last.waitFor({ timeout: 30000 }); await line.waitFor({ state: 'detached', timeout: 20000 });
  await turn(page, true);
  const up = await cutOff(page, down ? (r) => r.fulfill({ status: 502, contentType: 'text/html', body: 'Bad Gateway' }) : undefined);
  await turn(page, false);
  await go(page, 20);
  if (!down) await both(page, 'reconnect-20s');
  assert.deepEqual([await line.count(), await toast.count()], [0, 0], 'nothing is said 20 s after coming back');
  await go(page, 12);
  await line.getByText(down ? /^P9 isn't answering on \S+\. Retrying…$/ : /^Reconnecting…$/).waitFor({ timeout: 5000 });
  if (down) await toast.getByText(/isn't answering\. This window keeps trying/).waitFor({ timeout: 5000 });
  await both(page, down ? 'p9-down-32s' : 'no-network-32s');
  assert.equal(await toast.count(), down ? 1 : 0);
  assert.ok(await last.isVisible(), 'the chat stays drawn');
  await up(); await go(page, 3);
  await line.waitFor({ state: 'detached', timeout: 10000 });
  if (down) await toast.getByText(/is answering again\.$/).waitFor({ timeout: 5000 }); else assert.equal(await toast.count(), 0);
  assert.deepEqual(errors, []);
});

test('a phone\'s /next opened again draws its saved list and chat with no Loading chats…, and a saved question is not sent before the fresh list', { timeout: 120000 }, async (t) => {
  const { server, page, errors, chat } = await phoneWithChat(t, 'next-reopen', PHONE);
  assert.equal((await server.desk('/chat/' + chat + '/prompt', 'POST', { text: 'ask-text' })).status, 202);
  await page.getByText('Name it').first().waitFor({ timeout: 20000 });
  await page.reload();
  await page.waitForFunction((id) => JSON.stringify(JSON.parse(localStorage.getItem('p9-phone-cache-v1') ?? '{}').tails?.[id] ?? '').includes('Name it'), chat, { timeout: 20000 });
  let release; const held = new Promise((r) => { release = r; });
  await page.route((u) => u.pathname === '/chat', async (r) => { if (r.request().method() === 'GET') await held; await r.continue().catch(() => {}); });
  const answers = []; page.on('request', (r) => { if (r.method() === 'POST' && /answer/.test(r.url())) answers.push(r.url()); });
  await page.reload();
  const thread = page.locator(`[data-thread-chat="${chat}"]`), form = thread.locator('form').first();
  await thread.getByText('echo:hello from the desk', { exact: true }).waitFor({ timeout: 30000 });
  assert.equal(await page.getByText('Loading chats…').count(), 0, 'the saved chat is up, not a loader');
  await form.locator('input:visible, textarea:visible').first().fill('Maple');
  const send = form.locator('button[type="submit"]');
  assert.equal(await send.isDisabled(), true, 'it may be answered elsewhere already');
  await page.getByRole('button', { name: 'Open threads sidebar' }).click();
  await both(page, 'reopen-saved-list');
  await page.getByRole('dialog', { name: 'Chats' }).getByText('Needs you').first().waitFor({ timeout: 10000 });
  assert.equal(await page.getByText('Loading chats…').count(), 0, 'the saved list is up too');
  await page.keyboard.press('Escape');
  assert.deepEqual(answers, []);
  release();
  await page.waitForFunction((b) => !b.disabled, await send.elementHandle(), { timeout: 20000 });
  assert.equal(await form.locator('input:visible, textarea:visible').first().inputValue(), 'Maple', 'what was typed stays');
  assert.deepEqual(errors, []);
});

test('a phone\'s /next opened again has each saved chat with its project\'s name and icon, and the same rows in the same places once the fresh list and the projects are in', { timeout: 120000 }, async (t) => {
  const { server, page, errors, chat } = await phoneWithChat(t, 'next-names', PHONE);
  const make = async (name) => (await server.desk('/projects', 'POST', { name, work: { kind: 'p9' } })).body.project.id;
  const garden = await make('Garden'), kitchen = await make('Kitchen');
  assert.equal((await server.desk('/projects/' + garden, 'POST', { icon: 'rocket', color: 'green' })).status, 200);
  assert.equal((await server.desk(`/chat/${chat}/project`, 'POST', { project: garden })).status, 200);
  for (const [title, project] of [['Shopping list', kitchen], ['Plant the beds', garden]]) {
    const id = (await server.desk('/chat', 'POST', { provider: 'claude', project })).body.conversation;
    assert.equal((await server.desk(`/chat/${id}/prompt`, 'POST', { text: title })).status, 202);
    assert.equal((await server.desk(`/chat/${id}/rename`, 'POST', { title })).status, 200);
  }
  await page.reload();
  await page.waitForFunction(() => { const l = JSON.parse(localStorage.getItem('p9-phone-cache-v1') ?? '{}').conversations ?? []; return l.length === 3 && l.every((c) => c.projectName); }, null, { timeout: 20000 });
  let release; const held = new Promise((r) => { release = r; });
  await page.route((u) => ['/chat', '/projects'].includes(u.pathname), async (r) => { if (r.request().method() === 'GET') await held; await r.continue().catch(() => {}); });
  await page.reload();
  const drawer = page.getByRole('dialog', { name: 'Chats' });
  const rows = () => drawer.locator('[data-slot="sidebar-thread"]').evaluateAll((all) => all.map((r) => { const b = r.getBoundingClientRect(); return [r.querySelector('[data-slot="thread-title"]').textContent, r.querySelector('[data-slot="thread-project"]').textContent, ...[b.top, b.height, ...['thread-title', 'thread-project'].flatMap((s) => { const e = r.querySelector(`[data-slot="${s}"]`), text = document.createRange(); text.selectNodeContents(e.lastChild); const x = text.getBoundingClientRect(); return [x.left, x.top]; })].map((n) => Math.round(n * 10) / 10), r.querySelector('[data-slot="thread-project"] svg')?.outerHTML ?? null]; }));
  await page.getByRole('button', { name: 'Open threads sidebar' }).click({ timeout: 30000 });
  await drawer.getByText('Kitchen').first().waitFor({ timeout: 20000 });
  await both(page, 'names-saved');
  const before = await rows();
  assert.deepEqual(before.map((r) => r[1]).sort(), ['Garden', 'Garden', 'Kitchen']);
  assert.equal(await drawer.locator('[data-slot="thread-project"] svg[data-icon="rocket"]').count(), 2, 'the saved icon is drawn before the projects are read');
  const read = page.waitForResponse((r) => new URL(r.url()).pathname === '/projects');
  release(); await read; await drawer.getByText('Chat live').waitFor({ timeout: 20000 });
  await both(page, 'names-loaded');
  assert.deepEqual(await rows(), before, 'no row, name, title or icon moves');
  assert.deepEqual(errors, []);
});

test('a phone\'s /next opens a saved list changed by hand, with a title that is an object and icons and colours named like an object\'s own parts', { timeout: 120000 }, async (t) => {
  const { page, errors, chat } = await phoneWithChat(t, 'next-odd-list', PHONE);
  await page.waitForFunction(() => JSON.parse(localStorage.getItem('p9-phone-cache-v1') ?? '{}').conversations?.length === 1, null, { timeout: 20000 });
  const restore = await cutOff(page);
  // Written as the page opens: the page before it saves its own list as it goes.
  await page.addInitScript((id) => {
    if (sessionStorage.odd) return; sessionStorage.odd = '1';
    const list = JSON.parse(localStorage.getItem('p9-phone-cache-v1')), [c] = list.conversations;
    const odd = [{ title: { a: 1 } }, { title: 'Built', projectIcon: 'constructor', projectColor: 'constructor' }, { title: 'Proto', projectIcon: '__proto__', projectColor: '__proto__' }, { title: 'Named', projectName: { a: 1 } }];
    list.conversations = odd.map((o, i) => ({ ...c, id: i ? '00000000-0000-4000-8000-00000000000' + i : id, project: 'project-' + i, projectName: 'Garden', projectIcon: 'rocket', projectColor: 'green', ...o }));
    localStorage.setItem('p9-phone-cache-v1', JSON.stringify(list));
  }, chat);
  await page.reload();
  await page.getByRole('button', { name: 'Open threads sidebar' }).click({ timeout: 20000 });
  const row = (title) => page.getByRole('dialog', { name: 'Chats' }).locator('[data-slot="sidebar-thread"]').filter({ hasText: title });
  for (const title of ['New chat', 'Built', 'Proto', 'Named']) await row(title).first().waitFor({ timeout: 10000 });
  for (const title of ['Built', 'Proto']) assert.equal(await row(title).locator('[data-slot="thread-project"] svg.lucide-folder').count(), 1, title + ': the folder, as for any icon P9 does not know');
  await restore();
  assert.deepEqual(errors.filter((e) => !/ERR_FAILED|Failed to load/.test(e)), []);
});

// The line a return writes to P9's log (phone-return.mjs), through the store.
const NONE = { v: 1, at: 1, active: null, conversations: [], tails: {} };
test('reconnect: a return before the first list was read counts what was missed from the last event known, and says null with none', async (t) => {
  for (const [name, left, missed] of [['none known', null, null], ['known before the page was closed', '1000 5', 3]]) await t.test(name, async (t) => {
    const p = await page(t, { saved: NONE, mode: 'hang', left });
    await p.pass(500); await p.show(false); p.lines.length = 0;
    p.mode = 'up'; await p.show(true); await p.pass(1000);
    assert.deepEqual(p.lines.map((l) => [l.missed, l.dropped, l.drawnMs === null]), [[missed, false, false]]);
  });
});

test('reconnect: a chat\'s own read asked again on a return is no further try', async (t) => {
  let hold = true;
  const p = await page(t, { saved: NONE, act: (a, b) => hold && a === 'events' && b.only?.[0] === B ? new Promise(() => {}) : undefined });
  await p.pass(500); p.store.selectChat(B); await p.pass(500);
  await p.show(false); hold = false; await p.show(true); await p.pass(1000);
  assert.deepEqual(p.lines.map((l) => [l.tries, l.missed]), [[1, 0]]);
});

test('reconnect: no return line while a linked machine\'s chat is the one drawn', async (t) => {
  const p = await page(t, { saved: NONE }); await p.pass(500);
  p.store.setDrawn(() => false); await p.show(false); await p.show(true); await p.pass(1000);
  assert.deepEqual(p.lines, []);
  p.store.setDrawn(() => true); await p.show(false); await p.show(true); await p.pass(1000);
  assert.equal(p.lines.length, 1);
});

const text = (p, id = A) => p.chat(id).messages.map((m) => m.text ?? '').join('|');
const word = (cursor, id, said) => ev(cursor, id, 'update', { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: said }, messageId: 'w' + cursor });
const times = (all, said) => all.split(said).length - 1;
// The two reads of a return: the open chat's own (from its last event) and the live poll's.
const own = (a, b) => a === 'events' && b.only?.[0] === A && b.after > 0, poll = (a, b) => a === 'events' && !b.only;
const answerWith = (events, cursor, more) => ({ status: 200, body: { events, cursor, ...more } });

test('return: the open chat is drawn from its own read while the live poll is still out, and each event is played once, whichever read is first', async (t) => {
  for (const first of ['own', 'poll']) await t.test(first + ' first', async (t) => {
    const held = [], missed = [word(101, B, 'other'), word(102, A, 'while away')];
    let away = false;
    const p = await page(t, { saved: NONE, act: (a, b) => {
      if (!away || !(own(a, b) || poll(a, b)) || b.after >= 102) return;
      const is = own(a, b) ? 'own' : 'poll', got = answerWith(missed.filter((e) => e.cursor > b.after && (is === 'poll' || e.conversation === A)), 102);
      return is === first ? got : new Promise((res) => held.push(() => res(got)));
    } });
    await p.pass(500); p.store.selectChat(A); await p.pass(500);
    await p.show(false); away = true; await p.show(true); await p.pass(200);
    assert.equal(times(text(p), 'while away'), 1, 'drawn with the other read still out');
    for (const go of held.splice(0)) go(); await p.pass(500);
    assert.equal(times(text(p), 'while away'), 1, 'not played again');
  });
});

test('return: a page too far behind is told so, and draws the open chat once with its newest words; an older P9 that sends the full page does the same', async (t) => {
  const many = Array.from({ length: 500 }, (_, i) => word(200 + i, B, 'n')), last = word(800, A, 'the newest');
  for (const older of [false, true]) await t.test(older ? 'an older P9' : 'this P9', async (t) => {
    let away = false; const asked = [];
    const p = await page(t, { saved: NONE, act: (a, b) => {
      if (!away) return;
      if (poll(a, b) && b.after < 800) { asked.push(b.far); return older ? answerWith(many, 699) : answerWith([], 699, { far: true }); }
      if (own(a, b)) return older ? answerWith(many.map((e) => ({ ...e, conversation: A })), 699) : answerWith([], 800, { far: true });
      if (a === 'list') return { status: 200, body: { conversations: p.list, cursor: 800 } };
    } });
    await p.pass(500); p.store.selectChat(A); await p.pass(500);
    await p.show(false); p.history.push(last); away = true; await p.show(true); await p.pass(2000);
    assert.equal(asked[0], true);
    assert.equal(times(text(p), 'the newest'), 1);
    away = false; await p.cut(); await p.pass(100); // ends the poll the return gave up, which would take the next event here
    await p.push(word(801, A, 'after it')); await p.pass(500);
    assert.equal(times(text(p), 'after it'), 1, 'the live poll goes on from there');
  });
});

test('return: the open chat is asked for at once also when the old poll had failed before the page was shown', async (t) => {
  const p = await page(t, { saved: NONE });
  await p.pass(500); p.store.selectChat(A); await p.pass(500);
  await p.show(false); p.mode = 'down'; await p.cut(); // the live poll is in its pause before the next try
  p.mode = 'up'; const before = p.calls.length;
  p.doc.hidden = false; p.doc.dispatchEvent(new Event('visibilitychange'));
  assert.equal(p.calls.slice(before).filter(([a, b]) => own(a, b)).length, 1);
  await p.pass(500);
  assert.equal(p.calls.slice(before).filter(([a, b]) => own(a, b)).length, 1, 'once');
});

test('return: an own read that comes after a catch-up is dropped', async (t) => {
  let away = false, late;
  const p = await page(t, { saved: NONE, act: (a, b) => {
    if (!away) return;
    if (own(a, b)) return new Promise((res) => { late = () => res(answerWith([word(790, A, 'too late')], 790)); });
    if (poll(a, b) && b.after < 800) return answerWith([], 699, { far: true });
    if (a === 'list') return { status: 200, body: { conversations: p.list, cursor: 800 } };
  } });
  await p.pass(500); p.store.selectChat(A); await p.pass(500);
  await p.show(false); p.history.push(word(800, A, 'the newest')); away = true; await p.show(true); await p.pass(1000);
  late(); await p.pass(500);
  assert.deepEqual([times(text(p), 'the newest'), times(text(p), 'too late')], [1, 0]);
});

test('return: an Ask answered elsewhere while away is played once, not opened again by the live poll', async (t) => {
  let away = false, go;
  const ask = (cursor, state) => ev(cursor, A, 'ask', { id: 'q1', chat: A, state, at: cursor, question: 'Which one?' });
  const missed = [ask(101, 'open'), ask(102, 'answered')], counts = [];
  const p = await page(t, { saved: NONE, act: (a, b) => {
    if (away && own(a, b)) return answerWith(missed, 102);
    if (away && poll(a, b) && b.after < 102) return new Promise((res) => { go = () => res(answerWith(missed, 102)); });
  } });
  await p.pass(500); p.store.selectChat(A); await p.pass(500);
  globalThis.addEventListener('p9:asks', () => counts.push(1));
  await p.show(false); away = true; await p.show(true); await p.pass(200);
  assert.equal(counts.length, 2, 'both played by the open chat\'s read');
  go(); await p.pass(500);
  assert.equal(counts.length, 2, 'neither is played again');
});

test('reopened: the open chat\'s newest events are asked for beside the list, drawn before it, and not read again after it', async (t) => {
  const conv = { ...LIST.find((c) => c.id === A) }, saved = { v: 1, at: 1, active: A, conversations: [conv], tails: { [A]: { events: HISTORY.filter((e) => e.conversation === A) } } };
  let list; const reads = [];
  const p = await page(t, { saved, act: (a, b) => {
    if (a === 'events' && b.only) { reads.push(b); return answerWith([...HISTORY.filter((e) => e.conversation === A), word(900, A, 'while closed')], 900); }
    if (a === 'list') return new Promise((res) => { list = () => res({ status: 200, body: { conversations: [conv], cursor: 900 } }); });
  } });
  await p.pass(300);
  assert.equal(times(text(p), 'while closed'), 1, 'drawn with the list still out');
  list(); await p.pass(500);
  assert.deepEqual([times(text(p), 'while closed'), reads.filter((b) => b.only[0] === A).length], [1, 1]);
});

// An answer after ms of the page's time.
const after = (ms, got) => new Promise((res) => setTimeout(() => res(got), ms));
const SAVED_A = { v: 1, at: 1, active: A, conversations: [LIST[0]], tails: { [A]: { events: HISTORY } } };
const pageRead = (a, b) => a === 'events' && b.only?.[0] === A && !!b.tail;
const listAt = (cursor, conversations = [LIST[0]]) => ({ status: 200, body: { conversations, cursor } });

test('reopened: the open chat\'s page still on its way when the list comes is waited for, not asked for again; one that failed or is older than the list is', async (t) => {
  const fresh = answerWith([...HISTORY, word(900, A, 'while closed')], 900);
  for (const [name, first, reads] of [['good', fresh, 1], ['failed', DOWN, 2], ['refused', { status: 403, body: { error: 'not-allowed' } }, 2], ['older', answerWith(HISTORY, 899), 2]]) await t.test(name, async (t) => {
    let asked = 0;
    const p = await page(t, { saved: SAVED_A, act: (a, b) => pageRead(a, b) ? (asked++ ? after(100, fresh) : after(3000, first)) : a === 'list' ? after(1000, listAt(900)) : undefined });
    await p.pass(2800);
    assert.equal(asked, 1, 'the list is in, the page is not');
    await p.pass(700);
    assert.deepEqual([asked, times(text(p), 'while closed')], [reads, 1]);
    assert.equal(p.chat().loadError ?? null, null);
  });
});

test('reopened: a page that ends before the list is added to, not read again, unless what came between fails, ends too early or holds a chat moved in', async (t) => {
  const page0 = answerWith([...HISTORY, word(890, A, 'first')], 890), next = word(900, A, 'while closed');
  const moved = [word(898, A, 'first'), ev(899, A, 'moved-in', { from: 'elsewhere', to: '/w' }), next];
  for (const [name, between, whole, reads] of [
    ['added', answerWith([next], 900), null, 1],
    ['failed', DOWN, [...HISTORY, word(890, A, 'first'), next], 2],
    ['too early', answerWith([], 895), [...HISTORY, word(890, A, 'first'), next], 2],
    ['moved in', answerWith(moved, 900), moved, 2],
  ]) await t.test(name, async (t) => {
    const pages = [], small = [];
    const p = await page(t, { saved: SAVED_A, act: (a, b) => {
      if (pageRead(a, b)) return pages.push(b) > 1 ? after(100, answerWith(whole, 900)) : after(3000, page0);
      if (own(a, b)) { small.push(b); return after(100, between); }
      if (a === 'list') return after(1000, listAt(900));
    } });
    await p.pass(3700);
    assert.deepEqual([pages.length, small.map((b) => [b.after, b.until, b.far]), times(text(p), 'first'), times(text(p), 'while closed')], [reads, [[890, 900, undefined]], 1, 1]);
    p.queued.push(word(901, A, 'after it')); await p.cut(); await p.pass(300);
    assert.equal(times(text(p), 'after it'), 1, 'the live poll goes on from there');
  });
});

test('return: an open chat too far behind is read once, also when the catch-up\'s list comes before its page', async (t) => {
  let away = false, asked = 0;
  const p = await page(t, { saved: NONE, act: (a, b) => {
    if (!away) return;
    if (pageRead(a, b)) { asked++; return after(3000, answerWith([...HISTORY, word(800, A, 'the newest')], 800)); }
    if (own(a, b)) return answerWith([], 800, { far: true });
    if (poll(a, b) && b.after < 800) return answerWith([], 699, { far: true });
    if (a === 'list') return after(1000, listAt(800, p.list));
  } });
  await p.pass(500); p.store.selectChat(A); await p.pass(500);
  await p.show(false); away = true; await p.show(true); await p.pass(3500);
  assert.deepEqual([asked, times(text(p), 'the newest')], [1, 1]);
});

test('reopened: a page that comes for a chat the list no longer has is dropped', async (t) => {
  const p = await page(t, { saved: SAVED_A, act: (a, b) => pageRead(a, b) ? after(3000, answerWith(HISTORY, 900)) : a === 'list' ? after(1000, listAt(900, [LIST[1]])) : undefined });
  await p.pass(4000);
  assert.deepEqual(p.store.getState().chats.map((c) => c.id), [B]);
});

test('reopened: an event on the page and brought again by the live poll is drawn once, and the return line is sent when the page is drawn', async (t) => {
  const last = word(900, A, 'while closed');
  const p = await page(t, { saved: SAVED_A, left: '1000 5', act: (a, b) => pageRead(a, b) ? answerWith([...HISTORY, last], 900) : a === 'list' ? after(5000, listAt(890)) : undefined });
  await p.pass(1000);
  assert.deepEqual(p.lines.map((l) => [l.dropped, l.drawnMs !== null]), [[true, true]], 'sent with the list still out');
  await p.pass(4500);
  p.queued.push(last); await p.cut(); await p.pass(500);
  assert.equal(times(text(p), 'while closed'), 1);
});

test('return: an event the live poll brings while the open chat\'s page is out is drawn once when it is on that page', async (t) => {
  let away = false;
  const last = word(800, A, 'the newest');
  const p = await page(t, { saved: NONE, act: (a, b) => {
    if (!away) return;
    if (pageRead(a, b)) return after(2000, answerWith([...HISTORY, last], 800));
    if (own(a, b)) return answerWith([], 800, { far: true });
    if (poll(a, b) && b.after < 800) return after(500, answerWith([last], 800));
  } });
  await p.pass(500); p.store.selectChat(A); await p.pass(500);
  await p.show(false); away = true; await p.show(true); await p.pass(3000);
  assert.equal(times(text(p), 'the newest'), 1);
});

test('return: a machine whose chat is not the one drawn is not asked for its open chat first', async (t) => {
  const p = await page(t, { saved: NONE });
  await p.pass(500); p.store.selectChat(A); await p.pass(500);
  p.store.setDrawn(() => false); await p.show(false); const before = p.calls.length;
  await p.show(true); await p.pass(500);
  assert.equal(p.calls.slice(before).filter(([a, b]) => own(a, b)).length, 0);
});
