// The card's pull request helpers (SECURITY.md § Git actions), split out of git-state.mjs so /next's first bundle loads
// only these and not git-state's menu and refusal text (test/next-bundle.test.mjs). git-state.mjs re-exports them.
export const ACT = (label, action, extra) => ({ label, action, disabled: false, why: '', ...extra });
export const OFF = (label, why) => ({ label, action: null, disabled: true, why });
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

// The side panel row's PR: its number, and the hover's lines the daemon wrote (git-actions.mjs prHover). p: prFor's answer or null.
export function prMark(p) {
  const x = p?.gh === 'ok' ? p.pr : null; if (!x) return null;
  const d = x.detail, st = d?.state ?? 'OPEN', ch = d?.checks ?? null;
  const tone = st === 'MERGED' ? 'purple' : st === 'CLOSED' || x.isDraft ? 'blue' : ch === 'FAILURE' || ch === 'ERROR' || d?.mergeable === 'CONFLICTING' ? 'red' : ch === 'SUCCESS' ? 'green' : 'blue';
  return { number: x.number, url: x.url, state: st, draft: !!x.isDraft, checks: ch, tone, title: (x.hover ?? [`#${x.number} ${x.title}`]).join('\n') };
}

// The card's PR row: the open PR's checks, and its one action by what holds it: conflicts -> Resolve, a draft -> Ready,
// failing checks -> Fix (both put a task in the chat's box), checks still running -> none, else Merge. null: no row
// (no open PR, or GitHub's state not read yet). p: the card's PR read for this status (prFor).
export const METHOD = { squash: 'Squash and merge', merge: 'Merge', rebase: 'Rebase and merge' };
// In a list beside the others, a plain Merge says which one it is.
export const methodName = (m) => m === 'merge' ? 'Merge commit' : METHOD[m] ?? m;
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
