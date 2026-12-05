// The phone's composer with the keyboard up: the visible area is short (about 360 px on a phone with the keyboard and the
// browser's bars), and five or six lines of text must not push the box and its Send button under the keyboard.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { chromium } from '@playwright/test';
import { remoteDaemon, passkeyDevice, enrollDevice, http, authenticated, root } from './helpers.mjs';

const call = (server, route, body) => http({ socketPath: server.credentials.socketPath, route, method: body === undefined ? 'GET' : 'POST',
  headers: { ...authenticated(server.credentials), ...(body === undefined ? {} : { 'content-type': 'application/json', 'x-p9-op': randomUUID() }) },
  body: body === undefined ? undefined : JSON.stringify(body) }).then((r) => ({ status: r.status, ...JSON.parse(r.text) }));

test('phone: six lines in the composer with the keyboard up keep the box and Send on screen', { timeout: 180000 }, async (t) => {
  const server = await remoteDaemon(t, { args: ['--acp-override', path.join(root, 'test/fake-acp-agent.mjs')] });
  const made = await call(server, '/chat', { provider: 'claude' }); assert.equal(made.status, 201, JSON.stringify(made));
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const device = await passkeyDevice(browser, server, 'phone-composer-fit');
  const session = await enrollDevice(server, device);
  const { page, context } = device;
  await page.setViewportSize({ width: 390, height: 844 });
  await context.addCookies([{ name: 'p9s', value: session.token, url: server.origin, httpOnly: true, secure: true, sameSite: 'Strict' }]);
  await context.addInitScript(() => { Object.defineProperty(navigator, 'onLine', { get: () => true, configurable: true }); if (navigator.serviceWorker) navigator.serviceWorker.register = async () => undefined; });
  await page.goto(server.origin + '/phone/');
  await page.evaluate(({ csrf, id }) => { sessionStorage.setItem('p9-csrf', csrf); history.replaceState(null, '', '#chat=' + id); }, { csrf: session.csrf, id: made.conversation });
  await page.reload();
  await page.waitForSelector('#composerSlot:not([hidden]) #prompt');
  // The keyboard opens: the visible area is 360 px (visualViewport follows the window here, as fit() reads it).
  await page.setViewportSize({ width: 390, height: 360 });
  await page.focus('#prompt');
  const seen = [];
  for (let lines = 1; lines <= 7; lines++) {
    await page.fill('#prompt', Array.from({ length: lines }, (_, i) => 'line ' + (i + 1)).join('\n'));
    seen.push(await page.evaluate(() => {
      const box = document.querySelector('#box').getBoundingClientRect(), send = document.querySelector('#send').getBoundingClientRect(), app = document.querySelector('#app').getBoundingClientRect();
      const hit = document.elementFromPoint(send.left + send.width / 2, send.top + send.height / 2);
      return { box: Math.round(box.bottom), send: Math.round(send.bottom), app: Math.round(app.bottom), tappable: !!hit?.closest('#send') };
    }));
    const now = seen.at(-1);
    if (lines === 5 && !process.env.GITHUB_ACTIONS) console.log('P9_SHOT phone-composer-5-lines ' + (await page.screenshot()).toString('base64'));
    assert.ok(now.box <= now.app && now.send <= now.app && now.tappable, `${lines} lines: the box and Send are on screen: ${JSON.stringify(seen)}`);
  }
  console.log('PASS fit ' + JSON.stringify(seen));
});

// iOS scrolls the page to show the box when the keyboard opens; taps then hit where the buttons were before that scroll (Send
// and Comment did nothing until a key was typed). A test browser has no keyboard: visualViewport is a stand-in that moves the
// way iOS's does, and scrollTo moves it back the way iOS's does.
test('phone: the page iOS scrolls for the keyboard goes back to the top, and a pinch zoom is left alone', { timeout: 180000 }, async (t) => {
  const server = await remoteDaemon(t, { args: ['--acp-override', path.join(root, 'test/fake-acp-agent.mjs')] });
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const device = await passkeyDevice(browser, server, 'phone-keyboard-scroll');
  const session = await enrollDevice(server, device);
  const { page, context } = device;
  await page.setViewportSize({ width: 390, height: 844 });
  await context.addCookies([{ name: 'p9s', value: session.token, url: server.origin, httpOnly: true, secure: true, sameSite: 'Strict' }]);
  await context.addInitScript(() => {
    if (navigator.serviceWorker) navigator.serviceWorker.register = async () => undefined;
    const vv = Object.assign(new EventTarget(), { offsetLeft: 0, offsetTop: 0, pageTop: 0, width: 390, height: 844, scale: 1 });
    Object.defineProperty(window, 'visualViewport', { configurable: true, value: vv });
    window.__scrolls = [];
    window.scrollTo = (x, y) => { window.__scrolls.push([x, y]); vv.offsetTop = y; vv.dispatchEvent(new Event('scroll')); };
  });
  await page.goto(server.origin + '/phone/');
  await page.evaluate((csrf) => sessionStorage.setItem('p9-csrf', csrf), session.csrf);
  await page.reload();
  await page.waitForFunction(() => document.documentElement.style.getPropertyValue('--vvh'));
  const keyboard = (scale) => page.evaluate((scale) => {
    window.__scrolls = []; const vv = window.visualViewport;
    Object.assign(vv, { height: 400, offsetTop: 300, scale }); vv.dispatchEvent(new Event('resize'));
    return { scrolls: window.__scrolls, top: document.documentElement.style.getPropertyValue('--vvtop'), offset: vv.offsetTop };
  }, scale);
  const up = await keyboard(1);
  assert.deepEqual(up.scrolls, [[0, 0]], JSON.stringify(up));
  assert.equal(up.offset, 0, 'the page is back at the top');
  assert.equal(up.top, '0px', 'the column is not offset');
  const zoomed = await keyboard(2);
  assert.deepEqual(zoomed.scrolls, [], 'a pinch zoom is not undone: ' + JSON.stringify(zoomed));
  assert.equal(zoomed.top, '300px');
});
