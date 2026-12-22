// How big each plan is, learned from P9's own records, so a front chat can pick a provider by the work it has left, not by
// its % left (a $20 plan at 65% left holds far less than a $200 one at 56%). Work is weighted tokens (units: input + 5 x
// output + 0.1 x cache read + 2 x cache write) from telemetry.db's turns; the % is usage-limits.db's 7-day window. For each
// pair of readings in one window (same reset), the units of that provider's turns that ended between them over the points
// the % rose; only pairs where P9 had a turn count, since a % that rose with none here is use outside this P9 (another
// machine, the vendor's own app). Work that has not moved the % yet (a flat pair, or a reading that shows it one poll
// late) carries to the next rise in that window; a rise is outside use only with no turn in its pair or the one before. Only turns that spend the plan count: a profile's run on another account
// does not, and providers on one pool (agents.mjs usage.pool) share their turns, as they share the %. Each day's units over
// its points; the size is the median of the days with 3 points or more, over the last 21 days, so a plan the vendor
// changed is relearned. Fewer than 3 such days: null (not known yet). Read-only; measured at most once every 10 minutes.
import { DatabaseSync } from 'node:sqlite';
import { CATALOG } from './agents.mjs';

const DAY = 86_400_000, SPAN = 21 * DAY, MIN_POINTS = 3, MIN_DAYS = 3, EVERY = 10 * 60_000;
const UNITS = 'coalesce(input_tokens,0) + 5 * coalesce(output_tokens,0) + 0.1 * coalesce(cached_read_tokens,0) + 2 * coalesce(cached_write_tokens,0)';
const median = (xs) => { const s = [...xs].sort((a, b) => a - b), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const readDb = (file) => { try { const db = new DatabaseSync(file, { readOnly: true }); db.exec('PRAGMA busy_timeout = 1000'); return db; } catch { return null; } };
const poolOf = (id) => CATALOG.find((a) => a.id === id)?.usage.pool ?? id;

// { <provider>: { unitsPerPercent, days } | null } for every provider with 7-day readings; {} when either file cannot be read.
export function measurePlanSizes({ limitsFile, turnsFile, now = Date.now() }) {
  const limits = readDb(limitsFile), turns = readDb(turnsFile);
  try {
    if (!limits || !turns) return {};
    const since = now - SPAN, out = {};
    const readings = limits.prepare("SELECT provider, as_of AS at, used_pct AS used, resets_at AS resets FROM limits WHERE win = 'sevenDay' AND as_of > ? ORDER BY provider, as_of").all(since);
    const spent = turns.prepare(`SELECT provider, end_at AS at, ${UNITS} AS units FROM turns WHERE end_at > ? AND provider IS NOT NULL AND coalesce(profile, 0) = 0 ORDER BY end_at`).all(since);
    const byPool = Map.groupBy(spent, (t) => poolOf(t.provider));
    for (const [provider, rows] of Map.groupBy(readings, (r) => r.provider)) {
      const mine = byPool.get(poolOf(provider)) ?? [], days = new Map();
      let i = 0, carried = 0, before = 0; // before: the previous pair's units
      for (let k = 1; k < rows.length; k++) {
        const a = rows[k - 1], b = rows[k];
        while (i < mine.length && mine[i].at <= a.at) i++;
        let units = 0;
        for (let j = i; j < mine.length && mine[j].at <= b.at; j++) units += mine[j].units;
        const last = before; before = units;
        if (a.resets !== b.resets || b.used < a.used) { carried = 0; continue; } // a new window
        carried += units;
        if (b.used === a.used) continue; // flat: the work waits for the next rise
        if (!units && !last && !carried) continue; // a rise with no work here in this pair or the one before: use outside this P9
        units = carried; carried = 0; // may be 0: a late rise of work an earlier rise already took
        const day = Math.floor(b.at / DAY), d = days.get(day) ?? { units: 0, points: 0 };
        d.units += units; d.points += b.used - a.used; days.set(day, d);
      }
      const per = [...days.values()].filter((d) => d.points >= MIN_POINTS).map((d) => d.units / d.points);
      out[provider] = per.length >= MIN_DAYS ? { unitsPerPercent: Math.round(median(per)), days: per.length } : null;
    }
    return out;
  } catch { return {}; } finally { limits?.close(); turns?.close(); }
}

// A cached measurePlanSizes: measured again only after EVERY.
export function planSizes({ limitsFile, turnsFile, now = Date.now }) {
  let at = -Infinity, last = {};
  // An empty answer (a file not there yet, a read that failed) is not kept: the next call measures again.
  return () => { const t = now(); if (t - at >= EVERY) { last = measurePlanSizes({ limitsFile, turnsFile, now: t }); at = Object.keys(last).length ? t : -Infinity; } return last; };
}
