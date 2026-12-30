// What the 0.1.8 phone page left in this browser, read after the update. Loaded only when it left something, so
// /next's startup carries none of it.
import { STORE, emptied, found, last, sigOf, store } from './kept-drafts.mjs';

// The 0.1.8 phone page kept one chat's unsent words as p9-draft ({id, text}). It comes in once, as this chat's box. A
// box /next already holds for that chat is newer (typed after the update) and wins. The old key goes after the box is
// written, and even when the box store refused the write: from here the box owns the words, and a key left behind would
// bring them back after a send. An unreadable key goes too.
// ponytail: 0.1.8's p9-mission-draft and its IndexedDB p9-attached photos are not brought in (Mission and attaching moved).
export async function oldDraft(out, all) {
  let o = null;
  try { o = JSON.parse(localStorage.getItem('p9-draft')); } catch { /* unreadable: removed below */ }
  if (typeof o?.id === 'string' && typeof o.text === 'string' && o.text.trim() && !(o.id in out) && !(o.id in all)) {
    emptied.delete(o.id); // storage holds words for it again, so a send of them is deleted from there
    // With words typed there since the page opened, storage has those: these are put before them on screen, and written so.
    if (!last.has(o.id)) await store(STORE, 'readwrite', (s) => s.put({ text: o.text, chips: [] }, o.id));
    out[o.id] = { text: o.text };
    found.set(o.id, { words: sigOf(out[o.id]).words, files: null });
  }
  try { localStorage.removeItem('p9-draft'); } catch { /* storage refused: read again next load, where the box wins */ }
}

// A UUID-shaped FNV-1a hash (the daemon takes only UUID operation IDs). ponytail: not random, so only for 0.1.8's entries.
const hashId = (t) => { let h = ''; for (let k = 0; k < 4; k++) { let x = 0x811c9dc5 ^ k; for (let j = 0; j < t.length; j++) x = Math.imul(x ^ t.charCodeAt(j), 16777619); h += (x >>> 0).toString(16).padStart(8, '0'); }
  return h.replace(/^(.{8})(.{4})(.{4})(.{4})/, '$1-$2-$3-$4-'); };

// The operation ID a queue entry 0.1.8 kept goes under. 0.1.8's phone ({qid, text, ...}) sent each under the ID
// p9-pending holds for its exact request, and dropped that ID at any answer: one still there was in flight at the update.
// The first entry to ask takes it (oldest first, as 0.1.8 sent them), unless it is marked used; another with the same
// words gets its own. Otherwise (a 0.1.8 desktop string, or a phone entry it never sent) one made from its qid.
export function oldOp(id, { qid, ...body }) {
  const key = '/chat/' + encodeURIComponent(id) + '/prompt\n' + JSON.stringify({ ...body, when: 'queue' });
  let all, p;
  try { all = JSON.parse(localStorage.getItem('p9-pending')); p = all?.[key]; } catch { /* unreadable: made from its qid */ }
  if (typeof p?.id !== 'string' || p.used || p.for && p.for !== qid) return hashId(qid);
  if (!p.for) try { all[key] = { ...p, for: qid }; localStorage.setItem('p9-pending', JSON.stringify(all)); } catch { /* not kept: a same-words entry could take it too */ }
  return p.id;
}
