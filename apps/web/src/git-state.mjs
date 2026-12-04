// Git actions (SECURITY.md § Git actions): what the card's git button says and does for a chat folder's git status, and
// why each menu step is off. Pure, so the daemon's tests and the shell use the same words. st is the daemon's status:
// { branch (null: detached), isDefault, files: [{ path }], upstream, ahead, behind, aheadOfDefault, remote, gh, pr }.
// gh: 'ok' when the GitHub CLI is signed in for this remote; anything else means no PR steps. pr: the branch's open PR.
const ACT = (label, action, extra) => ({ label, action, disabled: false, why: '', ...extra });
const OFF = (label, why) => ({ label, action: null, disabled: true, why });

export function quickAction(st) {
  if (!st) return OFF('Git', 'Reading git status');
  if (st.error) return OFF('Git', st.error === 'not-a-repo' ? 'This folder is not a git repository.' : 'Git status could not be read.');
  if (st.branch === null) return OFF('Commit', 'Detached HEAD: check out a branch first.');
  const changes = st.files.length > 0, pr = st.pr?.state === 'open' ? st.pr : null, gh = st.gh === 'ok';
  const confirm = st.isDefault ? { confirmDefault: true } : {};
  if (!st.remote) return changes ? ACT('Commit', 'commit', confirm) : OFF('Up to date', 'No remote to push to.');
  if (st.ahead > 0 && st.behind > 0) return changes ? ACT('Commit', 'commit', confirm) : OFF('Sync', 'The branch and its upstream have both moved. Rebase or merge in a terminal first.');
  if (st.behind > 0) return changes ? ACT('Commit', 'commit', confirm) : ACT('Pull', 'pull');
  if (changes) {
    if (st.isDefault || pr || !gh) return ACT('Commit & push', 'commit_push', confirm);
    return ACT('Commit, push & open PR', 'commit_push_pr');
  }
  if (st.ahead > 0 || (!st.upstream && st.aheadOfDefault > 0 && !st.isDefault)) {
    if (st.isDefault || pr || !gh) return ACT('Push', 'push', confirm);
    return ACT('Push & open PR', 'push_pr');
  }
  if (pr) return ACT('View PR', 'view', { url: pr.url });
  if (gh && !st.isDefault && st.upstream && st.aheadOfDefault > 0) return ACT('Open PR', 'pr');
  return OFF('Up to date', 'Nothing to commit or push.');
}

// The menu's four single steps, each with the reason it is off.
export function menuItems(st) {
  const ok = st && !st.error && st.branch !== null;
  const base = !st ? 'Reading git status' : st.error ? 'Git status could not be read.' : st.branch === null ? 'Detached HEAD: check out a branch first.' : '';
  const commit = !ok ? base : st.files.length ? '' : 'No changes to commit.';
  const push = !ok ? base : !st.remote ? 'No remote to push to.' : st.behind > 0 ? 'The branch is behind its upstream. Pull first.'
    : st.ahead > 0 || (!st.upstream && st.aheadOfDefault > 0) ? '' : 'Nothing to push.';
  const pull = !ok ? base : !st.upstream ? 'The branch has no upstream to pull from.' : '';
  const pr = !ok ? base : st.gh !== 'ok' ? GH_WHY[st.gh] ?? GH_WHY.error : st.isDefault ? 'This is the default branch: open a PR from another branch.'
    : st.pr?.state === 'open' ? 'This branch already has an open PR.' : !st.upstream || st.ahead > 0 ? 'Push the branch first.'
    : st.aheadOfDefault > 0 ? '' : 'The branch has no commits beyond the default branch.';
  return [
    { action: 'commit', label: 'Commit…', disabled: !!commit, why: commit },
    { action: 'push', label: 'Push', disabled: !!push, why: push, ...(st?.isDefault ? { confirmDefault: true } : {}) },
    { action: 'pull', label: 'Pull', disabled: !!pull, why: pull },
    { action: 'pr', label: 'Open PR', disabled: !!pr, why: pr },
  ];
}

export const GH_WHY = {
  missing: 'The GitHub CLI (gh) is not installed on the computer P9 runs on.',
  'signed-out': 'The GitHub CLI (gh) is not signed in: run gh auth login there.',
  'not-github': 'This remote is not on GitHub.',
  error: 'GitHub could not be reached.',
};

// The daemon's refusals, as the toast says them.
export const GIT_WHY = {
  'branch-moved': 'The branch changed since the card read it. Nothing was changed; look again.',
  detached: 'Detached HEAD: check out a branch first.',
  'default-branch': 'This is the default branch.',
  'no-files': 'Pick at least one file.',
  'file-not-changed': 'A picked file has no change any more. Look again.',
  'bad-message': 'Write a commit message.',
  'bad-branch': 'That is not a branch name git accepts.',
  'branch-exists': 'A branch with that name already exists.',
  unpushed: 'Push the branch first.',
  'no-remote': 'No remote to push to.',
  'no-upstream': 'The branch has no upstream to pull from.',
  'folder-moved': 'The chat\'s folder is now a different repository. Nothing was changed; look again.',
  'bad-root': 'The card had no folder to act on. Look again.',
  busy: 'A git action is already running in this folder.',
  'not-a-repo': 'This folder is not a git repository.',
  ...GH_WHY,
};
