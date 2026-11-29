// O12 piece 3: helpers.mjs folderReader, the folder line's reads (desktop chat-view.mjs and the phone): one read per chat at a
// time, a stale mark during a read asks again after it, a failed read keeps what was known and asks again later.
import test from 'node:test';
import assert from 'node:assert/strict';
import { folderReader } from '../apps/web/src/helpers.mjs';

const harness = () => {
  const asks = [], draws = [];
  const r = folderReader(id => new Promise((resolve, reject) => asks.push({ id, resolve, reject })), id => { draws.push(id); r.get(id); }, 20);
  return { r, asks, draws };
};
const tick = (ms = 0) => new Promise(resolve => setTimeout(resolve, ms));

test('folderReader: a turn end during a read asks again after it, and the newer answer stays', async () => {
  const { r, asks } = harness();
  assert.equal(r.get('c'), undefined); assert.equal(asks.length, 1);
  r.get('c'); assert.equal(asks.length, 1, 'one read at a time');
  r.stale('c'); r.get('c'); assert.equal(asks.length, 1, 'no second read while one is out');
  asks[0].resolve({ folder: '/w', branch: 'a' }); await tick();
  assert.equal(asks.length, 2, 'the stale mark asked again once the first read settled');
  asks[1].resolve({ folder: '/w', branch: 'b' }); await tick();
  assert.deepEqual(r.get('c'), { folder: '/w', branch: 'b' }); assert.equal(asks.length, 2);
});

test('folderReader: a failed read keeps what was known and asks again without another turn', async () => {
  const { r, asks } = harness();
  r.get('c'); asks[0].resolve({ folder: '/w', branch: 'a' }); await tick();
  r.stale('c'); r.get('c'); asks[1].reject(new Error('offline')); await tick();
  assert.deepEqual(r.get('c'), { folder: '/w', branch: 'a' }, 'the folder stays on a failed refresh');
  await tick(40);
  assert.equal(asks.length, 3, 'asked again after the retry delay');
  asks[2].resolve({ folder: '/w', branch: 'b' }); await tick();
  assert.equal(r.get('c').branch, 'b');
});

test('folderReader: a first read that fails reads as unavailable (null), not as loading', async () => {
  const { r, asks } = harness();
  r.get('c'); asks[0].reject(new Error('gone')); await tick();
  assert.equal(r.get('c'), null);
});
