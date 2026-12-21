// What the 0.1.8 phone page left in this browser, read after the update. Loaded only when it left something, so
// /next's startup carries none of it.
import { STORE, last, sigOf, store } from './kept-drafts.mjs';

// The 0.1.8 phone page kept one chat's unsent words as p9-draft ({id, text}). It comes in once, as this chat's box. A
// box /next already holds for that chat is newer (typed after the update) and wins. The old key goes first, even when
// the box store then refuses the write: from here the box owns the words, and a key left behind would bring them back
// after a send. An unreadable key goes too.
// ponytail: 0.1.8's p9-mission-draft and its IndexedDB p9-attached photos are not brought in (Mission and attaching moved).
export async function oldDraft(out, all) {
  const raw = localStorage.getItem('p9-draft');
  localStorage.removeItem('p9-draft');
  let o = null;
  try { o = JSON.parse(raw); } catch { return; }
  if (typeof o?.id !== 'string' || typeof o.text !== 'string' || !o.text.trim() || o.id in out || o.id in all) return;
  await store(STORE, 'readwrite', (s) => s.put({ text: o.text, chips: [] }, o.id));
  out[o.id] = { text: o.text };
  last.set(o.id, { words: sigOf(out[o.id]).words, files: null });
}

// A UUID-shaped FNV-1a hash (the daemon takes only UUID operation IDs). ponytail: not random, so only for 0.1.8's entries.
const hashId = (t) => { let h = ''; for (let k = 0; k < 4; k++) { let x = 0x811c9dc5 ^ k; for (let j = 0; j < t.length; j++) x = Math.imul(x ^ t.charCodeAt(j), 16777619); h += (x >>> 0).toString(16).padStart(8, '0'); }
  return h.replace(/^(.{8})(.{4})(.{4})(.{4})/, '$1-$2-$3-$4-'); };

// The operation ID a queue entry 0.1.8 kept goes under. 0.1.8's phone ({qid, text}) sent each under the ID p9-pending
// holds for its exact request, so that one, unless it is marked used. Otherwise (a 0.1.8 desktop string, or a phone
// entry it never sent) one made from its qid.
export function oldOp(id, { qid, ...body }) {
  let p;
  try { p = JSON.parse(localStorage.getItem('p9-pending'))?.['/chat/' + encodeURIComponent(id) + '/prompt\n' + JSON.stringify({ ...body, when: 'queue' })]; } catch { /* unreadable: made from its qid */ }
  return typeof p?.id === 'string' && !p.used ? p.id : hashId(qid);
}
