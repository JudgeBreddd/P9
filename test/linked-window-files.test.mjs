// What another machine's P9 window may open here through the link: a chat's own files in any mode, a file anywhere else only while
// the chat is in Unrestricted mode and agents are not locked, to read only. Without a browser, so it runs on Windows too.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { chmod, mkdir, mkdtemp, readFile, realpath, rename, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createPeerChat } from '../apps/desktop/peer-chat.mjs';
import { ledgerPath } from './helpers.mjs';
import { linkPeers, startPeer } from './link-peers.mjs';

const WIDE = 'Bypass permissions', WINDOWS = process.platform === 'win32';
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
const PDF = Buffer.concat([Buffer.from('%PDF-1.4 '), Buffer.alloc(5 * 1024 * 1024, 7)]); // two pieces
const until = async (check, what) => { for (const end = Date.now() + 15000; !await check();) { assert.ok(Date.now() < end, 'timeout: ' + what); await new Promise((r) => setTimeout(r, 50)); } };

async function setUp(t, more = {}) {
  // Windows CI gives its temp folder by a short name (RUNNER~1), and P9 opens a project's own files only by the full one.
  if (WINDOWS) { const full = await realpath(os.tmpdir()); for (const key of ['TEMP', 'TMP']) process.env[key] = full; }
  const here = await startPeer(t, 'here'), far = await startPeer(t, 'far', null, { agents: true, ...more });
  assert.equal((await linkPeers(here, far)).status, 200);
  const peer = (await here.desk('/machines/links')).body.links[0].machineId, chat = (await far.desk('/chat', 'POST', { provider: 'claude' })).body.conversation;
  const peers = createPeerChat({ daemonRequest: async (_state, method, route, body) => here.desk(route, method, body) });
  const ask = (method, route, body) => peers.request(null, peer, method, route, body);
  const dir = await realpath(await mkdtemp(path.join(os.tmpdir(), 'p9-far-'))), at = (...name) => path.join(dir, ...name);
  const ends = async () => (await far.desk('/chat/events?after=0&only=' + chat)).body.events.filter((e) => e.type === 'turn-end').length;
  return { far, chat, ask, at,
    mode: async (mode) => { const before = await ends(); assert.equal((await far.desk(`/chat/${chat}/prompt`, 'POST', { text: 'go on', mode })).status, 202); await until(async () => await ends() > before, 'the turn in ' + mode); },
    lock: async (on) => assert.equal((await far.desk('/agent-lock', 'POST', { on })).status, 200),
    read: (file, where = { source: chat }) => ask('GET', '/files?' + new URLSearchParams({ path: file, ...where })),
    image: (file, where = { source: chat }) => ask('GET', '/files/image?' + new URLSearchParams({ path: file, ...where })),
    piece: (text, offset = 0) => ask('POST', `/chat/${chat}/found-piece`, { text, offset }),
    find: async (text) => (await ask('POST', `/chat/${chat}/paths`, { paths: [text] })).body.found[0] };
}

test('a linked machine\'s window opens a file outside the workspace only in Unrestricted mode with agents not locked', { timeout: 180000 }, async (t) => {
  const w = await setUp(t), { at, chat } = w;
  await writeFile(at('note.txt'), 'words\n'); await writeFile(at('shot.png'), PNG); await writeFile(at('doc.pdf'), PDF);
  const opens = async (yes, what) => {
    // The path need not be in a reply: the same rule answers a path no reply names.
    const got = [await w.read(at('note.txt')), await w.image(at('shot.png')), await w.piece(at('doc.pdf'))];
    assert.deepEqual(got.map((r) => r.status === 200), [yes, yes, yes], what + ' ' + JSON.stringify(got.map((r) => [r.status, r.body.error])));
    const found = await w.find(at('note.txt')); assert.deepEqual([found?.view, found?.save], yes ? [true, undefined] : [undefined, undefined], what);
    return got;
  };
  await opens(false, 'a new chat');
  for (const mode of ['Plan', 'Manual', 'Accept edits', 'Auto']) { await w.mode(mode); await opens(false, mode); }
  await w.mode(WIDE);
  const [text, image, pdf] = await opens(true, WIDE);
  assert.deepEqual([text.body.content, image.body.mimeType, Buffer.from(pdf.body.data, 'base64').subarray(0, 8).toString()], ['words\n', 'image/png', '%PDF-1.4']);
  // A lock or a narrower mode between two pieces lets no further one out.
  const second = Buffer.from(pdf.body.data, 'base64').length; assert.ok(second < PDF.length);
  await w.lock(true); await opens(false, 'agents locked'); assert.notEqual((await w.piece(at('doc.pdf'), second)).status, 200, 'locked between two pieces');
  await w.lock(false); assert.equal((await w.piece(at('doc.pdf'), second)).status, 200);
  await w.mode('Manual'); assert.notEqual((await w.piece(at('doc.pdf'), second)).status, 200, 'the mode changed between two pieces');
  await opens(false, 'Manual again');
});

test('a linked machine\'s window saves, lists and runs nothing outside the workspace, and keys, locked names and programs stay closed', { timeout: 120000 }, async (t) => {
  const w = await setUp(t), { at, chat } = w; await w.mode(WIDE);
  for (const dir of ['.ssh', '_private']) { await mkdir(at(dir)); for (const name of ['plan.txt', 'plan.pdf']) await writeFile(at(dir, name), 'closed words'); }
  await writeFile(at('note.txt'), 'first\n'); await writeFile(at('server.key'), 'closed words'); await writeFile(at('.env'), 'closed words'); await writeFile(at('run.zip'), 'PK');
  const closed = [[at('.ssh', 'plan.txt'), 'sign-in-file'], [at('server.key'), 'sign-in-file'], [at('_private', 'plan.txt'), 'locked-path'], [at('.env'), 'locked-path']];
  if (!WINDOWS) { await symlink(at('.ssh', 'plan.txt'), at('to-key.txt')); closed.push([at('to-key.txt'), 'sign-in-file'], ['/proc/self/environ', 'system-file']); }
  for (const [file, error] of closed) for (const ask of [w.read, w.image]) { const got = await ask(file); assert.deepEqual([got.status, got.body.error], [403, error], file); }
  const key = await w.piece(at('.ssh', 'plan.pdf')); assert.deepEqual([key.status, key.body.error], [403, 'sign-in-file'], 'so the page can say why');
  assert.equal((await w.piece(at('_private', 'plan.pdf'))).status, 404);
  const own = path.join(await realpath(w.far.state), 'note.pdf'); await writeFile(own, '%PDF closed'); assert.equal((await w.piece(own)).status, 404, 'P9\'s own folder');
  assert.notEqual((await w.read(path.join(path.dirname(own), 'daemon.json'))).status, 200);
  if (!WINDOWS) { await chmod(at('run.zip'), 0o755); assert.deepEqual([(await w.piece(at('run.zip'))).body.error], ['program']); }
  const save = await w.ask('PUT', '/files', { path: at('note.txt'), source: chat, hash: createHash('sha256').update('first\n').digest('hex'), content: 'no' });
  assert.deepEqual([save.status, save.body.error, await readFile(at('note.txt'), 'utf8')], [403, 'outside-folder', 'first\n'], 'in Unrestricted mode too');
  for (const where of [{ source: chat }, { chat }]) assert.notEqual((await w.ask('GET', '/files/list?' + new URLSearchParams({ path: at(), ...where }))).status, 200);
});

test('a linked machine\'s window cannot set a folder outside the workspace and read, list or save in it', { timeout: 120000 }, async (t) => {
  const w = await setUp(t), root = w.at(); await writeFile(w.at('note.txt'), 'first\n'); await w.mode('Manual'); await w.lock(true);
  const check = await w.ask('POST', '/files/root', { path: root, check: true }), grant = await w.ask('POST', '/files/root', { path: root, grant: check.body.grant ?? 'none' });
  const got = [check, grant, await w.read('note.txt', { root }), await w.ask('GET', '/files/list?' + new URLSearchParams({ path: '', root })),
    await w.ask('PUT', '/files', { path: 'note.txt', root, hash: createHash('sha256').update('first\n').digest('hex'), content: 'no' })];
  assert.deepEqual([got.map((r) => r.status), await readFile(w.at('note.txt'), 'utf8')], [[404, 404, 409, 409, 409], 'first\n']);
});

test('the chat\'s own temp folder and its project\'s own files open in a linked machine\'s window in any mode', { timeout: 120000 }, async (t) => {
  const w = await setUp(t), own = path.dirname(ledgerPath({ directory: await realpath(w.far.directory) })); await w.lock(true);
  const project = (await w.far.desk('/projects', 'POST', { name: 'P', work: { kind: 'p9' } })).body.project.id, files = path.join(own, 'projects', project, 'files');
  await mkdir(files, { recursive: true }); await writeFile(path.join(files, 'plan.md'), 'the plan'); await writeFile(path.join(files, '.env'), 'closed words');
  const plan = await w.read('plan.md', { project }), there = (await w.far.desk('/files?' + new URLSearchParams({ path: 'plan.md', project }))).body;
  assert.deepEqual([plan.status, plan.body.content], [200, 'the plan'], JSON.stringify([plan.body, 'in its own window', there]));
  assert.notEqual((await w.read('.env', { project })).status, 200);
  assert.equal((await w.ask('GET', '/files/list?' + new URLSearchParams({ path: '', project }))).status, 404, 'no folder list');
  const temp = path.join(own, 'tmp', w.chat.replace(/-/g, '').slice(0, 12)); await mkdir(temp, { recursive: true });
  await writeFile(path.join(temp, 'out.txt'), 'made here'); await writeFile(path.join(temp, 'out.pdf'), '%PDF made'); await writeFile(path.join(temp, '.env'), 'closed words');
  const found = await w.find(path.join(temp, 'out.txt')); assert.deepEqual([found?.chat, found?.view], [true, true]);
  assert.equal((await w.read(found.real, { chat: w.chat })).body.content, 'made here');
  assert.equal((await w.piece(path.join(temp, 'out.pdf'))).status, 200);
  assert.notEqual((await w.read(path.join(temp, '.env'), { chat: w.chat })).status, 200);
});

test('agents locked while a file is read for a linked machine\'s window: nothing of it goes out', { skip: WINDOWS ? 'the hold works on a file opened by its name, which Windows does not' : false, timeout: 120000 }, async (t) => {
  const hold = path.join(await mkdtemp(path.join(os.tmpdir(), 'p9-hold-')), 'h');
  const w = await setUp(t, { env: { P9_HOLD_OPEN: hold, NODE_OPTIONS: '--import=' + pathToFileURL(path.resolve('test/hold-open.mjs')) } }), { at } = w; await w.mode(WIDE);
  for (const [n, [name, ask]] of [['held.txt', w.read], ['held.png', w.image], ['held.pdf', w.piece]].entries()) {
    await writeFile(at(name), name === 'held.png' ? PNG : 'words'); assert.equal((await ask(at(name))).status, 200, name);
    await writeFile(hold + '.on', ''); const answer = ask(at(name)); await until(() => existsSync(hold + '.waiting'), name + ' to be opened');
    await w.lock(true); await writeFile(hold + '.go', ''); const got = await answer;
    assert.deepEqual([got.status, got.body.error], [403, 'outside-folder'], name);
    await w.lock(false); for (const end of ['.on', '.waiting', '.go']) await rename(hold + end, hold + end + n);
  }
});

test('a mapped drive on a linked Windows machine opens in this window only in Unrestricted mode; keys, P9\'s own folders and other shares there never do', { skip: !WINDOWS || !process.env.GITHUB_ACTIONS ? 'shares a folder and maps a drive, so only on a Windows CI machine' : false, timeout: 180000 }, async (t) => {
  // The share is this computer's own, which never counts as a mapped drive: in that daemon the look-up of its name answers another computer's address.
  const other = 'import dns from "node:dns/promises"; import { syncBuiltinESMExports } from "node:module"; const real = dns.lookup; dns.lookup = async (name, o) => (name === "localhost" && o?.all ? [{ address: "192.0.2.7", family: 4 }] : real(name, o)); syncBuiltinESMExports();';
  const w = await setUp(t, { env: { NODE_OPTIONS: '--import=data:text/javascript,' + encodeURIComponent(other) } }), top = await realpath(w.far.directory), at = (...name) => path.join(top, ...name);
  const own = path.relative(top, await realpath(w.far.state)); assert.ok(own && !own.startsWith('..'), 'P9\'s own folder is on the drive');
  for (const dir of ['media', '.ssh']) await mkdir(at(dir), { recursive: true });
  await writeFile(at('media', 'note.txt'), 'words'); await writeFile(at('media', 'shot.png'), PNG); await writeFile(at('media', 'doc.pdf'), PDF);
  for (const name of [['.ssh', 'plan.txt'], ['.ssh', 'plan.pdf'], [own, 'plan.txt'], [own, 'plan.pdf']]) await writeFile(at(...name), 'closed words');
  for (const name of ['p9win', 'p9other']) { execFileSync('net', ['share', name + '=' + top, '/grant:everyone,full']); t.after(() => execFileSync('net', ['share', name, '/delete', '/y'])); }
  const share = '\\\\localhost\\p9win'; execFileSync('net', ['use', 'U:', share]); t.after(() => execFileSync('net', ['use', 'U:', '/delete', '/y']));
  const opens = async (yes, what) => { for (const drive of ['U:', share]) {
    const got = [await w.read(drive + '\\media\\note.txt'), await w.image(drive + '\\media\\shot.png'), await w.piece(drive + '\\media\\doc.pdf')];
    assert.deepEqual(got.map((r) => r.status === 200), [yes, yes, yes], what + ' ' + drive + ' ' + JSON.stringify(got.map((r) => [r.status, r.body.error])));
  } };
  await w.mode('Manual'); await opens(false, 'Manual');
  await w.mode(WIDE); await opens(true, WIDE);
  for (const drive of ['U:', share]) for (const [dir, error] of [['.ssh', 'sign-in-file'], [own, 'locked-path']]) {
    for (const ask of [w.read, w.image]) assert.deepEqual([(await ask(`${drive}\\${dir}\\plan.txt`)).body.error], [error], drive + ' ' + dir);
    assert.notEqual((await w.piece(`${drive}\\${dir}\\plan.pdf`)).status, 200, drive + ' ' + dir);
  }
  for (const ask of [w.read, w.image]) assert.equal((await ask('\\\\localhost\\p9other\\media\\note.txt')).body.error, 'network-path', 'a share with no letter');
  const far = await w.piece('\\\\localhost\\p9other\\media\\doc.pdf'); assert.deepEqual([far.status, far.body.error], [404, 'gone']);
  const second = Buffer.from((await w.piece('U:\\media\\doc.pdf')).body.data, 'base64').length; assert.ok(second < PDF.length);
  await w.mode('Manual'); assert.notEqual((await w.piece('U:\\media\\doc.pdf', second)).status, 200, 'the mode changed between two pieces');
});
