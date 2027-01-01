import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, writeFile, readFile, symlink, realpath, readdir } from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { chromium } from '@playwright/test';
import { daemon, http, authenticated, remoteDaemon, passkeyDevice, enrollDevice, loginDevice, ledgerPath } from './helpers.mjs';
import { desktopFolders } from '../packages/files/index.mjs';

// Dev Focus's second root (threat model row 41): a folder outside the workspace that only the desktop sets, after the native
// picker and confirm. Saves name it by its path and go through the guarded save; the phone's listener refuses any root.
const win = process.platform === 'win32';
const hash = (text) => createHash('sha256').update(text).digest('hex');
const call = async (instance, route, method = 'GET', body) => {
  const result = await http({ socketPath: instance.credentials.socketPath, route, method,
    headers: { ...authenticated(instance.credentials), ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: result.status, body: JSON.parse(result.text || '{}') };
};
const folderLink = (target, link) => symlink(target, link, win ? 'junction' : undefined);

test('dev root: home and a drive root need confirmation, the workspace and P9\'s own folders use their existing guards', { timeout: 60000 }, async (t) => {
  const instance = await daemon(t), dir = instance.directory; // the daemon's home is this folder (test/home-fixture.mjs)
  const ownership = win ? path.join(dir, 'local-app-data', 'P9') : path.join(dir, '.local', 'state', 'p9-foundation');
  const set = (folder) => call(instance, '/dev/root', 'POST', { path: folder });
  const unset = async (why) => assert.deepEqual(await call(instance, '/files', 'PUT', { path: 'a.txt', hash: hash(''), content: 'x', root: dir }),
    { status: 409, body: { error: 'dev-root-unset' } }, why);
  await unset('nothing set yet');
  for (const inner of [path.join(instance.state, 'inner'), path.join(instance.recovery, 'inner'), path.join(ownership, 'inner'), path.join(instance.workspace, 'sub')]) await mkdir(inner, { recursive: true });
  await writeFile(path.join(dir, 'file.txt'), 'x');
  for (const wide of [dir, path.parse(dir).root]) {
    assert.deepEqual(await set(wide), { status: 409, body: { error: 'folder-confirmation-required' } });
    await unset('a wide root was not confirmed');
  }
  assert.deepEqual(await set(instance.workspace), { status: 409, body: { error: 'inside-workspace' } });
  const refused = { state: instance.state, 'inside state': path.join(instance.state, 'inner'),
    recovery: instance.recovery, 'inside recovery': path.join(instance.recovery, 'inner'), ownership, 'inside ownership': path.join(ownership, 'inner'), 'a file': path.join(dir, 'file.txt') };
  for (const [name, folder] of Object.entries(refused)) {
    assert.deepEqual(await set(folder), { status: 403, body: { error: 'root-refused' } }, name);
    await unset(name);
  }
  assert.deepEqual(await set(path.join(instance.workspace, 'sub')), { status: 409, body: { error: 'inside-workspace' } });
  assert.deepEqual(await set(path.join(dir, 'missing')), { status: 404, body: { error: 'root-not-found' } });
  for (const body of [{ path: 'relative' }, { path: dir, extra: 1 }, { path: 1 }, ['x']]) assert.equal((await call(instance, '/dev/root', 'POST', body)).status, 400, JSON.stringify(body));
  await unset('after the bad requests');
  console.log('PASS dev root offers wide folders for confirmation and refuses private folders and invalid paths');
});

// Server mode's Open Folder (rows 41/50 adds): main asks where a typed path really is before it asks the user, so a link inside
// the workspace that points outside gets the question, as the local picker's realpath gives it. The check sets nothing.
test('dev root check: a link inside the workspace that points outside is outside, and the check sets no root', { timeout: 60000 }, async (t) => {
  const instance = await daemon(t), dir = instance.directory, outside = path.join(dir, 'elsewhere');
  await mkdir(outside, { recursive: true }); await mkdir(path.join(instance.workspace, 'src'), { recursive: true });
  await folderLink(outside, path.join(instance.workspace, 'away'));
  await folderLink(path.join(instance.workspace, 'src'), path.join(instance.workspace, 'near'));
  const check = (folder) => call(instance, '/dev/root', 'POST', { path: folder, check: true });
  const ws = await realpath(instance.workspace), real = await realpath(outside);
  const off = await check(path.join(instance.workspace, 'away'));
  assert.deepEqual([off.status, off.body.root, off.body.workspace, off.body.inside, off.body.wide], [200, real, ws, false, false]);
  assert.ok(off.body.grant, 'the outside folder has a confirmation preview');
  assert.deepEqual(await call(instance, '/files', 'PUT', { path: 'a.txt', hash: hash(''), content: 'x', root: real }), { status: 409, body: { error: 'dev-root-unset' } }, 'the check set no root');
  assert.deepEqual(await check(path.join(instance.workspace, 'near')), { status: 200, body: { root: path.join(ws, 'src'), workspace: ws, inside: true } });
  assert.deepEqual(await check(instance.workspace), { status: 200, body: { root: ws, workspace: ws, inside: true } });
  const home = await check(dir);
  assert.deepEqual([home.status, home.body.wide], [200, true], 'home has a wide-folder warning');
  assert.deepEqual(await check(path.join(dir, 'missing')), { status: 404, body: { error: 'root-not-found' } });
  for (const body of [{ path: 'relative', check: true }, { path: dir, check: true, extra: 1 }]) assert.equal((await call(instance, '/dev/root', 'POST', body)).status, 400, JSON.stringify(body));
});

test('dev root: saves stay inside it, through the guarded save, and the workspace keeps its own', { timeout: 60000 }, async (t) => {
  const instance = await daemon(t), dir = instance.directory;
  const outside = path.join(dir, 'outside'), elsewhere = path.join(dir, 'elsewhere');
  await mkdir(outside); await mkdir(elsewhere);
  await writeFile(path.join(elsewhere, 'b.txt'), 'keep\n');
  await folderLink(elsewhere, path.join(outside, 'link'));
  assert.deepEqual(await call(instance, '/dev/root', 'POST', { path: outside }), { status: 200, body: { root: await realpath(outside) } });
  const real = await realpath(outside), dev = (method, body) => call(instance, '/files', method, { ...body, root: real });

  assert.equal((await dev('POST', { path: 'new.txt', content: 'one\n' })).status, 201);
  assert.equal(await readFile(path.join(outside, 'new.txt'), 'utf8'), 'one\n');
  assert.deepEqual((await readdir(instance.workspace)).sort(), ['note.txt']);
  assert.equal((await dev('POST', { path: 'new.txt', content: 'again\n' })).status, 409, 'create never replaces');
  assert.equal((await dev('PUT', { path: 'new.txt', hash: hash('one\n'), content: 'two\n' })).body.kind, 'saved');
  assert.equal(await readFile(path.join(outside, 'new.txt'), 'utf8'), 'two\n');
  // A save on stale bytes is a conflict; the disk keeps the other change and the draft goes to recovery, outside the root.
  const stale = await dev('PUT', { path: 'new.txt', hash: hash('one\n'), content: 'three\n' });
  assert.deepEqual([stale.status, stale.body.kind], [409, 'conflict']);
  assert.equal(await readFile(path.join(outside, 'new.txt'), 'utf8'), 'two\n');
  assert.ok((await readdir(instance.recovery)).some((name) => name.startsWith('.p9-conflict-')));
  // Out of the root: .., an absolute path, a link out. The folder the link reaches is unchanged.
  for (const name of ['../escape.txt', path.join(elsewhere, 'b.txt'), 'link/b.txt', 'link/new.txt']) {
    const saved = await dev('PUT', { path: name, hash: hash('keep\n'), content: 'owned\n' }), made = await dev('POST', { path: name, content: 'owned\n' });
    assert.ok(saved.status >= 400 && made.status >= 400, name + ': ' + saved.status + ' ' + made.status);
  }
  assert.equal(await readFile(path.join(elsewhere, 'b.txt'), 'utf8'), 'keep\n');
  assert.deepEqual((await readdir(elsewhere)).sort(), ['b.txt']);
  assert.deepEqual((await readdir(dir)).filter((name) => name === 'escape.txt'), []);
  // The person's own folder: File protection locks no name in it (.env, _private, .git, secrets are made, listed, read, saved,
  // renamed and deleted), while the workspace keeps its locks (dev-explorer.test.mjs).
  assert.equal((await dev('POST', { path: '.env', content: 'KEY=1\n' })).status, 201);
  for (const folder of ['_' + 'private', '.git', 'secrets']) assert.equal((await dev('POST', { path: folder, folder: true })).status, 201, folder);
  assert.equal((await dev('POST', { path: '_' + 'private/notes.md', content: 'mine\n' })).status, 201);
  assert.equal((await dev('PUT', { path: '.env', hash: hash('KEY=1\n'), content: 'KEY=2\n' })).body.kind, 'saved');
  assert.equal(await readFile(path.join(outside, '.env'), 'utf8'), 'KEY=2\n');
  assert.equal((await dev('PATCH', { path: '_' + 'private/notes.md', to: 'secrets/notes.md' })).status, 200);
  assert.equal((await call(instance, '/files/remove', 'POST', { path: 'secrets/notes.md', hash: hash('mine\n'), root: real })).status, 200);
  assert.deepEqual((await readdir(path.join(outside, 'secrets'))), []);
  // Whole folders rename and delete there; a delete moves the folder, all of it, into the recovery folder.
  await mkdir(path.join(outside, 'box', 'inner'), { recursive: true }); await writeFile(path.join(outside, 'box', 'inner', 'f.txt'), 'f\n');
  assert.deepEqual(await dev('PATCH', { path: 'box', to: 'box2', folder: true }), { status: 200, body: { kind: 'moved' } });
  assert.equal(await readFile(path.join(outside, 'box2', 'inner', 'f.txt'), 'utf8'), 'f\n');
  assert.deepEqual((await dev('PATCH', { path: 'box2', to: 'box2/inner/box3', folder: true })).body, { error: 'into-itself' });
  assert.deepEqual((await dev('PATCH', { path: 'box2', to: 'secrets', folder: true })).body, { error: 'file-exists' }, 'never over a folder there');
  assert.ok((await dev('PATCH', { path: 'link', to: 'link2', folder: true })).status >= 400, 'a link is not a folder');
  assert.ok((await dev('PATCH', { path: 'new.txt', to: 'new2.txt', folder: true })).status >= 400, 'a file is not a folder');
  assert.equal((await call(instance, '/files/remove', 'POST', { path: 'box2', folder: 'yes', root: real })).status, 400);
  const removed = await call(instance, '/files/remove', 'POST', { path: 'box2', folder: true, root: real });
  assert.deepEqual([removed.status, removed.body.kind], [200, 'removed']);
  // In the system trash (Windows: the recovery folder). Real paths both: Windows may give one side in its short form (RUNNER~1).
  const win = process.platform === 'win32', kept = (body) => body.trash ?? body.recovery;
  const trashFiles = win ? instance.recovery : path.join(instance.directory, '.local', 'share', 'Trash', 'files');
  assert.equal(await realpath(path.dirname(kept(removed.body))), await realpath(trashFiles));
  assert.equal(await readFile(path.join(kept(removed.body), 'inner', 'f.txt'), 'utf8'), 'f\n');
  assert.equal((await readdir(outside)).includes('box2'), false);
  assert.deepEqual(await call(instance, '/files/remove', 'POST', { path: 'box2', folder: true, root: real }), { status: 404, body: { kind: 'gone' } });
  // A long name of many-byte characters is kept under a name cut to 255 bytes, whole characters only.
  const wide = '語'.repeat(80);
  await mkdir(path.join(outside, wide));
  const keptWide = await call(instance, '/files/remove', 'POST', { path: wide, folder: true, root: real });
  assert.equal(keptWide.status, 200, JSON.stringify(keptWide.body));
  assert.ok(Buffer.byteLength(path.basename(kept(keptWide.body))) <= 255 && path.basename(kept(keptWide.body)).endsWith('語'));
  // P9's own temporary names stay locked there.
  assert.equal((await dev('POST', { path: '.p9-save-x', content: 'x' })).status, 400);
  // In the workspace a folder may hold names File protection locks: a whole folder stays refused there.
  await mkdir(path.join(instance.workspace, 'wbox'));
  assert.deepEqual(await call(instance, '/files', 'PATCH', { path: 'wbox', to: 'wbox2', folder: true }), { status: 403, body: { error: 'folder-in-workspace' } });
  assert.deepEqual(await call(instance, '/files/remove', 'POST', { path: 'wbox', folder: true }), { status: 403, body: { error: 'folder-in-workspace' } });
  assert.deepEqual(await readdir(path.join(instance.workspace, 'wbox')), []);
  // A save names the root main set; one naming another folder (a page of a folder Dev Focus has left) is refused.
  for (const root of [elsewhere, 'dev', real + path.sep]) assert.deepEqual((await call(instance, '/files', 'POST', { path: 'x.txt', content: 'x', root })).body, { error: 'dev-root-changed' }, root);
  assert.deepEqual((await call(instance, '/files', 'PUT', { path: 'new.txt', hash: hash('two\n'), content: 'x', root: elsewhere })).body, { error: 'dev-root-changed' });
  // A save without root is still the workspace's.
  assert.equal((await call(instance, '/files', 'PUT', { path: 'note.txt', hash: hash('original'), content: 'changed' })).body.kind, 'saved');
  assert.equal(await readFile(path.join(instance.workspace, 'note.txt'), 'utf8'), 'changed');
  // Back to the workspace: the root is gone.
  assert.deepEqual(await call(instance, '/dev/root', 'POST', { path: null }), { status: 200, body: { root: null } });
  assert.deepEqual((await dev('PUT', { path: 'new.txt', hash: hash('two\n'), content: 'x' })).body, { error: 'dev-root-unset' });
  assert.equal(await readFile(path.join(outside, 'new.txt'), 'utf8'), 'two\n');
  console.log('PASS dev root saves: create and guarded save inside it, conflict kept on disk, .., absolute, link out and locked names refused, unset after Back to workspace');
});

// P15 (threat model row 41, changed 2026-10-28): the phone sets its own outside folder, with Dev Focus's checks, and reads
// and saves there through the guarded writer; it never reaches Dev Focus's folder, and the desktop's is never moved by it.
test('dev root: an In P9 project\'s own files/ (inside P9\'s state) opens, saves and takes new files; the state around it stays refused', { timeout: 60000 }, async (t) => {
  const instance = await daemon(t);
  const project = (await call(instance, '/projects', 'POST', { name: 'Own', work: { kind: 'p9' } })).body.project.id;
  const home = path.join(path.dirname(ledgerPath(instance)), 'projects'); // projects live in P9's ownership folder
  const files = await realpath(path.join(home, project, 'files'));
  assert.deepEqual(await call(instance, '/dev/root', 'POST', { path: files }), { status: 200, body: { root: files } });
  const dev = (method, body) => call(instance, '/files', method, { ...body, root: files });
  assert.deepEqual((await dev('POST', { path: 'a.txt', content: 'one\n' })).status, 201, 'a new file in the project');
  assert.equal(await readFile(path.join(files, 'a.txt'), 'utf8'), 'one\n');
  const saved = await dev('PUT', { path: 'a.txt', hash: hash('one\n'), content: 'two\n' });
  assert.deepEqual([saved.status, saved.body.kind], [200, 'saved'], JSON.stringify(saved.body));
  assert.equal(await readFile(path.join(files, 'a.txt'), 'utf8'), 'two\n');
  // The project's folder above files/, another folder in the state, and a made-up project id stay refused.
  for (const folder of [path.dirname(files), home, path.join(home, '00000000-0000-0000-0000-000000000000', 'files')]) {
    await mkdir(folder, { recursive: true });
    assert.deepEqual(await call(instance, '/dev/root', 'POST', { path: folder }), { status: 403, body: { error: 'root-refused' } }, folder);
  }
  console.log('PASS dev root: an In P9 project\'s files/ opens in Dev Focus, saves and new files land there, the state around it refused');
});

test('P15: the phone opens its own outside folder (checked as Dev Focus\'s), reads and saves there, and never touches Dev Focus\'s', { timeout: 60000, skip: win && 'Windows CI has no Playwright Chromium' }, async (t) => {
  const server = await remoteDaemon(t), outside = path.join(server.directory, 'outside'), desk = path.join(server.directory, 'desk');
  await mkdir(outside); await mkdir(desk);
  await writeFile(path.join(outside, 'a.txt'), 'one\n'); await writeFile(path.join(desk, 'd.txt'), 'desk\n');
  // The person's own folder: File protection locks no name in it, so its .env and _private list and read.
  await writeFile(path.join(outside, '.env'), 'KEY=1\n'); await mkdir(path.join(outside, '_' + 'private'));
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const session = await enrollDevice(server, await passkeyDevice(browser, server, 'phone'));
  const op = () => ({ 'x-p9-op': crypto.randomUUID() });
  const setRoot = (value, extra) => server.remote('/files/root', { method: 'POST', session, body: { path: value, ...extra }, headers: op() });
  const save = (root, file = 'a.txt', from = 'one\n') => server.remote('/files', { method: 'PUT', session, body: { path: file, hash: hash(from), content: 'phone\n', root }, headers: op() });
  const desktopRoot = (await server.desk('/dev/root', 'POST', { path: desk })).body.root;
  // Dev Focus's routes stay desktop-only, and its folder is not the phone's.
  assert.equal((await server.remote('/dev/root', { method: 'POST', session, body: { path: server.directory }, headers: op() })).status, 404);
  assert.deepEqual([(await save(desktopRoot, 'd.txt', 'desk\n')).status, (await save('dev')).status], [409, 409]);
  // A broad root waits for a separate confirmation. Private and workspace roots and relative paths are refused.
  assert.deepEqual([(await setRoot(server.directory)).body.error, (await setRoot(server.workspace)).body.error, (await setRoot('outside')).status], ['folder-confirmation-required', 'inside-workspace', 400]);
  await mkdir(path.join(server.workspace, 'inner'));
  assert.equal((await setRoot(path.join(server.workspace, 'inner'))).body.error, 'inside-workspace');
  // Opened: it lists, reads and saves there, by the path the daemon returned.
  assert.equal((await setRoot(outside)).body.error, 'folder-confirmation-required');
  const preview = await setRoot(outside, { check: true });
  assert.equal(preview.body.wide, false);
  const opened = await setRoot(outside, { grant: preview.body.grant });
  assert.deepEqual([opened.status, opened.body.root], [200, await realpath(outside)]);
  assert.deepEqual((await server.remote('/files/root', { session })).body, { root: opened.body.root });
  const q = (route, file) => server.remote(route + '?' + new URLSearchParams({ path: file, root: opened.body.root }), { session });
  assert.deepEqual((await q('/files/list', '')).body.entries.map((entry) => entry.name).sort(), ['.env', '_' + 'private', 'a.txt']);
  assert.equal((await q('/files', 'a.txt')).body.content, 'one\n');
  assert.equal((await q('/files', '.env')).body.content, 'KEY=1\n');
  // Its cookie without its token reads nothing there.
  for (const [route, file] of [['/files/root', ''], ['/files/list', ''], ['/files', 'a.txt'], ['/files/image', 'a.txt'], ['/files/folders', outside]]) {
    const bare = await server.remote(route + '?' + new URLSearchParams({ path: file, root: opened.body.root }), { headers: { cookie: 'p9s=' + session.token } });
    assert.deepEqual([bare.status, bare.body.error], [403, 'P9 was updated: close and open it again'], route);
  }
  assert.equal((await save(opened.body.root)).body.kind, 'saved');
  assert.equal(await readFile(path.join(outside, 'a.txt'), 'utf8'), 'phone\n');
  // Out of it is refused (.. or a link), another root is dev-root-changed, and Dev Focus's folder is untouched.
  assert.equal((await server.remote('/files', { method: 'PUT', session, body: { path: '../desk/d.txt', hash: hash('desk\n'), content: 'x\n', root: opened.body.root }, headers: op() })).body.kind === 'saved', false);
  assert.equal((await save(desktopRoot, 'd.txt', 'desk\n')).body.error, 'dev-root-changed');
  assert.equal(await readFile(path.join(desk, 'd.txt'), 'utf8'), 'desk\n');
  assert.equal((await server.desk('/files/root', 'GET')).status, 404, 'the desktop sets its folder through main');
  // Back to workspace: the root is unset, a save naming it is refused, the workspace save works.
  assert.deepEqual((await setRoot(null)).body, { root: null });
  assert.equal((await save(opened.body.root, 'a.txt', 'phone\n')).body.error, 'dev-root-unset');
  const own = await server.remote('/files', { method: 'PUT', session, body: { path: 'note.txt', hash: hash('original'), content: 'phone\n' }, headers: op() });
  assert.equal(own.body.kind, 'saved', own.text);
  console.log('PASS P15: the phone opened its own folder (home, workspace, inside-workspace and relative refused), listed, read and saved there; Dev Focus\'s folder untouched; Back to workspace unset it');
});

test('P15: each paired phone has its own outside folder; another phone can neither see nor act in it, and a lock or revoke drops only that phone\'s', { timeout: 60000, skip: win && 'Windows CI has no Playwright Chromium' }, async (t) => {
  const server = await remoteDaemon(t), mine = path.join(server.directory, 'phone-a'), theirs = path.join(server.directory, 'phone-b');
  await mkdir(mine); await mkdir(theirs);
  await writeFile(path.join(mine, 'a.txt'), 'one\n');
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const a = await enrollDevice(server, await passkeyDevice(browser, server, 'phone-a'));
  const phoneB = await passkeyDevice(browser, server, 'phone-b'), b = await enrollDevice(server, phoneB);
  const op = () => ({ 'x-p9-op': crypto.randomUUID() });
  const send = (session, method, route, body) => server.remote(route, { method, session, body, headers: op() });
  const pick = async (session, path) => {
    const preview = await send(session, 'POST', '/files/root', { path, check: true });
    assert.equal(preview.status, 200, preview.text);
    return send(session, 'POST', '/files/root', { path, grant: preview.body.grant });
  };
  const root = (await pick(a, mine)).body.root;
  assert.equal(root, await realpath(mine));
  assert.deepEqual([(await server.remote('/files/root', { session: a })).body, (await server.remote('/files/root', { session: b })).body], [{ root }, { root: null }], 'A sees its folder, B none');
  // B naming A's folder is refused for a list, a read, a save, create, rename and delete, and A's file is untouched.
  assert.deepEqual([(await server.remote('/files/list?' + new URLSearchParams({ path: '', root }), { session: b })).status, (await server.remote('/files?' + new URLSearchParams({ path: 'a.txt', root }), { session: b })).status], [409, 409], 'B lists and reads nothing in A\'s folder');
  const asB = [['PUT', '/files', { path: 'a.txt', hash: hash('one\n'), content: 'b\n', root }], ['POST', '/files', { path: 'b.txt', content: 'b', root }], ['PATCH', '/files', { path: 'a.txt', to: 'moved.txt', root }], ['POST', '/files/remove', { path: 'a.txt', hash: hash('one\n'), root }]];
  for (const [method, route, body] of asB) assert.equal((await send(b, method, route, body)).status, 409, method + ' ' + route + ' by B in A\'s folder');
  assert.deepEqual((await readdir(mine)).sort(), ['a.txt']);
  assert.equal(await readFile(path.join(mine, 'a.txt'), 'utf8'), 'one\n');
  // B opening its own folder leaves A's as it was; A still saves there.
  assert.equal((await pick(b, theirs)).status, 200);
  assert.deepEqual((await server.remote('/files/root', { session: a })).body, { root });
  assert.equal((await send(a, 'POST', '/files', { path: 'mine.txt', content: 'a', root })).status, 201);
  // Locking B drops its folder (it reads none once signed in again) and leaves A's.
  assert.equal((await server.desk('/devices/' + b.device + '/lock', 'POST')).status, 200);
  assert.deepEqual((await server.remote('/files/root', { session: a })).body, { root });
  const again = await loginDevice(server, phoneB);
  assert.equal(again.result.status, 200, again.result.text);
  assert.deepEqual((await server.remote('/files/root', { session: again })).body, { root: null });
  assert.equal((await send(again, 'POST', '/files/root', { path: theirs })).status, 200);
  // Revoking A drops its folder: B's is still there.
  assert.equal((await server.desk('/devices/' + a.device + '/revoke', 'POST')).status, 200);
  assert.deepEqual((await server.remote('/files/root', { session: again })).body, { root: await realpath(theirs) });
  console.log('PASS P15: two phones, two outside folders; B refused (409) for list, read, save, create, rename and delete in A\'s; A\'s kept when B opened its own; a lock drops only B\'s, a revoke only A\'s');
});

// A workspace change sending Dev Focus back to the new workspace: test/workspace-change.test.mjs runs both successes.

// v0.1.6 U1/U5: Unrestricted mode (agent lock off and File protection off) lets home be the root; saves and new files work
// in it, never inside P9's state, recovery or ownership folder. Either switch back on refuses home again.
test('confirmed home root saves work with both switches on and P9\'s own folders stay private', { timeout: 60000 }, async (t) => {
  const instance = await daemon(t), dir = instance.directory;
  const ownership = win ? path.join(dir, 'local-app-data', 'P9') : path.join(dir, '.local', 'state', 'p9-foundation');
  const set = (folder) => call(instance, '/dev/root', 'POST', { path: folder });
  assert.deepEqual(await set(dir), { status: 409, body: { error: 'folder-confirmation-required' } });
  await call(instance, '/agent-lock', 'POST', { on: true });
  const real = await realpath(dir);
  const checked = await call(instance, '/dev/root', 'POST', { path: dir, check: true });
  assert.equal(checked.body.wide, true);
  assert.deepEqual(await call(instance, '/dev/root', 'POST', { path: real, grant: checked.body.grant }), { status: 200, body: { root: real } });
  const dev = (method, body) => call(instance, '/files', method, { ...body, root: real });
  assert.equal((await dev('POST', { path: 'made.txt', content: 'one\n' })).status, 201);
  assert.equal((await dev('PUT', { path: 'made.txt', hash: hash('one\n'), content: 'two\n' })).body.kind, 'saved', 'a save in a root that holds recovery');
  assert.equal(await readFile(path.join(dir, 'made.txt'), 'utf8'), 'two\n');
  assert.equal((await dev('PUT', { path: 'workspace/note.txt', hash: hash('original'), content: 'edited' })).body.kind, 'saved', 'the workspace through home');
  await writeFile(path.join(instance.state, 'keep.txt'), 'keep');
  await writeFile(path.join(instance.recovery, 'keep.txt'), 'keep');
  await mkdir(ownership, { recursive: true }); await writeFile(path.join(ownership, 'keep.txt'), 'keep');
  // Review 2 M1: the desktop's data folder (P9's ssh key) as well; the daemon has no XDG_CONFIG_HOME here, and on Windows
  // its APPDATA is the fixture's roaming-app-data (helpers.mjs).
  const desktop = desktopFolders({ home: dir, env: win ? { APPDATA: path.join(dir, 'roaming-app-data') } : {} });
  for (const folder of desktop) { await mkdir(folder, { recursive: true }); await writeFile(path.join(folder, 'keep.txt'), 'keep'); }
  for (const folder of [instance.state, instance.recovery, ownership, ...desktop]) {
    const inner = path.relative(real, await realpath(folder)).split(path.sep).join('/'); // the daemon takes '/' only (unsafe-path refuses '\')
    assert.deepEqual(await dev('POST', { path: inner + '/new.txt', content: 'x' }), { status: 403, body: { error: 'private-folder' } }, inner + ' create');
    assert.equal((await dev('PUT', { path: inner + '/keep.txt', hash: hash('keep'), content: 'x' })).status, 403, inner + ' save');
    assert.equal(await readFile(path.join(folder, 'keep.txt'), 'utf8'), 'keep', inner + ' unchanged');
  }
  // A whole folder that holds P9's state is neither renamed nor deleted.
  const holder = path.relative(real, await realpath(instance.state)).split(path.sep)[0];
  assert.deepEqual(await call(instance, '/files/remove', 'POST', { path: holder, folder: true, root: real }), { status: 403, body: { error: 'private-folder' } }, holder + ' delete');
  assert.deepEqual(await dev('PATCH', { path: holder, to: holder + '-moved', folder: true }), { status: 403, body: { error: 'private-folder' } }, holder + ' rename');
  assert.equal(await readFile(path.join(instance.state, 'keep.txt'), 'utf8'), 'keep');
  // Nor the workspace or a folder inside it (a folder holding it is the same check: holdsWorkspace looks both ways).
  const ws = path.relative(real, await realpath(instance.workspace)).split(path.sep);
  await mkdir(path.join(instance.workspace, 'inner'), { recursive: true });
  for (const each of [ws.join('/'), [...ws, 'inner'].join('/')]) {
    assert.deepEqual(await call(instance, '/files/remove', 'POST', { path: each, folder: true, root: real }), { status: 403, body: { error: 'folder-in-workspace' } }, each + ' delete');
    assert.deepEqual(await dev('PATCH', { path: each, to: each + '-moved', folder: true }), { status: 403, body: { error: 'folder-in-workspace' } }, each + ' rename');
  }
  assert.ok((await readdir(instance.workspace)).includes('inner'));
  assert.deepEqual(await set(instance.state), { status: 403, body: { error: 'root-refused' } }, 'a root inside state is still refused');
  await set(null);
  assert.deepEqual(await set(dir), { status: 409, body: { error: 'folder-confirmation-required' } }, 'opening home again requires a fresh confirmation');
  console.log('PASS home warning is independent of both switches and protected paths remain guarded');
});
