// Multi-machine client (step 1): per-client machine list, version check, hold switch, unified sidebar with mono
// machine icons once 2+ machines are paired, and Asks from every machine — tested against two real P9 daemons.
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { http, authenticated } from './helpers.mjs';
import { openDist } from './next-live-shared.mjs';
import { chatRoutes } from '../apps/desktop/chat-routes.mjs';
import { createLiveStore } from '../apps/web/src/next/live-store.mjs';
import { createFakeStore } from '../apps/web/src/next/fake-store.mjs';
import { createMachineCatalog, MACHINES_STORAGE_KEY, normalizeAddress, setActiveCatalog, subscribeCatalog } from '../apps/web/src/next/machines.mjs';
import { createMultiStore } from '../apps/web/src/next/multi-store.mjs';
import { phoneRequest } from '../apps/web/src/next/phone-chat.mjs';
import { start as startAgentDaemon, agent as startAgent, call as daemonCall } from './delegate-helpers.mjs';

const memStorage = () => {
  const m = new Map();
  return {
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => { m.set(k, String(v)); },
    removeItem: (k) => { m.delete(k); },
  };
};

// Direct chat transport to a real daemon over its Unix socket, using the desktop route table.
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

const until = (store, pred, ms = 15000) => new Promise((resolve, reject) => {
  const hit = () => { const s = store.getState(); if (pred(s)) { off(); clearTimeout(timer); resolve(s); return true; } return false; };
  const off = store.subscribe(() => hit());
  const timer = setTimeout(() => { off(); reject(new Error('timeout waiting for store state')); }, ms);
  hit();
});

const untilCatalog = (cat, pred, ms = 10000) => new Promise((resolve, reject) => {
  const hit = () => { const l = cat.list(); if (pred(l)) { off(); clearTimeout(timer); resolve(l); return true; } return false; };
  const off = cat.subscribe(() => hit());
  const timer = setTimeout(() => { off(); reject(new Error('timeout waiting for catalog state')); }, ms);
  hit();
});

test('two real daemons: machine list persistence, version gate, hold switch, merged chats and Asks from every machine', { timeout: 120000 }, async (t) => {
  assert.equal(normalizeAddress('https://alpha.tailnet.ts.net/'), 'https://alpha.tailnet.ts.net');
  assert.equal(normalizeAddress('http://127.0.0.1:4321'), 'http://127.0.0.1:4321');
  assert.equal(normalizeAddress('http://evil.example'), null);
  assert.equal(normalizeAddress('https://user:pass@alpha.tailnet.ts.net'), null);

  // Cross-origin phoneRequest never falls back to the primary origin's CSRF token.
  let fetchCalled = false;
  const crossRefused = await phoneRequest('POST', '/machine', { hold: true }, {
    baseUrl: 'https://peer.tailnet.ts.net',
    fetch: async () => { fetchCalled = true; return new Response('{}', { status: 200 }); },
  });
  assert.equal(crossRefused.status, 401);
  assert.equal(crossRefused.body.error, 'login-required');
  assert.equal(fetchCalled, false, 'cross-origin write without a peer csrf getter never fires fetch');

  // With an explicit peer-scoped csrf getter, cross-origin writes send only that peer's token.
  let seenCsrf = null;
  const crossOk = await phoneRequest('POST', '/machine', { hold: true }, {
    baseUrl: 'https://peer.tailnet.ts.net',
    csrf: () => 'peer-csrf-token',
    fetch: async (_url, init) => { seenCsrf = init.headers['x-p9-csrf']; return new Response('{"hold":true}', { status: 200 }); },
  });
  assert.equal(crossOk.status, 200);
  assert.equal(seenCsrf, 'peer-csrf-token');

  const dA = await startAgentDaemon(t);
  const dB = await startAgentDaemon(t);
  const tA = socketTransport(dA);
  const tB = socketTransport(dB);

  // Configure distinct identities and enable Asks on both daemons.
  assert.equal((await tA('machine', { name: 'Alpha Server', kind: 'server' })).status, 200);
  assert.equal((await tB('machine', { name: 'Studio Rig', kind: 'desktop' })).status, 200);
  assert.equal((await daemonCall(dA, '/asks/setting', 'POST', { on: true })).status, 200);
  assert.equal((await daemonCall(dB, '/asks/setting', 'POST', { on: true })).status, 200);

  const a1 = await startAgent(t, dA);
  const b1 = await startAgent(t, dB);
  assert.equal((await tA('renameChat', { id: a1.conversation, title: 'Server deploy' })).status, 200);
  assert.equal((await tB('renameChat', { id: b1.conversation, title: 'Desktop CAD' })).status, 200);
  const askA = await a1.tool('ask_user', { question: 'Restart server daemon?', options: ['Yes', 'Wait'] });
  const askB = await b1.tool('ask_user', { question: 'Export DXF now?', options: ['Export', 'Skip'] });
  assert.ok(askA.askId && askB.askId);

  // Simulated outdated peer daemon (returns 404 on /machine until upgraded).
  let upgraded = false;
  const oldWaits = [];
  const oldTransport = async (action, body = {}) => {
    if (action === 'machine') return upgraded
      ? { status: 200, body: { id: '33333333-3333-4333-8333-333333333333', name: 'Old Box', hostname: 'old-box', kind: 'laptop', icon: 'laptop', hold: false, version: '0.2.0', protocol: 1 } }
      : { status: 404, body: { error: 'not-found' } };
    if (action === 'events' && body.wait) return new Promise((resolve) => oldWaits.push(() => resolve({ status: 200, body: { events: [], cursor: 0 } })));
    return { status: 200, body: { conversations: [], events: [], cursor: 0, projects: [], asks: [] } };
  };

  const storage = memStorage();
  const transports = { 'https://rig.tailnet.ts.net': tB, 'https://old.tailnet.ts.net': oldTransport };
  const catalog = createMachineCatalog({
    primaryChat: tA,
    transportFor: (m) => transports[m.address] ?? null,
    storage,
  }).start();
  let multi = null;
  try {
    const addedB = catalog.addMachine({ address: 'https://rig.tailnet.ts.net', name: 'Studio Rig' });
    assert.equal(addedB.ok, true);
    assert.equal(catalog.addMachine({ address: 'https://rig.tailnet.ts.net' }).error, 'duplicate-address');
    assert.equal(catalog.addMachine({ address: 'https://old.tailnet.ts.net', name: 'Old Box' }).ok, true);

    await untilCatalog(catalog, (list) => list.length === 3 && list[0].status === 'connected' && list[1].status === 'connected' && list[2].status === 'outdated');
    const oldMachine = catalog.list().find((m) => m.address === 'https://old.tailnet.ts.net');
    assert.equal(oldMachine.error, 'too old: update first, then connect');

    // Client storage saved both remote machines (and never the implicit local one).
    const saved = JSON.parse(storage.getItem(MACHINES_STORAGE_KEY));
    assert.equal(saved.length, 2);

    // Wire multi-store over both real daemons.
    const primary = createLiveStore(createFakeStore(), tA, 5000).start();
    setActiveCatalog(catalog);
    multi = createMultiStore(primary, catalog, { sendCap: 5000 });

    // Hooks registered before a peer connects must still unsubscribe cleanly once that peer connects.
    const putBacks = [];
    const offPutBack = multi.onPutBack((id, text) => putBacks.push([id, text]));

    const merged = await until(multi, (s) =>
      s.chats.some((c) => c.id === a1.conversation && c.machineName === 'Alpha Server')
      && s.chats.some((c) => c.id === b1.conversation && c.machineName === 'Studio Rig')
      && s.openAsks.some((a) => a.id === askA.askId)
      && s.openAsks.some((a) => a.id === askB.askId));

    const rowA = merged.chats.find((c) => c.id === a1.conversation);
    const rowB = merged.chats.find((c) => c.id === b1.conversation);
    assert.equal(rowA.machineIcon, 'server');
    assert.equal(rowB.machineIcon, 'monitor');

    // Window-level focus and selectedProjectId stay anchored on primaryStore across machine switches.
    multi.selectChat(a1.conversation);
    multi.setSelectedProject('proj-filter');
    multi.setFocus('dev');
    multi.selectChat(b1.conversation);
    assert.equal(multi.getState().activeChatId, b1.conversation);
    assert.equal(multi.getState().selectedProjectId, 'proj-filter');
    assert.equal(multi.getState().focus, 'dev');
    multi.setFocus('chat');
    multi.setSelectedProject('all');

    // Searching merges body.hits across daemons and reveal() switches activeOwner.
    multi.selectChat(a1.conversation);
    const searchRes = await multi.searchChats('mcp');
    assert.equal(searchRes.status, 200);
    assert.ok(Array.isArray(searchRes.body.hits) && searchRes.body.hits.length >= 2, 'searchChats returns merged body.hits');
    const revealed = await multi.reveal(b1.conversation, 1);
    assert.equal(revealed, true);
    assert.equal(multi.getState().activeChatId, b1.conversation);

    // Project operations on a peer machine's project route to that machine even while another machine's chat is active.
    const projB = await tB('createProject', { name: 'Rig Project', work: { kind: 'p9' } });
    assert.equal(projB.status, 201, JSON.stringify(projB.body));
    const projBId = projB.body.project.id;
    await multi.reload();
    await until(multi, (s) => s.projects.some((p) => p.id === projBId));
    multi.selectChat(a1.conversation);
    const readB = await multi.readProject(projBId);
    assert.equal(readB.status, 200, JSON.stringify(readB.body));
    assert.equal(readB.body.project.name, 'Rig Project');

    // Unsubscribing hook removes it from all connected peers cleanly.
    offPutBack();

    // Answering Machine B's Ask routes to Machine B's real daemon.
    assert.equal(multi.answerAsk(askB.askId, 'Export', 'list'), true);
    await until(multi, (s) => !s.openAsks.some((a) => a.id === askB.askId));
    const asksB = await daemonCall(dB, '/asks?state=all');
    assert.equal(asksB.body.asks.find((a) => a.id === askB.askId)?.state, 'answered');

    // Hold switch persists on Machine B's daemon and removes it from connectable().
    const machineB = catalog.list().find((m) => m.name === 'Studio Rig');
    const held = await catalog.setHold(machineB.id, true);
    assert.equal(held.ok, true);
    assert.equal(held.machine.hold, true);
    assert.equal((await tB('machine', {})).body.hold, true);
    assert.equal(catalog.connectable().some((m) => m.id === machineB.id), false);
    await catalog.setHold(machineB.id, false);
    assert.equal(catalog.connectable().some((m) => m.id === machineB.id), true);

    // Upgrading the outdated peer and rechecking connects it.
    upgraded = true;
    await catalog.recheck(oldMachine.id);
    assert.equal(catalog.list().find((m) => m.address === 'https://old.tailnet.ts.net')?.status, 'connected');

    // Removing Machine B stops its store and drops its chats from the sidebar.
    assert.equal(catalog.removeMachine(machineB.id), true);
    await until(multi, (s) => !s.chats.some((c) => c.id === b1.conversation));

    // Stopping multi-store clears activeCatalog.
    let currentCat = catalog;
    const unsubActive = subscribeCatalog((c) => { currentCat = c; });
    multi.stop();
    multi = null;
    assert.equal(currentCat, null, 'stop() clears activeCatalog');
    unsubActive();
  } finally {
    tA.close();
    tB.close();
    multi?.stop();
    catalog.stop();
    for (const wake of oldWaits) wake();
  }
});

test('/next UI: two real daemons show mono machine icons on sidebar rows, Asks from both, and Settings Hold/version check', { timeout: 120000 }, async (t) => {
  const dA = await startAgentDaemon(t);
  const dB = await startAgentDaemon(t);
  const tA = socketTransport(dA);
  const tB = socketTransport(dB);

  await tA('machine', { name: 'Home Server', kind: 'server' });
  await tB('machine', { name: 'Work Laptop', kind: 'laptop' });
  await daemonCall(dA, '/asks/setting', 'POST', { on: true });
  await daemonCall(dB, '/asks/setting', 'POST', { on: true });

  const a1 = await startAgent(t, dA);
  const b1 = await startAgent(t, dB);
  assert.equal((await tA('renameChat', { id: a1.conversation, title: 'Server monitoring' })).status, 200);
  assert.equal((await tB('renameChat', { id: b1.conversation, title: 'Laptop UI polish' })).status, 200);
  // The chat open behind the shots: the fake agent echoes it, and its first reply (the MCP env) is not in this chat.
  const { body: { conversation: shown } } = await daemonCall(dA, '/chat', 'POST', { provider: 'claude' });
  await daemonCall(dA, `/chat/${shown}/prompt`, 'POST', { text: 'Check last night\'s backup and report disk use.' });
  assert.equal((await tA('renameChat', { id: shown, title: 'Nightly backup check' })).status, 200);
  const askA = await a1.tool('ask_user', { question: 'Deploy nightly to server?', options: ['Deploy', 'Hold'] });
  const askB = await b1.tool('ask_user', { question: 'Commit laptop branch?', options: ['Commit', 'Wait'] });

  const { server, browser } = await openDist(t);
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  try {
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));

  await page.exposeFunction('__p9Primary', (action, payload) => tA(action, payload));
  await page.exposeFunction('__p9Peer', (address, action, payload) => {
    if (address === 'https://laptop.tailnet.ts.net') return tB(action, payload);
    if (address === 'https://old.tailnet.ts.net' && action === 'machine') return { status: 404, body: { error: 'not-found' } };
    return { status: 503, body: { error: 'daemon-unavailable' } };
  });

  // 1. Single-machine load: no machine icon on sidebar rows.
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

  const url = `http://127.0.0.1:${server.address().port}/next/`;
  await page.goto(url);
  await page.locator('[data-slot="sidebar-thread"]', { hasText: 'Server monitoring' }).waitFor({ timeout: 20000 });
  assert.equal(await page.locator('[data-slot="thread-machine"]').count(), 0, 'single machine draws no machine icons');

  // 2. Multi-machine load: save Work Laptop and Old Box (plus a constructor icon slug to test prototype fallback) in client storage and reload.
  await page.evaluate((key) => {
    localStorage.setItem(key, JSON.stringify([
      { id: 'laptop', address: 'https://laptop.tailnet.ts.net', name: 'Work Laptop', kind: 'laptop', icon: 'laptop' },
      { id: 'old', address: 'https://old.tailnet.ts.net', name: 'Old Box', kind: 'desktop', icon: 'constructor' },
    ]));
  }, MACHINES_STORAGE_KEY);
  await page.reload();

  const rowServer = page.locator('[data-slot="sidebar-thread"]', { hasText: 'Server monitoring' });
  const rowLaptop = page.locator('[data-slot="sidebar-thread"]', { hasText: 'Laptop UI polish' });
  await rowServer.waitFor({ timeout: 20000 });
  await rowLaptop.waitFor({ timeout: 20000 });

  // Both rows show their mono machine icons.
  const serverIcon = rowServer.locator('[data-slot="thread-machine"] [data-slot="machine-icon"]');
  const laptopIcon = rowLaptop.locator('[data-slot="thread-machine"] [data-slot="machine-icon"]');
  await serverIcon.waitFor({ timeout: 10000 });
  await laptopIcon.waitFor({ timeout: 10000 });
  assert.equal(await serverIcon.getAttribute('data-icon'), 'server');
  assert.equal(await laptopIcon.getAttribute('data-icon'), 'laptop');
  assert.match(await serverIcon.locator('svg').getAttribute('class'), /text-muted-foreground/);
  assert.doesNotMatch(await serverIcon.locator('svg').getAttribute('class'), /text-(red|orange|green|teal|sky|violet|pink)-/);

  // Asks from both machines show in the Asks panel; answering the laptop Ask delivers to Daemon B.
  // A harmless chat behind the panel: the other chats' transcripts hold the MCP env, which must stay out of the shots.
  const showChat = async () => {
    await page.locator('[data-slot="sidebar-thread"]', { hasText: 'Nightly backup check' }).click();
    await page.locator('[data-slot="thread-title"]', { hasText: 'Nightly backup check' }).first().waitFor();
  };
  await showChat();
  await page.getByRole('button', { name: 'Asks (2)' }).click({ timeout: 15000 });
  const asksPanel = page.locator('[data-slot="asks-panel"]');
  await asksPanel.waitFor();
  await asksPanel.getByText('Deploy nightly to server?').waitFor();
  await asksPanel.getByText('Commit laptop branch?').waitFor();

  assert.equal(await page.getByText('P9_MCP_TOKEN').count(), 0, 'no MCP env on screen before the shots');
  assert.equal(await page.getByText(/\/tmp\/|\/run\/user\/|p9-(test|file)-/).count(), 0, 'no test folder path on screen before the shots');
  for (const dark of [false, true]) {
    await page.evaluate((d) => document.documentElement.classList.toggle('dark', d), dark);
    await page.waitForTimeout(500);
    if (!process.env.GITHUB_ACTIONS) console.log(`P9_SHOT o524-sidebar-asks-${dark ? 'dark' : 'light'} ` + (await page.screenshot({ type: 'png' })).toString('base64'));
  }

  await asksPanel.getByRole('button', { name: 'Commit', exact: true }).click();
  await page.waitForFunction(() => !document.querySelector('[data-slot="asks-panel"]')?.textContent?.includes('Commit laptop branch?'));
  assert.equal((await daemonCall(dB, '/asks?state=all')).body.asks.find((a) => a.id === askB.askId)?.state, 'answered');

  // Settings > Remote Connect > Your machines shows connected, Hold switch, and outdated machine message.
  await page.locator('[data-slot="sidebar-footer-settings"]').click();
  await page.getByRole('button', { name: 'Remote Connect' }).click();
  const machinesSection = page.locator('[data-slot="settings-machines"]');
  await machinesSection.waitFor({ timeout: 10000 });
  await machinesSection.getByText('Home Server').waitFor();
  await machinesSection.getByText('Work Laptop').waitFor();
  await machinesSection.getByText('too old: update first, then connect').waitFor();
  // An inherited Object.prototype icon slug ("constructor") falls back to the default server icon cleanly.
  assert.equal(await machinesSection.locator('[data-machine="old"] [data-slot="machine-icon"]').getAttribute('data-icon'), 'server');

  // Close Settings and verify Ctrl+Tab switches between Machine A and Machine B chats.
  await page.keyboard.press('Escape');
  await rowLaptop.click();
  await page.locator('[data-slot="thread-title"]', { hasText: 'Laptop UI polish' }).first().waitFor();
  await rowServer.click();
  await page.keyboard.press('Control+Tab');
  await page.waitForFunction(() => document.querySelector('[data-slot="sidebar-thread-card"][data-active="true"]')?.textContent?.includes('Laptop UI polish'));

  // Reopen Settings > Remote Connect to toggle Hold and capture screenshots, over the harmless chat (see the Asks shots).
  await showChat();
  await page.locator('[data-slot="sidebar-footer-settings"]').click();
  await page.getByRole('button', { name: 'Remote Connect' }).click();
  await machinesSection.waitFor({ timeout: 10000 });

  await machinesSection.getByRole('checkbox', { name: 'Hold Work Laptop' }).click();
  await page.waitForFunction(() => document.querySelector('[aria-label="Hold Work Laptop"]')?.getAttribute('aria-checked') === 'true');
  assert.equal((await tB('machine', {})).body.hold, true);

  assert.equal(await page.getByText('P9_MCP_TOKEN').count(), 0, 'no MCP env on screen before the shots');
  assert.equal(await page.getByText(/\/tmp\/|\/run\/user\/|p9-(test|file)-/).count(), 0, 'no test folder path on screen before the shots');
  for (const dark of [false, true]) {
    await page.evaluate((d) => document.documentElement.classList.toggle('dark', d), dark);
    await page.waitForTimeout(500);
    if (!process.env.GITHUB_ACTIONS) console.log(`P9_SHOT o524-settings-machines-${dark ? 'dark' : 'light'} ` + (await page.screenshot({ type: 'png' })).toString('base64'));
  }

  assert.deepEqual(errors, []);
  } finally {
    tA.close();
    tB.close();
    await page.close().catch(() => {});
  }
});
