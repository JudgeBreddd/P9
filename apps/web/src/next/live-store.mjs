// /next's live chats: the daemon's chat list, its projects, and each opened chat's newest events, read through the
// window's bridge (window.p9.chat, via liveCall) and rebuilt by the same applyEvent the old Chat screen uses. Everything
// not wired yet (send, Stop, approve, macros, models, usage, the Workspace card) still comes from base, the seeded fake
// store, until its own PR (MIGRATION-PLAN.md, Phase 3 Part 2). Same shape as the fake store, so NextApp reads either.
import { applyEvent } from '../chat-events.mjs';
import { liveCall } from '../live-call.mjs';

// The newest events an opened chat loads (the old screen's TAIL). ponytail: no Show earlier on /next yet.
export const TAIL = 200;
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
export function toMessages(s) {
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
      out.push({ id, role: 'user', text: e.text ?? '', ...(e.at && { time: hhmm(e.at) }), ...(attached.length && { attached }) });
    } else if (e.t === 'agent') out.push({ id, role: 'assistant', author, text: e.text ?? '', ...(e.at && { time: hhmm(e.at) }) });
    else if (['notice', 'warn', 'error', 'report'].includes(e.t)) out.push({ id, role: 'steps', divider: e.text });
    else if (e.t === 'approval' || e.t === 'question') out.push({ id, role: 'assistant', author, text: '', ask: { question: e.title, options: (e.options ?? []).map(o => o[1]) } });
  });
  return out;
}

// A chat from the daemon's list, its events not read yet (the old screen's stubOf, the fields /next draws).
const stubOf = c => ({ id: c.id, agent: c.provider, title: c.title, project: c.project ?? null, folder: c.folder ?? '', created: c.created,
  state: c.state ?? 'idle', used: c.used, pinned: !!c.pinned, archived: !!c.archived, goal: c.goal ?? null, events: [], loaded: false });

export function createLiveStore(base, chat = globalThis.window?.p9?.chat) {
  const chats = new Map(), listeners = new Set();
  let projects = [], active = null, cursor = 0, error = null, stopped = false;
  const call = (action, body) => liveCall(chat, action, body).then(x => x.r, () => ({}));
  const pause = ms => new Promise(res => setTimeout(res, ms));
  const on = { deleted: s => { chats.delete(s.id); if (active === s.id) active = order()[0]?.id ?? null; } };
  const order = () => [...chats.values()].sort((a, b) => (b.used ?? b.created ?? 0) - (a.used ?? a.created ?? 0));
  const state = s => s.pending ? 'needs-review' : s.working ? 'running' : ['stopped', 'moved'].includes(s.state) ? 'stopped' : 'idle';
  const thread = s => ({
    id: s.id, title: s.title || 'New chat', agent: NAMES[s.agent] ?? s.agent, model: s.model ?? '', projectId: s.project,
    projectName: projects.find(p => p.id === s.project)?.name ?? (s.project ? 'Project' : 'No project'), branch: s.branch ?? '',
    updated: ago(s.used ?? s.created), state: state(s), pinned: !!s.pinned, archived: !!s.archived,
    goal: s.goal?.objective ? { title: s.goal.objective, steps: [] } : null,
    messages: s.id === active && s.loaded === true ? toMessages(s) : [], loading: s.id === active && s.loaded !== true,
  });
  const getState = () => ({ ...base.getState(), chats: order().map(thread), activeChatId: active, projects, live: { error } });
  const emit = () => { const snap = getState(); for (const fn of listeners) fn(snap); };

  // One live event: a new chat comes in as loaded (it has no history); an event for a chat still loading is kept to
  // apply again on top of its history. An unopened chat takes events too (title, pin, archive, working), trimmed to the tail.
  const take = ev => {
    if (ev.type === 'created') { const d = ev.data ?? {}; if (!chats.has(ev.conversation)) chats.set(ev.conversation, { ...stubOf({ id: ev.conversation, ...d, created: ev.at }), loaded: true }); return; }
    const s = chats.get(ev.conversation); if (!s) return;
    if (s.loaded === 'loading') s.buf.push(ev);
    try { applyEvent(s, ev, null, on); } catch {}
    if (!s.loaded && s.events.length > TAIL) s.events.splice(0, s.events.length - TAIL);
  };
  // An opened chat's newest events up to the live cursor, then what came in while they loaded, on a fresh copy whose
  // list fields (title, pin, archive) are the ones live events kept current.
  const load = async s => {
    if (s.loaded) return;
    s.loaded = 'loading'; s.buf = [];
    const until = cursor;
    let r;
    for (;;) {
      r = await call('events', { after: 0, only: [s.id], until, tail: TAIL });
      if (chats.get(s.id) !== s || stopped) return;
      if (r?.status === 200 && Array.isArray(r.body?.events)) break;
      if (r?.status === 400) { r = null; break; } // the old screen's rule: a refused ID leaves the chat empty, not stuck
      await pause(2000);
    }
    const f = { ...s, events: [], held: [], pending: null, working: false, prompted: false, loose: undefined, buf: undefined, loaded: true };
    for (const ev of r?.body.events ?? []) try { applyEvent(f, ev, null, on); } catch {}
    for (const ev of s.buf) try { applyEvent(f, ev, null, on); } catch {}
    if (chats.get(s.id) === s) chats.set(s.id, f);
    emit();
  };
  const loadProjects = async () => {
    const r = await call('projects', {});
    if (r?.status === 200 && Array.isArray(r.body?.projects)) { projects = r.body.projects.filter(p => !p.archived).map(p => ({ id: p.id, name: p.name, folder: p.folder })); emit(); }
  };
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
      const e = (head?.status === 200 ? l : head)?.body?.error;
      error = e ? `Cannot load chats (${e}). Retrying…` : 'Cannot reach P9. Retrying…'; emit();
      await pause(2000);
    }
    error = null;
    active = order().find(s => !s.archived)?.id ?? order()[0]?.id ?? null;
    emit();
    loadProjects();
    if (active) load(chats.get(active));
    while (!stopped) {
      const r = await call('events', { after: cursor, wait: 8000 });
      if (stopped) return;
      if (r?.status !== 200 || !Array.isArray(r.body?.events)) { await pause(2000); continue; }
      for (const ev of r.body.events) take(ev);
      cursor = r.body.cursor;
      if (r.body.events.length) emit();
    }
  };

  return {
    ...base,
    subscribe(fn) { listeners.add(fn); const off = base.subscribe(() => emit()); return () => { listeners.delete(fn); off(); }; },
    getState,
    selectChat(chatId) { const s = chats.get(chatId); if (!s) return false; active = chatId; emit(); load(s); return true; },
    listChats: () => order().map(thread),
    // Not wired yet (PR 3): nothing is sent, stopped or answered from /next's live chats.
    sendMessage: () => null,
    toggleThreadState: () => false,
    answerApproval: () => false,
    start() { run(); return this; },
    stop() { stopped = true; },
  };
}
