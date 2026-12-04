// Fails while loading the first time, before any test runs; after that its only test is skipped (scripts/retry-once.mjs).
import test from 'node:test';
import { count } from './count.mjs';

if (count('setup') === 1) throw new Error('setup failed');
test('needs an editor', { skip: 'no editor here' }, () => {});
