// Two parents run at once and each creates a child test at the same place. The parent RETRY_SLOW_PARENT names (first by
// default) waits first, so it creates its child last; the child of the parent RETRY_FAILING_PARENT names (the slow one by
// default) fails the first time (scripts/retry-once.mjs). A parent that passed is replayed at once on the retry.
import test from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { count } from './count.mjs';

const attempt = count('concurrent-site'), slow = process.env.RETRY_SLOW_PARENT || 'first', failing = process.env.RETRY_FAILING_PARENT || slow;
const child = (t, fails) => t.test('shared child', () => { assert.ok(!fails || attempt > 1, 'the first run fails'); });
const parent = (name) => async (t) => { if (name === slow) await delay(200); await child(t, name === failing); };
test('two parents', { concurrency: 2 }, async (t) => {
  await Promise.all([t.test('first parent', parent('first')), t.test('second parent', parent('second'))]);
});
