// Pair-once client flow (desktop peer proxy, phone silent cross-origin pass redemption, and Settings > Your machines
// 6-digit link approval + Devices "via <machine>" UI) tested against two real P9 daemons.
import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { chmod, mkdtemp, writeFile } from 'node:fs/promises';
import { chromium } from '@playwright/test';
import { createPeerChat, isPeerActionAllowed, isPeerRequestAllowed, sendChat } from '../apps/desktop/peer-chat.mjs';
import { chatRoutes } from '../apps/desktop/chat-routes.mjs';
import { createMachineCatalog } from '../apps/web/src/next/machines.mjs';
import { addLinkedPeers, createPhonePeerTransport, syncLinkedPeers } from '../apps/web/src/next/peer-auth.mjs';
import { daemon, http, authenticated, passkeyDevice, enrollDevice } from './helpers.mjs';
import { openDist } from './next-live-shared.mjs';

test('linked machine probes recover through the desktop and phone peer transports', async () => {
  const address = 'https://peer.tail1234.ts.net';
  const id = randomUUID();
  const machine = { id, protocol: 1, version: '0.2.0' };
  const pass = { status: 200, body: { pass: 'fixture-pass', origin: address } };
  let desktopPasses = 0, phonePasses = 0, phoneOnline = false, phoneSignedIn = false;
  const desk = createPeerChat({
    daemonRequest: async () => ++desktopPasses < 3 ? { status: 503 } : pass,
    fetch: async (url) => url.endsWith('/auth/pass')
      ? Response.json({ csrf: 'fixture' }, { headers: { 'set-cookie': 'p9s=fixture' } })
      : Response.json(machine),
  });
  const desktop = () => desk.request({}, id, 'GET', '/machine');
  const phone = createPhonePeerTransport({
    baseUrl: address,
    machineId: id,
    primaryChat: async () => ++phonePasses === 1 ? { status: 429 } : pass,
    fetch: async (url) => {
      if (!phoneOnline) throw new Error('offline');
      if (url.endsWith('/auth/pass')) {
        phoneSignedIn = true;
        return Response.json({ csrf: 'fixture' });
      }
      return phoneSignedIn ? Response.json(machine) : Response.json({}, { status: 401 });
    },
  });

  assert.equal((await desktop()).status, 503, 'an unavailable desktop peer can be retried');
  assert.equal((await phone('machine')).status, 503);
  assert.equal(phonePasses, 0, 'an offline peer spends no phone sign-in allowance');
  phoneOnline = true;
  assert.equal((await phone('machine')).status, 503, 'a throttled pass can be retried');
  phoneOnline = false;

  const recovered = async (transport) => {
    const catalog = createMachineCatalog({ storage: null, transportFor: () => transport });
    catalog.addMachine({ id, address });
    try {
      await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('peer did not reconnect')), 5000);
        catalog.subscribe(([, peer]) => {
          if (peer.status === 'connected') { clearTimeout(timer); resolve(); }
        });
        catalog.start();
      });
    } finally {
      catalog.stop();
    }
  };
  const online = setTimeout(() => { phoneOnline = true; }, 150);
  try {
    await Promise.all([recovered(desktop), recovered(phone)]);
    assert.equal(desktopPasses, 3);
    assert.equal(phonePasses, 2);
  } finally {
    clearTimeout(online);
  }
});

const freePort = () => new Promise((resolve, reject) => {
  const s = net.createServer();
  s.once('error', reject);
  s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); });
});

// Link machine tries ssh before it asks for a code. This `ssh` reaches nothing, so whether the computer running the test has an
// ssh server of its own changes nothing.
async function noSsh() {
  const bin = await mkdtemp(path.join(os.tmpdir(), 'p9-no-ssh-'));
  await writeFile(path.join(bin, 'ssh'), '#!/bin/sh\necho "ssh: connect to host: Connection refused" >&2\nexit 255\n');
  await chmod(path.join(bin, 'ssh'), 0o755);
  return { PATH: bin + path.delimiter + process.env.PATH };
}

async function startPeer(t, label) {
  const env = await noSsh();
  let port, origin, host, instance;
  for (let attempt = 0; ; attempt++) {
    port = await freePort();
    origin = `http://${label}.p9.localhost:${port}`;
    host = `${label}.p9.localhost:${port}`;
    const tmux = 'p9t-' + randomUUID().slice(0, 8);
    try {
      instance = await daemon(t, undefined, false, async () => ({
        args: ['--remote-port', String(port), '--remote-origin', origin, '--tmux-socket', tmux],
        env,
      }));
      break;
    } catch (error) {
      const lostPort = /^Error: daemon-exit-/.test(String(error)) && String(error).includes('P9_START_FAILED_CODE EADDRINUSE');
      if (attempt >= 2 || !lostPort) throw error;
    }
  }
  const desk = async (route, method = 'GET', body) => {
    const result = await http({
      socketPath: instance.credentials.socketPath,
      route,
      method,
      headers: { ...authenticated(instance.credentials), ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    let parsed;
    try { parsed = JSON.parse(result.text); } catch {}
    return { ...result, body: parsed };
  };
  instance.beforeStop(() => desk('/stop-all', 'POST').catch(() => {}));
  const remote = async (route, { method = 'GET', session, body, headers = {} } = {}) => {
    const result = await http({
      port,
      route,
      method,
      headers: {
        host,
        origin,
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        ...(session ? { cookie: 'p9s=' + session.token, 'x-p9-csrf': session.csrf } : {}),
        ...headers,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    let parsed;
    try { parsed = JSON.parse(result.text); } catch {}
    return { ...result, body: parsed };
  };
  return { ...instance, port, origin, host, desk, remote };
}

function socketBridge(peer) {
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
        socketPath: peer.credentials.socketPath,
        route: urlPath,
        method,
        headers: {
          ...authenticated(peer.credentials),
          ...(body === undefined ? {} : { 'content-type': 'application/json' }),
          ...(method !== 'GET' ? { 'x-p9-op': op ?? randomUUID() } : {}),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      let parsed;
      try { parsed = JSON.parse(res.text); } catch {}
      return { status: res.status, body: parsed ?? {} };
    } catch {
      return { status: 503, body: { error: 'daemon-unavailable' } };
    }
  };
  fn.close = () => { closed = true; };
  return fn;
}

test('desktop peer-chat proxy and phone silent pass redemption work across two real linked daemons', { timeout: 120000 }, async (t) => {
  assert.equal(isPeerActionAllowed('machine'), true);
  assert.equal(isPeerActionAllowed('devices'), false);
  assert.equal(isPeerActionAllowed('machineLink'), false);
  assert.equal(isPeerActionAllowed('machinePeer'), false);

  const a = await startPeer(t, 'desk-a');
  const b = await startPeer(t, 'desk-b');
  await a.desk('/machine', 'POST', { name: 'Alpha Server', kind: 'server' });
  await b.desk('/machine', 'POST', { name: 'Beta Laptop', kind: 'laptop' });
  const idB = (await b.desk('/machine')).body.id;

  // Link A <-> B.
  const req = await a.desk('/machines/links/request', 'POST', { origin: b.origin });
  assert.equal(req.status, 201);
  assert.equal((await b.desk('/machines/links/requests/' + req.body.requestId + '/approve', 'POST')).status, 200);
  assert.equal((await a.desk('/machines/links/complete', 'POST', { requestId: req.body.requestId })).status, 200);

  // 1. Desktop peer-chat proxy obtains a desktop pass from A, redeems at B, reads & writes B, and clears on unlink.
  const peerChat = createPeerChat({
    daemonRequest: (_state, method, route, body) => a.desk(route, method, body),
  });
  const readB = await peerChat.request({}, idB, 'GET', '/machine');
  assert.equal(readB.status, 200, JSON.stringify(readB.body));
  assert.equal(readB.body.name, 'Beta Laptop');
  const writeB = await peerChat.request({}, idB, 'POST', '/machine', { hold: true }, randomUUID());
  assert.equal(writeB.status, 200, JSON.stringify(writeB.body));
  assert.equal(writeB.body.hold, true);

  // 2. Phone pairs once on A, auto-discovers B via syncLinkedPeers, and silently redeems a cross-origin pass for B.
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const phone = await passkeyDevice(browser, a, 'field-phone');
  const phoneSessA = await enrollDevice(a, phone);
  await a.desk('/machines/links/sync', 'POST');

  // Simulated browser fetch with an in-memory cookie jar scoped to B's origin so we exercise createPhonePeerTransport directly.
  let cookieB = '';
  const passPosts = [];
  const jarFetch = async (url, init = {}) => {
    const u = new URL(url);
    if (u.pathname === '/auth/pass') passPosts.push(u.origin);
    const res = await http({
      port: Number(u.port),
      route: u.pathname + u.search,
      method: init.method ?? 'GET',
      headers: {
        host: u.host,
        origin: a.origin,
        ...(cookieB ? { cookie: 'p9s=' + cookieB } : {}),
        ...(init.headers ?? {}),
      },
      body: init.body,
    });
    const m = /p9s=([^;]+)/.exec(res.headers['set-cookie']?.[0] ?? '');
    if (m) cookieB = m[1];
    return { status: res.status, json: async () => JSON.parse(res.text || '{}') };
  };

  const routes = chatRoutes([]);
  const primaryPhoneChat = async (action, payload = {}) => {
    const { op, ...rest } = payload;
    const [method, urlPath, body] = routes[action](rest);
    return a.remote(urlPath, { method, session: phoneSessA, body, headers: op ? { 'x-p9-op': op } : {} });
  };

  const catalog = createMachineCatalog({
    primaryChat: primaryPhoneChat,
    storage: null,
    transportFor: (entry) => createPhonePeerTransport({
      primaryChat: primaryPhoneChat,
      machineId: entry.id,
      baseUrl: entry.address,
      fetch: jarFetch,
    }),
  }).start();
  try {
    const added = await syncLinkedPeers(catalog, primaryPhoneChat, { isDesktop: false });
    assert.equal(added.length, 1);
    assert.equal(added[0].id, idB);
    const peerTransport = catalog.transportOf(idB);
    const phoneReadB = await peerTransport('machine', {});
    assert.equal(phoneReadB.status, 200, JSON.stringify(phoneReadB.body));
    assert.equal(phoneReadB.body.name, 'Beta Laptop');
    const phoneWriteB = await peerTransport('machine', { hold: false });
    assert.equal(phoneWriteB.status, 200, JSON.stringify(phoneWriteB.body));
    assert.equal(phoneWriteB.body.hold, false);

    // A stale saved address gets no pass: only the address A has for B does, and the next sync moves B back to it.
    const realB = catalog.get(idB).address;
    const saved = new Map();
    const storage = { getItem: (k) => saved.get(k) ?? null, setItem: (k, v) => saved.set(k, v) };
    addLinkedPeers(catalog, [{ machineId: idB, origin: 'http://stale.p9.localhost:9', name: 'Beta Laptop' }], { storage });
    assert.equal(catalog.get(idB).address, 'http://stale.p9.localhost:9');
    passPosts.length = 0;
    assert.notEqual((await catalog.transportOf(idB)('machine', {})).status, 200);
    assert.deepEqual(passPosts, []);
    await syncLinkedPeers(catalog, primaryPhoneChat, { isDesktop: false });
    assert.equal(catalog.get(idB).address, realB);
    assert.equal((await catalog.transportOf(idB)('machine', {})).status, 200);

    // Revoking phone on A cuts off B too; retry fails with 401.
    assert.equal((await a.desk('/devices/' + phoneSessA.device + '/revoke', 'POST')).status, 200);
    await a.desk('/machines/links/sync', 'POST');
    assert.equal((await peerTransport('machine', {})).status, 401);

    // A link that ended drops its machine from the list at the next look, even one taken after a restart (the last
    // look is kept in storage); a machine added by hand stays.
    const handId = randomUUID();
    assert.ok(catalog.addMachine({ id: handId, address: 'http://hand.p9.localhost:9', name: 'Hand Added' })?.ok);
    addLinkedPeers(catalog, [], { storage });
    assert.equal(catalog.get(idB), null);
    assert.ok(catalog.get(handId));
  } finally {
    catalog.stop();
  }

  // Unlinking ends desktop peerChat's access to B.
  assert.equal((await a.desk('/machines/links/' + idB + '/unlink', 'POST')).status, 200);
  peerChat.clear(idB);
  assert.equal((await peerChat.request({}, idB, 'GET', '/machine')).status, 401);
});

test('/next Settings > Your machines: 6-digit link code, desktop approval, and Devices via <machine> in light and dark mode', { timeout: 120000 }, async (t) => {
  const a = await startPeer(t, 'ui-a');
  const b = await startPeer(t, 'ui-b');
  await a.desk('/machine', 'POST', { name: 'Home Server', kind: 'server' });
  await b.desk('/machine', 'POST', { name: 'Studio Rig', kind: 'desktop' });
  const idB = (await b.desk('/machine')).body.id;

  const bridgeA = socketBridge(a);
  const peerChatA = createPeerChat({ daemonRequest: (_s, method, route, body) => a.desk(route, method, body) });
  const routes = chatRoutes(['claude', 'codex']);
  const { server, browser } = await openDist(t);
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  try {
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.exposeFunction('__p9Chat', async (action, payload) => {
      if (action === 'setup') return { status: 200, body: { writable: true, claude: true, tmux: true } };
      const { op, peer, ...rest } = payload ?? {};
      if (peer) {
        const r = routes[action]?.(rest);
        if (!r) return { status: 400, body: { error: 'request-refused' } };
        return peerChatA.request({}, peer, r[0], r[1], r[2], op);
      }
      return bridgeA(action, payload);
    });
    await page.addInitScript(() => {
      window.p9 = {
        version: '0.2.0',
        getSettings: async () => ({ zoom: 1, closeOnSend: false, focus: { chat: true, dev: true, bento: true }, pet: {}, name: '' }),
        setSettings: async (s) => s,
        server: async () => ({ host: null, connected: false, hosts: [], remotes: [], keep: {}, noKey: [], self: 'home-server', names: {} }),
        remotes: async () => ({ remotes: [], names: {} }),
        mission: async () => ({ status: 200, body: { queue: [] } }),
        chat: (action, payload) => window.__p9Chat(action, payload ?? {}),
      };
    });

    await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
    await page.getByRole('button', { name: 'Settings' }).waitFor({ timeout: 20000 });
    await page.getByRole('button', { name: 'Settings' }).click();
    await page.getByRole('button', { name: 'Remote Connect' }).click();

    // Link Studio Rig from Home Server's Settings > Your machines.
    const urlInput = page.getByLabel('Machine address to link');
    await urlInput.waitFor();
    await urlInput.fill(b.origin);
    await page.getByRole('button', { name: 'Link machine' }).click();

    const codeBanner = page.locator('[data-slot="machine-link-code"]');
    await codeBanner.waitFor();
    const bannerText = await codeBanner.textContent();
    const code = /\b(\d{6})\b/.exec(bannerText ?? '')?.[1];
    assert.ok(code, 'shows 6-digit link code: ' + bannerText);

    // Screenshot showing the active 6-digit link code prompt (light & dark).
    for (const dark of [false, true]) {
      await page.evaluate((d) => document.documentElement.classList.toggle('dark', d), dark);
      await page.waitForTimeout(300);
      if (!process.env.GITHUB_ACTIONS) console.log(`P9_SHOT o524-link-code-${dark ? 'dark' : 'light'} ` + (await page.screenshot({ type: 'png' })).toString('base64'));
    }

    // Leaving the page and coming back while the code waits shows the same code.
    await page.reload();
    await page.getByRole('button', { name: 'Settings' }).click();
    await page.getByRole('button', { name: 'Remote Connect' }).click();
    await codeBanner.getByText(code).waitFor();

    // Approved on Studio Rig with that page gone: Home Server links by itself, and shows it Connected on the next visit.
    await page.goto('about:blank');
    const pendingB = (await b.desk('/machines/links')).body.requests;
    assert.equal(pendingB.length, 1);
    assert.equal(pendingB[0].code, code);
    assert.equal((await b.desk('/machines/links/requests/' + pendingB[0].id + '/approve', 'POST')).status, 200);
    for (const end = Date.now() + 20000; !(await a.desk('/machines/links')).body.links.length;) {
      assert.ok(Date.now() < end, 'the link completes with no page open');
      await new Promise((r) => setTimeout(r, 200));
    }
    await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
    await page.getByRole('button', { name: 'Settings' }).click();
    await page.getByRole('button', { name: 'Remote Connect' }).click();

    await page.locator(`[data-slot="machine-row"][data-machine="${idB}"][data-status="connected"]`).waitFor({ timeout: 15000 });
    assert.ok(await page.getByRole('button', { name: 'Unlink machine Studio Rig' }).isVisible());

    // Pair a phone on Studio Rig, sync, and verify Home Server's Devices list shows it "via Studio Rig".
    const phoneBrowser = await chromium.launch();
    t.after(() => phoneBrowser.close());
    const phone = await passkeyDevice(phoneBrowser, b, 'Sync Phone');
    await enrollDevice(b, phone);
    await b.desk('/machines/links/sync', 'POST');
    await page.getByRole('button', { name: 'Refresh' }).click();
    await page.locator('[data-slot="settings-devices"]').getByText('via Studio Rig').waitFor({ timeout: 10000 });

    for (const dark of [false, true]) {
      await page.evaluate((d) => document.documentElement.classList.toggle('dark', d), dark);
      await page.waitForTimeout(300);
      if (!process.env.GITHUB_ACTIONS) console.log(`P9_SHOT o524-linked-devices-${dark ? 'dark' : 'light'} ` + (await page.screenshot({ type: 'png' })).toString('base64'));
    }

    // A third machine asks Home Server to link: the row shows where it asks from, not just the name it chose.
    const c = await startPeer(t, 'ui-c');
    await c.desk('/machine', 'POST', { name: 'Garage Box', kind: 'server' });
    const asked = await c.desk('/machines/links/request', 'POST', { origin: a.origin });
    assert.equal(asked.status, 201);
    const inbound = page.locator('[data-slot="machine-link-requests"]');
    await inbound.getByText(c.origin).waitFor({ timeout: 15000 });
    assert.ok((await inbound.textContent()).includes('Code ' + asked.body.code));
    for (const dark of [false, true]) {
      await page.evaluate((d) => document.documentElement.classList.toggle('dark', d), dark);
      await page.waitForTimeout(300);
      if (!process.env.GITHUB_ACTIONS) console.log(`P9_SHOT o524-link-request-${dark ? 'dark' : 'light'} ` + (await page.screenshot({ type: 'png' })).toString('base64'));
    }
    // Approving here lists Garage Box under Your machines, with Unlink, without a restart.
    await page.getByRole('button', { name: 'Approve machine Garage Box' }).click();
    assert.equal((await c.desk('/machines/links/complete', 'POST', { requestId: asked.body.requestId })).status, 200);
    const idC = (await c.desk('/machine')).body.id;
    await page.locator(`[data-slot="machine-row"][data-machine="${idC}"]`).waitFor({ timeout: 15000 });
    assert.ok(await page.getByRole('button', { name: 'Unlink machine Garage Box' }).isVisible());
    // Linking it again from here says so in words, not "could not reach".
    await urlInput.fill(c.origin);
    await page.getByRole('button', { name: 'Link machine', exact: true }).click();
    await page.getByText(c.origin + ' is already linked to this machine.').waitFor({ timeout: 10000 });

    assert.deepEqual(errors, []);
  } finally {
    bridgeA.close();
    await page.close();
  }
});

test("the desktop window's p9:chat sends a peer action to that machine only, and an unlink forgets its session", async () => {
  const peer = randomUUID();
  assert.equal(isPeerRequestAllowed('machine', undefined), true);
  assert.equal(isPeerRequestAllowed('machine', peer), true);
  assert.equal(isPeerRequestAllowed('machine', 'not-an-id'), false);
  assert.equal(isPeerRequestAllowed('machineLink', peer), false, 'linking is never done on another machine');
  assert.equal(isPeerRequestAllowed('deviceApprove', peer), false);

  const calls = [];
  const peerChat = { request: async (...args) => { calls.push(['peer', ...args]); return { status: 200 }; }, clear: (id) => calls.push(['clear', id]) };
  const local = (status) => async () => { calls.push(['local']); return { status }; };
  await sendChat(peerChat, { state: 's', action: 'machine', peer, route: ['GET', '/machine'], rest: {}, op: undefined, timeoutMs: 5 }, local(200));
  assert.deepEqual(calls, [['peer', 's', peer, 'GET', '/machine', undefined, undefined, 5]], 'peer actions never reach this daemon');
  calls.length = 0;
  await sendChat(peerChat, { state: 's', action: 'machineLink', route: ['POST', '/machines/links/x/unlink'], rest: { unlink: peer } }, local(500));
  assert.deepEqual(calls, [['local']], 'a failed unlink keeps the session');
  calls.length = 0;
  await sendChat(peerChat, { state: 's', action: 'machineLink', route: ['POST', '/machines/links/x/unlink'], rest: { unlink: peer } }, local(200));
  assert.deepEqual(calls, [['local'], ['clear', peer]]);
});
