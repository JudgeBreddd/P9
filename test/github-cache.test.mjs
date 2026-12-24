// The one GitHub reader and what is drawn from it (apps/server/github-cache.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { devNull, tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { setImmediate as turn } from 'node:timers/promises';
import { createGit } from '../apps/server/git-actions.mjs';
import { LEFT, PACE_MS, SEEN_MS, SLOW_MS } from '../apps/server/github-cache.mjs';
import { authenticated, daemon, http, ledgerPath, root } from './helpers.mjs';
import { cacheOf, fakeHub, pull, repoOf } from './github-cache-shared.mjs';

const SHOP = 'example/shop', T0 = Date.parse('2026-12-20T10:00:00Z');
const settle = async () => { for (let i = 0; i < 20; i++) await turn(); };
const clock = (t) => t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: T0 });
// ms of a page on screen, its live poll telling the cache so every 5 s.
const watch = async (t, cache, ms) => { for (let at = 0; at < ms; at += 1000) { if (at % 5000 === 0) cache.seen(); t.mock.timers.tick(1000); await settle(); } };
const numbers = (r) => r.rows.map((x) => x.number);

test('ten callers at once make one read, and every linked repository is in it once', async () => {
  const hub = fakeHub({ [SHOP]: repoOf(SHOP, [pull(1)]), 'example/tools': repoOf('example/tools', [pull(2)]) });
  const cache = cacheOf([SHOP, 'Example/Shop', 'example/tools'], { gh: hub.gh });
  const all = await Promise.all(Array.from({ length: 10 }, (_, i) => cache.list(i % 2 ? SHOP : 'example/tools')));
  assert.equal(hub.calls.length, 1);
  assert.equal(Object.keys(hub.calls[0]).filter((k) => /^o\d/.test(k)).length, 2);
  assert.ok(!/example|shop|tools/i.test(hub.calls[0].query), 'names go as variables only');
  assert.deepEqual([numbers(all[0]), numbers(all[1])], [[2], [1]]);
});

test('it reads every 15 s while a page is on screen, and not at all when none is', async (t) => {
  clock(t);
  const hub = fakeHub({ [SHOP]: repoOf(SHOP, [pull(1)]) }), cache = cacheOf([SHOP], { gh: hub.gh });
  t.mock.timers.tick(10 * 60_000); await settle();
  assert.equal(hub.calls.length, 0, 'nobody looked');
  await watch(t, cache, 60_000);
  assert.ok(hub.calls.length >= 4 && hub.calls.length <= 5, `${hub.calls.length} reads in a minute`);
  t.mock.timers.tick(SEEN_MS); await settle();
  const then = hub.calls.length;
  for (let i = 0; i < 60; i++) { t.mock.timers.tick(10_000); await settle(); }
  assert.equal(hub.calls.length, then, 'the page went away');
});

test('no linked repository: no read and no timer', async (t) => {
  clock(t);
  const hub = fakeHub({}), cache = cacheOf([], { gh: hub.gh });
  await watch(t, cache, 60_000);
  assert.equal(hub.calls.length, 0);
});

test('after a restart what was kept is shown before GitHub is asked', async () => {
  const hub = fakeHub({ [SHOP]: repoOf(SHOP, [pull(1)]) }), first = cacheOf([SHOP], { gh: hub.gh });
  await first.list(SHOP); first.stop();
  let open; hub.hold = new Promise((resolve) => { open = resolve; });
  let at = Date.now() + 60_000;
  const again = cacheOf([], { gh: hub.gh, db: first.db, now: () => at });
  const kept = await again.list(SHOP);
  assert.deepEqual([numbers(kept), kept.age >= 59_000, hub.calls.length], [[1], true, 2], 'drawn while the new read is still out');
  open(); await settle();
});

test('the pace drops when few points are left, stops near none, and waits as long as GitHub says', async (t) => {
  clock(t);
  const hub = fakeHub({ [SHOP]: repoOf(SHOP, [pull(1)]) }), cache = cacheOf([SHOP], { gh: hub.gh });
  const reads = async (ms) => { const was = hub.calls.length; await watch(t, cache, ms); return hub.calls.length - was; };
  hub.left = LEFT.low - 1;
  await reads(PACE_MS);
  assert.equal(await reads(3 * SLOW_MS), 3, 'one a minute under the first limit');
  hub.left = LEFT.stop - 1; hub.resetAt = new Date(Date.now() + SLOW_MS + 10 * 60_000).toISOString();
  await reads(SLOW_MS);
  assert.equal(await reads(9 * 60_000), 0, 'none until the reset under the second');
  const said = await cache.list(SHOP, { fresh: true });
  assert.deepEqual([said.error, numbers(said)], ['limit', [1]], 'Refresh does not ask either, and what is kept is still shown');
  hub.left = 5000;
  assert.ok(await reads(3 * 60_000) >= 1, 'on again after the reset');
  hub.fail = 'gh: You have exceeded a secondary rate limit'; hub.head = 'Retry-After: 240';
  await reads(PACE_MS + 1000);
  assert.equal(await reads(200_000), 0, 'GitHub said to wait 240 s');
  hub.fail = null; hub.head = '';
  assert.ok(await reads(60_000) >= 1);
});

test('a title that says rate limit is only a title', async () => {
  const hub = fakeHub({ [SHOP]: repoOf(SHOP, [pull(1, { title: 'Say when the rate limit is near, HTTP 429' })]) });
  const cache = cacheOf([SHOP, 'example/gone'], { gh: hub.gh }), got = await cache.list(SHOP);
  assert.deepEqual([got.error, numbers(got)], [null, [1]]);
});

test('a repository that cannot be read leaves the others alone, and keeps its own rows with why', async () => {
  const hub = fakeHub({ [SHOP]: repoOf(SHOP, [pull(1)]), 'example/tools': repoOf('example/tools', [pull(2)]) });
  const cache = cacheOf([SHOP, 'example/tools'], { gh: hub.gh });
  await cache.list(SHOP);
  delete hub.repos['example/tools']; hub.repos[SHOP] = repoOf(SHOP, [pull(1), pull(3)]);
  await cache.list(SHOP, { fresh: true });
  const [shop, tools] = [await cache.list(SHOP), await cache.list('example/tools')];
  assert.deepEqual([numbers(shop), shop.error, numbers(tools), tools.error], [[3, 1], null, [2], 'error']);
});

test('unlinked: its rows are gone at once, and a read then on its way back stores nothing', async () => {
  const hub = fakeHub({ [SHOP]: repoOf(SHOP, [pull(1)]), 'example/tools': repoOf('example/tools', [pull(2)]) });
  const cache = cacheOf([SHOP, 'example/tools'], { gh: hub.gh }), left = () => cache.db.prepare('SELECT DISTINCT repo FROM github_cache').all().map((r) => r.repo);
  await cache.list(SHOP);
  let open; hub.hold = new Promise((resolve) => { open = resolve; });
  const out = cache.list(SHOP, { fresh: true });
  cache.unlink[SHOP](); cache.relinked();
  assert.deepEqual(left(), ['example/tools']);
  open(); await out; await settle();
  assert.deepEqual(left(), ['example/tools']);
});

test('merged and closed ones are said as such; an open one in no list is not guessed at', async () => {
  const hub = fakeHub({ [SHOP]: repoOf(SHOP, [pull(1), pull(2), pull(3), pull(4)]) }), cache = cacheOf([SHOP], { gh: hub.gh });
  await cache.list(SHOP);
  hub.repos[SHOP] = repoOf(SHOP, [pull(1)], { merged: [pull(2, { state: 'MERGED', mergedAt: '2026-12-03T10:00:00Z' })], closed: [pull(3, { state: 'CLOSED' })] });
  const got = await cache.list(SHOP, { fresh: true });
  assert.deepEqual(Object.fromEntries(got.rows.map((r) => [r.number, r.state])), { 1: 'OPEN', 2: 'MERGED', 3: 'CLOSED', 4: null });
});

test('changes: counted and told once for a real change, not for the same answer again', async () => {
  let told = 0;
  const hub = fakeHub({ [SHOP]: repoOf(SHOP, [pull(1)]) }), cache = cacheOf([SHOP], { gh: hub.gh, changed: () => { told++; } });
  await cache.list(SHOP); await cache.list(SHOP, { fresh: true });
  assert.deepEqual([cache.changes(), told], [1, 1]);
  hub.repos[SHOP] = repoOf(SHOP, [pull(1, { statusCheckRollup: { state: 'FAILURE' } })]);
  await cache.list(SHOP, { fresh: true });
  assert.deepEqual([cache.changes(), told], [2, 2]);
});

test('after P9 changed something, nothing is shown from a read that began before it', async () => {
  const hub = fakeHub({ [SHOP]: repoOf(SHOP, [pull(1)]) }), cache = cacheOf([SHOP], { gh: hub.gh });
  await cache.list(SHOP);
  let open; hub.hold = new Promise((resolve) => { open = resolve; });
  const early = cache.list(SHOP, { fresh: true }); // out before the merge, so it still says open
  await turn();
  hub.repos[SHOP] = repoOf(SHOP, [], { merged: [pull(1, { state: 'MERGED' })] });
  void cache.wrote();
  const after = cache.list(SHOP);
  open();
  await early;
  assert.equal((await after).rows[0].state, 'MERGED');
  assert.equal(hub.calls.length, 3);
});

test('rows not opened or changed for 30 days go, but never an open one GitHub still lists', async () => {
  let at = T0;
  const old = pull(2, { state: 'MERGED' }), hub = fakeHub({ [SHOP]: repoOf(SHOP, [pull(1)], { merged: [old] }) }), cache = cacheOf([SHOP], { gh: hub.gh, now: () => at });
  await cache.list(SHOP);
  hub.repos[SHOP] = repoOf(SHOP, [pull(1)]); at += 31 * 86_400_000;
  assert.deepEqual(numbers(await cache.list(SHOP, { fresh: true })), [1]);
});

const chatGit = (cache, repo = SHOP) => { const id = randomUUID(); return [createGit({ cache, link: { row: (x) => x === id ? { id } : null, githubOf: () => ({ repo }), projectGithub: () => undefined } }), id]; };

test('the PR list says how old it is, and why it could not be read since', async () => {
  let at = T0;
  const hub = fakeHub({ [SHOP]: repoOf(SHOP, [pull(1, { statusCheckRollup: { state: 'FAILURE' } })]) }), cache = cacheOf([SHOP], { gh: hub.gh, now: () => at }), [git, id] = chatGit(cache);
  assert.deepEqual(await git.pulls(id), { status: 200, repo: SHOP, age: 0, pulls: [{ number: 1, title: 'PR 1', draft: false, branch: 'b1', author: 'ann', checks: 'FAILURE' }], issues: [] });
  hub.fail = 'gh: HTTP 502'; at += 60_000;
  const kept = await git.pulls(id, false, true);
  assert.deepEqual([kept.status, kept.age, kept.problem, kept.pulls.length], [200, 60_000, 'gh-error', 1]);
});

test('a PR opened before is kept with its newer state, and offers no merge', async () => {
  let at = T0;
  const hub = fakeHub({ [SHOP]: repoOf(SHOP, [pull(13)]) }), cache = cacheOf([SHOP], { gh: hub.gh, now: () => at }), [git, id] = chatGit(cache);
  assert.deepEqual(await git.reference(id, '13', false, true), { status: 404, error: 'not-kept' });
  await cache.list(SHOP);
  const head = '3'.repeat(40);
  cache.keep(SHOP, 13, { repo: SHOP, number: 13, kind: 'pull', title: 'PR 13', state: 'OPEN', draft: false, head, base: 'main', body: 'Prices.', canMerge: true, comments: [] });
  cache.keepDiff(SHOP, 13, head + ' main', { diff: 'diff --git', truncated: false });
  hub.repos[SHOP] = repoOf(SHOP, [], { merged: [pull(13, { state: 'MERGED', title: 'Prices keep cents' })] }); at += 60_000;
  await cache.list(SHOP, { fresh: true });
  const kept = await git.reference(id, '13', false, true);
  assert.deepEqual([kept.status, kept.kept, kept.state, kept.title, kept.canMerge, kept.body, kept.age], [200, true, 'MERGED', 'Prices keep cents', false, 'Prices.', 60_000]);
  assert.equal((await git.reference(id, '13', true)).diff, 'diff --git', 'the diff of the same head comes from here');
  assert.equal(cache.diff(SHOP, 13, '4'.repeat(40) + ' main'), null, 'another head has none');
});

test('a view too big to keep is not kept, and the one before it goes', async () => {
  const cache = cacheOf([SHOP], { gh: fakeHub({}).gh }), view = (body) => ({ repo: SHOP, number: 5, kind: 'issue', title: 'Long', state: 'OPEN', body });
  cache.keep(SHOP, 5, view('short')); assert.equal(cache.kept(SHOP, 5).body, 'short');
  cache.keep(SHOP, 5, view('x'.repeat(600_000))); assert.equal(cache.kept(SHOP, 5), null);
});

test('a branch\'s PR: the newest open one of the repository itself; none only when all were read', async () => {
  const hub = fakeHub({ [SHOP]: repoOf(SHOP, [pull(1, { headRefName: 'fix' }), pull(2, { headRefName: 'fix', isCrossRepository: true }), pull(3, { headRefName: 'fix' })]) });
  const cache = cacheOf([SHOP], { gh: hub.gh });
  assert.equal(cache.branch(SHOP, 'fix'), null, 'not read yet');
  await cache.list(SHOP);
  assert.deepEqual([cache.branch('Example/Shop', 'fix').pull.number, cache.branch(SHOP, 'other').pull, cache.branch('example/else', 'fix')], [3, null, null]);
  hub.repos[SHOP] = repoOf(SHOP, [pull(1)], { total: 140 });
  await cache.list(SHOP, { fresh: true });
  assert.equal(cache.branch(SHOP, 'other'), null, 'more are open than were read');
});

// A gh on PATH that writes down each call; answer is what it prints for the PR's own read (null: it fails).
async function pathGh(t) {
  const bin = await mkdtemp(path.join(tmpdir(), 'p9-gh-')), before = process.env.PATH, file = (name) => path.join(bin, name);
  await writeFile(file('gh'), `#!/usr/bin/env node
const fs = require('node:fs'); fs.appendFileSync(__dirname + '/log', process.argv.slice(2).join(' ').slice(0, 60) + '\\n');
try { console.log(fs.readFileSync(__dirname + '/answer', 'utf8')); } catch { process.exit(1); }`, { mode: 0o755 });
  process.env.PATH = bin + path.delimiter + before;
  t.after(async () => { process.env.PATH = before; await rm(bin, { recursive: true, force: true }); });
  return { answer: (v) => writeFile(file('answer'), JSON.stringify(v)), calls: async () => (await readFile(file('log'), 'utf8').catch(() => '')).split('\n').filter(Boolean).length };
}

test('the Git card\'s PR comes from the cache without asking GitHub; only failing checks are named by a read, once a minute', async (t) => {
  const gh = await pathGh(t), dir = await mkdtemp(path.join(tmpdir(), 'p9-card-')); t.after(() => rm(dir, { recursive: true, force: true }));
  const g = (...a) => execFileSync('git', a, { cwd: dir, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: devNull, GIT_CONFIG_NOSYSTEM: '1' } });
  g('init', '-q', '-b', 'fix'); g('config', 'user.name', 'T'); g('config', 'user.email', 't@example.invalid'); g('config', 'commit.gpgsign', 'false');
  g('remote', 'add', 'origin', 'https://github.com/example/shop.git'); g('commit', '-q', '--allow-empty', '-m', 'one');
  const head = '7'.repeat(40), mine = (over) => pull(7, { title: 'Fix prices', headRefName: 'fix', headRefOid: head, ...over });
  const hub = fakeHub({ [SHOP]: repoOf(SHOP, [mine()]) }), cache = cacheOf([SHOP], { gh: hub.gh }), id = randomUUID();
  const git = createGit({ cache, link: { row: (x) => x === id ? { id } : null, cwd: async () => dir, gitCheckout: async () => dir, githubOf: () => ({ repo: SHOP, folder: 'checkout' }) } });
  await cache.list(SHOP);
  let r = await git.pr(id);
  assert.deepEqual([r.status, r.gh, r.repo, r.pr?.number, r.pr?.url, r.pr?.checksWord], [200, 'ok', SHOP, 7, 'https://github.com/example/shop/pull/7', 'Checks passed'], JSON.stringify(r));
  assert.deepEqual([r.pr.detail.headOid, r.pr.detail.base, r.pr.detail.methods, r.pr.detail.failing], [head, 'main', ['squash'], []]);
  assert.equal(await gh.calls(), 0, 'nothing asked GitHub for it');
  hub.repos[SHOP] = repoOf(SHOP, [mine({ statusCheckRollup: { state: 'FAILURE' } })]);
  await cache.list(SHOP, { fresh: true });
  await gh.answer({ data: { repository: { squashMergeAllowed: true, pullRequest: { id: 'PR_7', state: 'OPEN', isDraft: false, mergeable: 'MERGEABLE', reviewDecision: null, headRefOid: head, baseRefName: 'main',
    commits: { nodes: [{ commit: { statusCheckRollup: { state: 'FAILURE', contexts: { nodes: [{ __typename: 'CheckRun', name: 'linux', conclusion: 'FAILURE', detailsUrl: 'https://github.com/example/shop/actions/runs/1' }] } } } }] } } } } });
  r = await git.pr(id);
  assert.deepEqual([r.pr.checksWord, r.pr.detail.failing.map((f) => f.name)], ['Checks failing', ['linux']], JSON.stringify(r.pr));
  await git.pr(id);
  assert.equal(await gh.calls(), 1);
  hub.repos[SHOP] = repoOf(SHOP, []);
  await cache.list(SHOP, { fresh: true });
  r = await git.pr(id);
  assert.deepEqual([r.gh, r.repo, r.pr, await gh.calls()], ['ok', SHOP, null, 1], 'a linked repository read whole has none for this branch');
});

test('the live poll carries the count of GitHub changes, answers at once when it moved, and only a page on screen makes P9 read', { timeout: 120000 }, async (t) => {
  const gh = await pathGh(t);
  await gh.answer({ data: { rateLimit: { remaining: 5000, resetAt: '2027-01-01T00:00:00Z' }, r0: repoOf(SHOP, [pull(1)]) } });
  const instance = await daemon(t, undefined, false, async () => ({ args: ['--acp-override', path.join(root, 'test/fake-acp-agent.mjs')] }));
  const poll = async (query) => { const r = await http({ socketPath: path.join(instance.state, 'daemon.sock'), route: '/chat/events?after=0&' + query, method: 'GET', headers: authenticated(instance.credentials) }); assert.equal(r.status, 200, r.text); return JSON.parse(r.text).github; };
  const db = new DatabaseSync(ledgerPath(instance)); t.after(() => db.close()); db.exec('PRAGMA busy_timeout = 5000');
  db.prepare('INSERT INTO prefs (key, value) VALUES (?, ?)').run('project-github:' + randomUUID(), JSON.stringify({ repo: SHOP, folder: 'checkout' }));
  assert.equal(await poll('wait=0'), 0);
  await new Promise((done) => setTimeout(done, 1000));
  assert.equal(await gh.calls(), 0, 'a hidden page (no count sent) starts no read');
  // On screen: the read starts, and its change ends a poll that would have waited.
  assert.equal(await poll('wait=0&github=-1'), 0);
  let count = 0; const from = Date.now();
  while (!count && Date.now() - from < 30_000) count = await poll('wait=8000&github=0');
  assert.equal(count, 1);
  const again = Date.now();
  assert.equal(await poll('wait=8000&github=0'), 1);
  assert.ok(Date.now() - again < 4000, 'a page that heard another count is answered at once');
  assert.equal(await gh.calls(), 1);
});
