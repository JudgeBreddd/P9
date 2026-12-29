// #646: Settings > Chats, "Stop idle chats after". A chat whose agent is still running but nobody has used for the set
// minutes is stopped the quiet way (no settle macro), which frees its agent, relay and MCP servers. Its next prompt
// resumes it, as any stopped chat's does. 61 minutes by default: past the 1 h prompt cache, so the resume pays no
// cache it still had. Run every 5 minutes and when the setting is saved (server.mjs). "Used" is the chat list's own
// (auto-archive.mjs): its newest message or agent event. Each chat stops on its own clock, workers too, so a stopped
// chat holds no process however busy its lead is: it stops when it is idle per chat.idleLive (not
// working, waiting on an answer, compacting, in an unprompted run, with a background task open, or a Claude one with a
// subagent mid-work: subagentAtWork), was not used within the minutes, is not a running sprint worker (Sprint View's
// buttons need its place), in a paused sprint or a scheduled prompt (not paused), has no unsettled delegation, and no
// worker under it is still at work (mid-turn, or running and not quiet by these same rules, or waiting for its usage limit to reset: its end note and wake
// must find it running), and has no job its agent left running in its scope (scopeJob: a `nohup` or `setsid` command whose
// shell exited; stopping the scope would end it). ponytail: only a chat with its own scope is checked; with no user
// manager (a pool's shared scope, Windows, macOS) such a job is not seen. The rest as before (its end note and wake
// must find it running). A message to a stopped worker resumes it as
// any stopped chat's does. An archived chat is done with: it counts as unused whatever the setting (Never too), so it
// stops as soon as it is idle, when archived or at its turn's end (chat.archived), else at the next check; a busy one is
// never stopped mid-work.
// Only agents with taskMarks in agents.mjs: Claude marks each background task, Codex lists its background terminals with
// each state (acp-v2.mjs). An agent that says neither would look idle with a command still running.
import { unsettled } from './delegate.mjs';
import { SUBAGENT_FILES, TASK_MARKS } from './agents.mjs';
import { hasUserManager, managerDir, scopeJob, SLICE } from './process-tree.mjs';
import { findCgroup } from './telemetry.mjs';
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

// Work of a chat's own that its session does not list: a Claude subagent, or a job its agent left running in its scope.
export const ownWork = (c, session, job, now) => !!(SUBAGENT_FILES[c.provider] && subagentAtWork(session, now)) || !!job(c.id);

// How long such a job keeps an unused chat in the list (auto-archive.mjs), from the job's start: a week, as long as P9 waits
// at most for a usage limit's reset (limit-resume.mjs LONGEST). It must be longer than the usual 24 to 72 hours a chat sits
// unused, since a job starts before its chat's last use; a dev server left behind stops holding its chat after it.
export const JOB_HOLD = 7 * 24 * 3600_000;

export const STOP_MINUTES = [0, 61, 120, 240, 1440]; // 0: never. The choices Settings offers.

// The ids it began stopping.
// only: just that chat or those chats and the workers under them (archives or an archived chat's turn end), not a whole pass.
// oldest (memory-guard.mjs): P9 is near its memory cap, so every quiet chat counts as unused whatever the setting
// once nobody has used it for RECENT (Never too, but server.mjs only asks then when the cap is at its limit), and at
// most that many stop, least recently used first. Every other rule above still holds. list: the chat list the caller already read.
export const RECENT = 10 * 60_000; // a chat used this recently is one the user is reading: memory pressure never stops it
// Where the chats' scopes sit: p9.slice under the user manager. A daemon started outside that manager (an ssh or tty login,
// a CI runner) still has it start them there, so the slice is found from the uid when not from the daemon's own cgroup.
export const chatSlice = (own = findCgroup(), managed = hasUserManager()) => own.slice ?? (managed ? path.join(managerDir(), SLICE) : null);
// job(id): a job left running in that chat's scope, started within the last so many ms; a test passes its own.
export const scopeJobOf = (chat, slice = chatSlice, proc = '/proc', within = Infinity) => { let dir; return (id) => { const unit = chat.scopeOf?.(id); if (!unit) return false; dir ??= slice() ?? ''; return !!dir && scopeJob(path.join(dir, unit + '.scope'), proc, within) != null; }; };
// except: a chat that stays. stop(id, by): what is done with each; the memory guard also asks only for the names.
export function idleStop({ chat, db, now = Date.now(), only, oldest, list, job = scopeJobOf(chat), except = null, stop = chat.stopIdle, kept = () => false }) {
  const minutes = oldest ? 0 : chat.stopAfter();
  const ids = chat.idleLive(!!oldest); // the memory guard may also stop a chat P9 is compacting
  if (!ids.length) return [];
  // Never: only an archived chat can stop, so with none running there is no list to read.
  if (!minutes && !oldest) { let any = true; try { const one = db.prepare('SELECT 1 FROM conversations WHERE id = ? AND archived = 1'); any = ids.some((id) => one.get(id)); } catch { /* no table: read the list */ } if (!any) return []; }
  const before = oldest ? now - RECENT : minutes ? now - minutes * 60_000 : -Infinity, all = list ?? chat.list(undefined, chat.liveFamily?.()), idle = new Set(ids);
  // A chat an update kept (chat.mjs reattach) is idle-stopped like any other: an update leaves it as it was.
  // ponytail: its agent stays on the old version until it stops by these rules, a Stop, or memory.
  // a keep-warm message, or its agent's start or take-back, counts as use for this stop alone, never for the memory guard.
  const old = (c) => c.archived || (oldest ? c.used : Math.max(c.used, chat.warmedAt?.(c.id) ?? 0)) <= before;
  const byId = new Map(all.map((c) => [c.id, c]));
  const root = (c) => { for (let n = 0; c.parent && !c.archived && byId.has(c.parent) && n < 8; n += 1) c = byId.get(c.parent); return c.id; };
  let scheduled = new Set();
  try { scheduled = new Set(db.prepare('SELECT owner, chat FROM schedules WHERE paused = 0').all().flatMap((row) => [row.owner, row.chat])); } catch { /* no schedules table: none scheduled */ }
  const sessionOf = (id) => { try { return db.prepare('SELECT session FROM conversations WHERE id = ?').get(id)?.session; } catch { return null; } };
  const quiet = (c) => idle.has(c.id) && TASK_MARKS[c.provider] && old(c) && !c.waiting && !c.unprompted && !c.paused && !c.task && !scheduled.has(c.id)
    && ((info) => !!info && !unsettled(info))(chat.info(c.id)) && !ownWork(c, sessionOf(c.id), job, now);
  // A worker still at work holds every lead above it (archived or not): mid-turn, or running and not quiet (a background
  // task, an unprompted run, a subagent, used within the minutes). Every note and wake it sends skips a stopped lead.
  const held = new Set();
  // One whose usage limit's reset P9 waits for counts too, stopped or not: it goes on by itself, and its lead is told.
  for (const c of all) if (['turn', 'stopping', 'moving'].includes(c.state) || c.limit?.waiting || (c.parent && chat.isLive(c.id) && !quiet(c))) for (let p = byId.get(c.parent), n = 0; p && n < 8; p = byId.get(p.parent), n += 1) held.add(p.id);
  const picked = only == null ? null : new Set([only].flat().filter((id) => byId.has(id)).map((id) => root(byId.get(id))));
  const done = [];
  let left = oldest ?? Infinity;
  for (const id of oldest ? ids.filter((x) => byId.has(x)).sort((a, b) => byId.get(a).used - byId.get(b).used) : ids) {
    if (left <= 0) break;
    const c = byId.get(id);
    if (!c || c.id === except || (picked && !picked.has(root(c))) || held.has(c.id) || !quiet(c)) continue;
    if (!oldest && !c.archived && kept(c.id)) continue;
    // Each stop uses up one of oldest's places; a chat that cannot stop never blocks the rest.
    // Why, for the screens' notice: memory, or the idle minutes; an archived chat is done with, so it says nothing.
    const by = oldest ? { by: 'memory' } : c.archived ? undefined : { by: 'idle', minutes };
    try { if (stop(c.id, by)) { done.push(c.id); left -= 1; } } catch { /* this chat waits for the next check; the others still stop */ }
  }
  return done;
}
