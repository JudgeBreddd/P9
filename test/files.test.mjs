import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFile, readFile as diskRead, symlink, link, mkdir, chmod, unlink, readdir, rename, mkdtemp, realpath, rm } from 'node:fs/promises';
import { realpathSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import { isGuarded, readFile, guardedSave, createFile, hash, quietFfi, guardFolders, desktopFolders, listDirectory, createDirectory, renameFile, moveFile, moveRace } from '../packages/files/index.mjs';
import { archiveWords } from '../apps/web/src/k9/folder-archive.mjs';
import { open } from 'node:fs/promises';
import { fixture, externalEdit, daemon, authenticated, http } from './helpers.mjs';

test('an opened ancestor still applies the workspace file filter', async (t) => {
  const { directory } = await fixture(t);
  const root = await realpath(directory);
  const workspace = path.join(root, 'work');
  const opened = { opened: true, workspace };
  await mkdir(workspace);
  await writeFile(path.join(workspace, '.env.example'), 'sample');
  await writeFile(path.join(workspace, 'note.txt'), 'note');
  await writeFile(path.join(root, '.env.example'), 'outside');

  assert.deepEqual((await listDirectory(root, 'work', opened)).map((entry) => entry.name), ['note.txt']);
  await assert.rejects(readFile(root, 'work/.env.example', opened), { message: 'locked-path' });
  await assert.rejects(createFile(root, 'work/.env.other', 'sample', opened), { message: 'locked-path' });
  assert.equal((await readFile(root, '.env.example', opened)).content, 'outside');
});

test('initial unreadable target keeps a durable draft and returns API 403 without disk content', async (t) => {
  const instance = await daemon(t);
  const socketPath = path.join(instance.state, 'daemon.sock');
  const headers = { ...authenticated(instance.credentials), 'content-type': 'application/json' };
  const read = await http({ socketPath, headers, route: '/files?path=note.txt' });
  assert.equal(read.status, 200);
  const file = path.join(instance.workspace, 'note.txt');
  await chmod(file, 0);
  try {
    const response = await http({ socketPath, headers, route: '/files', method: 'PUT',
      body: JSON.stringify({ path: 'note.txt', hash: JSON.parse(read.text).hash, content: 'unreadable draft' }) });
    assert.equal(response.status, 403);
    const result = JSON.parse(response.text);
    assert.equal(result.kind, 'failed');
    assert.equal(result.content, 'unreadable draft');
    assert.equal(result.diskContent, undefined);
    const record = JSON.parse(await diskRead(path.join(instance.recovery, result.conflict), 'utf8'));
    assert.equal(record.content, 'unreadable draft');
    assert.equal(record.reason, 'save-failed');
    assert.equal(record.diskHash, undefined);
  } finally { await chmod(file, 0o600); }
  assert.equal(await diskRead(file, 'utf8'), 'original');
});

test('overlong UTF-8 path components return API 400 without a recovery record', async (t) => {
  const instance = await daemon(t);
  for (const relative of ['a'.repeat(256), 'é'.repeat(128)]) {
    const response = await http({ socketPath: path.join(instance.state, 'daemon.sock'), route: '/files', method: 'PUT',
      headers: { ...authenticated(instance.credentials), 'content-type': 'application/json' },
      body: JSON.stringify({ path: relative, hash: hash('original'), content: 'invalid path draft' }) });
    assert.equal(response.status, 400);
    assert.deepEqual(await readdir(instance.recovery), []);
  }
});

test('ancestor symlink replacement refuses GET and PUT without changing the redirected target', async (t) => {
  const instance = await daemon(t, undefined, true);
  const socketPath = path.join(instance.state, 'daemon.sock');
  const headers = { ...authenticated(instance.credentials), 'content-type': 'application/json' };
  const read = await http({ socketPath, headers, route: '/files?path=note.txt' });
  assert.equal(read.status, 200);
  const ancestor = path.dirname(instance.workspace);
  const outside = instance.directory + '-outside';
  const moved = ancestor + '-moved';
  await mkdir(path.join(outside, 'root'), { recursive: true });
  await writeFile(path.join(outside, 'root/note.txt'), 'original');
  // The API socket remains reachable through the moved directory, not the replacement.
  await rename(ancestor, moved);
  await symlink(outside, ancestor);
  try {
    const target = { socketPath, headers };
    const get = await http({ ...target, route: '/files?path=note.txt' });
    const put = await http({ ...target, route: '/files', method: 'PUT',
      body: JSON.stringify({ path: 'note.txt', hash: JSON.parse(read.text).hash, content: 'redirected draft' }) });
    assert.equal(get.status, 400, get.text);
    assert.equal(put.status, 409, put.text);
    assert.equal(JSON.parse(put.text).diskContent, undefined);
    assert.equal(await diskRead(path.join(outside, 'root/note.txt'), 'utf8'), 'original');
  } finally { await unlink(ancestor); await rename(moved, ancestor); }
});

test('pre-PUT target changes retain path-conflict records without exposing unsafe disk content', async (t) => {
  const instance = await daemon(t);
  const socketPath = path.join(instance.state, 'daemon.sock');
  const headers = { ...authenticated(instance.credentials), 'content-type': 'application/json' };
  for (const kind of ['symlink', 'binary', 'oversize', 'hardlink', 'parent-link', 'moved-root']) {
    const file = path.join(instance.workspace, 'note.txt');
    const read = await http({ socketPath, headers, route: '/files?path=note.txt' });
    assert.equal(read.status, 200);
    const expectedHash = JSON.parse(read.text).hash;
    const outside = path.join(instance.directory, 'outside');
    await writeFile(outside, 'outside sentinel');
    let relative = 'note.txt';
    if (kind === 'symlink') { await unlink(file); await symlink(outside, file); }
    if (kind === 'binary') await writeFile(file, Buffer.from([0, 255]));
    if (kind === 'oversize') await writeFile(file, Buffer.alloc(2 * 1024 * 1024 + 1));
    if (kind === 'hardlink') await link(file, file + '.link');
    if (kind === 'parent-link') { await symlink(instance.directory, path.join(instance.workspace, 'sub')); relative = 'sub/outside'; }
    if (kind === 'moved-root') await rename(instance.workspace, instance.workspace + '-moved');
    const response = await http({ socketPath, headers, route: '/files', method: 'PUT',
      body: JSON.stringify({ path: relative, hash: expectedHash, content: kind + ' draft' }) });
    assert.equal(response.status, 409, kind + ': ' + response.text);
    const result = JSON.parse(response.text);
    assert.equal(result.reason, 'path-conflict');
    assert.equal(result.diskContent, undefined);
    assert.equal(result.diskHash, undefined);
    const record = JSON.parse(await diskRead(path.join(instance.recovery, result.conflict), 'utf8'));
    assert.equal(record.path, relative);
    assert.equal(record.content, kind + ' draft');
    assert.equal(record.expectedHash, expectedHash);
    assert.equal(record.reason, 'path-conflict');
    assert.equal(record.diskHash, undefined);
    assert.equal(await diskRead(outside, 'utf8'), 'outside sentinel');
    if (kind === 'symlink') await unlink(file);
    if (kind === 'hardlink') await unlink(file + '.link');
    if (kind === 'parent-link') await unlink(path.join(instance.workspace, 'sub'));
    if (kind === 'moved-root') await rename(instance.workspace + '-moved', instance.workspace);
    await writeFile(file, 'original');
  }
  const before = await readdir(instance.recovery);
  for (const input of [
    { path: '.env', content: 'draft' }, { path: '../outside', content: 'draft' },
    { path: 'note.txt', content: '\ud800' }, { path: 'note.txt', content: '\0' },
    { path: '\ud800', content: 'draft' },
  ]) {
    const refused = await http({ socketPath, headers, route: '/files', method: 'PUT',
      body: JSON.stringify({ ...input, hash: hash('original') }) });
    assert.equal(refused.status, 400);
  }
  assert.deepEqual(await readdir(instance.recovery), before);
});

test('file boundary refuses traversal, links, case variants, binary and size; UTF-8 reads work', async () => {
  const { workspace, recovery } = await fixture();
  const original = await readFile(workspace, 'note.txt');
  assert.equal(original.content, 'original');
  assert.equal(original.hash, '0682c5f2076f099c34cfdd15a9e063849ed437a49677e6fcc5b4198c76575be5');
  for (const relative of ['../note.txt', '/etc/passwd', 'a/../note.txt', 'a\\b', 'a//b', 'a:', '.GiT/config',
    'SeCreTs/key', '.ENV.local', '_' + 'PrIvAtE/key', './note.txt', 'note.txt\0']) {
    await assert.rejects(readFile(workspace, relative));
    await assert.rejects(guardedSave(workspace, relative, original.hash, 'draft', recovery));
  }
  await symlink(path.join(workspace, 'note.txt'), path.join(workspace, 'sym.txt'));
  await assert.rejects(readFile(workspace, 'sym.txt'));
  assert.equal((await guardedSave(workspace, 'sym.txt', original.hash, 'draft', recovery)).reason, 'path-conflict');
  await link(path.join(workspace, 'note.txt'), path.join(workspace, 'hard.txt'));
  await assert.rejects(readFile(workspace, 'hard.txt'));
  assert.equal((await guardedSave(workspace, 'hard.txt', original.hash, 'draft', recovery)).reason, 'path-conflict');
  await mkdir(path.join(workspace, 'sub'));
  await symlink(path.join(workspace, 'sub'), path.join(workspace, 'dir-link'));
  await assert.rejects(readFile(workspace, 'dir-link/a'));
  assert.equal((await guardedSave(workspace, 'dir-link/a', original.hash, 'draft', recovery)).reason, 'path-conflict');
  for (const content of [Buffer.from([0, 1, 2]), Buffer.from([255]), Buffer.alloc(2 * 1024 * 1024 + 1, 65)]) {
    await writeFile(path.join(workspace, 'binary'), content);
    await assert.rejects(readFile(workspace, 'binary'));
    assert.equal((await guardedSave(workspace, 'binary', original.hash, 'draft', recovery)).reason, 'path-conflict');
  }
  await writeFile(path.join(workspace, 'unicode'), 'café');
  assert.equal((await readFile(workspace, 'unicode')).content, 'café');
  const before = await readdir(recovery);
  await assert.rejects(guardedSave(workspace, 'unicode', hash('café'), '\0', recovery));
  await assert.rejects(guardedSave(workspace, 'unicode', hash('café'), 'a'.repeat(2 * 1024 * 1024 + 1), recovery));
  for (const content of ['\ud800', '\udfff']) await assert.rejects(
    guardedSave(workspace, 'unicode', hash('café'), content, recovery), { message: 'invalid-save' });
  assert.deepEqual(await readdir(recovery), before, 'invalid content and malformed Unicode create no recovery data');
  console.log('PASS file validation: traversal, symlinks, hardlinks, locked case variants, binary, UTF-8 and 2 MiB limit');
});

test('API deletion before PUT retains a mapped path-conflict draft without recreating the target', async (t) => {
  const instance = await daemon(t);
  const socketPath = path.join(instance.state, 'daemon.sock');
  const headers = { ...authenticated(instance.credentials), 'content-type': 'application/json' };
  const read = await http({ socketPath, headers, route: '/files?path=note.txt' });
  const expectedHash = JSON.parse(read.text).hash;
  await unlink(path.join(instance.workspace, 'note.txt'));
  const response = await http({ socketPath, headers, route: '/files', method: 'PUT',
    body: JSON.stringify({ path: 'note.txt', hash: expectedHash, content: 'deleted target draft' }) });
  assert.equal(response.status, 409);
  const result = JSON.parse(response.text);
  assert.equal(result.reason, 'path-conflict');
  const record = JSON.parse(await diskRead(path.join(instance.recovery, result.conflict), 'utf8'));
  assert.equal(record.content, 'deleted target draft');
  assert.equal(record.path, 'note.txt');
  assert.equal(record.expectedHash, expectedHash);
  assert.equal(record.reason, 'path-conflict');
  assert.equal(record.diskHash, undefined);
  await assert.rejects(diskRead(path.join(instance.workspace, 'note.txt')), { code: 'ENOENT' });
  const before = await readdir(instance.recovery);
  for (const relative of ['.ENV/missing', '../missing', 'unsafe\\missing']) {
    const refused = await http({ socketPath, headers, route: '/files', method: 'PUT',
      body: JSON.stringify({ path: relative, hash: expectedHash, content: 'refused draft' }) });
    assert.equal(refused.status, 400, relative);
  }
  assert.deepEqual(await readdir(instance.recovery), before, 'unsafe paths create no drafts');
});

test('guarded save replaces unchanged files and preserves detected competing edits', async () => {
  for (const kind of ['write', 'replace']) {
    const { workspace, recovery } = await fixture();
    const file = path.join(workspace, 'note.txt');
    externalEdit(file, kind);
    const result = await guardedSave(workspace, 'note.txt', hash('original'), 'user draft', recovery);
    assert.equal(result.reason, 'hash-conflict');
    assert.equal(result.diskContent, 'competing');
    assert.equal(await diskRead(file, 'utf8'), 'competing');
    assert.equal(JSON.parse(await diskRead(path.join(recovery, result.conflict), 'utf8')).content, 'user draft');
  }
  const { workspace, recovery } = await fixture();
  const result = await guardedSave(workspace, 'note.txt', hash('original'), 'draft', recovery);
  assert.deepEqual(result, { kind: 'saved', hash: hash('draft') });
  assert.equal(await diskRead(path.join(workspace, 'note.txt'), 'utf8'), 'draft');
  await assert.rejects(guardedSave(workspace, 'note.txt', hash('draft'), 'draft', workspace));
  const file = path.join(workspace, 'note.txt');
  await writeFile(file + '.outside', 'outside');
  externalEdit(file, 'symlink');
  assert.equal((await guardedSave(workspace, 'note.txt', hash('original'), 'draft', recovery)).reason, 'path-conflict');
  assert.equal(await diskRead(file + '.outside', 'utf8'), 'outside');
  console.log('PASS normal atomic replacement and detected conflicts preserve actual disk/draft contents');
});

test('actual authenticated file API preserves draft on 409 and validates input', async (t) => {
  const instance = await daemon(t);
  const socketPath = path.join(instance.state, 'daemon.sock');
  const headers = { ...authenticated(instance.credentials), 'content-type': 'application/json' };
  await writeFile(path.join(instance.workspace, 'note.txt'), 'agent edit');
  const result = await http({ socketPath, headers, route: '/files', method: 'PUT',
    body: JSON.stringify({ path: 'note.txt', hash: hash('original'), content: 'API draft' }) });
  assert.equal(result.status, 409);
  const receipt = JSON.parse(result.text);
  assert.equal(receipt.reason, 'hash-conflict');
  assert.equal(receipt.diskContent, 'agent edit');
  assert.equal(receipt.content, 'API draft', 'caller can recover draft inline without a locked file route');
  assert.equal(JSON.parse(await diskRead(path.join(instance.recovery, receipt.conflict), 'utf8')).content, 'API draft');
  assert.equal(await diskRead(path.join(instance.workspace, 'note.txt'), 'utf8'), 'agent edit');
  const saved = await http({ socketPath, headers, route: '/files', method: 'PUT',
    body: JSON.stringify({ path: 'note.txt', hash: receipt.diskHash, content: 'resolved draft' }) });
  assert.equal(saved.status, 200);
  assert.equal(JSON.parse(saved.text).kind, 'saved');
  assert.equal(await diskRead(path.join(instance.workspace, 'note.txt'), 'utf8'), 'resolved draft');
  for (const body of ['{', '{}', JSON.stringify({ path: 'note.txt', hash: hash('original'), content: 'x', extra: true }),
    JSON.stringify({ path: 'note.txt', hash: hash('original'), content: '\ud800' })]) {
    assert.equal((await http({ socketPath, headers, route: '/files', method: 'PUT', body })).status, 400);
  }
  assert.equal((await http({ socketPath, headers, route: '/files?path=..%2Fnote.txt' })).status, 400);
  const missing = await http({ socketPath, headers, route: '/files?path=missing.txt' });
  assert.deepEqual([missing.status, JSON.parse(missing.text)], [404, { error: 'not-found' }], 'a file that is not there is said to be missing');
  // A real read failure is logged; the missing file above is not one, so this is the first line.
  const errorLog = once(instance.child.stderr, 'data');
  await writeFile(path.join(instance.workspace, 'closed.txt'), 'x'); await chmod(path.join(instance.workspace, 'closed.txt'), 0);
  assert.equal((await http({ socketPath, headers, route: '/files?path=closed.txt' })).status, 403);
  assert.deepEqual(JSON.parse(String((await errorLog)[0])), { event: 'P9_REQUEST_FAILED', code: 'EACCES' });
  await chmod(instance.workspace, 0o500);
  try {
    const refused = await http({ socketPath, headers, route: '/files', method: 'PUT',
      body: JSON.stringify({ path: 'note.txt', hash: hash('resolved draft'), content: 'permission draft' }) });
    assert.equal(refused.status, 403);
    const failure = JSON.parse(refused.text);
    assert.equal(failure.kind, 'failed');
    assert.equal(JSON.parse(await diskRead(path.join(instance.recovery, failure.conflict), 'utf8')).content, 'permission draft');
    assert.equal(await diskRead(path.join(instance.workspace, 'note.txt'), 'utf8'), 'resolved draft');
  } finally { await chmod(instance.workspace, 0o700); }
});

test('the file listing shows folders and files, hides locked names, and refuses locked or escaping paths', async (t) => {
  const instance = await daemon(t), workspace = instance.workspace;
  const socketPath = path.join(instance.state, 'daemon.sock'), headers = authenticated(instance.credentials);
  await mkdir(path.join(workspace, 'docs')); await mkdir(path.join(workspace, '_private')); await writeFile(path.join(workspace, '.env'), 'x');
  const root = await http({ socketPath, headers, route: '/files/list?path=' });
  assert.equal(root.status, 200);
  const names = JSON.parse(root.text).entries.map((entry) => entry.name + (entry.dir ? '/' : ''));
  assert.ok(names.includes('docs/') && names.includes('note.txt'));
  assert.equal(names.some((name) => name.startsWith('_private') || name.startsWith('.env')), false);
  assert.equal((await http({ socketPath, headers, route: '/files/list?path=_private' })).status, 400);
  assert.equal((await http({ socketPath, headers, route: '/files/list?path=..' })).status, 400);
  const gone = await http({ socketPath, headers, route: '/files/list?path=nowhere' });
  assert.deepEqual([gone.status, JSON.parse(gone.text)], [404, { error: 'not-found' }], 'a folder that is not there is said to be missing');
});

test('a failed new-file write never deletes a file another writer put at that name (Astra #5)', async () => {
  const { workspace } = await fixture();
  const target = path.join(workspace, 'idea.md');
  const handle = await open(path.join(workspace, 'note.txt'));
  const FileHandle = handle.constructor, original = FileHandle.prototype.writeFile;
  await handle.close();
  // Mid-write, another program renames its own file onto the name; then P9's write fails.
  FileHandle.prototype.writeFile = async function () {
    await writeFile(path.join(workspace, 'theirs.tmp'), 'theirs');
    await rename(path.join(workspace, 'theirs.tmp'), target);
    throw Object.assign(new Error('I/O'), { code: 'EIO' });
  };
  try { await assert.rejects(createFile(workspace, 'idea.md', 'mine'), { code: 'EIO' }); }
  finally { FileHandle.prototype.writeFile = original; }
  assert.equal(await diskRead(target, 'utf8'), 'theirs');
  assert.deepEqual((await readdir(workspace)).sort(), ['idea.md', 'note.txt']);
  // The normal path still creates once and refuses a repeat.
  assert.equal((await createFile(workspace, 'new.md', 'mine')).kind, 'created');
  assert.equal(await diskRead(path.join(workspace, 'new.md'), 'utf8'), 'mine');
  await assert.rejects(createFile(workspace, 'new.md', 'again'), { code: 'EEXIST' });
  assert.deepEqual((await readdir(workspace)).sort(), ['idea.md', 'new.md', 'note.txt']);
});

test('a recovery folder whose parent became a link elsewhere is refused, not written (Sol round 3 H2)', async () => {
  const { workspace } = await fixture();
  const base = await realpath(await mkdtemp(path.join(os.tmpdir(), 'p9-rec-')));
  const recovery = path.join(base, 'p9', 'recovery'), elsewhere = path.join(base, 'other', 'recovery');
  for (const folder of [recovery, elsewhere]) { await mkdir(folder, { recursive: true }); await chmod(folder, 0o700); }
  // After startup, another process swaps the recovery folder's parent for a link to another owner-only folder.
  await rename(path.join(base, 'p9'), path.join(base, 'p9-old'));
  await symlink(path.join(base, 'other'), path.join(base, 'p9'));
  await assert.rejects(guardedSave(workspace, 'note.txt', hash('original'), 'draft', recovery), /unsafe-recovery-directory/);
  assert.deepEqual(await readdir(elsewhere), []);
  assert.equal(await diskRead(path.join(workspace, 'note.txt'), 'utf8'), 'original');
});

test('W4: loading the Windows file guard drops only the FFI experimental warning, and only while it loads', async () => {
  const seen = [];
  const listener = (warning) => seen.push(warning.message);
  process.on('warning', listener);
  try {
    assert.equal(await quietFfi(async () => {
      process.emitWarning('FFI is an experimental feature and might change at any time', 'ExperimentalWarning');
      process.emitWarning('another warning', 'ExperimentalWarning');
      return 'loaded';
    }), 'loaded');
    process.emitWarning('FFI is an experimental feature (after loading)', 'ExperimentalWarning');
    await new Promise((resolve) => setImmediate(resolve));
  } finally { process.off('warning', listener); }
  assert.deepEqual(seen, ['another warning', 'FFI is an experimental feature (after loading)']);
});

// Review 3 L3: the guarded folders hold behind a symlinked config folder (stored as their real path too, also when made
// later), guard a file as well as a folder, and cover both config bases and a source run's P9 files in the Electron folder.
test('L3: guarded folders hold through a symlink, for a file, and under both config bases', { skip: process.platform === 'win32' ? 'symlinks' : false }, async () => {
  const { directory } = await fixture();
  const root = await realpath(directory), real = path.join(root, 'config-real'), link = path.join(root, 'config');
  await mkdir(path.join(real, 'P9x'), { recursive: true }); await writeFile(path.join(real, 'P9x', 'key'), 'keep');
  await writeFile(path.join(real, 'p9-trust.json'), '{}'); await writeFile(path.join(real, 'other.json'), 'open');
  await symlink(real, link);
  guardFolders(path.join(link, 'P9x'), path.join(link, 'later'), path.join(link, 'p9-trust.json'));
  await mkdir(path.join(real, 'later')); await writeFile(path.join(real, 'later', 'key'), 'keep');
  for (const inner of ['config-real/P9x/key', 'config-real/later/key', 'config-real/p9-trust.json'])
    await assert.rejects(readFile(root, inner), /private-folder/, inner);
  await assert.rejects(listDirectory(root, 'config-real/P9x'), /private-folder/, 'list');
  assert.equal((await readFile(root, 'config-real/other.json')).content, 'open', 'the rest of the folder still reads');
  const folders = desktopFolders({ platform: 'linux', home: '/h', env: { XDG_CONFIG_HOME: '/x' } });
  for (const want of ['/x/p9/ssh', '/h/.config/p9/p9-server.json', '/h/.config/p9/Network', '/x/P9 Event Horizon', '/h/.config/P9 Event Horizon', '/h/.config/Electron/ssh', '/h/.config/Electron/p9-trust.json', '/x/Electron/p9-server.json', '/h/.config/Electron/p9-settings.json', '/h/.config/Electron/p9-pets.json'])
    assert.ok(folders.includes(want), want);
  assert.ok(!folders.includes('/h/.config/Electron'), 'not the whole Electron folder, which other apps share');
  assert.ok(!folders.includes('/h/.config/p9'), 'not the whole p9 folder, which holds the daemon\'s Mission settings');
  // In the shared p9 folder the desktop's own files are refused and Mission's still read.
  const home = path.join(root, 'home'), p9 = path.join(home, '.config', 'p9');
  await mkdir(path.join(p9, 'ssh'), { recursive: true }); await mkdir(path.join(p9, 'spaces'));
  for (const name of ['ssh/p9_ed25519', 'p9-server.json', 'settings.json', 'mission-space.json', 'spaces/a.json']) await writeFile(path.join(p9, name), 'x');
  guardFolders(...desktopFolders({ platform: 'linux', home, env: {} }));
  for (const name of ['ssh/p9_ed25519', 'p9-server.json']) await assert.rejects(readFile(root, 'home/.config/p9/' + name), /private-folder/, name);
  for (const name of ['settings.json', 'mission-space.json', 'spaces/a.json']) assert.equal((await readFile(root, 'home/.config/p9/' + name)).content, 'x', name);
  console.log('PASS L3: 3 reads and a list behind a symlink refused, a sibling file reads; both config bases and the source-run files guarded');
});
// v0.1.6 U1/U5 (threat model rows 34, 41): Unrestricted mode lets a root hold P9's own folders (home, a drive root). Saves
// outside them work (the draft still goes to recovery); nothing reads, lists, saves, creates or renames inside one.
test('a Mac path is compared by its usual spelling', () => {
  const state = '/made-up/state', mac = (full) => isGuarded(full, 'darwin'); guardFolders(state);
  for (const full of ['', '/a.txt', '/']) for (const disk of ['', '/System/Volumes/Data', '/system/volumes/DATA']) assert.ok(mac(disk + state + full), disk + state + full);
  for (const full of ['/System/Volumes/Data', '/System/Volumes/Data/', '/System/Volumes/Data/made-up', '/System/Volumes/Database' + state, '/x/System/Volumes/Data' + state, '/System/Volumes/Data' + state + '2']) assert.ok(!mac(full), full);
  assert.ok(!isGuarded('/System/Volumes/Data' + state, 'linux'), 'an ordinary folder on another system');
});

test('U5: a root holding P9\'s own folders reaches everything but them; a save into the recovery folder is refused', async () => {
  const { directory, recovery: made } = await fixture();
  const root = await realpath(directory), recovery = await realpath(made), state = path.join(root, 'state');
  await mkdir(state); await writeFile(path.join(state, 'secret.txt'), 'keep');
  await writeFile(path.join(root, 'open.txt'), 'one');
  await writeFile(path.join(recovery, 'draft.txt'), 'draft');
  guardFolders(state);
  assert.equal((await guardedSave(root, 'open.txt', hash('one'), 'two', recovery)).kind, 'saved', 'a root holding recovery saves outside it');
  assert.equal(await diskRead(path.join(root, 'open.txt'), 'utf8'), 'two');
  assert.equal((await createFile(root, 'new.txt', 'x')).kind, 'created');
  const tries = { read: () => readFile(root, 'state/secret.txt'), list: () => listDirectory(root, 'state'), 'list as root': () => listDirectory(state, ''),
    save: () => guardedSave(root, 'state/secret.txt', hash('keep'), 'x', recovery), create: () => createFile(root, 'state/new.txt', 'x'),
    folder: () => createDirectory(root, 'state/sub'), 'rename in': () => renameFile(root, 'state/secret.txt', 'gone.txt'), 'rename onto': () => renameFile(root, 'new.txt', 'state') };
  for (const [name, attempt] of Object.entries(tries)) await assert.rejects(attempt(), /private-folder/, name);
  await assert.rejects(guardedSave(root, path.relative(root, path.join(recovery, 'draft.txt')), hash('draft'), 'x', recovery), /unsafe-recovery-directory/, 'a save into recovery');
  assert.deepEqual([await diskRead(path.join(state, 'secret.txt'), 'utf8'), await diskRead(path.join(recovery, 'draft.txt'), 'utf8')], ['keep', 'draft']);
  assert.deepEqual(await readdir(state), ['secret.txt']);
  console.log('PASS U5: root holding state and recovery saves outside them; 8 reads/writes inside state and a save into recovery refused, both unchanged');
});

const linuxMove = { skip: process.platform === 'win32' ? 'renameat2 path; Windows holds its folders by handle' : false };
// The two folders go when the test ends, and so do the race hooks it set.
const moveFixture = async (t, name = 'x.md') => {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'p9-move-')));
  const outside = await realpath(await mkdtemp(path.join(os.tmpdir(), 'p9-move-out-')));
  t.after(async () => { delete moveRace.beforeMove; delete moveRace.beforeUndo; await rm(root, { recursive: true, force: true }); await rm(outside, { recursive: true, force: true }); });
  await mkdir(path.join(root, 'notes', '_archive'), { recursive: true });
  await writeFile(path.join(root, 'notes', name), 'mine');
  return { root, outside };
};

test('archive move: a folder moved out of the root between the check and the move is refused, the file back in place', linuxMove, async (t) => {
  const { root, outside } = await moveFixture(t);
  moveRace.beforeMove = () => rename(path.join(root, 'notes', '_archive'), path.join(outside, '_archive'));
  await assert.rejects(moveFile(root, 'notes/x.md', 'notes/_archive/x.md'), /path-changed/);
  assert.equal(await diskRead(path.join(root, 'notes', 'x.md'), 'utf8'), 'mine');
  assert.deepEqual(await readdir(path.join(outside, '_archive')), []);
});

test('archive move: a swapped file whose old name is taken again goes back beside it, never left in the archive', linuxMove, async (t) => {
  const { root } = await moveFixture(t);
  const at = (...names) => path.join(root, 'notes', ...names);
  moveRace.beforeMove = async () => { await rename(at('x.md'), at('kept.md')); await writeFile(at('x.md'), 'stranger'); };
  moveRace.beforeUndo = () => writeFile(at('x.md'), 'newcomer');
  await assert.rejects(moveFile(root, 'notes/x.md', 'notes/_archive/x.md'), /path-changed/);
  assert.deepEqual(await readdir(at('_archive')), []);
  assert.equal(await diskRead(at('x.md'), 'utf8'), 'newcomer');
  assert.equal(await diskRead(at('kept.md'), 'utf8'), 'mine');
  const back = (await readdir(at())).filter((name) => name.startsWith('x (moved back '));
  assert.equal(back.length, 1);
  assert.match(back[0], /^x \(moved back [0-9a-f]{8}\)\.md$/);
  assert.equal(await diskRead(at(back[0]), 'utf8'), 'stranger');
});

test('archive move: a name near 255 bytes whose old name is taken again comes back under a fresh name that fits', linuxMove, async (t) => {
  const long = 'n'.repeat(120) + 'é'.repeat(60) + '.md'; // 245 bytes, with two-byte characters at the cut
  const { root } = await moveFixture(t, long);
  const at = (...names) => path.join(root, 'notes', ...names);
  moveRace.beforeMove = async () => { await rename(at(long), at('kept.md')); await writeFile(at(long), 'stranger'); };
  moveRace.beforeUndo = () => writeFile(at(long), 'newcomer');
  const error = await moveFile(root, 'notes/' + long, 'notes/_archive/' + long).catch((e) => e);
  assert.match(error?.message, /path-changed/);
  assert.deepEqual(await readdir(at('_archive')), [], 'never left in the archive folder');
  const back = (await readdir(at())).find((name) => name.includes(' (moved back '));
  assert.ok(back && Buffer.byteLength(back) <= 255 && back.endsWith('.md') && back.startsWith('n'.repeat(120)), back);
  assert.equal(error.movedBack, back, 'the error names the fresh name');
  assert.equal(await diskRead(at(back), 'utf8'), 'stranger');
});

test('archive move: an error inside the undo still ends in path-changed, never skipped or reported as its own error', linuxMove, async (t) => {
  const { root, outside } = await moveFixture(t);
  await mkdir(path.join(root, 'out'));
  const at = (...names) => path.join(root, 'notes', ...names);
  moveRace.beforeMove = async () => { await rename(at('x.md'), path.join(outside, 'kept.md')); await writeFile(at('x.md'), 'stranger'); };
  // the folder the file came from is gone before the undo: the undo's rename fails with ENOENT
  moveRace.beforeUndo = async () => { await rm(at(), { recursive: true }); };
  await assert.rejects(moveFile(root, 'notes/x.md', 'out/x.md'), (e) => e.message === 'path-changed' && !e.movedBack && e.undoFailed === true);
  assert.match(archiveWords({ status: 404, body: { error: 'not-found', undoFailed: true } }, 'x.md', '_archive').text, /could not be put back, so it may be in _archive\./);
  assert.equal(await diskRead(path.join(root, 'out', 'x.md'), 'utf8'), 'stranger', 'the swapped-in file stays where the move put it');
});

test('archive move: when the file comes back under a fresh name, the board says that name', () => {
  const r = archiveWords({ status: 404, body: { error: 'not-found', movedBack: 'x (moved back 1a2b3c4d).md' } }, 'x.md', '_archive');
  assert.equal(r.ok, false);
  assert.match(r.text, /back in the list as x \(moved back 1a2b3c4d\)\.md/);
});

test('wide folder views hide browser profiles and KDE wallets while listing neighboring apps', async (t) => {
  const { directory } = await fixture(t);
  const root = await realpath(directory);
  t.mock.method(os, 'homedir', () => root);
  const wide = { wide: true, opened: true };
  const data = process.env.XDG_DATA_HOME;
  process.env.XDG_DATA_HOME = path.join(root, 'xdg-data');
  t.after(() => { if (data === undefined) delete process.env.XDG_DATA_HOME; else process.env.XDG_DATA_HOME = data; });
  const profiles = ['snap/chromium', '.librewolf', '.thunderbird', 'xdg-data/keyrings', 'snap/firefox', '.var/app/org.mozilla.firefox', '.var/app/com.vivaldi.Vivaldi',
    '.config/vivaldi', 'AppData/Local/Vivaldi', 'Library/Application Support/Vivaldi', '.local/share/kwalletd'];
  for (const profile of profiles) {
    await mkdir(path.join(root, profile), { recursive: true });
    await writeFile(path.join(root, profile, 'sample.txt'), 'synthetic profile');
    await assert.rejects(readFile(root, profile + '/sample.txt', wide), { message: 'locked-path' });
  }
  await mkdir(path.join(root, '.var/app/org.example.Notes'));
  assert.deepEqual((await listDirectory(root, '.var/app', wide)).map(({ name }) => name), ['org.example.Notes']);
});

test('wide folder listings resolve credential paths once per walk and see a new alias next time', async (t) => {
  const { directory } = await fixture(t);
  const root = await realpath(directory);
  t.mock.method(os, 'homedir', () => root);
  await Promise.all(['one', 'two', 'three'].map((name) => mkdir(path.join(root, name))));
  await writeFile(path.join(root, 'one', 'sample.txt'), 'synthetic profile');
  const resolve = t.mock.method(realpathSync, 'native');
  const check = { wide: true, opened: true };
  const target = path.join(root, '.librewolf');
  const resolutions = () => resolve.mock.calls.filter(({ arguments: args }) => args[0] === target).length;

  const names = async () => (await listDirectory(root, '', check)).map(({ name }) => name);
  assert.ok((await names()).includes('one'));
  assert.equal(resolutions(), 1);
  await symlink(path.join(root, 'one'), target, 'junction');
  assert.ok(!(await names()).includes('one'));
  assert.equal(resolutions(), 2);
  await assert.rejects(readFile(root, 'one/sample.txt', check), { message: 'locked-path' });
});
