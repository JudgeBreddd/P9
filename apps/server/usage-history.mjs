// P9's own record of plan use, for SQL and for copying into another database. Every tick writes one row per
// provider and window of /usage's limits into usage-limits.db (STRICT table limits) beside the ledger: used %, when the
// window resets, the projected % at that reset, the pace word, when the reading was taken and how old it was. Providers
// and windows come from the readings themselves, so a catalog-only agent gets rows with no change here. A reading is
// written once (key: provider, window, reading time): a tick that finds the same reading again writes nothing. Table
// spend keeps an account key's dollars per UTC day (recordSpend, readSpend).
import { DatabaseSync } from 'node:sqlite';
import { paceState } from './limits.mjs';
import { PACE_STATES } from '../../packages/protocol/index.mjs';

const MIN = 60000, DAY = 1440 * MIN;
const utcDay = (t) => new Date(t).toISOString().slice(0, 10);
const nextDay = (day) => utcDay(Date.parse(day + 'T00:00:00Z') + DAY);
// A window: a used % and a length; its reset may be unknown (then it has no projection and no pace).
const isWindow = (w) => w && typeof w === 'object' && !Array.isArray(w) && Number.isFinite(w.usedPercent) && Number.isFinite(w.windowMins) && w.windowMins > 0;
// The limits with fn(provider, win, w, asOf) in place of each window: each provider is an object key (null for none,
// signedOut is an array), each window a key of it holding one, or an entry of a list of named ones (a provider's
// per-model list), named <list>.<name>.
const mapWindows = (limits, fn) => (limits && typeof limits === 'object' ? Object.fromEntries(Object.entries(limits).map(([provider, r]) => {
  if (!r || typeof r !== 'object' || Array.isArray(r)) return [provider, r];
  const asOf = Number.isFinite(r.asOf) ? r.asOf : null;
  return [provider, Object.fromEntries(Object.entries(r).map(([k, v]) => [k, Array.isArray(v)
    // r3 13: one name can hold a 5 h and a weekly window (an AGY group), so a window not a week long keeps its length in the
    // key; weekly ones keep the key they always had.
    ? v.map((w) => (isWindow(w) && typeof w.name === 'string' ? fn(provider, k + '.' + w.name + (w.windowMins === 10080 ? '' : '.' + w.windowMins + 'm'), w, asOf) : w))
    : isWindow(v) ? fn(provider, k, v, asOf) : v]))];
})) : limits);

// A window of a day or longer: its rate is read over about a day, so one quiet or busy hour cannot swing the forecast.
const isLong = (w) => w.windowMins >= 1440;

// The % a window will be at its reset, at the rate since base ({ at, used }, an earlier reading of the same window), or
// with none (or a base above today's %: a source revised it down) at the window's average so far. Null once the window has
// reset, and in its first 35 min, 6 h for a long one (the average of a few minutes says 600% after one busy one).
// Rounded to 0.1; it can pass 100.
// ponytail: one earlier reading sets the rate (the usage pace script's rule); a fit over many is the upgrade if it jumps.
export function projectAt(w, now, base) {
  if (base && base.used > w.usedPercent) base = null;
  const left = (w.resetsAt ?? NaN) - now, gone = base ? now - base.at : w.windowMins * MIN - left;
  if (!(left > 0) || !(gone >= (isLong(w) ? 360 : 35) * MIN)) return null;
  return Math.round((w.usedPercent + (w.usedPercent - (base?.used ?? 0)) / gone * left) * 10) / 10;
}

// file: the database; read: async () => /usage's limits; everyMs: the tick (0: none, the caller ticks). The database opens
// at the first use, so a folder it cannot write costs a log line, never the daemon.
export function startUsageHistory({ file, read, everyMs = 10 * MIN, now = Date.now, log = (line) => console.error(line) }) {
  let db = null, base, add, spendAdd, spendRows, said = '', closed = false;
  const open = () => {
    if (db) return;
    const opened = new DatabaseSync(file);
    // CAT-2: the CHECK's words are packages/protocol's PACE_STATES. ponytail: IF NOT EXISTS keeps an older file's CHECK, so a
    // new pace word needs a table migration there; today's three are the same in both.
    try {
      opened.exec(`PRAGMA busy_timeout = 0; PRAGMA journal_mode = WAL; CREATE TABLE IF NOT EXISTS limits (at INTEGER NOT NULL,
        provider TEXT NOT NULL, win TEXT NOT NULL, used_pct REAL NOT NULL,
        resets_at INTEGER, window_mins INTEGER NOT NULL, projected_pct REAL, pace TEXT CHECK (pace IN (${PACE_STATES.map((p) => `'${p}'`).join(', ')})),
        as_of INTEGER NOT NULL, age_ms INTEGER NOT NULL, PRIMARY KEY (provider, win, as_of)) STRICT`);
      // The base reading: the newest of the same window (its reset within a minute: a source's reset time wobbles by
      // seconds) that is in the asked age range and was fresh (at most 10 min old) when written.
      base = opened.prepare(`SELECT as_of AS at, used_pct AS used FROM limits WHERE provider = ? AND win = ? AND resets_at BETWEEN ? AND ?
        AND as_of BETWEEN ? AND ? AND age_ms <= 600000 ORDER BY as_of DESC LIMIT 1`);
      add = opened.prepare('INSERT INTO limits VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING');
      // An account key's spend per UTC day, from its newest reading that day: start_usd is what the key had spent when the
      // day began (its total less today's), so the next day's start makes a day exact even when its last reading was early.
      // key: the start of the key's sha256, so a new key starts its own line and never subtracts from another's.
      opened.exec(`CREATE TABLE IF NOT EXISTS spend (provider TEXT NOT NULL, key TEXT NOT NULL CHECK (length(key) = 16 AND key NOT GLOB '*[^0-9a-f]*'),
        day TEXT NOT NULL CHECK (day GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'), start_usd REAL NOT NULL, day_usd REAL NOT NULL,
        as_of INTEGER NOT NULL, PRIMARY KEY (provider, key, day)) STRICT`);
      spendAdd = opened.prepare(`INSERT INTO spend VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT DO UPDATE SET start_usd = excluded.start_usd,
        day_usd = excluded.day_usd, as_of = excluded.as_of WHERE excluded.as_of > spend.as_of`);
      spendRows = opened.prepare('SELECT provider, key, day, start_usd AS start, day_usd AS usd, as_of AS at FROM spend WHERE day >= ? ORDER BY provider, key, day');
    } catch (error) { opened.close(); throw error; }
    db = opened;
  };
  const logOnce = (error) => { if (said !== error.message) log('usage history: ' + (said = error.message)); };
  const baseOf = (provider, win, w, at) => {
    if (closed || !Number.isFinite(w.resetsAt)) return null;
    // The base's age in minutes, oldest and newest.
    const [oldest, newest] = isLong(w) ? [36 * 60, 24 * 60] : [90, 35], resets = Math.round(w.resetsAt);
    try { open(); return base.get(provider, win, resets - MIN, resets + MIN, at - oldest * MIN, at - newest * MIN) ?? null; } catch (error) { logOnce(error); return null; }
  };
  // The limits with each window's projected % (none once its reset has passed, however old the reading, and none from a
  // stale reading: use since then, on another machine say, is not in it).
  const annotate = (limits) => mapWindows(limits, (provider, win, w, asOf) => {
    const at = asOf ?? now();
    return { ...w, projected: w.resetsAt > now() && limits[provider].stale !== true ? projectAt(w, at, baseOf(provider, win, w, at)) : null };
  });
  // One read, one row per window not written yet. Answers how many rows it wrote. The database is never waited on
  // (busy_timeout 0): a writer holding it costs this tick, and the next one tries again.
  const tick = async () => {
    try {
      const limits = await read(), t = now(), rows = [];
      if (closed) return 0;
      open();
      mapWindows(limits, (provider, win, w, asOf) => {
        const at = Math.round(asOf ?? t), resets = Number.isFinite(w.resetsAt) ? Math.round(w.resetsAt) : null;
        rows.push([t, provider, win, w.usedPercent, resets, Math.round(w.windowMins), projectAt(w, at, baseOf(provider, win, w, at)), paceState(w, at), at, Math.max(0, t - at)]);
        return w;
      });
      // One transaction: a tick writes all its rows or none.
      let n = 0;
      db.exec('BEGIN');
      try { for (const row of rows) n += Number(add.run(...row).changes); db.exec('COMMIT'); } catch (error) { db.exec('ROLLBACK'); throw error; }
      said = '';
      return n;
    } catch (error) { logOnce(error); return 0; }
  };
  // A usage poll's reading of an account key's spend (provider-usage.mjs onSpend): written at once, as a later tick takes
  // only the poll's last answer and would miss the readings between.
  const recordSpend = ({ provider, keyHash, day, total, at }) => {
    if (closed) return;
    try { open(); spendAdd.run(provider, keyHash.slice(0, 16), utcDay(at), total - day, day, Math.round(at)); said = ''; } catch (error) { logOnce(error); }
  };
  // The last `days` UTC days, today included, as { from, to, rows }: whole days, so the range is named, never "past 24h".
  // rows: each day with a stored reading, newest first: { provider, day, usd, keys, partial, today }. A day is exact when
  // the same key has a reading the next day (the difference of the two starts); otherwise it is the day's last reading,
  // partial unless the day is today (then it is so far). Each key sampled that day adds to it; keys counts them.
  const readSpend = (days) => {
    const today = utcDay(now()), range = { from: utcDay(now() - (days - 1) * DAY), to: today, rows: [] };
    if (closed) return range;
    let rows;
    try { open(); rows = spendRows.all(range.from); } catch (error) { logOnce(error); return range; }
    const out = new Map();
    rows.forEach((row, i) => {
      const next = rows[i + 1], diff = next && next.provider === row.provider && next.key === row.key && next.day === nextDay(row.day) ? next.start - row.start : null;
      const exact = diff !== null && diff >= row.usd - 1e-9;
      const key = row.provider + ' ' + row.day, had = out.get(key);
      const usd = exact ? diff : row.usd, partial = !exact && row.day !== today;
      out.set(key, { provider: row.provider, day: row.day, usd: (had?.usd ?? 0) + usd, keys: (had?.keys ?? 0) + 1, partial: Boolean(had?.partial) || partial, today: row.day === today });
    });
    return { ...range, rows: [...out.values()].sort((a, b) => (a.day < b.day ? 1 : a.day > b.day ? -1 : 0)) };
  };
  const timer = everyMs > 0 ? setInterval(tick, everyMs) : null;
  timer?.unref?.();
  return { tick, annotate, recordSpend, readSpend, close() { closed = true; clearInterval(timer); db?.close(); db = null; } };
}
