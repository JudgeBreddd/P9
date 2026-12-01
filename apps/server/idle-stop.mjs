// #646: Settings > Chats, "Stop idle chats after". A chat whose agent is still running but nobody has used for the set
// minutes is stopped the quiet way (no settle macro), which frees its agent, relay and MCP servers. Its next prompt
// resumes it, as any stopped chat's does. 61 minutes by default: past the 1 h prompt cache, so the resume pays no
// cache it still had. Run every 5 minutes and when the setting is saved (server.mjs). "Used" is the chat list's own
// (auto-archive.mjs): its newest message or agent event. Left running: a chat working, waiting on an answer, compacting,
// in an unprompted run or with a background task still open, per chat.idleLive; one with a worker not stopped, or whose
// sprint is paused; a worker whose lead is running and was used or is busy (a chat and its workers count as one, as in
// auto-archive.mjs); one a scheduled prompt (not paused) is from or to.
import { unsettled } from './delegate.mjs';

export const STOP_MINUTES = [0, 61, 120, 240, 1440]; // 0: never. The choices Settings offers.

// The ids it began stopping.
export function idleStop({ chat, db, now = Date.now() }) {
  const minutes = chat.stopAfter();
  if (!minutes) return [];
  const ids = chat.idleLive();
  if (!ids.length) return [];
  const before = now - minutes * 60_000, all = chat.list();
  const byId = new Map(all.map((c) => [c.id, c]));
  const busyParents = new Set(all.filter((c) => !['stopped', 'moved'].includes(c.state) && c.parent).map((c) => c.parent));
  let scheduled = new Set();
  try { scheduled = new Set(db.prepare('SELECT owner, chat FROM schedules WHERE paused = 0').all().flatMap((row) => [row.owner, row.chat])); } catch { /* no schedules table: none scheduled */ }
  const idleSet = new Set(ids), done = [];
  for (const id of ids) {
    const c = byId.get(id);
    if (!c || c.used > before || c.waiting || c.unprompted || c.paused || busyParents.has(id) || scheduled.has(id)) continue;
    const lead = c.parent && byId.get(c.parent);
    if (lead && !['stopped', 'moved'].includes(lead.state) && (lead.used > before || !idleSet.has(lead.id))) continue;
    const info = chat.info(id);
    if (!info || unsettled(info)) continue;
    if (chat.stopIdle(id)) done.push(id);
  }
  return done;
}
