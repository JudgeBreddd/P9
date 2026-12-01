import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, writeFile, readFile, readdir, symlink } from 'node:fs/promises';
import path from 'node:path';
import { daemon, http, authenticated } from './helpers.mjs';

// Mission folder archive (K9 phase 8): a folder list with archive moves one of its files into that subfolder, and back.
const SETTINGS = { primary: 'projects/AGENTS.md', registry: 'hub/registry.json', waiting: '_waiting', space: 'hub/space.json' };
const SPACE = { sections: [{ title: 'Ideas', folders: [
  { id: 'ideas', title: 'Ideas', path: 'ideas', pattern: '*.md', archive: '_archive' },
  { id: 'deep', title: 'Deep', path: 'ideas', pattern: '*.md', recursive: true, archive: '_archive' },
  { id: 'plain', title: 'Plain', path: 'ideas', pattern: '*.md' },
  { id: 'vault-ideas', title: 'Vault ideas', root: 'vault', pattern: '*.md', archive: 'old' }] }] };

async function seed({ directory, workspace }) {
  for (const folder of ['projects', 'hub', '_waiting', 'ideas/sub', 'outside']) await mkdir(path.join(workspace, folder), { recursive: true });
  await writeFile(path.join(workspace, 'projects/AGENTS.md'), '# Projects\n');
  await writeFile(path.join(workspace, SETTINGS.registry), JSON.stringify({ scripts: [], apps: [], pages: [] }));
  await writeFile(path.join(workspace, SETTINGS.space), JSON.stringify(SPACE));
  for (const name of ['a.md', 'b.md', 'twin.md', 'note.txt']) await writeFile(path.join(workspace, 'ideas', name), '# ' + name + '\n');
  await writeFile(path.join(workspace, 'ideas/sub/deep.md'), '# Deep\n');
  await writeFile(path.join(workspace, 'outside/x.md'), '# Outside\n');
  await symlink(path.join(workspace, 'outside/x.md'), path.join(workspace, 'ideas/link.md'));
  const vault = path.join(directory, 'vault');
  await mkdir(vault);
  await writeFile(path.join(vault, 'v.md'), '# V\n');
  await writeFile(path.join(directory, 'settings.json'), JSON.stringify({ ...SETTINGS, notes_roots: { vault } }));
  return { args: ['--settings', path.join(directory, 'settings.json')] };
}
const call = async (instance, route, method = 'GET', body) => {
  const result = await http({ socketPath: instance.credentials.socketPath, route, method,
    headers: { ...authenticated(instance.credentials), ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: result.status, body: JSON.parse(result.text || '{}') };
};
const archive = (instance, body) => call(instance, '/mission/folder/archive', 'POST', body);
const names = async (folder) => (await readdir(folder)).sort();

test('folder archive: moves one listed file into the archive folder and back, never over a name, nothing outside', async (t) => {
  const instance = await daemon(t, undefined, false, seed);
  const ideas = path.join(instance.workspace, 'ideas'), box = path.join(ideas, '_archive');
  const space = (await call(instance, '/mission')).body.space;
  assert.equal(space[0].folders.find((f) => f.id === 'ideas').archive, '_archive', 'the page learns which lists can archive');
  assert.equal(space[0].folders.find((f) => f.id === 'plain').archive, undefined);

  // Archive: the subfolder is made, the file moves, its text is the same, the list no longer has it.
  let r = await archive(instance, { id: 'ideas', path: 'ideas/a.md' });
  assert.deepEqual([r.status, r.body.path], [200, 'ideas/_archive/a.md']);
  assert.deepEqual(await names(box), ['a.md']);
  assert.equal(await readFile(path.join(box, 'a.md'), 'utf8'), '# a.md\n');
  assert.ok(!(await names(ideas)).includes('a.md'));
  assert.ok(!(await call(instance, '/mission/folder?id=ideas')).body.files.some((f) => f.path === 'ideas/a.md'));

  // Undo: back where it was.
  r = await archive(instance, { id: 'ideas', path: 'ideas/_archive/a.md', back: true });
  assert.deepEqual([r.status, r.body.path], [200, 'ideas/a.md']);
  assert.deepEqual(await names(box), []);
  assert.equal(await readFile(path.join(ideas, 'a.md'), 'utf8'), '# a.md\n');

  // Never replaces: a twin in the archive stays, the file stays, 409 both ways.
  await writeFile(path.join(box, 'twin.md'), 'the archived twin\n');
  assert.deepEqual((await archive(instance, { id: 'ideas', path: 'ideas/twin.md' })).status, 409);
  assert.equal(await readFile(path.join(box, 'twin.md'), 'utf8'), 'the archived twin\n');
  assert.equal(await readFile(path.join(ideas, 'twin.md'), 'utf8'), '# twin.md\n');
  assert.deepEqual((await archive(instance, { id: 'ideas', path: 'ideas/_archive/twin.md', back: true })).status, 409);
  assert.equal(await readFile(path.join(ideas, 'twin.md'), 'utf8'), '# twin.md\n');

  // Refused: outside the folder, climbing out, a subfolder file, another pattern, a dot name, a link, a list without archive.
  for (const body of [
    { id: 'ideas', path: 'outside/x.md' }, { id: 'ideas', path: 'ideas/../outside/x.md' }, { id: 'ideas', path: '/etc/passwd' },
    { id: 'deep', path: 'ideas/sub/deep.md' }, { id: 'ideas', path: 'ideas/note.txt' }, { id: 'ideas', path: 'ideas/.hidden.md' },
    { id: 'ideas', path: 'outside/x.md', back: true }, { id: 'ideas', path: 'ideas/b.md', back: true },
    { id: 'ideas', path: 'ideas/b.md', back: 'yes' }, { id: 'ideas', path: 'ideas/b.md', extra: 1 }, { id: '../x', path: 'ideas/b.md' }]) {
    r = await archive(instance, body);
    assert.equal(r.status, 400, JSON.stringify(body) + ' ' + JSON.stringify(r.body));
  }
  r = await archive(instance, { id: 'ideas', path: 'ideas/link.md' });
  assert.equal(r.status, 404, 'a link is not listed, so it is not archived');
  assert.equal(await readFile(path.join(instance.workspace, 'outside/x.md'), 'utf8'), '# Outside\n');
  assert.deepEqual([(await archive(instance, { id: 'plain', path: 'ideas/b.md' })).status, (await archive(instance, { id: 'gone', path: 'ideas/b.md' })).status], [403, 404]);
  assert.equal((await archive(instance, { id: 'ideas', path: 'ideas/missing.md' })).status, 404);
  assert.equal((await archive(instance, { id: 'ideas', path: 'ideas/_archive/missing.md', back: true })).status, 404);
  assert.deepEqual(await names(ideas), ['_archive', 'a.md', 'b.md', 'link.md', 'note.txt', 'sub', 'twin.md']);
  assert.deepEqual(await names(box), ['twin.md']);

  // A notes root works the same: the archive folder is inside the root.
  r = await archive(instance, { id: 'vault-ideas', path: 'v.md' });
  assert.deepEqual([r.status, r.body.path], [200, 'old/v.md']);
  assert.deepEqual(await names(path.join(instance.directory, 'vault', 'old')), ['v.md']);
  assert.deepEqual((await archive(instance, { id: 'vault-ideas', path: 'old/v.md', back: true })).body.path, 'v.md');
});

test('folder archive: the space check accepts a subfolder name only', async (t) => {
  const { FOLDER } = await import('../apps/server/mission-fields.mjs');
  for (const good of ['_archive', 'old', 'Archive 2026']) assert.ok(FOLDER.archive.check(good), good);
  for (const bad of ['', '.', '..', '.hidden', 'a/b', 'a\\b', '../x', 'C:', 'x'.repeat(65), 3, null]) assert.ok(!FOLDER.archive.check(bad), String(bad));
});
