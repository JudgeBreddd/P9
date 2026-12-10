// test/timings.json is what test/shard.mjs balances the shards by; a file missing from it counts 8 s, so a stale list
// piles real minutes onto one shard. scripts/refresh-timings.mjs rebuilds it from a green Tests run's shard logs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { root } from './helpers.mjs';
import { fileTimes, LIMIT, merged, refusal, SCRIPT, SHARDS, untimed } from '../scripts/refresh-timings.mjs';

test('test/timings.json times every shard file but at most 10', () => {
  const timings = JSON.parse(readFileSync(path.join(root, 'test/timings.json'), 'utf8'));
  const quick = execFileSync(process.execPath, ['test/shard.mjs', 'quick'], { cwd: root, encoding: 'utf8' }).trim().split(/\s+/).map((f) => path.basename(f));
  const missing = untimed(timings, readdirSync(path.join(root, 'test')).filter((n) => n.endsWith('.test.mjs') && !quick.includes(n)));
  assert.ok(missing.length <= LIMIT, `${missing.length} test files have no time in test/timings.json, so each counts 8 s: ${missing.join(', ')}. `
    + `Dispatch Tests on your branch naming them (gh workflow run test.yaml --ref <branch> -f files="${missing.map((n) => 'test/' + n).join(' ')}"), `
    + `then ${SCRIPT} --add <that run id>, and commit test/timings.json.`);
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
  // b: 0.3 s, rounded up to the 1 s floor; c's second line is its retry, a shorter rerun of the whole file.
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

test('--add takes a green run of named files and adds only their times, which clears the quick check', () => {
  // A branch with 11 new, untimed shard files.
  const fresh11 = Array.from({ length: 11 }, (_, i) => `new-${i}.test.mjs`), old = { 'kept.test.mjs': 40, 'gone.test.mjs': 5 };
  const names = ['kept.test.mjs', ...fresh11].sort();
  assert.equal(untimed(old, names).length, 11);
  // The dispatch naming them: one shard, no quick job, which a full refresh refuses.
  const run = { workflowName: 'Tests', event: 'workflow_dispatch', conclusion: 'success', jobs: [{ name: 'quick', conclusion: 'skipped' }, { name: 'linux (0)', conclusion: 'success' }] };
  const logs = { 0: fresh11.map((n, i) => `2026-12-04T09:00:00.0000000Z P9_TIME test/${n} ${(i + 1) * 1000}`).join('\n') + '\nP9_RUN_DONE\n' };
  assert.match(refusal(1, run, logs), /no green linux \(1\) shard \(a run of named files has one shard: use --add\)/);
  assert.equal(refusal(1, run, logs, true), null);
  const next = merged(old, fileTimes(logs[0]), names, true);
  assert.equal(untimed(next, names).length, 0);
  assert.ok(untimed(next, names).length <= LIMIT);
  // Every other entry stays as it was, even one for a file no longer on disk; new-10 ran 11 s.
  assert.equal(next['kept.test.mjs'], 40);
  assert.equal(next['gone.test.mjs'], 5);
  assert.equal(next['new-10.test.mjs'], 11);
  // --add still refuses a red run, a red or unfinished shard, and a log with no times.
  assert.match(refusal(1, { ...run, conclusion: 'failure' }, logs, true), /not a green Tests run/);
  assert.match(refusal(1, run, { 0: 'P9_TIME test/new-0.test.mjs 1000\n' }, true), /never finished/);
  assert.match(refusal(1, run, { 0: 'P9_RUN_DONE\n' }, true), /no P9_TIME lines/);
  assert.match(refusal(1, { ...run, jobs: [{ name: 'quick', conclusion: 'success' }] }, logs, true), /ran no Linux shard/);
  // --add refuses a full run, dispatched or pushed, and points to the full refresh.
  const full = { ...run, jobs: Array.from({ length: SHARDS }, (_, i) => ({ name: `linux (${i})`, conclusion: 'success' })) };
  const fullLogs = Object.fromEntries(full.jobs.map((_, i) => [i, logs[0]]));
  assert.equal(refusal(1, full, fullLogs), null);
  assert.match(refusal(1, full, fullLogs, true), /not a Tests dispatch of named files \(workflow_dispatch, 7 shards\); --add takes only that, so use node scripts\/refresh-timings\.mjs 1/);
  assert.match(refusal(1, { ...run, event: 'push' }, logs, true), /not a Tests dispatch of named files \(push, 1 shard\)/);
});
