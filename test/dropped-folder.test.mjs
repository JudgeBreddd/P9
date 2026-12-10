// Row 100 (Part 2 PR 3c): main's check on a folder dropped on a /next chat (apps/desktop/dropped-folder.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, symlink, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { droppedFolder } from '../apps/desktop/dropped-folder.mjs';

test('a dropped folder comes back with its path; a file, a missing path, no path and Server mode are refused', async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'p9-dropped-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'a.txt'), link = path.join(dir, 'link');
  await writeFile(file, 'x');
  await symlink(dir, link);
  assert.deepEqual(await droppedFolder(dir, false), { path: dir, name: path.basename(dir) });
  assert.deepEqual(await droppedFolder(link, false), { path: link, name: 'link' }, 'a link to a folder is the folder');
  assert.deepEqual(await droppedFolder(file, false), { error: 'not-folder' });
  assert.deepEqual(await droppedFolder(path.join(dir, 'gone'), false), { error: 'missing' });
  for (const p of ['', 'rel/dir', `${dir}\0x`, `${dir}\nx`, `${dir}\rx`, 7, undefined]) assert.deepEqual(await droppedFolder(p, false), { error: 'no-path' }, String(p));
  assert.deepEqual(await droppedFolder(dir, true), { error: 'remote' }, 'Server mode: refused before the path is looked at');
});
