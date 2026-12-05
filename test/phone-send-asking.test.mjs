// Send while the agent asks: the phone used to keep the message in its own queue until it read the question as answered.
// The daemon takes such a message and declines the question with it, so the message must reach it; and a question the
// phone still read as open after its turn failed held every message in that chat for good.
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
const eventsOf = async (server, id) => (await call(server, '/chat/events?after=0')).events.filter((e) => e.conversation === id);

// A chat whose turn asks (prompt), opened on a phone; queue: messages already in the phone's queue for it.
async function phoneOn(t, prompt, ends, queue = []) {
  const server = await remoteDaemon(t, { args: ['--acp-override', path.join(root, 'test/fake-acp-agent.mjs')] });
  const made = await call(server, '/chat', { provider: 'claude' }); assert.equal(made.status, 201, JSON.stringify(made));
  const id = made.conversation;
  assert.equal((await call(server, '/chat/' + id + '/prompt', { text: prompt })).status, 202);
  await until(async () => (await eventsOf(server, id)).some((e) => e.type === 'approval'), 'the agent asked');
  if (ends) await until(async () => (await eventsOf(server, id)).some((e) => e.type === ends), 'the turn ended with ' + ends);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const device = await passkeyDevice(browser, server, 'phone-asking');
  const session = await enrollDevice(server, device);
  const { page, context } = device;
  await page.setViewportSize({ width: 390, height: 844 });
  await context.addCookies([{ name: 'p9s', value: session.token, url: server.origin, httpOnly: true, secure: true, sameSite: 'Strict' }]);
  await context.addInitScript(() => { Object.defineProperty(navigator, 'onLine', { get: () => true, configurable: true }); if (navigator.serviceWorker) navigator.serviceWorker.register = async () => undefined; });
  await page.goto(server.origin + '/phone/');
  await page.evaluate(({ csrf, id, queue }) => {
    sessionStorage.setItem('p9-csrf', csrf);
    if (queue.length) localStorage.setItem('p9-queue:' + id, JSON.stringify(queue.map((text) => ({ qid: crypto.randomUUID(), at: Date.now(), text }))));
    history.replaceState(null, '', '#chat=' + id);
  }, { csrf: session.csrf, id, queue });
  await page.reload();
  return { server, id, page };
}
const reached = (server, id, text) => async () => (await eventsOf(server, id)).some((e) => e.type === 'user' && String(e.data?.text).includes(text));

test('phone: Send while the agent asks for approval reaches P9 and declines the ask', { timeout: 180000 }, async (t) => {
  const { server, id, page } = await phoneOn(t, 'permission');
  const text = 'do it another way ' + randomUUID().slice(0, 8);
  await page.fill('#prompt', text);
  await page.click('#composer button[type="submit"]');
  await until(reached(server, id, text), 'the message reached P9 while the approval was open', 10000);
  assert.ok((await eventsOf(server, id)).some((e) => e.type === 'answered'), 'the open approval was declined by it');
  await until(async () => await page.locator('#queued').isHidden(), 'nothing stays queued on the phone');
});

test('phone: a queued message goes after a turn that failed with its approval open', { timeout: 180000 }, async (t) => {
  const text = 'after the failure ' + randomUUID().slice(0, 8);
  const { server, id } = await phoneOn(t, 'permission fail', 'error', [text]);
  await until(reached(server, id, text), 'the queued message reached P9 after the failed turn', 15000);
});
