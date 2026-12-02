import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, writeFile, readFile, readdir, stat, symlink, realpath } from 'node:fs/promises';
import path from 'node:path';
import { daemon, http, authenticated } from './helpers.mjs';

// Quick note files: POST /mission/notes/attach {root, path, data} writes one new file of any type directly
// in a section's quick_note folder, as its bytes, never a replace, never executable, at most 8 MiB.
const SETTINGS = { primary: 'projects/AGENTS.md', registry: 'hub/registry.json', waiting: '_waiting', space: 'hub/space.json' };
const SPACE = { sections: [
  { title: 'Brain dump', quick_note: { root: 'vault', path: 'inbox' } },
  { title: 'Gone', quick_note: { root: 'vault', path: 'gone' } },
  { title: 'Linked', quick_note: { root: 'linked', path: 'inbox' } }] };

async function seed({ directory, workspace }) {
  for (const folder of ['projects', 'hub', '_waiting']) await mkdir(path.join(workspace, folder), { recursive: true });
  await writeFile(path.join(workspace, 'projects/AGENTS.md'), '# Projects\n');
  await writeFile(path.join(workspace, SETTINGS.registry), JSON.stringify({ scripts: [], apps: [], pages: [] }));
  await writeFile(path.join(workspace, SETTINGS.space), JSON.stringify(SPACE));
  // As allow_folder saves it: the real path (the Windows runner's temp folder is a short 8.3 path, and a write root must
  // be its own real path).
  const vault = path.join(await realpath(directory), 'vault');
  for (const folder of ['inbox/sub', 'other']) await mkdir(path.join(vault, folder), { recursive: true });
  await writeFile(path.join(vault, 'inbox/taken.png'), 'the first one\n');
  await symlink(vault, path.join(directory, 'linked'));
  await writeFile(path.join(directory, 'settings.json'), JSON.stringify({ ...SETTINGS, notes_roots: { vault, linked: path.join(directory, 'linked') } }));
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

test('notes attach: any file lands in the quick note folder as its bytes, never replacing', async (t) => {
  const instance = await daemon(t, undefined, false, seed);
  const inbox = path.join(instance.directory, 'vault', 'inbox');

  // Any type, as it is: photos, PDFs, documents, archives, scripts, a page, no ending, a name that says one type and holds another.
  const KEPT = [['Receipt.png', PNG], ['IMG 0042.JPG', JPG], ['Lease.pdf', PDF], ['From phone.heic', HEIC],
    ['notes.txt', Buffer.from('hello there, this is text')], ['lease.docx', Buffer.from('PK\x03\x04 word file')],
    ['backup.tar.gz', Buffer.from([0x1f, 0x8b, 8, 0, 1, 2, 3])], ['run.exe', Buffer.from('MZ\x90\x00')], ['setup.sh', Buffer.from('#!/bin/sh\necho hi\n')],
    ['page.html', Buffer.from('<html><script>alert(1)</script></html>')], ['no-ending', PNG], ['fake.png', PDF], ['one.bin', Buffer.from([0])], ['console.txt', Buffer.from('a device name inside a longer name is fine')]];
  for (const [name, bytes] of KEPT) {
    const r = await call(instance, { root: 'vault', path: 'inbox/' + name, data: b64(bytes) });
    assert.deepEqual(r, { status: 201, body: { path: 'inbox/' + name, hash: sha(bytes) } }, name);
    assert.ok((await readFile(path.join(inbox, name))).equals(bytes), name + ' has the same bytes');
    if (process.platform !== 'win32') assert.equal((await stat(path.join(inbox, name))).mode & 0o111, 0, name + ' is not executable');
  }

  // Never replaces: the name is taken, the old file stays.
  let r = await call(instance, { root: 'vault', path: 'inbox/taken.png', data: b64(PNG) });
  assert.deepEqual([r.status, r.body.error], [409, 'exists']);
  assert.equal(await readFile(path.join(inbox, 'taken.png'), 'utf8'), 'the first one\n');

  // Names Windows keeps for devices or cannot open (any case, with or without an ending), and names ending in a dot or space.
  for (const name of ['CON', 'nul.txt', 'Aux.pdf', 'com1', 'CONIN$', 'conout$.txt', 'LPT9.png', 'x.', 'x ', 'report.pdf.', 'con .txt', 'NUL  .tar.gz', 'line\nbreak.png', 'tab\there.png']) {
    r = await call(instance, { root: 'vault', path: 'inbox/' + name, data: b64(PNG) });
    assert.deepEqual([r.status, r.body.error], [400, 'request-refused'], name);
  }

  // Size: over 8 MiB is refused before it is decoded or written.
  r = await call(instance, { root: 'vault', path: 'inbox/huge.pdf', data: 'A'.repeat(Math.ceil(8 * 1024 * 1024 / 3) * 4 + 4) });
  assert.deepEqual([r.status, r.body.error], [413, 'too-large']);
  // Review #659 5: the route's own body limit stops a larger body before it is read as JSON (not the 12 MiB message limit).
  const raw = await http({ socketPath: instance.credentials.socketPath, route: '/mission/notes/attach', method: 'POST',
    // The size is declared and only a byte sent: the limit refuses on the header, before reading, so the test never writes
    // into a socket the server already closed (EPIPE, dev space 2026-12-02).
    headers: { ...authenticated(instance.credentials), 'content-type': 'application/json', 'content-length': String(Math.ceil(8 * 1024 * 1024 / 3) * 4 + 8192) }, body: 'x' });
  assert.equal(raw.status, 413, raw.text.slice(0, 200));
  // Round 2: the attach cap is picked before the 12 MiB message limit and the operation ledger read the body, so a body
  // past both gets the attach route's own refusal, not the message limit's.
  const past = await http({ socketPath: instance.credentials.socketPath, route: '/mission/notes/attach', method: 'POST',
    headers: { ...authenticated(instance.credentials), 'content-type': 'application/json', 'content-length': String(13 * 1024 * 1024) }, body: 'x' });
  assert.deepEqual([past.status, JSON.parse(past.text).error], [413, 'too-large'], past.text.slice(0, 200));

  // Review #659 2: a root saved as a link to another folder takes no new file, though it still lists.
  r = await call(instance, { root: 'linked', path: 'inbox/via-link.png', data: b64(PNG) });
  assert.deepEqual([r.status, r.body.error], [403, 'root-refused']);
  await assert.rejects(stat(path.join(instance.directory, 'vault/inbox/via-link.png')));

  // Refused: empty, not base64, not the quick note folder, a subfolder, climbing out, a dot name, odd characters, extra or missing keys.
  for (const body of [
    { root: 'vault', path: 'inbox/empty.txt', data: '' }, { root: 'vault', path: 'inbox/x.png', data: 'not base64!' }, { root: 'vault', path: 'inbox/x.png', data: b64(PNG).slice(1) },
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
  assert.deepEqual((await readdir(inbox)).sort(), [...KEPT.map(([name]) => name), 'sub', 'taken.png'].sort());
  assert.deepEqual(await readdir(path.join(inbox, 'sub')), []);
  assert.deepEqual(await readdir(path.join(instance.directory, 'vault', 'other')), []);
  assert.deepEqual((await readdir(path.join(instance.directory, 'vault'))).sort(), ['inbox', 'other']);
});

test('notes attach: createFile still refuses a string that is not text, and takes a Buffer as it is', async (t) => {
  const { createFile } = await import('../packages/files/index.mjs');
  const { mkdtemp, rm, realpath } = await import('node:fs/promises');
  const os = await import('node:os');
  // realpath: the Windows runner's temp folder is a short (8.3) path, and createFile refuses a root that is not canonical.
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'p9-attach-')));
  t.after(() => rm(root, { recursive: true }));
  await assert.rejects(createFile(root, 'a.md', 'x\0y'));
  await assert.rejects(createFile(root, 'b.md', 5), /invalid-save/);
  assert.equal((await createFile(root, 'c.png', PNG)).kind, 'created');
  assert.ok((await readFile(path.join(root, 'c.png'))).equals(PNG));
  await assert.rejects(createFile(root, 'c.png', PNG), (error) => error.code === 'EEXIST');
});
