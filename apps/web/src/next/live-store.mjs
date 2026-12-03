// /next's live chats: the daemon's chat list, its projects, and each opened chat's newest events, read through the
// window's bridge (window.p9.chat, via liveCall) and rebuilt by the same applyEvent the old Chat screen uses. Everything
// not wired yet (send, Stop, approve, macros, models, usage, the Workspace card) still comes from base, the seeded fake
// store, until its own PR (MIGRATION-PLAN.md, Phase 3 Part 2). Same shape as the fake store, so NextApp reads either.
import { applyEvent, TAIL, tailed, earlierAsk, earlierEvents, prependPage, senderName } from '../chat-events.mjs';
import { liveCall } from '../live-call.mjs';

const NAMES = { claude: 'Claude', codex: 'Codex' };
const two = n => String(n).padStart(2, '0');
const hhmm = at => { const d = new Date(at); return `${two(d.getHours())}:${two(d.getMinutes())}`; };
// The list's short age, as the fake store writes it: now, 5m, 3h, 2d.
export const ago = (at, now = Date.now()) => {
  const m = Math.floor((now - at) / 60000);
  return !at || m < 1 ? 'now' : m < 60 ? `${m}m` : m < 1440 ? `${Math.floor(m / 60)}h` : `${Math.floor(m / 1440)}d`;
};
const stepStatus = s => s === 'completed' ? 'done' : s === 'failed' ? 'error' : 'running';

// One chat's rebuilt events as /next's messages: a run of tool rows is one steps group; notices, warnings, errors and
// reports are a divider line; an approval or a question is an ask (answered in PR 3). ponytail: thoughts and the plan
// are not drawn yet.
// titleOf(id): a chat's title now, for a sender that left no title.
export function toMessages(s, titleOf = () => null) {
  const out = [], author = NAMES[s.agent] ?? s.agent;
  let steps = null;
  s.events.forEach((e, i) => {
    const id = `${s.id}:${i}`;
    if (e.t === 'tool') {
      const step = { id: String(e.id ?? id), label: e.title, status: stepStatus(e.status), ...(e.output && { output: e.output }) };
      if (steps) steps.steps.push(step); else out.push(steps = { id, role: 'steps', steps: [step] });
      return;
    }
    if (e.t === 'thought' || e.t === 'plan') return;
    steps = null;
    if (e.t === 'user') {
      const attached = [...(e.files ?? []).map(f => f?.name ?? 'file'), ...(e.images ?? []).map((_, k) => `picture ${k + 1}`)];
      // Not the user's own words: a note or a message from another chat or from P9, named as the old screen names it.
      const who = e.ask || e.info || e.from, by = who ? senderName(who, e.fromTitle, titleOf) : null;
      out.push({ id, role: 'user', text: e.text ?? '', ...(by && { author: by }), ...(e.at && { time: hhmm(e.at) }), ...(attached.length && { attached }) });
    } else if (e.t === 'agent') out.push({ id, role: 'assistant', author, text: e.text ?? '', ...(e.at && { time: hhmm(e.at) }) });
    else if (['notice', 'warn', 'error', 'report'].includes(e.t)) out.push({ id, role: 'steps', divider: e.text });
    else if (e.t === 'approval' || e.t === 'question') out.push({ id, role: 'assistant', author, text: '', ask: { question: e.title, options: (e.options ?? []).map(o => o[1]) } });
  });
  return out;
}

// A chat from the daemon's list, its events not read yet (the old screen's stubOf, the fields /next draws). named: the
// title stays over the agent's. waiting: an ask not answered yet; turn or unprompted: a run is going (the daemon's state
// 'turn', or a run nobody prompted). Its events, once loaded or as they come, keep both current.
const stubOf = c => ({ id: c.id, agent: c.provider, title: c.title, named: !!c.named, project: c.project ?? null, folder: c.folder ?? '',
  created: c.created, state: c.state ?? 'idle', used: c.used, pinned: !!c.pinned, archived: !!c.archived, goal: c.goal ?? null,
  pending: c.waiting ? 'question' : null, working: c.state === 'turn' || !!c.unprompted, events: [], loaded: false });
// The old screen's words for a read P9 refused or never answered.
const why = r => r?.body?.error === 'daemon-outdated' ? 'P9 is out of date. Update or restart it. Retrying…'
  : r?.status === 401 || r?.status === 403 ? `P9 refused this window (${r.body?.error || 'HTTP ' + r.status}). Retrying…`
  : r?.body?.error ? `Cannot load chats (${r.body.error}). Retrying…` : 'Cannot reach P9. Retrying…';

export function createLiveStore(base, chat = globalThis.window?.p9?.chat) {
  const chats = new Map(), listeners = new Set();
  let projects = [], active = null, cursor = 0, error = null, stopped = false, projectsRead = null;
  const call = (action, body) => liveCall(chat, action, body).then(x => x.r, () => ({}));
  const pause = ms => new Promise(res => setTimeout(res, ms));
  const order = () => [...chats.values()].sort((a, b) => (b.used ?? b.created ?? 0) - (a.used ?? a.created ?? 0));
  // One way a chat is opened, by a click, at startup or when the open one is deleted: shown, then its events read.
  // Picked for you: the newest chat not archived, else the newest.
  const pick = () => order().find(s => !s.archived)?.id ?? order()[0]?.id ?? null;
  const show = id => { active = id; emit(); if (id) load(chats.get(id)); };
  // Live events only (a history replay never deletes the chat it is reading).
  const on = { deleted: s => { chats.delete(s.id); if (active === s.id) queueMicrotask(() => show(pick())); } };
  const state = s => s.pending ? 'needs-review' : s.working ? 'running' : ['stopped', 'moved'].includes(s.state) ? 'stopped' : 'idle';
  const thread = s => ({
    id: s.id, title: s.title || 'New chat', agent: NAMES[s.agent] ?? s.agent, model: s.model ?? '', projectId: s.project,
    projectName: projects.find(p => p.id === s.project)?.name ?? (s.project ? 'Project' : 'No project'), branch: s.branch ?? '',
    updated: ago(s.used ?? s.created), state: state(s), pinned: !!s.pinned, archived: !!s.archived,
    goal: s.goal?.objective ? { title: s.goal.objective, steps: [] } : null,
    messages: s.id === active && s.loaded ? toMessages(s, id => chats.get(id)?.title) : [], loading: s.id === active && !s.loaded,
    loadError: s.id === active ? s.loadError ?? null : null, more: s.id === active && !!s.loaded && s.more !== undefined,
    earlierError: s.id === active ? s.earlierError ?? null : null, pages: s.pages ?? 0, // pages: Show earlier pages put in front
  });
  const getState = () => ({ ...base.getState(), chats: order().map(thread), activeChatId: active, projects, live: { error } });
  const emit = () => { const snap = getState(); for (const fn of listeners) fn(snap); };

  // One live event: a new chat comes in as loaded (it has no history); an event for a chat being read is also kept to
  // apply again on top of what the read returns. An unopened chat takes events too (title, pin, archive, working),
  // trimmed to the tail. Projects are read again when a chat's project may have changed (the old screen's rule).
  const take = ev => {
    if (ev.type === 'project' || ev.type === 'deleted' || (ev.type === 'created' && ev.data?.project)) loadProjects();
    if (ev.type === 'created') { const d = ev.data ?? {}; if (!chats.has(ev.conversation)) chats.set(ev.conversation, { ...stubOf({ id: ev.conversation, ...d, created: ev.at }), loaded: true }); return; }
    const s = chats.get(ev.conversation); if (!s) return;
    if (s.reading) s.buf.push(ev);
    try { applyEvent(s, ev, null, on); } catch {}
    if (!s.loaded && s.events.length > TAIL) s.events.splice(0, s.events.length - TAIL);
  };
  // A chat's newest TAIL events up to the live cursor, then what came in while they loaded, on a fresh copy that keeps
  // the list's fields (title, named, pin, archive, project, the asks and run it said were open; its history and the
  // events after it update them). more: the daemon left older events out (tailed). A failed read keeps trying and says why.
  const load = async s => {
    if (!s || s.reading || s.loaded) return;
    s.reading = true; s.buf = [];
    const until = cursor;
    let r;
    for (;;) {
      r = await call('events', { after: 0, only: [s.id], until, tail: TAIL });
      if (chats.get(s.id) !== s || stopped) return;
      if (r?.status === 200 && Array.isArray(r.body?.events)) break;
      if (r?.status === 400) { r = null; break; } // the old screen's rule: a refused ID leaves the chat empty, not stuck
      if (s.loadError !== why(r)) { s.loadError = why(r); emit(); }
      await pause(2000);
      if (chats.get(s.id) !== s || stopped) return;
    }
    const f = { ...s, events: [], held: [], loose: undefined, early: undefined, buf: undefined, reading: false, loadError: null, loaded: true };
    tailed(f, r?.body ?? { events: [] });
    for (const ev of r?.body.events ?? []) try { applyEvent(f, ev, null, {}); } catch {}
    if (s.goal !== undefined) f.goal = s.goal; // the list's goal is newer than an older one in the tail (the old screen's rule)
    for (const ev of s.buf) try { applyEvent(f, ev, null, {}); } catch {}
    if (chats.get(s.id) === s) chats.set(s.id, f);
    emit();
  };
  // Show earlier (the old screen's, chat-events.mjs): the TAIL events before the oldest one loaded go in front of what is
  // drawn. A failed read keeps the transcript and the button and says why; a reload meanwhile drops the page.
  const earlier = async s => {
    if (s.fetching) return;
    s.fetching = true; s.earlierError = null; const from = s.more;
    const r = await call('events', earlierAsk(s));
    s.fetching = false;
    if (chats.get(s.id) !== s || stopped || s.more !== from) return;
    if (r?.status !== 200 || !Array.isArray(r.body?.events)) { s.earlierError = why(r).replace('Retrying…', 'Press Show earlier to try again.'); emit(); return; }
    const old = { ...stubOf({ id: s.id, provider: s.agent }), loaded: true };
    for (const ev of earlierEvents(s, r.body)) try { applyEvent(old, ev, old, {}); } catch {}
    // An older page holds no open asks: one still open is in the newest events, and an answer below this page would
    // never reach its approval here, which would come back as Needs your decision.
    old.events = old.events.filter(e => e.t !== 'approval' && e.t !== 'question');
    prependPage(s, old);
    tailed(s, r.body);
    s.pages = (s.pages ?? 0) + 1;
    emit();
  };
  // The daemon's projects, read again when they may have changed; a failed read keeps the last list and tries again.
  const loadProjects = () => projectsRead ||= (async () => {
    for (;;) {
      const r = await call('projects', {});
      if (stopped) break;
      if (r?.status === 200 && Array.isArray(r.body?.projects)) { projects = r.body.projects.filter(p => !p.archived).map(p => ({ id: p.id, name: p.name, folder: p.folder })); emit(); break; }
      await pause(2000);
    }
    projectsRead = null;
  })();
  const run = async () => {
    // The head cursor first, then the list: any event after the head applies on top of the list's chats (the old jump's order).
    for (;;) {
      const head = await call('events', { after: 0, only: [], tail: TAIL }), l = await call('list', {});
      if (stopped) return;
      if (head?.status === 200 && l?.status === 200) {
        cursor = head.body.cursor;
        for (const c of l.body.conversations ?? []) chats.set(c.id, stubOf(c));
        break;
      }
      error = why(head?.status === 200 ? l : head); emit();
      await pause(2000);
    }
    error = null;
    loadProjects();
    show(pick());
    // The live poll: a failed one says so above the chat (what is drawn stays) until one goes through.
    while (!stopped) {
      const r = await call('events', { after: cursor, wait: 8000 });
      if (stopped) return;
      if (r?.status !== 200 || !Array.isArray(r.body?.events)) { if (error !== why(r)) { error = why(r); emit(); } await pause(2000); continue; }
      const was = error; error = null;
      for (const ev of r.body.events) take(ev);
      cursor = r.body.cursor;
      if (r.body.events.length || was) emit();
    }
  };

  return {
    ...base,
    subscribe(fn) { listeners.add(fn); const off = base.subscribe(() => emit()); return () => { listeners.delete(fn); off(); }; },
    getState,
    selectChat(chatId) { if (!chats.has(chatId)) return false; show(chatId); return true; },
    showEarlier(chatId) { const s = chats.get(chatId); if (s?.loaded && s.more !== undefined) earlier(s); },
    listChats: () => order().map(thread),
    // Not wired yet (PR 3): nothing is sent, stopped or answered from /next's live chats.
    sendMessage: () => null,
    toggleThreadState: () => false,
    answerApproval: () => false,
    start() { run(); return this; },
    stop() { stopped = true; },
  };
}
