// Remote chat recovery after a sleep or dropped tunnel, and after transient or terminal errors in chat-view.
import test from 'node:test';
import assert from 'node:assert/strict';
import { chmod, mkdir, mkdtemp, readFile, symlink, unlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { _electron } from '@playwright/test';
import { daemon, http, authenticated, root } from './helpers.mjs';
import { installChat } from '../apps/web/src/chat-view.mjs';

const skip = process.platform === 'win32' ? 'Unix sockets and sh' : false;
const call = (instance, route, method = 'GET', body) => http({
  socketPath: path.join(instance.state, 'daemon.sock'),
  route,
  method,
  headers: {
    ...authenticated(instance.credentials),
    ...(body === undefined ? {} : { 'content-type': 'application/json', 'x-p9-op': crypto.randomUUID() }),
  },
  body: body === undefined ? undefined : JSON.stringify(body),
}).then((result) => ({ status: result.status, ...JSON.parse(result.text) }));

async function waitTurn(instance, chatId, expectedText) {
  for (let i = 0; i < 60; i += 1) {
    const res = await call(instance, `/chat/events?after=0&only=${chatId}`);
    if (res.events?.some((e) => e.data?.content?.text?.includes(expectedText))) return;
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  throw new Error('timed out waiting for daemon reply: ' + expectedText);
}

function makeChatFixture(t, chatHandler, overrides = {}) {
  const ac = new AbortController();
  const listeners = new Map();
  const prevWin = globalThis.window;
  const prevDoc = globalThis.document;
  const prevAdd = globalThis.addEventListener;
  const prevRem = globalThis.removeEventListener;
  const prevInt = globalThis.setInterval;
  const prevLSDesc = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');

  globalThis.setInterval = () => 0;
  globalThis.addEventListener = (type, fn) => {
    if (!listeners.has(type)) listeners.set(type, new Set());
    listeners.get(type).add(fn);
  };
  globalThis.removeEventListener = (type, fn) => listeners.get(type)?.delete(fn);
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: () => null, setItem: () => {}, removeItem: () => {} } });
  const stubEl = () => ({ onclick: null, onkeydown: null, addEventListener: () => {}, querySelectorAll: () => [], dataset: {}, hidden: true, innerHTML: '', children: [] });
  globalThis.document = { hasFocus: () => false, hidden: true, querySelectorAll: () => [], getElementById: stubEl, body: { insertAdjacentHTML: () => {}, appendChild: () => {}, querySelectorAll: () => [] } };
  globalThis.window = {
    addEventListener: globalThis.addEventListener,
    removeEventListener: globalThis.removeEventListener,
    p9: { chat: chatHandler },
  };

  let loopDone = Promise.resolve();
  t.after(async () => {
    ac.abort();
    await loopDone;
    globalThis.window = prevWin;
    globalThis.document = prevDoc;
    globalThis.addEventListener = prevAdd;
    globalThis.removeEventListener = prevRem;
    globalThis.setInterval = prevInt;
    if (prevLSDesc) Object.defineProperty(globalThis, 'localStorage', prevLSDesc);
    else delete globalThis.localStorage;
  });

  const outer = {
    lifetime: ac,
    setTimeout: (fn, ms) => setTimeout(fn, Math.min(ms, 25)),
    S: { sessions: [], open: [], focus: 'chat', split: false, projects: [], files: false, termOpen: {}, loaded: false },
    FX: {},
    mdl: { open: false },
    side: { current: () => null, close: () => {}, refresh: () => {} },
    names: { claude: 'Claude' },
    liveChat: { on: false, cursor: 0, stop: () => {} },
    liveMission: { on: false },
    tickPets: () => {},
    closedChats: new Set(),
    startMode: () => 'Manual',
    takeLists: () => false,
    loadProfiles: async () => {},
    loadStarts: async () => {},
    loadProjects: () => {},
    moveReloaded: () => {},
    renderTabs: () => {},
    renderCards: () => {},
    renderSideChat: () => {},
    renderTree: () => {},
    keepUnseen: () => {},
    bottoms: { disconnect: () => {}, observe: () => {} },
    $: () => ({ dataset: {}, querySelectorAll: () => [], innerHTML: '', children: [] }),
    ...overrides,
  };
  const chat = installChat(outer);
  const startLoop = () => { loopDone = chat.loadChat().catch((e) => e); return loopDone; };
  return { ac, outer, chat, startLoop };
}

test('chat-view main loop recovers on its retry timer after a bridge rejection and throwing event, and history keeps retrying every refusal until it loads', { timeout: 30000 }, async (t) => {
  const chatId = '11111111-1111-4111-8111-111111111111';
  const stubId = '22222222-2222-4222-8222-222222222222';
  const outdatedId = '33333333-3333-4333-8333-333333333333';
  let eventStep = 0;
  let stubCalls = 0;
  let outdatedCalls = 0;
  let threwInProject = false;
  const observedLoadErrors = [];

  const { outer, chat, startLoop } = makeChatFixture(t, async (action, payload = {}) => {
    if (action === 'agents') return { status: 200, body: { agents: [] } };
    if (action === 'list') {
      return {
        status: 200,
        body: {
          conversations: [
            { id: chatId, provider: 'claude', title: 'Open chat', state: 'running', created: 1, used: 1 },
            { id: stubId, provider: 'claude', title: 'Stub chat', state: 'stopped', created: 2, used: 2 },
            { id: outdatedId, provider: 'claude', title: 'Outdated chat', state: 'stopped', created: 3, used: 3 },
          ],
          lists: {},
        },
      };
    }
    if (action === 'events' && payload.only?.[0] === chatId) return { status: 200, body: { cursor: 1, events: [] } };
    if (action === 'events' && payload.only?.[0] === stubId) {
      stubCalls += 1;
      if (stubCalls === 1) return { status: 503, body: { error: 'daemon-unavailable', host: 'test-host' } };
      return {
        status: 200,
        body: {
          cursor: 2,
          events: [{ cursor: 1, conversation: stubId, type: 'update', data: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'stub loaded' } } }],
        },
      };
    }
    if (action === 'events' && payload.only?.[0] === outdatedId) {
      outdatedCalls += 1;
      if (outdatedCalls === 1) return { status: 404, body: { error: 'daemon-outdated', host: 'test-host' } };
      if (outdatedCalls === 2) return { status: 401, body: { error: 'unauthorized' } };
      return { status: 200, body: { cursor: 3, events: [{ cursor: 3, conversation: outdatedId, type: 'update', data: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'outdated loaded' } } }] } };
    }
    if (action === 'events') {
      eventStep += 1;
      if (eventStep === 1) return { status: 200, body: { cursor: 1, events: [] } };
      if (eventStep === 2) throw new Error('transient bridge drop');
      if (eventStep === 3) return { status: 200, body: { cursor: 2, events: [{ cursor: 2, conversation: chatId, type: 'project', data: {} }] } };
      if (eventStep === 4) {
        return {
          status: 200,
          body: {
            cursor: 3,
            events: [{ cursor: 3, conversation: chatId, type: 'update', data: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'after throw' } } }],
          },
        };
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
      return { status: 200, body: { cursor: 3, events: [] } };
    }
    return { status: 200, body: {} };
  }, {
    loadProjects: () => {
      if (eventStep >= 3 && !threwInProject) { threwInProject = true; throw new Error('project refresh failed'); }
    },
  });

  startLoop();

  // Recovers on its own retry timer (no p9:remote-up dispatch).
  const openChat = () => outer.S.sessions.find((s) => s.id === chatId);
  const hasReply = () => Boolean(openChat()?.events?.some((e) => e.text?.includes('after throw')));
  for (let i = 0; i < 80 && !hasReply(); i += 1) await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(hasReply(), true, 'main loop delivered reply after bridge rejection and throwing event');

  // Transient 503 retries and recovers.
  const stub = outer.S.sessions.find((s) => s.id === stubId);
  assert.ok(stub?.stub, 'stopped chat starts as stub');
  outer.renderSideChat = () => { if (stub.loadError) observedLoadErrors.push(stub.loadError); };
  await chat.history(stub);
  assert.ok(observedLoadErrors.some((m) => /Cannot reach test-host/i.test(m)), 'stub recorded unreachable message instead of silent Loading');
  assert.equal(stub.stub, false, 'stub finished loading after retry');
  assert.equal(stub.loadError ?? null, null, 'loadError cleared after load');
  const callsAfterLoad = stubCalls;
  await chat.history(stub);
  assert.equal(stubCalls, callsAfterLoad, 'a chat already loaded is not read or replayed again');

  // A 404 daemon-outdated says so, and it and a 401 (a daemon restarting under a live tunnel) are retried until history loads.
  const outdated = outer.S.sessions.find((s) => s.id === outdatedId);
  observedLoadErrors.length = 0;
  outer.renderSideChat = () => { if (outdated.loadError) observedLoadErrors.push(outdated.loadError); };
  const ok = await chat.history(outdated);
  assert.ok(observedLoadErrors.some((m) => /out of date/i.test(m)), 'the 404 named the version mismatch');
  assert.ok(observedLoadErrors.some((m) => /refused this window \(unauthorized\)/i.test(m)), 'the 401 says P9 answered and refused, not that it is unreachable');
  assert.equal(outdatedCalls, 3, 'the 404 and the 401 were both retried');
  assert.equal(ok, true, 'history completed after the refusals');
  assert.equal(outdated.stub, false, 'the chat loaded');
  assert.equal(outdated.loadError ?? null, null, 'loadError cleared after load');
});

test('history isolates draw errors from buffered live events and ignores stale responses across a jump', { timeout: 30000 }, async (t) => {
  const stubId = '44444444-4444-4444-8444-444444444444';
  const jumpId = '55555555-5555-4555-8555-555555555555';
  let eventStep = 0;
  let stubCalls = 0;
  let threwOnDraw = false;
  let releaseStale;
  const staleReady = new Promise((resolve) => { releaseStale = resolve; });
  let staleStarted;
  const staleIn = new Promise((resolve) => { staleStarted = resolve; });

  const { outer, chat, startLoop } = makeChatFixture(t, async (action, payload = {}) => {
    if (action === 'agents') return { status: 200, body: { agents: [] } };
    if (action === 'list') {
      return {
        status: 200,
        body: {
          conversations: [
            { id: stubId, provider: 'claude', title: 'Buffered stub', state: 'stopped', created: 1, used: 1 },
            { id: jumpId, provider: 'claude', title: 'Jump stub', state: 'stopped', created: 2, used: 2 },
          ],
          lists: {},
        },
      };
    }
    if (action === 'events' && payload.only?.[0] === stubId) {
      stubCalls += 1;
      if (stubCalls === 1) return { status: 503, body: { error: 'daemon-unavailable', host: 'test-host' } };
      return {
        status: 200,
        body: {
          cursor: 5,
          events: [{ cursor: 5, conversation: stubId, type: 'update', data: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'older history' } } }],
        },
      };
    }
    if (action === 'events' && payload.only?.[0] === jumpId) {
      staleStarted();
      await staleReady;
      return { status: 503, body: { error: 'daemon-unavailable', host: 'stale-host' } };
    }
    if (action === 'events' && Array.isArray(payload.only) && payload.only.length === 0) {
      return { status: 200, body: { cursor: 600, events: [] } };
    }
    if (action === 'events') {
      eventStep += 1;
      if (eventStep === 1) return { status: 200, body: { cursor: 5, events: [] } };
      if (eventStep === 2) {
        return {
          status: 200,
          body: {
            cursor: 6,
            events: [{ cursor: 6, conversation: stubId, type: 'update', data: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'live reply' } } }],
          },
        };
      }
      if (eventStep === 3) {
        // Wait until the test starts the stale history call on jumpId, then return a 500-event page to trigger jumpNow().
        await staleIn;
        const bulk = Array.from({ length: 500 }, (_, i) => ({ cursor: 10 + i, conversation: stubId, type: 'noop', data: {} }));
        return { status: 200, body: { cursor: 510, events: bulk } };
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
      return { status: 200, body: { cursor: 600, events: [] } };
    }
    return { status: 200, body: {} };
  }, {
    renderSideChat: () => {
      const s = outer.S.sessions.find((x) => x.id === stubId);
      if (s?.loadError && !threwOnDraw) { threwOnDraw = true; throw new Error('transient paint throw'); }
    },
  });

  t.after(() => { releaseStale(); staleStarted(); });
  startLoop();

  // Wait for behind() to finish after the first 503 + draw throw + second 200 retry.
  const stub = () => outer.S.sessions.find((s) => s.id === stubId);
  for (let i = 0; i < 80 && !(stub() && !stub().stub && !stub().behind); i += 1) await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(threwOnDraw, true, 'draw throw occurred during failed history render');
  const texts = stub().events.filter((e) => e.t === 'agent').map((e) => e.text);
  assert.deepEqual(texts, ['older historylive reply'], 'buffered live reply applied once in order after history completed');

  // Start a history call on jumpId, let the 500-event jump run, then release the stale 503 response.
  const beforeJump = outer.S.sessions.find((s) => s.id === jumpId);
  const staleJob = chat.history(beforeJump);
  for (let i = 0; i < 80 && outer.liveChat.cursor < 600; i += 1) await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(outer.liveChat.cursor, 600, '500-event jump completed');
  releaseStale();
  const staleOk = await staleJob;
  assert.equal(staleOk, false, 'stale history call exited without completing');
  const afterJump = outer.S.sessions.find((s) => s.id === jumpId);
  assert.equal(afterJump.loadError ?? null, null, 'stale 503 did not overwrite replacement stub loadError');
});

test('a buffered live reply drains after a history load that threw once, up to the same cutoff', { timeout: 30000 }, async (t) => {
  const stubId = '66666666-6666-4666-8666-666666666666';
  let lists = 0, delivered = false, eventStep = 0;
  const stubUntil = [];
  const { outer, startLoop } = makeChatFixture(t, async (action, payload = {}) => {
    if (action === 'agents') return { status: 200, body: { agents: [] } };
    if (action === 'list') { lists += 1; return { status: 200, body: { conversations: [{ id: stubId, provider: 'claude', title: 'Throw stub', state: 'stopped', created: 1, used: 1 }], lists: {} } }; }
    if (action === 'events' && payload.only?.[0] === stubId) {
      stubUntil.push(payload.until);
      const older = [{ cursor: 5, conversation: stubId, type: 'update', data: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'older history' } } }];
      // The first page is malformed: reading it throws inside history, before anything applies.
      if (stubUntil.length === 1) return { status: 200, body: { cursor: 5, get events() { throw new Error('malformed page'); } } };
      return { status: 200, body: { cursor: 5, events: older } };
    }
    if (action === 'events') {
      eventStep += 1;
      // The live reply comes once the window is caught up (the list read twice: at start and after the replay), so the stub waits for it.
      if (lists < 2 || delivered) { if (lists >= 2) await new Promise((resolve) => setTimeout(resolve, 50)); return { status: 200, body: { cursor: delivered ? 6 : 5, events: [] } }; }
      delivered = true;
      return { status: 200, body: { cursor: 6, events: [{ cursor: 6, conversation: stubId, type: 'update', data: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'live reply' } } }] } };
    }
    return { status: 200, body: {} };
  });
  startLoop();
  const stub = () => outer.S.sessions.find((s) => s.id === stubId);
  for (let i = 0; i < 100 && !(stub() && !stub().stub && !stub().behind); i += 1) await new Promise((resolve) => setTimeout(resolve, 30));
  assert.ok(stubUntil.length >= 2, 'the throwing load was tried again');
  assert.deepEqual([...new Set(stubUntil)], [5], 'every try used the cutoff before the buffered event');
  assert.equal(stub().behind ?? null, null, 'the live buffer drained');
  assert.deepEqual(stub().events.filter((e) => e.t === 'agent').map((e) => e.text), ['older historylive reply'], 'the buffered reply applied once, after history');
});
test('a bridge that refuses only: a pin or unpin landed between the full replay and the list shows as the list says', { timeout: 30000 }, async (t) => {
  const pin = '66666666-6666-4666-8666-666666666666', unpin = '77777777-7777-4777-8777-777777777777';
  let lists = 0, narrowed = 0, replays = 0, histories = 0;
  const { outer, startLoop } = makeChatFixture(t, async (action, payload = {}) => {
    if (action === 'agents') return { status: 200, body: { agents: [] } };
    // The loop's first list is read before the replay; every later one after a second window pinned one chat and unpinned the other.
    if (action === 'list') { lists += 1; const late = lists > 1; return { status: 200, body: { lists: {}, conversations: [
      { id: pin, provider: 'claude', title: 'Pinned in the gap', state: 'idle', created: 1, used: 1, pinned: late },
      { id: unpin, provider: 'claude', title: 'Unpinned in the gap', state: 'idle', created: 2, used: 2, pinned: !late }] } }; }
    if (action === 'events' && payload.only?.length === 0) { narrowed += 1; return { status: 400, body: { error: 'request-refused' } }; }
    if (action === 'events' && payload.only) { histories += 1; return { status: 200, body: { cursor: 3, events: [] } }; } // a stub's history
    if (action === 'events' && !payload.wait && !payload.after && ++replays) return { status: 200, body: { cursor: 3, events: [
      { cursor: 1, conversation: pin, type: 'created', data: { provider: 'claude', title: 'Pinned in the gap' } },
      { cursor: 2, conversation: unpin, type: 'created', data: { provider: 'claude', title: 'Unpinned in the gap' } },
      { cursor: 3, conversation: unpin, type: 'pinned', data: { on: true } }] } };
    // Every later read: the pin events are past the cursor and never come, so only the list can put them right.
    await new Promise((resolve) => setTimeout(resolve, 50));
    return { status: 200, body: { cursor: 3, events: [] } };
  }, { claimFresh: () => {}, live: { on: false } });
  // No tab open, so the replayed chats are not drawn: this fixture's page is only enough for stubs.
  outer.renderTabs = () => { outer.S.open.length = 0; };
  startLoop();
  for (let i = 0; i < 100 && !outer.S.loaded; i += 1) await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(outer.S.loaded, true, 'the replay ended and the list was read');
  assert.equal(narrowed, 1, 'the narrowed replay was asked once and refused');
  assert.ok(replays >= 1, 'then everything was replayed');
  assert.ok(lists >= 2, 'the list was read again after the replay');
  const at = (id) => outer.S.sessions.find((s) => s.id === id);
  assert.equal(histories, 0, 'both chats came from the replay: no stub of the list loaded its history');
  assert.equal(at(pin).pinned, true, 'a pin made after the replay was read shows');
  assert.equal(at(unpin).pinned, false, 'an unpin made after the replay was read shows');
});

test('remote chat survives a dropped-then-restored tunnel without switching modes', { skip, timeout: 120000 }, async (t) => {
  const fake = path.join(root, 'test/fake-acp-agent.mjs');
  const local = await daemon(t);
  const remote = await daemon(t, undefined, false, async () => ({ args: ['--acp-override', fake] }));

  // Create two chats on the remote: one stays running (open), one is stopped (loads as a stub when clicked).
  const chatOpen = (await call(remote, '/chat', 'POST', { provider: 'claude' })).conversation;
  assert.equal((await call(remote, `/chat/${chatOpen}/prompt`, 'POST', { text: 'before sleep' })).status, 202);
  await waitTurn(remote, chatOpen, 'before sleep');

  const chatStub = (await call(remote, '/chat', 'POST', { provider: 'claude' })).conversation;
  assert.equal((await call(remote, `/chat/${chatStub}/prompt`, 'POST', { text: 'stub message' })).status, 202);
  await waitTurn(remote, chatStub, 'stub message');
  assert.equal((await call(remote, `/chat/${chatStub}/stop`, 'POST', {})).status, 200);

  const directory = await mkdtemp(path.join(os.tmpdir(), 'p9-remote-sleep-'));
  const server = path.join(directory, 'server');
  const runtime = path.join(directory, 'local');
  const downMarker = path.join(directory, 'tunnel-down');
  const sshLog = path.join(directory, 'ssh.log');
  await mkdir(server);
  await mkdir(runtime, { mode: 0o700 });
  await symlink(remote.state, path.join(server, 'p9-foundation'));

  const ssh = path.join(directory, 'ssh');
  const q = (s) => "'" + s + "'";
  await writeFile(ssh, [
    '#!/bin/sh',
    `if [ -f ${q(downMarker)} ]; then exit 255; fi`,
    `FAKE_RUNTIME=${q(server)} FAKE_SSH_LOG=${q(sshLog)} exec ${q(process.execPath)} ${q(path.join(root, 'test/fake-ssh.mjs'))} "$@"`,
  ].join('\n') + '\n');
  await chmod(ssh, 0o755);

  const profile = path.join(directory, 'profile');
  await mkdir(profile);
  await writeFile(path.join(profile, 'p9-server.json'), JSON.stringify({ host: 'test-host' }));
  const env = { ...process.env, P9_SSH: ssh, XDG_RUNTIME_DIR: runtime };
  delete env.ELECTRON_RUN_AS_NODE;

  const app = await _electron.launch({
    args: [path.join(root, 'apps/desktop/start.cjs'), '--state', local.state, '--user-data-dir=' + profile],
    env,
    timeout: 20000,
  });
  const proc = app.process();
  t.after(async () => {
    await Promise.race([app.close(), new Promise((resolve) => setTimeout(resolve, 15000))]);
    proc.kill();
  });

  const page = await app.firstWindow();
  await page.locator(`.pane[data-id="${chatOpen}"] .msg.agent`).getByText('before sleep').first().waitFor({ timeout: 45000 });
  // Wait for the initial connecting layer to close so subsequent drops follow post-connect behavior.
  await page.locator('#daemonStatus').getByText('Connected to test-host').waitFor({ timeout: 20000 });
  await page.locator('dialog#connecting[open]').waitFor({ state: 'hidden', timeout: 10000 });
  const initialOrigin = await page.evaluate(() => performance.timeOrigin);

  // Drop the remote ssh tunnel (as during sleep) and hold it down while opening the stopped stub chat.
  await writeFile(downMarker, '1');
  const sshEntries = (await readFile(sshLog, 'utf8')).trim().split('\n').filter(Boolean).map((l) => JSON.parse(l));
  const tunnelEntry = [...sshEntries].reverse().find((e) => Array.isArray(e.argv) && e.argv.includes('-L'));
  assert.ok(tunnelEntry?.pid, 'found active fake-ssh tunnel pid');
  try { process.kill(tunnelEntry.pid, 'SIGTERM'); } catch {}

  // Open the stub chat while the tunnel is down: it must tell the user it cannot reach the remote instead of endless Loading.
  await page.locator(`#nav .row[data-chat="${chatStub}"]`).click({ timeout: 10000 });
  await page.locator(`.pane[data-id="${chatStub}"]`).getByText(/Cannot reach test-host/i).waitFor({ timeout: 15000 });

  // Deliver a new reply to the open chat on the remote while the tunnel is still down.
  assert.equal((await call(remote, `/chat/${chatOpen}/prompt`, 'POST', { text: 'after sleep' })).status, 202);
  await waitTurn(remote, chatOpen, 'after sleep');

  // Restore the tunnel: both the stub chat and the open chat must recover on their retry timers without switching modes or reloading.
  await unlink(downMarker);
  await page.locator(`.pane[data-id="${chatStub}"] .msg.agent`).getByText('stub message').first().waitFor({ timeout: 30000 });
  assert.equal(await page.locator(`.pane[data-id="${chatStub}"] [data-send]`).isDisabled(), false, 'Send is enabled on the recovered stub');
  await page.locator(`#nav .row[data-chat="${chatOpen}"]`).click({ timeout: 10000 });
  await page.locator(`.pane[data-id="${chatOpen}"] .msg.agent`).getByText('after sleep').first().waitFor({ timeout: 20000 });
  const sendDisabled = await page.locator(`.pane[data-id="${chatOpen}"] [data-send]`).isDisabled();
  assert.equal(sendDisabled, false, 'Send is enabled after recovery');
  const finalOrigin = await page.evaluate(() => performance.timeOrigin);
  assert.equal(finalOrigin, initialOrigin, 'window recovered in place without reloading or switching modes');
});
