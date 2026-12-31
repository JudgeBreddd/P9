// Its process ends with code 0 in the middle of its tests, each time or only the first (EARLY_ONCE=1): the failed test before
// that point and the test after it are never reported (scripts/retry-once.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import { count } from './count.mjs';

const early = count('early') === 1 || process.env.EARLY_ONCE !== '1';
test('one fails when the file ends early', () => { assert.ok(!early); });
test('then ends', () => { if (early) process.exit(0); });
test('never runs', () => {});
