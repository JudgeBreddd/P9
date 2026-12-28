// Coming back to /next (live-store.mjs): the last screen stays with no message while P9 is asked again, and "Cannot reach
// P9" shows only once it has not answered for 10 s with the page on screen. A refusal shows at once.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createLiveStore } from '../apps/web/src/next/live-store.mjs';
import { createSeededFakeStore } from '../apps/web/src/next/demo-store.mjs';
import { A, B, HISTORY, LIST, ev } from './next-live-shared.mjs';
import { both, phoneWithChat } from './next-phone-shared.mjs';

const CANT = 'Cannot reach P9. Retrying…', DOWN = { status: 503, body: { error: 'daemon-unavailable' } };
const settle = async () => { for (let i = 0; i < 8; i++) await new Promise(r => setImmediate(r)); };

// A store on a page that can be hidden, on mocked time, and a P9 whose mode is 'up', 'down' (every call fails at once),
// 'hang' (no call is answered) or an answer every call gets. saved: the phone's saved list.
async function page(t, { mode = 'up', saved = null, act = () => undefined } = {}) {
  const put = (k, value) => { const had = Object.getOwnPropertyDescriptor(globalThis, k); Object.defineProperty(globalThis, k, { value, configurable: true, writable: true }); t.after(() => had ? Object.defineProperty(globalThis, k, had) : delete globalThis[k]); };
  const doc = Object.assign(new EventTarget(), { hidden: false, querySelector: s => saved !== null && s.includes('p9-remote') ? {} : null });
  put('document', doc);
  const win = new EventTarget(); for (const k of ['addEventListener', 'removeEventListener', 'dispatchEvent']) put(k, win[k].bind(win));
  const kept = new Map(saved ? [['p9-phone-cache-v1', JSON.stringify(saved)]] : []);
  put('localStorage', { getItem: k => kept.get(k) ?? null, setItem: (k, v) => kept.set(k, String(v)), removeItem: k => kept.delete(k) });
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const p = { mode, doc, calls: [], notices: [], list: LIST.map(c => ({ ...c })), history: [...HISTORY], queued: [] };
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
  const store = createLiveStore(createSeededFakeStore(), answer);
  store.setNoticeFormatter(n => { p.notices.push(n.txt); return n; });
  t.after(() => store.stop());
  store.start();
  Object.assign(p, {
    store, live: () => store.getState().live, chat: (id = A) => store.getState().chats.find(c => c.id === id),
    // Time goes by in steps, so each answer is in before the next timer.
    pass: async ms => { for (let at = 0; at < ms; at += 100) { t.mock.timers.tick(100); await settle(); } },
    cut: async () => { for (const done of [...waiting]) done(); await settle(); }, // every open poll ends
    show: async on => { doc.hidden = !on; doc.dispatchEvent(new Event('visibilitychange')); await settle(); },
    polls: () => p.calls.filter(([a, b]) => a === 'events' && !b.only).length,
    lost: () => p.notices.filter(n => n.startsWith('P9 stopped answering')).length,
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

for (const [how, mode] of [['fails', 'down'], ['hangs', 'hang']]) test(`reconnect: with P9 down (a call ${how}) the line, Chat offline and one notice come after 10 s on screen, and go on the first good answer`, async (t) => {
  const p = await page(t);
  await p.pass(500);
  p.mode = mode; await p.cut(); await p.show(false); await p.show(true);
  await p.pass(9500);
  assert.deepEqual([p.live().error, p.live().lost, p.live().offline, p.lost()], [null, false, how === 'fails', 0], 'nothing said before 10 s');
  if (how === 'fails') assert.ok(p.polls() >= 9, 'asked about every second: ' + p.polls());
  await p.pass(1000);
  assert.deepEqual([p.live().error, p.live().lost, p.live().offline, p.lost()], [CANT, true, true, 1], 'said after 10 s');
  const polls = p.polls(); await p.pass(10000);
  assert.ok(p.polls() - polls <= 6, 'then every 2 s: ' + (p.polls() - polls));
  assert.equal(p.lost(), 1, 'one notice');
  p.mode = 'up'; await p.pass(21000);
  assert.deepEqual([p.live().error, p.live().lost, p.live().offline], [null, false, false], 'back');
  assert.equal(p.notices.at(-1), 'P9 is answering again.');
});

test('reconnect: a long poll P9 holds for its 8 s is no silence, one never answered shows the line 10 s after that', async (t) => {
  const p = await page(t);
  await p.pass(30000);
  assert.deepEqual([p.live().error, p.live().offline, p.lost()], [null, false, 0]);
  await p.cut(); p.mode = 'hang'; await p.cut(); // the next poll is out, and nothing comes
  await p.pass(17000);
  assert.equal(p.live().error, null, 'its 8 s do not count');
  await p.pass(1500);
  assert.equal(p.live().error, CANT);
});

test('reconnect: an hour hidden with P9 down says nothing, and the 10 s start at the return', async (t) => {
  const p = await page(t);
  await p.pass(500);
  await p.show(false); p.mode = 'down'; await p.cut();
  for (let i = 0; i < 360; i++) { t.mock.timers.tick(10000); await settle(); }
  assert.deepEqual([p.live().error, p.lost()], [null, 0], 'hidden time does not count');
  await p.show(true);
  await p.pass(9500);
  assert.deepEqual([p.live().error, p.lost()], [null, 0]);
  await p.pass(1000);
  assert.deepEqual([p.live().error, p.lost()], [CANT, 1]);
  // Hidden and shown again: ten more seconds, and no second notice.
  await p.show(false); await p.show(true);
  assert.equal(p.live().error, null, 'the count starts again');
  await p.pass(10500);
  assert.deepEqual([p.live().error, p.lost()], [CANT, 1]);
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
  assert.ok(!p.calls.some(([a, b]) => a === 'answer' || a === 'answerAsk' || b.only?.[0] === A), 'nothing sent, and no chat read before the list');
  p.mode = 'up'; await p.pass(1500);
  assert.deepEqual([p.live().ready, p.live().saved, p.live().error], [true, false, null]);
  assert.deepEqual(p.store.getState().chats.map(c => c.id).sort(), LIST.map(c => c.id).sort(), 'the fresh list');
  assert.equal(p.chat().messages.at(-2)?.text ?? p.chat().messages.at(-1).text, 'Live commit is 4b33af2a.');
  assert.ok(!p.chat().messages.some(m => m.ask), 'the saved approval is gone');
});

test('reconnect: a cold open with nothing saved is still loading for 10 s, then says so; a first read that hangs too', async (t) => {
  for (const mode of ['down', 'hang']) await t.test(mode, async (t) => {
    const p = await page(t, { mode, saved: undefined });
    await p.pass(9500);
    assert.deepEqual([p.live().ready, p.live().saved, p.live().error], [false, false, null]);
    await p.pass(1000);
    assert.equal(p.live().error, CANT);
    p.mode = 'up'; await p.show(false); await p.show(true); await p.pass(200);
    assert.deepEqual([p.live().ready, p.live().error], [true, null], 'the return asks again, also past a read never answered');
  });
});

test('reconnect: signed out, not allowed and out of date show at once', async (t) => {
  for (const [status, error, says] of [[401, 'signed-out', /refused this window \(signed-out\)/], [403, 'not-allowed', /refused this window \(not-allowed\)/], [404, 'daemon-outdated', /out of date/]]) await t.test(error, async (t) => {
    const p = await page(t); await p.pass(500);
    p.mode = { status, body: { error } }; await p.show(false); await p.show(true); await p.pass(100);
    assert.match(p.live().error ?? '', says); assert.equal(p.live().lost, true);
    p.mode = 'down'; await p.pass(1200);
    assert.equal(p.live().error, null, 'no answer after it is counted as any other');
    p.mode = 'up'; await p.pass(1200);
    assert.equal(p.live().offline, false);
  });
});

test('reconnect: a send that fails in the 10 s says so at once, and its words go back', async (t) => {
  const p = await page(t), back = []; await p.pass(500);
  p.store.setComposer?.({ restore: (...a) => back.push(a) });
  p.mode = 'down'; await p.show(false); await p.show(true); await p.pass(200);
  p.store.sendMessage(A, 'hello?');
  await p.pass(1500);
  assert.equal(p.live().error, null, 'P9 itself is still being asked');
  assert.ok(p.chat().sendError, 'the send says it failed: ' + p.chat().sendError);
});

test('reconnect: an opened chat\'s own read that fails says so after 10 s, and is asked at once on a return', async (t) => {
  let refuse = true;
  const p = await page(t, { act: (a, b) => refuse && a === 'events' && b.only?.[0] === B ? DOWN : undefined });
  await p.pass(500);
  p.store.selectChat(B); await p.pass(9000);
  assert.deepEqual([p.chat(B).loading, p.chat(B).loadError], [true, null]);
  await p.pass(1500);
  assert.equal(p.chat(B).loadError, CANT);
  refuse = false; await p.show(false); await p.show(true);
  assert.deepEqual([p.chat(B).loading, p.chat(B).loadError], [false, null]);
});

// The page a phone draws, on a real daemon. P9 down: every call to it from the page fails.
const PHONE = { colorScheme: 'dark' };
const cutOff = async (page) => { const on = (u) => /^\/(chat|asks|projects|machine)/.test(u.pathname), end = (r) => r.abort().catch(() => {}); await page.route(on, end); return () => page.unroute(on, end); };
const turn = (page, hidden) => page.evaluate((hidden) => { Object.defineProperty(document, 'hidden', { value: hidden, configurable: true }); Object.defineProperty(document, 'visibilityState', { value: hidden ? 'hidden' : 'visible', configurable: true }); document.dispatchEvent(new Event('visibilitychange')); }, hidden);

test('a phone\'s /next back from another app keeps its screen: nothing said at 1 s with P9 down, the line at 12 s, and gone when P9 answers', { timeout: 120000 }, async (t) => {
  const { page, errors } = await phoneWithChat(t, 'next-back', PHONE);
  const line = page.locator('[data-slot="live-status"]'), last = page.getByText('echo:hello from the desk', { exact: true });
  await line.waitFor({ state: 'detached', timeout: 20000 });
  await turn(page, true);
  const up = await cutOff(page);
  await turn(page, false);
  const back = Date.now();
  await page.waitForTimeout(1000);
  await both(page, 'reconnect-1s');
  assert.equal(await line.count(), 0, 'nothing is said a second after coming back');
  await line.getByText('Cannot reach P9. Retrying…').waitFor({ timeout: 20000 });
  assert.ok(Date.now() - back >= 9000, 'not before its 10 s: ' + (Date.now() - back));
  await page.waitForTimeout(Math.max(0, back + 12000 - Date.now()));
  await both(page, 'reconnect-12s');
  assert.ok(await last.isVisible(), 'the chat stays drawn');
  await up();
  await line.waitFor({ state: 'detached', timeout: 10000 });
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
