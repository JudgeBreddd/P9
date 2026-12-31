// /next's card on a live chat (MIGRATION-PLAN.md, Phase 3 Part 2 PR 5b): the open chat's project macros and its runs, the
// plan windows and the context meter, the chat's folder and git status, and the artifacts its replies carry. The reads are
// the old card's through the same bridge actions; the rows are the fake
// store's shapes, so NextApp draws either. Reads start when the card is drawn (view), as the old card's do.
import { panelTabs } from './panel-tabs.mjs';
import { mergeRun } from '../chat-events.mjs';
import { folderTakes, paceOf, windowState, ageOf, cacheFrom } from '../helpers.mjs';
import { RUN_LABEL, NEED_TMUX } from '../macro-words.mjs';
import { keyHint } from './keys.mjs';
import { artifactsIn, artSig as sigNow, KIND_NAMES } from '../artifact.mjs';
// Kept per object (an artifact is never changed once parsed): the list and the turn-end check ask it on every draw. Here,
// not in artifact.mjs, so the old shell page's JS does not grow.
const sigOf = new WeakMap();
export const artSig = a => sigOf.get(a) ?? sigOf.set(a, sigNow(a)).get(a);
// The artifact view's turn end: the chat on screen (shown) was seen going and now is not, or has a new message of the user's
// and is not going (a quick turn whose start and end came in one update), or its turn ended with nothing opened yet (was.open)
// and a reply came in late. Earlier messages put in front (Show earlier) change first: not a turn. was and now are
// { id, going, users (the user's message count, undefined while loading), first (first message id), open }.
export const turnEnded = (was, now, shown) => !!now.id && shown && was.id === now.id && !now.going && now.users !== undefined
  && was.users !== undefined && (was.first === undefined || now.first === was.first)
  && (!!was.going || now.users > was.users || (!!was.open && now.users === was.users));
import { kindOf, linesOf, fwd, diffText } from '../chat-files.mjs';
import { prFor, prMark, prRow, viewPr } from '../pr-state.mjs';
const DAMAGED = 'Some entries in this project\'s macros file could not be read. The others still run.'; // the old card's words

const LIVE = ['starting', 'running', 'ending'];
const PACE = { ahead: 'over', on: 'on', headroom: 'under' };
// The card's two windows (its checklist says "Usage (5h, 7d)"). ponytail: an account's other windows (daily, budget, per
// model) are left out here; the full Usage page moves over on its own row.
const WINDOWS = [['fiveHour', '5h', 300], ['sevenDay', '7d', 10080]];
const RETRY = 15000, USAGE_EVERY = 60000;
// The git line when there are no rows, by the daemon's answer (git-actions.mjs). Before any answer it says Reading, and
// after a read that got no answer it says so: an old status is never shown as current.
const GIT_LINE = { 'not-a-repo': 'No git repository', 'git-missing': 'Git is not installed', 'git-missing-mac': 'Git is not installed. To install it, open Terminal and run xcode-select --install',
  'folder-unavailable': 'Folder unavailable',
  'linked-checkout-unavailable': 'Linked GitHub checkout unavailable', 'linked-repo-changed': 'Linked GitHub origin changed' };

// Each agent's last row that named a window, by the read it came from: what the card draws. A read that fails, or answers
// with no row for an agent, leaves its last one (a row carries its own reset times), and another machine's card on the
// same read starts with them. Only signed out takes a row away: after an account change the old account's figures stay
// until the new one's first figures arrive (an answer names no account).
const planRows = new WeakMap();

// call: the store's bridge call; usage: window.p9.usage; chat: id -> the chat now (a read replaces the object);
// emit: draw again; later: setTimeout.
export function liveCard({ call, usage, chat, emit, later = setTimeout }) {
  const lists = new Map(), git = new Map(), runsRead = new Set(), arts = new WeakMap(), kept = new Map();
  const reading = new Set(), timers = new Set();
  // gitStale (chat ids) and listStale (project ids): git and macros read again at the next draw (a turn's end, the window's
  // focus). One that goes stale while its read is out stays stale, so a read follows it; a failed read leaves it stale.
  // gitSeen: every chat whose git was asked for, read or still reading (a turn's end in a shared checkout reaches it).
  // gitFailed: chats whose last git read got no answer.
  const gitStale = new Set(), listStale = new Set(), gitSeen = new Set(), gitFailed = new Set();
  // gitRun: chat id -> the git action out (its label), one at a time per chat as on the old card.
  const gitRun = new Map();
  // prs: chat id -> its branch's PR read: pr (the answer), at (when), reading, again (asked
  // while one was out), wanted (the menu opened), moved (the checkout moved while GitHub answered), timer, due (the timer
  // fired while another chat was open).
  // viewed: the open chat, whose PR is read again every 30 s while its checks run.
  const prs = new Map(), prOne = id => prs.get(id) ?? prs.set(id, {}).get(id);
  let viewed = null;
  const rows = usage ? planRows.get(usage) ?? planRows.set(usage, {}).get(usage) : {};
  let capped = new Map(), plan = null, planAt = 0, planRead = 0, planReading = false, planAgain = false, planTimer = null, watching = 0, off = false;
  // Nothing is scheduled after stop, even by a read that ends after it.
  const wait = (fn, ms) => { if (off) return null; const t = later(() => { timers.delete(t); fn(); }, ms); timers.add(t); return t; };
  // One read per key at a time. A failed read holds its key for RETRY, then the next draw reads again; a done one is kept
  // in its own map (lists, runsRead, folderAsked, git), so the draw does not ask again.
  const once = (key, go) => {
    if (reading.has(key)) return;
    reading.add(key);
    go().catch(() => false).then(ok => { if (ok) reading.delete(key); else wait(() => { reading.delete(key); emit(); }, RETRY); emit(); });
  };
  const readList = pid => once('macros:' + pid, async () => {
    listStale.delete(pid);
    const r = await call('macros', { id: pid });
    if (r?.status === 200 && Array.isArray(r.body?.macros)) { lists.set(pid, { macros: r.body.macros, damaged: !!r.body.damaged }); return true; }
    listStale.add(pid); return false;
  });
  const readRuns = id => once('runs:' + id, async () => {
    const r = await call('macroRuns', { id });
    if (r?.status !== 200 || !Array.isArray(r.body?.runs)) return false;
    // goal: the chat's private goal line, as the old card reads it (the daemon keeps it; it is never sent to the agent).
    const s = chat(id); if (s) { for (const run of r.body.runs) mergeRun(s, run); s.mrefused = r.body.refused ?? null; s.msaved = !!r.body.saved; s.goalLine ??= typeof r.body.goal === 'string' ? r.body.goal : ''; }
    runsRead.add(id); return true;
  });
  // The old screen's rule: a chat's folder is read once, marked asked before the read goes out,
  // so a project change or the window's focus during it (both clear folderAsked) reads again; overlapping answers are ordered by their
  // cursors, found or not (folderTakes). The daemon's folder event keeps it current after that. A daemon that did not
  // answer (503, no answer, or liveCall's outcome-unknown at its deadline) is asked again after RETRY; any other answer is
  // final: no folder is 'Folder unavailable'.
  const readFolder = async s => {
    const id = s.id; s.folderAsked = true;
    const r = await call('chatFolder', { id }).catch(() => null), c = chat(id);
    if (!r?.status || r.status === 503 || r.body?.error === 'outcome-unknown') { wait(() => { const c = chat(id); if (c) c.folderAsked = false; emit(); }, RETRY); return; }
    const ok = r.status === 200, at = typeof r.body?.cursor === 'number' ? r.body.cursor : undefined;
    if (c && folderTakes(at, c.folderAt)) { if (at !== undefined) c.folderAt = at; c.cwd = ok && r.body?.folder || 'Folder unavailable'; c.branch = ok && r.body?.branch || null; c.folderToConfirm = ok ? null : r.body?.folderToConfirm ?? null; c.folderProject = ok ? null : r.body?.folderProject ?? null; }
    emit();
  };
  // Only a real status shows the git rows. No answer (503, none, or outcome-unknown) drops the last
  // status and says the read failed, then reads again after RETRY. Git saying the folder is gone reads the folder again,
  // so the card does not keep showing an old path as usable.
  const readGit = id => once('git:' + id, async () => {
    gitStale.delete(id); gitSeen.add(id);
    const r = await call('gitStatus', { id }).catch(() => null);
    if (!r?.status || r.status === 503 || r.body?.error === 'outcome-unknown') { git.delete(id); gitFailed.add(id); gitStale.add(id); return false; }
    gitFailed.delete(id);
    const ok = r.status === 200 && Array.isArray(r.body?.files);
    git.set(id, ok ? { st: r.body } : { error: r.body?.error });
    // The PR, apart from the status (gh asks GitHub; the rows never wait on it): when the menu opened, when the last read
    // answers another folder, remote, branch or commit, and at most once a minute otherwise.
    const p = prOne(id);
    if (ok && (p.wanted || !prFor(r.body, p.pr) || p.pr.head !== r.body.head || Date.now() - (p.at ?? 0) > 60000)) { const asked = p.wanted; p.wanted = false; readPr(id, asked); }
    const s = chat(id); if (r.body?.error === 'folder-unavailable' && s && s.cwd !== 'Folder unavailable') s.folderAsked = false;
    return true;
  });
  // The branch's open PR. The answer names what it answers and prFor shows it only while the status
  // still matches; while a read is out only the last answer for the same commit shows (prShown). Asked while one is out:
  // read again when it ends, for the status then. asked: the user asked (the menu opened, View PR), so a failure is said.
  const readPr = async (id, asked) => {
    const p = prOne(id), st = git.get(id)?.st; if (!st || st.error || !st.remote || !st.branch) return;
    if (asked) p.asked = true;
    if (p.reading) { p.again = true; return; }
    p.reading = true; p.again = false; emit();
    const r = await call('gitPr', { id }).catch(() => null); p.reading = false; p.at = Date.now();
    // An answer equal to the last one (the idle re-read) keeps the old object, so nothing drawn from it changes.
    const keep = next => { if (JSON.stringify(next) !== JSON.stringify(p.pr)) p.pr = next; };
    if (r?.status === 200 && r.body?.root) keep(r.body);
    // The checkout moved while GitHub answered: no answer holds; the status is read again, and with it the PR.
    else if (r?.status === 409 && r.body?.error === 'branch-moved') { p.pr = null; p.moved = true; gitStale.add(id); }
    // A failed re-read nobody asked for keeps the last answer for the same commit, so one slow GitHub answer neither drops
    // the row nor stops the 30 s re-read of running checks; an asked read, or a commit with no answer yet, says it failed.
    else if (r?.status !== 403 && (p.asked || !(p.pr?.pr && p.pr.head === st.head))) keep({ root: st.root, remote: st.remote, branch: (!st.upLocal && st.upBranch) || st.branch, local: st.branch, head: st.head, gh: 'error', pr: null });
    p.asked = false;
    if (p.again) return readPr(id);
    emit();
    // Checks still running: read again in 30 s while this chat is shown, one timer per chat; due when it fires elsewhere,
    // so the chat reads it when it is open again.
    if (prRow(git.get(id)?.st, p.pr)?.running && !p.timer) p.timer = wait(() => { p.timer = null; if (viewed === id) readPr(id); else p.due = true; }, 30000);
  };
  // While a re-read is out, the last answer for the same commit stays (prFor still drops one for another branch or remote),
  // so the 30 s re-read of running checks does not take the row away and put it back. A moved commit shows none until
  // GitHub answers for it.
  const prShown = id => { const p = prs.get(id); return p?.pr && (!p.reading || p.pr.head === git.get(id)?.st?.head) ? p.pr : null; };
  const prKey = st => JSON.stringify(st && [st.root, st.remote, st.branch, st.upBranch]);

  // The plan windows are read only while the card shows them (watch) in a window on screen: when it opens, each minute, and
  // at a turn's end or the window's focus. A hidden window reads nothing; shown again it reads. A read asked for during
  // one (new limits reported) follows it.
  const readPlan = async () => {
    if (!usage || !watching || off || globalThis.document?.hidden) return;
    if (planReading) { planAgain = true; return; }
    planReading = true; planAgain = false; planAt = Date.now();
    const r = await usage().catch(() => null);
    planReading = false;
    // A failed read keeps the last limits: they carry their own reset times (the old screen's rule). Kept before any
    // follow-up read, so a failed follow-up cannot lose it.
    if (r?.status === 200) {
      plan = r.body?.limits ?? null; planRead = Date.now();
      for (const [id, row] of Object.entries(plan ?? {})) if (WINDOWS.some(([key]) => row?.[key])) rows[id] = row;
      for (const id of plan?.signedOut ?? []) delete rows[id];
    }
    // Each chat's context size as the daemon counts it: Claude's capped at its auto-compact window (server.mjs usageNow).
    if (r?.status === 200) capped = new Map((r.body?.contexts ?? []).map(c => [c.conversation, Number(c.size) || 0]));
    emit();
    if (planAgain) return readPlan();
    planNext(watching ? USAGE_EVERY : 2 * USAGE_EVERY + 1);
  };
  const onShown = () => { if (watching && !globalThis.document.hidden) readPlan(); }; // a phone's page comes back with no focus event
  // The plan windows' one schedule: the next read in ms (a read for any other reason replaces it). With no watcher
  // left it is the reading running out (limits), which the page is told, so a menu drawn from it is drawn again.
  const planNext = ms => {
    if (planTimer) { clearTimeout(planTimer); timers.delete(planTimer); }
    planTimer = wait(() => { planTimer = null; if (watching) readPlan(); else emit(); }, ms);
  };

  const windows = agent => WINDOWS.flatMap(([key, label, mins]) => {
    const w = rows[agent]?.[key]; if (!w) return [];
    const st = windowState(w), pace = paceOf(w, mins);
    return [{ id: label, label, usedPercent: st ? Math.round(st.used) : 0, pacePercent: pace ? Math.round(pace.elapsed * 100) : 0, status: pace ? PACE[pace.state] : 'under' }];
  });
  // Every artifact the chat's replies carry, newest last; a reply is parsed again only when its text grew.
  // An artifact whose reply a compact and a reload left out of the loaded events stays listed: each chat's newest 30 are
  // kept in this window's storage (the old screen's key, so its kept ones carry over) and listed before the loaded ones.
  // ponytail: this window's storage only; one this window never loaded shows once Show earlier reaches it.
  const keptOf = s => kept.get(s.id) ?? kept.set(s.id, (() => { try { const a = JSON.parse(globalThis.localStorage?.getItem('p9-artifacts:' + s.id));
    return Array.isArray(a) ? a.filter(x => typeof x?.src === 'string' && KIND_NAMES[x.kind]) : []; } catch { return []; } })()).get(s.id);
  const artifactsOf = s => {
    const rows = new Map(), loaded = s.events.filter(e => e.t === 'agent').flatMap(e => {
      const c = arts.get(e); if (c?.n === e.text?.length) return c.list;
      const list = artifactsIn(e.text); arts.set(e, { n: e.text?.length, list }); return list;
    });
    const keep = keptOf(s), known = new Set(keep.map(artSig)), sigs = new Set(loaded.map(artSig));
    // Only the newest 30 loaded can be new: an older one pushed out stays out (no rewrite on every draw), each once.
    const fresh = loaded.slice(-30).filter(a => !known.has(artSig(a)) && known.add(artSig(a)));
    if (fresh.length) {
      // Kept in the order last sent: one sent again moves to newest, so it is not pushed out before newer ones.
      const recent = new Map();
      for (const a of loaded.slice(-30)) { recent.delete(artSig(a)); recent.set(artSig(a), a); }
      keep.splice(0, keep.length, ...keep.filter(k => !recent.has(artSig(k))), ...[...recent.values()].map(({ kind, lang, mode, title, src }) => ({ kind, lang, mode, title, src })));
      keep.splice(0, Math.max(0, keep.length - 30));
      try { globalThis.localStorage?.setItem('p9-artifacts:' + s.id, JSON.stringify(keep)); } catch {} // full storage: listed while loaded
    }
    for (const a of [...keep.filter(a => !sigs.has(artSig(a))), ...loaded]) {
      // One row per title, at its newest send; its versions oldest first, and a version sent again moves to newest.
      const sig = artSig(a), was = rows.get(a.title) ?? [];
      rows.delete(a.title); rows.set(a.title, [...was.filter(v => artSig(v) !== sig), a]);
    }
    return Array.from(rows.values(), (versions, i) => { const a = versions.at(-1); return { id: 'art-' + i, title: a.title, kind: KIND_NAMES[a.kind] ?? a.kind, detail: a.lang, open: a, versions }; });
  };
  // The Changes tab (the old screen's chat-files.mjs list): one row per file a finished edit call wrote, newest write first,
  // with what the writes did (kindOf), the lines added and removed, and each write's line diff for the diff view (changeDiff).
  // A renamed file keeps its old path (from), as Create PR still removes it.
  const changesOf = s => {
    const by = new Map();
    for (const e of s.events) if (e.t === 'tool' && e.status === 'completed' && e.files) for (const f of e.files) {
      const ws = by.get(f.path) ?? []; by.delete(f.path); by.set(f.path, [...ws, f]);
    }
    const base = String(s.cwd || s.folder || '');
    return [...by].reverse().map(([path, ws]) => {
      const kind = kindOf(ws), from = ws.findLast(w => w.from)?.from;
      return { id: 'chg-' + path, path, name: changeName(path, base), kind, ...linesOf(ws),
        line: ws.at(-1).line ?? 1, deleted: kind === 'Deleted', ...(from && { from }), diffs: ws.map(w => w.diff ?? null) };
    });
  };
  const newest = (s, mid) => (s.mruns || []).find(r => r.macro === mid);
  // An idle row's line: a command changed outside P9 says so and what it runs (it asks before running: live-store's
  // toggleMacro), else how its last run ended.
  const noteOf = (m, run) => m.kind === 'command' && m.trusted === false ? { note: 'Changed outside P9: ' + m.command, warn: true }
    : !run ? {} : run.state === 'failed' ? { note: (run.why === 'launch' ? 'Could not start' : 'Failed') + (run.code != null ? ' · exit ' + run.code : ''), warn: true }
    : { note: RUN_LABEL[run.state] ?? run.state, warn: run.state === 'lost' };

  return {
    // The card's rows for the open chat, starting any read it still needs.
    view(s) {
      if (!s?.loaded) return null;
      viewed = s.id;
      if (s.project && (!lists.has(s.project) || listStale.has(s.project))) readList(s.project);
      if (!runsRead.has(s.id)) readRuns(s.id);
      if (!s.folderAsked) readFolder(s); // again when its project changes (applyEvent clears it)
      const g = git.get(s.id), st = g?.st;
      if (!g || gitStale.has(s.id)) readGit(s.id);
      const p = prOne(s.id); if (p.due) { p.due = false; readPr(s.id); }
      const sync = st?.branch ? [st.ahead && '↑' + st.ahead, st.behind && '↓' + st.behind].filter(Boolean).join(' ') : '';
      const now = Date.now(), defs = lists.get(s.project)?.macros ?? [];
      const runRow = run => ({ state: RUN_LABEL[run.state], ...(run.started && { elapsed: ageOf(run.started, now) }) });
      return {
        // goal: null until the chat's runs are read (no box yet), then its text ('' for none).
        goal: s.goalLine ?? null,
        macros: [...defs.map(m => {
          const run = newest(s, m.id), on = LIVE.includes(run?.state);
          // key: the macro's own key (NextApp binds it on the open chat); shortcut: its hint on the row.
          return { id: m.id, title: m.name, shortcut: m.key ? keyHint(m.key) : '', ...(m.key && { key: m.key }), running: on, ...(run && { output: true }), ...(m.url && { url: m.url }), ...(on ? runRow(run) : noteOf(m, run)) };
        }),
        // A run whose macro was removed keeps running on the daemon: its row stays, with its Stop, until it ends.
        ...(s.mruns || []).filter(r => LIVE.includes(r.state) && !defs.some(m => m.id === r.macro))
          .map(r => ({ id: r.macro, title: r.name || 'Removed macro', shortcut: '', running: true, output: true, ...runRow(r) }))],
        macrosRead: !s.project || lists.has(s.project), // false: a macro not in the list may still come
        // The card's notes under Macros, as the old card's: no terminal service for command macros, a macros file P9 read only in part.
        macroNotes: [s.mrefused && defs.some(m => m.kind === 'command') && NEED_TMUX, lists.get(s.project)?.damaged && DAMAGED].filter(Boolean),
        // The git actions' input (next/git-actions.tsx): the status as the daemon gave it, and the action out.
        git: { st: st ?? null, run: gitRun.get(s.id) ?? null, pr: prShown(s.id) },
        // cacheFrom: the cache clock's start (helpers.mjs cacheFrom, shared with the old screen); absent = no clock.
        usage: { ...(s.context?.size > 0 && { contextPercent: Math.round(s.context.used / Math.min(s.context.size, capped.get(s.id) || Infinity) * 100) }), ...(cacheFrom(s) !== undefined && { cacheFrom: cacheFrom(s) }), windows: s.profile ? [] : windows(s.agent) }, // a profile chat runs on another provider's plan: Context only
        artifacts: artifactsOf(s),
        changes: changesOf(s),
        workspace: {
          folder: s.cwd || s.folder || '',
          hasGit: !!st, branch: st ? st.branch ?? 'Detached HEAD' : s.branch ?? null,
          status: st ? [st.files.length ? st.files.length + (st.more ? '+' : '') + ' changed' : 'Clean working tree', sync].filter(Boolean).join(' · ')
            : gitFailed.has(s.id) ? 'Could not read git status' : !g ? 'Reading git…' : GIT_LINE[g.error] ?? 'Git status unavailable',
          scripts: [],
        },
      };
    },
    // A run started or a macro's message recorded (applyEvent's macroList): the list's Last run changed, read it again.
    // The shown list stays until the new one lands, so the rows never blank.
    macroList(s) { if (s.project) readList(s.project); },
    usage() { planAt = 0; readPlan(); },
    // A chat's turn ended (its turn-end event, open or not): the agent may have changed files or added a macro. Other chats
    // may share its checkout, so every chat's git is read again when next shown (only the open one is drawn).
    // The chat's git repository folder changed (pickRepo): its git rows are read again.
    gitMoved(s) { gitStale.add(s.id); emit(); },
    turnEnded(s) { for (const id of gitSeen) gitStale.add(id); gitStale.add(s.id); if (s.project) listStale.add(s.project); },
    // The card shows the plan windows: read them now if older than a minute, then each minute, until unwatched.
    watch() {
      // The first watcher reads now if the last read is a minute old, else waits out the rest of the minute.
      if (watching++ === 0 && !planReading) { const age = Date.now() - planAt; if (age >= USAGE_EVERY) readPlan(); else planNext(USAGE_EVERY - age); }
      if (watching === 1) globalThis.document?.addEventListener?.('visibilitychange', onShown);
      let on = true;
      return () => { if (on && (on = false, --watching === 0)) { globalThis.document?.removeEventListener?.('visibilitychange', onShown); planNext(planRead + 2 * USAGE_EVERY + 1 - Date.now()); } };
    },
    // The window came back, or the store rebuilt its chats: the branch, the files and the macros may have changed outside
    // P9 (the store marks the folders due itself), and a rebuilt chat holds no macro runs until they are read again.
    refresh() {
      runsRead.clear();
      for (const id of gitSeen) gitStale.add(id);
      for (const pid of lists.keys()) listStale.add(pid); planAt = 0; readPlan(); emit();
    },
    // A deleted chat's kept artifacts go from memory and this window's storage (else storage fills and other saves fail).
    forget(id) { kept.delete(id); panelTabs.forget(id); try { globalThis.localStorage?.removeItem('p9-artifacts:' + id); } catch {} },
    stop() { off = true; globalThis.document?.removeEventListener?.('visibilitychange', onShown); for (const t of timers) clearTimeout(t); timers.clear(); },
    // A git action on a chat's folder: one at a time; the answer's status replaces the shown one and the
    // folder is read again. Resolves with the daemon's answer, or null when one is already out.
    async gitAct(s, act, label) {
      if (gitRun.has(s.id)) return null;
      gitRun.set(s.id, label); emit();
      let r = await call('gitAct', { id: s.id, act }).catch(() => null);
      if (!r?.status) r = { status: 503, body: { error: 'daemon-unavailable' } };
      gitRun.delete(s.id);
      if (r.status === 200 && r.body?.git) git.set(s.id, { st: r.body.git });
      // Merged, marked ready or refused, or a PR opened: the PR is read again (new commits, a closed PR, checks that changed).
      if (!/^confirm-/.test(r.body?.error ?? '') && (act.action === 'merge' || act.action === 'ready' || (act.action === 'open-pr' && r.status === 200))) prOne(s.id).pr = null;
      gitStale.add(s.id); emit();
      return r;
    },
    // Something changed on GitHub: the open chat's PR is asked for again, another's when it is opened.
    githubMoved() { for (const [id, p] of prs) if (p.at) { if (id === viewed) readPr(id); else p.due = true; } },
    // The menu opened: the status and the PR are read again.
    gitPr(s) { prOne(s.id).wanted = true; gitStale.add(s.id); emit(); },
    // View PR asks GitHub again and gives only that answer's link, so a remote repointed since the menu drew never opens
    // the old repository's PR, and a checkout switched while GitHub answers opens nothing.
    async viewPr(s) {
      const id = s.id, p = prOne(id), was = prKey(git.get(id)?.st), seen = viewPr(git.get(id)?.st, prShown(id)).url; p.moved = false;
      await readPr(id, true); while (p.reading) await new Promise(r => later(r, 100));
      const st = git.get(id)?.st;
      if (p.moved || prKey(st) !== was) return { why: 'The branch changed while GitHub answered. Nothing was opened; look again.' };
      const v = viewPr(st, p.pr);
      if (v.disabled) return { why: v.why };
      if (v.url !== seen) return { why: `The pull request changed while GitHub answered: it is now #${p.pr.pr.number}. Nothing was opened; look again.` };
      return { url: v.url };
    },
    // The last plan reading, for a switch's check of where an agent stands (switch-store.mjs).
    // Only while fresh: it is read again only while the Usage card is drawn, and an old one would keep an agent off
    // in the model menu after its window reset or it signed in.
    limits: () => Date.now() - planRead < 2 * USAGE_EVERY ? plan : null,
    // The sidebar row's PR mark (prMark), kept while a re-read is out: no flicker.
    prMark(id) { const st = git.get(id)?.st; return st ? prMark(prFor(st, prs.get(id)?.pr)) : null; },
    macro: (s, id) => lists.get(s.project)?.macros.find(m => m.id === id) ?? null,
    macros: s => lists.get(s.project)?.macros ?? [],
    // A macro saved (m) or deleted (gone: its id) from /next's form: the list takes the daemon's answer at once,
    // so Save and run runs the rev just saved, and is read again at the next draw (a save can take a role from another).
    macroSaved(pid, m, gone) {
      const l = lists.get(pid);
      if (l) l.macros = gone ? l.macros.filter(x => x.id !== gone) : l.macros.some(x => x.id === m.id) ? l.macros.map(x => x.id === m.id ? m : x) : [...l.macros, m];
      listStale.add(pid);
    },
    run: (s, mid) => { const r = newest(s, mid); return LIVE.includes(r?.state) ? r : null; },
    // The newest run of a macro (live or ended), for its Output.
    lastRun: (s, mid) => newest(s, mid) ?? null,
  };
}

// A changed file's writes as one read-only diff (the old screen's openChange): each write's line diff, oldest first.
export const changeDiff = diffText;
// A changed file's name in the list: its path under the chat's folder, else as written. A Windows folder's paths compare with /
// (fwd: there a backslash is a separator; on Linux it stays part of a name).
export const changeName = (path, base) => { const W = { ws: base || null }, b = fwd(base, W).replace(/\/+$/, ''), p = fwd(path, W);
  return b && p.startsWith(b + '/') ? p.slice(b.length + 1) : p; };
