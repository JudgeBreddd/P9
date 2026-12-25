// O345 (K4): the test harness's own bugs — six findings from one /code-review pass, none reproduced before, each
// confirmed against the code (and probed where cheap) before fixing. The per-file folder guards are tested in
// tmp-per-file.test.mjs; the desktop window fixes (openFirst's close bound) are the existing window tests' own paths.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { once } from 'node:events';
import net from 'node:net';
import { daemon, remoteDaemon, http, closeApp, stopChild } from './helpers.mjs';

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

test('remoteDaemon keeps a setup error that merely mentions EADDRINUSE; only the daemon\'s own start marker is retried', { timeout: 60000 }, async (t) => {
  let calls = 0;
  await assert.rejects(remoteDaemon(t, { setup: () => { calls += 1; throw new Error('EADDRINUSE named in an unrelated setup step'); } }),
    /EADDRINUSE named in an unrelated setup step/);
  assert.equal(calls, 1, 'the setup ran once; its error was kept, not retried as a lost port');
});

test('a beforeStop callback that throws skips nothing: the later callbacks run and the daemon still stops', { timeout: 60000 }, async (t) => {
  const instance = await daemon(t);
  instance.beforeStop(() => { throw new Error('a cleanup callback that throws'); });
  let ran = false;
  instance.beforeStop(() => { ran = true; });
  // Registered after the daemon's own hook, so by the time this runs the throwing callback has been survived.
  t.after(() => {
    assert.equal(ran, true, 'the callback registered after the throwing one still ran');
    assert.ok(instance.child.exitCode !== null || instance.child.signalCode !== null, 'the daemon stopped anyway');
  });
});

test('closeApp waits for an app that only dies after SIGTERM', { skip: process.platform !== 'linux' && 'Windows has no catchable SIGTERM', timeout: 30000 }, async (t) => {
  // The close rejects at once (teardown must not fail the test with it) while the child — once its handler is up,
  // which it says on stdout — exits 700 ms after SIGTERM, and a teardown that only signals and moves on (kill()
  // confirms nothing) returns while the app still runs. Linux-only: SIGTERM is the control here, and Windows
  // terminates the child without running its handler, so the wait below cannot hold there.
  const stubborn = spawn(process.execPath, ['-e', 'process.on("SIGTERM", () => setTimeout(() => process.exit(0), 700)); process.stdout.write("ready"); setInterval(() => {}, 60000);']);
  t.after(() => stopChild(stubborn).catch(() => {}));
  // Bounded readiness wait — the child announces its handler on stdout; an exit before that or 10 s of silence
  // fails the test instead of hanging it.
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('the child never announced readiness within 10 s')), 10000);
    stubborn.stdout.once('data', () => { clearTimeout(timer); resolve(); });
    stubborn.once('exit', (code, signal) => { clearTimeout(timer); reject(new Error(`the child exited before announcing readiness (code ${code}, signal ${signal})`)); });
  });
  const before = performance.now();
  await closeApp({ process: () => stubborn, close: () => Promise.reject(new Error('close failed')) });
  assert.ok(performance.now() - before >= 400, 'teardown waited for the exit, not the signal');
  assert.ok(stubborn.exitCode !== null || stubborn.signalCode !== null, 'the app is gone before teardown returns');
});

test('closeApp waits for an app that closed cleanly', { timeout: 30000 }, async (t) => {
  // A close that resolves on its own still goes through the same door: the process is awaited, the timer cleared.
  const quick = spawn(process.execPath, ['-e', 'setInterval(() => {}, 60000);']);
  t.after(() => stopChild(quick).catch(() => {}));
  await closeApp({ process: () => quick, close: () => Promise.resolve() });
  assert.ok(quick.exitCode !== null || quick.signalCode !== null, 'a clean close still waits for the exit');
});
