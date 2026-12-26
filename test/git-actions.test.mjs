// Git actions (SECURITY.md § Git actions): the card's git button. First the label and menu rules per git state
// (apps/web/src/git-state.mjs), then the daemon module (apps/server/git-actions.mjs) on a real temp repository with a bare
// remote.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, readFile, rm, chmod, mkdir, utimes, rename, symlink } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { createServer } from 'node:http';
import { quickAction, menuItems, onDefault, GIT_WHY, viewPr, prFor, prMark, openPr, pushWhy, newBranchText, prRow, prTask, gitSaid } from '../apps/web/src/git-state.mjs';
import { authority } from '../apps/server/authority.mjs';
import { createGit, parsePorcelain, githubRepo, LIMITS, prHover } from '../apps/server/git-actions.mjs';

const ST = (o = {}) => ({ branch: 'feat', op: null, isDefault: false, defaultBranch: 'main', files: [], upstream: 'origin/feat', upRemote: 'origin', head: 'a'.repeat(40), ahead: 0, behind: 0, aheadOfDefault: 1, remote: 'origin', ...o });
const one = [{ path: 'a.txt' }];
// GitHub's answer to the PR state read (GraphQL), as JSON: squash only allowed unless methods says otherwise.
const GQ = ({ state = 'OPEN', mergeable = 'MERGEABLE', review = 'APPROVED', checks = 'SUCCESS', draft = false, head = 'a'.repeat(40), failing = [], methods = ['squash'], base = 'main' } = {}) => JSON.stringify({ data: { repository: {
  squashMergeAllowed: methods.includes('squash'), mergeCommitAllowed: methods.includes('merge'), rebaseMergeAllowed: methods.includes('rebase'),
  pullRequest: { id: 'PR_kw1', state, isDraft: draft, mergeable, reviewDecision: review, headRefOid: head, baseRefName: base,
    commits: { nodes: [{ commit: { statusCheckRollup: checks ? { state: checks, contexts: { nodes: failing } } : null } }] } } } } });
const DET = (o = {}) => ({ id: 'PR_kw1', state: 'OPEN', isDraft: false, mergeable: 'MERGEABLE', review: 'APPROVED', checks: 'SUCCESS', failing: [], headOid: 'a'.repeat(40), base: 'main', methods: ['squash'], ...o });

test('Git actions: the button follows the state, and each off step says why', () => {
  const q = (o) => { const r = quickAction(ST(o)); return r.disabled ? 'off:' + r.label : r.label + '>' + r.action; };
  const m0 = (o) => Object.fromEntries(menuItems(ST(o)).map(i => [i.action, i.why || 'on']));
  assert.equal(q({ files: one }), 'Commit>commit');
  assert.equal(quickAction(ST({ files: one, isDefault: true })).confirmDefault, true);
  assert.equal(quickAction(ST({ files: one })).confirmDefault, undefined);
  // A default branch P9 cannot tell counts as one; an unfinished merge turns Commit off.
  assert.equal(quickAction(ST({ files: one, defaultBranch: null })).confirmDefault, true); assert.equal(onDefault(ST({ defaultBranch: null })), true);
  assert.match(quickAction(ST({ files: one, op: 'merge' })).why, /merge is not finished/); assert.match(menuItems(ST({ files: one, op: 'rebase' }))[0].why, /rebase/);
  assert.equal(q({}), 'off:Up to date');
  // Push: commits the upstream lacks, or a branch with no upstream yet; behind it, Pull says why; no remote or commit, off.
  assert.equal(q({ ahead: 2 }), 'Push>push'); assert.equal(q({ upstream: null, upRemote: null }), 'Push>push');
  assert.equal(q({ ahead: 1, behind: 1, upBranch: 'feat' }), 'off:Pull'); assert.match(quickAction(ST({ ahead: 1, behind: 1, upBranch: 'feat' })).why, /both have new commits/);
  // Pull: behind a remote upstream, the button pulls; the menu's Pull is on for any remote upstream (it fetches first).
  assert.equal(q({ behind: 2, upBranch: 'feat' }), 'Pull>pull'); assert.match(pushWhy(ST({ behind: 1 })), /1 commit this branch lacks: pull first/);
  assert.equal(menuItems(ST({ behind: 2, upBranch: 'feat' }))[2].label, 'Pull 2 commits'); assert.equal(menuItems(ST({ upBranch: 'feat' }))[2].disabled, false);
  assert.match(m0({ upstream: null, upRemote: null }).pull, /does not track a remote branch/); assert.match(m0({ upBranch: 'feat', upLocal: true }).pull, /local|another branch|this clone/i);
  assert.match(m0({ upBranch: 'feat', op: 'merge' }).pull, /merge is not finished/);
  assert.equal(q({ remote: null, upstream: null, upRemote: null }), 'off:No changes'); assert.equal(q({ head: null, upstream: null, upRemote: null }), 'off:No changes');
  assert.match(m0({ remote: null, upstream: null }).push, /no remote/); assert.match(m0({ head: null, upstream: null }).push, /no commit/);
  // Detached: the button switches to the default branch (main when P9 cannot tell); the daemon refuses a dirty tree.
  assert.equal(q({ branch: null }), 'Switch to main>switch-main'); assert.equal(q({ branch: null, defaultBranch: 'trunk' }), 'Switch to trunk>switch-main');
  assert.equal(q({ branch: null, op: 'rebase' }), 'off:Commit');
  assert.equal(quickAction(null).disabled, true);
  assert.match(quickAction({ error: 'not-a-repo' }).why, /not a git repository/);
  const m = (o) => Object.fromEntries(menuItems(ST(o)).map(i => [i.action, i.why || 'on']));
  assert.deepEqual(m({ files: one }), { commit: 'on', push: 'Everything is pushed.', pull: GIT_WHY['no-upstream'], 'view-pr': 'Looking for a pull request…', 'open-pr': 'Looking for a pull request…' });
  assert.deepEqual(m({ ahead: 1 }), { commit: 'No changes to commit.', push: 'on', pull: GIT_WHY['no-upstream'], 'view-pr': 'Looking for a pull request…', 'open-pr': 'Looking for a pull request…' });
  assert.match(m({ branch: null }).commit, /Detached/);
});

test('Git actions: porcelain v2 parse keeps renames whole, copies as new files, and spaces in names', () => {
  const t = ['# branch.oid abc', '# branch.head feat', '# branch.upstream origin/feat', '# branch.ab +2 -1',
    '1 .M N... 100644 100644 100644 a b my file.txt', '2 R. N... 100644 100644 100644 a b R100 new.txt', 'old.txt', '2 A. N... 000000 100644 100644 0 b C100 copy.txt', 'src.txt', '? un tracked.md', ''].join('\0');
  assert.deepEqual(parsePorcelain(t), { branch: 'feat', head: 'abc', upstream: 'origin/feat', gone: false, ahead: 2, behind: 1, files: [
    { path: 'my file.txt', xy: '.M' }, { path: 'new.txt', xy: 'R.', from: 'old.txt' }, { path: 'copy.txt', xy: 'A.' }, { path: 'un tracked.md', xy: '??' }] }, 'a copy keeps no old name: committing it alone must not delete its source');
  assert.equal(parsePorcelain('# branch.head (detached)\0').branch, null); assert.equal(parsePorcelain('# branch.oid (initial)\0').head, null);
});

// A real repository with a bare remote.
async function setup() {
  const top = await mkdtemp(path.join(os.tmpdir(), 'p9-git-')), repo = path.join(top, 'repo'), bare = path.join(top, 'remote.git'), bin = path.join(top, 'bin');
  const g = (cwd, ...a) => execFileSync('git', a, { cwd, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: os.devNull, GIT_CONFIG_NOSYSTEM: '1' } });
  await mkdir(repo); await mkdir(bin);
  g(top, 'init', '-q', '--bare', '-b', 'main', bare);
  g(repo, 'init', '-q', '-b', 'main'); g(repo, 'config', 'user.name', 'T'); g(repo, 'config', 'user.email', 't@example.invalid');
  g(repo, 'config', 'commit.gpgsign', 'false');
  // A remote URL rewritten to the bare folder (config keeps the URL as written).
  g(repo, 'remote', 'add', 'origin', 'https://github.com/example/repo.git');
  g(repo, 'config', `url.${bare}.insteadOf`, 'https://github.com/example/repo.git');
  await writeFile(path.join(repo, 'base.txt'), 'base\n'); g(repo, 'add', '.'); g(repo, 'commit', '-qm', 'base');
  g(repo, 'push', '-q', '-u', 'origin', 'main'); g(repo, 'remote', 'set-head', 'origin', 'main');
  const id = randomUUID();
  const git = createGit({ link: { row: (x) => (x === id ? { id } : null), cwd: async () => repo } });
  const root = g(repo, 'rev-parse', '--show-toplevel').trim(); // the folder the card shows and every action names
  const head = () => g(repo, 'rev-parse', 'HEAD').trim();
  return { top, repo, root, bare, bin, id, git, g, head };
}

test('Git actions: Work on PR makes a worktree on the PR branch beside the checkout, or reuses the one on it', async (t) => {
  const s = await setup(), PATH = process.env.PATH; process.env.PATH = s.bin + path.delimiter + PATH;
  t.after(async () => { process.env.PATH = PATH; await rm(s.top, { recursive: true, force: true }); });
  const { id, repo, root, g } = s;
  // The PR's branch is only on the remote: no local branch and no remote-tracking ref, so Work on PR fetches it.
  g(repo, 'switch', '-q', '-c', 'fix'); await writeFile(path.join(repo, 'f.txt'), 'f\n'); g(repo, 'add', '.'); g(repo, 'commit', '-qm', 'fix');
  g(repo, 'push', '-q', 'origin', 'fix'); g(repo, 'switch', '-q', 'main'); g(repo, 'branch', '-q', '-D', 'fix'); g(repo, 'update-ref', '-d', 'refs/remotes/origin/fix');
  const tip = g(s.bare, 'rev-parse', 'refs/heads/fix').trim();
  // A single-branch clone's origin maps only main: a new branch's upstream is set without --track, which it would refuse.
  g(repo, 'config', 'remote.origin.fetch', '+refs/heads/main:refs/remotes/origin/main');
  // gh answers the PR read from pull.json, or 404 without one.
  const pull = path.join(s.top, 'pull.json'), log = path.join(s.top, 'gh.log');
  await writeFile(path.join(s.bin, 'gh'), `#!/bin/sh\necho "$*" >> "${log}"\n[ -f "${pull}" ] || { echo "HTTP 404" >&2; exit 1; }\ncat "${pull}"\n`);
  await chmod(path.join(s.bin, 'gh'), 0o755);
  let sha = tip; // the PR's head as GitHub answers it
  const pr = (o = {}) => writeFile(pull, JSON.stringify({ state: 'open', head: { ref: 'fix', sha, repo: { full_name: 'example/repo' } }, ...o }));
  const refused = new Set();
  const make = (link) => createGit({ link: { row: (x) => (x === id ? { id } : null), cwd: async () => repo, githubOf: () => ({ repo: 'example/repo', folder: repo }),
    gitCheckout: async (f) => f, chatFolder: async (d) => { if (refused.has(d)) throw new Error('unsafe-path'); return d; }, ...link } });
  const git = make();
  const work = (n, x = git) => x.act(id, { action: 'work-pr', number: n });
  await pr();
  const at = root + '-pr-7', fetched = () => g(repo, 'for-each-ref', 'refs/remotes/origin/fix').trim() !== '';
  // A phone revoked before the fetch, then one revoked during it: the steps after the revoke do not run.
  for (const [passes, came] of [[1, false], [2, true]]) {
    let n = 0;
    await assert.rejects(authority.run(() => ++n <= passes, () => work(7)), /session-ended/);
    assert.deepEqual([fetched(), existsSync(at)], [came, false], `revoked after ${passes} checks`);
  }
  let r = await work(7);
  assert.equal(r.status, 200, JSON.stringify(r)); assert.deepEqual([r.folder, r.branch, r.reused, r.notPrHead], [at, 'fix', false, undefined]);
  // Its upstream is set (a single-branch clone cannot resolve @{u} as a remote-tracking name, so the config is read).
  const up = () => [g(at, 'config', 'branch.fix.remote').trim(), g(at, 'config', 'branch.fix.merge').trim()];
  assert.deepEqual([g(at, 'branch', '--show-current').trim(), g(at, 'rev-parse', 'HEAD').trim(), ...up()], ['fix', tip, 'origin', 'refs/heads/fix']);
  assert.equal(g(repo, 'branch', '--show-current').trim(), 'main', 'the checkout stays where it was');
  assert.match(await readFile(log, 'utf8'), /^api --hostname github\.com repos\/example\/repo\/pulls\/7$/m);
  // Again, or another PR on the same branch: the worktree already on it, nothing made.
  r = await work(7); assert.deepEqual([r.status, r.folder, r.reused], [200, at, true], JSON.stringify(r));
  r = await work(11); assert.deepEqual([r.status, r.folder, r.reused], [200, at, true], JSON.stringify(r));
  assert.equal(existsSync(root + '-pr-11'), false);
  // The folder deleted by hand (git keeps it registered, prunable): Work on PR makes it again. Another worktree whose
  // folder is away at that moment (a drive not mounted) keeps its record.
  const away = root + '-away'; g(repo, 'worktree', 'add', '-q', '-b', 'away', away, 'main'); await rename(away, away + '.off');
  await rm(at, { recursive: true, force: true });
  r = await work(7); assert.deepEqual([r.status, r.folder, r.reused], [200, at, false], JSON.stringify(r));
  await rename(away + '.off', away); assert.match(g(repo, 'worktree', 'list', '--porcelain'), new RegExp('^worktree ' + away + '$', 'm'));
  g(repo, 'worktree', 'remove', away);
  // The PR moved on after the worktree was removed: the branch an earlier Work on PR left is moved up to its tip.
  g(repo, 'worktree', 'remove', at);
  const id3 = ['-c', 'user.name=T', '-c', 'user.email=t@example.invalid'];
  const tip2 = g(s.bare, ...id3, 'commit-tree', '-p', tip, '-m', 'more', tip + '^{tree}').trim(); g(s.bare, 'update-ref', 'refs/heads/fix', tip2);
  sha = tip2; await pr();
  r = await work(7); assert.deepEqual([r.status, r.reused, r.notPrHead], [200, false, undefined], JSON.stringify(r));
  assert.deepEqual([g(at, 'rev-parse', 'HEAD').trim(), ...up()], [tip2, 'origin', 'refs/heads/fix']);
  // A local branch with commits of its own is checked out as it is, not moved.
  g(repo, 'worktree', 'remove', at);
  const mine = g(repo, ...id3, 'commit-tree', '-p', tip2, '-m', 'mine', tip2 + '^{tree}').trim(); g(repo, 'update-ref', 'refs/heads/fix', mine);
  r = await work(7); assert.deepEqual([r.status, r.notPrHead], [200, true], JSON.stringify(r)); assert.equal(g(at, 'rev-parse', 'HEAD').trim(), mine);
  // Reused, it still says so.
  r = await work(7); assert.deepEqual([r.status, r.reused, r.notPrHead], [200, true, true], JSON.stringify(r));
  // A local branch of that name is checked out as it is.
  g(repo, 'branch', 'fix2', 'main'); g(repo, 'push', '-q', 'origin', 'fix2'); await pr({ head: { ref: 'fix2', repo: { full_name: 'Example/Repo' } } });
  r = await work(12); assert.deepEqual([r.status, r.reused], [200, false], JSON.stringify(r));
  assert.equal(g(root + '-pr-12', 'rev-parse', 'HEAD').trim(), g(repo, 'rev-parse', 'main').trim());
  // A worktree add that made the branch and folder but exited non-zero (a failing post-checkout hook): the retry reuses
  // the folder and still sets the branch's upstream, so Pull there works.
  const hook = path.resolve(repo, g(repo, 'rev-parse', '--git-path', 'hooks/post-checkout').trim());
  await mkdir(path.dirname(hook), { recursive: true }); await writeFile(hook, '#!/bin/sh\nexit 1\n', { mode: 0o755 });
  g(repo, 'push', '-q', 'origin', 'main:refs/heads/hook'); await pr({ head: { ref: 'hook', repo: { full_name: 'example/repo' } } });
  r = await work(27); await rm(hook); assert.deepEqual([r.status, r.error], [409, 'step-failed'], JSON.stringify(r));
  r = await work(27); assert.deepEqual([r.status, r.reused], [200, true], JSON.stringify(r));
  assert.deepEqual(['remote', 'merge'].map((k) => g(root + '-pr-27', 'config', 'branch.hook.' + k).trim()), ['origin', 'refs/heads/hook']);
  // Work on PR holds the repository's one action lock, the key every worktree of it shares: while its fetch runs, a
  // pull on the checkout is refused busy, not run beside it. A git that marks the fetch's start and holds it there.
  g(repo, 'switch', '-q', '-c', 'fix3'); g(repo, 'push', '-q', 'origin', 'fix3'); g(repo, 'switch', '-q', 'main'); g(repo, 'branch', '-q', '-D', 'fix3');
  g(repo, 'update-ref', '-d', 'refs/remotes/origin/fix3'); await pr({ head: { ref: 'fix3', repo: { full_name: 'example/repo' } } });
  const real = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim(), mark = path.join(s.top, 'fetching');
  await writeFile(path.join(s.bin, 'git'), `#!/bin/sh\ncase " $* " in *" fetch "*) : > "${mark}"; sleep 3 ;; esac\nexec "${real}" "$@"\n`, { mode: 0o755 });
  // The pull runs as an unlinked chat (this test's origin is not the linked repository), through the same daemon side.
  let unlinked = false;
  const both = make({ githubOf: () => (unlinked ? null : { repo: 'example/repo', folder: repo }) });
  const making = work(13, both);
  while (!existsSync(mark)) await new Promise((res) => setTimeout(res, 20));
  unlinked = true; r = await both.act(id, { action: 'pull', root, branch: 'main', head: s.head() }); unlinked = false;
  assert.deepEqual([r.status, r.error], [409, 'busy'], JSON.stringify(r));
  r = await making; await rm(path.join(s.bin, 'git'));
  assert.deepEqual([r.status, r.branch, r.reused], [200, 'fix3', false], JSON.stringify(r));
  // Refused, and nothing made: a fork's PR, a closed one, a bad branch name, a folder already there, one the chat
  // could not start in, an unknown PR, no linked repository, a bad number.
  const none = async (n, status, error, x) => {
    const before = readdirSync(s.top).sort();
    r = await work(n, x); assert.deepEqual([r.status, r.error], [status, error], JSON.stringify(r));
    assert.deepEqual(readdirSync(s.top).sort(), before, error);
  };
  await pr({ head: { ref: 'other', repo: { full_name: 'someone/repo' } } }); await none(20, 409, 'pr-from-fork');
  await pr({ head: { ref: 'other', repo: null } }); await none(20, 409, 'pr-from-fork');
  await pr({ state: 'closed', head: { ref: 'other', repo: { full_name: 'example/repo' } } }); await none(20, 409, 'pr-closed');
  for (const ref of ['--upload-pack=x', 'a..b', '', 5]) { await pr({ head: { ref, repo: { full_name: 'example/repo' } } }); await none(20, 409, 'bad-branch'); }
  await pr({ head: { ref: 'nowhere', repo: { full_name: 'example/repo' } } }); await none(20, 409, 'step-failed');
  await pr({ head: { ref: 'main', repo: { full_name: 'example/repo' } } });
  r = await work(21); assert.deepEqual([r.status, r.folder, r.reused], [200, root, true], 'the PR from main is the checkout itself');
  g(repo, 'push', '-q', 'origin', 'main:side'); await pr({ head: { ref: 'side', repo: { full_name: 'example/repo' } } });
  await mkdir(root + '-pr-22'); await none(22, 409, 'folder-exists');
  refused.add(path.dirname(root)); await none(23, 409, 'folder-refused'); refused.clear();
  refused.add(at); await pr(); await none(7, 409, 'folder-refused'); refused.clear();
  // The parent passes but the made folder does not: the refusal still names the folder git made.
  g(repo, 'branch', 'fix4', 'main'); g(repo, 'push', '-q', 'origin', 'fix4'); await pr({ head: { ref: 'fix4', repo: { full_name: 'example/repo' } } });
  refused.add(root + '-pr-26'); r = await work(26); refused.clear();
  assert.deepEqual([r.status, r.error, r.folder], [409, 'folder-refused', root + '-pr-26'], JSON.stringify(r));
  await rm(pull); await none(24, 404, 'github-reference-unavailable');
  await pr(); await none(25, 409, 'github-not-linked', make({ githubOf: () => null }));
  for (const n of [0, -1, 1.5, '7', 'x', null]) assert.deepEqual([(await work(n)).status, (await work(n)).error], [400, 'bad-pr'], String(n));
  assert.equal((await git.act(id, { action: 'work-pr', number: 7, folder: at })).error, 'bad-folder');
  // Each other refusal ran no git write: the worktrees are the checkout, -pr-7, -pr-12, -pr-13, -pr-27 and the refused -pr-26.
  assert.deepEqual(g(repo, 'worktree', 'list', '--porcelain').split('\n').filter(l => l.startsWith('worktree ')).map(l => path.basename(l.slice(9))).sort(),
    ['repo', 'repo-pr-12', 'repo-pr-13', 'repo-pr-26', 'repo-pr-27', 'repo-pr-7']);
});

test('Git actions: the worktree list names each folder and its chats; a row acts only in a folder git lists', async (t) => {
  const s = await setup(); t.after(() => rm(s.top, { recursive: true, force: true }));
  const { id, repo, root, g } = s;
  g(repo, 'worktree', 'add', '-q', '-b', 'side', path.join(s.top, 'side'));
  g(repo, 'worktree', 'add', '-q', '--detach', path.join(s.top, 'gone'));
  await rm(path.join(s.top, 'gone'), { recursive: true, force: true }); // still listed by git, now prunable
  const side = g(path.join(s.top, 'side'), 'rev-parse', '--show-toplevel').trim();
  const [a, b, c, d] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
  await mkdir(path.join(side, 'pkg')); await symlink(side, path.join(s.top, 'via')); // a chat folder reached through a link: git names the real one
  const git = createGit({ link: { row: (x) => (x === id ? { id } : null), cwd: async () => repo,
    chatsAt: () => [{ id: a, folder: root }, { id: b, folder: path.join(side, 'pkg') }, { id: c, folder: path.join(s.top, 'elsewhere') },
      { id: d, folder: path.join(s.top, 'via', 'pkg') }] } });
  // Each chat goes to the deepest worktree holding its folder, compared as the disk names it; one outside every worktree is in none.
  let r = await git.worktrees(id);
  assert.equal(r.status, 200, JSON.stringify(r)); assert.equal(r.here, root);
  const by = Object.fromEntries(r.worktrees.map(w => [path.basename(w.folder), w]));
  assert.deepEqual(Object.keys(by).sort(), ['gone', 'repo', 'side']);
  assert.deepEqual([by.repo.branch, by.repo.chats, by.side.branch, by.side.chats], ['main', [a], 'side', [b, d]]);
  assert.deepEqual([by.gone.branch, by.gone.prunable, by.gone.chats], [null, true, []]); assert.match(by.gone.head, /^[0-9a-f]{40}$/);
  assert.equal((await git.worktrees(randomUUID())).status, 404);
  // A row's status and commit run in that worktree; the chat's own folder is untouched.
  await writeFile(path.join(side, 'w.txt'), 'w\n'); await writeFile(path.join(repo, 'r.txt'), 'r\n');
  let st = await git.status(id, side);
  assert.equal(st.status, 200); assert.deepEqual([st.root, st.branch, st.files.map(f => f.path)], [side, 'side', ['w.txt']]);
  r = await git.act(id, { folder: side, stamp: st.stamp, root: side, action: 'commit', head: st.head, branch: 'side', message: 'w', files: ['w.txt'] });
  assert.equal(r.status, 200, JSON.stringify(r));
  assert.equal(g(side, 'log', '-1', '--format=%s').trim(), 'w'); assert.equal(g(repo, 'log', '-1', '--format=%s').trim(), 'base');
  assert.match(g(repo, 'status', '--porcelain'), /^\?\? r\.txt$/m);
  // Push from the row asks first like the card's own, then sends that worktree's branch.
  st = await git.status(id, side);
  r = await git.act(id, { folder: side, action: 'push', root: side, branch: 'side', head: st.head });
  assert.equal(r.status, 409); assert.equal(r.error, 'confirm-push', JSON.stringify(r));
  // The worktrees share one repository (its refs and origin): while the row's push runs, the chat's own pull is refused
  // busy, not run beside it. A git that marks the push's start and holds it there.
  const real = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim(), mark = path.join(s.top, 'pushing');
  await writeFile(path.join(s.bin, 'git'), `#!/bin/sh\ncase " $* " in *" push "*) : > "${mark}"; sleep 3 ;; esac\nexec "${real}" "$@"\n`, { mode: 0o755 });
  const had = process.env.PATH; process.env.PATH = s.bin + path.delimiter + had; t.after(() => { process.env.PATH = had; });
  const pushing = git.act(id, { folder: side, action: 'push', root: side, branch: 'side', head: st.head, confirm: r.token });
  while (!existsSync(mark)) await new Promise((res) => setTimeout(res, 20));
  const mid = await git.act(id, { action: 'pull', root, branch: 'main', head: s.head() });
  assert.deepEqual([mid.status, mid.error], [409, 'busy'], JSON.stringify(mid));
  r = await pushing; process.env.PATH = had;
  assert.equal(r.status, 200, JSON.stringify(r)); assert.equal(g(s.bare, 'rev-parse', 'refs/heads/side').trim(), st.head);
  // Pull from the row reads that worktree: its branch is up to date.
  r = await git.act(id, { folder: side, action: 'pull', root: side, branch: 'side', head: st.head });
  assert.equal(r.status, 200, JSON.stringify(r)); assert.equal(r.upToDate, true);
  // Only a folder exactly as git lists it, and one still on disk: not a subfolder, a trailing slash, the parent, or a pruned one.
  for (const folder of [path.join(side, 'pkg'), side + '/', s.top, by.gone.folder, side + '/../side']) {
    r = await git.status(id, folder); assert.deepEqual([r.status, r.error], [409, 'not-a-worktree'], folder);
    r = await git.act(id, { folder, action: 'push', root: side, branch: 'side', head: st.head });
    assert.deepEqual([r.status, r.error], [409, 'not-a-worktree'], folder);
  }
  for (const folder of [5, null, 'x'.repeat(5000)]) assert.equal((await git.status(id, folder)).error, 'bad-folder');
  // A folder on any other action is refused before anything runs.
  for (const action of ['switch-main', 'open-pr', 'merge', 'ready', 'rebase']) {
    r = await git.act(id, { folder: side, action, root: side, branch: 'side' });
    assert.deepEqual([r.status, r.error], [400, 'bad-folder'], action);
  }
});

test('Git actions: a status read the checkout\'s removal overtakes does not make the folder again', async (t) => {
  const { top, repo, bin, id, git } = await setup(); t.after(() => rm(top, { recursive: true, force: true }));
  // A git that moves the checkout away just after it names the git folders, while the read is still out.
  const real = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
  await writeFile(path.join(bin, 'git'), `#!/bin/sh\n"${real}" "$@"; c=$?\ncase "$*" in *--git-common-dir*) mv "${repo}" "${repo}-gone" ;; esac\nexit $c\n`, { mode: 0o755 });
  const had = process.env.PATH; process.env.PATH = bin + path.delimiter + had; t.after(() => { process.env.PATH = had; });
  const st = await git.status(id);
  assert.equal(existsSync(repo), false, 'the removed checkout stays removed');
  assert.equal(st.error, 'status-failed', JSON.stringify(st));
});

test('Git actions: commit only the ticked files, refuse a moved branch, the default branch and a detached HEAD', async (t) => {
  const s = await setup(), PATH = process.env.PATH; process.env.PATH = s.bin + path.delimiter + PATH;
  t.after(async () => { process.env.PATH = PATH; await rm(s.top, { recursive: true, force: true }); });
  const { git, id, repo, g } = s;
  assert.equal((await git.status(randomUUID())).status, 404);
  await writeFile(path.join(repo, 'a.txt'), 'a\n'); await writeFile(path.join(repo, 'b.txt'), 'b\n');
  let st = await git.status(id);
  assert.equal(st.status, 200); assert.equal(st.branch, 'main'); assert.equal(st.isDefault, true); assert.equal(st.defaultBranch, 'main');
  assert.deepEqual(st.files.map(f => f.path).sort(), ['a.txt', 'b.txt']);
  // A local branch named like the remote's (origin/main) does not hide which branch is the default.
  g(repo, 'branch', 'origin/main'); st = await git.status(id);
  assert.equal(st.isDefault, true); assert.equal(st.defaultBranch, 'main');
  // The default branch needs the person's yes; nothing changes without it.
  let r = await git.act(id, { stamp: (await git.status(id)).stamp, root: s.root, action: 'commit', head: s.head(), branch: 'main', message: 'add a', files: ['a.txt'] });
  assert.equal(r.status, 409); assert.equal(r.error, 'default-branch');
  g(repo, 'branch', '-D', 'origin/main');
  // The card showed another branch: nothing changes.
  r = await git.act(id, { stamp: (await git.status(id)).stamp, root: s.root, action: 'commit', head: s.head(), branch: 'feat', message: 'add a', files: ['a.txt'], confirmDefault: true });
  assert.equal(r.error, 'branch-moved'); assert.equal(g(repo, 'rev-list', '--count', 'HEAD').trim(), '1');
  // A path the status did not list is refused.
  r = await git.act(id, { stamp: (await git.status(id)).stamp, root: s.root, action: 'commit', head: s.head(), branch: 'main', message: 'x', files: ['../etc/passwd'], confirmDefault: true });
  assert.equal(r.error, 'file-not-changed');
  // The card showed another folder: nothing changes.
  r = await git.act(id, { stamp: (await git.status(id)).stamp, root: path.join(s.top, 'elsewhere'), action: 'commit', head: s.head(), branch: 'main', message: 'x', files: ['a.txt'], confirmDefault: true });
  assert.equal(r.error, 'folder-moved'); assert.equal(g(repo, 'rev-list', '--count', 'HEAD').trim(), '1');
  // On a branch that is not the default: only a.txt goes in, with no confirm; b.txt stays untracked, and a staged
  // c.txt stays staged and out.
  g(repo, 'switch', '-q', '-c', 'feat');
  await writeFile(path.join(repo, 'c.txt'), 'c\n'); g(repo, 'add', 'c.txt');
  r = await git.act(id, { stamp: (await git.status(id)).stamp, root: s.root, action: 'commit', head: s.head(), branch: 'feat', message: 'add a', files: ['a.txt'] });
  assert.equal(r.status, 200, JSON.stringify(r)); assert.deepEqual(r.done, ['commit']);
  assert.equal(g(repo, 'show', '--name-only', '--format=%s', 'HEAD').trim(), 'add a\n\na.txt');
  assert.match(g(repo, 'status', '--porcelain'), /^A {2}c\.txt$/m); assert.match(g(repo, 'status', '--porcelain'), /^\?\? b\.txt$/m);
  r = await git.act(id, { stamp: (await git.status(id)).stamp, root: s.root, action: 'commit', head: s.head(), branch: 'feat', message: 'x', files: ['b.txt'] });
  assert.equal(r.status, 200, JSON.stringify(r)); assert.equal(g(repo, 'branch', '--show-current').trim(), 'feat');
  await writeFile(path.join(repo, 'b.txt'), 'b1\n');
  r = await git.act(id, { stamp: (await git.status(id)).stamp, root: s.root, action: 'commit', head: s.head(), branch: 'feat', message: '  ', files: ['b.txt'] });
  assert.equal(r.error, 'bad-message');
  // Detached HEAD refuses.
  await writeFile(path.join(repo, 'b.txt'), 'b2\n'); g(repo, 'checkout', '-q', '--detach');
  r = await git.act(id, { stamp: (await git.status(id)).stamp, root: s.root, action: 'commit', head: s.head(), branch: 'feat', message: 'x', files: ['b.txt'] });
  assert.equal(r.error, 'detached');
  r = await git.act(id, { stamp: (await git.status(id)).stamp, root: s.root, action: 'rebase', branch: 'feat' });
  assert.equal(r.error, 'bad-action');
});

test('Git actions: Commit on a new branch makes it from the seen commit, moves the checkout there and leaves the old branch', async (t) => {
  const s = await setup(), PATH = process.env.PATH; process.env.PATH = s.bin + path.delimiter + PATH;
  t.after(async () => { process.env.PATH = PATH; await rm(s.top, { recursive: true, force: true }); });
  const { git, id, repo, g } = s;
  await writeFile(path.join(repo, 'a.txt'), 'a\n'); await writeFile(path.join(repo, 'b.txt'), 'b\n'); g(repo, 'add', 'b.txt');
  const main0 = s.head(), go = async (o) => git.act(id, { stamp: (await git.status(id)).stamp, root: s.root, action: 'commit', head: s.head(), branch: 'main', message: 'add a', files: ['a.txt'], ...o });
  // A name git refuses, one starting with -, and one already there: nothing changes.
  for (const n of ['a..b', '-x', 'has space', 'HEAD~1', '']) { const r = await go({ newBranch: n }); assert.equal(r.error, 'bad-new-branch', n); }
  g(repo, 'branch', 'taken'); assert.equal((await go({ newBranch: 'taken' })).error, 'branch-exists'); g(repo, 'branch', '-D', 'taken');
  // The card saw another commit: refused before anything is made.
  let r = await git.act(id, { stamp: (await git.status(id)).stamp, root: s.root, action: 'commit', head: 'f'.repeat(40), branch: 'main', message: 'x', files: ['a.txt'], newBranch: 'topic' });
  assert.equal(r.error, 'branch-moved'); assert.throws(() => g(repo, 'rev-parse', '--verify', '--quiet', 'refs/heads/topic'));
  assert.equal(s.head(), main0); assert.equal(g(repo, 'branch', '--show-current').trim(), 'main');
  // On the default branch with no confirm: the commit goes on topic, made from main's commit; main stays; git switches
  // HEAD to topic itself, so post-checkout runs with git's arguments (old commit, new commit, 1 for a branch switch).
  const hooks = path.join(repo, '.git/hooks'), sawCheckout = path.join(s.top, 'post-checkout-saw');
  await writeFile(path.join(hooks, 'post-checkout'), `#!/bin/sh\necho "$1 $2 $3 $(git branch --show-current)" > "${sawCheckout}"\n`); await chmod(path.join(hooks, 'post-checkout'), 0o755);
  r = await go({ newBranch: 'topic' });
  assert.equal(r.status, 200, JSON.stringify(r)); assert.deepEqual(r.done, ['commit', 'switch']); assert.equal(r.branch, 'topic'); assert.equal(r.switched, true);
  assert.equal((await readFile(sawCheckout, 'utf8')).trim(), `${main0} ${g(repo, 'rev-parse', 'topic').trim()} 1 topic`); await rm(path.join(hooks, 'post-checkout'));
  assert.equal(g(repo, 'branch', '--show-current').trim(), 'topic'); assert.equal(g(repo, 'rev-parse', 'main').trim(), main0);
  assert.equal(g(repo, 'rev-parse', 'topic^').trim(), main0); assert.equal(g(repo, 'show', '--name-only', '--format=%s', 'topic').trim(), 'add a\n\na.txt');
  assert.equal(r.git.branch, 'topic'); assert.equal(r.git.files.find(f => f.path === 'a.txt'), undefined);
  // The staging: a.txt matches the new commit, the staged b.txt stays staged; the working tree is untouched.
  assert.match(g(repo, 'status', '--porcelain'), /^A {2}b\.txt$/m); assert.doesNotMatch(g(repo, 'status', '--porcelain'), /a\.txt/);
  // HEAD's log says where it moved, so switch - goes back; the branch's own log has its start.
  assert.match(g(repo, 'reflog', '-1', '--format=%gs', 'HEAD'), /^checkout: moving from main to topic$/m);
  assert.match(g(repo, 'reflog', '-1', '--format=%gs', 'topic'), /commit on a new branch: add a/);
  assert.equal(existsSync(path.join(repo, '.git', 'HEAD.lock')), false); assert.equal(existsSync(path.join(repo, '.git', 'index.lock')), false);
  g(repo, 'switch', '-q', '-'); assert.equal(g(repo, 'branch', '--show-current').trim(), 'main');
  // A post-checkout hook that fails after git moved the folder: the commit and the switch stand, git's words come back, and
  // the toast warns with them instead of a clean success.
  await writeFile(path.join(hooks, 'post-checkout'), '#!/bin/sh\necho "hook broke here" >&2\nexit 1\n'); await chmod(path.join(hooks, 'post-checkout'), 0o755);
  await writeFile(path.join(repo, 'h.txt'), 'h\n');
  r = await git.act(id, { stamp: (await git.status(id)).stamp, root: s.root, action: 'commit', head: s.head(), branch: 'main', message: 'add h', files: ['h.txt'], newBranch: 'hooked' });
  await rm(path.join(hooks, 'post-checkout'));
  assert.equal(r.status, 200, JSON.stringify(r)); assert.match(r.switched, /hook broke here/); assert.equal(r.git.branch, 'hooked');
  assert.equal(newBranchText(r, 'hooked'), 'Committed on the new branch hooked, now checked out. Git reported an error while switching: hook broke here');
  assert.equal(newBranchText({ switched: true, git: { branch: 'hooked' } }, 'hooked'), 'Committed on the new branch hooked, now checked out.');
  g(repo, 'switch', '-q', 'main');
  // Another git command holding HEAD's lock (a switch under way): no branch is made, the checkout stays, git says why.
  g(repo, 'switch', '-q', 'topic'); await writeFile(path.join(repo, 'c.txt'), 'c\n');
  await writeFile(path.join(repo, '.git', 'HEAD.lock'), '');
  r = await git.act(id, { stamp: (await git.status(id)).stamp, root: s.root, action: 'commit', head: s.head(), branch: 'topic', message: 'add c', files: ['c.txt'], newBranch: 'next' });
  await rm(path.join(repo, '.git', 'HEAD.lock'));
  assert.deepEqual([r.error, r.step, r.done], ['step-failed', 'commit', []], JSON.stringify(r)); assert.match(r.output, /HEAD\.lock/);
  assert.equal(g(repo, 'branch', '--show-current').trim(), 'topic'); assert.throws(() => g(repo, 'rev-parse', '--verify', '--quiet', 'refs/heads/next'));
  // Git refuses the switch: the commit stands on the new branch, the checkout stays on topic and the answer says why.
  const real = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
  await writeFile(path.join(s.bin, 'git'), `#!/bin/sh\ncase "$*" in *"switch "*"--no-guess"*) echo "fatal: cannot switch here" >&2; exit 128 ;; esac\nexec "${real}" "$@"\n`); await chmod(path.join(s.bin, 'git'), 0o755);
  const topic0 = s.head();
  r = await git.act(id, { stamp: (await git.status(id)).stamp, root: s.root, action: 'commit', head: topic0, branch: 'topic', message: 'add c', files: ['c.txt'], newBranch: 'next' });
  await rm(path.join(s.bin, 'git'));
  assert.equal(r.status, 200, JSON.stringify(r)); assert.deepEqual(r.done, ['commit']); assert.match(String(r.switched), /cannot switch here/);
  assert.equal(r.git.branch, 'topic'); assert.equal(g(repo, 'rev-parse', 'topic').trim(), topic0); assert.equal(g(repo, 'rev-parse', 'next^').trim(), topic0);
  // A post-commit hook that moves the checkout: the answer's status is read after it, so it names where the folder is.
  await writeFile(path.join(repo, 'd.txt'), 'd\n');
  await writeFile(path.join(hooks, 'post-commit'), '#!/bin/sh\ngit switch -q main\n'); await chmod(path.join(hooks, 'post-commit'), 0o755);
  r = await git.act(id, { stamp: (await git.status(id)).stamp, root: s.root, action: 'commit', head: s.head(), branch: 'topic', message: 'add d', files: ['d.txt'], newBranch: 'later' });
  await rm(path.join(hooks, 'post-commit'));
  assert.equal(r.status, 200, JSON.stringify(r)); assert.equal(r.switched, true); assert.equal(r.git.branch, 'main'); assert.equal(g(repo, 'branch', '--show-current').trim(), 'main');
});

test('Git actions: a failing hook stops the commit and its output comes back', async (t) => {
  const s = await setup(), PATH = process.env.PATH; process.env.PATH = s.bin + path.delimiter + PATH;
  t.after(async () => { process.env.PATH = PATH; await rm(s.top, { recursive: true, force: true }); });
  await writeFile(path.join(s.repo, '.git/hooks/pre-commit'), '#!/bin/sh\necho "lint says no" >&2\nexit 1\n'); await chmod(path.join(s.repo, '.git/hooks/pre-commit'), 0o755);
  s.g(s.repo, 'switch', '-q', '-c', 'feat');
  await writeFile(path.join(s.repo, 'a.txt'), 'a\n');
  const r = await s.git.act(s.id, { stamp: (await s.git.status(s.id)).stamp, root: s.root, action: 'commit', head: s.head(), branch: 'feat', message: 'a', files: ['a.txt'] });
  assert.equal(r.status, 409); assert.equal(r.error, 'step-failed'); assert.equal(r.step, 'hook'); assert.match(r.output, /lint says no/);
  assert.equal(s.g(s.repo, 'rev-list', '--count', 'HEAD').trim(), '1');
});

test('Git actions: a picked name is never a pattern, a refused commit keeps the staging, reads run no filter, a package folder commits its repo path', async (t) => {
  const s = await setup(), PATH = process.env.PATH; process.env.PATH = s.bin + path.delimiter + PATH;
  t.after(async () => { process.env.PATH = PATH; await rm(s.top, { recursive: true, force: true }); });
  const { git, id, repo, g } = s;
  g(repo, 'switch', '-q', '-c', 'feat');
  // notes[1].txt picked, notes1.txt not: as a pattern the brackets would match notes1.txt too.
  await writeFile(path.join(repo, 'notes[1].txt'), 'x\n'); await writeFile(path.join(repo, 'notes1.txt'), 'y\n');
  let r = await git.act(id, { stamp: (await git.status(id)).stamp, root: s.root, action: 'commit', head: s.head(), branch: 'feat', message: 'n', files: ['notes[1].txt'] });
  assert.equal(r.status, 200, JSON.stringify(r)); assert.equal(g(repo, 'show', '--name-only', '--format=', 'HEAD').trim(), 'notes[1].txt');
  assert.match(g(repo, 'status', '--porcelain'), /^\?\? notes1\.txt$/m);
  // A refused commit: the half-staged file keeps its staged copy, and the new file is not left in the index.
  await writeFile(path.join(repo, 'base.txt'), 'staged\n'); g(repo, 'add', 'base.txt'); await writeFile(path.join(repo, 'base.txt'), 'working\n');
  await writeFile(path.join(repo, '.git/hooks/pre-commit'), '#!/bin/sh\nexit 1\n'); await chmod(path.join(repo, '.git/hooks/pre-commit'), 0o755);
  r = await git.act(id, { stamp: (await git.status(id)).stamp, root: s.root, action: 'commit', head: s.head(), branch: 'feat', message: 'b', files: ['base.txt', 'notes1.txt'] });
  assert.equal(r.error, 'step-failed'); assert.equal(r.step, 'hook');
  assert.equal(g(repo, 'show', ':base.txt'), 'staged\n'); assert.match(g(repo, 'status', '--porcelain'), /^\?\? notes1\.txt$/m);
  await rm(path.join(repo, '.git/hooks/pre-commit')); g(repo, 'reset', '-q'); g(repo, 'checkout', '-q', '--', 'base.txt');
  // A content filter on a file whose stat changed: the status read must not run it.
  const mark = path.join(s.top, 'filter-ran');
  g(repo, 'config', 'filter.mark.clean', `sh -c 'touch "${mark}"; cat'`); await writeFile(path.join(repo, '.gitattributes'), 'f.txt filter=mark\n');
  await writeFile(path.join(repo, 'f.txt'), 'f\n'); g(repo, 'add', '.gitattributes', 'f.txt'); g(repo, 'commit', '-qm', 'f'); await rm(mark, { force: true });
  const later = new Date(Date.now() + 5000); await import('node:fs/promises').then(fs => fs.utimes(path.join(repo, 'f.txt'), later, later));
  assert.equal((await git.status(id)).status, 200);
  await assert.rejects(readFile(mark), { code: 'ENOENT' }, 'the status read ran the clean filter');
  // A chat linked to a package folder: the card lists the repository path, and the commit takes it.
  await mkdir(path.join(repo, 'pkg')); await writeFile(path.join(repo, 'pkg', 'x.txt'), 'x\n');
  const pkg = createGit({ link: { row: (x) => (x === id ? { id } : null), cwd: async () => path.join(repo, 'pkg') } });
  const ps = await pkg.status(id); assert.equal(ps.root, s.root); assert.ok(ps.files.some(f => f.path === 'pkg/x.txt'), JSON.stringify(ps.files));
  r = await pkg.act(id, { stamp: ps.stamp, root: s.root, action: 'commit', head: s.head(), branch: 'feat', message: 'pkg', files: ['pkg/x.txt'] });
  assert.equal(r.status, 200, JSON.stringify(r)); assert.equal(g(repo, 'show', '--name-only', '--format=', 'HEAD').trim(), 'pkg/x.txt');
  // A hook sees only what the commit holds, and a hook that edits a new file and refuses leaves it out of the index.
  await writeFile(path.join(repo, 'h1.txt'), 'h\n'); await writeFile(path.join(repo, 'h2.txt'), 'h\n');
  await writeFile(path.join(repo, '.git/hooks/pre-commit'), `#!/bin/sh\ngit diff --cached --name-only > "${s.top}/hook-saw"\necho more >> h1.txt\nexit 1\n`); await chmod(path.join(repo, '.git/hooks/pre-commit'), 0o755);
  r = await git.act(id, { stamp: (await git.status(id)).stamp, root: s.root, action: 'commit', head: s.head(), branch: 'feat', message: 'h', files: ['h1.txt'] });
  assert.equal(r.error, 'step-failed');
  assert.equal((await readFile(path.join(s.top, 'hook-saw'), 'utf8')).trim(), 'h1.txt');
  assert.equal(g(repo, 'ls-files', '--stage', '--', 'h1.txt'), ''); assert.match(g(repo, 'status', '--porcelain'), /^\?\? h1\.txt$/m);
  await rm(path.join(repo, '.git/hooks/pre-commit'));
  assert.deepEqual(readdirSync(path.join(repo, '.git')).filter(n => n.startsWith('p9-commit-')), [], 'no private index left behind');
  // A staged submodule pointer change stays listed.
  const sha = g(repo, 'rev-parse', 'HEAD').trim(), sha2 = g(repo, 'rev-parse', 'HEAD~1').trim();
  g(repo, 'update-index', '--add', '--cacheinfo', `160000,${sha},sub`); g(repo, 'commit', '-qm', 'sub');
  g(repo, 'update-index', '--cacheinfo', `160000,${sha2},sub`);
  assert.ok((await git.status(id)).files.some(f => f.path === 'sub'), 'the staged pointer change is hidden');
  g(repo, 'update-index', '--cacheinfo', `160000,${sha},sub`);
  // A filter added to the config while the read runs (right after P9 copied the config): the status never runs it.
  const real = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim(), late = path.join(s.top, 'late-ran');
  await writeFile(path.join(repo, '.gitattributes'), 'f.txt filter=mark\ng.txt filter=late\n'); await writeFile(path.join(repo, 'g.txt'), 'g\n');
  g(repo, 'add', '.gitattributes', 'g.txt'); g(repo, 'commit', '-qm', 'g'); await rm(mark, { force: true }); // git add here may run it; the read must not
  await import('node:fs/promises').then(fs => fs.utimes(path.join(repo, 'g.txt'), later, later));
  await writeFile(path.join(s.bin, 'git'), `#!/bin/sh\n"${real}" "$@"; c=$?\ncase "$*" in *"config --list"*) "${real}" config filter.late.clean "sh -c 'touch ${late}; cat'" ;; esac\nexit $c\n`); await chmod(path.join(s.bin, 'git'), 0o755);
  assert.equal((await git.status(id)).status, 200); await rm(path.join(s.bin, 'git'));
  assert.equal(g(repo, 'config', '--get', 'filter.late.clean').length > 0, true, 'the filter was added during the read');
  assert.equal(existsSync(late), false, 'the status read ran a filter added during it'); assert.equal(existsSync(mark), false);
  assert.deepEqual(readdirSync(path.join(repo, '.git')).filter(n => n.startsWith('p9-status-')), [], 'no stand-in folder left behind');
  // The config cannot be copied: the read stops instead of reading the repository's own.
  await writeFile(path.join(s.bin, 'git'), `#!/bin/sh\ncase "$*" in *"config --list"*) exit 3 ;; esac\nexec "${real}" "$@"\n`); await chmod(path.join(s.bin, 'git'), 0o755);
  const bad = await git.status(id);
  assert.equal(bad.error, 'status-failed'); assert.equal(Array.isArray(bad.files), false);
  // Stopped by a signal (as a timeout stops it) with no output: the read stops too.
  await writeFile(path.join(s.bin, 'git'), `#!/bin/sh\ncase "$*" in *"config --list"*) kill -TERM $$ ;; esac\nexec "${real}" "$@"\n`);
  const killed = await git.status(id); await rm(path.join(s.bin, 'git'));
  assert.equal(killed.error, 'status-failed');
});

test('Git actions: the branch moves only from the commit the card saw, a hook cannot add files, an unfinished merge and an unknown default refuse', async (t) => {
  const s = await setup(), PATH = process.env.PATH; process.env.PATH = s.bin + path.delimiter + PATH;
  t.after(async () => { process.env.PATH = PATH; await rm(s.top, { recursive: true, force: true }); });
  const { git, id, repo, g } = s, hookAt = path.join(repo, '.git/hooks/pre-commit');
  const hookDoes = async (body) => { await writeFile(hookAt, '#!/bin/sh\n' + body + '\n'); await chmod(hookAt, 0o755); };
  const real = (cmd) => `env -u GIT_INDEX_FILE sh -c '${cmd}'`; // as another program in the checkout, on the real index
  g(repo, 'switch', '-q', '-c', 'feat');
  // Another program moves the branch while P9 builds its commit (plumbing, which takes no index lock): the branch keeps
  // that commit, P9 adds none, staging untouched.
  await writeFile(path.join(repo, 'mine.txt'), 'm\n'); await writeFile(path.join(repo, 'theirs.txt'), 't\n');
  await hookDoes(real('c=$(git commit-tree HEAD^{tree} -p HEAD -m agent) && git update-ref refs/heads/feat $c'));
  const seen = s.head();
  let r = await git.act(id, { stamp: (await git.status(id)).stamp, root: s.root, action: 'commit', head: seen, branch: 'feat', message: 'mine', files: ['mine.txt'] });
  assert.equal(r.error, 'branch-moved', JSON.stringify(r));
  assert.equal(g(repo, 'log', '-1', '--format=%s').trim(), 'agent'); assert.equal(g(repo, 'rev-parse', 'HEAD~1').trim(), seen);
  assert.match(g(repo, 'status', '--porcelain'), /^\?\? mine\.txt$/m);
  // The card's commit is not the branch's any more: refused before anything runs.
  r = await git.act(id, { stamp: (await git.status(id)).stamp, root: s.root, action: 'commit', head: seen, branch: 'feat', message: 'mine', files: ['mine.txt'] });
  assert.equal(r.error, 'branch-moved');
  // Another program points HEAD at another branch meanwhile (plumbing): nothing lands on either branch.
  await hookDoes(real('git branch other && git symbolic-ref HEAD refs/heads/other'));
  const was = s.head();
  r = await git.act(id, { stamp: (await git.status(id)).stamp, root: s.root, action: 'commit', head: was, branch: 'feat', message: 'mine', files: ['mine.txt'] });
  assert.equal(r.error, 'branch-moved'); assert.equal(g(repo, 'rev-parse', 'feat').trim(), was); assert.equal(g(repo, 'rev-parse', 'other').trim(), was);
  g(repo, 'switch', '-q', 'feat');
  // A hook that stages a file the person did not pick: refused, branch and staging as they were.
  await writeFile(path.join(repo, 'skip.txt'), 's\n'); await hookDoes('git add skip.txt');
  r = await git.act(id, { stamp: (await git.status(id)).stamp, root: s.root, action: 'commit', head: was, branch: 'feat', message: 'mine', files: ['mine.txt'] });
  assert.equal(r.error, 'hook-added'); assert.deepEqual(r.files, ['skip.txt']); assert.equal(s.head(), was);
  assert.equal(g(repo, 'diff', '--cached', '--name-only').trim(), '');
  // A hook that edits a picked file: the commit holds what the hook staged, and the hook messages run.
  await hookDoes('echo fixed > mine.txt; git add mine.txt');
  await writeFile(path.join(repo, '.git/hooks/commit-msg'), '#!/bin/sh\necho "Signed: hook" >> "$1"\n'); await chmod(path.join(repo, '.git/hooks/commit-msg'), 0o755);
  r = await git.act(id, { stamp: (await git.status(id)).stamp, root: s.root, action: 'commit', head: was, branch: 'feat', message: 'mine', files: ['mine.txt'] });
  assert.equal(r.status, 200, JSON.stringify(r)); assert.equal(g(repo, 'show', 'HEAD:mine.txt'), 'fixed\n');
  assert.equal(g(repo, 'log', '-1', '--format=%B').trim(), 'mine\nSigned: hook'); assert.equal(g(repo, 'status', '--porcelain', '--', 'mine.txt'), '');
  assert.match(g(repo, 'reflog', '-1', 'feat'), /commit: mine/);
  await rm(hookAt); await rm(path.join(repo, '.git/hooks/commit-msg'));
  // P9 holds the index lock git takes for a commit: another program's switch and add fail on it, as beside a running
  // git commit, so the commit lands on the branch the person saw and the staging holds only what it committed.
  const lockLog = path.join(s.top, 'lock.log');
  await writeFile(path.join(repo, 'lk.txt'), 'l\n');
  await hookDoes(real(`git switch -q main 2>>${lockLog}; echo sw=$? >>${lockLog}; git add theirs.txt 2>>${lockLog}; echo add=$? >>${lockLog}; exit 0`));
  r = await git.act(id, { stamp: (await git.status(id)).stamp, root: s.root, action: 'commit', head: s.head(), branch: 'feat', message: 'lk', files: ['lk.txt'] });
  assert.equal(r.status, 200, JSON.stringify(r));
  const said = await readFile(lockLog, 'utf8');
  assert.match(said, /index\.lock/); assert.match(said, /sw=[1-9]/); assert.match(said, /add=[1-9]/);
  assert.equal(g(repo, 'branch', '--show-current').trim(), 'feat'); assert.match(said, /sw=[1-9]/);
  assert.equal(g(repo, 'log', '-1', '--format=%s').trim(), 'lk'); assert.match(g(repo, 'status', '--porcelain'), /^\?\? theirs\.txt$/m);
  assert.equal(g(repo, 'diff', '--cached', '--name-only').trim(), ''); assert.ok(!readdirSync(path.join(repo, '.git')).includes('index.lock'));
  // A lock already there: another git command is running, and Commit waits for it.
  await writeFile(path.join(repo, '.git/index.lock'), '');
  r = await git.act(id, { stamp: (await git.status(id)).stamp, root: s.root, action: 'commit', head: s.head(), branch: 'feat', message: 'x', files: ['theirs.txt'] });
  assert.equal(r.error, 'index-locked'); assert.equal(g(repo, 'log', '-1', '--format=%s').trim(), 'lk');
  await rm(path.join(repo, '.git/index.lock')); await rm(hookAt);
  // A switch caught between writing the other branch's index and moving HEAD (git lets go of the index lock in
  // between): the staging no longer matches what the card saw, so nothing is committed.
  const before = await git.status(id);
  g(repo, 'read-tree', 'main'); g(repo, 'checkout-index', '-f', '-a');
  r = await git.act(id, { stamp: before.stamp, root: s.root, action: 'commit', head: s.head(), branch: 'feat', message: 'gap', files: ['theirs.txt'] });
  assert.equal(r.error, 'staging-changed'); assert.equal(g(repo, 'log', '-1', '--format=%s').trim(), 'lk');
  g(repo, 'read-tree', 'HEAD'); g(repo, 'checkout-index', '-f', '-a');
  r = await git.act(id, { root: s.root, action: 'commit', head: s.head(), branch: 'feat', message: 'x', files: ['theirs.txt'] });
  assert.equal(r.error, 'bad-stamp');
  // An unfinished merge: the status says so and Commit refuses; the merge stays for git to finish.
  g(repo, 'switch', '-q', '-c', 'side', 'main'); await writeFile(path.join(repo, 'base.txt'), 'side\n'); g(repo, 'commit', '-qam', 'side');
  g(repo, 'switch', '-q', 'feat'); await writeFile(path.join(repo, 'base.txt'), 'feat\n'); g(repo, 'commit', '-qam', 'feat');
  assert.throws(() => g(repo, 'merge', '-q', 'side'));
  await writeFile(path.join(repo, 'base.txt'), 'both\n'); g(repo, 'add', 'base.txt');
  const st = await git.status(id);
  assert.equal(st.op, 'merge'); assert.equal(quickAction(st).disabled, true);
  r = await git.act(id, { stamp: (await git.status(id)).stamp, root: s.root, action: 'commit', head: s.head(), branch: 'feat', message: 'm', files: ['base.txt'] });
  assert.equal(r.error, 'in-progress'); assert.equal(g(repo, 'rev-parse', '-q', '--verify', 'MERGE_HEAD').trim().length > 0, true);
  g(repo, 'merge', '--abort');
  // A conflict with no operation file (as a no-commit cherry-pick can leave it): unmerged entries refuse on their own.
  assert.throws(() => g(repo, 'cherry-pick', '--no-commit', 'side'));
  await rm(path.join(repo, '.git/CHERRY_PICK_HEAD'), { force: true });
  const um = await git.status(id); assert.equal(um.op, null); assert.equal(um.unmerged, true); assert.equal(quickAction(um).disabled, true);
  r = await git.act(id, { stamp: (await git.status(id)).stamp, root: s.root, action: 'commit', head: s.head(), branch: 'feat', message: 'm', files: ['base.txt'] });
  assert.equal(r.error, 'unmerged'); assert.match(g(repo, 'status', '--porcelain', '--', 'base.txt'), /^UU base\.txt$/m);
  g(repo, 'reset', '-q', '--merge');
  // No remote HEAD: a remote main is no proof of the default, so Commit on trunk needs the yes.
  g(repo, 'switch', '-q', '-c', 'trunk'); g(repo, 'push', '-q', '-u', 'origin', 'trunk'); g(repo, 'remote', 'set-head', 'origin', '-d');
  assert.equal(g(repo, 'rev-parse', '--verify', '--quiet', 'refs/remotes/origin/main').trim().length > 0, true);
  await writeFile(path.join(repo, 't.txt'), 't\n');
  const ts = await git.status(id); assert.equal(ts.defaultBranch, null); assert.equal(quickAction(ts).confirmDefault, true);
  r = await git.act(id, { stamp: (await git.status(id)).stamp, root: s.root, action: 'commit', head: s.head(), branch: 'trunk', message: 't', files: ['t.txt'] });
  assert.equal(r.error, 'default-branch');
  r = await git.act(id, { stamp: (await git.status(id)).stamp, root: s.root, action: 'commit', head: s.head(), branch: 'trunk', message: 't', files: ['t.txt'], confirmDefault: true });
  assert.equal(r.status, 200, JSON.stringify(r));
  // Another program tries to switch branch right after the branch is moved, before the staging is written back: the
  // lock still held refuses it, and the staging matches the new commit on the branch the person saw.
  const realGit = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
  await writeFile(path.join(s.bin, 'git'), `#!/bin/sh\n"${realGit}" "$@"; c=$?\ncase " $* " in *" update-ref "*) [ $c = 0 ] && { "${realGit}" switch -q side; echo $? > ${lockLog}.sw; } ;; esac\nexit $c\n`);
  await chmod(path.join(s.bin, 'git'), 0o755);
  await writeFile(path.join(repo, 'u.txt'), 'u\n');
  r = await git.act(id, { stamp: (await git.status(id)).stamp, root: s.root, action: 'commit', head: s.head(), branch: 'trunk', message: 'u', files: ['u.txt'], confirmDefault: true });
  await rm(path.join(s.bin, 'git'));
  assert.equal(g(repo, 'show', '--name-only', '--format=%s', 'trunk').trim(), 'u\n\nu.txt');
  assert.notEqual((await readFile(lockLog + '.sw', 'utf8')).trim(), '0', 'the switch failed on the lock');
  assert.equal(g(repo, 'branch', '--show-current').trim(), 'trunk'); assert.equal(g(repo, 'status', '--porcelain', '--', 'u.txt'), '');
  // A switch the lock cannot stop (HEAD pointed elsewhere without touching the index) right after the branch moved:
  // the commit stays on the branch the person saw, and the staging of the branch now checked out is left alone.
  g(repo, 'branch', '-q', 'u2side');
  await writeFile(path.join(s.bin, 'git'), `#!/bin/sh\n"${realGit}" "$@"; c=$?\ncase " $* " in *" update-ref "*) [ $c = 0 ] && "${realGit}" symbolic-ref HEAD refs/heads/u2side ;; esac\nexit $c\n`);
  await chmod(path.join(s.bin, 'git'), 0o755);
  await writeFile(path.join(repo, 'u2.txt'), 'u2\n');
  r = await git.act(id, { stamp: (await git.status(id)).stamp, root: s.root, action: 'commit', head: s.head(), branch: 'trunk', message: 'u2', files: ['u2.txt'], confirmDefault: true });
  await rm(path.join(s.bin, 'git'));
  assert.equal(r.status, 200, JSON.stringify(r)); assert.equal(r.moved, true);
  assert.equal(g(repo, 'log', '-1', '--format=%s', 'trunk').trim(), 'u2');
  assert.equal(g(repo, 'branch', '--show-current').trim(), 'u2side'); assert.equal(g(repo, 'status', '--porcelain', '--', 'u2.txt'), '?? u2.txt\n');
  g(repo, 'symbolic-ref', 'HEAD', 'refs/heads/trunk'); g(repo, 'reset', '-q');
  // The same switch while the staging is being written (after the check above, before the rename over the index):
  // HEAD's lock is held, so it fails, and the staging written matches the branch that got the commit.
  g(repo, 'branch', '-q', 'u3side');
  await writeFile(path.join(s.bin, 'git'), `#!/bin/sh\n"${realGit}" "$@"; c=$?\ncase " $* " in *" reset -q "*) "${realGit}" symbolic-ref HEAD refs/heads/u3side; echo $? > ${lockLog}.u3 ;; esac\nexit $c\n`);
  await chmod(path.join(s.bin, 'git'), 0o755);
  await writeFile(path.join(repo, 'u3.txt'), 'u3\n');
  r = await git.act(id, { stamp: (await git.status(id)).stamp, root: s.root, action: 'commit', head: s.head(), branch: 'trunk', message: 'u3', files: ['u3.txt'], confirmDefault: true });
  await rm(path.join(s.bin, 'git'));
  assert.equal(r.status, 200, JSON.stringify(r)); assert.equal(r.moved, undefined, JSON.stringify(r));
  assert.notEqual((await readFile(lockLog + '.u3', 'utf8')).trim(), '0', 'the switch got past the HEAD lock');
  assert.equal(g(repo, 'branch', '--show-current').trim(), 'trunk'); assert.equal(g(repo, 'status', '--porcelain', '--', 'u3.txt'), '');
  assert.ok(!existsSync(path.join(repo, '.git', 'HEAD.lock')), 'HEAD lock let go');
  assert.deepEqual(readdirSync(path.join(repo, '.git')).filter(n => n.startsWith('p9-commit-')), [], 'no private index or message left behind');
  assert.ok(LIMITS.actionMs < 600000);
});

// gh stands in by a script on PATH: it logs each call and answers from files the test writes.
test('Git actions: the PR read finds the branch\'s open PR in the repository or its parent, and says why when it cannot', async (t) => {
  const s = await setup(), PATH = process.env.PATH; process.env.PATH = s.bin + path.delimiter + PATH;
  t.after(async () => { process.env.PATH = PATH; await rm(s.top, { recursive: true, force: true }); });
  const { git, id, repo, g } = s, f = (n) => path.join(s.top, n), log = f('gh.log');
  // repos/<r> --jq answers GitHub's name (the canon file, after a rename; else <r>) and the parent file's parent;
  // graphql answers a found PR's state from the detail file.
  // The mv file names a branch the checkout switches to while GitHub answers; repoint, a URL origin is set to meanwhile.
  // GitHub's branch read is Open PR's alone (#805 r2 1): the PR read never asks it. Any such read goes to refs.log.
  await writeFile(path.join(s.bin, 'gh'), `#!/bin/sh\ncase "$*" in *"/git/ref/heads/"*) echo "$*" >> "${f('refs.log')}"; exit 1 ;; esac\necho "$*" >> "${log}"\n[ -f "${f('mv')}" ] && { git -C "${repo}" switch -q "$(cat "${f('mv')}")"; rm "${f('mv')}"; }\n[ -f "${f('repoint')}" ] && { git -C "${repo}" remote set-url origin "$(cat "${f('repoint')}")"; rm "${f('repoint')}"; }\ncase "$*" in\n  *"graphql"*) cat "${f('detail')}" 2>/dev/null ;;\n  *"--jq"*) r="\${4#repos/}"; [ -f "${f('canon')}" ] && r="$(cat "${f('canon')}")"; [ "$r" = up/repo ] && echo "up/repo " || echo "$r $(cat "${f('parent')}" 2>/dev/null)" ;;\n  *"repos/example/repo/pulls "*) cat "${f('own')}" 2>/dev/null ;;\n  *"repos/me/repo/pulls "*) cat "${f('me')}" 2>/dev/null ;;\n  *"repos/up/repo/pulls "*) cat "${f('up')}" 2>/dev/null ;;\nesac\n[ -f "${f('signed-out')}" ] && { echo 'To get started with GitHub CLI, please run:  gh auth login' >&2; exit 4; }\nexit 0\n`);
  await chmod(path.join(s.bin, 'gh'), 0o755);
  const calls = async () => (existsSync(log) ? (await readFile(log, 'utf8')).trim().split('\n') : []);
  const item = (n, owner, ref, extra = {}) => ({ number: n, title: 'PR ' + n, html_url: `https://github.com/up/repo/pull/${n}`, draft: false, head: { ref, sha: 'a'.repeat(40), repo: { full_name: owner + '/repo', owner: { login: owner } } }, ...extra });
  await writeFile(f('own'), '[]'); await writeFile(f('me'), '[]'); await writeFile(f('parent'), 'up/repo'); await writeFile(f('detail'), GQ());
  // A fork's default branch can be a PR's source: on main, the parent's open PR from example:main is found.
  await writeFile(f('up'), JSON.stringify([item(2, 'example', 'main')]));
  let r = await git.pr(id);
  assert.equal(r.status, 200); assert.deepEqual([r.gh, r.branch, r.pr?.number], ['ok', 'main', 2], JSON.stringify(r));
  // A found PR carries its state for the side panel's hover: one GraphQL call, its repository and number as variables.
  assert.deepEqual(r.pr.detail, DET());
  // Every call names github.com (never gh's default host), and GitHub filters by head owner:branch before its page
  // limit, so 30 other owners' PRs from a branch of the same name cannot hide this one. GitHub's own name is asked first.
  let c = await calls(); assert.equal(c.length, 4, c.join('\n'));
  assert.match(c[3], /^api --hostname github\.com graphql -f query=.* -f o=up -f n=repo -F k=2$/);
  for (const x of c) assert.match(x, /^api --hostname github\.com /);
  assert.match(c[0], /^api --hostname github\.com repos\/example\/repo --jq /);
  assert.match(c[1], /--method GET repos\/example\/repo\/pulls -f state=open -f head=example:main -f per_page=30$/);
  // A branch whose open PRs with that name are another owner's, another branch's or on another host: none here, so
  // the parent is asked, and its open PR from this owner and branch is the one.
  g(repo, 'switch', '-q', '-c', 'feat'); await rm(log);
  await writeFile(f('own'), JSON.stringify([item(3, 'someone-else', 'feat'), item(4, 'example', 'feat', { html_url: 'https://evil.example/up/repo/pull/4' }), item(5, 'example', 'feat2'), item(6, 'example', 'feat', { html_url: 'https://github.com/example/repo/pull/6', head: { ref: 'feat', sha: 'a'.repeat(40), repo: { full_name: 'example/other', owner: { login: 'example' } } } })]));
  await writeFile(f('up'), JSON.stringify([item(9, 'Example', 'feat', { html_url: 'https://github.com/UP/repo/pull/9' })]));
  r = await git.pr(id);
  assert.equal(r.status, 200, JSON.stringify(r)); assert.deepEqual([r.root, r.remote, r.branch, r.repo, r.gh], [s.root, 'origin', 'feat', 'example/repo', 'ok']);
  assert.deepEqual([r.pr.number, r.pr.repo, r.pr.url], [9, 'up/repo', 'https://github.com/UP/repo/pull/9']);
  c = await calls(); assert.equal(c.length, 4, c.join('\n')); assert.match(c[2], /repos\/up\/repo\/pulls .*head=example:feat /);
  // #805 r1 1, r2 1: View PR's answer, the parent's PR too, never waits on GitHub's branch read: it is never asked.
  assert.ok(!existsSync(f('refs.log')), 'the PR read asks nothing of the branch'); assert.equal(r.pushed, undefined);
  // The repository's own open PR wins; the parent is not asked.
  await writeFile(f('own'), JSON.stringify([item(5, 'example', 'feat', { html_url: 'https://github.com/example/repo/pull/5' })])); await rm(log);
  r = await git.pr(id); assert.equal(r.pr.number, 5); assert.equal(r.pr.repo, 'example/repo'); assert.equal((await calls()).length, 3);
  // A failed or odd state read leaves the detail out; the PR still shows.
  await writeFile(f('detail'), 'not json\n'); r = await git.pr(id); assert.deepEqual([r.pr.number, r.pr.detail], [5, undefined]); await rm(f('detail'));
  // A fork workflow: topic tracks origin/main and pushes to fork/topic. The source is fork/topic; the answer still
  // names the status it answers (origin, main).
  g(repo, 'remote', 'add', 'fork', 'https://github.com/me/repo.git'); g(repo, 'switch', '-q', '-c', 'topic', '--track', 'origin/main');
  g(repo, 'config', 'branch.topic.pushRemote', 'fork'); await rm(log);
  await writeFile(f('up'), JSON.stringify([item(11, 'me', 'topic')]));
  r = await git.pr(id); c = await calls();
  assert.deepEqual([r.remote, r.branch, r.local, r.repo, r.pr?.number], ['origin', 'main', 'topic', 'me/repo', 11], JSON.stringify(r) + '\n' + c.join('\n'));
  assert.match(c[1], /repos\/me\/repo\/pulls .*head=me:topic /);
  // The fork's fetch refspec files its branches under another prefix: the name on GitHub is still topic.
  g(repo, 'config', '--replace-all', 'remote.fork.fetch', '+refs/heads/*:refs/remotes/fork/published/*'); g(repo, 'config', 'push.default', 'current'); await rm(log);
  r = await git.pr(id); c = await calls(); assert.equal(r.pr?.number, 11, c.join('\n')); assert.match(c[1], /head=me:topic /);
  g(repo, 'config', '--unset', 'push.default');
  // push.default simple refuses a push to an upstream of another name (topic tracks origin/main): published, topic is
  // topic on origin, so that is the one asked; never main's PR.
  g(repo, 'config', '--unset', 'branch.topic.pushRemote'); await rm(log);
  r = await git.pr(id); c = await calls(); assert.match(c[1], /repos\/example\/repo\/pulls .*head=example:topic /, c.join('\n'));
  // push.default upstream pushes to the upstream's branch, main; to another remote than the upstream's it refuses, so
  // there the name stays topic.
  g(repo, 'config', 'push.default', 'upstream'); await rm(log);
  r = await git.pr(id); c = await calls(); assert.match(c[1], /repos\/example\/repo\/pulls .*head=example:main /, c.join('\n'));
  g(repo, 'config', 'branch.topic.pushRemote', 'fork'); await rm(log);
  r = await git.pr(id); c = await calls(); assert.match(c[1], /repos\/me\/repo\/pulls .*head=me:topic /, c.join('\n'));
  g(repo, 'config', '--unset', 'branch.topic.pushRemote'); g(repo, 'config', '--unset', 'push.default');
  // A renamed repository: the remote's old name still answers, GitHub's name is the one asked and matched.
  g(repo, 'switch', '-q', 'feat'); g(repo, 'remote', 'set-url', 'origin', 'https://github.com/example/old.git');
  await writeFile(f('canon'), 'example/repo'); await rm(log);
  r = await git.pr(id); c = await calls();
  assert.deepEqual([r.repo, r.pr?.number], ['example/repo', 5], c.join('\n')); assert.match(c[0], /repos\/example\/old --jq/); assert.match(c[1], /repos\/example\/repo\/pulls /);
  await rm(f('canon')); g(repo, 'remote', 'set-url', 'origin', 'https://github.com/example/repo.git');
  // A push URL naming another host: the fetch URL is never the PR's repository then.
  g(repo, 'config', 'remote.origin.pushurl', 'https://git.example.com/x/y.git'); await rm(log);
  r = await git.pr(id); assert.deepEqual([r.gh, r.repo, r.pr], ['not-github', null, null], JSON.stringify(r)); assert.deepEqual(await calls(), []);
  // Two push URLs: git pushes to both, so no one repository answers for the branch; GitHub is not asked.
  g(repo, 'config', 'remote.origin.pushurl', 'https://github.com/example/repo.git'); g(repo, 'config', '--add', 'remote.origin.pushurl', 'https://github.com/me/repo.git');
  r = await git.pr(id); assert.deepEqual([r.gh, r.repo, r.pr], ['several', null, null], JSON.stringify(r)); assert.deepEqual(await calls(), []);
  g(repo, 'config', '--unset-all', 'remote.origin.pushurl');
  // The checkout switches while GitHub answers: no answer for the old branch comes back, the move is said.
  await writeFile(f('mv'), 'main');
  r = await git.pr(id); assert.deepEqual([r.status, r.error, r.now, r.pr], [409, 'branch-moved', 'main', undefined], JSON.stringify(r)); assert.ok((await calls()).length > 0);
  // The remote is repointed while GitHub answers, the branch untouched: the answer was for the old repository.
  await writeFile(f('repoint'), 'https://github.com/me/repo.git');
  r = await git.pr(id); assert.deepEqual([r.status, r.error, r.pr], [409, 'branch-moved', undefined], JSON.stringify(r));
  g(repo, 'remote', 'set-url', 'origin', 'https://github.com/example/repo.git');
  // A pushInsteadOf rule sends pushes to another host while fetches stay on GitHub: the branch is not on GitHub.
  g(repo, 'config', 'url.https://git.example.com/.pushInsteadOf', 'https://github.com/example/'); await rm(log, { force: true });
  r = await git.pr(id); assert.deepEqual([r.gh, r.repo, r.pr], ['not-github', null, null], JSON.stringify(r)); assert.deepEqual(await calls(), []);
  g(repo, 'config', '--unset', 'url.https://git.example.com/.pushInsteadOf');
  g(repo, 'switch', '-q', 'feat');
  // No open PR anywhere: none, not an error.
  await writeFile(f('own'), '[]'); await writeFile(f('up'), '[]');
  r = await git.pr(id); assert.deepEqual([r.gh, r.pr], ['ok', null]);
  // Signed out, gh not installed, a remote not on GitHub: each says so.
  await writeFile(f('signed-out'), ''); assert.equal((await git.pr(id)).gh, 'signed-out'); await rm(f('signed-out'));
  // gh not installed: a PATH holding only git.
  const onlyGit = path.join(s.bin, 'only-git'), realGit = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
  await mkdir(onlyGit); await writeFile(path.join(onlyGit, 'git'), `#!/bin/sh\nexec "${realGit}" "$@"\n`); await chmod(path.join(onlyGit, 'git'), 0o755);
  process.env.PATH = onlyGit;
  try { assert.equal((await git.pr(id)).gh, 'missing'); } finally { process.env.PATH = s.bin + path.delimiter + PATH; }
  g(repo, 'remote', 'set-url', 'origin', 'https://gitlab.example.invalid/a/b.git'); assert.equal((await git.pr(id)).gh, 'not-github');
  // The budget counts from the request's arrival: a gh that hangs ends the read inside the desktop's wait.
  g(repo, 'remote', 'set-url', 'origin', 'https://github.com/example/repo.git');
  await writeFile(path.join(s.bin, 'gh'), '#!/bin/sh\nexec sleep 60\n');
  const was = LIMITS.prMs; LIMITS.prMs = 1500; const t0 = Date.now();
  try { r = await git.pr(id); } finally { LIMITS.prMs = was; }
  assert.equal(r.gh, 'error'); assert.ok(Date.now() - t0 < 1500 + 1000, String(Date.now() - t0));
  assert.ok(LIMITS.prMs < 60000, 'the PR read ends inside the desktop wait');
});

test('Git actions: Open PR asks first, then opens one from the pushed branch into the parent\'s default, and reuses an open one', async (t) => {
  const s = await setup(), PATH = process.env.PATH; process.env.PATH = s.bin + path.delimiter + PATH;
  t.after(async () => { process.env.PATH = PATH; await rm(s.top, { recursive: true, force: true }); });
  const { git, id, repo, root, g, head } = s, f = (n) => path.join(s.top, n), log = f('gh.log');
  // gh: the create's JSON (stdin) goes to the posted file; 'late' is a PR another window made during the create, which
  // then fails; 'down' fails every call after the create; 'mv' switches the checkout during the open-PR lookup.
  await writeFile(path.join(s.bin, 'gh'), `#!/bin/sh\nprintf '%s\\n' "$*" >> "${log}"\ncase "$*" in\n  *"--method POST"*) [ -f "${f('post-noread')}" ] && { echo 'HTTP 401: Bad credentials' >&2; exit 1; }; cat > "${f('posted')}"; [ -f "${f('late')}" ] && { mv "${f('late')}" "${f('up')}"; echo 'HTTP 422: A pull request already exists' >&2; exit 1; }; [ -f "${f('post-gw')}" ] && { echo 'HTTP 504: Gateway Timeout' >&2; exit 1; }; [ -f "${f('post-down')}" ] && { touch "${f('down')}"; echo 'HTTP 502' >&2; exit 1; }; [ -f "${f('post-fails')}" ] && { echo 'HTTP 422: A pull request already exists' >&2; exit 1; }; cat "${f('made')}"; exit 0 ;;\nesac\n[ -f "${f('down')}" ] && { echo 'HTTP 502' >&2; exit 1; }\n[ -f "${f('mv')}" ] && { git -C "${repo}" switch -q "$(cat "${f('mv')}")"; rm "${f('mv')}"; }\ncase "$*" in\n  *"/git/ref/heads/feat "*) if [ -f "${f('mv-ref-skip')}" ]; then rm "${f('mv-ref-skip')}"; elif [ -f "${f('mv-ref')}" ]; then git -C "${repo}" switch -q "$(cat "${f('mv-ref')}")"; rm "${f('mv-ref')}"; elif [ -f "${f('ref-late')}" ]; then cat "${f('ref-late')}"; exit 0; fi; [ -f "${f('ref-denied')}" ] && { echo 'HTTP 403: Resource not accessible by integration' >&2; exit 1; }; [ -f "${f('ref')}" ] && cat "${f('ref')}" || { echo 'HTTP 404: Not Found' >&2; exit 1; } ;;\n  *"/git/ref/heads/main "*) git -C "${repo}" rev-parse main ;;\n  *".default_branch"*) echo main ;;\n  *"--jq"*) echo "example/repo $(cat "${f('parent')}")" ;;\n  *"repos/example/repo/pulls "*) cat "${f('own')}" ;;\n  *"repos/up/repo/pulls "*) cat "${f('up')}" ;;\n  *"repos/example/base/pulls "*) echo '[]' ;;\nesac\nexit 0\n`);
  await chmod(path.join(s.bin, 'gh'), 0o755);
  const calls = async () => (existsSync(log) ? (await readFile(log, 'utf8')).trim().split('\n') : []);
  await writeFile(f('own'), '[]'); await writeFile(f('up'), '[]'); await writeFile(f('parent'), 'up/repo\n');
  await writeFile(f('made'), JSON.stringify({ number: 21, title: 'Add feat', html_url: 'https://github.com/up/repo/pull/21', draft: true }));
  g(repo, 'switch', '-q', '-c', 'feat'); await writeFile(path.join(repo, 'x.txt'), 'x\n'); g(repo, 'add', '.'); g(repo, 'commit', '-qm', 'Add feat', '-m', 'Why it is needed.');
  const open = (o = {}) => git.act(id, { action: 'open-pr', root, branch: 'feat', head: head(), ...o });
  // Not on the remote yet: refused, nothing asked of GitHub but the read.
  let r = await open();
  assert.deepEqual([r.status, r.error], [409, 'unpushed'], JSON.stringify(r));
  assert.ok(!(await calls()).some(c => c.includes('POST')));
  // On this clone's remote but not on GitHub (no branch there): still not pushed.
  g(repo, 'push', '-q', '-u', 'origin', 'feat');
  assert.equal((await open()).error, 'unpushed');
  await writeFile(f('ref'), head() + '\n');
  // Pushed: the first call only asks. It names the target (the parent's default branch, this owner's branch) and starts
  // the title and description from the commit.
  r = await open();
  assert.equal(r.status, 409); assert.equal(r.error, 'confirm-pr', JSON.stringify(r));
  assert.deepEqual([r.base, r.baseBranch, r.head, r.source, r.branch, r.subject, r.text, r.isDefault], ['up/repo', 'main', 'example:feat', 'example/repo', 'feat', 'Add feat', 'Why it is needed.', false]);
  const token = r.token, pr = { title: 'Add feat', body: 'Why it is needed.', draft: true };
  // A token for another commit is no confirmation: it asks again, nothing opened.
  r = await open({ ...pr, confirm: 'f'.repeat(32) }); assert.equal(r.error, 'confirm-pr');
  assert.ok(!(await calls()).some(c => c.includes('POST')));
  // A missing title with a token is refused before anything runs.
  assert.equal((await open({ confirm: token, title: ' ', body: '' })).error, 'bad-pr');
  // GitHub's branch moved since the dialog asked (a push from another clone): refused before the create.
  await writeFile(f('ref'), 'b'.repeat(40) + '\n'); await rm(log);
  assert.equal((await open({ ...pr, confirm: token })).error, 'unpushed'); assert.ok(!(await calls()).some(c => c.includes('POST')));
  await writeFile(f('ref'), head() + '\n'); await rm(log);
  // #805 r1 6: the first read finds the confirmed commit, and only the last one, just before the create, a newer one.
  await writeFile(f('mv-ref-skip'), ''); await writeFile(f('ref-late'), 'b'.repeat(40) + '\n');
  assert.equal((await open({ ...pr, confirm: token })).error, 'unpushed'); assert.ok(!(await calls()).some(c => c.includes('POST')));
  assert.equal((await calls()).filter(c => c.includes('/git/ref/heads/feat ')).length, 2); await rm(f('ref-late')); await rm(log);
  // #805 r1 2: GitHub refuses the branch read (a token without read access to the code): said as that, never "push".
  await writeFile(f('ref-denied'), '');
  assert.equal((await open({ ...pr, confirm: token })).error, 'ref-unread'); assert.ok(!(await calls()).some(c => c.includes('POST')));
  await rm(f('ref-denied')); await rm(log);
  // The create: the fields as JSON on stdin, never as arguments; a long description in a script of many bytes a
  // character goes whole.
  const long = '漢'.repeat(45000);
  r = await open({ ...pr, body: long, confirm: token });
  assert.equal(r.status, 200, JSON.stringify(r)); assert.deepEqual([r.pr.number, r.pr.repo, r.pr.isDraft, r.reused], [21, 'up/repo', true, undefined]); assert.deepEqual([r.source, r.branch], ['example/repo', 'feat']);
  const post = (await calls()).find(c => c.includes('POST'));
  assert.equal(post, 'api --hostname github.com --method POST repos/up/repo/pulls --input -');
  assert.deepEqual(JSON.parse(await readFile(f('posted'), 'utf8')), { title: 'Add feat', body: long, head: 'example:feat', base: 'main', draft: true });
  // The branch already has an open PR: that one is the answer, no second one.
  await writeFile(f('up'), JSON.stringify([{ number: 21, title: 'Add feat', html_url: 'https://github.com/up/repo/pull/21', draft: true, head: { ref: 'feat', sha: head(), repo: { full_name: 'example/repo', owner: { login: 'example' } } } }]));
  // #805 r2 1: answered without GitHub's branch read, so a branch read GitHub refuses does not hold or refuse it.
  await writeFile(f('ref-denied'), ''); await rm(log); r = await open(); await rm(f('ref-denied'));
  assert.deepEqual([r.status, r.reused, r.pr.number, r.source, r.branch], [200, true, 21, 'example/repo', 'feat']); assert.ok(!(await calls()).some(c => c.includes('POST') || c.includes('/git/ref/')));
  // An open PR found while the checkout moved (switched during GitHub's answer): the PR is not this branch's to name.
  await writeFile(f('mv'), 'main'); r = await open();
  assert.equal(r.error, 'branch-moved', JSON.stringify(r)); g(repo, 'switch', '-q', 'feat');
  // GitHub refuses the create because one was made during it (another window): the read after the create finds it.
  await writeFile(f('up'), '[]'); r = await open(); const t2 = r.token;
  await writeFile(f('late'), JSON.stringify([{ number: 22, title: 'X', html_url: 'https://github.com/up/repo/pull/22', head: { ref: 'feat', repo: { full_name: 'example/repo', owner: { login: 'example' } } } }]));
  await rm(log); r = await open({ ...pr, confirm: t2 }); assert.deepEqual([r.status, r.reused, r.pr.number], [200, true, 22]);
  const after = await calls(), at = after.findIndex(c => c.includes('POST'));
  assert.ok(at >= 0 && after.slice(at + 1).some(c => c.includes('repos/up/repo/pulls ')), after.join('\n'));
  // It fails and none exists: GitHub's own words come back.
  await writeFile(f('up'), '[]'); await writeFile(f('post-fails'), ''); r = await open({ ...pr, confirm: t2 });
  assert.deepEqual([r.status, r.error, r.step], [502, 'step-failed', 'pr']); assert.match(r.output, /already exists/);
  await rm(f('post-fails'));
  // #805 r2 10: gh refuses the create without reading a long description: its failure, not a crash of the daemon.
  await writeFile(f('post-noread'), ''); r = await open({ ...pr, body: long, confirm: t2 });
  assert.deepEqual([r.status, r.error, r.step], [502, 'step-failed', 'pr'], JSON.stringify(r)); assert.match(r.output, /Bad credentials/);
  await rm(f('post-noread'));
  // #805 r2 9: the checkout switched while GitHub answered the last branch read (the one just before the create):
  // refused, nothing created.
  await writeFile(f('mv-ref-skip'), ''); await writeFile(f('mv-ref'), 'main'); await rm(log);
  r = await open({ ...pr, confirm: t2 });
  assert.equal(r.error, 'branch-moved', JSON.stringify(r)); assert.ok(!(await calls()).some(c => c.includes('POST')));
  g(repo, 'switch', '-q', 'feat');
  // It fails and GitHub then answers nothing: P9 cannot say whether it was opened.
  await writeFile(f('post-down'), ''); r = await open({ ...pr, confirm: t2 });
  assert.deepEqual([r.status, r.error], [502, 'pr-unknown'], JSON.stringify(r));
  await rm(f('post-down')); await rm(f('down'));
  // #805 redesign 2 r1 3: a gateway timeout and an empty lookup after it: the create may still land, so P9 cannot say.
  await writeFile(f('post-gw'), ''); r = await open({ ...pr, confirm: t2 });
  assert.deepEqual([r.status, r.error], [502, 'pr-unknown'], JSON.stringify(r)); assert.match(r.output, /Gateway Timeout/);
  await rm(f('post-gw'));
  // A fork and its parent under one owner: GitHub needs the source repository named (head_repo, its name).
  await writeFile(f('parent'), 'example/base\n'); r = await open();
  assert.deepEqual([r.base, r.source], ['example/base', 'example/repo'], JSON.stringify(r));
  assert.equal((await open({ ...pr, confirm: r.token })).status, 200);
  assert.equal(JSON.parse(await readFile(f('posted'), 'utf8')).head_repo, 'repo');
  await writeFile(f('parent'), 'up/repo\n');
  // A commit after the card read: nothing asked, nothing opened.
  assert.equal((await git.act(id, { action: 'open-pr', root, branch: 'feat', head: 'a'.repeat(40) })).error, 'branch-moved');
  // No parent, on the repository's default branch: a PR from main into main is refused.
  await writeFile(f('parent'), '\n'); g(repo, 'switch', '-q', 'main');
  r = await git.act(id, { action: 'open-pr', root, branch: 'main', head: head() }); assert.equal(r.error, 'pr-same-branch', JSON.stringify(r));
  assert.ok(LIMITS.prBody >= 10000);
});

test('Git actions: Open PR is on for a branch without an open PR, and GitHub\'s branch is the daemon\'s answer', () => {
  const st = ST({ root: '/r', upBranch: 'feat', head: 'h1' }), read = { root: '/r', remote: 'origin', branch: 'feat', local: 'feat', head: 'h1', gh: 'ok', pr: null };
  assert.deepEqual(openPr(st, read), { action: 'open-pr', label: 'Open PR…', disabled: false, why: '' });
  // #805 r2: the menu does not guess "pushed" (a clone's tracking ref can lag a push from elsewhere); the click's refusal
  // says it, and a 404 (no branch, or one gh cannot see) names both.
  assert.equal(openPr(ST({ root: '/r', upBranch: 'feat', head: 'h1', ahead: 2 }), read).disabled, false);
  assert.match(GIT_WHY.unpushed, /Push it first, or check that gh can read this repository/);
  assert.match(GIT_WHY['ref-unread'], /GitHub did not show P9 this branch/);
  assert.match(openPr(st, { ...read, pr: { number: 7, url: 'https://github.com/a/b/pull/7' } }).why, /already has pull request #7/);
  assert.match(openPr(st, { ...read, gh: 'missing' }).why, /Install the GitHub CLI/);
  // A read of an older commit (a commit since): it waits for the new read rather than trust "pushed".
  assert.equal(openPr(st, { ...read, head: 'h0' }).why, 'Looking for a pull request…');
});

test('Git actions: View PR shows only the PR read of the status it answers', () => {
  assert.equal(githubRepo('git@github.com:a/b.git'), 'a/b'); assert.equal(githubRepo('https://u@github.com/a/b'), 'a/b');
  assert.equal(githubRepo('https://gitlab.com/a/b'), null); assert.equal(githubRepo('git@github.com:-a/b'), null);
  // GitHub's SSH over port 443, and its HTTPS port named.
  assert.equal(githubRepo('ssh://git@ssh.github.com:443/a/b.git'), 'a/b'); assert.equal(githubRepo('https://github.com:443/a/b'), 'a/b');
  assert.equal(githubRepo('ssh://git@ssh.github.com/a/b.git'), null);
  const st = ST({ root: '/r', upBranch: 'feat' }), read = { root: '/r', remote: 'origin', branch: 'feat', local: 'feat', gh: 'ok', pr: { number: 7, url: 'https://github.com/a/b/pull/7', title: 'T' } };
  assert.deepEqual(viewPr(st, read), { action: 'view-pr', label: 'View PR #7', disabled: false, why: '', url: read.pr.url, title: 'T' });
  // Another folder, remote, tracked branch or checked-out branch (topic tracking the same feat): not shown, the card asks again.
  for (const o of [{ root: '/other' }, { remote: 'fork' }, { upBranch: 'feat2' }, { branch: 'topic' }]) {
    assert.equal(prFor(ST({ root: '/r', upBranch: 'feat', ...o }), read), null);
    assert.equal(viewPr(ST({ root: '/r', upBranch: 'feat', ...o }), read).why, 'Looking for a pull request…');
  }
  // A branch tracking a local branch: its own name is the one on the remote, not the local upstream's.
  assert.equal(prFor(ST({ root: '/r', branch: 'feat', upBranch: 'main', upLocal: true }), read), read);
  assert.match(viewPr(st, { ...read, pr: null }).why, /no open pull request/);
  assert.match(viewPr(st, { ...read, gh: 'missing', pr: null }).why, /Install the GitHub CLI/);
  assert.match(viewPr(st, { ...read, gh: 'signed-out', pr: null }).why, /gh auth login/);
  assert.match(viewPr(st, { ...read, gh: 'several', pr: null }).why, /pushes to several places/);
  // The default branch can be a PR's source (a fork's main): looked for like any other.
  assert.equal(viewPr(ST({ root: '/r', isDefault: true, branch: 'main', upBranch: 'main' }), { ...read, branch: 'main', local: 'main' }).disabled, false);
  assert.deepEqual(menuItems(st, read).map(i => i.action), ['commit', 'push', 'pull', 'view-pr', 'open-pr']);
  // The side panel's mark: the number, and the hover's lines from the state read; none without an open PR read.
  assert.equal(prMark(null), null); assert.equal(prMark({ ...read, pr: null }), null); assert.equal(prMark({ ...read, gh: 'error', pr: null }), null);
  const pr7 = { ...read.pr, repo: 'a/b' };
  // The hover's lines are the daemon's (prHover); a PR read without them shows its number and title.
  assert.deepEqual(prMark({ ...read, pr: pr7 }), { number: 7, url: pr7.url, state: 'OPEN', draft: false, checks: null, tone: 'blue', title: '#7 T' });
  assert.deepEqual(prHover(pr7), ['#7 T', 'Open · a/b']);
  const bad = { ...pr7, isDraft: true, detail: { state: 'OPEN', mergeable: 'CONFLICTING', review: 'CHANGES_REQUESTED', checks: 'FAILURE' } };
  const m = prMark({ ...read, pr: { ...bad, hover: prHover(bad) } });
  assert.deepEqual([m.draft, m.checks, m.tone, m.title], [true, 'FAILURE', 'blue', '#7 T\nOpen, draft · a/b\nChecks failing\nChanges requested\nHas conflicts']);
  assert.deepEqual(prHover({ ...pr7, detail: { state: 'OPEN', mergeable: 'MERGEABLE', review: null, checks: null } }), ['#7 T', 'Open · a/b', 'No checks', 'No conflicts']);
});

test('Git actions: the PR row shows the checks and one action: Resolve, Ready, Fix, none while running, else Merge', () => {
  const st = ST({ root: '/r', remote: 'origin', upBranch: 'feat' });
  const read = (d) => ({ root: '/r', remote: 'origin', branch: 'feat', local: 'feat', gh: 'ok', head: st.head, pr: { number: 7, title: 'T', url: 'https://github.com/a/b/pull/7', repo: 'a/b', ...(d ? { detail: DET(d) } : {}) } });
  const act = (d) => prRow(st, read(d))?.act;
  // No row without GitHub's state, for a closed or merged PR, or for a read of another status.
  assert.equal(prRow(st, read(null)), null); assert.equal(prRow(st, read({ state: 'MERGED' })), null);
  assert.equal(prRow(ST({ root: '/other' }), read({})), null);
  // One action, by what holds it, in this order.
  assert.deepEqual([act({ mergeable: 'CONFLICTING', isDraft: true, checks: 'FAILURE' }).action, act({ isDraft: true, checks: 'FAILURE' }).action, act({ checks: 'FAILURE' }).action, act({ checks: 'ERROR' }).action], ['pr-resolve', 'pr-ready', 'pr-fix', 'pr-fix']);
  assert.equal(act({ checks: 'PENDING' }), null); assert.equal(prRow(st, read({ checks: 'PENDING' })).running, true);
  assert.deepEqual([act({}).label, act({ methods: ['merge', 'rebase'] }).label, act({ methods: ['rebase'] }).label, act({ checks: null }).action], ['Squash and merge', 'Merge', 'Rebase and merge', 'pr-merge']);
  assert.deepEqual([act({ methods: [] }).disabled, act({ mergeable: 'UNKNOWN' }).disabled], [true, true]);
  // The checks' words come from the daemon's read (checksWord); none read says so.
  const worded = (w) => { const r = read({}); r.pr.checksWord = w; return prRow(st, r).checks; };
  assert.deepEqual([worded('Checks passed'), prRow(st, read({ checks: null })).checks], ['Checks passed', 'No checks']);
  // Fix names each failing check with its link; Resolve names the base.
  const row = prRow(st, read({ checks: 'FAILURE' }));
  assert.equal(prTask(row, DET({ failing: [{ name: 'lint', url: 'https://x/1' }, { name: 'unit', url: null }] }), 'pr-fix'), 'Pull request #7 (T) has failing checks:\n- lint https://x/1\n- unit\nFind why each fails, fix it, and push.');
  assert.match(prTask(row, DET(), 'pr-resolve'), /^Pull request #7 \(T\) has merge conflicts with main\. Bring main into this branch/);
});

test('Git actions: Merge asks first and merges at the head the row showed; Ready marks a draft; a moved, closed or other PR refuses', async (t) => {
  const s = await setup(), PATH = process.env.PATH; process.env.PATH = s.bin + path.delimiter + PATH;
  t.after(async () => { process.env.PATH = PATH; await rm(s.top, { recursive: true, force: true }); });
  const { git, id, repo, g } = s, f = (n) => path.join(s.top, n), log = f('gh.log');
  g(repo, 'switch', '-q', '-c', 'feat');
  // gh: the repository read, the open PR list (the prs file), the state read (the detail file), the ready mutation and
  // the merge (its stdin to merged; the merge-out file, when there, is GitHub's refusal on stderr).
  await writeFile(path.join(s.bin, 'gh'), `#!/bin/sh\necho "$*" >> "${log}"\ncase "$*" in\n  *"markPullRequestReadyForReview"*) echo '{}' ;;\n  *"graphql"*) cat "${f('detail')}" ;;\n  *"--method PUT"*) cat > "${f('merged')}"; [ -f "${f('merge-out')}" ] && { cat "${f('merge-out')}" >&2; exit 1; }; echo '{"merged":true}' ;;\n  *"--jq"*) echo 'example/repo ' ;;\n  *"repos/example/repo/pulls "*) cat "${f('prs')}" ;;\nesac\nexit 0\n`);
  await chmod(path.join(s.bin, 'gh'), 0o755);
  const H = 'b'.repeat(40), pr = (n = 7) => JSON.stringify([{ number: n, title: 'Feat', html_url: `https://github.com/example/repo/pull/${n}`, draft: false, head: { ref: 'feat', sha: H, repo: { full_name: 'example/repo' } } }]);
  await writeFile(f('prs'), pr()); await writeFile(f('detail'), GQ({ head: H }));
  const base = { root: s.root, branch: 'feat', number: 7, prHead: H }, calls = async () => (await readFile(log, 'utf8')).trim().split('\n');
  // The row reads it: the card's PR read carries the head, base and methods Merge needs.
  const r0 = await git.pr(id); assert.deepEqual([r0.pr.detail.headOid, r0.pr.detail.base, r0.pr.detail.methods, r0.pr.checksWord], [H, 'main', ['squash'], 'Checks passed']);
  // Merge asks first: nothing is sent to GitHub's merge until the token comes back.
  let r = await git.act(id, { action: 'merge', ...base });
  assert.equal(r.status, 409); assert.equal(r.error, 'confirm-merge', JSON.stringify(r));
  assert.deepEqual([r.number, r.title, r.repo, r.base, r.method, r.prHead], [7, 'Feat', 'example/repo', 'main', 'squash', H]);
  assert.ok(!existsSync(f('merged')));
  const token = r.token;
  // New commits on the PR since the row showed it: refused, even with the token.
  await writeFile(f('detail'), GQ({ head: 'c'.repeat(40) }));
  r = await git.act(id, { action: 'merge', ...base, confirm: token }); assert.equal(r.error, 'pr-moved'); assert.ok(!existsSync(f('merged')));
  await writeFile(f('detail'), GQ({ head: H }));
  // Confirmed: one PUT, pinned to the head, by the repository's allowed method, the fields as JSON on stdin.
  r = await git.act(id, { action: 'merge', ...base, confirm: token });
  assert.equal(r.status, 200, JSON.stringify(r)); assert.deepEqual([r.merged, r.number, r.method], [true, 7, 'squash']);
  assert.deepEqual(JSON.parse(await readFile(f('merged'), 'utf8')), { sha: H, merge_method: 'squash' });
  assert.match((await calls()).at(-1), /^api --hostname github\.com --method PUT repos\/example\/repo\/pulls\/7\/merge --input -$/);
  // A token for another method (the repository's settings changed) asks again.
  await writeFile(f('detail'), GQ({ head: H, methods: ['merge'] }));
  r = await git.act(id, { action: 'merge', ...base, confirm: token }); assert.deepEqual([r.error, r.method], ['confirm-merge', 'merge']);
  // A token for another base (the PR retargeted while the question was open) asks again, naming the new base.
  await writeFile(f('detail'), GQ({ head: H, base: 'release' }));
  r = await git.act(id, { action: 'merge', ...base, confirm: token }); assert.deepEqual([r.error, r.base], ['confirm-merge', 'release']);
  await writeFile(f('detail'), GQ({ head: H, methods: ['merge'] })); r = await git.act(id, { action: 'merge', ...base });
  // GitHub refuses (a required check, a rule): its words come back; a 409 there means the head moved.
  await writeFile(f('merge-out'), 'gh: Required status check "ci" is expected. (HTTP 405)');
  r = await git.act(id, { action: 'merge', ...base, confirm: r.token });
  assert.deepEqual([r.status, r.error, r.step], [409, 'step-failed', 'merge-pr']); assert.match(r.output, /Required status check/);
  await writeFile(f('merge-out'), 'gh: Head branch was modified. (HTTP 409)');
  r = await git.act(id, { action: 'merge', ...base, confirm: (await git.act(id, { action: 'merge', ...base })).token }); assert.equal(r.error, 'pr-moved');
  await writeFile(f('merge-out'), 'gh: Bad gateway (HTTP 502)');
  r = await git.act(id, { action: 'merge', ...base, confirm: (await git.act(id, { action: 'merge', ...base })).token }); assert.deepEqual([r.status, r.error], [502, 'merge-unknown']);
  await rm(f('merge-out'));
  // A draft, conflicts, a closed PR, or another PR for the branch now: refused before any merge.
  for (const [d, e] of [[{ draft: true }, 'pr-draft'], [{ mergeable: 'CONFLICTING' }, 'pr-conflicts'], [{ state: 'CLOSED' }, 'pr-closed'], [{ methods: [] }, 'no-merge-method']]) {
    await writeFile(f('detail'), GQ({ head: H, ...d })); assert.equal((await git.act(id, { action: 'merge', ...base })).error, e);
  }
  await writeFile(f('detail'), GQ({ head: H })); await writeFile(f('prs'), pr(8));
  r = await git.act(id, { action: 'merge', ...base }); assert.deepEqual([r.error, r.now], ['pr-changed', 8]);
  await writeFile(f('prs'), pr());
  // The checkout switched since the card read it: nothing asked of GitHub.
  g(repo, 'switch', '-q', '-c', 'other'); assert.equal((await git.act(id, { action: 'merge', ...base })).error, 'branch-moved'); g(repo, 'switch', '-q', 'feat');
  // Bad input is refused before anything runs.
  for (const x of [{ number: 0 }, { number: '7' }, { prHead: 'zz' }, { confirm: 5 }]) assert.equal((await git.act(id, { action: 'merge', ...base, ...x })).status, 400);
  // Ready: a draft is marked ready by its node id, as a variable; a PR already ready is answered as is.
  await writeFile(f('detail'), GQ({ head: H, draft: true })); await rm(log);
  r = await git.act(id, { action: 'ready', ...base }); assert.equal(r.status, 200, JSON.stringify(r)); assert.equal(r.ready, true);
  assert.match((await calls()).at(-1), /graphql -f query=mutation\(\$i:ID!\)\{markPullRequestReadyForReview.* -f i=PR_kw1$/);
  await writeFile(f('detail'), GQ({ head: H })); await rm(log);
  r = await git.act(id, { action: 'ready', ...base }); assert.equal(r.ready, true); assert.ok(!(await calls()).some(c => /mutation/.test(c)));
});

test('Git actions: push asks every time and sends the commit the card saw only to the URL confirmed', async (t) => {
  const s = await setup();
  t.after(() => rm(s.top, { recursive: true, force: true }));
  const { git, id, repo, root, bare, g, head } = s;
  const remoteHead = (b) => { try { return g(bare, 'rev-parse', 'refs/heads/' + b).trim(); } catch { return null; } };
  const push = (st, o = {}) => git.act(id, { action: 'push', root, branch: st.branch, head: st.head, ...o });
  // Every push asks first; this one says yes to exactly what was asked.
  const yes = async (st) => { const c = await push(st); assert.equal(c.error, 'confirm-push', JSON.stringify(c)); return push(st, { confirm: c.token }); };
  const tmps = async () => readdirSync(os.tmpdir()).filter(n => n.startsWith('p9-push-')).sort().join();
  const tmpsBefore = await tmps();
  // A new branch with no upstream: pushed as a branch of the same name, which becomes its upstream.
  g(repo, 'switch', '-q', '-c', 'feat'); await writeFile(path.join(repo, 'f.txt'), 'f\n'); g(repo, 'add', '.'); g(repo, 'commit', '-qm', 'f');
  let st = await git.status(id);
  assert.equal(st.upstream, null); assert.equal(quickAction(st).action, 'push'); assert.equal(st.pushBlock, null);
  // Not the default branch, as this clone last saw the remote's HEAD (which can be stale): it asks all the same.
  let r = await push(st);
  assert.deepEqual([r.error, r.ref, r.isDefault], ['confirm-push', 'feat', false]); assert.equal(remoteHead('feat'), null);
  r = await push(st, { confirm: r.token });
  assert.equal(r.status, 200, JSON.stringify(r)); assert.deepEqual([r.remote, r.ref, r.tracked], ['origin', 'feat', true]);
  assert.equal(remoteHead('feat'), head()); assert.equal(g(repo, 'config', 'branch.feat.merge').trim(), 'refs/heads/feat');
  assert.equal(r.git.upstream, 'origin/feat'); assert.equal(r.git.ahead, 0); assert.equal(quickAction(r.git).label, 'Up to date');
  assert.equal((await push(r.git)).error, 'up-to-date');
  // The card's commit, not HEAD: a commit made after the card read refuses, and nothing is pushed.
  await writeFile(path.join(repo, 'f.txt'), 'f2\n'); g(repo, 'commit', '-qam', 'f2');
  st = await git.status(id); const seen = st.head;
  await writeFile(path.join(repo, 'f.txt'), 'f3\n'); g(repo, 'commit', '-qam', 'f3');
  r = await push(st); assert.equal(r.error, 'branch-moved'); assert.notEqual(remoteHead('feat'), seen);
  // A pre-push hook that refuses: its words come back, the remote is unchanged.
  st = await git.status(id); const before = remoteHead('feat');
  await writeFile(path.join(repo, '.git/hooks/pre-push'), '#!/bin/sh\necho no pushing today >&2\nexit 1\n'); await chmod(path.join(repo, '.git/hooks/pre-push'), 0o755);
  r = await yes(st); assert.equal(r.error, 'step-failed'); assert.equal(r.step, 'push'); assert.match(r.output, /no pushing today/); assert.equal(remoteHead('feat'), before);
  await rm(path.join(repo, '.git/hooks/pre-push'));
  // The destination's default branch asks first, naming the remote, the URL and the branch; only the token of that
  // exact question pushes, and the card never holds the raw URL.
  g(repo, 'switch', '-q', 'main'); await writeFile(path.join(repo, 'm.txt'), 'm\n'); g(repo, 'add', '.'); g(repo, 'commit', '-qm', 'm');
  st = await git.status(id); assert.equal(st.ahead, 1);
  r = await push(st);
  assert.equal(r.status, 409); assert.equal(r.error, 'confirm-push'); assert.deepEqual([r.remote, r.ref, r.isDefault, r.label], ['origin', 'main', true, bare]);
  assert.match(r.token, /^[0-9a-f]{32}$/); assert.equal('url' in r, false);
  assert.equal((await push(st, { confirm: '0'.repeat(32) })).error, 'confirm-push', 'another token is no confirmation');
  assert.equal((await push(st, { confirm: true })).error, 'bad-confirm');
  assert.notEqual(remoteHead('main'), st.head);
  r = await push(st, { confirm: r.token });
  assert.equal(r.status, 200, JSON.stringify(r)); assert.equal(remoteHead('main'), st.head);
  // Pushed by the remote's name: git moved origin/main itself, and a pre-push hook saw "origin", as from a terminal.
  assert.equal(g(repo, 'rev-parse', 'refs/remotes/origin/main').trim(), st.head);
  const hook = path.join(repo, '.git/hooks/pre-push'), saw = path.join(s.top, 'hook-saw');
  await writeFile(hook, `#!/bin/sh\necho "$1" > '${saw}'\n`); await chmod(hook, 0o755);
  // A default branch P9 cannot tell (no origin/HEAD) asks too.
  g(repo, 'switch', '-q', 'feat'); g(repo, 'symbolic-ref', '-d', 'refs/remotes/origin/HEAD');
  await writeFile(path.join(repo, 'f.txt'), 'f4\n'); g(repo, 'commit', '-qam', 'f4');
  st = await git.status(id); assert.equal(st.defaultBranch, null);
  r = await push(st); assert.equal(r.error, 'confirm-push', JSON.stringify(r)); assert.deepEqual([r.ref, r.isDefault], ['feat', null]);
  // A tag the branch reaches stays behind, though push.followTags is on.
  g(repo, 'tag', '-a', '-m', 't', 't1'); g(repo, 'config', 'push.followTags', 'true');
  r = await push(st, { confirm: r.token }); assert.equal(r.status, 200, JSON.stringify(r));
  assert.equal(remoteHead('feat'), st.head); assert.equal(g(bare, 'tag', '-l').trim(), '', 'the push sent a tag');
  assert.equal((await readFile(saw, 'utf8')).trim(), 'origin'); await rm(hook);
  // The token holds the URL: the remote moved to another URL before the yes, the old token is refused, nothing goes anywhere.
  const other = path.join(s.top, 'other.git'); g(s.top, 'init', '-q', '--bare', other);
  await writeFile(path.join(repo, 'f.txt'), 'f5\n'); g(repo, 'commit', '-qam', 'f5'); st = await git.status(id);
  r = await push(st); assert.equal(r.error, 'confirm-push'); const asked = r.token;
  g(repo, 'remote', 'set-url', 'origin', other);
  r = await push(st, { confirm: asked }); assert.equal(r.error, 'confirm-push'); assert.equal(r.label, other); assert.notEqual(r.token, asked);
  assert.throws(() => g(other, 'rev-parse', '--verify', 'refs/heads/feat'));
  g(repo, 'remote', 'set-url', 'origin', 'https://github.com/example/repo.git');
  // Git reads the URL again when it pushes: a push URL added between P9's check and git's read (a git wrapper adds it
  // just before the push runs) is caught by P9's own pre-push hook, and nothing goes to either place; a repository
  // setting that turns the pre-push event off (git versions with hook config) does not switch P9's hook off.
  g(repo, 'config', 'hook.pre-push.enabled', 'false');
  const realGit = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim(), PATH = process.env.PATH;
  await writeFile(path.join(s.bin, 'git'), `#!/bin/sh\ncase "$*" in *" push --porcelain "*) '${realGit}' -C '${repo}' config remote.origin.pushurl '${other}' ;; esac\nexec '${realGit}' "$@"\n`);
  await chmod(path.join(s.bin, 'git'), 0o755); process.env.PATH = s.bin + path.delimiter + PATH;
  try {
    r = await yes(st); assert.equal(r.error, 'step-failed', JSON.stringify(r)); assert.match(r.output, /other than the one you confirmed/);
    assert.notEqual(remoteHead('feat'), st.head); assert.throws(() => g(other, 'rev-parse', '--verify', 'refs/heads/feat'));
  } finally { process.env.PATH = PATH; await rm(path.join(s.bin, 'git')); }
  g(repo, 'config', '--unset-all', 'remote.origin.pushurl'); g(repo, 'config', '--unset', 'hook.pre-push.enabled');
  // An HTTP remote that redirects: git does not follow it to a server the confirmation and the hook never saw.
  let hits = 0; const to = createServer((q, a) => { hits++; a.writeHead(404); a.end(); }), from = createServer((q, a) => { a.writeHead(302, { location: `http://127.0.0.1:${to.address().port}${q.url}` }); a.end(); });
  await Promise.all([to, from].map(v => new Promise(ok => v.listen(0, '127.0.0.1', ok))));
  try {
    const u = `http://127.0.0.1:${from.address().port}/r.git`; g(repo, 'remote', 'set-url', 'origin', u);
    r = await yes(st); assert.equal(r.error, 'step-failed', JSON.stringify(r)); assert.equal(hits, 0, 'git followed the redirect');
    // A repository setting for that very URL (more specific than a general one) does not turn redirects back on.
    for (const k of [`http.${u}.followRedirects`, `http.http://127.0.0.1:${from.address().port}/.followRedirects`]) {
      g(repo, 'config', k, 'true'); r = await yes(st); g(repo, 'config', '--unset', k);
      assert.equal(r.error, 'step-failed', JSON.stringify(r)); assert.equal(hits, 0, 'git followed the redirect: ' + k);
    }
    // With the repository turning redirects on for the URL: a transport prefix (git drops it before matching P9's key)
    // is not pushed; an '=' in the URL (where -c would split) is pushed, and the redirect still not followed.
    for (const [v, want] of [[`http::${u}`, 'odd-url'], [u.replace('/r.git', '/r=1.git'), 'step-failed']]) {
      g(repo, 'config', `http.${v.replace('http::', '')}.followRedirects`, 'true');
      g(repo, 'remote', 'set-url', 'origin', v); r = await push(st); if (r.error === 'confirm-push') r = await push(st, { confirm: r.token });
      assert.equal(r.error, want, JSON.stringify(r)); assert.equal(hits, 0, 'git followed the redirect: ' + v);
      g(repo, 'config', '--unset', `http.${v.replace('http::', '')}.followRedirects`);
    }
  } finally { await Promise.all([to, from].map(v => new Promise(ok => v.close(ok)))); }
  g(repo, 'remote', 'set-url', 'origin', 'https://github.com/example/repo.git');
  // Somewhere other than where the branch pulls from (a separate push URL, one a pushInsteadOf rule makes, a pushRemote
  // or pushDefault naming another remote): refused, nothing pushed to either place.
  g(repo, 'remote', 'add', 'fork', other);
  for (const [set, unset] of [[['remote', 'set-url', '--push', 'origin', other], ['config', '--unset-all', 'remote.origin.pushurl']],
    [['config', `url.${other}.pushInsteadOf`, 'https://github.com/example/'], ['config', '--unset', `url.${other}.pushInsteadOf`]],
    [['config', 'branch.feat.pushRemote', 'fork'], ['config', '--unset', 'branch.feat.pushRemote']],
    [['config', 'remote.pushDefault', 'fork'], ['config', '--unset', 'remote.pushDefault']],
    [['config', 'branch.feat.pushRemote', 'https://u:secret9@example.invalid/r.git'], ['config', '--unset', 'branch.feat.pushRemote']]]) {
    g(repo, ...set); r = await push(st, { confirm: asked }); const now = await git.status(id);
    assert.equal(r.error, 'push-elsewhere', set.join(' ')); assert.doesNotMatch(JSON.stringify([r, now]), /secret9/);
    // The card says so before any click: Push is off, with the reason.
    // Behind as well: the card still says why Push is off, not "pull first" (a pull would not turn it on).
    assert.equal(quickAction({ ...now, behind: 2 }).why, GIT_WHY['push-elsewhere']);
    assert.equal(now.pushBlock, 'push-elsewhere'); assert.deepEqual([quickAction(now).label, quickAction(now).disabled, quickAction(now).why], ['Push', true, GIT_WHY['push-elsewhere']]); assert.notEqual(remoteHead('feat'), st.head); assert.throws(() => g(other, 'rev-parse', '--verify', 'refs/heads/feat'));
    g(repo, ...unset);
  }
  assert.match(GIT_WHY['push-elsewhere'], /terminal/);
  g(repo, 'config', 'branch.feat.pushRemote', 'origin'); r = await push(st); assert.equal(r.error, 'confirm-push', 'a pushRemote naming the same remote is fine');
  g(repo, 'config', '--unset', 'branch.feat.pushRemote');
  // A branch set to another remote with no upstream yet: Push offers that remote, not origin; a branch remote that is
  // no remote ('.') is refused, not sent to origin.
  g(repo, 'switch', '-q', '-c', 'nb'); g(repo, 'config', 'branch.nb.remote', 'fork');
  let nb = await git.status(id); assert.deepEqual([nb.upstream, nb.remote, nb.pushBlock], [null, 'fork', null]);
  r = await push(nb); assert.deepEqual([r.error, r.remote, r.label], ['confirm-push', 'fork', other]);
  g(repo, 'config', 'branch.nb.remote', '.'); nb = await git.status(id); assert.equal(nb.pushBlock, 'push-elsewhere');
  assert.equal((await push(nb)).error, 'push-elsewhere');
  g(repo, 'switch', '-q', 'feat'); g(repo, 'branch', '-q', '-D', 'nb'); g(repo, 'remote', 'remove', 'fork');
  // A remote with two URLs: refused, nothing pushed to either.
  g(repo, 'remote', 'set-url', '--add', 'origin', other);
  r = await push(st); assert.equal(r.error, 'many-urls'); assert.notEqual(remoteHead('feat'), st.head); assert.equal((await git.status(id)).pushBlock, 'many-urls');
  // No user name, password, query or fragment from the URL reaches the card: not in the confirmation, nor in git's message
  // when the push fails; an @ in a pathless URL's query or fragment is not taken for user info.
  for (const [url, label] of [['https://u:secret@example.invalid/r.git', 'https://example.invalid/r.git'],
    ["https://example.invalid/r.git?a='b&token=secret#x", 'https://example.invalid/r.git'],
    ['https://example.invalid?t=secret@x', 'https://example.invalid'], ['https://u:secret@example.invalid#f@x', 'https://example.invalid']]) {
    g(repo, 'config', '--unset-all', 'remote.origin.url'); g(repo, 'config', 'remote.origin.url', url);
    r = await push(st); assert.equal(r.error, 'confirm-push'); assert.equal(r.label, label); assert.doesNotMatch(JSON.stringify(r), /secret/);
    r = await push(st, { confirm: r.token }); assert.equal(r.error, 'step-failed'); assert.match(r.output, /example\.invalid/); assert.doesNotMatch(JSON.stringify(r), /secret/);
  }
  g(repo, 'remote', 'set-url', 'origin', 'https://github.com/example/repo.git'); g(repo, 'symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main');
  // An upstream branch deleted on the remote: the card offers Push, and the push makes it again.
  g(bare, 'branch', '-D', 'feat'); g(repo, 'fetch', '-q', '--prune', 'origin');
  st = await git.status(id); assert.equal(st.gone, true); assert.ok(st.ahead > 0); assert.equal(quickAction(st).action, 'push');
  r = await yes(st); assert.equal(r.status, 200, JSON.stringify(r)); assert.equal(remoteHead('feat'), st.head); assert.equal(r.git.gone, false);
  // A branch tracking a local branch is not published to the fallback remote, and its upstream stays.
  g(repo, 'switch', '-q', '-c', 'lt', '--track', 'main'); await writeFile(path.join(repo, 'lt.txt'), 'lt\n'); g(repo, 'add', '.'); g(repo, 'commit', '-qm', 'lt');
  st = await git.status(id); assert.equal(st.upLocal, true); assert.equal(quickAction(st).disabled, true); assert.match(quickAction(st).why, /local branch/);
  assert.equal((await push(st)).error, 'local-upstream'); assert.equal(remoteHead('lt'), null); assert.equal(g(repo, 'config', 'branch.lt.remote').trim(), '.');
  // No remote: refused before anything runs.
  g(repo, 'switch', '-q', '-c', 'lone'); g(repo, 'remote', 'remove', 'origin');
  st = await git.status(id); assert.equal(st.remote, null); assert.equal((await push(st)).error, 'no-remote');
  // A remote the repository's config names like an option is never handed to git.
  g(repo, 'config', 'remote.--receive-pack=touch pwned.url', bare);
  st = await git.status(id); assert.equal(st.remote, '--receive-pack=touch pwned'); assert.equal((await push(st)).error, 'bad-remote');
  // Each push's hook folder is gone afterwards (it held the URL).
  assert.equal(await tmps(), tmpsBefore);
});

// A partial clone missing a blob the status read needs (a staged rename's old side): the read starts no transport.
test('Git actions: Pull fetches the upstream and only fast-forwards; diverged, touched or moved refuses and keeps everything', async (t) => {
  const s = await setup();
  t.after(() => rm(s.top, { recursive: true, force: true }));
  const { git, id, repo, root, bare, top, g, head } = s;
  const pull = (st, o = {}) => git.act(id, { action: 'pull', root, branch: st.branch, head: st.head, ...o });
  // Someone else pushes to the remote's main from a clone of their own.
  const other = path.join(top, 'other'); g(top, 'clone', '-q', bare, other);
  g(other, 'config', 'user.name', 'O'); g(other, 'config', 'user.email', 'o@example.invalid');
  const theirs = async (file, text) => { await writeFile(path.join(other, file), text); g(other, 'add', '.'); g(other, 'commit', '-qm', file); g(other, 'push', '-q', 'origin', 'main'); return g(other, 'rev-parse', 'HEAD').trim(); };
  let st = await git.status(id);
  // Bad input refuses before any git runs.
  assert.equal((await pull(st, { head: 'x' })).error, 'bad-head'); assert.equal((await pull(st, { branch: '' })).error, 'bad-branch');
  // Nothing new: up to date, nothing moves.
  const h0 = head(); let r = await pull(st);
  assert.equal(r.status, 200, JSON.stringify(r)); assert.equal(r.upToDate, true); assert.equal(head(), h0);
  // The person's own merge settings do not change what Pull does: a squash set for the branch would stage without moving
  // it, and autoStash would carry touched edits over and leave conflicts (Codex on #824).
  g(repo, 'config', `branch.${st.branch}.mergeOptions`, '--squash'); g(repo, 'config', 'merge.autoStash', 'true');
  // New commits upstream, and an uncommitted change in a file they do not touch: fast-forward, the change stays.
  const t1 = await theirs('t1.txt', 't1\n'); await writeFile(path.join(repo, 'mine.txt'), 'mine\n');
  st = await git.status(id); r = await pull(st);
  assert.equal(r.status, 200, JSON.stringify(r)); assert.deepEqual(r.done, ['fetch', 'merge']); assert.deepEqual([r.from, r.to], [h0, t1]);
  assert.equal(head(), t1); assert.equal(await readFile(path.join(repo, 'mine.txt'), 'utf8'), 'mine\n');
  assert.equal(g(repo, 'rev-parse', 'refs/remotes/origin/main').trim(), t1); assert.equal(r.git.behind, 0);
  assert.equal(g(repo, 'log', '-1', '--format=%P').trim(), h0, 'a fast-forward, no merge commit');
  // The card's head is old: nothing fetched into the branch, nothing moves.
  await theirs('t2.txt', 't2\n');
  r = await pull({ ...st, head: h0 }); assert.equal(r.error, 'branch-moved'); assert.equal(head(), t1);
  // Their change touches a file changed here and not committed: git refuses, the local change and the branch stay.
  const t3 = await theirs('base.txt', 'theirs\n'); await writeFile(path.join(repo, 'base.txt'), 'local edit\n');
  st = await git.status(id); r = await pull(st);
  assert.equal(r.error, 'pull-dirty', JSON.stringify(r)); assert.deepEqual(r.done, ['fetch']); assert.equal(head(), t1);
  assert.equal(await readFile(path.join(repo, 'base.txt'), 'utf8'), 'local edit\n');
  assert.equal(g(repo, 'stash', 'list'), '', 'nothing stashed');
  // Diverged: a local commit the upstream lacks; refused, the local commit stays, no merge commit.
  g(repo, 'checkout', '-q', '--', 'base.txt'); g(repo, 'add', 'mine.txt'); g(repo, 'commit', '-qm', 'mine'); const mine = head();
  st = await git.status(id); r = await pull(st);
  assert.equal(r.error, 'diverged', JSON.stringify(r)); assert.equal(head(), mine); assert.equal(r.git.behind, 2);
  assert.equal(g(repo, 'rev-parse', 'refs/remotes/origin/main').trim(), t3);
  // Upstream behind this branch (only local commits): up to date, nothing moves.
  g(repo, 'reset', '-q', '--hard', t3); g(repo, 'commit', '-q', '--allow-empty', '-m', 'ahead'); const ahead = head();
  st = await git.status(id); r = await pull(st); assert.equal(r.upToDate, true, JSON.stringify(r)); assert.equal(head(), ahead);
  // A branch that tracks nothing, and a detached HEAD, refuse.
  g(repo, 'switch', '-q', '-c', 'loose'); st = await git.status(id); assert.equal((await pull(st)).error, 'no-upstream');
  g(repo, 'switch', '-q', '--detach'); st = await git.status(id); assert.equal((await pull({ ...st, branch: 'loose' })).error, 'detached');
});

test('Git actions: Switch to main leaves a detached HEAD for the default branch, and refuses changes, a branch, commits on no branch or a branch held elsewhere', async (t) => {
  const { top, repo, id, git, g, head } = await setup(); t.after(() => rm(top, { recursive: true, force: true }));
  const sw = (st) => git.act(id, { action: 'switch-main', root: st.root });
  const h0 = head();
  // On a branch already: refused, nothing moves.
  let st = await git.status(id); assert.equal((await sw(st)).error, 'not-detached');
  // Detached with an uncommitted change (an untracked file counts): refused, still detached, the file kept.
  g(repo, 'switch', '-q', '--detach'); await writeFile(path.join(repo, 'new.txt'), 'new\n');
  st = await git.status(id); let r = await sw(st);
  assert.equal(r.error, 'dirty', JSON.stringify(r)); assert.equal((await git.status(id)).branch, null); assert.equal(await readFile(path.join(repo, 'new.txt'), 'utf8'), 'new\n');
  await rm(path.join(repo, 'new.txt'));
  // Another folder than the card showed: refused.
  assert.equal((await git.act(id, { action: 'switch-main', root: top })).error, 'folder-moved');
  // A commit made on the detached HEAD (no branch holds it): refused, still there, so it is never left on no branch.
  g(repo, 'switch', '-q', '--detach'); await writeFile(path.join(repo, 'stray.txt'), 'stray\n'); g(repo, 'add', 'stray.txt'); g(repo, 'commit', '-qm', 'stray');
  const stray = head(); st = await git.status(id); r = await sw(st);
  assert.equal(r.error, 'detached-commits', JSON.stringify(r)); assert.equal((await git.status(id)).branch, null); assert.equal(head(), stray);
  g(repo, 'switch', '-q', '--detach', 'main');
  // The default branch checked out in another worktree: refused with that reason, not git's step failure.
  const wt = path.join(top, 'wt'); g(repo, 'worktree', 'add', '-q', wt, 'main');
  st = await git.status(id); r = await sw(st);
  assert.equal(r.error, 'branch-elsewhere', JSON.stringify(r)); assert.equal((await git.status(id)).branch, null);
  g(repo, 'worktree', 'remove', wt);
  // Clean: switched; the answer carries the new status.
  st = await git.status(id); r = await sw(st);
  assert.equal(r.status, 200, JSON.stringify(r)); assert.equal(r.branch, 'main'); assert.equal(r.git.branch, 'main'); assert.equal(head(), h0);
  // No local main any more (a clone that only ever checked out commits): made from origin/main, tracking it.
  g(repo, 'switch', '-q', '--detach'); g(repo, 'branch', '-q', '-D', 'main');
  st = await git.status(id); r = await sw(st);
  assert.equal(r.status, 200, JSON.stringify(r)); assert.equal(g(repo, 'rev-parse', '--abbrev-ref', 'main@{upstream}').trim(), 'origin/main');
});

// git replaces an ignored file without a word when the other side tracks that name, so a .env could be lost.
async function ignoredSetup(t) {
  const s = await setup(); t.after(() => rm(s.top, { recursive: true, force: true }));
  const { repo, bare, top, g } = s, put = (file, text) => writeFile(path.join(repo, file), text);
  await put('.gitignore', '.env\nlocal.json\n'); g(repo, 'add', '.gitignore'); g(repo, 'commit', '-qm', 'ignore'); g(repo, 'push', '-q'); const old = s.head();
  // Upstream's main starts to track both ignored names.
  const other = path.join(top, 'other'); g(top, 'clone', '-q', bare, other); g(other, 'config', 'user.name', 'O'); g(other, 'config', 'user.email', 'o@example.invalid');
  await writeFile(path.join(other, '.env'), 'THEIRS=1\n'); await writeFile(path.join(other, 'local.json'), '{}\n');
  g(other, 'add', '-f', '.env', 'local.json'); g(other, 'commit', '-qm', 'tracks them'); g(other, 'push', '-q', 'origin', 'main');
  const env = () => readFile(path.join(repo, '.env'), 'utf8');
  // Refused, each file named, and the files, the commit and the tree as they were.
  const kept = async (r, files) => {
    assert.equal(await env(), 'MINE=1\n', 'the ignored file was replaced');
    assert.deepEqual([r.status, r.error, r.files, s.head(), g(repo, 'status', '--porcelain')], [409, 'files-in-way', files, old, ''], JSON.stringify(r));
    const said = gitSaid({}, { status: r.status, body: r });
    assert.equal(said.level, 'warn'); for (const f of files) assert.ok(said.txt.includes(f), said.txt); assert.match(said.txt, /Nothing was changed\.$/);
  };
  return { ...s, put, old, env, kept, gone: (file) => rm(path.join(repo, file)) };
}

test('Git actions: Pull stops at an ignored file the new commits track, names it and changes nothing', { timeout: 60000 }, async (t) => {
  const { git, id, root, put, env, kept, gone } = await ignoredSetup(t);
  const pull = async () => { const st = await git.status(id); return git.act(id, { action: 'pull', root, branch: st.branch, head: st.head }); };
  await put('.env', 'MINE=1\n'); await kept(await pull(), ['.env']);
  await put('local.json', '[]\n'); await kept(await pull(), ['.env', 'local.json']);
  // Git in another language, where its translation is installed, still gives the names.
  const was = process.env.LANGUAGE; process.env.LANGUAGE = 'de'; try { await kept(await pull(), ['.env', 'local.json']); } finally { if (was === undefined) delete process.env.LANGUAGE; else process.env.LANGUAGE = was; }
  // Out of the way: the same Pull goes through.
  await gone('.env'); await gone('local.json'); const r = await pull();
  assert.equal(r.status, 200, JSON.stringify(r)); assert.equal(await env(), 'THEIRS=1\n');
});

test('Git actions: Switch to main stops at an ignored file main tracks, names it and changes nothing', { timeout: 60000 }, async (t) => {
  const { git, id, repo, g, old, put, env, kept, gone } = await ignoredSetup(t);
  g(repo, 'pull', '-q', '--ff-only'); g(repo, 'switch', '-q', '--detach', old); await put('.env', 'MINE=1\n');
  const sw = async () => git.act(id, { action: 'switch-main', root: (await git.status(id)).root });
  await kept(await sw(), ['.env']); assert.equal((await git.status(id)).branch, null);
  await gone('.env'); const r = await sw();
  assert.equal(r.status, 200, JSON.stringify(r)); assert.equal(r.git.branch, 'main'); assert.equal(await env(), 'THEIRS=1\n');
});

test('Git actions: Pull on a branch with no commit yet stops at an ignored file too, and goes through without it', { timeout: 60000 }, async (t) => {
  const { git, id, repo, g, put, env, gone } = await ignoredSetup(t), pull = async () => { const st = await git.status(id); assert.equal(st.head, null); return git.act(id, { action: 'pull', root: st.root, branch: st.branch, head: null }); };
  const tip = g(repo, 'ls-remote', 'origin', 'refs/heads/main').split('\t')[0];
  // The same checkout as a fresh clone of a repository that was empty: no commit, nothing staged, no files.
  g(repo, 'rm', '-qrf', '.'); g(repo, 'update-ref', '-d', 'refs/heads/main'); await writeFile(path.join(repo, '.git/info/exclude'), '.env\n');
  await put('.env', 'MINE=1\n'); await put('mine.txt', 'staged\n'); g(repo, 'add', 'mine.txt');
  let r = await pull(); assert.equal(await env(), 'MINE=1\n', 'the ignored file was replaced');
  assert.deepEqual([r.status, r.error, r.files, g(repo, 'status', '--porcelain')], [409, 'files-in-way', ['.env'], 'A  mine.txt\n'], JSON.stringify(r));
  // A failing post-checkout hook does not make a finished Pull read as failed.
  await put('.git/hooks/post-checkout', '#!/bin/sh\nexit 1\n'); await chmod(path.join(repo, '.git/hooks/post-checkout'), 0o755);
  await gone('.env'); r = await pull();
  assert.equal(r.status, 200, JSON.stringify(r)); assert.deepEqual([r.git.branch, r.git.head, r.git.upstream], ['main', tip, 'origin/main']);
  assert.equal(await env(), 'THEIRS=1\n'); assert.equal(g(repo, 'status', '--porcelain'), 'A  mine.txt\n', 'a staged file is carried');
});

test('Git actions: a long list and a folder in the way still get the message', { timeout: 60000 }, async (t) => {
  const { git, id, repo, g, put, gone, old } = await ignoredSetup(t), sw = async () => git.act(id, { action: 'switch-main', root: (await git.status(id)).root });
  const names = Array.from({ length: 200 }, (_, i) => `made-by-a-build-with-a-long-name-${String(i).padStart(3, '0')}.gen`);
  g(repo, 'pull', '-q', '--ff-only'); await put('.git/info/exclude', '*.gen\n'); for (const n of names) await put(n, 'theirs\n');
  g(repo, 'add', '-f', '.'); g(repo, 'commit', '-qm', 'tracks the build');
  g(repo, 'switch', '-q', '--detach', old); await put(names[0], 'mine\n'); for (const n of names.slice(1)) await put(n, 'mine\n');
  let r = await sw(); assert.equal(r.error, 'files-in-way', JSON.stringify(r)); assert.deepEqual(r.files.slice(0, 3), names.slice(0, 3));
  assert.match(gitSaid({}, { status: r.status, body: r }).txt, /-002\.gen and more here .*Nothing was changed\.$/); assert.equal(await readFile(path.join(repo, names[0]), 'utf8'), 'mine\n');
  for (const n of names) await gone(n);
  // main turns the folder p into a file; an ignored file is in p.
  g(repo, 'switch', '-q', '-C', 'main'); await mkdir(path.join(repo, 'p')); await put('p/a', 'a\n'); g(repo, 'add', '.'); g(repo, 'commit', '-qm', 'p'); const at = g(repo, 'rev-parse', 'HEAD').trim();
  g(repo, 'rm', '-qr', 'p'); await put('p', 'file\n'); g(repo, 'add', 'p'); g(repo, 'commit', '-qm', 'p is a file');
  g(repo, 'switch', '-q', '--detach', at); await put('p/x.gen', 'mine\n');
  r = await sw(); assert.deepEqual([r.error, r.files], ['files-in-way', ['p/']], JSON.stringify(r)); assert.equal(await readFile(path.join(repo, 'p/x.gen'), 'utf8'), 'mine\n');
  assert.match(gitSaid({}, { status: r.status, body: r }).txt, /replace p\/ here .*out of the way first; leave the rest of a folder\. Nothing was changed\.$/);
});

// git drops a staged file without a word when the incoming commits have a file where its folder is.
test('Git actions: Pull stops at a staged file the new commits have something else in place of, names it and changes nothing', { timeout: 120000 }, async (t) => {
  const make = async (theirs) => {
    const s = await setup(); t.after(() => rm(s.top, { recursive: true, force: true }));
    const { git, id, repo, bare, top, g } = s, put = async (file, text) => { await mkdir(path.dirname(path.join(repo, file)), { recursive: true }); await writeFile(path.join(repo, file), text); };
    const other = path.join(top, 'other'); g(top, 'clone', '-q', bare, other); g(other, 'config', 'user.name', 'O'); g(other, 'config', 'user.email', 'o@example.invalid');
    await mkdir(path.dirname(path.join(other, theirs)), { recursive: true }); await writeFile(path.join(other, theirs), 'theirs\n'); g(other, 'add', '.'); g(other, 'commit', '-qm', 'theirs'); g(other, 'push', '-q', 'origin', 'main');
    const pull = async () => { const st = await git.status(id); return git.act(id, { action: 'pull', root: st.root, branch: st.branch, head: st.head }); };
    // Refused, the file named, and the file, the staging and the branch as they were.
    const kept = async (file, at = theirs) => {
      const was = [g(repo, 'status', '--porcelain=v2', '--branch', '-uall').replace(/^# branch\.ab.*\n/m, ''), g(repo, 'ls-files', '-s')], r = await pull();
      assert.equal(await readFile(path.join(repo, file), 'utf8').catch(() => 'gone'), 'mine\n', 'the staged file was lost: ' + JSON.stringify([r.status, r.error]));
      assert.deepEqual([r.status, r.error, r.files, r.at], [409, 'staged-in-way', [file], [at]], JSON.stringify(r));
      assert.deepEqual([g(repo, 'status', '--porcelain=v2', '--branch', '-uall').replace(/^# branch\.ab.*\n/m, ''), g(repo, 'ls-files', '-s')], was);
      const said = gitSaid({}, { status: r.status, body: r }); assert.equal(said.level, 'warn'); assert.ok(said.txt.includes(file), said.txt); assert.match(said.txt, /Nothing was changed\.$/);
    };
    return { ...s, other, put, pull, kept };
  };
  await t.test('staged, with git add -N, and two folders down', async () => {
    const { repo, g, put, pull, kept } = await make('notes');
    await put('notes/today.md', 'mine\n'); g(repo, 'add', 'notes/today.md'); await kept('notes/today.md');
    g(repo, 'reset', '-q'); g(repo, 'add', '-N', 'notes/today.md'); await kept('notes/today.md');
    g(repo, 'reset', '-q'); await rm(path.join(repo, 'notes'), { recursive: true }); await put('notes/a/b.md', 'mine\n'); g(repo, 'add', 'notes/a/b.md'); await kept('notes/a/b.md');
    // Unstaged and out of the way, the same Pull goes through, carrying a staged file with a name that only starts the same.
    g(repo, 'reset', '-q'); await rm(path.join(repo, 'notes'), { recursive: true }); await put('notes-2/c.md', 'mine\n'); g(repo, 'add', 'notes-2/c.md');
    const r = await pull(); assert.equal(r.status, 200, JSON.stringify(r));
    assert.equal(await readFile(path.join(repo, 'notes'), 'utf8'), 'theirs\n'); assert.equal(g(repo, 'status', '--porcelain'), 'A  notes-2/c.md\n');
  });
  await t.test('on a branch with no commit yet', async () => {
    const { repo, g, put, kept } = await make('notes');
    g(repo, 'rm', '-qrf', '.'); g(repo, 'update-ref', '-d', 'refs/heads/main');
    await put('notes/today.md', 'mine\n'); g(repo, 'add', 'notes/today.md'); await kept('notes/today.md');
  });
  await t.test('the other way round, a staged file where the new commits have a folder, also when it is deleted from the disk', async () => {
    const { repo, g, put, pull, kept } = await make('notes/today.md');
    await put('notes', 'mine\n'); g(repo, 'add', 'notes'); await kept('notes');
    const was = g(repo, 'ls-files', '-s'); await rm(path.join(repo, 'notes')); const r = await pull();
    assert.equal(g(repo, 'ls-files', '-s'), was, 'the staged copy was lost'); assert.deepEqual([r.status, r.error, r.files], [409, 'staged-in-way', ['notes']], JSON.stringify(r));
  });
  await t.test('a staged edit', async () => {
    const { repo, g, put, pull, kept, other } = await make('first');
    await mkdir(path.join(other, 'notes')); await writeFile(path.join(other, 'notes/old.md'), 'old\n'); g(other, 'add', '.'); g(other, 'commit', '-qm', 'old'); g(other, 'push', '-q', 'origin', 'main');
    assert.equal((await pull()).status, 200);
    await rm(path.join(other, 'notes'), { recursive: true }); await writeFile(path.join(other, 'notes'), 'theirs\n'); g(other, 'add', '-A'); g(other, 'commit', '-qm', 'file'); g(other, 'push', '-q', 'origin', 'main');
    await put('notes/old.md', 'mine\n'); g(repo, 'add', '.'); await kept('notes/old.md', 'notes');
    // What the message says to do works.
    g(repo, 'reset', '-q'); await rm(path.join(repo, 'notes'), { recursive: true });
    const r = await pull(); assert.equal(r.status, 200, JSON.stringify(r)); assert.equal(await readFile(path.join(repo, 'notes'), 'utf8'), 'theirs\n');
  });
  await t.test('a clone without its folder lists still pulls with a file staged', async () => {
    const { repo, bare, top, g, put, pull, other } = await make('first');
    g(bare, 'config', 'uploadpack.allowFilter', 'true'); g(bare, 'config', 'uploadpack.allowAnySHA1InWant', 'true');
    await rm(repo, { recursive: true }); g(top, 'clone', '-q', '--filter=tree:0', 'file://' + bare, repo);
    await mkdir(path.join(other, 'more')); await writeFile(path.join(other, 'more/b.md'), 'b\n'); g(other, 'add', '.'); g(other, 'commit', '-qm', 'more'); g(other, 'push', '-q', 'origin', 'main');
    await put('mine/n.md', 'mine\n'); g(repo, 'add', '.');
    const r = await pull(); assert.equal(r.status, 200, JSON.stringify(r));
    assert.equal(g(repo, 'status', '--porcelain'), 'A  mine/n.md\n'); assert.equal(await readFile(path.join(repo, 'more/b.md'), 'utf8'), 'b\n');
  });
});

test('Git actions: the status read of a partial clone fetches nothing', async (t) => {
  const s = await setup(), marker = path.join(s.top, 'fetched'), PATH = process.env.PATH;
  t.after(async () => { process.env.PATH = PATH; await rm(s.top, { recursive: true, force: true }); });
  const lines = Array.from({ length: 40 }, (_, i) => `line ${i}`).join('\n') + '\n';
  await writeFile(path.join(s.repo, 'big.txt'), lines); s.g(s.repo, 'add', 'big.txt'); s.g(s.repo, 'commit', '-qm', 'big'); s.g(s.repo, 'push', '-q');
  s.g(s.bare, 'config', 'uploadpack.allowFilter', 'true');
  const pc = path.join(s.top, 'pc');
  s.g(s.top, 'clone', '-q', '--no-checkout', '--filter=blob:none', 'file://' + s.bare, pc);
  s.g(pc, 'read-tree', 'HEAD'); s.g(pc, 'rm', '-q', '--cached', 'big.txt');
  await writeFile(path.join(pc, 'moved.txt'), lines.replace('line 7', 'line seven')); s.g(pc, 'add', 'moved.txt');
  s.g(pc, 'config', 'remote.origin.url', 'ssh://example.invalid/r'); s.g(pc, 'config', 'core.sshCommand', `touch ${marker}; false`);
  s.g(pc, 'config', 'protocol.allow', 'always'); s.g(pc, 'config', 'protocol.ssh.allow', 'always'); // the repository allows every transport
  assert.match(s.g(pc, 'rev-list', '--objects', '--missing=print', 'HEAD'), new RegExp('^\\?' + s.g(s.repo, 'rev-parse', 'HEAD:big.txt').trim(), 'm')); // the old side is not here
  const id = randomUUID(), git = createGit({ link: { row: (x) => (x === id ? { id } : null), cwd: async () => pc } });
  // At the process: the status runs with an empty transport allowlist and protocol.allow=never, whatever the config.
  const real = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim(), seen = path.join(s.top, 'no-transport');
  await writeFile(path.join(s.bin, 'git'), `#!/bin/sh\ncase "$*" in *" status "*) if [ "\${GIT_ALLOW_PROTOCOL+x}" = x ] && [ -z "$GIT_ALLOW_PROTOCOL" ]; then case "$*" in *protocol.allow=never*) touch "${seen}" ;; esac; fi ;; esac\nexec "${real}" "$@"\n`);
  await chmod(path.join(s.bin, 'git'), 0o755); process.env.PATH = s.bin + path.delimiter + PATH;
  assert.equal((await git.status(id)).status, 200);
  assert.equal(existsSync(marker), false, 'the read started a fetch');
  assert.equal(existsSync(seen), true, 'the status ran with transports allowed');
});

test('Git actions: a rename whose old name holds a new or ignored file, a filtered file, and a staging write-back that fails after the commit', async (t) => {
  const s = await setup();
  t.after(async () => { await rm(s.top, { recursive: true, force: true }); });
  const { git, id, repo, g } = s, act = async (files, message = 'x') => git.act(id, { stamp: (await git.status(id)).stamp, root: s.root, action: 'commit', head: s.head(), branch: 'feat', message, files });
  g(repo, 'switch', '-q', '-c', 'feat');
  // A rename whose old name now holds a new file: the rename alone takes the rename only, and the file stays staged as
  // it was. Marked intent-to-add, the new file lists before the rename (status order), which once made it read as the rename.
  g(repo, 'mv', 'base.txt', 'moved.txt'); await writeFile(path.join(repo, 'base.txt'), 'other\n'); g(repo, 'add', '-N', 'base.txt');
  const st = await git.status(id);
  assert.ok(st.files.some(f => f.from === 'base.txt' && f.path === 'moved.txt') && st.files.some(f => f.path === 'base.txt' && f.xy === '.A'), JSON.stringify(st.files));
  let r = await act(['moved.txt'], 'mv');
  assert.equal(r.status, 200, JSON.stringify(r)); assert.equal(g(repo, 'show', 'HEAD:moved.txt'), 'base\n');
  assert.equal(g(repo, 'ls-tree', '--name-only', 'HEAD', 'base.txt').trim(), '', 'the file at the old name was committed');
  assert.match(g(repo, 'status', '--porcelain', '--', 'base.txt'), /^ A base\.txt/m, 'the intent-to-add mark was dropped');
  r = await act(['base.txt'], 'new base'); // the file at the old name: itself, not the rename
  assert.equal(r.status, 200, JSON.stringify(r)); assert.equal(g(repo, 'show', '--name-only', '--format=', 'HEAD').trim(), 'base.txt'); assert.equal(g(repo, 'show', 'HEAD:base.txt'), 'other\n');
  // An ignored file now at a renamed file's old name: never listed, never committed.
  g(repo, 'mv', 'moved.txt', 'm2.txt'); await writeFile(path.join(repo, 'moved.txt'), 'made again\n');
  await writeFile(path.join(repo, '.git', 'info', 'exclude'), 'moved.txt\n');
  r = await act(['m2.txt'], 'mv2');
  assert.equal(r.status, 200, JSON.stringify(r)); assert.equal(g(repo, 'ls-tree', '--name-only', 'HEAD', 'moved.txt').trim(), '', 'the ignored file was committed');
  assert.equal(g(repo, 'show', 'HEAD:m2.txt'), 'base\n');
  await writeFile(path.join(repo, '.git', 'info', 'exclude'), ''); await rm(path.join(repo, 'moved.txt')); g(repo, 'mv', 'm2.txt', 'moved.txt'); g(repo, 'commit', '-qm', 'back');
  // A hook that stages everything puts the unticked file at a rename's old name back: refused, nothing moves.
  g(repo, 'mv', 'moved.txt', 'm3.txt'); await writeFile(path.join(repo, 'moved.txt'), 'replacement\n');
  await writeFile(path.join(repo, '.git/hooks/pre-commit'), '#!/bin/sh\ngit add -A\n'); await chmod(path.join(repo, '.git/hooks/pre-commit'), 0o755);
  const h3 = s.head(); r = await act(['m3.txt'], 'mv3');
  assert.equal(r.error, 'hook-added', JSON.stringify(r)); assert.ok(r.files.includes('moved.txt'), JSON.stringify(r)); assert.equal(s.head(), h3);
  await rm(path.join(repo, '.git/hooks/pre-commit')); await rm(path.join(repo, 'moved.txt')); g(repo, 'mv', 'm3.txt', 'moved.txt');
  assert.equal(g(repo, 'status', '--porcelain'), '', 'the refused commit left the checkout changed');
  // A file with a content filter whose stat changed: listed, marked as maybe changed; a plain edit is not marked.
  g(repo, 'config', 'filter.up.clean', 'tr a-z A-Z'); g(repo, 'config', 'filter.up.smudge', 'cat');
  await writeFile(path.join(repo, '.gitattributes'), '*.up filter=up\n'); await writeFile(path.join(repo, 'x.up'), 'abc\n');
  g(repo, 'add', '.gitattributes', 'x.up'); g(repo, 'commit', '-qm', 'up');
  const later = new Date(Date.now() + 5000); await utimes(path.join(repo, 'x.up'), later, later); await writeFile(path.join(repo, 'moved.txt'), 'base2\n');
  const fs = (await git.status(id)).files;
  assert.equal(fs.find(f => f.path === 'x.up')?.filtered, true, JSON.stringify(fs)); assert.equal(fs.find(f => f.path === 'moved.txt')?.filtered, undefined);
  assert.doesNotMatch(g(repo, 'status', '--porcelain'), /x\.up/, 'git, running the filter, finds it unchanged');
  g(repo, 'checkout', '-q', '--', 'moved.txt');
  // Writing the staging back fails after the branch has the commit: the commit stands, says so, and the staging is untouched.
  await writeFile(path.join(repo, 'staged.txt'), 's\n'); g(repo, 'add', 'staged.txt'); await writeFile(path.join(repo, 'w.txt'), 'w\n');
  await writeFile(path.join(repo, '.git/hooks/pre-commit'), '#!/bin/sh\nmkdir "$GIT_INDEX_FILE.next"\n'); await chmod(path.join(repo, '.git/hooks/pre-commit'), 0o755);
  const stamp = (await git.status(id)).stamp, before = await readFile(path.join(repo, '.git/index')), h0 = s.head();
  r = await git.act(id, { stamp, root: s.root, action: 'commit', head: h0, branch: 'feat', message: 'w', files: ['w.txt'] });
  assert.equal(r.status, 409, JSON.stringify(r)); assert.equal(r.step, 'index'); assert.deepEqual(r.done, ['commit']);
  assert.notEqual(s.head(), h0); assert.equal(g(repo, 'show', '--name-only', '--format=', 'HEAD').trim(), 'w.txt');
  assert.deepEqual(await readFile(path.join(repo, '.git/index')), before, 'the staging changed');
  assert.equal(existsSync(path.join(repo, '.git/index.lock')), false, 'the lock was left behind');
  assert.deepEqual(readdirSync(path.join(repo, '.git')).filter(n => n.startsWith('p9-')), [], 'a private file was left behind');
  // The staging cannot be read for a reason other than there being none: refused at step index, not taken as empty
  // (which would write back only the committed path and drop staged.txt). Root reads any file, so not as root.
  if (process.getuid?.() === 0 || process.platform === 'win32') return;
  const ix = path.join(repo, '.git/index');
  await rm(path.join(repo, '.git/hooks/pre-commit')); // made unreadable once the branch has the commit, as update-ref finishes
  const rth = path.join(repo, '.git/hooks/reference-transaction');
  await writeFile(rth, `#!/bin/sh\n[ "$1" = committed ] && chmod 000 "${ix}"\nexit 0\n`); await chmod(rth, 0o755); await writeFile(path.join(repo, 'v.txt'), 'v\n');
  const stamp2 = (await git.status(id)).stamp, h1 = s.head();
  r = await git.act(id, { stamp: stamp2, root: s.root, action: 'commit', head: h1, branch: 'feat', message: 'v', files: ['v.txt'] });
  await chmod(ix, 0o644);
  assert.equal(r.step, 'index', JSON.stringify(r)); assert.deepEqual(r.done, ['commit']); assert.notEqual(s.head(), h1);
  assert.match(g(repo, 'diff', '--cached', '--name-only'), /staged\.txt/, 'the staged file was dropped');
});

test('Git actions: one changed file\'s diff, for a path the status lists and nothing else', async (t) => {
  const s = await setup();
  t.after(async () => { await rm(s.top, { recursive: true, force: true }); });
  const { git, id, repo, g } = s, put = (f, text) => writeFile(path.join(repo, f), text);
  const diff = async (f) => { const r = await git.fileDiff(id, f); assert.equal(r.status, 200, f + ': ' + JSON.stringify(r)); return r; };
  // A submodule with an edit of its own: listed only when its commit moves, and its own filter never runs.
  const sub = path.join(s.top, 'sub'), ran = path.join(s.top, 'ran'); await mkdir(sub);
  g(sub, 'init', '-q', '-b', 'main'); g(sub, 'config', 'user.name', 'T'); g(sub, 'config', 'user.email', 't@example.invalid'); g(sub, 'config', 'commit.gpgsign', 'false');
  await writeFile(path.join(sub, 's.txt'), 'one\n'); g(sub, 'add', '.'); g(sub, 'commit', '-qm', 'one');
  g(repo, '-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', sub, 'sub');
  await put('gone.txt', 'gone\n'); await put('old.txt', 'the same\ntext\n'); await put('[id].txt', 'a\n'); await put('i.txt', 'not picked\n'); await put('bin.dat', Buffer.from([0, 1, 2]));
  g(repo, 'add', '.'); g(repo, 'commit', '-qm', 'more');
  g(path.join(repo, 'sub'), 'config', 'user.name', 'T'); g(path.join(repo, 'sub'), 'config', 'user.email', 't@example.invalid');
  g(path.join(repo, 'sub'), '-c', 'commit.gpgsign=false', 'commit', '-q', '--allow-empty', '-m', 'two');
  g(path.join(repo, 'sub'), 'config', 'filter.x.clean', `touch ${ran}; cat`);
  await put('sub/.gitattributes', '* filter=x\n'); await put('sub/s.txt', 'edited\n');
  // Edited, and part of it staged: the diff is everything since the last commit.
  await put('base.txt', 'base\nstaged\n'); g(repo, 'add', 'base.txt'); await put('base.txt', 'base\nstaged\nand not\n');
  assert.match((await diff('base.txt')).diff, /^\+staged\n\+and not$/m);
  assert.equal((await diff('base.txt')).truncated, false);
  await put('new.txt', 'new\n'); assert.match((await diff('new.txt')).diff, /^new file mode[^]*^\+new$/m);
  await rm(path.join(repo, 'gone.txt')); assert.match((await diff('gone.txt')).diff, /^deleted file mode[^]*^-gone$/m);
  g(repo, 'mv', 'old.txt', 'moved.txt'); const moved = (await diff('moved.txt')).diff;
  assert.match(moved, /^rename from old\.txt\nrename to moved\.txt$/m); assert.doesNotMatch(moved, /^[-+]the same/m);
  await put('bin.dat', Buffer.from([0, 3, 4])); assert.match((await diff('bin.dat')).diff, /^Binary files /m);
  // A name is never a pattern.
  await put('[id].txt', 'b\n'); await put('i.txt', 'changed too\n');
  assert.deepEqual([...(await diff('[id].txt')).diff.matchAll(/^diff --git (.*)$/gm)].map((m) => m[1]), ['a/[id].txt b/[id].txt']);
  if (process.platform !== 'win32') {
    // A new link shows its target, never the file it points at.
    await put('../secret', 'SECRET\n'); await symlink(path.join(s.top, 'secret'), path.join(repo, 'link'));
    const link = (await diff('link')).diff; assert.match(link, /^new file mode 120000$/m); assert.doesNotMatch(link, /SECRET/);
    await put('a\tb.txt', 'tab\n'); assert.match((await diff('a\tb.txt')).diff, /^\+tab$/m);
    assert.match((await diff('sub')).diff, /^\+Subproject commit /m); assert.equal(existsSync(ran), false, 'git ran inside the submodule');
  }
  // Too long: the start, and it says so. Longer than git's kept output (16 MB) is the same.
  for (const size of [400_000, 17 * 1024 * 1024]) {
    await put('long.txt', 'x'.repeat(99).concat('\n').repeat(size / 100));
    const long = await diff('long.txt'); assert.equal(long.truncated, true); assert.equal(long.diff.length, 250_000); assert.match(long.diff, /^\+x{99}$/m);
  }
  // Only what the status lists: not an unchanged file, an ignored one, a path outside, or no path.
  g(repo, 'checkout', '-q', '--', 'i.txt'); await put('.git/info/exclude', 'hidden.txt\n'); await put('hidden.txt', 'h\n');
  for (const f of ['i.txt', 'hidden.txt', '../secret', '.git/config', path.join(repo, 'base.txt'), '--output=x']) assert.equal((await git.fileDiff(id, f)).error, 'file-not-changed', f);
  for (const f of ['', undefined, 'x'.repeat(5000)]) assert.equal((await git.fileDiff(id, f)).status, 400);
  assert.equal((await git.fileDiff(randomUUID(), 'base.txt')).status, 404);
  // Git that cannot read the last commit's copy is a failure, never "no change".
  const blob = g(repo, 'rev-parse', 'HEAD:base.txt').trim(); await rm(path.join(repo, '.git/objects', blob.slice(0, 2), blob.slice(2)), { force: true });
  assert.equal((await git.fileDiff(id, 'base.txt')).error, 'diff-failed');
});
