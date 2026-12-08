// A phone's /next: the daemon serves /next/ to a signed-in phone, marked so its live store talks to the daemon over HTTP
// (apps/web/src/next/phone-chat.mjs) with the phone's cookie, CSRF token and operation IDs.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { mkdir, writeFile } from 'node:fs/promises';
import { chromium } from '@playwright/test';
import { remoteDaemon, passkeyDevice, enrollDevice, root } from './helpers.mjs';
import { phoneChat } from '../apps/web/src/next/phone-chat.mjs';

const OP = '11111111-2222-4333-8444-555555555555';
const fakeFetch = (answer = () => ({ status: 200, json: async () => ({ ok: true }) })) => {
  const calls = [];
  return { calls, fetch: async (url, init) => { calls.push({ url, ...init }); return answer(url, init); } };
};

test('the phone chat names the shared routes, with the CSRF token and operation ID on writes', async () => {
  const f = fakeFetch();
  let logins = 0;
  const chat = phoneChat({ fetch: f.fetch, csrf: () => 'tok', toLogin: () => logins++ });
  assert.deepEqual(await chat('list', {}), { status: 200, body: { ok: true } });
  assert.equal(f.calls[0].url, '/chat?lists=fresh');
  assert.equal(f.calls[0].method, 'GET');
  assert.deepEqual(f.calls[0].headers, {}, 'a read carries no token');
  const id = '99999999-8888-4777-8666-555555555555';
  await chat('cancel', { op: OP, id });
  const write = f.calls[1];
  assert.equal(write.method, 'POST');
  assert.equal(write.headers['x-p9-csrf'], 'tok');
  assert.equal(write.headers['x-p9-op'], OP, 'the caller\'s operation ID, so a retry is the same operation');
  // Actions /next does not use, a bad operation ID and bad fields are refused before anything is sent.
  for (const [action, body] of [['agentTerminal', { agent: 'claude', action: 'login' }], ['nope', {}], ['cancel', { op: 'x', id }], ['newChatDefaults', { onlyEmpty: true }], ['list', []]])
    assert.deepEqual(await chat(action, body), { status: 400, body: { error: 'request-refused' } }, action);
  assert.equal(f.calls.length, 2);
  assert.equal(logins, 0);
});

test('a phone\'s /next starts without asking the daemon anything it refuses a phone', { timeout: 120000 }, async (t) => {
  const server = await remoteDaemon(t, { setup });
  const created = await server.desk('/chat', 'POST', { provider: 'claude' });
  assert.equal((await server.desk('/chat/' + created.body.conversation + '/prompt', 'POST', { text: 'hello from the desk' })).status, 202);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const device = await passkeyDevice(browser, server, 'next-start-' + Math.random().toString(36).slice(2, 7));
  const session = await enrollDevice(server, device);
  await device.context.addCookies([{ name: 'p9s', value: session.token, url: server.origin, httpOnly: true, secure: true, sameSite: 'Strict' }]);
  await device.context.addInitScript(() => { Object.defineProperty(navigator, 'onLine', { get: () => true, configurable: true }); });
  const { page } = device;
  const errors = [], refused = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('response', (r) => { if (r.status() >= 400) refused.push(r.status() + ' ' + new URL(r.url()).pathname); });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(server.origin + '/next/');
  await page.evaluate((csrf) => sessionStorage.setItem('p9-csrf', csrf), session.csrf);
  refused.length = 0;
  // The card asks for the chat's folder in the same pass as its git, after the store's start reads (profiles).
  const folder = page.waitForResponse((r) => /^\/chat\/[^/]+\/folder$/.test(new URL(r.url()).pathname), { timeout: 30000 });
  await page.reload();
  await page.getByText('echo:hello from the desk', { exact: true }).waitFor({ timeout: 30000 });
  await folder;
  assert.deepEqual(refused, [], 'no read the daemon refuses a phone');
  assert.deepEqual(errors, []);
});

test('the phone chat signs in again on a 401 or a missing token, and a lost write or a cut-off answer is unsure', async () => {
  let logins = 0;
  const id = '99999999-8888-4777-8666-555555555555';
  const none = fakeFetch();
  assert.equal((await phoneChat({ fetch: none.fetch, csrf: () => null, toLogin: () => logins++ })('cancel', { id })).status, 401);
  assert.equal(none.calls.length, 0, 'no write goes out without a token');
  assert.equal(logins, 1);
  const out = fakeFetch(() => ({ status: 401, json: async () => ({ error: 'login-required' }) }));
  assert.equal((await phoneChat({ fetch: out.fetch, csrf: () => 'tok', toLogin: () => logins++ })('list', {})).status, 401);
  assert.equal(logins, 2);
  const lost = phoneChat({ fetch: async () => { throw new TypeError('network'); }, csrf: () => 'tok', toLogin: () => logins++ });
  assert.deepEqual(await lost('cancel', { op: OP, id }), { status: 503, body: { error: 'daemon-unavailable', unsure: true } });
  assert.deepEqual(await lost('list', {}), { status: 503, body: { error: 'daemon-unavailable' } }, 'a read is never unsure');
  const cut = phoneChat({ fetch: async () => ({ status: 202, json: async () => { throw new TypeError('network'); } }), csrf: () => 'tok', toLogin: () => logins++ });
  assert.deepEqual(await cut('cancel', { op: OP, id }), { status: 503, body: { error: 'daemon-unavailable', unsure: true } }, 'a body cut off mid-read is no answer');
  const odd = phoneChat({ fetch: async () => ({ status: 200, json: async () => { throw new SyntaxError('bad'); } }), csrf: () => 'tok', toLogin: () => logins++ });
  assert.deepEqual(await odd('cancel', { op: OP, id }), { status: 200, body: {} }, 'a body that is not JSON is an empty answer');
});

async function setup(paths) {
  await mkdir(path.join(paths.workspace, 'hub'), { recursive: true });
  await writeFile(path.join(paths.workspace, 'hub', 'registry.json'), JSON.stringify({ scripts: [], apps: [], pages: [] }));
  await writeFile(path.join(paths.directory, 'settings.json'), JSON.stringify({ registry: 'hub/registry.json', hub: 'hub', server_host: 'test-server' }));
  return { args: ['--settings', path.join(paths.directory, 'settings.json'), '--acp-override', path.join(root, 'test/fake-acp-agent.mjs')] };
}

test('a signed-in phone opens /next on the daemon and chats with the real agent', { timeout: 120000 }, async (t) => {
  const server = await remoteDaemon(t, { setup });
  const created = await server.desk('/chat', 'POST', { provider: 'claude' });
  assert.equal(created.status, 201, created.text);
  const id = created.body.conversation;
  assert.equal((await server.desk('/chat/' + id + '/prompt', 'POST', { text: 'hello from the desk' })).status, 202);

  const browser = await chromium.launch();
  t.after(() => browser.close());
  // No session: the page is not served; a browser opening it goes to the login page.
  const stranger = await browser.newPage();
  await stranger.goto(server.origin + '/next/');
  assert.equal(new URL(stranger.url()).pathname, '/login');

  const device = await passkeyDevice(browser, server, 'next-phone-' + Math.random().toString(36).slice(2, 7));
  const session = await enrollDevice(server, device);
  await device.context.addCookies([{ name: 'p9s', value: session.token, url: server.origin, httpOnly: true, secure: true, sameSite: 'Strict' }]);
  // No network in the dev space, so Chromium reports navigator.onLine false: the page is told it is online.
  await device.context.addInitScript(() => { Object.defineProperty(navigator, 'onLine', { get: () => true, configurable: true }); });
  const served = await server.remote('/next/', { session });
  assert.equal(served.status, 200);
  assert.match(served.text, /<meta name="p9-remote" content="1">/);
  assert.doesNotMatch(served.text, /<script(?![^>]*\ssrc=)[^>]*>/i, 'no inline script: the phone\'s CSP is script-src \'self\'');

  const { page } = device;
  const refused = [];
  page.on('console', (m) => { if (/Content Security Policy|Refused to/i.test(m.text())) refused.push(m.text()); });
  await page.goto(server.origin + '/next/');
  await page.evaluate((csrf) => sessionStorage.setItem('p9-csrf', csrf), session.csrf);
  await page.reload();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByText('echo:hello from the desk', { exact: true }).waitFor({ timeout: 30000 })
    .catch(async (e) => { throw new Error(e.message + '\ntext: ' + (await page.locator('body').innerText().catch((x) => x.message)).slice(0, 600)); });
  const box = page.locator('[data-slot="chat-dock"] textarea').first();
  await box.fill('hello from the phone');
  await box.press('Enter');
  await page.getByText('echo:hello from the phone', { exact: true }).waitFor({ timeout: 30000 });
  assert.deepEqual(refused, []);
});

const shot = async (page, name) => { await page.waitForTimeout(300); const png = await page.screenshot({ type: 'png' }); if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT ' + name + ' ' + png.toString('base64')); };

test('the phone\'s Usage switch opens /next, and its Back returns to the phone page', { timeout: 120000 }, async (t) => {
  const server = await remoteDaemon(t, { setup });
  const created = await server.desk('/chat', 'POST', { provider: 'claude' });
  assert.equal((await server.desk('/chat/' + created.body.conversation + '/prompt', 'POST', { text: 'hello from the desk' })).status, 202);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const device = await passkeyDevice(browser, server, 'next-switch-' + Math.random().toString(36).slice(2, 7));
  const session = await enrollDevice(server, device);
  await device.context.addCookies([{ name: 'p9s', value: session.token, url: server.origin, httpOnly: true, secure: true, sameSite: 'Strict' }]);
  await device.context.addInitScript(() => { Object.defineProperty(navigator, 'onLine', { get: () => true, configurable: true }); });
  const { page } = device;
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(server.origin + '/phone/');
  await page.evaluate((csrf) => sessionStorage.setItem('p9-csrf', csrf), session.csrf);
  await page.reload();
  await page.locator('nav [data-nav="usage"]').click();
  const use = page.getByRole('button', { name: 'Use the new Chat screen', exact: true });
  await use.scrollIntoViewIfNeeded();
  await shot(page, 'phone-usage-switch');
  await use.click();
  await page.waitForURL((u) => u.pathname === '/next/');
  await page.getByText('echo:hello from the desk', { exact: true }).waitFor({ timeout: 30000 });
  await shot(page, 'phone-next-chat');
  // While it is on, the phone page (where a sign-in lands) opens /next.
  await page.goto(server.origin + '/phone/');
  await page.waitForURL((u) => u.pathname === '/next/');
  // Dev is where a phone looks for Terminal: its placeholder has the way back.
  await page.getByText('Dev', { exact: true }).first().click();
  const back = page.getByRole('button', { name: 'Back to the old screen', exact: true });
  await back.waitFor({ timeout: 5000 });
  await shot(page, 'phone-next-back');
  await back.click();
  await page.waitForURL((u) => u.pathname === '/phone/');
  await page.locator('nav [data-nav="terminal"]').waitFor();
  assert.equal(new URL(page.url()).pathname, '/phone/', 'off again: the phone page stays');
  assert.equal(await page.evaluate(() => localStorage.getItem('p9-next-chat')), null);
});

test('a phone\'s /next hides what only the desktop can do, and its message box keeps its width', { timeout: 120000 }, async (t) => {
  const server = await remoteDaemon(t, { setup });
  const created = await server.desk('/chat', 'POST', { provider: 'claude' });
  assert.equal((await server.desk('/chat/' + created.body.conversation + '/prompt', 'POST', { text: 'hello from the desk' })).status, 202);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const device = await passkeyDevice(browser, server, 'next-hide-' + Math.random().toString(36).slice(2, 7));
  const session = await enrollDevice(server, device);
  await device.context.addCookies([{ name: 'p9s', value: session.token, url: server.origin, httpOnly: true, secure: true, sameSite: 'Strict' }]);
  await device.context.addInitScript(() => { Object.defineProperty(navigator, 'onLine', { get: () => true, configurable: true }); });
  const { page } = device;
  const asked = [];
  page.on('request', (r) => asked.push(new URL(r.url()).pathname));
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(server.origin + '/next/');
  await page.evaluate((csrf) => sessionStorage.setItem('p9-csrf', csrf), session.csrf);
  await page.reload();
  await page.getByText('echo:hello from the desk', { exact: true }).waitFor({ timeout: 30000 });
  // The message box: its text has most of the row, the model pick and Send go under it.
  const box = page.locator('[data-slot="chat-dock"] textarea').first();
  assert.ok((await box.boundingBox()).width >= 250, 'the message box keeps a usable width at 390 px');
  await shot(page, 'phone-next-composer');
  // Continue on phone is the desktop's: no Phone button on the phone.
  assert.equal(await page.locator('[data-slot="phone-button"]').count(), 0);
  // The card: no Git or Usage, in it or in its checklist, and no New macro.
  await page.getByRole('button', { name: 'Open workspace panels', exact: true }).click();
  await page.getByRole('button', { name: 'Show in this card', exact: true }).first().click();
  const checklist = page.getByRole('menuitemcheckbox');
  await checklist.first().waitFor();
  const items = await checklist.allInnerTexts();
  assert.ok(items.some((x) => /Macros/.test(x)), items.join('|'));
  assert.ok(!items.some((x) => /^(Git|Usage)/.test(x.trim())), items.join('|'));
  await shot(page, 'phone-next-card');
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('[data-slot="macro-card"]').getByRole('button', { name: 'New', exact: true }).count(), 0);
  await page.keyboard.press('Escape'); // the card's drawer, after its checklist
  // A chat's menu: no Pin and no Open to questions (the daemon answers a phone desktop-only).
  await page.getByRole('button', { name: 'Open threads sidebar', exact: true }).click();
  await page.getByRole('button', { name: /^More for /, includeHidden: false }).first().click({ force: true });
  await page.getByRole('menuitem', { name: /Rename/ }).waitFor();
  assert.equal(await page.getByRole('menuitem', { name: /^(Pin|Unpin)$/ }).count(), 0);
  assert.equal(await page.getByRole('menuitem', { name: /to questions/ }).count(), 0);
  await shot(page, 'phone-next-menu');
  assert.ok(!asked.some((p) => /\/(askable|pin)$/.test(p)), asked.join(' '));
});

test('a phone\'s Settings shows only General, with what a phone can use, and asks the daemon nothing it refuses', { timeout: 120000 }, async (t) => {
  const server = await remoteDaemon(t, { setup });
  const created = await server.desk('/chat', 'POST', { provider: 'claude' });
  assert.equal((await server.desk('/chat/' + created.body.conversation + '/prompt', 'POST', { text: 'hello from the desk' })).status, 202);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const device = await passkeyDevice(browser, server, 'next-set-' + Math.random().toString(36).slice(2, 7));
  const session = await enrollDevice(server, device);
  await device.context.addCookies([{ name: 'p9s', value: session.token, url: server.origin, httpOnly: true, secure: true, sameSite: 'Strict' }]);
  await device.context.addInitScript(() => { Object.defineProperty(navigator, 'onLine', { get: () => true, configurable: true }); });
  const { page } = device;
  const errors = [];
  let watch = false; const refused = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('response', (r) => { if (watch && r.status() >= 400) refused.push(r.status() + ' ' + new URL(r.url()).pathname); });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(server.origin + '/next/');
  await page.evaluate((csrf) => sessionStorage.setItem('p9-csrf', csrf), session.csrf);
  await page.reload();
  await page.getByText('echo:hello from the desk', { exact: true }).waitFor({ timeout: 30000 });
  await page.getByRole('button', { name: 'Open threads sidebar', exact: true }).click();
  watch = true;
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  const win = page.locator('[data-slot="settings-window"]');
  await win.getByText('Reload window').waitFor();
  // Only General: no list of pages that would each say there is nothing to set.
  assert.equal(await win.getByRole('navigation', { name: 'Settings pages' }).count(), 0);
  assert.equal(await win.getByText('Nothing to set here in this window.').count(), 0);
  // The docs are a plain link (no window bridge to open them), and the old screen is the phone page.
  const docs = win.getByRole('link', { name: 'P9 docs on GitHub' });
  assert.equal(await docs.getAttribute('href'), 'https://github.com/JudgeBreddd/P9#readme');
  assert.equal(await docs.getAttribute('target'), '_blank');
  await win.getByRole('button', { name: 'Back to the old screen' }).waitFor();
  // The section has the window's width, not half of it beside a page list.
  assert.ok((await win.locator('section[aria-label="General"]').boundingBox()).width >= 280, 'General has the width');
  await shot(page, 'phone-next-settings');
  assert.deepEqual(refused, [], 'Settings asked nothing the daemon refuses a phone');
  assert.deepEqual(errors, []);
});
