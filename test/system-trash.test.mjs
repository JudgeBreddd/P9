import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, writeFile, readFile, readdir, stat, chmod, mkdtemp, rm, symlink } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { daemon, http, authenticated } from './helpers.mjs';
import { trashFor, topdirOf, intoTrash, openTrash } from '../packages/files/index.mjs';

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

test('a failed move takes its .trashinfo back; a .Trash-<uid> that is a link, a file or not this user\'s is not used', { skip: process.platform !== 'linux' }, async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'p9-trash-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const trash = { files: path.join(dir, 'files'), info: path.join(dir, 'info') };
  await mkdir(trash.files); await mkdir(trash.info);
  // The first name is taken (EEXIST: the next name is tried), the second move is refused (EACCES: thrown).
  const tried = [];
  const move = async (_, name) => { tried.push(name); throw Object.assign(new Error('refused'), { code: tried.length === 1 ? 'EEXIST' : 'EACCES' }); };
  await assert.rejects(intoTrash('/users/me/a.txt', trash, move), { code: 'EACCES' });
  assert.deepEqual(tried, ['a.txt', 'a.txt.2']);
  assert.deepEqual(await readdir(trash.info), [], 'each .trashinfo taken back');

  // A drive's own trash: everything under drive/ is device 2, the home folder device 1.
  const drive = path.join(dir, 'drive'), dataHome = path.join(dir, 'home'), uid = process.getuid();
  await mkdir(drive); await mkdir(dataHome);
  const statOf = async (p) => ({ dev: p === drive || p.startsWith(drive + '/') ? 2 : 1 });
  const item = path.join(drive, 'a.txt');
  assert.deepEqual(await openTrash(item, { dataHome, statOf }), { files: path.join(drive, '.Trash-' + uid, 'files'), info: path.join(drive, '.Trash-' + uid, 'info') }, 'made when missing');
  await rm(path.join(drive, '.Trash-' + uid), { recursive: true });
  await mkdir(path.join(dir, 'elsewhere'));
  await symlink(path.join(dir, 'elsewhere'), path.join(drive, '.Trash-' + uid));
  await assert.rejects(openTrash(item, { dataHome, statOf }), { code: 'EACCES' }, 'a link');
  assert.deepEqual(await readdir(path.join(dir, 'elsewhere')), [], 'nothing made through the link');
  await rm(path.join(drive, '.Trash-' + uid));
  await writeFile(path.join(drive, '.Trash-' + uid), 'a file');
  await assert.rejects(openTrash(item, { dataHome, statOf }), { code: 'EACCES' }, 'a file');
  // Another user's: the folder is ours, so asking as uid + 1 sees it owned by someone else.
  await mkdir(path.join(drive, '.Trash-' + (uid + 1)));
  await assert.rejects(openTrash(item, { dataHome, statOf, uid: uid + 1 }), { code: 'EACCES' }, 'another user\'s');
});

test('a delete whose trash refuses the move lands in the recovery folder, with no .trashinfo left', { skip: process.platform !== 'linux' || process.getuid() === 0, timeout: 60000 }, async (t) => {
  const instance = await daemon(t), trash = path.join(instance.directory, '.local', 'share', 'Trash');
  await writeFile(path.join(instance.workspace, 'seed.txt'), 'seed');
  assert.equal((await remove(instance, { path: 'seed.txt', hash: hash('seed') })).body.where, 'trash');
  await chmod(path.join(trash, 'files'), 0o555);
  t.after(() => chmod(path.join(trash, 'files'), 0o700));
  await writeFile(path.join(instance.workspace, 'a.txt'), 'one');
  const removed = await remove(instance, { path: 'a.txt', hash: hash('one') });
  assert.deepEqual([removed.status, removed.body.kind, removed.body.where], [200, 'removed', 'recovery'], JSON.stringify(removed.body));
  assert.equal(await readFile(path.resolve(instance.recovery, removed.body.recovery), 'utf8'), 'one');
  assert.deepEqual(await readdir(path.join(trash, 'info')), ['seed.txt.trashinfo'], 'the failed move\'s .trashinfo taken back');
  await chmod(path.join(trash, 'files'), 0o700);
});

test('Delete permanently of a folder that rm cannot finish: the folder has left its place, and the reply says where the rest is', { skip: process.platform !== 'linux' || process.getuid() === 0, timeout: 60000 }, async (t) => {
  // Run as root, chmod cannot make rm fail, so the test skips there.
  // A folder deletes only in an opened folder (Dev Focus's Open Folder), not in the workspace.
  const instance = await daemon(t), outside = path.join(instance.directory, 'outside'), box = path.join(outside, 'box');
  await mkdir(path.join(box, 'locked'), { recursive: true });
  const opened = await http({ socketPath: instance.credentials.socketPath, route: '/dev/root', method: 'POST',
    headers: { ...authenticated(instance.credentials), 'content-type': 'application/json' }, body: JSON.stringify({ path: outside }) });
  const root = JSON.parse(opened.text).root;
  await writeFile(path.join(box, 'locked', 'f.txt'), 'f');
  await writeFile(path.join(box, 'g.txt'), 'g');
  await chmod(path.join(box, 'locked'), 0o555);
  let left;
  t.after(() => left && chmod(path.join(left, 'locked'), 0o755));
  const removed = await remove(instance, { path: 'box', folder: true, permanent: true, root });
  assert.deepEqual([removed.status, removed.body.kind, removed.body.where], [200, 'removed', 'recovery'], JSON.stringify(removed.body));
  left = path.resolve(instance.recovery, removed.body.recovery);
  assert.equal(await exists(box), false, 'the folder has left its place');
  assert.equal(await readFile(path.join(left, 'locked', 'f.txt'), 'utf8'), 'f', 'what rm could not remove is in the recovery folder');
  await chmod(path.join(left, 'locked'), 0o755);
});
