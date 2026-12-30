// Shared by next-phone.test.mjs, next-phone-2.test.mjs and next-phone-3.test.mjs: the daemon's setup, a signed-in phone and
// its page, and the pictures. A helper, not a test file.
import assert from 'node:assert/strict';
import path from 'node:path';
import { mkdir, writeFile } from 'node:fs/promises';
import { chromium } from '@playwright/test';
import { remoteDaemon, passkeyDevice, enrollDevice, root } from './helpers.mjs';

export async function setup(paths) {
  await mkdir(path.join(paths.workspace, 'hub'), { recursive: true });
  await writeFile(path.join(paths.workspace, 'hub', 'registry.json'), JSON.stringify({ scripts: [], apps: [], pages: [] }));
  await writeFile(path.join(paths.directory, 'settings.json'), JSON.stringify({ registry: 'hub/registry.json', hub: 'hub', server_host: 'test-server' }));
  return { args: ['--settings', path.join(paths.directory, 'settings.json'), '--acp-override', path.join(root, 'test/fake-acp-agent.mjs')] };
}

// CI keeps no picture, so it takes none. It still waits, as steps after a picture lean on that.
export const shot = async (page, name) => { await page.waitForTimeout(300); if (process.env.GITHUB_ACTIONS) return; const png = await page.screenshot({ type: 'png' }); console.log('P9_SHOT ' + name + ' ' + png.toString('base64')); };

// Light, then back to dark for the plain name.
export const both = async (page, name) => {
  await page.evaluate(() => document.documentElement.classList.remove('dark')); await shot(page, name + '-light');
  await page.evaluate(() => document.documentElement.classList.add('dark')); await shot(page, name);
};

// A phone browser signed in as an enrolled device (its passkey, the session cookie), told it is online: the dev space
// has no network, so Chromium reports navigator.onLine false.
export async function signedIn(t, server, name, contextOptions) {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const device = await passkeyDevice(browser, server, name + '-' + Math.random().toString(36).slice(2, 7), contextOptions);
  const session = await enrollDevice(server, device);
  await device.context.addCookies([{ name: 'p9s', value: session.token, url: server.origin, httpOnly: true, secure: true, sameSite: 'Strict' }]);
  await device.context.addInitScript(() => { Object.defineProperty(navigator, 'onLine', { get: () => true, configurable: true }); });
  return { browser, device, session };
}

// A signed-in phone's /next on the daemon at 390 px.
export async function phonePage(t, server, name, contextOptions) {
  const { session, device } = await signedIn(t, server, name, contextOptions);
  const { page } = device, errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(server.origin + '/next/');
  await page.evaluate((csrf) => sessionStorage.setItem('p9-csrf', csrf), session.csrf);
  await page.reload();
  return { page, errors, session };
}

// A phone with a chat that has replied: the drawer's ready, and what the screens look like (P9_SHOT lines).
export async function phoneWithChat(t, name, contextOptions) {
  const server = await remoteDaemon(t, { setup });
  const created = await server.desk('/chat', 'POST', { provider: 'claude' });
  assert.equal((await server.desk('/chat/' + created.body.conversation + '/prompt', 'POST', { text: 'hello from the desk' })).status, 202);
  const { page, errors, session } = await phonePage(t, server, name, contextOptions);
  await page.getByText('echo:hello from the desk', { exact: true }).waitFor({ timeout: 30000 });
  return { server, page, errors, session, chat: created.body.conversation };
}

// From now on the server has another build of the page: only what a page left open looks at to tell is stood in for.
export const otherBuild = (page) => page.route((url) => url.pathname === '/next/', (r) => (r.request().isNavigationRequest() ? r.continue()
  : r.fulfill({ contentType: 'text/html', body: '<script type="module" src="/_astro/another-build.js"></script>' })));

// Closes every notice, by its slot: Close is hidden from a role lookup until the stack is opened.
export const closeNotices = async (page) => { const up = page.locator('[data-slot="toast-content"]'); for (const end = Date.now() + 15000; await up.count();) { if (Date.now() > end) assert.fail('still up: ' + (await up.allInnerTexts()).join(' | ')); await page.locator('[data-slot="toast-close"]').evaluateAll((l) => l[0]?.click()); await page.waitForTimeout(600); } };

export const bothThemes = async (page, name) => { for (const theme of ['light', 'dark']) {
  await page.evaluate((dark) => document.documentElement.classList.toggle('dark', dark), theme === 'dark');
  await shot(page, name + '-' + theme);
} };
