// Each live chat's unsent box (its words, attached files and quote chips) kept in this browser's IndexedDB, so a reload,
// an app the phone killed or a sign-in gives it back. IndexedDB, not localStorage: four photos can pass localStorage's
// 5 MB. A box's words and quotes are one record and its files another, written only when the files list itself changed,
// so typing beside a photo never copies the photo again. A box with nothing in it is removed. Never throws: a browser
// without storage keeps the box in memory only.
import { namesIn } from './at-names.mjs';

const DB = 'p9-next-drafts', FILES = 'files';
export const STORE = 'chats';

// Resolves true once the transaction on one store completed, false when it failed or there is no storage.
export function store(name, mode, use) {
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
export const sigOf = (d) => {
  const text = d?.text ?? '', names = namesIn(text, d?.names ?? []), quotes = strip(d?.quotes), files = d?.files?.length ? d.files : null;
  return text.trim() || quotes.length || files ? { words: JSON.stringify([text, quotes, ...(names.length ? [names] : [])]), files, text, quotes, names } : null;
};

// last: what storage holds, by chat (files: the list written, or null for none).
export const last = new Map();
// What a read found, by chat, until its boxes are on screen (landed): in `last` before that, a write of the boxes on screen
// would take each one for a box emptied since, and delete it. emptied: the boxes this page itself deleted from storage.
export const found = new Map();
export const emptied = new Set();
// The boxes readKept gave are on screen. One typed in while the read ran was written already: only the files storage may
// still hold from before are unknown. One typed in and sent meanwhile left storage empty, so its kept box is written again.
export function landed() {
  for (const [id, box] of found) {
    const now = last.get(id);
    if (now) now.files ||= false; else if (!emptied.has(id)) last.set(id, box);
  }
  found.clear();
}
// A box emptied by a send is marked here at once (localStorage writes before the call returns), and the mark goes
// when storage has deleted it. A page killed before that delete lands reads the box back on load: one still the same as
// its mark is the one sent, so it is dropped and not offered again. A box changed since then is kept.
const CLEARED = 'p9-next-drafts-cleared';
const marks = () => { try { return JSON.parse(localStorage.getItem(CLEARED)) || {}; } catch { return {}; } };
const mark = (id, sig) => { try { const m = marks(); if (sig) m[id] = sig; else delete m[id]; localStorage.setItem(CLEARED, JSON.stringify(m)); } catch { /* no storage: as before */ } };
const markOf = (words, files) => words + JSON.stringify((files || []).map((f) => f.name));
export async function readKept() {
  // The marks from before this page wrote any (one it makes while the read runs is not this read's to clear), and below
  // those from after the read: a box sent meanwhile, here or in another tab, was still read.
  const all = {}, cleared = marks(), spent = (id) => { if (last.has(id) || !emptied.has(id)) mark(id, null); };
  await store([STORE, FILES], 'readonly', (s, f) => {
    const req = s.openCursor();
    req.onsuccess = () => { const c = req.result; if (!c) return; if (c.value && typeof c.value.text === 'string') all[c.key] = { ...c.value }; c.continue(); };
    const fr = f.openCursor();
    fr.onsuccess = () => { const c = fr.result; if (!c) return; if (Array.isArray(c.value)) (all[`\0${c.key}`] = c.value); c.continue(); };
  });
  const out = {}, sent = [], now = marks();
  for (const [id, { files: _, ...d }] of Object.entries(all)) {
    if (id.startsWith('\0')) continue;
    const own = all[`\0${id}`];
    if (own) d.files = own;
    const sig = sigOf(d);
    if (sig && [cleared[id], now[id]].includes(markOf(sig.words, sig.files))) { sent.push(id); continue; }
    if (cleared[id]) spent(id);
    out[id] = d;
    if (sig) found.set(id, { words: sig.words, files: sig.files });
  }
  // The 0.1.8 phone page's unsent words (old-phone.mjs), loaded only when it left some.
  try { if (localStorage.getItem('p9-draft') != null) await (await import('./old-phone.mjs')).oldDraft(out, all); } catch { /* no storage, or not loaded: read again next load */ }
  // A mark whose box storage no longer holds is spent: the delete landed but the page died before clearing it. Left,
  // it would drop a later unsent box with the same words.
  for (const id of Object.keys(cleared)) if (!(id in all)) spent(id);
  // A sent box read back is deleted again, unless this page has written new words over it: then only its files may be left.
  for (const id of sent) if (last.has(id)) { found.set(id, null); spent(id); } else void Promise.all([store(STORE, 'readwrite', (s) => s.delete(id)), store(FILES, 'readwrite', (f) => f.delete(id))])
    .then(([w, f]) => { if (w && f && !last.has(id)) mark(id, null); });
  return out;
}

// Writes only what changed since the last write was started, so a write never waits behind another (a page being
// left gets its write in at once, even while a big photo is still being stored). Transactions on a store run in the order
// they were made, so a later write lands after an earlier one. Words and files are written apart: a file over the quota
// never loses the words beside it. Failed words are written again with the next change; a failed files list is not tried
// again until the box's files change (each try would copy every photo again): it is marked lost, and each write until then
// answers false for it. Resolves to one answer per write, false for what storage did not take.
// ponytail: a files list that failed for another reason (the page closing mid-write) also waits for the next files change.
export function writeKept(drafts) {
  const writes = [];
  for (const id of new Set([...Object.keys(drafts), ...last.keys()])) {
    const sig = sigOf(drafts[id]), was = last.get(id);
    if (!sig) {
      if (!was) continue;
      last.delete(id);
      emptied.add(id);
      mark(id, markOf(was.words, was.files));
      // one store each, so the words' delete never waits behind a big photo still being stored
      writes.push(Promise.all([store(STORE, 'readwrite', (s) => s.delete(id)), store(FILES, 'readwrite', (f) => f.delete(id))])
        .then(([w, f]) => { if (w && f) mark(id, null); else if (!last.has(id)) last.set(id, { words: null, files: false }); }));
      continue;
    }
    const words = was?.words !== sig.words, files = (was?.files ?? null) !== sig.files;
    if (!files && was?.lost) writes.push(false);
    if (!words && !files) continue;
    last.set(id, { words: sig.words, files: sig.files, ...(!files && was?.lost && { lost: true }) });
    if (words) writes.push(store(STORE, 'readwrite', (s) => s.put({ text: sig.text, chips: [], ...(sig.quotes.length && { quotes: sig.quotes }), ...(sig.names.length && { names: sig.names }) }, id))
      .then((ok) => { const now = last.get(id); if (!ok && now?.words === sig.words) now.words = null; return ok; }));
    if (files) writes.push(store(FILES, 'readwrite', (f) => (sig.files ? f.put(strip(sig.files), id) : f.delete(id)))
      .then((ok) => { const now = last.get(id); if (!ok && now?.files === sig.files) now.lost = true; return ok; }));
  }
  return Promise.all(writes);
}

// The 0.1.8 phone page's kept workspace file (p9-file-draft), or null: one from a Mission note (root) or an outside folder
// (place) is not one /next can open, so it reads as none. The phone opens on Files for it and Files takes it in.
export function oldFileDraft() {
  try { const o = JSON.parse(localStorage.getItem('p9-file-draft')); if (typeof o.path == 'string' && typeof o.hash == 'string' && typeof o.text == 'string' && o.root == null && o.place == null) return o; } catch { /* none, or unreadable */ }
  return null;
}
