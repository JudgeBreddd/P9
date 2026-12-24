// Links between two chats: the user names a chat with @ in a message, and the two chats' agents may then read, ask and
// message each other, across projects (SECURITY.md § Delegate, "Linked chats"). Only chat.mjs's prompt(), for the user's own
// message, makes one; it goes when the user removes it, or either chat is archived or deleted.
// Kept in prefs under link:<a>:<b>, the two IDs sorted, as { at, n, stopped, wake }. n: messages between the two since the user last
// wrote in either (the loop guard, delegate.mjs). stopped: the user stopped them; nothing goes until the user writes again.
// wake: the ends whose next message may start the other when it is stopped, one each, given by the user's @ (delegate.mjs, wakeFirst).
export const LINK_ROUNDS = 6;
const keyOf = (a, b) => 'link:' + [a, b].sort().join(':');

// chatOf(id): the chat's row (parent, archived). emit: the ledger's event, one 'link' on each of the two chats.
export function createLinks({ db, chatOf, emit }) {
  const read = (a, b) => { try { return JSON.parse(db.prepare('SELECT value FROM prefs WHERE key = ?').get(keyOf(a, b))?.value ?? 'null'); } catch { return null; } };
  const write = (a, b, value) => db.prepare('INSERT INTO prefs (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(keyOf(a, b), JSON.stringify(value));
  const ends = (key) => [key.slice(5, 41), key.slice(42)]; // two 36-character IDs
  const keys = () => db.prepare("SELECT key FROM prefs WHERE key >= 'link:' AND key < 'link;'").all().map((r) => r.key);
  const of = (id) => keys().map(ends).filter((pair) => pair.includes(id)).map(([a, b]) => (a === id ? b : a));
  const above = (id, top) => { for (let at = chatOf(id)?.parent, n = 0; at && n < 50; at = chatOf(at)?.parent, n += 1) if (at === top) return true; return false; };
  const goneHooks = new Set(), wordHooks = new Set();
  const told = (a, b, on) => { for (const [id, other] of [[a, b], [b, a]]) if (chatOf(id)) emit(id, 'link', { chat: other, title: chatOf(other)?.title ?? null, on }); };
  const gone = (a, b) => { told(a, b, false); for (const hook of goneHooks) { try { hook(a, b); } catch {} } };
  return {
    of,
    // Whether top started id, at any depth.
    above,
    // Every chat's links in one read, the newest first, for the chat list.
    all: (prefs) => { const map = new Map(), at = (value) => { try { return JSON.parse(value).at ?? 0; } catch { return 0; } }; for (const [key] of [...prefs].filter(([key]) => key.startsWith('link:')).sort((x, y) => at(y[1]) - at(x[1]))) { const [a, b] = ends(key); map.set(a, [...(map.get(a) ?? []), b]); map.set(b, [...(map.get(b) ?? []), a]); } return map; },
    // Linked, and neither started the other: a lead and its worker keep the rules they have.
    peer: (a, b) => read(a, b) !== null && !above(a, b) && !above(b, a),
    // true when it is new (the agent is told once).
    add(a, b) { if (read(a, b)) return false; write(a, b, { at: Date.now(), n: 0 }); told(a, b, true); return true; },
    remove(a, b) { if (!db.prepare('DELETE FROM prefs WHERE key = ?').run(keyOf(a, b)).changes) return false; gone(a, b); return true; },
    // Archive and delete: the rows go in the caller's own write; what it returns is called after that write, and tells.
    drop(id) { const others = of(id); for (const other of others) db.prepare('DELETE FROM prefs WHERE key = ?').run(keyOf(id, other)); return () => { for (const other of others) gone(id, other); }; },
    gone: (hook) => goneHooks.add(hook),
    onWord: (hook) => wordHooks.add(hook),
    // The loop guard. count adds to n (-1: a message not taken after all). word: the user wrote in this chat.
    state: read,
    count(a, b, by) { const it = read(a, b); if (it) write(a, b, { ...it, n: Math.max(0, it.n + by) }); },
    set(a, b, change) { const it = read(a, b); if (it) write(a, b, { ...it, ...change }); },
    // The user named the other with @, now or again: the next message each way may wake a stopped one. woke: that one went.
    grant(a, b) { this.set(a, b, { wake: [a, b] }); },
    woke(from, to) { const it = read(from, to); if (it?.wake?.includes(from)) write(from, to, { ...it, wake: it.wake.filter((x) => x !== from) }); },
    word(id) { for (const other of of(id)) { const it = read(id, other); if (it.n || it.stopped) write(id, other, { at: it.at, n: 0, ...(it.wake && { wake: it.wake }) }); for (const hook of wordHooks) hook(id, other); } },
  };
}
