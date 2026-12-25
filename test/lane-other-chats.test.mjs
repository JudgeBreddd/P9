// What another chat sent (a message, a note, a question) is drawn inside the lane's line of an ordinary chat on a phone,
// each named by its kind and sender, never as a bubble; the line stays with Hide steps on.
import test from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from '@playwright/test';
import { remoteDaemon, passkeyDevice, enrollDevice } from './helpers.mjs';
import { sticksOut } from './next-live-shared.mjs';
import { call, agent, until, fake, rows, pause } from './delegate-helpers.mjs';

const LONG = 'The drawer scroll-jump bug went to its own row, and #1569 holds the fix for the phone.\n\nSecond paragraph: ' + 'the list keeps its place when a new row comes in above the reader. '.repeat(3);
const settled = async (server, id) => { for (let i = 0; i < 200; i++) { if ((await rows(server)).find((c) => c.id === id).state !== 'turn') return; await pause(50); } throw new Error('still in a turn'); };

test('other chats on a phone: a message, a note and a question sit in one line, named by kind and sender; Hide steps keeps it', { timeout: 240000 }, async (t) => {
  const server = await remoteDaemon(t, { setup: async () => ({ args: ['--acp-override', fake] }) });
  await call(server, '/file-protection', 'POST', { on: false });
  const project = (await call(server, '/projects', 'POST', { name: 'One', work: { kind: 'new', parent: '', name: 'one' } })).body.project.id;
  const a = await agent(t, server, { project, title: 'Alpha' }), b = await agent(t, server, { project, title: 'Beta' });
  const A = a.conversation;
  await settled(server, A); await settled(server, b.conversation);
  // Ordinary talk first, so the screenshots are of a chat and not of the helper's setup turn.
  await call(server, `/chat/${A}/prompt`, 'POST', { text: 'Plan for today:\n\n' + Array.from({ length: 9 }, (_, i) => `- step ${i + 1} of the plan`).join('\n') });
  await until(server, (e) => e.conversation === A && e.data?.content?.text?.includes('step 9 of the plan'));
  await settled(server, A);
  await call(server, `/chat/${A}/prompt`, 'POST', { text: 'what is next for the release' });
  await until(server, (e) => e.conversation === A && e.data?.content?.text?.includes('echo:what is next'));
  await settled(server, A);
  assert.equal((await call(server, `/chat/${A}/askable`, 'POST', { on: true })).status, 200);
  // Eleven notes first, the last a long one, so the line holds more than it lists at once.
  for (let n = 1; n <= 11; n++) assert.match((await b.tool('send_chat', { chat: A, text: n < 11 ? `note ${n}` : LONG, when: 'note' })).sent, /^as a note/);
  assert.match((await b.tool('send_chat', { chat: A, text: 'the build is green on my side' })).sent, /^started a turn/);
  await until(server, (e) => e.conversation === A && e.data?.content?.text?.includes('echo:the build is green'));
  await settled(server, A);
  assert.match((await b.tool('send_chat', { chat: A, text: 'the docs moved to a new folder', when: 'note' })).sent, /^as a note/);
  assert.equal((await b.tool('ask_chat', { chat: A, text: 'mode' })).error, undefined);
  await settled(server, A);

  const browser = await chromium.launch();
  t.after(() => browser.close());
  const device = await passkeyDevice(browser, server, 'lane-others');
  const session = await enrollDevice(server, device);
  await device.context.addCookies([{ name: 'p9s', value: session.token, url: server.origin, httpOnly: true, secure: true, sameSite: 'Strict' }]);
  // No network in the dev space, so Chromium reports navigator.onLine false: the page is told it is online.
  await device.context.addInitScript(() => { Object.defineProperty(navigator, 'onLine', { get: () => true, configurable: true }); });
  const { page } = device, errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const shot = async (name) => { await page.waitForTimeout(300); const png = await page.screenshot({ type: 'png' }); if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT ' + name + ' ' + png.toString('base64')); };
  await page.setViewportSize({ width: 390, height: 844 });
  await page.evaluate((csrf) => sessionStorage.setItem('p9-csrf', csrf), session.csrf);
  await page.goto(server.origin + '/next/#chat=' + A);
  const line = page.locator('[data-slot="lane-line"]').getByRole('button', { name: 'Back lane · 14 events', exact: true });
  await line.waitFor({ timeout: 30000 });
  assert.equal(await page.locator('[data-slot="lane-line"]').count(), 1);
  // Only the user's own message and the agent's replies are in the thread.
  const thread = await page.locator('[data-slot="thread-messages"]').innerText();
  assert.ok(thread.includes('what is next for the release') && thread.includes('echo:the build is green'), thread);
  assert.ok(!/the docs moved|Beta/.test(thread.replace('echo:the build is green on my side', '')), 'another chat\'s words are in the thread: ' + thread);
  assert.equal(await page.locator('[data-msg]').filter({ hasText: /^the build is green on my side$/ }).count(), 0, 'the message is a bubble');
  await shot('others-phone-closed');
  await line.click();
  const entries = page.locator('[data-slot="lane-line"] [data-slot="step-list"] > div');
  const drawn = (await entries.allInnerTexts()).map((x) => x.split('\n')[0].trim());
  assert.equal(drawn.length, 10, 'opened, the line lists its newest 10');
  assert.match(drawn[6], /^Note from Beta · \d\d:\d\d · The drawer scroll-jump bug went to its own row/);
  assert.deepEqual(drawn.slice(-3).map((x) => x.replace(/ · \d\d:\d\d · /, ' | ')), ['Message from Beta | the build is green on my side', 'Note from Beta | the docs moved to a new folder', 'Question from Beta | mode']);
  assert.deepEqual(await sticksOut(page, '[data-slot="lane-line"]'), []);
  await shot('others-phone-opened');
  // Opened, an entry reads as chat text: wrapped, in the chat's own type, with Copy; no code box and no heading.
  await entries.nth(6).getByRole('button').first().click();
  const said = entries.nth(6).locator('[data-slot="lane-said"]');
  await said.getByText('Second paragraph').waitFor();
  assert.equal(await said.evaluate((el) => getComputedStyle(el).whiteSpace), 'pre-wrap');
  assert.equal(await said.evaluate((el) => getComputedStyle(el).fontFamily === getComputedStyle(document.body).fontFamily), true, 'the chat\'s type, not the code box\'s');
  assert.equal(await entries.nth(6).locator('pre').count(), 0);
  assert.equal(await page.locator('[data-slot="lane-line"]').getByText('What it said').count(), 0);
  await entries.nth(6).getByRole('button', { name: /copy/i }).waitFor();
  assert.deepEqual(await sticksOut(page, '[data-slot="lane-line"]'), []);
  await shot('others-phone-entry-opened');
  // One that comes in while an entry is being read joins the list; the entry stays where it is, still open.
  assert.match((await b.tool('send_chat', { chat: A, text: 'one more came in', when: 'note' })).sent, /^as a note/);
  await page.locator('[data-slot="lane-line"]').getByText('15 events').waitFor();
  assert.equal(await entries.count(), 11);
  assert.equal(await said.getByText('Second paragraph').isVisible(), true);
  await entries.nth(6).getByRole('button').first().click();
  // Show older brings the rest; none is out of reach.
  await page.locator('[data-slot="lane-line"]').getByRole('button', { name: 'Show older' }).click();
  assert.equal(await entries.count(), 15);
  assert.match(await entries.first().innerText(), /^Note from Beta · \d\d:\d\d · note 1/);
  assert.equal(await page.locator('[data-slot="lane-line"]').getByRole('button', { name: 'Show older' }).count(), 0);
  await shot('others-phone-show-older');

  // Hide steps hides the agent's steps, not what other chats sent.
  // An entry open when Hide steps is pressed stays open, where it is.
  await entries.nth(3).getByRole('button').first().click();
  await entries.nth(3).locator('[data-slot="lane-said"]').waitFor();
  await page.getByRole('button', { name: 'Hide steps' }).click();
  await page.getByRole('button', { name: 'Show steps' }).waitFor();
  await page.locator('[data-slot="lane-line"]').getByText('15 events').waitFor();
  assert.equal(await entries.count(), 15);
  assert.equal(await entries.nth(3).locator('[data-slot="lane-said"]').isVisible(), true);
  assert.match(await entries.nth(3).innerText(), /note 4/);

  // A search pick of what another chat sent opens the line and that entry, and its words flash there.
  await page.locator('[data-slot="lane-line"]').getByRole('button', { name: /^Back lane/ }).click();
  await page.getByRole('button', { name: 'Search chats' }).click();
  await page.locator('input[aria-label="Search chats"]').fill('green side');
  const hit = page.locator('[data-slot="command-item"]', { hasText: 'the build is green' }).filter({ hasNotText: 'echo:' }).first();
  await hit.waitFor({ timeout: 30000 });
  const cursor = await hit.getAttribute('data-search-hit');
  await hit.click();
  await page.waitForFunction((cursor) => {
    const el = document.querySelector(`[data-slot="lane-line"] [data-cur="${cursor}"]`), view = document.querySelector('[data-slot="thread-scroll"]');
    if (!el) return false;
    const a = el.getBoundingClientRect(), b = view.getBoundingClientRect();
    return a.top >= b.top - 1 && a.bottom <= b.bottom + 1 && [...(CSS.highlights.get('p9-quote-flash') ?? [])].some((r) => ['green', 'side'].includes(r.toString().toLowerCase()));
  }, cursor, { timeout: 30000 });
  // Its entry is one of the newest 10 the reopened line lists, so the older ones stay folded.
  assert.equal(await entries.count(), 10);
  assert.equal(await page.locator('[data-slot="lane-line"]').getByRole('button', { name: 'Show older' }).count(), 1);
  await shot('others-phone-search-pick');
  assert.deepEqual(errors, []);
});
