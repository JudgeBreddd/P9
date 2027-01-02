// Saving, adding, renaming and deleting over a network path on Windows. A share of a made-up folder, reached as \\localhost\<share>,
// goes through Windows' network code and answers as another Windows PC does. Every NtSetInformationFile call is watched here, so a test
// sees which form was used, can act right before a call, and can lose its answer. Skips off Windows.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, open, readdir, readFile as diskRead, realpath, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { authenticated, daemon, externalEdit, fixture, http } from './helpers.mjs';

const windows = process.platform === 'win32', skip = !windows && 'Windows only';
const RENAME = 65, OLD_RENAME = 10, DELETE = 64, OLD_DELETE = 13, LOST = 0xc000020c | 0 /* connection disconnected */;
let used = [], before = () => {}, after = () => {}, flush = () => true, lost = false;
let files, win;
if (windows) {
  const ffi = process.getBuiltinModule('node:ffi'), real = ffi.dlopen;
  ffi.dlopen = (library, calls) => {
    const opened = real(library, calls);
    if (library === 'kernel32.dll') {
      const { FlushFileBuffers, GetLastError } = opened.functions;
      return { functions: { ...opened.functions, FlushFileBuffers: (handle) => { lost = !flush(); return lost ? 0 : FlushFileBuffers(handle); },
        GetLastError: () => (lost ? 1 /* invalid function, the folder flush's answer on a share */ : GetLastError()) } };
    }
    if (library !== 'ntdll.dll') return opened;
    const set = opened.functions.NtSetInformationFile;
    return { functions: { ...opened.functions, NtSetInformationFile: (...args) => {
      used.push(args[4]);
      return before(args[4]) ?? after(args[4], set(...args)) ?? 0;
    } } };
  };
  files = await import('../packages/files/index.mjs');
  win = await import('../packages/files/win32.mjs');
}
const watch = (hooks = {}) => { used = []; before = hooks.before ?? (() => undefined); after = hooks.after ?? ((kind, result) => result); flush = hooks.flush ?? (() => true); lost = false; };
const older = () => used.filter((kind) => [OLD_RENAME, OLD_DELETE].includes(kind));

async function disk() {
  const made = await fixture();
  return { local: await realpath(made.workspace), recovery: await realpath(made.recovery) };
}
// The share's own top is the made-up folder, so the top of a share is tried without touching a real drive's top.
async function share(t) {
  const { local, recovery } = await disk(), name = 'p9test' + randomUUID().slice(0, 8);
  try { execFileSync('net', ['share', `${name}=${local}`, `/grant:${process.env.USERNAME},FULL`], { stdio: 'pipe' }); }
  catch (error) {
    if (process.env.CI) throw error;
    t.skip('this account may not make a share'); return null;
  }
  t.after(() => execFileSync('net', ['share', name, '/delete', '/y'], { stdio: 'ignore' }));
  await mkdir(path.join(local, 'in'));
  await writeFile(path.join(local, 'in', 'note.txt'), 'original');
  return { local, recovery, root: `\\\\localhost\\${name}` };
}
const left = async (folder) => (await readdir(folder, { recursive: true })).filter((name) => path.basename(name).startsWith('.p9-'));
const drafts = async (recovery) => (await readdir(recovery)).filter((name) => name.startsWith('.p9-conflict-'));
const old = () => files.hash('original');

test("a share's top is the same folder with and without the last slash, and nothing else is", { skip }, () => {
  assert.ok(win.samePlace('\\\\server\\share', '\\\\server\\share\\'));
  for (const other of ['\\\\server\\share\\folder', '\\\\server\\Share', '\\\\server\\share2', '\\\\server\\', 'C:\\share']) assert.ok(!win.samePlace('\\\\server\\share', other), other);
  assert.ok(!win.samePlace('\\\\server\\share\\folder', '\\\\server\\share\\Folder'));
  assert.ok(!win.samePlace('\\\\server\\share\\folder', '\\\\server\\share\\folder\\'));
  assert.ok(!win.samePlace('C:\\folder', 'C:\\folder\\'));
});

test("the computer's own disk never uses the older calls", { skip }, async () => {
  const { local, recovery } = await disk();
  watch();
  assert.equal((await files.guardedSave(local, 'note.txt', old(), 'new', recovery)).kind, 'saved');
  await files.createFile(local, 'made.txt', 'made');
  await files.renameFile(local, 'made.txt', 'moved.txt');
  assert.equal((await files.removeFile(local, 'moved.txt', files.hash('made'), recovery, 'tag')).kind, 'removed');
  assert.ok(used.includes(RENAME) && used.includes(DELETE));
  assert.deepEqual(older(), []);
});

test('a share takes a save, a new file and folder, a rename, a move and a delete, at its top and in a folder', { skip }, async (t) => {
  const at = await share(t); if (!at) return;
  for (const [n, root] of [at.root, at.root + '\\'].entries()) for (const into of ['', 'in/']) {
    const on = (name) => path.join(at.local, into, name), tag = `t${n}${into ? 'in' : 'top'}`;
    await writeFile(on('note.txt'), 'original');
    watch();
    assert.equal((await files.guardedSave(root, into + 'note.txt', old(), 'new text', at.recovery)).kind, 'saved', tag);
    assert.equal(await diskRead(on('note.txt'), 'utf8'), 'new text');
    assert.ok(used.includes(OLD_RENAME), 'went through the network');
    assert.equal((await files.createFile(root, into + 'a.txt', 'made')).kind, 'created');
    await assert.rejects(files.createFile(root, into + 'a.txt', 'again'), { code: 'EEXIST' });
    await files.createDirectory(root, into + tag);
    await files.renameFile(root, into + 'a.txt', 'b.txt');
    await assert.rejects(files.renameFile(root, into + 'b.txt', 'note.txt'), { code: 'EEXIST' });
    await files.moveFile(root, into + 'b.txt', `${into}${tag}/c.txt`);
    assert.equal(await diskRead(on(tag + '/c.txt'), 'utf8'), 'made');
    assert.ok((await files.listDirectory(root, into.slice(0, -1))).some((entry) => entry.name === 'note.txt'));
    const staged = path.join(at.recovery, 'staged'); await writeFile(staged, 'sent');
    assert.equal((await files.replaceFile(root, into + 'note.txt', staged, files.hash('new text'), at.recovery, tag)).kind, 'written');
    assert.equal(await diskRead(on('note.txt'), 'utf8'), 'sent');
    assert.equal((await files.removeFile(root, `${into}${tag}/c.txt`, files.hash('made'), at.recovery, tag)).kind, 'removed');
    assert.deepEqual(await readdir(on(tag)), []);
  }
  assert.deepEqual(await left(at.local), []);
  assert.deepEqual(await drafts(at.recovery), []);
});

test('a folder on a share is not moved into a recovery folder on another disk, and stays whole', { skip }, async (t) => {
  const at = await share(t); if (!at) return;
  watch();
  await assert.rejects(files.moveFile(at.root, 'in', 'kept', { opened: true, folder: true, recovery: at.recovery }), { code: 'EXDEV' });
  assert.equal(await diskRead(path.join(at.local, 'in', 'note.txt'), 'utf8'), 'original');
});

test('a file open in another program on a share is surely not saved: old text, no temp, the draft kept', { skip }, async (t) => {
  const at = await share(t); if (!at) return;
  const other = await open(path.join(at.local, 'note.txt'), 'r');
  watch();
  try {
    const result = await files.guardedSave(at.root, 'note.txt', old(), 'new text', at.recovery);
    assert.deepEqual([result.kind, result.reason, result.code, result.system], ['failed', 'save-failed', 'EBUSY', 'NTSTATUS 0xc0000022']);
  } finally { await other.close(); }
  assert.equal(await diskRead(path.join(at.local, 'note.txt'), 'utf8'), 'original');
  assert.deepEqual(await left(at.local), []);
  assert.equal((await drafts(at.recovery)).length, 1);
  assert.equal((await files.guardedSave(at.root, 'note.txt', old(), 'new text', at.recovery)).kind, 'saved', 'the next save goes through');
});

test("another program's write right before the rename on a share ends as one whole text", { skip }, async (t) => {
  const at = await share(t); if (!at) return;
  const file = path.join(at.local, 'note.txt');
  for (const kind of ['write', 'replace']) {
    await writeFile(file, 'original');
    let wrote = false;
    watch({ before: (call) => { if (call === OLD_RENAME && !wrote) { wrote = true; externalEdit(file, kind); assert.equal(readNow(file), 'competing'); } } });
    assert.equal((await files.guardedSave(at.root, 'note.txt', old(), 'new text', at.recovery)).kind, 'saved');
    assert.ok(wrote);
    assert.equal(await diskRead(file, 'utf8'), 'new text', kind);
  }
  assert.deepEqual(await left(at.local), []);
});
const readNow = (file) => process.getBuiltinModule('node:fs').readFileSync(file, 'utf8');

test('a lost answer is never called saved or not saved, and the cleanup deletes only the temp', { skip }, async (t) => {
  const at = await share(t); if (!at) return;
  const own = await disk();
  for (const [root, local, recovery, call] of [[at.root, at.local, at.recovery, OLD_RENAME], [own.local, own.local, own.recovery, RENAME]]) for (const renamed of [true, false]) {
    const file = path.join(local, 'note.txt'); await writeFile(file, 'original');
    // The draft's own record is renamed in the recovery folder first; only the file's rename loses its answer.
    let lost = false;
    const mine = (kind) => kind === call && !lost && (call === OLD_RENAME || used.filter((k) => k === RENAME).length === 3);
    watch(renamed ? { after: (kind, result) => { if (!mine(kind)) return result; assert.equal(result, 0); lost = true; return LOST; } }
      : { before: (kind) => { if (!mine(kind)) return undefined; lost = true; return LOST; } });
    const result = await files.guardedSave(root, 'note.txt', old(), 'new text', recovery);
    assert.ok(lost);
    assert.deepEqual([result.kind, result.reason], ['failed', 'durability-uncertain']);
    assert.equal(await diskRead(file, 'utf8'), renamed ? 'new text' : 'original');
    assert.deepEqual(await left(local), []);
  }
});

test('a folder flush refused after the rename is uncertain, never "not saved"', { skip }, async () => {
  const { local, recovery } = await disk();
  // The rename goes through, then the folder's own rights stop the flush (it opens the folder for adding files).
  let renames = 0;
  watch({ after: (kind, result) => {
    if (kind === RENAME && ++renames === 3) execFileSync('icacls', [local, '/deny', `${process.env.USERNAME}:(WD)`], { stdio: 'ignore' });
    return result;
  } });
  try {
    const result = await files.guardedSave(local, 'note.txt', old(), 'new text', recovery);
    assert.deepEqual([result.kind, result.reason, result.code], ['failed', 'durability-uncertain', 'EACCES']);
  } finally { execFileSync('icacls', [local, '/remove:d', process.env.USERNAME], { stdio: 'ignore' }); }
  assert.equal(await diskRead(path.join(local, 'note.txt'), 'utf8'), 'new text');
});

test('each answer for a call a drive does not know leads to the older one', { skip }, async () => {
  for (const status of [0xc000000d, 0xc0000003, 0xc00000bb, 0xc0000010]) {
    const { local, recovery } = await disk();
    watch({ before: (kind) => ([RENAME, DELETE].includes(kind) ? status | 0 : undefined) });
    assert.equal((await files.guardedSave(local, 'note.txt', old(), 'new', recovery)).kind, 'saved', status.toString(16));
    assert.equal(await diskRead(path.join(local, 'note.txt'), 'utf8'), 'new');
    assert.equal((await files.removeFile(local, 'note.txt', files.hash('new'), recovery, 'tag')).kind, 'removed');
    assert.deepEqual([await left(local), await drafts(recovery), (await readdir(local)).includes('note.txt')], [[], [], false]);
  }
});

test('on a share a whole folder is renamed, and a file open elsewhere is not replaced', { skip }, async (t) => {
  const at = await share(t); if (!at) return;
  watch();
  await files.moveFile(at.root, 'in', 'renamed', { opened: true, folder: true });
  assert.equal(await diskRead(path.join(at.local, 'renamed', 'note.txt'), 'utf8'), 'original');
  const staged = path.join(at.recovery, 'staged'), other = await open(path.join(at.local, 'note.txt'), 'r'); await writeFile(staged, 'sent');
  try { await assert.rejects(files.replaceFile(at.root, 'note.txt', staged, old(), at.recovery, 'tag'), { code: 'EACCES' }); } finally { await other.close(); }
  assert.equal(await diskRead(path.join(at.local, 'note.txt'), 'utf8'), 'original');
  assert.deepEqual(await left(at.local), []);
});

test('a file deleted on a share while another program has it open goes when that program lets go', { skip }, async (t) => {
  const at = await share(t); if (!at) return;
  const other = await open(path.join(at.local, 'note.txt'), 'r');
  watch();
  try { assert.equal((await files.removeFile(at.root, 'note.txt', old(), at.recovery, 'tag')).kind, 'removed'); } finally { await other.close(); }
  assert.ok(!(await readdir(at.local)).includes('note.txt'));
});

test("a failed flush of the file itself never ends as saved, whatever the disk's answer", { skip }, async () => {
  const { local, recovery } = await disk();
  // The draft's record and its folder are flushed twice each, then the file's own temp.
  let n = 0;
  watch({ flush: () => ++n !== 5 });
  const result = await files.guardedSave(local, 'note.txt', old(), 'new', recovery);
  assert.deepEqual([result.kind, result.reason, result.system], ['failed', 'save-failed', 'Win32 1']);
  assert.equal(await diskRead(path.join(local, 'note.txt'), 'utf8'), 'original');
  assert.deepEqual(await left(local), []);
});

test('Delete permanently of a folder on another drive says why it is refused, and the folder stays whole', { skip, timeout: 60000 }, async (t) => {
  const at = await share(t); if (!at) return;
  const instance = await daemon(t);
  const post = async (route, body) => { const r = await http({ socketPath: instance.credentials.socketPath, route, method: 'POST',
    headers: { ...authenticated(instance.credentials), 'content-type': 'application/json' }, body: JSON.stringify(body) }); return { status: r.status, body: JSON.parse(r.text || '{}') }; };
  // A folder inside the share: its top counts as a whole drive, which opens only after a confirm.
  await mkdir(path.join(at.local, 'in', 'box')); await writeFile(path.join(at.local, 'in', 'box', 'kept.txt'), 'kept');
  const opened = await post('/dev/root', { path: at.root + '\\in' });
  assert.equal(opened.status, 200, JSON.stringify(opened.body));
  assert.deepEqual(await post('/files/remove', { path: 'box', folder: true, permanent: true, root: opened.body.root }), { status: 409, body: { error: 'recovery-elsewhere' } });
  assert.equal(await diskRead(path.join(at.local, 'in', 'box', 'kept.txt'), 'utf8'), 'kept');
});

test("a share of this computer opens nothing its local path does not: P9's own folders and the workspace's locks hold", { skip }, async (t) => {
  const made = await share(t);
  if (!made) return;
  const { local, recovery, root } = made, own = path.join(local, 'own'), name = path.basename(root) + 'in';
  await mkdir(path.join(own, 'deep'), { recursive: true });
  for (const file of ['own/a.txt', 'own/deep/a.txt', '.env']) await writeFile(path.join(local, file), 'original');
  files.guardFolders(own);
  execFileSync('net', ['share', `${name}=${path.join(own, 'deep')}`, `/grant:${process.env.USERNAME},FULL`], { stdio: 'pipe' });
  t.after(() => execFileSync('net', ['share', name, '/delete', '/y'], { stdio: 'ignore' }));
  for (const server of ['localhost', '127.0.0.1', process.env.COMPUTERNAME]) {
    const top = await realpath(`\\\\${server}\\${path.basename(root)}`), deep = await realpath(`\\\\${server}\\${name}`);
    assert.deepEqual(files.namesOf(top), [top, local]); assert.deepEqual(files.namesOf(deep), [deep, path.join(own, 'deep')]);
    for (const [at, file] of [[top, 'own/a.txt'], [path.join(top, 'own'), 'a.txt'], [deep, 'a.txt']]) {
      const closed = { message: 'private-folder' }, o = { opened: true };
      await assert.rejects(files.listDirectory(path.dirname(path.join(at, file)), '', o), closed);
      await assert.rejects(files.readFile(at, file, o), closed);
      await assert.rejects(files.guardedSave(at, file, old(), 'new', recovery, undefined, o), closed);
      await assert.rejects(files.createFile(at, file + '.new', 'new', o), closed);
      await assert.rejects(files.moveFile(at, file, 'moved.txt', o), closed);
      await assert.rejects(files.removeFile(at, file, old(), recovery, 'tag', o), closed);
    }
    await assert.rejects(files.readFile(top, '.env', { opened: true, workspace: local }), { message: 'locked-path' });
    const note = await files.readFile(top, 'in/note.txt', { opened: true });
    assert.equal((await files.guardedSave(top, 'in/note.txt', note.hash, 'from ' + server, recovery, undefined, { opened: true })).kind, 'saved', 'any other folder there');
  }
  assert.equal(await diskRead(path.join(own, 'deep', 'a.txt'), 'utf8'), 'original');
  const all = []; for (let i = 0; i < 50; i++) { await new Promise(setImmediate); const from = performance.now(); files.namesOf(root); all.push(performance.now() - from); }
  t.diagnostic('one look, ms: ' + all.sort((a, b) => a - b)[25].toFixed(2));
});
