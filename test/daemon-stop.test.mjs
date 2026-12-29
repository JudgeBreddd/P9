// O278 (remote-keep U8's CI flake): a daemon that cannot stop cleanly (a request still open after 10 s, or a cleanup that throws)
// exits anyway; it must still take desktop.json down. That file says a daemon runs here: the background script's stop waits only
// for the lock, and the desktop reads it to connect.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { once } from 'node:events';
import { connect } from 'node:net';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { authenticated, closeApp, daemon, http, root, versionSeen } from './helpers.mjs';

test('a forced stop (a request still open) takes desktop.json down', { skip: process.platform === 'win32' && 'Unix socket', timeout: 60000 }, async (t) => {
  const instance = await daemon(t);
  assert.ok(existsSync(path.join(instance.state, 'desktop.json')));
  // Half a request: the connection is not idle, so server.close waits on it and the 10 s forced exit ends the daemon.
  const socket = connect(path.join(instance.state, 'daemon.sock')); await once(socket, 'connect'); socket.on('error', () => {});
  socket.write('GET /health HTTP/1.1\r\nHost: p9\r\n');
  await new Promise((r) => setTimeout(r, 300));
  instance.child.kill('SIGTERM');
  const [code] = await once(instance.child, 'exit'); socket.destroy();
  assert.equal(code, 1, 'the forced exit, not the clean one (the half request held the stop)');
  assert.ok(!existsSync(path.join(instance.state, 'desktop.json')), 'desktop.json is gone after a forced stop');
});

// An update's stop with a terminal still open in a window (a WebSocket: upgraded, so closeAllConnections never sees it)
// must still end clean; it held server.close until the 10 s forced exit, so every such stop exited 1.
test('a stop with a terminal socket still open exits 0, well before the forced exit', { skip: process.platform !== 'linux' && 'tmux terminals', timeout: 60000 }, async (t) => {
  const { default: WebSocket } = await import('ws');
  const socket = 'p9-stop-' + process.pid;
  t.after(() => spawnSync('tmux', ['-L', socket, 'kill-server'], { stdio: 'ignore' }));
  const instance = await daemon(t, undefined, false, async () => ({ args: ['--tmux-socket', socket] }));
  const headers = authenticated(instance.credentials);
  const made = await http({ socketPath: instance.credentials.socketPath, route: '/terminals', method: 'POST',
    headers: { ...headers, 'content-type': 'application/json' }, body: '{}' });
  assert.equal(made.status, 201, made.text);
  const ws = new WebSocket('ws+unix://' + instance.credentials.socketPath + ':/terminals/' + JSON.parse(made.text).terminal + '/socket', { headers });
  ws.on('error', () => {});
  await once(ws, 'open');
  const started = Date.now();
  instance.child.kill('SIGTERM');
  const [code] = await once(instance.child, 'exit');
  assert.equal(code, 0, 'a clean stop, not the forced one');
  assert.ok(Date.now() - started < 9000, 'it did not wait for the 10 s forced exit: ' + (Date.now() - started) + ' ms');
});

test('a stop whose cleanup fails takes desktop.json down, even while its removal is still pending', { skip: process.platform === 'win32' && 'Unix socket', timeout: 60000 }, async (t) => {
  const instance = await daemon(t, 'test/stop-cleanup-fails.mjs');
  assert.ok(existsSync(path.join(instance.state, 'desktop.json')));
  instance.child.kill('SIGTERM');
  const [code] = await once(instance.child, 'exit');
  assert.equal(code, 1, 'the failed exit (the cleanup threw)');
  assert.ok(!existsSync(path.join(instance.state, 'desktop.json')), 'desktop.json is gone after a failed stop');
});

// A GET whose last line comes 200 ms after the stop began; its client keeps the connection open.
async function finishedDuringStop(instance, route) {
  const headers = { host: 'p9.local', ...authenticated(instance.credentials) };
  const socket = connect(path.join(instance.state, 'daemon.sock')); await once(socket, 'connect'); socket.on('error', () => {});
  let text = ''; socket.on('data', (chunk) => { text += chunk; });
  socket.write(`GET ${route} HTTP/1.1\r\n` + Object.entries(headers).map(([k, v]) => `${k}: ${v}\r\n`).join(''));
  await new Promise((r) => setTimeout(r, 300));
  const started = Date.now();
  instance.child.kill('SIGTERM');
  setTimeout(() => socket.write('\r\n'), 200);
  const [code] = await once(instance.child, 'exit'), took = Date.now() - started; socket.destroy();
  return { code, took, text };
}

test('a read answered during a stop does not hold it for the time its connection is kept', { skip: process.platform === 'win32' && 'Unix socket', timeout: 60000 }, async (t) => {
  const { code, took, text } = await finishedDuringStop(await daemon(t), '/health');
  assert.equal(code, 0, `a clean stop, not the forced one (${took} ms)`);
  assert.ok(took < 5000, `the stop took ${took} ms`);
  assert.match(text, /^HTTP\/1\.1 200 /);
});

// A poll that reaches P9 after its stop began (its connection was busy then, so the stop did not end it).
test('a live poll that arrives during a stop is answered at once, and its connection ends', { skip: process.platform === 'win32' && 'Unix socket', timeout: 60000 }, async (t) => {
  const { code, took, text } = await finishedDuringStop(await daemon(t), '/chat/events?after=999999&wait=8000');
  assert.equal(code, 0, `a clean stop, not the forced one (${took} ms)`);
  assert.ok(took < 5000, `the stop took ${took} ms`);
  assert.match(text, /^HTTP\/1\.1 200 /); assert.match(text, /\r\nconnection: close\r\n/i); assert.match(text, /"closing":true/);
});

// The real window, on this machine's own daemon: it polls again on the connection it kept once it is told P9 is closing.
test('a stop with a desktop window open exits 0 well before the forced exit', { skip: process.platform !== 'linux' && 'one desktop is enough', timeout: 120000 }, async (t) => {
  const { _electron } = await import('@playwright/test');
  const instance = await daemon(t);
  const profile = path.join(instance.directory, 'window'); await mkdir(profile, { recursive: true }); await versionSeen(profile);
  const env = { ...process.env, P9_NEXT: '1' }; delete env.ELECTRON_RUN_AS_NODE;
  const app = await _electron.launch({ args: [path.join(root, 'apps/desktop/start.cjs'), '--state', instance.state, '--user-data-dir=' + profile], env, chromiumSandbox: true, timeout: 20000 });
  instance.beforeStop(() => closeApp(app));
  const page = await app.firstWindow();
  await page.locator('[data-slot="chat-dock"] textarea').first().waitFor({ timeout: 30000 });
  await page.waitForTimeout(3000); // its first reads are over and the live poll is what is open
  const started = Date.now();
  instance.child.kill('SIGTERM');
  const [code] = await once(instance.child, 'exit'), took = Date.now() - started;
  assert.equal(code, 0, `a clean stop, not the forced one (${took} ms)`);
  assert.ok(took < 5000, `the stop took ${took} ms`);
  await page.getByText('P9 is restarting or shutting down.').first().waitFor({ timeout: 5000 });
});
