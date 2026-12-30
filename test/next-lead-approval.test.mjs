// /next: a worker's approval its lead left to the user opens with the lead's sentence, the request behind Show the request,
// in the lead's chat and the worker's, wide and narrow; and the worker's chat says who answered and why.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDist, A, T0, ev, HISTORY, LIST } from './next-live-shared.mjs';

const W = '44444444-4444-4444-8444-444444444444';
const COMMAND = 'sudo systemctl restart example.service', SENTENCE = 'Restarts the example service as root; anyone using it is cut off for a few seconds.';
const card = { request: 'r7', toolCall: { title: COMMAND }, why: 'Load the new settings', options: [{ optionId: 'allow', name: 'Yes', kind: 'allow_once' }, { optionId: 'reject', name: 'No', kind: 'reject_once' }] };

test('/next: an approval left to the user opens with the lead\'s sentence, and the worker\'s chat says who answered', { timeout: 90000 }, async (t) => {
  const { server, browser } = await openDist(t);
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  const list = [...LIST, { id: W, provider: 'claude', title: 'Example worker', folder: '/w', project: 'p1', created: T0, used: T0, state: 'turn', waiting: true, parent: A }];
  const history = [...HISTORY, ev(9, W, 'user', { text: 'Load the new settings' }), ev(10, W, 'approval', card), ev(11, W, 'approval', { ...card, said: { by: 'Lead', text: SENTENCE, missing: true } })];
  await page.addInitScript(({ list, history }) => {
    let queue = [], wake = null;
    window.push = (...e) => { queue.push(...e); history.push(...e); wake?.(); };
    window.p9 = { chat: async (action, body) => {
      if (action === 'list') return { status: 200, body: { conversations: list, lists: {} } };
      if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: 'Example Project', folder: '/w' }] } };
      if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: 11 } };
      if (action === 'events' && body.only) return { status: 200, body: { events: history.filter(e => body.only.includes(e.conversation)), cursor: 11 } };
      if (action === 'events') {
        if (!queue.length) await new Promise(r => { wake = r; });
        const events = queue.splice(0);
        return { status: 200, body: { events, cursor: Math.max(body.after, ...events.map(e => e.cursor)) } };
      }
      return new Promise(() => {});
    } };
  }, { list, history });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  const ask = page.locator('[data-msg$=":ask:r7"]'), command = ask.locator('[data-ask-command]');
  await ask.waitFor({ timeout: 15000 });
  const shot = async (name) => { await page.waitForTimeout(500); if (!process.env.GITHUB_ACTIONS) console.log(`P9_SHOT ${name} ` + (await page.screenshot()).toString('base64')); };
  assert.equal(await ask.count(), 1, 'the two events are one card');
  assert.equal(await ask.locator('[data-slot="ask-card"] p.whitespace-pre-wrap').first().innerText(), SENTENCE);
  assert.ok(await ask.getByText('P9 was not given all of what this would do.').isVisible());
  assert.match(await command.innerText(), /In the words of “Lead”\. Show the request, as much as P9 kept/);
  assert.equal(await command.locator('pre').isVisible(), false);
  await ask.scrollIntoViewIfNeeded();
  await shot('left-to-the-user');
  await command.locator('summary').click();
  assert.equal(await command.locator('pre').innerText(), COMMAND + '\n\nLoad the new settings');
  await ask.scrollIntoViewIfNeeded();
  await shot('left-to-the-user-command');
  await page.setViewportSize({ width: 390, height: 844 });
  await ask.scrollIntoViewIfNeeded();
  assert.ok(await ask.evaluate((el) => el.scrollWidth <= el.clientWidth), 'the card is wider than the phone');
  await shot('left-to-the-user-phone');
  await page.setViewportSize({ width: 1440, height: 900 });
  // The worker's own chat, after a lead's yes.
  await page.locator('[data-slot="sidebar-thread"]', { hasText: 'Example worker' }).first().click();
  await ask.waitFor();
  await page.evaluate((e) => window.push(e), ev(12, W, 'answered', { request: 'r7', from: A, by: 'Lead', why: 'only its own scratch file', yes: true, answer: { outcome: { outcome: 'selected', optionId: 'allow' } } }));
  await page.getByText('Lead allowed this once: only its own scratch file').waitFor({ timeout: 5000 });
  assert.equal(await ask.count(), 0);
  await shot('who-answered');
  assert.deepEqual(errors, []);
});
