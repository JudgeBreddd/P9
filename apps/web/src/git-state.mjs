// Git actions (SECURITY.md § Git actions): what the card's git button says and does for a chat folder's git status, and
// why each menu step is off. Pure, so the daemon's tests and the shell use the same words. st is the daemon's status:
// { branch (null: detached), isDefault, files: [{ path }], upstream, ahead, behind, aheadOfDefault, remote, gh, pr }.
// gh: 'ok' when the GitHub CLI is signed in for this remote. pr: the branch's open PR, which View PR opens.
const ACT = (label, action, extra) => ({ label, action, disabled: false, why: '', ...extra });
const OFF = (label, why) => ({ label, action: null, disabled: true, why });

export function quickAction(st) {
  if (!st) return OFF('Git', 'Reading git status');
  if (st.error) return OFF('Git', st.error === 'not-a-repo' ? 'This folder is not a git repository.' : 'Git status could not be read.');
  if (st.branch === null) return OFF('Commit', 'Detached HEAD: check out a branch first.');
  if (st.files.length) return ACT('Commit', 'commit', st.isDefault ? { confirmDefault: true } : {});
  if (st.pr?.state === 'open') return ACT('View PR', 'view', { url: st.pr.url });
  return OFF('No changes', 'Nothing to commit.');
}

// The menu's steps, each with the reason it is off.
export function menuItems(st) {
  const why = !st ? 'Reading git status' : st.error ? 'Git status could not be read.' : st.branch === null ? 'Detached HEAD: check out a branch first.'
    : st.files.length ? '' : 'No changes to commit.';
  return [{ action: 'commit', label: 'Commit…', disabled: !!why, why }];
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
  'folder-moved': 'The chat\'s folder is now a different repository. Nothing was changed; look again.',
  'bad-root': 'The card had no folder to act on. Look again.',
  busy: 'A git action is already running in this folder.',
  'not-a-repo': 'This folder is not a git repository.',
  ...GH_WHY,
};
