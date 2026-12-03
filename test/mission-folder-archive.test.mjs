import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, writeFile, readFile, readdir, symlink, realpath } from 'node:fs/promises';
import path from 'node:path';
import { daemon, http, authenticated } from './helpers.mjs';

// Mission folder archive: a folder list with archive moves one of its files into that subfolder, and back.
const SETTINGS = { primary: 'projects/AGENTS.md', registry: 'hub/registry.json', waiting: '_waiting', space: 'hub/space.json' };
const SPACE = { sections: [{ title: 'Ideas', folders: [
  { id: 'ideas', title: 'Ideas', path: 'ideas', pattern: '*.md', archive: '_archive' },
  { id: 'deep', title: 'Deep', path: 'ideas', pattern: '*.md', recursive: true, archive: '_archive' },
  { id: 'plain', title: 'Plain', path: 'ideas', pattern: '*.md' },
  { id: 'vault-ideas', title: 'Vault ideas', root: 'vault', pattern: '*.md', archive: 'old' },
  { id: 'matched', title: 'Matched', path: 'ideas', pattern: '*.md', match: 'status: idea', archive: '_archive' },
  { id: 'hub', title: 'Hub', path: 'hub', pattern: '*.json', archive: '_archive' },
  { id: 'linked', title: 'Linked', root: 'linked', pattern: '*.md', archive: 'old' },
  { id: 'kept', title: 'Kept', root: 'kept', pattern: '*.md', archive: 'old' }] }] };

async function seed({ directory, workspace }) {
  for (const folder of ['projects', 'hub', '_waiting', 'ideas/sub', 'outside']) await mkdir(path.join(workspace, folder), { recursive: true });
  await writeFile(path.join(workspace, 'projects/AGENTS.md'), '# Projects\n');
  await writeFile(path.join(workspace, SETTINGS.registry), JSON.stringify({ scripts: [], apps: [], pages: [] }));
  await writeFile(path.join(workspace, SETTINGS.space), JSON.stringify(SPACE));
  for (const name of ['a.md', 'b.md', 'twin.md', 'note.txt']) await writeFile(path.join(workspace, 'ideas', name), '# ' + name + '\n');
  await writeFile(path.join(workspace, 'ideas/sub/deep.md'), '# Deep\n');
  await writeFile(path.join(workspace, 'outside/x.md'), '# Outside\n');
  await symlink(path.join(workspace, 'outside/x.md'), path.join(workspace, 'ideas/link.md'));
  // The roots as allow_folder saves them: real paths (the Windows runner's temp folder is a short 8.3 path, and a write
  // root must be its own real path).
  const real = await realpath(directory);
  const vault = path.join(real, 'vault');
  await mkdir(vault);
  await writeFile(path.join(vault, 'v.md'), '# V\n');
  await symlink(vault, path.join(directory, 'linked'));
  const kept = path.join(real, '_private');
  await mkdir(kept);
  await writeFile(path.join(kept, 'k.md'), '# K\n');
  await writeFile(path.join(workspace, 'ideas/m.md'), '# M\nstatus: idea\n');
  await writeFile(path.join(directory, 'settings.json'), JSON.stringify({ ...SETTINGS, notes_roots: { vault, linked: path.join(directory, 'linked'), kept } }));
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
  assert.deepEqual(await names(ideas), ['_archive', 'a.md', 'b.md', 'link.md', 'm.md', 'note.txt', 'sub', 'twin.md']);
  assert.deepEqual(await names(box), ['twin.md']);

  // A notes root works the same: the archive folder is inside the root.
  r = await archive(instance, { id: 'vault-ideas', path: 'v.md' });
  assert.deepEqual([r.status, r.body.path], [200, 'old/v.md']);
  assert.deepEqual(await names(path.join(instance.directory, 'vault', 'old')), ['v.md']);
  assert.deepEqual((await archive(instance, { id: 'vault-ideas', path: 'old/v.md', back: true })).body.path, 'v.md');

  // A recursive list does not walk its own archive folder: the archived file leaves the list and the count drops.
  const deep = async () => (await call(instance, '/mission/folder?id=deep')).body;
  const before = await deep();
  assert.ok(before.files.some((f) => f.path === 'ideas/sub/deep.md'), 'subfolders are still walked');
  r = await archive(instance, { id: 'deep', path: 'ideas/b.md' });
  assert.deepEqual([r.status, r.body.path], [200, 'ideas/_archive/b.md']);
  const after = await deep();
  assert.ok(!after.files.some((f) => f.path.includes('_archive')), JSON.stringify(after.files.map((f) => f.path)));
  assert.equal(after.total, before.total - 1);
  assert.equal((await archive(instance, { id: 'deep', path: 'ideas/_archive/b.md', back: true })).status, 200);

  // Review #659 7: only files directly in the folder carry archive: true, and only those archive.
  assert.ok(after.files.filter((f) => f.path.startsWith('ideas/sub/')).every((f) => !f.archive), 'a nested file shows no Archive');
  assert.ok(after.files.filter((f) => !f.path.slice(6).includes('/')).every((f) => f.archive === true));
  assert.equal((await archive(instance, { id: 'deep', path: 'ideas/sub/deep.md' })).status, 400);

  // Undo passes the list's own filter: a file in the archive without the match line does not come back through it.
  r = await archive(instance, { id: 'matched', path: 'ideas/m.md' });
  assert.deepEqual([r.status, r.body.path], [200, 'ideas/_archive/m.md']);
  await writeFile(path.join(box, 'stray.md'), '# no match line\n');
  assert.equal((await archive(instance, { id: 'matched', path: 'ideas/_archive/stray.md', back: true })).status, 404);
  assert.ok((await names(box)).includes('stray.md'));
  assert.equal((await archive(instance, { id: 'matched', path: 'ideas/_archive/m.md', back: true })).status, 200);
  assert.equal((await archive(instance, { id: 'matched', path: 'ideas/b.md' })).status, 404, 'b.md is not in the matched list');

  // Review #659 4: with File protection on, the space and registry never move, even when a list shows them.
  r = await archive(instance, { id: 'hub', path: 'hub/space.json' });
  assert.deepEqual([r.status, r.body.error], [403, 'registry-read-only']);
  assert.ok((await names(path.join(instance.workspace, 'hub'))).includes('space.json'));

  // Review #659 2: a root saved as a link, or one named like a folder File protection keeps, lists but takes no write.
  assert.equal((await call(instance, '/mission/folder?id=linked')).status, 200);
  assert.deepEqual((await archive(instance, { id: 'linked', path: 'v.md' })).status, 403);
  assert.deepEqual((await archive(instance, { id: 'kept', path: 'k.md' })).status, 403);
  assert.deepEqual(await names(path.join(instance.directory, 'vault')), ['old', 'v.md']);
  assert.deepEqual(await names(path.join(instance.directory, '_private')), ['k.md']);

  // Any size moves: a 3 MiB file is over the 2 MiB read limit, and a move reads no bytes.
  const big = Buffer.alloc(3 * 1024 * 1024, 120);
  await writeFile(path.join(ideas, 'big.md'), big);
  r = await archive(instance, { id: 'ideas', path: 'ideas/big.md' });
  assert.deepEqual([r.status, r.body.path], [200, 'ideas/_archive/big.md']);
  assert.ok((await readFile(path.join(box, 'big.md'))).equals(big));
  assert.equal((await archive(instance, { id: 'ideas', path: 'ideas/_archive/big.md', back: true })).status, 200);
  assert.ok((await readFile(path.join(ideas, 'big.md'))).equals(big));
});

// Review #659 round 3: Windows names are case-insensitive. With _archive configured and _Archive already on disk, the file
// moves into _Archive, Undo with the path the archive returned brings it back, and a recursive list does not show it.
test('folder archive: a mixed-case archive folder archives, undoes and stays out of the list on Windows', { skip: process.platform !== 'win32' && 'NTFS case rules' }, async (t) => {
  const instance = await daemon(t, undefined, false, seed);
  const ideas = path.join(instance.workspace, 'ideas');
  await mkdir(path.join(ideas, '_Archive'));
  let r = await archive(instance, { id: 'deep', path: 'ideas/a.md' });
  assert.deepEqual([r.status, r.body.path], [200, 'ideas/_Archive/a.md'], 'the path returned is the folder as it is spelled on disk');
  assert.deepEqual(await names(path.join(ideas, '_Archive')), ['a.md']);
  const listed = (await call(instance, '/mission/folder?id=deep')).body.files.map((f) => f.path);
  assert.ok(!listed.some((p) => p.toLowerCase().includes('_archive')), JSON.stringify(listed));
  r = await archive(instance, { id: 'deep', path: r.body.path, back: true });
  assert.deepEqual([r.status, r.body.path], [200, 'ideas/a.md']);
  assert.deepEqual(await names(path.join(ideas, '_Archive')), []);
  assert.equal(await readFile(path.join(ideas, 'a.md'), 'utf8'), '# a.md\n');
  // A list with a match line reads the archived file before Undo: it reads it where it is.
  r = await archive(instance, { id: 'matched', path: 'ideas/m.md' });
  assert.deepEqual([r.status, r.body.path], [200, 'ideas/_Archive/m.md']);
  assert.deepEqual((await archive(instance, { id: 'matched', path: r.body.path, back: true })).status, 200);
  // Undo names the folder exactly: another spelling of it is 404, and the file stays archived.
  assert.equal((await archive(instance, { id: 'ideas', path: 'ideas/b.md' })).status, 200);
  assert.equal((await archive(instance, { id: 'ideas', path: 'ideas/_archive/b.md', back: true })).status, 404);
  assert.equal((await archive(instance, { id: 'ideas', path: 'ideas/_Archive/b.md', back: true })).status, 200);
  assert.deepEqual(await names(path.join(ideas, '_Archive')), []);
});

// A source folder that cannot lose a name (read-only) while the archive folder can gain one: the move is undone, so the file
// is not left with two links. POSIX modes only, and root ignores them.
test('folder archive: a failed move leaves one file, in its old place', { skip: (process.platform === 'win32' || process.getuid?.() === 0) && 'POSIX modes, not root' }, async (t) => {
  const { chmod, stat } = await import('node:fs/promises');
  const instance = await daemon(t, undefined, false, seed);
  const ideas = path.join(instance.workspace, 'ideas'), box = path.join(ideas, '_archive');
  await mkdir(box);
  await chmod(ideas, 0o555);
  t.after(() => chmod(ideas, 0o755));
  const r = await archive(instance, { id: 'ideas', path: 'ideas/a.md' });
  assert.equal(r.status, 403, JSON.stringify(r.body));
  await chmod(ideas, 0o755);
  assert.deepEqual(await names(box), [], 'the new link was taken away');
  assert.equal((await stat(path.join(ideas, 'a.md'))).nlink, 1);
  assert.equal((await call(instance, '/mission/folder/file?' + new URLSearchParams({ id: 'ideas', path: 'ideas/a.md' }))).status, 200, 'it still opens');
});

test('folder archive: the space check accepts a subfolder name only', async (t) => {
  const { FOLDER } = await import('../apps/server/mission-fields.mjs');
  for (const good of ['_archive', 'old', 'Archive 2026', 'console']) assert.ok(FOLDER.archive.check(good), good);
  for (const bad of ['', '.', '..', '.hidden', 'a/b', 'a\\b', '../x', 'C:', 'x'.repeat(65), 3, null,
    'aux', 'NUL.d', 'com1 ', 'old.', 'old ', 'old\nfiles', 'tab\tname', '_private', 'Secrets']) assert.ok(!FOLDER.archive.check(bad), JSON.stringify(bad));
});
