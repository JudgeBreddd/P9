import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, writeFile, readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { daemon, http, authenticated } from './helpers.mjs';

// Brain dump photos and PDFs (K9 phase 8): POST /mission/notes/attach {root, path, data} writes one new image or PDF
// directly in a section's quick_note folder; the type is the file's first bytes, never a replace, at most 8 MiB.
const SETTINGS = { primary: 'projects/AGENTS.md', registry: 'hub/registry.json', waiting: '_waiting', space: 'hub/space.json' };
const SPACE = { sections: [
  { title: 'Brain dump', quick_note: { root: 'vault', path: 'inbox' } },
  { title: 'Gone', quick_note: { root: 'vault', path: 'gone' } }] };

async function seed({ directory, workspace }) {
  for (const folder of ['projects', 'hub', '_waiting']) await mkdir(path.join(workspace, folder), { recursive: true });
  await writeFile(path.join(workspace, 'projects/AGENTS.md'), '# Projects\n');
  await writeFile(path.join(workspace, SETTINGS.registry), JSON.stringify({ scripts: [], apps: [], pages: [] }));
  await writeFile(path.join(workspace, SETTINGS.space), JSON.stringify(SPACE));
  const vault = path.join(directory, 'vault');
  for (const folder of ['inbox/sub', 'other']) await mkdir(path.join(vault, folder), { recursive: true });
  await writeFile(path.join(vault, 'inbox/taken.png'), 'the first one\n');
  await writeFile(path.join(directory, 'settings.json'), JSON.stringify({ ...SETTINGS, notes_roots: { vault } }));
  return { args: ['--settings', path.join(directory, 'settings.json')] };
}
const call = async (instance, body) => {
  const result = await http({ socketPath: instance.credentials.socketPath, route: '/mission/notes/attach', method: 'POST',
    headers: { ...authenticated(instance.credentials), 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return { status: result.status, body: JSON.parse(result.text || '{}') };
};
const b64 = (bytes) => Buffer.from(bytes).toString('base64');
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');
const PNG = Buffer.concat([Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex'), Buffer.alloc(40, 7)]);
const JPG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(40, 1)]);
const PDF = Buffer.from('%PDF-1.7\n1 0 obj << >> endobj\n%%EOF\n');
const HEIC = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypheic'), Buffer.alloc(30)]);

test('notes attach: a photo or PDF lands in the quick note folder, checked by its bytes, never replacing', async (t) => {
  const instance = await daemon(t, undefined, false, seed);
  const inbox = path.join(instance.directory, 'vault', 'inbox');

  for (const [name, bytes] of [['Receipt.png', PNG], ['IMG 0042.JPG', JPG], ['Lease.pdf', PDF], ['From phone.heic', HEIC]]) {
    const r = await call(instance, { root: 'vault', path: 'inbox/' + name, data: b64(bytes) });
    assert.deepEqual(r, { status: 201, body: { path: 'inbox/' + name, hash: sha(bytes) } }, name);
    assert.ok((await readFile(path.join(inbox, name))).equals(bytes), name + ' has the same bytes');
  }

  // Never replaces: the name is taken, the old file stays.
  let r = await call(instance, { root: 'vault', path: 'inbox/taken.png', data: b64(PNG) });
  assert.deepEqual([r.status, r.body.error], [409, 'exists']);
  assert.equal(await readFile(path.join(inbox, 'taken.png'), 'utf8'), 'the first one\n');

  // The type: a name P9 does not take, or bytes that are not what the name says.
  for (const [name, bytes, error] of [['notes.txt', Buffer.from('hello there, this is text'), 'unsupported-type'], ['run.exe', PNG, 'unsupported-type'],
    ['page.html', Buffer.from('<html><script>alert(1)</script></html>'), 'unsupported-type'], ['no-ending', PNG, 'unsupported-type'],
    ['fake.png', PDF, 'not-that-type'], ['fake.pdf', Buffer.from('<html><body>not a pdf</body></html>'), 'not-that-type'], ['tiny.png', Buffer.from('89504e47', 'hex'), 'not-that-type']]) {
    r = await call(instance, { root: 'vault', path: 'inbox/' + name, data: b64(bytes) });
    assert.deepEqual([r.status, r.body.error], [415, error], name);
  }

  // Size: over 8 MiB is refused before it is decoded or written.
  r = await call(instance, { root: 'vault', path: 'inbox/huge.pdf', data: 'A'.repeat(Math.ceil(8 * 1024 * 1024 / 3) * 4 + 4) });
  assert.deepEqual([r.status, r.body.error], [413, 'too-large']);

  // Refused: not base64, not the quick note folder, a subfolder, climbing out, a dot name, odd characters, extra or missing keys.
  for (const body of [
    { root: 'vault', path: 'inbox/x.png', data: 'not base64!' }, { root: 'vault', path: 'inbox/x.png', data: b64(PNG).slice(1) },
    { root: 'vault', path: 'other/x.png', data: b64(PNG) }, { root: 'vault', path: 'inbox/sub/x.png', data: b64(PNG) },
    { root: 'vault', path: 'inbox/../x.png', data: b64(PNG) }, { root: 'vault', path: '../x.png', data: b64(PNG) }, { root: 'vault', path: '/etc/x.png', data: b64(PNG) },
    { root: 'vault', path: 'inbox/.x.png', data: b64(PNG) }, { root: 'vault', path: 'inbox/a:b.png', data: b64(PNG) }, { root: 'vault', path: 'inbox/', data: b64(PNG) },
    { root: 'other', path: 'inbox/x.png', data: b64(PNG) }, { root: 'vault', path: 'inbox/x.png', data: b64(PNG), extra: 1 }, { root: 'vault', path: 'inbox/x.png' },
    { root: 'vault', path: 'inbox/x.png', data: 5 }, { root: 'vault', path: 'inbox/' + 'x'.repeat(100) + '.png', data: b64(PNG) }]) {
    r = await call(instance, body);
    assert.equal(r.status, 400, JSON.stringify(body).slice(0, 120) + ' ' + JSON.stringify(r.body));
  }

  // A quick note folder that is not there.
  r = await call(instance, { root: 'vault', path: 'gone/x.png', data: b64(PNG) });
  assert.deepEqual([r.status, r.body.error], [404, 'no-such-folder']);

  // Nothing else was written anywhere.
  assert.deepEqual((await readdir(inbox)).sort(), ['From phone.heic', 'IMG 0042.JPG', 'Lease.pdf', 'Receipt.png', 'sub', 'taken.png']);
  assert.deepEqual(await readdir(path.join(inbox, 'sub')), []);
  assert.deepEqual(await readdir(path.join(instance.directory, 'vault', 'other')), []);
  assert.deepEqual((await readdir(path.join(instance.directory, 'vault'))).sort(), ['inbox', 'other']);
});

test('notes attach: createFile still refuses a string that is not text, and takes a Buffer as it is', async (t) => {
  const { createFile } = await import('../packages/files/index.mjs');
  const { mkdtemp, rm } = await import('node:fs/promises');
  const os = await import('node:os');
  const root = await mkdtemp(path.join(os.tmpdir(), 'p9-attach-'));
  t.after(() => rm(root, { recursive: true }));
  await assert.rejects(createFile(root, 'a.md', 'x\0y'));
  await assert.rejects(createFile(root, 'b.md', 5), /invalid-save/);
  assert.equal((await createFile(root, 'c.png', PNG)).kind, 'created');
  assert.ok((await readFile(path.join(root, 'c.png'))).equals(PNG));
  await assert.rejects(createFile(root, 'c.png', PNG), (error) => error.code === 'EEXIST');
});
