// /next's live chats (apps/web/src/next/live-store.mjs): the daemon's list, an opened chat's newest events rebuilt by
// the shared applyEvent, live events on top, and the page drawing them when the window's bridge is there.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { readFile, readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';
import { createLiveStore, toMessages, ago, quoteContext, nearestAt } from '../apps/web/src/next/live-store.mjs';
import { liveCard } from '../apps/web/src/next/live-card.mjs';
import { createSeededFakeStore } from '../apps/web/src/next/fake-store.mjs';
import { lastModels, lastPickers, listsAt } from '../apps/web/src/model-lists.mjs';
import { TAIL_MAX } from '../packages/protocol/index.mjs';
import { MAX_TEXT, quoted } from '../apps/web/src/helpers.mjs';
import { storeContract } from './next-store-contract.mjs';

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
// What sticks out of a dialog sideways: the dialog past the window, a sideways scroll in it, or any part of it past its edges.
const sticksOut = (page, sel) => page.locator(sel).evaluate((d) => {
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
function bridge({ act = null, history = HISTORY, slowHistory = null, list = LIST, lists = null, seen = () => 0, projects = [{ id: 'p1', name: 'P9 · Event Horizon', folder: '/w' }, { id: 'p2', name: 'Gone', archived: true }] } = {}) {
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
      return { status: 200, body: { events, cursor: Math.max(body.after, ...events.map(e => e.cursor)), projects: seen() } };
    }
    return (act && await act(action, body)) || { status: 404, body: { error: 'not-found' } };
  };
  // polled(n): the store asked for events after n, so everything up to n was applied (no timing guess).
  const polled = n => waitFor(() => calls.some(([a, b]) => a === 'events' && !b.only && b.after >= n), 'a poll after ' + n);
  return { bridge, calls, fail, polled, push: (...e) => { queued.push(...e); waiting.splice(0).forEach(r => r()); } };
}
const waitFor = async (fn, what) => { for (const end = Date.now() + 3000; !fn(); await new Promise(r => setTimeout(r, 5))) if (Date.now() > end) throw new Error('timed out: ' + what); };
const until = (store, fn) => new Promise((res, rej) => {
  const t = setTimeout(() => rej(new Error('timed out: ' + fn)), 6000);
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
});

test('live store: the card shows the open chat\'s macros, plan windows, context, folder, git and artifacts, and runs its macros', async (t) => {
  const art = ev(9, A, 'update', { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Here:\n\n```html artifact Demo page\n<p>x</p>\n```\n' }, messageId: 'm3' });
  let runAnswer = { status: 201, body: { run: { id: 'r1', macro: 'm1', state: 'running', started: Date.now() } } }, promptAnswer = { status: 202, body: {} };
  // The window's focus (the store listens on globalThis, as in the page).
  const win = new EventTarget(), had = [globalThis.addEventListener, globalThis.removeEventListener];
  globalThis.addEventListener = win.addEventListener.bind(win); globalThis.removeEventListener = win.removeEventListener.bind(win);
  t.after(() => { [globalThis.addEventListener, globalThis.removeEventListener] = had; });
  const b = bridge({ history: [...HISTORY, art], act: (action, body) => ({
    macros: body.id === 'p1' && { status: 200, body: { macros: [{ id: 'm1', rev: 1, name: 'Run tests', kind: 'command', command: 'pnpm t', key: 'Ctrl+T' }, { id: 'm2', rev: 2, name: 'Summarize', kind: 'prompt', text: 'Sum it up' }, { id: 'm3', rev: 4, name: 'Deploy', kind: 'command', command: 'make ship', trusted: false }] } },
    macroRuns: { status: 200, body: { runs: [{ id: 'r0', macro: 'm1', state: 'exited', started: T0 }] } },
    chatFolder: { status: 200, body: { folder: '/w/p9', branch: 'main', cursor: 8 } },
    gitStatus: { status: 200, body: { branch: 'next/x', ahead: 2, behind: 0, files: [{ path: 'a', xy: ' M' }, { path: 'b', xy: '??' }] } },
    runMacro: runAnswer, stopMacro: { status: 200, body: { run: { id: 'r1', macro: 'm1', state: 'ending', started: Date.now() } } }, prompt: promptAnswer,
  })[action] || null });
  const left = m => Date.now() + m * 60000;
  const usage = async () => ({ status: 200, body: { limits: { claude: { fiveHour: { usedPercent: 40, resetsAt: left(150) }, sevenDay: { usedPercent: 10, resetsAt: left(5 * 1440) } } } } });
  const store = createLiveStore(createSeededFakeStore(), b.bridge, undefined, undefined, usage).start();
  t.after(() => { store.stop(); b.push(); });
  store.watchUsage(); // the card's usage section on screen
  let s = await until(store, s => s.macros.length === 3 && s.workspace.hasGit && s.usage.windows.length === 2 && s.workspace.folder === '/w/p9');
  assert.deepEqual(s.macros, [{ id: 'm1', title: 'Run tests', shortcut: '', running: false, note: 'Finished', warn: false, output: true }, { id: 'm2', title: 'Summarize', shortcut: '', running: false },
    { id: 'm3', title: 'Deploy', shortcut: '', running: false, note: 'Changed outside P9: make ship', warn: true }], 'the project\'s macros, none running, no key shown (not wired), the last run\'s end and a changed command');
  assert.deepEqual(s.usage.windows.map(w => [w.label, w.usedPercent, w.pacePercent]), [['5h', 40, 50], ['7d', 10, 29]], 'used, and how much of each window is gone');
  assert.equal(s.usage.contextPercent, undefined, 'no context reading yet');
  assert.deepEqual(s.workspace, { folder: '/w/p9', hasGit: true, branch: 'next/x', status: '2 changed · ↑2', scripts: [] });
  assert.deepEqual(s.artifacts.map(a => [a.title, a.kind, a.detail]), [['Demo page', 'HTML', 'html']]);
  assert.ok(!s.macros.some(m => m.id.startsWith('m-')), 'never the seeded macros');
  b.push(ev(10, A, 'update', { sessionUpdate: 'usage_update', used: 50, size: 200 }));
  s = await until(store, s => s.usage.contextPercent === 25);
  assert.ok(store.toggleMacro('m1'));
  assert.equal(store.toggleMacro('m1'), false, 'a second click while the first is out sends nothing');
  s = await until(store, s => s.macros[0].running);
  assert.equal(s.macros[0].state, 'Running');
  const noOp = ({ op, ...x }) => x; // liveCall's operation ID
  assert.deepEqual(noOp(b.calls.find(([a]) => a === 'runMacro')[1]), { id: A, macro: 'm1', rev: 1, trigger: 'click' }, 'a command macro starts a run of the entry as read');
  await waitFor(() => b.calls.filter(([a]) => a === 'macros').length >= 2, 'the list read again after a run');
  assert.ok(store.toggleMacro('m1'));
  await waitFor(() => b.calls.some(([a]) => a === 'stopMacro'), 'a stop');
  assert.deepEqual(noOp(b.calls.find(([a]) => a === 'stopMacro')[1]), { id: A, macro: 'm1', run: 'r1' }, 'Stop names the run the card shows');
  assert.ok(store.toggleMacro('m2'));
  await waitFor(() => b.calls.some(([a, x]) => a === 'prompt' && x.macro), 'a prompt macro sent');
  const sent = b.calls.find(([a, x]) => a === 'prompt' && x.macro)[1];
  assert.deepEqual([sent.id, sent.text, sent.macro, sent.rev], [A, 'Sum it up', 'm2', 2], 'a prompt macro goes as a message carrying its entry');
  promptAnswer = { status: 409, body: { error: 'odd-refusal' } };
  const apart = () => new Promise(r => setTimeout(r, 550)); // a later click, not a double click's second half
  await apart();
  assert.ok(store.toggleMacro('m2'));
  s = await until(store, s => s.chats.find(c => c.id === A).sendError);
  assert.equal(s.chats.find(c => c.id === A).sendError, 'Not sent (odd-refusal).', 'a refused prompt macro does not say its text went back in the box');
  runAnswer = { status: 409, body: { error: 'macros-need-tmux' } };
  b.push(ev(11, A, 'macro', { run: { id: 'r1', macro: 'm1', state: 'failed', code: 1, started: Date.now(), ended: Date.now() } }));
  s = await until(store, s => !s.macros[0].running);
  assert.deepEqual([s.macros[0].note, s.macros[0].warn], ['Failed · exit 1', true], 'a failed run says so, with its exit code');
  await apart();
  assert.ok(store.toggleMacro('m1'));
  s = await until(store, s => /did not start/.test(s.chats.find(c => c.id === A).sendError));
  assert.match(s.chats.find(c => c.id === A).sendError, /^Run tests did not start: Command macros need P9's terminal service/);
  runAnswer = { status: 201, body: { run: { id: 'r2', macro: 'm1', state: 'running', started: Date.now() } } };
  await apart();
  assert.ok(store.toggleMacro('m1'));
  s = await until(store, s => s.macros[0].running);
  assert.equal(s.chats.find(c => c.id === A).sendError, null, 'a retry that started clears the failed try\'s words');
  const reads = a => b.calls.filter(([x]) => x === a).length, git = reads('gitStatus'), lists = reads('macros'), folders = reads('chatFolder');
  win.dispatchEvent(new Event('focus'));
  await waitFor(() => reads('gitStatus') > git && reads('macros') > lists, 'the window\'s focus reads git and the macros again');
  await waitFor(() => (store.getState(), reads('chatFolder') > folders), 'and the open chat\'s folder again (a checkout removed outside P9)');
  assert.equal(store.toggleMacro('m-tests'), false, 'a macro not in the project does nothing');
});

test('live store: a changed command runs only after its confirmation, a turn\'s end anywhere reads git and macros again, usage is read only while the card shows it', async (t) => {
  const asked = [], had = globalThis.confirm; let answer = false;
  globalThis.confirm = msg => { asked.push(msg); return answer; };
  t.after(() => { globalThis.confirm = had; });
  const b = bridge({ act: action => ({
    macros: { status: 200, body: { macros: [{ id: 'm3', rev: 4, name: 'Deploy', kind: 'command', command: 'make ship', trusted: false }, { id: 'm4', rev: 1, name: 'Sum', kind: 'prompt', text: 'Sum it up' }] } },
    prompt: { status: 202, body: {} },
    macroRuns: { status: 200, body: { runs: [] } },
    chatFolder: { status: 200, body: { folder: '/w', branch: 'main', cursor: 8 } },
    gitStatus: { status: 200, body: { branch: 'main', ahead: 0, behind: 0, files: [] } },
    runMacro: { status: 201, body: { run: { id: 'r9', macro: 'm3', state: 'running', started: Date.now() } } },
  })[action] || null });
  let reads = 0;
  const usage = async () => { reads++; return { status: 200, body: { limits: {} } }; };
  const store = createLiveStore(createSeededFakeStore(), b.bridge, undefined, undefined, usage).start();
  t.after(() => { store.stop(); b.push(); });
  await until(store, s => s.macros.length === 2 && s.workspace.branch === 'main');
  const runs = () => b.calls.filter(([a]) => a === 'runMacro').length;
  store.toggleMacro('m3'); store.toggleMacro('m3');
  await new Promise(r => setTimeout(r, 50));
  assert.equal(runs(), 0, 'two quick clicks, both declined at the confirmation: nothing runs');
  assert.equal(asked.length, 2);
  assert.match(asked[0], /Deploy was changed outside P9[\s\S]*make ship/, 'the confirmation shows what it runs');
  answer = true;
  assert.ok(store.toggleMacro('m3'));
  await waitFor(() => runs() === 1, 'confirmed, it runs');
  await until(store, s => s.macros[0].running);
  assert.ok(store.toggleMacro('m3', 'run'));
  await new Promise(r => setTimeout(r, 50));
  assert.ok(!b.calls.some(([a]) => a === 'stopMacro'), 'the row clicked again once its run started does not stop it (only Stop does)');
  assert.equal(b.calls.find(([a]) => a === 'runMacro')[1].rev, 4);
  // A double click on a prompt macro whose first send was answered between the clicks queues it once.
  const sends = () => b.calls.filter(([a]) => a === 'prompt').length;
  store.toggleMacro('m4'); await waitFor(() => sends() === 1, 'the first click sends'); await new Promise(r => setTimeout(r, 30));
  store.toggleMacro('m4'); await new Promise(r => setTimeout(r, 50));
  assert.equal(sends(), 1, 'the double click\'s second half sends nothing');
  assert.equal(reads, 0, 'no usage read while no card shows it');
  const unwatch = store.watchUsage();
  await waitFor(() => reads === 1, 'showing the usage reads it');
  unwatch();
  const gitA = () => b.calls.filter(([a, x]) => a === 'gitStatus' && x.id === A).length, lists = () => b.calls.filter(([a]) => a === 'macros').length;
  const [g0, l0] = [gitA(), lists()];
  assert.ok(store.selectChat(B));
  await until(store, s => s.activeChatId === B && s.workspace.branch === 'main');
  b.push(ev(30, A, 'turn-end', { stopReason: 'end_turn' }));
  await new Promise(r => setTimeout(r, 50));
  assert.ok(store.selectChat(A));
  await waitFor(() => gitA() > g0 && lists() > l0, 'a turn that ended while another chat was open: git and the macros are read again');
  assert.equal(reads, 1, 'a turn\'s end reads no usage while no card shows it');
  const g1 = gitA(); b.push(ev(31, A, 'macro', { run: { id: 'r9', macro: 'm1', state: 'done', started: Date.now() - 1000 } }));
  await waitFor(() => gitA() > g1, 'a macro run that ended reads the open chat\'s git again');
});

// Checks still running on an open chat's PR are read again every 30 s; the read due while another chat was open
// happens when the chat is open again, not only at its next status read.
test('live card: a PR with running checks is read again on returning to its chat after its timer fired elsewhere', async () => {
  const timers = [], later = fn => { timers.push(fn); return timers.length; }, tick = () => new Promise(r => setTimeout(r, 0));
  const calls = [];
  const ST = { root: '/w', branch: 'feat/x', head: 'abc1234', remote: 'origin', upBranch: 'feat/x', ahead: 0, behind: 0, files: [] };
  const call = async (action, { id }) => {
    calls.push([action, id]);
    return { gitStatus: { status: 200, body: ST }, macros: { status: 200, body: { macros: [] } }, macroRuns: { status: 200, body: { runs: [] } },
      chatFolder: { status: 200, body: { folder: '/w', cursor: 1 } },
      gitPr: { status: 200, body: { root: '/w', remote: 'origin', branch: 'feat/x', local: 'feat/x', head: 'abc1234', gh: 'ok',
        pr: { number: 7, url: 'https://github.com/o/r/pull/7', title: 'T', checksWord: '1 running', detail: { state: 'OPEN', isDraft: false, mergeable: 'MERGEABLE', checks: 'PENDING', methods: ['squash'], base: 'main', headOid: 'abc1234' } } } } }[action];
  };
  const chats = Object.fromEntries(['a', 'b'].map(id => [id, { id, loaded: true, project: 'p', agent: 'x', folder: '/w', events: [] }]));
  const card = liveCard({ call, usage: null, chat: id => chats[id], emit() {}, later });
  const prReads = () => calls.filter(c => c[0] === 'gitPr' && c[1] === 'a').length;
  card.view(chats.a); await tick(); await tick();
  assert.equal(prReads(), 1, 'the PR is read with the status');
  card.view(chats.b); await tick(); await tick();
  timers.splice(0).forEach(f => f()); await tick();
  assert.equal(prReads(), 1, 'not read while another chat is open');
  card.view(chats.a); await tick();
  assert.equal(prReads(), 2, 'read on returning to the chat');
});

test('live card: a PR re-read for the same commit keeps the last answer on the card; one for a moved commit shows none until it lands', async () => {
  const timers = [], later = fn => { timers.push(fn); return timers.length; }, tick = () => new Promise(r => setTimeout(r, 0));
  const ST = { root: '/w', branch: 'feat/x', head: 'abc1234', remote: 'origin', upBranch: 'feat/x', ahead: 0, behind: 0, files: [] };
  const waiting = []; let fail = false;
  const answer = head => fail ? { status: 500, body: {} } : ({ status: 200, body: { root: '/w', remote: 'origin', branch: 'feat/x', local: 'feat/x', head, gh: 'ok',
    pr: { number: 7, url: 'https://github.com/o/r/pull/7', title: 'T', checksWord: '1 running', detail: { state: 'OPEN', isDraft: false, mergeable: 'MERGEABLE', checks: 'PENDING', methods: ['squash'], base: 'main', headOid: head } } } });
  const call = async action => action === 'gitPr' ? new Promise(r => waiting.push(() => r(answer(ST.head))))
    : { gitStatus: { status: 200, body: { ...ST } }, macros: { status: 200, body: { macros: [] } }, macroRuns: { status: 200, body: { runs: [] } }, chatFolder: { status: 200, body: { folder: '/w', cursor: 1 } } }[action];
  const a = { id: 'a', loaded: true, project: 'p', agent: 'x', folder: '/w', events: [] };
  const card = liveCard({ call, usage: null, chat: () => a, emit() {}, later });
  card.view(a); await tick(); await tick();
  waiting.splice(0).forEach(f => f()); await tick();
  const first = card.view(a).git.pr;
  assert.equal(first?.pr?.number, 7, 'the answer shows');
  timers.splice(0).forEach(f => f()); await tick();
  assert.equal(waiting.length, 1, 'the 30 s timer read it again');
  assert.equal(card.view(a).git.pr, first, 'while that read is out, the last answer for the same commit stays');
  waiting.splice(0).forEach(f => f()); await tick();
  assert.equal(card.view(a).git.pr, first, 'the same answer again keeps the old object, so nothing drawn from it changes');
  fail = true; timers.splice(0).forEach(f => f()); await tick(); waiting.splice(0).forEach(f => f()); await tick();
  assert.equal(card.view(a).git.pr, first, 'a failed re-read keeps the last answer for the same commit');
  assert.equal(timers.length, 1, 'and reads it again in 30 s');
  fail = false; ST.head = 'def5678'; card.turnEnded(a); card.view(a); await tick(); await tick();
  assert.equal(waiting.length, 1, 'a moved commit reads the PR again');
  assert.equal(card.view(a).git.pr, null, 'and shows none until GitHub answers for it');
  waiting.splice(0).forEach(f => f()); await tick();
  assert.equal(card.view(a).git.pr?.head, 'def5678');
  fail = true; ST.head = 'fed9876'; card.turnEnded(a); card.view(a); await tick(); await tick(); waiting.splice(0).forEach(f => f()); await tick();
  const err = card.view(a).git.pr;
  assert.equal(err?.gh, 'error', 'a new commit whose PR read fails says so');
  card.gitPr(a); card.view(a); await tick(); await tick(); waiting.splice(0).forEach(f => f()); await tick();
  assert.equal(card.view(a).git.pr, err, 'the same failure again keeps the old object');
});

test('live card: a failed re-read stays due until one lands, a turn\'s end re-reads every chat\'s git, a missing folder says so once, a usage change during a read reads again, nothing is scheduled after stop', async () => {
  const timers = [], later = fn => { timers.push(fn); return timers.length; }, tick = () => new Promise(r => setTimeout(r, 0));
  let up = true; const calls = [];
  const call = async (action, { id }) => {
    calls.push([action, id]);
    if (!up && (action === 'gitStatus' || action === 'macros')) return { status: 503, body: { error: 'daemon-unavailable' } };
    return { gitStatus: { status: 200, body: { branch: 'main', files: [] } }, macros: { status: 200, body: { macros: [] } }, macroRuns: { status: 200, body: { runs: [] } },
      chatFolder: id === 'c' ? { status: 404, body: { error: 'no-folder' } } : { status: 200, body: { folder: '/w', cursor: 1 } } }[action];
  };
  let reads = 0, answer = null;
  const usage = () => { reads++; return new Promise(r => { answer = (ok = true) => r(ok ? { status: 200, body: { limits: { x: { fiveHour: { usedPercent: 40, resetsAt: Date.now() + 3600e3 } } } } } : { status: 503 }); }); };
  const chats = Object.fromEntries(['a', 'b', 'c'].map(id => [id, { id, loaded: true, project: 'p', agent: 'x', folder: '/saved/' + id, events: [] }]));
  const card = liveCard({ call, usage, chat: id => chats[id], emit() {}, later });
  const n = (action, id) => calls.filter(c => c[0] === action && c[1] === id).length;
  for (const id of ['a', 'b', 'c']) card.view(chats[id]);
  await tick();
  card.turnEnded(chats.a); card.view(chats.b); await tick();
  assert.equal(n('gitStatus', 'b'), 2, 'a turn that ended in a: b (maybe the same checkout) reads git again when shown');
  up = false; card.refresh(); card.view(chats.a); await tick();
  const [g, l] = [n('gitStatus', 'a'), n('macros', 'p')];
  up = true; timers.splice(0).forEach(f => f()); card.view(chats.a); await tick();
  assert.ok(n('gitStatus', 'a') > g && n('macros', 'p') > l, 'the daemon back after a failed re-read: git and the macros are read again');
  card.view(chats.c); await tick(); const f0 = n('chatFolder', 'c');
  card.view(chats.c); timers.splice(0).forEach(f => f()); card.view(chats.c); await tick();
  assert.equal(n('chatFolder', 'c'), f0, 'a missing folder is an answer, not a failure to retry');
  assert.equal(card.view(chats.c).workspace.folder, 'Folder unavailable', 'and the card says so, not the saved path');
  card.refresh(); card.view(chats.c); await tick();
  assert.equal(n('chatFolder', 'c'), f0, 'the card\'s refresh alone does not read a folder again (the store\'s focus marks it due)');
  timers.length = 0;
  const unwatch = card.watch(); assert.equal(reads, 1);
  card.usage(); answer(); await tick();
  assert.equal(reads, 2, 'new limits reported during a read: one more read when it ends');
  answer(false); await tick();
  assert.equal(card.view(chats.a).usage.windows.length, 1, 'a failed follow-up keeps what the read before it brought');
  unwatch(); card.watch(); timers.splice(0).forEach(f => f()); await tick();
  assert.equal(reads, 3, 'closed and opened again within the minute: the minute still comes round');
  answer();
  const left = timers.length; card.stop(); answer(); await tick();
  assert.equal(timers.length, left, 'a read that ends after stop schedules nothing');
  unwatch();
});

test('live card: a folder is read once, again on a project change during its read, again after a daemon that did not answer, newest answer shown; a turn\'s end reads the macros again, a removed macro\'s run keeps its row', async () => {
  const calls = [], tick = () => new Promise(r => setTimeout(r, 0));
  // held: folder reads waiting for the test to answer them, in the order they went out.
  let held = null, folder = { status: 200, body: { folder: '/w', cursor: 1 } };
  const call = (action, { id }) => {
    calls.push([action, id]);
    if (action === 'chatFolder' && held) return new Promise(r => held.push(r));
    return Promise.resolve({ macros: { status: 200, body: { macros: [{ id: 'm1', name: 'Tests', kind: 'command' }] } },
      macroRuns: { status: 200, body: { runs: [] } }, chatFolder: folder }[action]);
  };
  const chats = Object.fromEntries(['a'].map(id => [id, { id, loaded: true, project: 'p', agent: 'x', events: [] }]));
  const timers = [], card = liveCard({ call, usage: null, chat: id => chats[id], emit() {}, later: fn => timers.push(fn) });
  const n = (action, id) => calls.filter(c => c[0] === action && c[1] === id).length;
  card.view(chats.a);
  await tick();
  assert.equal(card.view(chats.a).workspace.folder, '/w');
  card.refresh(); card.view(chats.a); await tick();
  assert.equal(n('chatFolder', 'a'), 1, 'the card\'s refresh alone does not read the folder again');
  // Two project changes (applyEvent clears folderAsked), the second while the first one's read is out.
  held = []; chats.a.folderAsked = false; card.view(chats.a); chats.a.folderAsked = false; card.view(chats.a);
  assert.equal(n('chatFolder', 'a'), 3, 'a project change during a folder read reads it again');
  const [first, second] = held; held = null;
  second({ status: 404, body: { error: 'folder-unavailable', cursor: 4 } }); await tick();
  first({ status: 200, body: { folder: '/x', cursor: 3 } }); await tick();
  assert.equal(card.view(chats.a).workspace.folder, 'Folder unavailable', 'the newer answer shows, whichever lands last');
  assert.equal(n('chatFolder', 'a'), 3, 'and the folder is not read again once answered');
  // A daemon that did not answer: a 503, or the bridge's own answer at its deadline (live-call.mjs).
  for (const [k, none] of [[4, { status: 503, body: { error: 'daemon-unavailable' } }], [6, { status: 409, body: { error: 'outcome-unknown' } }]]) {
    folder = none; chats.a.folderAsked = false; card.view(chats.a); await tick();
    card.view(chats.a); await tick();
    assert.equal(n('chatFolder', 'a'), k, `${none.body.error}: not asked again at once`);
    folder = { status: 200, body: { folder: '/y' + k, cursor: 6 + k } }; timers.splice(0).forEach(f => f()); card.view(chats.a); await tick();
    assert.equal(card.view(chats.a).workspace.folder, '/y' + k, `${none.body.error}: asked again after the wait, and what it says shows`);
  }
  const l = n('macros', 'p'); card.turnEnded(chats.a); card.view(chats.a); await tick();
  assert.equal(n('macros', 'p'), l + 1, 'a turn\'s end reads the macros again');
  chats.a.mruns = [{ id: 'r7', macro: 'gone', name: 'Old deploy', state: 'running', started: Date.now() - 45000 }];
  const rows = card.view(chats.a).macros;
  assert.deepEqual(rows.map(m => [m.id, m.title, m.running]), [['m1', 'Tests', false], ['gone', 'Old deploy', true]], 'a run whose macro was removed keeps its row');
  assert.equal(card.run(chats.a, 'gone')?.id, 'r7', 'and its Stop finds the run');
  assert.equal(rows[1].elapsed, '<1 min', 'a run 45 s old reads under a minute, as on the old card (not rounded up)');
});

test('live card: git says reading, failed, not a repository and folder gone apart; a failed read drops the old status; a read out when a turn ends is read again; git saying the folder is gone reads the folder again; no chat open is not loading', async () => {
  const calls = [], held = new Map(), tick = () => new Promise(r => setTimeout(r, 0));
  const GIT = { e: { status: 409, body: { error: 'not-a-repo' } }, f: { status: 409, body: { error: 'status-failed' } }, g: { status: 409, body: { error: 'folder-unavailable' } } };
  let a = { status: 200, body: { branch: 'main', ahead: 0, behind: 1, files: [{ path: 'x', xy: ' M' }] } };
  const call = (action, { id }) => {
    calls.push([action, id]);
    if (action === 'gitStatus' && id === 'd' && !held.has(id)) return new Promise(r => held.set(id, () => r({ status: 200, body: { branch: 'main', files: [] } })));
    return Promise.resolve({ gitStatus: id === 'a' ? a : GIT[id] ?? { status: 200, body: { branch: 'main', files: [] } }, macros: { status: 200, body: { macros: [] } },
      macroRuns: { status: 200, body: { runs: [] } }, chatFolder: { status: 200, body: { folder: '/w', cursor: 1 } } }[action]);
  };
  const chats = Object.fromEntries(['a', 'd', 'e', 'f', 'g'].map(id => [id, { id, loaded: true, project: 'p', agent: 'x', events: [] }]));
  const timers = [], card = liveCard({ call, usage: null, chat: id => chats[id], emit() {}, later: fn => timers.push(fn) });
  const n = (act, id) => calls.filter(c => c[0] === act && c[1] === id).length, status = id => card.view(chats[id]).workspace.status;
  for (const id of ['a', 'e', 'f', 'g']) card.view(chats[id]);
  assert.equal(status('d'), 'Reading git…', 'a git read not back yet says so');
  await tick();
  assert.equal(status('a'), '1 changed · ↓1');
  assert.equal(status('e'), 'No git repository', 'only not-a-repo says no repository');
  assert.equal(status('f'), 'Git status unavailable', 'a failed git command is not "no repository"');
  assert.equal(status('g'), 'Folder unavailable');
  assert.equal(n('chatFolder', 'g'), 2, 'git saying the folder is gone reads the folder again');
  card.turnEnded(chats.e); held.get('d')(); await tick(); card.view(chats.d); await tick();
  assert.equal(n('gitStatus', 'd'), 2, 'a turn that ended while d\'s first read was out: d reads again');
  a = { status: 503, body: { error: 'daemon-unavailable' } }; card.view(chats.a); await tick();
  assert.deepEqual([card.view(chats.a).workspace.hasGit, status('a')], [false, 'Could not read git status'], 'a read with no answer drops the old status and says so');
  a = { status: 409, body: { error: 'outcome-unknown' } }; timers.splice(0).forEach(f => f()); card.view(chats.a); await tick();
  assert.equal(status('a'), 'Could not read git status', 'outcome-unknown is no answer too');
  a = { status: 200, body: { branch: null, files: [] } }; timers.splice(0).forEach(f => f()); card.view(chats.a); await tick();
  assert.deepEqual([card.view(chats.a).workspace.branch, status('a')], ['Detached HEAD', 'Clean working tree'], 'read again after the wait');
  card.stop();
  const store = createLiveStore(createSeededFakeStore(), bridge({ list: [] }).bridge);
  assert.equal(store.getState().workspace.status, 'Loading…', 'before the list is read');
  store.start(); const s = await until(store, s => s.workspace.status !== 'Loading…');
  assert.equal(s.workspace.status, 'No chat open', 'a daemon with no chats is not loading');
  store.stop();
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

// MIGRATION-PLAN Part 2 chat order: the list sorts as the old screen's panel does (pinned first, then said, the time the
// user last sent, or when the chat was made). Two running chats' output never swaps them; a send or a new chat goes on top.
test('live store: two running chats emitting output keep their order; a send moves that chat to the top; a new chat is on top', async (t) => {
  const D = '44444444-4444-4444-8444-444444444444', E = '55555555-5555-4555-8555-555555555555', P = '66666666-6666-4666-8666-666666666666';
  const list = [...LIST, { id: D, provider: 'claude', title: 'Said last', folder: '/w', created: T0 - 9000, used: T0 - 2000, said: T0 - 2000, state: 'turn' },
    { id: E, provider: 'codex', title: 'Said before', folder: '/w', created: T0 - 9000, used: T0 - 3000, said: T0 - 3000, state: 'turn' },
    { id: P, provider: 'claude', title: 'Pinned', folder: '/w', created: T0 - 9e6, used: T0 - 9e6, said: T0 - 9e6, state: 'idle', pinned: true }];
  const b = bridge({ list }), store = createLiveStore(createSeededFakeStore(), b.bridge).start();
  t.after(() => { store.stop(); b.push(); });
  const ids = () => store.getState().chats.map(c => c.id).filter(id => [D, E, 'new-one'].includes(id));
  await until(store, s => s.chats.find(c => c.id === A)?.messages.length);
  assert.deepEqual(ids(), [D, E], 'the chat the user wrote in last first');
  b.push(chunk(9, E, 'working'), chunk(10, D, 'working'), chunk(11, E, 'still working')); await b.polled(11);
  assert.deepEqual(ids(), [D, E], 'agent output moves no row');
  b.push(ev(12, E, 'user', { text: 'and this' })); await b.polled(12);
  assert.deepEqual(ids(), [E, D], 'the chat the user just wrote to goes to the top');
  b.push(chunk(13, D, 'more')); await b.polled(13);
  assert.deepEqual(ids(), [E, D], 'output after it still moves nothing');
  b.push(ev(14, 'new-one', 'created', { provider: 'codex', title: 'Fresh', folder: '/w' })); await b.polled(14);
  assert.deepEqual(store.getState().chats.slice(0, 3).map(c => c.id), [P, 'new-one', E], 'a new chat is on top, under the pinned one');
});

// The list holds still while chats run: only a message the user sends moves a chat up. A turn ending, a question, an
// approval, an error, an Ask or a message from another chat moves nothing, and the daemon's raised is not read.
test('live store: only a send moves a chat up; a turn end, a question, an approval, an error, an Ask or another chat\'s message do not', async (t) => {
  const D = '44444444-4444-4444-8444-444444444444', E = '55555555-5555-4555-8555-555555555555';
  const list = [{ id: D, provider: 'claude', title: 'Said last', folder: '/w', created: T0 - 9000, used: T0 - 2000, said: T0 - 2000, state: 'turn' },
    { id: E, provider: 'codex', title: 'Ended last', folder: '/w', created: T0 - 9000, used: T0 - 1000, said: T0 - 3000, raised: T0 - 1000, state: 'turn' }];
  const b = bridge({ list, history: [] }), store = createLiveStore(createSeededFakeStore(), b.bridge).start();
  t.after(() => { store.stop(); b.push(); });
  const ids = () => store.getState().chats.map(c => c.id);
  await until(store, s => s.activeChatId);
  assert.deepEqual(ids(), [D, E], 'the chat last written in is on top, not the one whose turn ended later');
  assert.equal(store.getState().activeChatId, D, 'opening picks the chat last written in');
  b.push(chunk(9, D, 'working'), chunk(10, E, 'working'), chunk(11, E, 'still working')); await b.polled(11);
  assert.deepEqual(ids(), [D, E], 'agent output moves no row');
  b.push(ev(12, E, 'turn-end', { stopReason: 'end_turn' })); await b.polled(12);
  assert.deepEqual(ids(), [D, E], 'a turn end moves nothing');
  b.push(ev(13, E, 'question', { request: 'q1', message: 'Deploy where?', form: null })); await b.polled(13);
  assert.deepEqual(ids(), [D, E], 'a question moves nothing');
  b.push(ev(14, E, 'approval', { request: 'r1', toolCall: { title: 'Run rm' }, options: [{ optionId: 'allow', name: 'Allow', kind: 'allow_once' }] })); await b.polled(14);
  assert.deepEqual(ids(), [D, E], 'an approval moves nothing');
  b.push(ev(15, E, 'error', { message: 'Usage limit reached', ends: true })); await b.polled(15);
  assert.deepEqual(ids(), [D, E], 'an error that ended the turn moves nothing');
  b.push(ev(16, E, 'ask', { id: 'k1', chat: E, from: D, question: 'Which branch?', state: 'open' })); await b.polled(16);
  assert.deepEqual(ids(), [D, E], 'an open Ask moves nothing');
  b.push(ev(17, E, 'user', { text: 'from the lead', from: D, fromTitle: 'Said last' })); await b.polled(17);
  assert.deepEqual(ids(), [D, E], 'a message another chat sent moves nothing');
  b.push(ev(18, E, 'user', { text: 'my turn' })); await b.polled(18);
  assert.deepEqual(ids(), [E, D], 'the user\'s own message moves its chat to the top');
});

// MIGRATION-PLAN phone-catchup: a phone reopened after a while gets a full page of live events (the daemon's 500); it reads
// the current state (head, list, the open chat's tail) instead of every page of the gap, as the old phone page's jump does.
// Reload chats reads it again on demand; the page shown again asks a new poll at once instead of waiting on one a sleep cut.
test('live store: a full page of live events catches up from the current state, Reload reads it again, the page shown again polls again at once', async (t) => {
  const doc = Object.assign(new EventTarget(), { hidden: false }), had = Object.hasOwn(globalThis, 'document');
  globalThis.document = doc;
  const history = [...HISTORY], list = LIST.map(c => ({ ...c })), b = bridge({ history, list, act: a => a === 'macroRuns' && { status: 200, body: { runs: [] } } });
  const store = createLiveStore(createSeededFakeStore(), b.bridge).start();
  // The agents' model lists are shared by every store (module state): this test's late config would hide the next test's.
  t.after(() => { store.stop(); b.push(); if (!had) delete globalThis.document; for (const o of [lastModels, lastPickers, listsAt]) for (const k in o) delete o[k]; });
  await until(store, s => s.chats.find(c => c.id === A)?.messages.length);
  const heads = () => b.calls.filter(([a, body]) => a === 'events' && body.only?.length === 0).length, polls = () => b.calls.filter(([a, body]) => a === 'events' && !body.only).length;
  assert.equal(heads(), 1);
  // While away: 500 events in A (its reply going on), and B renamed; the list says so.
  const away = Array.from({ length: 500 }, (_, i) => chunk(9 + i, A, i === 499 ? ' Last piece.' : ' x'));
  history.push(...away); list[1].title = 'Renamed while away';
  b.push(...away);
  let s = await until(store, s => s.chats.find(c => c.id === B)?.title === 'Renamed while away');
  assert.equal(heads(), 2, 'the full page read the head again');
  s = await until(store, s => s.chats.find(c => c.id === A)?.messages.at(-1)?.text?.endsWith(' Last piece.'));
  assert.equal(s.activeChatId, A, 'the open chat stays open');
  await b.polled(508);
  assert.ok(!b.calls.some(([a, body]) => a === 'events' && !body.only && body.after > 8 && body.after < 508), 'no page of the gap was asked for');
  // A model and effort picked for the next message are the user's: a rebuilt chat keeps them (review #945 r1). Its macro
  // runs are read again, since the rebuilt chat holds none.
  const o = (...v) => v.map(x => ({ value: x, name: x[0].toUpperCase() + x.slice(1) }));
  const config = ev(509, A, 'config', { model: { current: 'deep', options: o('deep', 'quick') }, pickers: [{ id: 'effort', name: 'Effort', category: 'thought_level', current: 'high', options: o('low', 'high') }] });
  history.push(config); b.push(config);
  await until(store, s => s.modelConfig.modelId === 'deep');
  store.setModelConfig({ modelId: 'quick', effort: 'low' });
  const runs = () => b.calls.filter(([a, body]) => a === 'macroRuns' && body.id === A).length, runs0 = runs();
  // Reload chats: the list and the open chat are read again.
  list[0].title = 'Renamed by reload';
  await store.reload();
  assert.equal(heads(), 3);
  assert.equal(store.getState().chats.find(c => c.id === A).title, 'Renamed by reload');
  s = await until(store, s => s.chats.find(c => c.id === A)?.messages.at(-1)?.text?.endsWith(' Last piece.') && runs() > runs0);
  assert.deepEqual([s.modelConfig.modelId, s.modelConfig.effort], ['quick', 'low'], 'the picks outlive the rebuild');
  // A poll out with no answer (a sleep cut it): the page shown again asks again at once, from the same cursor.
  await b.polled(509);
  const n = polls();
  doc.dispatchEvent(new Event('visibilitychange'));
  await waitFor(() => polls() > n, 'a new poll on the page shown');
  assert.equal(b.calls.filter(([a, body]) => a === 'events' && !body.only).at(-1)[1].after, 509);
});

// MIGRATION-PLAN phone-boot: the screen draws a loader until the first list is in, not an empty list; offline is the daemon
// not reached, set while it fails and cleared when it answers, before the first list and after it.
test('live store: ready waits for the first list, offline follows the daemon before and after it', async (t) => {
  const b = bridge(); b.fail.add('list');
  const store = createLiveStore(createSeededFakeStore(), b.bridge).start();
  t.after(() => { store.stop(); b.push(); });
  let s = await until(store, s => s.live.offline);
  assert.equal(s.live.ready, false, 'no list yet: still loading');
  assert.match(s.live.error, /daemon-unavailable/);
  b.fail.delete('list');
  s = await until(store, s => s.live.ready);
  assert.equal(s.live.offline, false, 'the list came: online');
  b.fail.add('poll'); b.push();
  s = await until(store, s => s.live.offline);
  assert.equal(s.live.ready, true, 'a failed poll after the list keeps what is drawn');
  b.fail.delete('poll'); b.push(chunk(9, A, ' back'));
  await until(store, s => !s.live.offline);
});

// MIGRATION-PLAN Part 2 PR 2b (review #698 r1 #7): a chat moved in from another P9 comes as its whole old history, its
// 'created' naming the other computer's project, then 'moved-in'. It shows as the destination's row: stopped, in no project.
// Review #714 r1: the move arrives after startup; the imported history's project and archive end at moved-in.
test('live store: a chat moved in is stopped and in no project here, before and after its transcript is read', async (t) => {
  const M = '44444444-4444-4444-8444-444444444444', history = [...HISTORY];
  const b = bridge({ history }), store = createLiveStore(createSeededFakeStore(), b.bridge).start();
  t.after(() => { store.stop(); b.push(); });
  await until(store, s => s.chats.find(c => c.id === A)?.messages.length);
  // A move is refused while a turn runs (move.mjs turn-running), so a moved history ends with its turn closed.
  const old = [ev(9, M, 'created', { provider: 'claude', title: 'Moved', folder: '/w', project: 'p1' }), ev(10, M, 'project', { project: 'p1' }), ev(11, M, 'archived', { archived: true }),
    ev(12, M, 'user', { text: 'carry this over' }), chunk(13, M, 'On it.'), ev(14, M, 'turn-end', { stopReason: 'end_turn' }), ev(15, M, 'moved-in', { from: 'laptop', to: '/w' })];
  history.push(...old);
  const lists = b.calls.filter(([a]) => a === 'list').length;
  b.push(...old);
  await b.polled(15);
  const row = () => store.getState().chats.find(c => c.id === M);
  assert.deepEqual([row().state, row().projectId, row().projectName, row().archived], ['stopped', null, 'No project', false]);
  assert.ok(store.selectChat(M));
  await until(store, s => s.chats.find(c => c.id === M).messages.some(m => m.text === 'carry this over'));
  assert.deepEqual([row().state, row().projectId, row().archived], ['stopped', null, false], 'its replayed history ends at the move');
  assert.ok(row().messages.some(x => /Moved here from another computer/.test(x.divider)), 'the move notice, from the history read');
  assert.ok(b.calls.some(([a, body]) => a === 'events' && body.only?.[0] === M), 'its history was read, not taken from the live events');
  assert.equal(b.calls.filter(([a]) => a === 'list').length, lists, 'no list read: nothing to fail or come back late');
  // After the boundary this computer's events apply as any chat's.
  history.push(ev(16, M, 'project', { project: 'p1' })); b.push(ev(16, M, 'project', { project: 'p1' }));
  await until(store, s => s.chats.find(c => c.id === M).projectId === 'p1');
});

// Review #714 r2 #5: the chat is open before the poll that holds moved-in; the read goes through the boundary.
test('live store: a moved chat open before its moved-in poll reads through the boundary and keeps that poll\'s later events', async (t) => {
  const M = '55555555-5555-4555-8555-555555555555', history = [...HISTORY];
  const b = bridge({ history }), store = createLiveStore(createSeededFakeStore(), b.bridge).start();
  t.after(() => { store.stop(); b.push(); });
  await until(store, s => s.chats.find(c => c.id === A)?.messages.length);
  const first = [ev(9, M, 'created', { provider: 'claude', title: 'Moved', folder: '/w', project: 'p1' }), ev(10, M, 'user', { text: 'first part' }), chunk(11, M, 'Ok.'), ev(12, M, 'turn-end', { stopReason: 'end_turn' })];
  history.push(...first); b.push(...first);
  await b.polled(12);
  assert.ok(store.selectChat(M));
  const second = [ev(13, M, 'project', { project: 'p1' }), ev(14, M, 'user', { text: 'second part' }), chunk(15, M, 'Done.'), ev(16, M, 'turn-end', { stopReason: 'end_turn' }),
    ev(17, M, 'moved-in', { from: 'laptop', to: '/w' }), ev(18, M, 'archived', { archived: true })];
  history.push(...second); b.push(...second);
  await until(store, s => { const c = s.chats.find(c => c.id === M); return c.messages.some(m => m.text === 'second part') && c.archived; });
  const row = store.getState().chats.find(c => c.id === M);
  assert.equal(row.projectId, null, 'the imported project ended at moved-in');
  assert.ok(row.messages.some(x => /Moved here from another computer/.test(x.divider)), 'the move notice is in the read');
  assert.equal(row.state, 'stopped');
});

// Review #714 redesign r1 #1: the move lands while the moved chat's read is still out; it opens on one page, not all of it.
test('live store: a move that lands while its chat is being read opens on one page with Show earlier', async (t) => {
  const M = '66666666-6666-4666-8666-666666666666', history = [...HISTORY];
  let release = () => {}; const slow = new Promise(r => { release = r; });
  const list = [...LIST, { id: M, provider: 'claude', title: 'Moved', folder: '/w', project: null, created: T0, used: T0, state: 'stopped' }];
  const b = bridge({ history, list, slowHistory: slow }), store = createLiveStore(createSeededFakeStore(), b.bridge).start();
  t.after(() => { store.stop(); b.push(); release(); });
  await b.polled(8);
  assert.ok(store.selectChat(M));
  await waitFor(() => b.calls.some(([a, body]) => a === 'events' && body.only?.[0] === M), 'its first read');
  const old = Array.from({ length: 250 }, (_, i) => ev(9 + i, M, 'user', { text: 'u' + (9 + i) }));
  old.push(ev(259, M, 'moved-in', { from: 'laptop', to: '/w' }), ev(260, M, 'user', { text: 'after the move' }));
  history.push(...old); b.push(...old);
  await b.polled(260);
  release();
  const m = () => store.getState().chats.find(c => c.id === M);
  await until(store, () => m().messages.some(x => x.text === 'after the move'));
  assert.ok(!m().messages.some(x => x.text === 'u9'), 'the oldest imported message is left for Show earlier');
  assert.equal(m().more, true);
  assert.ok(m().messages.some(x => /Moved here from another computer/.test(x.divider)));
  assert.equal(m().messages.filter(x => x.text === 'after the move').length, 1, 'the event after the move once');
});

test('live store: an event that lands while a chat loads applies once, on top of its history', async (t) => {
  let release; const slow = new Promise(r => { release = r; });
  const b = bridge({ slowHistory: slow }), store = createLiveStore(createSeededFakeStore(), b.bridge).start();
  t.after(() => { store.stop(); b.push(); });
  await until(store, s => s.activeChatId === A && s.chats.find(c => c.id === A).loading);
  b.push(ev(9, A, 'user', { text: 'And the tag?' }));
  await b.polled(9); // the live event was taken while the history read is still held
  release();
  const s = await until(store, s => s.chats.find(c => c.id === A)?.messages.length);
  const users = s.chats.find(c => c.id === A).messages.filter(m => m.role === 'user').map(m => m.text);
  assert.deepEqual(users, ['Read the deploy log', 'And the tag?']);
});

test('live store: a named title stays, a waiting or running chat is Working, notes say who sent them', async (t) => {
  const D = '44444444-4444-4444-8444-444444444444', E = '55555555-5555-4555-8555-555555555555';
  const list = [{ ...LIST[0], title: 'My name', named: true, waiting: true }, LIST[1], { id: D, provider: 'codex', title: 'Bg', folder: '/w', created: T0, used: T0, state: 'running', unprompted: true },
    { id: E, provider: 'codex', title: 'Turning', folder: '/w', created: T0, used: T0 - 1, state: 'turn' }];
  const history = [ev(1, A, 'update', { sessionUpdate: 'session_info_update', title: 'Agent title' }), ev(2, A, 'user', { text: 'from B', from: B, fromTitle: 'Old chat' }),
    ev(3, A, 'note', { text: 'a P9 note', from: 'p9' }), ev(4, A, 'note', { text: 'a note', from: B }), ev(5, A, 'user', { text: 'from a gone chat', from: 'gone-id' }), ev(6, A, 'approval', { request: 'r1', toolCall: { title: 'Edit x' }, options: [{ optionId: 'y', name: 'Allow', kind: 'allow_once' }] })];
  const b = bridge({ list, history }), store = createLiveStore(createSeededFakeStore(), b.bridge).start();
  t.after(() => { store.stop(); b.push(); });
  let s = await until(store, s => s.chats.find(c => c.id === A)?.messages.length);
  const a = s.chats.find(c => c.id === A);
  assert.equal(a.title, 'My name', "the agent's title does not replace a named one");
  assert.equal(a.state, 'needs-review');
  assert.deepEqual(a.messages.filter(m => m.role === 'user').map(m => [m.author, m.text]), [['Old chat', 'from B'], ['P9', 'a P9 note'], ['Old chat', 'a note'], ['a deleted chat', 'from a gone chat']],
    "P9's notes say P9 (its from is 'p9', not a chat), another chat's say its title (the old screen's senderName)");
  assert.equal(new Set(a.messages.map(m => m.id)).size, a.messages.length, 'each message keeps its own id, not its sender\'s');
  assert.equal(s.chats.find(c => c.id === D).state, 'running', 'a run nobody prompted is Working before it is opened');
  assert.equal(s.chats.find(c => c.id === E).state, 'running', "the daemon's turn state is Working");
  assert.equal(s.chats.find(c => c.id === B).state, 'stopped');
  // The daemon's answer alone clears the ask, before any turn-end.
  b.push(ev(9, A, 'answered', { request: 'r1', answer: { outcome: { outcome: 'selected', optionId: 'y' } } }));
  s = await until(store, s => s.chats.find(c => c.id === A).state !== 'needs-review');
  assert.ok(!s.chats.find(c => c.id === A).messages.some(m => m.ask), 'the answered approval is gone');
  assert.equal(s.chats.find(c => c.id === A).messages.at(-1).divider, 'You chose: Allow');
  b.push(ev(10, A, 'turn-end', { stopReason: 'end_turn' }));
  s = await until(store, s => s.chats.find(c => c.id === A).state === 'idle');
});

// A chat by an agent the catalog added (not one of the two built in) shows the catalog's short name as its agent and as
// its replies' author, not its id.
test('live store: a chat by a catalog agent shows its short name, not its id', async (t) => {
  const list = [{ ...LIST[0], provider: 'extra' }];
  const b = bridge({ list, act: (action) => action === 'agents' ? { status: 200, body: { agents: [{ id: 'extra', name: 'Extra Agent CLI', short: 'Extra', modes: [] }] } } : null });
  const store = createLiveStore(createSeededFakeStore(), b.bridge).start();
  t.after(() => { store.stop(); b.push(); });
  const s = await until(store, s => s.chats.find(c => c.id === A)?.agent === 'Extra' && s.chats.find(c => c.id === A).messages.some(m => m.role === 'assistant'));
  const a = s.chats.find(c => c.id === A);
  const replies = a.messages.filter(m => m.role === 'assistant');
  assert.ok(replies.length && replies.every(m => m.author === 'Extra'), JSON.stringify(a.messages.map(m => [m.role, m.author])));
});

test('live store: a running chat\'s row counts from its turn\'s start, kept on a steer and gone at its end; a Claude chat\'s card carries its cache clock, a Codex one\'s none', async (t) => {
  const b = bridge(), store = createLiveStore(createSeededFakeStore(), b.bridge).start();
  t.after(() => { store.stop(); b.push(); });
  const a = s => s.chats.find(c => c.id === A);
  let s = await until(store, s => a(s)?.messages.length);
  assert.equal(a(s).since, undefined, 'an idle chat has no turn start');
  assert.equal(s.usage.cacheFrom, T0 + 8000, 'the cache clock runs from the agent\'s last output (the old screen\'s lastEnd)');
  b.push(ev(9, A, 'user', { text: 'again' }));
  s = await until(store, s => a(s).state === 'running');
  assert.equal(a(s).since, T0 + 9000, 'the turn starts at its prompt');
  b.push(ev(10, A, 'user', { text: 'a steer' }), chunk(11, A, 'ok'));
  await b.polled(11);
  s = store.getState();
  assert.equal(a(s).since, T0 + 9000, 'a steer keeps the turn\'s start');
  assert.equal(s.usage.cacheFrom, T0 + 11000, 'output re-warms the cache');
  b.push(ev(11.5, A, 'error', { message: 'hand-off refused' }), chunk(11.7, A, 'on')); // review #978 r1
  await b.polled(11.7);
  assert.equal(a(store.getState()).since, T0 + 9000, 'an error that does not end the turn keeps its start');
  b.push(ev(12, A, 'turn-end', { stopReason: 'end_turn' }));
  s = await until(store, s => a(s).state === 'idle');
  assert.equal(a(s).since, undefined, 'the turn\'s end clears it');
  // A turn nobody prompted (a background task's report) starts at its first output and ends at its costed usage.
  b.push(chunk(13, A, 'woke up'));
  s = await until(store, s => a(s).state === 'running');
  assert.equal(a(s).since, T0 + 13000);
  b.push(ev(14, A, 'update', { sessionUpdate: 'usage_update', used: 1, size: 10, cost: { amount: 0.01 } }));
  s = await until(store, s => a(s).state === 'idle');
  assert.equal(a(s).since, undefined);
  assert.ok(store.selectChat(B));
  s = await until(store, s => s.activeChatId === B && s.chats.find(c => c.id === B).messages !== undefined && s.workspace.folder);
  assert.equal(s.usage.cacheFrom, undefined, 'a Codex chat has no cache clock');
});

// Review #978 r1: a chat already running when the window opened counts from its turn's start, as the daemon's list sends
// it, before its events are read and after, though its prompt is past the page read.
test('live store: a chat listed running counts from the turn start the list sends, read or not', async (t) => {
  const list = [{ ...LIST[0], state: 'turn', turnAt: T0 + 2000 }, { id: C, provider: 'codex', title: 'Unread', folder: '/w', created: T0, used: T0 - 1, state: 'turn', turnAt: T0 + 500 }];
  const b = bridge({ list, history: [chunk(3, A, 'still '), chunk(4, A, 'going')] }), store = createLiveStore(createSeededFakeStore(), b.bridge).start();
  t.after(() => { store.stop(); b.push(); });
  const a = s => s.chats.find(c => c.id === A);
  let s = await until(store, s => a(s)?.messages.length);
  assert.equal(s.chats.find(c => c.id === C).since, T0 + 500, 'a chat not read yet counts from the list\'s turn start');
  assert.equal(a(s).since, T0 + 2000, 'a read chat whose prompt is past the page keeps the list\'s turn start');
});

test('live store: a project renamed with no chat event shows its new name, from the poll\'s project count', async (t) => {
  let names = 'first', count = 3;
  const b = bridge({ projects: () => [{ id: 'p1', name: names, folder: '/w' }], seen: () => count });
  const store = createLiveStore(createSeededFakeStore(), b.bridge).start();
  t.after(() => { store.stop(); b.push(); });
  await until(store, s => s.projects[0]?.name === 'first' && s.chats.find(c => c.id === A)?.messages.length);
  // polls(n): the store sent its nth live poll, so every reply before it was applied (a read it asked for is already sent).
  const polls = n => waitFor(() => b.calls.filter(([a, x]) => a === 'events' && !x.only).length >= n, 'poll ' + n);
  await polls(1); b.push(); await polls(2); // the first reply sets the count (and reads once)
  const reads = () => b.calls.filter(([a]) => a === 'projects').length, before = reads();
  b.push(); await polls(3);
  assert.equal(reads(), before, 'the same count reads nothing');
  names = 'second'; count = 4;
  b.push();
  await until(store, s => s.projects[0]?.name === 'second' && s.chats.find(c => c.id === A).projectName === 'second');
});

test('live store: deleting the open chat opens the next one not archived; projects follow project events; a failed poll says so', async (t) => {
  let names = 'first';
  const b = bridge({ projects: () => [{ id: 'p1', name: names, folder: '/w' }] });
  b.fail.add('projects');
  const store = createLiveStore(createSeededFakeStore(), b.bridge).start();
  t.after(() => { store.stop(); b.push(); });
  await until(store, s => s.chats.find(c => c.id === A)?.messages.length);
  b.fail.delete('projects'); // a refused first read is tried again
  await until(store, s => s.projects[0]?.name === 'first');
  names = 'second';
  b.push(ev(9, A, 'project', { project: 'p1' }));
  await until(store, s => s.projects[0]?.name === 'second' && s.chats.find(c => c.id === A).projectName === 'second');
  b.push(ev(10, A, 'deleted'));
  let s = await until(store, s => s.activeChatId === B && s.chats.find(c => c.id === B).loading === false);
  assert.ok(!s.chats.some(c => c.id === A));
  b.fail.add('poll'); b.push();
  s = await until(store, s => s.live.error === 'Cannot load chats (daemon-unavailable). Retrying…');
  b.fail.delete('poll'); b.push(ev(11, B, 'renamed', { title: 'Back' }));
  await until(store, s => s.live.error === null);
});

test('live store: Show earlier puts the TAIL events before the oldest drawn in front; a failed read keeps the transcript', async (t) => {
  const many = Array.from({ length: 450 }, (_, i) => ev(i + 1, A, 'user', { text: 'm' + (i + 1) }));
  // An approval in the first older page, answered inside the drawn tail: Show earlier must not bring it back.
  many[239] = ev(240, A, 'approval', { request: 'old', toolCall: { title: 'Edit x' }, options: [{ optionId: 'y', name: 'Allow', kind: 'allow_once' }] });
  many[299] = ev(300, A, 'answered', { request: 'old', answer: { outcome: { outcome: 'selected', optionId: 'y' } } });
  let release = () => {}; let slow = null;
  const b = bridge({ history: many, slowHistory: { then: (r, j) => (slow ?? Promise.resolve()).then(r, j) } }), store = createLiveStore(createSeededFakeStore(), b.bridge).start();
  t.after(() => { store.stop(); b.push(); release(); });
  const a = () => store.getState().chats.find(c => c.id === A);
  const shown = () => [a().messages.length, a().messages[0]?.text, a().messages.at(-1)?.text, a().more];
  await until(store, () => a()?.messages.length);
  assert.deepEqual(shown(), [200, 'm251', 'm450', true]);
  // A message keeps its id when a page goes in front (a quote chip finds its reply by it).
  const idOf = text => a().messages.find(m => m.text === text)?.id, ids = [idOf('m251'), idOf('m450')];
  slow = new Promise(r => { release = r; });
  store.showEarlier(A);
  await waitFor(() => b.calls.some(([act, body]) => act === 'events' && body.until === 250), 'the older page');
  assert.deepEqual(b.calls.at(-1)[1], { after: 0, only: [A], until: 250, tail: TAIL_MAX }, 'one page of TAIL_MAX before the oldest drawn');
  assert.deepEqual([...shown(), a().loading], [200, 'm251', 'm450', true, false], 'the drawn messages stay while it reads');
  release(); slow = null;
  await until(store, () => a().messages.length === 399);
  assert.deepEqual(shown(), [399, 'm51', 'm450', true], 'the page goes in front, nothing twice, without its answered approval');
  assert.ok(!a().messages.some(m => m.ask) && a().state !== 'needs-review', 'an approval answered below the page does not come back');
  assert.deepEqual([idOf('m251'), idOf('m450')], ids, 'ids stay through Show earlier');
  assert.equal(new Set(a().messages.map(m => m.id)).size, a().messages.length, 'every id is its own');
  b.fail.add('history');
  store.showEarlier(A);
  await until(store, () => a().earlierError);
  assert.equal(a().earlierError, 'Cannot load chats (daemon-unavailable). Press Show earlier to try again.');
  assert.deepEqual(shown(), [399, 'm51', 'm450', true], 'a failed read keeps the transcript and the button');
  // Review #707 (split) r1 #4: a send is what the line under the box is about now; the old failure goes.
  const back = [], keep = { what: 'the screen\'s own' };
  store.onPutBack((...x) => back.push(x));
  const refusal = await store.sendMessage(A, 'now this', 'user', { keep });
  assert.deepEqual([a().earlierError, a().sendError], [null, refusal]);
  assert.ok(back.some(x => x[1] === 'now this' && x[3] === keep), 'a refused send hands back the keep given with it');
  b.fail.delete('history');
  store.showEarlier(A);
  await until(store, () => a().messages.length === 449);
  assert.deepEqual([...shown(), a().earlierError], [449, 'm1', 'm450', false, null], 'the last page ends Show earlier');
  assert.ok(!b.calls.some(([act, body]) => act === 'events' && body.tail > TAIL_MAX), 'no read over the cap');
});

// MIGRATION-PLAN Part 2 PR 3: send, Stop and approve through liveCall, each under its own operation ID.
// The open chat's own agent's models (an empty chat also lists every other agent's, to change agent).
const mine = s => s.models.filter(m => m.agentId === s.modelConfig.agentId);
const sends = b => b.calls.filter(([a]) => a === 'prompt').map(([, body]) => body);
const opened = async (b, id = A) => { const store = createLiveStore(createSeededFakeStore(), b.bridge, 5000).start(); await until(store, s => s.chats.find(c => c.id === id)?.messages.length); return store; };

test('live store: a send goes once under one operation ID, and the daemon\'s user event draws it once', async (t) => {
  let n = 0;
  const b = bridge({ act: a => a === 'prompt' && (++n === 1 ? { status: 503, body: { error: 'daemon-unavailable' } } : { status: 202, body: {} }) });
  const store = await opened(b);
  t.after(() => { store.stop(); b.push(); });
  const sent = store.sendMessage(A, 'Ship it', 'user');
  assert.equal(store.getState().chats.find(c => c.id === A).sending, true, 'Sending… while it waits');
  assert.equal(await sent, null, 'taken');
  const [first, again] = sends(b);
  assert.deepEqual([first.id, first.text, first.when, typeof first.op], [A, 'Ship it', undefined, 'string'], 'an idle chat sends it bare');
  assert.equal(again.op, first.op, 'the retry after no answer asks under the same operation ID');
  assert.equal(sends(b).length, 2);
  assert.equal(store.getState().chats.find(c => c.id === A).sending, false);
  assert.equal(store.sendMessage(A, 'x', 'assistant'), null, 'only the user sends');
  // Two quick sends on an idle chat: the second goes 'queue' behind the first's run, not bare into a busy refusal.
  await Promise.all([store.sendMessage(A, 'a'), store.sendMessage(A, 'b')]);
  assert.deepEqual(sends(b).slice(2).map(x => [x.text, x.when]), [['a', undefined], ['b', 'queue']]);
  assert.equal(store.sendMessage(B, 'x', 'user'), null, 'a chat not read yet takes no message');
  b.push(ev(9, A, 'user', { text: 'Ship it' }));
  const s = await until(store, s => s.chats.find(c => c.id === A).messages.some(m => m.text === 'Ship it'));
  assert.equal(s.chats.find(c => c.id === A).messages.filter(m => m.text === 'Ship it').length, 1, 'drawn once, from the event');
});

test('live store: during a run sends queue one at a time', async (t) => {
  let release; const first = new Promise(r => { release = r; });
  // A's run is still going: listed as a turn, its history before the turn ended.
  const b = bridge({ history: HISTORY.slice(0, -1), list: [{ ...LIST[0], state: 'turn' }, ...LIST.slice(1)], act: async (a, body) => a === 'prompt' ? (body.text === 'one' ? first : { status: 202, body: {} }) : null });
  const store = await opened(b);
  t.after(() => { store.stop(); b.push(); });
  assert.equal(store.getState().chats.find(c => c.id === A).state, 'running');
  const one = store.sendMessage(A, 'one'), two = store.sendMessage(A, 'two');
  await waitFor(() => sends(b).length === 1, 'the first send');
  await new Promise(r => setTimeout(r, 50));
  assert.deepEqual(sends(b).map(x => [x.text, x.when]), [['one', 'queue']], 'the second waits for the first one\'s answer');
  release({ status: 202, body: {} });
  assert.equal(await one, null);
  assert.equal(await two, null);
  assert.deepEqual(sends(b).map(x => [x.text, x.when]), [['one', 'queue'], ['two', 'queue']], 'in order, each queued');
});

// Stop (MIGRATION-PLAN Part 2 PR 3d): on the turn the daemon confirmed, even while a send of ours is on its way; a send made
// during the Stop waits for its turn-end, so none is refused for it.
test('live store: Stop cancels a running turn while a send is on its way; a send made during it waits for the turn-end', async (t) => {
  let release; const first = new Promise(r => { release = r; });
  const b = bridge({ history: HISTORY.slice(0, -1), list: [{ ...LIST[0], state: 'turn' }, ...LIST.slice(1)], act: async (a, body) => a === 'prompt' ? (body.text === 'one' ? first : { status: 202, body: {} }) : a === 'cancel' ? { status: 200, body: { ok: true } } : null });
  const store = await opened(b);
  t.after(() => { store.stop(); b.push(); });
  const chat = () => store.getState().chats.find(c => c.id === A);
  const one = store.sendMessage(A, 'one');
  await waitFor(() => sends(b).length === 1, 'the first send');
  assert.equal(chat().canStop, true, 'Stop stays on with a send of ours on its way');
  assert.equal(store.toggleThreadState(A), true);
  await waitFor(() => b.calls.some(([a]) => a === 'cancel'), 'the cancel');
  assert.equal(store.toggleThreadState(A), true, 'a second press while it goes');
  assert.equal(b.calls.filter(([a]) => a === 'cancel').length, 1, 'cancels once');
  assert.equal(chat().stopping, true);
  const two = store.sendMessage(A, 'two');
  release({ status: 202, body: {} });
  assert.equal(await one, null);
  await new Promise(r => setTimeout(r, 50));
  assert.deepEqual(sends(b).map(x => x.text), ['one'], 'the send made during the Stop waits');
  b.push(ev(30, A, 'turn-end', { stopReason: 'cancelled' }));
  assert.equal(await two, null);
  assert.deepEqual(sends(b).map(x => x.text), ['one', 'two'], 'it goes once the turn ended');
  assert.equal(chat().stopping, false);
});

// A send that left before the Stop and got there after it is refused turn-stopping; the messages of ours the daemon held
// before it come back at the turn's end. Its text goes in the box behind them, whichever answer comes first.
test('live store: a send refused by a Stop goes back after the held messages the Stop hands back', async (t) => {
  let release; const late = new Promise(r => { release = r; });
  const b = bridge({ history: HISTORY.slice(0, -1), list: [{ ...LIST[0], state: 'turn' }, ...LIST.slice(1)], act: async (a, body) => a === 'prompt' ? (body.text === 'late' ? late : { status: 202, body: { held: 'h1' } }) : a === 'cancel' ? { status: 200, body: { ok: true } } : null });
  const store = await opened(b), back = [];
  store.onPutBack((id, text) => back.push(text));
  t.after(() => { store.stop(); b.push(); });
  assert.equal(await store.sendMessage(A, 'held one'), null);
  const sent = store.sendMessage(A, 'late');
  await waitFor(() => sends(b).length === 2, 'the late send asked');
  store.toggleThreadState(A);
  release({ status: 409, body: { error: 'turn-stopping' } });
  assert.ok(await sent, 'refused');
  assert.deepEqual(back, [], 'not before the held one');
  b.push(ev(30, A, 'turn-end', { stopReason: 'cancelled' }), ev(31, A, 'unheld', { id: 'h1', text: 'held one', why: 'cancelled' }));
  await waitFor(() => back.length === 2, 'both back');
  assert.deepEqual(back, ['held one', 'late'], 'in send order');
});

test('live store: a send refused by a Stop waits behind a held text parked for a send with a file still out', async (t) => {
  let release, out; const late = new Promise(r => { release = r; }), third = new Promise(r => { out = r; });
  const b = bridge({ history: HISTORY.slice(0, -1), list: [{ ...LIST[0], state: 'turn' }, ...LIST.slice(1)], act: async (a, body) => a === 'prompt' ? (body.text === 'late' ? late : body.text === 'third' ? third : { status: 202, body: { held: 'h1' } }) : a === 'cancel' ? { status: 200, body: { ok: true } } : null });
  const store = await opened(b), back = [];
  store.onPutBack((id, text) => back.push(text));
  t.after(() => { store.stop(); b.push(); });
  assert.equal(await store.sendMessage(A, 'held one'), null);
  const sent = store.sendMessage(A, 'late');
  await waitFor(() => sends(b).length === 2, 'the late send asked');
  store.toggleThreadState(A);
  release({ status: 409, body: { error: 'turn-stopping' } });
  assert.ok(await sent, 'refused');
  const pic = { name: 'shot.png', mimeType: 'image/png', data: 'iVBO' };
  const done = store.sendMessage(A, 'third', 'user', { files: [pic] });
  b.push(ev(30, A, 'turn-end', { stopReason: 'cancelled' }));
  await waitFor(() => sends(b).length === 3, 'the file send goes after the turn-end');
  b.push(ev(31, A, 'unheld', { id: 'h1', text: 'held one', why: 'cancelled' }));
  await new Promise(r => setTimeout(r, 50));
  assert.deepEqual(back, [], 'the held text waits for the file send; the late one waits behind it');
  out({ status: 202, body: {} });
  await done;
  await waitFor(() => back.length === 2, 'both back');
  assert.deepEqual(back, ['held one', 'late'], 'in send order');
});

test('live store: a Stop with no answer says the turn may still be running; one that finds no turn ends it', async (t) => {
  let answer = { status: 503, body: { error: 'daemon-unavailable' } };
  const b = bridge({ history: HISTORY.slice(0, -1), list: [{ ...LIST[0], state: 'turn' }, ...LIST.slice(1)], act: async a => a === 'cancel' ? answer : null });
  const store = await opened(b);
  t.after(() => { store.stop(); b.push(); });
  const chat = () => store.getState().chats.find(c => c.id === A);
  store.toggleThreadState(A);
  await until(store, s => /may still be running/.test(s.chats.find(c => c.id === A).sendError ?? ''));
  assert.equal(chat().stopping, false, 'a failed Stop holds no send');
  assert.equal(chat().state, 'running');
  answer = { status: 409, body: { error: 'no-turn' } };
  store.toggleThreadState(A);
  await until(store, s => s.chats.find(c => c.id === A).state === 'idle');
  assert.equal(chat().sendError, null);
  assert.equal(store.toggleThreadState(A), false, 'no Stop on an idle chat');
  // Review #978 r1: the next run counts from its own start, not the turn Stop found gone.
  b.push(chunk(20, A, 'woke up'));
  await until(store, s => s.chats.find(c => c.id === A).state === 'running');
  assert.equal(chat().since, T0 + 20000, 'a run after a no-turn Stop counts from its own start');
});

test('live store: a send while the agent\'s question or approval is open goes bare, so the daemon steers it in and declines the ask', async (t) => {
  // Queued, it would wait behind an ask nobody answers. One sent behind a send still on its way queues, as the old screen's does.
  for (const ask of [ev(8, A, 'question', { request: 'q1', message: 'Deploy where?', form: null }), ev(8, A, 'approval', { request: 'r1', toolCall: { title: 'Run rm' }, options: [{ optionId: 'allow', name: 'Allow', kind: 'allow_once' }] })]) {
    let release; const first = new Promise(r => { release = r; });
    const b = bridge({ history: [...HISTORY.slice(0, -1), ask], list: [{ ...LIST[0], state: 'turn' }, ...LIST.slice(1)], act: async (a, body) => a === 'prompt' ? (body.text === 'one' ? first : { status: 202, body: {} }) : null });
    const store = await opened(b);
    t.after(() => { store.stop(); b.push(); });
    assert.ok(store.getState().chats.find(c => c.id === A).messages.some(m => m.ask), `the ${ask.type} is open`);
    const one = store.sendMessage(A, 'one'), two = store.sendMessage(A, 'two');
    await waitFor(() => sends(b).length === 1, 'the first send');
    release({ status: 200, body: {} });
    assert.equal(await one, null); assert.equal(await two, null);
    assert.deepEqual(sends(b).map(x => [x.text, x.when]), [['one', undefined], ['two', 'queue']], `${ask.type}: the first steers, the next waits behind it`);
  }
  // A message the daemon already holds stays ahead. With the ask open the next goes bare all the same: the daemon holds it
  // behind the held one and declines the ask (row: an earlier message already waiting). With no ask, it queues.
  for (const [ask, when] of [[true, undefined], [false, 'queue']]) {
    const b = bridge({ history: [...HISTORY.slice(0, -1), ...(ask ? [ev(8, A, 'question', { request: 'q1', message: 'Deploy where?', form: null })] : []), ev(9, A, 'held', { id: 'h1', text: 'earlier', when: 'queue' })], list: [{ ...LIST[0], state: 'turn' }, ...LIST.slice(1)], act: async a => a === 'prompt' ? { status: 202, body: {} } : null });
    const store = await opened(b);
    t.after(() => { store.stop(); b.push(); });
    assert.equal(await store.sendMessage(A, 'later'), null);
    assert.deepEqual(sends(b).map(x => [x.text, x.when]), [['later', when]], ask ? 'bare: the daemon keeps the order' : 'behind the held message');
  }
});

test('live store: a refused send comes back with the old screen\'s words', async (t) => {
  const b = bridge({ act: a => a === 'prompt' && { status: 409, body: { error: 'turn-running' } } });
  const store = await opened(b);
  t.after(() => { store.stop(); b.push(); });
  assert.equal(await store.sendMessage(A, 'busy?'), 'Not sent: the agent is busy; it is back in the box.');
  assert.equal(store.getState().chats.find(c => c.id === A).sendError, 'Not sent: the agent is busy; it is back in the box.');
  assert.equal(sends(b).length, 1);
});

// PR 3b: files go beside the text as the old screen sends them (attach.mjs attachBody); a refusal hands them back too.
test('live store: a send carries its pictures and files, files alone send, and a refused one hands its files back', async (t) => {
  let refuse = false;
  const b = bridge({ act: a => a === 'prompt' && (refuse ? { status: 409, body: { error: 'turn-running' } } : { status: 202, body: {} }) });
  const store = await opened(b), back = [];
  store.onPutBack((id, text, files) => back.push([id, text, files]));
  t.after(() => { store.stop(); b.push(); });
  const pic = { name: 'shot.png', mimeType: 'image/png', data: 'iVBO' }, doc = { file: true, name: 'notes.txt', mimeType: 'text/plain', data: 'aGk=' };
  await store.sendMessage(A, 'look', 'user', { files: [pic, doc] });
  assert.deepEqual(sends(b)[0].images, [{ mimeType: 'image/png', data: 'iVBO' }]);
  assert.deepEqual(sends(b)[0].files, [{ name: 'notes.txt', mimeType: 'text/plain', data: 'aGk=' }]);
  assert.equal(store.sendMessage(A, '   '), null, 'no text and no files sends nothing');
  await store.sendMessage(A, '', 'user', { files: [pic] });
  assert.equal(sends(b).length, 2, 'a picture alone sends');
  assert.equal(sends(b)[1].text, '');
  refuse = true;
  await store.sendMessage(A, 'again', 'user', { files: [doc] });
  assert.deepEqual(back, [[A, 'again', [doc]]], 'the refused text and its file come back once');
  assert.equal('images' in sends(b)[2], false, 'no empty images list');
});

// A file over 6 MiB goes to the chat's folder in pieces first; the message names the saved file, and a refused send keeps
// it uploaded, so sending again does not carry it twice.
test('live store: a big file goes up in pieces before its message, which names it; a refused send does not upload it twice', async (t) => {
  let refuse = false, size = 0;
  const shown = [], share = () => store.getState().chats.find(c => c.id === A).sendShare;
  const b = bridge({ act: (a, body) => a === 'upload' ? (shown.push(share()), body.data !== undefined ? { status: 200, body: { size: size = body.offset + Buffer.from(body.data, 'base64').length } } : { status: 200, body: { file: 'big-1.bin', size } })
    : a === 'prompt' && (refuse ? { status: 409, body: { error: 'turn-running' } } : { status: 202, body: {} }) });
  const store = await opened(b);
  t.after(() => { store.stop(); b.push(); });
  const MiB = 1024 * 1024, blob = new Blob([new Uint8Array(2 * MiB + 3).fill(9)]), doc = { file: true, name: 'big.bin', size: blob.size, big: blob, data: '' };
  refuse = true;
  await store.sendMessage(A, 'look', 'user', { files: [doc] });
  const ups = b.calls.filter(([a]) => a === 'upload').map(([, x]) => x);
  assert.deepEqual(ups.map(({ offset, name, bytes, data }) => [offset ?? name, data === undefined ? bytes : Buffer.from(data, 'base64').length]), [[0, MiB], [MiB, MiB], [2 * MiB, 3], ['big.bin', 2 * MiB + 3]]);
  assert.ok(ups.every(x => x.id === A && x.upload === ups[0].upload), 'one upload id, to its own chat');
  assert.deepEqual(sends(b)[0].images, [{ file: 'big-1.bin', size: 2 * MiB + 3 }]);
  assert.equal('files' in sends(b)[0], false, 'its bytes are not in the message');
  assert.deepEqual([...shown, share()], [null, 49, 99, 100, null], 'Sending… n% after each piece, gone when the send is answered');
  refuse = false;
  await store.sendMessage(A, 'again', 'user', { files: [doc] });
  assert.equal(b.calls.filter(([a]) => a === 'upload').length, 4, 'sent again, not uploaded again');
  assert.deepEqual(sends(b)[1].images, [{ file: 'big-1.bin', size: 2 * MiB + 3 }]);
});

test('live store: an approval is answered once, by the option clicked', async (t) => {
  const ask = ev(9, A, 'approval', { request: 'r7', toolCall: { title: 'Edit server.ts' }, options: [{ optionId: 'allow', name: 'Allow', kind: 'allow_once' }, { optionId: 'reject', name: 'Reject', kind: 'reject_once' }] });
  const b = bridge({ history: [...HISTORY, ask], act: a => a === 'answer' && { status: 200, body: {} } });
  const store = await opened(b);
  t.after(() => { store.stop(); b.push(); });
  const a = store.getState().chats.find(c => c.id === A), card = a.messages.find(m => m.ask);
  assert.equal(a.state, 'needs-review');
  assert.equal(store.answerApproval(A, card.id, 'Nope'), false, 'an option the card does not have');
  assert.equal(store.answerApproval(A, card.id, 'Reject'), true);
  assert.equal(store.answerApproval(A, card.id, 'Allow'), false, 'a second click sends nothing');
  await waitFor(() => b.calls.some(([act]) => act === 'answer'), 'the answer');
  const answers = b.calls.filter(([act]) => act === 'answer').map(([, body]) => body);
  assert.deepEqual(answers.map(({ op, ...x }) => [typeof op, x]), [['string', { id: A, request: 'r7', answer: { optionId: 'reject' } }]]);
  assert.equal(store.answerApproval(A, a.messages[0].id, 'Allow'), false, 'a message that is no approval');
});

test('live store: a question is drawn as its form and answered once, by its values or a decline; one P9 cannot show only declined', async (t) => {
  const form = { fields: [{ key: 'env', label: 'Where', kind: 'choice', required: true, options: [['prod', 'Production'], ['dev', 'Dev']] }, { key: 'note', label: 'Note', kind: 'text', required: false }] };
  const asks = [ev(9, A, 'question', { request: 'q1', message: 'Deploy where?', form }), ev(10, A, 'question', { request: 'q2', message: 'Odd form', form: null })];
  const b = bridge({ history: [...HISTORY, ...asks], act: a => a === 'answer' && { status: 200, body: {} } });
  const store = await opened(b);
  t.after(() => { store.stop(); b.push(); });
  const [one, odd] = store.getState().chats.find(c => c.id === A).messages.filter(m => m.ask);
  assert.deepEqual([one.ask.question, one.ask.fields.map(f => [f.key, f.kind]), one.ask.unsupported, 'options' in one.ask], ['Deploy where?', [['env', 'radio'], ['note', 'text']], false, false]);
  assert.equal(store.answerApproval(A, one.id, 'Production'), false, 'a question is no approval');
  assert.equal(store.answerQuestion(A, one.id, { f0: 'dev', f1: '' }, new Set(['f0'])), true);
  assert.equal(store.getState().chats.find(c => c.id === A).messages.find(m => m.id === one.id).ask.sending, true, 'its card shows the answer on its way');
  assert.equal(store.answerQuestion(A, one.id, null), false, 'a second answer sends nothing');
  assert.equal(odd.ask.unsupported, true);
  assert.equal(store.answerQuestion(A, odd.id, {}, new Set()), false, 'a form P9 cannot show is not answered with values');
  assert.equal(store.answerQuestion(A, odd.id, null), true, 'it can be declined');
  await waitFor(() => b.calls.filter(([act]) => act === 'answer').length === 2, 'both answers');
  const answers = b.calls.filter(([act]) => act === 'answer').map(([, { op, ...x }]) => x);
  assert.deepEqual(answers, [{ id: A, request: 'q1', answer: { action: 'accept', content: { env: 'dev' } } }, { id: A, request: 'q2', answer: { action: 'decline' } }]);
});

// Review #707 r1.
// Review #718 r1: a queued send's files wait with it by held ID, and come back with its text when the daemon hands it back
// (a declined plan cancels the turn), whether the hand-back comes after the 202 or before it.
test('live store: a held send\'s files come back with its text in one piece, after its 202 or before it', async (t) => {
  let gate = null;
  const b = bridge({ history: HISTORY.slice(0, -1), list: [{ ...LIST[0], state: 'turn' }, ...LIST.slice(1)], act: async (a, body) => {
    if (a !== 'prompt') return null;
    if (body.text === 'late' || body.text === 'quoted') await new Promise(r => { gate = r; });
    return { status: 202, body: { held: { late: 'h2', quoted: 'h3' }[body.text] ?? 'h1' } };
  } });
  const store = await opened(b), back = [];
  const kept = [], k1 = { quotes: 1 };
  store.onPutBack((id, text, files, keep) => { back.push([id, text, files.map(f => f.name)]); kept.push(keep); });
  t.after(() => { store.stop(); b.push(); });
  const doc = { file: true, name: 'notes.txt', mimeType: 'text/plain', data: 'aGk=' }, pic = { name: 'shot.png', mimeType: 'image/png', data: 'iVBO' };
  await store.sendMessage(A, 'first', 'user', { files: [doc], keep: k1 });
  b.push(ev(30, A, 'held', { id: 'h1', text: 'first', when: 'queue' }), ev(31, A, 'unheld', { id: 'h1', text: 'first', why: 'cancelled' }));
  await b.polled(31);
  assert.deepEqual(back, [[A, 'first', ['notes.txt']]], 'text and file back once');
  assert.equal(kept[0], k1, 'with the keep its send gave');
  const late = store.sendMessage(A, 'late', 'user', { files: [pic] });
  await waitFor(() => gate, 'the second send asked');
  // Handed back before its 202: nothing comes back until the 202 names it, then text and file in one piece, so the text
  // is never in the box to be sent again without its file. Another message handed back meanwhile (h8, not this send's)
  // comes back once the send with files has its answer, and they come back in the order handed back (Review #718 r1b):
  // h8 was handed back first, so it goes first.
  b.push(ev(32, A, 'unheld', { id: 'h8', text: 'other', why: 'cancelled' }), ev(33, A, 'unheld', { id: 'h2', text: 'late', why: 'cancelled' }));
  await b.polled(33);
  assert.equal(back.length, 1, 'nothing back while its answer is on the way');
  gate();
  await late;
  assert.deepEqual(back.slice(1), [[A, 'other', []], [A, 'late', ['shot.png']]], 'in the order handed back, its text and file together once its 202 came');
  b.push(ev(34, A, 'user', { text: 'sent', held: ['h9'] }));
  await b.polled(34);
  assert.equal(back.length, 3, 'nothing more');
  // A keep with no files waits for its 202 the same way, so a message handed back early still brings what the screen gave.
  gate = null;
  const k3 = { quotes: 3 }, quoted = store.sendMessage(A, 'quoted', 'user', { keep: k3 });
  await waitFor(() => gate, 'the keep send asked');
  b.push(ev(35, A, 'unheld', { id: 'h3', text: 'quoted', why: 'cancelled' }));
  await b.polled(35);
  assert.equal(back.length, 3, 'nothing back before its 202');
  gate();
  await quoted;
  assert.deepEqual(back.slice(3), [[A, 'quoted', []]]);
  assert.equal(kept[3], k3, 'with its keep');
});

// Review #718 r1c: a held send whose files are known waits behind one handed back before it while a send with files is
// still on its way, so the two go back in the order handed back.
test('live store: held sends handed back while a send with files waits go back in the order handed back', async (t) => {
  let gate = null;
  const b = bridge({ history: HISTORY.slice(0, -1), list: [{ ...LIST[0], state: 'turn' }, ...LIST.slice(1)], act: async (a, body) => {
    if (a !== 'prompt') return null;
    if (body.text === 'third') await new Promise(r => { gate = r; });
    return { status: 202, body: { held: body.text === 'third' ? 'h4' : 'h3' } };
  } });
  const store = await opened(b), back = [];
  store.onPutBack((id, text, files) => back.push([text, files.map(f => f.name)]));
  t.after(() => { store.stop(); b.push(); });
  const pic = { name: 'shot.png', mimeType: 'image/png', data: 'iVBO' }, doc = { file: true, name: 'notes.txt', mimeType: 'text/plain', data: 'aGk=' };
  await store.sendMessage(A, 'shot', 'user', { files: [pic] });
  const third = store.sendMessage(A, 'third', 'user', { files: [doc] });
  await waitFor(() => gate, 'the third send asked');
  b.push(ev(30, A, 'unheld', { id: 'h7', text: 'words', why: 'cancelled' }), ev(31, A, 'unheld', { id: 'h3', text: 'shot', why: 'cancelled' }));
  await b.polled(31);
  assert.deepEqual(back, [], 'both wait while the third send is on its way');
  gate();
  await third;
  assert.deepEqual(back, [['words', []], ['shot', ['shot.png']]], 'in the order handed back');
});

test('live store: a held send is drawn as waiting, and what the daemon hands back (a Stop on the old screen) goes back in the box once', async (t) => {
  const b = bridge({ history: HISTORY.slice(0, -1), list: [{ ...LIST[0], state: 'turn' }, ...LIST.slice(1)] });
  const store = await opened(b), back = [];
  store.onPutBack((id, text) => back.push([id, text]));
  t.after(() => { store.stop(); b.push(); });
  b.push(ev(20, A, 'held', { id: 'h1', text: 'after this', when: 'queue' }), ev(21, A, 'held', { id: 'h2', text: 'from a worker', when: 'queue', from: B }));
  const held = (await until(store, s => s.chats.find(c => c.id === A).messages.some(m => m.text === 'after this'))).chats.find(c => c.id === A).messages.filter(m => m.id.includes(':held:'));
  assert.deepEqual(held.map(m => [m.text, m.author]), [['after this', 'Waiting for this turn to end'], ['from a worker', 'Waiting for this turn to end']]);
  b.push(ev(22, A, 'unheld', { id: 'h1', text: 'after this', why: 'cancelled' }), ev(23, A, 'unheld', { id: 'h2', text: 'from a worker', why: 'cancelled', from: B }));
  await b.polled(23);
  assert.deepEqual(back, [[A, 'after this']], 'only the user\'s own goes back, once');
  assert.equal(store.getState().chats.find(c => c.id === A).messages.filter(m => m.id.includes(':held:')).length, 0, 'no longer waiting');
});

// A waiting message's Take back and Drop (the old screen's x, chat-view.mjs takenBack): both send the daemon's unhold; taken
// back, its words and files go in the box once; dropped, nothing comes back, not even files whose 202 comes after it.
test('live store: a waiting message taken back goes in the box with its files, and one dropped puts nothing back', async (t) => {
  let gate = null;
  const calls = [], b = bridge({ history: HISTORY.slice(0, -1), list: [{ ...LIST[0], state: 'turn' }, ...LIST.slice(1)], act: async (a, body) => {
    if (a === 'unhold') { calls.push({ id: body.id, held: body.held, ...(body.drop && { drop: body.drop }) }); return { status: 200, body: { ok: true } }; }
    if (a !== 'prompt') return null;
    if (body.text === 'late') await new Promise(r => { gate = r; });
    return { status: 202, body: { held: { 'keep me': 'h1', 'drop me': 'h2', late: 'h3' }[body.text] } };
  } });
  const store = await opened(b), back = [];
  store.onPutBack((id, text, files) => back.push([id, text, files.map(f => f.name)]));
  t.after(() => { store.stop(); b.push(); });
  const pic = { name: 'shot.png', mimeType: 'image/png', data: 'iVBO' }, doc = { file: true, name: 'notes.txt', mimeType: 'text/plain', data: 'aGk=' };
  await store.sendMessage(A, 'keep me', 'user', { files: [pic] });
  await store.sendMessage(A, 'drop me', 'user', { files: [doc] });
  b.push(ev(20, A, 'held', { id: 'h1', text: 'keep me', when: 'queue' }), ev(21, A, 'held', { id: 'h2', text: 'drop me', when: 'queue' }), ev(22, A, 'held', { id: 'h9', text: 'from a worker', when: 'queue', from: B }));
  const held = (await until(store, s => s.chats.find(c => c.id === A).messages.some(m => m.text === 'from a worker'))).chats.find(c => c.id === A).messages.filter(m => m.held);
  assert.deepEqual(held.map(m => [m.text, m.held]), [['keep me', { id: 'h1', back: true }], ['drop me', { id: 'h2', back: true }], ['from a worker', { id: 'h9', back: false }]], 'only the user\'s own can be taken back');
  await store.unhold(A, 'h1');
  await store.unhold(A, 'h2', true);
  assert.deepEqual(calls, [{ id: A, held: 'h1' }, { id: A, held: 'h2', drop: true }], 'the same daemon call, Drop marked');
  b.push(ev(23, A, 'unheld', { id: 'h1', text: 'keep me', why: 'removed' }), ev(24, A, 'unheld', { id: 'h2', text: 'drop me', why: 'dropped' }));
  await b.polled(24);
  assert.deepEqual(back, [[A, 'keep me', ['shot.png']]], 'taken back with its file; the dropped one stays gone');
  // Dropped before its send's 202 came: the files that 202 brings do not come back either.
  const late = store.sendMessage(A, 'late', 'user', { files: [doc] });
  await waitFor(() => gate, 'the late send asked');
  b.push(ev(25, A, 'held', { id: 'h3', text: 'late', when: 'queue' }));
  await until(store, s => s.chats.find(c => c.id === A).messages.some(m => m.held?.id === 'h3'));
  await store.unhold(A, 'h3', true);
  b.push(ev(26, A, 'unheld', { id: 'h3', text: 'late', why: 'dropped' }));
  await b.polled(26);
  gate();
  await late;
  assert.deepEqual(back.length, 1, 'nothing more comes back');
});

// Review #981 r1: Drop is the daemon's (unheld why 'dropped'), so no other window on the chat puts the text in its box,
// and a quick Take back then Drop still hands the taken-back one back once.
test('live store: a message dropped in one window comes back in no other window', async (t) => {
  let late = null;
  const both = [], act = async (a, body) => {
    if (a !== 'unhold') return null;
    if (body.held === 'h1' && body.drop) { await new Promise(r => { late = r; }); return { status: 409, body: { error: 'not-held' } }; }
    const e = ev({ h1: 32, h2: 31 }[body.held], A, 'unheld', { id: body.held, text: body.held, why: body.drop ? 'dropped' : 'removed' });
    for (const x of both) x.push(e);
    return { status: 200, body: { ok: true } };
  };
  const b1 = bridge({ history: HISTORY.slice(0, -1), list: [{ ...LIST[0], state: 'turn' }, ...LIST.slice(1)], act }), b2 = bridge({ history: HISTORY.slice(0, -1), list: [{ ...LIST[0], state: 'turn' }, ...LIST.slice(1)], act });
  both.push(b1, b2);
  const one = await opened(b1), two = await opened(b2), back1 = [], back2 = [];
  one.onPutBack((id, text) => back1.push(text)); two.onPutBack((id, text) => back2.push(text));
  t.after(() => { one.stop(); two.stop(); b1.push(); b2.push(); });
  for (const x of both) x.push(ev(20, A, 'held', { id: 'h1', text: 'h1', when: 'queue' }), ev(21, A, 'held', { id: 'h2', text: 'h2', when: 'queue' }));
  await b1.polled(21); await b2.polled(21);
  await one.unhold(A, 'h2', true);
  await b1.polled(31); await b2.polled(31);
  assert.deepEqual([back1, back2], [[], []], 'dropped: no window puts it back');
  await one.unhold(A, 'h1');
  const drop = one.unhold(A, 'h1', true); // pressed before the take-back's event came
  await b1.polled(32); await b2.polled(32);
  late(); await drop;
  assert.deepEqual([back1, back2], [['h1'], ['h1']], 'taken back: in the box once, the late Drop swallows nothing');
});

// Review #707 (cut) r1: a retried answer that goes through clears the failed one's words; a sprint pause says so.
test('live store: an answer retried after a failure clears the failure', async (t) => {
  const ask = ev(9, A, 'approval', { request: 'r8', toolCall: { title: 'Run it' }, options: [{ optionId: 'y', name: 'Allow', kind: 'allow_once' }] });
  let n = 0;
  const b = bridge({ history: [...HISTORY, ask], act: a => a === 'answer' && (n++ ? { status: 200, body: {} } : { status: 409, body: { error: 'not-waiting' } }) });
  const store = await opened(b);
  t.after(() => { store.stop(); b.push(); });
  const card = () => store.getState().chats.find(c => c.id === A).messages.find(m => m.ask);
  assert.equal(store.answerApproval(A, card().id, 'Allow'), true);
  await until(store, s => s.chats.find(c => c.id === A).sendError);
  assert.equal(store.answerApproval(A, card().id, 'Allow'), true, 'a failed answer can be clicked again');
  await until(store, s => !s.chats.find(c => c.id === A).sendError);
  assert.equal(n, 2);
});

// A retried answer that goes through clears its own failure's words only while they are still shown: a macro refused since keeps its own.
test('live store: a retried answer going through leaves a macro refusal made since', async (t) => {
  const ask = ev(9, A, 'approval', { request: 'r8', toolCall: { title: 'Run it' }, options: [{ optionId: 'y', name: 'Allow', kind: 'allow_once' }] });
  let n = 0;
  const b = bridge({ history: [...HISTORY, ask], act: (a, body) => a === 'answer' ? (n++ ? { status: 200, body: {} } : { status: 409, body: { error: 'not-waiting' } })
    : a === 'macros' ? body.id === 'p1' && { status: 200, body: { macros: [{ id: 'm1', rev: 1, name: 'Run tests', kind: 'command', command: 'pnpm t' }] } }
    : a === 'runMacro' ? { status: 409, body: { error: 'odd-refusal' } } : null });
  const store = await opened(b);
  t.after(() => { store.stop(); b.push(); });
  const err = () => store.getState().chats.find(c => c.id === A).sendError;
  const card = () => store.getState().chats.find(c => c.id === A).messages.find(m => m.ask);
  assert.equal(store.answerApproval(A, card().id, 'Allow'), true);
  await until(store, () => err() === 'Could not send your answer (not-waiting).');
  await until(store, s => s.macros.length === 1);
  assert.ok(store.toggleMacro('m1'));
  await until(store, () => err() && err() !== 'Could not send your answer (not-waiting).');
  const macro = err();
  assert.equal(store.answerApproval(A, card().id, 'Allow'), true);
  await waitFor(() => n === 2, 'the retried answer');
  await new Promise(r => setTimeout(r, 50));
  assert.equal(err(), macro, 'the macro\'s refusal stays');
});

// Review #707 (cut) r2: a success clears only its own request's failure, never another card's.
test('live store: one card\'s answer going through leaves another card\'s failure shown', async (t) => {
  const opt = [{ optionId: 'y', name: 'Allow', kind: 'allow_once' }];
  const asks = [ev(9, A, 'approval', { request: 'r8', toolCall: { title: 'One' }, options: opt }), ev(10, A, 'approval', { request: 'r9', toolCall: { title: 'Two' }, options: opt })];
  let ok;
  const b = bridge({ history: [...HISTORY, ...asks], act: (a, body) => a === 'answer' && (body.request === 'r9' ? { status: 409, body: { error: 'not-waiting' } } : new Promise(r => { ok = r; })) });
  const store = await opened(b);
  t.after(() => { store.stop(); b.push(); });
  const [one, two] = store.getState().chats.find(c => c.id === A).messages.filter(m => m.ask);
  assert.equal(store.answerApproval(A, one.id, 'Allow'), true);
  assert.equal(store.answerApproval(A, two.id, 'Allow'), true);
  await until(store, s => s.chats.find(c => c.id === A).sendError);
  ok({ status: 200, body: {} });
  await waitFor(() => b.calls.filter(([a]) => a === 'answer').length === 2, 'both answers');
  await new Promise(r => setTimeout(r, 50));
  assert.equal(store.getState().chats.find(c => c.id === A).sendError, 'Could not send your answer (not-waiting).', 'card two\'s failure stays');
});

// Review #707 (split) r1 #1, #3: an approval shows what it asks to approve; its card answers its own request, even
// after the transcript before it changed.
test('toMessages: an approval shows its plan or its diff, under an ID naming its request', () => {
  const m = toMessages({ id: 'x', agent: 'claude', events: [
    { t: 'approval', request: 'r1', title: 'Approve Plan', options: [['ok', 'Yes', 'allow_once']], diff: [], plan: '# Plan\n1. Do it' },
    { t: 'approval', request: 'r2', title: 'Edit a.ts', options: [['ok', 'Yes', 'allow_once']], diff: [['hunk', '@@ -1 +1 @@'], ['del', 'old'], ['add', 'new'], ['ctx', 'same']] },
  ] });
  assert.deepEqual(m.map(x => [x.id, x.text]), [['x:ask:r1', '# Plan\n1. Do it'], ['x:ask:r2', '@@ -1 +1 @@\n− old\n+ new\n  same']]);
});

test('live store: a card answers its own request after the one before it went', async (t) => {
  const opt = [{ optionId: 'y', name: 'Allow', kind: 'allow_once' }];
  const asks = [ev(9, A, 'approval', { request: 'r8', toolCall: { title: 'One' }, options: opt }), ev(10, A, 'approval', { request: 'r9', toolCall: { title: 'Two' }, options: opt })];
  const b = bridge({ history: [...HISTORY, ...asks], act: a => a === 'answer' && { status: 200, body: {} } });
  const store = await opened(b);
  t.after(() => { store.stop(); b.push(); });
  const two = store.getState().chats.find(c => c.id === A).messages.filter(m => m.ask)[1];
  b.push(ev(11, A, 'answered', { request: 'r8', answer: { outcome: { outcome: 'selected', optionId: 'y' } } }));
  await until(store, s => s.chats.find(c => c.id === A).messages.filter(m => m.ask).length === 1);
  assert.equal(store.answerApproval(A, two.id, 'Allow'), true);
  await waitFor(() => b.calls.some(([act]) => act === 'answer'), 'the answer');
  assert.deepEqual(b.calls.filter(([act]) => act === 'answer').map(([, body]) => body.request), ['r9']);
  assert.equal(store.answerApproval(A, `${A}:ask:r8`, 'Allow'), false, 'a request already answered sends nothing');
});

test('toMessages: a message held by a paused sprint waits for the sprint', () => {
  const m = toMessages({ id: 'x', agent: 'codex', events: [], held: [{ id: 'h', text: 'later', when: 'pause' }, { id: 'q', text: 'next', when: 'queue' }] });
  assert.deepEqual(m.map(x => x.author), ['Waiting for the sprint to resume', 'Waiting for this turn to end']);
});

test('live store: an edit\'s diff, the agent\'s thinking and its plan are drawn: a diff step, a closed Thinking row on its own, the plan on the goal bar', async (t) => {
  const up = (cursor, d) => ev(cursor, A, 'update', d);
  const history = [
    ev(1, A, 'user', { text: 'Fix the typo' }),
    up(2, { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'The typo is ' } }),
    up(3, { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'in a.ts.' } }),
    up(4, { sessionUpdate: 'plan', entries: [{ status: 'completed', content: 'Find it' }, { status: 'pending', content: 'Fix it' }] }),
    up(5, { sessionUpdate: 'tool_call', toolCallId: 'e1', title: 'Edit a.ts', kind: 'edit', status: 'completed', content: [{ type: 'diff', path: '/w/a.ts', oldText: 'keep\nteh', newText: 'keep\nthe' }] }),
    up(6, { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: '  ' } }),
    up(7, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Fixed.' }, messageId: 'm9' }),
    ev(8, A, 'turn-end', { stopReason: 'end_turn' }),
  ];
  const b = bridge({ history }), store = await opened(b);
  t.after(() => { store.stop(); b.push(); });
  const a = store.getState().chats.find(c => c.id === A), groups = a.messages.filter(m => m.role === 'steps'), steps = groups.flatMap(m => m.steps);
  // A thought is a row on its own: a tool call after it starts its own group, so it never folds an opened thought away.
  assert.deepEqual(groups.map(m => m.steps.map(x => [x.label, x.status])), [[['Thinking', 'done']], [['Edit a.ts', 'done']]], 'the thought on its own row; a blank one is left out');
  assert.equal(steps[0].detail, 'The typo is in a.ts.', 'the whole thought, inside the closed row');
  assert.ok(steps[1].patch.startsWith('@@'), 'the edit is a patch');
  assert.deepEqual(steps[1].patch.split('\n').filter(l => /^[+-]/.test(l)), ['-teh', '+the'], 'its removed and added lines');
  assert.deepEqual(a.goal, { title: 'Plan', steps: [{ id: `${A}:plan:0`, label: 'Find it', done: true }, { id: `${A}:plan:1`, label: 'Fix it', done: false }] }, 'with no goal the plan is the bar');
  b.push(up(9, { sessionUpdate: 'plan', entries: [{ status: 'completed', content: 'Find it' }, { status: 'completed', content: 'Fix it' }] }));
  const g = (await until(store, s => s.chats.find(c => c.id === A).goal?.steps.every(x => x.done))).chats.find(c => c.id === A).goal;
  assert.equal(g.steps.length, 2, 'a plan update replaces the steps');
  b.push(up(10, { sessionUpdate: 'session_info_update', _meta: { jetbrains: { air: { goal: { objective: 'Ship the fix', status: 'active' } } } } }));
  const both = (await until(store, s => s.chats.find(c => c.id === A).goal?.title === 'Ship the fix')).chats.find(c => c.id === A).goal;
  assert.deepEqual(both.steps.map(x => x.label), ['Find it', 'Fix it'], 'with a goal the plan is its steps');
});

test('toMessages: a diff names its file and marks as hunk lines, and rows with no hunk start one', () => {
  const step = rows => toMessages({ id: 'x', agent: 'claude', events: [{ t: 'tool', id: 't', title: 'Edit', status: 'completed', diff: rows }] })[0].steps[0].patch;
  assert.equal(step([['file', 'a.ts'], ['hunk', 'Deleted'], ['hunk', '@@ -1 +1 @@'], ['del', 'x'], ['add', 'y'], ['ctx', 'z']]), '@@ a.ts\n@@ Deleted\n@@ -1,2 +1,2 @@\n-x\n+y\n z');
  // A hunk says how many lines it has, so a removed line that starts "-- " is not read as a file header after it.
  assert.equal(step([['hunk', '@@ -3 +3 @@'], ['ctx', 'a'], ['del', '-- old'], ['add', '-- new']]), '@@ -3,2 +3,2 @@\n a\n--- old\n+-- new');
  assert.match(step(Array.from({ length: 200 }, (_, i) => ['add', `l${i}`])).split('\n').at(-1), /^@@ .*200/, 'a diff cut at the cap says only part is shown');
  assert.equal(step([['del', 'x'], ['add', 'y']]), '@@\n-x\n+y');
  assert.equal(toMessages({ id: 'x', agent: 'claude', events: [{ t: 'tool', id: 't', title: 'Read', status: 'completed', diff: null }] })[0].steps[0].patch, undefined, 'no diff, no patch');
});

test('/next opens an edit to its diff and its output, a removed "-- " line kept, a cut diff counted as partial, and a long plan step reads whole', { timeout: 60000 }, async (t) => {
  const server = http.createServer(async (req, res) => {
    let f = path.join(distDir, new URL(req.url, 'http://x').pathname);
    try { if ((await stat(f)).isDirectory()) f = path.join(f, 'index.html'); res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); res.end(await readFile(f)); } catch { res.writeHead(404); res.end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  const long = 'Run the migration check against every table in the reporting schema and write down each column that changed type '.repeat(3).trim();
  const HISTORY = [ev(1, A, 'user', { text: 'Fix the comment' }),
    ev(2, A, 'update', { sessionUpdate: 'plan', entries: [{ status: 'pending', content: long }] }),
    ev(3, A, 'update', { sessionUpdate: 'tool_call', toolCallId: 'e1', title: 'Edit q.sql', kind: 'edit', status: 'completed', content: [
      { type: 'diff', path: '/w/q.sql', newText: '', _meta: { hunks: [{ old: 3, new: 3, rows: [['ctx', 'select 1;'], ['del', '-- old explanation'], ['add', '-- new explanation']] }] } },
      { type: 'content', content: { type: 'text', text: 'first run output' } }] }),
    ev(4, A, 'update', { sessionUpdate: 'tool_call', toolCallId: 'e2', title: 'Write big.txt', kind: 'edit', status: 'completed', content: [
      { type: 'diff', path: '/w/big.txt', newText: '', _meta: { hunks: [{ old: 0, new: 1, rows: Array.from({ length: 250 }, (_, i) => ['add', `line ${i}`]) }] } }] }),
    ev(5, A, 'update', { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Done.' }, messageId: 'm9' }),
    ev(6, A, 'turn-end', { stopReason: 'end_turn' })];
  await page.addInitScript(({ LIST, HISTORY }) => {
    window.p9 = { chat: async (action, body) => {
      if (action === 'list') return { status: 200, body: { conversations: LIST, lists: {} } };
      if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: 'P9 · Event Horizon', folder: '/w' }] } };
      if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: 8 } };
      if (action === 'events' && body.only) return { status: 200, body: { events: HISTORY.filter(e => body.only.includes(e.conversation)), cursor: 8 } };
      return new Promise(() => {});
    } };
  }, { LIST, HISTORY });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  await page.getByText('Done.', { exact: true }).waitFor({ timeout: 15000 });
  // The folded group holding the cut diff says its count is partial; opened, the cut step does too, the whole edit does not.
  const partial = page.getByTitle('Counted up to a limit; more may have changed');
  assert.equal(await partial.count(), 1, 'the closed group marks its count partial');
  await page.getByText('Ran 2 steps', { exact: true }).click();
  await page.getByText('Write big.txt', { exact: true }).waitFor();
  assert.equal(await partial.count(), 2, 'the cut step marks its count partial');
  await page.getByText('Edit q.sql', { exact: true }).first().click();
  await page.getByText('first run output').waitFor({ timeout: 5000 });
  assert.equal(await page.getByText('-- old explanation').count(), 1, 'the removed "-- " line is drawn');
  assert.equal(await page.getByText('-- new explanation').count(), 1);
  await page.getByText(/^Plan/).first().click();
  const label = page.getByText(long, { exact: true });
  await label.waitFor();
  assert.ok(await label.evaluate(e => e.scrollWidth <= e.clientWidth + 1), 'the whole step is readable');
  assert.deepEqual(errors, []);
});

// A long call opens to its whole command and its output's first and last lines, the cut said, as on the old screen.
test('/next opens a long call to its whole command and its output\'s first and last lines, the cut said', { timeout: 60000 }, async (t) => {
  const server = http.createServer(async (req, res) => {
    let f = path.join(distDir, new URL(req.url, 'http://x').pathname);
    try { if ((await stat(f)).isDirectory()) f = path.join(f, 'index.html'); res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); res.end(await readFile(f)); } catch { res.writeHead(404); res.end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  const command = ('grep -rn "needle" ' + 'src/'.repeat(80)).slice(0, 300) + ' # end';
  const output = Array.from({ length: 400 }, (_, i) => `line ${String(i).padStart(3, '0')} ` + 'x'.repeat(40)).join('\n');
  const HISTORY = [ev(1, A, 'user', { text: 'Find the needle' }),
    ev(2, A, 'update', { sessionUpdate: 'tool_call', toolCallId: 'L1', title: 'Terminal', kind: 'execute', status: 'pending', rawInput: {} }),
    ev(3, A, 'update', { sessionUpdate: 'tool_call_update', toolCallId: 'L1', status: 'in_progress', rawInput: { command, description: 'Find the needle' } }),
    ev(4, A, 'update', { sessionUpdate: 'tool_call_update', toolCallId: 'L1', status: 'completed', content: [{ type: 'content', content: { type: 'text', text: output } }] }),
    ev(5, A, 'update', { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Found it.' }, messageId: 'm9' }),
    ev(6, A, 'turn-end', { stopReason: 'end_turn' })];
  await page.addInitScript(({ LIST, HISTORY }) => {
    window.p9 = { chat: async (action, body) => {
      if (action === 'list') return { status: 200, body: { conversations: LIST, lists: {} } };
      if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: 'P9 · Event Horizon', folder: '/w' }] } };
      if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: 8 } };
      if (action === 'events' && body.only) return { status: 200, body: { events: HISTORY.filter(e => body.only.includes(e.conversation)), cursor: 8 } };
      return new Promise(() => {});
    } };
  }, { LIST, HISTORY });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  await page.getByText('Found it.', { exact: true }).waitFor({ timeout: 15000 });
  await page.getByText('Terminal', { exact: true }).click();
  const blocks = page.locator('[data-slot="output-block"]');
  await blocks.first().waitFor({ timeout: 5000 });
  assert.equal(await blocks.count(), 2, 'the input and the output');
  assert.equal(await blocks.nth(0).locator('pre').textContent(), command, 'the whole command');
  assert.ok(await blocks.nth(0).locator('pre').evaluate((el) => el.scrollWidth <= el.clientWidth), 'a long word wraps, no sideways scroll');
  const shown = await blocks.nth(1).locator('pre').textContent();
  assert.ok(shown.startsWith('line 000 '), 'the first line');
  assert.ok(shown.endsWith('line 399 ' + 'x'.repeat(40)), 'the last line');
  assert.match(shown, /\n… 13,999 characters cut …\n/, 'the cut, said');
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT o336-next ' + (await page.screenshot({ type: 'png' })).toString('base64'));
  assert.deepEqual(errors, []);
});

test('/next: the top bar leaves the window buttons their room and drags the window, its buttons still pressable', { timeout: 60000 }, async (t) => {
  const server = http.createServer(async (req, res) => {
    let f = path.join(distDir, new URL(req.url, 'http://x').pathname);
    try { if ((await stat(f)).isDirectory()) f = path.join(f, 'index.html'); res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); res.end(await readFile(f)); } catch { res.writeHead(404); res.end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  const bar = page.locator('header.next-topbar');
  await bar.waitFor({ timeout: 15000 });
  // The room is the window's titlebar-area (env(), unset in a browser, so only the bar's own 12px here). The rule must win
  // over the bar's px-3: given a 99px room, the bar's right padding follows it.
  const pad = await page.evaluate(() => {
    const rule = [...document.styleSheets].flatMap(s => { try { return [...s.cssRules] } catch { return [] } }).find(r => r.selectorText === '.next-topbar');
    const before = getComputedStyle(document.querySelector('header')).paddingRight;
    const text = rule.style.paddingRight; rule.style.paddingRight = '99px';
    const after = getComputedStyle(document.querySelector('header')).paddingRight;
    return { text, before, after };
  });
  assert.match(pad.text, /env\(titlebar-area-x, ?0px\).*env\(titlebar-area-width, ?100vw\)/);
  assert.equal(pad.before, '12px');
  assert.equal(pad.after, '99px', 'the window-buttons room wins over px-3');
  // The bar drags the window; what is pressed in it does not.
  assert.equal(await bar.evaluate(e => getComputedStyle(e).webkitAppRegion), 'drag');
  for (const el of await bar.locator('button, input').all()) assert.equal(await el.evaluate(e => getComputedStyle(e).webkitAppRegion), 'no-drag');
  assert.deepEqual(errors, []);
});

test('/next: opening and closing a dialog keeps the open chat where it was read', { timeout: 60000 }, async (t) => {
  const server = http.createServer(async (req, res) => {
    let f = path.join(distDir, new URL(req.url, 'http://x').pathname);
    try { if ((await stat(f)).isDirectory()) f = path.join(f, 'index.html'); res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); res.end(await readFile(f)); } catch { res.writeHead(404); res.end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  const HISTORY = [];
  // A Claude chat (A) and a Codex chat (B), each long enough to read from the middle.
  for (const [id, who] of [[A, 'Question'], [B, 'Codex question']]) for (let i = 0; i < 40; i++) HISTORY.push(ev(HISTORY.length + 1, id, 'user', { text: `${who} ${i}` }),
    ev(HISTORY.length + 2, id, 'update', { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: `Answer ${i}. `.repeat(30) }, messageId: id + 'm' + i }),
    ev(HISTORY.length + 3, id, 'turn-end', { stopReason: 'end_turn' }));
  await page.addInitScript(({ LIST, HISTORY }) => {
    window.p9 = { version: '0.1.9', nextChat: async () => new Promise(() => {}), setSettings: async s => s, mission: async () => new Promise(() => {}),
      getSettings: async () => ({ zoom: 1, closeOnSend: false, focus: { chat: true, dev: true, mission: true }, pet: {}, name: '', xfer: { fileMiB: 512, files: 20000, sendGiB: 4 }, nextChat: true }),
      chat: async (action, body) => {
      if (action === 'list') return { status: 200, body: { conversations: LIST, lists: {} } };
      if (action === 'projects') return { status: 200, body: { projects: [] } };
      if (action === 'agents') return { status: 200, body: { agents: [] } };
      if (action === 'profiles') return { status: 200, body: { profiles: [] } };
      if (action === 'delegation') return { status: 200, body: { start: 'ask', perChat: 2, workers: [] } };
      if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: 999 } };
      if (action === 'events' && body.only) return { status: 200, body: { events: HISTORY.filter(e => body.only.includes(e.conversation)), cursor: 999 } };
      return new Promise(() => {});
    } };
  }, { LIST, HISTORY });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  await page.getByText('Question 39', { exact: true }).waitFor({ timeout: 15000 });
  const scroller = page.locator('[data-slot="thread-scroll"]');
  const top = () => scroller.evaluate(e => Math.round(e.scrollTop));
  const bottomGap = () => scroller.evaluate(e => Math.round(e.scrollHeight - e.scrollTop - e.clientHeight));
  await scroller.hover();
  await page.mouse.wheel(0, -1500);
  await page.waitForTimeout(500);
  const before = await top();
  assert.ok(before > 1000 && await bottomGap() > 1000, 'read from the middle');
  // The Settings window is a dialog over the chat.
  await page.getByRole('button', { name: 'Settings', exact: true }).first().click();
  await page.locator('[data-slot="settings-window"]').waitFor();
  await page.keyboard.press('Escape');
  await page.locator('[data-slot="settings-window"]').waitFor({ state: 'detached' });
  await page.waitForTimeout(300);
  assert.equal(await top(), before, 'Settings opened and closed keeps the place');
  // Every footer page (Usage, Terminal, Split view) draws in the chat's own scroller, and its short body scrolls it to the
  // top; Done puts the reader back.
  const footerPage = async (name) => {
    await page.locator('[data-slot="sidebar-footer"]').getByRole('button', { name, exact: true }).click();
    await page.locator('[data-slot="footer-page"]').waitFor();
    await page.locator('[data-slot="footer-page"]').getByRole('button', { name: 'Done', exact: true }).click();
    await page.locator('[data-slot="footer-page"]').waitFor({ state: 'detached' });
    await page.waitForTimeout(300);
  };
  for (const name of ['Usage', 'Terminal', 'Split view']) {
    await footerPage(name);
    assert.equal(await top(), before, `${name} opened and closed keeps the place`);
  }
  // A round trip to Dev (the chat hidden beside the editor) or Mission (its page in the chat's scroller) and back to Chat
  // is the same chat still open: the reader is put back where they were.
  const focusTrip = async (name, last = 'Question 39') => {
    const modes = page.getByRole('group', { name: 'Focus mode' });
    await modes.getByRole('button', { name, exact: true }).click();
    await page.waitForTimeout(300);
    await modes.getByRole('button', { name: 'Chat', exact: true }).click();
    await page.getByText(last, { exact: true }).waitFor();
    await page.waitForTimeout(300);
  };
  for (const name of ['Dev', 'Mission']) {
    await focusTrip(name);
    assert.equal(await top(), before, `${name} and back keeps the place`);
  }
  // Following the bottom, it comes back to the bottom.
  await scroller.evaluate(e => { e.scrollTop = e.scrollHeight; });
  await page.waitForTimeout(300);
  for (const name of ['Usage', 'Terminal', 'Split view']) {
    await footerPage(name);
    assert.ok(await bottomGap() < 48, `following the bottom, ${name} comes back to the bottom`);
  }
  for (const name of ['Dev', 'Mission']) {
    await focusTrip(name);
    assert.ok(await bottomGap() < 48, `following the bottom, ${name} and back comes back to the bottom`);
  }
  // Another chat (a Codex one) opens at its newest line, wherever this one was read; its own place is kept the same way.
  await scroller.hover();
  await page.mouse.wheel(0, -1500);
  await page.waitForTimeout(300);
  await page.locator('[data-slot="sidebar-thread"]', { hasText: 'Old chat' }).click();
  await page.getByText('Codex question 39', { exact: true }).waitFor();
  await page.waitForTimeout(500);
  assert.ok(await bottomGap() < 48, 'another chat opens at its newest line');
  await scroller.hover();
  await page.mouse.wheel(0, -1500);
  await page.waitForTimeout(500);
  const codexAt = await top();
  assert.ok(await bottomGap() > 1000, 'the Codex chat read from the middle');
  for (const name of ['Dev', 'Mission']) {
    await focusTrip(name, 'Codex question 39');
    assert.equal(await top(), codexAt, `the Codex chat: ${name} and back keeps the place`);
  }
  // Back to the first chat: a fresh open, at its newest line.
  await page.locator('[data-slot="sidebar-thread"]', { hasText: 'Deploy check' }).click();
  await page.getByText('Question 39', { exact: true }).waitFor();
  await page.waitForTimeout(500);
  assert.ok(await bottomGap() < 48, 'the first chat opened again is at its newest line');
  assert.deepEqual(errors, []);
});

// A phone reading the newest line of a running answer: the reader's scroll up wins over the follow, even a small one
// inside the band where the view still counts as at the bottom; back at the bottom, it follows again.
test('/next: on a phone, a scroll up during a running answer stays where the reader put it, and the bottom follows again', { timeout: 60000 }, async (t) => {
  const server = http.createServer(async (req, res) => {
    let f = path.join(distDir, new URL(req.url, 'http://x').pathname);
    try { if ((await stat(f)).isDirectory()) f = path.join(f, 'index.html'); res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); res.end(await readFile(f)); } catch { res.writeHead(404); res.end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  const HISTORY = [];
  for (let i = 0; i < 20; i++) HISTORY.push(ev(HISTORY.length + 1, A, 'user', { text: `Question ${i}` }),
    ev(HISTORY.length + 2, A, 'update', { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: `Answer ${i}. `.repeat(30) }, messageId: 'm' + i }),
    ...(i < 19 ? [ev(HISTORY.length + 3, A, 'turn-end', { stopReason: 'end_turn' })] : []));
  await page.addInitScript(({ LIST, HISTORY, A }) => {
    // The running answer grows by a line every 120 ms while window.streaming is on.
    let next = 1000; window.streaming = true;
    window.p9 = { chat: async (action, body) => {
      if (action === 'list') return { status: 200, body: { conversations: LIST, lists: {} } };
      if (action === 'projects') return { status: 200, body: { projects: [] } };
      if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: 999 } };
      if (action === 'events' && body.only) return { status: 200, body: { events: HISTORY.filter(e => body.only.includes(e.conversation)), cursor: 999 } };
      if (action === 'events') {
        await new Promise(r => setTimeout(r, 120));
        if (!window.streaming) return { status: 200, body: { events: [], cursor: body.after } };
        next++;
        return { status: 200, body: { events: [{ cursor: next, conversation: A, type: 'update', at: Date.now(), data: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: ` Line ${next}.` }, messageId: 'm19' } }], cursor: next } };
      }
      return new Promise(() => {});
    } };
  }, { LIST, HISTORY, A });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  await page.getByText('Question 19', { exact: true }).waitFor({ timeout: 15000 });
  const scroller = page.locator('[data-slot="thread-scroll"]');
  const top = () => scroller.evaluate(e => e.scrollTop);
  const bottomGap = () => scroller.evaluate(e => e.scrollHeight - e.scrollTop - e.clientHeight);
  await page.getByText('Line 1003.').waitFor();
  assert.ok(await bottomGap() < 2, 'the running answer is followed at the bottom');
  // A small scroll up, inside the 48 px band: the next lines leave the view where the reader put it.
  await scroller.hover();
  await page.mouse.wheel(0, -20);
  await page.waitForTimeout(200);
  const held = await top();
  assert.ok(await bottomGap() >= 10, 'the wheel moved the view up');
  const seen = await page.evaluate(() => document.body.innerText.match(/Line (\d+)\./g)?.length ?? 0);
  await page.waitForFunction(n => (document.body.innerText.match(/Line (\d+)\./g)?.length ?? 0) >= n + 4, seen);
  assert.ok(Math.abs(await top() - held) < 1, 'four more lines did not pull the view back down');
  // A big scroll up stays too.
  await page.mouse.wheel(0, -600);
  await page.waitForTimeout(200);
  const far = await top();
  await page.waitForFunction(n => (document.body.innerText.match(/Line (\d+)\./g)?.length ?? 0) >= n + 7, seen);
  assert.ok(Math.abs(await top() - far) < 1, 'reading higher up stays put');
  // Back at the bottom, the answer is followed again.
  await page.mouse.wheel(0, 5000);
  await page.waitForTimeout(200);
  const now = await page.evaluate(() => document.body.innerText.match(/Line (\d+)\./g)?.length ?? 0);
  await page.waitForFunction(n => (document.body.innerText.match(/Line (\d+)\./g)?.length ?? 0) >= n + 3, now);
  assert.ok(await bottomGap() < 2, 'back at the bottom, it follows again');
  await page.evaluate(() => { window.streaming = false; });
  assert.deepEqual(errors, []);
});

// Stop during needs-review, by a click on the page: the composer's Stop shows for an open approval, and its click cancels.
test('/next: Stop with an approval open is a click on the page, and it cancels the turn', { timeout: 60000 }, async (t) => {
  const server = http.createServer(async (req, res) => {
    let f = path.join(distDir, new URL(req.url, 'http://x').pathname);
    try { if ((await stat(f)).isDirectory()) f = path.join(f, 'index.html'); res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); res.end(await readFile(f)); } catch { res.writeHead(404); res.end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  const HISTORY = [ev(1, A, 'user', { text: 'Clean up' }), ev(2, A, 'approval', { request: 'r1', toolCall: { title: 'Run rm -rf build' }, options: [{ optionId: 'allow', name: 'Allow', kind: 'allow_once' }] })];
  await page.addInitScript(({ LIST, HISTORY }) => {
    window.cancels = [];
    window.p9 = { chat: async (action, body) => {
      if (action === 'list') return { status: 200, body: { conversations: LIST, lists: {} } };
      if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: 'P9 · Event Horizon', folder: '/w' }] } };
      if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: 8 } };
      if (action === 'events' && body.only) return { status: 200, body: { events: HISTORY.filter(e => body.only.includes(e.conversation)), cursor: 8 } };
      if (action === 'cancel') { window.cancels.push(body.id); return { status: 200, body: { ok: true } }; }
      return new Promise(() => {});
    } };
  }, { LIST: [{ ...LIST[0], state: 'turn' }, ...LIST.slice(1)], HISTORY });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  await page.getByText('Run rm -rf build').first().waitFor({ timeout: 15000 });
  await page.getByRole('button', { name: 'Stop', exact: true }).click();
  await page.waitForFunction(() => window.cancels.length === 1);
  assert.deepEqual(await page.evaluate(() => window.cancels), [A]);
  assert.equal(await page.getByRole('button', { name: 'Stop', exact: true }).count(), 0, 'no second Stop while it goes');
  await page.getByText('Stopping…').waitFor();
  assert.deepEqual(errors, []);
});

// A chat waiting on your answer says so: its row reads Needs you, and the step the ask holds reads waiting, not running.
test('/next: a chat with a question open reads Needs you on its row, and its held step waits for your answer', { timeout: 60000 }, async (t) => {
  const server = http.createServer(async (req, res) => {
    let f = path.join(distDir, new URL(req.url, 'http://x').pathname);
    try { if ((await stat(f)).isDirectory()) f = path.join(f, 'index.html'); res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); res.end(await readFile(f)); } catch { res.writeHead(404); res.end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  const HISTORY = [ev(1, A, 'user', { text: 'Ship it' }), ev(2, A, 'update', { sessionUpdate: 'tool_call', toolCallId: 'q', title: 'Ask a question', kind: 'other', status: 'in_progress' }),
    ev(3, A, 'question', { request: 'q1', message: 'Deploy where?', form: null })];
  await page.addInitScript(({ LIST, HISTORY }) => {
    window.p9 = { chat: async (action, body) => {
      if (action === 'list') return { status: 200, body: { conversations: LIST, lists: {} } };
      if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: 'P9 · Event Horizon', folder: '/w' }] } };
      if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: 8 } };
      if (action === 'events' && body.only) return { status: 200, body: { events: HISTORY.filter(e => body.only.includes(e.conversation)), cursor: 8 } };
      return new Promise(() => {});
    } };
  }, { LIST: [{ ...LIST[0], state: 'turn' }, ...LIST.slice(1)], HISTORY });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  await page.getByText('Deploy where?').first().waitFor({ timeout: 15000 });
  const row = page.locator('[data-slot="sidebar-thread-card"][data-active="true"]');
  await row.getByText('Needs you', { exact: true }).waitFor();
  assert.equal(await row.getByText(/^Working/).count(), 0, 'the row does not say it is working');
  await page.getByRole('button', { name: 'Waiting for your answer' }).waitFor();
  assert.equal(await page.getByText(/^Running \d+ steps?$/).count(), 0, 'no step says it is running');
  const png = await page.screenshot();
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT needs-you ' + png.toString('base64'));
  assert.deepEqual(errors, []);
});

// A waiting message's Take back and Drop on the page: each sends unhold; taken back, its words land in the box.
test('/next: a waiting message can be taken back into the box or dropped', { timeout: 60000 }, async (t) => {
  const server = http.createServer(async (req, res) => {
    let f = path.join(distDir, new URL(req.url, 'http://x').pathname);
    try { if ((await stat(f)).isDirectory()) f = path.join(f, 'index.html'); res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); res.end(await readFile(f)); } catch { res.writeHead(404); res.end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  const HISTORY = [ev(1, A, 'user', { text: 'Ship it' }), ev(2, A, 'update', { sessionUpdate: 'tool_call', toolCallId: 't', title: 'Run the build', kind: 'execute', status: 'in_progress' }),
    ev(3, A, 'held', { id: 'h1', text: 'then fix the docs', when: 'queue' }), ev(4, A, 'held', { id: 'h2', text: 'and the tests', when: 'queue' }), ev(5, A, 'held', { id: 'h9', text: 'from a worker', when: 'queue', from: B })];
  await page.addInitScript(({ LIST, HISTORY, A, T0 }) => {
    window.unholds = []; const later = []; let cur = 8;
    window.p9 = { chat: async (action, body) => {
      if (action === 'list') return { status: 200, body: { conversations: LIST, lists: {} } };
      if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: 'P9 · Event Horizon', folder: '/w' }] } };
      if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: 8 } };
      if (action === 'events' && body.only) return { status: 200, body: { events: HISTORY.filter(e => body.only.includes(e.conversation)), cursor: 8 } };
      if (action === 'events') { await new Promise(r => setTimeout(r, 100)); return { status: 200, body: { events: later.splice(0), cursor: cur } }; }
      if (action === 'unhold') { window.unholds.push(body.held + (body.drop ? ':drop' : '')); const h = HISTORY.find(e => e.data.id === body.held); cur++; later.push({ cursor: cur, conversation: A, type: 'unheld', at: T0 + cur * 1000, data: { id: body.held, text: h.data.text, why: body.drop ? 'dropped' : 'removed', ...(h.data.from && { from: h.data.from }) } }); return { status: 200, body: { ok: true } }; }
      return new Promise(() => {});
    } };
  }, { LIST: [{ ...LIST[0], state: 'turn' }, ...LIST.slice(1)], HISTORY, A, T0 });
  const shot = async name => { const png = await page.screenshot(); if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT ' + name + ' ' + png.toString('base64')); };
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  await page.getByText('then fix the docs', { exact: true }).first().waitFor({ timeout: 15000 });
  const box = page.getByRole('textbox', { name: 'Message composer' });
  assert.equal(await page.getByRole('button', { name: 'Take it back into the box' }).count(), 2, 'Take back on the user\'s own two, not the worker\'s');
  assert.equal(await page.getByRole('button', { name: 'Drop it' }).count(), 3, 'Drop on every waiting one');
  await shot('queue-takeback-1440');
  await page.setViewportSize({ width: 390, height: 844 });
  await shot('queue-takeback-390');
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.getByRole('button', { name: 'Take it back into the box' }).first().click();
  await page.waitForFunction(() => window.unholds.length === 1);
  await page.waitForFunction(() => document.querySelector('[aria-label="Message composer"]')?.value === 'then fix the docs');
  await page.getByRole('button', { name: 'Drop it' }).first().click();
  await page.waitForFunction(() => window.unholds.length === 2);
  await page.getByText('and the tests', { exact: true }).waitFor({ state: 'detached' });
  assert.deepEqual(await page.evaluate(() => window.unholds), ['h1', 'h2:drop']);
  assert.equal(await box.inputValue(), 'then fix the docs', 'the dropped one did not go in the box');
  assert.deepEqual(errors, []);
});

test('/next: a running chat\'s row counts its turn up from the prompt, and a Claude chat shows the old cache clock beside Context, a Codex chat none', { timeout: 60000 }, async (t) => {
  const server = http.createServer(async (req, res) => {
    let f = path.join(distDir, new URL(req.url, 'http://x').pathname);
    try { if ((await stat(f)).isDirectory()) f = path.join(f, 'index.html'); res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); res.end(await readFile(f)); } catch { res.writeHead(404); res.end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const errors = [];
  for (const [width, height] of [[1440, 900], [390, 844]]) {
    const page = await browser.newPage({ viewport: { width, height } });
    page.on('pageerror', e => errors.push(e.message));
    await page.addInitScript(({ LIST, A }) => {
      // Times from the page's own clock: the prompt 21 min ago, the agent's last output 20.5 min ago.
      const now = Date.now(), HISTORY = [{ cursor: 1, conversation: A, type: 'user', at: now - 21 * 60000, data: { text: 'Long job' } },
        { cursor: 2, conversation: A, type: 'update', at: now - 20.5 * 60000, data: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Working on it.' }, messageId: 'm1' } }];
      window.p9 = { chat: async (action, body) => {
        if (action === 'list') return { status: 200, body: { conversations: LIST, lists: {} } };
        if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: 'P9 · Event Horizon', folder: '/w' }] } };
        if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: 8 } };
        if (action === 'events' && body.only) return { status: 200, body: { events: HISTORY.filter(e => body.only.includes(e.conversation)), cursor: 8 } };
        return new Promise(() => {});
      } };
    }, { LIST: [{ ...LIST[0], state: 'turn' }, LIST[1]], A });
    await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
    await page.getByText('Working on it.').first().waitFor({ timeout: 15000 });
    const phone = width < 800;
    if (phone) await page.getByRole('button', { name: 'Open threads sidebar', exact: true }).click();
    const row = page.locator('[data-slot="sidebar-thread-card"]').filter({ hasText: 'Deploy check' }).first();
    const first = (await row.getByText(/^Working/).textContent()).trim();
    // Whole minutes past the first one: a short time whose width changes once a minute, so the title keeps its room.
    assert.match(first, /^Working 2[12]m$/, 'the row counts from the prompt in whole minutes, not a fixed 12s: ' + first);
    const title = row.locator('[data-slot="thread-title"]');
    assert.equal((await title.textContent()).trim(), 'Deploy check');
    assert.ok(await title.evaluate(el => el.scrollWidth <= el.clientWidth), 'the title beside the time is drawn whole, not cut');
    if (phone) {
      if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT chat-clocks-phone-rows ' + (await page.screenshot()).toString('base64'));
      await page.keyboard.press('Escape');
      await page.getByRole('button', { name: 'Open workspace panels', exact: true }).click();
    }
    const clock = page.locator('[data-slot="cache-clock"]');
    await clock.waitFor();
    assert.equal(await clock.getAttribute('aria-label'), 'Prompt cache: 40 min left', 'minutes left of the hour since the last output');
    assert.equal((await clock.textContent()).trim(), '', 'the clock icon only; the time is in its label and on hover');
    assert.equal(await clock.getAttribute('data-s'), 'warm');
    assert.match(await clock.getAttribute('title'), /1-hour prompt cache/);
    if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT chat-clocks-' + (phone ? 'phone-card' : 'desktop') + ' ' + (await page.screenshot()).toString('base64'));
    if (!phone) {
      await page.locator('[data-slot="sidebar-thread-card"]').filter({ hasText: 'Old chat' }).first().click();
      await page.locator('[data-slot="sidebar-thread-card"][data-active="true"]').filter({ hasText: 'Old chat' }).waitFor();
      await page.locator('[data-slot="usage-pace"]').waitFor();
      assert.equal(await clock.count(), 0, 'a Codex chat has no cache clock');
    }
    await page.close();
  }
  assert.deepEqual(errors, []);
});

// The cache light is the clock icon alone, coloured by what is left of the hour: green while warm, orange under 10
// minutes, red once it has gone; the time left is its hover text and its label.
test('/next: the cache light is a clock icon, green while warm, orange under 10 minutes left, red once expired, the time left on hover', { timeout: 60000 }, async (t) => {
  const server = http.createServer(async (req, res) => {
    let f = path.join(distDir, new URL(req.url, 'http://x').pathname);
    try { if ((await stat(f)).isDirectory()) f = path.join(f, 'index.html'); res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); res.end(await readFile(f)); } catch { res.writeHead(404); res.end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const errors = [], colours = [];
  for (const [ago, state, label] of [[20.5, 'warm', 'Prompt cache: 40 min left'], [54.5, 'cooling', 'Prompt cache: 6 min left'], [75, 'cold', 'Prompt cache expired']]) {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    page.on('pageerror', e => errors.push(e.message));
    await page.addInitScript(({ LIST, A, ago }) => {
      const now = Date.now(), HISTORY = [{ cursor: 1, conversation: A, type: 'user', at: now - (ago + 1) * 60000, data: { text: 'Long job' } },
        { cursor: 2, conversation: A, type: 'update', at: now - ago * 60000, data: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Done with it.' }, messageId: 'm1' } }];
      window.p9 = { chat: async (action, body) => {
        if (action === 'list') return { status: 200, body: { conversations: LIST, lists: {} } };
        if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: 'P9 · Event Horizon', folder: '/w' }] } };
        if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: 8 } };
        if (action === 'events' && body.only) return { status: 200, body: { events: HISTORY.filter(e => body.only.includes(e.conversation)), cursor: 8 } };
        return new Promise(() => {});
      } };
    }, { LIST, A, ago });
    await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
    await page.getByText('Done with it.').first().waitFor({ timeout: 15000 });
    const clock = page.locator('[data-slot="cache-clock"]');
    await clock.waitFor();
    assert.equal(await clock.getAttribute('data-s'), state, label);
    assert.equal(await clock.getAttribute('aria-label'), label);
    assert.ok((await clock.getAttribute('title')).startsWith(label + '.'), 'the time left shows on hover');
    assert.equal((await clock.textContent()).trim(), '', 'no text beside the icon');
    assert.equal(await clock.locator('svg').count(), 1, 'the clock icon');
    colours.push(await clock.evaluate(el => getComputedStyle(el).color));
    await clock.hover();
    if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT cache-light-' + state + ' ' + (await clock.locator('xpath=..').screenshot()).toString('base64'));
    await page.close();
  }
  assert.equal(new Set(colours).size, 3, 'three colours: ' + colours.join(' / '));
  assert.deepEqual(errors, []);
});

// The list says a prompted turn is running ('turn') and its prompt is past the page read: the turn's later events (an error
// the turn goes on after, then more output, then a costed usage line) leave the row Working, counted from the list's start.
test('/next: a chat listed mid-turn, its prompt past the page, stays Working through an error the turn goes on after', { timeout: 60000 }, async (t) => {
  const server = http.createServer(async (req, res) => {
    let f = path.join(distDir, new URL(req.url, 'http://x').pathname);
    try { if ((await stat(f)).isDirectory()) f = path.join(f, 'index.html'); res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); res.end(await readFile(f)); } catch { res.writeHead(404); res.end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const errors = [];
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(({ LIST, A }) => {
    const now = Date.now(), up = (n, at, data) => ({ cursor: n, conversation: A, type: 'update', at: now - at * 60000, data });
    const HISTORY = [up(1, 4, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Reading the logs.' }, messageId: 'm1' }),
      { cursor: 2, conversation: A, type: 'error', at: now - 3 * 60000, data: { message: 'API Error: 529 Overloaded' } },
      up(3, 2, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Still on it.' }, messageId: 'm2' }),
      up(4, 1.5, { sessionUpdate: 'usage_update', used: 2, size: 200000, cost: { amount: 0.1, currency: 'USD' } })];
    window.p9 = { chat: async (action, body) => {
      if (action === 'list') return { status: 200, body: { conversations: LIST.map(c => c.id === A ? { ...c, state: 'turn', turnAt: now - 5 * 60000 } : c), lists: {} } };
      if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: 'P9 · Event Horizon', folder: '/w' }] } };
      if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: 8 } };
      if (action === 'events' && body.only) return { status: 200, body: { events: HISTORY.filter(e => body.only.includes(e.conversation)), cursor: 8 } };
      return new Promise(() => {});
    } };
  }, { LIST, A });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  await page.getByText('Still on it.').first().waitFor({ timeout: 15000 });
  const row = page.locator('[data-slot="sidebar-thread-card"]').filter({ hasText: 'Deploy check' }).first();
  await row.getByText(/^Working/).waitFor({ timeout: 5000 });
  assert.match((await row.getByText(/^Working/).textContent()).trim(), /^Working [56]m$/, 'counted from the list\'s turn start');
  assert.deepEqual(errors, []);
});

// Sending while the agent works: the old screen's Steer, Queue and Interrupt, each sent with its own when.
test('/next: a running chat offers Steer, Queue and Interrupt for what is typed, and each goes as its kind', { timeout: 60000 }, async (t) => {
  const server = http.createServer(async (req, res) => {
    let f = path.join(distDir, new URL(req.url, 'http://x').pathname);
    try { if ((await stat(f)).isDirectory()) f = path.join(f, 'index.html'); res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); res.end(await readFile(f)); } catch { res.writeHead(404); res.end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  const HISTORY = [ev(1, A, 'user', { text: 'Ship it' }), ev(2, A, 'update', { sessionUpdate: 'tool_call', toolCallId: 't', title: 'Run the build', kind: 'execute', status: 'in_progress' })];
  await page.addInitScript(({ LIST, HISTORY }) => {
    window.prompts = [];
    window.p9 = { chat: async (action, body) => {
      if (action === 'list') return { status: 200, body: { conversations: LIST, lists: {} } };
      if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: 'P9 · Event Horizon', folder: '/w' }] } };
      if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: 8 } };
      if (action === 'events' && body.only) return { status: 200, body: { events: HISTORY.filter(e => body.only.includes(e.conversation)), cursor: 8 } };
      if (action === 'prompt') { window.prompts.push([body.text, body.when ?? null]); return { status: 202, body: {} }; }
      return new Promise(() => {});
    } };
  }, { LIST: [{ ...LIST[0], state: 'turn' }, ...LIST.slice(1)], HISTORY });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  await page.getByText('Ship it', { exact: true }).first().waitFor({ timeout: 15000 });
  const group = page.getByRole('group', { name: 'Send while the agent works' }), box = page.getByRole('textbox', { name: 'Message composer' });
  assert.equal(await group.count(), 0, 'nothing typed: only Stop');
  for (const [i, [label, when]] of [['Steer', 'steer'], ['Queue', 'queue'], ['Interrupt', 'now']].entries()) {
    await box.fill('msg ' + label);
    if (i === 0) {
      const png = await page.screenshot();
      if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT mid-turn ' + png.toString('base64'));
    }
    await group.getByRole('button', { name: label, exact: true }).click();
    await page.waitForFunction(n => window.prompts.length === n, i + 1);
    assert.deepEqual((await page.evaluate(() => window.prompts))[i], ['msg ' + label, when]);
    assert.equal(await box.inputValue(), '', label + ' empties the box');
  }
  // Enter steers, as the old screen's send mark does; Tab queues.
  await box.fill('by enter');
  await box.press('Enter');
  await page.waitForFunction(() => window.prompts.length === 4);
  assert.deepEqual((await page.evaluate(() => window.prompts))[3], ['by enter', 'steer']);
  await box.fill('by tab');
  await box.press('Tab');
  await page.waitForFunction(() => window.prompts.length === 5);
  assert.deepEqual((await page.evaluate(() => window.prompts))[4], ['by tab', 'queue']);
  assert.equal(await box.evaluate(el => el === document.activeElement), true, 'Tab that queues keeps the cursor in the box');
  // With nothing to send, Tab moves the focus on as anywhere else, and sends nothing.
  await box.press('Tab');
  assert.equal(await box.evaluate(el => el === document.activeElement), false, 'an empty box lets Tab move the focus');
  assert.equal(await page.evaluate(() => window.prompts.length), 5);
  assert.deepEqual(errors, []);
});

// Steer, Queue and Interrupt live in the box's own row, so a turn starting moves nothing above the box (the goal bar,
// the pinned cards); each has a key: Enter steers, Tab queues, Ctrl Enter interrupts. The text has the box's
// whole width, and the paperclip sits by the send mark.
test('/next: a turn starting moves nothing above the composer; Steer, Queue and Interrupt sit inside it, each with its key', { timeout: 90000 }, async (t) => {
  const server = http.createServer(async (req, res) => {
    let f = path.join(distDir, new URL(req.url, 'http://x').pathname);
    try { if ((await stat(f)).isDirectory()) f = path.join(f, 'index.html'); res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); res.end(await readFile(f)); } catch { res.writeHead(404); res.end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const errors = [];
  const HISTORY = [ev(1, A, 'user', { text: 'Ship the release' }), chunk(2, A, 'Built and tested; the notes are next.'),
    ev(3, A, 'update', { sessionUpdate: 'plan', entries: [{ status: 'completed', content: 'Build it' }, { status: 'pending', content: 'Write the notes' }] }),
    ev(4, A, 'card', { id: 'status', kind: 'note', text: 'Build **green**, notes pending.' }), ev(5, A, 'turn-end', { stopReason: 'end_turn' }),
    // A long model name, which a phone's row cuts short rather than wrap.
    ev(6, A, 'config', { model: { current: 'long', options: [{ value: 'long', name: 'Long model name that runs past any phone width at all' }] } })];
  const shot = async (page, name) => { const png = await page.screenshot(); if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT ' + name + ' ' + png.toString('base64')); };
  const open = async (width, height) => {
    const page = await browser.newPage({ viewport: { width, height } });
    page.on('pageerror', e => errors.push(e.message));
    await page.addInitScript(({ LIST, HISTORY, A, T0 }) => {
      window.prompts = []; const later = [];
      // The turn starts when the test calls window.startTurn: the daemon's user event, as a prompt from elsewhere starts one.
      window.startTurn = () => later.push({ cursor: 20, conversation: A, type: 'user', at: T0 + 20000, data: { text: 'Keep going' } });
      window.p9 = { chat: async (action, body) => {
        if (action === 'list') return { status: 200, body: { conversations: LIST, lists: {} } };
        if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: 'P9 · Event Horizon', folder: '/w' }] } };
        if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: 5 } };
        if (action === 'events' && body.only) return { status: 200, body: { events: HISTORY.filter(e => body.only.includes(e.conversation)), cursor: 5 } };
        if (action === 'events') { await new Promise(r => setTimeout(r, 100)); const events = later.splice(0); return { status: 200, body: { events, cursor: Math.max(body.after, ...events.map(e => e.cursor)) } }; }
        if (action === 'prompt') { window.prompts.push([body.text, body.when ?? null]); return { status: 202, body: {} }; }
        return new Promise(() => {});
      } };
    }, { LIST: [{ ...LIST[0], goal: { objective: 'Ship the release' } }, ...LIST.slice(1)], HISTORY, A, T0 });
    await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
    await page.getByText('Built and tested; the notes are next.', { exact: true }).first().waitFor({ timeout: 15000 });
    await page.locator('[data-slot="goal-bar"]').waitFor();
    return page;
  };
  const tops = page => page.evaluate(() => ['goal-bar', 'pinned-cards', 'pinned-fold', 'composer'].map(s => document.querySelector(`[data-slot="chat-dock"] [data-slot="${s}"]`)?.getBoundingClientRect().top ?? null));

  // Desktop: something typed while idle, then a turn starts.
  const page = await open(1440, 900), box = page.getByRole('textbox', { name: 'Message composer' });
  const group = page.getByRole('group', { name: 'Send while the agent works' });
  // Idle: the hint names only what the box does (/ commands), the Schedule button has its own calendar icon, and the box is
  // at most 8 px taller than the one-row box it was (78 px: one line of text beside the controls).
  const hint = await box.getAttribute('placeholder');
  assert.match(hint, /\//, 'the hint names / commands: ' + hint);
  assert.doesNotMatch(hint, /[@#$]/, 'no hint for what the box does not do: ' + hint);
  const sched = page.locator('[data-slot="chat-dock"]').getByRole('button', { name: 'Schedule a prompt' });
  assert.match(await sched.locator('svg').getAttribute('class'), /lucide-calendar/, 'Schedule has a calendar icon, not the cache light\'s clock');
  const idleH = await page.locator('[data-slot="chat-dock"] [data-slot="composer"]').evaluate(el => el.getBoundingClientRect().height);
  assert.ok(idleH <= 86.5, 'the idle box is at most 8 px over its old 78: ' + idleH);
  await box.fill('Also update the changelog');
  const before = await tops(page);
  await shot(page, 'composer-idle');
  await sched.screenshot().then(png => { if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT schedule-icon ' + png.toString('base64')); });
  await page.evaluate(() => window.startTurn());
  await group.waitFor();
  const after = await tops(page);
  await shot(page, 'composer-running');
  assert.ok(before[0] != null && before[1] != null, 'the goal bar and the pinned cards show: ' + JSON.stringify(before));
  assert.deepEqual(after, before, 'nothing above the box moved when the turn started (goal bar, pinned cards, the box itself)');
  const inBox = await group.evaluate(el => !!el.closest('[data-slot="composer"]'));
  assert.ok(inBox, 'Steer, Queue and Interrupt are inside the composer');
  assert.deepEqual(await group.getByRole('button').evaluateAll(b => b.map(x => x.textContent)), ['SteerEnter', 'QueueTab', 'InterruptCtrl Enter'], 'each shows its key');
  // The text runs the box's width; the paperclip is the send mark's neighbour.
  const geo = await page.evaluate(() => {
    const c = document.querySelector('[data-slot="chat-dock"] [data-slot="composer"]'), ta = c.querySelector('textarea');
    const clip = c.querySelector('[aria-label="Attach file"]'), send = clip?.nextElementSibling;
    return { wide: ta.getBoundingClientRect().width / c.getBoundingClientRect().width, nextToSend: ['Send', 'Stop'].includes(send?.getAttribute('aria-label')) };
  });
  assert.ok(geo.wide > 0.9, 'the text has the box\'s width: ' + geo.wide);
  assert.ok(geo.nextToSend, 'the paperclip sits right before the send mark');
  // Each key sends as its button does, and leaves the box empty.
  for (const [i, [key, when]] of [['Enter', 'steer'], ['Tab', 'queue'], ['Control+Enter', 'now']].entries()) {
    await box.fill('by ' + key);
    await group.waitFor();
    await box.press(key);
    await page.waitForFunction(n => window.prompts.length === n, i + 1);
    assert.deepEqual((await page.evaluate(() => window.prompts))[i], ['by ' + key, when], key);
    assert.equal(await box.inputValue(), '', key + ' empties the box');
  }

  // A phone: the same chat while a turn runs; the row fits in the box, nothing past its edge.
  const phone = await open(390, 844), pbox = phone.getByRole('textbox', { name: 'Message composer' });
  // Idle, the long model name is cut short and the controls stay on one row.
  const row = async () => phone.evaluate(() => {
    const c = document.querySelector('[data-slot="chat-dock"] [data-slot="composer"]'), t = c.querySelector('[data-slot="model-menu-trigger"]'), name = t.querySelector('span');
    const mids = [...c.querySelectorAll('button')].map(b => b.getBoundingClientRect().top + b.getBoundingClientRect().height / 2);
    return { rows: Math.max(...mids) - Math.min(...mids) < 4 ? 1 : 2, cut: name.scrollWidth > name.clientWidth, h: c.getBoundingClientRect().height };
  });
  await phone.locator('[data-slot="model-menu-trigger"]').getByText(/^Long model name/).waitFor();
  const idle = await row();
  await shot(phone, 'composer-phone-idle');
  assert.equal(idle.rows, 1, 'one row of controls: ' + JSON.stringify(idle));
  assert.ok(idle.cut, 'the long model name is cut short: ' + JSON.stringify(idle));
  await phone.evaluate(() => window.startTurn());
  await pbox.fill('Also update the changelog');
  await phone.getByRole('group', { name: 'Send while the agent works' }).waitFor();
  await shot(phone, 'composer-phone-running');
  const fit = await phone.evaluate(() => {
    const c = document.querySelector('[data-slot="chat-dock"] [data-slot="composer"]').getBoundingClientRect();
    const out = [...document.querySelectorAll('[data-slot="chat-dock"] [data-slot="composer"] button')].map(b => [b.getAttribute('aria-label') || b.textContent, b.getBoundingClientRect()]).filter(([, r]) => r.left < c.left - 0.5 || r.right > c.right + 0.5).map(([n]) => n);
    return { out, right: c.right, inView: c.right <= innerWidth, h: c.height };
  });
  assert.deepEqual(fit.out, [], 'every control is inside the box: ' + JSON.stringify(fit));
  assert.ok(fit.inView, 'the box fits the screen: ' + JSON.stringify(fit));
  const running = await row();
  assert.equal(running.rows, 1, 'one row of controls while a turn runs too: ' + JSON.stringify(running));
  assert.deepEqual(await phone.locator('[data-slot="mid-turn"] [data-slot="kbd"]').evaluateAll(k => k.filter(x => x.offsetParent).length), 0, 'no key hints on a phone');
  assert.deepEqual(errors, []);
});

// A project's page: opened from the chat's breadcrumb, it reads the project and lists its chats.
test('/next: the breadcrumb opens the project page, with its folder, instructions and chats, and a chat row opens that chat', { timeout: 60000 }, async (t) => {
  const server = http.createServer(async (req, res) => {
    let f = path.join(distDir, new URL(req.url, 'http://x').pathname);
    try { if ((await stat(f)).isDirectory()) f = path.join(f, 'index.html'); res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); res.end(await readFile(f)); } catch { res.writeHead(404); res.end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  const D = '44444444-4444-4444-8444-444444444444';
  const list = [...LIST, { id: D, provider: 'codex', title: 'Second in project', folder: '/w', project: 'p1', created: T0, used: T0 + 4000, state: 'idle' }];
  const project = { id: 'p1', name: 'P9 · Event Horizon', about: 'The app itself', archived: false, work: { kind: 'folder', folder: '/work/app' }, found: true, agentFiles: [], instructions: 'one\ntwo\nthree\nfour\nfive', files: [], sprints: [] };
  await page.addInitScript(({ list, project, HISTORY }) => {
    window.calls = [];
    window.p9 = { chat: async (action, body) => {
      window.calls.push([action, body]);
      if (action === 'list') return { status: 200, body: { conversations: list, lists: {} } };
      if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: project.name, folder: '/w' }] } };
      if (action === 'project') return body.id === 'p1' ? { status: 200, body: { project } } : { status: 404, body: {} };
      if (action === 'agents') return { status: 200, body: { agents: [{ id: 'claude', name: 'Claude', modes: [] }] } };
      if (action === 'newChatDefaults') return { status: 200, body: {} };
      if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: 8 } };
      if (action === 'events' && body.only) return { status: 200, body: { events: HISTORY.filter(e => body.only.includes(e.conversation)), cursor: 8 } };
      return new Promise(() => {});
    } };
  }, { list, project, HISTORY });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  const box = page.getByRole('textbox', { name: 'Message composer' });
  await box.waitFor({ timeout: 15000 });
  // Where the thread's column and the composer's sit: the same before the page and after it.
  const cols = () => page.evaluate(() => ['thread-column', 'dock-column', 'composer'].map(s => {
    const r = document.querySelector(`[data-slot="${s}"]`)?.getBoundingClientRect();
    return r && [Math.round(r.left), Math.round(r.width)];
  }));
  const before = await cols();
  await page.getByTitle("Open this project's page").click();
  const pj = page.locator('[data-slot="project-page"]');
  await page.waitForFunction(() => document.querySelector('[data-slot="project-page"] [aria-label="Project name"]')?.value === 'P9 · Event Horizon');
  assert.equal(await pj.getByLabel('What it is about').inputValue(), 'The app itself', 'its line');
  assert.match(await pj.locator('[data-slot="project-folder"]').innerText(), /Work folder\s*\/work\/app/);
  assert.equal(await pj.getByText('one\ntwo\nthree', { exact: true }).count(), 1, 'the first 3 lines of its instructions');
  assert.equal(await box.count(), 0, 'no message box on the page');
  assert.deepEqual(await pj.locator('[data-slot="project-chat"]').allInnerTexts().then(r => r.map(x => x.split('\n')[0])).then(r => r.sort()), ['Deploy check', 'Second in project'], 'its chats, not the one outside it nor the archived one');
  const png = await page.screenshot();
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT project-page ' + png.toString('base64'));
  await pj.getByRole('button', { name: 'Show 2 more lines' }).click();
  assert.equal(await pj.getByText('one\ntwo\nthree\nfour\nfive', { exact: true }).count(), 1, 'every line once asked');
  // A chat row opens that chat, and the page gives way to it and its message box.
  await pj.locator('[data-slot="project-chat"]', { hasText: 'Second in project' }).click();
  await box.waitFor();
  assert.equal(await pj.count(), 0);
  await page.getByText('Second in project', { exact: true }).first().waitFor();
  assert.equal(await page.getByTitle("Open this project's page").innerText(), 'P9 · Event Horizon', 'the breadcrumb names the opened chat\'s project');
  await page.waitForTimeout(300); // let any late layout settle, so a column that never comes back is not caught mid-move
  const after = await cols();
  assert.ok(before[0] && before[1], 'both columns were measured: ' + JSON.stringify(before));
  assert.deepEqual(after, before, 'the composer and the thread sit in the same column after the project page: ' + JSON.stringify({ before, after }));  // New chat starts in the project.
  await page.getByTitle("Open this project's page").click();
  await pj.getByRole('button', { name: 'New chat' }).click();
  await page.waitForFunction(() => window.calls.some(([a, b]) => a === 'create' && b.project === 'p1'));
  assert.equal(await pj.count(), 0, 'New chat closes the page');
  assert.deepEqual(errors, []);
});

test('/next: the project page renames, edits its line and instructions (kept while refused), and deletes after asking', { timeout: 60000 }, async (t) => {
  const server = http.createServer(async (req, res) => {
    let f = path.join(distDir, new URL(req.url, 'http://x').pathname);
    try { if ((await stat(f)).isDirectory()) f = path.join(f, 'index.html'); res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); res.end(await readFile(f)); } catch { res.writeHead(404); res.end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  const D = '44444444-4444-4444-8444-444444444444';
  const list = [...LIST, { id: D, provider: 'codex', title: 'Second in project', folder: '/w', project: 'p1', created: T0, used: T0 + 4000, state: 'idle' }];
  const project = { id: 'p1', name: 'P9 · Event Horizon', about: 'The app itself', archived: false, work: { kind: 'folder', folder: '/work/app' }, found: true, agentFiles: [], instructions: 'one', files: [], sprints: [] };
  await page.addInitScript(({ list, project, HISTORY }) => {
    window.calls = []; let refuse = 1;
    window.p9 = { chat: async (action, body) => {
      window.calls.push([action, body]);
      if (action === 'list') return { status: 200, body: { conversations: list, lists: {} } };
      if (action === 'projects') return { status: 200, body: { projects: project.gone ? [] : [{ id: 'p1', name: project.name, folder: '/w' }] } };
      if (action === 'project') return { status: 200, body: { project } };
      // The first instructions save is refused, so the typed text must stay and go again.
      if (action === 'updateProject') { if ('instructions' in body && refuse-- > 0) return { status: 500, body: { error: 'busy' } }; const { id, ...rest } = body; Object.assign(project, rest); return { status: 200, body: { project: { ...project } } }; }
      if (action === 'deleteProject') { project.gone = true; return { status: 200, body: { moved: ['a', 'b'] } }; }
      if (action === 'agents') return { status: 200, body: { agents: [{ id: 'claude', name: 'Claude', modes: [] }] } };
      if (action === 'newChatDefaults') return { status: 200, body: {} };
      if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: 8 } };
      if (action === 'events' && body.only) return { status: 200, body: { events: HISTORY.filter(e => body.only.includes(e.conversation)), cursor: 8 } };
      return new Promise(() => {});
    } };
  }, { list, project, HISTORY });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  await page.getByRole('textbox', { name: 'Message composer' }).waitFor({ timeout: 15000 });
  await page.getByTitle("Open this project's page").click();
  const pj = page.locator('[data-slot="project-page"]');
  const name = pj.getByLabel('Project name'), about = pj.getByLabel('What it is about');
  await page.waitForFunction(() => document.querySelector('[data-slot="project-page"] [aria-label="Project name"]')?.value === 'P9 · Event Horizon');
  const updates = () => page.evaluate(() => window.calls.filter(([a]) => a === 'updateProject').map(([, { op, ...b }]) => b)); // op: the bridge's own call id
  // Rename: Enter saves, and the box keeps the new name.
  await name.fill('  Event   Horizon app ');
  await name.press('Enter');
  await page.waitForFunction(() => window.calls.some(([a, b]) => a === 'updateProject' && b.name));
  assert.deepEqual(await updates(), [{ id: 'p1', name: 'Event Horizon app' }], 'the name, spaces tidied');
  assert.equal(await name.inputValue(), 'Event Horizon app');
  // The rows and the breadcrumb read the new name too (the daemon sends no event for a rename).
  await page.waitForFunction(() => !document.body.innerText.includes('P9 · Event Horizon'));
  // Escape puts the line back and saves nothing; an emptied name goes back too.
  await about.fill('zzz');
  await about.press('Escape');
  assert.equal(await about.inputValue(), 'The app itself');
  await name.fill('');
  await name.press('Tab');
  assert.equal(await name.inputValue(), 'Event Horizon app', 'an empty name is not saved');
  await about.fill('The desktop app');
  await about.press('Enter');
  await page.waitForFunction(() => window.calls.some(([a, b]) => a === 'updateProject' && b.about));
  assert.deepEqual((await updates()).length, 2, 'Escape and the empty name sent nothing');
  // Instructions: saved as typed. The first save is refused: the text stays, says so, and goes again on the next key.
  await pj.getByRole('button', { name: 'Edit' }).click();
  const instr = pj.getByRole('textbox', { name: 'Instructions' });
  await instr.fill('Keep it short');
  await pj.getByText('Not saved: busy.').waitFor();
  assert.equal(await instr.inputValue(), 'Keep it short', 'the refused text is still in the box');
  await pj.getByText('Kept here, not saved yet.', { exact: false }).waitFor();
  await instr.press('End'); await instr.type('.');
  await pj.getByText('Saved', { exact: true }).waitFor();
  assert.deepEqual((await updates()).filter(b => 'instructions' in b).map(b => b.instructions), ['Keep it short', 'Keep it short.']);
  const png = await page.screenshot();
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT project-edit ' + png.toString('base64'));
  await pj.getByRole('button', { name: 'Save' }).click();
  await pj.getByText('Keep it short.', { exact: true }).waitFor();
  // Leaving the page right after typing still sends what was typed.
  await pj.getByRole('button', { name: 'Edit' }).click();
  await instr.fill('Keep it short. Leave fast.');
  await pj.getByRole('button', { name: 'Done' }).click();
  await pj.waitFor({ state: 'detached' });
  await page.waitForFunction(() => window.calls.some(([a, b]) => a === 'updateProject' && b.instructions === 'Keep it short. Leave fast.'));
  await page.getByTitle("Open this project's page").click();
  await pj.getByText('Keep it short. Leave fast.', { exact: true }).waitFor();
  // Delete asks first: Cancel sends nothing; Delete project deletes and says where the chats went.
  await pj.getByRole('button', { name: 'Delete project…' }).click();
  const dlg = page.getByRole('dialog');
  await dlg.getByText('Delete “Event Horizon app”?').waitFor();
  assert.match(await dlg.innerText(), /Your folder at \/work\/app is not touched\. Its 2 chats move out of the project and are kept\./);
  await dlg.getByRole('button', { name: 'Cancel' }).click();
  await dlg.waitFor({ state: 'detached' });
  assert.equal(await page.evaluate(() => window.calls.filter(([a]) => a === 'deleteProject').length), 0, 'Cancel deletes nothing');
  await pj.getByRole('button', { name: 'Delete project…' }).click();
  await dlg.getByText('Delete “Event Horizon app”?').waitFor();
  await page.evaluate(() => Promise.allSettled(document.getAnimations().map(a => a.finished))); // the dialog's fade-in (a cancelled one rejects)
  const shot = await page.screenshot();
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT project-delete ' + shot.toString('base64'));
  await dlg.getByRole('button', { name: 'Delete project' }).click();
  await pj.getByText('Deleted. Its 2 chats are now outside any project.').waitFor();
  assert.deepEqual(await page.evaluate(() => window.calls.filter(([a]) => a === 'deleteProject').map(([, { op, ...b }]) => b)), [{ id: 'p1' }]);
  assert.deepEqual(errors, []);
});

test('/next: Add project on live makes a project through the daemon, with the old dialog\'s checks, and opens its page', { timeout: 60000 }, async (t) => {
  const server = http.createServer(async (req, res) => {
    let f = path.join(distDir, new URL(req.url, 'http://x').pathname);
    try { if ((await stat(f)).isDirectory()) f = path.join(f, 'index.html'); res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); res.end(await readFile(f)); } catch { res.writeHead(404); res.end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  for (const width of [1440, 390]) {
    const page = await browser.newPage({ viewport: { width, height: width > 400 ? 900 : 844 } });
    const errors = []; page.on('pageerror', e => errors.push(e.message));
    await page.addInitScript(({ LIST, HISTORY, B }) => {
      window.calls = []; let refuse = 1, nopick = 1, gone = 1; const made = [];
      // The first pick is refused by the folder rules (null); the first move answers that the chat is gone.
      window.p9 = { pickFolder: async () => nopick-- > 0 ? null : '/code/app', chat: async (action, body) => {
        window.calls.push([action, body]);
        if (action === 'list') return { status: 200, body: { conversations: LIST, lists: {} } };
        if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: 'P9 · Event Horizon', folder: '/w' }, ...made.map(p => ({ id: p.id, name: p.name, folder: '/code/app' }))] } };
        // The first create (a new folder) is refused as the daemon refuses a folder already there.
        if (action === 'createProject') { if (refuse-- > 0) return { status: 409, body: { error: 'folder-exists' } }; const p = { id: 'p3', name: body.name, about: body.about, work: { kind: body.work.kind, folder: body.work.folder ?? null }, found: true, instructions: '', files: [], sprints: [] }; made.push(p); return { status: 201, body: { project: p } }; }
        if (action === 'project') { const p = made.find(x => x.id === body.id); return p ? { status: 200, body: { project: p } } : { status: 404, body: {} }; }
        if (action === 'startedIn') return { status: 200, body: { conversations: [{ id: B, title: 'Old chat', project: null }] } };
        if (action === 'moveChat') return gone-- > 0 ? { status: 404, body: { error: 'unknown-conversation' } } : { status: 200, body: {} };
        if (action === 'agents') return { status: 200, body: { agents: [{ id: 'claude', name: 'Claude', modes: [] }] } };
        if (action === 'newChatDefaults') return { status: 200, body: {} };
        if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: 8 } };
        if (action === 'events' && body.only) return { status: 200, body: { events: HISTORY.filter(e => body.only.includes(e.conversation)), cursor: 8 } };
        return new Promise(() => {});
      } };
    }, { LIST, HISTORY, B });
    await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
    await page.getByRole('textbox', { name: 'Message composer' }).waitFor({ timeout: 15000 });
    if (width < 400) await page.getByRole("button", { name: "Open threads sidebar" }).click();
    await page.getByRole('button', { name: 'Switch project' }).click();
    await page.getByRole('option', { name: 'Add project' }).click();
    const dlg = page.getByRole('dialog', { name: 'New project' });
    await dlg.waitFor();
    const create = dlg.getByRole('button', { name: 'Create project' });
    await create.click();
    await dlg.getByText('Give the project a name.').waitFor();
    await dlg.getByLabel('Name').fill('Holiday cards');
    await dlg.getByRole('radio', { name: 'In a folder I already have' }).click();
    await create.click();
    await dlg.getByText('Pick the folder first.').waitFor();
    await dlg.getByRole('radio', { name: 'In a new folder somewhere else' }).click();
    assert.match(await dlg.locator('[data-show="new"]').innerText(), /^holiday-cards$/, 'the new folder named from the name');
    await create.click();
    await dlg.getByText('A folder with that name is already there. Change the name or the parent.').waitFor();
    await dlg.getByRole('radio', { name: 'In a folder I already have' }).click();
    await dlg.getByRole('button', { name: 'Browse…' }).click();
    await dlg.getByRole('alert').filter({ hasText: 'Pick a folder inside the workspace.' }).waitFor();
    await dlg.getByRole('button', { name: 'Browse…' }).click();
    const adopt = dlg.getByRole('checkbox', { name: '1 chat was started in this folder: “Old chat”. Add it to the project?' });
    await adopt.waitFor();
    assert.equal(await adopt.isChecked(), false, 'never ticked for you');
    await adopt.check();
    await page.evaluate(() => Promise.allSettled(document.getAnimations().map(a => a.finished)));
    const shot = await page.screenshot();
    if (!process.env.GITHUB_ACTIONS) console.log(`P9_SHOT new-project-${width} ` + shot.toString('base64'));
    await create.click();
    await dlg.getByText('“Holiday cards” is made, but 1 chat could not be added. That chat is no longer there.').waitFor();
    await dlg.getByRole('button', { name: 'Open the project' }).click();
    const pj = page.locator('[data-slot="project-page"]');
    await page.waitForFunction(() => document.querySelector('[data-slot="project-page"] [aria-label="Project name"]')?.value === 'Holiday cards');
    assert.equal(await dlg.count(), 0, 'the dialog closes');
    const sent = await page.evaluate(() => window.calls.filter(([a]) => a === 'createProject' || a === 'moveChat').map(([a, { op, ...b }]) => [a, b]));
    assert.deepEqual(sent, [
      ['createProject', { name: 'Holiday cards', about: '', work: { kind: 'new', parent: '', name: 'holiday-cards' } }],
      ['createProject', { name: 'Holiday cards', about: '', work: { kind: 'linked', folder: '/code/app' } }],
      ['moveChat', { id: B, project: 'p3' }],
    ]);
    const shot2 = await page.screenshot();
    if (!process.env.GITHUB_ACTIONS) console.log(`P9_SHOT new-project-page-${width} ` + shot2.toString('base64'));
    assert.equal(await pj.count(), 1);
    assert.deepEqual(errors, []);
    await page.close();
  }
});

test('/next: New project\'s Choose a folder on the server fits the window with a long path, its path bar, list and footer inside the card', { timeout: 60000 }, async (t) => {
  const server = http.createServer(async (req, res) => {
    let f = path.join(distDir, new URL(req.url, 'http://x').pathname);
    try { if ((await stat(f)).isDirectory()) f = path.join(f, 'index.html'); res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); res.end(await readFile(f)); } catch { res.writeHead(404); res.end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const ws = '/srv/workspace', name = 'a-folder-with-a-very-long-name-that-goes-on-and-on-past-the-card', deep = `${ws}/${name}/${name}`;
  for (const [width, height] of [[1440, 900], [390, 844]]) {
    const page = await browser.newPage({ viewport: { width, height } });
    const errors = []; page.on('pageerror', e => errors.push(e.message));
    await page.addInitScript(({ LIST, HISTORY, ws, name, deep }) => {
      // The window's picker says the agent is on the server, so the page's server folder walk picks (Unrestricted: the whole server).
      window.p9 = { pickFolder: async () => ({ remote: true }),
        mission: async (kind, { path: at }) => kind !== 'folders' ? new Promise(() => {})
          : { status: 200, body: { workspace: ws, path: at || ws, parent: (at || ws).replace(/\/[^/]*$/, '') || '/', dirs: at === deep ? [] : [{ path: (at || ws) + '/' + name, name }] } },
        chat: async (action, body) => {
          if (action === 'list') return { status: 200, body: { conversations: LIST, lists: {} } };
          if (action === 'projects') return { status: 200, body: { projects: [] } };
          if (action === 'startedIn') return { status: 200, body: { conversations: [] } };
          if (action === 'agents') return { status: 200, body: { agents: [{ id: 'claude', name: 'Claude', modes: [] }] } };
          if (action === 'newChatDefaults') return { status: 200, body: {} };
          if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: 8 } };
          if (action === 'events' && body.only) return { status: 200, body: { events: HISTORY.filter(e => body.only.includes(e.conversation)), cursor: 8 } };
          return new Promise(() => {});
        } };
    }, { LIST, HISTORY, ws, name, deep });
    await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
    await page.getByRole('textbox', { name: 'Message composer' }).waitFor({ timeout: 15000 });
    if (width < 400) await page.getByRole('button', { name: 'Open threads sidebar' }).click();
    await page.getByRole('button', { name: 'Switch project' }).click();
    await page.getByRole('option', { name: 'Add project' }).click();
    const dlg = page.getByRole('dialog', { name: 'New project' });
    await dlg.getByRole('radio', { name: 'In a folder I already have' }).click();
    await dlg.getByRole('button', { name: 'Browse…' }).click();
    const pick = page.locator('[data-slot="remote-folders"]');
    await pick.getByText('Choose a folder on the server', { exact: true }).waitFor();
    await pick.locator(`[data-fdir="${ws}/${name}"]`).dblclick();
    await pick.locator(`[data-fdir="${deep}"]`).click();
    await page.evaluate(() => Promise.allSettled(document.getAnimations().map(a => a.finished)));
    assert.equal(await pick.locator('[data-slot="folder-at"]').textContent(), 'Folder: ' + deep);
    assert.deepEqual(await sticksOut(page, '[data-slot="remote-folders"]'), [], `nothing sticks out at ${width}`);
    for (const b of ['Up', 'Cancel', 'Select']) assert.ok(await pick.getByRole('button', { name: b, exact: true }).isVisible(), b);
    if (!process.env.GITHUB_ACTIONS) console.log(`P9_SHOT folder-picker-long-${width} ` + (await page.screenshot()).toString('base64'));
    await pick.getByRole('button', { name: 'Select', exact: true }).click();
    await pick.waitFor({ state: 'detached' });
    assert.match(await dlg.locator('[data-show="linked"]').innerText(), new RegExp(name + '$'), 'the folder picked is the project\'s');
    assert.deepEqual(await sticksOut(page, '[data-slot="new-project"]'), [], `the New project dialog fits at ${width}`);
    if (!process.env.GITHUB_ACTIONS) console.log(`P9_SHOT new-project-long-${width} ` + (await page.screenshot()).toString('base64'));
    assert.deepEqual(errors, []);
    await page.close();
  }
});

test('/next: the project page lists its added files, adds them from the picker or a drop, says why one is refused, and removes one', { timeout: 60000 }, async (t) => {
  const server = http.createServer(async (req, res) => {
    let f = path.join(distDir, new URL(req.url, 'http://x').pathname);
    try { if ((await stat(f)).isDirectory()) f = path.join(f, 'index.html'); res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); res.end(await readFile(f)); } catch { res.writeHead(404); res.end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  const project = { id: 'p1', name: 'P9 · Event Horizon', about: 'The app itself', archived: false, work: { kind: 'folder', folder: '/work/app' }, found: true, agentFiles: [], instructions: 'one', files: [{ name: 'notes.md', size: 2048 }], sprints: [] };
  await page.addInitScript(({ project, LIST, HISTORY }) => {
    window.calls = [];
    window.p9 = { chat: async (action, body) => {
      window.calls.push([action, body]);
      if (action === 'list') return { status: 200, body: { conversations: LIST, lists: {} } };
      if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: project.name, folder: '/w' }] } };
      if (action === 'project') return { status: 200, body: { project } };
      if (action === 'addProjectFile') {
        if (project.files.some(f => f.name === body.name)) return { status: 409, body: { error: 'file-exists' } };
        project.files = [...project.files, { name: body.name, size: atob(body.data).length }].sort((a, b) => (a.name < b.name ? -1 : 1));
        return { status: 201, body: { files: project.files } };
      }
      if (action === 'removeProjectFile') { project.files = project.files.filter(f => f.name !== body.name); return { status: 200, body: { files: project.files } }; }
      if (action === 'agents') return { status: 200, body: { agents: [{ id: 'claude', name: 'Claude', modes: [] }] } };
      if (action === 'newChatDefaults') return { status: 200, body: {} };
      if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: 8 } };
      if (action === 'events' && body.only) return { status: 200, body: { events: HISTORY.filter(e => body.only.includes(e.conversation)), cursor: 8 } };
      return new Promise(() => {});
    } };
  }, { project, LIST, HISTORY });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  await page.getByRole('textbox', { name: 'Message composer' }).waitFor({ timeout: 15000 });
  await page.getByTitle("Open this project's page").click();
  const pj = page.locator('[data-slot="project-page"]');
  const rows = () => pj.locator('[data-slot="project-file"]').allInnerTexts().then(a => a.map(x => x.replace(/\s+/g, ' ').trim()));
  const sent = (a) => page.evaluate((a) => window.calls.filter(([x]) => x === a).map(([, { op, ...b }]) => b), a); // op: the bridge's own call id
  await pj.locator('[data-slot="project-file"]').first().waitFor();
  assert.deepEqual(await rows(), ['notes.md 2 KB'], 'the files the project has, with their size');
  assert.match(await pj.getByRole('heading', { name: /Added files/ }).textContent(), /Added files\s*1/);
  // Add files: the system's picker; the file goes as base64 and the list is the daemon's answer.
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), pj.getByRole('button', { name: 'Add files' }).click()]);
  await chooser.setFiles({ name: 'plan.txt', mimeType: 'text/plain', buffer: Buffer.from('hello') });
  await page.waitForFunction(() => document.querySelectorAll('[data-slot="project-file"]').length === 2);
  assert.deepEqual(await sent('addProjectFile'), [{ id: 'p1', name: 'plan.txt', data: 'aGVsbG8=' }]);
  assert.deepEqual(await rows(), ['notes.md 2 KB', 'plan.txt 5 B']);
  // A drop on the section adds too, and nothing goes to the chat's message box; a name already there says why.
  await page.evaluate(() => {
    const dt = new DataTransfer();
    dt.items.add(new File(['# drop'], 'drop.md', { type: 'text/markdown' }));
    dt.items.add(new File(['again'], 'plan.txt', { type: 'text/plain' }));
    document.querySelector('[data-slot="project-files"]').dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }));
  });
  await pj.getByText('Not added: plan.txt: a file with that name is already added.').waitFor();
  assert.deepEqual(await rows(), ['drop.md 6 B', 'notes.md 2 KB', 'plan.txt 5 B']);
  assert.equal(await page.locator('[data-slot="attach-chip"]').count(), 0, 'the drop did not attach to the chat');
  const png = await page.screenshot();
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT project-files ' + png.toString('base64'));
  // Remove: one press, the row goes.
  await pj.getByRole('button', { name: 'Remove notes.md' }).click();
  await page.waitForFunction(() => document.querySelectorAll('[data-slot="project-file"]').length === 2);
  assert.deepEqual(await sent('removeProjectFile'), [{ id: 'p1', name: 'notes.md' }]);
  assert.deepEqual(await rows(), ['drop.md 6 B', 'plan.txt 5 B']);
  assert.equal(await pj.getByText(/Not added/).count(), 0, 'a good remove clears the note');
  assert.deepEqual(errors, []);
});

test('/next: the project page lists its sprints with each one\'s state, and one not started opens its Setup here', { timeout: 60000 }, async (t) => {
  const server = http.createServer(async (req, res) => {
    let f = path.join(distDir, new URL(req.url, 'http://x').pathname);
    try { if ((await stat(f)).isDirectory()) f = path.join(f, 'index.html'); res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); res.end(await readFile(f)); } catch { res.writeHead(404); res.end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  const at = Date.UTC(2026, 11, 3, 12);
  const project = { id: 'p1', name: 'P9 · Event Horizon', about: 'The app itself', archived: false, work: { kind: 'folder', folder: '/work/app' }, found: true, agentFiles: [], instructions: 'one', files: [],
    sprints: [{ lead: 's-prep', title: 'Docs prep', prep: true, files: [] }, { lead: 's-run', title: 'Phase 9', prep: false, started: { at } }, { lead: 's-pause', title: 'Phone pass', prep: false, paused: true, started: { at } }, { lead: 's-done', title: 'Phase 8', prep: false, started: { at }, closed: { at } }] };
  await page.addInitScript(({ project, LIST, HISTORY }) => {
    window.calls = []; window.switched = [];
    window.p9 = { nextChat: async (on) => { window.switched.push([on, localStorage.getItem('p9-open-sprint')]); return new Promise(() => {}) }, chat: async (action, body) => {
      window.calls.push([action, body]);
      if (action === 'list') return { status: 200, body: { conversations: LIST, lists: {} } };
      if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: project.name, folder: '/w' }] } };
      if (action === 'project') return { status: 200, body: { project } };
      if (action === 'updateProject') { const { id, ...rest } = body; Object.assign(project, rest); return { status: 200, body: { project: { ...project } } }; }
      if (action === 'agents') return { status: 200, body: { agents: [{ id: 'claude', name: 'Claude', modes: [] }] } };
      if (action === 'newChatDefaults') return { status: 200, body: {} };
      if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: 8 } };
      if (action === 'events' && body.only) return { status: 200, body: { events: HISTORY.filter(e => body.only.includes(e.conversation)), cursor: 8 } };
      return new Promise(() => {});
    } };
  }, { project, LIST, HISTORY });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  await page.getByRole('textbox', { name: 'Message composer' }).waitFor({ timeout: 15000 });
  await page.getByTitle("Open this project's page").click();
  const pj = page.locator('[data-slot="project-page"]');
  const row = pj.locator('[data-slot="project-sprint"]');
  await row.first().waitFor();
  const day = await page.evaluate((at) => new Date(at).toLocaleDateString([], { month: 'short', day: 'numeric' }), at);
  assert.deepEqual((await row.allInnerTexts()).map(x => x.replace(/\s+/g, ' ').trim()),
    ['Docs prep Not started', `Phase 9 Started ${day}`, 'Phone pass Paused', `Phase 8 Closed ${day}`], 'each sprint with its state, in the old page\'s words');
  assert.match(await pj.getByRole('heading', { name: /Sprints/ }).textContent(), /Sprints\s*4/);
  assert.doesNotMatch(await pj.textContent(), /old screen/, 'every row opens here, so no restart is promised');
  if (!process.env.GITHUB_ACTIONS) { await row.last().scrollIntoViewIfNeeded(); console.log('P9_SHOT project-sprints ' + (await page.screenshot()).toString('base64')); }
  // A row not started opens its Sprint Setup in the project page's place, with no restart; instructions typed a moment
  // ago are still sent, once.
  await pj.getByRole('button', { name: 'Edit' }).click();
  await pj.getByRole('textbox', { name: 'Instructions' }).fill('one, then two');
  await row.first().click();
  await page.locator('[data-slot="sprint-setup"]').waitFor();
  await page.waitForFunction(() => window.calls.some(([a]) => a === 'updateProject'));
  assert.deepEqual(await page.evaluate(() => window.switched), [], 'no restart onto the old screen');
  assert.deepEqual(await page.evaluate(() => window.calls.filter(([a]) => a === 'updateProject').map(([, b]) => b.instructions)), ['one, then two'], 'saved on leaving, once');
  assert.deepEqual(errors, []);
});

test('/next: a started sprint opens its Sprint page here: rings, chats, plan by phase, your item and Close; a closed one its record and the folder yes', { timeout: 60000 }, async (t) => {
  const server = http.createServer(async (req, res) => {
    let f = path.join(distDir, new URL(req.url, 'http://x').pathname);
    try { if ((await stat(f)).isDirectory()) f = path.join(f, 'index.html'); res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); res.end(await readFile(f)); } catch { res.writeHead(404); res.end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  const at = Date.UTC(2026, 11, 3, 12);
  const project = { id: 'p1', name: 'P9 · Event Horizon', about: 'The app itself', archived: false, work: { kind: 'folder', folder: '/work/app' }, found: true, agentFiles: [], instructions: 'one', files: [],
    sprints: [{ lead: 's-prep', title: 'Docs prep', prep: true, files: [] }, { lead: 's-run', title: 'Phase 9', prep: false, started: { at }, files: [{ name: 'sprint.md', text: '# Phase 9\n', hash: 'p1' }, { name: 'roles.json', text: JSON.stringify({ roles: [{ key: 'lead' }, { key: 'builder', provider: 'codex' }] }), hash: 'r1' }] },
      { lead: 's-done', title: 'Phase 8', prep: false, started: { at }, closed: { at }, files: [{ name: 'sprint.md', text: '# Phase 8\n', hash: 'p2' }] }] };
  const items = [
    { id: 'A1', text: 'A1: rings', role: 'builder', ticked: true, phase: 0, review: { state: 'passed', merged: true } },
    { id: 'A2', text: 'A2: chats', role: 'builder', ticked: true, phase: 0, review: { state: 'fix', fixes: 2 } },
    { id: 'B1', text: 'B1: plan', role: 'reviewer', ticked: false, phase: 1, review: null },
    { id: 'O1', text: 'O1: look at the ring', role: 'owner', ticked: false, phase: 0, review: null }];
  const worker = (chat, key, model, state, more) => ({ chat, key, title: key, model, effort: 'medium', context: { used: 50000, size: 200000 }, work: { done: 1, total: 2, next: 'A2' }, task: { item: 'A2: chats' }, state, verdict: null, ...more });
  const run = { sprint: { id: 's-run', title: 'Phase 9' }, closed: null, paused: true, done: { merged: 1, ticked: 2, total: 3 }, running_ms: 3725000, items, phase_now: 0,
    owner: { total: 1, done: 0, items: [{ id: 'O1', text: 'O1: look at the ring', done: false }] },
    phases: [{ title: 'Phase 1: rings', total: 2, merged: 1, text: 'Rings and chats first.' }, { title: 'Phase 2: plan', total: 1, merged: 0 }],
    workers: [worker('A', 'builder', 'model-a', 'working', { verdict: { result: 'fix' } }), worker('B', 'reviewer', 'model-b', 'idle', { work: { done: 0, total: 1, next: 'B1' }, task: null })],
    scripts: { running: 1, waiting: 0 } };
  const done = { ...run, sprint: { id: 's-done', title: 'Phase 8' }, closed: { at, by: 'owner' }, running_ms: 7200000, workers: [], owner: { total: 1, done: 1, items: [{ id: 'O1', text: 'O1: look at the ring', done: true }] },
    copy: { applied: false, source: '/work/app', changes: [{ path: 'src/ring.ts', status: 'M' }, { path: 'src/new.ts', status: 'A' }], left: [], shown: 'd1', unnamed: 0 } };
  await page.addInitScript(({ project, LIST, HISTORY, run, done }) => {
    window.calls = []; window.switched = [];
    const status = { 's-run': run, 's-done': done };
    window.p9 = { nextChat: async (on) => { window.switched.push([on, localStorage.getItem('p9-open-sprint')]); return new Promise(() => {}) },
      mission: async (action, body) => {
        window.calls.push([action, body]);
        if (action === 'sprintApply') { status['s-done'] = { ...done, copy: { applied: true, lines: [], written: ['src/ring.ts', 'src/new.ts'], rolledBack: [], left: [] } }; return { status: 200, body: {} }; }
        return new Promise(() => {});
      },
      chat: async (action, body) => {
        window.calls.push([action, body]);
        if (action === 'list') return { status: 200, body: { conversations: LIST, lists: {} } };
        if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: project.name, folder: '/w' }] } };
        if (action === 'project') return { status: 200, body: { project } };
        if (action === 'sprintStatus') return { status: 200, body: status[body.sprint] };
        if (action === 'ownerDone') { const s = status[body.sprint]; status[body.sprint] = { ...s, owner: { total: 1, done: 1, items: [{ ...s.owner.items[0], done: true }] } }; return { status: 200, body: {} }; }
        if (action === 'closeSprint') return { status: 409, body: { error: 'sprint-busy' } };
        if (action === 'agents') return { status: 200, body: { agents: [{ id: 'claude', name: 'Claude', modes: [] }] } };
        if (action === 'newChatDefaults') return { status: 200, body: {} };
        if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: 8 } };
        if (action === 'events' && body.only) return { status: 200, body: { events: HISTORY.filter(e => body.only.includes(e.conversation)), cursor: 8 } };
        return new Promise(() => {});
      } };
  }, { project, LIST, HISTORY, run, done });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  await page.getByRole('textbox', { name: 'Message composer' }).waitFor({ timeout: 15000 });
  await page.getByTitle("Open this project's page").click();
  const pj = page.locator('[data-slot="project-page"]'), sp = page.locator('[data-slot="sprint-page"]');
  const row = pj.locator('[data-slot="project-sprint"]');
  const sent = (a) => page.evaluate((a) => window.calls.filter(([x]) => x === a).map(([, b]) => { const { op, ...rest } = b; return rest; }), a);
  const text = async (loc) => (await loc.allInnerTexts()).map(x => x.replace(/\s+/g, ' ').trim());
  await pj.locator('[data-slot="project-sprint"]').nth(1).waitFor();
  const projectReads = await page.evaluate(() => window.calls.filter(([a]) => a === 'project').length);
  await row.nth(1).click();
  await sp.locator('[data-slot="sprint-done"]').waitFor();
  assert.equal(await pj.count(), 0, 'the Sprint page takes the project page\'s place');
  // Its Pause or Resume and merge switch come from the status answer alone: the page does not read the whole project.
  assert.equal(await sp.locator('[data-slot="sprint-pause"]').textContent(), 'Resume sprint', 'paused, as the status says');
  assert.equal(await page.evaluate(() => window.calls.filter(([a]) => a === 'project').length), projectReads);
  assert.deepEqual(await page.evaluate(() => window.switched), [], 'no restart onto the old screen');
  assert.equal(await sp.getByRole('heading', { level: 1 }).textContent(), 'Sprint View: Phase 9');
  assert.equal(await sp.locator('[data-slot="sprint-done"]').textContent(), '1 of 3 items merged');
  assert.equal(await sp.getByRole('img', { name: '1 of 3 items merged' }).count(), 1, 'the big ring');
  assert.equal(await sp.locator('[data-slot="sprint-phase"]').textContent(), '1 of 2 steps in Phase 1: rings, 0 of 2 phases');
  assert.deepEqual(await text(sp.locator('[data-fact]')), ['1 h 2 min', '2 of 3', '2', '1']);
  // Each chat: its ring, its key, model · effort · context, what it is on, and the old view's state word; Claude and Codex alike.
  assert.deepEqual(await text(sp.locator('[data-slot="sprint-chat"]')),
    ['1/2 builder model-a · medium · context 25% A2: chats Fix asked', '0/1 reviewer model-b · medium · context 25% Next: B1 Idle']);
  // The plan, grouped by phase, without the owner's line; each item with its role and its review.
  assert.deepEqual(await text(sp.locator('[data-slot="sprint-phase-items"] h4')), ['Phase 1: rings', 'Phase 2: plan']);
  assert.deepEqual(await text(sp.locator('[data-slot="sprint-item"]')),
    ['☑ A1: rings builder Passed', '☑ A2: chats builder Fix asked · 2 fixes', '☐ B1: plan reviewer Open']);
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT sprint-page ' + (await page.screenshot({ fullPage: true })).toString('base64'));
  // Your item: Close sends ownerDone and the page reads it closed.
  await sp.locator('[data-slot="owner-item"]').getByRole('button', { name: 'Close' }).click();
  await sp.locator('[data-slot="owner-item"][data-owner="closed"]').waitFor();
  assert.deepEqual(await sent('ownerDone'), [{ sprint: 's-run', item: 'O1' }]);
  // Close sprint asks first; Cancel sends nothing, the yes sends closeSprint and a refusal is said beside the button.
  await sp.getByRole('button', { name: 'Close sprint' }).click();
  const ask = page.getByRole('dialog', { name: 'Close this sprint?' });
  await ask.getByRole('button', { name: 'Cancel' }).click();
  assert.deepEqual(await sent('closeSprint'), []);
  await sp.getByRole('button', { name: 'Close sprint' }).click();
  await ask.getByRole('button', { name: 'Close sprint' }).click();
  await sp.locator('[data-slot="sprint-said"]').filter({ hasText: 'Not closed: sprint-busy' }).waitFor();
  assert.deepEqual(await sent('closeSprint'), [{ sprint: 's-run' }]);
  // Its Setup opens here: its roles, its files and Start again, and Back is its Sprint View; no restart.
  const su = page.locator('[data-slot="sprint-setup"]');
  await sp.getByRole('button', { name: 'Setup', exact: true }).click();
  await su.locator('[data-slot="sprint-role"][data-role="builder"]').waitFor();
  assert.deepEqual(await page.evaluate(() => window.switched), [], 'Setup is not on the old screen');
  assert.equal(await su.locator('[data-slot="sprint-start"]').textContent(), 'Start again');
  assert.deepEqual(await su.locator('[data-slot="sprint-file"]').evaluateAll(xs => xs.map(x => x.dataset.name)),
    ['sprint.md', 'roles.json', 'hooks.json', ...['builder', 'lead'].flatMap(k => ['instructions', 'rules', 'work'].map(x => `roles/${k}.${x}.md`))]);
  await su.getByRole('button', { name: 'Sprint View' }).click();
  await sp.locator('[data-slot="sprint-done"]').waitFor();
  // Each chat's Details is here (its own test below): nothing on this page sends you to the old screen.
  assert.equal(await sp.getByRole('button', { name: 'Details on the old screen' }).count(), 0);
  // Back to the project, then the closed sprint: its record, no Close, and the folder copy's yes.
  await sp.getByRole('button', { name: 'P9 · Event Horizon' }).click();
  await row.nth(2).click();
  await sp.locator('[data-slot="sprint-closed"]').waitFor();
  assert.equal(await sp.getByRole('heading', { level: 1 }).textContent(), 'Closed sprint: Phase 8');
  assert.match(await sp.locator('[data-slot="sprint-closed"]').textContent(), /by you\. This is its record/);
  assert.equal(await sp.getByRole('button', { name: 'Close sprint' }).count(), 0);
  assert.equal(await sp.getByRole('button', { name: 'Sprint scripts' }).count(), 0, 'a closed sprint has no scripts to change');
  assert.match(await sp.locator('[data-slot="copy-ask"]').textContent(), /only in P9's copy, not in \/work\/app/);
  assert.deepEqual(await text(sp.locator('[aria-label="Your folder"] code')), ['changed src/ring.ts', 'added src/new.ts']);
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT sprint-closed ' + (await page.screenshot({ fullPage: true })).toString('base64'));
  // A closed sprint's files open read only, with no Start and no roles to change.
  await sp.getByRole('button', { name: 'Files', exact: true }).click();
  await su.locator('[data-slot="sprint-file"][data-name="sprint.md"]').click();
  const box = page.locator('[data-slot="file-editor"] [data-slot="file-text"]');
  await box.waitFor();
  assert.deepEqual([await box.inputValue(), await box.getAttribute('readonly')], ['# Phase 8\n', '']);
  assert.deepEqual([await su.locator('[data-slot="sprint-start"]').count(), await su.locator('[data-slot="sprint-role"]').count()], [0, 0]);
  await page.keyboard.press('Escape');
  await su.getByRole('button', { name: 'Sprint View' }).click();
  await sp.locator('[data-slot="copy-ask"]').waitFor();
  await sp.getByRole('button', { name: 'Yes, save to my folder' }).click();
  await sp.locator('[data-copy="applied"]').waitFor();
  assert.deepEqual(await sent('sprintApply'), [{ id: 's-done', shown: 'd1' }]);
  assert.deepEqual(await text(sp.locator('[aria-label="Your folder"] code')), ['src/ring.ts', 'src/new.ts']);
  // A chat row opens that chat.
  await sp.getByRole('button', { name: 'P9 · Event Horizon' }).click();
  await row.nth(1).click();
  await sp.locator('[data-slot="sprint-chat"]').nth(1).click();
  await page.waitForFunction(() => !document.querySelector('[data-slot="sprint-page"]'));
  assert.deepEqual(errors, []);
});

test('/next: on the Sprint page each chat has its Details, its Do presses and Model or effort, and Clean up worker folders works, all here', { timeout: 60000 }, async (t) => {
  const server = http.createServer(async (req, res) => {
    let f = path.join(distDir, new URL(req.url, 'http://x').pathname);
    try { if ((await stat(f)).isDirectory()) f = path.join(f, 'index.html'); res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); res.end(await readFile(f)); } catch { res.writeHead(404); res.end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  const at = Date.UTC(2026, 11, 3, 12);
  const project = { id: 'p1', name: 'P9 · Event Horizon', about: 'The app itself', archived: false, work: { kind: 'folder', folder: '/work/app' }, found: true, agentFiles: [], instructions: 'one', files: [],
    sprints: [{ lead: 's-run', title: 'Phase 9', prep: false, started: { at }, files: [{ name: 'sprint.md', text: '# Phase 9\n', hash: 'p1' }] },
      { lead: 's-done', title: 'Phase 8', prep: false, started: { at }, closed: { at }, files: [{ name: 'sprint.md', text: '# Phase 8\n', hash: 'p2' }] }] };
  const items = [
    { id: 'A1', text: 'A1: rings', role: 'builder', ticked: true, review: { state: 'passed', merged: true } },
    { id: 'A2', text: 'A2: chats', role: 'builder', ticked: true, review: { state: 'fix', fixes: 2 } },
    { id: 'B1', text: 'B1: plan', role: 'reviewer', ticked: false, review: null }];
  const worker = (chat, key, provider, model, state, more) => ({ chat, key, title: key, provider, model, effort: 'medium', context: { used: 50000, size: 200000 }, work: { done: 1, total: 2, next: 'A2' }, task: null, state, verdict: null, folder: null, look: null, ...more });
  // Codex and Claude alike, and a provider profile chat (it runs Claude and keeps its model: effort only).
  const workers = [worker('A', 'builder', 'codex', 'model-a', 'working', { folder: '/w/sprint/builder', ready: { item: 'A2', commit: '1234567890' }, verdict: { result: 'fix', note: 'one more test' },
      look: { git: { branch: 'sprint/s-run/builder', head: 'abcdef1234567', changed: { count: 2, files: ['src/a.ts', 'src/b.ts'] } }, notes: { file: 'notes/builder.md', tail: ['did A1', 'on A2'] }, reply: 'A2 is half done.' } }),
    worker('B', 'reviewer', 'claude', 'model-b', 'stopped', { work: { done: 0, total: 1, next: 'B1' } }),
    worker('C', 'helper', 'claude', 'p-model', 'idle', { profile: 'cheap', effort: 'low', folder: '/w/sprint/helper', look: { git: null, notes: null, reply: null }, work: null }),
    // A chat whose model and effort the status answer does not carry.
    worker('D', 'tester', 'codex', null, 'idle', { effort: null, work: null })];
  const run = { sprint: { id: 's-run', title: 'Phase 9' }, closed: null, paused: false, done: { merged: 1, ticked: 2, total: 3 }, running_ms: 3725000, items, phases: [], owner: null, workers, scripts: { running: 0, waiting: 0 } };
  const done = { ...run, sprint: { id: 's-done', title: 'Phase 8' }, closed: { at, by: 'owner' }, workers: [workers[0]] };
  const lists = { codex: { state: 'ok', at: 1, model: { options: [{ value: 'model-a', name: 'Model A' }, { value: 'model-c', name: 'Model C' }] }, pickers: [{ id: 'reasoning_effort', name: 'Effort', category: 'thought_level', options: [{ value: 'medium', name: 'Medium' }, { value: 'high', name: 'High' }] }] },
    claude: { state: 'ok', at: 1, model: { options: [{ value: 'model-b', name: 'Model B' }] }, pickers: [{ id: 'effort', name: 'Effort', category: 'thought_level', options: [{ value: 'low', name: 'Low' }, { value: 'max', name: 'Max' }] }] } };
  await page.addInitScript(({ project, LIST, HISTORY, run, done, lists }) => {
    window.calls = []; window.switched = [];
    const status = { 's-run': run, 's-done': done };
    window.p9 = { nextChat: async (on) => { window.switched.push(on); return new Promise(() => {}) },
      mission: async () => new Promise(() => {}),
      chat: async (action, body) => {
        window.calls.push([action, body]);
        if (action === 'list') return { status: 200, body: { conversations: LIST, lists } };
        if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: project.name, folder: '/w' }] } };
        if (action === 'project') return { status: 200, body: { project } };
        if (action === 'sprintStatus') return { status: 200, body: status[body.sprint] };
        if (action === 'prompt') return { status: 202, body: body.when === 'steer' ? { steered: true } : { held: true } };
        if (action === 'cancel') return { status: 200, body: {} };
        if (action === 'note') return { status: 200, body: {} };
        if (action === 'cleanSprint' && window.cleanFails) throw new Error('no answer');
        if (action === 'cleanSprint') return { status: 200, body: { removed: ['builder'], kept: [{ item: 'helper', why: 'unsaved', bytes: 2048 }] } };
        if (action === 'agents') return { status: 200, body: { agents: [{ id: 'claude', name: 'Claude', modes: [] }, { id: 'codex', name: 'Codex', modes: [] }] } };
        if (action === 'newChatDefaults') return { status: 200, body: {} };
        if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: 8 } };
        if (action === 'events' && body.only) return { status: 200, body: { events: HISTORY.filter(e => body.only.includes(e.conversation)), cursor: 8 } };
        return new Promise(() => {});
      } };
  }, { project, LIST, HISTORY, run, done, lists });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  await page.getByRole('textbox', { name: 'Message composer' }).waitFor({ timeout: 15000 });
  await page.getByTitle("Open this project's page").click();
  const pj = page.locator('[data-slot="project-page"]'), sp = page.locator('[data-slot="sprint-page"]'), row = pj.locator('[data-slot="project-sprint"]');
  const sent = (a) => page.evaluate((a) => window.calls.filter(([x]) => x === a).map(([, b]) => { const { op, ...rest } = b; return rest; }), a);
  const text = async (loc) => (await loc.allInnerTexts()).map(x => x.replace(/\s+/g, ' ').trim());
  const chat = id => sp.locator(`[data-slot="sprint-chat-row"][data-chat="${id}"]`);
  await row.first().click();
  await sp.locator('[data-slot="sprint-done"]').waitFor();
  assert.equal(await sp.getByRole('button', { name: 'Details on the old screen' }).count(), 0);

  // Details: what the chat reads (role, folder, branch and head, changed files, review, tokens, context), its items, notes, last reply.
  const a = chat('A');
  await a.locator('[data-slot="sprint-details"]').click();
  const look = a.locator('[data-slot="sprint-look"]');
  await look.waitFor();
  assert.deepEqual(await look.locator('[data-look]').evaluateAll(xs => xs.map(x => x.dataset.look)), ['Role', 'Folder', 'Branch', 'Changed', 'Review', 'Tokens used', 'Context']);
  assert.deepEqual(await text(look.locator('[data-look="Folder"], [data-look="Branch"], [data-look="Changed"], [data-look="Review"]')),
    ['/w/sprint/builder', 'sprint/s-run/builder · abcdef12', '2 not committed: src/a.ts, src/b.ts', 'Ready: A2 at 12345678 · fix: one more test']);
  assert.deepEqual(await text(look.locator('[data-slot="look-item"]')), ['A1: rings Passed, merged', 'A2: chats Fix asked · 2 fixes']);
  assert.equal(await look.locator('[data-slot="look-notes"]').textContent(), 'did A1\non A2');
  assert.equal(await look.locator('[data-slot="look-reply"]').textContent(), 'A2 is half done.');

  // Do: a text press with no text sends nothing; each press sends its route for this chat and says the answer.
  const said = look.locator('[data-slot="acts-said"]'), box = look.getByRole('textbox', { name: 'Message or note to builder' });
  const press = async (act, want) => { await look.locator(`[data-act="${act}"]`).click(); await said.filter({ hasText: want }).waitFor(); };
  await press('steer', 'Write a message first.');
  assert.deepEqual(await sent('prompt'), []);
  await box.fill('Look at A2 again');
  await press('steer', 'Sent into its running turn.');
  assert.equal(await box.inputValue(), '', 'a sent text leaves the box');
  await box.fill('After this turn');
  await press('queue', 'Sent: it gets it when its running turn ends.');
  await box.fill('FYI: main moved');
  await press('note', 'Noted: it reads it with its next message.');
  await press('stop', 'Stopped its turn.');
  await press('restart', 'Restarted: its turn stopped and it reads its notes next.');
  await press('review', 'Sent: it gets it when its running turn ends.');
  assert.deepEqual(await sent('note'), [{ id: 'A', text: 'FYI: main moved' }]);
  assert.deepEqual(await sent('cancel'), [{ id: 'A', reason: 'sprint-stop' }, { id: 'A', reason: 'sprint-restart' }]);
  const prompts = await sent('prompt');
  assert.deepEqual(prompts.slice(0, 2), [{ id: 'A', placed: true, text: 'Look at A2 again', when: 'steer' }, { id: 'A', placed: true, text: 'After this turn', when: 'queue' }]);
  assert.match(prompts[2].text, /read notes\/builder\.md in the sprint folder first/);
  assert.match(prompts[3].text, /send your work for review now: call ready/);
  assert.deepEqual(prompts.slice(2).map(p => [p.id, p.when]), [['A', 'queue'], ['A', 'queue']]);
  assert.equal(await look.getByRole('button', { name: 'Copy path' }).count(), 1);

  // Model or effort: nothing picked sends nothing; a pick goes as a queued message with the model and the effort.
  await a.locator('[data-slot="sprint-repick-btn"]').click();
  const rp = a.locator('[data-slot="sprint-repick"]'), rsaid = rp.locator('[data-slot="repick-said"]');
  await rp.getByRole('button', { name: 'Send with a message' }).click();
  await rsaid.filter({ hasText: 'Pick another model or effort first.' }).waitFor();
  assert.equal((await sent('prompt')).length, 4);
  await rp.getByRole('button', { name: 'builder model' }).click();
  await page.getByRole('menuitemradio', { name: 'Model C' }).click();
  await rp.getByRole('button', { name: 'builder effort' }).click();
  await page.getByRole('menuitemradio', { name: 'High' }).click();
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT sprint-page-details ' + (await page.screenshot({ fullPage: true })).toString('base64'));
  await rp.getByRole('button', { name: 'Send with a message' }).click();
  await rsaid.filter({ hasText: 'Sent: model-c · high from its next turn.' }).waitFor();
  const moved = (await sent('prompt'))[4];
  assert.deepEqual({ ...moved, text: undefined }, { id: 'A', placed: true, when: 'queue', text: undefined, model: 'model-c', config: { reasoning_effort: 'high' } });
  assert.match(moved.text, /^You now run on model-c · high/);
  // A profile chat runs Claude on the model it started on: effort only.
  await chat('C').locator('[data-slot="sprint-repick-btn"]').click();
  assert.deepEqual([await chat('C').getByRole('button', { name: 'helper model' }).count(), await chat('C').getByRole('button', { name: 'helper effort' }).count()], [0, 1]);

  // A stopped chat: no press that would start it again, only Open chat; no folder, no Copy path.
  await chat('B').locator('[data-slot="sprint-details"]').click();
  const bl = chat('B').locator('[data-slot="sprint-look"]');
  await bl.locator('[data-slot="acts-stopped"]').waitFor();
  assert.deepEqual([await bl.getByRole('textbox').count(), await bl.locator('[data-act]').count(), await bl.getByRole('button', { name: 'Copy path' }).count()], [0, 0, 0]);
  assert.deepEqual(await text(bl.locator('[data-look="Folder"], [data-look="Branch"]')), ['none', 'No folder']);
  // Not reported: its pickers say so, never an empty button.
  await chat('D').locator('[data-slot="sprint-repick-btn"]').click();
  assert.deepEqual(await text(chat('D').getByRole('button', { name: /^tester (model|effort)$/ })), ['Not reported', 'Not reported']);
  await chat('D').locator('[data-slot="sprint-repick-btn"]').click();

  // Clean up worker folders: what it removed and what it kept, with why.
  await sp.getByRole('button', { name: 'Clean up worker folders' }).click();
  await sp.locator('[data-slot="sprint-cleaned"]').filter({ hasText: 'Removed: builder. Kept: helper (unsaved, 2 KB).' }).waitFor();
  assert.deepEqual(await sent('cleanSprint'), [{ lead: 's-run' }]);
  await sp.locator('[data-slot="sprint-cleaned"]').scrollIntoViewIfNeeded();
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT sprint-page-cleaned ' + (await page.screenshot()).toString('base64'));
  await look.locator('[data-slot="sprint-acts"]').scrollIntoViewIfNeeded();
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT sprint-page-acts ' + (await page.screenshot()).toString('base64'));
  // What is open and typed stays across the 5 s re-read.
  await box.fill('half typed');
  const reads = await page.evaluate(() => window.calls.filter(([x]) => x === 'sprintStatus').length);
  await page.waitForFunction((n) => window.calls.filter(([x]) => x === 'sprintStatus').length > n, reads, { timeout: 8000 });
  assert.equal(await box.inputValue(), 'half typed');
  // A narrow window draws the page again: Details and Model or effort open again there, and fit.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
  await a.locator('[data-slot="sprint-details"]').waitFor();
  for (const b of [a.locator('[data-slot="sprint-details"]'), a.locator('[data-slot="sprint-repick-btn"]')]) if (await b.getAttribute('aria-expanded') === 'false') await b.click();
  await look.waitFor();
  await a.locator('[data-slot="sprint-chat"]').scrollIntoViewIfNeeded();
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT sprint-page-details-phone ' + (await page.screenshot()).toString('base64'));
  await look.locator('[data-slot="sprint-acts"]').scrollIntoViewIfNeeded();
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT sprint-page-acts-phone ' + (await page.screenshot()).toString('base64'));
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, 'nothing wider than the phone');
  // Clean up with no answer from P9 says so in words.
  await page.evaluate(() => { window.cleanFails = true; });
  await sp.getByRole('button', { name: 'Clean up worker folders' }).click();
  await sp.locator('[data-slot="sprint-cleaned"]').filter({ hasText: 'Not cleaned: P9 did not answer' }).waitFor();

  // A closed sprint: Details read only, no Do and no Model or effort.
  await page.setViewportSize({ width: 1440, height: 900 });
  await sp.getByRole('button', { name: 'P9 · Event Horizon' }).click();
  await row.nth(1).click();
  await sp.locator('[data-slot="sprint-closed"]').waitFor();
  await chat('A').locator('[data-slot="sprint-details"]').click();
  await chat('A').locator('[data-slot="look-reply"]').waitFor();
  assert.deepEqual([await sp.locator('[data-slot="sprint-acts"]').count(), await sp.locator('[data-slot="sprint-repick-btn"]').count()], [0, 0]);
  assert.deepEqual(await page.evaluate(() => window.switched), [], 'nothing restarts onto the old screen');
  assert.deepEqual(errors, []);
});

test('/next: the project page lists the folder sprints; a review shows the change, No writes nothing, Yes applies exactly what was shown; an applied one its lists', { timeout: 60000 }, async (t) => {
  const server = http.createServer(async (req, res) => {
    let f = path.join(distDir, new URL(req.url, 'http://x').pathname);
    try { if ((await stat(f)).isDirectory()) f = path.join(f, 'index.html'); res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); res.end(await readFile(f)); } catch { res.writeHead(404); res.end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  const at = Date.UTC(2026, 11, 3, 12);
  const project = { id: 'p1', name: 'P9 · Event Horizon', about: 'The app itself', archived: false, work: { kind: 'folder', folder: '/work/notes' }, found: true, agentFiles: [], instructions: 'one', files: [],
    sprints: [{ lead: 'c-wait', title: 'Notes pass', prep: false, started: { at }, closed: { at } }] };
  await page.addInitScript(({ project, LIST, HISTORY }) => {
    window.calls = [];
    let applied = false;
    const record = { 'c-done': { lines: ['2 of 3 files written; 1 left.'], written: ['src/a.ts', 'src/b.ts'], rolledBack: [], left: [{ path: 'big.bin', reason: 'over the size limit' }] } };
    window.p9 = { nextChat: async () => new Promise(() => {}),
      mission: async (action, body) => {
        window.calls.push([action, body]);
        if (action === 'sprintCopies' && window.none) return { status: 200, body: { copies: [] } };
        if (action === 'sprintCopies') return { status: 200, body: { copies: [{ id: 'c-wait', source: '/work/notes', applied }, { id: 'c-done', source: '/work/app', applied: true }] } };
        if (action === 'sprintClose') return body.id === 'c-wait' && !applied ? { status: 404, body: { error: 'not-applied' } } : { status: 200, body: record[body.id] ?? { lines: ['All 2 files written.'], written: ['src/x.ts', 'src/y.ts'], rolledBack: [], left: [] } };
        if (action === 'sprintPreview') return { status: 200, body: { changes: [{ path: 'src/x.ts', status: 'M' }, { path: 'src/y.ts', status: 'A' }], left: [{ path: '.env', reason: 'not copied: a secret' }], shown: 'digest-1' } };
        if (action === 'sprintApply') { applied = true; return { status: 200, body: {} }; }
        return new Promise(() => {});
      },
      chat: async (action, body) => {
        window.calls.push([action, body]);
        if (action === 'list') return { status: 200, body: { conversations: LIST, lists: {} } };
        if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: project.name, folder: '/w' }] } };
        if (action === 'project') return { status: 200, body: { project } };
        if (action === 'agents') return { status: 200, body: { agents: [{ id: 'claude', name: 'Claude', modes: [] }] } };
        if (action === 'newChatDefaults') return { status: 200, body: {} };
        if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: 8 } };
        if (action === 'events' && body.only) return { status: 200, body: { events: HISTORY.filter(e => body.only.includes(e.conversation)), cursor: 8 } };
        return new Promise(() => {});
      } };
  }, { project, LIST, HISTORY });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  await page.getByRole('textbox', { name: 'Message composer' }).waitFor({ timeout: 15000 });
  await page.getByTitle("Open this project's page").click();
  const pj = page.locator('[data-slot="project-page"]'), list = pj.locator('[data-slot="folder-sprints"]'), row = list.locator('[data-slot="folder-sprint"]');
  const review = page.locator('[data-slot="folder-sprint-review"]');
  const sent = (a) => page.evaluate((a) => window.calls.filter(([x]) => x === a).map(([, b]) => b), a);
  const text = async (loc) => (await loc.allInnerTexts()).map(x => x.replace(/\s+/g, ' ').trim());
  // The list beside the sprint rows: every copy on this computer, named by its folder, in the old screen's words.
  await row.first().waitFor();
  assert.match(await list.getByRole('heading').textContent(), /Folder sprints\s*2/);
  assert.deepEqual(await text(row), ['notes Review change', 'app Applied']);
  if (!process.env.GITHUB_ACTIONS) { await list.scrollIntoViewIfNeeded(); console.log('P9_SHOT folder-sprints ' + (await page.screenshot()).toString('base64')); }
  // Not applied: the change to show and what was not copied; No closes and writes nothing.
  await row.first().click();
  await review.locator('[data-slot="copy-ask"]').waitFor();
  assert.equal(await review.getByRole('heading', { name: 'Folder sprint' }).count(), 1);
  assert.deepEqual(await text(review.locator('[data-slot="copy-changes"] code')), ['M src/x.ts', 'A src/y.ts']);
  assert.match(await review.textContent(), /Not copied from your folder\.env: not copied: a secret/);
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT folder-sprint-review ' + (await page.screenshot()).toString('base64'));
  await review.getByRole('button', { name: 'No' }).click();
  await review.waitFor({ state: 'detached' });
  assert.deepEqual(await sent('sprintApply'), [], 'No writes nothing');
  // Yes applies exactly the change shown (its digest), then the review shows what was written and the list says Applied.
  await row.first().click();
  await review.getByRole('button', { name: 'Yes' }).click();
  await review.getByText('All 2 files written.').waitFor();
  assert.deepEqual(await sent('sprintApply'), [{ id: 'c-wait', shown: 'digest-1' }]);
  assert.equal(await review.getByRole('button', { name: 'Yes' }).count(), 0, 'no second yes');
  await page.keyboard.press('Escape');
  await review.waitFor({ state: 'detached' });
  await list.locator('[data-slot="folder-sprint"][data-applied="true"]').nth(1).waitFor();
  assert.deepEqual(await text(row), ['notes Applied', 'app Applied']);
  // Applied: the server's sentence and the three lists, None. where a list is empty, a reason for each path left.
  await row.nth(1).click();
  await review.getByText('2 of 3 files written; 1 left.').waitFor();
  assert.deepEqual(await review.locator('h3').allTextContents(), ['Written', 'Rolled back', 'Left or failed']);
  assert.deepEqual(await text(review.locator('code')), ['src/a.ts', 'src/b.ts', 'big.bin']);
  assert.match(await review.textContent(), /Rolled backNone\.Left or failedbig\.bin: over the size limit/);
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT folder-sprint-applied ' + (await page.screenshot()).toString('base64'));
  // No copies on this computer: the list read again on close leaves the page with no Folder sprints section at all.
  await page.evaluate(() => { window.none = true; });
  const asked = (await sent('sprintCopies')).length;
  await page.keyboard.press('Escape');
  await page.waitForFunction((n) => window.calls.filter(([a]) => a === 'sprintCopies').length > n, asked);
  await list.waitFor({ state: 'detached' });
  assert.doesNotMatch(await pj.textContent(), /Folder sprints|No folder sprints/);
  assert.deepEqual(errors, []);
});

test('/next: Sprint Setup opens here for a sprint not started: a role set, its files edited and marked seen, a torn roles.json read again, the merge switch, Start; then Pause and Resume on its page', { timeout: 90000 }, async (t) => {
  const server = http.createServer(async (req, res) => {
    let f = path.join(distDir, new URL(req.url, 'http://x').pathname);
    try { if ((await stat(f)).isDirectory()) f = path.join(f, 'index.html'); res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); res.end(await readFile(f)); } catch { res.writeHead(404); res.end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  const roles = { roles: [{ key: 'lead', provider: 'claude', model: '', effort: '' }, { key: 'review', provider: 'codex', model: '', effort: '' }, { key: 'builder', provider: '', model: '', effort: '', owns: 'the window' }], kept: 'other fields stay' };
  const hooks = 'a'.repeat(64);
  const project = { id: 'p1', name: 'P9 · Event Horizon', about: 'The app itself', archived: false, work: { kind: 'folder', folder: '/work/app' }, found: true, agentFiles: [], instructions: 'one', files: [],
    sprints: [{ lead: 's-prep', title: 'Docs prep', prep: true, files: [{ name: 'plan.md', text: '# Plan\n', hash: 'h0' }, { name: 'roles.json', text: JSON.stringify(roles, null, 2) + '\n', hash: 'h1' },
      { name: 'hooks.json', text: JSON.stringify({ scripts: [{ name: 'lint', command: 'pnpm lint', point: 'before-merge', blocking: true }] }), hash: hooks },
      { name: 'hooks.log', text: 'lint ran\n', hash: 'l1' }, { name: 'roles/builder.work.md', text: 'Write the docs.\n', hash: 'w1', unseen: 'builder' }] }] };
  const run = { sprint: { id: 's-prep', title: 'Docs prep' }, closed: null, done: { merged: 0, ticked: 0, total: 1 }, running_ms: 60000, phase_now: 0,
    items: [{ id: 'A1', text: 'A1: docs', role: 'builder', ticked: false, phase: 0, review: null }], owner: { total: 0, done: 0, items: [] },
    phases: [{ title: 'Phase 1: docs', total: 1, merged: 0 }], workers: [], scripts: { running: 0, waiting: 0 } };
  await page.addInitScript(({ project, LIST, HISTORY, run }) => {
    window.calls = []; window.switched = []; window.reads = []; window.torn = 0;
    const sp = project.sprints[0], files = () => JSON.parse(JSON.stringify(sp.files));
    // An agent writing a sprint file in P9 meanwhile; torn: the next reads catch roles.json cut short mid-write.
    window.agentWrites = (name, text, by) => { let f = sp.files.find(x => x.name === name); if (!f) sp.files.push(f = { name }); Object.assign(f, { text, hash: 'a' + text.length, ...(by && { unseen: by }) }); };
    window.addRole = (key) => { const f = sp.files.find(x => x.name === 'roles.json'), d = JSON.parse(f.text); d.roles.push({ key }); f.text = JSON.stringify(d); f.hash = 'q' + d.roles.length; };
    window.p9 = { nextChat: async (on) => { window.switched.push([on, localStorage.getItem('p9-open-sprint')]); return new Promise(() => {}) }, chat: async (action, body) => {
      window.calls.push([action, body]);
      if (action === 'list') return { status: 200, body: { conversations: LIST, lists: {} } };
      if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: project.name, folder: '/w' }] } };
      if (action === 'project') { window.reads.push(Date.now()); const p = JSON.parse(JSON.stringify(project));
        if (window.torn > 0) { window.torn--; p.sprints[0].files.find(f => f.name === 'roles.json').text = '{"ro'; }
        return { status: 200, body: { project: p } }; }
      if (action === 'agents') return { status: 200, body: { agents: [{ id: 'claude', name: 'Claude', modes: [{ name: 'default', tier: 1 }] }, { id: 'codex', name: 'Codex', modes: [{ name: 'read-only', tier: 1 }, { name: 'auto', tier: 2 }] }] } };
      if (action === 'newChatDefaults') return { status: 200, body: {} };
      if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: 8 } };
      if (action === 'events' && body.only) return { status: 200, body: { events: HISTORY.filter(e => body.only.includes(e.conversation)), cursor: 8 } };
      if (action === 'sprintFile') { if (window.hold) await window.hold; let f = sp.files.find(x => x.name === body.name); if ((f?.hash ?? '') !== body.hash) return { status: 409, body: { error: 'sprint-file-changed', files: files() } };
        if (!f) sp.files.push(f = { name: body.name }); f.text = body.text; f.hash = 'h' + window.calls.length; delete f.unseen; window.saved = (window.saved || 0) + 1; return { status: 200, body: { files: files() } }; }
      if (action === 'sprintSeen') { if (window.seenRace) { window.seenRace = false; window.agentWrites(body.name, 'Write all the docs.\n', 'builder'); }
        const f = sp.files.find(x => x.name === body.name); if (f?.hash !== body.hash) return { status: 409, body: { error: 'sprint-file-changed', files: files() } }; delete f.unseen; return { status: 200, body: { files: files() } }; }
      if (action === 'standingMerge') { sp.merge = body.on; return { status: 200, body: {} }; }
      if (action === 'startSprint') { sp.prep = false; sp.started = { at: Date.now(), scripts: JSON.parse(sp.files[2].text).scripts }; return { status: 200, body: { chats: [{ key: 'lead', existing: true }, { key: 'review' }, { key: 'builder' }] } }; }
      if (action === 'sprintStatus') return { status: 200, body: { ...run, standing_merge: !!sp.merge, paused: !!sp.paused } };
      if (action === 'pauseSprint') { sp.paused = true; return { status: 200, body: {} }; }
      if (action === 'resumeSprint') { sp.paused = false; return { status: 200, body: {} }; }
      return new Promise(() => {});
    } };
  }, { project, LIST, HISTORY, run });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  await page.getByRole('textbox', { name: 'Message composer' }).waitFor({ timeout: 15000 });
  await page.getByTitle("Open this project's page").click();
  const pj = page.locator('[data-slot="project-page"]'), su = page.locator('[data-slot="sprint-setup"]'), sp = page.locator('[data-slot="sprint-page"]');
  const sent = (a) => page.evaluate((a) => window.calls.filter(([x]) => x === a).map(([, b]) => { const { op, ...rest } = b; return rest; }), a);
  const rolesSent = async () => (await sent('sprintFile')).map(b => JSON.parse(b.text));
  await pj.locator('[data-slot="project-sprint"]').first().click();
  await su.locator('[data-slot="sprint-role"]').first().waitFor();
  assert.deepEqual(await page.evaluate(() => window.switched), [], 'no restart onto the old screen');
  assert.equal(await su.getByRole('heading', { level: 1 }).textContent(), 'Sprint Setup: Docs prep');
  assert.deepEqual(await su.locator('[data-slot="sprint-role"]').evaluateAll(xs => xs.map(x => x.dataset.role)), ['lead', 'review', 'builder']);
  assert.equal(await su.getByRole('button', { name: 'Remove the role lead' }).count(), 0, 'lead and review stay');
  assert.match(await su.locator('[data-slot="setup-scripts"]').innerText(), /Start sprint approves this script\.[\s\S]*lint \(before-merge, blocking\): pnpm lint/);
  assert.equal(await su.locator('[data-slot="sprint-start"]').textContent(), 'Start sprint');
  assert.equal(await su.locator('[data-slot="sprint-pause"]').count(), 0, 'nothing to pause before Start');
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT sprint-setup ' + (await page.screenshot({ fullPage: true })).toString('base64'));
  // A role: the builder runs Codex in its auto mode; roles.json keeps its other fields and the role its owns.
  await su.getByRole('button', { name: 'builder provider' }).click();
  await page.getByRole('menuitemradio', { name: 'Codex', exact: true }).click();
  await page.waitForFunction(() => window.calls.filter(([a]) => a === 'sprintFile').length === 1);
  await su.getByRole('button', { name: 'builder mode', exact: true }).click();
  await page.getByRole('menuitemradio', { name: 'auto', exact: true }).click();
  await page.waitForFunction(() => window.calls.filter(([a]) => a === 'sprintFile').length === 2);
  const [first] = await sent('sprintFile');
  assert.deepEqual({ ...first, text: undefined }, { id: 'p1', lead: 's-prep', name: 'roles.json', hash: 'h1', text: undefined }, 'on the file as read');
  assert.deepEqual((await rolesSent()).at(-1), { ...roles, roles: [roles.roles[0], roles.roles[1], { key: 'builder', provider: 'codex', model: '', effort: '', owns: 'the window', mode: 'auto' }] });
  // A worker's name is checked before anything is written; a good one is added as a row.
  await su.getByRole('textbox', { name: "New worker's name" }).fill('Bad Name');
  await su.getByRole('button', { name: 'Add worker' }).click();
  await su.locator('[data-slot="setup-said"]').filter({ hasText: 'A worker\'s name is 1 to 64' }).waitFor();
  assert.equal((await sent('sprintFile')).length, 2);
  await su.getByRole('textbox', { name: "New worker's name" }).fill('docs');
  await su.getByRole('button', { name: 'Add worker' }).click();
  await su.locator('[data-slot="sprint-role"][data-role="docs"]').waitFor();
  assert.deepEqual((await rolesSent()).at(-1).roles.map(r => r.key), ['lead', 'review', 'builder', 'docs']);
  // One role's Owns saves while another's is being typed: the second box keeps its text and its focus.
  await page.evaluate(() => { window.hold = new Promise(r => { window.release = r }) });
  const saves = await page.evaluate(() => window.saved);
  await su.getByRole('textbox', { name: 'builder owns' }).fill('the window, Settings');
  await su.getByRole('textbox', { name: 'docs owns' }).click();
  await page.keyboard.type('the do');
  await page.evaluate(() => { window.hold = null; window.release() });
  await page.waitForFunction((n) => window.saved === n + 1, saves);
  await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
  await page.keyboard.type('cs');
  assert.equal(await su.getByRole('textbox', { name: 'docs owns' }).inputValue(), 'the docs', 'the box being typed in is not redrawn');
  assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('aria-label')), 'docs owns');
  assert.equal((await rolesSent()).at(-1).roles.find(r => r.key === 'builder').owns, 'the window, Settings');
  // Its files: every one P9 lists (the plan, rules, roles and scripts first), and the one an agent wrote, waiting for Seen.
  const text = async (loc) => (await loc.allInnerTexts()).map(x => x.replace(/\s+/g, ' ').trim());
  const fileRow = (n) => su.locator(`[data-slot="sprint-file"][data-name="${n}"]`);
  await fileRow('roles/docs.work.md').waitFor();
  assert.deepEqual(await su.locator('[data-slot="sprint-file"]').evaluateAll(xs => xs.map(x => x.dataset.name)),
    ['rules.md', 'roles.json', 'hooks.json', 'hooks.log', 'plan.md', ...['builder', 'docs', 'lead', 'review'].flatMap(k => ['instructions', 'rules', 'work'].map(x => `roles/${k}.${x}.md`))]);
  assert.deepEqual(await text(fileRow('rules.md')), ["rules.md sent with every message the lead sends a worker · none yet, P9's defaults are sent"]);
  assert.deepEqual(await text(su.locator('[data-sp-mark]')), ['roles/builder.work.md Written by builder · not seen Seen']);
  assert.equal(await su.getByRole('button', { name: /on the old screen/ }).count(), 0, 'nothing here sends the user to the old screen');
  await fileRow('roles/review.work.md').scrollIntoViewIfNeeded();
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT sprint-setup-files ' + (await page.screenshot()).toString('base64'));
  // A narrow window draws the page again: scroll only once that is done, not into the old copy as it goes.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
  await su.locator('[data-slot="sprint-marks"]').waitFor();
  await su.locator('[data-slot="sprint-marks"]').scrollIntoViewIfNeeded();
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT sprint-setup-phone ' + (await page.screenshot({ fullPage: true })).toString('base64'));
  await page.setViewportSize({ width: 1440, height: 900 });
  // The plan, edited in the Files panel's editor and saved with P9's hash check.
  const ed = page.locator('[data-slot="file-editor"]'), box = ed.locator('[data-slot="file-text"]');
  await fileRow('plan.md').click();
  await box.waitFor();
  assert.equal(await box.inputValue(), '# Plan\n');
  await box.fill('# Plan\nDocs first.\n');
  await box.press('Control+s');
  await ed.getByText('saved', { exact: true }).waitFor();
  assert.deepEqual((await sent('sprintFile')).at(-1), { id: 'p1', lead: 's-prep', name: 'plan.md', text: '# Plan\nDocs first.\n', hash: 'h0' });
  await page.keyboard.press('Escape');
  await ed.waitFor({ state: 'hidden' });
  // rules.md, not written yet: typed and closed unsaved (its row says so); an agent writes it meanwhile, so the save is the
  // editor's changed-in-P9 choice, and Save mine over it goes on the file as it is now.
  await fileRow('rules.md').click();
  await box.waitFor();
  await box.fill('Small PRs.\n');
  await page.keyboard.press('Escape');
  await ed.waitFor({ state: 'hidden' });
  assert.match((await text(fileRow('rules.md')))[0], / · not saved$/);
  await page.evaluate(() => window.agentWrites('rules.md', 'Theirs.\n'));
  await fileRow('rules.md').click();
  await box.waitFor();
  assert.equal(await box.inputValue(), 'Small PRs.\n', 'the draft is kept');
  await box.press('Control+s');
  await ed.locator('[data-slot="file-conflict"]').waitFor();
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT sprint-setup-conflict ' + (await page.screenshot()).toString('base64'));
  await ed.getByRole('button', { name: 'Save mine over it' }).click();
  await ed.getByText('saved', { exact: true }).waitFor();
  assert.deepEqual((await sent('sprintFile')).slice(-2).map(b => [b.name, b.hash, b.text]), [['rules.md', '', 'Small PRs.\n'], ['rules.md', 'a8', 'Small PRs.\n']]);
  await page.keyboard.press('Escape');
  await ed.waitFor({ state: 'hidden' });
  // P9's own log opens read only.
  await fileRow('hooks.log').click();
  await box.waitFor();
  assert.equal(await box.getAttribute('readonly'), '');
  assert.equal(await ed.locator('[data-slot="file-foot"]').getByText('Read-only', { exact: true }).count(), 1);
  await page.keyboard.press('Escape');
  await ed.waitFor({ state: 'hidden' });
  // Seen: refused when the agent wrote the file again after the text this page has, then marked on the text it has now.
  const mark = su.locator('[data-sp-mark]');
  await page.evaluate(() => { window.seenRace = true });
  await mark.getByRole('button', { name: 'Seen' }).click();
  await mark.getByRole('button', { name: 'Changed since: look again' }).click();
  await mark.waitFor({ state: 'detached' });
  assert.deepEqual(await sent('sprintSeen'), [{ sprint: 's-prep', name: 'roles/builder.work.md', hash: 'w1' }, { sprint: 's-prep', name: 'roles/builder.work.md', hash: 'a20' }]);
  // A roles.json read mid-write keeps the rows as they were and is read again every half second, not at the next 5 s read.
  await page.evaluate(() => { window.sawBad = false; new MutationObserver(() => { if (document.querySelector('[data-slot="roles-bad"]')) window.sawBad = true }).observe(document.body, { childList: true, subtree: true }) });
  const before = await page.evaluate(() => { window.addRole('qa'); window.torn = 2; return window.reads.length });
  await su.locator('[data-slot="sprint-role"][data-role="qa"]').waitFor({ timeout: 8000 });
  const reads = await page.evaluate((n) => window.reads.slice(n), before);
  assert.ok(reads.length >= 3 && reads[2] - reads[0] < 2500, 'two torn reads, then the whole one, half a second apart: ' + reads.map(x => x - reads[0]));
  assert.equal(await page.evaluate(() => window.sawBad), false, 'the rows never said roles.json does not read');
  // The user's own save of a roles.json that does not read is not taken for a torn read: the rows say so at once, and
  // the file opens again as saved. A good save brings the rows back.
  await fileRow('roles.json').click();
  await box.waitFor();
  const rolesText = await box.inputValue();
  assert.match(rolesText, /"qa"/);
  await box.fill('{"roles": [');
  await box.press('Control+s');
  await ed.getByText('saved', { exact: true }).waitFor();
  await page.keyboard.press('Escape');
  await ed.waitFor({ state: 'hidden' });
  await su.locator('[data-slot="roles-bad"]').waitFor({ timeout: 1500 });
  await fileRow('roles.json').click();
  await box.waitFor();
  assert.equal(await box.inputValue(), '{"roles": [');
  await box.fill(rolesText);
  await box.press('Control+s');
  await ed.getByText('saved', { exact: true }).waitFor();
  await page.keyboard.press('Escape');
  await su.locator('[data-slot="sprint-role"][data-role="qa"]').waitFor({ timeout: 1500 });
  // The owner's merge switch, then Start: the press carries the hooks.json it showed, and the Sprint page takes its place.
  await su.locator('[data-slot="sprint-merge"]').getByRole('checkbox').click();
  await page.waitForFunction(() => window.calls.some(([a]) => a === 'standingMerge'));
  assert.deepEqual(await sent('standingMerge'), [{ sprint: 's-prep', on: true }]);
  await su.locator('[data-slot="sprint-start"]').click();
  await sp.locator('[data-slot="sprint-done"]').waitFor();
  assert.deepEqual(await sent('startSprint'), [{ sprint: 's-prep', hooks: 'a'.repeat(64) }]);
  assert.deepEqual(await page.evaluate(() => window.switched), [], 'still no restart');
  // Pause and Resume on the running sprint's page, each read back from P9.
  const pause = sp.locator('[data-slot="sprint-pause"]');
  await pause.filter({ hasText: 'Pause sprint' }).waitFor();
  assert.equal(await sp.locator('[data-slot="sprint-merge"]').getByRole('checkbox').getAttribute('aria-checked'), 'true', 'the switch as P9 kept it');
  await pause.click();
  await pause.filter({ hasText: 'Resume sprint' }).waitFor();
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT sprint-paused ' + (await page.screenshot({ fullPage: true })).toString('base64'));
  await pause.click();
  await pause.filter({ hasText: 'Pause sprint' }).waitFor();
  assert.deepEqual(await sent('pauseSprint'), [{ sprint: 's-prep' }]);
  assert.deepEqual(await sent('resumeSprint'), [{ sprint: 's-prep' }]);
  assert.deepEqual(errors, []);
});

test('/next: Sprint scripts opens from a sprint row: approve a waiting script, Allow asks first, save one to the sprint, run an approved one, show one an agent adds', { timeout: 90000 }, async (t) => {
  const server = http.createServer(async (req, res) => {
    let f = path.join(distDir, new URL(req.url, 'http://x').pathname);
    try { if ((await stat(f)).isDirectory()) f = path.join(f, 'index.html'); res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); res.end(await readFile(f)); } catch { res.writeHead(404); res.end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  const at = Date.UTC(2026, 11, 3, 12), lint = { name: 'lint', command: 'pnpm lint', point: 'before-merge', blocking: true }, fmt = { name: 'fmt', command: 'pnpm fmt', point: 'before-ready' };
  const hooks = (rows) => [{ name: 'hooks.json', text: JSON.stringify({ scripts: rows }) }];
  const project = { id: 'p1', name: 'P9 · Event Horizon', about: 'The app itself', archived: false, work: { kind: 'folder', folder: '/work/app' }, found: true, agentFiles: [], instructions: 'one', files: [],
    sprints: [{ lead: 's-run', title: 'Phase 9', prep: false, started: { at, scripts: [lint] }, files: hooks([lint, fmt]) }, { lead: 's-done', title: 'Phase 8', prep: false, started: { at }, closed: { at }, files: [] }] };
  await page.addInitScript(({ project, LIST, HISTORY, lint, fmt }) => {
    window.calls = []; window.libDown = 1; // the window's first read of what stands gets no answer
    const st = { library: [{ name: 'backup', command: '/usr/bin/backup now', point: 'after-close' }], allowed: false, additional: [], waiting: [fmt], hash: 'h1' };
    const points = ['before-start', 'before-new-worker', 'before-merge', 'before-close', 'sprint-start', 'before-ready', 'every'];
    window.p9 = { chat: async (action, body) => {
      window.calls.push([action, body]);
      const sp = project.sprints[0], file = () => JSON.parse(sp.files[0].text).scripts;
      if (action === 'list') return { status: 200, body: { conversations: LIST, lists: {} } };
      if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: project.name, folder: '/w' }] } };
      if (action === 'project') return window.down ? { status: 500, body: {} } : { status: 200, body: { project } };
      if (action === 'scriptLibrary') return window.libDown-- > 0 ? { status: 500, body: {} } : { status: 200, body: { ...st, points, blocking: points.slice(0, 4) } };
      if (action === 'approveScripts') { const got = st.waiting.filter(w => !body.names || body.names.includes(w.name)); st.waiting = st.waiting.filter(w => !got.includes(w)); st.additional.push(...got); st.hash = 'h2'; return { status: 200, body: { approved: got } }; }
      if (action === 'saveScript' && body.sprint) { sp.files[0].text = JSON.stringify({ scripts: [...file(), body.script] }); st.waiting.push(body.script); return { status: 200, body: { pending: true } }; }
      if (action === 'runSprintScript') return { status: 200, body: { exit: 0, ms: 12, line: 'ok' } };
      if (action === 'agents') return { status: 200, body: { agents: [{ id: 'claude', name: 'Claude', modes: [] }] } };
      if (action === 'newChatDefaults') return { status: 200, body: {} };
      if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: 8 } };
      if (action === 'events' && body.only) return { status: 200, body: { events: HISTORY.filter(e => body.only.includes(e.conversation)), cursor: 8 } };
      return new Promise(() => {});
    } };
    // An agent's sprint_script_save in the daemon: hooks.json and what waits change, and no event says so.
    window.agentSaves = (row) => { const sp = project.sprints[0]; sp.files[0].text = JSON.stringify({ scripts: [...JSON.parse(sp.files[0].text).scripts, row] }); st.waiting.push(row); st.hash = 'h3'; };
    window.dropSprint = () => { project.sprints = project.sprints.slice(1); };
  }, { project, LIST, HISTORY, lint, fmt });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  await page.getByRole('textbox', { name: 'Message composer' }).waitFor({ timeout: 15000 });
  await page.getByTitle("Open this project's page").click();
  const pj = page.locator('[data-slot="project-page"]');
  await pj.locator('[data-slot="project-sprint"]').first().waitFor();
  assert.equal(await pj.getByRole('button', { name: 'Sprint scripts' }).count(), 1, 'a closed sprint has no scripts to change');
  await pj.getByRole('button', { name: 'Sprint scripts' }).click();
  const dlg = page.getByRole('dialog', { name: 'Sprint scripts: Phase 9' });
  const rows = (where) => dlg.locator(`[data-slot="script-row"][data-where="${where}"] .font-mono`).allInnerTexts();
  const sent = (a) => page.evaluate((a) => window.calls.filter(([x]) => x === a).map(([, { op, ...b }]) => b), a);
  const said = dlg.locator('[data-slot="scripts-said"]');
  // The first read of what stands gets no answer: it says so (not "gone"), and the next timed read draws the rows and takes the line away.
  await said.filter({ hasText: "This sprint's scripts did not load: P9 did not answer." }).waitFor();
  await dlg.locator('[data-slot="script-row"]').first().waitFor({ timeout: 10000 });
  assert.equal(await said.innerText(), '');
  assert.deepEqual(await rows('approved'), ['lint (before-merge, blocking): pnpm lint']);
  assert.deepEqual(await rows('waiting'), ['fmt (before-ready): pnpm fmt']);
  assert.deepEqual(await rows('sprint'), ['lint (before-merge, blocking): pnpm lint', 'fmt (before-ready): pnpm fmt'], 'hooks.json, in the shared scriptLine words');
  assert.deepEqual(await rows('library'), ['backup (after-close): /usr/bin/backup now']);
  // Approve: the hash it was read with goes back; the row moves to Running.
  await dlg.locator('[data-where="waiting"]').getByRole('button', { name: 'Approve' }).click();
  await said.filter({ hasText: 'Approved: fmt. It runs at its point from now on.' }).waitFor();
  assert.deepEqual(await sent('approveScripts'), [{ sprint: 's-run', hash: 'h1', names: ['fmt'] }]);
  assert.deepEqual(await rows('additional'), ['fmt (before-ready): pnpm fmt']);
  // Allow additional scripts: on is asked first, and Keep off sends nothing.
  await dlg.getByRole('checkbox', { name: 'Allow additional scripts' }).click();
  await dlg.locator('[data-slot="scripts-warn"]').waitFor();
  await dlg.getByRole('button', { name: 'Keep off' }).click();
  assert.equal(await dlg.locator('[data-slot="scripts-warn"]').count(), 0);
  assert.deepEqual(await sent('allowScripts'), [], 'nothing changed without Turn on');
  // A new row: Every shows only at every, Blocking only before a step; it waits for an approval, says the daemon's read.
  assert.equal(await dlg.getByRole('spinbutton', { name: 'Every (minutes)' }).count(), 0);
  await dlg.getByRole('textbox', { name: 'Name' }).fill('smoke');
  await dlg.getByRole('textbox', { name: 'Command' }).fill('pnpm smoke');
  await dlg.getByRole('button', { name: 'When' }).click();
  await page.getByRole('menuitemradio', { name: 'every' }).click();
  await dlg.getByRole('spinbutton', { name: 'Every (minutes)' }).fill('30');
  assert.equal(await dlg.getByRole('checkbox', { name: /Blocking/ }).isDisabled(), true, 'every cannot refuse a step');
  await dlg.getByRole('button', { name: 'Save to sprint' }).click();
  await said.filter({ hasText: 'In this sprint: smoke. It waits under Added after Start until you approve it.' }).waitFor();
  assert.deepEqual(await sent('saveScript'), [{ script: { name: 'smoke', command: 'pnpm smoke', point: 'every', every: 30 }, sprint: 's-run' }]);
  assert.deepEqual((await rows('sprint')).at(-1), 'smoke (repeats every 30 minutes): pnpm smoke', 'the project is read again');
  // Run now: the run's answer in the window.
  await dlg.locator('[data-where="approved"]').getByRole('button', { name: 'Run now' }).click();
  await said.filter({ hasText: 'Ran lint: exit 0 in 12 ms, it said: ok. The run is in hooks.log.' }).waitFor();
  assert.deepEqual(await sent('runSprintScript'), [{ sprint: 's-run', name: 'lint' }]);
  // An agent adds a script while the window is open: it shows with no press, waiting, and Approve sends the new hash.
  await page.evaluate(() => window.agentSaves({ name: 'docs', command: 'pnpm docs', point: 'before-close' }));
  await dlg.locator('[data-where="waiting"]', { hasText: 'docs (before-close): pnpm docs' }).waitFor({ timeout: 10000 });
  await dlg.locator('[data-where="sprint"]', { hasText: 'docs (before-close): pnpm docs' }).waitFor({ timeout: 10000 });
  assert.match(await said.innerText(), /^Ran lint/, 'a read on its own leaves what the last press said');
  await page.evaluate(() => Promise.allSettled(document.getAnimations().map(a => a.finished)));
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT sprint-scripts ' + (await page.screenshot()).toString('base64'));
  await dlg.locator('[data-where="waiting"]', { hasText: 'docs' }).getByRole('button', { name: 'Approve' }).click();
  await said.filter({ hasText: 'Approved: docs.' }).waitFor();
  assert.deepEqual((await sent('approveScripts')).at(-1), { sprint: 's-run', hash: 'h3', names: ['docs'] });
  // A timed read of the project that fails keeps what is drawn.
  const reads = () => page.evaluate(() => window.calls.filter(([x]) => x === 'project').length);
  const before = await reads(); await page.evaluate(() => { window.down = true; });
  await page.waitForFunction((n) => window.calls.filter(([x]) => x === 'project').length > n + 1, before, { timeout: 15000 });
  assert.deepEqual(await rows('sprint'), ['lint (before-merge, blocking): pnpm lint', 'fmt (before-ready): pnpm fmt', 'smoke (repeats every 30 minutes): pnpm smoke', 'docs (before-close): pnpm docs']);
  // The sprint leaves the project while the window is open: the window says so instead of going blank.
  await page.evaluate(() => { window.down = false; window.dropSprint(); });
  await page.locator('[data-slot="scripts-said"]', { hasText: "This sprint's scripts did not load: the sprint is gone." }).waitFor({ timeout: 10000 });
  assert.deepEqual(errors, []);
});

test('/next draws a question as its form, and Submit answer sends what was picked and typed', { timeout: 60000 }, async (t) => {
  // Also: what was picked and typed is still there after a chat switch and back; a number the daemon would refuse is
  // refused under its field with the rule, before anything is sent; the card shows the answer on its way and takes no other;
  // an answer that failed while another chat was open is still there to send again; a one-character field takes one emoji;
  // an answer over the daemon's whole-answer limit is refused on the card.
  const server = http.createServer(async (req, res) => {
    let f = path.join(distDir, new URL(req.url, 'http://x').pathname);
    try { if ((await stat(f)).isDirectory()) f = path.join(f, 'index.html'); res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); res.end(await readFile(f)); } catch { res.writeHead(404); res.end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  const form = { fields: [{ key: 'env', label: 'Where', kind: 'choice', required: true, options: [['prod', 'Production'], ['dev', 'Dev']] },
    { key: 'tags', label: 'Tags', kind: 'multi', required: false, options: [['a', 'Alpha'], ['b', 'Beta']] },
    { key: 'note', label: 'Note', kind: 'text', required: false, hint: 'Anything to add' },
    { key: 'count', label: 'How many', kind: 'integer', required: true, min: 2, max: 4 },
    { key: 'mark', label: 'Mark', kind: 'text', required: false, max: 1 }] };
  const HISTORY = [ev(1, A, 'user', { text: 'Ship it' }), ev(2, A, 'question', { request: 'q1', message: 'Deploy where?', form })];
  await page.addInitScript(({ LIST, HISTORY }) => {
    window.answers = [];
    window.p9 = { chat: async (action, body) => {
      if (action === 'list') return { status: 200, body: { conversations: LIST, lists: {} } };
      if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: 'P9 · Event Horizon', folder: '/w' }] } };
      if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: 8 } };
      if (action === 'events' && body.only) return { status: 200, body: { events: HISTORY.filter(e => body.only.includes(e.conversation)), cursor: 8 } };
      if (action === 'answer') { window.answers.push(body); return new Promise(r => { window.release = r; }); }
      return new Promise(() => {});
    } };
  }, { LIST, HISTORY });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  await page.getByText('Deploy where?', { exact: true }).waitFor({ timeout: 15000 });
  const card = page.locator('[data-slot="question-form"]');
  assert.equal(await card.getByText('Anything to add').count(), 1, 'a field\'s hint is drawn');
  await card.getByRole('button', { name: 'Dev' }).click();
  await card.getByRole('button', { name: 'Beta' }).click();
  await card.getByRole('textbox', { name: 'Note' }).fill('after lunch');
  assert.match(await card.innerText(), /Sending a message declines this question and sends the message instead\./);
  await page.getByText('Old chat', { exact: true }).click();
  await card.waitFor({ state: 'detached' });
  await page.locator('[data-slot="sidebar-thread-card"]', { hasText: 'Deploy check' }).click();
  await card.waitFor();
  assert.equal(await card.getByRole('textbox', { name: 'Note' }).inputValue(), 'after lunch', 'typed text kept across a chat switch');
  assert.equal(await card.getByRole('button', { name: 'Dev' }).getAttribute('aria-pressed'), 'true', 'a pick kept across a chat switch');
  assert.equal(await card.getByText('A whole number, 2 to 4.').count(), 1, 'the rule is shown');
  await card.getByRole('textbox', { name: 'How many' }).fill('5');
  await card.getByRole('button', { name: 'Submit answer' }).click();
  await card.getByText('A whole number, 2 to 4.').nth(1).waitFor();
  assert.equal(await page.evaluate(() => window.answers.length), 0, 'a number out of range is not sent');
  await card.getByRole('textbox', { name: 'How many' }).fill('3');
  await card.getByRole('textbox', { name: 'Note' }).fill('x'.repeat(16400));
  await card.getByRole('button', { name: 'Submit answer' }).click();
  await card.getByText('This answer is too long to send.', { exact: false }).waitFor();
  assert.equal(await page.evaluate(() => window.answers.length), 0, 'an answer over the daemon\'s whole-answer limit is not sent');
  await card.getByRole('textbox', { name: 'Note' }).fill('after lunch');
  await card.getByRole('textbox', { name: 'How many' }).fill('3');
  await card.getByRole('textbox', { name: 'Mark' }).fill('😀');
  await card.getByRole('button', { name: 'Submit answer' }).click();
  await page.waitForFunction(() => window.answers.length === 1);
  await page.getByText('Sending your answer…').waitFor();
  assert.equal(await card.getByRole('button', { name: 'Submit answer' }).isDisabled(), true, 'no second answer while it goes');
  assert.equal(await card.getByRole('textbox', { name: 'Note' }).isDisabled(), true);
  await page.getByText('Old chat', { exact: true }).click();
  await card.waitFor({ state: 'detached' });
  await page.evaluate(() => window.release({ status: 500, body: { error: 'boom' } }));
  await page.locator('[data-slot="sidebar-thread-card"]', { hasText: 'Deploy check' }).click();
  await card.getByRole('button', { name: 'Submit answer' }).and(page.locator(':enabled')).waitFor();
  assert.equal(await card.getByRole('textbox', { name: 'Note' }).inputValue(), 'after lunch', 'a failed answer\'s text is there to send again');
  assert.equal(await card.getByRole('textbox', { name: 'How many' }).inputValue(), '3');
  assert.ok(await card.getByText('At most 1 character.', { exact: true }).isVisible(), 'one, not "1 characters"');
  await card.getByRole('button', { name: 'Submit answer' }).click();
  await page.waitForFunction(() => window.answers.length === 2);
  await page.evaluate(() => window.release({ status: 200, body: {} }));
  const sent = (await page.evaluate(() => window.answers)).map(({ op, ...x }) => x);
  const want = { id: A, request: 'q1', answer: { action: 'accept', content: { env: 'dev', tags: ['b'], note: 'after lunch', count: 3, mark: '😀' } } };
  assert.deepEqual(sent, [want, want], 'the same answer, sent again after it failed');
  assert.deepEqual(errors, []);
});

test('live store: a suffix never takes a label already in use', async (t) => {
  const ask = ev(9, A, 'approval', { request: 'r8', toolCall: { title: 'Run it' }, options: [{ optionId: 'a', name: 'Allow', kind: 'allow_once' }, { optionId: 'b', name: 'Allow', kind: 'allow_once' }, { optionId: 'c', name: 'Allow (2)', kind: 'allow_always' }] });
  const b = bridge({ history: [...HISTORY, ask], act: a => a === 'answer' && { status: 200, body: {} } });
  const store = await opened(b);
  t.after(() => { store.stop(); b.push(); });
  const card = store.getState().chats.find(c => c.id === A).messages.find(m => m.ask);
  assert.equal(new Set(card.ask.options).size, 3, card.ask.options.join(' | '));
  assert.equal(store.answerApproval(A, card.id, card.ask.options[1]), true);
  await waitFor(() => b.calls.some(([act]) => act === 'answer'), 'the answer');
  assert.equal(b.calls.find(([act]) => act === 'answer')[1].answer.optionId, 'b');
});

test('live store: two options with one label answer by the one clicked', async (t) => {
  const ask = ev(9, A, 'approval', { request: 'r8', toolCall: { title: 'Run it' }, options: [{ optionId: 'once', name: 'Allow', kind: 'allow_once' }, { optionId: 'always', name: 'Allow', kind: 'allow_always' }] });
  const b = bridge({ history: [...HISTORY, ask], act: a => a === 'answer' && { status: 200, body: {} } });
  const store = await opened(b);
  t.after(() => { store.stop(); b.push(); });
  const card = store.getState().chats.find(c => c.id === A).messages.find(m => m.ask);
  assert.deepEqual(card.ask.options, ['Allow', 'Allow (2)'], 'told apart on the card');
  assert.equal(store.answerApproval(A, card.id, 'Allow (2)'), true);
  await waitFor(() => b.calls.some(([act]) => act === 'answer'), 'the answer');
  assert.equal(b.calls.find(([act]) => act === 'answer')[1].answer.optionId, 'always');
});

test('live store: a sent picture is read once from the daemon\'s copy and drawn; a missing one stays a tag', async (t) => {
  const h = 'b'.repeat(64), gone = 'c'.repeat(64);
  let stored = false;
  const b = bridge({ act: (a, body) => a === 'image' && (body.hash === h || stored ? { status: 200, body: { mimeType: 'image/png', data: 'iVBO' } } : { status: 404, body: { error: 'not-found' } }) });
  const store = await opened(b);
  t.after(() => { store.stop(); b.push(); });
  assert.equal(store.imageOf(A, h), '', 'nothing yet while it reads');
  await until(store, () => store.imageOf(A, h));
  assert.equal(store.imageOf(A, h), 'data:image/png;base64,iVBO');
  store.imageOf(A, gone);
  await waitFor(() => b.calls.filter(([a]) => a === 'image').length === 2, 'the missing one asked');
  store.imageOf(A, gone); store.imageOf(A, h);
  assert.deepEqual(b.calls.filter(([a]) => a === 'image').map(([, x]) => [x.id, x.hash]), [[A, h], [A, gone]], 'each asked once, with its chat');
  // Review #718 r1b: the same picture sent again (the daemon stores it again) is read again and drawn, without a reload.
  stored = true;
  b.push(ev(40, A, 'user', { text: 'again', images: [{ hash: gone, mimeType: 'image/png' }] }));
  await b.polled(40);
  store.imageOf(A, gone);
  await until(store, () => store.imageOf(A, gone));
  assert.equal(store.imageOf(A, gone), 'data:image/png;base64,iVBO');
});

test('live store: the agent\'s and a tool\'s pictures reach the transcript; a place is read with shot, once', async (t) => {
  let emptyOnce = true;
  const b = bridge({ act: (a, body) => a === 'image' ? (emptyOnce ? (emptyOnce = false, { status: 200, body: {} }) : { status: 200, body: { mimeType: 'image/png', data: 'iVBO' } })
    : a !== 'shot' ? null
    : body.shot === '41/0' ? { status: 200, body: { mimeType: 'image/png', data: 'iVBO' } }
    : body.shot === '41/1' ? { status: 200, body: { mimeType: 'text/html', data: 'PGI+' } }
    : { status: 404, body: { error: 'not-found' } } });
  const store = await opened(b);
  t.after(() => { store.stop(); b.push(); });
  b.push(
    ev(41, A, 'update', { sessionUpdate: 'agent_message_chunk', content: { type: 'image', mimeType: 'image/png', shot: '41/0' }, messageId: 'mp' }),
    ev(42, A, 'update', { sessionUpdate: 'agent_message_chunk', content: { type: 'image', mimeType: 'image/png', shot: '41/1' }, messageId: 'mp' }),
    ev(43, A, 'update', { sessionUpdate: 'tool_call', toolCallId: 'shot1', title: 'Took a screenshot', status: 'completed', content: [{ type: 'content', content: { type: 'image', mimeType: 'image/png', data: 'iVBO' } }] }),
    ev(44, A, 'update', { sessionUpdate: 'agent_message_chunk', content: { type: 'image', mimeType: 'image/png', shot: '44/0' }, messageId: 'mq' }));
  await b.polled(44);
  const msgs = store.getState().chats.find(c => c.id === A).messages;
  assert.deepEqual(msgs.find(m => m.role === 'assistant' && m.images?.includes('shot:41/0')).images, ['shot:41/0', 'shot:41/1'], 'the agent\'s two pictures on its reply');
  assert.deepEqual(msgs.find(m => m.role === 'steps' && m.steps?.some(x => x.id === 'shot1')).images, ['data:image/png;base64,iVBO'], 'the tool\'s under its steps');
  assert.equal(store.imageOf(A, 'data:image/png;base64,iVBO'), 'data:image/png;base64,iVBO', 'a data: picture is drawn as it is, nothing asked');
  assert.equal(store.imageOf(A, 'shot:41/0'), '', 'nothing yet while it reads');
  await until(store, () => store.imageOf(A, 'shot:41/0'));
  assert.equal(store.imageOf(A, 'shot:41/0'), 'data:image/png;base64,iVBO');
  store.imageOf(A, 'shot:41/1'); store.imageOf(A, 'shot:44/0');
  await waitFor(() => b.calls.filter(([a]) => a === 'shot').length === 3, 'the other two asked');
  await new Promise(r => setTimeout(r, 1100)); // past the first retry wait: a gone place and data that is not a picture are not asked again
  store.imageOf(A, 'shot:41/0'); store.imageOf(A, 'shot:41/1'); store.imageOf(A, 'shot:44/0');
  assert.equal(store.imageOf(A, 'shot:41/1'), '', 'data that is not a picture stays a tag');
  assert.equal(store.imageOf(A, 'shot:44/0'), '', 'a gone place stays a tag');
  assert.deepEqual(b.calls.filter(([a]) => a === 'shot').map(([, x]) => [x.id, x.shot]), [[A, '41/0'], [A, '41/1'], [A, '44/0']], 'each asked once, with its chat');
  assert.equal(b.calls.filter(([a]) => a === 'image').length, 0, 'never as a sent picture');
  // Drawing another chat lets A's pictures go (a gone one stays known); drawn again, A's is read again.
  const h = 'e'.repeat(64);
  assert.equal(store.imageOf(B, h), '', 'B drawn');
  await waitFor(() => b.calls.some(([a]) => a === 'image'), 'B\'s picture asked');
  // A sent picture answered with no data (a body cut off) is asked again, not taken as gone.
  await until(store, () => store.imageOf(B, h));
  assert.equal(store.imageOf(B, h), 'data:image/png;base64,iVBO');
  assert.equal(store.imageOf(A, 'shot:41/0'), '', 'A\'s picture was let go');
  await until(store, () => store.imageOf(A, 'shot:41/0'));
  assert.equal(b.calls.filter(([a, x]) => a === 'shot' && x.shot === '41/0').length, 2, 'read again once');
  assert.equal(b.calls.filter(([a, x]) => a === 'shot' && x.shot === '44/0').length, 1, 'a gone place is not asked again');
});

test('live store: an artifact block in a reply is cut out as an artifact, and the Artifacts panel row can open it', async (t) => {
  const b = bridge();
  const store = await opened(b);
  t.after(() => { store.stop(); b.push(); });
  b.push(
    ev(51, A, 'update', { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Here it is:\n```html artifact Demo page\n<b>hi</b>' }, messageId: 'ma' }),
    ev(52, A, 'update', { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '\n```\nDone.' }, messageId: 'ma' }),
    ev(53, A, 'user', { text: 'Again' }),
    ev(54, A, 'update', { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Plain words, and `artifact` in code.' }, messageId: 'mb' }),
    ev(55, A, 'user', { text: 'Once more' }),
    ev(56, A, 'update', { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Windows lines:\r\n```svg artifact full\r\n<svg/>\r\n```\r\n' }, messageId: 'mc' }));
  await b.polled(56);
  const said = store.getState().chats.find(c => c.id === A).messages.filter(m => m.role === 'assistant');
  const demo = { kind: 'html', lang: 'html', mode: 'panel', title: 'Demo page', src: '<b>hi</b>' };
  assert.deepEqual(said.find(m => m.text.startsWith('Here')).parts, [{ text: 'Here it is:' }, { artifact: demo }, { text: 'Done.' }], 'the words around it stay, in order');
  assert.equal(said.find(m => m.text.startsWith('Plain')).parts, undefined, 'a reply with no block is drawn as its text');
  assert.deepEqual(said.find(m => m.text.startsWith('Windows')).parts, [{ text: 'Windows lines:' }, { artifact: { kind: 'svg', lang: 'svg', mode: 'full', title: 'SVG', src: '<svg/>' } }], 'a block with Windows line ends is still found');
  const rows = store.getState().artifacts;
  assert.deepEqual(rows.map(r => r.title), ['Demo page', 'SVG']);
  assert.deepEqual(rows[0].open, demo, 'the panel row carries what opens it');
});

// Review #718 r1c: a missing picture's late 404 does not undo the same picture sent again meanwhile.
test('live store: a picture sent again while its old read is on its way is read again and drawn', async (t) => {
  const h = 'd'.repeat(64);
  let release = null, n = 0;
  const b = bridge({ act: async (a) => {
    if (a !== 'image') return null;
    if (++n === 1) { await new Promise(r => { release = r; }); return { status: 404, body: { error: 'not-found' } }; }
    return { status: 200, body: { mimeType: 'image/png', data: 'iVBO' } };
  } });
  const store = await opened(b);
  t.after(() => { store.stop(); b.push(); });
  assert.equal(store.imageOf(A, h), '');
  await waitFor(() => release, 'the first read asked');
  b.push(ev(40, A, 'user', { text: 'again', images: [{ hash: h, mimeType: 'image/png' }] }));
  await b.polled(40);
  release();
  await new Promise(r => setTimeout(r, 20));
  store.imageOf(A, h);
  await until(store, () => store.imageOf(A, h));
  assert.equal(store.imageOf(A, h), 'data:image/png;base64,iVBO');
});

// Review #718 r1: a picture whose read failed (P9 briefly not reached) is asked again and drawn, with no other event.
test('live store: a sent picture whose read failed is read again and drawn', async (t) => {
  const h = 'd'.repeat(64);
  // Twice: one read is one request and its own retry (liveCall), both failing, then P9 answers again.
  let fails = 2;
  const b = bridge({ act: (a) => a === 'image' && (fails-- > 0 ? { status: 503, body: { error: 'daemon-unavailable' } } : { status: 200, body: { mimeType: 'image/png', data: 'iVBO' } }) });
  const store = await opened(b);
  t.after(() => { store.stop(); b.push(); });
  assert.equal(store.imageOf(A, h), '');
  await until(store, () => store.imageOf(A, h));
  assert.equal(store.imageOf(A, h), 'data:image/png;base64,iVBO');
  assert.equal(b.calls.filter(([a]) => a === 'image').length, 3, 'read once more after its wait');
});

test('toMessages: asks, attachments and ages', () => {
  const m = toMessages({ id: 'x', agent: 'codex', events: [
    { t: 'user', text: 'see', files: [{ name: 'a.txt' }], images: ['data:'] },
    { t: 'thought', text: 'hmm' },
    { t: 'approval', title: 'Edit server.ts', options: [['y', 'Allow'], ['n', 'Reject']] },
  ] });
  assert.deepEqual(m[0].attached, ['a.txt', 'picture 1']);
  const sent = toMessages({ id: 'x', agent: 'codex', events: [{ t: 'user', text: 'pic', images: [{ hash: 'a'.repeat(64), mimeType: 'image/png' }] }] });
  assert.deepEqual([sent[0].images, sent[0].attached], [['a'.repeat(64)], undefined], 'a kept picture is drawn by its hash, not named');
  assert.deepEqual(m.map(x => x.role === 'steps' ? x.steps.map(y => y.label) : x.ask?.question ?? x.text), ['see', ['Thinking'], 'Edit server.ts'], 'a thought is a Thinking row between the message and the ask');
  assert.deepEqual(m[2].ask, { question: 'Edit server.ts', options: ['Allow', 'Reject'] });
  assert.equal(m[2].author, 'Codex');
  const now = T0;
  assert.deepEqual([ago(now, now), ago(now - 5 * 60000, now), ago(now - 3 * 3600000, now), ago(now - 2 * 86400000, now)], ['now', '5m', '3h', '2d']);
});

const root = fileURLToPath(new URL('../', import.meta.url));
const distDir = path.join(root, 'apps/web/dist');
const MIME = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.woff': 'font/woff' };

// The model menu reads the live lists (model-lists.mjs, shared with the old screen): the chat's agent's models and effort,
// a pick waiting on the chat until its next send carries it, and the old screen's notes for a list loading, failed, or no
// longer offering the chat's model. The kept lists are this test file's one copy, so each report here is newer (at).
test('live store: the model menu shows the agent\'s live models and effort, and a pick goes with the next send', async (t) => {
  const o = (...v) => v.map(x => ({ value: x, name: x[0].toUpperCase() + x.slice(1) }));
  const effort = (current) => ({ id: 'effort', name: 'Effort', category: 'thought_level', current, options: o('low', 'high') });
  let reads = 0, state = 'loading';
  const lists = () => ({ claude: { state: ++reads > 1 ? state : 'loading', at: 100 + reads, model: { current: 'deep', options: o('deep', 'quick') }, pickers: [effort('high')] } });
  const b = bridge({ lists, act: a => a === 'agents' ? { status: 200, body: { agents: [{ id: 'claude', name: 'Claude Code', short: 'Claude' }, { id: 'codex', name: 'Codex' }] } } : a === 'prompt' && { status: 202, body: {} } });
  const store = await opened(b);
  t.after(() => { store.stop(); b.push(); });
  let s = store.getState();
  assert.deepEqual(s.models.map(m => [m.id, m.name, m.agentId, m.shortcut]), [['deep', 'Deep', 'claude', ''], ['quick', 'Quick', 'claude', '']], 'the chat agent\'s models, nothing fake');
  assert.deepEqual(s.agents.map(a => a.id), ['claude'], 'only the chat\'s own agent (changing agent is its own row)');
  // The chat has not reported what it is on: the agent's choices are offered, none is named as its own.
  assert.deepEqual([s.modelConfig.modelId, s.modelConfig.effort, s.modelMenu.efforts.map(e => e.label), s.modelMenu.speeds, s.modelMenu.permission], ['', '', ['Low', 'High'], [], false]);
  assert.equal(s.modelMenu.note, "Reading Claude's models…", 'a list still loading says so');
  state = 'ok';
  s = await until(store, s => s.modelMenu.note === '');
  assert.ok(b.calls.filter(([a]) => a === 'list').length >= 2, 'the list was asked again while it loaded');
  // The chat reports its own lists; a pick is kept on it and shown as pending until the chat reports it.
  b.push(ev(9, A, 'config', { model: { current: 'deep', options: o('deep', 'quick') }, pickers: [effort('high')] }));
  await b.polled(9);
  assert.deepEqual([store.getState().modelConfig.modelId, store.getState().modelConfig.effort], ['deep', 'high'], 'its own report names them');
  store.setModelConfig({ modelId: 'quick', effort: 'low' });
  store.setModelConfig({ modelId: 'unlisted' });
  s = store.getState();
  assert.deepEqual([s.modelConfig.modelId, s.modelConfig.effort], ['quick', 'low'], 'a model the agent does not list is not picked');
  assert.equal(s.modelMenu.note, 'Quick, Low pending: it applies with your next message.');
  assert.equal(await store.sendMessage(A, 'Go'), null);
  const [sent] = sends(b);
  assert.deepEqual([sent.model, sent.config], ['quick', { effort: 'low' }], 'the picks go with the send');
  b.push(ev(10, A, 'config', { model: { current: 'quick', options: o('deep', 'quick') }, pickers: [effort('low')] }));
  s = await until(store, s => s.modelMenu.note === '');
  assert.deepEqual([s.modelConfig.modelId, s.modelConfig.effort], ['quick', 'low'], 'reported: the chat is on them, nothing pending');
  await store.sendMessage(A, 'Again');
  assert.deepEqual([sends(b)[1].model, sends(b)[1].config], [undefined, undefined], 'a pick the chat took is not sent again');
  // Picking what the chat is on clears a pick; a model it no longer lists is named.
  store.setModelConfig({ modelId: 'deep' }); store.setModelConfig({ modelId: 'quick' });
  assert.equal(store.getState().modelMenu.note, '');
  b.push(ev(11, A, 'config', { model: { current: 'quick', options: o('deep') } }));
  s = await until(store, s => s.modelMenu.note.includes('no longer lists'));
  assert.equal(s.modelMenu.note, 'This chat was on Quick, which Claude no longer lists. Pick one of these.');
  // A star is kept for that agent's model.
  store.toggleFavoriteModel('deep');
  assert.deepEqual(store.getState().models.map(m => m.favorite), [true]);
});

test('live store: the model menu reads every agent\'s list, keeps a profile chat on its model, a pick survives a slow history, and only the chat\'s own report ends a pick', async (t) => {
  const o = (...v) => v.map(x => ({ value: x, name: x[0].toUpperCase() + x.slice(1) }));
  const effort = (current) => ({ id: 'effort', name: 'Effort', category: 'thought_level', current, options: o('low', 'high') });
  const F = 'chat-f', D = 'chat-d', E = 'chat-e';
  const list = [
    { id: F, provider: 'claude', title: 'Slow one', folder: '/w', created: T0, used: T0 + 9000, state: 'idle' },
    { id: D, provider: 'third', title: 'Third agent', folder: '/w', created: T0, used: T0 + 5000, state: 'idle' },
    { id: E, provider: 'claude', title: 'Profile chat', folder: '/w', created: T0, used: T0 + 4000, state: 'idle', profile: { id: 'pr1', name: 'Lab', model: 'lab-1' } },
  ];
  // The kept lists are shared with the tests before this one: these are newer than any of theirs.
  const lists = () => ({ claude: { state: 'ok', at: 9e12, model: { current: 'quick', options: o('deep', 'quick') }, pickers: [effort('high')] },
    third: { state: 'ok', at: 9e12, model: { current: 'tone', options: o('tone', 'ttwo') }, pickers: [] } });
  // The chat was on deep, then moved to quick; its history is held while a pick is made.
  const history = [ev(1, F, 'config', { model: { current: 'deep', options: o('deep', 'quick') }, pickers: [effort('high')] }),
    ev(2, F, 'config', { model: { current: 'quick', options: o('deep', 'quick') }, pickers: [effort('high')] }), ev(3, F, 'user', { text: 'Hi' })];
  let release; const slow = new Promise(r => { release = r; });
  const b = bridge({ list, lists, history, slowHistory: slow, act: a => a === 'agents' ? { status: 200, body: { agents: [{ id: 'claude', name: 'Claude' }, { id: 'third', name: 'Third' }] } } : a === 'prompt' && { status: 202, body: {} } });
  const store = createLiveStore(createSeededFakeStore(), b.bridge, 5000).start();
  t.after(() => { store.stop(); release(); b.push(); });
  await until(store, s => s.activeChatId === F && mine(s).length === 2);
  store.setModelConfig({ modelId: 'deep' });
  release();
  let s = await until(store, s => s.chats.find(c => c.id === F)?.messages.length);
  assert.equal(s.modelMenu.note, 'Deep pending: it applies with your next message.', 'an old report in the history does not clear a pick made since');
  // A setting the chat stops offering is dropped from the menu and from the send.
  store.setModelConfig({ effort: 'low' });
  b.push(ev(9, F, 'config', { model: { current: 'quick', options: o('deep', 'quick') }, pickers: [] }));
  s = await until(store, s => s.modelMenu.efforts.length === 0);
  assert.equal(await store.sendMessage(F, 'Go'), null);
  assert.deepEqual([sends(b)[0].model, sends(b)[0].config], ['deep', undefined], 'the pick goes; the setting no longer offered does not');
  // The dropped setting is gone for good: the picker coming back does not bring the old choice with it.
  b.push(ev(10, F, 'config', { model: { current: 'quick', options: o('deep', 'quick') }, pickers: [effort('high')] }));
  s = await until(store, s => s.modelMenu.efforts.length === 2);
  assert.deepEqual([s.modelConfig.effort, s.modelMenu.note], ['high', 'Deep pending: it applies with your next message.']);
  await store.sendMessage(F, 'Again');
  assert.deepEqual([sends(b)[1].model, sends(b)[1].config], ['deep', undefined], 'no effort goes the chat was not given again');
  // An agent outside Claude and Codex: its list from the list reply, picked before its first message; its current model is no pick.
  store.selectChat(D);
  s = await until(store, s => s.activeChatId === D && s.agents[0]?.name === 'Third' && s.chats.find(c => c.id === D).loading === false);
  assert.deepEqual(mine(s).map(m => m.id), ['tone', 'ttwo']);
  // A chat that has not reported starts on the agent's default, not on what the list last reported: picking that one is a pick.
  store.setModelConfig({ modelId: 'tone' });
  assert.equal(store.getState().modelMenu.note, 'Tone pending: it applies with your next message.');
  assert.equal(await store.sendMessage(D, 'First'), null);
  assert.equal(sends(b).at(-1).model, 'tone', 'the first message carries the model picked for it');
  // A profile chat offers only its own model, by the profile's name; another agent's model is not taken.
  store.selectChat(E);
  s = await until(store, s => s.activeChatId === E);
  assert.deepEqual([mine(s).map(m => m.id), s.modelConfig.modelId, s.agents[0].name], [['lab-1'], 'lab-1', 'Lab']);
  store.setModelConfig({ modelId: 'deep' });
  assert.equal(store.getState().modelConfig.modelId, 'lab-1');
});

test('live store: an unsent chat names no model it is not on, a setting gone after a slow history stays gone, a queued pick is sent, and a pick shows while the list is read', async (t) => {
  const o = (...v) => v.map(x => ({ value: x, name: x[0].toUpperCase() + x.slice(1) }));
  const effort = (current) => ({ id: 'effort', name: 'Effort', category: 'thought_level', current, options: o('low', 'high') });
  const H = 'chat-h', U = 'chat-u', W = 'chat-w', L = 'chat-l';
  const list = [
    { id: H, provider: 'claude', title: 'Slow two', folder: '/w', created: T0, used: T0 + 9000, state: 'idle' },
    { id: U, provider: 'claude', title: 'Unsent', folder: '/w', created: T0, used: T0 + 6000, state: 'idle' },
    { id: W, provider: 'claude', title: 'Running', folder: '/w', created: T0, used: T0 + 5000, state: 'turn' },
    { id: L, provider: 'fifth', title: 'Reading list', folder: '/w', created: T0, used: T0 + 4000, state: 'idle' },
  ];
  // Another chat last reported deep with an effort picker: that is what can be picked, not what these chats are on.
  const lists = () => ({ claude: { state: 'ok', at: 9e12, model: { current: 'deep', options: o('deep', 'quick') }, pickers: [effort('high')] },
    fifth: { state: 'loading', at: 9e12, model: { current: 'fone', options: o('fone', 'ftwo') }, pickers: [] } });
  const cfg = (c, conv, pickers) => ev(c, conv, 'config', { model: { current: 'quick', options: o('deep', 'quick') }, pickers });
  // H's history ends on a report with no effort and its turn ended; W's on quick, still working.
  const history = [cfg(1, H, [effort('high')]), cfg(2, H, []), ev(3, H, 'user', { text: 'Hi' }), cfg(4, W, []), ev(5, W, 'user', { text: 'Run' }), ev(6, H, 'turn-end', { stopReason: 'end_turn' })];
  let release; const slow = new Promise(r => { release = r; });
  let refuse = false, hold = null;
  const b = bridge({ list, lists, history, slowHistory: slow, act: a => a === 'agents' ? { status: 200, body: { agents: [{ id: 'claude', name: 'Claude' }, { id: 'fifth', name: 'Fifth' }] } }
    : a === 'prompt' && (refuse ? (refuse = false, { status: 413, body: { error: 'too-long' } }) : hold ? hold.then(() => ({ status: 202, body: {} })) : { status: 202, body: {} }) });
  const store = createLiveStore(createSeededFakeStore(), b.bridge, 5000).start();
  t.after(() => { store.stop(); release(); b.push(); });
  await until(store, s => s.activeChatId === H && s.modelMenu.efforts.length === 2);
  // Low is picked from the agent's list while the history is held; the history's last report offers no effort.
  store.setModelConfig({ effort: 'low' });
  release();
  let s = await until(store, s => s.chats.find(c => c.id === H)?.messages.length && s.modelMenu.efforts.length === 0);
  assert.equal(s.modelConfig.effort, '');
  const gone = 'No longer offered: low. Your next message goes without it; pick again.';
  assert.equal(s.modelMenu.note, gone, 'the effort the chat\'s own report ended is said');
  b.push(ev(10, H, 'config', { model: { current: 'quick', options: o('deep', 'quick') }, pickers: [effort('high')] }));
  s = await until(store, s => s.modelMenu.efforts.length === 2);
  assert.deepEqual([s.modelConfig.effort, s.modelMenu.note], ['high', gone], 'the effort the history ended was not picked again, and is still said');
  assert.equal(await store.sendMessage(H, 'Go'), null);
  assert.equal(sends(b)[0].config, undefined, 'no Low goes with it');
  assert.equal(store.getState().modelMenu.note, '', 'the send ends the notice');
  // A live report that drops a pending effort says so too.
  store.setModelConfig({ effort: 'low' });
  b.push(ev(11, H, 'config', { model: { current: 'quick', options: o('deep', 'quick') }, pickers: [] }));
  s = await until(store, s => s.modelMenu.efforts.length === 0);
  assert.equal(s.modelMenu.note, gone);
  // Picking a model, even the one the chat is on, does not end the effort's notice; only an effort pick or the send does.
  store.setModelConfig({ modelId: 'quick' });
  assert.equal(store.getState().modelMenu.note, gone);
  store.setModelConfig({ modelId: 'deep' });
  assert.equal(store.getState().modelMenu.note, gone + ' Deep pending: it applies with your next message.');
  store.setModelConfig({ modelId: 'quick' });
  // The chat on a model no list offers while an effort is pending: both are said, and the effort goes with the send.
  b.push(ev(12, H, 'config', { model: { current: 'old', options: o('deep', 'quick') }, pickers: [effort('high')] }));
  s = await until(store, s => s.modelMenu.efforts.length === 2);
  store.setModelConfig({ effort: 'low' });
  s = store.getState();
  assert.match(s.modelMenu.note, /^This chat was on .+, which Claude no longer lists\. Pick one of these\. Low pending: it applies with your next message\.$/);
  assert.equal(await store.sendMessage(H, 'Again'), null);
  assert.deepEqual(sends(b).at(-1).config, { effort: 'low' });
  // An unsent chat: the agent's models are offered, none is named as the one it is on.
  store.selectChat(U);
  s = await until(store, s => s.activeChatId === U && s.chats.find(c => c.id === U).loading === false);
  assert.deepEqual([mine(s).map(m => m.id), s.modelConfig.modelId, s.modelConfig.effort], [['deep', 'quick'], '', '']);
  store.setModelConfig({ modelId: 'deep' });
  assert.equal(store.getState().modelConfig.modelId, 'deep');
  // A running chat: a pick made while it works goes with the queued message.
  store.selectChat(W);
  s = await until(store, s => s.activeChatId === W && s.chats.find(c => c.id === W).loading === false);
  store.setModelConfig({ modelId: 'deep' });
  assert.equal(await store.sendMessage(W, 'one'), null);
  assert.deepEqual(sends(b).slice(-1).map(x => [x.text, x.model, x.when]), [['one', 'deep', 'queue']]);
  // Then the model it is on, for the next queued message: a report from the running turn that changes only its effort
  // does not end that pick, so the message cannot run on the deep one queued before it.
  store.setModelConfig({ modelId: 'quick' });
  b.push(ev(13, W, 'config', { model: { current: 'quick', options: o('deep', 'quick') }, pickers: [effort('low')] }));
  await until(store, s => s.modelMenu.efforts.length === 2);
  assert.equal(await store.sendMessage(W, 'two'), null);
  assert.deepEqual(sends(b).slice(-1).map(x => [x.text, x.model, x.when]), [['two', 'quick', 'queue']]);
  // Once a send took it, the chat's report of that model ends the pick: the next message goes without one.
  b.push(ev(14, W, 'config', { model: { current: 'quick', options: o('deep', 'quick') }, pickers: [effort('low')] }));
  await until(store, s => s.modelConfig.modelId === 'quick' && s.modelMenu.note === '');
  assert.equal(await store.sendMessage(W, 'three'), null);
  assert.equal(sends(b).at(-1).model, undefined);
  // A message for deep is held; quick, the model the chat is on, is picked for the next one. The turn's end does not end
  // that pick, as the held message switches the chat to deep before the next send.
  store.setModelConfig({ modelId: 'deep' });
  assert.equal(await store.sendMessage(W, 'four'), null);
  assert.equal(sends(b).at(-1).model, 'deep');
  b.push(ev(15, W, 'held', { id: 'h4', text: 'four', when: 'queue' }));
  store.setModelConfig({ modelId: 'quick' });
  b.push(ev(16, W, 'turn-end', { stopReason: 'end_turn' }));
  await until(store, s => s.chats.find(c => c.id === W).state === 'idle');
  b.push(ev(17, W, 'user', { text: 'four', held: ['h4'] }), ev(18, W, 'config', { model: { current: 'deep', options: o('deep', 'quick') }, pickers: [effort('low')] }));
  await until(store, s => s.chats.find(c => c.id === W).state === 'running');
  assert.equal(await store.sendMessage(W, 'five'), null);
  assert.deepEqual(sends(b).slice(-1).map(x => [x.text, x.model]), [['five', 'quick']], 'the pick outlived the turn that ended with a message held');
  // A refused send keeps its pick: deep, which the chat is on, is picked, the send is refused, a report of deep comes, and the retry still carries deep.
  b.push(ev(19, W, 'held', { id: 'h6', text: 'five', when: 'queue' }));
  store.setModelConfig({ modelId: 'deep' });
  refuse = true;
  assert.notEqual(await store.sendMessage(W, 'six'), null);
  b.push(ev(20, W, 'config', { model: { current: 'deep', options: o('deep', 'quick') }, pickers: [effort('high')] }));
  await until(store, s => s.modelConfig.effort === 'high');
  assert.equal(await store.sendMessage(W, 'six'), null);
  assert.deepEqual(sends(b).slice(-1).map(x => [x.text, x.model]), [['six', 'deep']], 'the refused send did not use up the pick');
  // Only the latest send's record ends a pick: while a send for quick awaits its answer, deep (accepted earlier and
  // reported) is picked again, and the next report of deep does not end it.
  b.push(ev(21, W, 'config', { model: { current: 'deep', options: o('deep', 'quick') }, pickers: [effort('high')] }));
  store.setModelConfig({ modelId: 'quick' });
  let go; hold = new Promise(r => { go = r; });
  t.after(() => go());
  const seven = store.sendMessage(W, 'seven');
  store.setModelConfig({ modelId: 'deep' });
  b.push(ev(22, W, 'config', { model: { current: 'deep', options: o('deep', 'quick') }, pickers: [effort('low')] }));
  await until(store, s => s.modelConfig.effort === 'low');
  hold = null; go();
  assert.equal(await seven, null);
  assert.equal(await store.sendMessage(W, 'eight'), null);
  assert.deepEqual(sends(b).slice(-2).map(x => [x.text, x.model]), [['seven', 'quick'], ['eight', 'deep']], 'an older send\'s record did not end the fresh pick');
  // While the agent's list is read, a pick still says it is pending.
  store.selectChat(L);
  s = await until(store, s => s.activeChatId === L && mine(s).length === 2);
  store.setModelConfig({ modelId: 'ftwo' });
  assert.equal(store.getState().modelMenu.note, "Reading Fifth's models… Ftwo pending: it applies with your next message.");
});

test('live store: an agent\'s list is drawn as it comes while another still loads, and every pick its newer list drops is said and not sent', async (t) => {
  const o = (...v) => v.map(x => ({ value: x, name: x[0].toUpperCase() + x.slice(1) }));
  const effort = { id: 'effort', name: 'Effort', category: 'thought_level', current: 'high', options: o('low', 'high') };
  const X = 'chat-x', Y = 'chat-y';
  const list = [{ id: X, provider: 'sixth', title: 'Sixth chat', folder: '/w', created: T0, used: T0 + 9000, state: 'idle' },
    { id: Y, provider: 'sixth', title: 'Sixth reported', folder: '/w', created: T0, used: T0 + 8000, state: 'idle' }];
  // Y reported sa; Sixth's list finishes on the third read with neither sa, sb nor its effort picker. Seventh's keeps
  // loading, so the reads go on.
  const history = [ev(1, Y, 'config', { model: { current: 'sa', options: o('sa', 'sb') }, pickers: [] })];
  let reads = 0;
  const lists = () => (++reads, { sixth: reads < 3 ? { state: 'loading', at: 9.5e12 + reads, model: { current: 'sa', options: o('sa', 'sb') }, pickers: [effort] }
    : { state: 'ok', at: 9.5e12 + reads, model: { current: 'sc', options: o('sc', 'sd') }, pickers: [] },
    seventh: { state: 'loading', at: 9.5e12 + reads, model: { current: 'z', options: o('z') }, pickers: [] } });
  const b = bridge({ list, lists, history, act: a => a === 'agents' ? { status: 200, body: { agents: [{ id: 'sixth', name: 'Sixth' }, { id: 'seventh', name: 'Seventh' }] } } : a === 'prompt' && { status: 202, body: {} } });
  const store = createLiveStore(createSeededFakeStore(), b.bridge, 5000).start();
  t.after(() => { store.stop(); b.push(); });
  await until(store, s => s.activeChatId === X && s.chats.find(c => c.id === X).loading === false && mine(s).length === 2 && s.agents[0]?.name === 'Sixth');
  store.setModelConfig({ modelId: 'sb', effort: 'low' });
  assert.equal(store.getState().modelMenu.note, "Reading Sixth's models… Sb, Low pending: it applies with your next message.");
  store.selectChat(Y);
  await until(store, s => s.activeChatId === Y && s.chats.find(c => c.id === Y).loading === false && s.modelConfig.modelId === 'sa');
  store.setModelConfig({ modelId: 'sb' });
  let s = await until(store, s => s.models.some(m => m.id === 'sc'));
  assert.equal(s.modelMenu.note, 'This chat was on Sa, which Sixth no longer lists. Pick one of these. No longer offered: sb. Your next message goes without it; pick again.',
    'its own model gone and the pick gone are both said');
  assert.ok(s.models.every(m => m.shortcut === ''), 'no shortcut is printed that nothing answers');
  assert.equal(await store.sendMessage(Y, 'Go'), null);
  assert.equal(sends(b).at(-1).model, undefined, 'the dropped pick is not sent');
  assert.equal(store.getState().modelMenu.note, 'This chat was on Sa, which Sixth no longer lists. Pick one of these.', 'the lost pick ended with the send');
  store.selectChat(X);
  s = await until(store, s => s.activeChatId === X);
  assert.equal(s.modelMenu.note, 'No longer offered: sb, low. Your next message goes without it; pick again.', 'an effort whose whole picker went is said too');
  assert.equal(await store.sendMessage(X, 'Go'), null);
  assert.deepEqual([sends(b).at(-1).model, sends(b).at(-1).config], [undefined, undefined]);
  assert.equal(store.getState().modelMenu.note, '', 'and both ended with the send');
});

test('live store: a pick the menu offers outlives an older history report, a dropped one stays dropped when a list offers it again, and a refused send keeps its notice', async (t) => {
  const o = (...v) => v.map(x => ({ value: x, name: x[0].toUpperCase() + x.slice(1) }));
  const A = 'chat-n9', B = 'chat-n9b';
  const list = [{ id: A, provider: 'ninth', title: 'Ninth chat', folder: '/w', created: T0, used: T0 + 9000, state: 'idle' },
    { id: B, provider: 'ninth', title: 'Ninth other', folder: '/w', created: T0, used: T0 + 8000, state: 'idle' }];
  // The chat's own report (older) offers na only; Ninth's newer list offers nb too, then drops it, then offers it again.
  // Tenth's loads until the last stage, so the reads go on until then.
  let stage = 0, reads = 0, refuse = true;
  const lists = () => (++reads, { ninth: { state: stage ? 'ok' : 'loading', at: 9.7e12 + stage, model: { current: 'na', options: stage === 1 ? o('na') : o('na', 'nb') }, pickers: [] },
    tenth: { state: stage > 1 ? 'ok' : 'loading', at: 9.7e12 + reads, model: { current: 'z', options: o('z') }, pickers: [] } });
  let release; const slow = new Promise(r => { release = r; });
  const history = [ev(1, A, 'config', { model: { current: 'na', options: o('na') }, pickers: [] })];
  const b = bridge({ list, lists, history, slowHistory: slow, act: a => a === 'agents' ? { status: 200, body: { agents: [{ id: 'ninth', name: 'Ninth' }, { id: 'tenth', name: 'Tenth' }] } }
    : a === 'prompt' && (refuse ? { status: 409, body: { error: 'turn-running' } } : { status: 202, body: {} }) });
  const store = createLiveStore(createSeededFakeStore(), b.bridge, 5000).start();
  t.after(() => { store.stop(); release(); b.push(); });
  await until(store, s => s.activeChatId === A && mine(s).length === 2 && s.agents[0]?.name === 'Ninth');
  store.setModelConfig({ modelId: 'nb' });
  release();
  let s = await until(store, s => s.chats.find(c => c.id === A).loading === false);
  assert.deepEqual([s.modelConfig.modelId, s.modelMenu.note], ['nb', "Reading Ninth's models… Nb pending: it applies with your next message."], 'the older report does not end a pick the menu offers');
  stage = 1;
  const lost = 'No longer offered: nb. Your next message goes without it; pick again.';
  s = await until(store, s => mine(s).length === 1);
  assert.deepEqual([s.modelMenu.note, s.chats.find(c => c.id === A).pickNote], [lost, lost], 'said in the menu and above the box');
  stage = 2;
  s = await until(store, s => mine(s).length === 2);
  assert.deepEqual([s.modelConfig.modelId, s.modelMenu.note], ['na', lost], 'offered again, it is not picked again unasked');
  assert.equal(await store.sendMessage(A, 'Go'), 'Not sent: the agent is busy; it is back in the box.');
  assert.equal(sends(b).at(-1).model, undefined);
  assert.deepEqual(['sendError', 'pickNote'].map(k => store.getState().chats.find(c => c.id === A)[k]), ['Not sent: the agent is busy; it is back in the box.', lost], 'a refused send keeps the notice, beside the refusal (each its own line above the box)');
  refuse = false;
  assert.equal(await store.sendMessage(A, 'Go'), null);
  assert.deepEqual([sends(b).at(-1).model, store.getState().modelMenu.note, store.getState().chats.find(c => c.id === A).pickNote], [undefined, '', null], 'a taken send ends it');
  // The other chat's report changes Ninth's list: it drops A's pick, then offers it again.
  store.setModelConfig({ modelId: 'nb' });
  const cfg = (n, at, ...v) => ({ ...ev(n, B, 'config', { model: { current: 'na', options: o(...v) }, pickers: [] }), at });
  b.push(cfg(20, 9.8e12, 'na'));
  s = await until(store, s => s.chats.find(c => c.id === A).pickNote);
  assert.deepEqual([s.modelConfig.modelId, s.modelMenu.note], ['na', lost], "another chat's report drops it here too");
  b.push(cfg(21, 9.9e12, 'na', 'nb'));
  s = await until(store, s => mine(s).length === 2);
  assert.equal(s.chats.find(c => c.id === A).pickNote, lost, 'and offering it again does not pick it again unasked');
  assert.equal(await store.sendMessage(A, 'Go'), null);
  assert.equal(sends(b).at(-1).model, undefined);
});

test('live store: a taken send ends only the notices it went without, not the same setting dropped again while it was sent', async (t) => {
  const o = (...v) => v.map(x => ({ value: x, name: x[0].toUpperCase() + x.slice(1) }));
  const effort = { id: 'effort', name: 'Effort', category: 'thought_level', current: 'high', options: o('low', 'high') };
  const A = 'chat-e11';
  const list = [{ id: A, provider: 'eleventh', title: 'Eleventh chat', folder: '/w', created: T0, used: T0 + 9500, state: 'idle' }];
  const lists = () => ({ eleventh: { state: 'ok', at: 9.8e12, model: { current: 'ea', options: o('ea') }, pickers: [effort] } });
  const cfg = (n, pickers) => ev(n, A, 'config', { model: { current: 'ea', options: o('ea') }, pickers });
  let take; const held = new Promise(r => { take = r; });
  const b = bridge({ list, lists, history: [cfg(1, [effort])], act: a => a === 'agents' ? { status: 200, body: { agents: [{ id: 'eleventh', name: 'Eleventh' }] } } : a === 'prompt' && held });
  const store = createLiveStore(createSeededFakeStore(), b.bridge, 5000).start();
  t.after(() => { store.stop(); take({ status: 202, body: {} }); b.push(); });
  await until(store, s => s.activeChatId === A && s.modelMenu.efforts.length === 2 && s.agents[0]?.name === 'Eleventh');
  const lost = 'No longer offered: low. Your next message goes without it; pick again.', note = () => store.getState().chats.find(c => c.id === A).pickNote;
  store.setModelConfig({ effort: 'low' });
  b.push(cfg(20, []));
  await until(store, s => s.chats.find(c => c.id === A).pickNote === lost);
  const sent = store.sendMessage(A, 'Go');
  await until(store, s => s.chats.find(c => c.id === A).sending);
  b.push(cfg(21, [effort]));
  await until(store, s => s.modelMenu.efforts.length === 2);
  store.setModelConfig({ effort: 'low' });
  assert.equal(note(), null, 'picked again, the notice ends');
  b.push(cfg(22, []));
  await until(store, s => s.chats.find(c => c.id === A).pickNote === lost);
  take({ status: 202, body: {} });
  assert.equal(await sent, null);
  assert.equal(sends(b)[0].config, undefined);
  assert.equal(note(), lost, 'the send ends the notice it went without, not the second drop');
});

// The Permission control is the chat's live mode (PR 4a2): the agent's modes from GET /agents, the chat's own from its
// 'mode' event; a pick goes with the next send and ends when the chat reports it; a loosened mode asks first.
test('live store: the Permission control offers the agent\'s modes, a pick goes with the next send, and a loosened one asks first', async (t) => {
  const A = 'chat-m12';
  const list = [{ id: A, provider: 'twelfth', title: 'Twelfth chat', folder: '/w', created: T0, used: T0 + 9500, state: 'idle' }];
  const agents = [{ id: 'twelfth', name: 'Twelfth', modes: [{ name: 'Look', tier: 0 }, { name: 'Ask', tier: 1 }, { name: 'Free', tier: 4 }] }];
  const b = bridge({ list, history: [ev(1, A, 'mode', { mode: 'ask', name: 'Ask' })], act: a => a === 'agents' ? { status: 200, body: { agents } } : a === 'prompt' && { status: 202, body: {} } });
  const store = createLiveStore(createSeededFakeStore(), b.bridge, 5000).start();
  t.after(() => { store.stop(); b.push(); });
  await until(store, s => s.activeChatId === A && s.modelMenu.permissions?.length === 3);
  const menu = () => store.getState().modelMenu, mode = () => store.getState().modelConfig.permission;
  assert.deepEqual(menu().permissions.map(p => [p.value, p.tier]), [['Look', 0], ['Ask', 1], ['Free', 4]]);
  assert.equal(menu().permission, true);
  assert.equal(mode(), 'Ask', 'the chat\'s own mode is checked');
  assert.match(menu().permissions[2].hint, /acts without asking first/, 'a loosened mode is said by its warning');
  // A pick is pending and goes with the next send, by name (the daemon maps it); a mode the agent does not list is not taken.
  store.setModelConfig({ permission: 'Nope' });
  assert.equal(mode(), 'Ask');
  store.setModelConfig({ permission: 'Look' });
  assert.equal(mode(), 'Look');
  assert.match(menu().note, /Look pending: it applies with your next message\./);
  assert.equal(await store.sendMessage(A, 'Go'), null);
  assert.equal(sends(b).at(-1).mode, 'Look');
  assert.match(menu().note, /Look pending/, 'pending until the chat reports it');
  b.push(ev(20, A, 'mode', { mode: 'look', name: 'Look' }));
  await until(store, s => !/pending/.test(s.modelMenu.note));
  assert.equal(mode(), 'Look');
  assert.equal(await store.sendMessage(A, 'Again'), null);
  assert.equal(sends(b).at(-1).mode, 'Look', 'the mode always goes, so messages waiting under two modes are never run as one');
  // A loosened mode asks first: Cancel keeps the mode as it was; Turn on picks it.
  store.setModelConfig({ permission: 'Free' });
  assert.deepEqual(store.getState().modeAsk, { title: 'Turn on Free for Twelfth?', text: menu().permissions[2].hint });
  assert.equal(mode(), 'Look', 'nothing picked until the answer');
  store.answerMode('no');
  assert.equal(store.getState().modeAsk, null);
  assert.equal(mode(), 'Look');
  store.setModelConfig({ permission: 'Free' });
  store.answerMode('yes');
  assert.equal(store.getState().modeAsk, null);
  assert.equal(mode(), 'Free');
  assert.equal(await store.sendMessage(A, 'Free now'), null);
  assert.equal(sends(b).at(-1).mode, 'Free');
  // Back to the mode the chat reported, before it reports Free: no pick is left, and that mode goes by name.
  store.setModelConfig({ permission: 'Look' });
  assert.equal(mode(), 'Look');
  assert.equal(await store.sendMessage(A, 'Look again'), null);
  assert.equal(sends(b).at(-1).mode, 'Look');
});

// Settings' Unrestricted mode moves the chats already open (the old screen's rule): on, each to its agent's loosest mode;
// off, one on that mode back to the mode a new chat starts in. A profile chat keeps its profile's mode.
test('live store: Unrestricted mode moves the open chats to the loosest mode and back; a profile chat keeps its own', async (t) => {
  const A = 'chat-f1', P = 'chat-f2';
  const list = [{ id: A, provider: 'twelfth', title: 'Plain', folder: '/w', created: T0, used: T0 + 9500, state: 'idle' },
    { id: P, provider: 'twelfth', title: 'Profiled', folder: '/w', created: T0, used: T0 + 9000, state: 'idle', profile: { id: 'p', name: 'Careful', model: 'm' } }];
  const agents = [{ id: 'twelfth', name: 'Twelfth', first: 'Ask', modes: [{ name: 'Look', tier: 0 }, { name: 'Ask', tier: 1 }, { name: 'Free', tier: 4 }] }];
  const b = bridge({ list, history: [ev(1, A, 'mode', { mode: 'ask', name: 'Ask' }), ev(2, P, 'mode', { mode: 'look', name: 'Look' })],
    act: a => a === 'agents' ? { status: 200, body: { agents } } : a === 'prompt' && { status: 202, body: {} } });
  const store = createLiveStore(createSeededFakeStore(), b.bridge, 5000).start();
  t.after(() => { store.stop(); b.push(); });
  await until(store, s => s.activeChatId === A && s.modelMenu.permissions?.length === 3);
  const mode = () => store.getState().modelConfig.permission;
  store.followFree(true);
  assert.equal(mode(), 'Free', 'on: the open chat goes to the loosest mode, with no question');
  assert.equal(store.getState().modeAsk, null);
  assert.equal(await store.sendMessage(A, 'Go'), null);
  assert.equal(sends(b).at(-1).mode, 'Free');
  store.followFree(false);
  assert.equal(mode(), 'Ask', 'off: back to the mode a new chat starts in');
  store.selectChat(P);
  await until(store, s => s.activeChatId === P && s.modelConfig.permission === 'Look');
  store.followFree(true);
  assert.equal(mode(), 'Look', 'a profile chat keeps its own mode');
});

// A chat that has reported no mode starts as a new chat does (startMode: here the catalog's first); Codex's Plan is its
// collaboration picker's plan option, entered and left through that picker; a changed mode list reads GET /agents again.
test('live store: a chat with no mode report starts as a new chat does, Codex\'s Plan is its collaboration pick, and a changed mode list is read again', async (t) => {
  const A = 'chat-m13';
  const list = [{ id: A, provider: 'codex', title: 'Thirteenth chat', folder: '/w', created: T0, used: T0 + 9500, state: 'idle' }];
  const catalog = [{ name: 'Read only', tier: 0 }, { name: 'Workspace', tier: 2 }];
  const collab = cur => ({ id: 'collab', name: 'Collaboration', category: 'collaboration_mode', current: cur, options: [{ value: 'default', name: 'Default' }, { value: 'plan', name: 'Plan' }] });
  const b = bridge({ list, history: [ev(1, A, 'config', { pickers: [collab('default')] })], act: a => a === 'agents' ? { status: 200, body: { agents: [{ id: 'codex', name: 'Codex', first: 'Read only', modes: catalog }] } } : a === 'prompt' && { status: 202, body: {} } });
  const store = createLiveStore(createSeededFakeStore(), b.bridge, 5000).start();
  t.after(() => { store.stop(); b.push(); });
  await until(store, s => s.activeChatId === A && s.modelMenu.permissions?.length === 3);
  const menu = () => store.getState().modelMenu, mode = () => store.getState().modelConfig.permission;
  assert.deepEqual(menu().permissions.map(p => p.value), ['Read only', 'Workspace', 'Plan']);
  assert.equal(mode(), 'Read only', 'no mode report: the start mode');
  assert.equal(await store.sendMessage(A, 'First'), null);
  assert.equal(sends(b).at(-1).mode, 'Read only');
  b.push(ev(20, A, 'config', { pickers: [collab('plan')] }));
  await until(store, () => mode() === 'Plan');
  // Another mode turns Plan off with it; Plan is a collaboration pick on top of the mode.
  store.setModelConfig({ permission: 'Workspace' });
  assert.equal(mode(), 'Workspace');
  assert.equal(await store.sendMessage(A, 'Edit it'), null);
  assert.deepEqual([sends(b).at(-1).mode, sends(b).at(-1).config], ['Workspace', { collab: 'default' }]);
  b.push(ev(21, A, 'config', { pickers: [collab('default')] }), ev(22, A, 'mode', { mode: 'workspace', name: 'Workspace' }));
  await until(store, s => !/pending/.test(s.modelMenu.note));
  store.setModelConfig({ permission: 'Plan' });
  assert.equal(mode(), 'Plan');
  assert.match(menu().note, /Plan pending/);
  assert.equal(await store.sendMessage(A, 'Plan it'), null);
  assert.deepEqual([sends(b).at(-1).mode, sends(b).at(-1).config], ['Workspace', { collab: 'plan' }]);
  // The agent reports a new mode list: the agents are read again and the new mode is offered without a reload.
  const asked = b.calls.filter(([a]) => a === 'agents').length;
  catalog.push({ name: 'Wide', tier: 3 });
  b.push(ev(23, A, 'config', { modes: catalog.map(m => m.name) }));
  await until(store, s => s.modelMenu.permissions?.length === 4);
  assert.ok(b.calls.filter(([a]) => a === 'agents').length > asked);
  assert.deepEqual(menu().permissions.map(p => p.value), ['Read only', 'Workspace', 'Wide', 'Plan']);
});

test('live store: a mode list reported while the agents are read is read again, and a Codex send carries the collaboration value shown', async (t) => {
  const A = 'chat-m14';
  const list = [{ id: A, provider: 'codex', title: 'Fourteenth chat', folder: '/w', created: T0, used: T0 + 9500, state: 'idle' }];
  const collab = cur => ({ id: 'collab', name: 'Collaboration', category: 'collaboration_mode', current: cur, options: [{ value: 'default', name: 'Default' }, { value: 'plan', name: 'Plan' }] });
  const agents = modes => ({ status: 200, body: { agents: [{ id: 'codex', name: 'Codex', first: 'Read only', modes } ] } });
  let release, n = 0;
  const held = new Promise(r => { release = r; });
  const old = [{ name: 'Read only', tier: 0 }, { name: 'Workspace', tier: 2 }], wide = [...old, { name: 'Wide', tier: 3 }];
  const b = bridge({ list, history: [ev(1, A, 'config', { pickers: [collab('plan')] })], act: a => a === 'agents' ? (n++ ? agents(wide) : held.then(() => agents(old))) : a === 'prompt' && { status: 202, body: {} } });
  const store = createLiveStore(createSeededFakeStore(), b.bridge, 5000).start();
  t.after(() => { store.stop(); b.push(); });
  await until(store, s => s.activeChatId === A);
  // The agent reports its new list while the first read is still out: the stale answer lands, and the agents are read again.
  b.push(ev(20, A, 'config', { modes: wide.map(m => m.name) }));
  await b.polled(20);
  release();
  await until(store, s => s.modelMenu.permissions?.some(p => p.value === 'Wide'));
  assert.deepEqual(store.getState().modelMenu.permissions.map(p => p.value), ['Read only', 'Workspace', 'Wide', 'Plan']);
  const mode = () => store.getState().modelConfig.permission, last = () => sends(b).at(-1);
  assert.equal(mode(), 'Plan');
  // Every send carries the collaboration value the menu shows, as it carries the mode: going back to Plan before the
  // chat reports leaving it still sends Plan.
  assert.equal(await store.sendMessage(A, 'Plan it'), null);
  assert.deepEqual(last().config, { collab: 'plan' });
  store.setModelConfig({ permission: 'Workspace' });
  assert.equal(await store.sendMessage(A, 'Edit it'), null);
  assert.deepEqual([last().mode, last().config], ['Workspace', { collab: 'default' }]);
  store.setModelConfig({ permission: 'Plan' });
  assert.equal(mode(), 'Plan');
  assert.equal(await store.sendMessage(A, 'Plan again'), null);
  assert.deepEqual(last().config, { collab: 'plan' });
});

test('live store: a sent chat whose mode is not in the events read sends none, so the daemon keeps its saved mode', async (t) => {
  const A = 'chat-m15';
  const list = [{ id: A, provider: 'codex', title: 'Fifteenth chat', folder: '/w', created: T0, used: T0 + 9500, state: 'idle' }];
  const catalog = [{ name: 'Read only', tier: 0 }, { name: 'Workspace', tier: 2 }];
  // The only mode event read is the lock's (not the chat's own); the chat has been sent to.
  const history = [ev(1, A, 'mode', { mode: 'workspace', name: 'Workspace', lock: true }), ev(2, A, 'user', { text: 'Hi' })];
  const b = bridge({ list, history, act: a => a === 'agents' ? { status: 200, body: { agents: [{ id: 'codex', name: 'Codex', first: 'Workspace', modes: catalog }] } } : a === 'prompt' && { status: 202, body: {} } });
  const store = createLiveStore(createSeededFakeStore(), b.bridge, 5000).start();
  t.after(() => { store.stop(); b.push(); });
  await until(store, s => s.activeChatId === A && s.chats.find(c => c.id === A).loading === false && s.modelMenu.permissions?.filter(p => p.value !== 'Plan').length === 2);
  assert.equal(store.getState().modelConfig.permission, '', 'not the start mode');
  assert.equal(await store.sendMessage(A, 'Again'), null);
  assert.equal(sends(b).at(-1).mode, undefined);
  store.setModelConfig({ permission: 'Read only' });
  assert.equal(await store.sendMessage(A, 'Look only'), null);
  assert.equal(sends(b).at(-1).mode, 'Read only');
});

test('live store: before GET /agents answers, a first send starts in the start mode from the preload catalog', async (t) => {
  const A = 'chat-m16';
  const list = [{ id: A, provider: 'codex', title: 'Sixteenth chat', folder: '/w', created: T0, used: T0, state: 'idle' }];
  const catalog = [{ name: 'Read only', tier: 0 }, { name: 'Workspace', tier: 2 }];
  let release; const held = new Promise(r => { release = r; });
  const b = bridge({ list, history: [], act: a => a === 'agents' ? held.then(() => ({ status: 503, body: {} })) : a === 'prompt' && { status: 202, body: {} } });
  const store = createLiveStore(createSeededFakeStore(), b.bridge, 5000, { agents: [{ id: 'codex', name: 'Codex', first: 'Read only', modes: catalog }], local: true }).start();
  t.after(() => { store.stop(); release(); b.push(); });
  await until(store, s => s.activeChatId === A && s.chats.find(c => c.id === A).loading === false && s.modelMenu.permissions?.filter(p => p.value !== 'Plan').length === 2);
  assert.equal(store.getState().modelConfig.permission, 'Read only');
  assert.equal(await store.sendMessage(A, 'First'), null);
  assert.equal(sends(b).at(-1).mode, 'Read only');
});

test('live store: a mode list the lists\' read finds is offered once that read ends, with no chat event', async (t) => {
  const A = 'chat-m17';
  const list = [{ id: A, provider: 'codex', title: 'Seventeenth chat', folder: '/w', created: T0, used: T0, state: 'idle' }];
  const old = [{ name: 'Read only', tier: 0 }], wide = [...old, { name: 'Wide', tier: 3 }];
  let reads = 0, asked = 0;
  const lists = () => (++reads, { codex: { state: reads < 2 ? 'loading' : 'ok', at: 9.6e12 + reads, model: { current: 'm', options: [{ value: 'm', name: 'M' }] }, pickers: [] } });
  const b = bridge({ list, lists, history: [], act: a => a === 'agents' ? { status: 200, body: { agents: [{ id: 'codex', name: 'Codex', first: 'Read only', modes: asked++ ? wide : old }] } } : null });
  const store = createLiveStore(createSeededFakeStore(), b.bridge, 5000).start();
  t.after(() => { store.stop(); b.push(); });
  await until(store, s => s.activeChatId === A && s.modelMenu.permissions?.length === 1);
  await until(store, s => s.modelMenu.permissions?.some(p => p.value === 'Wide'));
  assert.ok(reads >= 2);
});

// An empty chat and a started one on codex; 'other' is a second agent with its own models.
const swapBridge = ({ list, history = [], deleted = () => ({ status: 200, body: {} }), profiles = [], also = [], codexAlso = [] }) => {
  // The page's model lists keep only the newest report per agent (model-lists.mjs), so extra codex models report later.
  const lists = () => ({ codex: { state: 'ok', at: codexAlso.length ? 9.9e12 : 9.6e12, model: { current: 'm', options: [{ value: 'm', name: 'M' }, ...codexAlso] }, pickers: [] },
    other: { state: 'ok', at: 9.6e12, model: { current: 'x', options: [{ value: 'x', name: 'X' }, { value: 'y', name: 'Y' }, ...also] }, pickers: [] } });
  let made = 0;
  return bridge({ list, lists, history, act: (a, body) => a === 'agents' ? { status: 200, body: { agents: [{ id: 'codex', name: 'Codex', modes: [] }, { id: 'other', name: 'Other', modes: [] }] } }
    : a === 'profiles' ? (typeof profiles === 'function' ? profiles() : { status: 200, body: { profiles } })
    : a === 'create' ? { status: 201, body: { conversation: `44444444-4444-4444-8444-44444444444${made++}` } }
    : a === 'deleteChat' ? deleted(body)
    : a === 'prompt' && { status: 202, body: {} } });
};
const N0 = '44444444-4444-4444-8444-444444444440', N1 = '44444444-4444-4444-8444-444444444441';

test('live store: an empty chat changes agent by being replaced (its box moved first, the model sent); a started chat keeps its agent', async (t) => {
  const E = 'chat-s1', S = 'chat-s2';
  const list = [{ id: E, provider: 'codex', title: 'Empty', folder: '/w', created: T0, used: T0 + 5000, state: 'idle' },
    { id: S, provider: 'codex', title: 'Started', folder: '/w', created: T0, used: T0, state: 'idle' }];
  const b = swapBridge({ list, history: [ev(1, S, 'user', { text: 'hi' }), ev(2, S, 'turn-end', { stopReason: 'end_turn' })] });
  const store = createLiveStore(createSeededFakeStore(), b.bridge, 5000).start();
  let release; const reading = new Promise(r => { release = r; });
  t.after(() => { store.stop(); release(); b.push(); });
  const moved = [];
  store.onReplaced(async (old, id) => { moved.push([old, id]); await reading; });
  await until(store, s => s.activeChatId === E && s.chats.find(c => c.id === E).loading === false && s.agents.length === 2 && s.models.some(m => m.id === 'other\ny' && m.agentId === 'other'));
  store.setModelConfig({ modelId: 'y', agentId: 'other' });
  await waitFor(() => moved.length === 1, 'the page asked to move the box');
  assert.equal(store.getState().activeChatId, E, 'the new chat waits until the box has moved (a file still being read)');
  assert.equal(store.sendMessage(E, 'Too soon'), null, 'no send to a chat being replaced: the text stays in the box and moves');
  assert.match(store.getState().chats.find(c => c.id === E).pickNote, /Changing over/);
  release();
  await until(store, s => s.activeChatId === N0 && !s.chats.some(c => c.id === E));
  assert.deepEqual(moved, [[E, N0]]);
  const made = b.calls.find(([a]) => a === 'create')[1], del = b.calls.find(([a]) => a === 'deleteChat')[1];
  assert.deepEqual([made.provider, made.folder, del.id, del.empty], ['other', '/w', E, true]);
  assert.equal(store.getState().modelConfig.agentId, 'other');
  b.push(ev(9, E, 'deleted', {})); await b.polled(9);
  assert.equal(store.getState().activeChatId, N0, 'the old chat\'s delete event does not move the open chat');
  assert.equal(await store.sendMessage(N0, 'First'), null);
  assert.equal(sends(b).at(-1).model, 'y', 'the model picked with the agent goes with the first message');
  store.selectChat(S); await until(store, s => s.activeChatId === S && s.chats.find(c => c.id === S).loading === false);
  assert.deepEqual(store.getState().agents.map(a => a.id), ['codex'], 'a started chat offers only its own agent');
  assert.ok(!store.getState().models.some(m => m.agentId === 'other'));
  const n = b.calls.length; store.setModelConfig({ modelId: 'x', agentId: 'other' }); await new Promise(r => setTimeout(r, 50));
  assert.ok(!b.calls.slice(n).some(([a]) => a === 'create'), 'a started chat is not replaced');
});

test('live store: an agent change the daemon refuses to finish (a message got there first) keeps the chat and says so', async (t) => {
  const E = 'chat-s3';
  const b = swapBridge({ list: [{ id: E, provider: 'codex', title: 'Empty', folder: '/w', created: T0, used: T0, state: 'idle' }],
    deleted: body => body.id === E ? { status: 409, body: { error: 'not-empty' } } : { status: 200, body: {} } });
  const store = createLiveStore(createSeededFakeStore(), b.bridge, 5000).start();
  t.after(() => { store.stop(); b.push(); });
  const moved = []; store.onReplaced((old, id) => { moved.push([old, id]); });
  await until(store, s => s.activeChatId === E && s.chats.find(c => c.id === E).loading === false && s.agents.length === 2);
  store.setModelConfig({ modelId: 'x', agentId: 'other' });
  await until(store, s => /stays as it was/.test(s.chats.find(c => c.id === E).pickNote ?? ''));
  const dels = b.calls.filter(([a]) => a === 'deleteChat').map(([, x]) => [x.id, x.empty]);
  assert.deepEqual(dels, [[E, true], [N0, true]], 'the new chat is deleted, only if empty');
  assert.deepEqual(moved, []);
  assert.equal(store.getState().activeChatId, E);
  assert.ok(!store.getState().chats.some(c => c.id === N0));
  assert.equal(await store.sendMessage(E, 'Go'), null);
  assert.equal(store.getState().chats.find(c => c.id === E).pickNote, null, 'a send ends the note');
});

test('live store: an empty profile chat may take another of the profile\'s models (a new chat); a started one keeps its one model', async (t) => {
  const P = 'chat-s4', Q = 'chat-s5', pr = { id: 'pr1', name: 'Router', model: 'm1' };
  const list = [{ id: P, provider: 'claude', title: 'Profile', folder: '/w', created: T0, used: T0 + 5000, state: 'idle', profile: pr },
    { id: Q, provider: 'claude', title: 'Profile started', folder: '/w', created: T0, used: T0, state: 'idle', profile: pr }];
  const b = swapBridge({ list, history: [ev(1, Q, 'user', { text: 'hi' }), ev(2, Q, 'turn-end', { stopReason: 'end_turn' })], profiles: [{ id: 'pr1', name: 'Router', models: ['m1', 'm2'] }] });
  const store = createLiveStore(createSeededFakeStore(), b.bridge, 5000).start();
  t.after(() => { store.stop(); b.push(); });
  await until(store, s => s.activeChatId === P && s.chats.find(c => c.id === P).loading === false && s.models.length === 2);
  assert.deepEqual(store.getState().agents.map(a => a.id), ['claude'], 'a profile chat offers no other agent');
  store.setModelConfig({ modelId: 'm2', agentId: 'claude' });
  await until(store, s => s.activeChatId === N0);
  const made = b.calls.find(([a]) => a === 'create')[1];
  assert.deepEqual([made.provider, made.profile, made.model], ['claude', 'pr1', 'm2']);
  assert.equal(store.getState().modelConfig.modelId, 'm2');
  store.selectChat(Q); await until(store, s => s.activeChatId === Q && s.chats.find(c => c.id === Q).loading === false);
  assert.deepEqual(store.getState().models.map(m => m.id), ['m1'], 'a started profile chat keeps its one model');
});

test('live store: during an agent change the old chat stays open and the new one stays out of the list until the box has moved', async (t) => {
  const E = 'chat-s6';
  let answer; const held = new Promise(r => { answer = r; });
  const b = swapBridge({ list: [{ id: E, provider: 'codex', title: 'Empty', folder: '/w', created: T0, used: T0, state: 'idle' }], deleted: () => held });
  const store = createLiveStore(createSeededFakeStore(), b.bridge, 5000).start();
  t.after(() => { store.stop(); answer({ status: 200, body: {} }); b.push(); });
  const moved = []; store.onReplaced((old, id) => { moved.push([old, id]); });
  await until(store, s => s.activeChatId === E && s.chats.find(c => c.id === E).loading === false && s.agents.length === 2);
  store.setModelConfig({ modelId: 'x', agentId: 'other' });
  await waitFor(() => b.calls.some(([a]) => a === 'deleteChat'), 'the delete asked');
  // The daemon's own events come before its answer: the new chat (with its title) and the old one's delete.
  b.push(ev(30, N0, 'created', { provider: 'other', folder: '/w', title: 'Its title' }), ev(31, E, 'deleted', {})); await b.polled(31);
  let s = store.getState();
  assert.deepEqual([s.activeChatId, s.chats.map(c => c.id)], [E, [E]], 'the old chat stays open; the new one is not in the list yet');
  answer({ status: 200, body: {} });
  s = await until(store, s => s.activeChatId === N0);
  assert.deepEqual(moved, [[E, N0]]);
  assert.deepEqual(s.chats.map(c => [c.id, c.title]), [[N0, 'Its title']], 'the old chat is gone; the new has the daemon\'s title');
});

test('live store: an agent change whose delete answer never came still moves the box; the old chat stays listed until its delete is seen', async (t) => {
  const E = 'chat-s7';
  const b = swapBridge({ list: [{ id: E, provider: 'codex', title: 'Empty', folder: '/w', created: T0, used: T0, state: 'idle' }], deleted: () => ({ status: 503, body: { error: 'daemon-unavailable' } }) });
  const store = createLiveStore(createSeededFakeStore(), b.bridge, 5000).start();
  t.after(() => { store.stop(); b.push(); });
  const moved = []; store.onReplaced((old, id) => { moved.push([old, id]); });
  await until(store, s => s.activeChatId === E && s.chats.find(c => c.id === E).loading === false && s.agents.length === 2);
  store.setModelConfig({ modelId: 'x', agentId: 'other' });
  let s = await until(store, s => s.activeChatId === N0);
  assert.deepEqual(moved, [[E, N0]]);
  assert.deepEqual([...new Set(b.calls.filter(([a]) => a === 'deleteChat').map(([, x]) => x.id))], [E], 'the new chat is kept (the old one\'s delete is retried as any unanswered call is)');
  assert.deepEqual(s.chats.map(c => c.id).sort(), [E, N0].sort());
  b.push(ev(40, E, 'deleted', {})); await b.polled(40);
  s = store.getState();
  assert.deepEqual([s.activeChatId, s.chats.map(c => c.id)], [N0, [N0]]);
});

test('live store: a star on another agent\'s row stars it under that agent, also when both agents list that model ID', async (t) => {
  const E = 'chat-s8';
  const b = swapBridge({ list: [{ id: E, provider: 'codex', title: 'Empty', folder: '/w', created: T0, used: T0, state: 'idle' }], also: [{ value: 'm', name: 'M' }, { value: 'q', name: 'M (Other)' }, { value: 'r', name: 'M (Other)' }, { value: 's', name: 'X ' }] });
  const store = createLiveStore(createSeededFakeStore(), b.bridge, 5000).start();
  t.after(() => { store.stop(); b.push(); });
  await until(store, s => s.activeChatId === E && s.models.some(m => m.id === 'other\nm'));
  const rows = () => store.getState().models.map(m => [m.agentId, m.id, !!m.favorite]);
  assert.deepEqual(rows().filter(([, id]) => id.endsWith('m')).map(([a, id]) => [a, id]), [['codex', 'm'], ['other', 'other\nm']], 'only the chat\'s own row has its model\'s bare ID');
  const names = store.getState().models.map(m => m.name);
  assert.deepEqual(names, ['M', 'X', 'Y', 'M (Other)', 'M (Other) (Other)', 'M (Other) (Other 2)', 'X (Other)'], 'the keyboard tells the rows apart by name, spaces at the ends aside (the menu trims them)');
  assert.equal(new Set(names.map(n => n.trim())).size, names.length);
  store.toggleFavoriteModel('other\nm');
  assert.deepEqual(rows().filter(r => r[2]).map(([a, id]) => [a, id]), [['other', 'other\nm']]);
  store.toggleFavoriteModel('other\nm'); store.toggleFavoriteModel('m');
  assert.deepEqual(rows().filter(r => r[2]).map(([a, id]) => [a, id]), [['codex', 'm']]);
  store.toggleFavoriteModel('m');
  store.setModelConfig({ modelId: 'other\nm', agentId: 'other' });
  await until(store, s => s.activeChatId === N0);
  assert.equal(b.calls.find(([a]) => a === 'create')[1].provider, 'other');
  assert.equal(store.getState().modelConfig.modelId, 'm', 'the replacement is on the model picked, by its bare ID');
});

test('live store: an agent change whose delete ends outcome-unknown at the call\'s deadline still moves the box and keeps the new chat', async (t) => {
  const E = 'chat-s10', real = Date.now;
  // The daemon is still on the delete when the call's deadline passes: the clock jumps, so the call gives up at once.
  const b = swapBridge({ list: [{ id: E, provider: 'codex', title: 'Empty', folder: '/w', created: T0, used: T0, state: 'idle' }],
    deleted: () => { Date.now = () => real() + 120000; return { status: 409, body: { error: 'outcome-unknown' } }; } });
  const store = createLiveStore(createSeededFakeStore(), b.bridge, 5000).start();
  t.after(() => { Date.now = real; store.stop(); b.push(); });
  const moved = []; store.onReplaced((old, id) => { moved.push([old, id]); });
  await until(store, s => s.activeChatId === E && s.chats.find(c => c.id === E).loading === false && s.agents.length === 2);
  store.setModelConfig({ modelId: 'x', agentId: 'other' });
  let s = await until(store, s => s.activeChatId === N0);
  Date.now = real;
  assert.deepEqual(moved, [[E, N0]]);
  assert.deepEqual([...new Set(b.calls.filter(([a]) => a === 'deleteChat').map(([, x]) => x.id))], [E], 'the new chat is kept');
  assert.deepEqual(s.chats.map(c => c.id).sort(), [E, N0].sort());
  b.push(ev(50, E, 'deleted', {})); await b.polled(50);
  assert.deepEqual(store.getState().chats.map(c => c.id), [N0]);
});

test('live store: an empty profile chat whose model left the profile still offers the profile\'s models', async (t) => {
  const P = 'chat-s9', pr = { id: 'pr2', name: 'Router', model: 'old' };
  const b = swapBridge({ list: [{ id: P, provider: 'claude', title: 'Profile', folder: '/w', created: T0, used: T0, state: 'idle', profile: pr }], profiles: [{ id: 'pr2', name: 'Router', models: ['new'] }] });
  const store = createLiveStore(createSeededFakeStore(), b.bridge, 5000).start();
  t.after(() => { store.stop(); b.push(); });
  await until(store, s => s.activeChatId === P && s.models.length === 2);
  assert.deepEqual([store.getState().models.map(m => m.id), store.getState().modelConfig.modelId], [['old', 'new'], 'old']);
  store.setModelConfig({ modelId: 'new', agentId: 'claude' });
  await until(store, s => s.activeChatId === N0);
  assert.equal(b.calls.find(([a]) => a === 'create')[1].model, 'new');
});

test('live store: an agent change on an empty project chat keeps the chat\'s own folder as well as its project', async (t) => {
  const E = 'chat-s11';
  const b = swapBridge({ list: [{ id: E, provider: 'codex', title: 'Empty', folder: '/a', project: 'p1', created: T0, used: T0, state: 'idle' }] });
  const store = createLiveStore(createSeededFakeStore(), b.bridge, 5000).start();
  t.after(() => { store.stop(); b.push(); });
  await until(store, s => s.activeChatId === E && s.chats.find(c => c.id === E).loading === false && s.agents.length === 2);
  store.setModelConfig({ modelId: 'x', agentId: 'other' });
  await until(store, s => s.activeChatId === N0);
  const made = b.calls.find(([a]) => a === 'create')[1];
  assert.deepEqual([made.project, made.folder], ['p1', '/a'], 'the new chat starts where the old one was, in its project');
});

test('live store: an empty chat outside a project starts again in a picked folder; a refused pick says so, an agent on the server picks in the page\'s server picker; a project or started chat has no folder button', async (t) => {
  const E = 'chat-f1', P = 'chat-f2', S = 'chat-f3';
  const list = [{ id: E, provider: 'codex', title: 'Empty', folder: '/w', created: T0, used: T0 + 9000, state: 'idle' },
    { id: P, provider: 'codex', title: 'In a project', folder: '/a', project: 'p1', created: T0, used: T0 + 5000, state: 'idle' },
    { id: S, provider: 'codex', title: 'Started', folder: '/w', created: T0, used: T0, state: 'idle' }];
  const b = swapBridge({ list, codexAlso: [{ value: 'n', name: 'N' }], history: [ev(1, S, 'user', { text: 'hi' }), ev(2, S, 'turn-end', { stopReason: 'end_turn' })] });
  const answers = [null, undefined, { remote: true }, '/w', { remote: true }]; let asked = 0;
  const store = createLiveStore(createSeededFakeStore(), b.bridge, 5000, undefined, undefined, async () => (asked++, answers.shift())).start();
  const onServer = [undefined, '/elsewhere']; let serverAsked = 0;
  const off = store.onPickRemote(async () => (serverAsked++, onServer.shift()));
  t.after(() => { off(); store.stop(); b.push(); });
  const chat = id => store.getState().chats.find(c => c.id === id);
  await until(store, s => s.activeChatId === E && chat(E).loading === false);
  assert.equal(chat(E).folderPick, true);
  await store.pickFolder(E);
  assert.match(chat(E).pickNote, /Choose a folder inside the workspace/, 'refused by the window: its words');
  await store.pickFolder(E);
  assert.ok(!/Choose a folder/.test(chat(E).pickNote ?? ''), 'a cancelled pick clears the last refusal');
  await store.pickFolder(E);
  assert.equal(serverAsked, 1, 'an agent on the server: the page\'s server picker is asked');
  assert.ok(!chat(E).pickNote, 'its Cancel says nothing and makes nothing');
  await until(store, s => s.models.some(m => /(^|\n)n$/.test(m.id))); store.setModelConfig({ modelId: 'n' });
  await store.pickFolder(E);
  assert.ok(!b.calls.some(([a]) => a === 'create'), 'nothing made for either, nor for the folder it is already in');
  await store.pickFolder(E);
  assert.equal(serverAsked, 2, 'the server folder picked is where the new chat starts');
  await until(store, s => s.activeChatId === N0 && !s.chats.some(c => c.id === E));
  const made = b.calls.find(([a]) => a === 'create')[1], del = b.calls.find(([a]) => a === 'deleteChat')[1];
  assert.deepEqual([made.provider, made.folder, made.project, del.id, del.empty], ['codex', '/elsewhere', undefined, E, true]);
  assert.equal(await store.sendMessage(N0, 'First'), null);
  assert.equal(sends(b).at(-1).model, 'n', 'the box\'s pick goes along');
  store.selectChat(P); await until(store, s => s.activeChatId === P && chat(P).loading === false);
  assert.equal(chat(P).folderPick, false, 'a project chat keeps its project\'s folder');
  store.selectChat(S); await until(store, s => s.activeChatId === S && chat(S).loading === false);
  assert.equal(chat(S).folderPick, false, 'a started chat keeps its folder');
  await store.pickFolder(P); await store.pickFolder(S);
  assert.equal(asked, 5, 'no picker for either');
});

test('live store: an agent change on an empty project chat in the workspace itself keeps that folder', async (t) => {
  const E = 'chat-s14';
  const b = swapBridge({ list: [{ id: E, provider: 'codex', title: 'Empty', folder: '', project: 'p1', created: T0, used: T0, state: 'idle' }] });
  const store = createLiveStore(createSeededFakeStore(), b.bridge, 5000).start();
  t.after(() => { store.stop(); b.push(); });
  await until(store, s => s.activeChatId === E && s.chats.find(c => c.id === E).loading === false && s.agents.length === 2);
  store.setModelConfig({ modelId: 'x', agentId: 'other' });
  await until(store, s => s.activeChatId === N0);
  const made = b.calls.find(([a]) => a === 'create')[1];
  assert.deepEqual([made.project, made.folder], ['p1', ''], 'an empty folder is the workspace, not the project\'s start folder');
});

test('live store: an agent change on an empty chat whose folder is a daemon marker sends the project alone', async (t) => {
  const E = 'chat-s13';
  const b = swapBridge({ list: [{ id: E, provider: 'codex', title: 'Empty', folder: ':project-files', project: 'p1', created: T0, used: T0, state: 'idle' }] });
  const store = createLiveStore(createSeededFakeStore(), b.bridge, 5000).start();
  t.after(() => { store.stop(); b.push(); });
  await until(store, s => s.activeChatId === E && s.chats.find(c => c.id === E).loading === false && s.agents.length === 2);
  store.setModelConfig({ modelId: 'x', agentId: 'other' });
  await until(store, s => s.activeChatId === N0);
  const made = b.calls.find(([a]) => a === 'create')[1];
  assert.deepEqual([made.project, 'folder' in made], ['p1', false], 'the daemon finds the marked folder again from the project');
});

test('live store: a profile list that failed at start is read again, so an empty profile chat still offers its models', async (t) => {
  const P = 'chat-s12', pr = { id: 'pr3', name: 'Router', model: 'a' };
  let asked = 0;
  const b = swapBridge({ list: [{ id: P, provider: 'claude', title: 'Profile', folder: '/w', created: T0, used: T0, state: 'idle', profile: pr }],
    profiles: () => asked++ ? { status: 200, body: { profiles: [{ id: 'pr3', name: 'Router', models: ['a', 'b'] }] } } : { status: 500, body: { error: 'daemon-unavailable' } } });
  const store = createLiveStore(createSeededFakeStore(), b.bridge, 5000).start();
  t.after(() => { store.stop(); b.push(); });
  await until(store, s => s.activeChatId === P && s.models.length === 2);
  assert.deepEqual(store.getState().models.map(m => m.id), ['a', 'b']);
  assert.ok(asked >= 2, 'the list was read again after the failed read');
});

test('live store: a profile read that ends outcome-unknown at the call\'s deadline is read again', async (t) => {
  const P = 'chat-s15', pr = { id: 'pr4', name: 'Router', model: 'a' }, real = Date.now;
  let asked = 0;
  // The first read's deadline passes (the clock jumps, so the call gives up at once); the next read answers.
  const b = swapBridge({ list: [{ id: P, provider: 'claude', title: 'Profile', folder: '/w', created: T0, used: T0, state: 'idle', profile: pr }],
    profiles: () => asked++ ? (Date.now = real, { status: 200, body: { profiles: [{ id: 'pr4', name: 'Router', models: ['a', 'b'] }] } })
      : (Date.now = () => real() + 120000, { status: 409, body: { error: 'outcome-unknown' } }) });
  const store = createLiveStore(createSeededFakeStore(), b.bridge, 5000).start();
  t.after(() => { Date.now = real; store.stop(); b.push(); });
  await until(store, s => s.activeChatId === P && s.models.length === 2);
  assert.deepEqual(store.getState().models.map(m => m.id), ['a', 'b']);
  assert.ok(asked >= 2, 'the list was read again after the read that got no answer');
});

test('every action the live store asks the bridge for is one the desktop lets /next ask', async () => {
  const src = await readFile(new URL('../apps/web/src/next/live-store.mjs', import.meta.url), 'utf8');
  const main = await readFile(new URL('../apps/desktop/main.mjs', import.meta.url), 'utf8');
  const asked = [...new Set([...src.matchAll(/\b(?:call|liveCall)\([^)]{0,20}'([a-z][a-zA-Z]*)'/g)].map(m => m[1]))];
  const { NEXT_ACTIONS: allowed } = await import('../apps/desktop/chat-routes.mjs');
  assert.ok(asked.length >= 7, 'the store\'s actions were found: ' + asked);
  assert.deepEqual(asked.filter(a => !allowed.includes(a)), [], 'the desktop refuses these from /next');
  // The pages call the bridge themselves too (Settings): every p9().chat("x") in a /next page is one the desktop lets through.
  const dir = new URL('../apps/web/src/next/', import.meta.url);
  let pages = ''; for (const f of await readdir(dir)) if (/\.tsx?$/.test(f)) pages += await readFile(new URL(f, dir), 'utf8');
  // call("x") and act("x", …): a page's own liveCall over the bridge (sprint-scripts.tsx); p9().chat("x") and
  // (window as any).p9.chat("x"): the bridge itself.
  const fromPages = [...new Set([...pages.matchAll(/\b(?:p9(?:\(\))?\??\.chat\??\.?|call|act)\(\s*["']([a-z][a-zA-Z]*)["']/g)].map(m => m[1]))];
  assert.ok(['notices', 'delegation', 'saveScript', 'notes', 'sprintFile', 'startSprint', 'pauseSprint', 'resumeSprint', 'standingMerge'].every(a => fromPages.includes(a)), 'the pages\' actions were found: ' + fromPages);
  assert.deepEqual(fromPages.filter(a => !allowed.includes(a)), [], 'the desktop refuses these from /next pages');
  assert.match(main, /action === 'newChatDefaults' && Object\.keys\(payload\)\.some\(k => k !== 'op' && k !== 'set'\)/, 'from /next the New chats defaults are read and saved one field at a time (set), never moved (onlyEmpty)');
});

// A handler that checks only fromApp (the old screen's address) refuses /next, so every desktop call a /next page makes
// must reach one that also takes fromPage (the loaded page), whether it checks fromApp or APP_URL by hand. The mocked
// page tests never go through main's handlers.
test('every desktop call a /next page makes reaches a handler that takes /next, not only the old screen', async () => {
  // main.mjs and the handlers split out of it (pets-ipc.mjs and the other *-ipc.mjs files).
  const desk = new URL('../apps/desktop/', import.meta.url);
  const main = (await Promise.all(['main.mjs', ...(await readdir(desk)).filter(f => f.endsWith('-ipc.mjs'))].map(f => readFile(new URL(f, desk), 'utf8')))).join('\n');
  const preload = await readFile(new URL('../apps/desktop/preload.cjs', import.meta.url), 'utf8');
  const dir = new URL('../apps/web/src/next/', import.meta.url);
  let pages = ''; for (const f of await readdir(dir)) if (/\.tsx?$/.test(f)) pages += await readFile(new URL(f, dir), 'utf8');
  const used = [...new Set([...pages.matchAll(/\bp9\(\)\??\.([a-zA-Z]+)\??\.?\(/g)].map(m => m[1]))];
  assert.ok(['remotes', 'remoteKeepSetting', 'sshKeySetting', 'chat'].every(f => used.includes(f)), 'the pages\' calls were found: ' + used);
  const refused = used.filter(fn => {
    const ch = new RegExp('\\b' + fn + ':[^\\n]*?ipcRenderer\\.invoke\\(\'(p9:[a-z-]+)\'').exec(preload)?.[1];
    const at = ch ? main.indexOf(`ipcMain.handle('${ch}'`) : -1;
    if (at < 0) return false;
    const next = main.indexOf('ipcMain.handle(', at + 10), body = main.slice(at, next < 0 ? undefined : next);
    return /fromApp\(event\)|APP_URL/.test(body) && !/fromPage\(event\)|PAGE_URL/.test(body);
  });
  assert.deepEqual(refused, [], 'the desktop refuses these from /next');
});

test('every Mission action /next asks the bridge for is one the desktop lets /next ask', async () => {
  const dir = new URL('../apps/web/src/next/', import.meta.url), main = await readFile(new URL('../apps/desktop/main.mjs', import.meta.url), 'utf8');
  let src = ''; for (const f of await readdir(dir)) if (/\.tsx?$/.test(f)) src += await readFile(new URL(f, dir), 'utf8');
  const asked = [...new Set([...src.matchAll(/\bmission\??\.?\(\s*["']([a-z][a-zA-Z]*)["']/g)].map(m => m[1]))];
  const allowed = JSON.parse(/const NEXT_MISSION = (\[[^\]]*\])/.exec(main)[1].replace(/'/g, '"'));
  assert.ok(['overview', 'answer', 'sprintCopies', 'sprintPreview', 'sprintClose', 'sprintApply'].every(a => asked.includes(a)), 'the waiting folder\'s and Folder sprints\' actions were found: ' + asked);
  assert.deepEqual(asked.filter(a => !allowed.includes(a)), [], 'the desktop refuses these from /next');
});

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
    // Row 100: a dropped File typed inode/directory stands for a folder (a page cannot make a real folder entry).
    DataTransferItem.prototype.webkitGetAsEntry = function () { return { isDirectory: this.getAsFile()?.type === 'inode/directory' }; };
    window.p9 = { droppedFolder: async f => f.name === 'slow' ? new Promise(r => { window.__slow = () => r({ path: '/data/slow', name: 'slow' }); }) : f.name === 'gone' ? { error: 'missing' } : { path: '/data/' + f.name, name: f.name }, chat: async (action, body) => {
      (window.__calls ||= []).push([action, body]);
      if (action === 'list') return { status: 200, body: { conversations: LIST, lists: { claude: { state: 'ok', at: 1, model: { current: 'deep', options: [{ value: 'deep', name: 'Deep' }, { value: 'quick', name: 'Quick' }] }, pickers: [] }, codex: { state: 'ok', at: 1, model: { current: 'gone', options: [{ value: 'fresh', name: 'Fresh' }] }, pickers: [] } } } };
      if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: 'P9 · Event Horizon', folder: '/w' }] } };
      if (action === 'agents') return { status: 200, body: { agents: [{ id: 'claude', name: 'Claude', modes: [{ name: 'Ask', tier: 1 }, { name: 'Free', tier: 4 }] }, { id: 'codex', name: 'Codex', modes: [] }] } };
      if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: 8 } };
      if (action === 'events' && body.only) return { status: 200, body: { events: HISTORY.filter(e => body.only.includes(e.conversation)), cursor: 8 } };
      if (action === 'prompt' && !body.text.startsWith('refuse') && !body.files?.some(f => f.name.startsWith('refuse'))) return { status: 202, body: {} };
      if (action === 'prompt') { await new Promise(r => (window.__holds ||= []).push(r)); return { status: 409, body: { error: 'turn-running' } }; }
      if (action === 'create') return { status: 201, body: { conversation: 'chat-new' } };
      if (action === 'deleteChat') { if (!window.__delOnce) { window.__delOnce = 1; await new Promise(r => (window.__delHolds ||= []).push(r)); } return { status: 503, body: { error: 'daemon-unavailable' } }; }
      return new Promise(() => {});
    } };
  }, { LIST, HISTORY: [...HISTORY, { ...ev(2, B, 'config', { model: { current: 'gone', options: [{ value: 'gone', name: 'gone' }] } }), at: 0 }] }); // Old chat reported gone before Codex's newer list
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  await page.getByText('Live commit is 4b33af2a.').waitFor({ timeout: 15000 }).catch(async e => { throw new Error(`${e.message}\npage errors: ${errors.join(' | ')}\nstatus: ${await page.locator('[data-slot="live-status"]').allInnerTexts()}\nbridge: ${await page.evaluate(() => Object.keys(window.p9 || {}).join())}\ncalls: ${await page.evaluate(() => JSON.stringify(window.__calls || []).slice(0, 800))}`); });
  for (const text of ['Read the deploy log', 'Reading it now.', 'Ran 2 steps', 'Turn ended: refusal', 'Deploy check', 'Old chat'])
    assert.ok(await page.getByText(text, { exact: true }).first().isVisible(), `shows ${text}`);
  assert.equal(await page.getByText('Recorded in the in-memory fake controller', { exact: false }).count(), 0, 'no fake chat is drawn');
  // The model menu shows the agent's live models (no fake ones, no Effort or Permission it does not have); a pick goes with the send.
  const trigger = page.locator('[data-slot="model-menu-trigger"]');
  assert.equal((await trigger.innerText()).trim(), 'Model', 'the chat has not reported a model: none is named');
  await trigger.click();
  const pop = page.locator('[data-slot="model-menu-popover"]');
  await pop.getByText('Quick', { exact: true }).waitFor();
  assert.equal(await pop.getByText('Model Large', { exact: false }).count(), 0, 'no fake model');
  assert.equal(await pop.locator('[data-effort]').count(), 0, 'no Effort the agent does not offer');
  await pop.getByText('Quick', { exact: true }).click();
  await page.locator('[data-slot="model-menu-note"]').getByText('Quick pending: it applies with your next message.').waitFor();
  await page.keyboard.press('Escape');
  assert.equal((await trigger.innerText()).trim(), 'Quick');
  // The Permission control is the agent's modes (PR 4a2); a loosened one asks first, in red, and Cancel keeps the mode.
  await trigger.click();
  await pop.locator('[data-slot="permissions-trigger"]').click();
  const panel = pop.locator('[data-slot="permissions-panel"]');
  assert.deepEqual(await panel.locator('[title]').evaluateAll(b => b.map(x => x.title)), ['Ask', 'Free']);
  await panel.locator('[title="Free"]').click();
  const askDlg = page.locator('[data-slot="mode-ask"]');
  await askDlg.waitFor();
  assert.equal(await askDlg.locator('h2').innerText(), 'Turn on Free for Claude?');
  assert.match(await askDlg.innerText(), /acts without asking first/);
  await askDlg.getByRole('button', { name: 'Cancel', exact: true }).click();
  await askDlg.waitFor({ state: 'detached' });
  assert.equal(await page.evaluate(() => localStorage.getItem('p9-mode:claude')), null, 'Cancel picks nothing');
  // "Turn on, don't show again" picks it and sets the old dialog's key, which Settings' warning switch clears.
  // Open the menu again if the dialog shut it; the Permission panel keeps its open state, so open it only if it is shut.
  if (!await pop.isVisible()) await trigger.click();
  const permBtn = pop.locator('[data-slot="permissions-trigger"]');
  if (await permBtn.getAttribute('aria-expanded') !== 'true') await permBtn.click();
  await panel.locator('[title="Free"]').click();
  await askDlg.getByRole('button', { name: "Turn on, don't show again" }).click();
  await askDlg.waitFor({ state: 'detached' });
  assert.deepEqual(await page.evaluate(() => [localStorage.getItem('p9-mode-ok:Free'), localStorage.getItem('p9-mode:claude')]), ['1', 'Free']);
  if (await pop.isVisible()) await page.keyboard.press('Escape');
  // Enter sends through the bridge and clears the box; a refused send comes back into it with the reason above.
  const box = page.locator('[data-slot="chat-dock"] textarea').first(), prompts = () => page.evaluate(() => window.__calls.filter(c => c[0] === 'prompt').map(c => c[1].text));
  await box.fill('send me');
  await box.press('Enter');
  await page.waitForFunction(() => window.__calls.some(c => c[0] === 'prompt'));
  assert.equal(await box.inputValue(), '');
  assert.deepEqual(await prompts(), ['send me']);
  assert.equal(await page.evaluate(() => window.__calls.find(c => c[0] === 'prompt')[1].model), 'quick', 'the pick went with it');
  assert.equal(await page.getByText('Recorded in the in-memory fake controller', { exact: false }).count(), 0, 'no fake reply');
  // Review #707 r1: two refused sends come back in the order sent, ahead of what was typed since.
  await box.fill('refuse a');
  await box.press('Enter');
  await box.fill('refuse b');
  await box.press('Enter');
  const refuseNext = async () => { await page.waitForFunction(() => window.__holds?.length); await page.evaluate(() => window.__holds.shift()()); };
  const boxHas = text => page.waitForFunction(t => document.querySelector('[data-slot="chat-dock"] textarea').value.includes(t), text);
  await page.waitForFunction(() => window.__holds?.length);
  await box.fill('new');
  await refuseNext();
  await page.getByText('Not sent: the agent is busy; it is back in the box.').waitFor();
  await refuseNext();
  await boxHas('refuse b');
  assert.equal(await box.inputValue(), 'refuse a\nrefuse b\nnew');
  assert.deepEqual(await prompts(), ['send me', 'refuse a', 'refuse b']);
  // Review #707 (split) r1 #2: the user goes on typing on a line that came back; the next one back never splits it.
  await box.fill('refuse c');
  await box.press('Enter');
  await box.fill('refuse d');
  await box.press('Enter');
  await refuseNext();
  await boxHas('refuse c');
  await box.fill((await box.inputValue()) + ' after review');
  await refuseNext();
  await boxHas('refuse d');
  assert.equal(await box.inputValue(), 'refuse c after review\nrefuse d');
  // PR 3b: paste, drop and the paperclip attach; the chips go with the send (files alone send), a refused send hands its
  // file back, and a fifth file is refused with the old screen's words.
  await box.fill('');
  const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
  const chipNames = () => page.locator('[data-slot="attach-chip"]').allInnerTexts().then(a => a.map(x => x.trim()));
  const put = (kind, files) => page.evaluate(({ kind, files }) => {
    const dt = new DataTransfer();
    for (const f of files) dt.items.add(new File([f.png ? Uint8Array.from(atob(f.png), c => c.charCodeAt(0)) : f.text], f.name, { type: f.type }));
    const at = kind === 'paste' ? document.querySelector('[data-slot="chat-dock"] textarea') : document.querySelector('[data-slot="chat-main"]');
    at.dispatchEvent(kind === 'paste' ? new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }) : new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }));
  }, { kind, files });
  await put('paste', [{ name: 'notes.txt', type: 'text/plain', text: 'hi' }]);
  await put('drop', [{ name: 'dot.png', type: 'image/png', png: PNG }]);
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByRole('button', { name: 'Attach file' }).first().click()]);
  await chooser.setFiles({ name: 'more.md', mimeType: 'text/markdown', buffer: Buffer.from('# more') });
  await page.waitForFunction(() => document.querySelectorAll('[data-slot="attach-chip"]').length === 3);
  assert.deepEqual(await chipNames(), ['notes.txt', 'dot.png', 'more.md']);
  await page.getByRole('button', { name: 'Remove more.md' }).click();
  await box.press('Enter');
  await page.waitForFunction(() => window.__calls.filter(c => c[0] === 'prompt').length === 6);
  const last = () => page.evaluate(() => window.__calls.filter(c => c[0] === 'prompt').at(-1)[1]);
  const sent = await last();
  assert.equal(sent.text, '', 'files alone send');
  assert.deepEqual(sent.files.map(f => [f.name, atob(f.data)]), [['notes.txt', 'hi']]);
  assert.equal(sent.images.length, 1);
  assert.match(sent.images[0].mimeType, /^image\//);
  assert.deepEqual(await chipNames(), [], 'the chips went with it');
  await put('paste', [{ name: 'keep.txt', type: 'text/plain', text: 'k' }]);
  await page.waitForFunction(() => document.querySelectorAll('[data-slot="attach-chip"]').length === 1);
  await box.fill('refuse e');
  await box.press('Enter');
  await refuseNext();
  await boxHas('refuse e');
  await page.waitForFunction(() => document.querySelectorAll('[data-slot="attach-chip"]').length === 1);
  assert.deepEqual(await chipNames(), ['keep.txt'], 'the refused file came back');
  // Review #718 r1b: two refused sends with files: the files come back in the order sent, as the text does, ahead of one
  // attached since.
  await box.fill('refuse f');
  await box.press('Enter');
  await put('paste', [{ name: 'g.txt', type: 'text/plain', text: 'g' }]);
  await page.waitForFunction(() => document.querySelectorAll('[data-slot="attach-chip"]').length === 1);
  await box.fill('refuse g');
  await box.press('Enter');
  await put('paste', [{ name: 'since.txt', type: 'text/plain', text: 's' }]);
  await page.waitForFunction(() => document.querySelectorAll('[data-slot="attach-chip"]').length === 1);
  await refuseNext();
  await refuseNext();
  await boxHas('refuse g');
  await page.waitForFunction(() => document.querySelectorAll('[data-slot="attach-chip"]').length === 3);
  assert.equal(await box.inputValue(), 'refuse f\nrefuse g');
  assert.deepEqual(await chipNames(), ['keep.txt', 'g.txt', 'since.txt']);
  for (const n of ['g.txt', 'since.txt']) await page.getByRole('button', { name: 'Remove ' + n }).click();
  // Review #718 r2b: a returned file the user removed no longer counts, so the next one comes back ahead of a file
  // attached since, as its text does.
  await box.fill('refuse h');
  await box.press('Enter');
  await put('paste', [{ name: 'h2.txt', type: 'text/plain', text: 'h' }]);
  await page.waitForFunction(() => document.querySelectorAll('[data-slot="attach-chip"]').length === 1);
  await box.fill('refuse i');
  await box.press('Enter');
  await refuseNext();
  await boxHas('refuse h');
  await page.waitForFunction(() => document.querySelectorAll('[data-slot="attach-chip"]').length === 1);
  await page.getByRole('button', { name: 'Remove keep.txt' }).click();
  await put('paste', [{ name: 'new.txt', type: 'text/plain', text: 'n' }]);
  await page.waitForFunction(() => document.querySelectorAll('[data-slot="attach-chip"]').length === 1);
  await refuseNext();
  await boxHas('refuse i');
  await page.waitForFunction(() => document.querySelectorAll('[data-slot="attach-chip"]').length === 2);
  assert.equal(await box.inputValue(), 'refuse h\nrefuse i');
  assert.deepEqual(await chipNames(), ['h2.txt', 'new.txt']);
  for (const n of ['h2.txt', 'new.txt']) await page.getByRole('button', { name: 'Remove ' + n }).click();
  // Review #718 r1c: two refused messages of files alone come back in the order sent (no text marks where they go).
  await box.fill('');
  for (const n of ['refuse1.txt', 'refuse2.txt']) {
    await put('paste', [{ name: n, type: 'text/plain', text: n }]);
    await page.waitForFunction(() => document.querySelectorAll('[data-slot="attach-chip"]').length === 1);
    await box.press('Enter');
    await page.waitForFunction(() => document.querySelectorAll('[data-slot="attach-chip"]').length === 0);
  }
  await refuseNext();
  await page.waitForFunction(() => document.querySelectorAll('[data-slot="attach-chip"]').length === 1);
  await refuseNext();
  await page.waitForFunction(() => document.querySelectorAll('[data-slot="attach-chip"]').length === 2);
  assert.deepEqual(await chipNames(), ['refuse1.txt', 'refuse2.txt']);
  for (const n of ['refuse1.txt', 'refuse2.txt']) await page.getByRole('button', { name: 'Remove ' + n }).click();
  // Row 98: two refused sends of three pictures each. The box takes the first; the second would make it six pictures, over
  // the four one message may carry, so it waits whole and comes into the box once the box is sent.
  const dots = n => [1, 2, 3].map(i => ({ name: `${n}${i}.png`, type: 'image/png', png: PNG }));
  for (const n of ['l', 'm']) {
    await put('drop', dots(n));
    await page.waitForFunction(() => document.querySelectorAll('[data-slot="attach-chip"]').length === 3);
    await box.fill('refuse ' + n);
    await box.press('Enter');
    await page.waitForFunction(() => document.querySelectorAll('[data-slot="attach-chip"]').length === 0);
  }
  await refuseNext();
  await boxHas('refuse l');
  await refuseNext();
  await page.getByText('1 more handed-back message waits. It goes in the box after this one is sent.').waitFor();
  assert.equal(await box.inputValue(), 'refuse l');
  assert.deepEqual(await chipNames(), ['l1.png', 'l2.png', 'l3.png']);
  await box.fill('sent l');
  await box.press('Enter');
  await boxHas('refuse m');
  assert.deepEqual(await chipNames(), ['m1.png', 'm2.png', 'm3.png'], 'the waiting one came in whole');
  assert.equal(await page.getByText('more handed-back message').count(), 0);
  assert.equal((await last()).images.length, 3, 'the box went with its own three');
  for (const n of ['m1.png', 'm2.png', 'm3.png']) await page.getByRole('button', { name: 'Remove ' + n }).click();
  await box.fill('');
  // #828 r1: a refused send over a limit on its own comes back into the empty box to be cut, never out of reach.
  const BIG = 'refuse ' + 'y'.repeat(100_000); // the bridge here refuses only what starts 'refuse'
  await box.fill(BIG);
  await box.press('Enter');
  await page.waitForFunction(() => document.querySelector('[data-slot="chat-dock"] textarea').value === '');
  await refuseNext();
  await page.waitForFunction(n => document.querySelector('[data-slot="chat-dock"] textarea').value.length === n, BIG.length);
  assert.equal(await page.locator('[data-slot="waiting-status"]').count(), 0, 'it came back, it does not wait');
  // A box emptied by hand takes the next waiting one at once (nothing waits behind a box that cannot be sent).
  await box.fill('');
  for (const n of ['n', 'o']) {
    await put('drop', dots(n));
    await page.waitForFunction(() => document.querySelectorAll('[data-slot="attach-chip"]').length === 3);
    await box.fill('refuse ' + n);
    await box.press('Enter');
    await page.waitForFunction(() => document.querySelectorAll('[data-slot="attach-chip"]').length === 0);
  }
  await refuseNext();
  await boxHas('refuse n');
  await refuseNext();
  await page.locator('[data-slot="waiting-status"]').waitFor();
  for (const n of ['n1.png', 'n2.png', 'n3.png']) await page.getByRole('button', { name: 'Remove ' + n }).click();
  await box.fill('');
  await boxHas('refuse o');
  assert.deepEqual(await chipNames(), ['o1.png', 'o2.png', 'o3.png']);
  for (const n of ['o1.png', 'o2.png', 'o3.png']) await page.getByRole('button', { name: 'Remove ' + n }).click();
  await box.fill('');
  // Review #718 r2c: the user edits a returned message so it no longer starts the box; the next one back puts its text
  // and its file first together, never its text first and its file second.
  for (const n of ['j', 'k']) {
    await put('paste', [{ name: n + '.txt', type: 'text/plain', text: n }]);
    await page.waitForFunction(() => document.querySelectorAll('[data-slot="attach-chip"]').length === 1);
    await box.fill('refuse ' + n);
    await box.press('Enter');
    await page.waitForFunction(() => document.querySelectorAll('[data-slot="attach-chip"]').length === 0);
  }
  await refuseNext();
  await boxHas('refuse j');
  await box.fill('changed j');
  await refuseNext();
  await boxHas('refuse k');
  await page.waitForFunction(() => document.querySelectorAll('[data-slot="attach-chip"]').length === 2);
  assert.equal(await box.inputValue(), 'refuse k\nchanged j');
  assert.deepEqual(await chipNames(), ['k.txt', 'j.txt']);
  for (const n of ['j.txt', 'k.txt']) await page.getByRole('button', { name: 'Remove ' + n }).click();
  await box.fill('');
  await put('paste', [{ name: 'keep.txt', type: 'text/plain', text: 'k' }]);
  await page.waitForFunction(() => document.querySelectorAll('[data-slot="attach-chip"]').length === 1);
  await put('paste', ['a', 'b', 'c', 'd'].map(n => ({ name: n + '.txt', type: 'text/plain', text: n })));
  await page.getByText('Not attached: Four files a message at most.').waitFor();
  assert.deepEqual(await chipNames(), ['keep.txt', 'a.txt', 'b.txt', 'c.txt']);
  // A big text paste that cannot attach (four files already) goes in as text where it was pasted; Ctrl+Shift+V keeps
  // a big paste as text (the page leaves the paste to the browser).
  const LONG = 'x'.repeat(6000);
  const pasteText = (text, plainKey = false) => page.evaluate(({ text, plainKey }) => {
    const ta = document.querySelector('[data-slot="chat-dock"] textarea'), dt = new DataTransfer();
    dt.setData('text/plain', text);
    if (plainKey) ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'V', code: 'KeyV', ctrlKey: true, shiftKey: true, bubbles: true }));
    return ta.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
  }, { text, plainKey });
  await box.fill('ab');
  await box.evaluate(ta => ta.setSelectionRange(1, 1));
  assert.equal(await pasteText(LONG), false, 'a big paste is taken to attach');
  await boxHas('a' + LONG + 'b');
  assert.deepEqual(await chipNames(), ['keep.txt', 'a.txt', 'b.txt', 'c.txt'], 'the four files stay');
  assert.equal(await pasteText(LONG, true), true, 'Ctrl+Shift+V leaves it to paste as text');
  for (const n of ['keep.txt', 'a.txt', 'b.txt', 'c.txt']) await page.getByRole('button', { name: 'Remove ' + n }).click();
  // A send while a file still reads is refused, so the text never leaves without it.
  await page.evaluate(() => {
    const read = FileReader.prototype.readAsDataURL, held = new Promise(r => { window.__release = r; });
    FileReader.prototype.readAsDataURL = function (blob) { held.then(() => read.call(this, blob)); };
  });
  await box.fill('see the log');
  await put('paste', [{ name: 'slow.txt', type: 'text/plain', text: 'slow' }]);
  const before = await page.evaluate(() => window.__calls.filter(c => c[0] === 'prompt').length);
  await box.press('Enter');
  await page.getByText('Still adding a file or folder. Send again in a moment.').waitFor();
  assert.equal(await page.evaluate(() => window.__calls.filter(c => c[0] === 'prompt').length), before, 'nothing sent while it reads');
  assert.equal(await box.inputValue(), 'see the log', 'the text stays in the box');
  await page.evaluate(() => window.__release());
  await page.waitForFunction(() => document.querySelectorAll('[data-slot="attach-chip"]').length === 1);
  await box.press('Enter');
  // Sends go one at a time and this page's prompts wait to be refused: let the older ones go until this one is asked.
  await page.waitForFunction(() => { (window.__holds || []).splice(0).forEach(r => r()); return window.__calls.some(c => c[0] === 'prompt' && c[1].text === 'see the log'); }, null, { polling: 50 });
  const withFile = await page.evaluate(() => window.__calls.find(c => c[0] === 'prompt' && c[1].text === 'see the log')[1]);
  assert.equal(withFile.text, 'see the log');
  assert.deepEqual(withFile.files.map(f => [f.name, atob(f.data)]), [['slow.txt', 'slow']], 'the text and the file go together');
  // The rail picked on one chat does not empty another agent's menu; a model the agent no longer lists is named as it is.
  await trigger.click();
  await pop.getByRole('button', { name: 'Claude', exact: true }).click();
  await page.keyboard.press('Escape');
  await page.getByText('Old chat', { exact: true }).first().click();
  await page.waitForFunction(() => document.querySelector('[data-slot="model-menu-trigger"]')?.innerText.trim() === 'gone');
  await trigger.click();
  // Old chat has no message, so it may change agent: the Claude rail still picked lists Claude's models, and its own rail its own.
  await pop.getByText('Quick', { exact: true }).waitFor();
  await pop.getByRole('button', { name: 'Codex', exact: true }).click();
  await pop.getByText('Fresh', { exact: true }).waitFor();
  assert.equal(await pop.locator('[data-slot="model-menu-note"]').innerText(), 'This chat was on gone, which Codex no longer lists. Pick one of these.');
  // Picking another agent's model replaces the chat; a file chosen in a picker opened while it changes over lands in the
  // new chat's box.
  await pop.getByRole('button', { name: 'Claude', exact: true }).click();
  await pop.getByText('Deep', { exact: true }).click();
  await page.waitForFunction(() => window.__delHolds?.length === 1);
  await page.keyboard.press('Escape');
  const [late] = await Promise.all([page.waitForEvent('filechooser'), page.getByRole('button', { name: 'Attach file' }).first().click()]);
  await page.evaluate(() => window.__delHolds.splice(0).forEach(r => r()));
  await page.waitForFunction(() => document.querySelector('[data-slot="model-menu-trigger"]')?.innerText.trim() === 'Deep');
  await late.setFiles({ name: 'late.md', mimeType: 'text/markdown', buffer: Buffer.from('# late') });
  await page.getByText('late.md', { exact: true }).waitFor({ timeout: 5000 });
  assert.deepEqual(await page.locator('[data-slot="attach-chip"]').allInnerTexts().then(a => a.map(x => x.trim())), ['late.md']);
  // The delete never got through, so Old chat is still listed: a file added there once it is opened again stays there.
  await page.getByText('Old chat', { exact: true }).first().click();
  await page.waitForFunction(() => !document.querySelector('[data-slot="attach-chip"]'));
  const [back] = await Promise.all([page.waitForEvent('filechooser'), page.getByRole('button', { name: 'Attach file' }).first().click()]);
  await back.setFiles({ name: 'old.md', mimeType: 'text/markdown', buffer: Buffer.from('# old') });
  await page.getByText('old.md', { exact: true }).waitFor({ timeout: 5000 });
  assert.deepEqual(await page.locator('[data-slot="attach-chip"]').allInnerTexts().then(a => a.map(x => x.trim())), ['old.md']);
  // Row 100: a dropped folder goes in the box as its path line, a file dropped with it is still attached, a refused one
  // says why, and the line goes with the send.
  await box.fill('look here');
  await put('drop', [{ name: 'proj', type: 'inode/directory', text: '' }, { name: 'note.txt', type: 'text/plain', text: 'n' }]);
  await boxHas('Folder: /data/proj');
  await page.getByText('note.txt', { exact: true }).waitFor({ timeout: 5000 });
  assert.equal(await box.inputValue(), 'look here\nFolder: /data/proj');
  await put('drop', [{ name: 'gone', type: 'inode/directory', text: '' }]);
  await page.getByText('Not added: that folder is not there any more.').waitFor();
  assert.equal(await box.inputValue(), 'look here\nFolder: /data/proj', 'a refused folder adds nothing');
  // A folder that goes in clears the old folder refusal; one over the text cap is refused, like a quote.
  await put('drop', [{ name: 'docs', type: 'inode/directory', text: '' }]);
  await boxHas('Folder: /data/docs');
  await page.getByText('Not added: that folder is not there any more.').waitFor({ state: 'detached' });
  const full = 'x'.repeat(MAX_TEXT - 5);
  await box.fill(full);
  await put('drop', [{ name: 'proj', type: 'inode/directory', text: '' }]);
  await page.getByText(/^Not added: with what is in the box, it would be over the/).waitFor();
  assert.equal(await box.inputValue(), full, 'a folder over the cap adds nothing');
  await box.fill('look here');
  await put('drop', [{ name: 'docs', type: 'inode/directory', text: '' }]);
  await boxHas('look here\nFolder: /data/docs');
  await page.getByText(/^Not added: with what is in the box, it would be over the/).waitFor({ state: 'detached' });
  await box.fill('look here\nFolder: /data/proj');
  // A send made while a folder's path is still being looked up waits for it, like a file still being read.
  const folderSends = (await prompts()).length;
  await put('drop', [{ name: 'slow', type: 'inode/directory', text: '' }]);
  await page.waitForFunction(() => window.__slow);
  await box.press('Enter');
  await page.getByText('Still adding a file or folder. Send again in a moment.').waitFor();
  assert.equal((await prompts()).length, folderSends, 'nothing sent while the folder is looked up');
  await page.evaluate(() => window.__slow());
  await boxHas('Folder: /data/slow');
  await box.press('Enter');
  await page.waitForFunction(() => window.__calls.some(c => c[0] === 'prompt' && c[1].text === 'look here\nFolder: /data/proj\nFolder: /data/slow'));
  assert.deepEqual(errors, []);
});

test('quote context: the sentence around a pick, the nearest match, and the line it sends', () => {
  const f = 'First one here. The second has the pick inside it, see. Third comes after.\nA new line.';
  const at = (w) => f.indexOf(w);
  assert.deepEqual(quoteContext(f, at('the pick'), 8), { before: 'The second has ', after: ' inside it, see.' });
  // A pick that starts or ends a sentence takes the whole one next to it on that side.
  assert.deepEqual(quoteContext(f, at('Third'), 5), { before: 'The second has the pick inside it, see. ', after: ' comes after.' });
  assert.deepEqual(quoteContext(f, at('see.'), 4), { before: 'The second has the pick inside it, ', after: ' Third comes after.' });
  assert.deepEqual(quoteContext(f, 0, f.length), {}, 'the whole reply has no context');
  assert.equal(quoteContext('x'.repeat(900) + 'pick', 900, 4).before.length, 300, 'a side is at most 300 characters');
  assert.equal(nearestAt('ab ab ab', 'ab', 4), 3);
  assert.equal(nearestAt('ab ab ab', 'ab', 7), 6);
  assert.equal(nearestAt('changed', 'gone', 0), -1);
  assert.equal(quoted([{ text: 'the pick', before: 'The second has ', after: ' inside it.', comment: 'why?' }], 'go'), '> the pick\n\nContext: "The second has [quoted part] inside it."\n\nwhy?\n\ngo');
  assert.equal(quoted([{ text: 'all of it', comment: '' }], 'go'), '> all of it\n\ngo', 'a quote with no context sends as before');
});

// A reply is drawn as Markdown (helpers.mjs mdReply, as the old screen draws it): bold, a list, a table, a coloured code
// block with Copy, a link that opens through main with its host shown, and raw HTML as text. A pick across the bold word
// reads as drawn ("Here is bold text."), not as the separate pieces the page holds.
test('/next live: a reply is drawn as Markdown; a pick across a bold word quotes the words as they read', { timeout: 60000 }, async (t) => {
  const server = http.createServer(async (req, res) => {
    let f = path.join(distDir, new URL(req.url, 'http://x').pathname);
    try { if ((await stat(f)).isDirectory()) f = path.join(f, 'index.html'); res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); res.end(await readFile(f)); } catch { res.writeHead(404); res.end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1100, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message)); page.on('console', m => m.type() === 'error' && errors.push('console: ' + m.text()));
  const reply = 'Here is **bold** text.\n\n- one\n- two\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n```js\nconst x = 1\n```\n\nSee [the docs](https://example.com/docs) <img src=x onerror="window.__pwned=1">';
  const history = [ev(1, A, 'user', { text: 'Show me' }), chunk(2, A, reply), ev(3, A, 'turn-end', { stopReason: 'end_turn' })];
  await page.addInitScript(({ LIST, history }) => {
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (s) => { (window.__copied ||= []).push(s); } } });
    window.p9 = {
      openLink: async (url) => { (window.__opened ||= []).push(url); },
      chat: async (action, body) => {
        (window.__calls ||= []).push([action, body]);
        if (action === 'list') return { status: 200, body: { conversations: LIST, lists: {} } };
        if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: 'P9 · Event Horizon', folder: '/w' }] } };
        if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: 3 } };
        if (action === 'events' && body.only) return { status: 200, body: { events: history.filter(e => body.only.includes(e.conversation)), cursor: 3 } };
        if (action === 'prompt') return { status: 202, body: {} };
        return new Promise(() => {});
      },
    };
  }, { LIST, history });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  const md = page.locator('[data-reply] [data-md]');
  await md.locator('strong').waitFor({ timeout: 15000 });
  assert.equal(await md.locator('strong').innerText(), 'bold');
  assert.deepEqual(await md.locator('li').allInnerTexts(), ['one', 'two']);
  assert.deepEqual(await md.locator('td').allInnerTexts(), ['1', '2']);
  await md.locator('pre code [class^="cc-"]').first().waitFor({ timeout: 10000 });
  assert.equal(await md.locator('a.link').getAttribute('href'), 'https://example.com/docs');
  assert.equal(await md.locator('.link-host').innerText(), '(example.com)');
  assert.equal(await page.locator('[data-reply] img').count(), 0, 'raw HTML is not drawn');
  assert.match(await md.innerText(), /<img src=x onerror=/);
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT markdown ' + (await page.locator('[data-reply]').screenshot()).toString('base64'));
  // Copy copies the block and says so; the link asks first, showing the whole address, then opens through main.
  await md.locator('[data-copycode]').click();
  await page.waitForFunction(() => window.__copied?.length === 1);
  assert.equal((await page.evaluate(() => window.__copied[0])).trimEnd(), 'const x = 1');
  await md.getByText('Copied', { exact: true }).waitFor();
  const ask = page.locator('[data-slot="link-ask"]');
  await md.locator('a.link').click();
  await ask.getByText('https://example.com/docs', { exact: true }).waitFor();
  await ask.getByRole('button', { name: 'Cancel' }).click();
  await ask.waitFor({ state: 'detached' });
  assert.equal(await page.evaluate(() => window.__opened?.length ?? 0), 0, 'Cancel opens nothing');
  await md.locator('a.link').click();
  await ask.getByRole('button', { name: "Open, don't ask again" }).click();
  await page.waitForFunction(() => window.__opened?.length === 1);
  assert.equal(await page.evaluate(() => localStorage.getItem('p9-link-ok')), '1');
  await md.locator('a.link').click();
  await page.waitForFunction(() => window.__opened?.length === 2);
  assert.equal(await ask.count(), 0, 'no question once told not to ask');
  assert.deepEqual(await page.evaluate(() => window.__opened), ['https://example.com/docs', 'https://example.com/docs']);
  // A pick from "Here" to "text." spans three text nodes; the chip and the sent quote read it as one sentence.
  await page.evaluate(() => {
    const el = document.querySelector('[data-reply]'), w = document.createTreeWalker(el.querySelector('p'), NodeFilter.SHOW_TEXT), nodes = [];
    for (let n = w.nextNode(); n; n = w.nextNode()) nodes.push(n);
    const r = document.createRange(); r.setStart(nodes[0], 0); r.setEnd(nodes.at(-1), nodes.at(-1).data.length);
    getSelection().removeAllRanges(); getSelection().addRange(r);
    el.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
  });
  await page.locator('[data-slot="comment-pop"]').click();
  const boxIn = page.locator('[data-slot="quote-box"] textarea');
  await boxIn.fill('why bold?');
  await boxIn.press('Enter');
  await page.locator('[data-slot="quote-chip"]').first().waitFor();
  assert.equal((await page.locator('[data-slot="quote-chip"]').innerText()).trim(), '“Here is bold text.” · why bold?');
  await page.getByTitle('Show the quoted reply').click();
  assert.equal(await page.evaluate(() => [...CSS.highlights.get('p9-quote-flash') ?? []].map(r => r.toString()).join()), 'Here is bold text.', 'the flash covers the words as drawn');
  const box = page.locator('[data-slot="chat-dock"] textarea').first();
  await box.fill('go');
  await box.press('Enter');
  await page.waitForFunction(() => window.__calls.some(c => c[0] === 'prompt'));
  assert.match(await page.evaluate(() => window.__calls.find(c => c[0] === 'prompt')[1].text), /^> Here is bold text\.\n\n/);
  assert.equal(await page.evaluate(() => window.__pwned), undefined);
  assert.deepEqual(errors, []);
});

test('/next quotes a reply or the part selected, with a comment, and sends it as quoted lines', { timeout: 60000 }, async (t) => {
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
  await page.addInitScript(({ LIST, HISTORY }) => {
    const into = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = function (o) { if (this.dataset?.reply) (window.__jumps ||= []).push(this.textContent); return into.call(this, o); };
    window.p9 = { chat: async (action, body) => {
      (window.__calls ||= []).push([action, body]);
      if (action === 'list') return { status: 200, body: { conversations: LIST, lists: {} } };
      if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: 'P9 · Event Horizon', folder: '/w' }] } };
      if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: 8 } };
      if (action === 'events' && body.only) return { status: 200, body: { events: HISTORY.filter(e => body.only.includes(e.conversation)), cursor: 8 } };
      if (action === 'prompt' && body.text.includes('hold')) return (window.__gate ||= new Promise(r => { window.__open = r; })).then(() => ({ status: 409, body: { error: 'turn-running' } }));
      if (action === 'prompt') return body.text.includes('refuse') ? { status: 409, body: { error: 'turn-running' } } : { status: 202, body: {} };
      return new Promise(() => {});
    } };
  }, { LIST, HISTORY: [...HISTORY, ev(9, A, 'approval', { request: 'r1', toolCall: { title: 'Edit a.ts', content: [{ type: 'diff', path: 'a.ts', oldText: 'old', newText: 'new' }] }, options: [{ optionId: 'y', name: 'Allow', kind: 'allow_once' }] })] });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  await page.getByText('Reading it now.', { exact: true }).waitFor({ timeout: 15000 });
  // An approval's text goes once it is answered, so it offers no Quote and no Comment over a selection.
  await page.getByText('+ new').first().waitFor();
  assert.equal(await page.getByRole('button', { name: 'Quote this reply' }).count(), 2, 'the two replies only');
  assert.equal(await page.locator('[data-reply]').evaluateAll(a => a.filter(e => e.textContent.includes('+ new')).length), 0);
  const chips = () => page.locator('[data-slot="quote-chip"]').allInnerTexts().then(a => a.map(x => x.trim()));
  const boxIn = page.locator('[data-slot="quote-box"] textarea');
  // A closed box fades out before it leaves the page; the next one opens only after, so the box is always one.
  const gone = () => page.waitForFunction(() => !document.querySelector('[data-slot="quote-box"]'));
  // Add, Save, Cancel and Esc hand the cursor back to the message box, to type on.
  const focusIn = () => page.evaluate(() => document.activeElement === document.querySelector('[data-slot="chat-dock"] textarea[aria-label="Message composer"]'));
  // Quote on a whole reply: the box opens, Enter adds the chip with its comment.
  await page.getByRole('button', { name: 'Quote this reply' }).first().click();
  await boxIn.fill('why?');
  await boxIn.press('Enter');
  await gone();
  await page.locator('[data-slot="quote-chip"]').first().waitFor();
  assert.deepEqual(await chips(), ['“Reading it now.” · why?']);
  assert.equal(await focusIn(), true, 'after Add the cursor is back in the message box');
  // Part of a reply selected: a Comment button over it, which opens the same box; Esc closes it adding nothing.
  const pick = () => page.evaluate(() => {
    const el = document.querySelector('[data-reply]'), node = document.createTreeWalker(el, NodeFilter.SHOW_TEXT).nextNode(), r = document.createRange();
    r.setStart(node, 0); r.setEnd(node, 7); getSelection().removeAllRanges(); getSelection().addRange(r);
    el.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
  });
  await pick();
  await page.locator('[data-slot="comment-pop"]').click();
  await boxIn.fill('dropped');
  await boxIn.press('Escape');
  await gone();
  assert.equal(await focusIn(), true, 'after Esc the cursor is back in the message box');
  assert.equal(await page.locator('[data-slot="comment-pop"]').count(), 0, 'the button goes with the box');
  assert.equal((await chips()).length, 1, 'Esc adds nothing');
  await pick();
  await page.locator('[data-slot="comment-pop"]').click();
  await boxIn.fill('this word');
  await boxIn.press('Enter');
  await gone();
  await page.waitForFunction(() => document.querySelectorAll('[data-slot="quote-chip"]').length === 2);
  assert.deepEqual(await chips(), ['“Reading it now.” · why?', '“Reading” · this word']);
  // The pencil edits a chip's comment; its text jumps to the reply; x removes it.
  await page.getByRole('button', { name: 'Edit the comment' }).first().click();
  assert.equal(await boxIn.inputValue(), 'why?');
  await boxIn.fill('why now?');
  await page.locator('[data-slot="quote-box"]').getByRole('button', { name: 'Save', exact: true }).click();
  await gone();
  await page.waitForFunction(() => document.querySelector('[data-slot="quote-chip"]')?.innerText.includes('why now?'));
  assert.equal(await focusIn(), true, 'after Save the cursor is back in the message box');
  await page.getByTitle('Show the quoted reply').first().click();
  assert.deepEqual(await page.evaluate(() => window.__jumps || []), ['Reading it now.'], 'the chip scrolls to its reply');
  await page.getByRole('button', { name: 'Remove quote' }).nth(1).click();
  assert.deepEqual(await chips(), ['“Reading it now.” · why now?']);
  const box = page.locator('[data-slot="chat-dock"] textarea').first();
  const prompts = () => page.evaluate(() => window.__calls.filter(c => c[0] === 'prompt').map(c => c[1].text));
  // Clicking away keeps what was typed, for a new quote and for an edit.
  await page.getByRole('button', { name: 'Quote this reply' }).nth(1).click();
  await boxIn.fill('kept');
  await box.click();
  await gone();
  assert.deepEqual(await chips(), ['“Reading it now.” · why now?', '“Live commit is 4b33af2a.” · kept']);
  await page.getByRole('button', { name: 'Edit the comment' }).nth(1).click();
  await boxIn.fill('kept again');
  await box.click();
  await gone();
  assert.equal((await chips())[1], '“Live commit is 4b33af2a.” · kept again');
  await page.getByRole('button', { name: 'Remove quote' }).nth(1).click();
  // Save checks the one-message limit as Add does: the box stays open and the chip keeps its comment.
  await box.fill('x'.repeat(99960));
  await page.getByRole('button', { name: 'Edit the comment' }).first().click();
  await boxIn.fill('y'.repeat(100));
  await boxIn.press('Enter');
  await page.getByText('Not saved: with what is in the box', { exact: false }).waitFor();
  assert.equal(await boxIn.count(), 1, 'the box stays open');
  await boxIn.press('Escape');
  await gone();
  assert.deepEqual(await chips(), ['“Reading it now.” · why now?']);
  // A slash command goes alone; its quotes stay in the box.
  await box.fill('/goal status');
  await box.press('Enter');
  await page.waitForFunction(() => window.__calls.some(c => c[0] === 'prompt'));
  assert.deepEqual(await prompts(), ['/goal status']);
  assert.deepEqual(await chips(), ['“Reading it now.” · why now?'], 'the quote waits for the next message');
  // A refused send gives back its words as typed and its quotes as chips.
  await box.fill('refuse this');
  await box.press('Enter');
  await page.waitForFunction(() => document.querySelectorAll('[data-slot="quote-chip"]').length === 1 && window.__calls.filter(c => c[0] === 'prompt').length === 2);
  await page.waitForFunction(() => document.querySelector('[data-slot="chat-dock"] textarea').value === 'refuse this');
  assert.equal((await prompts())[1], '> Reading it now.\n\nwhy now?\n\nrefuse this');
  assert.deepEqual(await chips(), ['“Reading it now.” · why now?']);
  // Sent as '> ' lines, then the comment, then what was typed; the chips clear.
  await box.fill('go on');
  await box.press('Enter');
  await page.waitForFunction(() => window.__calls.filter(c => c[0] === 'prompt').length === 3);
  assert.equal((await prompts())[2], '> Reading it now.\n\nwhy now?\n\ngo on');
  assert.deepEqual(await chips(), [], 'the chips went with the message');
  // A part picked out of a reply carries the sentence around it as context; its chip flashes that part in the reply.
  // A scroll while the words are still in sight (the follow after a send) keeps the Comment button over them.
  await pick();
  await page.locator('[data-slot="comment-pop"]').waitFor();
  await page.locator('[data-slot="thread-scroll"]').evaluate(el => el.dispatchEvent(new Event('scroll')));
  await page.waitForTimeout(100);
  assert.equal(await page.locator('[data-slot="comment-pop"]').count(), 1, 'a scroll that leaves the words in sight keeps the Comment button');
  await page.locator('[data-slot="comment-pop"]').click();
  await boxIn.fill('this one');
  await boxIn.press('Enter');
  await gone();
  await page.getByTitle('Show the quoted reply').first().click();
  assert.equal(await page.evaluate(() => [...CSS.highlights.get('p9-quote-flash') ?? []].map(r => r.toString()).join()), 'Reading', 'the picked part flashes');
  await page.waitForFunction(() => !CSS.highlights.has('p9-quote-flash'), null, { timeout: 3000 });
  await box.fill('and');
  await box.press('Enter');
  await page.waitForFunction(() => window.__calls.filter(c => c[0] === 'prompt').length === 4);
  assert.equal((await prompts())[3], '> Reading\n\nContext: "[quoted part] it now."\n\nthis one\n\nand');
  // Two quoted sends refused late, while a newer chip of the same reply is being edited: the words come back in order,
  // the chips in send order ahead of the newer one, and the open pencil still saves the chip it was opened on.
  const quote = async (n, c) => { await page.getByRole('button', { name: 'Quote this reply' }).nth(n).click(); await boxIn.fill(c); await boxIn.press('Enter'); await gone(); };
  await quote(0, 'a');
  await box.fill('hold one');
  await box.press('Enter');
  await quote(1, 'b');
  await box.fill('hold two');
  await box.press('Enter');
  await page.waitForFunction(() => window.__open);
  await quote(0, 'c');
  await page.getByRole('button', { name: 'Edit the comment' }).first().click();
  await boxIn.fill('c2');
  await page.evaluate(() => window.__open());
  await page.waitForFunction(() => document.querySelector('[data-slot="chat-dock"] textarea').value === 'hold one\nhold two');
  assert.deepEqual(await chips(), ['“Reading it now.” · a', '“Live commit is 4b33af2a.” · b', '“Reading it now.” · c']);
  await boxIn.press('Enter');
  await gone();
  assert.deepEqual(await chips(), ['“Reading it now.” · a', '“Live commit is 4b33af2a.” · b', '“Reading it now.” · c2'], 'the edit lands on its own chip');
  // A long comment cuts the chip's words, never its pencil: a real click on it opens the comment.
  const long = 'a much longer comment that runs past the width of a chip';
  await quote(1, long);
  const fits = await page.evaluate(() => {
    const chip = [...document.querySelectorAll('[data-slot="quote-chip"]')].at(-1);
    const pen = chip.querySelector('[aria-label="Edit the comment"]').getBoundingClientRect();
    const box = chip.getBoundingClientRect();
    return pen.width > 0 && pen.left >= box.left && pen.right <= box.right;
  });
  assert.ok(fits, 'the whole pencil sits inside its chip');
  await page.getByRole('button', { name: 'Edit the comment' }).last().click({ timeout: 3000 });
  assert.equal(await boxIn.inputValue(), long);
  await boxIn.press('Escape');
  await gone();
  assert.deepEqual(errors, []);
});

test('/next live: a chat starts with no sample chips; an artifact opens in its frame from its chip or its row, which add no chip', { timeout: 60000 }, async (t) => {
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
  const art = ev(9, A, 'update', { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Here:\n\n```html artifact Demo page\n<p>x</p>\n```\n' }, messageId: 'm3' });
  const react = ev(10, A, 'update', { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '\n```jsx artifact Counter\nexport default function Counter() { return <p>drawn by react</p> }\n```\nThat is all.' }, messageId: 'm3' });
  await page.addInitScript(({ LIST, HISTORY }) => {
    window.p9 = { chat: async (action, body) => {
      (window.__calls ||= []).push([action, body]);
      if (action === 'list') return { status: 200, body: { conversations: LIST, lists: {} } };
      if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: 'P9 · Event Horizon', folder: '/w' }] } };
      if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: 9 } };
      if (action === 'events' && body.only) return { status: 200, body: { events: HISTORY.filter(e => body.only.includes(e.conversation)), cursor: 9 } };
      if (action === 'prompt') return { status: 202, body: {} };
      return new Promise(() => {});
    } };
  }, { LIST, HISTORY: [...HISTORY, art, react] });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  await page.getByText('Reading it now.', { exact: true }).waitFor({ timeout: 15000 });
  // Every chip in the box has a remove button.
  const chipsIn = () => page.locator('[data-slot="chat-dock"]').getByRole('button', { name: /^Remove/ }).count();
  assert.equal(await chipsIn(), 0, 'a live chat starts with no sample chips');
  await page.getByRole('button', { name: 'Artifacts (2)' }).click();
  assert.equal(await page.getByText('```html', { exact: false }).count(), 0, 'the block is not shown as raw text');
  const view = page.locator('[data-slot="artifact-view"]');
  // Drawn means the frame's own page took the artifact and showed it (a wrong page or runtime address leaves it empty).
  const opens = async (what, title = 'Demo page', shows = 'x') => {
    await view.waitFor();
    assert.equal(await view.getByRole('heading', { name: title }).count(), 1, what + ': titled');
    assert.equal(await view.locator('iframe').getAttribute('sandbox'), 'allow-scripts', what + ': in the sandboxed frame');
    await page.frameLocator('[data-slot="artifact-view"] iframe').getByText(shows, { exact: true }).waitFor({ timeout: 15000 });
    assert.equal(await view.getByRole('alert').count(), 0, what + ': no error under it');
    await page.keyboard.press('Escape');
    await view.waitFor({ state: 'detached' });
  };
  await page.getByRole('button', { name: 'Open the artifact Demo page' }).click();
  await opens('its chip in the reply');
  const row = page.locator('[data-slot="artifacts-panel"]').getByRole('button', { name: 'Demo page HTML', exact: true });
  await row.click();
  await opens('its panel row');
  await page.getByRole('button', { name: 'Open the artifact Counter' }).click();
  await opens('a React one, its runtimes read through the frame page', 'Counter', 'drawn by react');
  assert.equal(await chipsIn(), 0, 'opening it put no chip in the box');
  const box = page.locator('[data-slot="chat-dock"] textarea').first();
  await box.fill('look at this');
  await box.press('Enter');
  await page.waitForFunction(() => window.__calls.some(c => c[0] === 'prompt'));
  assert.deepEqual(await page.evaluate(() => window.__calls.filter(c => c[0] === 'prompt').map(c => c[1].text)), ['look at this'], 'only the typed words go');
  assert.equal(await page.getByText('Demo page', { exact: true }).count(), 2, 'no chip of it in the box, only its chip in the reply and its row');
  // A pick across the artifact chips quotes the reply's words only, not a chip's label, and its quote chip flashes it.
  await page.keyboard.press('Escape');
  await view.waitFor({ state: 'detached' }).catch(() => {});
  await page.evaluate(() => {
    const el = [...document.querySelectorAll('[data-reply]')].find(e => e.textContent.includes('That is all.')), w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT), ns = [];
    for (let n = w.nextNode(); n; n = w.nextNode()) ns.push(n);
    const r = document.createRange(), last = ns.findLast(n => n.data.includes('That is all.'));
    r.setStart(ns.find(n => n.data.includes('Here:')), 0); r.setEnd(last, last.data.indexOf('That') + 4);
    getSelection().removeAllRanges(); getSelection().addRange(r); el.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
  });
  await page.locator('[data-slot="comment-pop"]').click();
  await page.locator('[data-slot="quote-box"] textarea').fill('both');
  await page.locator('[data-slot="quote-box"] textarea').press('Enter');
  const qchip = page.locator('[data-slot="quote-chip"]');
  await qchip.waitFor();
  const said = await qchip.innerText();
  assert.ok(said.includes('Here:') && !/Demo page|Counter|HTML/.test(said), 'the quote has no chip label: ' + said);
  await page.getByTitle('Show the quoted reply').click();
  const lit = await page.evaluate(() => [...CSS.highlights.get('p9-quote-flash') ?? []].map(r => r.toString()).join());
  assert.ok(lit.startsWith('Here:') && lit.endsWith('That'), 'the pick flashes: ' + JSON.stringify(lit));
  await page.locator('[data-slot="chat-dock"] textarea').first().fill('quoted');
  await page.locator('[data-slot="chat-dock"] textarea').first().press('Enter');
  await page.waitForFunction(() => window.__calls.filter(c => c[0] === 'prompt').length === 2);
  assert.match(await page.evaluate(() => window.__calls.filter(c => c[0] === 'prompt')[1][1].text), /^> Here:\n> \n> That\n/, 'the parts a blank line apart, as the reply reads');
  assert.deepEqual(errors, []);
});

test('/next live: a sent picture opens full size, and Esc, a click on it or a click beside it closes it', { timeout: 60000 }, async (t) => {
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
  const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
  const EVS = [...HISTORY, ev(9, A, 'user', { text: 'Look at this', images: [{ hash: 'pic1', mimeType: 'image/png' }] })];
  await page.addInitScript(({ LIST, EVS, PNG }) => {
    window.p9 = { chat: async (action, body) => {
      if (action === 'list') return { status: 200, body: { conversations: LIST, lists: {} } };
      if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: 'P9 · Event Horizon', folder: '/w' }] } };
      if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: 9 } };
      if (action === 'events' && body.only) return { status: 200, body: { events: EVS.filter(e => body.only.includes(e.conversation)), cursor: 9 } };
      if (action === 'image' && body.hash === 'pic1') return { status: 200, body: { data: PNG, mimeType: 'image/png' } };
      return new Promise(() => {});
    } };
  }, { LIST, EVS, PNG });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  await page.getByText('Look at this', { exact: true }).waitFor({ timeout: 15000 });
  const thumb = page.getByRole('button', { name: 'Show the picture full size' });
  const view = page.locator('[data-slot="picture-view"]');
  const big = view.getByRole('img', { name: 'Sent picture, full size' });
  await thumb.click();
  await big.waitFor();
  assert.equal(await big.getAttribute('src'), 'data:image/png;base64,' + PNG, 'the same picture, full size');
  await page.keyboard.press('Escape');
  await view.waitFor({ state: 'detached' });
  await thumb.click();
  await big.click();
  await view.waitFor({ state: 'detached' });
  await thumb.click();
  await big.waitFor();
  await page.mouse.click(10, 450);
  await view.waitFor({ state: 'detached' });
  assert.deepEqual(errors, []);
});

test('/next live: a picture opens centred on desktop and phone; arrows and swipes step through the chat\'s pictures, and a pinched one pans instead', { timeout: 90000 }, async (t) => {
  const server = http.createServer(async (req, res) => {
    let f = path.join(distDir, new URL(req.url, 'http://x').pathname);
    try { if ((await stat(f)).isDirectory()) f = path.join(f, 'index.html'); res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); res.end(await readFile(f)); } catch { res.writeHead(404); res.end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  // A wide picture, a tall one, and a wide one in a later message: pictures far bigger than the screen.
  const WIDE = 'iVBORw0KGgoAAAANSUhEUgAABkAAAAPoAQMAAAC8taDAAAAAA1BMVEUAAACnej3aAAAA2UlEQVR42u3BMQEAAADCoPVP7W8GoAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAgDcRVQABr+DkXQAAAABJRU5ErkJggg==';
  const TALL = 'iVBORw0KGgoAAAANSUhEUgAAA4QAAAV4AQMAAADCAIEgAAAAA1BMVEUAAACnej3aAAAAsklEQVR42u3BMQEAAADCoPVPbQ0PoAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAADg1wBvjgABVQIx+QAAAABJRU5ErkJggg==';
  const PICS = { a: WIDE, b: TALL, c: WIDE };
  const EVS = [...HISTORY,
    ev(9, A, 'user', { text: 'Look at these', images: [{ hash: 'a', mimeType: 'image/png' }, { hash: 'b', mimeType: 'image/png' }] }),
    ev(10, A, 'user', { text: 'And this one', images: [{ hash: 'c', mimeType: 'image/png' }] })];
  const src = { a: 'data:image/png;base64,' + WIDE, b: 'data:image/png;base64,' + TALL };
  const open = async (width, height, touch) => {
    const ctx = await browser.newContext({ viewport: { width, height }, hasTouch: touch, isMobile: touch });
    const page = await ctx.newPage();
    const errors = []; page.on('pageerror', e => errors.push(e.message)); page.on('console', m => m.type() === 'error' && errors.push('console: ' + m.text()));
    await page.addInitScript(({ LIST, EVS, PICS }) => {
      window.p9 = { chat: async (action, body) => {
        if (action === 'list') return { status: 200, body: { conversations: LIST, lists: {} } };
        if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: 'P9 · Event Horizon', folder: '/w' }] } };
        if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: 10 } };
        if (action === 'events' && body.only) return { status: 200, body: { events: EVS.filter(e => body.only.includes(e.conversation)), cursor: 10 } };
        if (action === 'image' && PICS[body.hash]) return { status: 200, body: { data: PICS[body.hash], mimeType: 'image/png' } };
        return new Promise(() => {});
      } };
    }, { LIST, EVS, PICS });
    await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
    await page.getByText('And this one', { exact: true }).waitFor({ timeout: 15000 });
    await page.waitForFunction(() => [...document.querySelectorAll('img[alt="Sent picture"]')].filter(i => i.complete && i.naturalWidth > 0).length === 3, null, { timeout: 15000 });
    return { page, ctx, errors, big: page.locator('[data-slot="picture-view"] img') };
  };
  // Centred: the picture's middle is the screen's middle, and all of it is on the screen.
  const centred = async (page, big, what) => {
    const b = await big.boundingBox(), v = page.viewportSize();
    assert.ok(Math.abs(b.x + b.width / 2 - v.width / 2) < 2 && Math.abs(b.y + b.height / 2 - v.height / 2) < 2, `${what}: centred, ${JSON.stringify(b)}`);
    assert.ok(b.x >= 0 && b.y >= 0 && b.x + b.width <= v.width && b.y + b.height <= v.height, `${what}: all on the screen, ${JSON.stringify(b)}`);
  };
  // A step redraws after the key or touch is taken: wait for it rather than read once.
  const shows = (page, s, what) => page.waitForFunction(s => document.querySelector('[data-slot="picture-view"] img')?.getAttribute('src') === s, s, { timeout: 5000 }).catch(() => assert.fail(what));
  const desk = await open(1440, 900, false);
  await desk.page.getByRole('button', { name: 'Show the picture full size' }).first().click();
  await desk.big.waitFor();
  await centred(desk.page, desk.big, 'desktop, wide');
  assert.equal(await desk.big.getAttribute('src'), src.a);
  await desk.page.keyboard.press('ArrowRight');
  await shows(desk.page, src.b, 'the right arrow goes to the next picture');
  await centred(desk.page, desk.big, 'desktop, tall');
  await desk.page.keyboard.press('ArrowRight');
  await desk.page.getByRole('dialog').getByText('Sent picture, 3 of 3').waitFor({ state: 'attached', timeout: 5000 });
  await desk.page.keyboard.press('ArrowRight');
  assert.equal(await desk.page.getByRole('dialog').getByText('Sent picture, 3 of 3').count(), 1, 'on to the later message\'s picture, and no further');
  await desk.page.keyboard.press('ArrowLeft');
  await shows(desk.page, src.b, 'the left arrow goes back');
  await desk.page.keyboard.press('Alt+ArrowLeft');
  await desk.page.waitForTimeout(200);
  assert.equal(await desk.big.getAttribute('src'), src.b, 'an arrow with a modifier is left to the browser');
  // A mouse drag sideways steps too, and the click that ends it does not close the viewer.
  const box = await desk.big.boundingBox();
  await desk.page.mouse.move(box.x + box.width * 0.8, box.y + box.height / 2);
  await desk.page.mouse.down();
  for (const f of [0.6, 0.4, 0.2]) await desk.page.mouse.move(box.x + box.width * f, box.y + box.height / 2);
  await desk.page.mouse.up();
  await desk.page.getByRole('dialog').getByText('Sent picture, 3 of 3').waitFor({ state: 'attached', timeout: 5000 });
  await desk.page.waitForTimeout(300);
  assert.equal(await desk.page.locator('[data-slot="picture-view"][data-open]').count(), 1, 'still open after a drag');
  await desk.page.keyboard.press('Escape');
  await desk.page.locator('[data-slot="picture-view"]').waitFor({ state: 'detached' });
  // A later picture opens as itself.
  await desk.page.getByRole('button', { name: 'Show the picture full size' }).nth(1).click();
  await shows(desk.page, src.b, 'the second thumbnail opens the second picture');
  await desk.page.keyboard.press('Escape');
  await desk.page.locator('[data-slot="picture-view"]').waitFor({ state: 'detached' });
  assert.deepEqual(desk.errors, []);
  await desk.ctx.close();

  const phone = await open(390, 844, true);
  const cdp = await phone.ctx.newCDPSession(phone.page);
  const touch = async (steps) => {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: steps[0] });
    for (const p of steps.slice(1)) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: p });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  };
  const swipe = (from, to, y = 422) => touch([0, 0.25, 0.5, 0.75, 1].map(f => [{ x: from + (to - from) * f, y, id: 1 }]));
  await phone.page.getByRole('button', { name: 'Show the picture full size' }).first().tap();
  await phone.big.waitFor();
  await centred(phone.page, phone.big, 'phone, wide');
  // A swipe on the dark space above the wide picture counts too.
  await swipe(320, 80, 150);
  await shows(phone.page, src.b, 'a swipe left goes to the next picture');
  await centred(phone.page, phone.big, 'phone, tall');
  await swipe(80, 320);
  await shows(phone.page, src.a, 'a swipe right goes back');
  // Two fingers apart zoom in; one finger then pans the zoomed picture and does not switch to the next.
  await touch([10, 40, 70, 100].map(d => [{ x: 195 - d, y: 422, id: 1 }, { x: 195 + d, y: 422, id: 2 }]));
  assert.ok(Number(await phone.big.getAttribute('data-zoom')) > 2, 'pinched: zoomed in');
  // A tap on a zoomed picture is part of looking at it, not a close.
  await touch([[{ x: 195, y: 422, id: 1 }]]);
  await phone.page.waitForTimeout(500);
  assert.equal(await phone.page.locator('[data-slot="picture-view"][data-open]').count(), 1, 'a tap on a zoomed picture leaves it open');
  const was = await phone.big.boundingBox();
  await swipe(320, 80);
  assert.equal(await phone.big.getAttribute('src'), src.a, 'a zoomed picture is not switched by a swipe');
  assert.ok((await phone.big.boundingBox()).x < was.x - 100, 'it pans with the finger instead');
  for (let k = 0; k < 4; k++) await swipe(380, 10);
  const far = await phone.big.boundingBox();
  assert.ok(far.x <= 195 && far.x + far.width >= 195, `panned as far as it goes, it still covers the middle: ${JSON.stringify(far)}`);
  await phone.page.locator('[data-slot="picture-view"]').waitFor();
  assert.deepEqual(phone.errors, []);
});

// The chat row's ⋯ menu: each item asks the daemon's route the old screen asks, applies the answer, and says a refusal.
test('/next live: the agent\'s /command list above the box filters, fills in on Tab, Enter or a click, and a filled command sends alone', { timeout: 60000 }, async (t) => {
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
  const D = '44444444-4444-4444-8444-444444444444';
  const CMDS = [ev(0, A, 'update', { sessionUpdate: 'available_commands_update', availableCommands: [{ name: 'compact', description: 'Shrink the chat' }, { name: 'review', description: 'Review a PR' }, { name: 'pr-comments', description: 'Read PR comments' }] }), ...HISTORY];
  await page.addInitScript(({ LIST, CMDS }) => {
    window.p9 = { chat: async (action, body) => {
      (window.__calls ||= []).push([action, body]);
      if (action === 'list') return { status: 200, body: { conversations: LIST, lists: {} } };
      if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: 'P9 · Event Horizon', folder: '/w' }] } };
      if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: 9 } };
      if (action === 'events' && body.only) return { status: 200, body: { events: CMDS.filter(e => body.only.includes(e.conversation)), cursor: 9 } };
      return new Promise(() => {});
    } };
  }, { LIST: [...LIST, { id: D, provider: 'claude', title: 'Fresh chat', folder: '/w', project: null, created: T0, used: T0 + 1000, state: 'idle' }], CMDS });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  await page.getByText('Reading it now.', { exact: true }).waitFor({ timeout: 15000 });
  const box = page.getByLabel('Message composer');
  const list = page.locator('[data-slot="slash-list"]');
  const shown = () => list.getByRole('button').evaluateAll(els => els.map(e => e.querySelector('b').textContent));
  const marked = () => list.locator('[aria-current="true"] b').textContent();
  await box.fill('/');
  await list.waitFor();
  assert.deepEqual(await shown(), ['/compact', '/review', '/pr-comments'], 'the agent\'s own list, in its order');
  await box.fill('/r');
  assert.deepEqual(await shown(), ['/review', '/pr-comments'], 'a name starting with it first, then one holding it');
  assert.equal(await marked(), '/review');
  await box.press('Tab');
  assert.equal(await box.inputValue(), '/review ', 'Tab fills in the marked command');
  await list.waitFor({ state: 'detached' });
  await box.fill('/pr-c');
  await box.press('Enter');
  assert.equal(await box.inputValue(), '/pr-comments ', 'Enter fills it in first');
  assert.equal(await page.evaluate(() => window.__calls.filter(c => c[0] === 'prompt').length), 0, 'nothing sent yet');
  await box.press('Enter');
  await page.waitForFunction(() => window.__calls.some(c => c[0] === 'prompt' && c[1].text === '/pr-comments'));
  await box.fill('/co');
  await list.getByRole('button', { name: /^\/compact/ }).click();
  assert.equal(await box.inputValue(), '/compact ', 'a click fills it in');
  assert.equal(await box.evaluate(el => el === document.activeElement), true, 'the box keeps the focus');
  for (const text of ['/zz', 'see /r', '/r x']) { await box.fill(text); assert.equal(await list.count(), 0, `no list for "${text}"`); }
  await box.fill('/');
  assert.equal(await list.getByRole('button').first().getAttribute('tabindex'), '-1', 'the rows take no focus: the keys stay in the box');
  // A chat of the same agent that has not sent its own list gets the last one its agent sent.
  await page.locator('[data-slot="sidebar-thread"]', { hasText: 'Fresh chat' }).click();
  await page.waitForFunction(() => document.querySelector('[data-slot="chat-dock"] textarea'));
  await box.fill('/');
  await list.waitFor();
  assert.deepEqual(await shown(), ['/compact', '/review', '/pr-comments'], 'the agent\'s last list');
  assert.deepEqual(errors, []);
});

test('/next live: the clock beside the paperclip schedules the box\'s text with the old card\'s checks and calls, and lists, pauses and removes the chat\'s schedules', { timeout: 60000 }, async (t) => {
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
  const AG = '55555555-5555-4555-8555-555555555555', MINE = '66666666-6666-4666-8666-666666666666', soon = new Date(Date.now() + 7200000).toISOString();
  const SCHEDS = [{ id: AG, text: 'Check the deploy log', by: 'agent', paused: false, chat: A, nextRun: soon, everyMinutes: 60 },
    { id: MINE, text: 'Summarise the day', by: 'you', paused: true, chat: A, nextRun: soon }];
  await page.addInitScript(({ LIST, HISTORY, SCHEDS }) => {
    window.p9 = { chat: async (action, body) => {
      (window.__calls ||= []).push([action, body]);
      if (action === 'list') return { status: 200, body: { conversations: LIST, lists: {} } };
      if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: 'P9 · Event Horizon', folder: '/w' }] } };
      if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: 9 } };
      if (action === 'events' && body.only) return { status: 200, body: { events: HISTORY.filter(e => body.only.includes(e.conversation)), cursor: 9 } };
      if (action === 'schedules') return { status: 200, body: { schedules: SCHEDS } };
      if (action === 'saveSchedule' || action === 'removeSchedule') return { status: 200, body: {} };
      return new Promise(() => {});
    } };
  }, { LIST, HISTORY, SCHEDS });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  await page.getByText('Reading it now.', { exact: true }).waitFor({ timeout: 15000 });
  // op: liveCall's one operation ID per write, not part of what the old card sends.
  const calls = a => page.evaluate(x => window.__calls.filter(c => c[0] === x).map(({ 1: { op, ...b } }) => b), a);
  const box = page.getByLabel('Message composer'), dlg = page.locator('[data-slot="schedule-dialog"]'), alert = dlg.locator('form [role="alert"]');
  // The clock sits in the box's own row; nothing above the box (Steer, Queue, Interrupt) is part of it.
  await box.fill('Check the deploy again');
  await page.locator('[data-slot="chat-dock"]').getByRole('button', { name: 'Schedule a prompt' }).click();
  await dlg.waitFor();
  assert.equal(await dlg.locator('textarea[name="text"]').inputValue(), 'Check the deploy again', 'the form starts from the box');
  await dlg.locator('[data-slot="schedule-row"]').nth(1).waitFor();
  assert.match(await dlg.locator('[data-slot="schedule-row"]').nth(0).innerText(), /every hour · next .* · set by its agent/);
  assert.match(await dlg.locator('[data-slot="schedule-row"]').nth(1).innerText(), /Paused/);
  assert.equal(await dlg.locator('[data-slot="schedule-row"]').nth(0).getByRole('button', { name: 'Edit' }).count(), 0, 'an agent\'s schedule is not edited, only paused or removed');
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT schedule-desktop ' + (await page.screenshot()).toString('base64'));
  // The old card's checks, nothing sent while one refuses.
  const pad = n => String(n).padStart(2, '0'), at = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
  await dlg.locator('input[name="at"]').fill(at(new Date(Date.now() - 3600000)));
  await dlg.getByRole('button', { name: 'Schedule', exact: true }).click();
  assert.equal(await alert.innerText(), 'Pick a time still to come.');
  await dlg.locator('textarea[name="text"]').fill('  ');
  await dlg.getByRole('button', { name: 'Schedule', exact: true }).click();
  assert.equal(await alert.innerText(), 'Write the prompt it sends.');
  await dlg.getByRole('button', { name: 'Repeat' }).click();
  await dlg.locator('textarea[name="text"]').fill('Check the deploy again');
  await dlg.locator('input[name="every"]').fill('0');
  await dlg.getByRole('button', { name: 'Schedule', exact: true }).click();
  assert.equal(await alert.innerText(), 'Every: whole minutes, 1 to 10080.');
  assert.deepEqual(await calls('saveSchedule'), [], 'a refused form sent nothing');
  // Once at a time to come: the old card's body; the box is emptied.
  await dlg.getByRole('button', { name: 'Once' }).click();
  const later = new Date(Date.now() + 3 * 3600000); later.setSeconds(0, 0);
  await dlg.locator('input[name="at"]').fill(at(later));
  await dlg.getByRole('button', { name: 'Schedule', exact: true }).click();
  await dlg.waitFor({ state: 'detached' });
  assert.deepEqual(await calls('saveSchedule'), [{ id: A, schedule: { text: 'Check the deploy again', at: later.toISOString() } }]);
  assert.equal(await box.inputValue(), '', 'the scheduled text left the box');
  await page.getByText(/^Scheduled: once · /).first().waitFor(); // the dialog closed, so a notice says it went in
  // The list's Pause and Remove are the old card's calls.
  await page.locator('[data-slot="chat-dock"]').getByRole('button', { name: 'Schedule a prompt' }).click();
  const first = dlg.locator('[data-slot="schedule-row"]').nth(0);
  await first.getByRole('button', { name: 'Pause' }).click();
  await first.getByRole('button', { name: 'Remove' }).click();
  await page.waitForFunction(() => window.__calls.some(c => c[0] === 'removeSchedule'));
  assert.deepEqual((await calls('saveSchedule')).at(-1), { id: A, schedule: { id: AG, by: 'agent', paused: true } });
  assert.deepEqual(await calls('removeSchedule'), [{ id: A, schedule: AG, by: 'agent' }]);
  // Removing the row being edited drops its Edit form, so Save cannot aim at a schedule that is gone.
  const mine = dlg.locator('[data-slot="schedule-row"]').nth(1);
  await mine.getByRole('button', { name: 'Edit' }).click();
  await dlg.getByText('Edit scheduled prompt').waitFor();
  await mine.getByRole('button', { name: 'Remove' }).click();
  await dlg.getByText('Schedule a prompt', { exact: true }).waitFor();
  // Repeat: every N minutes, no time.
  await dlg.locator('textarea[name="text"]').fill('Ping');
  await dlg.getByRole('button', { name: 'Repeat' }).click();
  await dlg.locator('input[name="every"]').fill('30');
  await dlg.getByRole('button', { name: 'Schedule', exact: true }).click();
  await dlg.waitFor({ state: 'detached' });
  assert.deepEqual((await calls('saveSchedule')).at(-1), { id: A, schedule: { text: 'Ping', every: 30 } });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.locator('[data-slot="chat-dock"]').getByRole('button', { name: 'Schedule a prompt' }).click();
  await dlg.locator('[data-slot="schedule-row"]').nth(1).waitFor();
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT schedule-phone ' + (await page.screenshot()).toString('base64'));
  assert.deepEqual(errors, []);
});

test('/next live: the Schedule a prompt dialog fits the window with a long prompt in its list, the title wrapped, nothing cut off on the right', { timeout: 60000 }, async (t) => {
  const server = http.createServer(async (req, res) => {
    let f = path.join(distDir, new URL(req.url, 'http://x').pathname);
    try { if ((await stat(f)).isDirectory()) f = path.join(f, 'index.html'); res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); res.end(await readFile(f)); } catch { res.writeHead(404); res.end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const soon = new Date(Date.now() + 7200000).toISOString(), LONG = 'Check-the-deploy-log-on-every-server-and-say-which-one-is-behind-'.repeat(4) + 'then stop';
  const SCHEDS = [{ id: '55555555-5555-4555-8555-555555555555', text: LONG, by: 'agent', paused: false, chat: A, nextRun: soon, everyMinutes: 60, last: soon + ' ' + LONG }];
  for (const [width, height] of [[1440, 900], [390, 844]]) {
    const page = await browser.newPage({ viewport: { width, height } });
    const errors = []; page.on('pageerror', e => errors.push(e.message));
    await page.addInitScript(({ LIST, HISTORY, SCHEDS }) => {
      window.p9 = { chat: async (action, body) => {
        if (action === 'list') return { status: 200, body: { conversations: LIST, lists: {} } };
        if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: 'P9 · Event Horizon', folder: '/w' }] } };
        if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: 9 } };
        if (action === 'events' && body.only) return { status: 200, body: { events: HISTORY.filter(e => body.only.includes(e.conversation)), cursor: 9 } };
        if (action === 'schedules') return { status: 200, body: { schedules: SCHEDS } };
        return new Promise(() => {});
      } };
    }, { LIST, HISTORY, SCHEDS });
    await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
    await page.getByText('Reading it now.', { exact: true }).waitFor({ timeout: 15000 });
    await page.getByLabel('Message composer').fill(LONG);
    await page.locator('[data-slot="chat-dock"]').getByRole('button', { name: 'Schedule a prompt' }).click();
    const dlg = page.locator('[data-slot="schedule-dialog"]'), row = dlg.locator('[data-slot="schedule-row"]');
    await row.waitFor();
    await page.evaluate(() => Promise.allSettled(document.getAnimations().map(a => a.finished)));
    assert.deepEqual(await sticksOut(page, '[data-slot="schedule-dialog"]'), [], `nothing sticks out at ${width}`);
    const title = row.locator('b');
    assert.ok((await title.evaluate(e => e.getBoundingClientRect().height / parseFloat(getComputedStyle(e).lineHeight))) > 1.5, 'the long title wraps onto more lines');
    for (const name of ['Pause', 'Remove']) assert.ok(await row.getByRole('button', { name }).isVisible());
    if (!process.env.GITHUB_ACTIONS) console.log(`P9_SHOT schedule-long-${width} ` + (await page.screenshot()).toString('base64'));
    assert.deepEqual(errors, []);
    await page.close();
  }
});

test('/next live: the chat row menu pins, renames, moves with Undo, archives with Undo, opens to questions and deletes after its confirm', { timeout: 60000 }, async (t) => {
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
  await page.addInitScript(({ LIST, HISTORY }) => {
    window.__refuse = new Set();
    window.p9 = { chat: async (action, body) => {
      (window.__calls ||= []).push([action, body]);
      if (action === 'list') return { status: 200, body: { conversations: LIST, lists: {} } };
      if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: 'P9 · Event Horizon', folder: '/w' }] } };
      if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: 9 } };
      if (action === 'events' && body.only) return { status: 200, body: { events: HISTORY.filter(e => body.only.includes(e.conversation)), cursor: 9 } };
      if (window.__refuse.has(action)) return { status: 409, body: { error: 'chat-busy' } };
      if (action === 'renameChat') return { status: 200, body: { title: body.title } };
      if (action === 'pinChat' || action === 'askableChat') return { status: 200, body: { on: body.on } };
      if (['moveChat', 'archiveChat', 'deleteChat'].includes(action)) return { status: 200, body: {} };
      return new Promise(() => {});
    } };
  }, { LIST, HISTORY });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  await page.getByText('Reading it now.', { exact: true }).waitFor({ timeout: 15000 });
  const sent = async (action, n = 1) => { await page.waitForFunction(([a, k]) => window.__calls.filter(c => c[0] === a).length >= k, [action, n]); const { op, ...b } = await page.evaluate(a => window.__calls.filter(c => c[0] === a).at(-1)[1], action); assert.ok(op, action + ' carries an operation ID'); return b; };
  const rows = () => page.locator('[data-slot="sidebar-thread-card"]').evaluateAll(els => els.map(e => e.querySelector('[data-slot="thread-title"]')?.textContent));
  const menu = async (title, item) => { await page.locator('[data-slot="sidebar-thread"]', { hasText: title }).hover(); await page.getByRole('button', { name: 'More for ' + title }).click(); await page.getByRole('menuitem', { name: item, exact: true }).click(); };
  const note = () => page.locator('[data-slot="row-note"]');
  assert.deepEqual((await rows()).slice(0, 2), ['Deploy check', 'Old chat'], 'newest first before a pin');

  await menu('Old chat', 'Pin');
  assert.deepEqual(await sent('pinChat'), { id: B, on: true });
  await page.waitForFunction(() => document.querySelector('[data-slot="sidebar-thread-card"] [data-slot="thread-pinned"]'));
  assert.deepEqual((await rows()).slice(0, 2), ['Old chat', 'Deploy check'], 'a pinned chat goes first');

  await menu('Old chat', 'Rename…');
  const name = page.locator('[data-slot="rename-chat"] input');
  assert.equal(await name.inputValue(), 'Old chat');
  await name.fill('Release notes');
  await name.press('Enter');
  assert.deepEqual(await sent('renameChat'), { id: B, title: 'Release notes' });
  await page.locator('[data-slot="sidebar-thread"]', { hasText: 'Release notes' }).waitFor();

  await menu('Release notes', 'P9 · Event Horizon');
  assert.deepEqual(await sent('moveChat'), { id: B, project: 'p1' });
  await note().getByText('Moved to P9 · Event Horizon').waitFor();
  await note().getByRole('button', { name: 'Undo' }).click();
  assert.deepEqual(await sent('moveChat', 2), { id: B, project: null }, 'Undo puts it back where it was');

  await menu('Deploy check', 'Archive');
  assert.deepEqual(await sent('archiveChat'), { id: A, archived: true });
  await note().getByText('Archived Deploy check').waitFor();
  await note().getByRole('button', { name: 'Undo' }).click();
  assert.deepEqual(await sent('archiveChat', 2), { id: A, archived: false });

  await menu('Deploy check', 'Open to questions');
  assert.deepEqual(await sent('askableChat'), { id: A, on: true });
  await note().getByText('Deploy check is open to questions from other chats in its project. It answers them read-only.').waitFor();

  await page.evaluate(() => window.__refuse.add('pinChat'));
  await menu('Deploy check', 'Pin');
  await note().getByText('That did not work (chat-busy).').waitFor();
  assert.equal(await page.locator('[data-slot="sidebar-thread"]', { hasText: 'Deploy check' }).locator('[data-slot="thread-pinned"]').count(), 0, 'a refused pin shows no pin');

  await menu('Release notes', 'Delete…');
  const ask = page.locator('[data-slot="delete-chat"]');
  await ask.getByText('Delete “Release notes”?').waitFor();
  assert.match(await ask.textContent(), /its files and what it spent stay\. This can't be undone\./);
  await ask.getByRole('button', { name: 'Cancel' }).click();
  assert.equal(await page.evaluate(() => window.__calls.filter(c => c[0] === 'deleteChat').length), 0, 'Cancel deletes nothing');
  await menu('Release notes', 'Delete…');
  await ask.getByRole('button', { name: 'Delete chat' }).click();
  assert.deepEqual(await sent('deleteChat'), { id: B }, 'a full delete, not only an empty chat');
  await page.locator('[data-slot="sidebar-thread"]', { hasText: 'Release notes' }).waitFor({ state: 'detached' });

  // At phone width the menu is in the modal Chats drawer: an action closes it so the note's Undo can be pressed.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole('button', { name: 'Open threads sidebar' }).click();
  const drawer = page.getByRole('dialog');
  // The panel runs about the screen's height (844) with a short list, not only as tall as its rows (about 300).
  // Read once the drawer's open animation has settled (it scales in from 95%).
  await page.waitForFunction(() => document.querySelector('[role="dialog"] [data-slot="next-sidebar-surface"]')?.getBoundingClientRect().height >= 780, null, { timeout: 3000 });
  await drawer.locator('[data-slot="sidebar-thread"]', { hasText: 'Deploy check' }).hover();
  await drawer.getByRole('button', { name: 'More for Deploy check' }).click();
  await page.getByRole('menuitem', { name: 'Archive', exact: true }).click();
  assert.deepEqual(await sent('archiveChat', 3), { id: A, archived: true });
  await drawer.waitFor({ state: 'detached' });
  await note().getByRole('button', { name: 'Undo' }).click({ timeout: 3000 });
  assert.deepEqual(await sent('archiveChat', 4), { id: A, archived: false }, 'Undo is reachable on a phone');
  assert.deepEqual(errors, []);
});

// Review #698 r1: the desktop window's chat calls were taken only from the shell's own address, so /next in the app got
// ipc-sender-refused. A source checkout started with P9_NEXT=1 opens /next with a working bridge to a real daemon and
// draws a real chat's transcript; since PR 3 it also sends and answers (prompt, answer). A packaged build ignores the switch.
test('/next in the desktop app reads the real daemon when started with P9_NEXT=1', { timeout: 120000 }, async t => {
  const { _electron } = await import('@playwright/test');
  const { daemon, http, authenticated } = await import('./helpers.mjs');
  const { mkdtemp, rm, writeFile } = await import('node:fs/promises');
  const os = await import('node:os');
  const instance = await daemon(t, undefined, false, async () => ({ args: ['--acp-override', path.join(root, 'test/fake-acp-agent.mjs')] }));
  const call = (route, method = 'GET', body) => http({ socketPath: path.join(instance.state, 'daemon.sock'), route, method,
    headers: { ...authenticated(instance.credentials), ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body) }).then(r => ({ ...r, body: JSON.parse(r.text) }));
  // A real chat with one finished turn: the fake agent answers echo:<text>.
  const created = await call('/chat', 'POST', { provider: 'claude' });
  assert.equal(created.status, 201, created.text);
  const id = created.body.conversation;
  assert.equal((await call(`/chat/${id}/prompt`, 'POST', { text: 'hello from next' })).status, 202);
  for (let after = 0, ended = false, end = Date.now() + 30000; !ended; ) {
    assert.ok(Date.now() < end, 'the seeded turn ends');
    const r = await call(`/chat/events?after=${after}&wait=2000`);
    ended = r.body.events.some(e => e.conversation === id && e.type === 'turn-end'); after = r.body.cursor;
  }
  const open = async (extra, kept) => {
    // One cleanup, registered before launch (a launch that fails leaves no profile behind): the app is closed, killed if
    // it has not exited in 15 s, and only then its profile removed (node runs t.after hooks in the order they were added).
    // kept: an earlier launch's folder, opened again with its profile (the Settings switch is read at startup).
    const dir = kept ?? await mkdtemp(path.join(os.tmpdir(), 'p9-next-'));
    opened.push(dir);
    let app, proc; // proc is kept at launch: an app that already quit (the Settings switch) has none to ask for
    const within = (p, ms) => { let timer; return Promise.race([p, new Promise(r => { timer = setTimeout(r, ms); })]).finally(() => clearTimeout(timer)); };
    t.after(async () => {
      if (app) await within(app.close().catch(() => {}), 15000);
      if (proc && proc.exitCode === null && proc.signalCode === null) { const gone = new Promise(r => proc.once('exit', r)); proc.kill('SIGKILL'); await within(gone, 5000); }
      await rm(dir, { recursive: true, force: true });
    });
    const env = { ...process.env, P9_NEXT: '1', ...extra }; delete env.ELECTRON_RUN_AS_NODE;
    if (!extra.P9_NEXT) delete env.P9_NEXT;
    app = await _electron.launch({ args: [path.join(root, 'apps/desktop/start.cjs'), '--state', instance.state, '--user-data-dir=' + path.join(dir, 'profile')], env, timeout: 20000 });
    proc = app.process(); launched.push(proc); apps.push(app);
    return app.firstWindow();
  };
  const opened = [], launched = [], apps = [];
  const page = await open({ P9_NEXT: '1', P9_OPEN_URL: 'true' });
  await page.getByText('echo:hello from next', { exact: true }).waitFor({ timeout: 30000 }).catch(async e => { throw new Error(`${e.message}\nurl: ${page.url()}\ntext: ${(await page.locator('body').innerText().catch(x => x.message)).slice(0, 600)}`); });
  assert.equal(page.url(), 'p9://app/next/index.html');
  assert.ok(await page.getByText('hello from next', { exact: true }).first().isVisible(), 'the user message is drawn');
  assert.deepEqual(await page.locator('[data-slot="live-status"]').allInnerTexts(), []);
  // Row 181: the status bar asks main for the daemon's state, and main answers /next as it does the old screen.
  await page.locator('[data-slot="daemon-status"]', { hasText: /^Daemon connected$/ }).waitFor({ timeout: 15000 });
  // The Usage page's Tokens and Cost read the history through main, which answers /next as it does the old screen.
  assert.equal(await page.evaluate(() => window.p9.usageTurns(7).then(() => 'answered', e => e.message)), 'answered', 'usageTurns is not refused on /next');
  // A message typed in /next's box goes to the real agent and its answer is drawn (PR 3); starting chats is not wired yet.
  const box = page.locator('[data-slot="chat-dock"] textarea').first();
  await box.fill('second from next');
  await box.press('Enter');
  await page.getByText('echo:second from next', { exact: true }).waitFor({ timeout: 30000 });
  // An approval from the real agent, answered by a click in /next (review #707 split r1 #5).
  await box.fill('permission');
  await box.press('Enter');
  await page.getByRole('button', { name: 'Allow', exact: true }).click({ timeout: 30000 });
  await page.getByText('permission:allow', { exact: true }).waitFor({ timeout: 30000 });
  // A pasted picture goes to the real agent through the desktop bridge and is drawn back from the daemon's copy (PR 3b).
  await box.fill('with a picture');
  await page.evaluate(png => {
    const dt = new DataTransfer();
    dt.items.add(new File([Uint8Array.from(atob(png), c => c.charCodeAt(0))], 'dot.png', { type: 'image/png' }));
    document.querySelector('[data-slot="chat-dock"] textarea').dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
  }, 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==');
  await page.locator('[data-slot="attach-chip"]').first().waitFor();
  await box.press('Enter');
  await page.getByText(/^echo:with a picture\[image image\/png \d+\]$/).waitFor({ timeout: 30000 });
  await page.waitForFunction(() => [...document.querySelectorAll('img[alt="Sent picture"]')].some(i => i.complete && i.naturalWidth > 0), null, { timeout: 30000 });
  // Row 100: the folder bridge reads a path only off a File the system gave; one the page made has none, and a file is not a folder.
  assert.deepEqual(await page.evaluate(() => window.p9.droppedFolder(new File(['x'], 'made'))), { error: 'no-path' });
  const dropDir = await mkdtemp(path.join(os.tmpdir(), 'p9-drop-'));
  t.after(() => rm(dropDir, { recursive: true, force: true }));
  await writeFile(path.join(dropDir, 'a.txt'), 'x');
  await page.evaluate(() => { const i = document.createElement('input'); i.type = 'file'; i.id = 'row100'; i.hidden = true; document.body.append(i); });
  await page.setInputFiles('#row100', path.join(dropDir, 'a.txt'));
  assert.deepEqual(await page.evaluate(() => window.p9.droppedFolder(document.getElementById('row100').files[0])), { error: 'not-folder' }, 'the real path reached main');
  assert.equal(await page.evaluate(() => window.p9.chat('newSprint', {}).then(() => 'answered', e => /ipc-sender-refused/.test(e.message) ? 'refused' : e.message)), 'refused', 'what /next does not wire yet is refused');
  assert.equal(await page.evaluate(() => window.p9.chat('macros', { id: 'none' }).then(() => 'answered', e => /ipc-sender-refused/.test(e.message) ? 'refused' : e.message)), 'answered', 'the card\'s macro read goes through');
  for (const act of ['saveMacro', 'deleteMacro']) assert.equal(await page.evaluate(a => window.p9.chat(a, { id: 'none' }).then(() => 'answered', e => /ipc-sender-refused/.test(e.message) ? 'refused' : e.message), act), 'answered', `the macro form's ${act} goes through`);
  assert.equal(await page.evaluate(() => window.p9.usage().then(() => 'answered', e => /ipc-sender-refused/.test(e.message) ? 'refused' : e.message)), 'answered', 'the card\'s plan windows read goes through');
  assert.equal(await page.evaluate(() => window.p9.chat('deleteChat', { id: '11111111-1111-4111-8111-111111111111' }).then(() => 'answered', e => /ipc-sender-refused/.test(e.message) ? 'refused' : e.message)), 'answered', 'a full delete from /next reaches the daemon (the page asks first)');
  assert.equal(await page.evaluate(() => window.p9.chat('gitAct', { id: '11111111-1111-4111-8111-111111111111', act: { action: 'pull', root: '/srv/w', branch: 'main', head: null } }).then(() => 'answered', e => /ipc-sender-refused/.test(e.message) ? 'refused' : e.message)), 'answered', 'the git row\'s actions go through (row 177a)');
  assert.equal(await page.evaluate(() => window.p9.chat('gitPr', { id: '11111111-1111-4111-8111-111111111111' }).then(() => 'answered', e => /ipc-sender-refused/.test(e.message) ? 'refused' : e.message)), 'answered', 'the branch PR read goes through');
  assert.deepEqual(await page.evaluate(() => window.p9.openLink('https://github.com/o/r/pull/7').catch(e => e.message)), { opened: true }, 'View PR opens its link from /next');
  // Remote mode's asks answer /next (here with nothing waiting), and so does Settings → Remote Connect's keep pick.
  const said = (f, arg) => page.evaluate(f, arg).then(r => r, e => /ipc-sender-refused/.test(e.message) ? 'refused' : e.message);
  assert.deepEqual(await said(() => window.p9.sshAnswer(null)), { error: 'nothing-asked' });
  assert.deepEqual(await said(() => window.p9.remoteKeep(true, false)), { error: 'not-connected' });
  assert.deepEqual(await said(() => window.p9.remoteKeepSetting('box', null)), { keep: {} }, 'the keep pick reaches main from /next');
  assert.deepEqual(await said(() => window.p9.preview({ url: null })), { ok: true }, 'the Preview panel reaches main from /next (row 176c)');
  assert.equal(typeof (await said(() => window.p9.chat('devices', {}).then(r => r.status))), 'number', 'Remote Connect\'s Devices list reaches the daemon from /next');
  // Review #878: the server folder picker's walk reaches main from /next, and so do the waiting folder's queue and answers;
  // the rest of mission and Setup's picks do not.
  assert.equal(typeof (await said(() => window.p9.mission('folders', { path: '' }).then(r => r.status))), 'number', 'the walk reaches main');
  assert.equal(typeof (await said(() => window.p9.mission('list', { path: '' }).then(r => r.status))), 'number', 'so does its workspace walk, with a switch on (review #878 r2)');
  assert.equal(typeof (await said(() => window.p9.mission('overview').then(r => r.status))), 'number', 'the waiting folder\'s queue reaches main');
  assert.equal(typeof (await said(() => window.p9.mission('answer', { name: 'x.md', hash: 'h', answer: 'a' }).then(r => r.status))), 'number', 'so does an answer');
  // The Files panel's browse, read, image and save reach main from /next too; the daemon's own checks answer them.
  for (const [act, body] of [['projectList', { project: '44444444-4444-4444-8444-444444444444', path: '' }], ['read', { path: 'x.md' }],
    ['projectRead', { project: '44444444-4444-4444-8444-444444444444', path: 'x.md' }], ['image', { path: 'x.png' }],
    ['projectImage', { project: '44444444-4444-4444-8444-444444444444', path: 'x.png' }], ['save', { path: 'x.md', hash: 'h', content: 'a' }]])
    assert.equal(typeof (await said(([a, b]) => window.p9.mission(a, b).then(r => r.status), [act, body])), 'number', `the Files panel's ${act} reaches main`);
  // Its New file, New folder, rename and delete reach main too (each body here is one main refuses by shape, so nothing is made).
  for (const act of ['fileMake', 'fileRename', 'fileRemove'])
    assert.equal(await said(a => window.p9.mission(a, { path: 'x.md', extra: 1 }).then(r => r.status), act), 400, `the Files panel's ${act} reaches main`);
  assert.equal(await said(() => window.p9.mission('run', { id: 'doctor' })), 'refused');
  assert.equal(await said(() => window.p9.pickFolder('setup-folder')), 'refused');
  // Settings on /next: the saved settings (read, and saved back whole), the terminal welcome message and the Usage tabs
  // switch reach main; so do the terminals, for Dev Focus's terminal drawer.
  const kept = await said(() => window.p9.getSettings());
  assert.equal(typeof kept.zoom, 'number', 'the saved settings reach /next');
  assert.deepEqual(await page.evaluate(s => window.p9.setSettings(s), kept), kept, 'and save back whole');
  assert.equal(typeof (await said(() => window.p9.terminal('greeting', {}).then(r => r.status))), 'number', 'the welcome message setting reaches main');
  assert.equal(typeof (await said(() => window.p9.terminal('list').then(r => r.status))), 'number', 'Dev Focus\'s terminal drawer lists the shells through main');
  assert.equal(typeof (await said(() => window.p9.telemetryTab(true).then(r => r.status))), 'number', 'so does the Usage tabs switch');
  assert.equal(typeof (await said(() => window.p9.updates().then(r => r.state))), 'string', 'the Updates row reads the updater');
  // Security settings: the agent lock (read, and a write that changes nothing) and File protection reach main from /next.
  assert.equal(typeof (await said(() => window.p9.chat('lock', {}).then(r => r.status))), 'number', 'Security settings read the agent lock');
  assert.equal(typeof (await said(() => window.p9.chat('setLock', { on: false }).then(r => r.status))), 'number', 'and set it');
  assert.equal(typeof (await said(() => window.p9.fileProtection().then(r => r.status))), 'number', 'and read File protection');
  assert.equal(typeof (await said(() => window.p9.chat('delegation', {}).then(r => r.status))), 'number', 'Delegation reads the workers\' settings');
  // Dev Focus: main lays the editor view over the pane's area (kept clear of the floating cards); with no editor here, the
  // view shows main's editor-failed page. The still answers /next, and leaving Dev takes the view down.
  await page.getByRole('group', { name: 'Focus mode' }).getByRole('button', { name: 'Dev' }).click();
  await page.locator('[data-slot="dev-area"]').waitFor();
  const devView = () => apps[0].evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0], v = w.contentView.children.find(c => c.webContents?.getURL().startsWith('p9://dev/'));
    return v ? { ...v.getBounds(), visible: v.getVisible(), zoom: w.webContents.getZoomFactor() } : null; });
  let view = null;
  for (const end = Date.now() + 15000; !(view = await devView())?.visible; ) { assert.ok(Date.now() < end, 'the Dev view is shown: ' + JSON.stringify(view)); await new Promise(r => setTimeout(r, 200)); }
  const want = await page.evaluate(() => {
    const r = document.querySelector('[data-slot="dev-area"]').getBoundingClientRect(), cards = document.querySelector('[data-slot="right-panel-column"]')?.getBoundingClientRect();
    const right = cards?.width && cards.left < r.right ? Math.min(r.right, cards.left - 8) : r.right;
    return { x: Math.round(r.x), y: Math.round(r.y), width: Math.round(right - r.x), height: Math.round(r.height) };
  });
  for (const k of ['x', 'y', 'width', 'height']) assert.ok(Math.abs(view[k] - Math.round(want[k] * view.zoom)) <= 1, `the view lies over the pane (${k}): ${JSON.stringify({ view, want })}`);
  const viewText = () => apps[0].evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].contentView.children.find(c => c.webContents?.getURL().startsWith('p9://dev/')).webContents.executeJavaScript('document.body?.innerText ?? ""'));
  for (let text = '', end = Date.now() + 15000; !/Dev Focus/.test(text = await viewText()); ) { assert.ok(Date.now() < end, 'the editor-failed page is drawn in the view: ' + text.slice(0, 300)); await new Promise(r => setTimeout(r, 200)); }
  assert.equal(await said(() => window.p9.devStill().then(r => r === null || r.startsWith('data:image/jpeg') ? 'answered' : r)), 'answered', 'the still answers /next');
  await page.getByRole('group', { name: 'Focus mode' }).getByRole('button', { name: 'Chat' }).click();
  for (const end = Date.now() + 5000; (view = await devView())?.visible; ) { assert.ok(Date.now() < end, 'leaving Dev takes the view down'); await new Promise(r => setTimeout(r, 100)); }
  const packaged = await open({ P9_NEXT: '1', P9_PACKAGED: '1' });
  await packaged.waitForLoadState();
  assert.equal(packaged.url(), 'p9://app/');
  // The installed app's Settings switch: on from the old screen, saved, and the app quits to start again (P9_NO_RELAUNCH
  // keeps it to the save here); the next start opens /next, whose way back saves it off again.
  const settingsOf = dir => readFile(path.join(dir, 'profile', 'p9-settings.json'), 'utf8').then(JSON.parse);
  const quits = async (win, on) => {
    const proc = launched.at(-1), gone = new Promise(r => proc.once('exit', r));
    assert.equal(await win.evaluate(v => window.p9.nextChat('yes').then(() => 'answered', e => /ipc-sender-refused/.test(e.message) ? 'refused' : e.message), on), 'refused', 'only a boolean');
    // The app quits as soon as it has saved, so the page may close before the answer comes back.
    await win.evaluate(v => { window.p9.nextChat(v); }, on).catch(e => { if (!/has been closed/.test(e.message)) throw e; });
    await gone;
  };
  const installed = await open({ P9_PACKAGED: '1', P9_NO_RELAUNCH: '1' });
  await installed.locator('#setDlg').waitFor({ state: 'attached', timeout: 30000 });
  assert.equal(installed.url(), 'p9://app/');
  const dir = opened.at(-1);
  // Review #885: with "Dies with app" on, the switch's restart is not a quit, so the open chat is not stopped.
  assert.deepEqual(await installed.evaluate(() => window.p9.lifecycle('mode', { persistent: false })), { ok: true });
  const before = (await call('/chat/events?after=0&wait=0')).body.cursor;
  await quits(installed, true);
  assert.equal((await settingsOf(dir)).nextChat, true, 'the switch is saved');
  const since = (await call(`/chat/events?after=${before}&wait=0`)).body.events;
  assert.equal(since.some(e => e.conversation === id && e.type === 'stopped'), false, 'the chat keeps running');
  const switched = await open({ P9_PACKAGED: '1', P9_NO_RELAUNCH: '1' }, dir);
  await switched.getByText('echo:hello from next', { exact: true }).waitFor({ timeout: 30000 });
  assert.equal(switched.url(), 'p9://app/next/index.html', 'the installed app starts on /next with the switch on');
  await switched.getByRole('button', { name: 'Settings', exact: true }).first().click();
  await switched.getByRole('button', { name: 'Back to the old screen', exact: true }).waitFor({ timeout: 5000 });
  await quits(switched, false);
  assert.equal('nextChat' in (await settingsOf(dir)), false, 'off again');
});

// Transcript replay: a stored chat's shape (test/fixtures/replay/codex-short.json, scrubbed by scripts/export-chat.mjs
// from a real Codex chat: 4 turns cut to 80 updates each, with tools, thoughts, terminal output and a picture) played by
// test/ledger-replay-agent.mjs through a real daemon and /next in the desktop app, each later turn typed in the box,
// waits over 300 ms cut. The page logs no error (a font the build inlined as data: was blocked by the app's font-src
// 'self' until fonts shipped as files), answers within 1 s while a turn streams, and shows no live-status line.
// The replay fixture is scrubbed (scripts/export-chat.mjs): outside the fields that name a shape, no string holds a
// letter other than x or a digit other than 0, and no MCP tool name (it names the user's own servers) is left.
test('/next live: the replay fixture holds no words, only their shape', async () => {
  const keep = new Set(['sessionUpdate', 'kind', 'status', 'type', 'mimeType', 'toolName', 'stopReason', 'toolCallId', 'messageId', 'role', 'priority', 'provider']);
  const left = [];
  const words = (v) => /[\p{L}\p{N}]/u.test(v.replace(/[x0]/g, ''));
  // A key is a plain field name or scrubbed like a value; data is the one-pixel picture, only inside an image.
  const walk = (v, key, image) => {
    if (typeof v === 'string') { if (v.startsWith('mcp__') || (!keep.has(key) && !(key === 'data' && image) && words(v))) left.push(`${key}: ${v.slice(0, 40)}`); }
    else if (Array.isArray(v)) v.forEach(item => walk(item, key));
    else if (v && typeof v === 'object') for (const [k, item] of Object.entries(v)) { if (!/^\w+$/.test(k) && words(k)) left.push(`key ${k.slice(0, 40)}`); walk(item, k, v.type === 'image') }
  };
  walk(JSON.parse(await readFile(path.join(root, 'test/fixtures/replay/codex-short.json'), 'utf8')));
  assert.deepEqual(left, []);
});

test('/next live: a stored chat replayed through the desktop app draws every turn with no page error', { timeout: 180000 }, async t => {
  const { _electron } = await import('@playwright/test');
  const { daemon, http: ask, authenticated } = await import('./helpers.mjs');
  const { mkdtemp, rm, writeFile } = await import('node:fs/promises');
  const os = await import('node:os');
  const chat = JSON.parse(await readFile(path.join(root, 'test/fixtures/replay/codex-short.json'), 'utf8'));
  const instance = await daemon(t, undefined, false, async paths => {
    const launcher = path.join(paths.directory, 'replay-agent.mjs');
    await writeFile(launcher, `process.env.P9_REPLAY_FIXTURE = 'codex-short';\nawait import(${JSON.stringify(new URL('./ledger-replay-agent.mjs', import.meta.url).href)});\n`);
    return { args: ['--acp-override', launcher] };
  });
  const call = (route, method = 'GET', body) => ask({ socketPath: path.join(instance.state, 'daemon.sock'), route, method,
    headers: { ...authenticated(instance.credentials), ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body) }).then(r => ({ ...r, body: JSON.parse(r.text) }));
  let after = 0;
  const seen = [];
  const ended = async id => {
    for (let end = Date.now() + 60000; ; ) {
      assert.ok(Date.now() < end, `the turn ends; events: ${seen.slice(-10).join(' | ')}`);
      const r = await call(`/chat/events?after=${after}&wait=2000`);
      after = r.body.cursor;
      for (const e of r.body.events) if (e.type !== 'update') seen.push(e.type);
      if (r.body.events.some(e => e.conversation === id && e.type === 'turn-end')) return;
    }
  };
  const created = await call('/chat', 'POST', { provider: 'codex' });
  assert.equal(created.status, 201, created.text);
  const id = created.body.conversation;
  assert.equal((await call(`/chat/${id}/prompt`, 'POST', { text: chat.turns[0].user })).status, 202);
  await ended(id);
  const dir = await mkdtemp(path.join(os.tmpdir(), 'p9-replay-'));
  let app;
  const within = (p, ms) => { let timer; return Promise.race([p, new Promise(r => { timer = setTimeout(r, ms); })]).finally(() => clearTimeout(timer)); };
  t.after(async () => {
    const proc = app?.process();
    if (app) await within(app.close().catch(() => {}), 15000);
    if (proc && proc.exitCode === null && proc.signalCode === null) { const gone = new Promise(r => proc.once('exit', r)); proc.kill('SIGKILL'); await within(gone, 5000); }
    await rm(dir, { recursive: true, force: true });
  });
  const env = { ...process.env, P9_NEXT: '1' }; delete env.ELECTRON_RUN_AS_NODE;
  app = await _electron.launch({ args: [path.join(root, 'apps/desktop/start.cjs'), '--state', instance.state, '--user-data-dir=' + path.join(dir, 'profile')], env, timeout: 20000 });
  const page = await app.firstWindow();
  const errors = [];
  page.on('pageerror', e => errors.push('pageerror: ' + e.message));
  page.on('console', m => { if (m.type() === 'error') errors.push('console: ' + m.text().slice(0, 300)); });
  const box = page.locator('[data-slot="chat-dock"] textarea').first();
  await box.waitFor({ timeout: 30000 });
  // The box shows before the stored chat is open; Enter typed then is dropped. Wait for its first turn in the thread
  // (the chat's title has the same text).
  const thread = page.locator('[data-slot="thread-column"]');
  await thread.getByText(chat.turns[0].user, { exact: true }).first().waitFor({ timeout: 30000 });
  let slowest = 0;
  for (const turn of chat.turns.slice(1)) {
    await box.fill(turn.user);
    await box.press('Enter');
    await thread.getByText(turn.user, { exact: true }).first().waitFor({ timeout: 10000 }).catch(async () => assert.fail(`Typed turn never drawn; box: ${(await box.inputValue()).slice(0, 40)}; page errors: ${errors.join(' | ')}; events: ${seen.slice(-10).join(' | ')}`));
    let done = false;
    const end = ended(id).finally(() => { done = true; });
    while (!done) {
      const t0 = Date.now(); await page.evaluate(() => document.body.childElementCount); slowest = Math.max(slowest, Date.now() - t0);
      await new Promise(r => setTimeout(r, 250));
    }
    await end;
  }
  // The box's Stop turns back into Send once the turn has ended (the page hears the end on its own stream).
  await page.getByRole('button', { name: 'Stop', exact: true }).waitFor({ state: 'detached', timeout: 5000 });
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT replay ' + (await page.screenshot()).toString('base64'));
  assert.deepEqual(errors, []);
  assert.ok(slowest < 1000, `the page answered within 1 s while a turn streamed (slowest ${slowest} ms)`);
  assert.equal(await page.getByText(chat.turns.at(-1).user, { exact: true }).count() > 0, true, 'the last typed turn is drawn');
  assert.deepEqual(await page.locator('[data-slot="live-status"]').allInnerTexts(), []);
});

// The daemon's answers for the contract: its agents, a create (201, then its 'created' event), and a prompt (taken, then its
// 'user' event). Also New chat's own rules: the agent last sent to, no project for All projects, a refusal in the old words.
test('store contract: a live store keeps what every /next store promises the page; New chat makes a daemon chat', async (t) => {
  const D = '44444444-4444-4444-8444-444444444444', E = '55555555-5555-4555-8555-555555555555';
  let next = 20, made = [D, E], refuse = false;
  // The agent last sent to is kept where the browser keeps it (node has no localStorage): a Map in its place for this test.
  const kept = new Map(), was = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: k => kept.get(k) ?? null, setItem: (k, v) => kept.set(k, String(v)) } });
  t.after(() => { if (was) Object.defineProperty(globalThis, 'localStorage', was); else delete globalThis.localStorage; });
  const b = bridge({ act: (action, body) => {
    if (action === 'agents') return { status: 200, body: { agents: [{ id: 'claude', name: 'Claude' }, { id: 'codex', name: 'Codex' }] } };
    if (action === 'create') {
      if (refuse) return { status: 409, body: { error: 'project-archived' } };
      const id = made.shift(); b.push(ev(next++, id, 'created', { provider: body.provider, ...(body.project && { project: body.project }), folder: '/w' }));
      return { status: 201, body: { conversation: id } };
    }
    if (action === 'prompt') { b.push(ev(next++, body.id, 'user', { text: body.text })); return { status: 200, body: {} }; }
    return null;
  } });
  const store = createLiveStore(createSeededFakeStore(), b.bridge).start();
  t.after(() => { store.stop(); b.push(); });
  await storeContract(store, { until: fn => until(store, fn) });
  const created = b.calls.filter(([a]) => a === 'create').map(([, x]) => x);
  assert.deepEqual(created.map(x => [x.provider, x.project]), [['claude', 'p1']], 'the first New chat: the first agent, in the project asked for');
  // The send to D was on claude; a send to B (codex) makes codex the agent last sent to.
  store.selectChat(B); await until(store, s => s.activeChatId === B && !s.chats.find(c => c.id === B).loading);
  await store.sendMessage(B, 'to codex');
  await until(store, s => s.chats.find(c => c.id === B)?.messages.some(m => m.text === 'to codex'));
  await store.addChat({ projectId: null });
  const s = await until(store, s => s.activeChatId === E);
  assert.deepEqual(b.calls.filter(([a]) => a === 'create').map(([, x]) => [x.provider, x.project]).at(-1), ['codex', undefined], 'All projects: no project, the agent last sent to');
  assert.equal(s.chats.find(c => c.id === E).projectId, null);
  assert.equal(kept.get('p9-agent-last'), 'codex', 'kept under the old screen\'s key');
  // Two clicks while one is out make one chat; a refusal says why where the daemon's word goes, until a chat is opened.
  refuse = true; const n = b.calls.filter(([a]) => a === 'create').length;
  const one = store.addChat({ projectId: 'p1' }), two = store.addChat({ projectId: 'p1' });
  assert.equal(await two, null); await one;
  assert.equal(b.calls.filter(([a]) => a === 'create').length, n + 1, 'a second click while one is out makes nothing');
  assert.equal((await until(store, s => s.live.error)).live.error, 'This project is archived. Unarchive it before starting a chat.', 'a refused New chat says why, in the old screen\'s words');
  store.selectChat(A);
  await until(store, s => s.activeChatId === A && !s.live.error);
});

test('New chat on a live chat: a press while connecting waits, saved defaults, a gone project, a missing folder, a late create', async (t) => {
  const D = '66666666-6666-4666-8666-666666666666', E = '77777777-7777-4777-8777-777777777777', F = '88888888-8888-4888-8888-888888888888';
  const kept = new Map(), was = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: k => kept.get(k) ?? null, setItem: (k, v) => kept.set(k, String(v)) } });
  t.after(() => { if (was) Object.defineProperty(globalThis, 'localStorage', was); else delete globalThis.localStorage; });
  const at = Date.now(), effort = { id: 'effort', name: 'Effort', category: 'thought_level', current: 'medium', options: [{ value: 'medium', name: 'Medium' }, { value: 'high', name: 'High' }] };
  let next = 20, made = [D, E, F], hold = null, refuse = null, noDefaults = false;
  const b = bridge({ lists: () => ({ claude: { state: 'ok', at, model: { current: 'deep', options: [{ value: 'deep', name: 'Deep' }, { value: 'quick', name: 'Quick' }] }, pickers: [effort] } }),
    act: async (action, body) => {
      if (action === 'agents') return { status: 200, body: { agents: [{ id: 'claude', name: 'Claude' }, { id: 'codex', name: 'Codex' }] } };
      if (action === 'newChatDefaults') return noDefaults ? { status: 500, body: { error: 'down' } } : { status: 200, body: { claude: { model: 'quick', effort: 'high' }, codex: {} } };
      if (action === 'create') {
        if (refuse) return { status: 400, body: { error: refuse } };
        // The daemon sends 'created' (with the create's op) before it answers.
        const id = made.shift(); b.push(ev(next++, id, 'created', { provider: body.provider, ...(body.project && { project: body.project }), folder: '/w', op: body.op }));
        if (hold) await hold;
        return { status: 201, body: { conversation: id } };
      }
      if (action === 'prompt') { b.push(ev(next++, body.id, 'user', { text: body.text })); return { status: 200, body: {} }; }
      return null;
    } });
  const creates = () => b.calls.filter(([a]) => a === 'create').map(([, x]) => x);
  // A press before the daemon answered is kept, said, and made once it answers (one chat, in the project asked).
  b.fail.add('list');
  let release; hold = new Promise(r => { release = r; });
  t.after(() => release());
  const store = createLiveStore(createSeededFakeStore(), b.bridge).start();
  t.after(() => { store.stop(); b.push(); });
  const early = store.addChat({ projectId: 'p1' });
  await waitFor(() => b.calls.some(([a]) => a === 'list'), 'the first list read');
  assert.equal(creates().length, 0, 'nothing is made before the daemon answers');
  b.fail.delete('list');
  // Its row is in (from 'created') before the create is answered: a send made then carries the saved New chats model and effort.
  await until(store, s => s.chats.some(c => c.id === D));
  await store.sendMessage(D, 'first words');
  const sent = b.calls.find(([a, x]) => a === 'prompt' && x.id === D)[1];
  assert.deepEqual([sent.model, sent.config?.effort], ['quick', 'high'], 'the saved defaults go with the first send');
  release(); hold = null;
  assert.equal(await early, D, 'the kept press makes its chat once the daemon answers');
  assert.deepEqual(creates().map(x => [x.provider, x.project]), [['claude', 'p1']]);
  assert.equal((await until(store, s => s.activeChatId === D && !s.live.error)).activeChatId, D);
  // A create answered after a send to another agent does not undo that send's agent.
  hold = new Promise(r => { release = r; });
  const late = store.addChat({ projectId: null });
  await waitFor(() => creates().length === 2, 'the second create');
  store.selectChat(B); await until(store, s => s.activeChatId === B && !s.chats.find(c => c.id === B).loading);
  await store.sendMessage(B, 'to codex');
  assert.equal(kept.get('p9-agent-last'), 'codex');
  release(); hold = null;
  assert.equal(await late, E);
  assert.equal(kept.get('p9-agent-last'), 'codex', 'the late create left the agent last sent to');
  // A project gone from the list still goes to the daemon, which refuses it; the words say so.
  refuse = 'request-refused';
  assert.equal(await store.addChat({ projectId: 'gone' }), null);
  assert.equal(creates().at(-1).project, 'gone', 'never made without its project');
  assert.equal(store.getState().live.error, 'This project is gone from P9. Pick a project in the list again.');
  refuse = 'folder-unavailable';
  assert.equal(await store.addChat({ projectId: 'p1' }), null);
  assert.equal(store.getState().live.error, 'This project\'s folder is not there now. Check where the project points before starting a chat in it.');
  // A defaults read that fails keeps the last good one.
  refuse = null; noDefaults = true; kept.set('p9-agent-last', 'claude');
  assert.equal(await store.addChat({ projectId: null }), F);
  await store.sendMessage(F, 'more words');
  const sentF = b.calls.find(([a, x]) => a === 'prompt' && x.id === F)[1];
  assert.deepEqual([sentF.model, sentF.config?.effort], ['quick', 'high'], 'the last good defaults are kept through a failed read');
});

test('New chat beside an agent change: its row shows while the change is out, and a late answer does not bring back a chat the change deleted', async (t) => {
  const D = '66666666-6666-4666-8666-666666666666', S = '99999999-9999-4999-8999-999999999999', R = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', N = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', at = Date.now();
  // plan: the creates' chats in order, each with a promise its answer waits on (the 'created' event goes first).
  let next = 20; const plan = [], held = [];
  const hold = id => { let go; const p = new Promise(r => { go = r; }); held.push(go); plan.push({ id, p }); return go; };
  const b = bridge({ lists: () => ({ claude: { state: 'ok', at, model: { current: 'deep', options: [{ value: 'deep', name: 'Deep' }] }, pickers: [] }, codex: { state: 'ok', at, model: { current: 'fresh', options: [{ value: 'fresh', name: 'Fresh' }] }, pickers: [] } }),
    act: async (action, body) => {
      if (action === 'agents') return { status: 200, body: { agents: [{ id: 'claude', name: 'Claude' }, { id: 'codex', name: 'Codex' }] } };
      if (action === 'newChatDefaults') return { status: 200, body: {} };
      if (action === 'deleteChat') { b.push(ev(next++, body.id, 'deleted')); return { status: 200, body: {} }; }
      if (action === 'create') {
        const { id, p } = plan.shift();
        b.push(ev(next++, id, 'created', { provider: body.provider, folder: '/w', op: body.op }));
        await p; return { status: 201, body: { conversation: id } };
      }
      return null;
    } });
  t.after(() => held.forEach(go => go()));
  const store = createLiveStore(createSeededFakeStore(), b.bridge).start();
  t.after(() => { store.stop(); b.push(); });
  await until(store, s => s.activeChatId);
  // New chat's row comes in and is opened before the create is answered; an agent change replaces it (its own create answered at once).
  const lateD = hold(D);
  const madeD = store.addChat({ projectId: null });
  await until(store, s => s.chats.some(c => c.id === D));
  store.selectChat(D);
  await until(store, s => s.activeChatId === D && s.agents.length === 2);
  hold(S)();
  store.setModelConfig({ modelId: 'codex\nfresh', agentId: 'codex' });
  await until(store, s => s.activeChatId === S && !s.chats.some(c => c.id === D));
  lateD();
  assert.equal(await madeD, null, 'the late answer opens nothing');
  let st = store.getState();
  assert.equal(st.activeChatId, S);
  assert.ok(!st.chats.some(c => c.id === D), 'the deleted chat does not come back');
  // An agent change on the empty chat S, its create held: New chat's own row shows and is opened meanwhile.
  const swap = hold(R);
  store.setModelConfig({ modelId: 'claude\ndeep', agentId: 'claude' });
  await waitFor(() => b.calls.filter(([a]) => a === 'create').length === 3, 'the change\'s create');
  hold(N)();
  assert.equal(await store.addChat({ projectId: null }), N);
  st = store.getState();
  assert.equal(st.activeChatId, N, 'New chat opens its chat while the change is out');
  assert.ok(st.chats.some(c => c.id === N), 'its row is in the list');
  swap();
  await until(store, s => s.chats.some(c => c.id === R));
});

test('/next live: comments on an artifact: picked text, several comments, sent as one message to its chat; kept on reopen, cleared by Cancel or another artifact', { timeout: 60000 }, async (t) => {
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
  const art = ev(9, A, 'update', { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Here:\n\n```html artifact Demo page\n<p>the big title</p>\n```\n\n```html artifact Other\n<p>y</p>\n```\n' }, messageId: 'm3' });
  await page.addInitScript(({ LIST, HISTORY }) => {
    window.p9 = { chat: async (action, body) => {
      (window.__calls ||= []).push([action, body]);
      if (action === 'list') return { status: 200, body: { conversations: LIST, lists: {} } };
      if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: 'P9 · Event Horizon', folder: '/w' }] } };
      if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: 9 } };
      if (action === 'events' && body.only) return { status: 200, body: { events: HISTORY.filter(e => body.only.includes(e.conversation)), cursor: 9 } };
      if (action === 'prompt') return { status: 202, body: {} };
      return new Promise(() => {});
    } };
  }, { LIST, HISTORY: [...HISTORY, art] });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  await page.getByText('Reading it now.', { exact: true }).waitFor({ timeout: 15000 });
  const view = page.locator('[data-slot="artifact-view"]'), notes = view.locator('[data-slot="artifact-notes"]');
  const comment = view.getByRole('textbox', { name: 'Comment' }), items = notes.locator('li');
  const send = n => view.getByRole('button', { name: n > 1 ? `Send ${n} comments` : 'Send comments' });
  const open = async name => {
    await page.getByRole('button', { name: `Open the artifact ${name}` }).click();
    await view.waitFor();
    await page.frameLocator('[data-slot="artifact-view"] iframe').locator('p').waitFor({ timeout: 15000 });
  };
  const close = async () => { await view.getByRole('heading').focus(); await page.keyboard.press('Escape'); await view.waitFor({ state: 'detached' }); };
  await open('Demo page');
  assert.equal(await send(1).isDisabled(), true, 'nothing to send yet');
  // A pick in the frame (its page tells the window what is selected) shows above the comment box.
  const frame = page.frames().find(f => f !== page.mainFrame() && f.url().includes('/frame/'));
  await frame.evaluate(() => { const r = document.createRange(); r.selectNodeContents(document.querySelector('p')); getSelection().removeAllRanges(); getSelection().addRange(r); });
  await view.locator('[data-slot="artifact-pick"]').getByText('the big title', { exact: true }).waitFor({ timeout: 5000 });
  await comment.fill('make it bigger');
  await comment.press('Enter');
  await items.first().waitFor();
  assert.equal(await view.locator('[data-slot="artifact-pick"]').count(), 0, 'the pick goes with its comment');
  assert.equal(await comment.inputValue(), '', 'the box clears');
  await comment.fill('and blue');
  await view.getByRole('button', { name: 'Add comment' }).click();
  await comment.fill('drop this one');
  await comment.press('Enter');
  assert.equal(await items.count(), 3);
  await items.nth(2).getByRole('button', { name: 'Remove this comment' }).click();
  assert.deepEqual(await items.locator('p').allTextContents(), ['make it bigger', 'and blue']);
  await frame.evaluate(() => { const r = document.createRange(); r.selectNodeContents(document.querySelector('p')); getSelection().removeAllRanges(); getSelection().addRange(r); });
  await view.locator('[data-slot="artifact-pick"]').waitFor();
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT artifact-comments ' + (await view.screenshot({ type: 'png' })).toString('base64'));
  // Closed and opened again (from its panel row): the comments are still there.
  await close();
  await page.getByRole('button', { name: 'Artifacts (2)' }).click();
  await page.locator('[data-slot="artifacts-panel"]').getByRole('button', { name: 'Demo page HTML', exact: true }).click();
  await view.waitFor();
  assert.equal(await items.count(), 2, 'kept while the dialog was closed');
  await send(2).click();
  await page.waitForFunction(() => window.__calls.some(c => c[0] === 'prompt'));
  const prompts = await page.evaluate(() => window.__calls.filter(c => c[0] === 'prompt').map(c => c[1]));
  assert.deepEqual(prompts.map(b => [b.id, b.text]), [[A, 'Comments on "Demo page":\n\n> the big title\n\nmake it bigger\n\nand blue']], 'one message to the artifact\'s chat, each comment under its quote');
  await items.first().waitFor({ state: 'detached' });
  assert.equal(await send(1).isDisabled(), true, 'sent: the list clears');
  assert.equal(await view.getByRole('status').filter({ hasText: 'Sent to the chat.' }).count(), 1, 'and it says the comments went');
  // Cancel clears; another artifact starts with none.
  await comment.fill('one more');
  await comment.press('Enter');
  // Over what one message holds: not sent, the comments stay, and it says why.
  for (let i = 0; i < 26; i++) { await comment.fill('w'.repeat(4000)); await comment.press('Enter'); }
  await send(27).click();
  await view.getByRole('alert').getByText(/^Not sent: over the 100,000 characters/).waitFor();
  assert.equal(await items.count(), 27, 'nothing dropped');
  await view.getByRole('button', { name: 'Cancel' }).click();
  assert.equal(await items.count(), 0, 'Cancel clears them');
  await comment.fill('not this one');
  await comment.press('Enter');
  await close();
  await open('Other');
  assert.equal(await items.count(), 0, 'another artifact has its own (empty) list');
  await close();
  assert.equal(await page.locator('[data-slot="chat-dock"] textarea').first().inputValue(), '', 'the chat\'s own box is untouched');
  assert.equal((await page.evaluate(() => window.__calls.filter(c => c[0] === 'prompt').length)), 1, 'nothing else was sent');
  assert.deepEqual(errors, []);
});

test('/next saved drafts: Ctrl+S saves the box aside, the menu takes one back or deletes it, on the old screen\'s list', { timeout: 60000 }, async (t) => {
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
  await page.addInitScript(({ LIST, HISTORY }) => {
    // One saved by the old screen, in its shape: words, a quote's text and comment, no reply link.
    localStorage.setItem('p9-drafts', JSON.stringify([{ id: 'old1', text: 'from the old screen', at: Date.now() - 120000, quotes: [{ text: 'Some quoted', comment: 'note', file: 'a.ts' }] }]));
    const into = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = function (o) { if (this.dataset?.reply) (window.__jumps ||= []).push(this.textContent); return into.call(this, o); };
    window.p9 = { chat: async (action, body) => {
      if (action === 'list') return { status: 200, body: { conversations: LIST, lists: {} } };
      if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: 'P9 · Event Horizon', folder: '/w' }] } };
      if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: 8 } };
      if (action === 'events' && body.only) return { status: 200, body: { events: HISTORY.filter(e => body.only.includes(e.conversation)), cursor: 8 } };
      return new Promise(() => {});
    } };
  }, { LIST, HISTORY });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  await page.getByText('Reading it now.', { exact: true }).waitFor({ timeout: 15000 });
  const box = page.locator('[data-slot="chat-dock"] textarea').first(), btn = page.locator('[data-slot="drafts-button"]');
  const chips = () => page.locator('[data-slot="quote-chip"]').allInnerTexts().then(a => a.map(x => x.trim()));
  const stored = () => page.evaluate(() => JSON.parse(localStorage.getItem('p9-drafts')).map(d => [d.text, (d.quotes || []).map(q => q.text + '|' + q.comment)]));
  const rows = () => page.locator('.drafts-menu .draft-take').allInnerTexts();
  assert.equal((await btn.innerText()).trim(), 'Drafts 1', 'the old screen\'s draft counts');
  // Words and a quote chip saved aside with Ctrl+S: the box empties, the list grows, newest first.
  await page.getByRole('button', { name: 'Quote this reply' }).first().click();
  await page.locator('[data-slot="quote-box"] textarea').fill('why?');
  await page.locator('[data-slot="quote-box"] textarea').press('Enter');
  await page.waitForFunction(() => !document.querySelector('[data-slot="quote-box"]'));
  await box.fill('first draft');
  await box.press('Control+s');
  await page.waitForFunction(() => document.querySelector('[data-slot="drafts-button"]')?.textContent.trim() === 'Drafts 2');
  assert.equal(await box.inputValue(), '');
  assert.deepEqual(await chips(), []);
  assert.deepEqual(await stored(), [['first draft', ['Reading it now.|why?']], ['from the old screen', ['Some quoted|note']]]);
  // Ctrl+S in the empty box opens the menu; the one picked comes back with its chip, which still finds its reply.
  await box.press('Control+s');
  await page.locator('.drafts-menu').waitFor();
  const r = await rows();
  assert.equal(r.length, 2);
  assert.match(r[0], /^1 quote · first draft/);
  const [m, b] = await Promise.all([page.locator('.drafts-menu').boundingBox(), btn.boundingBox()]);
  assert.ok(Math.abs(m.x - b.x) < 2 && m.y + m.height <= b.y, 'the menu opens above Drafts, starting at it');
  await page.locator('.drafts-menu .draft-take').first().click();
  assert.equal(await page.locator('.drafts-menu').count(), 0, 'the menu closes');
  await page.waitForFunction(() => document.querySelector('[data-slot="chat-dock"] textarea').value === 'first draft');
  assert.deepEqual(await chips(), ['“Reading it now.” · why?']);
  assert.equal((await btn.innerText()).trim(), 'Drafts 1');
  await page.getByTitle('Show the quoted reply').first().click();
  assert.deepEqual(await page.evaluate(() => window.__jumps || []), ['Reading it now.'], 'the chip keeps its reply');
  // The old screen's draft taken from the Drafts button: the box's own words and quote go on the list in the same write.
  await btn.click();
  await page.locator('.drafts-menu .draft-take').first().click();
  await page.waitForFunction(() => document.querySelector('[data-slot="chat-dock"] textarea').value === 'from the old screen');
  assert.deepEqual(await chips(), ['“Some quoted” · note']);
  assert.deepEqual(await stored(), [['first draft', ['Reading it now.|why?']]]);
  await page.getByTitle('Show the quoted reply').first().click();
  await page.getByText('The quoted reply is not on screen.', { exact: false }).waitFor();
  // x deletes: the list is empty, the menu and the button go.
  await btn.click();
  await page.locator('.drafts-menu .draft-del').click();
  await page.waitForFunction(() => !document.querySelector('.drafts-menu') && !document.querySelector('[data-slot="drafts-button"]'));
  assert.deepEqual(await stored(), []);
  // Saved again from here, the old screen's file chip keeps its file; then taken back for the next step.
  await box.press('Control+s');
  await page.waitForFunction(() => document.querySelector('[data-slot="chat-dock"] textarea').value === '');
  assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('p9-drafts'))[0].quotes[0].file), 'a.ts');
  await box.press('Control+s');
  await page.locator('.drafts-menu .draft-take').first().click();
  await page.waitForFunction(() => document.querySelector('[data-slot="chat-dock"] textarea').value === 'from the old screen');
  assert.deepEqual(await stored(), []);
  // A full store changes nothing and says so.
  await page.evaluate(() => { Storage.prototype.setItem = () => { throw new Error('full'); }; });
  await box.press('Control+s');
  await page.getByText('The window storage is full, so the draft stays in the box.', { exact: true }).waitFor();
  assert.equal(await box.inputValue(), 'from the old screen');
  assert.deepEqual(await chips(), ['“Some quoted” · note']);
  assert.deepEqual(errors, []);
});

// Continue on phone: the old screen's dialog (phone-link.mjs) from the chat's title row: the QR and the link on the daemon's
// remote address, or how to turn remote logins on when it has none.
test('/next Continue on phone: the QR and link for this chat, or how to turn remote logins on', { timeout: 60000 }, async (t) => {
  const server = http.createServer(async (req, res) => {
    let f = path.join(distDir, new URL(req.url, 'http://x').pathname);
    try { if ((await stat(f)).isDirectory()) f = path.join(f, 'index.html'); res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); res.end(await readFile(f)); } catch { res.writeHead(404); res.end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1100, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message)); page.on('console', m => m.type() === 'error' && errors.push('console: ' + m.text()));
  const history = [ev(1, A, 'user', { text: 'Show me' }), chunk(2, A, 'Done.'), ev(3, A, 'turn-end', { stopReason: 'end_turn' })];
  await page.addInitScript(({ LIST, history }) => {
    window.__origin = 'https://box.tail1.ts.net';
    window.p9 = {
      chat: async (action, body) => {
        if (action === 'list') return { status: 200, body: { conversations: LIST, lists: {} } };
        if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: 'P9 · Event Horizon', folder: '/w' }] } };
        if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: 3 } };
        if (action === 'events' && body.only) return { status: 200, body: { events: history.filter(e => body.only.includes(e.conversation)), cursor: 3 } };
        if (action === 'missionFiles') return { status: 200, body: { remoteOrigin: window.__origin } };
        return new Promise(() => {});
      },
    };
  }, { LIST, history });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  await page.locator('[data-reply]').first().waitFor({ timeout: 15000 });
  const dlg = page.locator('[data-slot="phone-link"]');
  // The dialog's code fails to load once: it says so, and Try again loads it afresh.
  let asked = 0;
  await page.route(/phone-link[^/]*\.js/, r => (asked++ ? r.continue() : r.abort()));
  await page.locator('[data-slot="phone-button"]').click();
  await dlg.getByText('Cannot show the phone link right now.', { exact: false }).waitFor();
  await dlg.getByRole('button', { name: 'Try again' }).click();
  await dlg.locator('[data-phone-link]').waitFor();
  assert.equal(asked, 2, 'the code was asked for again');
  await dlg.getByText('Continue on phone', { exact: true }).waitFor();
  assert.equal(await dlg.locator('[data-phone-link]').inputValue(), `https://box.tail1.ts.net/phone#chat=${A}`);
  assert.equal(await dlg.locator('.qr svg').count(), 1, 'the QR is drawn here');
  assert.ok((await dlg.locator('.qr').boundingBox()).width > 100, 'the QR has its size');
  await dlg.getByRole('button', { name: 'Close' }).click();
  await dlg.waitFor({ state: 'detached' });
  // No remote address: how to turn remote logins on, and no link.
  await page.evaluate(() => { window.__origin = ''; });
  await page.locator('[data-slot="phone-button"]').click();
  await dlg.getByText('Remote logins are off on this computer.', { exact: false }).waitFor();
  assert.equal(await dlg.locator('[data-phone-link]').count(), 0);
  await page.keyboard.press('Escape');
  await dlg.waitFor({ state: 'detached' });
  assert.deepEqual(errors, ['console: Failed to load resource: net::ERR_FAILED'], 'only the load the test failed');
});

// The same dialog in the real desktop app on a daemon with remote logins on: the desktop lets /next read the remote
// address, so the link is this daemon's own, not "Remote logins are off".
test('/next Continue on phone in the desktop app shows the daemon\'s remote address', { timeout: 120000 }, async t => {
  const { _electron } = await import('@playwright/test');
  const { remoteDaemon } = await import('./helpers.mjs');
  const { mkdtemp, rm } = await import('node:fs/promises');
  const os = await import('node:os');
  const instance = await remoteDaemon(t, { setup: async () => ({ args: ['--acp-override', path.join(root, 'test/fake-acp-agent.mjs')] }) });
  const created = await instance.desk('/chat', 'POST', { provider: 'claude' });
  assert.equal(created.status, 201, created.text);
  const id = created.body.conversation;
  assert.equal((await instance.desk(`/chat/${id}/prompt`, 'POST', { text: 'hello phone' })).status, 202);
  const dir = await mkdtemp(path.join(os.tmpdir(), 'p9-next-phone-'));
  const env = { ...process.env, P9_NEXT: '1', P9_OPEN_URL: 'true' }; delete env.ELECTRON_RUN_AS_NODE;
  const app = await _electron.launch({ args: [path.join(root, 'apps/desktop/start.cjs'), '--state', instance.state, '--user-data-dir=' + path.join(dir, 'profile')], env, timeout: 20000 });
  const proc = app.process();
  t.after(async () => { await Promise.race([app.close().catch(() => {}), new Promise(r => setTimeout(r, 15000))]); proc.kill('SIGKILL'); await rm(dir, { recursive: true, force: true }); });
  const page = await app.firstWindow();
  await page.getByText('echo:hello phone', { exact: true }).waitFor({ timeout: 30000 });
  await page.locator('[data-slot="phone-button"]').click();
  const dlg = page.locator('[data-slot="phone-link"]');
  await dlg.locator('[data-phone-link]').waitFor({ timeout: 10000 }).catch(async e => { throw new Error(`${e.message}\ndialog: ${await dlg.innerText().catch(x => x.message)}`); });
  assert.equal(await dlg.locator('[data-phone-link]').inputValue(), `${instance.origin}/phone#chat=${id}`);
});

test('/next status bar: chats live, the running count, the daemon or remote line in the old words, and Disconnect', { timeout: 60000 }, async (t) => {
  const server = http.createServer(async (req, res) => {
    let f = path.join(distDir, new URL(req.url, 'http://x').pathname);
    try { if ((await stat(f)).isDirectory()) f = path.join(f, 'index.html'); res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); res.end(await readFile(f)); } catch { res.writeHead(404); res.end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const errors = [];
  const open = async (status) => {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    page.on('pageerror', e => errors.push(e.message)); page.on('console', m => m.type() === 'error' && errors.push('console: ' + m.text()));
    await page.addInitScript(({ LIST, HISTORY, status }) => {
      // getStatus answers whatever window.__status holds when asked; every ask is counted.
      window.__status = status; window.__asks = 0; window.__off = 0;
      window.p9 = {
        getStatus: async () => { window.__asks++; return window.__status; },
        serverOff: async () => { window.__off++; },
        chat: async (action, body) => {
          if (action === 'list') return { status: 200, body: { conversations: LIST, lists: {} } };
          if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: 'P9 · Event Horizon', folder: '/w' }] } };
          if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: 8 } };
          if (action === 'events' && body.only) return { status: 200, body: { events: HISTORY.filter(e => body.only.includes(e.conversation)), cursor: 8 } };
          return new Promise(() => {});
        },
      };
    }, { LIST, HISTORY, status });
    await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
    await page.getByText('Reading it now.', { exact: true }).waitFor({ timeout: 15000 });
    return page;
  };
  const line = page => page.locator('[data-slot="daemon-status"]');
  const bar = page => page.locator('[data-slot="status-bar"]');

  // This computer, the daemon not installed: the old bar's words and hover text; asked again every 5 s until it answers.
  let page = await open({ status: 'unavailable', reason: 'task-missing' });
  await line(page).getByText('Daemon not installed: reinstall P9', { exact: true }).waitFor();
  assert.match(await line(page).getAttribute('title'), /^No P9 Foundation task, and P9 could not add it/);
  assert.match(await bar(page).innerText(), /Chat live\s+0 running/);
  assert.equal(await page.getByRole('button', { name: 'Disconnect' }).count(), 0);
  await page.evaluate(() => { window.__status = { status: 'ok' }; });
  await line(page).getByText('Daemon connected', { exact: true }).waitFor({ timeout: 8000 });
  const asked = await page.evaluate(() => window.__asks);
  // A sent message runs: the count follows the live list.
  const box = page.locator('[data-slot="chat-dock"] textarea').first();
  await box.fill('go'); await box.press('Enter');
  await page.waitForFunction(() => document.querySelector('[data-slot="run-count"]')?.textContent === '1 running');
  await page.waitForTimeout(5500);
  assert.equal(await page.evaluate(() => window.__asks), asked, 'connected on this computer: not asked again');
  await page.close();

  // A remote: the connecting reason, then Connected with Disconnect; a failed poll after that keeps the line.
  page = await open({ status: 'unavailable', mode: 'server', host: 'box', error: 'server-connecting' });
  await line(page).getByText('Opening the ssh tunnel and waiting for P9 there to answer.', { exact: true }).waitFor();
  assert.match(await line(page).getAttribute('title'), /^Remote mode: chats, Mission Control and the terminal run on box\./);
  await page.evaluate(() => { window.__status = { status: 'ok', mode: 'server', host: 'box', background: true }; });
  await line(page).getByText('Connected to box', { exact: true }).waitFor({ timeout: 3000 });
  const off = page.getByRole('button', { name: 'Disconnect' });
  assert.equal(await off.getAttribute('title'), 'Back to this computer, and turns P9 off on box.');
  const before = await page.evaluate(() => window.__asks);
  await page.evaluate(() => { window.__status = { status: 'unavailable', mode: 'server', host: 'box', error: 'server-dropped' }; });
  await page.waitForFunction(n => window.__asks > n, before, { timeout: 8000 });
  assert.equal(await line(page).innerText(), 'Connected to box', 'a slow poll keeps the line');
  await off.click();
  assert.equal(await page.evaluate(() => window.__off), 1);
  assert.equal(await off.isDisabled(), true);
  await page.close();
  assert.deepEqual(errors, []);
});

// A chat whose turn ended with background work still going runs: Stop all shows in its header and the status line counts
// it, for Claude and Codex alike; a chat with nothing left running is not counted.
test('/next desktop: a chat idle after its turn with a background task counts as running and shows Stop all, Claude and Codex', { timeout: 60000 }, async (t) => {
  const server = http.createServer(async (req, res) => {
    let f = path.join(distDir, new URL(req.url, 'http://x').pathname);
    try { if ((await stat(f)).isDirectory()) f = path.join(f, 'index.html'); res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); res.end(await readFile(f)); } catch { res.writeHead(404); res.end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const D = '44444444-4444-4444-8444-444444444444', E = '55555555-5555-4555-8555-555555555555';
  const list = [{ ...LIST[0], tasks: 1 }, LIST[1],
    { id: D, provider: 'codex', title: 'Codex watcher', folder: '/w', project: 'p1', created: T0, used: T0 + 7000, state: 'idle', tasks: 1 },
    { id: E, provider: 'codex', title: 'Codex quiet', folder: '/w', project: 'p1', created: T0, used: T0 + 6000, state: 'idle' }];
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message)); page.on('console', m => m.type() === 'error' && errors.push('console: ' + m.text()));
  await page.addInitScript(({ list, HISTORY }) => {
    window.p9 = { chat: async (action, body) => {
      if (action === 'list') return { status: 200, body: { conversations: list, lists: {} } };
      if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: 'P9 · Event Horizon', folder: '/w' }] } };
      if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: 8 } };
      if (action === 'events' && body.only) return { status: 200, body: { events: HISTORY.filter(e => body.only.includes(e.conversation)), cursor: 8 } };
      return new Promise(() => {});
    } };
  }, { list, HISTORY });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  await page.getByText('Reading it now.', { exact: true }).waitFor({ timeout: 15000 });
  const count = page.locator('[data-slot="run-count"]'), halt = page.locator('[data-slot="chat-halt"]');
  assert.equal(await count.innerText(), '2 running', 'the Claude and the Codex chat with a background task; not the quiet or the stopped one');
  await halt.waitFor({ timeout: 5000 });
  assert.equal(await halt.innerText(), 'Stop all');
  const shot = async name => { await page.waitForTimeout(300); if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT ' + name + ' ' + (await page.screenshot({ type: 'png' })).toString('base64')); };
  await shot('stop-all-desktop-claude-1440');
  await page.getByText('Codex watcher', { exact: true }).first().click();
  await halt.waitFor({ timeout: 5000 });
  await shot('stop-all-desktop-codex-1440');
  await page.getByText('Codex quiet', { exact: true }).first().click();
  await halt.waitFor({ state: 'hidden', timeout: 5000 });
  assert.equal(await count.innerText(), '2 running');
  assert.deepEqual(errors, []);
});

// Remote mode on /next: the old screen's connecting layer and asks, drawn from the status bar's getStatus poll. Each
// password goes to main once and its field is empty when its window opens again; the chunk loads only in remote mode.
test('/next remote connect: the connecting layer, the ssh and admin password windows, the window after connecting and the Keep note', { timeout: 90000 }, async (t) => {
  const server = http.createServer(async (req, res) => {
    let f = path.join(distDir, new URL(req.url, 'http://x').pathname);
    try { if ((await stat(f)).isDirectory()) f = path.join(f, 'index.html'); res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); res.end(await readFile(f)); } catch { res.writeHead(404); res.end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const errors = [];
  const open = async (status, down = false) => {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    const scripts = [];
    page.on('request', q => q.url().endsWith('.js') && scripts.push(q.url()));
    page.on('pageerror', e => errors.push(e.message)); page.on('console', m => m.type() === 'error' && errors.push('console: ' + m.text()));
    await page.addInitScript(({ LIST, HISTORY, status, down }) => {
      // Every bridge call is kept in order; sshKey answers what window.__key holds.
      window.__status = status; window.__calls = []; window.__key = { ok: true }; window.__up = 0; window.__down = false; window.__hold = false; window.__held = [];
      addEventListener('p9:remote-up', () => window.__up++);
      // server() with no arguments is the Workspace card reading the machine, not a connect: kept out of the calls.
      const call = (name) => async (...args) => { if (name !== 'server' || args.length) window.__calls.push([name, ...args]); return name === 'sshKey' ? window.__key : { ok: true }; };
      window.p9 = {
        // A fresh object each answer, as over IPC; window.__hold keeps every answer out until the test lets them go.
        getStatus: () => window.__hold ? new Promise(r => window.__held.push(() => r({ ...window.__status }))) : Promise.resolve({ ...window.__status }),
        server: call('server'), sshAnswer: call('sshAnswer'), remoteAdmin: call('remoteAdmin'), remoteKeep: call('remoteKeep'), sshKey: call('sshKey'), remoteAgents: call('remoteAgents'),
        chat: async (action, body) => {
          if (action === 'list' && window.__down) return { status: 503, body: { error: 'daemon-unavailable' } };
          if (action === 'list') return { status: 200, body: { conversations: LIST, lists: {} } };
          if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: 'P9 · Event Horizon', folder: '/w' }] } };
          if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: 8 } };
          if (action === 'events' && body.only) return { status: 200, body: { events: HISTORY.filter(e => body.only.includes(e.conversation)), cursor: 8 } };
          return new Promise(() => {});
        },
      };
      window.__down = down;
    }, { LIST, HISTORY, status, down });
    await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
    if (!down) await page.getByText('Reading it now.', { exact: true }).waitFor({ timeout: 15000 });
    return { page, scripts };
  };
  const set = (page, s) => page.evaluate(s => { window.__status = s; }, s);
  const calls = page => page.evaluate(() => window.__calls);
  const box = { mode: 'server', host: 'box' };

  // This computer: the remote chunk is never fetched.
  let { page, scripts } = await open({ status: 'ok' });
  await page.locator('[data-slot="daemon-status"]').getByText('Daemon connected', { exact: true }).waitFor();
  assert.equal(scripts.filter(u => /remote-connect/.test(u)).length, 0, 'no remote chunk on this computer');
  await page.close();

  // Connecting: the layer, its title and the old words; Use this computer instead goes back.
  ({ page, scripts } = await open({ status: 'unavailable', ...box, error: 'server-connecting' }));
  const layer = page.locator('[data-slot="connecting"]');
  await layer.getByText('Connecting to box', { exact: true }).waitFor();
  await layer.getByText('Opening the ssh tunnel and waiting for P9 there to answer.', { exact: true }).waitFor();
  assert.equal(await layer.locator('svg.bh').count(), 1, 'the black hole');
  if (!process.env.GITHUB_ACTIONS) { await page.waitForTimeout(800); console.log('P9_SHOT remote-connecting ' + (await page.screenshot()).toString('base64')); }
  assert.equal(scripts.filter(u => /remote-connect/.test(u)).length, 1, 'the remote chunk loads in remote mode');
  await layer.getByRole('button', { name: 'Use this computer instead' }).click();
  assert.deepEqual(await calls(page), [['server', null]]);

  // The ssh password: Enter sends what was typed, once; the same ask is not opened again.
  await set(page, { status: 'unavailable', ...box, error: 'ssh-login-needed', sshAsk: { id: 1, prompt: 'me@box password:' } });
  const ssh = page.locator('[data-slot="ssh-ask"]');
  await ssh.getByText('Password for box', { exact: true }).waitFor();
  await ssh.getByText('No ssh key works for box, so ssh needs your password to log in.', { exact: true }).waitFor();
  if (!process.env.GITHUB_ACTIONS) { await page.waitForTimeout(800); console.log('P9_SHOT remote-ssh ' + (await page.screenshot()).toString('base64')); }
  const sshField = ssh.getByLabel('me@box password');
  await sshField.fill('hunter2'); await sshField.press('Enter');
  await ssh.waitFor({ state: 'detached' });
  await page.waitForTimeout(2500);
  assert.equal(await ssh.count(), 0, 'one window for one ask');
  // A wrong password asks again with an empty field and says so; Esc sends null (the login stops).
  await set(page, { status: 'unavailable', ...box, error: 'ssh-login-needed', sshAsk: { id: 2, prompt: 'me@box password:', again: true } });
  await ssh.getByRole('alert').getByText('That password did not work. Check it and try again.', { exact: true }).waitFor();
  assert.equal(await ssh.getByLabel('me@box password').inputValue(), '', 'the field is empty');
  await page.keyboard.press('Escape');
  await ssh.waitFor({ state: 'detached' });
  assert.deepEqual((await calls(page)).slice(1), [['sshAnswer', 'hunter2'], ['sshAnswer', null]]);

  // Cancelled: Try again starts over.
  await set(page, { status: 'unavailable', ...box, error: 'ssh-cancelled' });
  await layer.getByText('Connecting stopped before the password was typed. Press Try again when you are ready.', { exact: true }).waitFor();
  await layer.getByRole('button', { name: 'Try again' }).click();
  assert.deepEqual((await calls(page)).at(-1), ['server', 'box']);

  // The install's admin step: the window opens once with what is missing and the command; the password goes once.
  await set(page, { status: 'unavailable', ...box, error: 'server-no-p9', install: { phase: 'admin', need: ['git: to fetch P9'], command: 'sudo apt-get install -y git', started: 1 } });
  const admin = page.locator('[data-slot="admin-ask"]');
  await admin.getByText('P9 needs a few tools on box', { exact: true }).waitFor();
  assert.equal(await admin.locator('pre').innerText(), 'sudo apt-get install -y git');
  assert.match(await admin.locator('li').innerText(), /^git\s*to fetch P9$/);
  if (!process.env.GITHUB_ACTIONS) { await page.waitForTimeout(800); console.log('P9_SHOT remote-admin ' + (await page.screenshot()).toString('base64')); }
  await admin.getByLabel('Admin password for your account on box').fill('s3cret');
  await admin.getByRole('button', { name: 'Install' }).click();
  await admin.waitFor({ state: 'detached' });
  await page.waitForTimeout(1500);
  assert.equal(await admin.count(), 0, 'the same stop opens it once');
  assert.deepEqual((await calls(page)).filter(c => c[0] === 'remoteAdmin'), [['remoteAdmin', 's3cret']]);
  // Continue opens it again, empty.
  await layer.getByRole('button', { name: 'Continue' }).click();
  assert.equal(await admin.getByLabel('Admin password for your account on box').inputValue(), '');
  await admin.getByRole('button', { name: 'Cancel' }).click();
  await admin.waitFor({ state: 'detached' });
  assert.equal((await calls(page)).filter(c => c[0] === 'remoteAdmin').length, 1, 'Cancel sends nothing');

  // Installing: the step and the time so far; a failed install shows its last lines and Try again.
  await set(page, { status: 'unavailable', ...box, error: 'server-no-p9', install: { phase: 'running', line: 'P9_INSTALL x\nFetching Node', started: Date.now() - 65000 } });
  await layer.locator('[data-slot="conn-progress"]').getByText('Fetching Node', { exact: true }).waitFor();
  assert.match(await layer.locator('[data-slot="conn-progress"]').innerText(), /1:0\d/);
  await set(page, { status: 'unavailable', ...box, error: 'server-no-p9', install: { phase: 'failed', error: 'install-failed', tail: 'P9_INSTALL y\nnpm ERR! boom', started: 1 } });
  await layer.locator('[data-slot="conn-log"]').getByText('npm ERR! boom', { exact: true }).waitFor();
  assert.equal(await layer.getByRole('button', { name: 'Try again' }).count(), 1);

  // Connected after a password login, first time on a slim Temporary P9: one window asks all three.
  await page.evaluate(() => { window.__key = { error: 'key-not-accepted' }; });
  await set(page, { status: 'ok', ...box, background: true, slim: true, ask: true, keyOffer: { id: 1 }, agentsAsk: ['claude'],
    agentsCan: [{ id: 'claude', name: 'Claude' }, { id: 'codex', name: 'Codex' }, { id: 'later', name: 'Later' }] });
  await layer.waitFor({ state: 'detached' });
  const keep = page.locator('[data-slot="keep-ask"]');
  await keep.getByText('How should P9 run on box?', { exact: true }).waitFor();
  assert.equal(await page.evaluate(() => window.__up), 1, 'p9:remote-up once, on the first answer');
  assert.equal(await keep.getByRole('checkbox', { name: 'Claude' }).isChecked(), true);
  assert.equal(await keep.getByRole('checkbox', { name: 'Codex' }).isChecked(), false);
  // Every downloadable agent main names gets a box, a third catalog agent included.
  assert.equal(await keep.getByRole('checkbox', { name: 'Later' }).isChecked(), false);
  assert.equal(await keep.getByRole('checkbox', { name: 'Log in without a password next time' }).isChecked(), true);
  if (!process.env.GITHUB_ACTIONS) { await page.waitForTimeout(800); console.log('P9_SHOT remote-keep ' + (await page.screenshot()).toString('base64')); }
  await keep.getByRole('button', { name: 'Always on' }).click();
  await keep.waitFor({ state: 'detached' });
  // The key was refused: the Keep note says so (for 30 s).
  const note = page.locator('[data-slot="keep-note"]');
  await note.getByText("box did not accept P9's key, so P9 asks for your password there next time", { exact: true }).waitFor();
  if (!process.env.GITHUB_ACTIONS) { await page.waitForTimeout(800); console.log('P9_SHOT remote-note ' + (await page.screenshot()).toString('base64')); }
  const after = (await calls(page)).filter(c => ['remoteAgents', 'remoteKeep', 'sshKey'].includes(c[0])).map(c => JSON.stringify(c)).sort();
  assert.deepEqual(after, [['remoteAgents', ['claude']], ['remoteKeep', true, false], ['sshKey', true, false]].map(c => JSON.stringify(c)).sort());
  await page.waitForTimeout(5500);
  assert.equal(await keep.count(), 0, 'asked once');
  await page.close();
  // Each question on its own (a full P9 asks no agents): the key offer alone, then Temporary or Always on alone.
  ({ page } = await open({ status: 'ok', ...box, background: true, keyOffer: { id: 2 } }));
  const keyOnly = page.locator('[data-slot="keep-ask"]');
  await keyOnly.getByText('Connected to box', { exact: true }).waitFor();
  assert.equal(await keyOnly.getByText('AI agents to download there:').count(), 0);
  await keyOnly.getByRole('button', { name: 'Done' }).click();
  await keyOnly.waitFor({ state: 'detached' });
  assert.deepEqual((await calls(page)).filter(c => c[0] === 'sshKey'), [['sshKey', true, false]]);
  await page.close();
  ({ page } = await open({ status: 'ok', ...box, background: true, ask: true }));
  const keepOnly = page.locator('[data-slot="keep-ask"]');
  await keepOnly.getByText('How should P9 run on box?', { exact: true }).waitFor();
  assert.equal(await keepOnly.getByRole('checkbox', { name: 'Log in without a password next time' }).count(), 0);
  assert.equal(await keepOnly.getByText('AI agents to download there:').count(), 0);
  await keepOnly.getByRole('button', { name: 'Temporary' }).click();
  await keepOnly.waitFor({ state: 'detached' });
  await page.close();

  // The Keep note: temporary there, Make it always on; refused, the admin window for it.
  ({ page } = await open({ status: 'ok', ...box, background: true, slim: true }));
  const note2 = page.locator('[data-slot="keep-note"]');
  await note2.getByText('P9 on box is temporary (no Mission Control): it stops when you disconnect', { exact: true }).waitFor();
  await page.evaluate(() => { window.__hold = true; });
  await note2.getByRole('button', { name: 'Make it always on' }).click();
  assert.deepEqual((await calls(page)).at(-1), ['remoteKeep', true, false]);
  await page.waitForTimeout(400);
  assert.equal(await note2.getByRole('button').count(), 0, 'no second press while the new status is on its way');
  await page.evaluate(() => { window.__hold = false; window.__held.splice(0).forEach(f => f()); });
  await note2.getByRole('button', { name: 'Make it always on' }).waitFor({ timeout: 3000 }); // main's answer changed nothing: the button comes back
  await set(page, { status: 'ok', ...box, background: true, keeping: { action: 'keep', phase: 'refused', command: 'loginctl enable-linger me' } });
  await note2.getByRole('button', { name: 'Use admin password' }).click({ timeout: 8000 });
  const admin2 = page.locator('[data-slot="admin-ask"]');
  await admin2.getByText('Make P9 always on for box', { exact: true }).waitFor();
  assert.equal(await admin2.locator('pre').innerText(), 'loginctl enable-linger me');
  await admin2.getByLabel('Admin password for your account on box').fill('pw2');
  await admin2.getByLabel('Admin password for your account on box').press('Enter');
  await admin2.waitFor({ state: 'detached' });
  assert.deepEqual((await calls(page)).at(-1), ['remoteAdmin', 'pw2']);
  await page.close();

  // The chat store's retry: a failed list read waits 2 s, unless the remote first answers meanwhile.
  ({ page } = await open({ status: 'unavailable', ...box, error: 'server-connecting' }, true));
  await page.getByText('Opening the ssh tunnel and waiting for P9 there to answer.', { exact: true }).waitFor();
  await page.waitForTimeout(300);
  await page.evaluate(() => { window.__down = false; window.__t = performance.now(); dispatchEvent(new Event('p9:remote-up')); });
  await page.getByText('Reading it now.', { exact: true }).waitFor({ timeout: 5000 });
  const waited = await page.evaluate(() => performance.now() - window.__t);
  assert.ok(waited < 1200, 'the list read went at once, not after its 2 s pause: ' + Math.round(waited) + ' ms');
  await page.close();
  assert.deepEqual(errors, []);
});

// Send to remote on /next: the button beside Phone, the Send files ask for the chat's folder, the press's notice, main's
// move events drawn as the chat falling into the black hole, "Open it on <host>?" and "Finish the move?" after a reload.
// The chunk loads only on first use.
test('/next send to remote: the button, the files ask, the move drawn with Cancel, Open it on the remote, refusals with Open Settings at a limit\'s Send files box, and Finish the move', { timeout: 90000 }, async (t) => {
  const server = http.createServer(async (req, res) => {
    let f = path.join(distDir, new URL(req.url, 'http://x').pathname);
    try { if ((await stat(f)).isDirectory()) f = path.join(f, 'index.html'); res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); res.end(await readFile(f)); } catch { res.writeHead(404); res.end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const errors = [];
  const D = '44444444-4444-4444-8444-444444444444';
  const plan = { id: '55555555-5555-4555-8555-555555555555', host: 'box', folder: 'proj', kind: 'conflict', asked: 2, deletes: 1, send: 3, sendBytes: 3 * 1048576, same: 10,
    syncthing: { laptop: [], server: [] }, summary: { laptopNewer: 1, serverNewer: 1 }, list: [{ path: 'a.txt', text: 'newer here' }], deleteList: ['gone.txt'] };
  // after: the chat a reload must open (the mark "Open it" leaves); late: the chat list's first read fails, as on a remote
  // whose list comes after this window loads.
  const open = async (list, { after = null, late = false } = {}) => {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    const scripts = [];
    page.on('request', q => q.url().endsWith('.js') && scripts.push(q.url()));
    page.on('pageerror', e => errors.push(e.message)); page.on('console', m => m.type() === 'error' && errors.push('console: ' + m.text()));
    await page.addInitScript(({ LIST, HISTORY, A, plan, after, late }) => {
      if (after) localStorage.setItem('p9-after-move', JSON.stringify({ id: after }));
      window.__late = late;
      // Every bridge call is kept in order; window.__plan and window.__sent are the next answers; window.__move is main's events.
      window.__calls = []; window.__plan = plan; window.__sent = { status: 200, body: {} }; window.__move = null;
      const keep = (name, answer) => async (...args) => { window.__calls.push([name, ...args]); return answer(...args); };
      window.p9 = {
        getStatus: async () => ({ status: 'ok' }),
        getSettings: async () => window.__settings ??= { zoom: 1, focus: { chat: true, dev: true, mission: true }, pet: {}, name: '', xfer: { fileMiB: 512, files: 20000, sendGiB: 4 }, nextChat: true },
        setSettings: keep('setSettings', s => (window.__settings = s)),
        server: keep('server', (...a) => a.length ? { ok: true } : { host: null, last: 'box' }),
        xferPlan: keep('xferPlan', () => window.__plan), xferFolders: keep('xferFolders', (kind, at) => window.__folders(kind, at)), sendToServer: keep('sendToServer', () => window.__sent), cancelMove: keep('cancelMove', () => ({ ok: true })),
        onMove: (fn) => { window.__move = fn; },
        chat: async (action, body) => {
          if (action === 'list') return window.__late ? (window.__late = false, { status: 503, body: { error: 'server-connecting' } }) : { status: 200, body: { conversations: LIST, lists: {} } };
          if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: 'P9 · Event Horizon', folder: '/w' }] } };
          if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: 8 } };
          // A was connected (a session) before its history.
          if (action === 'events' && body.only) return { status: 200, body: { events: [{ cursor: 0, conversation: A, type: 'connected', at: 0, data: { session: 's1' } }, ...HISTORY].filter(e => body.only.includes(e.conversation)), cursor: 8 } };
          return new Promise(() => {});
        },
      };
    }, { LIST: list, HISTORY, A, plan, after, late });
    await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
    if (!late) await page.getByText('Reading it now.', { exact: true }).waitFor({ timeout: 15000 });
    return { page, scripts };
  };
  const calls = (page, name) => page.evaluate(n => window.__calls.filter(c => c[0] === n).map(c => c.slice(1)), name);
  const move = (page, m) => page.evaluate(m => window.__move(m), m);
  const chunk = scripts => scripts.filter(u => /\/move\.[^/]*\.js$/.test(u)).length;

  let { page, scripts } = await open(LIST);
  const btn = page.locator('[data-slot="send-remote"]');
  await btn.waitFor();
  assert.match(await btn.getAttribute('title'), /^Move this chat to box and carry on there/);
  assert.equal(chunk(scripts), 0, 'the move chunk waits for its first use');

  // A plan that asks: the files that differ and the delete, one choice for all; Keep the remote's with the delete ticked.
  await btn.click();
  const ask = page.locator('[data-slot="xfer-ask"]');
  await ask.getByText('Files changed on both sides', { exact: true }).waitFor();
  assert.equal(chunk(scripts), 1);
  assert.ok(await ask.getByText('proj on box: 3 files to send (3.0 MiB). The chat moves once they are there.', { exact: true }).isVisible());
  assert.ok(await ask.getByText('gone.txt', { exact: true }).isVisible());
  // While the ask is open the press's notice is under the chat and the button is off.
  await page.getByText(/^Moving this chat to box\. This takes about 30 seconds/).waitFor();
  assert.equal(await btn.isDisabled(), true);
  assert.match(await btn.getAttribute('title'), /^Moving this chat to the remote$/);
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT move-files-ask ' + (await page.screenshot()).toString('base64'));
  await ask.getByRole('checkbox', { name: /Delete on the remote too/ }).click();
  await ask.getByRole('button', { name: 'Keep the remote\'s' }).click();
  await page.waitForFunction(() => window.__calls.some(c => c[0] === 'sendToServer'));
  assert.deepEqual(await calls(page, 'sendToServer'), [[A, plan.id, 'server', true]]);
  assert.deepEqual(await calls(page, 'xferPlan'), [['/w']]);
  // main answered: the notice goes and the button is back.
  await page.getByText(/^Moving this chat to box\./).waitFor({ state: 'detached' });
  assert.equal(await btn.isDisabled(), false);

  // main's events: the chat falls into the hole with the bar; Cancel only while it can still stop.
  await move(page, { id: A, phase: 'uploading', host: 'box', percent: 40, bytes: { sent: 1048576, total: 2621440 } });
  const fx = page.locator('[data-slot="move-fx"]');
  await fx.getByText('Sending the files and the chat to box', { exact: true }).waitFor();
  assert.ok(await fx.getByText('40%', { exact: true }).isVisible());
  assert.ok(await fx.getByText('· 1.0 MB of 2.5 MB', { exact: true }).isVisible());
  assert.equal(await fx.getByRole('progressbar').getAttribute('aria-valuenow'), '40');
  await page.locator('[data-slot="chat-main"][data-pulled]').waitFor({ state: 'attached' });
  if (!process.env.GITHUB_ACTIONS) { await page.waitForTimeout(1600); console.log('P9_SHOT move-fx ' + (await page.screenshot()).toString('base64')); }
  await fx.getByRole('button', { name: 'Cancel' }).click();
  assert.deepEqual(await calls(page, 'cancelMove'), [[A]]);
  await move(page, { id: A, phase: 'landing', host: 'box', percent: 90 });
  await fx.getByText('box is setting it up…', { exact: true }).waitFor();
  assert.equal(await fx.getByRole('button', { name: 'Cancel' }).count(), 0);
  // Another chat's event during this move is not drawn.
  await move(page, { id: B, phase: 'uploading', host: 'box', percent: 5 });
  assert.ok(await fx.getByText('90%', { exact: true }).isVisible());
  // Another chat shown: the hole is not drawn over it; back on the moving chat, it is again.
  await page.locator('[data-slot="sidebar-thread-card"]', { hasText: 'Old chat' }).click();
  await fx.waitFor({ state: 'hidden' });
  assert.equal(await page.locator('[data-slot="chat-main"][data-pulled]').count(), 0);
  await page.locator('[data-slot="sidebar-thread-card"]', { hasText: 'Deploy check' }).click();
  await fx.getByText('90%', { exact: true }).waitFor();
  await page.locator('[data-slot="chat-main"][data-pulled]').waitFor({ state: 'attached' });

  // Landed: Open it on box?, Don't show again kept with Open it; main switches the window.
  await move(page, { id: A, phase: 'done', host: 'box', percent: 100 });
  const after = page.locator('[data-slot="move-ask"]');
  await after.getByText('Open it on box?', { exact: true }).waitFor();
  await after.getByRole('checkbox', { name: 'Don\'t show again' }).click();
  await after.getByRole('button', { name: 'Open it' }).click();
  await page.waitForFunction(() => window.__calls.some(c => c[0] === 'server' && c.length === 2));
  assert.deepEqual((await calls(page, 'server')).filter(c => c.length), [['box']]);
  assert.deepEqual(await page.evaluate(() => [localStorage.getItem('p9-after-move-ask'), localStorage.getItem('p9-after-move')]), ['open', JSON.stringify({ id: A })]);

  // Refusals: the plan's own words under the chat; a limit in its window.
  await page.evaluate(() => { localStorage.clear(); window.__plan = { error: 'pick-folder', message: 'The remote has no folder /w.' }; });
  await move(page, { id: A, phase: 'failed', host: 'box' });
  await fx.waitFor({ state: 'hidden' });
  assert.equal(await page.locator('[data-slot="chat-main"][data-pulled]').count(), 0);
  // A chat whose folder the remote lacks: the server folder picker first. With a switch on, the workspace walk.
  const pick = page.locator('[data-slot="remote-folders"]'), ws = '/srv/w';
  await page.evaluate(() => { window.__folders = async (kind, at) => kind === 'folders' ? { status: 403, body: { error: 'unrestricted-only' } }
    : { status: 200, body: { entries: [{ name: 'notes.txt' }, { name: 'app', dir: true }] } }; });
  await btn.click();
  await pick.getByText('Choose where the chat goes on the remote', { exact: true }).waitFor();
  await pick.getByText('The remote has no folder /w.', { exact: true }).waitFor(); // the plan's words win over the walk's reason, as on the old screen
  assert.deepEqual(await pick.locator('[data-fdir]').allTextContents(), ['app'], 'folders only');
  assert.equal(await pick.locator('[data-slot="folder-at"]').textContent(), 'Lands in: Workspace');
  const planned = (await calls(page, 'xferPlan')).length;
  await pick.getByRole('button', { name: 'Cancel' }).click();
  await pick.waitFor({ state: 'hidden' });
  assert.equal((await calls(page, 'xferPlan')).length, planned, 'Cancel: no second plan, nothing sent');
  assert.equal(await page.getByText(/Not sent to the remote/).count(), 0);
  // Unrestricted: the whole server from the workspace; a double click opens, Select makes the plan again with the folder.
  await page.evaluate(ws => { window.__folders = async (kind, at) => at === '' || at === ws ? { status: 200, body: { workspace: ws, path: ws, parent: '/srv', dirs: [{ path: ws + '/app', name: 'app' }] } }
    : { status: 200, body: { workspace: ws, path: at, parent: ws, dirs: [] } }; }, ws);
  await btn.click();
  await pick.locator('[data-fdir="/srv/w/app"]').dblclick();
  await pick.getByText('No folders here.', { exact: true }).waitFor();
  assert.equal(await pick.locator('[data-slot="folder-at"]').textContent(), 'Lands in: /srv/w/app');
  await pick.getByRole('button', { name: 'Select' }).click();
  await page.getByText('Not sent to the remote: The remote has no folder /w.', { exact: true }).waitFor();
  assert.deepEqual((await calls(page, 'xferPlan')).at(-1).slice(1), ['/srv/w/app'], 'the plan again, to the folder picked');
  await page.evaluate(p => { window.__plan = { ...p, asked: 0, deletes: 0 }; window.__sent = { status: 413, body: { error: 'limit', message: 'One file is over the 64 GiB limit.' } }; }, plan);
  await btn.click();
  await page.locator('[data-slot="xfer-ask"]').getByText('One file is over the 64 GiB limit.', { exact: true }).waitFor();
  assert.deepEqual((await calls(page, 'sendToServer')).at(-1), [A, plan.id, null, false], 'a plan with nothing to ask sends at once');
  assert.equal(await page.locator('[data-slot="xfer-ask"]').getByRole('button', { name: 'Open Settings' }).count(), 0, 'a refusal naming no setting has only Close');
  await page.locator('[data-slot="xfer-ask"]').getByRole('button', { name: 'Close' }).click();
  // A refusal naming its limit: Open Settings goes to Remote Connect's Send files with that limit's box focused.
  await page.evaluate(() => { window.__sent = { status: 413, body: { error: 'limit', setting: 'fileMiB', message: 'One file is over the 512 MiB limit. Change it in Settings, Largest file to send.' } }; });
  await btn.click();
  await page.locator('[data-slot="xfer-ask"]').getByRole('button', { name: 'Open Settings' }).click();
  const sw = page.locator('[data-slot="settings-window"]'), largest = sw.getByRole('spinbutton', { name: 'Largest file to send' });
  await page.waitForFunction(() => document.activeElement?.id === 'xfer-fileMiB', null, { timeout: 15000 });
  assert.equal(await sw.locator('nav').getByRole('button', { name: 'Remote Connect', exact: true }).getAttribute('aria-pressed'), 'true');
  assert.deepEqual(await sw.locator('[data-slot="settings-send-files"]').getByRole('spinbutton').evaluateAll(els => els.map(e => [e.getAttribute('aria-label'), e.value])),
    [['Largest file to send', '512'], ['Most files in one send', '20000'], ['Most data in one send', '4']]);
  assert.ok(await sw.getByText('MiB, 1 to 65,536', { exact: true }).isVisible());
  if (!process.env.GITHUB_ACTIONS) { await page.waitForTimeout(300); console.log('P9_SHOT send-files ' + (await page.screenshot()).toString('base64')); }
  // A typed value saves on Enter, the rest of the settings kept; out of range goes to the nearest end; not a number puts it back.
  const saved = async () => (await calls(page, 'setSettings')).map(([s]) => s.xfer);
  await largest.fill('1024'); await largest.press('Enter');
  await page.waitForFunction(() => window.__calls.filter(c => c[0] === 'setSettings').length === 1);
  assert.equal((await calls(page, 'setSettings'))[0][0].nextChat, true);
  await largest.fill('999999'); await largest.press('Enter');
  await page.waitForFunction(() => window.__calls.filter(c => c[0] === 'setSettings').length === 2);
  assert.equal(await largest.inputValue(), '65536');
  const most = sw.getByRole('spinbutton', { name: 'Most data in one send' });
  await most.fill(''); await most.press('Tab');
  assert.equal(await most.inputValue(), '4');
  await most.fill('4'); await most.press('Enter');
  assert.deepEqual(await saved(), [{ fileMiB: 1024, files: 20000, sendGiB: 4 }, { fileMiB: 65536, files: 20000, sendGiB: 4 }], 'an unchanged or emptied value saves nothing');
  await page.close();

  // A reload that left a chat moving: no move event in 6 s, so Finish the move? (Not now keeps it).
  ({ page, scripts } = await open([...LIST, { id: D, provider: 'claude', title: 'Half moved', folder: '/w', project: null, created: T0, used: T0 + 100, state: 'moving' },
    { id: 'e5555555-5555-4555-8555-555555555555', provider: 'claude', title: 'Gone away', folder: '/w', project: null, created: T0, used: T0 + 90, state: 'moved' }]));
  const finish = page.locator('[data-slot="move-ask"]');
  await finish.getByText('Finish the move?', { exact: true }).waitFor({ timeout: 10000 });
  assert.ok(await finish.getByText('"Half moved" was moving to box when the window closed.', { exact: false }).isVisible());
  await finish.getByRole('button', { name: 'Not now' }).click();
  await finish.waitFor({ state: 'hidden' });
  assert.deepEqual(await calls(page, 'sendToServer'), []);
  // A chat moving or moved is frozen here, with the old screen's words: the box takes nothing and says where it went.
  const box = page.getByRole('textbox', { name: 'Message composer' }), label = page.locator('[data-slot="away-label"]');
  await page.locator('[data-slot="sidebar-thread-card"]', { hasText: 'Half moved' }).click();
  await label.getByText('Moving to the remote…', { exact: true }).waitFor();
  assert.equal(await box.isDisabled(), true);
  assert.equal(await box.getAttribute('placeholder'), 'Moving to the remote…');
  await page.locator('[data-slot="sidebar-thread-card"]', { hasText: 'Gone away' }).click();
  await label.getByText('Moved to the remote', { exact: true }).waitFor();
  assert.equal(await box.isDisabled(), true);
  assert.equal(await box.getAttribute('placeholder'), 'This chat carries on at the remote: open it there (the title-bar badge switches to it)');
  await page.locator('[data-slot="sidebar-thread-card"]', { hasText: 'Old chat' }).click();
  await label.waitFor({ state: 'detached' });
  assert.equal(await box.isDisabled(), false);
  await page.close();

  // After Open it: the window reloads on the remote, whose chat list comes 2 s later; the moved chat still opens then.
  ({ page } = await open(LIST, { after: B, late: true }));
  await page.locator('[data-slot="sidebar-thread-card"][data-active="true"]', { hasText: 'Old chat' }).waitFor({ timeout: 10000 });
  assert.equal(await page.evaluate(() => localStorage.getItem('p9-after-move')), null, 'the mark is used once');
  await page.close();
  assert.deepEqual(errors, []);
});

// /next's git actions go through the live store, one at a time per chat; the answer's status replaces the shown
// one and the folder is read again; no answer reads as daemon-unavailable (git-card.mjs send).
test('live store: a git action runs one at a time, its answer\'s status shows, and the folder is read again', async (t) => {
  const ST = { root: '/w', branch: 'next/x', head: 'abc1234', ahead: 0, behind: 0, files: [{ path: 'a', xy: ' M' }] };
  let release, answer = null;
  const b = bridge({ act: (action) => action === 'gitAct' ? new Promise((r, no) => { release = () => answer ? r(answer) : no(new Error('gone')); }) : ({
    macros: { status: 200, body: { macros: [] } }, macroRuns: { status: 200, body: { runs: [] } },
    chatFolder: { status: 200, body: { folder: '/w', branch: 'next/x', cursor: 8 } },
    gitStatus: { status: 200, body: ST },
  })[action] || null });
  const acts = () => b.calls.filter(([a]) => a === 'gitAct').length;
  const store = createLiveStore(createSeededFakeStore(), b.bridge).start();
  t.after(() => { store.stop(); b.push(); });
  let s = await until(store, s => s.git?.st?.branch === 'next/x');
  assert.deepEqual(s.git, { st: ST, run: null, pr: null });
  const act = { action: 'push', root: '/w', branch: 'next/x', head: 'abc1234' };
  const first = store.gitAct(act, 'Pushing…');
  s = await until(store, s => s.git.run === 'Pushing…');
  assert.equal(await store.gitAct(act, 'Pushing…'), null, 'a second action while one is out sends nothing');
  const reads = b.calls.filter(([a]) => a === 'gitStatus').length;
  await waitFor(() => acts() === 1, 'the action reached the bridge');
  answer = { status: 200, body: { ref: 'next/x', remote: 'origin', tracked: true, git: { ...ST, files: [], ahead: 0, head: 'def5678' } } };
  release();
  assert.equal((await first).body.ref, 'next/x', 'the daemon\'s answer comes back to the card');
  s = await until(store, s => s.git.run === null && s.git.st.head === 'def5678');
  assert.deepEqual(b.calls.filter(([a]) => a === 'gitAct').map(([, x]) => [x.id, x.act]), [[A, act]], 'one action, on the open chat');
  await waitFor(() => b.calls.filter(([a]) => a === 'gitStatus').length > reads, 'the folder is read again after the action');
  answer = null; // the bridge threw: no answer at all
  const lost = store.gitAct(act, 'Pushing…');
  await waitFor(() => acts() === 2, 'the second action reached the bridge'); release();
  assert.deepEqual(await lost, { status: 503, body: { error: 'daemon-unavailable' } });
});

// The branch's PR on a live chat: read with the status, again when the menu opens and after a merge; View PR gives the
// link only when GitHub's new answer names the same PR on the same branch; the sidebar row carries its mark.
test('live store: the branch PR is read with the status and again when asked, View PR checks the answer, the sidebar gets its mark', async (t) => {
  const ST = { root: '/w', branch: 'next/x', head: 'abc1234', remote: 'origin', upBranch: 'next/x', ahead: 0, behind: 0, files: [] };
  const U = 'https://github.com/o/r/pull/7';
  const PR = n => ({ root: '/w', remote: 'origin', branch: 'next/x', local: 'next/x', head: 'abc1234', gh: 'ok',
    pr: { number: n, title: 'T', url: n === 7 ? U : 'https://github.com/o/r/pull/' + n, isDraft: false, checksWord: '2 passed',
      detail: { state: 'OPEN', isDraft: false, mergeable: 'MERGEABLE', checks: 'SUCCESS', methods: ['squash'], base: 'main', headOid: 'abc1234' } } });
  let prAnswer = { status: 200, body: PR(7) };
  const b = bridge({ act: (action) => ({
    macros: { status: 200, body: { macros: [] } }, macroRuns: { status: 200, body: { runs: [] } },
    chatFolder: { status: 200, body: { folder: '/w', branch: 'next/x', cursor: 8 } },
    gitStatus: { status: 200, body: ST }, gitPr: prAnswer,
    gitAct: { status: 200, body: { merged: true, number: 7, repo: 'o/r' } },
  })[action] || null });
  const reads = () => b.calls.filter(([a]) => a === 'gitPr').length;
  const store = createLiveStore(createSeededFakeStore(), b.bridge).start();
  t.after(() => { store.stop(); b.push(); });
  let s = await until(store, s => s.git?.pr?.pr?.number === 7);
  assert.deepEqual(b.calls.filter(([a]) => a === 'gitPr').map(([, x]) => x.id), [A], 'one PR read, for the open chat');
  s = await until(store, s => s.chats.find(c => c.id === A)?.pr);
  assert.deepEqual(s.chats.find(c => c.id === A).pr, { number: 7, url: U, state: 'OPEN', draft: false, checks: 'SUCCESS', title: '#7 T' }, 'the sidebar row\'s mark');
  const n = reads(); store.gitPr();
  await waitFor(() => reads() > n, 'the menu opening reads the PR again');
  assert.deepEqual(await store.viewPr(), { url: U });
  // GitHub now names another PR for the branch: nothing opens.
  prAnswer = { status: 200, body: PR(9) };
  assert.deepEqual(await store.viewPr(), { why: 'The pull request changed while GitHub answered: it is now #9. Nothing was opened; look again.' });
  // The checkout moved while GitHub answered: nothing opens, and no PR shows until the status is read again.
  prAnswer = { status: 409, body: { error: 'branch-moved' } };
  assert.deepEqual(await store.viewPr(), { why: 'The branch changed while GitHub answered. Nothing was opened; look again.' });
  prAnswer = { status: 200, body: PR(7) };
  s = await until(store, s => s.git?.pr?.pr?.number === 7);
  const m = reads();
  await store.gitAct({ action: 'merge', root: '/w', branch: 'next/x', number: 7, prHead: 'abc1234', confirm: 'm1' }, 'Merging…');
  await waitFor(() => reads() > m, 'a merge reads the PR again');
  // GitHub gave no answer: the menu says so instead of a PR.
  prAnswer = { status: 503, body: { error: 'daemon-unavailable' } };
  store.gitPr();
  s = await until(store, s => s.git?.pr?.gh === 'error');
  assert.equal(s.git.pr.pr, null);
});

// The Workspace card's git row on a live chat: Commit opens the dialog (ticks, message, the default branch on its
// button), a refused commit says why under the row and reopens with what was typed, Push asks first and sends the
// confirmation, Pull from the menu; each answer's words are git-state.mjs's.
test('/next: the git row commits, pushes after its confirmation and pulls, and says each answer', { timeout: 60000 }, async (t) => {
  const server = http.createServer(async (req, res) => {
    let f = path.join(distDir, new URL(req.url, 'http://x').pathname);
    try { if ((await stat(f)).isDirectory()) f = path.join(f, 'index.html'); res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); res.end(await readFile(f)); } catch { res.writeHead(404); res.end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(({ LIST, HISTORY }) => {
    const ST = { root: '/w', branch: 'main', isDefault: true, defaultBranch: 'main', head: 'abc1234', remote: 'origin', upstream: 'origin/main', upRemote: 'origin', upBranch: 'main',
      ahead: 0, behind: 0, stamp: 's1', files: [{ path: 'a.txt', xy: ' M' }, { path: 'b.txt', xy: '??' }] };
    let cur = ST, n = 0;
    window.sent = []; window.reads = 0;
    // A file changed elsewhere (an agent's turn) while the commit form is open.
    window.grow = () => { cur = { ...cur, stamp: 's2', files: [...cur.files, { path: 'c.txt', xy: '??' }] }; };
    // The daemon's answers to each git action, in order.
    const ANSWERS = [
      () => ({ status: 409, body: { error: 'step-failed', step: 'hook', output: 'lint failed' } }),
      () => ({ status: 200, body: { git: (cur = { ...ST, files: [], ahead: 1, head: 'def5678' }) } }),
      () => ({ status: 409, body: { error: 'confirm-push', ref: 'main', remote: 'origin', label: 'git@example.com:o/r.git', isDefault: true, token: 't1' } }),
      () => ({ status: 200, body: { ref: 'main', remote: 'origin', tracked: true, git: (cur = { ...cur, ahead: 0 }) } }),
      () => ({ status: 200, body: { upToDate: true, git: cur } }),
    ];
    window.p9 = { chat: async (action, body) => {
      if (action === 'list') return { status: 200, body: { conversations: LIST, lists: {} } };
      if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: 'P9 · Event Horizon', folder: '/w' }] } };
      if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: 8 } };
      if (action === 'events' && body.only) return { status: 200, body: { events: HISTORY.filter(e => body.only.includes(e.conversation)), cursor: 8 } };
      if (action === 'gitStatus') { window.reads++; return { status: 200, body: cur }; }
      if (action === 'macros') return { status: 200, body: { macros: [] } };
      if (action === 'macroRuns') return { status: 200, body: { runs: [] } };
      if (action === 'chatFolder') return { status: 200, body: { folder: '/w', branch: 'main', cursor: 8 } };
      if (action === 'gitAct') { window.sent.push(body.act); return ANSWERS[n++](); }
      return new Promise(() => {});
    } };
  }, { LIST, HISTORY });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  const go = page.locator('[data-slot="git-go"]'), said = page.locator('[data-slot="toast-title"]');
  await go.filter({ hasText: 'Commit' }).waitFor({ timeout: 15000 });
  const sent = () => page.evaluate(() => window.sent);
  await go.click();
  const dlg = page.locator('[data-slot="git-commit"]');
  await dlg.getByText('the default branch').waitFor();
  const ok = dlg.locator('[data-slot="git-commit-ok"]');
  assert.equal(await ok.textContent(), 'Commit to main', 'the button names the default branch');
  await ok.click();
  await dlg.getByRole('alert').filter({ hasText: 'Write a commit message.' }).waitFor();
  await dlg.locator('label', { hasText: 'b.txt' }).getByRole('checkbox').click();
  await dlg.locator('textarea').fill('Fix the thing');
  await ok.click();
  await said.filter({ hasText: 'A commit hook refused it: lint failed' }).waitFor();
  // A notice bottom right, as the old card's toast: its level and kind, held while the pointer is on it, gone 6 s after it leaves.
  const notice = page.locator('[data-slot="toast"]', { hasText: 'A commit hook refused it' });
  assert.deepEqual([await notice.getAttribute('data-type'), await notice.locator('[data-slot="toast-description"]').textContent()], ['warning', 'git']);
  const at = await notice.boundingBox(), vp = page.viewportSize();
  assert.ok(at.x + at.width > vp.width - 40 && at.y + at.height > vp.height - 40, 'bottom right: ' + JSON.stringify(at));
  assert.deepEqual((await sent())[0], { action: 'commit', root: '/w', branch: 'main', head: 'abc1234', stamp: 's1', message: 'Fix the thing', files: ['a.txt'], confirmDefault: true });
  await go.click();
  assert.equal(await dlg.locator('textarea').inputValue(), 'Fix the thing', 'a refused commit reopens with its message');
  // Over an open dialog, as the old toasts rise above one: the pointer reaches it (hover fails on a covered element).
  if (!process.env.GITHUB_ACTIONS) { await page.waitForTimeout(800); console.log('P9_SHOT notice ' + (await page.screenshot()).toString('base64')); } // after the dialog's own fade-in
  await notice.hover({ timeout: 3000 });
  await page.waitForTimeout(6500);
  assert.equal(await notice.count(), 1, 'hovering holds it past its 6 s');
  await page.mouse.move(5, 5);
  await notice.waitFor({ state: 'detached', timeout: 9000 });
  assert.equal(await dlg.locator('label', { hasText: 'b.txt' }).getByRole('checkbox').getAttribute('aria-checked'), 'false', 'and its ticks');
  // The status read again while the form is open (here on the window's focus) changes nothing it commits.
  const reads = await page.evaluate(() => window.reads);
  await page.evaluate(() => { window.grow(); window.dispatchEvent(new Event('focus')); });
  await page.waitForFunction(r => window.reads > r, reads);
  await page.waitForTimeout(200);
  assert.equal(await dlg.locator('label', { hasText: 'c.txt' }).count(), 0, 'a file changed after the form opened is not in it');
  await dlg.locator('input[name="nb"]').fill('feat/x');
  assert.equal(await ok.textContent(), 'Commit on feat/x', 'a new branch names it instead');
  await dlg.locator('input[name="nb"]').fill('');
  await ok.click();
  await said.filter({ hasText: /^Committed$/ }).waitFor();
  assert.deepEqual((await sent())[1], { action: 'commit', root: '/w', branch: 'main', head: 'abc1234', stamp: 's1', message: 'Fix the thing', files: ['a.txt'], confirmDefault: true },
    'the files, head and stamp as the form opened on them, so the daemon refuses a commit whose staging changed since');
  await go.filter({ hasText: 'Push' }).click();
  const ask = page.locator('[data-slot="git-push-ask"]');
  await ask.getByText('is the default branch of').waitFor();
  assert.ok((await ask.textContent()).includes('git@example.com:o/r.git'), 'the push names where it goes');
  await ask.getByRole('button', { name: 'Push to main' }).click();
  await said.filter({ hasText: 'Pushed to main on origin' }).waitFor();
  assert.deepEqual((await sent()).slice(2).map(a => [a.action, a.confirm]), [['push', undefined], ['push', 't1']], 'the push is sent again with the confirmation');
  await go.filter({ hasText: 'Up to date' }).waitFor();
  assert.ok(await go.isDisabled(), 'nothing to push');
  await page.locator('[data-slot="git-menu"]').click();
  await page.locator('[data-git-item="pull"]').click();
  await said.filter({ hasText: 'Already up to date with main\'s upstream.' }).waitFor();
  assert.deepEqual((await sent())[4], { action: 'pull', root: '/w', branch: 'main', head: 'def5678' });
  assert.deepEqual(errors, []);
});

// An idle chat whose PR checks are running: the 30 s re-read of the PR changes nothing on screen while GitHub answers
// the same thing. The row stays, the cards under it do not move, and the thread is not touched and keeps its place.
test('/next: an idle chat stays still while its running PR checks are read again', { timeout: 90000 }, async (t) => {
  const server = http.createServer(async (req, res) => {
    let f = path.join(distDir, new URL(req.url, 'http://x').pathname);
    try { if ((await stat(f)).isDirectory()) f = path.join(f, 'index.html'); res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); res.end(await readFile(f)); } catch { res.writeHead(404); res.end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const LONG = [{ ...LIST[0], used: T0 + 200000 }];
  const LONG_HISTORY = Array.from({ length: 30 }, (_, i) => [ev(3 * i + 1, A, 'user', { text: 'Question ' + i }),
    ev(3 * i + 2, A, 'update', { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: `Answer ${i}: ` + 'some words to read '.repeat(30) }, messageId: 'm' + i }),
    ev(3 * i + 3, A, 'turn-end', { stopReason: 'end_turn' })]).flat();
  // Desktop, then the phone (the card is not on the phone's chat screen; its thread must stay still all the same).
  for (const [name, viewport] of [['desk', { width: 1440, height: 900 }], ['phone', { width: 390, height: 844 }]]) {
    const page = await browser.newPage({ viewport });
    const errors = []; page.on('pageerror', e => errors.push(e.message));
    await page.clock.install();
    await page.addInitScript(({ LIST, HISTORY }) => {
      const ST = { root: '/w', branch: 'feat/x', isDefault: false, defaultBranch: 'main', head: 'abc1234', remote: 'origin', upstream: 'origin/feat/x', upRemote: 'origin', upBranch: 'feat/x', ahead: 0, behind: 0, stamp: 's1', files: [] };
      const pr = { number: 7, url: 'https://github.com/o/r/pull/7', title: 'Add the thing', isDraft: false, checksWord: '3 running', detail: { state: 'OPEN', isDraft: false, mergeable: 'MERGEABLE', checks: 'PENDING', methods: ['squash'], base: 'main', headOid: 'abc1234' } };
      // Each PR read waits for the test to answer it, as GitHub takes its time.
      window.prReads = 0; window.prAnswers = [];
      window.p9 = { chat: async (action, body) => {
        if (action === 'list') return { status: 200, body: { conversations: LIST, lists: {} } };
        if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: 'P9 · Event Horizon', folder: '/w' }] } };
        if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: 90 } };
        if (action === 'events' && body.only) return { status: 200, body: { events: HISTORY.filter(e => body.only.includes(e.conversation)), cursor: 90 } };
        if (action === 'events') return new Promise(r => setTimeout(() => r({ status: 200, body: { events: [], cursor: 90 } }), body.wait));
        if (action === 'gitStatus') return { status: 200, body: ST };
        if (action === 'gitPr') { window.prReads++; return new Promise(r => window.prAnswers.push(() => r({ status: 200, body: { root: '/w', remote: 'origin', branch: 'feat/x', local: 'feat/x', head: 'abc1234', gh: 'ok', pr } }))); }
        if (action === 'macros') return { status: 200, body: { macros: [] } };
        if (action === 'macroRuns') return { status: 200, body: { runs: [] } };
        if (action === 'chatFolder') return { status: 200, body: { folder: '/w', branch: 'feat/x', cursor: 90 } };
        return new Promise(() => {});
      } };
    }, { LIST: LONG, HISTORY: LONG_HISTORY });
    await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
    const answer = () => page.evaluate(() => window.prAnswers.splice(0).forEach(f => f()));
    await page.waitForFunction(() => window.prReads === 1);
    await answer();
    const row = page.locator('[data-slot="git-pr"]');
    if (name === 'desk') await row.filter({ hasText: '3 running' }).waitFor();
    await page.getByText('Answer 29:').waitFor();
    await page.locator('[data-slot="thread-scroll"]').evaluate(e => { e.scrollTop = Math.round((e.scrollHeight - e.clientHeight) / 2); });
    const watch = () => page.evaluate(() => {
      const thread = document.querySelector('[data-slot="thread-scroll"]'), card = document.querySelector('[data-slot="git-actions"]');
      window.seen = { thread: 0, row: 0, top: thread.scrollTop };
      new MutationObserver(l => { window.seen.thread += l.length; }).observe(thread, { subtree: true, childList: true, attributes: true, characterData: true });
      if (card) new MutationObserver(l => { window.seen.row += l.filter(m => [...m.removedNodes].some(n => n.dataset?.slot === 'git-pr')).length; }).observe(card, { childList: true });
    });
    await watch();
    // The re-read's timer fires: one read goes out, and while GitHub has not answered the row should still be there.
    await page.clock.runFor(30001);
    await page.waitForFunction(() => window.prReads === 2);
    await page.waitForTimeout(100);
    if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT chat-jump-' + name + '-during-reread ' + (await page.screenshot({ type: 'png' })).toString('base64'));
    const during = await row.count();
    await answer();
    await page.waitForTimeout(100);
    const seen = await page.evaluate(() => ({ ...window.seen, now: document.querySelector('[data-slot="thread-scroll"]').scrollTop }));
    // The row is on the desktop's card only; the phone's chat screen has no card.
    assert.deepEqual({ ...seen, during }, { thread: 0, row: 0, top: seen.top, now: seen.top, during: name === 'desk' ? 1 : 0 }, name + ': the row stayed while its checks were read again, nothing in the thread changed, and the reader is where they were');
    assert.deepEqual(errors, []);
    await page.close();
  }
});

// The Workspace card's PR row on a live chat: Ready on a draft, Fix puts the failing checks in the chat's box, Merge
// asks first and sends the confirmation, View PR opens the link GitHub gave again, Open PR's dialog starts from the
// commit and refuses no title; the sidebar row carries #N.
test('/next: the PR row readies, fixes into the box, merges after its ask, views and opens a PR', { timeout: 60000 }, async (t) => {
  const server = http.createServer(async (req, res) => {
    let f = path.join(distDir, new URL(req.url, 'http://x').pathname);
    try { if ((await stat(f)).isDirectory()) f = path.join(f, 'index.html'); res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); res.end(await readFile(f)); } catch { res.writeHead(404); res.end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(({ LIST, HISTORY }) => {
    const ST = { root: '/w', branch: 'feat/x', isDefault: false, defaultBranch: 'main', head: 'abc1234', remote: 'origin', upstream: 'origin/feat/x', upRemote: 'origin', upBranch: 'feat/x',
      ahead: 0, behind: 0, stamp: 's1', files: [] };
    const D = { state: 'OPEN', isDraft: true, mergeable: 'MERGEABLE', checks: 'SUCCESS', methods: ['squash'], base: 'main', headOid: 'abc1234' };
    // The branch's PR as GitHub has it; the test changes it between steps.
    window.setPr = (detail) => { window.pr = detail && { number: 7, url: 'https://github.com/o/r/pull/7', title: 'Add the thing', isDraft: detail.isDraft, checksWord: detail.checks === 'FAILURE' ? '1 failing' : '2 passed', detail: { ...D, ...detail } }; };
    window.setPr({});
    window.sent = []; window.opened = [];
    let n = 0;
    const ANSWERS = [
      () => ({ status: 200, body: { number: 7, repo: 'o/r' } }),
      () => ({ status: 409, body: { error: 'confirm-merge', number: 7, title: 'Add the thing', base: 'main', repo: 'o/r', prHead: 'abc1234', method: 'squash', token: 'm1' } }),
      () => ({ status: 200, body: { merged: true, number: 7, repo: 'o/r' } }),
      () => ({ status: 409, body: { error: 'confirm-pr', source: 'o/r', branch: 'feat/x', base: 'o/r', baseBranch: 'main', subject: 'From the commit', text: 'Its body', token: 'p1' } }),
      () => ({ status: 200, body: { source: 'o/r', branch: 'feat/x', pr: { number: 8, repo: 'o/r', isDraft: true } } }),
    ];
    window.p9 = { openLink: async (u) => { window.opened.push(u); return { opened: true }; }, chat: async (action, body) => {
      if (action === 'list') return { status: 200, body: { conversations: LIST, lists: {} } };
      if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: 'P9 · Event Horizon', folder: '/w' }] } };
      if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: 8 } };
      if (action === 'events' && body.only) return { status: 200, body: { events: HISTORY.filter(e => body.only.includes(e.conversation)), cursor: 8 } };
      if (action === 'gitStatus') return { status: 200, body: ST };
      if (action === 'gitPr') return { status: 200, body: { root: '/w', remote: 'origin', branch: 'feat/x', local: 'feat/x', head: 'abc1234', gh: 'ok', pr: window.pr } };
      if (action === 'macros') return { status: 200, body: { macros: [] } };
      if (action === 'macroRuns') return { status: 200, body: { runs: [] } };
      if (action === 'chatFolder') return { status: 200, body: { folder: '/w', branch: 'feat/x', cursor: 8 } };
      if (action === 'gitAct') { window.sent.push(body.act); return ANSWERS[n++](); }
      return new Promise(() => {});
    } };
  }, { LIST, HISTORY });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  const row = page.locator('[data-slot="git-pr"]'), prGo = row.locator('[data-slot="git-pr-go"]'), said = page.locator('[data-slot="toast-title"]');
  const sent = () => page.evaluate(() => window.sent);
  const menu = async () => { await page.locator('[data-slot="git-menu"]').click(); await page.locator('[data-git-item="view-pr"]').waitFor(); };
  await prGo.filter({ hasText: 'Ready' }).waitFor({ timeout: 15000 });
  assert.equal(await row.locator('b').textContent(), '#7');
  assert.equal(await row.locator('b').getAttribute('title'), '#7 Add the thing');
  assert.equal(await page.locator('[data-slot="thread-pr"]').textContent(), '#7', 'the sidebar row carries the PR number');
  // Ready: the PR is no longer a draft, and its checks now fail.
  await page.evaluate(() => window.setPr({ isDraft: false, checks: 'FAILURE', failing: [{ name: 'lint', url: 'https://ci.example/1' }] }));
  await prGo.click();
  await said.filter({ hasText: 'Pull request #7 is ready for review.' }).waitFor();
  assert.deepEqual((await sent())[0], { action: 'ready', root: '/w', branch: 'feat/x', number: 7, prHead: 'abc1234' });
  // Fix: the task goes into the chat's box, nothing is sent.
  await prGo.filter({ hasText: 'Fix' }).click();
  const box = page.locator('[data-slot="chat-dock"] textarea[aria-label="Message composer"]');
  await page.waitForFunction(() => /failing checks/.test(document.querySelector('[data-slot="chat-dock"] textarea[aria-label="Message composer"]')?.value));
  assert.equal(await box.inputValue(), 'Pull request #7 (Add the thing) has failing checks:\n- lint https://ci.example/1\nFind why each fails, fix it, and push.');
  assert.equal((await sent()).length, 1, 'Fix sends nothing');
  // The checks pass now: opening the menu reads the PR again; View PR opens the link GitHub gave.
  await page.evaluate(() => window.setPr({ isDraft: false }));
  await menu();
  await page.locator('[data-git-item="view-pr"]', { hasText: 'View PR #7' }).click();
  await page.waitForFunction(() => window.opened.length === 1);
  assert.deepEqual(await page.evaluate(() => window.opened), ['https://github.com/o/r/pull/7']);
  // Merge asks first, naming the method, PR, base, repository and commit, then sends the confirmation.
  await prGo.filter({ hasText: 'Squash and merge' }).click();
  const ask = page.locator('[data-slot="git-merge-ask"]');
  await ask.getByText('Squash and merge #7?').waitFor();
  assert.match(await ask.textContent(), /Add the thing goes into main on o\/r, at commit abc1234/);
  await page.evaluate(() => window.setPr(null));
  await ask.getByRole('button', { name: 'Squash and merge' }).click();
  await said.filter({ hasText: 'Merged pull request #7 on o/r.' }).waitFor();
  assert.deepEqual((await sent()).slice(1).map(a => [a.action, a.number, a.prHead, a.confirm]), [['merge', 7, 'abc1234', undefined], ['merge', 7, 'abc1234', 'm1']]);
  await row.waitFor({ state: 'detached' });
  // Open PR: the dialog starts from the commit, refuses no title, and sends what was typed with the confirmation.
  await menu();
  await page.locator('[data-git-item="open-pr"]:not([data-disabled])').click();
  const dlg = page.locator('[data-slot="git-open-pr"]');
  await dlg.getByText('feat/x').first().waitFor();
  assert.equal(await dlg.locator('input[name="title"]').inputValue(), 'From the commit');
  assert.equal(await dlg.locator('textarea[name="body"]').inputValue(), 'Its body');
  await dlg.locator('input[name="title"]').fill('');
  await dlg.locator('[data-slot="git-open-pr-ok"]').click();
  await dlg.getByRole('alert').filter({ hasText: 'Write a title.' }).waitFor();
  await dlg.locator('input[name="title"]').fill('The new PR');
  await dlg.locator('[data-slot="git-open-pr-ok"]').click();
  await said.filter({ hasText: 'Opened pull request #8 on o/r as a draft. View PR opens it.' }).waitFor();
  assert.deepEqual((await sent()).slice(3), [{ action: 'open-pr', root: '/w', branch: 'feat/x', head: 'abc1234' },
    { action: 'open-pr', root: '/w', branch: 'feat/x', head: 'abc1234', confirm: 'p1', title: 'The new PR', body: 'Its body', draft: true }]);
  assert.deepEqual(errors, []);
});

// Write it in /next's commit and Open PR dialogs: the ticked files go to the writer, its text fills an empty message (and
// never one typed while it wrote), the button is off while the message has text, no ticked file says so and sends
// nothing, a refusal says the old toast's words in the dialog, and the PR's title and body fill only if untouched.
test('/next: Write it drafts the commit message and the PR text, and never replaces what was typed', { timeout: 60000 }, async (t) => {
  const server = http.createServer(async (req, res) => {
    let f = path.join(distDir, new URL(req.url, 'http://x').pathname);
    try { if ((await stat(f)).isDirectory()) f = path.join(f, 'index.html'); res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); res.end(await readFile(f)); } catch { res.writeHead(404); res.end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(({ LIST, HISTORY }) => {
    const ST = { root: '/w', branch: 'feat/x', isDefault: false, defaultBranch: 'main', head: 'abc1234', remote: 'origin', upstream: 'origin/feat/x', upRemote: 'origin', upBranch: 'feat/x',
      ahead: 1, behind: 0, stamp: 's1', files: [{ path: 'a.txt', xy: ' M' }, { path: 'b.txt', xy: '??' }] };
    window.sent = [];
    // Each Write it waits for the test's answer (window.release), so the test can type while it writes.
    window.p9 = { chat: async (action, body) => {
      if (action === 'list') return { status: 200, body: { conversations: LIST, lists: {} } };
      if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: 'P9 · Event Horizon', folder: '/w' }] } };
      if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: 8 } };
      if (action === 'events' && body.only) return { status: 200, body: { events: HISTORY.filter(e => body.only.includes(e.conversation)), cursor: 8 } };
      if (action === 'gitStatus') return { status: 200, body: ST };
      if (action === 'gitPr') return { status: 200, body: { root: '/w', remote: 'origin', branch: 'feat/x', local: 'feat/x', head: 'abc1234', gh: 'ok', pr: null } };
      if (action === 'macros') return { status: 200, body: { macros: [] } };
      if (action === 'macroRuns') return { status: 200, body: { runs: [] } };
      if (action === 'chatFolder') return { status: 200, body: { folder: '/w', branch: 'feat/x', cursor: 8 } };
      if (action === 'gitAct') {
        window.sent.push(body.act);
        if (body.act.action === 'open-pr') return { status: 409, body: { error: 'confirm-pr', source: 'o/r', branch: 'feat/x', base: 'o/r', baseBranch: 'main', subject: 'From the commit', text: 'Its body', token: 'p1' } };
        return new Promise(r => { window.release = r; });
      }
      return new Promise(() => {});
    } };
  }, { LIST, HISTORY });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  const sent = () => page.evaluate(() => window.sent);
  // Waits for the Write it the page sent, then answers it; each answer is used once.
  const release = async (answer) => { await page.waitForFunction(() => window.release); await page.evaluate(a => { const r = window.release; window.release = null; r(a); }, answer); };
  const go = page.locator('[data-slot="git-go"]');
  await go.filter({ hasText: 'Commit' }).waitFor({ timeout: 15000 });
  await go.click();
  const dlg = page.locator('[data-slot="git-commit"]'), msg = dlg.locator('textarea'), write = dlg.locator('[data-slot="git-write"]');
  await write.waitFor();
  await dlg.locator('label', { hasText: 'b.txt' }).getByRole('checkbox').click();
  await write.click();
  await write.filter({ hasText: 'Writing…' }).waitFor();
  assert.ok(await write.isDisabled(), 'off while it writes');
  assert.deepEqual((await sent())[0], { action: 'write', kind: 'commit', files: ['a.txt'] }, 'only the ticked files');
  await release({ status: 200, body: { message: 'Drafted message' } });
  await page.waitForFunction(() => document.querySelector('[data-slot="git-commit"] textarea')?.value === 'Drafted message');
  await write.filter({ hasText: 'Write it' }).waitFor();
  assert.ok(await write.isDisabled(), 'off while the message has text');
  // Typed while it wrote: the answer fills nothing.
  await msg.fill('');
  await write.click();
  await msg.fill('Mine');
  await release({ status: 200, body: { message: 'Second draft' } });
  await write.filter({ hasText: 'Write it' }).waitFor();
  assert.equal(await msg.inputValue(), 'Mine', 'what was typed meanwhile wins');
  // A refusal says why in the dialog.
  await msg.fill('');
  await write.click();
  // The daemon refuses with 409 (a 503 is no answer, which the call asks once more).
  await release({ status: 409, body: { error: 'agent-lock-on' } });
  await dlg.getByRole('alert').filter({ hasText: 'The agent lock is on, so no agent starts. Write it yourself, or turn the lock off.' }).waitFor();
  assert.equal(await msg.inputValue(), '');
  // No ticked file: said, nothing sent.
  await dlg.locator('label', { hasText: 'a.txt' }).getByRole('checkbox').click();
  await write.click();
  await dlg.getByRole('alert').filter({ hasText: 'Pick at least one file.' }).waitFor();
  assert.equal((await sent()).length, 3, 'nothing sent with no file ticked');
  await dlg.getByRole('button', { name: 'Cancel' }).click();
  // Open PR: Write it sends the base and fills the untouched title and body.
  await page.locator('[data-slot="git-menu"]').click();
  await page.locator('[data-git-item="open-pr"]:not([data-disabled])').click();
  const pr = page.locator('[data-slot="git-open-pr"]'), pw = pr.locator('[data-slot="git-write"]');
  await pw.waitFor();
  await pw.click();
  assert.deepEqual((await sent()).at(-1), { action: 'write', kind: 'pr', base: 'o/r', baseBranch: 'main' });
  await release({ status: 200, body: { title: 'Drafted title', body: 'Drafted body' } });
  await page.waitForFunction(() => document.querySelector('[data-slot="git-open-pr"] input[name="title"]')?.value === 'Drafted title');
  assert.equal(await pr.locator('textarea[name="body"]').inputValue(), 'Drafted body');
  // The title changed while it wrote: neither field is filled.
  await pw.click();
  await pr.locator('input[name="title"]').fill('My title');
  await release({ status: 200, body: { title: 'Other', body: 'Other body' } });
  await pw.filter({ hasText: 'Write it' }).waitFor();
  assert.equal(await pr.locator('input[name="title"]').inputValue(), 'My title');
  assert.equal(await pr.locator('textarea[name="body"]').inputValue(), 'Drafted body', 'what was typed meanwhile wins');
  assert.deepEqual(errors, []);
});

test('live store: the macro form saves, edits and deletes in the open chat\'s project, the card takes each answer at once, a refusal and no answer are said', async (t) => {
  const M1 = '44444444-4444-4444-8444-444444444444', M2 = '55555555-5555-4555-8555-555555555555';
  let list = [{ id: M1, rev: 'r1', name: 'Run tests', kind: 'command', command: 'pnpm t' }], next = [];
  const b = bridge({ act: (a, body) => a === 'macros' ? body.id === 'p1' && { status: 200, body: { macros: list } }
    : a === 'macroRuns' ? { status: 200, body: { runs: [] } }
    : a === 'saveMacro' || a === 'deleteMacro' ? (async x => {
      // The daemon keeps what it saved, so the card's next read of the list has it.
      const r = await (typeof x === 'function' ? x() : x), m = r.body?.macro;
      if (r.status === 200) list = a === 'deleteMacro' ? list.filter(y => y.id !== body.macro) : [...list.filter(y => y.id !== m.id), m].sort((p, q) => (p.id > q.id) - (p.id < q.id));
      return r;
    })(next.shift()) : null });
  const store = createLiveStore(createSeededFakeStore(), b.bridge).start();
  t.after(() => { store.stop(); b.push(); });
  await until(store, s => s.macros.length === 1);
  assert.deepEqual(store.macroProject(), { id: 'p1', name: 'P9 · Event Horizon', macros: list }, 'the open chat\'s project and its macros');
  const noOp = ({ op, ...x }) => x, sent = a => b.calls.filter(([x]) => x === a).map(([, y]) => noOp(y));
  // A new one: no rev; the card shows it before the list is read again.
  const made = { id: M2, rev: 'r9', name: 'Lint', kind: 'command', command: 'pnpm lint' };
  next.push({ status: 200, body: { macro: made, released: [] } });
  let r = await store.saveMacro('p1', M2, undefined, { name: 'Lint', kind: 'command', command: 'pnpm lint' });
  assert.equal(r.status, 200);
  assert.deepEqual(sent('saveMacro'), [{ id: 'p1', macro: M2, fields: { name: 'Lint', kind: 'command', command: 'pnpm lint' } }], 'a new macro is sent with no rev');
  assert.deepEqual(store.getState().macros.map(m => m.title), ['Run tests', 'Lint'], 'the saved macro is on the card at once');
  // An edit: the rev as it opened, and the card row takes the new rev (so Save and run runs what was saved).
  next.push({ status: 200, body: { macro: { ...list[0], rev: 'r2', name: 'Run all tests' } } });
  await store.saveMacro('p1', M1, 'r1', { name: 'Run all tests', kind: 'command', command: 'pnpm t' });
  assert.deepEqual(sent('saveMacro')[1], { id: 'p1', macro: M1, rev: 'r1', fields: { name: 'Run all tests', kind: 'command', command: 'pnpm t' } });
  assert.deepEqual(store.macroProject().macros.map(m => [m.name, m.rev]), [['Run all tests', 'r2'], ['Lint', 'r9']]);
  // A refusal comes back as the daemon said it, and changes nothing.
  next.push({ status: 409, body: { error: 'key-taken' } });
  r = await store.saveMacro('p1', M2, 'r9', { name: 'Lint', kind: 'command', command: 'pnpm lint', key: 'Alt+R' });
  assert.deepEqual(r, { status: 409, body: { error: 'key-taken' } });
  assert.equal(store.macroProject().macros.length, 2);
  // Delete: its rev; the row goes at once.
  next.push({ status: 200, body: {} });
  await store.deleteMacro('p1', M2, 'r9');
  assert.deepEqual(sent('deleteMacro'), [{ id: 'p1', macro: M2, rev: 'r9' }]);
  assert.deepEqual(store.getState().macros.map(m => m.title), ['Run all tests'], 'the deleted macro left the card');
  // No answer from the daemon: daemon-unavailable, nothing changed.
  next.push(() => Promise.reject(new Error('gone')));
  r = await store.saveMacro('p1', M1, 'r2', { name: 'X', kind: 'command', command: 'x' });
  assert.deepEqual(r, { status: 503, body: { error: 'daemon-unavailable' } }, 'no answer reads as the daemon not answering');
  assert.deepEqual(store.macroProject().macros.map(m => m.name), ['Run all tests']);
  // The list is read again after a save (a save can take a role from another macro).
  await waitFor(() => b.calls.filter(([a]) => a === 'macros').length >= 2, 'the list read again after a save');
});

test('/next: the macro form adds, refuses a taken key, edits, and deletes after its ask, sending the fields typed', { timeout: 60000 }, async (t) => {
  const server = http.createServer(async (req, res) => {
    let f = path.join(distDir, new URL(req.url, 'http://x').pathname);
    try { if ((await stat(f)).isDirectory()) f = path.join(f, 'index.html'); res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); res.end(await readFile(f)); } catch { res.writeHead(404); res.end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(({ LIST, HISTORY }) => {
    let list = [{ id: '44444444-4444-4444-8444-444444444444', rev: 'r1', name: 'Run tests', kind: 'command', command: 'pnpm t', key: 'Alt+R', settle: true }];
    window.sent = [];
    window.p9 = { chat: async (action, body) => {
      if (action === 'list') return { status: 200, body: { conversations: LIST, lists: {} } };
      if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: 'P9 · Event Horizon', folder: '/w' }] } };
      if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: 8 } };
      if (action === 'events' && body.only) return { status: 200, body: { events: HISTORY.filter(e => body.only.includes(e.conversation)), cursor: 8 } };
      if (action === 'macros') return { status: 200, body: { macros: list } };
      if (action === 'macroRuns') return { status: 200, body: { runs: [] } };
      if (action === 'chatFolder') return { status: 200, body: { folder: '/w', branch: 'main', cursor: 8 } };
      if (action === 'gitStatus') return { status: 200, body: { branch: 'main', ahead: 0, behind: 0, files: [] } };
      if (action === 'saveMacro') {
        const { op, ...b } = body; window.sent.push(['saveMacro', b]);
        const m = { ...b.fields, id: b.macro, rev: 'r' + (window.sent.length + 1) };
        const released = b.fields.settle ? list.filter(x => x.settle && x.id !== b.macro).map(x => ({ name: x.name, roles: ['settle'] })) : [];
        list = [...list.filter(x => x.id !== b.macro).map(x => b.fields.settle ? { ...x, settle: undefined } : x), m];
        return { status: 200, body: { macro: m, released } };
      }
      if (action === 'deleteMacro') { const { op, ...b } = body; window.sent.push(['deleteMacro', b]); list = list.filter(x => x.id !== b.macro); return { status: 200, body: {} }; }
      return new Promise(() => {});
    } };
  }, { LIST, HISTORY });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  const sent = () => page.evaluate(() => window.sent);
  await page.locator('[data-macro-id]').first().waitFor({ timeout: 15000 });
  await page.getByRole('button', { name: 'New', exact: true }).click();
  const dlg = page.locator('[data-slot="macro-form"]'), err = dlg.locator('[data-slot="macro-form-err"]');
  await dlg.getByText('Add macro').waitFor();
  await dlg.getByText('A command or prompt for every chat in').waitFor();
  // Save with nothing typed: the first rule, nothing sent.
  await dlg.getByRole('button', { name: 'Save', exact: true }).click();
  assert.equal(await err.textContent(), 'Give it a name.');
  await dlg.locator('[name="name"]').fill('Lint');
  // A long command in a short window: the form stays inside the window and Save can be reached.
  await page.setViewportSize({ width: 1440, height: 480 });
  await dlg.locator('[name="body"]').fill(Array.from({ length: 80 }, (_, i) => 'echo ' + i).join('\n'));
  const fits = await dlg.boundingBox();
  assert.ok(fits.y >= 0 && fits.y + fits.height <= 480, `the form fits the window (${fits.y}+${fits.height})`);
  const save = dlg.getByRole('button', { name: 'Save', exact: true });
  await save.scrollIntoViewIfNeeded();
  const at = await save.boundingBox();
  assert.ok(at.y >= 0 && at.y + at.height <= 480, 'Save is on screen');
  await page.setViewportSize({ width: 1440, height: 900 });
  await dlg.locator('[name="body"]').fill('pnpm lint');
  // A key P9 keeps, then one another macro has: each refused under the form, nothing sent.
  const key = dlg.locator('[name="key"]');
  await key.focus(); await page.keyboard.press('Control+KeyS');
  assert.equal(await key.inputValue(), 'Ctrl+S', 'the key box takes the press');
  await dlg.getByRole('button', { name: 'Save', exact: true }).click();
  assert.equal(await err.textContent(), 'Ctrl S is P9\'s key for “Save (the editor, and a chat box\'s drafts)”. Pick another key.');
  await key.focus(); await page.keyboard.press('Alt+KeyR');
  await dlg.getByRole('button', { name: 'Save', exact: true }).click();
  assert.equal(await err.textContent(), '“Run tests” already uses Alt+R. Pick another key.');
  await key.focus(); await page.keyboard.press('Backspace');
  assert.equal(await key.inputValue(), '', 'Backspace clears it');
  // Run when the chat settles: the note names the macro it takes the role from.
  await dlg.locator('label', { hasText: 'Run when the chat settles' }).locator('[role="checkbox"], input[type="checkbox"]').first().click();
  assert.equal(await dlg.locator('[data-slot="macro-roles"]').textContent(), 'Saving this: “Run tests” stops running when the chat settles.');
  assert.deepEqual(await sent(), [], 'no refused form was sent');
  await dlg.getByRole('button', { name: 'Save', exact: true }).click();
  await dlg.waitFor({ state: 'detached' });
  const [[a1, s1]] = await sent();
  assert.equal(a1, 'saveMacro');
  assert.match(s1.macro, /^[0-9a-f-]{36}$/, 'a new id');
  assert.deepEqual(s1, { id: 'p1', macro: s1.macro, fields: { name: 'Lint', kind: 'command', command: 'pnpm lint', settle: true } }, 'exactly the fields typed, no rev for a new one');
  const took = page.locator('[data-slot="toast"]', { hasText: '“Run tests” stops running when the chat settles.' });
  await took.waitFor();
  assert.equal(await took.locator('[data-slot="toast-description"]').textContent(), 'macro', 'the role it took is said in a notice');
  await page.locator(`[data-macro-id="${s1.macro}"]`).waitFor();
  // Edit it: the form opens on what was saved, and sends the rev it opened on.
  await page.locator(`[data-macro-id="${s1.macro}"]`).hover();
  await page.getByRole('button', { name: 'Edit Lint', exact: true }).click();
  await dlg.getByText('Edit macro').waitFor();
  assert.equal(await dlg.locator('[name="name"]').inputValue(), 'Lint');
  assert.equal(await dlg.locator('[name="body"]').inputValue(), 'pnpm lint');
  await dlg.locator('[name="name"]').fill('Lint all');
  await dlg.getByRole('button', { name: 'Save', exact: true }).click();
  await dlg.waitFor({ state: 'detached' });
  assert.deepEqual((await sent())[1], ['saveMacro', { id: 'p1', macro: s1.macro, rev: 'r2', fields: { name: 'Lint all', kind: 'command', command: 'pnpm lint', settle: true } }]);
  await page.getByRole('button', { name: 'Edit Lint all', exact: true }).waitFor({ state: 'attached' });
  // Delete asks first; Keep it keeps it; Delete macro sends its rev and the row goes.
  await page.locator(`[data-macro-id="${s1.macro}"]`).hover();
  await page.getByRole('button', { name: 'Edit Lint all', exact: true }).click();
  await dlg.getByRole('button', { name: 'Delete', exact: true }).click();
  await dlg.getByText('Delete “Lint all”? It goes from every chat in this project.').waitFor();
  await dlg.getByRole('button', { name: 'Keep it', exact: true }).click();
  assert.equal((await sent()).length, 2, 'Keep it sends nothing');
  await dlg.getByRole('button', { name: 'Delete', exact: true }).click();
  await dlg.getByRole('button', { name: 'Delete macro', exact: true }).click();
  await dlg.waitFor({ state: 'detached' });
  assert.deepEqual((await sent())[2], ['deleteMacro', { id: 'p1', macro: s1.macro, rev: 'r3' }]);
  await page.locator(`[data-macro-id="${s1.macro}"]`).waitFor({ state: 'detached' });
  assert.deepEqual(errors, []);
});

test('/next: a project with no macros adds its first from the card, and a chat outside a project has no New', { timeout: 60000 }, async (t) => {
  const server = http.createServer(async (req, res) => {
    let f = path.join(distDir, new URL(req.url, 'http://x').pathname);
    try { if ((await stat(f)).isDirectory()) f = path.join(f, 'index.html'); res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); res.end(await readFile(f)); } catch { res.writeHead(404); res.end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(({ LIST, HISTORY }) => {
    let list = [];
    window.sent = [];
    window.p9 = { chat: async (action, body) => {
      if (action === 'list') return { status: 200, body: { conversations: LIST, lists: {} } };
      if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: 'P9 · Event Horizon', folder: '/w' }] } };
      if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: 8 } };
      if (action === 'events' && body.only) return { status: 200, body: { events: HISTORY.filter(e => body.only.includes(e.conversation)), cursor: 8 } };
      if (action === 'macros') return { status: 200, body: { macros: list } };
      if (action === 'macroRuns') return { status: 200, body: { runs: [] } };
      if (action === 'chatFolder') return { status: 200, body: { folder: '/w', branch: 'main', cursor: 8 } };
      if (action === 'gitStatus') return { status: 200, body: { branch: 'main', ahead: 0, behind: 0, files: [] } };
      if (action === 'saveMacro') {
        const { op, ...b } = body; window.sent.push(b);
        const m = { ...b.fields, id: b.macro, rev: 'r1' }; list = [m];
        return { status: 200, body: { macro: m, released: [] } };
      }
      return new Promise(() => {});
    } };
  }, { LIST, HISTORY });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  const card = page.locator('[data-slot="macro-card"]'), newBtn = card.getByRole('button', { name: 'New', exact: true });
  // The project's chat with no macros yet: the card's Macros heading and its New, no rows.
  await newBtn.waitFor({ timeout: 15000 });
  assert.equal(await card.locator('[data-macro-id]').count(), 0, 'no macros yet');
  await newBtn.click();
  const dlg = page.locator('[data-slot="macro-form"]');
  await dlg.getByText('Add macro').waitFor();
  await dlg.locator('[name="name"]').fill('Lint');
  await dlg.locator('[name="body"]').fill('pnpm lint');
  await dlg.getByRole('button', { name: 'Save', exact: true }).click();
  await dlg.waitFor({ state: 'detached' });
  const [s1] = await page.evaluate(() => window.sent);
  assert.deepEqual(s1, { id: 'p1', macro: s1.macro, fields: { name: 'Lint', kind: 'command', command: 'pnpm lint' } }, 'the first macro is saved in the chat\'s project');
  await card.locator(`[data-macro-id="${s1.macro}"]`).waitFor();
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT next-first-macro ' + (await page.screenshot({ type: 'png' })).toString('base64'));
  // A chat outside any project: macros belong to a project, so there is no New to press.
  await page.getByText('Old chat', { exact: true }).click();
  await newBtn.waitFor({ state: 'detached', timeout: 10000 });
  await page.locator('[data-slot="sidebar-thread-card"]', { hasText: 'Deploy check' }).click();
  await newBtn.waitFor();
  assert.deepEqual(errors, []);
});

test('/next: a 100001-character paste shows too long and Save stays off; a row\'s Output shows a finished run\'s output and opens a running one\'s terminal', { timeout: 90000 }, async (t) => {
  const server = http.createServer(async (req, res) => {
    let f = path.join(distDir, new URL(req.url, 'http://x').pathname);
    try { if ((await stat(f)).isDirectory()) f = path.join(f, 'index.html'); res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); res.end(await readFile(f)); } catch { res.writeHead(404); res.end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  const shot = async (name, el = page) => { const png = await el.screenshot({ animations: 'disabled' }); if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT ' + name + ' ' + png.toString('base64')); };
  await page.addInitScript(({ LIST, HISTORY }) => {
    const list = [{ id: 'm-py', rev: 'r1', name: 'Eras', kind: 'command', command: '#!/usr/bin/env python3\nprint("era 1")' }, { id: 'm-watch', rev: 'r1', name: 'Watch', kind: 'command', command: 'sleep 60' }];
    const runs = [{ id: 'r-py', macro: 'm-py', state: 'exited', code: 0, started: Date.now() - 5000, tail: 'era 1: 12 PRs\nera 2: 30 PRs' },
      { id: 'r-watch', macro: 'm-watch', state: 'running', started: Date.now() - 1000 }];
    window.sent = []; window.term = [];
    window.p9 = {
      // The desktop's terminal relay: the run's terminal opens, gets a lease and one line of output.
      terminal: async (action) => { window.term.push(action); return { status: 200, body: { terminals: [] } }; },
      terminalOpen: async (id) => { window.term.push('open ' + id); setTimeout(() => { window.relay('s1', { open: true }); window.relay('s1', { text: '{"lease":"0123456789abcdef"}' }); window.relay('s1', { bytes: new TextEncoder().encode('watching: 3 of 9 done\r\n').buffer }); }, 50); return 's1'; },
      terminalSend: () => {}, terminalClose: (serial) => window.term.push('close ' + serial),
      onTerminal: (cb) => { window.relay = cb; },
      chat: async (action, body) => {
      if (action === 'list') return { status: 200, body: { conversations: LIST, lists: {} } };
      if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: 'P9 · Event Horizon', folder: '/w' }] } };
      if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: 8 } };
      if (action === 'events' && body.only) return { status: 200, body: { events: HISTORY.filter(e => body.only.includes(e.conversation)), cursor: 8 } };
      if (action === 'macros') return { status: 200, body: { macros: list } };
      if (action === 'macroRuns') return { status: 200, body: { runs } };
      if (action === 'chatFolder') return { status: 200, body: { folder: '/w', branch: 'main', cursor: 8 } };
      if (action === 'gitStatus') return { status: 200, body: { branch: 'main', ahead: 0, behind: 0, files: [] } };
      if (action === 'saveMacro' || action === 'macroOutput') { const { op, ...b } = body; window.sent.push([action, b]); }
      if (action === 'macroOutput') return { status: 201, body: { terminal: 't-watch' } };
      return new Promise(() => {});
    } };
  }, { LIST, HISTORY });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  const sent = () => page.evaluate(() => window.sent);
  await page.locator('[data-macro-id="m-py"]').waitFor({ timeout: 15000 });
  // A finished run: Output shows the lines the daemon kept, with how it ended; nothing is asked of the daemon.
  await page.locator('[data-macro-id="m-py"]').hover();
  await page.getByRole('button', { name: 'Output of Eras', exact: true }).click();
  const view = page.locator('[data-slot="macro-output-view"]');
  await view.getByText('Finished · exit 0. The last lines of its output:').waitFor();
  assert.equal(await view.locator('[data-slot="macro-output-tail"]').textContent(), 'era 1: 12 PRs\nera 2: 30 PRs');
  await shot('macro-output-finished');
  await page.keyboard.press('Escape');
  await view.waitFor({ state: 'detached' });
  // A running one: Output asks for the run's own terminal and shows it.
  await page.locator('[data-macro-id="m-watch"]').hover();
  await page.getByRole('button', { name: 'Output of Watch', exact: true }).click();
  await view.getByText('Running. Its own terminal, live:').waitFor();
  assert.deepEqual((await sent()).filter(([a]) => a === 'macroOutput'), [['macroOutput', { id: LIST[0].id, macro: 'm-watch', run: 'r-watch' }]]);
  await view.getByText('watching: 3 of 9 done').waitFor();
  assert.deepEqual(await page.evaluate(() => window.term), ['open t-watch'], 'the run\'s own terminal opens, no other is picked or made');
  await shot('macro-output-running');
  // Escape goes to the terminal (a program may want it): the terminal's own Hide (the only X) shuts the view and its link.
  assert.equal(await view.locator('[data-slot="dialog-close"]').count(), 0, 'one X, not two');
  await view.getByRole('button', { name: 'Hide the terminal', exact: true }).click();
  await view.waitFor({ state: 'detached' });
  assert.deepEqual(await page.evaluate(() => window.term), ['open t-watch', 'close s1'], 'closing the view lets go of the terminal');
  // A pasted script over the limit is kept whole, the box says so, and neither Save sends anything.
  await page.getByRole('button', { name: 'New', exact: true }).click();
  const dlg = page.locator('[data-slot="macro-form"]');
  await dlg.locator('[name="name"]').fill('Huge');
  const huge = '#!/usr/bin/env python3\n' + 'x'.repeat(100001 - 23);
  await dlg.locator('[name="body"]').fill(huge);
  assert.equal((await dlg.locator('[name="body"]').inputValue()).length, 100001, 'nothing cut');
  assert.equal(await dlg.locator('[data-slot="macro-too-long"]').textContent(), 'too long, 100000 max (100001 now)');
  for (const name of ['Save', 'Save and run']) assert.equal(await dlg.getByRole('button', { name, exact: true }).isDisabled(), true, name + ' is off');
  await shot('macro-form-too-long', dlg);
  await dlg.locator('[name="body"]').press('End');
  await dlg.locator('[name="body"]').press('Backspace');
  await dlg.locator('[data-slot="macro-too-long"]').waitFor({ state: 'detached' });
  assert.equal(await dlg.getByRole('button', { name: 'Save', exact: true }).isDisabled(), false, 'at the limit it can save');
  assert.deepEqual((await sent()).filter(([a]) => a === 'saveMacro'), [], 'nothing over the limit was sent');
  // The phone: the same Output, fitting its width.
  await page.keyboard.press('Escape');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.reload();
  await page.getByRole('button', { name: 'Open workspace panels', exact: true }).click();
  await page.getByRole('button', { name: 'Output of Eras', exact: true }).click();
  await view.locator('[data-slot="macro-output-tail"]').waitFor();
  const box = await view.boundingBox();
  assert.ok(box.x >= 0 && box.x + box.width <= 390, `the view fits the narrow window (${box.x}+${box.width})`);
  await shot('macro-output-narrow');
  assert.deepEqual(errors, []);
});

test('/next: a macro with inputs asks for them before it runs; Cancel runs nothing, Run sends them in order', { timeout: 60000 }, async (t) => {
  const server = http.createServer(async (req, res) => {
    let f = path.join(distDir, new URL(req.url, 'http://x').pathname);
    try { if ((await stat(f)).isDirectory()) f = path.join(f, 'index.html'); res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); res.end(await readFile(f)); } catch { res.writeHead(404); res.end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(({ LIST, HISTORY }) => {
    const list = [{ id: 'm-ship', rev: 'r1', name: 'Ship', kind: 'command', command: 'ship $1 $2', args: ['PR number', { label: 'Row', choices: ['G2', 'G3'] }] }];
    window.sent = [];
    window.p9 = { chat: async (action, body) => {
      if (action === 'list') return { status: 200, body: { conversations: LIST, lists: {} } };
      if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: 'P9 · Event Horizon', folder: '/w' }] } };
      if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: 8 } };
      if (action === 'events' && body.only) return { status: 200, body: { events: HISTORY.filter(e => body.only.includes(e.conversation)), cursor: 8 } };
      if (action === 'macros') return { status: 200, body: { macros: list } };
      if (action === 'macroRuns') return { status: 200, body: { runs: [] } };
      if (action === 'chatFolder') return { status: 200, body: { folder: '/w', branch: 'main', cursor: 8 } };
      if (action === 'gitStatus') return { status: 200, body: { branch: 'main', ahead: 0, behind: 0, files: [] } };
      if (action === 'runMacro') { const { op, ...b } = body; window.sent.push(b); return { status: 201, body: { run: { id: 'r1', macro: 'm-ship', state: 'running', started: Date.now() } } }; }
      return new Promise(() => {});
    } };
  }, { LIST, HISTORY });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  const row = page.locator('[data-macro-id="m-ship"] button').first(), dlg = page.locator('[data-slot="macro-inputs"]');
  await row.waitFor({ timeout: 15000 });
  await row.click();
  await dlg.getByText('Run Ship').waitFor();
  assert.equal(await dlg.getByRole('textbox', { name: 'PR number' }).count(), 1, 'a box for a plain input');
  const pick = dlg.getByRole('group', { name: 'Row' });
  assert.deepEqual(await pick.getByRole('radio').allTextContents().catch(() => []).then(x => x.length ? x : pick.locator('button').allTextContents()), ['G2', 'G3'], 'an input with choices is a pick of them');
  await dlg.getByRole('button', { name: 'Cancel' }).click();
  await dlg.waitFor({ state: 'detached' });
  await new Promise(r => setTimeout(r, 100));
  assert.deepEqual(await page.evaluate(() => window.sent), [], 'Cancel runs nothing');
  await row.click();
  await dlg.locator('[name="i0"]').fill('912');
  await pick.getByText('G3', { exact: true }).click();
  if (!process.env.GITHUB_ACTIONS) { await page.waitForTimeout(400); console.log('P9_SHOT macro-inputs ' + (await page.screenshot()).toString('base64')); }
  await dlg.locator('[name="i0"]').press('Enter');
  await dlg.waitFor({ state: 'detached' });
  await page.waitForFunction(() => window.sent.length === 1);
  const [b] = await page.evaluate(() => window.sent);
  assert.match(b.id, /^[0-9a-f-]{36}$/, 'the open chat');
  assert.deepEqual({ ...b, id: undefined }, { id: undefined, macro: 'm-ship', rev: 'r1', trigger: 'click', inputs: ['912', 'G3'] }, 'Run (or Enter) sends the inputs in order with the run');
  await page.locator('[data-macro-id="m-ship"][data-running="true"]').waitFor();
  assert.deepEqual(errors, []);
});

// /next's Preview panel. Open preview on run and a row's Open preview button open it; it asks the desktop's
// view (window.p9.preview, a stand-in here; the real view is test/macro-preview.test.mjs) to lie over its area, steps the
// view aside while a dialog is open, says the old refusal words, and ends the view when closed.
test('/next: the Preview panel places the desktop view over its area, hides it under a dialog or a toast that slides in, says why it was refused, ends it on close', { timeout: 60000 }, async (t) => {
  const server = http.createServer(async (req, res) => {
    let f = path.join(distDir, new URL(req.url, 'http://x').pathname);
    try { if ((await stat(f)).isDirectory()) f = path.join(f, 'index.html'); res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); res.end(await readFile(f)); } catch { res.writeHead(404); res.end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(({ LIST, HISTORY }) => {
    const list = [{ id: 'm-serve', rev: 'r1', name: 'Serve', kind: 'command', command: 'pnpm dev', url: 'http://127.0.0.1:5173/', openPreview: true },
      { id: 'm-docs', rev: 'r1', name: 'Docs', kind: 'command', command: 'pnpm docs', url: 'http://localhost:9000/' },
      { id: 'm-lint', rev: 'r1', name: 'Lint', kind: 'command', command: 'pnpm lint' }];
    window.asks = [];
    window.p9 = { preview: async (p) => { window.asks.push(p); return p.url?.includes(':9000') ? { error: 'preview-port-refused' } : { ok: true }; },
      chat: async (action, body) => {
        if (action === 'list') return { status: 200, body: { conversations: LIST, lists: {} } };
        if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: 'P9 · Event Horizon', folder: '/w' }] } };
        if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: 8 } };
        if (action === 'events' && body.only) return { status: 200, body: { events: HISTORY.filter(e => body.only.includes(e.conversation)), cursor: 8 } };
        if (action === 'macros') return { status: 200, body: { macros: list } };
        if (action === 'macroRuns') return { status: 200, body: { runs: [] } };
        if (action === 'chatFolder') return { status: 200, body: { folder: '/w', branch: 'main', cursor: 8 } };
        if (action === 'gitStatus') return { status: 200, body: { branch: 'main', ahead: 0, behind: 0, files: [] } };
        if (action === 'runMacro') return { status: 201, body: { run: { id: 'r1', macro: body.macro, state: 'running', started: Date.now() } } };
        return new Promise(() => {});
      } };
  }, { LIST, HISTORY });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  const panel = page.locator('[data-slot="preview-panel"]'), area = panel.locator('[data-slot="preview-area"]');
  const last = () => page.evaluate(() => window.asks.at(-1));
  await page.locator('[data-macro-id="m-lint"]').waitFor({ timeout: 15000 });
  assert.equal(await page.locator('[data-macro-id="m-lint"] [data-slot="macro-preview"]').count(), 0, 'a macro with no preview address has no Open preview');
  // Open preview on run: the run starts, then the panel opens and the view is asked to load over the area.
  await page.locator('[data-macro-id="m-serve"] button').first().click();
  await panel.getByText('Preview · Serve').waitFor();
  await page.waitForFunction(() => window.asks.some(a => a.visible && a.reload));
  const box = await area.boundingBox(), first = await page.evaluate(() => window.asks.find(a => a.visible));
  assert.deepEqual(first, { visible: true, url: 'http://127.0.0.1:5173/', x: Math.round(box.x), y: Math.round(box.y), width: Math.round(box.width), height: Math.round(box.height), reload: true }, 'the view lies exactly over the area and loads the page');
  assert.ok(box.height >= 300, 'tall enough to read a page: ' + box.height);
  assert.ok(first.y + first.height <= 900 && first.x + first.width <= 1440, 'the view stays inside the window: ' + JSON.stringify(first));
  if (!process.env.GITHUB_ACTIONS) { await page.waitForTimeout(400); console.log('P9_SHOT preview-panel ' + (await page.screenshot()).toString('base64')); }
  // A dialog over the page: the view steps aside, and comes back (without loading again) once it closes.
  await page.locator('[data-macro-id="m-serve"] [data-slot="macro-edit"]').click();
  await page.waitForFunction(() => window.asks.at(-1)?.visible === false);
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => window.asks.at(-1)?.visible === true);
  assert.equal((await last()).reload, undefined, 'coming back only places the view');
  // A toast that slides in over the view changes nothing on the page as it lands, so the view steps aside when its
  // animation or transition ends, and comes back once the toast goes.
  for (const how of ['animation', 'transition']) {
    await page.evaluate(({ how, b }) => {
      const s = document.createElement('style'); s.id = 'slide-css';
      s.textContent = '@keyframes slide-in { from { transform: translateY(2000px) } to { transform: none } }';
      const t = document.createElement('div'); t.dataset.slot = 'toast'; t.id = 'slider';
      t.style.cssText = `position:fixed;left:${b.x + 20}px;top:${b.y + 20}px;width:120px;height:40px;transform:translateY(2000px)`;
      if (how === 'animation') t.style.animation = 'slide-in 300ms 150ms both';
      else t.style.transition = 'transform 300ms';
      document.head.append(s); document.body.append(t);
      if (how === 'transition') setTimeout(() => { t.style.transform = 'none'; }, 150);
      else t.style.transform = 'none';
    }, { how, b: box });
    await page.waitForFunction(() => window.asks.at(-1)?.visible === false, null, { timeout: 4000 }).catch(() => assert.fail(how + ': the view steps aside once the toast lands over it'));
    await page.evaluate(() => { document.getElementById('slider').remove(); document.getElementById('slide-css').remove(); });
    await page.waitForFunction(() => window.asks.at(-1)?.visible === true);
  }
  const loads = () => page.evaluate(() => window.asks.filter(a => a.url === 'http://127.0.0.1:5173/' && a.reload).length);
  assert.equal(await loads(), 1);
  await page.locator('[data-macro-id="m-serve"] [data-slot="macro-preview"]').click();
  await page.waitForFunction(() => window.asks.filter(a => a.url === 'http://127.0.0.1:5173/' && a.reload).length === 2);
  assert.equal(await loads(), 2, 'opening the same page again loads it again');
  // A row's Open preview: another address loads; the desktop's refusal shows the old screen's words and hides the view.
  await page.locator('[data-macro-id="m-docs"] [data-slot="macro-preview"]').click();
  await panel.getByText('Preview · Docs').waitFor();
  await area.getByText("The server only opens a saved macro's preview address. Save the macro's preview URL, then Reload.").waitFor();
  assert.ok(await page.evaluate(() => window.asks.some(a => a.url === 'http://localhost:9000/' && a.reload)), 'the new address is loaded');
  assert.equal((await last()).visible, false, 'a refused page leaves no view over the panel');
  // Closing the panel ends the view.
  await panel.getByRole('button', { name: 'Close Preview · Docs' }).click();
  await panel.waitFor({ state: 'detached' });
  await page.waitForFunction(() => window.asks.at(-1)?.url === null);
  assert.deepEqual(errors, []);
});

// A reply long enough to scroll the thread.
const LONG = HISTORY.map(e => e.cursor === 7 ? ev(7, A, 'update', { ...e.data, content: { type: 'text', text: 'Live commit is 4b33af2a.' + '\n\nThe deploy log says so.'.repeat(60) } }) : e);
test('/next: Dev Focus lays the editor view over its area, steps aside under a dialog, stills it under a menu, goes files-only beside the chat, docks a terminal', { timeout: 90000 }, async (t) => {
  const server = http.createServer(async (req, res) => {
    let f = path.join(distDir, new URL(req.url, 'http://x').pathname);
    try { if ((await stat(f)).isDirectory()) f = path.join(f, 'index.html'); res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); res.end(await readFile(f)); } catch { res.writeHead(404); res.end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(({ LIST, HISTORY }) => {
    window.asks = []; window.term = []; window.files = { tabs: 1, list: 260, rest: 48 };
    const still = 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"><rect width="8" height="8" fill="gray"/></svg>');
    window.p9 = {
      devView: async (a) => { window.asks.push(a); return { ok: true, files: window.files }; },
      devStill: async () => { window.stills = (window.stills || 0) + 1; return still; },
      onDevFiles: (cb) => { window.sayFiles = (f) => { window.files = f; cb(f); }; },
      onFocus: (cb) => { window.focusKey = cb; },
      onToChat: (cb) => { window.toChat = cb; },
      openLink: async () => true,
      terminal: async (action) => { window.term.push(action); return action === 'list' ? { status: 200, body: { terminals: [{ id: 'old', state: 'exited' }] } } : { status: 201, body: { terminal: 'tm1' } }; },
      terminalOpen: async (id) => { window.term.push('open ' + id); setTimeout(() => { window.relay('s1', { open: true }); window.relay('s1', { text: '{"lease":"0123456789abcdef"}' }); }, 50); return 's1'; },
      terminalSend: () => {}, terminalClose: (serial) => window.term.push('close ' + serial),
      onTerminal: (cb) => { window.relay = cb; },
      chat: async (action, body) => {
        if (action === 'list') return { status: 200, body: { conversations: LIST, lists: {} } };
        if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: 'P9 · Event Horizon', folder: '/w' }] } };
        if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: 8 } };
        if (action === 'events' && body.only) return { status: 200, body: { events: HISTORY.filter(e => body.only.includes(e.conversation)), cursor: 8 } };
        if (action === 'macros') return { status: 200, body: { macros: [] } };
        if (action === 'macroRuns') return { status: 200, body: { runs: [] } };
        if (action === 'chatFolder') return { status: 200, body: { folder: '/w', branch: 'main', cursor: 8 } };
        if (action === 'gitStatus') return { status: 200, body: { root: '/w', branch: 'main', isDefault: true, defaultBranch: 'main', head: 'abc1234', remote: 'origin', upstream: 'origin/main', upRemote: 'origin', upBranch: 'main', ahead: 0, behind: 1, stamp: 's1', files: [] } };
        if (action === 'archiveChat' || action === 'deleteChat') return { status: 200, body: {} };
        if (action === 'gitAct') return { status: 409, body: { error: 'step-failed', step: 'pull', output: 'not possible to fast-forward' } };
        return new Promise(() => {});
      } };
  }, { LIST, HISTORY: LONG });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  await page.locator('[data-slot="sidebar-thread"]', { hasText: 'Deploy check' }).waitFor({ timeout: 15000 });
  const pane = page.locator('[data-slot="dev-focus"]'), area = page.locator('[data-slot="dev-area"]');
  const last = () => page.evaluate(() => window.asks.at(-1));
  // Where the view should be: over the area.
  const want = () => page.evaluate(() => {
    const r = document.querySelector('[data-slot="dev-area"]').getBoundingClientRect();
    return { x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height) };
  });
  await page.getByRole('group', { name: 'Focus mode' }).getByRole('button', { name: 'Dev' }).click();
  await pane.waitFor();
  await page.waitForFunction(() => window.asks.some(a => a.visible));
  // The side cards float beside the editor, as in Chat, and the view keeps clear of their column.
  const column = page.locator('[data-slot="right-panel-column"]');
  if (!(await column.count())) await page.getByRole('button', { name: 'Toggle side cards' }).click();
  await column.waitFor();
  assert.equal(await page.locator('[data-slot="chat-main"]').isVisible(), false, 'the chat is off beside the editor until turned on');
  assert.equal(await page.locator('[data-slot="chat-dock"]').count(), 0);
  const placed = await want();
  assert.ok(placed.width > 600 && placed.height > 600, 'the editor gets the stage: ' + JSON.stringify(placed));
  await page.waitForFunction((w) => { const a = window.asks.at(-1); return a.visible && a.x === w.x && a.y === w.y && a.width === w.width && a.height === w.height; }, placed);
  assert.equal((await last()).only, false, 'a tab is open: the whole editor');
  // The cards float over the stage's right edge; the pane (its buttons, the view) keeps clear of them.
  const card = await column.locator('[data-slot="panel-header"]').first().boundingBox();
  assert.ok(placed.x + placed.width <= card.x - 8, 'the view ends left of the cards: ' + JSON.stringify([placed, card]));
  const buttons = await pane.getByRole('button', { name: 'Terminal' }).boundingBox();
  assert.ok(buttons.x + buttons.width <= card.x, 'the pane\'s buttons are not under the cards');
  // A notice is not a dialog: the editor stays, or a still takes its place where the notice reaches over it; never a blank.
  const asked = await page.evaluate(() => window.asks.length);
  await column.locator('[data-slot="git-go"]').filter({ hasText: 'Pull' }).click();
  await page.locator('[data-slot="toast"]').waitFor();
  await page.waitForTimeout(700); // its entry animation
  const reachesIt = await page.evaluate(() => { const a = document.querySelector('[data-slot="dev-area"]').getBoundingClientRect(), p = document.querySelector('[data-slot="toast"]').getBoundingClientRect(); return p.right > a.left && p.left < a.right && p.bottom > a.top && p.top < a.bottom; });
  if (reachesIt) await page.locator('[data-slot="dev-still"]').waitFor();
  else assert.ok(await page.evaluate((n) => window.asks.slice(n).every(a => a.visible), asked), 'a notice beside the editor leaves it up');
  await page.locator('[data-slot="toast-close"]').click();
  await page.locator('[data-slot="toast"]').waitFor({ state: 'detached' });
  await page.waitForFunction(() => window.asks.at(-1)?.visible === true && !document.querySelector('[data-slot="dev-still"]'));
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT dev-focus ' + (await page.screenshot()).toString('base64'));
  // A dialog over the page: the view steps aside, and comes back once it closes.
  await page.keyboard.press('Control+k');
  await page.locator('[role="dialog"]').first().waitFor();
  await page.waitForFunction(() => window.asks.at(-1)?.visible === false);
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => window.asks.at(-1)?.visible === true);
  // A menu reaching over it: a still of the editor takes the view's place while it is open.
  const thread = page.locator('[data-slot="sidebar-thread"]', { hasText: 'Deploy check' });
  await thread.hover();
  await page.getByRole('button', { name: 'More for Deploy check' }).click();
  const menu = page.getByRole('menu');
  await menu.waitFor();
  const menuBox = await menu.boundingBox();
  if (menuBox.x + menuBox.width > placed.x) {
    await page.locator('[data-slot="dev-still"]').waitFor();
    await page.waitForFunction(() => window.asks.at(-1)?.visible === false);
    const stillBox = await page.locator('[data-slot="dev-still"]').boundingBox();
    assert.deepEqual([stillBox.x, stillBox.y, stillBox.width, stillBox.height].map(Math.round), [placed.x, placed.y, placed.width, placed.height], 'the still lies where the view was');
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => window.asks.at(-1)?.visible === true);
    await page.locator('[data-slot="dev-still"]').waitFor({ state: 'detached' });
    assert.equal((await last()).focus, false, 'shown again, the view leaves the keys with the page');
    assert.equal((await page.evaluate(() => window.asks.find(a => a.visible))).focus, undefined, 'shown first, the editor takes the keys');
  } else assert.fail('the row menu should reach over the editor: ' + JSON.stringify(menuBox));
  // A dialog opened from that menu: the menu goes as the dialog comes, and the view stays aside under it.
  await thread.hover();
  await page.getByRole('button', { name: 'More for Deploy check' }).click();
  await page.locator('[data-slot="dev-still"]').waitFor();
  const renaming = await page.evaluate(() => window.asks.length);
  await page.getByRole('menuitem', { name: 'Rename…' }).click();
  await page.getByRole('dialog', { name: 'Rename chat' }).waitFor();
  await page.waitForTimeout(300);
  assert.ok(await page.evaluate((n) => window.asks.slice(n).every(a => !a.visible), renaming), 'the editor never comes up over the dialog');
  assert.equal((await last()).visible, false);
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => window.asks.at(-1)?.visible === true);
  // A still that comes back after its menu closed is dropped: the editor is shown, not a stale picture.
  await page.evaluate(() => { const was = window.p9.devStill; window.p9.devStill = () => new Promise(r => setTimeout(() => r(was()), 300)); });
  await thread.hover();
  await page.getByRole('button', { name: 'More for Deploy check' }).click();
  await menu.waitFor();
  await page.keyboard.press('Escape');
  await menu.waitFor({ state: 'detached' });
  const closed = await page.evaluate(() => window.asks.length);
  await page.waitForTimeout(600);
  assert.ok(await page.evaluate((n) => window.asks.slice(n).every(a => a.visible), closed), 'the late still does not take the editor down');
  assert.equal(await page.locator('[data-slot="dev-still"]').count(), 0);
  // A chat's row note (Archived, with its Undo) reaching over the editor takes the still, as a notice does. The cards are
  // closed here, so the editor reaches the stage's right edge, where the note is.
  await page.getByRole('button', { name: 'Toggle side cards' }).click();
  await column.waitFor({ state: 'detached' });
  const oldRow = page.locator('[data-slot="sidebar-thread"]', { hasText: 'Old chat' });
  await oldRow.hover();
  await page.getByRole('button', { name: 'More for Old chat' }).click();
  await page.getByRole('menuitem', { name: 'Archive' }).click();
  const note = page.locator('[data-slot="row-note"]');
  await note.waitFor();
  await menu.waitFor({ state: 'detached' });
  await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
  assert.ok(await page.evaluate(() => { const a = document.querySelector('[data-slot="dev-area"]').getBoundingClientRect(), p = document.querySelector('[data-slot="row-note"]').getBoundingClientRect(); return p.right > a.left && p.left < a.right && p.bottom > a.top && p.top < a.bottom; }), 'the note reaches over the editor');
  await page.locator('[data-slot="dev-still"]').waitFor({ timeout: 3000 });
  assert.equal((await last()).visible, false, 'the editor steps aside for the note');
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT dev-row-note ' + (await page.screenshot()).toString('base64'));
  await note.getByRole('button', { name: 'Undo' }).click();
  await note.waitFor({ state: 'detached' });
  await page.waitForFunction(() => window.asks.at(-1)?.visible === true && !document.querySelector('[data-slot="dev-still"]'));
  // With the chat off, whatever goes to the chat column turns Chat beside on, so it is seen: the editor's Send to chat
  // (a file chip in the box; the thread at its newest line, as it was left in Chat), a footer page, a chat picked.
  const chatMain = page.locator('[data-slot="chat-main"]'), chatOff = async () => { await pane.getByRole('button', { name: 'Chat beside the editor' }).click(); await chatMain.waitFor({ state: 'hidden' }); };
  await page.evaluate(() => window.toChat({ path: '/w/src/a.ts', lines: '2-3', text: 'const a = 1\nconst b = 2' }));
  await chatMain.waitFor();
  const chip = page.locator('[data-slot="quote-chip"]');
  await chip.waitFor();
  assert.match(await chip.innerText(), /a\.ts:2-3/);
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT dev-to-chat ' + (await page.screenshot()).toString('base64'));
  assert.ok(await page.evaluate(() => { const s = document.querySelector('[data-slot="thread-scroll"]'); return s.scrollHeight > s.clientHeight + 200; }), 'the thread is long enough to scroll');
  await page.waitForFunction(() => { const s = document.querySelector('[data-slot="thread-scroll"]'); return s.scrollHeight - s.scrollTop - s.clientHeight < 4; }, null, { timeout: 3000 });
  await chip.getByRole('button', { name: 'Remove quote' }).click();
  await chatOff();
  await page.locator('[data-slot="sidebar-footer"]').getByRole('button', { name: 'Usage', exact: true }).click();
  await page.locator('[data-page="usage"]').waitFor({ timeout: 3000 });
  assert.ok(await chatMain.isVisible(), 'Usage beside the editor');
  await page.locator('[data-slot="sidebar-footer"]').getByRole('button', { name: 'Usage', exact: true }).click();
  await chatOff();
  await oldRow.click();
  await chatMain.waitFor({ timeout: 3000 });
  await chatOff();
  // The open chat deleted: the store opens another, but nobody asked for the chat, so it stays off.
  await oldRow.hover();
  await page.getByRole('button', { name: 'More for Old chat' }).click();
  await page.getByRole('menuitem', { name: 'Delete…' }).click();
  await page.getByRole('button', { name: 'Delete chat' }).click();
  await note.waitFor();
  await oldRow.waitFor({ state: 'detached' });
  await page.waitForTimeout(300);
  assert.equal(await chatMain.isVisible(), false, 'deleting the open chat leaves the chat off');
  await thread.click();
  await chatMain.waitFor({ timeout: 3000 });
  await chatOff();
  // Chat beside, no tab open: files-only, as wide as the icon strip and the file list; the chat takes the rest.
  await pane.getByRole('button', { name: 'Chat beside the editor' }).click();
  await page.locator('[data-slot="chat-main"]').waitFor();
  await page.locator('[data-slot="chat-dock"]').waitFor();
  assert.equal(await page.evaluate(() => localStorage.getItem('eh-dan-chat:dev')), 'on', 'the switch is kept where the old screen kept it');
  // Beside the chat the cards are the drawer again, closed until asked for: they never float over the chat.
  assert.equal(await column.count(), 0, 'chat beside: no floating cards column');
  await page.evaluate(() => window.sayFiles({ tabs: 0, list: 260, rest: 48 }));
  await page.waitForFunction(() => window.asks.at(-1)?.only === true);
  assert.equal(Math.round((await pane.boundingBox()).width), 308, 'files-only is the icon strip plus the file list');
  await pane.locator('[data-slot="dev-tab"]', { hasText: 'Files' }).waitFor();
  // The file list hidden leaves the strip; shown again, its width comes back.
  await page.evaluate(() => window.sayFiles({ tabs: 0, list: 0, rest: 48 }));
  await page.waitForFunction(() => Math.round(document.querySelector('[data-slot="dev-focus"]').getBoundingClientRect().width) === 48);
  await page.evaluate(() => window.sayFiles({ tabs: 0, list: 260, rest: 48 }));
  await page.waitForFunction(() => Math.round(document.querySelector('[data-slot="dev-focus"]').getBoundingClientRect().width) === 308);
  // The grip widens the file list, never under its narrowest.
  const grip = await pane.locator('[data-slot="dev-grip"]').boundingBox();
  await page.mouse.move(grip.x + grip.width / 2, grip.y + 200); await page.mouse.down(); await page.mouse.move(grip.x + 100, grip.y + 200, { steps: 4 }); await page.mouse.up();
  assert.ok(Math.abs((await pane.boundingBox()).width - 404) <= 6, 'dragged wider: ' + (await pane.boundingBox()).width);
  const grip2 = await pane.locator('[data-slot="dev-grip"]').boundingBox();
  await page.mouse.move(grip2.x + grip2.width / 2, grip2.y + 200); await page.mouse.down(); await page.mouse.move(grip2.x - 400, grip2.y + 200, { steps: 4 }); await page.mouse.up();
  assert.equal(Math.round((await pane.boundingBox()).width), 48 + 170, 'the file list keeps its narrowest width');
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT dev-files-only ' + (await page.screenshot()).toString('base64'));
  // A tab opened: the split, half the stage each.
  const hides = () => page.evaluate(() => window.asks.filter(a => !a.visible).length), hid = await hides();
  await page.evaluate(() => window.sayFiles({ tabs: 1, list: 260, rest: 48 }));
  await page.waitForFunction(() => window.asks.at(-1)?.only === false);
  assert.equal(await hides(), hid, 'leaving files-only moves the view without taking it down');
  await pane.locator('[data-slot="dev-tab"]', { hasText: 'Editor' }).waitFor();
  // The chat's Model menu is a popover, not a dialog: the editor stays, or a still where it reaches over it; never a blank.
  const shownNow = await page.evaluate(() => window.asks.length);
  await page.locator('[data-slot="model-menu-trigger"]').click();
  const pop = page.locator('[data-slot="model-menu-popover"]');
  await pop.waitFor();
  await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
  const reaches = await page.evaluate(() => { const a = document.querySelector('[data-slot="dev-area"]').getBoundingClientRect(), p = document.querySelector('[data-slot="model-menu-popover"]').getBoundingClientRect(); return p.right > a.left && p.left < a.right && p.bottom > a.top && p.top < a.bottom; });
  if (reaches) await page.locator('[data-slot="dev-still"]').waitFor();
  else assert.ok(await page.evaluate((n) => window.asks.slice(n).every(a => a.visible), shownNow), 'a popover beside the editor leaves it up');
  await page.keyboard.press('Escape');
  await pop.waitFor({ state: 'detached' });
  await page.waitForFunction(() => window.asks.at(-1)?.visible === true && !document.querySelector('[data-slot="dev-still"]'));
  // The terminal docks under the editor: the newest running shell, or a new one; the view moves up for it.
  const before = (await last()).height;
  await pane.getByRole('button', { name: 'Terminal' }).click();
  await page.locator('[data-slot="dev-terminal-state"]', { hasText: 'Connected' }).waitFor();
  assert.deepEqual(await page.evaluate(() => window.term), ['list', 'create', 'open tm1'], 'no running shell: a new one is made and opened');
  await page.waitForFunction((h) => window.asks.at(-1)?.visible && window.asks.at(-1).height < h - 150, before);
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT dev-terminal ' + (await page.screenshot()).toString('base64'));
  // The chat off again: the cards float beside the editor once more, and the view keeps clear of them.
  await pane.getByRole('button', { name: 'Chat beside the editor' }).click();
  await page.locator('[data-slot="chat-main"]').waitFor({ state: 'hidden' });
  if (!(await column.count())) await page.getByRole('button', { name: 'Toggle side cards' }).click();
  await column.waitFor();
  const alone = await want(), card2 = await column.locator('[data-slot="panel-header"]').first().boundingBox();
  assert.ok(alone.x + alone.width <= card2.x - 8, 'chat off: the editor ends left of the cards: ' + JSON.stringify([alone, card2]));
  // Ctrl or Alt 1 typed inside the editor comes back as a focus: Chat, and the view goes.
  await page.evaluate(() => window.focusKey('chat'));
  await pane.waitFor({ state: 'detached' });
  await page.waitForFunction(() => window.asks.at(-1)?.visible === false);
  assert.ok((await page.evaluate(() => window.term)).includes('close s1'), 'leaving Dev closes the terminal socket');
  assert.deepEqual(errors, []);
});

test('/next: Dev closes and opens the chats sidebar (button and Ctrl B), drags the editor/chat divider, keeps both over a reload', { timeout: 60000 }, async (t) => {
  const server = http.createServer(async (req, res) => {
    let f = path.join(distDir, new URL(req.url, 'http://x').pathname);
    try { if ((await stat(f)).isDirectory()) f = path.join(f, 'index.html'); res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); res.end(await readFile(f)); } catch { res.writeHead(404); res.end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(({ LIST, HISTORY }) => {
    // The chat beside the editor is on, as a returning user left it: the pane opens with the split on its first render.
    localStorage.setItem('eh-dan-chat:dev', 'on');
    window.p9 = {
      devView: async () => ({ ok: true, files: { tabs: 1, list: 260, rest: 48 } }),
      devStill: async () => null,
      onDevFiles: () => {}, onFocus: () => {}, onToChat: () => {},
      chat: async (action, body) => {
        if (action === 'list') return { status: 200, body: { conversations: LIST, lists: {} } };
        if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: 'P9 · Event Horizon', folder: '/w' }] } };
        if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: 8 } };
        if (action === 'events' && body.only) return { status: 200, body: { events: HISTORY.filter(e => body.only.includes(e.conversation)), cursor: 8 } };
        if (action === 'macros') return { status: 200, body: { macros: [] } };
        if (action === 'macroRuns') return { status: 200, body: { runs: [] } };
        return new Promise(() => {});
      } };
  }, { LIST, HISTORY });
  const open = async () => {
    await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
    await page.locator('[data-slot="sidebar-thread"]', { hasText: 'Deploy check' }).or(page.locator('[data-slot="dev-focus"]')).or(page.getByRole('button', { name: 'Chats sidebar', pressed: false })).first().waitFor({ timeout: 15000 });
    if (!(await page.locator('[data-slot="dev-focus"]').count())) await page.getByRole('group', { name: 'Focus mode' }).getByRole('button', { name: 'Dev' }).click();
    await page.locator('[data-slot="chat-main"]').waitFor();
    await page.locator('[data-slot="dev-grip"]').waitFor();
  };
  await open();
  const pane = page.locator('[data-slot="dev-focus"]'), chat = page.locator('[data-slot="chat-main"]'), bar = page.locator('[data-slot="next-sidebar-surface"]');
  const widths = async () => ({ editor: Math.round((await pane.boundingBox()).width), chat: Math.round((await chat.boundingBox()).width) });
  const settle = () => page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
  const toggle = page.getByRole('button', { name: 'Chats sidebar' });
  await bar.waitFor();
  assert.equal(await toggle.getAttribute('aria-pressed'), 'true');
  const start = await widths();
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT dev-sidebar-open ' + (await page.screenshot()).toString('base64'));
  // Closed: the sidebar goes and the editor and the chat share its room.
  await toggle.click();
  await bar.waitFor({ state: 'detached' });
  await settle();
  const shut = await widths();
  assert.ok(shut.editor > start.editor + 50 && shut.chat > start.chat + 50, 'the editor and the chat widen: ' + JSON.stringify([start, shut]));
  assert.equal(await toggle.getAttribute('aria-pressed'), 'false');
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT dev-sidebar-closed ' + (await page.screenshot()).toString('base64'));
  // Opened again: back as it was.
  await toggle.click();
  await bar.waitFor();
  await settle();
  assert.deepEqual(await widths(), start, 'reopened, the widths are back');
  // The divider drags: the editor widens by the drag and the chat narrows by as much.
  const grip = await page.locator('[data-slot="dev-grip"]').boundingBox();
  await page.mouse.move(grip.x + grip.width / 2, grip.y + 300); await page.mouse.down(); await page.mouse.move(grip.x + grip.width / 2 + 120, grip.y + 300, { steps: 4 }); await page.mouse.up();
  await settle();
  const dragged = await widths();
  assert.ok(Math.abs(dragged.editor - start.editor - 120) <= 4 && Math.abs(start.chat - dragged.chat - 120) <= 4, 'dragged 120 right: ' + JSON.stringify([start, dragged]));
  // By keyboard: an arrow on the focused divider steps it.
  await page.locator('[data-slot="dev-grip"]').focus();
  await page.keyboard.press('ArrowLeft');
  await settle();
  assert.ok(Math.abs((await widths()).editor - (dragged.editor - 24)) <= 2, 'ArrowLeft steps it back 24');
  // Never under the chat's narrowest: a drag far right stops short of the stage's edge.
  const grip2 = await page.locator('[data-slot="dev-grip"]').boundingBox();
  await page.mouse.move(grip2.x + grip2.width / 2, grip2.y + 300); await page.mouse.down(); await page.mouse.move(1430, grip2.y + 300, { steps: 4 }); await page.mouse.up();
  await settle();
  assert.ok((await widths()).chat >= 270, 'the chat keeps its narrowest: ' + JSON.stringify(await widths()));
  await page.locator('[data-slot="dev-grip"]').focus();
  for (let i = 0; i < 12; i++) await page.keyboard.press('ArrowLeft');
  // Ctrl B closes it too (from the page, not the terminal).
  await page.locator('[data-slot="dev-tab"]').click();
  await page.keyboard.press('Control+b');
  await bar.waitFor({ state: 'detached' });
  await settle();
  const before = await widths();
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT dev-sidebar-dragged ' + (await page.screenshot()).toString('base64'));
  // A reload keeps both: the sidebar closed and the editor's share of the stage.
  await open();
  await settle();
  assert.equal(await bar.count(), 0, 'the sidebar stays closed over a reload');
  const after = await widths();
  assert.ok(Math.abs(after.editor - before.editor) <= 2 && Math.abs(after.chat - before.chat) <= 2, 'the split is kept: ' + JSON.stringify([before, after]));
  await toggle.click();
  await bar.waitFor();
  assert.equal(await page.evaluate(() => localStorage.getItem('p9-next-sidebar')), 'on');
  assert.deepEqual(errors, []);
});

test('/next: Chat closes its chats sidebar too (button, Ctrl B from the message box), one state with Dev, kept over a reload', { timeout: 60000 }, async (t) => {
  const server = http.createServer(async (req, res) => {
    let f = path.join(distDir, new URL(req.url, 'http://x').pathname);
    try { if ((await stat(f)).isDirectory()) f = path.join(f, 'index.html'); res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); res.end(await readFile(f)); } catch { res.writeHead(404); res.end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(({ LIST, HISTORY }) => {
    window.p9 = {
      devView: async () => ({ ok: true, files: { tabs: 1, list: 260, rest: 48 } }),
      devStill: async () => null,
      onDevFiles: () => {}, onFocus: () => {}, onToChat: () => {},
      chat: async (action, body) => {
        if (action === 'list') return { status: 200, body: { conversations: LIST, lists: {} } };
        if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: 'P9 · Event Horizon', folder: '/w' }] } };
        if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: 8 } };
        if (action === 'events' && body.only) return { status: 200, body: { events: HISTORY.filter(e => body.only.includes(e.conversation)), cursor: 8 } };
        if (action === 'macros') return { status: 200, body: { macros: [] } };
        if (action === 'macroRuns') return { status: 200, body: { runs: [] } };
        return new Promise(() => {});
      } };
  }, { LIST, HISTORY });
  const focusTo = (name) => page.getByRole('group', { name: 'Focus mode' }).getByRole('button', { name }).click();
  const open = async () => {
    await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
    await page.locator('[data-slot="chat-main"]').waitFor({ timeout: 15000 });
  };
  await open();
  const chat = page.locator('[data-slot="chat-main"]'), bar = page.locator('[data-slot="next-sidebar-surface"]');
  const toggle = page.getByRole('button', { name: 'Chats sidebar' }), box = page.getByRole('textbox', { name: 'Message composer' });
  const settle = () => page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
  const wide = async () => Math.round((await chat.boundingBox()).width);
  await bar.waitFor();
  assert.equal(await toggle.getAttribute('aria-pressed'), 'true', 'Chat focus has the sidebar button, pressed while open');
  await settle();
  const start = await wide();
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT chat-sidebar-open ' + (await page.screenshot()).toString('base64'));
  // The button closes it: the chat takes its room.
  await toggle.click();
  await bar.waitFor({ state: 'detached' });
  await settle();
  assert.ok((await wide()) > start + 100, 'the chat widens: ' + JSON.stringify([start, await wide()]));
  assert.equal(await toggle.getAttribute('aria-pressed'), 'false');
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT chat-sidebar-closed ' + (await page.screenshot()).toString('base64'));
  // Ctrl B opens it, typed in the message box, which keeps what was typed.
  await box.click();
  await box.fill('half a thought');
  await page.keyboard.press('Control+b');
  await bar.waitFor();
  await settle();
  assert.equal(await wide(), start, 'reopened, the chat is back to its width');
  assert.equal(await box.inputValue(), 'half a thought');
  // Closed in Chat is closed in Dev, and opened in Dev is open in Chat.
  await toggle.click();
  await bar.waitFor({ state: 'detached' });
  await focusTo('Dev');
  await page.locator('[data-slot="dev-focus"]').waitFor();
  assert.equal(await bar.count(), 0, 'closed in Chat, closed in Dev');
  assert.equal(await toggle.getAttribute('aria-pressed'), 'false');
  await toggle.click();
  await bar.waitFor();
  await focusTo('Chat');
  await page.locator('[data-slot="dev-focus"]').waitFor({ state: 'detached' });
  assert.equal(await bar.count(), 1, 'opened in Dev, open in Chat');
  // A reload keeps it closed.
  await toggle.click();
  await bar.waitFor({ state: 'detached' });
  await open();
  await settle();
  assert.equal(await bar.count(), 0, 'the sidebar stays closed over a reload');
  assert.equal(await toggle.getAttribute('aria-pressed'), 'false');
  assert.deepEqual(errors, []);
});

test('/next: the chats are one list, pinned first, then the newest message; a turn starting or ending moves nothing', { timeout: 60000 }, async (t) => {
  const server = http.createServer(async (req, res) => {
    let f = path.join(distDir, new URL(req.url, 'http://x').pathname);
    try { if ((await stat(f)).isDirectory()) f = path.join(f, 'index.html'); res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); res.end(await readFile(f)); } catch { res.writeHead(404); res.end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  const P = '44444444-4444-4444-8444-444444444444', X = '55555555-5555-4555-8555-555555555555', Y = '66666666-6666-4666-8666-666666666666';
  const list = [
    { id: P, provider: 'claude', title: 'Pinned chat', folder: '/w', project: 'p1', created: T0 - 9e6, used: T0 - 9e6, said: T0 - 9e6, state: 'idle', pinned: true },
    { id: X, provider: 'codex', title: 'Older message', folder: '/w', project: 'p1', created: T0 - 9000, used: T0 - 1000, said: T0 - 5000, raised: T0 - 1000, state: 'idle' },
    { id: Y, provider: 'claude', title: 'Newer message', folder: '/w', project: 'p1', created: T0 - 9000, used: T0 - 2000, said: T0 - 2000, state: 'idle' },
  ];
  const projects = Array.from({ length: 12 }, (_, i) => ({ id: 'p' + (i + 1), name: 'Project ' + (i + 1), folder: '/w' + i }));
  await page.addInitScript(({ list, projects }) => {
    let queue = [], wake = null;
    window.push = (...e) => { queue.push(...e); wake?.(); };
    window.p9 = { chat: async (action, body) => {
      if (action === 'list') return { status: 200, body: { conversations: list, lists: {} } };
      if (action === 'projects') return { status: 200, body: { projects } };
      if (action === 'events' && body.only) return { status: 200, body: { events: [], cursor: 8 } };
      if (action === 'events') {
        if (!queue.length) await new Promise(r => { wake = r; });
        const events = queue.splice(0);
        return { status: 200, body: { events, cursor: Math.max(body.after, ...events.map(e => e.cursor)) } };
      }
      if (action === 'macros') return { status: 200, body: { macros: [] } };
      if (action === 'macroRuns') return { status: 200, body: { runs: [] } };
      return new Promise(() => {});
    } };
  }, { list, projects });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  const titles = () => page.locator('[data-slot="sidebar-nav"] [data-slot="thread-title"]').allInnerTexts();
  const rowOf = title => page.locator('[data-slot="sidebar-thread-card"]', { hasText: title });
  await rowOf('Older message').waitFor({ timeout: 15000 });
  assert.deepEqual(await titles(), ['Pinned chat', 'Newer message', 'Older message'], 'pinned first, then the newer message; a later turn end does not count');
  assert.equal(await page.locator('[data-slot="sidebar-nav"]').getByText(/^(Working|Settled)$/).count(), 0, 'no Working or Settled sections');
  // Another chat's message starts a turn in the older chat: its row shows Working in its place.
  await page.evaluate(e => window.push(...e), [ev(9, X, 'user', { text: 'from the lead', from: Y, fromTitle: 'Newer message' })]);
  await rowOf('Older message').getByText(/^Working/).waitFor();
  assert.deepEqual(await titles(), ['Pinned chat', 'Newer message', 'Older message'], 'a turn starting moves nothing');
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT one-list-working ' + (await page.screenshot()).toString('base64'));
  await page.evaluate(e => window.push(...e), [ev(10, X, 'turn-end', { stopReason: 'end_turn' })]);
  await rowOf('Older message').getByText(/^Working/).waitFor({ state: 'detached' });
  assert.deepEqual(await titles(), ['Pinned chat', 'Newer message', 'Older message'], 'a turn ending moves nothing');
  // The user's own message moves it up, under the pinned chat.
  await page.evaluate(e => window.push(...e), [ev(11, X, 'user', { text: 'my own message' })]);
  await page.waitForFunction(() => [...document.querySelectorAll('[data-slot="sidebar-nav"] [data-slot="thread-title"]')].map(e => e.textContent).join() === 'Pinned chat,Older message,Newer message');
  assert.deepEqual(errors, []);
});

test('/next: the projects menu shows all 12 projects in a tall window and scrolls only once it would pass the bottom of a short one', { timeout: 60000 }, async (t) => {
  const server = http.createServer(async (req, res) => {
    let f = path.join(distDir, new URL(req.url, 'http://x').pathname);
    try { if ((await stat(f)).isDirectory()) f = path.join(f, 'index.html'); res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); res.end(await readFile(f)); } catch { res.writeHead(404); res.end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  const projects = Array.from({ length: 12 }, (_, i) => ({ id: 'p' + (i + 1), name: 'Project ' + (i + 1), folder: '/w' + i }));
  await page.addInitScript(({ LIST, projects }) => {
    window.p9 = { chat: async (action, body) => {
      if (action === 'list') return { status: 200, body: { conversations: LIST, lists: {} } };
      if (action === 'projects') return { status: 200, body: { projects } };
      if (action === 'events' && body.only) return { status: 200, body: { events: [], cursor: 8 } };
      if (action === 'macros') return { status: 200, body: { macros: [] } };
      if (action === 'macroRuns') return { status: 200, body: { runs: [] } };
      return new Promise(() => {});
    } };
  }, { LIST, projects });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  const list = page.locator('[data-slot="project-switcher-popover"] [data-slot="command-list"]');
  // Measured once the menu's open animation (a slide and a zoom) has finished.
  const measure = () => list.evaluate(async e => {
    const pop = e.closest('[data-slot="project-switcher-popover"]'), frame = () => new Promise(r => requestAnimationFrame(r));
    for (let last = NaN; ; last = e.getBoundingClientRect().bottom) {
      await frame();
      if (!pop.getAnimations({ subtree: true }).some(a => a.playState === 'running') && e.getBoundingClientRect().bottom === last) break;
    }
    return { scroll: e.scrollHeight, client: e.clientHeight, bottom: e.getBoundingClientRect().bottom };
  });
  // A tall window: every project shows, no scrollbar, inside the window.
  await page.getByRole('button', { name: 'Switch project' }).click({ timeout: 15000 });
  await page.getByRole('option', { name: 'Project 12', exact: true }).waitFor();
  let box = await measure();
  assert.ok(box.scroll <= box.client + 1, 'all 12 projects show without a scrollbar: ' + JSON.stringify(box));
  assert.ok(box.bottom <= 900, 'inside the window: ' + JSON.stringify(box));
  if (!process.env.GITHUB_ACTIONS) { await page.waitForTimeout(300); console.log('P9_SHOT one-list-projects ' + (await page.screenshot()).toString('base64')); }
  // A short window: the list scrolls and still ends inside the window, and the last project is reachable.
  await page.keyboard.press('Escape');
  await page.setViewportSize({ width: 1440, height: 400 });
  await page.getByRole('button', { name: 'Switch project' }).click();
  await page.getByRole('option', { name: 'Project 1', exact: true }).waitFor();
  box = await measure();
  assert.ok(box.scroll > box.client, 'the list scrolls: ' + JSON.stringify(box));
  assert.ok(box.bottom <= 400, 'it ends inside the window: ' + JSON.stringify(box));
  await page.getByRole('option', { name: 'Project 12', exact: true }).scrollIntoViewIfNeeded();
  assert.ok(await page.getByRole('option', { name: 'Project 12', exact: true }).isVisible(), 'the last project is reached by scrolling');
  assert.deepEqual(errors, []);
});

test('live store: a turn that ends off screen leaves its unseen mark until the chat is on screen, an error marks it failed', async (t) => {
  const b = bridge();
  const store = createLiveStore(createSeededFakeStore(), b.bridge).start();
  t.after(() => { store.stop(); b.push(); });
  let s = await until(store, s => s.activeChatId === A && s.chats.find(c => c.id === A)?.messages.length);
  const mark = (s, id) => s.chats.find(c => c.id === id).unseen;
  assert.equal(mark(s, B), null, 'no mark before any turn ends');
  b.push(ev(9, B, 'turn-end', { stopReason: 'end_turn' }), ev(10, A, 'turn-end', { stopReason: 'end_turn' }));
  s = await until(store, s => mark(s, B) === 'done');
  assert.equal(mark(s, A), null, 'the open chat in Chat focus is seen as its turn ends');
  store.setFocus('dev');
  b.push(ev(11, A, 'turn-end', { stopReason: 'end_turn' }));
  s = await until(store, s => mark(s, A) === 'done');
  store.setFocus('chat');
  s = await until(store, s => mark(s, A) === null);
  assert.equal(mark(s, B), 'done', 'back in Chat focus, only the open chat is seen');
  store.selectChat(B);
  s = await until(store, s => mark(s, B) === null);
  b.push(ev(12, A, 'error', { message: 'agent crashed' }));
  s = await until(store, s => mark(s, A) === 'failed');
  // The turn-end after the error keeps failed (it outranks done); B's later mark shows A's turn-end was read first.
  store.setFocus('dev');
  b.push(ev(13, A, 'turn-end', { stopReason: 'end_turn' }), ev(14, B, 'turn-end', { stopReason: 'end_turn' }));
  s = await until(store, s => mark(s, B) === 'done');
  assert.equal(mark(s, A), 'failed', 'a turn-end does not wipe the failed mark');
});

test('/next: the bell counts what waits, Ctrl+Shift+N opens the Notification Center, a notice waits there until dismissed, a row opens its chat', { timeout: 60000 }, async (t) => {
  const server = http.createServer(async (req, res) => {
    let f = path.join(distDir, new URL(req.url, 'http://x').pathname);
    try { if ((await stat(f)).isDirectory()) f = path.join(f, 'index.html'); res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); res.end(await readFile(f)); } catch { res.writeHead(404); res.end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const D = '44444444-4444-4444-8444-444444444444', errors = []; page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(({ LIST, HISTORY }) => {
    const ST = { root: '/w', branch: 'main', isDefault: true, defaultBranch: 'main', head: 'abc1234', remote: 'origin', upstream: 'origin/main', upRemote: 'origin', upBranch: 'main',
      ahead: 0, behind: 1, stamp: 's1', files: [] };
    let queue = [], wake = null;
    window.push = (...e) => { queue.push(...e); wake?.(); };
    window.p9 = { chat: async (action, body) => {
      if (action === 'list') return { status: 200, body: { conversations: LIST, lists: {} } };
      if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: 'P9 · Event Horizon', folder: '/w' }] } };
      if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: 8 } };
      if (action === 'events' && body.only) return { status: 200, body: { events: HISTORY.filter(e => body.only.includes(e.conversation)), cursor: 8 } };
      if (action === 'events') {
        if (!queue.length) await new Promise(r => { wake = r; });
        const events = queue.splice(0);
        return { status: 200, body: { events, cursor: Math.max(body.after, ...events.map(e => e.cursor)) } };
      }
      if (action === 'gitStatus') return { status: 200, body: ST };
      if (action === 'macros') return { status: 200, body: { macros: [] } };
      if (action === 'macroRuns') return { status: 200, body: { runs: [] } };
      if (action === 'chatFolder') return { status: 200, body: { folder: '/w', branch: 'main', cursor: 8 } };
      if (action === 'gitAct') return { status: 409, body: { error: 'step-failed', step: 'pull', output: 'not possible to fast-forward' } };
      return new Promise(() => {});
    } };
  }, { LIST: [...LIST, { id: D, provider: 'codex', title: 'Lint run', folder: '/w', project: null, created: T0, used: T0 + 7000, state: 'idle' }], HISTORY });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  const bell = page.locator('[data-slot="bell"]'), center = page.locator('[data-slot="notification-center"]');
  const pull = page.locator('[data-slot="git-go"]').filter({ hasText: 'Pull' });
  await pull.waitFor({ timeout: 15000 });
  assert.equal(await bell.getAttribute('aria-label'), 'Notification Center', 'nothing counted yet');
  await page.keyboard.press('Control+Shift+KeyN');
  await center.getByText('Nothing waiting on you.').waitFor();
  await page.keyboard.press('Control+Shift+KeyN');
  await center.waitFor({ state: 'detached' });
  // B finishes off screen; D fails off screen; A (open) asks for an approval; a refused pull's notice (not done) is kept.
  await page.evaluate(e => window.push(...e), [ev(9, B, 'turn-end', { stopReason: 'end_turn' }),
    ev(10, A, 'approval', { request: 'r9', toolCall: { title: 'Run tests' }, options: [{ optionId: 'y', name: 'Allow', kind: 'allow_once' }] }),
    ev(11, D, 'error', { message: 'agent crashed' }), ev(12, D, 'turn-end', { stopReason: 'end_turn' })]);
  await page.locator('[data-slot="bell"][aria-label="Notification Center (3)"]').waitFor();
  await pull.click();
  await page.locator('[data-slot="toast"][data-type="warning"]').waitFor();
  await page.locator('[data-slot="bell"][aria-label="Notification Center (4)"]').waitFor();
  assert.match(await bell.getAttribute('title'), /^Notification Center \(4\) · Ctrl Shift N$/);
  await bell.click();
  const chats = center.locator('[data-slot="center-chat"]'), kept = center.locator('[data-slot="center-notice"]');
  await kept.waitFor();
  assert.deepEqual(await chats.allInnerTexts(), ['Claude needs you\nDeploy check', 'Codex failed\nLint run', 'Codex finished\nOld chat'], 'chats that need you first, then failed, then finished ones');
  assert.equal(await kept.getAttribute('data-level'), 'warn');
  assert.match(await kept.innerText(), /\ngit · just now$/, 'the notice keeps its kind, and when it was said');
  if (!process.env.GITHUB_ACTIONS) { await page.waitForTimeout(800); console.log('P9_SHOT center ' + (await page.screenshot()).toString('base64')); }
  await kept.getByRole('button', { name: 'Dismiss' }).click();
  await kept.waitFor({ state: 'detached' });
  await page.locator('[data-slot="bell"][aria-label="Notification Center (3)"]').waitFor();
  await chats.filter({ hasText: 'Codex finished' }).click();
  await center.waitFor({ state: 'detached' });
  await page.locator('[data-slot="bell"][aria-label="Notification Center (2)"]').waitFor({ timeout: 5000 });
  assert.deepEqual(errors, []);
});

test('/next: P9\'s own events are notices kept in the bell: a chat it stopped for idle time or memory, near its memory limit, restarting, not answering and back up', { timeout: 60000 }, async (t) => {
  const server = http.createServer(async (req, res) => {
    let f = path.join(distDir, new URL(req.url, 'http://x').pathname);
    try { if ((await stat(f)).isDirectory()) f = path.join(f, 'index.html'); res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); res.end(await readFile(f)); } catch { res.writeHead(404); res.end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  // The live poll as the daemon answers it: its boot on every reply; window.push(events, extra) adds one reply's fields
  // (closing, memory), window.boot is the daemon now running, window.fail(n) refuses the next n polls.
  await page.addInitScript(({ LIST, HISTORY }) => {
    let queue = [], extra = null, fail = 0, wake = null;
    window.boot = 1;
    window.push = (e = [], x = {}) => { queue.push(...e); extra = x; wake?.(); };
    window.fail = n => { fail = n; wake?.(); };
    window.p9 = { chat: async (action, body) => {
      if (action === 'list') return { status: 200, body: { conversations: LIST, lists: {} } };
      if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: 'P9 · Event Horizon', folder: '/w' }] } };
      if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: 8 } };
      if (action === 'events' && body.only) return { status: 200, body: { events: HISTORY.filter(e => body.only.includes(e.conversation)), cursor: 8 } };
      if (action === 'events') {
        if (!fail && !queue.length && !extra) await new Promise(r => { wake = r; });
        if (fail) { fail -= 1; return { status: 503, body: { error: 'daemon-unavailable' } }; }
        const events = queue.splice(0), x = extra; extra = null;
        return { status: 200, body: { events, cursor: Math.max(body.after, ...events.map(e => e.cursor)), boot: window.boot, ...x } };
      }
      return new Promise(() => {});
    } };
  }, { LIST, HISTORY });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  await page.getByText('Live commit is 4b33af2a.').waitFor({ timeout: 15000 });
  const toast = text => page.locator('[data-slot="toast"]', { hasText: text }).first().waitFor();
  // A Claude chat stopped for idle time, a Codex one for memory, an archived one (done with: nothing said), and the memory notice.
  const MEM = { at: Date.now(), kind: 'memory', level: 'warn', txt: 'P9 is near its memory limit: it uses 6.6 GB of its 8.0 GB memory cap.' };
  await page.evaluate(([e, x]) => window.push(e, x), [[ev(9, A, 'stopped', { result: 'stopped', by: 'idle', minutes: 61 }),
    ev(10, B, 'stopped', { result: 'stopped', by: 'memory' }), ev(11, C, 'stopped', { result: 'stopped', by: 'idle', minutes: 61 })], { health: { working: MEM } }]);
  await toast('Claude chat “Deploy check” stopped after 61 minutes unused');
  await toast('Codex chat “Old chat” stopped to free memory');
  await toast('P9 is near its memory limit');
  if (!process.env.GITHUB_ACTIONS) { await page.waitForTimeout(600); console.log('P9_SHOT notices-stopped ' + (await page.screenshot()).toString('base64')); }
  // Going down: said once, and the failed polls after it say nothing more; the new daemon's first reply says it is back.
  await page.evaluate(() => window.push([], { closing: true }));
  await toast('P9 is restarting or shutting down');
  await page.evaluate(() => { window.boot = 2; window.fail(3); window.push([]); });
  await toast('P9 restarted and is back up.');
  // Not answering with no word first (a crash): said on the second failed poll, then back on the same daemon.
  await page.evaluate(() => window.fail(3));
  await toast('P9 stopped answering');
  await page.evaluate(() => window.push([]));
  await toast('P9 is answering again.');
  const center = page.locator('[data-slot="notification-center"]'), kept = center.locator('[data-slot="center-notice"]');
  await page.locator('[data-slot="bell"]').click();
  await kept.first().waitFor();
  // L88: P9 down, closing and back are one reading: the newest replaces the one before, so the bell keeps only where it is now.
  assert.deepEqual((await kept.allInnerTexts()).sort(), [
    'Claude chat “Deploy check” stopped after 61 minutes unused, to free its agent. A message resumes it.\nchat stopped · just now',
    'Codex chat “Old chat” stopped to free memory: P9 is near its memory limit. A message resumes it.\nchat stopped · just now',
    MEM.txt + '\nmemory · just now',
    'P9 is answering again.\nP9 · just now'].sort(), 'each said once and kept in the bell, P9\'s own state only as it is now; the archived chat says nothing');
  if (!process.env.GITHUB_ACTIONS) { await page.waitForTimeout(600); console.log('P9_SHOT notices-center ' + (await page.screenshot()).toString('base64')); }
  assert.deepEqual(errors, []);
});

test('/next: P9\'s health readings are notices said once each way: total memory at the cap, P9 answering slowly, and back to normal; a back notice the window never heard go wrong says nothing; P9\'s own failures too', { timeout: 60000 }, async (t) => {
  const server = http.createServer(async (req, res) => {
    let f = path.join(distDir, new URL(req.url, 'http://x').pathname);
    try { if ((await stat(f)).isDirectory()) f = path.join(f, 'index.html'); res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); res.end(await readFile(f)); } catch { res.writeHead(404); res.end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  // The live poll as the daemon answers it: window.health rides on every reply, as the daemon's does; window.poll() answers once more.
  await page.addInitScript(({ LIST, HISTORY }) => {
    let wake = null, more = 0;
    window.health = { working: { at: 1, kind: 'memory', level: 'ok', txt: 'P9\'s memory in use is back under its limit: 1.0 GB of 8.0 GB.' } };
    window.poll = () => { more += 1; wake?.(); };
    window.p9 = { chat: async (action, body) => {
      if (action === 'list') return { status: 200, body: { conversations: LIST, lists: {} } };
      if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: 'P9 · Event Horizon', folder: '/w' }] } };
      if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: 8 } };
      if (action === 'events' && body.only) return { status: 200, body: { events: HISTORY.filter(e => body.only.includes(e.conversation)), cursor: 8 } };
      if (action === 'events') {
        if (!more) await new Promise(r => { wake = r; });
        more -= 1;
        return { status: 200, body: { events: [], cursor: body.after, boot: 1, health: window.health } };
      }
      return new Promise(() => {});
    } };
  }, { LIST, HISTORY });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  await page.getByText('Live commit is 4b33af2a.').waitFor({ timeout: 15000 });
  const toasts = page.locator('[data-slot="toast"]'), toast = text => toasts.filter({ hasText: text }).first().waitFor();
  const NOW = Date.now(), MIN = 60000;
  const TOTAL = { at: NOW - 3 * MIN, restart: true, kind: 'memory', level: 'warn', txt: 'P9\'s total memory is at its limit: 8.1 GB of 8.1 GB, 5.0 GB of it file cache the system can free. P9 slows down while it frees it. If P9 feels slow, stop chats you are not using or restart P9 (Settings > Maintenance > Restart daemon).' };
  const SLOW = { at: NOW - 2 * MIN, restart: true, kind: 'P9', level: 'warn', txt: 'P9 is answering slowly: it fell up to 5.2 s behind. Screens and chats lag. Stop chats you are not using; if it goes on, restart P9 (Settings > Maintenance > Restart daemon).' };
  const FAILED = { at: NOW - 2 * MIN, restart: true, kind: 'P9', level: 'bad', txt: 'P9 could not save part of a chat (database or disk is full), so chat history may have gaps. Check the disk has free space, then restart P9 (Settings > Maintenance > Restart daemon).' };
  // The stale back notice on the first replies: this window never heard memory go wrong, so nothing is said.
  await page.evaluate(() => { window.poll(); window.poll(); });
  await page.waitForTimeout(500);
  assert.equal(await toasts.count(), 0, 'a back notice alone says nothing');
  // Both go wrong; three more replies carry the same notices: each is said once.
  // A failure P9 only logged (failures.mjs: a chat event not saved) rides the same way, said once.
  await page.evaluate(([a, b, c]) => { window.health = { ...window.health, total: a, loop: b, ledger: c }; window.poll(); window.poll(); window.poll(); }, [TOTAL, SLOW, FAILED]);
  await toast('P9\'s total memory is at its limit');
  await toast('P9 is answering slowly');
  await toast('P9 could not save part of a chat');
  await page.waitForTimeout(500);
  assert.deepEqual([await toasts.filter({ hasText: 'total memory is at' }).count(), await toasts.filter({ hasText: 'answering slowly' }).count(), await toasts.filter({ hasText: 'could not save' }).count()], [1, 1, 1], 'once each, not on every reply');
  if (!process.env.GITHUB_ACTIONS) {
    console.log('P9_SHOT health-desktop ' + (await page.screenshot()).toString('base64'));
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(400);
    console.log('P9_SHOT health-phone ' + (await page.screenshot()).toString('base64'));
    await page.setViewportSize({ width: 1440, height: 900 });
  }
  // Back to normal: once each.
  await page.evaluate(() => { window.health = { ...window.health, total: { at: Date.now(), kind: 'memory', level: 'ok', txt: 'P9\'s total memory is back under its limit: 3.9 GB of 8.1 GB.' }, loop: { at: Date.now() + 1, kind: 'P9', level: 'ok', txt: 'P9 is answering at normal speed again.' } }; window.poll(); window.poll(); });
  await toast('P9\'s total memory is back under its limit');
  await toast('P9 is answering at normal speed again.');
  const kept = page.locator('[data-slot="notification-center"] [data-slot="center-notice"]');
  await page.locator('[data-slot="bell"]').click();
  await kept.first().waitFor();
  // A reading's return replaces its warning in the bell; each row says how long ago it happened.
  assert.deepEqual((await kept.allInnerTexts()).sort(), [FAILED.txt + '\nP9 · 2m ago',
    'P9\'s total memory is back under its limit: 3.9 GB of 8.1 GB.\nmemory · just now', 'P9 is answering at normal speed again.\nP9 · just now'].sort(), 'each kept once in the bell, the newer of one reading replacing the older; the stale back notice is not');
  if (!process.env.GITHUB_ACTIONS) { await page.waitForTimeout(600); console.log('P9_SHOT bell-times-center ' + (await page.screenshot()).toString('base64')); }
  // A notice that asks for a restart opens with its time and a Restart P9 button, which runs Settings' restart.
  await page.evaluate(() => { window.restarts = 0; window.p9.restartService = async () => (window.restarts += 1, { restarted: true }); });
  await kept.filter({ hasText: 'could not save' }).locator('[data-slot="center-notice-open"]').click();
  const win = page.locator('[data-slot="alert-window"]');
  assert.match(await win.locator('[data-slot="alert-when"]').innerText(), /\(2m ago\)$/);
  if (!process.env.GITHUB_ACTIONS) { await page.waitForTimeout(400); console.log('P9_SHOT bell-restart-window ' + (await page.screenshot()).toString('base64')); }
  await win.getByRole('button', { name: 'Restart P9' }).click();
  await toast('P9 restarted.');
  assert.equal(await page.evaluate(() => window.restarts), 1);
  // A back notice asks for nothing: no Restart P9 in its window.
  await page.locator('[data-slot="bell"]').click();
  await kept.filter({ hasText: 'normal speed again' }).locator('[data-slot="center-notice-open"]').click();
  await win.getByText('just now').waitFor();
  assert.equal(await win.getByRole('button', { name: 'Restart P9' }).count(), 0);
    assert.deepEqual(errors, []);
});

test('/next: a notice opens its one-notice window from its toast or its row in the center; Back and Dismiss return to the center', { timeout: 60000 }, async (t) => {
  const server = http.createServer(async (req, res) => {
    let f = path.join(distDir, new URL(req.url, 'http://x').pathname);
    try { if ((await stat(f)).isDirectory()) f = path.join(f, 'index.html'); res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); res.end(await readFile(f)); } catch { res.writeHead(404); res.end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(({ LIST, HISTORY }) => {
    const ST = { root: '/w', branch: 'main', isDefault: true, defaultBranch: 'main', head: 'abc1234', remote: 'origin', upstream: 'origin/main', upRemote: 'origin', upBranch: 'main',
      ahead: 0, behind: 1, stamp: 's1', files: [] };
    let queue = [], wake = null;
    window.push = (...e) => { queue.push(...e); wake?.(); };
    window.p9 = { chat: async (action, body) => {
      if (action === 'list') return { status: 200, body: { conversations: LIST, lists: {} } };
      if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: 'P9 · Event Horizon', folder: '/w' }] } };
      if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: 8 } };
      if (action === 'events' && body.only) return { status: 200, body: { events: HISTORY.filter(e => body.only.includes(e.conversation)), cursor: 8 } };
      if (action === 'events') {
        if (!queue.length) await new Promise(r => { wake = r; });
        const events = queue.splice(0);
        return { status: 200, body: { events, cursor: Math.max(body.after, ...events.map(e => e.cursor)) } };
      }
      if (action === 'gitStatus') return { status: 200, body: ST };
      if (action === 'macros') return { status: 200, body: { macros: [] } };
      if (action === 'macroRuns') return { status: 200, body: { runs: [] } };
      if (action === 'chatFolder') return { status: 200, body: { folder: '/w', branch: 'main', cursor: 8 } };
      if (action === 'gitAct') return { status: 409, body: { error: 'step-failed', step: 'pull', output: 'not possible to fast-forward' } };
      return new Promise(() => {});
    } };
  }, { LIST, HISTORY });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  const bell = page.locator('[data-slot="bell"]'), center = page.locator('[data-slot="notification-center"]'), win = page.locator('[data-slot="alert-window"]');
  const pull = page.locator('[data-slot="git-go"]').filter({ hasText: 'Pull' });
  await pull.waitFor({ timeout: 15000 });
  await pull.click();
  const toast = page.locator('[data-slot="toast"][data-type="warning"]');
  await toast.locator('[data-slot="toast-action"]', { hasText: 'Open' }).click();
  await win.waitFor();
  assert.equal(await win.getByRole('heading').innerText(), 'git', 'the kind is the title');
  assert.equal(await win.getAttribute('data-level'), 'warn');
  await win.getByText('The pull step failed: not possible to fast-forward').waitFor();
  assert.equal(await win.getByRole('button', { name: 'Back' }).count(), 0, 'opened from its toast: nothing to go back to');
  if (!process.env.GITHUB_ACTIONS) { await page.waitForTimeout(800); console.log('P9_SHOT alert ' + (await page.screenshot()).toString('base64')); }
  await page.keyboard.press('Escape');
  await win.waitFor({ state: 'detached' });
  await page.locator('[data-slot="bell"][aria-label="Notification Center (1)"]').waitFor(); // closing is not dismissing
  await bell.click();
  await center.locator('[data-slot="center-notice-open"]').click();
  await center.waitFor({ state: 'detached' });
  await win.getByRole('button', { name: 'Back' }).click();
  await win.waitFor({ state: 'detached' });
  await center.locator('[data-slot="center-notice-open"]').click();
  await win.getByRole('button', { name: 'Dismiss' }).click();
  await win.waitFor({ state: 'detached' });
  await center.getByText('Nothing waiting on you.').waitFor();
  assert.equal(await bell.getAttribute('aria-label'), 'Notification Center', 'dismissed from its window, it leaves the center');
  assert.deepEqual(errors, []);
});

test('/next: a press on the toast stack does not close an open dialog', { timeout: 60000 }, async (t) => {
  const server = http.createServer(async (req, res) => {
    let f = path.join(distDir, new URL(req.url, 'http://x').pathname);
    try { if ((await stat(f)).isDirectory()) f = path.join(f, 'index.html'); res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); res.end(await readFile(f)); } catch { res.writeHead(404); res.end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(({ LIST, HISTORY }) => {
    const ST = { root: '/w', branch: 'main', isDefault: true, defaultBranch: 'main', head: 'abc1234', remote: 'origin', upstream: 'origin/main', upRemote: 'origin', upBranch: 'main',
      ahead: 0, behind: 1, stamp: 's1', files: [] };
    let queue = [], wake = null;
    window.push = (...e) => { queue.push(...e); wake?.(); };
    window.p9 = { chat: async (action, body) => {
      if (action === 'list') return { status: 200, body: { conversations: LIST, lists: {} } };
      if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: 'P9 · Event Horizon', folder: '/w' }] } };
      if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: 8 } };
      if (action === 'events' && body.only) return { status: 200, body: { events: HISTORY.filter(e => body.only.includes(e.conversation)), cursor: 8 } };
      if (action === 'events') {
        if (!queue.length) await new Promise(r => { wake = r; });
        const events = queue.splice(0);
        return { status: 200, body: { events, cursor: Math.max(body.after, ...events.map(e => e.cursor)) } };
      }
      if (action === 'gitStatus') return { status: 200, body: ST };
      if (action === 'macros') return { status: 200, body: { macros: [] } };
      if (action === 'macroRuns') return { status: 200, body: { runs: [] } };
      if (action === 'chatFolder') return { status: 200, body: { folder: '/w', branch: 'main', cursor: 8 } };
      if (action === 'gitAct') return { status: 409, body: { error: 'step-failed', step: 'pull', output: 'not possible to fast-forward' } };
      return new Promise(() => {});
    } };
  }, { LIST, HISTORY });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  const center = page.locator('[data-slot="notification-center"]'), pull = page.locator('[data-slot="git-go"]').filter({ hasText: 'Pull' });
  await pull.waitFor({ timeout: 15000 });
  await pull.click();
  const toast = page.locator('[data-slot="toast"][data-type="warning"]');
  await toast.waitFor();
  await page.locator('[data-slot="bell"]').click(); // the dialog opens after the toast is up
  await center.waitFor();
  await page.waitForTimeout(300);
  await toast.locator('[data-slot="toast-close"]').click({ force: true });
  await toast.waitFor({ state: 'detached' });
  await page.waitForTimeout(400); // a close would have started by now
  assert.equal(await center.count(), 1, 'the center stays open');
  assert.equal(await center.getAttribute('data-closed'), null, 'and is not closing');
  assert.deepEqual(errors, []);
});

test('/next: Ctrl+K opens the command list: its commands with their keys, then the open chats; typing narrows it, Enter runs the row', { timeout: 60000 }, async (t) => {
  const server = http.createServer(async (req, res) => {
    let f = path.join(distDir, new URL(req.url, 'http://x').pathname);
    try { if ((await stat(f)).isDirectory()) f = path.join(f, 'index.html'); res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); res.end(await readFile(f)); } catch { res.writeHead(404); res.end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(({ LIST, HISTORY }) => {
    window.p9 = { chat: async (action, body) => {
      if (action === 'list') return { status: 200, body: { conversations: LIST, lists: {} } };
      if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: 'P9 · Event Horizon', folder: '/w' }] } };
      if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: 8 } };
      if (action === 'events' && body.only) return { status: 200, body: { events: HISTORY.filter(e => body.only.includes(e.conversation)), cursor: 8 } };
      return new Promise(() => {});
    } };
  }, { LIST, HISTORY });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  await page.locator('[data-slot="bell"]').waitFor({ timeout: 15000 });
  const box = page.getByRole('combobox', { name: 'Search commands and chats' }), rows = page.locator('[data-slot="command-item"]');
  const labels = async () => (await rows.locator('span.truncate').allInnerTexts());
  await page.keyboard.press('Control+KeyK');
  await box.waitFor();
  const all = await labels();
  assert.deepEqual(all.slice(0, 4), ['Notification Center', 'Chats sidebar', 'Settings', 'Usage'], 'the commands first');
  assert.deepEqual(all.slice(4).sort(), ['Deploy check', 'Old chat'], 'then the open chats, no archived one, and no Anymouse without the desktop');
  assert.equal(await rows.first().locator('[data-slot="command-shortcut"]').innerText(), 'Ctrl Shift N', 'a command shows its key');
  assert.ok(!all.includes('Command list'), 'Ctrl+K itself is not a row');
  await box.fill('old');
  await page.waitForFunction(() => document.querySelectorAll('[data-slot="command-item"]').length === 1);
  assert.match(await rows.first().innerText(), /Old chat[\s\S]*No project · /, 'a chat row says where it lives and when');
  if (!process.env.GITHUB_ACTIONS) { await box.fill(''); await page.waitForTimeout(500); console.log('P9_SHOT commands ' + (await page.screenshot()).toString('base64')); await box.fill('old'); }
  await page.keyboard.press('Enter');
  await box.waitFor({ state: 'detached' });
  await page.locator('[data-active="true"]').filter({ hasText: 'Old chat' }).waitFor({ timeout: 5000 });
  await page.keyboard.press('Control+KeyK');
  await box.fill('zzz');
  await page.getByText('Nothing matches.').waitFor();
  await box.fill('settings');
  await page.keyboard.press('Enter');
  await page.locator('[data-slot="settings-window"]').waitFor({ timeout: 5000 });
  await page.keyboard.press('Escape');
  await page.locator('[data-slot="settings-window"]').waitFor({ state: 'detached' });
  await page.keyboard.press('Control+KeyK');
  await box.waitFor();
  await page.keyboard.press('Control+KeyK');
  await box.waitFor({ state: 'detached' });
  await page.keyboard.press('Control+KeyK');
  await box.fill('notification');
  await page.keyboard.press('Enter');
  await page.locator('[data-slot="notification-center"]').waitFor({ timeout: 5000 });
  assert.deepEqual(errors, []);
});

test('/next: the Git rows in Ctrl+K: only the ones the branch allows; a row opens the side cards and runs as the Git card\'s menu does', { timeout: 60000 }, async (t) => {
  const server = http.createServer(async (req, res) => {
    let f = path.join(distDir, new URL(req.url, 'http://x').pathname);
    try { if ((await stat(f)).isDirectory()) f = path.join(f, 'index.html'); res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); res.end(await readFile(f)); } catch { res.writeHead(404); res.end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  // 1280: the side cards start closed, so a row has to open them.
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(({ LIST, HISTORY }) => {
    const ST = { root: '/w', branch: 'main', isDefault: true, defaultBranch: 'main', head: 'abc1234', remote: 'origin', upstream: 'origin/main', upRemote: 'origin', upBranch: 'main',
      ahead: 0, behind: 0, stamp: 's1', files: [{ path: 'a.txt', xy: ' M' }] };
    let cur = ST, n = 0;
    window.sent = []; window.reads = 0;
    const ANSWERS = [
      () => ({ status: 200, body: { git: (cur = { ...ST, files: [], ahead: 1, head: 'def5678' }) } }),
      () => ({ status: 409, body: { error: 'confirm-push', ref: 'main', remote: 'origin', label: 'git@example.com:o/r.git', isDefault: true, token: 't1' } }),
    ];
    window.p9 = { chat: async (action, body) => {
      if (action === 'list') return { status: 200, body: { conversations: LIST, lists: {} } };
      if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: 'P9 · Event Horizon', folder: '/w' }] } };
      if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: 8 } };
      if (action === 'events' && body.only) return { status: 200, body: { events: HISTORY.filter(e => body.only.includes(e.conversation)), cursor: 8 } };
      if (action === 'gitStatus') { window.reads++; return { status: 200, body: cur }; }
      if (action === 'macros') return { status: 200, body: { macros: [] } };
      if (action === 'macroRuns') return { status: 200, body: { runs: [] } };
      if (action === 'chatFolder') return { status: 200, body: { folder: '/w', branch: 'main', cursor: 8 } };
      if (action === 'gitAct') { window.sent.push(body.act); return ANSWERS[n++](); }
      return new Promise(() => {});
    } };
  }, { LIST, HISTORY });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  await page.locator('[data-slot="bell"]').waitFor({ timeout: 15000 });
  await page.waitForFunction(() => window.reads > 0, null, { timeout: 15000 });
  const box = page.getByRole('combobox', { name: 'Search commands and chats' }), rows = page.locator('[data-slot="command-item"]');
  const gitRows = async () => { if (!(await box.isVisible())) await page.keyboard.press('Control+KeyK'); await box.waitFor({ timeout: 5000 }).catch(() => { throw new Error('no list; page errors: ' + JSON.stringify(errors)); }); await box.fill('git:'); await page.waitForTimeout(200); return rows.locator('span.truncate').allInnerTexts(); };
  // Wait for the rows (the status read and git-state.mjs both arrive after the page).
  let first = [];
  for (let i = 0; i < 20 && !first.length; i++) { first = await gitRows(); if (!first.length) { await page.keyboard.press('Escape'); await box.waitFor({ state: 'detached' }); await page.waitForTimeout(250); } }
  assert.ok(first.includes('Git: Commit…') && first.includes('Git: Pull'), 'Commit and Pull with a changed file: ' + JSON.stringify(first));
  assert.ok(!first.includes('Git: Push'), 'no Push row when everything is pushed');
  assert.equal(await rows.first().locator('[data-slot="command-shortcut"]').innerText(), 'Git', 'a Git row says Git');
  assert.equal(await page.locator('[data-slot="right-panel-column"]').count(), 0, 'the side cards are closed at 1280');
  await box.fill('git: commit');
  await page.keyboard.press('Enter');
  const dlg = page.locator('[data-slot="git-commit"]');
  await dlg.waitFor({ timeout: 5000 });
  assert.equal(await page.locator('[data-slot="right-panel-column"]').count(), 1, 'the row opened the side cards');
  await dlg.locator('textarea').fill('From the list');
  await dlg.locator('[data-slot="git-commit-ok"]').click();
  await dlg.waitFor({ state: 'detached', timeout: 5000 });
  assert.equal((await page.evaluate(() => window.sent))[0].message, 'From the list', 'the commit the card sends');
  const after = await gitRows();
  assert.ok(after.includes('Git: Push') && !after.includes('Git: Commit…'), 'Push once a commit waits, no Commit with nothing changed: ' + JSON.stringify(after));
  await box.fill('git: push');
  await page.keyboard.press('Enter');
  await page.locator('[data-slot="git-push-ask"]').waitFor({ timeout: 5000 });
  assert.equal((await page.evaluate(() => window.sent))[1].action, 'push', 'the push asks first, as from the card');
  assert.deepEqual(errors, []);
});

test('/next: the waiting folder in the bell: new items need you, old ones wait, the review window saves and skips', { timeout: 60000 }, async (t) => {
  const server = http.createServer(async (req, res) => {
    let f = path.join(distDir, new URL(req.url, 'http://x').pathname);
    try { if ((await stat(f)).isDirectory()) f = path.join(f, 'index.html'); res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); res.end(await readFile(f)); } catch { res.writeHead(404); res.end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(({ LIST, HISTORY }) => {
    const ST = { root: '/w', branch: 'main', isDefault: true, defaultBranch: 'main', head: 'abc1234', remote: 'origin', upstream: 'origin/main', upRemote: 'origin', upBranch: 'main',
      ahead: 0, behind: 1, stamp: 's1', files: [] };
    let queue = [], wake = null;
    window.push = (...e) => { queue.push(...e); wake?.(); };
    let waits = [{ name: 'old.md', title: 'Pick a port', project: '', age: '2 d', hash: 'h0', content: 'Q1: which port?\nA.' }];
    window.setQueue = q => { waits = q; };
    window.answers = []; let refuse = 1;
    window.p9 = { waits: () => waits, mission: async (action, body) => {
      if (action === 'overview') return { status: 200, body: { waiting: '/w/_inbox', queue: waits } };
      if (action === 'answer') { window.answers.push(body); if (refuse-- > 0) return { status: 409, body: { error: 'changed' } }; waits = waits.filter(q => q.name !== body.name); return { status: 200, body: {} }; }
      return new Promise(() => {});
    }, chat: async (action, body) => {
      if (action === 'list') return { status: 200, body: { conversations: LIST, lists: {} } };
      if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: 'P9 · Event Horizon', folder: '/w' }] } };
      if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: 8 } };
      if (action === 'events' && body.only) return { status: 200, body: { events: HISTORY.filter(e => body.only.includes(e.conversation)), cursor: 8 } };
      if (action === 'events') {
        if (!queue.length) await new Promise(r => { wake = r; });
        const events = queue.splice(0);
        return { status: 200, body: { events, cursor: Math.max(body.after, ...events.map(e => e.cursor)) } };
      }
      if (action === 'gitStatus') return { status: 200, body: ST };
      if (action === 'macros') return { status: 200, body: { macros: [] } };
      if (action === 'macroRuns') return { status: 200, body: { runs: [] } };
      if (action === 'chatFolder') return { status: 200, body: { folder: '/w', branch: 'main', cursor: 8 } };
      if (action === 'gitAct') return { status: 409, body: { error: 'step-failed', step: 'pull', output: 'not possible to fast-forward' } };
      return new Promise(() => {});
    } };
  }, { LIST, HISTORY });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  const bell = page.locator('[data-slot="bell"]'), center = page.locator('[data-slot="notification-center"]'), win = page.locator('[data-slot="review-window"]');
  await page.locator('[data-slot="bell"][aria-label="Notification Center (1)"]').waitFor({ timeout: 15000 }); // there at the first read: quiet
  await page.evaluate(() => window.setQueue([{ name: 'old.md', title: 'Pick a port', project: '', age: '2 d', hash: 'h0', content: 'Q1: which port?\nA.' },
    { name: 'new.md', title: 'Ship it?', project: 'p9', age: '1 m', hash: 'h1', content: 'Q1: ship tonight?\nA.' }]));
  await bell.click();
  const rows = center.locator('[data-slot="center-waiting"]');
  await rows.nth(1).waitFor();
  assert.deepEqual(await rows.allInnerTexts(), ['1 item needs you\n_inbox/ · p9', '1 item in _inbox/\nwaiting'], 'new first, then the old count');
  assert.equal(await bell.getAttribute('aria-label'), 'Notification Center (2)');
  await rows.first().click();
  await win.waitFor();
  assert.match(await win.locator('h2').innerText(), /^2 of 2 · p9$/);
  assert.equal(await win.locator('[data-slot="review-file"]').innerText(), 'Q1: ship tonight?\nA.');
  if (!process.env.GITHUB_ACTIONS) { await page.waitForTimeout(800); console.log('P9_SHOT review ' + (await page.screenshot()).toString('base64')); }
  const toast = page.locator('[data-slot="toast"]');
  await win.locator('[data-slot="review-save"]').click();
  await toast.filter({ hasText: 'Write an answer first.' }).waitFor();
  await win.locator('[data-slot="review-answer"]').fill('yes\n  tonight');
  // An item arriving before the open one, on the reload after a refused save, does not move the window or lose the answer.
  await page.evaluate(() => window.setQueue([{ name: 'a.md', title: 'First?', project: '', age: '0 m', hash: 'ha', content: 'Q1: first?\nA.' }, ...window.p9.waits()]));
  await win.locator('[data-slot="review-save"]').click();
  await toast.filter({ hasText: '_inbox/new.md changed on disk since you opened it' }).waitFor();
  await win.locator('h2').filter({ hasText: /^3 of 3 · p9$/ }).waitFor();
  assert.equal(await win.locator('[data-slot="review-answer"]').inputValue(), 'yes\n  tonight');
  await win.locator('[data-slot="review-save"]').click();
  await toast.filter({ hasText: 'Answer saved to _inbox/new.md' }).waitFor();
  assert.deepEqual(await page.evaluate(() => window.answers.at(-1)), { name: 'new.md', hash: 'h1', answer: 'yes tonight' }, 'lines joined, as the old answer');
  await win.locator('h2').filter({ hasText: /^2 of 2$/ }).waitFor(); // it moves on to what is left
  await win.locator('[data-slot="review-skip"]').click();
  await win.waitFor({ state: 'detached' });
  await bell.click();
  await rows.filter({ hasText: '1 item in _inbox/' }).click();
  await win.locator('[data-slot="review-row"]').first().waitFor();
  assert.match(await win.locator('h2').innerText(), /^2 items need you$/);
  await win.getByRole('button', { name: 'Back' }).click();
  await center.waitFor();
  // Saving the last item ends the window; an item arriving later reaches only the bell.
  await page.evaluate(() => window.setQueue([{ name: 'z.md', title: 'Last?', project: '', age: '0 m', hash: 'hz', content: 'Q1: last?\nA.' }]));
  await page.keyboard.press('Escape');
  await center.waitFor({ state: 'detached' });
  await bell.click();
  await rows.filter({ hasText: '1 item needs you' }).click();
  await win.locator('h2').filter({ hasText: /^1 of 1$/ }).waitFor();
  await win.locator('[data-slot="review-answer"]').fill('done');
  await win.locator('[data-slot="review-save"]').click();
  await win.waitFor({ state: 'detached' });
  await page.evaluate(() => window.setQueue([{ name: 'y.md', title: 'Later', project: '', age: '0 m', hash: 'hy', content: 'Q1: later?\nA.' }]));
  await bell.click();
  await rows.filter({ hasText: '1 item needs you' }).waitFor();
  assert.equal(await win.count(), 0, 'the review window stays closed');
  assert.deepEqual(errors, []);
});

test('/next: the Settings window has the old six pages and General\'s rows; each saves through the bridge, and Your name reaches the waiting item', { timeout: 60000 }, async (t) => {
  const server = http.createServer(async (req, res) => {
    let f = path.join(distDir, new URL(req.url, 'http://x').pathname);
    try { if ((await stat(f)).isDirectory()) f = path.join(f, 'index.html'); res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); res.end(await readFile(f)); } catch { res.writeHead(404); res.end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(() => {
    let saved = { zoom: 1, closeOnSend: false, focus: { chat: true, dev: true, mission: true }, pet: {}, name: '', xfer: { fileMiB: 512, files: 20000, sendGiB: 4 }, nextChat: true };
    const waits = [{ name: 'new.md', title: 'Ship it?', project: 'p9', age: '1 m', hash: 'h1', content: 'Q1: ship tonight?\nA.' }];
    window.calls = []; window.release = null;
    window.p9 = {
      getSettings: async () => saved,
      // Slow, so two quick zoom clicks are both asked before the first save is back.
      setSettings: async s => { window.calls.push(['save', s]); await new Promise(r => setTimeout(r, 150)); saved = s; return s; },
      terminal: async (action, body) => { window.calls.push(['terminal', action, body]); return { status: 200, body: { show: body.show ?? true } }; },
      usage: async () => ({ status: 200, body: { limits: [], telemetryTab: true } }),
      telemetryTab: async show => { window.calls.push(['tab', show]); await new Promise(r => { window.release = r; }); return { status: 200, body: { show } }; },
      openLink: async url => { window.calls.push(['link', url]); return { opened: true }; },
      openDocs: async (...a) => { window.calls.push(['docs', ...a]); return { opened: true }; },
      nextChat: async on => { window.calls.push(['nextChat', on]); },
      mission: async action => action === 'overview' ? { status: 200, body: { waiting: '/w/_inbox', queue: waits } } : new Promise(() => {}),
      chat: async (action, body) => {
        if (action === 'list') return { status: 200, body: { conversations: [], lists: {} } };
        if (action === 'projects') return { status: 200, body: { projects: [] } };
        if (action === 'events' && body.only) return { status: 200, body: { events: [], cursor: 1 } };
        return new Promise(() => {});
      },
    };
  });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  await page.getByRole('button', { name: 'Settings', exact: true }).first().click();
  const win = page.locator('[data-slot="settings-window"]');
  await win.waitFor({ timeout: 15000 });
  assert.deepEqual(await win.getByRole('navigation', { name: 'Settings pages' }).getByRole('button').allInnerTexts(),
    ['General', 'Chat Focus', 'Dev Focus', 'Git', 'Mission Control', 'Remote Connect']);
  await win.locator('[data-slot="zoom-value"]').filter({ hasText: '100%' }).waitFor();
  if (!process.env.GITHUB_ACTIONS) { await page.waitForTimeout(800); console.log('P9_SHOT settings ' + (await page.screenshot()).toString('base64')); }
  // One size on every page, and the body scrolls only up and down with the shared pill, its bar beside the words.
  const body = win.locator('section[aria-label="General"]');
  assert.deepEqual(await body.evaluate(e => [e.scrollWidth <= e.clientWidth, e.classList.contains('next-scroll'), getComputedStyle(e).overflowX, getComputedStyle(e).scrollbarGutter]), [true, true, 'hidden', 'stable']);
  // Measured once the open animation is over (CI skips the screenshot wait, so it would catch the window mid-zoom).
  const size = async () => { await win.evaluate(e => Promise.allSettled(e.getAnimations({ subtree: true }).map(a => a.finished))); const b = await win.boundingBox(); return [Math.round(b.width), Math.round(b.height)]; };
  const general = await size();
  assert.ok(general[0] >= 880 && general[1] >= 660, 'bigger than before (672 wide, as tall as the page): ' + general);
  await win.getByRole('navigation', { name: 'Settings pages' }).getByRole('button', { name: 'Dev Focus' }).click();
  await win.getByText('Nothing to set here in this window.').waitFor();
  assert.deepEqual(await size(), general, 'a short page keeps the same size');
  await win.getByRole('navigation', { name: 'Settings pages' }).getByRole('button', { name: 'General' }).click();
  await win.locator('[data-slot="zoom-value"]').filter({ hasText: '100%' }).waitFor();
  const calls = () => page.evaluate(() => window.calls);
  // Two quick zoom steps: the second builds on the first, and each save sends the whole object (the New Chat switch too).
  await win.getByTitle('Zoom in').click(); await win.getByTitle('Zoom in').click();
  await win.locator('[data-slot="zoom-value"]').filter({ hasText: '120%' }).waitFor();
  const saves = (await calls()).filter(c => c[0] === 'save').map(c => c[1]);
  assert.deepEqual(saves.map(s => s.zoom), [1.1, 1.2]);
  assert.equal(saves[1].nextChat, true, 'the fields this window does not draw are sent back');
  await win.getByRole('button', { name: 'Reset' }).click();
  await win.locator('[data-slot="zoom-value"]').filter({ hasText: '100%' }).waitFor();
  // Your name: control characters out, trimmed, 40 at most, saved when the field is left. Leaving it by a Zoom click
  // sends the zoom save before the name save is back: it carries the new name, so neither undoes the other.
  await win.locator('[data-slot="settings-name"]').fill('  Sam\u0007 ');
  await win.getByTitle('Zoom in').click();
  await win.locator('[data-slot="zoom-value"]').filter({ hasText: '110%' }).waitFor();
  assert.deepEqual((await calls()).filter(c => c[0] === 'save').slice(-2).map(c => [c[1].name, c[1].zoom]), [['Sam', 1], ['Sam', 1.1]]);
  await win.getByRole('button', { name: 'Reset' }).click();
  await win.locator('[data-slot="zoom-value"]').filter({ hasText: '100%' }).waitFor();
  await win.getByRole('checkbox', { name: 'Show the shell\'s welcome message in terminals' }).click();
  await page.waitForFunction(() => window.calls.some(c => c[0] === 'terminal' && c[2].show === false));
  // The Usage tabs switch: off until the daemon answers (one change at a time).
  const tabs = win.getByRole('checkbox', { name: 'Show Tokens and Cost in Usage' });
  await tabs.click();
  await page.waitForFunction(() => window.release);
  assert.equal(await tabs.isDisabled(), true, 'one change at a time');
  await page.evaluate(() => window.release());
  await page.waitForFunction(() => { const b = document.querySelector('[role="checkbox"][aria-label="Show Tokens and Cost in Usage"]');
    return b && !b.hasAttribute('data-disabled') && b.getAttribute('aria-checked') === 'false'; });
  await win.getByRole('button', { name: 'P9 docs on GitHub' }).click();
  await win.getByRole('button', { name: 'Back to the old screen' }).click();
  await page.waitForFunction(() => window.calls.some(c => c[0] === 'nextChat'));
  const all = await calls();
  assert.deepEqual(all.find(c => c[0] === 'docs'), ['docs'], 'the desktop picks the docs address');
  assert.deepEqual(all.find(c => c[0] === 'nextChat'), ['nextChat', false]);
  await win.getByRole('button', { name: 'Dev Focus' }).click();
  await win.getByText('Nothing to set here in this window.').waitFor();
  await page.keyboard.press('Escape');
  await win.waitFor({ state: 'detached' });
  // Your name reaches the waiting folder's item, as the old "needs" label.
  await page.locator('[data-slot="bell"]').click();
  await page.locator('[data-slot="center-waiting"]').filter({ hasText: '1 item in _inbox/' }).click();
  await page.locator('[data-slot="review-row"]').click();
  await page.locator('[data-slot="review-window"]').getByText('needs Sam · 1 m').waitFor();
  assert.deepEqual(errors, []);
});

test('/next: pets are off by default; Settings → General → Pets turns them on in Claude and Codex chats and off again', { timeout: 60000 }, async (t) => {
  const server = http.createServer(async (req, res) => {
    let f = path.join(distDir, new URL(req.url, 'http://x').pathname);
    try { if ((await stat(f)).isDirectory()) f = path.join(f, 'index.html'); res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); res.end(await readFile(f)); } catch { res.writeHead(404); res.end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  const chunks = []; page.on('request', r => { if (r.url().endsWith('.js')) chunks.push(r.url()); });
  const list = [{ ...LIST[0] }, { id: B, provider: 'codex', title: 'Codex chat', folder: '/w', project: 'p1', created: T0, used: T0 + 4000, state: 'idle' }];
  await page.addInitScript(([list, history]) => {
    // A fresh install's pets: every focus off, the bundled System pet picked; Codex has its own.
    const look = codex => ({ on: false, size: 64, claude: null, codex, system: 'skipper', top: null, pane: null });
    let saved = { zoom: 1, closeOnSend: false, focus: { chat: true, dev: true, mission: true }, pet: { chat: look('boba'), dev: look(null), mission: look(null) }, name: '', xfer: { fileMiB: 512, files: 20000, sendGiB: 4 }, nextChat: true };
    window.calls = [];
    const pets = [{ name: 'skipper', displayName: 'Skipper' }, { name: 'boba', displayName: 'Boba' }];
    // An 8 x 9 sheet of 192 x 208 frames, one colour per pet.
    const sheet = async colour => { const c = new OffscreenCanvas(8 * 192, 9 * 208), g = c.getContext('2d'); g.fillStyle = colour; g.fillRect(0, 0, c.width, c.height); return URL.createObjectURL(await c.convertToBlob()); };
    window.p9 = {
      getSettings: async () => saved,
      setSettings: async s => { window.calls.push(['save', s]); saved = s; return s; },
      listPets: async () => ({ pets: [...pets], importable: 0 }),
      installPets: async cmd => { window.calls.push(['install', cmd]); pets.push({ name: 'pixel', displayName: 'Pixel' }); return { added: [{ name: 'pixel' }], refused: [] }; },
      loadPet: async name => { window.calls.push(['loadPet', name]); return { sprite: await sheet(name === 'boba' ? 'tan' : 'teal'), displayName: name }; },
      chat: async (action, body) => {
        if (action === 'list') return { status: 200, body: { conversations: list, lists: {} } };
        if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: 'P9', folder: '/w' }] } };
        if (action === 'agents') return { status: 200, body: { agents: [{ id: 'claude', name: 'Claude' }, { id: 'codex', name: 'Codex' }] } };
        if (action === 'events' && body.only) { const events = history.filter(e => body.only.includes(e.conversation)); return { status: 200, body: { events, cursor: 8 } }; }
        return new Promise(() => {});
      },
    };
  }, [list, HISTORY]);
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  const pet = page.locator('[data-slot="chat-main"] [data-slot="chat-pet"]');
  await page.locator('[data-slot="composer"]').first().waitFor();
  await page.getByText('Live commit is 4b33af2a.').waitFor();
  await page.waitForTimeout(500);
  assert.equal(await pet.count(), 0, 'no pet in a chat by default');
  assert.deepEqual((await page.evaluate(() => window.calls)).filter(c => c[0] === 'loadPet'), [], 'no sheet loaded at startup');
  assert.ok(!chunks.some(u => /\/pets[-.]/.test(u)), 'the pet chunk is not loaded at startup: ' + chunks.filter(u => /pets/.test(u)));
  // Turned on in Settings → General → Pets: Chat Focus's Show switch.
  await page.getByRole('button', { name: 'Settings', exact: true }).first().click();
  const win = page.locator('[data-slot="settings-window"]'), group = win.locator('[data-slot="settings-pets"]');
  await group.getByRole('figure', { name: 'Boba' }).waitFor({ timeout: 15000 });
  assert.equal(await group.getByRole('button', { name: 'Chat Focus' }).getAttribute('aria-pressed'), 'true');
  const show = group.getByRole('checkbox', { name: 'Show pets in Chat Focus' });
  assert.equal(await show.getAttribute('aria-checked'), 'false');
  assert.deepEqual(await Promise.all(['System pet', 'Codex pet'].map(n => group.getByRole('button', { name: n, exact: true }).getAttribute('data-value'))), ['skipper', 'boba']);
  // The Install button installs the pasted command, and the new pet joins the library.
  await group.getByRole('textbox', { name: 'Pet install command' }).fill('npx petdex@latest install pixel');
  await group.getByRole('button', { name: 'Install', exact: true }).click();
  await group.getByRole('figure', { name: 'Pixel' }).waitFor({ timeout: 5000 });
  assert.deepEqual((await page.evaluate(() => window.calls)).filter(c => c[0] === 'install'), [['install', 'npx petdex@latest install pixel']]);
  await show.scrollIntoViewIfNeeded();
  if (!process.env.GITHUB_ACTIONS) { await page.waitForTimeout(600); console.log('P9_SHOT pets-settings ' + (await page.screenshot()).toString('base64')); }
  await show.click();
  await page.waitForFunction(() => window.calls.some(c => c[0] === 'save' && c[1].pet.chat.on === true));
  const saved = (await page.evaluate(() => window.calls)).filter(c => c[0] === 'save').at(-1)[1];
  assert.deepEqual([saved.pet.chat.on, saved.pet.chat.codex, saved.pet.dev.on, saved.zoom], [true, 'boba', false, 1], 'one focus changes; the rest is sent back as it was');
  await page.keyboard.press('Escape');
  await win.waitFor({ state: 'detached' });
  // The Claude chat shows System's pet, beside its message box.
  await pet.waitFor({ timeout: 10000 });
  assert.equal(await pet.getAttribute('data-pet-name'), 'skipper');
  const [cv, box] = await Promise.all([pet.boundingBox(), page.locator('[data-slot="chat-main"] [data-slot="composer"]').boundingBox()]);
  assert.ok(cv.width > 0 && cv.height === 64 && cv.y < box.y + box.height, 'drawn at its size, by the message box: ' + JSON.stringify([cv, box]));
  if (!process.env.GITHUB_ACTIONS) { await page.waitForTimeout(400); console.log('P9_SHOT pets-claude-chat ' + (await page.screenshot()).toString('base64')); }
  // The Codex chat shows Codex's own pet.
  await page.locator('[data-slot="sidebar-thread-card"]').filter({ hasText: 'Codex chat' }).click();
  await page.waitForFunction(() => document.querySelector('[data-slot="chat-main"] [data-slot="chat-pet"]')?.dataset.petName === 'boba');
  if (!process.env.GITHUB_ACTIONS) { await page.waitForTimeout(400); console.log('P9_SHOT pets-codex-chat ' + (await page.screenshot()).toString('base64')); }
  // Turned off again: the pet is gone.
  await page.getByRole('button', { name: 'Settings', exact: true }).first().click();
  await show.click();
  await page.waitForFunction(() => window.calls.filter(c => c[0] === 'save').at(-1)[1].pet.chat.on === false);
  await page.keyboard.press('Escape');
  await win.waitFor({ state: 'detached' });
  await pet.waitFor({ state: 'detached' });
  assert.deepEqual(errors, []);
});

test('/next: Settings → General has the Maintenance group: Updates and Nightly through the updater, the fixes with the old toasts', { timeout: 60000 }, async (t) => {
  const server = http.createServer(async (req, res) => {
    let f = path.join(distDir, new URL(req.url, 'http://x').pathname);
    try { if ((await stat(f)).isDirectory()) f = path.join(f, 'index.html'); res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); res.end(await readFile(f)); } catch { res.writeHead(404); res.end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  // updater: this window's updater is on; source: a source checkout (Rebuild shows).
  const open = async ({ updater, source }) => {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    const errors = []; page.on('pageerror', e => errors.push(e.message));
    await page.addInitScript(({ updater, source }) => {
      window.calls = []; window.release = null;
      let u = { state: 'idle', current: '0.1.9', nightly: false };
      window.p9 = {
        source, version: '0.1.9',
        getSettings: async () => ({ zoom: 1, closeOnSend: false, focus: { chat: true, dev: true, mission: true }, pet: {}, name: '', xfer: { fileMiB: 512, files: 20000, sendGiB: 4 }, nextChat: true }),
        setSettings: async s => s,
        terminal: async () => ({ status: 200, body: { show: true } }),
        usage: async () => ({ status: 200, body: { limits: [], telemetryTab: true } }),
        openUpdates: async () => { window.calls.push(['openUpdates']); return { opened: true }; },
        restartService: async () => { window.calls.push(['restart']); return { restarted: true }; },
        repairService: async () => { window.calls.push(['repair']); return { error: 'dev-task-missing' }; },
        rebuild: async () => { window.calls.push(['rebuild']); await new Promise(r => { window.release = r; }); return { error: 'build-failed', detail: 'pnpm build exited 1' }; },
        mission: async () => new Promise(() => {}),
        chat: async (action, body) => {
          if (action === 'list') return { status: 200, body: { conversations: [], lists: {} } };
          if (action === 'projects') return { status: 200, body: { projects: [] } };
          if (action === 'events' && body.only) return { status: 200, body: { events: [], cursor: 1 } };
          return new Promise(() => {});
        },
      };
      // A check runs, and the next read finds a downloaded release.
      if (updater) window.p9.updates = async a => {
        window.calls.push(['updates', a ?? null]);
        if (a?.check) u = { ...u, state: 'checking' };
        else if (a?.nightly !== undefined) u = { ...u, nightly: a.nightly };
        else if (a?.install) return u;
        else if (u.state === 'checking') u = { ...u, state: 'ready', available: '0.2.0' };
        return u;
      };
    }, { updater, source });
    await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
    await page.getByRole('button', { name: 'Settings', exact: true }).first().click();
    const win = page.locator('[data-slot="settings-maintenance"]');
    await win.waitFor({ timeout: 15000 });
    return { page, win, errors, calls: () => page.evaluate(() => window.calls) };
  };
  const { page, win, errors, calls } = await open({ updater: true, source: true });
  const toast = page.locator('[data-slot="toast"]');
  await win.getByText('You have P9 0.1.9. You have the newest P9.').waitFor();
  if (!process.env.GITHUB_ACTIONS) { await win.scrollIntoViewIfNeeded(); await page.waitForTimeout(800); console.log('P9_SHOT maintenance ' + (await page.screenshot()).toString('base64')); }
  assert.deepEqual(await win.getByRole('button').allInnerTexts(), ['Check now', 'Reload', 'Restart', 'Repair', 'Rebuild'], 'no Refresh Mission: /next has no Mission');
  // Check now: checking (the button off), then the 2 s re-read finds the download, and Restart to update installs it.
  await win.getByRole('button', { name: 'Check now' }).click();
  await win.getByText('Checking for a newer P9…').waitFor();
  assert.equal(await win.getByRole('button', { name: 'Check now' }).isDisabled(), true);
  await win.getByRole('button', { name: 'Restart to update' }).click({ timeout: 5000 });
  await win.getByText('P9 0.2.0 is downloaded.', { exact: false }).waitFor();
  await page.waitForFunction(() => window.calls.some(c => c[0] === 'updates' && c[1]?.install));
  const nightly = win.getByRole('checkbox', { name: 'Nightly builds' });
  await nightly.click();
  await page.waitForFunction(() => window.calls.some(c => c[0] === 'updates' && c[1]?.nightly === true));
  await page.waitForFunction(() => document.querySelector('[role="checkbox"][aria-label="Nightly builds"]')?.getAttribute('aria-checked') === 'true');
  // Restart: the old words. Repair: a dev window's missing task, as cause and fix.
  await win.getByRole('button', { name: 'Restart', exact: true }).click();
  await toast.filter({ hasText: 'P9 restarted.' }).waitFor();
  await win.getByRole('button', { name: 'Repair', exact: true }).click();
  await toast.filter({ hasText: 'This window runs on a second (dev) P9' }).waitFor();
  // Rebuild: Rebuilding… while the build runs, then the failure with its detail. Clicked as an element, not a point: the
  // Restart and Repair toasts can still sit over the window's bottom-right corner on a loaded run.
  await win.getByRole('button', { name: 'Rebuild', exact: true }).dispatchEvent('click');
  await win.getByRole('button', { name: 'Rebuilding…' }).waitFor();
  assert.equal(await win.getByRole('button', { name: 'Rebuilding…' }).isDisabled(), true);
  await page.evaluate(() => window.release());
  await toast.filter({ hasText: 'Could not rebuild P9 (build-failed: pnpm build exited 1)' }).waitFor();
  await win.getByRole('button', { name: 'Rebuild', exact: true }).waitFor();
  // Reload loads the page again.
  await Promise.all([page.waitForEvent('load'), win.getByRole('button', { name: 'Reload', exact: true }).click()]);
  assert.deepEqual(errors, []);
  // No updater, not a source checkout: the off line says how to update, Check now opens the releases page, no Nightly or Rebuild.
  const off = await open({ updater: false, source: false });
  await off.win.getByText("Automatic updates are off. Check now opens GitHub's newest release in your browser", { exact: false }).waitFor();
  assert.deepEqual(await off.win.getByRole('button').allInnerTexts(), ['Check now', 'Reload', 'Restart', 'Repair']);
  assert.equal(await off.win.getByRole('checkbox', { name: 'Nightly builds' }).count(), 0);
  await off.win.getByRole('button', { name: 'Check now' }).click();
  await off.page.waitForFunction(() => window.calls.some(c => c[0] === 'openUpdates'));
  assert.deepEqual(off.errors, []);
});

test('/next: Settings → General has the Security settings: the lock and File protection through the daemon, Unrestricted mode as one change', { timeout: 60000 }, async (t) => {
  const server = http.createServer(async (req, res) => {
    let f = path.join(distDir, new URL(req.url, 'http://x').pathname);
    try { if ((await stat(f)).isDirectory()) f = path.join(f, 'index.html'); res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); res.end(await readFile(f)); } catch { res.writeHead(404); res.end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(() => {
    window.calls = []; window.refuse = false;
    let lock = false, prot = true;
    const agents = [{ id: 'claude', name: 'Claude', first: 'Ask', modes: [{ name: 'Ask', tier: 1 }, { name: 'Wide open', tier: 4 }] }];
    window.p9 = {
      version: '0.1.9',
      getSettings: async () => ({ zoom: 1, closeOnSend: false, focus: { chat: true, dev: true, mission: true }, pet: {}, name: '', xfer: { fileMiB: 512, files: 20000, sendGiB: 4 }, nextChat: true }),
      setSettings: async s => s,
      openLink: async () => ({ opened: true }),
      mission: async () => new Promise(() => {}),
      // A write answers the setting as it now is, with its rev; window.refuse makes File protection refuse.
      fileProtection: async (...a) => {
        if (!a.length) return { status: 200, body: { on: prot } };
        window.calls.push(['protect', ...a]);
        if (window.refuse) return { status: 403, body: { error: 'refused' } };
        prot = a[0]; return { status: 200, body: { on: prot, rev: 'p' + window.calls.length } };
      },
      chat: async (action, body) => {
        if (action === 'list') return { status: 200, body: { conversations: [], lists: {} } };
        if (action === 'projects') return { status: 200, body: { projects: [] } };
        if (action === 'agents') return { status: 200, body: { agents } };
        if (action === 'lock') return { status: 200, body: { on: lock } };
        if (action === 'setLock') { window.calls.push(['lock', body]); lock = body.on; return { status: 200, body: { on: lock, rev: 'l' + window.calls.length } }; }
        if (action === 'events' && body.only) return { status: 200, body: { events: [], cursor: 1 } };
        return new Promise(() => {});
      },
    };
  });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  await page.getByRole('button', { name: 'Settings', exact: true }).first().click();
  const win = page.locator('[data-slot="settings-security"]');
  await win.waitFor({ timeout: 15000 });
  const box = name => win.getByRole('checkbox', { name, exact: true });
  const state = name => page.evaluate(n => { const b = document.querySelector(`[data-slot="settings-security"] [role="checkbox"][aria-label="${n}"]`);
    return b && (b.hasAttribute('data-disabled') ? 'off-limits' : b.getAttribute('aria-checked')); }, name);
  const settled = (name, want) => page.waitForFunction(([n, w]) => { const b = document.querySelector(`[data-slot="settings-security"] [role="checkbox"][aria-label="${n}"]`);
    return b && !b.hasAttribute('data-disabled') && b.getAttribute('aria-checked') === w; }, [name, want]);
  const [LOCK, PROT, WARN, LINKS, FREE] = ['Agent lock', 'File protection', 'Warn before Full access and Bypass permissions', 'Ask before opening agent links', 'Unrestricted mode'];
  // Read from the daemon: the lock off, protection on; the device's warnings and link question on; Unrestricted off.
  await settled(LOCK, 'false'); await settled(PROT, 'true'); await settled(LINKS, 'true');
  // Unrestricted and the warnings wait for the agents' modes, then open.
  await settled(WARN, 'true'); await settled(FREE, 'false');
  if (!process.env.GITHUB_ACTIONS) { await win.scrollIntoViewIfNeeded(); await page.waitForTimeout(800); console.log('P9_SHOT security ' + (await page.screenshot()).toString('base64')); }
  // One switch: the lock goes to the daemon and shows its answer.
  await box(LOCK).click();
  await settled(LOCK, 'true');
  await box(LOCK).click();
  await settled(LOCK, 'false');
  // Unrestricted on: File protection off (the lock is already off), then the device's part: no warnings, new chats loosest.
  await box(FREE).click();
  await settled(FREE, 'true');
  assert.deepEqual([await state(PROT), await state(WARN)], ['false', 'false']);
  await win.getByText('Off: the editor, here and on your phone, can open and change any file, including secrets and .git.').waitFor();
  assert.equal(await page.evaluate(() => localStorage.getItem('p9-mode-default:claude')), 'Wide open');
  // Off puts the defaults back, the link question too.
  await box(LINKS).click();
  await settled(LINKS, 'false');
  await box(FREE).click();
  await settled(FREE, 'false');
  assert.deepEqual([await state(PROT), await state(WARN), await state(LINKS), await state(LOCK)], ['true', 'true', 'true', 'false'], 'the lock stays off');
  assert.equal(await page.evaluate(() => localStorage.getItem('p9-mode-default:claude')), null);
  // A refusal changes nothing and says why.
  await page.evaluate(() => { window.refuse = true; });
  await box(FREE).click();
  await page.locator('[data-slot="toast"]').filter({ hasText: 'Unrestricted mode: Not changed: refused.' }).waitFor();
  await settled(FREE, 'false');
  assert.deepEqual(await page.evaluate(() => window.calls), [['lock', { on: true }], ['lock', { on: false }], ['protect', false], ['protect', true], ['protect', false]]);
  assert.deepEqual(errors, []);
});

test('/next: Settings → Git sets who writes a commit message and how, through the daemon', { timeout: 60000 }, async (t) => {
  const server = http.createServer(async (req, res) => {
    let f = path.join(distDir, new URL(req.url, 'http://x').pathname);
    try { if ((await stat(f)).isDirectory()) f = path.join(f, 'index.html'); res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); res.end(await readFile(f)); } catch { res.writeHead(404); res.end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(() => {
    window.calls = []; window.refuse = false;
    let set = { provider: null, model: null, effort: null, style: '' };
    const agents = [{ id: 'claude', name: 'Claude', first: 'Ask', modes: [{ name: 'Ask', tier: 1 }] }, { id: 'codex', name: 'Codex', first: 'Ask', modes: [{ name: 'Ask', tier: 1 }] }];
    const lists = { claude: { state: 'ok', at: 1, model: { current: 'deep', options: [{ value: 'deep', name: 'Deep' }, { value: 'quick', name: 'Quick' }] },
      pickers: [{ id: 'effort', name: 'Effort', category: 'thought_level', options: [{ value: 'high', name: 'High' }, { value: 'low', name: 'Low' }] }] } };
    window.p9 = {
      version: '0.1.9',
      getSettings: async () => ({ zoom: 1, closeOnSend: false, focus: { chat: true, dev: true, mission: true }, pet: {}, name: '', xfer: { fileMiB: 512, files: 20000, sendGiB: 4 }, nextChat: true }),
      setSettings: async s => s,
      mission: async () => new Promise(() => {}),
      chat: async (action, body) => {
        if (action === 'list') return { status: 200, body: { conversations: [], lists } };
        if (action === 'projects') return { status: 200, body: { projects: [] } };
        if (action === 'agents') return { status: 200, body: { agents } };
        if (action === 'profiles') return { status: 200, body: { profiles: [{ id: 'cloud', name: 'Cloud', models: ['m1', 'm2'] }] } };
        if (action === 'gitWriter') {
          if (!Object.keys(body).length) return { status: 200, body: set };
          window.calls.push(body);
          if (window.refuse) return { status: 400, body: { error: 'request-refused' } };
          set = body; return { status: 200, body: set };
        }
        if (action === 'events' && body.only) return { status: 200, body: { events: [], cursor: 1 } };
        return new Promise(() => {});
      },
    };
  });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  await page.waitForFunction(() => document.querySelector('[data-slot="sidebar-footer"]'));
  await page.waitForTimeout(500);
  await page.getByRole('button', { name: 'Settings', exact: true }).first().click();
  await page.locator('[data-slot="settings-window"] nav').getByRole('button', { name: 'Git', exact: true }).click();
  const g = page.locator('[data-slot="settings-git"]');
  await g.waitFor({ timeout: 15000 });
  const pick = name => g.getByRole('button', { name, exact: true });
  const settled = (name, want) => page.waitForFunction(([n, w]) => { const b = document.querySelector(`[data-slot="settings-git"] button[aria-label="${n}"]`);
    return b && !b.disabled && b.dataset.value === w; }, [name, want]);
  const options = async name => { await page.getByRole('menu').waitFor({ state: 'detached' }); await pick(name).click(); await page.getByRole('menuitemradio').first().waitFor(); const all = await page.getByRole('menuitemradio').allTextContents(); await page.keyboard.press('Escape'); await page.getByRole('menu').waitFor({ state: 'detached' }); return all; };
  const choose = async (name, item) => { await page.getByRole('menu').waitFor({ state: 'detached' }); await pick(name).click(); await page.getByRole('menuitemradio', { name: item, exact: true }).click(); };
  // Read from the daemon: the chat's own agent, no model or effort to pick.
  await settled('Git writer agent', '');
  await g.getByText('The chat\'s own agent: the agent, model and effort the chat is on.').waitFor();
  assert.deepEqual(await options('Git writer agent'), ['The chat\'s own agent', 'Claude', 'Codex', 'Cloud']);
  assert.equal(await pick('Git writer model').count(), 0, 'no model until a provider is picked');
  // A provider: its models and efforts as its chats reported them, none set; the note names it.
  await choose('Git writer agent', 'Claude'); await settled('Git writer model', '');
  await g.getByText('Claude, for every chat\'s Write it.').waitFor();
  assert.deepEqual(await options('Git writer model'), ['Not set', 'Deep', 'Quick']);
  assert.deepEqual(await options('Git writer effort'), ['Not set', 'High', 'Low']);
  await choose('Git writer model', 'Quick'); await settled('Git writer model', 'quick');
  await choose('Git writer effort', 'Low'); await settled('Git writer effort', 'low');
  // A profile starts on its first model; Codex has reported none, so it says to start a Codex chat first.
  await choose('Git writer agent', 'Cloud'); await settled('Git writer model', 'm1');
  await choose('Git writer agent', 'Codex'); await settled('Git writer agent', 'codex');
  await g.getByText('Start one Codex chat first: its models and efforts are listed here after that.').waitFor();
  // The style is saved on leaving the box.
  const box = g.getByRole('textbox', { name: 'How to write it' });
  await box.fill('Conventional commits'); await box.blur();
  await page.waitForFunction(() => window.calls.length === 6);
  if (!process.env.GITHUB_ACTIONS) { await page.waitForTimeout(500); console.log('P9_SHOT settings-git ' + (await page.screenshot()).toString('base64')); }
  // A refusal keeps what P9 has, keeps the words typed and says so; back to the chat's own agent clears model and effort.
  await page.evaluate(() => { window.refuse = true; });
  await box.fill('Something else'); await box.blur();
  await g.getByText('Not saved: P9 did not take it. Try again in a moment.').waitFor();
  assert.equal(await box.inputValue(), 'Something else');
  await page.evaluate(() => { window.refuse = false; });
  await choose('Git writer agent', 'The chat\'s own agent'); await settled('Git writer agent', '');
  assert.equal(await g.getByText('Not saved: P9 did not take it. Try again in a moment.').count(), 0);
  assert.deepEqual(await page.evaluate(() => window.calls), [
    { provider: 'claude', model: null, effort: null, style: '' },
    { provider: 'claude', model: 'quick', effort: null, style: '' },
    { provider: 'claude', model: 'quick', effort: 'low', style: '' },
    { provider: 'profile:cloud', model: 'm1', effort: null, style: '' },
    { provider: 'codex', model: null, effort: null, style: '' },
    { provider: 'codex', model: null, effort: null, style: 'Conventional commits' },
    { provider: 'codex', model: null, effort: null, style: 'Something else' },
    { provider: null, model: null, effort: null, style: 'Conventional commits' },
  ]);
  assert.deepEqual(errors, []);
});

// The old screen's Remote group (settings-view.mjs serverRow, openOnRow) on /next's Remote Connect page.
test('/next: Settings → Remote Connect lists the remotes with Connect, Remove, the keep pick and Offer a P9 key again; Add remote, Open P9 on and Use this computer', { timeout: 60000 }, async (t) => {
  const server = http.createServer(async (req, res) => {
    let f = path.join(distDir, new URL(req.url, 'http://x').pathname);
    try { if ((await stat(f)).isDirectory()) f = path.join(f, 'index.html'); res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); res.end(await readFile(f)); } catch { res.writeHead(404); res.end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const errors = [];
  // host: the remote this window works on (null: this computer), as main's p9:server answers with no args.
  const open = async host => {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    page.on('pageerror', e => errors.push(e.message));
    await page.addInitScript(host => {
      window.calls = []; window.refuse = false;
      let info = { host, last: 'box', connected: true, error: null, hosts: ['devbox'], remotes: ['box'], keep: { box: true }, noKey: ['box'], openOn: null };
      const keep = (name, answer) => async (...a) => { window.calls.push([name, ...a]); return answer(...a); };
      window.p9 = {
        version: '0.1.9',
        getSettings: async () => ({ zoom: 1, focus: { chat: true, dev: true, mission: true }, pet: {}, name: '', xfer: { fileMiB: 512, files: 20000, sendGiB: 4 }, nextChat: true }),
        setSettings: async s => s,
        xferPlan: async () => ({}),
        server: keep('server', (...a) => a.length ? { ok: true } : info),
        remotes: keep('remotes', (action, h) => {
          if (window.refuse) throw new Error('refused');
          if (action === 'open-on') { info = { ...info, openOn: h }; return { remotes: info.remotes, openOn: h }; }
          info = { ...info, remotes: action === 'add' ? [...info.remotes, h] : info.remotes.filter(x => x !== h) };
          return { remotes: info.remotes };
        }),
        remoteKeepSetting: keep('remoteKeepSetting', (h, c) => { const k = { ...info.keep }; if (c === null) delete k[h]; else k[h] = c; info = { ...info, keep: k }; return { keep: k }; }),
        sshKeySetting: keep('sshKeySetting', h => { info = { ...info, noKey: info.noKey.filter(x => x !== h) }; return { noKey: info.noKey }; }),
        mission: async () => new Promise(() => {}),
        chat: async (action, body) => {
          if (action === 'list') return { status: 200, body: { conversations: [], lists: {} } };
          if (action === 'projects') return { status: 200, body: { projects: [] } };
          if (action === 'agents') return { status: 200, body: { agents: [] } };
          if (action === 'profiles') return { status: 200, body: { profiles: [] } };
          if (action === 'events' && body.only) return { status: 200, body: { events: [], cursor: 1 } };
          return new Promise(() => {});
        },
      };
    }, host);
    await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
    await page.waitForFunction(() => document.querySelector('[data-slot="sidebar-footer"]'));
    await page.waitForTimeout(500);
    await page.getByRole('button', { name: 'Settings', exact: true }).first().click();
    await page.locator('[data-slot="settings-window"] nav').getByRole('button', { name: 'Remote Connect', exact: true }).click();
    const g = page.locator('[data-slot="settings-remote"]');
    await g.waitFor({ timeout: 15000 });
    return { page, g };
  };
  const { page, g } = await open(null);
  const calls = () => page.evaluate(() => window.calls.filter(c => !(c[0] === 'server' && c.length === 1)));
  const settled = (name, want) => page.waitForFunction(([n, w]) => document.querySelector(`[data-slot="settings-remote"] button[aria-label="${n}"]`)?.dataset.value === w, [name, want]);
  const choose = async (name, item) => { await page.getByRole('menu').waitFor({ state: 'detached' }); await g.getByRole('button', { name, exact: true }).click(); await page.getByRole('menuitemradio', { name: item, exact: true }).click(); };
  // On this computer: the added remote first, then ~/.ssh/config's; only the added one can be removed; no Use this computer.
  await g.getByText('This window works on this computer. Connect to a remote to work on its P9 over ssh.').waitFor();
  await g.getByText('Added here', { exact: true }).waitFor(); await g.getByText('From ~/.ssh/config', { exact: true }).waitFor();
  assert.equal(await g.getByRole('button', { name: 'Remove box' }).count(), 1);
  assert.equal(await g.getByRole('button', { name: 'Remove devbox' }).count(), 0);
  assert.equal(await g.getByRole('button', { name: 'Use this computer' }).count(), 0);
  await page.locator('[data-slot="settings-send-files"]').waitFor(); // Send files stays below it
  // The keep pick: what P9 on the remote does when you disconnect.
  await settled('P9 on box when you disconnect', 'keep');
  await choose('P9 on box when you disconnect', 'Temporary'); await settled('P9 on box when you disconnect', 'stop');
  await choose('P9 on box when you disconnect', 'Ask'); await settled('P9 on box when you disconnect', '');
  // Offer a P9 key again, only for a remote that said Don't ask again; it goes once main takes it.
  await g.getByRole('button', { name: 'Offer a P9 key again' }).click();
  await g.getByRole('button', { name: 'Offer a P9 key again' }).waitFor({ state: 'detached' });
  // Open P9 on: where it was last until picked; a refusal says so and keeps what main has.
  await settled('Open P9 on', 'last');
  await choose('Open P9 on', 'box'); await settled('Open P9 on', 'box');
  await page.evaluate(() => { window.refuse = true; });
  await choose('Open P9 on', 'This computer');
  await g.getByRole('alert').filter({ hasText: 'Not saved. P9 will open where it did before.' }).waitFor();
  await settled('Open P9 on', 'box');
  await page.evaluate(() => { window.refuse = false; });
  // Add remote: the old screen's rule first (nothing sent), then a good name is added and the box empties.
  const name = g.getByLabel('Remote to add');
  await name.fill('bad name!'); await g.getByRole('button', { name: 'Add remote' }).click();
  await g.getByRole('alert').filter({ hasText: 'A remote is a Host name from ~/.ssh/config or user@address' }).waitFor();
  await name.fill('  me@10.0.0.2 '); await g.getByRole('button', { name: 'Add remote' }).click();
  await g.getByRole('button', { name: 'Remove me@10.0.0.2' }).waitFor();
  assert.equal(await name.inputValue(), '');
  assert.equal(await g.getByRole('alert').count(), 0, 'a save clears the last refusal');
  if (!process.env.GITHUB_ACTIONS) { await g.scrollIntoViewIfNeeded(); await page.waitForTimeout(400); console.log('P9_SHOT settings-remote ' + (await page.screenshot()).toString('base64')); }
  await g.getByRole('button', { name: 'Remove box' }).click();
  await g.getByText('Added here', { exact: true }).waitFor(); // only me@10.0.0.2 is still added here
  await g.getByRole('button', { name: 'Remove box' }).waitFor({ state: 'detached' });
  await g.getByRole('button', { name: 'Connect to devbox' }).click();
  assert.deepEqual(await calls(), [
    ['remoteKeepSetting', 'box', false], ['remoteKeepSetting', 'box', null], ['sshKeySetting', 'box'], ['remotes', 'open-on', 'box'], ['remotes', 'open-on', ''],
    ['remotes', 'add', 'me@10.0.0.2'], ['remotes', 'remove', 'box'], ['server', 'devbox'],
  ]);
  // On a remote: that row says Connected instead of Connect, it cannot be removed, and Use this computer goes back.
  const on = await open('box');
  await on.g.getByText('This window works on box. Chats there keep running when you switch or quit.').waitFor();
  await on.g.getByText('Connected', { exact: true }).waitFor();
  assert.equal(await on.g.getByRole('button', { name: 'Connect to box' }).count(), 0);
  assert.equal(await on.g.getByRole('button', { name: 'Remove box' }).count(), 0);
  await on.g.getByRole('button', { name: 'Use this computer' }).click();
  assert.deepEqual(await on.page.evaluate(() => window.calls.at(-1)), ['server', null]);
  assert.deepEqual(errors, []);
});

// The Workspace card's machine line: this computer by its hostname (main's p9:server self), a remote by its host, each by
// the name chosen in Settings → Remote Connect; a click opens the old screen's server menu (controller.mjs renderServerMenu).
test('/next: the Workspace card names the machine from its hostname, a name set in Remote Connect shows after a reload, and the line opens the server menu, solid and inside the card', { timeout: 60000 }, async (t) => {
  const server = http.createServer(async (req, res) => {
    let f = path.join(distDir, new URL(req.url, 'http://x').pathname);
    try { if ((await stat(f)).isDirectory()) f = path.join(f, 'index.html'); res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); res.end(await readFile(f)); } catch { res.writeHead(404); res.end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const errors = [];
  // host: the remote this window works on (null: this computer). The names live in localStorage, as main keeps them over a reload.
  const open = async (host, context) => {
    const page = await context.newPage();
    page.on('pageerror', e => errors.push(e.message));
    await page.addInitScript(host => {
      window.calls = [];
      const names = () => JSON.parse(localStorage.getItem('test-names') || '{}');
      const keep = (name, answer) => async (...a) => { window.calls.push([name, ...a]); return answer(...a); };
      window.up = !host; // the remote's connection: still connecting when the page first reads it
      window.p9 = {
        version: '0.1.9',
        getSettings: async () => ({ zoom: 1, focus: { chat: true, dev: true, mission: true }, pet: {}, name: '', nextChat: true }),
        setSettings: async s => s,
        server: keep('server', (...a) => a.length ? { ok: true } : { host, last: null, connected: window.up, error: null, hosts: ['devbox', 'constructor'], remotes: ['box'], keep: {}, noKey: [], openOn: null, self: 'stub-host', names: names() }),
        serverOff: keep('serverOff', () => ({ ok: true })),
        remotes: keep('remotes', (action, h, v) => {
          if (action !== 'name') return { remotes: ['box'] };
          const n = names(); if (v) n[h] = v; else delete n[h];
          localStorage.setItem('test-names', JSON.stringify(n));
          return { names: n };
        }),
        mission: async () => new Promise(() => {}),
        chat: async (action, body) => {
          if (action === 'list') return { status: 200, body: { conversations: [], lists: {} } };
          if (action === 'projects') return { status: 200, body: { projects: [] } };
          if (action === 'agents') return { status: 200, body: { agents: [] } };
          if (action === 'profiles') return { status: 200, body: { profiles: [] } };
          if (action === 'events' && body.only) return { status: 200, body: { events: [], cursor: 1 } };
          return new Promise(() => {});
        },
      };
    }, host);
    await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
    return page;
  };
  const line = page => page.locator('[data-slot="workspace-panel"] [data-slot="workspace-server"]');
  const shot = async (page, name) => { if (!process.env.GITHUB_ACTIONS) { await page.waitForTimeout(300); console.log('P9_SHOT ' + name + ' ' + (await page.screenshot()).toString('base64')); } };
  // This computer, by the hostname main reads from the system; never the sample store's label.
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  let page = await open(null, context);
  await line(page).filter({ hasText: 'This computer (stub-host)' }).waitFor({ timeout: 15000 });
  assert.equal(await page.getByText('home-server').count(), 0);
  // The line opens the server menu: this computer in use, the remotes to connect to, Add a machine; no Disconnect here.
  await line(page).click();
  const menu = page.getByRole('menu');
  await menu.getByRole('menuitem', { name: 'This computer (stub-host)' }).waitFor();
  await page.evaluate(() => Promise.allSettled(document.getAnimations().map((x) => x.finished)));
  await shot(page, 'server-menu-local');
  // Solid, so the card's buttons do not show through it, and inside the window and the card at the right edge.
  const box = await page.locator('[data-slot="dropdown-menu-content"]').evaluate((el) => {
    const bg = getComputedStyle(el).backgroundColor, r = el.getBoundingClientRect();
    const alpha = /\/\s*([\d.]+)%?\s*\)$/.exec(bg)?.[1] ?? /^rgba\(.*,\s*([\d.]+)\)$/.exec(bg)?.[1] ?? '1';
    return { bg, alpha: Number(alpha), right: r.right, width: innerWidth, card: document.querySelector('[data-slot="workspace-panel"]').getBoundingClientRect().right };
  });
  assert.equal(box.alpha, 1, 'menu background ' + box.bg);
  assert.ok(box.right <= box.width && box.right <= box.card, JSON.stringify(box));
  assert.deepEqual(await menu.getByRole('menuitem').allInnerTexts(), ['This computer (stub-host)\nIn use', 'box', 'devbox', 'constructor', 'Add a machine…'], 'a host named as an object key is still its own name');
  await menu.getByRole('menuitem', { name: 'devbox' }).click();
  assert.deepEqual(await page.evaluate(() => window.calls.filter(c => c.length > 1)), [['server', 'devbox']]);
  // Settings → Remote Connect: a name for this computer and one for box; after a reload the card and the menu use them.
  await page.getByRole('button', { name: 'Settings', exact: true }).first().click();
  await page.locator('[data-slot="settings-window"] nav').getByRole('button', { name: 'Remote Connect', exact: true }).click();
  const g = page.locator('[data-slot="settings-remote"]');
  await g.getByLabel('Name for this computer').fill('Desk');
  await g.getByLabel('Name for this computer').press('Enter');
  await g.getByLabel('Name for box').fill('Garage server');
  await g.getByLabel('Name for box').press('Tab');
  await g.getByText('Garage server', { exact: true }).waitFor();
  await line(page).filter({ hasText: 'This computer (Desk)' }).waitFor(); // the card follows at once, too
  await shot(page, 'settings-names');
  page = await open('box', context);
  await line(page).filter({ hasText: 'Garage server' }).waitFor({ timeout: 15000 });
  // Read while still connecting: the dot is off until the remote comes up, then on without opening the menu.
  const dot = page.locator('[data-slot="workspace-panel"] .rounded-full').first();
  assert.equal(await dot.evaluate(el => el.classList.contains('bg-success')), false);
  await page.evaluate(() => { window.up = true; dispatchEvent(new Event('p9:remote-up')); });
  await page.waitForFunction(() => document.querySelector('[data-slot="workspace-panel"] .rounded-full')?.classList.contains('bg-success'), null, { timeout: 5000 });
  await shot(page, 'card-remote');
  // On a remote: its row is in use, This computer goes back, and Disconnect turns P9 there off.
  await line(page).click();
  await page.getByRole('menu').getByRole('menuitem', { name: 'Disconnect and turn off P9 on Garage server' }).waitFor();
  await shot(page, 'server-menu-remote');
  assert.deepEqual(await page.getByRole('menu').getByRole('menuitem').allInnerTexts(),
    ['This computer (Desk)', 'Garage server\nIn use', 'devbox', 'constructor', 'Disconnect and turn off P9 on Garage server', 'Add a machine…']);
  await page.getByRole('menu').getByRole('menuitem', { name: 'This computer (Desk)' }).click();
  await line(page).click();
  await page.getByRole('menu').getByRole('menuitem', { name: 'Disconnect and turn off P9 on Garage server' }).click();
  assert.deepEqual(await page.evaluate(() => window.calls.filter(c => c.length > 1 || c[0] === 'serverOff')), [['server', null], ['serverOff']]);
  assert.deepEqual(errors, []);
});

test('/next: Settings → Remote Connect lists the phones asking and signed in, with Approve, Refuse and Remove, a phone that asks while open, and Try again when the list fails', { timeout: 60000 }, async (t) => {
  const server = http.createServer(async (req, res) => {
    let f = path.join(distDir, new URL(req.url, 'http://x').pathname);
    try { if ((await stat(f)).isDirectory()) f = path.join(f, 'index.html'); res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); res.end(await readFile(f)); } catch { res.writeHead(404); res.end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const errors = [];
  // host: the remote this window works on (null: this computer). window.devStatus: what the daemon's /devices answers.
  const open = async (host, status) => {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    page.on('pageerror', e => errors.push(e.message));
    await page.addInitScript(([host, status]) => {
      window.calls = []; window.devStatus = status; window.fail = false;
      const soon = Date.now() + 10 * 60000, day = Date.UTC(2026, 11, 1);
      window.enrollments = [{ id: 'e1', name: 'Pixel', state: 'pending', code: '4821', expires: soon }, { id: 'e2', name: 'iPad', state: 'approved', code: '1111', expires: soon }];
      window.devices = [{ id: 'd1', name: 'Fold', state: 'active', created: day }, { id: 'd2', name: 'Old phone', state: 'revoked', created: day }, { id: 'd3', name: 'Tab', state: 'locked', created: day }];
      window.p9 = {
        version: '0.1.9',
        getSettings: async () => ({ zoom: 1, focus: { chat: true, dev: true, mission: true }, pet: {}, name: '', nextChat: true }),
        setSettings: async s => s,
        server: async () => ({ host, last: null, connected: true, error: null, hosts: [], remotes: [], keep: {}, noKey: [], openOn: null }),
        remotes: async () => ({ remotes: [] }),
        mission: async () => new Promise(() => {}),
        chat: async (action, body) => {
          if (action === 'devices') return window.devStatus === 200 ? { status: 200, body: { devices: window.devices, enrollments: window.enrollments } } : { status: window.devStatus, body: {} };
          if (action.startsWith('device')) {
            window.calls.push([action, body]);
            if (window.fail) return { status: 409, body: {} };
            if (action === 'deviceApprove') window.enrollments = window.enrollments.map(e => e.id === body.id ? { ...e, state: 'approved' } : e);
            if (action === 'deviceRefuse') window.enrollments = window.enrollments.filter(e => e.id !== body.id);
            if (action === 'deviceRemove') window.devices = window.devices.map(d => d.id === body.id ? { ...d, state: 'revoked' } : d);
            return { status: 200, body: {} };
          }
          if (action === 'list') return { status: 200, body: { conversations: [], lists: {} } };
          if (action === 'projects') return { status: 200, body: { projects: [] } };
          if (action === 'agents') return { status: 200, body: { agents: [] } };
          if (action === 'profiles') return { status: 200, body: { profiles: [] } };
          if (action === 'events' && body.only) return { status: 200, body: { events: [], cursor: 1 } };
          return new Promise(() => {});
        },
      };
    }, [host, status]);
    await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
    await page.waitForFunction(() => document.querySelector('[data-slot="sidebar-footer"]'));
    await page.waitForTimeout(500);
    await page.getByRole('button', { name: 'Settings', exact: true }).first().click();
    await page.locator('[data-slot="settings-window"] nav').getByRole('button', { name: 'Remote Connect', exact: true }).click();
    const g = page.locator('[data-slot="settings-devices"]');
    await g.waitFor({ timeout: 15000 });
    return { page, g };
  };
  const { page, g } = await open(null, 200);
  // Waiting for approval: a pending ask shows its code with Approve and Refuse; an approved one only Refuse.
  await g.getByText('Waiting for approval', { exact: true }).waitFor();
  await g.getByText(/^Code 4821 · asks until .+\. Approve only if the phone shows this code\.$/).waitFor();
  await g.getByText(/^Approved: waiting for the phone to finish, until /).waitFor();
  assert.equal(await g.getByRole('button', { name: 'Approve iPad' }).count(), 0);
  // Signed in: a revoked device is not listed; a locked one says so.
  await g.getByText('Signed in', { exact: true }).waitFor();
  await g.getByText('Fold', { exact: true }).waitFor();
  await g.getByText(/^Locked · Added /).waitFor();
  assert.equal(await g.getByText('Old phone').count(), 0);
  if (!process.env.GITHUB_ACTIONS) { await g.scrollIntoViewIfNeeded(); await page.waitForTimeout(400); console.log('P9_SHOT settings-devices ' + (await page.screenshot()).toString('base64')); }
  // Approve: the list is asked again, so Pixel now waits for the phone.
  await g.getByRole('button', { name: 'Approve Pixel' }).click();
  await g.getByRole('button', { name: 'Approve Pixel' }).waitFor({ state: 'detached' });
  // A refused press says so above a fresh list; the next good press clears it.
  await page.evaluate(() => { window.fail = true; });
  await g.getByRole('button', { name: 'Refuse iPad' }).click();
  await g.getByRole('alert').filter({ hasText: 'Not done for iPad: P9 did not take it (it may have lapsed or been answered already). The list below is fresh.' }).waitFor();
  await page.evaluate(() => { window.fail = false; });
  await g.getByRole('button', { name: 'Refuse iPad' }).click();
  await g.getByRole('button', { name: 'Refuse iPad' }).waitFor({ state: 'detached' });
  assert.equal(await g.getByRole('alert').count(), 0);
  // Remove asks first: No sends nothing, Yes signs it out.
  page.once('dialog', d => { assert.match(d.message(), /^Remove Fold\? It is signed out at once/); d.dismiss(); });
  await g.getByRole('button', { name: 'Remove Fold' }).click();
  await page.waitForTimeout(300);
  page.once('dialog', d => d.accept());
  await g.getByRole('button', { name: 'Remove Fold' }).click();
  await g.getByRole('button', { name: 'Remove Fold' }).waitFor({ state: 'detached' });
  assert.deepEqual(await page.evaluate(() => window.calls), [
    ['deviceApprove', { id: 'e1' }], ['deviceRefuse', { id: 'e2' }], ['deviceRefuse', { id: 'e2' }], ['deviceRemove', { id: 'd1' }],
  ]);
  // A phone that asks while the page is open shows without a press.
  await page.evaluate(() => { window.enrollments = [...window.enrollments, { id: 'e3', name: 'Watch', state: 'pending', code: '9090', expires: Date.now() + 60000 }]; });
  await g.getByRole('button', { name: 'Approve Watch' }).waitFor({ timeout: 8000 });
  // The daemon does not answer: the list goes, and Try again brings it back.
  await page.evaluate(() => { window.devStatus = 500; });
  await g.getByRole('button', { name: 'Refresh' }).click();
  await g.getByRole('alert').filter({ hasText: 'this P9 did not answer, so the devices are not shown. Try again in a moment.' }).waitFor();
  assert.equal(await g.getByText('Signed in', { exact: true }).count(), 0);
  await page.evaluate(() => { window.devStatus = 200; });
  await g.getByRole('button', { name: 'Try again' }).click();
  await g.getByRole('button', { name: 'Approve Watch' }).waitFor();
  // No phones yet, then phone access off, named by the P9 it is on.
  await page.evaluate(() => { window.enrollments = []; window.devices = []; });
  await g.getByRole('button', { name: 'Refresh' }).click();
  await g.getByText("No phones yet. Open this P9's phone link on the phone; its request shows here.").waitFor();
  const off = await open('box', 404);
  await off.g.getByText('Phone access is off on P9 on box, so no phone can ask.').waitFor();
  assert.deepEqual(errors, []);
});

test('/next: Anymouse in the top bar sends an idea, a bug or a gripe, counts to 50,000, offers GitHub in the browser when the token is refused, and keeps or clears the note as the old screen does', { timeout: 60000 }, async (t) => {
  const server = http.createServer(async (req, res) => {
    let f = path.join(distDir, new URL(req.url, 'http://x').pathname);
    try { if ((await stat(f)).isDirectory()) f = path.join(f, 'index.html'); res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); res.end(await readFile(f)); } catch { res.writeHead(404); res.end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const errors = [];
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.on('pageerror', e => errors.push(e.message));
  // window.amAnswers: what the desktop answers each send, in turn.
  await page.addInitScript(() => {
    window.notes = []; window.amAnswers = [];
    window.p9 = {
      version: '0.1.9',
      getSettings: async () => ({ zoom: 1, focus: { chat: true, dev: true, mission: true }, pet: {}, name: '', nextChat: true }),
      setSettings: async s => s,
      server: async () => ({ host: null, last: null, connected: true, error: null, hosts: [], remotes: [], keep: {}, noKey: [], openOn: null }),
      remotes: async () => ({ remotes: [] }),
      mission: async () => new Promise(() => {}),
      anymouse: async (note) => { window.notes.push(note); return window.amAnswers.shift(); },
      chat: async (action, body) => {
        if (action === 'list') return { status: 200, body: { conversations: [], lists: {} } };
        if (action === 'projects') return { status: 200, body: { projects: [] } };
        if (action === 'agents') return { status: 200, body: { agents: [] } };
        if (action === 'profiles') return { status: 200, body: { profiles: [] } };
        if (action === 'events' && body.only) return { status: 200, body: { events: [], cursor: 1 } };
        return new Promise(() => {});
      },
    };
  });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  await page.waitForFunction(() => document.querySelector('[data-slot="sidebar-footer"]'));
  const top = page.locator('header.next-topbar');
  const box = page.locator('[data-slot="anymouse"]'), text = box.getByRole('textbox', { name: 'Your note' });
  const send = box.getByRole('button', { name: 'Send', exact: true }), web = box.getByRole('button', { name: 'Open on GitHub' });
  await top.getByRole('button', { name: 'Anymouse', exact: true }).click();
  await box.getByText('An idea, a bug or a gripe. It becomes an issue on P9\'s GitHub.', { exact: false }).waitFor();
  await box.getByText('0 / 50,000', { exact: true }).waitFor();
  assert.equal(await send.isDisabled(), true);
  assert.equal(await box.getByRole('radio', { name: 'Idea' }).getAttribute('aria-checked'), 'true');
  // Kind and count: Bug is picked; over 50,000 the count says how many too many, the text stays and Send waits.
  await box.getByRole('radio', { name: 'Bug' }).click();
  assert.equal(await box.getByRole('radio', { name: 'Bug' }).getAttribute('aria-checked'), 'true');
  await text.fill('x'.repeat(50002));
  await box.getByText('50,002 / 50,000: 2 too many. Your text is kept; shorten it to send.', { exact: true }).waitFor();
  assert.equal(await send.isDisabled(), true);
  assert.equal(await text.getAttribute('aria-invalid'), 'true');
  await text.fill('The bell forgets the last chat');
  await box.getByText('30 / 50,000', { exact: true }).waitFor();
  if (!process.env.GITHUB_ACTIONS) { await page.waitForTimeout(300); console.log('P9_SHOT anymouse ' + (await page.screenshot()).toString('base64')); }
  // GitHub refuses the token: the error shows with Open on GitHub, and the note stays.
  await page.evaluate(() => { window.amAnswers = [{ status: 502, body: { error: 'GitHub refused P9\'s token.', refused: true } }]; });
  await send.click();
  await box.getByRole('status').filter({ hasText: 'GitHub refused P9\'s token.' }).waitFor();
  assert.equal(await text.inputValue(), 'The bell forgets the last chat');
  // The browser way, cut: GitHub got only the start, so the box stays open with the note to paste from.
  await page.evaluate(() => { window.amAnswers = [{ status: 200, body: { opened: true, cut: true, kept: 7000, total: 9000 } }]; });
  await web.click();
  await box.getByRole('status').filter({ hasText: 'Opened GitHub in your browser: finish the issue there. Your note is still here to copy. It was too long for a link, so GitHub got only the start (the first 7,000 of 9,000 characters); paste the rest from here.' }).waitFor();
  assert.equal(await text.inputValue(), 'The bell forgets the last chat');
  assert.equal(await web.count(), 0, 'Open on GitHub shows only after a refusal, as on the old screen');
  // The browser way, whole: the box closes; the next open starts empty, as GitHub has it all.
  await page.evaluate(() => { window.amAnswers = [{ status: 502, body: { error: 'GitHub refused P9\'s token.', refused: true } }, { status: 200, body: { opened: true } }]; });
  await send.click();
  await web.click();
  await box.waitFor({ state: 'detached' });
  await top.getByRole('button', { name: 'Anymouse', exact: true }).click();
  await box.getByText('0 / 50,000', { exact: true }).waitFor();
  assert.equal(await web.count(), 0);
  // Ctrl+K has it too, with the desktop: the row opens the same box.
  await box.getByRole('button', { name: 'Close', exact: true }).first().click();
  await box.waitFor({ state: 'detached' });
  await page.keyboard.press('Control+KeyK');
  await page.getByRole('combobox', { name: 'Search commands and chats' }).fill('Anymouse');
  await page.keyboard.press('Enter');
  await box.getByText('0 / 50,000', { exact: true }).waitFor();
  // Filed by the token: the box empties and names the issue. Closed, a typed note stays for the next open.
  await text.fill('Gripe: too many clicks');
  await box.getByRole('radio', { name: 'Gripe' }).click();
  await page.evaluate(() => { window.amAnswers = [{ status: 200, body: { number: 42 } }]; });
  await send.click();
  await box.getByRole('status').filter({ hasText: 'Sent as issue #42. Thanks.' }).waitFor();
  assert.equal(await text.inputValue(), '');
  await text.fill('half a thought');
  await box.getByRole('button', { name: 'Close', exact: true }).first().click();
  await box.waitFor({ state: 'detached' });
  await top.getByRole('button', { name: 'Anymouse', exact: true }).click();
  assert.equal(await text.inputValue(), 'half a thought');
  assert.deepEqual(await page.evaluate(() => window.notes.map(n => [n.kind, n.text, n.browser ?? false, typeof n.page])), [
    ['bug', 'The bell forgets the last chat', false, 'string'], ['bug', 'The bell forgets the last chat', true, 'string'],
    ['bug', 'The bell forgets the last chat', false, 'string'], ['bug', 'The bell forgets the last chat', true, 'string'], ['gripe', 'Gripe: too many clicks', false, 'string'],
  ]);
  assert.deepEqual(errors, []);
});

test('/next: Settings → Chat Focus sets Notices, Archive unused chats and Stop idle chats through the daemon', { timeout: 60000 }, async (t) => {
  const server = http.createServer(async (req, res) => {
    let f = path.join(distDir, new URL(req.url, 'http://x').pathname);
    try { if ((await stat(f)).isDirectory()) f = path.join(f, 'index.html'); res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); res.end(await readFile(f)); } catch { res.writeHead(404); res.end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(() => {
    window.calls = []; window.refuse = false;
    let notices = { ready: 'message', approval: 'message', question: 'message', compacting: 'note', ended: 'note', sprint: 'message' };
    let archive = { hours: 0, choices: [0, 24, 72, 168, 336] }, idle = { minutes: 0, choices: [0, 30, 60, 240, 1440] };
    window.p9 = {
      version: '0.1.9',
      getSettings: async () => ({ zoom: 1, closeOnSend: false, focus: { chat: true, dev: true, mission: true }, pet: {}, name: '', xfer: { fileMiB: 512, files: 20000, sendGiB: 4 }, nextChat: true }),
      setSettings: async s => s,
      mission: async () => new Promise(() => {}),
      chat: async (action, body) => {
        if (action === 'list') return { status: 200, body: { conversations: [], lists: {} } };
        if (action === 'projects') return { status: 200, body: { projects: [] } };
        if (action === 'agents') return { status: 200, body: { agents: [] } };
        if (action === 'profiles') return { status: 200, body: { profiles: [] } };
        if (['notices', 'autoArchive', 'idleStop'].includes(action) && Object.keys(body).length) {
          window.calls.push([action, body]);
          if (window.refuse) return { status: 400, body: { error: 'request-refused' } };
        }
        if (action === 'notices') { if (body.set) notices = { ...notices, ...body.set }; return { status: 200, body: notices }; }
        if (action === 'autoArchive') { if ('hours' in body) archive = { ...archive, hours: body.hours, archived: 3 }; return { status: 200, body: archive }; }
        if (action === 'idleStop') { if ('minutes' in body) idle = { ...idle, minutes: body.minutes, stopped: 1 }; return { status: 200, body: idle }; }
        if (action === 'events' && body.only) return { status: 200, body: { events: [], cursor: 1 } };
        return new Promise(() => {});
      },
    };
  });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  await page.waitForFunction(() => document.querySelector('[data-slot="sidebar-footer"]'));
  await page.waitForTimeout(500);
  await page.getByRole('button', { name: 'Settings', exact: true }).first().click();
  await page.locator('[data-slot="settings-window"] nav').getByRole('button', { name: 'Chat Focus', exact: true }).click();
  const w = page.locator('[data-slot="settings-window"]');
  await w.locator('[data-slot="settings-notices"]').waitFor({ timeout: 15000 });
  const pick = name => w.getByRole('button', { name, exact: true });
  const settled = (name, want) => page.waitForFunction(([n, v]) => { const b = document.querySelector(`[data-slot="settings-window"] button[aria-label="${n}"]`);
    return b && !b.disabled && b.dataset.value === v; }, [name, want]);
  const options = async name => { await page.getByRole('menu').waitFor({ state: 'detached' }); await pick(name).click(); await page.getByRole('menuitemradio').first().waitFor(); const all = await page.getByRole('menuitemradio').allTextContents(); await page.keyboard.press('Escape'); await page.getByRole('menu').waitFor({ state: 'detached' }); return all; };
  const choose = async (name, item) => { await page.getByRole('menu').waitFor({ state: 'detached' }); await pick(name).click(); await page.getByRole('menuitemradio', { name: item, exact: true }).click(); };
  // Read from the daemon: each notice's kind, and the hours and minutes with the choices P9 names.
  await settled('Ready report', 'message'); await settled('Compacting', 'note');
  await settled('Archive unused chats after', '0'); await settled('Stop idle chats after', '0');
  assert.deepEqual(await options('Turn ended'), ['Note', 'Message']);
  assert.deepEqual(await options('Archive unused chats after'), ['Never', '24 hours', '72 hours', '7 days', '14 days']);
  assert.deepEqual(await options('Stop idle chats after'), ['Never', '30 minutes', '60 minutes', '4 hours', '1 day']);
  // A change saves only that kind; a save that archives or stops chats says how many.
  await choose('Ready report', 'Note'); await settled('Ready report', 'note');
  await choose('Archive unused chats after', '7 days'); await settled('Archive unused chats after', '168');
  await w.getByText('Archived 3 chats unused for 7 days. They are on the Archived page.').waitFor();
  await choose('Stop idle chats after', '4 hours'); await settled('Stop idle chats after', '240');
  await w.getByText('Stopped 1 idle chat. A message starts one again.').waitFor();
  if (!process.env.GITHUB_ACTIONS) { await page.waitForTimeout(500); console.log('P9_SHOT settings-chat ' + (await page.screenshot()).toString('base64')); }
  // A refusal keeps what P9 has and says so.
  await page.evaluate(() => { window.refuse = true; });
  await choose('Sprint paused or resumed', 'Note');
  await w.getByRole('alert').filter({ hasText: 'Not saved: P9 did not take it. Try again in a moment.' }).waitFor();
  await settled('Sprint paused or resumed', 'message');
  assert.deepEqual(await page.evaluate(() => window.calls), [
    ['notices', { set: { ready: 'note' } }], ['autoArchive', { hours: 168 }], ['idleStop', { minutes: 240 }], ['notices', { set: { sprint: 'note' } }],
  ]);
  assert.deepEqual(errors, []);
});

test('/next: Settings → Chat Focus sets each agent\'s New chats start in mode, model and effort, a loosened mode asking first', { timeout: 60000 }, async (t) => {
  const server = http.createServer(async (req, res) => {
    let f = path.join(distDir, new URL(req.url, 'http://x').pathname);
    try { if ((await stat(f)).isDirectory()) f = path.join(f, 'index.html'); res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); res.end(await readFile(f)); } catch { res.writeHead(404); res.end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(() => {
    window.calls = []; window.refuse = false;
    let starts = { twelfth: {}, rev: 0 };
    const lists = { twelfth: { state: 'ok', at: 1, def: { model: 'deep', pickers: { effort: 'low' } },
      model: { options: [{ value: 'quick', name: 'Quick' }, { value: 'deep', name: 'Deep (default)' }] },
      pickers: [{ id: 'effort', category: 'thought_level', name: 'Effort', options: [{ value: 'low', name: 'Low' }, { value: 'high', name: 'High' }] }] } };
    window.p9 = {
      version: '0.1.9',
      getSettings: async () => ({ zoom: 1, closeOnSend: false, focus: { chat: true, dev: true, mission: true }, pet: {}, name: '', xfer: { fileMiB: 512, files: 20000, sendGiB: 4 }, nextChat: true }),
      setSettings: async s => s,
      mission: async () => new Promise(() => {}),
      chat: async (action, body) => {
        if (action === 'list') return { status: 200, body: { conversations: [], lists } };
        if (action === 'projects') return { status: 200, body: { projects: [] } };
        if (action === 'agents') return { status: 200, body: { agents: [{ id: 'twelfth', name: 'Twelfth agent', short: 'Twelfth', first: 'Ask', modes: [{ name: 'Look', tier: 0 }, { name: 'Ask', tier: 1 }, { name: 'Free', tier: 4 }] }] } };
        if (action === 'profiles') return { status: 200, body: { profiles: [] } };
        if (action === 'newChatDefaults') {
          if (!body.set) return { status: 200, body: starts };
          window.calls.push(body);
          if (window.refuse) return { status: 400, body: { error: 'request-refused' } };
          for (const [a, f] of Object.entries(body.set)) starts = { ...starts, [a]: { ...starts[a], ...f }, rev: starts.rev + 1 };
          return { status: 200, body: starts };
        }
        if (['autoArchive', 'idleStop', 'notices'].includes(action)) return { status: 404, body: {} };
        if (action === 'events' && body.only) return { status: 200, body: { events: [], cursor: 1 } };
        return new Promise(() => {});
      },
    };
  });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  await page.waitForFunction(() => document.querySelector('[data-slot="sidebar-footer"]'));
  await page.waitForTimeout(500);
  await page.getByRole('button', { name: 'Settings', exact: true }).first().click();
  await page.locator('[data-slot="settings-window"] nav').getByRole('button', { name: 'Chat Focus', exact: true }).click();
  const w = page.locator('[data-slot="settings-window"]');
  await w.locator('[data-slot="settings-starts"]').waitFor({ timeout: 15000 });
  const pick = name => w.getByRole('button', { name, exact: true });
  const settled = (name, want) => page.waitForFunction(([n, v]) => { const b = document.querySelector(`[data-slot="settings-window"] button[aria-label="${n}"]`);
    return b && !b.disabled && b.dataset.value === v; }, [name, want]);
  const options = async name => { await page.getByRole('menu').waitFor({ state: 'detached' }); await pick(name).click(); await page.getByRole('menuitemradio').first().waitFor(); const all = await page.getByRole('menuitemradio').allInnerTexts(); await page.keyboard.press('Escape'); return all.map(s => s.trim()); };
  const choose = async (name, item) => { await page.getByRole('menu').waitFor({ state: 'detached' }); await pick(name).click(); await page.getByRole('menuitemradio', { name: item, exact: true }).click(); };
  const stored = () => page.evaluate(() => [localStorage.getItem('p9-mode-default:twelfth'), localStorage.getItem('p9-mode-ok:Free')]);
  // The agent by its catalog name; its modes, models and efforts as P9 lists them, the agent's own default named.
  await w.getByText('Twelfth', { exact: true }).waitFor();
  await settled('Default mode for Twelfth', ''); await settled('Default model for Twelfth', ''); await settled('Default effort for Twelfth', '');
  assert.deepEqual(await options('Default mode for Twelfth'), ['Last mode picked', 'Look', 'Ask', 'Free']);
  assert.deepEqual(await options('Default model for Twelfth'), ["Agent's default", 'Quick', 'Deep (default)']);
  assert.deepEqual(await options('Default effort for Twelfth'), ["Agent's default (Low)", 'Low', 'High']);
  // Model and effort save one field each through the daemon; the mode is this computer's and is sent too.
  await choose('Default model for Twelfth', 'Quick'); await settled('Default model for Twelfth', 'quick');
  await choose('Default effort for Twelfth', 'High'); await settled('Default effort for Twelfth', 'high');
  await choose('Default mode for Twelfth', 'Ask'); await settled('Default mode for Twelfth', 'Ask');
  assert.deepEqual(await stored(), ['Ask', null]);
  // A loosened mode asks first, in red: Cancel keeps the mode; Turn on, don't show again starts new chats in it.
  await choose('Default mode for Twelfth', 'Free');
  const askDlg = page.locator('[data-slot="starts-ask"]');
  await askDlg.getByText('Turn on Free for Twelfth?').waitFor();
  await askDlg.getByText('Twelfth acts without asking first', { exact: false }).waitFor();
  if (!process.env.GITHUB_ACTIONS) { await page.waitForTimeout(400); console.log('P9_SHOT settings-starts-ask ' + (await page.screenshot()).toString('base64')); }
  await askDlg.getByRole('button', { name: 'Cancel', exact: true }).click();
  await askDlg.waitFor({ state: 'detached' });
  await settled('Default mode for Twelfth', 'Ask');
  assert.equal(await w.count(), 1, 'Cancel closed only the question, not Settings');
  await choose('Default mode for Twelfth', 'Free');
  await askDlg.getByRole('button', { name: "Turn on, don't show again", exact: true }).click();
  await settled('Default mode for Twelfth', 'Free');
  assert.deepEqual(await stored(), ['Free', '1']);
  if (!process.env.GITHUB_ACTIONS) { await page.waitForTimeout(400); console.log('P9_SHOT settings-starts ' + (await page.screenshot()).toString('base64')); }
  // A refusal keeps what P9 has and says so.
  await page.evaluate(() => { window.refuse = true; });
  await choose('Default model for Twelfth', 'Deep (default)');
  await w.getByRole('alert').filter({ hasText: 'Not saved: P9 did not take it. Try again in a moment.' }).waitFor();
  await settled('Default model for Twelfth', 'quick');
  assert.deepEqual(await page.evaluate(() => window.calls), [
    { set: { twelfth: { model: 'quick' } } }, { set: { twelfth: { effort: 'high' } } }, { set: { twelfth: { mode: 'Ask' } } },
    { set: { twelfth: { mode: 'Free' } } }, { set: { twelfth: { model: 'deep' } } },
  ]);
  assert.deepEqual(errors, []);
});

test('/next: Settings → Chat Focus has Provider profiles: add, edit and remove, the key or a key command, the not-encrypted warning', { timeout: 60000 }, async (t) => {
  const server = http.createServer(async (req, res) => {
    let f = path.join(distDir, new URL(req.url, 'http://x').pathname);
    try { if ((await stat(f)).isDirectory()) f = path.join(f, 'index.html'); res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); res.end(await readFile(f)); } catch { res.writeHead(404); res.end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(() => {
    window.saves = []; window.removes = []; window.links = []; window.reads = 0; window.refuse = false;
    // The daemon's list, as GET /profiles answers it (no key, only what kind is saved).
    let list = [{ id: '11111111-1111-4111-8111-111111111111', name: 'Cloud', baseUrl: 'https://cloud.example/api', models: ['m1', 'm2'], secret: 'key' }];
    window.p9 = {
      version: '0.1.9',
      getSettings: async () => ({ zoom: 1, closeOnSend: false, focus: { chat: true, dev: true, mission: true }, pet: {}, name: '', xfer: { fileMiB: 512, files: 20000, sendGiB: 4 }, nextChat: true }),
      setSettings: async s => s,
      openLink: async href => { window.links.push(href); },
      mission: async () => new Promise(() => {}),
      chat: async (action, body) => {
        if (action === 'list') return { status: 200, body: { conversations: [] } };
        if (action === 'projects') return { status: 200, body: { projects: [] } };
        if (action === 'agents') return { status: 200, body: { agents: [{ id: 'claude', name: 'Claude', first: 'Ask', modes: [{ name: 'Ask', tier: 1 }] }] } };
        if (action === 'profiles') { window.reads++; return { status: 200, body: { profiles: list } }; }
        if (action === 'profileSave') {
          window.saves.push(body);
          if (window.refuse) return { status: 400, body: { error: 'bad-profile' } };
          const { key, command, ...p } = body, was = list.find(x => x.id === p.id);
          const secret = key ? 'key' : command ? 'command' : was?.secret ?? 'none';
          list = was ? list.map(x => x.id === p.id ? { ...x, ...p, secret } : x) : [...list, { ...p, id: '22222222-2222-4222-8222-222222222222', secret }];
          return { status: 200, body: { ok: true } };
        }
        if (action === 'profileRemove') { window.removes.push(body); list = list.filter(x => x.id !== body.id); return { status: 200, body: { ok: true } }; }
        if (action === 'notices' || action === 'autoArchive' || action === 'idleStop') return new Promise(() => {});
        if (action === 'events' && body.only) return { status: 200, body: { events: [], cursor: 1 } };
        return new Promise(() => {});
      },
    };
  });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  await page.waitForFunction(() => document.querySelector('[data-slot="sidebar-footer"]'));
  await page.waitForFunction(() => window.reads >= 1);
  await page.getByRole('button', { name: 'Settings', exact: true }).first().click();
  await page.locator('[data-slot="settings-window"]').getByRole('button', { name: 'Chat Focus', exact: true }).click();
  const g = page.locator('[data-slot="profiles"]');
  await g.waitFor({ timeout: 15000 });
  // The saved profile: its address, models and what kind of key, never the key.
  await g.getByText('https://cloud.example/api · m1, m2 · Key saved').waitFor();
  const reads = await page.evaluate(() => window.reads);
  // Add: the address links open outside, a plain http address warns in red, and a refusal keeps the form with the reason.
  await g.getByRole('button', { name: 'Add a profile' }).click();
  const form = page.locator('[data-slot="profile-form"]');
  await form.getByRole('link', { name: 'ollama.com' }).click();
  assert.deepEqual(await page.evaluate(() => window.links), ['https://ollama.com/']);
  await form.getByText('openrouter.ai').locator('xpath=..').getByText('(not checked with P9)').waitFor();
  await form.getByLabel('Name', { exact: true }).fill('Home box');
  await form.getByLabel('Base URL').fill('http://10.0.0.5:11434');
  await form.getByText('Not encrypted: anyone on the network path can read the chat and the key.').waitFor();
  await form.getByLabel('Models').fill('llama3\n\n  qwen2  ');
  await form.getByLabel('Or a command that prints the key').fill('  pass show home  ');
  if (!process.env.GITHUB_ACTIONS) { await form.scrollIntoViewIfNeeded(); await page.waitForTimeout(500); console.log('P9_SHOT profiles-form ' + (await page.screenshot()).toString('base64')); }
  await page.evaluate(() => { window.refuse = true; });
  await form.getByRole('button', { name: 'Save' }).click();
  await form.getByText(/^Not saved\. It needs a name/).waitFor();
  await page.evaluate(() => { window.refuse = false; });
  await form.getByRole('button', { name: 'Save' }).click();
  await form.waitFor({ state: 'detached' });
  assert.deepEqual(await page.evaluate(() => window.saves.at(-1)), { name: 'Home box', baseUrl: 'http://10.0.0.5:11434', models: ['llama3', 'qwen2'], command: 'pass show home' });
  // The live store read its profiles again, and the list is that read.
  await g.getByText('http://10.0.0.5:11434 (not encrypted) · llama3, qwen2 · Key from a command').waitFor();
  assert.ok(await page.evaluate(() => window.reads) > reads, 'the profiles were read again after the save');
  if (!process.env.GITHUB_ACTIONS) { await g.scrollIntoViewIfNeeded(); await page.waitForTimeout(500); console.log('P9_SHOT profiles ' + (await page.screenshot()).toString('base64')); }
  // Edit: the form is filled, the key is never shown, and a new address with a saved key asks for the key again.
  await g.getByRole('button', { name: 'Edit' }).first().click();
  assert.equal(await form.getByLabel('Name', { exact: true }).inputValue(), 'Cloud');
  assert.equal(await form.getByLabel('Models').inputValue(), 'm1\nm2');
  assert.equal(await form.getByLabel('Key', { exact: true }).inputValue(), '');
  await form.getByText('Empty keeps what is saved, unless the base URL changes: then type it again.', { exact: false }).waitFor();
  const n = await page.evaluate(() => window.saves.length);
  await form.getByLabel('Base URL').fill('https://other.example/api');
  await form.getByRole('button', { name: 'Save' }).click();
  await form.getByText('The base URL changed, so the saved key is not sent to the new address.', { exact: false }).waitFor();
  assert.equal(await page.evaluate(() => window.saves.length), n, 'nothing sent without the key');
  await form.getByLabel('Key', { exact: true }).fill('sk-new');
  await form.getByRole('button', { name: 'Save' }).click();
  await form.waitFor({ state: 'detached' });
  assert.deepEqual(await page.evaluate(() => window.saves.at(-1)), { id: '11111111-1111-4111-8111-111111111111', name: 'Cloud', baseUrl: 'https://other.example/api', models: ['m1', 'm2'], key: 'sk-new' });
  await g.getByText('https://other.example/api · m1, m2 · Key saved').waitFor();
  // Cancel sends nothing; Remove sends the id and the row goes.
  await g.getByRole('button', { name: 'Edit' }).first().click();
  await form.getByRole('button', { name: 'Cancel' }).click();
  await form.waitFor({ state: 'detached' });
  assert.equal(await page.evaluate(() => window.saves.length), n + 1);
  await g.getByRole('button', { name: 'Remove' }).first().click();
  await g.getByText('https://other.example/api', { exact: false }).waitFor({ state: 'detached' });
  assert.deepEqual(await page.evaluate(() => window.removes), [{ id: '11111111-1111-4111-8111-111111111111' }]);
  await g.getByText('Home box').waitFor();
  assert.deepEqual(errors, []);
});

test('/next: Settings → General has Delegation and Sprints: each worker\'s provider, model and effort through the daemon', { timeout: 60000 }, async (t) => {
  const server = http.createServer(async (req, res) => {
    let f = path.join(distDir, new URL(req.url, 'http://x').pathname);
    try { if ((await stat(f)).isDirectory()) f = path.join(f, 'index.html'); res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); res.end(await readFile(f)); } catch { res.writeHead(404); res.end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(() => {
    window.calls = []; window.refuse = false;
    let set = { start: 'ask', max: 2, workers: [{ agent: '', model: '', effort: '' }, { agent: 'codex', model: 'old', effort: '' }] };
    const agents = [{ id: 'claude', name: 'Claude', first: 'Ask', modes: [{ name: 'Ask', tier: 1 }] }, { id: 'codex', name: 'Codex', first: 'Ask', modes: [{ name: 'Ask', tier: 1 }] }];
    // Claude's chats have reported their models and efforts; Codex's have not.
    const lists = { claude: { state: 'ok', at: 1, model: { current: 'deep', options: [{ value: 'deep', name: 'Deep' }, { value: 'quick', name: 'Quick' }] },
      pickers: [{ id: 'effort', name: 'Effort', category: 'thought_level', options: [{ value: 'high', name: 'High' }, { value: 'low', name: 'Low' }] }] } };
    window.p9 = {
      version: '0.1.9',
      getSettings: async () => ({ zoom: 1, closeOnSend: false, focus: { chat: true, dev: true, mission: true }, pet: {}, name: '', xfer: { fileMiB: 512, files: 20000, sendGiB: 4 }, nextChat: true }),
      setSettings: async s => s,
      mission: async () => new Promise(() => {}),
      chat: async (action, body) => {
        if (action === 'list') return { status: 200, body: { conversations: [], lists } };
        if (action === 'projects') return { status: 200, body: { projects: [] } };
        if (action === 'agents') return { status: 200, body: { agents } };
        if (action === 'profiles') return { status: 200, body: { profiles: [{ id: 'cloud', name: 'Cloud', models: ['m1', 'm2'] }] } };
        if (action === 'delegation') {
          if (!Object.keys(body).length) return { status: 200, body: set };
          window.calls.push(body);
          if (window.refuse) return { status: 400, body: { error: 'refused' } };
          set = body; return { status: 200, body: set };
        }
        if (action === 'events' && body.only) return { status: 200, body: { events: [], cursor: 1 } };
        return new Promise(() => {});
      },
    };
  });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  // The agents and profiles are read before Settings opens, as a window open for a while has them.
  await page.waitForFunction(() => document.querySelector('[data-slot="sidebar-footer"]'));
  await page.waitForTimeout(500);
  await page.getByRole('button', { name: 'Settings', exact: true }).first().click();
  const g = page.locator('[data-slot="settings-delegation"]');
  await g.waitFor({ timeout: 15000 });
  const pick = name => g.getByRole('button', { name, exact: true });
  const settled = (name, want) => page.waitForFunction(([n, w]) => { const b = document.querySelector(`[data-slot="settings-delegation"] button[aria-label="${n}"]`);
    return b && !b.disabled && b.dataset.value === w; }, [name, want]);
  // A pick's menu: its choices, or one chosen by its name.
  const options = async name => { await page.getByRole('menu').waitFor({ state: 'detached' }); await pick(name).click(); await page.getByRole('menuitemradio').first().waitFor(); const all = await page.getByRole('menuitemradio').allTextContents(); await page.keyboard.press('Escape'); await page.getByRole('menu').waitFor({ state: 'detached' }); return all; };
  const choose = async (name, item) => { await page.getByRole('menu').waitFor({ state: 'detached' }); await pick(name).click(); await page.getByRole('menuitemradio', { name: item, exact: true }).click(); };
  // Read from the daemon: Ask me first, 2 workers; Worker 2's saved model is still shown though Codex lists none yet.
  await settled('Who may start workers', 'ask'); await settled('Workers per chat', '2');
  await settled('Worker 1 agent', ''); await settled('Worker 2 model', 'old');
  assert.deepEqual(await options('Worker 1 agent'), ['The parent chat\'s', 'Claude', 'Codex', 'Cloud']);
  assert.equal(await pick('Worker 1 model').count(), 0, 'no model until a provider is picked');
  await g.getByText('Start one Codex chat first: its models and efforts are listed here after that.').waitFor();
  await page.locator('[data-slot="settings-sprints"]').getByText('A branch per worker').waitFor();
  if (!process.env.GITHUB_ACTIONS) { await g.scrollIntoViewIfNeeded(); await page.waitForTimeout(800); console.log('P9_SHOT delegation ' + (await page.screenshot()).toString('base64')); }
  // A provider: its models and efforts as its chats reported them; a new provider starts with none set.
  await choose('Worker 1 agent', 'Claude');
  await settled('Worker 1 model', '');
  assert.deepEqual(await options('Worker 1 model'), ['Not set', 'Deep', 'Quick']);
  assert.deepEqual(await options('Worker 1 effort'), ['Not set', 'High', 'Low']);
  await choose('Worker 1 model', 'Quick'); await settled('Worker 1 model', 'quick');
  await choose('Worker 1 effort', 'Low'); await settled('Worker 1 effort', 'low');
  // A profile starts on its first model, with its own model list and Claude's efforts.
  await choose('Worker 1 agent', 'Cloud');
  await settled('Worker 1 model', 'm1'); await settled('Worker 1 effort', '');
  assert.deepEqual(await options('Worker 1 model'), ['Not set', 'm1', 'm2']);
  // More workers: one more row, unset; who may start them.
  await choose('Workers per chat', '3'); await settled('Worker 3 agent', '');
  await choose('Who may start workers', 'Agent decides'); await settled('Who may start workers', 'agent');
  // A refusal keeps what P9 has and says so.
  await page.evaluate(() => { window.refuse = true; });
  await choose('Workers per chat', '1');
  await g.getByText('Not saved: P9 did not take it. Try again in a moment.').waitFor();
  await settled('Workers per chat', '3');
  const blank = { agent: '', model: '', effort: '' }, cloud = { agent: 'profile:cloud', model: 'm1', effort: '' }, codex = { agent: 'codex', model: 'old', effort: '' };
  assert.deepEqual(await page.evaluate(() => window.calls), [
    { start: 'ask', max: 2, workers: [{ agent: 'claude', model: '', effort: '' }, codex] },
    { start: 'ask', max: 2, workers: [{ agent: 'claude', model: 'quick', effort: '' }, codex] },
    { start: 'ask', max: 2, workers: [{ agent: 'claude', model: 'quick', effort: 'low' }, codex] },
    { start: 'ask', max: 2, workers: [cloud, codex] },
    { start: 'ask', max: 3, workers: [cloud, codex, blank] },
    { start: 'agent', max: 3, workers: [cloud, codex, blank] },
    { start: 'agent', max: 1, workers: [cloud] },
  ]);
  assert.deepEqual(errors, []);
});

test('live store: the cards an agent pinned, a card replaced by its id, taken down by unpin, and worker reports left out', async (t) => {
  const R = 'ready-' + B;
  const b = bridge({ history: [...HISTORY, ev(9, A, 'card', { id: 'status', kind: 'note', text: 'Deploying' }), ev(10, A, 'card', { id: R, kind: 'report', text: 'Done' })] });
  const store = await opened(b);
  t.after(() => { store.stop(); b.push(); });
  const cards = () => store.getState().chats.find(c => c.id === A).cards;
  await until(store, s => s.chats.find(c => c.id === A).cards.length === 1);
  assert.deepEqual(cards(), [{ id: 'status', kind: 'note', text: 'Deploying' }], 'the pinned card, not the worker report');
  b.push(ev(11, A, 'card', { id: 'status', kind: 'note', text: 'Deployed' }), ev(12, A, 'card', { id: 'risks', kind: 'list', text: '- none' }));
  await until(store, s => s.chats.find(c => c.id === A).cards.length === 2);
  assert.deepEqual(cards().map(c => [c.id, c.text]), [['status', 'Deployed'], ['risks', '- none']], 'the same id replaced in its place, a new one after it');
  b.push(ev(13, A, 'unpin', { id: 'status' }));
  await until(store, s => s.chats.find(c => c.id === A).cards.length === 1);
  assert.deepEqual(cards().map(c => c.id), ['risks'], 'unpin takes it down');
});

test('/next: the cards an agent pinned show above the composer, with their id and kind, Markdown drawn and HTML as text', { timeout: 60000 }, async (t) => {
  const server = http.createServer(async (req, res) => {
    let f = path.join(distDir, new URL(req.url, 'http://x').pathname);
    try { if ((await stat(f)).isDirectory()) f = path.join(f, 'index.html'); res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); res.end(await readFile(f)); } catch { res.writeHead(404); res.end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  const history = [...HISTORY,
    ev(9, A, 'card', { id: 'status', kind: 'note', text: 'Deploy is **green**. <b>raw</b> ![chart](https://x.test/c.png)' }),
    ev(10, A, 'card', { id: 'ready-' + B, kind: 'report', text: 'Worker done' }),
    ev(11, A, 'card', { id: 'risks', kind: 'list', text: '- none left\n- one watched' })];
  await page.addInitScript(({ LIST, history }) => {
    window.p9 = { chat: async (action, body) => {
      if (action === 'list') return { status: 200, body: { conversations: LIST, lists: {} } };
      if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: 'P9 · Event Horizon', folder: '/w' }] } };
      if (action === 'agents') return { status: 200, body: { agents: [{ id: 'claude', name: 'Claude', modes: [] }] } };
      if (action === 'newChatDefaults') return { status: 200, body: {} };
      if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: 11 } };
      if (action === 'events' && body.only) {
        const more = Array.from({ length: +(sessionStorage.getItem('more') ?? 0) }, (_, i) => ({ ...history[0], cursor: 20 + i, type: 'card', data: { id: 'n' + i, kind: 'note', text: 'line\n'.repeat(6) } }));
        return { status: 200, body: { events: [...history, ...more].filter(e => body.only.includes(e.conversation)), cursor: 11 } };
      }
      return new Promise(() => {});
    } };
  }, { LIST, history });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  await page.getByRole('textbox', { name: 'Message composer' }).waitFor({ timeout: 15000 });
  const card = page.locator('[data-slot="pinned-card"]');
  await card.first().waitFor();
  assert.deepEqual(await card.evaluateAll(e => e.map(x => x.dataset.card)), ['status', 'risks'], 'the pinned cards in order; the worker report is not one');
  assert.equal(await card.first().locator('div').first().textContent(), 'status · note');
  assert.equal(await card.first().locator('strong').textContent(), 'green', 'Markdown drawn');
  assert.match(await card.first().textContent(), /<b>raw<\/b>/, 'HTML shown as text');
  assert.equal(await card.first().locator('img, b').count(), 0, 'no picture and no raw tag drawn');
  assert.deepEqual(await card.nth(1).locator('li').allTextContents(), ['none left', 'one watched']);
  const box = await page.getByRole('textbox', { name: 'Message composer' }).boundingBox(), last = await card.last().boundingBox();
  assert.ok(last.y + last.height <= box.y, 'above the composer');
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT pinned-cards ' + (await page.screenshot()).toString('base64'));
  // Many long cards: the stack stops at its height and scrolls, so the thread above keeps its room.
  await page.evaluate(() => sessionStorage.setItem('more', '8'));
  await page.reload();
  await card.nth(9).waitFor({ state: 'attached' });
  const stack = await page.locator('[data-slot="pinned-cards"]').evaluate(e => ({ h: e.clientHeight, sh: e.scrollHeight, vh: innerHeight }));
  assert.ok(stack.h <= stack.vh * 0.35 + 1 && stack.sh > stack.h, 'capped at about a third of the window, the rest scrolls: ' + JSON.stringify(stack));
  assert.deepEqual(errors, []);
});

test('live store: the newest worker report shows above the composer, its line left out of the chat until it is closed, and an archived worker\'s never', async (t) => {
  const b = bridge({ history: [...HISTORY, ev(9, A, 'card', { id: 'ready-' + B, kind: 'report', text: 'B is done' })] });
  const store = await opened(b);
  t.after(() => { store.stop(); b.push(); });
  const chat = () => store.getState().chats.find(c => c.id === A);
  const lines = () => chat().messages.filter(m => m.author === 'Worker report').map(m => m.text);
  await until(store, s => s.chats.find(c => c.id === A).report);
  assert.deepEqual(({ ...chat().report, key: typeof chat().report.key }), { key: 'string', text: 'B is done', worker: 'Old chat' }, 'the report and its worker');
  assert.ok(!lines().includes('B is done'), 'not also a line in the chat');
  store.closeReport(A);
  assert.equal(chat().report, null, 'closed');
  assert.ok(lines().includes('B is done'), 'it stays in the chat as its line');
  b.push(ev(10, A, 'card', { id: 'ready-' + C, kind: 'report', text: 'C is done' }));
  await until(store, s => s.chats.find(c => c.id === A).messages.some(m => m.author === 'Worker report' && m.text === 'C is done'));
  assert.equal(chat().report, null, 'an archived worker\'s report is not shown, and the closed one stays closed');
  b.push(ev(11, A, 'card', { id: 'ready-' + B, kind: 'report', text: 'B again: done twice' }));
  await until(store, s => s.chats.find(c => c.id === A).report?.text === 'B again: done twice');
  assert.ok(!lines().includes('B again: done twice'), 'a new report from the same worker shows again');
});

test('/next: the worker report shows folded to its title above the composer, slides up and down, and its x closes it for good', { timeout: 60000 }, async (t) => {
  const server = http.createServer(async (req, res) => {
    let f = path.join(distDir, new URL(req.url, 'http://x').pathname);
    try { if ((await stat(f)).isDirectory()) f = path.join(f, 'index.html'); res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); res.end(await readFile(f)); } catch { res.writeHead(404); res.end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  const history = [...HISTORY, ev(9, A, 'card', { id: 'ready-' + B, kind: 'report', text: 'Shipped **4b33af2a**.\n- tests green' })];
  await page.addInitScript(({ LIST, history }) => {
    window.p9 = { chat: async (action, body) => {
      if (action === 'list') return { status: 200, body: { conversations: LIST, lists: {} } };
      if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: 'P9 · Event Horizon', folder: '/w' }] } };
      if (action === 'agents') return { status: 200, body: { agents: [{ id: 'claude', name: 'Claude', modes: [] }] } };
      if (action === 'newChatDefaults') return { status: 200, body: {} };
      if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: 9 } };
      if (action === 'events' && body.only) return { status: 200, body: { events: history.filter(e => body.only.includes(e.conversation)), cursor: 9 } };
      return new Promise(() => {});
    } };
  }, { LIST, history });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  const composer = page.getByRole('textbox', { name: 'Message composer' });
  await composer.waitFor({ timeout: 15000 });
  const rep = page.locator('[data-slot="worker-report"]');
  const title = rep.getByRole('button', { name: 'Worker report · Old chat' });
  await title.waitFor();
  assert.equal(await title.getAttribute('aria-expanded'), 'false');
  assert.equal(await rep.locator('[data-md]').count(), 0, 'folded: only its title');
  assert.equal(await page.getByText('Shipped').count(), 0, 'not also a line in the chat');
  const box = await composer.boundingBox(), r = await rep.boundingBox();
  assert.ok(r.y + r.height <= box.y, 'above the composer');
  await title.click();
  assert.equal(await rep.locator('strong').textContent(), '4b33af2a', 'slid up: the report as Markdown');
  assert.deepEqual(await rep.locator('li').allTextContents(), ['tests green']);
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT worker-report ' + (await page.screenshot()).toString('base64'));
  await title.click();
  assert.equal(await rep.locator('[data-md]').count(), 0, 'slid down again');
  await rep.getByRole('button', { name: 'Close the worker report' }).click();
  await rep.waitFor({ state: 'detached' });
  const kept = page.locator('[data-md]', { hasText: 'Shipped 4b33af2a.' });
  await kept.waitFor();
  assert.equal(await kept.locator('strong').textContent(), '4b33af2a', 'closed, it stays in the chat, drawn as Markdown');
  assert.equal(await page.getByText('Worker report', { exact: true }).count(), 1, 'under its own name');
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT worker-report-kept ' + (await page.screenshot()).toString('base64'));
  assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('p9-reports-closed')).length), 1, 'kept under the old screen\'s key');
  await page.reload();
  await composer.waitFor({ timeout: 15000 });
  await kept.waitFor();
  assert.equal(await rep.count(), 0, 'still closed after a reload');
  assert.deepEqual(errors, []);
});

test('/next: on a phone, a chat another chat started sits right under it, and a family with a running chat keeps its place', { timeout: 60000 }, async (t) => {
  const server = http.createServer(async (req, res) => {
    let f = path.join(distDir, new URL(req.url, 'http://x').pathname);
    try { if ((await stat(f)).isDirectory()) f = path.join(f, 'index.html'); res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); res.end(await readFile(f)); } catch { res.writeHead(404); res.end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  // Each child is newer than its parent, so by age alone it would be listed above it.
  const id = n => `${n}${n}${n}${n}${n}${n}${n}${n}-0000-4000-8000-000000000000`, at = (n, s) => ({ created: T0 + s, used: T0 + s });
  const list = [
    { id: id(1), provider: 'claude', title: 'Lead', folder: '/w', project: 'p1', state: 'idle', ...at(1, 1000) },
    { id: id(2), provider: 'claude', title: 'Worker one', folder: '/w', project: 'p1', state: 'idle', parent: id(1), ...at(2, 5000) },
    { id: id(3), provider: 'codex', title: 'Helper of one', folder: '/w', project: 'p1', state: 'idle', parent: id(2), ...at(3, 9000) },
    { id: id(4), provider: 'claude', title: 'Sprint', folder: '/w', project: 'p1', state: 'idle', ...at(4, 2000) },
    { id: id(5), provider: 'claude', title: 'Sprint worker', folder: '/w', project: 'p1', state: 'turn', parent: id(4), ...at(5, 8000) },
    { id: id(6), provider: 'claude', title: 'Gone lead', folder: '/w', project: 'p1', state: 'idle', archived: true, ...at(6, 500) },
    { id: id(7), provider: 'claude', title: 'Left on its own', folder: '/w', project: 'p1', state: 'idle', parent: id(6), ...at(7, 7000) },
  ];
  await page.addInitScript(list => {
    window.p9 = {
      chat: async (action, body) => {
        if (action === 'list') return { status: 200, body: { conversations: list, lists: {} } };
        if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: 'P9 · Event Horizon', folder: '/w' }] } };
        if (action === 'events' && body.only) return { status: 200, body: { events: [], cursor: 0 } };
        return new Promise(() => {});
      },
    };
  }, list);
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  await page.getByRole('button', { name: 'Open threads sidebar' }).click({ timeout: 15000 });
  await page.locator('[data-slot="sidebar-thread-card"]').first().waitFor({ timeout: 15000 });
  const rows = slot => page.evaluate(s => [...document.querySelectorAll(`[data-slot="${s}"] [data-slot="sidebar-thread"]`)]
    .map(r => [r.querySelector('[data-slot="sidebar-thread-card"]').textContent.match(/Lead|Worker one|Helper of one|Sprint worker|Sprint|Left on its own/)[0], Number(r.dataset.depth ?? 0)]), slot);
  // One list, newest family head first: a child under its parent, a grandchild under that; a chat whose parent is
  // archived stands on its own; the running worker does not lift its family.
  const all = await rows('sidebar-chats');
  assert.deepEqual(all, [['Left on its own', 0], ['Sprint', 0], ['Sprint worker', 1], ['Lead', 0], ['Worker one', 1], ['Helper of one', 2]]);
  const lead = all.findIndex(([n]) => n === 'Lead');
  // Indented on screen, one step each.
  const left = await page.evaluate(() => [...document.querySelectorAll('[data-slot="sidebar-chats"] [data-slot="sidebar-thread"]')].map(r => Math.round(r.getBoundingClientRect().left)));
  const steps = [left[lead + 1] - left[lead], left[lead + 2] - left[lead + 1]];
  assert.ok(steps.every(s => s >= 11 && s <= 13), `one 12 px step in for each level (${steps})`);
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT phone-family ' + (await page.screenshot()).toString('base64'));
  assert.deepEqual(errors, []);
});

test('/next: a worker chat has Notes, its notes file read again each time it opens, with the old words for no file and a failed read', { timeout: 60000 }, async (t) => {
  const server = http.createServer(async (req, res) => {
    let f = path.join(distDir, new URL(req.url, 'http://x').pathname);
    try { if ((await stat(f)).isDirectory()) f = path.join(f, 'index.html'); res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); res.end(await readFile(f)); } catch { res.writeHead(404); res.end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1100, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message)); page.on('console', m => m.type() === 'error' && errors.push('console: ' + m.text()));
  const history = [ev(1, A, 'user', { text: 'Build it' }), chunk(2, A, 'Done.'), ev(3, A, 'turn-end', { stopReason: 'end_turn' })];
  const list = LIST.map(c => c.id === A ? { ...c, title: 'Builder', parent: B } : c);
  await page.addInitScript(({ list, history }) => {
    window.__notes = { status: 200, body: { text: '## Now\n- doing: the header\n\n## Log\n- 04:10 tests green' } }; window.__asked = [];
    window.p9 = {
      chat: async (action, body) => {
        if (action === 'list') return { status: 200, body: { conversations: list, lists: {} } };
        if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: 'P9 · Event Horizon', folder: '/w' }] } };
        if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: 3 } };
        if (action === 'events' && body.only) return { status: 200, body: { events: history.filter(e => body.only.includes(e.conversation)), cursor: 3 } };
        if (action === 'notes') { window.__asked.push(body.id); if (window.__notes === 'throw') throw new Error('gone'); return window.__notes; }
        return new Promise(() => {});
      },
    };
  }, { list, history });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  await page.locator('[data-reply]').first().waitFor({ timeout: 15000 });
  const btn = page.locator('[data-slot="notes-button"]'), dlg = page.locator('[data-slot="worker-notes"]'), text = dlg.locator('[data-notes-text]');
  assert.equal(await btn.getAttribute('title'), "This worker's notes file, read-only");
  await btn.click();
  await dlg.getByText('Notes · Builder', { exact: true }).waitFor();
  await page.waitForFunction(() => document.querySelector('[data-notes-text]')?.textContent.includes('tests green'));
  assert.equal(await text.textContent(), '## Now\n- doing: the header\n\n## Log\n- 04:10 tests green', 'the file as it is, read-only text');
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT worker-notes ' + (await page.screenshot()).toString('base64'));
  await page.keyboard.press('Escape');
  await dlg.waitFor({ state: 'detached' });
  // Read again on each open: the file changed, then is gone, then the read fails.
  for (const [answer, want] of [[{ status: 200, body: { text: '## Now\n- doing: the dialog' } }, '## Now\n- doing: the dialog'],
    [{ status: 200, body: { text: '' } }, '(empty)'], [{ status: 404, body: { error: 'no-notes' } }, 'This worker has no notes file yet.'],
    [{ status: 500, body: { error: 'EACCES' } }, 'The notes could not be read.'], ['throw', 'The notes could not be read.']]) {
    await page.evaluate((a) => { window.__notes = a; }, answer);
    await btn.click();
    await page.waitForFunction((w) => document.querySelector('[data-notes-text]')?.textContent === w, want);
    await dlg.getByRole('button', { name: 'Close' }).click();
    await dlg.waitFor({ state: 'detached' });
  }
  assert.deepEqual(await page.evaluate(() => window.__asked), [A, A, A, A, A, A], 'one read per open, for this chat');
  // A chat with no parent has no Notes.
  await page.getByText('Old chat', { exact: true }).click();
  await page.waitForFunction(() => !document.querySelector('[data-slot="notes-button"]'));
  assert.deepEqual(errors, []);
});


// The live Files panel: the Current project's tree (a linked project by its folder, a P9 project by its id), search, the
// Workspace scope kept, and a file in the modal editor: save, the changed-on-disk choices, a refused save's words, Discard,
// an image and a project's own file read-only. The page reads only through window.p9.mission.
test('/next: the live Files panel browses the project, opens a file in the editor, saves, handles a disk change, shows an image and a read-only project file', { timeout: 60000 }, async (t) => {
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
  const P3 = '44444444-4444-4444-8444-444444444444';
  const list = LIST.map(c => c.id === B ? { ...c, project: P3 } : c);
  await page.addInitScript(({ list, history, P3 }) => {
    window.__saves = []; window.__answers = [];
    window.__disk = { 'proj/README.md': { content: '# Hi\nline two\n', hash: 'h1' }, 'proj/src/a.txt': { content: 'aaa', hash: 'a1' }, 'top.md': { content: 'top', hash: 't1' } };
    const L = { 'list:proj': [{ name: 'src', dir: true }, { name: 'README.md', dir: false }, { name: 'logo.png', dir: false }],
      'list:proj/src': [{ name: 'a.txt', dir: false }], 'list:': [{ name: 'proj', dir: true }, { name: 'top.md', dir: false }], 'projectList:': [{ name: 'plan.md', dir: false }] };
    window.p9 = {
      chat: async (action, body) => {
        if (action === 'list') return { status: 200, body: { conversations: list, lists: {} } };
        if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: 'P9 · Event Horizon', work: { kind: 'linked', folder: 'proj' } }, { id: P3, name: 'Plans', work: { kind: 'p9', folder: null } }] } };
        if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: 8 } };
        if (action === 'events' && body.only) return { status: 200, body: { events: history.filter(e => body.only.includes(e.conversation)), cursor: 8 } };
        return new Promise(() => {});
      },
      mission: async (action, body) => {
        if (action === 'list' || action === 'projectList') { const e = L[action + ':' + body.path]; return e ? { status: 200, body: { entries: e } } : { status: 404, body: { error: 'ENOENT' } }; }
        if (action === 'read') return window.__disk[body.path] ? { status: 200, body: window.__disk[body.path] } : { status: 404, body: { error: 'not-found' } };
        if (action === 'projectRead') return body.project === P3 && body.path === 'plan.md' ? { status: 200, body: { content: 'the plan', hash: 'p1' } } : { status: 404, body: { error: 'not-found' } };
        if (action === 'image') return { status: 200, body: { mimeType: 'image/png', data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==' } };
        if (action === 'save') { window.__saves.push(body); const a = window.__answers.shift(); return a === 'hold' ? new Promise(r => { window.__release = r; }) : a; }
        return { status: 400, body: { error: 'request-refused' } };
      },
    };
  }, { list, history: HISTORY, P3 });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  await page.locator('[data-reply]').first().waitFor({ timeout: 15000 });
  const panel = page.locator('[data-slot="files-panel"]'), where = panel.locator('[data-slot="files-where"]');
  const ed = page.locator('[data-slot="file-editor"]'), text = ed.locator('[data-slot="file-text"]'), foot = ed.locator('[data-slot="file-foot"]');
  const toast = (w) => page.locator('[data-slot="toast-title"]', { hasText: w }).first().waitFor();
  // The folder button opens the panel on the chat's project folder; a folder is read when opened; search keeps matching files.
  await page.click('[data-slot="workspace-folder-btn"]');
  await where.getByText('proj', { exact: true }).waitFor();
  await panel.locator('[data-dir="proj/src"]').click();
  await panel.locator('[data-file="proj/src/a.txt"]').waitFor();
  await panel.getByLabel('Search files').fill('read');
  await panel.locator('[data-file="proj/src/a.txt"]').waitFor({ state: 'detached' });
  assert.ok(await panel.locator('[data-file="proj/README.md"]').isVisible(), 'a matching file stays');
  await panel.getByLabel('Search files').fill('');
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT files-panel ' + (await page.screenshot()).toString('base64'));
  // A file opens in the editor with its text; an edit is a draft, Ctrl S saves it with the hash it was read with.
  await panel.locator('[data-file="proj/README.md"]').click();
  await ed.waitFor();
  await page.waitForFunction(() => document.querySelector('[data-slot="file-text"]')?.value === '# Hi\nline two\n');
  assert.equal(await panel.locator('[data-file="proj/README.md"]').getAttribute('aria-current'), 'true', 'the open file is marked in the tree');
  // The first save's answer carries the text the daemon wrote (another than the one sent): the editor shows it, saved.
  await page.evaluate(() => window.__answers.push({ status: 200, body: { hash: 'h2', content: '# Hi\nmine, as written\n' } }, { status: 409, body: { diskContent: 'disk text', diskHash: 'h3' } },
    { status: 409, body: { diskContent: 'disk again', diskHash: 'h4' } }, { status: 200, body: { hash: 'h5' } }, { status: 500, body: { error: 'EACCES' } }));
  await text.fill('# Hi\nmine\n');
  await foot.getByText('draft', { exact: true }).waitFor();
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT files-editor ' + (await page.screenshot()).toString('base64'));
  await text.press('Control+s');
  await toast('Saved proj/README.md');
  await foot.getByText('saved', { exact: true }).waitFor();
  assert.equal(await text.inputValue(), '# Hi\nmine, as written\n', 'the editor shows the text the file holds');
  // Changed on disk: the bar says so; Load disk version takes the disk's text and hash.
  await text.fill('second');
  await text.press('Control+s');
  await toast('proj/README.md changed on disk since you opened it. Your text is still here.');
  const bar = ed.locator('[data-slot="file-conflict"]');
  await bar.getByText('Changed on disk since you opened it. Your text is still here.').waitFor();
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT files-conflict ' + (await page.screenshot()).toString('base64'));
  await bar.getByRole('button', { name: 'Load disk version' }).click();
  await bar.waitFor({ state: 'detached' });
  assert.equal(await text.inputValue(), 'disk text');
  // Again, then Save mine over it saves with the disk's hash.
  await text.fill('third');
  await text.press('Control+s');
  await bar.getByRole('button', { name: 'Save mine over it' }).click();
  await bar.waitFor({ state: 'detached' });
  // A refused save says why, in words, and keeps the text; Discard reads the file again.
  await text.fill('fourth');
  await text.press('Control+s');
  await toast('Could not save proj/README.md: no permission to write it (EACCES). Your text is still here.');
  assert.equal(await text.inputValue(), 'fourth');
  assert.deepEqual(await page.evaluate(() => window.__saves), [
    { path: 'proj/README.md', hash: 'h1', content: '# Hi\nmine\n' }, { path: 'proj/README.md', hash: 'h2', content: 'second' },
    { path: 'proj/README.md', hash: 'h3', content: 'third' }, { path: 'proj/README.md', hash: 'h4', content: 'third' },
    { path: 'proj/README.md', hash: 'h5', content: 'fourth' }]);
  await foot.getByRole('button', { name: 'Discard' }).click();
  await page.waitForFunction(() => document.querySelector('[data-slot="file-text"]')?.value === '# Hi\nline two\n');
  await page.keyboard.press('Escape');
  await ed.waitFor({ state: 'detached' });
  // A clean file changed on disk meanwhile opens as it is now, not as it was first read.
  await page.evaluate(() => { window.__disk['proj/README.md'] = { content: 'an agent wrote this', hash: 'h6' }; });
  await panel.locator('[data-file="proj/README.md"]').click();
  await page.waitForFunction(() => document.querySelector('[data-slot="file-text"]')?.value === 'an agent wrote this');
  // A save's answer that lands after another file opened stays off that file: no bar, and its draft is kept.
  await page.evaluate(() => window.__answers.push('hold'));
  await text.fill('late');
  await text.press('Control+s');
  await page.waitForFunction(() => window.__release);
  await page.keyboard.press('Escape');
  await ed.waitFor({ state: 'detached' });
  await panel.locator('[data-file="proj/src/a.txt"]').click();
  await page.waitForFunction(() => document.querySelector('[data-slot="file-text"]')?.value === 'aaa');
  await text.fill('b draft');
  await page.evaluate(() => window.__release({ status: 409, body: { diskContent: 'README on disk', diskHash: 'h7' } }));
  await toast('proj/README.md changed on disk since you opened it. Your text is still here.');
  assert.equal(await ed.locator('[data-slot="file-conflict"]').count(), 0, 'the other file shows no conflict bar');
  assert.equal(await text.inputValue(), 'b draft');
  await page.keyboard.press('Escape');
  await ed.waitFor({ state: 'detached' });
  // An image shows read-only.
  await panel.locator('[data-file="proj/logo.png"]').click();
  await ed.locator('img[src^="data:image/png;base64,"]').waitFor();
  assert.ok(await foot.getByText('Read-only', { exact: true }).isVisible());
  await page.keyboard.press('Escape');
  await ed.waitFor({ state: 'detached' });
  // The Workspace scope lists the workspace and is kept.
  await panel.getByRole('button', { name: 'Workspace' }).click();
  await where.getByText('Workspace', { exact: true }).waitFor();
  await panel.locator('[data-file="top.md"]').waitFor();
  assert.equal(await page.evaluate(() => localStorage.getItem('eh-file-scope')), 'workspace');
  await panel.getByRole('button', { name: 'Current project' }).click();
  // A chat in a P9 project: its own files, by id, read-only.
  await page.getByText('Old chat', { exact: true }).click();
  await where.getByText('Plans / files', { exact: true }).waitFor();
  await panel.locator(`[data-file=":project-files/${P3}/plan.md"]`).click();
  await page.waitForFunction(() => document.querySelector('[data-slot="file-text"]')?.value === 'the plan');
  assert.equal(await text.getAttribute('readonly'), '', 'a project file is read-only');
  assert.ok(await foot.getByText('Read-only', { exact: true }).isVisible());
  await ed.getByText('plan.md', { exact: true }).first().waitFor();
  // At phone width the panel is in the cards' drawer, and the editor opens over it.
  await page.keyboard.press('Escape');
  await ed.waitFor({ state: 'detached' });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole('button', { name: 'Open workspace panels' }).click();
  await panel.locator(`[data-file=":project-files/${P3}/plan.md"]`).click();
  await page.waitForFunction(() => document.querySelector('[data-slot="file-text"]')?.value === 'the plan'
    && document.querySelector('[data-slot="file-editor"]').getAnimations().every(a => a.playState === 'finished'));
  assert.ok(await text.isVisible(), 'the editor shows over the drawer');
  // A refused save's notice leaves the editor's Save and Discard in reach.
  await page.keyboard.press('Escape');
  await ed.waitFor({ state: 'detached' });
  if (!(await panel.isVisible())) await page.getByRole('button', { name: 'Open workspace panels' }).click();
  await panel.getByRole('button', { name: 'Workspace' }).click();
  await panel.locator('[data-file="top.md"]').click();
  await page.waitForFunction(() => document.querySelector('[data-slot="file-text"]')?.value === 'top');
  await page.evaluate(() => window.__answers.push({ status: 500, body: { error: 'EACCES' } }));
  await text.fill('top, edited');
  await text.press('Control+s');
  await toast('Could not save top.md: no permission to write it (EACCES). Your text is still here.');
  await foot.getByRole('button', { name: 'Save' }).click({ trial: true, timeout: 3000 });
  await foot.getByRole('button', { name: 'Discard' }).click({ trial: true, timeout: 3000 });
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT files-editor-phone ' + (await page.screenshot()).toString('base64'));
  assert.deepEqual(errors, []);
});

// The Files panel's New file, New folder, rename and delete: each one guarded route through window.p9.mission (fileMake,
// fileRename, fileRemove), a name with a slash or .. refused before it is sent, the route's refusal shown in words in the
// ask, one request per click, delete asked first and sent with the hash of the bytes read just then, a draft moved with its
// file's new name, and none of it on a project's own files.
test('/next Files panel: New file, New folder, rename and delete go through the guarded routes, ask first and show refusals', { timeout: 60000 }, async (t) => {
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
  const P3 = '44444444-4444-4444-8444-444444444444', PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
  const list = LIST.map(c => c.id === B ? { ...c, project: P3 } : c);
  await page.addInitScript(({ list, history, P3, PNG }) => {
    window.__calls = []; window.__answers = [];
    window.__dirs = { proj: [{ name: 'src', dir: true }, { name: 'README.md', dir: false }, { name: 'logo.png', dir: false }], 'proj/src': [], '': [{ name: 'proj', dir: true }] };
    window.__disk = { 'proj/README.md': { content: '# Hi', hash: 'a'.repeat(64) } };
    const parent = (p) => p.split('/').slice(0, -1).join('/'), base = (p) => p.split('/').pop();
    window.p9 = {
      chat: async (action, body) => {
        if (action === 'list') return { status: 200, body: { conversations: list, lists: {} } };
        if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: 'P9 · Event Horizon', work: { kind: 'linked', folder: 'proj' } }, { id: P3, name: 'Plans', work: { kind: 'p9', folder: null } }] } };
        if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: 8 } };
        if (action === 'events' && body.only) return { status: 200, body: { events: history.filter(e => body.only.includes(e.conversation)), cursor: 8 } };
        return new Promise(() => {});
      },
      mission: async (action, body) => {
        if (action === 'list') return window.__dirs[body.path] ? { status: 200, body: { entries: window.__dirs[body.path] } } : { status: 404, body: { error: 'not-found' } };
        if (action === 'projectList') return { status: 200, body: { entries: [{ name: 'plan.md', dir: false }] } };
        if (action === 'read') return window.__disk[body.path] ? { status: 200, body: window.__disk[body.path] } : { status: 404, body: { error: 'not-found' } };
        if (action === 'image') return { status: 200, body: { mimeType: 'image/png', data: PNG } };
        if (!action.startsWith('file')) return { status: 400, body: { error: 'request-refused' } };
        window.__calls.push([action, body]);
        const a = window.__answers.shift();
        if (a === 'hold') return new Promise(r => { window.__release = r; });
        if (a) return a;
        const dir = window.__dirs[parent(body.path)];
        if (action === 'fileMake') { dir.push({ name: base(body.path), dir: body.folder }); if (body.folder) window.__dirs[body.path] = []; return { status: 201, body: { kind: 'created' } }; }
        if (action === 'fileRename') { dir.find(e => e.name === base(body.path)).name = base(body.to); window.__disk[body.to] = window.__disk[body.path]; return { status: 200, body: { kind: 'moved' } }; }
        dir.splice(dir.findIndex(e => e.name === base(body.path)), 1);
        return { status: 200, body: { kind: 'removed' } };
      },
    };
  }, { list, history: HISTORY, P3, PNG });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  await page.locator('[data-reply]').first().waitFor({ timeout: 15000 });
  const panel = page.locator('[data-slot="files-panel"]'), where = panel.locator('[data-slot="files-where"]');
  const ask = page.locator('[data-slot="file-name-ask"]'), name = ask.getByRole('textbox', { name: 'Name' }), note = ask.locator('[data-slot="file-ask-note"]');
  const del = page.locator('[data-slot="file-delete-ask"]');
  const calls = () => page.evaluate(() => window.__calls);
  const menu = async (p, item) => { await panel.locator(`[data-file="${p}"], [data-dir="${p}"]`).hover(); await panel.getByRole('button', { name: 'More for ' + p.split('/').pop() }).click(); await page.getByRole('menuitem', { name: item }).click(); };
  await page.click('[data-slot="workspace-folder-btn"]');
  await where.getByText('proj', { exact: true }).waitFor();
  await panel.locator('[data-file="proj/README.md"]').waitFor();
  // New file in the shown folder: a slash or .. is refused before anything is sent; a good name is made and listed.
  await panel.getByRole('button', { name: 'New file' }).click();
  // A name over 255 bytes (100 three-byte characters) is refused too: file systems count bytes, not characters.
  for (const bad of ['a/b.md', '..', 'a\\b', '語'.repeat(100)]) {
    await name.fill(bad);
    await ask.getByRole('button', { name: 'Create' }).click();
    await note.getByText(/one name, with no \/ or \\/).waitFor();
  }
  assert.deepEqual(await calls(), [], 'a bad name never reaches the route');
  await name.fill('new.md');
  await ask.getByRole('button', { name: 'Create' }).click();
  await ask.waitFor({ state: 'detached' });
  await panel.locator('[data-file="proj/new.md"]').waitFor();
  // New folder from a folder's menu: made inside it, and the folder opens to show it.
  await menu('proj/src', 'New folder…');
  await name.fill('lib');
  await ask.getByRole('button', { name: 'Create' }).click();
  await panel.locator('[data-dir="proj/src/lib"]').waitFor();
  assert.deepEqual(await calls(), [['fileMake', { path: 'proj/new.md', folder: false }], ['fileMake', { path: 'proj/src/lib', folder: true }]]);
  // A double click sends one request.
  await page.evaluate(() => window.__answers.push('hold'));
  await panel.getByRole('button', { name: 'New folder' }).click();
  await name.fill('twice');
  await ask.getByRole('button', { name: 'Create' }).dblclick();
  await page.evaluate(() => window.__release({ status: 201, body: { kind: 'created' } }));
  await ask.waitFor({ state: 'detached' });
  assert.equal((await calls()).filter(([a, b]) => a === 'fileMake' && b.path === 'proj/twice').length, 1, 'one request for a double click');
  // A draft, then rename onto a taken name: the route's refusal shows in the ask, which stays open; then a free name.
  await panel.locator('[data-file="proj/README.md"]').click();
  const text = page.locator('[data-slot="file-text"]');
  await page.waitForFunction(() => document.querySelector('[data-slot="file-text"]')?.value === '# Hi');
  await text.fill('# Hi, draft');
  await page.keyboard.press('Escape');
  await page.locator('[data-slot="file-editor"]').waitFor({ state: 'detached' });
  await menu('proj/README.md', 'Rename…');
  assert.equal(await name.inputValue(), 'README.md', 'the rename starts from the name');
  await page.evaluate(() => window.__answers.push({ status: 409, body: { error: 'file-exists' } }));
  await name.fill('new.md');
  await ask.getByRole('button', { name: 'Rename' }).click();
  await note.getByText('Not renamed: that name is taken.').waitFor();
  await name.fill('NOTES.md');
  await ask.getByRole('button', { name: 'Rename' }).click();
  await panel.locator('[data-file="proj/NOTES.md"]').waitFor();
  assert.equal(await panel.locator('[data-file="proj/README.md"]').count(), 0);
  assert.deepEqual((await calls()).filter(([a]) => a === 'fileRename').at(-1), ['fileRename', { path: 'proj/README.md', to: 'proj/NOTES.md' }]);
  await panel.locator('[data-file="proj/NOTES.md"]').click();
  await page.waitForFunction(() => document.querySelector('[data-slot="file-text"]')?.value === '# Hi, draft');
  await page.keyboard.press('Escape');
  await page.locator('[data-slot="file-editor"]').waitFor({ state: 'detached' });
  // Delete asks first, says the draft goes too; Cancel sends nothing.
  await menu('proj/NOTES.md', 'Delete…');
  await del.getByText(/unsaved changes/).waitFor();
  await del.getByRole('button', { name: 'Cancel' }).click();
  assert.equal((await calls()).filter(([a]) => a === 'fileRemove').length, 0, 'Cancel deletes nothing');
  // A file changed on disk since it was read: refused, said in the ask; then deleted with the hash read just then.
  await menu('proj/NOTES.md', 'Delete…');
  await page.evaluate(() => window.__answers.push({ status: 409, body: { kind: 'changed' } }));
  await del.getByRole('button', { name: 'Delete' }).click();
  await del.getByText('Not deleted: it changed on disk since it was read.').waitFor();
  await del.getByRole('button', { name: 'Delete' }).click();
  await panel.locator('[data-file="proj/NOTES.md"]').waitFor({ state: 'detached' });
  assert.deepEqual((await calls()).filter(([a]) => a === 'fileRemove').at(-1), ['fileRemove', { path: 'proj/NOTES.md', hash: 'a'.repeat(64) }]);
  // A picture is deleted with the hash of its bytes.
  await menu('proj/logo.png', 'Delete…');
  await del.getByRole('button', { name: 'Delete' }).click();
  await panel.locator('[data-file="proj/logo.png"]').waitFor({ state: 'detached' });
  const { createHash } = await import('node:crypto');
  assert.deepEqual((await calls()).at(-1), ['fileRemove', { path: 'proj/logo.png', hash: createHash('sha256').update(Buffer.from(PNG, 'base64')).digest('hex') }]);
  // A folder's menu has no rename or delete (the routes act on one file).
  await panel.locator('[data-dir="proj/src"]').hover();
  await panel.getByRole('button', { name: 'More for src' }).click();
  await page.getByRole('menuitem').first().waitFor();
  assert.deepEqual(await page.getByRole('menuitem').allInnerTexts(), ['New file…', 'New folder…']);
  await page.keyboard.press('Escape');
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT files-edit ' + (await page.screenshot()).toString('base64'));
  // A project's own files: no New buttons, no menus.
  await page.getByText('Old chat', { exact: true }).click();
  await where.getByText('Plans / files', { exact: true }).waitFor();
  await panel.locator(`[data-file=":project-files/${P3}/plan.md"]`).waitFor();
  assert.equal(await panel.getByRole('button', { name: /^(New file|New folder|More for)/ }).count(), 0, 'a project\'s own files are not changed here');
  assert.deepEqual(errors, []);
});

// The Files panel's own Send files (the old screen's #xferBtn): the shown folder goes to the same folder on the remote, through
// move.tsx's files ask (with the Syncthing warning), the send's bar, and Sent / Nothing to send / a refusal's words. Only on
// the desktop's local window, never for a project's own files; the move chunk loads on the first press.
test('/next Files panel: Send files asks, sends with its bar, says what was sent, and is shown only for a local desktop folder', { timeout: 60000 }, async (t) => {
  const server = http.createServer(async (req, res) => {
    let f = path.join(distDir, new URL(req.url, 'http://x').pathname);
    try { if ((await stat(f)).isDirectory()) f = path.join(f, 'index.html'); res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); res.end(await readFile(f)); } catch { res.writeHead(404); res.end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const errors = [];
  const P3 = '44444444-4444-4444-8444-444444444444';
  const list = LIST.map(c => c.id === B ? { ...c, project: P3 } : c);
  const plan = { id: '55555555-5555-4555-8555-555555555555', host: 'box', folder: 'proj', kind: 'conflict', asked: 2, deletes: 1, send: 3, sendBytes: 3 * 1048576, same: 10,
    syncthing: { laptop: [], server: ['docs'] }, summary: { laptopNewer: 1, serverNewer: 1 }, list: [{ path: 'a.txt', text: 'newer here' }], deleteList: ['gone.txt'] };
  const open = async (xfer, status = null) => {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    const scripts = [];
    page.on('request', q => q.url().endsWith('.js') && scripts.push(q.url()));
    page.on('pageerror', e => errors.push(e.message)); page.on('console', m => m.type() === 'error' && errors.push('console: ' + m.text()));
    await page.addInitScript(({ list, history, P3, plan, xfer, status }) => {
      window.__calls = []; window.__plan = plan; window.__run = 'hold'; window.__xfer = null;
      const keep = (name, answer) => async (...args) => { window.__calls.push([name, ...args]); return answer(...args); };
      window.p9 = {
        chat: async (action, body) => {
          if (action === 'list') return { status: 200, body: { conversations: list, lists: {} } };
          if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: 'P9 · Event Horizon', work: { kind: 'linked', folder: 'proj' } }, { id: P3, name: 'Plans', work: { kind: 'p9', folder: null } }] } };
          if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: 8 } };
          if (action === 'events' && body.only) return { status: 200, body: { events: history.filter(e => body.only.includes(e.conversation)), cursor: 8 } };
          return new Promise(() => {});
        },
        mission: keep('mission', (action, body) => action === 'list' ? { status: 200, body: { entries: [{ name: 'README.md', dir: false }] } } : action === 'projectList' ? { status: 200, body: { entries: [] } } : { status: 400, body: { error: 'request-refused' } }),
        server: keep('server', (...a) => a.length ? { ok: true } : { host: null, last: 'box' }),
        sendToServer: keep('sendToServer', () => ({ status: 200, body: {} })), cancelMove: async () => ({ ok: true }), onMove: () => {},
      };
      if (status) window.p9.getStatus = async () => status;
      if (xfer) Object.assign(window.p9, {
        xferPlan: keep('xferPlan', (...a) => typeof window.__plan === 'function' ? window.__plan(...a) : window.__plan),
        xferFolders: keep('xferFolders', async (kind) => kind === 'folders' ? { status: 403, body: { error: 'unrestricted-only' } } : { status: 200, body: { entries: [{ name: 'app', dir: true }] } }),
        xferRun: keep('xferRun', () => window.__run === 'hold' ? new Promise(r => { window.__done = r; }) : window.__run),
        onXfer: (fn) => { window.__xfer = fn; },
      });
    }, { list, history: HISTORY, P3, plan, xfer, status });
    await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
    await page.locator('[data-reply]').first().waitFor({ timeout: 15000 });
    await page.click('[data-slot="workspace-folder-btn"]');
    await page.locator('[data-slot="files-panel"] [data-slot="files-where"]').getByText('proj', { exact: true }).waitFor();
    return { page, scripts };
  };
  const calls = (page, name) => page.evaluate(n => window.__calls.filter(c => c[0] === n).map(c => c.slice(1)), name);
  const chunk = scripts => scripts.filter(u => /\/move\.[^/]*\.js$/.test(u)).length;

  const { page, scripts } = await open(true);
  const panel = page.locator('[data-slot="files-panel"]'), btn = panel.locator('[data-slot="files-send"]'), ask = page.locator('[data-slot="xfer-ask"]');
  await btn.waitFor();
  assert.equal(await btn.textContent(), 'Send files');
  assert.match(await btn.getAttribute('title'), /^Copy proj to the same folder on box over P9's own tunnel/);
  assert.equal(chunk(scripts), 0, 'the move chunk waits for the first press');
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT files-send-button ' + (await page.screenshot()).toString('base64'));

  // A plan that asks: the files that differ, the delete and the Syncthing warning; no "the chat moves".
  await btn.click();
  await ask.getByText('Files changed on both sides', { exact: true }).waitFor();
  assert.equal(chunk(scripts), 1);
  assert.deepEqual(await calls(page, 'xferPlan'), [['proj']]);
  assert.ok(await ask.getByText('proj on box: 3 files to send (3.0 MiB).', { exact: true }).isVisible());
  assert.match(await ask.locator('[data-xfer-syncthing]').innerText(), /Syncthing already syncs this folder.*docs \(server\)/s);
  assert.equal(await btn.isDisabled(), true, 'one send at a time from the panel');
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT files-send-ask ' + (await page.screenshot()).toString('base64'));
  await ask.getByRole('checkbox', { name: /Delete on the remote too/ }).click();
  await ask.getByRole('button', { name: 'Keep the remote\'s' }).click();
  // The send: its bar from main's p9:xfer events (another send's are not drawn), then what was done.
  await ask.getByText('Sending to box', { exact: true }).waitFor();
  assert.deepEqual(await calls(page, 'xferRun'), [[plan.id, 'server', true]]);
  assert.equal(await calls(page, 'sendToServer').then(c => c.length), 0, 'no chat moves');
  await page.evaluate(id => { window.__xfer({ id: 'other', sent: 9, total: 10 }); window.__xfer({ id, sent: 1048576, total: 2621440 }); }, plan.id);
  await ask.getByText('1.0 MiB of 2.5 MiB', { exact: true }).waitFor();
  const reads = (await calls(page, 'mission')).filter(c => c[0] === 'list').length;
  await page.evaluate(() => window.__done({ sent: 2, received: 1, deletedOnServer: 1, deletedHere: 0, kept: 1 }));
  await ask.getByText('Sent', { exact: true }).waitFor();
  assert.ok(await ask.getByText('2 sent, 1 taken from the remote, 1 deleted on the remote, 1 old copy kept in recovery.', { exact: true }).isVisible());
  await page.waitForFunction(n => window.__calls.filter(c => c[0] === 'mission' && c[1] === 'list').length > n, reads);
  assert.equal(await btn.isDisabled(), false);
  await ask.getByRole('button', { name: 'Close' }).click();
  await ask.waitFor({ state: 'detached' });

  // Nothing to ask and nothing to send: said so, nothing run.
  await page.evaluate(p => { window.__plan = { ...p, asked: 0, deletes: 0, send: 0, syncthing: { laptop: [], server: [] } }; }, plan);
  await btn.click();
  await ask.getByText('Nothing to send', { exact: true }).waitFor();
  assert.ok(await ask.getByText('proj on box already matches this computer (10 files the same).', { exact: true }).isVisible());
  await ask.getByRole('button', { name: 'Close' }).click();
  // Nothing to ask: sent at once; a limit's refusal names its Setting.
  await page.evaluate(p => { window.__plan = { ...p, asked: 0, deletes: 0, syncthing: { laptop: [], server: [] } }; window.__run = { error: 'limit', setting: 'fileMiB', message: 'One file is over the 512 MiB limit.' }; }, plan);
  await btn.click();
  await ask.getByText('One file is over the 512 MiB limit.', { exact: true }).waitFor();
  assert.deepEqual((await calls(page, 'xferRun')).at(-1), [plan.id, null, false]);
  assert.equal(await ask.getByRole('button', { name: 'Open Settings' }).count(), 1);
  await ask.getByRole('button', { name: 'Close' }).click();
  // A plan main refuses: its words.
  await page.evaluate(() => { window.__plan = { error: 'no-server', message: 'No remote yet: add one in Settings > Remote Connect first.' }; });
  await btn.click();
  await ask.getByText('No remote yet: add one in Settings > Remote Connect first.', { exact: true }).waitFor();
  await ask.getByRole('button', { name: 'Close' }).click();
  // While main plans, a dialog says so. A folder the remote lacks: the server folder picker, then the plan again to the folder picked.
  await page.evaluate(p => { window.__plan = (folder, to) => new Promise(r => { window.__planned = () => r(to !== undefined ? { ...p, asked: 0, deletes: 0, send: 0, syncthing: { laptop: [], server: [] } }
    : { error: 'pick-folder', message: 'The remote has no folder proj.' }); }); }, plan);
  await btn.click();
  await ask.getByText('Checking proj…', { exact: true }).waitFor();
  await page.evaluate(() => window.__planned());
  const pick = page.locator('[data-slot="remote-folders"]');
  await pick.getByText('Choose where the files go on the remote', { exact: true }).waitFor();
  await pick.getByText('The remote has no folder proj.', { exact: true }).waitFor();
  await pick.getByRole('button', { name: 'Select' }).click();
  await ask.getByText('Checking proj…', { exact: true }).waitFor(); // the plan again, with the folder picked, says so too
  await page.evaluate(() => window.__planned());
  await ask.getByText('Nothing to send', { exact: true }).waitFor();
  assert.equal((await calls(page, 'xferPlan')).at(-1).length, 2, 'the plan again, with the folder picked');
  await ask.getByRole('button', { name: 'Close' }).click();
  // A P9 project's own files: no Send files.
  await page.getByText('Old chat', { exact: true }).click();
  await panel.locator('[data-slot="files-where"]').getByText('Plans / files', { exact: true }).waitFor();
  assert.equal(await btn.count(), 0, 'not for a project\'s own files');
  await page.locator('[data-slot="sidebar-thread-card"]', { hasText: 'Deploy check' }).click();
  await btn.waitFor();
  // At phone width the panel is in the cards' drawer, as in the Files panel test.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole('button', { name: 'Open workspace panels' }).click();
  await btn.waitFor();
  await page.evaluate(() => Promise.allSettled(document.getAnimations().map((x) => x.finished))); // the drawer fades in
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT files-send-phone ' + (await page.screenshot()).toString('base64'));
  await page.close();
  // A window with no Send files bridge (the phone's, or an old main): no button.
  const other = await open(false);
  await other.page.locator('[data-slot="files-panel"] [data-slot="file-tree"]').waitFor();
  assert.equal(await other.page.locator('[data-slot="files-send"]').count(), 0);
  await other.page.close();
  // A window on the remote (Remote mode): its files are the remote's own, so no Send files.
  const there = await open(true, { status: 'ok', mode: 'server', host: 'box' });
  await there.page.locator('[data-slot="files-panel"] [data-slot="file-tree"]').waitFor();
  await there.page.locator('[data-slot="files-send"]').waitFor({ state: 'detached', timeout: 5000 }); // gone once the status says Remote mode
  await there.page.close();
  assert.deepEqual(errors, []);
});

// A path in a reply (chat-paths.mjs marks it; the daemon finds it through chatPaths) is a link; a click or Enter opens it in
// the Files editor: a workspace file by its path, a file outside the workspace by its real path, a project's own file
// read-only by its project. A path the daemon no longer finds says so and stops being a link; one it never found stays text.
test('/next: a path in a reply opens in the Files editor, at its line; one gone since the reply says so and stops being a link', { timeout: 60000 }, async (t) => {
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
  const P3 = '44444444-4444-4444-8444-444444444444';
  const list = LIST.map(c => c.id === A ? { ...c, project: P3 } : c);
  const history = [ev(1, A, 'user', { text: 'Where is it?' }),
    chunk(2, A, 'See `docs/plan.md`, `/srv/out/notes.txt`, `brief.md`, `old/gone.txt`, `docs/long.txt:30` and `not/here.md`.'), ev(3, A, 'turn-end', { stopReason: 'end_turn' }),
    chunk(4, B, 'Also `brief.md`.'), ev(5, B, 'turn-end', { stopReason: 'end_turn' })];
  await page.addInitScript(({ list, history, P3 }) => {
    window.__asked = []; window.__reads = [];
    window.__found = { 'docs/plan.md': { type: 'text', rel: 'docs/plan.md' }, '/srv/out/notes.txt': { type: 'text', real: '/srv/out/notes.txt' },
      'brief.md': { type: 'text', rel: 'brief.md', project: true }, 'old/gone.txt': { type: 'text', rel: 'old/gone.txt' }, 'docs/long.txt:30': { type: 'text', rel: 'docs/long.txt', line: 30 } };
    const disk = { 'docs/plan.md': 'the plan', '/srv/out/notes.txt': 'outside notes', 'docs/long.txt': Array.from({ length: 60 }, (_, i) => 'line ' + (i + 1)).join('\n') };
    window.p9 = {
      chat: async (action, body) => {
        if (action === 'list') return { status: 200, body: { conversations: list, lists: {} } };
        if (action === 'projects') return { status: 200, body: { projects: [{ id: P3, name: 'Plans', work: { kind: 'p9', folder: null } }] } };
        if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: 5 } };
        if (action === 'events' && body.only) return { status: 200, body: { events: history.filter(e => body.only.includes(e.conversation)), cursor: 5 } };
        if (action === 'chatPaths') { window.__asked.push([body.id, ...body.paths]); return { status: 200, body: { found: body.paths.filter(p => window.__found[p]).map(p => ({ text: p, real: '/w/' + p, ...window.__found[p] })) } }; }
        return new Promise(() => {});
      },
      mission: async (action, body) => {
        if (action === 'read' || action === 'projectRead') window.__reads.push([action, body.project ?? '', body.path]);
        if (action === 'read') return disk[body.path] !== undefined ? { status: 200, body: { content: disk[body.path], hash: 'h' } } : { status: 404, body: { error: 'not-found' } };
        if (action === 'projectRead') return body.project === P3 && body.path === 'brief.md' ? { status: 200, body: { content: 'the brief', hash: 'b' } } : { status: 404, body: { error: 'not-found' } };
        return new Promise(() => {});
      },
    };
  }, { list, history, P3 });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  const reply = page.locator('[data-reply]').first(), link = (p) => reply.locator(`[data-path-link][data-path="${p}"]`);
  const ed = page.locator('[data-slot="file-editor"]'), text = ed.locator('[data-slot="file-text"]');
  const toast = (w) => page.locator('[data-slot="toast-title"]', { hasText: w }).first().waitFor();
  await link('docs/plan.md').waitFor({ timeout: 15000 });
  assert.deepEqual(await page.evaluate(() => window.__asked[0]), [A, 'docs/plan.md', '/srv/out/notes.txt', 'brief.md', 'old/gone.txt', 'docs/long.txt:30', 'not/here.md'], 'the reply\'s paths, asked once, for its chat');
  assert.equal(await reply.locator('[data-path="not/here.md"]').count(), 1, 'a path the daemon did not find is still marked');
  assert.equal(await link('not/here.md').count(), 0, '... but is no link');
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT reply-path-links ' + (await page.screenshot()).toString('base64'));
  // A workspace file opens by its path, in the editor.
  await link('docs/plan.md').click();
  await page.waitForFunction(() => document.querySelector('[data-slot="file-text"]')?.value === 'the plan');
  await ed.getByText('docs/plan.md', { exact: true }).first().waitFor();
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT reply-path-editor ' + (await page.screenshot()).toString('base64'));
  await page.keyboard.press('Escape');
  await ed.waitFor({ state: 'detached' });
  // Outside the workspace (Unrestricted mode): by its real path, opened with Enter.
  await link('/srv/out/notes.txt').focus();
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => document.querySelector('[data-slot="file-text"]')?.value === 'outside notes');
  await page.keyboard.press('Escape');
  await ed.waitFor({ state: 'detached' });
  // A project's own file: read by the chat's project, read-only.
  await link('brief.md').click();
  await page.waitForFunction(() => document.querySelector('[data-slot="file-text"]')?.value === 'the brief');
  assert.equal(await text.getAttribute('readonly'), '', 'a project file is read-only');
  await page.keyboard.press('Escape');
  await ed.waitFor({ state: 'detached' });
  // A path with a line: the editor opens with the cursor on that line, scrolled to it.
  await link('docs/long.txt:30').click();
  await page.waitForFunction(() => document.querySelector('[data-slot="file-text"]')?.value.startsWith('line 1\n'));
  const at = await text.evaluate(t => ({ line: t.value.slice(0, t.selectionStart).split('\n').length, top: t.scrollTop, focused: document.activeElement === t }));
  assert.equal(at.line, 30, 'the cursor is on line 30');
  assert.ok(at.top > 0 && at.focused, 'scrolled to it, in focus: ' + JSON.stringify(at));
  await page.keyboard.press('Escape');
  await ed.waitFor({ state: 'detached' });
  assert.deepEqual(await page.evaluate(() => window.__reads), [['read', '', 'docs/plan.md'], ['read', '', '/srv/out/notes.txt'], ['projectRead', P3, 'brief.md'], ['read', '', 'docs/long.txt']]);
  // Gone since the reply: the click asks again, says so, opens nothing, and the link goes.
  await page.evaluate(() => { delete window.__found['old/gone.txt']; });
  await link('old/gone.txt').click();
  await toast('old/gone.txt is not there any more.');
  await link('old/gone.txt').waitFor({ state: 'detached' });
  assert.equal(await ed.count(), 0, 'nothing opened');
  assert.deepEqual(await page.evaluate(() => window.__reads.length), 4, 'no read for a gone file');
  // A project's own file in a chat the store has outside any project (it left its project since): it says so, opens nothing.
  await page.getByText('Old chat', { exact: true }).first().click();
  const other = page.locator('[data-reply]').first().locator('[data-path-link][data-path="brief.md"]');
  await other.waitFor({ timeout: 15000 });
  await other.click();
  await toast("brief.md is a project's own file, and this chat is not in a project any more.");
  assert.equal(await ed.count(), 0, 'nothing opened for it');
  assert.deepEqual(await page.evaluate(() => window.__reads.length), 4, 'no read for it');
  assert.deepEqual(errors, []);
});

// A long line in a file opened from a chat wraps, as on the old screen: no sideways scroll, and the gutter keeps one number per
// line, on the first row of each wrapped line, on the desktop and at a phone's width.
test('/next: a file opened from a chat wraps its long lines, with each line number on its first row, at 1440 and 390 wide and for a reopened draft', { timeout: 60000 }, async (t) => {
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
  const history = [ev(1, A, 'user', { text: 'Where is it?' }), chunk(2, A, 'See `docs/wide.txt`.'), ev(3, A, 'turn-end', { stopReason: 'end_turn' })];
  const wide = ['short one', 'a long line ' + 'that keeps going and going '.repeat(30) + 'end', 'third', 'x'.repeat(600), 'last'].join('\n');
  await page.addInitScript(({ list, history, wide }) => {
    window.p9 = {
      chat: async (action, body) => {
        if (action === 'list') return { status: 200, body: { conversations: list, lists: {} } };
        if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: 3 } };
        if (action === 'events' && body.only) return { status: 200, body: { events: history.filter(e => body.only.includes(e.conversation)), cursor: 3 } };
        if (action === 'chatPaths') return { status: 200, body: { found: body.paths.filter(p => p === 'docs/wide.txt').map(p => ({ text: p, real: '/w/' + p, type: 'text', rel: p })) } };
        return new Promise(() => {});
      },
      mission: async (action, body) => action === 'read' && body.path === 'docs/wide.txt' ? { status: 200, body: { content: wide, hash: 'h' } } : new Promise(() => {}),
    };
  }, { list: LIST, history, wide });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  const link = page.locator('[data-reply]').first().locator('[data-path-link][data-path="docs/wide.txt"]');
  await link.waitFor({ timeout: 15000 });
  const fits = async (shot, value = wide) => {
    await link.click();
    await page.waitForFunction((w) => document.querySelector('[data-slot="file-text"]')?.value === w, value);
    const ed = page.locator('[data-slot="file-editor"]');
    // The gutter is measured after the textarea is laid out; wait for its wrapped rows. A timeout falls through to the asserts
    // below, which say what is wrong (sideways overflow, or which gutter rows did not wrap).
    await page.waitForFunction(() => document.querySelector('[data-slot="file-editor"] pre').textContent.split('\n').length > 5, null, { timeout: 5000 }).catch(() => {});
    const got = await ed.evaluate((e) => {
      const ta = e.querySelector('[data-slot="file-text"]'), rows = e.querySelector('pre').textContent.split('\n');
      return { over: ta.scrollWidth - ta.clientWidth, numbers: rows.filter(Boolean), at: [2, 3, 4, 5].map(n => rows.indexOf(String(n))) };
    });
    assert.equal(got.over, 0, 'no sideways scroll: ' + JSON.stringify(got));
    assert.deepEqual(got.numbers, ['1', '2', '3', '4', '5'], 'one number per line, none added');
    assert.ok(got.at[1] > got.at[0] + 1 && got.at[3] > got.at[2] + 1, 'lines 2 and 4 wrap onto blank gutter rows: ' + JSON.stringify(got.at));
    await page.evaluate(() => Promise.allSettled(document.getAnimations().map((x) => x.finished))); // the dialog fades in
    if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT ' + shot + ' ' + (await page.screenshot()).toString('base64'));
    await page.keyboard.press('Escape');
    await ed.waitFor({ state: 'detached' });
  };
  await fits('chat-file-wrap-desktop');
  await page.setViewportSize({ width: 390, height: 844 });
  await fits('chat-file-wrap-phone');
  // A draft reopened: its text is there at once, and the gutter still wraps.
  await link.click();
  const text = page.locator('[data-slot="file-text"]');
  await page.waitForFunction((w) => document.querySelector('[data-slot="file-text"]')?.value === w, wide);
  await text.press('ControlOrMeta+End');
  await text.pressSequentially('!');
  await page.keyboard.press('Escape');
  await page.locator('[data-slot="file-editor"]').waitFor({ state: 'detached' });
  await fits('chat-file-wrap-draft', wide + '!');
  assert.deepEqual(errors, []);
});

// A folder in a reply opens the Files panel on Workspace with every folder down to it open; a pdf or another kind goes to
// main (window.p9.openFound), as on the old screen, with main's refusal as a toast. Without openFound (the phone, a
// browser) a pdf or another kind comes over in pieces and is shared, opened or downloaded there.
test('/next: a folder in a reply opens Files at it; a pdf or another kind goes to main, and opens on the phone without main', { timeout: 60000 }, async (t) => {
  const server = http.createServer(async (req, res) => {
    let f = path.join(distDir, new URL(req.url, 'http://x').pathname);
    try { if ((await stat(f)).isDirectory()) f = path.join(f, 'index.html'); res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); res.end(await readFile(f)); } catch { res.writeHead(404); res.end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const history = [ev(1, A, 'user', { text: 'Where?' }), chunk(2, A, 'See the folder `docs/deep/sub`, `doc.pdf`, `pack.zip`, `far.zip`, `big.pdf` and `slow.pdf`.'), ev(3, A, 'turn-end', { stopReason: 'end_turn' })];
  const open = async (main, host = 'far-host') => {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    const errors = []; page.on('pageerror', e => errors.push(e.message)); page.on('console', m => m.type() === 'error' && errors.push('console: ' + m.text()));
    await page.addInitScript(({ list, history, main, host }) => {
      window.__opened = []; localStorage.setItem('eh-file-scope', 'project'); sessionStorage.setItem('p9-csrf', 'token');
      const found = { 'docs/deep/sub': { type: 'dir', rel: 'docs/deep/sub' }, 'doc.pdf': { type: 'pdf', rel: 'doc.pdf' }, 'pack.zip': { type: 'other', rel: 'pack.zip' }, 'far.zip': { type: 'other', rel: 'far.zip' },
        'big.pdf': { type: 'pdf', rel: 'big.pdf' }, 'slow.pdf': { type: 'pdf', rel: 'slow.pdf' } };
      const tree = { '': ['docs/', 'top.txt'], docs: ['deep/'], 'docs/deep': ['sub/'], 'docs/deep/sub': ['in.txt'] };
      window.p9 = {
        chat: async (action, body) => {
          if (action === 'list') return { status: 200, body: { conversations: list, lists: {} } };
          if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: 3 } };
          if (action === 'events' && body.only) return { status: 200, body: { events: history.filter(e => body.only.includes(e.conversation)), cursor: 3 } };
          if (action === 'chatPaths') return { status: 200, body: { found: body.paths.filter(p => found[p]).map(p => ({ text: p, real: '/w/' + p, ...found[p] })) } };
          return new Promise(() => {});
        },
        mission: async (action, body) => action === 'list' && tree[body.path] ? { status: 200, body: { entries: tree[body.path].map(n => ({ name: n.replace('/', ''), dir: n.endsWith('/') })) } } : new Promise(() => {}),
        // pack.zip answers after 2 s, past the 1.5 s "copied here first" toast; server(): the remote main is on, or none.
        ...(main && { openFound: async (chat, text) => (window.__opened.push([chat, text]), text === 'pack.zip' && await new Promise(r => setTimeout(r, 2000)), window.__answered = (window.__answered ?? 0) + 1, text === 'far.zip' ? { opened: false, why: 'program' } : { opened: true }),
          server: async () => ({ host }) }),
      };
    }, { list: LIST, history, main, host });
    await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
    return { page, errors, link: (p) => page.locator('[data-reply]').first().locator(`[data-path-link][data-path="${p}"]`) };
  };
  const { page, errors, link } = await open(true);
  await link('docs/deep/sub').waitFor({ timeout: 15000 });
  await link('docs/deep/sub').click();
  const panel = page.locator('[data-slot="files-panel"]');
  await panel.locator('[data-file="docs/deep/sub/in.txt"]').waitFor({ timeout: 10000 });
  assert.deepEqual(await panel.locator('[data-dir]').evaluateAll(d => d.map(x => [x.dataset.dir, x.getAttribute('aria-expanded')])), [['docs', 'true'], ['docs/deep', 'true'], ['docs/deep/sub', 'true']], 'every folder down to it is open');
  assert.equal(await panel.locator('[data-slot="files-where"]').innerText(), 'Workspace', 'on the Workspace scope');
  assert.equal(await page.evaluate(() => localStorage.getItem('eh-file-scope')), 'project', 'the saved scope is left alone');
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT reply-folder-files ' + (await page.screenshot()).toString('base64'));
  await link('doc.pdf').click(); await link('pack.zip').focus(); await page.keyboard.press('Enter');
  await page.waitForFunction(() => window.__opened.length === 2);
  assert.deepEqual(await page.evaluate(() => window.__opened), [[A, 'doc.pdf'], [A, 'pack.zip']], 'a pdf and another kind go to main by the chat and the words');
  // A chat on a remote: a file still coming after 1.5 s says so.
  await page.locator('[data-slot="toast-title"]', { hasText: 'pack.zip is opening: a file on the server is copied here first.' }).first().waitFor({ timeout: 5000 });
  await link('far.zip').click();
  await page.locator('[data-slot="toast-title"]', { hasText: 'far.zip did not open: P9 never runs a program from a link.' }).first().waitFor();
  assert.deepEqual(errors, []);
  // On this computer (main names no remote) a slow open copies nothing, so it says nothing while it opens.
  const here = await open(true, null);
  await here.link('pack.zip').waitFor({ timeout: 15000 });
  await here.link('pack.zip').click();
  await here.page.waitForFunction(() => window.__answered === 1, null, { timeout: 5000 });
  assert.equal(await here.page.locator('[data-slot="toast-title"]', { hasText: 'is opening' }).count(), 0, 'no "copied here first" toast for a chat on this computer');
  assert.deepEqual(here.errors, []);
  // No main (the phone): a pdf and another kind are links too. The daemon's pieces (two for doc.pdf) are put together here,
  // typed by the kind; with no file share a pdf opens in a new tab and another kind downloads.
  const plain = await open(false), pg = plain.page, pdf = '%PDF-1.4 ' + 'x'.repeat(100), pieces = [];
  await pg.route('**/chat/*/found-piece', async (route) => {
    const { text, offset } = route.request().postDataJSON(); pieces.push([text, offset, route.request().headers()['x-p9-csrf']]);
    if (text === 'far.zip') return route.fulfill({ status: 403, contentType: 'application/json', body: JSON.stringify({ error: 'program' }) });
    if (text === 'slow.pdf') await new Promise(r => setTimeout(r, 1300));
    const all = text === 'pack.zip' ? 'PK zip' : pdf, part = offset ? all.slice(offset) : text === 'doc.pdf' ? all.slice(0, 40) : all;
    const size = text === 'big.pdf' ? 70 * 1024 * 1024 : all.length;
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ status: 200, bytes: part.length, data: Buffer.from(part).toString('base64'), size, mtimeMs: 1, ctimeMs: 1, ino: 1, type: text.endsWith('.zip') ? 'other' : 'pdf', name: text }) });
  });
  await pg.evaluate(() => {
    window.__got = [];
    const keep = (how, url, name) => fetch(url).then(r => r.blob()).then(async b => window.__got.push([how, name, b.type, await b.text()]));
    HTMLAnchorElement.prototype.click = function () { if (this.href.startsWith('blob:')) keep(this.download ? 'download' : 'tab ' + this.target + ' ' + this.rel, this.href, this.download); };
  });
  const got = (n) => pg.waitForFunction((n) => window.__got.length === n, n, { timeout: 10000 }).then(() => pg.evaluate(() => window.__got.splice(0)));
  const toastSays = (words) => pg.locator('[data-slot="toast-title"]', { hasText: words }).first().waitFor({ timeout: 10000 });
  await plain.link('pack.zip').waitFor({ timeout: 15000 });
  await plain.link('doc.pdf').click();
  assert.deepEqual(await got(1), [['tab _blank noopener', '', 'application/pdf', pdf]], 'the pdf, from its two pieces, opens in a new tab');
  assert.deepEqual(pieces.splice(0), [['doc.pdf', 0, 'token'], ['doc.pdf', 40, 'token']], 'asked in pieces, with the CSRF token');
  await plain.link('pack.zip').click();
  assert.deepEqual(await got(1), [['download', 'pack.zip', 'application/octet-stream', 'PK zip']], 'another kind downloads, never typed by its name');
  // A slow pdf has spent the tap, so a new tab would be blocked: the toast's button opens it.
  await plain.link('slow.pdf').click();
  // dispatchEvent: the toast stack is still moving in as the new toast lands, so a pointer click waits on it.
  await pg.locator('[data-slot="toast-action"]', { hasText: 'Open slow.pdf' }).first().dispatchEvent('click', null, { timeout: 10000 });
  assert.deepEqual(await got(1), [['tab _blank noopener', '', 'application/pdf', pdf]], 'a slow pdf opens from the button');
  pieces.splice(0);
  await plain.link('far.zip').click(); await toastSays('far.zip did not open: P9 never runs a program from a link.');
  await plain.link('big.pdf').click(); await toastSays('big.pdf is over 64 MiB, so it opens in the P9 desktop app.');
  assert.equal(await plain.page.locator('[data-slot="file-editor"]').count(), 0, 'no editor for a pdf');
  // Where files can be shared, the share sheet gets the file. A share refused for want of a fresh tap, or a fetch that took
  // over a second, puts the share on a toast's button; a closed sheet says nothing.
  await pg.evaluate(() => {
    window.__shared = []; window.__deny = [];
    navigator.canShare = (d) => d?.files?.length === 1;
    navigator.share = async ({ files: [f] }) => { const no = window.__deny.shift(); if (no) throw new DOMException('no', no); window.__shared.push([f.name, f.type, await f.text()]); };
  });
  const shared = (n) => pg.waitForFunction((n) => window.__shared.length === n, n, { timeout: 10000 }).then(() => pg.evaluate(() => window.__shared.splice(0)));
  await plain.link('doc.pdf').click();
  assert.deepEqual(await shared(1), [['doc.pdf', 'application/pdf', pdf]]);
  await pg.evaluate(() => window.__deny.push('NotAllowedError'));
  await plain.link('doc.pdf').click();
  await pg.locator('[data-slot="toast-action"]', { hasText: 'Open doc.pdf' }).first().dispatchEvent('click', null, { timeout: 10000 });
  assert.deepEqual(await shared(1), [['doc.pdf', 'application/pdf', pdf]], 'the toast button shares it');
  await plain.link('slow.pdf').click();
  await pg.locator('[data-slot="toast-action"]', { hasText: 'Open slow.pdf' }).first().dispatchEvent('click', null, { timeout: 10000 });
  assert.deepEqual(await shared(1), [['slow.pdf', 'application/pdf', pdf]], 'a slow fetch shares from the button');
  await pg.evaluate(() => window.__deny.push('AbortError'));
  await plain.link('doc.pdf').click();
  await pg.waitForFunction(() => !window.__deny.length);
  await pg.waitForTimeout(300);
  assert.equal(await pg.locator('[data-slot="toast-title"]', { hasText: 'doc.pdf did not open' }).count(), 0, 'a closed sheet says nothing');
  assert.deepEqual(await pg.evaluate(() => window.__got.length), 0, 'and nothing opens instead');
  // The browser logs far.zip's refusal (403) as a failed load; nothing else.
  assert.deepEqual(plain.errors.filter(e => !e.includes('status of 403')), []);
});

// The first start after an update says so on /next too, as the old screen does: the version, one line per change and the
// full list's link. Close closes it and a reload does not bring it back (main answers once per start).
test('/next in the desktop app says what is new after an update, once', { timeout: 120000 }, async t => {
  const { _electron } = await import('@playwright/test');
  const { daemon } = await import('./helpers.mjs');
  const { mkdtemp, mkdir, rm, writeFile } = await import('node:fs/promises');
  const { existsSync } = await import('node:fs');
  const os = await import('node:os');
  const instance = await daemon(t);
  const dir = await mkdtemp(path.join(os.tmpdir(), 'p9-next-news-'));
  const profile = path.join(dir, 'profile'), opened = path.join(dir, 'opened');
  await mkdir(profile);
  await writeFile(path.join(profile, 'p9-version.txt'), '0.1.5');
  await writeFile(path.join(dir, 'open'), '#!/bin/sh\necho "$1" > ' + JSON.stringify(opened) + '\n', { mode: 0o755 });
  const { version } = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'));
  const env = { ...process.env, P9_NEXT: '1', P9_OPEN_URL: path.join(dir, 'open') }; delete env.ELECTRON_RUN_AS_NODE;
  let app, proc;
  const within = (p, ms) => { let timer; return Promise.race([p, new Promise(r => { timer = setTimeout(r, ms); })]).finally(() => clearTimeout(timer)); };
  t.after(async () => {
    if (app) await within(app.close().catch(() => {}), 15000);
    if (proc && proc.exitCode === null && proc.signalCode === null) { const gone = new Promise(r => proc.once('exit', r)); proc.kill('SIGKILL'); await within(gone, 5000); }
    await rm(dir, { recursive: true, force: true });
  });
  app = await _electron.launch({ args: [path.join(root, 'apps/desktop/start.cjs'), '--state', instance.state, '--user-data-dir=' + profile], env, timeout: 20000 });
  proc = app.process();
  const page = await app.firstWindow();
  const dlg = page.locator('[data-slot="whats-new"]');
  await dlg.waitFor({ timeout: 30000 }).catch(async e => { throw new Error(`${e.message}\nurl: ${page.url()}`); });
  assert.equal(page.url(), 'p9://app/next/index.html');
  assert.equal(await dlg.getByRole('heading').textContent(), 'Updated to ' + version);
  const { WHATS_NEW } = await import('../apps/web/src/whats-new.mjs');
  const changes = WHATS_NEW.version === version ? WHATS_NEW.changes : [];
  assert.equal(await dlg.locator('p').first().textContent(), `P9 went from 0.1.5 to ${version}.${changes.length ? ' What changed:' : ''}`);
  assert.deepEqual(await dlg.locator('li').allTextContents(), changes);
  await page.evaluate(() => Promise.allSettled(document.getAnimations().map(a => a.finished)));
  const png = await page.screenshot();
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT whats-new ' + png.toString('base64'));
  await dlg.getByRole('button', { name: 'Full list of changes' }).click();
  for (const end = Date.now() + 10000; Date.now() < end && !existsSync(opened); await new Promise(r => setTimeout(r, 100)));
  assert.equal((await readFile(opened, 'utf8')).trim(), 'https://github.com/JudgeBreddd/p9/releases/tag/v' + version);
  await dlg.getByRole('button', { name: 'Close' }).click();
  await dlg.waitFor({ state: 'detached' });
  await page.reload();
  await page.locator('[data-slot="daemon-status"]').waitFor({ timeout: 30000 });
  assert.equal(await page.evaluate(() => window.p9.whatsNew()), null, 'asked once per start');
  assert.equal(await dlg.count(), 0);
});

test('/next: the setup wizard opens itself on the first start, picks and signs in an agent, says each failure and its fix, Skip leaves the Set up row in the bell', { timeout: 120000 }, async (t) => {
  const server = http.createServer(async (req, res) => {
    let f = path.join(distDir, new URL(req.url, 'http://x').pathname);
    try { if ((await stat(f)).isDirectory()) f = path.join(f, 'index.html'); res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); res.end(await readFile(f)); } catch { res.writeHead(404); res.end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(() => {
    // sessionStorage keeps the daemon's answers across the reload; localStorage is the page's own.
    const st = () => JSON.parse(sessionStorage.getItem('fake') || '{"writable":false,"down":0,"changes":0,"saved":[],"installs":[],"cli":false,"claude":false,"login":{},"asked":[]}');
    const put = s => sessionStorage.setItem('fake', JSON.stringify(s));
    window.fake = { get: st, put };
    window.p9 = { version: '0.1.9', nextChat: async () => new Promise(() => {}), mission: async () => new Promise(() => {}),
      getSettings: async () => ({ zoom: 1, focus: { chat: true, dev: true, mission: true }, pet: {}, name: '', nextChat: true }),
      setSettings: async s => { const f = st(); f.saved.push(s.name); put(f); return s; },
      getStatus: async () => ({ mode: '', status: 'ok' }),
      // The usage ping in a build with an address: each call kept (a read is 'read'), the answer saved.
      ping: async (...on) => { const f = st(); f.pings = [...(f.pings || []), on.length ? on[0] : 'read']; if (on.length) f.pingOn = on[0]; put(f); return { address: true, on: !!f.pingOn }; },
      // The agent's sign-in: Claude's takes a pasted code, Codex's shows a one-time code; Cancel ends it unsigned.
      agentLogin: async (action, agent, code) => { const f = st(); f.asked.push([action, agent, code].filter(x => x !== undefined).join(' '));
        if (action === 'start') f.login[agent] = { running: true, url: true, code: agent === 'codex' ? 'ABCD-12345' : null, exit: null };
        if (action === 'code') { f.login[agent] = { running: false, exit: 0 }; f.claude = true; }
        if (action === 'stop') f.login[agent] = { running: false, exit: 1 };
        put(f); return action === 'state' ? { status: 200, body: f.login } : action === 'open' ? { status: 200, body: { opened: true } } : { status: 200, body: {} }; },
      workspaceChange: async () => { const f = st(); f.changes++; if (f.changes === 1) { put(f); return { error: 'workspace-refused' }; } f.writable = true; put(f); return { changed: true, workspace: '/work/mine' }; },
      chat: async function (action) {
        if (action === 'setup') { const f = st(); if (f.down > 0) { f.down--; put(f); return { status: 503, body: { error: 'daemon-unavailable' } }; }
          return { status: 200, body: { workspace: f.writable ? '/work/mine' : '/work/app', writable: f.writable, claude: f.claude, codex: false, agy: false, claudeCli: f.cli, codexCli: f.cli, agyCli: false, tmux: null, settingsPresent: false, found: {} } }; }
        if (action === 'agents') return { status: 200, body: { agents: [
          { id: 'claude', name: 'Claude', short: 'Claude', pick: 'Claude Code, by Anthropic.', account: 'A Claude account.', signIn: 'browser' },
          { id: 'codex', name: 'Codex', short: 'Codex', pick: 'Codex, by OpenAI.', account: 'A ChatGPT account.', signIn: 'device-code' },
          { id: 'agy', name: 'Antigravity', short: 'AGY', pick: 'Antigravity (AGY), by Google.', account: 'Sign in once in a terminal.', signIn: 'external' }] } };
        if (action === 'installAgents') { const f = st(); f.installs.push(arguments[1]); if (f.installs.length === 1) { put(f); return { status: 500, body: { error: 'agents-not-installed', detail: 'EACCES' } }; } f.cli = true; put(f); return { status: 200, body: {} }; }
        if (action === 'list') return { status: 200, body: { conversations: [], lists: {} } };
        if (action === 'events') return new Promise(() => {});
        return new Promise(() => {});
      } };
  });
  // The wizard's chunk refused first: the dialog says so in words, and Try again loads it.
  let refuse = true;
  await page.route(/setup-steps[^/]*\.js$/, r => refuse ? r.abort() : r.continue());
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  const missing = page.locator('[data-slot="setup-missing"]'), wiz = page.locator('[data-slot="setup-wizard"]');
  await missing.waitFor({ timeout: 15000 });
  assert.match(await missing.innerText(), /The setup wizard could not load\. P9 may have been updated: reload the window, or try again\./);
  refuse = false;
  await missing.getByRole('button', { name: 'Try again' }).click();
  // It starts on the first check that fails: the folder P9 cannot write to, with its cause and fix.
  await wiz.and(page.locator('[data-step="workspace"]')).waitFor();
  assert.equal(await wiz.locator('h2').innerText(), 'Your workspace');
  assert.match(await wiz.innerText(), /Step 2 of 6/);
  assert.equal(await wiz.locator('[data-slot="wiz-workspace"]').innerText(), '/work/app');
  assert.match(await wiz.innerText(), /P9 cannot write here/);
  assert.equal(await wiz.locator('[data-slot="wiz-fail"]').count(), 1);
  // A refused change says why; the next one moves the folder and the failures go.
  await wiz.getByRole('button', { name: 'Change the folder' }).click();
  await wiz.locator('[data-slot="wiz-fail"]').filter({ hasText: "That folder can't be the workspace." }).waitFor();
  assert.match(await wiz.innerText(), /Pick a folder of your own/);
  await wiz.getByRole('button', { name: 'Change the folder' }).click();
  await wiz.locator('[data-slot="wiz-workspace"]').filter({ hasText: '/work/mine' }).waitFor();
  assert.match(await wiz.innerText(), /✓ P9 can write here/);
  assert.equal(await wiz.locator('[data-slot="wiz-fail"]').count(), 0);
  // Which agent: nothing picked holds Continue; an agent P9 does not ship says it is not installed.
  await wiz.getByRole('button', { name: 'Next' }).click();
  await wiz.and(page.locator('[data-step="pick"]')).waitFor();
  assert.equal(await wiz.locator('h2').innerText(), 'Claude, Codex, AGY or several?');
  assert.match(await wiz.innerText(), /Pick one to go on, or Skip\./);
  assert.equal(await wiz.getByRole('button', { name: 'Continue' }).isDisabled(), true);
  await wiz.getByRole('button', { name: 'Pick AGY' }).click();
  assert.match(await wiz.locator('[data-slot="wiz-not-installed"]').innerText(), /^AGY is not installed\. It does not come with P9: install it, then sign in once in a terminal\.$/);
  await wiz.getByRole('button', { name: 'Remove AGY' }).click();
  await wiz.getByRole('button', { name: 'Pick Claude' }).click();
  await wiz.getByRole('button', { name: 'Pick Codex' }).click();
  assert.match(await wiz.innerText(), /Continue sets up both from the copy that comes with P9: nothing is downloaded and no admin password is needed\./);
  assert.equal(await wiz.locator('[data-slot="wiz-not-installed"]').count(), 0);
  // Continue sets up the two picked; a failure says its cause and fix, and Retry then Continue tries again.
  await wiz.getByRole('button', { name: 'Continue' }).click();
  const noCli = wiz.locator('[data-slot="wiz-fail"]').filter({ hasText: 'P9 could not put the agent where its terminals find it.' });
  await noCli.waitFor();
  assert.match(await noCli.innerText(), /EACCES[\s\S]*Continue without it goes on: chats still work, they use the agent P9 ships\./);
  await wiz.getByRole('button', { name: 'Continue without it' }).waitFor();
  await noCli.getByRole('button', { name: 'Retry' }).click();
  await wiz.getByRole('button', { name: 'Continue', exact: true }).click();
  await wiz.and(page.locator('[data-step="agents"]')).waitFor();
  assert.deepEqual(await page.evaluate(() => window.fake.get().installs), [{ claude: true, codex: true, agy: false }, { claude: true, codex: true, agy: false }]);
  // Sign in: the two picked, neither signed in, Next held until one is.
  assert.equal(await wiz.locator('h2').innerText(), 'Sign in to an agent');
  assert.deepEqual(await wiz.locator('[data-slot="wiz-agent"]').evaluateAll(n => n.map(x => x.dataset.agent)), ['claude', 'codex']);
  assert.match(await wiz.innerText(), /Sign in to one to go on, or Skip\./);
  assert.equal(await wiz.getByRole('button', { name: 'Next' }).isDisabled(), true);
  // Skip here: the bell keeps the Set up row, which opens the wizard again on the sign-in.
  await wiz.getByRole('button', { name: 'Skip' }).click();
  await wiz.waitFor({ state: 'hidden' });
  assert.equal(await page.evaluate(() => localStorage.getItem('p9-welcome-skipped')), '1');
  await page.locator('[data-slot="bell"][aria-label="Notification Center (1)"]').waitFor();
  await page.locator('[data-slot="bell"]').click();
  const row = page.locator('[data-slot="center-setup"]');
  assert.equal(await row.innerText(), 'Set up · 1 of 2 done\nagent sign-in');
  await row.click();
  await wiz.and(page.locator('[data-step="agents"]')).waitFor();
  // Codex shows its one-time code and the page to enter it on; Cancel ends it, and it says so with Retry.
  const codex = wiz.locator('[data-agent="codex"]'), claude = wiz.locator('[data-agent="claude"]');
  await codex.getByRole('button', { name: 'Sign in to Codex' }).click();
  await codex.locator('[data-slot="wiz-device-code"]').filter({ hasText: 'ABCD-12345' }).waitFor();
  assert.match(await codex.innerText(), /Your one-time code, for 15 minutes/);
  await codex.getByRole('button', { name: 'Open the sign-in page' }).click();
  await codex.getByText('Opened the sign-in page in your browser. Sign in there, then enter the code.').waitFor();
  if (!process.env.GITHUB_ACTIONS) { await page.waitForTimeout(500); console.log('P9_SHOT wizard-agents ' + (await page.screenshot()).toString('base64')); }
  await codex.getByRole('button', { name: 'Cancel the Codex sign-in' }).click();
  await codex.getByText('Codex sign-in ended without signing in. Retry starts it again; finish in the browser before closing it.').waitFor();
  await codex.getByRole('button', { name: 'Retry the Codex sign-in' }).waitFor();
  // Claude waits for the browser and takes the pasted code; then it is signed in and Next goes on.
  await claude.getByRole('button', { name: 'Sign in to Claude' }).click();
  await claude.getByText('Waiting for the browser…').waitFor();
  await claude.getByLabel('Sign-in code').fill('  pasted-code ');
  await claude.getByRole('button', { name: 'Send' }).click();
  await claude.getByText('✓ Signed in').waitFor();
  assert.deepEqual((await page.evaluate(() => window.fake.get().asked)).filter(a => a !== 'state'), ['start codex', 'open codex', 'stop codex', 'start claude', 'code claude pasted-code']);
  await claude.getByRole('button', { name: 'Sign in again to Claude' }).waitFor();
  // Your name, saved as it is left; then done lists each check.
  await wiz.getByRole('button', { name: 'Next' }).click();
  await wiz.getByLabel('Your name').fill('  Ada\u200b ');
  // The usage ping is asked here once, saved as No the moment it is asked; ticking it saves yes.
  const pingBox = wiz.getByRole('checkbox', { name: 'Send a usage ping' });
  assert.equal(await pingBox.getAttribute('aria-checked'), 'false');
  await page.waitForFunction(() => window.fake.get().pings?.includes(false));
  await pingBox.click();
  await page.waitForFunction(() => window.fake.get().pingOn === true);
  assert.equal(await pingBox.getAttribute('aria-checked'), 'true');
  await wiz.getByRole('button', { name: 'Next' }).click();
  await wiz.and(page.locator('[data-step="done"]')).waitFor();
  await page.waitForFunction(() => window.fake.get().saved.at(-1) === 'Ada');
  assert.equal(await wiz.locator('h2').innerText(), 'You are set');
  assert.match(await wiz.innerText(), /Workspace folder\s*✓ Done\s*Agent sign-in\s*✓ Done/);
  assert.ok(!/Terminal/.test(await wiz.innerText()), 'no terminal row where tmux is not used');
  await wiz.getByRole('button', { name: 'Close' }).click();
  await wiz.waitFor({ state: 'hidden' });
  await page.locator('[data-slot="bell"][aria-label="Notification Center"]').waitFor();
  // A second start: no wizard by itself; Settings → Setup opens it, and a daemon not answering says so, with Retry.
  await page.evaluate(() => { const f = window.fake.get(); f.down = 2; window.fake.put(f); });
  await page.reload();
  await page.locator('[data-slot="bell"]').waitFor({ timeout: 15000 });
  await page.waitForFunction(() => window.fake.get().down === 1); // the start's own read
  assert.equal(await wiz.count(), 0, 'not opened by itself after the first start');
  await page.getByRole('button', { name: 'Settings', exact: true }).first().click();
  await page.getByRole('button', { name: 'Setup', exact: true }).click();
  await wiz.and(page.locator('[data-step="welcome"]')).waitFor();
  await wiz.getByRole('button', { name: 'Start' }).click();
  const down = wiz.locator('[data-slot="wiz-fail"]').filter({ hasText: "P9's background service is not answering." });
  await down.waitFor();
  assert.match(await down.innerText(), /It restarts on its own\. Retry in a few seconds\./);
  await down.getByRole('button', { name: 'Retry' }).click();
  await wiz.locator('[data-slot="wiz-workspace"]').filter({ hasText: '/work/mine' }).waitFor();
  // Back on welcome, with /setup read: no terminal where tmux is not used.
  await wiz.getByRole('button', { name: 'Back' }).click();
  assert.equal(await wiz.locator('h2').innerText(), 'Welcome to Event Horizon');
  assert.match(await wiz.innerText(), /a workspace folder it can write to and an agent you are signed in to\. About five minutes\./);
  assert.deepEqual(errors, []);
});

test('/next: the setup wizard\'s terminal screen installs tmux with the admin password here, and on a remote asks there', { timeout: 120000 }, async (t) => {
  const server = http.createServer(async (req, res) => {
    let f = path.join(distDir, new URL(req.url, 'http://x').pathname);
    try { if ((await stat(f)).isDirectory()) f = path.join(f, 'index.html'); res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); res.end(await readFile(f)); } catch { res.writeHead(404); res.end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(() => {
    // sessionStorage keeps the computer's state across the reload into remote mode.
    const st = () => JSON.parse(sessionStorage.getItem('fake') || '{"tmux":false,"mode":"","asked":[],"checks":0}');
    const put = s => sessionStorage.setItem('fake', JSON.stringify(s));
    window.fake = { get: st, put };
    const TMUX = { id: 'tmux', ok: false, admin: true, why: "P9's terminals run in tmux.", command: 'sudo apt-get install -y tmux' };
    const SANDBOX = { id: 'sandbox', ok: false, admin: true, why: "An extra Ubuntu setting that lets P9's window use its sandbox.", command: 'sudo apparmor_parser -r /etc/apparmor.d/p9-electron' };
    window.p9 = { version: '0.1.9', nextChat: async () => new Promise(() => {}), mission: async () => new Promise(() => {}),
      getSettings: async () => ({ zoom: 1, focus: { chat: true, dev: true, mission: true }, pet: {}, name: 'Ada', nextChat: true }),
      setSettings: async s => s,
      getStatus: async () => ({ mode: st().mode, status: 'ok' }),
      agentLogin: async () => ({ status: 200, body: {} }),
      // Here: only the right password installs it. asked keeps which one came, never the text (the fake's state is in sessionStorage).
      adminInstall: async (id, password) => { const f = st(); f.asked.push('install ' + id + (password === 'right' ? ' right' : ' wrong'));
        if (password !== 'right') { put(f); return { error: 'wrong-password' }; } f.tmux = true; put(f); return { ok: true }; },
      // On a remote: each password needs a check first.
      remoteDepsCheck: async () => { const f = st(); f.checks++; put(f); return { command: 'sudo dnf install -y tmux' }; },
      remoteDeps: async password => { const f = st(); f.asked.push(password === 'right' ? 'remote right' : 'remote wrong'); if (password !== 'right') { put(f); return { error: 'wrong-password' }; } f.tmux = true; put(f); return { ok: true }; },
      chat: async function (action) {
        if (action === 'setup') { const f = st();
          return { status: 200, body: { workspace: '/work/mine', writable: true, claude: true, codex: false, agy: false, claudeCli: true, codexCli: true, agyCli: false,
            tmux: f.tmux, dependencies: f.tmux ? [] : f.mode === 'server' ? [TMUX] : [TMUX, SANDBOX], settingsPresent: false, found: {} } }; }
        if (action === 'agents') return { status: 200, body: { agents: [
          { id: 'claude', name: 'Claude', short: 'Claude', pick: 'Claude Code, by Anthropic.', account: 'A Claude account.', signIn: 'browser' },
          { id: 'codex', name: 'Codex', short: 'Codex', pick: 'Codex, by OpenAI.', account: 'A ChatGPT account.', signIn: 'device-code' }] } };
        if (action === 'list') return { status: 200, body: { conversations: [], lists: {} } };
        return new Promise(() => {});
      } };
  });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  const wiz = page.locator('[data-slot="setup-wizard"]');
  // It opens on the first check that fails: the terminal.
  await wiz.and(page.locator('[data-step="terminal"]')).waitFor({ timeout: 15000 });
  assert.equal(await wiz.locator('h2').innerText(), 'Admin password required');
  assert.match(await wiz.innerText(), /Step 5 of 7/);
  const tmux = wiz.locator('[data-admin="tmux"]'), sandbox = wiz.locator('[data-admin="sandbox"]');
  assert.match(await tmux.innerText(), /^tmux\nP9's terminals run in tmux\.\nNot installed\n[\s\S]*so your computer asks for your password\.\s+sudo apt-get install -y tmux\nAdmin password for your account on this computer\n[\s\S]*P9 runs the command above as admin with it\./);
  // A command P9 cannot run with a password here is copied and run in your own terminal app.
  assert.match(await sandbox.innerText(), /sudo apparmor_parser -r \/etc\/apparmor\.d\/p9-electron[\s\S]*Run it in your own terminal app and type your password there, then Retry\./);
  // No password, then a wrong one: each says so, with no Retry beside it (Install again fixes it).
  await tmux.getByRole('button', { name: 'Install tmux' }).click();
  await tmux.locator('[data-slot="wiz-fail"]').filter({ hasText: 'Type your admin password first.' }).waitFor();
  assert.equal(await tmux.getByRole('button', { name: 'Retry' }).count(), 0);
  await tmux.getByLabel('Admin password for your account on this computer').fill('wrong');
  await tmux.getByRole('button', { name: 'Install tmux' }).click();
  await tmux.locator('[data-slot="wiz-fail"]').filter({ hasText: 'That password did not work.' }).waitFor();
  assert.equal(await tmux.getByLabel('Admin password for your account on this computer').inputValue(), '', 'the field is emptied');
  assert.equal(await wiz.getByRole('button', { name: 'Retry' }).count(), 1, "the screen's one Retry");
  await tmux.getByLabel('Admin password for your account on this computer').fill('right');
  await tmux.getByLabel('Admin password for your account on this computer').press('Enter');
  // Installed: the screen re-reads /setup and shows tmux found.
  await wiz.getByText('✓ Found').waitFor();
  assert.equal(await wiz.locator('h2').innerText(), 'Terminal');
  assert.deepEqual(await page.evaluate(() => window.fake.get().asked), ['install tmux wrong', 'install tmux right']);
  await wiz.getByRole('button', { name: 'Next' }).click();
  await wiz.and(page.locator('[data-step="you"]')).waitFor();
  await wiz.getByRole('button', { name: 'Next' }).click();
  assert.match(await wiz.innerText(), /Workspace folder\s*✓ Done\s*Agent sign-in\s*✓ Done\s*Terminal\s*✓ Done/);
  await wiz.getByRole('button', { name: 'Close' }).click();

  // On a remote: no password field here; one button asks the remote for its command, then the password runs it there.
  await page.evaluate(() => { const f = window.fake.get(); f.tmux = false; f.mode = 'server'; f.asked = []; window.fake.put(f); });
  await page.reload();
  await page.getByRole('button', { name: 'Settings', exact: true }).first().click();
  await page.getByRole('button', { name: 'Setup', exact: true }).click();
  await wiz.and(page.locator('[data-step="terminal"]')).waitFor();
  assert.match(await wiz.innerText(), /so the remote asks for your admin password there\./);
  assert.equal(await wiz.getByLabel(/Admin password/).count(), 0);
  await wiz.getByRole('button', { name: 'Install with admin password' }).click();
  await wiz.locator('[data-slot="wiz-command"]').filter({ hasText: 'sudo dnf install -y tmux' }).waitFor();
  if (!process.env.GITHUB_ACTIONS) { await page.waitForTimeout(500); console.log('P9_SHOT wizard-terminal ' + (await page.screenshot()).toString('base64')); }
  await wiz.getByLabel('Admin password for your account on this remote').fill('wrong');
  await wiz.getByRole('button', { name: 'Install with admin password' }).click();
  // A wrong password checks again, so the next one can run.
  await wiz.locator('[data-slot="wiz-fail"]').filter({ hasText: 'That password did not work.' }).waitFor();
  await wiz.getByLabel('Admin password for your account on this remote').fill('right');
  await wiz.getByRole('button', { name: 'Install with admin password' }).click();
  await wiz.getByText('✓ Found').waitFor();
  assert.deepEqual(await page.evaluate(() => [window.fake.get().asked, window.fake.get().checks]), [['remote wrong', 'remote right'], 2]);
  assert.deepEqual(errors, []);
});

// The setup wizard's welcome screen offers a remote, as the old screen does: Connect to a remote shows the same rows as
// Settings > Remote Connect (the ssh config's hosts, Add remote, Connect), and Hide puts them away.
test('/next: the setup wizard\'s welcome screen connects to a remote over ssh with the Remote Connect rows', { timeout: 120000 }, async (t) => {
  const server = http.createServer(async (req, res) => {
    let f = path.join(distDir, new URL(req.url, 'http://x').pathname);
    try { if ((await stat(f)).isDirectory()) f = path.join(f, 'index.html'); res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); res.end(await readFile(f)); } catch { res.writeHead(404); res.end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(() => {
    const asked = window.asked = [], remotes = [];
    window.p9 = { version: '0.1.9', nextChat: async () => new Promise(() => {}), mission: async () => new Promise(() => {}),
      getSettings: async () => ({ zoom: 1, focus: { chat: true, dev: true, mission: true }, pet: {}, name: 'Ada', nextChat: true }),
      setSettings: async s => s,
      getStatus: async () => ({ mode: '', status: 'ok' }),
      server: async (...a) => { if (a.length) { asked.push('server ' + a[0]); return new Promise(() => {}); }
        return { host: null, last: null, connected: true, error: null, hosts: ['box'], remotes: [...remotes], keep: {}, noKey: [], openOn: null }; },
      remotes: async (action, h) => { asked.push(action + ' ' + h); if (action === 'add') remotes.push(h); return { remotes: [...remotes] }; },
      chat: async function (action) {
        if (action === 'setup') return { status: 200, body: { workspace: '/work/mine', writable: false, claude: true, codex: false, agy: false, claudeCli: true, codexCli: false, agyCli: false,
          tmux: true, dependencies: [], settingsPresent: false, found: {} } };
        if (action === 'agents') return { status: 200, body: { agents: [{ id: 'claude', name: 'Claude', short: 'Claude', pick: 'Claude Code, by Anthropic.', account: 'A Claude account.', signIn: 'browser' }] } };
        if (action === 'list') return { status: 200, body: { conversations: [], lists: {} } };
        return new Promise(() => {});
      } };
  });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  const wiz = page.locator('[data-slot="setup-wizard"]');
  // It opens on the folder that fails; Back is the welcome.
  await wiz.and(page.locator('[data-step="workspace"]')).waitFor({ timeout: 15000 });
  await wiz.getByRole('button', { name: 'Back' }).click();
  await wiz.and(page.locator('[data-step="welcome"]')).waitFor();
  assert.match(await wiz.innerText(), /Work on a remote over ssh\?\nThis window can use P9 on another machine\. Once connected, you choose how P9 runs there: kept running, so your phone and this desktop reach it any time, or only while you are connected\. A remote with no P9 yet gets it installed when you say so\./);
  assert.equal(await wiz.getByRole('button', { name: 'Set up this computer' }).count(), 1, 'this window can work on a remote, so the welcome\'s next is this computer');
  assert.equal(await wiz.locator('[data-slot="settings-remote"]').count(), 0, 'the rows wait for Connect to a remote');
  await wiz.getByRole('button', { name: 'Connect to a remote' }).click();
  const rows = wiz.locator('[data-slot="settings-remote"]');
  await rows.getByText('From ~/.ssh/config').waitFor();
  // A name ssh cannot take says so; a good one joins the list, and Connect asks main to move this window there.
  await rows.getByRole('textbox', { name: 'Remote to add' }).fill('not a host');
  await rows.getByRole('button', { name: 'Add remote' }).click();
  await rows.getByRole('alert').filter({ hasText: 'A remote is a Host name' }).waitFor();
  await rows.getByRole('textbox', { name: 'Remote to add' }).fill('me@devbox');
  await rows.getByRole('button', { name: 'Add remote' }).click();
  await rows.getByText('Added here').waitFor();
  assert.equal(await rows.getByRole('alert').count(), 0);
  if (!process.env.GITHUB_ACTIONS) { await page.waitForTimeout(500); console.log('P9_SHOT wizard-remote ' + (await page.screenshot()).toString('base64')); }
  await rows.getByRole('button', { name: 'Connect to me@devbox' }).click();
  await page.waitForFunction(() => window.asked.includes('server me@devbox'));
  await wiz.getByRole('button', { name: 'Hide' }).click();
  await rows.waitFor({ state: 'detached' });
  assert.deepEqual(await page.evaluate(() => window.asked), ['add me@devbox', 'server me@devbox']);
  assert.deepEqual(errors, []);
});

test('/next: the Usage page shows each plan\'s windows with their pace, the totals, Tokens with a range, and says so when a read fails', { timeout: 60000 }, async (t) => {
  const server = http.createServer(async (req, res) => {
    let f = path.join(distDir, new URL(req.url, 'http://x').pathname);
    try { if ((await stat(f)).isDirectory()) f = path.join(f, 'index.html'); res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); res.end(await readFile(f)); } catch { res.writeHead(404); res.end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(() => {
    const H = 3600000, now = Date.now(), day = n => new Date(now + n * 86400000).toLocaleDateString('sv');
    // Claude's session is 3 h of 5 in (60% elapsed) at 90% used: ahead of pace. Codex's week is fresh.
    const body = { state: 'ok', telemetryTab: true, totals: { inputTokens: 12345, outputTokens: 678, costUsd: 1.5 },
      limits: { signedOut: ['grok'], claude: { fiveHour: { usedPercent: 90, resetsAt: now + 2 * H }, sevenDay: { usedPercent: 20, resetsAt: now + 100 * H }, asOf: now },
        codex: { fiveHour: { usedPercent: 10, resetsAt: now - H }, sevenDay: { usedPercent: 5, resetsAt: now + 160 * H }, asOf: now - 2 * H },
        gemini: { notReported: true, asOf: now }, grok: null } };
    window.calls = []; window.fail = false;
    window.p9 = {
      usage: async () => { window.calls.push('usage'); return window.fail ? { status: 503, body: {} } : { status: 200, body }; },
      usageTurns: async days => { window.calls.push('turns ' + days); return { status: 200, body: { state: 'ok', days, since: now - days * 86400000, from: day(1 - days), to: day(0), chats: { claude: 1 },
        rows: [{ day: day(0), provider: 'claude', model: 'm', profile: false, turns: 3, measured: 3, known: { input: 3, output: 3, cacheRead: 3, cacheWrite: 3, total: 3 },
          priced: 0, estimated: 0, input: 4000, output: 600, cacheRead: 9000, cacheWrite: 100, total: 13700, cost: null, usd: null }] } }; },
      getSettings: async () => ({}),
      mission: async () => new Promise(() => {}),
      chat: async (action, b) => {
        if (action === 'list') return { status: 200, body: { conversations: [], lists: {} } };
        if (action === 'projects') return { status: 200, body: { projects: [] } };
        if (action === 'events' && b.only) return { status: 200, body: { events: [], cursor: 1 } };
        return new Promise(() => {});
      },
    };
  });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  await page.locator('[data-slot="sidebar-footer"]').getByRole('button', { name: 'Usage', exact: true }).click();
  const usage = page.locator('[data-page="usage"]');
  const claude = usage.locator('article[data-agent="claude"]');
  await claude.waitFor({ timeout: 15000 });
  assert.equal(await usage.locator('article').count(), 4, 'one card per agent');
  const session = claude.locator('.prow').first();
  assert.match(await session.innerText(), /Session[\s\S]*10% left/);
  assert.equal(await session.getAttribute('data-pace'), 'ahead', '90% used 60% in is ahead of pace');
  const codex = usage.locator('article[data-agent="codex"]');
  assert.match(await codex.locator('.prow').first().innerText(), /new window/, 'a passed reset reads as a new window');
  assert.match(await codex.innerText(), /Last read 2 h ago/, 'an old reading says its age');
  assert.equal(await codex.getAttribute('data-stale'), '', 'and is dimmed');
  const gemini = usage.locator('article[data-agent="gemini"]');
  assert.match(await gemini.innerText(), /not reported/, 'a tool that has not reported says so');
  assert.equal(await gemini.locator('.prow').count(), 0, 'with no empty rows');
  const grok = usage.locator('article[data-agent="grok"]');
  assert.match(await grok.innerText(), /grok not logged in/, 'a signed-out tool says so, not its old windows');
  assert.equal(await grok.locator('.prow').count(), 0);
  assert.match(await usage.locator('[data-slot="usage-totals"]').innerText(), /12,345 in · 678 out · \$1\.50/);

  // Tokens: the history loads, its range buttons read again for the picked days; arrow keys move along the tabs.
  await usage.getByRole('tab', { name: 'Limits' }).focus();
  await page.keyboard.press('ArrowRight');
  assert.equal(await usage.getByRole('tab', { name: 'Tokens' }).getAttribute('aria-selected'), 'true');
  await usage.locator('.next-usage .uh-chart').waitFor();
  assert.ok(await page.evaluate(() => window.calls.includes('turns 7')));
  await usage.locator('[data-uh-days="30"]').click();
  await page.waitForFunction(() => window.calls.includes('turns 30'));
  assert.equal(await usage.locator('[data-uh-days="30"]').getAttribute('aria-pressed'), 'true');

  // A failed read says so instead of drawing the last numbers as if current.
  await usage.getByRole('tab', { name: 'Limits' }).click();
  await page.evaluate(() => { window.fail = true; });
  await usage.getByRole('button', { name: 'Refresh', exact: true }).click();
  await usage.getByText(/Usage unavailable/).waitFor();
  await page.evaluate(() => { window.fail = false; });
  await usage.getByRole('button', { name: 'Refresh', exact: true }).click();
  await claude.waitFor();
  await usage.getByRole('button', { name: 'Done', exact: true }).click();
  await usage.waitFor({ state: 'detached' });
  assert.deepEqual(errors, []);
});

test('/next: the Usage page shows every agent\'s sign-in in one group below the limits, totals and tabs, and Sign in starts the agent\'s own sign-in', { timeout: 60000 }, async (t) => {
  const server = http.createServer(async (req, res) => {
    let f = path.join(distDir, new URL(req.url, 'http://x').pathname);
    try { if ((await stat(f)).isDirectory()) f = path.join(f, 'index.html'); res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); res.end(await readFile(f)); } catch { res.writeHead(404); res.end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(() => {
    const H = 3600000, now = Date.now();
    // Claude is signed in; Codex is not, so its plan says so; AGY reports no limits and is not signed in either.
    const body = { state: 'ok', telemetryTab: true, totals: { inputTokens: 1, outputTokens: 1, costUsd: 0 },
      limits: { signedOut: ['codex'], claude: { fiveHour: { usedPercent: 40, resetsAt: now + 2 * H }, sevenDay: { usedPercent: 20, resetsAt: now + 100 * H }, asOf: now }, codex: null } };
    window.asked = []; window.login = {};
    window.p9 = {
      usage: async () => ({ status: 200, body }),
      getSettings: async () => ({}),
      getStatus: async () => ({ mode: '', status: 'ok' }),
      mission: async () => new Promise(() => {}),
      agentLogin: async (action, agent, code) => {
        if (action === 'state') return { status: 200, body: window.login };
        window.asked.push([action, agent, code].filter(x => x !== undefined).join(' '));
        if (action === 'start') window.login[agent] = { running: true, url: true, code: 'ABCD-12345', exit: null };
        if (action === 'stop') window.login[agent] = { running: false, exit: 1 };
        return { status: 200, body: {} };
      },
      chat: async (action, b) => {
        if (action === 'setup') return { status: 200, body: { workspace: '/w', writable: true, claude: true, codex: false, agy: false, claudeCli: true, codexCli: true, agyCli: false, tmux: null, found: {} } };
        if (action === 'agents') return { status: 200, body: { agents: [
          { id: 'claude', name: 'Claude', short: 'Claude', account: 'A Claude account.', signIn: 'browser' },
          { id: 'codex', name: 'Codex', short: 'Codex', account: 'A ChatGPT account.', signIn: 'device-code' },
          { id: 'agy', name: 'Antigravity', short: 'AGY', account: 'Sign in once in a terminal.', signIn: 'external' }] } };
        if (action === 'list') return { status: 200, body: { conversations: [], lists: {} } };
        if (action === 'projects') return { status: 200, body: { projects: [] } };
        if (action === 'events' && b.only) return { status: 200, body: { events: [], cursor: 1 } };
        return new Promise(() => {});
      },
    };
  });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  await page.locator('[data-slot="sidebar-footer"]').getByRole('button', { name: 'Usage', exact: true }).click();
  const usage = page.locator('[data-page="usage"]');
  const card = agent => `[data-slot="usage-sign-in"][data-agent="${agent}"]`;
  // Every sign-in sits in one group at the bottom, none inside a plan card, each below every limit, the totals and the tabs.
  const group = usage.locator('[data-slot="sign-in-cards"]');
  const claude = group.locator(card('claude'));
  await claude.waitFor({ timeout: 15000 });
  await usage.locator('[data-slot="usage-totals"]').waitFor();
  assert.match(await claude.innerText(), /✓ Signed in/);
  await claude.getByRole('button', { name: 'Sign in again to Claude' }).waitFor();
  const codex = group.locator(card('codex'));
  assert.match(await usage.locator('article[data-agent="codex"]').innerText(), /Codex not logged in/);
  assert.match(await codex.innerText(), /Not signed in/);
  assert.equal(await usage.locator('article [data-slot="usage-sign-in"]').count(), 0);
  const below = async (width) => {
    await page.setViewportSize({ width, height: 900 });
    // Measured in one go once the page has settled at the new width (a resize can redraw it).
    const { last, first } = await (await page.waitForFunction(() => {
      const shown = (sel) => [...document.querySelectorAll('[data-page="usage"] ' + sel)].map(e => e.getBoundingClientRect()).filter(b => b.height > 0);
      const stats = shown('article[data-agent], [data-slot="usage-totals"], [role="tablist"]'), cards = shown('[data-slot="usage-sign-in"]');
      // Two plan cards and the totals (no history here, so no tabs), and all three sign-ins.
      return stats.length === 3 && cards.length === 3 && { last: Math.max(...stats.map(b => b.bottom)), first: Math.min(...cards.map(b => b.top)) };
    }, null, { timeout: 10000 })).jsonValue();
    assert.ok(first >= last, `at ${width} px the first sign-in (${first}) starts below the last usage stat (${last})`);
  };
  await below(390);
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT usage-sign-in-390 ' + (await page.screenshot({ type: 'png', fullPage: true })).toString('base64'));
  await below(1440);
  // One that signs in only in its own program has no button.
  const agy = group.locator(card('agy'));
  assert.match(await agy.innerText(), /AGY[\s\S]*Sign in once in a terminal\.[\s\S]*Not signed in/);
  assert.equal(await agy.getByRole('button').count(), 0);
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT usage-sign-in ' + (await page.screenshot({ type: 'png' })).toString('base64'));

  // Sign in starts Codex's own sign-in through main: its page, its one-time code and Cancel.
  await codex.getByRole('button', { name: 'Sign in to Codex' }).click();
  await codex.locator('[data-slot="wiz-device-code"]').filter({ hasText: 'ABCD-12345' }).waitFor();
  await codex.getByRole('button', { name: 'Open the sign-in page' }).click();
  await page.waitForFunction(() => window.asked.includes('open codex'));
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT usage-sign-in-code ' + (await page.screenshot({ type: 'png' })).toString('base64'));
  await codex.getByRole('button', { name: 'Cancel the Codex sign-in' }).click();
  await codex.getByRole('button', { name: 'Retry the Codex sign-in' }).waitFor();
  assert.deepEqual(await page.evaluate(() => window.asked), ['start codex', 'open codex', 'stop codex']);
  assert.deepEqual(errors, []);
});

// The Asks list read is tried again after a failure; an own answer that was not sent keeps its
// note when the reopen push lands first; a 404 that is not ask-not-found does not mark the Ask withdrawn; outcome-unknown waits.
test('live store Asks: a failed list read is tried again, and a failed answer keeps its note through the reopen push', { timeout: 20000 }, async (t) => {
  const ASK1 = { id: 'k1', chat: A, folder: '/w', question: 'Ship it?', options: ['Yes'], at: new Date(T0).toISOString(), state: 'open' };
  let reads = 0, reply = null;
  const b = bridge({ act: async (a) => {
    if (a === 'asks') return ++reads === 1 ? { status: 503, body: { error: 'daemon-unavailable' } } : { status: 200, body: { asks: [ASK1] } };
    if (a === 'answerAsk') return reply();
  } });
  const store = await opened(b);
  t.after(() => { store.stop(); b.push(); });
  await until(store, s => s.openAsks.length === 1);
  assert.equal(reads, 2, 'read again after the failure');
  reply = () => ({ status: 409, body: { error: 'not-delivered' } });
  store.answerAsk('k1', 'Yes', 'chat');
  await until(store, s => /Your answer was not sent \(not-delivered\)/.test(s.openAsks[0]?.error ?? ''));
  b.push(ev(20, A, 'ask', ASK1));
  await b.polled(20);
  assert.match(store.getState().openAsks[0].error, /not sent/, 'the reopen push does not wipe it');
  reply = () => ({ status: 404, body: { error: 'unknown-conversation' } });
  store.answerAsk('k1', 'Yes', 'chat');
  await until(store, s => /unknown-conversation/.test(s.openAsks[0]?.error ?? ''));
  assert.equal(store.getState().openAsks[0].state, 'open', 'not shown as withdrawn');
  // outcome-unknown is not faked here: liveCall asks again under the same ID until its 60 s deadline, so only then does the store see it.
  b.push(ev(21, A, 'ask', { ...ASK1, state: 'answered', answer: 'Yes' }));
  await until(store, s => !s.openAsks.length);
});

test('live store Asks: a not-sent note survives the delivering and open pushes that land after the reply', { timeout: 20000 }, async (t) => {
  const ASK1 = { id: 'k2', chat: A, folder: '/w', question: 'Ship it?', options: ['Yes'], at: new Date(T0).toISOString(), state: 'open' };
  const b = bridge({ act: async (a) => {
    if (a === 'asks') return { status: 200, body: { asks: [ASK1] } };
    if (a === 'answerAsk') return { status: 409, body: { error: 'not-delivered' } };
  } });
  const store = await opened(b);
  t.after(() => { store.stop(); b.push(); });
  await until(store, s => s.openAsks.length === 1);
  store.answerAsk('k2', 'Yes', 'chat');
  await until(store, s => /Your answer was not sent \(not-delivered\)/.test(s.openAsks[0]?.error ?? ''));
  b.push(ev(20, A, 'ask', { ...ASK1, state: 'delivering' }), ev(21, A, 'ask', ASK1));
  await b.polled(21);
  const ask = store.getState().openAsks[0];
  assert.equal(ask.state, 'open');
  assert.match(ask.error ?? '', /Your answer was not sent \(not-delivered\)/, 'the delivering push does not wipe it');
  b.push(ev(22, A, 'ask', { ...ASK1, state: 'answered', answer: 'Yes' }));
  await until(store, s => !s.openAsks.length);
});

test('live store Asks: another window\'s answer that fails opens the Ask again with its note gone', { timeout: 20000 }, async (t) => {
  const ASK1 = { id: 'k3', chat: A, folder: '/w', question: 'Ship it?', options: ['Yes'], at: new Date(T0).toISOString(), state: 'open' };
  const b = bridge({ act: async (a) => {
    if (a === 'asks') return { status: 200, body: { asks: [ASK1] } };
    if (a === 'answerAsk') return { status: 409, body: { error: 'ask-delivering' } };
  } });
  const store = await opened(b);
  t.after(() => { store.stop(); b.push(); });
  await until(store, s => s.openAsks.length === 1);
  store.answerAsk('k3', 'Yes', 'chat');
  await until(store, s => /Another answer to this Ask is being sent/.test(s.openAsks[0]?.error ?? ''));
  b.push(ev(30, A, 'ask', ASK1));
  await b.polled(30);
  assert.equal(store.getState().openAsks[0]?.error, undefined, 'the reopen took the waiting note with it');
  store.answerAsk('k3', 'Yes', 'chat');
  await until(store, s => /Another answer to this Ask is being sent/.test(s.openAsks[0]?.error ?? ''));
  b.push(ev(31, A, 'ask', { ...ASK1, state: 'answered', answer: 'Yes' }));
  await until(store, s => !s.openAsks.length);
  b.push(ev(32, A, 'ask', ASK1));
  await b.polled(32);
  assert.equal(store.getState().openAsks[0]?.error, undefined, 'the answered push took the note with it');
});

test('live store: a search pick pages back to its message; opening another chat meanwhile says left, not a failure', async (t) => {
  const many = Array.from({ length: 450 }, (_, i) => ev(i + 1, A, 'user', { text: 'm' + (i + 1) }));
  let release = () => {}; let slow = null;
  const b = bridge({ history: many, slowHistory: { then: (r, j) => (slow ?? Promise.resolve()).then(r, j) } }), store = createLiveStore(createSeededFakeStore(), b.bridge).start();
  t.after(() => { store.stop(); b.push(); release(); });
  const a = () => store.getState().chats.find(c => c.id === A);
  await until(store, () => a()?.messages.length);
  b.fail.add('history');
  assert.equal(await store.reveal(A, 100), false, 'a failed page');
  b.fail.delete('history');
  assert.equal(await store.reveal(A, 100), true, 'paged back to it; the earlier failure does not stop a new pick');
  assert.ok(a().messages.some(m => m.text === 'm100'));
  slow = new Promise(r => { release = r; });
  const pick = store.reveal(A, 2);
  await waitFor(() => b.calls.some(([act, body]) => act === 'events' && body.until < 100), 'the older page');
  store.selectChat(B);
  release(); slow = null;
  assert.equal(await pick, 'left');
});
