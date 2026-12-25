// Managing a pull request from its view (SECURITY.md § Managing a pull request): labels, assignees, reviewers, draft or
// ready, close and reopen, Update branch, and Continue, which wakes the chat it belongs to. The signed-in user's own
// routes only: no agent tool reaches this file (test/pr-manage.test.mjs). Of what a PR says, only its number, link,
// check result, commenters' logins and commit go into a message, never its title or text.
import { createHash } from 'node:crypto';
import { stillAuthorized } from './authority.mjs';
import { ghApi, ghWhy, LIMITS } from './git-actions.mjs';
import { refusedOutright, said } from './pr-review.mjs';

const OID = /^[0-9a-f]{40,64}$/, LOGIN = /^[A-Za-z0-9][\w-]{0,99}(\[bot\])?$/, MAX_TEXT = 20_000;
const METHODS = { MERGE: 'merge', REBASE: 'rebase' };
// refs/pull/N/head is the PR's head commit in this repository, a fork's too. ponytail: the first 100 labels and people a
// repository offers; more needs a search box.
const QUERY = `query($o:String!,$n:String!,$k:Int!,$h:String!){viewer{login} repository(owner:$o,name:$n){viewerPermission labels(first:100,orderBy:{field:NAME,direction:ASC}){nodes{name color}} assignableUsers(first:100){nodes{login}}
  pullRequest(number:$k){id title state isDraft headRefOid headRefName baseRefName isCrossRepository mergeable author{login} viewerCanUpdate viewerCanClose viewerCanReopen viewerCanUpdateBranch statusCheckRollup{state}
  baseRef{compare(headRef:$h){aheadBy behindBy}} labels(first:100){nodes{name color}} assignees(first:100){nodes{login}} reviewRequests(first:100){nodes{requestedReviewer{... on User{login} ... on Team{name}}}}
  comments(last:20){nodes{createdAt author{login}}} reviews(last:20){nodes{submittedAt author{login}}}}}}`;
const UPDATE = 'mutation($i:ID!,$h:GitObjectID!,$m:PullRequestBranchUpdateMethod!){updatePullRequestBranch(input:{pullRequestId:$i,expectedHeadOid:$h,updateMethod:$m}){pullRequest{headRefOid}}}';
const DRAFT = 'mutation($i:ID!){convertPullRequestToDraft(input:{pullRequestId:$i}){pullRequest{id}}}';
const READY = 'mutation($i:ID!){markPullRequestReadyForReview(input:{pullRequestId:$i}){pullRequest{id}}}';

const refuse = (status, error, more = {}) => ({ status, error, ...more });
const nodes = (list) => (list?.nodes ?? []).filter(Boolean);
const labelsOf = (list) => nodes(list).map((l) => ({ name: String(l.name).slice(0, 100), color: /^[0-9a-f]{6}$/i.test(l.color) ? l.color : null }));
const logins = (list) => nodes(list).map((u) => u.login).filter((l) => LOGIN.test(l));
const lc = (s) => String(s).toLowerCase();
// A branch by its name, unless the name could read as anything else in a message.
const branchWord = (name) => /^[\w./-]{1,100}$/.test(name) ? name : 'its base branch';

// Continue's words, which the user sees and can change before they go: what changed since the chat was last used. fresh:
// the chat is a stand-in that never worked on the pull request, so it is told where things stand, not what is new.
export function continueText({ repo, number, base, behind, conflicts, checks, voices, since, fresh = false }) {
  const from = voices.filter((v) => Date.parse(v.at) > since), who = [...new Set(from.map((v) => v.login).filter((l) => LOGIN.test(l)))].slice(0, 5);
  const facts = [
    { SUCCESS: 'Its checks passed.', FAILURE: 'Its checks are failing.', ERROR: 'Its checks are failing.', PENDING: 'Its checks are running.' }[checks],
    from.length ? `${from.length === 1 ? '1 new comment or review' : from.length + ' new comments or reviews'}${who.length ? ` from ${who.join(', ')}` : ''}.` : null,
    behind ? `It is ${behind} commit${behind === 1 ? '' : 's'} behind ${branchWord(base)}.` : null,
    conflicts ? `It has conflicts with ${branchWord(base)}.` : null,
  ].filter(Boolean);
  return `${fresh ? 'Take over' : 'Carry on with'} pull request #${number} in ${repo}${fresh ? ', whose own chat was not found' : ''}: https://github.com/${repo}/pull/${number}${facts.length ? `\n\n${fresh ? 'Where it stands' : 'Since you last worked on it'}:\n${facts.map((f) => '- ' + f).join('\n')}` : ''}\n\nLook at where it stands on GitHub, then finish what is left.`;
}
// What the chats on the branch are told after Update branch.
export const movedText = ({ repo, number, method, base, head }) => `The branch of pull request #${number} in ${repo} was updated on GitHub: ${method === 'REBASE' ? `it was rebased onto ${branchWord(base)}, so its commits have new IDs` : `${branchWord(base)} was merged into it`}${head ? `. It is now at commit ${head}` : ''}. Fetch it and bring your local branch up to it before you commit or push again.`;

// linkedRepo: git-actions' (a chat's or a project's ID). find, allOn: pr-review.mjs's. wrote(wide): GitHub changed, read it again (github-cache.mjs).
export function createPrManage({ chat, linkedRepo, find, allOn, wrote = () => {} }) {
  const busy = new Set(); // one act per PR at a time
  const api = (args, body) => ghApi(body === undefined ? args : [...args, '--input', '-'], { input: body === undefined ? undefined : JSON.stringify(body), timeout: LIMITS.prMs });
  const graphql = (query, vars) => api(['graphql', '-f', 'query=' + query, ...Object.entries(vars).flatMap(([k, v]) => ['-f', `${k}=${v}`])]);
  const brief = (c) => ({ id: c.id, title: c.title, archived: c.archived });

  // The pull request now, or { status, error }. An answer with one part missing (the base branch is gone) still counts.
  async function pull(repo, number) {
    const [o, n] = repo.split('/');
    const x = await api(['graphql', '-f', 'query=' + QUERY, '-f', `o=${o}`, '-f', `n=${n}`, '-F', `k=${number}`, '-f', `h=refs/pull/${number}/head`]);
    let data = null; try { data = JSON.parse(x.stdout).data; } catch {}
    const r = data?.repository, p = r?.pullRequest;
    if (!p) return /Could not resolve to a (PullRequest|Repository)/i.test(x.out) ? refuse(404, 'github-reference-unavailable') : refuse(502, 'gh-' + ghWhy(x));
    if (!data.viewer?.login || !p.id || !OID.test(p.headRefOid)) return refuse(502, 'gh-error');
    const cmp = p.baseRef?.compare, ahead = cmp?.aheadBy, behind = cmp?.behindBy, asked = nodes(p.reviewRequests).map((q) => q.requestedReviewer).filter(Boolean);
    const triage = ['ADMIN', 'MAINTAIN', 'WRITE', 'TRIAGE'].includes(r.viewerPermission), author = p.author?.login ?? null;
    return { id: p.id, account: data.viewer.login, title: String(p.title ?? '').slice(0, 500), state: p.state, draft: !!p.isDraft, head: p.headRefOid, author,
      branch: p.isCrossRepository ? null : p.headRefName, base: String(p.baseRefName ?? '').slice(0, 255), ahead: Number.isInteger(ahead) ? ahead : null, behind: Number.isInteger(behind) ? behind : null, conflicts: p.mergeable === 'CONFLICTING', checks: p.statusCheckRollup?.state ?? null,
      labels: labelsOf(p.labels), assignees: logins(p.assignees), reviewers: asked.map((q) => q.login).filter((l) => LOGIN.test(l)), teams: asked.map((q) => q.name).filter((t) => typeof t === 'string').map((t) => t.slice(0, 100)),
      choices: { labels: labelsOf(r.labels), people: logins(r.assignableUsers) },
      can: { triage, edit: !!p.viewerCanUpdate, close: !!p.viewerCanClose, reopen: !!p.viewerCanReopen, branch: !!p.viewerCanUpdateBranch },
      voices: [...nodes(p.comments).map((c) => ({ at: c.createdAt, login: c.author?.login })), ...nodes(p.reviews).map((c) => ({ at: c.submittedAt, login: c.author?.login }))] };
  }

  async function look(id, number) {
    if (!/^[1-9][0-9]{0,9}$/.test(number) || Number(number) > 2147483647) return refuse(400, 'bad-pr');
    const repo = linkedRepo(id), n = Number(number);
    if (repo === undefined) return refuse(404, 'not-found');
    if (!repo) return refuse(409, 'github-not-linked');
    const p = await pull(repo, n);
    if (linkedRepo(id) !== repo) return refuse(409, 'github-link-changed');
    if (p.error) return p;
    const f = find(repo, n, p.branch);
    return { repo, n, p, owner: f.chat, standIn: f.how === 'fallback' };
  }
  async function read(id, number) {
    const s = await look(id, number); if (s.error) return s;
    const { id: _, voices, title, branch, checks, ...p } = s.p;
    return { status: 200, repo: s.repo, number: s.n, ...p, chat: s.owner ? brief(s.owner) : null,
      text: continueText({ ...s.p, repo: s.repo, number: s.n, since: s.owner && !s.standIn ? chat.workedAt(s.owner.id) ?? s.owner.used : Infinity, fresh: s.standIn }) };
  }

  // A chat whose work a rewritten branch would break: anything P9 sees in flight (a turn, a background task, a message
  // waiting), or handed off to a terminal, where P9 cannot see. ponytail: a job left running by a finished shell is not seen.
  const working = (c) => !c.archived && (['turn', 'stopping', 'moving'].includes(c.state) || (chat.isLive(c.id) && !chat.idleLive().includes(c.id)) || chat.handedOff(c.id));
  const chatsOn = async (repo, n, branch) => { const on = branch ? await allOn(repo, branch) : [], f = find(repo, n, branch), own = f.how === 'fallback' ? null : f.chat; return [...(own && !own.archived && !on.some((c) => c.id === own.id) ? [own] : []), ...on]; };

  const ACTS = {
    // A label must be one the repository has: GitHub would make an unknown one.
    label: ({ p, at }, b) => {
      if (!p.can.triage) return refuse(409, 'not-allowed');
      const has = p.labels.some((l) => l.name === b.name);
      if (b.on && !has && !p.choices.labels.some((l) => l.name === b.name)) return refuse(409, 'not-offered');
      return has === b.on ? null : b.on ? { args: ['--method', 'POST', `${at}/labels`], body: { labels: [b.name] } } : { args: ['--method', 'DELETE', `${at}/labels/${encodeURIComponent(b.name)}`] };
    },
    assignee: ({ p, at }, b) => people(p, p.assignees, b, `${at}/assignees`, 'assignees'),
    reviewer: ({ p, pr }, b) => b.on && lc(b.name) === lc(p.author) ? refuse(409, 'not-offered') : people(p, p.reviewers, b, `${pr}/requested_reviewers`, 'reviewers'),
    draft: ({ p }) => p.state !== 'OPEN' ? refuse(409, 'pr-closed') : !p.can.edit ? refuse(409, 'not-allowed') : p.draft ? null : { query: DRAFT, vars: { i: p.id } },
    ready: ({ p }) => p.state !== 'OPEN' ? refuse(409, 'pr-closed') : !p.can.edit ? refuse(409, 'not-allowed') : !p.draft ? null : { query: READY, vars: { i: p.id } },
    close: ({ p, pr }) => p.state !== 'OPEN' ? null : !p.can.close ? refuse(409, 'not-allowed') : { args: ['--method', 'PATCH', pr], body: { state: 'closed' }, ask: {} },
    reopen: ({ p, pr }) => p.state === 'OPEN' ? null : p.state !== 'CLOSED' || !p.can.reopen ? refuse(409, 'not-allowed') : { args: ['--method', 'PATCH', pr], body: { state: 'open' } },
    update: async ({ repo, n, p }, b) => {
      if (p.state !== 'OPEN') return refuse(409, 'pr-closed');
      if (p.head !== b.prHead) return refuse(409, 'pr-moved');
      if (p.conflicts) return refuse(409, 'pr-conflicts');
      if (!p.behind) return refuse(409, 'not-behind');
      if (!p.can.branch) return refuse(409, 'not-allowed');
      const c = b.method === 'REBASE' && (await chatsOn(repo, n, p.branch)).find(working);
      return c ? refuse(409, 'chat-working', { chat: brief(c) }) : { query: UPDATE, vars: { i: p.id, h: p.head, m: b.method }, ask: { method: b.method, base: p.base, behind: p.behind } };
    },
  };
  function people(p, now, b, route, field) {
    if (!p.can.triage) return refuse(409, 'not-allowed');
    const has = now.some((l) => lc(l) === lc(b.name));
    if (b.on && !has && !p.choices.people.some((l) => lc(l) === lc(b.name))) return refuse(409, 'not-offered');
    return has === b.on ? null : { args: ['--method', b.on ? 'POST' : 'DELETE', route], body: { [field]: [b.name] } };
  }

  // One body: { act, repo, ... }: label, assignee and reviewer take { name, on }; draft, ready and reopen nothing more; close
  // { confirm }; update { method: 'MERGE' | 'REBASE', prHead (the commit the view showed), confirm }; continue { chat, text }.
  async function act(id, number, body) {
    const b = Object(body), bad = () => refuse(400, 'request-refused');
    if (typeof b.repo !== 'string' || (b.act !== 'continue' && !Object.hasOwn(ACTS, b.act)) || (b.confirm !== undefined && typeof b.confirm !== 'string')) return bad();
    if (['label', 'assignee', 'reviewer'].includes(b.act) && (typeof b.on !== 'boolean' || typeof b.name !== 'string' || !b.name || b.name.length > 100 || (b.act !== 'label' && !LOGIN.test(b.name)))) return bad();
    if (b.act === 'update' && !(Object.hasOwn(METHODS, b.method) && typeof b.prHead === 'string' && OID.test(b.prHead))) return bad();
    if (b.act === 'continue' && !(typeof b.chat === 'string' && typeof b.text === 'string' && b.text.trim() && b.text.length <= MAX_TEXT)) return bad();
    const repo = linkedRepo(id);
    if (repo !== b.repo) return refuse(409, 'github-link-changed');
    const slot = `${lc(repo)}#${number}`;
    if (busy.has(slot)) return refuse(409, 'busy');
    busy.add(slot);
    try {
      const s = await look(id, number); if (s.error) return s;
      return b.act === 'continue' ? await carryOn(id, s, b) : await change(id, s, b);
    } finally { busy.delete(slot); }
  }

  async function change(id, s, b) {
    const { repo, n, p } = s;
    const todo = await ACTS[b.act]({ ...s, at: `repos/${repo}/issues/${n}`, pr: `repos/${repo}/pulls/${n}` }, b);
    if (!todo) return { status: 200, done: b.act, already: true };
    if (todo.error) return todo;
    if (todo.ask) {
      const shown = { act: b.act, account: p.account, repo, number: n, prHead: p.head, ...todo.ask };
      const token = createHash('sha256').update(JSON.stringify(shown)).digest('hex').slice(0, 32);
      if (b.confirm !== token) return refuse(409, 'confirm-manage', { ...shown, title: p.title, token });
    }
    stillAuthorized();
    if (linkedRepo(id) !== repo) return refuse(409, 'github-link-changed');
    const x = todo.query ? await graphql(todo.query, todo.vars) : await api(todo.args, todo.body);
    let head = null; const changed = () => void wrote(['label', 'assignee'].includes(b.act) ? repo : undefined);
    if (x.code !== 0) {
      if (['missing', 'signed-out'].includes(ghWhy(x))) return refuse(502, 'gh-' + ghWhy(x));
      changed();
      const no = refusedOutright(x), now = b.act === 'update' ? await pull(repo, n) : null;
      if (no) return refuse(409, now?.head && now.head !== p.head ? 'pr-moved' : 'step-failed', { output: said(x) });
      // Cut off: it may have landed. An update shows in the head commit; the rest shows in the view, read again.
      if (!now?.head || now.head === p.head || now.behind) return refuse(502, 'manage-unknown', { output: said(x) });
      head = now.head;
    } else changed();
    if (b.act === 'assignee' && b.on && x.code === 0) {
      let got = []; try { got = JSON.parse(x.stdout).assignees.map((a) => lc(a.login)); } catch {}
      if (!got.includes(lc(b.name))) return refuse(409, 'not-assigned'); // GitHub leaves out one it cannot assign and says nothing
    }
    if (b.act !== 'update') return { status: 200, done: b.act };
    try { head ??= JSON.parse(x.stdout).data.updatePullRequestBranch.pullRequest.headRefOid; } catch {}
    const text = movedText({ repo, number: n, method: b.method, base: p.base, head: OID.test(head) && head !== p.head ? head : null });
    const told = [];
    for (const c of await chatsOn(repo, n, p.branch)) {
      const r = await Promise.resolve(chat.note(c.id, text, 'user', 'You, from the pull request')).catch(() => null);
      if (r?.status < 300) told.push(brief(c));
    }
    return { status: 200, done: 'update', told };
  }

  // The user's own message to the chat the PR belongs to, and to no other.
  async function carryOn(id, { repo, owner }, b) {
    if (owner?.id !== b.chat) return refuse(409, 'chat-not-offered');
    if (owner.archived) return refuse(409, 'chat-archived');
    if (chat.handedOff(owner.id)) return refuse(409, 'handed-off');
    stillAuthorized();
    if (linkedRepo(id) !== repo) return refuse(409, 'github-link-changed');
    const r = await chat.prompt(owner.id, { text: b.text, when: 'queue' });
    if (!(r.status < 300) && !r.saved) return refuse(r.status, r.error ?? 'chat-refused');
    chat.projects.chats.used(owner.id);
    return { status: 200, done: 'continue', chat: brief(owner), ...(r.held && { held: true }), ...(r.saved && { idle: true }) };
  }

  return { read, act };
}
