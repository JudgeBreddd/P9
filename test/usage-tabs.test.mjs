// A3 (2): the Usage page's Tokens and Cost tabs. A ledger written before the daemon starts goes through the real watcher
// into telemetry.db, and /usage/turns answers the hand-worked figures below; the renderer's edge cases are at the end.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, statSync } from 'node:fs';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { chromium } from '@playwright/test';
import { openLedger } from '../apps/server/ledger.mjs';
import { historyHtml } from '../apps/web/src/usage-history.mjs';
import { startUsageHistory } from '../apps/server/usage-history.mjs';
import { daemon, remoteDaemon, root, http, authenticated, passkeyDevice, enrollDevice } from './helpers.mjs';

const esc = (v) => String(v).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const HOUR = 3600000, DAY = 24 * HOUR;
const id = (n) => n.repeat(8) + '-0000-4000-8000-' + n.repeat(12);
const usage = (inputTokens, outputTokens, cachedReadTokens, cachedWriteTokens) =>
  ({ stopReason: 'end_turn', usage: { inputTokens, outputTokens, cachedReadTokens, cachedWriteTokens, totalTokens: inputTokens + outputTokens + cachedReadTokens + cachedWriteTokens } });
const chat = (conversation, provider, model, at, turns, created = {}) => [[conversation, 'created', { provider, title: 't', folder: '', ...created }, at],
  [conversation, 'config', { model: { current: model, options: [{ value: model }] }, pickers: [] }, at + 1],
  ...turns.flatMap((end, i) => [[conversation, 'user', { text: 'x' }, at + 10 + i * 100], [conversation, 'turn-end', end, at + 50 + i * 100]])];
// Hand-worked, opus at $4 / $20 / $0.20 / $8 per million (input, output, cache read, cache write), sonnet $2 / $10:
// 7 days: opus 23,500 + 44,500 and the codex provider's 62,000 = 130,000 tokens over 3 turns in 2 chats; cost
// (4,000 + 10,000 + 4,000 + 16,000 + 12,000 + 30,000 + 8,000) / 1e6 = $0.084, the codex turn no price; cache savings
// (62,000 x 4 - 60,000 x 0.2 - 2,000 x 8) / 1e6 = $0.22. 30 days adds sonnet's 3,000 tokens and $0.014: 133,000, $0.098.
// 90 days adds an OpenRouter profile chat: 1,000 input tokens at $3 per million ($0.003), and a :nitro turn with no price.
const routed = (model) => ({ ...usage(1000, 0, 0, 0), origin: { pool: 'openrouter', model } });
const seed = (now) => [
  ...chat(id('a'), 'claude', 'opus', now - 2 * HOUR, [usage(1000, 500, 20000, 2000), usage(3000, 1500, 40000, 0)]),
  ...chat(id('b'), 'codex', 'gpt-6.1-sol', now - 3 * DAY, [usage(10000, 2000, 50000, 0)]),
  ...chat(id('c'), 'claude', 'sonnet', now - 10 * DAY, [usage(2000, 1000, 0, 0)]),
  ...chat(id('d'), 'claude', 'moonshot/kimi-k3', now - 40 * DAY, [routed('moonshot/kimi-k3'), routed('moonshot/kimi-k3:nitro')], { profile: true }),
];
const priceList = JSON.stringify({ data: [{ id: 'moonshot/kimi-k3', pricing: { prompt: '0.000003', completion: '0.000015' } }] });

// The Tokens and Cost figures the Usage page draws, from the daemon's own answers: GET /usage/turns by range, its stored
// OpenRouter key spend, and the telemetry-tab switch. How /next draws them, and hides Tokens and Cost when the switch
// is off: next-live-4's "the Usage page shows each plan's windows"; main's refusal of a bad range: next-live-2's "/next in the desktop app".
const turnsOf = (page) => (page.rows ?? []).reduce((n, r) => n + r.turns, 0);
const sum = (page, key) => (page.rows ?? []).reduce((n, r) => n + (r[key] ?? 0), 0);
const near = (a, b, what) => assert.ok(Math.abs(a - b) < 0.0005, `${what}: ${a} is not ${b}`);
const seeded = (extra = {}) => async (paths) => {
  const dir = path.join(paths.directory, 'ownership');
  await mkdir(dir, { mode: 0o700 });
  const ledger = openLedger(path.join(dir, 'p9.db'));
  const insert = ledger.db.prepare('INSERT INTO events (conversation, type, data, at) VALUES (?, ?, ?, ?)');
  for (const [conversation, type, data, at] of seed(extra.now ?? Date.now())) insert.run(conversation, type, JSON.stringify(data), at);
  ledger.db.close();
  if (extra.spend) { const history = startUsageHistory({ file: path.join(dir, 'usage-limits.db'), read: async () => ({}), everyMs: 0 });
    extra.spend(history); history.close(); }
  return { args: ['--acp-override', path.join(root, 'test/fake-acp-agent.mjs'), '--ownership', dir], env: extra.env ?? {} };
};

test('A3 (2): /usage/turns gives the Tokens and Cost tabs\' figures from telemetry.db, by range, with the key spend', { timeout: 120000 }, async (t) => {
  const api = createServer((req, res) => { if (req.url === '/api/v1/models') res.writeHead(200, { 'content-type': 'application/json' }).end(priceList); else res.writeHead(404).end(); });
  await new Promise((resolve) => api.listen(0, '127.0.0.1', resolve));
  t.after(() => { api.closeAllConnections(); api.close(); });
  // Two OpenRouter keys sampled on one day (a key replaced): $2 and $3, one recorded total.
  const instance = await daemon(t, undefined, false, seeded({ env: { P9_OPENROUTER_USAGE_API: `http://127.0.0.1:${api.address().port}` },
    spend: (history) => { for (const [hash, usd] of [['a', 2], ['b', 3]]) history.recordSpend({ provider: 'openrouter', keyHash: hash.repeat(64), day: usd, total: usd, at: Date.now() - 2 * DAY }); } }));
  const call = (route, method = 'GET', body) => http({ socketPath: instance.credentials.socketPath, route, method,
    headers: { ...authenticated(instance.credentials), ...(body && { 'content-type': 'application/json' }) }, body: body && JSON.stringify(body) })
    .then((r) => ({ status: r.status, body: JSON.parse(r.text) }));
  // The first start rebuilds telemetry.db from the ledger; the route says so (never ok with part of it) until it is done.
  let week;
  for (const end = Date.now() + 60000; Date.now() < end; await new Promise((r) => setTimeout(r, 250))) {
    week = (await call('/usage/turns?days=7')).body;
    assert.ok(week.state !== 'ok' || turnsOf(week) === 3, 'ok only with the whole history: ' + JSON.stringify(week));
    if (week.state === 'ok') break;
  }
  assert.equal(week.state, 'ok');
  assert.deepEqual([sum(week, 'total'), turnsOf(week), Object.values(week.chats).reduce((a, b) => a + b, 0)], [130000, 3, 2], '130K, 3 turns · 2 chats');
  assert.deepEqual(week.rows.map((r) => r.model).sort(), ['gpt-6.1-sol', 'opus'], 'the 10-day-old turn is outside 7 days');
  near(sum(week, 'usd'), 0.084, 'cost'); near(sum(week, 'saved'), 0.22, 'cache savings');
  const codex = week.rows.find((r) => r.model === 'gpt-6.1-sol');
  assert.deepEqual([codex.priced, codex.usd], [0, null], 'a turn with no price is null, never $0');
  assert.equal(week.rows.reduce((n, r) => n + r.priced, 0), 2, '2 of 3 turns have a price');
  const month = (await call('/usage/turns?days=30')).body;
  assert.equal(sum(month, 'total'), 133000); near(sum(month, 'usd'), 0.098, '30 days\' cost');
  assert.ok(month.rows.some((r) => r.model === 'sonnet'), '30 days reaches the 10-day-old turn');
  assert.equal(new Set(month.rows.map((r) => r.day)).size, 3, 'three days with turns');
  // 90 days reaches the OpenRouter profile chat: priced from OpenRouter's list; the :nitro turn is a routing variant, no price.
  const quarter = (await call('/usage/turns?days=90')).body;
  const routed = quarter.rows.filter((r) => r.pool === 'openrouter');
  assert.deepEqual(routed.map((r) => [r.model, r.profile, r.variant, r.usd === null]).sort(), [['moonshot/kimi-k3', true, false, false], ['moonshot/kimi-k3:nitro', true, true, true]]);
  near(routed.find((r) => !r.variant).usd, 0.003, 'priced from the list');
  assert.ok(quarter.openRouterPricesAsOf, 'OpenRouter prices as of');
  assert.deepEqual(quarter.keySpend.rows.map(({ usd, keys, name }) => [usd, keys, name]), [[5, 2, 'OpenRouter']], 'two keys, one recorded total');

  // A3 (3): Settings > General's switch (the ledger's telemetry-tab pref): GET /usage says it, the route keeps a boolean only.
  assert.equal((await call('/usage')).body.telemetryTab, true);
  for (const show of [false, true]) {
    assert.deepEqual((await call('/telemetry-tab', 'POST', { show })).body, { show });
    assert.equal((await call('/usage')).body.telemetryTab, show, 'the daemon kept the switch');
  }
  for (const bad of [{ show: 'no' }, { show: false, more: 1 }, []]) assert.equal((await call('/telemetry-tab', 'POST', bad)).status, 400, JSON.stringify(bad));
});

// The watcher makes telemetry.db a moment after the daemon starts, once its first sample is written. A lock on the samples
// file (the watcher waits a second for it) holds that moment open: the history is there, but no file says so yet.
test('/usage/turns never says there are no turns before the watcher has made telemetry.db', { timeout: 120000 }, async (t) => {
  let lock, file;
  const instance = await daemon(t, undefined, false, async (paths) => {
    const extra = await seeded()(paths), dir = path.join(paths.directory, 'ownership');
    file = path.join(dir, 'telemetry.db');
    lock = new DatabaseSync(path.join(dir, 'telemetry-samples.db'));
    t.after(() => { if (lock.isOpen) lock.close(); });
    lock.exec('BEGIN EXCLUSIVE');
    return extra;
  });
  let page, early = 0;
  for (const end = Date.now() + 60000; Date.now() < end; await new Promise((r) => setTimeout(r, 25))) {
    const missing = !existsSync(file);
    page = JSON.parse((await http({ socketPath: instance.credentials.socketPath, route: '/usage/turns?days=7', method: 'GET', headers: authenticated(instance.credentials) })).text);
    if (missing) early += 1; else if (lock.isOpen) lock.close();
    assert.ok(page.state !== 'ok' || turnsOf(page) === 3, `ok only with the whole history (file ${missing ? 'not made yet' : 'there'}): ${JSON.stringify(page)}`);
    if (page.state === 'ok') break;
  }
  assert.equal(page.state, 'ok');
  if (!early) t.skip('the server started too slowly to answer before the file was made'); // so a pass is always proof
});

// A3 (3): a paired phone reads the same /usage/turns and has the same switch, and turning it off hides the view only: the
// watcher keeps writing telemetry.db.
test('A3 (3): a phone reads /usage/turns and can turn the tabs off; off, turns are still recorded', { timeout: 120000 }, async (t) => {
  const server = await remoteDaemon(t, { setup: seeded() });
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const session = await enrollDevice(server, await passkeyDevice(browser, server, 'phone'));
  const fromPhone = async (route) => {
    for (let i = 0; i < 240; i += 1) { const r = await server.remote(route, { session }); if (r.body?.state === 'ok' && r.body.rows?.length) return r; await new Promise((x) => setTimeout(x, 250)); }
    throw new Error(route + ' never answered ok');
  };
  assert.equal(turnsOf((await fromPhone('/usage/turns?days=7')).body), 3, 'the phone reads the same figures');
  const tried = await server.remote('/telemetry-tab', { method: 'POST', session, body: { show: false }, headers: { 'x-p9-op': randomUUID() } });
  assert.deepEqual([tried.status, tried.body], [200, { show: false }]);
  assert.equal((await server.desk('/usage')).body.telemetryTab, false, 'one switch for every screen');
  const made = await server.desk('/chat', 'POST', { provider: 'claude' });
  assert.equal((await server.desk('/chat/' + made.body.conversation + '/prompt', 'POST', { text: 'hello' })).status, 202);
  const count = async () => turnsOf((await server.desk('/usage/turns?days=1')).body);
  for (const end = Date.now() + 30000; await count() !== 3 && Date.now() < end;) await new Promise((r) => setTimeout(r, 500));
  assert.equal(await count(), 3, 'the turn ended while the switch was off is in telemetry.db');
});

// The Cost tab's stored OpenRouter key spend: the daemon's usage poll reads the key's day and total from OpenRouter and
// keeps them per UTC day in usage-limits.db. The daemon's clock is held at noon UTC today (P9_TEST_CLOCK_SHIFT_MS), the
// same clock the stored days are dated by, so the test cannot cross UTC midnight. Two earlier days are stored before it starts, under the same key: three
// days ago was last read at noon and has no next-day reading (at least $1.10); yesterday began at $10.00 and today
// began at 12.50 - 0.42 = $12.08, so yesterday spent exactly $2.08. Token counts need a management key.
test('/usage/turns gives the stored OpenRouter key spend per UTC day, exact, at least or so far, and asks no token counts of OpenRouter', { timeout: 120000 }, async (t) => {
  const seen = [];
  const api = createServer((req, res) => { seen.push(req.url); res.setHeader('content-type', 'application/json');
    if (req.url === '/api/v1/key') return res.end(JSON.stringify({ data: { limit: null, usage: 12.5, usage_daily: 0.42, usage_weekly: 3, usage_monthly: 9 } }));
    res.statusCode = 404; res.end('{}'); });
  await new Promise((resolve) => api.listen(0, '127.0.0.1', resolve));
  t.after(() => api.close());
  const key = 'tok-or-spend', keyHash = createHash('sha256').update(key).digest('hex'), real = Date.now();
  const noonToday = Date.parse(new Date(real).toISOString().slice(0, 10) + 'T12:00:00Z');
  const utc = (back) => new Date(noonToday - back * DAY).toISOString().slice(0, 10);
  const scratch = await mkdtemp(path.join(os.tmpdir(), 'p9-key-cmd-')), ran = path.join(scratch, 'ran');
  t.after(() => rm(scratch, { recursive: true, force: true }));
  const noon = (back) => Date.parse(utc(back) + 'T12:00:00Z');
  const server = await remoteDaemon(t, { setup: seeded({ now: real, env: { P9_OPENROUTER_USAGE_API: `http://127.0.0.1:${api.address().port}`, P9_TEST_CLOCK_SHIFT_MS: String(noonToday - Date.now()) },
    spend: (history) => { history.recordSpend({ provider: 'openrouter', keyHash, day: 1.1, total: 5, at: noon(3) });
      history.recordSpend({ provider: 'openrouter', keyHash, day: 0.4, total: 10.4, at: noon(1) }); } }) });
  const call = async (route, method = 'GET', body) => (await server.desk(route, method, body)).body;
  // A key from a command is never read for spend, and Cost says so without running the command.
  await call('/profiles', 'POST', { name: 'OpenRouter cmd', baseUrl: 'https://openrouter.ai/api', models: ['moonshot/kimi-k3'], command: `touch ${ran}` });
  const gap = (await call('/usage/turns?days=7')).keySpend;
  assert.deepEqual(gap.gaps, [{ name: 'OpenRouter', reason: 'key comes from a command; read at chat start only' }]);
  assert.deepEqual([gap.from, gap.to], [utc(6), utc(0)], 'the range is UTC days by the daemon\'s clock');
  // Nothing is read before the usage poll runs: the stored days show, today does not yet. A saved key ends the gap.
  await call('/profiles', 'POST', { name: 'OpenRouter', baseUrl: 'https://openrouter.ai/api', models: ['moonshot/kimi-k3'], key });
  const stored = (await call('/usage/turns?days=7')).keySpend;
  assert.deepEqual([stored.rows.map((row) => row.day), stored.gaps], [[utc(1), utc(3)], []]);
  assert.equal(seen.length, 0, 'no OpenRouter read before Usage is open');
  // Opening Usage (GET /usage) runs the poll, which reads the key's day: today shows, so far.
  await call('/usage');
  let turns;
  for (const end = Date.now() + 60000; Date.now() < end; await new Promise((r) => setTimeout(r, 250))) {
    turns = await call('/usage/turns?days=7');
    if (turns.keySpend.rows.some((row) => row.today)) break;
  }
  assert.deepEqual(turns.keySpend.rows.map(({ day, usd, keys, partial, today, name }) => [day, Math.round(usd * 100) / 100, keys, partial, today, name]),
    [[utc(0), 0.42, 1, false, true, 'OpenRouter'], [utc(1), 2.08, 1, false, false, 'OpenRouter'], [utc(3), 1.1, 1, true, false, 'OpenRouter']]);
  assert.equal(JSON.stringify(turns).includes(keyHash.slice(0, 16)), false, 'no key hash in the answer');
  assert.deepEqual([...new Set(seen)], ['/api/v1/key'], 'only the key is read: no credits or activity call');
  assert.equal(statSync(ran, { throwIfNoEntry: false }), undefined, 'the key command never ran');
});

// The figures' edge cases, on the renderer alone: a count no turn reported, a remote daemon a day ahead, a net cache cost.
test('A3 (2): a missing count is a dash, never 0; a partial one is marked everywhere; the chart keeps the daemon\'s days; an older daemon says so', () => {
  const day = (n) => new Date(Date.now() + n * DAY).toLocaleDateString('sv');
  const row = (d, input, total, kInput, kTotal) => ({ day: d, provider: 'p', model: 'm', profile: false, turns: 2, measured: 2,
    known: { input: kInput, output: 0, cacheRead: 0, cacheWrite: 0, total: kTotal }, priced: 0, estimated: 0,
    input, output: null, cacheRead: null, cacheWrite: null, total, cost: null, usd: null, saved: -0.001 });
  // The daemon is a day ahead of this desktop: its range runs to tomorrow here.
  const page = { state: 'ok', days: 7, since: Date.now() - 7 * DAY, from: day(-6), to: day(1), pricesAsOf: '2026-11-03', chats: { p: 1 },
    rows: [row(day(0), 1000000, null, 2, 0), row(day(1), 500, 800, 1, 1)] };
  const html = historyHtml({ tab: 'tokens', days: 7, by: 'model', page }, esc, {});
  const text = html.replace(/<[^>]+>/g, ' ').replace(/&lt;/g, '<').replace(/\s+/g, ' ');
  assert.match(text, /Processed tokens 800 1 of 4 turns/, 'the total over the one turn that reported it, marked partial');
  assert.match(text, /Uncached input 1M 3 of 4 turns/);
  assert.match(text, /Output — /, 'no turn reported output: a dash, not 0');
  assert.match(text, /Cache savings −<\$0\.01/, 'a net cache cost reads negative, never $-0.00');
  assert.ok(html.includes(`title="${day(1)}: `), 'the daemon\'s day ahead of this desktop has its column');
  assert.match(text, /1 of 4 turns reported a token total/);
  assert.ok(html.includes(`<div class="uh-axis"><span>${day(-6)}</span>`), "the axis starts at the daemon's first day");
  // A partial figure is marked wherever it shows, not only in the totals.
  // In text, so a keyboard and a screen reader reach it; a share is of the reported tokens, so it has none.
  assert.match(text, /p 1 chat 100% 800 1\/4 /, 'the provider line marks its total');
  assert.match(text, /1 m no price 100% 800 1\/4 /, 'the breakdown row marks its tokens');
  assert.match(text, /Share of reported tokens/);
  assert.match(text, /Shares are of the reported tokens\./, 'the provider lines\' shares say so too');
  assert.match(text, /Input 1M 3\/4 /, 'the legend marks a partial type');
  assert.ok(html.includes(`title="${day(1)}: 800 (1 of 2 turns)"`), 'the hover says how many turns the day counts');
  assert.match(html, /aria-label="Input 100%, Cache read not reported, Cache write not reported, Output not reported"/);
  // A turn with no provider: its chats are under 'unknown', as the daemon counts them. A sub-cent cost reads <$0.01.
  const priced = { ...row(day(0), 10, 10, 1, 1), provider: null, model: 'opus', priced: 1, usd: 0.006, cost: { input: 0.006, output: 0, cacheRead: 0, cacheWrite: 0 } };
  const cost = historyHtml({ tab: 'cost', days: 7, by: 'model', page: { ...page, chats: { unknown: 1 }, rows: [priced] } }, esc, {})
    .replace(/<[^>]+>/g, ' ').replace(/&lt;/g, '<').replace(/\s+/g, ' ');
  assert.match(cost, /unknown 1 chat 100% <\$0\.01 1\/2 /, 'the unknown provider has its chat; the sub-cent cost is <$0.01, marked 1 of 2 priced');
  assert.match(cost, /Estimated cost <\$0\.01 1 of 2 turns Input <\$0\.01 1 of 2 turns/, 'each dollar total says its priced turns');
  assert.match(cost, /Input <\$0\.01 1\/2 Cache read/, 'and so does the legend');
  assert.doesNotMatch(cost, /OpenRouter prices/, 'no OpenRouter row priced: no OpenRouter date');
  const routed = historyHtml({ tab: 'cost', days: 7, by: 'model', page: { ...page, openRouterPricesAsOf: '2026-12-01', rows: [priced, { ...priced, provider: 'p', profile: true, pool: 'openrouter' }] } }, esc, {})
    .replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
  assert.match(routed, /prices as of 2026-11-03 · OpenRouter prices as of 2026-12-01/, 'a priced OpenRouter profile row names the date of that list too');
  // One model on OpenRouter and on another profile: two rows, the OpenRouter one named and priced, the other with no price.
  const other = { ...priced, provider: 'p', model: 'm/x', profile: true, pool: null, priced: 0, usd: null, cost: null };
  const both = historyHtml({ tab: 'cost', days: 7, by: 'model', page: { ...page, openRouterPricesAsOf: '2026-12-01', rows: [{ ...other, pool: 'openrouter', priced: 1, usd: 0.5 }, other] } }, esc, {})
    .replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
  assert.match(both, / 1 m\/x \(profile · OpenRouter\) \$0\.50 /, 'the OpenRouter row, priced');
  assert.match(both, / 2 m\/x \(profile\) no price /, 'the other profile\'s row, apart');
  // A routing variant of a listed model is told apart from a model with no price.
  const variant = historyHtml({ tab: 'cost', days: 7, by: 'model', page: { ...page, openRouterPricesAsOf: '2026-12-01', rows: [{ ...other, model: 'm/x:nitro', pool: 'openrouter', variant: true }] } }, esc, {})
    .replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
  assert.match(variant, /2 turns on an OpenRouter routing variant \(such as :nitro or :floor\) have no price: OpenRouter lists a price only for the model itself\./);
  // A daemon from before from/to (the route as first merged): the chart runs from this desktop's start to the last row.
  const { from, to, ...older } = page;
  const old = historyHtml({ tab: 'tokens', days: 7, by: 'model', page: older }, esc, {});
  assert.ok(old.includes(`<div class="uh-axis"><span>${day(-7)}</span>`) && old.includes(`title="${day(1)}: `) && !old.includes('Invalid'), 'an older answer still draws its days');
  assert.match(historyHtml({ tab: 'cost', days: 30, page: { state: 'unsupported', days: 7 } }, esc, {}), /older than this app/, 'for any range');
});

// The key spend table on the renderer alone: Cost only, with its UTC days named; two keys' spend reads as a recorded
// total across sampled keys; it stays beside the turn history's status, and a key P9 cannot read says why.
test('the key spend table shows on the Cost tab only, names its UTC days, and stands apart from the turn history', () => {
  const keySpend = { from: '2026-11-28', to: '2026-12-04', gaps: [], rows: [{ provider: 'openrouter', name: 'OpenRouter', day: '2026-12-04', usd: 5, keys: 2, partial: false, today: true }] };
  const page = { state: 'ok', days: 7, since: 0, from: '2026-11-28', to: '2026-12-04', pricesAsOf: '2026-11-03', rows: [], chats: {}, keySpend };
  const cost = historyHtml({ tab: 'cost', days: 7, by: 'model', page }, esc, {});
  assert.match(cost, /No turns in this range\..*data-uh-spend.*Recorded spend across the OpenRouter keys P9 sampled, <span class="uh-day">2026-11-28<\/span> to <span class="uh-day">2026-12-04<\/span> \(UTC\)/s);
  assert.match(cost, /<td>2026-12-04<\/td><td>2<\/td><td>\$5\.00 <small class="muted">so far<\/small>/, 'the day says two keys');
  assert.match(cost, /Recorded total, <span class="uh-day">2026-11-28<\/span> to <span class="uh-day">2026-12-04<\/span> \(UTC\).*\$5\.00/s);
  assert.match(cost, /each time its usage poll reads the key/, 'collection is the usage poll, not the open window');
  assert.doesNotMatch(cost, /Spent on your/);
  const one = historyHtml({ tab: 'cost', days: 1, by: 'model', page: { ...page, days: 1, keySpend: { ...keySpend, from: '2026-12-04' } } }, esc, {});
  assert.match(one, /sampled, <span class="uh-day">2026-12-04<\/span> \(UTC\)/, 'one day is named once');
  for (const state of ['rebuilding', 'unavailable']) {
    const html = historyHtml({ tab: 'cost', days: 7, by: 'model', page: { state, days: 7, since: 0, keySpend } }, esc, {});
    assert.match(html, new RegExp(`data-uh-state="${state}".*data-uh-spend.*\\$5\\.00`, 's'), `${state}: the saved spend still shows`);
  }
  const gap = { from: '2026-11-28', to: '2026-12-04', rows: [], gaps: [{ name: 'OpenRouter', reason: 'key comes from a command; read at chat start only' }] };
  const why = historyHtml({ tab: 'cost', days: 7, by: 'model', page: { ...page, keySpend: gap } }, esc, {});
  assert.match(why, /data-uh-spend-gap>No OpenRouter spend recorded: key comes from a command; read at chat start only\./, 'no rows: the reason');
  assert.match(historyHtml({ tab: 'cost', days: 7, by: 'model', page: { ...page, keySpend: { ...keySpend, gaps: gap.gaps } } }, esc, {}), /\$5\.00.*data-uh-spend-gap/s, 'rows: the reason too');
  assert.doesNotMatch(historyHtml({ tab: 'tokens', days: 7, by: 'model', page }, esc, {}), /data-uh-spend/);
  assert.doesNotMatch(historyHtml({ tab: 'cost', days: 7, by: 'model', page: { ...page, keySpend: { ...keySpend, rows: [] } } }, esc, {}), /data-uh-spend/, 'nothing stored, nothing to say');
  assert.doesNotMatch(historyHtml({ tab: 'cost', days: 7, by: 'model', page: { ...page, keySpend: undefined } }, esc, {}), /data-uh-spend/, 'an older daemon sends none');
});
