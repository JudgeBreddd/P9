// The parent folders allowed in Settings > Chat Focus (SECURITY.md § Delegate, Parent folders): in Auto, a Capcom chat's worker
// starts in any folder under one without a card, and every other start asks or is refused as before.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { realpath, stat } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import { chromium } from '@playwright/test';
import { createWorkerParents } from '../apps/server/worker-parents.mjs';
import { wideFolderKind } from '../apps/server/mission.mjs';
import { networkPath } from '../apps/server/path-links.mjs';
import { guardFolders } from '../packages/files/index.mjs';
import { start, call, agent, connect, rows, until } from './delegate-helpers.mjs';
import { startPeer, linkPeers } from './link-peers.mjs';
import { ledgerPath, passkeyDevice, enrollDevice, remoteSession } from './helpers.mjs';

const LINE = 'To allow a parent folder once for all folders under it, use Settings > Chat Focus.';
const CHANGED = 'P9 asks because the allowed folder above this one was changed or not found: choose it again in Settings > Chat Focus.';
const dir = (...parts) => { const at = path.join(...parts); fs.mkdirSync(at, { recursive: true }); return at; };
const fresh = () => fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'p9-parents-')));
const memory = () => { const db = new DatabaseSync(':memory:'); db.exec('CREATE TABLE prefs (key TEXT PRIMARY KEY, value TEXT)'); return db; };
const look = (workspace) => async (folder) => {
  const info = await stat(folder, { bigint: true }), wideKind = await wideFolderKind(folder, workspace);
  return { folder, identity: info.dev + ':' + info.ino, wide: Boolean(wideKind), wideKind };
};
const add = async (parents, folder, device = '') => {
  const shown = await parents.change({ path: folder, check: true }, device);
  return shown.status === 200 ? parents.change({ path: shown.folder, token: shown.token }, device) : shown;
};
// Parents on the real disk, with their own made-up workspace.
function kept() {
  const base = fresh(), workspace = dir(base, 'ws'), repos = dir(base, 'sam', 'repos'), check = look(workspace);
  const parents = createWorkerParents({ db: memory(), workspace, check, real: realpath, look: stat, machine: 'here' });
  return { base, workspace, repos, parents, under: async (folder) => parents.covers(await check(await realpath(folder))) };
}

test('only a folder under the parent is covered, by its real path', async () => {
  const { base, repos, parents, under } = kept(), one = dir(repos, 'one'), deep = dir(one, 'a', 'b');
  assert.equal(await under(one), null, 'nothing is allowed by default');
  assert.equal((await add(parents, repos)).folder, repos);
  assert.deepEqual([await under(one), await under(deep)], ['yes', 'yes']);
  assert.equal(await under(dir(repos, 'made-later')), 'yes');
  for (const out of [repos, dir(base, 'sam', 'repos-old', 'x'), dir(base, 'sam', 'other')]) assert.equal(await under(out), null, path.basename(out));
  const away = dir(base, 'sam', 'other'), link = path.join(repos, 'link');
  fs.symlinkSync(away, link, 'junction');
  assert.equal(await under(link), null, 'a link leads to its real folder');
  assert.equal(await under(path.join(repos, '..', 'other')), null);
  for (const name of ['.git', '_private']) assert.equal(await under(dir(one, name, 'x')), null, name + ' stays asked about');
});

test('a mount on the way is not covered', async () => {
  const { workspace, repos } = kept(), mount = dir(repos, 'disk'), inMount = dir(mount, 'x'), check = look(workspace);
  const parents = createWorkerParents({ db: memory(), workspace, check, real: realpath, look: stat, machine: 'here', disk: { kind: async (at, ws) => (at === mount ? 'drive' : wideFolderKind(at, ws)) } });
  await add(parents, repos);
  for (const at of [mount, inMount]) assert.equal(await parents.covers({ folder: at }), null, at);
  assert.equal(await parents.covers({ folder: dir(repos, 'plain') }), 'yes');
});

test('a parent renamed, replaced or turned into a link stops counting, and is said to have changed', async () => {
  for (const how of ['renamed', 'replaced', 'link']) {
    const { base, repos, parents, under } = kept(), moved = path.join(base, 'sam', 'moved');
    dir(repos, 'one');
    await add(parents, repos);
    fs.renameSync(repos, moved);
    if (how === 'replaced') dir(repos, 'one');
    if (how === 'link') fs.symlinkSync(moved, repos, 'junction');
    assert.equal(await under(how === 'replaced' ? path.join(repos, 'one') : path.join(moved, 'one')), 'changed', how);
    assert.deepEqual((await parents.list()).parents, [{ folder: repos, ok: false }], how);
    if (how === 'replaced') { await add(parents, repos); assert.equal(await under(path.join(repos, 'one')), 'yes', 'chosen again'); assert.equal((await parents.list()).parents.length, 1); }
  }
});

test('the home folder, a drive, the workspace, P9\'s own folders and sign-in places cannot be a parent, nor what holds them', async () => {
  const { base, workspace, parents } = kept(), own = dir(base, 'own', 'p9');
  guardFolders(own);
  const home = fs.realpathSync.native(os.homedir());
  const why = async (folder) => { const r = await add(parents, folder); return [r.status, r.why?.split('.')[0]]; };
  for (const at of [home, path.parse(home).root, path.dirname(home), base]) assert.deepEqual(await why(at), [403, 'That is a whole drive, your home folder, or a folder that holds the workspace'], at);
  assert.deepEqual(await why(workspace), [403, 'That is a whole drive, your home folder, or a folder that holds the workspace']);
  assert.match((await why(dir(workspace, 'in')))[1], /in the workspace/);
  for (const at of [own, dir(own, 'in'), path.dirname(own)]) assert.match((await why(at))[1], /P9's own folders/, at);
  const keys = process.env.CODEX_HOME; // one of the usual sign-in places, put in a made-up folder
  process.env.CODEX_HOME = dir(base, 'sign', 'codex');
  try { for (const at of [process.env.CODEX_HOME, path.dirname(process.env.CODEX_HOME)]) assert.match((await why(at))[1], /sign-ins and keys/, at); }
  finally { if (keys === undefined) delete process.env.CODEX_HOME; else process.env.CODEX_HOME = keys; }
  assert.match((await why(path.join(base, 'missing')))[1], /could not open/);
  assert.deepEqual((await parents.list()).parents, []);
});

test('a parent that comes to hold P9\'s own folder stops counting', async () => {
  const { repos, parents, under } = kept(), one = dir(repos, 'one');
  await add(parents, repos);
  assert.equal(await under(one), 'yes');
  guardFolders(dir(repos, 'p9-state'));
  assert.equal(await under(one), 'changed');
});

test('a confirmation counts once, on the device that asked, for the folder as it was, for two minutes', async (t) => {
  const { repos, parents } = kept(), other = dir(path.dirname(repos), 'other');
  const shown = async (device = 'a') => (await parents.change({ path: repos, check: true }, device)).token;
  const save = async (token, device = 'a', folder = repos) => (await parents.change({ path: folder, token }, device)).status;
  assert.equal(await save(randomUUID()), 409, 'a token nobody was shown');
  assert.equal(await save(await shown(), 'b'), 409, 'another device');
  assert.equal(await save(await shown(), 'a', other), 409, 'another folder');
  const old = await shown(), now = Date.now();
  t.mock.method(Date, 'now', () => now + 121_000);
  assert.equal(await save(old), 409, 'too old');
  const swapped = await shown();
  fs.renameSync(repos, repos + '-was'); dir(repos);
  assert.equal(await save(swapped), 409, 'another folder by the same name');
  const renamed = await shown(), elsewhere = repos + '-elsewhere';
  fs.renameSync(repos, elsewhere);
  assert.equal(await save(renamed, 'a', elsewhere), 409, 'the same folder by a name the user was not shown');
  fs.renameSync(elsewhere, repos);
  const token = await shown();
  assert.deepEqual([await save(token), await save(token)], [200, 409], 'once');
  for (const body of [null, [], {}, { path: repos }, { path: repos, check: false }, { path: 'repos', check: true }, { path: repos, check: true, token }, { folder: repos }, { remove: 1 }]) assert.equal((await parents.change(body, 'a')).status, 400, JSON.stringify(body));
});

test('at most 16 parents', async () => {
  const { base, parents } = kept();
  for (let i = 0; i < 16; i += 1) assert.equal((await add(parents, dir(base, 'many', 'p' + i))).status, 200);
  assert.equal((await add(parents, dir(base, 'many', 'p16'))).status, 409);
  assert.equal((await add(parents, path.join(base, 'many', 'p3'))).status, 200, 'one chosen again takes no new place');
});

test('Windows paths: another computer and a mapped drive are never a parent, a neighbour and another spelling are not covered', async () => {
  const p = path.win32, ids = new Map(), looked = [], mapped = new Map([['Z:\\repos', '\\\\server\\share\\repos']]);
  const id = (at) => { if (!ids.has(at)) ids.set(at, ids.size + 1); return ids.get(at); };
  const disk = { p, real: async (at) => { looked.push(at); return mapped.get(at) ?? p.resolve(at); }, look: async (at) => { looked.push(at); return { dev: 7n, ino: BigInt(id(at)), mode: 0n }; }, kind: async () => null, network: (at) => at.startsWith('\\\\'), closed: () => false };
  const parents = createWorkerParents({ db: memory(), workspace: 'C:\\ws', machine: 'here', disk, check: async (at) => ({ folder: at, identity: '7:' + id(at), wideKind: null }) });
  assert.match((await add(parents, '\\\\server\\share\\repos')).why, /another computer/);
  assert.deepEqual(looked, [], 'a network path was looked at');
  assert.match((await parents.change({ path: 'Z:\\repos', check: true })).why, /another computer/, 'a mapped drive was shown as one to confirm');
  assert.equal((await add(parents, 'D:\\made\\repos')).status, 200);
  const covers = (folder) => parents.covers({ folder });
  assert.deepEqual([await covers('D:\\made\\repos\\one'), await covers('D:\\made\\repos\\one\\a')], ['yes', 'yes']);
  for (const at of ['D:\\made\\repos', 'D:\\made\\repos-old\\x', 'D:\\made\\other', 'E:\\made\\repos\\one', 'd:\\MADE\\repos\\one', '\\\\server\\share\\repos\\one', '\\\\?\\D:\\made\\repos\\one']) assert.equal(await covers(at), null, at);
  assert.deepEqual(looked.filter((at) => at.startsWith('\\\\')), [], 'a network folder was looked at');
});

test('a disk that does not answer holds one look for the list and one for adding, however often they are asked', { timeout: 60000 }, async () => {
  const { base, workspace } = kept(), away = new Set(), waiting = []; // real paths asked for on a disk that is away
  const real = (at) => away.has(at) ? new Promise((done) => waiting.push(() => done(at))) : realpath(at);
  const parents = createWorkerParents({ db: memory(), workspace, check: look(workspace), real, look: stat, machine: 'here' });
  const four = [0, 1, 2, 3].map((i) => dir(base, 'many', 'p' + i));
  for (const at of four) await add(parents, at);
  const lost = dir(base, 'lost');
  for (const at of [...four, lost]) away.add(at);
  const began = performance.now(), lists = await Promise.all([parents.list(), parents.list()]);
  assert.ok(performance.now() - began < 8000, 'the list waited on each folder of the same disk'); // one wait is 3 s
  for (const { parents: shown } of lists) assert.deepEqual(shown, four.map((folder) => ({ folder, ok: false })));
  assert.equal(waiting.length, 1, 'looks left open by the list');
  const tries = await Promise.all([1, 2, 3].map(() => parents.change({ path: lost, check: true })));
  assert.ok(tries.every(({ status, why }) => status === 403 && /does not answer/.test(why)), JSON.stringify(tries));
  assert.equal(waiting.length, 2, 'looks left open by adding');
  away.clear(); for (const answer of waiting) answer();
  await new Promise(setImmediate);
  assert.ok((await parents.list()).parents.every(({ ok }) => ok), 'the disk answers again');
  assert.equal((await add(parents, lost)).status, 200);
});

test('a parent every user may write in is refused, and stops counting when it becomes one', { skip: process.platform === 'win32' && 'rights are not in a mode there' }, async () => {
  const { repos, parents, under } = kept(), one = dir(repos, 'one');
  for (const mode of [0o777, 0o1777]) { fs.chmodSync(repos, mode); assert.match((await add(parents, repos)).why ?? 'allowed', /Every user of this computer/); }
  fs.chmodSync(repos, 0o755);
  await add(parents, repos);
  assert.equal(await under(one), 'yes');
  fs.chmodSync(repos, 0o777);
  assert.equal(await under(one), 'changed');
});

test('the card names Settings only where a parent would help', async () => {
  const { base, repos, parents } = kept(), helps = (folder) => parents.helps({ folder });
  assert.equal(await helps(dir(repos, 'one')), true);
  assert.equal(await helps(dir(repos, '.git')), false, 'a locked name is asked about under a parent too');
  assert.equal(await helps(path.join(fs.realpathSync.native(os.homedir()), 'x')), false, 'the home folder cannot be a parent');
  assert.equal(await helps(dir(base, 'next-to-the-workspace')), false, 'its folder holds the workspace');
  await add(parents, repos);
  for (const at of [repos, dir(repos, 'disk', 'x')]) assert.equal(await helps(at), false, 'an allowed parent is above it, or is it: ' + at);
  fs.renameSync(repos, repos + '-moved');
  assert.equal(await helps(path.join(repos + '-moved', 'one')), true, 'a parent that stopped counting is not above it');
});

// startWorker up to the moment the chat is made, with something done while the worker is being prepared: in the script that runs
// first, or with after: n, as the nth look at the parent ends. now: what the chat's state reads from then on.
async function starting(during = () => {}, { after, worktree } = {}) {
  const now = {}, prepared = []; let looks = 0;
  const { workspace, repos, parents } = kept(), one = dir(repos, 'one'), check = look(workspace), made = [], grants = [], asked = [];
  await add(parents, repos);
  const text = (file) => fs.readFileSync(new URL('../apps/server/' + file, import.meta.url), 'utf8').replaceAll('\r\n', '\n');
  const cut = (file, from, end) => { const source = text(file), at = source.indexOf(from); assert.ok(at > 0, from); return source.slice(at, source.indexOf(end, at) + end.length); };
  const run = (code, given) => new Function(...Object.keys(given), code)(...Object.values(given));
  const change = () => during({ repos, one, parents, now });
  const chat = { workerParents: { ...parents, covers: async (at) => { const got = await parents.covers(at); if (++looks === after) await change(); return got; } }, front: () => true, actionTier: () => now.tier ?? 3,
    workers: { make: async (...args) => { prepared.push(args); return { folder: '/made' }; } }, folderConsent: (...args) => { if (args[4]) grants.push(args); return false; }, workspaceFolderName: (x) => x, lock: () => ({ on: now.lock === true }), paused: () => now.paused === true,
    delegation: () => ({ start: 'agent' }), family: () => [], sprintFiles: { ensure: () => null }, projects: { chats: { owning: async () => null } }, create: async (...args) => { made.push(args); return { status: 500 }; },
    ...run('return {' + cut('chat.mjs', 'outsideFolder: async (folder, expected) => {', '\n    },') + '};', { path, realpath, outsideCheck: async (at, expected) => { const got = await check(at); if (expected && got.identity !== expected) throw new Error('unsafe-path'); return got; } }) };
  const startWorker = run(cut('delegate.mjs', 'async function startWorker(', '\n  }\n') + 'return startWorker;', { chat, path, randomUUID, networkPath, quote: JSON.stringify, askFirst: async (_id, at) => at, tier: () => 3, pick: () => ({ provider: 'claude' }), SHORT: { claude: 'Claude' },
    startMode: () => 'Auto', modeFor: () => ({ mode: 'Auto', ceiling: 3 }), PAUSED: { error: 'paused' }, notice: async () => {}, shutFor: () => null, running: () => 0, holding: new Map([['c', [0]]]), MAX_CHILDREN: 20, WORKER: ':worker',
    allowed: async (_id, request, _signal, least) => { if (least > 3) asked.push(request.title); return least <= 3; }, hooks: { fire: async () => { if (!after) await change(); return null; } } });
  const answer = await startWorker('c', { text: 'x', folder: one, ...(worktree && { key: 'k', worktree }) }, undefined, { me: { folder: '' }, family: [], set: { start: 'agent' }, depth: 0 });
  return { answer, made, grants, asked, one, prepared };
}
test('the folder and its parent are looked at again right before the chat is made', async () => {
  const plain = await starting();
  assert.deepEqual([plain.made.length, plain.asked], [1, []]);
  assert.equal(plain.made[0][2].outside.folder, plain.one, 'the worker is given its own folder, not the parent');
  const swaps = {
    'parent removed': ({ repos, parents }) => parents.change({ remove: repos }),
    'parent replaced': ({ repos }) => { fs.renameSync(repos, repos + '-was'); dir(repos, 'one'); },
    'folder replaced': ({ one }) => { fs.renameSync(one, one + '-was'); dir(one); },
    'folder now a link': ({ one }) => { fs.renameSync(one, one + '-was'); fs.symlinkSync(one + '-was', one, 'junction'); },
  };
  for (const [what, during] of Object.entries(swaps)) {
    const got = await starting(during);
    assert.deepEqual([got.answer.error, got.made, got.grants], ['folder-changed', [], []], what);
    const own = await starting(during, { worktree: true });
    assert.deepEqual([own.answer.error, own.made, own.prepared], ['folder-changed', [], []], what + ', before its folder is prepared');
  }
});

test('Auto, the lock and Pause are read again after the last look, and before the worker\'s folder is prepared', async () => {
  const own = await starting(undefined, { worktree: true });
  assert.deepEqual([own.prepared.length, own.made.length], [1, 1]);
  // Keep asking and a narrower mode both read as a lower tier; a wider one goes on.
  const states = { 'Keep asking': [{ tier: 1 }, 'not-allowed'], 'a narrower mode': [{ tier: 2 }, 'not-allowed'], 'the agent lock': [{ lock: true }, 'agent-lock-on'], Pause: [{ paused: true }, 'paused'] };
  for (const [what, [state, error]] of Object.entries(states)) {
    const change = ({ now }) => { Object.assign(now, state); };
    const last = await starting(change, { after: 2 });
    assert.deepEqual([last.answer.error, last.made], [error, []], what + ', in the last look');
    const early = await starting(change, { after: 2, worktree: true });
    assert.deepEqual([early.answer.error, early.made, early.prepared], [error, [], []], what + ', before the folder is prepared');
  }
  assert.equal((await starting(({ now }) => { now.tier = 4; }, { after: 2 })).made.length, 1, 'Bypass');
});

// What a start does: { asked }, the title of the card it asked with (answered with `choice`), or the worker it made.
async function opens(instance, p, args, choice = 'reject') {
  const after = (await call(instance, '/chat/events?after=0')).body.cursor;
  const pending = p.tool('open_chat', { text: 'hello', ...args });
  const card = until(instance, (e) => e.conversation === p.conversation && e.type === 'approval', after).then(({ hit }) => hit.data, () => null);
  const first = await Promise.race([pending.then((made) => ({ made })), card.then((data) => ({ data }))]);
  if (first.made) return first.made;
  await call(instance, `/chat/${p.conversation}/answer`, 'POST', { request: first.data.request, answer: { optionId: choice } });
  return { asked: first.data.toolCall.title, answer: await pending };
}
const prefs = (instance, like) => { const db = new DatabaseSync(ledgerPath(instance), { readOnly: true }); try { return db.prepare('SELECT key, value FROM prefs WHERE key LIKE ?').all(like).map((r) => ({ ...r })); } finally { db.close(); } };
const allow = async (instance, folder) => {
  const shown = await call(instance, '/worker-parents', 'POST', { path: folder, check: true });
  assert.equal(shown.status, 200, JSON.stringify(shown.body));
  assert.equal((await call(instance, '/worker-parents', 'POST', { path: shown.body.folder, token: shown.body.token })).status, 200);
};
const places = (instance) => { const made = dir(fs.realpathSync.native(instance.directory), 'made'); return { made, repos: dir(made, 'repos') }; };

test('Capcom in Auto: one yes for a parent starts workers in any folder under it; a yes on a card stays as it was', { timeout: 240000 }, async (t) => {
  const instance = await start(t), { made, repos } = places(instance);
  const p = await agent(t, instance, { front: true, mode: 'Auto' });
  const carded = await opens(instance, p, { folder: dir(repos, 'carded') }, 'allow');
  assert.ok(carded.asked.includes('. ' + LINE + ' Its task: "hello"'), carded.asked);
  assert.ok(carded.answer.chat, JSON.stringify(carded.answer));
  assert.equal(prefs(instance, 'folder-grant:%').length, 1);
  await allow(instance, repos);
  const one = await opens(instance, p, { folder: dir(repos, 'one') }), later = await opens(instance, p, { folder: dir(repos, 'later', 'deep') });
  assert.ok(one.chat && later.chat, 'a second folder under the allowed parent asked: ' + JSON.stringify([one, later]));
  assert.equal(prefs(instance, 'folder-grant:%').length, 1, 'a start under a parent saved a yes of its own');
  // What the worker may reach is the same record a card gives, for its own folder.
  const record = (chat) => JSON.parse(prefs(instance, 'outside:' + chat)[0].value);
  assert.deepEqual(Object.keys(record(one.chat)), Object.keys(record(carded.answer.chat)));
  assert.equal(record(one.chat).folder, path.join(repos, 'one'));
  const ceiling = (chat) => prefs(instance, 'worker-mode-ceiling:' + chat)[0]?.value;
  assert.equal(ceiling(one.chat), ceiling(carded.answer.chat));
  // Outside it, and what is never covered: a card.
  for (const folder of [dir(made, 'repos-old', 'x'), dir(made, 'other'), repos, dir(repos, 'one', '.git'), path.join(repos, '..', 'other')]) assert.ok((await opens(instance, p, { folder })).asked, folder + ' did not ask');
  for (const folder of [repos, path.join(repos, 'one', '.git')]) assert.ok(!(await opens(instance, p, { folder })).asked.includes('Settings > Chat Focus'), folder + ': Settings cannot help');
  fs.symlinkSync(path.join(made, 'other'), path.join(repos, 'link'), 'junction');
  assert.equal((await opens(instance, p, { folder: path.join(repos, 'link') })).error, 'folder-refused');
  // Renamed: the card says why. A parent with no worker in it, whose folder Windows would not rename.
  const away = dir(made, 'away'); dir(away, 'later');
  await allow(instance, away);
  fs.renameSync(away, away + '-moved');
  const moved = await opens(instance, p, { folder: path.join(away + '-moved', 'later') });
  assert.ok(moved.asked.includes('. ' + CHANGED + ' Its task: '), moved.asked);
  assert.equal((await call(instance, '/worker-parents', 'POST', { remove: away })).body.parents.length, 1);
  // Removed: the next start asks, the card's own yes still counts, and a worker already made goes on.
  assert.deepEqual((await call(instance, '/worker-parents', 'POST', { remove: repos })).body.parents, []);
  assert.ok((await opens(instance, p, { folder: path.join(repos, 'one') })).asked);
  assert.ok((await opens(instance, p, { folder: path.join(repos, 'carded') })).chat);
  await p.done(one.chat);
  await call(instance, `/chat/${one.chat}/stop`, 'POST', {});
  const at = (await call(instance, '/chat/events?after=0')).body.cursor;
  assert.equal((await call(instance, `/chat/${one.chat}/prompt`, 'POST', { text: 'again' })).status, 202);
  await until(instance, (e) => e.conversation === one.chat && e.data?.content?.text?.includes('echo:again'), at);
});

test('every narrower way still asks or refuses: another chat, Manual, Keep asking, the agent lock, workers off', { timeout: 240000 }, async (t) => {
  const instance = await start(t), { repos } = places(instance);
  await allow(instance, repos);
  const folder = dir(repos, 'one'), p = await agent(t, instance, { front: true, mode: 'Auto' }), plain = await agent(t, instance, { mode: 'Auto' });
  const other = await opens(instance, plain, { folder });
  assert.ok(other.asked && !other.asked.includes('Settings > Chat Focus'), 'an ordinary chat: ' + JSON.stringify(other));
  await call(instance, '/delegation', 'POST', { start: 'off' });
  assert.equal((await opens(instance, p, { folder })).error, 'delegate-off');
  await call(instance, '/delegation', 'POST', { start: 'ask' });
  await call(instance, '/agent-lock', 'POST', { on: true });
  assert.equal((await opens(instance, p, { folder })).error, 'agent-lock-on');
  await call(instance, '/agent-lock', 'POST', { on: false });
  await call(instance, '/chat-safety', 'POST', { keepAsking: true });
  assert.ok((await opens(instance, p, { folder })).asked, 'Keep asking');
  await call(instance, '/chat-safety', 'POST', { keepAsking: false });
  await call(instance, `/chat/${p.conversation}/prompt`, 'POST', { text: 'mode', mode: 'Manual' });
  await until(instance, (e) => e.conversation === p.conversation && e.data?.content?.text?.startsWith('mode:'), p.cursor);
  const manual = await opens(instance, p, { folder });
  assert.ok(manual.asked && !manual.asked.includes(LINE), 'Manual: ' + JSON.stringify(manual));
  assert.deepEqual((await p.list()).filter((name) => /parent/.test(name)), [], 'an agent\'s tool names the parents');
});

test('the back lane of a stopped Capcom starts a worker under a parent as it does in the workspace, and nowhere else', { timeout: 240000 }, async (t) => {
  const instance = await start(t), { made, repos } = places(instance);
  const p = await agent(t, instance, { front: true, mode: 'Auto' });
  await p.tool('open_chat', { text: 'hello', title: 'W' });
  const { hit, cursor } = await until(instance, (e) => e.conversation === p.conversation && e.type === 'lane', p.cursor);
  await call(instance, `/chat/${hit.data.lane}/prompt`, 'POST', { text: 'mcp' });
  const lane = await connect(t, instance, hit.data.lane, cursor);
  await call(instance, `/chat/${p.conversation}/stop`, 'POST', {});
  await until(instance, (e) => e.conversation === p.conversation && ['stopped', 'closed', 'exited'].includes(e.type), cursor);
  dir(instance.workspace, 'inside');
  assert.ok((await lane.tool('open_chat', { text: 'hello', folder: 'inside' })).chat, 'in the workspace');
  assert.equal((await lane.tool('open_chat', { text: 'hello', folder: dir(repos, 'one') })).error, 'front-stopped');
  await allow(instance, repos);
  assert.ok((await lane.tool('open_chat', { text: 'hello', folder: path.join(repos, 'one') })).chat, 'under a parent');
  assert.equal((await lane.tool('open_chat', { text: 'hello', folder: dir(made, 'other') })).error, 'front-stopped');
});

test('who may add one: each caller that may give a chat\'s folder, no other; a worker on a linked machine still asks', { skip: process.platform === 'win32' && 'no browser for the passkeys', timeout: 300000 }, async (t) => {
  const [a, b] = await Promise.all([startPeer(t, 'alpha', null, { agents: true }), startPeer(t, 'bravo', null, { agents: true })]);
  assert.equal((await linkPeers(a, b)).status, 200);
  const browser = await chromium.launch(); t.after(() => browser.close());
  const phone = await enrollDevice(a, await passkeyDevice(browser, a, 'phone'));
  await a.desk('/machines/links/sync', 'POST');
  const { repos } = places(b), idB = (await b.desk('/machine')).body.id;
  const pass = await a.remote('/machines/pass-for', { method: 'POST', session: phone, body: { machineId: idB } });
  const linked = remoteSession(await b.remote('/auth/pass', { method: 'POST', headers: { origin: a.origin }, body: { pass: pass.body.pass } }));
  const own = await enrollDevice(b, await passkeyDevice(browser, b, 'phone of b'));
  const db = new DatabaseSync(ledgerPath(a), { readOnly: true });
  const { token } = db.prepare("SELECT outbound_token AS token FROM machine_links WHERE state = 'active'").get(); db.close();
  const chat = (await b.desk('/chat', 'POST', { provider: 'claude' })).body.conversation;
  const op = () => ({ 'x-p9-op': randomUUID() });
  const callers = {
    'this machine\'s window': [200, (route, body) => b.desk(route, 'POST', body)],
    'a signed-in phone': [200, (route, body) => b.remote(route, { method: 'POST', session: own, headers: op(), body })],
    'a window signed in through a linked machine': [200, (route, body) => b.remote(route, { method: 'POST', session: linked, headers: { origin: a.origin, ...op() }, body })],
    'the linked machine itself': [401, (route, body) => b.remote(route, { method: 'POST', omitOrigin: true, headers: { authorization: 'Bearer ' + token, ...op() }, body })],
    'nobody signed in': [401, (route, body) => b.remote(route, { method: 'POST', headers: op(), body })],
  };
  for (const [who, [status, send]] of Object.entries(callers)) {
    const folder = await send('/chat-folder', { chat, path: repos, use: 'work', check: true }), parent = await send('/worker-parents', { path: repos, check: true });
    assert.equal(folder.status === 200, status === 200, who + ', a chat\'s folder: ' + folder.text);
    assert.equal(parent.status, folder.status, who + ': ' + parent.text);
    if (status !== 200) { assert.notEqual((await send('/worker-parents', { remove: repos })).status, 200, who); continue; }
    assert.equal((await send('/worker-parents', { path: repos, token: parent.body.token })).status, 200, who);
    assert.equal((await b.desk('/worker-parents')).body.parents.length, 1, who);
    assert.deepEqual((await send('/worker-parents', { remove: repos })).body.parents, [], who);
  }
  // Allowed on both machines, and still a card: this machine cannot check the other one's folder.
  for (const peer of [a, b]) await allow(peer, repos);
  const p = await agent(t, a, { front: true, mode: 'Auto' });
  const far = await opens(a, p, { machine: idB, folder: dir(repos, 'one') });
  assert.ok(far.asked?.includes('on the linked machine'), JSON.stringify(far));
  assert.equal((await rows(b)).length, 1);
});
