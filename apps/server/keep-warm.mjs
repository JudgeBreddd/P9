// Keeps an idle Claude chat cheap to come back to, before its 1-hour prompt cache ends. One timer decides for every chat:
// - Kept warm: one small message, so what comes next reads the cache instead of writing the whole chat to it again. A long
//   chat waiting on an Ask, for up to 8 hours; with "Compact long idle chats" on, any longer chat the user started, 3 times.
// - Compacted (that setting on): the agent's own /compact, while the cache still holds the chat. After those, or at once for a
//   chat another chat started. Then nothing more until the chat's next message, and the idle stop ends it.
// P9 starts these with nobody there: it obeys the agent lock and every hold a turn P9 starts obeys (held, from asks.mjs),
// never starts an agent, never answers or changes an Ask, and only the user's settings (POST /asks/setting and
// /idle-compact, no agent tool) turn it on or off.
import { closeSync, fstatSync, openSync, readdirSync, readSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { HOUR_CACHE } from './agents.mjs';

const MINUTE = 60_000;
export const MIN_CONTEXT = 100_000, SEND_AFTER = 55 * MINUTE, COLD = 60 * MINUTE, ASK_AGE = 8 * 60 * MINUTE, DUE_SOON = 10 * MINUTE;
// With compacting on: from this size, this soon (before the 55 minutes a compacting plugin of the agent's may keep), and
// after this many keep-warm messages.
export const COMPACT_CONTEXT = 150_000, EARLY = 53 * MINUTE, TIMES = 3;
export const KEEP_WARM_TEXT = "[p9] Keeping this chat's cache warm while your Ask waits. This is not an answer or approval. Reply only: ok. Use no tools.";
export const IDLE_WARM_TEXT = "[p9] Keeping this chat's cache warm while it is idle. This is not a message from the user or an approval. Reply only: ok. Use no tools.";

// Whether the chat's cache lasts an hour: a plan's included usage gets that, an API key or usage past the plan 5 minutes. Read
// from what the API answered the chat's newest request that wrote to the cache, in Claude Code's own transcript of the
// session. Not known (no file, no such request near its end): no.
export function hourCache(session, home = process.env.P9_TEST_HOME || os.homedir()) {
  if (!/^[\w-]+$/.test(session ?? '')) return false;
  const projects = path.join(home, '.claude', 'projects');
  let folders = [];
  try { folders = readdirSync(projects); } catch { return false; }
  for (const folder of folders) {
    let fd;
    try { fd = openSync(path.join(projects, folder, session + '.jsonl'), 'r'); } catch { continue; }
    try {
      const size = fstatSync(fd).size, n = Math.min(size, 256 * 1024), end = Buffer.alloc(n);
      readSync(fd, end, 0, n, size - n);
      for (const line of end.toString('utf8').split('\n').reverse()) {
        let wrote;
        try { const e = JSON.parse(line); wrote = !e.isSidechain && e.message?.usage?.cache_creation; } catch { continue; }
        if (wrote?.ephemeral_1h_input_tokens > 0) return true;
        if (wrote?.ephemeral_5m_input_tokens > 0) return false;
      }
    } catch { /* unreadable: not known */ } finally { closeSync(fd); }
    return false;
  }
  return false;
}

export function createKeepWarm({ chat, now, asksOn, held, hour = hourCache }) {
  const { db } = chat;
  const pref = (key) => db.prepare('SELECT value FROM prefs WHERE key = ?').get(key)?.value;
  const on = () => pref('keep-warm') !== 'off', compacts = () => pref('idle-compact') === 'on';
  // The chat's Ask still waiting: nothing chosen, not P9's own question (act), not held for the front chat (state).
  const waiting = db.prepare(`SELECT max(at) AS newest, min(due) AS due FROM asks
    WHERE state = 'open' AND chosen IS NULL AND act IS NULL AND warmOff IS NULL AND chat = ? GROUP BY chat`);
  const sessionOf = (id) => db.prepare('SELECT session FROM conversations WHERE id = ?').get(id)?.session;
  // What is due for that chat before its cache ends: { compact, ask, after }, or null. A goal's own check could set the
  // agent working, so it gets none. Compacting on counts only for a chat whose cache is known to last the hour.
  const plan = (id) => {
    const open = waiting.get(id), ask = open && asksOn() && on() ? open : null;
    if (!ask && !compacts()) return null;
    const info = chat.info(id), context = chat.contextUsed(id);
    if (!HOUR_CACHE[info?.provider] || info.profile || info.archived || info.goal || context < MIN_CONTEXT || held(id) || chat.overLimit(id)) return null;
    const early = compacts() && hour(sessionOf(id));
    if (ask && now() - ask.newest < ASK_AGE) return { ask, due: open.due, after: early ? EARLY : SEND_AFTER };
    if (!early || context < COMPACT_CONTEXT || chat.hidden(id)) return null;
    const { warmed, over } = chat.idleSpell(id);
    return over ? null : { compact: Boolean(ask || info.parent || info.far || warmed >= TIMES), due: open?.due ?? null, after: EARLY };
  };
  async function send(id, { ask, compact }) {
    const sent = chat.ping(id, compact ? '/compact' : ask ? KEEP_WARM_TEXT : IDLE_WARM_TEXT, compact);
    if (!sent) return;
    const reply = await sent;
    if (!reply) return;
    const { tool, error, usage: u } = reply;
    const cached = u?.cachedReadTokens ?? 0, input = (u?.inputTokens ?? 0) + cached + (u?.cachedWriteTokens ?? 0);
    const why = compact ? (reply.compacted ? null : 'not-compacted') : tool ? 'tool' : error ? 'failed' : !input || cached < input / 2 ? 'cold' : null;
    if (!why) return compact || chat.warmed(id, !ask);
    // It did not work: no more of these for the Asks open now, and none of either kind until the chat's next message.
    if (!compact) db.prepare("UPDATE asks SET warmOff = ? WHERE chat = ? AND state = 'open'").run(why, id);
    if (!compact && compacts()) chat.idleOver(id, why);
    console.error(JSON.stringify({ event: compact ? 'P9_IDLE_COMPACT_FAILED' : 'P9_KEEP_WARM_OFF', conversation: id, why, cached, input, ...(error && { error }) }));
  }
  return {
    on, compacts,
    setCompacts(value) { db.prepare("INSERT INTO prefs (key, value) VALUES ('idle-compact', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(value ? 'on' : 'off'); },
    // server.mjs, each minute. Past the hour (P9 was off, the computer slept) the cache is gone: nothing is sent.
    // subagentAtWork and job, a command its agent left running (idle-stop.mjs), are handed in: importing them here would
    // loop the daemon bundle's modules.
    async tick(subagentAtWork, job = () => false) {
      const sending = [];
      for (const id of chat.idleLive()) {
        const age = now() - chat.lastRequest(id);
        if (age < EARLY || age >= COLD) continue;
        const due = plan(id);
        if (!due || age < due.after || (due.due !== null && due.due - now() <= DUE_SOON)) continue;
        if (subagentAtWork(sessionOf(id), now()) || (!due.ask && job(id))) continue;
        sending.push(send(id, due));
      }
      await Promise.all(sending);
    },
    // idle-stop.mjs: a chat being kept warm, or still to be compacted, is not stopped for sitting idle.
    kept: (id) => now() - chat.lastRequest(id) < COLD && plan(id) !== null,
  };
}
