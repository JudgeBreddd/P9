// Pair-once client flow (desktop peer proxy, phone silent cross-origin pass redemption, and Settings > Your machines
// 6-digit link approval + Devices "via <machine>" UI) tested against two real P9 daemons.
import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { chmod, mkdtemp, writeFile } from 'node:fs/promises';
import { chromium } from '@playwright/test';
import { createPeerChat, isPeerActionAllowed, isPeerRequestAllowed, sendChat } from '../apps/desktop/peer-chat.mjs';
import { chatRoutes } from '../apps/desktop/chat-routes.mjs';
import { createMachineCatalog } from '../apps/web/src/next/machines.mjs';
import { addLinkedPeers, createPhonePeerTransport, syncLinkedPeers } from '../apps/web/src/next/peer-auth.mjs';
import { daemon, http, authenticated, passkeyDevice, enrollDevice } from './helpers.mjs';
import { openDist } from './next-live-shared.mjs';

test('a phone page\'s first look at a linked machine that knows its cookie gets one pass, then every read carries that machine\'s token', async () => {
  const seen = []; let passes = 0;
  const phone = createPhonePeerTransport({ baseUrl: 'https://peer.tail1234.ts.net', machineId: randomUUID(),
    primaryChat: async () => { passes++; return { status: 200, body: { pass: 'fixture-pass', origin: 'https://peer.tail1234.ts.net' } }; },
    fetch: async (url, { headers }) => {
      if (url.endsWith('/auth/pass')) return Response.json({ csrf: 'theirs' });
      seen.push(headers['x-p9-csrf']);
      return headers['x-p9-csrf'] === 'theirs' ? Response.json({}) : Response.json({}, { status: 403 });
    } });
  assert.equal((await phone('machine')).status, 200);
  assert.equal((await phone('list')).status, 200);
  assert.deepEqual([seen, passes], [[undefined, 'theirs', 'theirs'], 1]);
});

test('a first look at a linked machine that is refused after another request got a pass uses that pass', async () => {
  let passes = 0, refuse, out; const refused = new Promise((resolve) => { refuse = resolve; }), asked = new Promise((resolve) => { out = resolve; });
  const phone = createPhonePeerTransport({ baseUrl: 'https://peer.tail1234.ts.net', machineId: randomUUID(),
    primaryChat: async () => { passes++; return { status: 200, body: { pass: 'fixture-pass', origin: 'https://peer.tail1234.ts.net' } }; },
    fetch: async (url, { headers }) => {
      if (url.endsWith('/auth/pass')) return Response.json({ csrf: 'theirs' });
      if (headers['x-p9-csrf']) return Response.json({});
      out();
      await refused;
      return Response.json({}, { status: 403 });
    } });
  const look = phone('machine');
  await asked;
  assert.equal((await phone('list')).status, 200);
  refuse();
  assert.deepEqual([(await look).status, (await phone('list')).status, passes], [200, 200, 1]);
});

test('linked machine probes recover through the desktop and phone peer transports', async () => {
  const address = 'https://peer.tail1234.ts.net';
  const id = randomUUID();
  const machine = { id, protocol: 1, version: '0.2.0' };
  const pass = { status: 200, body: { pass: 'fixture-pass', origin: address } };
  let desktopPasses = 0, phonePasses = 0, phoneOnline = false, phoneSignedIn = false;
  const desk = createPeerChat({
    daemonRequest: async () => ++desktopPasses < 3 ? { status: 503 } : pass,
    fetch: async (url, { headers }) => {
      if (url.endsWith('/auth/pass')) return Response.json({ csrf: 'fixture' }, { headers: { 'set-cookie': 'p9s=fixture' } });
      assert.equal(headers['x-p9-csrf'], 'fixture', 'the desktop app sends the token with a read');
      return Response.json(machine);
    },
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

async function startPeer(t, label, more = []) {
  const env = await noSsh();
  let port, origin, host, instance;
  for (let attempt = 0; ; attempt++) {
    port = await freePort();
    origin = `http://${label}.p9.localhost:${port}`;
    host = `${label}.p9.localhost:${port}`;
    const tmux = 'p9t-' + randomUUID().slice(0, 8);
    try {
      instance = await daemon(t, undefined, false, async () => ({
        args: ['--remote-port', String(port), '--remote-origin', origin, '--tmux-socket', tmux, ...more],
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

test('a signed-in phone\'s /next has the machine chip above its bottom tabs, and its menu starts the chat on a linked machine', { timeout: 120000 }, async (t) => {
  const agent = ['--acp-override', fileURLToPath(new URL('./fake-acp-agent.mjs', import.meta.url))];
  const a = await startPeer(t, 'pocket-a', agent), b = await startPeer(t, 'pocket-b', agent);
  const long = 'Basement Rack Server Number Two';
  await a.desk('/machine', 'POST', { name: long, kind: 'server' });
  await b.desk('/machine', 'POST', { name: 'Work Laptop', kind: 'laptop' });
  const req = await a.desk('/machines/links/request', 'POST', { origin: b.origin });
  assert.equal(req.status, 201);
  assert.equal((await b.desk('/machines/links/requests/' + req.body.requestId + '/approve', 'POST')).status, 200);
  assert.equal((await a.desk('/machines/links/complete', 'POST', { requestId: req.body.requestId })).status, 200);

  const browser = await chromium.launch();
  t.after(() => browser.close());
  const phone = await passkeyDevice(browser, a, 'pocket-phone', { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  const session = await enrollDevice(a, phone);
  await a.desk('/machines/links/sync', 'POST');
  await phone.context.addCookies([{ name: 'p9s', value: session.token, url: a.origin, httpOnly: true, secure: true, sameSite: 'Strict' }]);
  // The test browser says it is offline, and an offline phone's New chat waits.
  await phone.context.addInitScript(() => { Object.defineProperty(navigator, 'onLine', { get: () => true, configurable: true }); });
  const { page } = phone, errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(a.origin + '/next/');
  await page.evaluate((csrf) => sessionStorage.setItem('p9-csrf', csrf), session.csrf);
  await page.reload();
  const nav = page.locator('[data-slot="phone-nav"]'), chip = page.locator('[data-slot="chat-dock"] [data-slot="machine-chip"]');
  await nav.waitFor({ timeout: 30000 });
  const list = chatRoutes([]).list({});
  const chatsOn = async (peer) => (await peer.desk(list[1], list[0])).body.conversations.length;
  await page.getByRole('button', { name: 'Open threads sidebar' }).click({ timeout: 20000 });
  await page.getByRole('button', { name: 'New chat', exact: true }).first().click();
  await page.waitForFunction((long) => { const c = document.querySelector('[data-slot="chat-dock"] [data-slot="machine-chip"]'); return c?.tagName === 'BUTTON' && c.textContent.trim() === long; }, long, { timeout: 30000 });
  // The long name is cut short, the icon stays, the row stays on the phone, and the chip is above the bottom tabs.
  assert.deepEqual(await page.locator('[data-slot="chat-dock"]').evaluate((el) => {
    const c = el.querySelector('[data-slot="machine-chip"]'), name = c.querySelector('span.truncate'), model = el.querySelector('[data-slot="model-menu-trigger"]');
    const at = (x) => x.getBoundingClientRect(), cr = at(c), mr = at(model), ir = at(c.querySelector('svg'));
    return { name: name.scrollWidth > name.clientWidth, icon: ir.width > 0 && ir.right <= at(name).left, apart: cr.right <= mr.left || cr.bottom <= mr.top,
      on: cr.left >= 0 && mr.right <= innerWidth && el.scrollWidth <= el.clientWidth + 1, overTabs: cr.bottom <= at(document.querySelector('[data-slot="phone-nav"]')).top };
  }), { name: true, icon: true, apart: true, on: true, overTabs: true });
  const shots = async (name) => {
    for (const dark of [false, true]) {
      await page.evaluate((d) => document.documentElement.classList.toggle('dark', d), dark);
      await page.waitForTimeout(500);
      await page.evaluate(() => Promise.allSettled(document.getAnimations().map((x) => x.finished)));
      // The empty chat's folder line holds the test's temp folder: a stand-in for the shots, which must carry no test path.
      await page.locator('[data-slot="chat-folder"] span.truncate').evaluateAll((els) => { for (const el of els) if (el.firstChild) el.firstChild.data = '~/workspace'; });
      assert.equal(await page.getByText(/P9_MCP_TOKEN|\/tmp\/|\/run\/user\/|p9-(test|file)-/).count(), 0, 'no test path on screen before the shots');
      if (!process.env.GITHUB_ACTIONS) console.log(`P9_SHOT ${name}-${dark ? 'dark' : 'light'} ` + (await page.screenshot({ type: 'png' })).toString('base64'));
    }
  };
  await shots('machine-chip-real-phone-new-chat');
  // The linked machine answers this phone, so it can be picked, and the pick starts the chat there.
  await chip.tap();
  const rows = page.getByRole('menuitemradio');
  await page.waitForFunction(() => [...document.querySelectorAll('[role="menuitemradio"]')].some((el) => el.textContent.trim() === 'Work Laptop' && !el.hasAttribute('data-disabled')), null, { timeout: 30000 });
  assert.deepEqual(await rows.evaluateAll((els) => els.map((el) => [el.innerText.replace(/\s+/g, ' ').trim(), el.hasAttribute('data-disabled')])), [[long, false], ['Work Laptop', false]]);
  await shots('machine-chip-real-phone-menu');
  assert.equal(await chatsOn(b), 0);
  await page.getByRole('menuitemradio', { name: 'Work Laptop' }).tap();
  await page.waitForFunction(() => document.querySelector('[data-slot="chat-dock"] [data-slot="machine-chip"]')?.textContent?.trim() === 'Work Laptop', null, { timeout: 30000 });
  assert.equal(await chatsOn(b), 1, 'the phone\'s pick made the chat on the linked machine');
  assert.deepEqual(errors, []);
});
