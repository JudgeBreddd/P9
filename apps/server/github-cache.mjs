// The one GitHub reader (SECURITY.md § Git actions): every linked repository's open pull requests and issues and its
// newest merged and closed pull requests, read in one GraphQL call and kept in p9.db, so the # list, the PR view, the Git
// card, the sidebar and the GitHub page draw at once and share one poller. For showing only: a write (merge, ready, work
// on a PR) reads GitHub itself and stays pinned to the head commit.
// It reads every PACE_MS while a page is on screen (seen, from the page's live poll), never with none, and when a list or
// a view opens on older data. Callers at the same time share one read.
export const PACE_MS = 15_000, SLOW_MS = 60_000, STALE_MS = 5000, WIDE_MS = 50_000, SEEN_MS = 12_000;
// Points left of the account's hourly limit, shared with its agents: under low the pace drops, under stop reading waits for the reset.
export const LEFT = { low: 1000, stop: 300 };
const PER_CALL = 10, OPEN = 100, READ_TIMEOUT = 30_000, CARD_MS = 120_000, KEEP_DAYS = 30 * 86_400_000, KEEP_MAX = 500_000;

export const FAILED = new Set(['FAILURE', 'ERROR', 'TIMED_OUT', 'ACTION_REQUIRED', 'STARTUP_FAILURE']);
const OID = /^[0-9a-f]{40,64}$/;
const word = (v) => typeof v === 'string' && /^[A-Z_]+$/.test(v) ? v : null;
const count = (n) => Number.isInteger(n) && n >= 0 ? n : null;
const when = (v) => typeof v === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(v) ? v : null;
const text = (v, max) => String(v ?? '').slice(0, max);
const lc = (repo) => String(repo).toLowerCase();

// wide (the GitHub page): labels, assignees and the default branch's commits too, 5 points a repository where the plain
// read is 1 for all of them, so only while that page asks.
const ROW = (wide) => 'number title createdAt updatedAt author{__typename login}' + (wide ? ' labels(first:20){nodes{name color}} assignees(first:10){nodes{login}}' : '');
const PULL = 'isDraft state headRefName headRefOid baseRefName isCrossRepository mergeable reviewDecision additions deletions mergedAt statusCheckRollup{state}';
// When somebody last did something on it: a commit, a comment, a review or a force push. updatedAt moves on a label too.
const QUIET = ' timelineItems(last:1,itemTypes:[PULL_REQUEST_COMMIT,ISSUE_COMMENT,PULL_REQUEST_REVIEW,HEAD_REF_FORCE_PUSHED_EVENT]){nodes{... on PullRequestCommit{commit{committedDate}} ... on IssueComment{createdAt} ... on PullRequestReview{submittedAt} ... on HeadRefForcePushedEvent{createdAt}}}';
const newest = (states, n) => `states:${states},first:${n},orderBy:{field:UPDATED_AT,direction:DESC}`;
const queryOf = (n, wide) => `query(${Array.from({ length: n }, (_, i) => `$o${i}:String!,$n${i}:String!`).join(',')}){rateLimit{remaining resetAt}${wide ? ' viewer{login}' : ''} ${Array.from({ length: n }, (_, i) =>
  `r${i}:repository(owner:$o${i},name:$n${i}){nameWithOwner squashMergeAllowed mergeCommitAllowed rebaseMergeAllowed${wide ? ' defaultBranchRef{name target{... on Commit{history(first:30){nodes{oid parents(first:1){nodes{oid}} statusCheckRollup{state}}}}}}' : ''} `
  + `pullRequests(${newest('OPEN', OPEN)}){totalCount nodes{${ROW(wide)} ${PULL}${wide ? QUIET : ''}}} merged:pullRequests(${newest('MERGED', 20)}){nodes{${ROW()} ${PULL}}} closed:pullRequests(${newest('CLOSED', 10)}){nodes{${ROW()} ${PULL}}} `
  + `issues(${newest('OPEN', OPEN)}){totalCount nodes{${ROW(wide)} comments{totalCount}}}}`).join(' ')}}`;

const quietOf = (x) => { const e = x.timelineItems?.nodes?.[0]; return when(e?.commit?.committedDate ?? e?.submittedAt ?? e?.createdAt) ?? when(x.createdAt); };
const rowOf = (x, kind, wide) => ({ number: x.number, kind, title: text(x.title, 300), state: word(x.state) ?? 'OPEN',
  author: text(x.author?.login, 100), bot: x.author?.__typename === 'Bot', opened: when(x.createdAt), updated: when(x.updatedAt),
  ...(kind === 'issue' ? { comments: count(x.comments?.totalCount) } : {
    draft: !!x.isDraft, branch: text(x.headRefName, 255), base: text(x.baseRefName, 255), head: OID.test(x.headRefOid) ? x.headRefOid : null, cross: !!x.isCrossRepository,
    checks: word(x.statusCheckRollup?.state), mergeable: word(x.mergeable), review: word(x.reviewDecision),
    additions: count(x.additions), deletions: count(x.deletions), mergedAt: when(x.mergedAt) }),
  ...(wide && { labels: (x.labels?.nodes ?? []).map((l) => ({ name: text(l?.name, 100), color: /^[0-9a-f]{6}$/i.test(l?.color) ? l.color : null })),
    assignees: (x.assignees?.nodes ?? []).map((a) => text(a?.login, 100)), ...(kind === 'pull' && { quietAt: quietOf(x) }) }) });

// gh(args, { timeout }) -> { code, stdout, out } and why(result) -> 'missing' | 'signed-out' | 'error': git-actions.mjs's.
// changed(): something a page shows is different; changes counts them.
export function createGithubCache({ db, gh, why, changed = () => {}, now = () => Date.now() }) {
  // Number 0 is the repository itself: what is not one PR's or issue's. moved: when the row last changed. opened: when
  // somebody last opened it. view, diff: what they were shown then (diff's of: the head commit and base it is for).
  db.exec(`CREATE TABLE IF NOT EXISTS github_cache (repo TEXT NOT NULL, number INTEGER NOT NULL, data TEXT NOT NULL, moved INTEGER NOT NULL,
    opened INTEGER, view TEXT, diff TEXT, PRIMARY KEY (repo, number)) STRICT`);
  const sql = {
    linked: db.prepare("SELECT value FROM prefs WHERE key LIKE 'project-github:%'"),
    one: db.prepare('SELECT * FROM github_cache WHERE repo = ? AND number = ?'),
    all: db.prepare('SELECT number, data FROM github_cache WHERE repo = ? AND number > 0'),
    put: db.prepare('INSERT INTO github_cache (repo, number, data, moved) VALUES (?, ?, ?, ?) ON CONFLICT(repo, number) DO UPDATE SET data = excluded.data, moved = excluded.moved'),
    opened: db.prepare('UPDATE github_cache SET opened = ?, view = ? WHERE repo = ? AND number = ?'),
    diff: db.prepare('UPDATE github_cache SET diff = ? WHERE repo = ? AND number = ?'),
    old: db.prepare('SELECT number FROM github_cache WHERE repo = ? AND number > 0 AND max(coalesce(opened, 0), moved) < ?'),
    drop: db.prepare('DELETE FROM github_cache WHERE repo = ? AND number = ?'),
    repos: db.prepare('SELECT DISTINCT repo FROM github_cache'),
    forget: db.prepare('DELETE FROM github_cache WHERE repo = ?'),
  };
  let stopped = false, changes = 0, seenUntil = 0, timer = null, reading = null, after = null, startedAt = -Infinity, gap = PACE_MS, until = 0, low = false;
  const wides = new Map(); // repository -> its wide read in flight
  const lookups = new Map(), missing = new Map(); // repository#number -> lookup in flight / when confirmed absent
  const MISS_MS = 10 * 60_000, MISS_MAX = 500;
  // Reads overlap (a plain one, a wide one, a PR somebody opens) and may land in another order than they began: each
  // takes a number as it begins, and an answer never replaces what a later one said.
  let asked = 0;
  const readFrom = new Map(), openedFrom = new Map(); // repository -> its newest stored read; repository#number -> when it was last opened
  const older = (repo, began) => began < (readFrom.get(lc(repo)) ?? 0);
  const tell = () => { changes++; changed(); };
  const parse = (s) => { try { return JSON.parse(s); } catch { return null; } };
  // Linked repositories, each once however it is typed, by lower-case name -> the name as linked.
  const linked = () => new Map(stopped ? [] : sql.linked.all().map((r) => parse(r.value)?.repo).filter((r) => typeof r === 'string' && /^[^/]+\/[^/]+$/.test(r)).map((r) => [lc(r), r]));
  const factsOf = (repo) => parse(sql.one.get(lc(repo), 0)?.data);
  const all = (fn) => { db.exec('SAVEPOINT github_cache'); try { const r = fn(); db.exec('RELEASE github_cache'); return r; } catch (error) { db.exec('ROLLBACK TO github_cache'); db.exec('RELEASE github_cache'); throw error; } };

  // One GraphQL call: { data, error }. gh exits 1 when any one repository could not be read, with the others' answers, so
  // the answer is looked for whatever the exit. The limits it names set the pace of the next.
  async function ask(query, vars) {
    const r = await gh(['graphql', '-i', '-f', 'query=' + query, ...Object.entries(vars).flatMap(([k, v]) => [typeof v === 'number' ? '-F' : '-f', `${k}=${v}`])], { timeout: READ_TIMEOUT });
    const cut = /^HTTP\/\S+ /.test(r.stdout) ? /\r?\n\r?\n/.exec(r.stdout) : null, head = cut ? r.stdout.slice(0, cut.index) : '';
    const body = parse(cut ? r.stdout.slice(cut.index + cut[0].length) : r.stdout), t = now();
    const header = (name) => Number(new RegExp(`^${name}: *(\\d+)`, 'im').exec(head)?.[1] ?? NaN);
    const told = header('retry-after'), left = body?.data?.rateLimit?.remaining, reset = Date.parse(body?.data?.rateLimit?.resetAt);
    if (told > 0) until = t + told * 1000;
    else if (!body?.data && /rate limit|RATE_LIMITED|HTTP 429/i.test(r.out)) until = header('x-ratelimit-remaining') === 0 && header('x-ratelimit-reset') * 1000 > t ? header('x-ratelimit-reset') * 1000 : t + SLOW_MS;
    else if (Number.isInteger(left)) { low = left < LEFT.low; if (left < LEFT.stop) until = Number.isFinite(reset) ? reset : t + SLOW_MS; }
    return { data: body?.data && typeof body.data === 'object' ? body.data : null, error: body?.data ? 'error' : until > t ? 'limit' : why(r) };
  }

  // A repository's answer into its rows. An open one missing from a list GitHub returned was closed, merged, or is past the
  // newest OPEN: its state is no longer known, never guessed, and no list shows it. A wide answer older than what is kept
  // gives only what no plain read has: labels, assignees, when it was last touched, the default branch.
  function store(repo, x, wide, main, began) {
    const t = now(), key = lc(repo), was = factsOf(repo), late = older(repo, began), rows = new Map(sql.all.all(key).map((r) => [r.number, r.data]));
    if (late && !(wide && was)) return false;
    if (!late) readFrom.set(key, began);
    const nodes = (list) => (list?.nodes ?? []).filter((n) => Number.isInteger(n?.number) && n.number > 0);
    const listed = new Map([...[...nodes(x.closed), ...nodes(x.merged), ...nodes(x.pullRequests)].map((n) => [n.number, rowOf(n, 'pull', wide && n.labels)]), ...nodes(x.issues).map((n) => [n.number, rowOf(n, 'issue', wide)])]);
    const newer = (number) => late || (openedFrom.get(key + '#' + number) ?? 0) > began;
    let differs = false;
    const put = (number, row) => { const data = JSON.stringify(row); if (data !== rows.get(number)) { sql.put.run(key, number, data, t); differs = true; } };
    all(() => {
      for (const [number, row] of listed) {
        const old = parse(rows.get(number)), labels = row.labels ?? old?.labels ?? [], assignees = row.assignees ?? old?.assignees ?? [], quietAt = row.quietAt ?? old?.quietAt, more = { labels, assignees, ...(quietAt && { quietAt }) };
        if (!newer(number)) put(number, { ...row, ...more }); else if (old) put(number, { ...old, ...more });
      }
      const came = { pull: Array.isArray(x.pullRequests?.nodes), issue: Array.isArray(x.issues?.nodes) };
      for (const [number, data] of rows) { const row = parse(data); if (row?.state === 'OPEN' && came[row.kind] && !listed.has(number) && !newer(number)) put(number, { ...row, state: null }); }
      for (const { number } of sql.old.all(key, t - KEEP_DAYS)) if (!listed.has(number)) sql.drop.run(key, number);
      const { at, wideAt, ...same } = was ?? {};
      const facts = { ...(late ? same : { name: text(x.nameWithOwner, 200) || repo, totals: { pulls: count(x.pullRequests?.totalCount), issues: count(x.issues?.totalCount) }, error: null,
        methods: [x.squashMergeAllowed && 'squash', x.mergeCommitAllowed && 'merge', x.rebaseMergeAllowed && 'rebase'].filter(Boolean) }),
        ...(wide ? { me: main.me, main: main.main } : wideAt ? { me: was.me, main: was.main } : {}), wideError: wide ? null : was?.wideError ?? null };
      if (JSON.stringify(facts) !== JSON.stringify(same)) differs = true;
      sql.put.run(key, 0, JSON.stringify({ ...facts, at: late ? at : t, ...(wide ? { wideAt: t } : wideAt && { wideAt }) }), t);
    });
    return differs;
  }
  // Not read: what is kept stays, with why. A wide read's why is its own, so a good plain read does not hide it.
  function failed(repo, error, wide, began) {
    const was = factsOf(repo) ?? {}, why = wide ? 'wideError' : 'error';
    if (was[why] === error || (!wide && older(repo, began))) return false;
    sql.put.run(lc(repo), 0, JSON.stringify({ ...was, [why]: error }), now());
    return true;
  }
  const whyOf = (f, wide) => f?.error ?? (wide ? f?.wideError : null) ?? null;
  const take = (repo, x, error, began, wide, main) => linked().has(lc(repo)) && (x ? store(repo, x, wide, main, began) : failed(repo, error, wide, began)); // unlinked while GitHub answered: nothing is kept

  async function readAll() {
    startedAt = now();
    const repos = [...linked().values()];
    let differs = false, fine = true;
    for (let i = 0; i < repos.length; i += PER_CALL) {
      if (i && until > now()) break;
      const some = repos.slice(i, i + PER_CALL), began = ++asked;
      const { data, error } = await ask(queryOf(some.length), Object.fromEntries(some.flatMap((r, k) => { const [o, n] = r.split('/'); return [[`o${k}`, o], [`n${k}`, n]]; })));
      if (!data) fine = false;
      for (const [k, r] of some.entries()) differs = take(r, data?.[`r${k}`], error, began) || differs;
    }
    gap = fine ? PACE_MS : SLOW_MS;
    if (differs) tell();
  }
  const start = () => reading ??= readAll().catch((error) => { gap = SLOW_MS; console.error(JSON.stringify({ event: 'P9_GITHUB_READ_FAILED', error: String(error?.message).slice(0, 200) })); }).finally(() => { reading = null; arm(); });
  // A read, unless the newest one is younger than maxAge or GitHub's limits say to wait.
  const read = (maxAge = STALE_MS) => reading ?? (until > now() || now() - startedAt < (low ? Math.max(maxAge, SLOW_MS) : maxAge) || !linked().size ? Promise.resolve() : start());
  // After P9 changed something on GitHub: a read that starts after it. settled() waits for that one, so nothing shows the
  // state from before the change as the answer to it. wide: the repository whose labels or people changed, which only a wide read has.
  const wrote = (wide) => { const mine = after = ((wide ? wides.get(lc(wide)) : reading) ?? Promise.resolve()).then(() => until > now() ? undefined : wide ? readWide(wide, 0) : start()).finally(() => { if (after === mine) after = null; }); return mine; };

  function readWide(repo, maxAge = WIDE_MS) {
    const key = lc(repo);
    if (wides.has(key)) return wides.get(key);
    if (until > now() || now() - (factsOf(repo)?.wideAt ?? -Infinity) < (low ? Math.max(maxAge, 5 * SLOW_MS) : maxAge)) return Promise.resolve();
    const [o0, n0] = repo.split('/');
    const began = ++asked, job = (async () => {
      const { data, error } = await ask(queryOf(1, true), { o0, n0 }), x = data?.r0;
      const main = x && { me: text(data.viewer?.login, 100), main: await mainOf(x.defaultBranchRef, { o0, n0 }) };
      if (take(repo, x, error, began, true, main)) tell();
    })().catch(() => {}).finally(() => wides.delete(key));
    wides.set(key, job);
    return job;
  }

  // The default branch's checks: { branch, state ('green' | 'red' | null: nothing finished yet), running (a newer commit's
  // checks, or that one's, still going), failed (check names), since (the first failure after the last pass), least (no
  // pass was in reach, so it has been red longer) }. Read along first parents: a merged PR's own commits are not the
  // branch's. A cancelled check says nothing either way (a newer push cancels the older run).
  async function mainOf(ref, vars) {
    const nodes = (ref?.target?.history?.nodes ?? []).filter((c) => OID.test(c?.oid));
    if (!nodes.length) return null;
    const by = new Map(nodes.map((c) => [c.oid, c])), recent = [];
    let at = nodes[0], passed = false;
    for (; at && !passed && recent.length < 10; at = by.get(at.parents?.nodes?.[0]?.oid)) {
      const state = at.statusCheckRollup?.state;
      if (state === 'SUCCESS') passed = true; else if (state) recent.push({ oid: at.oid, state });
      by.delete(at.oid);
    }
    const bad = recent.some((c) => c.state !== 'EXPECTED') ? (await ask(
      `query($o0:String!,$n0:String!,${recent.map((_, i) => `$c${i}:GitObjectID!`).join(',')}){repository(owner:$o0,name:$n0){${recent.map((_, i) =>
        `c${i}:object(oid:$c${i}){... on Commit{statusCheckRollup{contexts(first:100){pageInfo{hasNextPage} nodes{... on CheckRun{name conclusion completedAt} ... on StatusContext{context state createdAt}}}}}}`).join(' ')}}}`,
      { ...vars, ...Object.fromEntries(recent.map((c, i) => [`c${i}`, c.oid])) })).data?.repository : null;
    for (const [i, c] of recent.entries()) {
      const list = bad?.[`c${i}`]?.statusCheckRollup?.contexts, checks = list?.nodes;
      const red = (checks ?? []).filter((k) => FAILED.has(k?.conclusion ?? k?.state));
      // The names could not be read, or not all of them and none that failed: the commit's own result.
      c.red = red.length > 0 || (!checks || !!list.pageInfo?.hasNextPage) && /^(FAILURE|ERROR)$/.test(c.state);
      c.failed = [...new Set(red.map((k) => text(k.name ?? k.context, 200)))].slice(0, 20);
      c.since = red.map((k) => when(k.completedAt ?? k.createdAt)).filter(Boolean).sort()[0] ?? null;
    }
    const reds = recent.filter((c) => c.red), red = reds[0], newer = red ? recent.slice(0, recent.indexOf(red) + 1) : recent;
    return { branch: text(ref.name, 255), state: red ? 'red' : passed ? 'green' : null, running: newer.some((c) => c.state === 'PENDING'),
      failed: red?.failed ?? [], since: reds.at(-1)?.since ?? null, least: !!red && !passed };
  }

  function arm() {
    clearTimeout(timer); timer = null;
    if (now() >= seenUntil || !linked().size) return;
    const pace = low ? SLOW_MS : gap;
    timer = setTimeout(() => { timer = null; if (now() < seenUntil) read(pace).finally(arm); }, Math.max(50, Math.max(startedAt + pace, until) - now()));
    timer.unref?.();
  }

  return {
    read, wrote, settled: () => after ?? Promise.resolve(), changes: () => changes,
    // A page is on screen now, as its live poll says (each is held up to 8 s, so SEEN_MS spans the next one).
    seen() { seenUntil = now() + SEEN_MS; if (!timer && !reading) arm(); },
    // What is kept of a repository, at once; read behind it when older than STALE_MS (wide: WIDE_MS). Waited for only when
    // nothing is kept yet, or fresh (Refresh): { at (when read), error, rows (newest change first), ... } or { error }.
    async list(repo, { wide, fresh } = {}) {
      await after;
      const has = () => { const f = factsOf(repo); return (wide ? f?.wideAt : f?.at) ? f : null; };
      const job = wide ? readWide(repo, fresh ? 0 : WIDE_MS) : read(fresh ? 0 : STALE_MS);
      if (fresh || !has()) await job;
      const f = has(), wait = until > now() ? 'limit' : null;
      if (!f) return { error: wait ?? whyOf(factsOf(repo), wide) ?? 'error' };
      const rows = sql.all.all(lc(repo)).map((r) => parse(r.data)).filter(Boolean).sort((a, b) => (a.updated ?? '') < (b.updated ?? '') ? 1 : (a.updated ?? '') > (b.updated ?? '') ? -1 : b.number - a.number);
      return { ...f, error: wait ?? whyOf(f, wide), age: Math.max(0, now() - (wide ? f.wideAt : f.at)), rows };
    },
    // A pull request's state ('open', 'closed' or 'merged') for P9's watch on a worker's (delegate.mjs), from a read no
    // older than STALE_MS; null when this reader does not know it.
    async state(repo, number) {
      if (!linked().has(lc(repo))) return null;
      await read();
      const f = factsOf(repo);
      if (!f?.at || f.error || now() - f.at > CARD_MS) return null;
      return parse(sql.one.get(lc(repo), Number(number))?.data)?.state?.toLowerCase() ?? null;
    },
    // The open PR from a branch of the repository itself (not a fork's of the same name): { name, methods, pull }. pull
    // null: it has none. null: not known here, as the repository is not linked, not read yet or not lately, or has more than are read.
    branch(repo, branch) {
      const f = factsOf(repo);
      if (!f?.at || f.error || until > now() || now() - f.at > CARD_MS || !linked().has(lc(repo))) return null;
      const pull = sql.all.all(lc(repo)).map((r) => parse(r.data)).filter((r) => r?.kind === 'pull' && r.state === 'OPEN' && !r.cross && r.branch === branch).sort((a, b) => b.number - a.number)[0] ?? null;
      return pull || f.totals.pulls <= OPEN ? { name: f.name, methods: f.methods, pull } : null;
    },
    // A PR or issue as it was last opened, with what was read of it since: its title, state and draft.
    kept(repo, number) {
      const row = sql.one.get(lc(repo), Number(number)), view = parse(row?.view);
      if (!view) return null;
      const { title, state, draft } = parse(row.data) ?? {};
      return { ...view, ...(state && { title: title || view.title, state, draft: !!draft }), age: Math.max(0, now() - row.opened) };
    },
    // Opened: view is what GitHub said, kept unless it is too big, and the newest word on its row. Only the reader lists
    // one as open: an open one it does not list may be past the newest OPEN, and would be in the lists until its next read.
    keep(repo, number, view) {
      if (!linked().has(lc(repo))) return;
      const key = lc(repo), n = Number(number), old = parse(sql.one.get(key, n)?.data), said = JSON.stringify(view);
      const row = { ...(old ?? { number: n, kind: view.kind, author: view.author, opened: view.opened, updated: view.updated, labels: [], assignees: [] }), title: view.title.slice(0, 300), state: view.state === 'OPEN' && old?.state !== 'OPEN' ? null : view.state,
        ...(view.kind === 'pull' && { draft: view.draft, head: view.head ?? old?.head ?? null }) };
      const differs = JSON.stringify(row) !== JSON.stringify(old);
      openedFrom.set(key + '#' + n, ++asked);
      all(() => { if (differs) sql.put.run(key, n, JSON.stringify(row), now()); sql.opened.run(now(), said.length > KEEP_MAX ? null : said, key, n); });
      if (differs && old) tell();
    },
    // Its diff, kept for one head commit into one base (of).
    diff(repo, number, of) { const d = parse(sql.one.get(lc(repo), Number(number))?.diff); return d && of && d.of === of ? d.body : null; },
    keepDiff(repo, number, of, body) { const d = JSON.stringify({ of, body }); if (d.length <= KEEP_MAX) sql.diff.run(d, lc(repo), Number(number)); },
    // One cached PR or issue by number (null if absent or its state is unknown).
    one(repo, number) {
      const row = parse(sql.one.get(lc(repo), Number(number))?.data);
      return row && row.state ? row : null;
    },
    // Look up a single PR or issue once when the cache lacks it: cached hits return at once, confirmed misses stay
    // quiet for MISS_MS, and concurrent callers share one GraphQL read.
    async lookup(repo, number) {
      const n = Number(number);
      if (!Number.isInteger(n) || n <= 0 || n > 2147483647 || !linked().has(lc(repo))) return null;
      const hit = parse(sql.one.get(lc(repo), n)?.data);
      if (hit && hit.state) return hit;
      const key = lc(repo) + '#' + n, t = now();
      if (t - (missing.get(key) ?? -Infinity) < MISS_MS) return null;
      if (lookups.has(key)) return lookups.get(key);
      if (until > t) return null;
      const [o, name] = repo.split('/');
      const q = `query($o:String!,$n:String!,$num:Int!){rateLimit{remaining resetAt} repository(owner:$o,name:$n){issueOrPullRequest(number:$num){__typename ... on PullRequest{${ROW()} ${PULL}} ... on Issue{${ROW()} state comments{totalCount}}}}}`;
      const job = (async () => {
        const { data } = await ask(q, { o, n: name, num: n });
        if (!linked().has(lc(repo)) || !data) return null;
        const item = data.repository?.issueOrPullRequest;
        if (!item?.number) {
          if (data.repository) {
            missing.set(key, now());
            if (missing.size > MISS_MAX) missing.delete(missing.keys().next().value);
          }
          return null;
        }
        const kind = item.__typename === 'PullRequest' ? 'pull' : 'issue';
        const row = { ...rowOf(item, kind, false), labels: [], assignees: [] };
        const old = parse(sql.one.get(lc(repo), n)?.data);
        // Only the bulk reader lists an item as OPEN; an open item past OPEN=100 is returned without writing OPEN.
        if (row.state !== 'OPEN' || old?.state === 'OPEN') {
          sql.put.run(lc(repo), n, JSON.stringify(row), now());
          tell();
        }
        missing.delete(key);
        return row;
      })().catch(() => null).finally(() => lookups.delete(key));
      lookups.set(key, job);
      return job;
    },
    // The links changed: an unlinked repository's rows go now, and a new one is read.
    relinked() {
      const links = linked();
      for (const { repo } of sql.repos.all()) if (!links.has(repo)) sql.forget.run(repo);
      missing.clear();
      if (now() < seenUntil && [...links.values()].some((r) => !factsOf(r))) void wrote();
    },
    stop() { stopped = true; clearTimeout(timer); }, // the daemon is closing: an answer still to come is dropped
  };
}
