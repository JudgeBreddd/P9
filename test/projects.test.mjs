// N1 step 1 (threat model row N1): projects in the daemon. A project is its id, not its path; P9 adds nothing to the
// user's folder; a chat's project is the one the user put it in, never guessed from its folder; deleting a project never
// touches a folder the user chose. Each test drives the real daemon's routes (and memory's replay for the memory rule).
import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, rmSync, writeFileSync } from 'node:fs';
import { copyFile, lstat, mkdir, mkdtemp, readdir, readFile, realpath, rename, rm, symlink, utimes, writeFile } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import { daemon, http, authenticated, root } from './helpers.mjs';
import { openLedger, SCHEMA } from '../apps/server/ledger.mjs';
import { startMemory, MEMORY_CONVERSATION as MEM } from '../apps/server/memory.mjs';
import { CATALOG } from '../apps/server/agents.mjs';
// The archived-project refusals drive the daemon's routes and the agent's own MCP tools (delegate-helpers' stand-in).
import { start as dstart, call as dcall, agent as dagent, rows as drows, until as duntil, pause as dpause } from './delegate-helpers.mjs';

const fake = path.join(root, 'test/fake-acp-agent.mjs');
const start = (t) => daemon(t, undefined, false, async () => ({ args: ['--acp-override', fake] }));
const call = (instance, route, method = 'GET', body) => http({ socketPath: path.join(instance.state, 'daemon.sock'), route, method,
  headers: { ...authenticated(instance.credentials), ...(body === undefined ? {} : { 'content-type': 'application/json', 'x-p9-op': randomUUID() }) },
  body: body === undefined ? undefined : JSON.stringify(body) }).then((r) => ({ ...r, body: /json/.test(r.headers['content-type'] ?? '') ? JSON.parse(r.text) : r.text }));
const home = (instance) => path.join(instance.directory, '.local', 'state', 'p9-foundation', 'projects');
const b64 = (text) => Buffer.from(text).toString('base64');
const list = async (instance) => (await call(instance, '/chat')).body.conversations;

// Every file and folder under one folder: its path, kind, mtime and (files) a hash of its bytes.
async function snapshot(folder) {
  const out = [];
  const walk = async (dir) => {
    for (const name of (await readdir(dir)).sort()) {
      const full = path.join(dir, name), info = await lstat(full);
      out.push([path.relative(folder, full), info.isDirectory() ? 'dir' : info.isSymbolicLink() ? 'link' : 'file', info.mtimeMs,
        info.isFile() ? createHash('sha256').update(await readFile(full)).digest('hex') : null]);
      if (info.isDirectory()) await walk(full);
    }
  };
  const info = await lstat(folder);
  await walk(folder);
  return { mtime: info.mtimeMs, out };
}
// A linked folder as the user has it: an agent file, a nested file, all with an old mtime so any touch shows.
async function userFolder(workspace, name) {
  const folder = path.join(workspace, name);
  await mkdir(path.join(folder, 'src'), { recursive: true });
  await writeFile(path.join(folder, 'AGENTS.md'), 'agent rules');
  await writeFile(path.join(folder, 'src', 'main.mjs'), 'export {}');
  const old = new Date('2020-01-01T00:00:00Z');
  for (const file of ['src/main.mjs', 'AGENTS.md', 'src', '']) await utimes(path.join(folder, file), old, old);
  return folder;
}
async function turn(instance, id, text) {
  assert.equal((await call(instance, `/chat/${id}/prompt`, 'POST', { text })).status, 202);
  for (let i = 0; i < 100; i++) {
    const { body } = await call(instance, `/chat/events?after=0&only=${id}`);
    const events = body.events ?? [];
    const ends = events.filter((e) => e.type === 'turn-end' || e.type === 'error');
    const users = events.filter((e) => e.type === 'user' && !e.data.steered); // a steered message makes no turn of its own
    if (ends.length >= users.length && users.at(-1)?.data.text === text) {
      const at = events.lastIndexOf(users.at(-1));
      return events.slice(at).filter((e) => e.type === 'update' && e.data.sessionUpdate === 'agent_message_chunk').map((e) => e.data.content.text).join('');
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error('no turn end for ' + text);
}

test('a linked folder is byte-identical after create, edit, add file, chat, relocate, archive, a second project and delete', { timeout: 120000 }, async (t) => {
  const instance = await start(t);
  const folder = await userFolder(instance.workspace, 'site');
  await userFolder(instance.workspace, 'site-copy');
  const before = await snapshot(folder);
  const same = async (step) => assert.deepEqual(await snapshot(folder), before, 'the linked folder changed after ' + step);

  const created = await call(instance, '/projects', 'POST', { name: 'Site', about: 'the site', instructions: 'Use tabs.', work: { kind: 'linked', folder: 'site' } });
  assert.equal(created.status, 201, created.text);
  const id = created.body.project.id;
  assert.match(id, /^[0-9a-f-]{36}$/);
  assert.deepEqual(created.body.project.agentFiles, ['AGENTS.md']);
  assert.equal(created.body.project.found, true);
  await same('create');
  assert.equal((await call(instance, `/projects/${id}`, 'POST', { name: 'Site 2', about: 'x', instructions: 'Use spaces.' })).status, 200);
  await same('edit');
  // Its icon and colour: names only, kept and listed; '' clears one; anything else is refused.
  const picked = await call(instance, `/projects/${id}`, 'POST', { icon: 'rocket', color: 'violet' });
  assert.deepEqual([picked.status, picked.body.project.icon, picked.body.project.color], [200, 'rocket', 'violet'], picked.text);
  assert.deepEqual((await call(instance, '/projects')).body.projects.filter((p) => p.id === id).map((p) => [p.icon, p.color]), [['rocket', 'violet']]);
  for (const bad of [{ icon: '<svg>' }, { color: 7 }, { icon: 'x'.repeat(33) }])
    assert.equal((await call(instance, `/projects/${id}`, 'POST', bad)).status, 400, JSON.stringify(bad));
  const cleared = (await call(instance, `/projects/${id}`, 'POST', { color: '' })).body.project;
  assert.deepEqual([cleared.icon, 'color' in cleared], ['rocket', false]);
  await same('icon and colour');
  assert.equal((await call(instance, `/projects/${id}/files`, 'POST', { name: 'brief.txt', data: b64('the brief') })).status, 201);
  assert.equal(await readFile(path.join(home(instance), id, 'files', 'brief.txt'), 'utf8'), 'the brief');
  await same('add file');
  const chat = (await call(instance, '/chat', 'POST', { provider: 'claude', project: id })).body.conversation;
  assert.equal((await list(instance)).find((c) => c.id === chat).folder, 'site', 'a project chat starts in its work folder');
  await turn(instance, chat, 'hello');
  await same('a chat');
  assert.equal((await call(instance, `/projects/${id}/locate`, 'POST', { folder: 'site-copy' })).status, 200);
  assert.equal((await call(instance, `/projects/${id}/locate`, 'POST', { folder: 'site' })).status, 200);
  await same('relocate');
  assert.equal((await call(instance, `/projects/${id}`, 'POST', { archived: true })).body.project.archived, true);
  await same('archive');
  // Two projects may use one work folder; the reply names the other (create and relocate).
  const second = await call(instance, '/projects', 'POST', { name: 'Site B', work: { kind: 'linked', folder: 'site' } });
  assert.equal(second.status, 201, second.text);
  const other = second.body.project.id;
  assert.deepEqual(second.body.project.sharedWith, [{ id, name: 'Site 2' }]);
  assert.deepEqual((await call(instance, `/projects/${other}/locate`, 'POST', { folder: 'site-copy' })).body.project.sharedWith, []);
  assert.deepEqual((await call(instance, `/projects/${other}/locate`, 'POST', { folder: 'site' })).body.project.sharedWith, [{ id, name: 'Site 2' }]);
  assert.deepEqual((await call(instance, `/projects/${id}`)).body.project.sharedWith, [{ id: other, name: 'Site B' }]);
  await same('a second project on it');
  // Delete: its chats always move to Chats; there is no choice to delete them with it.
  assert.equal((await call(instance, `/projects/${id}/delete`, 'POST', { chats: 'delete' })).status, 400, 'no delete-the-chats choice');
  const gone = await call(instance, `/projects/${id}/delete`, 'POST', {});
  assert.deepEqual([gone.status, gone.body.moved], [200, [chat]], gone.text);
  await same('delete');
  assert.equal(existsSync(path.join(home(instance), id)), false, "P9's own folder for the project is removed");
  assert.equal((await list(instance)).find((c) => c.id === chat).project, null, 'its chat is a general chat now');
  assert.deepEqual((await call(instance, `/projects/${other}`)).body.project.found, true, 'the other project on the folder is untouched');
  // A chat's own delete (its menu) removes the chat and its events, and still not a byte of the folder.
  assert.equal((await call(instance, `/chat/${chat}/project`, 'POST', { project: other })).status, 200);
  assert.equal((await call(instance, `/chat/${chat}/delete`, 'POST', {})).status, 200);
  assert.equal((await list(instance)).some((c) => c.id === chat), false, 'the chat is deleted');
  assert.deepEqual((await call(instance, `/chat/events?after=0&only=${chat}`)).body.events.filter((e) => e.type !== 'deleted'), [], 'and its events');
  assert.equal((await call(instance, `/projects/${other}/delete`, 'POST', {})).status, 200);
  await same('chat delete and the second project deleted');
  console.log('PASS linked folder: file list, contents and mtimes unchanged through create, edit, add file, chat, relocate x2, archive, a second project, delete x2, chat delete');
});

test('project Git uses its linked GitHub checkout until unlinked', { timeout: 120000 }, async (t) => {
  const instance = await start(t);
  await mkdir(path.join(instance.workspace, 'site'));
  const checkout = path.join(instance.workspace, 'checkout');
  await mkdir(checkout);
  const git = (cwd, ...args) => execFileSync('git', args, { cwd, stdio: 'pipe' });
  git(instance.workspace, 'init', '-b', 'workspace');
  git(checkout, 'init', '-b', 'app');
  git(checkout, 'remote', 'add', 'origin', 'https://github.com/example/app.git');
  git(checkout, 'config', 'user.name', 'P9 Test');
  git(checkout, 'config', 'user.email', 'test@example.invalid');
  await writeFile(path.join(checkout, 'app.txt'), 'app');
  const { project } = (await call(instance, '/projects', 'POST', { name: 'Site', work: { kind: 'linked', folder: 'site' } })).body;
  const newChat = async () => (await call(instance, '/chat', 'POST', { provider: 'claude', project: project.id })).body.conversation;
  const chat = await newChat();
  const link = (folder) => call(instance, `/projects/${project.id}/github`, 'POST', { folder });
  const status = async () => (await call(instance, `/chat/${chat}/git`)).body;

  const old = await status();
  assert.equal(old.branch, 'workspace');
  const linked = await link('checkout');
  assert.equal(linked.status, 200, linked.text);
  assert.deepEqual(linked.body.project.github, { folder: 'checkout', repo: 'example/app' });
  assert.equal((await status()).branch, 'app');
  const current = await status();
  assert.deepEqual(current.files.map((file) => file.path), ['app.txt']);
  const commit = (git) => call(instance, `/chat/${chat}/git`, 'POST', {
    action: 'commit', root: git.root, branch: git.branch, head: git.head, stamp: git.stamp, confirmDefault: true, message: 'Add app', files: ['app.txt'],
  });
  assert.equal((await commit(old)).body.error, 'folder-moved');
  const committed = await commit(current);
  assert.equal(committed.status, 200, committed.text);
  assert.equal(git(checkout, 'log', '-1', '--format=%s').toString().trim(), 'Add app');
  const newer = await newChat();
  assert.deepEqual((await list(instance)).filter((row) => [chat, newer].includes(row.id)).map((row) => row.folder), ['site', 'site']);
  assert.equal((await link('site')).status, 409);
  assert.equal((await status()).branch, 'app');
  git(checkout, 'remote', 'set-url', 'origin', 'https://github.com/example/other.git');
  assert.equal((await status()).error, 'linked-repo-changed');
  assert.equal((await link(null)).status, 200);
  assert.equal((await status()).branch, 'workspace');
});

test('a workspace reached through a symlink links its GitHub checkout', { timeout: 120000 }, async (t) => {
  const instance = await daemon(t, undefined, false, async (paths) => {
    const real = paths.workspace;
    paths.workspace = path.join(paths.directory, 'workspace-link');
    await symlink(real, paths.workspace);
    return { args: ['--acp-override', fake] };
  });
  const checkout = path.join(instance.workspace, 'checkout');
  await mkdir(checkout);
  await mkdir(path.join(instance.workspace, 'site'));
  execFileSync('git', ['init', '-b', 'app'], { cwd: checkout, stdio: 'pipe' });
  execFileSync('git', ['remote', 'add', 'origin', 'https://github.com/example/app.git'], { cwd: checkout, stdio: 'pipe' });
  const { project } = (await call(instance, '/projects', 'POST', { name: 'Site', work: { kind: 'linked', folder: 'site' } })).body;
  const chat = (await call(instance, '/chat', 'POST', { provider: 'claude', project: project.id })).body.conversation;
  const linked = await call(instance, `/projects/${project.id}/github`, 'POST', { folder: 'checkout' });
  assert.equal(linked.status, 200, linked.text);
  assert.equal((await call(instance, `/chat/${chat}/git`)).body.branch, 'app');
});

test('a project renamed or deleted wakes a waiting live poll, and its reply counts the change', { timeout: 120000 }, async (t) => {
  const instance = await start(t);
  const made = await call(instance, '/projects', 'POST', { name: 'Before', work: { kind: 'p9' } });
  assert.equal(made.status, 201, made.text);
  const id = made.body.project.id, head = (await call(instance, '/chat/events?after=0')).body;
  const waited = Date.now(), poll = call(instance, `/chat/events?after=${head.cursor}&wait=8000`);
  await new Promise((r) => setTimeout(r, 300));
  assert.equal((await call(instance, `/projects/${id}`, 'POST', { name: 'After' })).status, 200);
  const woke = (await poll).body;
  assert.ok(Date.now() - waited < 4000, 'the rename woke the poll, not its 8 s wait');
  assert.ok(woke.projects > head.projects, `the count moved: ${head.projects} -> ${woke.projects}`);
  assert.equal((await call(instance, `/projects/${id}/delete`, 'POST', {})).status, 200);
  assert.ok((await call(instance, `/chat/events?after=${head.cursor}`)).body.projects > woke.projects, 'a delete moves it too');
});

test('a new folder is made empty, a taken name is refused; In P9 has no work folder', { timeout: 120000 }, async (t) => {
  const instance = await start(t);
  const made = await call(instance, '/projects', 'POST', { name: 'Fresh', work: { kind: 'new', parent: '', name: 'fresh' } });
  assert.equal(made.status, 201, made.text);
  assert.deepEqual(await readdir(path.join(instance.workspace, 'fresh')), [], 'P9 adds nothing to the new folder');
  assert.equal(made.body.project.work.folder, 'fresh');
  const taken = await call(instance, '/projects', 'POST', { name: 'Again', work: { kind: 'new', parent: '', name: 'fresh' } });
  assert.deepEqual([taken.status, taken.body.error], [409, 'folder-exists']);
  for (const name of ['../out', 'a/b', '..', '.env']) {
    assert.equal((await call(instance, '/projects', 'POST', { name: 'Bad', work: { kind: 'new', parent: '', name } })).status, 400, name);
  }
  assert.equal(existsSync(path.join(instance.directory, 'out')), false);
  assert.equal((await call(instance, '/projects')).body.projects.length, 1, 'a refused create leaves no project behind');
  const p9 = await call(instance, '/projects', 'POST', { name: 'Notes', work: { kind: 'p9' } });
  assert.equal(p9.status, 201, p9.text);
  assert.deepEqual(p9.body.project.work, { kind: 'p9', folder: null });
  const chat = (await call(instance, '/chat', 'POST', { provider: 'codex', project: p9.body.project.id })).body.conversation;
  assert.equal((await list(instance)).find((c) => c.id === chat).folder, ':project-files', "an In P9 chat starts in its project's files (step 1b)");
  console.log('PASS new folder: made empty, taken name 409, bad names 400, In P9 project chat marked to start in its files');
});

test('added files: ../, a separator, a link already there, an existing name and a locked name are refused', { timeout: 120000 }, async (t) => {
  const instance = await start(t);
  const id = (await call(instance, '/projects', 'POST', { name: 'Files', work: { kind: 'p9' } })).body.project.id;
  const add = (name, data = b64('x')) => call(instance, `/projects/${id}/files`, 'POST', { name, data });
  assert.equal((await add('one.txt', b64('first'))).status, 201);
  const outside = path.join(instance.directory, 'outside.txt');
  await writeFile(outside, 'keep me');
  await symlink(outside, path.join(home(instance), id, 'files', 'link.txt'));
  for (const [name, status] of [['../escape.txt', 400], ['sub/x.txt', 400], ['..', 400], ['.env', 400], ['one.txt', 409], ['link.txt', 409]]) {
    assert.equal((await add(name)).status, status, name);
  }
  assert.equal((await add('bad.txt', 'not base64!')).status, 400);
  assert.equal(await readFile(outside, 'utf8'), 'keep me', 'the link target is untouched');
  assert.equal(await readFile(path.join(home(instance), id, 'files', 'one.txt'), 'utf8'), 'first', 'an existing file is never replaced');
  assert.equal(existsSync(path.join(home(instance), id, 'escape.txt')), false);
  assert.deepEqual((await call(instance, `/projects/${id}`)).body.project.files, [{ name: 'one.txt', size: 5 }], 'a link is not listed');
  assert.equal((await call(instance, `/projects/${id}/files/remove`, 'POST', { name: '../project.json' })).status, 400);
  assert.equal((await call(instance, `/projects/${id}/files/remove`, 'POST', { name: 'link.txt' })).status, 404, 'a link is not removed through it');
  assert.equal((await call(instance, `/projects/${id}/files/remove`, 'POST', { name: 'one.txt' })).status, 200);
  assert.deepEqual((await call(instance, `/projects/${id}`)).body.project.files, []);
  console.log('PASS added files: ../, separator, .., .env 400; existing name and planted link 409; link target and existing file unchanged');
});

// Step 1b (threat model row N1b): an In P9 project's chat starts in that project's own files/, found from its project id.
// No client can name a folder under P9's own: not files/, not projects/<id>/, not state/, not another project's files/, not
// a link to one, in either mode. files/ swapped for a link is refused at the next start.
test("an In P9 project's chat starts and resumes in its own files folder; no client-sent folder reaches P9's", { timeout: 120000 }, async (t) => {
  const instance = await start(t);
  const make = async (name) => (await call(instance, '/projects', 'POST', { name, work: { kind: 'p9' } })).body.project.id;
  const a = await make('Notes'), b = await make('Other');
  const files = (id) => path.join(home(instance), id, 'files');
  const replies = async (id) => {
    const events = (await call(instance, `/chat/events?after=0&only=${id}`)).body.events ?? [];
    return { said: events.filter((e) => e.type === 'update' && e.data.content?.text?.startsWith('cwd:')).map((e) => e.data.content.text),
      ends: events.filter((e) => e.type === 'turn-end').length };
  };
  const ask = async (id) => {
    const before = (await replies(id)).said.length;
    assert.equal((await call(instance, `/chat/${id}/prompt`, 'POST', { text: 'cwd' })).status, 202);
    for (let i = 0; i < 100; i++) {
      const { said, ends } = await replies(id);
      if (said.length > before && ends >= said.length) return said.at(-1);
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw new Error('no cwd reply');
  };
  const chat = await call(instance, '/chat', 'POST', { provider: 'claude', project: a });
  assert.equal(chat.status, 201, chat.text);
  const id = chat.body.conversation;
  assert.equal(await ask(id), 'cwd:new:' + files(a), "a new chat starts in its project's files");
  assert.equal((await call(instance, `/chat/${id}/stop`, 'POST')).status, 200);
  assert.equal(await ask(id), 'cwd:resume:' + files(a), 'and resumes there');
  await symlink(files(a), path.join(instance.workspace, 'to-files'));
  const refusedFolders = [path.join(home(instance), a), files(b), path.join(home(instance), a, 'state'), files(a), home(instance), ':project-files', 'to-files'];
  for (const mode of ['protected', 'unrestricted']) {
    if (mode === 'unrestricted') assert.equal(JSON.parse((await call(instance, '/file-protection', 'POST', { on: false })).text).on, false);
    for (const folder of refusedFolders) {
      assert.equal((await call(instance, '/chat', 'POST', { provider: 'claude', folder })).status, 400, `${mode}: ${folder} refused`);
      assert.equal((await call(instance, '/chat', 'POST', { provider: 'claude', project: a, folder })).status, 400, `${mode}, in a project: ${folder} refused`);
    }
    const again = (await call(instance, '/chat', 'POST', { provider: 'codex', project: a })).body.conversation;
    assert.equal(await ask(again), 'cwd:new:' + files(a), `${mode}: the rule holds, the client sent no path`);
  }
  await call(instance, '/file-protection', 'POST', { on: true });
  assert.equal((await call(instance, '/chat/started-in?folder=')).body.conversations.length, 0, 'an In P9 chat is not "started in" the workspace');
  // Moved into another In P9 project: that project's files. Moved out: the workspace.
  assert.equal((await call(instance, `/chat/${id}/project`, 'POST', { project: b })).status, 200);
  assert.equal((await call(instance, `/chat/${id}/stop`, 'POST')).status, 200);
  assert.equal(await ask(id), 'cwd:resume:' + files(b), 'moved: the new project\'s files');
  assert.equal((await call(instance, `/chat/${id}/project`, 'POST', { project: null })).status, 200);
  assert.equal((await call(instance, `/chat/${id}/stop`, 'POST')).status, 200);
  assert.equal(await ask(id), 'cwd:resume:' + instance.workspace, 'moved out: the workspace');
  // files/ swapped for a link: refused at the next start.
  assert.equal((await call(instance, `/chat/${id}/project`, 'POST', { project: a })).status, 200);
  assert.equal((await call(instance, `/chat/${id}/stop`, 'POST')).status, 200);
  await rename(files(a), files(a) + '-real');
  await symlink(instance.workspace, files(a));
  assert.equal((await call(instance, `/chat/${id}/prompt`, 'POST', { text: 'cwd' })).status, 502, 'files/ as a link is refused');
  console.log("PASS In P9: starts and resumes in its files, follows a move, refuses every client-sent P9 folder in both modes and a linked files/");
});

test("a chat's agent reads its own project's added files without being asked; nothing else is", { timeout: 120000 }, async (t) => {
  const instance = await start(t);
  const make = async (name) => (await call(instance, '/projects', 'POST', { name, work: { kind: 'p9' } })).body.project.id;
  const a = await make('Notes'), b = await make('Other');
  const files = (id) => path.join(home(instance), id, 'files');
  await writeFile(path.join(files(a), 'notes.md'), 'mine\n');
  await writeFile(path.join(files(b), 'other.md'), 'theirs\n');
  await writeFile(path.join(instance.workspace, 'secret.txt'), 'outside\n');
  const id = (await call(instance, '/chat', 'POST', { provider: 'claude', project: a })).body.conversation;
  await turn(instance, id, 'hello'); // the project note goes with the first message; the requests below are whole messages
  // 'auto' when P9 answered it alone, 'asked' when it reached the user (answered No here), 'lock' when the lock refused it.
  const perm = async (toolCall) => {
    const events = async () => (await call(instance, `/chat/events?after=0&only=${id}`)).body.events ?? [];
    const before = (await events()).length;
    assert.equal((await call(instance, `/chat/${id}/prompt`, 'POST', { text: 'perm-json ' + JSON.stringify(toolCall) })).status, 202);
    let answered = false;
    for (let i = 0; i < 100; i++) {
      const now = (await events()).slice(before);
      const approval = now.find((e) => e.type === 'approval');
      if (approval && !answered) {
        answered = true;
        assert.equal((await call(instance, `/chat/${id}/answer`, 'POST', { request: approval.data.request, answer: { optionId: 'reject' } })).status, 200);
        continue;
      }
      const said = now.find((e) => e.type === 'update' && e.data.content?.text?.startsWith('permission:'))?.data.content.text;
      if (said && now.some((e) => e.type === 'turn-end')) {
        if (now.some((e) => e.type === 'auto-allowed')) return assert.equal(said, 'permission:allow-once') ?? 'auto';
        return now.some((e) => e.type === 'lock-rejected') ? 'lock' : 'asked';
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw new Error('no answer for ' + toolCall.name);
  };
  const read = (file) => ({ name: 'Read', kind: 'read', title: 'Read ' + file, rawInput: { file_path: file }, locations: [{ path: file }] });
  const own = path.join(files(a), 'notes.md');
  assert.equal(await perm(read(own)), 'auto', "a read in its own project's files is not asked");
  assert.equal(await perm({ name: 'Grep', kind: 'search', rawInput: { pattern: 'mine', path: files(a) } }), 'auto', 'a search there is not asked');
  assert.equal(await perm({ name: 'Glob', kind: 'search', rawInput: { pattern: '*.md', path: files(a) } }), 'auto', 'nor a glob');
  assert.equal(await perm({ name: 'Glob', kind: 'search', rawInput: { pattern: '../**', path: files(a) } }), 'asked', 'a glob that climbs out is asked');
  assert.equal(await perm({ name: 'Grep', kind: 'search', rawInput: { pattern: 'mine' } }), 'asked', 'a search with no path (the cwd) is asked');
  for (const pattern of ['{/etc/*,x}', '{x,~/y}', '{x,\\\\host\\y}', '@(/etc/*)', '@(x|/etc/*)'])
    assert.equal(await perm({ name: 'Glob', kind: 'search', rawInput: { pattern, path: files(a) } }), 'asked', `a glob with an absolute part in braces or a group is asked: ${pattern}`);
  assert.equal(await perm(read(path.join(files(b), 'other.md'))), 'asked', "a read in another project's files is asked");
  assert.equal(await perm(read(path.join(home(instance), a, 'project.json'))), 'asked', 'the project folder itself is asked');
  // An existing file: a new one is asked anyway (its path cannot be resolved), which would hide a missing tool check.
  assert.equal(await perm({ name: 'Write', kind: 'edit', title: 'Write notes.md', rawInput: { file_path: own, content: 'x' },
    locations: [{ path: own }] }), 'asked', 'a write in its own files is asked');
  assert.equal(await perm({ name: 'Bash', kind: 'execute', rawInput: { command: 'cat ' + own } }), 'asked', 'a command that reads is asked');
  assert.equal(await perm({ name: 'constructor', kind: 'read', rawInput: { file_path: own }, locations: [{ path: own }] }), 'asked', 'a tool named constructor is asked');
  await symlink(path.join(instance.workspace, 'secret.txt'), path.join(files(a), 'out.md'));
  assert.equal(await perm(read(path.join(files(a), 'out.md'))), 'asked', 'a link in its files pointing outside is asked');
  assert.equal(await perm({ name: 'Grep', kind: 'search', rawInput: { pattern: 'outside', path: files(a) } }), 'asked', 'a search over a folder holding a link is asked');
  assert.equal(await perm(read(own)), 'auto', 'a plain file beside the link is still not asked');
  assert.equal((await call(instance, '/agent-lock', 'POST', { on: true })).status, 200);
  assert.equal(await perm(read(own)), 'lock', 'the agent lock still refuses it');
  assert.equal((await call(instance, '/agent-lock', 'POST', { on: false })).status, 200);
  assert.equal((await call(instance, `/chat/${id}/project`, 'POST', { project: null })).status, 200);
  await turn(instance, id, 'moved'); // the line that the project's note no longer holds goes with this one
  assert.equal(await perm(read(own)), 'asked', 'after the chat is moved out, the same read is asked');
});

test('a project id that is not a UUID is refused on every route', { timeout: 120000 }, async (t) => {
  const instance = await start(t);
  const chat = (await call(instance, '/chat', 'POST', { provider: 'claude' })).body.conversation;
  // A folder under projects/ that looks like a project but is not named by a UUID is never read as one.
  await mkdir(path.join(home(instance), 'site'), { recursive: true });
  await writeFile(path.join(home(instance), 'site', 'project.json'), JSON.stringify({ id: 'site', name: 'Site', work: { kind: 'p9' } }));
  for (const bad of ['site', '..', '%2e%2e', 'ABCDEFAB-0000-4000-8000-000000000000', randomUUID() + 'x']) {
    // 404 (unknown project) or, for '..' and '%2e%2e', the router's own refusal of the path it normalizes to: never a 2xx.
    for (const [route, method, body] of [[`/projects/${bad}`, 'GET'], [`/projects/${bad}/delete`, 'POST', {}], [`/projects/${bad}/files`, 'POST', { name: 'a.txt', data: '' }]]) {
      const { status } = await call(instance, route, method, body);
      assert.ok(status === 404 || (['..', '%2e%2e'].includes(bad) && status === 400), `${method} ${route}: ${status}`);
    }
    assert.equal((await call(instance, '/chat', 'POST', { provider: 'claude', project: bad })).status, 400, bad);
    assert.equal((await call(instance, `/chat/${chat}/project`, 'POST', { project: bad })).status, 400, bad);
  }
  assert.equal((await call(instance, `/chat/${chat}/project`, 'POST', { project: randomUUID() })).status, 404, 'an unknown UUID');
  assert.equal((await call(instance, '/chat', 'POST', { provider: 'claude', project: null })).status, 400);
  assert.deepEqual((await call(instance, '/projects')).body.projects, []);
  assert.equal(existsSync(path.join(home(instance), 'site', 'project.json')), true, 'and never deleted through a route');
  console.log('PASS non-UUID project ids: 404 on project routes, 400 on chat create and move; a non-UUID folder is never listed');
});

test('a moved folder keeps the project id, its chats and files, and is reported missing until located', { timeout: 120000 }, async (t) => {
  const instance = await start(t);
  await userFolder(instance.workspace, 'old');
  const id = (await call(instance, '/projects', 'POST', { name: 'Moved', work: { kind: 'linked', folder: 'old' } })).body.project.id;
  await call(instance, `/projects/${id}/files`, 'POST', { name: 'brief.txt', data: b64('brief') });
  const chat = (await call(instance, '/chat', 'POST', { provider: 'claude', project: id })).body.conversation;
  await rename(path.join(instance.workspace, 'old'), path.join(instance.workspace, 'new'));
  const missing = (await call(instance, `/projects/${id}`)).body.project;
  assert.deepEqual([missing.id, missing.found, missing.chats, missing.files.map((f) => f.name), missing.agentFiles], [id, false, 1, ['brief.txt'], []]);
  assert.equal((await call(instance, '/projects')).body.projects[0].found, undefined, 'the list looks in no work folder');
  assert.equal((await list(instance)).find((c) => c.id === chat).project, id, 'the chat keeps its project');
  assert.equal((await call(instance, `/projects/${id}/locate`, 'POST', { folder: 'nowhere' })).status, 400);
  const located = await call(instance, `/projects/${id}/locate`, 'POST', { folder: 'new' });
  assert.equal(located.status, 200, located.text);
  assert.deepEqual([located.body.project.id, located.body.project.found, located.body.project.work.folder], [id, true, 'new']);
  assert.equal((await list(instance)).find((c) => c.id === chat).folder, 'new', 'its chats that started in the old folder start in the new one');
  console.log('PASS moved folder: same id, 1 chat, brief.txt kept, found:false, then located to new with found:true');
});

test('project files: a path out of the project is refused; a window holding the folder from before a Locate is refused; a saved outside folder survives File protection', { timeout: 120000 }, async (t) => {
  const instance = await start(t);
  const p9 = (await call(instance, '/projects', 'POST', { name: 'Notes', work: { kind: 'p9' } })).body.project;
  assert.equal((await call(instance, `/projects/${p9.id}/files`, 'POST', { name: 'notes.txt', data: b64('Project note') })).status, 201);
  const up = await call(instance, '/files?' + new URLSearchParams({ project: p9.id, path: '../project.json' }));
  assert.deepEqual([up.status, up.body.error], [400, 'locked-path'], up.text);
  for (const project of ['../x', randomUUID()]) assert.equal((await call(instance, '/files/list?' + new URLSearchParams({ project, path: '' }))).status, 404, project);
  assert.equal((await call(instance, '/file-protection', 'POST', { on: false })).status, 200);
  const outside = await mkdtemp(path.join(os.tmpdir(), 'p9-abs-')), moved = outside + '-moved';
  t.after(() => Promise.all([outside, moved].map((d) => rm(d, { recursive: true, force: true }))));
  await writeFile(path.join(outside, 'ledger.txt'), 'Business ledger');
  const created = await call(instance, '/projects', 'POST', { name: 'Finances', work: { kind: 'linked', folder: outside } });
  assert.equal(created.status, 201, created.text);
  const id = created.body.project.id, read = (q) => call(instance, '/files?' + new URLSearchParams({ project: id, ...q }));
  assert.equal((await read({ path: 'ledger.txt' })).status, 200);
  assert.equal((await read({ path: '../x' })).status, 400);
  await rename(outside, moved); await writeFile(path.join(moved, 'third.txt'), 'Third');
  assert.equal((await call(instance, `/projects/${id}/locate`, 'POST', { folder: moved })).status, 200);
  const stale = await read({ path: 'third.txt', folder: outside });
  assert.deepEqual([stale.status, stale.body.error], [409, 'project-moved'], stale.text);
  assert.equal((await read({ path: 'third.txt', folder: moved })).status, 200, 'the folder it holds now reads');
  assert.equal((await call(instance, '/file-protection', 'POST', { on: true })).status, 200);
  const listed = await call(instance, '/files/list?' + new URLSearchParams({ project: id, path: '' }));
  assert.equal(listed.status, 200, listed.text);
});

test("a rename, an archive and back, and a move into a project leave a chat's last used time (the list's order) as it was", { timeout: 120000 }, async (t) => {
  const instance = await start(t);
  const id = (await call(instance, '/chat', 'POST', { provider: 'claude' })).body.conversation;
  const used = async () => (await list(instance)).find((c) => c.id === id).used;
  const before = await used();
  const p = (await call(instance, '/projects', 'POST', { name: 'Kept', work: { kind: 'p9' } })).body.project.id;
  for (const [route, body] of [['rename', { title: 'Renamed' }], ['archive', { archived: true }], ['archive', { archived: false }], ['project', { project: p }]])
    assert.equal((await call(instance, `/chat/${id}/${route}`, 'POST', body)).status, 200, route);
  const after = (await list(instance)).find((c) => c.id === id);
  assert.deepEqual([after.title, after.archived, after.project, after.used], ['Renamed', false, p, before]);
});

test("a chat started in a project's folder with no project id stays a general chat; the user's choices stick", { timeout: 120000 }, async (t) => {
  const instance = await start(t);
  await userFolder(instance.workspace, 'site');
  const id = (await call(instance, '/projects', 'POST', { name: 'Site', instructions: 'Answer in French.', work: { kind: 'linked', folder: 'site' } })).body.project.id;
  const general = (await call(instance, '/chat', 'POST', { provider: 'claude', folder: 'site' })).body.conversation;
  assert.equal((await list(instance)).find((c) => c.id === general).project, null, 'never guessed from its folder');
  assert.ok(!(await turn(instance, general, 'hi')).includes('[P9: this chat is in the project'), 'a general chat gets no project note');
  assert.deepEqual((await call(instance, '/chat/started-in?folder=site')).body.conversations.map((c) => [c.id, c.project]), [[general, null]]);
  // The user moves it in: its next message carries the project's note once; an edit sends it again.
  assert.equal((await call(instance, `/chat/${general}/project`, 'POST', { project: id })).status, 200);
  assert.match(await turn(instance, general, 'first'), /\[P9: this chat is in the project "Site"\.[\s\S]*Answer in French\.[\s\S]*first$/);
  assert.equal(await turn(instance, general, 'second'), 'echo:second', 'the same note is not sent twice');
  // Step 1c: a message steered into a running turn carries no projectNote; the next message still gets no note.
  const seen = async (test, what) => {
    for (let i = 0; i < 100; i++) {
      if (test((await call(instance, `/chat/events?after=0&only=${general}`)).body.events ?? [])) return;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw new Error('never ' + what);
  };
  const said = (text) => seen((events) => events.some((e) => e.type === 'update' && e.data.content?.text === text), 'said ' + text);
  const ends = ((await call(instance, `/chat/events?after=0&only=${general}`)).body.events ?? []).filter((e) => e.type === 'turn-end').length;
  assert.equal((await call(instance, `/chat/${general}/prompt`, 'POST', { text: 'slow' })).status, 202);
  await said('working');
  assert.equal((await call(instance, `/chat/${general}/prompt`, 'POST', { text: 'mid' })).body.steered, true);
  await said('got:mid');
  assert.equal((await call(instance, `/chat/${general}/cancel`, 'POST')).status, 200);
  await seen((events) => events.filter((e) => e.type === 'turn-end').length > ends, 'ended the cancelled turn');
  assert.equal(await turn(instance, general, 'after steer'), 'echo:after steer', 'a steered message does not make the note go again');
  await call(instance, `/projects/${id}/files`, 'POST', { name: 'brief.txt', data: b64('b') });
  assert.ok((await turn(instance, general, 'third')).includes(path.join(home(instance), id, 'files', 'brief.txt')), 'an added file changes the note');
  // Rename sticks over the agent's own title; archive hides without deleting.
  assert.equal((await call(instance, `/chat/${general}/rename`, 'POST', { title: '  My   name ' })).body.title, 'My name');
  await turn(instance, general, 'title Agent title');
  assert.equal((await list(instance)).find((c) => c.id === general).title, 'My name');
  assert.equal((await call(instance, `/chat/${general}/archive`, 'POST', { archived: true })).status, 200);
  assert.equal((await list(instance)).find((c) => c.id === general).archived, true);
  assert.equal((await call(instance, `/chat/${general}/project`, 'POST', { project: null })).status, 200);
  assert.equal((await list(instance)).find((c) => c.id === general).project, null);
  console.log('PASS general chat in a project folder: project null, no note; moved in: note once, not again after a steer, again after a change; rename and archive stick');
});

test("memory: a chat in a P9 project takes project:<id>; a chat in its folder with no project is inferred as today", { timeout: 120000 }, async (t) => {
  const dir = await realpath(await mkdtemp(path.join(os.tmpdir(), 'p9-projects-memory-')));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const ws = path.join(dir, 'ws');
  await mkdir(path.join(ws, 'site', '.git'), { recursive: true });
  const ledgerFile = path.join(dir, 'p9.db'), file = path.join(dir, 'memory.db');
  const ledger = openLedger(ledgerFile);
  const U = randomUUID(), [A, B, C] = [1, 2, 3].map((n) => 'eeeeeeee-0000-4000-8000-00000000000' + n);
  const end = ['turn-end', { stopReason: 'end_turn' }];
  const insert = ledger.db.prepare('INSERT INTO events (conversation, type, data, at) VALUES (?, ?, ?, ?)');
  [[MEM, 'memory', { action: 'switch', on: true }],
    [A, 'created', { provider: 'claude', title: 'A', folder: 'site' }], [A, 'user', { text: 'hi' }], [A, ...end], // no project: inferred
    [B, 'created', { provider: 'claude', title: 'B', folder: 'site', project: U }], [B, 'user', { text: 'hi' }], [B, ...end], // in U
    [C, 'created', { provider: 'claude', title: 'C', folder: 'site', project: 'site' }], [C, 'user', { text: 'hi' }], [C, ...end], // not a UUID
    [A, 'project', { project: U }], [A, 'user', { text: 'moved in' }], [A, ...end], // moved in by the user
    [A, 'project', { project: null }], [A, 'user', { text: 'moved out' }], [A, ...end],
  ].forEach(([conversation, type, data], i) => insert.run(conversation, type, JSON.stringify(data), 1767000000000 + i * 100));
  ledger.db.close();
  const memory = startMemory({ ledgerFile, file, workspace: ws });
  await memory.idle();
  await memory.close();
  const db = new DatabaseSync(file, { readOnly: true });
  const rows = db.prepare('SELECT conversation, user_text, project FROM records ORDER BY key').all().map((r) => [r.conversation, r.user_text, r.project]);
  db.close();
  assert.deepEqual(rows, [[A, 'hi', 'site'], [B, 'hi', 'project:' + U], [C, 'hi', 'site'], [A, 'moved in', 'project:' + U], [A, 'moved out', 'site']]);
  console.log('PASS memory: general chat in site -> site; project chat -> project:<id>; non-UUID project ignored; move in and out followed');
});

test('ledger schema 3: every chat from before is a general chat, not archived; the old file is kept', { timeout: 120000 }, async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'p9-projects-ledger-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  // A real ledger (and memory.db, if any), copied read-only into test/real-state/ for one staged run and never committed
  // (the dev space passes no environment); else one made at schema 2.
  const source = existsSync(path.join(root, 'test', 'real-state', 'p9.db')) ? path.join(root, 'test', 'real-state') : null;
  const file = path.join(dir, 'p9.db');
  if (source) for (const name of ['p9.db', 'memory.db'].filter((name) => existsSync(path.join(source, name)))) await copyFile(path.join(source, name), path.join(dir, name));
  else {
    const { MIGRATIONS } = await import('../apps/server/ledger.mjs');
    openLedger(file, { steps: MIGRATIONS.slice(0, 2) }).db.close();
    const db = new DatabaseSync(file);
    db.prepare("INSERT INTO conversations (id, provider, title, state, created, folder) VALUES (?, 'claude', 'Old', 'idle', 1, 'site')").run(randomUUID());
    db.close();
  }
  const read = (sql) => { const db = new DatabaseSync(file, { readOnly: true }); try { return db.prepare(sql).all(); } finally { db.close(); } };
  const before = read('SELECT id, title, folder FROM conversations ORDER BY id').map((r) => ({ ...r }));
  const ledger = openLedger(file);
  ledger.db.close();
  assert.equal(SCHEMA, 4); // 4 (A7 Delegate) adds parent and key; this test is about step 3's columns
  assert.equal(read('PRAGMA user_version')[0].user_version, 4);
  const after = read('SELECT id, title, folder, project, archived FROM conversations ORDER BY id').map((r) => ({ ...r }));
  assert.deepEqual(after.map(({ id, title, folder }) => ({ id, title, folder })), before);
  assert.ok(after.every((r) => r.project === null && r.archived === 0));
  assert.ok(existsSync(file + '.v2.bak'), 'the schema 2 file is kept beside it');
  if (source) {
    const memory = startMemory({ ledgerFile: file, file: path.join(dir, 'memory.db'), workspace: dir });
    await memory.idle();
    const stats = memory.stats();
    await memory.close();
    assert.equal(stats.workerError, null);
    console.log('P9_REAL_STATE memory ' + JSON.stringify(stats));
  }
  console.log(`PASS ledger schema 3 on ${source ? 'the real ledger copy' : 'a schema 2 ledger'}: ${after.length} chats, all general, none archived; .v2.bak kept`);
});

// O308 (r2): a project put away takes no new chats from any caller, and the user is asked nothing first. The daemon's
// create refuses its id; a Start sprint press and an agent's start_sprint are refused before the user is asked, any
// script runs or the start is recorded; an agent in one of its chats cannot start a worker, a worktree one too, before
// an ask, a worker folder or any chat is made. A start that passed its first check is refused at its lead's create
// too, leaving no record behind. Brought back, all of it works again.
test('an archived project takes no new chats', { timeout: 180000 }, async (t) => {
  const instance = await dstart(t);
  const away = (await dcall(instance, '/projects', 'POST', { name: 'Away', work: { kind: 'p9' } })).body.project.id;
  const me = await dagent(t, instance, { project: away }); // a chat in the project, with its MCP tools
  // A tool call that may ask the user first: the ask is answered, never waited on, and counted. A refusal that asked
  // first made the user allow something P9 then refused — r2's finding.
  let asked = 0;
  const mayAsk = async (name, args) => {
    const pending = me.tool(name, args);
    const raced = await Promise.race([pending.then((reply) => ({ reply })), duntil(instance, (e) => e.conversation === me.conversation && e.type === 'approval', me.cursor).then(({ hit, cursor }) => ({ hit, cursor }), () => ({}))]);
    if (raced.hit) { asked += 1; me.cursor = raced.cursor; await dcall(instance, '/chat/' + me.conversation + '/answer', 'POST', { request: raced.hit.data.request, answer: { optionId: 'allow' } }); }
    return pending;
  };
  const made = await me.tool('new_sprint', { title: 'Away sprint' });
  await writeFile(path.join(made.folder, 'roles.json'), JSON.stringify({ roles: [{ key: 'lead', provider: 'claude', model: CATALOG.find((a) => a.id === 'claude').ladder[0], effort: 'high' }] }));
  await writeFile(path.join(made.folder, 'roles/lead.work.md'), 'config');
  // A before-start script that leaves a mark when it runs (the sprint hook tests' shape): a refusal that let it run
  // leaves the mark behind, and its hold file parks a start inside the script so a case can put the project away under it.
  const ws = instance.workspace, mark = path.join(ws, 'before-start-ran'), hold = path.join(ws, 'hold-before-start');
  writeFileSync(path.join(ws, 'mark.mjs'), `import fs from 'node:fs'; import path from 'node:path';
let s = ''; process.stdin.on('data', (d) => { s += d; }).on('end', async () => { const here = import.meta.dirname;
  fs.writeFileSync(path.join(here, 'before-start-ran'), '1');
  while (fs.existsSync(path.join(here, 'hold-before-start'))) await new Promise((r) => setTimeout(r, 50)); });`);
  await writeFile(path.join(made.folder, 'hooks.json'), JSON.stringify({ scripts: [{ name: 'mark', command: process.execPath + ' ' + path.join(ws, 'mark.mjs'), point: 'before-start', blocking: true }] }));
  const shown = (await dcall(instance, '/projects/' + away)).body.project.sprints.find((s) => s.lead === made.sprint).files.find((f) => f.name === 'hooks.json');
  const base = (await drows(instance)).length;

  assert.equal((await dcall(instance, '/projects/' + away, 'POST', { archived: true })).status, 200);
  const refused = await dcall(instance, '/chat', 'POST', { provider: 'claude', project: away });
  assert.equal(refused.status, 409, JSON.stringify(refused.body));
  assert.equal(refused.body.error, 'project-archived');
  const press = await dcall(instance, '/sprints/' + made.sprint + '/start', 'POST', { hooks: shown.hash });
  assert.equal(press.status, 409, JSON.stringify(press.body));
  assert.equal(press.body.error, 'project-archived', 'a Start sprint press in an archived project was not refused');
  assert.equal((await mayAsk('start_sprint', { sprint: made.sprint })).error, 'project-archived', 'an agent\'s start_sprint in an archived project was not refused');
  assert.equal((await mayAsk('open_chat', { text: 'work', key: 'w-1' })).error, 'project-archived');
  assert.equal((await mayAsk('open_chat', { text: 'work', key: 'w-2', worktree: true })).error, 'project-archived', 'a worktree worker was not refused');
  assert.equal(asked, 0, 'an archived project asked the user before refusing a start or a worker');
  assert.equal(existsSync(mark), false, 'a refused press or start_sprint ran its before-start script');
  assert.equal(existsSync(path.join(path.dirname(made.folder), me.conversation, 'workers')), false, 'a refused open_chat made a worker folder');
  assert.equal((await drows(instance)).length, base, 'the refusals made a chat');
  assert.equal((await dcall(instance, '/projects/' + away)).body.project.sprints.find((s) => s.lead === made.sprint).started, undefined, 'the start was recorded');

  // A start that passed its first check can still be refused at the lead's create — the project put away while its
  // before-start script runs — and it leaves nothing behind: no start record, no lead.
  assert.equal((await dcall(instance, '/projects/' + away, 'POST', { archived: false })).status, 200);
  writeFileSync(hold, '');
  const mid = dcall(instance, '/sprints/' + made.sprint + '/start', 'POST', { hooks: shown.hash });
  for (let i = 0; !existsSync(mark) && i < 400; i += 1) await dpause(50); // the mark says the script is running
  assert.equal((await dcall(instance, '/projects/' + away, 'POST', { archived: true })).status, 200);
  rmSync(hold);
  const refusedLate = await mid;
  assert.equal(refusedLate.status, 409, JSON.stringify(refusedLate.body));
  assert.equal(refusedLate.body.error, 'project-archived', JSON.stringify(refusedLate.body));
  assert.equal((await dcall(instance, '/projects/' + away)).body.project.sprints.find((s) => s.lead === made.sprint).started, undefined, 'a start refused at its lead left the start recorded');
  assert.equal((await drows(instance)).length, base, 'a start refused at its lead made a chat');

  assert.equal((await dcall(instance, '/projects/' + away, 'POST', { archived: false })).status, 200);
  assert.equal((await dcall(instance, '/chat', 'POST', { provider: 'claude', project: away })).status, 201, 'the same create works once the project is back');
  const worker = await mayAsk('open_chat', { text: 'work', key: 'w-3' }); // allowed through: its ask is answered, not dodged
  assert.equal(worker.error, undefined, JSON.stringify(worker));
  const start = await dcall(instance, '/sprints/' + made.sprint + '/start', 'POST', { hooks: shown.hash });
  assert.equal(start.body.error, undefined, JSON.stringify(start.body));
  assert.equal(start.body.started.by, 'owner');
  console.log('PASS archived project: create, Start sprint and open_chat are refused while it is away, a start refused at its lead leaves no record, and all work once it is back');
});

test('chat safety: the owner can start a new chat in a previously saved outside project', async (t) => {
  const instance = await start(t);
  const outside = await realpath(await mkdtemp(path.join(instance.directory, 'external-project-')));
  const made = await call(instance, '/projects', 'POST', { name: 'Example', work: { kind: 'linked', folder: '' } });
  assert.equal(made.status, 201, made.text);
  const id = made.body.project.id, file = path.join(home(instance), id, 'project.json');
  const saved = JSON.parse(await readFile(file, 'utf8'));
  await writeFile(file, JSON.stringify({ ...saved, work: { ...saved.work, folder: outside } }));
  const started = await call(instance, '/chat', 'POST', { provider: 'claude', project: id });
  assert.equal(started.status, 201, started.text);
  assert.equal((await call(instance, `/chat/${started.body.conversation}/folder`)).body.folder, outside);
  const arbitrary = await call(instance, '/chat', 'POST', { provider: 'claude', project: id, folder: path.dirname(outside) });
  assert.equal(arbitrary.status, 400, arbitrary.text);
});


test('chat safety: an outside project can link its checkout and start a chat in a PR worktree selected by the owner', async (t) => {
  let response;
  const instance = await daemon(t, undefined, false, async ({ workspace }) => {
    const bin = path.join(path.dirname(workspace), 'bin');
    response = path.join(bin, 'pull.json');
    await mkdir(bin);
    await writeFile(path.join(bin, 'gh'), '#!/bin/sh\ncat "$(dirname "$0")/pull.json"\n', { mode: 0o755 });
    return { args: ['--acp-override', fake], env: { PATH: bin + path.delimiter + process.env.PATH } };
  });
  const repo = await realpath(await mkdtemp(path.join(instance.directory, 'external-checkout-')));
  const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: 'pipe' }).trim();
  git(repo, 'init', '-b', 'main');
  git(repo, 'remote', 'add', 'origin', 'https://github.com/example/app.git');
  await writeFile(path.join(repo, 'file.txt'), 'example');
  git(repo, 'add', 'file.txt');
  git(repo, '-c', 'user.name=P9 Test', '-c', 'user.email=test@example.invalid', 'commit', '-m', 'Example');
  const worktree = repo + '-pr-7';
  git(repo, 'worktree', 'add', '-b', 'fix', worktree);
  await writeFile(response, JSON.stringify({ state: 'open', head: { ref: 'fix', sha: git(repo, 'rev-parse', 'HEAD'), repo: { full_name: 'example/app' } } }));

  const { project } = (await call(instance, '/projects', 'POST', { name: 'Example', work: { kind: 'linked', folder: '' } })).body;
  const file = path.join(home(instance), project.id, 'project.json');
  const saved = JSON.parse(await readFile(file, 'utf8'));
  await writeFile(file, JSON.stringify({ ...saved, work: { ...saved.work, folder: repo } }));
  const linked = await call(instance, `/projects/${project.id}/github`, 'POST', { folder: repo });
  assert.equal(linked.status, 200, linked.text);
  assert.equal(linked.body.project.github.repo, 'example/app');

  const chat = await call(instance, '/chat', 'POST', { provider: 'claude', project: project.id });
  assert.equal(chat.status, 201, chat.text);
  const picked = await call(instance, `/chat/${chat.body.conversation}/git`, 'POST', { action: 'work-pr', number: 7 });
  assert.equal(picked.status, 200, picked.text);
  assert.deepEqual([picked.body.folder, picked.body.reused], [worktree, true]);
  const body = { provider: 'claude', project: project.id, folder: picked.body.folder };
  const worker = await call(instance, '/chat', 'POST', body);
  assert.equal(worker.status, 201, worker.text);
  assert.equal((await call(instance, `/chat/${worker.body.conversation}/folder`)).body.folder, picked.body.folder);
  assert.equal((await call(instance, '/chat', 'POST', body)).status, 400, 'the worktree receipt was consumed');
});

test('chat safety: a new outside project pins its work folder before Locate', async (t) => {
  const instance = await start(t);
  const parent = await realpath(await mkdtemp(path.join(instance.directory, 'outside-parent-')));
  const made = await call(instance, '/projects', 'POST', { name: 'Example', work: { kind: 'new', parent, name: 'code' } });
  assert.equal(made.status, 201, made.text);
  const id = made.body.project.id, folder = path.join(parent, 'code');
  const original = await call(instance, '/chat', 'POST', { provider: 'claude', project: id });
  assert.equal(original.status, 201, original.text);
  await rename(folder, path.join(parent, 'old-code'));
  await mkdir(folder);
  const replaced = await call(instance, '/chat', 'POST', { provider: 'claude', project: id });
  assert.equal(replaced.status, 400, replaced.text);
});
