// Remote chat recovery after a sleep or dropped tunnel, and after a transient throw in the chat event loop.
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

test('chat-view main loop survives a bridge rejection and a throwing event, and history shows unreachable state while retrying', { timeout: 30000 }, async (t) => {
  const ac = new AbortController();
  t.after(() => ac.abort());

  const listeners = new Map();
  const prevWin = globalThis.window;
  const prevDoc = globalThis.document;
  const prevAdd = globalThis.addEventListener;
  const prevRem = globalThis.removeEventListener;
  const prevInt = globalThis.setInterval;
  const prevLSDesc = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  t.after(() => {
    globalThis.window = prevWin;
    globalThis.document = prevDoc;
    globalThis.addEventListener = prevAdd;
    globalThis.removeEventListener = prevRem;
    globalThis.setInterval = prevInt;
    if (prevLSDesc) Object.defineProperty(globalThis, 'localStorage', prevLSDesc);
  });

  globalThis.setInterval = () => 0;
  globalThis.addEventListener = (type, fn) => {
    if (!listeners.has(type)) listeners.set(type, new Set());
    listeners.get(type).add(fn);
  };
  globalThis.removeEventListener = (type, fn) => listeners.get(type)?.delete(fn);
  const fire = (type) => { for (const fn of [...(listeners.get(type) ?? [])]) fn({ type }); };
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: () => null, setItem: () => {}, removeItem: () => {} } });
  const stubEl = () => ({ onclick: null, onkeydown: null, addEventListener: () => {}, querySelectorAll: () => [], dataset: {}, hidden: true, innerHTML: '', children: [] });
  globalThis.document = { hasFocus: () => false, hidden: true, querySelectorAll: () => [], getElementById: stubEl, body: { insertAdjacentHTML: () => {}, appendChild: () => {}, querySelectorAll: () => [] } };

  const chatId = '11111111-1111-4111-8111-111111111111';
  const stubId = '22222222-2222-4222-8222-222222222222';
  let eventStep = 0;
  let stubCalls = 0;
  let threwInProject = false;
  const observedLoadErrors = [];

  globalThis.window = {
    addEventListener: globalThis.addEventListener,
    removeEventListener: globalThis.removeEventListener,
    p9: {
      chat: async (action, payload = {}) => {
        if (action === 'list') {
          return {
            status: 200,
            body: {
              conversations: [
                { id: chatId, provider: 'claude', title: 'Open chat', state: 'running', created: 1, used: 1 },
                { id: stubId, provider: 'claude', title: 'Stub chat', state: 'stopped', created: 2, used: 2 },
              ],
              lists: {},
            },
          };
        }
        if (action === 'events' && payload.only?.[0] === chatId) {
          return { status: 200, body: { cursor: 1, events: [] } };
        }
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
          await new Promise((resolve) => setTimeout(resolve, 200));
          return { status: 200, body: { cursor: 3, events: [] } };
        }
        if (action === 'agents') return { status: 200, body: { agents: [] } };
        return { status: 200, body: {} };
      },
    },
  };

  const outer = {
    lifetime: ac,
    setTimeout: (fn, ms) => setTimeout(fn, Math.min(ms, 40)),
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
    loadProjects: () => {
      if (eventStep >= 3 && !threwInProject) { threwInProject = true; throw new Error('project refresh failed'); }
    },
    moveReloaded: () => {},
    renderTabs: () => {},
    renderCards: () => {},
    renderSideChat: () => {},
    renderTree: () => {},
    keepUnseen: () => {},
    bottoms: { disconnect: () => {}, observe: () => {} },
    $: () => ({ dataset: {}, querySelectorAll: () => [], innerHTML: '', children: [] }),
  };

  const chat = installChat(outer);
  const loopDone = chat.loadChat().catch((e) => e);

  // Wait until the loop delivers 'after throw' past both the bridge rejection and the throwing event.
  const openChat = () => outer.S.sessions.find((s) => s.id === chatId);
  const hasReply = () => Boolean(openChat()?.events?.some((e) => e.text?.includes('after throw')));
  for (let i = 0; i < 60 && !hasReply(); i += 1) {
    if (eventStep >= 2) fire('p9:remote-up');
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  assert.equal(hasReply(), true, 'main loop delivered reply after bridge rejection and throwing event');

  // Load the stub chat: first call gets 503 with host -> records loadError -> wakes and loads on second call.
  const stub = outer.S.sessions.find((s) => s.id === stubId);
  assert.ok(stub?.stub, 'stopped chat starts as stub');
  const origRender = outer.renderSideChat;
  outer.renderSideChat = () => { if (stub.loadError) observedLoadErrors.push(stub.loadError); origRender(); };
  await chat.history(stub);
  assert.ok(observedLoadErrors.some((m) => /Cannot reach test-host/i.test(m)), 'stub recorded unreachable message instead of silent Loading');
  assert.equal(stub.stub, false, 'stub finished loading after retry');
  assert.equal(stub.loadError ?? null, null, 'loadError cleared after load');

  ac.abort();
  await loopDone;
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
  await page.locator(`.pane[data-id="${chatOpen}"]`).getByText('before sleep').first().waitFor({ timeout: 45000 });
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

  // Restore the tunnel: both the stub chat and the open chat must recover without switching modes or reloading.
  await unlink(downMarker);
  await page.locator(`.pane[data-id="${chatStub}"]`).getByText('stub message').first().waitFor({ timeout: 30000 });
  await page.locator(`#nav .row[data-chat="${chatOpen}"]`).click({ timeout: 10000 });
  await page.locator(`.pane[data-id="${chatOpen}"]`).getByText('after sleep').first().waitFor({ timeout: 20000 });
  const sendDisabled = await page.locator(`.pane[data-id="${chatOpen}"] [data-send]`).isDisabled();
  assert.equal(sendDisabled, false, 'Send is enabled after recovery');
  const finalOrigin = await page.evaluate(() => performance.timeOrigin);
  assert.equal(finalOrigin, initialOrigin, 'window recovered in place without reloading or switching modes');
});
