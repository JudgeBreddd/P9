// Each live chat's unsent box (its words, attached files and quote chips) kept in this browser's IndexedDB, so a reload,
// an app the phone killed or a sign-in gives it back. IndexedDB, not localStorage: four photos can pass localStorage's
// 5 MB. A box's words and quotes are one record and its files another, written only when the files list itself changed,
// so typing beside a photo never copies the photo again. A box with nothing in it is removed. Never throws: a browser
// without storage keeps the box in memory only.
const DB = 'p9-next-drafts', STORE = 'chats', FILES = 'files';

// Resolves true once the transaction on one store completed, false when it failed or there is no storage.
function store(name, mode, use) {
  return new Promise((resolve) => {
    let open;
    try { open = indexedDB.open(DB, 2); } catch { return resolve(false); }
    open.onupgradeneeded = () => { const db = open.result; for (const n of [STORE, FILES]) if (!db.objectStoreNames.contains(n)) db.createObjectStore(n); };
    open.onerror = () => resolve(false);
    open.onsuccess = () => {
      const db = open.result;
      try {
        const tx = db.transaction(name, mode);
        use(...[].concat(name).map((n) => tx.objectStore(n)));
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
// A box emptied by a send is marked here at once (localStorage writes before the call returns), and the mark goes
// when storage has deleted it. A page killed before that delete lands reads the box back on load: one still the same as
// its mark is the one sent, so it is dropped and not offered again. A box changed since then is kept.
const CLEARED = 'p9-next-drafts-cleared';
const marks = () => { try { return JSON.parse(localStorage.getItem(CLEARED)) || {}; } catch { return {}; } };
const mark = (id, sig) => { try { const m = marks(); if (sig) m[id] = sig; else delete m[id]; localStorage.setItem(CLEARED, JSON.stringify(m)); } catch { /* no storage: as before */ } };
const markOf = (words, files) => words + JSON.stringify((files || []).map((f) => f.name));
export async function readKept() {
  const all = {};
  await store([STORE, FILES], 'readonly', (s, f) => {
    const req = s.openCursor();
    req.onsuccess = () => { const c = req.result; if (!c) return; if (c.value && typeof c.value.text === 'string') all[c.key] = { ...c.value }; c.continue(); };
    const fr = f.openCursor();
    fr.onsuccess = () => { const c = fr.result; if (!c) return; if (Array.isArray(c.value)) (all[`\0${c.key}`] = c.value); c.continue(); };
  });
  const out = {}, cleared = marks(), sent = [];
  for (const [id, { files: _, ...d }] of Object.entries(all)) {
    if (id.startsWith('\0')) continue;
    const own = all[`\0${id}`];
    if (own) d.files = own;
    const sig = sigOf(d);
    if (sig && cleared[id] === markOf(sig.words, sig.files)) { sent.push(id); continue; }
    if (cleared[id]) mark(id, null);
    out[id] = d;
    if (sig) last.set(id, { words: sig.words, files: sig.files });
  }
  // The 0.1.8 phone page kept one chat's unsent words as p9-draft ({id, text}). It comes in once, as this chat's box. A
  // box /next already holds for that chat is newer (typed after the update) and wins. The old key goes even when the box
  // store refused the write: from here the box owns the words, and a key left behind would bring them back after a send.
  // ponytail: 0.1.8's p9-mission-draft and its IndexedDB p9-attached photos are not brought in (Mission and attaching moved).
  let old = null;
  try { old = JSON.parse(localStorage.getItem('p9-draft') ?? 'null'); } catch { /* unreadable: dropped below */ }
  if (old !== null) {
    const ok = typeof old?.id === 'string' && typeof old.text === 'string' && old.text.trim() && !(old.id in out) && !(old.id in all);
    if (ok) { await store(STORE, 'readwrite', (s) => s.put({ text: old.text, chips: [] }, old.id)); out[old.id] = { text: old.text }; last.set(old.id, { words: sigOf(out[old.id]).words, files: null }); }
    try { localStorage.removeItem('p9-draft'); } catch { /* storage refused: read again next load, where the box wins */ }
  }
  // A mark whose box storage no longer holds is spent: the delete landed but the page died before clearing it. Left,
  // it would drop a later unsent box with the same words.
  for (const id of Object.keys(cleared)) if (!(id in all)) mark(id, null);
  // A sent box read back is deleted again, by itself: a whole writeKept here could undo a box typed while this read ran.
  for (const id of sent) void Promise.all([store(STORE, 'readwrite', (s) => s.delete(id)), store(FILES, 'readwrite', (f) => f.delete(id))])
    .then(([w, f]) => { if (w && f && !last.has(id)) mark(id, null); });
  return out;
}

// Writes only what changed since the last write was started, so a write never waits behind another (a page being
// left gets its write in at once, even while a big photo is still being stored). Transactions on a store run in the order
// they were made, so a later write lands after an earlier one. Words and files are written apart: a file over the quota
// never loses the words beside it. Failed words are written again with the next change; a failed files list is not tried
// again until the box's files change (each try would copy every photo again).
// ponytail: a files list that failed for another reason (the page closing mid-write) also waits for the next files change.
export function writeKept(drafts) {
  const writes = [];
  for (const id of new Set([...Object.keys(drafts), ...last.keys()])) {
    const sig = sigOf(drafts[id]), was = last.get(id);
    if (!sig) {
      if (!was) continue;
      last.delete(id);
      mark(id, markOf(was.words, was.files));
      // one store each, so the words' delete never waits behind a big photo still being stored
      writes.push(Promise.all([store(STORE, 'readwrite', (s) => s.delete(id)), store(FILES, 'readwrite', (f) => f.delete(id))])
        .then(([w, f]) => { if (w && f) mark(id, null); else if (!last.has(id)) last.set(id, { words: null, files: false }); }));
      continue;
    }
    const words = was?.words !== sig.words, files = (was?.files ?? null) !== sig.files;
    if (!words && !files) continue;
    last.set(id, { words: sig.words, files: sig.files });
    if (words) writes.push(store(STORE, 'readwrite', (s) => s.put({ text: sig.text, chips: [], ...(sig.quotes.length && { quotes: sig.quotes }) }, id))
      .then((ok) => { const now = last.get(id); if (!ok && now?.words === sig.words) now.words = null; }));
    if (files) writes.push(store(FILES, 'readwrite', (f) => (sig.files ? f.put(strip(sig.files), id) : f.delete(id))));
  }
  return Promise.all(writes);
}

// The 0.1.8 phone page's kept workspace file (p9-file-draft), or null: one from a Mission note (root) or an outside folder
// (place) is not one /next can open, so it reads as none. The phone opens on Files for it and Files takes it in.
export function oldFileDraft() {
  let old = null;
  try { old = JSON.parse(localStorage.getItem('p9-file-draft') ?? 'null'); } catch { return null; }
  return typeof old?.path === 'string' && typeof old.hash === 'string' && typeof old.text === 'string' && old.root == null && old.place == null ? old : null;
}
