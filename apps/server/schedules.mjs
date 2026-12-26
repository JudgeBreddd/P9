// O140: prompts the daemon sends at a time, once or every so many minutes, so they run for as long as the daemon is
// up. Kept in the ledger's database, so a restart keeps them; a run missed
// while P9 was down goes once when it is back, not once per missed run. fire(schedule) sends one; what it answered is
// kept as the schedule's last result. A once prompt is gone from the list once it is sent; one not sent stays, paused, with why.
import { randomUUID } from 'node:crypto';

export const SCHEDULE_TEXT_MAX = 4000, SCHEDULES_MAX = 20, EVERY_MIN = 1, EVERY_MAX = 7 * 24 * 60; // minutes
const MINUTE = 60_000, CHECK_MS = 60_000, AGAIN_MS = 10_000; // the timer is armed at most a minute ahead, so a changed clock is caught

export function createSchedules({ db, fire, wait = () => false, now = () => Date.now() }) {
  db.exec(`CREATE TABLE IF NOT EXISTS schedules (id TEXT PRIMARY KEY, owner TEXT NOT NULL, chat TEXT NOT NULL, text TEXT NOT NULL,
    every INTEGER, next INTEGER NOT NULL, paused INTEGER NOT NULL DEFAULT 0, last TEXT, start TEXT) STRICT`);
  // start: the new chat each run makes ({ provider, mode?, and for a job model?, effort?, project? } as JSON; delegate.mjs
  // checks it), else null: sent into chat. A job has no chat ('').
  if (!db.prepare('PRAGMA table_info(schedules)').all().some((c) => c.name === 'start')) db.exec('ALTER TABLE schedules ADD COLUMN start TEXT');
  // A once row still marked sending when P9 starts was cut off mid-send: it may have gone, so it says so before a Resume.
  db.prepare("UPDATE schedules SET last = substr(last, 1, length(last) - 8) || ' not known if sent: P9 stopped while sending' WHERE every IS NULL AND last LIKE '% sending'").run();
  let timer = null, firing = false;
  const shown = (row) => ({ id: row.id, chat: row.chat, text: row.text, ...(row.every ? { everyMinutes: row.every } : { once: true }),
    nextRun: new Date(row.next).toISOString(), paused: Boolean(row.paused), ...(row.last && { last: row.last }), ...(row.start && { start: JSON.parse(row.start) }) });
  const get = (owner, id) => db.prepare('SELECT * FROM schedules WHERE owner = ? AND id = ?').get(owner, id);

  function arm() {
    clearTimeout(timer);
    const first = db.prepare('SELECT min(next) AS next FROM schedules WHERE paused = 0').get().next;
    if (first === null || first === undefined) return;
    timer = setTimeout(run, Math.max(0, Math.min(first - now(), CHECK_MS)));
    timer.unref?.();
  }
  // failed: what a once row's paused is when it was not sent.
  async function send(row, failed) {
    const sent = await Promise.resolve(fire(row)).catch((error) => ({ error: error?.message ?? 'send-failed' }));
    const last = new Date(now()).toISOString() + ' ' + (sent?.error ? 'not sent: ' + sent.error + (sent.reason ? ' (' + sent.reason + ')' : '') : typeof sent?.sent === 'string' ? sent.sent : 'sent');
    // Read as it is now, not as it was sent: an edit made during the send (a new time, text or repeat) is kept. A
    // failed once row the timer took is paused again, so a Resume pressed during the send does not retry it at once.
    if (row.every || sent?.error) db.prepare('UPDATE schedules SET last = ?, paused = CASE WHEN every IS NULL THEN ? ELSE paused END WHERE id = ?').run(last, failed, row.id);
    else if (!db.prepare('DELETE FROM schedules WHERE id = ? AND every IS NULL AND next = ? AND text = ?').run(row.id, row.next, row.text).changes)
      db.prepare('UPDATE schedules SET last = ? WHERE id = ?').run(last, row.id);
    return sent;
  }
  // The person's Run now: sent at once by the same send, a repeat's next time and pause unchanged. A once row goes now
  // instead of later; not sent, it is as it was. One send at a time, so a run the timer has out is never sent twice.
  async function runNow(id) {
    const row = db.prepare('SELECT * FROM schedules WHERE id = ?').get(id);
    if (!row) return { error: 'schedule-not-found' };
    if (firing) return { error: 'schedule-busy', detail: 'Another scheduled run is being sent. Try again in a moment.' };
    if (!row.every && wait(row)) return { error: 'schedule-busy', detail: 'Its sprint is being closed.' };
    firing = true;
    try {
      if (!row.every) db.prepare('UPDATE schedules SET paused = 1, last = ? WHERE id = ?').run(new Date(now()).toISOString() + ' sending', row.id);
      const sent = await send(row, row.paused);
      return sent?.error ? { error: 'not-sent', detail: sent.detail ?? sent.reason ?? sent.error } : { action: 'sent', id };
    } finally { firing = false; arm(); }
  }
  async function run() {
    if (firing) return;
    firing = true;
    try {
      // One due row at a time, read again after each send: one paused, changed or removed while an earlier one was being
      // sent goes as it is now, or not at all. Due by the time the run began, so a row moved on is not taken again.
      const due = db.prepare('SELECT * FROM schedules WHERE paused = 0 AND next <= ? ORDER BY next LIMIT 1'), cutoff = now();
      for (let row = due.get(cutoff); row; row = due.get(cutoff)) {
        // O141 review 5: wait(row), a one-shot that cannot go for now but may soon (its sprint is being closed), stays in
        // place AGAIN_MS later, still listed, so a Close that succeeds pauses it and one that fails lets it go.
        if (!row.every && wait(row)) {
          db.prepare('UPDATE schedules SET next = ?, last = ? WHERE id = ?').run(now() + AGAIN_MS, new Date(now()).toISOString() + ' waiting: its sprint is being closed', row.id);
          continue;
        }
        // Moved on (or paused) before it is sent, so a send that throws or a crash mid-send never sends it twice. A
        // once row is removed only when it went; one that was not sent (agent not installed, project gone) stays listed,
        // paused, with why in last, and Resume tries it again. A crash mid-send leaves it paused at "sending".
        if (row.every) {
          const step = row.every * MINUTE, missed = Math.floor((now() - row.next) / step) + 1;
          db.prepare('UPDATE schedules SET next = ? WHERE id = ?').run(row.next + missed * step, row.id);
        } else db.prepare('UPDATE schedules SET paused = 1, last = ? WHERE id = ?').run(new Date(now()).toISOString() + ' sending', row.id);
        await send(row, 1);
      }
    } finally { firing = false; arm(); }
  }

  // at: an ISO time; every: whole minutes. A new one needs text and at least one of them; with id, any field changes.
  function save(owner, args, target) {
    const old = args.id === undefined ? null : get(owner, args.id);
    if (args.id !== undefined && !old) return { error: 'schedule-not-found' };
    if (args.text !== undefined && (typeof args.text !== 'string' || !args.text.trim() || args.text.length > SCHEDULE_TEXT_MAX)) return { error: 'request-refused', detail: 'text: 1 to ' + SCHEDULE_TEXT_MAX + ' characters.' };
    if (args.every !== undefined && args.every !== null && (!Number.isInteger(args.every) || args.every < EVERY_MIN || args.every > EVERY_MAX)) return { error: 'request-refused', detail: 'every: whole minutes, ' + EVERY_MIN + ' to ' + EVERY_MAX + ', or null for once.' };
    const at = args.at === undefined ? undefined : Date.parse(args.at);
    if (at !== undefined && (typeof args.at !== 'string' || !Number.isFinite(at) || at > now() + 366 * 24 * 60 * MINUTE)) return { error: 'request-refused', detail: 'at: an ISO time within a year, like 2026-11-17T09:30:00Z.' };
    if (args.paused !== undefined && typeof args.paused !== 'boolean') return { error: 'request-refused', detail: 'paused: true or false.' };
    if (args.start !== undefined && args.start !== null && (typeof args.start !== 'object' || Array.isArray(args.start))) return { error: 'request-refused', detail: 'start: the new chat each run makes, or null.' };
    const start = args.start === undefined ? old?.start ?? null : args.start && JSON.stringify(args.start);
    if (!old) {
      if (args.text === undefined) return { error: 'request-refused', detail: 'text is required.' };
      if (at === undefined && !args.every) return { error: 'request-refused', detail: 'Give at (a time), every (minutes), or both.' };
      if (db.prepare('SELECT count(*) AS n FROM schedules WHERE owner = ?').get(owner).n >= SCHEDULES_MAX) return { error: 'too-many-schedules', detail: owner === 'jobs:' ? 'At most ' + SCHEDULES_MAX + ' jobs: remove one first.' : 'At most ' + SCHEDULES_MAX + ' per chat, paused ones and once prompts not sent included: remove_schedule one first.' };
      const id = randomUUID();
      db.prepare('INSERT INTO schedules (id, owner, chat, text, every, next, paused, start) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
        .run(id, owner, target, args.text, args.every ?? null, at ?? now() + args.every * MINUTE, args.paused ? 1 : 0, start);
      arm();
      return { action: 'scheduled', ...shown(get(owner, id)) };
    }
    const every = args.every === undefined ? old.every : args.every;
    // Resumed after its time: a recurring one goes on from now, not with every run it missed.
    const next = at ?? (args.paused === false && old.paused && every && old.next < now() ? now() + every * MINUTE : old.next);
    db.prepare('UPDATE schedules SET text = ?, every = ?, next = ?, paused = ?, start = ? WHERE id = ?')
      .run(args.text ?? old.text, every, next, args.paused === undefined ? old.paused : args.paused ? 1 : 0, start, old.id);
    arm();
    return { action: 'changed', ...shown(get(owner, old.id)) };
  }

  arm();
  return {
    save, runNow,
    // Every row with its owner: the Library page's list (delegate.mjs allSchedules).
    all: () => db.prepare('SELECT * FROM schedules ORDER BY next').all().map((row) => ({ ...shown(row), owner: row.owner })),
    list: (owner) => db.prepare('SELECT * FROM schedules WHERE owner = ? ORDER BY next').all(owner).map(shown),
    remove: (owner, id) => {
      if (!get(owner, id)) return { error: 'schedule-not-found' };
      db.prepare('DELETE FROM schedules WHERE id = ?').run(id);
      arm();
      return { action: 'removed', id };
    },
    // O141: a closed sprint's chats (owners): their schedules are paused, not removed, so a usage watch never wakes a closed lead.
    pause: (owners) => owners.reduce((n, owner) => n + db.prepare('UPDATE schedules SET paused = 1 WHERE owner = ? AND paused = 0').run(owner).changes, 0),
    stop: () => clearTimeout(timer),
  };
}
