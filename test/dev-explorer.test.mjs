import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, writeFile, readFile, symlink, stat, readdir, link, chmod, realpath } from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { daemon, http, authenticated, ledgerPath } from './helpers.mjs';
import { MAX_BYTES } from '../packages/protocol/index.mjs';
import { explorerWords } from '../apps/desktop/dev-folder.mjs';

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
  // A locked name's refusal names it (body.locked), and the explorer says which name and which setting.
  const lockedBy = (locked) => ({ status: 400, body: { error: 'request-refused', locked } });
  assert.equal(explorerWords('request-refused', '_private'), '"_private" is a name File protection locks (_private, .env files, .git, secrets); File protection is in Settings, Security');
  assert.equal(explorerWords('request-refused'), 'a locked name, a link, or a folder outside this one');

  // New Folder.
  assert.deepEqual(await call(instance, 'POST', { path: 'made', folder: true }), { status: 201, body: { kind: 'created' } });
  assert.ok((await stat(path.join(ws, 'made'))).isDirectory());
  assert.deepEqual(await call(instance, 'POST', { path: 'made', folder: true }), { status: 409, body: { error: 'file-exists' } }, 'never over a name');
  assert.deepEqual(await call(instance, 'POST', { path: '.git', folder: true }), lockedBy('.git'), 'locked name');
  assert.deepEqual(await call(instance, 'POST', { path: 'made/.git', folder: true }), lockedBy('.git'), 'locked name in a folder');
  assert.equal((await call(instance, 'POST', { path: 'away/sub', folder: true })).status, 400, 'real folder outside');
  assert.deepEqual(await readdir(outside), ['b.txt']);

  // Rename (and move into another folder of the workspace).
  assert.deepEqual(await call(instance, 'PATCH', { path: 'note.txt', to: 'made/renamed.txt' }), { status: 200, body: { kind: 'moved' } });
  assert.equal(await readFile(path.join(ws, 'made', 'renamed.txt'), 'utf8'), 'original');
  assert.equal(await exists(path.join(ws, 'note.txt')), false);
  assert.deepEqual(await call(instance, 'PATCH', { path: 'made/renamed.txt', to: 'taken.txt' }), { status: 409, body: { error: 'file-exists' } }, 'never over a name');
  assert.equal(await readFile(path.join(ws, 'taken.txt'), 'utf8'), 'taken\n');
  assert.deepEqual(await call(instance, 'PATCH', { path: 'made/renamed.txt', to: '.env.local' }), lockedBy('.env.local'), 'to a locked name');
  assert.deepEqual(await call(instance, 'PATCH', { path: '.env', to: 'plain.txt' }), lockedBy('.env'), 'from a locked name');
  assert.equal((await call(instance, 'PATCH', { path: 'made/renamed.txt', to: 'away/in.txt' })).status, 400, 'into a real folder outside');
  for (const [from, to] of [['made/gone.txt', 'gone.txt'], ['made/renamed.txt', 'nowhere/renamed.txt']]) assert.deepEqual(await call(instance, 'PATCH', { path: from, to }), { status: 404, body: { error: 'not-found' } }, 'the file or the chosen folder has gone');
  assert.equal((await call(instance, 'PATCH', { path: 'away/b.txt', to: 'b.txt' })).status, 400, 'out of a real folder outside');
  assert.deepEqual(await readdir(outside), ['b.txt']);
  assert.equal(await readFile(path.join(ws, 'made', 'renamed.txt'), 'utf8'), 'original');
  assert.equal(await readFile(path.join(ws, '.env'), 'utf8'), 'SECRET=1\n');

  // Delete: the hash of the bytes read; the file goes to the system trash (its own on Windows: the recovery folder).
  const trash = path.join(instance.directory, '.local', 'share', 'Trash');
  assert.deepEqual(await call(instance, 'REMOVE', { path: 'made/renamed.txt', hash: hash('other') }), { status: 409, body: { kind: 'changed' } }, 'changed since read');
  assert.equal(await exists(path.join(ws, 'made', 'renamed.txt')), true);
  const removed = await call(instance, 'REMOVE', { path: 'made/renamed.txt', hash: hash('original') });
  assert.deepEqual([removed.status, removed.body.kind], [200, 'removed']);
  assert.equal(await exists(path.join(ws, 'made', 'renamed.txt')), false);
  if (win) assert.equal(await readFile(path.join(instance.recovery, removed.body.recovery), 'utf8'), 'original', 'the copy is in recovery');
  else {
    assert.equal(removed.body.where, 'trash');
    assert.equal(await readFile(path.join(trash, 'files', 'renamed.txt'), 'utf8'), 'original', 'in the trash');
    assert.match(await readFile(path.join(trash, 'info', 'renamed.txt.trashinfo'), 'utf8'), /^\[Trash Info\]\nPath=\/.*\/made\/renamed\.txt\nDeletionDate=\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\n$/);
  }
  assert.deepEqual(await call(instance, 'REMOVE', { path: '.env', hash: hash('SECRET=1\n') }), lockedBy('.env'), 'locked name');
  assert.equal((await call(instance, 'REMOVE', { path: 'away/b.txt', hash: hash('outside\n') })).status, 400, 'real folder outside');
  assert.equal(await readFile(path.join(ws, '.env'), 'utf8'), 'SECRET=1\n');
  assert.equal(await readFile(path.join(outside, 'b.txt'), 'utf8'), 'outside\n');

  // Bad shapes.
  for (const [method, body] of [['PATCH', { path: 'taken.txt' }], ['PATCH', { path: 'taken.txt', to: 1 }], ['REMOVE', { path: 'taken.txt' }], ['POST', { path: 'x', folder: 'yes' }]]) {
    assert.equal((await call(instance, method, body)).status, 400, method + ' ' + JSON.stringify(body));
  }
  assert.equal(await readFile(path.join(ws, 'taken.txt'), 'utf8'), 'taken\n');
});

// Review #996 r1: the In P9 project folder and an outside folder (root), the registry and space read-only rule, a link at
// the name, a folder at the daemon, the 2 MB delete cap, and a recovery copy that fails deleting nothing.
const SETTINGS = { primary: 'projects/AGENTS.md', registry: 'hub/registry.json', waiting: '_waiting', space: 'hub/space.json' };
test('dev explorer refusals: project and outside folders work, registry and space, links, folders, big files and a failed recovery copy are refused', { timeout: 60000 }, async (t) => {
  const instance = await daemon(t, undefined, false, async ({ directory, workspace }) => {
    for (const folder of ['projects', 'hub', '_waiting']) await mkdir(path.join(workspace, folder));
    await writeFile(path.join(workspace, SETTINGS.primary), '# Projects\n');
    await writeFile(path.join(workspace, SETTINGS.registry), '{}');
    await writeFile(path.join(workspace, SETTINGS.space), '{}');
    await writeFile(path.join(directory, 'settings.json'), JSON.stringify(SETTINGS));
    return { args: ['--settings', path.join(directory, 'settings.json')] };
  });
  const ws = instance.workspace, refused = { status: 400, body: { error: 'request-refused' } };
  const readOnlyFile = { status: 403, body: { error: 'registry-read-only' } };
  const replaced = () => readdir(path.join(instance.recovery, 'replaced')).catch(() => []);

  // Registry and space: never renamed, renamed onto or deleted.
  assert.deepEqual(await call(instance, 'PATCH', { path: SETTINGS.registry, to: 'hub/r.json' }), readOnlyFile, 'rename the registry');
  assert.deepEqual(await call(instance, 'PATCH', { path: 'note.txt', to: SETTINGS.space }), readOnlyFile, 'rename onto the space');
  assert.deepEqual(await call(instance, 'REMOVE', { path: SETTINGS.space, hash: hash('{}') }), readOnlyFile, 'delete the space');
  assert.equal(await readFile(path.join(ws, SETTINGS.registry), 'utf8'), '{}');

  // A link at the name itself (symbolic or hard) and a folder: refused at the daemon, nothing acted through.
  await writeFile(path.join(ws, 'real.txt'), 'real\n');
  // ponytail: Linux only for the two links (a file symlink on Windows needs Developer Mode); win32.mjs has its own tests.
  if (!win) { await symlink('real.txt', path.join(ws, 'soft.txt')); await link(path.join(ws, 'real.txt'), path.join(ws, 'hard.txt')); }
  await mkdir(path.join(ws, 'dir'));
  for (const name of [...(win ? [] : ['soft.txt', 'hard.txt']), 'dir']) {
    assert.deepEqual(await call(instance, 'PATCH', { path: name, to: 'moved-' + name }), refused, 'rename ' + name);
    assert.deepEqual(await call(instance, 'REMOVE', { path: name, hash: hash('real\n') }), refused, 'delete ' + name);
  }
  assert.deepEqual((await readdir(ws)).filter((name) => name.startsWith('moved-')), []);
  if (!win) assert.equal(await readFile(path.join(ws, 'soft.txt'), 'utf8'), 'real\n');
  assert.ok((await stat(path.join(ws, 'dir'))).isDirectory());

  // Delete is capped at MAX_BYTES, refused before it is read; nothing goes to recovery.
  const big = Buffer.alloc(MAX_BYTES + 1, 97);
  await writeFile(path.join(ws, 'big.txt'), big);
  assert.deepEqual(await call(instance, 'REMOVE', { path: 'big.txt', hash: createHash('sha256').update(big).digest('hex') }), { status: 413, body: { kind: 'too-big' } });
  assert.equal(await exists(path.join(ws, 'big.txt')), true);
  assert.deepEqual(await replaced(), []);

  // With no system trash to use (a file where its folder goes) a delete falls back to the recovery copy; one that fails
  // (the recovery folder is not 0700) deletes nothing.
  if (!win) {
    const trash = path.join(instance.directory, '.local', 'share', 'Trash');
    await mkdir(path.dirname(trash), { recursive: true }); await writeFile(trash, 'not a folder');
    await chmod(instance.recovery, 0o755);
    assert.equal((await call(instance, 'REMOVE', { path: 'note.txt', hash: hash('original') })).status, 500);
    await chmod(instance.recovery, 0o700);
    assert.equal(await readFile(path.join(ws, 'note.txt'), 'utf8'), 'original', 'still there');
  }

  // Dev Focus's outside folder (root): all three work there, and a root it has moved on from is refused.
  const outer = path.join(instance.directory, 'outer');
  await mkdir(outer);
  await writeFile(path.join(outer, 'o.txt'), 'outer\n');
  const root = (await call(instance, 'POST', { path: outer }, '/dev/root')).body.root;
  assert.deepEqual(await call(instance, 'POST', { path: 'made', folder: true, root }), { status: 201, body: { kind: 'created' } });
  assert.deepEqual(await call(instance, 'PATCH', { path: 'o.txt', to: 'made/o.txt', root }), { status: 200, body: { kind: 'moved' } });
  assert.equal((await call(instance, 'REMOVE', { path: 'made/o.txt', hash: hash('outer\n'), root })).status, 200);
  assert.deepEqual(await readdir(path.join(outer, 'made')), []);
  assert.deepEqual(await call(instance, 'POST', { path: 'again', folder: true, root: instance.directory }), { status: 409, body: { error: 'dev-root-changed' } });

  // An In P9 project's own files/ (inside P9's state): New Folder, rename and delete work there too (r1 finding 1).
  const project = (await call(instance, 'POST', { name: 'Own', work: { kind: 'p9' } }, '/projects')).body.project.id;
  const files = await realpath(path.join(path.dirname(ledgerPath(instance)), 'projects', project, 'files'));
  assert.equal((await call(instance, 'POST', { path: files }, '/dev/root')).status, 200);
  await writeFile(path.join(files, 'p.txt'), 'project\n');
  assert.deepEqual(await call(instance, 'POST', { path: 'sub', folder: true, root: files }), { status: 201, body: { kind: 'created' } });
  assert.deepEqual(await call(instance, 'PATCH', { path: 'p.txt', to: 'sub/p.txt', root: files }), { status: 200, body: { kind: 'moved' } });
  const gone = await call(instance, 'REMOVE', { path: 'sub/p.txt', hash: hash('project\n'), root: files });
  assert.deepEqual([gone.status, gone.body.kind], [200, 'removed'], JSON.stringify(gone.body));
  assert.deepEqual(await readdir(path.join(files, 'sub')), []);
});
