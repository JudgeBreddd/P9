// A parent whose one child fails the first time it runs and passes after (scripts/retry-once.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import { count } from './count.mjs';

test('parent of a flaky child', async (t) => {
  await t.test('child fails once', () => { assert.ok(count('child') > 1, 'the first run fails'); });
});
