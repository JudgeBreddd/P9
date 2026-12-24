// A chat its plan's usage limit stopped goes on by itself, on the same agent and session, once that usage resets
// (Settings > Chats, off by default). Never another agent, model, mode or folder.
// The wait is one row in prefs, 'limit-wait:<chat>', written in the same write as the turn's 'limited' event whether the
// setting is on or not, so the setting and the user can arm it later and a restart keeps it. What ends a wait is read from
// the chat's own events and never written here, so nothing that ends one can be missed: see waitOf.
import { SHORT } from './agents.mjs';
import { openAsk } from './ledger.mjs';
import { limitLine } from './usage-limit.mjs';

const MINUTE = 60_000, HOUR = 60 * MINUTE, DAY = 24 * HOUR;
export const MARGIN = 2 * MINUTE, CHECK = 15 * MINUTE, NO_READING = 5 * MINUTE, AGAIN = 10 * MINUTE, OVERDUE = DAY, LONGEST = 7 * DAY;
export const RETRIES = [2 * MINUTE, 5 * MINUTE, 15 * MINUTE], MOST = 3;
const KEY = 'limit-wait:';
// The messages that count as somebody's word to the chat: not a question another chat asked it on the side.
const WORD = "type = 'user' AND json_valid(data) AND data ->> '$.ask' IS NULL";
// Refusals that say "not now": tried again at the next tick and never counted.
const NOT_NOW = new Set(['turn-running', 'sprint-paused', 'stopping', 'shutting-down', 'agent-lock-on']);

const parsed = (value) => { try { return JSON.parse(value ?? 'null'); } catch { return null; } };
const kept = (db, id) => parsed(db.prepare('SELECT value FROM prefs WHERE key = ?').get(KEY + id)?.value);
const write = (db, id, wait) => db.prepare('INSERT INTO prefs (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(KEY + id, JSON.stringify(wait));
const newest = (db) => db.prepare('SELECT coalesce(max(cursor), 0) AS at FROM events').get().at;
const words = (db, id, after) => db.prepare(`SELECT count(*) AS n FROM events WHERE conversation = ? AND cursor > ? AND ${WORD}`).get(id, after).n;
const profileOf = (db, id) => parsed(db.prepare('SELECT value FROM prefs WHERE key = ?').get('profile:' + id)?.value)?.id ?? null;
export const resumeOn = (db) => db.prepare("SELECT value FROM prefs WHERE key = 'limit-resume'").get()?.value === 'on';

// The chat's wait while it still stands, or null. It ends when the chat is archived, stopped (not by P9 itself, idle or
// closing), handed to a terminal, given any message, or put on another agent.
export function waitOf(db, id) {
  const wait = kept(db, id), chat = wait && db.prepare('SELECT provider, archived FROM conversations WHERE id = ?').get(id);
  if (!chat || chat.archived || chat.provider !== wait.provider || profileOf(db, id) !== wait.profile) return null;
  const ended = db.prepare(`SELECT 1 FROM events WHERE conversation = ? AND cursor > ? AND (type IN ('archived', 'handed-off') OR (${WORD})
    OR (type = 'stopped' AND json_valid(data) AND data ->> '$.by' IS NULL AND data ->> '$.quit' IS NULL)) LIMIT 1`).get(id, wait.after);
  return ended ? null : wait;
}
export const waiting = (db, id) => { const wait = waitOf(db, id); return wait?.armed && !wait.off ? wait : null; };

// Whether the agent did or said anything after the event at cursor, its own limit line aside.
// ponytail: 200 pieces are an answer unread; a limit line alone comes in one.
function answered(db, id, cursor) {
  const said = db.prepare(`SELECT data FROM events WHERE conversation = ? AND cursor > ? AND type = 'update' AND json_valid(data)
    AND data ->> '$.sessionUpdate' IN ('agent_message_chunk', 'tool_call') ORDER BY cursor LIMIT 200`).all(id, cursor).map((r) => JSON.parse(r.data));
  if (said.length === 200 || said.some((d) => d.sessionUpdate === 'tool_call')) return true;
  const text = said.map((d) => d.content?.text ?? '').join('').trim();
  return Boolean(text) && text !== limitLine(text);
}

// Written with the 'limited' event. account: the key its plan's usage is read under, null when there is none.
export function recordWait(db, id, { provider, window, resetsAt, busy }, account, now = Date.now()) {
  const before = kept(db, id), last = db.prepare(`SELECT cursor FROM events WHERE conversation = ? AND ${WORD} ORDER BY cursor DESC LIMIT 1`).get(id)?.cursor;
  // P9's own resume ran into the limit again: the same wait goes on, counted.
  const again = Boolean(before?.sentAt) && now - before.sentAt < AGAIN && words(db, id, before.after) === 1;
  const tries = again ? before.tries + 1 : 0, timed = resetsAt !== null;
  const wait = { after: newest(db), at: now, provider, profile: profileOf(db, id), account, window, resetsAt, busy, tries,
    armed: again && before.armed === 'user' ? 'user' : resumeOn(db) ? 'setting' : null,
    // With no time, the plan's reading is what tells (tick): the first look gives it time to be newer than the limit.
    // A reset that is only just past may be the one the resume before this waited for, so a repeat waits longer each time.
    due: timed ? Math.max(resetsAt + MARGIN, again ? now + (RETRIES[tries - 1] ?? 0) : 0) : now + (RETRIES[tries - 1] ?? MARGIN),
    // The message the limit came before any answer to, which the resume says again.
    unanswered: last === undefined || answered(db, id, last) ? null : again ? before.unanswered : last };
  // A refusal with no new time gets the retries after the resume itself, so one more.
  if (tries >= (timed ? MOST : MOST + 1)) wait.off = 'limits';
  else if (timed && resetsAt - now > LONGEST) wait.off = 'too-far';
  write(db, id, wait);
}
// The user's Stop or Don't resume, or a parent's stop_chat. False when nothing was waiting.
export function dropWait(db, id) {
  const wait = waiting(db, id);
  if (wait) write(db, id, { ...wait, armed: null, off: 'cancelled' });
  return Boolean(wait);
}

// When a full window of this reading resets: ms, null with room in every window, or undefined when one is full with no
// reset time. since: a reading older than this says nothing of a window whose reset it does not name.
const fullUntil = (reading, now, since) => {
  const full = Object.values(reading ?? {}).filter((w) => w?.usedPercent >= 100), ahead = full.map((w) => w.resetsAt).filter((at) => at > now);
  if (ahead.length) return Math.max(...ahead);
  return full.some((w) => !Number.isFinite(w.resetsAt)) && reading.asOf >= since ? undefined : null;
};

// gate(id): why P9 may not start a turn there now ({ hold }), or ever ({ drop }), else null or the place it takes
// ({ release }). usage(): the plan readings, as GET /usage has them.
export function createLimitResume({ chat, now = Date.now, gate, usage }) {
  const { db } = chat, sending = new Set();
  const asking = db.prepare(`SELECT 1 FROM events a WHERE ${openAsk('?1')} LIMIT 1`);
  // ponytail: an agent whose models have separate limits (its reading has a group) is not read: which group the chat's
  // model counts in is not known, and its messages name the time.
  const readingOf = (limits, wait) => { const r = limits?.[wait.account]; return !r || r.notReported || r.group ? null : r; };

  // asked: the user's Resume now, which may come before any reset.
  function prompt(id, wait, asked) {
    const text = asked ? '[p9] The user asked for this chat to be resumed after a limit stopped it.' : `[p9] Your ${SHORT[wait.provider]} usage limit has reset.`;
    const row = wait.unanswered === null ? null : db.prepare('SELECT data FROM events WHERE cursor = ?').get(wait.unanswered);
    const said = parsed(row?.data);
    if (typeof said?.text !== 'string') {
      const goal = chat.lastGoal(id);
      return goal ? { command: '/goal ' + goal.objective } : { text: text + ' Go on where you left off.' };
    }
    if ((!said.from || said.command) && /^\/goal\s/.test(said.text)) return { command: said.text };
    const whose = !said.from ? 'the user' : said.from === 'p9' ? 'P9' : "another chat's agent, not the user";
    const more = (said.images?.length ?? 0) + (said.files?.length ?? 0), room = 90_000;
    return { text: `${text} The last message got no answer. It was from ${whose}`
      + (more ? `, with ${more} attached ${more === 1 ? 'file' : 'files'} not repeated here` : '') + (said.text.length > room ? ', and is cut here' : '') + ':\n\n'
      + said.text.slice(0, room).replace(/\[\s*P9\s*:/gi, '[P9 (quoted):') };
  }

  // Sends the resume. sentAt goes first, so a limit that comes back at once is known for this resume's. The message's own
  // event ends the wait; P9 killed between the two sends it once more.
  async function send(id, wait, asked = false) {
    if (sending.has(id)) return { error: 'turn-running' };
    const place = asking.get(id) ? { hold: 'waiting-for-user' } : gate(id);
    if (place?.drop) { write(db, id, { ...wait, armed: null, off: place.drop }); return { error: place.drop }; }
    if (place?.hold) { if (wait.armed && !wait.off && !(now() - wait.held < HOUR)) write(db, id, { ...wait, held: now() }); return { error: place.hold }; }
    sending.add(id);
    try {
      const { command, text } = prompt(id, wait, asked);
      write(db, id, { ...wait, sentAt: now() });
      const sent = await (command ? chat.command(id, command, 'p9') : chat.prompt(id, { text, when: 'idle' }, undefined, 'p9')).catch(() => ({ status: 500, error: 'failed' }));
      if (sent.status < 300) return {};
      // Not sent. Only this resume may be behind the chat's newest word and the row must be the one written above: a
      // message, a Stop or a new limit that came meanwhile decides.
      const left = kept(db, id), error = sent.error ?? 'failed';
      if (left?.after !== wait.after || left.off !== wait.off || words(db, id, wait.after) > (sent.saved ? 1 : 0)) return { error };
      if (NOT_NOW.has(error)) { write(db, id, wait); return { error }; }
      const tries = wait.tries + 1;
      write(db, id, { ...wait, after: newest(db), tries, ...(tries > MOST ? { armed: null, off: 'refused' } : { due: now() + RETRIES[tries - 1] }) });
      return { error };
    } finally { sending.delete(id); place?.release?.(); }
  }

  // Whether this wait is ready to go now. What the reading says is written to the row: a later reset, or why it ends.
  function ready(id, wait, limits) {
    const at = now(), reading = readingOf(limits, wait), first = wait.resetsAt === null && wait.tries === 0;
    const save = (more) => { write(db, id, { ...wait, ...more }); return false; };
    if (at - Math.max(wait.due, wait.held ?? 0) > OVERDUE) return save({ armed: null, off: 'overdue' });
    const until = fullUntil(reading, at, first ? wait.at : wait.due);
    if (first && at - wait.at > LONGEST) return save({ armed: null, off: 'too-far' });
    if (until > at) return save(until - at > LONGEST ? { armed: null, off: 'too-far' } : { resetsAt: until, due: until + MARGIN });
    if (until === undefined) return save({ due: at + CHECK });
    if (!first) return true;
    // No time was ever told, so only a reading newer than the limit can say there is room.
    if (!reading) return at - wait.at < NO_READING ? false : save({ armed: null, off: 'no-time' });
    if (!(reading.asOf > wait.at)) return save({ due: at + MARGIN });
    // The agent was only busy and the plan has room: no usage ran out, so there is no reset to go on at.
    if (wait.busy) return save({ armed: null, off: 'busy' });
    return wait.armed ? true : save({ due: at + CHECK });
  }

  let ticking = false;
  return {
    on: () => resumeOn(db),
    // The user's switch. On arms the chats a limit has stopped already; off ends the waits it armed, not the user's own.
    setOn(value) {
      db.prepare("INSERT INTO prefs (key, value) VALUES ('limit-resume', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(value ? 'on' : 'off');
      for (const id of ids()) {
        const wait = waitOf(db, id);
        if (!wait || wait.off) continue;
        if (value && !wait.armed && now() - wait.due <= OVERDUE) write(db, id, { ...wait, armed: 'setting' });
        else if (!value && wait.armed === 'setting') write(db, id, { ...wait, armed: null });
      }
      return resumeOn(db);
    },
    // What a chat's row under its limit line shows, or null. at: when it goes on; null when P9 has no time yet.
    view(id) {
      const wait = waitOf(db, id);
      return wait && { provider: wait.provider, window: wait.window, resetsAt: wait.resetsAt, busy: Boolean(wait.busy), waiting: Boolean(wait.armed && !wait.off), at: wait.armed && !wait.off && wait.resetsAt !== null ? wait.due : null, off: wait.off ?? null };
    },
    // The row's buttons.
    async act(id, action) {
      const wait = waitOf(db, id);
      if (!wait) return { error: 'no-limit' };
      if (action === 'cancel') return dropWait(db, id) ? {} : { error: 'not-waiting' };
      if (action === 'now') return send(id, wait, true);
      if (wait.resetsAt === null || wait.off === 'too-far') return { error: 'no-reset-time' };
      const { off, ...rest } = wait;
      write(db, id, { ...rest, armed: 'user', ...(off && { tries: 0, due: Math.max(wait.due, now()) }) });
      return {};
    },
    // server.mjs, every 30 seconds: one chat per plan each time, oldest first, so chats on one plan do not start at once.
    async tick() {
      if (ticking) return;
      ticking = true;
      try {
        const due = [];
        for (const id of ids()) {
          const wait = waitOf(db, id), old = kept(db, id);
          // An ended wait is kept only while a limit that comes back would count for its resume.
          if (!wait) { if (!(now() - old?.sentAt < AGAIN) && !sending.has(id)) db.prepare('DELETE FROM prefs WHERE key = ?').run(KEY + id); continue; }
          if (!wait.off && wait.due <= now() && (wait.armed || (wait.resetsAt === null && wait.tries === 0))) due.push(id);
        }
        if (!due.length) return;
        const limits = (await Promise.resolve().then(usage).catch(() => null))?.limits, gone = new Set();
        const oldest = due.map((id) => [id, waitOf(db, id)]).filter(([, wait]) => wait).sort((a, b) => a[1].at - b[1].at);
        for (const [id] of oldest) {
          const wait = waitOf(db, id); // read again: a send before this one took time
          if (!wait || wait.off || wait.due > now() || !ready(id, wait, limits) || !wait.armed) continue;
          const plan = wait.account ?? id;
          if (gone.has(plan)) continue;
          if (!(await send(id, wait)).error) gone.add(plan);
        }
      } finally { ticking = false; }
    },
  };
  function ids() { return db.prepare(`SELECT key FROM prefs WHERE key LIKE '${KEY}%'`).all().map((r) => r.key.slice(KEY.length)); }
}
