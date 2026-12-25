// A chat its plan's usage limit stopped goes on by itself, on the same agent and session, once that usage resets
// (Settings > Chats, off by default). Never another agent, model, mode or folder.
// The wait is one row in prefs, 'limit-wait:<chat>', written in the same write as the turn's 'limited' event whether the
// setting is on or not, and a restart keeps it. The row holds the user's own choice for the chat (armed, or off when
// cancelled); the setting is read where it counts and never copied there. What ends a wait is read from the chat's own
// events, so nothing that ends one can be missed: see waitOf.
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
// Archived, handed to a terminal, or stopped (not by P9 itself, idle or closing, nor by a start that failed) after the event at cursor.
const closed = (db, id, after) => Boolean(db.prepare(`SELECT 1 FROM events WHERE conversation = ? AND cursor > ? AND (type IN ('archived', 'handed-off')
  OR (type = 'stopped' AND json_valid(data) AND data ->> '$.by' IS NULL AND data ->> '$.quit' IS NULL AND data ->> '$.failed' IS NULL)) LIMIT 1`).get(id, after));
const profileOf = (db, id) => parsed(db.prepare('SELECT value FROM prefs WHERE key = ?').get('profile:' + id)?.value)?.id ?? null;
export const resumeOn = (db) => db.prepare("SELECT value FROM prefs WHERE key = 'limit-resume'").get()?.value === 'on';

// The chat's wait while it still stands, or null. It ends when the chat is archived, stopped (not by P9 itself, idle or
// closing), handed to a terminal, given any message, or put on another agent.
export function waitOf(db, id) {
  const wait = kept(db, id), chat = wait && db.prepare('SELECT provider, archived FROM conversations WHERE id = ?').get(id);
  if (!chat || wait.ended || chat.archived || chat.provider !== wait.provider || profileOf(db, id) !== wait.profile) return null;
  return closed(db, id, wait.after) || words(db, id, wait.after) ? null : wait;
}
// Whether this wait goes on by itself: the user chose it for the chat, or the setting is on.
const armed = (db, wait) => Boolean(wait && !wait.off && (wait.armed === 'user' || resumeOn(db)));
export const waiting = (db, id) => { const wait = waitOf(db, id); return armed(db, wait) ? wait : null; };

// Whether the agent did or said anything after the event at cursor, its own limit line aside.
// ponytail: 200 pieces are an answer unread; a limit line alone comes in one.
function answered(db, id, cursor) {
  const said = db.prepare(`SELECT data FROM events WHERE conversation = ? AND cursor > ? AND type = 'update' AND json_valid(data)
    AND data ->> '$.sessionUpdate' IN ('agent_message_chunk', 'tool_call') ORDER BY cursor LIMIT 200`).all(id, cursor).map((r) => JSON.parse(r.data));
  if (said.length === 200 || said.some((d) => d.sessionUpdate === 'tool_call')) return true;
  const text = said.map((d) => d.content?.text ?? '').join('').trim();
  return Boolean(text) && text !== limitLine(text);
}

// What a chat's row under its limit line shows, or null. at: when it goes on; null when P9 has no time yet.
export function viewOf(db, id) {
  const wait = waitOf(db, id), on = armed(db, wait);
  return wait && { provider: wait.provider, window: wait.window, resetsAt: wait.resetsAt, busy: Boolean(wait.busy), waiting: on, at: on && wait.resetsAt !== null ? wait.due : null, off: wait.off ?? null };
}

// "at 1:08 AM", "Thu 1:08 AM" on another day, or "Thu, Jan 7 1:08 AM" when that weekday could be read as this week's.
const clock = (at, now) => {
  const day = (ms) => new Date(ms).toDateString(), far = at - now > 6 * DAY && { month: 'short', day: 'numeric' }, time = new Date(at).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }).replace(/\s/g, ' ');
  return day(at) === day(now) ? 'at ' + time : new Date(at).toLocaleDateString('en-US', { weekday: 'short', ...far }) + ' ' + time;
};
// What a parent is told of its worker's limit, after the worker's title.
export function limitNews(view, now = Date.now()) {
  const agent = SHORT[view.provider], hit = `hit its ${agent} limit`, resets = view.resetsAt > now ? `; it resets ${clock(view.resetsAt, now)}` : '';
  if (view.waiting) return view.at === null ? `${hit}; it resumes when ${agent} shows room again.` : `${hit}; it resumes ${clock(Math.max(view.at, now), now)}.`;
  if (view.off === 'busy' || (view.busy && !resets && !view.off)) return `stopped because ${agent} was too busy to answer; it won't resume by itself.`;
  if (view.off === 'limits') return `${hit} again after each resume, so P9 stopped trying${resets}.`;
  if (view.off === 'refused' || view.off === 'overdue') return `${hit} and P9 could not resume it; it won't resume by itself.`;
  if (!resets && view.resetsAt === null) return `${hit}; P9 can't tell when it resets, so it won't resume by itself.`;
  return `${hit}${resets}. ${view.off ? "It won't resume by itself." : 'Auto resume is off.'}`;
}

// The /goal a front chat's worker is still owed after its brief ({ goal, caller }), kept on the row so a restart keeps it.
// None once the chat was stopped or archived; a row that holds one stays until the turn after the resume takes it.
const goalOf = (db, id) => { const wait = kept(db, id); return wait?.goal && db.prepare('SELECT 1 FROM conversations WHERE id = ?').get(id) && !closed(db, id, wait.after) ? wait.goal : null; };

// Written with the 'limited' event. account: the key its plan's usage is read under, null when there is none.
export function recordWait(db, id, limit, account, now = Date.now()) {
  const before = kept(db, id), last = db.prepare(`SELECT cursor FROM events WHERE conversation = ? AND ${WORD} ORDER BY cursor DESC LIMIT 1`).get(id)?.cursor;
  // The resume ran into the limit again: the same wait goes on. Only P9's own resumes count towards MOST, not the user's.
  const again = Boolean(before?.sentAt) && !before.ended && now - before.sentAt < AGAIN && words(db, id, before.after) === 1;
  const tries = again ? before.tries + (before.asked ? 0 : 1) : 0;
  // A limit that names no time leaves the one P9 knew, when that is still ahead.
  const { window, resetsAt, busy } = again && limit.resetsAt === null && before.resetsAt > now ? before : limit, timed = resetsAt !== null;
  const wait = { after: newest(db), at: now, goal: goalOf(db, id) ?? undefined, provider: limit.provider, profile: profileOf(db, id), account, window, resetsAt, busy, tries,
    armed: again && before.armed === 'user' ? 'user' : null,
    // With no time, the plan's reading is what tells (tick): the first look gives it time to be newer than the limit.
    // A reset that is only just past may be the one the resume before this waited for, so a repeat waits longer each time.
    due: timed ? Math.max(resetsAt + MARGIN, again ? now + (RETRIES[Math.max(tries, 1) - 1] ?? 0) : 0) : now + (RETRIES[tries - 1] ?? MARGIN),
    // The message the limit came before any answer to, which the resume says again.
    unanswered: last === undefined || answered(db, id, last) ? null : again ? before.unanswered : last };
  // A refusal with no new time gets the retries after the resume itself, so one more.
  if (tries >= (timed ? MOST : MOST + 1)) wait.off = 'limits';
  else if (timed && resetsAt - now > LONGEST) wait.off = 'too-far';
  write(db, id, wait);
}
// The user's Stop or Don't resume, or a parent's stop_chat. Written on any wait, so the setting cannot start the chat
// later, and on one whose resume is on its way, so a refused one is not tried again. False when nothing was waiting.
// stopped: a stop, which ends the goal the chat was owed too. tell: it was not the parent's, so the next check tells it.
export function dropWait(db, id, { stopped = false, tell = false } = {}) {
  const wait = kept(db, id), standing = waitOf(db, id), was = armed(db, standing) || Boolean(standing?.sentAt);
  if (wait && (stopped || !wait.off)) write(db, id, { ...wait, armed: null, off: wait.off ?? 'cancelled', ...(stopped && { goal: undefined, tell: wait.tell || (tell && armed(db, standing)) }) });
  return was;
}

// The chat goes to another agent: its wait ends for good, so a switch back does not bring it back. The row stays for the next
// check, which tells the parent, and for the goal the chat is owed. True when it had one.
export function endWait(db, id) {
  const wait = kept(db, id);
  if (wait) write(db, id, { ...wait, ended: true });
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
// ({ release }). usage(): the plan readings, as GET /usage has them. news(id, words, how): what the chat's
// parent is told; how: 'gone' when P9 gave a wait up, so nothing resumes the chat unless the parent does, 'stopped' when a stop
// or archive ended it.
export function createLimitResume({ chat, now = Date.now, gate, usage, news = () => {} }) {
  const { db } = chat, sending = new Set();
  // A 'limit-wait' event (tellLimit) tells every open window what the chat's row shows now. A press always sends one; a
  // check sends one only when the row changed, or when a stored message took the row away and the wait still stands.
  const shown = (id) => JSON.stringify([kept(db, id)?.after, viewOf(db, id)]);
  const tellNew = (id, was) => { if (shown(id) !== was) chat.tellLimit(id); };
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

  // Why P9 may not start this chat now ({ hold } or { drop }), else the place it takes ({ release }) or {}.
  function placeOf(id, wait) {
    const place = asking.get(id) ? { hold: 'waiting-for-user' } : gate(id) ?? {};
    if (place.drop) write(db, id, { ...wait, armed: null, off: place.drop });
    else if (place.hold && armed(db, wait) && !(now() - wait.held < HOUR)) write(db, id, { ...wait, held: now() });
    return place;
  }

  // Sends the resume. sentAt goes first, so a limit that comes back at once is known for this resume's. The message's own
  // event ends the wait; P9 killed between the two sends it once more.
  async function send(id, wait, asked = false) {
    if (sending.has(id)) return { error: 'turn-running' };
    const place = placeOf(id, wait);
    if (place.drop || place.hold) return { error: place.drop ?? place.hold };
    sending.add(id);
    try {
      write(db, id, { ...wait, off: undefined, asked, sentAt: now() });
      // Read again in the step that stores the message: a Stop, Don't resume or the setting going off meanwhile wins.
      const still = () => { const row = waitOf(db, id); return row?.after === wait.after && !row.off && (asked || armed(db, row)); };
      const sent = await chat.resumeAfterLimit(id, prompt(id, wait, asked), still).catch(() => ({ status: 500, error: 'failed' }));
      if (sent.status < 300) return {};
      // Not sent. Only this resume may be behind the chat's newest word and nobody may have ended or cancelled the wait.
      const left = kept(db, id), error = sent.error ?? 'failed';
      if (left?.after !== wait.after || left.off || closed(db, id, wait.after) || words(db, id, wait.after) > (sent.saved ? 1 : 0)) return { error };
      const back = { ...left, off: wait.off, asked: wait.asked, sentAt: wait.sentAt, ...(sent.saved && { after: newest(db) }) };
      // The user's own Resume now changes nothing about when P9 goes on by itself.
      if (asked || (NOT_NOW.has(error) && !sent.saved)) { write(db, id, back); return { error }; }
      const tries = wait.tries + 1;
      write(db, id, { ...back, tries, ...(tries > MOST ? { armed: null, off: 'refused' } : { due: now() + RETRIES[tries - 1] }) });
      return { error };
    } finally { sending.delete(id); place.release?.(); }
  }

  // Whether this wait is ready to go now. What the reading says is written to the row: a later reset, or why it ends.
  function ready(id, wait, limits) {
    const at = now(), reading = readingOf(limits, wait), first = wait.resetsAt === null && wait.tries === 0;
    const save = (more) => { write(db, id, { ...wait, ...more }); return false; };
    const until = fullUntil(reading, at, first ? wait.at : wait.due);
    if (first && at - wait.at > LONGEST) return save({ armed: null, off: 'too-far' });
    if (until > at) return save(until - at > LONGEST ? { armed: null, off: 'too-far' } : { resetsAt: until, due: until + MARGIN });
    if (until === undefined) return save(armed(db, wait) ? { due: at + CHECK } : { looked: true });
    if (!first) return true;
    // No time was ever told, so only a reading newer than the limit can say there is room.
    if (!reading) return at - wait.at < NO_READING ? false : save({ armed: null, off: 'no-time' });
    if (!(reading.asOf > wait.at)) return save({ due: at + MARGIN });
    // The agent was only busy and the plan has room: no usage ran out, so there is no reset to go on at.
    if (wait.busy) return save({ armed: null, off: 'busy' });
    return armed(db, wait) || save({ looked: true });
  }
  const late = (wait) => now() - Math.max(wait.due, wait.held ?? 0) > OVERDUE;

  // The parent hears of a wait that starts, ends or gets its time. gaveUp: said at a check, which the user's own Don't
  // resume or switch can come before: that press has told the parent already.
  const changed = (id, was, gaveUp) => {
    const view = viewOf(db, id);
    if (gaveUp && view && !view.waiting && (!view.off || view.off === 'cancelled')) return;
    if (view && was && (was.waiting !== view.waiting || (view.waiting && was.at === null && view.at !== null))) news(id, limitNews(view, now()), gaveUp && !view.waiting ? 'gone' : undefined);
  };

  async function press(id, action) {
    const wait = waitOf(db, id);
    if (action === 'cancel') return dropWait(db, id) ? {} : { error: wait ? 'not-waiting' : 'no-limit' };
    if (!wait) return { error: 'no-limit' };
    if (action === 'now') {
      const done = await send(id, wait, true);
      if (!done.error) news(id, `was resumed by the user after its ${SHORT[wait.provider]} limit.`);
      return done;
    }
    if (wait.resetsAt === null || wait.off === 'too-far') return { error: 'no-reset-time' };
    const { off, tell, ...rest } = wait;
    write(db, id, { ...rest, armed: 'user', due: Math.max(wait.due, now()), ...(off && { tries: 0 }) });
    return {};
  }

  // A Stop, or a stop, archive or move read from the chat's events, ended a wait the parent still counts on: the row as it
  // was, once, or null. Whoever calls this tells the parent.
  function heard(id) {
    const old = kept(db, id);
    if (!old || !(old.tell || (!waitOf(db, id) && armed(db, old))) || words(db, id, old.after)) return null;
    write(db, id, { ...old, armed: null, off: 'cancelled', tell: undefined });
    return old;
  }

  let ticking = false;
  return {
    on: () => resumeOn(db),
    // The user's switch. On is for the chats a limit has stopped already too, at most a day past their time.
    setOn(value) {
      const was = resumeOn(db), showed = new Map(ids().map((id) => [id, viewOf(db, id)]));
      db.prepare("INSERT INTO prefs (key, value) VALUES ('limit-resume', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(value ? 'on' : 'off');
      // The setting is not on the rows, so every chat that still waits is told.
      for (const id of ids()) {
        const wait = waitOf(db, id);
        if (!wait || wait.off) continue;
        if (value && !was && late(wait)) write(db, id, { ...wait, armed: null, off: 'overdue' });
        chat.tellLimit(id);
        changed(id, showed.get(id));
      }
      return resumeOn(db);
    },
    view: (id) => viewOf(db, id),
    // When the limit the chat stands at came, or null: its last turn ended on it.
    since: (id) => waitOf(db, id)?.at ?? null,
    // The goal a worker is owed (goalOf): put on its row at the limit, taken off when it goes or is no longer wanted.
    goal: (id) => goalOf(db, id),
    holdGoal: (id, goal) => write(db, id, { ...kept(db, id), goal }),
    dropGoal: (id) => { const wait = kept(db, id); if (wait?.goal) write(db, id, { ...wait, goal: undefined }); },
    heard,
    // A parent's own close or archive of the chat, which it needs no line about.
    drop: (id) => dropWait(db, id, { stopped: true }),
    // The row's buttons.
    async act(id, action) {
      const was = viewOf(db, id);
      try {
        const done = await press(id, action);
        if (action !== 'now') changed(id, was);
        return done;
      } finally { chat.tellLimit(id); }
    },
    // server.mjs, every 30 seconds: one chat per plan each time, oldest first, so chats on one plan do not start at once.
    async tick() {
      if (ticking) return;
      ticking = true;
      try {
        const due = [];
        for (const id of ids()) {
          const wait = waitOf(db, id), old = heard(id);
          if (old) news(id, limitNews({ ...old, off: 'cancelled' }, now()), 'stopped');
          // An ended wait is kept only while a limit that comes back would count for its resume, or a goal is owed.
          if (!wait) { if (!(now() - kept(db, id)?.sentAt < AGAIN) && !sending.has(id) && !goalOf(db, id)) { db.prepare('DELETE FROM prefs WHERE key = ?').run(KEY + id); chat.tellLimit(id); } continue; }
          const on = armed(db, wait), showed = viewOf(db, id);
          if (wait.off || wait.due > now() || sending.has(id) || !(on || (wait.resetsAt === null && wait.tries === 0 && !wait.looked))) continue;
          if (late(wait)) { write(db, id, { ...wait, armed: null, off: 'overdue' }); chat.tellLimit(id); changed(id, showed, true); continue; }
          // Asked before the plans are read: a read keeps their polls going, and a chat may be held for days.
          const place = on ? placeOf(id, wait) : {};
          place.release?.();
          if (place.drop) { chat.tellLimit(id); changed(id, showed, true); }
          else if (!place.hold) due.push(id);
        }
        if (!due.length) return;
        const limits = (await Promise.resolve().then(usage).catch(() => null))?.limits, gone = new Set();
        const oldest = due.map((id) => [id, waitOf(db, id)]).filter(([, wait]) => wait).sort((a, b) => a[1].at - b[1].at);
        for (const [id] of oldest) {
          const wait = waitOf(db, id); // read again: a send before this one took time
          if (!wait || wait.off || wait.due > now()) continue;
          const showed = viewOf(db, id), was = shown(id), plan = wait.account ?? id;
          if (!ready(id, wait, limits)) { tellNew(id, was); changed(id, showed, true); continue; }
          if (!armed(db, wait) || gone.has(plan)) continue;
          if ((await send(id, wait)).error) { tellNew(id, was); changed(id, showed, true); }
          else { gone.add(plan); news(id, `resumed after its ${SHORT[wait.provider]} limit reset.`); }
        }
      } finally { ticking = false; }
    },
  };
  function ids() { return db.prepare(`SELECT key FROM prefs WHERE key LIKE '${KEY}%'`).all().map((r) => r.key.slice(KEY.length)); }
}
