// The phone's live poll after the phone slept: a read sent before it may never answer (its socket died), and coming back
// to the app must end it and catch up at once, not wait for that read.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { chromium } from '@playwright/test';
import { remoteDaemon, passkeyDevice, enrollDevice, http, authenticated, root } from './helpers.mjs';

const call = (server, route, body) => http({ socketPath: server.credentials.socketPath, route, method: body === undefined ? 'GET' : 'POST',
  headers: { ...authenticated(server.credentials), ...(body === undefined ? {} : { 'content-type': 'application/json', 'x-p9-op': randomUUID() }) },
  body: body === undefined ? undefined : JSON.stringify(body) }).then((r) => ({ status: r.status, ...JSON.parse(r.text) }));
const until = async (check, what, ms = 15000) => {
  for (const end = Date.now() + ms; Date.now() < end;) { if (await check()) return; await new Promise((resolve) => setTimeout(resolve, 100)); }
  throw new Error('timed out: ' + what);
};

test('phone: coming back to the app ends a live read that never answers and catches up at once', { timeout: 180000 }, async (t) => {
  const server = await remoteDaemon(t, { args: ['--acp-override', path.join(root, 'test/fake-acp-agent.mjs')] });
  const chat = async () => { const r = await call(server, '/chat', { provider: 'claude' }); assert.equal(r.status, 201, JSON.stringify(r)); return r.conversation; };
  const first = await chat();
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const device = await passkeyDevice(browser, server, 'phone-wake');
  const session = await enrollDevice(server, device);
  const { page, context } = device;
  await page.setViewportSize({ width: 390, height: 844 });
  await context.addCookies([{ name: 'p9s', value: session.token, url: server.origin, httpOnly: true, secure: true, sameSite: 'Strict' }]);
  await context.addInitScript(() => {
    Object.defineProperty(navigator, 'onLine', { get: () => true, configurable: true }); if (navigator.serviceWorker) navigator.serviceWorker.register = async () => undefined;
    // A dead socket: while hang is on, a long poll's read never answers (an abort still ends it, as a real one does).
    window.__hang = false; window.__hung = 0;
    const real = window.fetch;
    window.fetch = (input, init) => {
      const url = new URL(String(input instanceof Request ? input.url : input), location.href);
      if (!window.__hang || url.pathname !== '/chat/events' || !Number(url.searchParams.get('wait'))) return real(input, init);
      window.__hung++;
      return new Promise((resolve, reject) => init?.signal?.addEventListener('abort', () => reject(init.signal.reason ?? new DOMException('aborted', 'AbortError'))));
    };
  });
  await page.goto(server.origin + '/phone/');
  await page.evaluate((csrf) => sessionStorage.setItem('p9-csrf', csrf), session.csrf);
  await page.reload();
  await page.waitForSelector(`#chatList [data-chat="${first}"]`);

  // The phone sleeps with a live read open: it is hung, and a chat made meanwhile does not reach the list.
  await page.evaluate(() => { window.__hang = true; });
  await until(() => page.evaluate(() => window.__hung > 0), 'a live read hung');
  const second = await chat();
  await page.waitForTimeout(3000);
  assert.equal(await page.locator(`#chatList [data-chat="${second}"]`).count(), 0, 'the hung read held the list back');

  // Back in the app (the socket works again): the list catches up well before any deadline.
  await page.evaluate(() => { window.__hang = false; document.dispatchEvent(new Event('visibilitychange')); });
  const woke = Date.now();
  await until(async () => await page.locator(`#chatList [data-chat="${second}"]`).count() === 1, 'the chat made while asleep listed after waking', 5000);
  console.log(`PASS listed ${Date.now() - woke} ms after waking`);
});

test('phone: a queued message whose send never answers goes on the next try', { timeout: 180000 }, async (t) => {
  const server = await remoteDaemon(t, { args: ['--acp-override', path.join(root, 'test/fake-acp-agent.mjs')] });
  const made = await call(server, '/chat', { provider: 'claude' }); assert.equal(made.status, 201, JSON.stringify(made));
  const id = made.conversation, text = 'queued while asleep ' + randomUUID().slice(0, 8);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const device = await passkeyDevice(browser, server, 'phone-drain');
  const session = await enrollDevice(server, device);
  const { page, context } = device;
  await page.setViewportSize({ width: 390, height: 844 });
  await context.addCookies([{ name: 'p9s', value: session.token, url: server.origin, httpOnly: true, secure: true, sameSite: 'Strict' }]);
  await context.addInitScript(() => {
    Object.defineProperty(navigator, 'onLine', { get: () => true, configurable: true }); if (navigator.serviceWorker) navigator.serviceWorker.register = async () => undefined;
    window.__hangPrompts = 1;
    const real = window.fetch;
    window.fetch = (input, init) => {
      const url = new URL(String(input instanceof Request ? input.url : input), location.href);
      const queuedSend = /\/prompt$/.test(url.pathname) && /"when":"queue"/.test(String(init?.body ?? ''));
      if (!queuedSend) return real(input, init);
      window.__prompts = (window.__prompts ?? 0) + 1;
      if (window.__prompts > window.__hangPrompts) return real(input, init);
      // The first send's socket is dead: no answer ever (an abort still ends it).
      return new Promise((resolve, reject) => init?.signal?.addEventListener('abort', () => reject(init.signal.reason ?? new DOMException('aborted', 'AbortError'))));
    };
  });
  await page.goto(server.origin + '/phone/');
  await page.evaluate(({ csrf, id, text }) => {
    sessionStorage.setItem('p9-csrf', csrf);
    localStorage.setItem('p9-queue:' + id, JSON.stringify([{ qid: crypto.randomUUID(), at: Date.now(), text }]));
    history.replaceState(null, '', '#chat=' + id);
  }, { csrf: session.csrf, id, text });
  await page.reload();
  await until(() => page.evaluate(() => (window.__prompts ?? 0) >= 1), 'the queue sent its message once (and that send hung)');
  // The hung send ends at its deadline and the queue tries again by itself: the daemon gets the message.
  await until(async () => JSON.stringify(await call(server, '/chat/events?after=0')).includes(text), 'the queued message reached P9 after the hung send', 60000);
  assert.ok(await page.evaluate(() => window.__prompts) >= 2, 'it went on a second try');
  await until(async () => await page.locator('#queued').isHidden(), 'the queue strip cleared');
});
