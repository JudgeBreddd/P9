// The plan meters' figures (v0.1.5 part 2, chunk H), on the real daemon and the fake agent, once per agent: Claude's 5 h
// and 7 d follow its rateLimit events and Codex's follow its session log, read fresh by GET /usage/plan with no wait for
// the minute poll. How /next draws them: next-live:46 and phone-c23:19.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { daemon, http, authenticated, root } from './helpers.mjs';

const fake = path.join(root, 'test/fake-acp-agent.mjs');
const call = (instance, route, method = 'GET', body) => http({ socketPath: path.join(instance.state, 'daemon.sock'), route, method,
  headers: { ...authenticated(instance.credentials), ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
  body: body === undefined ? undefined : JSON.stringify(body) }).then((result) => ({ status: result.status, ...JSON.parse(result.text) }));
const until = async (check, what, ms = 20000) => {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise((resolve) => setTimeout(resolve, 200))) if (await check()) return;
  assert.fail('timed out: ' + what);
};
// Codex's figure is read from its session log: a rollout whose newest rate_limits event says n% on both windows.
const rollout = (instance, n) => writeFile(path.join(instance.directory, '.codex', 'sessions', '2026', '10', '24', 'rollout-meters.jsonl'),
  JSON.stringify({ timestamp: new Date().toISOString(), payload: { rate_limits: {
    primary: { used_percent: n, window_minutes: 300, resets_at: Date.now() / 1000 + 3 * 3600 },
    secondary: { used_percent: n, window_minutes: 10080, resets_at: Date.now() / 1000 + 72 * 3600 } } } }) + '\n');


for (const provider of ['claude', 'codex']) {
  test('MR2 ' + provider + ': GET /usage/plan follows the agent\'s new figures without waiting a minute', { timeout: 90000 }, async (t) => {
    const instance = await daemon(t, undefined, false, async () => ({ args: ['--acp-override', fake] }));
    await mkdir(path.join(instance.directory, '.codex', 'sessions', '2026', '10', '24'), { recursive: true });
    await rollout(instance, 74);
    // A signed-in Codex: without its auth.json, Usage (P8) names Codex signed out and drops its figures.
    await writeFile(path.join(instance.directory, '.codex', 'auth.json'), '{}');
    const id = (await call(instance, '/chat', 'POST', { provider })).conversation;
    const plan = async () => { const row = (await call(instance, '/usage/plan')).providers[provider]; return [row?.fiveHour?.usedPercent, row?.sevenDay?.usedPercent]; };
    // Codex: the rollout already says 74%. Claude has no reading until the agent reports one, a second after its turn.
    await call(instance, '/chat/' + id + '/prompt', 'POST', { text: 'limits 74' });
    await until(async () => JSON.stringify(await plan()) === '[74,74]', provider + ' plan at 74% (' + JSON.stringify(await plan()) + ')');
    if (provider === 'codex') await rollout(instance, 76);
    const sent = Date.now();
    await call(instance, '/chat/' + id + '/prompt', 'POST', { text: 'limits 76' });
    await until(async () => JSON.stringify(await plan()) === '[76,76]', provider + ' plan at 76% (' + JSON.stringify(await plan()) + ')', 15000);
    assert.ok(Date.now() - sent < 15000, 'the new figure came before the minute poll');
    console.log('PASS MR2 ' + provider + ': /usage/plan read 74% then 76% in ' + (Date.now() - sent) + ' ms');
  });
}
