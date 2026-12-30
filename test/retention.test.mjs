// Settings > Chats, "Delete archived chats after" (apps/server/retention.mjs). A save runs the cleanup; here chats are
// made old by moving their events back in the store, and one is given enough events to go in several steps.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { start, call, pause, events, rows } from './delegate-helpers.mjs';
import { openLedger } from '../apps/server/ledger.mjs';

const DAY = 86400_000;

test('a save deletes archived chats past the days, in steps, and keeps pinned, open, recently archived and scheduled-to ones byte for byte', { timeout: 120000 }, async (t) => {
  const instance = await start(t);
  const file = path.join(instance.directory, '.local', 'state', 'p9-foundation', 'p9.db');
  const db = new DatabaseSync(file, { timeout: 5000 }); t.after(() => db.close());
  const has = async (id, type) => (await events(instance, id)).some((e) => e.type === type);
  const make = async () => {
    const id = (await call(instance, '/chat', 'POST', { provider: 'claude' })).body.conversation;
    await call(instance, `/chat/${id}/prompt`, 'POST', { text: 'hello' });
    for (let i = 0; i < 300 && !(await has(id, 'turn-end')); i += 1) await pause(100);
    assert.ok(await has(id, 'turn-end'), 'no turn-end');
    return id;
  };
  const age = (id, days) => { db.prepare('UPDATE events SET at = at - ? WHERE conversation = ?').run(days * DAY, id); db.prepare('UPDATE conversations SET created = created - ? WHERE id = ?').run(days * DAY, id); };
  const archive = (id, archived = true) => call(instance, `/chat/${id}/archive`, 'POST', { archived });
  // A kept chat may still get events of its own (its stop after archiving): the rows it had are what must stay.
  let upto = Infinity;
  const snapshot = (id) => db.prepare('SELECT cursor, type, data, at FROM events WHERE conversation = ? AND cursor <= ? ORDER BY cursor').all(id, upto);

  // The setting: 30 days until changed, and only the listed days are taken.
  const first = await call(instance, '/auto-archive');
  assert.deepEqual([first.body.days, first.body.dayChoices], [30, [0, 30, 90, 365]], JSON.stringify(first.body));
  for (const body of [{ days: 5 }, { days: '30' }, { days: 30, hours: 0 }]) assert.equal((await call(instance, '/auto-archive', 'POST', body)).status, 400, JSON.stringify(body));
  assert.equal((await call(instance, '/auto-archive', 'POST', { days: 0 })).body.days, 0);

  const old = await make(), pinned = await make(), open = await make(), recent = await make(), scheduled = await make();
  // 12,000 agent chunks: three steps of 5,000.
  const insert = db.prepare("INSERT INTO events (conversation, type, data, at) VALUES (?, 'update', ?, ?)");
  const chunk = JSON.stringify({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'x'.repeat(400) } });
  db.exec('BEGIN'); for (let i = 0; i < 12000; i += 1) insert.run(old, chunk, Date.now()); db.exec('COMMIT');
  for (const id of [old, pinned, scheduled]) await archive(id);
  for (let i = 0; i < 100 && !(await has(old, 'stopped')); i += 1) await pause(50);
  await call(instance, `/chat/${pinned}/pin`, 'POST', { on: true });
  db.prepare("INSERT INTO schedules (id, owner, chat, text, every, next, paused) VALUES ('s1', ?, ?, 'hi', 60, 0, 1)").run(open, scheduled);
  for (const id of [old, pinned, open, recent, scheduled]) age(id, 40);
  await archive(recent); // its messages are old, its archiving is not
  upto = db.prepare('SELECT MAX(cursor) AS n FROM events').get().n;
  const kept = Object.fromEntries([pinned, open, recent, scheduled].map((id) => [id, snapshot(id)]));
  const before = db.prepare('PRAGMA page_count').get().page_count;
  assert.equal(db.prepare('PRAGMA auto_vacuum').get().auto_vacuum, 2, 'a new ledger hands pages back');

  // Bringing back a chat the cleanup has started on is refused.
  db.prepare("INSERT INTO prefs (key, value) VALUES (?, 'on')").run('purging:' + scheduled);
  assert.equal((await archive(scheduled, false)).status, 409);
  db.prepare('DELETE FROM prefs WHERE key = ?').run('purging:' + scheduled);

  const saved = await call(instance, '/auto-archive', 'POST', { days: 30 });
  assert.deepEqual([saved.status, saved.body.days], [200, 30]);
  for (let i = 0; i < 300 && (await rows(instance)).some((c) => c.id === old); i += 1) await pause(100);
  const left = new Set((await rows(instance)).map((c) => c.id));
  assert.deepEqual([old, pinned, open, recent, scheduled].map((id) => left.has(id)), [false, true, true, true, true], 'old, pinned, open, recent, scheduled');
  assert.deepEqual(db.prepare('SELECT type FROM events WHERE conversation = ?').all(old).map((r) => r.type), ['deleted'], 'only the event saying it was deleted');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM prefs WHERE key LIKE ?').get('%' + old).n, 0, 'its prefs');
  for (const [id, rowsBefore] of Object.entries(kept)) assert.deepEqual(snapshot(id), rowsBefore, id);
  // The freed pages went back to the disk.
  for (let i = 0; i < 100 && db.prepare('PRAGMA freelist_count').get().freelist_count > 0; i += 1) await pause(100);
  assert.ok(db.prepare('PRAGMA page_count').get().page_count < before, 'page_count fell');
  assert.ok(db.prepare('PRAGMA freelist_count').get().freelist_count < 10, 'freelist near 0');
});

test('an older ledger switches to incremental auto_vacuum at a start only once a good part of it is free', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'p9-retention-'));
  try {
    const file = path.join(dir, 'p9.db');
    openLedger(file).db.close(); // a new file: on from the start
    const fresh = new DatabaseSync(file); assert.equal(fresh.prepare('PRAGMA auto_vacuum').get().auto_vacuum, 2); fresh.close();
    // An older file: off, and full.
    const oldFile = path.join(dir, 'old.db'), raw = new DatabaseSync(oldFile);
    raw.exec('CREATE TABLE filler (x TEXT)'); raw.exec('BEGIN');
    for (let i = 0; i < 3000; i += 1) raw.prepare('INSERT INTO filler VALUES (?)').run('y'.repeat(1000));
    raw.exec('COMMIT'); raw.close();
    let l = openLedger(oldFile);
    assert.equal(l.db.prepare('PRAGMA auto_vacuum').get().auto_vacuum, 0, 'full: left as it is');
    l.db.exec('DELETE FROM filler WHERE rowid > 100'); l.db.close();
    const big = fs.statSync(oldFile).size;
    // A writer holding a read open on the file: its WAL cannot be merged, so the file is left as it is.
    const other = new DatabaseSync(oldFile); other.exec("INSERT INTO prefs (key, value) VALUES ('other', 'x')");
    other.exec('BEGIN'); other.prepare('SELECT COUNT(*) FROM filler').get();
    l = openLedger(oldFile);
    assert.equal(l.db.prepare('PRAGMA auto_vacuum').get().auto_vacuum, 0, 'another connection reading: left as it is');
    assert.equal(fs.existsSync(oldFile + '.compact'), false); l.db.close(); other.exec('COMMIT'); other.close();
    l = openLedger(oldFile);
    assert.equal(l.db.prepare('PRAGMA auto_vacuum').get().auto_vacuum, 2, 'a good part free: switched');
    l.db.close();
    assert.ok(fs.statSync(oldFile).size < big / 4, `shrank: ${big} -> ${fs.statSync(oldFile).size}`);
    assert.equal(fs.existsSync(oldFile + '.compact'), false, 'no copy left beside it');
    l = openLedger(oldFile);
    assert.equal(l.db.prepare('SELECT COUNT(*) AS n FROM filler').get().n, 100, 'the kept rows read back');
    assert.equal(l.db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
    l.db.close();
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a chat changed after a run read the list is read again before it is marked: unarchived, pinned, used, or with a chat left under it, it stays', async () => {
  const { deleteOld } = await import('../apps/server/retention.mjs');
  const ledger = openLedger(':memory:'), { db } = ledger, old = Date.now() - 60 * DAY;
  const ids = ['gone', 'unarchived', 'pinned', 'used', 'lead', 'child'];
  for (const id of ids) {
    db.prepare("INSERT INTO conversations (id, provider, title, state, created, archived, parent) VALUES (?, 'claude', ?, 'idle', ?, 1, ?)").run(id, id, old, id === 'child' ? 'lead' : null);
    db.prepare("INSERT INTO events (conversation, type, data, at) VALUES (?, 'user', '{}', ?)").run(id, old);
  }
  // What the run read at its start: every one archived and old.
  const list = ids.map((id) => ({ id, archived: true, created: old, used: old, parent: id === 'child' ? 'lead' : undefined }));
  const pinned = (id) => db.prepare('SELECT value FROM prefs WHERE key = ?').get('pinned:' + id)?.value === 'on';
  // Then, before their turn: one unarchived, one pinned, one used, the lead's child unarchived.
  db.prepare("UPDATE conversations SET archived = 0 WHERE id IN ('unarchived', 'child')").run();
  db.prepare("INSERT INTO prefs (key, value) VALUES ('pinned:pinned', 'on')").run();
  db.prepare("INSERT INTO events (conversation, type, data, at) VALUES ('used', 'user', '{}', ?)").run(Date.now());
  const chat = { deleteAfter: () => 30, list: () => list, pinned,
    projects: { chats: { delete: async (id) => { ledger.remove(id); db.prepare('DELETE FROM prefs WHERE key = ?').run('purging:' + id); return { status: 200 }; } } } };
  assert.deepEqual(await deleteOld({ chat, ledger }), ['gone']);
  assert.deepEqual(db.prepare('SELECT id FROM conversations ORDER BY id').all().map((r) => r.id), ['child', 'lead', 'pinned', 'unarchived', 'used']);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM prefs WHERE key LIKE 'purging:%'").get().n, 0, 'nothing left marked');
  db.close();
});

test('an archived chat goes with its own schedules, one full period after the update that lets it; a schedule to or from another chat keeps both', async () => {
  const { deleteOld } = await import('../apps/server/retention.mjs'), { createSchedules } = await import('../apps/server/schedules.mjs');
  const ledger = openLedger(':memory:'), { db } = ledger, old = Date.now() - 60 * DAY, ids = ['own', 'plain', 'from', 'to', 'other', 'stuck'];
  const s = createSchedules({ db, fire: async () => ({ sent: true }) }), at = new Date(Date.now() + 3600_000).toISOString();
  for (const id of ids) {
    db.prepare("INSERT INTO conversations (id, provider, title, state, created, archived) VALUES (?, 'claude', ?, 'idle', ?, ?)").run(id, id, old, id === 'other' ? 0 : 1);
    db.prepare("INSERT INTO events (conversation, type, data, at) VALUES (?, 'user', '{}', ?)").run(id, old);
  }
  s.save('user:own', { text: 'mine', at }, 'own'); s.save('own', { text: 'its agent', every: 60 }, 'own'); s.save('stuck', { text: 'stuck', every: 60 }, 'stuck');
  s.save('from', { text: 'from', every: 60 }, 'other'); s.save('other', { text: 'to', every: 60 }, 'to');
  const left = () => s.all().map((x) => x.text).sort(), chats = () => db.prepare('SELECT id FROM conversations ORDER BY id').all().map((r) => r.id);
  const chat = { deleteAfter: () => 30, pinned: () => false, list: () => db.prepare('SELECT id, archived, created FROM conversations').all().map((c) => ({ ...c, archived: c.archived === 1, used: old })),
    projects: { chats: { delete: async (id) => { if (id === 'stuck' && !chat.well) throw new Error('would not stop'); ledger.remove(id); db.prepare('DELETE FROM prefs WHERE key = ?').run('purging:' + id); return { status: 200 }; } } } };
  assert.deepEqual(await deleteOld({ chat, ledger }), ['plain'], 'the update itself took a chat with schedules');
  assert.deepEqual(left(), ['from', 'its agent', 'mine', 'stuck', 'to']);
  assert.deepEqual(await deleteOld({ chat, ledger, now: Date.now() + 29 * DAY }), []);
  // One whose delete fails halfway keeps its schedules until a later run finishes it.
  assert.deepEqual(await deleteOld({ chat, ledger, now: Date.now() + 31 * DAY }), ['own']);
  assert.deepEqual([chats(), left()], [['from', 'other', 'stuck', 'to'], ['from', 'stuck', 'to']]);
  chat.well = true;
  assert.deepEqual(await deleteOld({ chat, ledger, now: Date.now() + 31 * DAY }), ['stuck']);
  assert.deepEqual([chats(), left()], [['from', 'other', 'to'], ['from', 'to']]);
  s.stop(); db.close();
});

test('an archived chat moving or moved to another machine is left whole by the cleanup, also one an earlier run marked', async () => {
  const { deleteOld } = await import('../apps/server/retention.mjs'), ledger = openLedger(':memory:'), { db } = ledger, old = Date.now() - 60 * DAY;
  const states = { gone: 'idle', moving: 'moving', moved: 'moved', marked: 'moved', later: 'idle' };
  for (const [id, state] of Object.entries(states)) {
    db.prepare("INSERT INTO conversations (id, provider, title, state, created, archived) VALUES (?, 'claude', ?, ?, ?, 1)").run(id, id, state, old);
    for (const type of ['user', 'update']) db.prepare("INSERT INTO events (conversation, type, data, at) VALUES (?, ?, '{}', ?)").run(id, type, old);
  }
  db.prepare("INSERT INTO prefs (key, value) VALUES ('purging:marked', 'on')").run();
  const events = (id) => db.prepare('SELECT COUNT(*) AS n FROM events WHERE conversation = ?').get(id).n;
  const list = Object.keys(states).map((id) => ({ id, archived: true, created: old, used: old }));
  // The delete as projects.mjs has it: refused for these two states. The first one lets a move of another begin meanwhile.
  const chat = { deleteAfter: () => 30, list: () => list, pinned: () => false, projects: { chats: { delete: async (id) => {
    if (['moving', 'moved'].includes(db.prepare('SELECT state FROM conversations WHERE id = ?').get(id).state)) return { status: 409 };
    ledger.remove(id); db.prepare('DELETE FROM prefs WHERE key = ?').run('purging:' + id);
    if (id === 'gone') db.prepare("UPDATE conversations SET state = 'moving' WHERE id = 'later'").run();
    return { status: 200 };
  } } } };
  assert.deepEqual(await deleteOld({ chat, ledger }), ['gone']);
  assert.deepEqual(['moving', 'moved', 'marked', 'later'].map(events), [2, 2, 2, 2], 'a chat whose delete is refused lost its history');
  assert.deepEqual(db.prepare("SELECT key FROM prefs WHERE key LIKE 'purging:%'").all().map((r) => r.key), ['purging:marked'], 'one was marked, so it could not be brought back');
  db.close();
});
