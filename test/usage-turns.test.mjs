// A3: the Usage window's Tokens and Cost views read telemetry.db (usage-turns.mjs). The fixture ledger below goes through the
// real watcher (telemetry.mjs) to make telemetry.db; the totals and dollars were worked out by hand from PRICES before the
// first run: opus $4 / $20 / $0.20 / $8, sonnet $2 / $10 / $0.10 / $4 per million input / output / cache read / cache write.
import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { openLedger } from '../apps/server/ledger.mjs';
import { startTelemetry } from '../apps/server/telemetry.mjs';
import { readTurns, PRICES } from '../apps/server/usage-turns.mjs';
import { createOpenRouterPrices, parseOpenRouterPrices } from '../apps/server/provider-usage.mjs';
import { createServer } from 'node:http';
import { pathToFileURL } from 'node:url';
import { daemon, http, authenticated, root } from './helpers.mjs';

const T = 1767000000000, DAY = 86400000, NOW = T + 2 * DAY, CUT = NOW - DAY; // CUT: where the 24-hour view starts
const id = (n) => n.repeat(8) + '-0000-4000-8000-' + n.repeat(12);
const [A, B, C, D, E, F, G, H, J, K, Q] = ['a', 'b', 'c', 'd', 'e', 'f', '1', '5', '2', '3', '4'].map(id);
const usage = (inputTokens, outputTokens, cachedReadTokens, cachedWriteTokens) =>
  ({ stopReason: 'end_turn', usage: { inputTokens, outputTokens, cachedReadTokens, cachedWriteTokens, totalTokens: inputTokens + outputTokens + cachedReadTokens + cachedWriteTokens } });
// A chat: created, model set, then each turn a prompt at +10 + 100i and its end at +50 + 100i.
const chat = (conversation, provider, model, at, turns, extra = {}) => [[conversation, 'created', { provider, title: 't', folder: '', ...extra }, at],
  [conversation, 'config', { model: { current: model, options: [{ value: model }] }, pickers: [] }, at + 1],
  ...turns.flatMap((end, i) => [[conversation, 'user', { text: 'x' }, at + 10 + i * 100], [conversation, 'turn-end', end, at + 50 + i * 100]])];
// 5000 events that make no row, after the 40-day-old chat: the replay's first page (LIMIT 5000) ends inside them, so
// the rebuild commits that chat's row a page before the rest (the partial-history window the upgrade test watches).
const FILLER = Array.from({ length: 5000 }, (_, i) => [Q, 'answered', { request: 'r' + i }, NOW - 39 * DAY + i]);
const EVENTS = [
  ...chat(E, 'claude', 'opus', NOW - 40 * DAY, [usage(1000000, 0, 0, 0)]), // 40 days old: only in the 90-day view, $4.00
  ...FILLER,
  // Day 1
  ...chat(A, 'claude', 'opus', T, [usage(1000, 2000, 100000, 10000), usage(0, 500, 50000, 0)]), // $0.144 + $0.020
  ...chat(B, 'claude', 'sonnet', T + 1000, [usage(500, 1000, 200000, 0)]), // $0.031
  ...chat(C, 'codex', 'gpt-6.1-sol', T + 2000, [usage(3000, 400, 50000, 0)]), // codex provider: no price
  ...chat(D, 'claude', 'glm-5.3:cloud', T + 3000, [usage(10, 20, 300, 0)]), // a model with no price
  // Day 2: chat A again (one chat, two days), a compaction turn whose usage says 0 but counted has the tokens (O190), a
  // turn that reported no counts, a provider profile's chat that calls its model "sonnet", and two codex turns that end
  // at the 24-hour view's edge (J at CUT, outside; K at CUT + 1, inside).
  [A, 'user', { text: 'x' }, T + DAY], [A, 'turn-end', usage(0, 0, 10000, 0), T + DAY + 50], // $0.002
  ...chat(F, 'claude', 'opus', T + DAY + 1000, [{ ...usage(0, 0, 0, 0), counted: { inputTokens: 100, outputTokens: 1000, cachedReadTokens: 0, cachedWriteTokens: 5000 } },
    { stopReason: 'end_turn' }]), // $0.0004 + $0.02 + $0.04; then a turn with no counts
  // An older daemon wrote a refused hand-off as an error mid-turn; it does not end the turn (still one row).
  ...chat(G, 'claude', 'sonnet', T + DAY + 2000, [usage(1000, 1000, 0, 0)], { profile: 'p1' }).flatMap((event) => event[1] === 'turn-end'
    ? [[G, 'error', { message: 'A chat on a provider profile cannot be handed to a terminal: there it would run on the Claude sign-in, not the profile.' }, event[3] - 10], event] : [event]),
  // haiku: one whole turn ($0.0001) and one that reported no cache-write count: its tokens show, it is not priced.
  ...chat(H, 'claude', 'haiku', T + DAY + 3000, [usage(1000, 0, 0, 0), { stopReason: 'end_turn', usage: { inputTokens: 1000000, outputTokens: 0, cachedReadTokens: 0 } }]),
  ...chat(J, 'codex', 'gpt-6.1-sol', CUT - 50, [usage(1, 0, 0, 0)]),
  ...chat(K, 'codex', 'gpt-6.1-sol', CUT - 49, [usage(2, 0, 0, 0)]),
];
const close = (actual, expected, label) => assert.ok(Math.abs(actual - expected) < 1e-9, `${label}: ${actual} != ${expected}`);
const priced = (rows) => rows.reduce((total, row) => total + (row.usd ?? 0), 0);
const local = (ms) => new Date(ms).toLocaleDateString('sv'); // the daemon's local date, as SQLite's 'localtime' gives it

test('A3: turns from telemetry.db give the hand-worked tokens and dollars; no price is null, never $0', { timeout: 60000 }, async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'p9-usage-turns-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const ledgerFile = path.join(dir, 'p9.db'), file = path.join(dir, 'telemetry.db');
  const ledger = openLedger(ledgerFile);
  const insert = ledger.db.prepare('INSERT INTO events (conversation, type, data, at) VALUES (?, ?, ?, ?)');
  for (const [conversation, type, data, at] of EVENTS) insert.run(conversation, type, JSON.stringify(data), at);
  // An upgrade: a schema-1 telemetry.db is there. The watcher sets it aside and rebuilds from the ledger, a page at a
  // time (delayMs holds each write); while it runs the route says unavailable (the old file) or rebuilding, never ok
  // with part of the history.
  const old = new DatabaseSync(file);
  old.exec('CREATE TABLE turns (key INTEGER PRIMARY KEY); PRAGMA user_version = 1');
  old.close();
  const read = (days, at = NOW) => readTurns({ file, exists: true, days, now: at });
  const telemetry = startTelemetry({ ledgerFile, file, delayMs: 1500 });
  const seen = [];
  let done = false;
  const idle = telemetry.idle().then(() => { done = true; });
  while (!done) { seen.push(read(90)); await new Promise((resolve) => setTimeout(resolve, 50)); }
  await idle;
  await telemetry.close();
  assert.ok((await readdir(dir)).some((name) => name.startsWith('telemetry.db.set-aside-')), 'the schema-1 file is kept aside');
  assert.ok(seen.some((page) => page.state === 'rebuilding'), 'rebuilding seen: ' + [...new Set(seen.map((page) => page.state))]);
  const final = JSON.stringify(read(90));
  assert.ok(seen.every((page) => page.state !== 'ok' || JSON.stringify(page) === final), 'no ok answer with part of the history');

  const month = read(30);
  assert.deepEqual([month.from, month.to], [new Date(NOW - 30 * 86400000).toLocaleDateString('sv'), new Date(NOW).toLocaleDateString('sv')], 'the axis ends, in the daemon\'s dating');
  assert.equal(month.state, 'ok');
  assert.equal(month.pricesAsOf, '2026-11-03');
  const one = local(T + 50), two = local(T + DAY + 50);
  assert.notEqual(one, two);
  // [day, provider, model, profile, turns, measured, priced, estimated]
  assert.deepEqual(month.rows.map((row) => [row.day, row.provider, row.model, row.profile, row.turns, row.measured, row.priced, row.estimated]), [
    [one, 'claude', 'glm-5.3:cloud', false, 1, 1, 0, 0], [one, 'claude', 'opus', false, 2, 2, 2, 0], [one, 'claude', 'sonnet', false, 1, 1, 1, 0], [one, 'codex', 'gpt-6.1-sol', false, 1, 1, 0, 0],
    [two, 'claude', 'haiku', false, 2, 2, 1, 0], [two, 'claude', 'opus', false, 3, 2, 2, 1], [two, 'claude', 'sonnet', true, 1, 1, 0, 0], [two, 'codex', 'gpt-6.1-sol', false, 2, 2, 0, 0]]);
  const [glm, opus, sonnet, codex, haiku, opus2, profile] = month.rows;
  assert.deepEqual([haiku.input, haiku.cacheWrite, haiku.total], [1001000, 0, 1000], 'both haiku turns show the counts they reported');
  assert.deepEqual(haiku.known, { input: 2, output: 2, cacheRead: 2, cacheWrite: 1, total: 1 }, 'and say how many turns each sum covers');
  close(haiku.usd, 0.0001, 'only the whole haiku turn is priced: 1000 x $0.10 / 1M');
  assert.deepEqual([opus.input, opus.output, opus.cacheRead, opus.cacheWrite, opus.total], [1000, 2500, 150000, 10000, 163500]);
  close(opus.usd, 0.164, 'opus dollars');
  close(opus.cost.input, 0.004, 'opus input: 1000 x $4 / 1M'); close(opus.cost.output, 0.05, 'opus output: 2500 x $20 / 1M');
  close(opus.cost.cacheRead, 0.03, 'opus cache read: 150000 x $0.20 / 1M'); close(opus.cost.cacheWrite, 0.08, 'opus cache write: 10000 x $8 / 1M');
  close(sonnet.usd, 0.031, 'sonnet dollars');
  close(opus.saved, 0.53, 'opus net cache saving: 160000 x $4 - 150000 x $0.20 - 10000 x $8, per 1M');
  close(sonnet.saved, 0.38, 'sonnet net cache saving: 200000 x $2 - 200000 x $0.10, per 1M');
  assert.deepEqual([opus2.input, opus2.output, opus2.cacheRead, opus2.cacheWrite, opus2.total], [100, 1000, 10000, 5000, 16100], 'the compaction turn counts what counted says');
  close(opus2.usd, 0.0624, 'day 2 opus: $0.002 + $0.0604');
  close(opus2.saved, 0.018, 'day 2 opus net cache saving: 15000 x $4 - 10000 x $0.20 - 5000 x $8, per 1M');
  assert.deepEqual([profile.total, profile.cost, profile.usd, profile.saved], [2000, null, null, null], "a profile's 'sonnet' is another service: no price");
  assert.deepEqual([codex.total, codex.cost, codex.usd], [53400, null, null], 'the codex provider shows its tokens with no price');
  assert.equal(glm.usd, null, 'unknown model: no price');
  close(priced(month.rows), 0.2575, '30-day dollars');
  assert.deepEqual(month.chats, { claude: 6, codex: 3 }, 'chat A, on two days, counts once');

  const quarter = read(90);
  close(priced(quarter.rows), 4.2575, 'the 40-day-old turn joins the 90-day view');
  assert.deepEqual(quarter.chats, { claude: 7, codex: 3 });
  const day = read(1);
  assert.deepEqual(day.rows.map((row) => [row.provider, row.model, row.turns, row.total]),
    [['claude', 'haiku', 2, 1000], ['claude', 'opus', 3, 16100], ['claude', 'sonnet', 1, 2000], ['codex', 'gpt-6.1-sol', 1, 2]], 'J ends at the cut and is out; K, 1 ms later, is in');
  assert.deepEqual(day.chats, { claude: 4, codex: 1 });
  assert.equal(read('all').days, 7, 'an unknown range is 7 days');
  const plan = new DatabaseSync(file, { readOnly: true });
  const steps = plan.prepare("EXPLAIN QUERY PLAN SELECT count(*) FROM turns WHERE end_at > ? AND end_at <= ?").all(0, NOW).map((row) => row.detail).join('; ');
  plan.close();
  assert.match(steps, /turns_end_at/, 'the window reads through the end_at index: ' + steps);

  // A rebuild cut short: only the first page's row (chat E) is there, user_version still 0. A start whose writes fail
  // (the file held locked) leaves it unmarked, and so does a later catch-up from past the dropped pages (a queue gap);
  // the next clean start backfills the missing turns, once each, and marks it.
  const lock = new DatabaseSync(file);
  lock.prepare('DELETE FROM turns WHERE conversation != ?').run(E);
  lock.exec('PRAGMA user_version = 0; BEGIN IMMEDIATE');
  assert.equal(read(90).state, 'rebuilding');
  const locked = startTelemetry({ ledgerFile, file, cap: 1 });
  await locked.idle();
  assert.ok(locked.stats().droppedRows > 0, 'the replay could not write: ' + JSON.stringify(locked.stats()));
  lock.exec('COMMIT');
  lock.close();
  for (const n of [1, 2]) locked.push({ cursor: 1e9 + n, conversation: Q, type: 'answered', data: { request: 'late' + n }, at: NOW });
  await locked.idle();
  assert.ok(locked.stats().droppedEvents > 0, 'the queue overflowed, so the worker caught up from the ledger');
  await locked.close();
  assert.equal(read(90).state, 'rebuilding', 'a catch-up that did not start at the beginning does not mark the file whole');
  const again = startTelemetry({ ledgerFile, file });
  await again.idle();
  await again.close();
  assert.equal(JSON.stringify(read(90)), final, 'the next start backfills the missing turns, each once');

  // A deleted chat (B) whose rows cannot go yet (the samples file held locked) keeps a new file unmarked; the next sample
  // after the lock clears removes them and marks it, with no restart and no other event.
  insert.run(B, 'deleted', JSON.stringify({}), NOW);
  const samplesLock = new DatabaseSync(path.join(dir, 'telemetry-samples.db'));
  samplesLock.exec('BEGIN IMMEDIATE');
  new DatabaseSync(file).exec('PRAGMA user_version = 0');
  const owing = startTelemetry({ ledgerFile, file, sampleMs: 100 });
  await owing.idle();
  assert.equal(read(90).state, 'rebuilding', 'a deleted chat still counted: not whole');
  samplesLock.exec('COMMIT');
  samplesLock.close();
  let after = read(90);
  for (const until = Date.now() + 5000; after.state !== 'ok' && Date.now() < until;) { await new Promise((r) => setTimeout(r, 50)); after = read(90); }
  await owing.close();
  assert.deepEqual([after.state, after.chats?.claude], ['ok', 6], 'the next sample removed chat B and marked the file');

  const fresh = readTurns({ file: path.join(dir, 'missing.db'), exists: false, days: 7 });
  assert.deepEqual([fresh.state, fresh.rows, fresh.chats], ['ok', [], {}], 'no telemetry.db yet (no turn recorded): empty, not an error');
  const damaged = path.join(dir, 'damaged.db');
  await writeFile(damaged, 'not a database '.repeat(100));
  assert.equal(readTurns({ file: damaged, exists: true, days: 7 }).state, 'unavailable', 'a file that is not a database: unavailable, not empty');
  assert.equal(readTurns({ file: path.join(dir, 'nowhere', 'telemetry.db'), exists: true, days: 7 }).state, 'unavailable', 'there but cannot be opened: unavailable, not empty');
});

// P9's own priced model, and the alias a profile chat's agent reports for whatever model the profile runs.
const [OWN, , ALIAS] = Object.keys(PRICES);
test('a profile chat\'s turn is priced from OpenRouter\'s list only when it ran on OpenRouter, by the model it ran', { timeout: 60000 }, async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'p9-usage-or-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const ledgerFile = path.join(dir, 'p9.db'), file = path.join(dir, 'telemetry.db');
  const ledger = openLedger(ledgerFile);
  const insert = ledger.db.prepare('INSERT INTO events (conversation, type, data, at) VALUES (?, ?, ?, ?)');
  const [R, R2, S, O, P, N, V] = ['6', '7', '8', '9', 'a', 'b', 'c'].map(id);
  const profile = { profile: { id: 'p', name: 'n', model: 'm' } };
  // A turn of a profile chat records where it ran: the account pool and the model.
  const ran = (end, pool, model) => ({ ...end, origin: { pool, model } });
  for (const [conversation, type, data, at] of [
    // Two chats on one OpenRouter model, which the agent calls by its own alias: one row under the model it ran.
    ...chat(R, 'claude', ALIAS, T, [ran(usage(1000, 2000, 100000, 10000), 'openrouter', 'moonshot/kimi-k3')], profile), // $0.123
    ...chat(R2, 'claude', ALIAS, T + 1000, [ran(usage(0, 1000, 0, 0), 'openrouter', 'moonshot/kimi-k3')], profile), // $0.015
    ...chat(S, 'claude', ALIAS, T + 2000, [ran(usage(10, 20, 0, 0), 'openrouter', 'z-ai/glm-5.3')], profile), // not in the list: no price
    ...chat(O, 'claude', ALIAS, T + 3000, [ran(usage(10, 20, 0, 0), 'ollama', 'moonshot/kimi-k3')], profile), // on Ollama: no price
    // A turn from before turns recorded where they ran: no price, whatever its profile says now.
    ...chat(P, 'claude', ALIAS, T + 4000, [usage(10, 20, 0, 0)], profile),
    ...chat(N, 'claude', OWN, T + 5000, [usage(1000, 0, 0, 0)]), // $0.004 at P9's own price
    // A routing variant of a listed model: the list has no rate for it, and the row says so.
    ...chat(V, 'claude', ALIAS, T + 6000, [ran(usage(10, 20, 0, 0), 'openrouter', 'moonshot/kimi-k3:nitro')], profile),
  ]) insert.run(conversation, type, JSON.stringify(data), at);
  const telemetry = startTelemetry({ ledgerFile, file });
  await telemetry.idle();
  await telemetry.close();
  const openRouter = { asOf: '2026-12-01', prices: { 'moonshot/kimi-k3': [3, 15, 0.3, 6] } };
  const page = readTurns({ file, exists: true, days: 7, now: NOW, openRouter });
  assert.equal(page.openRouterPricesAsOf, '2026-12-01');
  // [model, profile, pool, turns, priced, variant]
  assert.deepEqual(page.rows.map((row) => [row.model, row.profile, row.pool, row.turns, row.priced, row.variant]), [
    ['moonshot/kimi-k3', true, 'ollama', 1, 0, false], ['moonshot/kimi-k3', true, 'openrouter', 2, 2, false],
    ['moonshot/kimi-k3:nitro', true, 'openrouter', 1, 0, true], [OWN, false, null, 1, 1, false],
    [ALIAS, true, null, 1, 0, false], ['z-ai/glm-5.3', true, 'openrouter', 1, 0, false]]);
  const [ollama, routed, nitro, own, older, unlisted] = page.rows;
  close(routed.usd, 0.138, 'OpenRouter: 1000 x $3 + 3000 x $15 + 100000 x $0.30 + 10000 x $6, per 1M');
  close(routed.cost.cacheWrite, 0.06, 'its cache write: 10000 x $6 / 1M');
  close(routed.saved, 0.24, 'its net cache saving: 110000 x $3 - 100000 x $0.30 - 10000 x $6, per 1M');
  close(own.usd, 0.004, 'a Claude chat keeps P9\'s own price');
  assert.deepEqual([ollama.usd, nitro.usd, older.usd, unlisted.usd, unlisted.total], [null, null, null, null, 30], 'no price is null, never $0; the tokens still show');
  assert.equal(readTurns({ file, exists: true, days: 7, now: NOW }).rows[1].usd, null, 'no price list yet: no price');
  assert.ok(!JSON.stringify(page).includes(R), 'no chat id in the answer');
});

test('A3: the daemon answers /usage/turns from its own telemetry.db', { timeout: 90000 }, async (t) => {
  const instance = await daemon(t, undefined, false, async () => ({ args: ['--acp-override', path.join(root, 'test/fake-acp-agent.mjs')] }));
  const call = (route, method = 'GET', body) => http({ socketPath: instance.credentials.socketPath, route, method,
    headers: { ...authenticated(instance.credentials), ...(body && { 'content-type': 'application/json', 'x-p9-op': randomUUID() }) },
    body: body && JSON.stringify(body) }).then((r) => (/json/.test(r.headers['content-type'] ?? '') ? JSON.parse(r.text) : r.text));
  // The daemon answers before its watcher has finished the first replay, even of an empty ledger: until then a new file says
  // 'rebuilding', or 'unavailable' while the watcher has it locked. Either may come first, with no rows; 'ok' follows.
  let before = await call('/usage/turns?days=30');
  for (let i = 0; i < 80 && ['rebuilding', 'unavailable'].includes(before.state); i += 1) {
    assert.equal(before.rows, undefined, 'no rows before the first replay is done');
    await new Promise((resolve) => setTimeout(resolve, 250));
    before = await call('/usage/turns?days=30');
  }
  assert.deepEqual([before.state, before.days, before.rows], ['ok', 30, []], 'a new install: no turns yet');
  const chat = (await call('/chat', 'POST', { provider: 'claude' })).conversation;
  await call(`/chat/${chat}/prompt`, 'POST', { text: 'spend' });
  let page;
  for (let i = 0; i < 80 && !page?.rows?.length; i += 1) { page = await call('/usage/turns?days=1'); if (!page?.rows?.length) await new Promise((resolve) => setTimeout(resolve, 250)); }
  assert.equal(page.state, 'ok', JSON.stringify(page));
  assert.deepEqual([page.rows.length, page.rows[0].provider, page.rows[0].turns, page.chats], [1, 'claude', 1, { claude: 1 }], JSON.stringify(page));
  assert.ok(!JSON.stringify(page).includes(chat), 'no chat id in the answer');
});

test('OpenRouter\'s model list gives $ per million per model; a kept list answers at once while a new one is fetched', async () => {
  const body = { data: [
    { id: 'moonshot/kimi-k3', pricing: { prompt: '0.000003', completion: '0.000015', input_cache_read: '0.0000003', input_cache_write: '0.00000375' } },
    { id: 'z-ai/glm-5.3', pricing: { prompt: '0.0000006', completion: '0.0000022' } }, // no cache price: those tokens at the input price
    { id: 'openrouter/auto', pricing: { prompt: '-1', completion: '-1' } }, // a router: no one price
    { id: 'broken', pricing: {} }, { pricing: { prompt: '0', completion: '0' } },
    // Not a price: blank, infinite, out of range, or finite but infinite per million. A bad cache price falls back to the input price.
    { id: 'blank', pricing: { prompt: ' ', completion: '0.000001' } }, { id: 'infinite', pricing: { prompt: 'Infinity', completion: '0' } },
    { id: 'huge', pricing: { prompt: '1e400', completion: '0' } }, { id: 'overflow', pricing: { prompt: '1e300', completion: '0' } }, { id: 'bad-cache', pricing: { prompt: '0.000001', completion: '0.000002', input_cache_read: ' ' } }] };
  assert.deepEqual(parseOpenRouterPrices(body), { 'moonshot/kimi-k3': [3, 15, 0.3, 3.75], 'z-ai/glm-5.3': [0.6, 2.2, 0.6, 0.6], 'bad-cache': [1, 2, 1, 1] });
  assert.deepEqual(parseOpenRouterPrices(null), {});
  let clock = T, calls = [], answer = () => Response.json(body);
  const prices = createOpenRouterPrices({ base: 'http://127.0.0.1:1', now: () => clock, log: () => {}, fetchFn: async (url, init) => { calls.push([url, init.headers]); return answer(); } });
  const [one, two] = await Promise.all([prices(5000), prices(5000)]);
  assert.equal(one, two, 'two asks at once share one fetch');
  assert.deepEqual([calls.length, calls[0][0], calls[0][1].Authorization], [1, 'http://127.0.0.1:1/api/v1/models', undefined], 'one fetch, no key sent');
  assert.equal(one.asOf, new Date(T).toLocaleDateString('sv'));
  clock += DAY - 1; await prices();
  assert.equal(calls.length, 1, 'within a day: the kept list');
  // A day on, with OpenRouter not answering: the kept list comes back at once, and the fetch runs on behind it.
  clock += 1; let release; answer = () => new Promise((resolve) => { release = () => resolve(new Response('', { status: 503 })); });
  assert.equal(await prices(5000), one, 'a stale list answers at once');
  assert.equal(calls.length, 2, 'and a new fetch has started');
  release(); await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(await prices(), one, 'a failed refetch keeps the last list');
  clock += 60000; await prices();
  assert.equal(calls.length, 2, 'and waits before the next try');
  clock += 600000; answer = () => Response.json(body); await prices();
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(calls.length, 3, 'ten minutes on, it tries again');
  assert.notEqual(await prices(), one, 'and keeps the new list');
  // No list yet and OpenRouter not answering: null after the wait, not after the fetch's own timeout.
  const cold = createOpenRouterPrices({ base: 'http://127.0.0.1:1', log: () => {}, fetchFn: () => new Promise(() => {}) });
  const started = Date.now();
  assert.equal(await cold(200), null);
  assert.ok(Date.now() - started < 2000, 'answered after the wait');
});

test('the daemon prices a turn by where it ran, answers while the price list is slow, and keeps prices when a profile changes', { timeout: 120000 }, async (t) => {
  let listed = 0, held = null;
  const list = JSON.stringify({ data: [{ id: 'moonshot/kimi-k3', pricing: { prompt: '0.000003', completion: '0.000015', input_cache_read: '0.0000003', input_cache_write: '0.000006' } }] });
  // The first ask for the list is held until the test lets it go: OpenRouter being slow.
  const api = createServer((req, res) => {
    if (req.url !== '/api/v1/models') { res.writeHead(404).end(); return; }
    listed += 1;
    const send = () => res.writeHead(200, { 'content-type': 'application/json' }).end(list);
    if (listed === 1) held = () => { held = null; send(); }; else send();
  });
  await new Promise((resolve) => api.listen(0, '127.0.0.1', resolve));
  t.after(() => { held?.(); api.closeAllConnections(); api.close(); });
  // The daemon's clock starts at midday and runs on: midnight in the middle of the test would date the price list the day
  // before, and split the two turns into a row for each day.
  const midday = new Date().setHours(12, 0, 0, 0);
  const instance = await daemon(t, undefined, false, async ({ directory }) => {
    const preload = path.join(directory, 'clock.mjs');
    await writeFile(preload, `const wall = Date.now.bind(Date); Date.now = () => wall() + ${midday - Date.now()};`);
    return { args: ['--acp-override', path.join(root, 'test/fake-acp-agent.mjs')],
      env: { P9_OPENROUTER_USAGE_API: `http://127.0.0.1:${api.address().port}`, NODE_OPTIONS: '--import=' + pathToFileURL(preload).href } };
  });
  const call = (route, method = 'GET', body) => http({ socketPath: instance.credentials.socketPath, route, method,
    headers: { ...authenticated(instance.credentials), ...(body && { 'content-type': 'application/json', 'x-p9-op': randomUUID() }) },
    body: body && JSON.stringify(body) }).then((r) => JSON.parse(r.text));
  // Every read answers within 5 s, whatever OpenRouter does (the desktop gives a request 10 s).
  const read = async () => { const started = Date.now(), page = await call('/usage/turns?days=1'); assert.ok(Date.now() - started < 5000, `answered in ${Date.now() - started} ms`); return page; };
  const turns = async (until) => { let page; for (let i = 0; i < 80; i += 1) { page = await read(); if (until(page)) return page; await new Promise((resolve) => setTimeout(resolve, 250)); } return page; };
  const rows = (page) => page.rows.map((row) => [row.model, row.pool, row.turns, row.priced]);
  assert.equal((await call('/usage/turns?days=1')).openRouterPricesAsOf, null);
  assert.equal(listed, 0, 'no OpenRouter turn: the list is not fetched');
  const save = (body) => call('/profiles', 'POST', { models: ['moonshot/kimi-k3'], ...body });
  const { profile: routed } = await save({ name: 'OpenRouter', baseUrl: 'https://openrouter.ai/api', key: 'tok-or-prices' });
  const chat = (await call('/chat', 'POST', { provider: 'claude', profile: routed.id, model: 'moonshot/kimi-k3' })).conversation;
  await call(`/chat/${chat}/prompt`, 'POST', { text: 'spend 2 all' });
  // OpenRouter does not answer: the tokens come back within the wait, unpriced, while the list is still on its way.
  await turns((page) => page.rows?.length);
  const slow = await read();
  assert.deepEqual([rows(slow), slow.rows[0].total, listed], [[['moonshot/kimi-k3', 'openrouter', 1, 0]], 2220, 1], JSON.stringify(slow));
  held();
  let page = await turns((p) => p.rows?.[0]?.priced);
  assert.deepEqual([rows(page), page.openRouterPricesAsOf], [[['moonshot/kimi-k3', 'openrouter', 1, 1]], new Date(midday).toLocaleDateString('sv')], JSON.stringify(page));
  close(page.rows[0].usd, 0.009006, '2000 x $3 + 200 x $15 + 20 x $0.30, per 1M');
  // The profile now points at a local server. The running chat still talks to OpenRouter, so its next turn is priced too.
  await save({ id: routed.id, name: 'OpenRouter', baseUrl: 'http://127.0.0.1:9' });
  await call(`/chat/${chat}/prompt`, 'POST', { text: 'spend 1 all' });
  page = await turns((p) => p.rows?.[0]?.turns === 2);
  assert.deepEqual(rows(page), [['moonshot/kimi-k3', 'openrouter', 2, 2]], JSON.stringify(page));
  // A local profile's turn, its profile then pointed at OpenRouter: still no price. Its row stays apart from OpenRouter's.
  const { profile: local } = await save({ name: 'Local', baseUrl: 'http://127.0.0.1:9', key: 'tok-local' });
  const other = (await call('/chat', 'POST', { provider: 'claude', profile: local.id, model: 'moonshot/kimi-k3' })).conversation;
  await call(`/chat/${other}/prompt`, 'POST', { text: 'spend 1 all' });
  await save({ id: local.id, name: 'Local', baseUrl: 'https://openrouter.ai/api', key: 'tok-local' });
  page = await turns((p) => p.rows?.length === 2);
  assert.deepEqual(rows(page), [['moonshot/kimi-k3', null, 1, 0], ['moonshot/kimi-k3', 'openrouter', 2, 2]], JSON.stringify(page));
  // Removing a profile changes no past price.
  await call(`/profiles/${routed.id}`, 'DELETE');
  await call(`/profiles/${local.id}`, 'DELETE');
  assert.deepEqual(rows(await read()), [['moonshot/kimi-k3', null, 1, 0], ['moonshot/kimi-k3', 'openrouter', 2, 2]]);
  assert.equal(listed, 1, 'one fetch for every read');
  assert.ok(!JSON.stringify(page).includes(chat) && !JSON.stringify(page).includes('tok-'), 'no chat id or key in the answer');
});
