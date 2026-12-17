import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, writeFile, readFile, readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { daemon, http, authenticated } from './helpers.mjs';
import { trashFor, topdirOf } from '../packages/files/index.mjs';

// Deletes go to the system trash (the freedesktop.org spec Dolphin, Nautilus and VS Code use): files/<name> with
// info/<name>.trashinfo. Delete permanently keeps nothing; with no trash to use, P9's recovery folder keeps it.
const hash = (text) => createHash('sha256').update(text).digest('hex');
const remove = async (instance, body) => {
  const result = await http({ socketPath: instance.credentials.socketPath, route: '/files/remove', method: 'POST',
    headers: { ...authenticated(instance.credentials), 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return { status: result.status, body: JSON.parse(result.text || '{}') };
};
const exists = (file) => stat(file).then(() => true, () => false);

test('trashFor: the home trash on the home drive, else the drive top\'s .Trash-<uid>', async () => {
  // A stubbed stat: /mnt/usb and below are device 2, everything else device 1.
  const statOf = async (p) => ({ dev: p === '/mnt/usb' || p.startsWith('/mnt/usb/') ? 2 : 1 });
  assert.equal(await topdirOf('/mnt/usb/a/b/c.txt', statOf), '/mnt/usb');
  assert.equal(await topdirOf('/users/me/c.txt', statOf), '/');
  assert.deepEqual(await trashFor('/users/me/docs/c.txt', { dataHome: '/users/me/.local/share', uid: 1000, statOf }), { dir: '/users/me/.local/share/Trash', home: true });
  assert.deepEqual(await trashFor('/mnt/usb/a/c.txt', { dataHome: '/users/me/.local/share', uid: 1000, statOf }), { dir: '/mnt/usb/.Trash-1000', home: false });
});

test('a delete goes to the system trash; a taken name gets .2; Delete permanently keeps nothing; a changed file is refused', { skip: process.platform !== 'linux', timeout: 60000 }, async (t) => {
  const instance = await daemon(t), ws = instance.workspace, trash = path.join(instance.directory, '.local', 'share', 'Trash');
  await writeFile(path.join(ws, 'a.txt'), 'one');
  await mkdir(path.join(ws, 'sub'));
  await writeFile(path.join(ws, 'sub', 'a.txt'), 'two');
  await writeFile(path.join(ws, 'b.txt'), 'gone');
  await writeFile(path.join(ws, 'c.txt'), 'kept');

  const first = await remove(instance, { path: 'a.txt', hash: hash('one') });
  assert.deepEqual([first.status, first.body.kind, first.body.where], [200, 'removed', 'trash'], JSON.stringify(first.body));
  assert.equal(await readFile(path.join(trash, 'files', 'a.txt'), 'utf8'), 'one');
  const info = await readFile(path.join(trash, 'info', 'a.txt.trashinfo'), 'utf8');
  assert.equal(info.split('\n')[1], 'Path=' + path.join(ws, 'a.txt').split('/').map(encodeURIComponent).join('/'));
  assert.equal(((await stat(path.join(trash, 'files'))).mode & 0o777), 0o700, 'the trash is the owner\'s only');

  const second = await remove(instance, { path: 'sub/a.txt', hash: hash('two') });
  assert.equal(second.body.where, 'trash');
  assert.equal(await readFile(path.join(trash, 'files', 'a.txt.2'), 'utf8'), 'two', 'a taken name gets .2');
  assert.match(await readFile(path.join(trash, 'info', 'a.txt.2.trashinfo'), 'utf8'), /\/sub\/a\.txt\n/);

  const recoveryBefore = await readdir(instance.recovery);
  assert.deepEqual(await remove(instance, { path: 'b.txt', hash: hash('gone'), permanent: true }), { status: 200, body: { kind: 'removed', where: 'gone' } });
  assert.equal(await exists(path.join(ws, 'b.txt')), false);
  assert.deepEqual((await readdir(path.join(trash, 'files'))).sort(), ['a.txt', 'a.txt.2'], 'not in the trash');
  assert.deepEqual(await readdir(instance.recovery), recoveryBefore, 'nor the recovery folder');

  assert.deepEqual(await remove(instance, { path: 'c.txt', hash: hash('other') }), { status: 409, body: { kind: 'changed' } });
  assert.deepEqual(await remove(instance, { path: 'c.txt', hash: hash('other'), permanent: true }), { status: 409, body: { kind: 'changed' } });
  assert.equal(await readFile(path.join(ws, 'c.txt'), 'utf8'), 'kept', 'a changed file stays');
  assert.deepEqual((await readdir(path.join(trash, 'files'))).sort(), ['a.txt', 'a.txt.2']);
  assert.deepEqual((await readdir(path.join(trash, 'info'))).sort(), ['a.txt.2.trashinfo', 'a.txt.trashinfo'], 'no stray .trashinfo');
  assert.equal((await remove(instance, { path: 'c.txt', hash: hash('kept'), permanent: 'yes' })).status, 400, 'permanent is true or absent');
});

test('with no system trash to use, a delete falls back to the recovery folder', { skip: process.platform !== 'linux', timeout: 60000 }, async (t) => {
  // XDG_DATA_HOME is a file: no trash can be made under it.
  const instance = await daemon(t, undefined, false, async (paths) => {
    await writeFile(path.join(paths.directory, 'data-file'), 'not a folder');
    return { env: { XDG_DATA_HOME: path.join(paths.directory, 'data-file') } };
  });
  await writeFile(path.join(instance.workspace, 'a.txt'), 'one');
  const removed = await remove(instance, { path: 'a.txt', hash: hash('one') });
  assert.deepEqual([removed.status, removed.body.kind, removed.body.where], [200, 'removed', 'recovery'], JSON.stringify(removed.body));
  assert.equal(await readFile(path.join(instance.recovery, removed.body.recovery), 'utf8'), 'one');
  assert.equal(await exists(path.join(instance.workspace, 'a.txt')), false);
});
