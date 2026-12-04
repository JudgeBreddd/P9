// A3 (2): the desktop Usage window's Tokens and Cost tabs. A ledger written before the daemon starts goes through the real
// watcher into telemetry.db, the desktop reads /usage/turns through p9.usageTurns(days), and the tabs show the hand-worked
// figures below. Logs "P9_SHOT <name> <png base64>" of each tab outside CI.
import test from 'node:test';
import assert from 'node:assert/strict';
import { statSync } from 'node:fs';
import { mkdir, mkdtemp } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { _electron } from '@playwright/test';
import { openLedger } from '../apps/server/ledger.mjs';
import { historyHtml } from '../apps/web/src/usage-history.mjs';
import { startUsageHistory } from '../apps/server/usage-history.mjs';
import { daemon, remoteDaemon, root, versionSeen, watchStartup, waitStartup, http, authenticated } from './helpers.mjs';
import { phone } from './phone-c16-helpers.mjs';

const esc = (v) => String(v).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const shot = async (locator, name) => { if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT ' + name + ' ' + (await locator.screenshot({ type: 'png' })).toString('base64')); };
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

test('A3 (2): the Usage window\'s Tokens and Cost tabs show the turns from telemetry.db, by range', { timeout: 180000 }, async (t) => {
  const api = createServer((req, res) => { if (req.url === '/api/v1/models') res.writeHead(200, { 'content-type': 'application/json' }).end(priceList); else res.writeHead(404).end(); });
  await new Promise((resolve) => api.listen(0, '127.0.0.1', resolve));
  t.after(() => { api.closeAllConnections(); api.close(); });
  const instance = await daemon(t, undefined, false, async (paths) => {
    const dir = path.join(paths.directory, 'ownership');
    await mkdir(dir, { mode: 0o700 });
    const ledger = openLedger(path.join(dir, 'p9.db'));
    const insert = ledger.db.prepare('INSERT INTO events (conversation, type, data, at) VALUES (?, ?, ?, ?)');
    for (const [conversation, type, data, at] of seed(Date.now())) insert.run(conversation, type, JSON.stringify(data), at);
    ledger.db.close();
    // Two OpenRouter keys sampled on one day (a key replaced): $2 and $3, one recorded total.
    const history = startUsageHistory({ file: path.join(dir, 'usage-limits.db'), read: async () => ({}), everyMs: 0 });
    for (const [hash, usd] of [['a', 2], ['b', 3]]) history.recordSpend({ provider: 'openrouter', keyHash: hash.repeat(64), day: usd, total: usd, at: Date.now() - 2 * DAY });
    history.close();
    return { args: ['--acp-override', path.join(root, 'test/fake-acp-agent.mjs'), '--ownership', dir], env: { P9_OPENROUTER_USAGE_API: `http://127.0.0.1:${api.address().port}` } };
  });
  const profile = path.join(await mkdtemp(path.join(os.tmpdir(), 'p9-usage-tabs-')), 'profile');
  await mkdir(profile); await versionSeen(profile);
  const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE;
  const app = await _electron.launch({ args: [path.join(root, 'apps/desktop/start.cjs'), '--state', instance.state, '--user-data-dir=' + profile], env, chromiumSandbox: true, timeout: 20000 });
  const proc = app.process();
  t.after(async () => { await Promise.race([app.close(), new Promise((resolve) => setTimeout(resolve, 15000))]); proc.kill(); });
  const page = await app.firstWindow(), watch = watchStartup(page);
  await waitStartup(page, watch, page.locator('#rUsage'), { what: 'usage button' });

  // The bridge passes only days (preload.cjs), one of the route's ranges; anything else is refused before the daemon is asked.
  for (const bad of [[5], ['7'], [null], []]) {
    const refused = await page.evaluate((args) => window.p9.usageTurns(...args).then(() => 'answered', (e) => String(e.message)), bad);
    assert.match(refused, /ipc-sender-refused/, 'refused: ' + JSON.stringify(bad));
  }

  await page.locator('#rUsage').click();
  const body = page.locator('#mdlBody');
  await body.locator('[data-utab="limits"][aria-selected="true"]').waitFor();
  // The tablist's keys: ArrowRight from Limits opens Tokens and keeps the focus on its tab.
  await body.locator('[data-utab="limits"]').focus();
  await page.keyboard.press('ArrowRight');
  await body.locator('[data-utab="tokens"][aria-selected="true"]').waitFor();
  assert.equal(await page.evaluate(() => document.activeElement?.dataset.utab), 'tokens');
  // The first start rebuilds telemetry.db from the ledger; the tab says so and reads again until it is done.
  const total = body.locator('[data-uh-total]');
  await total.filter({ hasText: '130K' }).waitFor({ timeout: 60000 });
  const text = () => body.innerText();
  let shown = await text();
  for (const want of ['130K', '3 turns · 2 chats', 'Cache savings', '$0.22', 'Past 24h', 'opus', 'gpt-6.1-sol']) assert.ok(shown.includes(want), `Tokens tab shows ${want}:\n${shown}`);
  assert.ok(!shown.includes('sonnet'), 'the 10-day-old turn is outside 7 days');
  assert.equal(await body.locator('.uh-table').first().locator('tbody tr').count(), 2, 'one breakdown row per model');
  await shot(body, 'usage-tokens-7d');

  await body.locator('[data-utab="cost"]').click();
  await total.filter({ hasText: '$0.08' }).waitFor();
  shown = await text();
  for (const want of ['API estimate', '2 of 3 turns have a price']) assert.ok(shown.includes(want), `Cost tab shows ${want}:\n${shown}`);
  const codexRow = body.locator('.uh-table').first().locator('tbody tr', { hasText: 'gpt-6.1-sol' });
  assert.match(await codexRow.innerText(), /no price/, 'a turn with no price says so, never $0');
  assert.match(await body.locator('.uh-provs li', { hasText: 'no price' }).innerText(), /–/, 'no share of a cost it has none of');
  assert.doesNotMatch(await codexRow.innerText(), /\$0\.00/);
  await shot(body, 'usage-cost-7d');
  await body.locator('.uh-table').first().scrollIntoViewIfNeeded();
  await shot(body, 'usage-cost-7d-table');

  await body.locator('[data-uh-days="30"]').click();
  await total.filter({ hasText: '$0.10' }).waitFor();
  assert.ok((await text()).includes('sonnet'), '30 days reaches the 10-day-old turn');
  await body.locator('[data-uh-by="day"]').click();
  assert.equal(await body.locator('.uh-table').first().locator('tbody tr').count(), 3, 'one breakdown row per day with turns');
  await body.locator('[data-utab="tokens"]').click();
  await total.filter({ hasText: '133K' }).waitFor();
  await shot(body, 'usage-tokens-30d-by-day');

  // 90 days reaches the OpenRouter profile chat: its row names the pool and is priced from OpenRouter's list; the :nitro
  // turn says why it has none.
  await body.locator('[data-utab="cost"]').click();
  await body.locator('[data-uh-by="model"]').click();
  await body.locator('[data-uh-days="90"]').click();
  await body.getByText('routing variant').waitFor();
  shown = await text();
  for (const want of ['moonshot/kimi-k3 (profile · OpenRouter)', 'OpenRouter prices as of', '1 turn on an OpenRouter routing variant (such as :nitro or :floor) has no price'])
    assert.ok(shown.includes(want), `Cost tab shows ${want}:\n${shown}`);
  assert.match(await body.locator('.uh-table').first().locator('tbody tr', { hasText: /moonshot\/kimi-k3 \(/ }).innerText(), /<\$0\.01/, 'priced from the list');
  await body.getByText('routing variant').scrollIntoViewIfNeeded();
  await shot(body, 'usage-cost-90d-openrouter');
  const spend = body.locator('[data-uh-spend]');
  assert.match(await spend.innerText(), /Recorded spend across the OpenRouter keys P9 sampled[\s\S]*\t2\t\$5\.00[\s\S]*Recorded total/, 'two keys, one recorded total');
  await spend.scrollIntoViewIfNeeded();
  await shot(body, 'usage-cost-90d-key-spend');
  await body.locator('[data-uh-days="30"]').click();

  // Limits is the tab it was: the plan windows, unchanged.
  await body.locator('[data-utab="limits"]').click();
  assert.equal(await body.locator('[data-uh-total]').count(), 0);

  // Left on Tokens and closed, the window opens on Limits again (the pace bars); the range picked is kept.
  await body.locator('[data-utab="tokens"]').click();
  await total.filter({ hasText: '133K' }).waitFor();
  await page.keyboard.press('Escape');
  await page.locator('#mdl').waitFor({ state: 'hidden' });
  await page.locator('#rUsage').click();
  await body.locator('[data-utab="limits"][aria-selected="true"]').waitFor();
  assert.equal(await body.locator('[data-uh-total]').count(), 0, 'reopened on Limits');
  await body.locator('[data-utab="tokens"]').click();
  await body.locator('[data-uh-days="30"][aria-pressed="true"]').waitFor();
  await page.keyboard.press('Escape');
  await page.locator('#mdl').waitFor({ state: 'hidden' });

  // A3 (3): Settings > General hides the tabs (the ledger's telemetry-tab pref); the window is Limits alone, and back.
  for (const show of [false, true]) {
    await page.click('#setBtn');
    const box = page.locator('#setDlg[open] #setUsageTabs');
    await box.waitFor({ timeout: 5000 });
    assert.equal(await box.isChecked(), !show);
    await box.setChecked(show);
    // The box is off until the daemon's answer lands in the window; then it shows what the daemon kept.
    await page.locator('#setDlg[open] #setUsageTabs:not([disabled])').waitFor({ timeout: 10000 });
    assert.equal(await box.isChecked(), show);
    assert.equal((await page.evaluate(() => window.p9.usage())).body.telemetryTab, show, 'the daemon kept the switch');
    await page.click('#setClose');
    await page.locator('#rUsage').click();
    await body.locator('.stats').waitFor();
    assert.equal(await body.locator('[data-utab]').count(), show ? 3 : 0, show ? 'the tabs are back' : 'no tabs while the switch is off');
    if (!show) await shot(body, 'usage-tabs-off');
    await page.keyboard.press('Escape');
    await page.locator('#mdl').waitFor({ state: 'hidden' });
  }
});

// A3 (3): the phone's Usage screen has the same tabs over the same /usage/turns, and the switch hides them there too
// while the watcher keeps writing telemetry.db.
test('A3 (3): the phone\'s Usage screen has Tokens and Cost tabs; telemetry-tab off hides them and turns are still recorded', { timeout: 180000 }, async (t) => {
  const server = await remoteDaemon(t, { setup: async (paths) => {
    const dir = path.join(paths.directory, 'ownership');
    await mkdir(dir, { mode: 0o700 });
    const ledger = openLedger(path.join(dir, 'p9.db'));
    const insert = ledger.db.prepare('INSERT INTO events (conversation, type, data, at) VALUES (?, ?, ?, ?)');
    for (const [conversation, type, data, at] of seed(Date.now())) insert.run(conversation, type, JSON.stringify(data), at);
    ledger.db.close();
    return { args: ['--acp-override', path.join(root, 'test/fake-acp-agent.mjs'), '--ownership', dir] };
  } });
  const { page } = await phone(t, server);
  await page.waitForSelector('h1:text("Chats")');
  await page.click('[data-nav="usage"]');
  const screen = page.locator('#usage');
  await screen.locator('[data-utab="limits"][aria-selected="true"]').waitFor({ timeout: 15000 });
  await screen.locator('.sum').waitFor();
  await screen.locator('[data-utab="tokens"]').click();
  const total = screen.locator('[data-uh-total]');
  await total.filter({ hasText: '130K' }).waitFor({ timeout: 60000 });
  let shown = await screen.innerText();
  for (const want of ['130K', '3 turns · 2 chats', 'Cache savings', '$0.22', 'opus', 'gpt-6.1-sol']) assert.ok(shown.includes(want), `Tokens shows ${want}:\n${shown}`);
  assert.equal(await screen.locator('.sum').count(), 0, 'Limits\' lines are on the Limits tab only');
  // The 390 px screen: nothing is wider than the page.
  assert.ok(await page.evaluate(() => document.querySelector('#usage').scrollWidth <= document.querySelector('#usage').clientWidth + 1), 'no sideways scroll');
  await shot(page, 'phone-usage-tokens-7d');
  await screen.locator('[data-utab="cost"]').click();
  await total.filter({ hasText: '$0.08' }).waitFor();
  shown = await screen.innerText();
  for (const want of ['API estimate', '2 of 3 turns have a price']) assert.ok(shown.includes(want), `Cost shows ${want}:\n${shown}`);
  await shot(page, 'phone-usage-cost-7d');
  await screen.locator('[data-uh-days="30"]').click();
  await total.filter({ hasText: '$0.10' }).waitFor();
  await screen.locator('[data-uh-by="day"]').click();
  assert.equal(await screen.locator('.uh-table tbody tr').count(), 3);
  await screen.locator('.uh-table').scrollIntoViewIfNeeded();
  await shot(page, 'phone-usage-cost-30d-by-day');
  // Refresh (as the 20 s redraw) keeps the tab and range; it reads Tokens and Cost again too.
  const turnsRead = () => page.waitForResponse((r) => new URL(r.url()).pathname === '/usage/turns');
  const refresh = async () => { const read = turnsRead(); await page.click('#refreshUsage'); await read; };
  await refresh();
  assert.equal(await screen.locator('[data-utab="cost"][aria-selected="true"]').count(), 1);
  await total.filter({ hasText: '$0.10' }).waitFor();

  // The switch is the desktop's (Settings > General); the phone's listener has no route to change it.
  // Sent as the phone sends its own changes (its CSRF token and an operation id), so only the missing route can refuse it.
  const tried = await page.evaluate(() => fetch('/telemetry-tab', { method: 'POST', headers: { 'content-type': 'application/json',
    'x-p9-op': crypto.randomUUID(), 'x-p9-csrf': sessionStorage.getItem('p9-csrf') ?? JSON.parse(localStorage.getItem('p9-csrf') ?? '{}').token }, body: '{"show":false}' }).then((r) => r.status));
  assert.equal(tried, 404, 'the phone cannot turn the tabs off');
  assert.equal((await server.desk('/usage')).body.telemetryTab, true, 'the switch is unchanged');
  // After the refused change the tabs are still there.
  await refresh();
  assert.equal(await screen.locator('[data-utab="cost"][aria-selected="true"]').count(), 1);
  assert.deepEqual((await server.desk('/telemetry-tab', 'POST', { show: false })).body, { show: false });
  assert.equal((await server.desk('/telemetry-tab', 'POST', { show: 'no' })).status, 400);
  await page.click('#refreshUsage');
  await screen.locator('[data-utab]').first().waitFor({ state: 'detached' });
  await screen.locator('.sum').waitFor();
  await shot(page, 'phone-usage-tabs-off');
  // Off hides the view only: a turn that ends now (the fake agent's, through the daemon) still reaches telemetry.db.
  const made = await server.desk('/chat', 'POST', { provider: 'claude' });
  assert.equal((await server.desk('/chat/' + made.body.conversation + '/prompt', 'POST', { text: 'hello' })).status, 202);
  const count = async () => ((await server.desk('/usage/turns?days=1')).body.rows ?? []).reduce((n, r) => n + r.turns, 0);
  for (const end = Date.now() + 30000; await count() !== 3 && Date.now() < end;) await new Promise((r) => setTimeout(r, 500));
  assert.equal(await count(), 3, 'the turn ended while the switch was off is in telemetry.db');
  assert.deepEqual((await server.desk('/telemetry-tab', 'POST', { show: true })).body, { show: true });
  await page.click('#refreshUsage');
  await screen.locator('[data-utab="limits"][aria-selected="true"]').waitFor();

  // Refresh shows a turn that ended after the last read, even within the minute the answer is otherwise kept.
  await screen.locator('[data-utab="tokens"]').click();
  await refresh();
  // The figure the phone must show: the daemon's own count for the range picked.
  const days = await screen.locator('[data-uh-days][aria-pressed="true"]').getAttribute('data-uh-days');
  const inRange = async () => ((await server.desk('/usage/turns?days=' + days)).body.rows ?? []).reduce((n, r) => n + r.turns, 0);
  const shows = (n) => screen.locator('.uh-total span', { hasText: new RegExp(`(^|\\D)${n} turns`) }).waitFor({ timeout: 5000 });
  const before = await inRange();
  await shows(before);
  // A read still out when Refresh is tapped cannot put its older figure back: the answer from before the next turn is held
  // for a read started by picking the range again, and given to it only after Refresh has shown the new count (a second
  // or two, well inside the read's 20 s deadline).
  const older = (await server.desk('/usage/turns?days=' + days)).body;
  assert.equal((await server.desk('/chat/' + made.body.conversation + '/prompt', 'POST', { text: 'again' })).status, 202);
  for (const end = Date.now() + 30000; await count() !== 4 && Date.now() < end;) await new Promise((r) => setTimeout(r, 500));
  assert.equal(await count(), 4);
  let holding = true, release, taken;
  const held = new Promise((r) => { release = r; }), oldRead = new Promise((r) => { taken = r; });
  const route = (url) => url.pathname === '/usage/turns' && url.searchParams.get('days') === days;
  await page.route(route, async (r) => { if (!holding) return r.continue(); holding = false; taken(); await held; await r.fulfill({ json: older }); });
  const other = days === '7' ? '30' : '7';
  await screen.locator(`[data-uh-days="${other}"]`).click();
  await screen.locator(`[data-uh-days="${days}"]`).click();
  await oldRead;
  await refresh();
  assert.equal(await inRange(), before + 1);
  await shows(before + 1);
  const late = page.waitForResponse((r) => new URL(r.url()).pathname === '/usage/turns');
  release(); await late;
  await page.evaluate(() => new Promise((r) => setTimeout(r, 300)));
  assert.match(await screen.locator('.uh-total span').textContent(), new RegExp(`(^|\\D)${before + 1} turns`), 'the older answer was dropped');
  await page.unroute(route);
  // The same on Limits: Refresh there drops the history read still out, so opening Tokens again reads afresh.
  let open;
  const gate = new Promise((r) => { open = r; }), out = new Promise((r) => page.route(route, async (q) => { r(); await gate; await q.fulfill({ json: older }); }, { times: 1 }));
  await screen.locator(`[data-uh-days="${other}"]`).click();
  await screen.locator(`[data-uh-days="${days}"]`).click();
  await out;
  await screen.locator('[data-utab="limits"]').click();
  await page.click('#refreshUsage');
  await page.locator('#refreshUsage:not([disabled])').waitFor();
  const dropped = page.waitForResponse((r) => new URL(r.url()).pathname === '/usage/turns');
  open(); await dropped;
  const reread = page.waitForRequest((r) => new URL(r.url()).pathname === '/usage/turns', { timeout: 5000 });
  await screen.locator('[data-utab="tokens"]').click();
  await reread;
  await shows(before + 1);
});

// The Cost tab's stored OpenRouter key spend: the daemon's usage poll reads the key's day and total from OpenRouter and
// keeps them per UTC day in usage-limits.db. The daemon's clock is held at noon UTC today (P9_TEST_CLOCK_SHIFT_MS), the
// same clock the stored days are dated by, so the test cannot cross UTC midnight. Two earlier days are stored before it starts, under the same key: three
// days ago was last read at noon and has no next-day reading (at least $1.10); yesterday began at $10.00 and today
// began at 12.50 - 0.42 = $12.08, so yesterday spent exactly $2.08. Token counts need a management key.
test('the Cost tab shows the stored OpenRouter key spend per UTC day, exact, at least or so far, and asks no token counts of OpenRouter', { timeout: 180000 }, async (t) => {
  const seen = [];
  const api = createServer((req, res) => { seen.push(req.url); res.setHeader('content-type', 'application/json');
    if (req.url === '/api/v1/key') return res.end(JSON.stringify({ data: { limit: null, usage: 12.5, usage_daily: 0.42, usage_weekly: 3, usage_monthly: 9 } }));
    res.statusCode = 404; res.end('{}'); });
  await new Promise((resolve) => api.listen(0, '127.0.0.1', resolve));
  t.after(() => api.close());
  const key = 'tok-or-spend', keyHash = createHash('sha256').update(key).digest('hex'), real = Date.now();
  const noonToday = Date.parse(new Date(real).toISOString().slice(0, 10) + 'T12:00:00Z');
  const utc = (back) => new Date(noonToday - back * DAY).toISOString().slice(0, 10);
  const ran = path.join(await mkdtemp(path.join(os.tmpdir(), 'p9-key-cmd-')), 'ran');
  const server = await remoteDaemon(t, { setup: async (paths) => {
    const dir = path.join(paths.directory, 'ownership');
    await mkdir(dir, { mode: 0o700 });
    const ledger = openLedger(path.join(dir, 'p9.db'));
    const insert = ledger.db.prepare('INSERT INTO events (conversation, type, data, at) VALUES (?, ?, ?, ?)');
    for (const [conversation, type, data, at] of seed(real)) insert.run(conversation, type, JSON.stringify(data), at);
    ledger.db.close();
    const history = startUsageHistory({ file: path.join(dir, 'usage-limits.db'), read: async () => ({}), everyMs: 0 });
    const noon = (back) => Date.parse(utc(back) + 'T12:00:00Z');
    history.recordSpend({ provider: 'openrouter', keyHash, day: 1.1, total: 5, at: noon(3) });
    history.recordSpend({ provider: 'openrouter', keyHash, day: 0.4, total: 10.4, at: noon(1) });
    history.close();
    return { args: ['--acp-override', path.join(root, 'test/fake-acp-agent.mjs'), '--ownership', dir], env: { P9_OPENROUTER_USAGE_API: `http://127.0.0.1:${api.address().port}`, P9_TEST_CLOCK_SHIFT_MS: String(noonToday - Date.now()) } };
  } });
  const call = (route, method = 'GET', body) => http({ socketPath: server.credentials.socketPath, route, method,
    headers: { ...authenticated(server.credentials), ...(body && { 'content-type': 'application/json', 'x-p9-op': randomUUID() }) },
    body: body && JSON.stringify(body) }).then((r) => JSON.parse(r.text));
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

  const { page } = await phone(t, server);
  await page.waitForSelector('h1:text("Chats")');
  await page.click('[data-nav="usage"]');
  const screen = page.locator('#usage');
  await screen.locator('[data-utab="cost"]').click();
  await screen.locator('[data-uh-spend]').filter({ hasText: 'so far' }).waitFor({ timeout: 60000 });
  const turns = await call('/usage/turns?days=7');
  assert.deepEqual(turns.keySpend.rows.map(({ day, usd, keys, partial, today, name }) => [day, Math.round(usd * 100) / 100, keys, partial, today, name]),
    [[utc(0), 0.42, 1, false, true, 'OpenRouter'], [utc(1), 2.08, 1, false, false, 'OpenRouter'], [utc(3), 1.1, 1, true, false, 'OpenRouter']]);
  assert.equal(JSON.stringify(turns).includes(keyHash.slice(0, 16)), false, 'no key hash in the answer');
  const table = await screen.locator('[data-uh-spend]').innerText();
  for (const want of [`Recorded spend across the OpenRouter keys P9 sampled, ${utc(6)} to ${utc(0)} (UTC)`, '$0.42 so far', '$2.08', '$1.10 at least', 'Recorded total', '$3.60', 'Tokens per day need a management key']) assert.ok((await screen.innerText()).includes(want), `Cost shows ${want}:\n${table}`);
  assert.ok(await page.evaluate(() => document.querySelector('#usage').scrollWidth <= document.querySelector('#usage').clientWidth + 1), 'no sideways scroll');
  await screen.locator('[data-uh-spend]').scrollIntoViewIfNeeded();
  await shot(page, 'phone-usage-cost-key-spend');
  assert.deepEqual([...new Set(seen)], ['/api/v1/key'], 'only the key is read: no credits or activity call');
  assert.equal(statSync(ran, { throwIfNoEntry: false }), undefined, 'the key command never ran');
  // The Tokens tab has no spend table.
  await screen.locator('[data-utab="tokens"]').click();
  await screen.locator('[data-uh-total]').filter({ hasText: '130K' }).waitFor();
  assert.equal(await screen.locator('[data-uh-spend]').count(), 0);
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
