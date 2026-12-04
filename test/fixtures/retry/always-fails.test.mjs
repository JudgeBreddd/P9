// Fails every time it runs (scripts/retry-once.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';

test('broken always fails', () => { assert.fail('always'); });
