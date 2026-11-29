// O302: Settings > Chats, "Archive unused chats after". A chat nobody has used for the set hours goes to Archived, the
// sidebar's Archive and nothing more: nothing is deleted, and the Archived page brings it back. Run each hour and when the
// setting is saved (server.mjs). "Used" is the chat list's own: its newest message or agent event, not an open, a read,
// a rename or a move. A chat and its workers count as one: any of them used within the hours keeps them all, so a
// sprint in use loses no idle worker. Also left alone: a chat never sent to; one that is working, waiting on an answer
// or not settled (archive_chat's rule, delegate.mjs unsettled); one with a worker still listed (it goes at a later check,
// once its workers have); one a scheduled prompt (not paused) is from or to; one brought back from Archived within the hours;
// a chat the owner pinned, with its workers (O305);
// and a chat and its workers whole while their sprint is paused or one of them has reported ready and has no verdict yet
// (a paused sprint's held messages and a report under review are not events, so "used" does not see them).
// A check that archived anything is kept in prefs ('archive-last': { hours, at, count }) for a window that was not open.
import { unsettled } from './delegate.mjs';

export const ARCHIVE_HOURS = [0, 24, 48, 72, 168, 720, 2160]; // 0: never. The choices Settings offers, in hours.

// The ids archived. Each archived event carries { hours, at: now }, so a window says one line for the whole check.
export function autoArchive({ chat, db, now = Date.now() }) {
  const hours = chat.archiveAfter();
  if (!hours) return [];
  const before = now - hours * 3600_000, all = new Map(chat.list().map((c) => [c.id, c])), open = [...all.values()].filter((c) => !c.archived);
  const parents = new Set(open.map((c) => c.parent).filter(Boolean));
  // The chat at the top of c's line of parents, and the newest use of any open chat under each.
  const top = (c) => { for (let i = 0; i < 20 && all.has(c.parent); i += 1) c = all.get(c.parent); return c.id; };
  const used = new Map(), held = new Set();
  for (const c of open) { used.set(top(c), Math.max(used.get(top(c)) ?? 0, c.used)); if (c.paused || (c.ready && !c.verdict)) held.add(top(c)); }
  // An archived pinned chat still holds the open chats under it, at any depth (#620 r1); one with nothing open under it
  // holds nothing (#607 r2 #1).
  const above = new Set();
  for (let c of open) for (let i = 0; i < 20 && all.has(c.parent); i += 1) { c = all.get(c.parent); above.add(c.id); }
  for (const c of all.values()) if (c.pinned && (!c.archived || above.has(c.id))) held.add(top(c));
  let scheduled = new Set();
  // A prompt still to go, from this chat or to it (a paused one waits on the user, and holds nothing here).
  try { scheduled = new Set(db.prepare('SELECT owner, chat FROM schedules WHERE paused = 0').all().flatMap((row) => [row.owner, row.chat])); } catch { /* no schedules table: none scheduled */ }
  const back = db.prepare("SELECT at FROM events WHERE conversation = ? AND type = 'archived' ORDER BY cursor DESC LIMIT 1");
  const done = [];
  for (const c of open) {
    if (!c.sent || used.get(top(c)) > before || held.has(top(c)) || c.waiting || c.unprompted || parents.has(c.id) || scheduled.has(c.id)) continue;
    if ((back.get(c.id)?.at ?? 0) > before) continue; // brought back from Archived: the hours start again
    const info = chat.info(c.id);
    if (!info || unsettled(info)) continue;
    if (chat.projects.chats.archive(c.id, { archived: true }, { hours, at: now }).status === 200) done.push(c.id);
  }
  if (done.length) db.prepare("INSERT INTO prefs (key, value) VALUES ('archive-last', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(JSON.stringify({ hours, at: now, count: done.length }));
  return done;
}
