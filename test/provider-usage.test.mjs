// Account-based plan usage for profile-backed providers (Ollama, OpenRouter): rollup by account, live balance/budget
// parsing, "not reported" + last limit hit fallback, UI helpers, and daemon /usage + /usage/plan integration.
import test from 'node:test';
import assert from 'node:assert/strict';
import httpNode from 'node:http';
import { daemon, http, authenticated, root } from './helpers.mjs';
import { limitLine, limitLines, limitItems, planWindows, paceRow } from '../apps/web/src/helpers.mjs';
import { usageHtml, usageLine } from '../apps/web/src/k9/widgets/usage.mjs';
import { usageReport } from '../apps/server/limits.mjs';
import { createProfiles } from '../apps/server/profiles.mjs';
import { mkdtemp, rm, writeFile, unlink } from 'node:fs/promises';
import { existsSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { Client } from '../node_modules/.pnpm/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js';
import { StdioClientTransport } from '../node_modules/.pnpm/node_modules/@modelcontextprotocol/sdk/dist/esm/client/stdio.js';

const load = () => import('../apps/server/provider-usage.mjs');
const HOUR = 3600000, NOW = Date.UTC(2026, 11, 2, 18, 0, 0);

test('account rollup: Ollama Cloud, Ollama and local :cloud profiles roll up into one ollama row; OpenRouter into openrouter', async () => {
  const { accountOfProfile, groupProfilesByAccount } = await load();
  const profiles = [
    { id: 'p1', name: 'Ollama Cloud', baseUrl: 'https://ollama.com', models: ['glm-5.3'], secret: 'command' },
    { id: 'p2', name: 'Ollama', baseUrl: 'https://ollama.com', models: ['glm-5.3:cloud'], secret: 'key' },
    { id: 'p3', name: 'Local Cloud', baseUrl: 'http://127.0.0.1:11434', models: ['deepseek-v4:cloud'], secret: 'none' },
    { id: 'p4', name: 'Local Only', baseUrl: 'http://127.0.0.1:11434', models: ['llama3.2'], secret: 'none' },
    { id: 'p5', name: 'OpenRouter', baseUrl: 'https://openrouter.ai/api', models: ['z-ai/glm-5.3'], secret: 'command' },
  ];
  assert.equal(accountOfProfile(profiles[0])?.id, 'ollama');
  assert.equal(accountOfProfile(profiles[1])?.id, 'ollama');
  assert.equal(accountOfProfile(profiles[2])?.id, 'ollama');
  assert.equal(accountOfProfile(profiles[3])?.id, 'ollama', 'local Ollama rolls into the ollama row profiles list');
  assert.equal(accountOfProfile(profiles[4])?.id, 'openrouter');

  const grouped = groupProfilesByAccount(profiles);
  assert.deepEqual(grouped.map((g) => g.account.id), ['ollama', 'openrouter']);
  assert.deepEqual(grouped[0].profiles.map((p) => p.name), ['Ollama Cloud', 'Ollama', 'Local Cloud', 'Local Only']);
  assert.deepEqual(grouped[1].profiles.map((p) => p.name), ['OpenRouter']);
});

test('Ollama balance parser: converts remaining_percent into usedPercent for session and weekly windows', async () => {
  const { parseOllamaBalance } = await load();
  const sessionReset = new Date(NOW + 2 * HOUR).toISOString();
  const weekReset = new Date(NOW + 72 * HOUR).toISOString();
  const parsed = parseOllamaBalance({
    included: {
      session: { remaining_percent: 82.5, resets_at: sessionReset },
      weekly: { remaining_percent: 40, resets_at: weekReset },
    },
    purchased: { balance_usd: 12.5 },
  });
  assert.deepEqual(parsed.fiveHour, { usedPercent: 17.5, resetsAt: Date.parse(sessionReset), windowMins: 300 });
  assert.deepEqual(parsed.sevenDay, { usedPercent: 60, resetsAt: Date.parse(weekReset), windowMins: 10080 });
  assert.equal(parsed.balanceUsd, 12.5);
  assert.equal(parseOllamaBalance({ purchased: { balance_usd: 5 } }), null, 'no included windows means no plan %');
});

test('OpenRouter parser: reads effective_budget or key limit, and returns null when none reported', async () => {
  const { parseOpenRouterKey } = await load();
  const reset = new Date(NOW + 240 * HOUR).toISOString();
  const fromBudget = parseOpenRouterKey({
    data: {
      effective_budget: { limit_usd: 100, spend_usd: 25.5, remaining_usd: 74.5, reset_interval: 'monthly', resets_at: reset },
    },
  }, NOW);
  assert.deepEqual(fromBudget.monthly, { usedPercent: 25.5, resetsAt: Date.parse(reset), windowMins: 44640 });

  const fromWeeklyLimit = parseOpenRouterKey({
    data: { limit: 50, limit_remaining: 10, limit_reset: 'weekly', effective_budget: null },
  }, NOW);
  // NOW = Wed 2026-12-02T18:00:00Z -> next Monday 00:00:00Z is 2026-12-07T00:00:00Z.
  assert.deepEqual(fromWeeklyLimit.sevenDay, { usedPercent: 80, resetsAt: Date.UTC(2026, 11, 7, 0, 0, 0), windowMins: 10080 });

  const fromDailyLimit = parseOpenRouterKey({
    data: { limit: 20, limit_remaining: 10, limit_reset: 'daily', effective_budget: null },
  }, NOW);
  assert.deepEqual(fromDailyLimit.daily, { usedPercent: 50, resetsAt: Date.UTC(2026, 11, 3, 0, 0, 0), windowMins: 1440 });

  const fromMonthlyLimit = parseOpenRouterKey({
    data: { limit: 100, limit_remaining: 25, limit_reset: 'monthly', effective_budget: null },
  }, NOW);
  assert.deepEqual(fromMonthlyLimit.monthly, { usedPercent: 75, resetsAt: Date.UTC(2027, 0, 1, 0, 0, 0), windowMins: 44640 });

  const decNoon = Date.UTC(2026, 11, 1, 12, 0, 0);
  const febNoon = Date.UTC(2026, 1, 1, 12, 0, 0);
  assert.deepEqual(
    parseOpenRouterKey({ data: { limit: 100, limit_remaining: 50, limit_reset: 'monthly', effective_budget: null } }, decNoon).monthly,
    { usedPercent: 50, resetsAt: Date.UTC(2027, 0, 1, 0, 0, 0), windowMins: 31 * 1440 },
    'December monthly window is 31 days (44640 min)',
  );
  assert.deepEqual(
    parseOpenRouterKey({ data: { limit: 100, limit_remaining: 50, limit_reset: 'monthly', effective_budget: null } }, febNoon).monthly,
    { usedPercent: 50, resetsAt: Date.UTC(2026, 2, 1, 0, 0, 0), windowMins: 28 * 1440 },
    'February 2026 monthly window is 28 days (40320 min)',
  );

  assert.equal(parseOpenRouterKey({ data: { limit: null, limit_remaining: null, effective_budget: null } }, NOW), null);
});

test('OpenRouter parser: usage_weekly and usage_monthly become spentUsd on every result; missing or non-number stays off', async () => {
  const { classifyOpenRouterKey } = await load();
  const noLimit = classifyOpenRouterKey({ data: { limit: null, limit_remaining: null, effective_budget: null, usage_weekly: 1.234, usage_monthly: 9.5 } }, NOW);
  assert.equal(noLimit.notReported, true);
  assert.equal(noLimit.reason, 'no spending limit set');
  assert.deepEqual(noLimit.spentUsd, { week: 1.234, month: 9.5 });

  const capped = classifyOpenRouterKey({ data: { effective_budget: { limit_usd: 100, spend_usd: 25.5, reset_interval: 'monthly', resets_at: new Date(NOW + 240 * HOUR).toISOString() }, usage_weekly: 1.234, usage_monthly: 9.5 } }, NOW);
  assert.ok(capped.windows?.monthly, 'a capped reply still reports its windows');
  assert.deepEqual(capped.spentUsd, { week: 1.234, month: 9.5 });

  const odd = classifyOpenRouterKey({ data: { limit: 0, effective_budget: null, usage_weekly: 1.234, usage_monthly: 9.5 } }, NOW);
  assert.equal(odd.notReported, true);
  assert.equal(odd.reason, "OpenRouter's reply was not understood");
  assert.deepEqual(odd.spentUsd, { week: 1.234, month: 9.5 }, 'spentUsd rides every result, including a not-understood one');

  assert.equal('spentUsd' in classifyOpenRouterKey({ data: { limit: null, effective_budget: null, usage_weekly: 'abc', usage_monthly: 9.5 } }, NOW), false, 'a non-number week leaves spentUsd off');
  assert.equal('spentUsd' in classifyOpenRouterKey({ data: { limit: null, effective_budget: null, usage_monthly: 9.5 } }, NOW), false, 'a missing week leaves spentUsd off');
  assert.equal('spentUsd' in classifyOpenRouterKey({ data: { limit: null, effective_budget: null, usage_weekly: -1, usage_monthly: 9.5 } }, NOW), false, 'a negative spend is not a number >= 0');
});

test('not-reported fallback with lastLimitHit', async () => {
  const { notReportedRow } = await load();
  const hit = NOW - 30 * 60000;
  const row = notReportedRow({ id: 'openrouter', name: 'OpenRouter', pool: 'openrouter' }, { reason: 'no spending limit set', lastLimitHit: hit, profiles: ['OpenRouter'], now: NOW });
  assert.deepEqual([row.notReported, row.reason, row.lastLimitHit, row.pool], [true, 'no spending limit set', hit, 'openrouter']);
  const reported = usageReport({ openrouter: row }, NOW);
  assert.equal(reported.providers.openrouter.notReported, true);
  assert.equal(reported.providers.openrouter.lastLimitHit, hit);
  assert.equal(reported.providers.openrouter.reason, 'no spending limit set');
});

test('UI helpers: render Ollama, OpenRouter monthly/credits, and not-reported + lastLimitHit rows', () => {
  const hit = NOW - 2 * HOUR;
  const lims = {
    ollama: {
      name: 'Ollama',
      fiveHour: { usedPercent: 20, resetsAt: NOW + HOUR, windowMins: 300 },
      sevenDay: { usedPercent: 10, resetsAt: NOW + 72 * HOUR, windowMins: 10080 },
      asOf: NOW - 60000,
      stale: false,
      pool: 'ollama',
      sharedWith: [],
    },
    openrouter: {
      name: 'OpenRouter',
      monthly: { usedPercent: 35, resetsAt: NOW + 240 * HOUR, windowMins: 43200 },
      asOf: NOW - 60000,
      stale: false,
      pool: 'openrouter',
      sharedWith: [],
    },
    openrouter_nr: {
      name: 'OpenRouter',
      notReported: true,
      reason: 'no spending limit set',
      lastLimitHit: hit,
      asOf: NOW - 60000,
      stale: false,
      pool: 'openrouter',
      sharedWith: [],
    },
  };
  const lines = limitLines(lims, {}, NOW);
  assert.equal(lines[0].name, 'Ollama');
  assert.match(lines[0].text, /5 h 20%/);
  assert.equal(lines[1].name, 'OpenRouter');
  assert.match(lines[1].text, /monthly 35%/i);
  assert.doesNotMatch(lines[1].text, /5 h n\/a/);

  const orWindows = planWindows(lims.openrouter);
  assert.deepEqual(orWindows.map(([label]) => label), ['Monthly']);
  assert.match(paceRow(...orWindows[0], NOW), /65% left/);

  const nrLine = limitLine('openrouter_nr', lims.openrouter_nr, NOW);
  assert.equal(nrLine.name, 'OpenRouter');
  assert.match(nrLine.text, /not reported/i);
  assert.match(nrLine.text, /no spending limit set/i);
  assert.match(nrLine.text, /last limit hit/i);

  const html = limitItems({ openrouter_nr: { ...lims.openrouter_nr, reason: '<b>bad</b>' } }, {});
  assert.doesNotMatch(html, /<b>bad<\/b>/);
});

test('limitLine: the reading\'s own spent string rides its own field; text stays byte-for-byte the old one', async () => {
  const { spentLabel } = await load();
  const row = { name: 'OpenRouter', monthly: { usedPercent: 35, windowMins: 43200 }, asOf: NOW, stale: false, pool: 'openrouter', sharedWith: [] };
  const plain = limitLine('openrouter', row, NOW);
  assert.equal(plain.text, 'monthly 35% · just now', 'no dollars: the exact old text');
  assert.equal(plain.spent, '');
  const spent = spentLabel({ week: 1.234, month: 9.5 }, NOW);
  assert.equal(spent, '$1.23 week of Nov 30 (UTC) · $9.50 month of Dec 1 (UTC)', 'each amount names the period the reading reported, never "this" one');
  const withSpent = limitLine('openrouter', { ...row, spent }, NOW);
  assert.equal(withSpent.text, 'monthly 35% · just now', 'the dollars never ride in text: the age stays last, which the phone reads as Last read');
  assert.equal(withSpent.spent, ' · $1.23 week of Nov 30 (UTC) · $9.50 month of Dec 1 (UTC)', 'the daemon\'s label passes through untouched, with the row separator in front');
  assert.equal(limitLine('openrouter', { ...row, spentUsd: { week: 1.234, month: 9.5 } }, NOW).spent, '', 'raw spentUsd alone draws nothing: no client clock ever relabels a reading');
  const nr = { name: 'OpenRouter', notReported: true, reason: 'no spending limit set', lastLimitHit: null, asOf: NOW, stale: false, pool: 'openrouter', sharedWith: [] };
  assert.equal(limitLine('openrouter', nr, NOW).text, 'not reported (no spending limit set) · no limit hit recorded', 'no dollars: the exact old not-reported text');
  const nrSpent = limitLine('openrouter', { ...nr, spent }, NOW);
  assert.equal(nrSpent.text, 'not reported (no spending limit set) · no limit hit recorded', 'the not-reported text is unchanged too');
  assert.equal(nrSpent.spent, ' · $1.23 week of Nov 30 (UTC) · $9.50 month of Dec 1 (UTC)');
  assert.equal(limitLine('openrouter', { ...row, spent }, NOW, true).spent, ' · $1.23 week of Nov 30 (UTC) · $9.50 month of Dec 1 (UTC)', 'a signed-out line has the field too');
  assert.equal(limitLine('openrouter', null, NOW).spent, '', 'a line with no reading has an empty field, never undefined, so callers print it as is');
});

test('an open Usage panel keeps its amounts labeled for their own periods across a UTC reset, with no new reading', async () => {
  const { spentLabel } = await load();
  const at = Date.UTC(2026, 10, 29, 23, 50, 0); // Sun 2026-11-29 23:50 UTC: its week began Mon Nov 23, its month began Nov 1
  const spent = spentLabel({ week: 1.234, month: 9.5 }, at);
  assert.equal(spent, '$1.23 week of Nov 23 (UTC) · $9.50 month of Nov 1 (UTC)', 'a Sunday-night reading names its own week and month, not "this" one');
  const reading = { name: 'OpenRouter', monthly: { usedPercent: 35, windowMins: 43200 }, asOf: at, stale: false, pool: 'openrouter', sharedWith: [], spentUsd: { week: 1.234, month: 9.5 }, spent };
  const mounted = limitLine('openrouter', reading, at).spent;
  assert.equal(limitLine('openrouter', reading, Date.UTC(2026, 10, 30, 0, 10, 0)).spent, mounted, 'after the Monday 00:00 UTC reset, with no redraw and no new reading, the open panel shows the same labeled amounts');
  assert.equal(spentLabel({ week: 1.234, month: 9.5 }, Date.UTC(2026, 11, 7, 0, 0, 0)), '$1.23 week of Dec 7 (UTC) · $9.50 month of Dec 1 (UTC)', 'a reading taken exactly at the Monday reset belongs to the new week');
  assert.equal(spentLabel({ week: 1.234, month: 9.5 }, Date.UTC(2026, 11, 1, 12, 0, 0)), '$1.23 week of Nov 30 (UTC) · $9.50 month of Dec 1 (UTC)', 'a Dec 1 reading belongs to the week of Nov 30 and the month of Dec 1');
});

test('rendered usage rows show the dollars for a capped row and a notReported row', async () => {
  const { spentLabel } = await load();
  const fresh = Date.now(), spent = spentLabel({ week: 1.234, month: 9.5 }, fresh); // limitItems takes no clock: the rows ride the real one, so both stay relative to it
  const capped = { name: 'OpenRouter', monthly: { usedPercent: 35, resetsAt: fresh + 240 * HOUR, windowMins: 43200 }, asOf: fresh, stale: false, pool: 'openrouter', sharedWith: [], spent };
  const nr = { name: 'OpenRouter Free', notReported: true, reason: 'no spending limit set', lastLimitHit: null, asOf: fresh, stale: false, pool: 'openrouter', sharedWith: [], spent };
  const bento = usageHtml({ limits: { openrouter: capped, openrouter_nr: nr } }, fresh);
  assert.ok(bento.includes(`<p class="k9-note"><b>OpenRouter</b>: ${spent}</p>`), 'Bento: the fresh capped row shows its dollars');
  assert.ok(bento.includes(`<p class="k9-note"><b>OpenRouter Free</b>: ${spent}</p>`), 'Bento: the notReported row shows its dollars on their own line');
  assert.ok(bento.includes('<p class="k9-note"><b>OpenRouter Free</b>: not reported (no spending limit set) · no limit hit recorded</p>'), 'the not-reported text note keeps the old shape');
  const modal = limitItems({ openrouter: capped, openrouter_nr: nr }, {});
  assert.ok(modal.includes('<li class="sm"><b>OpenRouter</b> monthly 35%'), 'desktop modal: the capped row');
  assert.ok(modal.includes(`· just now · ${spent}</li>`), 'desktop modal: the capped row shows its dollars');
  assert.ok(modal.includes(`<li class="sm muted"><b>OpenRouter Free</b> not reported (no spending limit set) · no limit hit recorded · ${spent}</li>`), 'desktop modal: the notReported row shows its dollars');
});

test('a stale capped row keeps its dollars in the expanded Bento tile', async () => {
  const { spentLabel } = await load();
  const fresh = Date.now(), at = fresh - 2 * HOUR, spent = spentLabel({ week: 1.234, month: 9.5 }, at);
  const stale = { name: 'OpenRouter', monthly: { usedPercent: 35, resetsAt: fresh + 240 * HOUR, windowMins: 43200 }, asOf: at, stale: true, pool: 'openrouter', sharedWith: [], spent };
  const html = usageHtml({ limits: { openrouter: stale } }, fresh);
  assert.ok(html.includes(`<p class="k9-note"><b>OpenRouter</b>: ${spent}</p>`), 'the stale row\'s dollars render on their own line in the expanded tile');
  assert.ok(html.includes('(stale)'), 'the stale note still renders');
});

test('daemon: /usage and /usage/plan roll up Ollama Cloud + Ollama into one ollama row and include openrouter', { timeout: 90000 }, async (t) => {
  const sessionReset = new Date(Date.now() + 2 * HOUR).toISOString();
  const weekReset = new Date(Date.now() + 72 * HOUR).toISOString();
  const monthReset = new Date(Date.now() + 240 * HOUR).toISOString();
  let ollamaCalls = 0, openrouterCalls = 0;
  const api = httpNode.createServer((req, res) => {
    res.setHeader('content-type', 'application/json');
    if (req.url === '/api/balance') {
      ollamaCalls += 1;
      return res.end(JSON.stringify({
        included: {
          session: { remaining_percent: 75, resets_at: sessionReset },
          weekly: { remaining_percent: 50, resets_at: weekReset },
        },
        purchased: { balance_usd: 0 },
      }));
    }
    if (req.url === '/api/v1/key') {
      openrouterCalls += 1;
      return res.end(JSON.stringify({
        data: {
          effective_budget: { limit_usd: 20, spend_usd: 5, remaining_usd: 15, reset_interval: 'monthly', resets_at: monthReset },
        },
      }));
    }
    res.statusCode = 404;
    res.end('{}');
  });
  await new Promise((resolve) => api.listen(0, '127.0.0.1', resolve));
  t.after(() => api.close());
  const base = `http://127.0.0.1:${api.address().port}`;

  const fake = `${root}/test/fake-acp-agent.mjs`;
  const instance = await daemon(t, undefined, false, async () => ({
    args: ['--acp-override', fake],
    env: { P9_OLLAMA_USAGE_API: base, P9_OPENROUTER_USAGE_API: base },
  }));
  const call = (route, method = 'GET', body) => http({
    socketPath: instance.credentials.socketPath,
    route,
    method,
    headers: { ...authenticated(instance.credentials), ...(body && { 'content-type': 'application/json', 'x-p9-op': crypto.randomUUID() }) },
    body: body && JSON.stringify(body),
  }).then((r) => ({ status: r.status, body: JSON.parse(r.text) }));

  // Add two Ollama profiles and one OpenRouter profile.
  assert.equal((await call('/profiles', 'POST', { name: 'Ollama Cloud', baseUrl: 'https://ollama.com', models: ['glm-5.3'], key: 'tok-ollama-1' })).status, 200);
  assert.equal((await call('/profiles', 'POST', { name: 'Ollama', baseUrl: 'https://ollama.com', models: ['glm-5.3:cloud'], key: 'tok-ollama-2' })).status, 200);
  assert.equal((await call('/profiles', 'POST', { name: 'OpenRouter', baseUrl: 'https://openrouter.ai/api', models: ['z-ai/glm-5.3'], key: 'tok-or-1' })).status, 200);

  let plan;
  for (let i = 0; i < 40; i += 1) {
    plan = (await call('/usage/plan')).body;
    if (plan.providers?.ollama?.fiveHour && plan.providers?.openrouter?.monthly) break;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  assert.ok(plan.providers.ollama, 'ollama row present in /usage/plan');
  assert.equal(plan.providers.ollama.fiveHour.usedPercent, 25);
  assert.equal(plan.providers.ollama.sevenDay.usedPercent, 50);
  assert.deepEqual(plan.providers.ollama.profiles, ['Ollama Cloud', 'Ollama']);
  assert.ok(plan.providers.openrouter, 'openrouter row present in /usage/plan');
  assert.equal(plan.providers.openrouter.monthly.usedPercent, 25);
  assert.ok(ollamaCalls >= 1 && openrouterCalls >= 1);

  const page = (await call('/usage')).body;
  assert.equal(page.limits.ollama.fiveHour.usedPercent, 25);
  assert.equal(page.limits.openrouter.monthly.usedPercent, 25);
});

test('daemon: OpenRouter with no spending limit reports notReported with reason', { timeout: 90000 }, async (t) => {
  const seen = [];
  const api = httpNode.createServer((req, res) => {
    seen.push(req.url);
    res.setHeader('content-type', 'application/json');
    if (req.url === '/api/v1/key') return res.end(JSON.stringify({ data: { limit: null, limit_remaining: null, effective_budget: null } }));
    res.statusCode = 404;
    res.end('{}');
  });
  await new Promise((resolve) => api.listen(0, '127.0.0.1', resolve));
  t.after(() => api.close());
  const base = `http://127.0.0.1:${api.address().port}`;

  const fake = `${root}/test/fake-acp-agent.mjs`;
  const instance = await daemon(t, undefined, false, async () => ({
    args: ['--acp-override', fake],
    env: { P9_OPENROUTER_USAGE_API: base },
  }));
  const call = (route, method = 'GET', body) => http({
    socketPath: instance.credentials.socketPath,
    route,
    method,
    headers: { ...authenticated(instance.credentials), ...(body && { 'content-type': 'application/json', 'x-p9-op': crypto.randomUUID() }) },
    body: body && JSON.stringify(body),
  }).then((r) => ({ status: r.status, body: JSON.parse(r.text) }));

  assert.equal((await call('/profiles', 'POST', { name: 'OpenRouter', baseUrl: 'https://openrouter.ai/api', models: ['z-ai/glm-5.3'], key: 'tok-or-nr' })).status, 200);
  let plan;
  for (let i = 0; i < 40; i += 1) {
    plan = (await call('/usage/plan')).body;
    if (plan.providers?.openrouter?.reason === 'no spending limit set') break;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  assert.equal(plan.providers.openrouter.notReported, true);
  assert.equal(plan.providers.openrouter.reason, 'no spending limit set');
  assert.equal(plan.providers.openrouter.lastLimitHit, null);
  assert.equal(seen.includes('/api/v1/credits'), false, 'OpenRouter never calls /api/v1/credits');
});

test('daemon: a notReported OpenRouter row carries spentUsd and its baked label into /usage', { timeout: 90000 }, async (t) => {
  const api = httpNode.createServer((req, res) => {
    res.setHeader('content-type', 'application/json');
    if (req.url === '/api/v1/key') return res.end(JSON.stringify({ data: { limit: null, limit_remaining: null, effective_budget: null, usage_weekly: 1.234, usage_monthly: 9.5 } }));
    res.statusCode = 404;
    res.end('{}');
  });
  await new Promise((resolve) => api.listen(0, '127.0.0.1', resolve));
  t.after(() => api.close());
  const base = `http://127.0.0.1:${api.address().port}`;

  const fake = `${root}/test/fake-acp-agent.mjs`;
  const instance = await daemon(t, undefined, false, async () => ({
    args: ['--acp-override', fake],
    env: { P9_OPENROUTER_USAGE_API: base },
  }));
  const call = (route, method = 'GET', body) => http({
    socketPath: instance.credentials.socketPath,
    route,
    method,
    headers: { ...authenticated(instance.credentials), ...(body && { 'content-type': 'application/json', 'x-p9-op': crypto.randomUUID() }) },
    body: body && JSON.stringify(body),
  }).then((r) => ({ status: r.status, body: JSON.parse(r.text) }));

  assert.equal((await call('/profiles', 'POST', { name: 'OpenRouter', baseUrl: 'https://openrouter.ai/api', models: ['z-ai/glm-5.3'], key: 'tok-or-spent' })).status, 200);
  let page;
  for (let i = 0; i < 40; i += 1) {
    page = (await call('/usage')).body;
    if (page.limits?.openrouter?.reason === 'no spending limit set') break;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  assert.equal(page.limits.openrouter.notReported, true);
  assert.equal(page.limits.openrouter.reason, 'no spending limit set');
  assert.deepEqual(page.limits.openrouter.spentUsd, { week: 1.234, month: 9.5 }, 'spentUsd survives the row path into /usage');
  assert.match(page.limits.openrouter.spent, /\$1\.23 week of [A-Z][a-z]+ \d+ \(UTC\) · \$9\.50 month of [A-Z][a-z]+ \d+ \(UTC\)/, 'the daemon bakes the formatted label at read time, so no client clock can relabel it later');
});

test('security (F1, F3, F11): exact https origin only for keys; local/subdomain/http/port and command profiles never poll with a key', async (t) => {
  const { createAccountUsage } = await load();
  const dir = await mkdtemp(path.join(os.tmpdir(), 'p9-sec-profiles-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const store = createProfiles(dir);
  assert.equal(typeof store.savedKey, 'function', 'profiles.mjs exposes savedKey()');

  const local = store.save({ name: 'Local Proxy', baseUrl: 'http://127.0.0.1:11434', models: ['glm:cloud'], key: 'LOCAL_SECRET_KEY' });
  const sub = store.save({ name: 'Subdomain', baseUrl: 'https://evil.ollama.com', models: ['glm'], key: 'SUB_SECRET_KEY' });
  const httpUrl = store.save({ name: 'Plain HTTP', baseUrl: 'http://ollama.com', models: ['glm'], key: 'HTTP_SECRET_KEY' });
  const port = store.save({ name: 'Alt Port', baseUrl: 'https://ollama.com:8443', models: ['glm'], key: 'PORT_SECRET_KEY' });
  const cmd = store.save({ name: 'OR Cmd', baseUrl: 'https://openrouter.ai/api', models: ['m1'], command: 'echo SHOULD_NOT_RUN' });
  assert.equal(store.savedKey(local.id), 'LOCAL_SECRET_KEY');
  assert.equal(store.savedKey(cmd.id), null, 'savedKey never runs or returns a command');

  let fetchCalls = 0;
  const usage = createAccountUsage({
    profiles: () => store.list(),
    savedKey: (id) => store.savedKey(id),
    fetchFn: async () => { fetchCalls += 1; throw new Error('must not fetch'); },
  });
  try {
    const out = usage.read(true);
    await new Promise((resolve) => setTimeout(resolve, 40));
    const after = usage.read(true);
    assert.equal(fetchCalls, 0, 'no fetch sent for local, subdomain, http, alternate-port, or command profiles');
    assert.equal(after.ollama.notReported, true);
    assert.equal(after.ollama.reason, 'no ollama.com key');
    assert.deepEqual(after.ollama.profiles, ['Local Proxy'], 'only local Ollama rolls into profiles list; evil/http/port do not');
    assert.equal(after.openrouter.notReported, true);
    assert.equal(after.openrouter.reason, 'key comes from a command; read at chat start only');
    assert.ok(sub && httpUrl && port && out);
  } finally {
    await usage.close();
  }
});

test('security (F2): malformed JSON containing key text never leaks into log() or row; errors use fixed categories', async () => {
  const { createAccountUsage } = await load();
  const logs = [];
  const SECRET = 'SECRET_MARKER_DO_NOT_LEAK_999';
  const usage = createAccountUsage({
    profiles: () => [{ id: 'p1', name: 'Ollama Cloud', baseUrl: 'https://ollama.com', models: ['glm'], secret: 'key' }],
    savedKey: () => SECRET,
    log: (line) => logs.push(String(line)),
    fetchFn: async () => ({
      ok: true,
      status: 200,
      json: async () => { throw new SyntaxError('Unexpected token ' + SECRET); },
    }),
  });
  try {
    usage.read(true);
    await new Promise((resolve) => setTimeout(resolve, 40));
    const row = usage.read(true).ollama;
    assert.equal(row.notReported, true);
    assert.equal(row.reason, 'bad response');
    assert.equal(logs.some((l) => l.includes(SECRET)), false, 'secret marker must never appear in logs');
    assert.equal(JSON.stringify(row).includes(SECRET), false, 'secret marker must never appear in row');
  } finally {
    await usage.close();
  }
});

test('redesign (F1): one key, one request per poll; failing first profile never tries a second profile', async () => {
  const { createAccountUsage } = await load();
  const sent = [];
  const usage = createAccountUsage({
    profiles: () => [
      { id: 'p1', name: 'Ollama 1', baseUrl: 'https://ollama.com', models: ['glm'], secret: 'key' },
      { id: 'p2', name: 'Ollama 2', baseUrl: 'https://ollama.com', models: ['glm:cloud'], secret: 'key' },
    ],
    savedKey: (id) => (id === 'p1' ? 'KEY_ONE' : 'KEY_TWO'),
    log: () => {},
    fetchFn: async (_url, opts) => {
      sent.push(opts.headers.Authorization);
      return { ok: false, status: 500, json: async () => ({}) };
    },
  });
  try {
    usage.read(true);
    await new Promise((resolve) => setTimeout(resolve, 40));
    const row = usage.read(true).ollama;
    assert.deepEqual(sent, ['Bearer KEY_ONE'], 'only the first matching profile key is sent; second is never tried');
    assert.equal(row.notReported, true);
    assert.equal(row.reason, 'http 500');
  } finally {
    await usage.close();
  }
});

test('redesign (F5): LAN-hosted Ollama profile rolls into ollama row with reason and sends no key', async () => {
  const { createAccountUsage, accountOfProfile } = await load();
  const lan = { id: 'lan1', name: 'Office Server', baseUrl: 'http://192.168.1.50:11434', models: ['llama3'], secret: 'key' };
  assert.equal(accountOfProfile(lan)?.id, 'ollama', 'LAN port 11434 matches ollama account');
  let fetchCalls = 0;
  const usage = createAccountUsage({
    profiles: () => [lan],
    savedKey: () => 'LAN_SECRET',
    fetchFn: async () => { fetchCalls += 1; throw new Error('must not fetch'); },
  });
  try {
    usage.read(true);
    await new Promise((resolve) => setTimeout(resolve, 40));
    const row = usage.read(true).ollama;
    assert.equal(fetchCalls, 0);
    assert.equal(row.notReported, true);
    assert.equal(row.reason, 'no ollama.com key');
    assert.deepEqual(row.profiles, ['Office Server']);
  } finally {
    await usage.close();
  }
});

test('redesign (F6, F9, F10): OpenRouter uses /key only, records 429, and close() is terminal', async () => {
  const { createAccountUsage } = await load();
  let mode = 'ok';
  const hits = {};
  const urls = [];
  let activeProfiles = [{ id: 'or1', name: 'OpenRouter', baseUrl: 'https://openrouter.ai/api', models: ['m1'], secret: 'key' }];
  let aborted = false;
  let releaseHold;
  const usage = createAccountUsage({
    profiles: () => activeProfiles,
    savedKey: () => 'tok-or',
    limitHits: () => hits,
    onLimitHit: (account) => { hits[account] = NOW; },
    log: () => {},
    fetchFn: async (url, opts) => {
      urls.push(url);
      if (mode === 'hold') {
        return new Promise((_, reject) => {
          opts?.signal?.addEventListener('abort', () => { aborted = true; reject(Object.assign(new Error('aborted'), { name: 'AbortError' })); }, { once: true });
          releaseHold = () => reject(new Error('not aborted'));
        });
      }
      if (mode === 'ok') return { ok: true, status: 200, json: async () => ({ data: { limit: 100, limit_remaining: 40, limit_reset: 'monthly' } }) };
      if (mode === 'uncapped') return { ok: true, status: 200, json: async () => ({ data: { limit: null, effective_budget: null } }) };
      if (mode === 'key-429') return { ok: false, status: 429, json: async () => ({}) };
      return { ok: false, status: 500, json: async () => ({}) };
    },
  });

  // 1. Initial success
  usage.read(true);
  await new Promise((resolve) => setTimeout(resolve, 40));
  assert.equal(usage.read(true).openrouter.monthly.usedPercent, 60);

  // 2. Uncapped key returns no spending limit set without calling /credits (F6)
  activeProfiles = [];
  usage.read(true);
  mode = 'uncapped';
  activeProfiles = [{ id: 'or1', name: 'OpenRouter', baseUrl: 'https://openrouter.ai/api', models: ['m1'], secret: 'key' }];
  usage.read(true);
  await new Promise((resolve) => setTimeout(resolve, 40));
  assert.equal(usage.read(true).openrouter.notReported, true);
  assert.equal(usage.read(true).openrouter.reason, 'no spending limit set');
  assert.equal(urls.some((u) => u.includes('/credits')), false, 'never requests /credits');

  // 3. Key 429 records lastLimitHit (F9)
  activeProfiles = [];
  usage.read(true);
  mode = 'key-429';
  activeProfiles = [{ id: 'or1', name: 'OpenRouter', baseUrl: 'https://openrouter.ai/api', models: ['m1'], secret: 'key' }];
  usage.read(true);
  await new Promise((resolve) => setTimeout(resolve, 40));
  const hitRow = usage.read(true).openrouter;
  assert.equal(hitRow.notReported, true);
  assert.equal(hitRow.reason, 'http 429');
  assert.equal(hitRow.lastLimitHit, NOW);

  // 4. Abort in-flight fetch on close, and close() is final (F10): read() after close starts no poll or fetch
  activeProfiles = [];
  usage.read(true);
  mode = 'hold';
  activeProfiles = [{ id: 'or1', name: 'OpenRouter', baseUrl: 'https://openrouter.ai/api', models: ['m1'], secret: 'key' }];
  usage.read(true);
  await new Promise((resolve) => setTimeout(resolve, 30));
  await usage.close();
  releaseHold?.();
  assert.equal(aborted, true, 'close() aborts in-flight fetch');

  const countBefore = urls.length;
  mode = 'ok';
  const afterClose = usage.read(true);
  await new Promise((resolve) => setTimeout(resolve, 40));
  assert.equal(urls.length, countBefore, 'read() after close() starts no new fetch');
  assert.equal(afterClose.openrouter.notReported, true, 'read() after close() returns known state');
});

// Poll tests wait for the row they expect (bounded), not a fixed sleep, so a slow runner cannot sample the previous row.
async function untilRow(usage, ok, ms = 2000) {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise((resolve) => setTimeout(resolve, 5))) {
    const row = usage.read(true).openrouter;
    if (row && ok(row)) return row;
  }
  return usage.read(true).openrouter;
}

test('O337: a success with spentUsd followed by a failed reading of the same key leaves no spentUsd on the row', async () => {
  const { createAccountUsage } = await load();
  let mode = 'ok';
  const usage = createAccountUsage({
    profiles: () => [{ id: 'or1', name: 'OpenRouter', baseUrl: 'https://openrouter.ai/api', models: ['m1'], secret: 'key' }],
    savedKey: () => 'tok-or',
    log: () => {},
    wait: (ms) => new Promise((resolve) => setTimeout(resolve, Math.min(ms, 5))), // the poll entry survives and re-reads on every tick, so the failure lands on the entry that already holds the good reading — the good entry is never deleted first
    fetchFn: async () => (mode === 'ok'
      ? { ok: true, status: 200, json: async () => ({ data: { limit: 100, limit_remaining: 40, limit_reset: 'monthly', usage_weekly: 1.234, usage_monthly: 9.5 } }) }
      : { ok: false, status: 500, json: async () => ({}) }),
  });
  try {
    const good = await untilRow(usage, (r) => r.spentUsd);
    assert.deepEqual(good.spentUsd, { week: 1.234, month: 9.5 }, 'the successful reading carries spentUsd');
    mode = 'fail'; // the profile stays in place: the same entry is polled again
    const row = await untilRow(usage, (r) => r.notReported);
    assert.equal(row.notReported, true);
    assert.equal(row.reason, 'http 500');
    assert.equal('spentUsd' in row, false, 'the failed reading leaves no spentUsd on the row');
    assert.equal('spent' in row, false, 'and no formatted spent label either');
  } finally {
    await usage.close();
  }
});

for (const [what, start, label] of [
  ['the Monday 00:00 UTC week reset', Date.UTC(2026, 11, 6, 23, 59, 59), '$1.23 week of Dec 7 (UTC) · $9.50 month of Dec 1 (UTC)'],
  ['a month reset on a Tuesday (Dec 1)', Date.UTC(2026, 10, 30, 23, 59, 59), '$1.23 week of Nov 30 (UTC) · $9.50 month of Dec 1 (UTC)'],
]) test(`O337: a reading whose request crosses ${what} drops its spend; the next reading fills it in`, async () => {
  const { createAccountUsage } = await load();
  let clock = start;
  let straddle = true, release;
  const gate = new Promise((resolve) => { release = resolve; }); // later polls wait here, so the crossed reading holds still while it is checked
  const usage = createAccountUsage({
    profiles: () => [{ id: 'or1', name: 'OpenRouter', baseUrl: 'https://openrouter.ai/api', models: ['m1'], secret: 'key' }],
    savedKey: () => 'tok-or',
    log: () => {},
    now: () => clock,
    wait: (ms) => new Promise((resolve) => setTimeout(resolve, Math.min(ms, 5))),
    fetchFn: async () => {
      if (straddle) { clock += 2000; straddle = false; } // the body lands 1 s after the reset
      else await gate;
      return { ok: true, status: 200, json: async () => ({ data: { limit: 100, limit_remaining: 40, limit_reset: 'monthly', usage_weekly: 1.234, usage_monthly: 9.5 } }) };
    },
  });
  try {
    const crossed = await untilRow(usage, (r) => r.monthly);
    assert.equal(crossed.monthly.usedPercent, 60, 'the limit itself still shows');
    assert.equal('spent' in crossed, false, 'the old period\'s total is never labeled with the new period');
    release();
    const next = await untilRow(usage, (r) => r.spent);
    assert.equal(next.spent, label, 'a reading wholly inside the new period shows it again');
  } finally {
    release();
    await usage.close();
  }
});

test('OpenRouter key spend: usage_daily and usage reach onSpend with the key\'s hash; a read across UTC midnight (any day) sends none', async () => {
  const { classifyOpenRouterKey, createAccountUsage, credentialHash } = await load();
  assert.deepEqual(classifyOpenRouterKey({ data: { limit: null, usage_daily: 0.5, usage: 12.25 } }, NOW).keyUsd, { day: 0.5, total: 12.25 });
  for (const data of [{ usage_daily: 0.5 }, { usage: 12 }, { usage_daily: -1, usage: 12 }, { usage_daily: 13, usage: 12 }, { usage_daily: '0.5', usage: 12 }]) {
    assert.equal('keyUsd' in classifyOpenRouterKey({ data: { limit: null, ...data } }, NOW), false, 'no keyUsd from ' + JSON.stringify(data));
  }
  let clock = Date.UTC(2026, 11, 2, 23, 59, 59), straddle = true, release;
  const gate = new Promise((resolve) => { release = resolve; });
  const seen = [];
  const usage = createAccountUsage({
    profiles: () => [{ id: 'or1', name: 'OpenRouter', baseUrl: 'https://openrouter.ai/api', models: ['m1'], secret: 'key' }],
    savedKey: () => 'tok-or',
    log: () => {},
    now: () => clock,
    onSpend: (reading) => seen.push(reading),
    wait: (ms) => new Promise((resolve) => setTimeout(resolve, Math.min(ms, 5))),
    fetchFn: async () => {
      if (straddle) { clock += 2000; straddle = false; } // a Wednesday midnight: no week or month reset
      else await gate;
      return { ok: true, status: 200, json: async () => ({ data: { limit: null, usage_daily: 0.5, usage: 12.25, usage_weekly: 1, usage_monthly: 2 } }) };
    },
  });
  try {
    const crossed = await untilRow(usage, (r) => r.reason === 'no spending limit set');
    assert.equal(seen.length, 0, 'the crossed reading sends no spend');
    assert.equal('spent' in crossed, false, 'nor shows the week and month');
    release();
    await untilRow(usage, (r) => r.spent);
    assert.deepEqual(seen[0], { provider: 'openrouter', keyHash: credentialHash('tok-or'), day: 0.5, total: 12.25, at: clock });
    assert.equal(JSON.stringify(seen).includes('tok-or'), false, 'the key itself never leaves');
  } finally {
    release();
    await usage.close();
  }
});

test('Bento Usage widget (F8): renders valid rings and not-reported rows even when chat telemetry is unavailable', () => {
  const hit = NOW - HOUR;
  const data = {
    state: 'unavailable',
    totals: {},
    limits: {
      ollama: { name: 'Ollama', fiveHour: { usedPercent: 30, resetsAt: NOW + HOUR, windowMins: 300 }, asOf: NOW - 1000, stale: false, pool: 'ollama', sharedWith: [] },
      openrouter: { name: 'OpenRouter', notReported: true, reason: 'no spending limit set', lastLimitHit: hit, asOf: NOW - 1000, stale: false, pool: 'openrouter', sharedWith: [] },
    },
  };
  const html = usageHtml(data, NOW);
  assert.match(html, /Ollama 5 h/);
  assert.match(html, /OpenRouter/);
  assert.match(html, /not reported/i);
  assert.match(html, /no spending limit set/i);
  assert.doesNotMatch(html, /output tokens/, 'token summary stays hidden while chat telemetry is unavailable');
  assert.match(usageLine(data, NOW), /Ollama 5 h 30%/);
});

test('r1b (F3): exact origin wins over name/port/:cloud heuristics — OpenRouter named "ollama fallback" belongs only to openrouter', async () => {
  const { accountOfProfile, groupProfilesByAccount } = await load();
  const orNamedOllama = { id: 'p-or', name: 'ollama fallback', baseUrl: 'https://openrouter.ai/api', models: ['deepseek:cloud'], secret: 'key' };
  assert.equal(accountOfProfile(orNamedOllama)?.id, 'openrouter');
  const grouped = groupProfilesByAccount([orNamedOllama]);
  assert.deepEqual(grouped.map((g) => g.account.id), ['openrouter'], 'profile appears under openrouter only, never ollama');
  assert.deepEqual(grouped[0].profiles.map((p) => p.name), ['ollama fallback']);
});

test('r1c (F3): Bento ring and minimized views show explicit new window and stale states', () => {
  const expired = {
    state: 'recorded',
    totals: {},
    limits: {
      ollama: { name: 'Ollama', fiveHour: { usedPercent: 99, resetsAt: NOW - 60000, windowMins: 300 }, asOf: NOW - 120000, stale: false, pool: 'ollama', sharedWith: [] },
    },
  };
  const expiredHtml = usageHtml(expired, NOW);
  assert.doesNotMatch(expiredHtml, /99%/, 'expired reading must not display 99% as current');
  assert.doesNotMatch(expiredHtml, /<b>0%<\/b>/, 'expired reading must not show bare 0% ring');
  assert.match(expiredHtml, /new window/i, 'full Bento tile labels expired reading as new window');
  assert.match(usageLine(expired, NOW), /new window/i, 'minimized Bento tile labels expired reading as new window');

  const stale = {
    state: 'recorded',
    totals: {},
    limits: {
      ollama: { name: 'Ollama', fiveHour: { usedPercent: 88, resetsAt: NOW + HOUR, windowMins: 300 }, asOf: NOW - 2 * HOUR, stale: true, pool: 'ollama', sharedWith: [] },
    },
  };
  const staleHtml = usageHtml(stale, NOW);
  assert.doesNotMatch(staleHtml, /k9-rings/, 'stale reading must not render as a current ring');
  assert.doesNotMatch(staleHtml, /No plan limits recorded yet/, 'stale reading must not claim no plan limits recorded yet');
  assert.match(staleHtml, /\(stale\)/i, 'full Bento tile labels stale reading as stale');
  assert.match(usageLine(stale, NOW), /stale/i, 'minimized Bento tile labels stale reading as stale');
  assert.doesNotMatch(usageLine(stale, NOW), /88%/, 'minimized Bento tile must not display stale 88%');
});

test('r1b (F7): usage fetch passes redirect: "error" so bearer keys never follow redirects', async () => {
  const { createAccountUsage } = await load();
  let gotRedirect = null;
  const usage = createAccountUsage({
    profiles: () => [{ id: 'p1', name: 'Ollama Cloud', baseUrl: 'https://ollama.com', models: ['glm'], secret: 'key' }],
    savedKey: () => 'tok-1',
    log: () => {},
    fetchFn: async (_url, opts) => {
      gotRedirect = opts?.redirect ?? null;
      return { ok: true, status: 200, json: async () => ({ included: { session: { remaining_percent: 50, resets_at: new Date(NOW + HOUR).toISOString() } } }) };
    },
  });
  try {
    usage.read(true);
    await new Promise((resolve) => setTimeout(resolve, 40));
    assert.equal(gotRedirect, 'error');
  } finally {
    await usage.close();
  }
});

test('r1c (F1): loadUsage redraws an open Usage modal even when renderMission returns early on onboarding', async () => {
  const { installMission } = await import('../apps/web/src/mission-view.mjs');
  const prevWindow = globalThis.window;
  let modalDraws = 0;
  globalThis.window = {
    p9: {
      usage: async () => ({
        status: 200,
        body: {
          state: 'recorded',
          totals: { inputTokens: 0, outputTokens: 0, costUsd: 0 },
          limits: { ollama: { name: 'Ollama', fiveHour: { usedPercent: 25, resetsAt: NOW + HOUR, windowMins: 300 }, asOf: NOW, stale: false } },
        },
      }),
    },
  };
  try {
    const outer = {
      S: { modal: { kind: 'win', id: 'musage' }, alerts: [] },
      M: { space: [] },
      CTP: ['#8CA6EC'],
      names: {},
      renderMission: () => {}, // onboarding early return: does not redraw the modal
      renderModal: () => { modalDraws += 1; },
      usageRows: () => '',
      setTimeout,
    };
    const mission = installMission(outer);
    await mission.loadUsage();
    assert.equal(modalDraws, 1, 'loadUsage redraws the open musage modal directly');
  } finally {
    globalThis.window = prevWindow;
  }
});

test('r1c (F5): OpenRouter distinguishes explicitly uncapped (limit: null) from unrecognized response shapes', async () => {
  const { createAccountUsage } = await load();
  let payload = { data: { limit: null, effective_budget: null } };
  let active = [{ id: 'or1', name: 'OpenRouter', baseUrl: 'https://openrouter.ai/api', models: ['m1'], secret: 'key' }];
  const usage = createAccountUsage({
    profiles: () => active,
    savedKey: () => 'tok-or',
    log: () => {},
    fetchFn: async () => ({ ok: true, status: 200, json: async () => payload }),
  });
  try {
    usage.read(true);
    await new Promise((resolve) => setTimeout(resolve, 40));
    assert.equal(usage.read(true).openrouter.reason, 'no spending limit set');

    // Missing data object -> unrecognized
    active = [];
    usage.read(true);
    payload = { unexpected: true };
    active = [{ id: 'or1', name: 'OpenRouter', baseUrl: 'https://openrouter.ai/api', models: ['m1'], secret: 'key' }];
    usage.read(true);
    await new Promise((resolve) => setTimeout(resolve, 40));
    assert.equal(usage.read(true).openrouter.reason, "OpenRouter's reply was not understood");

    // Capped key missing limit_remaining -> unrecognized
    active = [];
    usage.read(true);
    payload = { data: { limit: 100 } };
    active = [{ id: 'or1', name: 'OpenRouter', baseUrl: 'https://openrouter.ai/api', models: ['m1'], secret: 'key' }];
    usage.read(true);
    await new Promise((resolve) => setTimeout(resolve, 40));
    assert.equal(usage.read(true).openrouter.reason, "OpenRouter's reply was not understood");
  } finally {
    await usage.close();
  }
});

test('r1c (F7): daemon poll HTTP 429 records lastLimitHit in ledger and surfaces it in /usage/plan', { timeout: 90000 }, async (t) => {
  const api = httpNode.createServer((req, res) => {
    res.setHeader('content-type', 'application/json');
    res.statusCode = 429;
    res.end('{}');
  });
  await new Promise((resolve) => api.listen(0, '127.0.0.1', resolve));
  t.after(() => api.close());
  const base = `http://127.0.0.1:${api.address().port}`;
  const fake = `${root}/test/fake-acp-agent.mjs`;
  const instance = await daemon(t, undefined, false, async () => ({
    args: ['--acp-override', fake],
    env: { P9_OPENROUTER_USAGE_API: base },
  }));
  const call = (route, method = 'GET', body) => http({
    socketPath: instance.credentials.socketPath,
    route,
    method,
    headers: { ...authenticated(instance.credentials), ...(body && { 'content-type': 'application/json', 'x-p9-op': crypto.randomUUID() }) },
    body: body && JSON.stringify(body),
  }).then((r) => ({ status: r.status, body: JSON.parse(r.text) }));

  assert.equal((await call('/profiles', 'POST', { name: 'OpenRouter', baseUrl: 'https://openrouter.ai/api', models: ['z-ai/glm-5.3'], key: 'tok-or-429' })).status, 200);
  let plan;
  for (let i = 0; i < 40; i += 1) {
    plan = (await call('/usage/plan')).body;
    if (plan.providers?.openrouter?.reason === 'http 429' && Number.isFinite(plan.providers?.openrouter?.lastLimitHit)) break;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  assert.equal(plan.providers.openrouter.notReported, true);
  assert.equal(plan.providers.openrouter.reason, 'http 429');
  assert.equal(Number.isFinite(plan.providers.openrouter.lastLimitHit), true, 'poll 429 timestamp persisted to ledger and returned in /usage/plan');
});

test('worker-account: poolOfProfile excludes local/LAN Ollama while accountOfProfile still rolls them into Usage', async () => {
  const { poolOfProfile, accountOfProfile } = await load();
  assert.equal(typeof poolOfProfile, 'function', 'provider-usage exports poolOfProfile');
  const cloud = { id: 'p1', name: 'Ollama Cloud', baseUrl: 'https://ollama.com', models: ['glm'], secret: 'key' };
  const local = { id: 'p2', name: 'Local Ollama', baseUrl: 'http://127.0.0.1:11434', models: ['llama3'], secret: 'key' };
  const localCloud = { id: 'p3', name: 'Local Cloud', baseUrl: 'http://127.0.0.1:11434', models: ['glm:cloud'], secret: 'key' };
  const lan = { id: 'p4', name: 'Office', baseUrl: 'http://192.168.1.50:11434', models: ['llama3'], secret: 'key' };
  const or = { id: 'p5', name: 'OpenRouter', baseUrl: 'https://openrouter.ai/api', models: ['m1'], secret: 'key' };

  assert.equal(poolOfProfile(cloud), 'ollama');
  assert.equal(poolOfProfile(or), 'openrouter');
  assert.equal(poolOfProfile(local), null);
  assert.equal(poolOfProfile(localCloud), null);
  assert.equal(poolOfProfile(lan), null);
  assert.equal(accountOfProfile(local)?.id, 'ollama');
  assert.equal(accountOfProfile(lan)?.id, 'ollama');
});

test('worker-account: isRateLimitError recognizes adapter quota fields, nested codes, and rejects bare 429 text', async () => {
  const { isRateLimitError } = await load();
  assert.equal(typeof isRateLimitError, 'function', 'provider-usage exports isRateLimitError');
  assert.equal(isRateLimitError({ status: 200, code: 'rate_limit_exceeded', message: 'ok' }), true, 'HTTP 200 with rate_limit_exceeded counts as a hit');
  assert.equal(isRateLimitError({ status: 400, code: 'insufficient_quota' }), true, 'known quota code wins over non-429 status');
  assert.equal(isRateLimitError({ code: -32603, message: 'Turn failed', data: { errorKind: 'rate_limit' } }), true, 'Claude adapter errorKind rate_limit counts as a hit');
  assert.equal(isRateLimitError({ code: -32603, message: 'Turn failed', data: { codexErrorInfo: 'usageLimitExceeded' } }), true, 'Codex adapter codexErrorInfo usageLimitExceeded counts as a hit');
  assert.equal(isRateLimitError({ code: -32603, message: 'Request failed', data: { code: 'rate_limit_exceeded' } }), true, 'nested data.code wins over outer RPC code');
  assert.equal(isRateLimitError({ code: -32603, message: 'context limit reached (429 tokens)' }), false, 'bare 429 in message without HTTP status is not a hit');
  assert.equal(isRateLimitError({ status: 400, message: 'context limit reached (429 tokens)' }), false, 'non-429 status without quota code is not a hit');
  assert.equal(isRateLimitError({ status: 429, message: 'Too Many Requests' }), true);
  assert.equal(isRateLimitError(new Error('HTTP 429 Too Many Requests')), true);
  assert.equal(isRateLimitError(new Error('503 service overloaded')), false);
});

test('worker-account: OpenRouter partial effective_budget falls back to top-level limit and reports not understood only when neither yields a reading', async () => {
  const { classifyOpenRouterKey } = await load();
  const fallback = classifyOpenRouterKey({ data: { effective_budget: { limit_usd: 50 }, limit: 100, limit_remaining: 75 } }, NOW);
  assert.equal(fallback.windows?.budget?.usedPercent, 25, 'top-level limit/limit_remaining fallback survives partial effective_budget');
  const bad = classifyOpenRouterKey({ data: { effective_budget: { limit_usd: 50 }, limit: null } }, NOW);
  assert.equal(bad.notReported, true);
  assert.equal(bad.reason, "OpenRouter's reply was not understood");
});

test('worker-account: credential identity, mid-initialize switch, hit-only edited-away pool, keyless stopped chat, and adapter-shaped hits', { timeout: 90000 }, async (t) => {
  let ollamaRequests = 0;
  const ollamaApi = httpNode.createServer((req, res) => {
    ollamaRequests += 1;
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({
      included: {
        session: { remaining_percent: 80, resets_at: new Date(Date.now() + 3600000).toISOString() },
        weekly: { remaining_percent: 90, resets_at: new Date(Date.now() + 86400000).toISOString() },
      },
    }));
  });
  const openRouterApi = httpNode.createServer((req, res) => {
    res.setHeader('content-type', 'application/json');
    const auth = req.headers.authorization;
    const rem = auth === 'Bearer tok-or-2' ? 10 : 80;
    res.end(JSON.stringify({ data: { limit: 100, limit_remaining: rem, limit_reset: 'weekly' } }));
  });
  await new Promise((resolve) => ollamaApi.listen(0, '127.0.0.1', resolve));
  await new Promise((resolve) => openRouterApi.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => ollamaApi.close(resolve)));
  t.after(() => new Promise((resolve) => openRouterApi.close(resolve)));

  const fake = `${root}/test/fake-acp-agent.mjs`;
  const instance = await daemon(t, undefined, false, async () => ({
    args: ['--acp-override', fake],
    env: {
      P9_OLLAMA_USAGE_API: `http://127.0.0.1:${ollamaApi.address().port}`,
      P9_OPENROUTER_USAGE_API: `http://127.0.0.1:${openRouterApi.address().port}`,
    },
  }));
  const call = (route, method = 'GET', body) => http({
    socketPath: instance.credentials.socketPath,
    route,
    method,
    headers: { ...authenticated(instance.credentials), ...(body && { 'content-type': 'application/json', 'x-p9-op': crypto.randomUUID() }) },
    body: body && JSON.stringify(body),
  }).then((r) => ({ status: r.status, body: JSON.parse(r.text) }));
  const waitRunning = async (chatId) => {
    for (let i = 0; i < 60; i += 1) {
      const conv = (await call('/chat')).body.conversations.find((c) => c.id === chatId);
      if (conv?.state === 'running') return;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  };
  const sha = (k) => createHash('sha256').update(k).digest('hex');

  const proj = (await call('/projects', 'POST', { name: 'Usage Test', work: { kind: 'new', parent: '', name: 'usage-test' } })).body.project;
  assert.ok(proj?.id);
  const profA = (await call('/profiles', 'POST', { name: 'Switched', baseUrl: 'https://openrouter.ai/api', models: ['m1'], key: 'tok-or-1' })).body.profile;
  const profOr2 = (await call('/profiles', 'POST', { name: 'OpenRouter Two', baseUrl: 'https://openrouter.ai/api', models: ['m1'], key: 'tok-or-2' })).body.profile;
  const profKeyless = (await call('/profiles', 'POST', { name: 'OpenRouter Keyless', baseUrl: 'https://openrouter.ai/api', models: ['m1'] })).body.profile;
  const profLocal = (await call('/profiles', 'POST', { name: 'Local Ollama', baseUrl: 'http://127.0.0.1:11434', models: ['llama3'], key: 'tok-local' })).body.profile;
  assert.ok(profA && profOr2 && profKeyless && profLocal);

  // Enable fake adapter credential log and pause mid-initialize on profA.
  const profileLog = path.join(instance.workspace, 'profile.log');
  const holdFile = path.join(instance.workspace, 'hold-init');
  const inInitFile = path.join(instance.workspace, 'in-init');
  await writeFile(profileLog, '');
  await writeFile(holdFile, '1');
  t.after(() => unlink(holdFile).catch(() => {}));

  const chatA = (await call('/chat', 'POST', { provider: 'claude', profile: profA.id, model: 'm1', project: proj.id })).body.conversation;
  const promptDone = call(`/chat/${chatA}/prompt`, 'POST', { text: 'hello' });
  for (let i = 0; i < 80 && !existsSync(inInitFile); i += 1) await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(existsSync(inInitFile), true, 'fake adapter paused inside initialize');

  // Switch profA to Ollama Cloud (the only Ollama Cloud profile) while adapter is mid-initialize, then release.
  assert.equal((await call('/profiles', 'POST', { id: profA.id, name: 'Switched', baseUrl: 'https://ollama.com', models: ['m1'], key: 'tok-ol-actual' })).status, 200);
  await unlink(holdFile);
  assert.equal((await promptDone).status, 202);
  await waitRunning(chatA);

  // Start a worker on the second OpenRouter key (tok-or-2) and a local Ollama worker.
  const chatOr2 = (await call('/chat', 'POST', { provider: 'claude', profile: profOr2.id, model: 'm1', project: proj.id })).body.conversation;
  assert.equal((await call(`/chat/${chatOr2}/prompt`, 'POST', { text: 'hello' })).status, 202);
  await waitRunning(chatOr2);
  const chatLocal = (await call('/chat', 'POST', { provider: 'claude', profile: profLocal.id, model: 'llama3', project: proj.id })).body.conversation;
  assert.equal((await call(`/chat/${chatLocal}/prompt`, 'POST', { text: 'hello' })).status, 202);
  await waitRunning(chatLocal);
  // Unstarted chat on keyless cloud profile.
  const chatKeyless = (await call('/chat', 'POST', { provider: 'claude', profile: profKeyless.id, model: 'm1', project: proj.id })).body.conversation;

  // Verify launch credentials from the fake adapter's own profile.log.
  const launched = readFileSync(profileLog, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l));
  assert.equal(launched[0]?.baseUrl, 'https://ollama.com', 'chatA adapter received switched Ollama base URL');
  assert.equal(launched[0]?.keyHash, sha('tok-ol-actual'), 'chatA adapter received switched Ollama key');
  assert.equal(launched[1]?.keyHash, sha('tok-or-2'), 'chatOr2 adapter received second OpenRouter key');

  // Edit profA back to OpenRouter (key tok-or-1) so no Ollama Cloud profile remains, while chatA still runs on Ollama.
  assert.equal((await call('/profiles', 'POST', { id: profA.id, name: 'Switched', baseUrl: 'https://openrouter.ai/api', models: ['m1'], key: 'tok-or-1' })).status, 200);

  // Connect MCP from a sibling chat in the same project to call list_chats.
  const mcpChat = (await call('/chat', 'POST', { provider: 'claude', project: proj.id })).body.conversation;
  let after = (await call('/chat/events?after=0&wait=0')).body.cursor, hit;
  await call(`/chat/${mcpChat}/prompt`, 'POST', { text: 'mcp' });
  for (let i = 0; i < 40 && !hit; i += 1) {
    const body = (await call(`/chat/events?after=${after}&wait=2000`)).body;
    after = body.cursor;
    hit = body.events.find((e) => e.conversation === mcpChat && e.data?.content?.text?.startsWith('mcp:'));
  }
  const [entry] = JSON.parse(hit.data.content.text.slice(4));
  const client = new Client({ name: 'p9-worker-account-test', version: '1' });
  await client.connect(new StdioClientTransport({ command: entry.command, args: entry.args, env: Object.fromEntries(entry.env.map(({ name, value }) => [name, value])) }));
  t.after(() => client.close());

  const listChats = async () => JSON.parse((await client.callTool({ name: 'list_chats', arguments: {} })).content[0].text).chats;
  const chats1 = await listChats();
  assert.equal(chats1.find((c) => c.id === chatA)?.plan, 'ollama', 'chatA still names ollama after its profile was edited away');
  assert.equal(chats1.find((c) => c.id === chatOr2)?.plan, null, 'second OpenRouter key does not match polled OpenRouter key');
  assert.equal(chats1.find((c) => c.id === chatLocal)?.plan, null, 'local Ollama worker gets plan null');
  assert.equal(chats1.find((c) => c.id === chatKeyless)?.plan, null, 'stopped chat on keyless cloud profile gets plan null');

  // Give profKeyless the same key as the polled OpenRouter profile and confirm stopped chat picks up the plan.
  assert.equal((await call('/profiles', 'POST', { id: profKeyless.id, name: 'OpenRouter Keyless', baseUrl: 'https://openrouter.ai/api', models: ['m1'], key: 'tok-or-1' })).status, 200);
  assert.equal((await listChats()).find((c) => c.id === chatKeyless)?.plan, 'openrouter', 'keyed stopped chat matching polled key reports pool');
  // A key from a command is unknown until launch: with no saved OpenRouter key at all, the stopped chat still claims no plan.
  const orProfile = (id, name, secret) => call('/profiles', 'POST', { id, name, baseUrl: 'https://openrouter.ai/api', models: ['m1'], ...secret });
  assert.equal((await orProfile(profA.id, 'Switched', { command: 'echo tok-or-1' })).status, 200);
  assert.equal((await orProfile(profOr2.id, 'OpenRouter Two', { command: 'echo tok-or-2' })).status, 200);
  assert.equal((await orProfile(profKeyless.id, 'OpenRouter Keyless', { command: 'echo tok-or-1' })).status, 200);
  assert.equal((await listChats()).find((c) => c.id === chatKeyless)?.plan, null, 'stopped chat on a command profile gets plan null');
  assert.equal((await orProfile(profA.id, 'Switched', { key: 'tok-or-1' })).status, 200);
  assert.equal((await orProfile(profOr2.id, 'OpenRouter Two', { key: 'tok-or-2' })).status, 200);
  assert.equal((await orProfile(profKeyless.id, 'OpenRouter Keyless', { key: 'tok-or-1' })).status, 200);

  // Prime /usage/plan with non-429 loopback fixtures and verify no hits exist yet, and no Ollama poll runs after edit-away.
  let planBefore;
  for (let i = 0; i < 30; i += 1) {
    planBefore = (await call('/usage/plan')).body;
    if (planBefore.providers?.openrouter?.sevenDay?.usedPercent === 20) break;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  const ollamaCountBefore = ollamaRequests;
  assert.equal(planBefore.providers?.openrouter?.sevenDay?.usedPercent, 20, 'OpenRouter row polls first key (20% used)');
  assert.equal(planBefore.providers?.openrouter?.lastLimitHit ?? null, null, 'no OpenRouter hit before prompt');
  assert.equal(planBefore.providers?.ollama?.lastLimitHit ?? null, null, 'no Ollama hit before prompt');

  // Non-quota error with bare 429 in text must leave ollama lastLimitHit null.
  const errAt = (await call('/chat/events?after=0&wait=0')).body.cursor;
  const failed = async (chat, from) => {
    for (let i = 0, at = from; i < 40; i += 1) {
      const body = (await call(`/chat/events?after=${at}&wait=2000`)).body;
      at = body.cursor;
      if (body.events.some((e) => e.conversation === chat && e.type === 'error')) return;
    }
    assert.fail('the prompt never ended in an error');
  };
  assert.equal((await call(`/chat/${chatA}/prompt`, 'POST', { text: 'context-429' })).status, 202);
  await failed(chatA, errAt);
  assert.equal((await call('/usage/plan')).body.providers?.ollama?.lastLimitHit ?? null, null, 'bare 429 message does not record a limit hit');

  // Second OpenRouter key hits Claude-shaped rate_limit: must NOT attach to the polled OpenRouter row (tok-or-1).
  const or2At = (await call('/chat/events?after=0&wait=0')).body.cursor;
  assert.equal((await call(`/chat/${chatOr2}/prompt`, 'POST', { text: 'rate-limit' })).status, 202);
  await failed(chatOr2, or2At);
  const planAfterOr2 = (await call('/usage/plan')).body;
  assert.equal(planAfterOr2.providers?.openrouter?.lastLimitHit ?? null, null, 'second OpenRouter key hit never attaches to polled first-key row');
  assert.equal(planAfterOr2.providers?.openrouter?.sevenDay?.usedPercent, 20, 'polled OpenRouter row stays on first key balance');

  // Drop the local Ollama profile so no Ollama profile is left at all: only the live session keeps the row.
  assert.equal((await call(`/profiles/${profLocal.id}`, 'DELETE')).status, 200);
  // chatA (live Ollama session whose profile was edited away) hits Claude-shaped rate_limit: hit-only row stays visible without polling Ollama.
  assert.equal((await call(`/chat/${chatA}/prompt`, 'POST', { text: 'rate-limit' })).status, 202);
  let planAfterA;
  for (let i = 0; i < 40; i += 1) {
    planAfterA = (await call('/usage/plan')).body;
    if (Number.isFinite(planAfterA.providers?.ollama?.lastLimitHit)) break;
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  assert.equal(Number.isFinite(planAfterA.providers?.ollama?.lastLimitHit), true, 'edited-away live Ollama session keeps hit-only row with lastLimitHit');
  assert.equal(planAfterA.providers?.ollama?.notReported, true, 'edited-away pool row is hit-only (notReported)');
  assert.equal(ollamaRequests, ollamaCountBefore, 'no Ollama poll started after its profile was edited away');
  assert.equal(planAfterA.providers?.openrouter?.lastLimitHit ?? null, null, 'OpenRouter does not receive chatA limit hit');

  // Verify Codex-shaped and nested-code errors also advance lastLimitHit through the ACP prompt path.
  const firstHit = planAfterA.providers.ollama.lastLimitHit;
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal((await call(`/chat/${chatA}/prompt`, 'POST', { text: 'rate-limit-codex' })).status, 202);
  let planCodex;
  for (let i = 0; i < 40; i += 1) {
    planCodex = (await call('/usage/plan')).body;
    if ((planCodex.providers?.ollama?.lastLimitHit ?? 0) > firstHit) break;
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  assert.ok((planCodex.providers?.ollama?.lastLimitHit ?? 0) > firstHit, 'Codex usageLimitExceeded advances lastLimitHit through ACP');

  const secondHit = planCodex.providers.ollama.lastLimitHit;
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal((await call(`/chat/${chatA}/prompt`, 'POST', { text: 'rate-limit-nested' })).status, 202);
  let planNested;
  for (let i = 0; i < 40; i += 1) {
    planNested = (await call('/usage/plan')).body;
    if ((planNested.providers?.ollama?.lastLimitHit ?? 0) > secondHit) break;
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  assert.ok((planNested.providers?.ollama?.lastLimitHit ?? 0) > secondHit, 'nested data.code rate_limit_exceeded advances lastLimitHit through ACP');

  // A key change hides the old key's reading at once: the row never shows the first key's 20% for the new key.
  for (const id of [profA.id, profKeyless.id]) assert.equal((await call('/profiles', 'POST', { id, name: 'Moved', baseUrl: 'https://openrouter.ai/api', models: ['m1'], key: 'tok-or-2' })).status, 200);
  assert.notEqual((await call('/usage/plan')).body.providers?.openrouter?.sevenDay?.usedPercent, 20, 'the first key reading is not shown for the new key');
});
