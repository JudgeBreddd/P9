import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, writeFile, readFile, symlink, stat, readdir } from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { daemon, http, authenticated } from './helpers.mjs';

// Dev Focus's file explorer: New Folder, rename and delete go to the daemon's guarded /files routes (POST with folder, PATCH,
// POST /files/remove). Each works inside the workspace and is refused for a locked name and for a path whose real folder is outside it.
const win = process.platform === 'win32';
const hash = (text) => createHash('sha256').update(text).digest('hex');
const call = async (instance, method, body, route = method === 'REMOVE' ? '/files/remove' : '/files') => {
  const result = await http({ socketPath: instance.credentials.socketPath, route, method: method === 'REMOVE' ? 'POST' : method,
    headers: { ...authenticated(instance.credentials), 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return { status: result.status, body: JSON.parse(result.text || '{}') };
};
const exists = (file) => stat(file).then(() => true, () => false);

test('dev explorer: new folder, rename and delete work in the workspace, refused for a locked name or a real folder outside', { timeout: 60000 }, async (t) => {
  const instance = await daemon(t), ws = instance.workspace, outside = path.join(instance.directory, 'elsewhere');
  await mkdir(outside);
  await writeFile(path.join(outside, 'b.txt'), 'outside\n');
  await symlink(outside, path.join(ws, 'away'), win ? 'junction' : undefined);
  await writeFile(path.join(ws, '.env'), 'SECRET=1\n');
  await writeFile(path.join(ws, 'taken.txt'), 'taken\n');
  const refused = { status: 400, body: { error: 'request-refused' } };

  // New Folder.
  assert.deepEqual(await call(instance, 'POST', { path: 'made', folder: true }), { status: 201, body: { kind: 'created' } });
  assert.ok((await stat(path.join(ws, 'made'))).isDirectory());
  assert.deepEqual(await call(instance, 'POST', { path: 'made', folder: true }), { status: 409, body: { error: 'file-exists' } }, 'never over a name');
  assert.deepEqual(await call(instance, 'POST', { path: '.git', folder: true }), refused, 'locked name');
  assert.deepEqual(await call(instance, 'POST', { path: 'made/.git', folder: true }), refused, 'locked name in a folder');
  assert.equal((await call(instance, 'POST', { path: 'away/sub', folder: true })).status, 400, 'real folder outside');
  assert.deepEqual(await readdir(outside), ['b.txt']);

  // Rename (and move into another folder of the workspace).
  assert.deepEqual(await call(instance, 'PATCH', { path: 'note.txt', to: 'made/renamed.txt' }), { status: 200, body: { kind: 'moved' } });
  assert.equal(await readFile(path.join(ws, 'made', 'renamed.txt'), 'utf8'), 'original');
  assert.equal(await exists(path.join(ws, 'note.txt')), false);
  assert.deepEqual(await call(instance, 'PATCH', { path: 'made/renamed.txt', to: 'taken.txt' }), { status: 409, body: { error: 'file-exists' } }, 'never over a name');
  assert.equal(await readFile(path.join(ws, 'taken.txt'), 'utf8'), 'taken\n');
  assert.deepEqual(await call(instance, 'PATCH', { path: 'made/renamed.txt', to: '.env.local' }), refused, 'to a locked name');
  assert.deepEqual(await call(instance, 'PATCH', { path: '.env', to: 'plain.txt' }), refused, 'from a locked name');
  assert.equal((await call(instance, 'PATCH', { path: 'made/renamed.txt', to: 'away/in.txt' })).status, 400, 'into a real folder outside');
  assert.equal((await call(instance, 'PATCH', { path: 'away/b.txt', to: 'b.txt' })).status, 400, 'out of a real folder outside');
  assert.deepEqual(await readdir(outside), ['b.txt']);
  assert.equal(await readFile(path.join(ws, 'made', 'renamed.txt'), 'utf8'), 'original');
  assert.equal(await readFile(path.join(ws, '.env'), 'utf8'), 'SECRET=1\n');

  // Delete: the hash of the bytes read, a copy kept in the recovery folder first.
  assert.deepEqual(await call(instance, 'REMOVE', { path: 'made/renamed.txt', hash: hash('other') }), { status: 409, body: { kind: 'changed' } }, 'changed since read');
  assert.equal(await exists(path.join(ws, 'made', 'renamed.txt')), true);
  const removed = await call(instance, 'REMOVE', { path: 'made/renamed.txt', hash: hash('original') });
  assert.deepEqual([removed.status, removed.body.kind], [200, 'removed']);
  assert.equal(await exists(path.join(ws, 'made', 'renamed.txt')), false);
  assert.equal(await readFile(path.join(instance.recovery, removed.body.recovery), 'utf8'), 'original', 'the copy is in recovery');
  assert.deepEqual(await call(instance, 'REMOVE', { path: '.env', hash: hash('SECRET=1\n') }), refused, 'locked name');
  assert.equal((await call(instance, 'REMOVE', { path: 'away/b.txt', hash: hash('outside\n') })).status, 400, 'real folder outside');
  assert.equal(await readFile(path.join(ws, '.env'), 'utf8'), 'SECRET=1\n');
  assert.equal(await readFile(path.join(outside, 'b.txt'), 'utf8'), 'outside\n');

  // Bad shapes.
  for (const [method, body] of [['PATCH', { path: 'taken.txt' }], ['PATCH', { path: 'taken.txt', to: 1 }], ['REMOVE', { path: 'taken.txt' }], ['POST', { path: 'x', folder: 'yes' }]]) {
    assert.equal((await call(instance, method, body)).status, 400, method + ' ' + JSON.stringify(body));
  }
  assert.equal(await readFile(path.join(ws, 'taken.txt'), 'utf8'), 'taken\n');
});
