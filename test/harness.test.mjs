// O345 (K4): the test harness's own bugs — six findings from one /code-review pass, none reproduced before, each
// confirmed against the code (and probed where cheap) before fixing. The per-file folder guards are tested in
// tmp-per-file.test.mjs; the desktop window fixes (openFirst's close bound) are the existing window tests' own paths.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { once } from 'node:events';
import net from 'node:net';
import { daemon, remoteDaemon, http } from './helpers.mjs';

test('startDaemon passes this file\'s per-file TMPDIR through, so the daemon\'s temp files land where the run empties them', { skip: process.platform !== 'linux' && 'reads /proc/<pid>/environ', timeout: 60000 }, async (t) => {
  const instance = await daemon(t);
  const environ = readFileSync(`/proc/${instance.child.pid}/environ`, 'utf8');
  assert.ok(environ.includes(`TMPDIR=${process.env.P9_FILE_TMP}\0`),
    'the daemon env once dropped TMPDIR/TEMP/TMP, so every parallel test daemon used the real /tmp');
});

test('cleanup registered with beforeStop runs while the daemon still answers, before the stop kills it', { timeout: 60000 }, async (t) => {
  const instance = await daemon(t);
  let alive;
  instance.beforeStop(() => { alive = instance.child.exitCode === null && instance.child.signalCode === null; });
  // Hooks run in registration order, so this one runs after the daemon's own: everything beforeStop holds has run
  // (and the daemon has been stopped) by the time it asserts.
  t.after(() => assert.equal(alive, true, 'the beforeStop callback saw a live daemon: it ran before the stop, not after it'));
});

test('http() rejects a response cut after its headers instead of sitting out its timeout', { timeout: 30000 }, async (t) => {
  // The daemon-dies-mid-response shape: headers, a partial body, then the connection closes (FIN) before the
  // content-length is reached. No 'end' ever comes and no request 'error' fires — the abort lands on the response,
  // which nobody listened to — so the call used to sit until its timeout, or forever without one.
  const server = createServer((req, res) => { res.writeHead(200, { 'content-length': '10' }); res.write('cut'); res.socket.end(); });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const { port } = server.address();
  await assert.rejects(http({ port, route: '/', timeout: 20000 }), /aborted|closed before end/);
});

test('remoteDaemon retries on EADDRINUSE when the port freePort picked was taken before the daemon bound it', { timeout: 120000 }, async (t) => {
  const blocker = net.createServer().listen(0, '127.0.0.1');
  await once(blocker, 'listening');
  const { port: taken } = blocker.address();
  t.after(() => blocker.close());
  const server = await remoteDaemon(t, { port: taken });
  assert.notEqual(server.port, taken, 'the first attempt lost the port to the blocker; the retry bound a fresh one');
  assert.equal((await server.desk('/health')).status, 200, 'the retried daemon answers on its socket');
});
