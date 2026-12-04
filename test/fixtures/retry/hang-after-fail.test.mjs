// The first time: one test fails, then the file hangs until the per-file limit kills it. After that both pass.
import test from 'node:test';
import assert from 'node:assert/strict';
import { count } from './count.mjs';

const attempt = count('hang');
test('fails first', () => { assert.ok(attempt > 1, 'the first run fails'); });
test('then hangs', async () => { if (attempt === 1) await new Promise(() => setInterval(() => {}, 1000)); });
