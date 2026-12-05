// A send with no answer (the phone slept on its way) is its own card over the box, and any tap on Send sends that one
// first. With other words in the box, that tap used to say nothing: the earlier message had often arrived already, so
// nothing new showed and the words stayed, and Send looked dead.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { chromium } from '@playwright/test';
import { remoteDaemon, passkeyDevice, enrollDevice, http, authenticated, root } from './helpers.mjs';

const call = (server, route, body) => http({ socketPath: server.credentials.socketPath, route, method: body === undefined ? 'GET' : 'POST',
  headers: { ...authenticated(server.credentials), ...(body === undefined ? {} : { 'content-type': 'application/json', 'x-p9-op': randomUUID() }) },
  body: body === undefined ? undefined : JSON.stringify(body) }).then((r) => ({ status: r.status, ...JSON.parse(r.text) }));

test('phone: a tap that sends the earlier message with no answer says so, and the box keeps its words', { timeout: 180000 }, async (t) => {
  const server = await remoteDaemon(t, { args: ['--acp-override', path.join(root, 'test/fake-acp-agent.mjs')] });
  const made = await call(server, '/chat', { provider: 'claude' }); assert.equal(made.status, 201, JSON.stringify(made));
  const id = made.conversation, earlier = 'earlier ' + randomUUID().slice(0, 8);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const device = await passkeyDevice(browser, server, 'phone-again');
  const session = await enrollDevice(server, device);
  const { page, context } = device;
  await page.setViewportSize({ width: 390, height: 844 });
  await context.addCookies([{ name: 'p9s', value: session.token, url: server.origin, httpOnly: true, secure: true, sameSite: 'Strict' }]);
  await context.addInitScript(() => { Object.defineProperty(navigator, 'onLine', { get: () => true, configurable: true }); if (navigator.serviceWorker) navigator.serviceWorker.register = async () => undefined; });
  await page.goto(server.origin + '/phone/');
  await page.evaluate(({ csrf, id, earlier }) => {
    sessionStorage.setItem('p9-csrf', csrf);
    localStorage.setItem('p9-sending:' + id, JSON.stringify({ op: crypto.randomUUID(), body: { text: earlier }, typed: earlier, files: [], pids: {}, picked: [] }));
    history.replaceState(null, '', '#chat=' + id);
  }, { csrf: session.csrf, id, earlier });
  await page.reload();
  await page.waitForSelector('#sending:not([hidden])');
  await page.fill('#prompt', 'the new words');
  await page.click('#composer button[type="submit"]');
  await page.waitForSelector('#sending', { state: 'hidden', timeout: 15000 });
  await page.waitForSelector('#composerNote:not([hidden])', { timeout: 5000 });
  assert.match(await page.textContent('#composerNote'), /earlier message/, 'the tap said what it sent');
  assert.equal(await page.inputValue('#prompt'), 'the new words', 'the box keeps its words');
});
