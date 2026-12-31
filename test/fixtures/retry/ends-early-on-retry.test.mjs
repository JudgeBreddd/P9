// The first time one test fails and the file finishes. The second time that test passes, and once that pass has reached the
// runner the next test ends the file's process with code 0 (scripts/retry-once.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as wait } from 'node:timers/promises';
import { count } from './count.mjs';

const attempt = count('early-on-retry');
test('fails first', () => { assert.ok(attempt > 1, 'the first run fails'); });
test('then ends', async () => { if (attempt > 1) { await wait(400); process.exit(0); } });
