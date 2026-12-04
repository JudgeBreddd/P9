// Live plan updates: an agent sends its plan again each time a step moves on (ACP: each plan update replaces the last).
// The ledger keeps every update in order; the desktop strip and the phone show only the latest, live and after a
// reload; the phone's tail read brings the latest plan even when it is older than the window. The real daemon and the
// fake agent ("plan step <n>"); the strip in real Electron, the phone in Chromium.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { _electron } from '@playwright/test';
import { remoteDaemon, root } from './helpers.mjs';
import { phone } from './phone-c16-helpers.mjs';
import { openLedger } from '../apps/server/ledger.mjs';

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const until = async (check, what, ms = 15000) => {
  for (const end = Date.now() + ms; Date.now() < end; await wait(200)) if (await check()) return;
  assert.fail('timed out: ' + what);
};
const STEPS = ['Read the chat ledger', 'Write the plan test', 'Check it on the phone'];
// The strip's lines after "plan step n": done ✓, in progress ▸, pending ○.
const shown = (n) => STEPS.map((step, i) => (i < n - 1 || n === 3 ? '✓' : i === n - 1 ? '▸' : '○') + step);

test('live plan: three plan updates are kept in order; the desktop strip and the phone show the latest each time, and after a reload', { timeout: 180000 }, async (t) => {
  const server = await remoteDaemon(t, { args: ['--acp-override', path.join(root, 'test/fake-acp-agent.mjs')] });
  const events = async (id) => (await server.desk('/chat/events?after=0&only=' + id)).body.events;
  const plans = async (id) => (await events(id)).filter((e) => e.type === 'update' && e.data.sessionUpdate === 'plan');
  const id = (await server.desk('/chat', 'POST', { provider: 'claude' })).body.conversation;
  await server.desk('/chat/' + id + '/prompt', 'POST', { text: 'hello' });
  await until(async () => (await events(id)).some((e) => e.type === 'connected'), 'connected');

  const profile = path.join(await mkdtemp(path.join(os.tmpdir(), 'p9-plan-')), 'profile');
  const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE;
  const app = await _electron.launch({ args: [path.join(root, 'apps/desktop/start.cjs'), '--state', server.state, '--user-data-dir=' + profile], env, chromiumSandbox: true, timeout: 20000 });
  const proc = app.process();
  t.after(async () => { await Promise.race([app.close(), wait(15000)]); proc.kill(); });
  const desk = await app.firstWindow();
  const errors = [];
  desk.on('pageerror', (error) => errors.push(error.message));
  await desk.locator('#nav .row[data-chat="' + id + '"]').click({ timeout: 15000 });
  const pane = desk.locator('.pane[data-id="' + id + '"]');
  const strip = pane.locator('.bottom .pinned');

  const { page } = await phone(t, server);
  await page.waitForSelector('h1:text("Chats")');
  await page.goto(server.origin + '/phone/#chat=' + id);
  await page.waitForSelector('#prompt', { state: 'visible', timeout: 15000 });

  const lines = async (locator) => locator.allTextContents();
  for (const n of [1, 2, 3]) {
    await server.desk('/chat/' + id + '/prompt', 'POST', { text: 'plan step ' + n });
    await until(async () => JSON.stringify(await lines(strip.locator('.plan li'))) === JSON.stringify(shown(n)), 'desktop strip at step ' + n);
    await until(async () => JSON.stringify(await lines(page.locator('#pinned .plan li'))) === JSON.stringify(shown(n)), 'phone strip at step ' + n);
    assert.equal(await strip.locator('.plan').count(), 1, 'one plan on the desktop at step ' + n);
    assert.equal(await pane.locator('.hist .plan').count(), 0, 'no plan left in the desktop history at step ' + n);
    assert.equal(await page.locator('#pinned .plan').count(), 1, 'one plan on the phone at step ' + n);
    // O311: folded to the current step (every step done: All done) under the count of steps done; opened, it stays open.
    const now = n === 3 ? '✓All done' : '▸' + STEPS[n - 1], count = 'Plan ' + (n === 3 ? 3 : n - 1) + '/3';
    assert.equal(await strip.locator('.plan .now').textContent(), now, 'desktop folded line at step ' + n);
    assert.equal(await strip.locator('.plan summary .eyebrow').textContent(), count, 'desktop count at step ' + n);
    // The phone's Plan chip is its folded line; its sheet, opened at step 1, shows each later update while it stays open.
    assert.equal(await page.locator('#chips .plan-chip').textContent(), count + ' · ' + now.slice(1) + ' ▸', 'phone chip at step ' + n);
    if (n === 1) {
      await page.click('#chips .plan-chip'); await page.waitForSelector('#sheet[open] .plan li');
      // r2: an update patches the open sheet in place: a reader scrolled down and focused on Open keeps both. The list is
      // made short here so three rows scroll; the Open button gets a JS property (not an attribute, which would make it differ) to see it is the same node after.
      await page.addStyleTag({ content: '#sheetBody .pinned{max-height:48px}' });
      await page.evaluate(() => { const box = document.querySelector('#sheetBody .pinned'); box.scrollTop = 20; const open = document.querySelector('#sheetBody [data-open-plan]'); open.mark = '1'; open.focus(); });
    }
    await until(async () => JSON.stringify(await lines(page.locator('#sheet[open] #sheetBody .plan li'))) === JSON.stringify(shown(n)), 'the open phone sheet at step ' + n);
    if (n > 1) assert.deepEqual(await page.evaluate(() => [document.querySelector('#sheetBody .pinned').scrollTop, document.activeElement?.mark]), [20, '1'], 'the update kept the sheet\'s scroll and focus at step ' + n);
    if (n === 1) {
      assert.equal(await strip.locator('.plan li').first().isVisible(), false, 'the list starts folded');
      // #629 r1 (a): the folded plan shows a chevron that turns when open; Enter on the focused line shuts and opens it.
      const turn = () => strip.locator('.plan summary').evaluate((el) => getComputedStyle(el, '::after').transform);
      const shut = await turn();
      assert.notEqual(shut, 'none', 'the folded plan has a chevron');
      // #755 r1 #2: the chevron is drawn: a box with visible right and bottom borders, not only a transform.
      const drawn = await strip.locator('.plan summary').evaluate((el) => { const a = getComputedStyle(el, '::after'), on = (s) => parseFloat(a[`border${s}Width`]) > 0 && a[`border${s}Style`] !== 'none' && a[`border${s}Color`] !== 'rgba(0, 0, 0, 0)';
        return { box: parseFloat(a.width) > 0 && parseFloat(a.height) > 0, right: on('Right'), bottom: on('Bottom'), shown: a.display !== 'none' && a.visibility !== 'hidden' && a.opacity !== '0' && !['none', 'normal'].includes(a.content) }; }); // #756 r1 #2: content:none draws no box
      assert.deepEqual(drawn, { box: true, right: true, bottom: true, shown: true }, 'the chevron is drawn');
      await strip.locator('.plan summary').click();
      await until(async () => strip.locator('.plan li').first().isVisible(), 'the list opens on a click');
      await until(async () => await turn() !== shut, 'the chevron turns when the plan opens');
      if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT plan-chevron-open ' + (await strip.screenshot({ type: 'png' })).toString('base64'));
      await strip.locator('.plan summary').press('Enter');
      await until(async () => !(await strip.locator('.plan li').first().isVisible()) && await turn() === shut, 'Enter shuts the plan and the chevron turns back');
      if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT plan-chevron-shut ' + (await strip.screenshot({ type: 'png' })).toString('base64'));
      await strip.locator('.plan summary').press('Enter');
      await until(async () => strip.locator('.plan li').first().isVisible(), 'Enter opens the plan again');
    } else assert.equal(await strip.locator('details.plan').evaluate((d) => d.open), true, 'the opened plan stays open after update ' + n);
  }

  // The ledger keeps all three, in the order sent.
  const kept = await plans(id);
  assert.equal(kept.length, 3);
  assert.deepEqual(kept.map((e) => e.data.entries.map((entry) => entry.status)),
    [['in_progress', 'pending', 'pending'], ['completed', 'in_progress', 'pending'], ['completed', 'completed', 'completed']]);
  assert.ok(kept[0].cursor < kept[1].cursor && kept[1].cursor < kept[2].cursor);

  // r2: another sheet with the same title (an artifact's title is the chat's words) is not the plan sheet: an update leaves it.
  await page.evaluate(() => dispatchEvent(new CustomEvent('p9-sheet', { detail: { title: 'Plan and pinned', html: '<div class="art-host" data-mark="x"></div>', full: true } })));
  await server.desk('/chat/' + id + '/prompt', 'POST', { text: 'plan step 2' });
  await until(async () => JSON.stringify(await lines(page.locator('#pinned .plan li'))) === JSON.stringify(shown(2)), 'phone strip back at step 2');
  await wait(500);
  assert.equal(await page.locator('#sheet[open] #sheetBody .art-host[data-mark="x"]').count(), 1, 'a plan update replaced another sheet titled like the plan sheet');
  await server.desk('/chat/' + id + '/prompt', 'POST', { text: 'plan step 3' });
  await until(async () => JSON.stringify(await lines(page.locator('#pinned .plan li'))) === JSON.stringify(shown(3)), 'phone strip back at step 3');
  await page.evaluate(() => document.querySelector('#sheet').close());
  // #630 r1: the open Plan sheet belongs to its chat: moving to another chat (by link) closes it, not fills it with that chat's plan.
  const other = (await server.desk('/chat', 'POST', { provider: 'claude' })).body.conversation;
  await server.desk('/chat/' + other + '/prompt', 'POST', { text: 'hello' });
  await until(async () => (await events(other)).some((e) => e.type === 'turn-end'), 'the other chat answered hello'); // its next prompt isn't sent into a running turn
  await server.desk('/chat/' + other + '/prompt', 'POST', { text: 'plan step 1' });
  await until(async () => (await plans(other)).length === 1, 'the other chat has a plan');
  await until(async () => page.evaluate((o) => [...document.querySelectorAll('#conversation option')].some((x) => x.value === o), other), 'the phone lists the other chat');
  await page.click('#chips .plan-chip'); await page.waitForSelector('#sheet[open] .plan li');
  await page.evaluate((o) => { location.hash = 'chat=' + o; }, other);
  await until(async () => JSON.stringify(await lines(page.locator('#pinned .plan li'))) === JSON.stringify(shown(1)), 'the phone shows the other chat');
  await wait(500);
  assert.equal(await page.locator('#sheet').evaluate((d) => d.open), false, 'leaving a chat closes its open Plan sheet');
  await page.evaluate((c) => { location.hash = 'chat=' + c; }, id);
  await until(async () => JSON.stringify(await lines(page.locator('#pinned .plan li'))) === JSON.stringify(shown(3)), 'the phone back on the first chat');

  // A reload reads the chat again from the ledger: the latest plan, once.
  await page.reload();
  await page.waitForSelector('#pinned .plan li', { state: 'attached', timeout: 15000 });
  assert.deepEqual(await lines(page.locator('#pinned .plan li')), shown(3));
  assert.equal(await page.locator('#pinned .plan').count(), 1);
  await desk.reload();
  await desk.locator('#nav .row[data-chat="' + id + '"]').click({ timeout: 15000 });
  await until(async () => JSON.stringify(await lines(strip.locator('.plan li'))) === JSON.stringify(shown(3)), 'desktop strip after a reload');
  assert.equal(await strip.locator('.plan').count(), 1);
  // O311: an emptied checklist (the agent cleared its plan) takes the plan off both screens.
  await page.click('#chips .plan-chip'); await page.waitForSelector('#sheet[open] .plan li');
  await server.desk('/chat/' + id + '/prompt', 'POST', { text: 'plan clear' });
  await until(async () => (await strip.locator('.plan').count()) === 0, 'the desktop strip cleared');
  await until(async () => (await page.locator('#pinned .plan').count()) === 0, 'the phone strip cleared');
  await until(async () => !(await page.locator('#sheet').evaluate((d) => d.open)), 'the open phone sheet closed with the plan');
  assert.equal(await page.locator('#chips .plan-chip').count(), 0, 'the phone chip went with the plan');
  assert.deepEqual(errors, []);
  console.log('PASS live plan: 3 updates kept in order; desktop strip and phone show the latest at each step and after a reload, folded to the current step, kept open once opened, and cleared by an empty plan');
});

// The phone's tail read (ledger.tail) leaves older events out but brings the chat's latest plan along: with the three
// plan updates older than the window, only the newest comes back.
test('live plan: the tail read keeps the latest of three plan updates when they are older than the window', () => {
  const CHAT = '00000000-0000-4000-8000-0000000000e1';
  const ledger = openLedger(':memory:'), add = (type, data) => ledger.append(CHAT, type, data);
  add('user', { text: 'plan' });
  for (const n of [1, 2, 3]) add('update', { sessionUpdate: 'plan', entries: STEPS.map((content, i) => ({ content, status: shown(n)[i][0] })) });
  add('turn-end', { stopReason: 'end_turn' });
  for (let i = 0; i < 5; i++) {
    add('user', { text: 'more ' + i });
    add('update', { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'ok ' + i } });
    add('turn-end', { stopReason: 'end_turn' });
  }
  const tail = ledger.tail([CHAT], undefined, 2);
  assert.ok(tail.more[CHAT] > 0, 'older events are left out');
  const plans = tail.events.filter((e) => e.type === 'update' && e.data.sessionUpdate === 'plan');
  assert.equal(plans.length, 1);
  assert.deepEqual(plans[0].data.entries.map((entry) => entry.status), ['✓', '✓', '✓']);
});
