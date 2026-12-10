import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fixture, stopChild } from './helpers.mjs';
import { internalEndpoint } from '../apps/server/windows.mjs';

test('stopChild escalates to SIGKILL when a child ignores SIGTERM', { timeout: 10000, skip: process.platform === 'win32' }, async (t) => {
  const child = spawn(process.execPath, ['-e', "process.on('SIGTERM', () => {}); console.log('READY'); setInterval(() => {}, 1000);"], {
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  t.after(() => { if (child.exitCode === null && child.signalCode === null) try { child.kill('SIGKILL'); } catch {} });
  await new Promise((resolve, reject) => {
    let out = '';
    child.once('exit', (code, sig) => reject(new Error(`child exited before READY (${code}/${sig})`)));
    child.stdout.on('data', (chunk) => { out += chunk; if (out.includes('READY')) resolve(); });
  });
  const start = Date.now();
  await stopChild(child, 200);
  const elapsed = Date.now() - start;
  assert.ok(elapsed < 2000, `stopChild took ${elapsed} ms`);
  assert.equal(child.signalCode, 'SIGKILL');
  assert.equal(child.exitCode, null);
  await stopChild(child, 200);
});

test('stopChild fails with the PID if a child still does not exit after SIGKILL', { timeout: 5000 }, async () => {
  const signals = [];
  const fake = Object.assign(new EventEmitter(), {
    pid: 424242,
    exitCode: null,
    signalCode: null,
    kill(sig) { signals.push(sig); },
  });
  const start = Date.now();
  await assert.rejects(() => stopChild(fake, 50, 100), /child 424242 did not exit after SIGKILL/);
  assert.ok(Date.now() - start < 2000, 'post-SIGKILL deadline bounded');
  assert.deepEqual(signals, ['SIGTERM', 'SIGKILL']);
});

// Inside a P9 chat TMPDIR is about 63 characters, and the test runner adds its own per-file folder under it, so the daemon's
// socket under the fixture's state folder went past Linux's 107 bytes and the daemon refused to start.
test('a fixture under a long TMPDIR still gives the daemon a socket path Linux accepts', { skip: process.platform === 'win32' }, async (t) => {
  const outer = await mkdtemp(path.join(os.tmpdir(), 'p9-long-'));
  const long = path.join(outer, 'x'.repeat(Math.max(1, 80 - outer.length)));
  await mkdir(long);
  const saved = process.env.TMPDIR;
  process.env.TMPDIR = long;
  let instance;
  try { instance = await fixture(); } finally { if (saved === undefined) delete process.env.TMPDIR; else process.env.TMPDIR = saved; }
  t.after(() => Promise.all([rm(outer, { recursive: true, force: true }), rm(instance.directory, { recursive: true, force: true })]));
  const socket = internalEndpoint(instance.state);
  assert.ok(Buffer.byteLength(socket) <= 107, `socket path is ${Buffer.byteLength(socket)} bytes: ${socket}`);
});
