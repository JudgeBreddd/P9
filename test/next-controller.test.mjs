import test from 'node:test';
import assert from 'node:assert/strict';
import { createFakeStore } from '../apps/web/src/next/fake-store.mjs';
import { createSeededFakeStore } from '../apps/web/src/next/demo-store.mjs';
import { storeContract } from './next-store-contract.mjs';

test('fake store is stateful in-memory (add appears, delete removes)', () => {
  const store = createFakeStore();
  assert.deepEqual(store.listChats(), []);
  const chat = store.addChat({ title: 'Test thread', agent: 'claude' });
  assert.equal(store.listChats().length, 1);
  assert.equal(store.listChats()[0].id, chat.id);

  store.sendMessage(chat.id, 'Hello');
  assert.equal(store.listChats()[0].messages.length, 1);
  assert.equal(store.listChats()[0].messages[0].text, 'Hello');

  assert.equal(store.deleteChat(chat.id), true);
  assert.deepEqual(store.listChats(), []);

  const proj = store.addProject({ name: 'P9', folder: '/workspace' });
  assert.equal(store.listProjects().length, 1);
  assert.equal(store.deleteProject(proj.id), true);
  assert.deepEqual(store.listProjects(), []);
});

test('store contract: the fake store keeps what every /next store promises the page', async () => {
  const store = createSeededFakeStore();
  await storeContract(store, { until: async fn => { const s = store.getState(); assert.ok(fn(s), 'the fake store answers at once'); return s; } });
});
