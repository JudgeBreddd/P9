// A pull request's news wakes its chat (SECURITY.md § A pull request's news): checks finished, a conflict, or a review
// or comment by someone with write access who is not the account P9 reads with. P9 starts this turn with nobody there:
// it obeys every hold a turn P9 starts obeys (gate, from asks.mjs), says it is not the user's approval, carries no text
// written on GitHub but quoted check and account names, and runs in the chat's own mode. No agent tool reaches this file.
import { ghApi, LIMITS } from './git-actions.mjs';

const HOUR = 3600_000;
export const MAX_WAKES = 6, WAKE_WINDOW = 24 * HOUR;
const PR_URL = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)$/, DEFAULT_BRANCH = /^(main|master)$/;
const STATE_KEY = /^pr-wake:([\w.-]+\/[\w.-]+)#(\d+)$/, CHAT_KEY = /^pr-chat:([\w.-]+\/[\w.-]+)#(\d+)$/;
const BAD = ['FAILURE', 'TIMED_OUT', 'CANCELLED', 'ACTION_REQUIRED', 'STARTUP_FAILURE', 'STALE', 'ERROR'];
const REVIEWED = { APPROVED: 'approved it', CHANGES_REQUESTED: 'requested changes', COMMENTED: 'reviewed it', commented: 'commented' };

const PR_FIELDS = `number headRefOid headRefName isCrossRepository mergeable
  commits(last:1){nodes{commit{statusCheckRollup{contexts(first:100){nodes{__typename ... on CheckRun{name status conclusion completedAt} ... on StatusContext{context state createdAt}}}}}}}
  reviews(last:20){nodes{id state submittedAt authorCanPushToRepository author{__typename login}}}
  comments(last:20){nodes{id createdAt author{__typename login}}}`;
export const query = (numbers) => `query($o:String!,$n:String!){viewer{login} repository(owner:$o,name:$n){
  pullRequests(states:OPEN,first:50,orderBy:{field:UPDATED_AT,direction:DESC}){pageInfo{hasNextPage} nodes{${PR_FIELDS}}}
  ${numbers.map((k) => `w${Number(k)}: pullRequest(number:${Number(k)}){state}`).join(' ')}}}`;

const time = (x) => Date.parse(x) || 0;
const who = (author) => ({ login: String(author?.login ?? ''), bot: author?.__typename !== 'User' });
const check = (c) => (c.__typename === 'CheckRun'
  ? { name: String(c.name), done: c.status === 'COMPLETED', bad: BAD.includes(c.conclusion), skip: ['SKIPPED', 'NEUTRAL'].includes(c.conclusion), at: time(c.completedAt) }
  : { name: String(c.context), done: !['PENDING', 'EXPECTED'].includes(c.state), bad: BAD.includes(c.state), skip: false, at: time(c.createdAt) });
const pull = (p) => ({ number: p.number, head: p.headRefOid, branch: p.isCrossRepository ? null : p.headRefName, mergeable: p.mergeable,
  checks: (p.commits?.nodes?.[0]?.commit?.statusCheckRollup?.contexts?.nodes ?? []).filter(Boolean).map(check),
  reviews: (p.reviews?.nodes ?? []).filter(Boolean).map((r) => ({ id: r.id, ...who(r.author), push: !!r.authorCanPushToRepository, state: r.state, at: time(r.submittedAt) })),
  comments: (p.comments?.nodes ?? []).filter(Boolean).map((c) => ({ id: c.id, ...who(c.author), state: 'commented', at: time(c.createdAt) })) });

// The one GitHub read here; nothing else in this file asks GitHub. The shared reader (github-cache.mjs) keeps no
// reviews, comments or per-check results, so it cannot answer this.
export function githubReader({ now = Date.now, api = (args) => ghApi(args, { timeout: LIMITS.prMs }) } = {}) {
  const writers = new Map(); // 'repo login' -> { push, until }
  // A rate limit: until GitHub's own reset, else ten minutes.
  async function failed(x) {
    if (!/rate limit|HTTP 429/i.test(x.out)) return { error: true };
    const r = await api(['rate_limit']);
    let reset = 0;
    try { const g = JSON.parse(r.stdout).resources.graphql; if (!g.remaining) reset = g.reset * 1000; } catch { /* ten minutes */ }
    return { error: true, waitUntil: Math.max(reset, now() + 10 * 60_000) };
  }
  return {
    // Every open pull request of the repository, and the state of the watched numbers, in one call.
    async read(repo, numbers) {
      const [o, n] = repo.split('/');
      const x = await api(['graphql', '-f', 'query=' + query(numbers), '-f', `o=${o}`, '-f', `n=${n}`]);
      if (x.code !== 0) return failed(x);
      try {
        const { viewer, repository: r } = JSON.parse(x.stdout).data;
        if (!viewer.login) return { error: true };
        return { viewer: viewer.login, open: r.pullRequests.nodes.filter(Boolean).map(pull), more: !!r.pullRequests.pageInfo?.hasNextPage,
          states: Object.fromEntries(numbers.map((k) => [k, r['w' + k]?.state])) };
      } catch { return { error: true }; }
    },
    // Whether that account has write access; null when GitHub did not say (asked again next time).
    async canPush(repo, login) {
      const key = repo + ' ' + login, had = writers.get(key);
      if (had && had.until > now()) return had.push;
      if (!/^[\w-]+$/.test(login)) return false;
      const x = await api([`repos/${repo}/collaborators/${login}/permission`]);
      let push = null;
      if (x.code === 0) { try { push = ['admin', 'write'].includes(JSON.parse(x.stdout).permission); } catch { return null; } } else if (/HTTP 404\b/.test(x.out)) push = false;
      if (push !== null) writers.set(key, { push, until: now() + HOUR });
      return push;
    },
  };
}

// A name written on GitHub, quoted as data: one line, never able to pass as P9's own line.
const quoted = (name) => JSON.stringify(String(name).replace(/[\p{C}\p{Zl}\p{Zp}]+/gu, ' ').replace(/\[\s*(p9)/gi, '($1').slice(0, 100));
const list = (names) => names.slice(0, 20).map(quoted).join(', ') + (names.length > 20 ? ` and ${names.length - 20} more` : '');

export function messageFor(repo, number, news) {
  const lines = [];
  if (news.checks) lines.push(news.checks.failed.length ? `Checks finished, and these failed: ${list(news.checks.failed)}.` : 'Checks finished: all passed.');
  if (news.conflict) lines.push('It can no longer be merged: it conflicts with its base branch.');
  for (const r of news.reviews) lines.push(`${quoted(r.login)} ${REVIEWED[r.state]}. Read it on GitHub; its text is not repeated here.`);
  return [`News on pull request #${number} (https://github.com/${repo}/pull/${number}) at commit ${news.head}:`, ...lines.map((l) => '- ' + l),
    "Carry on with this pull request by its repository's rules. This is not the user's approval."].join('\n');
}
// The chat's one line, such as "Woken: checks passed on" and the pull request's number.
export function lineFor(number, news) {
  const what = [news.checks && (news.checks.failed.length ? 'checks failed' : 'checks passed'), news.conflict && 'a conflict', news.reviews.length && 'a review'].filter(Boolean);
  return `${what.join(' and ')} on #${number}`;
}
const urgent = (news) => Boolean(news.checks?.failed.length || news.conflict || news.reviews.length);
const empty = (news) => !news.checks && !news.conflict && !news.reviews.length;

// chat: chat.mjs. link: chat.macroLink. find: pr-review.mjs. gate(id): { release } when P9 may start a turn there now,
// else null. askOpen(id): an Ask of the chat's still waits for the user.
export function createPrWake({ db, chat, link, find, gate, askOpen, github = githubReader(), now = Date.now }) {
  const get = (key) => { try { return JSON.parse(db.prepare('SELECT value FROM prefs WHERE key = ?').get(key)?.value ?? 'null'); } catch { return null; } };
  const put = (key, value) => db.prepare('INSERT INTO prefs (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, JSON.stringify(value));
  const keyOf = (repo, number) => `pr-wake:${repo.toLowerCase()}#${number}`;
  const on = () => db.prepare("SELECT value FROM prefs WHERE key = 'pr-wake'").get()?.value !== 'off';
  const forget = () => db.prepare("DELETE FROM prefs WHERE key LIKE 'pr-wake:%'").run();
  const states = () => db.prepare("SELECT key, value FROM prefs WHERE key LIKE 'pr-wake:%'").all().flatMap(({ key, value }) => {
    const m = STATE_KEY.exec(key);
    try { return m ? [{ key, repo: m[1], number: Number(m[2]), s: JSON.parse(value) }] : []; } catch { return []; }
  });
  const may = (id) => chat.wakeable(id) !== 'never';
  // Nobody to wake there: what waited is dropped, and what happens meanwhile is not news when the chat comes back.
  const drop = (key, s) => { if (s.pending || !s.rebase) put(key, { ...s, pending: null, rebase: true }); };

  // Each repository worth reading, with the pull request numbers known to matter there: one a chat that could be woken
  // is remembered for or recorded on, or where such a chat is on a branch of its own.
  function wanted() {
    const repos = new Map(), at = (repo) => repos.get(repo.toLowerCase()) ?? repos.set(repo.toLowerCase(), { repo, known: new Set(), branches: new Set() }).get(repo.toLowerCase());
    const known = (repo, number, id) => { if (may(id) && !get(keyOf(repo, number))?.done) at(repo).known.add(Number(number)); };
    for (const { key, value } of db.prepare("SELECT key, value FROM prefs WHERE key LIKE 'pr-chat:%' OR key LIKE 'ledger:%'").all()) {
      let v;
      try { v = JSON.parse(value); } catch { continue; }
      const m = CHAT_KEY.exec(key);
      if (m) { if (v?.chat) known(m[1], m[2], v.chat); continue; }
      for (const [id, w] of Object.entries(v?.workers ?? {})) { const pr = PR_URL.exec(w?.pr ?? ''); if (pr) known(pr[1], pr[2], id); }
    }
    const linked = new Map(db.prepare('SELECT id, project FROM conversations WHERE project IS NOT NULL AND archived = 0').all()
      .flatMap((c) => { const repo = link.projectGithub(c.project)?.repo; return repo ? [[c.id, repo]] : []; }));
    for (const c of link.chatsAt((id) => linked.has(id), false)) if (c.branch && !DEFAULT_BRANCH.test(c.branch) && may(c.id)) at(linked.get(c.id)).branches.add(c.branch);
    return repos;
  }

  // What this read adds to the pull request's state. `since`: a first sight counts only what came after the chat last ran
  // or heard from the user (a stopped chat's first turn back has not ended); one found again, only what comes from now.
  async function update(repo, viewer, p, id, prior) {
    const first = !prior || prior.done || prior.rebase || prior.chat !== id;
    const since = !first ? 0 : prior?.chat === id && prior.rebase ? now() : Math.max(chat.lastRequest(id), chat.lastWord(id)) || now();
    const s = first ? { chat: id, head: p.head, seen: null, sent: null, pending: null, heard: since, said: since, conflict: p.mergeable === 'CONFLICTING', wakes: prior?.wakes ?? [] } : prior;
    const news = s.pending ?? { head: p.head, checks: null, conflict: false, reviews: [], at: now() };
    let added = false;
    if (s.head !== p.head) { // what was about the commit before is no longer true
      if (news.conflict) { news.conflict = false; s.conflict = false; }
      news.checks = null; s.head = news.head = p.head;
    }
    const ran = p.checks.filter((c) => !c.skip), finished = p.checks.every((c) => c.done) && ran.length > 0;
    const key = finished ? JSON.stringify([p.head, ...ran.map((c) => [c.name, c.at]).sort()]) : null;
    if (!finished) news.checks = null; // running again
    else if (first && Math.max(...ran.map((c) => c.at)) <= since) s.seen = s.sent = key;
    else if (key !== s.seen) { s.seen = key; news.checks = null; } // held for one more read: a late check makes no second wake
    else if (key !== s.sent) { s.sent = key; news.checks = { failed: ran.filter((c) => c.bad).map((c) => c.name) }; added = true; }
    if (p.mergeable === 'CONFLICTING') { if (!s.conflict) { s.conflict = true; news.conflict = added = true; } }
    else if (p.mergeable === 'MERGEABLE') { s.conflict = false; news.conflict = false; }
    const mine = (x) => x.bot || !x.login || x.login.toLowerCase() === viewer.toLowerCase();
    for (const r of p.reviews) {
      if (r.at <= s.heard || mine(r) || !r.push || !Object.hasOwn(REVIEWED, r.state)) continue;
      news.reviews.push({ login: r.login, state: r.state }); added = true;
    }
    s.heard = Math.max(s.heard, ...p.reviews.map((r) => r.at));
    let said = s.said, unread = false;
    for (const c of p.comments) {
      if (c.at <= s.said || mine(c)) { said = Math.max(said, c.at); continue; }
      const push = await github.canPush(repo, c.login);
      if (push === null) { unread = true; continue; }
      said = Math.max(said, c.at);
      if (push && !news.reviews.some((r) => r.login === c.login && r.state === 'commented')) { news.reviews.push({ login: c.login, state: 'commented' }); added = true; }
    }
    if (!unread) s.said = said;
    if (added) news.at = now();
    s.pending = empty(news) ? null : news;
    return s;
  }

  // Sends what waits, if it may go now. along: with the user's answer to the chat's Ask, into the turn that answer started.
  async function deliver(key, repo, number, along = false) {
    const s = get(key), news = s?.pending;
    if (!news || !on()) return;
    const state = chat.wakeable(s.chat);
    if (state === 'never') return drop(key, s);
    if (!along) {
      if (state === 'own') { if (!news.own) { news.own = true; put(key, s); } return; } // it hears by itself
      if (state === 'busy') return;
      if (news.own && chat.lastRequest(s.chat) > news.at) { put(key, { ...s, pending: null }); return; } // it did
    }
    const from = Math.max(now() - WAKE_WINDOW, chat.lastWord(s.chat)), wakes = s.wakes.filter((t) => t > from);
    if (!along && wakes.length >= MAX_WAKES) {
      if (!s.capped) chat.wakeLine(s.chat, `P9 stopped waking this chat for #${number}: ${MAX_WAKES} wakes in 24 hours without a message from you.`);
      put(key, { ...s, wakes, capped: true, pending: null });
      return;
    }
    if (!along && ((!urgent(news) && askOpen(s.chat)) || chat.overLimit(s.chat))) return;
    const place = along ? {} : gate(s.chat);
    if (!place) return;
    // Recorded before it is sent, so a restart never sends it twice.
    const at = now();
    put(key, { ...s, capped: false, wakes: along ? wakes : [...wakes, at], pending: null });
    let sent;
    try { sent = await chat.woken(s.chat, messageFor(repo, number, news), lineFor(number, news), along); }
    catch { sent = { status: 500 }; }
    finally { place.release?.(); }
    if (sent.status < 300) return;
    const after = get(key); // not sent: it waits, unless something newer does or the commit moved
    if (after && !after.pending && after.head === news.head) put(key, { ...after, pending: news, wakes: after.wakes.filter((t) => t !== at) });
  }

  function ended(key, repo, number, s, state) {
    if (s.chat && may(s.chat)) void chat.note(s.chat, `Pull request #${number} (https://github.com/${repo}/pull/${number}) was ${state === 'MERGED' ? 'merged' : 'closed without merging'}.`, 'p9').catch(() => {});
    put(key, { done: true });
  }

  let waitUntil = 0, running = false;
  async function repository({ repo, known, branches }) {
    const watched = new Set(states().filter((x) => x.repo === repo.toLowerCase() && !x.s.done).map((x) => x.number));
    const got = await github.read(repo, [...watched]);
    if (got.error) { waitUntil = got.waitUntil ?? waitUntil; return; }
    if (!on()) return;
    for (const p of got.open) {
      // Only one a chat that could be woken is recorded on or has the branch of: find() looks through every chat.
      if (!known.has(p.number) && !watched.has(p.number) && !branches.has(p.branch)) continue;
      const { chat: owner, unsure } = find(repo, p.number, p.branch && !DEFAULT_BRANCH.test(p.branch) ? p.branch : null);
      if (!owner || unsure) continue;
      const key = keyOf(repo, p.number), prior = get(key);
      if (!may(owner.id)) { if (prior && !prior.done) drop(key, prior); continue; }
      put(key, await update(repo, got.viewer, p, owner.id, prior));
      await deliver(key, repo, p.number);
    }
    const open = new Set(got.open.map((p) => p.number));
    for (const number of watched) {
      const key = keyOf(repo, number), s = get(key);
      if (!open.has(number) && s && ['MERGED', 'CLOSED'].includes(got.states[number])) ended(key, repo, number, s, got.states[number]);
    }
    // A remembered pull request that is no longer open is not looked for again.
    if (!got.more) for (const number of known) if (!open.has(number) && !watched.has(number)) put(keyOf(repo, number), { done: true });
  }

  return {
    on,
    // server.mjs, every two minutes (PR_EVERY_MS). No chat that could be woken has a pull request: nothing is read.
    async tick() {
      if (running) return;
      running = true;
      try {
        if (!on()) { forget(); return; }
        for (const { key, s } of states()) if (s.chat && !may(s.chat)) drop(key, s);
        if (now() < waitUntil) return;
        for (const one of wanted().values()) {
          await repository(one);
          if (now() < waitUntil) return;
        }
      } finally { running = false; }
    },
    // asks.mjs, once the user's answer is delivered: news held for that Ask goes along with it.
    async along(id) { for (const x of states()) if (x.s.chat === id && x.s.pending) await deliver(x.key, x.repo, x.number, true); },
    // The GitHub page's row: P9 has stopped waking a chat for this pull request.
    stopped(repo, number) {
      const s = get(keyOf(repo, number));
      return Boolean(on() && s?.capped && s.wakes.filter((t) => t > Math.max(now() - WAKE_WINDOW, chat.lastWord(s.chat))).length >= MAX_WAKES);
    },
    // The Settings switch: the user's own routes only (setup-routes.mjs).
    setOn(value) {
      if (typeof value !== 'boolean') return { status: 400, error: 'request-refused' };
      db.prepare("INSERT INTO prefs (key, value) VALUES ('pr-wake', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(value ? 'on' : 'off');
      if (!value) forget();
      return { on: value };
    },
  };
}
