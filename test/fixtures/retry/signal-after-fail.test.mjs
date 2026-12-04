// The first time: one test fails, then the file's process dies by signal. After that both pass (scripts/retry-once.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import { count } from './count.mjs';

const attempt = count('signal');
test('fails first', () => { assert.ok(attempt > 1, 'the first run fails'); });
test('then dies', () => { if (attempt === 1) process.kill(process.pid, 'SIGKILL'); });
