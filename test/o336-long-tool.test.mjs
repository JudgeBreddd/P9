// A long tool call reads in full on the desktop. The fake agent runs a 300-character command with 20,000 characters of
// output: the opened row shows the whole command and the output's first and last lines, the cut said between them. A call
// whose update is over the daemon's 64 KB keeps its input in the ledger. Real daemon, fake v1 agent, the desktop window.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { _electron } from '@playwright/test';
import { daemon, http, authenticated, root } from './helpers.mjs';

const fake = path.join(root, 'test/fake-acp-agent.mjs');
const call = (instance, route, method = 'GET', body) => http({ socketPath: path.join(instance.state, 'daemon.sock'), route, method,
  headers: { ...authenticated(instance.credentials), ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
  body: body === undefined ? undefined : JSON.stringify(body) }).then((result) => JSON.parse(result.text));
const until = async (check, what, ms = 15000) => {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise((resolve) => setTimeout(resolve, 200))) if (await check()) return;
  assert.fail('timed out: ' + what);
};

test('O336 desktop: a long call shows its whole command and its output\'s first and last lines, the cut said', { timeout: 120000 }, async (t) => {
  const instance = await daemon(t, undefined, false, async () => ({ args: ['--acp-override', fake] }));
  const id = (await call(instance, '/chat', 'POST', { provider: 'claude' })).conversation;
  await call(instance, '/chat/' + id + '/prompt', 'POST', { text: 'long call' });
  let events = [];
  await until(async () => (events = (await call(instance, '/chat/events?after=0&only=' + id)).events).some((e) => e.type === 'turn-end'), 'the turn ends');
  const huge = events.find((e) => e.data?.toolCallId === 'huge');
  assert.ok(huge.data.truncated > 64 * 1024, 'the oversized update was cut');
  assert.deepEqual([huge.data.rawInput, huge.data.rawOutput], [{ command: 'cat big.log' }, undefined], 'its input is kept, its raw output dropped');

  const command = ('grep -rn "needle" ' + 'src/'.repeat(80)).slice(0, 300) + ' # end';
  const profile = path.join(await mkdtemp(path.join(os.tmpdir(), 'p9-o336-')), 'profile');
  const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE;
  const app = await _electron.launch({ args: [path.join(root, 'apps/desktop/start.cjs'), '--state', instance.state, '--user-data-dir=' + profile], env, chromiumSandbox: true, timeout: 20000 });
  const proc = app.process();
  t.after(async () => { await Promise.race([app.close(), new Promise((resolve) => setTimeout(resolve, 15000))]); proc.kill(); });
  const page = await app.firstWindow();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.locator('#navList .row[data-chat="' + id + '"]').waitFor({ timeout: 20000 });
  await page.locator('#nav .row[data-chat="' + id + '"]').click();
  const pane = page.locator('.pane[data-id="' + id + '"]');
  const row = pane.locator('details.tool', { has: page.locator('pre[data-input]') }).first();
  await row.waitFor({ timeout: 15000 });
  await row.locator('summary').click();
  assert.equal(await row.locator('pre[data-input]').textContent(), command, 'the whole command');
  assert.ok(await row.locator('pre[data-input]').evaluate((el) => el.scrollWidth <= el.clientWidth), 'a long word wraps, no sideways scroll');
  const output = await row.locator('pre:not([data-input])').textContent();
  assert.ok(output.startsWith('line 000 '), 'the first line');
  assert.ok(output.endsWith('line 399 ' + 'x'.repeat(40)), 'the last line');
  assert.match(output, /\n… 13,999 characters cut …\n/, 'the cut, said');
  // The huge call's row has its input too (cat big.log is not its title).
  assert.equal(await pane.locator('details.tool pre[data-input]', { hasText: 'cat big.log' }).count(), 1);
  await row.evaluate((e) => e.scrollIntoView({ block: 'start' }));
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT o336-desktop ' + (await page.screenshot({ type: 'png' })).toString('base64'));
  assert.deepEqual(errors, []);
});
