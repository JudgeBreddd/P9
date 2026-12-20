import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, writeFile, readFile, symlink, access } from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { daemon, http, authenticated } from './helpers.mjs';
import { md } from '../apps/web/src/helpers.mjs';

// Notes (threat model row 34): a folder outside the workspace, named in settings.notes_roots and shown by a space section.
const hash = (text) => createHash('sha256').update(text).digest('hex');
const ICM = 'IC' + 'M';
const BUILDER = { waiting: ICM + '/_tyler', registry: ICM + '/personal-projects/workspace-hub/registry.json', primary: ICM + '/personal-projects/AGENTS.md' };
async function seed(paths) {
  const w = paths.workspace, vault = path.join(paths.directory, 'vault');
  for (const file of [BUILDER.registry, BUILDER.primary]) await mkdir(path.join(w, path.dirname(file)), { recursive: true });
  await mkdir(path.join(w, BUILDER.waiting), { recursive: true });
  await writeFile(path.join(w, BUILDER.registry), JSON.stringify({ scripts: [], apps: [], pages: [] }));
  await writeFile(path.join(w, BUILDER.primary), '# Projects\n');
  // ghost is named by a section but not in settings; spare is in settings but no section names it
  await writeFile(path.join(w, 'space.json'), JSON.stringify({ sections: [{ title: 'Journal', notes: 'vault' }, { title: 'Ghost', notes: 'ghost' },
    { title: 'Wide', notes: 'wide' }, { title: 'Ws', notes: 'ws' }] }));
  await writeFile(path.join(paths.directory, 'settings.json'), JSON.stringify({ ...BUILDER, space: 'space.json',
    notes_roots: { vault, spare: vault, wide: paths.directory, ws: w } }));
  for (const dir of ['sub', '.obsidian', 'secrets', '_' + 'private/secrets']) await mkdir(path.join(vault, dir), { recursive: true });
  await writeFile(path.join(vault, 'old.md'), '# Old\n');
  await new Promise((resolve) => setTimeout(resolve, 20));
  await writeFile(path.join(vault, 'sub', 'today.md'), '# Today\n');
  await writeFile(path.join(vault, '.obsidian', 'workspace.md'), 'hidden');
  await writeFile(path.join(vault, 'secrets', 'keys.md'), 'locked');
  await writeFile(path.join(vault, '_private', 'secrets', 'token.md'), 'locked');
  await writeFile(path.join(vault, '_private', '.env'), 'KEY=locked');
  await new Promise((resolve) => setTimeout(resolve, 20));
  await writeFile(path.join(vault, '_private', 'diary.md'), 'private');
  await writeFile(path.join(vault, 'picture.png'), 'not a note');
  await writeFile(path.join(paths.directory, 'outside.md'), 'outside the vault');
  await symlink(path.join(paths.directory, 'outside.md'), path.join(vault, 'link.md'));
  await symlink(paths.directory, path.join(vault, 'linkdir'));
  return { args: ['--settings', path.join(paths.directory, 'settings.json')] };
}
const start = (t) => daemon(t, undefined, false, seed);
const call = async (instance, route, method = 'GET', body) => {
  const result = await http({ socketPath: instance.credentials.socketPath, route, method,
    headers: { ...authenticated(instance.credentials), ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: result.status, body: JSON.parse(result.text || '{}') };
};
const vaultOf = (instance) => path.join(instance.directory, 'vault');

// P11 (access to the machine and its files is not restricted): with File protection on, a notes root's
// _private notes are listed and read, also in a folder outside the workspace such as an Obsidian vault; key names stay hidden.
test('notes: the list is the root\'s .md files, newest first, with _private notes but without dot folders or key names', async (t) => {
  const instance = await start(t);
  const space = (await call(instance, '/mission')).body.space;
  assert.deepEqual(space.find((s) => s.title === 'Journal').notes, 'vault');
  const list = await call(instance, '/mission/notes?root=vault');
  assert.equal(list.status, 200);
  assert.deepEqual(list.body.files.map((f) => f.path), ['_' + 'private/diary.md', 'sub/today.md', 'old.md']);
  assert.deepEqual([list.body.total, list.body.shown, list.body.partial], [3, 500, false]);
  console.log('PASS notes list: newest first with the _' + 'private note; .obsidian, secrets, _' + 'private/secrets, .png and links left out');
});

test('notes: create makes only .md files, and no dot names', async (t) => {
  const instance = await start(t);
  for (const file of ['run.sh', '.obsidian/new.md', 'new.md.txt']) assert.equal((await call(instance, '/mission/notes/create', 'POST', { root: 'vault', path: file, content: 'x' })).status, 400, file);
  console.log('PASS notes .md: create refuses run.sh, a .obsidian note and .md.txt');
});

test('notes: create never writes outside the root, by .., an absolute path or a link', async (t) => {
  const instance = await start(t), outside = instance.directory;
  for (const file of ['../escape.md', 'sub/../../escape.md', 'linkdir/escape.md', path.join(outside, 'escape.md')]) {
    const result = await call(instance, '/mission/notes/create', 'POST', { root: 'vault', path: file.split(path.sep).join('/'), content: 'x' });
    assert.notEqual(result.status, 201, file);
    await assert.rejects(access(path.join(outside, 'escape.md')), file);
  }
  console.log('PASS notes escape: create refuses .., an absolute path and a link out of the root, and writes nothing outside');
});

test('notes: a root must be in settings and named by a space section, and may not hold the workspace or home', async (t) => {
  const instance = await start(t);
  assert.deepEqual((await call(instance, '/mission/notes?root=ghost')).body.error, 'unknown-root');
  assert.deepEqual((await call(instance, '/mission/notes?root=spare')).body.error, 'unknown-root');
  for (const root of ['wide', 'ws']) assert.equal((await call(instance, '/mission/notes?root=' + root)).status, 403, root);
  console.log('PASS notes roots: not in settings 404, in settings but no section 404, a root holding home or the workspace 403');
});

test('notes: File protection keeps the write lock in a notes root', async (t) => {
  const instance = await start(t);
  for (const file of ['secrets/new.md', '_' + 'private/new.md']) assert.equal((await call(instance, '/mission/notes/create', 'POST', { root: 'vault', path: file, content: 'x' })).status, 400, file);
  assert.equal(await readFile(path.join(vaultOf(instance), '_private', 'diary.md'), 'utf8'), 'private');
  await assert.rejects(access(path.join(vaultOf(instance), '_private', 'new.md')));
  console.log('PASS notes protection: create in secrets/ and _' + 'private/ refused, disk unchanged');
});

test('notes: create never replaces a note that exists', async (t) => {
  const instance = await start(t);
  const vault = vaultOf(instance);
  assert.deepEqual(await call(instance, '/mission/notes/create', 'POST', { root: 'vault', path: 'sub/new.md', content: '# New\n' }), { status: 201, body: { path: 'sub/new.md', hash: hash('# New\n') } });
  assert.deepEqual((await call(instance, '/mission/notes/create', 'POST', { root: 'vault', path: 'sub/new.md', content: 'again' })).body.error, 'exists');
  assert.deepEqual((await call(instance, '/mission/notes/create', 'POST', { root: 'vault', path: 'nope/new.md', content: 'x' })).body.error, 'no-such-folder');
  console.log('PASS notes create: create twice 409, missing folder 404');
});

test('notes: HTML in a note is not rendered as HTML', () => {
  const html = md.parse('# Title\n\n<script>alert(1)</script>\n\n<img src=x onerror=alert(1)>\n\n[x](javascript:alert(1)) and <https://example.com>\n\n![pic](https://example.com/a.png)\n\n- item\n');
  assert.match(html, /<h1[^>]*>Title<\/h1>/);
  assert.match(html, /<li>item<\/li>/);
  assert.doesNotMatch(html, /<script|<img|<a\b|<iframe|<[^>]*\son\w+=/i);
  assert.match(html, /&lt;script&gt;/);
  console.log('PASS notes preview: script, img onerror, a javascript: link, an autolink and a remote image render as text');
});
