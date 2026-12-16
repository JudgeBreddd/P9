// #646: Settings > Chats, "Stop idle chats after". A chat whose agent is still running but nobody has used for the set
// minutes is stopped the quiet way (no settle macro), which frees its agent, relay and MCP servers. Its next prompt
// resumes it, as any stopped chat's does. 61 minutes by default: past the 1 h prompt cache, so the resume pays no
// cache it still had. Run every 5 minutes and when the setting is saved (server.mjs). "Used" is the chat list's own
// (auto-archive.mjs): its newest message or agent event. A chat and its workers count as one, as in auto-archive.mjs:
// the whole family stops together, and only when every running member is idle per chat.idleLive (not working, waiting
// on an answer, compacting, in an unprompted run, with a background task open, or a Claude one with a subagent mid-work: subagentAtWork), none was used within the minutes, none
// is starting a turn, is a running sprint worker (Sprint View's buttons need its place), in a paused sprint or a scheduled
// prompt (not paused), and none has an unsettled delegation. So a worker never loses its place while its lead is in use.
// An archived chat is done with: it counts as unused whatever the setting (Never too), so it stops as soon as it is idle,
// when archived or at its turn's end (chat.archived), else at the next check; a busy one is never stopped mid-work.
// An archived worker is done with too, so it heads its own family here: it stops once it is quiet, with its lead still in
// use. Its lead counts on without it, except while it is mid-turn, and a message to it resumes it as any stopped chat's does.
// Only agents with taskMarks in agents.mjs: Claude marks each background task, Codex lists its background terminals with
// each state (acp-v2.mjs). An agent that says neither would look idle with a command still running.
import { unsettled } from './delegate.mjs';
import { SUBAGENT_FILES, TASK_MARKS } from './agents.mjs';
import { closeSync, openSync, readSync, readdirSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// A Claude chat's background subagent still at work. claude-agent-acp never reports one to P9 as a task (its async-tasks
// ignore subagents) and holds the turn only for one it saw start, so a subagent resumed by SendMessage, or one started
// before a P9 update kept the chat, has no mark, and its chat would stop mid-command with it. Claude
// Code writes each subagent's transcript to <projects>/<folder>/<session>/subagents/agent-*.jsonl; one whose last message
// is a tool call or a tool's result is mid-work (as is one whose read tail holds no whole message line), and a finished one ends on a reply or "[Request interrupted…]".
// ponytail: a transcript not written for SUBAGENT_HOLD no longer holds: a subagent whose process died mid-tool stays
// mid-work on disk, and a single tool call past 2 h is the ceiling (the chat then stops as before).
export const SUBAGENT_HOLD = 2 * 3600_000;
const SESSION = /^[0-9a-f-]{36}$/;
const tail = (file) => {
  const fd = openSync(file, 'r');
  try { const size = statSync(file).size, n = Math.min(size, 256 * 1024), b = Buffer.alloc(n); readSync(fd, b, 0, n, size - n); return b.toString('utf8'); } finally { closeSync(fd); }
};
export function subagentAtWork(session, now = Date.now(), home = process.env.P9_TEST_HOME || os.homedir()) {
  if (!SESSION.test(session ?? '')) return false;
  const projects = path.join(home, '.claude', 'projects');
  let folders = [];
  try { folders = readdirSync(projects); } catch { return false; }
  for (const folder of folders) {
    const dir = path.join(projects, folder, session, 'subagents');
    let names = [];
    try { names = readdirSync(dir).filter((n) => n.endsWith('.jsonl')); } catch { continue; }
    for (const name of names) {
      try {
        if (now - statSync(path.join(dir, name)).mtimeMs > SUBAGENT_HOLD) continue;
        const last = tail(path.join(dir, name)).split('\n').reverse().map((l) => { try { return JSON.parse(l); } catch { return null; } })
          .find((e) => e?.type === 'assistant' || e?.type === 'user');
        if (!last) return true; // the tail is all one big tool result (a screenshot) or what follows it: waiting on the model
        const content = last?.message?.content, parts = Array.isArray(content) ? content : [];
        if (last?.type === 'assistant' ? parts.some((x) => x?.type === 'tool_use')
          : last?.type === 'user' && !parts.some((x) => x?.type === 'text' && String(x.text).startsWith('[Request interrupted'))) return true;
      } catch { /* unreadable: it holds nothing */ }
    }
  }
  return false;
}

export const STOP_MINUTES = [0, 61, 120, 240, 1440]; // 0: never. The choices Settings offers.

// The ids it began stopping.
// only: just the families of that chat or those chats (archives or an archived chat's turn end), not a whole pass.
// oldest (memory-guard.mjs): P9 is near its memory cap, so every quiet family counts as unused whatever the setting
// (Never too) once nobody has used it for RECENT, and at most that many stop, least recently used first. Every other
// rule above still holds. list: the chat list the caller already read.
export const RECENT = 10 * 60_000; // a chat used this recently is one the user is reading: memory pressure never stops it
export function idleStop({ chat, db, now = Date.now(), only, oldest, list }) {
  const minutes = oldest ? 0 : chat.stopAfter();
  const ids = chat.idleLive();
  if (!ids.length) return [];
  // Never: only an archived chat can stop, so with none running there is no list to read.
  if (!minutes && !oldest) { let any = true; try { const one = db.prepare('SELECT 1 FROM conversations WHERE id = ? AND archived = 1'); any = ids.some((id) => chat.kept?.(id) || one.get(id)); } catch { /* no table: read the list */ } if (!any) return []; }
  const before = oldest ? now - RECENT : minutes ? now - minutes * 60_000 : -Infinity, all = list ?? chat.list(), idle = new Set(ids);
  // A chat an update kept runs the old version's agent: it counts as unused, so it stops at its first idle point and its
  // next prompt resumes it on this version. A background task it still has open keeps it out of idleLive, as for any chat
  // (its marks come across the update, chat.mjs detach), so it stops once that work ends.
  const old = (c) => c.archived || chat.kept?.(c.id) || c.used <= before;
  const byId = new Map(all.map((c) => [c.id, c]));
  const root = (c) => { for (let n = 0; c.parent && !c.archived && byId.has(c.parent) && n < 8; n += 1) c = byId.get(c.parent); return c.id; };
  const families = new Map();
  for (const c of all) { const r = root(c); if (!families.has(r)) families.set(r, []); families.get(r).push(c); }
  // An archived worker mid-turn still counts as use of its lead's family, so its end note and wake find the lead running.
  const held = new Set(all.filter((c) => c.archived && c.state === 'turn' && byId.has(c.parent)).map((c) => root(byId.get(c.parent))));
  let scheduled = new Set();
  try { scheduled = new Set(db.prepare('SELECT owner, chat FROM schedules WHERE paused = 0').all().flatMap((row) => [row.owner, row.chat])); } catch { /* no schedules table: none scheduled */ }
  const sessionOf = (id) => { try { return db.prepare('SELECT session FROM conversations WHERE id = ?').get(id)?.session; } catch { return null; } };
  const quiet = (c) => idle.has(c.id) && TASK_MARKS[c.provider] && old(c) && !c.waiting && !c.unprompted && !c.paused && !c.task && !scheduled.has(c.id)
    && ((info) => !!info && !unsettled(info))(chat.info(c.id)) && !(SUBAGENT_FILES[c.provider] && subagentAtWork(sessionOf(c.id), now));
  const picked = only == null ? null : new Set([only].flat().filter((id) => byId.has(id)).map((id) => root(byId.get(id))));
  const done = [], newest = (id) => Math.max(...families.get(root(byId.get(id))).map((m) => m.used));
  let left = oldest ?? Infinity;
  for (const id of oldest ? ids.filter((x) => byId.has(x)).sort((a, b) => newest(a) - newest(b)) : ids) {
    if (left <= 0) break;
    const c = byId.get(id);
    if (!c || done.includes(id) || (picked && !picked.has(root(c)))) continue;
    const family = families.get(root(c)), running = family.filter((m) => chat.isLive(m.id));
    if (held.has(root(c)) || family.some((m) => !old(m) || ['turn', 'stopping', 'moving'].includes(m.state)) || !running.every(quiet)) continue;
    // Only a family that stopped something uses up one of oldest's places, so one that cannot stop never blocks the rest.
    // Why, for the screens' notice: memory, or the idle minutes; an archived or kept chat is done with, so it says nothing.
    const by = (m) => (oldest ? { by: 'memory' } : m.archived || chat.kept?.(m.id) ? undefined : { by: 'idle', minutes });
    try { const was = done.length; for (const m of running) if (chat.stopIdle(m.id, by(m))) done.push(m.id); if (done.length > was) left -= 1; } catch { /* this family waits for the next check; the others still stop */ }
  }
  return done;
}
