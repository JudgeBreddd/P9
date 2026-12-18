// A chat's git repository folder: set by the user when the repository P9's git rows and the agent should use is not the
// chat's own folder (prefs repo:<chat>). Checked like a chat folder when set and at every use.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
import { start, call, until, events, rows } from './delegate-helpers.mjs';

const said = (conversation, prefix) => (event) => event.conversation === conversation && event.type === 'update'
  && event.data.sessionUpdate === 'agent_message_chunk' && event.data.content.text?.startsWith(prefix);

test('git repository folder: the git rows and the agent use the folder the user set; a gone one is unavailable, never the chat folder\'s repository; cleared, the chat folder\'s again', { timeout: 120000 }, async (t) => {
  const instance = await start(t);
  await call(instance, '/file-protection', 'POST', { on: true }); // an absolute path is refused outside Unrestricted mode
  for (const [name, branch] of [['main', 'm'], ['other', 'o']]) {
    const dir = path.join(instance.workspace, name), g = (...a) => execFileSync('git', a, { cwd: dir, encoding: 'utf8' });
    await mkdir(dir); g('init', '-q', '-b', branch); g('config', 'user.name', 'T'); g('config', 'user.email', 't@example.invalid'); g('config', 'commit.gpgsign', 'false');
    await writeFile(path.join(dir, 'a.txt'), name + '\n'); g('add', '.'); g('commit', '-qm', 'base');
  }
  const chat = (await call(instance, '/chat', 'POST', { provider: 'claude', folder: 'main' })).body.conversation;
  const repo = (body) => call(instance, `/chat/${chat}/repo`, 'POST', body);
  const branch = async () => { const r = await call(instance, `/chat/${chat}/git`); return r.status === 200 ? r.body.branch : r.body.error; };
  const row = async () => (await rows(instance)).find((c) => c.id === chat);
  const probe = async (after = 0) => { const sent = await call(instance, `/chat/${chat}/prompt`, 'POST', { text: 'tmp' }); assert.equal(sent.status, 202, JSON.stringify(sent.body)); const r = await until(instance, said(chat, 'tmp:'), after); return { ...JSON.parse(r.hit.data.content.text.slice(4)), cursor: r.cursor }; };

  assert.equal(await branch(), 'm', 'the chat folder\'s repository until one is set');
  const first = await probe().catch((e) => { throw new Error('first probe: ' + e.message); });
  assert.ok(!first.system.includes('git repository'), 'nothing said about a repository while none is set');

  // The route: only { folder: string | null }, only a chat there is, only a folder a chat could start in.
  for (const body of [{}, { folder: 1 }, { folder: 'other', more: 1 }, ['other']]) assert.equal((await repo(body)).status, 400, JSON.stringify(body));
  assert.equal((await call(instance, '/chat/00000000-0000-4000-8000-000000000000/repo', 'POST', { folder: 'other' })).status, 404);
  for (const folder of ['missing', '../outside', instance.workspace]) assert.deepEqual([(await repo({ folder })).status, (await repo({ folder })).body.error], [409, 'folder-unavailable'], folder);
  assert.equal((await row()).repo, undefined);

  // Set: the row and the event carry it, the git rows read that repository, and the running agent is told with its next message.
  assert.deepEqual((await repo({ folder: 'other' })).body, { folder: 'other' });
  assert.equal((await row()).repo, 'other');
  assert.deepEqual((await events(instance, chat)).findLast((e) => e.type === 'repo').data, { folder: 'other' });
  assert.equal(await branch(), 'o');
  const told = await probe(first.cursor).catch((e) => { throw new Error('second probe: ' + e.message); });
  assert.match(told.note, new RegExp(`^This chat's git repository is ${path.join(instance.workspace, 'other').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')},`));

  // Gone: unavailable, never the chat folder's repository in its place.
  await rename(path.join(instance.workspace, 'other'), path.join(instance.workspace, 'moved'));
  assert.equal(await branch(), 'folder-unavailable');

  // Cleared: the chat folder's repository again, and the agent is told so.
  assert.deepEqual((await repo({ folder: null })).body, { folder: null });
  assert.equal((await row()).repo, undefined);
  assert.equal(await branch(), 'm');
  assert.match((await probe(told.cursor)).note, /^This chat's git repository is its working folder again\./);
});

test('git repository folder: set before the first message, the agent is given it at its start; a deleted chat leaves no setting behind', { timeout: 60000 }, async (t) => {
  const instance = await start(t);
  for (const name of ['main', 'other']) await mkdir(path.join(instance.workspace, name));
  for (const d of ['', 'main']) await writeFile(path.join(instance.workspace, d, 'dirs.log'), '');
  const chat = (await call(instance, '/chat', 'POST', { provider: 'claude', folder: 'main' })).body.conversation;
  assert.deepEqual((await call(instance, `/chat/${chat}/repo`, 'POST', { folder: 'other' })).body, { folder: 'other' });
  assert.equal((await call(instance, `/chat/${chat}/prompt`, 'POST', { text: 'hi' })).status, 202);
  await until(instance, (e) => e.type === 'turn-end' && e.conversation === chat);
  const dirs = (await readFile(path.join(instance.workspace, 'dirs.log'), 'utf8') + await readFile(path.join(instance.workspace, 'main', 'dirs.log'), 'utf8')).trim().split('\n').map((line) => JSON.parse(line));
  assert.ok(dirs.find((d) => d.what === 'new')?.dirs?.includes(path.join(instance.workspace, 'other')), JSON.stringify(dirs));
  assert.equal((await call(instance, `/chat/${chat}/delete`, 'POST', {})).status, 200);
  const db = new DatabaseSync(path.join(instance.directory, '.local/state/p9-foundation/p9.db'), { timeout: 5000 });
  t.after(() => db.close());
  assert.equal(db.prepare('SELECT value FROM prefs WHERE key = ?').get('repo:' + chat), undefined);
});
