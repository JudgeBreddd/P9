// The Checks tab's own read, a check's log, and Run again (SECURITY.md § Pull request checks), as the signed-in gh
// account. The signed-in user's own routes only: no agent tool reaches this file (test/pr-review.test.mjs), and it is
// given no chat, so nothing here can tell one anything. A log is written by others: it leaves here as plain text.
import { stillAuthorized } from './authority.mjs';
import { ghApi, ghWhy, LIMITS } from './git-actions.mjs';
import { refusedOutright, said } from './pr-review.mjs';

// What is shown of a log, newest first: a step's lines, the whole log's, their characters, one line's, the errors marked;
// ROOM: the characters read for that, with the times and colour codes that are taken out; LONG: of them, one line's.
const STEP_LINES = 2000, ALL_LINES = 50_000, WHOLE = 2_000_000, LINE = 2000, ERRORS = 500, ROOM = 2 * WHOLE, LONG = 100_000;
// What GitHub runs again: a check waiting for an approval (ACTION_REQUIRED) is not a failed one.
const FAILED = new Set(['FAILURE', 'TIMED_OUT', 'CANCELLED', 'STARTUP_FAILURE']);
const READ = `query($o:String!,$n:String!,$k:Int!){repository(owner:$o,name:$n){pullRequest(number:$k){headRefOid all:commits(last:100){nodes{commit{oid}}}
  head:commits(last:1){nodes{commit{statusCheckRollup{contexts(first:100){totalCount nodes{... on CheckRun{name databaseId status conclusion detailsUrl startedAt completedAt checkSuite{app{slug} workflowRun{databaseId}}}
    ... on StatusContext{context state targetUrl}}}}}}}}}}`;

const refuse = (status, error, more = {}) => ({ status, error, ...more });
const number = (v) => Number.isSafeInteger(v) && v > 0 ? v : null;
const word = (v) => typeof v === 'string' && /^[A-Z_]{1,40}$/.test(v) ? v : null;
const webUrl = (v) => typeof v === 'string' && /^https:\/\//.test(v) ? v : null;
const took = (c) => { const t = Date.parse(c.completedAt) - Date.parse(c.startedAt); return t >= 0 ? Math.round(t / 1000) : null; };
const name200 = (v) => String(v ?? '').replace(CODES, '').slice(0, 200);
// job and run: only a GitHub Actions job has a log and a Run again here. A report an action posted has another address.
const check = (c) => ({ name: name200(c.name ?? c.context), state: word(c.conclusion ?? c.state ?? c.status) ?? 'PENDING', url: webUrl(c.detailsUrl ?? c.targetUrl), seconds: took(c),
  ...(c.checkSuite?.app?.slug === 'github-actions' && /\/actions\/runs\/\d+\/job\/\d+/.test(c.detailsUrl) && number(c.databaseId) && number(c.checkSuite.workflowRun?.databaseId) && { job: c.databaseId, run: c.checkSuite.workflowRun.databaseId }) });

// Colour codes, other terminal commands, control characters and the ones that reorder text on screen; then each line's
// time and the runner's own marks. errors: the lines that look like one, by their place.
// eslint-disable-next-line no-control-regex
const CODES = /\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b\r\n]*(?:\x07|\x1b\\)?|\x1b[ -/]+[0-~]|\x1b[@-_]?|[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g;
const WRONG = /^##\[error\]|^\s*(?:error\b.*:|not ok \d|✖|✗|✘|FAIL(?:ED)?\b|npm ERR!)|\b(?:[A-Z]\w*)?Error:|\berror TS\d/;
const MARK = { error: 'Error: ', warning: 'Warning: ' };
export function plain(raw, whole) {
  // Only the end that can be shown is cleaned; of the rest, the line breaks are counted.
  raw = raw.trimEnd();
  const kept = [];
  let start = raw.length + 1, before = 0;
  for (let n = whole ? ALL_LINES : STEP_LINES, room = ROOM; n > 0 && room > 0 && start > 0; n--) {
    const end = start - 1;
    start = end > 0 ? raw.lastIndexOf('\n', end - 1) + 1 : 0;
    room -= kept[kept.push(raw.slice(start, Math.min(end, start + LONG))) - 1].length + 1;
  }
  for (let i = 0; i < start; i++) if (raw.charCodeAt(i) === 10) before++;
  let lines = kept.reverse().join('\n').replace(CODES, '').split(/\r*\n|\r+/).map((l) => l.replace(/^\d{4}-\d\d-\d\dT[\d:.]+Z ?/, '')).filter((l) => l !== '##[endgroup]');
  while (lines.length && !lines.at(-1).trim()) lines.pop();
  const total = lines.length;
  lines = lines.slice(whole ? -ALL_LINES : -STEP_LINES); // a lone carriage return ends a line too
  lines = lines.map((l) => l.length > LINE ? l.slice(0, LINE) + ' … (long line cut)' : l);
  let from = lines.length;
  for (let size = 0; from > 0 && (size += lines[from - 1].length + 1) <= WHOLE; from--);
  lines = lines.slice(from);
  const errors = lines.flatMap((l, i) => WRONG.test(l) ? [i] : []).slice(0, ERRORS);
  return { text: lines.map((l) => l.replace(/^##\[(\w+)\]/, (_, m) => MARK[m] ?? '')).join('\n'), errors, left: before + total - lines.length };
}

// linkedRepo: git-actions' (a chat's or a project's ID).
export function createPrChecks({ linkedRepo }) {
  const busy = new Set(); // one Run again at a time on one pull request
  const api = (args, more) => ghApi(args, { timeout: LIMITS.prMs, ...more });

  async function look(id, n) {
    if (!/^[1-9][0-9]{0,9}$/.test(n) || Number(n) > 2147483647) return refuse(400, 'bad-pr');
    const repo = linkedRepo(id);
    if (repo === undefined) return refuse(404, 'not-found');
    if (!repo) return refuse(409, 'github-not-linked');
    const [o, name] = repo.split('/');
    const x = await api(['graphql', '--input', '-'], { input: JSON.stringify({ query: READ, variables: { o, n: name, k: Number(n) } }) });
    if (linkedRepo(id) !== repo) return refuse(409, 'github-link-changed');
    if (x.code !== 0) return /Could not resolve to an? /i.test(x.out) ? refuse(404, 'github-reference-unavailable') : refuse(502, 'gh-' + ghWhy(x));
    try {
      const p = JSON.parse(x.stdout).data.repository.pullRequest, all = p.head.nodes[0]?.commit.statusCheckRollup?.contexts;
      if (!/^[0-9a-f]{40,64}$/.test(p.headRefOid)) return refuse(502, 'gh-error');
      return { repo, head: p.headRefOid, commits: new Set(p.all.nodes.map((c) => c.commit.oid)), checks: (all?.nodes ?? []).filter(Boolean).map(check), total: all?.totalCount ?? 0 };
    } catch { return refuse(502, 'gh-error'); }
  }

  async function read(id, n) {
    const at = await look(id, n); if (at.error) return at;
    return { status: 200, repo: at.repo, number: Number(n), head: at.head, checks: at.checks, missing: Math.max(0, at.total - at.checks.length) };
  }

  // A failed check's first failed step, or the whole log (whole, or no step failed).
  async function log(id, n, job, whole) {
    if (!/^[1-9][0-9]{0,15}$/.test(job)) return refuse(400, 'request-refused');
    const at = await look(id, n); if (at.error) return at;
    const route = `repos/${at.repo}/actions/jobs/${job}`, x = await api([route]);
    if (x.code !== 0) return /HTTP 404\b/.test(x.out) ? refuse(404, 'check-gone') : refuse(502, 'gh-' + ghWhy(x));
    let j; try { j = JSON.parse(x.stdout); } catch { return refuse(502, 'gh-error'); }
    // Of this pull request: one of its checks now, or an earlier run's on one of its commits.
    if (!at.checks.some((c) => String(c.job) === job) && !at.commits.has(j.head_sha)) return refuse(409, 'not-in-this-one');
    if (j.status !== 'completed') return refuse(409, 'check-running');
    if (j.conclusion === 'skipped') return refuse(409, 'check-skipped');
    const bad = (Array.isArray(j.steps) ? j.steps : []).find((s) => ['failure', 'timed_out', 'cancelled'].includes(s?.conclusion) && number(s.number));
    let step = whole ? null : bad ?? null, y = step && await api([`${route}/steps/${step.number}/logs`]);
    if (y?.code !== 0) { step = null; y = await api([`${route}/logs`]); } // a step without a log of its own
    if (linkedRepo(id) !== at.repo) return refuse(409, 'github-link-changed');
    // run() stops a command at 16 MB of output.
    if (y.code !== 0) return Buffer.byteLength(y.stdout) > 15e6 ? refuse(409, 'log-too-long') : /HTTP 4(?:04|10)\b/.test(y.out) ? refuse(404, 'log-gone') : refuse(502, 'gh-' + ghWhy(y));
    return { status: 200, job: Number(job), step: step ? name200(step.name) : null, ...plain(y.stdout, whole) };
  }

  // One body, with head (the commit the view showed) and repo in each: { act: 'again', job } | { act: 'again-failed' }.
  async function act(id, n, body) {
    const b = Object(body);
    if (!['again', 'again-failed'].includes(b.act) || typeof b.repo !== 'string' || typeof b.head !== 'string' || (b.act === 'again' && !number(b.job))) return refuse(400, 'request-refused');
    const slot = `${b.repo}#${n}`;
    if (busy.has(slot)) return refuse(409, 'busy');
    busy.add(slot);
    try { return await go(id, n, b); } finally { busy.delete(slot); }
  }

  async function go(id, n, b) {
    const at = await look(id, n); if (at.error) return at;
    if (at.repo !== b.repo) return refuse(409, 'github-link-changed');
    if (at.head !== b.head) return refuse(409, 'pr-moved');
    const failed = at.checks.filter((c) => c.job && FAILED.has(c.state));
    if (b.act === 'again') {
      // Only the newest run of a check is in GitHub's list, so an old press never runs an old one.
      const c = failed.find((x) => x.job === b.job);
      return c ? await again(id, at.repo, c.run, `jobs/${c.job}/rerun`) ?? { status: 200, ok: true } : refuse(409, 'check-not-failed');
    }
    if (!failed.length) return refuse(409, 'check-not-failed');
    const started = [], refused = [];
    for (const run of new Set(failed.map((c) => c.run))) {
      const no = await again(id, at.repo, run, `runs/${run}/rerun-failed-jobs`), of = failed.filter((c) => c.run === run);
      if (!no) started.push(...of.map((c) => c.job));
      else if (!started.length && !refused.length && no.error !== 'github-refused') return no;
      else refused.push({ names: of.map((c) => c.name), error: no.error, output: no.output ?? '' });
    }
    const unknown = refused.find((r) => r.error !== 'github-refused');
    return started.length ? { status: 200, ok: true, started, refused } : unknown ? refuse(502, unknown.error, { output: unknown.output }) : refuse(409, 'github-refused', { output: refused.map((r) => r.output).filter(Boolean).join(' ') });
  }

  // null once GitHub started it, or { status, error }.
  async function again(id, repo, run, route) {
    const attempt = async () => { const x = await api([`repos/${repo}/actions/runs/${run}`]); try { return x.code === 0 ? number(JSON.parse(x.stdout).run_attempt) : null; } catch { return null; } };
    const before = await attempt();
    stillAuthorized();
    if (linkedRepo(id) !== repo) return refuse(409, 'github-link-changed');
    const x = await api(['-X', 'POST', `repos/${repo}/actions/${route}`]);
    if (x.code === 0) return null;
    if (refusedOutright(x)) return refuse(409, 'github-refused', { output: said(x) });
    if (['missing', 'signed-out'].includes(ghWhy(x))) return refuse(502, 'gh-' + ghWhy(x));
    // No clear answer: it may have started, so GitHub is asked again before anything is said.
    const after = await attempt();
    return before && after > before ? null : refuse(502, 'again-unknown', { output: said(x) });
  }

  return { read, log, act };
}
