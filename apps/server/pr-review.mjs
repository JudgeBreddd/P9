// The PR view's review (SECURITY.md § Pull request review): which chat pushed a pull request, and the user's Approve,
// Request changes or Ask, sent to that chat, to GitHub as a review under their name, or both. The signed-in user's own
// routes only: no agent tool reaches this file (test/pr-review.test.mjs). Nothing a PR says is read as a choice, and
// none of its text goes into a message.
import { createHash } from 'node:crypto';
import { stillAuthorized } from './authority.mjs';
import { ghApi, ghWhy, LIMITS, isCheckout } from './git-actions.mjs';
import { MERGES } from './projects.mjs';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i, OID = /^[0-9a-f]{40,64}$/;
const PR_URL = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)$/;
const MAX_NOTE = 20_000, MAX_CHOICES = 100, STEPS = ['auto', 'github', 'chat']; // in this order: GitHub refuses auto-merge on a PR the review just made ready
const EVENT = { approve: 'APPROVE', changes: 'REQUEST_CHANGES', ask: 'COMMENT' };
const STATE = { approve: 'APPROVED', changes: 'CHANGES_REQUESTED', ask: 'COMMENTED' };
const QUERY = `query($o:String!,$n:String!,$k:Int!){viewer{login} repository(owner:$o,name:$n){autoMergeAllowed squashMergeAllowed mergeCommitAllowed rebaseMergeAllowed
  pullRequest(number:$k){id title state isDraft headRefOid headRefName isCrossRepository mergeStateStatus viewerCanEnableAutoMerge autoMergeRequest{mergeMethod} author{login}
  reviews(last:20){nodes{id state body viewerDidAuthor commit{oid}}} latestOpinionatedReviews(first:50){nodes{state body submittedAt viewerDidAuthor commit{oid}}}}}}`;
const ENABLE = 'mutation($i:ID!,$m:PullRequestMergeMethod!,$h:GitObjectID!){enablePullRequestAutoMerge(input:{pullRequestId:$i,mergeMethod:$m,expectedHeadOid:$h}){pullRequest{id}}}';
const DISABLE = 'mutation($i:ID!){disablePullRequestAutoMerge(input:{pullRequestId:$i}){pullRequest{id}}}';

const refuse = (status, error, more = {}) => ({ status, error, ...more });
export const words = (text) => String(text ?? '').replace(/\r\n/g, '\n').trim();
// GitHub's own sentence from a refusal, not gh's whole output.
export const said = (x) => { try { const j = JSON.parse(x.stdout); return (j.errors ?? []).map((e) => e?.message ?? e).filter((m) => typeof m === 'string').join(' ') || j.message || x.out; } catch { return x.out; } };
// A GraphQL refusal says so in its answer; anything else (cut off, a gateway's error, GitHub's own "Something went
// wrong") may still have landed.
export const refusedOutright = (x) => { if (x.code === 'killed') return false; try { const { errors } = JSON.parse(x.stdout); return errors.length > 0 && !errors.some((e) => /something went wrong|timed? ?out/i.test(e?.message)); } catch { return /HTTP 4\d\d/.test(x.out); } };
const same = (a, b) => typeof a === 'string' && typeof b === 'string' && a.toLowerCase() === b.toLowerCase();

// What the chat is told, as the user's own message. Only the number, repository and commit come from GitHub.
export function messageFor({ verdict, repo, number, head, note, merge }) {
  const pr = `pull request #${number} in ${repo} at commit ${head}`, words = note.trim();
  if (verdict === 'ask') return `A question about ${pr}:\n\n${words}`;
  if (verdict === 'changes') return `Changes requested on ${pr}. This is not an approval.\n\n${words}`;
  return [`I approve ${pr}.`, words, {
    agent: "Merge it by this repository's own process once its checks pass.",
    me: 'Do not merge it: I will merge it myself.',
    auto: 'GitHub auto-merge is on for that commit: GitHub merges it once its checks pass. Do not merge it yourself; nothing is needed from you now.',
  }[merge], "This approval covers that commit only, not later changes beyond what this repository's own rules allow."].filter(Boolean).join('\n\n');
}

// linkedRepo: git-actions' (a chat's or a project's ID). link: chat.macroLink.
export function createPrReview({ db, chat, link, linkedRepo, every = 60_000 }) {
  const get = (key) => { try { return JSON.parse(db.prepare('SELECT value FROM prefs WHERE key = ?').get(key)?.value ?? 'null'); } catch { return null; } };
  const put = (key, value) => db.prepare('INSERT INTO prefs (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, JSON.stringify(value));
  const drop = (key) => db.prepare('DELETE FROM prefs WHERE key = ?').run(key);
  const at = (repo, number) => `${repo.toLowerCase()}#${number}`;
  const busy = new Set(); // one send or turn-off per PR at a time
  const api = (args, input) => ghApi(args, { input, timeout: LIMITS.prMs });

  // The pull request now, or { status, error }.
  async function pull(repo, number) {
    const [o, n] = repo.split('/');
    const x = await api(['graphql', '-f', 'query=' + QUERY, '-f', `o=${o}`, '-f', `n=${n}`, '-F', `k=${number}`]);
    if (x.code !== 0) return /Could not resolve to a (PullRequest|Repository)/i.test(x.out) ? refuse(404, 'github-reference-unavailable') : refuse(502, 'gh-' + ghWhy(x));
    try {
      const { viewer, repository: r } = JSON.parse(x.stdout).data, p = r.pullRequest;
      const methods = [r.squashMergeAllowed && 'SQUASH', r.mergeCommitAllowed && 'MERGE', r.rebaseMergeAllowed && 'REBASE'].filter(Boolean);
      if (!viewer.login || !p.id || !OID.test(p.headRefOid)) return refuse(502, 'gh-error');
      return { account: viewer.login, author: p.author?.login ?? null, mine: p.author?.login === viewer.login, id: p.id, title: String(p.title ?? '').slice(0, 500),
        state: p.state, draft: !!p.isDraft, head: p.headRefOid, branch: p.isCrossRepository ? null : p.headRefName, on: !!p.autoMergeRequest,
        method: p.autoMergeRequest?.mergeMethod ?? methods[0] ?? null, methods,
        // Why auto-merge cannot be turned on. GitHub refuses it on a PR that could merge at once.
        why: !r.autoMergeAllowed ? 'repo' : p.isDraft ? 'draft' : ['CLEAN', 'HAS_HOOKS', 'UNSTABLE'].includes(p.mergeStateStatus) ? 'ready'
          : p.mergeStateStatus === 'DIRTY' ? 'conflicts' : !p.viewerCanEnableAutoMerge ? 'refused' : null,
        reviews: (p.reviews?.nodes ?? []).filter(Boolean), latest: (p.latestOpinionatedReviews?.nodes ?? []).find((v) => v?.viewerDidAuthor) ?? null };
    } catch { return refuse(502, 'gh-error'); }
  }

  // What a list of pull requests asks for again at each row (find) is read once: kept until this run of code ends.
  const now = new Map();
  const once = (key, make) => { if (!now.size) queueMicrotask(() => now.clear()); if (!now.has(key)) now.set(key, make()); return now.get(key); };

  // Chats in a project linked to the repository.
  const chatsOf = (repo, archived) => {
    const linked = new Map(), yes = (project) => { if (!linked.has(project)) linked.set(project, same(link.projectGithub(project)?.repo, repo)); return linked.get(project); };
    return db.prepare('SELECT id, project FROM conversations WHERE project IS NOT NULL AND archived = ?').all(archived ? 1 : 0).filter((c) => yes(c.project)).map((c) => c.id);
  };
  // Workers whose ledger row holds this PR's URL: latest `pr` or any earlier URL in `prs`.
  const workersOn = (repo, number) => once('workers', () => db.prepare("SELECT value FROM prefs WHERE key LIKE 'ledger:%'").all().flatMap(({ value }) => {
    try {
      return Object.entries(JSON.parse(value)?.workers ?? {}).flatMap(([id, w]) => {
        const links = [...new Set([...(w?.pr ? [w.pr] : []), ...(Array.isArray(w?.prs) ? w.prs : [])])];
        return links.flatMap((u) => { const m = PR_URL.exec(u ?? ''); return m ? [{ id, repo: m[1], number: Number(m[2]) }] : []; });
      });
    } catch { return []; }
  })).filter((w) => w.number === number && same(w.repo, repo)).map((w) => w.id);
  // A back lane or a working chat's copy is hidden from the user, so it is never a PR's chat.
  const rows = (ids) => { const own = new Set(ids.filter((id) => UUID.test(id) && !chat.hidden(id))); return own.size ? once('list', () => chat.list()).filter((c) => own.has(c.id)) : []; }; // last used first

  // The chats last seen on a branch, in a project linked to the repository, last used first.
  const onBranch = (repo, branch, archived = false) => rows(once(`${repo} ${archived}`, () => { const ids = new Set(chatsOf(repo, archived)); return ids.size ? link.chatsAt((id) => ids.has(id), archived) : []; }).filter((c) => c.branch === branch).map((c) => c.id));

  // Every open chat on a branch, for a change that moves it under them: one of no linked project too, when its folder is
  // a checkout of the repository.
  async function allOn(repo, branch) {
    const linked = new Set(chatsOf(repo, false)), at = link.chatsAt().filter((c) => c.branch === branch);
    const here = await Promise.all(at.map((c) => linked.has(c.id) || isCheckout(c.folder, repo).catch(() => false)));
    return rows(at.filter((_, i) => here[i]).map((c) => c.id));
  }

  // The chat a PR belongs to: the user's own pick, a worker's PR link, the chat that opened it through P9 or was found
  // before, then a chat last seen on its branch. A fork's branch names nothing here. What is found is kept, so it
  // outlives the branch and the folder. quick (a whole list): nothing is kept, as nobody opened the PR, and the archived
  // chats' branches are not looked through, since the first look at each walks its events.
  // Nobody known, in the PR's own view: the open front chat stands in (how 'fallback'). It is never kept and decides
  // nothing about the PR, so the worker takes over as soon as its PR link is known.
  function find(repo, number, branch, quick = false) {
    const key = 'pr-chat:' + at(repo, number), kept = get(key), had = kept?.chat && rows([kept.chat])[0];
    if (kept?.by === 'you' && (kept.chat === null || had)) return { chat: had || null, how: 'you' };
    const on = (archived) => branch && !(archived && quick) ? onBranch(repo, branch, archived)[0] : null;
    const worker = rows(workersOn(repo, number)).sort((a, b) => a.archived - b.archived)[0];
    const [found, how] = worker ? [worker, 'worker'] : had && (kept.by === 'opened' || !had.archived) ? [had, kept.by] : [on(false) ?? had ?? on(true) ?? null, 'branch'];
    // unsure: only a branch says so, and more than one chat was on it. A PR's news wakes none of them (pr-wake.mjs). The
    // pick is kept, and stays a guess until that chat is the only one on the branch.
    const here = found && how === 'branch' && branch ? onBranch(repo, branch) : [];
    const unsure = here.length > 1 || Boolean(found && how === 'branch' && kept?.unsure && kept.chat === found.id && !(here.length === 1 && here[0].id === found.id));
    if (found && !quick && (found.id !== kept?.chat || unsure !== Boolean(kept.unsure))) put(key, { chat: found.id, by: how, ...(unsure && { unsure }) });
    if (found || quick) return { chat: found, how: found ? how : null, ...(unsure && { unsure }) };
    const front = rows(chatsOf(repo, false).filter((id) => chat.front(id)))[0] ?? null;
    return { chat: front, how: front ? 'fallback' : null };
  }
  const brief = (c) => ({ id: c.id, title: c.title, archived: c.archived });
  const projectOf = (id) => link.row(id)?.project ?? id;

  // Everything the view and a send need, read together.
  async function look(id, number) {
    if (!/^[1-9][0-9]{0,9}$/.test(number) || Number(number) > 2147483647) return refuse(400, 'bad-pr');
    const repo = linkedRepo(id), n = Number(number);
    if (repo === undefined) return refuse(404, 'not-found');
    if (!repo) return refuse(409, 'github-not-linked');
    const p = await pull(repo, n);
    if (linkedRepo(id) !== repo) return refuse(409, 'github-link-changed');
    if (p.error) return p;
    const { chat: owner, how } = find(repo, n, p.branch), choices = rows(chatsOf(repo, false)).slice(0, MAX_CHOICES);
    const setting = how !== 'fallback' && owner?.project && same(link.projectGithub(owner.project)?.repo, repo) ? owner.project : projectOf(id); // a stand-in chat's project decides nothing
    const pin = get('pr-auto:' + at(repo, n)), told = get('pr-verdict:' + at(repo, n));
    const github = p.latest && { APPROVED: 'approve', CHANGES_REQUESTED: 'changes' }[p.latest.state] ? { verdict: p.latest.state === 'APPROVED' ? 'approve' : 'changes', head: p.latest.commit?.oid, at: Date.parse(p.latest.submittedAt) || 0 } : null;
    const last = [github, told].filter(Boolean).sort((a, b) => b.at - a.at)[0];
    return { repo, n, p, owner, choices, pin, view: { status: 200, repo, number: n, account: p.account, author: p.author, mine: p.mine, state: p.state, draft: p.draft, head: p.head,
      chat: owner ? brief(owner) : null, how, choices: choices.map(brief), methods: p.methods, reviewed: last ? { verdict: last.verdict, current: last.head === p.head } : null,
      merge: chat.projects.mergeOf(setting), auto: { on: p.on, stale: p.on && !!pin && !pin.off && pin.head !== p.head, offered: !p.on && !p.why && !!p.method, why: p.why ?? (p.method ? null : 'no-method'), ended: !p.on && !!pin?.off } } };
  }

  // One body: { act: 'pick', chat } | { act: 'auto-off', repo } | { act: 'send', repo, prHead (the commit the view showed),
  // verdict, note, merge (approve only), method (auto-merge's, one the repository allows; else its first), steps (what is still to do, of STEPS), chat, confirm }.
  async function act(id, number, body) {
    const b = Object(body);
    if (b.act === 'pick') return pick(id, number, b);
    if (!['send', 'auto-off'].includes(b.act) || typeof b.repo !== 'string') return refuse(400, 'request-refused');
    const repo = linkedRepo(id);
    if (repo !== b.repo) return refuse(409, 'github-link-changed');
    const slot = at(repo, number);
    if (busy.has(slot)) return refuse(409, 'busy');
    busy.add(slot);
    try { return await (b.act === 'send' ? send(id, number, b) : autoOff(id, number, b)); } finally { busy.delete(slot); }
  }

  async function pick(id, number, b) {
    const s = await look(id, number); if (s.error) return s;
    if (b.chat !== null && !(s.owner?.id === b.chat || s.choices.some((c) => c.id === b.chat))) return refuse(409, 'chat-not-offered');
    stillAuthorized();
    put('pr-chat:' + at(s.repo, s.n), { chat: b.chat, by: 'you' });
    const c = b.chat && rows([b.chat])[0];
    return { ...s.view, chat: c ? brief(c) : null, how: 'you' };
  }

  async function send(id, number, b) {
    const { verdict, prHead, merge = null, method: chosen, steps, note = '' } = b;
    if (!Object.hasOwn(EVENT, verdict) || !(typeof prHead === 'string' && OID.test(prHead)) || typeof note !== 'string' || note.length > MAX_NOTE
        || !Array.isArray(steps) || !steps.length || steps.some((x, i) => !STEPS.includes(x) || steps.indexOf(x) !== i)
        || (verdict === 'approve' ? !MERGES.includes(merge) : merge !== null) || (b.confirm !== undefined && typeof b.confirm !== 'string') || (chosen !== undefined && merge !== 'auto')) return refuse(400, 'request-refused');
    if (verdict !== 'approve' && !note.trim()) return refuse(400, 'note-needed');
    let posted = false; // this verdict, with these words, is already on that commit
    const wants = (x) => steps.includes(x) && !(x === 'github' && posted);
    if (wants('auto') && merge !== 'auto') return refuse(400, 'request-refused');
    if (merge === 'agent' && !wants('chat')) return refuse(409, 'agent-needs-chat');
    const s = await look(id, number); if (s.error) return s;
    const { p, repo, n, pin } = s, slot = at(repo, n);
    if (p.state !== 'OPEN') return refuse(409, 'pr-closed', { state: p.state });
    if (p.head !== prHead) return refuse(409, 'pr-moved');
    if (wants('github') && p.mine) return refuse(409, 'own-pr');
    posted = wants('github') && (verdict === 'ask' ? p.reviews.filter((r) => r.viewerDidAuthor) : [p.latest]).some((r) => r?.state === STATE[verdict] && r.commit?.oid === prHead && words(r.body) === words(note));
    // An approval must say what will happen: with auto-merge on, GitHub merges whatever the words were.
    if (merge === 'auto') {
      if (s.view.auto.stale) return refuse(409, 'auto-stale');
      if (wants('auto') ? !p.on && !s.view.auto.offered : !(p.on && pin?.head === prHead)) return refuse(409, 'auto-not-offered', { why: s.view.auto.why });
    } else if (merge && p.on) return refuse(409, 'auto-on');
    const method = p.on ? p.method : chosen ?? p.method; // already on: GitHub keeps the one it was turned on with
    if (merge === 'auto' && !p.on && !p.methods.includes(method)) return refuse(409, 'method-not-allowed');
    let to = null;
    if (wants('chat')) {
      to = s.owner?.id === b.chat ? s.owner : s.choices.find((c) => c.id === b.chat);
      if (!to) return refuse(409, 'chat-not-offered');
      if (to.archived) return refuse(409, 'chat-archived');
      if (chat.handedOff(to.id)) return refuse(409, 'handed-off');
    }
    if (wants('github') || wants('auto')) {
      const shown = { account: p.account, repo, number: n, prHead, verdict, note, merge, method: merge === 'auto' ? method : null, steps: STEPS.filter(wants), chat: to?.id ?? null };
      const token = createHash('sha256').update(JSON.stringify(shown)).digest('hex').slice(0, 32);
      if (b.confirm !== token) return refuse(409, 'confirm-review', { ...shown, title: p.title, chatTitle: to?.title ?? null, token });
    }
    const done = posted ? ['github'] : [], stop = (status, error, step, more) => refuse(status, error, { step, done, ...more });
    const linked = () => { stillAuthorized(); return linkedRepo(id) === repo; };
    // What is being refused must not merge meanwhile.
    if (verdict === 'changes' && p.on) {
      if (!linked()) return stop(409, 'github-link-changed', 'auto-off');
      const r = await off(repo, n, p);
      if (!r.ok) return stop(502, 'step-failed', 'auto-off', { output: r.out });
      drop('pr-auto:' + slot);
    }
    let turned = false;
    if (wants('auto')) {
      if (!linked()) return stop(409, 'github-link-changed', 'auto');
      put('pr-auto:' + slot, { head: prHead, at: Date.now() }); // before GitHub is asked: the watch below must know the commit whatever comes back
      if (!p.on) {
        turned = true;
        const x = await api(['graphql', '-f', 'query=' + ENABLE, '-f', `i=${p.id}`, '-f', `m=${method}`, '-f', `h=${prHead}`]);
        if (x.code !== 0) {
          const again = await pull(repo, n);
          if (!again.on && again.state !== 'MERGED') {
            if (again.error || !refusedOutright(x)) return stop(502, 'auto-unknown', 'auto', { output: said(x) });
            drop('pr-auto:' + slot);
            return stop(409, again.head !== prHead ? 'pr-moved' : 'step-failed', 'auto', { output: said(x) });
          }
        }
      }
      done.push('auto');
    }
    // A review that did not go up takes back the auto-merge turned on for it.
    const failed = async (...why) => { if (turned && (await off(repo, n, p)).ok) { drop('pr-auto:' + slot); done.length = 0; } return stop(...why); };
    if (wants('github')) {
      if (!linked()) return failed(409, 'github-link-changed', 'github');
      const x = await api(['--method', 'POST', `repos/${repo}/pulls/${n}/reviews`, '--input', '-'], JSON.stringify({ commit_id: prHead, event: EVENT[verdict], ...(note.trim() && { body: note }) }));
      if (x.code !== 0) {
        if (x.code !== 'killed' && /HTTP 4\d\d/.test(x.out)) return failed(409, 'step-failed', 'github', { output: said(x) });
        if (['missing', 'signed-out'].includes(ghWhy(x))) return failed(502, 'gh-' + ghWhy(x), 'github');
        const old = new Set(p.reviews.map((r) => r.id)), again = await pull(repo, n);
        if (!again.reviews?.some((r) => !old.has(r.id) && r.viewerDidAuthor && r.state === STATE[verdict] && r.commit?.oid === prHead)) return failed(502, 'review-unknown', 'github', { output: said(x) });
      }
      done.push('github');
    }
    let held = false, idle = false;
    if (to) {
      if (!linked()) return stop(409, 'github-link-changed', 'chat');
      const text = messageFor({ verdict, repo, number: n, head: prHead, note, merge });
      // Auto-merge leaves the chat nothing to do, so its message starts no turn.
      const r = merge === 'auto' ? await chat.note(to.id, text, 'user', 'You, from the pull request') : await chat.prompt(to.id, { text, when: 'queue' });
      idle = !!r.saved; // the message is there, but its agent did not start
      if (!(r.status < 300) && !idle) return stop(r.status, r.error ?? 'chat-refused', 'chat');
      chat.projects.chats.used(to.id);
      if (verdict !== 'ask') put('pr-verdict:' + slot, { verdict, head: prHead, at: Date.now() });
      held = !!r.held;
      done.push('chat');
    }
    if (merge && merge !== 'auto' && pin?.off) drop('pr-auto:' + slot); // approved again: the old notice is over
    return { status: 200, sent: true, done, held, ...(idle && { idle }), chat: to && brief(to) };
  }

  // True once GitHub says auto-merge is off.
  async function off(repo, n, p) {
    const x = await api(['graphql', '-f', 'query=' + DISABLE, '-f', `i=${p.id}`]);
    if (x.code === 0) return { ok: true };
    const again = await pull(repo, n);
    return { ok: !again.error && !again.on, out: said(x) };
  }
  async function autoOff(id, number) {
    const s = await look(id, number); if (s.error) return s;
    if (s.p.on) {
      stillAuthorized();
      const r = await off(s.repo, s.n, s.p);
      if (!r.ok) return refuse(502, 'step-failed', { step: 'auto-off', output: r.out });
    }
    drop('pr-auto:' + at(s.repo, s.n));
    return { status: 200, off: true };
  }

  // GitHub keeps auto-merge on when someone with write access pushes, so what the user approved for one commit would
  // merge the next. Each pinned PR is looked at every minute; a head that moved turns it off. ponytail: a push whose
  // checks pass inside that minute still merges; closing that gap needs GitHub's own "dismiss stale approvals" rule.
  let watching = false;
  async function watch() {
    if (watching) return;
    watching = true;
    try {
      for (const { key, value } of db.prepare("SELECT key, value FROM prefs WHERE key LIKE 'pr-auto:%'").all()) {
        const m = /^pr-auto:([\w.-]+\/[\w.-]+)#(\d+)$/.exec(key), pin = get(key);
        if (!m || !pin || pin.off || busy.has(key.slice(8))) continue;
        const n = Number(m[2]), p = await pull(m[1], n);
        // Not read: next time, a PR not found too (gh signed in as another account says the same). Sent or turned off meanwhile: that is the newer word.
        if (p.error || busy.has(key.slice(8)) || db.prepare('SELECT value FROM prefs WHERE key = ?').get(key)?.value !== value) continue;
        if (p.state !== 'OPEN' || !p.on) drop(key);
        else if (p.head !== pin.head) {
          busy.add(key.slice(8));
          try { if ((await off(m[1], n, p)).ok) put(key, { ...pin, off: true }); } finally { busy.delete(key.slice(8)); }
        }
      }
    } finally { watching = false; }
  }
  if (every) setInterval(() => void watch().catch(() => {}), every).unref?.();

  return {
    read: async (id, number) => { const s = await look(id, number); return s.view ?? s; },
    act, watch, find, allOn,
    // A pull request P9 opened from this chat (Open PR). The user's own pick stands.
    opened(id, repo, number) { const key = 'pr-chat:' + at(repo, number); if (get(key)?.by !== 'you') put(key, { chat: id, by: 'opened' }); },
  };
}
