// A window froze for 8 h (2 h 46 min of CPU) with a question open and an agent working with no turn open: /next's main-thread
// time idle, with a question open, while a 2,100-event turn streams, and at that length. Real Electron on /next, the real daemon
// and the fake agent.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { _electron } from '@playwright/test';
import { daemon, http, authenticated, root } from './helpers.mjs';

const fake = path.join(root, 'test/fake-acp-agent.mjs');
const call = (instance, route, method = 'GET', body) => http({ socketPath: path.join(instance.state, 'daemon.sock'), route, method,
  headers: { ...authenticated(instance.credentials), ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
  body: body === undefined ? undefined : JSON.stringify(body) }).then((result) => JSON.parse(result.text));
const events = async (instance, id) => {
  const all = [];
  for (let after = 0, page; (page = await call(instance, '/chat/events?after=' + after + '&only=' + id)).events.length; after = page.cursor) all.push(...page.events);
  return all;
};
const until = async (check, what, ms = 15000) => {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise((resolve) => setTimeout(resolve, 200))) if (await check()) return;
  assert.fail('timed out: ' + what);
};

// Renderer main-thread time from Chromium's own counters (seconds), and a CPU profile's top self-time functions.
async function measure(page, ms, work = async () => page.waitForTimeout(ms)) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Performance.enable'); await cdp.send('Profiler.enable'); await cdp.send('Profiler.setSamplingInterval', { interval: 500 });
  const metrics = async () => Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map((m) => [m.name, m.value]));
  const a = await metrics(), start = Date.now();
  await cdp.send('Profiler.start'); await work(); const { profile } = await cdp.send('Profiler.stop');
  const b = await metrics(), wall = (Date.now() - start) / 1000;
  await cdp.detach();
  const self = new Map(), dt = (profile.endTime - profile.startTime) / 1000 / profile.samples.length;
  const byId = new Map(profile.nodes.map((n) => [n.id, n]));
  for (const sample of profile.samples) { const f = byId.get(sample).callFrame, key = (f.functionName || '(anonymous)') + ' ' + path.basename(f.url || '') + ':' + (f.lineNumber + 1); self.set(key, (self.get(key) || 0) + dt); }
  const top = [...self].filter(([k]) => !k.startsWith('(idle)') && !k.startsWith('(program)')).sort((x, y) => y[1] - x[1]).slice(0, 8).map(([k, v]) => k + ' ' + Math.round(v) + ' ms');
  const d = (k) => +(b[k] - a[k]).toFixed(3);
  return { wall: +wall.toFixed(2), task: d('TaskDuration'), script: d('ScriptDuration'), layout: d('LayoutDuration'), style: d('RecalcStyleDuration'), busy: Math.round(100 * d('TaskDuration') / wall) + '%', top };
}

test('/next profile: main-thread time idle, with a question open, while a 2,100-event turn streams, and at that length with a question open and unprompted work', { timeout: 300000 }, async (t) => {
  const instance = await daemon(t, undefined, false, async () => ({ args: ['--acp-override', fake] }));
  const id = (await call(instance, '/chat', 'POST', { provider: 'claude' })).conversation;
  await call(instance, '/chat/' + id + '/prompt', 'POST', { text: 'hello' });
  const ends = async () => (await events(instance, id)).filter((e) => e.type === 'turn-end').length;
  await until(async () => await ends() === 1, 'hello answered');
  const scratch = await mkdtemp(path.join(os.tmpdir(), 'p9-profile-')), profile = path.join(scratch, 'profile');
  const env = { ...process.env, P9_NEXT: '1' }; delete env.ELECTRON_RUN_AS_NODE;
  const app = await _electron.launch({ args: [path.join(root, 'apps/desktop/start.cjs'), '--state', instance.state, '--user-data-dir=' + profile], env, chromiumSandbox: true, timeout: 20000 });
  const proc = app.process();
  t.after(async () => { await Promise.race([app.close(), new Promise((resolve) => setTimeout(resolve, 15000))]); proc.kill(); });
  t.after(() => rm(scratch, { recursive: true, force: true })); // after the app is closed: hooks run in the order added
  const page = await app.firstWindow();
  // /next opens the newest chat by itself: this one, the only one.
  await page.getByText('hello', { exact: true }).first().waitFor({ timeout: 30000 });
  assert.equal(page.url(), 'p9://app/next/index.html');
  const box = page.getByRole('textbox', { name: 'Message composer' }), card = page.locator('[data-slot="question-form"]');
  const send = async (text) => { await box.click(); await page.keyboard.type(text); await page.keyboard.press('Enter'); };
  const ask = async () => { await send('ask-later'); await card.waitFor({ timeout: 15000 }); };
  const decline = async () => { await card.getByRole('button', { name: 'Decline' }).click(); await card.waitFor({ state: 'detached', timeout: 15000 }); };
  const out = {};
  out.idle = await measure(page, 10000);
  await ask();
  out.pendingQuestion = await measure(page, 10000);
  await decline();
  await until(async () => await ends() === 2, 'declined');
  out.stream = await measure(page, 0, async () => { await send('stream 700'); await until(async () => await ends() === 3, 'stream turn ended', 120000); });
  out.events = (await events(instance, id)).length;
  assert.ok(out.events > 2000, 'the chat is over 2,000 events long: ' + out.events);
  out.after = await measure(page, 10000);
  out.oneTurnAtLength = await measure(page, 0, async () => { await send('one more'); await until(async () => await ends() === 4, 'one more ended'); });
  // The freeze's two states, at this length: a question open, then work with no turn open.
  await ask();
  out.pendingAtLength = await measure(page, 10000);
  await decline();
  await until(async () => await ends() === 5, 'declined at length');
  await send('background quiet');
  await until(async () => await ends() === 6, 'unprompted work started');
  out.unpromptedAtLength = await measure(page, 10000);
  console.log('PROFILE ' + JSON.stringify(out, null, 1));
  if (process.env.P9_EVIDENCE) { await mkdir(process.env.P9_EVIDENCE, { recursive: true }); await writeFile(path.join(process.env.P9_EVIDENCE, 'next-profile.json'), JSON.stringify(out, null, 1)); }
  // The old window's limits (twice its worst, still under the 35% the frozen renderer used), carried over to /next; the
  // unprompted limit is new. /next measured well under each in the dev space (unprompted work at length: 0.84 s).
  // ponytail: GitHub's runners have no GPU and their raster time swings 0.74 to 4.4 s on the same code, so the time limits
  // hold only in the dev space (one machine, run before every merge); CI still runs the flow and logs PROFILE.
  if (process.env.GITHUB_ACTIONS) return;
  assert.ok(out.pendingQuestion.task < 2, 'a pending question costs under 20% of the main thread: ' + out.pendingQuestion.task + ' s');
  assert.ok(out.pendingAtLength.task < 3, 'a pending question in a 2,100-event chat costs under 30%: ' + out.pendingAtLength.task + ' s');
  assert.ok(out.after.task < 1, 'an idle 2,100-event chat costs under 10%: ' + out.after.task + ' s');
  assert.ok(out.unpromptedAtLength.task < 3, 'unprompted work in a 2,100-event chat costs under 30%: ' + out.unpromptedAtLength.task + ' s');
});
