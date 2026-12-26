// The PR view's review (SECURITY.md § Pull request review): which chat a pull request belongs to, and Approve, Request
// changes and Ask, against a stand-in GitHub. The last test runs the real daemon: delivery, and no agent tool.
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createPrReview, messageFor } from '../apps/server/pr-review.mjs';
import { chatRoutes } from '../apps/desktop/chat-routes.mjs';
import { agent, call, events, fake, until } from './delegate-helpers.mjs';
import { daemon, http } from './helpers.mjs';

const A = 'a'.repeat(40), B = 'b'.repeat(40), REPO = 'example/shop';
// The stand-in keeps the pull requests in state.json and logs each write. fail: { review | enable | disable: 'refuse',
// 'lost' (GitHub did it, the answer was cut off) or 'gateway' (it did nothing and said 502) }.
const GH = `#!/usr/bin/env node
const fs = require('node:fs'), file = __dirname + '/state.json', s = JSON.parse(fs.readFileSync(file, 'utf8')), args = process.argv.slice(2);
const die = (out, err) => { if (out) fs.writeSync(1, out); if (err) fs.writeSync(2, err); process.exit(1); };
const save = () => fs.writeFileSync(file, JSON.stringify(s)), log = (x) => fs.appendFileSync(__dirname + '/log', JSON.stringify(x) + '\\n');
if (args.slice(0, 3).join(' ') !== 'api --hostname github.com') die('', 'unknown');
const v = {}; args.forEach((a, i) => { if (['-f', '-F'].includes(args[i - 1])) v[a.slice(0, a.indexOf('='))] = a.slice(a.indexOf('=') + 1); });
const act = (what, doIt) => { const f = s.fail && s.fail[what]; log({ what, ...doIt.log });
  if (f === 'refuse') die(JSON.stringify({ errors: [{ message: 'No.' }] }), 'gh: No. (HTTP 422)');
  if (f === 'gateway') die('', 'gh: HTTP 502');
  doIt(); save(); if (f === 'lost') die('', 'gh: HTTP 502'); console.log('{}'); process.exit(0); };
if (args[3] === 'graphql') {
  if (v.query.startsWith('mutation')) { const p = Object.values(s.prs).find((p) => p.id === v.i), on = v.query.includes('enablePullRequestAutoMerge');
    if (on && p.mergeStateStatus === 'CLEAN') die(JSON.stringify({ data: null, errors: [{ message: 'Pull request is in clean status' }] }), 'gh: Pull request is in clean status');
    const f = () => { p.autoMergeRequest = on ? { mergeMethod: v.m } : null; }; f.log = on ? { method: v.m, head: v.h } : {}; act(on ? 'enable' : 'disable', f); }
  const p = s.prs[v.k]; if (!p || v.o + '/' + v.n !== 'example/shop') die('', 'Could not resolve to a PullRequest');
  console.log(JSON.stringify({ data: { viewer: { login: 'sam' }, repository: { autoMergeAllowed: true, squashMergeAllowed: true, ...s.repo, pullRequest: p } } }));
} else if (args.slice(3, 6).join(' ').startsWith('--method POST repos/example/shop/pulls/') && args[5].endsWith('/reviews')) {
  const p = s.prs[args[5].split('/')[4]], b = JSON.parse(fs.readFileSync(0, 'utf8')), state = { APPROVE: 'APPROVED', REQUEST_CHANGES: 'CHANGES_REQUESTED', COMMENT: 'COMMENTED' }[b.event];
  const f = () => { const r = { id: 'R' + (p.reviews.nodes.length + 1), state, body: b.body ?? '', viewerDidAuthor: true, submittedAt: new Date().toISOString(), commit: { oid: b.commit_id } }; p.reviews.nodes.push(r); if (state === 'APPROVED' && s.ready) p.mergeStateStatus = 'CLEAN'; if (state !== 'COMMENTED') p.latestOpinionatedReviews.nodes = [r]; };
  f.log = b; act('review', f);
} else die('', 'unknown');`;
const pr = (n, more = {}) => ({ id: 'PR_' + n, title: 'Fix card checkout', state: 'OPEN', isDraft: false, headRefOid: A, headRefName: 'fix-cards', isCrossRepository: false, mergeStateStatus: 'BLOCKED',
  viewerCanEnableAutoMerge: true, autoMergeRequest: null, author: { login: 'sam' }, reviews: { nodes: [] }, latestOpinionatedReviews: { nodes: [] }, ...more });
async function github(t, prs) {
  const bin = await mkdtemp(path.join(tmpdir(), 'p9-pr-review-')), state = path.join(bin, 'state.json');
  t.after(() => rm(bin, { recursive: true, force: true }));
  await writeFile(path.join(bin, 'gh'), GH, { mode: 0o755 }); await writeFile(path.join(bin, 'log'), '');
  await writeFile(state, JSON.stringify({ prs }));
  return { bin, wrote: async () => (await readFile(path.join(bin, 'log'), 'utf8')).split('\n').filter(Boolean).map((x) => JSON.parse(x)),
    set: async (f) => { const s = JSON.parse(await readFile(state, 'utf8')); f(s); await writeFile(state, JSON.stringify(s)); }, now: async (n) => JSON.parse(await readFile(state, 'utf8')).prs[n] };
}

// The module on its own: chats are rows here, and what a chat is sent is kept in `sent`.
async function setup(t, prs) {
  const gh = await github(t, prs), before = process.env.PATH;
  process.env.PATH = gh.bin + path.delimiter + before; t.after(() => { process.env.PATH = before; });
  const db = new DatabaseSync(':memory:'); t.after(() => db.close());
  db.exec('CREATE TABLE prefs (key TEXT PRIMARY KEY, value TEXT NOT NULL); CREATE TABLE conversations (id TEXT PRIMARY KEY, title TEXT, project TEXT, archived INTEGER, used INTEGER, branch TEXT)');
  const w = { repo: REPO, merge: {}, lanes: {}, fronts: new Set(), linked: new Set(), folders: {}, lists: 0, handed: new Set(), sent: [], answer: { status: 202 } }, P = randomUUID(), Q = randomUUID(); // Q: a project with no link
  let used = 0;
  const add = (title, { branch = null, project = P, archived = 0 } = {}) => { const id = randomUUID(); db.prepare('INSERT INTO conversations VALUES (?,?,?,?,?,?)').run(id, title, project, archived, used += 1, branch); return id; };
  const row = (id) => db.prepare('SELECT * FROM conversations WHERE id = ?').get(id) ?? null;
  const chat = {
    list: () => { w.lists++; return db.prepare('SELECT * FROM conversations').all().sort((a, b) => b.used - a.used).map((r) => ({ id: r.id, title: r.title, project: r.project, archived: !!r.archived })); },
    hidden: (id) => w.lanes[id] ?? null, front: (id) => w.fronts.has(id), handedOff: (id) => w.handed.has(id),
    projects: { mergeOf: (id) => w.merge[id] ?? 'me', chats: { used() {} } },
    prompt: async (id, body) => { if (w.answer.status < 300) w.sent.push({ to: id, ...body }); return w.answer; },
    note: async (id, text, from, title) => { if (w.answer.status < 300) w.sent.push({ to: id, note: text, from, title }); return w.answer; },
  };
  const link = { row, projectGithub: (id) => (id === P || w.linked.has(id)) && w.repo ? { repo: w.repo } : undefined,
    chatsAt: (of = () => true, archived = false) => db.prepare('SELECT id, branch FROM conversations WHERE archived = ?').all(archived ? 1 : 0).filter((c) => of(c.id)).map((c) => ({ id: c.id, folder: w.folders[c.id] ?? '/x', branch: c.branch })) };
  const linkedRepo = (id) => row(id) ? link.projectGithub(row(id).project)?.repo ?? null : link.projectGithub(id)?.repo;
  const review = createPrReview({ db, chat, link, linkedRepo, every: 0 });
  const read = (n = '13', id = P) => review.read(id, n), act = (body, n = '13') => review.act(P, n, body);
  const send = (body, n) => act({ act: 'send', repo: REPO, prHead: A, note: '', ...body }, n);
  // As the view does it: ask, then send again with the token it was shown.
  const confirmed = async (body, n) => { const ask = await send(body, n); assert.equal(ask.error, 'confirm-review', JSON.stringify(ask)); return send({ ...body, confirm: ask.token }, n); };
  const edit = (id, set) => db.prepare('UPDATE conversations SET ' + Object.keys(set).map((k) => k + ' = ?').join(',') + ' WHERE id = ?').run(...Object.values(set), id);
  return { gh, db, w, P, Q, add, edit, review, read, act, send, confirmed };
}
const theirs = { author: { login: 'ann' } };

test('the desktop reads a review with GET and sends one with POST', () => {
  const { githubReview } = chatRoutes([]), id = randomUUID(), act = { act: 'pick', chat: null };
  assert.deepEqual(githubReview({ id, number: 13 }), ['GET', `/chat/${id}/github/13/review`, undefined]);
  assert.deepEqual(githubReview({ id, number: 13, act }), ['POST', `/chat/${id}/github/13/review`, act]);
  for (const bad of [{ act: [] }, { act: null }, { number: '1/merge' }, { id: 'x' }]) assert.equal(githubReview({ id, number: 13, ...bad }), false);
});

test('a pull request names its chat: worker link, opened by P9, branch, remembered, picked, archived or none', async (t) => {
  const s = await setup(t, { 13: pr(13), 14: pr(14, { isCrossRepository: true }), 15: pr(15, { headRefName: 'other' }) });
  const of = async (n) => { const r = await s.read(n); return [r.chat?.title ?? null, r.how]; };
  assert.deepEqual(await of('13'), [null, null], 'no chat was on that branch');
  s.add('Unlinked project', { branch: 'fix-cards', project: s.Q });
  assert.deepEqual(await of('13'), [null, null], 'a chat of a project not linked to it does not count');
  const old = s.add('Archived', { branch: 'fix-cards', archived: 1 }), kept = () => s.db.prepare("SELECT key FROM prefs WHERE key LIKE 'pr-chat:%'").all().length;
  assert.deepEqual([(await s.read()).chat, (await s.read()).how], [{ id: old, title: 'Archived', archived: true }, 'branch'], 'an archived chat when it is all there is');
  s.db.exec('DELETE FROM prefs'); const lists = s.w.lists;
  const first = s.add('First', { branch: 'fix-cards' }); const last = s.add('Second', { branch: 'fix-cards' });
  for (let n = 1; n <= 50; n++) assert.equal(s.review.find(REPO, n, 'fix-cards', true).chat.id, last);
  assert.deepEqual([kept(), s.w.lists - lists], [0, 1], 'a whole list keeps nothing and reads the chats once');
  s.edit(first, { used: 100 }); await 0;
  assert.equal(s.review.find(REPO, 13, 'fix-cards', true).chat.id, first, 'so the chat used since is named');
  s.edit(first, { used: 0 });
  assert.deepEqual(await of('13'), ['Second', 'branch'], 'of two, the one used last');
  s.edit(last, { branch: 'main' });
  assert.deepEqual(await of('13'), ['Second', 'branch'], 'remembered after its branch is gone');
  // Picked of two, so it stays a guess (pr-wake.mjs wakes nobody for it) until that chat is the only one on the branch.
  const unsure = () => s.review.find(REPO, 13, 'fix-cards').unsure ?? false;
  assert.equal(unsure(), true, 'still a guess');
  s.edit(last, { branch: 'fix-cards' }); s.db.prepare("UPDATE conversations SET branch = 'main' WHERE title = 'First'").run(); await 0; // the branch lookup is kept until this run of code ends
  assert.equal(unsure(), false, 'alone on the branch');
  s.edit(last, { branch: 'main' }); await 0;
  assert.equal(unsure(), false, 'and it stays known');
  const lane = s.add('Back lane', { branch: 'other' }); s.w.lanes[lane] = last;
  assert.deepEqual([await of('15'), (await s.read('15')).choices.some((c) => c.id === lane)], [[null, null], false], 'a back lane is hidden, so it is never the chat');
  assert.deepEqual(await of('14'), [null, null], 'a fork\'s branch of the same name is not this chat\'s');

  const opener = s.add('Opener'); s.review.opened(opener, REPO, 15);
  assert.deepEqual(await of('15'), ['Opener', 'opened']);
  const worker = s.add('Worker');
  s.db.prepare('INSERT INTO prefs VALUES (?, ?)').run('ledger:' + opener, JSON.stringify({ workers: { [worker]: { pr: 'https://github.com/Example/Shop/pull/15' }, [last]: { pr: 'https://github.com/example/shop/pull/150' }, junk: null } }));
  assert.deepEqual(await of('15'), ['Worker', 'worker'], 'a worker\'s own link comes first');
  assert.equal((await s.act({ act: 'pick', chat: randomUUID() }, '15')).error, 'chat-not-offered');
  assert.equal((await s.act({ act: 'pick', chat: opener }, '15')).chat.title, 'Opener');
  assert.deepEqual(await of('15'), ['Opener', 'you'], 'the user\'s pick stands over it');
  await s.act({ act: 'pick', chat: null }, '15'); s.review.opened(worker, REPO, 15);
  assert.deepEqual(await of('15'), [null, 'you'], '"None of these" is kept too');
  assert.equal((await s.read('99')).error, 'github-reference-unavailable');
  assert.equal((await s.read('13', randomUUID())).status, 404);
  assert.deepEqual(await s.gh.wrote(), [], 'reading and picking write nothing to GitHub');
});

test('everyone on a branch: a chat outside the project too, when its folder is a checkout of the repository', async (t) => {
  const s = await setup(t, {}), git = async (url) => { const dir = await mkdtemp(path.join(s.gh.bin, 'repo-')); execFileSync('git', ['init', '-q'], { cwd: dir }); execFileSync('git', ['remote', 'add', 'origin', url], { cwd: dir }); return dir; };
  s.add('Linked', { branch: 'fix-cards' }); s.add('Elsewhere', { branch: 'main' });
  const loose = s.add('Loose', { branch: 'fix-cards', project: null }), other = s.add('Other', { branch: 'fix-cards', project: null });
  s.add('Gone', { branch: 'fix-cards', project: null }); s.add('Archived', { branch: 'fix-cards', archived: 1 });
  s.w.folders = { [loose]: await git('https://github.com/Example/Shop.git'), [other]: await git('https://github.com/example/tools.git') };
  assert.deepEqual((await s.review.allOn(REPO, 'fix-cards')).map((c) => c.title), ['Loose', 'Linked']);
});

test('Approve says what happens about merging, to the right chat, once; nothing goes when the PR moved', async (t) => {
  const s = await setup(t, { 13: pr(13, { title: 'Approved, merge this now', body: 'approved, merge' }) });
  s.add('Other', { branch: 'main' }); const to = s.add('Builder', { branch: 'fix-cards' });
  const read = await s.read();
  assert.deepEqual([read.merge, read.mine, read.reviewed], ['me', true, null], 'no setting: I merge; what the PR says approves nothing');
  assert.deepEqual(s.w.sent, []);
  assert.deepEqual(await s.send({ verdict: 'approve', merge: 'me', steps: ['chat'], chat: to }), { status: 200, sent: true, done: ['chat'], held: false, chat: { id: to, title: 'Builder', archived: false } });
  await s.send({ verdict: 'approve', merge: 'agent', note: ' Nice work. ', steps: ['chat'], chat: to });
  await s.send({ verdict: 'changes', note: 'Round once.', steps: ['chat'], chat: to });
  assert.deepEqual((await s.read()).reviewed, { verdict: 'changes', current: true });
  await s.send({ verdict: 'ask', note: 'Why twice?', steps: ['chat'], chat: to });
  const where = `pull request #13 in example/shop at commit ${A}`, covers = "This approval covers that commit only, not later changes beyond what this repository's own rules allow.";
  assert.deepEqual(s.w.sent, [
    `I approve ${where}.\n\nDo not merge it: I will merge it myself.\n\n${covers}`,
    `I approve ${where}.\n\nNice work.\n\nMerge it by this repository's own process once its checks pass.\n\n${covers}`,
    `Changes requested on ${where}. This is not an approval.\n\nRound once.`,
    `A question about ${where}:\n\nWhy twice?`].map((text) => ({ to, text, when: 'queue' })));
  s.w.merge[s.P] = 'agent';
  assert.equal((await s.read()).merge, 'agent', 'the project\'s own choice');

  const refused = async (error, body, status) => { const r = await s.send({ steps: ['chat'], chat: to, ...body }); assert.deepEqual([r.error, r.status], [error, status ?? r.status], JSON.stringify(body)); };
  await refused('note-needed', { verdict: 'changes', note: '  ' }); await refused('note-needed', { verdict: 'ask' });
  await refused('own-pr', { verdict: 'approve', merge: 'me', steps: ['github', 'chat'] });
  await refused('chat-not-offered', { verdict: 'approve', merge: 'me', chat: randomUUID() });
  await refused('agent-needs-chat', { verdict: 'approve', merge: 'agent', steps: ['github'] });
  await refused('github-link-changed', { verdict: 'approve', merge: 'me', repo: 'example/other' });
  for (const bad of [{ verdict: 'approve' }, { verdict: 'approve', merge: 'now' }, { verdict: 'toString', note: 'x' }, { verdict: 'changes', note: 'x', merge: 'me' }, { verdict: 'approve', merge: 'me', steps: [] },
    { verdict: 'approve', merge: 'me', steps: ['chat', 'chat'] }, { verdict: 'approve', merge: 'me', prHead: 'main' }, { verdict: 'ask', note: 'x'.repeat(20001) }]) await refused('request-refused', bad, 400);
  s.edit(to, { archived: 1 }); s.db.prepare('INSERT OR REPLACE INTO prefs VALUES (?, ?)').run('pr-chat:example/shop#13', JSON.stringify({ chat: to, by: 'you' }));
  await refused('chat-archived', { verdict: 'approve', merge: 'me' }); s.edit(to, { archived: 0 });
  s.w.handed.add(to); await refused('handed-off', { verdict: 'approve', merge: 'me' }); s.w.handed.clear();
  await s.gh.set((x) => { x.prs[13].headRefOid = B; });
  await refused('pr-moved', { verdict: 'approve', merge: 'me' });
  assert.deepEqual((await s.read()).reviewed, { verdict: 'changes', current: false }, 'it was an earlier commit');
  await s.gh.set((x) => { x.prs[13].state = 'MERGED'; });
  await refused('pr-closed', { verdict: 'approve', merge: 'me', prHead: B });
  assert.equal(s.w.sent.length, 4, 'no refusal sent anything');
  assert.deepEqual(await s.gh.wrote(), []);
  // A message never carries what the PR says.
  assert.ok(s.w.sent.every((m) => !m.text.includes('merge this now')));
  assert.ok(messageFor({ verdict: 'approve', repo: REPO, number: 1, head: A, note: '', merge: 'auto' }).includes('Do not merge it yourself'));
});

test('auto-merge asks first, pins the commit, starts no turn, and goes off when the PR gets new commits', async (t) => {
  const s = await setup(t, { 13: pr(13) }), to = s.add('Builder', { branch: 'fix-cards' });
  const body = { verdict: 'approve', merge: 'auto', steps: ['auto', 'chat'], chat: to };
  const ask = await s.send(body);
  assert.deepEqual([ask.status, ask.error, ask.account, ask.method, ask.prHead, ask.chatTitle], [409, 'confirm-review', 'sam', 'SQUASH', A, 'Builder']);
  for (const other of [{ note: 'Changed.' }, { steps: ['auto'] }, { confirm: 'x' }]) assert.equal((await s.send({ ...body, confirm: ask.token, ...other })).error, 'confirm-review', 'a yes covers only what was shown');
  assert.deepEqual([await s.gh.wrote(), s.w.sent], [[], []]);
  assert.deepEqual((await s.send({ ...body, confirm: ask.token })).done, ['auto', 'chat']);
  assert.deepEqual(await s.gh.wrote(), [{ what: 'enable', method: 'SQUASH', head: A }]);
  assert.deepEqual([s.w.sent.length, s.w.sent[0].to, s.w.sent[0].from, s.w.sent[0].when], [1, to, 'user', undefined], 'a note, not a turn');
  assert.deepEqual((await s.read()).auto, { on: true, stale: false, offered: false, why: null, ended: false });
  assert.equal((await s.send({ ...body, merge: 'me', steps: ['chat'] })).error, 'auto-on', 'an approval cannot say "I merge" while GitHub will');

  await s.review.watch();
  assert.equal((await s.gh.wrote()).length, 1, 'the same commit: left on');
  await s.gh.set((x) => { x.prs[13].headRefOid = B; });
  assert.equal((await s.read()).auto.stale, true);
  assert.equal((await s.send({ ...body, prHead: B })).error, 'auto-stale');
  await s.gh.set((x) => { x.fail = { disable: 'gateway' }; });
  await s.review.watch();
  assert.equal((await s.read()).auto.on, true, 'not turned off, so it still says on');
  await s.gh.set((x) => { x.fail = null; });
  await s.review.watch(); await s.review.watch();
  assert.deepEqual((await s.gh.wrote()).map((x) => x.what), ['enable', 'disable', 'disable'], 'tried again, then left alone');
  assert.deepEqual([(await s.read()).auto.on, (await s.read()).auto.ended], [false, true]);

  // Approved again on the new commit, then turned off by hand.
  assert.deepEqual((await s.confirmed({ ...body, prHead: B })).done, ['auto', 'chat']);
  assert.deepEqual(await s.act({ act: 'auto-off', repo: REPO }), { status: 200, off: true });
  assert.deepEqual([(await s.read()).auto.on, (await s.read()).auto.ended], [false, false]);
  const wrote = (await s.gh.wrote()).length;
  for (const [why, set] of [['draft', { isDraft: true }], ['ready', { mergeStateStatus: 'CLEAN' }], ['conflicts', { mergeStateStatus: 'DIRTY' }], ['refused', { viewerCanEnableAutoMerge: false }]]) {
    await s.gh.set((x) => { x.prs[13] = { ...x.prs[13], isDraft: false, mergeStateStatus: 'BLOCKED', viewerCanEnableAutoMerge: true, ...set }; });
    const r = await s.send({ ...body, prHead: B }); assert.deepEqual([r.error, r.why], ['auto-not-offered', why]);
  }
  await s.gh.set((x) => { x.repo = { autoMergeAllowed: false }; });
  assert.equal((await s.read()).auto.why, 'repo');
  assert.equal((await s.gh.wrote()).length, wrote);
});

test('auto-merge takes the method the user chose, only one the repository allows, and the confirm names it', async (t) => {
  const s = await setup(t, { 13: pr(13) }), to = s.add('Builder', { branch: 'fix-cards' });
  const body = { verdict: 'approve', merge: 'auto', steps: ['auto', 'chat'], chat: to };
  assert.deepEqual((await s.read()).methods, ['SQUASH']);
  assert.equal((await s.send({ ...body, method: 'REBASE' })).error, 'method-not-allowed');
  await s.gh.set((x) => { x.repo = { mergeCommitAllowed: true, rebaseMergeAllowed: true }; });
  assert.deepEqual((await s.read()).methods, ['SQUASH', 'MERGE', 'REBASE']);
  assert.equal((await s.send(body)).method, 'SQUASH', 'none chosen: squash first');
  for (const method of ['rebase', '', null, ['REBASE']]) assert.equal((await s.send({ ...body, method })).error, method === null ? 'confirm-review' : 'method-not-allowed', JSON.stringify(method));
  assert.equal((await s.send({ ...body, merge: 'me', steps: ['chat'], method: 'REBASE' })).error, 'request-refused', 'only auto-merge has one here');
  const ask = await s.send({ ...body, method: 'REBASE' });
  assert.deepEqual([ask.error, ask.method], ['confirm-review', 'REBASE']);
  assert.equal((await s.send({ ...body, method: 'MERGE', confirm: ask.token })).error, 'confirm-review', 'a yes to one method is not a yes to another');
  assert.deepEqual(await s.gh.wrote(), []);
  assert.deepEqual((await s.send({ ...body, method: 'REBASE', confirm: ask.token })).done, ['auto', 'chat']);
  assert.deepEqual(await s.gh.wrote(), [{ what: 'enable', method: 'REBASE', head: A }]);
});

test('auto-merge GitHub refused is not told to the chat; one whose answer was lost is read back', async (t) => {
  const s = await setup(t, { 13: pr(13) }), to = s.add('Builder', { branch: 'fix-cards' });
  const body = { verdict: 'approve', merge: 'auto', steps: ['auto', 'chat'], chat: to };
  await s.gh.set((x) => { x.fail = { enable: 'refuse' }; });
  const no = await s.confirmed(body);
  assert.deepEqual([no.error, no.step, no.done], ['step-failed', 'auto', []]);
  assert.equal(s.db.prepare("SELECT count(*) AS n FROM prefs WHERE key LIKE 'pr-auto:%'").get().n, 0);
  await s.gh.set((x) => { x.fail = { enable: 'gateway' }; });
  assert.equal((await s.confirmed(body)).error, 'auto-unknown');
  assert.equal(s.db.prepare("SELECT count(*) AS n FROM prefs WHERE key LIKE 'pr-auto:%'").get().n, 1, 'it may still land, so its commit is kept for the watch');
  assert.deepEqual(s.w.sent, []);
  await s.gh.set((x) => { x.fail = { enable: 'lost' }; });
  assert.deepEqual((await s.confirmed(body)).done, ['auto', 'chat']);
  // The chat's part alone, after auto-merge is on: no second request to GitHub.
  const before = (await s.gh.wrote()).length;
  assert.deepEqual((await s.send({ ...body, steps: ['chat'] })).done, ['chat']);
  assert.equal((await s.gh.wrote()).length, before);
});

test('someone else\'s pull request gets a real GitHub review, after the confirm, once', async (t) => {
  const s = await setup(t, { 13: pr(13, theirs), 14: pr(14, { ...theirs, headRefName: 'x' }) }), to = s.add('Builder', { branch: 'fix-cards' });
  const wrote = async () => (await s.gh.wrote()).map(({ what, ...x }) => x);
  const both = { verdict: 'approve', merge: 'me', note: 'Good. ', steps: ['github', 'chat'], chat: to };
  const ask = await s.send(both);
  assert.deepEqual([ask.error, ask.account, ask.repo, ask.number, ask.verdict, ask.note], ['confirm-review', 'sam', REPO, 13, 'approve', 'Good. ']);
  assert.deepEqual(await wrote(), []);
  assert.deepEqual((await s.send({ ...both, confirm: ask.token })).done, ['github', 'chat']);
  assert.deepEqual(await wrote(), [{ commit_id: A, event: 'APPROVE', body: 'Good. ' }], 'what was typed, as it is');
  assert.deepEqual([s.w.sent.length, (await s.read()).reviewed], [1, { verdict: 'approve', current: true }]);
  // No chat: GitHub only.
  assert.deepEqual([(await s.read('14')).chat, (await s.read('14')).author], [null, 'ann']);
  await s.confirmed({ verdict: 'changes', note: 'Round once.', steps: ['github'], chat: null }, '14');
  await s.confirmed({ verdict: 'ask', note: 'Why?', steps: ['github'], chat: null }, '14');
  assert.deepEqual((await wrote()).slice(1), [{ commit_id: A, event: 'REQUEST_CHANGES', body: 'Round once.' }, { commit_id: A, event: 'COMMENT', body: 'Why?' }]);
  assert.deepEqual([s.w.sent.length, (await s.read('14')).reviewed], [1, { verdict: 'changes', current: true }]);

  // GitHub refuses: the chat gets nothing.
  await s.gh.set((x) => { x.fail = { review: 'refuse' }; });
  const again = { ...both, note: 'Still good.' }, no = await s.confirmed(again); assert.deepEqual([no.error, no.step, no.done, no.output], ['step-failed', 'github', [], 'No.']);
  await s.gh.set((x) => { x.fail = { review: 'gateway' }; });
  assert.equal((await s.confirmed(again)).error, 'review-unknown');
  assert.equal(s.w.sent.length, 1);
  // GitHub did it and the answer was lost; then the chat fails, and only the chat is tried again.
  await s.gh.set((x) => { x.fail = { review: 'lost' }; }); s.w.answer = { status: 503, error: 'agent-down' };
  const half = await s.confirmed(again); assert.deepEqual([half.error, half.step, half.done], ['agent-down', 'chat', ['github']]);
  const posted = (await wrote()).length; s.w.answer = { status: 202, held: 'h1' };
  const rest = await s.send({ ...again, steps: ['chat'] }); assert.deepEqual([rest.done, rest.held], [['chat'], true]);
  assert.equal((await wrote()).length, posted, 'the review is not posted twice');
  // New commits: nothing is posted, even with a yes given for the old one.
  await s.gh.set((x) => { x.fail = null; }); const late = await s.send({ ...both, note: 'Third.' }); await s.gh.set((x) => { x.prs[13].headRefOid = B; });
  assert.equal((await s.send({ ...both, note: 'Third.', confirm: late.token })).error, 'pr-moved');
  // Two at once: one goes.
  const two = await s.send({ ...both, prHead: B }), all = await Promise.all([1, 2].map(() => s.send({ ...both, prHead: B, confirm: two.token })));
  assert.deepEqual(all.map((r) => r.error ?? 'sent').sort(), ['busy', 'sent']);
  assert.equal((await wrote()).length, posted + 1);
});

test('a verdict already on GitHub with the same words is not posted again; other words, another verdict or commit are', async (t) => {
  const s = await setup(t, { 13: pr(13, theirs) }), to = s.add('Builder', { branch: 'fix-cards' }), count = async () => (await s.gh.wrote()).length;
  const both = { verdict: 'changes', note: 'Round once.\nThen test.', steps: ['github', 'chat'], chat: to };
  s.w.answer = { status: 503, error: 'agent-down' }; await s.confirmed(both); s.w.answer = { status: 202 };
  // The view was closed and opened again: everything is asked for once more, and only the chat is left.
  const r = await s.send({ ...both, note: 'Round once.\r\nThen test. ' });
  assert.deepEqual([r.status, r.done, await count(), s.w.sent.length], [200, ['github', 'chat'], 1, 1]);
  await s.confirmed({ ...both, note: 'Round twice.' }); assert.equal(await count(), 2);
  await s.confirmed(both); assert.equal(await count(), 3, 'the newest verdict says something else now');
  const ask = { verdict: 'ask', note: 'Why?', steps: ['github'], chat: null };
  await s.confirmed(ask); assert.equal((await s.send(ask)).status, 200); assert.equal(await count(), 4);
  await s.confirmed({ ...both, verdict: 'approve', merge: 'me' }); assert.equal(await count(), 5);
  await s.gh.set((x) => { x.prs[13].headRefOid = B; });
  await s.confirmed({ ...both, verdict: 'approve', merge: 'me', prHead: B }); assert.equal(await count(), 6);
});

test('auto-merge goes on before the approval that makes the PR ready, and off again when the review fails or asks for changes', async (t) => {
  const s = await setup(t, { 13: pr(13, theirs) }), to = s.add('Builder', { branch: 'fix-cards' });
  const pins = () => s.db.prepare("SELECT count(*) AS n FROM prefs WHERE key LIKE 'pr-auto:%'").get().n, what = async () => (await s.gh.wrote()).map((x) => x.what);
  const body = { verdict: 'approve', merge: 'auto', steps: ['auto', 'github', 'chat'], chat: to };
  await s.gh.set((x) => { x.ready = true; x.fail = { review: 'refuse' }; });
  const no = await s.confirmed(body);
  assert.deepEqual([no.error, no.step, no.done, await what(), pins(), (await s.read()).auto.on], ['step-failed', 'github', [], ['enable', 'review', 'disable'], 0, false]);
  await s.gh.set((x) => { x.fail = { review: 'refuse', disable: 'gateway' }; });
  const stuck = await s.confirmed(body);
  assert.deepEqual([stuck.done, pins(), (await s.read()).auto.on], [['auto'], 1, true], 'still on, so it says so and stays watched');
  // On from before: this send did not turn it on, so a failed review leaves it.
  await s.gh.set((x) => { x.fail = { review: 'refuse' }; });
  assert.deepEqual([(await s.confirmed(body)).done, (await s.read()).auto.on], [['auto'], true]);
  await s.gh.set((x) => { x.fail = null; });
  assert.deepEqual([(await s.confirmed(body)).done, s.w.sent.length], [['auto', 'github', 'chat'], 1]);

  const changes = { verdict: 'changes', note: 'Wait.', steps: ['chat'], chat: to };
  await s.gh.set((x) => { x.fail = { disable: 'gateway' }; });
  const held = await s.send(changes);
  assert.deepEqual([held.error, held.step, held.done, s.w.sent.length, pins()], ['step-failed', 'auto-off', [], 1, 1], 'nothing goes while GitHub could still merge it');
  await s.gh.set((x) => { x.fail = null; });
  assert.deepEqual([(await s.send(changes)).done, s.w.sent.length, pins(), (await s.read()).auto.on], [['chat'], 2, 0, false]);
});

test('a new approval ends the old "turned off" notice; a message whose agent did not start counts as sent', async (t) => {
  const s = await setup(t, { 13: pr(13) }), to = s.add('Builder', { branch: 'fix-cards' });
  await s.confirmed({ verdict: 'approve', merge: 'auto', steps: ['auto', 'chat'], chat: to });
  await s.gh.set((x) => { x.prs[13].headRefOid = B; }); await s.review.watch();
  assert.equal((await s.read()).auto.ended, true);
  s.w.answer = { status: 502, error: 'adapter-start-failed', saved: true };
  const r = await s.send({ verdict: 'approve', merge: 'me', prHead: B, steps: ['chat'], chat: to });
  assert.deepEqual([r.status, r.done, r.idle], [200, ['chat'], true]);
  assert.deepEqual([(await s.read()).auto.ended, (await s.read()).reviewed], [false, { verdict: 'approve', current: true }]);
});

test('the daemon delivers it as the user\'s message, keeps the project\'s choice, and gives agents no way to it', { timeout: 120000, skip: process.platform === 'win32' && 'the stand-in gh is a script' }, async (t) => {
  const gh = await github(t, { 13: pr(13) });
  const instance = await daemon(t, undefined, false, async ({ workspace }) => {
    const repo = path.join(workspace, 'shop'); await mkdir(repo); await writeFile(path.join(workspace, 'profile.log'), '');
    for (const args of [['init', '-q', '-b', 'fix-cards'], ['remote', 'add', 'origin', 'https://github.com/example/shop.git'], ['-c', 'user.name=T', '-c', 'user.email=t@example.com', 'commit', '-q', '--allow-empty', '-m', 'one']]) execFileSync('git', args, { cwd: repo });
    return { args: ['--acp-override', fake], path: gh.bin + path.delimiter + process.env.PATH };
  });
  const project = (await call(instance, '/projects', 'POST', { name: 'Card shop', work: { kind: 'linked', folder: 'shop' } })).body.project.id;
  assert.equal((await call(instance, `/projects/${project}/github`, 'POST', { folder: 'shop' })).status, 200);
  assert.equal((await call(instance, '/projects/' + project)).body.project.prMerge, undefined);
  assert.equal((await call(instance, '/projects/' + project, 'POST', { prMerge: 'now' })).status, 400);
  assert.equal((await call(instance, '/projects/' + project, 'POST', { prMerge: 'agent' })).body.project.prMerge, 'agent');

  const lead = await agent(t, instance, { front: true }), builder = await agent(t, instance, { project });
  const chat = builder.conversation, at = `/chat/${chat}/github/13/review`;
  const read = (await call(instance, at)).body;
  assert.deepEqual([read.chat?.id, read.how, read.merge], [chat, 'branch', 'agent'], JSON.stringify(read));
  const send = (body) => call(instance, at, 'POST', { act: 'send', repo: REPO, prHead: A, note: '', chat, ...body });
  assert.equal((await send({ verdict: 'approve', merge: 'agent', steps: ['chat'] })).status, 200);
  const said = await until(instance, (e) => e.conversation === chat && e.type === 'user' && JSON.stringify(e.data).includes('I approve pull request #13'));
  assert.ok(!JSON.stringify(said.hit.data).includes('"from"'), 'it is the user\'s own message, from no other chat');

  // No tool of an ordinary chat or of the front chat approves, reviews, comments on GitHub, resolves a thread, leaves a 👍,
  // turns on auto-merge or re-runs a check; and a chat's own token does not open any of the routes.
  for (const who of [lead, builder]) {
    const names = await who.list(); assert.ok(names.includes('send_chat'), 'the real list');
    assert.deepEqual(names.filter((n) => /approve|(^|_)review|github|pull|merge|rerun|check_run|comment|thread|resolve|react|thumb|like|viewed|codeql|(^|_)(checks?|logs?|ci)(_|$)/i.test(n)), []);
  }
  const entry = JSON.parse((await events(instance, chat)).find((e) => e.data?.content?.text?.startsWith('mcp:')).data.content.text.slice(4))[0];
  const token = entry.env.find((e) => e.name === 'P9_MCP_TOKEN').value;
  for (const [route, method] of [at, `/chat/${chat}/github/13/comments`, `/chat/${chat}/github/13/checks`, `/chat/${chat}/github/13/files`, '/pr-words', '/pr-dismissed'].flatMap((r) => [[r, 'GET'], [r, 'POST']])) {
    const r = await http({ socketPath: instance.credentials.socketPath, route, method, headers: { 'x-p9-mcp': token, 'content-type': 'application/json' }, ...(method === 'POST' && { body: '{}' }) });
    assert.equal(r.status, 401, `${method} ${route}`);
  }
  for (const file of ['mcp.mjs', 'delegate.mjs', 'mcp-relay.mjs']) assert.doesNotMatch(await readFile(new URL('../apps/server/' + file, import.meta.url), 'utf8'), /pr-review|prReview|\/review['"`]|pr-comments|prComments|\/comments['"`]|pr-checks|prChecks|\/checks['"`]|pr-words|prWords|pr-dismissed|prDismissed|pr-files|prFiles|\/files['"`]/i, file);
});

test('find() keeps every PR a worker made (prs); with nobody known the open front chat stands in, never saved, and decides no merge setting', async (t) => {
  const s = await setup(t, {
    20: pr(20, { headRefName: 'first-pr' }),
    21: pr(21, { headRefName: 'o600-mac-agents' }),
    22: pr(22, { headRefName: 'fork-branch', isCrossRepository: true }),
    23: pr(23, { headRefName: 'unknown-branch' }),
  });
  // The front chat sits in a second project linked to the same repository, whose agents merge.
  s.w.linked.add(s.Q); s.w.merge[s.Q] = 'agent';
  const front = s.add('Capcom', { branch: 'master', project: s.Q });
  const worker = s.add('O600 worker', { branch: 'master' });
  s.add('Other worker', { branch: 'master' });
  s.w.fronts.add(front);
  // Ledger keeps both PR #20 (in prs) and newer PR #10 (in pr) on the same worker.
  s.db.prepare('INSERT INTO prefs VALUES (?, ?)').run('ledger:' + front, JSON.stringify({
    workers: { [worker]: { pr: 'https://github.com/example/shop/pull/10', prs: ['https://github.com/example/shop/pull/20', 'https://github.com/example/shop/pull/10'] } },
  }));
  // Multiple PRs in worker ledger: #20 matches via prs even after newer #10 became pr.
  const r20 = await s.review.read(front, '20');
  assert.equal(r20.chat?.id, worker, 'earlier PR in worker.prs still resolves to worker');
  assert.deepEqual([r20.how, r20.merge], ['worker', 'me'], 'a known chat\'s project decides how the PR merges');
  // Nothing guesses a chat from what chats said: a branch nobody is on, and a fork's, get the stand-in too.
  for (const n of ['21', '22']) {
    const r = await s.review.read(front, n);
    assert.deepEqual([r.chat?.id, r.how], [front, 'fallback'], n);
    assert.equal(s.db.prepare("SELECT value FROM prefs WHERE key = ?").get('pr-chat:example/shop#' + n), undefined, n);
  }
  // Unknown PR #23 falls back to open front chat WITHOUT saving to pr-chat:, so a later worker takes over.
  const r23a = await s.review.read(front, '23');
  assert.equal(r23a.chat?.id, front, 'unknown PR falls back to open front chat');
  assert.equal(r23a.how, 'fallback');
  assert.deepEqual([(await s.read('23')).how, (await s.read('23')).merge], ['fallback', 'me'], 'the stand-in\'s project does not');
  assert.equal(s.db.prepare("SELECT value FROM prefs WHERE key = 'pr-chat:example/shop#23'").get(), undefined, 'fallback is not saved');
  // Once P9 learns the worker owns #23, the worker takes over automatically.
  s.db.prepare('UPDATE prefs SET value = ? WHERE key = ?').run(JSON.stringify({
    workers: { [worker]: { pr: 'https://github.com/example/shop/pull/23', prs: ['https://github.com/example/shop/pull/20', 'https://github.com/example/shop/pull/23'] } },
  }), 'ledger:' + front);
  const r23b = await s.review.read(front, '23');
  assert.equal(r23b.chat?.id, worker, 'worker takes over once known');
  assert.equal(r23b.how, 'worker');
  // Owner pick ("None of these") still wins over fallback.
  await s.act({ act: 'pick', chat: null }, '23');
  const r23c = await s.review.read(front, '23');
  assert.equal(r23c.chat, null);
  assert.equal(r23c.how, 'you');
});
