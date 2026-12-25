// The row under a chat a usage limit stopped, on /next: its words, its buttons, the sidebar's clock and the Settings switch.
import test from 'node:test';
import assert from 'node:assert/strict';
import { clock, left, limitWords } from '../apps/web/src/next/limit-words.mjs';
import { apply } from '../apps/web/src/next/live-store.mjs';
import { HISTORY, LIST, openDist } from './next-live-shared.mjs';

const MIN = 60_000, HOUR = 60 * MIN;
const view = (more) => ({ provider: 'claude', window: 'five_hour', resetsAt: null, busy: false, waiting: false, at: null, off: null, ...more });

test('what the row says and offers', () => {
  const now = new Date(2027, 0, 13, 13, 40).getTime(), say = (more) => { const w = limitWords(view(more), 'Claude', now); return [w.before + (w.time ?? '') + (w.after ?? ''), w.acts]; };
  const at = now + 2 * HOUR + 31 * MIN, both = ['now', 'cancel'];
  assert.deepEqual(say({ waiting: true, resetsAt: at - 2 * MIN, at }), [`Resumes at ${clock(at, now)}, when your Claude 5-hour limit resets (in 2 h 31 m)`, both]);
  const day = now + 44 * HOUR;
  assert.match(clock(day, now), /^\w+ /, 'another day is named');
  assert.deepEqual(say({ waiting: true, window: 'seven_day', resetsAt: day, at: day }), [`Resumes ${clock(day, now)}, when your Claude weekly limit resets (in 1 d 20 h)`, both]);
  assert.deepEqual(say({ waiting: true, resetsAt: now - MIN, at: now + 5 * MIN }), [`Resumes at ${clock(now + 5 * MIN, now)} (in 5 m)`, both]);
  assert.deepEqual(say({ waiting: true, resetsAt: now - HOUR, at: now - HOUR }), ['Resumes as soon as this chat can go on', both]);
  assert.deepEqual(say({ waiting: true }), ['Resumes when Claude shows room again', both]);
  const resets = `Your Claude 5-hour limit resets at ${clock(at, now)} (in 2 h 31 m)`;
  assert.deepEqual(say({ resetsAt: at }), [resets, ['at-reset', 'now']]);
  assert.deepEqual(say({ resetsAt: at, off: 'cancelled' }), [resets, ['at-reset', 'now']]);
  assert.deepEqual(say({ resetsAt: at, off: 'too-far' }), [resets, ['now']], 'the daemon refuses at-reset there');
  assert.deepEqual(say({ resetsAt: at, off: 'closed' }), ["Its sprint is closed, so this chat won't resume by itself.", []], 'nothing starts it');
  assert.match(say({ resetsAt: at, off: 'limits' })[0], /^The limit came back each time.*resets at/);
  assert.deepEqual(say({ resetsAt: now - HOUR }), [`Your Claude 5-hour limit was due to reset at ${clock(now - HOUR, now)}`, ['now']]);
  const cannot = ["P9 can't tell when your Claude limit resets, so this chat won't resume by itself.", ['now']];
  for (const off of [null, 'no-time', 'cancelled']) assert.deepEqual(say({ off }), cannot);
  for (const off of [null, 'busy']) assert.match(say({ busy: true, off })[0], /^Claude was too busy/);
  assert.deepEqual([30_000, 59 * MIN, 2 * HOUR, 48 * HOUR].map(left), ['1 m', '59 m', '2 h', '2 d']);
});

test('the row goes at once with what ends the wait, and stays through what does not', () => {
  const after = (type, data) => { const s = { events: [], limit: view({ waiting: true }) }; apply(s, { type, data, at: 1 }, null, {}); return s.limit; };
  for (const [type, data] of [['user', { text: 'wait' }], ['stopped', { result: 'stopped' }], ['archived', { archived: true }], ['handed-off', {}], ['limit-wait', { limit: null }]]) assert.equal(after(type, data), null, type);
  for (const [type, data] of [['user', { text: 'how far?', ask: true }], ['stopped', { result: 'stopped', by: 'idle' }], ['stopped', { result: 'stopped', quit: true }]]) assert.ok(after(type, data), JSON.stringify(data));
  assert.equal(after('limit-wait', { limit: view({ off: 'cancelled' }) }).off, 'cancelled');
});

test('/next: a stopped chat says when it resumes, its buttons ask P9, the sidebar has a clock, and Settings has the switch', { timeout: 90000 }, async (t) => {
  const { server, browser } = await openDist(t);
  const page = await browser.newPage({ viewport: { width: 1440, height: 420 } }); // short, so the chat scrolls
  const errors = []; page.on('pageerror', (e) => errors.push(e.message));
  const at = Date.now() + 2 * HOUR + 31 * MIN, waits = view({ waiting: true, resetsAt: at - 2 * MIN, at });
  const hit = { cursor: 7.5, conversation: LIST[0].id, type: 'error', at: Date.now(), data: { message: "You've hit your session limit", ends: true } };
  await page.addInitScript(({ LIST, HISTORY, waits }) => {
    window.acts = []; window.on = false; let limit = waits;
    window.p9 = { chat: async (action, body) => {
      if (action === 'list') return { status: 200, body: { conversations: LIST, lists: {} } };
      if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: 'P9 · Event Horizon', folder: '/w' }] } };
      if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: 8 } };
      if (action === 'events' && body.only) return { status: 200, body: { events: HISTORY.filter((e) => body.only.includes(e.conversation)), cursor: 8 } };
      if (action === 'limitAct') {
        window.acts.push(body);
        if (body.action === 'now') return { status: 409, body: { error: 'agent-lock-on' } };
        limit = body.action === 'cancel' ? { ...limit, waiting: false, at: null, off: 'cancelled' } : waits;
        return { status: 200, body: { limit } };
      }
      if (action === 'limitResume') { if (typeof body.on === 'boolean') window.on = body.on; return { status: 200, body: { on: window.on } }; }
      return new Promise(() => {});
    } };
  }, { LIST: LIST.map((c, i) => (i ? c : { ...c, state: 'idle', limit: waits })), HISTORY: [...HISTORY.filter((e) => e.type !== 'turn-end' || e.data.stopReason !== 'refusal'), hit], waits });
  const shot = async (name) => { if (!process.env.GITHUB_ACTIONS) { await page.waitForTimeout(400); console.log(`P9_SHOT ${name} ` + (await page.screenshot()).toString('base64')); } };
  let late = 0;
  await page.route(/\/limit-line[^/]*\.js/, async (route) => { late += 1; await new Promise((r) => setTimeout(r, 1500)); await route.continue(); }); // the row comes after the messages
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  const line = page.locator('[data-slot="limit-line"]'), buttons = () => line.getByRole('button').allInnerTexts();
  await line.waitFor({ timeout: 15000 });
  await page.waitForTimeout(300);
  const [over, below] = await page.locator('[data-slot="thread-scroll"]').evaluate((el) => [el.scrollHeight - el.clientHeight, el.scrollHeight - el.clientHeight - el.scrollTop]);
  assert.equal(late, 1, 'the row is its own file');
  assert.ok(over > 40, `the chat scrolls (${over})`);
  assert.ok(below <= 2, `a chat read at its end shows the row's buttons (${below} px below)`);
  await page.setViewportSize({ width: 1440, height: 900 });
  assert.match(await line.locator('p').innerText(), /^Resumes (at )?.+, when your Claude 5-hour limit resets \(in 2 h 3[01] m\)$/);
  assert.deepEqual(await buttons(), ['Resume now', "Don't resume"]);
  const mark = page.locator('[data-slot="thread-limit"]');
  assert.equal(await mark.count(), 1);
  assert.match(await mark.getAttribute('title'), /^Resumes /);
  assert.equal(await line.locator('p').evaluate((el) => getComputedStyle(el).fontFamily === getComputedStyle(document.body).fontFamily), true, 'the font of the lines above it');
  await shot('limit-waiting');
  await page.getByRole('button', { name: 'Chats sidebar' }).click();
  assert.match(await page.locator('[data-slot="bots-strip-chat"]').first().getAttribute('aria-label'), /Waiting for its usage limit to reset$/);
  await shot('limit-strip');
  await page.getByRole('button', { name: 'Chats sidebar' }).click();
  await line.getByRole('button', { name: 'Resume now' }).click();
  await page.getByText('Not changed: the agent lock is on.').waitFor({ timeout: 5000 });
  await line.getByRole('button', { name: "Don't resume" }).click();
  await line.getByRole('button', { name: 'Resume at reset' }).waitFor({ timeout: 5000 });
  assert.deepEqual(await buttons(), ['Resume at reset', 'Resume now']);
  assert.equal(await mark.count(), 0, 'no clock on a chat that does not wait');
  await page.getByText('Not changed: the agent lock is on.').waitFor({ state: 'detached', timeout: 5000 });
  await page.mouse.move(0, 0); // no button drawn as pointed at
  await shot('limit-off');
  await line.getByRole('button', { name: 'Resume at reset' }).click();
  await line.getByRole('button', { name: "Don't resume" }).waitFor({ timeout: 5000 });
  assert.deepEqual(await page.evaluate(() => window.acts.map((a) => a.action)), ['now', 'cancel', 'at-reset']);
  await page.evaluate(() => document.documentElement.classList.toggle('dark'));
  await shot('limit-waiting-other');
  await page.evaluate(() => document.documentElement.classList.toggle('dark'));
  await page.getByRole('button', { name: 'Settings', exact: true }).first().click();
  await page.getByRole('navigation', { name: 'Settings pages' }).getByRole('button', { name: 'Chat Focus', exact: true }).click();
  const box = page.locator('[data-slot="settings-window"]').getByRole('checkbox', { name: 'Resume chats when usage resets', exact: true });
  await box.waitFor({ timeout: 10000 });
  assert.equal(await box.isChecked(), false, 'off from the start');
  await page.getByText('When a usage limit stops a chat, it carries on by itself after the limit resets.').waitFor({ timeout: 5000 });
  await box.click();
  await page.waitForFunction(() => window.on === true);
  await box.scrollIntoViewIfNeeded();
  await shot('limit-setting');
  assert.deepEqual(errors, []);
});
