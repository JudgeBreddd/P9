// The Comments tab's read and its acts (SECURITY.md § Pull request comments) against a stand-in GitHub: a reply, a
// comment, Resolve and one 👍 reach the right thing once, and nothing that is not in this pull request.
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createPrComments } from '../apps/server/pr-comments.mjs';
import { chatRoutes } from '../apps/desktop/chat-routes.mjs';

const REPO = 'example/shop', skip = process.platform === 'win32' && 'the stand-in gh is a script';
// state.json: { login, fail, on: { 13: { kind, id, comments, reviews, threads } } }; each write is logged. fail: 'refuse',
// 'lost' (GitHub did it, the answer was cut off), 'gateway' (it did nothing and said 502), 'gone' (the same, and the
// next read fails too) or 'wrong' (its own error).
const GH = `#!/usr/bin/env node
const fs = require('node:fs'), file = __dirname + '/state.json', s = JSON.parse(fs.readFileSync(file, 'utf8')), args = process.argv.slice(2);
const die = (out, err) => { if (out) fs.writeSync(1, out); fs.writeSync(2, err); process.exit(1); };
if (args.join(' ') !== 'api --hostname github.com graphql --input -') die('', 'unknown ' + args.join(' '));
const { query, variables: v } = JSON.parse(fs.readFileSync(0, 'utf8')), answer = (data) => console.log(JSON.stringify({ data }));
const find = (id) => { for (const p of Object.values(s.on)) { const of = { id: p.id };
  for (const c of p.comments.nodes) if (c.id === id) return { kind: 'IssueComment', of, x: c };
  for (const c of p.reviews.nodes) if (c.id === id) return { kind: 'PullRequestReview', of, x: c };
  for (const t of p.reviewThreads.nodes) { if (t.id === id) return { kind: 'PullRequestReviewThread', of, x: t };
    for (const c of t.comments.nodes) if (c.id === id) return { kind: 'PullRequestReviewComment', of, x: c }; } } return null; };
if (query.startsWith('mutation')) {
  const what = /\\{(\\w+)\\(/.exec(query)[1], hit = find(v.i), whole = Object.values(s.on).find((p) => p.id === v.i);
  fs.appendFileSync(__dirname + '/log', JSON.stringify([what, v.i, ...(v.b === undefined ? [] : [v.b])]) + '\\n');
  if (s.fail === 'refuse') die(JSON.stringify({ data: null, errors: [{ message: 'Must have write access.' }] }), 'gh: Must have write access.');
  if (s.fail === 'wrong') die(JSON.stringify({ data: null, errors: [{ message: 'Something went wrong while executing your query.' }] }), 'gh: Something went wrong');
  if (s.fail === 'gateway' || s.fail === 'gone') { if (s.fail === 'gone') { s.login = ''; fs.writeFileSync(file, JSON.stringify(s)); } die('', 'gh: HTTP 502'); }
  const add = (list) => { list.nodes.push({ id: 'NEW_' + list.nodes.length, body: v.b, viewerDidAuthor: true, state: s.pending ? 'PENDING' : 'SUBMITTED', author: { login: s.login } }); list.totalCount += 1; };
  if (what === 'addPullRequestReviewThreadReply') add(hit.x.comments); if (what === 'addComment') add(whole.comments);
  if (what === 'resolveReviewThread') hit.x.isResolved = true; if (what === 'unresolveReviewThread') hit.x.isResolved = false;
  if (what === 'addReaction') { hit.x.reactions.viewerHasReacted = true; hit.x.reactions.totalCount += 1; } if (what === 'removeReaction') { hit.x.reactions.viewerHasReacted = false; hit.x.reactions.totalCount -= 1; }
  fs.writeFileSync(file, JSON.stringify(s)); if (s.fail === 'lost') die('', 'gh: HTTP 502');
  answer(what === 'addPullRequestReviewThreadReply' ? { [what]: { comment: { state: s.pending ? 'PENDING' : 'SUBMITTED' } } } : { [what]: {} });
} else {
  const on = v.o + '/' + v.n === 'example/shop' && s.on[v.k]; if (!on) die('', 'gh: Could not resolve to an issue or pull request with the number of ' + v.k + '.');
  const n = v.i && find(v.i);
  if (v.i && !n) die('', "gh: Could not resolve to a node with the global id of '" + v.i + "'");
  answer({ viewer: { login: s.login }, repository: { on: on.kind === 'Issue' ? { id: on.id, comments: on.comments } : on }, ...(v.i && { node: { ...n.x, kind: n.kind, of: n.of } }) });
}`;
const list = (...nodes) => ({ totalCount: nodes.length, nodes });
const said = (id, body, more = {}) => ({ id, body, author: { login: 'ann' }, authorAssociation: 'MEMBER', createdAt: '2026-12-01T10:00:00Z', viewerCanReact: true, reactions: { totalCount: 0, viewerHasReacted: false }, ...more });
const thread = (id, more = {}, ...comments) => ({ id, path: 'cart.mjs', line: 4, originalLine: 3, isResolved: false, isOutdated: false, viewerCanReply: true, viewerCanResolve: true, viewerCanUnresolve: false, comments: list(...comments), ...more });
const state = () => ({ login: 'sam', on: {
  13: { kind: 'PullRequest', id: 'PR_13', locked: false, comments: list(said('IC_1', 'Looks fine.')),
    reviews: list(said('PRR_1', '', { state: 'COMMENTED', submittedAt: '2026-12-01T09:00:00Z' }), said('PRR_2', 'Two things.', { state: 'CHANGES_REQUESTED', createdAt: undefined, submittedAt: '2026-12-01T09:30:00Z' })),
    reviewThreads: list(thread('PRRT_1', {}, said('PRRC_1', 'Round once.'), said('PRRC_2', 'Agreed.')), thread('PRRT_2', { isResolved: true, isOutdated: true, line: null, viewerCanUnresolve: true }, said('PRRC_3', 'Old name.'))) },
  14: { kind: 'PullRequest', id: 'PR_14', locked: false, comments: list(said('IC_9', 'Elsewhere.')), reviews: list(), reviewThreads: list(thread('PRRT_9', {}, said('PRRC_9', 'Elsewhere.'))) },
  20: { kind: 'Issue', id: 'I_20', comments: list(said('IC_20', 'Me too.')), reviews: list(), reviewThreads: list() } } });

async function setup(t) {
  const bin = await mkdtemp(path.join(tmpdir(), 'p9-pr-comments-')), file = path.join(bin, 'state.json'), before = process.env.PATH;
  t.after(() => { process.env.PATH = before; return rm(bin, { recursive: true, force: true }); });
  await writeFile(path.join(bin, 'gh'), GH, { mode: 0o755 }); await writeFile(path.join(bin, 'log'), ''); await writeFile(file, JSON.stringify(state()));
  process.env.PATH = bin + path.delimiter + before;
  const w = { repo: REPO }, talk = createPrComments({ linkedRepo: (id) => id === 'c' ? w.repo : id === 'none' ? null : undefined });
  return { w, read: (n = '13', id = 'c') => talk.read(id, n), act: (body, n = '13', id = 'c') => talk.act(id, n, { repo: REPO, account: 'sam', ...body }),
    wrote: async () => (await readFile(path.join(bin, 'log'), 'utf8')).split('\n').filter(Boolean).map((x) => JSON.parse(x)),
    set: async (f) => { const s = JSON.parse(await readFile(file, 'utf8')); f(s); await writeFile(file, JSON.stringify(s)); } };
}

test('the desktop reads the comments with GET and acts with POST', () => {
  const { githubComments } = chatRoutes([]), id = randomUUID(), act = { act: 'comment', text: 'Hi' };
  assert.deepEqual(githubComments({ id, number: 13 }), ['GET', `/chat/${id}/github/13/comments`, undefined]);
  assert.deepEqual(githubComments({ id, number: 13, act }), ['POST', `/chat/${id}/github/13/comments`, act]);
  for (const bad of [{ act: [] }, { act: null }, { number: '1/x' }, { id: 'x' }, { extra: 1 }]) assert.equal(githubComments({ id, number: 13, ...bad }), false);
});

test('the read groups a thread\'s replies, says what is missing, and an issue has no threads', { skip }, async (t) => {
  const s = await setup(t), r = await s.read();
  assert.deepEqual([r.status, r.repo, r.account, r.comments.map((c) => c.body), r.reviews.map((c) => [c.body, c.state, c.at])], [200, REPO, 'sam', ['Looks fine.'], [['Two things.', 'CHANGES_REQUESTED', '2026-12-01T09:30:00Z']]]);
  assert.deepEqual(r.threads.map((x) => [x.id, x.path, x.line, x.resolved, x.outdated, x.canResolve, x.comments.map((c) => c.body)]),
    [['PRRT_1', 'cart.mjs', 4, false, false, true, ['Round once.', 'Agreed.']], ['PRRT_2', 'cart.mjs', 3, true, true, true, ['Old name.']]]);
  assert.deepEqual([r.missing, r.comments[0].up], [{ comments: 0, reviews: 0, threads: 0 }, { count: 0, mine: false }]);
  await s.set((x) => { const p = x.on[13]; p.reviewThreads.totalCount = 120; p.comments.totalCount = 5; p.reviewThreads.nodes[0].comments.totalCount = 60; p.comments.nodes[0].viewerCanReact = false; });
  const more = await s.read();
  assert.deepEqual([more.missing, more.threads[0].missing, more.comments[0].up], [{ comments: 4, reviews: 0, threads: 118 }, 58, null]);
  const issue = await s.read('20');
  assert.deepEqual([issue.status, issue.comments.length, issue.reviews, issue.threads, issue.missing], [200, 1, [], [], { comments: 0, reviews: 0, threads: 0 }]);
  assert.deepEqual([(await s.read('99')).error, (await s.read('0')).error, (await s.read('13', 'none')).error, (await s.read('13', 'x')).status], ['github-reference-unavailable', 'bad-pr', 'github-not-linked', 404]);
});

test('reply, comment, resolve, unresolve and 👍 each reach the right thing, once', { skip }, async (t) => {
  const s = await setup(t), ok = async (...a) => assert.deepEqual(await s.act(...a), { status: 200, ok: true });
  await ok({ act: 'reply', thread: 'PRRT_1', text: ' Done in 3.\n' });
  await ok({ act: 'comment', text: '<b>Thanks</b>' }); await ok({ act: 'comment', text: 'Same here.' }, '20');
  await ok({ act: 'resolve', thread: 'PRRT_1', on: true }); await ok({ act: 'resolve', thread: 'PRRT_1', on: true });
  await ok({ act: 'resolve', thread: 'PRRT_1', on: false });
  for (const comment of ['IC_1', 'PRRC_1', 'PRR_2']) { await ok({ act: 'like', comment, on: true }); await ok({ act: 'like', comment, on: true }); }
  await ok({ act: 'like', comment: 'IC_1', on: false }); await ok({ act: 'like', comment: 'IC_20', on: true }, '20');
  assert.deepEqual(await s.wrote(), [['addPullRequestReviewThreadReply', 'PRRT_1', ' Done in 3.\n'], ['addComment', 'PR_13', '<b>Thanks</b>'], ['addComment', 'I_20', 'Same here.'],
    ['resolveReviewThread', 'PRRT_1'], ['unresolveReviewThread', 'PRRT_1'], ['addReaction', 'IC_1'], ['addReaction', 'PRRC_1'], ['addReaction', 'PRR_2'], ['removeReaction', 'IC_1'], ['addReaction', 'IC_20']]);
  const two = await Promise.all([s.act({ act: 'comment', text: 'Twice?' }), s.act({ act: 'comment', text: 'Twice?' })]);
  assert.deepEqual([two.map((r) => r.error ?? 'ok').sort(), (await s.wrote()).filter((x) => x[2] === 'Twice?').length], [['busy', 'ok'], 1]);
  await s.set((x) => { x.pending = true; });
  assert.deepEqual(await s.act({ act: 'reply', thread: 'PRRT_1', text: 'In a review.' }), { status: 200, ok: true, pending: true });
});

test('nothing is written for another pull request\'s ID, another account or repository, or a bad request', { skip }, async (t) => {
  const s = await setup(t), no = async (body, error, ...a) => assert.equal((await s.act(body, ...a)).error, error, JSON.stringify(body));
  await no({ act: 'reply', thread: 'PRRT_9', text: 'Hi' }, 'not-in-this-one'); await no({ act: 'resolve', thread: 'PRRT_9', on: true }, 'not-in-this-one');
  await no({ act: 'like', comment: 'IC_9', on: true }, 'not-in-this-one'); await no({ act: 'like', comment: 'PRRC_9', on: true }, 'not-in-this-one');
  await no({ act: 'like', comment: 'PRRT_1', on: true }, 'not-in-this-one'); await no({ act: 'reply', thread: 'PRRC_1', text: 'Hi' }, 'not-in-this-one');
  await no({ act: 'like', comment: 'IC_1', on: true }, 'not-in-this-one', '20');
  await no({ act: 'comment', text: 'Hi', account: 'ann' }, 'account-changed'); await no({ act: 'comment', text: 'Hi', repo: 'example/other' }, 'github-link-changed');
  await no({ act: 'comment', text: ' \n' }, 'text-needed');
  for (const bad of [{ act: 'approve' }, { act: 'comment' }, { act: 'comment', text: 'x'.repeat(65537) }, { act: 'reply', text: 'Hi' }, { act: 'reply', thread: 'a b', text: 'Hi' }, { act: 'resolve', thread: 'PRRT_1' }, { act: 'like', comment: 'IC_1', on: 'yes' }, { act: 'comment', text: 'Hi', account: undefined }]) await no(bad, 'request-refused');
  s.w.repo = 'example/moved'; await no({ act: 'comment', text: 'Hi' }, 'github-link-changed');
  assert.deepEqual(await s.wrote(), []);
});

test('a refusal says why; an unclear answer is read again, and never reported as posted unless it was', { skip }, async (t) => {
  const s = await setup(t), fail = (f) => s.set((x) => { x.fail = f; }), reply = { act: 'reply', thread: 'PRRT_1', text: 'Agreed.' }, like = { act: 'like', comment: 'IC_1', on: true };
  await fail('refuse');
  assert.deepEqual(await s.act({ act: 'resolve', thread: 'PRRT_1', on: true }), { status: 409, error: 'github-refused', output: 'Must have write access.' });
  await fail('lost');
  assert.deepEqual([(await s.act(reply)).ok, (await s.act({ act: 'comment', text: 'Hi' })).ok, (await s.act(like)).ok], [true, true, true]);
  // The same words are there already, so only a new comment of his counts.
  for (const f of ['gateway', 'wrong']) { await fail(f); assert.deepEqual([(await s.act(reply)).error, (await s.act({ act: 'comment', text: 'Hi' })).error, (await s.act({ ...like, on: false })).error], ['post-unknown', 'post-unknown', 'github-refused']); }
  await s.set((x) => { x.fail = 'lost'; x.pending = true; });
  assert.deepEqual(await s.act({ act: 'reply', thread: 'PRRT_1', text: 'In a review.' }), { status: 200, ok: true, pending: true }, 'found again, and still says it waits in a review');
  for (const [body, error] of [[{ ...like, on: false }, 'act-unknown'], [{ act: 'resolve', thread: 'PRRT_1', on: true }, 'act-unknown'], [reply, 'post-unknown']]) {
    await s.set((x) => { x.fail = 'gone'; x.login = 'sam'; }); assert.equal((await s.act(body)).error, error, 'not known is never called refused');
  }
});
