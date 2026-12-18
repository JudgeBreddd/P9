// Each live chat's unsent box (its words, attached files and quote chips) kept in this browser's IndexedDB, so a reload,
// an app the phone killed or a sign-in gives it back. IndexedDB, not localStorage: four photos can pass localStorage's
// 5 MB. A box's words and quotes are one record and its files another, written only when the files list itself changed,
// so typing beside a photo never copies the photo again. A box with nothing in it is removed. Never throws: a browser
// without storage keeps the box in memory only.
const DB = 'p9-next-drafts', STORE = 'chats', FILES = 'files';

// Resolves true once the transaction completed, false when it failed or there is no storage.
function store(mode, use) {
  return new Promise((resolve) => {
    let open;
    try { open = indexedDB.open(DB, 2); } catch { return resolve(false); }
    open.onupgradeneeded = () => { const db = open.result; for (const n of [STORE, FILES]) if (!db.objectStoreNames.contains(n)) db.createObjectStore(n); };
    open.onerror = () => resolve(false);
    open.onsuccess = () => {
      const db = open.result;
      try {
        const tx = db.transaction([STORE, FILES], mode);
        use(tx.objectStore(STORE), tx.objectStore(FILES));
        tx.oncomplete = () => { db.close(); resolve(true); };
        tx.onerror = tx.onabort = () => { db.close(); resolve(false); };
      } catch { db.close(); resolve(false); }
    };
  });
}

// Never a handed-back mark or a held message (those belong to the send that made them).
const strip = (xs) => (xs ?? []).map(({ back: _, ...x }) => x);
// What a box is, to tell a change: its words and quotes as text (both small), its files by the list itself (a box's
// files list is replaced, never changed in place, so the same list is the same files).
const sigOf = (d) => {
  const text = d?.text ?? '', quotes = strip(d?.quotes), files = d?.files?.length ? d.files : null;
  return text.trim() || quotes.length || files ? { words: JSON.stringify([text, quotes]), files, text, quotes } : null;
};

// last: what storage holds, by chat (files: the list written, or null for none).
const last = new Map();
export async function readKept() {
  const all = {};
  await store('readonly', (s, f) => {
    const req = s.openCursor();
    req.onsuccess = () => { const c = req.result; if (!c) return; if (c.value && typeof c.value.text === 'string') all[c.key] = { ...c.value }; c.continue(); };
    const fr = f.openCursor();
    fr.onsuccess = () => { const c = fr.result; if (!c) return; if (Array.isArray(c.value)) (all[`\0${c.key}`] = c.value); c.continue(); };
  });
  const out = {};
  for (const [id, { files: _, ...d }] of Object.entries(all)) {
    if (id.startsWith('\0')) continue;
    const own = all[`\0${id}`];
    if (own) d.files = own;
    out[id] = d;
    const sig = sigOf(d);
    if (sig) last.set(id, { words: sig.words, files: sig.files });
  }
  return out;
}

// Writes only what changed since storage last took it; what was written counts once its transaction completed, so a
// failed write (a full disk) is tried again on the next change instead of being counted as done. One write at a time, each
// against what the one before it stored; each chat in its own transaction, so one chat's file over the quota never keeps
// another chat's change (a send's delete) from being stored.
let queue = Promise.resolve();
export function writeKept(drafts) {
  return (queue = queue.then(() => writeNow(drafts)).catch(() => {}));
}
function writeNow(drafts) {
  const changes = [];
  for (const id of new Set([...Object.keys(drafts), ...last.keys()])) {
    const sig = sigOf(drafts[id]), was = last.get(id);
    if (!sig) { if (was) changes.push([id, null, true, true]); continue; }
    const words = was?.words !== sig.words, files = (was?.files ?? null) !== sig.files;
    if (words || files || !was) changes.push([id, sig, words || !was, files]);
  }
  return Promise.all(changes.map(([id, sig, words, files]) => store('readwrite', (s, f) => {
    if (!sig) { s.delete(id); f.delete(id); return; }
    if (words) s.put({ text: sig.text, chips: [], ...(sig.quotes.length && { quotes: sig.quotes }) }, id);
    if (files) sig.files ? f.put(strip(sig.files), id) : f.delete(id);
  }).then((ok) => { if (ok) sig ? last.set(id, { words: sig.words, files: sig.files }) : last.delete(id); })));
}
