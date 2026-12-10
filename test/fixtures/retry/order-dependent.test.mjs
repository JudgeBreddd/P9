// Its second test fails only after the first ran: they share state. Run alone it passes (scripts/retry-once.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';

let used = false;
test('first uses the shared state', () => { used = true; });
test('second needs it unused', () => { assert.equal(used, false, 'the first test ran before this one'); });
