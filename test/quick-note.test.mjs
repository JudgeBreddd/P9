// One quick note per chat. Saved on the daemon that runs the chat with a revision number, so two devices never
// overwrite each other silently; not an event in the chat's history; gone with the chat. The real daemon and the fake agent.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { daemon, http, authenticated, ledgerPath, root } from './helpers.mjs';
import { projectRoutes } from '../apps/desktop/project-routes.mjs';

const fake = path.join(root, 'test/fake-acp-agent.mjs');
const call = (instance, route, method = 'GET', body) => http({ socketPath: path.join(instance.state, 'daemon.sock'), route, method,
  headers: { ...authenticated(instance.credentials), ...(body === undefined ? {} : { 'content-type': 'application/json', 'x-p9-op': randomUUID() }) },
  body: body === undefined ? undefined : JSON.stringify(body) }).then((r) => ({ status: r.status, ...JSON.parse(r.text) }));

test('a chat keeps one quick note: saved by revision, never overwritten by a stale one, gone with the chat', { timeout: 120000 }, async (t) => {
  const instance = await daemon(t, undefined, false, async () => ({ args: ['--acp-override', fake] }));
  const A = (await call(instance, '/chat', 'POST', { provider: 'claude' })).conversation;
  const B = (await call(instance, '/chat', 'POST', { provider: 'claude' })).conversation;
  const note = (id) => call(instance, `/chat/${id}/quick-note`);
  const save = (id, text, rev) => call(instance, `/chat/${id}/quick-note`, 'POST', { text, rev });
  const counter = async () => (await call(instance, '/chat/events?after=0')).quickNotes;

  assert.deepEqual(await note(A), { status: 200, text: '', rev: 0 });
  const before = await counter();
  assert.deepEqual(await save(A, 'milk\n\teggs', 0), { status: 200, rev: 1 });
  assert.deepEqual(await note(A), { status: 200, text: 'milk\n\teggs', rev: 1 });
  assert.equal(await counter(), before + 1, 'the live poll says a note changed');
  assert.deepEqual(await note(B), { status: 200, text: '', rev: 0 }, "another chat's note is empty");

  // A second device that typed on revision 0: refused with the saved text, which stays.
  assert.deepEqual(await save(A, 'bread', 0), { status: 409, error: 'note-changed', text: 'milk\n\teggs', rev: 1 });
  // A save whose answer was lost, sent again: the same text is already there, so it is not a conflict and nothing moves.
  assert.deepEqual(await save(A, 'milk\n\teggs', 0), { status: 200, rev: 1 });
  assert.equal(await counter(), before + 1);
  assert.deepEqual(await save(A, '', 1), { status: 200, rev: 2 });
  assert.deepEqual(await save(A, 'x'.repeat(20000), 2), { status: 200, rev: 3 });

  for (const body of [{ text: 'x'.repeat(20001), rev: 3 }, { text: 5, rev: 3 }, { text: 'a' }, { text: 'a', rev: -1 }]) {
    assert.equal((await call(instance, `/chat/${A}/quick-note`, 'POST', body)).status, 400, JSON.stringify(body).slice(0, 40));
  }
  assert.equal((await note(randomUUID())).status, 404);
  assert.equal((await save(randomUUID(), 'a', 0)).status, 404);
  assert.ok(!(await call(instance, `/chat/events?after=0&only=${A}`)).events.some((e) => JSON.stringify(e.data).includes('xxxx')), 'not in the history');

  const kept = () => {
    const db = new DatabaseSync(ledgerPath(instance), { readOnly: true });
    db.exec('PRAGMA busy_timeout = 5000');
    try { return db.prepare("SELECT key FROM prefs WHERE key LIKE 'quick-note:%'").all().map((r) => r.key); } finally { db.close(); }
  };
  assert.deepEqual(kept(), ['quick-note:' + A]);
  assert.equal((await call(instance, `/chat/${A}/delete`, 'POST', {})).status, 200);
  assert.deepEqual(kept(), [], 'the note went with the chat');
});

test("the window reaches a chat's note by the daemon's two routes", () => {
  const id = randomUUID(), { quickNote } = projectRoutes((v) => v === id);
  assert.deepEqual(quickNote({ id }), ['GET', `/chat/${id}/quick-note`]);
  assert.deepEqual(quickNote({ id, text: 'a', rev: 0 }), ['POST', `/chat/${id}/quick-note`, { text: 'a', rev: 0 }]);
  assert.deepEqual([quickNote({ id, text: 'a' }), quickNote({ id: 'x' }), quickNote({ id, extra: 1 })], [false, false, false]);
});
