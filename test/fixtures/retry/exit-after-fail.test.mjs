// The first time: one test fails, and once that failure has reached the runner the next test ends the file's process with
// exit code 1 before the file finishes.
// After that both pass (scripts/retry-once.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import { count } from './count.mjs';

const attempt = count('exit');
test('fails first', () => { assert.ok(attempt > 1, 'the first run fails'); });
test('then exits', async () => { if (attempt === 1) { await new Promise((resolve) => setTimeout(resolve, 300)); process.exit(1); } });
