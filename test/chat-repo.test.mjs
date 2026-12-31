// A chat's git repository folder: set by the user when the repository P9's git rows and the agent should use is not the
// chat's own folder (prefs repo:<chat>). Checked like a chat folder when set and at every use.
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
import { once } from 'node:events';
import { pathToFileURL } from 'node:url';
import { restart } from './helpers.mjs';
import { start, call, until, events, rows, pause } from './delegate-helpers.mjs';

const said = (conversation, prefix) => (event) => event.conversation === conversation && event.type === 'update'
  && event.data.sessionUpdate === 'agent_message_chunk' && event.data.content.text?.startsWith(prefix);

describe('a chat\'s git repository folder', { concurrency: 3 }, () => {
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

// Chats in main/ with the folders one, two and three beside it, and what each message told the agent about the repository.
async function repoKit(t, env) {
  const instance = await start(t, env), kit = { instance }, at = {};
  for (const name of ['main', 'one', 'two', 'three', 'forks', 'main/forks']) await mkdir(path.join(instance.workspace, name)); // forks: the stand-in can fork a session
  const post = (id, route, body = {}) => call(kit.instance, `/chat/${id}/${route}`, 'POST', body);
  const dir = (name) => path.join(instance.workspace, name), stop = (id) => post(id, 'stop');
  const open = async (provider = 'claude') => (await call(kit.instance, '/chat', 'POST', { provider, folder: 'main' })).body.conversation;
  const set = async (id, folder) => assert.equal((await post(id, 'repo', { folder })).status, 200);
  const ended = async (id) => { const r = await until(kit.instance, (e) => e.conversation === id && (e.type === 'turn-end' || e.type === 'error' && e.data.ends), at[id]); at[id] = r.cursor; return r.hit; };
  const send = async (id, text) => { assert.equal((await post(id, 'prompt', { text })).status, 202); return ended(id); };
  const replies = async (id) => (await events(kit.instance, id)).filter(said(id, 'tmp:'));
  // What the agent got with this message: its system prompt, and the note in front of the message.
  const got = async (id) => { const from = at[id] ?? 0; await send(id, 'tmp'); return JSON.parse((await replies(id)).find((e) => e.cursor > from).data.content.text.slice(4)); };
  // The repository a text names: a folder, 'own' for the working folder, 'away <folder>' for one that cannot be reached, or null.
  const named = (text) => {
    if (/git repository is its working folder again\./.test(text)) return 'own';
    const away = /git repository is (.+?), but that folder cannot be reached now: do not run/.exec(text)?.[1];
    const late = /git repository is (.+?), but that folder has not answered yet: git may be tried there \(git -C \1 \.\.\.\), but do not run this chat's git in another folder instead\./.exec(text)?.[1];
    return away ? 'away ' + away : late ? 'late ' + late : /git repository is (.+?), not its working folder/.exec(text)?.[1] ?? null;
  };
  const told = async (id) => named((await got(id)).note);
  const fork = async (id, reply) => {
    const made = (await post(id, 'fork', { at: reply })).body.conversation;
    at[made] = (await events(kit.instance, made)).at(-1).cursor;
    return made;
  };
  return Object.assign(kit, { post, dir, stop, open, set, ended, send, replies, got, named, told, fork });
}

test('git repository folder: changed while the chat is stopped, the resumed agent is told with the next message that reaches it, once', { timeout: 180000 }, async (t) => {
  const kit = await repoKit(t), { dir, stop, open, set, send, told } = kit;
  let instance = kit.instance;
  const prefs = (work) => { const db = new DatabaseSync(path.join(instance.directory, '.local/state/p9-foundation/p9.db'), { timeout: 5000 }); try { return work(db); } finally { db.close(); } };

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
  instance = kit.instance = await restart(t, instance, 'state-2');
  assert.equal(await told(chat), 'own', 'told after a restart of P9');
  assert.equal(await told(old), dir('two'), 'its events show the change');
  assert.equal(await told(still), dir('one'), 'what it was told is not known, so it is told what holds now');
  assert.equal(await told(still), null, 'once');

  // A fork made after a change, whose cut may be before it was told.
  const reply = (await kit.replies(old)).at(-1).cursor;
  await set(old, 'one');
  const fork = await kit.fork(old, reply);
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

test('git repository folder: an agent the chat is switched back to is told what changed while another one had the chat', { timeout: 120000 }, async (t) => {
  const { dir, open, set, told, got, named, post } = await repoKit(t), chat = await open('codex');
  const to = async (provider) => assert.equal((await post(chat, 'switch', { provider })).status, 200);
  await set(chat, 'one');
  assert.equal(named((await got(chat)).system), dir('one'));
  await to('claude'); await set(chat, 'two');
  assert.equal(named((await got(chat)).system), dir('two'));
  await to('codex');
  assert.equal(await told(chat), dir('two'), 'Codex goes on in its own older session');
  assert.equal(await told(chat), null, 'once');
  await set(chat, null); await to('claude');
  assert.equal(await told(chat), 'own', 'and Claude in its own');
});

test('git repository folder: told in a message, it is told again after a compaction; from the system prompt, or never set, it is not', { timeout: 120000 }, async (t) => {
  const { dir, open, set, send, stop, told } = await repoKit(t), chat = await open(), plain = await open(), first = await open();
  assert.equal(await told(chat), null);
  await set(chat, 'one');
  assert.equal(await told(chat), dir('one'));
  await send(chat, 'squeeze'); await stop(chat);
  assert.equal(await told(chat), dir('one'), 'after a compaction and a stop');
  assert.equal(await told(chat), null, 'once');
  await set(chat, 'two'); await send(chat, 'squeeze'); // carries the note, and compacts in the same turn
  assert.equal(await told(chat), dir('two'), 'compacted in the turn that told it');
  await set(first, 'one');
  for (const id of [plain, first]) { assert.equal(await told(id), null); await send(id, 'squeeze'); assert.equal(await told(id), null); }
});

test('git repository folder: a set folder that is gone is told as not reachable, never as cleared, and told again once it is back', { timeout: 120000 }, async (t) => {
  const { dir, open, set, stop, told, got, named } = await repoKit(t), chat = await open();
  await set(chat, 'one');
  assert.equal(await told(chat), null);
  await rename(dir('one'), dir('moved'));
  assert.equal(await told(chat), 'away ' + dir('one'), 'the agent runs');
  assert.equal(await told(chat), null, 'once');
  await stop(chat);
  assert.equal(await told(chat), null, 'nor at a resume');
  const late = await open(); await set(late, 'two'); await rename(dir('two'), dir('moved-2'));
  assert.equal(named((await got(late)).system), 'away ' + dir('two'), 'a new session starts with it');
  await rename(dir('moved'), dir('one'));
  assert.equal(await told(chat), dir('one'), 'back');
  await rename(dir('one'), dir('moved')); await set(chat, null);
  assert.equal(await told(chat), 'own', 'cleared by the user');
});

// Restarts the kit's P9 with folder checks this test can hold: slow('never') or slow(ms) for the ones that start from then on,
// slow(null) for none; checks() is how many were held. Done in the daemon's own fs.open, which only Linux's folder walk goes through.
const HOLDS = { timeout: 120000, skip: process.platform !== 'linux' };
async function holdChecks(t, kit, env = {}, args = []) {
  const file = path.join(kit.instance.directory, 'slow'), log = file + '.log', preload = file + '.mjs';
  await writeFile(preload, `import fs from 'node:fs'; import fsp from 'node:fs/promises'; import { syncBuiltinESMExports } from 'node:module';
    const open = fsp.open, held = []; // held: as a real open does, or the walk waiting on it is collected with its open folder, which ends P9
    fsp.open = async (at, ...args) => {
      const how = /\\/(one|two)$/.test(String(at)) ? fs.readFileSync(${JSON.stringify(file)}, 'utf8') : '';
      if (how) { fs.appendFileSync(${JSON.stringify(log)}, at + '\\n'); await new Promise((resolve) => how === 'never' ? held.push(resolve) : setTimeout(resolve, Number(how))); }
      return open(at, ...args);
    };
    syncBuiltinESMExports();`);
  const slow = (how) => writeFile(file, String(how ?? ''));
  await slow(null); await writeFile(log, '');
  kit.instance.child.kill('SIGTERM'); await once(kit.instance.child, 'exit');
  kit.instance = await restart(t, { ...kit.instance, extra: { ...kit.instance.extra, args: [...kit.instance.extra.args, ...args], env: { ...kit.instance.extra.env, ...env, NODE_OPTIONS: '--import=' + pathToFileURL(preload).href } } }, 'state-slow');
  return { slow, checks: async () => (await readFile(log, 'utf8')).split('\n').length - 1 };
}
const soon = async (work) => { for (let i = 0; i < 200 && !await work(); i += 1) await pause(20); };

test('git repository folder: a folder that never answers holds a message for a moment only, one check at a time, and a Stop ends the turn', HOLDS, async (t) => {
  const kit = await repoKit(t), { dir, open, set, told, ended, post } = kit, chat = await open(), { slow, checks } = await holdChecks(t, kit);
  await set(chat, 'one');
  assert.equal(await told(chat), null);
  await set(chat, 'two');
  assert.equal(await told(chat), dir('two'));
  await slow('never');
  // A Stop while the check is out: the turn ends, and the message is not sent.
  const before = (await kit.replies(chat)).length;
  assert.equal((await post(chat, 'prompt', { text: 'tmp' })).status, 202);
  await soon(checks);
  assert.equal((await post(chat, 'cancel')).status, 200);
  const end = ended(chat); end.catch(() => {});
  const stop = await Promise.race([end, pause(8000)]);
  assert.ok(stop, 'the turn ended after the Stop');
  assert.deepEqual([stop.type, stop.data.stopReason], ['turn-end', 'cancelled']);
  assert.equal((await kit.replies(chat)).length, before, 'nothing went to the agent');
  // The next ones go, told once that the folder has not answered yet, and no second check joins the one still out.
  assert.equal(await told(chat), 'late ' + dir('two'));
  assert.equal(await told(chat), null);
  assert.equal(await checks(), 1);
});

test('git repository folder: an agent start waits for a slow folder, and a Stop ends that wait', HOLDS, async (t) => {
  const kit = await repoKit(t), { dir, open, set, told, stop, post } = kit;
  const chat = await open(), { slow, checks } = await holdChecks(t, kit, {}, ['--acp-share', 'codex']), logs = ['', 'main'].map((d) => path.join(kit.instance.workspace, d, 'dirs.log'));
  assert.equal(await told(chat), null);
  await stop(chat); await set(chat, 'one'); await slow(6000); for (const log of logs) await writeFile(log, '');
  const waking = told(chat);
  await soon(checks); await slow(null); // awake after this one
  assert.equal(await waking, dir('one'));
  const given = (await Promise.all(logs.map((log) => readFile(log, 'utf8')))).join('').trim().split('\n').map((line) => JSON.parse(line).dirs);
  assert.ok(given[0]?.includes(dir('one')), 'the agent was given it');
  for (const provider of ['claude', 'codex']) { // codex: in a process chats share, which a Stop does not end
    const other = await open(provider), before = await checks();
    await set(other, 'two'); await slow('never');
    const sent = post(other, 'prompt', { text: 'tmp' });
    await soon(async () => await checks() > before);
    const from = Date.now();
    assert.equal((await stop(other)).status, 200);
    assert.equal((await sent).status, 409, provider);
    assert.ok(Date.now() - from < 5000, provider + ': the Stop did not wait for the folder');
    await slow(null);
  }
});

test('git repository folder: a check that never settled is made again after a while, and two at most stay open', HOLDS, async (t) => {
  const kit = await repoKit(t), { dir, open, set, told } = kit, chat = await open(), { slow, checks } = await holdChecks(t, kit, { P9_REPO_AGAIN_MS: '3000' });
  await set(chat, 'one');
  assert.equal(await told(chat), null);
  await slow('never');
  assert.notEqual(await told(chat), null);
  await slow(null); await pause(3000);
  assert.equal(await told(chat), dir('one'), 'found again, with the first check still open');
  await slow('never');
  assert.notEqual(await told(chat), null);
  assert.equal(await checks(), 2);
  await pause(3000);
  assert.equal(await told(chat), null);
  assert.equal(await checks(), 2, 'no third one');
});

test('git repository folder: outside the workspace too, a check that never settled is made again after a while', HOLDS, async (t) => {
  const kit = await repoKit(t), { post, open, told } = kit, chat = await open(), folder = path.join(await realpath(kit.instance.directory), 'one');
  await mkdir(folder);
  const { slow, checks } = await holdChecks(t, kit, { P9_REPO_AGAIN_MS: '3000' }), chosen = { path: folder, chat, use: 'repo' };
  const yes = await call(kit.instance, '/chat-folder', 'POST', { ...chosen, check: true });
  assert.equal(yes.status, 200, JSON.stringify(yes.body));
  assert.equal((await call(kit.instance, '/chat-folder', 'POST', { ...chosen, token: yes.body.token })).status, 200);
  assert.equal((await post(chat, 'repo', { folder })).status, 200);
  assert.equal(await told(chat), null);
  await slow('never');
  assert.notEqual(await told(chat), null);
  await slow(null); await pause(3000);
  assert.equal(await told(chat), folder, 'found again, with the first check still open');
  assert.equal(await checks(), 1);
});

test('git repository folder: changed back after a turn that failed with the note read, the agent is told', { timeout: 120000 }, async (t) => {
  const { instance, dir, open, set, told, send, post, ended } = await repoKit(t), chat = await open();
  const record = () => { const db = new DatabaseSync(path.join(instance.directory, '.local/state/p9-foundation/p9.db'), { timeout: 5000 }); try { return JSON.parse(db.prepare('SELECT value FROM prefs WHERE key = ?').get('repo-told:' + chat).value); } finally { db.close(); } };
  await set(chat, 'one');
  assert.equal(await told(chat), null);
  await set(chat, 'two');
  assert.equal((await post(chat, 'prompt', { text: 'slow fail' })).status, 202);
  await soon(async () => (await events(instance, chat)).some(said(chat, 'working')));
  const meanwhile = record();
  assert.equal((await ended(chat)).type, 'error');
  await set(chat, 'one');
  assert.equal(await told(chat), dir('one'));
  assert.equal(await told(chat), null, 'once');
  assert.ok(record().session);
  assert.equal(meanwhile.session, undefined, 'not known while the note was on its way, so nor if P9 is killed then');
  await set(chat, 'two'); await send(chat, 'squeezefail'); await set(chat, 'one');
  assert.equal(await told(chat), dir('one'), 'a turn that compacted and then failed');
  await set(chat, 'two'); await send(chat, 'crash'); await set(chat, 'one');
  assert.equal(await told(chat), dir('one'), 'an agent that died with the note');
});

test('git repository folder: back after a turn that failed with the agent told it was gone, the agent is told', { timeout: 120000 }, async (t) => {
  const { dir, open, set, told, send } = await repoKit(t), chat = await open();
  await set(chat, 'one');
  assert.equal(await told(chat), null);
  await rename(dir('one'), dir('moved')); await send(chat, 'slow fail'); await rename(dir('moved'), dir('one'));
  assert.equal(await told(chat), dir('one'));
});

test('git repository folder: a cancelled turn may never have read the note, so the next message tells it', { timeout: 120000 }, async (t) => {
  const { instance, dir, open, set, told, stop, post, ended } = await repoKit(t);
  for (const provider of ['claude', 'codex']) {
    const chat = await open(provider);
    await set(chat, 'one'); await told(chat);
    await stop(chat); await set(chat, 'two');
    assert.equal((await post(chat, 'prompt', { text: 'slow' })).status, 202);
    await soon(async () => (await events(instance, chat)).some(said(chat, 'working')));
    assert.equal((await post(chat, 'cancel')).status, 200);
    assert.equal((await ended(chat)).data.stopReason, 'cancelled');
    assert.equal(await told(chat), dir('two'), provider);
    assert.equal(await told(chat), null, provider + ': once');
  }
});

// A real update hand-over (holders.mjs) with a stand-in systemd, as in idle-stop.test.mjs.
test('git repository folder: an older note kept through an update goes before the one that holds now', { timeout: 120000, skip: process.platform !== 'linux' }, async (t) => {
  const runtime = await mkdtemp(path.join(os.tmpdir(), 'p9-run-')), bin = path.join(runtime, 'bin'), at = path.join(runtime, 'p9-holders');
  for (const d of ['systemd', 'bin']) await mkdir(path.join(runtime, d));
  await writeFile(path.join(runtime, 'systemd', 'private'), '');
  for (const [name, text] of [['systemd-run', 'while [ "$1" != -- ]; do shift; done; shift; exec "$@"\n'], ['systemctl', 'case " $* " in *" is-active "*) echo inactive; exit 3;; esac\n']]) await writeFile(path.join(bin, name), '#!/bin/sh\n' + text, { mode: 0o755 });
  t.after(() => rm(runtime, { recursive: true, force: true })); // the pass too, so each holder stops once no P9 holds it
  const kit = await repoKit(t, { INVOCATION_ID: 'test', XDG_RUNTIME_DIR: runtime, PATH: bin + path.delimiter + process.env.PATH }), { dir, open, set, send, got } = kit;
  for (const d of ['', 'main']) await writeFile(path.join(kit.instance.workspace, d, 'no-system-prompt'), '');
  const chat = await open('codex');
  await send(chat, '/tmp'); // a slash command carries no note, so its temp-folder note still waits
  const [folder] = await readdir(at), held = path.join(at, folder, 'held.json');
  await writeFile(path.join(at, folder, 'pass.json'), JSON.stringify({ deadline: Date.now() + 120_000 }));
  kit.instance.child.kill('SIGTERM'); await once(kit.instance.child, 'exit');
  const [entry] = JSON.parse(await readFile(held, 'utf8'));
  assert.ok(entry.tmpNote, 'kept with its note');
  await writeFile(held, JSON.stringify([{ ...entry, tmpNote: entry.tmpNote + `\nThis chat's git repository is ${dir('one')}, not its working folder: run git there.` }])); // as the version before wrote it
  kit.instance = await restart(t, kit.instance, 'state-kept');
  await set(chat, 'two');
  assert.deepEqual([...(await got(chat)).note.matchAll(/git repository is (.+?), not its working folder/g)].map((m) => m[1]), [dir('one'), dir('two')]);
});

test('git repository folder: a fork of a fork, cut before the change, is told it too', { timeout: 120000 }, async (t) => {
  const { instance, dir, open, set, send, told, replies, fork, got, named } = await repoKit(t), chat = await open();
  await set(chat, 'one');
  assert.equal(await told(chat), null);
  await set(chat, 'two');
  assert.equal(await told(chat), dir('two'));
  const first = await fork(chat, (await replies(chat))[0].cursor);
  await send(first, '/tmp'); // a slash command carries no note, so this reply is from before the fork was told
  const types = async (id) => (await events(instance, id)).map((e) => e.type), last = (await events(instance, first)).findLast(said(first, '')).cursor;
  const second = await fork(first, last);
  assert.equal(await told(second), dir('two'));
  assert.equal(await told(second), null, 'once');
  assert.ok(!(await types(second)).includes('from-history'), 'its session was cut from the first fork\'s');
  assert.equal(await told(first), dir('two'));
  // Cut at a reply that was copied, the agent has no point to cut at: a new session, whose system prompt has the folder.
  const third = await fork(first, (await replies(first))[0].cursor);
  assert.equal(named((await got(third)).system), dir('two'));
  assert.ok((await types(third)).includes('from-history'));
  // Set and cleared again: the fork's session may still name the old one. Never set: nothing to say.
  await set(chat, null);
  assert.equal(await told(await fork(chat, (await replies(chat))[0].cursor)), 'own');
  const plain = await open(); await send(plain, 'tmp');
  assert.equal(await told(await fork(plain, (await replies(plain))[0].cursor)), null);
});
});
