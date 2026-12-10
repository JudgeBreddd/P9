import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { remoteDaemon } from './helpers.mjs';
import { phone, CHAT, seedChat, openChat } from './phone-c16-helpers.mjs';

// L3: the cancel route is answered here (the daemon never ran this chat), and every call is kept.
async function stubCancel(page) {
  const calls = [];
  await page.route('**/chat/*/cancel', (route) => {
    calls.push({ url: new URL(route.request().url()).pathname, csrf: route.request().headers()['x-p9-csrf'] });
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ cancelled: true }) });
  });
  return calls;
}

test('L3: a running chat has a Stop in the top bar even with text in the box; an idle chat has none', { timeout: 120000 }, async (t) => {
  const server = await remoteDaemon(t, {});
  seedChat(server, { running: true });
  const { page, session } = await phone(t, server);
  const calls = await stubCancel(page);
  await openChat(page, server);
  // Text in the box makes the composer's button Steer, which is where the desktop's Stop used to be hidden from the phone.
  await page.fill('#prompt', 'a half-typed follow-up');
  assert.equal(await page.locator('#send').getAttribute('data-stop'), 'false', 'the composer button should be Steer with text in the box');
  await page.waitForSelector('[data-bar="chat"] #stopTurn', { timeout: 10000 });
  const box = await page.locator('#stopTurn').boundingBox();
  assert.ok(box.width + 28 >= 44 && box.height + 28 >= 44, 'the Stop tap target is under 44 px: ' + JSON.stringify(box));
  await page.screenshot({ path: (process.env.P9_SCREENSHOTS || '/tmp') + '/phone-stop.png' });
  await page.click('#stopTurn', { force: true }); // P3: Stop is a plain labelled button beside the spinner
  await page.waitForTimeout(500);
  assert.deepEqual(calls, [{ url: '/chat/' + CHAT + '/cancel', csrf: session.csrf }]);
  assert.equal(await page.inputValue('#prompt'), 'a half-typed follow-up', 'Stop took the typed text');
  console.log('PASS L3: Stop in the top bar posted /chat/:id/cancel once; the typed text stayed');
});

test('L3: a chat with no running turn shows no Stop', { timeout: 120000 }, async (t) => {
  const server = await remoteDaemon(t, {});
  seedChat(server);
  const { page } = await phone(t, server);
  await openChat(page, server);
  await page.waitForSelector('[data-bar="chat"] h1', { timeout: 10000 });
  assert.equal(await page.locator('#stopTurn').count(), 0);
  console.log('PASS L3: an idle chat has no Stop');
});

// O108: a keyboard user on Stop or the model button keeps focus when the bar redraws. The redraw is made here: the live
// long poll is held until Tab has put focus on the button, then answered with an approval, so the bar's run state goes from
// Working to Waiting on you while Stop stays. No fixed wait. The phone's live loop starts when its first load is done,
// inside phone(), so its first long poll can reach the daemon before this route is added (CI job 132930615787): that
// poll is not held here, and the daemon keeps it up to 8 s (chat.mjs caps wait at 8000). The next one is held, so the
// test waits for it, bounded, before Tab's focus is checked against it.
for (const target of ['stopTurn', 'modelBtn']) {
  test('O108: keyboard focus on #' + target + ' stays when the bar redraws', { timeout: 120000 }, async (t) => {
    const server = await remoteDaemon(t, {});
    seedChat(server, { running: true });
    const { page } = await phone(t, server);
    const held = [], live = (u) => u.pathname === '/chat/events' && Number(u.searchParams.get('wait')) > 0;
    let heldOne; const first = new Promise((resolve) => { heldOne = resolve; });
    await page.route(live, (r) => { held.push(r); heldOne(); });
    await openChat(page, server);
    await page.waitForSelector('[data-bar="chat"] .run[data-run="working"]', { timeout: 10000 });
    for (let i = 0; i < 30 && !(await page.evaluate((id) => document.activeElement?.id === id, target)); i++) await page.keyboard.press('Tab');
    assert.equal(await page.evaluate((id) => document.activeElement?.id, target), target, 'Tab reaches #' + target);
    let bound; await Promise.race([first, new Promise((resolve) => { bound = setTimeout(resolve, 15000); })]); clearTimeout(bound);
    assert.ok(held.length > 0, 'the live long poll was held');
    const approval = { cursor: 1e9, conversation: CHAT, type: 'approval', at: Date.now(), data: { request: 'o108', toolCall: { title: 'Run a command' }, options: [] } };
    await held.shift().fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ events: [approval], cursor: 1e9 }) });
    await page.waitForSelector('[data-bar="chat"] .run[data-run="needs"]', { timeout: 10000 });
    assert.equal(await page.evaluate((id) => document.activeElement?.matches('#' + id + ':focus-visible') ?? false, target), true, 'focus stays on #' + target + ' when the bar is redrawn');
    console.log('PASS O108: focus on #' + target + ' stayed through the bar redraw');
  });
}

// The composer's Send turns into Stop when the box empties mid-turn, so a second tap meant for Send landed on Stop and
// stopped the turn. A tap within the guard after the swap is not a stop; a later one is, and says it came from the phone.
test('O405: a tap on Stop just after Send turned into it does not stop the turn; a later tap does', { timeout: 120000 }, async (t) => {
  const server = await remoteDaemon(t, {});
  seedChat(server, { running: true });
  const { page } = await phone(t, server);
  const bodies = [];
  await page.route('**/chat/*/cancel', (route) => { bodies.push(route.request().postDataJSON()); return route.fulfill({ status: 200, contentType: 'application/json', body: '{}' }); });
  await openChat(page, server);
  const stop = (on) => page.waitForFunction((v) => document.querySelector('#send')?.dataset.stop === v, String(on), { timeout: 10000 });
  await page.fill('#prompt', 'x'); await stop(false);
  await page.fill('#prompt', ''); await stop(true); // Send turns into Stop under the finger
  await page.click('#send', { force: true });
  await page.locator('#composerNote', { hasText: 'Tap Stop again to stop this turn.' }).waitFor({ timeout: 5000 }); // the swallowed tap says why
  await page.waitForTimeout(1000);
  assert.deepEqual(bodies, [], 'a tap as Send turned into Stop stopped the turn');
  await page.click('#send', { force: true });
  for (let i = 0; i < 50 && !bodies.length; i++) await page.waitForTimeout(100);
  assert.deepEqual(bodies, [{ reason: 'phone-stop' }], 'a tap on Stop well after the swap did not stop the turn, or did not say it came from the phone');
  assert.equal(await page.locator('#composerNote', { hasText: 'Tap Stop again' }).isVisible(), false, 'the note to tap again stayed after the stop');
  console.log('PASS O405: a tap in the guard after the swap was ignored; a later Stop sent reason phone-stop');
});

test('O405: the note to tap Stop again goes when the turn then ends on its own', { timeout: 120000 }, async (t) => {
  const server = await remoteDaemon(t, {});
  seedChat(server, { running: true });
  const { page } = await phone(t, server);
  await page.route('**/chat/*/cancel', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: '{}' }));
  await openChat(page, server);
  const stop = (on) => page.waitForFunction((v) => document.querySelector('#send')?.dataset.stop === v, String(on), { timeout: 10000 });
  await page.fill('#prompt', 'x'); await stop(false);
  await page.fill('#prompt', ''); await stop(true);
  await page.click('#send', { force: true });
  const again = page.locator('#composerNote', { hasText: 'Tap Stop again to stop this turn.' });
  await again.waitFor({ timeout: 5000 });
  const db = new DatabaseSync(path.join(server.directory, '.local', 'state', 'p9-foundation', 'p9.db'), { timeout: 5000 });
  db.prepare('INSERT INTO events (conversation, type, data, at) VALUES (?, ?, ?, ?)').run(CHAT, 'turn-end', JSON.stringify({ stopReason: 'end_turn' }), Date.now());
  db.close();
  await stop(false); // the turn ended: Send is back
  await again.waitFor({ state: 'hidden', timeout: 10000 });
  console.log('PASS O405: the tap-again note went with the turn');
});
