// The Chats screen's Refresh reads the list again now. A live read that never answers (a socket the phone's sleep killed)
// left the list as it was until that read's deadline; Refresh does not wait for it.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { chromium } from '@playwright/test';
import { remoteDaemon, passkeyDevice, enrollDevice, http, authenticated, root } from './helpers.mjs';

const call = (server, route, body) => http({ socketPath: server.credentials.socketPath, route, method: body === undefined ? 'GET' : 'POST',
  headers: { ...authenticated(server.credentials), ...(body === undefined ? {} : { 'content-type': 'application/json', 'x-p9-op': randomUUID() }) },
  body: body === undefined ? undefined : JSON.stringify(body) }).then((r) => ({ status: r.status, ...JSON.parse(r.text) }));

test('phone: Refresh on Chats shows a chat made while the live read hangs', { timeout: 180000 }, async (t) => {
  const server = await remoteDaemon(t, { args: ['--acp-override', path.join(root, 'test/fake-acp-agent.mjs')] });
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const device = await passkeyDevice(browser, server, 'phone-refresh');
  const session = await enrollDevice(server, device);
  const { page, context } = device;
  await page.setViewportSize({ width: 390, height: 844 });
  await context.addCookies([{ name: 'p9s', value: session.token, url: server.origin, httpOnly: true, secure: true, sameSite: 'Strict' }]);
  await context.addInitScript(() => {
    Object.defineProperty(navigator, 'onLine', { get: () => true, configurable: true }); if (navigator.serviceWorker) navigator.serviceWorker.register = async () => undefined;
    // Once hung, every live read (the long poll, wait > 0) never answers, as on a dead socket; it still ends on its signal.
    const real = window.fetch; window.__hang = false;
    window.fetch = (input, init) => window.__hang && /[?&]wait=[1-9]/.test(String(input))
      ? new Promise((_, reject) => init?.signal?.addEventListener('abort', () => reject(init.signal.reason), { once: true })) : real(input, init);
  });
  await page.goto(server.origin + '/phone/');
  await page.evaluate((csrf) => sessionStorage.setItem('p9-csrf', csrf), session.csrf);
  await page.reload();
  await page.waitForSelector('#refreshChats');
  await page.evaluate(() => { window.__hang = true; });
  await page.waitForTimeout(9000); // the read in flight when the hang began has answered; the next one hangs
  const made = await call(server, '/chat', { provider: 'claude', title: 'made meanwhile' }); assert.equal(made.status, 201, JSON.stringify(made));
  await page.waitForTimeout(2000);
  assert.equal(await page.locator(`#chatList [data-chat="${made.conversation}"]`).count(), 0, 'the hung live read did not list it');
  await page.click('#refreshChats');
  await page.waitForSelector(`#chatList [data-chat="${made.conversation}"]`, { timeout: 10000 });
});
