// A helper, not a test file, that declares a test failing the first time it runs (helper-entry.test.mjs imports it).
import test from 'node:test';
import assert from 'node:assert/strict';
import { count } from './count.mjs';

test('helper fails once', () => { assert.ok(count('helper') > 1, 'the first run fails'); });
