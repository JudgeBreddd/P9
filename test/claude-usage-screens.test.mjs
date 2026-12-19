// Live Claude usage (threat model row 42) on /next, the one Usage page of desktop and phone: the daemon's poll (a stand-in
// SDK at 37% / 63%) reaches the desktop's page through the bridge and the phone's through /usage, with no chat turn
// reporting limits. Elsewhere: a hidden window reads no usage (next-live's live card test); the provider profile line, the
// Tokens counted line and an answer replacing the last (next-live-2's Usage page test).
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { _electron } from '@playwright/test';
import { daemon, remoteDaemon, root, versionSeen } from './helpers.mjs';
import { phoneNext } from './phone-c16-helpers.mjs';

const fake = path.join(root, 'test/fake-acp-agent.mjs'), sdk = path.join(root, 'test/fake-claude-sdk.mjs');
const args = ['--acp-override', fake, '--usage-sdk', sdk];
const shot = async (locator, name) => { if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT ' + name + ' ' + (await locator.screenshot({ type: 'png' })).toString('base64')); };
const until = async (check, what, ms) => {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise((resolve) => setTimeout(resolve, 500))) if (await check()) return;
  assert.fail('timed out: ' + what);
};
const fresh = (text) => text.includes('37%') && text.includes('63%');
// O191 (phone read): one provider profile chat as /usage reports it (test/server.test.mjs), and the line drawn for it.
const FAR = { id: 'p1', name: 'Far <b>Cloud</b>', inputTokens: 1000, outputTokens: 500, cachedTokens: 200, costUsd: 47.42, turns: 1 };
const PROFILE_LINE = 'Far <b>Cloud</b> (profile): 1,000 input · 500 output tokens · 1 turn · $47.42 estimated at Claude prices, not billed by Claude';

test('live Claude usage: the desktop\'s Usage page shows the polled figures', { timeout: 180000 }, async (t) => {
  const instance = await daemon(t, undefined, false, async () => ({ args }));
  const profile = path.join(await mkdtemp(path.join(os.tmpdir(), 'p9-live-usage-')), 'profile');
  await mkdir(profile); await versionSeen(profile);
  const env = { ...process.env, P9_NEXT: '1' }; delete env.ELECTRON_RUN_AS_NODE;
  const app = await _electron.launch({ args: [path.join(root, 'apps/desktop/start.cjs'), '--state', instance.state, '--user-data-dir=' + profile], env, chromiumSandbox: true, timeout: 20000 });
  const proc = app.process();
  t.after(async () => { await Promise.race([app.close(), new Promise((resolve) => setTimeout(resolve, 15000))]); proc.kill(); });
  const page = await app.firstWindow();
  await page.locator('[data-slot="focus-switcher"]').waitFor({ timeout: 30000 });
  // The page reads /usage when opened (which starts the daemon's poll) and every 20 s: the figures arrive within ~60 s.
  await page.locator('[data-slot="sidebar-footer"]').getByRole('button', { name: 'Usage', exact: true }).click();
  const usage = page.locator('[data-page="usage"]');
  await until(async () => fresh(await usage.locator('article[data-agent="claude"]').innerText().catch(() => '')), 'desktop Usage at 37% / 63%', 90000);
  await shot(usage, 'live-usage-desktop');
});

test('live Claude usage: the phone\'s Usage page shows the polled figures, and a provider profile\'s line apart from the totals', { timeout: 150000 }, async (t) => {
  const server = await remoteDaemon(t, { args });
  const { page } = await phoneNext(t, server);
  await page.locator('[data-slot="phone-nav"]').getByRole('button', { name: 'Usage', exact: true }).click();
  const usage = page.locator('[data-page="usage"]');
  await until(async () => fresh(await usage.locator('article[data-agent="claude"]').innerText().catch(() => '')), 'phone Usage at 37% / 63%', 60000);
  await shot(page, 'live-usage-phone');
  // The phone's own read (/usage, not the bridge) carries the profile line, also with no Claude records.
  const body = { state: 'unavailable', samples: 0, discarded: 0, updatedAt: null, totals: { inputTokens: 0, outputTokens: 0, cachedTokens: 0, costUsd: 0 }, contexts: [], profiles: [FAR] };
  await page.route(/\/usage$/, (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) }));
  await usage.getByRole('button', { name: 'Refresh', exact: true }).click();
  await usage.getByText(/No chat token records yet/).waitFor({ timeout: 15000 });
  assert.equal(await usage.locator('[data-profile]').innerText(), PROFILE_LINE);
  await shot(page, 'o191-phone-profile-only');
});
