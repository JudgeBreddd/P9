// Fails the first time it runs and passes after (scripts/retry-once.mjs); its sibling passes and counts its runs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { count } from './count.mjs';

test('steady passes', () => { count('steady'); });
test('flaky fails once', () => { assert.ok(count('flaky') > 1, 'the first run fails'); });
