// /next's live chats (apps/web/src/next/live-store.mjs): the daemon's list, an opened chat's newest events rebuilt by
// the shared applyEvent, live events on top, and the page drawing them when the window's bridge is there.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';
import { createLiveStore, toMessages, ago } from '../apps/web/src/next/live-store.mjs';
import { createSeededFakeStore } from '../apps/web/src/next/fake-store.mjs';

const A = '11111111-1111-4111-8111-111111111111', B = '22222222-2222-4222-8222-222222222222', C = '33333333-3333-4333-8333-333333333333';
const T0 = Date.UTC(2026, 11, 3, 15, 0);
const ev = (cursor, conversation, type, data = {}) => ({ cursor, conversation, type, at: T0 + cursor * 1000, data });
const chunk = (cursor, id, text) => ev(cursor, id, 'update', { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text }, messageId: 'm' + id });
// A's history: a message, a reply in two pieces, two tool rows, the reply going on, a turn that ended on a refusal.
const HISTORY = [
  ev(1, A, 'user', { text: 'Read the deploy log' }),
  chunk(2, A, 'Reading '), chunk(3, A, 'it now.'),
  ev(4, A, 'update', { sessionUpdate: 'tool_call', toolCallId: 't1', title: 'Read deploy.log', kind: 'read', status: 'pending' }),
  ev(5, A, 'update', { sessionUpdate: 'tool_call_update', toolCallId: 't1', status: 'completed', content: [{ type: 'content', content: { type: 'text', text: 'deployed 4b33af2a' } }] }),
  ev(6, A, 'update', { sessionUpdate: 'tool_call', toolCallId: 't2', title: 'Run git log', kind: 'execute', status: 'failed' }),
  ev(7, A, 'update', { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Live commit is 4b33af2a.' }, messageId: 'm2' }),
  ev(8, A, 'turn-end', { stopReason: 'refusal' }),
];
const LIST = [
  { id: A, provider: 'claude', title: 'Deploy check', folder: '/w', project: 'p1', created: T0, used: T0 + 8000, state: 'idle' },
  { id: B, provider: 'codex', title: 'Old chat', folder: '/w', project: null, created: T0 - 9e6, used: T0 - 9e6, state: 'stopped' },
  { id: C, provider: 'claude', title: 'Archived', folder: '/w', project: null, created: T0, used: T0 + 9000, state: 'idle', archived: true },
];

// A bridge answering as the daemon does: the head, the list, the projects, one chat's history, and a long-poll fed by push().
function bridge({ history = HISTORY, slowHistory = null } = {}) {
  const waiting = [], calls = [];
  let queued = [];
  const bridge = async (action, body) => {
    calls.push([action, body]);
    if (action === 'list') return { status: 200, body: { conversations: LIST } };
    if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: 'P9 · Event Horizon', folder: '/w' }, { id: 'p2', name: 'Gone', archived: true }] } };
    if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: 8 } };
    if (action === 'events' && body.only) { if (slowHistory) await slowHistory; return { status: 200, body: { events: history.filter(e => body.only.includes(e.conversation) && e.cursor <= body.until), cursor: body.until } }; }
    if (action === 'events') {
      if (!queued.length) await new Promise(res => waiting.push(res));
      const events = queued; queued = [];
      return { status: 200, body: { events, cursor: Math.max(body.after, ...events.map(e => e.cursor)) } };
    }
    return { status: 404, body: { error: 'not-found' } };
  };
  return { bridge, calls, push: (...e) => { queued.push(...e); waiting.splice(0).forEach(r => r()); } };
}
const until = (store, fn) => new Promise((res, rej) => {
  const t = setTimeout(() => rej(new Error('timed out: ' + fn)), 3000);
  const check = s => { if (fn(s)) { clearTimeout(t); off(); res(s); } };
  const off = store.subscribe(check); check(store.getState());
});

test('live store: the list comes in newest first, the newest open chat loads, its events become /next messages', async (t) => {
  const b = bridge(), store = createLiveStore(createSeededFakeStore(), b.bridge).start();
  t.after(() => { store.stop(); b.push(); });
  const s = await until(store, s => s.chats.find(c => c.id === A)?.messages.length && s.projects.length);
  assert.deepEqual(s.chats.map(c => c.id), [C, A, B], 'newest used first');
  assert.equal(s.activeChatId, A, 'the newest chat that is not archived opens');
  const a = s.chats.find(c => c.id === A);
  assert.equal(a.agent, 'Claude');
  assert.equal(a.projectName, 'P9 · Event Horizon', 'the project name comes from the daemon');
  assert.deepEqual(s.projects.map(p => p.id), ['p1'], 'an archived project is left out');
  assert.equal(s.chats.find(c => c.id === B).messages.length, 0, 'an unopened chat reads no events');
  assert.deepEqual(a.messages.map(m => [m.role, m.text ?? m.divider ?? m.steps.map(x => `${x.label}:${x.status}`).join()]), [
    ['user', 'Read the deploy log'],
    ['assistant', 'Reading it now.'],
    ['steps', 'Read deploy.log:done,Run git log:error'],
    ['assistant', 'Live commit is 4b33af2a.'],
    ['steps', 'Turn ended: refusal'],
  ]);
  assert.equal(a.messages[2].steps[0].output, 'deployed 4b33af2a');
  assert.equal(a.messages[1].author, 'Claude');
  assert.equal(b.calls.find(([act, body]) => act === 'events' && body.only?.[0] === A)[1].tail, 200, 'loads the newest 200 events');
  assert.equal(store.sendMessage(A, 'hi'), null, 'nothing is sent from /next yet (PR 3)');
});

test('live store: live events apply to the open chat, new chats come in, a deleted one goes, an unopened one keeps its title', async (t) => {
  const b = bridge(), store = createLiveStore(createSeededFakeStore(), b.bridge).start();
  t.after(() => { store.stop(); b.push(); });
  await until(store, s => s.chats.find(c => c.id === A)?.messages.length);
  b.push(chunk(9, A, ' Done.'), ev(10, B, 'renamed', { title: 'Renamed' }), ev(11, 'new-chat', 'created', { provider: 'codex', title: 'Fresh', folder: '/w' }));
  let s = await until(store, s => s.chats.some(c => c.id === 'new-chat'));
  assert.equal(s.chats.find(c => c.id === A).messages.at(-1).text, ' Done.', 'a live reply piece after the turn ended starts a new reply');
  assert.equal(s.chats.find(c => c.id === B).title, 'Renamed');
  assert.equal(s.chats.find(c => c.id === 'new-chat').agent, 'Codex');
  b.push(ev(12, B, 'deleted'));
  s = await until(store, s => !s.chats.some(c => c.id === B));
  assert.ok(store.selectChat('new-chat'));
  assert.equal(store.getState().chats.find(c => c.id === 'new-chat').loading, false, 'a chat made here has no history to load');
});

test('live store: an event that lands while a chat loads applies once, on top of its history', async (t) => {
  let release; const slow = new Promise(r => { release = r; });
  const b = bridge({ slowHistory: slow }), store = createLiveStore(createSeededFakeStore(), b.bridge).start();
  t.after(() => { store.stop(); b.push(); });
  await until(store, s => s.activeChatId === A && s.chats.find(c => c.id === A).loading);
  b.push(ev(9, A, 'user', { text: 'And the tag?' }));
  await new Promise(r => setTimeout(r, 50));
  release();
  const s = await until(store, s => s.chats.find(c => c.id === A)?.messages.length);
  const users = s.chats.find(c => c.id === A).messages.filter(m => m.role === 'user').map(m => m.text);
  assert.deepEqual(users, ['Read the deploy log', 'And the tag?']);
});

test('toMessages: asks, attachments and ages', () => {
  const m = toMessages({ id: 'x', agent: 'codex', events: [
    { t: 'user', text: 'see', files: [{ name: 'a.txt' }], images: ['data:'] },
    { t: 'thought', text: 'hmm' },
    { t: 'approval', title: 'Edit server.ts', options: [['y', 'Allow'], ['n', 'Reject']] },
  ] });
  assert.deepEqual(m[0].attached, ['a.txt', 'picture 1']);
  assert.equal(m.length, 2, 'a thought is not drawn yet');
  assert.deepEqual(m[1].ask, { question: 'Edit server.ts', options: ['Allow', 'Reject'] });
  assert.equal(m[1].author, 'Codex');
  const now = T0;
  assert.deepEqual([ago(now, now), ago(now - 5 * 60000, now), ago(now - 3 * 3600000, now), ago(now - 2 * 86400000, now)], ['now', '5m', '3h', '2d']);
});

const root = fileURLToPath(new URL('../', import.meta.url));
const distDir = path.join(root, 'apps/web/dist');
const MIME = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.woff': 'font/woff' };

test('/next draws live chats when the window has the bridge', { timeout: 60000 }, async (t) => {
  const server = http.createServer(async (req, res) => {
    let f = path.join(distDir, new URL(req.url, 'http://x').pathname);
    try { if ((await stat(f)).isDirectory()) f = path.join(f, 'index.html'); res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); res.end(await readFile(f)); } catch { res.writeHead(404); res.end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message)); page.on('console', m => m.type() === 'error' && errors.push('console: ' + m.text()));
  // The bridge in the page: the same answers, the long-poll never answering.
  await page.addInitScript(({ LIST, HISTORY }) => {
    window.p9 = { chat: async (action, body) => {
      (window.__calls ||= []).push([action, body]);
      if (action === 'list') return { status: 200, body: { conversations: LIST } };
      if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: 'P9 · Event Horizon', folder: '/w' }] } };
      if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: 8 } };
      if (action === 'events' && body.only) return { status: 200, body: { events: HISTORY.filter(e => body.only.includes(e.conversation)), cursor: 8 } };
      return new Promise(() => {});
    } };
  }, { LIST, HISTORY });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  await page.getByText('Live commit is 4b33af2a.').waitFor({ timeout: 15000 }).catch(async e => { throw new Error(`${e.message}\npage errors: ${errors.join(' | ')}\nstatus: ${await page.locator('[data-slot="live-status"]').allInnerTexts()}\nbridge: ${await page.evaluate(() => Object.keys(window.p9 || {}).join())}\ncalls: ${await page.evaluate(() => JSON.stringify(window.__calls || []).slice(0, 800))}`); });
  for (const text of ['Read the deploy log', 'Reading it now.', 'Ran 2 steps', 'Turn ended: refusal', 'Deploy check', 'Old chat'])
    assert.ok(await page.getByText(text, { exact: true }).first().isVisible(), `shows ${text}`);
  assert.equal(await page.getByText('Recorded in the in-memory fake controller', { exact: false }).count(), 0, 'no fake chat is drawn');
  // Typed text stays in the box: nothing is sent from /next yet.
  const box = page.locator('[data-slot="chat-dock"] textarea').first();
  await box.fill('keep me');
  await box.press('Enter');
  assert.equal(await box.inputValue(), 'keep me');
  assert.deepEqual(errors, []);
});

// Review #698 r1: the desktop window's chat calls were taken only from the shell's own address, so /next in the app got
// ipc-sender-refused. A source checkout started with P9_NEXT=1 opens /next with a working bridge to a real daemon;
// a packaged build ignores the switch and opens the shell.
test('/next in the desktop app reads the real daemon when started with P9_NEXT=1', { timeout: 120000 }, async t => {
  const { _electron } = await import('@playwright/test');
  const { daemon } = await import('./helpers.mjs');
  const { mkdtemp } = await import('node:fs/promises');
  const os = await import('node:os');
  const instance = await daemon(t, undefined, false, async () => ({ args: ['--acp-override', path.join(root, 'test/fake-acp-agent.mjs')] }));
  const open = async extra => {
    const profile = path.join(await mkdtemp(path.join(os.tmpdir(), 'p9-next-')), 'profile');
    const env = { ...process.env, P9_NEXT: '1', ...extra }; delete env.ELECTRON_RUN_AS_NODE;
    const app = await _electron.launch({ args: [path.join(root, 'apps/desktop/start.cjs'), '--state', instance.state, '--user-data-dir=' + profile], env, timeout: 20000 });
    const proc = app.process();
    t.after(async () => { await Promise.race([app.close(), new Promise(r => setTimeout(r, 15000))]); proc.kill(); });
    return app.firstWindow();
  };
  const page = await open({});
  await page.locator('[data-slot="chat-dock"]').waitFor({ timeout: 30000 }).catch(async e => { throw new Error(`${e.message}\nurl: ${page.url()}\ntext: ${(await page.locator('body').innerText().catch(x => x.message)).slice(0, 600)}`); });
  assert.equal(page.url(), 'p9://app/next/index.html');
  const list = await page.evaluate(() => window.p9.chat('list', {}).then(r => r.status, e => e.message));
  assert.equal(list, 200);
  assert.deepEqual(await page.locator('[data-slot="live-status"]').allInnerTexts(), []);
  const packaged = await open({ P9_PACKAGED: '1' });
  await packaged.waitForLoadState();
  assert.equal(packaged.url(), 'p9://app/');
});
