// Remote chat recovery after a sleep or dropped tunnel, on /next (P9_NEXT=1) with real main and the stand-in ssh.
import test from 'node:test';
import assert from 'node:assert/strict';
import { chmod, mkdir, mkdtemp, readFile, symlink, unlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { _electron } from '@playwright/test';
import { daemon, http, authenticated, root } from './helpers.mjs';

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

test('remote chat survives a dropped-then-restored tunnel without switching modes', { skip, timeout: 180000 }, async (t) => {
  const fake = path.join(root, 'test/fake-acp-agent.mjs');
  const local = await daemon(t);
  const remote = await daemon(t, undefined, false, async () => ({ args: ['--acp-override', fake] }));

  // Create two chats on the remote: one stays running (open), one is stopped (loads as a stub when clicked).
  const chatOpen = (await call(remote, '/chat', 'POST', { provider: 'claude' })).conversation;
  assert.equal((await call(remote, `/chat/${chatOpen}/prompt`, 'POST', { text: 'before sleep' })).status, 202);
  await waitTurn(remote, chatOpen, 'before sleep');
  assert.equal((await call(remote, `/chat/${chatOpen}/rename`, 'POST', { title: 'Open chat' })).status, 200);

  const chatStub = (await call(remote, '/chat', 'POST', { provider: 'claude' })).conversation;
  assert.equal((await call(remote, `/chat/${chatStub}/prompt`, 'POST', { text: 'stub message' })).status, 202);
  await waitTurn(remote, chatStub, 'stub message');
  assert.equal((await call(remote, `/chat/${chatStub}/rename`, 'POST', { title: 'Stopped chat' })).status, 200);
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
  const env = { ...process.env, P9_NEXT: '1', P9_SSH: ssh, XDG_RUNTIME_DIR: runtime };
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
  const row = (title) => page.locator('[data-slot="sidebar-thread"]', { hasText: title });
  const dock = page.locator('[data-slot="chat-dock"]'), box = dock.locator('textarea');
  // A message sent now gets its reply: this chat works again.
  const answered = async (text) => {
    await box.fill(text);
    await dock.getByRole('button', { name: 'Send', exact: true }).click();
    await page.locator('[data-msg]').getByText('echo:' + text, { exact: true }).waitFor({ timeout: 30000 });
  };
  await row('Open chat').click({ timeout: 45000 });
  await page.locator('[data-msg]').getByText('echo:before sleep', { exact: true }).waitFor({ timeout: 45000 });
  // Wait for the first connecting layer to close, so the drops below follow the behaviour after connecting.
  await page.getByText('Connected to test-host', { exact: true }).waitFor({ timeout: 20000 });
  await page.locator('[data-slot="connecting"]').waitFor({ state: 'hidden', timeout: 10000 });
  const initialOrigin = await page.evaluate(() => performance.timeOrigin);

  // Drop the remote ssh tunnel (as during sleep) and hold it down while opening the stopped chat.
  await writeFile(downMarker, '1');
  const sshEntries = (await readFile(sshLog, 'utf8')).trim().split('\n').filter(Boolean).map((l) => JSON.parse(l));
  const tunnelEntry = [...sshEntries].reverse().find((e) => Array.isArray(e.argv) && e.argv.includes('-L'));
  assert.ok(tunnelEntry?.pid, 'found active fake-ssh tunnel pid');
  try { process.kill(tunnelEntry.pid, 'SIGTERM'); } catch {}

  // Open the stopped chat while the tunnel is down: the window says it is reconnecting instead of loading forever
  // (the live poll and the chat's read both fail; which one's words show is the dock's choice, each read's own words are
  // next-live's "a chat's read that fails says why").
  await row('Stopped chat').click({ timeout: 10000 });
  await dock.getByText('Reconnecting…', { exact: true }).waitFor({ timeout: 45000 });

  // Deliver a new reply to the open chat on the remote while the tunnel is still down.
  assert.equal((await call(remote, `/chat/${chatOpen}/prompt`, 'POST', { text: 'after sleep' })).status, 202);
  await waitTurn(remote, chatOpen, 'after sleep');

  // Restore the tunnel: both chats recover on their retry timers without switching modes or reloading.
  // The desktop tries a dropped tunnel again after 1 s, then twice as long each time, up to 30 s: a message sent before that try is refused.
  await unlink(downMarker);
  await dock.getByText('Reconnecting…', { exact: true }).waitFor({ state: 'hidden', timeout: 45000 });
  await page.locator('[data-msg]').getByText('echo:stub message', { exact: true }).waitFor({ timeout: 30000 });
  await answered('stopped chat back');
  await row('Open chat').click({ timeout: 10000 });
  await page.locator('[data-msg]').getByText('echo:after sleep', { exact: true }).waitFor({ timeout: 20000 });
  await answered('open chat back');
  const finalOrigin = await page.evaluate(() => performance.timeOrigin);
  assert.equal(finalOrigin, initialOrigin, 'window recovered in place without reloading or switching modes');
});
