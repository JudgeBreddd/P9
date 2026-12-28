// Bounded local cache for phone /next: paints the chat list and newest tail of recent chats immediately on reopen
// over slow cellular links while fresh data syncs behind it. Cleared on sign-out, 401, or device lock (phone-chat.mjs).
const KEY = 'p9-phone-cache-v1';
const MAX_CHATS = 5;
const MAX_EVENTS = 40;
const MAX_CHARS = 300_000;
const MAX_NAME = 120; // a project's name, as the daemon caps it (server projects.mjs)

export function clearPhoneCache() {
  try { globalThis.localStorage?.removeItem(KEY); } catch {}
}

// While P9 is locked, and once the page is signed out, nothing is saved until P9 gives a good answer to a request sent after that.
let asked = 0, shutAt = -1;
export const phoneAsked = () => ++asked;
export function shutPhoneCache() { shutAt = asked; clearPhoneCache(); }
export function openPhoneCache(request) { if (request > shutAt) shutAt = -1; }

// What a row draws as words. A list changed by hand can hold anything there, and an object breaks the page: it is left out.
const WORDS = ['title', 'projectName', 'projectIcon', 'projectColor'];

export function readPhoneCache() {
  try {
    const raw = globalThis.localStorage?.getItem(KEY);
    if (!raw) return null;
    const data = JSON.parse(raw);
    if (data?.v !== 1 || !Array.isArray(data.conversations)) return null;
    for (const c of data.conversations) for (const k of WORDS) if (typeof c?.[k] !== 'string') delete c?.[k];
    return data;
  } catch { return null; }
}

// project: its name, and its icon's and colour's names, as a chat's row draws them.
const slimConv = (c, project) => c.archived
  ? { id: c.id, archived: true, provider: c.provider, title: c.title, created: c.created, used: c.used, said: c.said, project: c.project, ...project }
  : { id: c.id, provider: c.provider, title: c.title, named: c.named, state: c.state, created: c.created, used: c.used, said: c.said, raised: c.raised, pinned: c.pinned, project: c.project, folder: c.folder, archived: false, parent: c.parent, preview: c.preview, waiting: c.waiting, askable: c.askable, prWake: c.prWake, front: c.front, goal: c.goal, profile: c.profile, ...project };

export function writePhoneCache({ active, conversations, tails }) {
  try {
    if (!globalThis.localStorage || shutAt >= 0) return;
    const keepTails = {};
    const entries = Object.entries(tails || {}).slice(0, MAX_CHATS);
    let budget = MAX_CHARS;
    for (const [id, t] of entries) {
      if (!t || !Array.isArray(t.events)) continue;
      const trimmed = { events: t.events.slice(-MAX_EVENTS), more: t.more ?? undefined };
      const size = JSON.stringify(trimmed).length;
      if (size <= budget) { keepTails[id] = trimmed; budget -= size; }
    }
    // With the projects' names, icons and colours, else without them: they never cost the list its place.
    for (const names of [true, false]) {
      const payload = JSON.stringify({ v: 1, at: Date.now(), active: active ?? null, conversations: (conversations ?? []).map((c) => slimConv(c, names && { projectName: c.projectName?.slice(0, MAX_NAME) || undefined, projectIcon: c.projectIcon, projectColor: c.projectColor })), tails: keepTails });
      if (payload.length <= MAX_CHARS + 80_000) try { return globalThis.localStorage.setItem(KEY, payload); } catch {}
    }
  } catch {}
}
