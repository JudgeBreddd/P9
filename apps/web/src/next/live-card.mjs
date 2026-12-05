// /next's card on a live chat (MIGRATION-PLAN.md, Phase 3 Part 2 PR 5b): the open chat's project macros and its runs, the
// plan windows and the context meter, the chat's folder and git status, and the artifacts its replies carry. The reads are
// the old card's (macro-card.mjs, git-card.mjs, mission-view.mjs) through the same bridge actions; the rows are the fake
// store's shapes, so NextApp draws either. Reads start when the card is drawn (view), as the old card's do.
import { mergeRun } from '../chat-events.mjs';
import { folderTakes, paceOf, windowState, countdown } from '../helpers.mjs';
import { artifactsIn, KIND_NAMES } from '../artifact.mjs';

const LIVE = ['starting', 'running', 'ending'];
const PACE = { ahead: 'over', on: 'on', headroom: 'under' };
// The card's two windows (its checklist says "Usage (5h, 7d)"). ponytail: an account's other windows (daily, budget, per
// model) are left out here; the full Usage page moves over on its own row.
const WINDOWS = [['fiveHour', '5h', 300], ['sevenDay', '7d', 10080]];
const RETRY = 15000, USAGE_EVERY = 60000;

// call: the store's bridge call; usage: window.p9.usage; chat: id -> the chat now (a read replaces the object);
// emit: draw again; later: setTimeout.
export function liveCard({ call, usage, chat, emit, later = setTimeout }) {
  const lists = new Map(), git = new Map(), runsRead = new Set(), arts = new WeakMap();
  const reading = new Set();
  let plan = null, planAt = 0, planReading = false;
  // One read per key at a time. A failed read holds its key for RETRY, then the next draw reads again; a done one is kept
  // in its own map (lists, runsRead, folderAsked, git), so the draw does not ask again.
  const once = (key, go) => {
    if (reading.has(key)) return;
    reading.add(key);
    go().catch(() => false).then(ok => { if (ok) reading.delete(key); else later(() => { reading.delete(key); emit(); }, RETRY); emit(); });
  };
  const readList = pid => once('macros:' + pid, async () => {
    const r = await call('macros', { id: pid });
    if (r?.status === 200 && Array.isArray(r.body?.macros)) { lists.set(pid, { macros: r.body.macros, damaged: !!r.body.damaged }); return true; }
    return false;
  });
  const readRuns = id => once('runs:' + id, async () => {
    const r = await call('macroRuns', { id });
    if (r?.status !== 200 || !Array.isArray(r.body?.runs)) return false;
    const s = chat(id); if (s) for (const run of r.body.runs) mergeRun(s, run);
    runsRead.add(id); return true;
  });
  // A read answers with a 'folder' event too; the cursor decides which one shows (folderTakes).
  const readFolder = id => once('folder:' + id, async () => {
    const r = await call('chatFolder', { id }), s = chat(id);
    if (r?.status === 200 && s && folderTakes(r.body?.cursor, s.folderAt)) { s.folderAt = r.body.cursor; s.cwd = r.body.folder ?? 'Folder unavailable'; s.branch = r.body.branch ?? null; }
    if (s && r?.status === 200) s.folderAsked = true;
    return r?.status === 200;
  });
  // Only a real status shows the git rows (git-card.mjs): no folder, no repository or a failed read hides them. A daemon
  // that did not answer (503) is read again after RETRY; anything else waits for the turn's end.
  const readGit = id => once('git:' + id, async () => {
    const r = await call('gitStatus', { id });
    if (!r?.status || r.status === 503) return false;
    git.set(id, { st: r.status === 200 && Array.isArray(r.body?.files) ? r.body : null, working: !!chat(id)?.working });
    return true;
  });
  const readPlan = async () => {
    if (planReading || !usage) return;
    planReading = true; planAt = Date.now();
    const r = await usage().catch(() => null);
    planReading = false;
    // A failed read keeps the last limits: they carry their own reset times (the old screen's rule).
    if (r?.status === 200) plan = r.body?.limits ?? null;
    emit();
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
  }).map((a, i) => ({ id: 'art-' + i, title: a.title, kind: KIND_NAMES[a.kind] ?? a.kind, detail: a.lang }));
  const newest = (s, mid) => (s.mruns || []).find(r => r.macro === mid);

  return {
    // The card's rows for the open chat, starting any read it still needs.
    view(s) {
      if (!s?.loaded) return null;
      if (Date.now() - planAt > USAGE_EVERY) readPlan();
      if (s.project && !lists.has(s.project)) readList(s.project);
      if (!runsRead.has(s.id)) readRuns(s.id);
      if (!s.folderAsked) readFolder(s.id); // again when its project changes (applyEvent clears it)
      const g = git.get(s.id);
      // The turn ended: the agent may have changed files.
      if (!g || g.working && !s.working) readGit(s.id); else g.working = !!s.working;
      const st = g?.st, now = Date.now();
      const sync = st?.branch ? [st.ahead && '↑' + st.ahead, st.behind && '↓' + st.behind].filter(Boolean).join(' ') : '';
      return {
        macros: (lists.get(s.project)?.macros ?? []).map(m => {
          const run = newest(s, m.id), on = LIVE.includes(run?.state);
          return { id: m.id, title: m.name, shortcut: m.key ?? '', running: on, ...(on && run.started && { elapsed: countdown(now - run.started) }) };
        }),
        usage: { ...(s.context?.size > 0 && { contextPercent: Math.round(s.context.used / s.context.size * 100) }), windows: windows(s.agent) },
        artifacts: artifactsOf(s),
        workspace: {
          folder: s.cwd && s.cwd !== 'Folder unavailable' ? s.cwd : s.folder ?? '',
          hasGit: !!st, branch: st ? st.branch ?? 'Detached HEAD' : s.branch ?? null,
          status: st ? [st.files.length ? st.files.length + (st.more ? '+' : '') + ' changed' : 'Clean working tree', sync].filter(Boolean).join(' · ') : 'No git repository',
          scripts: [],
        },
      };
    },
    // A run started or a macro's message recorded (applyEvent's macroList): the list's Last run changed, read it again.
    // The shown list stays until the new one lands, so the rows never blank.
    macroList(s) { if (s.project) readList(s.project); },
    usage() { planAt = 0; readPlan(); },
    macro: (s, id) => lists.get(s.project)?.macros.find(m => m.id === id) ?? null,
    run: (s, mid) => { const r = newest(s, mid); return LIVE.includes(r?.state) ? r : null; },
  };
}
