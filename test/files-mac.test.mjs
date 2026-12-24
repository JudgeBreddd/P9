// The Mac file guard (packages/files/darwin.mjs): what differs from Linux. files.test.mjs and save-faults.test.mjs run on a
// Mac as they are; this file has the calls themselves and a disk that opens "Docs" for "docs". Skips off a Mac.
import test from 'node:test';
import assert from 'node:assert/strict';
import { constants, readdirSync } from 'node:fs';
import { open, writeFile, readFile as diskRead, symlink, mkdir, readdir, stat, lstat, realpath } from 'node:fs/promises';
import path from 'node:path';
import { readFile, listDirectory, guardedSave, createFile, createDirectory, moveFile, removeFile, replaceFile, guardFolders, hash } from '../packages/files/index.mjs';
import { fixture } from './helpers.mjs';

const skip = process.platform !== 'darwin' && 'macOS only';
const FOLDER = constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW;
async function canonicalFixture() {
  const { workspace, recovery } = await fixture();
  return { workspace: await realpath(workspace), recovery: await realpath(recovery) };
}

test('Mac calls: a name opens, lists, links, moves and goes inside its folder\'s handle, with Node\'s numbers', { skip }, async () => {
  const { workspace } = await canonicalFixture();
  const { calls, at, where, list, renameNoReplace } = await import('../packages/files/darwin.mjs');
  const folder = await open(workspace, FOLDER), before = readdirSync('/dev/fd').length;
  try {
    assert.equal(await where(folder), workspace);
    const file = await calls.open(at(folder, 'new ✓.txt'), constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, 0o640);
    await file.writeFile('héllo');
    await file.sync();
    assert.equal(await where(file), path.join(workspace, 'new ✓.txt'));
    const mine = await calls.lstat(at(folder, 'new ✓.txt')), node = await lstat(path.join(workspace, 'new ✓.txt'));
    for (const key of ['dev', 'ino', 'mode', 'nlink', 'uid', 'size']) assert.equal(mine[key], node[key], key);
    assert.ok(Math.abs(mine.mtimeMs - node.mtimeMs) < 1);
    assert.equal(node.mode & 0o777, 0o640, 'the mode reached openat');
    await file.close();
    await assert.rejects(calls.open(at(folder, 'new ✓.txt'), constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, 0o640), { code: 'EEXIST' });
    await calls.mkdir(at(folder, 'sub'), 0o755);
    const sub = await calls.open(at(folder, 'sub'), FOLDER);
    assert.equal(await where(sub), path.join(workspace, 'sub'), 'a folder opens as one of Node\'s handles');
    assert.ok((await sub.stat()).isDirectory());
    await sub.sync();
    await calls.link(at(folder, 'new ✓.txt'), at(sub, 'two.txt'));
    await assert.rejects(renameNoReplace(folder, 'new ✓.txt', sub, 'two.txt'), { code: 'EEXIST' });
    await calls.unlink(at(sub, 'two.txt'));
    await renameNoReplace(folder, 'new ✓.txt', sub, 'two.txt');
    assert.deepEqual(await list(sub), ['two.txt']);
    assert.deepEqual(await list(sub), ['two.txt'], 'a second listing starts at the first name again');
    await symlink('note.txt', path.join(workspace, 'link'));
    await assert.rejects(calls.open(at(folder, 'link'), constants.O_RDONLY | constants.O_NOFOLLOW), { code: 'ELOOP' });
    await assert.rejects(calls.lstat(at(folder, 'missing')), { code: 'ENOENT' });
    for (const bad of ['sub/two.txt', '..', '', 'a\0b']) await assert.rejects(calls.lstat(at(folder, bad)), /unsafe-path/);
    await sub.close();
    assert.equal(readdirSync('/dev/fd').length, before, 'every handle is closed again');
  } finally { await folder.close(); }
});

test('Mac listing: 3,000 names come back whole, and match Node\'s own', { skip }, async () => {
  const { workspace } = await canonicalFixture();
  await mkdir(path.join(workspace, 'many'));
  for (let i = 0; i < 3000; i += 100) await Promise.all(Array.from({ length: 100 }, (_, n) => writeFile(path.join(workspace, 'many', `file ${i + n} é.txt`), '')));
  const names = (await listDirectory(workspace, 'many')).map((entry) => entry.name);
  assert.deepEqual(names.sort(), (await readdir(path.join(workspace, 'many'))).sort());
});

test('Mac file boundary: a path in another case is refused, never a way round P9\'s own folders', { skip }, async (t) => {
  const { workspace, recovery } = await canonicalFixture();
  await mkdir(path.join(workspace, 'Docs'));
  await writeFile(path.join(workspace, 'Docs', 'a.txt'), 'original');
  if (!await stat(path.join(workspace, 'docs')).catch(() => null)) return t.skip('this disk tells cases apart');
  const changed = { message: 'path-changed' };
  await assert.rejects(readFile(workspace, 'docs/a.txt'), changed);
  await assert.rejects(readFile(workspace, 'Docs/A.txt'), changed);
  await assert.rejects(listDirectory(workspace, 'docs'), changed);
  await assert.rejects(createFile(workspace, 'docs/b.txt', 'x'), changed);
  await assert.rejects(createDirectory(workspace, 'docs/b'), changed);
  await assert.rejects(moveFile(workspace, 'note.txt', 'docs/note.txt'), changed);
  await assert.rejects(removeFile(workspace, 'docs/a.txt', hash('original'), recovery, 't'), changed);
  await assert.rejects(replaceFile(workspace, 'docs/b.txt', path.join(workspace, 'note.txt'), null, recovery, 't'), changed);
  assert.equal((await guardedSave(workspace, 'docs/a.txt', hash('original'), 'mine', recovery)).kind, 'conflict');
  assert.deepEqual(await readdir(path.join(workspace, 'Docs')), ['a.txt']);
  assert.equal(await diskRead(path.join(workspace, 'Docs', 'a.txt'), 'utf8'), 'original');
  guardFolders(path.join(workspace, 'Docs'));
  await assert.rejects(readFile(workspace, 'Docs/a.txt'), { message: 'private-folder' });
  await assert.rejects(createFile(workspace, 'docs/b.txt', 'x'), changed);
});
