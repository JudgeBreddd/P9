// A file linked in a chat opens on a signed-in phone wherever it is on the machine, to read; what stays closed stays closed.
import test, { mock } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { chmod, link, mkdir, mkdtemp, readFile, realpath, rename, symlink, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { chromium } from '@playwright/test';
import { enrollDevice, passkeyDevice, remoteDaemon } from './helpers.mjs';
import { openLedger } from '../apps/server/ledger.mjs';
import { linkPeers, startPeer } from './link-peers.mjs';
import * as links from '../apps/server/path-links.mjs';
import { putAway } from './next-live-shared.mjs';

const skip = process.platform === 'win32' ? 'Windows CI has no Playwright Chromium' : false;
const fake = path.resolve('test/fake-acp-agent.mjs');
const LOCKED = '_private'; // a folder name File protection locks
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
const until = async (check, what, ms = 15000) => { for (const end = Date.now() + ms; !await check();) { assert.ok(Date.now() < end, 'timeout: ' + what); await new Promise((r) => setTimeout(r, 50)); } };

// Made-up files outside the workspace, and beside them everything a phone's link must not open.
async function outside() {
  const far = await realpath(await mkdtemp(path.join(os.tmpdir(), 'p9-far-'))), at = (name) => path.join(far, name);
  await writeFile(at('note.txt'), 'words from outside\n'); await writeFile(at('shot.png'), PNG);
  await writeFile(at('doc.pdf'), '%PDF-1.4 outside'); await writeFile(at('page.html'), '<script>document.title="ran"</script>');
  await writeFile(at('pic.svg'), '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><script>top.document.title="ran"</script><rect width="40" height="40" fill="teal"/></svg>');
  await mkdir(at(LOCKED)); await writeFile(at(`${LOCKED}/plan.txt`), 'locked words'); await writeFile(at(`${LOCKED}/plan.pdf`), '%PDF locked');
  await writeFile(at('.env'), 'KEY=made-up'); await symlink(at(`${LOCKED}/plan.txt`), at('to-locked.txt')); await symlink(at(`${LOCKED}/plan.pdf`), at('to-locked.pdf'));
  await writeFile(at('big.txt'), Buffer.alloc(3 * 1024 * 1024, 'a')); await writeFile(at('one.txt'), 'two names'); await link(at('one.txt'), at('two.txt'));
  await writeFile(at('one.pdf'), '%PDF two names'); await link(at('one.pdf'), at('two.pdf'));
  await writeFile(at('run.zip'), 'PK'); await chmod(at('run.zip'), 0o755);
  if (process.platform !== 'win32') { execFileSync('mkfifo', [at('pipe.txt')]); execFileSync('mkfifo', [at('pipe.pdf')]); }
  return { far, at };
}
const chatOf = async (server) => (await server.desk('/chat', 'POST', { provider: 'claude' })).body.conversation;
const calls = (server, session, chat) => ({
  read: (file, more = { source: chat }, s = session) => server.remote('/files?' + new URLSearchParams({ path: file, ...more }), { session: s }),
  image: (file, more = { source: chat }) => server.remote('/files/image?' + new URLSearchParams({ path: file, ...more }), { session }),
  piece: (text, s = session, offset = 0) => server.remote('/chat/' + chat + '/found-piece', { method: 'POST', session: s, body: { text, offset } }),
  find: (...paths) => server.remote('/chat/' + chat + '/paths', { method: 'POST', session, body: { paths } }),
});

test('a phone\'s link opens a file outside the workspace in any chat mode, to read, and every refusal holds', { skip, timeout: 120000 }, async (t) => {
  const hold = path.join(await mkdtemp(path.join(os.tmpdir(), 'p9-hold-')), 'h');
  const server = await remoteDaemon(t, { setup: async () => ({ args: ['--acp-override', fake],
    env: { P9_HOLD_OPEN: hold, NODE_OPTIONS: '--import=' + pathToFileURL(path.resolve('test/hold-open.mjs')) } }) });
  const chat = await chatOf(server), { at } = await outside(), home = await realpath(server.directory);
  await writeFile(path.join(server.workspace, 'inside.txt'), 'inside');
  await mkdir(path.join(home, '.ssh'), { recursive: true }); await writeFile(path.join(home, '.ssh', 'config'), 'Host made-up'); await writeFile(path.join(home, '.ssh', 'k.pdf'), '%PDF made-up');
  await symlink(path.join(home, '.ssh', 'config'), at('to-keys.txt'));
  const base = path.join(home, '.local', 'state', 'p9-foundation'), tmp = path.join(base, 'tmp', chat.replace(/-/g, '').slice(0, 12));
  await mkdir(tmp, { recursive: true }); await writeFile(path.join(tmp, 'draft.txt'), 'a draft'); await writeFile(path.join(tmp, 'draft.pdf'), '%PDF draft');
  const browser = await chromium.launch(); t.after(() => browser.close());
  const session = await enrollDevice(server, await passkeyDevice(browser, server, 'phone'));
  const { read, image, piece, find } = calls(server, session, chat);

  // Opens: the chat is in its first mode, not Bypass. The answers are never kept by a browser.
  const text = await read(at('note.txt'));
  assert.deepEqual([text.status, text.body.content, text.headers['cache-control']], [200, 'words from outside\n', 'no-store'], text.text);
  const picture = await image(at('shot.png')); assert.deepEqual([picture.status, picture.body.mimeType, picture.headers['cache-control']], [200, 'image/png', 'no-store']);
  const pdf = await piece(at('doc.pdf')); assert.deepEqual([pdf.status, Buffer.from(pdf.body.data ?? '', 'base64').toString(), pdf.headers['cache-control']], [200, '%PDF-1.4 outside', 'no-store'], pdf.text);
  assert.equal((await read(path.join(tmp, 'draft.txt'), { chat })).body.content, 'a draft', 'the chat\'s own temp folder');
  assert.equal(Buffer.from((await piece(path.join(tmp, 'draft.pdf'))).body.data ?? '', 'base64').toString(), '%PDF draft');

  // A project's own files, for a chat in it; a project on a folder is not read by its id, which has no sign-in file check.
  const made = async (work) => (await server.desk('/projects', 'POST', { name: 'P', work })).body.project.id, project = await made({ kind: 'p9' });
  const own = path.join(base, 'projects', project, 'files'); await mkdir(own, { recursive: true }); await writeFile(path.join(own, 'plan.md'), 'the plan'); await writeFile(path.join(own, '.env'), 'KEY=made-up');
  const member = (await server.desk('/chat', 'POST', { provider: 'claude', project })).body.conversation;
  assert.deepEqual((await calls(server, session, member).find('plan.md')).body.found, [{ text: 'plan.md', real: path.join(own, 'plan.md'), type: 'text', rel: 'plan.md', project: true, view: true }]);
  assert.deepEqual([(await read('plan.md', { project })).body.content, (await read('.env', { project })).status, (await read('../project.json', { project })).status], ['the plan', 400, 400]);
  await mkdir(path.join(server.workspace, 'work')); await writeFile(path.join(server.workspace, 'work', 'a.txt'), 'a');
  assert.equal((await read('a.txt', { project: await made({ kind: 'linked', folder: 'work' }) })).status, 404);

  // The lookup says a file is there and what kind, nothing of what is in it.
  const found = (await find(at('note.txt'), at('shot.png'), at(`${LOCKED}/plan.txt`), at('.env'), at('to-locked.txt'), at('pipe.txt'), '/proc/self/environ', path.join(base, 'p9.db'))).body.found;
  assert.deepEqual(found, [{ text: at('note.txt'), real: at('note.txt'), type: 'text', view: true, save: false }, { text: at('shot.png'), real: at('shot.png'), type: 'image', view: true, save: false }]);
  // The desktop keeps its rule: outside files only for a chat in Bypass.
  assert.equal((await server.desk('/files?' + new URLSearchParams({ path: at('note.txt'), source: chat }))).status, 403);
  assert.deepEqual((await server.desk('/chat/' + chat + '/paths', 'POST', { paths: [at('note.txt')] })).body.found, []);

  // Refused by the real path, on both routes, whatever was typed.
  const keys = path.join(home, '.ssh', 'config');
  for (const [file, status, error] of [[at(`${LOCKED}/plan.txt`), 403, 'locked-path'], [at('.env'), 403, 'locked-path'], [at('to-locked.txt'), 403, 'locked-path'], [at(`sub/../${LOCKED}/plan.txt`), 403, 'locked-path'],
    [keys, 403, 'sign-in-file'], [at('to-keys.txt'), 403, 'sign-in-file'], [path.join(base, 'p9.db'), 403, 'locked-path'], [path.join(server.state, 'desktop.json'), 403, 'locked-path'],
    ['/proc/self/environ', 403, 'system-file'], ['/dev/zero', 403, 'system-file'], [at('big.txt'), 400, 'request-refused'], [at('two.txt'), 400, 'request-refused'], [at('pipe.txt'), 400, 'request-refused'],
    [at('gone.txt'), 404, 'not-found'], ['note.txt', 403, 'outside-folder']]) {
    const got = await read(file); assert.deepEqual([got.status, got.body.error, got.body.content], [status, error, undefined], file);
  }
  for (const [file, status, error] of [[at(`${LOCKED}/plan.pdf`), 404, 'gone'], [at('to-locked.pdf'), 404, 'gone'], [at(`sub/../${LOCKED}/plan.pdf`), 404, 'gone'], [path.join(home, '.ssh', 'k.pdf'), 403, 'sign-in-file'],
    [at('two.pdf'), 400, 'request-refused'], [at('pipe.pdf'), 404, 'gone'], [at('run.zip'), 403, 'program']]) {
    const got = await piece(file); assert.deepEqual([got.status, got.body.error, got.body.data], [status, error, undefined], file);
  }
  // The usual places of sign-ins and keys, by name anywhere on the path, so a copy in a backup counts; what lies beside them opens.
  const put = async (name) => { await mkdir(path.dirname(at(name)), { recursive: true }); await writeFile(at(name), 'made-up'); return read(at(name)); };
  for (const name of ['backup/.ssh/id_made_up', 'b/.gnupg/x.txt', 'b/.aws/credentials', 'b/.azure/msal.json', 'b/.kube/config', 'b/.password-store/a.txt', 'b/.config/gh/hosts.yml', 'b/.config/gcloud/a.json', 'b/.config/rclone/rclone.conf', 'b/.config/op/config',
    'b/.docker/config.json', 'b/.config/git/credentials', 'b/.netrc', 'b/_netrc', 'b/.git-credentials', 'b/.npmrc', 'b/.pypirc', 'b/.pgpass', 'b/.my.cnf', 'b/.vault-token', 'b/.claude.json', 'b/.claude/.credentials.json', 'b/.codex/auth.json', 'b/id_rsa', 'b/id_dsa', 'b/id_ecdsa', 'b/ID_ED25519',
    'b/a.pem', 'b/a.key', 'b/a.p12', 'b/a.pfx', 'b/a.ppk', 'b/a.jks', 'b/a.keystore', 'b/a.kdbx']) { const got = await put(name); assert.deepEqual([got.status, got.body.error], [403, 'sign-in-file'], name); }
  for (const name of ['app/.docker/Dockerfile', 'app/.docker/compose.yml', 'app/config.json', 'app/.config/git/config', 'app/id_rsa.pub', 'app/keys.txt', 'app/gh/hosts.yml']) assert.equal((await put(name)).status, 200, name);

  // Off, File protection opens its names here as on the desktop; sign-in files and P9's own folders stay closed.
  await server.desk('/file-protection', 'POST', { on: false });
  assert.equal((await read(at(`${LOCKED}/plan.txt`))).status, 200);
  assert.deepEqual([(await read(keys)).body.error, (await read(path.join(base, 'p9.db'))).status], ['sign-in-file', 403]);
  await server.desk('/file-protection', 'POST', { on: true });

  // To read only, as the chat is not in Unrestricted mode: no write, new file, rename, delete, run or list takes such a file.
  const hash = text.body.hash, write = (method, route, body) => server.remote(route, { method, session, body });
  for (const more of [{ source: chat }, { chat }, {}]) {
    for (const [method, route, body] of [['PUT', '/files', { path: at('note.txt'), hash, content: 'x' }], ['POST', '/files', { path: at('new.txt'), content: 'x' }], ['PATCH', '/files', { path: at('note.txt'), to: at('b.txt') }],
      ['POST', '/files/remove', { path: at('note.txt'), hash }], ['POST', '/files/run', { path: at('note.txt'), hash }]]) {
      const got = await write(method, route, { ...body, ...more }); assert.ok(got.status >= 400 && got.status < 500, method + ' ' + route + ' ' + got.status);
    }
  }
  for (const more of [{ source: chat }, { chat }]) assert.equal((await server.remote('/files/list?' + new URLSearchParams({ path: at(''), ...more }), { session })).status, more.chat ? 404 : 403);
  assert.deepEqual([await readFile(at('note.txt'), 'utf8'), existsSync(at('new.txt')), existsSync(at('b.txt'))], ['words from outside\n', false, false]);

  // Nothing of it reached the chat: no event of it holds the words or the path.
  const events = (await server.desk('/chat/events?after=0&only=' + chat)).text;
  assert.ok(!events.includes('words from outside') && !events.includes('note.txt'), 'the agent is told nothing');

  // The file swapped for a link to a locked one after P9 checked it and before it read it.
  const during = async (call, act) => {
    for (const end of ['.waiting', '.go']) if (existsSync(hold + end)) await rename(hold + end, hold + end + Date.now());
    await writeFile(hold + '.on', ''); const answer = call().catch((error) => ({ status: 0, text: '', body: {}, error }));
    await until(() => existsSync(hold + '.waiting'), 'the read to start'); await act(); await writeFile(hold + '.go', ''); return answer;
  };
  for (const [name, call, target] of [['held.txt', read, 'plan.txt'], ['held.pdf', piece, 'plan.pdf']]) {
    await writeFile(at(name), '%PDF fine');
    const got = await during(() => call(at(name)), async () => { await rename(at(name), at('aside-' + name)); await symlink(at(`${LOCKED}/` + target), at(name)); });
    assert.deepEqual([got.status, got.body.content ?? got.body.data], [400, undefined], name + ' swapped: ' + got.text);
    await rename(at(name), at('link-' + name)); await rename(at('aside-' + name), at(name));
  }

  // Every way to such a file needs the session's token as well as its cookie: with none or another one, nothing of it comes.
  const routes = [['GET', '/files', { path: at('note.txt'), source: chat }], ['GET', '/files', { path: path.join(tmp, 'draft.txt'), chat }], ['GET', '/files', { path: 'plan.md', project }],
    ['GET', '/files/image', { path: at('shot.png'), source: chat }], ['GET', '/files/image', { path: path.join(tmp, 'shot.png'), chat }], ['GET', '/files/image', { path: 'shot.png', project }],
    ['POST', `/chat/${chat}/paths`, { paths: [at('note.txt')] }], ['POST', `/chat/${chat}/found-piece`, { text: at('doc.pdf'), offset: 0 }]];
  for (const dir of [tmp, own]) await writeFile(path.join(dir, 'shot.png'), PNG);
  for (const [method, route, ask] of routes) {
    const to = method === 'GET' ? route + '?' + new URLSearchParams(ask) : route, body = method === 'GET' ? undefined : ask, cookie = 'p9s=' + session.token, label = method + ' ' + route + ' ' + Object.keys(ask);
    assert.equal((await server.remote(to, { method, session, body })).status, 200, label);
    const sent = { cookie, origin: server.origin, ...(body && { 'content-type': 'application/json', 'x-p9-op': randomUUID() }) };
    const bare = await server.remote(to, { method, body, headers: sent }), wrong = await server.remote(to, { method, body, headers: { ...sent, 'x-p9-csrf': 'wrong' } });
    assert.deepEqual([bare.status, wrong.status], [403, body ? 403 : 401], label);
    for (const got of [bare, wrong]) assert.ok(['content', 'data', 'found', 'hash'].every((key) => got.body[key] === undefined), label + ' ' + got.text);
  }

  // No session, a wrong token on the piece, an agent's or the desktop's own key: nothing opens.
  assert.equal((await read(at('note.txt'), { source: chat }, null)).status, 401); assert.equal((await piece(at('doc.pdf'), null)).status, 401);
  assert.equal((await piece(at('doc.pdf'), { ...session, csrf: 'wrong' })).status, 403);
  assert.equal((await server.remote('/files?' + new URLSearchParams({ path: at('note.txt'), source: chat }), { headers: { cookie: 'p9=' + server.credentials.cookie } })).status, 401);
  // Removed or locked while the file is being read: no words come. A locked phone and a removed one are refused on both routes.
  const second = await enrollDevice(server, await passkeyDevice(browser, server, 'second'));
  await writeFile(at('held.png'), PNG);
  for (const [act, after] of [['revoke', 401], ['lock', 423]]) for (const [name, call] of [['held.txt', (s) => read(at('held.txt'), { source: chat }, s)], ['held.pdf', (s) => piece(at('held.pdf'), s)],
    ['held.png', (s) => server.remote('/files/image?' + new URLSearchParams({ path: at('held.png'), source: chat }), { session: s })]]) {
    const s = await enrollDevice(server, await passkeyDevice(browser, server, act + '-' + name.slice(-3)));
    const got = await during(() => call(s), async () => assert.equal((await server.desk('/devices/' + s.device + '/' + act, 'POST')).status, 200));
    assert.ok(got.status !== 200 && got.body?.content === undefined && got.body?.data === undefined, name + ', ' + act + ' during the read: ' + got.status);
    assert.equal((await call(s)).status, after, name);
  }
  assert.equal((await server.desk('/devices/' + second.device + '/lock', 'POST')).status, 200);
  assert.deepEqual([(await read(at('note.txt'), { source: chat }, second)).status, (await piece(at('doc.pdf'), second)).status], [423, 423]);
});

test('looking up a phone\'s links does not work out the sign-in list', async (t) => {
  const workspace = await realpath(await mkdtemp(path.join(os.tmpdir(), 'p9-look-'))); await writeFile(path.join(workspace, 'a.txt'), 'a');
  const home = mock.method(os, 'homedir'); t.after(() => home.mock.restore());
  assert.equal((await links.resolvePath('a.txt', { phone: true, workspace, home: workspace, loose: () => false, bases: [workspace] })).rel, 'a.txt');
  assert.equal(home.mock.callCount(), 0);
});

test('a linked machine\'s window still opens only workspace files here', { timeout: 90000 }, async (t) => {
  const here = await startPeer(t, 'here'), far = await startPeer(t, 'far', null, { agents: true });
  assert.equal((await linkPeers(here, far)).status, 200);
  const { createPeerChat } = await import('../apps/desktop/peer-chat.mjs');
  const { at } = process.platform === 'win32' ? { at: (name) => path.join(os.tmpdir(), name) } : await outside();
  const chat = await chatOf(far), peer = (await here.desk('/machines/links')).body.links[0].machineId;
  const window = createPeerChat({ daemonRequest: async (_state, method, route, body) => here.desk(route, method, body) });
  const ask = (method, route, body) => window.request(null, peer, method, route, body);
  assert.equal((await ask('GET', '/files?' + new URLSearchParams({ path: at('note.txt'), source: chat }))).status, 403);
  assert.equal((await ask('GET', '/files?' + new URLSearchParams({ path: at('note.txt'), chat }))).status, 404);
  assert.deepEqual((await ask('POST', '/chat/' + chat + '/paths', { paths: [at('note.txt')] })).body.found, []);
  assert.equal((await ask('POST', '/chat/' + chat + '/found-piece', { text: at('doc.pdf'), offset: 0 })).status, 404);
  // A project's own files neither.
  const project = (await far.desk('/projects', 'POST', { name: 'P', work: { kind: 'p9' } })).body.project.id;
  await far.desk('/chat', 'POST', { provider: 'claude', project });
  const own = path.join(await realpath(far.directory), '.local', 'state', 'p9-foundation', 'projects', project, 'files'); await mkdir(own, { recursive: true }); await writeFile(path.join(own, 'plan.md'), 'the plan');
  for (const route of ['/files?', '/files/image?', '/files/list?']) assert.equal((await ask('GET', route + new URLSearchParams({ path: 'plan.md', project }))).status, 404, route);
});

// Without a browser, so it runs on Windows too, where an opened file's number is a BigInt, which JSON cannot carry.
test('a linked pdf outside the workspace answers in words JSON can carry on every system', { timeout: 30000 }, async (t) => {
  const { createChat } = await import('../apps/server/chat.mjs'), { createLifecycle } = await import('../apps/server/lifecycle.mjs');
  const [dir, far] = await Promise.all(['p9-piece-', 'p9-far-'].map(async (name) => realpath(await mkdtemp(path.join(os.tmpdir(), name)))));
  await writeFile(path.join(far, 'doc.pdf'), '%PDF-1.4 outside');
  const chat = createChat({ ledger: openLedger(path.join(dir, 'ledger.db')), workspace: dir, adapterOverride: fake, instance: 'piece-' + process.pid, lifecycle: createLifecycle() });
  t.after(() => chat.shutdown());
  const id = (await chat.create({ provider: 'claude' })).conversation;
  const got = await chat.foundPiece(id, { text: path.join(far, 'doc.pdf'), offset: 0 }, true, async (real) => ({ root: path.dirname(real), file: path.basename(real), opened: true, workspace: dir }));
  const sent = JSON.parse(JSON.stringify(got));
  assert.deepEqual([sent.status, Buffer.from(sent.data ?? '', 'base64').toString(), typeof sent.ino], [200, '%PDF-1.4 outside', 'string']);
});

// A phone at its own size, on a chat of this machine and on one of a linked machine, each with a reply that names outside files.
test('at 390 px a phone opens outside files of this machine and of a linked one, reads none before the tap and keeps none', { skip, timeout: 240000 }, async (t) => {
  const here = await startPeer(t, 'here', null, { agents: true }), far = await startPeer(t, 'far', null, { agents: true });
  await here.desk('/machine', 'POST', { name: 'Desk' }); await far.desk('/machine', 'POST', { name: 'Shelf' });
  assert.equal((await linkPeers(here, far)).status, 200);
  const browser = await chromium.launch(); t.after(() => browser.close());
  const made = await browser.newPage({ viewport: { width: 640, height: 420 } });
  await made.setContent('<body style="margin:0;height:100vh;display:grid;place-items:center;font:600 34px sans-serif;color:#fff;background:linear-gradient(135deg,#135,#2a8)">A made-up picture</body>');
  const { at } = await outside(); await writeFile(at('shot.png'), await made.screenshot()); await made.close();
  await writeFile(at('note.txt'), 'words from outside\n\nThis made-up file sits in a folder\noutside the workspace.\n');
  const homes = {};
  for (const peer of [here, far]) { const dir = path.join(await realpath(peer.directory), '.ssh'); await mkdir(dir, { recursive: true }); await writeFile(path.join(dir, 'config'), 'Host made-up'); homes[peer === here ? 'here' : 'far'] = path.join(dir, 'config'); }
  const names = ['note.txt', 'shot.png', 'pic.svg', 'page.html', 'doc.pdf'].map(at);
  const chat = async (peer, title, more) => {
    const id = await chatOf(peer), words = 'Files: ' + [...names, more].map((n) => '`' + n + '`').join(' and ');
    await peer.desk(`/chat/${id}/rename`, 'POST', { title }); await peer.desk(`/chat/${id}/prompt`, 'POST', { text: words });
    await until(async () => (await peer.desk('/chat/events?after=0&only=' + id)).text.includes('echo:Files'), 'the reply');
    return id;
  };
  await chat(here, 'Chat on the desk', homes.here); const shelf = await chat(far, 'Chat on the shelf', homes.far);
  const device = await passkeyDevice(browser, here, 'pocket-phone', { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, colorScheme: 'dark' }), { page, context } = device;
  const session = await enrollDevice(here, device);
  await context.addCookies([{ name: 'p9s', value: session.token, url: here.origin, httpOnly: true, secure: true, sameSite: 'Strict' }]);
  await context.addInitScript(() => {
    Object.defineProperty(navigator, 'onLine', { get: () => true, configurable: true });
    navigator.canShare = () => false; window.made = [];
    const real = window.fetch.bind(window); // old: the machines answer as a P9 from before this, with no view in what they find
    window.fetch = async (url, o) => { const answer = await real(url, o); if (!window.old || !String(url).endsWith('/paths')) return answer;
      const body = await answer.json(); for (const f of body.found ?? []) delete f.view; return new Response(JSON.stringify(body), { status: answer.status, headers: { 'content-type': 'application/json' } }); };
    const make = URL.createObjectURL.bind(URL); URL.createObjectURL = (blob) => { window.made.push(blob); return make(blob); };
  });
  const asked = []; context.on('request', (r) => { if (/\/files(\/image)?\?|found-piece/.test(r.url())) asked.push(r.url()); });
  await page.goto(here.origin + '/next/');
  await page.evaluate((csrf) => sessionStorage.setItem('p9-csrf', csrf), session.csrf);
  await page.reload();
  const shot = async (name) => { if (process.env.GITHUB_ACTIONS) return; await page.evaluate(() => document.documentElement.classList.add('dark')); await page.waitForTimeout(500); console.log(`P9_SHOT ${name} ` + (await page.screenshot()).toString('base64')); };
  const link = (p) => page.locator(`[data-reply] [data-path="${p}"][data-path-link]`).first(), editor = page.locator('[data-slot="file-editor"]');
  const open = async (title) => { await page.getByRole('button', { name: 'Open threads sidebar' }).click({ timeout: 30000 }); await page.locator('[data-slot="sidebar-thread"]', { hasText: title }).click({ timeout: 40000 }); };
  const viewOnly = async () => { await editor.locator('[data-slot="file-read-only"]').waitFor(); assert.equal(await editor.getByRole('button', { name: /^(Save|Run|Discard)$/ }).count(), 0); };
  for (const [title, machine, keys] of [['Chat on the desk', 'here', homes.here], ['Chat on the shelf', 'far', homes.far]]) {
    asked.length = 0; await open(title); await link(at('note.txt')).waitFor({ timeout: 30000 }); await page.waitForTimeout(1500);
    assert.deepEqual(asked, [], machine + ': nothing is read before a tap'); await shot(machine + '-links');
    await link(at('note.txt')).click(); await editor.getByText('words from outside').waitFor({ timeout: 15000 }); await viewOnly(); await shot(machine + '-text');
    assert.ok(asked.length && asked.every((u) => u.startsWith((machine === 'far' ? far : here).origin)), 'read on the chat\'s machine');
    await putAway(page);
    await link(at('shot.png')).click(); await editor.locator('img').waitFor({ timeout: 15000 }); await viewOnly(); await shot(machine + '-picture'); await putAway(page);
    await link(at('pic.svg')).click(); await editor.locator('img[src^="data:image/svg+xml"]').waitFor({ timeout: 15000 }); await putAway(page);
    await link(at('page.html')).click(); await editor.getByText('<script>').first().waitFor({ timeout: 15000 });
    assert.equal(await editor.locator('iframe').count(), 0); assert.notEqual(await page.title(), 'ran', 'no script of a linked file ran'); await putAway(page);
    await page.evaluate(() => { window.made.length = 0; });
    const slow = async (route) => { await new Promise((r) => setTimeout(r, 1200)); await route.continue(); };
    await context.route('**/found-piece', slow); await link(at('doc.pdf')).click();
    await page.getByRole('button', { name: 'Open doc.pdf' }).waitFor({ timeout: 15000 }); await shot(machine + '-pdf'); await context.unroute('**/found-piece', slow);
    await page.getByRole('button', { name: 'Open doc.pdf' }).click();
    await until(() => page.evaluate(() => window.made.length > 0), 'the pdf handed over');
    assert.deepEqual(await page.evaluate(async () => [window.made[0].type, await window.made[0].text()]), ['application/pdf', '%PDF-1.4 outside']);
    for (const other of context.pages()) if (other !== page) await other.close();
    await link(keys).click(); await editor.getByText('P9 keeps the usual sign-in and key files closed on the phone. It goes by a file\'s name and place, not by what is in it.').waitFor({ timeout: 15000 }); await shot(machine + '-refused'); await putAway(page);
  }
  // A linked machine whose P9 is from before this: its answer says nothing of view, and the page says what it needs.
  await page.evaluate(() => { window.old = true; });
  await link(at('note.txt')).click();
  await page.locator('[data-slot="toast-title"]', { hasText: 'P9 on Shelf needs an update' }).first().waitFor({ timeout: 15000 }); await shot('far-old');
  // The same from an Ask of the linked machine's chat.
  const db = new DatabaseSync(path.join(far.directory, '.local', 'state', 'p9-foundation', 'p9.db'), { timeout: 5000 });
  const ask = { id: 'aaaaaaaa-0000-4000-8000-000000000001', chat: shelf, folder: '', question: 'Is ' + at('shot.png') + ' the right picture?', at: new Date().toISOString(), state: 'open', agent: 'Claude' };
  db.prepare("INSERT INTO asks (id, chat, folder, provider, question, at, state) VALUES (?, ?, '', 'claude', ?, ?, 'open')").run(ask.id, shelf, ask.question, Date.now());
  db.prepare("INSERT INTO events (conversation, type, data, at) VALUES (?, 'ask', ?, ?)").run(shelf, JSON.stringify(ask), Date.now()); db.close();
  await page.reload(); await open('Chat on the shelf');
  const inAsk = page.locator('[data-ask-open] [data-path-link]').filter({ hasText: 'shot.png' }).first();
  await inAsk.waitFor({ timeout: 30000 }).finally(() => shot('far-ask')); await inAsk.click(); await editor.locator('img').waitFor({ timeout: 15000 }); await viewOnly(); await putAway(page);
  // Left open, and the page put away: no store of the phone holds a word of it, nor the open file's name.
  await page.reload(); await open('Chat on the desk'); await link(at('note.txt')).click(); await editor.getByText('words from outside').waitFor({ timeout: 15000 });
  await page.evaluate(() => window.dispatchEvent(new Event('pagehide'))); await page.waitForTimeout(500);
  const kept = await page.evaluate(async () => {
    const out = [JSON.stringify({ ...sessionStorage }), localStorage.getItem('p9-next-file-drafts') ?? '', JSON.stringify({ ...localStorage })];
    for (const name of await caches.keys()) for (const r of await (await caches.open(name)).matchAll()) out.push(r.url, await r.text());
    for (const { name } of await indexedDB.databases()) {
      const db = await new Promise((ok) => { const r = indexedDB.open(name); r.onsuccess = () => ok(r.result); });
      for (const s of db.objectStoreNames) out.push(JSON.stringify(await new Promise((ok) => { const r = db.transaction(s).objectStore(s).getAll(); r.onsuccess = () => ok(r.result); })));
      db.close();
    }
    return out;
  });
  assert.ok(kept.every((words) => !words.includes('words from outside')), 'nothing of the file is kept');
  assert.ok(!kept[1].includes('note.txt'), 'nor is it opened again by itself');
});
