// A worker on a linked machine in the window: under the chat that started it, with its machine's symbol; and Settings >
// Your machines, where the owner says what the other machine's agents may do here. Two real daemons that are linked.
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { startPeer, linkPeers } from './link-peers.mjs';
import { agent } from './delegate-helpers.mjs';
import { openDist } from './next-live-shared.mjs';
import { chatRoutes } from '../apps/desktop/chat-routes.mjs';

// The window's bridge to one daemon, as main.mjs's is.
const bridgeTo = (peer) => {
  const routes = chatRoutes(['claude', 'codex']);
  return async (action, { op, ...rest } = {}) => {
    const route = routes[action]?.(rest);
    if (!route) return { status: 400, body: { error: 'request-refused' } };
    try { const { status, body } = await peer.desk(route[1], route[0], route[2], route[0] === 'GET' ? {} : { 'x-p9-op': op ?? randomUUID() }); return { status, body: body ?? {} }; }
    catch { return { status: 503, body: { error: 'daemon-unavailable' } }; }
  };
};

test('/next: a linked machine\'s worker sits under its parent with that machine\'s symbol, and Settings changes what the link allows', { timeout: 180000 }, async (t) => {
  const [a, b] = await Promise.all([startPeer(t, 'alpha', null, { agents: true }), startPeer(t, 'bravo', null, { agents: true })]);
  for (const [peer, name, kind] of [[a, 'Home Server', 'server'], [b, 'Workshop PC', 'desktop']]) {
    assert.equal((await peer.desk('/file-protection', 'POST', { on: false })).status, 200);
    assert.equal((await peer.desk('/machine', 'POST', { name, kind })).status, 200);
  }
  assert.equal((await linkPeers(a, b)).status, 200);
  const callA = bridgeTo(a), callB = bridgeTo(b);
  const p = await agent(t, a);
  await callA('renameChat', { id: p.conversation, title: 'Release checks' });
  const near = await p.tool('open_chat', { text: 'hi', title: 'Lint worker' });
  const { server, browser } = await openDist(t);
  const errors = [];
  const open = async (options) => {
    const page = await browser.newPage(options);
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('dialog', (d) => void d.accept());
    await page.exposeFunction('__p9A', callA);
    await page.exposeFunction('__p9B', callB);
    await page.addInitScript(() => {
      window.p9 = {
        version: '0.2.0',
        getSettings: async () => ({ zoom: 1, closeOnSend: false, focus: { chat: true, dev: true, bento: true }, pet: {}, name: '' }),
        setSettings: async (s) => s,
        server: async () => ({ host: null, connected: false, hosts: [], remotes: [], self: 'home-server', names: {} }),
        remotes: async () => ({ remotes: [], names: {} }),
        mission: async () => ({ status: 200, body: { queue: [] } }),
        chat: (action, payload) => window.__p9A(action, payload),
        machineChat: (_address, action, payload) => window.__p9B(action, payload),
      };
    });
    await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
    return page;
  };
  const shots = async (page, name) => {
    if (process.env.GITHUB_ACTIONS) return;
    for (const dark of [false, true]) {
      await page.evaluate((d) => document.documentElement.classList.toggle('dark', d), dark);
      await page.waitForTimeout(300);
      console.log(`P9_SHOT ${name}-${dark ? 'dark' : 'light'} ` + (await page.screenshot({ type: 'png' })).toString('base64'));
    }
  };
  const row = (page, text) => page.locator('[data-slot="sidebar-thread"]', { hasText: text });
  const settings = async (page) => {
    await page.locator('[data-slot="sidebar-footer-settings"]').click();
    await page.getByRole('button', { name: 'Remote Connect' }).click();
    const levels = page.locator('[data-slot="link-levels"]');
    await levels.waitFor({ timeout: 20000 });
    await levels.scrollIntoViewIfNeeded();
    return levels;
  };

  const page = await open({ viewport: { width: 1440, height: 900 } });
  await row(page, 'Release checks').waitFor({ timeout: 20000 });
  // Started while the window is open: it comes in under its parent without a reload.
  const far = await p.tool('open_chat', { machine: 'Workshop PC', text: 'hi', title: 'Build on Windows' });
  assert.ok(far.chat && near.chat, JSON.stringify([far, near]));
  const nested = async (page) => {
    const child = row(page, 'Build on Windows');
    await child.locator('[data-slot="machine-icon"]').waitFor({ timeout: 30000 });
    assert.equal(await child.getAttribute('data-depth'), '1');
    assert.equal(await child.locator('[data-slot="machine-icon"]').getAttribute('aria-label'), 'On Workshop PC');
    assert.equal(await child.locator('[data-slot="thread-machine"]').textContent(), 'Workshop PC');
    assert.equal(await row(page, 'Lint worker').locator('[data-slot="machine-icon"]').count(), 0, 'a worker on this machine has none');
    const titles = await page.locator('[data-slot="sidebar-thread"] [data-slot="thread-title"]').allTextContents();
    assert.deepEqual([...titles].sort(), ['Build on Windows', 'Lint worker', 'Release checks']);
    assert.equal(titles[0], 'Release checks', 'the parent is first, its workers under it');
  };
  await nested(page);
  await row(page, 'Lint worker').click();
  await shots(page, 'far-worker-desktop');
  await page.reload();
  await nested(page);

  const levels = await settings(page);
  const pick = levels.getByRole('button', { name: 'What agents on Workshop PC may do here' });
  assert.equal(await pick.getAttribute('data-value'), 'tasks');
  await shots(page, 'link-level-desktop');
  const levelNow = async () => (await a.desk('/machines/links')).body.links[0].level;
  for (const [name, value] of [['Read only', 'read'], ['Full', 'full'], ['Delegated tasks', 'tasks']]) {
    await pick.click();
    await page.getByRole('menuitemradio', { name }).click();
    await page.locator(`[data-slot="link-levels"] button[data-value="${value}"]`).waitFor({ timeout: 10000 });
    assert.equal(await levelNow(), value);
  }
  assert.equal((await b.desk('/machines/links')).body.links[0].level, 'tasks', 'the other way round is set there');
  await page.close();

  const phone = await open({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  await phone.getByRole('button', { name: 'Open threads sidebar' }).click({ timeout: 20000 });
  await nested(phone);
  await phone.waitForTimeout(500);
  await shots(phone, 'far-worker-phone');
  const small = await settings(phone);
  const box = await small.boundingBox();
  assert.ok(box.x >= 0 && box.x + box.width <= 390, 'the level rows fit a phone: ' + JSON.stringify(box));
  await shots(phone, 'link-level-phone');
  await phone.close();
  assert.deepEqual(errors, []);
});
