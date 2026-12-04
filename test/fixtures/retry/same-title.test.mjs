// Two tests with one title at two places both fail; the second time one passes and the other skips (scripts/retry-once.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import { count } from './count.mjs';

const attempt = count('same-title');
test('one case', () => { assert.ok(attempt > 1, 'the first run fails'); });
test('one case', (t) => { if (attempt > 1) t.skip('skips on retry'); else assert.fail('the first run fails'); });
