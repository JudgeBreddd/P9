// test/timings.json is what test/shard.mjs balances the shards by; a file missing from it counts 8 s, so a stale list
// piles real minutes onto one shard. scripts/refresh-timings.mjs rebuilds it from a green main run's shard logs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { root } from './helpers.mjs';
import { fileTimes, SCRIPT } from '../scripts/refresh-timings.mjs';

test('test/timings.json times every shard file but at most 10', () => {
  const timings = JSON.parse(readFileSync(path.join(root, 'test/timings.json'), 'utf8'));
  const quick = execFileSync(process.execPath, ['test/shard.mjs', 'quick'], { cwd: root, encoding: 'utf8' }).trim().split(/\s+/).map((f) => path.basename(f));
  const missing = readdirSync(path.join(root, 'test')).filter((n) => n.endsWith('.test.mjs') && !quick.includes(n) && !(n in timings));
  assert.ok(missing.length <= 10, `${missing.length} test files have no time in test/timings.json, so each counts 8 s: ${missing.join(', ')}. Run ${SCRIPT} and commit test/timings.json.`);
});

test('a file\'s time is its top-level tests\' spec times, each matched to the nearest P9_PASS line of the same title; a rerun counts once', () => {
  const log = [
    'P9_PASS test/a.test.mjs:3:1 :: shared title',
    '✔ shared title (1500.5ms)',
    '✔ one in a (2600ms)',
    'P9_PASS test/a.test.mjs :: one in a',
    '  ✔ a subtest, not counted (9000ms)',
    'P9_PASS test/b.test.mjs:9:1 :: a subtest, not counted',
    '2026-12-04T09:00:00.0000000Z ✔ shared title (300ms)',
    'P9_PASS test/b.test.mjs:7:1:(2) :: shared title',
    '✔ test/c.test.mjs (4400ms)',
    '✖ failed once (5000ms)',
    'P9_FAIL test/b.test.mjs:1:1 :: failed once',
    '✔ a title with no P9_PASS line (7000ms)',
    // a.test.mjs run again after a failure: its test at 3:1 counts once, the last time.
    '✔ shared title (3400ms)',
    'P9_PASS test/a.test.mjs:3:1 :: shared title',
  ].join('\n');
  // a: 3.4 (the rerun) + 2.6 s; b: 0.3 s, rounded up to the 1 s floor; c reports as one entry; the failure and the unmatched line count nowhere.
  assert.deepEqual(fileTimes(log), { 'a.test.mjs': 6, 'b.test.mjs': 1, 'c.test.mjs': 4 });
});
