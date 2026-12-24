// What GitHub keeps about a pull request's files (SECURITY.md § Pull request files), as the signed-in gh account: which
// ones the user ticked Viewed, that tick, and the open CodeQL notes. The signed-in user's own route only: no agent tool
// reaches this file (test/pr-review.test.mjs), and it is given no chat, so nothing here can tell one anything.
import { stillAuthorized } from './authority.mjs';
import { ghApi, ghWhy, LIMITS } from './git-actions.mjs';
import { refusedOutright, said } from './pr-review.mjs';

const PAGES = 10, NOTES = 100; // ponytail: the first 1,000 files; more are counted, never shown as viewed
const read = (files) => `query($o:String!,$n:String!,$k:Int!${files ? ',$a:String' : ''}){repository(owner:$o,name:$n){defaultBranchRef{name} pullRequest(number:$k){id headRefOid ${files}}}}`;
const HEAD = read(''), FILES = read('files(first:100,after:$a){totalCount pageInfo{hasNextPage endCursor} nodes{path viewerViewedState}}');
const tick = (field) => `mutation($i:ID!,$p:String!){${field}(input:{pullRequestId:$i,path:$p}){pullRequest{headRefOid}}}`;
const VIEWED = tick('markFileAsViewed'), UNVIEWED = tick('unmarkFileAsViewed');

const refuse = (status, error, more = {}) => ({ status, error, ...more });
const text = (v, max) => String(v ?? '').slice(0, max);
const LEVEL = ['critical', 'high', 'medium', 'low', 'error', 'warning', 'note'];
const note = (a) => {
  const i = a.most_recent_instance ?? {}, line = i.location?.start_line, level = a.rule?.security_severity_level ?? a.rule?.severity;
  return { number: a.number, level: LEVEL.includes(level) ? level : 'note', title: text(a.rule?.description, 300),
    // GitHub says the same sentence once for each way the code reaches the line.
    text: [...new Set(text(i.message?.text, 20_000).split('\n'))].join('\n').slice(0, 1000),
    path: text(i.location?.path, 1000), line: Number.isSafeInteger(line) && line > 0 ? line : null, url: /^https:\/\/github\.com\//.test(a.html_url) ? a.html_url : null };
};

// linkedRepo: git-actions' (a chat's or a project's ID).
export function createPrFiles({ linkedRepo }) {
  const graphql = (query, variables) => ghApi(['graphql', '--input', '-'], { input: JSON.stringify({ query, variables }), timeout: LIMITS.prMs });

  async function look(id, n, query, more) {
    if (!/^[1-9][0-9]{0,9}$/.test(n) || Number(n) > 2147483647) return refuse(400, 'bad-pr');
    const repo = linkedRepo(id);
    if (repo === undefined) return refuse(404, 'not-found');
    if (!repo) return refuse(409, 'github-not-linked');
    const [o, name] = repo.split('/'), x = await graphql(query, { o, n: name, k: Number(n), ...more });
    if (linkedRepo(id) !== repo) return refuse(409, 'github-link-changed');
    if (x.code !== 0) return /Could not resolve to an? /i.test(x.out) ? refuse(404, 'github-reference-unavailable') : refuse(502, 'gh-' + ghWhy(x));
    try {
      const { pullRequest: pull, defaultBranchRef } = JSON.parse(x.stdout).data.repository;
      return /^[0-9a-f]{40,64}$/.test(pull.headRefOid) ? { repo, head: pull.headRefOid, main: defaultBranchRef?.name, pull } : refuse(502, 'gh-error');
    } catch { return refuse(502, 'gh-error'); }
  }

  // GitHub's own state of each file: VIEWED, UNVIEWED, or DISMISSED (it changed since it was viewed).
  async function files(id, n) {
    const list = [];
    let first = null, after = null, total = 0;
    for (let page = 0; page < PAGES; page++) {
      const at = await look(id, n, FILES, { a: after }); if (at.error) return at;
      first ??= at;
      if (at.head !== first.head || at.repo !== first.repo) return refuse(409, 'pr-moved'); // pushed between two pages
      const f = at.pull.files;
      total = f?.totalCount ?? 0;
      list.push(...(f?.nodes ?? []).filter(Boolean).map((x) => ({ path: String(x.path), state: ['VIEWED', 'DISMISSED'].includes(x.viewerViewedState) ? x.viewerViewedState : 'UNVIEWED' })));
      if (!f?.pageInfo?.hasNextPage) break;
      after = f.pageInfo.endCursor;
    }
    return { status: 200, repo: first.repo, number: Number(n), head: first.head, total, files: list };
  }

  // checked: 'now' (every language CodeQL reads was read at the newest commit), 'older' (not yet, or it failed there) or
  // 'never'. GitHub answers an empty list in all three, so only 'now' may be shown as no notes. It does not say which
  // languages are still to come, so those of the default branch's newest commits are waited for too.
  // ponytail: with no scan on the default branch, one still to come on a pull request's first commit is not missed.
  async function notes(id, n) {
    const at = await look(id, n, HEAD); if (at.error) return at;
    const get = (route) => ghApi([`repos/${at.repo}/${route}`], { timeout: LIMITS.prMs }), q = `tool_name=CodeQL&pr=${n}&per_page=${NOTES}`;
    const [a, b, c] = await Promise.all([get(`code-scanning/alerts?${q}&state=open`), get(`code-scanning/analyses?${q}`),
      at.main ? get(`code-scanning/analyses?tool_name=CodeQL&ref=${encodeURIComponent('refs/heads/' + at.main)}&per_page=${NOTES}`) : { code: 0, stdout: '[]' }]);
    if (linkedRepo(id) !== at.repo) return refuse(409, 'github-link-changed');
    for (const x of [a, b, c]) if (x.code !== 0) return ['missing', 'signed-out'].includes(ghWhy(x)) ? refuse(502, 'gh-' + ghWhy(x)) : /HTTP 40[34]\b/.test(x.out) && !/rate limit/i.test(x.out) ? refuse(409, 'no-code-scanning') : refuse(502, 'gh-' + ghWhy(x));
    try {
      const list = JSON.parse(a.stdout), runs = JSON.parse(b.stdout), main = JSON.parse(c.stdout), commits = new Set([at.head]), newest = runs[0]?.commit_sha;
      // A workflow of the repository's own can check GitHub's test merge of the pull request instead of its head.
      if (newest !== at.head && /^[0-9a-f]{40,64}$/.test(newest)) {
        const m = await get(`commits/${newest}`), parents = m.code === 0 ? JSON.parse(m.stdout).parents : [];
        if (parents.length > 1 && parents.some((p) => p.sha === at.head)) commits.add(newest);
      }
      const done = new Set(runs.filter((r) => !r.error && commits.has(r.commit_sha)).map((r) => r.category));
      // Its newest three commits: the newest may be half read itself, and an old one can name a language since dropped.
      const three = [...new Set(main.map((r) => r.commit_sha))].slice(0, 3), wanted = [...runs, ...main.filter((r) => three.includes(r.commit_sha))];
      return { status: 200, repo: at.repo, number: Number(n), head: at.head, checked: !runs.length ? 'never' : wanted.every((r) => done.has(r.category)) ? 'now' : 'older', notes: list.map(note), more: list.length === NOTES };
    } catch { return refuse(502, 'gh-error'); }
  }

  // { act: 'viewed', path, on, repo, head }: head is the commit the view showed. GitHub ticks whatever is newest, so a
  // tick that met a push is taken back: a version the user has not seen is not left ticked (left: it could not be).
  async function act(id, n, body) {
    const b = Object(body);
    if (b.act !== 'viewed' || typeof b.on !== 'boolean' || typeof b.path !== 'string' || !b.path || b.path.length > 4096 || typeof b.repo !== 'string' || typeof b.head !== 'string') return refuse(400, 'request-refused');
    const at = await look(id, n, HEAD); if (at.error) return at;
    if (at.repo !== b.repo) return refuse(409, 'github-link-changed');
    if (at.head !== b.head) return refuse(409, 'pr-moved');
    stillAuthorized();
    const x = await graphql(b.on ? VIEWED : UNVIEWED, { i: at.pull.id, p: b.path });
    if (x.code !== 0 && refusedOutright(x)) return refuse(409, 'github-refused', { output: said(x) });
    if (x.code !== 0 && ['missing', 'signed-out'].includes(ghWhy(x))) return refuse(502, 'gh-' + ghWhy(x));
    let took = null;
    if (x.code === 0) { try { took = Object.values(JSON.parse(x.stdout).data)[0].pullRequest.headRefOid; } catch {} }
    const now = took ?? (await look(id, n, HEAD)).head; // no answer: it may have been taken, and met a push too
    if (!now || now === b.head) return took ? { status: 200, ok: true } : refuse(502, 'viewed-unknown');
    const back = b.on ? await graphql(UNVIEWED, { i: at.pull.id, p: b.path }) : x;
    return refuse(409, 'pr-moved', b.on && back.code !== 0 ? { left: true } : {});
  }

  return { files, notes, act };
}
