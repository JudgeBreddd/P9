// A GitHub cache for a test: in memory, linked to repos, with gh as given (left out: the gh on PATH).
import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { ghApi, ghWhy } from '../apps/server/git-actions.mjs';
import { createGithubCache } from '../apps/server/github-cache.mjs';

export function cacheOf(repos, { db = new DatabaseSync(':memory:'), gh = ghApi, ...rest } = {}) {
  db.exec('CREATE TABLE IF NOT EXISTS prefs (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
  const link = (repo) => { const key = 'project-github:' + randomUUID(); db.prepare('INSERT INTO prefs VALUES (?, ?)').run(key, JSON.stringify({ repo, folder: 'checkout' })); return () => db.prepare('DELETE FROM prefs WHERE key = ?').run(key); };
  const unlink = Object.fromEntries(repos.map((repo) => [repo, link(repo)]));
  return Object.assign(createGithubCache({ db, gh, why: ghWhy, ...rest }), { db, link, unlink });
}

// A gh for it, in this process: repos is { 'owner/name': answer }, read at each call; one left out is not found, which
// fails the call as gh does, with the others' answers. calls: each one's variables. head: header lines. hold: waited for.
export function fakeHub(repos, extras = {}) {
  const hub = { repos, extras, calls: [], head: '', left: 5000, resetAt: '2027-01-01T00:00:00Z', fail: null, hold: null, gh: async (args) => {
    const v = Object.fromEntries(args.flatMap((a, i) => (args[i - 1] === '-f' || args[i - 1] === '-F' ? [[a.slice(0, a.indexOf('=')), a.slice(a.indexOf('=') + 1)]] : [])));
    hub.calls.push(v);
    const held = JSON.parse(JSON.stringify(hub.repos)); // GitHub's state as the call was made
    await hub.hold;
    if (hub.fail) return { code: 1, stdout: hub.head && `HTTP/2.0 403 Forbidden\r\n${hub.head}\r\n\r\n{"message":"no"}`, out: hub.fail };
    const data = { rateLimit: { remaining: hub.left, resetAt: hub.resetAt }, viewer: { login: 'me' } }, errors = [];
    if (v.num !== undefined && v.o && v.n) {
      const repoKey = `${v.o}/${v.n}`.toLowerCase(), num = Number(v.num);
      const item = hub.extras[`${repoKey}#${num}`] ?? null;
      data.repository = { issueOrPullRequest: item };
    } else {
      const n = Object.keys(v).filter((k) => /^o\d+$/.test(k)).length;
      for (let i = 0; i < n; i++) { data['r' + i] = held[`${v['o' + i]}/${v['n' + i]}`.toLowerCase()] ?? null; if (!data['r' + i]) errors.push({ type: 'NOT_FOUND', path: ['r' + i] }); }
    }
    const stdout = `HTTP/2.0 200 OK\r\n${hub.head}\r\n\r\n` + JSON.stringify({ data, ...(errors.length && { errors }) });
    return { code: errors.length ? 1 : 0, stdout, out: stdout };
  } };
  return hub;
}
export const pull = (number, over = {}) => ({ number, title: 'PR ' + number, state: 'OPEN', isDraft: false, headRefName: 'b' + number, headRefOid: String(number % 10).repeat(40), baseRefName: 'main', isCrossRepository: false,
  mergeable: 'MERGEABLE', reviewDecision: null, additions: 1, deletions: 2, mergedAt: null, createdAt: '2026-12-01T10:00:00Z', updatedAt: '2026-12-02T10:00:00Z', author: { __typename: 'User', login: 'ann' }, statusCheckRollup: { state: 'SUCCESS' }, ...over });
export const repoOf = (name, pulls = [], { merged = [], closed = [], issues = [], total = pulls.length } = {}) => ({ nameWithOwner: name, squashMergeAllowed: true, mergeCommitAllowed: false, rebaseMergeAllowed: false, defaultBranchRef: null,
  pullRequests: { totalCount: total, nodes: pulls }, merged: { nodes: merged }, closed: { nodes: closed }, issues: { totalCount: issues.length, nodes: issues } });
