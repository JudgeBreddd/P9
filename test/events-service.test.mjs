// The service's black box (p9-events.jsonl beside p9.db, apps/server/events.cjs): main.mjs records a start, a stop and
// an uncaught crash with its stack; a daemon killed outright is recorded by whoever waited on it (gone: the Windows host,
// or the unit's ExecStopPost on Linux) and, at the next start, as a run that never stopped.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { daemon, ledgerPath, restart, root } from './helpers.mjs';

const blackBox = (instance) => path.join(path.dirname(ledgerPath(instance)), 'p9-events.jsonl');
const read = async (file) => (await readFile(file, 'utf8').catch(() => '')).split('\n').filter(Boolean).map((line) => JSON.parse(line));
const until = async (check, ms = 15000) => { const end = Date.now() + ms; while (!(await check())) { if (Date.now() > end) return false; await new Promise((r) => setTimeout(r, 100)); } return true; };
const exited = (child) => (child.exitCode !== null || child.signalCode !== null ? Promise.resolve() : new Promise((resolve) => child.once('exit', resolve)));
const shown = async (file) => JSON.stringify(await read(file)).slice(0, 1500);

test('black box service: a daemon killed outright is gone (Windows host) and, at the next start, a crash no-stop with its pid', { timeout: 90000 }, async (t) => {
  const instance = await daemon(t), file = blackBox(instance);
  const start = (await read(file)).find((event) => event.proc === 'daemon' && event.kind === 'start');
  assert.ok(start && Number.isInteger(start.pid), await shown(file));
  // On Windows process.kill is TerminateProcess with exit code 1, under the host, which then writes gone.
  process.kill(start.pid, process.platform === 'win32' ? undefined : 'SIGKILL');
  await exited(instance.child);
  if (process.platform === 'win32') assert.ok(await until(async () => (await read(file)).some((event) => event.kind === 'gone' && event.exitCode === 1)), await shown(file));
  assert.ok(!(await read(file)).some((event) => event.kind === 'stop'), 'a killed daemon wrote no stop: ' + await shown(file));
  await restart(t, instance, 'state2');
  const crash = (await read(file)).find((event) => event.kind === 'crash' && event.reason === 'no-stop');
  assert.ok(crash, await shown(file));
  assert.equal(crash.pid, start.pid);
  assert.equal(crash.proc, 'daemon');
  assert.ok(Date.parse(crash.lastSeen) >= Date.parse(start.at), await shown(file));
});

test('black box service: an uncaught exception is a crash with its message and stack, and exits 1', { timeout: 60000 }, async (t) => {
  const instance = await daemon(t, 'test/throws-after-ready.mjs'), file = blackBox(instance);
  await exited(instance.child);
  assert.equal(instance.child.exitCode, 1);
  const crash = (await read(file)).find((event) => event.kind === 'crash' && event.proc === 'daemon');
  assert.ok(crash, await shown(file));
  assert.equal(crash.reason, 'p9-test-uncaught');
  assert.match(crash.stack, /throws-after-ready/);
  assert.equal(crash.exitCode, 1);
  if (process.platform === 'win32') assert.ok(await until(async () => (await read(file)).some((event) => event.kind === 'gone' && event.exitCode === 1)), await shown(file));
});

test('black box service: events.cjs gone writes systemd\'s result, skips a clean stop, and takes a given exit code', async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'p9-events-gone-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'p9-events.jsonl'), cli = path.join(root, 'apps/server/events.cjs');
  const gone = (env, ...args) => {
    const clean = { ...process.env, ...env };
    for (const key of ['SERVICE_RESULT', 'EXIT_STATUS']) if (!(key in env)) delete clean[key];
    const result = spawnSync(process.execPath, [cli, 'gone', file, ...args], { env: clean, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
  };
  gone({ SERVICE_RESULT: 'signal', EXIT_STATUS: 'KILL' });
  gone({ SERVICE_RESULT: 'success', EXIT_STATUS: '0' });
  gone({ SERVICE_RESULT: 'exit-code', EXIT_STATUS: '3' });
  gone({}, '1');
  const lines = await read(file);
  assert.deepEqual(lines.map(({ proc, kind, pid, exitCode, reason }) => ({ proc, kind, pid, exitCode, reason })), [
    { proc: 'daemon', kind: 'gone', pid: null, exitCode: null, reason: 'signal KILL' },
    { proc: 'daemon', kind: 'gone', pid: null, exitCode: 3, reason: 'exit-code 3' },
    { proc: 'daemon', kind: 'gone', pid: null, exitCode: 1, reason: 'exit' },
  ]);
});
