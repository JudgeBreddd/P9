// A phone's /next: the daemon serves /next/ to a signed-in phone, marked so its live store talks to the daemon over HTTP
// (apps/web/src/next/phone-chat.mjs) with the phone's cookie, CSRF token and operation IDs.
import { createHash } from 'node:crypto';
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { chromium } from '@playwright/test';
import { remoteDaemon, passkeyDevice, enrollDevice, loginDevice, inView } from './helpers.mjs';
import { sticksOut } from './next-live-shared.mjs';
import { beforeLogin, cantKeep, keepUnsaved, phoneChat, phoneRequest, shownChat, toLogin } from '../apps/web/src/next/phone-chat.mjs';
import { chatRoutes, NEXT_ACTIONS, uuid } from '../apps/desktop/chat-routes.mjs';
import { csrfToken } from '../apps/web/src/csrf.mjs';
import { fileImageError } from '../apps/web/src/helpers-later.mjs';
import { WIZ_ERR } from '../apps/web/src/wiz-err.mjs';
import { FRONT_NAME } from '../apps/server/agents.mjs';
import { Client } from '../node_modules/.pnpm/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js';
import { StdioClientTransport } from '../node_modules/.pnpm/node_modules/@modelcontextprotocol/sdk/dist/esm/client/stdio.js';
import { fileText, fileTextIs, fillFile } from './file-text.mjs';
import { setup, shot, both, bothThemes, signedIn, phoneWithChat, closeNotices } from './next-phone-shared.mjs';

const OP = '11111111-2222-4333-8444-555555555555';

const fakeFetch = (answer = () => ({ status: 200, json: async () => ({ ok: true }) })) => {
  const calls = [];
  return { calls, fetch: async (url, init) => { calls.push({ url, ...init }); return answer(url, init); } };
};

test('the phone chat names the shared routes, with the CSRF token on each and an operation ID on writes', async () => {
  const f = fakeFetch();
  let logins = 0;
  const chat = phoneChat({ fetch: f.fetch, csrf: () => 'tok', toLogin: () => logins++ });
  assert.deepEqual(await chat('list', {}), { status: 200, body: { ok: true } });
  assert.equal(f.calls[0].url, '/chat?lists=fresh');
  assert.equal(f.calls[0].method, 'GET');
  assert.deepEqual(f.calls[0].headers, { 'x-p9-csrf': 'tok' }, 'a read carries the token and no operation ID');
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

test('the phone chat answers as a daemon that is not there while its route table does not load, and loads it again at the next call', async () => {
  const f = fakeFetch();
  let up = false, loads = 0;
  const chat = phoneChat({ fetch: f.fetch, csrf: () => 'tok' }, async () => { loads++; if (!up) throw new TypeError('did not load'); return { NEXT_ACTIONS, routes: chatRoutes([]), uuid }; });
  assert.deepEqual(await chat('cancel', { op: OP, id: OP }), { status: 503, body: { error: 'daemon-unavailable' } }, 'nothing went out, so it is not unsure');
  assert.equal(f.calls.length, 0);
  up = true;
  assert.equal((await chat('list', {})).status, 200);
  const tries = loads;
  assert.equal((await chat('list', {})).status, 200);
  assert.deepEqual([loads, f.calls.length], [tries, 2], 'a table that loaded is kept');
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

test('a refused read sends only a page with the remote mark to sign in: what is unsaved first, then the token goes', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() + 600000 });
  const was = ['location', 'document', 'localStorage', 'sessionStorage'].map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)]), did = [], store = () => ({ kept: {}, getItem(k) { return this.kept[k] ?? null; }, setItem(k, v) { this.kept[k] = v; }, removeItem(k) { if (k === 'p9-csrf') did.push('token dropped'); delete this.kept[k]; } });
  const put = (name, value) => Object.defineProperty(globalThis, name, { value, configurable: true, writable: true }), keep = () => { did.push('kept'); };
  put('location', { replace: (url) => did.push(url) }); put('localStorage', store()); put('sessionStorage', store()); beforeLogin.add(keep);
  const mark = (selector) => (selector === 'meta[name="p9-remote"]' ? {} : null), SIGN_IN = ['kept', 'token dropped', '/login'];
  try {
    // No mark and no bridge; a phone's page; a stand-in document that cannot be asked.
    for (const [page, want] of [[{ querySelector: () => null }, []], [{ querySelector: mark }, SIGN_IN], [{}, SIGN_IN]]) {
      // Refused for having no token, and refused by the server.
      for (const net of [{}, { csrf: () => 'tok', fetch: async () => Response.json({}, { status: 401 }) }]) {
        put('document', page); did.length = 0; t.mock.timers.tick(120000);
        assert.equal((await phoneRequest('GET', '/setup/programs', undefined, net)).status, 401);
        await new Promise((resolve) => setTimeout(resolve, 400));
        assert.deepEqual(did, want);
      }
    }
    // An answer that is no refusal: the next test's sign-in is asked for anew.
    await phoneRequest('GET', '/chat', undefined, { csrf: () => 'tok', fetch: async () => Response.json({}) });
  } finally { beforeLogin.delete(keep); for (const [name, old] of was) if (old) Object.defineProperty(globalThis, name, old); else delete globalThis[name]; }
});

// A phone's page with its own location and stores, put back after: what it did is in went (addresses) and the stores.
function barePage(t) {
  const names = ['location', 'localStorage', 'sessionStorage'], was = names.map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)]), went = [];
  const store = () => { const kept = {}; return { kept, getItem: (k) => kept[k] ?? null, setItem(k, v) { kept[k] = v; }, removeItem(k) { delete kept[k]; } }; };
  const made = { location: { replace: (url) => went.push(url) }, localStorage: store(), sessionStorage: store() };
  for (const name of names) Object.defineProperty(globalThis, name, { value: made[name], configurable: true, writable: true });
  t.after(async () => {
    // An answer that is no refusal: the next test's sign-in is asked for anew.
    await phoneRequest('GET', '/chat', undefined, { csrf: () => 'tok', fetch: async () => Response.json({}) });
    for (const [name, old] of was) if (old) Object.defineProperty(globalThis, name, old); else delete globalThis[name];
  });
  return { went, sign: (token) => localStorage.setItem('p9-csrf', JSON.stringify({ token, at: Date.now() })) };
}

test('several reads refused at once leave for the sign-in page only after the first one\'s words are written, and within 2 s of a write that hangs', async (t) => {
  const { went, sign } = barePage(t); sign('tok');
  let unsaved = true, hang = false; const written = [];
  // As the boxes are kept: the first call takes what is unsaved and writes it, the next finds nothing new.
  const keep = () => { if (hang) return new Promise(() => {}); if (!unsaved) return; unsaved = false; return new Promise((resolve) => setTimeout(() => { written.push(went.length); resolve(); }, 200)); };
  beforeLogin.add(keep); t.after(() => beforeLogin.delete(keep));
  const refused = () => phoneRequest('GET', '/chat', undefined, { fetch: async () => Response.json({}, { status: 401 }) });
  await Promise.all([refused(), refused(), refused()]);
  await new Promise((resolve) => setTimeout(resolve, 900));
  assert.deepEqual([written, went], [[0], ['/login']], 'left before the words were written');
  await phoneRequest('GET', '/chat', undefined, { csrf: () => 'tok', fetch: async () => Response.json({}) }); // the login page did not load
  hang = true; const at = Date.now(); await toLogin(); const took = Date.now() - at;
  assert.equal(went.length, 2); assert.ok(took >= 1900 && took < 3000, took + ' ms');
});

test('a read refused between a sign-in\'s new cookie and its token leaves the tab and the new token alone; a token still refused leads to the sign-in page', async (t) => {
  const { went, sign } = barePage(t), wait = () => new Promise((resolve) => setTimeout(resolve, 500));
  const refused = () => phoneRequest('GET', '/chat', undefined, { fetch: async () => Response.json({}, { status: 401 }) });
  sign('older');
  assert.equal((await refused()).status, 401);
  setTimeout(() => sign('newer'), 100); await wait();
  assert.deepEqual([went, csrfToken()], [[], 'newer']);
  await refused(); await wait();
  assert.deepEqual([went, localStorage.getItem('p9-csrf')], [['/login'], null]);
});

test('the phone chat\'s sign-in hands back the chat on screen, only an exact chat id, after what is unsaved is kept', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const was = globalThis.location, went = [];
  globalThis.location = { replace: (url) => went.push(url) };
  try {
    for (const id of ['aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee', null, '../x#chat=evil']) { shownChat.id = id; await toLogin(); t.mock.timers.tick(60000); }
    // A keeper's write is waited for, and one that throws does not stop the sign-in.
    let wrote = false;
    const slow = () => new Promise((resolve) => setTimeout(() => { wrote = true; resolve(); }, 20)), bad = () => { throw new Error('x'); };
    beforeLogin.add(slow); beforeLogin.add(bad);
    try { const going = toLogin(); assert.equal(went.length, 3, 'not gone before the write'); await going; } finally { beforeLogin.delete(slow); beforeLogin.delete(bad); }
    assert.deepEqual([wrote, went.length], [true, 4]);
    // Refused again while the login page loads: kept again, but the load is not started over.
    let kept = 0; const keep = () => { kept++; };
    beforeLogin.add(keep);
    try { await toLogin(); await toLogin(); } finally { beforeLogin.delete(keep); }
    assert.deepEqual([kept, went.length], [2, 4]);
    // This page is still here after an answer that is no refusal, or none: the load may have failed, so the next refusal asks again.
    const reads = (answer) => phoneRequest('GET', '/chat', undefined, { csrf: () => 'tok', fetch: async () => { if (!answer) throw new TypeError('network'); return { status: answer, json: async () => ({}) }; }, toLogin: () => {} });
    for (const answer of [0, 200, 503]) { await reads(answer); await toLogin(); await reads(401); await toLogin(); }
    assert.equal(went.length, 7, 'once after each');
    await phoneRequest('GET', '/chat', undefined, { baseUrl: 'https://peer.example', fetch: async () => ({ status: 200, json: async () => ({}) }) }); await toLogin();
    assert.equal(went.length, 7, 'a linked machine\'s answer says nothing about this one');
    // Nor does an answer to a request sent before the login page was asked for, like a poll that was held.
    let answer; const poll = phoneRequest('GET', '/chat', undefined, { csrf: () => 'tok', fetch: () => new Promise((r) => { answer = r; }) });
    t.mock.timers.tick(60000); await toLogin(); assert.equal(went.length, 8);
    answer({ status: 200, json: async () => ({}) }); await poll; await toLogin();
    assert.equal(went.length, 8, 'the load was started over by an older answer');
    went.length = 4;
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
  await new Promise((resolve) => setTimeout(resolve, 400));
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
  // The kept one wins over the tab's own, which is older after a sign-in in another tab.
  sessionStorage.setItem('p9-csrf', 'tab');
  assert.equal(csrfToken(), 'kept');
  assert.equal(sessionStorage.getItem('p9-csrf'), 'kept');
  localStorage.removeItem('p9-csrf');
  assert.equal(csrfToken(), 'kept', 'with none kept, the tab\'s own');
  sessionStorage.removeItem('p9-csrf');
  // A kept one past a session's 7 days, or one that is not JSON, is no token.
  localStorage.setItem('p9-csrf', JSON.stringify({ token: 'old', at: Date.now() - 8 * 24 * 3600e3 }));
  assert.equal(csrfToken(), null);
  localStorage.setItem('p9-csrf', '{not json');
  assert.equal(csrfToken(), null);
});

// Two phones at once, each with a daemon and a browser of its own.
describe('a phone\'s /next', { concurrency: 2 }, () => {
test('a tab left open over a sign-in in another tab reads and sends with the new token; a token of no session here leads to the sign-in page', { timeout: 120000 }, async (t) => {
  const server = await remoteDaemon(t, { setup }), made = await server.desk('/chat', 'POST', { provider: 'claude' });
  assert.equal((await server.desk('/chat/' + made.body.conversation + '/prompt', 'POST', { text: 'hello from the desk' })).status, 202);
  const { device } = await signedIn(t, server, 'two-tabs'), { page, context } = device;
  await page.goto(server.origin + '/next/');
  await page.getByText('echo:hello from the desk', { exact: true }).waitFor({ timeout: 30000 });
  // The other tab signs in: one cookie for both, its token kept for both, and this tab's own copy stays the older one.
  const other = await context.newPage(); await other.goto(server.origin + '/login');
  const again = await loginDevice(server, device);
  assert.equal(again.result.status, 200, again.result.text);
  const older = await page.evaluate(() => sessionStorage.getItem('p9-csrf'));
  assert.ok(older && older !== again.csrf);
  // The cookie and the token come as two steps here, the cookie first: no request with the older token may meet it in between.
  await page.route('**/*', (route) => (route.request().headers()['x-p9-csrf'] === older ? route.abort() : route.fallback()));
  await context.addCookies([{ name: 'p9s', value: again.token, url: server.origin, httpOnly: true, secure: true, sameSite: 'Strict' }]);
  await other.evaluate((token) => localStorage.setItem('p9-csrf', JSON.stringify({ token, at: Date.now() })), again.csrf);
  await page.getByRole('textbox', { name: 'Message composer' }).first().fill('still here');
  await page.getByRole('button', { name: 'Send', exact: true }).first().click();
  await page.getByText('echo:still here', { exact: true }).waitFor({ timeout: 20000 });
  assert.equal(new URL(page.url()).pathname, '/next/');
  await page.evaluate(() => { for (const s of [localStorage, sessionStorage]) s.setItem('p9-csrf', JSON.stringify({ token: 'x'.repeat(43), at: Date.now() })); });
  await page.waitForURL('**/login*', { timeout: 20000 });
});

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
  const windowAt = (usedPercent, left) => ({ usedPercent, resetsAt: Date.now() + left * 3600e3 });
  let limits = { claude: { fiveHour: windowAt(40, 2.5), sevenDay: windowAt(20, 100) } };
  await page.route(/\/usage$/, (route) => route.fulfill({ status: limits ? 200 : 503, contentType: 'application/json', body: JSON.stringify(limits ? { state: 'ok', limits, contexts: [] } : { error: 'daemon-unavailable' }) }));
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
  // The card draws the plan windows its Usage tab reads, and keeps them through a read that fails or names none; Usage and Git are
  // in its checklist, Dev is not. This chat is in no project, so its macros have no New.
  await page.getByRole('button', { name: 'Open workspace panels', exact: true }).click();
  const plan = page.locator('[data-slot="workspace-panel"] [data-slot="usage-pace"]');
  const drawn = async (what) => { for (const [label, used] of [['5h', '40%'], ['7d', '20%']]) assert.ok((await plan.innerText()).includes(label) && (await plan.innerText()).includes(used), `${what}: ${label} ${used} in ${await plan.innerText()}`); };
  await plan.getByText('7d').first().waitFor({ timeout: 15000 });
  await drawn('opened');
  await both(page, 'phone-next-card-usage');
  for (const next of [null, {}]) {
    limits = next;
    const read = page.waitForResponse((r) => new URL(r.url()).pathname === '/usage');
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await read; await page.waitForTimeout(300);
    await drawn(next ? 'a read that names no window' : 'a failed read');
  }
  await page.getByRole('button', { name: 'Show in this card', exact: true }).first().click();
  const checklist = page.getByRole('menuitemcheckbox');
  await checklist.first().waitFor();
  const items = await checklist.allInnerTexts();
  assert.ok(items.some((x) => /Macros/.test(x)), items.join('|'));
  assert.ok(items.some((x) => /^Git/.test(x.trim())), items.join('|'));
  assert.ok(items.some((x) => /^Usage \(5h, 7d\)/.test(x.trim())), items.join('|'));
  assert.ok(!items.some((x) => /^Open in Dev/.test(x.trim())), items.join('|'));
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
  // Compact long idle chats: off until turned on, through the phone's own route.
  const compact = win.getByRole('checkbox', { name: 'Compact long idle chats' });
  assert.equal(await compact.isChecked(), false, 'off by default');
  await compact.scrollIntoViewIfNeeded();
  await compact.click();
  for (let i = 0; i < 50 && !(await server.desk('/idle-compact')).body.on; i++) await new Promise((r) => setTimeout(r, 200));
  assert.equal((await server.desk('/idle-compact')).body.on, true, 'the phone turned it on');
  for (const look of ['light', 'dark']) {
    await page.evaluate((d) => document.documentElement.classList.toggle('dark', d), look === 'dark');
    await shot(page, `phone-next-settings-idle-compact-${look}`);
  }
  await compact.click();
  for (let i = 0; i < 50 && (await server.desk('/idle-compact')).body.on; i++) await new Promise((r) => setTimeout(r, 200));
  assert.equal((await server.desk('/idle-compact')).body.on, false, 'and off again');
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
  await page.setViewportSize({ width: 390, height: 500 });
  await pop.locator('textarea').fill(Array.from({ length: 500 }, (_, i) => `Line ${String(i).padStart(4, '0')} of a very long prompt.....`).join('\n').slice(0, 20000));
  await pop.locator('[data-slot="front-prompt-unsaved"]').waitFor();
  await both(page, 'phone-front-prompt-long-keyboard');
  for (const b of ['reset', 'discard', 'save']) await inView(page, pop.locator(`[data-slot="front-prompt-${b}"]`));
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

test('a phone\'s /next Settings switches Agent lock, File protection and Keep asking independently, rebuilds, and reports errors', { timeout: 120000 }, async (t) => {
  const { server, page, errors } = await phoneWithChat(t, 'next-phone-extras');
  // An error on the phone's /next goes to the daemon's journal as the phone page's do: structure only, never its words.
  const report = page.waitForRequest((r) => r.url().endsWith('/phone-error') && r.method() === 'POST' && r.postDataJSON().kind === 'error', { timeout: 15000 });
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
  // Keep asking applies to the daemon's P9 approvals. The other settings stay put.
  await shows('Keep asking', false);
  await box('Keep asking').click(); await shows('Keep asking', true);
  assert.equal((await server.desk('/chat-safety')).body.keepAsking, true);
  assert.deepEqual(await daemon(), { lock: false, protect: true });
  await box('Keep asking').click(); await shows('Keep asking', false);
  assert.equal((await server.desk('/chat-safety')).body.keepAsking, false);
  assert.deepEqual(await daemon(), { lock: false, protect: true });
  assert.equal(asked.length, 2, 'only File protection needed a confirmation');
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
  await fillFile(text, 'changed\n');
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
  await fillFile(text, 'changed twice\n');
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
  await fillFile(text, 'mine\n');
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
  const preview = await server.remote('/files/root', { method: 'POST', session, body: { path: outside, check: true }, headers: op() });
  const placed = (await server.remote('/files/root', { method: 'POST', session, body: { path: outside, grant: preview.body.grant }, headers: op() })).body.root;
  const image = (file, at) => server.remote('/files/image?' + new URLSearchParams({ path: file, ...(at === undefined ? {} : { root: at }) }), { session });
  assert.deepEqual(await image('away.png', placed).then((r) => [r.status, r.body.mimeType, r.body.data]), [200, 'image/png', (await readFile(path.join(outside, 'away.png'))).toString('base64')]);
  assert.deepEqual((await image('away.png', outside + '/')).body, { error: 'dev-root-changed' }, 'another spelling of the root is refused');
  assert.equal((await image('away.png')).status, 404, 'without the root it is the workspace');
  // Change folder: a missing folder gets the old phone page's words, an outside one opens, Back to workspace returns.
  await view.getByRole('button', { name: 'Change folder' }).click();
  const ask = page.locator('[data-slot="remote-folders"]');
  const where = ask.getByRole('textbox');
  await ask.locator('[data-fdir]').first().waitFor();
  await where.fill(outside + '-missing');
  await ask.getByRole('button', { name: 'Open this folder', exact: true }).click();
  await ask.getByText('No folder there.').waitFor();
  await ask.getByRole('button', { name: 'Go to ' + path.dirname(outside), exact: true }).waitFor();
  await where.fill(outside);
  await ask.getByRole('button', { name: 'Open this folder', exact: true }).click();
  await view.locator('[data-file="away.txt"]').waitFor();
  assert.equal(await view.locator('[data-slot="files-where"]').innerText(), outside);
  await view.locator('[data-file="away.txt"]').click();
  await fillFile(text, 'edited away\n');
  await editor.getByRole('button', { name: 'Save', exact: true }).click();
  await editor.getByText('saved', { exact: true }).waitFor();
  assert.equal(await readFile(path.join(outside, 'away.txt'), 'utf8'), 'edited away\n');
  // P9 restarted (the daemon forgot the folder): a save says so, and the editor keeps the text; opening the folder again
  // and the file brings the draft back, and Save writes it.
  await page.route((u) => u.pathname === '/files', (r) => r.request().method() === 'PUT' ? r.fulfill({ status: 409, json: { error: 'dev-root-unset' } }) : r.fallback(), { times: 1 });
  await fillFile(text, 'after restart\n');
  await editor.getByRole('button', { name: 'Save', exact: true }).click();
  await page.getByText(/outside folder closed.*Your text is still here/).waitFor();
  assert.equal(await fileText(page), 'after restart\n', 'the editor stays open with the text');
  await shot(page, 'phone-next-files-restart-save');
  await page.keyboard.press('Escape');
  await view.getByRole('button', { name: 'Change folder' }).click();
  await where.fill(outside);
  await ask.getByRole('button', { name: 'Open this folder', exact: true }).click();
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
  await ask.getByRole('button', { name: 'Open this folder', exact: true }).click();
  await view.locator('[data-file="away.txt"]').waitFor();
  await view.getByRole('button', { name: 'Back to workspace', exact: true }).click();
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
  await fillFile(text, 'kept through sign-in\n');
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
  const disk = await page.evaluate(() => fetch('/files?path=notes%2Fplan.txt', { headers: { 'x-p9-csrf': sessionStorage.getItem('p9-csrf') } }).then((r) => r.json()));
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
  assert.deepEqual(refused, ['409 /files', '415 /files/image', '404 /files/folders', '409 /files', '409 /files/list', '401 /files'], 'only the conflict, the missing folder and the faked answers are refused');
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
  const state = await page.evaluate(async () => (await fetch('/phone/sign-in', { headers: { 'x-p9-csrf': sessionStorage.getItem('p9-csrf') } })).json());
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
  await page.getByRole('textbox', { name: 'Folder path' }).fill(outside);
  await page.locator('[data-slot="remote-folders"]').getByRole('button', { name: 'Open this folder', exact: true }).click();
  await view.locator('[data-slot="files-where"]').getByText(outside, { exact: true }).waitFor();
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
  await page.route('**/files', (r) => r.continue(r.request().method() === 'POST' ? { headers: { ...r.request().headers(), 'x-p9-csrf': 'stale' } } : {}));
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
// editor on a tap, a folder in the Files tab, and a file outside the workspace opens there, to edit in Unrestricted mode; a pdf opens the Files tab at its folder.
test('a phone\'s /next opens a workspace path in a reply in the Files editor, and one outside the workspace too', { timeout: 120000 }, async (t) => {
  let outside;
  const server = await remoteDaemon(t, { setup: async (paths) => {
    await mkdir(path.join(paths.workspace, 'notes', 'sub'), { recursive: true });
    await writeFile(path.join(paths.workspace, 'notes', 'plan.txt'), 'first line\n');
    await writeFile(path.join(paths.workspace, 'notes', 'sub', 'in.txt'), 'in\n'); await writeFile(path.join(paths.workspace, 'notes', 'doc.pdf'), '%PDF-1.4\n');
    outside = path.join(paths.directory, 'outside');
    await mkdir(outside, { recursive: true }); await writeFile(path.join(outside, 'away.txt'), 'away\n');
    return setup(paths);
  } });
  assert.equal((await server.desk('/agent-lock', 'POST', { on: false })).status, 200);
  assert.equal((await server.desk('/file-protection', 'POST', { on: false })).status, 200);
  const away = path.join(outside, 'away.txt');
  const created = await server.desk('/chat', 'POST', { provider: 'claude' });
  assert.equal((await server.desk('/chat/' + created.body.conversation + '/prompt', 'POST', { text: 'see `notes/plan.txt`, `notes/sub`, `notes/doc.pdf` and `' + away + '`', mode: 'Bypass permissions' })).status, 202);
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
  await fillFile(editor.locator('[data-slot="file-text"]'), 'from the reply\n');
  await editor.getByRole('button', { name: 'Save', exact: true }).click();
  await editor.getByText('saved', { exact: true }).waitFor();
  assert.equal(await readFile(path.join(server.workspace, 'notes', 'plan.txt'), 'utf8'), 'from the reply\n');
  // A save refused before the file was touched (open in another program) says so, and the next Save is a new try, not the old answer.
  const puts = [], saves = (u) => u.pathname === '/files', answers = [{ status: 503, json: { kind: 'failed', reason: 'save-failed', code: 'EBUSY' } }];
  await page.route(saves, (r) => {
    if (r.request().method() !== 'PUT') return r.continue();
    puts.push(r.request().headers()['x-p9-op']); const no = answers.shift();
    return no ? r.fulfill(no) : r.continue();
  });
  await fillFile(editor.locator('[data-slot="file-text"]'), 'closed there, saved here\n');
  await editor.getByRole('button', { name: 'Save', exact: true }).click();
  await page.getByText(/it is open in another program, or you may not change it \(EBUSY\)/).first().waitFor();
  await bothThemes(page, 'phone-next-save-in-use');
  await closeNotices(page);
  await editor.getByRole('button', { name: 'Save', exact: true }).click();
  await editor.getByText('saved', { exact: true }).waitFor();
  assert.equal(puts.length, 2); assert.notEqual(puts[1], puts[0]);
  assert.equal(await readFile(path.join(server.workspace, 'notes', 'plan.txt'), 'utf8'), 'closed there, saved here\n');
  // One whose answer the disk lost is not called unsaved. The next Save asks anew and finds its own text there: saved, no changed-file bar.
  answers.push({ status: 500, json: { kind: 'failed', reason: 'durability-uncertain', code: 'EIO' } });
  await fillFile(editor.locator('[data-slot="file-text"]'), 'landed after all\n');
  await editor.getByRole('button', { name: 'Save', exact: true }).click();
  await page.getByText(/Not sure if notes\/plan\.txt was saved: .*may or may not have saved; try again/).first().waitFor();
  await bothThemes(page, 'phone-next-save-unsure');
  await closeNotices(page);
  await writeFile(path.join(server.workspace, 'notes', 'plan.txt'), 'landed after all\n');
  await editor.getByRole('button', { name: 'Save', exact: true }).click();
  await editor.getByText('saved', { exact: true }).waitFor();
  assert.equal(await editor.locator('[data-slot="file-conflict"]').count(), 0);
  assert.equal(puts.length, 4); assert.notEqual(puts[3], puts[2]);
  await page.unroute(saves);
  await page.keyboard.press('Escape');
  await editor.waitFor({ state: 'detached' });
  await link(away).click();
  await fileTextIs(page, 'away\n');
  // The chat is in Unrestricted mode, so this one is saved too.
  await fillFile(editor.locator('[data-slot="file-text"]'), 'away, edited\n');
  await editor.getByRole('button', { name: 'Save', exact: true }).click();
  await editor.getByText('saved', { exact: true }).waitFor();
  assert.equal(await readFile(away, 'utf8'), 'away, edited\n');
  await shot(page, 'phone-next-reply-path-outside');
  await page.keyboard.press('Escape');
  await editor.waitFor({ state: 'detached' });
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
  assert.equal((await server.desk('/chat/' + chat + '/prompt', 'POST', { text: 'mcp', mode: 'Auto' })).status, 202);
  let entry;
  for (let after = 0, i = 0; !entry && i < 40; i++) {
    const { body } = await server.desk(`/chat/events?after=${after}&wait=2000`); after = body.cursor;
    const hit = body.events.find((e) => e.conversation === chat && e.data?.content?.text?.startsWith('mcp:'));
    if (hit) [entry] = JSON.parse(hit.data.content.text.slice(4));
  }
  const client = new Client({ name: 'p9-test', version: '1' });
  await client.connect(new StdioClientTransport({ command: entry.command, args: entry.args, env: Object.fromEntries(entry.env.map(({ name, value }) => [name, value])) }));
  t.after(() => client.close());
  const pinned = await client.callTool({ name: 'pin_card', arguments: { id: 'todo', kind: 'checklist', text: '- [ ] pack the boxes' } });
  assert.notEqual(pinned.isError, true, pinned.content[0]?.text);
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
  // An empty Manual chat starts its picker in the workspace and can browse its parent.
  await dialog.getByText('Start in: Workspace', { exact: true }).waitFor({ timeout: 10000 });
  assert.ok(await dialog.getByRole('button', { name: 'Up', exact: true }).isEnabled());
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
});
