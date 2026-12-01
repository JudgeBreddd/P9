// #646: Settings > Chats, "Stop idle chats after". A chat whose agent is still running but nobody has used for the set
// minutes is stopped the quiet way (no settle macro), which frees its agent, relay and MCP servers. Its next prompt
// resumes it, as any stopped chat's does. 61 minutes by default: past the 1 h prompt cache, so the resume pays no
// cache it still had. Run every 5 minutes and when the setting is saved (server.mjs). "Used" is the chat list's own
// (auto-archive.mjs): its newest message or agent event. A chat and its workers count as one, as in auto-archive.mjs:
// the whole family stops together, and only when every running member is idle per chat.idleLive (not working, waiting
// on an answer, compacting, in an unprompted run, with a background task open), none was used within the minutes, none
// is starting a turn, is a running sprint worker (Sprint View's buttons need its place), in a paused sprint or a scheduled
// prompt (not paused), and none has an unsettled delegation. So a worker never loses its place while its lead is in use.
// ponytail: only agents with taskMarks in agents.mjs (Claude for now). codex-acp sends background-task marks too, but over ACP v2 as _async_task_*, which P9 has
// not been shown to read (chat.mjs marked); until a test shows it, a Codex chat with a background terminal would look idle.
// Codex memory is the shared-process change's job.
import { unsettled } from './delegate.mjs';
import { TASK_MARKS } from './agents.mjs';

export const STOP_MINUTES = [0, 61, 120, 240, 1440]; // 0: never. The choices Settings offers.

// The ids it began stopping.
export function idleStop({ chat, db, now = Date.now() }) {
  const minutes = chat.stopAfter();
  if (!minutes) return [];
  const ids = chat.idleLive();
  if (!ids.length) return [];
  const before = now - minutes * 60_000, all = chat.list(), idle = new Set(ids);
  const byId = new Map(all.map((c) => [c.id, c]));
  const root = (c) => { for (let n = 0; c.parent && byId.has(c.parent) && n < 8; n += 1) c = byId.get(c.parent); return c.id; };
  const families = new Map();
  for (const c of all) { const r = root(c); if (!families.has(r)) families.set(r, []); families.get(r).push(c); }
  let scheduled = new Set();
  try { scheduled = new Set(db.prepare('SELECT owner, chat FROM schedules WHERE paused = 0').all().flatMap((row) => [row.owner, row.chat])); } catch { /* no schedules table: none scheduled */ }
  const quiet = (c) => idle.has(c.id) && TASK_MARKS[c.provider] && c.used <= before && !c.waiting && !c.unprompted && !c.paused && !c.task && !scheduled.has(c.id)
    && ((info) => !!info && !unsettled(info))(chat.info(c.id));
  const done = [];
  for (const id of ids) {
    const c = byId.get(id);
    if (!c || done.includes(id)) continue;
    const family = families.get(root(c)), running = family.filter((m) => chat.isLive(m.id));
    if (family.some((m) => m.used > before || ['turn', 'stopping', 'moving'].includes(m.state)) || !running.every(quiet)) continue;
    for (const m of running) if (chat.stopIdle(m.id)) done.push(m.id);
  }
  return done;
}
