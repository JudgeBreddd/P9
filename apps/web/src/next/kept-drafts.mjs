// Each live chat's unsent box (its words, attached files and quote chips) kept in this browser's IndexedDB, so a reload,
// an app the phone killed or a sign-in gives it back. IndexedDB, not localStorage: four photos can pass localStorage's
// 5 MB. A box with nothing in it is removed. Never throws: a browser without storage keeps the box in memory only.
const DB = 'p9-next-drafts', STORE = 'chats';

function store(mode, use) {
  return new Promise((resolve) => {
    let open;
    try { open = indexedDB.open(DB, 1); } catch { return resolve(null); }
    open.onupgradeneeded = () => open.result.createObjectStore(STORE);
    open.onerror = () => resolve(null);
    open.onsuccess = () => {
      const db = open.result, tx = db.transaction(STORE, mode), out = use(tx.objectStore(STORE));
      tx.oncomplete = () => { db.close(); resolve(out?.result ?? null); };
      tx.onerror = tx.onabort = () => { db.close(); resolve(null); };
    };
  });
}

// What is kept of a box: never a handed-back mark or a held message (those belong to the send that made them).
export const keptOf = (d) => {
  const text = d?.text ?? '', files = (d?.files ?? []).map(({ back: _, ...f }) => f), quotes = (d?.quotes ?? []).map(({ back: _, ...q }) => q);
  return text.trim() || files.length || quotes.length ? { text, chips: [], ...(files.length && { files }), ...(quotes.length && { quotes }) } : null;
};

export async function readKept() {
  const all = {};
  await store('readonly', (s) => {
    const req = s.openCursor();
    req.onsuccess = () => { const c = req.result; if (!c) return; if (c.value && typeof c.value.text === 'string') all[c.key] = c.value; c.continue(); };
  });
  return all;
}

// Writes only the chats whose box changed since the last write (last: what was written, by chat).
const last = new Map();
export function writeKept(drafts) {
  const changes = [];
  for (const id of new Set([...Object.keys(drafts), ...last.keys()])) {
    const kept = keptOf(drafts[id]), was = last.get(id) ?? null;
    if (JSON.stringify(kept) === JSON.stringify(was)) continue;
    changes.push([id, kept]);
    if (kept) last.set(id, kept); else last.delete(id);
  }
  if (!changes.length) return Promise.resolve();
  return store('readwrite', (s) => { for (const [id, kept] of changes) kept ? s.put(kept, id) : s.delete(id); });
}
// The boxes read at start count as written.
export const seenKept = (all) => { for (const [id, d] of Object.entries(all)) last.set(id, d); };
