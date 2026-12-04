// A parent whose own setup (a before hook) always fails, so its child never passes.
import test from 'node:test';
import { count } from './count.mjs';

test('parent with broken setup', async (t) => {
  count('setup');
  t.before(() => { throw new Error('the setup is broken'); });
  await t.test('child of broken setup', () => {});
});
