// /next's live chats (apps/web/src/next/live-store.mjs): the daemon's list, an opened chat's newest events rebuilt by
// the shared applyEvent, live events on top, and the page drawing them when the window's bridge is there.
import { MERGE_TITLE } from '../apps/web/src/sprint-view-rules.mjs';
import { startTitle } from '../apps/web/src/sprint-scripts-rules.mjs';
import test, { describe } from 'node:test';
import { openLedger } from '../apps/server/ledger.mjs';
import assert from 'node:assert/strict';
import { readdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createLiveStore, toMessages, ago, quoteContext, nearestAt } from '../apps/web/src/next/live-store.mjs';
import { liveCard } from '../apps/web/src/next/live-card.mjs';
import { phoneUsage } from '../apps/web/src/next/phone-chat.mjs';
import { createSeededFakeStore } from '../apps/web/src/next/demo-store.mjs';
import { lastModels, lastPickers, listsAt, listState, listDef, listMark } from '../apps/web/src/model-lists.mjs';
import { startMode, LOOSEST } from '../apps/web/src/security.mjs';
import { TAIL_MAX } from '../packages/protocol/index.mjs';
import { MAX_TEXT, quoted } from '../apps/web/src/helpers.mjs';
import { storeContract } from './next-store-contract.mjs';
import { A, B, C, HISTORY, LIST, LONG, N0, N1, T0, bridge, chunk, ev, fadesWhole, jump, mine, openDist, opened, root, sends, sticksOut, swapBridge, until, updateAskInit, updateNames, waitFor } from './next-live-shared.mjs';
import { fileReadOnly, fileText, fillFile } from './file-text.mjs';

test('live store: the list comes in newest first, the newest open chat loads, its events become /next messages', async (t) => {
  const b = bridge(), store = createLiveStore(createSeededFakeStore(), b.bridge).start();
  t.after(() => { store.stop(); b.push(); });
  const s = await until(store, s => s.chats.find(c => c.id === A)?.messages.length && s.projects.length);
  assert.deepEqual(s.chats.map(c => c.id), [C, A, B], 'newest used first');
  assert.equal(s.activeChatId, A, 'the newest chat that is not archived opens');
  // A message from before today shows its date with the time, and the full date and time on hover (the old screen's msgWhen).
  const timed = s.chats.find(c => c.id === A).messages.find(m => m.time);
  assert.match(timed.time, /^\S+ \d{1,2} \d\d:\d\d$|^\d{1,2} \S+ \d\d:\d\d$/, timed.time);
  assert.match(timed.timeFull, /2026.* \d\d:\d\d:\d\d$/, timed.timeFull);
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

// The goal line (live-store saveGoal): one save at a time per chat. An edit back to the saved text while another save is
// on its way still goes after it, so the box and the daemon end on the last edit; a refused draft saved again with the
// same text is sent again, not taken as already saved.
test('live store: Files opens on a chat\'s project, or on the chat\'s own folder when it is in no project', async (t) => {
  const list = LIST.map(c => c.id === B ? { ...c, folder: '/w/side', state: 'idle' } : c);
  const b = bridge({ list, projects: [{ id: 'p1', name: 'P9 · Event Horizon', folder: '/w/app', work: { kind: 'linked', folder: 'app' } }] }), store = createLiveStore(createSeededFakeStore(), b.bridge).start();
  t.after(() => { store.stop(); b.push(); });
  let s = await until(store, s => s.activeChatId === A && s.projects.length);
  assert.deepEqual(s.fileRoot, { root: 'app', label: 'app' }, 'its project\'s folder');
  store.selectChat(B);
  s = await until(store, s => s.activeChatId === B);
  assert.deepEqual(s.fileRoot, { root: '/w/side', label: '/w/side' }, 'no project: the chat\'s own folder');
});

test('live store: the goal line\'s last edit wins over a save on its way, and a refused draft is sent again', async (t) => {
  const held = [];
  const b = bridge({ act: (action, body) => action === 'macroRuns' ? { status: 200, body: { runs: [], goal: 'Saved' } }
    : action === 'goalLine' ? new Promise(r => held.push(() => r(body.text.includes('\t') ? { status: 400, body: { error: 'goal-refused' } } : { status: 200, body: { goal: body.text } })))
    : null });
  const store = createLiveStore(createSeededFakeStore(), b.bridge).start();
  t.after(() => { store.stop(); b.push(); });
  await until(store, s => s.activeChatId === A && s.goal === 'Saved');
  const sent = () => b.calls.filter(([a]) => a === 'goalLine').map(([, x]) => x.text);
  store.saveGoal(A, 'Draft one');
  await waitFor(() => held.length === 1, 'the first save');
  store.saveGoal(A, 'Draft two'); store.saveGoal(A, 'Saved');
  held.shift()();
  await waitFor(() => held.length === 1, 'the second save');
  assert.deepEqual(sent(), ['Draft one', 'Saved'], 'one save at a time, and the edit back to the saved text goes after the one on its way');
  held.shift()();
  let s = await until(store, s => s.goal === 'Saved' && !held.length);
  store.saveGoal(A, 'Bad\tline');
  await waitFor(() => held.length === 1, 'the refused save'); held.shift()();
  s = await until(store, s => s.chats.find(c => c.id === A).sendError?.startsWith('The goal line was not saved'));
  assert.equal(s.goal, 'Saved', 'a refused save keeps the saved text');
  store.saveGoal(A, 'Bad\tline');
  await waitFor(() => held.length === 1, 'the same draft saved again'); held.shift()();
  assert.deepEqual(sent().slice(-2), ['Bad\tline', 'Bad\tline'], 'Enter on an unchanged refused draft sends it again');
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
  const usage = async () => ({ status: 200, body: { limits: { claude: { fiveHour: { usedPercent: 40, resetsAt: left(150) }, sevenDay: { usedPercent: 10, resetsAt: left(5 * 1440) } } },
    // The daemon's size for this chat: Claude's auto-compact window (CLAUDE_CODE_AUTO_COMPACT_WINDOW) caps the model's 200.
    contexts: [{ conversation: A, provider: 'claude', used: 50, size: 100 }] } });
  const store = createLiveStore(createSeededFakeStore(), b.bridge, undefined, undefined, usage).start();
  t.after(() => { store.stop(); b.push(); });
  store.watchUsage(); // the card's usage section on screen
  let s = await until(store, s => s.macros.length === 3 && s.workspace.hasGit && s.usage.windows.length === 2 && s.workspace.folder === '/w/p9');
  assert.deepEqual(s.macros, [{ id: 'm1', title: 'Run tests', shortcut: 'Ctrl T', key: 'Ctrl+T', running: false, note: 'Finished', warn: false, output: true }, { id: 'm2', title: 'Summarize', shortcut: '', running: false },
    { id: 'm3', title: 'Deploy', shortcut: '', running: false, note: 'Changed outside P9: make ship', warn: true }], 'the project\'s macros, none running, the key that runs one, the last run\'s end and a changed command');
  assert.deepEqual(s.usage.windows.map(w => [w.label, w.usedPercent, w.pacePercent]), [['5h', 40, 50], ['7d', 10, 29]], 'used, and how much of each window is gone');
  assert.equal(s.usage.contextPercent, undefined, 'no context reading yet');
  assert.deepEqual(s.workspace, { folder: '/w/p9', hasGit: true, branch: 'next/x', status: '2 changed · ↑2', scripts: [] });
  assert.deepEqual(s.artifacts.map(a => [a.title, a.kind, a.detail]), [['Demo page', 'HTML', 'html']]);
  assert.ok(!s.macros.some(m => m.id.startsWith('m-')), 'never the seeded macros');
  b.push(ev(10, A, 'update', { sessionUpdate: 'usage_update', used: 50, size: 200 }));
  s = await until(store, s => s.usage.contextPercent === 50); // 50 of the capped 100, not of the whole 200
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
  const listed = b.calls.filter(([a]) => a === 'macros').length;
  assert.ok(store.toggleMacro('m2'));
  s = await until(store, s => s.chats.find(c => c.id === A).sendError);
  // A refused prompt macro (removed or changed outside P9) reads the list again, so the card stops offering it.
  await waitFor(() => b.calls.filter(([a]) => a === 'macros').length > listed, 'the list read again after a refused prompt macro');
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
  // The computer's clock set back since the last click (a time sync does that): a new click still runs.
  await new Promise(r => setTimeout(r, 550));
  const now = Date.now; Date.now = () => now() - 60_000;
  try { store.toggleMacro('m4'); await waitFor(() => sends() === 2, 'a click after the clock was set back sends'); } finally { Date.now = now; }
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

// The card's plan lines stay on screen: a read that fails, answers nothing or names no window for this agent keeps the last
// ones, another machine's card (the same read) starts with them, and a window shown again reads at once.
test('live card: the plan lines stay through a failed or empty read, a hidden window and another machine\'s chat', async (t) => {
  const tick = () => new Promise(r => setTimeout(r, 0)), later = () => 1;
  const day = 86400000, row = { fiveHour: { usedPercent: 40, resetsAt: Date.now() + day / 10 }, sevenDay: { usedPercent: 10, resetsAt: Date.now() + 5 * day } };
  let answer = { status: 200, body: { limits: { claude: row, signedOut: [] } } }, reads = 0;
  const usage = async () => { reads++; if (answer instanceof Error) throw answer; return answer; };
  const chat = { id: 'a', loaded: true, agent: 'claude', folder: '/w', events: [] };
  const make = () => liveCard({ call: async () => ({ status: 503, body: {} }), usage, chat: () => chat, emit() {}, later });
  const had = Object.getOwnPropertyDescriptor(globalThis, 'document'), page = Object.assign(new EventTarget(), { hidden: false });
  let shownBy = 0; const add = page.addEventListener, drop = page.removeEventListener; // who waits for the page to be shown again
  page.addEventListener = (type, fn) => { if (type === 'visibilitychange') shownBy++; add.call(page, type, fn); };
  page.removeEventListener = (type, fn) => { if (type === 'visibilitychange') shownBy--; drop.call(page, type, fn); };
  Object.defineProperty(globalThis, 'document', { value: page, configurable: true, writable: true });
  const card = make(), lines = (c = card) => c.view(chat).usage.windows.map(w => w.label + ' ' + w.usedPercent);
  t.after(() => { if (had) Object.defineProperty(globalThis, 'document', had); else delete globalThis.document; });
  card.watch(); await tick();
  assert.deepEqual(lines(), ['5h 40', '7d 10']);
  for (const [what, next] of Object.entries({
    'a refused read': { status: 503, body: {} }, 'no answer': new Error('gone'), 'an answer with no limits': { status: 200, body: {} },
    'no row for the agent': { status: 200, body: { limits: { claude: null, signedOut: [] } } },
    'a row with no window': { status: 200, body: { limits: { claude: { notReported: true }, signedOut: [] } } },
  })) { answer = next; card.usage(); await tick(); assert.deepEqual(lines(), ['5h 40', '7d 10'], what); }
  const far = make();
  assert.deepEqual(lines(far), ['5h 40', '7d 10'], 'another machine\'s chat draws them before its own first read');
  // Hidden: nothing is read. Shown again it reads, with no focus event (a phone may send none).
  answer = { status: 200, body: { limits: { claude: { ...row, fiveHour: { ...row.fiveHour, usedPercent: 55 } }, signedOut: [] } } };
  page.hidden = true;
  const before = reads;
  card.usage(); await tick();
  assert.equal(reads, before, 'a hidden window reads nothing');
  page.hidden = false; page.dispatchEvent(new Event('visibilitychange')); await tick();
  assert.equal(reads, before + 1);
  assert.deepEqual(lines(), ['5h 55', '7d 10']);
  // Signed out is an answer, not a gap: the lines go.
  answer = { status: 200, body: { limits: { claude: null, signedOut: ['claude'] } } };
  card.usage(); await tick();
  assert.deepEqual(lines(), []);
  assert.equal(shownBy, 1);
  card.stop();
  assert.equal(shownBy, 0, 'a stopped card leaves no listener behind');
  far.stop();
});

// A phone whose network changed can have a read that never answers: it is given up, so the lines stay and the next read comes.
test('live card: a phone\'s plan read that never answers is given up: the lines stay and the next read comes', async (t) => {
  const tick = () => new Promise(r => setTimeout(r, 0)), limits = { claude: { fiveHour: { usedPercent: 40, resetsAt: Date.now() + 9e6 } }, signedOut: [] };
  const giveUp = new AbortController(), waits = []; let hang = false, reads = 0;
  t.mock.method(AbortSignal, 'timeout', ms => { waits.push(ms); return giveUp.signal; });
  t.mock.method(globalThis, 'fetch', async (url, { signal }) => {
    assert.equal(url, '/usage'); reads++;
    if (hang) return new Promise((_, no) => signal?.addEventListener('abort', () => no(signal.reason)));
    return Response.json({ limits });
  });
  const chat = { id: 'a', loaded: true, agent: 'claude', folder: '/w', events: [] };
  const card = liveCard({ call: async () => ({ status: 503, body: {} }), usage: phoneUsage, chat: () => chat, emit() {}, later: () => 1 });
  t.after(() => card.stop());
  const lines = () => card.view(chat).usage.windows.map(w => w.label + ' ' + w.usedPercent);
  card.watch(); await waitFor(() => lines().length, 'the first read');
  hang = true; card.usage(); await tick();
  card.usage(); await tick();
  assert.equal(reads, 2, 'one read at a time');
  hang = false; limits.claude.fiveHour.usedPercent = 55; giveUp.abort();
  assert.deepEqual(lines(), ['5h 40']);
  await waitFor(() => lines()[0] === '5h 55', 'the next read');
  assert.equal(reads, 3);
  assert.ok(waits.length === 3 && waits.every(ms => ms > 0 && ms <= 60000), 'every read has a limit: ' + waits);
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

// The old desktop's hidden-window rule (claude-usage-screens): a hidden window reads no plan limits, so the daemon's poll can
// stop, and nothing waits to read later; shown again (the window's focus) it reads at once.
test('live card: a hidden window reads no usage and waits for none; shown again it reads at once', async (t) => {
  const had = Object.hasOwn(globalThis, 'document'), was = globalThis.document;
  globalThis.document = { hidden: true };
  t.after(() => { if (had) globalThis.document = was; else delete globalThis.document; });
  const timers = [], later = (fn, ms) => { timers.push([fn, ms]); return timers.length; }, tick = () => new Promise(r => setTimeout(r, 0));
  let reads = 0;
  const card = liveCard({ call: async () => ({ status: 503, body: {} }), usage: async () => { reads++; return { status: 200, body: { limits: {} } }; }, chat: () => null, emit() {}, later });
  card.watch(); await tick();
  assert.deepEqual([reads, timers.length], [0, 0], 'no usage read while the window is hidden, and none waiting');
  globalThis.document.hidden = false;
  card.refresh(); await tick();
  assert.equal(reads, 1, 'shown again, it reads at once');
  assert.ok(timers.some(([, ms]) => ms === 60000), 'and each minute after');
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
  const GIT = { e: { status: 409, body: { error: 'not-a-repo' } }, f: { status: 409, body: { error: 'status-failed' } }, g: { status: 409, body: { error: 'folder-unavailable' } }, h: { status: 409, body: { error: 'git-missing-mac' } } };
  let a = { status: 200, body: { branch: 'main', ahead: 0, behind: 1, files: [{ path: 'x', xy: ' M' }] } };
  const call = (action, { id }) => {
    calls.push([action, id]);
    if (action === 'gitStatus' && id === 'd' && !held.has(id)) return new Promise(r => held.set(id, () => r({ status: 200, body: { branch: 'main', files: [] } })));
    return Promise.resolve({ gitStatus: id === 'a' ? a : GIT[id] ?? { status: 200, body: { branch: 'main', files: [] } }, macros: { status: 200, body: { macros: [] } },
      macroRuns: { status: 200, body: { runs: [] } }, chatFolder: { status: 200, body: { folder: '/w', cursor: 1 } } }[action]);
  };
  const chats = Object.fromEntries(['a', 'd', 'e', 'f', 'g', 'h'].map(id => [id, { id, loaded: true, project: 'p', agent: 'x', events: [] }]));
  const timers = [], card = liveCard({ call, usage: null, chat: id => chats[id], emit() {}, later: fn => timers.push(fn) });
  const n = (act, id) => calls.filter(c => c[0] === act && c[1] === id).length, status = id => card.view(chats[id]).workspace.status;
  for (const id of ['a', 'e', 'f', 'g', 'h']) card.view(chats[id]);
  assert.equal(status('d'), 'Reading git…', 'a git read not back yet says so');
  await tick();
  assert.equal(status('a'), '1 changed · ↓1');
  assert.equal(status('e'), 'No git repository', 'only not-a-repo says no repository');
  assert.equal(status('f'), 'Git status unavailable', 'a failed git command is not "no repository"');
  assert.equal(status('g'), 'Folder unavailable');
  assert.match(status('h'), /^Git is not installed\. .*xcode-select --install/, 'a Mac without its tools says how to install git');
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
  // Other: a second chat working beside A, stopped while away.
  const history = [...HISTORY], list = [...LIST.map(c => ({ ...c })), { id: 'chat-other', provider: 'claude', title: 'Other', folder: '/w', created: T0, used: T0 + 7000, state: 'idle' }];
  const b = bridge({ history, list, act: a => a === 'macroRuns' && { status: 200, body: { runs: [] } } });
  const store = createLiveStore(createSeededFakeStore(), b.bridge).start();
  // The agents' model lists are shared by every store (module state): this test's late config would hide the next test's.
  t.after(() => { store.stop(); b.push(); if (!had) delete globalThis.document; for (const o of [lastModels, lastPickers, listsAt]) for (const k in o) delete o[k]; });
  await until(store, s => s.chats.find(c => c.id === A)?.messages.length);
  const heads = () => b.calls.filter(([a, body]) => a === 'events' && body.only?.length === 0).length, polls = () => b.calls.filter(([a, body]) => a === 'events' && !body.only).length;
  assert.equal(heads(), 1);
  assert.equal(store.getState().chats.find(c => c.id === 'chat-other')?.state, 'idle');
  // While away: 500 events in A (its reply going on), B renamed, A pinned, Other stopped and a chat made. Their own events are
  // in the skipped gap: only the list the catch-up reads says so.
  const away = Array.from({ length: 500 }, (_, i) => chunk(9 + i, A, i === 499 ? ' Last piece.' : ' x'));
  history.push(...away); list[1].title = 'Renamed while away'; list[0].pinned = true; list[3].state = 'stopped';
  list.push({ id: 'chat-made-away', provider: 'claude', title: 'Made away', folder: '/w', created: T0 + 9500, used: T0 + 9500, state: 'idle' });
  b.push(...away);
  let s = await until(store, s => s.chats.find(c => c.id === B)?.title === 'Renamed while away');
  assert.equal(s.chats.find(c => c.id === A)?.pinned, true, 'the pin made while away');
  assert.equal(s.chats.find(c => c.id === 'chat-other')?.state, 'stopped', 'the chat stopped while away');
  assert.equal(s.chats.find(c => c.id === 'chat-made-away')?.title, 'Made away', 'the chat made while away has its row');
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
  assert.deepEqual([s.live.error, s.live.lost], [null, false], 'not said yet (next-reconnect.test.mjs has when)');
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
  const M = '44444444-4444-4444-8444-444444444444', history = [...HISTORY], list = LIST.map(c => ({ ...c }));
  const b = bridge({ history, list }), store = createLiveStore(createSeededFakeStore(), b.bridge).start();
  t.after(() => { store.stop(); b.push(); });
  await until(store, s => s.chats.find(c => c.id === A)?.messages.length);
  // A move is refused while a turn runs (move.mjs turn-running), so a moved history ends with its turn closed.
  const old = [ev(9, M, 'created', { provider: 'claude', title: 'Moved', folder: '/w', project: 'p1' }), ev(10, M, 'project', { project: 'p1' }), ev(11, M, 'archived', { archived: true }),
    ev(12, M, 'user', { text: 'carry this over' }), chunk(13, M, 'On it.'), ev(14, M, 'turn-end', { stopReason: 'end_turn' }), ev(15, M, 'moved-in', { from: 'laptop', to: '/w' })];
  history.push(...old);
  // The list disagrees with the events on every field the move sets, so a list read taken onto the row shows.
  list.push({ id: M, provider: 'claude', title: 'Listed', folder: '/w', project: 'p2', created: T0, used: T0, state: 'running', archived: true });
  const lists = b.calls.filter(([a]) => a === 'list').length;
  b.push(...old);
  await b.polled(15);
  const row = () => store.getState().chats.find(c => c.id === M);
  assert.deepEqual([row().state, row().projectId, row().projectName, row().archived, row().title], ['stopped', null, 'No project', false, 'Moved']);
  assert.ok(store.selectChat(M));
  await until(store, s => s.chats.find(c => c.id === M).messages.some(m => m.text === 'carry this over'));
  assert.deepEqual([row().state, row().projectId, row().archived], ['stopped', null, false], 'its replayed history ends at the move');
  assert.ok(row().messages.some(x => /Moved here from another computer/.test(x.divider)), 'the move notice, from the history read');
  assert.ok(b.calls.some(([a, body]) => a === 'events' && body.only?.[0] === M), 'its history was read, not taken from the live events');
  // A batch of events reads no list: the row above is the events' own.
  assert.equal(b.calls.filter(([a]) => a === 'list').length, lists, 'no list read for the move: nothing to fail or come back late');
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

// A chat's read P9 refuses says why in its own words; one it does not answer says nothing yet. Both ask again up to the same
// cursor until it loads.
test('live store: a chat\'s read that fails says why and reads again to the same cursor until it loads', { timeout: 30000 }, async (t) => {
  const answers = [{ status: 503, body: { error: 'daemon-unavailable', host: 'test-host' } }, { status: 404, body: { error: 'daemon-outdated' } },
    { status: 401, body: { error: 'signed-out' } }, 'throw'];
  const history = [...HISTORY], b = bridge({ history }), reads = [];
  const refusing = async (action, body) => {
    if (action === 'events' && body.only?.[0] === A) {
      reads.push(body.until);
      const a = answers.shift();
      if (a === 'throw') throw new Error('no answer');
      if (a) return a;
    }
    return b.bridge(action, body);
  };
  const store = createLiveStore(createSeededFakeStore(), refusing).start();
  t.after(() => { store.stop(); b.push(); });
  const chat = () => store.getState().chats.find(c => c.id === A);
  const said = new Set(); store.subscribe(() => { if (chat()?.loadError) said.add(chat().loadError); });
  await waitFor(() => reads.length === 1, 'the first read');
  // A live event lands between the refused reads: the daemon has it after the first read's cursor, so a read that asked up
  // to the newest cursor would bring it twice (from the history and from the buffer).
  const live = ev(9, A, 'user', { text: 'Sent while it failed' });
  history.push(live); b.push(live);
  await b.polled(9);
  await until(store, () => chat()?.messages.length);
  assert.deepEqual([...said], ['P9 is out of date. Update or restart it. Retrying…', 'P9 refused this window (signed-out). Retrying…'], 'a refusal at once, no answer not yet');
  assert.equal(chat().loadError, null, 'the loaded chat says nothing more');
  assert.deepEqual(chat().messages.filter(m => m.role === 'user').map(m => m.text), ['Read the deploy log', 'Sent while it failed'],
    'its history, then the live event once');
  assert.equal(reads.length, 5, 'four refused reads, then the one that loads');
  assert.deepEqual(reads, [8, 8, 8, 8, 8], 'every read asks up to the cursor it started at');
});

test('live store: the front chat keeps its headset and its name when New chat drew its row before the daemon\'s created', async (t) => {
  const b = bridge(), store = createLiveStore(createSeededFakeStore(), b.bridge).start();
  t.after(() => { store.stop(); b.push(); });
  await until(store, s => s.chats.find(c => c.id === A)?.messages.length);
  // A's row is already drawn, as New chat draws one from the create's answer; then the daemon's created marks it the front chat.
  b.push(ev(10, A, 'created', { provider: 'claude', title: 'Capcom', folder: '', front: true }));
  let s = await until(store, s => s.chats.find(c => c.id === A)?.front);
  assert.equal(s.chats.find(c => c.id === A).title, 'Capcom');
  b.push(ev(11, A, 'update', { sessionUpdate: 'session_info_update', title: 'Antigravity set_mode, effort default, git remote' }), chunk(12, A, 'ok'));
  s = await until(store, s => s.chats.find(c => c.id === A).messages.at(-1)?.text === 'ok');
  assert.equal(s.chats.find(c => c.id === A).title, 'Capcom', "the agent's title does not rename the front chat");
});

test('live store: a named title stays, a waiting or running chat is Working, notes say who sent them', async (t) => {
  const D = '44444444-4444-4444-8444-444444444444', E = '55555555-5555-4555-8555-555555555555';
  const list = [{ ...LIST[0], title: 'My name', named: true, waiting: true }, LIST[1], { id: D, provider: 'codex', title: 'Bg', folder: '/w', created: T0, used: T0, state: 'running', unprompted: true },
    { id: E, provider: 'codex', title: 'Turning', folder: '/w', created: T0, used: T0 - 1, state: 'turn' }];
  const history = [ev(1, A, 'update', { sessionUpdate: 'session_info_update', title: 'Agent title' }), ev(2, A, 'user', { text: 'from B', from: B, fromTitle: 'Old chat' }),
    ev(3, A, 'note', { text: 'a P9 note', from: 'p9' }), ev(4, A, 'note', { text: 'a note', from: B }), ev(5, A, 'user', { text: 'from a gone chat', from: 'gone-id' }), ev(7, A, 'user', { text: 'sent before titles were kept', from: B }), ev(6, A, 'approval', { request: 'r1', toolCall: { title: 'Edit x' }, options: [{ optionId: 'y', name: 'Allow', kind: 'allow_once' }] }),
    ev(8, A, 'user', { text: 'a question', ask: true, from: B })];
  const b = bridge({ list, history }), store = createLiveStore(createSeededFakeStore(), b.bridge).start();
  t.after(() => { store.stop(); b.push(); });
  let s = await until(store, s => s.chats.find(c => c.id === A)?.messages.length);
  const a = s.chats.find(c => c.id === A);
  assert.equal(a.title, 'My name', "the agent's title does not replace a named one");
  assert.equal(a.state, 'needs-review');
  assert.deepEqual(a.messages.filter(m => m.role === 'user' && !m.other), [], "what other chats and P9 sent is no bubble");
  const named = () => store.getState().chats.find(c => c.id === A).messages.find(m => m.role === 'lane').events.map(e => e.label.split(' · ')[0]);
  assert.deepEqual(named(), ['Message from Old chat', 'Note from P9', 'Note from Old chat', 'Message from a deleted chat', 'Message from Old chat', 'Question from Old chat'], "in the line, by kind and sender: another chat's title, or P9 (its from is 'p9', not a chat)");
  assert.equal(new Set(a.messages.map(m => m.id)).size, a.messages.length, 'each message keeps its own id, not its sender\'s');
  assert.equal(s.chats.find(c => c.id === D).state, 'running', 'a run nobody prompted is Working before it is opened');
  assert.equal(s.chats.find(c => c.id === E).state, 'running', "the daemon's turn state is Working");
  assert.equal(s.chats.find(c => c.id === B).state, 'stopped');
  // The daemon's answer alone clears the ask, before any turn-end.
  b.push(ev(9, A, 'answered', { request: 'r1', answer: { outcome: { outcome: 'selected', optionId: 'y' } } }));
  s = await until(store, s => s.chats.find(c => c.id === A).state !== 'needs-review');
  assert.ok(!s.chats.find(c => c.id === A).messages.some(m => m.ask), 'the answered approval is gone');
  assert.equal(s.chats.find(c => c.id === A).messages.findLast(m => m.role !== 'lane').divider, 'You chose: Allow');
  for (const [cursor, yes, line] of [[9.1, true, 'Lead allowed this once: scratch'], [9.2, false, 'Lead said no: scratch']]) {
    b.push(ev(cursor, A, 'answered', { request: 'r1', from: B, by: 'Lead', why: 'scratch', yes, answer: { outcome: { outcome: 'selected', optionId: 'y' } } }));
    await until(store, s => s.chats.find(c => c.id === A).messages.some(m => m.divider === line));
  }
  b.push(ev(10, A, 'turn-end', { stopReason: 'end_turn' }));
  s = await until(store, s => s.chats.find(c => c.id === A).state === 'idle');
  // A rename of the sender redraws each heading with no send-time title (a note, an old message), with no reload.
  b.push(ev(11, B, 'created', { title: 'Old chat renamed' }));
  await until(store, () => named().some(l => l.endsWith('Old chat renamed')));
  assert.deepEqual(named(), ['Message from Old chat', 'Note from P9', 'Note from Old chat renamed', 'Message from a deleted chat', 'Message from Old chat renamed', 'Question from Old chat renamed']);
  // Deleting the sender redraws the same entries as a deleted chat; a send-time title stays.
  b.push(ev(12, B, 'deleted', {}));
  await until(store, () => named().at(-1) === 'Question from a deleted chat');
  assert.deepEqual(named(), ['Message from Old chat', 'Note from P9', 'Note from a deleted chat', 'Message from a deleted chat', 'Message from a deleted chat', 'Question from a deleted chat']);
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

// L87: the card's Background tasks are the open chat's, as the daemon lists them: from the list before its events are
// read, from each tasks event after, and none once the chat stops.
test('live store: the card lists the open chat\'s background tasks from the list and its tasks events; a stop clears them', async (t) => {
  const list = [{ ...LIST[0], tasks: 1, taskList: [{ id: 'k1', title: 'npm run watch', kind: 'Command', at: T0 }] }, LIST[1], LIST[2]];
  const b = bridge({ list }), store = createLiveStore(createSeededFakeStore(), b.bridge).start();
  t.after(() => { store.stop(); b.push(); });
  let s = await until(store, s => s.activeChatId === A && s.chats.find(c => c.id === A)?.messages.length);
  assert.deepEqual(s.tasks.map(({ id, title, kind, status }) => [id, title, kind, status]), [['k1', 'npm run watch', 'Command', 'running']], 'the list\'s tasks, not the preview\'s');
  assert.match(s.tasks[0].elapsed, /^since /, 'it says when the task started');
  b.push(ev(9, A, 'tasks', { n: 2, list: [{ id: 'k1', title: 'npm run watch', kind: 'Command', at: T0 }, { id: 'k2', title: 'Monitor running', kind: 'Monitor', at: null }] }));
  s = await until(store, s => s.tasks.length === 2);
  assert.deepEqual(s.tasks.map(r => [r.title, r.elapsed.startsWith('since ') ? 'since' : r.elapsed]), [['npm run watch', 'since'], ['Monitor running', 'running']]);
  b.push(ev(10, A, 'stopped', { result: 'stopped', ended: { turn: false, tasks: 2 } }));
  s = await until(store, s => s.tasks.length === 0);
  assert.ok(store.selectChat(B));
  s = await until(store, s => s.activeChatId === B);
  assert.deepEqual(s.tasks, [], 'another chat shows its own (none)');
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

test('live store: the open chat deleted elsewhere closes and no other opens by itself; deleted here, the next one not archived opens; projects follow project events; a failed poll says so', async (t) => {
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
  let s = await until(store, s => s.closed && !s.activeChatId);
  assert.ok(!s.chats.some(c => c.id === A)); assert.equal(s.live.error, 'The chat you had open was deleted.');
  await store.reload(); assert.equal(store.getState().activeChatId, null, 'reading the list again opened a chat');
  store.selectChat(B); s = await until(store, s => s.activeChatId === B && s.chats.find(c => c.id === B).loading === false);
  assert.ok(!s.closed && !s.live.error);
  b.fail.add('poll'); b.push();
  s = await until(store, s => s.live.offline);
  b.fail.delete('poll'); b.push(ev(11, B, 'renamed', { title: 'Back' }));
  await until(store, s => !s.live.offline);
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
  assert.equal(a().earlierError, 'Cannot reach P9. Press Show earlier to try again.');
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

test('live store: a long fork keeps the line where it begins after its copied history, on a first read and after Show earlier', async (t) => {
  const copied = Array.from({ length: 250 }, (_, i) => ev(i + 1, A, 'user', { text: 'm' + (i + 1), _meta: { 'p9/fork': true } }));
  const b = bridge({ history: [...copied, ev(251, A, 'forked', { from: B, title: 'Old chat' }), ev(252, A, 'user', { text: 'new here' })] }), store = createLiveStore(createSeededFakeStore(), b.bridge).start();
  t.after(() => { store.stop(); b.push(); });
  const a = () => store.getState().chats.find(c => c.id === A);
  const around = () => { const m = a().messages, i = m.findIndex(x => x.origin); return [m.filter(x => x.origin).length, m[i - 1]?.text, m[i]?.divider, m[i]?.origin, m[i + 1]?.text, m[0]?.text]; };
  await until(store, () => a()?.messages.length);
  assert.deepEqual(around(), [1, 'm250', 'Forked from "Old chat".', { id: B, working: false }, 'new here', 'm53']);
  assert.ok(!a().working, 'the copied messages started no turn');
  store.showEarlier(A);
  await until(store, () => a().messages[0]?.text === 'm1');
  assert.deepEqual(around(), [1, 'm250', 'Forked from "Old chat".', { id: B, working: false }, 'new here', 'm1']);
});

// A tool stopped mid-run (a Stop writes no closing update) whose call is above the drawn page stops running once
// Show earlier brings it in, when a turn end is already drawn below it. With no turn end drawn yet it may still be going.
test('live store: Show earlier ends an older page\'s open tool when a turn end is already drawn, and leaves it while none is', async (t) => {
  const steps = (a) => a.messages.flatMap(m => m.steps ?? []);
  for (const ended of [true, false]) {
    const many = Array.from({ length: 450 }, (_, i) => ev(i + 1, A, 'user', { text: 'm' + (i + 1) }));
    many[99] = ev(100, A, 'update', { sessionUpdate: 'tool_call', toolCallId: 'old', title: 'Run the tests', kind: 'execute', status: 'in_progress' });
    if (ended) many[299] = ev(300, A, 'turn-end', { stopReason: 'cancelled' });
    const b = bridge({ history: many }), store = createLiveStore(createSeededFakeStore(), b.bridge).start();
    t.after(() => { store.stop(); b.push(); });
    const a = () => store.getState().chats.find(c => c.id === A);
    await until(store, () => a()?.messages.length);
    assert.equal(steps(a()).length, 0, 'the tool call is above the drawn page');
    store.showEarlier(A);
    await until(store, () => steps(a()).length === 1);
    assert.deepEqual(steps(a()).map(x => [x.label, x.status]), [['Run the tests', ended ? 'done' : 'running']], ended ? 'ended by the turn end below' : 'no turn end drawn: it may still run');
  }
});

// Two more ways the older page's tool can come out wrong: a status update for it already drawn below (kept until its call
// is loaded) must not set it running again, and a turn end drawn before the chat was read again must not end a newer turn.
test('live store: Show earlier ends an older stopped tool whose status update is drawn below, and a chat read again forgets the turn end it had drawn', async (t) => {
  const steps = (a) => a.messages.flatMap(m => m.steps ?? []);
  const a = (store) => store.getState().chats.find(c => c.id === A);
  {
    const many = Array.from({ length: 450 }, (_, i) => ev(i + 1, A, 'user', { text: 'm' + (i + 1) }));
    many[99] = ev(100, A, 'update', { sessionUpdate: 'tool_call', toolCallId: 'old', title: 'Run the tests', kind: 'execute', status: 'pending' });
    many[299] = ev(300, A, 'update', { sessionUpdate: 'tool_call_update', toolCallId: 'old', status: 'in_progress' });
    many[349] = ev(350, A, 'turn-end', { stopReason: 'cancelled' });
    const b = bridge({ history: many }), store = createLiveStore(createSeededFakeStore(), b.bridge).start();
    t.after(() => { store.stop(); b.push(); });
    await until(store, () => a(store)?.messages.length);
    store.showEarlier(A);
    await until(store, () => steps(a(store)).length === 1);
    assert.deepEqual(steps(a(store)).map(x => [x.label, x.status]), [['Run the tests', 'done']], 'its update drawn below does not start it again');
  }
  {
    const history = Array.from({ length: 250 }, (_, i) => ev(i + 1, A, 'user', { text: 'm' + (i + 1) }));
    history[199] = ev(200, A, 'turn-end', { stopReason: 'end_turn' });
    const b = bridge({ history }), store = createLiveStore(createSeededFakeStore(), b.bridge).start();
    t.after(() => { store.stop(); b.push(); });
    await until(store, () => a(store)?.messages.length);
    // A new turn whose tool runs on while more than a page of events comes in after it.
    const later = [ev(251, A, 'update', { sessionUpdate: 'tool_call', toolCallId: 'new', title: 'Run an agent', kind: 'think', status: 'in_progress' }),
      ...Array.from({ length: 300 }, (_, i) => ev(252 + i, A, 'user', { text: 'm' + (252 + i) }))];
    history.push(...later); b.push(...later);
    await until(store, () => a(store).messages.some(m => m.text === 'm551'));
    assert.ok(store.selectChat(B)); // A leaves: dropped to its tail, read again when it comes back
    assert.ok(store.selectChat(A));
    await until(store, () => a(store).messages.some(m => m.text === 'm551') && !a(store).messages.some(m => m.text === 'm300'));
    assert.equal(steps(a(store)).length, 0, 'the tool call is above the page read again');
    store.showEarlier(A);
    await until(store, () => steps(a(store)).length === 1);
    assert.deepEqual(steps(a(store)).map(x => [x.label, x.status]), [['Run an agent', 'running']], 'no turn end below this read: it may still run');
  }
  {
    // The newest turn is longer than a page: the turn end comes in with the first Show earlier, and still ends the
    // stopped tool the second one brings in.
    const many = Array.from({ length: 600 }, (_, i) => ev(i + 1, A, 'user', { text: 'm' + (i + 1) }));
    many[49] = ev(50, A, 'update', { sessionUpdate: 'tool_call', toolCallId: 'old', title: 'Run the tests', kind: 'execute', status: 'in_progress' });
    many[249] = ev(250, A, 'turn-end', { stopReason: 'cancelled' });
    const b = bridge({ history: many }), store = createLiveStore(createSeededFakeStore(), b.bridge).start();
    t.after(() => { store.stop(); b.push(); });
    await until(store, () => a(store)?.messages.length);
    store.showEarlier(A);
    await until(store, () => a(store).messages.some(m => m.text === 'm201'));
    assert.equal(steps(a(store)).length, 0, 'the tool call is two pages up');
    store.showEarlier(A);
    await until(store, () => steps(a(store)).length === 1);
    assert.deepEqual(steps(a(store)).map(x => [x.label, x.status]), [['Run the tests', 'done']], 'ended by the turn end on the page below it');
  }
});

// MIGRATION-PLAN Part 2 PR 3: send, Stop and approve through liveCall, each under its own operation ID.
// The open chat's own agent's models (an empty chat also lists every other agent's, to change agent).

test('live store: a chat grown past one page drops to its newest page when you leave it, and reads again when opened', async (t) => {
  const many = Array.from({ length: 450 }, (_, i) => ev(i + 1, A, 'user', { text: 'm' + (i + 1) }));
  const b = bridge({ history: many }), store = createLiveStore(createSeededFakeStore(), b.bridge).start();
  t.after(() => { store.stop(); b.push(); });
  const a = () => store.getState().chats.find(c => c.id === A);
  await until(store, () => a()?.messages.length);
  store.showEarlier(A);
  await until(store, () => a().messages.length === 400);
  const reads = () => b.calls.filter(([act, body]) => act === 'events' && body.only?.[0] === A && body.after === 0 && body.until !== 250).length;
  const before = reads();
  assert.ok(store.selectChat(B)); assert.ok(store.selectChat(A));
  await waitFor(() => reads() === before + 1, 'A read again on reopen');
  await until(store, () => a().messages.length === 200);
  assert.deepEqual([a().messages[0]?.text, a().messages.at(-1)?.text, a().more, a().pages], ['m251', 'm450', true, 0], 'reopened on its newest page, Show earlier again');
  // One page or less stays loaded: leaving and coming back reads nothing.
  const once = reads();
  assert.ok(store.selectChat(B)); assert.ok(store.selectChat(A));
  await until(store, () => a().messages.length === 200);
  assert.equal(reads(), once, 'a chat of one page is not read again');
  console.log('PASS web-drop: reads ' + before + ' -> ' + once);
});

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

// A chat handed off to Remote Control refuses a send (the terminal runs its session). The box gets the text back
// with the daemon's reason and a Take it back; only after that does the next send carry takeBack, and only that one.
test('live store: a send refused as handed off offers Take it back; the next send carries takeBack, then none do', async (t) => {
  let handed = true;
  const b = bridge({ act: (a, body) => a === 'prompt' && (handed && !body.takeBack ? { status: 409, body: { error: 'handed-off', message: 'This chat was handed off to Remote Control and runs in a terminal.' } } : (handed = false, { status: 202, body: {} })) });
  const store = await opened(b);
  t.after(() => { store.stop(); b.push(); });
  const chat = () => store.getState().chats.find(c => c.id === A);
  assert.match(await store.sendMessage(A, 'still here?', 'user'), /handed off to Remote Control/);
  assert.deepEqual([chat().handedOff, chat().takingBack, sends(b)[0].takeBack], [true, false, undefined], 'refused, Take it back offered, nothing taken back yet');
  assert.match(chat().sendError, /Remote Control/, 'the reason is said under the box');
  assert.match(await store.sendMessage(A, 'again', 'user'), /Remote Control/, 'a plain send again is refused again');
  store.takeBack(A);
  assert.deepEqual([chat().handedOff, chat().takingBack, chat().sendError], [false, true, null], 'taken back: the reason goes, the line says the next send resumes it');
  assert.equal(await store.sendMessage(A, 'back here', 'user'), null);
  assert.equal(sends(b).at(-1).takeBack, true, 'the send after Take it back carries it');
  assert.deepEqual([chat().handedOff, chat().takingBack], [false, false]);
  assert.equal(await store.sendMessage(A, 'and on', 'user'), null);
  assert.equal(sends(b).at(-1).takeBack, undefined, 'only that one send carries it');
  store.takeBack(A);
  assert.equal(chat().takingBack, false, 'Take it back does nothing on a chat that was not refused');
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

// A turn's end marks an off-screen chat finished unless a held message will start the next turn: a note and a message
// waiting for a paused sprint start none, so they do not hold the mark back; a queued one does, until its own turn ends.
test('live store: a held note or paused message does not keep a turn end from marking the chat finished', async (t) => {
  const b = bridge({}), store = await opened(b);
  t.after(() => { store.stop(); b.push(); });
  const row = () => store.getState().chats.find(c => c.id === B);
  b.push(ev(30, B, 'held', { id: 'q1', text: 'next', when: 'queue' }), ev(31, B, 'turn-end', { stopReason: 'end_turn' }), ev(32, B, 'created', { title: 'Read' }));
  await waitFor(() => row()?.title === 'Read', 'the turn end read');
  assert.ok(!row().unseen, 'a queued message starts the next turn: no mark yet');
  b.push(ev(33, B, 'held', { id: 'p1', text: 'after the pause', when: 'pause' }), ev(34, B, 'held', { id: 'n1', text: 'fyi', when: 'queue', info: true }),
    ev(35, B, 'user', { text: 'next', held: ['q1'] }), ev(36, B, 'turn-end', { stopReason: 'end_turn' }));
  await waitFor(() => row()?.unseen === 'done', 'marked when its turn ends, with a note and a paused message still held');
});

// A held message that runs a whole turn inside one read of the daemon's events ends the chat twice in that read; with
// the window in the background that is one "<agent> finished" notice, not one per end.
test('live store: a chat that ends twice in one read, its held message running a whole turn there, makes one finished notice', async (t) => {
  const notes = [], had = { document: Object.hasOwn(globalThis, 'document'), Notification: Object.hasOwn(globalThis, 'Notification') };
  assert.ok(!had.document && !had.Notification, 'node has neither: this test adds both and takes them away');
  globalThis.document = { hasFocus: () => false, addEventListener() {}, removeEventListener() {} };
  globalThis.Notification = class { constructor(title) { notes.push(title); } };
  const b = bridge({}), store = await opened(b);
  t.after(() => { store.stop(); b.push(); delete globalThis.document; delete globalThis.Notification; });
  const row = () => store.getState().chats.find(c => c.id === B);
  b.push(ev(30, B, 'user', { text: 'first' }), ev(31, B, 'turn-end', { stopReason: 'end_turn' }), ev(32, B, 'created', { title: 'One' }));
  await waitFor(() => row()?.title === 'One', 'the first end read');
  assert.deepEqual(notes, ['Codex finished'], 'one end, one notice');
  b.push(ev(33, B, 'user', { text: 'second' }), ev(34, B, 'held', { id: 'h1', text: 'third', when: 'queue' }),
    ev(35, B, 'turn-end', { stopReason: 'end_turn' }), ev(36, B, 'user', { text: 'third', held: ['h1'] }), ev(37, B, 'turn-end', { stopReason: 'end_turn' }), ev(38, B, 'created', { title: 'Two' }));
  await waitFor(() => row()?.title === 'Two', 'the second read');
  assert.deepEqual(notes, ['Codex finished', 'Codex finished'], 'two ends in one read: one more notice');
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

test('live store: a worker\'s open approval and its own worker\'s question show in the chat that started them, and are answered to the worker', async (t) => {
  const W = '44444444-4444-4444-8444-444444444444', V = '55555555-5555-4555-8555-555555555555', X = '66666666-6666-4666-8666-666666666666';
  const list = [...LIST,
    { id: W, provider: 'codex', title: 'Worker one', folder: '/w', project: 'p1', created: T0, used: T0, state: 'turn', waiting: true, parent: A },
    { id: V, provider: 'claude', title: 'Its worker', folder: '/w', project: 'p1', created: T0, used: T0, state: 'turn', waiting: true, parent: W },
    { id: X, provider: 'claude', title: 'Stopped worker', folder: '/w', project: 'p1', created: T0, used: T0, state: 'stopped', waiting: true, parent: A }];
  const form = { fields: [{ key: 'env', label: 'Where', kind: 'choice', required: true, options: [['prod', 'Production'], ['dev', 'Dev']] }] };
  const history = [...HISTORY,
    ev(9, W, 'approval', { request: 'r7', toolCall: { title: 'Edit server.ts' }, options: [{ optionId: 'allow', name: 'Allow', kind: 'allow_once' }, { optionId: 'reject', name: 'Reject', kind: 'reject_once' }] }),
    ev(10, V, 'question', { request: 'q1', message: 'Deploy where?', form }),
    ev(11, X, 'question', { request: 'q2', message: 'Never shown', form })];
  const b = bridge({ list, history, act: a => a === 'answer' && { status: 200, body: {} } });
  const store = await opened(b);
  t.after(() => { store.stop(); b.push(); });
  const asks = () => store.getState().chats.find(c => c.id === A).messages.filter(m => m.ask);
  await until(store, () => asks().length === 2);
  const [approval, question] = asks();
  assert.deepEqual([approval.ask.question, approval.ask.from, question.ask.question, question.ask.from], ['Edit server.ts', 'Worker one', 'Deploy where?', 'Its worker'], 'under each worker\'s title; a stopped worker\'s ask is not drawn');
  assert.equal(store.answerApproval(A, approval.id, 'Reject'), true);
  assert.equal(store.answerQuestion(A, question.id, { f0: 'dev' }, new Set(['f0'])), true);
  await waitFor(() => b.calls.filter(([act]) => act === 'answer').length === 2, 'both answers');
  assert.deepEqual(b.calls.filter(([act]) => act === 'answer').map(([, x]) => [x.id, x.request]), [[W, 'r7'], [V, 'q1']], 'each answer goes to the worker that asked');
  assert.ok(asks().every(m => m.ask.sending), 'both cards wait for their answers');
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
  assert.deepEqual(held.map(m => [m.text, m.author]), [['after this', 'Waiting for this turn to end'], ['from a worker', 'Old chat · Waiting for this turn to end']]);
  b.push(ev(22, A, 'unheld', { id: 'h1', text: 'after this', why: 'cancelled' }), ev(23, A, 'unheld', { id: 'h2', text: 'from a worker', why: 'cancelled', from: B }),
    ev(24, A, 'held', { id: 'h3', text: 'resumed one', when: 'queue', from: B }), ev(25, A, 'unheld', { id: 'h3', text: 'resumed one', why: 'resumed', from: B }),
    // A newer message took its place (replaced) or another sender's was taken off the queue (removed): neither is a failure.
    ev(26, A, 'unheld', { id: 'h4', text: 'older words', why: 'replaced', from: 'p9' }), ev(27, A, 'unheld', { id: 'h5', text: 'taken off', why: 'removed', from: B }),
    ev(28, A, 'unheld', { id: 'h6', text: 'from another chat', why: 'stopped', from: 'p9' }));
  await b.polled(28);
  assert.deepEqual(back, [[A, 'after this']], 'only the user\'s own goes back, once');
  // Another chat's message handed back is said in the chat; the user's own (in the box) and a Resume-sent one are not.
  const notes = store.getState().chats.find(c => c.id === A).messages.filter(m => /^Not sent/.test(m.divider ?? '')).map(m => m.divider);
  assert.deepEqual(notes, ['Not sent (cancelled): from a worker', 'Not sent (stopped): from another chat']);
  assert.equal(store.getState().chats.find(c => c.id === A).messages.filter(m => m.id.includes(':held:')).length, 0, 'no longer waiting');
});

// A waiting message's Take back and Drop (the old screen's x, chat-view.mjs takenBack): both send the daemon's unhold; taken
// back, its words and files go in the box once; dropped, nothing comes back, not even files whose 202 comes after it.
test('live store: a waiting message taken back goes in the box with its files, one dropped puts nothing back, and Send now asks the daemon to send it at once', async (t) => {
  let gate = null;
  const calls = [], b = bridge({ history: HISTORY.slice(0, -1), list: [{ ...LIST[0], state: 'turn' }, ...LIST.slice(1)], act: async (a, body) => {
    if (a === 'unhold') { calls.push({ id: body.id, held: body.held, ...(body.drop && { drop: body.drop }), ...(body.now && { now: body.now }) }); return { status: 200, body: { ok: true } }; }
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
  b.push(ev(19, A, 'held', { id: 'h8', text: 'a note', when: 'queue', info: true, from: B }), ev(20, A, 'held', { id: 'h1', text: 'keep me', when: 'queue' }), ev(21, A, 'held', { id: 'h2', text: 'drop me', when: 'queue' }),
    ev(22, A, 'held', { id: 'h9', text: 'from a worker', when: 'queue', from: B }));
  const held = (await until(store, s => s.chats.find(c => c.id === A).messages.some(m => m.text === 'from a worker'))).chats.find(c => c.id === A).messages.filter(m => m.held);
  assert.deepEqual(held.map(m => [m.text, m.held]), [['a note', { id: 'h8', back: false, at: T0 + 19000, now: false, edit: false }], ['keep me', { id: 'h1', back: true, at: T0 + 20000, now: true, edit: true }], ['drop me', { id: 'h2', back: true, at: T0 + 21000, now: true, edit: true }],
    ['from a worker', { id: 'h9', back: false, at: T0 + 22000, now: true, edit: false }]], 'only the user\'s own can be taken back or edited; a note cannot be sent now');
  await store.unhold(A, 'h1');
  await store.unhold(A, 'h2', true);
  await store.unhold(A, 'h9', false, true);
  assert.deepEqual(calls, [{ id: A, held: 'h1' }, { id: A, held: 'h2', drop: true }, { id: A, held: 'h9', now: true }], 'the same daemon call, Drop and Send now marked');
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
  b.push(ev(27, A, 'user', { text: 'from another chat', from: B }), ev(28, A, 'user', { text: 'mine again' }));
  const prompts = (await until(store, s => s.chats.find(c => c.id === A).prompts?.length === 2)).chats.find(c => c.id === A).prompts;
  assert.deepEqual(prompts.map(v => v.text), ['Read the deploy log', 'mine again'], 'Up and Down bring back only the user\'s own prompts, oldest first');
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
  assert.deepEqual(m.map(x => x.ask.plan), ['# Plan\n1. Do it', undefined], 'the plan one opens in the Plan view');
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
  assert.deepEqual(a.goal, { title: 'Plan', steps: [{ id: `${A}:plan:0`, label: 'Find it', done: true }, { id: `${A}:plan:1`, label: 'Fix it', done: false }], plan: '- [x] Find it\n- [ ] Fix it' }, 'with no goal the plan is the bar; its Markdown opens in the Plan view');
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

// Each test has its own server and browser, so two run side by side. (Not indented: the suite is every page test up to its end.)
describe('pages', { concurrency: 2 }, () => {
test('/next opens an edit to its diff and its output, a removed "-- " line kept, a cut diff counted as partial, and a long plan step reads whole', { timeout: 60000 }, async (t) => {
  const { server, browser } = await openDist(t);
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

// L87: on a live chat the Workspace card lists its background tasks (no per-task Stop: no agent takes one) and its workers,
// the chats it started; a row opens its chat, a stopped one clears (archives).
test('/next: the live Workspace card lists the chat\'s background tasks and its workers; a worker opens, a stopped one clears; its menu sets and clears the git repository folder', { timeout: 60000 }, async (t) => {
  const { server, browser } = await openDist(t);
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  const W1 = '66666666-6666-4666-8666-666666666666', W2 = '77777777-7777-4777-8777-777777777777', W3 = '88888888-8888-4888-8888-888888888888';
  const list = [{ ...LIST[0], used: T0 + 20000, tasks: 2, taskList: [{ id: 'k1', title: 'npm run watch', kind: 'Command', at: T0 }, { id: 'k2', title: 'Subagent running', kind: 'Subagent', at: T0 }] },
    { id: W1, provider: 'codex', title: 'Worker one', folder: '/w', project: 'p1', created: T0, used: T0 + 9000, state: 'turn', turnAt: T0, parent: A,
      queue: { done: 1, total: 3, items: [{ id: 'O7', text: 'O7: first thing', state: 'passed' }, { id: 'O8', text: 'O8: next thing', state: 'ready' }, { id: 'O9', text: 'O9: last thing', state: 'todo' }] } },
    { id: W2, provider: 'claude', title: 'Worker two', folder: '/w', project: 'p1', created: T0, used: T0 + 8500, state: 'stopped', parent: A,
      task: { item: 'O5: a fix' }, ready: { commit: 'abc1234', at: T0 }, verdict: { commit: 'abc1234', result: 'fix', at: T0 } },
    { id: W3, provider: 'claude', title: 'Worker gone', folder: '/w', project: 'p1', created: T0, used: T0 + 8000, state: 'stopped', parent: A, archived: true }];
  await page.addInitScript(({ list, HISTORY }) => {
    window.__calls = [];
    window.p9 = { chat: async (action, body) => {
      window.__calls.push([action, body]);
      if (action === 'list') return { status: 200, body: { conversations: window.__list ?? list, lists: {} } };
      if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: 'P9 · Event Horizon', folder: '/w' }] } };
      // The live poll: answered when the test pushes events (push below), else held open as the daemon's long poll is.
      if (action === 'events' && !body.only) return new Promise((r) => { window.__wake = r; });
      if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: 8 } };
      if (action === 'events' && body.only) return { status: 200, body: { events: HISTORY.filter(e => body.only.includes(e.conversation)), cursor: 8 } };
      if (action === 'archiveChat') return { status: 200, body: {} };
      if (action === 'repoChat') return { status: 200, body: { folder: body.folder } };
      return new Promise(() => {});
    }, pickFolder: async () => '/code/app' };
  }, { list, HISTORY });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  await page.getByText('Live commit is 4b33af2a.').waitFor({ timeout: 15000 });
  const card = page.locator('[data-slot="workspace-panel"]');
  if (!await card.isVisible()) await page.click('button[aria-label="Toggle side cards"]');
  const tasks = card.locator('[data-slot="workspace-tasks"]');
  await tasks.waitFor();
  assert.match(await tasks.textContent(), /2 background tasks/);
  await tasks.locator('[data-slot="collapsible-trigger"]').click();
  await card.getByText('npm run watch').waitFor();
  assert.equal(await card.getByText('Subagent running').count(), 1);
  assert.equal(await tasks.getByRole('button', { name: /^Stop/ }).count(), 0, 'no per-task Stop on a live chat');
  const rows = card.locator('[data-slot="workspace-worker-row"]');
  await rows.nth(1).waitFor({ timeout: 15000 }); // the rows' code is a file of its own, so they can come after the tasks
  assert.equal(await rows.count(), 2, 'its two open workers, the archived one not');
  // As the old card's rows: its ring (items merged), its item line, and the review's status over how the chat stands.
  assert.match(await rows.nth(0).textContent(), /1\/3Worker oneWork Queue · O8: next thingCodex · Working/);
  assert.equal(await rows.nth(0).getByRole('img', { name: '1 of 3 items merged' }).count(), 1);
  assert.match(await rows.nth(1).textContent(), /0\/1Worker twoO5: a fixClaude · Fix/, 'a verdict on the commit it reported ready says Fix, though stopped');
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT l87-workspace-card ' + (await card.screenshot({ type: 'png' })).toString('base64'));
  // The rows follow the daemon: a worker's events read the list again, and what it reports now is drawn, with nothing
  // patched into the page; a field the list drops is cleared. An event pushed, then the list the daemon now answers.
  let cur = 8;
  const push = async (convs, events) => {
    await page.waitForFunction(() => typeof window.__wake === 'function');
    await page.evaluate(([convs, events]) => { if (convs) window.__list = convs; const w = window.__wake; window.__wake = null; w({ status: 200, body: { events, cursor: events.at(-1)?.cursor ?? 0 } }); },
      [convs, events.map((e) => ({ at: T0, data: {}, ...e, cursor: ++cur }))]);
  };
  const statusIs = (n, want) => page.waitForFunction(([n, want]) => document.querySelectorAll('[data-slot="workspace-worker-row"]')[n]?.dataset.status === want, [n, want], { timeout: 10000 });
  const w1 = (over) => ({ ...list[1], ...over }), note = { type: 'note', conversation: W1, data: { text: 'x' } };
  await push([list[0], w1({ queue: { ...list[1].queue, done: 2 }, ready: { commit: 'c1', at: T0 }, verdict: { commit: 'c1', result: 'pass', at: T0 } }), list[2], list[3]], [note]);
  await statusIs(0, 'passed');
  assert.equal(await rows.nth(0).getByRole('img', { name: '2 of 3 items merged' }).count(), 1, 'the queue the list reports now');
  await push([list[0], list[1], list[2], list[3]], [note]);
  await statusIs(0, 'working'); // the list dropped ready and verdict: the row clears them
  // An archived lead keeps its workers while one is left (as the old sprint card did); an archived worker leaves the card
  // and comes back when it is unarchived.
  // Landed: the page asks for the next events only once it has applied these, and two frames later they are drawn.
  const landed = async () => { await page.waitForFunction(() => typeof window.__wake === 'function', undefined, { timeout: 5000 });
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))); };
  await push(null, [{ type: 'archived', conversation: A, data: { archived: true } }]);
  await landed();
  assert.equal(await rows.count(), 2, 'an archived lead keeps its workers');
  await push(null, [{ type: 'archived', conversation: W1, data: { archived: true } }]);
  await page.waitForFunction(() => document.querySelectorAll('[data-slot="workspace-worker-row"]').length === 1, undefined, { timeout: 5000 });
  await push(null, [{ type: 'archived', conversation: W1, data: { archived: false } }]);
  await page.waitForFunction(() => document.querySelectorAll('[data-slot="workspace-worker-row"]').length === 2, undefined, { timeout: 5000 });
  await push(null, [{ type: 'archived', conversation: A, data: { archived: false } }]);
  await landed();
  const menu = page.locator('[data-slot="card-sections-menu"]'), repoCalls = () => page.evaluate(() => window.__calls.filter(([a]) => a === 'repoChat').map(([, b]) => b.folder));
  await card.click({ button: 'right', position: { x: 40, y: 20 } });
  await menu.getByText('Different git repository folder…').waitFor(); // the menu is open before the item is counted
  assert.equal(await menu.getByText('Use the chat\'s folder for git').count(), 0, 'nothing to clear while none is set');
  await menu.getByText('Different git repository folder…').click();
  await page.waitForFunction(() => window.__calls.some(([a]) => a === 'repoChat'));
  await card.click({ button: 'right', position: { x: 40, y: 20 } });
  await menu.getByText('Git repository: /code/app. Change…').waitFor(); // the menu names the folder set
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT repo-menu ' + (await page.screenshot()).toString('base64'));
  await menu.getByText('Use the chat\'s folder for git').click();
  await page.waitForFunction(() => window.__calls.filter(([a]) => a === 'repoChat').length === 2);
  assert.deepEqual(await repoCalls(), ['/code/app', null]);
  assert.equal(await rows.nth(0).getByRole('button', { name: /^Clear/ }).count(), 0, 'a working one has no Clear');
  await card.getByRole('button', { name: 'Clear Worker two' }).click();
  await page.waitForFunction(id => window.__calls.some(([a, b]) => a === 'archiveChat' && b.id === id && b.archived === true), W2);
  await rows.nth(0).getByRole('button', { name: /Worker one/ }).click();
  await page.waitForFunction(id => window.__calls.some(([a, b]) => a === 'events' && b.only?.includes(id)), W1, { timeout: 5000 }); // its chat opens and reads
  assert.deepEqual(errors, []);
});

// A long call opens to its whole command and its output's first and last lines, the cut said, as on the old screen. An output
// sent inside its own Markdown fence shows what is in it (no "```console" line), and terminal colour codes as colours.
test('/next opens a long call to its whole command and its output\'s first and last lines, the cut said; a fenced, coloured output shows its colours', { timeout: 60000 }, async (t) => {
  const { server, browser } = await openDist(t);
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  const command = ('grep -rn "needle" ' + 'src/'.repeat(80)).slice(0, 300) + ' # end';
  const output = Array.from({ length: 400 }, (_, i) => `line ${String(i).padStart(3, '0')} ` + 'x'.repeat(40)).join('\n');
  const HISTORY = [ev(1, A, 'user', { text: 'Find the needle' }),
    ev(2, A, 'update', { sessionUpdate: 'tool_call', toolCallId: 'L1', title: 'Terminal', kind: 'execute', status: 'pending', rawInput: {} }),
    ev(3, A, 'update', { sessionUpdate: 'tool_call_update', toolCallId: 'L1', status: 'in_progress', rawInput: { command, description: 'Find the needle' } }),
    ev(4, A, 'update', { sessionUpdate: 'tool_call_update', toolCallId: 'L1', status: 'completed', content: [{ type: 'content', content: { type: 'text', text: output } }] }),
    ev(5, A, 'update', { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Found it.' }, messageId: 'm9' }),
    // After the reply, so it is a step of its own and not folded in with the long call.
    ev(6, A, 'update', { sessionUpdate: 'tool_call', toolCallId: 'L2', title: 'Build', kind: 'execute', status: 'completed', rawInput: { command: 'make' },
      content: [{ type: 'content', content: { type: 'text', text: '```console\n\u001b[31mfailed\nagain\u001b[0m one\n```' } }] }),
    ev(7, A, 'update', { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Built.' }, messageId: 'm10' }),
    ev(8, A, 'turn-end', { stopReason: 'end_turn' })];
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
  await page.getByText('Built.', { exact: true }).waitFor({ timeout: 15000 });
  await page.getByText('Terminal', { exact: true }).click();
  const blocks = page.locator('[data-slot="output-block"]');
  await blocks.first().waitFor({ timeout: 5000 });
  assert.equal(await blocks.count(), 2, 'the input and the output');
  assert.equal(await blocks.nth(0).locator('pre').textContent(), command, 'the whole command');
  assert.ok(await blocks.nth(0).locator('pre').evaluate((el) => el.scrollWidth <= el.clientWidth), 'a long word wraps, no sideways scroll');
  const shown = (await blocks.nth(1).locator('pre').innerText()).trimEnd(); // a Code Block: one line per row, so innerText
  assert.ok(shown.startsWith('line 000 '), 'the first line');
  assert.ok(shown.endsWith('line 399 ' + 'x'.repeat(40)), 'the last line');
  assert.match(shown, /\n… 13,999 characters cut …\n/, 'the cut, said');
  await page.getByText('Build', { exact: true }).click();
  await blocks.nth(3).waitFor();
  const coloured = blocks.nth(3).locator('[data-slot="code-block-content"]');
  await coloured.locator('span[style*="--shiki-ansi-red"]').first().waitFor({ timeout: 10000 });
  assert.equal((await coloured.innerText()).trim(), 'failed\nagain one', 'no fence lines and no colour codes, only the text');
  assert.deepEqual(await coloured.locator('span[style*="--shiki-ansi-red"]').allInnerTexts(), ['failed', 'again'], 'a colour runs on to the next line until it is reset');
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT o336-next ' + (await page.screenshot({ type: 'png' })).toString('base64'));
  assert.deepEqual(errors, []);
});

// The top search shows only the newest answer: an older search answering late (Q, then R, then Q again) is dropped, and so is
// an answer that comes after the box was cleared (it would otherwise show when the same words are typed again).
test('/next: the top search shows only the newest answer; a late one, or one after the box was cleared, is dropped', { timeout: 60000 }, async (t) => {
  const { server, browser } = await openDist(t);
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(({ LIST, A }) => {
    window.asks = [];
    // Each search waits until the test answers it, with one match whose text names which answer it was.
    window.answer = (i, text) => window.asks[i].r({ status: 200, body: { hits: [{ chat: A, cursor: 100 + i, who: 'you', text, at: 1 }] } });
    window.p9 = { chat: async (action, body) => {
      if (action === 'list') return { status: 200, body: { conversations: LIST, lists: {} } };
      if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: 'P9 · Event Horizon', folder: '/w' }] } };
      if (action === 'search' && !body.warm) return new Promise(r => window.asks.push({ q: body.q, r }));
      if (action === 'search') return { status: 200, body: { hits: [] } };
      if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: 8 } };
      if (action === 'events' && body.only) return { status: 200, body: { events: [], cursor: 8 } };
      return new Promise(() => {});
    } };
  }, { LIST, A });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  const box = page.locator('input[aria-label="Search chats"]');
  await box.waitFor({ timeout: 15000 });
  const type = async (q) => { const n = await page.evaluate(() => window.asks.length); await box.fill(q); if (q) await page.waitForFunction(n => window.asks.length > n, n); };
  const hits = page.locator('[data-slot="command-item"][data-search-hit]:not([data-search-hit=""])');
  await box.click();
  await type('quokka'); await type('wombat'); await type('quokka');
  assert.deepEqual(await page.evaluate(() => window.asks.map(a => a.q)), ['quokka', 'wombat', 'quokka']);
  await page.evaluate(() => { window.answer(2, 'the quokka sleeps (new)'); });
  await hits.filter({ hasText: '(new)' }).waitFor();
  await page.evaluate(() => { window.answer(1, 'a wombat (r)'); window.answer(0, 'the quokka sleeps (old)'); });
  await page.waitForTimeout(300);
  assert.deepEqual((await hits.allInnerTexts()).map(x => /\((\w+)\)/.exec(x)?.[1]), ['new'], 'Q, R, Q: only the last Q counts');
  // Cleared, then answered late; the same words typed again wait for their own answer.
  await type('numbat'); await type('');
  await page.evaluate(() => { window.answer(3, 'a numbat (late)'); });
  await page.waitForTimeout(300);
  await type('numbat');
  await page.waitForTimeout(300);
  assert.equal(await hits.filter({ hasText: '(late)' }).count(), 0, 'an answer that came after the box was cleared is dropped');
  await page.evaluate(() => { window.answer(4, 'a numbat (own)'); });
  await hits.filter({ hasText: '(own)' }).waitFor();
  assert.deepEqual(errors, []);
});

test('/next: Show earlier puts the older page above and the message being read stays where it was', { timeout: 60000 }, async (t) => {
  const { server, browser } = await openDist(t);
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  const HISTORY = Array.from({ length: 450 }, (_, i) => ev(i + 1, A, 'user', { text: 'm' + (i + 1) }));
  // The daemon's tail read: the newest `tail` events up to `until`, and where the rest starts.
  await page.addInitScript(({ LIST, HISTORY }) => {
    window.p9 = { chat: async (action, body) => {
      if (action === 'list') return { status: 200, body: { conversations: LIST, lists: {} } };
      if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: 'P9 · Event Horizon', folder: '/w' }] } };
      if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: 450 } };
      if (action === 'events' && body.only) {
        const all = HISTORY.filter(e => body.only.includes(e.conversation) && e.cursor <= (body.until ?? Infinity)), events = all.slice(-body.tail);
        return { status: 200, body: { events, cursor: 450, ...(events.length < all.length && { more: { [body.only[0]]: events[0].cursor } }) } };
      }
      return new Promise(() => {});
    } };
  }, { LIST, HISTORY });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  const msg = text => page.getByText(text, { exact: true });
  await msg('m450').waitFor({ timeout: 15000 });
  const earlier = page.locator('[data-slot="show-earlier"]');
  await earlier.scrollIntoViewIfNeeded();
  assert.equal(await msg('m250').count(), 0, 'the newest page only');
  const before = (await msg('m251').boundingBox()).y;
  await earlier.click();
  await msg('m250').waitFor({ state: 'attached' });
  const after = (await msg('m251').boundingBox()).y;
  assert.ok(Math.abs(after - before) < 3, `the message being read stays put (${before} then ${after})`);
  assert.deepEqual(errors, []);
});

test('/next: long code blocks above are folded as they are drawn, so Show earlier and Usage keep the message being read in place', { timeout: 60000 }, async (t) => {
  const { server, browser } = await openDist(t);
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  // The older page ends in three blocks of many lines and one of a single long line.
  const code = { 238: 'const a = 1;\n'.repeat(100), 241: 'const b = 2;\n'.repeat(100), 244: 'const c = 3;\n'.repeat(100), 247: '"mug",'.repeat(600) + '\n' };
  const HISTORY = Array.from({ length: 450 }, (_, i) => code[i + 1] ? ev(i + 1, A, 'update', { sessionUpdate: 'agent_message_chunk', messageId: 'r' + i, content: { type: 'text', text: '```js\n' + code[i + 1] + '```' } })
    : ev(i + 1, A, 'user', { text: 'm' + (i + 1) }));
  await page.addInitScript(({ LIST, HISTORY }) => {
    // An iPhone's browser keeps no place by itself.
    addEventListener('DOMContentLoaded', () => document.head.append(Object.assign(document.createElement('style'), { textContent: '* { overflow-anchor: none !important }' })));
    window.p9 = { chat: async (action, body) => {
      if (action === 'list') return { status: 200, body: { conversations: LIST, lists: {} } };
      if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: 'P9 · Event Horizon', folder: '/w' }] } };
      if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: 450 } };
      if (action === 'events' && body.only) {
        const all = HISTORY.filter(e => body.only.includes(e.conversation) && e.cursor <= (body.until ?? Infinity)), events = all.slice(-body.tail);
        return { status: 200, body: { events, cursor: 450, ...(events.length < all.length && { more: { [body.only[0]]: events[0].cursor } }) } };
      }
      return new Promise(() => {});
    } };
  }, { LIST, HISTORY });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  const msg = text => page.getByText(text, { exact: true }), y = async () => (await msg('m251').boundingBox()).y;
  const settled = async () => { await page.locator('[data-slot="code-block"] span[style*="--shiki-token"]').first().waitFor({ state: 'attached', timeout: 15000 }); await page.waitForTimeout(300); };
  await msg('m450').waitFor({ timeout: 15000 });
  const earlier = page.locator('[data-slot="show-earlier"]');
  await earlier.scrollIntoViewIfNeeded();
  const before = await y();
  await earlier.click();
  await msg('m250').waitFor({ state: 'attached' }); await settled();
  assert.equal(await page.getByRole('button', { name: 'Show more' }).count(), 4, 'the four blocks are folded');
  const moved = [await y() - before];
  const usage = page.locator('[data-slot="sidebar-footer"]').getByRole('button', { name: 'Usage', exact: true });
  await usage.click(); await msg('m251').waitFor({ state: 'detached' });
  const kept = moved[0] + before;
  await usage.click(); await msg('m251').waitFor({ state: 'attached' }); await settled();
  moved.push(await y() - kept);
  assert.ok(moved.every(d => Math.abs(d) < 3), `the message being read stays put after Show earlier and after Usage (moved ${moved} px)`);
  assert.deepEqual(errors, []);
});
});

// A dark page on a chat whose newest page is too short to scroll, a short older page above it and a long one above that.
async function shortChat(t) {
  const { server, browser } = await openDist(t);
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, colorScheme: 'dark' });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  // 250 short messages, then two questions whose replies are a page of events each and one line on the screen.
  const turn = (from, ask) => [ev(from, A, 'user', { text: ask }), ...Array.from({ length: 199 }, (_, i) => ev(from + 1 + i, A, 'update',
    { sessionUpdate: 'agent_message_chunk', messageId: 'r' + from, content: { type: 'text', text: '.' } }))];
  const HISTORY = [...Array.from({ length: 250 }, (_, i) => i === 239 ? ev(240, A, 'update', { sessionUpdate: 'tool_call', toolCallId: 's', title: 'Run the build', kind: 'execute', status: 'completed' })
    : ev(i + 1, A, 'user', { text: 'm' + (i + 1) })), ...turn(251, 'ask one'), ...turn(451, 'ask two')];
  await page.addInitScript(({ LIST, HISTORY, A }) => {
    const later = []; let cur = 650;
    window.push = text => { cur++; later.push({ conversation: A, type: 'user', at: Date.now(), data: { text }, cursor: cur }); };
    window.hold = () => { window.held = new Promise(r => { window.release = r; }); }; // an older page waits for release()
    window.p9 = { chat: async (action, body) => {
      if (action === 'list') return { status: 200, body: { conversations: LIST, lists: {} } };
      if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: 'P9 · Event Horizon', folder: '/w' }] } };
      if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: 650 } };
      if (action === 'events' && body.only) {
        if (body.until) await window.held;
        const all = HISTORY.filter(e => body.only.includes(e.conversation) && e.cursor <= (body.until ?? Infinity)), events = all.slice(-body.tail);
        return { status: 200, body: { events, cursor: 650, ...(events.length < all.length && { more: { [body.only[0]]: events[0].cursor } }) } };
      }
      if (action === 'events') { await new Promise(r => setTimeout(r, 50)); return { status: 200, body: { events: later.splice(0), cursor: cur } }; }
      return new Promise(() => {});
    } };
  }, { LIST, HISTORY, A });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  const msg = text => page.getByText(text, { exact: true });
  const y = async text => (await msg(text).boundingBox()).y;
  const scroller = page.locator('[data-slot="thread-scroll"]'), earlier = page.locator('[data-slot="show-earlier"]');
  await msg('ask two').waitFor({ timeout: 15000 });
  assert.ok(await scroller.evaluate(e => e.scrollHeight <= e.clientHeight), 'the chat is too short to scroll');
  // A window too short for the text, or a reader back at its end, shows the last line at the bottom.
  const under = async line => { const view = await scroller.boundingBox(), b = await line.boundingBox(); return view.y + view.height - b.y - b.height; };
  const drawn = () => page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
  return { page, errors, msg, y, scroller, earlier, under, drawn, reply: msg('.'.repeat(199)).last() };
}

test('/next: Show earlier in a chat too short to scroll keeps the text read where it was, in a shorter window too', { timeout: 60000 }, async (t) => {
  const { page, errors, msg, y, scroller, earlier, under, drawn, reply } = await shortChat(t);
  const shot = async name => { if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT short-chat-' + name + ' ' + (await page.screenshot()).toString('base64')); };
  const before = await y('ask two');
  await shot('before');
  await earlier.click();
  await msg('ask one').waitFor({ state: 'attached' });
  await shot('after');
  assert.ok(Math.abs(await y('ask two') - before) < 3, `a short older page: the text read stays put (${before} then ${await y('ask two')})`);
  // Again from the top, with the blank now kept under the chat: it does not count as the chat's own height.
  await scroller.evaluate(e => { e.scrollTop = 0; });
  const again = await y('ask one');
  await earlier.click();
  await msg('m250').waitFor({ state: 'attached' });
  assert.ok(Math.abs(await y('ask one') - again) < 3, `a long older page: the text read stays put (${again} then ${await y('ask one')})`);
  // A shorter window (a phone's keyboard) takes the blank, not the text; one too short for the text shows its last line.
  const resize = async height => { await page.setViewportSize({ width: 1440, height }); await drawn(); };
  await resize(800);
  assert.ok(Math.abs(await y('ask one') - again) < 3, `a shorter window keeps the text read in view (${again} then ${await y('ask one')})`);
  await shot('low-window');
  await resize(500);
  const left = await under(reply);
  assert.ok(left >= 0 && left < 80, `a window too short for the text ends at its last line (${left} px under it)`);
  assert.deepEqual(errors, []);
});

test('/next: the blank Show earlier keeps under a short chat fills with new messages, and goes with a reload or a scroll up', { timeout: 60000 }, async (t) => {
  const { page, errors, msg, y, scroller, earlier, under, drawn, reply } = await shortChat(t);
  const near = async (text, want, why) => { const at = await y(text); assert.ok(Math.abs(at - want) < 3, `${why} (${want} then ${at})`); };
  const start = await y('ask two');
  const reload = async () => { await page.getByRole('button', { name: 'Reload chats' }).click(); await msg('ask one').waitFor({ state: 'detached' }); await reply.waitFor(); await drawn(); };
  const older = async () => { await earlier.click(); await msg('ask one').waitFor({ state: 'attached' }); };
  const oldest = async () => { await older(); await scroller.evaluate(e => { e.scrollTop = 0; }); await earlier.click(); await msg('m250').waitFor({ state: 'attached' }); await drawn(); };
  await older();
  await page.evaluate(() => window.push('fills the blank'));
  await msg('fills the blank').waitFor();
  await near('ask two', start, 'a new message goes into the blank');
  await reload();
  await oldest();
  const read = await y('ask two'), tall = () => scroller.evaluate(e => [...e.querySelector('[data-slot="thread-messages"]').children].reduce((n, c) => n + c.offsetHeight, 0)), whole = await tall();
  await page.locator('[data-slot="steps-button"]').click(); await drawn();
  assert.ok(await tall() < whole, 'the steps are hidden');
  await near('ask two', read, 'steps hidden above leave the text read where it was');
  await reload();
  await near('ask two', start, 'a reload shows the chat as it opened, not the blank');
  await oldest();
  await scroller.evaluate(e => { e.scrollTop = 0; }); await drawn();
  await scroller.evaluate(e => { e.scrollTop = e.scrollHeight; }); await drawn();
  const left = await under(reply);
  assert.ok(left >= 0 && left < 80, `after a scroll up the chat ends at its last line (${left} px under it)`);
  await page.evaluate(() => { for (let i = 0; i < 12; i++) window.push('new ' + i); });
  await msg('new 11').waitFor(); await drawn();
  const last = await under(msg('new 11'));
  assert.ok(last >= 0 && last < 80, `back at the end, new messages are followed (${last} px under the last)`);
  assert.deepEqual(errors, []);
});

test('/next: Show earlier keeps the place when the chat grows, or Usage opens, before the older page is in', { timeout: 60000 }, async (t) => {
  const { page, errors, msg, y, earlier, drawn } = await shortChat(t);
  const near = async (want, why) => { const at = await y('ask two'); assert.ok(Math.abs(at - want) < 3, `${why} (${want} then ${at})`); };
  const start = await y('ask two');
  await page.evaluate(() => window.hold());
  await earlier.click();
  await page.evaluate(() => window.push('came meanwhile'));
  await msg('came meanwhile').waitFor();
  await page.evaluate(() => window.release());
  await msg('ask one').waitFor({ state: 'attached' }); await drawn();
  await near(start, 'a message that came meanwhile does not move the text read');
  await page.getByRole('button', { name: 'Reload chats' }).click();
  await msg('ask one').waitFor({ state: 'detached' }); await msg('ask two').waitFor(); await drawn();
  const again = await y('ask two'), usage = page.locator('[data-slot="sidebar-footer"]').getByRole('button', { name: 'Usage', exact: true });
  await page.evaluate(() => window.hold());
  await earlier.click();
  await usage.click(); await msg('ask two').waitFor({ state: 'detached' });
  await page.evaluate(() => window.release()); await page.waitForTimeout(300);
  await usage.click(); await msg('ask one').waitFor({ state: 'attached' }); await drawn();
  await near(again, 'the chat shown again is where it was read');
  assert.deepEqual(errors, []);
});

// Each test has its own server and browser, so two run side by side. (Not indented: the suite is every page test up to its end.)
describe('pages, continued', { concurrency: 2 }, () => {
test('/next: the top bar leaves the window buttons their room and drags the window, its buttons still pressable', { timeout: 60000 }, async (t) => {
  const { server, browser } = await openDist(t);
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
  const { server, browser } = await openDist(t);
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  const HISTORY = [];
  // A Claude chat (A) and a Codex chat (B), each long enough to read from the middle.
  for (const [id, who] of [[A, 'Question'], [B, 'Codex question']]) for (let i = 0; i < 40; i++) HISTORY.push(ev(HISTORY.length + 1, id, 'user', { text: `${who} ${i}` }),
    ev(HISTORY.length + 2, id, 'update', { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: `Answer ${i}. `.repeat(30) }, messageId: id + 'm' + i }),
    ev(HISTORY.length + 3, id, 'turn-end', { stopReason: 'end_turn' }));
  await page.addInitScript(({ LIST, HISTORY }) => {
    window.p9 = { version: '0.1.9', setSettings: async s => s, mission: async () => new Promise(() => {}),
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
  // Every footer page (Usage, Terminal) draws in the chat's own scroller, and its short body scrolls it to the
  // top; Done puts the reader back.
  const footerPage = async (name) => {
    await page.locator('[data-slot="sidebar-footer"]').getByRole('button', { name, exact: true }).click();
    await page.locator('[data-slot="footer-page"]').waitFor();
    await page.locator('[data-slot="footer-page"]').getByRole('button', { name: 'Done', exact: true }).click();
    await page.locator('[data-slot="footer-page"]').waitFor({ state: 'detached' });
    await page.waitForTimeout(300);
  };
  for (const name of ['Usage', 'Terminal']) {
    await footerPage(name);
    assert.equal(await top(), before, `${name} opened and closed keeps the place`);
  }
  // A round trip to Dev (the chat hidden beside the editor) or Bento (its board beside the hidden chat) and back to Chat
  // is the same chat still open: the reader is put back where they were.
  const focusTrip = async (name, last = 'Question 39') => {
    const modes = page.getByRole('group', { name: 'Focus mode' });
    await modes.getByRole('button', { name, exact: true }).click();
    await page.waitForTimeout(300);
    await modes.getByRole('button', { name: 'Chat', exact: true }).click();
    await page.getByText(last, { exact: true }).waitFor();
    await page.waitForTimeout(300);
  };
  for (const name of ['Dev', 'Bento']) {
    await focusTrip(name);
    assert.equal(await top(), before, `${name} and back keeps the place`);
  }
  // Following the bottom, it comes back to the bottom.
  await scroller.evaluate(e => { e.scrollTop = e.scrollHeight; });
  await page.waitForTimeout(300);
  for (const name of ['Usage', 'Terminal']) {
    await footerPage(name);
    assert.ok(await bottomGap() < 48, `following the bottom, ${name} comes back to the bottom`);
  }
  for (const name of ['Dev', 'Bento']) {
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
  for (const name of ['Dev', 'Bento']) {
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

// L145: Bento replaces Mission on the desktop. The focus switch offers Chat, Dev and Bento; Bento draws the full, editable
// board from the space file (window.p9.mission), as the old screen's Bento; back on Chat the board stops and leaves.
test('/next: the desktop Bento focus draws the editable widget board across the stage, the switch has no Mission, an app\'s Folder opens Files beside the chat, and an empty space says where its setup is', { timeout: 60000 }, async (t) => {
  const { server, browser } = await openDist(t);
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } }); // below 1400 px the cards start closed
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  const init = ({ LIST, HISTORY }) => {
    const empty = !!window.__emptySpace;
    const section = { id: 'ops', title: 'Ops', text: 'The desk board note.', logs: [], folders: [], refs: [], widgets: ['apps'] }; // apps: the Apps panel, with its Folder button
    window.p9 = { version: '0.1.9', setSettings: async s => s,
      mission: async (action) => action === 'overview' ? { status: 200, body: { space: empty ? [] : [section], scripts: [], apps: empty ? [] : [{ id: 'notes', title: 'Notes', folder: 'docs' }], pages: [], queue: [], invalid: [], spaces: [], spaceName: null, board: null, waiting: '', icmFiles: false, primary: null, mainFile: true, empty } } : { status: 404, body: {} },
      getSettings: async () => ({ zoom: 1, closeOnSend: false, focus: { chat: true, dev: true, mission: true, bento: true }, pet: {}, name: '', xfer: { fileMiB: 512, files: 20000, sendGiB: 4 }, nextChat: true }),
      chat: async (action, body) => {
        (window.calls ??= []).push([action, body]);
        if (action === 'list') return { status: 200, body: { conversations: LIST, lists: {} } };
        if (action === 'projects') return { status: 200, body: { projects: [] } };
        if (action === 'agents') return { status: 200, body: { agents: [{ id: 'claude', name: 'Claude' }] } };
        if (action === 'newChatDefaults') return { status: 200, body: {} };
        if (action === 'create') return { status: 201, body: { conversation: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd' } };
        if (action === 'prompt') return { status: 200, body: {} };
        if (action === 'setup') return { status: 200, body: { workspace: '/w', writable: true, claude: true, codex: false, agy: false, claudeCli: true, codexCli: false, agyCli: false, tmux: null, found: {} } }; // Bento's agent list (k9/omakase.mjs loadAgents) waits on it
        if (action === 'profiles') return { status: 200, body: { profiles: [] } };
        if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: 999 } };
        if (action === 'events' && body.only) return { status: 200, body: { events: HISTORY.filter(e => body.only.includes(e.conversation)), cursor: 999 } };
        return new Promise(() => {});
      } };
  };
  await page.addInitScript(init, { LIST, HISTORY });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  const modes = page.getByRole('group', { name: 'Focus mode' });
  await modes.getByRole('button', { name: 'Bento', exact: true }).waitFor({ timeout: 15000 });
  assert.deepEqual(await modes.getByRole('button').allInnerTexts(), ['Chat', 'Dev', 'Bento']);
  await modes.getByRole('button', { name: 'Bento', exact: true }).click();
  assert.equal(await modes.getByRole('button', { name: 'Bento', exact: true }).getAttribute('aria-pressed'), 'true');
  const board = page.locator('[data-slot="desk-bento"]');
  await board.getByText('The desk board note.').waitFor({ timeout: 20000 });
  assert.ok(await board.locator('[data-k9="edit"]').count() > 0, 'editable: Edit layout is there (the phone has none)');
  assert.equal(await page.getByText('migrates in a later phase').count(), 0, 'the placeholder is gone');
  // The board takes the stage, not the chat's reading column, and the chat's header is not over it.
  assert.ok((await board.boundingBox()).width > 900, 'wider than the 760 px reading column');
  assert.equal(await page.locator('[data-slot="chat-main"]').isHidden(), true);
  await page.waitForTimeout(800);
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT l145-bento-desk ' + (await page.screenshot({ type: 'png' })).toString('base64'));
  // A sidebar footer page opened from Bento shows: it leaves the board for Chat, where the page draws. Bento opens with the
  // chats sidebar closed; Ctrl B opens it there.
  assert.equal(await page.locator('[data-slot="sidebar-footer"]').isVisible(), false, 'Bento closes the chats sidebar');
  await page.keyboard.press('Control+b');
  await page.locator('[data-slot="sidebar-footer"]').getByRole('button', { name: 'Usage', exact: true }).click();
  await page.locator('[data-slot="footer-page"]').waitFor({ state: 'visible', timeout: 10000 });
  assert.equal(await modes.getByRole('button', { name: 'Chat', exact: true }).getAttribute('aria-pressed'), 'true');
  await page.locator('[data-slot="footer-page"]').getByRole('button', { name: 'Done', exact: true }).click();
  await modes.getByRole('button', { name: 'Bento', exact: true }).click();
  await board.getByText('The desk board note.').waitFor({ timeout: 20000 });
  // An app's Folder: Chat, with Files open at that folder, though the cards started closed.
  await board.locator('[data-k9a="folder"]').first().click();
  await board.waitFor({ state: 'detached' });
  assert.equal(await modes.getByRole('button', { name: 'Chat', exact: true }).getAttribute('aria-pressed'), 'true');
  await page.locator('[data-slot="files-panel"]').waitFor({ timeout: 10000 });
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT l145-bento-folder ' + (await page.screenshot({ type: 'png' })).toString('base64'));
  // Bento starts with the cards closed, even on a window 1400 px or wider; opened by their button, the board keeps clear
  // of them, as the chat column does.
  await page.setViewportSize({ width: 1600, height: 900 });
  await page.reload();
  await modes.getByRole('button', { name: 'Bento', exact: true }).click();
  await board.getByText('The desk board note.').waitFor({ timeout: 20000 });
  assert.equal(await page.locator('[data-slot="right-panel-column"] [data-slot="right-panel-stack"]').count(), 0, 'Bento closes the cards');
  await page.getByRole('button', { name: 'Toggle side cards' }).click();
  const card = await page.locator('[data-slot="right-panel-column"] [data-slot="right-panel-stack"]').boundingBox();
  const edge = await board.locator('[data-k9="edit"]').first().boundingBox();
  assert.ok(card && edge && edge.x + edge.width <= card.x, `Edit layout (right edge ${edge && edge.x + edge.width}) is left of the cards (${card && card.x})`);
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT l145-bento-wide ' + (await page.screenshot({ type: 'png' })).toString('base64'));
  // Omakase makes its chat as New chat does (the store's create, with its op, so the saved New chats defaults
  // apply), on the agent picked, with the ask as its title, and sends the prompt as the chat box does.
  const open = await page.locator('[data-thread-chat]').getAttribute('data-thread-chat');
  await board.locator('.k9-bar [data-k9="omakase"]').click();
  await page.locator('#k9-ask').fill('the open pull requests');
  await page.locator('[data-k9="omakase-form"]').evaluate(f => f.requestSubmit());
  await page.waitForFunction(() => window.calls.some(([a]) => a === 'prompt'), null, { timeout: 15000 });
  const made = await page.evaluate(() => ({ create: window.calls.find(([a]) => a === 'create')[1], prompt: window.calls.find(([a]) => a === 'prompt')[1] }));
  assert.equal(made.create.provider, 'claude');
  assert.ok(made.create.op, 'made by the New chat path (it carries the op its saved defaults are claimed by)');
  assert.match(made.create.title, /open pull requests/);
  assert.equal(made.prompt.id, 'dddddddd-dddd-4ddd-8ddd-dddddddddddd');
  assert.equal(await page.locator('[data-thread-chat]').getAttribute('data-thread-chat'), open, 'the open chat stays open behind the board');
  // An empty space: /next has no setup of its own, so the button says where it is.
  const fresh = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  fresh.on('pageerror', e => errors.push(e.message));
  await fresh.addInitScript(() => { window.__emptySpace = true; });
  await fresh.addInitScript(init, { LIST, HISTORY });
  await fresh.goto(`http://127.0.0.1:${server.address().port}/next/`);
  await fresh.getByRole('group', { name: 'Focus mode' }).getByRole('button', { name: 'Bento', exact: true }).click();
  await fresh.locator('[data-slot="desk-bento"] [data-k9="setup"]').click({ timeout: 20000 });
  await fresh.getByText('on the Bento page').first().waitFor({ timeout: 10000 });
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT l145-bento-empty ' + (await fresh.screenshot({ type: 'png' })).toString('base64'));
  assert.deepEqual(errors, []);
});

// A phone reading the newest line of a running answer: the reader's scroll up wins over the follow, even a small one
// inside the band where the view still counts as at the bottom; back at the bottom, it follows again.
test('/next: on a phone, a scroll up during a running answer stays where the reader put it, and the bottom follows again', { timeout: 60000 }, async (t) => {
  const { server, browser } = await openDist(t);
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
  // A redraw shifts the view down to 20 px short of the end without the reader (the browser's scroll anchoring does, as a
  // line above changes height): still short of the end, so the next lines do not snap it to the bottom.
  // More lines until the view is over 21 px short, so the shift below is a real move down.
  for (let i = 0; i < 100 && await bottomGap() <= 21; i++) await page.waitForTimeout(100);
  const nudged = await scroller.evaluate(e => { e.scrollTop = e.scrollHeight - e.clientHeight - 20; return e.scrollTop; });
  await page.waitForTimeout(100);
  assert.ok(nudged > held + 1, 'the shift moved the view down (a scroll event, the one the old 48 px band followed)');
  assert.ok(await bottomGap() > 2, 'the shift left the view short of the end');
  const seen2 = await page.evaluate(() => document.body.innerText.match(/Line (\d+)\./g)?.length ?? 0);
  await page.waitForFunction(n => (document.body.innerText.match(/Line (\d+)\./g)?.length ?? 0) >= n + 4, seen2);
  assert.ok(Math.abs(await top() - nudged) < 1, 'a shift the reader did not make does not start the follow again');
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
  // Scrolled up a little, the reader sends: the thread goes down to their message and follows again.
  await page.mouse.wheel(0, -20);
  await page.waitForTimeout(200);
  assert.ok(await bottomGap() >= 10, 'scrolled up before the send');
  await page.getByRole('textbox', { name: 'Message composer' }).fill('Keep going');
  await page.keyboard.press('Enter');
  const sentAt = await page.evaluate(() => document.body.innerText.match(/Line (\d+)\./g)?.length ?? 0);
  await page.waitForFunction(n => (document.body.innerText.match(/Line (\d+)\./g)?.length ?? 0) >= n + 3, sentAt);
  assert.ok(await bottomGap() < 2, 'a send follows the thread down again');
  await page.evaluate(() => { window.streaming = false; });
  assert.deepEqual(errors, []);
});

// Stop during needs-review, by a click on the page: the composer's Stop shows for an open approval, and its click cancels.
test('/next: Stop with an approval open is a click on the page, and it cancels the turn', { timeout: 60000 }, async (t) => {
  const { server, browser } = await openDist(t);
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
  const { server, browser } = await openDist(t);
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

// A waiting message's Take back, Drop and Send now on the page: each sends unhold; taken back, its words land in the box.
// The box's keys: Up and Down bring back earlier prompts, and Esc stops the turn (twice when nobody acted lately).
test('/next: a waiting message can be taken back into the box, dropped or sent now; the queued line counts them; Up recalls a prompt and Esc stops the turn', { timeout: 60000 }, async (t) => {
  const { server, browser } = await openDist(t);
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await page.clock.install(); // moved on below, instead of waiting out the page's own delays
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  const HISTORY = [ev(1, A, 'user', { text: 'Ship it' }), ev(2, A, 'update', { sessionUpdate: 'tool_call', toolCallId: 't', title: 'Run the build', kind: 'execute', status: 'in_progress' }),
    ev(3, A, 'held', { id: 'h1', text: 'then fix the docs', when: 'queue' }), ev(4, A, 'held', { id: 'h2', text: 'and the tests', when: 'queue' }), ev(5, A, 'held', { id: 'h9', text: 'from a worker', when: 'queue', from: B })];
  await page.addInitScript(({ LIST, HISTORY, A, T0 }) => {
    window.unholds = []; const later = []; let cur = 8;
    window.push = e => { cur++; later.push({ ...e, cursor: cur }); };
    window.p9 = { chat: async (action, body) => {
      if (action === 'list') return { status: 200, body: { conversations: LIST, lists: {} } };
      if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: 'P9 · Event Horizon', folder: '/w' }] } };
      if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: 8 } };
      if (action === 'events' && body.only) return { status: 200, body: { events: HISTORY.filter(e => body.only.includes(e.conversation)), cursor: 8 } };
      if (action === 'events') { await new Promise(r => setTimeout(r, 100)); return { status: 200, body: { events: later.splice(0), cursor: cur } }; }
      if (action === 'cancel') { window.unholds.push('cancel'); return { status: 409, body: { error: 'no-turn' } }; }
      if (action === 'heldText') { const { op, ...b } = body; (window.edits ??= []).push(b); if (window.editAnswer) return window.editAnswer;
        cur++; later.push({ cursor: cur, conversation: A, type: 'held-text', at: T0 + cur * 1000, data: { id: body.held, text: body.text, op } });
        if (window.editDelay) await new Promise(r => setTimeout(r, window.editDelay)); return { status: 200, body: { ok: true } }; }
      if (action === 'unhold') { window.unholds.push(body.held + (body.drop ? ':drop' : '') + (body.now ? ':now' : '')); const h = HISTORY.find(e => e.data.id === body.held); cur++; later.push({ cursor: cur, conversation: A, type: 'unheld', at: T0 + cur * 1000, data: { id: body.held, text: h.data.text, why: body.drop ? 'dropped' : 'removed', ...(h.data.from && { from: h.data.from }) } }); return { status: 200, body: { ok: true } }; }
      return new Promise(() => {});
    } };
  }, { LIST: [{ ...LIST[0], state: 'turn' }, ...LIST.slice(1)], HISTORY, A, T0 });
  const shot = async name => { const png = await page.screenshot(); if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT ' + name + ' ' + png.toString('base64')); };
  await page.addInitScript(updateAskInit);
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  await page.getByText('then fix the docs', { exact: true }).first().waitFor({ timeout: 15000 });
  const box = page.getByRole('textbox', { name: 'Message composer' });
  assert.equal(await page.getByRole('button', { name: 'Take it back into the box' }).count(), 2, 'Take back on the user\'s own two, not the worker\'s');
  assert.equal(await page.getByRole('button', { name: 'Drop it' }).count(), 3, 'Drop on every waiting one');
  assert.equal(await page.getByRole('button', { name: 'Send this now' }).count(), 3, 'Send now on every waiting one');
  assert.match(await page.locator('[data-slot="queued-status"]').innerText(), /^3 queued, oldest waiting \d+ (min|h|d)/);
  await shot('queue-takeback-1440');
  await page.setViewportSize({ width: 390, height: 844 });
  await shot('queue-takeback-390');
  await page.setViewportSize({ width: 1440, height: 900 });
  // The pencil edits one where it waits (the user's own only): Esc cancels, Enter saves; a save another window's beat is
  // said, keeps the typing and sends it over theirs on the next Enter.
  const editBtn = page.getByRole('button', { name: 'Edit it where it waits' }), editor = page.getByRole('textbox', { name: 'Edit this queued message (Enter saves, Esc cancels)' });
  assert.equal(await editBtn.count(), 2, 'Edit on the user\'s own two, not the worker\'s');
  await editBtn.nth(1).click();
  assert.equal(await editor.inputValue(), 'and the tests');
  await editor.press('Escape');
  await editor.waitFor({ state: 'detached' });
  await editBtn.nth(1).click();
  await editor.fill('and the e2e tests');
  // Another window's save meanwhile leaves the typing alone, and this one's guard still names the words it started from.
  await page.evaluate(([A]) => window.push({ conversation: A, type: 'held-text', at: Date.now(), data: { id: 'h2', text: 'and the unit tests' } }), [A]);
  await page.waitForTimeout(400);
  assert.equal(await editor.inputValue(), 'and the e2e tests', 'another window\'s save leaves the typing');
  await page.evaluate(() => { window.editAnswer = { status: 409, body: { error: 'changed', text: 'and the unit tests' } }; });
  await editor.press('Enter');
  await page.getByText('another window changed it to "and the unit tests"', { exact: false }).waitFor({ timeout: 5000 });
  assert.equal(await editor.inputValue(), 'and the e2e tests', 'the typing stays');
  if (!process.env.GITHUB_ACTIONS) await shot('held-edit-1440');
  await page.evaluate(() => { window.editAnswer = null; });
  await editor.press('Enter');
  await page.getByText('and the e2e tests', { exact: true }).waitFor({ timeout: 5000 });
  await editor.waitFor({ state: 'detached' });
  assert.deepEqual(await page.evaluate(() => window.edits), [
    { id: A, held: 'h2', text: 'and the e2e tests', was: 'and the tests' }, { id: A, held: 'h2', text: 'and the e2e tests', was: 'and the unit tests' }]);
  // An edit open when its message is taken back: the box gets the edited words, not the old ones.
  await editBtn.first().click();
  await editor.fill('then fix the docs now');
  // Changed and left open: an update names it, also with another chat shown.
  await page.locator('[data-slot="sidebar-thread"]', { hasText: 'Old chat' }).click(); await editor.waitFor({ state: 'detached' });
  assert.deepEqual(await updateNames(page), ['your edit of a queued message']);
  await page.locator('[data-slot="sidebar-thread"]', { hasText: 'Deploy check' }).click(); await editor.waitFor();
  assert.equal(await editor.inputValue(), 'then fix the docs now');
  await page.getByRole('button', { name: 'Take it back into the box' }).first().click();
  await page.waitForFunction(() => window.unholds.length === 1);
  await page.waitForFunction(() => document.querySelector('[aria-label="Message composer"]')?.value === 'then fix the docs now');
  await editor.waitFor({ state: 'detached' });
  await page.getByRole('button', { name: 'Drop it' }).first().click();
  await page.waitForFunction(() => window.unholds.length === 2);
  await page.getByText('and the e2e tests', { exact: true }).waitFor({ state: 'detached' });
  assert.deepEqual(await page.evaluate(() => window.unholds), ['h1', 'h2:drop']);
  assert.deepEqual(await updateNames(page), [], 'no edit is left');
  assert.equal(await box.inputValue(), 'then fix the docs now', 'the dropped one did not go in the box');
  await page.getByRole('button', { name: 'Send this now' }).click();
  await page.getByText('from a worker', { exact: true }).waitFor({ state: 'detached' });
  assert.deepEqual(await page.evaluate(() => window.unholds), ['h1', 'h2:drop', 'h9:now']);
  assert.equal(await page.locator('[data-slot="queued-status"]').count(), 0, 'nothing waits, no queued line');
  // A save still out when its message leaves: its own event (its op) settles it, so nothing comes back to the box.
  const held = (id, text) => page.evaluate(([A, id, text]) => window.push({ conversation: A, type: 'held', at: Date.now(), data: { id, text, when: 'queue' } }), [A, id, text]);
  const dropped = id => page.evaluate(([A, id]) => window.push({ conversation: A, type: 'unheld', at: Date.now(), data: { id, why: 'dropped' } }), [A, id]);
  await held('h3', 'one more');
  await editBtn.first().click();
  await editor.fill('one more thing');
  await page.evaluate(() => { window.editDelay = 1500; });
  await editor.press('Enter');
  await page.getByText('one more thing', { exact: true }).waitFor({ timeout: 5000 });
  await dropped('h3');
  await page.getByText('one more thing', { exact: true }).waitFor({ state: 'detached' });
  await jump(page, 1600);
  assert.equal(await box.inputValue(), 'then fix the docs now', 'a saved edit is not put back in the box');
  assert.equal(await page.getByText('Your edit of a queued message', { exact: false }).count(), 0, 'and no note');
  // An open edit whose message leaves before it is saved: the typed words go in the box, and the note says so.
  await page.evaluate(() => { window.editDelay = 0; });
  await held('h4', 'last one');
  await editBtn.first().click();
  await editor.fill('the last one');
  await dropped('h4');
  await editor.waitFor({ state: 'detached' });
  await page.waitForFunction(() => document.querySelector('[aria-label="Message composer"]')?.value.includes('the last one'));
  await page.getByText('the message left first', { exact: false }).waitFor();
  // Up in an empty box brings back the last prompt; Down past the newest empties the box again.
  await box.fill('');
  await box.press('ArrowUp');
  assert.equal(await box.inputValue(), 'Ship it');
  // A queued message sent meanwhile becomes the newest prompt; Down from the one brought back goes to it.
  await page.evaluate(([A]) => window.push({ conversation: A, type: 'user', at: Date.now(), data: { text: 'Sent from the queue' } }), [A]);
  await page.getByText('Sent from the queue', { exact: true }).waitFor();
  await box.press('End');
  await box.press('ArrowDown');
  assert.equal(await box.inputValue(), 'Sent from the queue');
  await box.press('End');
  await box.press('ArrowDown');
  assert.equal(await box.inputValue(), '');
  // Esc right after typing stops the turn at once (here the daemon says the turn was already over).
  const stop = page.getByRole('button', { name: 'Stop', exact: true }), again = page.getByText('Press Esc again to stop this turn.', { exact: true });
  await box.press('x');
  await box.press('Escape');
  await page.waitForFunction(() => window.unholds.includes('cancel'));
  assert.equal(await again.count(), 0, 'no second press asked for');
  await box.fill('');
  await stop.waitFor({ state: 'detached' });
  // A new turn: Esc with nobody acting for a while asks for a second press, and the hint goes when the turn ends.
  await page.evaluate(([A]) => window.push({ conversation: A, type: 'update', at: Date.now(), data: { sessionUpdate: 'tool_call', toolCallId: 't2', title: 'Run the tests', kind: 'execute', status: 'in_progress' } }), [A]);
  await stop.waitFor();
  await jump(page, 4200);
  await box.press('Escape');
  await again.waitFor();
  assert.equal((await page.evaluate(() => window.unholds)).filter(u => u === 'cancel').length, 1, 'one Esc from nowhere does not stop');
  await shot('esc-again-1440');
  // A Stop tapped right after a send was meant for Send (the button swapped under the finger): it is not taken and says
  // why; a tap after the guard stops.
  const cancels = () => page.evaluate(() => window.unholds.filter(u => u === 'cancel').length);
  await box.fill('one more');
  await box.press('Enter');
  // Clicked from the page the moment it shows: a click waiting on a slow runner could land after the guard.
  await page.waitForFunction(() => { const b = document.querySelector('button[aria-label="Stop"]'); b?.click(); return !!b; });
  await page.getByText('Tap again to stop.', { exact: true }).waitFor();
  assert.equal(await cancels(), 1, 'the tap just after Send did not stop');
  await page.waitForTimeout(800);
  await stop.click();
  await page.waitForFunction(() => window.unholds.filter(u => u === 'cancel').length === 2);
  await page.getByText('Tap again to stop.', { exact: true }).waitFor({ state: 'detached' });
  await page.evaluate(([A]) => window.push({ conversation: A, type: 'turn-end', at: Date.now(), data: { stopReason: 'end_turn' } }), [A]);
  await again.waitFor({ state: 'detached' });
  // The tap-again note also goes when the turn then ends on its own, with no second tap.
  await page.evaluate(([A]) => window.push({ conversation: A, type: 'update', at: Date.now(), data: { sessionUpdate: 'tool_call', toolCallId: 't3', title: 'Run the tests', kind: 'execute', status: 'in_progress' } }), [A]);
  await stop.waitFor();
  await box.fill('and this');
  await box.press('Enter');
  await page.waitForFunction(() => { const b = document.querySelector('button[aria-label="Stop"]'); b?.click(); return !!b; });
  const tapAgain = page.getByText('Tap again to stop.', { exact: true });
  await tapAgain.waitFor();
  await page.evaluate(([A]) => window.push({ conversation: A, type: 'turn-end', at: Date.now(), data: { stopReason: 'end_turn' } }), [A]);
  await tapAgain.waitFor({ state: 'detached' });
  assert.equal(await cancels(), 2, 'the ignored tap sent no cancel');
  assert.deepEqual(errors, []);
});

test('/next: a running chat\'s row counts its turn up from the prompt, and a Claude chat shows the old cache clock beside Context, a Codex chat none', { timeout: 60000 }, async (t) => {
  const { server, browser } = await openDist(t);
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
  const { server, browser } = await openDist(t);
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
  const { server, browser } = await openDist(t);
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
  const { server, browser } = await openDist(t);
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
  const { server, browser } = await openDist(t);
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
  // Idle: the hint names only what the box does (/ commands, @ chats), the Schedule button has its own calendar icon, and the box is
  // at most 8 px taller than the one-row box it was (78 px: one line of text beside the controls).
  const hint = await box.getAttribute('placeholder');
  assert.match(hint, /\//, 'the hint names / commands: ' + hint);
  assert.doesNotMatch(hint, /[#$]/, 'no hint for what the box does not do: ' + hint);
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

test('/next: GitHub checkout links and unlinks from a project page', { timeout: 60000 }, async (t) => {
  const { server, browser } = await openDist(t);
  for (const phone of [false, true]) {
    const page = await browser.newPage({ viewport: { width: phone ? 390 : 1440, height: 900 }, hasTouch: phone });
    const github = { repo: 'example/card-shop', folder: 'repos/card-shop' };
    const project = { id: '11111111-1111-4111-8111-111111111111', name: 'Card shop', work: { kind: 'linked', folder: 'projects/card-shop' }, found: true, ...(phone && { github }) };
    const list = LIST.map(c => c.project === 'p1' ? { ...c, project: project.id } : c);
    if (phone) {
      await page.route('**/next/', async (route) => {
        const response = await route.fetch();
        await route.fulfill({ response, body: (await response.text()).replace('</head>', '<meta name="p9-remote"></head>') });
      });
      await page.addInitScript(({ list, project, HISTORY }) => {
        const fetchReal = window.fetch.bind(window);
        window.fetch = (url, init) => {
          const { pathname, searchParams } = new URL(url, location.href);
          if (pathname === '/chat') return Promise.resolve(Response.json({ conversations: list, lists: {} }));
          if (pathname === '/projects') return Promise.resolve(Response.json({ projects: [project] }));
          if (pathname === '/projects/' + project.id) return Promise.resolve(Response.json({ project }));
          if (pathname === '/chat/events') {
            const only = searchParams.get('only')?.split(',') ?? [];
            return only.length ? Promise.resolve(Response.json({ events: HISTORY.filter(e => only.includes(e.conversation)), cursor: 8 })) : new Promise(() => {});
          }
          return pathname.startsWith('/_astro/') ? fetchReal(url, init) : Promise.resolve(Response.json({}));
        };
      }, { list, project, HISTORY });
    } else await page.addInitScript(({ list, project, HISTORY, github }) => {
      window.p9 = { pickFolder: async () => github.folder, chat: async (action, body) => {
        if (action === 'list') return { status: 200, body: { conversations: list, lists: {} } };
        if (action === 'projects') return { status: 200, body: { projects: [project] } };
        if (action === 'projectGithub') {
          if (body.folder === null) delete project.github;
          else project.github = github;
        }
        if (action === 'project' || action === 'projectGithub') return { status: 200, body: { project } };
        if (action === 'events' && body.only) return { status: 200, body: { events: HISTORY.filter(e => body.only.includes(e.conversation)), cursor: 8 } };
        return new Promise(() => {});
      } };
    }, { list, project, HISTORY, github });
    await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
    await page.getByTitle("Open this project's page").click({ timeout: 15000 });
    const panel = page.getByRole('region', { name: 'GitHub' });
    if (!phone) await panel.getByRole('button', { name: 'Link GitHub checkout…' }).click();
    const repo = panel.getByText(github.repo, { exact: true });
    await repo.waitFor();
    await panel.getByText(github.folder, { exact: true }).waitFor();
    await panel.getByText('Git and pull requests stay inside this repository, not a fork’s parent.').waitFor();
    await page.getByText('projects/card-shop', { exact: true }).waitFor();
    if (!process.env.GITHUB_ACTIONS) console.log(`P9_SHOT github-checkout-${phone ? 'phone' : 'desktop'} ` + (await page.screenshot()).toString('base64'));
    if (phone) await panel.getByRole('button', { name: 'Unlink' }).waitFor(); // pressed against the daemon in phone-access.test.mjs
    else {
      await panel.getByRole('button', { name: 'Unlink' }).click();
      await repo.waitFor({ state: 'hidden' });
      await panel.getByRole('button', { name: 'Link GitHub checkout…' }).waitFor();
    }
    await page.close();
  }
});

// A project's page: opened from the chat's breadcrumb, it reads the project and lists its chats.
test('/next: the breadcrumb opens the project page, with its folder, instructions and chats, and a chat row opens that chat', { timeout: 60000 }, async (t) => {
  const { server, browser } = await openDist(t);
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
  // The chat opened from the page is empty: nothing scrolls, so its thread has no scrollbar room and sits right on the box's column.
  assert.deepEqual(after, [before[1], ...before.slice(1)], 'the composer and the thread sit in the same column after the project page: ' + JSON.stringify({ before, after }));  // New chat starts in the project.
  await page.getByTitle("Open this project's page").click();
  // At narrow widths too, New chat fits the window and nothing lies over it.
  const newChat = pj.getByRole('button', { name: 'New chat' });
  for (const width of [960, 720]) {
    await page.setViewportSize({ width, height: 800 });
    await page.waitForTimeout(300);
    const free = await newChat.evaluate((b) => { const r = b.getBoundingClientRect(), hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
      return { fits: r.left >= 0 && r.right <= innerWidth, top: !!hit && b.contains(hit) }; });
    assert.deepEqual(free, { fits: true, top: true }, 'New chat at ' + width);
  }
  await newChat.click();
  await page.waitForFunction(() => window.calls.some(([a, b]) => a === 'create' && b.project === 'p1'));
  assert.equal(await pj.count(), 0, 'New chat closes the page');
  assert.deepEqual(errors, []);
});

test('/next: a project whose folder moved offers Locate…; the found folder shows with its own instructions note and opens in Files', { timeout: 60000 }, async (t) => {
  const { server, browser } = await openDist(t);
  // A project linked to the workspace root has an empty folder: it reads Workspace and still gets Open.
  for (const pick of ['apps/new', '']) {
    const shown = pick || 'Workspace';
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    const errors = []; page.on('pageerror', e => errors.push(e.message));
    const project = { id: 'p1', name: 'P9 · Event Horizon', about: '', archived: false, work: { kind: 'folder', folder: 'apps/old' }, found: false, agentFiles: [], instructions: '', files: [], sprints: [] };
    await page.addInitScript(({ list, project, HISTORY, pick }) => {
      window.calls = [];
      window.p9 = { pickFolder: async () => pick, chat: async (action, body) => {
        window.calls.push([action, body]);
        if (action === 'list') return { status: 200, body: { conversations: list, lists: {} } };
        if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: project.name, folder: '/w', work: window.located ?? project.work }] } };
        if (action === 'project') return body.id === 'p1' ? { status: 200, body: { project } } : { status: 404, body: {} };
        if (action === 'locateProject' && window.calls.filter(([x]) => x === 'locateProject').length === 1) return { status: 409, body: { error: 'locating' } };
        if (action === 'locateProject') { window.located = { kind: 'folder', folder: body.folder }; return { status: 200, body: { project: { ...project, work: window.located, found: true, agentFiles: ['AGENTS.md', 'CLAUDE.md'] } } }; }
        if (action === 'agents') return { status: 200, body: { agents: [{ id: 'claude', name: 'Claude', modes: [] }] } };
        if (action === 'newChatDefaults') return { status: 200, body: {} };
        if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: 8 } };
        if (action === 'events' && body.only) return { status: 200, body: { events: HISTORY.filter(e => body.only.includes(e.conversation)), cursor: 8 } };
        return new Promise(() => {});
      } };
    }, { list: LIST, project, HISTORY, pick });
    await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
    await page.getByRole('textbox', { name: 'Message composer' }).waitFor({ timeout: 15000 });
    await page.getByTitle("Open this project's page").click();
    const pj = page.locator('[data-slot="project-page"]');
    await pj.getByText('Folder not found').waitFor();
    assert.equal(await pj.getByRole('button', { name: 'Open' }).count(), 0, 'no Open for a folder that is not there');
    // A refused Locate says why, without "Not saved." (nothing the user typed was being saved).
    await pj.getByRole('button', { name: 'Locate…' }).click();
    await pj.getByText('This project is being changed right now (a new folder, its settings, or a macro starting). Try again in a moment.', { exact: true }).waitFor();
    await pj.getByRole('button', { name: 'Locate…' }).click();
    await pj.getByText('Found it: ' + shown, { exact: true }).waitFor();
    assert.deepEqual(await page.evaluate(() => window.calls.filter(([a]) => a === 'locateProject').map(([, b]) => [b.id, b.folder])), [['p1', pick], ['p1', pick]]);
    assert.match(await pj.locator('[data-slot="project-folder"]').innerText(), new RegExp('Work folder\\s*' + shown));
    assert.equal(await pj.locator('[data-slot="project-own-instructions"]').innerText(), 'This folder has its own instructions (AGENTS.md, CLAUDE.md). Agents read them on their own.');
    const png = await page.screenshot();
    if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT project-located' + (pick ? '' : '-root') + ' ' + png.toString('base64'));
    await pj.getByRole('button', { name: 'Open' }).click();
    await page.locator('[data-slot="files-panel"]').waitFor();
    // The project's folder is a workspace folder, or the workspace itself: Files opens on the Workspace scope.
    assert.equal(await page.locator('[data-slot="files-where"]').innerText(), 'Workspace');
    assert.equal(await pj.count(), 1, 'the page stays beside the Files pane');
    // Current project lists the located folder: the project list was read again after Locate.
    await page.locator('[data-slot="files-panel"]').getByRole('button', { name: 'Current project' }).click();
    await page.locator('[data-slot="files-where"]').getByText(shown, { exact: true }).waitFor();
    assert.deepEqual(errors, []);
  }
});

test('/next: the project page renames, edits its line and instructions (kept while refused), and deletes after asking', { timeout: 60000 }, async (t) => {
  const { server, browser } = await openDist(t);
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  const D = '44444444-4444-4444-8444-444444444444';
  const list = [...LIST, { id: D, provider: 'codex', title: 'Second in project', folder: '/w', project: 'p1', created: T0, used: T0 + 4000, state: 'idle', pinned: true }];
  const zebra = { id: 'p2', name: 'Zebra yard', about: '', archived: false, work: { kind: 'folder', folder: '/z' }, found: true, agentFiles: [], instructions: 'theirs', files: [], sprints: [] };
  const project = { id: 'p1', name: 'P9 · Event Horizon', about: 'The app itself', archived: false, work: { kind: 'folder', folder: '/work/app' }, found: true, agentFiles: [], instructions: 'one', files: [], sprints: [] };
  await page.addInitScript(({ list, project, zebra, HISTORY }) => {
    window.calls = []; let refuse = 2, locked = 1, busy = 1;
    window.p9 = { chat: async (action, body) => {
      window.calls.push([action, body]);
      if (action === 'list') return { status: 200, body: { conversations: list, lists: {} } };
      if (action === 'projects') return { status: 200, body: { projects: project.gone ? [] : [{ id: 'p1', name: project.name, folder: '/w' }, { id: 'p2', name: 'Zebra yard', folder: '/z' }] } };
      if (action === 'project') return { status: 200, body: { project: { ...(body.id === 'p2' ? zebra : project) } } }; // a copy, as the daemon sends
      // The first rename meets the project's lock once (sent again, saved). The first instructions save meets it twice (its
      // retry too), so the typed text must stay and go again.
      // The first line save is refused another way: shown at once, not sent again.
      // The first rename's answer is held until the next rename is in (release): then it is refused 409 locating.
      if (action === 'updateProject' && 'name' in body && locked-- > 0) return new Promise(r => { window.release = () => r({ status: 409, body: { error: 'locating' } }); });
      // holdText: the next instructions save's answer is held until release, then refused 409 locating.
      if (action === 'updateProject' && 'instructions' in body && window.holdText) { window.holdText = false; return new Promise(r => { window.release = () => r({ status: 409, body: { error: 'locating' } }); }); }
      if (action === 'updateProject' && 'instructions' in body && window.refuseLeave > 0) { window.refuseLeave--; return { status: 409, body: { error: 'locating' } }; }
      // holdOk: the next instructions save's answer is held until land(), then saved.
      if (action === 'updateProject' && 'instructions' in body && window.holdOk) { window.holdOk = false; return new Promise(r => { window.land = () => { project.instructions = body.instructions; r({ status: 200, body: { project: { ...project } } }); }; }); }
      // holdAbout: the next line save's answer is held until releaseAbout, and carries the project as it was when sent.
      if (action === 'updateProject' && 'about' in body && window.holdAbout) { window.holdAbout = false; const was = structuredClone(project); project.about = body.about; return new Promise(r => { window.releaseAbout = () => r({ status: 200, body: { project: { ...was, about: body.about } } }); }); }
      if (action === 'updateProject') { if ( 'instructions' in body && refuse-- > 0) return { status: 409, body: { error: 'locating' } };
        if ('about' in body && busy-- > 0) return { status: 500, body: { error: 'busy' } }; const { id, ...rest } = body; const to = id === 'p2' ? zebra : project; Object.assign(to, rest); return { status: 200, body: { project: { ...to } } }; }
      if (action === 'deleteProject') { project.gone = true; return { status: 200, body: { moved: ['a', 'b'] } }; }
      if (action === 'agents') return { status: 200, body: { agents: [{ id: 'claude', name: 'Claude', modes: [] }] } };
      if (action === 'newChatDefaults') return { status: 200, body: {} };
      if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: 8 } };
      if (action === 'events' && body.only) return { status: 200, body: { events: HISTORY.filter(e => body.only.includes(e.conversation)), cursor: 8 } };
      return new Promise(() => {});
    } };
  }, { list, project, zebra, HISTORY });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  await page.getByRole('textbox', { name: 'Message composer' }).waitFor({ timeout: 15000 });
  await page.getByTitle("Open this project's page").click();
  const pj = page.locator('[data-slot="project-page"]');
  const name = pj.getByLabel('Project name'), about = pj.getByLabel('What it is about');
  await page.waitForFunction(() => document.querySelector('[data-slot="project-page"] [aria-label="Project name"]')?.value === 'P9 · Event Horizon');
  const updates = () => page.evaluate(() => window.calls.filter(([a]) => a === 'updateProject').map(([, { op, ...b }]) => b)); // op: the bridge's own call id
  // Rename: Enter saves, and the box keeps the new name.
  // The first rename meets the lock. The name put back while it is out is still sent, and its retry does not write the
  // older name over it.
  await name.fill('Event Horizon ap');
  await name.press('Enter');
  await page.waitForFunction(() => window.calls.some(([a, b]) => a === 'updateProject' && b.name));
  await name.fill('P9 · Event Horizon');
  await name.press('Enter');
  await page.waitForFunction(() => window.calls.filter(([a, b]) => a === 'updateProject' && b.name).length === 2);
  await page.evaluate(() => window.release());
  await page.waitForTimeout(600);
  assert.deepEqual(await updates(), [{ id: 'p1', name: 'Event Horizon ap' }, { id: 'p1', name: 'P9 · Event Horizon' }], 'the older name is not sent again');
  assert.equal(await name.inputValue(), 'P9 · Event Horizon');
  assert.equal(await pj.getByText('Not saved', { exact: false }).count(), 0, 'a refusal a newer save got past is not shown');
  await name.fill('  Event   Horizon app ');
  await name.press('Enter');
  await page.waitForFunction(() => window.calls.filter(([a, b]) => a === 'updateProject' && b.name).length === 3);
  assert.deepEqual((await updates()).at(-1), { id: 'p1', name: 'Event Horizon app' }, 'the name, spaces tidied');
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
  await pj.getByText('Not saved: busy.').waitFor();
  await page.waitForTimeout(500);
  assert.deepEqual((await updates()).length, 4, 'Escape and the empty name sent nothing, and a busy refusal is not sent again');
  assert.equal(await about.inputValue(), 'The desktop app', 'the refused line stays in the box');
  await pj.getByText('Your text is still here. Press Enter to try again.').waitFor();
  await about.fill('The desktop app');
  await about.press('Enter');
  await page.waitForFunction(() => window.calls.filter(([a, b]) => a === 'updateProject' && b.about).length === 2);
  // Instructions: saved as typed. The first save is refused: the text stays, says so, and goes again on the next key.
  await pj.getByRole('button', { name: 'Edit' }).click();
  const instr = pj.getByRole('textbox', { name: 'Instructions' });
  await instr.fill('Keep it short');
  await pj.getByText('Not saved. This project is being changed right now', { exact: false }).waitFor();
  assert.equal(await instr.inputValue(), 'Keep it short', 'the refused text is still in the box');
  await pj.getByText('Kept here, not saved yet.', { exact: false }).waitFor();
  await instr.press('End'); await instr.type('.');
  await pj.getByText('Saved', { exact: true }).waitFor();
  assert.deepEqual((await updates()).filter(b => 'instructions' in b).map(b => b.instructions), ['Keep it short', 'Keep it short', 'Keep it short.'], 'one retry, then shown');
  const png = await page.screenshot();
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT project-edit ' + png.toString('base64'));
  await pj.getByRole('button', { name: 'Save' }).click();
  await pj.getByText('Keep it short.', { exact: true }).waitFor();
  // A key typed and taken back while its save meets the lock: the retry saves the typed text, then the text put back is
  // saved over it.
  await pj.getByRole('button', { name: 'Edit' }).click();
  await page.evaluate(() => { window.holdText = true; });
  await instr.press('End'); await instr.type('x');
  await page.waitForFunction(() => window.calls.some(([a, b]) => a === 'updateProject' && b.instructions === 'Keep it short.x'));
  await instr.press('Backspace');
  await page.evaluate(() => window.release());
  await page.waitForTimeout(1500);
  assert.deepEqual((await updates()).filter(b => 'instructions' in b).map(b => b.instructions).slice(-3), ['Keep it short.x', 'Keep it short.x', 'Keep it short.'], 'the retry, then the text put back');
  await pj.getByRole('button', { name: 'Save' }).click();
  await pj.getByText('Keep it short.', { exact: true }).waitFor();
  // A line save's answer that comes after an instructions save does not put the older instructions back.
  await page.evaluate(() => { window.holdAbout = true; });
  await about.fill('Held line'); await about.press('Enter');
  await page.waitForFunction(() => typeof window.releaseAbout === 'function');
  await pj.getByRole('button', { name: 'Edit' }).click();
  await instr.fill('Newer rules');
  await pj.getByRole('button', { name: 'Save' }).click();
  await pj.getByText('Newer rules', { exact: true }).waitFor();
  await page.evaluate(() => window.releaseAbout());
  await page.waitForFunction(() => window.calls.filter(([a]) => a === 'updateProject').length > 0);
  await page.waitForTimeout(300);
  assert.equal(await pj.getByText('Newer rules', { exact: true }).count(), 1, 'the newer instructions stay');
  assert.equal(await about.inputValue(), 'Held line');
  // The project page marks a pinned chat.
  assert.equal(await pj.locator('[data-slot="project-chat"]', { hasText: 'Second in project' }).locator('[data-slot="project-chat-pinned"]').count(), 1);
  // Typed, then another project opened before the autosave: the text goes to its own project, not the one now open.
  await pj.getByRole('button', { name: 'Edit' }).click();
  // In the page, so it all happens inside the 600 ms wait: type, Ctrl+K, find the project, Enter.
  await instr.click();
  await page.evaluate(async () => {
    const set = (el, v) => { Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value').set.call(el, v); el.dispatchEvent(new Event('input', { bubbles: true })); };
    const until = async (f) => { for (let i = 0; i < 200 && !f(); i++) await new Promise((r) => requestAnimationFrame(r)); return f(); };
    set(document.activeElement, 'Keep it short. For this one');
    document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true }));
    const box = await until(() => document.querySelector('[role="dialog"] input'));
    set(box, 'Zebra');
    await until(() => [...document.querySelectorAll('[role="dialog"] *')].some((e) => e.textContent === 'Zebra yard'));
    box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    window.switchedIn = performance.now();
  });
  await pj.getByText('theirs', { exact: true }).waitFor();
  await page.waitForTimeout(1200);
  const texts = (await updates()).filter(b => 'instructions' in b);
  assert.deepEqual(texts.filter(b => b.id === 'p2'), [], 'nothing saved to the project opened after');
  assert.deepEqual(texts.at(-1), { id: 'p1', instructions: 'Keep it short. For this one' }, 'saved to its own project');
  await page.getByTitle("Open this project's page").click();
  await pj.getByText('Keep it short. For this one', { exact: true }).waitFor();
  // Leaving the page right after typing still sends what was typed.
  await pj.getByRole('button', { name: 'Edit' }).click();
  await instr.fill('Keep it short. Leave fast.');
  await pj.getByRole('button', { name: 'Done' }).click();
  await pj.waitFor({ state: 'detached' });
  await page.waitForFunction(() => window.calls.some(([a, b]) => a === 'updateProject' && b.instructions === 'Keep it short. Leave fast.'));
  await page.getByTitle("Open this project's page").click();
  await pj.getByText('Keep it short. Leave fast.', { exact: true }).waitFor();
  assert.equal(await pj.locator('[data-slot="project-unsent"]').count(), 0, 'nothing unsent: no note');
  // The lock refuses the leave-save once and its retry lands while the page is open again: the page shows the saved
  // text, with no note.
  await page.evaluate(() => { window.refuseLeave = 1; window.holdOk = true; window.land = null; });
  await pj.getByRole('button', { name: 'Edit' }).click();
  await instr.fill('Saved on the retry');
  await pj.getByRole('button', { name: 'Done' }).click();
  await pj.waitFor({ state: 'detached' });
  await page.waitForFunction(() => typeof window.land === 'function');
  await page.getByTitle("Open this project's page").click();
  await pj.waitFor();
  await page.waitForTimeout(400); // time for a page that read at once to have read the project before the retry lands
  await page.evaluate(() => window.land());
  await pj.getByText('Saved on the retry', { exact: true }).waitFor();
  assert.equal(await page.evaluate(() => window.refuseLeave), 0, 'the first send was refused');
  assert.equal(await pj.locator('[data-slot="project-unsent"]').count(), 0, 'saved on the retry: no note');
  // A timer save (600 ms after typing) still out when the page closes: the next visit waits for it, so it shows the saved
  // text, with no note.
  await page.evaluate(() => { window.holdOk = true; window.land = null; });
  await pj.getByRole('button', { name: 'Edit' }).click();
  await instr.fill('Saved by the timer');
  await page.waitForFunction(() => typeof window.land === 'function');
  await pj.getByRole('button', { name: 'Done' }).click();
  await pj.waitFor({ state: 'detached' });
  await page.getByTitle("Open this project's page").click();
  await pj.waitFor();
  await page.waitForTimeout(400); // time for a page that read at once to have read the project before the save lands
  await page.evaluate(() => window.land());
  await pj.getByText('Saved by the timer', { exact: true }).waitFor();
  assert.equal(await pj.locator('[data-slot="project-unsent"]').count(), 0, 'saved by the timer: no note');
  assert.equal((await updates()).filter(b => b.instructions === 'Saved by the timer').length, 1, 'Done while the timer save was out sent no second save');
  // A leave-save that never answers holds the next visit about 2 s, not until P9 gives up on it.
  await page.evaluate(() => { window.holdOk = true; window.land = null; });
  await pj.getByRole('button', { name: 'Edit' }).click();
  await instr.fill('Never answered');
  await pj.getByRole('button', { name: 'Done' }).click();
  await pj.waitFor({ state: 'detached' });
  await page.waitForFunction(() => typeof window.land === 'function');
  await page.getByTitle("Open this project's page").click();
  await pj.getByText('Saved by the timer', { exact: true }).waitFor({ timeout: 4000 });
  // When it lands at last, the open page reads again and shows it.
  await page.evaluate(() => window.land());
  await pj.getByText('Never answered', { exact: true }).waitFor();
  await pj.getByRole('button', { name: 'Edit' }).click();
  await instr.fill('Saved on the retry'); // back to the text the next step starts from
  await pj.getByRole('button', { name: 'Done' }).click();
  await pj.waitFor({ state: 'detached' });
  await page.getByTitle("Open this project's page").click();
  await pj.getByText('Saved on the retry', { exact: true }).waitFor();
  // Leaving right after typing, and the lock refuses that save and its retry: the next visit says the text was not saved,
  // Edit shows it, and Save sends it.
  await page.evaluate(() => { window.refuseLeave = 2; });
  await pj.getByRole('button', { name: 'Edit' }).click();
  await instr.fill('Kept for the next visit');
  await pj.getByRole('button', { name: 'Done' }).click();
  await pj.waitFor({ state: 'detached' });
  await page.waitForFunction(() => window.refuseLeave === 0);
  await page.getByTitle("Open this project's page").click();
  await pj.getByText('Saved on the retry', { exact: true }).waitFor();
  assert.equal(await pj.locator('[data-slot="project-unsent"]').innerText(), 'A change to the instructions was not saved. Press Edit to see it and save it.');
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT project-unsent ' + (await page.screenshot()).toString('base64'));
  await pj.getByRole('button', { name: 'Edit' }).click();
  assert.equal(await instr.inputValue(), 'Kept for the next visit');
  await pj.getByRole('button', { name: 'Save' }).click();
  await pj.getByText('Kept for the next visit', { exact: true }).waitFor();
  assert.equal(await pj.locator('[data-slot="project-unsent"]').count(), 0, 'saved: the note goes');
  // Show more: five lines show three and open the rest; it stays open through a redraw (a saved line), closes on Show
  // fewer, and is closed again after another project was shown.
  await pj.getByRole('button', { name: 'Edit' }).click();
  await instr.fill('One.\nTwo.\nThree.\nFour.\nFive.');
  await pj.getByRole('button', { name: 'Save' }).click();
  const more = pj.getByRole('button', { name: /^Show (2 more lines|fewer lines)$/ });
  await more.click();
  await pj.getByText('Five.', { exact: false }).waitFor();
  await about.fill('The desktop app, open');
  await about.press('Enter');
  await page.waitForFunction(() => window.calls.some(([a, b]) => a === 'updateProject' && b.about === 'The desktop app, open'));
  await page.waitForTimeout(300);
  assert.deepEqual([await more.innerText(), await more.getAttribute('aria-expanded')], ['Show fewer lines', 'true'], 'still open after the page drew again');
  await more.click();
  assert.equal(await pj.getByText('Five.', { exact: false }).count(), 0, 'Show fewer lines closes it');
  await about.fill('The desktop app, closed'); await about.press('Enter');
  await page.waitForFunction(() => window.calls.some(([a, b]) => a === 'updateProject' && b.about === 'The desktop app, closed'));
  await page.waitForTimeout(300);
  assert.equal(await more.getAttribute('aria-expanded'), 'false', 'still closed after the page drew again');
  // Open, then away to one of its chats and back: closed again.
  await more.click();
  await pj.locator('[data-slot="project-chat"]', { hasText: 'Second in project' }).click();
  await pj.waitFor({ state: 'detached' });
  await page.getByTitle("Open this project's page").click();
  await pj.getByRole('button', { name: 'Show 2 more lines' }).waitFor();
  await more.click();
  await page.keyboard.press('Control+k');
  await page.getByRole('dialog').locator('input').fill('Zebra');
  await page.getByRole('dialog').getByText('Zebra yard', { exact: true }).click();
  await pj.getByText('theirs', { exact: true }).waitFor();
  await page.getByTitle("Open this project's page").click();
  await pj.getByRole('button', { name: 'Show 2 more lines' }).waitFor();
  assert.equal(await pj.getByText('Five.', { exact: false }).count(), 0, 'closed again after another project was shown');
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
  const { server, browser } = await openDist(t);
  for (const width of [1440, 390]) {
    const page = await browser.newPage({ viewport: { width, height: width > 400 ? 900 : 844 } });
    const errors = []; page.on('pageerror', e => errors.push(e.message));
    await page.addInitScript(({ LIST, HISTORY, B }) => {
      window.calls = []; let refuse = 1, gone = 1; const made = [];
      // The first pick is refused by the folder rules (null); the first move answers that the chat is gone.
      // Change parent… picks /code; the first Browse is refused by the folder rules (null), the next picks /code/app.
      const picks = ['/code', null, '/code/app'];
      window.p9 = { pickFolder: async () => picks.length ? picks.shift() : '/code/app', chat: async (action, body) => {
        window.calls.push([action, body]);
        if (action === 'list') return { status: 200, body: { conversations: LIST, lists: {} } };
        if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: 'P9 · Event Horizon', folder: '/w' }, { id: 'p2', name: 'Card shop', folder: '/code/app', work: { kind: 'linked', folder: '/code/app' } }, ...made.map(p => ({ id: p.id, name: p.name, folder: '/code/app' }))] } };
        // The first create (a new folder) is refused as the daemon refuses a folder already there.
        if (action === 'createProject') { if (refuse-- > 0) return { status: 409, body: { error: 'folder-exists' } }; const p = { id: 'p3', name: body.name, about: body.about, work: { kind: body.work.kind, folder: body.work.folder ?? null }, found: true, instructions: '', files: [], sprints: [] }; made.push(p); return { status: 201, body: { project: p } }; }
        if (action === 'project') { const p = made.find(x => x.id === body.id); return p ? { status: 200, body: { project: p } } : { status: 404, body: {} }; }
        // A chat started there that the side bar does not list (stopped before anything was sent) is not offered.
        if (action === 'startedIn') return { status: 200, body: { conversations: [{ id: B, title: 'Old chat', project: null }, { id: '99999999-9999-4999-8999-999999999999', title: 'Never sent', project: null }] } };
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
    assert.equal(await dlg.getByRole('radio', { name: 'In P9' }).getAttribute('aria-checked'), 'true', 'In P9 is picked to start');
    await create.click();
    await dlg.getByText('Give the project a name.').waitFor();
    await dlg.getByLabel('Name').fill('Holiday cards');
    await dlg.getByRole('radio', { name: 'In a folder I already have' }).click();
    await create.click();
    await dlg.getByText('Pick the folder first.').waitFor();
    await dlg.getByRole('radio', { name: 'In a new folder somewhere else' }).click();
    assert.match(await dlg.locator('[data-show="new"]').innerText(), /^holiday-cards$/, 'the new folder named from the name');
    await dlg.getByRole('button', { name: 'Change parent…' }).click();
    await page.waitForFunction(() => document.querySelector('[data-show="new"]')?.textContent === '/code/holiday-cards');
    await create.click();
    await dlg.getByText('A folder with that name is already there. Change the name or the parent.').waitFor();
    await dlg.getByRole('radio', { name: 'In a folder I already have' }).click();
    await dlg.getByRole('button', { name: 'Browse…' }).click();
    await dlg.getByRole('alert').filter({ hasText: 'Pick a folder inside the workspace.' }).waitFor();
    await dlg.getByRole('button', { name: 'Browse…' }).click();
    const adopt = dlg.getByRole('checkbox', { name: '1 chat was started in this folder: “Old chat”. Add it to the project?' });
    await adopt.waitFor();
    await dlg.getByText('Card shop already uses this folder. Two projects can share one.', { exact: true }).waitFor();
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
      ['createProject', { name: 'Holiday cards', about: '', work: { kind: 'new', parent: '/code', name: 'holiday-cards' } }],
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
  const { server, browser } = await openDist(t);
  const ws = '/srv/workspace', name = 'a-folder-with-a-very-long-name-that-goes-on-and-on-past-the-card', deep = `${ws}/${name}/${name}`;
  for (const [width, height] of [[1440, 900], [390, 844]]) {
    const page = await browser.newPage({ viewport: { width, height } });
    const errors = []; page.on('pageerror', e => errors.push(e.message));
    await page.addInitScript(({ LIST, HISTORY, ws, name, deep }) => {
      // The desktop uses the server folder walk. Picks inside its workspace stay relative for project creation.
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
    await pick.locator(`[data-fdir="${name}"]`).dblclick();
    await pick.locator(`[data-fdir="${name}/${name}"]`).click();
    await page.evaluate(() => Promise.allSettled(document.getAnimations().map(a => a.finished)));
    assert.equal(await pick.locator('[data-slot="folder-at"]').textContent(), `Folder: ${name}/${name}`);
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
  const { server, browser } = await openDist(t);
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
  const input = page.locator('body > input[type="file"]');
  assert.deepEqual([await input.count(), await input.isVisible()], [1, false], 'the input is in the page, hidden, while the picker is open');
  await chooser.setFiles({ name: 'plan.txt', mimeType: 'text/plain', buffer: Buffer.from('hello') });
  await page.waitForFunction(() => document.querySelectorAll('[data-slot="project-file"]').length === 2);
  assert.equal(await input.count(), 0, 'gone after the pick');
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
  // A file that cannot be read says so.
  await page.evaluate(() => {
    const lost = new File(['x'], 'lost.txt'), dt = new DataTransfer();
    lost.arrayBuffer = () => Promise.reject(new DOMException('gone', 'NotReadableError'));
    const e = new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true });
    Object.defineProperty(e, 'dataTransfer', { value: { items: [{ kind: 'file', getAsFile: () => lost }], files: [lost] } });
    document.querySelector('[data-slot="project-files"]').dispatchEvent(e);
  });
  await pj.getByText('Not added: lost.txt could not be read.').waitFor();
  assert.deepEqual(await rows(), ['drop.md 6 B', 'notes.md 2 KB', 'plan.txt 5 B']);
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

test('/next: the project page lists its skills; one is read before it is switched on, with the digest of what was shown, and a changed one says which file', { timeout: 60000 }, async (t) => {
  const { server, browser } = await openDist(t);
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  const project = { id: 'p1', name: 'P9 · Event Horizon', about: 'The app itself', archived: false, work: { kind: 'folder', folder: '/work/app' }, found: true, agentFiles: [], instructions: 'one', files: [], sprints: [] };
  await page.addInitScript(({ project, LIST, HISTORY }) => {
    window.calls = [];
    // deploy: off; its first switch-on meets a change made while the dialog was open. lint: on, but a file changed since.
    let skills = [{ name: 'deploy', description: 'Ships the app.', on: false }, { name: 'lint', description: 'Checks style.', on: true, changed: true }], reads = 0;
    window.p9 = { chat: async (action, body) => {
      window.calls.push([action, body]);
      if (action === 'list') return { status: 200, body: { conversations: LIST, lists: {} } };
      if (action === 'projects') return { status: 200, body: { projects: window.dropped ? [] : [{ id: 'p1', name: project.name, folder: '/w' }] } };
      if (action === 'project') return { status: 200, body: { project } };
      if (action === 'skills') return { status: 200, body: { skills } };
      if (action === 'skillText' && body.name === 'deploy') return { status: 200, body: { name: 'deploy', text: '---\ndescription: Ships the app.\n---\nRun scripts/ship.sh.\n', files: [{ path: 'SKILL.md', size: 50 }, { path: 'scripts/ship.sh', size: 9 }], digest: (++reads === 1 ? 'a' : 'b').repeat(64) } };
      if (action === 'skillText') return { status: 200, body: { name: 'lint', text: 'No tabs.\n', files: [{ path: 'SKILL.md', size: 9 }, { path: 'rules.txt', size: 4 }], digest: 'c'.repeat(64), changedFiles: ['rules.txt'] } };
      if (action === 'addSkill') { skills = [...skills, { name: 'tidy', description: 'Tidies notes.', on: false }]; return { status: 200, body: { skills, added: 'tidy' } }; }
      if (action === 'setSkill' && body.digest === 'a'.repeat(64)) return { status: 409, body: { error: 'skill-changed' } };
      if (action === 'setSkill') { skills = skills.map(s => (s.name === body.name ? { ...s, on: body.on, changed: false } : s)); return { status: 200, body: { skills } }; }
      if (action === 'agents') return { status: 200, body: { agents: [{ id: 'claude', name: 'Claude', modes: [] }] } };
      if (action === 'newChatDefaults') return { status: 200, body: {} };
      if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: 8 } };
      if (action === 'events' && body.only) return { status: 200, body: { events: HISTORY.filter(e => body.only.includes(e.conversation)), cursor: 8 } };
      // drop: another window deletes the project, and the next events answer says the projects changed.
      if (action === 'events' && !body.only) return new Promise(r => { window.drop = () => { window.dropped = true; r({ status: 200, body: { events: [], cursor: 8, projects: 99 } }); }; });
      return new Promise(() => {});
    }, pickFolder: async (kind) => { window.calls.push(['pick', { kind }]); return window.picks.shift(); } };
    window.picks = [undefined, null, 'tools/tidy']; // Cancel, refused by the window's folder rules, a folder in the workspace
  }, { project, LIST, HISTORY });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  await page.getByRole('textbox', { name: 'Message composer' }).waitFor({ timeout: 15000 });
  await page.getByTitle("Open this project's page").click();
  const pj = page.locator('[data-slot="project-skills"]');
  const sent = (a) => page.evaluate((a) => window.calls.filter(([x]) => x === a).map(([, { op, ...b }]) => b), a);
  await pj.locator('[data-slot="project-skill"]').first().waitFor({ timeout: 15000 });
  assert.match(await pj.getByRole('heading', { name: /Skills/ }).textContent(), /1 of 2 on/);
  assert.match(await pj.locator('[data-slot="project-skill"]').nth(1).innerText(), /Changed/);
  // A changed skill: the dialog names the file that changed, and offers Switch on again.
  await pj.locator('[data-slot="project-skill"]').nth(1).click();
  const dialog = page.getByRole('dialog');
  await dialog.locator('[data-slot="skill-files"]').waitFor();
  assert.equal((await dialog.locator('[data-slot="skill-files"]').innerText()).trim(), 'Files: SKILL.md, rules.txt (changed)');
  await dialog.getByRole('button', { name: 'Switch on again' }).waitFor();
  const png = await page.screenshot();
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT project-skills ' + png.toString('base64'));
  await fadesWhole(page, 'skill-window', () => page.keyboard.press('Escape'));
  // deploy: read, then switched on with the digest shown; a change in between is refused, read again, then on.
  await pj.locator('[data-slot="project-skill"]').first().click();
  await dialog.getByText('Run scripts/ship.sh.').waitFor();
  await dialog.getByRole('button', { name: 'Switch on', exact: true }).click();
  await page.getByText('Not switched on: deploy: its files changed while it was open; read it again.').waitFor();
  await page.waitForFunction(() => window.calls.filter(([a, b]) => a === 'skillText' && b.name === 'deploy').length === 2);
  // That note stays with deploy: another skill's dialog opens without it, and deploy's opens clean too.
  await page.keyboard.press('Escape');
  await pj.locator('[data-slot="project-skill"]').nth(1).click();
  await dialog.getByText('No tabs.').waitFor();
  assert.equal(await page.getByText(/Not switched/).count(), 0, 'a note does not follow into another skill');
  await page.keyboard.press('Escape');
  await pj.locator('[data-slot="project-skill"]').first().click();
  await dialog.getByText('Run scripts/ship.sh.').waitFor();
  await dialog.getByRole('button', { name: 'Switch on', exact: true }).click();
  await page.waitForFunction(() => !document.querySelector('[role="dialog"]'));
  assert.deepEqual((await sent('setSkill')).map(b => [b.name, b.on, b.digest[0]]), [['deploy', true, 'a'], ['deploy', true, 'b']]);
  assert.match(await pj.getByRole('heading', { name: /Skills/ }).textContent(), /2 of 2 on/);
  assert.equal(await pj.getByText(/Not switched/).count(), 0, 'a good switch clears the note');
  // Settings, Skills: every project's skills first (id null), one project's from the picker.
  await page.getByRole('button', { name: 'Settings', exact: true }).first().click();
  const win = page.locator('[data-slot="settings-window"]'), list = win.locator('[data-slot="project-skills"]');
  await win.getByRole('button', { name: 'Skills', exact: true }).click();
  await list.locator('[data-slot="project-skill"]').first().waitFor();
  assert.equal((await sent('skills')).at(-1).id, null, 'Settings lists the skills for all projects first');
  // Browse: Cancel adds nothing; a refused folder says so and names the way round; a good one is added and shown to read.
  const browse = list.getByRole('button', { name: 'Browse…' });
  await browse.click();
  await page.waitForFunction(() => window.picks.length === 2);
  assert.equal(await list.getByRole('status').count(), 0, 'Cancel says nothing');
  await browse.click();
  await list.getByText("Type the folder's full path instead.").waitFor();
  assert.deepEqual(await sent('addSkill'), []);
  for (const look of process.env.GITHUB_ACTIONS ? [] : ['light', 'dark']) {
    await page.evaluate((d) => document.documentElement.classList.toggle('dark', d), look === 'dark');
    await page.waitForTimeout(400);
    console.log(`P9_SHOT settings-skills-${look} ` + (await page.screenshot()).toString('base64'));
  }
  await win.getByRole('button', { name: 'Skills for' }).click();
  await page.getByRole('menuitemradio', { name: project.name }).click();
  await page.waitForFunction(() => window.calls.filter(([a]) => a === 'skills').at(-1)[1].id === 'p1');
  await browse.click();
  await page.getByRole('dialog', { name: 'tidy' }).getByRole('button', { name: 'Switch on', exact: true }).waitFor();
  assert.deepEqual(await sent('addSkill'), [{ id: 'p1', folder: 'tools/tidy' }]);
  assert.deepEqual(await sent('pick'), [{ kind: 'skill' }, { kind: 'skill' }, { kind: 'skill' }]);
  await page.keyboard.press('Escape');
  await list.locator('[data-slot="project-skill"]').nth(2).waitFor();
  // The picked project is deleted in another window: the page goes back to All projects, not to the project's raw id.
  await page.evaluate(() => window.drop());
  await win.getByRole('button', { name: 'Skills for' }).getByText('All projects', { exact: true }).waitFor();
  await page.waitForFunction(() => window.calls.filter(([a]) => a === 'skills').at(-1)[1].id === null);
  assert.deepEqual(errors, []);
});

test('/next: the project page lists its sprints with each one\'s state, and one not started opens its Setup here', { timeout: 60000 }, async (t) => {
  const { server, browser } = await openDist(t);
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  const at = Date.UTC(2026, 11, 3, 12);
  const project = { id: 'p1', name: 'P9 · Event Horizon', about: 'The app itself', archived: false, work: { kind: 'folder', folder: '/work/app' }, found: true, agentFiles: [], instructions: 'one', files: [],
    sprint: { source: '', setup: '' }, sprints: [{ lead: 's-prep', title: 'Docs prep', prep: true, files: [] }, { lead: 's-run', title: 'Phase 9', prep: false, started: { at } }, { lead: 's-pause', title: 'Phone pass', prep: false, paused: true, started: { at } }, { lead: 's-done', title: 'Phase 8', prep: false, started: { at }, closed: { at } }] };
  await page.addInitScript(({ project, LIST, HISTORY }) => {
    window.calls = [];
    if (localStorage.getItem('t-no-sprints')) project.sprints = [];
    window.p9 = { chat: async (action, body) => {
      window.calls.push([action, body]);
      if (action === 'list') return { status: 200, body: { conversations: LIST, lists: {} } };
      if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: project.name, folder: '/w' }] } };
      if (action === 'project') return { status: 200, body: { project } };
      if (action === 'updateProject' && body.instructions === 'too long') return { status: 400, body: { error: 'project-test-refusal' } };
      if (action === 'updateProject' && window.holdInstr) { window.holdInstr = false; await new Promise(r => { window.releaseInstr = r; }); }
      if (action === 'updateProject') { const { id, ...rest } = body; Object.assign(project, rest); return { status: 200, body: { project: { ...project } } }; }
      if (action === 'sprintSettings') { if (!/^https:/.test(body.source) && body.source) return { status: 400, body: { error: 'source-refused' } }; project.sprint = { source: body.source, setup: body.setup }; return { status: 200, body: { project: { ...project } } }; }
      if (action === 'newSprint' && body.title === 'Refuse me') return { status: 400, body: { error: 'sprint-test-refusal' } };
      if (action === 'newSprint') { project.sprints.unshift({ lead: 's-new', title: body.title, prep: true, files: [] }); return { status: 201, body: { sprint: 's-new', folder: '/sprints/s-new', files: [] } }; }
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
  // Clone from and Setup command, for every sprint, save together (desktop only); a refused address says why and keeps what was typed.
  const sset = pj.locator('[data-slot="project-sprint-settings"]');
  await sset.getByRole('textbox', { name: 'Clone from' }).fill('ftp://host/a.git');
  await sset.getByRole('button', { name: 'Save' }).click();
  await sset.getByText('P9 clones only from an https:// or ssh:// address', { exact: false }).waitFor(); // beside Save, not in the header scrolled away
  assert.equal(await sset.getByRole('textbox', { name: 'Clone from' }).inputValue(), 'ftp://host/a.git', 'kept to fix');
  await sset.getByRole('textbox', { name: 'Clone from' }).fill('https://example.com/a.git');
  await sset.getByRole('textbox', { name: 'Setup command' }).fill('pnpm install');
  await sset.getByRole('textbox', { name: 'Setup command' }).press('Enter'); // Enter saves, as the old page
  await sset.getByText('Saved', { exact: true }).waitFor();
  assert.deepEqual(await page.evaluate(() => window.calls.filter(([a]) => a === 'sprintSettings').map(([, { op, ...b }]) => b)),
    [{ id: 'p1', source: 'ftp://host/a.git', setup: '' }, { id: 'p1', source: 'https://example.com/a.git', setup: 'pnpm install' }]);
  // A refused instructions save keeps the box, its text and the page: the sprint's Setup does not open over it.
  await pj.getByRole('button', { name: 'Edit' }).click();
  await pj.getByRole('textbox', { name: 'Instructions' }).fill('too long');
  await row.first().click();
  await pj.getByRole('status').getByText('Not saved: project-test-refusal.').waitFor();
  assert.equal(await pj.getByRole('textbox', { name: 'Instructions' }).inputValue(), 'too long', 'the text stays to fix');
  assert.equal(await page.locator('[data-slot="sprint-setup"]').count(), 0, 'no Setup over a refused save');
  await pj.getByRole('textbox', { name: 'Instructions' }).fill('one');
  await pj.locator('button[type="button"]', { hasText: /^Save$/ }).click();
  await pj.getByRole('textbox', { name: 'Instructions' }).waitFor({ state: 'detached' });
  await page.evaluate(() => { window.calls.length = 0; });
  // A row not started opens its Sprint Setup in the project page's place, with no restart; instructions typed a moment
  // ago are still sent, once.
  await pj.getByRole('button', { name: 'Edit' }).click();
  await pj.getByRole('textbox', { name: 'Instructions' }).fill('one, then two');
  await row.first().click();
  await page.locator('[data-slot="sprint-setup"]').waitFor();
  await page.waitForFunction(() => window.calls.some(([a]) => a === 'updateProject'));
  assert.deepEqual(await page.evaluate(() => window.calls.filter(([a]) => a === 'updateProject').map(([, b]) => b.instructions)), ['one, then two'], 'saved on leaving, once');
  // Text typed while that save is out is no refusal: Setup still opens once it is answered, and the newer text is saved too.
  await page.locator('[data-slot="sidebar-thread"]').first().click();
  await page.locator('[data-slot="sprint-setup"]').waitFor({ state: 'detached' });
  await page.getByTitle("Open this project's page").click();
  await pj.getByRole('button', { name: 'Edit' }).click();
  await page.evaluate(() => { window.calls.length = 0; window.holdInstr = true; });
  await pj.getByRole('textbox', { name: 'Instructions' }).fill('held');
  await row.first().click();
  await page.waitForFunction(() => typeof window.releaseInstr === 'function');
  await pj.getByRole('textbox', { name: 'Instructions' }).fill('held, and more');
  await page.evaluate(() => window.releaseInstr());
  await page.locator('[data-slot="sprint-setup"]').waitFor({ timeout: 8000 });
  await page.waitForFunction(() => window.calls.filter(([a]) => a === 'updateProject').length === 2);
  assert.deepEqual(await page.evaluate(() => window.calls.filter(([a]) => a === 'updateProject').map(([, b]) => b.instructions)), ['held', 'held, and more'], 'both sent, in order');
  // New sprint, in a project with none yet: the section is there with the hint, and makes the first. No title, no sprint;
  // a refusal says why inside the dialog and keeps the title; then its Setup opens here.
  await page.evaluate(() => localStorage.setItem('t-no-sprints', '1'));
  await page.reload();
  await page.getByRole('textbox', { name: 'Message composer' }).waitFor({ timeout: 15000 });
  await page.getByTitle("Open this project's page").click();
  await pj.getByText('No sprint yet.', { exact: false }).waitFor();
  assert.equal(await row.count(), 0);
  await pj.getByRole('button', { name: 'New sprint' }).click();
  const dlg = page.locator('[data-slot="new-sprint"]');
  assert.equal(await dlg.getByRole('button', { name: 'Make it' }).isDisabled(), true, 'no title, no sprint');
  await dlg.getByRole('textbox', { name: 'Sprint title' }).fill('Refuse me');
  await dlg.getByRole('button', { name: 'Make it' }).click();
  await dlg.getByRole('alert').getByText('sprint-test-refusal', { exact: false }).waitFor();
  assert.equal(await dlg.getByRole('textbox', { name: 'Sprint title' }).inputValue(), 'Refuse me', 'kept to fix');
  await dlg.getByRole('textbox', { name: 'Sprint title' }).fill('  Phase 10 ');
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT new-sprint ' + (await page.screenshot()).toString('base64'));
  await dlg.getByRole('button', { name: 'Make it' }).click();
  await page.locator('[data-slot="sprint-setup"]').waitFor();
  assert.deepEqual(await page.evaluate(() => window.calls.filter(([a]) => a === 'newSprint').map(([, { op, ...b }]) => b)), [{ id: 'p1', title: 'Refuse me' }, { id: 'p1', title: 'Phase 10' }]);
  assert.deepEqual(errors, []);
});

test('/next: a started sprint opens its Sprint page here: rings, chats, plan by phase, your item and Close; a closed one its record and the folder yes', { timeout: 60000 }, async (t) => {
  const { server, browser } = await openDist(t);
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await page.clock.install(); // moved on below, instead of waiting out the page's 5 s reads
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  const at = Date.UTC(2026, 11, 3, 12);
  const project = { id: 'p1', name: 'P9 · Event Horizon', about: 'The app itself', archived: false, work: { kind: 'folder', folder: '/work/app' }, found: true, agentFiles: [], instructions: 'one', files: [],
    sprints: [{ lead: 's-prep', title: 'Docs prep', prep: true, files: [] }, { lead: 's-run', title: 'Phase 9', prep: false, started: { at, by: 'owner', plan: 'f'.repeat(64), scripts: [{ name: 'lint', command: 'pnpm lint', point: 'before-merge', blocking: true }] }, files: [{ name: 'sprint.md', text: '# Phase 9\n', hash: 'p1' }, { name: 'hooks.json', text: JSON.stringify({ scripts: [{ name: 'lint', command: 'pnpm lint', point: 'before-merge', blocking: true }, { name: 'fmt', command: 'pnpm fmt', point: 'after-merge', blocking: false }] }), hash: 'k1' }, { name: 'roles.json', text: JSON.stringify({ roles: [{ key: 'lead' }, { key: 'builder', provider: 'codex' }] }), hash: 'r1' }] },
      { lead: 's-done', title: 'Phase 8', prep: false, started: { at }, closed: { at }, files: [{ name: 'sprint.md', text: '# Phase 8\n', hash: 'p2' }] }] };
  const items = [
    { id: 'A1', text: 'A1: rings', role: 'builder', ticked: true, phase: 0, review: { state: 'passed', merged: true } },
    { id: 'A2', text: 'A2: chats', role: 'builder', ticked: true, phase: 0, review: { state: 'fix', fixes: 2 } },
    { id: 'B1', text: 'B1: plan', role: 'reviewer', ticked: true, phase: 1, review: null },
    { id: 'O1', text: 'O1: look at the ring', role: 'owner', ticked: false, phase: 0, review: null }];
  const worker = (chat, key, model, state, more) => ({ chat, key, title: key, model, effort: 'medium', context: { used: 50000, size: 200000 }, work: { done: 1, total: 2, next: 'A2' }, task: { item: 'A2: chats' }, state, verdict: null, ...more });
  const run = { sprint: { id: 's-run', title: 'Phase 9' }, closed: null, paused: true, done: { merged: 1, ticked: 2, total: 3 }, running_ms: 3725000, items, phase_now: 0,
    owner: { total: 1, done: 0, items: [{ id: 'O1', text: 'O1: look at the ring', done: false }] },
    phases: [{ title: 'Phase 1: rings', total: 2, merged: 1, text: 'Rings and chats first.' }, { title: 'Phase 2: plan', total: 1, merged: 0 }],
    workers: [worker('A', 'builder', 'model-a', 'working', { verdict: { result: 'fix' } }), worker('B', 'reviewer', 'model-b', 'idle', { work: { done: 0, total: 1, next: 'B1' }, task: null })],
    scripts: { running: 2, waiting: 1 }, prs_per_hour: 1.5, spent: { costUsd: 3 }, budget: 10 };
  const done = { ...run, sprint: { id: 's-done', title: 'Phase 8' }, closed: { at, by: 'owner' }, running_ms: 7200000, workers: [], owner: { total: 1, done: 1, items: [{ id: 'O1', text: 'O1: look at the ring', done: true }] },
    copy: { applied: false, source: '/work/app', changes: [{ path: 'src/ring.ts', status: 'M' }, { path: 'src/new.ts', status: 'A' }, { path: 'src/old.ts', status: 'D' }], left: [], shown: 'd1', unnamed: 1 } };
  await page.addInitScript(({ project, LIST, HISTORY, run, done }) => {
    window.calls = [];
    const status = window.sprintStatus = { 's-run': run, 's-done': done };
    window.p9 = {       mission: async (action, body) => {
        window.calls.push([action, body]);
        return new Promise(() => {});
      },
      chat: async (action, body) => {
        window.calls.push([action, body]);
        if (action === 'list') return { status: 200, body: { conversations: LIST, lists: {} } };
        if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: project.name, folder: '/w' }] } };
        if (action === 'project') return { status: 200, body: { project } };
        if (action === 'sprintStatus') return { status: 200, body: status[body.sprint] };
        if (action === 'ownerDone') { const s = status[body.sprint]; status[body.sprint] = { ...s, owner: { total: 1, done: 1, items: [{ ...s.owner.items[0], done: true }] } }; return { status: 200, body: {} }; }
        if (action === 'closeSprint' && !window.closeOk) return { status: 409, body: { error: 'sprint-busy' } };
        if (action === 'closeSprint') { status['s-run'] = { ...status['s-run'], closed: { at: Date.now(), by: 'owner' } }; return { status: 200, body: {} }; }
        // The folder changed after the page showed its change: refused, and the next read shows the new one.
        if (action === 'sprintApply' && body.shown === 'd1') { status['s-done'] = { ...done, copy: { ...done.copy, changes: [...done.copy.changes, { path: 'src/late.ts', status: 'A' }], shown: 'd2' } }; return { status: 409, body: { refused: 'Your folder changed since this was shown.' } }; }
        if (action === 'sprintApply') { status['s-done'] = { ...done, copy: { applied: true, lines: [], written: ['src/ring.ts', 'src/new.ts'], rolledBack: [], left: [] } }; return { status: 200, body: {} }; }
        if (action === 'cleanSprint') return { status: 200, body: { removed: [], kept: [] } };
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
  assert.doesNotMatch(await pj.innerText(), /sprint\.md|roles\.json|# Phase/, "the project page lists none of a sprint's files");
  await row.nth(1).click();
  await sp.locator('[data-slot="sprint-done"]').waitFor();
  assert.equal(await pj.count(), 0, 'the Sprint page takes the project page\'s place');
  // Its Pause or Resume and merge switch come from the status answer alone: the page does not read the whole project.
  assert.equal(await sp.locator('[data-slot="sprint-pause"]').textContent(), 'Resume sprint', 'paused, as the status says');
  assert.equal(await page.evaluate(() => window.calls.filter(([a]) => a === 'project').length), projectReads);
  assert.equal(await sp.getByRole('heading', { level: 1 }).textContent(), 'Sprint View: Phase 9');
  assert.equal(await sp.locator('[data-slot="sprint-done"]').textContent(), '1 of 3 items merged');
  assert.equal(await sp.getByRole('img', { name: '1 of 3 items merged' }).count(), 1, 'the big ring');
  assert.equal(await sp.locator('[data-slot="sprint-phase"]').textContent(), '1 of 2 steps in Phase 1: rings, 0 of 2 phases');
  assert.deepEqual(await text(sp.locator('dt')), ['Running', 'Ticked in the plan', 'Chats', 'Scripts', 'PRs an hour', 'Used']);
  const fs = await text(sp.locator('[data-fact]'));
  assert.deepEqual(fs.slice(0, 5), ['1 h 2 min', '2 of 3', '2', '2 running, 1 waiting for you', '1.5']);
  assert.equal(fs[5], '0 in · 0 out · 0 cached · $3.00 of $10 budget (30%)');
  // Each chat: its ring, its key, model · effort · context, what it is on, and the old view's state word; Claude and Codex alike.
  assert.deepEqual(await text(sp.locator('[data-slot="sprint-chat"]')),
    ['1/2 builder model-a · medium · context 25% A2: chats Fix asked', '0/1 reviewer model-b · medium · context 25% Next: B1 Idle']);
  // The plan, grouped by phase, without the owner's line; each item with its role and its review.
  assert.deepEqual(await text(sp.locator('[data-slot="sprint-phase-items"] h4')), ['Phase 1: rings', 'Phase 2: plan']);
  assert.deepEqual(await text(sp.locator('[data-slot="sprint-item"]')),
    ['☑ A1: rings builder Passed', '☑ A2: chats builder Fix asked · 2 fixes', '☑ B1: plan reviewer Ticked, not reviewed']);
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT sprint-page ' + (await page.screenshot({ fullPage: true })).toString('base64'));
  // The plan changes in P9: the page follows on its next read, with no click.
  await page.evaluate(() => { const r = window.sprintStatus['s-run']; window.sprintStatus['s-run'] = { ...r, done: { ...r.done, merged: 2 } } });
  await jump(page, 5000); // the page's next read
  await sp.locator('[data-slot="sprint-done"]').filter({ hasText: '2 of 3 items merged' }).waitFor({ timeout: 8000 });
  // Your item: Close sends ownerDone and the page reads it closed.
  await sp.locator('[data-slot="owner-item"]').getByRole('button', { name: 'Close' }).click();
  await sp.locator('[data-slot="owner-item"][data-owner="closed"]').waitFor();
  assert.deepEqual(await sent('ownerDone'), [{ sprint: 's-run', item: 'O1' }]);
  // Close sprint asks first; Cancel sends nothing, the yes sends closeSprint and a refusal is said beside the button.
  await sp.getByRole('button', { name: 'Close sprint' }).click();
  const ask = page.getByRole('dialog', { name: 'Close this sprint?' });
  assert.equal(await ask.getByText(/^Every chat of this sprint is stopped/).textContent(), "Every chat of this sprint is stopped, its record is kept and its scripts are turned off. Worker folders with nothing unsaved whose work is merged are removed; the rest and the sprint's files stay. A closed sprint is not started again.");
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
  assert.equal(await su.locator('[data-slot="sprint-start"]').textContent(), 'Start again');
  // Start's record: who pressed it and the plan it approved, its full hash on hover.
  const rec = su.locator('[data-slot="sprint-started"]');
  assert.match(await rec.textContent(), /^Started .+ by you: your approval of its plan, sha256 ffffffffffff\.$/);
  assert.equal(await rec.getAttribute('title'), 'f'.repeat(64));
  // What Start approved, and the hooks.json changed since, waiting for Start again.
  assert.match(await su.innerText(), /Scripts you approved at Start\. P9 runs these as you, outside every agent's mode, and only these:\s*lint \(before-merge, blocking\): pnpm lint\s*hooks\.json has changed since\. Not run until you press Start again, which approves these scripts\. P9 will run them as you, outside every agent's mode:\s*lint \(before-merge, blocking\): pnpm lint\s*fmt \(after-merge\): pnpm fmt/);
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
  assert.deepEqual(await text(sp.locator('[aria-label="Your folder"] code')), ['changed src/ring.ts', 'added src/new.ts', 'removed src/old.ts']);
  assert.match(await sp.innerText(), /The copy's main line has 1 commit since the sprint started that no review names: P9 cannot tie it to an item, so the count above leaves it out\./);
  // Clean up on a closed sprint with nothing left to clean.
  await sp.getByRole('button', { name: 'Clean up worker folders' }).click();
  await sp.locator('[data-slot="sprint-cleaned"]').filter({ hasText: 'No worker folders to clean up.' }).waitFor();
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT sprint-closed ' + (await page.screenshot({ fullPage: true })).toString('base64'));
  // A closed sprint's files open read only, with no Start and no roles to change.
  await sp.getByRole('button', { name: 'Files', exact: true }).click();
  await su.locator('[data-slot="sprint-file"][data-name="sprint.md"]').click();
  const box = page.locator('[data-slot="file-editor"] [data-slot="file-text"]');
  await box.waitFor();
  assert.deepEqual([await fileText(page), await fileReadOnly(page)], ['# Phase 8\n', true]);
  assert.deepEqual([await su.locator('[data-slot="sprint-start"]').count(), await su.locator('[data-slot="sprint-role"]').count()], [0, 0]);
  await page.keyboard.press('Escape');
  await su.getByRole('button', { name: 'Sprint View' }).click();
  await sp.locator('[data-slot="copy-ask"]').waitFor();
  await sp.getByRole('button', { name: 'Yes, save to my folder' }).click();
  await sp.locator('[data-slot="sprint-said"]').filter({ hasText: 'Not saved: Your folder changed since this was shown.' }).waitFor();
  assert.deepEqual((await text(sp.locator('[aria-label="Your folder"] code'))).at(-1), 'added src/late.ts', 'the change as it is now');
  await sp.getByRole('button', { name: 'Yes, save to my folder' }).click();
  await sp.locator('[data-copy="applied"]').waitFor();
  assert.deepEqual(await sent('sprintApply'), [{ id: 's-done', shown: 'd1' }, { id: 's-done', shown: 'd2' }]);
  assert.deepEqual(await text(sp.locator('[aria-label="Your folder"] code')), ['src/ring.ts', 'src/new.ts']);
  // The folder box's other answers, each read fresh (a closed sprint is read once each time its page opens).
  const folder = sp.locator('[aria-label="Your folder"]');
  const reopen = async (copy) => {
    await page.evaluate((copy) => { window.sprintStatus['s-done'] = { ...window.sprintStatus['s-done'], copy }; }, copy);
    await sp.getByRole('button', { name: 'P9 · Event Horizon' }).click();
    await row.nth(2).click();
    await sp.locator('[data-slot="sprint-closed"]').waitFor();
    await folder.waitFor();
    // Text nodes joined by a space (innerText would give the headings' CSS upper case).
    return folder.evaluate((e) => { const w = document.createTreeWalker(e, NodeFilter.SHOW_TEXT), out = []; while (w.nextNode()) out.push(w.currentNode.textContent.trim()); return out.filter(Boolean).join(' '); });
  };
  // Refused: why, and no files or Save; two unnamed commits are "them".
  let got = await reopen({ applied: false, refused: 'its copy is gone', unnamed: 2 });
  assert.equal(await folder.getAttribute('data-copy'), 'refused');
  assert.match(got, /This sprint's change is not in your folder, and P9 cannot show it: its copy is gone ?\./);
  assert.match(got, /has 2 commits since the sprint started that no review names: P9 cannot tie them to an item/);
  assert.equal(await folder.locator('code').count(), 0);
  // Still being written: its lines, and no Written list yet.
  got = await reopen({ applied: true, pending: true, lines: ['Writing your folder: 1 of 2 files.'], written: ['src/ring.ts'], rolledBack: [], left: [] });
  assert.match(got, /Writing your folder: 1 of 2 files\./);
  assert.doesNotMatch(got, /Written/);
  assert.doesNotMatch(got, /no review names/, 'no unnamed commits, no line');
  // Done with some rolled back and some left: each list under its heading.
  got = await reopen({ applied: true, lines: [], written: ['src/ring.ts'], rolledBack: ['src/new.ts'], left: [{ path: 'src/old.ts', reason: 'changed meanwhile' }] });
  assert.match(got, /Written src\/ring\.ts Rolled back src\/new\.ts Left or failed src\/old\.ts: changed meanwhile/);
  // Nothing to copy, only files it could not take: no Save button.
  got = await reopen({ applied: false, source: '/work/app', changes: [], left: [{ path: 'big.bin', reason: 'too large' }], shown: 'd3', unnamed: 0 });
  assert.match(got, /Not copied from your folder big\.bin: too large/);
  assert.equal(await sp.getByRole('button', { name: 'Yes, save to my folder' }).count(), 0);
  // A chat row opens that chat.
  await sp.getByRole('button', { name: 'P9 · Event Horizon' }).click();
  await row.nth(1).click();
  await sp.locator('[data-slot="sprint-chat"]').nth(1).click();
  await page.waitForFunction(() => !document.querySelector('[data-slot="sprint-page"]'));
  // A close P9 takes turns the open page into the closed sprint's, in place.
  await page.getByTitle("Open this project's page").click();
  await row.nth(1).click();
  await sp.locator('[data-slot="sprint-done"]').waitFor();
  await page.evaluate(() => { window.closeOk = true });
  await sp.getByRole('button', { name: 'Close sprint' }).click();
  await ask.getByRole('button', { name: 'Close sprint' }).click();
  await sp.getByRole('heading', { level: 1, name: 'Closed sprint: Phase 9' }).waitFor();
  assert.equal(await sp.getByRole('button', { name: 'Close sprint' }).count(), 0);
  assert.deepEqual(errors, []);
});

test('/next: on the Sprint page each chat has its Details, its Do presses and Model or effort, and Clean up worker folders works, all here', { timeout: 60000 }, async (t) => {
  const { server, browser } = await openDist(t);
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await page.clock.install(); // moved on below, instead of waiting out the page's 5 s reads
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
    worker('D', 'tester', 'codex', null, 'idle', { effort: null, work: null, look: { git: null, notes: { file: 'notes/tester.md', tail: [] }, reply: null } })];
  const run = { sprint: { id: 's-run', title: 'Phase 9' }, closed: null, paused: false, done: { merged: 1, ticked: 2, total: 3 }, running_ms: 3725000, items, phases: [], owner: null, workers, scripts: { running: 0, waiting: 0 } };
  const done = { ...run, sprint: { id: 's-done', title: 'Phase 8' }, closed: { at, by: 'owner' }, workers: [workers[0]] };
  const lists = { codex: { state: 'ok', at: 1, model: { options: [{ value: 'model-a', name: 'Model A' }, { value: 'model-c', name: 'Model C' }] }, pickers: [{ id: 'reasoning_effort', name: 'Effort', category: 'thought_level', options: [{ value: 'medium', name: 'Medium' }, { value: 'high', name: 'High' }] }] },
    claude: { state: 'ok', at: 1, model: { options: [{ value: 'model-b', name: 'Model B' }] }, pickers: [{ id: 'effort', name: 'Effort', category: 'thought_level', options: [{ value: 'low', name: 'Low' }, { value: 'max', name: 'Max' }] }] } };
  await page.addInitScript(({ project, LIST, HISTORY, run, done, lists }) => {
    window.calls = [];
    const status = { 's-run': run, 's-done': done };
    window.p9 = {       mission: async () => new Promise(() => {}),
      chat: async (action, body) => {
        window.calls.push([action, body]);
        if (action === 'list') return { status: 200, body: { conversations: LIST, lists } };
        if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: project.name, folder: '/w' }] } };
        if (action === 'project') return { status: 200, body: { project } };
        if (action === 'sprintStatus') return { status: 200, body: status[body.sprint] };
        if (action === 'prompt' && window.holdPrompt) { window.holdPrompt = false; return new Promise(r => { window.release = (answer) => { window.release = undefined; r(answer ?? { status: 202, body: { held: true } }); }; }); }
        if (action === 'prompt') return { status: 202, body: body.when === 'steer' ? { steered: true } : { held: true } };
        if (action === 'cancel') return { status: 200, body: {} };
        if (action === 'note') return { status: 200, body: {} };
        if (action === 'cleanSprint' && window.cleanFails) throw new Error('no answer');
        if (action === 'cleanSprint' && window.cleanBusy) { window.cleanBusy = false; return { status: 409, body: { detail: 'Its lead is working' } }; }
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
  // No notes file, an empty one, and no reply yet each say so.
  for (const [id, notes] of [['C', 'No notes file.'], ['D', 'The notes file is empty.']]) {
    await chat(id).locator('[data-slot="sprint-details"]').click();
    const l = chat(id).locator('[data-slot="sprint-look"]');
    await l.getByText(notes, { exact: true }).waitFor();
    await l.getByText('No reply yet.', { exact: true }).waitFor();
    await chat(id).locator('[data-slot="sprint-details"]').click();
  }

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
  // One press at a time: while one is out the box and every press wait; a refusal says why and keeps the text.
  await page.evaluate(() => { window.holdPrompt = true; });
  await box.fill('Try again later');
  await look.locator('[data-act="queue"]').click();
  await page.waitForFunction(() => typeof window.release === 'function');
  assert.equal(await box.isDisabled(), true, 'the box waits');
  for (const b of await look.locator('[data-act]').all()) assert.equal(await b.isDisabled(), true, await b.getAttribute('data-act'));
  await page.evaluate(() => window.release({ status: 409, body: { error: 'turn-running' } }));
  await said.filter({ hasText: 'Not sent: turn-running.' }).waitFor();
  assert.equal(await box.inputValue(), 'Try again later', 'a refusal keeps the text');
  await box.fill('');

  // Model or effort: nothing picked sends nothing; a pick goes as a queued message with the model and the effort.
  await a.locator('[data-slot="sprint-repick-btn"]').click();
  const rp = a.locator('[data-slot="sprint-repick"]'), rsaid = rp.locator('[data-slot="repick-said"]');
  await rp.getByRole('button', { name: 'Send with a message' }).click();
  await rsaid.filter({ hasText: 'Pick another model or effort first.' }).waitFor();
  assert.equal((await sent('prompt')).length, 5);
  await rp.getByRole('button', { name: 'builder model' }).click();
  await page.getByRole('menuitemradio', { name: 'Model C' }).click();
  await rp.getByRole('button', { name: 'builder effort' }).click();
  await page.getByRole('menuitemradio', { name: 'High' }).click();
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT sprint-page-details ' + (await page.screenshot({ fullPage: true })).toString('base64'));
  // While the send is out, the picks and Send are locked and keep what was picked (a pick changed then would be lost by the 202).
  await page.evaluate(() => { window.holdPrompt = true; });
  await rp.getByRole('button', { name: 'Send with a message' }).click();
  await page.waitForFunction(() => typeof window.release === 'function');
  const held = rp.getByRole('button', { name: /^builder (model|effort)$|^Send with a message$/ });
  assert.equal(await held.count(), 3);
  for (const b of await held.all()) assert.equal(await b.isDisabled(), true, await b.getAttribute('aria-label') ?? await b.textContent());
  assert.deepEqual(await rp.locator('[data-value]').evaluateAll(bs => bs.map(b => b.dataset.value)), ['model-c', 'high'], 'the picks stay while the send is out');
  await page.evaluate(() => window.release());
  await rsaid.filter({ hasText: 'Sent: model-c · high from its next turn.' }).waitFor();
  const moved = (await sent('prompt'))[5];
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

  // Clean up worker folders: refused while its lead works, said; then what it removed and what it kept, with why. It says
  // first that a removed folder goes whole, its git-ignored files too.
  assert.equal(await sp.locator('[data-slot="sprint-ignored"]').textContent(), "Clean up removes a finished worker's whole folder, including files git ignores, such as build output or a local .env.");
  await page.evaluate(() => { window.cleanBusy = true });
  await sp.getByRole('button', { name: 'Clean up worker folders' }).click();
  await sp.locator('[data-slot="sprint-cleaned"]').filter({ hasText: 'Not cleaned: Its lead is working' }).waitFor();
  await sp.getByRole('button', { name: 'Clean up worker folders' }).click();
  await sp.locator('[data-slot="sprint-cleaned"]').filter({ hasText: 'Removed: builder. Kept: helper (unsaved, 2 KB).' }).waitFor();
  assert.deepEqual(await sent('cleanSprint'), [{ lead: 's-run' }, { lead: 's-run' }]);
  await sp.locator('[data-slot="sprint-cleaned"]').scrollIntoViewIfNeeded();
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT sprint-page-cleaned ' + (await page.screenshot()).toString('base64'));
  await look.locator('[data-slot="sprint-acts"]').scrollIntoViewIfNeeded();
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT sprint-page-acts ' + (await page.screenshot()).toString('base64'));
  // What is open and typed stays across the 5 s re-read.
  await box.fill('half typed');
  const reads = await page.evaluate(() => window.calls.filter(([x]) => x === 'sprintStatus').length);
  await jump(page, 5000); // the page's next read
  await page.waitForFunction((n) => window.calls.filter(([x]) => x === 'sprintStatus').length > n, reads, { timeout: 8000 });
  assert.equal(await box.inputValue(), 'half typed');
  assert.equal(await box.evaluate(b => b === document.activeElement), true, 'and keeps its focus');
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
  assert.deepEqual(errors, []);
});

test('/next: the project page lists the folder sprints; a review shows the change, No writes nothing, Yes applies exactly what was shown; an applied one its lists', { timeout: 60000 }, async (t) => {
  const { server, browser } = await openDist(t);
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  const at = Date.UTC(2026, 11, 3, 12);
  const project = { id: 'p1', name: 'P9 · Event Horizon', about: 'The app itself', archived: false, work: { kind: 'folder', folder: '/work/notes' }, found: true, agentFiles: [], instructions: 'one', files: [],
    sprints: [{ lead: 'c-wait', title: 'Notes pass', prep: false, started: { at }, closed: { at } }] };
  await page.addInitScript(({ project, LIST, HISTORY }) => {
    window.calls = [];
    let applied = false;
    const record = { 'c-done': { lines: ['2 of 3 files written; 1 left.'], written: ['src/a.ts', 'src/b.ts'], rolledBack: [], left: [{ path: 'big.bin', reason: 'over the size limit' }] } };
    window.p9 = {       mission: async (action, body) => {
        window.calls.push([action, body]);
        return new Promise(() => {});
      },
      chat: async (action, body) => {
        window.calls.push([action, body]);
        if (action === 'sprintCopies' && window.none) return { status: 200, body: { copies: [] } };
        if (action === 'sprintCopies') return { status: 200, body: { copies: [{ id: 'c-wait', source: '/work/notes', applied }, { id: 'c-done', source: '/work/app', applied: true }] } };
        if (action === 'sprintClose') return body.id === 'c-wait' && !applied ? { status: 404, body: { error: 'not-applied' } } : { status: 200, body: record[body.id] ?? { lines: ['All 2 files written.'], written: ['src/x.ts', 'src/y.ts'], rolledBack: [], left: [] } };
        if (action === 'sprintPreview') return { status: 200, body: { changes: [{ path: 'src/x.ts', status: 'M' }, { path: 'src/y.ts', status: 'A' }], left: [{ path: '.env', reason: 'not copied: a secret' }], shown: 'digest-1' } };
        if (action === 'sprintApply') { applied = true; return { status: 200, body: {} }; }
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
  const sent = (a) => page.evaluate((a) => window.calls.filter(([x]) => x === a).map(([, { op, ...rest }]) => rest), a);
  const text = async (loc) => (await loc.allInnerTexts()).map(x => x.replace(/\s+/g, ' ').trim());
  // The list beside the sprint rows: every copy on the project's machine, named by its folder, in the old screen's words.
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
  // No copies on that machine: the list read again on close leaves the page with no Folder sprints section at all.
  await page.evaluate(() => { window.none = true; });
  const asked = (await sent('sprintCopies')).length;
  await page.keyboard.press('Escape');
  await page.waitForFunction((n) => window.calls.filter(([a]) => a === 'sprintCopies').length > n, asked);
  await list.waitFor({ state: 'detached' });
  assert.doesNotMatch(await pj.textContent(), /Folder sprints|No folder sprints/);
  assert.deepEqual(errors, []);
});

test('/next: Sprint Setup opens here for a sprint not started: a role set, its files edited and marked seen, a torn roles.json read again, the merge switch, Start; then Pause and Resume on its page', { timeout: 90000 }, async (t) => {
  const { server, browser } = await openDist(t);
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await page.clock.install(); // moved on below, instead of waiting out the page's 5 s reads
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
    window.calls = []; window.reads = []; window.torn = 0;
    const sp = project.sprints[0], files = () => JSON.parse(JSON.stringify(sp.files));
    // An agent writing a sprint file in P9 meanwhile; torn: the next reads catch roles.json cut short mid-write.
    window.agentWrites = (name, text, by) => { let f = sp.files.find(x => x.name === name); if (!f) sp.files.push(f = { name }); Object.assign(f, { text, hash: 'a' + text.length, ...(by && { unseen: by }) }); };
    window.agentDeletes = (name) => { sp.files = sp.files.filter(x => x.name !== name); };
    window.addRole = (key) => { const f = sp.files.find(x => x.name === 'roles.json'), d = JSON.parse(f.text); d.roles.push({ key }); f.text = JSON.stringify(d); f.hash = 'q' + d.roles.length; };
    window.p9 = { chat: async (action, body) => {
      window.calls.push([action, body]);
      if (action === 'list') return { status: 200, body: { conversations: LIST, lists: {} } };
      if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: project.name, folder: '/w' }] } };
      if (action === 'project') { window.reads.push(Date.now()); const p = JSON.parse(JSON.stringify(project));
        if (window.elsewhere) p.sprints[0].prep = false; // started in another window
        if (window.closedThere) p.sprints[0].closed = { at: Date.now() }; // closed in another window
        if (window.torn > 0) { window.torn--; p.sprints[0].files.find(f => f.name === 'roles.json').text = '{"ro'; }
        return { status: 200, body: { project: p } }; }
      if (action === 'agents') return { status: 200, body: { agents: [{ id: 'claude', name: 'Claude', modes: [{ name: 'default', tier: 1 }] }, { id: 'codex', name: 'Codex', modes: [{ name: 'read-only', tier: 1 }, { name: 'auto', tier: 2 }] }] } };
      if (action === 'newChatDefaults') return { status: 200, body: {} };
      if (action === 'profiles') return { status: 200, body: { profiles: [{ id: 'g5', name: 'GPT five', models: ['big-model', 'small-model'] }] } };
      if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: 8 } };
      if (action === 'events' && body.only) return { status: 200, body: { events: HISTORY.filter(e => body.only.includes(e.conversation)), cursor: 8 } };
      if (action === 'sprintFile') { if (window.hold) await window.hold;
        if (window.leadRace) { window.leadRace = false; const r = sp.files.find(x => x.name === 'roles.json'), d = JSON.parse(r.text); d.roles.find(x => x.key === 'builder').owns = 'what the lead wrote'; window.agentWrites('roles.json', JSON.stringify(d)); }
        let f = sp.files.find(x => x.name === body.name); if ((f?.hash ?? '') !== body.hash) return { status: 409, body: { error: 'sprint-file-changed', files: files() } };
        if (!f) sp.files.push(f = { name: body.name }); f.text = body.text; f.hash = 'h' + window.calls.length; delete f.unseen; window.saved = (window.saved || 0) + 1; return { status: 200, body: { files: files() } }; }
      if (action === 'sprintSeen') { if (window.seenRace) { window.seenRace = false; window.agentWrites(body.name, 'Write all the docs.\n', 'builder'); }
        const f = sp.files.find(x => x.name === body.name); if (f?.hash !== body.hash) return { status: 409, body: { error: 'sprint-file-changed', files: files() } }; delete f.unseen; return { status: 200, body: { files: files() } }; }
      if (action === 'standingMerge') { sp.merge = body.on; return { status: 200, body: {} }; }
      if (action === 'startSprint') { if (window.startHold) await window.startHold; if (window.startAns) { const a = window.startAns; window.startAns = null; return a; } sp.prep = false; sp.started = { at: Date.now(), scripts: JSON.parse(sp.files[2].text).scripts }; return { status: 200, body: { chats: [{ key: 'lead', existing: true }, { key: 'review' }, { key: 'builder' }] } }; }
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
  assert.equal(await su.getByRole('heading', { level: 1 }).textContent(), 'Sprint Setup: Docs prep');
  assert.deepEqual(await su.locator('[data-slot="sprint-role"]').evaluateAll(xs => xs.map(x => x.dataset.role)), ['lead', 'review', 'builder']);
  assert.deepEqual(await Promise.all(['lead', 'review', 'builder'].map(k => su.getByRole('button', { name: 'Remove the role ' + k }).count())), [0, 0, 1], 'lead and review stay, a worker can go');
  assert.match(await su.locator('[data-slot="setup-scripts"]').innerText(), /Start sprint approves this script\.[\s\S]*lint \(before-merge, blocking\): pnpm lint/);
  assert.equal(await su.locator('[data-slot="sprint-start"]').textContent(), 'Start sprint');
  assert.equal(await su.locator('[data-slot="sprint-start"]').getAttribute('title'), startTitle({ prep: true }));
  assert.equal(await su.locator('[data-slot="sprint-pause"]').count(), 0, 'nothing to pause before Start');
  assert.equal(await su.getByRole('button', { name: 'Clean up worker folders' }).count(), 0, 'nothing to clean before Start');
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT sprint-setup ' + (await page.screenshot({ fullPage: true })).toString('base64'));
  // A role: the builder runs Codex in its auto mode; roles.json keeps its other fields and the role its owns.
  await su.getByRole('button', { name: 'builder provider' }).click();
  await page.getByRole('menuitemradio').first().waitFor();
  assert.deepEqual(await page.getByRole('menuitemradio').allInnerTexts(), ['Not set', 'Claude', 'Codex', 'GPT five'], 'the agents, then the saved profiles');
  await page.getByRole('menuitemradio', { name: 'Codex', exact: true }).click();
  await page.waitForFunction(() => window.calls.filter(([a]) => a === 'sprintFile').length === 1);
  await page.getByRole('menu').waitFor({ state: 'detached' });
  await su.getByRole('button', { name: 'builder mode', exact: true }).click();
  await page.getByRole('menuitemradio').first().waitFor();
  assert.deepEqual(await page.getByRole('menuitemradio').allInnerTexts(), ['Not set', 'read-only', 'auto'], "Codex's modes");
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
  assert.deepEqual((await su.locator('[data-slot="sprint-file"][data-name="roles/docs.work.md"]').allInnerTexts()).map(x => x.replace(/\s+/g, ' ').trim()), ['roles/docs.work.md its first message at Start · empty']);
  // A saved profile runs a role on its first model.
  await su.getByRole('button', { name: 'docs provider' }).click();
  await page.getByRole('menuitemradio', { name: 'GPT five', exact: true }).click();
  await page.waitForFunction(() => window.calls.filter(([a]) => a === 'sprintFile').length === 4);
  assert.deepEqual((await rolesSent()).at(-1).roles.at(-1), { key: 'docs', provider: 'profile:g5', model: 'big-model', effort: '' });
  // The lead writes roles.json as a pick goes out: the pick is refused, said, and the rows show the lead's file.
  await page.getByRole('menu').waitFor({ state: 'detached' });
  await page.evaluate(() => { window.leadRace = true });
  await su.getByRole('button', { name: 'docs provider' }).click();
  await page.getByRole('menuitemradio', { name: 'Claude', exact: true }).click();
  await su.locator('[data-slot="setup-said"]').filter({ hasText: 'roles.json changed in P9 meanwhile (the lead or an agent wrote it).' }).waitFor();
  await page.waitForFunction(() => document.querySelector('[aria-label="builder owns"]')?.value === 'what the lead wrote');
  assert.equal((await sent('sprintFile')).length, 5, 'nothing written over the lead');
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
  // Two saves while the first is held: the second goes on the file the first wrote, so both reach it; emptied, Owns goes.
  let was = await page.evaluate(() => window.saved);
  await su.getByRole('textbox', { name: 'docs owns' }).press('Enter');
  await page.waitForFunction((n) => window.saved === n + 1, was);
  await page.evaluate(() => { window.hold = new Promise(r => { window.release = r }) });
  was = await page.evaluate(() => window.saved);
  await su.getByRole('textbox', { name: 'builder owns' }).fill('the window');
  await su.getByRole('textbox', { name: 'builder owns' }).press('Enter');
  await su.getByRole('textbox', { name: 'docs owns' }).fill('');
  await su.getByRole('textbox', { name: 'docs owns' }).press('Enter');
  await page.evaluate(() => { window.hold = null; window.release() });
  await page.waitForFunction((n) => window.saved === n + 2, was);
  const both = (await rolesSent()).at(-1).roles;
  assert.equal(both.find(r => r.key === 'builder').owns, 'the window');
  assert.equal('owns' in both.find(r => r.key === 'docs'), false, 'an emptied Owns is removed');
  // Not set takes the mode out.
  was = await page.evaluate(() => window.saved);
  await su.getByRole('button', { name: 'builder mode', exact: true }).click();
  await page.getByRole('menuitemradio', { name: 'Not set', exact: true }).click();
  await page.waitForFunction((n) => window.saved === n + 1, was);
  assert.equal('mode' in (await rolesSent()).at(-1).roles.find(r => r.key === 'builder'), false);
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
  // At 820 px every role row fits.
  await page.setViewportSize({ width: 820, height: 900 });
  await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
  assert.deepEqual(await su.locator('[data-slot="sprint-role"]').evaluateAll(xs => xs.filter(x => x.scrollWidth > x.clientWidth || x.getBoundingClientRect().right > innerWidth).map(x => x.dataset.role)), []);
  await page.setViewportSize({ width: 1440, height: 900 });
  // The plan, edited in the Files panel's editor and saved with P9's hash check.
  const ed = page.locator('[data-slot="file-editor"]'), box = ed.locator('[data-slot="file-text"]');
  await fileRow('plan.md').click();
  await box.waitFor();
  assert.equal(await fileText(page), '# Plan\n');
  await fillFile(box, '# Plan\nDocs first.\n');
  await box.press('Control+s');
  await ed.getByText('saved', { exact: true }).waitFor();
  assert.deepEqual((await sent('sprintFile')).at(-1), { id: 'p1', lead: 's-prep', name: 'plan.md', text: '# Plan\nDocs first.\n', hash: 'h0' });
  await page.keyboard.press('Escape');
  await ed.waitFor({ state: 'hidden' });
  // rules.md, not written yet: typed and closed unsaved (its row says so); an agent writes it meanwhile, so the save is the
  // editor's changed-in-P9 choice, and Save mine over it goes on the file as it is now.
  await fileRow('rules.md').click();
  await box.waitFor();
  await fillFile(box, 'Small PRs.\n');
  await page.keyboard.press('Escape');
  await ed.waitFor({ state: 'hidden' });
  assert.match((await text(fileRow('rules.md')))[0], / · not saved$/);
  await page.evaluate(() => window.agentWrites('rules.md', 'Theirs.\n'));
  await fileRow('rules.md').click();
  await box.waitFor();
  assert.equal(await fileText(page), 'Small PRs.\n', 'the draft is kept');
  await box.press('Control+s');
  await ed.locator('[data-slot="file-conflict"]').waitFor();
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT sprint-setup-conflict ' + (await page.screenshot()).toString('base64'));
  await ed.getByRole('button', { name: 'Save mine over it' }).click();
  await ed.getByText('saved', { exact: true }).waitFor();
  assert.deepEqual((await sent('sprintFile')).slice(-2).map(b => [b.name, b.hash, b.text]), [['rules.md', '', 'Small PRs.\n'], ['rules.md', 'a8', 'Small PRs.\n']]);
  await page.keyboard.press('Escape');
  await ed.waitFor({ state: 'hidden' });
  // A file deleted in P9 while its text is open: nothing is lost; the save is the changed-in-P9 choice and makes it again.
  await page.evaluate(() => window.agentWrites('notes.md', 'Mine.\n'));
  await jump(page, 5000); // the page's next read
  await fileRow('notes.md').waitFor({ timeout: 8000 });
  await fileRow('notes.md').click();
  await box.waitFor();
  await fillFile(box, 'Mine, longer.\n');
  await page.evaluate(() => window.agentDeletes('notes.md'));
  await box.press('Control+s');
  await ed.locator('[data-slot="file-conflict"]').waitFor();
  assert.equal(await fileText(page), 'Mine, longer.\n');
  await ed.getByRole('button', { name: 'Save mine over it' }).click();
  await ed.getByText('saved', { exact: true }).waitFor();
  assert.deepEqual((await sent('sprintFile')).slice(-2).map(b => [b.name, b.hash, b.text]), [['notes.md', 'a6', 'Mine, longer.\n'], ['notes.md', '', 'Mine, longer.\n']]);
  await page.keyboard.press('Escape');
  await ed.waitFor({ state: 'hidden' });
  // P9's own log opens read only.
  await fileRow('hooks.log').click();
  await box.waitFor();
  assert.ok(await fileReadOnly(page));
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
  // A file written from outside P9's Setup tools is marked so, and stays marked through the reads until Seen.
  await page.evaluate(() => window.agentWrites('roles/docs.rules.md', 'Be brief.\n', "someone outside P9's Setup tools"));
  await jump(page, 5000); // the page's next read
  await mark.filter({ hasText: "Written by someone outside P9's Setup tools" }).waitFor({ timeout: 8000 });
  const r0 = await page.evaluate(() => window.reads.length);
  await jump(page, 5000); // the page's next read
  await page.waitForFunction((n) => window.reads.length > n, r0, { timeout: 8000 });
  assert.deepEqual(await text(mark), ["roles/docs.rules.md Written by someone outside P9's Setup tools · not seen Seen"]);
  await mark.getByRole('button', { name: 'Seen' }).click();
  await mark.waitFor({ state: 'detached' });
  // A roles.json read mid-write keeps the rows as they were and is read again every half second, not at the next 5 s read.
  await page.evaluate(() => { window.sawBad = false; new MutationObserver(() => { if (document.querySelector('[data-slot="roles-bad"]')) window.sawBad = true }).observe(document.body, { childList: true, subtree: true }) });
  const before = await page.evaluate(() => { window.addRole('qa'); window.torn = 2; return window.reads.length });
  await jump(page, 5000); // the page's next read
  await su.locator('[data-slot="sprint-role"][data-role="qa"]').waitFor({ timeout: 8000 });
  const reads = await page.evaluate((n) => window.reads.slice(n), before);
  assert.ok(reads.length >= 3 && reads[2] - reads[0] < 2500, 'two torn reads, then the whole one, half a second apart: ' + reads.map(x => x - reads[0]));
  assert.equal(await page.evaluate(() => window.sawBad), false, 'the rows never said roles.json does not read');
  // The user's own save of a roles.json that does not read is not taken for a torn read: the rows say so at once, and
  // the file opens again as saved. A good save brings the rows back.
  await fileRow('roles.json').click();
  await box.waitFor();
  const rolesText = await fileText(page);
  assert.match(rolesText, /"qa"/);
  await fillFile(box, '{"roles": [');
  await box.press('Control+s');
  await ed.getByText('saved', { exact: true }).waitFor();
  await page.keyboard.press('Escape');
  await ed.waitFor({ state: 'hidden' });
  await su.locator('[data-slot="roles-bad"]').waitFor({ timeout: 1500 });
  const parseWhy = await page.evaluate(() => { try { JSON.parse('{"roles": ['); } catch (e) { return e.message; } });
  assert.match(await su.locator('[data-slot="roles-bad"]').innerText(), new RegExp('^roles\\.json does not read: ' + parseWhy.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\.'), 'says why');
  await fileRow('roles.json').click();
  await box.waitFor();
  assert.equal(await fileText(page), '{"roles": [');
  await fillFile(box, rolesText);
  await box.press('Control+s');
  await ed.getByText('saved', { exact: true }).waitFor();
  await page.keyboard.press('Escape');
  await su.locator('[data-slot="sprint-role"][data-role="qa"]').waitFor({ timeout: 1500 });
  // Closed elsewhere while plan.md has typed text open: the box turns read only and keeps the text; Start and the roles go.
  await fileRow('plan.md').click();
  await box.waitFor();
  const planBefore = await fileText(page);
  await box.press('Control+End'); await box.type('kept');
  let m = await page.evaluate(() => { window.closedThere = true; return window.reads.length });
  await jump(page, 5000); // the page's next read
  await page.waitForFunction((n) => window.reads.length > n, m, { timeout: 8000 });
  await page.locator('[data-slot="file-text"][contenteditable="false"]').waitFor();
  assert.equal(await fileText(page), planBefore + 'kept', 'the typed text stays');
  await page.keyboard.type('more');
  assert.equal(await fileText(page), planBefore + 'kept', 'nothing more can be typed');
  assert.deepEqual([await su.locator('[data-slot="sprint-start"]').count(), await su.locator('[data-slot="sprint-role"]').count()], [0, 0], 'no Start and no roles on a closed sprint');
  m = await page.evaluate(() => { window.closedThere = false; return window.reads.length });
  await jump(page, 5000); // the page's next read
  await page.waitForFunction((n) => window.reads.length > n, m, { timeout: 8000 });
  await page.locator('[data-slot="file-text"][contenteditable="true"]').waitFor();
  await fillFile(box, planBefore);
  await page.keyboard.press('Escape');
  await ed.waitFor({ state: 'hidden' });
  // Started elsewhere while plan.md has typed text open: the editor stays, with the text, and Save still saves it.
  await fileRow('plan.md').click();
  await box.waitFor();
  const planWas = await fileText(page);
  await box.press('Control+End'); await box.type('typed');
  let n = await page.evaluate(() => { window.elsewhere = true; return window.reads.length });
  await jump(page, 5000); // the page's next read
  await page.waitForFunction((n) => window.reads.length > n, n, { timeout: 8000 });
  await page.waitForTimeout(300);
  assert.equal(await fileText(page), planWas + 'typed', 'the editor and its typed text stay');
  assert.equal(await sp.count(), 0, 'the Sprint page waits for the editor');
  assert.equal(await su.locator('[data-slot="sprint-start"]').getAttribute('title'), startTitle({ prep: false }), 'not prep and not started (a chat made a sprint): Start keeps the chat as the lead');
  await box.press('Control+s');
  await ed.getByText('saved', { exact: true }).waitFor();
  assert.equal((await sent('sprintFile')).at(-1).text, planWas + 'typed');
  n = await page.evaluate(() => { window.elsewhere = false; return window.reads.length });
  await jump(page, 5000); // the page's next read
  await page.waitForFunction((n) => window.reads.length > n, n, { timeout: 8000 });
  await page.keyboard.press('Escape');
  await ed.waitFor({ state: 'hidden' });
  // Start refused because hooks.json moved; a held press says Starting… and a second press sends nothing; a press that
  // stopped halfway says what it made.
  const startBtn = su.locator('[data-slot="sprint-start"]'), setupSaid = su.locator('[data-slot="setup-said"]');
  await page.evaluate(() => { window.startAns = { status: 409, body: { error: 'hooks-changed' } } });
  await startBtn.click();
  await setupSaid.filter({ hasText: 'Not started: hooks.json changed before your press went out.' }).waitFor();
  await page.evaluate(() => { window.startHold = new Promise(r => { window.startGo = r }); window.startAns = { status: 500, body: { error: 'chat-failed', chats: [{ key: 'lead' }] } } });
  await startBtn.click();
  await startBtn.filter({ hasText: 'Starting…' }).waitFor();
  assert.equal(await startBtn.isDisabled(), true);
  await startBtn.click({ force: true });
  await page.evaluate(() => { window.startHold = null; window.startGo() });
  await setupSaid.filter({ hasText: 'Not started: chat-failed Made so far: lead.' }).waitFor();
  assert.equal(await startBtn.textContent(), 'Start sprint');
  assert.equal((await sent('startSprint')).length, 2, 'the press while one was out sent nothing');
  // The owner's merge switch, then Start: the press carries the hooks.json it showed, and the Sprint page takes its place.
  assert.equal(await su.locator('[data-slot="sprint-merge"]').getAttribute('title'), MERGE_TITLE, 'what the switch does, on hover');
  await su.locator('[data-slot="sprint-merge"]').getByRole('checkbox').click();
  await page.waitForFunction(() => window.calls.some(([a]) => a === 'standingMerge'));
  assert.deepEqual(await sent('standingMerge'), [{ sprint: 's-prep', on: true }]);
  await su.locator('[data-slot="sprint-start"]').click();
  await sp.locator('[data-slot="sprint-done"]').waitFor();
  assert.deepEqual(await sent('startSprint'), Array(3).fill({ sprint: 's-prep', hooks: 'a'.repeat(64) }));
  await page.getByText('Started: lead (kept), review, builder.').waitFor();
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
  // A chat picked in the side panel leaves the sprint for that chat.
  await page.locator('[data-slot="sidebar-thread"]').first().click();
  await sp.waitFor({ state: 'detached' });
  assert.equal(await pj.count(), 0);
  assert.deepEqual(errors, []);
});

test('/next: Sprint scripts opens from a sprint row: approve a waiting script, Allow asks first, save one to the sprint, run an approved one, show one an agent adds', { timeout: 90000 }, async (t) => {
  const { server, browser } = await openDist(t);
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await page.clock.install(); // moved on below, instead of waiting out the page's 5 s reads
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  const at = Date.UTC(2026, 11, 3, 12), lint = { name: 'lint', command: 'pnpm lint', point: 'before-merge', blocking: true }, fmt = { name: 'fmt', command: 'pnpm fmt', point: 'before-ready' };
  const hooks = (rows) => [{ name: 'hooks.json', text: JSON.stringify({ scripts: rows }) }];
  const project = { id: 'p1', name: 'P9 · Event Horizon', about: 'The app itself', archived: false, work: { kind: 'folder', folder: '/work/app' }, found: true, agentFiles: [], instructions: 'one', files: [],
    sprints: [{ lead: 's-run', title: 'Phase 9', prep: false, started: { at, scripts: [lint] }, files: hooks([lint, fmt]) }, { lead: 's-done', title: 'Phase 8', prep: false, started: { at }, closed: { at }, files: [] },
      { lead: 's-prep', title: 'Phase 10', prep: true, files: hooks([lint]) }] };
  await page.addInitScript(({ project, LIST, HISTORY, lint, fmt }) => {
    window.calls = []; window.libDown = 1; // the window's first read of what stands gets no answer
    const st = { library: [{ name: 'backup', command: '/usr/bin/backup now', point: 'after-close' }, { name: 'tick', command: 'pnpm tick', point: 'every', every: 15 }], allowed: false, additional: [], waiting: [fmt], hash: 'h1' };
    const points = ['before-start', 'before-new-worker', 'before-merge', 'before-close', 'sprint-start', 'before-ready', 'every'];
    window.p9 = { chat: async (action, body) => {
      window.calls.push([action, body]);
      const sp = project.sprints[0], file = () => JSON.parse(sp.files[0].text).scripts;
      if (action === 'list') return { status: 200, body: { conversations: LIST, lists: {} } };
      if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: project.name, folder: '/w' }] } };
      if (action === 'project') return window.down ? { status: 500, body: {} } : { status: 200, body: { project: structuredClone(project) } }; // a fresh copy each read, as over the wire
      if (action === 'scriptLibrary') return window.libDown-- > 0 ? { status: 500, body: {} } : { status: 200, body: structuredClone({ ...st, points, blocking: points.slice(0, 4) }) };
      // P9's own refusals: a bad name, an Every outside 10 to 120 minutes.
      if (action === 'saveScript' && (/\s/.test(body.script.name) || body.script.every < 10 || body.script.every > 120)) return { status: 400, body: { detail: 'every is 10 to 120 minutes, and a name has no spaces' } };
      if (action === 'saveScript' && !body.sprint) { st.library = [...st.library.filter(l => l.name !== body.script.name), body.script]; return { status: 200, body: { library: st.library } }; }
      if (action === 'addScript') { const row = st.library.find(l => l.name === body.name); sp.files[0].text = JSON.stringify({ scripts: [...file(), row] }); st.waiting.push(row); return { status: 200, body: { pending: true } }; }
      if (action === 'removeScript' && body.sprint) { sp.files[0].text = JSON.stringify({ scripts: file().filter(r => r.name !== body.name) }); return { status: 200, body: {} }; }
      if (action === 'removeScript') { st.library = st.library.filter(l => l.name !== body.name); return { status: 200, body: { library: st.library } }; }
      if (action === 'allowScripts') { st.allowed = body.on; return { status: 200, body: {} }; }
      // An agent adds a row between the read and the press: the old hash is refused.
      if (action === 'approveScripts' && window.raceOnce) { window.raceOnce = false; st.waiting.push({ name: 'r2', command: 'pnpm r2', point: 'before-close' }); st.hash = 'h9'; }
      if (action === 'approveScripts' && body.hash !== st.hash) return { status: 409, body: { detail: 'The list changed since you read it' } };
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
    window.agentSaves = (row) => { const sp = project.sprints[0]; sp.files[0].text = JSON.stringify({ scripts: [...JSON.parse(sp.files[0].text).scripts, row] }); (st.allowed ? st.additional : st.waiting).push(row); st.hash = 'h3'; };
    window.dropSprint = () => { project.sprints = project.sprints.slice(1); };
  }, { project, LIST, HISTORY, lint, fmt });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  await page.getByRole('textbox', { name: 'Message composer' }).waitFor({ timeout: 15000 });
  await page.getByTitle("Open this project's page").click();
  const pj = page.locator('[data-slot="project-page"]');
  await pj.locator('[data-slot="project-sprint"]').first().waitFor();
  assert.equal(await pj.getByRole('button', { name: 'Sprint scripts' }).count(), 2, 'a closed sprint has no scripts to change');
  await pj.getByRole('button', { name: 'Sprint scripts' }).first().click();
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
  assert.deepEqual(await rows('library'), ['backup (after-close): /usr/bin/backup now', 'tick (repeats every 15 minutes): pnpm tick']);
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
  await jump(page, 5000); // the page's next read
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
  await jump(page, 5000); // two reads, both failing
  await jump(page, 5000);
  await page.waitForFunction((n) => window.calls.filter(([x]) => x === 'project').length > n + 1, before, { timeout: 15000 });
  assert.deepEqual(await rows('sprint'), ['lint (before-merge, blocking): pnpm lint', 'fmt (before-ready): pnpm fmt', 'smoke (repeats every 30 minutes): pnpm smoke', 'docs (before-close): pnpm docs']);
  await page.evaluate(() => { window.down = false; });
  // Approve on a list that changed since the read: refused, said, and the list as it is now is drawn; Approve all takes both.
  await page.evaluate(() => { window.raceOnce = true; window.agentSaves({ name: 'r1', command: 'pnpm r1', point: 'before-close' }); });
  await jump(page, 5000); // the page's next read
  await dlg.locator('[data-where="waiting"]', { hasText: 'r1' }).waitFor({ timeout: 10000 });
  await dlg.locator('[data-where="waiting"]', { hasText: 'r1' }).getByRole('button', { name: 'Approve' }).click();
  await said.filter({ hasText: 'Not done: The list changed since you read it' }).waitFor();
  assert.deepEqual(await rows('waiting'), ['smoke (repeats every 30 minutes): pnpm smoke', 'r1 (before-close): pnpm r1', 'r2 (before-close): pnpm r2']);
  await dlg.getByRole('button', { name: 'Approve all' }).click();
  await said.filter({ hasText: 'Approved: smoke, r1, r2. They run at their points from now on.' }).waitFor();
  assert.deepEqual((await sent('approveScripts')).at(-1), { sprint: 's-run', hash: 'h9' }, 'all: no names, the hash it read');
  // Allow additional scripts: Turn on after the warning; an agent's row then runs with no Approve. Its name is text, not markup.
  await dlg.getByRole('checkbox', { name: 'Allow additional scripts' }).click();
  assert.equal(await dlg.locator('[data-slot="scripts-warn"] p').textContent(), 'With this on, any script an agent adds to a started sprint runs as you, outside every agent\'s mode, without asking you first. It holds for every sprint until you turn it off.');
  await dlg.getByRole('button', { name: 'Turn on' }).click();
  await said.filter({ hasText: 'Allow additional scripts is on, for every sprint.' }).waitFor();
  await page.evaluate(() => window.agentSaves({ name: '<b>x</b>', command: 'echo <i>', point: 'before-close' }));
  await jump(page, 5000); // the page's next read
  await dlg.locator('[data-where="additional"]', { hasText: '<b>x</b> (before-close): echo <i>' }).waitFor({ timeout: 10000 });
  assert.equal(await dlg.locator('[data-where="waiting"]', { hasText: '<b>x</b>' }).count(), 0, 'on: it runs, nothing to approve');
  assert.equal(await dlg.locator('[data-slot="script-row"] b, [data-slot="script-row"] i').count(), 0);
  // Off is not asked; a row added after waits again.
  await dlg.getByRole('checkbox', { name: 'Allow additional scripts' }).click();
  await said.filter({ hasText: 'Allow additional scripts is off.' }).waitFor();
  assert.equal(await dlg.locator('[data-slot="scripts-warn"]').count(), 0);
  assert.deepEqual(await sent('allowScripts'), [{ on: true }, { on: false }]);
  await page.evaluate(() => window.agentSaves({ name: 'w2', command: 'pnpm w2', point: 'before-close' }));
  await jump(page, 5000); // the page's next read
  await dlg.locator('[data-where="waiting"]', { hasText: 'w2' }).waitFor({ timeout: 10000 });
  // The library: a sprint row saved to it; Edit fills the form, minutes too; an Every outside 10 to 120 is P9's refusal, saved nowhere.
  const footer = said.locator('..');
  await dlg.locator('[data-where="sprint"]', { hasText: 'fmt' }).getByRole('button', { name: 'Save to library' }).click();
  await said.filter({ hasText: 'In your library: fmt.' }).waitFor();
  assert.deepEqual((await rows('library')).at(-1), 'fmt (before-ready): pnpm fmt');
  await dlg.locator('[data-where="library"]', { hasText: 'tick' }).getByRole('button', { name: 'Edit' }).click();
  assert.deepEqual([await dlg.getByRole('textbox', { name: 'Name' }).inputValue(), await dlg.getByRole('textbox', { name: 'Command' }).inputValue(), await dlg.getByRole('spinbutton', { name: 'Every (minutes)' }).inputValue()], ['tick', 'pnpm tick', '15']);
  await dlg.getByRole('spinbutton', { name: 'Every (minutes)' }).fill('5');
  const lib0 = await rows('library'), file0 = await rows('sprint');
  await footer.getByRole('button', { name: 'Save to library' }).click();
  await said.filter({ hasText: 'Not done: every is 10 to 120 minutes, and a name has no spaces' }).waitFor();
  assert.equal(await said.getAttribute('role'), 'alert');
  await footer.getByRole('button', { name: 'Save to sprint' }).click();
  await said.filter({ hasText: 'Not done: every is 10 to 120 minutes' }).waitFor();
  assert.deepEqual([await rows('library'), await rows('sprint')], [lib0, file0], 'a refused row is saved nowhere');
  assert.equal(await dlg.getByRole('textbox', { name: 'Name' }).inputValue(), 'tick', 'and the form keeps it');
  // Add to sprint from the library, then Remove from the sprint and from the library.
  await dlg.locator('[data-where="library"]', { hasText: 'backup' }).getByRole('button', { name: 'Add to sprint' }).click();
  await said.filter({ hasText: 'In this sprint: backup. It waits under Added after Start until you approve it.' }).waitFor();
  assert.deepEqual((await rows('sprint')).at(-1), 'backup (after-close): /usr/bin/backup now');
  await dlg.locator('[data-where="sprint"]', { hasText: 'backup' }).getByRole('button', { name: 'Remove' }).click();
  await said.filter({ hasText: 'Removed from this sprint: backup. An approved copy still runs until you press Start sprint again.' }).waitFor();
  assert.equal(await dlg.locator('[data-where="sprint"]', { hasText: 'backup' }).count(), 0);
  await dlg.locator('[data-where="library"]', { hasText: 'tick' }).getByRole('button', { name: 'Remove' }).click();
  await said.filter({ hasText: 'Removed from your library: tick. Sprints that took a copy keep it.' }).waitFor();
  assert.deepEqual(await sent('removeScript'), [{ name: 'backup', sprint: 's-run' }, { name: 'tick' }]);
  assert.deepEqual(await rows('library'), ['backup (after-close): /usr/bin/backup now', 'fmt (before-ready): pnpm fmt']);
  // The sprint leaves the project while the window is open: the window says so instead of going blank.
  await page.evaluate(() => { window.dropSprint(); });
  await jump(page, 5000); // the page's next read
  await page.locator('[data-slot="scripts-said"]', { hasText: "This sprint's scripts did not load: the sprint is gone." }).waitFor({ timeout: 10000 });
  // A sprint not started yet: nothing approved, so no Run now and no Added after Start.
  await page.keyboard.press('Escape');
  await pj.locator('[data-slot="project-sprint"]', { hasText: 'Phase 10' }).locator('..').getByRole('button', { name: 'Sprint scripts' }).click();
  const prep = page.getByRole('dialog', { name: 'Sprint scripts: Phase 10' });
  await prep.locator('[data-where="sprint"]').first().waitFor();
  assert.match(await prep.getByRole('region', { name: 'Approved at Start' }).innerText(), /None yet: nothing is approved before Start sprint\./);
  assert.equal(await prep.getByRole('button', { name: 'Run now' }).count(), 0);
  assert.equal(await prep.getByRole('region', { name: 'Added after Start' }).count(), 0);
  assert.deepEqual(errors, []);
});

test('/next draws a question as its form, and Submit answer sends what was picked and typed', { timeout: 60000 }, async (t) => {
  // Also: what was picked and typed is still there after a chat switch and back; a number the daemon would refuse is
  // refused under its field with the rule, before anything is sent; the card shows the answer on its way and takes no other;
  // an answer that failed while another chat was open is still there to send again; a one-character field takes one emoji;
  // an answer over the daemon's whole-answer limit is refused on the card.
  const { server, browser } = await openDist(t);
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
  await card.waitFor(); // the form is a lazy chunk: the question's words are drawn before it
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
  const demo = { kind: 'html', lang: 'html', mode: 'inline', title: 'Demo page', src: '<b>hi</b>', closed: true }; // no mode word: inline
  assert.deepEqual(said.find(m => m.text.startsWith('Here')).parts, [{ text: 'Here it is:' }, { artifact: demo }, { text: 'Done.' }], 'the words around it stay, in order');
  assert.equal(said.find(m => m.text.startsWith('Plain')).parts, undefined, 'a reply with no block is drawn as its text');
  assert.deepEqual(said.find(m => m.text.startsWith('Windows')).parts, [{ text: 'Windows lines:' }, { artifact: { kind: 'svg', lang: 'svg', mode: 'full', title: 'SVG', src: '<svg/>', closed: true } }], 'a block with Windows line ends is still found');
  const rows = store.getState().artifacts;
  assert.deepEqual(rows.map(r => r.title), ['Demo page', 'SVG']);
  assert.deepEqual({ ...rows[0].open, closed: true }, demo, 'the panel row carries what opens it');
  // The same title sent again is one row at its newest send, its versions oldest first; a version sent again moves to newest.
  const page = src => '```html artifact Demo page\n' + src + '\n```\n';
  b.push(ev(57, A, 'user', { text: 'Change it' }),
    ev(58, A, 'update', { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: page('<b>two</b>') }, messageId: 'md' }),
    ev(59, A, 'user', { text: 'Go back' }),
    ev(60, A, 'update', { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: page('<b>hi</b>') }, messageId: 'me' }));
  await b.polled(60);
  const again = store.getState().artifacts;
  assert.deepEqual(again.map(r => r.title), ['SVG', 'Demo page'], 'one row per title, at its newest send');
  assert.deepEqual(again[1].versions.map(v => v.src), ['<b>two</b>', '<b>hi</b>'], 'the version sent again is now the newest');
  assert.equal(again[1].open.src, '<b>hi</b>', 'the row opens the newest');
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


// "(Default)" marks what a new chat starts on: the saved New chats default while the agent offers it, else the agent's
// own start value (GET /chat's lists def); a row the agent already names its default is left as it is.
test('live store: the model and effort menus mark the start default', async (t) => {
  const o = (...v) => v.map(x => ({ value: x, name: x[0].toUpperCase() + x.slice(1) }));
  const lists = () => ({ claude: { state: 'ok', at: 1000, def: { model: 'quick', pickers: { effort: 'high' } },
    model: { current: 'deep', options: [...o('deep', 'quick'), { value: 'auto', name: 'Auto (default)' }] }, pickers: [{ id: 'effort', name: 'Effort', category: 'thought_level', current: 'high', options: o('low', 'high', 'gone') }] } });
  let saved = { claude: { effort: 'low', model: 'retired' } };
  const b = bridge({ lists, act: a => a === 'newChatDefaults' ? { status: 200, body: saved } : null });
  const win = new EventTarget(), had = [globalThis.addEventListener, globalThis.removeEventListener];
  globalThis.addEventListener = win.addEventListener.bind(win); globalThis.removeEventListener = win.removeEventListener.bind(win);
  t.after(() => { [globalThis.addEventListener, globalThis.removeEventListener] = had; });
  const store = await opened(b);
  // The kept lists are the file's one copy: this report's newer at and its def would hide the next tests' reports.
  t.after(() => { store.stop(); b.push(); for (const k of [lastModels, lastPickers, listsAt, listState, listDef]) delete k.claude; });
  const s = await until(store, s => s.modelMenu.efforts.some(e => e.label.includes('(Default)')));
  assert.deepEqual(s.models.map(m => m.name), ['Deep', 'Quick (Default)', 'Auto (default)'], 'the saved model is no longer offered: the agent\'s own start value');
  assert.deepEqual(s.modelMenu.efforts.map(e => [e.value, e.label]), [['low', 'Low (Default)'], ['high', 'High'], ['gone', 'Gone']], 'the saved effort, offered, wins over the agent\'s');
  // A save in Settings moves the marks at once, with no New chat or reload.
  win.dispatchEvent(new CustomEvent('p9-new-chat-defaults', { detail: { claude: { effort: 'high', model: 'deep' } } }));
  const n = await until(store, s => s.models[0].name === 'Deep (Default)');
  assert.deepEqual([n.models.map(m => m.name), n.modelMenu.efforts.map(e => e.label)], [['Deep (Default)', 'Quick', 'Auto (default)'], ['Low', 'High (Default)', 'Gone']], 'Settings\' save is shown at once');
});

// With no answer to the New chats defaults (a linked machine on an older P9 refuses a phone), the marks come from the
// daemon's lists (mark, chat.mjs markOf), which carry the saved default.
test('live store: with no New chats defaults to read, the menus mark what the daemon\'s lists say a new chat starts on', async (t) => {
  const o = (...v) => v.map(x => ({ value: x, name: x[0].toUpperCase() + x.slice(1) }));
  const lists = () => ({ claude: { state: 'ok', at: 1001, def: { model: 'quick', pickers: { effort: 'high' } }, mark: { model: 'deep', pickers: { effort: 'low' } },
    model: { current: 'deep', options: o('deep', 'quick') }, pickers: [{ id: 'effort', name: 'Effort', category: 'thought_level', current: 'high', options: o('low', 'high') }] } });
  const b = bridge({ lists, act: a => a === 'newChatDefaults' ? { status: 400, body: { error: 'refused' } } : null });
  const store = await opened(b);
  t.after(() => { store.stop(); b.push(); for (const k of [lastModels, lastPickers, listsAt, listState, listDef, listMark]) delete k.claude; });
  const s = await until(store, s => s.modelMenu.efforts.some(e => e.label.includes('(Default)')));
  assert.deepEqual([s.models.map(m => m.name), s.modelMenu.efforts.map(e => e.label)], [['Deep (Default)', 'Quick'], ['Low (Default)', 'High']], 'the saved defaults, not the agent\'s own');
});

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
  // A started chat's other agents come with the switch's part, which the store reads when the menu is first drawn.
  let s = await until(store, x => x.models.some(m => m.agentId === 'codex'));
  assert.deepEqual(s.models.map(m => [m.id, m.name, m.agentId, m.shortcut]), [['deep', 'Deep', 'claude', ''], ['quick', 'Quick', 'claude', ''], ['codex\n', 'Default model', 'codex', '']], 'the chat agent\'s models, nothing fake; the other agent has no list yet, so its default');
  assert.deepEqual(s.agents.map(a => a.id), ['claude', 'codex'], 'the chat\'s own agent first, then the one it could switch to');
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
  assert.deepEqual(store.getState().models.map(m => [m.id, m.favorite]), [['deep', true], ['codex\n', false]]);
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
  const own = s => s.agents.find(a => a.id === s.modelConfig.agentId);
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
  s = await until(store, s => s.activeChatId === D && own(s)?.name === 'Third' && s.chats.find(c => c.id === D).loading === false);
  assert.deepEqual(mine(s).map(m => m.id), ['tone', 'ttwo']);
  // A chat that has not reported starts on the agent's default, not on what the list last reported: picking that one is a pick.
  store.setModelConfig({ modelId: 'tone' });
  assert.equal(store.getState().modelMenu.note, 'Tone pending: it applies with your next message.');
  assert.equal(await store.sendMessage(D, 'First'), null);
  assert.equal(sends(b).at(-1).model, 'tone', 'the first message carries the model picked for it');
  // A profile chat offers only its own model, by the profile's name; another agent's model is not taken.
  store.selectChat(E);
  s = await until(store, s => s.activeChatId === E);
  assert.deepEqual([mine(s).map(m => m.id), s.modelConfig.modelId, own(s).name], [['lab-1'], 'lab-1', 'Lab']);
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

// Two chats on one agent, and a page that hears nothing until reload(): history is what the daemon kept meanwhile.
// phone: on a phone, with its storage. hold('list' or 'read') keeps that answer back until the function it returns is called.
// ledger: the history is answered by the daemon's own event store, cut as it cuts it (cursors count up from 1 without a gap).
const PHONED = new WeakSet(); // the tests that opened a phone: a second one there must not put the first back at the end
async function pickPage(t, extra = [], { phone = false, ledger = false, state = 'idle' } = {}) {
  if (phone) {
    const kept = (o) => ({ getItem: k => o[k] ?? null, setItem: (k, v) => { o[k] = String(v); }, removeItem: k => { delete o[k]; }, key: i => Object.keys(o)[i] ?? null, get length() { return Object.keys(o).length; } });
    const as = { sessionStorage: kept({}), localStorage: kept({}), document: { hidden: false, visibilityState: 'visible', hasFocus: () => true, addEventListener() {}, removeEventListener() {}, querySelector: q => q.includes('p9-remote') ? {} : null } };
    const was = !PHONED.has(t) && Object.keys(as).map(k => [k, Object.getOwnPropertyDescriptor(globalThis, k)]); PHONED.add(t);
    for (const [k, value] of Object.entries(as)) Object.defineProperty(globalThis, k, { configurable: true, writable: true, value });
    if (was) t.after(() => { for (const [k, d] of was) if (d) Object.defineProperty(globalThis, k, d); else delete globalThis[k]; });
  }
  const o = (...v) => v.map(x => ({ value: x, name: x })), agent = 'gap-' + t.name.replace(/\W+/g, '').slice(-24), X = 'chat-gap-1', Y = 'chat-gap-2';
  const list = [{ id: X, provider: agent, title: 'One', folder: '/w', created: T0, used: T0 + 9000, state }, { id: Y, provider: agent, title: 'Two', folder: '/w', created: T0, used: T0, state: 'idle' }];
  const on = (n, id, model, effort, efforts = o('low', 'high')) => ev(n, id, 'config', { model: { current: model, options: o('quick', 'deep', 'plain') }, pickers: effort ? [{ id: 'effort', name: 'Effort', category: 'thought_level', current: effort, options: efforts }] : [] });
  const history = [ev(1, X, 'user', { text: 'one' }), ev(2, X, 'mode', { name: 'Manual' }), on(3, X, 'quick', 'low'), ev(4, X, 'turn-end', { stopReason: 'end_turn' }), ...extra.map(f => f(Y, on))];
  const b = bridge({ list, history, act: a => a === 'agents' ? { status: 200, body: { agents: [{ id: agent, name: 'Gap', modes: ['Manual', 'Plan', 'Auto'].map(value => ({ value, name: value })) }] } } : a === 'prompt' ? { status: 202, body: {} } : null }), gate = {}, db = ledger && openLedger(':memory:'); let kept = 0;
  const hold = k => { let go; gate[k] = new Promise(res => { go = () => { gate[k] = null; res(); }; }); t.after(go); return go; };
  const call = async (a, body) => {
    if (a === 'list') await gate.list;
    if (a === 'events' && body.only?.length) await gate.read;
    if (a !== 'events' || !body.only?.length) return b.bridge(a, body);
    for (; ledger && kept < history.length; kept++) db.append(history[kept].conversation, history[kept].type, history[kept].data);
    if (ledger && !body.after) return { status: 200, body: db.tail(body.only, body.until, body.tail) };
    // A phone reads its open chat beside the list, up to the newest (no until), and then what came after that read.
    const to = body.until ?? Math.max(8, ...history.map(e => e.cursor));
    return { status: 200, body: { cursor: to, events: history.filter(e => body.only.includes(e.conversation) && e.cursor > (body.after ?? 0) && e.cursor <= to) } };
  };
  let store; const start = () => { const now = store = createLiveStore(createSeededFakeStore(), call, 5000).start(); t.after(() => { now.stop(); b.push(); }); }; start();
  // The app opened anew on the phone, its saved chats on the screen while the list is held back.
  const reopen = async () => { await new Promise(res => setTimeout(res, 500)); store.stop(); const go = hold('list'); start(); await until(store, s => s.activeChatId === X); return go; };
  // Read: its messages are there and nothing is on its way (a phone shows the saved ones first, so a moment is left for the read).
  const isRead = async id => { await until(store, s => s.activeChatId === id && s.chats.find(c => c.id === id)?.loading === false && s.chats.find(c => c.id === id).messages.length); if (phone) await new Promise(res => setTimeout(res, 100)); };
  const shown = id => { store.selectChat(id); return isRead(id); };
  await until(store, s => s.chats.length === 2 && s.agents.length); await shown(X); await until(store, s => s.modelConfig.permission === 'Manual' && s.modelConfig.effort === 'low');
  const pick = (p) => { store.setModelConfig(p); if (store.getState().modeAsk) store.answerMode('yes'); };
  const menu = () => { const { permission, modelId, effort } = store.getState().modelConfig; return [permission, modelId, effort]; };
  // The page wakes: it reads its chats again (a phone shows its saved messages meanwhile), and what happened in the gap is in the history only.
  const wake = async (...e) => { history.push(...e); await store.reload(); await isRead(store.getState().activeChatId); };
  const next = async () => { assert.equal(await store.sendMessage(X, 'next'), null); const { mode, model, config } = sends(b).at(-1); return [mode, model, config?.effort]; };
  return { X, Y, on, o, b, get store() { return store; }, hold, reopen, shown, pick, menu, wake, next, note: () => store.getState().modelMenu.note };
}
const USED = (X, on) => [ev(20, X, 'user', { text: 'first' }), ev(21, X, 'mode', { name: 'Auto' }), on(22, X, 'deep', 'high'), ev(23, X, 'turn-end', { stopReason: 'end_turn' }),
  ev(24, X, 'mode', { name: 'Plan' }), on(25, X, 'quick', 'low'), ev(26, X, 'user', { text: 'from the phone' }), ev(27, X, 'turn-end', { stopReason: 'end_turn' })];

test('live store: a mode, model and effort that went out with a message and were changed elsewhere while the page heard nothing do not come back', async (t) => {
  const { X, on, store, pick, menu, wake, next, note } = await pickPage(t);
  pick({ permission: 'Auto' }); pick({ modelId: 'deep' }); pick({ effort: 'high' });
  assert.equal(await store.sendMessage(X, 'first'), null);
  await wake(...USED(X, on));
  assert.deepEqual([menu(), note()], [['Plan', 'quick', 'low'], ''], 'the chat is as the phone left it');
  assert.deepEqual(await next(), ['Plan', undefined, undefined], 'and the next message changes nothing');
});

test('live store: picks never sent, not reported yet, or made after the send stay over a gap the page heard nothing in', async (t) => {
  const never = await pickPage(t);
  never.pick({ permission: 'Auto' }); never.pick({ modelId: 'deep' }); never.pick({ effort: 'high' });
  await never.wake(...USED(never.X, never.on));
  assert.deepEqual([never.menu(), await never.next()], [['Auto', 'deep', 'high'], ['Auto', 'deep', 'high']], 'never sent');
  const waits = await pickPage(t);
  waits.pick({ permission: 'Auto' }); waits.pick({ modelId: 'deep' }); waits.pick({ effort: 'high' });
  assert.equal(await waits.store.sendMessage(waits.X, 'first'), null);
  await waits.wake(ev(20, waits.X, 'held', { id: 'h1', text: 'first', when: 'queue' }));
  assert.deepEqual(waits.menu(), ['Auto', 'deep', 'high'], 'the message still waits');
  const after = await pickPage(t);
  after.pick({ permission: 'Auto' }); after.pick({ effort: 'high' });
  assert.equal(await after.store.sendMessage(after.X, 'first'), null);
  after.pick({ permission: 'Plan' }); after.pick({ modelId: 'deep' });
  await after.wake(ev(20, after.X, 'user', { text: 'first' }), ev(21, after.X, 'mode', { name: 'Auto' }), after.on(22, after.X, 'quick', 'high'), after.on(23, after.X, 'quick', 'low'), ev(24, after.X, 'turn-end', { stopReason: 'end_turn' }));
  assert.deepEqual([after.menu(), await after.next()], [['Plan', 'deep', 'low'], ['Plan', 'deep', undefined]], 'made after the send');
});

test('live store: a mode picked and sent on a slow phone before its chats are read stays for the next message, though the chat was in that mode before', async (t) => {
  const p = await pickPage(t, [(Y) => ev(5, Y, 'user', { text: 'two' })], { phone: true, state: 'turn' });
  await p.wake(ev(6, p.X, 'mode', { name: 'Plan' }), ev(7, p.X, 'user', { text: 'two' }), ev(8, p.X, 'turn-end', { stopReason: 'end_turn' }), ev(9, p.X, 'mode', { name: 'Auto' }), ev(10, p.X, 'user', { text: 'three' }));
  const go = await p.reopen();
  p.pick({ permission: 'Plan' });
  assert.equal(await p.store.sendMessage(p.X, 'plan the next part'), null);
  go(); await until(p.store, s => s.live.ready); await new Promise(res => setTimeout(res, 100));
  assert.deepEqual([p.menu()[0], sends(p.b)[0].mode, await p.next()], ['Plan', 'Plan', ['Plan', undefined, undefined]]);
});

test('live store: a pick sent, or picked again, while the missed history is still being read is not ended by an older report', async (t) => {
  for (const phone of [false, true]) {
    const sent = await pickPage(t, [], { phone });
    let go = sent.hold('read'), back = sent.wake(ev(20, sent.X, 'mode', { name: 'Plan' }), ev(21, sent.X, 'user', { text: 'elsewhere' }), ev(22, sent.X, 'mode', { name: 'Auto' }), sent.on(23, sent.X, 'deep', 'high'), sent.on(24, sent.X, 'quick', 'low'));
    await new Promise(res => setTimeout(res, 50));
    sent.pick({ permission: 'Plan' }); if (phone) { sent.pick({ modelId: 'deep' }); sent.pick({ effort: 'high' }); }
    const first = sent.store.sendMessage(sent.X, 'plan it'); await new Promise(res => setTimeout(res, 20)); go(); await back; assert.equal(await first, null);
    assert.deepEqual([sent.menu(), await sent.next()], phone ? [['Plan', 'deep', 'high'], ['Plan', 'deep', 'high']] : [['Plan', 'quick', 'low'], ['Plan', undefined, undefined]], `sent in the read, phone ${phone}`);
    const again = await pickPage(t, [], { phone });
    again.pick({ permission: 'Plan' }); assert.equal(await again.store.sendMessage(again.X, 'first'), null);
    go = again.hold('read'); back = again.wake(ev(20, again.X, 'mode', { name: 'Plan' }), ev(21, again.X, 'user', { text: 'first' }), ev(22, again.X, 'turn-end', { stopReason: 'end_turn' }), ev(23, again.X, 'mode', { name: 'Auto' }));
    await new Promise(res => setTimeout(res, 50));
    again.pick({ permission: 'Plan' }); go(); await back;
    assert.deepEqual([again.menu()[0], (await again.next())[0]], ['Plan', 'Plan'], `picked again in the read, phone ${phone}`);
  }
});

test('live store: the same mode, model and effort picked again after the send are for the next message, and stay over a gap', async (t) => {
  const { X, on, store, pick, menu, wake, next } = await pickPage(t);
  pick({ permission: 'Auto' }); pick({ modelId: 'deep' }); pick({ effort: 'high' });
  assert.equal(await store.sendMessage(X, 'first'), null);
  pick({ permission: 'Plan' }); pick({ modelId: 'plain' }); pick({ effort: 'low' });
  pick({ permission: 'Auto' }); pick({ modelId: 'deep' }); pick({ effort: 'high' });
  await wake(...USED(X, on));
  assert.deepEqual([menu(), await next()], [['Auto', 'deep', 'high'], ['Auto', 'deep', 'high']]);
});

test('live store: a model and effort picked while a phone reads the chat stay, also the ones it was on before another device changed them', async (t) => {
  const { X, on, hold, pick, menu, wake, next } = await pickPage(t, [], { phone: true });
  const go = hold('read'), back = wake(on(20, X, 'deep', 'high'));
  await new Promise(res => setTimeout(res, 50));
  pick({ modelId: 'quick' }); pick({ effort: 'low' }); go(); await back;
  assert.deepEqual([menu(), await next()], [['Manual', 'quick', 'low'], ['Manual', 'quick', 'low']]);
});

test('live store: a used model and effort do not come back after a later turn longer than one read', async (t) => {
  for (const [phone, blocks] of [[false, 230], [true, 40]]) {
    const p = await pickPage(t, [5, 6, 7, 8].map(n => Y => ev(n, Y, 'user', { text: 'two' })), { phone, ledger: true });
    p.pick({ modelId: 'deep' }); p.pick({ effort: 'high' });
    assert.equal(await p.store.sendMessage(p.X, 'first'), null);
    await p.wake(ev(9, p.X, 'user', { text: 'first' }), p.on(10, p.X, 'deep', 'high'), ev(11, p.X, 'turn-end', { stopReason: 'end_turn' }), p.on(12, p.X, 'quick', 'low'), ev(13, p.X, 'user', { text: 'elsewhere' }),
      ...Array.from({ length: blocks }, (_, i) => ev(14 + i, p.X, 'update', { sessionUpdate: 'tool_call', toolCallId: 'c' + i, title: 'Run', kind: 'execute', status: 'completed' })));
    assert.equal(p.store.getState().chats.find(c => c.id === p.X).messages.some(m => JSON.stringify(m).includes('"one"')), false, 'the read was cut');
    assert.deepEqual([p.menu().slice(1), (await p.next()).slice(1)], [['quick', 'low'], [undefined, undefined]], `phone ${phone}`);
  }
});

test('live store: an effort the chat\'s own model offers is not dropped by another chat\'s list when the chats are read again', async (t) => {
  const { X, Y, on, store, shown, pick, menu, wake, next, note } = await pickPage(t, [(Y, on) => on(5, Y, 'plain'), (Y) => ev(6, Y, 'user', { text: 'two' })]);
  pick({ effort: 'high' });
  await shown(Y); await wake();
  const said = () => store.getState().chats.find(c => c.id === X).pickNote;
  assert.equal(said() ?? null, null, 'not said of a chat not read yet');
  await shown(X);
  assert.deepEqual([menu()[2], said() ?? null, note()], ['high', null, 'high pending: it applies with your next message.']);
  assert.deepEqual(await next(), ['Manual', undefined, 'high']);
});

test('live store: an effort the chat\'s own model stopped offering while the page heard nothing is still said', async (t) => {
  const { X, on, o, store, pick, menu, wake, next } = await pickPage(t);
  pick({ effort: 'high' });
  await wake(on(20, X, 'quick', 'low', o('low')));
  assert.equal(menu()[2], 'low');
  assert.equal(store.getState().chats.find(c => c.id === X).pickNote, 'No longer offered: high. Your next message goes without it; pick again.');
  assert.deepEqual(await next(), ['Manual', undefined, undefined]);
});

// The Permission control is the chat's live mode (PR 4a2): the agent's modes from GET /agents, the chat's own from its
// 'mode' event; a pick goes with the next send and ends when the chat reports it; a loosened mode asks first.
test('live store: the Permission control offers the agent\'s modes, a pick goes with the next send, and a loosened one asks first', async (t) => {
  const A = 'chat-m12';
  const list = [{ id: A, provider: 'twelfth', title: 'Twelfth chat', folder: '/w', created: T0, used: T0 + 9500, state: 'idle' }];
  const agents = [{ id: 'twelfth', name: 'Twelfth', modes: [{ name: 'Look', tier: 0 }, { name: 'Ask', tier: 1 }, { name: 'Free', tier: 4 }] }];
  const b = bridge({ list, history: [ev(1, A, 'mode', { mode: 'ask', name: 'Ask' })], act: (action, body) => {
    if (action === 'agents') return { status: 200, body: { agents } };
    if (action === 'chatSafety') {
      assert.equal(body.id, A);
      return { status: 200, body: { tier: 1, keepAsking: false, locked: false, capped: false } };
    }
    return action === 'prompt' && { status: 202, body: {} };
  } });
  const store = createLiveStore(createSeededFakeStore(), b.bridge, 5000).start();
  t.after(() => { store.stop(); b.push(); });
  await until(store, s => s.activeChatId === A && s.modelMenu.permissions?.length === 3);
  const menu = () => store.getState().modelMenu, mode = () => store.getState().modelConfig.permission;
  assert.deepEqual(menu().permissions.map(p => [p.value, p.tier]), [['Look', 0], ['Ask', 1], ['Free', 4]]);
  assert.equal(menu().permission, true);
  assert.equal(mode(), 'Ask', 'the chat\'s own mode is checked');
  assert.match(menu().permissions[2].hint, /acts without asking first/, 'a loosened provider mode retains its warning');
  assert.equal(await menu().readP9Permissions(), 'P9 asks before making changes.', 'the P9 summary uses the current chat instead of the candidate mode');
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
  assert.equal(store.getState().chats.find(c => c.id === A).messages.filter(m => m.divider === 'Mode is now Look.').length, 1, 'the mode taken is said once in the chat');
  assert.equal(await store.sendMessage(A, 'Again'), null);
  assert.equal(sends(b).at(-1).mode, 'Look', 'the mode always goes, so messages waiting under two modes are never run as one');
  // A loosened mode asks first: Cancel keeps the mode as it was; Turn on picks it.
  store.setModelConfig({ permission: 'Free' });
  assert.equal(store.getState().modeAsk.title, 'Turn on Free for Twelfth?');
  assert.match(store.getState().modeAsk.text, /acts without asking first/);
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

// The agent runs another mode for the one picked and says which was asked: the chat shows the one it runs in, and the next
// message asks for that. A pick made for a message still to go stays when the chat reports a mode nobody asked for.
test('live store: a picked mode the agent runs another for ends there, and is not asked for again', async (t) => {
  const A = 'chat-m13';
  const list = [{ id: A, provider: 'twelfth', title: 'Twelfth chat', folder: '/w', created: T0, used: T0 + 9500, state: 'idle' }];
  const agents = [{ id: 'twelfth', name: 'Twelfth', modes: [{ name: 'Look', tier: 0 }, { name: 'Ask', tier: 1 }, { name: 'Edit', tier: 2 }] }];
  const b = bridge({ list, history: [ev(1, A, 'mode', { mode: 'look', name: 'Look' })], act: a => a === 'agents' ? { status: 200, body: { agents } } : a === 'prompt' && { status: 202, body: {} } });
  const store = createLiveStore(createSeededFakeStore(), b.bridge, 5000).start();
  t.after(() => { store.stop(); b.push(); });
  await until(store, s => s.activeChatId === A && s.modelMenu.permissions?.length === 3);
  const mode = () => store.getState().modelConfig.permission;
  store.setModelConfig({ permission: 'Edit' });
  assert.equal(await store.sendMessage(A, 'Go'), null);
  assert.equal(sends(b).at(-1).mode, 'Edit');
  b.push(ev(20, A, 'mode', { mode: 'ask', name: 'Ask', asked: 'Edit' }));
  await until(store, s => !/pending/.test(s.modelMenu.note));
  assert.equal(mode(), 'Ask');
  assert.equal(store.getState().chats.find(c => c.id === A).messages.filter(m => m.divider === 'Mode is now Ask.').length, 1);
  assert.equal(await store.sendMessage(A, 'Again'), null);
  assert.equal(sends(b).at(-1).mode, 'Ask');
  store.setModelConfig({ permission: 'Edit' });
  b.push(ev(21, A, 'mode', { mode: 'look', name: 'Look' }), ev(22, A, 'session-title', {}));
  await until(store, s => s.modelMenu.note.includes('Edit pending'));
  assert.equal(await store.sendMessage(A, 'Now'), null);
  assert.equal(sends(b).at(-1).mode, 'Edit');
});

// The fallback is about the model the chat is on: a mode picked for the next message, on another model, stays.
test('live store: a mode picked to go with another model stays when the agent runs another for it on this one', async (t) => {
  const A = 'chat-m14', options = [{ value: 'one', name: 'One' }, { value: 'two', name: 'Two' }];
  const list = [{ id: A, provider: 'twelfth', title: 'Twelfth chat', folder: '/w', created: T0, used: T0 + 9500, state: 'idle' }];
  const agents = [{ id: 'twelfth', name: 'Twelfth', modes: [{ name: 'Look', tier: 0 }, { name: 'Ask', tier: 1 }, { name: 'Edit', tier: 2 }] }];
  const config = current => ({ model: { current, options } });
  const b = bridge({ list, history: [ev(1, A, 'mode', { mode: 'look', name: 'Look' }), ev(2, A, 'config', config('one'))], act: a => a === 'agents' ? { status: 200, body: { agents } } : a === 'prompt' && { status: 202, body: {} } });
  const store = createLiveStore(createSeededFakeStore(), b.bridge, 5000).start();
  t.after(() => { store.stop(); b.push(); });
  await until(store, s => s.activeChatId === A && s.modelMenu.permissions?.length === 3);
  store.setModelConfig({ permission: 'Edit' });
  assert.equal(await store.sendMessage(A, 'Go'), null);
  store.setModelConfig({ modelId: 'two' });
  b.push(ev(20, A, 'mode', { mode: 'ask', name: 'Ask', asked: 'Edit' }), ev(21, A, 'session-title', {}));
  await b.polled(21);
  assert.equal(await store.sendMessage(A, 'Next'), null);
  assert.deepEqual([sends(b).at(-1).model, sends(b).at(-1).mode], ['two', 'Edit']);
  b.push(ev(30, A, 'config', config('two')), ev(31, A, 'mode', { mode: 'ask', name: 'Ask', asked: 'Edit' }));
  await until(store, s => !/pending/.test(s.modelMenu.note));
  assert.equal(await store.sendMessage(A, 'Last'), null);
  assert.equal(sends(b).at(-1).mode, 'Ask');
});

// The mode a new chat starts in (startMode), from the old screen's tests of it: the last mode picked, but a loosened one
// only after "Turn on, don't show again" (a plain Turn on was for that chat); Settings' New chats start in wins over the
// last pick, and a chat's own pick does not change it; back to Last mode picked, the last pick wins again.
test('live store: a new chat starts in the last mode picked, a loosened one only after don\'t show again, and Settings\' start mode wins over it', async (t) => {
  const A = 'chat-m14', had = globalThis.localStorage, kept = new Map();
  globalThis.localStorage = { getItem: k => kept.get(k) ?? null, setItem: (k, v) => kept.set(k, String(v)), removeItem: k => kept.delete(k) };
  const list = [{ id: A, provider: 'twelfth', title: 'Twelfth chat', folder: '/w', created: T0, used: T0 + 9500, state: 'idle' }];
  const agents = [{ id: 'twelfth', name: 'Twelfth', first: 'Ask', modes: [{ name: 'Look', tier: 0 }, { name: 'Ask', tier: 1 }, { name: 'Free', tier: 4 }] }];
  const b = bridge({ list, history: [ev(1, A, 'mode', { mode: 'ask', name: 'Ask' })], act: a => a === 'agents' ? { status: 200, body: { agents } } : a === 'prompt' && { status: 202, body: {} } });
  const store = createLiveStore(createSeededFakeStore(), b.bridge, 5000).start();
  t.after(() => { store.stop(); b.push(); if (had === undefined) delete globalThis.localStorage; else globalThis.localStorage = had; });
  await until(store, s => s.activeChatId === A && s.modelMenu.permissions?.length === 3);
  assert.equal(startMode('twelfth'), 'Ask', 'nothing picked yet: the agent\'s first mode');
  store.setModelConfig({ permission: 'Look' });
  assert.equal(startMode('twelfth'), 'Look', 'the last pick');
  store.setModelConfig({ permission: 'Free' });
  store.answerMode('yes');
  assert.equal(store.getState().modelConfig.permission, 'Free');
  assert.equal(startMode('twelfth'), 'Ask', 'Turn on was for that chat: a new one does not start loosened');
  store.setModelConfig({ permission: 'Look' });
  store.setModelConfig({ permission: 'Free' });
  store.answerMode('never');
  assert.equal(startMode('twelfth'), 'Free', 'don\'t show again: new chats start in it');
  // Settings' New chats start in (p9-mode-default:, which settings-chat.tsx saves) wins; a chat's pick leaves it.
  localStorage.setItem('p9-mode-default:twelfth', 'Look');
  store.setModelConfig({ permission: 'Ask' });
  assert.equal(startMode('twelfth'), 'Look');
  localStorage.removeItem('p9-mode-default:twelfth');
  assert.equal(startMode('twelfth'), 'Ask', 'back to Last mode picked: the last pick');
});

test('live store: switching one chat to Bypass keeps the other chat’s mode and the provider default', async (t) => {
  const A = 'chat-f1', P = 'chat-f2', key = 'p9-mode-default:twelfth';
  const was = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const kept = new Map([[key, 'Ask']]);
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: { getItem: name => kept.get(name) ?? null, setItem: (name, value) => kept.set(name, String(value)) },
  });
  t.after(() => { if (was) Object.defineProperty(globalThis, 'localStorage', was); else delete globalThis.localStorage; });
  const list = [{ id: A, provider: 'twelfth', title: 'Plain', folder: '/w', created: T0, used: T0 + 9500, state: 'idle' },
    { id: P, provider: 'twelfth', title: 'Profiled', folder: '/w', created: T0, used: T0 + 9000, state: 'idle', profile: { id: 'p', name: 'Careful', model: 'm' } }];
  const agents = [{ id: 'twelfth', name: 'Twelfth', first: 'Ask', modes: [{ name: 'Look', tier: 0 }, { name: 'Ask', tier: 1 }, { name: 'Free', tier: 4 }] }];
  const b = bridge({ list, history: [ev(1, A, 'mode', { mode: 'ask', name: 'Ask' }), ev(2, P, 'mode', { mode: 'look', name: 'Look' })],
    act: a => a === 'agents' ? { status: 200, body: { agents } } : a === 'prompt' && { status: 202, body: {} } });
  const store = createLiveStore(createSeededFakeStore(), b.bridge, 5000).start();
  t.after(() => { store.stop(); b.push(); });
  await until(store, s => s.activeChatId === A && s.modelMenu.permissions?.length === 3);
  const mode = () => store.getState().modelConfig.permission;
  store.setModelConfig({ permission: 'Free' });
  assert.equal(mode(), 'Ask', 'the chat still asks until the user confirms the change');
  store.answerMode('yes');
  assert.equal(mode(), 'Free');
  assert.equal(await store.sendMessage(A, 'Go'), null);
  assert.equal(sends(b).at(-1).mode, 'Free');
  assert.equal(startMode('twelfth'), 'Ask', 'new chats still use the selected default');
  store.selectChat(P);
  await until(store, s => s.activeChatId === P && s.modelConfig.permission === 'Look');
  assert.equal(mode(), 'Look', 'the other chat keeps its own mode');
});

test('live store: a Codex chat leaves Plan only when its user chooses another mode', async (t) => {
  const A = 'chat-f3';
  const list = [{ id: A, provider: 'codex', title: 'Planned', folder: '/w', created: T0, used: T0 + 9500, state: 'running' }];
  const catalog = [{ name: 'Read only', tier: 0 }, { name: 'Workspace', tier: 2 }, { name: 'Full access', tier: 4 }];
  const collab = cur => ({ id: 'collab', name: 'Collaboration', category: 'collaboration_mode', current: cur, options: [{ value: 'default', name: 'Default' }, { value: 'plan', name: 'Plan' }] });
  const b = bridge({ list, history: [ev(1, A, 'mode', { mode: 'read-only', name: 'Read only' }), ev(2, A, 'config', { pickers: [collab('plan')] })],
    act: a => a === 'agents' ? { status: 200, body: { agents: [{ id: 'codex', name: 'Codex', first: 'Read only', modes: catalog }] } } : a === 'prompt' && { status: 202, body: {} } });
  const store = createLiveStore(createSeededFakeStore(), b.bridge, 5000).start();
  t.after(() => { store.stop(); b.push(); });
  const mode = () => store.getState().modelConfig.permission;
  await until(store, s => s.activeChatId === A && s.modelMenu.permissions?.length === 4 && s.modelConfig.permission === 'Plan');
  store.setModelConfig({ permission: 'Full access' });
  assert.equal(mode(), 'Plan', 'Plan stays until the user confirms');
  store.answerMode('yes');
  assert.equal(mode(), 'Full access');
  assert.equal(await store.sendMessage(A, 'Go'), null);
  assert.deepEqual([sends(b).at(-1).mode, sends(b).at(-1).config], ['Full access', { collab: 'default' }]);
  b.push(ev(20, A, 'config', { pickers: [collab('default')] }), ev(21, A, 'mode', { mode: 'full-access', name: 'Full access' }));
  await until(store, s => !/pending/.test(s.modelMenu.note ?? ''));
  store.setModelConfig({ permission: 'Read only' });
  assert.equal(mode(), 'Read only');
});

// A chat that has reported no mode starts as a new chat does (startMode: here the catalog's first); Codex's Plan is its
// collaboration picker's plan option, entered and left through that picker; a changed mode list reads GET /agents again.
test('live store: an agent with no Plan of its own shows Plan off, with why, until its chat offers the plan pick; a chat whose provider profile was removed says it can be read, not continued', async (t) => {
  const A = 'chat-m14', P = 'chat-m15';
  const list = [{ id: A, provider: 'codex', title: 'No plan yet', folder: '/w', created: T0, used: T0 + 9600, state: 'idle' },
    { id: P, provider: 'claude', title: 'On a profile', folder: '/w', created: T0, used: T0 + 9500, state: 'idle', profile: { id: 'pr1', name: 'GLM', model: 'glm-5.3', gone: true } }];
  const b = bridge({ list, history: [ev(1, A, 'config', { pickers: [] })], act: a => a === 'agents' && { status: 200, body: { agents: [{ id: 'codex', name: 'Codex', first: 'Read only', modes: [{ name: 'Read only', tier: 0 }, { name: 'Workspace', tier: 2 }] }] } } });
  const w = { fiveHour: { usedPercent: 40, resetsAt: Date.now() + 9e6 }, sevenDay: { usedPercent: 10, resetsAt: Date.now() + 4e8 } };
  const usage = async () => ({ status: 200, body: { limits: { codex: w, claude: w } } });
  const store = createLiveStore(createSeededFakeStore(), b.bridge, 5000, undefined, usage).start();
  t.after(() => { store.stop(); b.push(); });
  store.watchUsage();
  await until(store, s => s.activeChatId === A && s.modelMenu.permissions?.length === 3 && s.usage.windows.length === 2);
  assert.deepEqual(store.getState().modelMenu.permissions.map(p => [p.value, p.off ?? '']), [['Read only', ''], ['Workspace', ''], ['Plan', 'Codex has not offered its plan mode in this chat yet']]);
  store.selectChat(P);
  await until(store, s => s.activeChatId === P && /removed in Settings/.test(s.modelMenu.note));
  assert.match(store.getState().modelMenu.note, /^This profile was removed in Settings, so this chat can be read but not continued\.$/);
  // A profile chat runs on another provider's plan: its card meters show Context only, never Claude's windows; it is not running.
  assert.deepEqual(store.getState().usage.windows, [], 'no plan windows on a profile chat');
  assert.equal(store.getState().chats.find(c => c.id === P).running, false);
});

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

test('live store: an empty chat changes agent by being replaced (its box moved first, the model sent); a started chat is asked before it switches', async (t) => {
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
  assert.deepEqual(store.getState().agents.map(a => a.id), ['codex', 'other'], 'a started chat offers the other agent too, after its own');
  const n = b.calls.length; store.setModelConfig({ modelId: 'other\nx', agentId: 'other' }); await new Promise(r => setTimeout(r, 50));
  assert.equal(store.getState().switchAsk?.title, 'Switch this chat to Other?', 'a pick there asks first');
  store.answerSwitch('no');
  assert.ok(!b.calls.slice(n).some(([a]) => a === 'create' || a === 'switch'), 'a started chat is not replaced, and not switched without a yes');
  assert.equal(store.getState().modelConfig.agentId, 'codex');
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

test('live store: an agent change takes the empty chat\'s quick note along, and keeps the chat when the note cannot be copied', async (t) => {
  const E = 'chat-s3';
  const change = async (saved) => {
    const b = swapBridge({ list: [{ id: E, provider: 'codex', title: 'Empty', folder: '/w', created: T0, used: T0, state: 'idle' }],
      note: body => body.text === undefined ? { status: 200, body: { text: 'milk', rev: 3 } } : saved });
    const store = createLiveStore(createSeededFakeStore(), b.bridge, 5000).start();
    t.after(() => { store.stop(); b.push(); });
    await until(store, s => s.activeChatId === E && s.chats.find(c => c.id === E).loading === false && s.agents.length === 2);
    store.setModelConfig({ modelId: 'x', agentId: 'other' });
    await until(store, s => s.activeChatId === N0 || /could not be replaced/.test(s.chats.find(c => c.id === E)?.pickNote ?? ''));
    return { store, calls: b.calls.filter(([a, x]) => a === 'deleteChat' || a === 'quickNote' && x.text !== undefined).map(([a, x]) => [a, x.id, x.text, x.rev]) };
  };
  const moved = await change({ status: 200, body: { rev: 1 } });
  assert.deepEqual(moved.calls, [['quickNote', N0, 'milk', 0], ['deleteChat', E, undefined, undefined]], 'copied to the new chat before the old one goes');
  const kept = await change({ status: 400, body: { error: 'request-refused' } }); // a 503 would be asked again first
  assert.deepEqual(kept.calls, [['quickNote', N0, 'milk', 0], ['deleteChat', N0, undefined, undefined]], 'only the new chat is deleted');
  assert.equal(kept.store.getState().activeChatId, E);
});

test('live store: an empty chat offers each provider profile and its models; picking one starts a Claude chat on it', async (t) => {
  const E = 'chat-s6';
  const b = swapBridge({ list: [{ id: E, provider: 'codex', title: 'Empty', folder: '/w', created: T0, used: T0, state: 'idle' }], profiles: [{ id: 'pr1', name: 'Router', models: ['m1', 'm2'] }] });
  const store = createLiveStore(createSeededFakeStore(), b.bridge, 5000).start();
  t.after(() => { store.stop(); b.push(); });
  await until(store, s => s.activeChatId === E && s.chats.find(c => c.id === E).loading === false && s.agents.some(a => a.id === 'profile:pr1'));
  assert.deepEqual(store.getState().agents.find(a => a.id === 'profile:pr1').name, 'Router');
  assert.deepEqual(store.getState().models.filter(m => m.agentId === 'profile:pr1').map(m => m.id), ['profile:pr1\nm1', 'profile:pr1\nm2']);
  store.setModelConfig({ modelId: 'profile:pr1\nm2', agentId: 'profile:pr1' });
  await until(store, s => s.activeChatId === N0);
  const made = b.calls.find(([a]) => a === 'create')[1];
  assert.deepEqual([made.provider, made.profile, made.model], ['claude', 'pr1', 'm2']);
});

test('live store: an empty profile chat offers the other agents and profiles, and goes to one by name', async (t) => {
  const P = 'chat-s7';
  for (const [agentId, want, model] of [['other', ['other', undefined], ''], ['profile:pr2', ['claude', 'pr2'], 'z1']]) {
    const b = swapBridge({ list: [{ id: P, provider: 'claude', title: 'Profile', folder: '/w', created: T0, used: T0, state: 'idle', profile: { id: 'pr1', name: 'Router', model: 'm1' } }],
      profiles: [{ id: 'pr1', name: 'Router', models: ['m1', 'm2'] }, { id: 'pr2', name: 'Second', models: ['z1', 'z2'] }] });
    const store = createLiveStore(createSeededFakeStore(), b.bridge, 5000).start();
    t.after(() => { store.stop(); b.push(); });
    await until(store, s => s.activeChatId === P && s.chats.find(c => c.id === P).loading === false && s.agents.length === 4);
    assert.deepEqual(store.getState().agents.map(a => a.id), ['codex', 'other', 'profile:pr1', 'profile:pr2'], 'in one order whichever the chat is on, its own profile once');
    assert.deepEqual(store.getState().models.map(m => [m.agentId, m.id.split('\n').at(-1)]), [['profile:pr1', 'm1'], ['profile:pr1', 'm2'], ['codex', 'm'], ['other', 'x'], ['other', 'y'], ['profile:pr2', 'z1'], ['profile:pr2', 'z2']]);
    store.setModelConfig({ agentId });
    assert.equal(store.getState().modelConfig.agentId, agentId, 'it looks picked at once');
    await until(store, s => s.activeChatId === N0);
    const made = b.calls.find(([a]) => a === 'create')[1];
    assert.deepEqual([made.provider, made.profile], want);
    assert.deepEqual([store.getState().modelConfig.agentId, store.getState().modelConfig.modelId], [agentId, model], 'with no model picked for it: an agent starts on its own default, a profile on its first model');
  }
});

test('live store: a model picked while an empty chat is on its way to its agent or profile is taken once it is there', async (t) => {
  const E = 'chat-s8';
  for (const [agentId, modelId, want] of [['other', 'other\ny', [['other', undefined, undefined]]], ['profile:pr1', 'profile:pr1\nm2', [['claude', 'pr1', 'm1'], ['claude', 'pr1', 'm2']]]]) {
    let go; const held = new Promise(r => { go = r; });
    const b = swapBridge({ list: [{ id: E, provider: 'codex', title: 'Empty', folder: '/w', created: T0, used: T0, state: 'idle' }], profiles: [{ id: 'pr1', name: 'Router', models: ['m1', 'm2'] }],
      deleted: () => held.then(() => ({ status: 200, body: {} })) });
    const store = createLiveStore(createSeededFakeStore(), b.bridge, 5000).start();
    t.after(() => { store.stop(); b.push(); });
    await until(store, s => s.activeChatId === E && s.chats.find(c => c.id === E).loading === false && s.agents.length === 3);
    store.setModelConfig({ agentId });
    store.setModelConfig({ agentId, modelId });
    store.setModelConfig({ agentId }); // the same name again keeps the model picked
    store.setModelConfig({ agentId: 'codex', modelId: 'm' });
    go();
    const s = await until(store, s => s.activeChatId === (want.length > 1 ? N1 : N0));
    assert.deepEqual([s.modelConfig.agentId, s.modelConfig.modelId], [agentId, modelId.split('\n')[1]], 'the model clicked is the one shown');
    assert.deepEqual(b.calls.filter(([a]) => a === 'create').map(([, x]) => [x.provider, x.profile, x.model]), want);
    assert.equal(await store.sendMessage(s.activeChatId, 'Go'), null);
    const sent = b.calls.find(([a]) => a === 'prompt')[1];
    assert.deepEqual([sent.id, sent.model], [s.activeChatId, agentId === 'other' ? 'y' : undefined], 'and the message goes there on it');
  }
});

test('live store: an empty profile chat may take another of the profile\'s models (a new chat); a started one is asked before it switches to it', async (t) => {
  const P = 'chat-s4', Q = 'chat-s5', pr = { id: 'pr1', name: 'Router', model: 'm1' };
  const list = [{ id: P, provider: 'claude', title: 'Profile', folder: '/w', created: T0, used: T0 + 5000, state: 'idle', profile: pr },
    { id: Q, provider: 'claude', title: 'Profile started', folder: '/w', created: T0, used: T0, state: 'idle', profile: pr }];
  const b = swapBridge({ list, history: [ev(1, Q, 'user', { text: 'hi' }), ev(2, Q, 'turn-end', { stopReason: 'end_turn' })], profiles: [{ id: 'pr1', name: 'Router', models: ['m1', 'm2'] }] });
  const store = createLiveStore(createSeededFakeStore(), b.bridge, 5000).start();
  t.after(() => { store.stop(); b.push(); });
  await until(store, s => s.activeChatId === P && s.chats.find(c => c.id === P).loading === false && s.models.filter(m => m.agentId === 'profile:pr1').length === 2);
  assert.equal(store.getState().modelConfig.agentId, 'profile:pr1', 'its own name is its profile\'s');
  store.setModelConfig({ modelId: 'm2', agentId: 'profile:pr1' });
  await until(store, s => s.activeChatId === N0);
  const made = b.calls.find(([a]) => a === 'create')[1];
  assert.deepEqual([made.provider, made.profile, made.model], ['claude', 'pr1', 'm2']);
  assert.equal(store.getState().modelConfig.modelId, 'm2');
  store.selectChat(Q); await until(store, s => s.activeChatId === Q && s.chats.find(c => c.id === Q).loading === false);
  const ids = store.getState().models.map(m => m.id);
  assert.deepEqual([ids[0], ids.filter(i => !i.includes('\n'))], ['m1', ['m1']], 'a started profile chat\'s own model is its one model');
  assert.ok(ids.includes('profile:pr1\nm2'), 'the profile\'s other model is another agent\'s row: ' + ids);
  const n = b.calls.length; store.setModelConfig({ modelId: 'profile:pr1\nm2', agentId: 'profile:pr1' });
  assert.match(store.getState().switchAsk?.title ?? '', /^Switch this chat to /, 'a pick there asks first');
  store.answerSwitch('no');
  assert.ok(!b.calls.slice(n).some(([a]) => a === 'create' || a === 'switch'), 'and nothing is made or switched without a yes');
});

// A send the daemon never settles (it answers outcome-unknown under the one ID until the send's cap) says it is still not
// sure the message arrived; it does not say "Not sent", and it is sent under one operation ID only.
test('live store: a send still unknown at its cap says it may have arrived, never that it was not sent', async (t) => {
  const b = bridge({ act: action => action === 'prompt' && { status: 409, body: { error: 'outcome-unknown' } } });
  const store = createLiveStore(createSeededFakeStore(), b.bridge, 1500).start();
  t.after(() => { store.stop(); b.push(); });
  await until(store, s => s.chats.find(c => c.id === A)?.messages.length);
  store.sendMessage(A, 'did it land', 'user');
  const s = await until(store, s => s.chats.find(c => c.id === A).sendError);
  assert.match(s.chats.find(c => c.id === A).sendError, /^Still not sure your message arrived: P9 has not finished it after \d+ seconds/);
  const ops = new Set(b.calls.filter(([a]) => a === 'prompt').map(([, x]) => x.op));
  assert.equal(ops.size, 1, 'every try carried the one operation ID');
});

// A malformed GET /agents answer (modes not a list, a mode with no name) offers none of those modes and stops nothing:
// the agents after it still get theirs, both can start a chat, and a send still goes.
test('live store: a malformed GET /agents answer offers no modes and keeps every agent, its name and the chat', async (t) => {
  const A = 'chat-m18';
  const list = [{ id: A, provider: 'eighteenth', title: 'Eighteenth chat', folder: '/w', created: T0, used: T0, state: 'idle' }];
  const agents = [{ id: 'eighteenth', name: 'Broken', modes: 'not a list' }, { id: 'nineteenth', name: 'Nineteenth', modes: [null, { tier: 1 }, { name: 'free', tier: 4 }] }];
  const b = bridge({ list, history: [], act: a => a === 'agents' ? { status: 200, body: { agents } } : a === 'prompt' && { status: 202, body: {} } });
  const store = createLiveStore(createSeededFakeStore(), b.bridge, 5000).start();
  t.after(() => { store.stop(); b.push(); });
  await until(store, s => s.activeChatId === A && s.chats.find(c => c.id === A).loading === false && LOOSEST.nineteenth === 'free');
  assert.equal(LOOSEST.eighteenth, undefined);
  assert.deepEqual(store.startable(), [{ id: 'eighteenth', name: 'Broken' }, { id: 'nineteenth', name: 'Nineteenth' }]);
  assert.equal(await store.sendMessage(A, 'still sends'), null);
});

test('live store: the poll carries the GitHub count only while the page is on screen, and a change it hears is told once', async (t) => {
  const real = Object.getOwnPropertyDescriptor(globalThis, 'document'), doc = Object.assign(new EventTarget(), { hidden: false });
  Object.defineProperty(globalThis, 'document', { value: doc, configurable: true, writable: true });
  let count = 0, told = 0; const heard = () => told++;
  const window = Object.getOwnPropertyDescriptor(globalThis, 'dispatchEvent'); globalThis.dispatchEvent = (e) => { if (e.type === 'p9-github-seen') heard(); return true; };
  const b = bridge({ github: () => count }), store = createLiveStore(createSeededFakeStore(), b.bridge).start();
  t.after(() => { store.stop(); b.push(); real ? Object.defineProperty(globalThis, 'document', real) : delete globalThis.document; window ? Object.defineProperty(globalThis, 'dispatchEvent', window) : delete globalThis.dispatchEvent; });
  const polls = () => b.calls.filter(([a, x]) => a === 'events' && !x.only).map(([, x]) => x.github);
  const next = async () => { const n = polls().length; b.push(); await waitFor(() => polls().length > n, 'the next poll'); return polls().at(-1); };
  await waitFor(() => polls().length, 'the first poll');
  assert.equal(polls()[0], -1, 'nothing heard yet');
  assert.deepEqual([await next(), told], [0, 0], 'the first count is no change');
  count = 1;
  assert.deepEqual([await next(), told], [1, 1]);
  assert.deepEqual([await next(), told], [1, 1], 'the same count again tells nothing');
  doc.hidden = true; count = 2;
  assert.deepEqual([await next(), told], [undefined, 1], 'a hidden page asks for none and reads nothing');
  doc.hidden = false;
  await next();
  assert.deepEqual([await next(), told], [2, 2], 'shown again, it hears of what it missed');
});

// Last in the file: their newer model lists stay with this page, where the tests above would read them.
test('live store: an empty chat moved to an agent by name starts on that agent\'s saved defaults, as a new chat does; a model picked meanwhile wins', async (t) => {
  const E = 'chat-s10', o = (...v) => v.map(x => ({ value: x, name: x.toUpperCase() }));
  const effort = { id: 'effort', name: 'Effort', category: 'thought_level', current: 'low', options: o('low', 'high') };
  // The kept lists are shared with the tests before this one: these are newer than any of theirs.
  const lists = () => ({ codex: { state: 'ok', at: 9.95e12, model: { current: 'm', options: o('m') }, pickers: [] }, other: { state: 'ok', at: 9.95e12, model: { current: 'x', options: o('x', 'y', 'z') }, pickers: [effort] } });
  for (const [saved, pick, want] of [[{ model: 'y', effort: 'high' }, null, ['y', { effort: 'high' }]], [{ model: 'gone' }, null, [undefined, undefined]], [{ model: 'y' }, 'z', ['z', undefined]]]) {
    const b = bridge({ list: [{ id: E, provider: 'codex', title: 'Empty', folder: '/w', created: T0, used: T0, state: 'idle' }], lists, history: [],
      act: a => a === 'agents' ? { status: 200, body: { agents: [{ id: 'codex', name: 'Codex' }, { id: 'other', name: 'Other' }] } } : a === 'newChatDefaults' ? { status: 200, body: { other: saved } }
        : a === 'create' ? { status: 201, body: { conversation: N0 } } : a === 'prompt' ? { status: 202, body: {} } : ['deleteChat', 'quickNote'].includes(a) && { status: 200, body: { text: '', rev: 0 } } });
    const store = createLiveStore(createSeededFakeStore(), b.bridge, 5000).start();
    t.after(() => { store.stop(); b.push(); });
    await until(store, s => s.activeChatId === E && s.chats.find(c => c.id === E).loading === false && s.agents.length === 2 && (saved.model === 'gone' || s.models.some(m => m.name === 'Y (Default)')));
    store.setModelConfig({ agentId: 'other' });
    if (pick) store.setModelConfig({ agentId: 'other', modelId: 'other\n' + pick });
    await until(store, s => s.activeChatId === N0);
    assert.equal(await store.sendMessage(N0, 'Go'), null);
    assert.deepEqual([sends(b)[0].model, sends(b)[0].config], want, 'the message goes on what the menu marks (Default), or on the model picked');
  }
});

test('live store: in an empty chat the question before a loosened mode names the chat\'s own agent or profile, and a profile\'s star is its own', async (t) => {
  const E = 'chat-s11', modes = [{ name: 'Ask', tier: 1 }, { name: 'Free', tier: 4 }];
  const was = globalThis.localStorage; globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
  t.after(() => { if (was === undefined) delete globalThis.localStorage; else globalThis.localStorage = was; });
  for (const [provider, profile, name] of [['claude', undefined, 'Claude'], ['claude', { id: 'pr1', name: 'Router', model: 'x' }, 'Router']]) {
    const b = bridge({ list: [{ id: E, provider, title: 'Empty', folder: '/w', created: T0, used: T0, state: 'idle', profile }], history: [],
      lists: () => ({ other: { state: 'ok', at: 9.97e12, model: { current: 'x', options: [{ value: 'x', name: 'X' }] }, pickers: [] }, claude: { state: 'ok', at: 9.97e12, model: { current: 'x', options: [{ value: 'x', name: 'X' }] }, pickers: [] } }),
      act: a => a === 'agents' ? { status: 200, body: { agents: [{ id: 'other', name: 'Other', modes }, { id: 'claude', name: 'Claude', modes }] } } : a === 'newChatDefaults' ? { status: 200, body: { other: { model: 'x' } } } : a === 'profiles' && { status: 200, body: { profiles: [{ id: 'pr1', name: 'Router', models: ['x'] }] } } });
    const store = createLiveStore(createSeededFakeStore(), b.bridge, 5000).start();
    t.after(() => { store.stop(); b.push(); });
    await until(store, s => s.activeChatId === E && s.chats.find(c => c.id === E).loading === false && s.agents.length === 3 && s.modelMenu.permissions.length && b.calls.some(([a]) => a === 'newChatDefaults'));
    assert.equal(store.getState().agents[0].name, 'Other', 'another agent is listed first');
    store.setModelConfig({ permission: 'Free' });
    assert.equal(store.getState().modeAsk?.title, `Turn on Free for ${name}?`);
    if (!profile) continue;
    assert.deepEqual(store.getState().models.filter(m => m.agentId === 'other').map(m => m.name), ['X (Default)'], 'another agent\'s default is marked here too');
    store.toggleFavoriteModel('x');
    assert.deepEqual(store.getState().models.filter(m => m.favorite).map(m => m.agentId), ['profile:pr1'], 'not Claude\'s model of the same ID');
  }
});
