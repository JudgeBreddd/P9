// O302: Settings > Chats, "Archive unused chats after" (apps/server/auto-archive.mjs). The check runs each hour and on a
// save; here a save runs it. Chats are made old by moving their events back in the store.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { start, call, pause, events, rows, agent } from './delegate-helpers.mjs';

test('O302: a save archives the chats unused for the set hours and leaves the ones in use, waiting, with a worker listed, under a chat in use, never sent to or just brought back', { timeout: 120000 }, async (t) => {
  const instance = await start(t);
  await call(instance, '/file-protection', 'POST', { on: false }); // so open_chat below does not ask first
  const db = new DatabaseSync(path.join(instance.directory, '.local', 'state', 'p9-foundation', 'p9.db'), { timeout: 5000 }); t.after(() => db.close());
  const make = async (more = {}) => (await call(instance, '/chat', 'POST', { provider: 'claude', ...more })).body.conversation;
  const has = async (id, type) => (await events(instance, id)).some((e) => e.type === type);
  const said = async (id, text, type = 'turn-end') => { await call(instance, `/chat/${id}/prompt`, 'POST', { text }); for (let i = 0; i < 300 && !(await has(id, type)); i += 1) await pause(100); assert.ok(await has(id, type), `${text}: no ${type}`); };
  const age = (id, hours = 100) => { db.prepare('UPDATE events SET at = at - ? WHERE conversation = ?').run(hours * 3600_000, id); db.prepare('UPDATE conversations SET created = created - ? WHERE id = ?').run(hours * 3600_000, id); };
  const archived = async (id) => (await rows(instance)).find((c) => c.id === id).archived;

  // The setting: Never until set, only the listed hours are taken, and Never archives nothing.
  const first = await call(instance, '/auto-archive');
  assert.deepEqual([first.status, first.body.hours, first.body.choices[0]], [200, 0, 0], JSON.stringify(first.body));
  for (const body of [{ hours: 5 }, { hours: '24' }, { hours: 24, all: true }, {}, [24]]) assert.equal((await call(instance, '/auto-archive', 'POST', body)).status, 400, JSON.stringify(body));

  const old = await make(), fresh = await make(), unsent = await make(), back = await make(), waiting = await make();
  for (const id of [old, fresh, back]) await said(id, 'hello');
  // A chat and the worker its agent opened, both old: the worker is archived, then at the next check the chat that
  // listed it. A second pair where only the worker is old: neither goes, the chat above it is in use.
  const a = await agent(t, instance), parent = a.conversation, child = (await a.tool('open_chat', { text: 'hello', key: 'w' })).chat;
  const b = await agent(t, instance), lead = b.conversation, idle = (await b.tool('open_chat', { text: 'hello', key: 'w' })).chat;
  for (const id of [parent, child, lead, idle]) { for (let i = 0; i < 300 && !(await has(id, 'turn-end')); i += 1) await pause(100); assert.ok(await has(id, 'turn-end'), 'no turn-end'); }
  await said(waiting, 'ask', 'question');
  for (const id of [old, unsent, back, waiting, parent, child, idle]) age(id);
  // Brought back from Archived now: its messages are old, its return is not.
  await call(instance, `/chat/${back}/archive`, 'POST', { archived: true });
  await call(instance, `/chat/${back}/archive`, 'POST', { archived: false });

  assert.equal((await call(instance, '/auto-archive', 'POST', { hours: 0 })).body.archived, 0);
  assert.equal(await archived(old), false, 'Never archived a chat');

  const saved = await call(instance, '/auto-archive', 'POST', { hours: 72 });
  assert.deepEqual([saved.status, saved.body.hours, saved.body.archived], [200, 72, 2], JSON.stringify(saved.body));
  assert.deepEqual(await Promise.all([old, child, fresh, unsent, back, waiting, parent, lead, idle].map(archived)), [true, true, false, false, false, false, false, false, false], 'old, child, fresh, unsent, back, waiting, parent, lead, idle');
  const mark = (await events(instance, old)).findLast((e) => e.type === 'archived').data;
  assert.deepEqual([mark.archived, mark.auto.hours, typeof mark.auto.at], [true, 72, 'number'], JSON.stringify(mark));
  // The user's own archive carries no such mark, and a request cannot add one.
  assert.equal((await call(instance, `/chat/${fresh}/archive`, 'POST', { archived: true, auto: { hours: 1, at: 1 } })).status, 400);
  assert.equal((await call(instance, '/auto-archive')).body.hours, 72, 'the setting was not kept');
  // The next check takes the chat whose worker went in the last one, and nothing else; a longer time takes nothing.
  assert.equal((await call(instance, '/auto-archive', 'POST', { hours: 72 })).body.archived, 1);
  assert.deepEqual(await Promise.all([parent, lead, idle, waiting].map(archived)), [true, false, false, false], 'parent, lead, idle, waiting');
  assert.equal((await call(instance, '/auto-archive', 'POST', { hours: 2160 })).body.archived, 0);
  console.log('PASS O302: 3 of 9 chats archived over two checks; the 6 in use, unsent, waiting, under a chat in use or just back stayed');
});
