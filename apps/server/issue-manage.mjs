// Issues from the GitHub page (SECURITY.md § Issues): a new one, and on one that is there its title and text, labels,
// people, close and reopen, as the signed-in gh account. The signed-in user's own routes only: no agent tool reaches
// this file (test/issue-manage.test.mjs). It is given no chat, so nothing an issue says can reach one from here.
import { createHash } from 'node:crypto';
import { stillAuthorized } from './authority.mjs';
import { ghApi, ghWhy, LIMITS } from './git-actions.mjs';
import { refusedOutright, said, words } from './pr-review.mjs';

const LOGIN = /^[A-Za-z0-9][\w-]{0,99}(\[bot\])?$/, MAX_TITLE = 256, MAX_TEXT = 65_536; // both GitHub's own limits
const REASONS = ['COMPLETED', 'NOT_PLANNED'], SAME_MS = 10 * 60_000, MAX_PICKS = 100;
// ponytail: the first 100 labels and people a repository offers, as on a pull request; more needs a search box.
const OFFERS = 'viewerPermission labels(first:100,orderBy:{field:NAME,direction:ASC}){nodes{name color}} assignableUsers(first:100){nodes{login}}';
const ISSUE = `query($o:String!,$n:String!,$k:Int!){viewer{login} repository(owner:$o,name:$n){${OFFERS} on:issueOrPullRequest(number:$k){kind:__typename
  ... on Issue{id title body state stateReason viewerCanUpdate viewerCanLabel viewerCanAssign viewerCanClose viewerCanReopen labels(first:100){nodes{name color}} assignees(first:100){nodes{login}}}}}}`;
const FRESH = `query($o:String!,$n:String!){viewer{login} repository(owner:$o,name:$n){visibility hasIssuesEnabled isArchived isBlankIssuesEnabled ${OFFERS}
  issueTemplates{name title body labels(first:20){nodes{name}} assignees(first:20){nodes{login}}}
  forms:object(expression:"HEAD:.github/ISSUE_TEMPLATE"){... on Tree{entries{name object{... on Blob{text}}}}}}}`;
// What a send needs, with the account's newest issues: the same one sent twice, or one whose answer never came, is there.
const BEFORE = `query($o:String!,$n:String!,$a:String!){viewer{login} repository(owner:$o,name:$n){visibility hasIssuesEnabled isArchived ${OFFERS}
  mine:issues(first:20,orderBy:{field:CREATED_AT,direction:DESC},filterBy:{createdBy:$a}){nodes{number title body state createdAt}}}}`;
const CLOSE = 'mutation($i:ID!,$r:IssueClosedStateReason!){closeIssue(input:{issueId:$i,stateReason:$r}){issue{id}}}';
const REOPEN = 'mutation($i:ID!){reopenIssue(input:{issueId:$i}){issue{id}}}';

const refuse = (status, error, more = {}) => ({ status, error, ...more });
const nodes = (list) => (list?.nodes ?? []).filter(Boolean);
const labelsOf = (list) => nodes(list).map((l) => ({ name: String(l.name).slice(0, 100), color: /^[0-9a-f]{6}$/i.test(l.color) ? l.color : null }));
const logins = (list) => nodes(list).map((u) => u.login).filter((l) => LOGIN.test(l));
const lc = (s) => String(s).toLowerCase();
const has = (list, name) => list.some((x) => lc(x) === lc(name));
const hash = (...parts) => createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, 32);
const triages = (r) => ['ADMIN', 'MAINTAIN', 'WRITE', 'TRIAGE'].includes(r.viewerPermission);
const choicesOf = (r) => ({ labels: labelsOf(r.labels), people: logins(r.assignableUsers) });
const isTitle = (v) => typeof v === 'string' && !!v.trim() && v.length <= MAX_TITLE && !/[\r\n]/.test(v);
const isText = (v) => typeof v === 'string' && v.length <= MAX_TEXT;
const isNames = (v, ok) => Array.isArray(v) && v.length <= MAX_PICKS && v.every((x) => typeof x === 'string' && x && x.length <= 100 && ok(x));
// A form's own name, from its file (.yml): the file's name when it says none. config.yml is no form.
const formOf = (e) => { const said = /^name:(.*)$/m.exec(String(e.object?.text ?? ''))?.[1].trim().replace(/^(['"])(.*)\1$/, '$2'); return { file: e.name, name: (said || e.name).slice(0, 100) }; };

// linkedRepo: git-actions' (a chat's or a project's ID). wrote(repo): GitHub changed, read its list again (github-cache.mjs).
export function createIssueManage({ linkedRepo, wrote = () => {} }) {
  const busy = new Set(); // one act per issue at a time
  const making = new Map(); // a new issue on its way: a second press waits for the first one's answer
  const rest = (args, body) => ghApi([...args, '--input', '-'], { input: body === undefined ? '' : JSON.stringify(body), timeout: LIMITS.prMs });
  const graphql = (query, variables) => ghApi(['graphql', '--input', '-'], { input: JSON.stringify({ query, variables }), timeout: LIMITS.prMs });

  function place(id) {
    const repo = linkedRepo(id);
    if (repo === undefined) return refuse(404, 'not-found');
    if (!repo) return refuse(409, 'github-not-linked');
    const [o, n] = repo.split('/');
    return { repo, vars: { o, n } };
  }
  // { account, r (the repository), ... }, or { status, error }. What GitHub answered counts even with one part missing.
  async function ask(id, at, query, vars) {
    const x = await graphql(query, { ...at.vars, ...vars });
    if (linkedRepo(id) !== at.repo) return refuse(409, 'github-link-changed');
    let data = null; try { data = JSON.parse(x.stdout).data; } catch {}
    const r = data?.repository;
    if (data?.viewer?.login && r && (r.on || !('on' in r))) return { account: data.viewer.login, r };
    return /Could not resolve to an? /i.test(x.out) ? refuse(404, 'github-reference-unavailable') : refuse(502, 'gh-' + ghWhy(x));
  }

  async function issue(id, at, number) {
    const got = await ask(id, at, ISSUE, { k: number }); if (got.error) return got;
    const { account, r } = got, p = r.on;
    if (p.kind !== 'Issue' || !p.id) return refuse(409, 'not-an-issue');
    const title = String(p.title ?? ''), text = String(p.body ?? '');
    return { id: p.id, account, title, text, version: hash(title, text), state: p.state, reason: p.stateReason ?? null, labels: labelsOf(p.labels), assignees: logins(p.assignees), choices: choicesOf(r),
      can: { edit: !!p.viewerCanUpdate, label: !!p.viewerCanLabel, assign: !!p.viewerCanAssign, close: !!p.viewerCanClose, reopen: !!p.viewerCanReopen } };
  }

  // number 'new': what the New issue box needs. Templates are the repository's Markdown ones; a form (.yml) opens on GitHub.
  async function read(id, number) {
    const at = place(id); if (at.error) return at;
    if (number === 'new') {
      const got = await ask(id, at, FRESH); if (got.error) return got;
      const { account, r } = got, triage = triages(r);
      return { status: 200, repo: at.repo, account, visibility: String(r.visibility ?? ''), enabled: !!r.hasIssuesEnabled && !r.isArchived, blank: r.isBlankIssuesEnabled !== false, triage, choices: triage ? choicesOf(r) : { labels: [], people: [] },
        templates: (r.issueTemplates ?? []).filter(Boolean).slice(0, 50).map((t) => ({ name: String(t.name ?? '').slice(0, 100), title: String(t.title ?? '').slice(0, MAX_TITLE), text: String(t.body ?? '').slice(0, MAX_TEXT), labels: labelsOf(t.labels).map((l) => l.name), assignees: logins(t.assignees) })),
        forms: (r.forms?.entries ?? []).filter((e) => /\.ya?ml$/i.test(e?.name) && !/^config\.ya?ml$/i.test(e.name)).slice(0, 50).map(formOf) };
    }
    if (!numberOk(number)) return refuse(400, 'bad-pr');
    const p = await issue(id, at, Number(number)); if (p.error) return p;
    const { id: _, ...shown } = p;
    return { status: 200, repo: at.repo, number: Number(number), ...shown };
  }
  const numberOk = (number) => /^[1-9][0-9]{0,9}$/.test(number) && Number(number) <= 2147483647;

  // Each answers what to send and how to tell that it is so already (holds), or a refusal.
  const ACTS = {
    // A label must be one the repository has: GitHub would make an unknown one.
    label: (p, b, at) => !p.can.label ? refuse(409, 'not-allowed') : b.on && !has(p.choices.labels.map((l) => l.name), b.name) && !has(p.labels.map((l) => l.name), b.name) ? refuse(409, 'not-offered')
      : { holds: (now) => has(now.labels.map((l) => l.name), b.name) === b.on, send: () => b.on ? rest(['--method', 'POST', `${at}/labels`], { labels: [b.name] }) : rest(['--method', 'DELETE', `${at}/labels/${encodeURIComponent(b.name)}`]) },
    assignee: (p, b, at) => !p.can.assign ? refuse(409, 'not-allowed') : b.on && !has(p.choices.people, b.name) && !has(p.assignees, b.name) ? refuse(409, 'not-offered')
      : { holds: (now) => has(now.assignees, b.name) === b.on, send: () => rest(['--method', b.on ? 'POST' : 'DELETE', `${at}/assignees`], { assignees: [b.name] }) },
    // Only what changed is sent. ponytail: a change on GitHub between this read and the send is written over; GitHub's
    // edit takes no version to refuse it with.
    edit: (p, b, at) => {
      const holds = (now) => (b.title === undefined || now.title === b.title.trim()) && (b.text === undefined || words(now.text) === words(b.text));
      if (!p.can.edit) return refuse(409, 'not-allowed');
      return !holds(p) && p.version !== b.version ? refuse(409, 'issue-changed')
        : { holds, send: () => rest(['--method', 'PATCH', at], { ...(b.title !== undefined && b.title.trim() !== p.title && { title: b.title.trim() }), ...(b.text !== undefined && words(b.text) !== words(p.text) && { body: b.text }) }) };
    },
    close: (p, b) => ({ holds: (now) => now.state === 'CLOSED', ...(p.state === 'OPEN' && !p.can.close && refuse(409, 'not-allowed')), ask: { reason: b.reason }, send: () => graphql(CLOSE, { i: p.id, r: b.reason }) }),
    reopen: (p) => ({ holds: (now) => now.state === 'OPEN', ...(p.state !== 'OPEN' && !p.can.reopen && refuse(409, 'not-allowed')), send: () => graphql(REOPEN, { i: p.id }) }),
  };

  // One body, with account (the one the view named) and repo in each. On an issue: { act: 'label' | 'assignee', name, on } |
  // { act: 'edit', version (of what was shown), title?, text? } | { act: 'close', reason, confirm? } | { act: 'reopen' }.
  // On 'new': { act: 'create', visibility (as shown), title, text, labels, assignees }.
  async function act(id, number, body) {
    const b = Object(body), bad = () => refuse(400, 'request-refused');
    if (typeof b.repo !== 'string' || typeof b.account !== 'string' || !LOGIN.test(b.account)) return bad();
    if (number === 'new') {
      if (b.act !== 'create' || typeof b.visibility !== 'string' || !isText(b.text) || !isNames(b.labels, () => true) || !isNames(b.assignees, (l) => LOGIN.test(l))) return bad();
      if (!isTitle(b.title)) return refuse(400, 'title-needed');
    } else {
      if (!numberOk(number)) return refuse(400, 'bad-pr');
      if (!Object.hasOwn(ACTS, b.act) || (b.confirm !== undefined && typeof b.confirm !== 'string') || (b.act === 'close' && !REASONS.includes(b.reason))) return bad();
      if (['label', 'assignee'].includes(b.act) && (typeof b.on !== 'boolean' || !isNames([b.name], (n) => b.act === 'label' || LOGIN.test(n)))) return bad();
      if (b.act === 'edit' && (typeof b.version !== 'string' || (b.title === undefined && b.text === undefined) || (b.text !== undefined && !isText(b.text)))) return bad();
      if (b.act === 'edit' && b.title !== undefined && !isTitle(b.title)) return refuse(400, 'title-needed');
    }
    const at = place(id); if (at.error) return at;
    if (lc(at.repo) !== lc(b.repo)) return refuse(409, 'github-link-changed');
    if (number === 'new') {
      const slot = hash(lc(at.repo), b.account, b.title.trim(), words(b.text)), first = making.get(slot);
      if (first) return first;
      const job = create(id, at, b).finally(() => making.delete(slot));
      making.set(slot, job);
      return job;
    }
    const slot = `${lc(at.repo)}#${number}`;
    if (busy.has(slot)) return refuse(409, 'busy');
    busy.add(slot);
    try { return await change(id, at, Number(number), b); } finally { busy.delete(slot); }
  }

  async function change(id, at, n, b) {
    const p = await issue(id, at, n); if (p.error) return p;
    if (p.account !== b.account) return refuse(409, 'account-changed', { account: p.account });
    const todo = ACTS[b.act](p, b, `repos/${at.repo}/issues/${n}`);
    if (todo.error) return todo;
    if (todo.holds(p)) return { status: 200, done: b.act, already: true };
    if (todo.ask) {
      const shown = { act: b.act, account: p.account, repo: at.repo, number: n, ...todo.ask }, token = hash(shown);
      if (b.confirm !== token) return refuse(409, 'confirm-issue', { ...shown, title: p.title, token });
    }
    stillAuthorized();
    if (linkedRepo(id) !== at.repo) return refuse(409, 'github-link-changed');
    const x = await todo.send();
    if (x.code !== 0 && ['missing', 'signed-out'].includes(ghWhy(x))) return refuse(502, 'gh-' + ghWhy(x));
    void wrote(at.repo);
    if (x.code !== 0) {
      if (refusedOutright(x)) return refuse(409, 'github-refused', { output: said(x) });
      // Cut off: it may have landed, so GitHub is read again before anything is said.
      const now = await issue(id, at, n);
      return !now.error && todo.holds(now) ? { status: 200, done: b.act } : refuse(502, 'act-unknown', { output: said(x) });
    }
    if (b.act === 'assignee' && b.on) {
      let got = []; try { got = JSON.parse(x.stdout).assignees.map((a) => a.login); } catch {}
      if (!has(got, b.name)) return refuse(409, 'not-assigned'); // GitHub leaves out one it cannot assign and says nothing
    }
    return { status: 200, done: b.act };
  }

  async function create(id, at, b) {
    const title = b.title.trim();
    // Without the whole list of newest issues nothing can say that this one is not there yet.
    const look = async () => { const s = await ask(id, at, BEFORE, { a: b.account }), list = s.r?.mine?.nodes; return s.error || (Array.isArray(list) && list.every(Boolean)) ? s : refuse(502, 'newest-unknown'); };
    const before = await look(); if (before.error) return before;
    const { account, r } = before;
    if (account !== b.account) return refuse(409, 'account-changed', { account });
    if (!r.hasIssuesEnabled || r.isArchived) return refuse(409, 'issues-off');
    if (r.visibility !== b.visibility) return refuse(409, 'visibility-changed');
    const offers = choicesOf(r), wants = b.labels.length || b.assignees.length;
    if (wants && !triages(r)) return refuse(409, 'not-allowed');
    if (b.labels.some((l) => !has(offers.labels.map((x) => x.name), l)) || b.assignees.some((l) => !has(offers.people, l))) return refuse(409, 'not-offered');
    const same = (s) => nodes(s.r.mine).filter((i) => String(i.title).trim() === title && words(i.body) === words(b.text));
    const made = (number, more) => ({ status: 200, done: 'create', number, ...more });
    // Sent already (another window, or a press after an answer that never came): that one, not a second. One closed since
    // was seen by somebody, so the same words again are meant.
    const twin = same(before).find((i) => i.state !== 'CLOSED' && Math.abs(Date.now() - Date.parse(i.createdAt)) < SAME_MS);
    if (twin) return made(twin.number, { already: true });
    stillAuthorized();
    if (linkedRepo(id) !== at.repo) return refuse(409, 'github-link-changed');
    const x = await rest(['--method', 'POST', `repos/${at.repo}/issues`], { title, body: b.text, ...(b.labels.length && { labels: b.labels }), ...(b.assignees.length && { assignees: b.assignees }) });
    if (x.code !== 0 && ['missing', 'signed-out'].includes(ghWhy(x))) return refuse(502, 'gh-' + ghWhy(x));
    if (x.code !== 0 && refusedOutright(x)) return refuse(409, 'github-refused', { output: said(x) });
    void wrote(at.repo);
    let got = null; try { got = JSON.parse(x.stdout); } catch {}
    if (x.code === 0 && Number.isSafeInteger(got?.number)) {
      const on = (got.labels ?? []).map((l) => l?.name ?? l), who = (got.assignees ?? []).map((a) => a?.login);
      const left = [...b.labels.filter((l) => !has(on, l)), ...b.assignees.filter((l) => !has(who, l))]; // GitHub leaves out what it cannot set and says nothing
      return made(got.number, left.length ? { left } : {});
    }
    // No clear answer: it is looked for before anything is said, so nobody sends a second one for want of an answer.
    const after = await look(), had = new Set(same(before).map((i) => i.number)), mine = !after.error && same(after).find((i) => !had.has(i.number));
    return mine ? made(mine.number) : refuse(502, 'post-unknown');
  }

  return { read, act };
}
