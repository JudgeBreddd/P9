// The Comments tab's own read and its four acts (SECURITY.md § Pull request comments): reply in a review thread, resolve
// or unresolve one, comment on the pull request or issue, and one 👍, as the signed-in gh account. The signed-in user's
// own routes only: no agent tool reaches this file (test/pr-review.test.mjs). It is given no chat, so nothing here can
// tell one anything: a 👍 or a resolved thread is no approval.
import { stillAuthorized } from './authority.mjs';
import { ghApi, ghWhy, LIMITS } from './git-actions.mjs';
import { refusedOutright, said, words } from './pr-review.mjs';

const MAX_TEXT = 65_536, SHOWN = 12_000, NEWEST = 100, IN_THREAD = 50; // MAX_TEXT: GitHub's own limit
const NODE = /^[\w=+/-]{1,200}$/; // a GitHub node ID, sent only as a variable
const UP = 'viewerCanReact reactions(content:THUMBS_UP){totalCount viewerHasReacted}';
const WHO = `id body author{login} authorAssociation ${UP}`;
const READ = `query($o:String!,$n:String!,$k:Int!){viewer{login} repository(owner:$o,name:$n){on:issueOrPullRequest(number:$k){
  ... on Issue{id locked comments(last:${NEWEST}){totalCount nodes{...C}}}
  ... on PullRequest{id locked comments(last:${NEWEST}){totalCount nodes{...C}} reviews(last:${NEWEST}){totalCount nodes{${WHO} state submittedAt}}
    reviewThreads(last:${NEWEST}){totalCount nodes{id path line originalLine isResolved isOutdated viewerCanReply viewerCanResolve viewerCanUnresolve
      comments(last:${IN_THREAD}){totalCount nodes{${WHO} createdAt state}}}}}}}}
  fragment C on IssueComment{${WHO} createdAt}`;
const MINE = 'nodes{id body viewerDidAuthor}';
// What an act is on, looked up by its own ID, with the pull request or issue it belongs to: GitHub's word, not the page's.
const lookup = (vars, node) => `query($o:String!,$n:String!,$k:Int!${vars}){viewer{login} repository(owner:$o,name:$n){on:issueOrPullRequest(number:$k){
  ... on Issue{id comments(last:20){${MINE}}} ... on PullRequest{id comments(last:20){${MINE}}}}}${node}}`;
const TARGET = lookup(',$i:ID!', ` node(id:$i){kind:__typename ... on PullRequestReviewThread{isResolved of:pullRequest{id} comments(last:20){nodes{id body viewerDidAuthor state}}}
    ... on IssueComment{of:issue{id} ${UP}} ... on PullRequestReviewComment{of:pullRequest{id} ${UP}} ... on PullRequestReview{of:pullRequest{id} ${UP}}}`), WHOLE = lookup('', '');
const mutation = (field, input, answer, vars = '$i:ID!') => `mutation(${vars}){${field}(input:{${input}}){${answer}}}`;
const WRITE = {
  reply: mutation('addPullRequestReviewThreadReply', 'pullRequestReviewThreadId:$i,body:$b', 'comment{state}', '$i:ID!,$b:String!'),
  comment: mutation('addComment', 'subjectId:$i,body:$b', 'commentEdge{node{id}}', '$i:ID!,$b:String!'),
  resolve: mutation('resolveReviewThread', 'threadId:$i', 'thread{isResolved}'), unresolve: mutation('unresolveReviewThread', 'threadId:$i', 'thread{isResolved}'),
  like: mutation('addReaction', 'subjectId:$i,content:THUMBS_UP', 'subject{id}'), unlike: mutation('removeReaction', 'subjectId:$i,content:THUMBS_UP', 'subject{id}'),
};

const refuse = (status, error, more = {}) => ({ status, error, ...more });
const when = (v) => typeof v === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(v) ? v : null;
const word = (v) => typeof v === 'string' && /^[A-Z_]{1,40}$/.test(v) ? v : null;
const line = (v) => Number.isSafeInteger(v) && v > 0 ? v : null;
const list = (c) => (c?.nodes ?? []).filter(Boolean);
const missing = (c) => Math.max(0, (c?.totalCount ?? 0) - (c?.nodes?.length ?? 0));
// up: the thumbs-up, null where GitHub lets this account leave none.
const upOf = (c) => c?.reactions && (c.viewerCanReact || c.reactions.viewerHasReacted) ? { count: c.reactions.totalCount, mine: !!c.reactions.viewerHasReacted } : null;
// A review with a findings block comes whole: the block is at its end (git-actions' reference does the same).
const comment = (c) => { const body = String(c.body ?? ''); return { id: c.id, body: body.slice(0, body.includes('"findings"') ? MAX_TEXT : SHOWN), author: String(c.author?.login ?? '').slice(0, 100),
  association: word(c.authorAssociation), at: when(c.createdAt ?? c.submittedAt), up: upOf(c), ...(c.state === 'PENDING' && { pending: true }) }; };

// linkedRepo: git-actions' (a chat's or a project's ID).
export function createPrComments({ linkedRepo }) {
  const busy = new Set(); // one act at a time on one thread, comment or conversation
  const graphql = (query, variables) => ghApi(['graphql', '--input', '-'], { input: JSON.stringify({ query, variables }), timeout: LIMITS.prMs });

  function place(id, number) {
    if (!/^[1-9][0-9]{0,9}$/.test(number) || Number(number) > 2147483647) return refuse(400, 'bad-pr');
    const repo = linkedRepo(id);
    if (repo === undefined) return refuse(404, 'not-found');
    if (!repo) return refuse(409, 'github-not-linked');
    const [o, n] = repo.split('/');
    return { repo, vars: { o, n, k: Number(number) } };
  }
  const unread = (x) => /Could not resolve to an? /i.test(x.out) ? refuse(404, 'github-reference-unavailable') : refuse(502, 'gh-' + ghWhy(x));

  async function read(id, number) {
    const at = place(id, number); if (at.error) return at;
    const x = await graphql(READ, at.vars);
    if (linkedRepo(id) !== at.repo) return refuse(409, 'github-link-changed');
    if (x.code !== 0) return unread(x);
    try {
      const { viewer, repository: { on } } = JSON.parse(x.stdout).data;
      if (!viewer.login || !on.id) return refuse(502, 'gh-error');
      return { status: 200, repo: at.repo, number: at.vars.k, account: viewer.login, locked: !!on.locked,
        comments: list(on.comments).map(comment),
        // A review's own words; one that only holds line comments has none.
        reviews: list(on.reviews).filter((r) => String(r.body ?? '').trim()).map((r) => ({ ...comment(r), state: word(r.state) })),
        threads: list(on.reviewThreads).map((t) => ({ id: t.id, path: String(t.path ?? '').slice(0, 4096), line: line(t.line) ?? line(t.originalLine), resolved: !!t.isResolved, outdated: !!t.isOutdated,
          canReply: !!t.viewerCanReply, canResolve: !!(t.isResolved ? t.viewerCanUnresolve : t.viewerCanResolve), missing: missing(t.comments), comments: list(t.comments).map(comment) })),
        missing: { comments: missing(on.comments), reviews: missing(on.reviews), threads: missing(on.reviewThreads) } };
    } catch { return refuse(502, 'gh-error'); }
  }

  // One body, with account (the one the view named) and repo in each: { act: 'reply', thread, text } | { act: 'comment',
  // text } | { act: 'resolve', thread, on } | { act: 'like', comment, on }.
  async function act(id, number, body) {
    const b = Object(body), writes = b.act === 'reply' || b.act === 'comment', target = b.act === 'like' ? b.comment : b.thread;
    if (!['reply', 'comment', 'resolve', 'like'].includes(b.act) || typeof b.repo !== 'string' || typeof b.account !== 'string'
        || (b.act !== 'comment' && !(typeof target === 'string' && NODE.test(target))) || (!writes && typeof b.on !== 'boolean')
        || (writes && (typeof b.text !== 'string' || b.text.length > MAX_TEXT))) return refuse(400, 'request-refused');
    if (writes && !b.text.trim()) return refuse(400, 'text-needed');
    const at = place(id, number); if (at.error) return at;
    if (at.repo !== b.repo) return refuse(409, 'github-link-changed');
    const slot = b.act === 'comment' ? `${at.repo}#${number}` : target;
    if (busy.has(slot)) return refuse(409, 'busy');
    busy.add(slot);
    try { return await go(id, at, b, target); } finally { busy.delete(slot); }
  }

  // The thing acted on, now: { account, subject, node }, or { status, error }.
  async function look(at, target) {
    const x = await graphql(target ? TARGET : WHOLE, { ...at.vars, ...(target && { i: target }) });
    if (x.code !== 0) return unread(x);
    try { const { viewer, repository: { on }, node } = JSON.parse(x.stdout).data; return viewer.login && on.id ? { account: viewer.login, subject: on, node } : refuse(502, 'gh-error'); } catch { return refuse(502, 'gh-error'); }
  }

  async function go(id, at, b, target) {
    const before = await look(at, target); if (before.error) return before;
    if (before.account !== b.account) return refuse(409, 'account-changed', { account: before.account });
    const kinds = b.act === 'like' ? ['IssueComment', 'PullRequestReviewComment', 'PullRequestReview'] : ['PullRequestReviewThread'];
    if (target && !(kinds.includes(before.node?.kind) && before.node.of?.id === before.subject.id)) return refuse(409, 'not-in-this-one');
    const holds = (s) => b.act === 'resolve' ? !!s.node?.isResolved === b.on : !!s.node?.reactions?.viewerHasReacted === b.on;
    const posts = (s) => list((b.act === 'reply' ? s.node : s.subject)?.comments).filter((c) => c.viewerDidAuthor && words(c.body) === words(b.text));
    const writes = b.act === 'reply' || b.act === 'comment';
    if (!writes && holds(before)) return { status: 200, ok: true };
    stillAuthorized();
    if (linkedRepo(id) !== at.repo) return refuse(409, 'github-link-changed');
    const x = await graphql(WRITE[b.on === false ? 'un' + b.act : b.act], { i: target ?? before.subject.id, ...(writes && { b: b.text }) });
    if (x.code === 0) { let pending = false; try { pending = JSON.parse(x.stdout).data.addPullRequestReviewThreadReply?.comment?.state === 'PENDING'; } catch { /* posted all the same */ } return { status: 200, ok: true, ...(pending && { pending }) }; }
    if (refusedOutright(x)) return refuse(409, 'github-refused', { output: said(x) });
    if (['missing', 'signed-out'].includes(ghWhy(x))) return refuse(502, 'gh-' + ghWhy(x));
    // No clear answer: it may have landed, so GitHub is read again before anything is said.
    const after = await look(at, target), had = new Set(writes ? posts(before).map((c) => c.id) : []);
    if (after.error) return refuse(502, writes ? 'post-unknown' : 'act-unknown');
    const mine = writes && posts(after).find((c) => !had.has(c.id));
    if (mine || (!writes && holds(after))) return { status: 200, ok: true, ...(mine?.state === 'PENDING' && { pending: true }) };
    return refuse(502, writes ? 'post-unknown' : 'github-refused', { output: said(x) });
  }

  return { read, act };
}
