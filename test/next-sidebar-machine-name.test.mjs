// Sidebar chat cards show the machine's name instead of its symbol when 2+ machines are connected.
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { http, authenticated } from './helpers.mjs';
import { openDist } from './next-live-shared.mjs';
import { chatRoutes } from '../apps/desktop/chat-routes.mjs';
import { MACHINES_STORAGE_KEY } from '../apps/web/src/next/machines.mjs';
import { start as startAgentDaemon, agent as startAgent, call as daemonCall } from './delegate-helpers.mjs';

function socketTransport(instance) {
  const routes = chatRoutes(['claude', 'codex']);
  let closed = false;
  const fn = async (action, payload = {}) => {
    if (closed) return { status: 400, body: { error: 'closed' } };
    const { op, ...rest } = payload;
    const route = routes[action]?.(rest);
    if (!route) return { status: 400, body: { error: 'request-refused' } };
    const [method, urlPath, body] = route;
    try {
      const res = await http({
        socketPath: instance.credentials.socketPath,
        route: urlPath,
        method,
        headers: {
          ...authenticated(instance.credentials),
          ...(body === undefined ? {} : { 'content-type': 'application/json' }),
          ...(method !== 'GET' ? { 'x-p9-op': op ?? randomUUID() } : {}),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      let parsed;
      try { parsed = JSON.parse(res.text); } catch {}
      return { status: res.status, body: parsed ?? {} };
    } catch {
      return closed ? { status: 400, body: { error: 'closed' } } : { status: 503, body: { error: 'daemon-unavailable' } };
    }
  };
  fn.close = () => { closed = true; };
  return fn;
}

const LONG_MACHINE = 'very-long-workstation-hostname';

async function setupScenario(t, { remoteName = 'Workstation Rig', localName = 'Home Server' } = {}) {
  const dA = await startAgentDaemon(t);
  const dB = await startAgentDaemon(t);
  const tA = socketTransport(dA);
  const tB = socketTransport(dB);
  t.after(() => { tA.close(); tB.close(); });

  await tA('machine', { name: localName, kind: 'server' });
  await tB('machine', { name: remoteName, kind: 'desktop' });
  await daemonCall(dA, '/asks/setting', 'POST', { on: true });
  await daemonCall(dB, '/asks/setting', 'POST', { on: true });

  // Clean chat open behind screenshots (no MCP env in its transcript).
  const { body: { conversation: shown } } = await daemonCall(dA, '/chat', 'POST', { provider: 'claude' });
  await daemonCall(dA, `/chat/${shown}/prompt`, 'POST', { text: 'Summarize weekly build status.' });
  assert.equal((await tA('renameChat', { id: shown, title: 'Weekly build status' })).status, 200);

  // Remote chat with an open Ask (tests remote machine name + Asks badge + narrow sidebar truncation).
  const b1 = await startAgent(t, dB);
  assert.equal((await tB('renameChat', { id: b1.conversation, title: 'Release notes review' })).status, 200);
  await b1.tool('ask_user', { question: 'Publish the release notes?', options: ['Publish', 'Wait'], ifNoAnswer: 'wait' });

  // Archived remote chat (tests archived cards show the machine name too).
  const { body: { conversation: archId } } = await daemonCall(dB, '/chat', 'POST', { provider: 'claude' });
  await daemonCall(dB, `/chat/${archId}/prompt`, 'POST', { text: 'Old cleanup task.' });
  assert.equal((await tB('renameChat', { id: archId, title: 'Old cleanup task' })).status, 200);
  assert.equal((await tB('archiveChat', { id: archId, archived: true })).status, 200);

  // Local worker chat under the lead chat.
  const { body: { conversation: workerId } } = await daemonCall(dA, '/chat', 'POST', { provider: 'claude', parentId: shown });
  await daemonCall(dA, `/chat/${workerId}/prompt`, 'POST', { text: 'Check lint results.' });
  assert.equal((await tA('renameChat', { id: workerId, title: 'Lint worker' })).status, 200);

  return { dA, dB, tA, tB, shown, remoteAskChat: b1.conversation, archId, workerId };
}

test('/next sidebar: shows machine name instead of symbol when 2+ machines are connected, and stays readable at narrowest width', { timeout: 120000 }, async (t) => {
  const { tA, tB } = await setupScenario(t);
  const { server, browser } = await openDist(t);
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  try {
    const wire = async (page) => {
      await page.exposeFunction('__p9Primary', (action, payload) => tA(action, payload));
      await page.exposeFunction('__p9Peer', (address, action, payload) => {
        if (address === 'https://rig.tailnet.ts.net') return tB(action, payload);
        return { status: 503, body: { error: 'daemon-unavailable' } };
      });

      await page.addInitScript(() => {
        window.p9 = {
          version: '0.2.0',
          getSettings: async () => ({ zoom: 1, closeOnSend: false, focus: { chat: true, dev: true, bento: true }, pet: {}, name: '' }),
          setSettings: async (s) => s,
          server: async () => ({ host: null, connected: false, hosts: [], remotes: [], self: 'home-server', names: {} }),
          remotes: async () => ({ remotes: [], names: {} }),
          mission: async () => ({ status: 200, body: { queue: [] } }),
          chat: (action, payload) => window.__p9Primary(action, payload),
          machineChat: (address, action, payload) => window.__p9Peer(address, action, payload),
        };
      });
    };
    await wire(page);

    const url = `http://127.0.0.1:${server.address().port}/next/`;

    // 1. One machine only: nothing shown.
    await page.goto(url);
    await page.locator('[data-slot="sidebar-thread"]', { hasText: 'Weekly build status' }).waitFor({ timeout: 20000 });
    assert.equal(await page.locator('[data-slot="thread-machine"]').count(), 0, 'single machine shows no machine name');

    // 2. Two machines: local and remote names replace symbols on active, worker, and archived cards.
    await page.evaluate((key) => {
      localStorage.setItem(key, JSON.stringify([
        { id: 'rig', address: 'https://rig.tailnet.ts.net', name: 'Workstation Rig', kind: 'desktop', icon: 'monitor' },
      ]));
    }, MACHINES_STORAGE_KEY);
    await page.reload();

    const rowLocal = page.locator('[data-slot="sidebar-thread"]', { hasText: 'Weekly build status' });
    const rowWorker = page.locator('[data-slot="sidebar-thread"]', { hasText: 'Lint worker' });
    const rowRemote = page.locator('[data-slot="sidebar-thread"]', { hasText: 'Release notes review' });
    await rowLocal.waitFor({ timeout: 20000 });
    await rowWorker.waitFor({ timeout: 20000 });
    await rowRemote.waitFor({ timeout: 20000 });
    await rowRemote.locator('[data-slot="thread-asks"]').waitFor({ timeout: 15000 });

    // Select the clean chat before taking screenshots.
    await rowLocal.click();
    await page.locator('[data-slot="thread-title"]', { hasText: 'Weekly build status' }).first().waitFor();
    assert.equal(await page.getByText('P9_MCP_TOKEN').count(), 0, 'no MCP env on screen before shots');

    // Capture desktop normal-width dark & light screenshots.
    if (!process.env.GITHUB_ACTIONS) {
      for (const dark of [true, false]) {
        await page.evaluate((d) => document.documentElement.classList.toggle('dark', d), dark);
        await page.waitForTimeout(300);
        console.log(`P9_SHOT sidebar-machine-desktop-normal-${dark ? 'dark' : 'light'} ` + (await page.screenshot({ type: 'png' })).toString('base64'));
      }
      await page.evaluate(() => document.documentElement.classList.add('dark'));
    }

    // Read normal-width card state.
    const readRow = async (row) => {
      const m = row.locator('[data-slot="thread-machine"]');
      await m.waitFor({ timeout: 10000 });
      return {
        text: (await m.textContent())?.trim() ?? '',
        title: await m.locator('..').getAttribute('title'),
        svgs: await m.locator('svg').count(),
        cls: (await m.getAttribute('class')) ?? '',
      };
    };
    const normalLocal = await readRow(rowLocal);
    const normalWorker = await readRow(rowWorker);
    const normalRemote = await readRow(rowRemote);

    // Archived chat card also shows its machine name.
    await page.locator('[data-slot="sidebar-archived-group"] button').first().click();
    const rowArchived = page.locator('[data-slot="sidebar-archived-group"] [data-slot="sidebar-thread"]', { hasText: 'Old cleanup task' });
    await rowArchived.waitFor({ timeout: 10000 });
    const normalArchived = await readRow(rowArchived);

    // Settings > Your machines still keeps the symbol.
    await page.locator('[data-slot="sidebar-footer-settings"]').click();
    await page.getByRole('button', { name: 'Remote Connect' }).click();
    const machinesSection = page.locator('[data-slot="settings-machines"]');
    await machinesSection.waitFor({ timeout: 10000 });
    const settingsIconCount = await machinesSection.locator('[data-slot="machine-icon"]').count();
    await page.keyboard.press('Escape');

    // 3. Long machine name on the narrowest sidebar (200px) with an Asks count showing.
    await tB('machine', { name: LONG_MACHINE, kind: 'desktop' });
    await page.evaluate((key) => {
      localStorage.setItem('p9-next-sidebar-width', '200');
      localStorage.setItem(key, JSON.stringify([
        { id: 'rig', address: 'https://rig.tailnet.ts.net', name: 'Workstation Rig', kind: 'desktop', icon: 'monitor' },
      ]));
    }, MACHINES_STORAGE_KEY);
    await page.reload();

    const narrowRemote = page.locator('[data-slot="sidebar-thread"]', { hasText: 'Release notes review' });
    await narrowRemote.waitFor({ timeout: 20000 });
    await narrowRemote.locator('[data-slot="thread-asks"]').waitFor({ timeout: 15000 });
    await narrowRemote.locator('[data-slot="thread-machine"]').waitFor({ timeout: 10000 });
    await page.locator('[data-slot="sidebar-thread"]', { hasText: 'Weekly build status' }).click();

    if (!process.env.GITHUB_ACTIONS) {
      await page.evaluate(() => document.documentElement.classList.add('dark'));
      await page.waitForTimeout(300);
      console.log('P9_SHOT sidebar-machine-desktop-narrow-dark ' + (await page.screenshot({ type: 'png' })).toString('base64'));
    }

    const geom = await narrowRemote.evaluate((el) => {
      const card = el.querySelector('[data-slot="sidebar-thread-card"]');
      const machine = el.querySelector('[data-slot="thread-machine"]');
      const asks = el.querySelector('[data-slot="thread-asks"]');
      const updated = el.querySelector('[data-slot="thread-updated"]');
      const cr = card.getBoundingClientRect();
      const mr = machine.getBoundingClientRect();
      const ar = asks.getBoundingClientRect();
      const ur = updated.getBoundingClientRect();
      const cs = getComputedStyle(machine);
      return {
        machineTruncated: machine.scrollWidth > machine.clientWidth,
        machineEllipsis: cs.textOverflow === 'ellipsis' && cs.overflowX === 'hidden',
        machineTitle: machine.parentElement.getAttribute('title'),
        asksInside: ar.left >= cr.left && ar.right <= cr.right + 1 && ar.width > 0,
        updatedInside: ur.left >= cr.left && ur.right <= cr.right + 1 && ur.width > 0,
        noOverlapAsksMachine: ar.right <= mr.left + 1 || mr.right <= ar.left + 1,
        noOverlapMachineUpdated: mr.right <= ur.left + 1,
        asksNoWrap: asks.scrollWidth <= asks.clientWidth + 1,
        updatedNoWrap: updated.scrollWidth <= updated.clientWidth + 1,
      };
    });

    // 4. The phone's drawer at a usual and the narrowest width: without a mouse the ⋯ button always shows, beside the age.
    const phone = {};
    for (const [tag, width, height] of [['normal', 390, 844], ['narrow', 320, 667]]) {
      const touch = await browser.newPage({ viewport: { width, height }, hasTouch: true, isMobile: true });
      touch.on('pageerror', (e) => errors.push(e.message));
      await wire(touch);
      await touch.addInitScript(([key, list]) => { localStorage.setItem(key, list); },
        [MACHINES_STORAGE_KEY, JSON.stringify([{ id: 'rig', address: 'https://rig.tailnet.ts.net', name: LONG_MACHINE, kind: 'desktop', icon: 'monitor' }])]);
      await touch.goto(url);
      await touch.getByRole('button', { name: 'Open threads sidebar' }).click({ timeout: 20000 });
      const row = touch.locator('[data-slot="sidebar-thread"]', { hasText: 'Release notes review' });
      await row.locator('[data-slot="thread-asks"]').waitFor({ timeout: 15000 });
      await row.locator('[data-slot="thread-machine"]').waitFor({ timeout: 10000 });
      await touch.waitForTimeout(500);
      if (!process.env.GITHUB_ACTIONS) {
        for (const dark of [false, true]) {
          await touch.evaluate((d) => document.documentElement.classList.toggle('dark', d), dark);
          await touch.waitForTimeout(300);
          console.log(`P9_SHOT sidebar-machine-phone-${tag}-${dark ? 'dark' : 'light'} ` + (await touch.screenshot({ type: 'png' })).toString('base64'));
        }
      }
      phone[tag] = await row.evaluate((el) => {
        const box = (slot) => el.querySelector(`[data-slot="${slot}"]`).getBoundingClientRect();
        const more = el.querySelector('[data-slot="thread-more"]');
        const boxes = [box('thread-asks'), box('thread-machine'), box('thread-updated'), more.getBoundingClientRect(), box('sidebar-thread-card')];
        return { more: getComputedStyle(more).opacity, widths: boxes.map((r) => r.width), order: boxes.map((r) => [r.left, r.right]) };
      });
      await touch.close();
    }

    // Assert normal-width cards, archived card, Settings symbol, and narrow-sidebar geometry.
    for (const [label, got, expected] of [
      ['local', normalLocal, 'Home Server'],
      ['worker', normalWorker, 'Home Server'],
      ['remote', normalRemote, 'Workstation Rig'],
      ['archived', normalArchived, 'Workstation Rig'],
    ]) {
      assert.equal(got.text, expected, `${label} card shows machine name`);
      assert.ok(got.title.endsWith(` · ${expected}`), `${label} card hover shows the full machine name: ${got.title}`);
      assert.equal(got.svgs, 0, `${label} card has no symbol svg`);
      assert.doesNotMatch(got.cls, /\bborder\b|\brounded-full\b|text-(red|orange|green|teal|sky|violet|pink|amber)-/, `${label} machine name has no pill or colour`);
    }
    assert.ok(settingsIconCount >= 2, 'Settings > Your machines still draws symbols');
    assert.ok(geom.machineTitle.endsWith(` · ${LONG_MACHINE}`), 'narrow card hover keeps full long machine name');
    assert.ok(geom.machineEllipsis, 'machine name uses ellipsis overflow');
    assert.ok(geom.machineTruncated, 'long machine name truncates on 200px sidebar');
    assert.ok(geom.asksInside, 'Asks badge stays inside card on 200px sidebar');
    assert.ok(geom.updatedInside, 'age stays inside card on 200px sidebar');
    assert.ok(geom.noOverlapAsksMachine, 'Asks badge and machine name do not overlap');
    assert.ok(geom.noOverlapMachineUpdated, 'machine name and age do not overlap');
    assert.ok(geom.asksNoWrap && geom.updatedNoWrap, 'Asks badge and age do not clip or wrap');
    for (const [tag, got] of Object.entries(phone)) {
      const [asks, machine, updated, more, card] = got.order;
      assert.equal(got.more, '1', `${tag} phone: the ⋯ button shows without a mouse`);
      assert.ok(got.widths.every((w) => w > 0), `${tag} phone: every part has a width: ${got.widths}`);
      assert.ok(asks[1] <= machine[0] + 1 && machine[1] <= updated[0] + 1 && updated[1] <= more[0] + 1 && more[1] <= card[1] + 1,
        `${tag} phone: Asks, machine, age and ⋯ sit side by side inside the card: ${JSON.stringify(got.order)}`);
    }
    assert.deepEqual(errors, [], 'no page errors');
  } finally {
    await page.close();
  }
});

test('/next sidebar: never shows "This computer", a raw id, or a full .ts.net address', { timeout: 120000 }, async (t) => {
  const { tA, tB } = await setupScenario(t, { localName: 'Home Server', remoteName: 'studio-rig.tail1234.ts.net' });
  const { server, browser } = await openDist(t);
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  try {
    // Primary /machine returns 404 so catalog keeps default name "This computer"; server() still knows self='workbox'.
    let named = false, rigUp = true;
    await page.exposeFunction('__p9Primary', (action, payload) => (
      action === 'machine' && !named ? { status: 404, body: { error: 'not-found' } } : tA(action, payload)
    ));
    await page.exposeFunction('__p9Peer', (address, action, payload) => {
      if (rigUp && address === 'https://studio-rig.tail1234.ts.net') return tB(action, payload);
      return { status: 503, body: { error: 'daemon-unavailable' } };
    });

    await page.addInitScript(() => {
      window.p9 = {
        version: '0.2.0',
        getSettings: async () => ({ zoom: 1, closeOnSend: false, focus: { chat: true, dev: true, bento: true }, pet: {}, name: '' }),
        setSettings: async (s) => s,
        server: async () => ({ host: null, connected: false, hosts: [], remotes: [], self: 'workbox', names: {} }),
        remotes: async () => ({ remotes: [], names: {} }),
        mission: async () => ({ status: 200, body: { queue: [] } }),
        chat: (action, payload) => window.__p9Primary(action, payload),
        machineChat: (address, action, payload) => window.__p9Peer(address, action, payload),
      };
    });

    const url = `http://127.0.0.1:${server.address().port}/next/`;
    await page.goto(url);
    await page.evaluate((key) => {
      localStorage.setItem(key, JSON.stringify([
        { id: '550e8400-e29b-41d4-a716-446655440000', address: 'https://studio-rig.tail1234.ts.net', name: 'studio-rig.tail1234.ts.net', kind: 'desktop', icon: 'monitor' },
      ]));
    }, MACHINES_STORAGE_KEY);
    await page.reload();

    const rowLocal = page.locator('[data-slot="sidebar-thread"]', { hasText: 'Weekly build status' });
    const rowRemote = page.locator('[data-slot="sidebar-thread"]', { hasText: 'Release notes review' });
    await rowLocal.waitFor({ timeout: 20000 });
    await rowRemote.waitFor({ timeout: 20000 });

    const localText = (await rowLocal.locator('[data-slot="thread-machine"]').textContent())?.trim() ?? '';
    const remoteText = (await rowRemote.locator('[data-slot="thread-machine"]').textContent())?.trim() ?? '';
    assert.equal(localText, 'workbox', 'local card falls back to real hostname, never "This computer"');
    assert.equal(remoteText, 'studio-rig', 'remote card strips .ts.net suffix');
    assert.doesNotMatch(localText, /this computer|550e8400|\.ts\.net/i);
    assert.doesNotMatch(remoteText, /this computer|550e8400|\.ts\.net/i);

    // A name chosen for this computer in Settings wins over the one its daemon answers with ("Home Server"), also when the
    // only other machine is off as P9 starts.
    named = true;
    await page.addInitScript(() => { const server = window.p9.server; window.p9.server = async () => ({ ...await server(), names: { '': 'Desk' } }); });
    for (rigUp of [true, false]) {
      await page.reload();
      await rowLocal.waitFor({ timeout: 20000 });
      if (rigUp) await rowRemote.waitFor({ timeout: 20000 });
      await page.waitForFunction(() => document.body.textContent.includes('This computer (Desk)'), null, { timeout: 10000 });
      await page.waitForTimeout(1000); // the daemon's own name has arrived by now
      assert.equal(await rowLocal.locator('[data-slot="thread-machine"]').allTextContents().then((x) => x.join()), 'Desk', `the chosen name, other machine ${rigUp ? 'on' : 'off'}`);
    }
    assert.deepEqual(errors, [], 'no page errors');
  } finally {
    await page.close();
  }
});
