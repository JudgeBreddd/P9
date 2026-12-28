// A chat's git repository folder: set by the user when the repository P9's git rows and the agent should use is not the
// chat's own folder (prefs repo:<chat>). Checked like a chat folder when set and at every use.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
import { once } from 'node:events';
import { restart } from './helpers.mjs';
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

test('git repository folder: changed while the chat is stopped, the resumed agent is told with the next message that reaches it, once', { timeout: 180000 }, async (t) => {
  let instance = await start(t);
  for (const name of ['main', 'one', 'two', 'forks', 'main/forks']) await mkdir(path.join(instance.workspace, name)); // forks: the stand-in can fork a session
  const dir = (name) => path.join(instance.workspace, name), prefs = (work) => { const db = new DatabaseSync(path.join(instance.directory, '.local/state/p9-foundation/p9.db'), { timeout: 5000 }); try { return work(db); } finally { db.close(); } };
  const at = {}, stop = (id) => call(instance, `/chat/${id}/stop`, 'POST', {});
  const open = async (provider = 'claude') => (await call(instance, '/chat', 'POST', { provider, folder: 'main' })).body.conversation;
  const set = async (id, folder) => assert.equal((await call(instance, `/chat/${id}/repo`, 'POST', { folder })).status, 200);
  const send = async (id, text) => { assert.equal((await call(instance, `/chat/${id}/prompt`, 'POST', { text })).status, 202); const r = await until(instance, (e) => e.conversation === id && (e.type === 'turn-end' || e.type === 'error' && e.data.ends), at[id]); at[id] = r.cursor; };
  // The repository line of the note this message carried: a folder, 'own' for the working folder, or null.
  const told = async (id) => {
    const from = at[id] ?? 0; await send(id, 'tmp');
    const { note } = JSON.parse((await events(instance, id)).find((e) => e.cursor > from && said(id, 'tmp:')(e)).data.content.text.slice(4));
    return /git repository is its working folder again\./.test(note) ? 'own' : /git repository is (.+?), not its working folder/.exec(note)?.[1] ?? null;
  };

  const chat = await open();
  await set(chat, 'one');
  assert.equal(await told(chat), null, 'a new session has it in its system prompt');
  await stop(chat); await set(chat, 'two');
  const turns = (await events(instance, chat)).filter((e) => e.type === 'user').length;
  await send(chat, 'auth-required'); // the agent refuses this message
  assert.equal(await told(chat), dir('two'), 'a failed message leaves it owed');
  assert.equal(await told(chat), null, 'told once');
  assert.equal((await events(instance, chat)).filter((e) => e.type === 'user').length, turns + 3, 'no message of P9\'s own');
  await stop(chat);
  assert.equal(await told(chat), null, 'nor at a resume with nothing changed');
  await stop(chat); await set(chat, 'one'); await set(chat, null);
  await send(chat, '/tmp');
  assert.equal(await told(chat), 'own', 'only the last change is told, and not with a slash command');
  await stop(chat); await set(chat, 'one'); await set(chat, null);
  assert.equal(await told(chat), null, 'changed and changed back');
  await set(chat, 'one');
  assert.equal(await told(chat), dir('one'), 'a running agent the same way');

  // A chat from before P9 kept what was told, and P9 started again between the change and the resume.
  const old = await open(), still = await open();
  await set(still, 'one');
  assert.deepEqual([await told(old), await told(still)], [null, null]);
  await Promise.all([chat, old, still].map(stop));
  await set(chat, null); await set(old, 'two');
  prefs((db) => { for (const id of [old, still]) assert.equal(db.prepare('DELETE FROM prefs WHERE key = ?').run('repo-told:' + id).changes, 1); });
  instance.child.kill('SIGTERM'); await once(instance.child, 'exit');
  instance = await restart(t, instance, 'state-2');
  assert.equal(await told(chat), 'own', 'told after a restart of P9');
  assert.equal(await told(old), dir('two'), 'its events show the change');
  assert.equal(await told(still), null, 'nothing shows a change, so nothing is said');

  // The set folder is gone at the resume: the same path.
  await stop(old); await rename(dir('two'), dir('moved'));
  assert.equal(await told(old), 'own');
  // A fork made after a change, whose cut may be before it was told.
  const reply = (await events(instance, old)).findLast(said(old, 'tmp:')).cursor;
  await set(old, 'one');
  const fork = (await call(instance, `/chat/${old}/fork`, 'POST', { at: reply })).body.conversation;
  at[fork] = (await events(instance, fork)).at(-1).cursor;
  assert.equal(await told(fork), dir('one'), 'a fork that took over the session');
  assert.equal(await told(fork), null);

  // An agent that takes no system prompt: with its first message, then only a change.
  await writeFile(path.join(instance.workspace, 'main', 'no-system-prompt'), ''); await writeFile(path.join(instance.workspace, 'no-system-prompt'), '');
  for (const provider of ['codex', 'agy']) {
    const id = await open(provider);
    await set(id, 'one');
    assert.equal(await told(id), dir('one'), provider);
    await stop(id);
    assert.equal(await told(id), null, provider + ' resumed, nothing changed');
    await stop(id); await set(id, null);
    assert.equal(await told(id), 'own', provider + ' resumed after a change');
  }
  assert.equal((await call(instance, `/chat/${chat}/delete`, 'POST', {})).status, 200);
  assert.equal(prefs((db) => db.prepare('SELECT value FROM prefs WHERE key = ?').get('repo-told:' + chat)), undefined);
});
