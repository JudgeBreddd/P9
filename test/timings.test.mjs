// test/timings.json is what test/shard.mjs balances the shards by; a file missing from it counts 8 s, so a stale list
// piles real minutes onto one shard. scripts/refresh-timings.mjs rebuilds it from a green Tests run's shard logs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { root } from './helpers.mjs';
import { fileTimes, LIMIT, merged, refusal, SCRIPT, SHARDS, untimed } from '../scripts/refresh-timings.mjs';

test('--missing adds main\'s times for the files that have none, in order, and changes nothing else', () => {
  const old = { 'b.test.mjs': 40, 'gone.test.mjs': 5 };
  assert.deepEqual(Object.entries(merged(old, { 'c.test.mjs': 3, 'b.test.mjs': 90, 'a.test.mjs': 7, 'elsewhere.test.mjs': 2 }, ['a.test.mjs', 'b.test.mjs', 'c.test.mjs', 'new.test.mjs'], 'missing')),
    [['a.test.mjs', 7], ['b.test.mjs', 40], ['c.test.mjs', 3], ['gone.test.mjs', 5]]);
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

test('--add takes a green run of named files and adds only their times', () => {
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
  assert.match(refusal(1, full, fullLogs, true), /not a Tests dispatch of named files \(workflow_dispatch, \d+ shards\); --add takes only that, so use node scripts\/refresh-timings\.mjs 1/);
  assert.match(refusal(1, { ...run, event: 'push' }, logs, true), /not a Tests dispatch of named files \(push, 1 shard\)/);
});

// The script itself in a small checkout, with a gh that answers from here and notes each call. times: seconds per file in main's
// newest green run; ends: how long each Linux group took there; down: gh does not answer.
function missing(t, { saved = {}, times, ends = [700, 400], down = false }) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'missing-')); t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const d of ['scripts', 'test', 'bin']) mkdirSync(path.join(dir, d));
  for (const f of ['scripts/refresh-timings.mjs', 'test/shard.mjs']) copyFileSync(path.join(root, f), path.join(dir, f));
  for (const f of new Set([...Object.keys(saved), ...Object.keys(times)])) writeFileSync(path.join(dir, 'test', f), '');
  const list = path.join(dir, 'test/timings.json'), calls = path.join(dir, 'calls'), at = (s) => new Date(s * 1000).toISOString();
  writeFileSync(list, JSON.stringify(saved, null, 2) + '\n'); writeFileSync(calls, '');
  const jobs = Array.from({ length: SHARDS }, (_, i) => ({ name: `linux (${i})`, conclusion: 'success', startedAt: at(0), completedAt: at(ends[i] ?? ends.at(-1)) }));
  const log = Object.entries({ 'every-shard.test.mjs': 1, ...times }).map(([f, s]) => `P9_TIME test/${f} ${s * 1000}`).join('\n') + '\nP9_RUN_DONE\n';
  writeFileSync(path.join(dir, 'bin/gh'), `#!${process.execPath}
const fs = require('node:fs'), a = process.argv.slice(2); fs.appendFileSync(${JSON.stringify(calls)}, a[1] + '\\n');
if (${down}) { console.error('error connecting to api.github.com'); process.exit(1); }
if (a[1] === 'list') console.log(7);
if (a[1] === 'view') console.log(${JSON.stringify(JSON.stringify({ workflowName: 'Tests', event: 'push', conclusion: 'success', headBranch: 'main', headSha: 'abcdef1234', jobs }))});
if (a[1] === 'download') for (let i = 0; i < ${SHARDS}; i++) { const d = a[a.indexOf('-D') + 1] + '/tests-log-' + i; fs.mkdirSync(d); fs.writeFileSync(d + '/tests.log', ${JSON.stringify(log)}); }
`);
  chmodSync(path.join(dir, 'bin/gh'), 0o755);
  const run = spawnSync(process.execPath, ['scripts/refresh-timings.mjs', '--missing'], { cwd: dir, encoding: 'utf8', env: { ...process.env, PATH: path.join(dir, 'bin') + path.delimiter + process.env.PATH } });
  return { code: run.status, err: run.stderr, calls: readFileSync(calls, 'utf8').trim().split('\n').filter(Boolean), saved: JSON.parse(readFileSync(list, 'utf8')) };
}
const small = (n) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`small-${String(i).padStart(2, '0')}.test.mjs`, 5]));

test('--missing adds one long new file once main\'s groups are uneven, and leaves a few short ones out', (t) => {
  const got = missing(t, { saved: { 'old.test.mjs': 40 }, times: { 'old.test.mjs': 90, 'long.test.mjs': 250, 'edge.test.mjs': 60, 'under.test.mjs': 59, ...small(3) } });
  assert.equal(got.code, 0, got.err);
  assert.deepEqual(got.saved, { 'edge.test.mjs': 60, 'long.test.mjs': 250, 'old.test.mjs': 40 });
});

test('--missing adds the short files too once more than LIMIT files have no time', (t) => {
  const got = missing(t, { times: { 'long.test.mjs': 250, ...small(LIMIT) } });
  assert.equal(got.code, 0, got.err);
  assert.deepEqual(got.saved, { 'long.test.mjs': 250, ...small(LIMIT) });
});

test('--missing asks GitHub nothing when every file has a time, and reads no log when main\'s groups are even', (t) => {
  assert.deepEqual(missing(t, { saved: { 'old.test.mjs': 40 }, times: { 'old.test.mjs': 90 } }).calls, []);
  const even = missing(t, { times: { 'long.test.mjs': 250, ...small(LIMIT) }, ends: [520, 400] });
  assert.deepEqual([even.code, even.calls, even.saved], [0, ['list', 'view'], {}], even.err);
});

test('--missing with GitHub out of reach changes nothing and says why in one line', (t) => {
  const got = missing(t, { times: { 'long.test.mjs': 250 }, down: true });
  assert.deepEqual([got.code, got.calls, got.saved], [0, ['list'], {}]);
  assert.match(got.err, /^test times not added: [^\n]*error connecting to api\.github\.com\n$/);
});
