// Shared by next-live.test.mjs, next-live-2.test.mjs, next-live-3.test.mjs and next-live-4.test.mjs (one file ran past CI's per-file time limit):
// the fixtures, the test bridge and the helpers they use. A helper, not a test file.
import assert from 'node:assert/strict';
import http from 'node:http';
import { readFile, readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';
import { createLiveStore, toMessages, ago, quoteContext, nearestAt } from '../apps/web/src/next/live-store.mjs';
import { liveCard } from '../apps/web/src/next/live-card.mjs';
import { createSeededFakeStore } from '../apps/web/src/next/demo-store.mjs';
import { lastModels, lastPickers, listsAt } from '../apps/web/src/model-lists.mjs';
import { TAIL_MAX } from '../packages/protocol/index.mjs';
import { MAX_TEXT, quoted } from '../apps/web/src/helpers.mjs';
import { storeContract } from './next-store-contract.mjs';


export const A = '11111111-1111-4111-8111-111111111111', B = '22222222-2222-4222-8222-222222222222', C = '33333333-3333-4333-8333-333333333333';
export const T0 = Date.UTC(2026, 11, 3, 15, 0);
export const ev = (cursor, conversation, type, data = {}) => ({ cursor, conversation, type, at: T0 + cursor * 1000, data });
export const chunk = (cursor, id, text) => ev(cursor, id, 'update', { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text }, messageId: 'm' + id });
// A's history: a message, a reply in two pieces, two tool rows, the reply going on, a turn that ended on a refusal.
export const HISTORY = [
  ev(1, A, 'user', { text: 'Read the deploy log' }),
  chunk(2, A, 'Reading '), chunk(3, A, 'it now.'),
  ev(4, A, 'update', { sessionUpdate: 'tool_call', toolCallId: 't1', title: 'Read deploy.log', kind: 'read', status: 'pending' }),
  ev(5, A, 'update', { sessionUpdate: 'tool_call_update', toolCallId: 't1', status: 'completed', content: [{ type: 'content', content: { type: 'text', text: 'deployed 4b33af2a' } }] }),
  ev(6, A, 'update', { sessionUpdate: 'tool_call', toolCallId: 't2', title: 'Run git log', kind: 'execute', status: 'failed' }),
  ev(7, A, 'update', { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Live commit is 4b33af2a.' }, messageId: 'm2' }),
  ev(8, A, 'turn-end', { stopReason: 'refusal' }),
];
export const LIST = [
  { id: A, provider: 'claude', title: 'Deploy check', folder: '/w', project: 'p1', created: T0, used: T0 + 8000, state: 'idle' },
  { id: B, provider: 'codex', title: 'Old chat', folder: '/w', project: null, created: T0 - 9e6, used: T0 - 9e6, state: 'stopped' },
  { id: C, provider: 'claude', title: 'Archived', folder: '/w', project: null, created: T0, used: T0 + 9000, state: 'idle', archived: true },
];
// What sticks out of a dialog sideways: the dialog past the window, a sideways scroll in it, or any part of it past its edges.
export const sticksOut = (page, sel) => page.locator(sel).evaluate((d) => {
  const r = d.getBoundingClientRect(), out = [];
  if (r.left < 0 || r.right > innerWidth + 1) out.push(`dialog ${Math.round(r.left)}..${Math.round(r.right)} of ${innerWidth}`);
  if (d.scrollWidth > d.clientWidth + 1) out.push(`scrolls sideways ${d.scrollWidth} > ${d.clientWidth}`);
  for (const e of d.querySelectorAll('*')) {
    const b = e.getBoundingClientRect();
    if (b.width && (b.left < r.left - 1 || b.right > r.right + 1)) out.push(`${e.tagName.toLowerCase()}${e.dataset.slot ? '[' + e.dataset.slot + ']' : ''} ${Math.round(b.left)}..${Math.round(b.right)}`);
  }
  return out.slice(0, 6);
});

// A bridge answering as the daemon does: the head, the list, the projects, one chat's history, and a long-poll fed by push().
// fail: actions answered 503 while set (b.fail.add / delete; 'history' for a chat's own reads). History is cut to its tail,
// with more as the daemon sends it, and a tail over the daemon's TAIL_MAX is refused as the daemon and the bridge refuse it.
// lists(): the agents' model lists the list reply carries. act(action, body): the answer to anything else (prompt, cancel, answer), or none for a 404.
export function bridge({ act = null, history = HISTORY, slowHistory = null, list = LIST, lists = null, seen = () => 0, github = () => undefined, projects = [{ id: 'p1', name: 'P9 · Event Horizon', folder: '/w' }, { id: 'p2', name: 'Gone', archived: true }] } = {}) {
  const waiting = [], calls = [], fail = new Set();
  let queued = [];
  const bridge = async (action, body) => {
    calls.push([action, body]);
    if (fail.has(action) || (action === 'events' && !body.only && fail.has('poll'))) return { status: 503, body: { error: 'daemon-unavailable' } };
    if (action === 'list') return { status: 200, body: { conversations: list, ...(lists && { lists: lists() }) } };
    if (action === 'projects') return { status: 200, body: { projects: typeof projects === 'function' ? projects() : projects } };
    if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: Math.max(8, ...history.map(e => e.cursor)) } };
    if (action === 'events' && body.only) {
      if (!(body.tail >= 1 && body.tail <= TAIL_MAX)) return { status: 400, body: { error: 'invalid-tail' } };
      if (fail.has('history')) return { status: 503, body: { error: 'daemon-unavailable' } };
      if (slowHistory) await slowHistory;
      const all = history.filter(e => body.only.includes(e.conversation) && e.cursor <= body.until), events = all.slice(-body.tail);
      return { status: 200, body: { events, cursor: body.until, ...(events.length < all.length && { more: { [body.only[0]]: events[0].cursor } }) } };
    }
    if (action === 'events') {
      if (!queued.length) await new Promise(res => waiting.push(res));
      // Only what is after the asked cursor, as the daemon answers: a test cannot hand the store events it already has.
      const events = queued.filter(e => e.cursor > body.after); queued = [];
      return { status: 200, body: { events, cursor: Math.max(body.after, ...events.map(e => e.cursor)), projects: seen(), github: github() } };
    }
    return (act && await act(action, body)) || { status: 404, body: { error: 'not-found' } };
  };
  // polled(n): the store asked for events after n, so everything up to n was applied (no timing guess).
  const polled = n => waitFor(() => calls.some(([a, b]) => a === 'events' && !b.only && b.after >= n), 'a poll after ' + n);
  return { bridge, calls, fail, polled, push: (...e) => { queued.push(...e); waiting.splice(0).forEach(r => r()); } };
}
export const waitFor = async (fn, what) => { for (const end = Date.now() + 3000; !await fn(); await new Promise(r => setTimeout(r, 5))) if (Date.now() > end) throw new Error('timed out: ' + what); };
export const until = (store, fn) => new Promise((res, rej) => {
  const t = setTimeout(() => rej(new Error('timed out: ' + fn)), 6000);
  const check = s => { if (fn(s)) { clearTimeout(t); off(); res(s); } };
  const off = store.subscribe(check); check(store.getState());
});


export const mine = s => s.models.filter(m => m.agentId === s.modelConfig.agentId);
export const sends = b => b.calls.filter(([a]) => a === 'prompt').map(([, body]) => body);
export const opened = async (b, id = A) => { const store = createLiveStore(createSeededFakeStore(), b.bridge, 5000).start(); await until(store, s => s.chats.find(c => c.id === id)?.messages.length); return store; };
export const root = fileURLToPath(new URL('../', import.meta.url));
export const distDir = path.join(root, 'apps/web/dist');
export const MIME = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.woff': 'font/woff' };
// Runs in the page before P9 does. A test's stand-in (its window.p9.chat, or its fetch) that leaves the live poll open would put
// "Cannot reach P9" on the screen 20 s in, so its poll ends empty a little after the wait it asked for, as the daemon's does (which
// answers first, if real). The open poll is not lost: the next one takes it up, so events the test sends later still arrive.
// No stand-in here can leave its poll silent on purpose.
const answerPolls = () => {
  // One caller's polls: ask starts one, read gives an answer's status and body, empty makes the answer that ends one.
  const relay = () => {
    const LATE = {}; let open = null, newest = 0, last = {};
    return async (ask, wait, after, read, empty) => {
      const n = ++newest, asked = open ?? ask(); open = null;
      let timer; const r = await Promise.race([asked, new Promise(res => { timer = setTimeout(res, wait + 2000, LATE); })]);
      clearTimeout(timer);
      if (r !== LATE) { const got = await read(r); if (got?.status === 200) last = got.body; return r; }
      if (n === newest) open = asked;
      return empty({ ...last, events: [], cursor: after });
    };
  };
  const p9 = window.p9, chat = p9?.chat, viaBridge = relay();
  if (chat) p9.chat = (action, body, ...rest) => action !== 'events' || !body?.wait || body.only ? chat.call(p9, action, body, ...rest)
    : viaBridge(() => chat.call(p9, action, body, ...rest), body.wait, body.after, r => r, body => ({ status: 200, body }));
  const real = window.fetch, viaFetch = {}; // one per machine, by its address
  window.fetch = (url, init) => {
    const { origin, pathname, searchParams: q } = new URL(url?.url ?? url, location.href), wait = Number(q.get('wait'));
    return pathname !== '/chat/events' || !wait || q.has('only') ? real.call(window, url, init)
      : (viaFetch[origin] ??= relay())(() => real.call(window, url, init), wait, Number(q.get('after')), async r => ({ status: r.status, body: r.ok ? await r.clone().json() : null }), body => Response.json(body));
  };
};
// A static server for apps/web/dist and a browser, both closed when the test ends.
// It never closes an idle connection by itself: a route.fetch that reuses one at that moment (a reload some 6 s in) fails with ECONNRESET.
export async function openDist(t) {
  const server = http.createServer({ keepAliveTimeout: 0 }, async (req, res) => {
    let f = path.join(distDir, new URL(req.url, 'http://x').pathname);
    try { if ((await stat(f)).isDirectory()) f = path.join(f, 'index.html'); res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); const file = await readFile(f); res.end(f.endsWith('index.html') ? file.toString().replace(/<head[^>]*>/, m => `${m}<script>(${answerPolls})()</script>`) : file); } catch { res.writeHead(404); res.end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  return { server, browser };
}
export const swapBridge = ({ list, history = [], deleted = () => ({ status: 200, body: {} }), profiles = [], also = [], codexAlso = [], note = () => ({ status: 200, body: { text: '', rev: 0 } }) }) => {
  // The page's model lists keep only the newest report per agent (model-lists.mjs), so extra codex models report later.
  const lists = () => ({ codex: { state: 'ok', at: codexAlso.length ? 9.9e12 : 9.6e12, model: { current: 'm', options: [{ value: 'm', name: 'M' }, ...codexAlso] }, pickers: [] },
    other: { state: 'ok', at: 9.6e12, model: { current: 'x', options: [{ value: 'x', name: 'X' }, { value: 'y', name: 'Y' }, ...also] }, pickers: [] } });
  let made = 0;
  return bridge({ list, lists, history, act: (a, body) => a === 'agents' ? { status: 200, body: { agents: [{ id: 'codex', name: 'Codex', modes: [] }, { id: 'other', name: 'Other', modes: [] }] } }
    : a === 'profiles' ? (typeof profiles === 'function' ? profiles() : { status: 200, body: { profiles } })
    : a === 'create' ? { status: 201, body: { conversation: `44444444-4444-4444-8444-44444444444${made++}` } }
    : a === 'deleteChat' ? deleted(body)
    : a === 'quickNote' ? note(body)
    : a === 'prompt' && { status: 202, body: {} } });
};
export const N0 = '44444444-4444-4444-8444-444444444440', N1 = '44444444-4444-4444-8444-444444444441';
export const LONG = HISTORY.map(e => e.cursor === 7 ? ev(7, A, 'update', { ...e.data, content: { type: 'text', text: 'Live commit is 4b33af2a.' + '\n\nThe deploy log says so.'.repeat(60) } }) : e);

// The pull request and issue views' buttons on a phone: the desktop's height, and an unseen rim that takes a tap 3px past
// each edge, sides too (github-review.tsx, TAP). Answers what is wrong, one line each; scrolls each button into view first. No button, or
// one that is off and so takes no tap, is wrong too: neither was checked.
export const smallButtons = (buttons, high = 28) => buttons.evaluateAll((all, high) => !all.length ? ['no buttons'] : all.flatMap((b) => {
  b.scrollIntoView({ block: 'center' });
  const r = b.getBoundingClientRect(), x = (r.left + r.right) / 2, mid = (r.top + r.bottom) / 2, wrong = [];
  if (b.offsetHeight !== high) wrong.push(`${b.textContent}: ${b.offsetHeight}px high`);
  if (b.disabled) wrong.push(`${b.textContent}: off, so its tap was not checked`);
  else for (const [say, px, y] of [['above', x, r.top - 3], ['below', x, r.bottom + 3], ['left of', r.left - 3, mid], ['right of', r.right + 3, mid]]) if (document.elementFromPoint(px, y)?.closest('button') !== b) wrong.push(`${b.textContent}: a tap 3px ${say} it misses`);
  return wrong;
}), high);
// Closes a window with its fade held still near the end, and checks it is still what it was while open: the same place,
// size and words. `during` runs while it is held; then the fade ends and the window goes.
export async function fadesWhole(page, slot, close, during = async () => {}) {
  const sel = `[data-slot="${slot}"]`, win = page.locator(sel);
  const look = () => win.evaluate((e) => { const { x, y, width, height } = e.getBoundingClientRect(); return { box: [x, y, width, height].map(Math.round), words: e.textContent, typed: [...e.querySelectorAll('input:not([type=hidden])')].map((i) => i.value) }; });
  await win.evaluate((e) => Promise.all(e.getAnimations().map((a) => a.finished)));
  const open = await look();
  const held = await page.addStyleTag({ content: `${sel}[data-closed] { animation-duration: 60s !important; }` });
  await close();
  await page.waitForFunction((s) => { const e = document.querySelector(s); return !e || e.matches('[data-closed]') && e.getAnimations().length; }, sel);
  assert.equal(await win.count(), 1, slot + ' fades out, it is not gone at once');
  await win.evaluate((e) => e.getAnimations().forEach((a) => { a.pause(); a.currentTime = 59000; }));
  assert.deepEqual(await look(), open, slot + ' keeps its place, size and words while it fades out');
  await during();
  await held.evaluate((e, s) => { document.querySelector(s).getAnimations().forEach((a) => a.finish()); e.remove(); }, sel);
  await win.waitFor({ state: 'detached' });
}

// Puts an open file, artifact or pull request (its slot, or its locator) out of sight as a user would, unsaved text and all: from the side panel to its Files tab, or
// with no Files tab by hiding the panel; from a window with Escape.
export async function putAway(page, view = 'file-editor') {
  const side = page.locator('[data-slot="side-panel"]'), tree = side.locator('[data-tab="tree"]');
  if (await tree.count()) await tree.click();
  else if (await side.count()) await page.getByRole('button', { name: 'Toggle side panel' }).click();
  else await page.keyboard.press('Escape');
  await (typeof view === 'string' ? page.locator(`[data-slot="${view}"]`) : view).waitFor({ state: 'detached' });
}

// A pull request's or issue's view, or the list of them, by its title: a window, or the side panel's tab in front.
export const refView = (page, name) => page.getByRole('dialog', { name }).or(page.locator('[data-slot="side-view"]').filter({ has: page.getByRole('heading', { name }) }));

// The update question of another machine, with no time left: what this window says it cannot keep ([]: nothing, it said yes).
// updateAskInit: an init script added after the one that sets window.p9.
export const updateAskInit = () => { const had = window.p9; window.updates = []; window.p9 = { ...had, onUpdateAsk: (cb) => { window.askUpdate = cb; }, updateAnswer: async (...a) => { window.updates.push(a); return true; } }; };
let updateNo = 0;
export async function updateNames(page) {
  const id = 'update-' + ++updateNo, ask = page.locator('[data-slot="update-ask"]');
  await page.evaluate((id) => window.askUpdate({ id, at: 1, version: '99.1.0', until: Date.now() }), id);
  await page.waitForFunction((id) => window.updates.some((a) => a[0] === id) || document.querySelector('[data-slot="update-ask"] li'), id, { timeout: 5000 });
  const names = await ask.locator('li').allInnerTexts();
  if (names.length) { await ask.getByRole('button', { name: 'Later' }).click(); await ask.waitFor({ state: 'detached' }); }
  return names;
}

// Runs each item through run, two at a time: for cases that each have their own page and share nothing. More
// than two made pages miss their waits on a busy runner.
export const atOnce = (items, run, lanes = 2) => {
  const left = [...items];
  return Promise.all(Array.from({ length: lanes }, async () => { while (left.length) await run(left.shift()); }));
};
// Moves the page's own clock on by ms (page.clock.install() before its goto), so a wait of the page's costs the test
// nothing, then gives what fell due a moment to be answered and drawn.
export const jump = async (page, ms) => { await page.clock.fastForward(ms); await page.waitForTimeout(150); };

// The file store-clicks.mjs is built to, which loads in the background, and what a click says when it did not load.
export const CLICK_CODE = /\/store-clicks[-.][^/]*\.js(\?.*)?$/, NOT_LOADED = 'this part of P9 did not load; if P9 was updated, reload the page';
