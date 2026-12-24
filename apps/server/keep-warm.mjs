// a long Claude chat waiting on an Ask is sent one small message before its 1-hour prompt cache ends, so the
// answer reads the cache instead of writing the whole chat to it again. P9 starts this with nobody there: it obeys the
// agent lock and every hold a turn P9 starts obeys (held, from asks.mjs), never starts an agent, never answers or
// changes an Ask, and only the user's setting (POST /asks/setting, no agent tool) turns it on or off.
import { HOUR_CACHE } from './agents.mjs';

const MINUTE = 60_000;
export const MIN_CONTEXT = 100_000, SEND_AFTER = 55 * MINUTE, COLD = 60 * MINUTE, ASK_AGE = 8 * 60 * MINUTE, DUE_SOON = 10 * MINUTE;
export const KEEP_WARM_TEXT = "[p9] Keeping this chat's cache warm while your Ask waits. This is not an answer or approval. Reply only: ok. Use no tools.";

export function createKeepWarm({ chat, now, asksOn, held }) {
  const { db } = chat;
  const on = () => db.prepare("SELECT value FROM prefs WHERE key = 'keep-warm'").get()?.value !== 'off';
  // The chats with an Ask still waiting: nothing chosen, not P9's own question (act), not held for the front chat (state).
  const waiting = db.prepare(`SELECT chat, max(at) AS newest, min(due) AS due FROM asks
    WHERE state = 'open' AND chosen IS NULL AND act IS NULL AND warmOff IS NULL AND (? IS NULL OR chat = ?) GROUP BY chat`);
  // Whether that chat's cache is worth keeping. A goal's own check could set the agent working, so it gets none.
  const wants = (w) => {
    if (!w || !asksOn() || !on() || now() - w.newest >= ASK_AGE) return false;
    const info = chat.info(w.chat);
    return HOUR_CACHE[info?.provider] && !info.profile && !info.archived && !info.goal
      && !held(w.chat) && !chat.overLimit(w.chat) && chat.contextUsed(w.chat) >= MIN_CONTEXT;
  };
  async function send(id) {
    const sent = chat.ping(id, KEEP_WARM_TEXT);
    if (!sent) return;
    const reply = await sent;
    if (!reply) return;
    const { tool, error, usage: u } = reply;
    const cached = u?.cachedReadTokens ?? 0, input = (u?.inputTokens ?? 0) + cached + (u?.cachedWriteTokens ?? 0);
    const why = tool ? 'tool' : error ? 'failed' : !input || cached < input / 2 ? 'cold' : null;
    if (!why) return chat.warmed(id);
    // It did not work: no more of these for the Asks open now.
    db.prepare("UPDATE asks SET warmOff = ? WHERE chat = ? AND state = 'open'").run(why, id);
    console.error(JSON.stringify({ event: 'P9_KEEP_WARM_OFF', conversation: id, why, cached, input, ...(error && { error }) }));
  }
  const sessionOf = (id) => db.prepare('SELECT session FROM conversations WHERE id = ?').get(id)?.session;
  return {
    on,
    // server.mjs, each minute. Past the hour (P9 was off, the computer slept) the cache is gone: nothing is sent.
    // subagentAtWork (idle-stop.mjs) is handed in: importing it here would loop the daemon bundle's modules.
    async tick(subagentAtWork) {
      const sending = [];
      for (const w of waiting.all(null, null)) {
        const age = now() - chat.lastRequest(w.chat);
        if (age < SEND_AFTER || age >= COLD || (w.due !== null && w.due - now() <= DUE_SOON) || !wants(w)) continue;
        if (subagentAtWork(sessionOf(w.chat), now())) continue;
        sending.push(send(w.chat));
      }
      await Promise.all(sending);
    },
    // idle-stop.mjs: a chat being kept warm is not stopped for sitting idle.
    kept: (id) => wants(waiting.get(id, id)) && now() - chat.lastRequest(id) < COLD,
  };
}
