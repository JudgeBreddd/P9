// A phone's /next: the daemon serves /next/ to a signed-in phone, marked so its live store talks to the daemon over HTTP
// (apps/web/src/next/phone-chat.mjs) with the phone's cookie, CSRF token and operation IDs.
import { createHash } from 'node:crypto';
import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { chromium } from '@playwright/test';
import { remoteDaemon, passkeyDevice, enrollDevice, root } from './helpers.mjs';
import { sticksOut } from './next-live-shared.mjs';
import { beforeLogin, cantKeep, keepUnsaved, phoneChat, shownChat, toLogin } from '../apps/web/src/next/phone-chat.mjs';
import { csrfToken } from '../apps/web/src/csrf.mjs';
import { fileImageError } from '../apps/web/src/helpers.mjs';
import { WIZ_ERR } from '../apps/web/src/wiz-err.mjs';
import { FRONT_NAME } from '../apps/server/agents.mjs';
import { Client } from '../node_modules/.pnpm/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js';
import { StdioClientTransport } from '../node_modules/.pnpm/node_modules/@modelcontextprotocol/sdk/dist/esm/client/stdio.js';
import { fileText, fileTextIs } from './file-text.mjs';

const OP = '11111111-2222-4333-8444-555555555555';
const fakeFetch = (answer = () => ({ status: 200, json: async () => ({ ok: true }) })) => {
  const calls = [];
  return { calls, fetch: async (url, init) => { calls.push({ url, ...init }); return answer(url, init); } };
};

// Closes every notice, by its slot: Close is hidden from a role lookup until the stack is opened.
const closeNotices = async (page) => { const up = page.locator('[data-slot="toast-content"]'); for (const end = Date.now() + 15000; await up.count();) { if (Date.now() > end) assert.fail('still up: ' + (await up.allInnerTexts()).join(' | ')); await page.locator('[data-slot="toast-close"]').evaluateAll((l) => l[0]?.click()); await page.waitForTimeout(600); } };

test('the phone chat names the shared routes, with the CSRF token and operation ID on writes', async () => {
  const f = fakeFetch();
  let logins = 0;
  const chat = phoneChat({ fetch: f.fetch, csrf: () => 'tok', toLogin: () => logins++ });
  assert.deepEqual(await chat('list', {}), { status: 200, body: { ok: true } });
  assert.equal(f.calls[0].url, '/chat?lists=fresh');
  assert.equal(f.calls[0].method, 'GET');
  assert.deepEqual(f.calls[0].headers, {}, 'a read carries no token');
  // Provider profiles: the desktop's list; from a linked machine whose older P9 answers a phone 404, their names alone.
  await chat('profiles', {});
  assert.equal(f.calls.pop().url, '/profiles');
  const asked = [], older = phoneChat({ csrf: () => 'tok', fetch: async (url) => { asked.push(url); return new Response(JSON.stringify({ profiles: [] }), { status: url === '/profiles' ? 404 : 200 }); } });
  assert.deepEqual([await older('profiles', {}), asked], [{ status: 200, body: { profiles: [] } }, ['/profiles', '/profiles/names']]);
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
  const { device, session } = await signedIn(t, server, 'next-start');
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

test('before an update: what was kept is not named; a write that failed and what only the user can save are', async () => {
  const left = [() => 'the commit message you are writing', () => null], keep = [async () => [true, [undefined]], () => undefined];
  const full = [() => { throw new Error('quota'); }, async () => [true, [false]]];
  try {
    for (const k of keep) beforeLogin.add(k);
    assert.deepEqual(await keepUnsaved(), []);
    for (const l of left) cantKeep.add(l);
    assert.deepEqual(await keepUnsaved(), ['the commit message you are writing']);
    for (const f of full) { beforeLogin.add(f); assert.equal((await keepUnsaved()).length, 2); beforeLogin.delete(f); }
  } finally { for (const x of [...keep, ...full]) beforeLogin.delete(x); for (const l of left) cantKeep.delete(l); }
});

test('the phone chat\'s sign-in hands back the chat on screen, only an exact chat id, after what is unsaved is kept', async () => {
  const was = globalThis.location, went = [];
  globalThis.location = { replace: (url) => went.push(url) };
  try {
    for (const id of ['aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee', null, '../x#chat=evil']) { shownChat.id = id; await toLogin(); }
    // A keeper's write is waited for, and one that throws does not stop the sign-in.
    let wrote = false;
    const slow = () => new Promise((resolve) => setTimeout(() => { wrote = true; resolve(); }, 20)), bad = () => { throw new Error('x'); };
    beforeLogin.add(slow); beforeLogin.add(bad);
    try { const going = toLogin(); assert.equal(went.length, 3, 'not gone before the write'); await going; } finally { beforeLogin.delete(slow); beforeLogin.delete(bad); }
    assert.deepEqual([wrote, went.length], [true, 4]);
  } finally { globalThis.location = was; shownChat.id = null; }
  assert.deepEqual(went, ['/login#chat=aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee', '/login', '/login', '/login']);
});

test('the phone chat signs in again on a 401 or a missing token, a lost write or a cut-off answer is unsure, and a locked device is a plain refusal', async () => {
  let logins = 0;
  const id = '99999999-8888-4777-8666-555555555555';
  const none = fakeFetch();
  assert.equal((await phoneChat({ fetch: none.fetch, csrf: () => null, toLogin: () => logins++ })('cancel', { id })).status, 401);
  assert.equal(none.calls.length, 0, 'no write goes out without a token');
  assert.equal(logins, 1);
  const out = fakeFetch(() => ({ status: 401, json: async () => ({ error: 'login-required' }) }));
  assert.equal((await phoneChat({ fetch: out.fetch, csrf: () => 'tok', toLogin: () => logins++ })('list', {})).status, 401);
  assert.equal(logins, 1, 'the caller has the 401 first');
  await new Promise((resolve) => setTimeout(resolve));
  assert.equal(logins, 2);
  const lost = phoneChat({ fetch: async () => { throw new TypeError('network'); }, csrf: () => 'tok', toLogin: () => logins++ });
  assert.deepEqual(await lost('cancel', { op: OP, id }), { status: 503, body: { error: 'daemon-unavailable', unsure: true } });
  assert.deepEqual(await lost('list', {}), { status: 503, body: { error: 'daemon-unavailable' } }, 'a read is never unsure');
  const cut = phoneChat({ fetch: async () => ({ status: 202, json: async () => { throw new TypeError('network'); } }), csrf: () => 'tok', toLogin: () => logins++ });
  assert.deepEqual(await cut('cancel', { op: OP, id }), { status: 503, body: { error: 'daemon-unavailable', unsure: true } }, 'a body cut off mid-read is no answer');
  const odd = phoneChat({ fetch: async () => ({ status: 200, json: async () => { throw new SyntaxError('bad'); } }), csrf: () => 'tok', toLogin: () => logins++ });
  assert.deepEqual(await odd('cancel', { op: OP, id }), { status: 200, body: {} }, 'a body that is not JSON is an empty answer');
  // A locked device (423, answered in front of the daemon's operations): a plain refusal, so the send is back in its box;
  // nothing ran, so the next send under a new ID arrives once. Not unsure and no sign-in.
  const before = logins, locked = phoneChat({ fetch: async () => ({ status: 423, json: async () => ({ error: 'locked' }) }), csrf: () => 'tok', toLogin: () => logins++ });
  assert.deepEqual(await locked('cancel', { op: OP, id }), { status: 423, body: { error: 'locked' } });
  await new Promise((resolve) => setTimeout(resolve));
  assert.equal(logins, before);
});

test('a reopened phone app (no tab storage) still has its CSRF token for 7 days, so a write does not sign it out', (t) => {
  const store = () => { const m = new Map(); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) }; };
  const was = { sessionStorage: globalThis.sessionStorage, localStorage: globalThis.localStorage };
  // A global missing before is deleted again, not left as an undefined property.
  t.after(() => { for (const [k, v] of Object.entries(was)) if (v === undefined) delete globalThis[k]; else globalThis[k] = v; });
  Object.assign(globalThis, { sessionStorage: store(), localStorage: store() });
  assert.equal(csrfToken(), null, 'no token anywhere');
  // The app swiped away and opened again: the tab's copy is gone, the login's kept copy is read and put back in the tab.
  localStorage.setItem('p9-csrf', JSON.stringify({ token: 'kept', at: Date.now() - 6 * 24 * 3600e3 }));
  assert.equal(csrfToken(), 'kept');
  assert.equal(sessionStorage.getItem('p9-csrf'), 'kept');
  // The tab's own copy wins; a kept one past a session's 7 days, or one that is not JSON, is no token.
  sessionStorage.setItem('p9-csrf', 'tab');
  assert.equal(csrfToken(), 'tab');
  sessionStorage.removeItem('p9-csrf');
  localStorage.setItem('p9-csrf', JSON.stringify({ token: 'old', at: Date.now() - 8 * 24 * 3600e3 }));
  assert.equal(csrfToken(), null);
  localStorage.setItem('p9-csrf', '{not json');
  assert.equal(csrfToken(), null);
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
  assert.ok(served.text.includes('<meta name="p9-host" content="' + os.hostname().replace(/[^\w.-]/g, '') + '">'), 'the Workspace card names this machine by its hostname');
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
// Light, then back to dark for the plain name.
const both = async (page, name) => {
  await page.evaluate(() => document.documentElement.classList.remove('dark')); await shot(page, name + '-light');
  await page.evaluate(() => document.documentElement.classList.add('dark')); await shot(page, name);
};

test('the old phone addresses open /next: a bare /, /phone/ (where the installed app and a sign-in land), and a #chat= link with its chat', { timeout: 120000 }, async (t) => {
  const server = await remoteDaemon(t, { setup });
  const created = await server.desk('/chat', 'POST', { provider: 'claude' });
  assert.equal((await server.desk('/chat/' + created.body.conversation + '/prompt', 'POST', { text: 'hello from the desk' })).status, 202);
  const { device, session } = await signedIn(t, server, 'next-switch');
  const { page } = device;
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(server.origin + '/next/');
  await page.evaluate((csrf) => sessionStorage.setItem('p9-csrf', csrf), session.csrf);
  for (const at of ['/', '/phone', '/phone/']) {
    await page.goto(server.origin + at);
    await page.waitForURL((u) => u.pathname === '/next/');
  }
  await page.getByText('echo:hello from the desk', { exact: true }).waitFor({ timeout: 30000 });
  await shot(page, 'phone-next-chat');
  // A Continue-on-phone link or bookmark from before keeps its chat through the move.
  await page.goto(server.origin + '/phone/#chat=' + created.body.conversation);
  await page.waitForURL((u) => u.pathname === '/next/' && u.hash === '#chat=' + created.body.conversation);
  await page.getByText('echo:hello from the desk', { exact: true }).waitFor({ timeout: 30000 });
  // There is no old screen to go back to.
  await page.getByRole('button', { name: 'Open threads sidebar', exact: true }).click();
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.locator('[data-slot="settings-window"]').getByText('Reload window').waitFor();
  assert.equal(await page.getByRole('button', { name: 'Back to the old screen' }).count(), 0);
});

test('a phone\'s /next hides what only the desktop can do, and its message box keeps its width', { timeout: 120000 }, async (t) => {
  const server = await remoteDaemon(t, { setup });
  const created = await server.desk('/chat', 'POST', { provider: 'claude' });
  assert.equal((await server.desk('/chat/' + created.body.conversation + '/prompt', 'POST', { text: 'hello from the desk' })).status, 202);
  const { device, session } = await signedIn(t, server, 'next-hide');
  const { page } = device;
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(server.origin + '/next/');
  await page.evaluate((csrf) => sessionStorage.setItem('p9-csrf', csrf), session.csrf);
  await page.reload();
  await page.getByText('echo:hello from the desk', { exact: true }).waitFor({ timeout: 30000 });
  // The message box: its text has most of the row, the model pick and Send go under it.
  const box = page.locator('[data-slot="chat-dock"] textarea').first();
  assert.ok((await box.boundingBox()).width >= 250, 'the message box keeps a usable width at 390 px');
  await shot(page, 'phone-next-composer');
  // The clock is the phone's too: it sets, changes and removes scheduled prompts as the desktop does.
  assert.equal(await page.locator('[data-slot="chat-dock"]').getByRole('button', { name: 'Schedule a prompt' }).count(), 1);
  // Continue on phone is the desktop's: no Phone button on the phone.
  assert.equal(await page.locator('[data-slot="phone-button"]').count(), 0);
  // The card: Git is in its checklist and Usage is not. This chat is in no project, so its macros have no New.
  await page.getByRole('button', { name: 'Open workspace panels', exact: true }).click();
  await page.getByRole('button', { name: 'Show in this card', exact: true }).first().click();
  const checklist = page.getByRole('menuitemcheckbox');
  await checklist.first().waitFor();
  const items = await checklist.allInnerTexts();
  assert.ok(items.some((x) => /Macros/.test(x)), items.join('|'));
  assert.ok(items.some((x) => /^Git/.test(x.trim())), items.join('|'));
  assert.ok(!items.some((x) => /^Usage/.test(x.trim())), items.join('|'));
  await shot(page, 'phone-next-card');
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('[data-slot="macro-card"]').getByRole('button', { name: 'New', exact: true }).count(), 0);
  await page.keyboard.press('Escape'); // the card's drawer, after its checklist
  const sidebar = page.getByRole('button', { name: 'Open threads sidebar', exact: true });
  await sidebar.click();
  const more = page.getByRole('button', { name: /^More for / }).first();
  const item = (name) => page.getByRole('menuitem', { name, exact: true });
  const openMenu = async () => {
    await more.click({ force: true });
    await item('Rename…').waitFor();
  };
  await openMenu();
  await item('Pin').waitFor({ timeout: 5000 });
  await item('Open to questions').waitFor({ timeout: 5000 });
  for (const colorScheme of ['light', 'dark']) {
    await page.emulateMedia({ colorScheme });
    await shot(page, 'phone-next-menu-' + colorScheme);
  }

  const id = created.body.conversation;
  const conversation = async () => (await server.desk('/chat')).body.conversations.find((chat) => chat.id === id);
  const toggle = async (name, route, field, on, confirmation) => {
    const result = page.waitForResponse((r) => r.url() === server.origin + '/chat/' + id + '/' + route && r.request().method() === 'POST');
    await item(name).click();
    assert.equal((await result).status(), 200);
    assert.equal(Boolean((await conversation())[field]), on);
    await item(name).waitFor({ state: 'hidden' });
    if (confirmation) {
      await page.locator('[data-slot="row-note"]').getByText(confirmation).waitFor();
      await sidebar.click();
    }
    await openMenu();
  };
  await toggle('Pin', 'pin', 'pinned', true);
  await toggle('Unpin', 'pin', 'pinned', false);
  await toggle('Open to questions', 'askable', 'askable', true, /is open to questions/);
  await toggle('Close to questions', 'askable', 'askable', false, /no longer takes questions/);
  await item('Open to questions').waitFor();
});

test('a phone\'s Settings has every page but Dev Focus, with what a phone can use (Who may start workers, no Pets), and asks the daemon nothing it refuses', { timeout: 120000 }, async (t) => {
  const server = await remoteDaemon(t, { setup });
  const created = await server.desk('/chat', 'POST', { provider: 'claude' });
  assert.equal((await server.desk('/chat/' + created.body.conversation + '/prompt', 'POST', { text: 'hello from the desk' })).status, 202);
  const { device, session } = await signedIn(t, server, 'next-set');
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
  // Every page but Dev Focus, which holds only a computer's own switches.
  const go = (name) => win.getByRole('navigation', { name: 'Settings pages' }).getByRole('button', { name, exact: true }).click();
  assert.deepEqual(await win.getByRole('navigation', { name: 'Settings pages' }).getByRole('button').allTextContents(), ['General', 'Chat Focus', 'Skills', 'Git', 'Bento', 'Alerts', 'Remote Connect']);
  assert.equal(await win.getByText('Nothing to set here in this window.').count(), 0);
  // The docs are a plain link (no window bridge to open them); there is no old screen to go back to.
  const docs = win.getByRole('link', { name: 'P9 docs on GitHub' });
  assert.equal(await docs.getAttribute('href'), 'https://github.com/JudgeBreddd/P9/blob/main/docs/guide.md');
  assert.equal(await docs.getAttribute('target'), '_blank');
  assert.equal(await win.getByRole('button', { name: 'Back to the old screen' }).count(), 0);
  // The section has the window's width, not half of it beside the page list.
  assert.ok((await win.locator('section[aria-label="General"]').boundingBox()).width >= 280, 'General has the width');
  await shot(page, 'phone-next-settings');
  // Your machines links to its part of the guide the same way.
  await go('Remote Connect');
  const linking = win.getByRole('link', { name: 'How to link a machine' });
  await linking.waitFor();
  assert.equal(await linking.getAttribute('href'), 'https://github.com/JudgeBreddd/P9/blob/main/docs/guide.md#your-machines');
  assert.equal(await linking.getAttribute('target'), '_blank');
  await go('Chat Focus');
  // Who may start workers: read from the daemon and saved to it from the phone. No Pets: a phone keeps none.
  const deleg = win.locator('[data-slot="settings-workers"]');
  const who = deleg.getByRole('button', { name: 'Who may start workers' });
  await page.waitForFunction(() => document.querySelector('[data-slot="settings-workers"] [aria-label="Who may start workers"]')?.hasAttribute('disabled') === false, null, { timeout: 10000 });
  await who.scrollIntoViewIfNeeded();
  await shot(page, 'phone-next-settings-workers');
  await who.click();
  await page.getByRole('menuitemradio', { name: 'Agent decides', exact: true }).click();
  await page.waitForFunction(() => document.querySelector('[data-slot="settings-workers"] [aria-label="Who may start workers"]')?.getAttribute('data-value') === 'agent', null, { timeout: 10000 });
  assert.equal((await server.desk('/delegation')).body.start, 'agent', 'the phone\'s change reached the daemon');
  // No worker rows: the one pick is all there is.
  assert.equal(await deleg.getByRole('button').count(), 1);
  assert.equal(await win.locator('[data-slot="settings-delegation"]').count(), 0, 'the phone still has a Delegation section');
  assert.equal(await win.getByText('Pets', { exact: true }).count(), 0);
  // Asks: the phone reads the daemon's switch and turns it on and off, as the desktop's Chat Focus page does.
  const asks = win.getByRole('checkbox', { name: 'Agents can ask without stopping' });
  const was = (await server.desk('/asks')).body.on;
  const reaches = async (want) => { for (let i = 0; i < 50 && (await server.desk('/asks')).body.on !== want; i++) await new Promise((r) => setTimeout(r, 200)); };
  await asks.scrollIntoViewIfNeeded();
  await asks.click();
  await reaches(!was);
  assert.equal((await server.desk('/asks')).body.on, !was, 'the phone turned Asks ' + (was ? 'off' : 'on'));
  await shot(page, 'phone-next-settings-asks');
  await asks.click();
  await reaches(was);
  assert.equal((await server.desk('/asks')).body.on, was, 'and back');
  // the keep-warm switch under it, through the phone's own route. It is greyed while Asks are off.
  if (!was) { await asks.click(); await reaches(true); }
  const warm = win.getByRole('checkbox', { name: 'Keep long chats warm while they wait on you' });
  await warm.scrollIntoViewIfNeeded();
  for (const look of ['light', 'dark']) {
    await page.evaluate((d) => document.documentElement.classList.toggle('dark', d), look === 'dark');
    await shot(page, `phone-next-settings-keep-warm-${look}`);
  }
  await warm.click();
  for (let i = 0; i < 50 && (await server.desk('/asks')).body.warm !== false; i++) await new Promise((r) => setTimeout(r, 200));
  assert.equal((await server.desk('/asks')).body.warm, false, 'the phone turned keep-warm off');
  await warm.click();
  for (let i = 0; i < 50 && (await server.desk('/asks')).body.warm === false; i++) await new Promise((r) => setTimeout(r, 200));
  assert.equal((await server.desk('/asks')).body.warm, undefined, 'and on again');
  if (!was) { await asks.click(); await reaches(false); }
  // Suggest my next message, the same way.
  const guess = win.getByRole('checkbox', { name: 'Suggest my next message', exact: true });
  assert.equal(await guess.isChecked(), true, 'on by default');
  await guess.scrollIntoViewIfNeeded();
  await guess.click();
  for (let i = 0; i < 50 && (await server.desk('/next-message')).body.on; i++) await new Promise((r) => setTimeout(r, 200));
  assert.equal((await server.desk('/next-message')).body.on, false, 'the phone turned it off');
  await win.getByText('Suggest my next message', { exact: true }).scrollIntoViewIfNeeded();
  // Codex's own switch: off until turned on, and neither changes the other.
  const codex = win.getByRole('checkbox', { name: 'Suggest my next message in Codex chats' });
  assert.equal(await codex.isChecked(), false, 'off by default');
  await codex.click();
  for (let i = 0; i < 50 && !(await server.desk('/next-message')).body.codex; i++) await new Promise((r) => setTimeout(r, 200));
  assert.deepEqual((await server.desk('/next-message')).body, { on: false, codex: true }, 'the phone turned it on');
  await shot(page, 'phone-next-settings-guess');
  assert.deepEqual(refused, [], 'Settings asked nothing the daemon refuses a phone');
  assert.deepEqual(errors, []);
});

test('a phone shows the front chat\'s headset on its row, its header and the button that opens it, and its switch in Settings', { timeout: 120000 }, async (t) => {
  const server = await remoteDaemon(t, { setup });
  assert.equal((await server.desk('/front/setting', 'POST', { on: true })).status, 200);
  const made = await server.desk('/chat', 'POST', { provider: 'claude', front: true, title: FRONT_NAME });
  assert.equal(made.status, 201, JSON.stringify(made.body));
  assert.equal((await server.desk('/chat/' + made.body.conversation + '/prompt', 'POST', { text: 'hello from the desk' })).status, 202);
  const { device, session } = await signedIn(t, server, 'next-front');
  const { page } = device;
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(server.origin + '/next/');
  await page.evaluate((csrf) => sessionStorage.setItem('p9-csrf', csrf), session.csrf);
  await page.reload();
  await page.getByText('echo:hello from the desk', { exact: true }).waitFor({ timeout: 30000 });
  await page.locator('[data-slot="chat-front"]').waitFor({ timeout: 10000 });
  await shot(page, 'phone-front-header');
  await page.getByRole('button', { name: 'Open threads sidebar', exact: true }).click();
  await page.locator('[data-slot="thread-front"]').waitFor({ timeout: 10000 });
  await page.waitForFunction((name) => document.querySelector('[data-slot="front-button"]')?.getAttribute('aria-label') === 'Open ' + name, FRONT_NAME, { timeout: 10000 });
  await shot(page, 'phone-front-row');
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('navigation', { name: 'Settings pages' }).getByRole('button', { name: 'Chat Focus', exact: true }).click();
  const box = page.locator('[data-slot="settings-window"]').getByRole('checkbox', { name: FRONT_NAME, exact: true });
  await box.waitFor({ timeout: 10000 });
  await box.scrollIntoViewIfNeeded();
  assert.equal(await box.isChecked(), true);
  await shot(page, 'phone-front-switch');
  const wake = page.locator('[data-slot="settings-window"]').getByRole('checkbox', { name: `Let ${FRONT_NAME} wake stopped chats` });
  assert.equal(await wake.isChecked(), true, 'on from the start');
  await wake.click();
  for (let i = 0; i < 100 && (await server.desk('/front')).body.wake !== false; i++) await new Promise((r) => setTimeout(r, 50));
  assert.equal((await server.desk('/front')).body.wake, false);
  await page.waitForFunction((el) => el.getAttribute('aria-checked') !== 'true' && !el.checked, await wake.elementHandle());
  await wake.scrollIntoViewIfNeeded();
  await shot(page, 'phone-front-wake');
  await page.locator('[data-slot="settings-front-prompt"][data-prompt="front"]').click();
  const pop = page.locator('[data-slot="front-prompt-pop"]');
  // A long prompt in a screen the keyboard has halved: the text scrolls, and every button stays on screen.
  const inView = async (at) => { const b = await at.boundingBox(), v = page.viewportSize(); assert.ok(b && b.y >= 0 && b.x >= 0 && b.y + b.height <= v.height && b.x + b.width <= v.width, `off screen: ${at} ${JSON.stringify(b)}`); };
  await page.setViewportSize({ width: 390, height: 500 });
  await pop.locator('textarea').fill(Array.from({ length: 500 }, (_, i) => `Line ${String(i).padStart(4, '0')} of a very long prompt.....`).join('\n').slice(0, 20000));
  await pop.locator('[data-slot="front-prompt-unsaved"]').waitFor();
  await both(page, 'phone-front-prompt-long-keyboard');
  for (const b of ['reset', 'discard', 'save']) await inView(pop.locator(`[data-slot="front-prompt-${b}"]`));
  await page.setViewportSize({ width: 390, height: 844 });
  await pop.locator('textarea').fill('You are my own Capcom. Be brief.');
  await pop.locator('[data-slot="front-prompt-unsaved"]').waitFor();
  await both(page, 'phone-front-prompt-unsaved');
  await pop.locator('[data-slot="front-prompt-save"]').click();
  await pop.locator('[data-has="old"]').waitFor();
  await both(page, 'phone-front-prompt-reload');
  await pop.locator('[data-slot="front-prompt-reload"]').click();
  await pop.locator('[data-has="current"]').waitFor({ timeout: 20000 });
  await both(page, 'phone-front-prompt-current');
  await page.evaluate(() => document.documentElement.classList.toggle('dark'));
  await shot(page, 'phone-front-wake-other');
  assert.deepEqual(errors, []);
});

test('a phone\'s /next Settings switches the agent lock, File protection and Unrestricted on the daemon, rebuilds, and reports errors', { timeout: 120000 }, async (t) => {
  const { server, page, errors } = await phoneWithChat(t, 'next-phone-extras');
  // An error on the phone's /next goes to the daemon's journal as the phone page's do: structure only, never its words.
  const report = page.waitForRequest((r) => r.url().endsWith('/phone-error') && r.method() === 'POST', { timeout: 15000 });
  await page.evaluate(() => { setTimeout(() => { const e = new Error('private words'); e.name = 'NextCheck'; throw e; }); });
  const sent = await report;
  const body = sent.postDataJSON();
  assert.equal(body.kind, 'error'); assert.equal(body.name, 'NextCheck'); assert.equal(body.page, '/next/');
  assert.doesNotMatch(sent.postData(), /private words/, 'no message text');
  assert.equal((await sent.response()).status(), 204, 'the daemon took it');
  await page.getByRole('button', { name: 'Open threads sidebar', exact: true }).click();
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  const win = page.locator('[data-slot="settings-window"]'), box = (name) => win.getByRole('checkbox', { name, exact: true });
  const daemon = async () => ({ lock: (await server.desk('/agent-lock')).body.on, protect: (await server.desk('/file-protection')).body.on });
  const shows = (name, on) => page.waitForFunction(([n, v]) => document.querySelector(`[data-slot="settings-window"] [aria-label="${n}"]`)?.getAttribute('aria-checked') === String(v), [name, on], { timeout: 10000 });
  await shows('Agent lock', false); await shows('File protection', true);
  await shot(page, 'phone-next-settings-security');
  // The lock: on and off on the daemon, for every device.
  await box('Agent lock').click(); await shows('Agent lock', true);
  assert.deepEqual(await daemon(), { lock: true, protect: true });
  await box('Agent lock').click(); await shows('Agent lock', false);
  // Protection off asks first, in the desktop's words; No keeps it on.
  const asked = [];
  page.on('dialog', (d) => { asked.push(d.message()); void (asked.length === 1 ? d.dismiss() : d.accept()); });
  await box('File protection').click();
  await page.waitForTimeout(300);
  assert.equal((await daemon()).protect, true, 'No keeps protection on');
  assert.match(asked[0], /^Turn off file protection\?\n\nFile protection stops/);
  await box('File protection').click(); await shows('File protection', false);
  assert.deepEqual(await daemon(), { lock: false, protect: false });
  await box('File protection').click(); await shows('File protection', true);
  // Unrestricted turns both off as one, after its own question.
  await box('Unrestricted mode').click(); await shows('Unrestricted mode', true);
  assert.deepEqual(await daemon(), { lock: false, protect: false });
  assert.match(asked.at(-1), /^Turn on Unrestricted mode\?[\s\S]*File protection stops/);
  await box('Unrestricted mode').click(); await shows('Unrestricted mode', false);
  assert.deepEqual(await daemon(), { lock: false, protect: true }, 'off puts protection back');
  // Rebuild + reload: this checkout runs from source, so it is offered; the daemon's answer (stood in for here, so no
  // build runs) reloads the page with the new build.
  const rebuild = win.getByRole('button', { name: 'Rebuild', exact: true });
  await rebuild.scrollIntoViewIfNeeded();
  await shot(page, 'phone-next-settings-rebuild');
  let posted = 0;
  await page.route('**/rebuild', (r) => r.request().method() === 'POST' ? (posted++, r.fulfill({ status: 200, contentType: 'application/json', body: '{"rebuilt":true}' })) : r.fallback());
  await Promise.all([page.waitForEvent('load', { timeout: 15000 }), rebuild.click()]);
  assert.equal(posted, 1, 'one POST /rebuild');
  assert.deepEqual(errors.filter((e) => e !== 'private words'), []);
});

// The daemon's /update answers are stood in for (test/self-update.test.mjs runs the real ones): what the row shows in each.
test('a phone\'s /next Updates popover updates P9: a failed build, a failed check, both versions in the confirm, the steps, then the page loads again', { timeout: 120000 }, async (t) => {
  const { page, errors } = await phoneWithChat(t, 'next-phone-update');
  const FROM = '0.1.10', TO = '0.2.0-beta.3';
  // A build that failed in this run: its words, and Try again (the server tries it again on a press).
  let answer = { status: 200, body: { version: FROM, supported: true, latest: TO, newer: true, job: { id: 'u0', phase: 'failed', version: TO, turns: 0, error: 'build-failed', why: 'the new version did not build' } } };
  const posted = [];
  await page.route('**/update', (r) => r.request().method() === 'POST'
    ? (posted.push(r.request().postData()), r.fulfill({ status: 202, contentType: 'application/json', body: JSON.stringify({ id: 'u1', phase: 'downloading' }) }))
    : r.fulfill({ status: answer.status, contentType: 'application/json', body: JSON.stringify(answer.body) }));
  // The agents' programs, stood in for: this test is P9's row.
  await page.route('**/setup/programs*', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ programs: [] }) }));
  // The drawer's foot has Updates, which opens the popover with P9's row.
  const settings = async () => {
    await page.getByRole('button', { name: 'Open threads sidebar', exact: true }).click();
    await page.locator('[data-slot="sidebar-footer-updates"]').click();
  };
  await settings();
  const win = page.locator('[data-slot="updates"]');
  const centre = () => win.getByText('P9', { exact: true }).evaluate((e) => e.scrollIntoView({ block: 'center' }));
  await win.getByText(`P9 on this server was not updated to ${TO}: the new version did not build. It runs on as before.`).waitFor({ timeout: 10000 });
  assert.ok(await win.getByRole('button', { name: 'Try again', exact: true }).isEnabled());
  await centre(); await shot(page, 'phone-next-updates-failed');

  answer = { status: 503, body: { error: 'daemon-unavailable' } };
  await page.reload();
  await settings();
  const again = win.getByRole('button', { name: 'Check again', exact: true });
  await again.waitFor({ timeout: 10000 });
  await win.getByText('Could not check for a newer P9 (daemon-unavailable).').waitFor();
  await centre(); await shot(page, 'phone-next-updates-error');

  answer = { status: 200, body: { version: FROM, supported: true, latest: TO, newer: true } };
  await again.click();
  const update = win.getByRole('button', { name: 'Update', exact: true });
  await update.waitFor({ timeout: 10000 });
  await win.getByText(`P9 ${TO} is out (this server runs ${FROM}). The update waits for running turns to finish, then restarts.`).waitFor();
  await centre(); await shot(page, 'phone-next-updates');
  const asked = [];
  page.on('dialog', (d) => { asked.push(d.message()); void (asked.length === 1 ? d.dismiss() : d.accept()); });
  await update.click();
  await page.waitForTimeout(300);
  assert.deepEqual(posted, [], 'Cancel sends nothing');
  assert.equal(asked[0], `Update P9 on this server to ${TO}?\n\nThis server runs P9 ${FROM}. It waits for running turns to finish, then restarts. Cancel leaves it on ${FROM}.`);

  answer = { status: 200, body: { ...answer.body, job: { id: 'u1', phase: 'waiting-turns', version: TO, turns: 2 } } };
  await update.click();
  await win.getByText(`P9 on this server will update to ${TO}: waiting for 2 chats to finish their turn.`).waitFor({ timeout: 10000 });
  assert.deepEqual(posted, ['{}'], 'one POST, naming no version');
  assert.equal(await win.getByRole('button', { name: 'Updating…', exact: true }).isDisabled(), true);
  await centre(); await shot(page, 'phone-next-updates-waiting');
  // No answer before the restart step is not called a restart.
  answer = { status: 503, body: { error: 'daemon-unavailable' } };
  await win.getByText('Lost touch with this server (daemon-unavailable); still checking.').waitFor({ timeout: 10000 });
  // Through the restart nothing answers; then the server names the new version and the page loads its new build.
  answer = { status: 200, body: { version: FROM, supported: true, latest: TO, newer: true, job: { id: 'u1', phase: 'restarting', version: TO, turns: 0 } } };
  await win.getByText(`P9 on this server is restarting on ${TO}.`).waitFor({ timeout: 10000 });
  answer = { status: 503, body: { error: 'daemon-unavailable' } };
  await page.waitForTimeout(3500);
  assert.ok(await win.getByText(`P9 on this server is restarting on ${TO}.`).isVisible(), 'no answer after the restart step still says restarting');
  answer = { status: 200, body: { version: TO, supported: true, latest: TO, newer: false } };
  await page.waitForEvent('load', { timeout: 15000 });
  assert.deepEqual(errors, []);
});

test('a phone\'s /next draws the server\'s update on the Updates arrow: green when one is out, filling by step, blue through the restart, grey after a failure', { timeout: 120000 }, async (t) => {
  const { page, errors } = await phoneWithChat(t, 'next-phone-arrow');
  const FROM = '0.1.10', TO = '0.2.0';
  const none = { version: FROM, supported: true, latest: FROM, newer: false }, offer = { ...none, latest: TO, newer: true };
  const job = (phase, turns = 0) => ({ ...offer, job: { id: 'u1', phase, version: TO, turns } });
  let answer = none, status = 200, programs = [], reads = 0, hang = 0;
  await page.route('**/update', (r) => (reads++, hang-- > 0 ? undefined : r.fulfill({ status, contentType: 'application/json', body: JSON.stringify(status === 200 ? answer : { error: 'daemon-unavailable' }) })));
  await page.route('**/setup/programs*', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ programs }) }));
  const foot = page.locator('[data-slot="sidebar-footer-updates"]');
  const open = async () => { await page.getByRole('button', { name: 'Open threads sidebar', exact: true }).click(); await foot.waitFor(); };
  // The page hidden or shown again; shown, it reads /update at once.
  const hide = (hidden) => page.evaluate((hidden) => { Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden }); document.dispatchEvent(new Event('visibilitychange')); }, hidden);
  const next = async (body) => { answer = body; await hide(false); };
  // The arrow's state, the button's name and how much of the arrow is filled.
  // A state is read out after the word on the button, so voice control still finds it.
  const named = (label) => (label === 'Updates' ? label : `Updates: ${label}`);
  const shows = async (tone, label, fill = null) => {
    let now;
    for (let i = 0; i < 100; i++) {
      now = await foot.evaluate((e) => { const f = e.querySelector('[data-slot="update-fill"]'); return [e.dataset.update ?? null, e.getAttribute('aria-label') ?? e.textContent.trim(), f ? f.style.clipPath : null]; });
      if (JSON.stringify(now) === JSON.stringify([tone, named(label), fill])) return;
      await page.waitForTimeout(100);
    }
    assert.deepEqual(now, [tone, named(label), fill]);
  };
  const colour = () => foot.locator('svg').last().evaluate((e) => getComputedStyle(e).color);
  const token = (name) => page.evaluate((name) => { const e = document.body.appendChild(document.createElement('i')); e.style.color = `var(${name})`; const c = getComputedStyle(e).color; e.remove(); return c; }, name);

  await page.reload();
  await page.getByRole('button', { name: 'Open threads sidebar', exact: true }).waitFor();
  await page.waitForTimeout(1500);
  assert.equal(reads, 0, 'nothing is asked before the drawer opens');
  await open();
  await shows(null, 'Updates');
  await shot(page, 'phone-arrow-grey');
  await next({ ...none, latest: null, error: 'check-failed: HTTP 403' });
  await shows(null, 'Updates');
  await next(offer);
  await shows('ready', `P9 ${TO} is out. Tap to update`);
  assert.equal(await colour(), await token('--status-green'));
  await shot(page, 'phone-arrow-green');
  for (const no of [{ ...offer, supported: false }, { ...offer, tried: { phase: 'rolled-back' } }, job('failed')]) {
    await next(no); await shows(null, 'Updates');
    await next(offer); await shows('ready', `P9 ${TO} is out. Tap to update`);
  }
  // Started elsewhere (p9 doctor, a desktop), followed with the popover closed.
  await next(job('downloading'));
  await shows('downloading', `Downloading P9 ${TO}`, 'inset(75% 0px 0px)');
  assert.equal(await colour(), await token('--ring'));
  await shot(page, 'phone-arrow-quarter');
  answer = job('building');
  await shows('downloading', `Building P9 ${TO}`, 'inset(50% 0px 0px)');
  await shot(page, 'phone-arrow-half');
  const dark = (on) => page.evaluate((d) => document.documentElement.classList.toggle('dark', d), on);
  await dark(false); await shot(page, 'phone-arrow-half-light'); await dark(true);
  answer = job('waiting-turns', 2);
  await shows('downloading', 'Waiting for 2 chats to finish', 'inset(25% 0px 0px)');
  answer = job('restarting');
  await shows('downloading', `Restarting on P9 ${TO}`, 'inset(0% 0px 0px)');
  await shot(page, 'phone-arrow-full');
  status = 503;
  await page.waitForTimeout(3500);
  await shows('downloading', `Restarting on P9 ${TO}`, 'inset(0% 0px 0px)');
  // A hidden page asks nothing.
  await hide(true);
  await page.waitForTimeout(500);
  const before = reads;
  await page.waitForTimeout(3500);
  assert.equal(reads, before, 'no read while hidden');
  status = 200;
  await next({ ...none, version: TO, latest: TO });
  await shows(null, 'Updates');
  // A failure in an update being followed.
  await next(job('building')); await shows('downloading', `Building P9 ${TO}`, 'inset(50% 0px 0px)');
  answer = job('failed');
  await shows(null, 'Updates');

  // The old version answers and says nothing of the update: the swap has not written its result yet, or never will.
  await next(job('restarting'));
  await shows('downloading', `Restarting on P9 ${TO}`, 'inset(0% 0px 0px)');
  await next(offer); await next(offer); await page.waitForTimeout(300);
  await shows('downloading', `Restarting on P9 ${TO}`, 'inset(0% 0px 0px)');
  for (let i = 0; i < 5; i++) { await next(offer); await page.waitForTimeout(100); }
  await shows('ready', `P9 ${TO} is out. Tap to update`);

  // A too-old agent program is amber, as on the desktop; a newer P9 wins. Read every 30 minutes with no update running.
  programs = [{ id: 'claude', name: 'Claude Code', version: '1.0.0', latest: null, error: 'too-old', message: 'too old', install: 'i', update: 'u' }];
  answer = none;
  await page.clock.install();
  await page.reload(); await open();
  await shows('waiting', 'Claude Code needs an update');
  answer = offer;
  await page.clock.fastForward('31:00');
  await shows('ready', `P9 ${TO} is out. Tap to update`);
  // A failed read is tried again soon, not in half an hour.
  status = 503; await hide(false);
  await shows('waiting', 'Claude Code needs an update');
  status = 200; await page.clock.fastForward('00:31');
  await shows('ready', `P9 ${TO} is out. Tap to update`);
  // A request nothing answers is not the last one.
  hang = 1; await hide(false);
  answer = job('building'); await page.clock.fastForward('00:21');
  await shows('downloading', `Building P9 ${TO}`, 'inset(50% 0px 0px)');
  await next(job('failed')); await next(offer);
  await shows('ready', `P9 ${TO} is out. Tap to update`);
  await page.evaluate(() => localStorage.setItem('p9-next-theme', 'night-drive'));
  await page.reload(); await open();
  await shows('ready', `P9 ${TO} is out. Tap to update`);
  await shot(page, 'phone-arrow-green-night');
  await page.evaluate(() => localStorage.removeItem('p9-next-theme'));
  await page.reload(); await open();
  await shows('ready', `P9 ${TO} is out. Tap to update`);
  await dark(false); await shot(page, 'phone-arrow-green-light');
  assert.deepEqual(errors, []);
});

test('a phone\'s /next has Chat, Usage and Files at the bottom, and Files edits, saves, previews, changes folder and keeps drafts', { timeout: 120000 }, async (t) => {
  let outside;
  const server = await remoteDaemon(t, { setup: async (paths) => {
    await mkdir(path.join(paths.workspace, 'notes'), { recursive: true });
    await writeFile(path.join(paths.workspace, 'notes', 'plan.txt'), 'first line\n');
    await writeFile(path.join(paths.workspace, 'readme.md'), '# Hello\n\nSome **bold** text\n');
    await writeFile(path.join(paths.workspace, 'dot.png'), Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64'));
    outside = path.join(paths.directory, 'outside');
    await mkdir(path.join(outside, 'sub'), { recursive: true }); await writeFile(path.join(outside, 'away.txt'), 'away\n');
    await writeFile(path.join(paths.workspace, 'notes.png'), 'secret text named like an image\n');
    await writeFile(path.join(outside, 'away.png'), Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64'));
    return setup(paths);
  } });
  const created = await server.desk('/chat', 'POST', { provider: 'claude' });
  assert.equal((await server.desk('/chat/' + created.body.conversation + '/prompt', 'POST', { text: 'hello from the desk' })).status, 202);
  const { browser, device, session } = await signedIn(t, server, 'next-files');
  const { page } = device;
  const errors = [], refused = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('response', (r) => { if (r.status() >= 400) refused.push(r.status() + ' ' + new URL(r.url()).pathname); });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(server.origin + '/next/');
  await page.evaluate((csrf) => sessionStorage.setItem('p9-csrf', csrf), session.csrf);
  await page.reload();
  await page.getByText('echo:hello from the desk', { exact: true }).waitFor({ timeout: 30000 });
  refused.length = 0; // the first load, before the token was set, is not this test's
  const nav = page.locator('[data-slot="phone-nav"]');
  const tab = (name) => nav.getByRole('button', { name, exact: true });
  assert.deepEqual(await nav.getByRole('button').allInnerTexts(), ['Chat', 'Usage', 'Library', 'Files', 'Terminal', 'Bento']);
  assert.equal(await tab('Chat').getAttribute('aria-current'), 'page');
  // The bottom tabs are the phone's one way around: no top switcher (and so no Dev), and the Chats drawer's foot holds
  // Settings, GitHub and Updates only, not Usage, Terminal or Split view again.
  assert.equal(await page.locator('[data-slot="focus-switcher"]').count(), 0, 'no top switcher on a phone');
  await page.getByRole('button', { name: 'Open threads sidebar' }).click();
  const foot = page.getByRole('dialog', { name: 'Chats' }).locator('[data-slot="sidebar-footer"]');
  assert.deepEqual(await foot.getByRole('button').allInnerTexts(), ['Settings', 'GitHub', 'Updates'], 'the drawer foot is Settings, GitHub and Updates only');
  await shot(page, 'phone-next-nav-drawer');
  await page.keyboard.press('Escape');
  await page.getByRole('dialog', { name: 'Chats' }).waitFor({ state: 'detached' });
  await shot(page, 'phone-next-nav-top');
  await tab('Bento').click();
  assert.equal(await tab('Bento').getAttribute('aria-current'), 'page');
  await page.locator('[data-slot="phone-bento"] .k9-root').waitFor({ timeout: 15000 });
  await shot(page, 'phone-next-nav-bento');
  await tab('Chat').click();
  assert.equal(await tab('Chat').getAttribute('aria-current'), 'page');
  // A keyboard up (the visible height under 75% of the tallest): the nav hides, and comes back when it goes down.
  await page.setViewportSize({ width: 390, height: 500 });
  await nav.waitFor({ state: 'hidden' });
  await page.setViewportSize({ width: 390, height: 844 });
  await nav.waitFor();
  const dock = page.locator('[data-slot="chat-dock"] textarea');
  // Library: its page, no message box under it, inside the phone's width; with no project a job says to add one first.
  await tab('Library').click();
  await page.locator('[data-slot="footer-page"][data-page="library"]').waitFor();
  assert.equal(await dock.count(), 0, 'no message box under the Library');
  await page.locator('#ltab-schedules').click();
  await page.locator('[data-slot="library-empty"]').waitFor();
  await page.locator('[data-slot="library-new"]').click();
  const jobs = page.locator('[data-slot="jobs"]');
  await jobs.getByText('Add a project first').waitFor();
  assert.equal(await jobs.getByRole('button', { name: 'Add', exact: true }).isDisabled(), true);
  await jobs.evaluate(e => Promise.all(e.getAnimations({ subtree: true }).map(a => a.finished)));
  const box = await jobs.boundingBox();
  assert.ok(box.x >= 0 && box.x + box.width <= 390 && box.y >= 0, JSON.stringify(box));
  await shot(page, 'phone-next-jobs');
  await page.keyboard.press('Escape');
  await jobs.waitFor({ state: 'detached' });
  // Usage: its page, no message box under it.
  await tab('Usage').click();
  await page.locator('[data-slot="footer-page"][data-page="usage"]').waitFor();
  assert.equal(await tab('Usage').getAttribute('aria-current'), 'page');
  assert.equal(await dock.count(), 0, 'Usage has no message box');
  // Files: the workspace's tree, folders first, and search keeps the files whose name has it.
  await tab('Files').click();
  const view = page.locator('[data-slot="footer-page"][data-page="files"]');
  await view.locator('[data-file="readme.md"]').waitFor();
  assert.equal(await dock.count(), 0, 'Files has no message box');
  assert.equal(await view.locator('[data-slot="files-where"]').innerText(), 'Workspace');
  await view.locator('[data-dir="notes"]').click();
  await view.locator('[data-file="notes/plan.txt"]').waitFor();
  await view.getByRole('textbox', { name: 'Search files' }).fill('plan');
  await page.waitForFunction(() => !document.querySelector('[data-file="readme.md"]'));
  assert.equal(await view.locator('[data-file="notes/plan.txt"]').count(), 1);
  await shot(page, 'phone-next-files');
  await view.getByRole('textbox', { name: 'Search files' }).fill('');
  // A Markdown file that opens to read fetches the editor too, so Edit works if the signal is gone by then.
  const editor = page.locator('[data-slot="file-editor"]');
  const fetched = page.waitForResponse((r) => /\/code-editor[-.][^/]+\.js$/.test(new URL(r.url()).pathname), { timeout: 15000 });
  await view.locator('[data-file="readme.md"]').click();
  await editor.locator('[data-slot="file-rendered"]').waitFor();
  await fetched;
  await page.keyboard.press('Escape');
  await editor.waitFor({ state: 'detached' });
  // Edit and save: the file changes on disk.
  await view.locator('[data-file="notes/plan.txt"]').click();
  const text = editor.locator('[data-slot="file-text"]');
  await text.fill('changed\n');
  await editor.getByRole('button', { name: 'Save', exact: true }).click();
  await editor.getByText('saved', { exact: true }).waitFor();
  assert.equal(await readFile(path.join(server.workspace, 'notes', 'plan.txt'), 'utf8'), 'changed\n');
  // A save that lands but whose answer is lost: saving again goes under the same ID, so the daemon replays it as saved
  // rather than calling the file changed on disk.
  const ops = [];
  let lost;
  const gone = new Promise((resolve) => { lost = resolve; });
  page.on('request', (q) => { if (new URL(q.url()).pathname === '/files' && q.method() === 'PUT') ops.push(q.headers()['x-p9-op']); });
  await page.route((u) => u.pathname === '/files', async (r) => {
    if (r.request().method() !== 'PUT') return r.fallback();
    // Sent from here to the daemon's own address: only the browser resolves the test's host name.
    const u = new URL(r.request().url()), host = u.host;
    u.hostname = '127.0.0.1';
    const landed = await r.fetch({ url: u.href, headers: { ...r.request().headers(), host } });
    assert.equal(landed.status(), 200, 'the first try landed');
    await r.abort(); lost();
  }, { times: 1 });
  await text.fill('changed twice\n');
  await editor.getByRole('button', { name: 'Save', exact: true }).click();
  await gone;
  await page.waitForFunction(() => !document.querySelector('[data-slot="file-editor"] button[disabled]'), undefined, { timeout: 10000 }).catch(() => {});
  await editor.getByRole('button', { name: 'Save', exact: true }).click();
  await editor.getByText('saved', { exact: true }).waitFor();
  assert.equal(await editor.locator('[data-slot="file-conflict"]').count(), 0, 'no changed-file bar for its own save');
  assert.equal(ops.length, 2);
  assert.equal(ops[0], ops[1], 'the second save is the same operation');
  assert.equal(await readFile(path.join(server.workspace, 'notes', 'plan.txt'), 'utf8'), 'changed twice\n');
  // Changed on disk meanwhile: the bar, and Load disk version takes the disk's text.
  await text.fill('mine\n');
  await writeFile(path.join(server.workspace, 'notes', 'plan.txt'), 'theirs\n');
  await editor.getByRole('button', { name: 'Save', exact: true }).click();
  await editor.locator('[data-slot="file-conflict"]').waitFor();
  await shot(page, 'phone-next-files-conflict');
  await editor.getByRole('button', { name: 'Load disk version', exact: true }).click();
  assert.equal(await fileText(page), 'theirs\n');
  await text.press('ControlOrMeta+z');
  assert.equal(await fileText(page), 'theirs\n', 'undo does not bring the old text back over the disk\'s');
  await editor.press('ControlOrMeta+z');
  assert.equal(await page.locator('[aria-label="Search files"]').inputValue(), '', 'nor, with the cursor in no field, undo the search behind the file');
  await page.keyboard.press('Escape');
  // Markdown opens rendered; Edit shows its text, Preview renders it again.
  await view.locator('[data-file="readme.md"]').click();
  await editor.locator('[data-slot="file-rendered"] strong', { hasText: 'bold' }).waitFor();
  await shot(page, 'phone-next-files-md');
  await editor.getByRole('button', { name: 'Edit', exact: true }).click();
  assert.match(await fileText(page), /\*\*bold\*\*/);
  await editor.getByRole('button', { name: 'Preview', exact: true }).click();
  await editor.locator('[data-slot="file-rendered"]').waitFor();
  // Ask the agent goes back to the chat with the selected lines in its message box, not sent.
  await editor.getByRole('button', { name: 'Edit', exact: true }).click();
  await text.press('ControlOrMeta+a');
  await editor.getByRole('button', { name: 'Ask the agent', exact: true }).click();
  await dock.waitFor();
  assert.match(await dock.inputValue(), /^`readme\.md` lines? [\d-]+:\n```markdown\n[^]*\*\*bold\*\*[^]*\n```\n$/);
  await dock.fill('');
  // The notices of the saves above lie over the page until they go or are closed.
  await closeNotices(page);
  await tab('Files').click();
  // An image is shown read-only.
  await view.locator('[data-file="dot.png"]').click();
  await editor.locator('img[alt="dot.png"]').waitFor();
  await editor.locator('[data-slot="file-foot"]').getByText('Read-only', { exact: true }).waitFor();
  await page.keyboard.press('Escape');
  // A file named like an image that is not one: the daemon reads its first bytes and refuses it, in words, with no picture.
  await view.locator('[data-file="notes.png"]').click();
  await editor.getByText(fileImageError['not-an-image']).waitFor({ timeout: 10000 });
  assert.equal(await editor.locator('img').count(), 0);
  await page.keyboard.press('Escape');
  // GET /files/image reads under the phone's outside folder only by the exact root the daemon returned (threat model row 41).
  const op = () => ({ 'x-p9-op': crypto.randomUUID() });
  const placed = (await server.remote('/files/root', { method: 'POST', session, body: { path: outside }, headers: op() })).body.root;
  const image = (file, at) => server.remote('/files/image?' + new URLSearchParams({ path: file, ...(at === undefined ? {} : { root: at }) }), { session });
  assert.deepEqual(await image('away.png', placed).then((r) => [r.status, r.body.mimeType, r.body.data]), [200, 'image/png', (await readFile(path.join(outside, 'away.png'))).toString('base64')]);
  assert.deepEqual((await image('away.png', outside + '/')).body, { error: 'dev-root-changed' }, 'another spelling of the root is refused');
  assert.equal((await image('away.png')).status, 404, 'without the root it is the workspace');
  // Change folder: a missing folder gets the old phone page's words, an outside one opens, Back to workspace returns.
  await view.getByRole('button', { name: 'Change folder' }).click();
  const ask = page.locator('[data-slot="files-folder"]');
  const where = ask.getByRole('textbox');
  await where.fill(outside + '-missing');
  await ask.getByRole('button', { name: 'Open folder', exact: true }).click();
  await ask.getByText('No folder there.', { exact: true }).waitFor();
  await where.fill(outside);
  await ask.getByRole('button', { name: 'Open folder', exact: true }).click();
  await view.locator('[data-file="away.txt"]').waitFor();
  assert.equal(await view.locator('[data-slot="files-where"]').innerText(), 'outside');
  await view.locator('[data-file="away.txt"]').click();
  await text.fill('edited away\n');
  await editor.getByRole('button', { name: 'Save', exact: true }).click();
  await editor.getByText('saved', { exact: true }).waitFor();
  assert.equal(await readFile(path.join(outside, 'away.txt'), 'utf8'), 'edited away\n');
  // P9 restarted (the daemon forgot the folder): a save says so, and the editor keeps the text; opening the folder again
  // and the file brings the draft back, and Save writes it.
  await page.route((u) => u.pathname === '/files', (r) => r.request().method() === 'PUT' ? r.fulfill({ status: 409, json: { error: 'dev-root-unset' } }) : r.fallback(), { times: 1 });
  await text.fill('after restart\n');
  await editor.getByRole('button', { name: 'Save', exact: true }).click();
  await page.getByText(/outside folder closed.*Your text is still here/).waitFor();
  assert.equal(await fileText(page), 'after restart\n', 'the editor stays open with the text');
  await shot(page, 'phone-next-files-restart-save');
  await page.keyboard.press('Escape');
  await view.getByRole('button', { name: 'Change folder' }).click();
  await where.fill(outside);
  await ask.getByRole('button', { name: 'Open folder', exact: true }).click();
  await view.locator('[data-file="away.txt"]').click();
  assert.equal(await fileText(page), 'after restart\n');
  await editor.getByRole('button', { name: 'Save', exact: true }).click();
  await editor.getByText('saved', { exact: true }).waitFor();
  assert.equal(await readFile(path.join(outside, 'away.txt'), 'utf8'), 'after restart\n');
  await page.keyboard.press('Escape');
  // A listing that finds the folder gone goes back to the workspace and says so.
  await page.route((u) => u.pathname === '/files/list', (r) => r.fulfill({ status: 409, json: { error: 'dev-root-unset' } }), { times: 1 });
  await view.locator('[data-dir="sub"]').click();
  await page.getByText('Outside folder closed: back in the workspace.').first().waitFor();
  await view.locator('[data-file="readme.md"]').waitFor();
  assert.equal(await view.locator('[data-slot="files-where"]').innerText(), 'Workspace');
  // The outside folder again, then Back to workspace.
  await view.getByRole('button', { name: 'Change folder' }).click();
  await where.fill(outside);
  await ask.getByRole('button', { name: 'Open folder', exact: true }).click();
  await view.locator('[data-file="away.txt"]').waitFor();
  await view.getByRole('button', { name: 'Change folder' }).click();
  await ask.getByRole('button', { name: 'Back to workspace', exact: true }).click();
  await view.locator('[data-file="readme.md"]').waitFor();
  assert.equal(await view.locator('[data-slot="files-where"]').innerText(), 'Workspace');
  // Chat: the chat and its message box again.
  await tab('Chat').click();
  await dock.first().waitFor();
  assert.equal(await tab('Chat').getAttribute('aria-current'), 'page');
  // The workspace card's folder button opens the Files tab (a phone has no side panel for it).
  await page.getByRole('button', { name: 'Open workspace panels' }).click();
  await page.locator('[data-slot="workspace-folder-btn"]').click();
  await view.locator('[data-file="readme.md"]').waitFor();
  assert.equal(await tab('Files').getAttribute('aria-current'), 'page');
  // The session ends with an edit unsaved: the 401 goes to the login, and after it the Files tab opens with the draft
  // over the version it was read as, so Save writes it.
  await view.locator('[data-dir="notes"]').click();
  await view.locator('[data-file="notes/plan.txt"]').click();
  await text.fill('kept through sign-in\n');
  await page.route((u) => u.pathname === '/files', (r) => r.request().method() === 'PUT' ? r.fulfill({ status: 401, json: { error: 'login-required' } }) : r.fallback(), { times: 1 });
  await editor.getByRole('button', { name: 'Save', exact: true }).click();
  await page.waitForURL(/\/login(#chat=[0-9a-f-]{36})?$/);
  await page.getByRole('status').getByText('Your sign-in ended. Log in again: what you typed is kept.').waitFor({ timeout: 5000 });
  await page.goto(server.origin + '/next/');
  await editor.getByText('draft', { exact: true }).waitFor({ timeout: 30000 });
  assert.equal(await fileText(page), 'kept through sign-in\n');
  await shot(page, 'phone-next-files-kept');
  await editor.getByRole('button', { name: 'Save', exact: true }).click();
  await editor.getByText('saved', { exact: true }).waitFor();
  assert.equal(await readFile(path.join(server.workspace, 'notes', 'plan.txt'), 'utf8'), 'kept through sign-in\n');
  // The 0.1.8 phone page's one kept file (p9-file-draft) opens once in Files, over the version it was read as.
  const disk = await page.evaluate(() => fetch('/files?path=notes%2Fplan.txt').then((r) => r.json()));
  await page.evaluate((d) => localStorage.setItem('p9-file-draft', JSON.stringify({ path: 'notes/plan.txt', hash: d.hash, content: d.content, text: 'typed in 0.1.8\n' })), disk);
  await page.goto(server.origin + '/next/');
  await editor.getByText('draft', { exact: true }).waitFor({ timeout: 30000 });
  assert.equal(await fileText(page), 'typed in 0.1.8\n');
  assert.equal(await page.evaluate(() => localStorage.getItem('p9-file-draft')), null, 'the old key is read once');
  await editor.getByRole('button', { name: 'Save', exact: true }).click();
  await editor.getByText('saved', { exact: true }).waitFor();
  assert.equal(await readFile(path.join(server.workspace, 'notes', 'plan.txt'), 'utf8'), 'typed in 0.1.8\n');
  // One kept from a Mission note (root) is not opened over the workspace file of that name: it stays in storage.
  await page.evaluate((d) => localStorage.setItem('p9-file-draft', JSON.stringify({ path: 'notes/plan.txt', root: 'ideas', hash: d.hash, content: d.content, text: 'a mission note\n' })), disk);
  await page.goto(server.origin + '/next/');
  await page.locator('[data-slot="phone-nav"]').getByRole('button', { name: 'Files', exact: true }).click();
  await page.getByText('readme.md', { exact: true }).first().waitFor({ timeout: 30000 });
  assert.notEqual(await page.evaluate(() => localStorage.getItem('p9-file-draft')), null, 'a Mission note\'s kept text is left in storage');
  assert.equal(await page.getByText('a mission note', { exact: false }).count(), 0, 'and not shown over the workspace file');
  await page.evaluate(() => localStorage.removeItem('p9-file-draft'));
  assert.deepEqual(refused, ['409 /files', '415 /files/image', '404 /files/root', '409 /files', '409 /files/list', '401 /files'], 'only the conflict, the missing folder and the faked answers are refused');
  assert.deepEqual(errors, []);
});

// A phone's Usage page signs in through the daemon's /phone/sign-in routes (no main on a phone): the daemon hands over the
// checked vendor page as a link and the one-time code; every sign-in sits in one group below the limits, totals and tabs.
test('a phone\'s /next Usage page shows each agent\'s sign-in and starts Codex\'s through the phone routes', { timeout: 120000 }, async (t) => {
  const server = await remoteDaemon(t, { setup });
  const { device, session } = await signedIn(t, server, 'next-sign');
  const { page } = device;
  const errors = [], posts = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('request', (r) => { if (r.method() === 'POST' && new URL(r.url()).pathname.startsWith('/phone/sign-in')) posts.push(new URL(r.url()).pathname + ' ' + r.postData()); });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(server.origin + '/next/');
  await page.evaluate((csrf) => sessionStorage.setItem('p9-csrf', csrf), session.csrf);
  await page.reload();
  await page.locator('[data-slot="phone-nav"]').getByRole('button', { name: 'Usage', exact: true }).click();
  const usage = page.locator('[data-page="usage"]');
  const codex = usage.locator('[data-slot="sign-in-cards"] [data-slot="usage-sign-in"][data-agent="codex"]');
  await codex.getByText('Not signed in').waitFor({ timeout: 30000 });
  const { last, first } = await (await page.waitForFunction(() => {
    const shown = (sel) => [...document.querySelectorAll('[data-page="usage"] ' + sel)].map(e => e.getBoundingClientRect()).filter(b => b.height > 0);
    const stats = shown('article[data-agent], [data-slot="usage-totals"], [role="tablist"]'), cards = shown('[data-slot="usage-sign-in"]');
    return stats.length > 1 && cards.length === 3 && { last: Math.max(...stats.map(b => b.bottom)), first: Math.min(...cards.map(b => b.top)) };
  }, null, { timeout: 30000 })).jsonValue();
  assert.ok(first >= last, `the first sign-in (${first}) starts below the last usage stat (${last})`);
  assert.equal(await usage.locator('article [data-slot="usage-sign-in"]').count(), 0);
  // AGY signs in only in its own program: it says how, with no button.
  const agy = usage.locator('[data-slot="usage-sign-in"][data-agent="agy"]');
  await agy.getByText('Not signed in').waitFor();
  assert.equal(await agy.getByRole('button').count(), 0);
  await usage.locator('[data-slot="usage-sign-in"][data-agent="claude"]').getByRole('button', { name: 'Sign in to Claude' }).waitFor();
  await usage.locator('[data-slot="sign-in-cards"]').scrollIntoViewIfNeeded();
  await shot(page, 'phone-next-usage-sign-in');
  await codex.getByRole('button', { name: 'Sign in to Codex' }).click();
  await codex.locator('[data-slot="wiz-device-code"]').filter({ hasText: 'ABCD-12345' }).waitFor({ timeout: 30000 });
  const link = codex.getByRole('link', { name: 'Open the sign-in page' });
  await link.waitFor();
  assert.deepEqual(await link.evaluate((a) => [a.href, a.target, a.rel]), ['https://auth.openai.com/codex/device', '_blank', 'noopener noreferrer']);
  await shot(page, 'phone-next-usage-sign-in-code');
  await codex.getByRole('button', { name: 'Cancel the Codex sign-in' }).click();
  await codex.getByRole('button', { name: /^(Sign in to|Retry the) Codex/ }).waitFor({ timeout: 30000 });
  assert.deepEqual(posts, ['/phone/sign-in {"agent":"codex"}', '/phone/sign-in/stop {"agent":"codex"}']);
  // A sign-in with no CSRF token is refused (threat model row 31).
  assert.equal(await page.evaluate(async () => (await fetch('/phone/sign-in', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"agent":"claude"}' })).status), 403);
  // Claude: its page as a link, and the box for the code. A code sent while offline stays in the box, through the 2 s
  // reads too, and goes to the CLI exactly as typed once back.
  const claude = usage.locator('[data-slot="usage-sign-in"][data-agent="claude"]'), box = claude.getByRole('textbox', { name: 'Sign-in code' });
  await claude.getByRole('button', { name: 'Sign in to Claude' }).click();
  assert.equal(await claude.getByRole('link', { name: 'Open the sign-in page' }).getAttribute('href'), 'https://claude.com/cai/oauth/authorize?fake=1');
  await box.fill('abc#123 $(id)');
  await page.context().setOffline(true);
  await claude.getByRole('button', { name: 'Send', exact: true }).click();
  await claude.getByRole('alert').filter({ hasText: WIZ_ERR['daemon-unavailable'].join(' ') }).waitFor({ timeout: 10000 });
  assert.equal(await box.inputValue(), 'abc#123 $(id)', 'the typed code stays');
  await page.context().setOffline(false);
  await page.waitForTimeout(2500);
  assert.equal(await box.inputValue(), 'abc#123 $(id)', 'a read meanwhile keeps the typed code');
  await claude.getByRole('button', { name: 'Send', exact: true }).click();
  const typed = path.join(server.workspace, 'fake-login-code');
  for (let i = 0; i < 100 && !(await readFile(typed, 'utf8').catch(() => '')); i++) await page.waitForTimeout(100);
  assert.equal(await readFile(typed, 'utf8'), '"abc#123 $(id)"\n', 'the code went to the CLI as typed');
  await page.waitForFunction(() => !document.querySelector('[data-agent="claude"] input[aria-label="Sign-in code"]')?.value, null, { timeout: 10000 });
  // Claude takes the code and exits signed in.
  await mkdir(path.join(server.directory, '.claude'), { recursive: true });
  await writeFile(path.join(server.directory, '.claude', '.credentials.json'), '{}');
  await box.fill('done');
  await claude.getByRole('button', { name: 'Send', exact: true }).click();
  await claude.getByRole('button', { name: 'Sign in again to Claude' }).waitFor({ timeout: 30000 });
  // A page that only looks like OpenAI's, and output that is not a code, never reach the phone.
  await writeFile(path.join(server.workspace, 'fake-login-url'), 'https://auth.openai.com.evil.example/codex/device');
  await writeFile(path.join(server.workspace, 'fake-login-device'), '<b>x</b>');
  await codex.getByRole('button', { name: /^(Sign in to|Retry the) Codex/ }).click();
  await codex.getByText('Getting a code…').waitFor({ timeout: 30000 });
  await page.waitForTimeout(2500);
  const state = await page.evaluate(async () => (await fetch('/phone/sign-in')).json());
  assert.deepEqual(state.codex, { signedIn: false, running: true, url: null, code: null, unsupported: false, exit: null });
  assert.equal(await codex.getByRole('link').count(), 0);
  await codex.getByRole('button', { name: 'Cancel the Codex sign-in' }).click();
  // A Codex without the device sign-in is named.
  await writeFile(path.join(server.workspace, 'fake-login-device'), 'unsupported');
  await rm(path.join(server.workspace, 'fake-login-url'));
  await codex.getByRole('button', { name: /^(Sign in to|Retry the) Codex/ }).click();
  await codex.getByText(/^This Codex has no sign-in with a code/).waitFor({ timeout: 30000 });
  await shot(page, 'phone-next-codex-unsupported');
  assert.deepEqual(errors, []);
});

// The phone's Files view changes files through the daemon's own guarded routes (POST /files, PATCH /files, POST /files/remove),
// behind its session and CSRF token: New file, New folder, rename, a rename onto a taken name and a locked name refused in
// words, delete asked first, and New file in the phone's outside folder.
test('a phone\'s /next Files makes, renames and deletes files and folders through the guarded routes', { timeout: 120000 }, async (t) => {
  let outside;
  const server = await remoteDaemon(t, { setup: async (paths) => {
    await writeFile(path.join(paths.workspace, 'readme.md'), '# Hello\n');
    outside = path.join(paths.directory, 'outside');
    await mkdir(outside, { recursive: true });
    return setup(paths);
  } });
  const { device, session } = await signedIn(t, server, 'next-files-edit');
  const { page } = device;
  const errors = [], refused = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('response', (r) => { if (r.status() >= 400) refused.push(r.status() + ' ' + r.request().method() + ' ' + new URL(r.url()).pathname); });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(server.origin + '/next/');
  await page.evaluate((csrf) => sessionStorage.setItem('p9-csrf', csrf), session.csrf);
  await page.reload();
  await page.locator('[data-slot="phone-nav"]').getByRole('button', { name: 'Files', exact: true }).click();
  const view = page.locator('[data-slot="footer-page"][data-page="files"]');
  await view.locator('[data-file="readme.md"]').waitFor({ timeout: 30000 });
  refused.length = 0;
  const ask = page.locator('[data-slot="file-name-ask"]'), name = ask.getByRole('textbox', { name: 'Name' }), note = ask.locator('[data-slot="file-ask-note"]');
  const del = page.locator('[data-slot="file-delete-ask"]');
  const menu = async (p, item) => { await view.getByRole('button', { name: 'More for ' + p.split('/').pop() }).click(); await page.getByRole('menuitem', { name: item }).click(); };
  const on = (p) => readFile(path.join(server.workspace, p), 'utf8').then((s) => s, () => null);
  // New folder, then New file inside it from its menu: both on disk.
  await view.getByRole('button', { name: 'New folder' }).click();
  await name.fill('box');
  await ask.getByRole('button', { name: 'Create' }).click();
  await view.locator('[data-dir="box"]').waitFor();
  await menu('box', 'New file…');
  await name.fill('made.txt');
  await ask.getByRole('button', { name: 'Create' }).click();
  await view.locator('[data-file="box/made.txt"]').waitFor();
  assert.equal(await on('box/made.txt'), '', 'an empty file is made');
  // A whole folder is not renamed or deleted in the workspace: its menu has no such items.
  await view.getByRole('button', { name: 'More for box' }).click();
  await page.getByRole('menuitem', { name: 'New file…' }).waitFor();
  assert.equal(await page.getByRole('menuitem', { name: /Rename|Delete/ }).count(), 0);
  await page.keyboard.press('Escape');
  await shot(page, 'phone-next-files-edit');
  // A locked name (File protection is on by default): refused by the daemon, in words, nothing made.
  await view.getByRole('button', { name: 'New file' }).click();
  await name.fill('.env');
  await ask.getByRole('button', { name: 'Create' }).click();
  await note.getByText(/^Not made: /).waitFor();
  assert.equal(await on('.env'), null);
  await page.keyboard.press('Escape');
  // Rename onto a taken name: refused, both files as they were; then a free name.
  await menu('box/made.txt', 'Rename…');
  await name.fill('made.txt');
  await name.fill('../readme.md');
  await ask.getByRole('button', { name: 'Rename' }).click();
  await note.getByText(/one name, with no \/ or \\/).waitFor();
  await writeFile(path.join(server.workspace, 'box', 'taken.txt'), 'keep me\n');
  await name.fill('taken.txt');
  await ask.getByRole('button', { name: 'Rename' }).click();
  await note.getByText('Not renamed: that name is taken.').waitFor();
  assert.equal(await on('box/taken.txt'), 'keep me\n');
  await name.fill('renamed.txt');
  await ask.getByRole('button', { name: 'Rename' }).click();
  await view.locator('[data-file="box/renamed.txt"]').waitFor();
  assert.equal(await on('box/renamed.txt'), '');
  assert.equal(await on('box/made.txt'), null);
  // Move to: a press opens a folder, its own folder cannot be picked, a taken name is refused, and a free one moves the file.
  await mkdir(path.join(server.workspace, 'away', 'deep'), { recursive: true });
  await writeFile(path.join(server.workspace, 'away', 'renamed.txt'), 'keep me too\n');
  await menu('box/renamed.txt', 'Move to…');
  const move = page.locator('[data-slot="file-move"]'), here = move.getByRole('button', { name: 'Move here' });
  await move.getByText('To box.').waitFor();
  assert.equal(await here.isDisabled(), true);
  await move.getByRole('button', { name: 'Up to the top folder' }).click();
  await move.locator('[data-into="away"]').click();
  await move.getByText('To away.').waitFor();
  await shot(page, 'phone-next-files-move');
  await here.click();
  await move.getByText('Not moved: that name is taken.').waitFor();
  assert.equal(await on('away/renamed.txt'), 'keep me too\n');
  await move.locator('[data-into="deep"]').click();
  await move.getByText('No folders in it').waitFor();
  await here.click();
  await move.waitFor({ state: 'detached' });
  await view.locator('[data-file="box/renamed.txt"]').waitFor({ state: 'detached' });
  assert.equal(await on('away/deep/renamed.txt'), '');
  assert.equal(await on('box/renamed.txt'), null);
  // Delete asks first (it offers Delete permanently too), then the file goes to the system trash and a toast says so.
  await menu('readme.md', 'Delete…');
  await del.getByText(/readme\.md/).first().waitFor();
  await del.getByRole('button', { name: 'Delete permanently' }).waitFor();
  await shot(page, 'phone-next-files-delete-ask');
  await del.getByRole('button', { name: 'Delete', exact: true }).click();
  await view.locator('[data-file="readme.md"]').waitFor({ state: 'detached' });
  assert.equal(await on('readme.md'), null);
  await page.getByText('Moved to the trash').waitFor();
  await shot(page, 'phone-next-files-deleted-toast');
  const trash = path.join(server.directory, '.local', 'share', 'Trash');
  assert.equal(await readFile(path.join(trash, 'files', 'readme.md'), 'utf8'), '# Hello\n');
  // The phone's outside folder: New file lands there, not in the workspace.
  await view.getByRole('button', { name: 'Change folder' }).click();
  await page.locator('#files-folder-path').fill(outside);
  await page.getByRole('button', { name: 'Open folder' }).click();
  await view.locator('[data-slot="files-where"]').getByText('outside', { exact: true }).waitFor();
  await view.getByRole('button', { name: 'New file' }).click();
  await name.fill('away.txt');
  await ask.getByRole('button', { name: 'Create' }).click();
  await view.locator('[data-file="away.txt"]').waitFor();
  assert.equal(await readFile(path.join(outside, 'away.txt'), 'utf8'), '');
  assert.equal(await on('away.txt'), null);
  // There a whole folder renames and deletes (test/dev-root.test.mjs checks the recovery copy).
  await view.getByRole('button', { name: 'New folder' }).click();
  await name.fill('stuff');
  await ask.getByRole('button', { name: 'Create' }).click();
  await view.locator('[data-dir="stuff"]').waitFor();
  await writeFile(path.join(outside, 'stuff', 'in.txt'), 'in\n');
  await menu('stuff', 'Rename…');
  await name.fill('stuff2');
  await ask.getByRole('button', { name: 'Rename' }).click();
  await view.locator('[data-dir="stuff2"]').waitFor();
  assert.equal(await readFile(path.join(outside, 'stuff2', 'in.txt'), 'utf8'), 'in\n');
  await menu('stuff2', 'Delete…');
  await del.getByText(/and everything in it/).waitFor();
  await shot(page, 'phone-next-files-folder-delete');
  await del.getByRole('button', { name: 'Delete permanently' }).click();
  await view.locator('[data-dir="stuff2"]').waitFor({ state: 'detached' });
  assert.equal(await readFile(path.join(outside, 'stuff2', 'in.txt'), 'utf8').catch(() => null), null);
  await page.getByText('Deleted permanently').waitFor();
  assert.deepEqual((await readdir(path.join(trash, 'files'))).filter((name) => name.startsWith('stuff')), [], 'Delete permanently: not in the trash');
  // A refusal in front of the route (a CSRF token that no longer matches) says to sign in again, not that the name is locked.
  await page.evaluate(() => sessionStorage.setItem('p9-csrf', 'stale'));
  await view.getByRole('button', { name: 'New file' }).click();
  await name.fill('late.txt');
  await ask.getByRole('button', { name: 'Create' }).click();
  await note.getByText(/^Not made: .*sign in again/).waitFor();
  assert.doesNotMatch(await note.innerText(), /locked/);
  assert.equal(await readFile(path.join(outside, 'late.txt'), 'utf8').catch(() => null), null);
  assert.deepEqual(refused, ['400 POST /files', '409 PATCH /files', '409 PATCH /files', '403 POST /files'], 'only the locked name, the taken names (a rename, a move) and the stale token are refused');
  assert.deepEqual(errors, []);
});

// Files' Run and New scratch file on a phone, through the real daemon: a new scratch file opens at once, Run saves it and
// starts it in a real terminal below the code, and what the program asks for is typed there.
test('a phone\'s /next Files makes a scratch file, runs it, answers what it asks, and runs it again', { timeout: 120000 }, async (t) => {
  const { server, page, errors, session } = await phoneWithChat(t, 'next-files-run');
  await page.locator('[data-slot="phone-nav"]').getByRole('button', { name: 'Files', exact: true }).click();
  const view = page.locator('[data-slot="footer-page"][data-page="files"]'), ed = page.locator('[data-slot="file-editor"]'), pane = ed.locator('[data-slot="file-run"]');
  const code = ed.locator('[data-slot="file-text"]'), scratch = view.getByRole('button', { name: 'New scratch file' });
  const shows = (text) => page.waitForFunction((x) => document.querySelector('[data-slot="file-run"] .xterm-rows')?.textContent.includes(x), text, { timeout: 20000 });
  const running = async () => (await server.desk('/terminals')).body.terminals.filter((x) => x.state === 'running').length;
  await view.locator('[data-file="note.txt"]').waitFor({ timeout: 30000 });
  // Before the first scratch file there is no folder to open, and the real daemon's answer is said so.
  await scratch.click();
  await page.getByRole('menuitem', { name: 'Open scratch folder' }).click();
  await page.locator('[data-slot="toast"]').getByText('There is no scratch folder yet. A new scratch file makes it.').first().waitFor();
  await scratch.click();
  await shot(page, 'phone-next-files-scratch');
  await page.getByRole('menuitem', { name: 'Python', exact: true }).click();
  await code.waitFor();
  const title = await ed.getByRole('heading').innerText();
  assert.match(title, /^scratch\/scratch-\d{4}-\d\d-\d\d\.py$/);
  await code.click();
  await page.keyboard.insertText('name = input("Your name? ")\nprint("hello", name.upper())\n');
  await ed.getByRole('button', { name: 'Run', exact: true }).click();
  await shows('Your name?');
  assert.equal(await readFile(path.join(server.workspace, title), 'utf8'), 'name = input("Your name? ")\nprint("hello", name.upper())\n', 'saved first');
  await shot(page, 'phone-next-files-run');
  // With the keyboard up there is room for one of the two: the terminal while it is typed in, the code while that is.
  await pane.locator('[data-slot="dev-terminal-screen"]').click();
  await page.setViewportSize({ width: 390, height: 480 });
  await page.waitForFunction(() => document.body.classList.contains('kbd'), null, { timeout: 5000 });
  await code.waitFor({ state: 'hidden' });
  await page.keyboard.type('ada');
  await page.keyboard.press('Enter');
  await shows('hello ADA');
  await shot(page, 'phone-next-files-run-typing');
  await page.setViewportSize({ width: 390, height: 844 });
  await code.waitFor();
  await code.click();
  await page.setViewportSize({ width: 390, height: 480 });
  await pane.waitFor({ state: 'hidden' });
  await page.setViewportSize({ width: 390, height: 844 });
  await pane.waitFor();
  assert.deepEqual(await sticksOut(page, '[data-slot="file-editor"]'), [], 'it fits at 390');
  await pane.getByRole('button', { name: 'Run again' }).click();
  await page.waitForFunction(() => { const s = document.querySelector('[data-slot="file-run"] .xterm-rows')?.textContent ?? ''; return s.includes('Your name?') && !s.includes('ADA'); }, null, { timeout: 20000 });
  assert.equal(await running(), 1, 'the first run ended');
  // The page read again (a phone does it to one left in the background) knows of no run: opening the file finds it.
  await page.reload();
  await page.locator('[data-slot="phone-nav"]').getByRole('button', { name: 'Files', exact: true }).click();
  await view.locator('[data-dir="scratch"]').click();
  await view.locator(`[data-file="${title}"]`).click();
  await shows('Your name?');
  assert.equal(await running(), 1, 'the same run goes on');
  await pane.getByRole('button', { name: 'Stop', exact: true }).click();
  await pane.locator('[data-slot="dev-terminal-state"]').getByText('Stopped', { exact: true }).waitFor();
  assert.equal(await running(), 0);
  // The same request without the sign-in, without its token, or in a folder the phone has not opened starts nothing.
  const body = { path: title, hash: createHash('sha256').update(await readFile(path.join(server.workspace, title))).digest('hex') };
  const run = async (more, body) => (await server.remote('/files/run', { method: 'POST', body, ...more, headers: { 'x-p9-op': crypto.randomUUID(), ...more.headers } })).status;
  assert.equal(await run({}, body), 401);
  assert.equal(await run({ session, headers: { 'x-p9-csrf': 'wrong' } }, body), 403);
  assert.ok(await run({ session }, { ...body, root: server.directory }) >= 400);
  assert.equal(await running(), 0);
  await pane.getByRole('button', { name: 'Hide the terminal' }).click();
  await ed.getByRole('button', { name: 'Show run' }).waitFor();
  await page.keyboard.press('Escape');
  await ed.waitFor({ state: 'detached' });
  // The scratch folder is picked in the same menu; one that cannot be used is refused in words.
  const ask = page.locator('[data-slot="file-name-ask"]'), folder = ask.getByRole('textbox', { name: 'Folder' });
  await scratch.click();
  await page.getByRole('menuitem', { name: 'Change scratch folder…' }).click();
  await folder.waitFor();
  assert.equal(await folder.inputValue(), 'scratch');
  await folder.fill('.git');
  await ask.getByRole('button', { name: 'Use this folder' }).click();
  await ask.getByText(/^Not changed: /).waitFor();
  await folder.fill('tries');
  await ask.getByRole('button', { name: 'Use this folder' }).click();
  await ask.waitFor({ state: 'detached' });
  await scratch.click();
  await page.getByRole('menuitem', { name: 'Markdown', exact: true }).click();
  await ed.getByRole('heading', { name: /^tries\/scratch-.*\.md$/ }).waitFor();
  // Open scratch folder shows that folder and its files in the list.
  await page.keyboard.press('Escape');
  await ed.waitFor({ state: 'detached' });
  await view.locator('[data-dir="tries"]').click();
  const search = view.getByRole('textbox', { name: 'Search files' });
  await search.fill('nothing has this name');
  await scratch.click();
  await page.getByRole('menuitem', { name: 'Open scratch folder' }).click();
  await view.locator('[data-file^="tries/scratch-"]').waitFor();
  assert.equal(await search.inputValue(), '', 'a search left there would hide the folder\'s files');
  assert.deepEqual(errors, []);
});

// A path in a reply on a phone's /next: the daemon finds it over the phone's own route, a workspace file opens in the Files
// editor on a tap, a folder in the Files tab, and a file outside the workspace (found in Unrestricted mode) says where it
// opens instead; a pdf opens the Files tab at its folder.
test('a phone\'s /next opens a workspace path in a reply in the Files editor, and says where one outside the workspace opens', { timeout: 120000 }, async (t) => {
  let outside;
  const server = await remoteDaemon(t, { setup: async (paths) => {
    await mkdir(path.join(paths.workspace, 'notes', 'sub'), { recursive: true });
    await writeFile(path.join(paths.workspace, 'notes', 'plan.txt'), 'first line\n');
    await writeFile(path.join(paths.workspace, 'notes', 'sub', 'in.txt'), 'in\n'); await writeFile(path.join(paths.workspace, 'notes', 'doc.pdf'), '%PDF-1.4\n');
    outside = path.join(paths.directory, 'outside');
    await mkdir(outside, { recursive: true }); await writeFile(path.join(outside, 'away.txt'), 'away\n');
    return setup(paths);
  } });
  // Unrestricted mode, so the daemon finds the outside file at all.
  assert.equal((await server.desk('/agent-lock', 'POST', { on: false })).status, 200);
  assert.equal((await server.desk('/file-protection', 'POST', { on: false })).status, 200);
  const away = path.join(outside, 'away.txt');
  const created = await server.desk('/chat', 'POST', { provider: 'claude' });
  assert.equal((await server.desk('/chat/' + created.body.conversation + '/prompt', 'POST', { text: 'see `notes/plan.txt`, `notes/sub`, `notes/doc.pdf` and `' + away + '`' })).status, 202);
  const { browser, device, session } = await signedIn(t, server, 'next-paths');
  const { page } = device;
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(server.origin + '/next/');
  await page.evaluate((csrf) => sessionStorage.setItem('p9-csrf', csrf), session.csrf);
  await page.reload();
  const link = (p) => page.locator(`[data-reply] [data-path-link][data-path="${p}"]`);
  await link('notes/plan.txt').waitFor({ timeout: 30000 });
  await link(away).waitFor();
  await shot(page, 'phone-next-reply-paths');
  await link('notes/plan.txt').click();
  const editor = page.locator('[data-slot="file-editor"]');
  await fileTextIs(page, 'first line\n');
  await shot(page, 'phone-next-reply-path-editor');
  // Saved through the phone's files route, as from the Files tab.
  await editor.locator('[data-slot="file-text"]').fill('from the reply\n');
  await editor.getByRole('button', { name: 'Save', exact: true }).click();
  await editor.getByText('saved', { exact: true }).waitFor();
  assert.equal(await readFile(path.join(server.workspace, 'notes', 'plan.txt'), 'utf8'), 'from the reply\n');
  await page.keyboard.press('Escape');
  await editor.waitFor({ state: 'detached' });
  await link(away).click();
  await page.locator('[data-slot="toast-title"]', { hasText: away + ' is outside the workspace; it opens in the P9 desktop app.' }).first().waitFor();
  assert.equal(await editor.count(), 0, 'nothing opened');
  await shot(page, 'phone-next-reply-path-outside');
  await closeNotices(page); // they lie over the reply's last lines, where the next link is
  // A pdf comes over from the daemon in pieces and opens on the phone itself (this browser shares no files: a new tab).
  await page.evaluate(() => {
    // The page's CSP lets no fetch read a blob: URL, so the file is kept as it is made.
    window.__got = []; const made = new Map(), make = URL.createObjectURL;
    URL.createObjectURL = (b) => { const url = make(b); made.set(url, b); return url; };
    HTMLAnchorElement.prototype.click = function () { const b = made.get(this.href); if (b) b.text().then(text => window.__got.push([this.target, this.rel, b.type, text])); };
  });
  await link('notes/doc.pdf').click();
  await page.waitForFunction(() => window.__got.length === 1, null, { timeout: 10000 });
  assert.deepEqual(await page.evaluate(() => window.__got), [['_blank', 'noopener', 'application/pdf', '%PDF-1.4\n']], 'the pdf, from the daemon, in a new tab');
  assert.equal(await editor.count(), 0, 'no editor for a pdf');
  // A folder opens the Files tab, open down to it.
  await page.locator('[data-slot="phone-nav"]').getByRole('button', { name: 'Chat', exact: true }).click();
  await link('notes/sub').click();
  await page.locator('[data-page="files"] [data-file="notes/sub/in.txt"]').waitFor({ timeout: 10000 });
  assert.equal(await page.locator('[data-page="files"] [data-dir="notes/sub"]').getAttribute('aria-expanded'), 'true');
  await shot(page, 'phone-next-reply-folder');
  assert.deepEqual(errors, []);
});

test('a phone\'s /next folds the pinned cards, shows a project\'s sprints with their controls, and starts an empty chat in a picked folder', { timeout: 120000 }, async (t) => {
  const server = await remoteDaemon(t, { setup: async (paths) => { await mkdir(path.join(paths.workspace, 'site', 'web'), { recursive: true }); return setup(paths); } });
  const project = (await server.desk('/projects', 'POST', { name: 'Shop', work: { kind: 'new', parent: '', name: 'shop' } })).body.project.id;
  assert.equal((await server.desk('/projects/' + project + '/sprints', 'POST', { title: 'Ship' })).status, 201);
  // A chat of the project whose agent pins a card (the fake agent answers "mcp" with its MCP entry).
  const chat = (await server.desk('/chat', 'POST', { provider: 'claude', project })).body.conversation;
  assert.equal((await server.desk('/chat/' + chat + '/prompt', 'POST', { text: 'mcp' })).status, 202);
  let entry;
  for (let after = 0, i = 0; !entry && i < 40; i++) {
    const { body } = await server.desk(`/chat/events?after=${after}&wait=2000`); after = body.cursor;
    const hit = body.events.find((e) => e.conversation === chat && e.data?.content?.text?.startsWith('mcp:'));
    if (hit) [entry] = JSON.parse(hit.data.content.text.slice(4));
  }
  const client = new Client({ name: 'p9-test', version: '1' });
  await client.connect(new StdioClientTransport({ command: entry.command, args: entry.args, env: Object.fromEntries(entry.env.map(({ name, value }) => [name, value])) }));
  t.after(() => client.close());
  await client.callTool({ name: 'pin_card', arguments: { id: 'todo', kind: 'checklist', text: '- [ ] pack the boxes' } });
  const { device, session } = await signedIn(t, server, 'next-sheets');
  const { page } = device;
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(server.origin + '/next/');
  await page.evaluate((csrf) => sessionStorage.setItem('p9-csrf', csrf), session.csrf);
  await page.reload();
  // Plan and pinned: the cards fold to one line above the box, as the old phone's chip; a tap opens them.
  const fold = page.locator('[data-slot="pinned-fold"] summary');
  await fold.waitFor({ timeout: 30000 });
  assert.equal((await fold.innerText()).trim(), '1 pinned');
  const card = page.locator('[data-slot="pinned-card"][data-card="todo"]');
  assert.equal(await card.isVisible(), false, 'folded at first');
  await shot(page, 'phone-next-pinned-folded');
  await fold.click();
  await card.getByText('pack the boxes').waitFor();
  await shot(page, 'phone-next-pinned-open');
  // Project: its page lists the sprint and has what the desktop's has: New sprint, its scripts and the sprint settings.
  await page.getByRole('button', { name: 'Shop', exact: true }).click();
  await page.locator('[data-slot="project-sprint"]', { hasText: 'Ship' }).waitFor({ timeout: 10000 });
  for (const name of ['New sprint', 'Sprint scripts']) assert.equal(await page.getByRole('button', { name, exact: true }).count(), 1, name);
  assert.equal(await page.locator('[data-slot="project-sprint-settings"]').count(), 1);
  await page.getByRole('button', { name: 'Done', exact: true }).click();
  // Start chat in: an empty chat's folder button opens the server folder walk; a pick starts the chat there.
  await page.getByRole('button', { name: 'Open threads sidebar' }).click();
  await page.getByRole('button', { name: 'New chat', exact: true }).click();
  const where = page.locator('[data-slot="chat-folder"] button');
  await where.waitFor({ timeout: 15000 });
  let empty;
  for (let i = 0; !empty && i < 50; i++) { empty = (await server.desk('/chat')).body.conversations.find((c) => c.id !== chat && !c.project && !c.folder)?.id; if (!empty) await page.waitForTimeout(200); }
  assert.ok(empty, 'New chat made an empty chat');
  const before = new Set((await server.desk('/chat')).body.conversations.map((c) => c.id));
  await where.click();
  const dialog = page.locator('[data-slot="remote-folders"]');
  await dialog.getByText('Start chat in', { exact: true }).waitFor({ timeout: 10000 });
  // Not Unrestricted: the walk stays in the workspace and says why.
  await dialog.getByText('Only the workspace is shown because', { exact: false }).waitFor({ timeout: 10000 });
  await dialog.locator('[data-fdir="site"]').click();
  await shot(page, 'phone-next-start-chat-in');
  await dialog.getByRole('button', { name: 'Select', exact: true }).click();
  await dialog.waitFor({ state: 'detached' });
  let moved;
  for (let i = 0; !moved && i < 50; i++) { moved = (await server.desk('/chat')).body.conversations.find((c) => !before.has(c.id) && c.folder === 'site'); if (!moved) await page.waitForTimeout(200); }
  assert.ok(moved, 'a chat started in the picked folder');
  let gone;
  for (let i = 0; !gone && i < 50; i++) { gone = !(await server.desk('/chat')).body.conversations.some((c) => c.id === empty); if (!gone) await page.waitForTimeout(200); }
  assert.ok(gone, 'the empty chat it replaced is gone');
  assert.deepEqual(errors, []);
});

// A signed-in phone's /next on the daemon at 390 px, and what sticks out of a dialog sideways (past the window, a sideways
// scroll, or any part of it past the dialog's edges).
// A phone browser signed in as an enrolled device (its passkey, the session cookie), told it is online: the dev space
// has no network, so Chromium reports navigator.onLine false.
async function signedIn(t, server, name, contextOptions) {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const device = await passkeyDevice(browser, server, name + '-' + Math.random().toString(36).slice(2, 7), contextOptions);
  const session = await enrollDevice(server, device);
  await device.context.addCookies([{ name: 'p9s', value: session.token, url: server.origin, httpOnly: true, secure: true, sameSite: 'Strict' }]);
  await device.context.addInitScript(() => { Object.defineProperty(navigator, 'onLine', { get: () => true, configurable: true }); });
  return { browser, device, session };
}
async function phonePage(t, server, name, contextOptions) {
  const { session, device } = await signedIn(t, server, name, contextOptions);
  const { page } = device, errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(server.origin + '/next/');
  await page.evaluate((csrf) => sessionStorage.setItem('p9-csrf', csrf), session.csrf);
  await page.reload();
  return { page, errors, session };
}

test('a phone lands on /next: a bare / opens it, it installs as the app, and a Continue-on-phone link opens its chat, even one the first list lacks', { timeout: 120000 }, async (t) => {
  const server = await remoteDaemon(t, { setup });
  const made = async () => (await server.desk('/chat', 'POST', { provider: 'claude' })).body.conversation;
  const linked = await made();
  await made(); // the newest, the default pick, so the linked chat shows only through the link
  const { page, errors } = await phonePage(t, server, 'lands');
  const shown = () => page.locator('[data-thread-chat]').first().getAttribute('data-thread-chat').catch(() => null);
  const until = async (check, what) => { for (let i = 0; i < 150; i++) { if (await check()) return; await page.waitForTimeout(100); } throw new Error('timed out: ' + what); };

  await page.goto(server.origin + '/');
  assert.equal(new URL(page.url()).pathname, '/next/', 'a bare / opens /next');
  const head = await page.evaluate(async () => ({
    manifest: document.querySelector('link[rel="manifest"]')?.getAttribute('href'),
    theme: document.querySelector('meta[name="theme-color"]')?.getAttribute('content'),
    touch: document.querySelector('link[rel="apple-touch-icon"]')?.getAttribute('href'),
    served: await fetch('/p9-touch-icon.png').then((r) => r.status + ' ' + r.headers.get('content-type')),
    start: (await (await fetch('/manifest.webmanifest')).json()).start_url,
  }));
  assert.deepEqual(head, { manifest: '/manifest.webmanifest', theme: '#080b10', touch: '/p9-touch-icon.png', served: '200 image/png', start: '/next/' });
  const worker = page.context().serviceWorkers()[0] ?? await page.context().waitForEvent('serviceworker', { timeout: 20000 });
  assert.match(worker.url(), /\/sw\.js\?v=/);

  await page.goto(server.origin + '/next/#chat=' + linked);
  await until(async () => (await shown()) === linked, 'the linked chat is shown');
  await shot(page, 'phone-next-linked-chat');
  // Used once: the link leaves the address, so a reload opens the chat picked for you, not the link's again.
  assert.equal(new URL(page.url()).hash, '');
  await page.reload();
  await until(async () => ![null, linked].includes(await shown()), 'a reload shows the default chat');

  // A cold link: the first list lacks the chat; it opens once a later list has it (Reload chats reads the list again).
  let hide = true;
  const fresh = await made();
  await page.route((u) => u.pathname === '/chat', async (route) => {
    if (route.request().method() !== 'GET' || !hide) return route.fallback();
    const u = new URL(route.request().url()), body = (await server.desk(u.pathname + u.search)).body;
    await route.fulfill({ json: { ...body, conversations: (body.conversations ?? []).filter((c) => c.id !== fresh) } });
  });
  await page.goto('about:blank'); // a cold load: on the open page the chat's created event would add it
  await page.goto(server.origin + '/next/#chat=' + fresh);
  await until(async () => (await shown()) !== null, 'a chat is shown');
  await page.waitForTimeout(500);
  assert.notEqual(await shown(), fresh, 'not in the first list, so not open yet');
  hide = false;
  await page.getByRole('button', { name: 'Open threads sidebar' }).click();
  await page.getByRole('dialog', { name: 'Chats' }).getByRole('button', { name: 'Reload chats' }).click();
  await until(async () => (await shown()) === fresh, 'the cold link opens once a list has its chat');
  assert.equal(new URL(page.url()).hash, '');
  // A chat you open while a link still waits wins: New chat here, then a list with the linked chat does not take over.
  hide = true;
  const later = await made();
  await page.route((u) => u.pathname === '/chat', async (route) => {
    if (route.request().method() !== 'GET' || !hide) return route.fallback();
    const u = new URL(route.request().url()), body = (await server.desk(u.pathname + u.search)).body;
    await route.fulfill({ json: { ...body, conversations: (body.conversations ?? []).filter((c) => c.id !== later) } });
  });
  await page.goto('about:blank');
  await page.goto(server.origin + '/next/#chat=' + later);
  await until(async () => (await shown()) !== null, 'a chat is shown');
  await page.getByRole('button', { name: 'Open threads sidebar' }).click();
  await page.getByRole('dialog', { name: 'Chats' }).getByRole('button').filter({ hasText: /\S/ }).first().click(); // New chat
  await page.locator('[data-slot="chat-folder"] button').waitFor({ timeout: 15000 });
  assert.equal(new URL(page.url()).hash, '', 'the overridden link leaves the address');
  hide = false;
  await page.getByRole('button', { name: 'Open threads sidebar' }).click();
  await page.getByRole('dialog', { name: 'Chats' }).getByRole('button', { name: 'Reload chats' }).click();
  await page.waitForTimeout(1500);
  assert.notEqual(await shown(), later, 'the link no longer takes over');
  assert.deepEqual(errors, []);
});

test('a phone\'s empty chat greets by the name the desktop has in Settings, from its first frame, and keeps the name out of what it stores', { timeout: 90000 }, async (t) => {
  const server = await remoteDaemon(t, { setup });
  assert.equal((await server.desk('/chat')).body.name, undefined, 'no name told yet');
  assert.equal((await server.desk('/machines/links/settings', 'POST', { window: { name: 'Sam' } })).status, 200);
  assert.equal((await server.desk('/chat', 'POST', { provider: 'claude' })).status, 201);
  const stranger = await server.remote('/chat');
  assert.equal(stranger.status, 401); assert.ok(!stranger.text.includes('Sam'), 'not without a sign-in');
  const { page, errors } = await phonePage(t, server, 'greets');
  const hello = page.locator('[data-slot="chat-welcome"] h2');
  await hello.filter({ hasText: /, Sam\??$/ }).waitFor({ timeout: 30000 });
  const dark = (on) => page.evaluate((d) => document.documentElement.classList.toggle('dark', d), on);
  await dark(false); await shot(page, 'phone-greeting-name-light'); await dark(true); await shot(page, 'phone-greeting-name-dark');
  // Opened again with the chats kept on the phone drawn first: no greeting without the name comes before the one with it.
  await page.waitForTimeout(500); // the kept list is written
  await page.addInitScript(() => { const said = window.__said = []; new MutationObserver(() => { const w = document.querySelector('[data-slot="chat-welcome"] h2')?.textContent.trim(); if (w && w !== said.at(-1)) said.push(w); }).observe(document, { subtree: true, childList: true, characterData: true }); });
  await page.reload();
  await hello.filter({ hasText: /, Sam\??$/ }).waitFor({ timeout: 30000 });
  assert.equal((await page.evaluate(() => window.__said)).length, 1, 'the greeting changed on screen');
  assert.ok(!(await page.evaluate(() => JSON.stringify([{ ...localStorage }, { ...sessionStorage }]))).includes('Sam'), 'the name is not kept on the phone');
  // The longest name Settings takes, in one word: it wraps, and the page never goes sideways.
  const long = 'W'.repeat(40);
  assert.equal((await server.desk('/machines/links/settings', 'POST', { window: { name: long } })).status, 200);
  await page.reload();
  await hello.filter({ hasText: long }).waitFor({ timeout: 30000 });
  const h = await hello.evaluate((e) => ({ inside: e.scrollWidth <= e.clientWidth + 1, page: document.documentElement.scrollWidth <= innerWidth }));
  assert.deepEqual(h, { inside: true, page: true });
  assert.deepEqual(await sticksOut(page, '[data-slot="chat-welcome"]'), []);
  await shot(page, 'phone-greeting-long-name');
  assert.deepEqual(errors, []);
});

test('a phone\'s /next New chat, at the top of the drawer, closes it and opens an empty chat whose folder picker fits the screen', { timeout: 120000 }, async (t) => {
  const long = 'a-folder-with-a-very-long-name-that-goes-on-and-on-past-the-card';
  const server = await remoteDaemon(t, { setup: async (paths) => { await mkdir(path.join(paths.workspace, long, long), { recursive: true }); return setup(paths); } });
  const created = await server.desk('/chat', 'POST', { provider: 'claude' });
  assert.equal((await server.desk('/chat/' + created.body.conversation + '/prompt', 'POST', { text: 'hello from the desk' })).status, 202);
  const { page, errors } = await phonePage(t, server, 'next-new-chat');
  await page.getByText('echo:hello from the desk', { exact: true }).waitFor({ timeout: 30000 });
  await page.getByRole('button', { name: 'Open threads sidebar' }).click();
  const drawer = page.getByRole('dialog', { name: 'Chats' });
  const first = drawer.getByRole('button').filter({ hasText: /\S/ }).first();
  assert.equal((await first.innerText()).trim(), 'New chat', 'New chat is at the top of the drawer');
  await first.click();
  await drawer.waitFor({ state: 'detached' });
  const where = page.locator('[data-slot="chat-folder"] button');
  await where.waitFor({ timeout: 15000 });
  assert.equal(await page.getByText('echo:hello from the desk', { exact: true }).count(), 0, 'the new chat is open, not the old one');
  assert.equal(await page.locator('[data-slot="chat-dock"] textarea').first().inputValue(), '');
  // The old screen's welcome: its question, the folder and the hint; the header says the chat is idle.
  const welcome = page.locator('[data-slot="chat-welcome"]');
  // A built-in greeting: this P9 was told no name, so none is in it and no gap where one would go; the message box stays at the bottom.
  const words = await welcome.locator('h2').innerText();
  assert.match(words, /^[A-Z][A-Za-z ]+\??$/);
  const under = await page.locator('[data-slot="chat-dock"]').evaluate((d) => d.parentElement.getBoundingClientRect().bottom - d.getBoundingClientRect().bottom);
  assert.ok(Math.abs(under) < 2, `a phone keeps its message box at the bottom (${under}px under it)`);
  assert.equal(await welcome.locator('[data-slot="start-hint"]').innerText(), 'Type your first message below to start.');
  assert.equal(await page.locator('[data-slot="chat-state"]').count(), 0, 'a phone leaves Idle out of its narrow header');
  let made;
  for (let i = 0; !made && i < 50; i++) { made = (await server.desk('/chat')).body.conversations.find((c) => c.id !== created.body.conversation); if (!made) await page.waitForTimeout(200); }
  assert.ok(made, 'New chat made a chat on the daemon');
  await shot(page, 'phone-next-new-chat');
  // Its folder button: the server folder walk, a long path inside the card.
  await where.click();
  const dialog = page.locator('[data-slot="remote-folders"]');
  await dialog.locator(`[data-fdir="${long}"]`).dblclick({ timeout: 10000 });
  await dialog.locator(`[data-fdir="${long}/${long}"]`).click();
  assert.equal(await dialog.locator('[data-slot="folder-at"]').textContent(), `Start in: ${long}/${long}`);
  await page.evaluate(() => Promise.allSettled(document.getAnimations().map((x) => x.finished)));
  assert.deepEqual(await sticksOut(page, '[data-slot="remote-folders"]'), []);
  for (const name of ['Cancel', 'Select']) assert.ok(await dialog.getByRole('button', { name, exact: true }).isVisible(), name);
  await shot(page, 'phone-next-folder-long');
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
  await dialog.waitFor({ state: 'detached' });
  // L167: under the folder, the project: "Choose project" with none; New project… makes one the chat joins, and the chat stays open.
  const proj = welcome.locator('[data-slot="chat-project"] button');
  assert.equal(await proj.innerText(), 'Choose project');
  await proj.click();
  await page.getByRole('menuitem', { name: 'New project…' }).click();
  const np = page.getByRole('dialog', { name: 'New project' });
  await np.getByLabel('Name').fill('Cards');
  await shot(page, 'phone-next-new-chat-project-dialog');
  await np.getByRole('button', { name: 'Create project', exact: true }).click();
  await np.waitFor({ state: 'detached', timeout: 10000 });
  await page.waitForFunction(() => document.querySelector('[data-slot="chat-project"] button')?.textContent === 'Cards', null, { timeout: 10000 });
  const cards = (await server.desk('/projects')).body.projects.find((p) => p.name === 'Cards');
  // The empty chat is made again in the project, so it starts in the project's work folder, as New chat in Cards does.
  const inCards = (await server.desk('/chat', 'POST', { provider: 'claude', project: cards.id })).body.conversation;
  const list = async () => (await server.desk('/chat')).body.conversations;
  let joined;
  for (let i = 0; !joined && i < 50; i++) { joined = (await list()).find((c) => c.project === cards.id && c.id !== inCards); if (!joined) await page.waitForTimeout(200); }
  assert.ok(joined, 'the new chat joined the project it made');
  assert.equal(joined.folder, (await list()).find((c) => c.id === inCards).folder, 'it starts in the project\'s work folder');
  assert.ok(!(await list()).some((c) => c.id === made.id), 'the empty chat it replaced is gone');
  assert.equal(await page.locator('[data-slot="chat-welcome"]').count(), 1, 'the new chat stays open, not the project page');
  assert.equal(await welcome.locator('h2').innerText(), words, 'made again in a project, it keeps its greeting');
  await proj.click();
  await page.getByRole('menuitem', { name: 'Cards' }).waitFor({ timeout: 5000 }); // the menu lists the projects to pick from
  await shot(page, 'phone-next-new-chat-project');
  // No project: made again outside any project, in the workspace.
  await page.getByRole('menuitem', { name: 'No project' }).click();
  await page.waitForFunction(() => document.querySelector('[data-slot="chat-project"] button')?.textContent === 'Choose project', null, { timeout: 10000 });
  let out;
  for (let i = 0; !out && i < 50; i++) { out = (await list()).find((c) => !c.project && ![made.id, created.body.conversation].includes(c.id)); if (!out) await page.waitForTimeout(200); }
  assert.ok(out && !(await list()).some((c) => c.id === joined.id), 'No project makes the chat again outside the project');
  assert.equal(out.folder ?? '', '', 'outside a project it starts in the workspace');
  const dark = (on) => page.evaluate((d) => document.documentElement.classList.toggle('dark', d), on);
  await dark(false); await shot(page, 'welcome-phone-light-empty'); await dark(true); await shot(page, 'welcome-phone-dark-empty');
  const box = page.locator('[data-slot="chat-dock"] textarea').first();
  await box.fill('hello there'); await page.getByRole('button', { name: 'Send', exact: true }).click();
  await page.locator('[data-slot="thread-messages"]', { hasText: 'echo:hello there' }).waitFor({ timeout: 20000 });
  assert.equal(await welcome.count(), 0, 'the greeting goes with the first message');
  await shot(page, 'welcome-phone-dark-sent'); await dark(false); await shot(page, 'welcome-phone-light-sent');
  assert.deepEqual(errors, []);
});

test('a phone\'s /next Add project closes the drawer and opens New project, which fits the screen and makes the project', { timeout: 120000 }, async (t) => {
  const server = await remoteDaemon(t, { setup: async (paths) => { await mkdir(path.join(paths.workspace, 'site'), { recursive: true }); return setup(paths); } });
  const created = await server.desk('/chat', 'POST', { provider: 'claude' });
  assert.equal((await server.desk('/chat/' + created.body.conversation + '/prompt', 'POST', { text: 'hello from the desk' })).status, 202);
  const { page, errors } = await phonePage(t, server, 'next-add-project');
  await page.getByText('echo:hello from the desk', { exact: true }).waitFor({ timeout: 30000 });
  await page.getByRole('button', { name: 'Open threads sidebar' }).click();
  const drawer = page.getByRole('dialog', { name: 'Chats' });
  await drawer.getByRole('button', { name: 'Switch project' }).click();
  await page.getByRole('option', { name: 'Add project' }).click();
  const dlg = page.getByRole('dialog', { name: 'New project' });
  await dlg.waitFor({ timeout: 10000 });
  await drawer.waitFor({ state: 'detached' });
  const name = 'Holiday cards for the whole family and every friend we have';
  await dlg.getByLabel('Name').fill(name);
  await dlg.getByRole('radio', { name: 'In a new folder somewhere else' }).click();
  assert.ok(await dlg.getByRole('button', { name: 'Change parent…' }).isVisible(), 'a new folder\'s parent is picked on the server too');
  // A folder I already have: the server folder walk, the one an empty chat's folder button opens, over New project.
  await dlg.getByRole('radio', { name: 'In a folder I already have' }).click();
  await dlg.getByRole('button', { name: 'Browse…' }).click();
  const pick = page.locator('[data-slot="remote-folders"]');
  await pick.getByText('Choose a folder on the server', { exact: true }).waitFor({ timeout: 10000 });
  await pick.locator('[data-fdir="site"]').click();
  assert.equal(await pick.locator('[data-slot="folder-at"]').textContent(), 'Folder: site', 'New project names the folder, not where a chat starts');
  for (const width of [360, 390]) {
    await page.setViewportSize({ width, height: 844 });
    await page.evaluate(() => Promise.allSettled(document.getAnimations().map((x) => x.finished)));
    assert.deepEqual(await sticksOut(page, '[data-slot="remote-folders"]'), [], `the picker fits at ${width}`);
    for (const b of ['Cancel', 'Select']) assert.ok(await pick.getByRole('button', { name: b, exact: true }).isVisible(), b);
  }
  await shot(page, 'phone-next-new-project-picker');
  await pick.getByRole('button', { name: 'Select', exact: true }).click();
  await pick.waitFor({ state: 'detached' });
  assert.equal(await dlg.locator('[data-show="linked"]').innerText(), 'site');
  for (const width of [360, 390]) {
    await page.setViewportSize({ width, height: 844 });
    await page.evaluate(() => Promise.allSettled(document.getAnimations().map((x) => x.finished)));
    assert.deepEqual(await sticksOut(page, '[data-slot="new-project"]'), [], `New project fits at ${width}`);
    for (const b of ['Cancel', 'Create project']) assert.ok(await dlg.getByRole('button', { name: b, exact: true }).isVisible(), b);
  }
  await shot(page, 'phone-next-new-project');
  await dlg.getByRole('button', { name: 'Create project', exact: true }).click();
  await dlg.waitFor({ state: 'detached', timeout: 10000 });
  await page.waitForFunction((n) => document.querySelector('[data-slot="project-page"] [aria-label="Project name"]')?.value === n, name, { timeout: 10000 });
  const made = (await server.desk('/projects')).body.projects.find((p) => p.name === name);
  assert.equal(made?.work?.folder, 'site', 'the daemon made it in the picked folder');
  await page.getByRole('button', { name: 'Open threads sidebar' }).click();
  await page.getByRole('dialog', { name: 'Chats' }).getByRole('button', { name: 'Switch project' }).click();
  await page.getByRole('option', { name }).waitFor({ timeout: 10000 });
  await shot(page, 'phone-next-new-project-made');
  assert.deepEqual(errors, []);
});

test('a phone\'s /next opens a project with no chats from the project picker by touch, and saves its instructions', { timeout: 120000 }, async (t) => {
  const server = await remoteDaemon(t, { setup });
  const id = (await server.desk('/projects', 'POST', { name: 'Garden', work: { kind: 'p9' } })).body.project.id;
  await server.desk('/projects', 'POST', { name: 'A long project name that runs on past the picker\'s width', work: { kind: 'p9' } });
  const { page, errors } = await phonePage(t, server, 'next-open-project', { hasTouch: true, isMobile: true });
  await page.getByRole('button', { name: 'Open threads sidebar' }).tap({ timeout: 30000 });
  const drawer = page.getByRole('dialog', { name: 'Chats' }), pop = page.locator('[data-slot="project-switcher-popover"]');
  await drawer.getByRole('button', { name: 'Switch project' }).tap();
  const open = pop.getByRole('button', { name: "Open Garden's page", exact: true });
  await open.waitFor();
  assert.equal(await pop.getByRole('button').count(), 2, 'one a project, none on All projects');
  for (const dark of [false, true]) { await page.evaluate((d) => document.documentElement.classList.toggle('dark', d), dark); await shot(page, `picker-phone-${dark ? 'dark' : 'light'}`); }
  for (const b of await pop.getByRole('button').all()) { const r = await b.boundingBox(); assert.ok(r.width >= 44 && r.height >= 44 && r.x + r.width <= 390, 'big enough for a thumb, on the screen: ' + JSON.stringify(r)); }
  await open.tap();
  await page.waitForFunction(() => document.querySelector('[data-slot="project-page"] [aria-label="Project name"]')?.value === 'Garden', null, { timeout: 10000 });
  await pop.waitFor({ state: 'detached' }); await drawer.waitFor({ state: 'detached' });
  assert.equal((await page.locator('[data-slot="project-crumb"]').innerText()).trim(), 'Garden', 'the header names the project');
  // Nothing on the page is cut off: both hints fit their one-line boxes, and a description wraps to be read in full.
  const about = page.getByLabel('What it is about'), line = 'Plans and notes for the vegetable garden,\nthe compost bins and what to plant after the last frost';
  const hint = (label) => page.getByLabel(label, { exact: true }).evaluate((el) => {
    const c = getComputedStyle(el), g = document.createElement('canvas').getContext('2d');
    g.font = `${c.fontWeight} ${c.fontSize} ${c.fontFamily}`;
    return { text: el.placeholder, needs: Math.ceil(g.measureText(el.placeholder).width), has: el.clientWidth - parseFloat(c.paddingLeft) - parseFloat(c.paddingRight) };
  });
  const cut = [];
  for (const width of [360, 390]) {
    await page.setViewportSize({ width, height: 844 });
    for (const label of ['What it is about', 'Skill folder']) { const h = await hint(label); if (!h.text || h.needs > h.has) cut.push({ width, label, ...h }); }
  }
  await about.tap();
  await about.fill(line); // pasted on two lines: saved as two
  await about.press('Enter');
  assert.equal(await about.evaluate((el) => document.activeElement === el), false, 'Enter saves and leaves the box');
  for (const width of [360, 390]) {
    await page.setViewportSize({ width, height: 844 });
    const d = await about.evaluate((el) => ({ text: el.value, wide: el.scrollWidth - el.clientWidth, tall: el.scrollHeight - el.clientHeight }));
    if (d.text !== line || d.wide > 0 || d.tall > 0) cut.push({ width, label: 'the description', ...d });
  }
  assert.deepEqual(cut, [], 'nothing is cut off at 360 or 390');
  // A refused save says so under the description, on the screen, naming the box, and keeps the text in it; Enter on the phone's keyboard sends it again.
  await page.setViewportSize({ width: 360, height: 844 });
  await page.route('**/projects/' + id, (r) => r.request().method() === 'GET' ? r.fallback() : r.fulfill({ status: 403, contentType: 'application/json', body: '{"error":"request-refused"}' }));
  await about.fill('Beds, pots and the greenhouse by the shed');
  await about.press('Enter');
  const note = page.locator('[data-slot="project-page"] [role="status"]').filter({ hasText: /^Not saved/ });
  await note.waitFor({ timeout: 10000 });
  assert.equal(await note.innerText(), 'Not saved. P9 refused that. Check the description and try again.');
  const at = await note.boundingBox(), box = await about.boundingBox();
  assert.ok(at.x >= 0 && at.x + at.width <= 360 && at.y >= box.y + box.height, 'the note is under the description, on the screen: ' + JSON.stringify({ at, box }));
  assert.equal(await about.inputValue(), 'Beds, pots and the greenhouse by the shed', 'the refused text is still in the box');
  const kept = page.locator('[data-slot="project-kept"]'), keptAt = await kept.boundingBox();
  assert.ok(keptAt && keptAt.x >= 0 && keptAt.x + keptAt.width <= 360, 'it says the text is not saved yet, on the screen: ' + JSON.stringify(keptAt));
  for (const dark of [false, true]) { await page.evaluate((d) => document.documentElement.classList.toggle('dark', d), dark); await shot(page, `project-kept-phone-${dark ? 'dark' : 'light'}`); }
  await page.unroute('**/projects/' + id);
  await about.tap(); // Android's Enter: key code 229, then a line break
  await (await page.context().newCDPSession(page)).send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 229, text: '\r' });
  await kept.waitFor({ state: 'detached' });
  assert.equal(await note.count(), 0, 'and the refusal is gone');
  assert.equal(await about.inputValue(), 'Beds, pots and the greenhouse by the shed', 'with no line added');
  await page.setViewportSize({ width: 390, height: 844 });
  const pj = page.locator('[data-slot="project-page"] section[aria-labelledby="pj-instr"]');
  await pj.getByRole('button', { name: 'Edit', exact: true }).tap();
  await pj.getByRole('textbox', { name: 'Instructions' }).fill('Water at dawn.');
  await pj.getByRole('button', { name: 'Save', exact: true }).tap();
  await pj.getByText('Water at dawn.', { exact: true }).waitFor({ timeout: 10000 });
  for (const dark of [false, true]) { await page.evaluate((d) => document.documentElement.classList.toggle('dark', d), dark); await shot(page, `project-page-phone-${dark ? 'dark' : 'light'}`); }
  const now = (await server.desk('/projects/' + id)).body.project;
  assert.equal(now?.instructions, 'Water at dawn.', 'the daemon has the text');
  assert.equal(now?.about, 'Beds, pots and the greenhouse by the shed', 'and the description that was sent again');
  assert.equal((await server.desk('/chat')).body.conversations.length, 0, 'no chat was made');
  assert.deepEqual(errors, []);
});

test('a phone\'s /next drawer lists the chats as one list, pinned first, then by the last message sent, and shows every project', { timeout: 120000 }, async (t) => {
  const server = await remoteDaemon(t, { setup });
  const make = async (title) => {
    const id = (await server.desk('/chat', 'POST', { provider: 'claude', title })).body.conversation;
    assert.equal((await server.desk('/chat/' + id + '/prompt', 'POST', { text: 'hello ' + title })).status, 202);
    for (let i = 0; i < 100 && !(await server.desk('/chat')).body.conversations.find((c) => c.id === id && c.state !== 'turn'); i++) await new Promise((r) => setTimeout(r, 100));
    return id;
  };
  const pinned = await make('Pinned chat'), older = await make('Older chat');
  await make('Newer chat');
  assert.equal((await server.desk('/chat/' + pinned + '/pin', 'POST', { on: true })).status, 200);
  for (let i = 1; i <= 12; i++) await server.desk('/projects', 'POST', { name: 'Project ' + i, work: { kind: 'p9' } });
  const { page, errors } = await phonePage(t, server, 'next-one-list');
  await page.getByRole('button', { name: 'Open threads sidebar' }).click({ timeout: 30000 });
  const drawer = page.getByRole('dialog', { name: 'Chats' });
  const titles = () => drawer.locator('[data-slot="sidebar-chats"] [data-slot="thread-title"]').allInnerTexts();
  await page.waitForFunction(() => document.querySelectorAll('[data-slot="thread-title"]').length >= 3, null, { timeout: 30000 });
  assert.deepEqual(await titles(), ['Pinned chat', 'Newer chat', 'Older chat'], 'pinned first, then the newest message');
  assert.equal(await drawer.getByText(/^(Working|Settled)$/).count(), 0, 'no Working or Settled sections');
  // A message sent to the older chat moves it up, under the pinned one.
  assert.equal((await server.desk('/chat/' + older + '/prompt', 'POST', { text: 'again' })).status, 202);
  await page.waitForFunction(() => [...document.querySelectorAll('[data-slot="sidebar-chats"] [data-slot="thread-title"]')].map((e) => e.textContent).join() === 'Pinned chat,Older chat,Newer chat', null, { timeout: 15000 });
  await shot(page, 'phone-next-one-list');
  // The projects menu shows all 12 projects with no scrolling.
  await drawer.getByRole('button', { name: 'Switch project' }).click();
  await page.getByRole('option', { name: 'Project 12', exact: true }).waitFor();
  const list = await page.locator('[data-slot="project-switcher-popover"] [data-slot="command-list"]').evaluate((e) => ({ scroll: e.scrollHeight, client: e.clientHeight, bottom: e.getBoundingClientRect().bottom }));
  assert.ok(list.scroll <= list.client + 1, 'no scrollbar: ' + JSON.stringify(list));
  assert.ok(list.bottom <= 844, 'inside the window: ' + JSON.stringify(list));
  await shot(page, 'phone-next-projects');
  assert.deepEqual(errors, []);
});

test('a phone\'s /next Chats drawer never scrolls sideways at 375 and 390 wide, with long titles and an Archived count', { timeout: 120000 }, async (t) => {
  const server = await remoteDaemon(t, { setup });
  const long = 'A chat title that runs on well past the width of any phone drawer, with no break';
  const project = (await server.desk('/projects', 'POST', { name: 'A-project-name-with-no-spaces-that-is-wider-than-the-drawer', work: { kind: 'p9' } })).body.project.id;
  const make = async (title, extra = {}) => {
    const id = (await server.desk('/chat', 'POST', { provider: 'claude', title, ...extra })).body.conversation;
    assert.equal((await server.desk('/chat/' + id + '/prompt', 'POST', { text: 'hi' })).status, 202);
    for (let i = 0; i < 100 && !(await server.desk('/chat')).body.conversations.find((c) => c.id === id && c.state !== 'turn'); i++) await new Promise((r) => setTimeout(r, 100));
    return id;
  };
  const pinned = await make(long, { project });
  await make('Unbroken-' + 'x'.repeat(90));
  await make(long + ' (second)');
  assert.equal((await server.desk('/chat/' + pinned + '/pin', 'POST', { on: true })).status, 200);
  for (const n of [1, 2, 3]) assert.equal((await server.desk('/chat/' + (await make('Archived ' + n + ' ' + long)) + '/archive', 'POST', { archived: true })).status, 200);
  const { page, errors } = await phonePage(t, server, 'next-drawer-width');
  for (const width of [375, 390]) {
    await page.setViewportSize({ width, height: 812 });
    await page.getByRole('button', { name: 'Open threads sidebar' }).click({ timeout: 30000 });
    const drawer = page.getByRole('dialog', { name: 'Chats' });
    await page.waitForFunction(() => document.querySelectorAll('[role="dialog"] [data-slot="thread-title"]').length >= 3, null, { timeout: 30000 });
    await drawer.locator('[data-slot="sidebar-archived-count"]', { hasText: '3' }).waitFor({ timeout: 15000 });
    await page.evaluate(() => Promise.allSettled(document.getAnimations().map((x) => x.finished)));
    const check = async (label, rows) => {
      await shot(page, 'phone-next-drawer-width-' + label);
      // Neither the drawer nor its scrolling list is wider than itself, and nothing in it reaches past its edges.
      const wide = await drawer.evaluate((d) => [d, d.querySelector('[data-slot="sidebar-nav"]')].map((e) => [e.scrollWidth, e.clientWidth]));
      for (const [scroll, client] of wide) assert.equal(scroll, client, `${label}: scrollWidth equals clientWidth ${JSON.stringify(wide)}`);
      assert.deepEqual(await sticksOut(page, '[role="dialog"]'), [], `${label}: nothing sticks out`);
      // Every row's card and ⋯ button, the pin and the Archived count sit inside the list, whole.
      const clipped = await drawer.evaluate((d) => {
        const nav = d.querySelector('[data-slot="sidebar-nav"]').getBoundingClientRect();
        const parts = [...d.querySelectorAll('[data-slot="thread-more"], [data-slot="thread-pinned"], [data-slot="sidebar-archived-count"], [data-slot="sidebar-thread-card"]')];
        return { more: d.querySelectorAll('[data-slot="thread-more"]').length, out: parts.filter((e) => { const b = e.getBoundingClientRect(); return b.left < nav.left - 0.5 || b.right > nav.right + 0.5; }).map((e) => e.dataset.slot + ' ' + Math.round(e.getBoundingClientRect().right) + ' > ' + Math.round(nav.right)) };
      });
      assert.equal(clipped.more, rows, `${label}: every row has its ⋯ button`);
      assert.deepEqual(clipped.out, [], `${label}: inside the list`);
      // A title too long for the row is cut short with an ellipsis, not pushed past the edge.
      assert.ok(await drawer.locator('[data-slot="thread-title"]').first().evaluate((e) => e.scrollWidth > e.clientWidth && getComputedStyle(e).textOverflow === 'ellipsis'), `${label}: the long title truncates`);
    };
    await check(String(width), 3);
    await drawer.getByRole('button', { name: /^Archived/ }).click();
    await page.waitForFunction(() => document.querySelectorAll('[role="dialog"] [data-slot="thread-more"]').length === 6, null, { timeout: 15000 });
    await check(width + '-archived', 6);
    await page.keyboard.press('Escape');
    await drawer.waitFor({ state: 'detached' });
  }
  assert.deepEqual(errors, []);
});

test('a touch phone\'s /next Chats drawer at 390 shows each row\'s ⋯ button beside its time, never on top of it', { timeout: 120000 }, async (t) => {
  const server = await remoteDaemon(t, { setup });
  const project = (await server.desk('/projects', 'POST', { name: 'A-project-name-with-no-spaces-that-is-wider-than-the-drawer', work: { kind: 'p9' } })).body.project.id;
  for (const [title, extra] of [['A chat title that runs on well past the width of any phone drawer', { project }], ['Short', {}]]) {
    const id = (await server.desk('/chat', 'POST', { provider: 'claude', title, ...extra })).body.conversation;
    assert.equal((await server.desk('/chat/' + id + '/prompt', 'POST', { text: 'hi' })).status, 202);
  }
  const { page, errors } = await phonePage(t, server, 'next-row-menu-time', { hasTouch: true });
  assert.ok(await page.evaluate(() => matchMedia('(hover: none)').matches), 'the touch phone has no hover');
  await page.getByRole('button', { name: 'Open threads sidebar' }).click({ timeout: 30000 });
  const drawer = page.getByRole('dialog', { name: 'Chats' });
  await page.waitForFunction(() => document.querySelectorAll('[role="dialog"] [data-slot="thread-updated"]').length >= 2, null, { timeout: 30000 });
  await page.evaluate(() => Promise.allSettled(document.getAnimations().map((x) => x.finished)));
  await shot(page, 'phone-next-row-menu-time');
  const rows = await drawer.evaluate((d) => [...d.querySelectorAll('[data-slot="sidebar-thread"]')].map((row) => {
    const more = row.querySelector('[data-slot="thread-more"]'), time = row.querySelector('[data-slot="thread-updated"]');
    const m = more.getBoundingClientRect(), r = time.getBoundingClientRect();
    return { time: time.textContent, shown: getComputedStyle(more).opacity, gap: Math.round(m.left - r.right), overlap: m.left < r.right && r.left < m.right && m.top < r.bottom && r.top < m.bottom };
  }));
  assert.ok(rows.length >= 2, 'two rows ' + JSON.stringify(rows));
  for (const row of rows) {
    assert.equal(row.shown, '1', 'the ⋯ button shows without a hover ' + JSON.stringify(row));
    assert.ok(row.time, 'the row shows its time ' + JSON.stringify(row));
    assert.equal(row.overlap, false, 'the ⋯ button and the time never overlap ' + JSON.stringify(row));
  }
  assert.deepEqual(errors, []);
});

// A phone with a chat that has replied: the drawer's ready, and what the screens look like (P9_SHOT lines).
async function phoneWithChat(t, name, contextOptions) {
  const server = await remoteDaemon(t, { setup });
  const created = await server.desk('/chat', 'POST', { provider: 'claude' });
  assert.equal((await server.desk('/chat/' + created.body.conversation + '/prompt', 'POST', { text: 'hello from the desk' })).status, 202);
  const { page, errors, session } = await phonePage(t, server, name, contextOptions);
  await page.getByText('echo:hello from the desk', { exact: true }).waitFor({ timeout: 30000 });
  return { server, page, errors, session, chat: created.body.conversation };
}

// A phone opened again shows its saved list first. A chat written in elsewhere since then is the one it opens, but not over
// a message box already in use: that chat stays open, with its words.
test('a phone\'s /next stays on the chat being typed in when the fresh list has a newer one, and else opens the newer one', { timeout: 120000 }, async (t) => {
  const { server, page, errors, chat } = await phoneWithChat(t, 'next-saved-list');
  // Its question has a field in the thread, saved with the list once the page has read it.
  assert.equal((await server.desk('/chat/' + chat + '/prompt', 'POST', { text: 'ask-text' })).status, 202);
  await page.getByText('Name it').first().waitFor({ timeout: 20000 });
  await page.reload();
  await page.waitForFunction((id) => JSON.stringify(JSON.parse(localStorage.getItem('p9-phone-cache-v1') ?? '{}').tails?.[id] ?? '').includes('Name it'), chat, { timeout: 20000 });
  const newer = (await server.desk('/chat', 'POST', { provider: 'claude' })).body.conversation;
  assert.equal((await server.desk('/chat/' + newer + '/prompt', 'POST', { text: 'written at the desk since' })).status, 202);
  const saved = await page.evaluate((chat) => { const c = JSON.parse(localStorage.getItem('p9-phone-cache-v1')); c.conversations = c.conversations.filter((x) => x.id === chat); return JSON.stringify(c); }, chat);
  await page.addInitScript((saved) => { if (location.pathname.startsWith('/next')) localStorage.setItem('p9-phone-cache-v1', saved); }, saved);
  const box = page.locator('[data-slot="chat-dock"] textarea[aria-label="Message composer"]');
  const open = (id) => page.locator(`[data-thread-chat="${id}"]`), field = open(chat).locator('input:visible, textarea:visible').first();
  for (const use of ['tapped', 'a button tapped', 'an answer typed', 'typed', 'typed, the keyboard put away', 'only read']) {
    // The list as it was before the newer chat came, and the fresh one held until the box is in use.
    await page.goto('about:blank');
    let release; const held = new Promise((r) => { release = r; });
    await page.route((u) => u.pathname === '/chat', async (r) => { if (r.request().method() === 'GET') await held; await r.continue().catch(() => {}); });
    await page.goto(server.origin + '/next/');
    await open(chat).getByText('echo:hello from the desk', { exact: true }).waitFor({ timeout: 30000 });
    if (use === 'tapped') await box.click();
    // On an iPhone a tapped button takes no focus.
    if (use === 'a button tapped') await page.locator('[data-slot="chat-dock"] [aria-label="Attach file"]').first().dispatchEvent('pointerdown');
    if (use === 'an answer typed') await field.fill('half a name');
    if (use.startsWith('typed')) await box.fill('half a thought');
    if (use.endsWith('away')) await box.evaluate((b) => b.blur());
    release();
    // The words kept from last time are in its box too, and hold nothing back.
    if (use === 'only read') { await open(newer).getByText('echo:written at the desk since', { exact: true }).waitFor({ timeout: 30000 }); continue; }
    await page.waitForFunction((id) => JSON.parse(localStorage.getItem('p9-phone-cache-v1')).conversations.some((c) => c.id === id), newer, { timeout: 30000 });
    await page.waitForTimeout(500);
    assert.equal(await open(chat).count(), 1, `the chat whose box is in use stays open: ${use}`);
    assert.equal(await box.inputValue(), use.startsWith('typed') ? 'half a thought' : '', `its words stay in its box: ${use}`);
    if (use === 'an answer typed') assert.equal(await field.inputValue(), 'half a name', 'the answer stays in its field');
    await shot(page, 'phone-next-saved-list-' + use.replace(/\W+/g, '-'));
  }
  assert.deepEqual(errors, []);
});

// The session ends as a message is sent: the 401 goes to the login, and after it the message is back in the box, not
// sent; sent again, the chat has it once.
test('a phone\'s /next gives a message back after a 401 on Send and the sign-in, and it is sent once', { timeout: 120000 }, async (t) => {
  const { server, page, errors, chat } = await phoneWithChat(t, 'next-send-401');
  const box = page.locator('[data-slot="chat-dock"] textarea[aria-label="Message composer"]');
  const posts = [];
  page.on('request', (r) => { if (r.method() === 'POST' && new URL(r.url()).pathname === `/chat/${chat}/prompt`) posts.push(r.postDataJSON()?.text); });
  await page.route((u) => u.pathname === `/chat/${chat}/prompt`, (r) => r.fulfill({ status: 401, json: { error: 'login-required' } }), { times: 1 });
  await box.fill('sent as the sign-in ended');
  await box.press('Enter');
  await page.waitForURL(/\/login(#chat=[0-9a-f-]{36})?$/);
  await page.getByRole('status').getByText(/Your sign-in ended/).waitFor({ timeout: 5000 });
  await page.goto(server.origin + '/next/#chat=' + chat);
  await page.getByText('echo:hello from the desk', { exact: true }).waitFor({ timeout: 30000 });
  for (const end = Date.now() + 10000; (await box.inputValue()) !== 'sent as the sign-in ended';) { assert.ok(Date.now() < end, 'the message is back in the box'); await page.waitForTimeout(100); }
  await shot(page, 'phone-next-send-401-kept');
  await box.press('Enter');
  await page.getByText('echo:sent as the sign-in ended', { exact: true }).waitFor({ timeout: 30000 });
  const said = (await server.desk(`/chat/events?after=0&only=${chat}`)).body.events.filter((e) => e.type === 'user' && e.data?.text === 'sent as the sign-in ended');
  assert.deepEqual([posts.length, said.length], [2, 1], 'one refused send, one that reached the chat');
  assert.deepEqual(errors, []);
});

// The send box: one tap sends and keeps the box, an empty box sends nothing, text typed mid-turn turns Stop back into
// Send and goes as one steer with no cancel, text the box got with no input event goes on the Stop tap, and a Stop from
// another device leaves the box sending to this chat.
test('a phone\'s /next send box sends on one tap, steers mid-turn without a cancel, and still sends after a Stop elsewhere', { timeout: 120000 }, async (t) => {
  const { server, page, errors, chat } = await phoneWithChat(t, 'next-send-box');
  const dock = page.locator('[data-slot="chat-dock"]'), box = dock.locator('textarea[aria-label="Message composer"]');
  const mark = (name) => dock.getByRole('button', { name, exact: true });
  const posts = [];
  page.on('request', (r) => { const at = new URL(r.url()).pathname; if (r.method() === 'POST' && [`/chat/${chat}/prompt`, `/chat/${chat}/cancel`].includes(at)) posts.push([at.slice(chat.length + 7), r.postDataJSON()?.text ?? null]); });
  await box.fill('one tap');
  await mark('Send').click();
  await page.getByText('echo:one tap', { exact: true }).waitFor({ timeout: 30000 });
  assert.equal(await box.inputValue(), '');
  assert.equal(await box.evaluate((el) => el === document.activeElement), true, 'the box keeps the focus for the next message');
  assert.equal(await mark('Send').isDisabled(), true, 'an empty box has nothing to send');
  await mark('Send').click({ force: true });
  await page.waitForTimeout(500);
  assert.deepEqual(posts, [['prompt', 'one tap']], 'a tap on an empty box sends nothing');
  // Typed while a send is on its way: the box keeps every word, whatever the send's answer does when it lands.
  let release; const held = new Promise((r) => { release = r; });
  await page.route((u) => u.pathname === `/chat/${chat}/prompt`, async (r) => { await held; await r.continue(); }, { times: 1 });
  await box.fill('look');
  await box.press('Enter');
  await box.pressSequentially('up failed');
  release();
  await page.getByText('echo:look', { exact: true }).waitFor({ timeout: 30000 });
  await page.waitForTimeout(300);
  assert.equal(await box.inputValue(), 'up failed', 'nothing typed during the send is cut or lost');
  await box.fill('');
  // Mid-turn: the mark is Stop until text is typed, then Send, and the text goes in as a steer.
  await box.fill('tools 3');
  await box.press('Enter');
  await mark('Stop').waitFor({ timeout: 30000 });
  await box.fill('steer me');
  await mark('Send').waitFor({ timeout: 5000 });
  await mark('Send').click();
  await page.getByText('got:steer me', { exact: true }).waitFor({ timeout: 30000 });
  assert.deepEqual(posts.slice(2), [['prompt', 'tools 3'], ['prompt', 'steer me']], 'one steer, no cancel');
  await mark('Send').waitFor({ timeout: 30000 });
  // Stopped from the desk mid-turn: the phone's box still sends to this chat.
  await box.fill('slow');
  await box.press('Enter');
  await mark('Stop').waitFor({ timeout: 30000 });
  // Text in the box with no input event (a keyboard's late commit) leaves the mark at Stop: the tap sends it, nothing is stopped.
  // The keyboard commits on the tap itself, so the text lands in that click, ahead of P9's handler: set earlier, any
  // re-render of the box in between resets it to the empty draft and the test taps an empty box.
  await page.evaluate(() => addEventListener('click', () => { document.querySelector('[data-slot="chat-dock"] textarea[aria-label="Message composer"]').value = 'nudge'; }, { once: true, capture: true }));
  await mark('Stop').click();
  await page.getByText('nudge', { exact: true }).waitFor({ timeout: 15000 });
  await page.waitForTimeout(500);
  assert.deepEqual(posts.slice(4), [['prompt', 'slow'], ['prompt', 'nudge']], 'the tap sent the text and stopped nothing');
  assert.equal(await box.inputValue(), '');
  assert.equal((await server.desk(`/chat/${chat}/cancel`, 'POST', { reason: 'desk' })).status < 300, true);
  await mark('Send').waitFor({ timeout: 30000 });
  await box.fill('after the stop');
  await box.press('Enter');
  await page.getByText(/^(echo|got):after the stop$/).first().waitFor({ timeout: 30000 }); // the held nudge may still be running
  assert.deepEqual(posts.at(-1), ['prompt', 'after the stop']);
  await shot(page, 'phone-next-send-box');
  assert.deepEqual(errors, []);
});

test('a phone\'s /next keeps the status line off the chat screen and shows it at the foot of the drawer', { timeout: 120000 }, async (t) => {
  const { page, errors } = await phoneWithChat(t, 'next-status-drawer');
  await shot(page, 'phone-next-chat');
  const onChat = { bar: await page.locator('[data-slot="status-bar"]').count(), words: await page.getByText(/^(Chat live|\d+ running)$/).count() };
  await page.getByRole('button', { name: 'Open threads sidebar' }).click();
  const drawer = page.getByRole('dialog', { name: 'Chats' });
  await drawer.waitFor();
  await page.evaluate(() => Promise.allSettled(document.getAnimations().map((x) => x.finished)));
  await shot(page, 'phone-next-drawer');
  assert.deepEqual(onChat, { bar: 0, words: 0 }, 'no status line, Chat live or N running on the chat screen');
  const status = drawer.locator('[data-slot="status-bar"]');
  await status.locator('[data-slot="chat-feed"]', { hasText: 'Chat live' }).waitFor({ timeout: 15000 });
  assert.match(await status.locator('[data-slot="run-count"]').innerText(), /^\d+ running$/);
  // At the foot: the drawer's last row, under everything else in it.
  const above = await status.evaluate((s) => {
    const top = s.getBoundingClientRect().top;
    return [...s.closest('[role="dialog"]').querySelectorAll('button, a, span')].filter((e) => !s.contains(e) && e.getBoundingClientRect().height && e.getBoundingClientRect().bottom > top + 1).map((e) => e.textContent.trim() || e.ariaLabel);
  });
  assert.deepEqual(above, [], 'nothing in the drawer below the status line');
  assert.ok((await status.boundingBox()).y + 24 <= 844, 'the status line is on the screen');
  assert.deepEqual(await sticksOut(page, '[role="dialog"]'), []);
  assert.deepEqual(errors, []);
});

test('a phone\'s /next bottom nav has Terminal and Bento, and each opens its view', { timeout: 120000 }, async (t) => {
  const { page, errors } = await phoneWithChat(t, 'next-terminal-bento');
  const nav = page.locator('[data-slot="phone-nav"]');
  const tab = (name) => nav.getByRole('button', { name, exact: true });
  assert.deepEqual(await nav.getByRole('button').allInnerTexts(), ['Chat', 'Usage', 'Library', 'Files', 'Terminal', 'Bento']);
  await tab('Terminal').click();
  assert.equal(await tab('Terminal').getAttribute('aria-current'), 'page');
  const term = page.locator('[data-slot="dev-terminal"]');
  await term.waitFor({ timeout: 15000 });
  assert.equal(await page.locator('[data-slot="chat-dock"]').count(), 0, 'no message box under the terminal');
  // A shell on the daemon: what is typed runs there. (A machine without tmux says so instead.)
  await page.waitForFunction(() => document.querySelector('[data-slot="dev-terminal-note"]') || document.querySelector('[data-slot="dev-terminal-screen"] .xterm'), null, { timeout: 20000 });
  if (await page.locator('[data-slot="dev-terminal-note"]').count()) assert.match(await page.locator('[data-slot="dev-terminal-note"]').innerText(), /tmux/);
  else {
    await term.locator('[data-slot="terminal-keys"]').getByRole('button', { name: 'Esc', exact: true }).waitFor();
    await page.waitForFunction(() => document.querySelector('[data-slot="dev-terminal-state"]')?.textContent && !document.querySelector('[data-slot="terminal-keys"] button[disabled]'), null, { timeout: 20000 });
    await page.locator('[data-slot="dev-terminal-screen"]').click();
    await page.keyboard.type('echo phone-$((6*7))\n');
    await page.waitForFunction(() => /phone-42/.test(document.querySelector('[data-slot="dev-terminal-screen"]').textContent), null, { timeout: 20000 });
  }
  const fill = await term.evaluate((e) => ({ bottom: e.getBoundingClientRect().bottom, nav: document.querySelector('[data-slot="phone-nav"]').getBoundingClientRect().top }));
  assert.ok(fill.nav - fill.bottom < 64, 'the terminal fills the screen down to the nav: ' + JSON.stringify(fill));
  await shot(page, 'phone-next-terminal');
  await tab('Bento').click();
  assert.equal(await tab('Bento').getAttribute('aria-current'), 'page');
  await page.locator('[data-slot="phone-bento"] .k9-root').waitFor({ timeout: 15000 });
  await page.waitForFunction(() => document.querySelector('[data-slot="phone-bento"] .k9-root')?.childElementCount > 0, null, { timeout: 20000 });
  assert.equal(await term.count(), 0, 'the terminal left with its tab');
  // The desktop's board, Omakase too (the bar draws after the first tiles); Edit layout is hidden this narrow.
  await page.locator('[data-slot="phone-bento"] [data-k9="omakase"]').waitFor({ timeout: 15000 });
  assert.equal(await page.locator('[data-slot="phone-bento"] [data-k9="edit"]').isVisible(), false, 'no Edit layout on a phone');
  await page.waitForTimeout(1000);
  await shot(page, 'phone-next-bento');
  // Back from Bento by a search pick (not the Chat tab): the chat shows with its message box, which takes a tap.
  await page.getByRole('button', { name: 'Search chats' }).click();
  await page.locator('input[aria-label="Search chats"]').fill('hello from the desk');
  await page.locator('[data-slot="command-item"]', { hasText: 'hello from the desk' }).first().click({ timeout: 30000 });
  await page.getByText('echo:hello from the desk', { exact: true }).waitFor();
  assert.equal(await page.locator('[data-slot="phone-bento"]').count(), 0, 'Bento closed for the picked chat');
  assert.equal(await tab('Chat').getAttribute('aria-current'), 'page');
  const box = page.locator('[data-slot="chat-dock"] textarea');
  await box.click();
  assert.equal(await page.evaluate(() => document.activeElement === document.querySelector('[data-slot="chat-dock"] textarea')), true, 'the message box has the focus');
  assert.deepEqual(errors, []);
});

// The terminal's code (xterm, a third of the page's JS) is its own file, loaded when Terminal opens. When that load fails,
// Terminal says so, and opening it again loads it.
test('a phone\'s /next Terminal whose code did not load says so, and loads it when opened again', { timeout: 120000 }, async (t) => {
  const astro = path.join(root, 'apps/web/dist/_astro');
  const termFiles = [];
  for (const file of await readdir(astro)) if (file.endsWith('.js') && (await readFile(path.join(astro, file), 'utf8')).includes('xterm-helper-textarea')) termFiles.push(file);
  assert.ok(termFiles.length, 'the built terminal file');
  // The page's service worker would serve the file past the test's route.
  const { page } = await phoneWithChat(t, 'next-terminal-retry', { serviceWorkers: 'block' });
  let failed = 0;
  await page.route((url) => termFiles.some((file) => url.pathname.endsWith('/_astro/' + file)), (route) => { failed++; return route.abort(); });
  const tab = (name) => page.locator('[data-slot="phone-nav"]').getByRole('button', { name, exact: true });
  await tab('Terminal').click();
  await page.locator('[data-slot="dev-terminal-state"]', { hasText: 'Terminal did not load. Open it again to retry' }).waitFor({ timeout: 20000 });
  assert.ok(failed >= 1, 'the terminal file was asked for and failed');
  assert.equal(await page.locator('[data-slot="dev-terminal-screen"] .xterm').count(), 0);
  await page.unrouteAll();
  await tab('Chat').click();
  await tab('Terminal').click();
  await page.waitForFunction(() => document.querySelector('[data-slot="dev-terminal-note"]') || document.querySelector('[data-slot="dev-terminal-screen"] .xterm'), null, { timeout: 20000 });
  assert.notEqual(await page.locator('[data-slot="dev-terminal-state"]').innerText(), 'Terminal did not load. Open it again to retry');
});

test('a phone\'s /next Terminal pastes, copies, and picks, makes and stops terminals, at 360 and 390 px', { timeout: 120000 }, async (t) => {
  const { server, page, errors } = await phoneWithChat(t, 'next-terminal-picker');
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write'], { origin: server.origin });
  await page.locator('[data-slot="phone-nav"]').getByRole('button', { name: 'Terminal', exact: true }).click();
  const term = page.locator('[data-slot="dev-terminal"]'), screen = page.locator('[data-slot="dev-terminal-screen"]');
  const shows = (text) => page.waitForFunction((x) => document.querySelector('[data-slot="dev-terminal-screen"] .xterm-rows')?.textContent.includes(x), text, { timeout: 20000 });
  const connected = () => page.waitForFunction(() => document.querySelector('[data-slot="dev-terminal-state"]')?.textContent === 'Connected', null, { timeout: 20000 });
  await connected();
  // Paste: the clipboard goes in on the tap, and Enter runs it. A phone's terminal has P9_PHONE=1 (start.phone).
  await page.evaluate(() => navigator.clipboard.writeText('echo paste-$((6*7))-$P9_PHONE'));
  await term.getByRole('button', { name: 'Paste', exact: true }).click();
  await shows('echo paste-$((6*7))-$P9_PHONE');
  await screen.click();
  await page.keyboard.press('Enter');
  await shows('paste-42-1');
  // The copy sheet: a double tap opens the terminal's text to select and copy.
  const cdp = await page.context().newCDPSession(page), box = await screen.boundingBox(), at = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  for (let i = 0; i < 2; i++) { await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [at] }); await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }); await page.waitForTimeout(80); }
  const sheet = page.getByRole('dialog', { name: 'Copy from terminal' });
  await sheet.waitFor({ timeout: 5000 });
  assert.match(await sheet.locator('pre').innerText(), /paste-42/);
  assert.ok(await sheet.getByRole('button', { name: 'Copy all', exact: true }).isVisible());
  assert.deepEqual(await sticksOut(page, '[data-slot="terminal-copy"]'), [], 'the copy sheet fits at 390');
  await shot(page, 'phone-next-terminal-copy');
  await page.keyboard.press('Escape');
  await sheet.waitFor({ state: 'detached' });
  // The picker: New makes a second running terminal, listed in it; Stop ends the open one, which leaves the picker.
  const picker = page.locator('[data-slot="terminal-picker"]'), choose = term.getByRole('button', { name: 'Choose terminal' });
  const listed = async () => { await choose.click(); await picker.waitFor(); const n = await picker.getByRole('menuitemradio').count(); await page.keyboard.press('Escape'); await picker.waitFor({ state: 'detached' }); return n; };
  assert.equal(await listed(), 1);
  const first = (await server.desk('/terminals')).body.terminals.filter((x) => x.state === 'running').map((x) => x.id);
  await term.getByRole('button', { name: 'New terminal' }).click();
  await page.waitForFunction(() => document.querySelector('[data-slot="dev-terminal-screen"] .xterm-rows') && !/paste-42/.test(document.querySelector('[data-slot="dev-terminal-screen"] .xterm-rows').textContent), null, { timeout: 20000 });
  await connected();
  const running = () => server.desk('/terminals').then((r) => r.body.terminals.filter((x) => x.state === 'running').map((x) => x.id));
  const made = (await running()).filter((id) => !first.includes(id));
  assert.equal(made.length, 1, 'New made one terminal');
  await choose.click();
  await picker.waitFor();
  assert.equal(await picker.getByRole('menuitemradio').count(), 2, 'both terminals are in the picker');
  assert.equal(await picker.getByRole('menuitemradio', { checked: true }).count(), 1);
  // Two terminals made within the same minute read apart (two made in the same second share a name: by id they are still two), and
  // the picker's time is the button's, in one format.
  const names = await picker.getByRole('menuitemradio').allInnerTexts(), open = (await choose.innerText()).replace('Terminal · ', '').trim();
  const seconds = (await server.desk('/terminals')).body.terminals.filter((x) => x.id === first[0] || x.id === made[0]).map((x) => Math.floor(x.created / 1000));
  assert.equal(seconds.length, 2);
  assert.equal(new Set(names).size, new Set(seconds).size, 'the two terminals read apart: ' + names.join(' | '));
  assert.ok((await picker.getByRole('menuitemradio', { checked: true }).innerText()).includes(open), `the button's ${open} is in the open terminal's picker name`);
  for (const width of [360, 390]) {
    await page.setViewportSize({ width, height: 844 });
    await page.evaluate(() => Promise.allSettled(document.getAnimations().map((x) => x.finished)));
    // Its bar and key row (xterm keeps its own measuring spans off to the side).
    const out = await term.evaluate((d) => { const r = d.getBoundingClientRect(); return [...d.querySelectorAll('button, [data-slot="dev-terminal-state"]')]
      .map((e) => [e.textContent.trim() || e.ariaLabel, e.getBoundingClientRect()]).filter(([, b]) => b.left < Math.max(0, r.left) - 1 || b.right > Math.min(innerWidth, r.right) + 1).map(([n]) => n); });
    assert.deepEqual(out, [], `the terminal's bar and keys fit at ${width}`);
    for (const name of ['Choose terminal', 'New terminal', 'Stop terminal']) assert.ok(await term.getByRole('button', { name }).isVisible(), name + ' at ' + width);
  }
  await shot(page, 'phone-next-terminal-picker');
  await page.keyboard.press('Escape');
  await picker.waitFor({ state: 'detached' });
  await term.getByRole('button', { name: 'Stop terminal' }).click();
  for (let i = 0; i < 100 && (await running()).includes(made[0]); i++) await new Promise((r) => setTimeout(r, 100));
  assert.deepEqual(await running(), first, 'Stop ended the new terminal');
  await connected();
  await shows('paste-42'); // the first terminal is open again
  assert.equal(await listed(), 1, 'the stopped terminal left the picker');
  // Offline (as the old phone page): the terminal closes and says so, New and Stop wait; back online, it opens again.
  const state = () => page.locator('[data-slot="dev-terminal-state"]').innerText();
  const net = (on) => page.evaluate((v) => { Object.defineProperty(navigator, 'onLine', { get: () => v, configurable: true }); dispatchEvent(new Event(v ? 'online' : 'offline')); }, on);
  await net(false);
  await page.waitForFunction(() => document.querySelector('[data-slot="dev-terminal-state"]')?.textContent === 'Offline: closed', null, { timeout: 5000 });
  assert.deepEqual([await term.getByRole('button', { name: 'New terminal' }).isDisabled(), await term.getByRole('button', { name: 'Stop terminal' }).isDisabled()], [true, true], 'New and Stop wait offline');
  assert.equal(await term.getByRole('button', { name: 'Refresh', exact: true }).count(), 0, 'no Refresh while offline');
  assert.ok(await page.locator('[data-slot="dev-terminal-state"]').evaluate((e) => e.scrollWidth <= e.clientWidth), 'the offline words are whole at 390');
  await shot(page, 'phone-next-terminal-offline');
  await net(true);
  await connected();
  assert.equal(await state(), 'Connected');
  assert.deepEqual([await term.getByRole('button', { name: 'New terminal' }).isDisabled(), await term.getByRole('button', { name: 'Stop terminal' }).isDisabled()], [false, false]);
  assert.deepEqual(errors, []);
});

test('a phone\'s /next part whose code did not load says so in its place with Try again, and the rest of the window stays', { timeout: 120000 }, async (t) => {
  // The service worker would serve the chunk past page.route.
  const { page } = await phoneWithChat(t, 'next-part-failed', { serviceWorkers: 'block' });
  const chunk = /\/phone-board[-.][^/]*\.js(\?.*)?$/;
  await page.route(chunk, (route) => route.abort());
  const nav = page.locator('[data-slot="phone-nav"]');
  await nav.getByRole('button', { name: 'Bento', exact: true }).click();
  const failed = page.locator('[data-slot="part-failed"]');
  await failed.waitFor({ timeout: 15000 });
  assert.equal(await failed.getAttribute('role'), 'alert');
  assert.match(await failed.innerText(), /^This part of P9 did not load\.\s*Try again$/);
  assert.ok(await nav.isVisible(), 'the bottom nav is still there');
  await shot(page, 'phone-next-part-failed');
  // Try again while it still fails: the line stays, and its button comes back.
  await failed.getByRole('button', { name: 'Try again' }).click();
  await page.waitForTimeout(500);
  assert.ok(await failed.getByRole('button', { name: 'Try again' }).isEnabled());
  // Back on the network: Try again loads it, and the next visit has it at once.
  await page.unrouteAll();
  await failed.getByRole('button', { name: 'Try again' }).click();
  await page.locator('[data-slot="phone-bento"] .k9-root').waitFor({ timeout: 15000 });
  assert.equal(await failed.count(), 0);
  await nav.getByRole('button', { name: 'Chat', exact: true }).click();
  await nav.getByRole('button', { name: 'Bento', exact: true }).click();
  await page.locator('[data-slot="phone-bento"] .k9-root').waitFor({ timeout: 15000 });
  assert.equal(await failed.count(), 0, 'a later visit gets the loaded part');
});

test('a phone\'s /next whose chat dialogs did not load says nothing until one is asked for', { timeout: 120000 }, async (t) => {
  const { page } = await phoneWithChat(t, 'next-dialogs-failed', { serviceWorkers: 'block' });
  await page.route(/\/chat-dialogs[-.][^/]*\.js(\?.*)?$/, (route) => route.abort());
  await page.reload();
  await page.getByText('echo:hello from the desk', { exact: true }).waitFor({ timeout: 30000 });
  const failed = page.locator('[data-slot="part-failed"]');
  await failed.waitFor({ state: 'attached', timeout: 15000 });
  assert.equal(await failed.isVisible(), false, 'no line nobody asked for');
  await page.getByRole('button', { name: 'Open threads sidebar' }).click();
  const drawer = page.getByRole('dialog', { name: 'Chats' });
  await drawer.getByRole('button', { name: /^More for / }).first().click();
  await page.getByRole('menuitem', { name: 'Rename…' }).click();
  await failed.waitFor({ state: 'visible', timeout: 5000 });
  await page.unrouteAll();
  await page.keyboard.press('Escape'); // the Chats drawer, over the line
  await drawer.waitFor({ state: 'detached', timeout: 5000 });
  await failed.getByRole('button', { name: 'Try again' }).click();
  await page.locator('[data-slot="rename-chat"]').waitFor({ timeout: 15000 });
});

test('a phone\'s /next Terminal: the shell gets the phone\'s width, hostile output stays text, keys typed offline or older than their lease never run, and a locked phone\'s terminal closes', { timeout: 120000 }, async (t) => {
  const { server, page, errors } = await phoneWithChat(t, 'next-terminal-guard');
  const context = page.context();
  await page.locator('[data-slot="phone-nav"]').getByRole('button', { name: 'Terminal', exact: true }).click();
  const term = page.locator('[data-slot="dev-terminal"]'), rows = '[data-slot="dev-terminal-screen"] .xterm-rows';
  const screen = () => page.locator(rows).innerText();
  const shows = (text) => page.waitForFunction(([r, x]) => document.querySelector(r)?.textContent.includes(x), [rows, text], { timeout: 20000 });
  const stateIs = (re) => page.waitForFunction((src) => new RegExp(src).test(document.querySelector('[data-slot="dev-terminal-state"]')?.textContent ?? ''), re.source, { timeout: 20000 });
  const connected = () => stateIs(/^Connected$/);
  const type = async (line) => { await page.locator('[data-slot="dev-terminal-screen"]').click(); await page.keyboard.type(line); await page.keyboard.press('Enter'); };
  const refresh = async () => { await term.getByRole('button', { name: 'Refresh', exact: true }).click(); await connected(); };
  await connected();
  // Typed on the phone, run by the shell; the echo (not the typed line) holds the joined marker.
  await type('echo P9-PHONE-4""2');
  await shows('P9-PHONE-42');
  // The shell sees the phone's width, and a wider screen widens it.
  const cols = async () => Number([...(await screen()).matchAll(/COLS-(\d+)-END/g)].at(-1)?.[1]);
  await type('echo COLS-$(tput cols)-END');
  await page.waitForFunction((r) => /COLS-\d+-END/.test(document.querySelector(r)?.textContent), rows, { timeout: 10000 });
  const narrow = await cols();
  assert.ok(narrow >= 20 && narrow < 60, 'phone columns ' + narrow);
  await page.setViewportSize({ width: 844, height: 390 });
  await page.waitForTimeout(300);
  await type('clear; echo COLS-$(tput cols)-END');
  await page.waitForFunction(([r, old]) => { const m = /COLS-(\d+)-END/.exec(document.querySelector(r).textContent); return m && Number(m[1]) !== old; }, [rows, narrow], { timeout: 10000 });
  assert.ok((await cols()) > narrow, 'a wider screen gives more columns');
  await page.setViewportSize({ width: 390, height: 844 });
  // Hostile output is text: no script runs, OSC 52 does not write the clipboard, the markup shows literally, and an
  // OSC 8 link, hovered and tapped, opens nothing (xterm's core would confirm and then window.open).
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: server.origin });
  await page.evaluate(() => navigator.clipboard.writeText('clipboard-before'));
  await page.evaluate(() => {
    const calls = window.p9calls = { clip: 0, confirm: 0, open: 0 };
    const write = navigator.clipboard.writeText.bind(navigator.clipboard);
    navigator.clipboard.writeText = (text) => { calls.clip++; return write(text); };
    window.confirm = () => { calls.confirm++; return true; };
    window.open = () => { calls.open++; return null; };
  });
  await type("clear; printf '<img src=x onerror=window.p9pwn=1>\\x1b]52;c;cDlwd24=\\x07%s-OK\\n' HOSTILE");
  await shows('HOSTILE-OK');
  assert.ok((await screen()).includes('<img src=x onerror=window.p9pwn=1>'));
  assert.equal(await page.evaluate(() => window.p9pwn), undefined);
  assert.equal(await page.locator('[data-slot="dev-terminal-screen"] img').count(), 0);
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), 'clipboard-before');
  // The typed line holds '%s-OK' and 'LINK' apart, so the wait cannot return on the typed line.
  await type("clear; printf '\\x1b]8;;https://attacker.example/\\x07TAPLINK\\x1b]8;;\\x07 %s-OK\\n' LINK");
  await shows('LINK-OK');
  const link = await page.locator(rows + ' span', { hasText: 'TAPLINK' }).first().boundingBox();
  await page.mouse.move(link.x + 5, link.y + link.height / 2);
  await page.mouse.move(link.x + 15, link.y + link.height / 2);
  await page.mouse.down(); await page.mouse.up();
  await page.waitForTimeout(300);
  assert.deepEqual(await page.evaluate(() => window.p9calls), { clip: 0, confirm: 0, open: 0 });
  // Keys typed while offline are dropped, not sent when the terminal comes back.
  const net = (on) => page.evaluate((v) => { Object.defineProperty(navigator, 'onLine', { get: () => v, configurable: true }); dispatchEvent(new Event(v ? 'online' : 'offline')); }, on);
  await net(false);
  await stateIs(/^Offline/);
  await page.locator('[data-slot="dev-terminal-screen"]').click(); await page.keyboard.type('echo P9-OFF-4""2'); await page.keyboard.press('Enter');
  await net(true);
  await connected();
  await type('echo P9-ON-4""2');
  await shows('P9-ON-42');
  assert.ok(!(await screen()).includes('P9-OFF'), 'an offline key reached the shell');
  // A stalled page: a paste whose input event is 6.5 s older than the newest lease goes out with the lease the page held
  // when it happened, so the daemon refuses it (4408) rather than running it with a fresh lease.
  const area = '[data-slot="dev-terminal-screen"] .xterm-helper-textarea';
  await page.evaluate(async (sel) => {
    const data = new DataTransfer(); data.setData('text/plain', 'echo P9-STALL-4""2\r');
    const old = new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true });
    await new Promise((resolve) => setTimeout(resolve, 6500));
    document.querySelector(sel).dispatchEvent(old);
  }, area);
  await stateIs(/^Closed/);
  await refresh();
  await type('echo P9-AFTER-4""2');
  await shows('P9-AFTER-42');
  assert.ok(!(await screen()).includes('P9-STALL-42'), 'an input event older than its lease reached the shell');
  // IME text: the composition ended 6.5 s before a keydown forces xterm to send it; it goes out stamped with the
  // compositionend time, so it never reaches the shell. Then the same with a keydown 229 queued first.
  for (const [marker, key] of [['IME', { key: 'Enter', code: 'Enter', keyCode: 13 }], ['TWO', { key: 'Process', keyCode: 229 }]]) {
    await page.evaluate(async ([sel, marker, key]) => {
      const box = document.querySelector(sel), text = 'echo P9-' + marker + '-4""2' + (marker === 'TWO' ? '\r' : '');
      box.focus();
      box.dispatchEvent(new CompositionEvent('compositionstart', { data: '', bubbles: true }));
      box.value += text; box.selectionStart = box.selectionEnd = box.value.length;
      box.dispatchEvent(new CompositionEvent('compositionupdate', { data: text, bubbles: true }));
      await new Promise((resolve) => setTimeout(resolve, 50));
      const down = new KeyboardEvent('keydown', { ...key, bubbles: true, cancelable: true });
      const ended = new CompositionEvent('compositionend', { data: text, bubbles: true });
      await new Promise((resolve) => setTimeout(resolve, 6500));
      if (marker === 'IME') { box.dispatchEvent(ended); box.dispatchEvent(down); } else { box.dispatchEvent(down); box.dispatchEvent(ended); }
    }, [area, marker, key]);
    // Sent and refused: the daemon closes the terminal on an input older than its lease (4408), as the stall above.
    await stateIs(/^Closed/);
    await refresh();
    await type('echo P9-AFTER' + marker + '-4""2');
    await shows('P9-AFTER' + marker + '-42');
    assert.ok(!(await screen()).includes('P9-' + marker + '-42'), marker + ' text older than its lease reached the shell');
  }
  // A locked phone: its terminal shows closed, with the key row off.
  const devices = (await server.desk('/devices')).body.devices;
  assert.equal(devices.length, 1);
  assert.equal((await server.desk('/devices/' + devices[0].id + '/lock', 'POST')).status, 200);
  await stateIs(/^Closed/);
  assert.equal(await page.locator('[data-slot="terminal-keys"] button:not([disabled])').count(), 0);
  await shot(page, 'phone-next-terminal-locked');
  assert.deepEqual(errors.filter((e) => !/401|403|4408|WebSocket/.test(e)), []);
});

test('a phone\'s /next bottom nav fits its six tabs at 360 px, no label clipped or wrapped', { timeout: 120000 }, async (t) => {
  const { page, errors } = await phoneWithChat(t, 'next-nav-360');
  await page.setViewportSize({ width: 360, height: 780 });
  const nav = page.locator('[data-slot="phone-nav"]');
  assert.equal(await nav.getByRole('button').count(), 6);
  const bad = await nav.getByRole('button').evaluateAll((tabs) => tabs.flatMap((b) => {
    const r = b.getBoundingClientRect(), text = [...b.childNodes].find((n) => n.nodeType === 3 && n.textContent.trim());
    const range = document.createRange(); range.selectNodeContents(text);
    const lines = range.getClientRects(), t = range.getBoundingClientRect(), out = [];
    if (lines.length !== 1) out.push(text.textContent + ' wraps to ' + lines.length + ' lines');
    if (t.left < r.left - 0.5 || t.right > r.right + 0.5) out.push(text.textContent + ' ' + Math.round(t.left) + '..' + Math.round(t.right) + ' past its tab ' + Math.round(r.left) + '..' + Math.round(r.right));
    if (b.scrollWidth > b.clientWidth + 1) out.push(text.textContent + ' scrolls inside its tab');
    if (r.right > innerWidth + 0.5) out.push(text.textContent + ' past the screen');
    return out;
  }));
  assert.deepEqual(bad, []);
  await shot(page, 'phone-next-nav-360');
  assert.deepEqual(errors, []);
});

test('a phone\'s /next shows Comment under a touch selection in a reply, inside the thread, and Comment adds the quote to the message box', { timeout: 120000 }, async (t) => {
  const { page, errors } = await phoneWithChat(t, 'next-touch-comment', { hasTouch: true });
  const reply = page.locator('[data-reply]', { hasText: 'echo:hello from the desk' });
  // A touch on the reply, then a selection made as the screen's handles make one: no mouse or key up follows it.
  await reply.tap();
  await reply.evaluate((el) => {
    const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT); let n; while ((n = w.nextNode()) && !n.data.includes('hello from'));
    const r = document.createRange(); r.setStart(n, n.data.indexOf('hello')); r.setEnd(n, n.data.indexOf('the desk') + 8);
    getSelection().removeAllRanges(); getSelection().addRange(r);
  });
  const pop = page.locator('[data-slot="comment-pop"]');
  await pop.waitFor({ timeout: 5000 });
  // Under the selection's last line (the phone's own Copy menu sits over it), and inside the thread.
  const at = await pop.evaluate((b) => {
    const r = b.getBoundingClientRect(), s = [...getSelection().getRangeAt(0).getClientRects()].filter((x) => x.width).at(-1), v = document.querySelector('[data-slot="thread-scroll"]').getBoundingClientRect();
    return { top: r.top, bottom: r.bottom, left: r.left, right: r.right, line: s.bottom, view: { left: v.left, right: v.right, top: v.top, bottom: v.bottom } };
  });
  assert.ok(at.top >= at.line, 'Comment is under the last selected line ' + JSON.stringify(at));
  assert.ok(at.left >= at.view.left && at.right <= at.view.right && at.bottom <= at.view.bottom, 'Comment is inside the thread ' + JSON.stringify(at));
  assert.equal(await page.evaluate(() => getSelection().toString()), 'hello from the desk', 'the text stays selected, so Copy still works');
  await shot(page, 'phone-next-touch-comment');
  await pop.tap();
  const boxIn = page.locator('[data-slot="quote-box"] textarea');
  // A long comment with the keyboard up: the text scrolls and Add stays on screen.
  await page.setViewportSize({ width: 390, height: 500 });
  await boxIn.fill('a long comment line\n'.repeat(100));
  await page.waitForTimeout(300);
  await both(page, 'phone-quote-long-prompt-keyboard');
  const add = await page.locator('[data-slot="quote-box"]').getByRole('button', { name: 'Add', exact: true }).boundingBox();
  assert.ok(add && add.y >= 0 && add.y + add.height <= 500, 'Add is off screen ' + JSON.stringify(add));
  await page.setViewportSize({ width: 390, height: 844 });
  await boxIn.fill('why this?');
  await boxIn.press('Enter');
  await page.locator('[data-slot="quote-chip"]').first().waitFor({ timeout: 5000 });
  assert.equal((await page.locator('[data-slot="quote-chip"]').innerText()).trim(), '“hello from the desk” · why this?');
  await shot(page, 'phone-next-touch-comment-chip');
  assert.deepEqual(errors, []);
});

test('a phone\'s /next at 360 px wraps a long unbroken path inside its bubble, in your message and in the reply', { timeout: 120000 }, async (t) => {
  const long = ('/srv/' + 'a_very_long_folder_name_'.repeat(6)).slice(0, 120);
  const server = await remoteDaemon(t, { setup });
  const created = await server.desk('/chat', 'POST', { provider: 'claude' });
  assert.equal((await server.desk('/chat/' + created.body.conversation + '/prompt', 'POST', { text: long })).status, 202);
  const { page, errors } = await phonePage(t, server, 'next-wrap-360');
  await page.setViewportSize({ width: 360, height: 780 });
  await page.getByText('echo:' + long, { exact: true }).waitFor({ timeout: 30000 });
  // Your message's bubble (the box around its text) and the reply.
  const bubble = page.getByText(long, { exact: true }).locator('..');
  assert.equal(await bubble.count(), 1);
  await bubble.evaluate((b) => { b.dataset.test = 'your message'; });
  const over = await page.locator('[data-test], [data-reply]').evaluateAll((all) => all.flatMap((b) => {
    const r = b.getBoundingClientRect(), name = b.dataset.test ?? 'reply';
    return [...(b.scrollWidth > b.clientWidth ? [name + ' scrolls ' + b.scrollWidth + ' > ' + b.clientWidth] : []), ...(r.right > innerWidth ? [name + ' ends at ' + Math.round(r.right)] : [])];
  }));
  assert.deepEqual(over, []);
  await shot(page, 'phone-next-long-path-360');
  assert.deepEqual(errors, []);
});

// Running: the process is there and not a zombie waiting to be reaped.
const running = async (pid) => {
  try { if (process.platform !== 'linux') return process.kill(pid, 0); return !/\) Z /.test(await readFile('/proc/' + pid + '/stat', 'utf8')); } catch { return false; }
};
test('a chat whose turn ended with a background command still running offers Stop session in its side bar menu, which ends the command and says so, and a message resumes it', { timeout: 120000 }, async (t) => {
  const server = await remoteDaemon(t, { setup });
  const id = (await server.desk('/chat', 'POST', { provider: 'claude' })).body.conversation;
  assert.equal((await server.desk('/chat/' + id + '/prompt', 'POST', { text: 'bg-sleep' })).status, 202);
  const { page, errors } = await phonePage(t, server, 'next-stop-all');
  const reply = page.getByText(/^bg-sleep pid \d+$/);
  await reply.waitFor({ timeout: 30000 });
  const pid = Number((await reply.innerText()).split(' ').at(-1));
  assert.ok(await running(pid), 'the background command runs');
  // The turn is over (the composer's Stop is gone), and the chat's side bar menu still offers to stop what it left running.
  await page.locator('[data-slot="chat-dock"] textarea').first().waitFor();
  const halt = page.locator('[data-slot="chat-halt"]');
  await page.setViewportSize({ width: 1440, height: 900 });
  assert.equal(await page.getByRole('button', { name: 'Stop all', exact: true }).count(), 0, 'no Stop all in the header');
  const row = page.locator('[data-slot="sidebar-thread"]').first(), menu = async () => {
    await row.hover(); await row.locator('[data-slot="thread-more"]').click(); await page.locator('[data-slot="thread-menu"]').waitFor();
  };
  const shut = async () => { await page.keyboard.press('Escape'); await page.locator('[data-slot="thread-menu"]').waitFor({ state: 'detached' }); };
  await menu();
  for (let i = 0; i < 30 && !await halt.count(); i += 1) { await shut(); await page.waitForTimeout(500); await menu(); }
  assert.equal(await halt.innerText(), 'Stop session');
  assert.equal(await page.locator('[data-slot="chat-state"]').innerText(), 'Idle', 'the turn is over: the wide header says Idle');
  await shot(page, 'stop-session-menu-1440');
  await halt.click();
  await page.getByText('Stopped 1 background task. Everything this session started has ended.', { exact: true }).waitFor({ timeout: 15000 });
  for (let i = 0; i < 50 && await running(pid); i += 1) await page.waitForTimeout(100);
  assert.equal(await running(pid), false, 'the background command ended');
  await menu();
  assert.equal(await halt.count(), 0, 'nothing left to stop');
  await shut();
  await shot(page, 'stop-all-stopped-1440');
  await page.setViewportSize({ width: 390, height: 844 });
  await shot(page, 'stop-all-stopped-390');
  // Resume: the next message starts the agent again on the same chat.
  const box = page.locator('[data-slot="chat-dock"] textarea').first();
  await box.fill('after the stop');
  await box.press('Enter');
  await page.getByText('echo:after the stop', { exact: true }).waitFor({ timeout: 30000 });
  // The old screen's colours: a warning line amber, an error line red, a plain notice grey.
  for (const text of ['codex warning', 'rate-limit']) {
    await box.fill(text);
    await box.press('Enter');
    await page.locator('[data-slot="chat-notice"][data-level="' + (text === 'rate-limit' ? 'error' : 'warn') + '"]').last().waitFor({ timeout: 30000 });
  }
  const colour = (level) => page.locator('[data-slot="chat-notice"][data-level="' + level + '"]').last().evaluate((el) => getComputedStyle(el).color);
  const [warn, error, notice] = [await colour('warn'), await colour('error'), await colour('notice')];
  const text = await page.getByText('Glad she turned out just how you wanted!', { exact: true }).evaluate((el) => getComputedStyle(el).color);
  assert.equal(new Set([warn, error, notice, text]).size, 4, 'warning, error and notice each have their own colour, none the reply\'s: ' + [warn, error, notice, text]);
  await shot(page, 'chat-notice-colours-390');
  assert.deepEqual(errors, []);
});

test('a phone\'s /next lists, sets, changes, pauses and removes the chat\'s scheduled prompts', { timeout: 120000 }, async (t) => {
  const { server, page, errors, session, chat } = await phoneWithChat(t, 'next-schedules');
  const at = new Date(Date.now() + 3600000).toISOString();
  // On the phone listener a bad schedule is refused as on the desktop.
  const op = () => ({ 'x-p9-op': crypto.randomUUID() });
  const sch = (body) => server.remote(`/chat/${chat}/schedules`, { method: 'POST', session, body, headers: op() }).then((r) => r.status);
  assert.equal(await sch({ nope: 1 }), 400);
  assert.ok(await sch({ text: '', at }) >= 400);
  // The phone reads the linked repo's PRs and issues and merges one (SECURITY.md § Git actions): these reach git, which
  // refuses them here only because this chat has no GitHub link.
  const pulls = await server.remote(`/chat/${chat}/github`, { session });
  assert.deepEqual([pulls.status, pulls.body?.error], [409, 'github-not-linked'], 'the phone reaches the PR list');
  const reference = await server.remote(`/chat/${chat}/github/12`, { session });
  assert.deepEqual([reference.status, reference.body?.error], [409, 'github-not-linked'], 'and a GitHub reference');
  for (const route of ['artifacts', 'artifacts/1/0']) {
    const artifacts = await server.remote(`/chat/${chat}/github/12/${route}`, { session });
    assert.deepEqual([artifacts.status, artifacts.body?.error], [409, 'github-not-linked'], 'and its ' + route);
  }
  const merge = await server.remote(`/chat/${chat}/github/12/merge`, { method: 'POST', session, body: { repo: 'example/shop', prHead: 'a'.repeat(40) }, headers: op() });
  assert.deepEqual([merge.status, merge.body?.error], [409, 'github-link-changed'], 'and its Merge (no link: not the repo it names)');
  const review = await server.remote(`/chat/${chat}/github/12/review`, { session });
  assert.deepEqual([review.status, review.body?.error], [409, 'github-not-linked'], 'and its review');
  const verdict = await server.remote(`/chat/${chat}/github/12/review`, { method: 'POST', session, body: { act: 'send', repo: 'example/shop', prHead: 'a'.repeat(40), verdict: 'approve', merge: 'me', steps: ['chat'], chat }, headers: op() });
  assert.deepEqual([verdict.status, verdict.body?.error], [409, 'github-link-changed'], 'and Approve (no link: not the repo it names)');
  const sid = (await server.desk(`/chat/${chat}/schedules`, 'POST', { text: 'Check the nightly and say what broke', at })).body.id;
  const kept = async () => (await server.desk(`/chat/${chat}/schedules`)).body.schedules.map((x) => [x.text, x.paused, x.everyMinutes ?? null]);
  const open = async () => { await page.getByRole('button', { name: 'Schedule a prompt' }).click(); await dlg.waitFor(); };
  const dlg = page.locator('[data-slot="schedule-dialog"]');
  const row = (text) => dlg.locator('[data-slot="schedule-row"]', { hasText: text });
  // The card names it: its Scheduled section shows with a Schedule a prompt button, on the phone even with none.
  await page.getByRole('button', { name: 'Open workspace panels', exact: true }).click();
  const card = page.locator('[data-slot="workspace-scheduled"]');
  await card.locator('[data-slot="schedule-row"]', { hasText: 'Check the nightly' }).waitFor({ timeout: 10000 });
  await shot(page, 'phone-next-schedules-card');
  await card.getByRole('button', { name: 'Schedule a prompt' }).click();
  await dlg.waitFor();
  await row('Check the nightly').waitFor({ timeout: 10000 });
  assert.deepEqual(await row('Check the nightly').getByRole('button').allInnerTexts(), ['Edit', 'Pause', 'Remove']);
  await shot(page, 'phone-next-schedules');
  // A new one, on repeat.
  await dlg.locator('textarea').fill('Summarise the open PRs');
  await dlg.getByRole('button', { name: 'Repeat' }).click();
  await dlg.locator('input[name="every"]').fill('120');
  await shot(page, 'phone-next-schedules-new');
  // Every frame of its notice, coming, staying and going: how far it lies over the message box, and whether a leaving one takes taps.
  await page.evaluate(() => {
    const seen = window.__notice = { over: -Infinity, taps: 0, left: 0 };
    const look = () => {
      const dock = document.querySelector('[data-slot="chat-dock"]')?.getBoundingClientRect().top;
      for (const t of document.querySelectorAll('[data-slot="toast"]')) {
        seen.over = Math.max(seen.over, t.getBoundingClientRect().bottom - dock);
        if (t.hasAttribute('data-ending-style')) { seen.left++; if (getComputedStyle(t).pointerEvents !== 'none') seen.taps++; }
      }
      requestAnimationFrame(look);
    };
    look();
  });
  await dlg.getByRole('button', { name: 'Schedule', exact: true }).click();
  await dlg.waitFor({ state: 'hidden' });
  assert.deepEqual(await kept(), [['Check the nightly and say what broke', false, null], ['Summarise the open PRs', false, 120]], 'the new one reached the daemon');
  await card.locator('[data-slot="schedule-row"]', { hasText: 'Summarise the open PRs' }).waitFor({ timeout: 10000 }); // the card read them again
  // "Scheduled: every 2 h." is up now.
  await page.locator('[data-slot="toast"]').waitFor();
  await page.keyboard.press('Escape'); // the card's drawer
  await bothThemes(page, 'phone-next-schedules-notice');
  await closeNotices(page);
  const seen = await page.evaluate(() => window.__notice);
  assert.ok(seen.over <= 0, `the notice lay ${seen.over}px over the message box`);
  assert.ok(seen.left > 0, 'it was seen leaving');
  assert.equal(seen.taps, 0, 'a leaving notice takes no tap');
  // Edit the first one's text; pause it; remove the new one, from the composer's clock.
  await open();
  await row('Check the nightly').getByRole('button', { name: 'Edit' }).click();
  await dlg.locator('textarea').fill('Check the nightly and the flakes');
  await dlg.getByRole('button', { name: 'Save', exact: true }).click();
  await row('Check the nightly and the flakes').waitFor({ timeout: 10000 });
  await row('Check the nightly and the flakes').getByRole('button', { name: 'Pause' }).click();
  await row('Check the nightly and the flakes').getByRole('button', { name: 'Resume' }).waitFor({ timeout: 10000 });
  await row('Summarise the open PRs').getByRole('button', { name: 'Remove' }).click();
  await row('Summarise the open PRs').waitFor({ state: 'detached', timeout: 10000 });
  assert.deepEqual(await kept(), [['Check the nightly and the flakes', true, null]], 'the edit, pause and remove reached the daemon');
  assert.equal((await server.desk(`/chat/${chat}/schedules`)).body.schedules[0].id, sid);
  await shot(page, 'phone-next-schedules-edited');
  await dlg.getByRole('button', { name: 'Cancel' }).click();
  await dlg.waitFor({ state: 'hidden' });
  assert.deepEqual(errors, []);
});

// While /next's script is still on its way the page shows the P9 mark: drawn inline (no image asked for), bobbing in a
// turning ring; with reduced motion it stays still.
test('a phone\'s /next loading mark is drawn, not fetched, bobs in a turning ring and is still with reduced motion', { timeout: 120000 }, async (t) => {
  const server = await remoteDaemon(t, {});
  const { page } = await phonePage(t, server, 'next-boot', { serviceWorkers: 'block' }); // a worker's cached scripts would skip the hold below
  let release;
  const held = new Promise((resolve) => { release = resolve; });
  const images = [];
  await page.route('**/*', async (route) => {
    const request = route.request();
    if (request.resourceType() === 'image') { images.push(new URL(request.url()).pathname); return route.abort(); }
    if (request.resourceType() === 'script') await held;
    return route.fallback();
  });
  const parts = () => page.evaluate(() => ['.hole', '.shade', '.ring'].map((part) => { const style = getComputedStyle(document.querySelector('#boot ' + part)); return { name: style.animationName, at: style.transform }; }));
  page.reload().catch(() => {});
  await page.waitForSelector('#boot svg', { state: 'visible', timeout: 20000 });
  const mark = await page.evaluate(() => { const boot = document.querySelector('#boot');
    return { linked: boot.querySelectorAll('img, image, use, [src], [href]').length, core: getComputedStyle(boot.querySelector('.core')).fill,
      ring: getComputedStyle(boot.querySelector('.ring')).stroke.startsWith('url('),
      blurs: boot.querySelectorAll('feGaussianBlur').length }; });
  assert.deepEqual({ ...mark, blurs: mark.blurs <= 1 }, { linked: 0, core: 'rgb(0, 0, 0)', ring: true, blurs: true }, 'inline, black core, gradient ring, light glow');
  const first = await parts();
  await page.waitForTimeout(250);
  const second = await parts();
  assert.deepEqual(first.map((part) => part.name), ['bob', 'shade', 'spin']);
  assert.notEqual(first[0].at, second[0].at, 'the hole is not bobbing');
  assert.notEqual(first[2].at, second[2].at, 'the ring is not turning');
  const box = await page.locator('#boot svg').boundingBox();
  assert.ok(Math.abs(box.x + box.width / 2 - 195) < 2 && box.width >= 80, 'the mark is not centred on a 390 px screen: ' + JSON.stringify(box));
  await page.emulateMedia({ reducedMotion: 'reduce' });
  assert.deepEqual((await parts()).map((part) => part.name), ['none', 'none', 'none'], 'reduced motion: the mark is still');
  assert.equal(images.filter((name) => /p9-icon/.test(name)).length, 0, 'the 512 px icon is not fetched: ' + images.join(', '));
  release();
  await page.waitForSelector('#boot', { state: 'detached', timeout: 30000 });
  console.log('PASS /next loading mark: inline, bobbing and turning, still with reduced motion; ' + images.length + ' image requests refused');
});

test('a phone offline with no chat open: Send starts no chat, keeps the words and says New chat waits', { timeout: 120000 }, async (t) => {
  const server = await remoteDaemon(t, { setup });
  const { page, errors } = await phonePage(t, server, 'send-offline');
  const box = page.getByRole('textbox', { name: 'Message composer' }), posts = [];
  await page.getByText('Loading chats…').waitFor({ state: 'detached', timeout: 30000 });
  page.on('request', (r) => { if (r.method() === 'POST' && new URL(r.url()).pathname === '/chat') posts.push(r.url()); });
  await page.evaluate(() => { Object.defineProperty(navigator, 'onLine', { get: () => false, configurable: true }); dispatchEvent(new Event('offline')); });
  await page.locator('[data-slot="offline-banner"]').waitFor({ timeout: 5000 });
  await box.fill('Hello there');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await page.locator('[data-slot="live-status"]', { hasText: 'Offline: New chat waits until this phone is online' }).waitFor({ timeout: 5000 });
  await page.waitForTimeout(500);
  assert.deepEqual(posts, []);
  assert.equal(await box.inputValue(), 'Hello there');
  assert.deepEqual(errors, []);
});

test('a phone\'s /next shows the black hole until it mounts, says Offline and holds New chat and Save while offline, and keeps a memory banner while P9 is near its cap', { timeout: 120000 }, async (t) => {
  const server = await remoteDaemon(t, { setup: async (paths) => { await writeFile(path.join(paths.workspace, 'plan.txt'), 'first line\n'); return setup(paths); } });
  const created = await server.desk('/chat', 'POST', { provider: 'claude' });
  assert.equal((await server.desk('/chat/' + created.body.conversation + '/prompt', 'POST', { text: 'hello from the desk' })).status, 202);
  const { page, errors } = await phonePage(t, server, 'next-shell');
  // The page as served carries the loading mark; the app's first render replaces it.
  assert.match(await page.evaluate(() => fetch('/next/').then((r) => r.text())), /<div id="boot" role="status" aria-label="Loading">(<!--[^]*?-->\s*)?<svg class="bh"/);
  await page.getByText('echo:hello from the desk', { exact: true }).waitFor({ timeout: 30000 });
  assert.equal(await page.locator('#boot').count(), 0, 'the loading mark is gone once the app is up');
  // P9 near its memory cap: the banner stays while the feed carries the notice, and goes when it stops.
  let memory = { txt: 'P9 is near its memory cap: close a chat or two.' };
  await page.route('**/chat/events*', async (route) => {
    const r = await route.fetch({ url: route.request().url().replace('app.p9.localhost', '127.0.0.1'), headers: { ...route.request().headers(), host: server.host } });
    const body = await r.json(); if (memory) body.memory = memory; else delete body.memory;
    await route.fulfill({ response: r, json: body });
  });
  const banner = page.locator('[data-slot="memory-banner"]');
  await banner.waitFor({ timeout: 40000 });
  assert.equal(await banner.innerText(), memory.txt);
  await shot(page, 'phone-next-memory');
  memory = null;
  await banner.waitFor({ state: 'detached', timeout: 40000 });
  await page.unrouteAll({ behavior: 'ignoreErrors' }); // a long poll still waiting is let go
  // Offline (the dev space has no network, so onLine is the test's): the banner says so, New chat and Save wait.
  const setOnline = (on) => page.evaluate((on) => { Object.defineProperty(navigator, 'onLine', { get: () => on, configurable: true }); dispatchEvent(new Event(on ? 'online' : 'offline')); }, on);
  const off = page.locator('[data-slot="offline-banner"]');
  await setOnline(false);
  await off.waitFor({ timeout: 5000 });
  assert.equal(await off.innerText(), 'Offline: showing stale data');
  await shot(page, 'phone-next-offline');
  await page.getByRole('button', { name: 'Open threads sidebar' }).click();
  const drawer = page.getByRole('dialog', { name: 'Chats' });
  assert.ok(await drawer.getByRole('button', { name: 'New chat', exact: true }).isDisabled(), 'New chat waits offline');
  await page.keyboard.press('Escape');
  await drawer.waitFor({ state: 'detached' });
  await page.locator('[data-slot="phone-nav"]').getByRole('button', { name: 'Files', exact: true }).click();
  await page.locator('[data-file="plan.txt"]').click();
  const editor = page.locator('[data-slot="file-editor"]');
  await editor.locator('[data-slot="file-text"]').fill('changed offline\n');
  const save = editor.getByRole('button', { name: 'Save', exact: true });
  assert.ok(await save.isDisabled(), 'Save waits offline');
  // Back online: the banner goes and Save works.
  await setOnline(true);
  await off.waitFor({ state: 'detached', timeout: 5000 });
  await save.click();
  await editor.getByText('saved', { exact: true }).waitFor();
  assert.deepEqual(errors, []);
});

test('a phone\'s /next keeps a message typed offline on this phone, through a reload, and sends it once; one sent past an approval declines it', { timeout: 120000 }, async (t) => {
  const server = await remoteDaemon(t, { setup });
  const created = await server.desk('/chat', 'POST', { provider: 'claude' });
  assert.equal(created.status, 201, created.text);
  const id = created.body.conversation, key = 'p9-queue:' + id;
  assert.equal((await server.desk('/chat/' + id + '/prompt', 'POST', { text: 'hello from the desk' })).status, 202);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const device = await passkeyDevice(browser, server, 'next-queue-' + Math.random().toString(36).slice(2, 7));
  const session = await enrollDevice(server, device);
  await device.context.addCookies([{ name: 'p9s', value: session.token, url: server.origin, httpOnly: true, secure: true, sameSite: 'Strict' }]);
  // Online or not is the test's, kept across a reload (the dev space has no network, so Chromium's own says offline).
  await device.context.addInitScript(() => { Object.defineProperty(navigator, 'onLine', { get: () => !localStorage.getItem('t-off'), configurable: true }); });
  const setOnline = (on) => page.evaluate((on) => { if (on) localStorage.removeItem('t-off'); else localStorage.setItem('t-off', '1'); dispatchEvent(new Event(on ? 'online' : 'offline')); }, on);
  const { page } = device;
  const errors = []; page.on('pageerror', (e) => errors.push(e.message));
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(server.origin + '/next/');
  await page.evaluate((csrf) => sessionStorage.setItem('p9-csrf', csrf), session.csrf);
  await page.reload();
  await page.getByText('echo:hello from the desk', { exact: true }).waitFor({ timeout: 30000 });
  const stored = () => page.evaluate((key) => JSON.parse(localStorage.getItem(key) ?? '[]'), key);
  const users = async (text) => (await server.desk('/chat/events?after=0&only=' + id)).body.events.filter((e) => e.type === 'user' && e.data?.text === text).length;
  const box = page.locator('[data-slot="chat-dock"] textarea').first(), queued = page.locator('[data-slot="queued-status"]');
  const prompts = [];
  await page.route('**/chat/*/prompt', async (route) => {
    prompts.push(route.request().headers()['x-p9-op']);
    // The daemon takes the first message, but its answer never reaches the phone.
    if (prompts.length === 1) { await route.fetch({ url: route.request().url().replace('app.p9.localhost', '127.0.0.1'), headers: { ...route.request().headers(), host: server.host } }); await route.abort(); } else await route.continue();
  });

  // Offline: the message is kept on this phone, with its time, and the box is cleared; nothing is sent.
  await setOnline(false);
  await box.fill('typed offline');
  await box.press('Enter');
  await page.getByText('Queued on this phone until it is online', { exact: true }).waitFor({ timeout: 10000 });
  assert.equal(await box.inputValue(), '');
  const kept = await stored();
  assert.deepEqual(kept.map((q) => q.text), ['typed offline']);
  assert.ok(Math.abs(Date.now() - kept[0].at) < 60000, 'kept with the time it was queued');
  assert.match(await queued.innerText(), /^1 queued, oldest waiting /);
  // One behind it queues too; Take back puts it in the box once storage no longer holds it.
  await box.fill('take me back');
  await box.press('Enter');
  await page.getByText('take me back', { exact: true }).waitFor();
  assert.deepEqual((await stored()).map((q) => q.text), ['typed offline', 'take me back']);
  await page.getByRole('button', { name: 'Take it back into the box' }).last().click(); // the newer one is drawn last
  await page.waitForFunction(() => document.querySelector('[data-slot="chat-dock"] textarea').value === 'take me back');
  assert.deepEqual((await stored()).map((q) => q.text), ['typed offline']);
  await box.fill('');
  // A queue left for a chat this phone does not list waits; it is never sent or dropped.
  const stray = 'p9-queue:' + crypto.randomUUID(), strayItem = JSON.stringify([{ qid: crypto.randomUUID(), text: 'for a chat not here', at: Date.now() }]);
  await page.evaluate(([k, v]) => localStorage.setItem(k, v), [stray, strayItem]);
  // It survives a reload.
  await page.reload();
  await page.getByText('Queued on this phone until it is online', { exact: true }).waitFor({ timeout: 30000 });
  await shot(page, 'phone-next-queued-offline');
  assert.equal(prompts.length, 0, 'nothing is sent while offline');

  // Back online: the first try is lost after the daemon took it; the retry carries the same operation ID, so it goes once.
  await setOnline(true);
  await page.getByText('echo:typed offline', { exact: true }).waitFor({ timeout: 30000 });
  await page.waitForFunction((key) => !localStorage.getItem(key), key, { timeout: 15000 });
  assert.ok(prompts.length >= 2, 'the lost one was asked again');
  assert.equal(new Set(prompts).size, 1, 'under its one operation ID: ' + prompts.join(' '));
  assert.equal(prompts[0], kept[0].qid, 'its qid is its operation ID');
  assert.equal(await users('typed offline'), 1, 'sent once');
  assert.equal(await page.evaluate((k) => localStorage.getItem(k), stray), strayItem, 'the other chat\'s queue is kept');
  assert.equal(await queued.count(), 0);
  await page.unroute('**/chat/*/prompt');
  // 0.1.8's desktop kept the same key as plain strings. After the upgrade such a message is sent once, not dropped, and a
  // send that got no answer goes again under the same operation ID, with nothing saved in between.
  const oldOps = [];
  await page.route('**/chat/*/prompt', (r) => { oldOps.push(r.request().headers()['x-p9-op']); return oldOps.length === 1 ? r.abort() : r.continue(); });
  await page.evaluate((k) => localStorage.setItem(k, JSON.stringify(['queued in 0.1.8'])), key);
  await page.reload();
  await page.getByText('echo:queued in 0.1.8', { exact: true }).waitFor({ timeout: 30000 });
  await page.waitForFunction((k) => !localStorage.getItem(k), key, { timeout: 15000 });
  await page.unroute('**/chat/*/prompt');
  assert.equal(await users('queued in 0.1.8'), 1, 'the 0.1.8 message is sent once');
  assert.equal(oldOps.length, 2, 'the unanswered send went again');
  assert.match(oldOps[0], /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
  assert.equal(oldOps[1], oldOps[0], 'under the same operation ID');
  // 0.1.8's phone kept {qid, text} and sent it under the ID p9-pending holds for that exact request. /next sends it
  // under that same ID, so one the daemon already took is replayed (the daemon's op ledger), not run twice.
  // The daemon took that send (a picked effort) before the update; the same words queued once more go as their own send.
  const oldOp = crypto.randomUUID(), words = 'queued on the 0.1.8 phone', oldBody = JSON.stringify({ text: words, config: { effort: 'high' }, when: 'queue' });
  const took = await page.evaluate(async ([path, body, op, csrf]) => (await fetch(path, { method: 'POST', headers: { 'content-type': 'application/json', 'x-p9-csrf': csrf, 'x-p9-op': op }, body })).status,
    ['/chat/' + encodeURIComponent(id) + '/prompt', oldBody, oldOp, session.csrf]);
  assert.equal(took, 202);
  // Its turn ends first: a turn still running answers the queued send turn-running, and that send goes again.
  await page.getByText('echo:' + words, { exact: true }).waitFor({ timeout: 30000 });
  const ops = [], bodies = [], replayed = [];
  await page.route('**/chat/*/prompt', (r) => { ops.push(r.request().headers()['x-p9-op']); bodies.push(r.request().postData()); return r.fallback(); });
  const seen = (res) => { if (/\/chat\/[^/]+\/prompt$/.test(res.url())) replayed.push(res.headers()['x-p9-replayed'] ?? ''); };
  page.on('response', seen);
  await page.evaluate(([k, entries, op, pk]) => { localStorage.setItem(k, JSON.stringify(entries)); localStorage.setItem('p9-pending', JSON.stringify({ [pk]: { id: op } })); },
    [key, [{ qid: crypto.randomUUID(), text: words, config: { effort: 'high' } }, { qid: crypto.randomUUID(), text: words, config: { effort: 'high' } }], oldOp, '/chat/' + encodeURIComponent(id) + '/prompt\n' + oldBody]);
  await page.reload();
  await page.waitForFunction((k) => !localStorage.getItem(k), key, { timeout: 30000 });
  assert.equal(ops[0], oldOp, 'the first goes under the 0.1.8 operation ID');
  assert.equal(bodies[0], oldBody, 'with the body 0.1.8 sent, byte for byte');
  assert.equal(replayed[0], '1', 'so the daemon replays it');
  assert.ok(ops.length >= 2 && ops.slice(1).every((op) => op !== oldOp), 'the second, same words, gets its own: ' + ops.join());
  await page.getByText('echo:' + words, { exact: true }).nth(1).waitFor({ timeout: 30000 });
  assert.equal(await users(words), 2, 'one run for each entry');
  assert.equal(await page.getByText(/^Not sent/).count(), 0);
  page.off('response', seen);
  await page.unroute('**/chat/*/prompt');

  // An approval is open: a message sent now declines it and goes, as on the desktop (it unsticks a chat waiting on the
  // person, which their scheduled messages rely on).
  await box.fill('permission');
  await box.press('Enter');
  const allow = page.getByRole('button', { name: 'Allow', exact: true });
  await allow.waitFor({ timeout: 30000 });
  await page.getByText('Sending a message declines this and sends the message instead.', { exact: true }).waitFor();
  await shot(page, 'phone-next-ask-declines');
  await box.fill('past the approval');
  await box.press('Enter');
  // The daemon's record: the agent saw the approval cancelled and the message reached it (into the turn or after it).
  const said = async (start) => (await server.desk('/chat/events?after=0&only=' + id)).body.events.some((e) => e.type === 'update' && e.data?.content?.text?.includes(start));
  for (let i = 0; i < 300 && !(await said('permission:cancelled') && (await said('got:past the approval') || await said('echo:past the approval'))); i++) await page.waitForTimeout(100);
  assert.ok(await said('permission:cancelled'), 'the agent saw the approval cancelled');
  assert.ok(await said('got:past the approval') || await said('echo:past the approval'), 'the message reached the agent');
  await allow.waitFor({ state: 'detached', timeout: 15000 });
  assert.deepEqual(await stored(), [], 'nothing waited on the phone');
  assert.equal(await users('past the approval'), 1);

  // A message already waiting on this phone holds until the ask is answered, so the card says that instead of declining.
  await box.fill('permission');
  await box.press('Enter');
  await allow.waitFor({ timeout: 30000 });
  await setOnline(false);
  await box.fill('held behind');
  await box.press('Enter');
  await setOnline(true);
  await page.getByText('Queued until you answer', { exact: true }).waitFor({ timeout: 15000 });
  await page.getByText('A message sent now waits on this phone and goes once you answer this.', { exact: true }).waitFor();
  assert.equal(await page.getByText('Sending a message declines this and sends the message instead.', { exact: true }).count(), 0);
  await shot(page, 'phone-next-ask-queued');
  await allow.click();
  for (let i = 0; i < 300 && !(await said('got:held behind') || await said('echo:held behind')); i++) await page.waitForTimeout(100);
  assert.ok(await said('got:held behind') || await said('echo:held behind'), 'the held message went once answered');
  assert.deepEqual(errors, []);
});

test('a phone\'s /next return key adds a new line in the message box, and Send sends it', { timeout: 120000 }, async (t) => {
  const { page, errors } = await phoneWithChat(t, 'next-return-newline', { hasTouch: true });
  assert.ok(await page.evaluate(() => matchMedia('(pointer: coarse)').matches), 'the page is a touch screen');
  const box = page.locator('[data-slot="chat-dock"] textarea[aria-label="Message composer"]');
  await box.tap();
  await box.pressSequentially('line one');
  await box.press('Enter');
  await box.pressSequentially('line two');
  assert.equal(await box.inputValue(), 'line one\nline two', 'return added a new line and sent nothing');
  await shot(page, 'phone-next-return-newline');
  await page.locator('[data-slot="chat-dock"]').getByRole('button', { name: 'Send', exact: true }).tap();
  await page.getByText(/echo:line one/).waitFor({ timeout: 15000 });
  assert.equal(await box.inputValue(), '');
  assert.deepEqual(errors, []);
});

test('a phone\'s /next keeps the unsent box and its file through a reload; a send clears what was kept', { timeout: 120000 }, async (t) => {
  const { page, errors, chat } = await phoneWithChat(t, 'next-kept-box');
  const box = page.locator('[data-slot="chat-dock"] textarea').first();
  await box.fill('half a thought');
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByRole('button', { name: 'Attach file' }).first().click()]);
  await chooser.setFiles({ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('notes') });
  await page.locator('[data-slot="attach-chip"]', { hasText: 'notes.txt' }).waitFor();
  // The app is killed while hidden: the page is told it is hidden, then reloaded.
  await page.evaluate(() => { Object.defineProperty(document, 'visibilityState', { get: () => 'hidden', configurable: true }); document.dispatchEvent(new Event('visibilitychange')); });
  await page.waitForTimeout(300);
  await page.reload();
  await page.getByText('echo:hello from the desk', { exact: true }).waitFor({ timeout: 30000 });
  await page.locator('[data-slot="attach-chip"]', { hasText: 'notes.txt' }).waitFor({ timeout: 10000 });
  assert.equal(await box.inputValue(), 'half a thought');
  await shot(page, 'phone-next-kept-box');
  // Typing beside a kept file writes the words only, never the file again.
  await page.evaluate(() => { const put = IDBObjectStore.prototype.put; window.puts = []; IDBObjectStore.prototype.put = function (...a) { window.puts.push(this.name); return put.apply(this, a); }; });
  await box.pressSequentially(' more', { delay: 500 });
  await page.waitForTimeout(700);
  const puts = await page.evaluate(() => window.puts);
  assert.ok(puts.includes('chats'), 'the words were written');
  assert.ok(!puts.includes('files'), 'the file was not written again: ' + puts);
  await box.fill('half a thought');
  // A box kept for a chat that no longer exists is dropped once the chat list is in.
  await page.evaluate(() => new Promise((resolve) => { const o = indexedDB.open('p9-next-drafts', 2); o.onsuccess = () => { const tx = o.result.transaction('chats', 'readwrite'); tx.objectStore('chats').put({ text: 'lost', chips: [] }, 'gone-chat'); tx.oncomplete = () => { o.result.close(); resolve(); }; }; }));
  await page.reload();
  await page.getByText('echo:hello from the desk', { exact: true }).waitFor({ timeout: 30000 });
  await page.waitForTimeout(800);
  const keys = await page.evaluate(() => new Promise((resolve) => { const o = indexedDB.open('p9-next-drafts', 2); o.onsuccess = () => { const r = o.result.transaction('chats').objectStore('chats').getAllKeys(); r.onsuccess = () => { o.result.close(); resolve(r.result); }; }; }));
  assert.ok(!keys.includes('gone-chat'), 'a gone chat\'s box is dropped: ' + keys);
  assert.equal(keys.length, 1, 'the open chat\'s box stays');
  await box.press('Enter');
  await page.waitForFunction((el) => el.value === '', await box.elementHandle(), { timeout: 30000 }); // the send empties the box
  await page.waitForTimeout(100); // well inside the 400 ms wait after typing: a box emptied by a send is written at once
  const left = await page.evaluate(() => new Promise((resolve) => { const o = indexedDB.open('p9-next-drafts', 2); o.onsuccess = () => { const r = o.result.transaction('chats').objectStore('chats').getAllKeys(); r.onsuccess = () => { o.result.close(); resolve(r.result); }; }; }));
  assert.deepEqual(left, [], 'the emptied box was written at once');
  await page.getByText(/^echo:half a thought/).first().waitFor({ timeout: 30000 });
  await page.reload();
  await page.getByText(/^echo:half a thought/).first().waitFor({ timeout: 30000 });
  await page.waitForTimeout(500);
  assert.equal(await box.inputValue(), '', 'a sent message is not kept');
  assert.equal(await page.locator('[data-slot="attach-chip"]').count(), 0);
  // The 0.1.8 phone page's unsent words (p9-draft) come back once in their chat's box, and stay through a reload.
  await page.evaluate((id) => localStorage.setItem('p9-draft', JSON.stringify({ id, text: 'typed in 0.1.8' })), chat);
  await page.reload();
  await page.waitForFunction((el) => el.value === 'typed in 0.1.8', await box.elementHandle(), { timeout: 30000 });
  assert.equal(await page.evaluate(() => localStorage.getItem('p9-draft')), null, 'the old key is read once');
  await page.reload();
  await page.waitForFunction((el) => el.value === 'typed in 0.1.8', await box.elementHandle(), { timeout: 30000 });
  // A box /next already holds for that chat is newer and wins; the old key still goes.
  await page.evaluate((id) => localStorage.setItem('p9-draft', JSON.stringify({ id, text: 'older words' })), chat);
  await page.reload();
  await page.waitForFunction(() => localStorage.getItem('p9-draft') === null, null, { timeout: 30000 });
  assert.equal(await box.inputValue(), 'typed in 0.1.8', 'the box /next kept wins');
  assert.deepEqual(errors, []);
});

// iOS Safari can drop a file input that is not in the page while its photo picker or camera is open, so the pick is lost.
// Chromium keeps it either way, so what is checked is where the input is, not only that the file arrives.
test('a phone\'s paperclip keeps its input in the page until the pick or the cancel, and says so when nothing could be attached', { timeout: 120000 }, async (t) => {
  const { page, errors } = await phoneWithChat(t, 'next-paperclip');
  const input = page.locator('body > input[type="file"]'), chips = page.locator('[data-slot="attach-chip"]'), says = page.locator('[data-slot="live-status"]');
  const open = async () => (await Promise.all([page.waitForEvent('filechooser'), page.getByRole('button', { name: 'Attach file' }).first().click()]))[0];
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
  let chooser = await open();
  assert.deepEqual([await input.count(), await input.isVisible()], [1, false], 'the input is in the page, hidden, while the picker is open');
  await chooser.setFiles({ name: 'image.png', mimeType: 'image/png', buffer: png });
  await chips.filter({ hasText: 'image.png' }).waitFor();
  assert.equal(await input.count(), 0, 'gone after the pick');
  // A plain cancel: the input goes and nothing is said.
  await open();
  await input.evaluate((el) => el.dispatchEvent(new Event('cancel', { bubbles: true })));
  assert.deepEqual([await input.count(), await says.count(), await chips.count()], [0, 0, 1], 'gone after a cancel, with nothing said');
  // A browser that never says cancel: the next pick takes the old input's place.
  await open();
  await open();
  assert.equal(await input.count(), 1, 'one input, however many picks were left open');
  // A pick that hands over no file, and a picture that cannot be read, both say so.
  await input.evaluate((el) => el.dispatchEvent(new Event('change', { bubbles: true })));
  await says.getByText('Nothing was added: the picker handed over no file. Try again.').waitFor();
  assert.equal(await input.count(), 0);
  await both(page, 'phone-next-pick-empty');
  chooser = await open();
  await chooser.setFiles({ name: 'broken.jpg', mimeType: 'image/jpeg', buffer: Buffer.from('not a picture') });
  await says.getByText(/^Not attached: broken\.jpg: /).waitFor();
  assert.equal(await chips.count(), 1);
  // A HEIC this browser cannot read goes as a file and says why it is not a picture.
  chooser = await open();
  await chooser.setFiles({ name: 'IMG_1.heic', mimeType: 'image/heic', buffer: Buffer.from('heic') });
  await says.getByText('IMG_1.heic is attached as a file, not a picture: it could not be read as a picture here.', { exact: true }).waitFor();
  await chips.filter({ hasText: 'IMG_1.heic' }).waitFor();
  await both(page, 'phone-next-pick-heic');
  // Where the browser reads HEIC, as Safari does, it is sent as a picture. A slow read says it is adding, over the old message.
  await page.locator('[data-slot="chat-dock"]').getByRole('button', { name: 'Send', exact: true }).click();
  await page.waitForFunction(() => !document.querySelector('[data-slot="attach-chip"]'), null, { timeout: 30000 });
  await page.evaluate((b64) => { const real = window.createImageBitmap.bind(window); window.heics = 0; window.made = []; window.createImageBitmap = async (f, ...a) => { const heic = f.type === 'image/heic'; if (heic && !window.heics++) await new Promise((ok) => setTimeout(ok, 1500)); const bmp = await real(heic ? new Blob([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))]) : f, ...a); window.made.push(bmp); return bmp; }; }, png.toString('base64'));
  chooser = await open();
  await chooser.setFiles({ name: 'IMG_2.heic', mimeType: 'image/heic', buffer: Buffer.from('heic') });
  await says.getByText('Adding…', { exact: true }).waitFor();
  await chips.filter({ hasText: 'IMG_2.jpg' }).waitFor();
  assert.equal(await says.count(), 0, 'nothing left to say once it is attached');
  await page.locator('[data-slot="chat-dock"] textarea').first().fill('from the camera');
  await page.locator('[data-slot="chat-dock"]').getByRole('button', { name: 'Send', exact: true }).click();
  await page.getByText(/^echo:from the camera\[image image\/jpeg \d+\]$/).waitFor({ timeout: 30000 });
  // Six at once: four go in, the two over the limit are refused without being read, and no decoded photo is kept in memory.
  await page.evaluate(() => { window.heics = 1; window.made = []; });
  chooser = await open();
  await chooser.setFiles([1, 2, 3, 4, 5, 6].map((n) => ({ name: `ROLL_${n}.heic`, mimeType: 'image/heic', buffer: Buffer.from('heic') })));
  await says.getByText('Not attached: Four images a message at most. Four images a message at most.', { exact: true }).waitFor();
  assert.deepEqual([await chips.count(), ...await page.evaluate(() => [window.heics - 1, window.made.length, window.made.filter((b) => b.width).length])], [4, 4, 8, 0], 'four read, each bitmap closed');
  assert.deepEqual(errors, []);
});

// A page killed after a send, before storage deleted the sent box, must not bring the
// sent words and file back (Send would send them again). Here storage never answers after the send, as on a page killed then.
test('a phone\'s /next does not bring a sent box back when the page died before storage deleted it', { timeout: 120000 }, async (t) => {
  const { page, errors } = await phoneWithChat(t, 'next-kept-sent');
  const box = page.locator('[data-slot="chat-dock"] textarea').first();
  await box.fill('sent once');
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByRole('button', { name: 'Attach file' }).first().click()]);
  await chooser.setFiles({ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('notes') });
  await page.locator('[data-slot="attach-chip"]', { hasText: 'notes.txt' }).waitFor();
  await page.waitForTimeout(800); // kept (400 ms after the last change)
  await page.evaluate(() => { indexedDB.open = () => ({}); });
  await box.press('Enter');
  await page.getByText(/^echo:sent once/).first().waitFor({ timeout: 30000 });
  await page.reload();
  await page.getByText(/^echo:sent once/).first().waitFor({ timeout: 30000 });
  await page.waitForTimeout(800);
  assert.equal(await box.inputValue(), '', 'the sent words came back');
  assert.equal(await page.locator('[data-slot="attach-chip"]').count(), 0, 'the sent file came back');
  const keys = await page.evaluate(() => new Promise((resolve) => { const o = indexedDB.open('p9-next-drafts', 2); o.onsuccess = () => { const r = o.result.transaction('chats').objectStore('chats').getAllKeys(); r.onsuccess = () => { o.result.close(); resolve(r.result); }; }; }));
  assert.deepEqual(keys, [], 'the sent box is deleted from storage on load');
  // A box typed after that is kept as before.
  await box.fill('a new thought');
  await page.waitForTimeout(800);
  await page.reload();
  await page.getByText(/^echo:sent once/).first().waitFor({ timeout: 30000 });
  await page.waitForFunction((el) => el.value === 'a new thought', await box.elementHandle(), { timeout: 10000 });
  // A mark left when the page died after storage deleted the box, before the mark was cleared, is dropped on load:
  // the same words typed later are kept.
  await box.fill('');
  await page.waitForTimeout(800);
  await page.evaluate(() => { const id = document.querySelector('[data-thread-chat]').getAttribute('data-thread-chat');
    localStorage.setItem('p9-next-drafts-cleared', JSON.stringify({ [id]: JSON.stringify(['repeat me', []]) + '[]' })); });
  await page.reload();
  await page.getByText(/^echo:sent once/).first().waitFor({ timeout: 30000 });
  await page.waitForTimeout(800);
  await box.fill('repeat me');
  await page.waitForTimeout(800);
  await page.reload();
  await page.getByText(/^echo:sent once/).first().waitFor({ timeout: 30000 });
  await page.waitForFunction((el) => el.value === 'repeat me', await box.elementHandle(), { timeout: 10000 }).catch(() => assert.fail('the box equal to a spent mark was dropped'));
  assert.deepEqual(errors, []);
});

test('a phone\'s /next keeps the words when the file cannot be stored, and does not try the file again until it changes', { timeout: 120000 }, async (t) => {
  const { page, errors } = await phoneWithChat(t, 'next-kept-full');
  const box = page.locator('[data-slot="chat-dock"] textarea').first();
  // Storage is full for files: each files write is aborted, as a write over the quota is.
  await page.evaluate(() => { const put = IDBObjectStore.prototype.put; window.fileTries = 0; IDBObjectStore.prototype.put = function (...a) { const r = put.apply(this, a); if (this.name === 'files') { window.fileTries++; this.transaction.abort(); } return r; }; });
  await box.fill('words beside a photo');
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByRole('button', { name: 'Attach file' }).first().click()]);
  await chooser.setFiles({ name: 'photo.txt', mimeType: 'text/plain', buffer: Buffer.from('photo') });
  await page.locator('[data-slot="attach-chip"]', { hasText: 'photo.txt' }).waitFor();
  await page.waitForTimeout(700);
  await box.pressSequentially(' and more', { delay: 500 });
  await page.waitForTimeout(700);
  assert.equal(await page.evaluate(() => window.fileTries), 1, 'the files were tried once, not again with each pause in typing');
  await page.reload();
  await page.getByText('echo:hello from the desk', { exact: true }).waitFor({ timeout: 30000 });
  await page.waitForTimeout(500);
  assert.equal(await box.inputValue(), 'words beside a photo and more', 'the words were kept');
  assert.equal(await page.locator('[data-slot="attach-chip"]').count(), 0);
  assert.deepEqual(errors, []);
});

test('a phone\'s /next Back on a chat opens the Chats list; Back from the list leaves', { timeout: 120000 }, async (t) => {
  const { page, errors } = await phoneWithChat(t, 'next-back-list');
  const drawer = page.getByRole('dialog', { name: 'Chats' });
  assert.equal(await drawer.count(), 0);
  // The entry Back takes is added at the first tap, not on load: Safari skips one a page added before any (an iPhone's Back
  // left P9 and loaded it again). Playwright's goBack does not skip it, so the test reads the entry itself.
  assert.equal(await page.evaluate(() => !!history.state?.p9chat), false, 'no entry before a tap');
  // A touchend or click that the browser does not count as a gesture (a scroll's end, Escape) does not add it either.
  // Chromium under test counts every synthetic touch, so the browser's word is stubbed for this part.
  await page.evaluate(() => { window.gesture = false; Object.defineProperty(navigator, 'userActivation', { configurable: true, get: () => ({ hasBeenActive: window.gesture }) });
    window.dispatchEvent(new Event('touchend')); window.dispatchEvent(new Event('click')); });
  await page.waitForTimeout(300);
  assert.equal(await page.evaluate(() => !!history.state?.p9chat), false, 'no entry after a touch that was no gesture');
  await page.evaluate(() => { delete navigator.userActivation; });
  await page.locator('[data-slot="thread-scroll"]').click({ position: { x: 20, y: 20 } });
  await page.waitForFunction(() => history.state?.p9chat === true, null, { timeout: 5000 });
  await page.goBack();
  await drawer.waitFor({ timeout: 10000 });
  assert.equal(new URL(page.url()).pathname, '/next/', 'still in P9');
  await shot(page, 'phone-next-back-list');
  // A chat picked from the list: Back opens the list again.
  await drawer.getByText('Claude', { exact: true }).first().click();
  await drawer.waitFor({ state: 'detached', timeout: 10000 });
  await page.goBack();
  await drawer.waitFor({ timeout: 10000 });
  assert.equal(new URL(page.url()).pathname, '/next/');
  // The list opened with the menu button: Back closes it, and the next Back opens it again.
  await drawer.getByText('Claude', { exact: true }).first().click();
  await drawer.waitFor({ state: 'detached', timeout: 10000 });
  await page.getByRole('button', { name: 'Open threads sidebar' }).click();
  await drawer.waitFor({ timeout: 10000 });
  await page.goBack();
  await drawer.waitFor({ state: 'detached', timeout: 10000 });
  assert.equal(new URL(page.url()).pathname, '/next/');
  await page.goBack();
  await drawer.waitFor({ timeout: 10000 });
  assert.deepEqual(errors, []);
});

test('a phone\'s /next shows Jump to latest once scrolled well up a chat, and one tap goes back to the bottom', { timeout: 150000 }, async (t) => {
  const { server, page, errors, chat } = await phoneWithChat(t, 'next-jump-latest');
  for (let i = 0; i < 12; i++) assert.equal((await server.desk('/chat/' + chat + '/prompt', 'POST', { text: 'line ' + i + ' ' + 'word '.repeat(60) })).status, 202);
  await page.getByText(/^echo:line 11 /).first().waitFor({ timeout: 60000 });
  const jump = page.getByRole('button', { name: 'Jump to the latest message' });
  assert.equal(await jump.count(), 0, 'not at the bottom');
  const scroller = page.locator('[data-slot="thread-scroll"]');
  await scroller.evaluate((el) => { el.scrollTop = 0; el.dispatchEvent(new Event('scroll')); });
  await jump.waitFor({ timeout: 5000 });
  await shot(page, 'phone-next-jump-latest');
  await jump.click();
  await page.waitForFunction(() => { const el = document.querySelector('[data-slot="thread-scroll"]'); return el.scrollHeight - el.scrollTop - el.clientHeight < 4; }, null, { timeout: 5000 });
  await jump.waitFor({ state: 'detached', timeout: 5000 });
  assert.deepEqual(errors, []);
});

test('a phone\'s /next shows the running turn\'s latest step over the box, wherever the chat is scrolled; Stop takes it away', { timeout: 120000 }, async (t) => {
  const { server, page, errors, chat } = await phoneWithChat(t, 'next-now-step');
  const now = page.locator('[data-slot="now-step"]');
  assert.equal(await now.count(), 0, 'nothing runs yet');
  assert.equal((await server.desk('/chat/' + chat + '/prompt', 'POST', { text: 'long step' })).status, 202);
  await now.waitFor({ timeout: 30000 });
  assert.equal(await now.innerText(), 'Building the app');
  // Blue, as everything running is (--ring).
  assert.equal(await now.evaluate((el) => { const i = el.appendChild(document.createElement('i')); i.style.color = 'var(--ring)'; const same = getComputedStyle(i).color === getComputedStyle(el).color; i.remove(); return same; }), true);
  await page.locator('[data-slot="thread-scroll"]').evaluate((el) => { el.scrollTop = 0; });
  assert.ok(await now.isVisible(), 'still in view scrolled up');
  await shot(page, 'phone-next-now-step');
  // A follow-up sent meanwhile waits for the turn's end; the step stays.
  const box = page.locator('[data-slot="chat-dock"] textarea').first();
  await box.fill('after the build');
  await box.press('Enter');
  await page.getByText('after the build', { exact: true }).first().waitFor({ timeout: 10000 });
  await page.waitForTimeout(500);
  assert.equal(await now.innerText(), 'Building the app', 'a held message does not hide the step');
  await server.desk('/chat/' + chat + '/cancel', 'POST', {});
  await now.waitFor({ state: 'detached', timeout: 30000 });
  // The next turn makes no step: the stopped turn's step is not shown for it.
  await page.waitForTimeout(500);
  assert.equal((await server.desk('/chat/' + chat + '/prompt', 'POST', { text: 'long quiet' })).status, 202);
  await page.waitForTimeout(1500);
  assert.equal(await now.count(), 0, 'no step from an earlier turn');
  await server.desk('/chat/' + chat + '/cancel', 'POST', {});
  assert.deepEqual(errors, []);
});

// The line stays between steps: going and coming back at each one moved the whole chat up and down a line every few
// seconds (seen on an iPhone). The spinner shows only while a step runs.
test('a phone\'s /next keeps the step line over the box between steps, so the chat does not jump', { timeout: 120000 }, async (t) => {
  const { server, page, errors, chat } = await phoneWithChat(t, 'next-now-step-gaps');
  const now = page.locator('[data-slot="now-step"]');
  assert.equal((await server.desk('/chat/' + chat + '/prompt', 'POST', { text: 'steps with gaps' })).status, 202);
  await now.waitFor({ timeout: 30000 });
  const seen = await page.evaluate(() => new Promise((done) => {
    const dock = document.querySelector('[data-slot="dock-column"]'), out = { heights: new Set(), running: new Set(), labels: new Set(), missing: 0 };
    const id = setInterval(() => {
      const line = document.querySelector('[data-slot="now-step"]');
      out.heights.add(Math.round(dock.getBoundingClientRect().height));
      if (!line) out.missing++; else { out.running.add(line.dataset.running === 'true'); out.labels.add(line.textContent); }
    }, 50);
    setTimeout(() => { clearInterval(id); done({ heights: [...out.heights], running: [...out.running], labels: out.labels.size, missing: out.missing }); }, 3000);
  }));
  assert.equal(seen.missing, 0, 'the line never goes while the turn runs');
  assert.deepEqual(seen.heights.length, 1, 'the box never changes height: ' + seen.heights.join(', '));
  assert.deepEqual(seen.running.sort(), [false, true], 'seen both while a step ran and between steps');
  assert.ok(seen.labels > 1, 'it moved on to later steps');
  await server.desk('/chat/' + chat + '/cancel', 'POST', {});
  await now.waitFor({ state: 'detached', timeout: 30000 });
  assert.deepEqual(errors, []);
});

// A phone has no New chats page and cannot read its defaults: the effort a new chat starts on, saved on the desktop,
// is marked from the daemon's own model lists (their mark), not the agent's start value.
test('a phone\'s /next model menu marks the effort saved as the New chats default on the desktop', { timeout: 120000 }, async (t) => {
  const { server, page, errors } = await phoneWithChat(t, 'next-start-mark');
  const saved = await server.desk('/start-defaults', 'POST', { set: { claude: { effort: 'high' } } });
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  await page.reload();
  await page.getByText('echo:hello from the desk', { exact: true }).waitFor({ timeout: 30000 });
  await page.getByRole('button', { name: 'Model and reasoning menu' }).first().click();
  const col = page.locator('[data-slot="model-reasoning-column"]');
  await col.locator('[data-effort="high"]').filter({ hasText: 'High (Default)' }).waitFor({ timeout: 15000 });
  assert.deepEqual(await col.locator('[data-effort]').evaluateAll(b => b.map(x => x.textContent.trim())), ['Low', 'Medium', 'High (Default)'], 'the saved effort, not the agent\'s own Medium');
  await shot(page, 'phone-next-start-mark');
  assert.deepEqual(errors, []);
});

// The old phone's controls, on /next's phone: the agent's speed (its Fast mode picker) goes with the next send; an optional
// question's choice starts at "No answer" and is left out of the reply; a loosened mode's warning is red at its edge and
// its Turn on is solid red, as the old phone's and the desktop's.
test('a phone\'s /next picks the agent\'s speed for the next send, starts an optional choice at No answer, and warns in red', { timeout: 120000 }, async (t) => {
  const { page, errors, chat } = await phoneWithChat(t, 'next-parity-pick');
  const posts = [];
  page.on('request', (r) => { if (r.method() === 'POST' && new URL(r.url()).pathname === `/chat/${chat}/prompt`) posts.push(r.postDataJSON()); });
  const trigger = page.getByRole('button', { name: 'Model and reasoning menu' }).first(), pop = page.locator('[data-slot="model-menu-popover"]');
  await trigger.click();
  const speed = pop.getByRole('group', { name: 'Response speed' });
  await speed.waitFor({ timeout: 15000 });
  assert.deepEqual(await speed.getByRole('button').allTextContents(), ['On', 'Off (Default)'], 'the fake agent\'s Fast mode options, its start value marked');
  await speed.getByRole('button', { name: 'On', exact: true }).click();
  await page.keyboard.press('Escape');
  const box = page.locator('[data-slot="chat-dock"] textarea').first();
  await box.fill('ask');
  await box.press('Enter');
  const form = page.locator('[data-slot="question-form"]');
  await form.waitFor({ timeout: 30000 });
  assert.equal(posts.at(-1)?.config?.fast, 'on', 'the speed went with the send');
  const colour = form.getByRole('group', { name: 'colour' });
  assert.deepEqual(await colour.getByRole('button').allTextContents(), ['No answer', 'red', 'blue']);
  assert.equal(await colour.getByRole('button', { name: 'No answer' }).getAttribute('aria-pressed'), 'true', 'an optional choice starts at No answer');
  await colour.getByRole('button', { name: 'red' }).click();
  await colour.getByRole('button', { name: 'No answer' }).click();
  assert.equal(await colour.getByRole('button', { name: 'No answer' }).getAttribute('aria-pressed'), 'true', 'and goes back to it');
  await shot(page, 'phone-next-optional-choice');
  await form.getByRole('button', { name: 'Submit answer' }).click();
  const said = page.getByText(/^ask:\{"action":"accept"/);
  await said.waitFor({ timeout: 30000 });
  assert.doesNotMatch(await said.textContent(), /colour/, 'No answer is left out of the reply');
  // A loosened mode asks first: the dialog's edge and Turn on are the red of its title.
  await trigger.click();
  await pop.locator('[data-slot="permissions-trigger"]').click();
  const panel = pop.locator('[data-slot="permissions-panel"]');
  await panel.locator('[title="Bypass permissions"]').click();
  const warn = page.locator('[data-slot="mode-ask"]');
  await warn.waitFor();
  const red = await warn.locator('h2').evaluate(h => getComputedStyle(h).color);
  const edge = await warn.evaluate(d => [getComputedStyle(d).borderTopColor, getComputedStyle(d).borderTopWidth, getComputedStyle(d).borderTopStyle]);
  assert.deepEqual(edge.slice(0, 2), [red, '2px'], 'a red edge: ' + JSON.stringify(edge));
  assert.equal(await warn.getByRole('button', { name: 'Turn on', exact: true }).evaluate(b => getComputedStyle(b).backgroundColor), red, 'Turn on is solid red');
  await shot(page, 'phone-next-mode-warning');
  await warn.getByRole('button', { name: 'Cancel', exact: true }).click();
  assert.deepEqual(errors, []);
});

// An agent's pictures on the phone: a tool's shows once, in view, while its steps stay folded; a tap opens a picture full
// screen and another tap closes it.
test('a phone\'s /next shows a tool\'s picture once while its steps stay folded, and opens and closes a picture full screen with a tap', { timeout: 120000 }, async (t) => {
  const { page, errors } = await phoneWithChat(t, 'next-parity-pictures', { hasTouch: true });
  const box = page.locator('[data-slot="chat-dock"] textarea').first(), send = page.locator('[data-slot="chat-dock"] button[aria-label="Send"]');
  await box.fill('images in steps');
  await send.tap(); // a touch screen's Enter is a new line
  const tool = page.locator('img[alt="Picture from a tool"]'); // inside its full-size button, so no img role of its own
  await tool.waitFor({ timeout: 30000 }).catch(async (e) => {
    const seen = await page.evaluate(() => ({ imgs: [...document.querySelectorAll('img')].map(i => [i.alt, i.src.slice(0, 40)]), text: document.querySelector('main')?.innerText.slice(-600) }));
    throw new Error(e.message.split('\n')[0] + ' | ' + JSON.stringify(seen) + ' | ' + JSON.stringify(errors));
  });
  assert.equal(await tool.count(), 1, 'the picture shows once');
  assert.ok(await tool.isVisible(), 'in view');
  assert.equal(await page.locator('[data-slot="step-group"] [aria-expanded="true"]').count(), 0, 'the steps stay folded');
  await shot(page, 'phone-next-tool-picture');
  await box.fill('images');
  await send.tap();
  const thumbs = page.getByRole('button', { name: 'Show the picture full size' });
  await page.waitForFunction(() => document.querySelectorAll('[aria-label="Show the picture full size"]').length >= 3, null, { timeout: 30000 });
  const view = page.locator('[data-slot="picture-view"]');
  await thumbs.last().tap();
  const big = view.locator('img').first();
  await big.waitFor();
  await view.evaluate((el) => Promise.all(el.getAnimations({ subtree: true }).map((a) => a.finished))); // it fades in as it opens
  const vp = page.viewportSize(), b = await view.boundingBox();
  assert.ok(b.width >= vp.width - 2 && b.height >= vp.height - 2, `full screen: ${JSON.stringify(b)} in ${JSON.stringify(vp)}`);
  await shot(page, 'phone-next-picture-full');
  await big.tap();
  await view.waitFor({ state: 'detached' });
  assert.deepEqual(errors, []);
});

// A long paste on the phone: over 5000 characters it goes as pasted.txt, four files a message (a fifth stays text in the
// box); offline, a message with a file is refused, not queued on the phone, and keeps its words and files.
test('a phone\'s /next sends a long paste as pasted.txt, four files a message, and refuses a file while offline', { timeout: 120000 }, async (t) => {
  const { page, errors, chat } = await phoneWithChat(t, 'next-parity-paste');
  const posts = [];
  page.on('request', (r) => { if (r.method() === 'POST' && new URL(r.url()).pathname === `/chat/${chat}/prompt`) posts.push(r.postDataJSON()); });
  const box = page.locator('[data-slot="chat-dock"] textarea').first(), chips = page.locator('[data-slot="attach-chip"]');
  const paste = (text) => box.evaluate((ta, text) => { ta.focus(); const dt = new DataTransfer(); dt.setData('text/plain', text); return !ta.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true })); }, text); // true: the page took it
  // A script's paste event inserts nothing itself, so "stays text" is the page leaving the paste to the browser.
  assert.equal(await paste('x'.repeat(5000)), false, '5000 characters are left to paste as text');
  await page.waitForTimeout(300);
  assert.equal(await chips.count(), 0, '5000 characters attach nothing');
  for (let i = 1; i <= 4; i++) { await paste(String(i).repeat(5001)); await chips.nth(i - 1).waitFor(); }
  assert.deepEqual(await chips.allTextContents(), Array(4).fill('pasted.txt'));
  await paste('5'.repeat(5001));
  await page.waitForFunction(() => document.querySelector('[data-slot="chat-dock"] textarea')?.value.length === 5001, null, { timeout: 5000 });
  assert.equal(await chips.count(), 4, 'a fifth file does not attach: it goes in the box as text');
  await box.fill('four pasted');
  await shot(page, 'phone-next-pasted');
  // Offline: refused, with the words and files kept.
  await page.evaluate(() => { Object.defineProperty(navigator, 'onLine', { get: () => false, configurable: true }); dispatchEvent(new Event('offline')); });
  const before = posts.length;
  await box.press('Enter');
  await page.getByText(/Not sent: attachments go only with a message sent now\. Send again when this phone is online\./).waitFor({ timeout: 10000 });
  assert.equal(posts.length, before, 'nothing went');
  assert.equal(await chips.count(), 4, 'the files are kept');
  assert.equal(await box.inputValue(), 'four pasted', 'the words are kept');
  assert.equal(await page.evaluate(() => Object.keys(localStorage).filter(k => k.startsWith('p9-queue:')).length), 0, 'not queued on the phone');
  await shot(page, 'phone-next-offline-file');
  // Online again, it goes with its four files.
  await page.evaluate(() => { Object.defineProperty(navigator, 'onLine', { get: () => true, configurable: true }); dispatchEvent(new Event('online')); });
  await box.press('Enter');
  for (let i = 0; i < 50 && posts.length === before; i++) await page.waitForTimeout(200);
  assert.equal(posts.at(-1)?.text, 'four pasted');
  assert.deepEqual((posts.at(-1)?.files ?? []).map(f => f.name), Array(4).fill('pasted.txt'));
  assert.deepEqual(errors, []);
});

test('a phone\'s /next starts a chat on a provider profile from an empty chat\'s model menu', { timeout: 150000 }, async (t) => {
  const { server, page, errors, session } = await phoneWithChat(t, 'next-profile-chat');
  const saved = await server.desk('/profiles', 'POST', { name: 'Far Cloud', baseUrl: 'https://models.example.test/api/', models: ['glm-5.3', 'kimi-k3:cloud'], key: 'sk-profile-test-phone-0001' });
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  // /profiles/names holds a profile's id, name and model names only, with a session; a model the profile does not list
  // makes no chat.
  const id = saved.body.profile.id, names = await server.remote('/profiles/names', { session });
  assert.deepEqual(names.body, { profiles: [{ id, name: 'Far Cloud', models: ['glm-5.3', 'kimi-k3:cloud'] }] });
  for (const never of ['models.example.test', 'sk-profile-test-phone-0001', 'baseUrl', 'secret', 'command']) assert.ok(!names.text.includes(never), 'the phone\'s read holds ' + never);
  assert.equal((await server.remote('/profiles/names')).status, 401);
  const before = (await server.desk('/chat')).body.conversations.length;
  assert.equal((await server.remote('/chat', { method: 'POST', session, body: { provider: 'claude', profile: id, model: 'not-a-listed-model' }, headers: { 'x-p9-op': crypto.randomUUID() } })).status, 400);
  assert.equal((await server.desk('/chat')).body.conversations.length, before, 'a refused profile chat was made');
  await page.reload();
  await page.getByText('echo:hello from the desk', { exact: true }).waitFor({ timeout: 30000 });
  await page.getByRole('button', { name: 'Open threads sidebar' }).click();
  await page.getByRole('dialog', { name: 'Chats' }).getByRole('button', { name: /^New chat/ }).click();
  // Words typed in the empty chat go with it to the chat that replaces it, and are kept under that one.
  await page.getByText('echo:hello from the desk', { exact: true }).waitFor({ state: 'detached', timeout: 10000 });
  const box = page.locator('[data-slot="chat-dock"] textarea').first();
  await box.fill('for the far cloud');
  await page.getByRole('button', { name: 'Model and reasoning menu' }).first().click();
  const tab = page.locator('[data-slot="model-menu-popover"]').getByRole('button', { name: 'Far Cloud', exact: true });
  await tab.waitFor({ timeout: 15000 });
  await tab.click();
  await shot(page, 'phone-next-profile-menu');
  await page.getByText('kimi-k3:cloud', { exact: true }).first().click();
  const made = async () => (await server.desk('/chat')).body.conversations?.find((c) => c.profile?.name === 'Far Cloud');
  for (let i = 0; i < 50 && !(await made()); i++) await page.waitForTimeout(200);
  const chat = await made();
  assert.ok(chat, 'a chat on the profile was made');
  assert.equal(chat.profile.model, 'kimi-k3:cloud');
  await page.waitForFunction(() => document.querySelector('[data-slot="chat-dock"] textarea')?.value === 'for the far cloud', null, { timeout: 10000 });
  await page.waitForTimeout(700);
  const kept = await page.evaluate(() => new Promise((resolve) => { const o = indexedDB.open('p9-next-drafts', 2); o.onsuccess = () => { const st = o.result.transaction('chats').objectStore('chats'), v = st.getAll(), k = st.getAllKeys(); k.transaction.oncomplete = () => { o.result.close(); resolve(Object.fromEntries(k.result.map((key, n) => [key, v.result[n].text]))); }; }; }));
  assert.deepEqual(kept, { [chat.id]: 'for the far cloud' }, 'kept under the new chat only');
  assert.ok(!(await page.content()).includes('models.example.test'), 'the page holds the base URL');
  assert.deepEqual(errors, []);
});

// A touch drag drawn as the screen sends one: start, a few moves, end.
async function drag(page, from, to) {
  const cdp = await page.context().newCDPSession(page);
  const at = (x, y) => ({ touchPoints: [{ x, y }] });
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', ...at(from.x, from.y) });
  for (let i = 1; i <= 5; i++) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', ...at(from.x + (to.x - from.x) * i / 5, from.y + (to.y - from.y) * i / 5) });
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
}

// The left half, not the edge: the outer strip is iOS Safari's own Back swipe.
test('a phone\'s /next opens the Chats list on a swipe right from the left half, and not from the right half, the outer edge or a mostly-down one', { timeout: 120000 }, async (t) => {
  const { page, errors } = await phoneWithChat(t, 'next-edge-swipe', { hasTouch: true });
  const chats = page.getByRole('dialog', { name: 'Chats' });
  const y = 300;
  await drag(page, { x: 210, y }, { x: 380, y });
  await drag(page, { x: 8, y }, { x: 200, y });
  await drag(page, { x: 60, y }, { x: 110, y: y + 140 });
  await page.waitForTimeout(300);
  assert.equal(await chats.count(), 0, 'a swipe from the right half, from the outer 20 px, and one more down than right, leave the chat');
  // A window open over the page (an ask, a menu): a swipe on its backdrop at the edge, outside the window itself, leaves it.
  await page.evaluate(() => { const d = document.createElement('div'); d.id = 'over'; d.setAttribute('role', 'alertdialog'); d.style.cssText = 'position:fixed;left:40px;top:100px;width:200px;height:100px'; document.body.append(d); });
  await drag(page, { x: 60, y }, { x: 250, y: y + 10 });
  // Something scrolled sideways under the finger (a code block): the drag scrolls it back, the list stays shut.
  await page.evaluate(() => { document.getElementById('over').remove(); const w = document.createElement('div'); w.id = 'wide';
    w.style.cssText = 'position:fixed;left:0;top:250px;width:300px;height:120px;overflow-x:auto'; w.innerHTML = '<div style="width:900px;height:100px"></div>'; document.body.append(w); w.scrollLeft = 100; });
  await drag(page, { x: 60, y }, { x: 250, y: y + 10 });
  await page.waitForTimeout(300);
  assert.equal(await chats.count(), 0, 'not with a window open, nor on something scrolled sideways');
  await page.evaluate(() => document.getElementById('wide').remove());
  await drag(page, { x: 150, y }, { x: 300, y: y + 10 });
  await chats.waitFor({ timeout: 5000 });
  await shot(page, 'phone-next-edge-swipe');
  assert.deepEqual(errors, []);
});

// The offer of alerts is a toast that stays until it is answered, so a toast that blocked the swipe blocked it for good.
test('a phone\'s /next opens the Chats list on a swipe beside a toast, and a swipe on the toast only dismisses it', { timeout: 120000 }, async (t) => {
  const { server, page, errors } = await phoneWithChat(t, 'next-swipe-toast', { hasTouch: true });
  const chats = page.getByRole('dialog', { name: 'Chats' }), toast = page.locator('[data-slot="toast"]');
  await page.context().addInitScript(pushStandIn);
  await page.reload();
  await page.getByText('echo:hello from the desk', { exact: true }).waitFor({ timeout: 30000 });
  // Another chat waits, so the offer comes up over this one.
  const other = (await server.desk('/chat', 'POST', { provider: 'claude' })).body.conversation;
  assert.equal((await server.desk('/chat/' + other + '/prompt', 'POST', { text: 'permission' })).status, 202);
  await toast.filter({ hasText: 'Get an alert when a chat needs you?' }).waitFor({ timeout: 30000 });
  await page.waitForTimeout(700); // its slide in
  await shot(page, 'phone-next-swipe-toast');
  await drag(page, { x: 150, y: 300 }, { x: 300, y: 310 });
  await chats.waitFor({ timeout: 5000 });
  await page.keyboard.press('Escape');
  await chats.waitFor({ state: 'detached', timeout: 5000 });
  const at = await toast.boundingBox(), y = at.y + at.height / 2;
  // Watched, not looked at after: a list that opened under the finger could be shut again by the same swipe's end.
  await page.evaluate(() => { window.opened = 0; new MutationObserver((all) => { for (const m of all) for (const n of m.addedNodes) if (n.nodeType === 1 && (n.matches('[role=dialog]:not([data-slot=toast])') || n.querySelector('[role=dialog]:not([data-slot=toast])'))) window.opened += 1; }).observe(document.body, { childList: true, subtree: true }); });
  await drag(page, { x: 60, y }, { x: 250, y });
  await toast.waitFor({ state: 'detached', timeout: 5000 });
  await page.waitForTimeout(300);
  assert.equal(await page.evaluate(() => window.opened), 0, 'the swipe that dismisses a toast does not open the Chats list, not even for a moment');
  assert.deepEqual(errors, []);
});

// The bar: nobody is sent to a terminal (ported from phone-no-terminal.test.mjs, the old phone page). tmux missing where P9
// runs: the phone cannot carry the admin password, so its Terminal says in words that this step is finished in the P9
// desktop app on a computer: no command, no terminal button, no Copy. The daemon's /terminals answers tmux-not-found (routed).
test('no terminal backend: a phone\'s /next Terminal says so with the daemon\'s reason, never Not connected, and New does not change it', { timeout: 120000 }, async (t) => {
  const server = await remoteDaemon(t, { setup, args: ['--terminal-platform', 'none'] });
  const { page, errors } = await phonePage(t, server, 'next-no-backend');
  await page.locator('[data-slot="phone-nav"]').getByRole('button', { name: 'Terminal', exact: true }).click();
  const note = page.locator('[data-slot="dev-terminal-note"]'), state = page.locator('[data-slot="dev-terminal-state"]');
  const want = "Terminal isn't available on this computer yet: P9 has no terminal for this system yet.";
  await note.filter({ hasText: want }).waitFor({ timeout: 20000 });
  const before = await state.innerText();
  assert.doesNotMatch(before, /Not connected/);
  const make = page.locator('[data-slot="dev-terminal"]').getByRole('button', { name: 'New terminal' });
  if (await make.isEnabled()) await make.click();
  await page.waitForTimeout(500);
  assert.equal(await note.innerText(), want);
  assert.equal(await state.innerText(), before);
  await shot(page, 'phone-next-no-backend');
  assert.deepEqual(errors, []);
});

test('tmux missing: a phone\'s /next Terminal says to finish setup in the P9 desktop app, with no command, terminal button or Copy', { timeout: 120000 }, async (t) => {
  const { page, errors } = await phoneWithChat(t, 'next-no-tmux');
  await page.route(/\/terminals(\?.*)?$/, (route) => route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: 'tmux-not-found' }) }));
  await page.locator('[data-slot="phone-nav"]').getByRole('button', { name: 'Terminal', exact: true }).click();
  const note = page.locator('[data-slot="dev-terminal-note"]');
  await note.waitFor({ timeout: 20000 });
  assert.equal(await note.innerText(), 'Terminals need tmux, and the computer P9 runs on does not have it. Installing it needs an admin password, so finish this step in the P9 desktop app on a computer: Settings → Setup → Terminal. Then press Refresh.');
  assert.equal(await page.locator('[data-slot="dev-terminal-state"]').innerText(), 'tmux not found', 'the bar is one short line');
  const shown = await page.locator('body').innerText();
  assert.doesNotMatch(shown, /sudo|apt|dnf|pacman|zypper|install tmux/, 'no command on the page');
  assert.doesNotMatch(shown, /Run in a terminal|\bCopy\b/, 'no terminal button, no Copy');
  await shot(page, 'phone-next-no-tmux');
  assert.deepEqual(errors, []);
});

// The service worker (apps/web/public/sw.js) keeps the build's /_astro/ files, so
// after the first load a next open, a reload or a new sign-in reads none of them again; and a page it did not take over (a hard
// reload) asks it to (pages/next.astro).
test('the phone\'s /next reads its app files once; a next open, a reload or a new sign-in reads none again, and a page the worker did not take over asks it to', { timeout: 120000 }, async (t) => {
  const server = await remoteDaemon(t, {});
  const { page } = await phonePage(t, server, 'next-load', { serviceWorkers: 'allow' });
  const context = page.context();
  let seen = [], kept = 0, loads = 0;
  context.on('requestfinished', async (request) => {
    const at = loads; // an answer still pending when the next load starts counts for the load it belonged to, not that one
    const response = await request.response().catch(() => null), sizes = await request.sizes().catch(() => null);
    if (at !== loads) return;
    if (response?.fromServiceWorker()) { if (new URL(request.url()).pathname.startsWith('/_astro/')) kept++; return; } // answered by the worker: not read over the network
    if (!response) return;
    seen.push({ url: new URL(request.url()).pathname, status: response.status(), kb: Math.max(0, sizes?.responseBodySize ?? 0) / 1024 }); // a cache hit says -1
  });
  const appKb = () => Math.round(seen.filter(r => r.url.startsWith('/_astro/') && r.status === 200).reduce((s, r) => s + r.kb, 0));
  const load = async (name, go) => {
    seen = []; kept = 0; loads++;
    await go();
    await page.waitForFunction(() => document.readyState === 'complete');
    await page.waitForTimeout(3000); // the phone keeps a live connection open: networkidle never comes
    const kb = appKb();
    console.log('P9_LOAD ' + JSON.stringify({ name, requests: seen.length, appKb: kb, kept }));
    assert.ok(kept > 0, name + ': the worker served the app files'); // so the 0 below is the worker's, not a load that read none
    return kb;
  };
  // phonePage loaded /next twice already (sign-in, then the CSRF reload); the worker takes the page over and keeps the files.
  await page.waitForFunction(() => navigator.serviceWorker.controller !== null, null, { timeout: 20000 });
  // The click-only code loads a little after the page (live-store.mjs run): the worker keeps it too, so it is read once like the rest.
  const clickCode = () => page.evaluate(async () => { for (const key of await caches.keys()) if ((await (await caches.open(key)).keys()).some((r) => /\/store-clicks[-.]/.test(r.url))) return true; return false; });
  for (let i = 0; !(await clickCode()); i++) { assert.ok(i < 100, 'the worker keeps the click-only code'); await page.waitForTimeout(200); }
  assert.equal(await load('next-open', () => page.goto(server.origin + '/next/')), 0, 'a next open reads no app file again');
  assert.equal(await load('reload', () => page.reload()), 0, 'a reload reads no app file again');
  assert.equal(await load('new-login', async () => { await page.goto(server.origin + '/login'); await page.goto(server.origin + '/next/'); }), 0, 'a new sign-in reads no app file again');
  // A hard reload leaves the page outside the worker; the page asks it to take over.
  const cdp = await context.newCDPSession(page);
  await cdp.send('Page.reload', { ignoreCache: true });
  await page.waitForFunction(() => performance.getEntriesByType('navigation')[0]?.type === 'reload' && document.readyState === 'complete', null, { timeout: 20000 });
  await page.waitForFunction(() => navigator.serviceWorker.controller !== null, null, { timeout: 10000 });
});

// A visual reply on the phone: inline at the reply's full width in the daemon's /frame/ page, P9's theme in it, a table's
// number columns right; full screen on tap, back with the close button. Light and dark are shot.
test('a phone draws a visual reply inline, full width, and opens it full screen', { timeout: 120000 }, async (t) => {
  const server = await remoteDaemon(t, { setup });
  const chat = (await server.desk('/chat', 'POST', { provider: 'claude' })).body.conversation;
  const F = '```';
  const text = `Here:\n\n| Step | Time |\n|---|---|\n| Build | 8.1 s |\n| Test | 820 ms |\n\n${F}html artifact Week\n<table><tr><th>Day</th><th>Runs</th></tr><tr><td>Mon</td><td data-num>12</td></tr></table><p>Read <a id="a" href="#">more</a> or <a id="b" href="/frame/?next">docs</a></p>\n${F}\n`;
  assert.equal((await server.desk('/chat/' + chat + '/prompt', 'POST', { text })).status, 202);
  const { page, errors } = await phonePage(t, server, 'visual');
  const visual = page.locator('[data-slot="visual"]');
  await visual.frameLocator('iframe').locator('#a').waitFor({ timeout: 30000 });
  assert.equal(await visual.locator('iframe').getAttribute('sandbox'), 'allow-scripts');
  const md = await page.locator('[data-md]').filter({ hasText: 'Build' }).boundingBox(), vb = await visual.locator('iframe').boundingBox();
  assert.ok(vb.width >= md.width - 2, `full width: ${vb.width} of ${md.width}`);
  assert.equal(await page.locator('[data-md] td', { hasText: '8.1 s' }).evaluate((c) => getComputedStyle(c).textAlign), 'right');
  assert.equal(await visual.frameLocator('iframe').locator('[data-num]').evaluate((c) => getComputedStyle(c).textAlign), 'right');
  for (const dark of [true, false]) {
    await visual.scrollIntoViewIfNeeded();
    await page.evaluate((d) => document.documentElement.classList.toggle('dark', d), dark);
    await page.waitForTimeout(500); // the theme's colour fade, and the frame's first paint once in view
    assert.equal(await visual.frameLocator('iframe').locator('#a').evaluate((a) => getComputedStyle(a).color), dark ? 'rgb(140, 166, 236)' : 'rgb(58, 95, 200)', 'a link is P9\'s blue');
    if (!process.env.GITHUB_ACTIONS) console.log(`P9_SHOT phone-visual-${dark ? 'dark' : 'light'} ` + (await page.screenshot()).toString('base64'));
  }
  await visual.getByRole('button', { name: 'Full screen: Week' }).tap().catch(() => visual.getByRole('button', { name: 'Full screen: Week' }).click());
  const view = page.locator('[data-slot="artifact-view"][data-full]');
  await view.waitFor({ timeout: 10000 });
  await page.frameLocator('[data-slot="artifact-view"] iframe').locator('#a').waitFor({ timeout: 15000 });
  await page.keyboard.press('Escape');
  await view.waitFor({ state: 'detached' });
  // A link in the visual loads another page in its frame: P9 puts the frame back and says so, and that is P9's own line,
  // not a failure for the agent to fix, so no report goes out.
  await visual.frameLocator('iframe').locator('#b').click();
  await visual.getByRole('alert').filter({ hasText: 'another page' }).waitFor({ timeout: 10000 });
  await page.waitForTimeout(3000);
  assert.equal(await page.getByText('A visual in your reply failed').count(), 0, 'a stopped navigation is not reported');
  assert.deepEqual(errors, []);
});

test('a phone shows the agent\'s guess as a line above the box: a tap puts it in the box and sends nothing, Send sends it once', { timeout: 120000 }, async (t) => {
  const server = await remoteDaemon(t, { setup });
  const id = (await server.desk('/chat', 'POST', { provider: 'claude' })).body.conversation;
  assert.equal((await server.desk('/chat/' + id + '/prompt', 'POST', { text: 'guess run the tests and tell me what failed' })).status, 202);
  const { device, session } = await signedIn(t, server, 'next-guess');
  const { page } = device;
  const errors = [], posts = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('request', (r) => { if (r.method() === 'POST' && r.url().endsWith('/prompt')) posts.push(r.postDataJSON().text); });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(server.origin + '/next/');
  await page.evaluate((csrf) => sessionStorage.setItem('p9-csrf', csrf), session.csrf);
  await page.reload();
  const line = page.locator('[data-slot="next-guess"]'), box = page.getByRole('textbox', { name: 'Message composer' });
  await line.waitFor({ timeout: 30000 });
  assert.equal(await line.innerText(), 'run the tests and tell me what failed');
  assert.ok((await line.boundingBox()).height >= 40, 'tall enough to tap');
  await shot(page, 'phone-next-guess');
  await line.click();
  assert.equal(await box.inputValue(), 'run the tests and tell me what failed');
  assert.equal(await box.evaluate((el) => el === document.activeElement), true, 'the keyboard opens');
  assert.equal(await line.count(), 0);
  await shot(page, 'phone-next-guess-taken');
  await page.waitForTimeout(500);
  assert.deepEqual(posts, [], 'a tap sends nothing');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await page.getByText('echo:run the tests and tell me what failed', { exact: true }).waitFor({ timeout: 30000 });
  assert.deepEqual(posts, ['run the tests and tell me what failed']);
  assert.equal(await line.count(), 0, 'a newer message is in the chat');
  assert.deepEqual(errors, []);
});

// Alerts: the browser's own sign-up with a push company needs the internet and a person's yes, so both are stood in for;
// the page, the service worker's handlers and the daemon's routes are the real ones.
const bothThemes = async (page, name) => { for (const theme of ['light', 'dark']) {
  await page.evaluate((dark) => document.documentElement.classList.toggle('dark', dark), theme === 'dark');
  await shot(page, name + '-' + theme);
} };
const pushStandIn = () => {
  window.asked = 0;
  let sub = null, said = localStorage.getItem('t-said') ?? 'default';
  Object.defineProperty(Notification, 'permission', { get: () => said, configurable: true });
  Notification.requestPermission = async () => { window.asked += 1; said = localStorage.getItem('t-answer') ?? 'granted'; localStorage.setItem('t-said', said); return said; };
  const b64 = (n, first) => btoa(String.fromCharCode(...Uint8Array.from({ length: n }, (_, i) => (i ? 7 : first)))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const made = (key) => ({ endpoint: 'https://fcm.googleapis.com/fcm/send/stand-in', options: { applicationServerKey: key },
    toJSON: () => ({ keys: { p256dh: b64(65, 4), auth: b64(16, 1) } }), unsubscribe: async () => { sub = null; return true; } });
  PushManager.prototype.getSubscription = async () => sub;
  PushManager.prototype.subscribe = async ({ applicationServerKey }) => (sub = made(applicationServerKey.buffer ?? applicationServerKey));
};

// At each iPhone size, without a keyboard, with one that shrinks the page (Android) and with one that lies over it (iOS,
// which scrolls what is visible instead): a notice is on screen and lies over none of these answers, with the
// thread at its end, and none of the message box's buttons.
async function noticeClear(page, answers, what) {
  for (const [width, height] of [[320, 568], [375, 667], [390, 844], [430, 932]]) for (const keyboard of ['', 'shrinks', 'lies over, at the top', 'lies over, scrolled']) {
    const tall = keyboard === 'shrinks' ? height - 260 : height;
    await page.setViewportSize({ width, height: tall });
    // The page's own resize comes a frame later and works the keyboard out anew: past it before one is laid over.
    await page.waitForFunction(([w, h]) => innerWidth === w && innerHeight === h && Math.round(visualViewport.height) === h, [width, tall], { timeout: 5000 });
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))));
    await page.evaluate(async ([height, keyboard]) => {
      // As after a turn of the phone, so the page's tallest is this size's; the shrunk page keeps the full size's.
      if (!keyboard) dispatchEvent(new Event('orientationchange'));
      if (keyboard.startsWith('lies')) {
        document.documentElement.style.setProperty('--vvh', height - 260 + 'px');
        document.documentElement.style.setProperty('--vvtop', (keyboard.endsWith('top') ? 0 : 130) + 'px');
        document.body.classList.add('kbd');
      }
    }, [height, keyboard]);
    await page.waitForFunction((up) => document.body.classList.contains('kbd') === up, !!keyboard, { timeout: 5000 })
      .catch((e) => { throw new Error(`the page did not see its keyboard ${keyboard ? 'come' : 'go'}: ${what}, ${width}x${height}, ${keyboard || 'none'}`, { cause: e }); });
    await page.waitForTimeout(300);
    const under = await page.evaluate((answers) => {
      const dock = document.querySelector('[data-slot="chat-dock"]'), notices = [...document.querySelectorAll('[data-slot="toast"]')].map((n) => n.getBoundingClientRect());
      const root = document.documentElement.style, seen = parseFloat(root.getPropertyValue('--vvtop'));
      const end = () => { for (const s of document.querySelectorAll('.next-scroll')) s.scrollTop = 1e9; };
      const shown = (e) => e.getClientRects().length > 0, named = (b) => b.getAttribute('aria-label') || b.textContent.trim() || b.placeholder;
      const asked = [...document.querySelectorAll('[data-slot="ask-card"] button, [data-ask-open] button')].filter((b) => shown(b) && answers.includes(named(b)));
      const free = (b) => { const r = b.getBoundingClientRect(); return !notices.some((n) => r.left < n.right && n.left < r.right && r.top < n.bottom && n.top < r.bottom) && !document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)?.closest('[data-slot="toast"]'); };
      // Above a keyboard the answers may not all fit at once: each is scrolled to, as a finger would.
      const reach = (b) => { end(); if (document.body.classList.contains('kbd')) b.scrollIntoView({ block: 'end' }); return free(b); };
      const under = [...asked.filter((b) => !reach(b)), ...[...dock.querySelectorAll('button')].filter((b) => shown(b) && !free(b))];
      end();
      return { notices: notices.filter((n) => n.top >= seen && n.bottom <= seen + parseFloat(root.getPropertyValue('--vvh'))).length, asked: asked.map(named), under: under.map(named), at: notices.map((n) => [n.top, n.bottom].map(Math.round)), box: Math.round(dock.getBoundingClientRect().top), answers: asked.map((b) => Math.round(b.getBoundingClientRect().top)) };
    }, answers);
    const where = `${what}, ${width}x${height}${keyboard ? ', a keyboard that ' + keyboard : ''}: ${JSON.stringify(under)}`;
    assert.equal(under.notices, 1, 'one notice on screen: ' + where);
    assert.deepEqual(under.asked.sort(), [...answers].sort(), 'the answers are there: ' + where);
    assert.deepEqual(under.under, [], 'nothing is under the notice: ' + where);
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await page.evaluate(() => dispatchEvent(new Event('orientationchange')));
}

test("on a phone, a notice leaves an Ask's answers free", { timeout: 120000 }, async (t) => {
  const server = await remoteDaemon(t, { setup });
  await server.desk('/asks/setting', 'POST', { on: true });
  const chat = (await server.desk('/chat', 'POST', { provider: 'claude' })).body.conversation;
  await server.desk('/chat/' + chat + '/prompt', 'POST', { text: 'mcp' });
  let entry;
  for (let after = 0, i = 0; !entry && i < 40; i++) {
    const { body } = await server.desk(`/chat/events?after=${after}&wait=2000`);
    after = body.cursor;
    const hit = body.events.find((e) => e.conversation === chat && e.data?.content?.text?.startsWith('mcp:'));
    if (hit) [entry] = JSON.parse(hit.data.content.text.slice(4));
  }
  const client = new Client({ name: 'p9-test', version: '1' });
  await client.connect(new StdioClientTransport({ command: entry.command, args: entry.args, env: Object.fromEntries(entry.env.map(({ name, value }) => [name, value])) }));
  t.after(() => client.close());
  const { device, session } = await signedIn(t, server, 'next-ask-notice');
  const { page } = device;
  await device.context.addInitScript(pushStandIn);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(server.origin + '/next/');
  await page.evaluate((csrf) => sessionStorage.setItem('p9-csrf', csrf), session.csrf);
  await page.reload();
  await page.locator('[data-slot="chat-dock"] textarea').first().waitFor({ timeout: 30000 });
  await client.callTool({ name: 'ask_user', arguments: { question: 'Ship tonight?', recommended: 'Wait', options: ['Ship', 'Wait'], ifNoAnswer: 'wait' } });
  const ask = page.locator('[data-ask-open]').first();
  await ask.waitFor({ timeout: 30000 });
  await page.locator('[data-slot="toast"]:not([data-starting-style])').filter({ hasText: 'Get an alert when a chat needs you?' }).waitFor({ timeout: 30000 });
  await noticeClear(page, ['Wait', 'Ship', 'None of these'], 'an open Ask');
  // Answered, with the notice still up: the message box as it grows, by a suggested reply and by a file.
  await ask.getByRole('button', { name: 'Wait', exact: true }).click();
  await ask.waitFor({ state: 'detached', timeout: 15000 });
  await server.desk('/chat/' + chat + '/prompt', 'POST', { text: 'guess run the tests and tell me what failed' });
  await page.locator('[data-slot="chat-dock"] [data-slot="next-guess"]').waitFor({ timeout: 20000 });
  await noticeClear(page, [], 'a suggested reply');
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByRole('button', { name: 'Attach file' }).first().click()]);
  await chooser.setFiles({ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('notes') });
  await page.locator('[data-slot="chat-dock"] [data-slot="attach-chip"]').waitFor({ timeout: 10000 });
  await noticeClear(page, [], 'a file attached');
});

// Usage, Files, Terminal and Bento have no message box: a notice there sits above the bottom tabs, on Terminal at the top
// (its keys are right above the tabs), and no frame of it, coming, staying or going (closed by its button), lies over a tab
// or takes its tap. While an iPhone's keyboard lies over the page, the notice is in the part still visible.
test("on a phone's Usage, Files, Terminal and Bento, a notice leaves the bottom tabs and the terminal's keys free, and is not behind a keyboard", { timeout: 120000 }, async (t) => {
  const server = await remoteDaemon(t, { setup });
  const id = (await server.desk('/chat', 'POST', { provider: 'claude' })).body.conversation;
  const { device, session } = await signedIn(t, server, 'next-tabs-notice');
  const { page } = device;
  await device.context.addInitScript(pushStandIn);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(server.origin + '/next/');
  await page.evaluate((csrf) => sessionStorage.setItem('p9-csrf', csrf), session.csrf);
  await page.reload();
  const tabs = page.locator('[data-slot="phone-nav"]'), tab = (name) => tabs.getByRole('button', { name, exact: true });
  await page.locator('[data-thread-chat]').first().waitFor({ timeout: 30000 });
  await tab('Usage').click();
  await page.locator('[data-slot="chat-dock"]').waitFor({ state: 'detached' });
  await page.evaluate(() => {
    const seen = window.__notice = { over: -Infinity, came: 0, left: 0, taps: 0 }, known = new WeakSet();
    const look = () => {
      const nav = document.querySelector('[data-slot="phone-nav"]').getBoundingClientRect();
      for (const n of document.querySelectorAll('[data-slot="toast"]')) {
        if (nav.height) seen.over = Math.max(seen.over, n.getBoundingClientRect().bottom - nav.top); // hidden while a resize reads as a keyboard
        if (!known.has(n)) { known.add(n); seen.came++; }
        if (n.hasAttribute('data-ending-style')) { seen.left++; if (getComputedStyle(n).pointerEvents !== 'none') seen.taps++; }
      }
    };
    const frame = () => { look(); requestAnimationFrame(frame); };
    frame();
    new MutationObserver(look).observe(document.body, { childList: true, subtree: true }); // from the moment one is there, before its first frame
  });
  await server.desk('/chat/' + id + '/prompt', 'POST', { text: 'permission' });
  const notice = page.locator('[data-slot="toast"]:not([data-starting-style])').filter({ hasText: 'Get an alert when a chat needs you?' });
  await notice.waitFor({ timeout: 30000 });
  const bad = [];
  // As iOS Safari does it: the page keeps its size, and only what is visible shrinks and moves.
  const keyboard = async (up) => {
    await page.evaluate((up) => {
      delete visualViewport.height; delete visualViewport.offsetTop;
      if (up) for (const [k, v] of [['height', innerHeight - 260], ['offsetTop', 130]]) Object.defineProperty(visualViewport, k, { get: () => v, configurable: true });
      visualViewport.dispatchEvent(new Event('resize'));
    }, up);
    await page.waitForFunction((up) => document.body.classList.contains('kbd') === up, up);
    await page.waitForTimeout(300);
  };
  for (const name of ['Usage', 'Files', 'Terminal', 'Bento']) {
    await tab(name).evaluate((b) => b.click()); // a tap under the notice would wait for it to go; what is covered is read below
    await tabs.locator('[aria-current="page"]', { hasText: name }).waitFor();
    if (name === 'Terminal') await page.locator('[data-slot="terminal-keys"]').waitFor({ timeout: 20000 });
    if (name !== 'Bento') await bothThemes(page, 'phone-next-notice-' + name.toLowerCase()); else await shot(page, `phone-next-notice-${name.toLowerCase()}-dark`);
    for (const [width, height] of [[320, 568], [390, 844]]) {
      await page.setViewportSize({ width, height });
      await page.waitForFunction((h) => innerHeight === h, height);
      await page.evaluate(() => dispatchEvent(new Event('orientationchange'))); // another size, not a keyboard, which hides the tabs
      await page.waitForFunction(() => !document.body.classList.contains('kbd'));
      await page.waitForTimeout(300);
      const at = await page.evaluate(() => {
        const nav = document.querySelector('[data-slot="phone-nav"]'), n = document.querySelector('[data-slot="toast"]').getBoundingClientRect();
        return { gap: Math.round(nav.getBoundingClientRect().top - n.bottom), top: n.top, covered: [...document.querySelectorAll('[data-slot="phone-nav"] button, [data-slot="terminal-keys"] button')].filter((b) => { const r = b.getBoundingClientRect(); return [r.top + 2, r.top + r.height / 2].some((y) => !b.contains(document.elementFromPoint(r.x + r.width / 2, y))); }).map((b) => b.textContent) };
      });
      if (at.covered.length || (name === 'Terminal' ? at.top > 16 : at.gap < 4 || at.gap > 16) || at.top <= 0) bad.push(`${name}, ${width}x${height}: ${JSON.stringify(at)}`);
      await keyboard(true);
      const typing = await page.evaluate(() => {
        const n = document.querySelector('[data-slot="toast"]').getBoundingClientRect(), { offsetTop, height } = visualViewport;
        return { above: n.top - offsetTop, below: offsetTop + height - n.bottom, covered: [...document.querySelectorAll('[data-slot="terminal-keys"] button')].filter((b) => { const r = b.getBoundingClientRect(); return !b.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)); }).map((b) => b.textContent) };
      });
      if (typing.covered.length || typing.above < 0 || typing.below < 0) bad.push(`${name}, ${width}x${height}, a keyboard up: ${JSON.stringify(typing)}`);
      if (width === 390) await shot(page, `phone-next-notice-${name.toLowerCase()}-keyboard-dark`);
      await keyboard(false);
      // Its text is whole again once the keyboard is gone.
      const cut = await page.evaluate(() => { const n = document.querySelector('[data-slot="toast"]').getBoundingClientRect(); return [...document.querySelectorAll('[data-slot="toast-title"], [data-slot="toast-description"]')].map((e) => e.getBoundingClientRect()).some((r) => r.top < n.top || r.bottom > n.bottom); });
      if (cut) bad.push(`${name}, ${width}x${height}, a keyboard gone: its text is cut`);
    }
  }
  assert.deepEqual(bad, [], 'the notice sits just above the tabs (on Terminal at the top), over none of them and no key, and above a keyboard');
  await closeNotices(page);
  const seen = await page.evaluate(() => window.__notice);
  assert.ok(seen.came === 1 && seen.left > 0, `it was seen coming and leaving: ${JSON.stringify(seen)}`);
  assert.ok(seen.over <= 0, `the notice lay ${seen.over}px over the tabs`);
  assert.equal(seen.taps, 0, 'a leaving notice takes no tap');
});

test('a phone turns alerts on in Settings, picks what it gets, and turns them off; the first chat that waits offers it once', { timeout: 120000 }, async (t) => {
  const server = await remoteDaemon(t, { setup });
  const id = (await server.desk('/chat', 'POST', { provider: 'claude' })).body.conversation;
  const { device, session } = await signedIn(t, server, 'next-alerts');
  const { page } = device, errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await device.context.addInitScript(pushStandIn);
  // As an iPhone, whose own Settings hold how alerts look and sound, until the last step.
  await device.context.addInitScript(() => Object.defineProperty(navigator, 'userAgent', { get: () => (localStorage.getItem('t-linux') ? 'Mozilla/5.0 (X11; Linux x86_64)' : 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X)') }));
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(server.origin + '/next/');
  await page.evaluate((csrf) => sessionStorage.setItem('p9-csrf', csrf), session.csrf);
  await page.reload();
  const own = async () => (await server.remote('/push', { session })).body;
  const until = async (check, what) => { for (let i = 0; i < 100; i++) { if (await check()) return; await page.waitForTimeout(100); } throw new Error('timed out: ' + what); };
  assert.equal((await server.remote('/push')).status, 401, 'signed in only');
  assert.equal((await server.desk('/push')).status, 404, 'the desktop has no such route');
  assert.equal((await server.remote('/push/save', { method: 'POST', session, body: { subscription: { endpoint: 'https://127.0.0.1/x', keys: {} } } })).body.error, 'push-host-refused');
  assert.equal((await own()).on, false);

  // The offer comes when a chat first waits, and asks the browser only on its tap.
  const offer = page.locator('[data-slot="toast"]').filter({ hasText: 'Get an alert when a chat needs you?' });
  await page.locator('[data-thread-chat]').first().waitFor({ timeout: 30000 });
  assert.equal(await offer.count(), 0);
  assert.equal((await server.desk('/chat/' + id + '/prompt', 'POST', { text: 'permission' })).status, 202);
  await offer.waitFor({ timeout: 30000 });
  assert.equal(await page.evaluate(() => window.asked), 0, 'nothing is asked before the tap');
  assert.equal((await own()).waiting, 1);
  // The question it is about can be answered while the offer is up.
  await noticeClear(page, ['Allow', 'Reject'], 'a permission');
  await bothThemes(page, 'phone-next-alerts-offer');
  await page.setViewportSize({ width: 320, height: 308 });
  await page.waitForFunction(() => document.body.classList.contains('kbd'));
  await page.evaluate(() => { for (const s of document.querySelectorAll('.next-scroll')) s.scrollTop = 1e9; });
  await bothThemes(page, 'phone-next-alerts-offer-typing');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.reload();
  await page.getByRole('button', { name: 'Allow', exact: true }).waitFor({ timeout: 30000 });
  await page.waitForTimeout(1500);
  assert.equal(await offer.count(), 0, 'offered once');

  // Turned on from the offer, it says which part is set in P9 and which in the device's own Settings.
  await page.evaluate(() => localStorage.removeItem('p9-push-offered'));
  await page.reload();
  await offer.filter({ hasText: 'in P9, under Settings > Alerts' }).getByRole('button', { name: 'Turn on' }).click({ timeout: 30000 });
  await page.locator('[data-slot="toast"]').filter({ hasText: 'Alerts are on' }).filter({ hasText: 'in P9, under Settings > Alerts' }).filter({ hasText: "this device's own Settings app, under Notifications, then P9" }).waitFor({ timeout: 15000 });
  await bothThemes(page, 'phone-next-alerts-turned-on');
  await page.evaluate(() => { for (const k of ['p9-push', 't-said']) localStorage.removeItem(k); });
  await server.remote('/push/off', { method: 'POST', session, body: {} });
  await page.reload();
  await page.getByRole('button', { name: 'Allow', exact: true }).waitFor({ timeout: 30000 });

  const win = page.locator('[data-slot="settings-window"]'), alerts = win.locator('[data-slot="settings-alerts"]');
  const openAlerts = async () => {
    await page.getByRole('button', { name: 'Open threads sidebar', exact: true }).click();
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    await win.getByRole('navigation', { name: 'Settings pages' }).getByRole('button', { name: 'Alerts', exact: true }).click();
  };
  await openAlerts();
  await alerts.getByRole('button', { name: 'Turn on alerts' }).waitFor({ timeout: 15000 });
  assert.equal(await alerts.getByRole('checkbox').count(), 0, 'no switches while off');
  await bothThemes(page, 'phone-next-alerts-off');
  await alerts.getByRole('button', { name: 'Turn on alerts' }).click();
  const box = (name) => alerts.getByRole('checkbox', { name });
  await box('A chat needs you').waitFor({ timeout: 15000 });
  await alerts.getByText("Sound and banners are set in this device's own Settings app, under Notifications, then P9.").waitFor();
  assert.deepEqual(await Promise.all(['A chat needs you', 'A new Ask', 'A chat finished or failed'].map((n) => box(n).isChecked())), [true, true, false]);
  assert.equal(await page.evaluate(() => window.asked), 1);
  await box('A chat finished or failed').click();
  await until(async () => (await own()).finished === true, 'the switch is saved');
  await bothThemes(page, 'phone-next-alerts-on');
  assert.deepEqual(await sticksOut(page, '[data-slot="settings-window"]'), []);
  // The dev space reaches no push company: the page says so in words.
  await alerts.getByRole('button', { name: 'Send a test alert' }).click();
  await alerts.getByRole('alert').filter({ hasText: 'did not take the alert' }).waitFor({ timeout: 20000 });
  await alerts.getByRole('button', { name: 'Turn off' }).click();
  await alerts.getByRole('button', { name: 'Turn on alerts' }).waitFor({ timeout: 15000 });
  assert.equal((await own()).on, false);
  // A no is not asked again; the page says where to change it.
  await page.evaluate(() => { localStorage.setItem('t-answer', 'denied'); });
  await alerts.getByRole('button', { name: 'Turn on alerts' }).click();
  const blocked = alerts.getByText('Alerts are off for P9 on this device.', { exact: false });
  await blocked.first().waitFor({ timeout: 15000 });
  await alerts.getByRole('button', { name: 'Turn on alerts' }).waitFor({ state: 'detached', timeout: 15000 });
  assert.equal(await blocked.count(), 1, 'said once');
  await bothThemes(page, 'phone-next-alerts-blocked');
  // Any other browser: the words name the browser's settings, not an iPhone's.
  await page.evaluate(() => localStorage.setItem('t-linux', '1'));
  await page.reload();
  await openAlerts();
  await alerts.getByText('This browser blocks alerts from P9.', { exact: false }).waitFor({ timeout: 15000 });
  await page.evaluate(() => { localStorage.removeItem('t-answer'); localStorage.setItem('t-said', 'granted'); });
  await page.reload();
  await openAlerts();
  await alerts.getByRole('button', { name: 'Turn on alerts' }).click();
  await alerts.getByText("Sound and banners are set in this device's or browser's own notification settings.").waitFor({ timeout: 15000 });
  assert.deepEqual(errors, []);
});

test('an alert shows what the daemon sent; its tap opens that chat in the open page with no reload, or a new page when P9 is closed', { timeout: 120000 }, async (t) => {
  const server = await remoteDaemon(t, { setup });
  const made = async () => (await server.desk('/chat', 'POST', { provider: 'claude' })).body.conversation;
  const about = await made();
  await made(); // the newest, open by default
  const { page, errors } = await phonePage(t, server, 'next-alert-tap');
  const shown = () => page.locator('[data-thread-chat]').first().getAttribute('data-thread-chat').catch(() => null);
  const until = async (check, what) => { for (let i = 0; i < 150; i++) { if (await check()) return; await page.waitForTimeout(100); } throw new Error('timed out: ' + what); };
  await until(async () => ![null, about].includes(await shown()), 'another chat is open');
  const worker = page.context().serviceWorkers()[0] ?? await page.context().waitForEvent('serviceworker', { timeout: 20000 });
  // Only what the system would do is recorded: showing the notice, the icon's number, focusing a window, opening one.
  await worker.evaluate(() => {
    self.did = [];
    self.registration.showNotification = async (title, options) => { self.did.push(['shown', title, options.body, options.tag, options.data.chat]); };
    for (const name of ['setAppBadge', 'clearAppBadge']) self.navigator[name] = async (n) => { self.did.push(['badge', n ?? 0]); };
    WindowClient.prototype.focus = async function () { self.did.push(['focus', new URL(this.url).pathname]); return this; };
    self.clients.openWindow = async (url) => { self.did.push(['open', url]); return null; };
    self.fire = async (type, extra) => { const jobs = [], e = Object.assign(new Event(type), { ...extra, waitUntil: (job) => jobs.push(job) }); self.dispatchEvent(e); await Promise.all(jobs); return self.did.splice(0); };
  });
  const push = (text) => worker.evaluate((text) => self.fire('push', { data: { json: () => JSON.parse(text) } }), text);
  assert.deepEqual(await push(JSON.stringify({ title: 'Fix the login page', body: 'Needs your approval', chat: about, badge: 2 })), [['badge', 2], ['shown', 'Fix the login page', 'Needs your approval', about, about]]);
  assert.deepEqual((await push('not json')).map((d) => d[0]), ['shown'], 'never a silent push');
  const tap = (chat) => worker.evaluate((chat) => self.fire('notificationclick', { notification: { close() {}, data: { chat } } }), chat);
  await page.evaluate(() => { window.sameLoad = true; });
  // Settings is open over the chat: the tap closes it.
  await page.getByRole('button', { name: 'Open threads sidebar', exact: true }).click();
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.locator('[data-slot="settings-window"]').waitFor();
  assert.deepEqual(await tap(about), [['focus', '/next/']]);
  await until(async () => (await shown()) === about, 'the tapped chat opens');
  await page.locator('[data-slot="settings-window"]').waitFor({ state: 'detached', timeout: 10000 });
  assert.equal(await page.evaluate(() => window.sameLoad), true, 'no reload');
  assert.deepEqual(errors, []);
  await page.goto('about:blank');
  assert.deepEqual(await tap(about), [['open', '/next/#chat=' + about]]);
});

test('a phone\'s /next shows a chat a usage limit stopped its row with full-width buttons, and the drawer its clock', { timeout: 120000 }, async (t) => {
  const server = await remoteDaemon(t, { setup });
  const id = (await server.desk('/chat', 'POST', { provider: 'codex', title: 'Long build' })).body.conversation;
  assert.equal((await server.desk('/chat/' + id + '/prompt', 'POST', { text: 'limit-error Your usage limit is reached, try again in 2 hours.' })).status, 202);
  const { page, errors } = await phonePage(t, server, 'next-limit');
  const line = page.locator('[data-slot="limit-line"]'), wait = async () => (await server.desk('/chat/' + id + '/limit')).body.limit;
  await line.waitFor({ timeout: 30000 });
  assert.match(await line.locator('p').innerText(), /^Your Codex limit resets (at )?.+ \((in 2 h|in 1 h 59 m)\)$/);
  const boxes = await line.getByRole('button').evaluateAll((bs) => bs.map((b) => { const r = b.getBoundingClientRect(); return { text: b.textContent, fits: r.height >= 44 && r.width > 300 && r.right <= innerWidth }; }));
  assert.deepEqual(boxes, [{ text: 'Resume at reset', fits: true }, { text: 'Resume now', fits: true }]);
  await shot(page, 'phone-limit-off');
  await line.getByRole('button', { name: 'Resume at reset' }).click();
  await line.getByRole('button', { name: "Don't resume" }).waitFor({ timeout: 10000 });
  assert.equal((await wait()).waiting, true);
  await shot(page, 'phone-limit-waiting');
  await page.evaluate(() => document.documentElement.classList.toggle('dark'));
  await shot(page, 'phone-limit-waiting-other');
  await page.evaluate(() => document.documentElement.classList.toggle('dark'));
  await page.getByRole('button', { name: 'Open threads sidebar', exact: true }).click();
  await page.locator('[data-slot="thread-limit"]').waitFor({ timeout: 10000 });
  await shot(page, 'phone-limit-row');
  await page.keyboard.press('Escape');
  await line.getByRole('button', { name: "Don't resume" }).click();
  await line.getByRole('button', { name: 'Resume at reset' }).waitFor({ timeout: 10000 });
  assert.equal((await wait()).off, 'cancelled');
  // Armed from the desktop, it shows here with no reload.
  assert.equal((await server.desk('/chat/' + id + '/limit', 'POST', { action: 'at-reset' })).status, 200);
  await line.getByRole('button', { name: "Don't resume" }).waitFor({ timeout: 10000 });
  assert.deepEqual(errors, []);
});
