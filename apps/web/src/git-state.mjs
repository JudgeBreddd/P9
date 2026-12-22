// Git actions (SECURITY.md § Git actions): what the card's git button says and does for a chat folder's git status, and
// why each menu step is off. Pure, so the daemon's tests and the shell use the same words. st is the daemon's status:
// { branch (null: detached), op (an unfinished merge, rebase…), isDefault, defaultBranch (null: P9 cannot tell), files: [{ path }],
// upstream, ahead, behind, remote }.
const ACT = (label, action, extra) => ({ label, action, disabled: false, why: '', ...extra });
const OFF = (label, why) => ({ label, action: null, disabled: true, why });
// A commit here goes to the default branch, or to a branch P9 cannot tell is not it: the button names the branch.
export const onDefault = st => !!st?.branch && (st.isDefault || !st.defaultBranch);
const OP = op => `A ${op} is not finished: finish or abort it in a terminal first.`;

export function quickAction(st) {
  if (!st) return OFF('Git', 'Reading git status');
  if (st.error) return OFF('Git', st.error === 'not-a-repo' ? 'This folder is not a git repository.' : 'Git status could not be read.');
  if (st.branch === null) return OFF('Commit', 'Detached HEAD: check out a branch first.');
  if (st.op) return OFF('Commit', OP(st.op));
  if (st.unmerged) return OFF('Commit', GIT_WHY.unmerged);
  if (st.files.length) return ACT('Commit', 'commit', onDefault(st) ? { confirmDefault: true } : {});
  const p = pushWhy(st);
  if (!p) return ACT('Push', 'push');
  if (st.upLocal || st.pushBlock) return OFF('Push', p);
  if (st.upstream && st.behind) return pullWhy(st) ? OFF('Pull', pullWhy(st)) : ACT('Pull', 'pull');
  if (st.upstream && st.head && st.remote) return OFF('Up to date', p);
  return OFF('No changes', 'Nothing to commit.');
}

// Why Push is off ('' when on): it needs a branch with a commit, a remote, and commits the upstream lacks (a branch with
// no upstream yet pushes as a new branch). Behind its upstream, the remote would refuse it.
export function pushWhy(st) {
  if (!st || st.error) return 'Git status could not be read.';
  if (st.branch === null) return 'Detached HEAD: check out a branch first.';
  if (st.op) return OP(st.op);
  if (!st.head) return 'This branch has no commit yet.';
  if (!st.remote) return 'This repository has no remote to push to.';
  if (st.upLocal) return GIT_WHY['local-upstream'];
  if (st.pushBlock) return GIT_WHY[st.pushBlock] ?? 'P9 cannot push this branch. Push it from a terminal.';
  if (st.upstream && st.behind) return `The upstream has ${st.behind} commit${st.behind === 1 ? '' : 's'} this branch lacks: pull first.`;
  if (st.upstream && st.upRemote && !st.gone && !st.ahead) return 'Everything is pushed.';
  return '';
}

// Why Pull is off ('' when on): it needs a branch tracking a remote branch, with no unfinished operation. On even when
// the last fetch saw nothing new: Pull fetches first.
export function pullWhy(st) {
  if (!st || st.error) return 'Git status could not be read.';
  if (st.branch === null) return 'Detached HEAD: check out a branch first.';
  if (st.op) return OP(st.op);
  if (st.unmerged) return GIT_WHY.unmerged;
  if (st.upLocal) return GIT_WHY['local-upstream'];
  if (!st.upRemote || !st.upBranch) return GIT_WHY['no-upstream'];
  if (st.ahead && st.behind) return 'This branch and its upstream both have new commits: merge or rebase in a terminal.';
  return '';
}

// The PR read (GET /chat/:id/git/pr) if it answers this status: the same folder, remote, tracked branch and checked-out
// branch, else null.
export const prFor = (st, p) => (p && st && !st.error && p.root === st.root && p.remote === st.remote && p.local === st.branch && p.branch === ((!st.upLocal && st.upBranch) || st.branch) ? p : null);
const PR_WHY = {
  'linked-remote-mismatch': 'This branch uses a remote outside the linked GitHub repository.',
  missing: 'Install the GitHub CLI (gh) to see this branch\'s pull request.',
  'signed-out': 'Sign in to GitHub in a terminal (gh auth login) to see this branch\'s pull request.',
  'not-github': 'This repository\'s remote is not on GitHub.',
  several: 'This branch pushes to several places: open its pull request on GitHub.',
  error: 'GitHub did not answer. Open this menu again to ask again.',
};
// View PR: the branch's open pull request, with the reason it is off.
export function viewPr(st, p) {
  const pr = prFor(st, p), on = pr?.gh === 'ok' && pr.pr;
  const why = !st ? 'Reading git status' : st.error ? 'Git status could not be read.' : st.branch === null ? 'Detached HEAD: check out a branch first.'
    : !st.remote ? 'This repository has no remote.'
    : !pr ? 'Looking for a pull request…' : pr.gh !== 'ok' ? PR_WHY[pr.gh] ?? PR_WHY.error : !pr.pr ? 'This branch has no open pull request.' : '';
  return { action: 'view-pr', label: on ? `View PR #${pr.pr.number}` : 'View PR', disabled: !!why, why, ...(on ? { url: pr.pr.url, title: pr.pr.title } : {}) };
}

// Open PR: off while the branch has an open PR (View PR has it). Whether GitHub has this commit is the daemon's answer to
// the click (a clone's tracking ref can be behind a push from elsewhere), so the menu does not guess it.
export function openPr(st, p) {
  const pr = prFor(st, p), v = viewPr(st, p);
  const why = !v.disabled ? `This branch already has pull request #${pr.pr.number}.` : !pr || pr.gh !== 'ok' ? v.why
    : pr.head !== st.head ? 'Looking for a pull request…' : '';
  return { action: 'open-pr', label: 'Open PR…', disabled: !!why, why };
}

// The menu's steps, each with the reason it is off. p: the card's PR read.
export function menuItems(st, pr) {
  const why = !st ? 'Reading git status' : st.error ? 'Git status could not be read.' : st.branch === null ? 'Detached HEAD: check out a branch first.'
    : st.op ? OP(st.op) : st.unmerged ? GIT_WHY.unmerged : st.files.length ? '' : 'No changes to commit.';
  const p = st ? pushWhy(st) : 'Reading git status';
  const pl = st ? pullWhy(st) : 'Reading git status';
  return [{ action: 'commit', label: 'Commit…', disabled: !!why, why }, { action: 'push', label: 'Push', disabled: !!p, why: p },
    { action: 'pull', label: st?.behind ? `Pull ${st.behind} commit${st.behind === 1 ? '' : 's'}` : 'Pull', disabled: !!pl, why: pl }, viewPr(st, pr), openPr(st, pr)];
}

// The side panel row's PR: its number, and the hover's lines the daemon wrote (git-actions.mjs prHover). p: prFor's answer or null.
export function prMark(p) {
  const x = p?.gh === 'ok' ? p.pr : null; if (!x) return null;
  return { number: x.number, url: x.url, state: x.detail?.state ?? 'OPEN', draft: !!x.isDraft, checks: x.detail?.checks ?? null, title: (x.hover ?? [`#${x.number} ${x.title}`]).join('\n') };
}

// The card's PR row: the open PR's checks, and its one action by what holds it: conflicts -> Resolve, a draft -> Ready,
// failing checks -> Fix (both put a task in the chat's box), checks still running -> none, else Merge. null: no row
// (no open PR, or GitHub's state not read yet). p: the card's PR read for this status (prFor).
export const METHOD = { squash: 'Squash and merge', merge: 'Merge', rebase: 'Rebase and merge' };
export function prRow(st, p) {
  const pr = prFor(st, p), x = pr?.gh === 'ok' ? pr.pr : null, d = x?.detail;
  if (!d || d.state !== 'OPEN') return null;
  const checks = x.checksWord ?? 'No checks';
  const act = d.mergeable === 'CONFLICTING' ? ACT('Resolve', 'pr-resolve', { tip: 'Ask the agent to resolve the conflicts with ' + d.base })
    : d.isDraft ? ACT('Ready', 'pr-ready', { tip: 'Mark the pull request ready for review' })
    : d.checks === 'FAILURE' || d.checks === 'ERROR' ? ACT('Fix', 'pr-fix', { tip: 'Ask the agent to fix the failing checks' })
    : d.checks === 'PENDING' || d.checks === 'EXPECTED' ? null
    : d.mergeable === 'UNKNOWN' ? OFF('Merge', 'GitHub is still checking for conflicts')
    : !d.methods?.length ? OFF('Merge', 'This repository allows no merge method P9 can use.')
    : ACT(METHOD[d.methods[0]] ?? 'Merge', 'pr-merge', { tip: `Merge into ${d.base} on GitHub (asks first)` });
  return { number: x.number, url: x.url, title: x.title, checks, running: d.checks === 'PENDING' || d.checks === 'EXPECTED', act };
}
// The task Fix and Resolve put in the chat's box: what is wrong, by name, with the links GitHub gave.
export function prTask(row, d, kind) {
  if (kind === 'pr-resolve') return `Pull request #${row.number} (${row.title}) has merge conflicts with ${d.base}. Bring ${d.base} into this branch, resolve the conflicts, run the tests that cover them, and push.`;
  const list = (d.failing ?? []).map(f => `- ${f.name}${f.url ? ' ' + f.url : ''}`).join('\n') || '- (GitHub named none; look at the PR\'s checks)';
  return `Pull request #${row.number} (${row.title}) has failing checks:\n${list}\nFind why each fails, fix it, and push.`;
}

// The daemon's refusals, as the toast says them.
export const GIT_WHY = {
  'branch-moved': 'The branch changed since the card read it. Nothing was changed; look again.',
  'in-progress': 'A merge, rebase, cherry-pick or revert is not finished. Nothing was changed.',
  'hook-added': 'A commit hook added files you did not pick. Nothing was committed; your staging is as it was.',
  'nothing-to-commit': 'The picked files match the last commit. Nothing was committed.',
  'git-too-old': 'Committing from P9 needs git 2.36 or newer.',
  detached: 'Detached HEAD: check out a branch first.',
  'default-branch': 'This is the default branch.',
  'no-files': 'Pick at least one file.',
  'file-not-changed': 'A picked file has no change any more. Look again.',
  'bad-message': 'Write a commit message.',
  'bad-branch': 'That is not a branch name git accepts.',
  'no-upstream': 'This branch does not track a remote branch yet: push it first.',
  diverged: 'This branch and its upstream both have new commits. P9 pulls only by fast-forward; merge or rebase in a terminal. Nothing was changed.',
  'pull-dirty': 'Your uncommitted changes touch files the new commits change. Commit or stash them first. Nothing was changed.',
  'bad-new-branch': 'That is not a branch name git accepts. Nothing was committed.',
  'branch-exists': 'A branch of that name already exists. Nothing was committed; pick another name.',
  'folder-moved': 'The chat\'s folder is now a different repository. Nothing was changed; look again.',
  'bad-root': 'The card had no folder to act on. Look again.',
  busy: 'A git action is already running in this folder.',
  unpushed: 'GitHub does not show this branch at this commit. Push it first, or check that gh can read this repository.',
  'pr-same-branch': 'This branch is the repository\'s default branch, which a pull request goes into.',
  'gh-missing': 'Install the GitHub CLI (gh) to open a pull request.',
  'gh-signed-out': 'Sign in to GitHub in a terminal (gh auth login) to open a pull request.',
  'linked-checkout-unavailable': 'The linked GitHub checkout is unavailable. Choose it again on the project page.',
  'linked-repo-changed': 'The linked checkout no longer has the selected GitHub origin. Check it on the project page.',
  'linked-remote-mismatch': 'This branch uses a remote outside the linked GitHub repository.',
  'gh-linked-remote-mismatch': 'This branch uses a remote outside the linked GitHub repository.',
  'gh-not-github': 'This repository\'s remote is not on GitHub.',
  'gh-error': 'GitHub did not answer. Nothing was opened; try again.',
  'ref-unread': 'GitHub did not show P9 this branch (a token without read access to the code, or no answer). Try again, or open the pull request on GitHub.',
  'pr-unknown': 'GitHub did not say whether the pull request was opened. Look with View PR before you try again.',
  'index-locked': 'Another git command is running in this folder (its index.lock is there). Try again when it ends.',
  unmerged: 'Some files still have conflicts: resolve them first.',
  'staging-changed': 'The staged changes in this folder changed after the dialog opened (another git command ran). Look at them and commit again.',
  'not-a-repo': 'This folder is not a git repository.',
  'no-remote': 'This repository has no remote to push to.',
  'up-to-date': 'Everything is pushed.',
  'many-urls': 'This remote has more than one URL. Push it from a terminal.',
  'odd-url': 'P9 cannot hold a push to this URL to the address you confirm (it starts with a transport prefix). Push it from a terminal.',
  'hook-unavailable': 'P9 could not run its push check (the temporary folder does not allow running files), so nothing was sent. Push it from a terminal.',
  'push-elsewhere': 'This branch pushes somewhere other than where it pulls from (a fork, or a separate push URL). Push it from a terminal.',
  'local-upstream': 'This branch tracks a local branch, not a remote. Push it from a terminal.',
  'bad-confirm': 'The confirmation did not come through. Push again.',
  'pr-changed': 'This branch\'s pull request changed since the card read it. Nothing was done; look again.',
  'pr-closed': 'The pull request is no longer open. Nothing was done.',
  'pr-moved': 'The pull request has new commits since the card showed it. Nothing was merged; look at them first.',
  'pr-draft': 'The pull request is a draft: mark it ready first.',
  'pr-conflicts': 'The pull request has conflicts with its base. Nothing was merged.',
  'no-merge-method': 'This repository allows no merge method P9 can use. Merge it on GitHub.',
  'merge-unknown': 'GitHub did not say whether the pull request merged. Look at it on GitHub before you try again.',
  'bad-remote': 'The remote\'s name starts with a dash, so P9 will not hand it to git. Rename it with git remote rename.',
};
// Where the folder is comes from the status read after the switch and the commit's hooks, not from the request.
export function newBranchText(b, to) {
  // A switch git ended with an error after it moved the folder (a failing post-checkout hook) is not a clean success.
  const on = b.git?.branch, said = typeof b.switched === 'string' ? b.switched : b.switched === true ? '' : 'no output';
  if (on === to) return `Committed on the new branch ${to}, now checked out.` + (said ? ` Git reported an error while switching: ${said}` : '');
  const why = said ? ` Git did not switch to it: ${said}` : '';
  return `Committed on the new branch ${to}.` + (on ? ` The folder is on ${on}.` : b.git ? ' The folder is on no branch.' : '') + why;
}

// A failed step says which and what git said (a push's hook or the remote's refusal is in git's own words).
export function failText(r) {
  const b = r.body ?? {}, said = String(b.output || '').trim().split('\n').slice(-3).join(' ').slice(0, 300) || 'no output';
  return GIT_WHY[b.error] ?? (b.error !== 'step-failed' ? 'Git action failed (' + (b.error || r.status) + ').'
    : b.step === 'index' ? 'Your staging was not updated to match it: ' + said : b.step === 'hook' ? 'A commit hook refused it: ' + said
    : b.step === 'push' ? 'The push failed: ' + said : b.step === 'fetch' ? 'Fetching the upstream failed: ' + said : b.step === 'merge' ? 'Git did not fast-forward: ' + said : b.step === 'pr' ? 'GitHub did not open the pull request: ' + said : b.step === 'merge-pr' ? 'GitHub did not merge it: ' + said : b.step === 'ready' ? 'GitHub did not mark it ready: ' + said : `The ${b.step} step failed: ${said}`);
}
// What a commit, push or pull's answer says (/next's line under the git row).
// level 'ok' or 'warn'. A push's confirm-push answer is not here: it opens the confirmation.
export function gitSaid(act, r) {
  const b = r.body ?? {};
  if (r.status !== 200) return { txt: (act.action === 'commit' && b.done?.includes('commit') ? 'Committed. ' : '') + failText(r) + (b.error === 'hook-added' && b.files?.length ? ' (' + b.files.slice(0, 3).join(', ') + ')' : ''), level: 'warn' };
  if (act.action === 'pull') return { txt: b.upToDate ? `Already up to date with ${act.branch}'s upstream.` : `Pulled: ${act.branch} is now at ${String(b.to).slice(0, 7)}.`, level: 'ok' };
  if (act.action === 'push') return { txt: `Pushed to ${b.ref} on ${b.remote}` + (b.tracked ? '' : '. Git did not record it as the branch\'s upstream.'), level: b.tracked ? 'ok' : 'warn' };
  const to = b.branch ?? act.branch;
  return { txt: b.moved ? (b.branch ? `Committed on the new branch ${to}. The folder moved to another branch meanwhile, so it stays there and its staging was left as it is.` : `Committed to ${to}. The folder is now on another branch, so its staging was left as it is.`)
    : b.branch ? newBranchText(b, to) : 'Committed', level: b.branch && (b.git?.branch !== to || b.switched !== true) ? 'warn' : 'ok' };
}
