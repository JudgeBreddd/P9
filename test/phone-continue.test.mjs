// Continue on phone (PH1), the phone's own message queue (PH2), the narrowed replay (PH3) and the plan and cards (PH4). The phone page never asks
// which agent a chat runs, so each check runs on a Claude chat and a Codex chat (the fake agent serves both).
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { mkdir, writeFile } from 'node:fs/promises';
import { chromium } from '@playwright/test';
import { Client } from '../node_modules/.pnpm/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js';
import { StdioClientTransport } from '../node_modules/.pnpm/node_modules/@modelcontextprotocol/sdk/dist/esm/client/stdio.js';
import { randomUUID } from 'node:crypto';
import { remoteDaemon, passkeyDevice, enrollDevice, http, authenticated, root } from './helpers.mjs';
import { phoneLink, qrSvg, phoneDialogBody } from '../apps/web/src/phone-link.mjs';

// The dev space keeps no files: the picture goes out in the log as "P9_SHOT <name> <base64>" (not on GitHub).
const shot = async (page, name) => { const png = await page.screenshot(); if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT ' + name + ' ' + png.toString('base64')); };
async function setup(paths) {
  await mkdir(path.join(paths.workspace, 'hub'), { recursive: true });
  await writeFile(path.join(paths.workspace, 'hub', 'registry.json'), JSON.stringify({ scripts: [], apps: [], pages: [] }));
  await writeFile(path.join(paths.directory, 'settings.json'), JSON.stringify({ registry: 'hub/registry.json', hub: 'hub', server_host: 'test-server' }));
  return { args: ['--settings', path.join(paths.directory, 'settings.json')] };
}
// The dev space has no network, so Chromium reports navigator.onLine false: the page is told it is online (or not) by
// window.__on, which survives a reload.
async function phoneOn(t) {
  const server = await remoteDaemon(t, { setup, args: ['--acp-override', path.join(root, 'test/fake-acp-agent.mjs')] });
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const device = await passkeyDevice(browser, server, 'phone-continue');
  const session = await enrollDevice(server, device);
  await device.context.addCookies([{ name: 'p9s', value: session.token, url: server.origin, httpOnly: true, secure: true, sameSite: 'Strict' }]);
  await device.context.addInitScript(() => {
    window.__on = true;
    Object.defineProperty(navigator, 'onLine', { get: () => window.__on, configurable: true });
  });
  await device.page.goto(server.origin + '/phone/');
  await device.page.evaluate((csrf) => sessionStorage.setItem('p9-csrf', csrf), session.csrf);
  await device.page.reload();
  await device.page.setViewportSize({ width: 390, height: 844 });
  return { ...device, server, session };
}
const until = async (check, what) => {
  for (let i = 0; i < 100; i++) { if (await check()) return; await new Promise((resolve) => setTimeout(resolve, 100)); }
  throw new Error('timed out: ' + what);
};
const call = (server, route, body) => http({ socketPath: server.credentials.socketPath, route, method: 'POST',
  headers: { ...authenticated(server.credentials), 'content-type': 'application/json', 'x-p9-op': randomUUID() }, body: JSON.stringify(body) });
const setOnline = (page, on) => page.evaluate((on) => { window.__on = on; dispatchEvent(new Event(on ? 'online' : 'offline')); }, on);
// Back to the Chats list from a chat (the tab bar is gone inside one).
async function toList(page) {
  if (await page.locator('[data-back]').count()) await page.click('[data-back]');
  await page.waitForSelector('#chatList', { state: 'visible' });
}
// A new chat for `agent`: the + sheet makes it and the chat screen opens on it; returns its id.
async function newChat(page, agent) {
  await toList(page);
  const before = await page.inputValue('#conversation');
  await page.click('#newChat'); await page.click(`#sheet [data-new="${agent}"]`);
  await page.waitForFunction((was) => { const v = document.querySelector('#conversation').value; return v && v !== was; }, before, { timeout: 10000 });
  await page.waitForSelector('#composer', { state: 'visible' });
  return page.inputValue('#conversation');
}
// Opens chat `id` from the list, as a tap on its row.
async function pick(page, id) {
  await toList(page); await page.click(`[data-chat="${id}"]`);
  await page.waitForSelector('#composer', { state: 'visible' });
}
const youCount = (page, text) => page.locator('#events article[data-kind=user]').filter({ hasText: text }).count();

test('PH1: the link carries the chat id, the QR is drawn in the window, and the phone opens that chat', { timeout: 120000 }, async (t) => {
  const box = 'https://my-box.tail1.ts.net';
  assert.equal(phoneLink(box, 'abc-123'), 'https://my-box.tail1.ts.net/next/#chat=abc-123');
  assert.match(qrSvg(phoneLink(box, 'abc-123')), /^<svg[^>]*viewBox/);
  assert.equal(phoneDialogBody(box, 'abc-123').includes('value="https://my-box.tail1.ts.net/next/#chat=abc-123"'), true);
  assert.equal(/https?:\/\/[^"' ]*(qr|chart)/i.test(phoneDialogBody(box, 'abc-123')), false, 'no QR service');
  assert.match(phoneDialogBody('', 'abc-123'), /Remote logins are off/);

  const { page, server } = await phoneOn(t);
  for (const agent of ['claude', 'codex']) {
    const id = await newChat(page, agent);
    const other = await newChat(page, agent === 'claude' ? 'codex' : 'claude'); // the newest chat is the default pick
    assert.notEqual(other, id);
    // The link's hash on the old phone page, on this daemon's own origin (the dev space has no https host); the link's
    // own /next/ path is checked in next-phone.test.mjs.
    const url = new URL(phoneLink('https://test-server', id));
    await page.goto(server.origin + '/phone' + url.hash);
    await page.waitForSelector('#conversation option', { state: 'attached' });
    await until(async () => (await page.inputValue('#conversation')) === id, 'the linked chat is picked');
    if (agent === 'claude') await shot(page, 'phone-linked-chat');
    // An id that is not one of this phone's chats is ignored: the newest stays picked.
    await page.goto(server.origin + '/phone#chat=no-such-chat');
    await page.waitForSelector('#conversation option', { state: 'attached' });
    assert.equal(await page.inputValue('#conversation'), other);
  }
  // #618 CI (O293): a link on an open page to a chat the phone has not listed yet (made a moment ago elsewhere) opens it
  // once the list has it, instead of being dropped. The events reads are held, so the phone cannot list it first: one
  // throwaway chat ends the read already in flight, and the next one waits.
  let wake, held = false; const asleep = new Promise((resolve) => { wake = resolve; });
  const events = (url) => new URL(url).pathname.endsWith('/chat/events');
  await page.route(events, async (route) => { held = true; await asleep; await route.continue().catch(() => {}); });
  await call(server, '/chat', { provider: 'claude' });
  await until(async () => held, 'an events read is held');
  const fresh = JSON.parse((await call(server, '/chat', { provider: 'claude' })).text).conversation;
  await page.evaluate((id) => { location.hash = '#chat=' + id; }, fresh);
  await page.waitForTimeout(300);
  assert.notEqual(await page.inputValue('#conversation'), fresh, 'not listed yet, so not open yet');
  wake(); await page.unroute(events);
  await until(async () => (await page.inputValue('#conversation')) === fresh, 'the linked chat opens once the list has it');
  // #619 r1: a waiting link is dropped once the owner goes elsewhere; it does not pull them back to the chat later.
  let wake2, held2 = false; const asleep2 = new Promise((resolve) => { wake2 = resolve; });
  await page.route(events, async (route) => { held2 = true; await asleep2; await route.continue().catch(() => {}); });
  await call(server, '/chat', { provider: 'claude' });
  await until(async () => held2, 'an events read is held again');
  const later = JSON.parse((await call(server, '/chat', { provider: 'claude' })).text).conversation;
  await page.evaluate((id) => { location.hash = '#chat=' + id; }, later);
  await page.waitForTimeout(300);
  await page.evaluate(() => document.querySelector('[data-nav="files"]').click()); // the nav's own handler (hidden in a chat)
  wake2(); await page.unroute(events);
  await until(async () => page.evaluate((id) => [...document.querySelectorAll('#conversation option')].some((o) => o.value === id), later), 'the list has the later chat');
  await page.waitForTimeout(500);
  assert.equal(await page.evaluate(() => document.body.dataset.view), 'files', 'Files stays open');
  // #619 r2 (O293 batch 5): a screen opened without the nav (Mission's Open tmux shows Terminal itself) drops it too: show()
  // drops a waiting link, whoever calls it.
  let wake3, held3 = false; const asleep3 = new Promise((resolve) => { wake3 = resolve; });
  await page.route(events, async (route) => { held3 = true; await asleep3; await route.continue().catch(() => {}); });
  await page.route(/\/mission\/sprint\/tmux$/, (route) => route.fulfill({ status: 201, json: { terminal: 'held-tmux' } }));
  await call(server, '/chat', { provider: 'claude' });
  await until(async () => held3, 'an events read is held a third time');
  const third = JSON.parse((await call(server, '/chat', { provider: 'claude' })).text).conversation;
  await page.evaluate((id) => { location.hash = '#chat=' + id; }, third);
  await page.waitForTimeout(300);
  await page.evaluate(() => { const b = Object.assign(document.createElement('button'), { type: 'button' }); b.dataset.sprintTmux = ''; document.querySelector('#mission').append(b); b.click(); });
  await until(async () => (await page.evaluate(() => document.body.dataset.view)) === 'terminal', 'Open tmux shows Terminal');
  wake3(); await page.unroute(events);
  await until(async () => page.evaluate((id) => [...document.querySelectorAll('#conversation option')].some((o) => o.value === id), third), 'the list has the third chat');
  await page.waitForTimeout(500);
  assert.equal(await page.evaluate(() => document.body.dataset.view), 'terminal', 'Terminal stays open');
});

// Correction 7: a link that meets sign-in still opens its chat. The server's redirect to /login keeps the fragment (the
// browser carries it), and the login page passes on only an exact #chat=<uuid>: any other fragment is dropped.
test('PH1: sign-in lands on /next at the linked chat, and drops any fragment that is not #chat=<uuid>', { timeout: 120000 }, async (t) => {
  const { page, context, server } = await phoneOn(t);
  const shown = () => page.locator('[data-thread-chat]').first().getAttribute('data-thread-chat').catch(() => null);
  const signIn = async (where, landing) => {
    // Leave the open phone page first: signed out, its next read's 401 sends it to the login page, which raced this goto on CI.
    await page.goto('about:blank');
    await context.clearCookies();
    await page.goto(server.origin + where);
    await page.waitForURL(server.origin + '/login' + where.slice(where.indexOf('#')), { timeout: 10000 });
    await page.click('#login');
    await page.waitForURL(server.origin + landing, { timeout: 15000 });
    await page.locator('[data-thread-chat]').first().waitFor({ timeout: 15000 });
  };
  const ids = {};
  for (const agent of ['claude', 'codex']) ids[agent] = JSON.parse((await call(server, '/chat', { provider: agent })).text).conversation;
  await call(server, '/chat', { provider: 'claude' }); // the newest, the default pick, so the linked chat shows only through the link
  for (const agent of ['claude', 'codex']) {
    await signIn('/next/#chat=' + ids[agent], '/next/#chat=' + ids[agent]);
    await until(async () => (await shown()) === ids[agent], `the linked ${agent} chat is shown after sign-in`);
  }
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT next-linked-after-sign-in ' + (await page.screenshot()).toString('base64'));
  for (const hash of ['#chat=' + ids.claude + '&next=https://evil.example', '#https://evil.example/', '#chat=../../x']) {
    await signIn('/phone' + hash, '/next/');
    assert.equal(new URL(page.url()).hash, '');
  }
});

// O125 (4), Reviewer FIX1 on #367: the phone strip's age ticks on a fake clock, and its one timer runs only while an open
// chat has a queue: it stops when the queue empties and when the chat closes, and starts again when a message is queued.
test('O125 tick: the phone strip\'s oldest wait advances; its timer stops on an empty queue and a closed chat, and restarts', { timeout: 120000 }, async (t) => {
  const { page } = await phoneOn(t);
  const other = await newChat(page, 'claude'), id = await newChat(page, 'claude');
  await setOnline(page, false);
  await page.clock.install();
  const tick = () => page.evaluate(() => document.querySelector('#queued').dataset.tick ?? '');
  const summary = () => page.textContent('#queued summary');
  assert.equal(await tick(), '', 'no queue, no timer');
  await page.fill('#prompt', 'kept here'); await page.click('#composer button');
  await page.waitForSelector('#queued:not([hidden])');
  assert.equal(await summary(), '1 queued, oldest waiting <1 min ▸');
  assert.equal(await tick(), 'on', 'a queue starts the timer');
  await page.clock.runFor(2 * 60000 + 1000);
  assert.equal(await summary(), '1 queued, oldest waiting 2 min ▸', 'the age advances with nothing else redrawing');
  await page.locator('[data-unqueue]').dispatchEvent('click');
  await page.waitForSelector('#queued[hidden]', { state: 'attached' });
  assert.equal(await tick(), '', 'an empty queue stops the timer');
  await page.click('#composer button');
  await page.waitForSelector('#queued:not([hidden])');
  assert.equal(await tick(), 'on', 'a message queued again restarts it');
  // A hidden tab skips ticks; back on screen the age is current at once, not a tick late.
  const hide = (hidden) => page.evaluate((hidden) => { Object.defineProperty(document, 'hidden', { get: () => hidden, configurable: true }); if (!hidden) document.dispatchEvent(new Event('visibilitychange')); }, hidden);
  await hide(true); await page.clock.runFor(3 * 60000 + 1000);
  assert.equal(await summary(), '1 queued, oldest waiting <1 min ▸', 'hidden: no redraw');
  await hide(false);
  assert.equal(await summary(), '1 queued, oldest waiting 3 min ▸', 'visible again: the age is current at once');
  // Another chat with nothing queued: the timer stops; back on this chat it runs again (one timer).
  await pick(page, other);
  assert.equal(await tick(), '', 'a chat with no queue: no timer');
  await pick(page, id);
  assert.equal(await tick(), 'on', 'back on the queued chat');
  assert.equal(await summary(), '1 queued, oldest waiting 3 min ▸');
  await toList(page);
  await page.clock.runFor(15001);
  assert.equal(await tick(), '', 'a closed chat stops the timer at its next tick');
  console.log('PASS O125 tick: <1 min -> 2 min on the fake clock; timer off when empty, on again; current on return from hidden; follows a chat switch; off after the chat closed');
});

for (const agent of ['claude', 'codex']) {
  test(`PH2 (${agent}): messages typed offline or while an approval is pending are kept, then sent once`, { timeout: 120000 }, async (t) => {
    const { page, server } = await phoneOn(t);
    const id = await newChat(page, agent), key = 'p9-queue:' + id;
    const stored = () => page.evaluate((key) => JSON.parse(localStorage.getItem(key) ?? '[]'), key);

    // Offline: the button stays usable, says what it will do, and the message is kept (and the box cleared).
    await setOnline(page, false);
    await page.waitForSelector('#stale:not([hidden])');
    assert.equal(await page.locator('#composer button').isDisabled(), false);
    assert.equal(await page.locator('#composer button').textContent(), 'Queue message');
    const prompts = [];
    await page.route('**/chat/*/prompt', async (route) => {
      prompts.push(route.request().headers()['x-p9-op']);
      // The daemon takes the first message, but its reply never reaches the phone.
      if (prompts.length === 1) { await route.fetch({ url: route.request().url().replace('app.p9.localhost', '127.0.0.1'), headers: { ...route.request().headers(), host: server.host } }); await route.abort(); } else await route.continue();
    });
    await page.fill('#prompt', 'typed offline'); await page.click('#composer button');
    await page.waitForSelector('#queued:not([hidden]) :text("typed offline")', { state: 'attached' });
    assert.equal(await page.inputValue('#prompt'), '');
    assert.deepEqual((await stored()).map((item) => item.text), ['typed offline']);
    // O125 (4): a message kept on this phone has its time, and the strip names the wait.
    assert.ok(Math.abs(Date.now() - (await stored())[0].at) < 60000, 'the kept message has the time it was queued');
    assert.match(await page.textContent('#queued summary'), /^1 queued, oldest waiting <1 min ▸$/);
    assert.equal(prompts.length, 0, 'nothing is sent while offline');
    // The queue survives a reload.
    await page.reload();
    await page.waitForSelector('#queued:not([hidden]) :text("typed offline")', { state: 'attached' });

    // Back online: the first send is lost after the daemon took it; the retry carries the same operation ID, so it is not sent twice.
    await setOnline(page, true);
    await until(() => prompts.length === 1, 'first send');
    assert.equal((await stored()).length, 1, 'a lost request keeps the message');
    await setOnline(page, true);
    await page.waitForSelector('#events article:has-text("echo:typed offline")', { timeout: 10000 });
    assert.equal(prompts.length, 2);
    assert.equal(prompts[0], prompts[1]);
    assert.equal(await youCount(page, 'typed offline'), 1);
    // The echo comes from the first send (the daemon took it), so it can show before the retry's 202 empties the queue and
    // drain() redraws #queued after its fetchEvents: wait for both (CI 42431676626, 42455268765).
    await until(async () => (await stored()).length === 0 && await page.locator('#queued').isHidden(), 'the queue empties after the retry');
    await page.unroute('**/chat/*/prompt');

    // An approval is pending: a message now would decline it, so it waits in the queue and goes after the answer.
    await page.fill('#prompt', 'permission'); await page.click('#composer button');
    await page.waitForSelector('#events button[data-option="allow"]', { timeout: 10000 });
    assert.equal(await page.locator('#composer button').textContent(), 'Queue message');
    await page.fill('#prompt', 'after the approval'); await page.click('#composer button');
    await page.waitForSelector('#queued:not([hidden]) :text("after the approval")', { state: 'attached' });
    assert.equal(await page.locator('#events button[data-option="allow"]').count(), 1, 'the approval is still open');
    await page.evaluate(() => { const strip = document.querySelector('#queued details'); if (!strip.open) strip.querySelector('summary').click(); }); // O109: the queue is one folded line until opened
    await page.locator('#queued').scrollIntoViewIfNeeded();
    await shot(page, `phone-queue-${agent}`);
    // Taking one back puts its text in the box.
    await page.click('#queued [data-unqueue]');
    assert.equal(await page.inputValue('#prompt'), 'after the approval');
    assert.deepEqual(await stored(), []);
    await page.click('#composer button');
    await page.waitForSelector('#queued:not([hidden]) :text("after the approval")', { state: 'attached' });
    await page.click('#events button[data-option="allow"]');
    await page.waitForSelector('#events article:has-text("permission:allow")', { timeout: 10000 }); // allowed, not declined
    await page.waitForSelector('#events article:has-text("echo:after the approval")', { timeout: 15000 });
    assert.equal(await youCount(page, 'after the approval'), 1);
    assert.deepEqual(await stored(), []);
  });
}

test('O267: a message the phone\'s full storage refuses is not queued and stays in the box; Take back refused by storage keeps it queued', { timeout: 120000 }, async (t) => {
  const { page } = await phoneOn(t);
  const id = await newChat(page, 'claude');
  await setOnline(page, false);
  await page.waitForSelector('#stale:not([hidden])');
  await page.evaluate(() => { const set = window.o267set = Storage.prototype.setItem; Storage.prototype.setItem = function (key, value) { if (String(key).startsWith('p9-queue:')) throw new DOMException('full', 'QuotaExceededError'); return set.call(this, key, value); }; });
  await page.fill('#prompt', 'no room'); await page.click('#composer button');
  await page.waitForSelector('#composerNote:not([hidden])');
  assert.match(await page.textContent('#composerNote'), /storage is full/);
  assert.equal(await page.inputValue('#prompt'), 'no room', 'still in the box');
  assert.equal(await page.locator('#queued').isHidden(), true, 'not queued');
  assert.equal(await page.evaluate((key) => localStorage.getItem(key), 'p9-queue:' + id), null);
  // Online, the daemon answering turn-running (the phone queues it for the turn's end): the same refusal.
  await page.fill('#prompt', ''); await setOnline(page, true); await page.waitForSelector('#stale', { state: 'hidden' });
  // The answer comes after the box was changed to other words. O262: the queue refuses it, so the send stays on its card (its record
  // is removed only once its message is stored elsewhere), and the box keeps the new words whole.
  let answer; const answered = new Promise((done) => { answer = done; });
  await page.route('**/chat/*/prompt', async (route) => { await answered; await route.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify({ error: 'turn-running' }) }); });
  await page.evaluate(() => { document.querySelector('#composerNote').hidden = true; });
  // Round 3: the new words start with the sent ones ("look" in "lookup failed"): they are not the sent message, so it still comes back.
  await page.fill('#prompt', 'look'); await page.click('#composer button');
  await page.fill('#prompt', 'lookup failed'); answer();
  await page.waitForSelector('#composerNote:not([hidden])');
  assert.match(await page.textContent('#composerNote'), /storage for P9 is full\. Your message stays on its card/);
  assert.equal(await page.inputValue('#prompt'), 'lookup failed', 'the box keeps the new words whole');
  assert.match(await page.textContent('#sending'), /look/, 'the send stays on its card');
  assert.equal(await page.locator('#queued').isHidden(), true, 'not queued');
  await page.unroute('**/chat/*/prompt');
  await page.click('#sending [data-take]'); // taken back: above the new words
  await page.waitForFunction(() => document.querySelector('#sending').hidden, null, { timeout: 10000 });
  assert.equal(await page.inputValue('#prompt'), 'look\nlookup failed', 'the sent words came back above the new ones');
  // Take back that storage refuses to record: the message stays queued (a reopened app would send it), not also in the box.
  await page.evaluate(() => { Storage.prototype.setItem = window.o267set; });
  await page.fill('#prompt', ''); await setOnline(page, false); await page.waitForSelector('#stale:not([hidden])');
  await page.evaluate(() => { document.querySelector('#composerNote').hidden = true; });
  await page.fill('#prompt', 'keep me'); await page.click('#composer button');
  await page.waitForSelector('#queued:not([hidden]) [data-unqueue]', { state: 'attached' });
  await page.evaluate(() => { const set = Storage.prototype.setItem, rm = Storage.prototype.removeItem, no = (key) => { if (String(key).startsWith('p9-queue:')) throw new DOMException('denied', 'QuotaExceededError'); };
    Storage.prototype.setItem = function (key, value) { no(key); return set.call(this, key, value); }; Storage.prototype.removeItem = function (key) { no(key); return rm.call(this, key); }; });
  await page.locator('[data-unqueue]').dispatchEvent('click');
  await page.waitForSelector('#composerNote:not([hidden])');
  assert.match(await page.textContent('#composerNote'), /Not taken back: this phone's storage refused the change/);
  assert.equal(await page.inputValue('#prompt'), '', 'not back in the box while it is still queued');
  assert.match(await page.evaluate((key) => localStorage.getItem(key), 'p9-queue:' + id), /keep me/);
  assert.equal(await page.locator('#queued [data-unqueue]').count(), 1, 'still listed');
});

// O269: the first read failing (a busy host) said "Chat is unavailable." until a reload. It says why and reads again.
test('O269: a failed first read of the chats says why and tries again until the list draws', { timeout: 120000 }, async (t) => {
  const { page } = await phoneOn(t);
  const send = async (text) => { await page.fill('#prompt', text); await page.click('#composer button'); };
  const id = await newChat(page, 'claude');
  await send('hello retry'); await page.waitForSelector('#events article:has-text("echo:hello retry")', { timeout: 10000 });
  await newChat(page, 'claude'); // a newer chat after it, as on a phone with more than one
  await send('other'); await page.waitForSelector('#events article:has-text("echo:other")', { timeout: 10000 });
  await toList(page);
  let refused = 0;
  await page.route((url) => url.pathname === '/chat' && url.searchParams.get('lists') === 'fresh', (route) => refused < 2 ? (refused++, route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: 'daemon-unavailable' }) })) : route.continue());
  await page.reload();
  await page.locator('#chatList .empty', { hasText: 'Chat is unavailable (daemon-unavailable). Trying again' }).waitFor({ timeout: 10000 });
  await page.waitForFunction((id) => [...document.querySelectorAll('#conversation option')].some((o) => o.value === id), id, { timeout: 20000 });
  assert.equal(refused, 2, 'refused twice, then read');
  assert.equal(await page.locator('#chatList .empty', { hasText: 'unavailable' }).count(), 0, 'the list replaced the line');
  // The same for one chat's history: refused once, it says why, then reads again while the chat stays open, and the reply shows.
  const reads = [];
  await page.route((url) => url.pathname === '/chat/events' && url.searchParams.get('only') === id, (route) => (reads.push(Date.now()), reads.length < 2) ? route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: 'daemon-unavailable' }) }) : route.continue());
  await page.click(`[data-chat="${id}"]`);
  await page.locator('#events .empty', { hasText: 'Chat is unavailable (daemon-unavailable). Trying again' }).waitFor({ timeout: 10000 });
  assert.equal(await page.locator('[data-bar="chat"] [data-back]').isVisible(), true, 'O267b: a chat whose read failed has its Back button');
  // A chat made elsewhere redraws the open pane: the failure stays on screen and no read starts before the retry is due.
  await page.evaluate(() => fetch('/chat', { method: 'POST', headers: { 'content-type': 'application/json', 'x-p9-csrf': sessionStorage.getItem('p9-csrf'), 'x-p9-op': crypto.randomUUID() }, body: JSON.stringify({ provider: 'claude' }) }));
  await page.waitForFunction(() => document.querySelectorAll('#conversation option').length >= 3, null, { timeout: 10000 });
  // The retry's own clock is real (5 s): the line is checked only when the redraw came before the retry was due, so a slow
  // runner skips this check instead of failing it. The two reads' times below are checked every run.
  if (Date.now() - reads[0] < 4000) assert.equal(await page.locator('#events .empty', { hasText: 'Chat is unavailable' }).count(), 1, 'the redraw kept the failure');
  else t.diagnostic('the redraw came after 4 s: the failure-line check was skipped');
  await page.waitForSelector('#events article:has-text("echo:hello retry")', { timeout: 15000 });
  assert.equal(reads.length, 2, 'one refused read, then one retry');
  assert.ok(reads[1] - reads[0] >= 4500, `the retry waited for its time, not the redraw (${reads[1] - reads[0]} ms)`);
});

test('a cold link to a chat its first list lacks opens once a later list has it', { timeout: 120000 }, async (t) => {
  const { page, server } = await phoneOn(t);
  const fresh = JSON.parse((await call(server, '/chat', { provider: 'claude' })).text).conversation;
  let hide = true; // every chat list leaves the fresh chat out until this turns off
  await page.route((url) => new URL(url).pathname.endsWith('/chat') , async (route) => {
    if (route.request().method() !== 'GET' || !hide) return route.continue();
    // The list comes over the daemon's socket: the dev space cannot resolve the page's host from Node, so no route.fetch.
    const u = new URL(route.request().url());
    const body = JSON.parse((await http({ socketPath: server.credentials.socketPath, route: u.pathname + u.search, method: 'GET', headers: authenticated(server.credentials) })).text);
    await route.fulfill({ json: { ...body, conversations: (body.conversations ?? []).filter((c) => c.id !== fresh) } });
  });
  await page.goto(server.origin + '/phone#chat=' + fresh);
  await page.waitForSelector('#conversation option', { state: 'attached' });
  await page.waitForTimeout(500);
  assert.notEqual(await page.inputValue('#conversation'), fresh, 'not in the first list, so not open yet');
  hide = false;
  await call(server, '/chat', { provider: 'claude' }); // its 'created' event makes the phone list again
  await until(async () => (await page.inputValue('#conversation')) === fresh, 'the cold link opens once a list has its chat');
  assert.equal(await page.evaluate(() => document.body.dataset.view), 'chat');
  console.log('PASS O308 cold link: a /phone#chat= link whose chat missed the first list opened from a later list');
});

// O269 review 3: a chat left while its read was on its way, and reopened inside the 5 s after it failed, still reads again.
test('O269: a chat reopened while its failed read waits for its retry reads again without another redraw', { timeout: 120000 }, async (t) => {
  const { page } = await phoneOn(t);
  const send = async (text) => { await page.fill('#prompt', text); await page.click('#composer button'); };
  const id = await newChat(page, 'claude');
  await send('hello reopen'); await page.waitForSelector('#events article:has-text("echo:hello reopen")', { timeout: 10000 });
  await newChat(page, 'claude');
  await send('other'); await page.waitForSelector('#events article:has-text("echo:other")', { timeout: 10000 });
  await toList(page);
  await page.reload();
  await page.waitForFunction((id) => [...document.querySelectorAll('#conversation option')].some((o) => o.value === id), id, { timeout: 20000 });
  let release; const held = new Promise((resolve) => { release = resolve; });
  const reads = [];
  await page.route((url) => url.pathname === '/chat/events' && url.searchParams.get('only') === id, async (route) => {
    reads.push(Date.now());
    if (reads.length > 1) return route.continue();
    await held; return route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: 'daemon-unavailable' }) });
  });
  await page.click(`[data-chat="${id}"]`);
  while (!reads.length) await new Promise((resolve) => setTimeout(resolve, 50));
  // Left while its read is on its way, by its own Back (O267b: a chat still loading draws its bar).
  await page.click('[data-bar="chat"] [data-back]'); await page.waitForSelector('#chatList', { state: 'visible' });
  const refusedRead = page.waitForResponse((r) => new URL(r.url()).pathname === '/chat/events' && new URL(r.url()).searchParams.get('only') === id && r.status() === 503);
  release(); await refusedRead;
  // O267b: reopened, the chat draws the failure taken while the list was open. Until the page has taken the answer it draws
  // Loading… (joining the read on its way), so it is left and reopened until it draws the failure (#547 review: no fixed wait).
  const reopen = () => page.evaluate((id) => { document.querySelector(`[data-chat="${id}"]`).click(); return document.querySelector('#events .empty')?.textContent; }, id); // inside the retry's 5 s
  let drawn = await reopen();
  for (let i = 0; i < 50 && /Loading/.test(drawn ?? ''); i++) { await page.click('[data-bar="chat"] [data-back]'); drawn = await reopen(); }
  assert.match(drawn ?? '', /Chat is unavailable \(daemon-unavailable\)\. Trying again/, 'the reopen drew the failure taken while the list was open');
  await page.waitForSelector('#events article:has-text("echo:hello reopen")', { timeout: 15000 });
  assert.equal(reads.length, 2, 'one refused read, then one retry');
});

// O267b (#543 round 4): a chat's read refused with a 401 arms no retry, but a redraw 5 s later read it again and said
// "Trying again…" while the move to sign-in was slow. Signed out, it neither says that nor reads again.
test('O267b: a chat whose read was refused as signed out does not read again on a later redraw', { timeout: 120000 }, async (t) => {
  const { page, server } = await phoneOn(t);
  const send = async (text) => { await page.fill('#prompt', text); await page.click('#composer button'); };
  const id = await newChat(page, 'claude');
  await send('hello signed out'); await page.waitForSelector('#events article:has-text("echo:hello signed out")', { timeout: 10000 });
  await newChat(page, 'claude');
  await send('other'); await page.waitForSelector('#events article:has-text("echo:other")', { timeout: 10000 });
  await toList(page);
  await page.reload();
  await page.waitForFunction((id) => [...document.querySelectorAll('#conversation option')].some((o) => o.value === id), id, { timeout: 20000 });
  await page.route((url) => url.pathname === '/login', (route) => route.fulfill({ status: 204 })); // the move to sign-in goes nowhere (a 204 keeps the page): as slow as can be
  const reads = [];
  await page.route((url) => url.pathname === '/chat/events' && url.searchParams.get('only') === id, (route) => { reads.push(Date.now()); return route.fulfill({ status: 401, contentType: 'application/json', body: JSON.stringify({ error: 'signed-out' }) }); });
  // O274: pressed in the page, so the test waits for the line the row opens (below), not for the move to sign-in the 401
  // starts: that move goes nowhere here, and a click left waiting for it timed out on a slow runner.
  await page.evaluate((id) => document.querySelector(`[data-chat="${id}"]`).click(), id);
  const line = () => page.evaluate(() => document.querySelector('#events .empty')?.textContent ?? '');
  await until(async () => (await line()).startsWith('Chat is unavailable (signed-out).'), 'the signed-out line');
  await new Promise((resolve) => setTimeout(resolve, 5500)); // past the retry's 5 s
  const options = () => page.evaluate(() => document.querySelectorAll('#conversation option').length), before = await options();
  await call(server, '/chat', { provider: 'claude' }); // a chat made elsewhere redraws the open pane
  await until(async () => await options() > before, 'the list read again after the new chat');
  await new Promise((resolve) => setTimeout(resolve, 500));
  assert.equal(reads.length, 1, 'no second read after a 401');
  assert.equal(await line(), 'Chat is unavailable (signed-out).', 'the failure line stays, with no "Trying again…"');
});

// #547 review: a chat list refused as signed out said "Trying again…", though nothing is tried again.
test('O267b: a chat list refused as signed out does not say it is trying again', { timeout: 60000 }, async (t) => {
  const { page } = await phoneOn(t);
  await page.route((url) => url.pathname === '/login', (route) => route.fulfill({ status: 204 })); // the move to sign-in goes nowhere: the line stays to be read
  await page.route((url) => url.pathname === '/chat' && url.searchParams.has('lists'), (route) => route.fulfill({ status: 401, contentType: 'application/json', body: JSON.stringify({ error: 'signed-out' }) }));
  await page.reload({ waitUntil: 'commit' }); // the move to sign-in starts before the page's load
  const line = () => page.evaluate(() => document.querySelector('#chatList .empty')?.textContent ?? '');
  await until(async () => (await line()).startsWith('Chat is unavailable'), 'the list\'s failure line');
  assert.equal(await line(), 'Chat is unavailable (signed-out).');
});

// #547 review: a chat still loading (or failed) kept the last chat's attachments on screen, and a chip's ✕ removed a file
// from this chat's list.
test('O267b: a chat that is loading or failed shows its own attachments, not the last chat\'s', { timeout: 120000 }, async (t) => {
  const { page } = await phoneOn(t);
  const send = async (text) => { await page.fill('#prompt', text); await page.click('#composer button'); };
  const id = await newChat(page, 'claude');
  await send('hello stub'); await page.waitForSelector('#events article:has-text("echo:hello stub")', { timeout: 10000 });
  const other = await newChat(page, 'claude');
  await send('other'); await page.waitForSelector('#events article:has-text("echo:other")', { timeout: 10000 });
  await toList(page);
  await page.reload();
  await page.waitForFunction((id) => [...document.querySelectorAll('#conversation option')].some((o) => o.value === id), id, { timeout: 20000 });
  await page.route((url) => url.pathname === '/chat/events' && url.searchParams.get('only') === id, (route) => route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: 'daemon-unavailable' }) }));
  await page.click(`[data-chat="${other}"]`);
  await page.waitForSelector('#events article:has-text("echo:other")', { timeout: 15000 });
  await page.setInputFiles('#attachInput', { name: 'dot.png', mimeType: 'image/png', buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64') });
  await page.waitForSelector('#attached img[alt="dot.png"]', { timeout: 10000 });
  await page.click('[data-bar="chat"] [data-back]');
  await page.click(`[data-chat="${id}"]`);
  await until(async () => /Chat is unavailable/.test(await page.evaluate(() => document.querySelector('#events .empty')?.textContent ?? '')), 'the failed chat');
  assert.equal(await page.locator('#attached img').count(), 0, 'no chip from the other chat');
  assert.equal(await page.isHidden('#attached'), true);
});

// O267b (CAT-2 round 13): the first read waited on GET /agents, so one that never answered held the chat list on Loading.
// The list draws without it; when it lands, the open chat's Mode list is drawn again with the agent's modes.
test('O267b: a GET /agents that never answers does not hold the chat list', { timeout: 120000 }, async (t) => {
  const { page } = await phoneOn(t);
  const id = await newChat(page, 'claude');
  await page.fill('#prompt', 'hello agents'); await page.click('#composer button');
  await page.waitForSelector('#events article:has-text("echo:hello agents")', { timeout: 10000 });
  await toList(page);
  let release; const held = new Promise((resolve) => { release = resolve; });
  await page.route((url) => url.pathname === '/agents', async (route) => { await held; return route.continue(); });
  await page.reload();
  await page.locator(`#chatList [data-chat="${id}"]`).first().waitFor({ timeout: 15000 });
  await page.click(`#chatList [data-chat="${id}"]`);
  await page.waitForSelector('#events article:has-text("echo:hello agents")', { timeout: 15000 });
  assert.equal(await page.locator('#mode option').count(), 1, 'no modes before GET /agents answers');
  release();
  await page.waitForFunction(() => document.querySelectorAll('#mode option').length > 1, null, { timeout: 15000 });
});

for (const agent of ['claude', 'codex']) {
  test(`PH3 (${agent}): the first read asks only for chats that are not stopped; a stopped chat loads when picked`, { timeout: 120000 }, async (t) => {
    const { page, server } = await phoneOn(t);
    const stopped = await newChat(page, agent);
    await page.fill('#prompt', 'hello old chat'); await page.click('#composer button');
    await page.waitForSelector('#events article:has-text("echo:hello old chat")', { timeout: 10000 });
    const live = await newChat(page, agent === 'claude' ? 'codex' : 'claude');
    await page.fill('#prompt', 'hello live chat'); await page.click('#composer button');
    await page.waitForSelector('#events article:has-text("echo:hello live chat")', { timeout: 10000 });
    assert.equal((await server.desk(`/chat/${stopped}/stop`, 'POST')).status, 200);

    const reads = [];
    page.on('request', (request) => { if (request.url().includes('/chat/events')) reads.push(new URL(request.url())); });
    await page.evaluate(() => localStorage.removeItem('p9-cursor'));
    await page.reload();
    await page.waitForSelector('#events article:has-text("echo:hello live chat")', { timeout: 10000 });
    const first = reads.find((url) => url.searchParams.get('after') === '0'); // not the old page's last poll
    assert.equal(first.searchParams.get('only'), live, 'the first read is narrowed to the chat that is not stopped');
    // The stopped chat has no events yet; picking it reads them, once, up to where the first read stopped.
    assert.equal(reads.some((url) => url.searchParams.get('only') === stopped), false);
    await pick(page, stopped);
    await page.waitForSelector('#events article:has-text("echo:hello old chat")', { timeout: 10000 });
    const history = reads.filter((url) => url.searchParams.get('only') === stopped);
    assert.equal(history.length >= 1, true);
    assert.equal(history[0].searchParams.has('until'), true);
    await pick(page, live);
    await pick(page, stopped);
    await page.waitForSelector('#events article:has-text("echo:hello old chat")');
    assert.equal(reads.filter((url) => url.searchParams.get('only') === stopped).length, history.length, 'a loaded history is not read again');
    assert.equal(await youCount(page, 'hello old chat'), 1);
  });
}

test('the open Plan sheet closes when the phone leaves its chat for the Chats list', { timeout: 120000 }, async (t) => {
  const { page } = await phoneOn(t);
  await newChat(page, 'claude');
  await page.fill('#prompt', 'plan'); await page.click('#composer button');
  await page.waitForSelector('#chips .chip', { timeout: 15000 });
  await page.click('#chips .chip'); await page.waitForSelector('#sheet[open] .plan li');
  await page.evaluate(() => { location.hash = ''; }); // a link away from the chat: route('') returns before render's check
  await page.waitForSelector('#chatList', { state: 'visible' });
  await until(async () => !(await page.evaluate(() => document.querySelector('#sheet').open)), 'the Plan sheet closed with its chat');
  console.log('PASS O308 plan sheet: back on the Chats list, the Plan sheet is closed');
});

// PH4: the plan and the cards an agent pins (pin_card, unpin_card) show on the phone, drawn by the desktop's own strip code.
for (const agent of ['claude', 'codex']) {
  test(`PH4 (${agent}): the phone shows the plan and pinned cards, HTML as text, an unpinned card gone, live and after a reload`, { timeout: 150000 }, async (t) => {
    const { page, server } = await phoneOn(t);
    const id = await newChat(page, agent);
    const send = async (text) => { await page.fill('#prompt', text); await page.click('#composer button'); };
    await send('plan');
    await page.waitForSelector('#pinned .plan li', { state: 'attached', timeout: 15000 });
    assert.deepEqual(await page.locator('#pinned .plan li').allTextContents(), ['✓Read the chat ledger', '▸Pin the plan above the composer', '○Check it on the phone']);
    // P1: no 35vh strip over the chat; one chip row, and a tap opens the plan in a sheet.
    // O311: the chip is the folded plan, the count done and the current step.
    assert.equal(await page.locator('#chips .chip').first().textContent(), 'Plan 1/3 · Pin the plan above the composer ▸');
    await page.click('#chips .chip'); await page.waitForSelector('#sheet[open] .plan li');
    assert.equal(await page.locator('#sheet .plan li').count(), 3);
    // O12: the sheet's Open shows the plan as a page, the finished entry struck through, as the strip draws it.
    await page.click('#sheet [data-open-plan="entries"]');
    const pf = page.frameLocator('#sheetBody .art-host iframe');
    await pf.locator('li', { hasText: 'Check it on the phone' }).waitFor({ timeout: 10000 });
    assert.deepEqual(await pf.locator('li').evaluateAll((ls) => ls.map((l) => [l.textContent.trim(), (l.querySelector(':scope > s, :scope > p > s')?.textContent ?? '').trim()])),
      [['Read the chat ledger', 'Read the chat ledger'], ['Pin the plan above the composer (in progress)', ''], ['Check it on the phone', '']], 'O12: only the finished entry is struck through on the phone');
    await page.keyboard.press('Escape');
    // The agent's own MCP server (P9's) is how it pins; the fake agent hands over the command that starts it.
    await send('mcp');
    let entry;
    await until(async () => (entry = (await server.desk('/chat/events?after=0&only=' + id)).body.events.find((e) => e.data?.content?.text?.startsWith('mcp:'))), 'mcp entry');
    const [mcp] = JSON.parse(entry.data.content.text.slice(4));
    const client = new Client({ name: 'p9-test', version: '1' });
    await client.connect(new StdioClientTransport({ command: mcp.command, args: mcp.args, env: Object.fromEntries(mcp.env.map(({ name, value }) => [name, value])) }));
    t.after(() => client.close());
    const tool = async (name, args) => JSON.parse((await client.callTool({ name, arguments: args })).content[0].text);
    assert.equal((await tool('pin_card', { id: 'status', kind: 'markdown', text: '**Build** green, 3 of 4 checks.\n\n<img src=x onerror="window.pwned=1"> <b>not bold</b>' })).pinned, 'status');
    assert.equal((await tool('pin_card', { id: 'gone', kind: 'checklist', text: '- [ ] never shown' })).pinned, 'gone');
    assert.equal((await tool('unpin_card', { id: 'gone' })).unpinned, 'gone');
    const shown = async () => {
      const card = page.locator('#pinned [data-card="status"]');
      await card.waitFor({ state: 'attached', timeout: 15000 });
      assert.equal(await card.locator('.eyebrow').textContent(), 'status · markdown');
      assert.match(await card.textContent(), /<img src=x onerror="window\.pwned=1"> <b>not bold<\/b>/);
      assert.equal(await card.locator('strong').textContent(), 'Build');
      assert.equal(await page.locator('#pinned img, #pinned b, #pinned script').count(), 0);
      assert.equal(await page.locator('#pinned [data-card="gone"]').count(), 0);
      assert.equal(await page.evaluate(() => window.pwned), undefined);
    };
    await shown();
    if (agent === 'claude') await shot(page, 'phone-plan-card');
    // Live: a pin shows at once, an unpin takes it away; a reload replays the ledger and shows the same strip.
    await tool('pin_card', { id: 'live', kind: 'table', text: '| check | state |\n|---|---|\n| lint | ok |' });
    await page.waitForSelector('#pinned [data-card="live"] table', { state: 'attached', timeout: 15000 });
    await tool('unpin_card', { id: 'live' });
    await page.waitForSelector('#pinned [data-card="live"]', { state: 'detached', timeout: 15000 });
    await page.evaluate(() => localStorage.removeItem('p9-cursor'));
    await page.reload();
    await shown();
    assert.equal(await page.locator('#pinned .plan li').count(), 3);
  });
}

// O37 (threat model row 18): the phone colours a reply's complete code blocks too, and leaves an unknown language plain.
// phone-2 (the plan itself never showed, only the approval buttons): Claude's plan call arrives
// empty and its plan comes after it, in the update and in the approval. The phone shows the plan before any choice is tapped.
// O267 round 4: the daemon keeps an operation's answer and replays it to a retry under the same ID, so a queued message
// refused with turn-running takes a new ID for its next try; under the old one it would get the refusal back for ever.
test('O267: a queued message refused with turn-running tries again under a new operation ID, and goes', { timeout: 120000 }, async (t) => {
  const { page } = await phoneOn(t);
  const id = await newChat(page, 'claude');
  await setOnline(page, false);
  await page.waitForSelector('#stale:not([hidden])');
  await page.fill('#prompt', 'after the turn'); await page.click('#composer button');
  await page.waitForSelector('#queued:not([hidden]) [data-unqueue]', { state: 'attached' });
  const ops = [], at = [];
  await page.route('**/chat/*/prompt', async (route) => {
    ops.push(route.request().headers()['x-p9-op']); at.push(Date.now());
    if (ops.length <= 2) await route.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify({ error: 'turn-running' }) });
    else await route.continue();
  });
  await setOnline(page, true);
  await page.waitForFunction((key) => !localStorage.getItem(key) || localStorage.getItem(key) === '[]', 'p9-queue:' + id, { timeout: 20000 });
  assert.equal(ops.length, 3, 'two refused tries, then one that went: ' + JSON.stringify(ops));
  assert.equal(new Set(ops).size, 3, 'each try after a refusal has its own operation ID: ' + JSON.stringify(ops));
  // Round 4: each fresh ID spends one of the phone's operations, so the waits grow (2 s, then 4 s).
  assert.ok(at[1] - at[0] >= 1900 && at[2] - at[1] >= 3900, `the waits grow: ${at[1] - at[0]} ms, ${at[2] - at[1]} ms`);
  // Round 4: the daemon has the message once.
  await page.waitForSelector('#events article:has-text("echo:after the turn")', { timeout: 10000 });
  await page.waitForTimeout(1500);
  assert.equal(await page.locator('#events article', { hasText: 'echo:after the turn' }).count(), 1, 'one copy in the chat');
  await page.unroute('**/chat/*/prompt');
});

// O267 round 4: storage that refuses the new ID keeps the stored one: the next try uses the ID a reload would use.
// Review 5: as the daemon does, every try under the stored ID gets its recorded refusal back (no copy while storage is full);
// once storage takes writes again, a fresh ID is stored before it is used, and the message goes once.
test('O267: a new operation ID storage refuses is not used; the next try keeps the stored one', { timeout: 120000 }, async (t) => {
  const { page } = await phoneOn(t);
  const id = await newChat(page, 'claude');
  await setOnline(page, false);
  await page.waitForSelector('#stale:not([hidden])');
  await page.fill('#prompt', 'keep my id'); await page.click('#composer button');
  await page.waitForSelector('#queued:not([hidden]) [data-unqueue]', { state: 'attached' });
  const key = 'p9-queue:' + id, stored = await page.evaluate((k) => JSON.parse(localStorage.getItem(k))[0].qid, key);
  await page.evaluate(() => { const set = window.o267set = Storage.prototype.setItem; Storage.prototype.setItem = function (k, value) { if (String(k).startsWith('p9-queue:')) throw new DOMException('full', 'QuotaExceededError'); return set.call(this, k, value); }; });
  const ops = [], kept = [];
  await page.route('**/chat/*/prompt', async (route) => {
    const op = route.request().headers()['x-p9-op']; ops.push(op);
    if (op === stored) return route.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify({ error: 'turn-running' }) });
    kept.push(await page.evaluate((k) => JSON.parse(localStorage.getItem(k) ?? '[]')[0]?.qid, key));
    await route.continue();
  });
  await setOnline(page, true);
  await until(async () => ops.length >= 2, 'two tries while storage is full');
  assert.deepEqual(ops, [stored, stored], 'both tries under the stored ID, each refused as the daemon replays it');
  assert.match(await page.textContent('#composerNote'), /storage is full/);
  assert.equal(await page.locator('#events article', { hasText: 'echo:keep my id' }).count(), 0, 'nothing sent while storage is full');
  await page.evaluate(() => { Storage.prototype.setItem = window.o267set; });
  await page.waitForSelector('#events article:has-text("echo:keep my id")', { timeout: 40000 });
  const fresh = ops.at(-1);
  assert.notEqual(fresh, stored, 'the try that went has a new ID');
  assert.deepEqual(kept, [fresh], 'that ID was in storage before it was used');
  await page.waitForTimeout(1500);
  assert.equal(await page.locator('#events article', { hasText: 'echo:keep my id' }).count(), 1, 'one copy in the chat');
  await page.unroute('**/chat/*/prompt');
});

// O267 review 5: a turn's end wakes the queue itself. On the chat list nothing redraws the chat, and a message refused
// three times (waits 2, 4, then 8 s) goes within a moment of the turn ending, not when its wait runs out.
test('O267: a queued message goes as its chat\'s turn ends, also from the chat list', { timeout: 120000 }, async (t) => {
  const { page, server } = await phoneOn(t);
  const id = await newChat(page, 'claude');
  await call(server, '/chat/' + id + '/prompt', { text: 'slow' });
  await setOnline(page, false);
  await page.waitForSelector('#stale:not([hidden])');
  await page.fill('#prompt', 'wake me'); await page.click('#composer button');
  await page.waitForSelector('#queued:not([hidden]) [data-unqueue]', { state: 'attached' });
  const at = []; let release; const hold = new Promise((res) => { release = res; });
  await page.route('**/chat/*/prompt', async (route) => {
    if (route.request().postDataJSON()?.text !== 'wake me') return route.continue();
    at.push(Date.now());
    if (at.length === 3) await hold; // review 6: this refusal comes back only after the turn has ended
    if (at.length <= 3) await route.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify({ error: 'turn-running' }) });
    else await route.continue();
  });
  await setOnline(page, true);
  await until(async () => at.length === 3, 'three refused tries');
  await page.goBack();
  const ended = Date.now();
  await call(server, '/chat/' + id + '/cancel', {});
  await new Promise((res) => setTimeout(res, 500)); release();
  await until(async () => at.length === 4, 'a try after the turn ended');
  assert.ok(at[3] - ended < 4000, `it went ${at[3] - ended} ms after the turn ended, not after its 8 s wait`);
  await until(async () => (await server.desk('/chat/events?after=0&only=' + id)).body.events.filter((e) => e.type === 'user' && e.data?.text === 'wake me').length === 1, 'delivered, once');
  await until(async () => (await page.evaluate((k) => JSON.parse(localStorage.getItem(k) ?? '[]').length, 'p9-queue:' + id)) === 0, 'and gone from the queue');
  await page.unroute('**/chat/*/prompt');
});

// O267 review 7: a wake that comes while a drain runs (another chat's turn ends) is not held behind that drain's refresh.
// Review 9: chat B is refused three times first, so its own retry is 8 s away; then chat A's message goes out and is held,
// B's turn ends meanwhile, and B's message must go before that 8 s retry could: only the turn end can have sent it. It goes
// while the refresh after A's send has no answer (it used to wait for that refresh first). On the chat list, where no chat
// redraw wakes the queue.
test('O267: a chat whose turn ends during another chat\'s send gets its queued message before that send\'s refresh answers', { timeout: 120000 }, async (t) => {
  const { page, server } = await phoneOn(t);
  const a = await newChat(page, 'claude'), b = await newChat(page, 'claude');
  await call(server, '/chat/' + b + '/prompt', { text: 'slow' });
  await toList(page);
  const tries = []; let releaseA, releaseReads, armed = false, reads = 0;
  const holdA = new Promise((res) => { releaseA = res; }), holdReads = new Promise((res) => { releaseReads = res; });
  await page.route('**/chat/*/prompt', async (route) => {
    const text = route.request().postDataJSON()?.text;
    if (!['slow', 'for b'].includes(text)) return route.continue();
    tries.push([text, Date.now()]);
    if (text === 'for b' && tries.filter(([x]) => x === 'for b').length <= 3) return route.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify({ error: 'turn-running' }) });
    if (text === 'slow') await holdA; // A's message starts a turn that keeps running, so no turn end of A's wakes the queue
    return route.continue().catch(() => {});
  });
  await page.route('**/chat/events*', async (route) => { if (armed) { reads++; await holdReads; } return route.continue().catch(() => {}); });
  const forB = () => tries.filter(([x]) => x === 'for b');
  // A storage event only makes the phone read its queues again; coming back online is what starts a drain.
  await setOnline(page, false);
  await page.evaluate((b) => {
    localStorage.setItem('p9-queue:' + b, JSON.stringify([{ qid: crypto.randomUUID(), text: 'for b' }]));
    dispatchEvent(new StorageEvent('storage', { key: 'p9-queue:' + b })); // the phone reads its queues from storage again
  }, b);
  await setOnline(page, true);
  await until(async () => forB().length >= 2, 'B refused twice (2 s wait)');
  await until(async () => forB().length >= 3, 'B refused three times (4 s wait), so its next wait is 8 s');
  const refused = forB()[2][1];
  await setOnline(page, false);
  await page.evaluate((a) => {
    localStorage.setItem('p9-queue:' + a, JSON.stringify([{ qid: crypto.randomUUID(), text: 'slow' }]));
    dispatchEvent(new StorageEvent('storage', { key: 'p9-queue:' + a }));
  }, a);
  await setOnline(page, true); // B's wait (8 s) is not over, so this drain sends only A's
  await until(async () => tries.some(([x]) => x === 'slow'), 'A asked (and held)');
  await call(server, '/chat/' + b + '/cancel', {});
  const userOf = async (id, text) => (await server.desk('/chat/events?after=0&only=' + id)).body.events.some((e) => e.type === 'user' && e.data?.text === text);
  await until(async () => (await server.desk('/chat/events?after=0&only=' + b)).body.events.some((e) => ['turn-end', 'interrupted', 'stopped'].includes(e.type)), 'B\'s turn ended');
  await page.waitForTimeout(1000); // the phone sees it while A's send is still out
  armed = true; releaseA();
  await until(async () => await userOf(a, 'slow'), 'A sent');
  await until(async () => await userOf(b, 'for b'), 'B sent while every events read after A\'s send has no answer');
  assert.equal(forB().length, 4, 'B asked once more');
  assert.ok(forB()[3][1] - refused < 8000, `B went ${forB()[3][1] - refused} ms after its last refusal, before its own 8 s retry: the turn end woke it`);
  assert.ok(reads >= 1, 'a read was held meanwhile');
  armed = false; releaseReads();
  await until(async () => (await page.evaluate((k) => JSON.parse(localStorage.getItem(k) ?? '[]').length, 'p9-queue:' + b)) === 0, 'and gone from B\'s queue');
  await page.unroute('**/chat/*/prompt'); await page.unroute('**/chat/events*');
});

test('phone-2: the plan approval shows the plan above its choices, and the tool row opens it after', { timeout: 120000 }, async (t) => {
  const { page } = await phoneOn(t);
  await newChat(page, 'claude');
  await page.fill('#prompt', 'plan approve'); await page.click('#composer button');
  const ask = page.locator('#events article[data-kind=approval]');
  await ask.locator('button[data-option="exit-plan-default"]').waitFor({ timeout: 10000 });
  assert.equal(await ask.locator('.ask-plan h1').textContent(), 'Ship the phone plan');
  assert.equal(await ask.locator('.ask-plan li').count(), 2);
  assert.ok(await ask.locator('.ask-plan').isVisible());
  await ask.locator('.ask-plan').scrollIntoViewIfNeeded();
  await page.waitForTimeout(300);
  await shot(page, 'phone-plan-approval');
  await ask.locator('button[data-option="exit-plan-default"]').click();
  await page.waitForSelector('#events article:has-text("plan:exit-plan-default")', { timeout: 10000 });
  // Answered: the plan stays one tap away on the tool row (its update carried it), not drawn again in full.
  assert.equal(await ask.locator('.ask-plan').count(), 0);
  await page.locator('#events article[data-kind=tool] .open-plan, #events article[data-kind=group] .open-plan').first().click();
  await page.waitForSelector('#sheet:has-text("Plan")', { timeout: 10000 });
});

test('Code colours on the phone: a ts, python, json and shell reply coloured in Azure; an unknown language stays plain', { timeout: 120000 }, async (t) => {
  const { page } = await phoneOn(t);
  await newChat(page, 'claude');
  const fence = (lang, code) => '```' + lang + '\n' + code + '\n```\n\n';
  await page.fill('#prompt', 'Four blocks:\n\n' + fence('ts', 'const n: number = 42; // note\nfunction f(x: string) { return "s"; }') + fence('python', 'def f(x):\n    return True')
    + fence('json', '{"a": 1, "ok": null}') + fence('sh', 'pnpm install "./app"  # build') + fence('zz', 'plain = 1'));
  await page.click('#composer button');
  const reply = page.locator('#events article[data-kind=agent]').last();
  await reply.locator('code.language-sh .cc-comment').first().waitFor({ timeout: 15000 });
  await reply.locator('code.language-json .cc-const').first().waitFor({ timeout: 15000 });
  await page.evaluate(() => { const h = document.documentElement; h.classList.add('dark'); h.dataset.theme = 'p9-event-horizon-azure'; });
  const seen = await reply.evaluate((m) => [...m.querySelectorAll('pre code')].map((c) => [c.className, c.querySelectorAll('span').length > 0]));
  assert.deepEqual(seen, [['language-ts', true], ['language-python', true], ['language-json', true], ['language-sh', true], ['language-zz', false]]);
  assert.equal(await reply.locator('code.language-ts .cc-keyword').first().evaluate((s) => getComputedStyle(s).color), 'rgb(183, 122, 255)');
  await page.waitForTimeout(300);
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT phone-code-colours-azure ' + (await page.screenshot()).toString('base64'));
});

// O180: a card pinned while the reader is at the bottom unhides the chip row above the chat; the last line of the reply stays in view.
test('O180: the last reply line stays in view when the pinned chip row appears', { timeout: 150000 }, async (t) => {
  const { page, server } = await phoneOn(t);
  const id = await newChat(page, 'claude');
  // The phone takes one send at a time (a tap while one is on its way is refused), so each send waits until the phone has
  // dropped its p9-sending key: the tap writes it before its first await, and the send's end clears it just before the guard.
  const send = async (text) => {
    await page.fill('#prompt', text); await page.click('#composer button');
    await page.waitForFunction((key) => localStorage.getItem(key) === null, 'p9-sending:' + id, { timeout: 15000 });
  };
  await send('mcp');
  let entry;
  await until(async () => (entry = (await server.desk('/chat/events?after=0&only=' + id)).body.events.find((e) => e.data?.content?.text?.startsWith('mcp:'))), 'mcp entry');
  const [mcp] = JSON.parse(entry.data.content.text.slice(4));
  const client = new Client({ name: 'p9-test', version: '1' });
  await client.connect(new StdioClientTransport({ command: mcp.command, args: mcp.args, env: Object.fromEntries(mcp.env.map(({ name, value }) => [name, value])) }));
  t.after(() => client.close());
  await send(Array.from({ length: 60 }, (_, i) => 'line ' + (i + 1) + ' of a message taller than the phone').join('\n')); // a chat that scrolls
  await send('many steps');
  await page.waitForFunction(() => /All steps done\./.test(document.querySelector('#events')?.lastElementChild?.textContent ?? ''), null, { timeout: 30000 });
  assert.ok(await page.locator('#chips').isHidden(), 'no chip row before the card');
  // The reader is at the bottom: the reply's last line is inside the scroller.
  const gap = () => page.evaluate(() => {
    const body = document.querySelector('#chatBody'), last = document.querySelector('#events').lastElementChild;
    return { below: Math.round(last.getBoundingClientRect().bottom - body.getBoundingClientRect().bottom), fromEnd: Math.round(body.scrollHeight - body.scrollTop - body.clientHeight) };
  });
  await until(async () => (await gap()).fromEnd <= 1, 'at the bottom before the card');
  assert.ok(await page.evaluate(() => { const body = document.querySelector('#chatBody'); return body.scrollHeight > body.clientHeight + 200; }), 'the chat is taller than its scroller');
  await client.callTool({ name: 'pin_card', arguments: { id: 'report', kind: 'markdown', text: 'Worker report: PR #180' } });
  await page.waitForFunction(() => /1 pinned/.test(document.querySelector('#chips')?.textContent ?? ''), null, { timeout: 15000 });
  await page.waitForTimeout(300); // every observer and frame after the chip row shows has run
  const after = await gap();
  assert.ok(after.below <= 1 && after.fromEnd <= 1, 'the last reply line is in view after the chip row shows: ' + JSON.stringify(after));
  // And when the chip row closes again, the reader stays at the bottom.
  await page.click('#chips [data-chip-close]');
  await page.waitForSelector('#chips', { state: 'hidden', timeout: 5000 });
  await page.waitForTimeout(300);
  const closed = await gap();
  assert.ok(closed.below <= 1 && closed.fromEnd <= 1, 'still at the bottom after the chip row hides: ' + JSON.stringify(closed));
});
