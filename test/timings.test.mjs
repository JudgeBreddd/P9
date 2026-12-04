// test/timings.json is what test/shard.mjs balances the shards by; a file missing from it counts 8 s, so a stale list
// piles real minutes onto one shard. scripts/refresh-timings.mjs rebuilds it from a green Tests run's shard logs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { root } from './helpers.mjs';
import { fileTimes, refusal, SCRIPT, SHARDS } from '../scripts/refresh-timings.mjs';

test('test/timings.json times every shard file but at most 10', () => {
  const timings = JSON.parse(readFileSync(path.join(root, 'test/timings.json'), 'utf8'));
  const quick = execFileSync(process.execPath, ['test/shard.mjs', 'quick'], { cwd: root, encoding: 'utf8' }).trim().split(/\s+/).map((f) => path.basename(f));
  const missing = readdirSync(path.join(root, 'test')).filter((n) => n.endsWith('.test.mjs') && !quick.includes(n) && !(n in timings));
  assert.ok(missing.length <= 10, `${missing.length} test files have no time in test/timings.json, so each counts 8 s: ${missing.join(', ')}. `
    + `Run ${SCRIPT} (main's newest green run); for files only your branch has, dispatch Tests on it with no files (gh workflow run test.yaml --ref <branch>), `
    + `then ${SCRIPT} <that run id>. Commit test/timings.json.`);
});

test('the shard count the script checks is test.yaml\'s', () => {
  assert.match(readFileSync(path.join(root, '.github/workflows/test.yaml'), 'utf8'), new RegExp(`node test/shard\\.mjs "\\$SHARD" ${SHARDS}\\b`));
});

test('a file\'s time is its P9_TIME line; a file run again keeps its longer, full run', () => {
  const log = [
    'P9_PASS test/a.test.mjs :: one in a',
    'P9_TIME test/a.test.mjs 22200',
    '2026-12-04T09:00:00.0000000Z P9_TIME test/b.test.mjs 300',
    '✔ test/c.test.mjs (4400ms)',
    'P9_TIME test/c.test.mjs 4400',
    'P9_TIME test/c.test.mjs 900',
  ].join('\n');
  // b: 0.3 s, rounded up to the 1 s floor; c's second line is its retry, which ran only the failed test.
  assert.deepEqual(fileTimes(log), { 'a.test.mjs': 22, 'b.test.mjs': 1, 'c.test.mjs': 4 });
});

test('a run refreshes only when it is a green Tests run with every shard green, logged and finished', () => {
  const done = 'P9_TIME test/a.test.mjs 1000\nP9_RUN_DONE\n';
  const jobs = Array.from({ length: SHARDS }, (_, i) => ({ name: `linux (${i})`, conclusion: 'success' }));
  const logs = Object.fromEntries(jobs.map((_, i) => [i, done]));
  const run = { workflowName: 'Tests', conclusion: 'success', jobs };
  assert.equal(refusal(1, run, logs), null);
  assert.match(refusal(1, { ...run, conclusion: 'failure' }, logs), /not a green Tests run/);
  assert.match(refusal(1, { ...run, workflowName: 'Nightly' }, logs), /not a green Tests run/);
  // A dispatch of named files: one green shard and its log.
  assert.match(refusal(1, { ...run, jobs: jobs.slice(0, 1) }, { 0: done }), /no green linux \(1\) shard/);
  assert.match(refusal(1, run, { ...logs, 3: undefined }), /shard 3 log is missing or never finished/);
  assert.match(refusal(1, run, { ...logs, 3: 'P9_TIME test/a.test.mjs 1000\n' }), /shard 3 log is missing or never finished/);
  assert.match(refusal(1, run, { ...logs, 3: 'P9_RUN_DONE\n' }), /shard 3 log has no P9_TIME lines/);
});
