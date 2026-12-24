// O244 (b): P9 keeps its own record of plan use. Every 10 minutes one row per provider and window goes into
// usage-limits.db beside the ledger: used %, when it resets, the projected % at that reset, the pace word and how old
// the reading was. /usage and plan_usage carry the projection. Providers come from the readings, so a catalog-only agent
// gets rows with no source change.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import os from 'node:os';
import path from 'node:path';
import { daemon, http, authenticated, root } from './helpers.mjs';

const MIN = 60000, HOUR = 60 * MIN, T0 = Date.UTC(2026, 10, 24, 12);
const load = () => import('../apps/server/usage-history.mjs').catch(() => ({}));
const file = async () => path.join(await mkdtemp(path.join(os.tmpdir(), 'p9-usage-history-')), 'usage-limits.db');

test('O244: stub readings at known times give the projection and pace word, and each tick writes one row per provider and window, a catalog-only one too', async () => {
  const { startUsageHistory, projectAt } = await load();
  assert.equal(typeof startUsageHistory, 'function', 'usage-history.mjs records plan use');
  // Window average: 5 h window, 2 h gone, 40% used -> 20%/h, 3 h left -> 100%.
  const five = (used, at) => ({ usedPercent: used, resetsAt: T0 + 3 * HOUR, windowMins: 300, at });
  assert.equal(projectAt(five(40), T0, null), 100);
  // With a reading 60 min before: 40 -> 46 is 6%/h, 2 h left -> 58%.
  assert.equal(projectAt(five(46), T0 + 60 * MIN, { at: T0, used: 40 }), 58);
  assert.equal(projectAt({ ...five(40), resetsAt: T0 - MIN }, T0, null), null, 'a window already reset has no projection');
  assert.equal(projectAt({ ...five(2), resetsAt: T0 + 299 * MIN }, T0, null), null, 'one minute in, the average says nothing yet');
  assert.equal(projectAt(five(38), T0, { at: T0 - HOUR, used: 40 }), 95, 'a reading revised down: the window average, not a flat or falling rate');
  assert.equal(projectAt(five(46), T0, { at: T0 - HOUR, used: 40 }), 64, 'a reading 60 min before: 6%/h, 3 h left');

  let reading = null;
  const at = { now: T0 }, f = await file();
  const history = startUsageHistory({ file: f, read: async () => reading, everyMs: 0, now: () => at.now });
  const third = (used, asOf) => ({ fiveHour: { usedPercent: used, resetsAt: T0 + 3 * HOUR, windowMins: 300 },
    sevenDay: { usedPercent: 10, resetsAt: T0 + 100 * HOUR, windowMins: 10080 }, models: [{ name: 'x', usedPercent: 1 }], asOf, stale: false, pool: 'third-plan' });
  reading = { third: third(40, T0 - MIN), claude: null, signedOut: ['codex'] };
  assert.equal(await history.tick(), 2, 'one row per window of the one provider with a reading');
  // 60 min later: the first reading is 61 min old, inside 35-90 min, so the rate comes from it.
  at.now = T0 + 60 * MIN; reading = { third: third(46, at.now - MIN) };
  const shown = history.annotate(reading).third;
  assert.equal(shown.fiveHour.projected, 58.1, 'the projection from the rate since the reading 61 min before');
  assert.equal(history.annotate({ third: { ...third(46, at.now - MIN), stale: true } }).third.fiveHour.projected, null, 'a stale reading gives no forecast');
  assert.equal(await history.tick(), 2);
  history.close();
  const db = new DatabaseSync(f, { readOnly: true });
  const rows = db.prepare('SELECT at, provider, win, used_pct, resets_at, window_mins, projected_pct, pace, as_of, age_ms FROM limits ORDER BY at, win').all().map((r) => ({ ...r }));
  assert.match(db.prepare("SELECT sql FROM sqlite_master WHERE name = 'limits'").get().sql, /STRICT/);
  db.close();
  assert.deepEqual(rows.map((r) => [r.at - T0, r.provider, r.win, r.used_pct, r.pace, r.age_ms]), [
    [0, 'third', 'fiveHour', 40, 'on', MIN], [0, 'third', 'sevenDay', 10, 'headroom', MIN],
    [60 * MIN, 'third', 'fiveHour', 46, 'headroom', MIN], [60 * MIN, 'third', 'sevenDay', 10, 'headroom', MIN]]);
  assert.equal(rows[2].projected_pct, 58.1);
  assert.equal(rows[0].projected_pct, Math.round((40 + 40 / (2 * HOUR - MIN) * (3 * HOUR + MIN)) * 10) / 10, 'the first one falls back to the window average');
  assert.deepEqual([rows[0].resets_at, rows[0].window_mins, rows[0].as_of], [T0 + 3 * HOUR, 300, T0 - MIN]);
  // A read that throws writes nothing and the next tick still works.
  const failing = startUsageHistory({ file: f, read: async () => { throw new Error('boom'); }, everyMs: 0, log: () => {} });
  assert.equal(await failing.tick(), 0);
  failing.close();
});

test('O244: through the daemon, /usage and plan_usage carry the projection and a tick writes usage-limits.db without starting a usage read', { timeout: 90000 }, async (t) => {
  const fake = path.join(root, 'test/fake-acp-agent.mjs');
  const instance = await daemon(t, undefined, false, async () => ({ args: ['--acp-override', fake, '--codex-usage', path.join(root, 'test/fake-codex-app-server.mjs')],
    env: { P9_USAGE_HISTORY_MS: '300' } }));
  await mkdir(path.join(instance.directory, '.codex'), { recursive: true });
  await writeFile(path.join(instance.directory, '.codex', 'auth.json'), '{}');
  const call = (route) => http({ socketPath: instance.credentials.socketPath, route, headers: authenticated(instance.credentials) }).then((r) => JSON.parse(r.text));
  const f = path.join(instance.directory, '.local', 'state', 'p9-foundation', 'usage-limits.db');
  const count = () => { if (!existsSync(f)) return 0; const db = new DatabaseSync(f, { readOnly: true }); try { return db.prepare("SELECT count(*) AS n FROM limits WHERE provider = 'codex'").get().n; } catch { return 0; } finally { db.close(); } };
  // Nobody has looked at usage yet: the ticks start no usage read, so nothing is recorded.
  await new Promise((resolve) => setTimeout(resolve, 1500));
  assert.equal(count(), 0, 'a tick before anyone looks starts no read');
  let page;
  for (let i = 0; i < 40 && !page?.codex; i += 1) { page = (await call('/usage')).limits; if (!page.codex) await new Promise((resolve) => setTimeout(resolve, 250)); }
  assert.ok(Number.isFinite(page.codex.fiveHour.projected), '/usage carries the projection: ' + JSON.stringify(page.codex.fiveHour));
  const plan = await call('/usage/plan');
  assert.equal(typeof plan.providers.codex.fiveHour.projected, 'number', 'plan_usage carries it too');
  for (let i = 0; i < 40 && count() < 1; i += 1) await new Promise((resolve) => setTimeout(resolve, 250));
  assert.ok(count() >= 1, 'a tick after the look wrote codex rows');
});

test('a week window takes its rate over a day: a quiet hour and a busy hour both project the steady figure', async () => {
  const { startUsageHistory, projectAt } = await load();
  const start = T0 - 3 * 24 * HOUR, resets = start + 7 * 24 * HOUR, at = { now: start };
  // Steady use, 10% a day, read 3 days in. The last hour is quiet (no change) or busy (3%).
  const run = async (hourAgo) => {
    let reading;
    const history = startUsageHistory({ file: await file(), read: async () => reading, everyMs: 0, now: () => at.now, log: () => {} });
    // The stored reset wobbles by a second or so between readings of one window.
    const week = (used, asOf, wobble = 0) => ({ third: { sevenDay: { usedPercent: used, resetsAt: resets + wobble, windowMins: 10080 }, asOf } });
    for (const [t, used, wobble] of [[T0 - 25 * HOUR, 20, 1400], [T0 - HOUR, hourAgo, 0]]) { at.now = t; reading = week(used, t, wobble); await history.tick(); }
    at.now = T0;
    const shown = history.annotate(week(30, T0)).third.sevenDay.projected;
    history.close();
    return shown;
  };
  // 10% in the 25 h since the base, 96 h left.
  assert.equal(await run(30), 68.4, 'a quiet hour');
  assert.equal(await run(27), 68.4, 'a busy hour');
  // No reading a day old: the average since the window began, and nothing in the window's first 6 hours.
  const fresh = (gone) => ({ usedPercent: 4, resetsAt: T0 + 168 * HOUR - gone, windowMins: 10080 });
  assert.equal(projectAt(fresh(5 * HOUR), T0, null), null, '5 h into a week says nothing yet');
  assert.equal(projectAt(fresh(6 * HOUR), T0, null), 112);
  // A daily window is not long: 2 h in, 10% used, 22 h left.
  assert.equal(projectAt({ usedPercent: 10, resetsAt: T0 + 22 * HOUR, windowMins: 1440 }, T0, null), 120);
});

test('a week window uses a base 24 to 36 h old whose reset is within a minute, and no other', async () => {
  const { startUsageHistory } = await load();
  const resets = T0 + 4 * 24 * HOUR, at = { now: T0 };
  const run = async (age, wobble = 0) => {
    let reading;
    const history = startUsageHistory({ file: await file(), read: async () => reading, everyMs: 0, now: () => at.now, log: () => {} });
    const week = (used, asOf, off = 0) => ({ third: { sevenDay: { usedPercent: used, resetsAt: resets + off, windowMins: 10080 }, asOf } });
    at.now = T0 - age; reading = week(27, at.now, wobble); await history.tick();
    at.now = T0;
    const shown = history.annotate(week(30, T0)).third.sevenDay.projected;
    history.close();
    return shown;
  };
  // 70 is the average since the window began: no base.
  assert.deepEqual([await run(23 * HOUR), await run(24 * HOUR), await run(36 * HOUR), await run(37 * HOUR)], [70, 42, 38, 70]);
  assert.deepEqual([await run(24 * HOUR, 59000), await run(24 * HOUR, 61000)], [42, 70]);
});

test('O244: the base is the same window and was fresh; a reading is written once; null resets and per-model windows are kept; a failed read recovers; peek starts no read', async () => {
  const { startUsageHistory } = await load();
  assert.equal(typeof startUsageHistory, 'function', 'usage-history.mjs records plan use');
  const f = await file(), at = { now: T0 - 60 * MIN };
  let reading, fail = false;
  const history = startUsageHistory({ file: f, read: async () => { if (fail) throw new Error('down'); return reading; }, everyMs: 0, now: () => at.now, log: () => {} });
  // 61 min before T0: the window before this one (it resets 30 min before T0, at 90%), and a 5 h reading already 15 min old.
  reading = { third: { fiveHour: { usedPercent: 90, resetsAt: T0 - 30 * MIN, windowMins: 300 }, asOf: T0 - 61 * MIN },
    late: { fiveHour: { usedPercent: 0, resetsAt: T0 + 3 * HOUR, windowMins: 300 }, asOf: T0 - 75 * MIN } };
  assert.equal(await history.tick(), 2);
  assert.equal(await history.tick(), 0, 'the same readings again write nothing');
  fail = true;
  assert.equal(await history.tick(), 0, 'a read that throws writes nothing');
  fail = false;
  at.now = T0;
  reading = { third: { fiveHour: { usedPercent: 40, resetsAt: T0 + 3 * HOUR, windowMins: 300 }, sevenDay: { usedPercent: 7, resetsAt: null, windowMins: 10080 },
    models: [{ name: 'big', usedPercent: 5, resetsAt: T0 + 100 * HOUR, windowMins: 10080 }, { name: 'big', usedPercent: 20, resetsAt: T0 + 3 * HOUR, windowMins: 300 }], asOf: T0 },
    late: { fiveHour: { usedPercent: 10, resetsAt: T0 + 3 * HOUR, windowMins: 300 }, asOf: T0 } };
  const shown = history.annotate(reading), atT0 = reading;
  assert.equal(shown.third.fiveHour.projected, 100, 'the last window\'s 90% is not this window\'s base: the window average');
  assert.equal(shown.late.fiveHour.projected, 25, 'a base that was 15 min old when written is not used: the window average');
  assert.equal(shown.third.sevenDay.projected, null, 'no reset, no projection');
  assert.equal(shown.third.models[0].projected, 12.4, 'a per-model window is projected too');
  assert.equal(await history.tick(), 5, 'after the failure the next tick writes again: the null-reset and per-model windows too (big has a 5 h and a weekly one)');
  // The same window by its reset, within a minute: a reading of a window resetting 5 min later is not its base.
  at.now = T0 + 40 * MIN;
  const near = { third: { fiveHour: { usedPercent: 41, resetsAt: T0 + 3 * HOUR + 5 * MIN, windowMins: 300 }, asOf: at.now } };
  assert.equal(history.annotate(near).third.fiveHour.projected, Math.round((41 + 41 / (2 * HOUR - 5 * MIN + 40 * MIN) * (3 * HOUR - 35 * MIN)) * 10) / 10);
  // Another writer holds the database: the tick writes nothing and does not wait; once it lets go, the next writes all.
  reading = { a: { fiveHour: { usedPercent: 1, resetsAt: T0 + 3 * HOUR, windowMins: 300 }, asOf: at.now }, b: { fiveHour: { usedPercent: 1, resetsAt: T0 + 3 * HOUR, windowMins: 300 }, asOf: at.now } };
  const other = new DatabaseSync(f);
  other.exec('BEGIN IMMEDIATE');
  const started = Date.now();
  assert.equal(await history.tick(), 0);
  assert.ok(Date.now() - started < 1000, 'the tick did not wait on the lock');
  assert.equal(other.prepare("SELECT count(*) AS n FROM limits WHERE provider IN ('a', 'b')").get().n, 0, 'nothing partial');
  other.exec('ROLLBACK');
  assert.equal(await history.tick(), 2);
  // A tick whose second row fails writes neither (one transaction); with that fixed, a long provider name is kept.
  const long = 'd'.repeat(70);
  reading = { c: { fiveHour: { usedPercent: 1, resetsAt: T0 + 3 * HOUR, windowMins: 300 }, asOf: at.now }, [long]: { fiveHour: { usedPercent: 1, resetsAt: T0 + 3 * HOUR, windowMins: 300 }, asOf: at.now } };
  other.exec(`CREATE TRIGGER refuse BEFORE INSERT ON limits WHEN NEW.provider = '${long}' BEGIN SELECT RAISE(ABORT, 'refused'); END`);
  assert.equal(await history.tick(), 0);
  assert.equal(other.prepare("SELECT count(*) AS n FROM limits WHERE provider = 'c'").get().n, 0, 'the first row of the failed tick was rolled back');
  other.exec('DROP TRIGGER refuse'); other.close();
  assert.equal(await history.tick(), 2, 'both rows, the 70-character provider name too');
  // A reading taken before its window reset, looked at after: no live projection.
  at.now = T0 + 4 * HOUR;
  assert.equal(history.annotate(atT0).third.fiveHour.projected, null);
  history.close();
  const db = new DatabaseSync(f, { readOnly: true });
  const rows = db.prepare('SELECT provider, win, resets_at, projected_pct, pace FROM limits WHERE as_of = ? ORDER BY provider, win').all(T0).map((r) => ({ ...r }));
  db.close();
  // r3 13: one name with a 5 h and a weekly window (an AGY group) is two rows, the weekly one under its old key.
  assert.deepEqual(rows.filter((r) => r.win.startsWith('models.')).map((r) => r.win), ['models.big', 'models.big.300m']);
  assert.deepEqual(rows.filter((r) => r.win !== 'models.big.300m').map((r) => [r.provider, r.win, r.resets_at === null, r.projected_pct, r.pace]), [
    ['late', 'fiveHour', false, 25, 'headroom'], ['third', 'fiveHour', false, 100, 'on'], ['third', 'models.big', false, 12.4, 'headroom'], ['third', 'sevenDay', true, null, null]]);
  // The tick reads polls with peek(): the last answer, and no read started.
  const { createPoll } = await import('../apps/server/claude-usage.mjs');
  let reads = 0;
  const poll = createPoll({ name: 'test', read: async () => { reads += 1; return {}; }, log: () => {} });
  assert.equal(poll.peek?.(), null, 'peek answers the last reading, none yet');
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(reads, 0, 'peek starts no read');
  await poll.close();
});

test('key spend: a day is exact from the next day\'s start, partial from its last reading, so far today; keys add up and a newer reading wins', async () => {
  const { startUsageHistory } = await load();
  const f = await file(), at = (d, h) => Date.UTC(2026, 11, d, h);
  let clock = at(4, 12);
  const h = startUsageHistory({ file: f, read: async () => ({}), everyMs: 0, now: () => clock, log: () => {} });
  const A = 'a'.repeat(64), B = 'b'.repeat(64), C = 'c'.repeat(64);
  const spend = (provider, keyHash, d, hour, total, day) => h.recordSpend({ provider, keyHash, day, total, at: at(d, hour) });
  spend('openrouter', A, 1, 20, 12, 3); // Dec 1 read at 20:00: 3 so far, so the key had spent 9 when the day began
  spend('openrouter', A, 1, 10, 10, 1); // an older reading of Dec 1 arrives late: it changes nothing
  spend('openrouter', A, 2, 8, 14, 0.5); // Dec 2 began at 13.5, so Dec 1 spent 4.5 (more than its 20:00 reading saw)
  spend('openrouter', A, 4, 9, 20, 2); // no reading on Dec 3: Dec 2 keeps its last reading, at least 0.5
  spend('openrouter', B, 4, 10, 1, 1); // a new key starts its own line and adds to today
  spend('ollama', C, 1, 9, 5, 5);
  spend('ollama', C, 2, 9, 2, 0); // a start lower than the day before's spend (the counter went back): Dec 1 keeps its reading
  h.close();
  const again = startUsageHistory({ file: f, read: async () => ({}), everyMs: 0, now: () => clock, log: () => {} });
  try {
    const { from, to, rows: week } = again.readSpend(7), get = (provider, day) => week.find((row) => row.provider === provider && row.day === day);
    assert.deepEqual([from, to], ['2026-11-28', '2026-12-04'], 'seven UTC days ending today');
    assert.deepEqual(get('openrouter', '2026-12-04'), { provider: 'openrouter', day: '2026-12-04', usd: 3, keys: 2, partial: false, today: true });
    assert.deepEqual(get('openrouter', '2026-12-02'), { provider: 'openrouter', day: '2026-12-02', usd: 0.5, keys: 1, partial: true, today: false });
    assert.deepEqual(get('openrouter', '2026-12-01'), { provider: 'openrouter', day: '2026-12-01', usd: 4.5, keys: 1, partial: false, today: false });
    assert.deepEqual(get('ollama', '2026-12-01'), { provider: 'ollama', day: '2026-12-01', usd: 5, keys: 1, partial: true, today: false });
    assert.equal(get('openrouter', '2026-12-03'), undefined, 'a day not read is left out');
    assert.deepEqual(week.map((row) => row.day), [...week.map((row) => row.day)].sort().reverse(), 'newest first');

    const db = new DatabaseSync(f, { readOnly: true });
    try { assert.deepEqual(db.prepare('SELECT DISTINCT key FROM spend ORDER BY key').all().map((row) => row.key), ['aaaaaaaaaaaaaaaa', 'bbbbbbbbbbbbbbbb', 'cccccccccccccccc'], 'only the start of each key hash is stored'); } finally { db.close(); }
  } finally { again.close(); }
});

// Past 24h at noon UTC is today's UTC day, named as such: yesterday's spend, read yesterday morning, is not in it.
test('key spend covers whole UTC days ending today and says which: Past 24h at noon is today only', async () => {
  const { startUsageHistory } = await load();
  const f = await file(), at = (d, h) => Date.UTC(2026, 11, d, h), A = 'a'.repeat(64);
  const h = startUsageHistory({ file: f, read: async () => ({}), everyMs: 0, now: () => at(4, 12), log: () => {} });
  try {
    h.recordSpend({ provider: 'openrouter', keyHash: A, day: 8, total: 8, at: at(3, 8) });
    h.recordSpend({ provider: 'openrouter', keyHash: A, day: 3, total: 11, at: at(4, 9) });
    const day = h.readSpend(1);
    assert.deepEqual([day.from, day.to], ['2026-12-04', '2026-12-04']);
    assert.deepEqual(day.rows.map((row) => [row.day, row.usd]), [['2026-12-04', 3]]);
    assert.deepEqual(h.readSpend(7).rows.map((row) => [row.day, row.usd]), [['2026-12-04', 3], ['2026-12-03', 8]]);
  } finally { h.close(); }
});
