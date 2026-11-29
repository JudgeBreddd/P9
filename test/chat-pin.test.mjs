// O305: a pinned chat. The owner's mark, kept by the daemon (prefs pinned:<chat>): the list row carries it, the desktop's
// list puts pinned chats first (panel.test.mjs), and the unused-chats check (O302) leaves a pinned chat and its workers.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { start, call, pause, events, rows, agent } from './delegate-helpers.mjs';

test('O305: a pin is kept on the list row and logged; the unused-chats check leaves a pinned chat and its workers, and takes them once unpinned', { timeout: 120000 }, async (t) => {
  const instance = await start(t);
  await call(instance, '/file-protection', 'POST', { on: false }); // so open_chat below does not ask first
  const db = new DatabaseSync(path.join(instance.directory, '.local', 'state', 'p9-foundation', 'p9.db'), { timeout: 5000 }); t.after(() => db.close());
  const has = async (id, type) => (await events(instance, id)).some((e) => e.type === type);
  const ended = async (id) => { for (let i = 0; i < 300 && !(await has(id, 'turn-end')); i += 1) await pause(100); assert.ok(await has(id, 'turn-end'), 'no turn-end'); };
  const make = async () => { const id = (await call(instance, '/chat', 'POST', { provider: 'claude' })).body.conversation; await call(instance, `/chat/${id}/prompt`, 'POST', { text: 'hello' }); await ended(id); return id; };
  const age = (id) => { db.prepare('UPDATE events SET at = at - ? WHERE conversation = ?').run(100 * 3600_000, id); db.prepare('UPDATE conversations SET created = created - ? WHERE id = ?').run(100 * 3600_000, id); };
  const row = async (id) => (await rows(instance)).find((c) => c.id === id);
  const pin = (id, body) => call(instance, `/chat/${id}/pin`, 'POST', body);

  const kept = await make(), plain = await make();
  const a = await agent(t, instance), parent = a.conversation, worker = (await a.tool('open_chat', { text: 'hello', key: 'w' })).chat;
  const other = (await a.tool('open_chat', { text: 'hello', key: 'w2' })).chat; // #607 r2 #2: a second, unpinned worker
  await ended(parent); await ended(worker); await ended(other);

  // The route: only { on: true | false }, only a chat there is.
  for (const body of [{}, { on: 'yes' }, { on: true, more: 1 }, [true]]) assert.equal((await pin(kept, body)).status, 400, JSON.stringify(body));
  assert.equal((await pin('00000000-0000-4000-8000-000000000000', { on: true })).status, 404);
  assert.equal((await row(kept)).pinned, undefined, 'not pinned until asked');
  const used = (await row(kept)).used;
  assert.deepEqual([(await pin(kept, { on: true })).body.on, (await pin(parent, { on: true })).body.on], [true, true]);
  assert.equal((await row(kept)).pinned, true); assert.equal((await row(plain)).pinned, undefined);
  assert.deepEqual((await events(instance, kept)).findLast((e) => e.type === 'pinned').data, { on: true });
  assert.equal((await row(kept)).used, used, 'the pin itself is not a use');

  // Old, all five: the check takes the plain one and leaves the pinned chat, and the pinned chat's workers.
  for (const id of [kept, plain, parent, worker, other]) age(id);
  assert.equal((await call(instance, '/auto-archive', 'POST', { hours: 72 })).body.archived, 1);
  assert.deepEqual(await Promise.all([kept, plain, parent, worker, other].map(async (id) => (await row(id)).archived)), [false, true, false, false, false], 'kept, plain, parent, worker, other');

  // Unpinned: the next check takes the chat and the worker (the parent after its worker, as O302 has it).
  assert.equal((await pin(kept, { on: false })).body.on, false); await pin(parent, { on: false });
  // The pin and the unpin are not a use (NOT_USE), so the chats are still old.
  assert.equal((await row(kept)).pinned, undefined);
  assert.equal((await call(instance, '/auto-archive', 'POST', { hours: 72 })).body.archived, 3);
  assert.deepEqual(await Promise.all([kept, parent, worker, other].map(async (id) => (await row(id)).archived)), [true, false, true, true], 'kept, parent, worker, other');
  // An archived pinned chat still holds its open worker; a pinned worker holds its parent; a deleted chat's pin goes with it.
  await call(instance, `/chat/${worker}/archive`, 'POST', { archived: false }); await pin(parent, { on: true });
  await call(instance, `/chat/${parent}/archive`, 'POST', { archived: true });
  db.prepare("UPDATE events SET at = at - ? WHERE conversation IN (?, ?) AND type = 'archived'").run(100 * 3600_000, parent, worker);
  assert.equal((await call(instance, '/auto-archive', 'POST', { hours: 72 })).body.archived, 0, 'the archived pinned parent holds its worker');
  await call(instance, `/chat/${parent}/archive`, 'POST', { archived: false }); await pin(parent, { on: false }); await pin(worker, { on: true });
  await call(instance, `/chat/${other}/archive`, 'POST', { archived: false });
  db.prepare("UPDATE events SET at = at - ? WHERE conversation IN (?, ?) AND type = 'archived'").run(200 * 3600_000, parent, other);
  assert.equal((await call(instance, '/auto-archive', 'POST', { hours: 72 })).body.archived, 0, 'a pinned worker is left, and its parent and the other worker with it');
  // #607 r2 #1: an archived pinned worker (nothing open under it) holds nothing: the old other worker goes.
  await call(instance, `/chat/${worker}/archive`, 'POST', { archived: true });
  db.prepare("UPDATE events SET at = at - ? WHERE conversation = ? AND type = 'archived'").run(200 * 3600_000, worker);
  assert.equal((await call(instance, '/auto-archive', 'POST', { hours: 72 })).body.archived, 1, 'an archived pinned worker holds nothing');
  assert.equal((await row(other)).archived, true, 'the other worker went');
  await call(instance, `/chat/${kept}/archive`, 'POST', { archived: false }); await pin(kept, { on: true });
  assert.equal((await call(instance, `/chat/${kept}/delete`, 'POST', {})).status, 200);
  assert.equal(db.prepare("SELECT count(*) AS n FROM prefs WHERE key = ?").get('pinned:' + kept).n, 0, 'the pin goes with the chat');
  // #620 r1: an archived pinned lead holds an open grandchild even when the worker between them is archived too.
  const lead = await make(), mid = await make(), grand = await make();
  db.prepare('UPDATE conversations SET parent = ?, key = ? WHERE id = ?').run(lead, 'm', mid);
  db.prepare('UPDATE conversations SET parent = ?, key = ? WHERE id = ?').run(mid, 'g', grand);
  await pin(lead, { on: true });
  for (const id of [lead, mid]) await call(instance, `/chat/${id}/archive`, 'POST', { archived: true });
  for (const id of [lead, mid, grand]) age(id);
  db.prepare("UPDATE events SET at = at - ? WHERE conversation IN (?, ?, ?) AND type = 'archived'").run(300 * 3600_000, lead, mid, grand);
  await call(instance, '/auto-archive', 'POST', { hours: 72 });
  assert.equal((await row(grand)).archived, false, 'the pinned lead two levels up holds the grandchild');
  await pin(lead, { on: false });
  await call(instance, '/auto-archive', 'POST', { hours: 72 });
  assert.equal((await row(grand)).archived, true, 'unpinned, the grandchild goes');
  console.log('PASS O305: 2 pinned chats and 1 worker left by the check, 1 plain chat taken; unpinned, they went');
});
