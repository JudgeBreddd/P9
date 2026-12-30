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

// last: what storage holds, by record (files: the list written, or null for none).
export const last = new Map();
// What a read found, by record, until the page has it (landed): in `last` before that, a write of the boxes on screen would
// take each one for a box emptied since, and delete it.
export const found = new Map();
export function landed() { for (const [key, box] of found) last.set(key, box); found.clear(); }
// Words typed while a chat's older ones are not in its box yet are a record of their own, never written over those: the
// chat's ID with this window's mark behind it, which begins with the time. The next page puts them after the older ones.
export const MINE = '\n' + Date.now().toString(36) + Math.random().toString(36).slice(2);
export const chatOf = (key) => key.split('\n')[0];
// The box a record's words went into, noted once, as they go, until that box is stored. One not noted is its own box's.
const whose = new Map();
export const goes = (key, id) => { if (key !== id && last.has(key)) whose.set(key, id); };
// A box emptied by a send is marked here at once (localStorage writes before the call returns), and the mark goes
// when storage has deleted it. A page killed before that delete lands reads the box back on load: one still the same as
// its mark is the one sent, so it is dropped and not offered again. A box changed since then is kept.
const CLEARED = 'p9-next-drafts-cleared';
const marks = () => { try { return JSON.parse(localStorage.getItem(CLEARED)) || {}; } catch { return {}; } };
const mark = (id, sig) => { try { const m = marks(); if (sig) m[id] = sig; else delete m[id]; localStorage.setItem(CLEARED, JSON.stringify(m)); } catch { /* no storage: as before */ } };
const markOf = (words, files) => words + JSON.stringify((files || []).map((f) => f.name));
// One store each, so the words' delete never waits behind a big photo still being stored.
const drop = (id) => Promise.all([STORE, FILES].map((n) => store(n, 'readwrite', (s) => s.delete(id)))).then((all) => all.every(Boolean));
export async function readKept() {
  // The marks from before this page wrote any (one it makes while the read runs is not this read's to clear), and below
  // those from after the read: a box sent meanwhile, here or in another tab, was still read.
  const all = {}, cleared = marks();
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
    if (cleared[id]) mark(id, null);
    out[id] = d;
    if (sig) found.set(id, { words: sig.words, files: sig.files });
  }
  // The 0.1.8 phone page's unsent words (old-phone.mjs), loaded only when it left some.
  try { if (localStorage.getItem('p9-draft') != null) await (await import('./old-phone.mjs')).oldDraft(out, all); } catch { /* no storage, or not loaded: read again next load */ }
  // A sent box read back is deleted again. So is what may be left of one no longer there: its files, which would go with the
  // next unsent words (not with words stored since, from 0.1.8 or by another window), and its mark, which would drop a later
  // unsent box with the same words.
  const files = (id) => store([STORE, FILES], 'readwrite', (s, f) => { const r = s.count(id); r.onsuccess = () => { if (!r.result) f.delete(id); }; });
  const unmark = (id) => (ok) => { if (ok && !last.has(id)) mark(id, null); };
  for (const id of sent) void drop(id).then(unmark(id));
  for (const id of Object.keys(cleared)) if (!(id in all)) void files(id).then(unmark(id));
  return out;
}

// Writes only what changed since the last write was started, so a write never waits behind another (a page being
// left gets its write in at once, even while a big photo is still being stored). Transactions on a store run in the order
// they were made, so a later write lands after an earlier one. Words and files are written apart: a file over the quota
// never loses the words beside it. Failed words are written again with the next change; a failed files list is not tried
// again until the box's files change (each try would copy every photo again): it is marked lost, and each write until then
// answers false for it. Resolves to one answer per write, false for what storage did not take.
// ponytail: a files list that failed for another reason (the page closing mid-write) also waits for the next files change.
// waits: a box's older words are not in it yet, so what it has is stored apart. A record that went into a box is deleted in
// the transaction that writes the box, so a page killed there has all apart or all in one.
export function writeKept(drafts, waits) {
  const writes = [];
  for (const id of new Set([...whose.values(), ...Object.keys(drafts), ...[...last.keys()].map(chatOf)])) {
    const apart = waits(id), key = apart ? id + MINE : id, sig = sigOf(drafts[id]), was = last.get(key);
    const from = [...last].filter(([k]) => k !== key && (whose.get(k) ?? (apart || k !== id + MINE ? null : id)) === id);
    if (!sig) {
      for (const [k, box] of was ? [[key, was], ...from] : from) {
        last.delete(k); whose.delete(k);
        mark(k, markOf(box.words, box.files));
        writes.push(drop(k).then((ok) => { if (ok) mark(k, null); else if (!last.has(k)) last.set(k, { words: null, files: false }); }));
      }
      continue;
    }
    const words = was?.words !== sig.words, files = (was?.files ?? null) !== sig.files, lost = !files && !!was?.lost;
    const putWords = (s) => s.put({ text: sig.text, chips: [], ...(sig.quotes.length && { quotes: sig.quotes }), ...(sig.names.length && { names: sig.names }) }, key);
    const putFiles = (f) => (sig.files ? f.put(strip(sig.files), key) : f.delete(key));
    if (lost) writes.push(false);
    if (!words && !files && !from.length) continue;
    for (const [k] of from) { last.delete(k); whose.delete(k); }
    last.set(key, { words: sig.words, files: sig.files, ...(lost && { lost }) });
    // Refused (a file over the quota), all is still apart, and the next write joins the words without the files. One sent since is deleted.
    if (from.length) writes.push(store([STORE, FILES], 'readwrite', (s, f) => { putWords(s); if (files) putFiles(f); for (const [k] of from) { s.delete(k); f.delete(k); } }).then((ok) => {
      const now = last.get(key), back = ok ? [] : from.filter(([k]) => !last.has(k));
      if (!ok && now) { now.words = null; if (sig.files && now.files === sig.files) now.lost = true; }
      for (const [k, b] of back) if (now) { last.set(k, b); whose.set(k, id); } else void drop(k);
      return ok;
    }));
    else {
      if (words) writes.push(store(STORE, 'readwrite', putWords).then((ok) => { const now = last.get(key); if (!ok && now?.words === sig.words) now.words = null; return ok; }));
      if (files) writes.push(store(FILES, 'readwrite', putFiles).then((ok) => { const now = last.get(key); if (!ok && now?.files === sig.files) now.lost = true; return ok; }));
    }
  }
  return Promise.all(writes);
}

// The 0.1.8 phone page's kept workspace file (p9-file-draft), or null: one from a Mission note (root) or an outside folder
// (place) is not one /next can open, so it reads as none. The phone opens on Files for it and Files takes it in.
export function oldFileDraft() {
  try { const o = JSON.parse(localStorage.getItem('p9-file-draft')); if (typeof o.path == 'string' && typeof o.hash == 'string' && typeof o.text == 'string' && o.root == null && o.place == null) return o; } catch { /* none, or unreadable */ }
  return null;
}
