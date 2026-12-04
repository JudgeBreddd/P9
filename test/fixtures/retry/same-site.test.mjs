// Two tests declared at one place both fail; the second time one passes and the other skips (scripts/retry-once.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import { count } from './count.mjs';

const attempt = count('same-site');
for (const n of [1, 2]) test('one case', (t) => { if (attempt === 1) assert.fail('the first run fails'); if (n === 2) t.skip('skips on retry'); });
