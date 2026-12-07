// /next's card on a live chat (MIGRATION-PLAN.md, Phase 3 Part 2 PR 5b): the open chat's project macros and its runs, the
// plan windows and the context meter, the chat's folder and git status, and the artifacts its replies carry. The reads are
// the old card's (macro-card.mjs, git-card.mjs, mission-view.mjs) through the same bridge actions; the rows are the fake
// store's shapes, so NextApp draws either. Reads start when the card is drawn (view), as the old card's do.
import { mergeRun } from '../chat-events.mjs';
import { folderTakes, paceOf, windowState, ageOf } from '../helpers.mjs';
import { RUN_LABEL } from '../macro-words.mjs';
import { artifactsIn, KIND_NAMES } from '../artifact.mjs';

const LIVE = ['starting', 'running', 'ending'];
const PACE = { ahead: 'over', on: 'on', headroom: 'under' };
// The card's two windows (its checklist says "Usage (5h, 7d)"). ponytail: an account's other windows (daily, budget, per
// model) are left out here; the full Usage page moves over on its own row.
const WINDOWS = [['fiveHour', '5h', 300], ['sevenDay', '7d', 10080]];
const RETRY = 15000, USAGE_EVERY = 60000;
// The git line when there are no rows, by the daemon's answer (git-actions.mjs). Before any answer it says Reading, and
// after a read that got no answer it says so: an old status is never shown as current.
const GIT_LINE = { 'not-a-repo': 'No git repository', 'git-missing': 'Git is not installed', 'folder-unavailable': 'Folder unavailable' };

// call: the store's bridge call; usage: window.p9.usage; chat: id -> the chat now (a read replaces the object);
// emit: draw again; later: setTimeout.
export function liveCard({ call, usage, chat, emit, later = setTimeout }) {
  const lists = new Map(), git = new Map(), runsRead = new Set(), arts = new WeakMap();
  const reading = new Set(), timers = new Set();
  // gitStale (chat ids) and listStale (project ids): git and macros read again at the next draw (a turn's end, the window's
  // focus). One that goes stale while its read is out stays stale, so a read follows it; a failed read leaves it stale.
  // gitSeen: every chat whose git was asked for, read or still reading (a turn's end in a shared checkout reaches it).
  // gitFailed: chats whose last git read got no answer.
  const gitStale = new Set(), listStale = new Set(), gitSeen = new Set(), gitFailed = new Set();
  // gitRun: chat id -> the git action out (its label), one at a time per chat as on the old card.
  const gitRun = new Map();
  let plan = null, planAt = 0, planReading = false, planAgain = false, planTimer = null, watching = 0, off = false;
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
    const s = chat(id); if (s) for (const run of r.body.runs) mergeRun(s, run);
    runsRead.add(id); return true;
  });
  // The old screen's rule (chat-view.mjs chatFolder): a chat's folder is read once, marked asked before the read goes out,
  // so a project change or the window's focus during it (both clear folderAsked) reads again; overlapping answers are ordered by their
  // cursors, found or not (folderTakes). The daemon's folder event keeps it current after that. A daemon that did not
  // answer (503, no answer, or liveCall's outcome-unknown at its deadline) is asked again after RETRY; any other answer is
  // final: no folder is 'Folder unavailable'.
  const readFolder = async s => {
    const id = s.id; s.folderAsked = true;
    const r = await call('chatFolder', { id }).catch(() => null), c = chat(id);
    if (!r?.status || r.status === 503 || r.body?.error === 'outcome-unknown') { wait(() => { const c = chat(id); if (c) c.folderAsked = false; emit(); }, RETRY); return; }
    const ok = r.status === 200, at = typeof r.body?.cursor === 'number' ? r.body.cursor : undefined;
    if (c && folderTakes(at, c.folderAt)) { if (at !== undefined) c.folderAt = at; c.cwd = ok && r.body?.folder || 'Folder unavailable'; c.branch = ok && r.body?.branch || null; }
    emit();
  };
  // Only a real status shows the git rows (git-card.mjs's rule). No answer (503, none, or outcome-unknown) drops the last
  // status and says the read failed, then reads again after RETRY. Git saying the folder is gone reads the folder again,
  // so the card does not keep showing an old path as usable.
  const readGit = id => once('git:' + id, async () => {
    gitStale.delete(id); gitSeen.add(id);
    const r = await call('gitStatus', { id }).catch(() => null);
    if (!r?.status || r.status === 503 || r.body?.error === 'outcome-unknown') { git.delete(id); gitFailed.add(id); gitStale.add(id); return false; }
    gitFailed.delete(id);
    const ok = r.status === 200 && Array.isArray(r.body?.files);
    git.set(id, ok ? { st: r.body } : { error: r.body?.error });
    const s = chat(id); if (r.body?.error === 'folder-unavailable' && s && s.cwd !== 'Folder unavailable') s.folderAsked = false;
    return true;
  });
  // The plan windows are read only while the card shows them (watch) in a window on screen: when it opens, each minute, and
  // at a turn's end or the window's focus. A hidden window reads nothing; its focus reads again. A read asked for during
  // one (new limits reported) follows it.
  const readPlan = async () => {
    if (!usage || !watching || off || globalThis.document?.hidden) return;
    if (planReading) { planAgain = true; return; }
    planReading = true; planAgain = false; planAt = Date.now();
    const r = await usage().catch(() => null);
    planReading = false;
    // A failed read keeps the last limits: they carry their own reset times (the old screen's rule). Kept before any
    // follow-up read, so a failed follow-up cannot lose it.
    if (r?.status === 200) plan = r.body?.limits ?? null;
    emit();
    if (planAgain) return readPlan();
    planNext(USAGE_EVERY);
  };
  // The plan windows' one schedule: the next read in ms (a read for any other reason replaces it).
  const planNext = ms => {
    if (planTimer) { clearTimeout(planTimer); timers.delete(planTimer); }
    planTimer = wait(() => { planTimer = null; readPlan(); }, ms);
  };

  const windows = agent => WINDOWS.flatMap(([key, label, mins]) => {
    const w = plan?.[agent]?.[key]; if (!w) return [];
    const st = windowState(w), pace = paceOf(w, mins);
    return [{ id: label, label, usedPercent: st ? Math.round(st.used) : 0, pacePercent: pace ? Math.round(pace.elapsed * 100) : 0, status: pace ? PACE[pace.state] : 'under' }];
  });
  // Every artifact the chat's replies carry, newest last; a reply is parsed again only when its text grew.
  const artifactsOf = s => s.events.filter(e => e.t === 'agent').flatMap(e => {
    const c = arts.get(e); if (c?.n === e.text?.length) return c.list;
    const list = artifactsIn(e.text); arts.set(e, { n: e.text?.length, list }); return list;
  }).map((a, i) => ({ id: 'art-' + i, title: a.title, kind: KIND_NAMES[a.kind] ?? a.kind, detail: a.lang, open: a }));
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
      if (s.project && (!lists.has(s.project) || listStale.has(s.project))) readList(s.project);
      if (!runsRead.has(s.id)) readRuns(s.id);
      if (!s.folderAsked) readFolder(s); // again when its project changes (applyEvent clears it)
      const g = git.get(s.id), st = g?.st;
      if (!g || gitStale.has(s.id)) readGit(s.id);
      const sync = st?.branch ? [st.ahead && '↑' + st.ahead, st.behind && '↓' + st.behind].filter(Boolean).join(' ') : '';
      const now = Date.now(), defs = lists.get(s.project)?.macros ?? [];
      const runRow = run => ({ state: RUN_LABEL[run.state], ...(run.started && { elapsed: ageOf(run.started, now) }) });
      return {
        macros: [...defs.map(m => {
          const run = newest(s, m.id), on = LIVE.includes(run?.state);
          // ponytail: no key is shown, as /next does not run macros by key yet (the shared binding is its own row).
          return { id: m.id, title: m.name, shortcut: '', running: on, ...(on ? runRow(run) : noteOf(m, run)) };
        }),
        // A run whose macro was removed keeps running on the daemon: its row stays, with its Stop, until it ends.
        ...(s.mruns || []).filter(r => LIVE.includes(r.state) && !defs.some(m => m.id === r.macro))
          .map(r => ({ id: r.macro, title: r.name || 'Removed macro', shortcut: '', running: true, ...runRow(r) }))],
        // The git actions' input (next/git-actions.tsx): the status as the daemon gave it, and the action out.
        git: { st: st ?? null, run: gitRun.get(s.id) ?? null },
        usage: { ...(s.context?.size > 0 && { contextPercent: Math.round(s.context.used / s.context.size * 100) }), windows: windows(s.agent) },
        artifacts: artifactsOf(s),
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
    turnEnded(s) { for (const id of gitSeen) gitStale.add(id); gitStale.add(s.id); if (s.project) listStale.add(s.project); },
    // The card shows the plan windows: read them now if older than a minute, then each minute, until unwatched.
    watch() {
      // The first watcher reads now if the last read is a minute old, else waits out the rest of the minute.
      if (watching++ === 0 && !planReading) { const age = Date.now() - planAt; if (age >= USAGE_EVERY) readPlan(); else planNext(USAGE_EVERY - age); }
      let on = true;
      return () => { if (on && (on = false, --watching === 0) && planTimer) { clearTimeout(planTimer); timers.delete(planTimer); planTimer = null; } };
    },
    // The window came back: the branch, the files and the macros may have changed outside P9 (the store marks the
    // folders due itself).
    refresh() {
      for (const id of gitSeen) gitStale.add(id);
      for (const pid of lists.keys()) listStale.add(pid); planAt = 0; readPlan(); emit();
    },
    stop() { off = true; for (const t of timers) clearTimeout(t); timers.clear(); },
    // A git action on a chat's folder (git-card.mjs send): one at a time; the answer's status replaces the shown one and the
    // folder is read again. Resolves with the daemon's answer, or null when one is already out.
    async gitAct(s, act, label) {
      if (gitRun.has(s.id)) return null;
      gitRun.set(s.id, label); emit();
      let r = await call('gitAct', { id: s.id, act }).catch(() => null);
      if (!r?.status) r = { status: 503, body: { error: 'daemon-unavailable' } };
      gitRun.delete(s.id);
      if (r.status === 200 && r.body?.git) git.set(s.id, { st: r.body.git });
      gitStale.add(s.id); emit();
      return r;
    },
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
  };
}
