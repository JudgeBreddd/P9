import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { stopChild } from './helpers.mjs';

test('stopChild escalates to SIGKILL when a child ignores SIGTERM', { skip: process.platform === 'win32' }, async (t) => {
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
