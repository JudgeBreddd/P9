// Bounded local cache for phone /next: paints the chat list and newest tail of recent chats immediately on reopen
// over slow cellular links while fresh data syncs behind it. Cleared on sign-out, 401, or device lock (phone-chat.mjs).
const KEY = 'p9-phone-cache-v1';
const MAX_CHATS = 5;
const MAX_EVENTS = 40;
const MAX_CHARS = 300_000;

export function clearPhoneCache() {
  try { globalThis.localStorage?.removeItem(KEY); } catch {}
}

export function readPhoneCache() {
  try {
    const raw = globalThis.localStorage?.getItem(KEY);
    if (!raw) return null;
    const data = JSON.parse(raw);
    if (data?.v !== 1 || !Array.isArray(data.conversations)) return null;
    return data;
  } catch { return null; }
}

const slimConv = (c) => c.archived
  ? { id: c.id, archived: true, provider: c.provider, title: c.title, created: c.created, used: c.used, said: c.said, project: c.project }
  : { id: c.id, provider: c.provider, title: c.title, named: c.named, state: c.state, created: c.created, used: c.used, said: c.said, raised: c.raised, pinned: c.pinned, project: c.project, folder: c.folder, archived: false, parent: c.parent, preview: c.preview, waiting: c.waiting, askable: c.askable, prWake: c.prWake, front: c.front, goal: c.goal, profile: c.profile };

export function writePhoneCache({ active, conversations, tails }) {
  try {
    if (!globalThis.localStorage) return;
    const keepTails = {};
    const entries = Object.entries(tails || {}).slice(0, MAX_CHATS);
    let budget = MAX_CHARS;
    for (const [id, t] of entries) {
      if (!t || !Array.isArray(t.events)) continue;
      const trimmed = { events: t.events.slice(-MAX_EVENTS), more: t.more ?? undefined };
      const size = JSON.stringify(trimmed).length;
      if (size <= budget) { keepTails[id] = trimmed; budget -= size; }
    }
    const payload = JSON.stringify({ v: 1, at: Date.now(), active: active ?? null, conversations: (conversations ?? []).map(slimConv), tails: keepTails });
    if (payload.length <= MAX_CHARS + 80_000) globalThis.localStorage.setItem(KEY, payload);
  } catch {}
}
