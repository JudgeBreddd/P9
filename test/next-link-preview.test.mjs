import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { chromium } from '@playwright/test';
import { remoteDaemon, passkeyDevice, enrollDevice, root } from './helpers.mjs';

async function setup(paths) {
  await mkdir(path.join(paths.workspace, 'hub'), { recursive: true });
  await writeFile(path.join(paths.workspace, 'hub', 'registry.json'), JSON.stringify({ scripts: [], apps: [], pages: [] }));
  await writeFile(path.join(paths.directory, 'settings.json'), JSON.stringify({ registry: 'hub/registry.json', hub: 'hub', server_host: 'test-server' }));
  return { args: ['--settings', path.join(paths.directory, 'settings.json'), '--acp-override', path.join(root, 'test/fake-acp-agent.mjs')] };
}

test('chat link previews fetch on hover and show escaped metadata', { timeout: 180000 }, async (t) => {
  const requests = [];
  const fixture = createServer((req, res) => {
    requests.push({ path: req.url, method: req.method, cookie: req.headers.cookie, authorization: req.headers.authorization });
    if (req.url === '/slow') return;
    if (req.url.startsWith('/loop/')) {
      res.writeHead(302, { Location: '/loop/' + (Number(req.url.split('/').at(-1)) + 1) }).end();
      return;
    }
    if (req.url === '/redirect') {
      res.writeHead(302, { Location: '/guide' }).end();
      return;
    }
    if (req.url === '/legacy' || req.url === '/legacy-meta') {
      const header = req.url === '/legacy';
      res.setHeader('Content-Type', header ? 'text/html; charset="windows-1252"' : 'text/html');
      res.end(Buffer.from((header ? '' : '<meta charset="windows-1252">') + '<title>Café au lait</title>', 'latin1'));
      return;
    }
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    if (req.url === '/large') {
      res.end(' '.repeat(64 * 1024) + '<title>Beyond the cap</title>');
      return;
    }
    if (req.url === '/nested') {
      res.end('<title>Nested</title>' + '<div>'.repeat(13_000));
      return;
    }
    res.end('<!doctype html><title>Garden &amp; Field &lt;strong&gt;</title><p>Page body</p>');
  }).listen(0, '127.0.0.1');
  await once(fixture, 'listening');
  t.after(() => { fixture.closeAllConnections(); fixture.close(); });
  const url = 'http://127.0.0.1:' + fixture.address().port + '/guide';
  const server = await remoteDaemon(t, { setup });
  const route = '/chat/link-preview';
  assert.equal((await server.remote(route, { method: 'POST', body: { url } })).status, 401);
  assert.equal((await server.desk(route, 'POST', { url: 'file:///guide' })).status, 400);
  assert.equal((await server.desk(route, 'POST', { url: url.replace('://', '://user:pass@') })).status, 400);
  const id = (await server.desk('/chat', 'POST', { provider: 'claude', title: 'Garden guide' })).body.conversation;
  assert.equal((await server.desk('/chat/' + id + '/prompt', 'POST', { text: '[Garden guide](' + url + ')' })).status, 202);

  const browser = await chromium.launch();
  t.after(() => browser.close());
  const device = await passkeyDevice(browser, server, 'link-preview-test');
  const session = await enrollDevice(server, device);
  await device.context.addCookies([{ name: 'p9s', value: session.token, url: server.origin, httpOnly: true, secure: true, sameSite: 'Strict' }]);
  await device.context.addInitScript(() => { Object.defineProperty(navigator, 'onLine', { get: () => true, configurable: true }); });
  await device.context.addInitScript(() => Object.defineProperty(Notification, 'permission', { get: () => 'default', configurable: true }));
  const { page } = device;
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(server.origin + '/next/');
  await page.evaluate((csrf) => sessionStorage.setItem('p9-csrf', csrf), session.csrf);
  await page.reload();
  await page.locator('[data-slot="sidebar-thread-card"]', { hasText: 'Garden guide' }).first().click({ timeout: 30000 });
  const link = page.locator('[data-msg] a[href="' + url + '"]').first();
  await link.waitFor({ timeout: 30000 });
  assert.deepEqual(requests, [], 'rendering links does not fetch them');

  const card = page.locator('[data-slot="link-preview"]');
  await link.hover();
  await page.mouse.move(1, 1);
  await page.waitForTimeout(650);
  assert.deepEqual(requests, [], 'passing over a link does not fetch it');

  for (const dark of [false, true]) {
    await page.evaluate(dark => document.documentElement.classList.toggle('dark', dark), dark);
    await page.waitForTimeout(500);
    await link.hover();
    const before = await link.boundingBox();
    await card.filter({ hasText: 'Garden & Field <strong>' }).waitFor({ timeout: 8000 });
    assert.deepEqual(await link.boundingBox(), before, 'the card does not move the message');
    assert.ok((await card.innerText()).includes('127.0.0.1'));
    assert.equal(await card.locator('strong').count(), 0);
    if (!process.env.GITHUB_ACTIONS) {
      const box = await card.boundingBox();
      const x = Math.floor(Math.min(box.x, before.x) - 8);
      const y = Math.floor(Math.min(box.y, before.y) - 8);
      const width = Math.ceil(Math.max(box.x + box.width, before.x + before.width + 115) + 8 - x);
      const height = Math.ceil(Math.max(box.y + box.height, before.y + before.height) + 8 - y);
      const image = await page.screenshot({ clip: { x, y, width, height } });
      console.log('P9_SHOT link-preview-' + (dark ? 'dark' : 'light') + ' ' + image.toString('base64'));
    }
    await page.mouse.move(1, 1);
    await card.waitFor({ state: 'hidden' });
  }
  // A toast up elsewhere (the offer of alerts, which stays until it is answered) does not stop the card.
  const waits = (await server.desk('/chat', 'POST', { provider: 'claude', title: 'Waits' })).body.conversation;
  assert.equal((await server.desk('/chat/' + waits + '/prompt', 'POST', { text: 'permission' })).status, 202);
  const toast = page.locator('[data-slot="toast"]').filter({ hasText: 'Get an alert when a chat needs you?' });
  await toast.waitFor({ timeout: 30000 });
  await link.hover();
  await card.waitFor({ timeout: 8000 });
  assert.equal(await toast.count(), 1, 'the toast is still up');
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT link-preview-toast ' + (await page.screenshot()).toString('base64'));
  await page.mouse.move(1, 1);
  await card.waitFor({ state: 'hidden' });
  await toast.hover(); // its close button is there for a pointer on it
  await toast.getByRole('button', { name: 'Close toast' }).click();
  await toast.waitFor({ state: 'detached' });
  await page.setViewportSize({ width: 390, height: 844 });
  await link.hover({ timeout: 8000 });
  await card.waitFor({ timeout: 8000 });
  const narrow = await card.boundingBox();
  assert.ok(narrow.x >= 0 && narrow.x + narrow.width <= 390, 'the card fits a narrow chat');
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT link-preview-narrow ' + (await card.screenshot()).toString('base64'));
  await page.mouse.move(1, 1);
  await card.waitFor({ state: 'hidden' });

  assert.deepEqual(requests, [{ path: '/guide', method: 'GET', cookie: undefined, authorization: undefined }]);
  assert.deepEqual((await server.desk(route, 'POST', { url: url + '#details' })).body, { title: 'Garden & Field <strong>', site: '127.0.0.1' });
  assert.equal(requests.length, 1, 'the daemon caches the normalized URL');

  const preview = (pathname) => server.desk(route, 'POST', { url: new URL(pathname, url).href });
  assert.deepEqual((await preview('/redirect')).body, { title: 'Garden & Field <strong>', site: '127.0.0.1' });
  assert.equal((await preview('/loop/0')).status, 204);
  assert.deepEqual(requests.filter(req => req.path.startsWith('/loop/')).map(req => req.path),
    ['/loop/0', '/loop/1', '/loop/2', '/loop/3']);
  assert.equal((await preview('/large')).status, 204);
  for (const pathname of ['/legacy', '/legacy-meta']) {
    assert.deepEqual((await preview(pathname)).body, { title: 'Café au lait', site: '127.0.0.1' });
  }
  const nested = Date.now();
  assert.deepEqual((await preview('/nested')).body, { title: 'Nested', site: '127.0.0.1' });
  assert.ok(Date.now() - nested < 400, 'a deeply nested page is read quickly');
  const start = Date.now();
  assert.equal((await preview('/slow')).status, 204);
  assert.ok(Date.now() - start < 5000, 'a stalled origin cannot hold the preview request open');
});
