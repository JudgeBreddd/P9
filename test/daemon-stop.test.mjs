// O278 (remote-keep U8's CI flake): a daemon that cannot stop cleanly (a request still open after 10 s, or a cleanup that throws)
// exits anyway; it must still take desktop.json down. That file says a daemon runs here: the background script's stop waits only
// for the lock, and the desktop reads it to connect.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { once } from 'node:events';
import { connect } from 'node:net';
import path from 'node:path';
import { daemon } from './helpers.mjs';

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

test('a stop whose cleanup fails takes desktop.json down, even while its removal is still pending', { skip: process.platform === 'win32' && 'Unix socket', timeout: 60000 }, async (t) => {
  const instance = await daemon(t, 'test/stop-cleanup-fails.mjs');
  assert.ok(existsSync(path.join(instance.state, 'desktop.json')));
  instance.child.kill('SIGTERM');
  const [code] = await once(instance.child, 'exit');
  assert.equal(code, 1, 'the failed exit (the cleanup threw)');
  assert.ok(!existsSync(path.join(instance.state, 'desktop.json')), 'desktop.json is gone after a failed stop');
});
