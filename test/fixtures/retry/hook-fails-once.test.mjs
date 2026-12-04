// The first time its beforeEach hook throws, so the test fails without running; after that it passes (scripts/retry-once.mjs).
import test, { beforeEach } from 'node:test';
import { count } from './count.mjs';

const attempt = count('hook');
beforeEach(() => { if (attempt === 1) throw new Error('the hook fails the first time'); });
test('after a flaky hook', () => {});
