// Multi-machine client (step 1): per-client machine list, version check, hold switch, unified sidebar with mono
// machine icons once 2+ machines are paired, and Asks from every machine — tested against two real P9 daemons.
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { http, authenticated } from './helpers.mjs';
import { A, B, LIST, T0, bridge, chunk, ev, openDist } from './next-live-shared.mjs';
import { chatRoutes } from '../apps/desktop/chat-routes.mjs';
import { createLiveStore } from '../apps/web/src/next/live-store.mjs';
import { createFakeStore } from '../apps/web/src/next/fake-store.mjs';
import { createMachineCatalog, MACHINES_STORAGE_KEY, normalizeAddress, expandAddress, setActiveCatalog, subscribeCatalog } from '../apps/web/src/next/machines.mjs';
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

const waitFor = async (check, what, ms = 15000) => {
  for (const end = Date.now() + ms; !await check();) { assert.ok(Date.now() < end, 'timeout: ' + what); await new Promise((r) => setTimeout(r, 50)); }
};

// The page's clock moved on, a second at a time, until this is so: P9 waits 30 s before it says a machine is offline.
const clockUntil = async (pg, what, so) => { for (let i = 0; i < 90; i++) { if (await so()) return; await pg.clock.runFor(1000); await pg.waitForTimeout(40); } assert.fail('not in 90 s: ' + what); };
const untilCatalog = (cat, pred, ms = 10000) => new Promise((resolve, reject) => {
  const hit = () => { const l = cat.list(); if (pred(l)) { off(); clearTimeout(timer); resolve(l); return true; } return false; };
  const off = cat.subscribe(() => hit());
  const timer = setTimeout(() => { off(); reject(new Error('timeout waiting for catalog state')); }, ms);
  hit();
});

test('local and linked machines recover from missed probes without Recheck', async () => {
  const calls = { desk: 0, peer: 0 };
  const transport = (id, failures) => async () => ++calls[id] <= failures
    ? { status: 503 }
    : { status: 200, body: { id, protocol: 1 } };
  const catalog = createMachineCatalog({
    primaryChat: transport('desk', 1),
    transportFor: () => transport('peer', 3),
    storage: memStorage(),
  });
  catalog.addMachine({ address: 'https://peer.tailnet.ts.net' });
  catalog.start();
  try {
    await waitFor(() => calls.desk === 1 && calls.peer === 1, 'both first probes');
    assert.deepEqual(catalog.list().map((m) => m.status), ['connecting', 'connecting']);
    const [, offline] = await untilCatalog(catalog, ([desk, peer]) => desk.status === 'connected' && peer.status === 'offline');
    assert.equal(offline.error, 'Cannot reach machine');
    await untilCatalog(catalog, (list) => list.every((m) => m.status === 'connected' && m.error === null));
    assert.deepEqual(calls, { desk: 2, peer: 4 });
  } finally {
    catalog.stop();
  }
});

// The window switched to a P9 it had listed as linked: the list it kept has this P9 as another machine.
test('this P9 takes its own id at its first answer, also when the kept list has it as a linked machine', async () => {
  const storage = memStorage();
  storage.setItem(MACHINES_STORAGE_KEY, JSON.stringify([{ id: 'shelf', address: 'https://shelf.tailnet.ts.net', name: 'Shelf' }, { id: 'desk', address: 'https://desk.tailnet.ts.net', name: 'Desk' }]));
  const catalog = createMachineCatalog({ primaryChat: async () => ({ status: 200, body: { id: 'shelf', name: 'Shelf', protocol: 1 } }), transportFor: () => async () => ({ status: 503 }), storage }).start();
  try {
    const list = await untilCatalog(catalog, ([own]) => own.status === 'connected');
    assert.deepEqual(list.map((m) => [m.id, m.local]), [['shelf', true], ['desk', false]]);
    assert.deepEqual(JSON.parse(storage.getItem(MACHINES_STORAGE_KEY)).map((m) => m.id), ['desk']);
  } finally { catalog.stop(); }
});

test('a connected machine going offline updates without Recheck', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const advance = async (ms) => {
    t.mock.timers.tick(ms);
    await new Promise((resolve) => setImmediate(resolve));
  };
  let online = true;
  const catalog = createMachineCatalog({
    primaryChat: async () => ({ status: 200, body: { id: 'desk', protocol: 1 } }),
    transportFor: () => async () => online
      ? { status: 200, body: { id: 'peer', protocol: 1 } }
      : { status: 503 },
    storage: memStorage(),
  });
  catalog.addMachine({ address: 'https://peer.tailnet.ts.net' });
  catalog.start();
  try {
    await advance(0);
    assert.deepEqual(catalog.list().map((m) => m.status), ['connected', 'connected']);
    online = false;
    await advance(30_000);
    await advance(500);
    await advance(1_000);
    assert.deepEqual(catalog.list().map((m) => m.status), ['connected', 'offline']);
    assert.equal(catalog.list()[1].error, 'Cannot reach machine');
    online = true;
    await advance(2_000);
    assert.deepEqual(catalog.list().map((m) => m.status), ['connected', 'connected']);
  } finally {
    catalog.stop();
  }
});

// Past its failed checks, and said to be gone, the machine's own store is dropped. The chats must still say their machine, or the chip goes.
test('a linked machine that stops answering stays listed as offline, takes no new chat, keeps the kept boxes, and comes back by itself', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const advance = async (ms) => { t.mock.timers.tick(ms); await new Promise((resolve) => setImmediate(resolve)); };
  let online = true;
  const made = [];
  const store = (name) => { const chats = [{ id: name + '-chat', fresh: true, saidAt: name === 'desk' ? 3 : 2, usedAt: 1 }, { id: name + '-busy', saidAt: 1, usedAt: 9 }]; let active = chats[0].id; const st = { start: () => st, stop() {}, subscribe: () => () => {}, allOpenAsks: () => [],
    getState: () => ({ chats, activeChatId: active, projects: [{ id: name + '-project' }], archivedProjects: [], openAsks: [], live: name === 'desk' || online ? { error: null, offline: false, ready: true } : { offline: true, lost: true, told: true, ready: true } }),
    selectChat: (id) => { active = id; return true; }, addChat: async () => { made.push(name); return chats[0].id; } }; return st; };
  const catalog = createMachineCatalog({
    primaryChat: async () => ({ status: 200, body: { id: 'desk', name: 'Desk', protocol: 1 } }),
    transportFor: () => async () => online ? { status: 200, body: { id: 'peer', name: 'Peer', protocol: 1 } } : { status: 503 },
    storage: memStorage(),
  });
  const { machine } = catalog.addMachine({ address: 'https://peer.tailnet.ts.net' });
  const multi = createMultiStore(store('desk'), catalog, { createStore: () => store('peer') });
  const on = () => { const s = multi.getState(); return { chats: s.chats.map((c) => [c.id, c.machineId]), machines: s.machines.map((m) => [m.id, m.status]), chatsIn: s.chatsIn }; };
  try {
    // The order is the user's last message, not an agent's (usedAt), with the other machine there or away.
    // Before the linked machine has answered once, this page's own chats say their machine already.
    assert.deepEqual(on(), { chats: [['desk-chat', 'local'], ['desk-busy', 'local']], machines: [['local', 'connecting'], [machine.id, 'connecting']], chatsIn: false });
    catalog.start();
    await advance(0);
    const both = { chats: [['desk-chat', 'desk'], ['peer-chat', 'peer'], ['desk-busy', 'desk'], ['peer-busy', 'peer']], machines: [['desk', 'connected'], ['peer', 'connected']], chatsIn: true };
    assert.deepEqual(on(), both);
    catalog.pick('peer');
    online = false;
    for (const ms of [30_000, 500, 1_000]) await advance(ms);
    assert.deepEqual(on(), { chats: [['desk-chat', 'desk'], ['desk-busy', 'desk']], machines: [['desk', 'connected'], ['peer', 'offline']], chatsIn: false });
    assert.equal(await multi.pickMachine('desk-chat', 'peer'), false, 'it cannot be picked');
    await multi.addChat({});
    assert.deepEqual(made, ['desk'], 'New chat passes over it, though it is the pick');
    online = true;
    await advance(2_000);
    assert.deepEqual(on(), both);
    // Unlinked, the page is a single machine's again: no machine on its chats, so no chip.
    catalog.removeMachine('peer');
    assert.deepEqual(on(), { chats: [['desk-chat', undefined], ['desk-busy', undefined]], machines: [['desk', 'connected']], chatsIn: true });
  } finally {
    multi.stop();
  }
});

test('a linked machine that stops answering is down at once, keeps its store until that is said, and stays lost until it answers; one with no answer yet is lost after 30 s', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: Date.now() });
  const advance = async (s) => { for (let i = 0; i < s * 2; i++) { t.mock.timers.tick(500); await new Promise((resolve) => setImmediate(resolve)); } };
  let online = true, far = 200, own = true, live = { ready: true, offline: false }, say = () => {}, made = [];
  const store = (name) => { const st = { start: () => st, stop() { st.stopped = true; }, subscribe: (fn) => { if (name === 'peer') say = () => fn(st.getState()); return () => {}; }, allOpenAsks: () => [], selectChat: () => true, setOthers: (o, told) => { st.told = told; },
    heardAt: () => name === 'desk' && own ? Date.now() : 0,
    getState: () => ({ chats: [{ id: name + '-chat' }], activeChatId: name + '-chat', projects: [], archivedProjects: [], openAsks: [], live: name === 'peer' ? live : { ready: true, offline: false } }) }; return st; };
  const catalog = createMachineCatalog({ primaryChat: async () => ({ status: 200, body: { id: 'desk', name: 'Desk', protocol: 1 } }),
    transportFor: () => async () => online ? { status: far, body: { id: 'peer', name: 'Peer', protocol: 1 } } : { status: 503 }, storage: memStorage() });
  catalog.addMachine({ address: 'https://peer.tailnet.ts.net' });
  const multi = createMultiStore(store('desk'), catalog, { createStore: () => { const st = store('peer'); made.push(st); return st; } });
  t.after(() => multi.stop());
  // [status, down, lost] for the machine menu, and [down, lost] for Library.
  const on = () => { const m = multi.getState().machines.find((x) => x.id === 'peer' || !x.local), l = multi.machineStores().find((x) => !x.local); return [m.status, !!m.down, !!m.lost, l.down, l.lost]; };
  // No answer since the page opened: no store, counted only while this page's own P9 answers.
  online = false; own = false; catalog.start(); await advance(60);
  assert.deepEqual(on(), ['offline', false, false, true, false], 'this page\'s own P9 does not answer either');
  own = true; await advance(28);
  assert.equal(on()[2], false, 'not before its 30 s');
  await advance(4);
  assert.deepEqual([on(), made.length], [['offline', false, true, true, true], 0]);
  online = true; await advance(32);
  assert.deepEqual([on(), made.length, made[0].told], [['connected', false, false, false, false], 1, false]);
  live = { ready: true, offline: true };
  assert.deepEqual(on(), ['connected', true, false, true, false], 'no answer: not used, and not yet said');
  online = false; await advance(33);
  assert.deepEqual([on(), !!made[0].stopped], [['offline', true, false, true, false], false], 'the list has noticed, and its store goes on until something is said');
  live = { ready: true, offline: true, lost: true, told: false }; say();
  assert.deepEqual([on()[2], !!made[0].stopped], [true, false], 'the notice is held back: the store says it later');
  live = { ...live, told: true }; say(); await advance(2); // a moment for a message on its way to go back to its box
  assert.deepEqual([on(), !!made[0].stopped], [['offline', false, true, true, true], true]);
  live = { ready: true, offline: false }; online = true; await advance(32);
  assert.deepEqual([on(), made.length, made[1].told], [['connected', false, false, false, false], 2, true], 'the next store knows what was said, so it says when the machine is back');
  // One that says why not (sign-in needed) is not waited for.
  far = 401; await advance(31);
  assert.deepEqual([on(), !!made[1].stopped], [['offline', false, false, true, true], true]);
});

test('a chat left out of a linked machine\'s list is asked of that machine when its box holds something', async (t) => {
  const asked = [], store = (name, own) => { const st = { start: () => st, stop() {}, subscribe: () => () => {}, allOpenAsks: () => [], selectChat: () => true, setOthers() {}, heardAt: () => Date.now(),
    keepListed: (id) => { asked.push(name); return id === own; }, getState: () => ({ chats: [], activeChatId: null, projects: [], archivedProjects: [], openAsks: [], live: { ready: true, offline: false } }) }; return st; };
  const address = 'https://peer.tailnet.ts.net';
  const catalog = createMachineCatalog({ primaryChat: async () => ({ status: 200, body: { id: 'desk', name: 'Desk', protocol: 1 } }), storage: memStorage(),
    transportFor: () => async () => ({ status: 200, body: { id: 'peer', name: 'Peer', protocol: 1 } }) });
  catalog.addMachine({ address });
  const multi = createMultiStore(store('desk'), catalog, { createStore: () => store('peer', 'far') });
  t.after(() => multi.stop());
  catalog.start();
  for (let i = 0; i < 100 && !asked.includes('peer'); i += 1) { multi.keepListed('gone'); await new Promise((r) => setTimeout(r, 20)); }
  assert.equal(multi.keepListed('far'), true);
  assert.equal(multi.keepListed('gone'), false);
});

test('linked machines with no answer yet are each counted on their own: none is lost before its 30 s, one that answers is not lost, one that begins to wait later is', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: Date.now() });
  const advance = async (s) => { for (let i = 0; i < s * 2; i++) { t.mock.timers.tick(500); await new Promise((resolve) => setImmediate(resolve)); } };
  const store = (name) => { const st = { start: () => st, stop() {}, subscribe: () => () => {}, allOpenAsks: () => [], selectChat: () => true, setOthers() {}, heardAt: () => Date.now(),
    getState: () => ({ chats: [], activeChatId: null, projects: [], archivedProjects: [], openAsks: [], live: { ready: true, offline: false } }) }; return st; };
  const first = 'https://first.tailnet.ts.net', second = 'https://second.tailnet.ts.net';
  // One that is off does not refuse: each call to it hangs for 20 s, then fails.
  const open = (addresses, on) => {
    const catalog = createMachineCatalog({ primaryChat: async () => ({ status: 200, body: { id: 'desk', name: 'Desk', protocol: 1 } }), storage: memStorage(),
      transportFor: ({ address }) => async () => on.has(address) ? { status: 200, body: { id: address, name: address, protocol: 1 } } : new Promise((resolve) => setTimeout(resolve, 20_000, { status: 503 })) });
    for (const address of addresses) catalog.addMachine({ address });
    const multi = createMultiStore(store('desk'), catalog, { createStore: () => store('peer') });
    catalog.start();
    // [lost in Library, lost in the machine menu], for each linked machine in turn. lost: read at the end, then this page is closed.
    const now = () => { const menu = multi.getState().machines.filter((m) => !m.local); return multi.machineStores().filter((m) => !m.local).map((m, i) => [!!m.lost, !!menu[i].lost]); };
    return { catalog, now, lost: () => { const said = now(); multi.stop(); return said; } };
  };
  const yes = [true, true], no = [false, false], said = {};
  const a = open([first, second], new Set([first]));
  await advance(60);
  said['the first answers, the second never does'] = a.lost();
  const b = open([first], new Set());
  await advance(5); b.catalog.addMachine({ address: second });
  await advance(23);
  assert.deepEqual(b.now(), [no, no], '28 s and 23 s with no answer: not lost before their 30 s');
  await advance(17);
  said['both are off, the second added 5 s later'] = b.lost();
  const on = new Set(), c = open([first], on);
  await advance(5); c.catalog.addMachine({ address: second });
  await advance(5); on.add(first);
  await advance(40);
  said['the same, and the first answers after all'] = c.lost();
  assert.deepEqual(said, { 'the first answers, the second never does': [no, yes], 'both are off, the second added 5 s later': [yes, yes], 'the same, and the first answers after all': [no, yes] });
});

test('what an update would lose is asked of every machine, whichever one the open chat is on', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const edits = { desk: false, peer: false };
  const store = (name) => { const chats = [{ id: name + '-chat', saidAt: 1, usedAt: 1 }]; let active = chats[0].id; const st = { start: () => st, stop() {}, subscribe: () => () => {},
    allOpenAsks: () => [{ id: name + '-ask', chat: name + '-chat', state: 'open' }], editsLeft: () => edits[name],
    getState: () => ({ chats, activeChatId: active, projects: [], archivedProjects: [], openAsks: [], live: { error: null, offline: false, ready: true } }),
    selectChat: (id) => { active = id; return true; } }; return st; };
  const catalog = createMachineCatalog({
    primaryChat: async () => ({ status: 200, body: { id: 'desk', name: 'Desk', protocol: 1 } }),
    transportFor: () => async () => ({ status: 200, body: { id: 'peer', name: 'Peer', protocol: 1 } }), storage: memStorage(),
  });
  catalog.addMachine({ address: 'https://peer.tailnet.ts.net' });
  const multi = createMultiStore(store('desk'), catalog, { createStore: () => store('peer') });
  try {
    catalog.start();
    t.mock.timers.tick(0); await new Promise((resolve) => setImmediate(resolve));
    for (const chat of ['peer-chat', 'desk-chat']) {
      multi.selectChat(chat);
      assert.equal(multi.getState().activeChatId, chat);
      assert.deepEqual(multi.allOpenAsks().map((a) => a.id).sort(), ['desk-ask', 'peer-ask'], chat);
      for (const name of ['desk', 'peer']) { edits[name] = true; assert.equal(multi.editsLeft(), true, name + ' with ' + chat); edits[name] = false; }
      assert.equal(multi.editsLeft(), false);
    }
  } finally {
    multi.stop();
  }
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
  const askA = await a1.tool('ask_user', { question: 'Restart server daemon?', options: ['Yes', 'Wait'], ifNoAnswer: 'wait' });
  const askB = await b1.tool('ask_user', { question: 'Export DXF now?', options: ['Export', 'Skip'], ifNoAnswer: 'wait' });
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
    // So does a git or pull request view's call about a peer machine's chat.
    const about = { id: b1.conversation };
    assert.notEqual((await tA('chatFolder', about)).status, 200, 'the primary machine does not know that chat');
    assert.equal((await multi.chatCall(b1.conversation, 'chatFolder', about)).status, 200);

    // Settings changes this page's own P9's profiles, whichever machine the open chat is on.
    const url = 'https://models.example.test/api';
    assert.equal((await tA('profileSave', { name: 'Alpha Cloud', baseUrl: url, models: ['m1'] })).status, 200);
    multi.selectChat(b1.conversation);
    await multi.reloadProfiles();
    assert.deepEqual(primary.runners().profiles.map((p) => p.name), ['Alpha Cloud']);
    assert.deepEqual(multi.runners().profiles, [], 'the open chat\'s machine has none');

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

    // Removing Machine B stops its store and drops its chats from the sidebar; the open one stays, marked, until another is opened.
    assert.equal(multi.getState().activeChatId, b1.conversation);
    assert.equal(catalog.removeMachine(machineB.id), true);
    assert.deepEqual(multi.getState().chats.filter((c) => c.machineName === 'Studio Rig').map((c) => [c.id, c.away]), [[b1.conversation, 'The machine this chat is on is no longer linked.']]);
    multi.selectChat(a1.conversation);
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

// Pages with a daemon of their own, or none: two run side by side. The tests that share this process's catalog stay outside.
describe('machines on the page', { concurrency: 2 }, () => {
test('/next UI: two real daemons show mono machine icons on sidebar rows, Asks from both, the box\'s machine chip, and Settings Hold/version check', { timeout: 120000 }, async (t) => {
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
  // A project on each machine, for the empty chat's Project menu.
  assert.equal((await tA('createProject', { name: 'Server Project', work: { kind: 'p9' } })).status, 201);
  assert.equal((await tB('createProject', { name: 'Laptop Project', work: { kind: 'p9' } })).status, 201);
  const askA = await a1.tool('ask_user', { question: 'Deploy nightly to server?', options: ['Deploy', 'Hold'], ifNoAnswer: 'wait' });
  const askB = await b1.tool('ask_user', { question: 'Commit laptop branch?', options: ['Commit', 'Wait'], ifNoAnswer: 'wait' });

  const { server, browser } = await openDist(t);
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  try {
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));

  const saves = []; // every change a page sends to a machine's own record
  const record = (action, payload) => { if (action === 'machine' && Object.keys(payload ?? {}).length) saves.push(payload); };
  // One of the laptop's messages arrives as the error of a chat whose Codex is too old (the fake agent needs no Codex).
  const TOO_OLD = 'Codex 0.150.0 is too old for P9, which needs 0.180.0 or newer.';
  const tooOld = (r) => ({ ...r, body: { ...r.body, ...(Array.isArray(r.body?.events) && { events: r.body.events.map((e) => e.type === 'user' && e.data?.text === TOO_OLD ? { ...e, type: 'error', data: { message: TOO_OLD } } : e) }) } });
  const wire = async (page) => {
  await page.clock.install();
  // The live poll is held 100 ms, not 8 s: `clockUntil` moves the page's clock on faster than the daemons'.
  const brief = (payload) => payload?.wait ? { ...payload, wait: Math.min(payload.wait, 100) } : payload;
  await page.exposeFunction('__p9Primary', (action, payload) => { record(action, payload); return tA(action, brief(payload)); });
  await page.exposeFunction('__p9Peer', (address, action, payload) => {
    record(action, payload);
    payload = brief(payload);
    if (address === 'https://laptop.tailnet.ts.net') return wire.laptopGone ? { status: 503, body: { error: 'daemon-unavailable' } } : tB(action, payload).then(tooOld);
    if (address === 'https://old.tailnet.ts.net' && action === 'machine') return { status: 404, body: { error: 'not-found' } };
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
      usage: async () => ({ status: 200, body: { contexts: [], limits: { claude: { fiveHour: { usedPercent: 40, resetsAt: Date.now() + 9e6 }, sevenDay: { usedPercent: 20, resetsAt: Date.now() + 36e7 } } } } }),
    };
  });
  };
  await wire(page);

  // 1. Single-machine load: no machine icon on sidebar rows.
  const url = `http://127.0.0.1:${server.address().port}/next/`;
  await page.goto(url);
  await page.locator('[data-slot="sidebar-thread"]', { hasText: 'Server monitoring' }).waitFor({ timeout: 20000 });
  assert.equal(await page.locator('[data-slot="thread-machine"]').count(), 0, 'single machine draws no machine icons');
  await page.locator('[data-slot="sidebar-thread"]', { hasText: 'Nightly backup check' }).click();
  await page.locator('[data-slot="chat-dock"] textarea').first().waitFor();
  assert.equal(await page.locator('[data-slot="machine-chip"]').count(), 0, 'single machine draws no machine chip');

  // 2. Multi-machine load: save Work Laptop, Old Box (plus a constructor icon slug to test prototype fallback) and Attic Box, which
  // does not answer, in client storage and reload.
  await page.evaluate((key) => {
    localStorage.setItem(key, JSON.stringify([
      { id: 'laptop', address: 'https://laptop.tailnet.ts.net', name: 'Work Laptop', kind: 'laptop', icon: 'laptop' },
      { id: 'old', address: 'https://old.tailnet.ts.net', name: 'Old Box', kind: 'desktop', icon: 'constructor' },
      { id: 'attic', address: 'https://attic.tailnet.ts.net', name: 'Attic Box', kind: 'desktop', icon: 'monitor' },
    ]));
  }, MACHINES_STORAGE_KEY);
  await page.reload();

  const rowServer = page.locator('[data-slot="sidebar-thread"]', { hasText: 'Server monitoring' });
  const rowLaptop = page.locator('[data-slot="sidebar-thread"]', { hasText: 'Laptop UI polish' });
  await rowServer.waitFor({ timeout: 20000 });
  await rowLaptop.waitFor({ timeout: 20000 });

  // Both rows show their muted machine names instead of symbols.
  const serverName = rowServer.locator('[data-slot="thread-machine"]');
  const laptopName = rowLaptop.locator('[data-slot="thread-machine"]');
  await serverName.waitFor({ timeout: 10000 });
  await laptopName.waitFor({ timeout: 10000 });
  assert.equal((await serverName.textContent())?.trim(), 'Home Server');
  assert.equal((await laptopName.textContent())?.trim(), 'Work Laptop');
  assert.equal(await serverName.locator('svg').count(), 0);
  assert.match(await serverName.getAttribute('class') ?? '', /text-muted-foreground/);
  assert.doesNotMatch(await serverName.getAttribute('class') ?? '', /text-(red|orange|green|teal|sky|violet|pink)-/);

  // Asks from both machines show in the Asks panel; answering the laptop Ask delivers to Daemon B.
  // A harmless chat behind the panel: the other chats' transcripts hold the MCP env, which must stay out of the shots.
  const showChat = async () => {
    await page.locator('[data-slot="sidebar-thread"]', { hasText: 'Nightly backup check' }).click();
    await page.locator('[data-slot="thread-title"]', { hasText: 'Nightly backup check' }).first().waitFor();
  };
  // The card's plan lines stay from one machine's chat to the other's and back.
  const plan = page.locator('[data-slot="workspace-panel"] [data-slot="usage-pace"]');
  for (const [row, title] of [[rowServer, 'Server monitoring'], [rowLaptop, 'Laptop UI polish'], [rowServer, 'Server monitoring']]) {
    await row.click();
    await page.locator('[data-slot="thread-title"]', { hasText: title }).first().waitFor();
    for (const line of [/^40% · /, /^20% · /]) await plan.getByText(line).waitFor({ timeout: 5000 });
  }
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

  // A chat on the laptop whose Codex is too old: Update here would update this computer's, so it names the laptop instead.
  const { body: { conversation: stale } } = await daemonCall(dB, '/chat', 'POST', { provider: 'claude' });
  await daemonCall(dB, `/chat/${stale}/prompt`, 'POST', { text: TOO_OLD });
  assert.equal((await tB('renameChat', { id: stale, title: 'Old Codex' })).status, 200);
  await page.locator('[data-slot="sidebar-thread"]', { hasText: 'Old Codex' }).click();
  await page.locator('[data-slot="chat-notice"]', { hasText: TOO_OLD + ' Update it from P9 on Work Laptop.' }).waitFor({ timeout: 15000 });
  assert.equal(await page.getByRole('button', { name: /^Update/ }).filter({ hasText: 'Codex' }).count(), 0);
  assert.equal((await tB('archiveChat', { id: stale, archived: true })).status, 200);
  await rowLaptop.click();

  // Settings, Skills, with the laptop's chat open: All projects is still this P9's, and the laptop's are picked by its name.
  // Browse shows this P9's folders, so it is not offered for the laptop; a typed path goes to the laptop.
  for (const [d, name] of [[dA, 'backup'], [dB, 'polish']]) {
    await mkdir(path.join(d.workspace, name));
    await writeFile(path.join(d.workspace, name, 'SKILL.md'), `---\ndescription: The ${name} steps.\n---\nSteps.\n`);
  }
  assert.equal((await tA('addSkill', { id: null, folder: path.join(dA.workspace, 'backup') })).status, 200);
  await page.locator('[data-slot="sidebar-footer-settings"]').click();
  const win = page.locator('[data-slot="settings-window"]'), skills = win.locator('[data-slot="project-skills"]');
  await win.getByRole('button', { name: 'Skills', exact: true }).click();
  await skills.getByText('The backup steps.').waitFor();
  await skills.getByRole('button', { name: 'Browse…' }).waitFor();
  await win.getByRole('button', { name: 'Skills for' }).click();
  await page.getByRole('menuitemradio', { name: 'Work Laptop: all projects' }).click();
  await skills.getByText('No skills yet.').waitFor();
  assert.equal(await skills.getByRole('button', { name: 'Browse…' }).count(), 0, 'Browse would show this P9\'s folders');
  await skills.getByRole('textbox', { name: 'Skill folder' }).fill(path.join(dB.workspace, 'polish'));
  await skills.getByRole('button', { name: 'Add skill' }).click();
  await page.getByRole('dialog', { name: 'polish' }).getByRole('button', { name: 'Switch on', exact: true }).click();
  await skills.locator('[data-slot="project-skill"][data-on]', { hasText: 'The polish steps.' }).waitFor();
  const kept = async (call) => (await call('skills', { id: null })).body.skills.map((s) => [s.name, s.on]);
  assert.deepEqual([await kept(tA), await kept(tB)], [[['backup', false]], [['polish', true]]]);
  for (const dark of [false, true]) {
    await page.evaluate((d) => document.documentElement.classList.toggle('dark', d), dark);
    await page.waitForTimeout(500);
    if (!process.env.GITHUB_ACTIONS) console.log(`P9_SHOT settings-skills-machine-${dark ? 'dark' : 'light'} ` + (await win.screenshot({ type: 'png' })).toString('base64'));
  }
  await page.keyboard.press('Escape');

  // The machine chip in the box. A started chat only says where it runs.
  const clean = async (pg) => {
    // The empty chat's folder line holds the test's temp folder: a stand-in for the shots, which must carry no test path.
    await pg.locator('[data-slot="chat-folder"] span.truncate').evaluateAll((els) => { for (const el of els) if (el.firstChild) el.firstChild.data = '~/workspace'; });
    assert.equal(await pg.getByText(/P9_MCP_TOKEN|\/tmp\/|\/run\/user\/|p9-(test|file)-/).count(), 0, 'no test path or MCP env on screen before the shots');
  };
  const shots = async (pg, name) => {
    for (const dark of [false, true]) {
      await pg.evaluate((d) => document.documentElement.classList.toggle('dark', d), dark);
      await pg.waitForTimeout(500);
      await pg.evaluate(() => Promise.allSettled(document.getAnimations().map((x) => x.finished))); // a colour change still running draws faded text
      await clean(pg); // right before each shot: a redraw puts the real folder back
      if (!process.env.GITHUB_ACTIONS) console.log(`P9_SHOT ${name}-${dark ? 'dark' : 'light'} ` + (await pg.screenshot({ type: 'png' })).toString('base64'));
    }
  };
  const listed = async (call) => (await call('list', {})).body.conversations.map((c) => c.id).sort();
  const emptyOn = async (call, before) => { let made = []; for (let i = 0; i < 50 && made.length !== 1; i++) { made = (await listed(call)).filter((id) => !before.includes(id)); if (made.length !== 1) await page.waitForTimeout(200); } return made; };
  const dock = page.locator('[data-slot="chat-dock"]'), chip = dock.locator('[data-slot="machine-chip"]'), box = dock.locator('textarea').first();
  const choice = (pg, name) => pg.getByRole('menuitemradio', { name });
  // A machine that does not answer reads "Connecting…" until its tries run out; the rows are read only after that.
  const unreachable = (pg) => clockUntil(pg, 'Attic Box Offline', () => choice(pg, 'Attic Box').filter({ hasText: 'Offline' }).isVisible());
  await showChat();
  await chip.waitFor({ timeout: 15000 });
  assert.deepEqual([await chip.evaluate((el) => el.tagName), (await chip.innerText()).trim()], ['SPAN', 'Home Server'], 'a started chat only says where it runs');
  assert.doesNotMatch(await chip.locator('svg').first().getAttribute('class'), /text-(red|orange|green|teal|sky|violet|pink|blue)-/, 'the chip is mono');
  await shots(page, 'machine-chip-started');

  // New chat starts on this page's own machine, and its chip is a menu of every machine.
  const [onA, onB] = [await listed(tA), await listed(tB)];
  await page.getByRole('button', { name: 'New chat', exact: true }).first().click();
  const welcome = page.locator('[data-slot="chat-welcome"]');
  await welcome.waitFor({ timeout: 15000 });
  await page.waitForFunction(() => document.querySelector('[data-slot="chat-dock"] [data-slot="machine-chip"]')?.tagName === 'BUTTON');
  assert.equal((await chip.innerText()).trim(), 'Home Server');
  const [emptyA] = await emptyOn(tA, onA);
  assert.ok(emptyA, 'New chat made a chat on this page\'s own machine');
  await welcome.locator('[data-slot="chat-folder"] button').waitFor(); // its folder can be picked here
  await box.fill('Draft that follows the machine');
  await shots(page, 'machine-chip-new-chat');
  await chip.click();
  // Every machine is listed; one that cannot take the chat says why and cannot be picked.
  await choice(page, 'Work Laptop').waitFor();
  await unreachable(page);
  assert.deepEqual(await page.getByRole('menuitemradio').evaluateAll((els) => els.map((el) => [el.innerText.replace(/\s+/g, ' ').trim(), el.getAttribute('aria-checked'), el.hasAttribute('data-disabled')])), [
    ['Home Server', 'true', false], ['Work Laptop', 'false', false],
    ['Old Box too old: update first, then connect', 'false', true], ['Attic Box Offline', 'false', true]]);
  await shots(page, 'machine-chip-menu');
  await choice(page, 'Attic Box').dispatchEvent('click');
  assert.deepEqual(await listed(tB), onB, 'a machine that cannot be picked starts nothing');
  // The pick starts the chat again on the laptop: the draft goes along and this machine's empty chat is gone.
  await choice(page, 'Work Laptop').click();
  await page.waitForFunction(() => document.querySelector('[data-slot="chat-dock"] [data-slot="machine-chip"]')?.textContent?.trim() === 'Work Laptop');
  const [emptyB] = await emptyOn(tB, onB);
  assert.ok(emptyB, 'the chat is on the laptop');
  assert.equal(await box.inputValue(), 'Draft that follows the machine');
  for (let i = 0; i < 50 && (await listed(tA)).includes(emptyA); i++) await page.waitForTimeout(200);
  assert.deepEqual(await listed(tA), onA, 'the empty chat left this machine');
  // The folder picker shows this page's own machine's folders, so the laptop's chat has no folder button; its Project
  // menu lists the laptop's projects only.
  await welcome.locator('[data-slot="chat-folder"]').waitFor();
  assert.equal(await welcome.locator('[data-slot="chat-folder"] button').count(), 0, 'no folder button on a linked machine\'s chat');
  await welcome.locator('[data-slot="chat-project"] button').click();
  await page.getByRole('menuitem', { name: 'New project…' }).waitFor();
  assert.deepEqual((await page.getByRole('menuitem').allInnerTexts()).map((x) => x.trim()), ['Laptop Project', 'New project…']);
  await page.keyboard.press('Escape');
  // A send there goes to the laptop, and the chip is no longer a menu.
  await box.fill('Which machine is this?');
  await box.press('Enter');
  // The laptop has a skill, so its agent's first message opens with the skills note and the echo quotes that too.
  await page.locator('[data-slot="thread-messages"]', { hasText: /echo:[\s\S]*Which machine is this\?/ }).waitFor({ timeout: 20000 });
  await page.waitForFunction(() => document.querySelector('[data-slot="chat-dock"] [data-slot="machine-chip"]')?.tagName === 'SPAN');
  assert.equal((await chip.innerText()).trim(), 'Work Laptop');
  // The pick is kept on this device: the next New chat starts on the laptop too.
  await page.getByRole('button', { name: 'New chat', exact: true }).first().click();
  await page.waitForFunction(() => { const c = document.querySelector('[data-slot="chat-dock"] [data-slot="machine-chip"]'); return c?.tagName === 'BUTTON' && c.textContent.trim() === 'Work Laptop'; });
  assert.equal((await emptyOn(tB, [...onB, emptyB])).length, 1, 'the next New chat is on the laptop');
  assert.deepEqual(await listed(tA), onA, 'nothing was made on this machine');

  // Settings > Remote Connect > Your machines: Hold keeps a machine out of new-chat choices. Over the harmless chat (see the Asks shots).
  await showChat();
  await page.locator('[data-slot="sidebar-footer-settings"]').click();
  await page.getByRole('button', { name: 'Remote Connect' }).click();
  await machinesSection.waitFor({ timeout: 10000 });
  const holdBox = (name) => machinesSection.getByRole('checkbox', { name: `Hold ${name}` });
  assert.equal(await machinesSection.getByText('Coming soon').count(), 0);
  assert.deepEqual(saves, [], 'nothing saved to a machine\'s record yet');
  await holdBox('Work Laptop').click();
  await page.waitForFunction(() => document.querySelector('[role="checkbox"][aria-label="Hold Work Laptop"]')?.getAttribute('aria-checked') === 'true');
  assert.deepEqual(saves, [{ hold: true }]);
  assert.equal((await tB('machine', {})).body.hold, true);
  assert.equal(await holdBox('Home Server').getAttribute('aria-checked'), 'false');
  await shots(page, 'o524-settings-machines');
  await page.keyboard.press('Escape');
  // On hold, the picked laptop is passed over: New chat starts on this page's own machine, and the chip says why the laptop is out.
  const heldA = await listed(tA), heldB = await listed(tB);
  await page.getByRole('button', { name: 'New chat', exact: true }).first().click();
  await page.waitForFunction(() => { const c = document.querySelector('[data-slot="chat-dock"] [data-slot="machine-chip"]'); return c?.tagName === 'BUTTON' && c.textContent.trim() === 'Home Server'; });
  assert.equal((await emptyOn(tA, heldA)).length, 1);
  assert.deepEqual(await listed(tB), heldB);
  await chip.click();
  await choice(page, 'Work Laptop').waitFor();
  assert.deepEqual(await choice(page, 'Work Laptop').evaluate((el) => [el.innerText.replace(/\s+/g, ' ').trim(), el.hasAttribute('data-disabled')]), ['Work Laptop On hold', true]);
  await shots(page, 'machine-chip-menu-held');
  await page.keyboard.press('Escape');
  // Hold off again: the laptop can be picked.
  await page.locator('[data-slot="sidebar-footer-settings"]').click();
  await page.getByRole('button', { name: 'Remote Connect' }).click();
  await holdBox('Work Laptop').click();
  await page.waitForFunction(() => document.querySelector('[role="checkbox"][aria-label="Hold Work Laptop"]')?.getAttribute('aria-checked') === 'false');
  assert.deepEqual(saves, [{ hold: true }, { hold: false }]);
  await page.keyboard.press('Escape');
  await chip.click();
  assert.equal(await choice(page, 'Work Laptop').evaluate((el) => el.hasAttribute('data-disabled')), false);
  // The laptop stops answering after the list said it was connected: the chip says so, it cannot be picked, and New chat
  // starts on this page's own machine. Once it answers again it can be picked.
  wire.laptopGone = true;
  const laptopSays = async (words, off) => { const row = choice(page, 'Work Laptop'); return await row.isVisible() && await row.evaluate((el, [words, off]) => el.innerText.replace(/\s+/g, ' ').trim() === words && el.hasAttribute('data-disabled') === off, [words, off]); };
  await clockUntil(page, 'Work Laptop Offline', () => laptopSays('Work Laptop Offline', true));
  // Past its failed checks P9 gives the laptop up and its chats leave the list: the chip and its menu stay, and say the same.
  await clockUntil(page, 'its chats gone', async () => !await rowLaptop.count());
  assert.ok(await laptopSays('Work Laptop Offline', true));
  assert.equal((await chip.innerText()).trim(), 'Home Server');
  await shots(page, 'machine-chip-menu-offline');
  await page.keyboard.press('Escape');
  const goneA = await listed(tA), goneB = await listed(tB);
  await page.getByRole('button', { name: 'New chat', exact: true }).first().click();
  assert.equal((await emptyOn(tA, goneA)).length, 1, 'New chat passes over a machine that stopped answering');
  wire.laptopGone = false;
  assert.deepEqual(await listed(tB), goneB);
  await chip.click();
  await clockUntil(page, 'Work Laptop back', () => laptopSays('Work Laptop', false));
  await page.keyboard.press('Escape');

  // The same chip on a phone: on the new-chat screen, inside the box's row, with a menu that fits the screen.
  const touch = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  touch.on('pageerror', (e) => errors.push(e.message));
  await wire(touch);
  await touch.addInitScript(([key, list]) => localStorage.setItem(key, list), [MACHINES_STORAGE_KEY, await page.evaluate((key) => localStorage.getItem(key), MACHINES_STORAGE_KEY)]);
  await touch.goto(url);
  await touch.getByRole('button', { name: 'Open threads sidebar' }).click({ timeout: 20000 });
  const phoneA = await listed(tA), phoneB = await listed(tB);
  await touch.getByRole('button', { name: 'New chat', exact: true }).first().click();
  const tchip = touch.locator('[data-slot="chat-dock"] [data-slot="machine-chip"]');
  await touch.waitForFunction(() => { const c = document.querySelector('[data-slot="chat-dock"] [data-slot="machine-chip"]'); return c?.tagName === 'BUTTON' && c.textContent.trim() === 'Home Server'; }, null, { timeout: 20000 });
  assert.equal((await emptyOn(tA, phoneA)).length, 1);
  const inside = (el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight; };
  assert.ok(await tchip.evaluate(inside), 'the chip is on the phone\'s new-chat screen');
  assert.ok(await touch.locator('[data-slot="chat-dock"]').evaluate((el) => el.scrollWidth <= el.clientWidth + 1), 'the box\'s row does not run off the phone');
  await shots(touch, 'machine-chip-phone-new-chat');
  await tchip.tap();
  await choice(touch, 'Work Laptop').waitFor();
  assert.ok(await touch.locator('[data-slot="dropdown-menu-content"]').evaluate(inside), 'the menu fits the phone');
  await unreachable(touch);
  assert.deepEqual(await touch.getByRole('menuitemradio').evaluateAll((els) => els.map((el) => [el.innerText.replace(/\s+/g, ' ').trim(), el.hasAttribute('data-disabled')])), [
    ['Home Server', false], ['Work Laptop', false], ['Old Box too old: update first, then connect', true], ['Attic Box Offline', true]]);
  await shots(touch, 'machine-chip-phone-menu');
  await choice(touch, 'Work Laptop').tap();
  await touch.waitForFunction(() => document.querySelector('[data-slot="chat-dock"] [data-slot="machine-chip"]')?.textContent?.trim() === 'Work Laptop');
  assert.equal((await emptyOn(tB, phoneB)).length, 1, 'the phone\'s pick made the chat on the laptop');
  for (let i = 0; i < 50 && (await listed(tA)).length !== phoneA.length; i++) await touch.waitForTimeout(200);
  assert.deepEqual(await listed(tA), phoneA, 'the empty chat left this machine');
  // Hold on the phone ticks and saves, as on the desktop.
  await touch.getByRole('button', { name: 'Open threads sidebar' }).click();
  await touch.locator('[data-slot="sidebar-footer-settings"]').click();
  await touch.getByRole('button', { name: 'Remote Connect' }).click();
  await touch.getByRole('checkbox', { name: 'Hold Work Laptop' }).tap();
  await touch.waitForFunction(() => document.querySelector('[role="checkbox"][aria-label="Hold Work Laptop"]')?.getAttribute('aria-checked') === 'true');
  assert.equal((await tB('machine', {})).body.hold, true);
  assert.equal(await touch.locator('[data-slot="machine-hold-soon"]').count(), 0);
  // Tight space on the phone: a long machine name and a long model label are both cut short, the machine's icon stays,
  // and nothing leaves the row or sits on something else.
  const long = 'Basement Rack Server Number Two';
  await tA('machine', { name: long });
  await touch.reload();
  const row = () => touch.locator('[data-slot="chat-dock"]').evaluate((el) => {
    const c = el.querySelector('[data-slot="machine-chip"]'), name = c.querySelector('span.truncate'), model = el.querySelector('[data-slot="model-menu-trigger"]'), label = model.querySelector('span');
    const at = (x) => x.getBoundingClientRect(), cr = at(c), mr = at(model), ir = at(c.querySelector('svg'));
    return { name: name.scrollWidth > name.clientWidth, label: label.scrollWidth > label.clientWidth, first: name.clientWidth < label.clientWidth, icon: ir.width > 0 && ir.left >= cr.left && ir.right <= at(name).left,
      apart: cr.right <= mr.left || cr.bottom <= mr.top, on: cr.left >= 0 && mr.right <= innerWidth && el.scrollWidth <= el.clientWidth + 1 };
  });
  const longChip = (tag) => touch.waitForFunction(([tag, long]) => { const c = document.querySelector('[data-slot="chat-dock"] [data-slot="machine-chip"]'); return c?.tagName === tag && c.textContent.trim() === long; }, [tag, long], { timeout: 20000 });
  await touch.getByRole('button', { name: 'Open threads sidebar' }).click({ timeout: 20000 });
  await touch.getByText('Nightly backup check', { exact: true }).first().click();
  await longChip('SPAN');
  await touch.waitForFunction(() => document.querySelector('[data-slot="chat-dock"] [data-slot="model-menu-trigger"]')?.textContent.includes('Default (recommended)'), null, { timeout: 20000 });
  // The name gives way first: the model's label keeps more of the row than the machine's name.
  assert.deepEqual(await row(), { name: true, label: true, first: true, icon: true, apart: true, on: true });
  await shots(touch, 'machine-chip-phone-tight-started');
  // The same on an empty chat, where the chip also has its arrow. The laptop is still on hold: the menu says so.
  await touch.getByRole('button', { name: 'Open threads sidebar' }).click();
  await touch.getByRole('button', { name: 'New chat', exact: true }).first().click();
  await longChip('BUTTON');
  // A short model label leaves the name its room, so here the name is the wider of the two.
  assert.deepEqual({ ...await row(), label: true }, { name: true, label: true, first: false, icon: true, apart: true, on: true });
  await shots(touch, 'machine-chip-phone-tight-new-chat');
  await tchip.tap();
  await choice(touch, 'Work Laptop').waitFor();
  assert.deepEqual(await choice(touch, 'Work Laptop').evaluate((el) => [el.innerText.replace(/\s+/g, ' ').trim(), el.hasAttribute('data-disabled')]), ['Work Laptop On hold', true]);
  assert.ok(await touch.locator('[data-slot="dropdown-menu-content"]').evaluate(inside), 'the menu with the long name fits the phone');
  await shots(touch, 'machine-chip-phone-menu-held');
  await touch.close();

  assert.deepEqual(errors, []);
  } finally {
    tA.close();
    tB.close();
    await page.close().catch(() => {});
  }
});

// A sprint of a linked machine's project: every call of its screens goes to that machine, none to the one that served the page.
test('/next UI: a linked machine\'s sprint is set up, watched and closed on that machine', { timeout: 120000 }, async (t) => {
  const dA = await startAgentDaemon(t), dB = await startAgentDaemon(t);
  const tA = socketTransport(dA), tB = socketTransport(dB);
  await tA('machine', { name: 'Home Server', kind: 'server' });
  await tB('machine', { name: 'Work Laptop', kind: 'laptop' });
  const pid = (await tB('createProject', { name: 'Rig Project', work: { kind: 'p9' } })).body.project.id;
  const made = await tB('newSprint', { id: pid, title: 'Ship it' });
  assert.equal(made.status, 201, JSON.stringify(made.body));
  const lead = made.body.sprint;
  const { body: { conversation: chat } } = await daemonCall(dB, '/chat', 'POST', { provider: 'claude', project: pid });
  assert.equal((await tB('renameChat', { id: chat, title: 'Laptop work' })).status, 200);

  // Once started (its work is not the point here), what the machine answers for a running sprint, then a closed one with a copy to save.
  let started = false, closed = null, applied = false;
  const asked = { a: [], b: [] };
  const status = () => ({ sprint: { id: lead, title: 'Ship it' }, closed, paused: false, done: { merged: 0, ticked: 1, total: 1 }, running_ms: 1000, items: [], phases: [], scripts: { running: 0, waiting: 0 }, prs_per_hour: null, spent: null, budget: null,
    owner: { total: 1, done: 0, items: [{ id: 'O1v', text: 'O1v: a look', done: false }] },
    workers: [{ chat, key: 'w1', title: 'w1', provider: 'claude', state: 'idle', context: null, work: null, task: null, verdict: null, look: { git: null, notes: null, reply: null } }],
    copy: closed && (applied ? { applied: true, lines: [], written: ['a.txt'], rolledBack: [], left: [] } : { applied: false, source: '/work/rig', changes: [{ path: 'a.txt', status: 'A' }], left: [], shown: 'd1' }) });
  const peer = async (action, payload) => {
    asked.b.push(action);
    if (action === 'startSprint') { started = true; return { status: 200, body: { chats: [{ key: 'w1', id: chat }] } }; }
    if (started && action === 'project') {
      const r = await tB(action, payload);
      for (const sp of r.body.project.sprints) Object.assign(sp, { prep: false, started: { at: 1, by: 'owner' }, ...(closed && { closed }) });
      return r;
    }
    if (action === 'sprintStatus') return { status: 200, body: status() };
    if (action === 'closeSprint') { closed = { at: 2, by: 'owner' }; return { status: 200, body: {} }; }
    if (action === 'sprintApply') { applied = true; return { status: 200, body: {} }; }
    if (['ownerDone', 'note', 'pauseSprint', 'cleanSprint'].includes(action)) return { status: 200, body: { removed: [], kept: [] } };
    if (action === 'sprintCopies') return { status: 200, body: { copies: [{ id: lead, source: '/work/rig', applied }] } };
    if (action === 'sprintClose') return { status: 404, body: { error: 'not-applied' } };
    if (action === 'sprintPreview') return { status: 200, body: { changes: [{ path: 'a.txt', status: 'A' }], left: [], shown: 'd1' } };
    return tB(action, payload);
  };

  const { server, browser } = await openDist(t);
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  try {
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.exposeFunction('__p9Primary', (action, payload) => { asked.a.push(action); return tA(action, payload); });
    await page.exposeFunction('__p9Peer', (_address, action, payload) => peer(action, payload));
    await page.addInitScript((key) => {
      localStorage.setItem(key, JSON.stringify([{ id: 'laptop', address: 'https://laptop.tailnet.ts.net', name: 'Work Laptop', kind: 'laptop', icon: 'laptop' }]));
      window.p9 = {
        version: '0.2.0',
        mission: async () => ({ status: 200, body: { queue: [] } }),
        chat: (action, payload) => window.__p9Primary(action, payload),
        machineChat: (address, action, payload) => window.__p9Peer(address, action, payload),
      };
    }, MACHINES_STORAGE_KEY);
    await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
    const slot = (name) => page.locator(`[data-slot="${name}"]`), reached = (action) => waitFor(() => asked.b.includes(action), action + ' reaches the linked machine');
    await page.locator('[data-slot="sidebar-thread"]', { hasText: 'Laptop work' }).click({ timeout: 20000 });
    await page.getByTitle("Open this project's page").click();

    // Folder sprints on its page, then Sprint Setup: its switch, its scripts and Start.
    await slot('folder-sprint').click();
    await slot('folder-sprint-review').locator('[data-slot="copy-ask"]').waitFor();
    await slot('folder-sprint-review').getByRole('button', { name: 'No' }).click();
    await slot('project-sprint').click();
    await slot('sprint-merge').getByRole('checkbox').click();
    await reached('standingMerge');
    await waitFor(async () => (await tB('project', { id: pid })).body.project.sprints[0].merge, 'the linked machine keeps the switch');
    await slot('sprint-setup').getByRole('button', { name: 'Sprint scripts' }).click();
    await reached('scriptLibrary');
    await slot('sprint-scripts').waitFor();
    await page.keyboard.press('Escape');
    await slot('sprint-scripts').waitFor({ state: 'detached' });
    await slot('sprint-start').click();
    await reached('startSprint');

    // Its Sprint page: status, a chat's note, your item, Pause, Clean up, Close, and the yes for its folder.
    const sprint = slot('sprint-page');
    await sprint.waitFor({ timeout: 15000 });
    await sprint.locator('[data-slot="sprint-chat"]').first().waitFor();
    await sprint.locator('[data-slot="sprint-pause"]').click();
    await reached('pauseSprint');
    await sprint.getByRole('button', { name: 'Close sprint' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Close sprint' }).click();
    await sprint.locator('[data-slot="sprint-closed"]').waitFor();
    await sprint.getByRole('button', { name: 'Yes, save to my folder' }).click();
    await sprint.locator('[data-copy="applied"]').waitFor();
    for (const action of ['sprintCopies', 'sprintPreview', 'sprintClose', 'sprintStatus', 'closeSprint', 'sprintApply']) assert.ok(asked.b.includes(action), action);
    assert.deepEqual(asked.a.filter((action) => /sprint|script|standingMerge|ownerDone|note$/i.test(action)), [], 'the machine that served the page is asked about none of it');
    assert.deepEqual(errors, []);
  } finally {
    tA.close();
    tB.close();
    await page.close().catch(() => {});
  }
});
});

test('a new chat for a named project starts on the machine that project is on and opens; one refused there says why', async () => {
  const made = [], store = (name, project) => { const chats = []; let active = null, error = null; return { start() { return this; }, stop() {}, subscribe: () => () => {}, allOpenAsks: () => [],
    getState: () => ({ chats, activeChatId: active, projects: [{ id: project }], archivedProjects: [], openAsks: [], live: { error } }), selectChat: (id) => { active = id; return true; },
    addChat: async (o) => { if (o.agent === 'none') { error = 'No such agent.'; return null; } made.push([name, o]); const id = name + made.length; chats.push({ id }); if (!o.quiet) active = id; return id; } }; };
  const machines = [{ id: 'here', local: true, status: 'connected' }, { id: 'far', status: 'connected' }];
  const multi = createMultiStore(store('here', 'p-here'), { primary: () => machines[0], list: () => machines, get: (id) => machines.find((m) => m.id === id), transportOf: () => () => {}, subscribe: () => () => {},
    connectable: () => machines, picked: () => null, pick() {} },
    { createStore: () => store('far', 'p-far') });
  const now = () => { const s = multi.getState(); return [s.activeChatId, s.live.error]; };
  assert.equal(await multi.addChat({ projectId: 'p-here' }), 'here1');
  assert.equal(await multi.addChat({ projectId: 'p-far', quiet: true }), 'far2');
  assert.deepEqual(now(), ['here1', null]); // quiet: the chat showing stays
  assert.equal(await multi.addChat({ projectId: 'p-far', agent: 'none' }), null);
  assert.deepEqual(now(), ['here1', 'No such agent.']);
  assert.equal(await multi.addChat({ projectId: 'p-far', title: 'Work' }), 'far3');
  assert.equal(now()[0], 'far3');
  assert.deepEqual(made.map(([name]) => name), ['here', 'far', 'far']);
  assert.equal(await multi.addChat({}), 'here4'); // no project and no pick: this page's own machine, whichever chat is showing
  assert.equal(now()[0], 'here4');
});

// Two machines' real live stores, one Codex chat on each, and one plan reading: this machine's.
async function twoMachines(t, limits) {
  const agents = { status: 200, body: { agents: [{ id: 'codex', name: 'Codex', modes: [] }, { id: 'claude', name: 'Claude', modes: [] }] } };
  const daemon = (id) => { const b = bridge({ list: [{ id, provider: 'codex', title: 'Chat', folder: '/w', project: null, created: T0, used: T0, state: 'idle' }],
    history: [ev(1, id, 'user', { text: 'Read the deploy log' }), chunk(2, id, 'It deployed at nine.'), ev(3, id, 'turn-end', { stopReason: 'end_turn' })], act: (action) => action === 'agents' ? agents : null }); t.after(() => b.push()); return b.bridge; };
  const usage = async () => ({ status: 200, body: { limits, contexts: [] } }), far = daemon(B);
  const machines = [{ id: 'here', local: true, name: 'Here', status: 'connected' }, { id: 'far', name: 'Far', status: 'connected' }];
  let changed;
  const multi = createMultiStore(createLiveStore(createFakeStore(), daemon(A), 5000, undefined, usage).start(), { primary: () => machines[0], list: () => machines, get: (id) => machines.find((m) => m.id === id), transportOf: () => far, subscribe: (fn) => { changed = fn; return () => {}; },
    connectable: () => machines, picked: () => null, pick() {} }, { usage, sendCap: 5000 });
  t.after(() => multi.stop());
  const open = async (id) => { multi.selectChat(id); await until(multi, (s) => s.activeChatId === id && s.chats.find((c) => c.id === id)?.messages.length && s.agents.length === 2); };
  await until(multi, (s) => s.chats.length === 2);
  await open(A);
  return { multi, open, link: (status) => { machines[1].status = status; changed(); }, lines: () => multi.getState().usage.windows.map((w) => w.label + ' ' + w.usedPercent), claudeOff: () => !!multi.getState().agents.find((a) => a.id === 'claude').off };
}
const planRow = (used) => ({ fiveHour: { usedPercent: used, resetsAt: Date.now() + 9e6 }, sevenDay: { usedPercent: 10, resetsAt: Date.now() + 36e7 } });

test('the card keeps this machine\'s plan lines on a linked machine\'s chat, back again, and after that machine drops out', { timeout: 30000 }, async (t) => {
  const { multi, open, link, lines } = await twoMachines(t, { codex: planRow(40), signedOut: [] });
  const off = multi.watchUsage(), want = ['5h 40', '7d 10'];
  await until(multi, () => lines().length === 2);
  assert.deepEqual(lines(), want);
  await open(B); assert.deepEqual(lines(), want, 'the linked machine\'s chat');
  link('offline'); await open(A); assert.deepEqual(lines(), want, 'the linked machine dropped out');
  link('connected'); await until(multi, (s) => s.chats.length === 2);
  await open(B); assert.deepEqual(lines(), want, 'linked again');
  await open(A); assert.deepEqual(lines(), want, 'back');
  off();
});

for (const [what, limits] of Object.entries({ 'is signed out of': { signedOut: ['claude'] }, 'has used up': { claude: planRow(100), signedOut: [] } })) {
  test(`a linked machine's chat can switch to an agent whose plan this machine ${what}: that machine decides`, { timeout: 30000 }, async (t) => {
    const { multi, open, lines, claudeOff } = await twoMachines(t, { codex: planRow(40), ...limits });
    const off = multi.watchUsage();
    await until(multi, () => claudeOff()); // this machine's own chat: Claude is greyed out
    await open(B);
    await new Promise((r) => setTimeout(r, 100)); // time for a read by the linked chat's store, which none makes
    assert.deepEqual(lines(), ['5h 40', '7d 10']);
    assert.equal(claudeOff(), false);
    off();
  });
}

test('/next: a phone\'s card shows the plan lines on a linked machine\'s chat', { timeout: 60000 }, async (t) => {
  const { server, browser } = await openDist(t);
  const origin = `http://127.0.0.1:${server.address().port}`;
  const peer = { id: randomUUID(), name: 'Maple Server', address: 'https://maple.example.test', protocol: 1 };
  const daemon = (id, title) => { const b = bridge({ list: [{ id, provider: 'claude', title, folder: '/w', project: null, created: T0, used: T0, state: 'idle' }], projects: [],
    history: [ev(1, id, 'user', { text: title + ' asked' }), chunk(2, id, title + ' answered'), ev(3, id, 'turn-end', { stopReason: 'end_turn' })] }); t.after(() => b.push()); return b.bridge; };
  const here = daemon(A, 'Cedar chat'), far = daemon(B, 'Maple chat');
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, colorScheme: 'dark' });
  await page.addInitScript(([key, linked]) => { localStorage.setItem(key, JSON.stringify([linked])); sessionStorage.setItem('p9-csrf', 'test-csrf'); }, [MACHINES_STORAGE_KEY, peer]);
  await page.route(origin + '/next/', async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, body: (await response.text()).replace(/<head[^>]*>/, (head) => head + '<meta name="p9-remote" content="1">') });
  });
  await page.route(/\/(machine|usage|chat(?:\/events)?|machines\/pass-for|auth\/pass)(?:\?|$)/, async (route) => {
    const url = new URL(route.request().url()), q = url.searchParams, remote = url.origin === peer.address, ask = remote ? far : here;
    const headers = { 'access-control-allow-origin': origin, 'access-control-allow-credentials': 'true', 'access-control-allow-methods': 'GET, POST, OPTIONS', 'access-control-allow-headers': 'content-type, x-p9-csrf, x-p9-op' };
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
    const n = (k) => q.has(k) ? Number(q.get(k)) : undefined;
    const r = await ({
      '/machine': () => ({ status: 200, body: remote ? peer : { id: 'cedar', name: 'Cedar Desk', protocol: 1 } }),
      // The linked machine is never asked: its plan is not what the card shows.
      '/usage': () => remote ? { status: 500, body: {} } : { status: 200, body: { limits: { claude: planRow(40), signedOut: [] }, contexts: [] } },
      '/machines/pass-for': () => ({ status: 200, body: { pass: 'test-pass', origin: peer.address } }),
      '/auth/pass': () => ({ status: 200, body: { csrf: 'test-peer-csrf' } }),
      '/chat': () => ask('list', {}),
      '/chat/events': () => ask('events', { after: n('after'), wait: n('wait'), only: q.has('only') ? q.get('only').split(',').filter(Boolean) : undefined, tail: n('tail'), until: n('until') }),
    })[url.pathname]();
    await route.fulfill({ headers, status: r.status, json: r.body }).catch(() => {}); // a poll still out when the page closes
  });
  await page.goto(origin + '/next/');
  const plan = page.locator('[data-slot="workspace-panel"] [data-slot="usage-pace"]');
  for (const title of ['Cedar chat', 'Maple chat']) {
    await page.getByRole('button', { name: 'Open threads sidebar', exact: true }).click();
    await page.getByRole('dialog', { name: 'Chats' }).locator('[data-slot="sidebar-thread"]', { hasText: title }).click();
    await page.getByText(title + ' answered', { exact: true }).waitFor({ timeout: 15000 });
    await page.getByRole('button', { name: 'Open workspace panels', exact: true }).click();
    for (const line of [/^40% · /, /^10% · /]) await plan.getByText(line).waitFor({ timeout: 10000 });
    await page.keyboard.press('Escape');
    await plan.waitFor({ state: 'detached' });
  }
  await page.close();
});

test('an earlier chat nobody opened on a linked machine is among the merged ones, with its machine, and opens there', () => {
  const store = (name, past) => { let active = name + '1'; return { start() { return this; }, stop() {}, subscribe: () => () => {}, allOpenAsks: () => [], selectChat: (id) => { active = id; return true; },
    getState: () => ({ chats: [{ id: name + '1' }], past, activeChatId: active, projects: [], archivedProjects: [], openAsks: [], live: {} }) }; };
  const machines = [{ id: 'here', local: true, name: 'Here', status: 'connected' }, { id: 'far', name: 'Far', status: 'connected' }];
  const multi = createMultiStore(store('here', []), { primary: () => machines[0], list: () => machines, get: (id) => machines.find((m) => m.id === id), transportOf: () => () => {}, subscribe: () => () => {},
    connectable: () => machines, picked: () => null, pick() {} }, { createStore: () => store('far', [{ id: 'old', title: 'Fix the cart' }]) });
  assert.deepEqual(multi.getState().past, [{ id: 'old', title: 'Fix the cart', machineId: 'far', machineName: 'Far' }]);
  assert.ok(!multi.getState().chats.some((c) => c.id === 'old'), 'not in the list');
  multi.selectChat('old');
  assert.equal(multi.getState().activeChatId, 'old');
});

test('O524: New chat with no project starts on the machine picked in the box, and a pick on an empty chat starts it again there', async () => {
  const made = [], dropped = [], kept = new Map();
  const store = (name) => { const chats = []; let active = null; const st = { refuse: false, chats, start() { return st; }, stop() {}, subscribe: () => () => {}, allOpenAsks: () => [],
    getState: () => ({ chats, activeChatId: active, projects: [], archivedProjects: [], openAsks: [], live: { error: st.said ?? null, offline: !!st.down, ready: !st.unread } }), selectChat: (id) => { active = id; return true; },
    // As the real store: a quiet refusal shows nothing itself, and its reason is asked for (newWhy).
    startable: () => [{ id: name === 'here' ? 'claude' : 'codex', name }], newWhy: () => st.refuse ? 'No such agent.' : null,
    addChat: async (o = {}) => { if (st.refuse) { if (!o.quiet) st.said = 'No such agent.'; return null; } made.push(name); const id = name + made.length; chats.push({ id, fresh: true }); if (!o.quiet) active = id; return id; },
    dropEmpty: async (id) => { dropped.push(id); const i = chats.findIndex((c) => c.id === id); if (i >= 0) chats.splice(i, 1); } }; return st; };
  const machines = [{ id: 'here', local: true, name: 'Here', status: 'connected', hold: false }, { id: 'far', name: 'Far', status: 'connected', hold: false }, { id: 'off', name: 'Off', status: 'offline', hold: false }];
  const here = store('here'), far = store('far');
  const multi = createMultiStore(here, { primary: () => machines[0], list: () => machines, get: (id) => machines.find((m) => m.id === id), transportOf: () => () => {}, subscribe: () => () => {},
    connectable: () => machines.filter((m) => m.status === 'connected' && !m.hold), picked: () => kept.get('pick') ?? null, pick: (id) => kept.set('pick', id) }, { createStore: () => far });
  const moved = [];
  multi.onReplaced((from, to) => { moved.push([from, to]); });
  const open = () => multi.getState().activeChatId;

  assert.equal(await multi.addChat({}), 'here1');
  // A machine that is offline, or not in the list, takes no chat: nothing is made and nothing is kept.
  assert.equal(await multi.pickMachine('here1', 'off'), false);
  assert.equal(await multi.pickMachine('here1', 'nowhere'), false);
  assert.deepEqual([made, [...kept]], [['here'], []]);
  // The pick: a chat on the other machine, the box moved to it, that chat shown, the empty one dropped, the pick kept.
  assert.equal(await multi.pickMachine('here1', 'far'), true);
  assert.deepEqual([made, moved, dropped, open(), kept.get('pick')], [['here', 'far'], [['here1', 'far2']], ['here1'], 'far2', 'far']);
  // The next New chat starts there.
  assert.equal(await multi.addChat({}), 'far3');
  // On hold, the picked machine is passed over for this page's own, and the pick is not forgotten.
  machines[1].hold = true;
  assert.equal(await multi.addChat({}), 'here4');
  assert.deepEqual([open(), kept.get('pick')], ['here4', 'far']);
  assert.equal(await multi.pickMachine('here4', 'far'), false, 'a machine on hold cannot be picked');
  machines[1].hold = false;
  assert.equal(await multi.addChat({}), 'far5');
  // Back to this page's own machine, which is kept as the pick.
  assert.equal(await multi.pickMachine('far5', 'here'), true);
  assert.deepEqual([open(), kept.get('pick'), dropped], ['here6', 'here', ['here1', 'far5']]);
  // The machine the chat is already on: nothing is made.
  assert.equal(await multi.pickMachine('here6', 'here'), true);
  assert.equal(made.length, 6);
  // A chat with a message is not started again.
  here.chats.find((c) => c.id === 'here6').fresh = false;
  assert.equal(await multi.pickMachine('here6', 'far'), false);
  assert.equal(made.length, 6);
  here.chats.find((c) => c.id === 'here6').fresh = true;
  // The other machine refuses: its reason shows, the chat and the pick stay.
  far.refuse = true;
  assert.equal(await multi.pickMachine('here6', 'far'), false);
  assert.deepEqual([multi.getState().live.error, open(), kept.get('pick'), moved.length], ['No such agent.', 'here6', 'here', 2]);
  far.refuse = false;
  // A message sent while the other machine answered: the chat stays, and the one just made there goes.
  const add = far.addChat;
  far.addChat = async (o) => { const id = await add(o); here.chats.find((c) => c.id === 'here6').fresh = false; return id; };
  assert.equal(await multi.pickMachine('here6', 'far'), false);
  assert.deepEqual([open(), kept.get('pick'), moved.length, dropped.at(-1)], ['here6', 'here', 2, 'far7']);
  far.addChat = add;
  // The picked machine stopped answering after the list was read, which still says connected: New chat passes it over
  // for this page's own, the chip's list marks it, and it cannot be picked.
  kept.set('pick', 'far'); far.down = true;
  assert.equal(await multi.addChat({}), 'here8');
  assert.deepEqual(multi.getState().machines.map((m) => !!m.down), [false, true, false]);
  assert.equal(await multi.pickMachine('here8', 'far'), false);
  far.down = false;
  // This page's own machine not answering (a restart) is still where its New chat goes: not to a machine nobody picked.
  kept.set('pick', 'here'); here.down = true;
  assert.deepEqual([multi.newChatAgents(null)[0].id, multi.getState().machines.some((m) => m.down)], ['claude', false]);
  kept.set('pick', 'far'); here.down = false;
  // The agents offered for a new chat are those of the machine it starts on, whichever chat is open.
  assert.deepEqual(multi.newChatAgents(null).map((a) => a.id), ['codex']);
  kept.set('pick', 'here'); multi.selectChat('far3');
  assert.deepEqual(multi.newChatAgents(null).map((a) => a.id), ['claude']);
  // A chat given a folder and no project starts where the open chat is: the folder was made there.
  assert.equal(await multi.addChat({ folder: 'pr-1' }), 'far9');
  // A slow pick: the chat says it is changing over, and a chat opened meanwhile stays open.
  multi.selectChat('here8');
  let go; far.addChat = (o) => new Promise((done) => { go = () => done(add(o)); });
  const slow = multi.pickMachine('here8', 'far');
  assert.match(multi.getState().chats.find((c) => c.id === 'here8').pickNote, /^Changing over/);
  multi.selectChat('here4');
  go();
  assert.equal(await slow, true);
  assert.deepEqual([open(), kept.get('pick'), moved.at(-1), dropped.at(-1)], ['here4', 'far', ['here8', 'far10'], 'here8']);
  assert.equal(multi.getState().chats.find((c) => c.id === 'far10').pickNote, undefined);
  // Split view's other pane: its chat says its machine, the machines are there for its chip, and another machine's chat
  // offers no folder picker.
  far.view = () => ({ getState: () => ({ chats: [{ id: 'far3', folderPick: true }] }), subscribe: () => () => {} });
  const pane = multi.view('far3', () => {}).getState();
  assert.deepEqual([pane.chats[0].machineId, pane.chats[0].folderPick, pane.machines.length], ['far', false, 3]);
  // A kept box is dropped for a chat that is gone only once every machine's chats are in: not while one is offline or unread.
  assert.equal(multi.getState().chatsIn, false);
  machines.length = 2;
  assert.equal(multi.getState().chatsIn, true);
  far.unread = true;
  assert.equal(multi.getState().chatsIn, false);
});

test('skills and the bell\'s x: a project\'s go to its machine, the ones for all projects to this P9 or the machine named, and Browse fits only this P9\'s', async () => {
  const sent = [], cleared = [], store = (name, project) => ({ start() { return this; }, stop() {}, subscribe: () => () => {}, allOpenAsks: () => [], selectChat: () => true,
    getState: () => ({ chats: [{ id: 'c-' + name }], activeChatId: null, projects: [{ id: project }], archivedProjects: [], openAsks: [], live: {} }), addSkill: (...a) => { sent.push([name, ...a]); }, dismissUnseen: (id) => { cleared.push([name, id]); } });
  const machines = [{ id: 'here', local: true, status: 'connected' }, { id: 'far', status: 'connected' }];
  const multi = createMultiStore(store('here', 'p-here'), { primary: () => machines[0], list: () => machines, get: (id) => machines.find((m) => m.id === id), transportOf: () => () => {}, subscribe: () => () => {} },
    { createStore: () => store('far', 'p-far') });
  multi.getState();
  multi.selectChat('c-far'); // the other machine's chat is open
  const ids = [null, 'far', 'p-here', 'p-far'];
  for (const id of ids) multi.addSkill(id, '/s');
  assert.deepEqual(sent, [['here', null, '/s'], ['far', null, '/s'], ['here', 'p-here', '/s'], ['far', 'p-far', '/s']]);
  assert.deepEqual(ids.map((id) => multi.skillsHere(id)), [true, false, true, false]);
  for (const id of ['c-here', 'c-far']) multi.dismissUnseen(id); // the bell's x: each on its own machine
  assert.deepEqual(cleared, [['here', 'c-here'], ['far', 'c-far']]);
});

// Every call of the store about one project, with what follows the project's id.
const PROJECT_CALLS = { readProject: [], updateProject: [{ name: 'x' }], deleteProject: [], locateProject: ['/x'], projectFolder: ['/x'], projectGithub: [false], addProjectFile: ['a.txt', ''], removeProjectFile: ['a.txt'], newSprint: ['S'], sprintSettings: ['', ''],
  skills: [], addSkill: ['/s'], skillText: ['s'], setSkill: ['s', true], removeSkill: ['s'], projectMacros: [], saveMacro: ['m', 'r', {}], deleteMacro: ['m', 'r'], projectMemory: [], chatCall: ['sprintStatus', {}, 'project'] };
// This page's machine and two linked ones, each with its own project and chat; land: which machines a project's calls reach.
function threeMachines(t) {
  const lives = {}, lists = { here: ['p-here'], far: ['p-far'], third: ['p-third'] }, sent = [], made = {}; let changed = () => {};
  const store = (name) => { lives[name] = { ready: true, offline: false }; let say = () => {}; const to = (r) => (...a) => { sent.push([name, ...a]); return r; };
    return made[name] = { start() { return this; }, stop() {}, subscribe: (fn) => { say = fn; return () => {}; }, say: () => say(made[name].getState()), allOpenAsks: () => [], selectChat: () => true, heardAt: () => Date.now(),
      getState: () => ({ chats: [{ id: 'c-' + name, projectId: 'p-of-chat-' + name }], activeChatId: 'c-' + name, projects: lists[name].map((id) => ({ id })), archivedProjects: [], openAsks: [], live: lives[name] }),
      addChat: to(null), startable: to([{ id: 'claude' }]), onNoList: to({ status: 200 }), pickDir: to('/picked'), createProject: to({ status: 201, body: { project: { id: 'p-made' } } }), ...Object.fromEntries(Object.keys(PROJECT_CALLS).map((k) => [k, to({ status: 200 })])) }; };
  const all = ['here', 'far', 'third'].map((id) => ({ id, name: id[0].toUpperCase() + id.slice(1), local: id === 'here', status: 'connected', error: null })), order = ['far', 'third']; let machines = [...all];
  const multi = createMultiStore(store('here'), { primary: () => all[0], list: () => machines, get: (id) => machines.find((m) => m.id === id) ?? null, transportOf: () => () => {}, subscribe: (fn) => { changed = fn; return () => {}; }, connectable: () => machines, picked: () => null, pick() {} },
    { createStore: () => store(order.shift() ?? 'far') });
  t.after(() => multi.stop()); multi.getState();
  const land = async (id) => {
    const at = {}, note = (k, r) => { (at[[...new Set(sent.splice(0).map(([n]) => n))].join() || 'refused'] ??= []).push(k); return r; }; sent.length = 0;
    for (const [k, args] of Object.entries(PROJECT_CALLS)) { const r = note(k, await multi[k](id, ...args)); if (at.refused?.includes(k)) assert.deepEqual([r.status, r.body.error, !!r.body.unsure, typeof r.body.detail], [503, 'machine-away', false, 'string'], k); }
    note('addChat', await multi.addChat({ projectId: id })); note('newChatAgents', multi.newChatAgents(id));
    return Object.keys(at).join();
  };
  return { multi, land, lists, sent, made,
    silent() { Object.assign(all[1], { status: 'offline', error: 'Cannot reach machine' }); lives.far = { ready: true, offline: true, lost: true, told: true }; made.far.say(); multi.getState(); },
    back() { Object.assign(all[1], { status: 'connected', error: null }); machines = [...all]; changed(); multi.getState(); },
    unlink() { machines = machines.filter((m) => m.id !== 'far'); changed(); multi.getState(); } };
}

for (const open of ['here', 'third']) test(`a project's calls go to its own machine or nowhere, while that machine is silent or unlinked and after, with a chat of ${open === 'here' ? 'this machine' : 'a third machine'} open`, async (t) => {
  const { multi, land, silent, back, unlink, sent } = threeMachines(t); multi.selectChat('c-' + open);
  assert.deepEqual([await land('p-far'), multi.projectAway('p-far')], ['far', null]);
  silent();
  assert.deepEqual([await land('p-far'), multi.projectAway('p-far'), multi.skillsHere('p-far')], ['refused', "Far can't be reached.", false]);
  assert.match(multi.getState().live.error, /^No chat was started\. Far can't be reached\.$/);
  assert.equal(await land('p-of-chat-far'), 'refused', 'a project known only from its chat');
  assert.equal((await multi.skills('far')).body.error, 'machine-away', "the silent machine's own skills, in Settings");
  assert.deepEqual([await land('p-here'), await land('p-third')], ['here', 'third'], 'the others go on');
  sent.length = 0; await multi.onNoList('p-here'); await multi.onNoList('p-third'); assert.equal((await multi.onNoList('p-far')).body.error, 'machine-away');
  assert.deepEqual(sent.map(([n]) => n), ['here', 'third'], 'a call this test and the store do not list goes by the project');
  back(); assert.deepEqual([await land('p-far'), multi.projectAway('p-far')], ['far', null], 'back');
  unlink(); assert.deepEqual([await land('p-far'), multi.projectAway('p-far')], ['refused', 'The machine this project is on is no longer linked.']);
  assert.equal((await multi.skills('far')).body.detail, 'This machine is no longer linked.');
  back(); assert.deepEqual([await land('p-far'), multi.projectAway('p-far')], ['far', null], 'linked again');
});

test("a project not listed yet: one just made is on the machine it was made on, one a chat names is on the chat's, any other is on none; one that moved is where it is listed now", async (t) => {
  const { multi, land, lists, sent, silent } = threeMachines(t);
  multi.selectChat('c-far'); await multi.createProject({ name: 'New' }); assert.equal(sent.at(-1)[0], 'far');
  multi.selectChat('c-here'); assert.equal(await land('p-made'), 'far');
  assert.equal(await land('p-of-chat-third'), 'third');
  assert.deepEqual([await land('p-nobody'), multi.projectAway('p-nobody')], ['refused', 'P9 does not know yet which machine this project is on.']);
  sent.length = 0; assert.equal(await multi.pickDir('A title'), '/picked'); assert.equal(sent[0][0], 'here', "a call about no project is the open chat's machine's");
  lists.third.push('p-far'); lists.far = []; multi.getState(); assert.equal(await land('p-far'), 'third', 'moved');
  silent(); assert.equal(await land('p-far'), 'third');
});

test("with the chat of a machine that is away open, what is refused says why in words: New chat, a new project, a pick of another machine", async (t) => {
  const { multi, silent, sent } = threeMachines(t); multi.selectChat('c-far'); silent(); const says = () => multi.getState().live.error;
  assert.equal(says(), "Far can't be reached.");
  await multi.addChat({ projectId: 'p-far' }); assert.equal(says(), "No chat was started. Far can't be reached.");
  sent.length = 0; const r = await multi.createProject({ name: 'New' }); assert.deepEqual([r.status, r.body.detail, sent], [503, "Far can't be reached.", []]);
  assert.equal(await multi.pickMachine('c-far', 'here'), false); assert.equal(says(), "This chat can't change machines now. Far can't be reached.");
  multi.selectChat('c-here'); assert.ok(!says());
});

test('a reason given while the open chat\'s machine was away goes when the machine is back', async (t) => {
  const { multi, silent, back } = threeMachines(t), says = () => multi.getState().live.error; multi.selectChat('c-far');
  for (const ask of [() => multi.pickMachine('c-far', 'here'), () => multi.addChat({ projectId: 'p-far' })]) { silent(); await ask(); assert.match(says(), /Far can't be reached\.$/); back(); assert.ok(!says(), says()); }
});

test('an old copy of the open chat among the earlier chats here takes no other chat out of the list', async (t) => {
  const { multi, made, silent } = threeMachines(t), { getState } = made.here, listed = () => multi.getState().chats.map((c) => c.id).sort();
  made.here.getState = () => ({ ...getState(), past: [{ id: 'c-far' }] }); made.here.moveOf = (id) => (id === 'c-far' ? { state: 'moved' } : null);
  multi.getState(); multi.selectChat('c-far'); assert.deepEqual(listed(), ['c-far', 'c-here', 'c-third']);
  silent(); assert.deepEqual(listed(), ['c-far', 'c-here', 'c-third'], 'while its machine is away');
});

test('with one machine a project not listed yet is on it', async () => {
  const asked = [], here = { subscribe: () => () => {}, allOpenAsks: () => [], getState: () => ({ chats: [], projects: [], archivedProjects: [], openAsks: [], live: {} }), readProject: (id) => { asked.push(id); return { status: 200 }; } }, m = { id: 'here', local: true, name: 'Here', status: 'connected' };
  const multi = createMultiStore(here, { primary: () => m, list: () => [m], get: () => m, transportOf: () => null, subscribe: () => () => {} }); multi.getState();
  await multi.readProject('p-new'); assert.deepEqual([asked, multi.projectAway('p-new')], [['p-new'], null]); multi.stop();
});

// Every call of the store with words first that name no chat, project or Ask: an agent, a macro, a schedule, a waiting message, a folder or an answer.
const NO_ID = ['canHandOff', 'startedIn', 'pickDir', 'toggleMacro', 'macroOutput', 'toggleFavoriteModel', 'jobs', 'runSchedule', 'jobRuns', 'heldEdit', 'editText', 'saveHeld', 'answerMode', 'answerSwitch', 'setServer', 'stopTask'];
// The rest: words in an object, one that is about the whole P9, and the sample data's own three about a project.
const OBJECTS = ['addWorkspaceScript', 'clearSchedules', 'gitAct', 'gitWrite', 'initWorkspaceGit', 'memory', 'memoryLines', 'toggleWorkspaceScript'];
// What a refused call about a chat gives back where that is not the daemon's answer, as its caller reads it.
const AWAY = "Far can't be reached.", GIVES = { imageOf: '', moveOf: null, paths: null, linkPreview: null, pickProject: false, saveGoal: false, chatAction: AWAY.slice(0, -1), handoff: { error: 'machine-away', message: AWAY },
  sendMessage: false, haltChat: false, toggleThreadState: false, answerApproval: false, answerQuestion: false };
// Set by the page's own code and never about a chat: named one by one, so a new one is looked at.
const SETS = ['setDrawn', 'setNoticeFormatter', 'setOthers', 'setModelConfig'];
// What an old copy of a chat that moved away still gives while the chat's machine is away.
const READS = ['moveOf', 'imageOf', 'paths', 'linkPreview', 'showEarlier', 'dismissUnseen'];
// Three machines as above, each store with every call of the real one, so a call added later is asked here too.
function everyCall(t) {
  const real = createLiveStore(createFakeStore(), async () => ({ status: 503, body: {} })), d = threeMachines(t), reached = []; real.stop();
  const firstWord = (f) => /^(?:async\s+)?(?:([\w$]+)\s*=>|[\w$]*\s*\(\s*([\w$]*))/.exec(f.toString())?.slice(1).find(Boolean);
  const own = ['view', 'selectChat', 'reveal', 'keepListed', 'answerAsk', 'searchChats', 'addChat', 'createProject', 'setSelectedProject', 'setFocus', 'skills', 'addSkill', 'skillText', 'setSkill', 'removeSkill', 'chatFile', 'questionOpen'];
  const names = Object.keys(real).filter((k) => typeof real[k] === 'function' && (real[k].length || firstWord(real[k])) && !/^(on[A-Z]|subscribe$|getState$)/.test(k) && !SETS.includes(k) && !own.includes(k) && !(k in PROJECT_CALLS && k !== 'chatCall'));
  const dress = () => { for (const [name, st] of Object.entries(d.made)) for (const k of [...names.filter((k) => k !== 'moveOf'), ...NO_ID, 'answerAsk', 'view']) st[k] = (...a) => { reached.push([name, k, a[0]]); return k === 'view' ? { getState: () => ({ chats: [] }), subscribe: () => () => {}, sendMessage: () => reached.push([name, 'in the pane']), onReplaced: () => () => {}, heldEdit: () => null, canHandOff: () => false } : Promise.resolve({ status: 200 }); }; };
  // moveOf says whether a store holds the chat: it is read to find a chat's machine too, so it is looked at on its own.
  const hold = () => { for (const [name, st] of Object.entries(d.made)) st.moveOf = (id) => id === 'c-' + name ? { state: 'idle', on: name } : undefined; };
  dress(); hold();
  const about = names.filter((k) => k !== 'moveOf').filter((k) => !NO_ID.includes(k) && /^_?(id|chatId)$/.test(firstWord(real[k])) );
  return { ...d, about, names, reached, back() { d.back(); dress(); hold(); }, land: async (id, calls = about) => { const at = new Set(); for (const k of calls) { reached.length = 0; await d.multi[k](id, 'x'); at.add([...new Set(reached.map(([n]) => n))].join() || 'refused'); } return [...at].join(); } };
}

for (const open of ['here', 'third']) test(`every call about a chat goes to its own machine or nowhere, with the reason, while that machine is silent or unlinked and after, with a chat of ${open === 'here' ? 'this machine' : 'a third machine'} open`, async (t) => {
  const { multi, about, land, silent, back, unlink, reached } = everyCall(t); multi.selectChat('c-' + open);
  assert.ok(about.length > 25, 'the calls were not found: ' + about);
  assert.deepEqual([await land('c-far'), multi.moveOf('c-far').on], ['far', 'far']);
  silent(); assert.equal(await land('c-far'), 'refused');
  for (const k of about) { const r = await multi[k]('c-far', 'x'); if (k in GIVES) assert.deepEqual(r, GIVES[k], k); else assert.deepEqual([r.status, r.body.error, r.body.detail], [503, 'machine-away', AWAY], k); }
  assert.notEqual(typeof multi.imageOf('c-far', 'x'), 'object', 'a picture is drawn from what comes back at once');
  assert.equal(multi.moveOf('c-far'), null);
  void multi.sendMessage('c-far', 'x'); assert.equal(multi.getState().live.error, `Not sent. ${AWAY}`);
  reached.length = 0; const pane = multi.view('c-far', () => {}); assert.equal(pane.sendMessage('c-far', 'x'), false, "split view's pane of it"); assert.deepEqual(reached.filter(([, k]) => k !== 'view'), []);
  assert.deepEqual([typeof pane.onReplaced(() => {}), pane.heldEdit('h'), pane.canHandOff('claude')], ['function', null, false], 'a call there that names no chat gives its own kind of answer');
  assert.deepEqual([await land('c-here'), await land('c-third')], ['here', 'third'], 'the others go on');
  back(); assert.equal(await land('c-far'), 'far', 'back');
  unlink(); assert.equal(await land('c-far'), 'refused');
  assert.equal((await multi.schedules('c-far')).body.detail, 'The machine this chat is on is no longer linked.');
  back(); assert.equal(await land('c-far'), 'far', 'linked again');
});

test('a call with an id nobody can place is refused with several machines, and is this one\'s with one; a chat its machine holds and does not list is still on it', async (t) => {
  const { multi, land, made, reached } = everyCall(t); multi.selectChat('c-third');
  assert.equal(await land('c-nobody'), 'refused'); assert.equal((await multi.schedules('c-nobody')).body.detail, 'P9 does not know yet which machine this chat is on.');
  reached.length = 0; assert.equal(multi.answerAsk('a-nobody', 'Yes', 'list'), false); assert.deepEqual(reached, []);
  made.far.moveOf = (id) => id === 'c-quiet' ? { state: 'idle' } : undefined; made.here.moveOf = made.third.moveOf = () => undefined;
  assert.equal(await land('c-quiet', ['schedules', 'quickNote', 'fork']), 'far');
  const asked = [], m = { id: 'here', local: true, name: 'Here', status: 'connected' }, one = createMultiStore({ subscribe: () => () => {}, allOpenAsks: () => [], getState: () => ({ chats: [], projects: [], archivedProjects: [], openAsks: [], live: {} }), schedules: (id) => { asked.push(id); }, answerAsk: (id) => { asked.push(id); return true; } },
    { primary: () => m, list: () => [m], get: () => m, transportOf: () => null, subscribe: () => () => {} }); one.getState();
  one.schedules('c-new'); one.answerAsk('a-new', 'Yes', 'list'); assert.deepEqual(asked, ['c-new', 'a-new']); one.stop();
});

test('an Ask is answered on its own machine or nowhere, with the reason', async (t) => {
  const { multi, made, silent, back, unlink, reached } = everyCall(t); multi.selectChat('c-here');
  made.far.allOpenAsks = () => [{ id: 'a-far', chat: 'c-far', state: 'open' }]; multi.getState();
  const answer = async (via = 'list') => { reached.length = 0; const r = await multi.answerAsk('a-far', 'Yes', via); return [r === false, ...reached.map(([n]) => n)]; };
  assert.deepEqual(await answer(), [false, 'far']);
  silent(); assert.deepEqual([await answer(), await answer('chat')], [[true], [true]]); assert.equal(multi.getState().live.error, `Not answered. ${AWAY}`);
  back(); made.far.allOpenAsks = () => [{ id: 'a-far', chat: 'c-far', state: 'open' }]; multi.getState(); assert.deepEqual(await answer(), [false, 'far']);
  unlink(); assert.deepEqual(await answer(), [true]);
});

for (const read of ['slow', 'failed']) test(`an Ask in the open chat is answered from its block while the read of the open Asks is ${read}, on that chat's machine alone; one of another machine's chat is not sent`, async (t) => {
  let end; const slow = new Promise((done) => { end = done; });
  const make = (id, title) => bridge({ list: [{ ...LIST[0], id, title }], history: [ev(1, id, 'user', { text: 'Hello' }), ev(2, id, 'ask', { id: 'ask-' + title, chat: id, question: 'Ship it?', options: ['Yes'], state: 'open', folder: '/w', at: new Date(T0).toISOString() })],
    act: (action, body) => action === 'asks' ? read === 'slow' ? slow : { status: 503, body: {} } : action === 'answerAsk' ? { status: 200, body: { ask: { id: body.id, chat: id, question: 'Ship it?', state: 'answered' } } } : null });
  const own = make(A, 'here'), far = make(B, 'far'), machines = [{ id: 'desk', name: 'Desk', local: true, status: 'connected' }, { id: 'rig', name: 'Rig', local: false, status: 'connected' }];
  const multi = createMultiStore(createLiveStore(createFakeStore(), own.bridge, 5000).start(), { primary: () => machines[0], list: () => machines, get: (id) => machines.find((m) => m.id === id) ?? null, connectable: () => machines, picked: () => null, stop() {}, transportOf: () => far.bridge, subscribe: () => () => {} });
  t.after(() => { multi.stop(); own.push(); far.push(); end({ status: 503, body: {} }); }); multi.subscribe(() => {});
  const sent = () => [own, far].map((b) => b.calls.filter(([action]) => action === 'answerAsk').map(([, body]) => body.id));
  await waitFor(() => multi.getState().chats.some((c) => c.id === B), 'the far chat in the list'); multi.selectChat(B);
  await waitFor(() => multi.getState().chats.find((c) => c.id === B)?.messages?.length, 'the far chat read');
  assert.equal(multi.answerAsk('ask-here', 'Yes', 'chat'), false); assert.deepEqual(sent(), [[], []]);
  assert.equal(multi.answerAsk('ask-far', 'Yes', 'list'), false, 'not from its block'); assert.deepEqual(sent(), [[], []]);
  assert.equal(multi.answerAsk('ask-far', 'Yes', 'chat'), true); assert.deepEqual(sent(), [[], ['ask-far']]); assert.ok(!multi.getState().live.error);
});

test('why a stop, a send or an answer was refused goes when a later one is passed on, and when a machine is back', async (t) => {
  const { multi, made, silent, back } = everyCall(t), says = () => multi.getState().live.error; multi.selectChat('c-here'); silent();
  const refused = () => { multi.haltChat('c-far'); assert.equal(says(), `Not stopped. ${AWAY}`); };
  made.here.allOpenAsks = () => [{ id: 'a-here', chat: 'c-here', state: 'open' }];
  for (const later of [() => multi.haltChat('c-third'), () => multi.sendMessage('c-here', 'x'), () => multi.answerAsk('a-here', 'Yes', 'list'), () => multi.view('c-third', () => {}).sendMessage('c-third', 'x')]) { refused(); await later(); assert.ok(!says(), later.toString()); }
  refused(); multi.schedules('c-here'); assert.ok(says(), 'a read is no such call');
  back(); assert.ok(!says(), 'back');
});

for (const listed of [true, false]) test(`a chat that moved from this machine, its old copy still ${listed ? 'listed' : 'held'} here: with its new machine away it is not changed here; the newest place wins`, async (t) => {
  const { multi, made, about, land, silent, back, unlink } = everyCall(t), changes = about.filter((k) => !READS.includes(k)), at = { here: 'moved', far: 'idle' };
  const list = (name) => { const { getState } = made[name]; made[name].getState = () => { const s = getState(); return at[name] ? { ...s, chats: [...s.chats, { id: 'c-m' }] } : s; }; };
  const hold = () => { for (const name of ['here', 'far']) { const { moveOf } = made[name]; made[name].moveOf = (id) => id === 'c-m' ? at[name] && { state: at[name] } : moveOf(id); } };
  const again = () => { back(); hold(); list('far'); multi.getState(); };
  if (listed) list('here'); hold(); list('far'); multi.selectChat('c-third'); multi.getState(); assert.equal(await land('c-m', changes), 'far');
  silent(); multi.getState(); assert.equal(await land('c-m', changes), 'refused'); assert.equal((await multi.schedules('c-m')).body.detail, AWAY);
  if (listed) { assert.equal(multi.selectChat('c-m'), true); assert.equal(multi.moveOf('c-m').state, 'moved', 'the old copy still says where the chat is'); assert.equal(await land('c-m', changes), 'refused', 'the old copy open'); multi.selectChat('c-third'); }
  again(); assert.equal(await land('c-m', changes), 'far', 'back'); unlink(); assert.equal(await land('c-m', changes), 'refused', 'unlinked');
  if (!listed) return;
  again(); at.far = null; multi.getState(); assert.equal(await land('c-m', changes), 'here', 'its machine is there and has no such chat');
  Object.assign(at, { here: 'idle', far: 'moved' }); multi.getState(); assert.equal(await land('c-m', changes), 'here', 'moved back');
  silent(); multi.getState(); assert.equal(await land('c-m', changes), 'here', 'moved back, the other machine away');
});

test("calls that name no chat stay the open chat's machine's, or this computer's, while another machine is silent", async (t) => {
  const { multi, names, about, land, silent, made, reached } = everyCall(t);
  // A call with another first word is looked at once: its word names no chat, or it takes no word at all.
  assert.deepEqual(names.filter((k) => !about.includes(k) && !NO_ID.includes(k) && k !== 'moveOf').sort(), OBJECTS, 'a new call: is its first word the id of a chat?');
  multi.selectChat('c-third'); silent();
  assert.equal(await land('claude', NO_ID), 'third');
  for (const k of ['stopAll', 'runners', 'allSchedules', 'memory', 'setModelConfig']) { made.here[k] = () => reached.push(['here', k]); made.third[k] = () => reached.push(['third', k]); made.far[k] = () => reached.push(['far', k]); reached.length = 0; multi[k](); assert.deepEqual(reached, [['third', k]]); }
  for (const k of ['watchUsage', 'reloadProfiles', 'setFocus']) { made.here[k] = () => { reached.push(['here', k]); }; reached.length = 0; multi[k]('chat'); assert.deepEqual(reached, [['here', k]], 'this computer\'s'); }
});

test('expandAddress: a bare MagicDNS name or a scheme-less ts.net name becomes an https address; nothing else gets looser', () => {
  const at = (raw) => expandAddress(raw, 'tail1234.ts.net');
  assert.equal(at('my-server'), 'https://my-server.tail1234.ts.net');
  assert.equal(at('  My-Server '), 'https://my-server.tail1234.ts.net');
  assert.equal(at('other.tail9999.ts.net'), 'https://other.tail9999.ts.net');
  assert.equal(expandAddress('my-server.tail1234.ts.net./', null), 'https://my-server.tail1234.ts.net');
  assert.equal(at('my-server:8445'), 'https://my-server.tail1234.ts.net:8445', 'a port after the name is kept');
  assert.equal(at('other.tail9999.ts.net:8445'), 'https://other.tail9999.ts.net:8445');
  assert.equal(expandAddress('my-server', null), null, 'no suffix, no guess');
  assert.equal(expandAddress('my-server:8445', null), null, 'no suffix, no guess');
  // Full addresses pass as before, with or without a suffix.
  for (const full of ['https://alpha.example/', 'http://127.0.0.1:4321', 'http://evil.example', 'https://a.example/path']) {
    assert.equal(at(full), normalizeAddress(full), full);
    assert.equal(expandAddress(full, null), normalizeAddress(full), full);
  }
  for (const bad of ['', 'evil.example', 'my-server:', 'my-server:port', 'my-server:99999', 'my-server:8445/path', 'my-server/path', 'my_server', '-server', 'me@my-server', 'me@a.tail1234.ts.net', 'a.tail1234.ts.net/path', 'a.ts.net.evil.example', 'http:my-server']) {
    assert.equal(at(bad), null, bad);
  }
  // A suffix that is not a ts.net or DNS name never reaches the address.
  for (const suffix of ['evil.example/path', 'a b', 'x@evil.example', '']) assert.equal(expandAddress('my-server', suffix), null, suffix);
});

// A stand-in `tailscale` first on the daemon's PATH: its body is rewritten between asks; each call's arguments are logged.
async function fakeTailscale(t) {
  const bin = await mkdtemp(path.join(os.tmpdir(), 'p9-test-tailscale-'));
  const log = path.join(bin, 'args');
  const answer = (body) => writeFile(path.join(bin, 'tailscale'), `#!/bin/sh\necho "$@" >> '${log}'\n${body}\n`, { mode: 0o755 });
  const json = (value) => answer(`cat <<'JSON'\n${JSON.stringify(value)}\nJSON`);
  await json({ MagicDNSSuffix: 'tail1234.ts.net' });
  const daemon = await startAgentDaemon(t, { PATH: bin + path.delimiter + process.env.PATH });
  return { daemon, answer, json, calls: async () => (await readFile(log, 'utf8').catch(() => '')).trim().split('\n') };
}

test('the daemon reads the tailnet suffix from the local tailscale, read only, and says null when it cannot', { timeout: 60000, skip: process.platform === 'win32' }, async (t) => {
  const { daemon, answer, json, calls } = await fakeTailscale(t);
  const suffix = async () => (await daemonCall(daemon, '/machines/tailnet')).body.suffix;
  assert.deepEqual(await suffix(), 'tail1234.ts.net');
  assert.deepEqual(await calls(), ['status --json']);
  await json({ Self: { DNSName: 'my-server.tail5678.ts.net.' } });
  assert.deepEqual(await suffix(), 'tail5678.ts.net', 'from this machine\'s own DNS name');
  await json({ MagicDNSSuffix: 'evil.example/path' });
  assert.deepEqual(await suffix(), null);
  await answer('echo not json');
  assert.deepEqual(await suffix(), null);
  await answer('exit 1');
  assert.deepEqual(await suffix(), null);
  await answer('exec sleep 30');
  const began = Date.now();
  assert.deepEqual(await suffix(), null);
  assert.ok(Date.now() - began < 10000, 'the call has a time cap');
  // No tailscale at all.
  await answer('exit 127');
  assert.deepEqual(await suffix(), null);
  const routes = chatRoutes(['claude']);
  assert.deepEqual(routes.machineLink({ tailnet: true }), ['GET', '/machines/tailnet']);
  assert.equal(routes.machineLink({ tailnet: true, origin: 'https://my-server.tail1234.ts.net' }), false);
});

describe('machines on the page, continued', { concurrency: 2 }, () => {
test('/next UI: Your machines expands a bare name, says so before linking, and its help button opens the guide', { timeout: 120000, skip: process.platform === 'win32' }, async (t) => {
  const { daemon, answer, json } = await fakeTailscale(t);
  const desk = socketTransport(daemon);
  await desk('machine', { name: 'Home Server', kind: 'server' });
  const { server, browser } = await openDist(t);
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  try {
    const errors = [], linked = [], docs = [], cancelled = [];
    let answers = () => ({ status: 502, body: { error: 'unreachable' } }), listed = null, pollError = false;
    page.on('pageerror', (e) => errors.push(e.message));
    await page.exposeFunction('__p9Docs', (section) => { docs.push(section); });
    // The link request itself stops here: no test reaches out to a tailnet.
    await page.exposeFunction('__p9Primary', (action, payload) => {
      if (action === 'machineLink' && 'ssh' in payload) return { status: 404, body: { error: 'not-found' } }; // as an older P9: straight to the code
      if (action === 'machineLink' && payload.origin) { linked.push(payload.origin); return answers(payload.origin); }
      if (action === 'machineLink' && payload.cancel) { cancelled.push(payload.cancel); return { status: 200, body: {} }; }
      if (action === 'machineLink' && payload.complete) return pollError ? { status: 503, body: { error: 'peer-unreachable' } } : { status: 403, body: { error: 'approval-required' } };
      if (action === 'machineLink' && listed && !Object.keys(payload).length) return { status: 200, body: { links: [], requests: [], outbound: [listed] } };
      return desk(action, payload);
    });
    await page.addInitScript(() => {
      window.p9 = {
        version: '0.2.0',
        getSettings: async () => ({ zoom: 1, closeOnSend: false, focus: { chat: true, dev: true, bento: true }, pet: {}, name: '' }),
        setSettings: async (s) => s,
        server: async () => ({ host: null, connected: false, hosts: [], remotes: [], self: 'home-server', names: {} }),
        remotes: async () => ({ remotes: [], names: {} }),
        mission: async () => ({ status: 200, body: { queue: [] } }),
        openDocs: (section) => window.__p9Docs(section),
        chat: (action, payload) => window.__p9Primary(action, payload),
      };
    });
    const section = page.locator('[data-slot="settings-machines"]');
    const input = section.getByRole('textbox', { name: 'Machine address to link' });
    const preview = section.locator('[data-slot="machine-link-preview"]');
    const open = async () => {
      await page.locator('[data-slot="sidebar-footer-settings"]').click();
      await page.getByRole('button', { name: 'Remote Connect' }).click();
      await section.waitFor({ timeout: 20000 });
      await input.scrollIntoViewIfNeeded();
    };
    const shots = async (name) => {
      for (const dark of [false, true]) {
        await page.evaluate((d) => document.documentElement.classList.toggle('dark', d), dark);
        await page.waitForTimeout(500);
        if (!process.env.GITHUB_ACTIONS) console.log(`P9_SHOT ${name}-${dark ? 'dark' : 'light'} ` + (await page.screenshot({ type: 'png' })).toString('base64'));
      }
    };
    await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
    await open();

    const help = section.getByRole('button', { name: 'How to link a machine' });
    await help.hover();
    await page.locator('[data-slot="tooltip-content"]', { hasText: 'How to link a machine' }).waitFor();
    await shots('o546-help');
    await help.click();
    await page.waitForTimeout(200);
    assert.deepEqual(docs, ['your-machines']);

    await input.fill('my-server');
    await preview.getByText('https://my-server.tail1234.ts.net').waitFor();
    await shots('o546-preview');
    await input.fill('https://other.tail1234.ts.net');
    await preview.waitFor({ state: 'detached' });
    await input.fill('my-server');
    await input.press('Enter');
    await section.getByRole('alert').filter({ hasText: 'could not request a link from https://my-server.tail1234.ts.net' }).waitFor();
    assert.deepEqual(linked, ['https://my-server.tail1234.ts.net']);

    // No tailscale to ask: the name is not guessed, and nothing is sent.
    await answer('exit 1');
    await page.reload();
    await open();
    await input.fill('my-server');
    await input.press('Enter');
    await section.getByRole('alert').filter({ hasText: 'full https address, for example https://my-server.tail1234.ts.net' }).waitFor();
    assert.equal(await preview.count(), 0);
    assert.equal(linked.length, 1, 'no link request without an address');
    await shots('o546-no-tailnet');

    // The name can be read only now, on the press itself: the address is shown first, and the next press links.
    await json({ MagicDNSSuffix: 'tail1234.ts.net' });
    await input.press('Enter');
    await preview.getByText('https://my-server.tail1234.ts.net').waitFor();
    assert.equal(linked.length, 1, 'an address not yet shown is not sent');
    await input.press('Enter');
    await section.getByRole('alert').filter({ hasText: 'could not request a link from https://my-server.tail1234.ts.net' }).waitFor();
    assert.equal(linked.length, 2);

    // A name that could not be looked up, and one that did not answer, are said apart.
    answers = () => ({ status: 503, body: { error: 'name-not-found' } });
    await input.press('Enter');
    await section.getByRole('alert').filter({ hasText: 'could not look up the name my-server.tail1234.ts.net' }).waitFor();
    await shots('o598-name-not-found');
    answers = () => ({ status: 503, body: { error: 'peer-unreachable' } });
    await input.press('Enter');
    await section.getByRole('alert').filter({ hasText: 'https://my-server.tail1234.ts.net did not answer' }).waitFor();

    answers = () => ({ status: 502, body: { error: 'link-request-failed' } });
    await input.press('Enter');
    const failed = section.getByRole('alert').filter({ hasText: 'could not request a link from https://my-server.tail1234.ts.net' });
    await failed.getByText(/address and port match Private HTTPS address/).waitFor();
    assert.doesNotMatch(await failed.innerText(), /link-request-failed/);
    await shots('machine-link-request-failed');

    // Linking another machine while a code waits cancels that request, not only its row here.
    const ids = [randomUUID(), randomUUID()];
    answers = (origin) => ({ status: 201, body: { requestId: ids[linked.length % 2], code: linked.length % 2 ? '222222' : '111111', peerName: 'Peer', peerOrigin: origin } });
    await input.press('Enter');
    const first = linked.length % 2 ? '222222' : '111111', firstId = ids[linked.length % 2];
    await section.locator('[data-slot="machine-link-code"]').getByText(first).waitFor();
    assert.deepEqual(cancelled, []);
    pollError = true;
    const retrying = section.getByRole('alert').filter({ hasText: 'could not check or finish the link with Peer' });
    await retrying.waitFor();
    pollError = false;
    await retrying.waitFor({ state: 'detached' });
    assert.equal(await section.locator('[data-slot="machine-link-code"]').getByText(first).count(), 1);
    await input.fill('other-server');
    await input.press('Enter');
    await section.locator('[data-slot="machine-link-code"]').getByText(first === '111111' ? '222222' : '111111').waitFor();
    assert.deepEqual([...new Set(cancelled)], [firstId]);

    // The list read can name a new request before the request's own answer arrives: that code stays, and is not cancelled.
    const early = randomUUID(), code = section.locator('[data-slot="machine-link-code"]');
    let release;
    const held = new Promise((resolve) => { release = resolve; });
    answers = async (origin) => { listed = { id: early, code: '333333', peerName: 'Peer', peerOrigin: origin }; await held; return { status: 201, body: { ...listed, requestId: early } }; };
    await input.fill('third-server');
    await input.press('Enter');
    await code.getByText('333333').waitFor();
    release();
    await section.getByRole('button', { name: 'Link machine' }).waitFor(); // "Linking…" until the answer is handled
    assert.ok(!cancelled.includes(early), 'the new request is not cancelled by its own answer');
    assert.equal(await code.getByText('333333').count(), 1);

    assert.deepEqual(errors, []);
  } finally {
    desk.close();
    await page.close().catch(() => {});
  }
});

test('/next: P9 notices name the linked machine even when its poll fails', { timeout: 120000 }, async (t) => {
  const { server, browser } = await openDist(t);
  const origin = `http://127.0.0.1:${server.address().port}`;
  const peer = { id: randomUUID(), name: 'Maple Server', address: 'https://maple.example.test', protocol: 1 };
  const own = { id: randomUUID(), name: 'Cedar Desk', protocol: 1 };
  const slow = 'P9 is answering slowly.';
  const back = 'P9 is answering at normal speed again.';
  const low = 'This computer is low on memory: 1 GB left.';
  const toast = (page, text) => page.locator('[data-slot="toast"]').getByText(text, { exact: true }).first();
  const advice = 'Check the disk, then restart P9 (Settings > Maintenance > Restart daemon).';
  for (const mode of ['desktop', 'phone', 'ssh', 'single']) {
    const phone = mode === 'phone', ssh = mode === 'ssh', single = mode === 'single';
    const page = await browser.newPage(phone
      ? { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, colorScheme: 'dark' }
      : { viewport: { width: 1440, height: 900 }, colorScheme: 'dark' });
    await page.clock.install();
    let health = {}, ownHealth = {}, closing = false, available = true, boot = 1;
    const reply = async (remote, action, live) => {
      if (action === 'machine') return remote && !available ? { status: 503, body: {} } : { status: 200, body: remote ? { ...peer, ...(ssh && { name: 'Maple daemon' }) } : own };
      if (action === 'list') return { status: 200, body: { conversations: [], lists: {}, cursor: 0 } };
      if (action === 'events') {
        // A machine that is gone answers at once: later than the moved clock, openDist's fetch ends the poll with the last good answer.
        if (remote && live && !available) return { status: 503, body: { error: 'daemon-unavailable' } };
        if (live) await new Promise(resolve => setTimeout(resolve, 100));
        return { status: 200, body: { events: [], cursor: 0, ...(live && (remote ? { health, closing, boot } : { health: ownHealth })) } };
      }
      return { status: 404, body: {} };
    };
    await page.addInitScript(([key, linked]) => {
      localStorage.setItem(key, JSON.stringify(linked ? [linked] : []));
      sessionStorage.setItem('p9-csrf', 'test-csrf');
    }, [MACHINES_STORAGE_KEY, ssh || single ? null : peer]);
    if (phone) {
      await page.route(origin + '/next/', async route => {
        const response = await route.fetch();
        await route.fulfill({ response, body: (await response.text()).replace(/<head[^>]*>/, head => head + '<meta name="p9-remote" content="1">') });
      });
      await page.route(/\/(machine|chat(?:\/events)?|machines\/pass-for|auth\/pass)(?:\?|$)/, async route => {
        const url = new URL(route.request().url());
        const remote = url.origin === peer.address;
        const headers = { 'access-control-allow-origin': origin, 'access-control-allow-credentials': 'true',
          'access-control-allow-methods': 'GET, POST, OPTIONS', 'access-control-allow-headers': 'content-type, x-p9-csrf, x-p9-op' };
        if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
        if (url.pathname === '/machines/pass-for') return route.fulfill({ headers, json: { pass: 'test-pass', origin: peer.address } });
        if (url.pathname === '/auth/pass') return route.fulfill({ headers, json: { csrf: 'test-peer-csrf' } });
        const action = { '/machine': 'machine', '/chat': 'list', '/chat/events': 'events' }[url.pathname];
        const result = await reply(remote, action, Number(url.searchParams.get('wait')) > 0);
        await route.fulfill({ headers, status: result.status, json: result.body });
      });
    } else {
      await page.exposeFunction('ownReply', (action, body) => reply(ssh, action, !!body?.wait));
      await page.exposeFunction('peerReply', (action, body) => reply(true, action, !!body?.wait));
      await page.addInitScript(mode => {
        window.p9 = {
          chat: window.ownReply, machineChat: (_address, action, body) => window.peerReply(action, body),
          restartService: () => { throw new Error('Unexpected restart'); },
          ...(mode === 'ssh' && { server: async () => ({ host: 'maple', self: 'cedar', names: { maple: 'Maple Server' } }) }),
          ...(mode === 'single' && { server: async () => ({ host: null, self: 'cedar', hosts: ['git.example.test'] }) }),
        };
      }, mode);
    }
    await page.goto(origin + '/next/');
    const slowNotice = { at: Date.now(), kind: 'P9', level: 'warn', txt: slow };
    if (single) {
      ownHealth = { loop: slowNotice };
      await toast(page, slow).waitFor();
      await page.close();
      continue;
    }
    health = { loop: slowNotice, machine: { at: Date.now(), kind: 'memory', level: 'warn', txt: low } };
    await toast(page, 'Maple Server: ' + slow).waitFor({ timeout: 10000 });
    await toast(page, 'Maple Server is low on memory: 1 GB left.').waitFor();
    if (mode === 'desktop') {
      ownHealth = { loop: slowNotice };
      await toast(page, 'Cedar Desk: ' + slow).waitFor();
      await page.getByRole('button', { name: /^Notification Center/ }).click();
      const center = page.locator('[data-slot="notification-center"]');
      for (const name of ['Cedar Desk', 'Maple Server']) await center.getByText(name + ': ' + slow, { exact: true }).waitFor();
      await page.keyboard.press('Escape');
    }
    health = { loop: { at: Date.now(), kind: 'P9', level: 'ok', txt: back } };
    await toast(page, 'Maple Server: ' + back).waitFor();
    if (mode === 'desktop') {
      health.ledger = { at: Date.now(), kind: 'P9', level: 'bad', txt: advice, restart: true };
      const linkedAdvice = 'Maple Server: Check the disk, then restart P9 on Maple Server.';
      await toast(page, linkedAdvice).waitFor();
      await page.getByRole('button', { name: /^Notification Center/ }).click();
      const center = page.locator('[data-slot="notification-center"]');
      await center.getByText('Cedar Desk: ' + slow, { exact: true }).waitFor();
      await center.getByText('Maple Server: ' + back, { exact: true }).waitFor();
      assert.equal(await center.getByText('Maple Server: ' + slow, { exact: true }).count(), 0);
      await center.getByText(linkedAdvice, { exact: true }).click();
      const alert = page.locator('[data-slot="alert-window"]');
      await alert.getByText(linkedAdvice, { exact: true }).waitFor();
      assert.equal(await alert.getByRole('button', { name: 'Restart P9' }).count(), 0);
      await page.keyboard.press('Escape');
    }
    closing = true;
    await toast(page, 'Maple Server: P9 is restarting or shutting down. This window reconnects by itself and says when it is back.').waitFor();
    closing = false;
    boot++;
    await toast(page, 'Maple Server: P9 restarted and is back up.').waitFor();
    available = false;
    await clockUntil(page, 'Maple Server lost', () => toast(page, "Maple Server isn't answering. This window keeps trying and says when it is back.").isVisible());
    if (!process.env.GITHUB_ACTIONS) {
      const stopped = page.locator('[data-slot="toast"]', { hasText: "Maple Server isn't answering." });
      console.log(`P9_SHOT linked-off-${mode} ` + (await page.screenshot()).toString('base64'));
      await stopped.getByRole('button', { name: 'Open' }).click();
      await page.locator('[data-slot="alert-window"]').waitFor();
      for (const theme of ['dark', 'light']) {
        await page.evaluate(dark => document.documentElement.classList.toggle('dark', dark), theme === 'dark');
        await page.waitForTimeout(250);
        console.log(`P9_SHOT machine-notice-${mode}-${theme} ` + (await page.screenshot()).toString('base64'));
      }
      await page.keyboard.press('Escape');
    }
    available = true;
    await toast(page, 'Maple Server is answering again.').waitFor();
    await page.close();
  }
});

// A desktop page whose own P9 and two linked ones are answered from here: each far.* and own can be changed as the test goes.
// machine and server are what the page waits for before it knows its own machine's name.
async function noticeDesk(t, { server: serverAnswer = null, own = {} } = {}) {
  const { server, browser } = await openDist(t);
  const make = (name, over) => ({ id: randomUUID(), name, address: `https://${name.split(' ')[0].toLowerCase()}.example.test`, health: {}, events: [], up: true, boot: 1,
    chat: { id: randomUUID(), provider: 'claude', title: 'Copy to ' + name, state: 'idle', created: 1, used: 1, sent: true }, asked: 0, ready: Promise.resolve(), ...over });
  const desk = { own: make('Cedar Desk', own), maple: make('Maple Server'), birch: make('Birch Server') };
  let links = [desk.maple, desk.birch], cursor = 0;
  const reply = async (m, action, body) => {
    if (action === 'machine') m.asked++;
    if (!m.up) return { status: 503, body: { error: 'daemon-unavailable', ...(m === desk.own && desk.host && { host: desk.host }) } };
    if (action === 'machine') { await m.ready; return { status: 200, body: { id: m.id, name: m.name, protocol: 1 } }; }
    if (action === 'machineLink' && m === desk.own) {
      if (body?.unlink) links = links.filter((l) => l.id !== body.unlink);
      return { status: 200, body: { links: links.map((l) => ({ machineId: l.id, name: l.name, origin: l.address })), requests: [], outbound: [] } };
    }
    if (action === 'list') return { status: 200, body: { conversations: m === desk.own && !m.listed ? [] : [m.chat], lists: {}, cursor } };
    if (action === 'events') {
      if (body?.wait) await new Promise((resolve) => setTimeout(resolve, 100));
      const events = body?.wait ? m.events.splice(0).map((e) => ({ ...e, seq: ++cursor, at: Date.now() })) : [];
      return { status: 200, body: { events, cursor, boot: m.boot, ...(body?.wait && Object.keys(m.health).length && { health: m.health }) } };
    }
    return { status: 404, body: {} };
  };
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, colorScheme: 'dark' });
  await page.clock.install();
  await page.exposeFunction('ownReply', (action, body) => reply(desk.own, action, body));
  await page.exposeFunction('peerReply', (address, action, body) => reply([desk.maple, desk.birch].find((m) => m.address === address), action, body));
  await page.exposeFunction('serverReply', () => serverAnswer);
  await page.addInitScript(() => {
    window.said = []; // every toast's words, also one that is gone again
    addEventListener('DOMContentLoaded', () => new MutationObserver(() => {
      for (const el of document.querySelectorAll('[data-slot="toast"]')) if (!window.said.includes(el.textContent)) window.said.push(el.textContent);
    }).observe(document.body, { childList: true, subtree: true, characterData: true }));
    window.p9 = {
      version: '0.2.0', chat: window.ownReply, machineChat: window.peerReply, server: window.serverReply,
      getSettings: async () => ({ zoom: 1, closeOnSend: false, focus: { chat: true, dev: true, bento: true }, pet: {}, name: '' }),
      setSettings: async (s) => s, remotes: async () => ({ remotes: [], names: {} }), mission: async () => ({ status: 200, body: { queue: [] } }),
    };
  });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  const center = page.locator('[data-slot="notification-center"]');
  return Object.assign(desk, { page, center,
    toast: (text) => page.locator('[data-slot="toast"]').getByText(text, { exact: true }).first().waitFor({ timeout: 45000 }), // "isn't answering" is said after 30 s
    said: () => page.evaluate(() => window.said.join('\n')),
    openCenter: async () => { await page.getByRole('button', { name: /^Notification Center/ }).click(); await center.waitFor(); },
    has: (text) => center.getByText(text, { exact: true }).waitFor({ timeout: 5000 }),
    gone: (text) => center.getByText(text, { exact: true }).waitFor({ state: 'detached', timeout: 5000 }),
    shot: async (name) => { if (process.env.GITHUB_ACTIONS) return; await page.waitForTimeout(300); console.log(`P9_SHOT ${name} ` + (await page.screenshot()).toString('base64')); },
    // Time on the page's clock, a second at a time, so each answer is in before the next timer.
    go: async (seconds) => { for (let i = 0; i < seconds; i++) { await page.clock.runFor(1000); await page.waitForTimeout(40); } } });
}
const standing = (txt, over) => ({ at: Date.now(), kind: 'P9', level: 'warn', txt, ...over });
const SLOW = 'P9 is answering slowly.', LOW = 'This computer is low on memory: 1 GB left.';

test('/next: a warning standing when the page opens is said once this machine\'s name is known, with it', { timeout: 60000 }, async (t) => {
  for (const late of ['machine', 'server']) {
    let answer; const wait = new Promise((resolve) => { answer = resolve; });
    const ssh = { host: 'cedar', self: 'laptop', names: { cedar: 'Cedar Office' } };
    const desk = await noticeDesk(t, { server: late === 'server' ? wait.then(() => ssh) : { host: null, self: 'cedar', names: {} },
      own: { health: { loop: standing(SLOW), machine: standing(LOW) }, ...(late === 'machine' && { ready: wait }) } });
    await desk.page.getByRole('button', { name: /^Notification Center/ }).waitFor();
    await desk.page.waitForTimeout(1000);
    assert.equal(await desk.said(), '', 'nothing is said under a wrong name while the name is not known: ' + late);
    // Over before the name is known: neither the warning nor its end is news.
    desk.own.health = { loop: desk.own.health.loop, machine: standing('This computer has enough memory again.', { at: Date.now() + 1, level: 'ok' }) };
    await desk.page.waitForTimeout(500);
    answer();
    const name = late === 'server' ? 'Cedar Office' : 'Cedar Desk';
    await desk.toast(`${name}: ${SLOW}`);
    await desk.openCenter();
    await desk.has(`${name}: ${SLOW}`);
    assert.equal(await desk.center.getByText(SLOW).count(), 1);
    assert.doesNotMatch(await desk.said(), /memory/);
    await desk.shot('standing-' + late);
    await desk.page.close();
  }
});

test('/next: a warning is still said when this window does not learn which machine it shows', { timeout: 60000 }, async (t) => {
  const desk = await noticeDesk(t, { server: new Promise(() => {}), own: { health: { loop: standing(SLOW) } } });
  await desk.page.getByRole('button', { name: /^Notification Center/ }).waitFor();
  await desk.page.waitForTimeout(1000);
  assert.equal(await desk.said(), '');
  await desk.page.clock.fastForward(6000);
  await desk.toast(`Cedar Desk: ${SLOW}`);
  await desk.page.close();
});

test('/next: a linked machine back after a long outage loses its own stale notices only', { timeout: 60000 }, async (t) => {
  const desk = await noticeDesk(t, { server: { host: null, self: 'cedar', names: {} } });
  for (const m of [desk.maple, desk.birch]) m.health = { loop: standing(SLOW), machine: standing(LOW), 'job:1': standing('"Backup": it failed.', { kind: 'Scheduled job', level: 'bad' }) };
  for (const m of [desk.maple, desk.birch]) await desk.toast(`${m.name}: ${SLOW}`);
  const asked = desk.maple.asked;
  desk.maple.up = false;
  const lost = "Maple Server isn't answering. This window keeps trying and says when it is back.";
  await clockUntil(desk.page, 'Maple Server lost', async () => (await desk.said()).includes(lost));
  await desk.page.clock.fastForward(31000); // the next look at each machine, which finds this one offline
  await waitFor(() => desk.maple.asked >= asked + 3, 'Maple Server called offline');
  await desk.openCenter();
  await desk.has(lost);
  desk.maple.health = { machine: desk.maple.health.machine };
  desk.maple.up = true;
  await desk.page.clock.fastForward(31000);
  await desk.gone(lost);
  await desk.gone(`Maple Server: ${SLOW}`);
  await desk.has('Maple Server is low on memory: 1 GB left.');
  await desk.has('Maple Server: "Backup": it failed.');
  for (const text of [`Birch Server: ${SLOW}`, 'Birch Server is low on memory: 1 GB left.', 'Birch Server: "Backup": it failed.']) await desk.has(text);
  await desk.shot('back-after-outage');
  await desk.page.close();
});

// This page's own P9 reached over a network (its 503 names the host, as main's does for a remote over SSH), and two linked ones.
const overNetwork = async (t, more) => {
  const desk = await noticeDesk(t, { server: { host: 'cedar', self: 'laptop', names: { cedar: 'Cedar Desk' } }, ...more });
  desk.host = 'cedar';
  await waitFor(() => desk.maple.asked && desk.birch.asked, 'the linked machines asked');
  await desk.go(3);
  return Object.assign(desk, { line: desk.page.locator('[data-slot="chat-feed"]'), all: (up) => { for (const m of [desk.own, desk.maple, desk.birch]) m.up = up; } });
};
const GONE = (name) => `${name} isn't answering. This window keeps trying and says when it is back.`;

test('/next: a network that drops five times, for 20 s and for 40 s, gives no notice of any machine', { timeout: 120000 }, async (t) => {
  const desk = await overNetwork(t);
  for (let n = 0; n < 5; n++) for (const seconds of [20, 40]) {
    desk.all(false); await desk.go(seconds);
    assert.equal(await desk.line.textContent(), seconds === 40 ? 'Reconnecting…' : 'Chat live', `${seconds} s, time ${n + 1}`);
    desk.all(true); await desk.go(6);
    assert.equal(await desk.line.textContent(), 'Chat live');
  }
  assert.equal(await desk.said(), '');
  await desk.openCenter();
  assert.equal(await desk.center.getByText(/answering/).count(), 0);
  await desk.page.close();
});

test('/next: a linked machine that is off while this page\'s own P9 answers is said once after 30 s and once when back, and at most once in ten minutes', { timeout: 120000 }, async (t) => {
  const desk = await overNetwork(t);
  const clear = () => desk.page.evaluate(() => { window.said = []; });
  desk.maple.up = false; await desk.go(26);
  assert.equal(await desk.said(), '', 'not before its 30 s');
  await desk.go(8);
  assert.match(await desk.said(), /^Maple Server isn't answering\. This window keeps trying/);
  await clear(); await desk.go(60);
  assert.doesNotMatch(await desk.said(), /answering/, 'once');
  desk.maple.up = true; await desk.go(33);
  assert.match(await desk.said(), /Maple Server is answering again\./);
  // Again within the ten minutes: nothing, going or coming back.
  await desk.page.waitForFunction(() => !document.querySelector('[data-slot="toast"]'), null, { timeout: 20000 });
  await clear(); desk.maple.up = false; await desk.go(45); desk.maple.up = true; await desk.go(33);
  assert.equal(await desk.said(), '', 'at most one pair in ten minutes');
  await desk.page.clock.fastForward(600000); await desk.go(3);
  desk.maple.up = false; await desk.go(35);
  assert.match(await desk.said(), /Maple Server isn't answering/, 'and said again later');
  await desk.page.close();
});

test('/next: this page\'s own P9 not answering while a linked one does is that P9 down, not the network', { timeout: 60000 }, async (t) => {
  const desk = await overNetwork(t, { own: { listed: true } }); // its own chat is the open one
  desk.own.up = false; await desk.go(26);
  assert.deepEqual([await desk.said(), await desk.line.textContent()], ['', 'Chat live']);
  await desk.go(11);
  assert.equal(await desk.line.textContent(), 'Chat offline');
  await desk.page.getByText("P9 isn't answering on Cedar Desk. Retrying…", { exact: true }).first().waitFor({ timeout: 5000 });
  await desk.toast(GONE('Cedar Desk'));
  assert.doesNotMatch(await desk.said(), /Maple|Birch/);
  desk.own.up = true; await desk.go(6);
  await desk.toast('Cedar Desk is answering again.');
  assert.equal(await desk.line.textContent(), 'Chat live');
  await desk.page.close();
});

test('/next: unlinking a machine clears its notices only, also one with no machine in its words', { timeout: 60000 }, async (t) => {
  const desk = await noticeDesk(t, { server: { host: null, self: 'cedar', names: {} }, own: { health: { loop: standing(SLOW) } } });
  for (const m of [desk.maple, desk.birch]) {
    m.health = { loop: standing(SLOW) };
    m.events.push({ type: 'macro', conversation: m.chat.id, data: { run: { id: 'run-1', name: 'Copy to ' + m.name, state: 'exited', code: 0 } } });
    m.events.push({ type: 'archived', conversation: m.chat.id, data: { archived: true, auto: { hours: m === desk.maple ? 24 : 48, at: Date.now() + (m === desk.maple ? 1 : 2) } } });
  }
  for (const name of ['Cedar Desk', 'Maple Server', 'Birch Server']) await desk.toast(`${name}: ${SLOW}`);
  for (const name of ['Maple Server', 'Birch Server']) await waitFor(async () => (await desk.said()).includes(`Copy to ${name} finished`), 'the macro end of ' + name);
  const { page } = desk;
  await desk.openCenter();
  const archived = (hours) => `Archived 1 chat unused for ${hours} hours. Nothing was deleted: the Archived page brings them back.`;
  for (const hours of [24, 48]) await desk.has(archived(hours));
  await page.keyboard.press('Escape');
  await desk.center.waitFor({ state: 'detached' });
  page.on('dialog', (d) => d.accept());
  await page.locator('[data-slot="sidebar-footer-settings"]').click();
  await page.getByRole('button', { name: 'Remote Connect' }).click();
  await page.getByRole('button', { name: 'Unlink machine Maple Server' }).click();
  await page.getByRole('button', { name: 'Unlink machine Maple Server' }).waitFor({ state: 'detached' });
  await page.keyboard.press('Escape');
  await desk.openCenter();
  await desk.gone(`Maple Server: ${SLOW}`);
  await desk.gone('Copy to Maple Server finished');
  await desk.has(archived(48));
  await desk.gone(archived(24));
  await desk.has('Copy to Birch Server finished');
  for (const name of ['Cedar Desk', 'Birch Server']) await desk.has(`${name}: ${SLOW}`);
  await desk.shot('after-unlink');
  await page.close();
});

test('/next: a machine whose P9 restarts quickly loses the warnings its new P9 does not report', { timeout: 60000 }, async (t) => {
  const FAILED = '"Backup": it failed.', job = () => standing(FAILED, { kind: 'Scheduled job', level: 'bad' });
  const desk = await noticeDesk(t, { server: { host: null, self: 'cedar', names: {} }, own: { health: { loop: standing(SLOW), 'job:1': job() } } });
  for (const m of [desk.maple, desk.birch]) m.health = { loop: standing(SLOW), machine: standing(LOW), 'job:2': job() };
  for (const name of ['Cedar Desk', 'Maple Server', 'Birch Server']) await desk.toast(`${name}: ${SLOW}`);
  desk.maple.health = { machine: desk.maple.health.machine };
  desk.maple.boot = 2;
  await desk.openCenter();
  await desk.gone(`Maple Server: ${SLOW}`);
  await desk.has('Maple Server is low on memory: 1 GB left.');
  for (const text of [`Cedar Desk: ${SLOW}`, `Birch Server: ${SLOW}`, 'Birch Server is low on memory: 1 GB left.']) await desk.has(text);
  // This page's own P9 the same way.
  desk.own.health = {};
  desk.own.boot = 2;
  await desk.has('Cedar Desk: P9 restarted and is back up.');
  await desk.gone(`Cedar Desk: ${SLOW}`);
  for (const text of [`Birch Server: ${SLOW}`, ...['Cedar Desk', 'Maple Server', 'Birch Server'].map((name) => `${name}: ${FAILED}`)]) await desk.has(text);
  assert.equal(await desk.center.getByText(/^Maple Server: P9 restarted/).count(), 0, 'a linked machine is only said to be back when it was said to be gone');
  await desk.shot('quick-restart');
  await desk.page.close();
});

test('/next: a failed job whose notice still waited for the machine\'s name when the page closed is said by the next page, once', { timeout: 60000 }, async (t) => {
  let answer; const wait = new Promise((resolve) => { answer = resolve; });
  const desk = await noticeDesk(t, { server: { host: null, self: 'cedar', names: {} },
    own: { ready: wait, health: { 'job:1': standing('"Backup": it failed.', { kind: 'Scheduled job', level: 'bad' }) } } });
  const bell = desk.page.getByRole('button', { name: /^Notification Center/ });
  await bell.waitFor();
  await desk.page.waitForTimeout(1000);
  assert.equal(await desk.said(), '');
  await desk.page.reload();
  answer();
  await desk.toast('Cedar Desk: "Backup": it failed.');
  await desk.page.reload();
  await bell.waitFor();
  await desk.page.waitForTimeout(1500);
  assert.equal(await desk.said(), '', 'said once on this device');
  // Both machines' failures wait in the bell again, each until it is dismissed. A job's ID is its own on every machine.
  desk.maple.health = { 'job:2': standing('"Backup": it failed.', { kind: 'Scheduled job', level: 'bad' }) };
  await desk.toast('Maple Server: "Backup": it failed.');
  await desk.page.reload();
  await desk.openCenter();
  for (const name of ['Cedar Desk', 'Maple Server']) await desk.has(`${name}: "Backup": it failed.`);
  await desk.center.locator('[data-slot="center-notice"]').filter({ hasText: 'Maple Server' }).getByRole('button', { name: /^Dismiss/ }).click();
  await desk.page.reload();
  await desk.openCenter();
  await desk.has('Cedar Desk: "Backup": it failed.');
  await desk.page.waitForTimeout(1500);
  await desk.gone('Maple Server: "Backup": it failed.');
  await desk.page.close();
});

test('/next: a linked machine\'s tools server notice says to restart P9 there', { timeout: 60000 }, async (t) => {
  const desk = await noticeDesk(t, { server: { host: null, self: 'cedar', names: {} } });
  desk.maple.health = { 'tools-server': standing("P9's tools server could not start (EADDRINUSE), so agents reach P9's tools through the relay instead. Restarting P9 (Settings > Maintenance > Restart daemon) tries again.") };
  const said = "Maple Server: P9's tools server could not start (EADDRINUSE), so agents reach P9's tools through the relay instead. Restarting P9 on Maple Server tries again.";
  await desk.toast(said);
  await desk.openCenter();
  await desk.center.getByText(said, { exact: true }).click();
  await desk.page.locator('[data-slot="alert-window"]').getByText(said, { exact: true }).waitFor();
  await desk.shot('tools-server');
  await desk.page.setViewportSize({ width: 390, height: 844 });
  await desk.shot('tools-server-phone');
  await desk.page.setViewportSize({ width: 1440, height: 900 });
  // The same for its private address, which only its own Settings turn on.
  desk.maple.health = { 'phone-address': standing("P9 could not reopen this machine's private https address, so the phone and linked machines cannot reach it. Settings > Remote Connect > Private https address turns it on again.") };
  await desk.toast("Maple Server: P9 could not reopen this machine's private https address, so the phone and linked machines cannot reach it. In P9 on Maple Server, Settings > Remote Connect > Private https address turns it on again.");
  await desk.shot('phone-address');
  await desk.page.setViewportSize({ width: 390, height: 844 });
  await desk.shot('phone-address-phone');
  await desk.page.close();
});
});
