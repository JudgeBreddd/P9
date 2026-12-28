// O302: Settings > Chats, "Archive unused chats after". A chat nobody has used for the set hours goes to Archived, the
// sidebar's Archive and nothing more: nothing is deleted, and the Archived page brings it back. Run each hour and when the
// setting is saved (server.mjs). "Used" is the chat list's own: its newest message or agent event, not an open, a read,
// a rename or a move; a chat from before P9 counts as used when it was first opened, and one not opened yet stays on its project's page. A chat and its workers count as one: any of them used within the hours keeps them all, so a
// sprint in use loses no idle worker. A chat never sent to counts from when it was made. Also left alone: one never sent to
// that holds a Quick note, a file or a message still waiting to be sent, not a cancelled one (words kept only in a browser's box are not seen here: they are still there when it is opened
// from Archived); one that is working, waiting on an answer, with a background task or waiting for its usage to reset
// or not settled (archive_chat's rule, delegate.mjs unsettled); one with work its session does not list (idle-stop.mjs
// ownWork): a Claude subagent mid-work, or a job its agent left running that started within JOB_HOLD, so a forgotten dev
// server does not keep its chat for good (ponytail: such a job is seen only in a chat with its own scope, as there); one with a worker still listed (it goes at a later check,
// once its workers have); one a scheduled prompt (not paused) is from or to; one brought back from Archived within the hours;
// a chat the owner pinned, with its workers (O305);
// one with an open Ask (its archive could take the question from the user);
// a worker whose parent is on a linked machine (only that machine knows whether the parent is in use; its parent or the
// user archives it), and a parent with a worker still listed on one;
// and a chat and its workers whole while their sprint is paused (its held messages are not events, so "used" does not see
// them). A report with no verdict yet counts as use at the time it was made, for the same reason.
// Each check that archived anything is kept in prefs ('archive-checks': [{ hours, at, ids }], oldest first) for a window
// that was not open, so it says each check once and counts each chat once (#601 r2).
import { unsettled } from './delegate.mjs';
import { JOB_HOLD, ownWork, scopeJobOf } from './idle-stop.mjs';

export const ARCHIVE_HOURS = [0, 24, 48, 72, 168, 720, 2160]; // 0: never. The choices Settings offers, in hours.

// The ids archived. Each archived event carries { hours, at: now }, so a window says one line for the whole check.
// job(id): a job left running in that chat's scope; a test passes its own.
export function autoArchive({ chat, db, now = Date.now(), job = scopeJobOf(chat, undefined, undefined, JOB_HOLD) }) {
  const hours = chat.archiveAfter();
  if (!hours) return [];
  const before = now - hours * 3600_000, all = new Map(chat.list().filter((c) => !chat.hidden?.(c.id)).map((c) => [c.id, c])) /* a back lane lives as long as its front chat, a hidden copy as long as its chat's turn */, open = [...all.values()].filter((c) => !c.archived);
  const parents = new Set(open.map((c) => c.parent).filter(Boolean));
  // The chat at the top of c's line of parents, and the newest use of any open chat under each.
  const top = (c) => { for (let i = 0; i < 20 && all.has(c.parent); i += 1) c = all.get(c.parent); return c.id; };
  const used = new Map(), held = new Set();
  // A chat from before P9 keeps its own old dates: its hours start when it is first opened (import-run.mjs).
  const brought = new Map(db.prepare("SELECT substr(key, 10) AS id, COALESCE(value ->> '$.opened', value ->> '$.at') AS at FROM prefs WHERE key >= 'imported:' AND key < 'imported;' AND json_valid(value)").all().map((row) => [row.id, Number(row.at) || 0]));
  // A report waiting on its review counts as use when it was made (#601 r2: one never reviewed held its group for good).
  for (const c of open) { used.set(top(c), Math.max(used.get(top(c)) ?? 0, c.used, brought.get(c.id) ?? 0, (!c.verdict && c.ready?.at) || 0)); if (c.paused) held.add(top(c)); }
  // An archived pinned chat still holds the open chats under it, at any depth (#620 r1); one with nothing open under it
  // holds nothing (#607 r2 #1).
  const above = new Set();
  for (let c of open) for (let i = 0; i < 20 && all.has(c.parent); i += 1) { c = all.get(c.parent); above.add(c.id); }
  for (const c of all.values()) if (c.pinned && (!c.archived || above.has(c.id))) held.add(top(c));
  let scheduled = new Set();
  // A prompt still to go, from this chat or to it (a paused one waits on the user, and holds nothing here).
  try { scheduled = new Set(db.prepare('SELECT owner, chat FROM schedules WHERE paused = 0').all().flatMap((row) => [row.owner, row.chat])); } catch { /* no schedules table: none scheduled */ }
  let asking = new Set();
  try { asking = new Set(db.prepare("SELECT chat FROM asks WHERE state IN ('open', 'held', 'delivering')").all().map((row) => row.chat)); } catch { /* no asks table: none asked */ }
  let far = new Set();
  try { far = new Set(db.prepare('SELECT chat FROM link_children UNION SELECT parent FROM link_workers WHERE archived = 0').all().map((row) => row.chat)); } catch { /* no link tables: none */ }
  const back = db.prepare("SELECT at FROM events WHERE conversation = ? AND type = 'archived' ORDER BY cursor DESC LIMIT 1");
  const session = db.prepare('SELECT session FROM conversations WHERE id = ?'), done = [];
  for (const c of open) {
    try {
      if (c.imported || used.get(top(c)) > before || held.has(top(c)) || c.waiting || c.unprompted || c.tasks || c.limit?.waiting || parents.has(c.id) || scheduled.has(c.id) || asking.has(c.id) || far.has(c.id)) continue;
      if ((back.get(c.id)?.at ?? 0) > before) continue; // brought back from Archived: the hours start again
      if (!c.sent && chat.holdsUnsent(c.id)) continue;
      const info = chat.info(c.id);
      if (!info || unsettled(info) || (chat.isLive(c.id) && ownWork(c, session.get(c.id)?.session, job, now))) continue; // a stopped chat has no work of its own, and the look is slow
      if (chat.projects.chats.archive(c.id, { archived: true }, { hours, at: now }).status === 200) done.push(c.id);
    } catch (error) { console.error(JSON.stringify({ event: 'P9_AUTO_ARCHIVE_FAILED', conversation: c.id, code: error?.code ?? error?.message })); } // it waits for the next check; the others still go
  }
  // ponytail: the newest 20 checks; a window closed over more says the newest 20.
  if (done.length) db.prepare("INSERT INTO prefs (key, value) VALUES ('archive-checks', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(JSON.stringify([...chat.archiveChecks(), { hours, at: now, ids: done }].slice(-20)));
  return done;
}
