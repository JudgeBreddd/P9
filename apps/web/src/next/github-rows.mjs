// The GitHub page's rules (github-page.tsx), with no React so node tests them: which repositories it reads, which rows
// are under Needs me, their order, filters and words.
export const NEEDS_LABEL = 'critical path'; // a project sets its own on its page (needsLabel)
// Who merges a pull request the user approved, as a project's page and the review box name it (projects.mjs mergeOf).
export const MERGE_NAMES = [['me', 'I merge'], ['agent', 'The agent merges'], ['auto', 'Auto-merge']];
export const OLD_MS = 3 * 3_600_000; // open longer than this: the age is amber
export const failing = (checks) => checks === 'FAILURE' || checks === 'ERROR';
const same = (a, b) => a.toLowerCase() === b.toLowerCase();
const label = (p) => p.needsLabel || NEEDS_LABEL;

// Each linked repository once, however many projects link it: read by its first project's ID, its label any of theirs.
export function reposOf(projects) {
  const out = [];
  for (const p of projects) {
    if (!p.github?.repo) continue;
    const has = out.find((r) => same(r.repo, p.github.repo));
    if (!has) out.push({ repo: p.github.repo, id: p.id, projects: [p.id], labels: [label(p)] });
    else { has.projects.push(p.id); if (!has.labels.some((l) => same(l, label(p)))) has.labels.push(label(p)); }
  }
  return out;
}

// The rows of every repository read: kind 'pulls' or 'issues', each with its repository, needs on the project's
// own label and needs on the row (Needs me: that label, someone else's PR, or a failing check; a bot's only when it fails).
export const rowsOf = (repos, reads, kind) => repos.flatMap((r) => (reads[r.repo]?.data?.[kind] ?? []).map((x) => {
  const labels = x.labels.map((l) => ({ ...l, needs: r.labels.some((n) => same(n, l.name)) }));
  return { ...x, labels, repo: r.repo, needs: labels.some((l) => l.needs) || failing(x.checks) || (!x.bot && x.author !== reads[r.repo].data.me) };
}));

// Checks passed and nothing in the way of the merge: a draft counts, as its author may be waiting for a go-ahead.
export const ready = (p) => p.checks === 'SUCCESS' && p.mergeable !== 'CONFLICTING';
// A PR's checks as a word and its colour, here and in the PR view.
/** @type {Record<string, [string, string]>} */
export const CHECKS = { SUCCESS: ['passed', 'text-success'], FAILURE: ['failing', 'text-destructive'], ERROR: ['failing', 'text-destructive'], PENDING: ['running', ''], EXPECTED: ['waiting', ''] };
export const checksWord = (c) => CHECKS[c]?.[0] ?? 'none';
export const NOBODY = '\0'; // the assignee filter's "Nobody": no login can be it

// q: every word in the title, number, author, branch, a label or the repository. The other filters: '' is any.
export function pick(rows, { q = '', draft = '', author = '', label: l = '', assignee = '', checks = '' }) {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  return rows.filter((x) => {
    const text = [x.title, '#' + x.number, x.author, x.branch, x.repo, ...x.labels.map((y) => y.name)].join('\n').toLowerCase();
    return words.every((w) => text.includes(w)) && (!draft || x.draft === (draft === 'draft'))
      && (!author || x.author === author) && (!l || x.labels.some((y) => y.name === l)) && (!checks || checksWord(x.checks) === checks)
      && (!assignee || (assignee === NOBODY ? !x.assignees.length : x.assignees.includes(assignee)));
  });
}

const time = (iso) => Date.parse(iso) || 0;
const oldest = (a, b) => time(a.opened) - time(b.opened) || a.number - b.number;
const ORDER = {
  ready: (a, b) => ready(b) - ready(a) || oldest(a, b),
  age: oldest,
  updated: (a, b) => time(b.updated) - time(a.updated),
  repo: (a, b) => a.repo.localeCompare(b.repo) || oldest(a, b),
};
export const sorted = (rows, by) => [...rows].sort(ORDER[by] ?? oldest);

export function span(ms) {
  const m = Math.max(0, Math.floor(ms / 60_000));
  return m < 1 ? 'under 1 min' : m < 60 ? `${m} min` : m < 48 * 60 ? `${Math.floor(m / 60)} h` : `${Math.floor(m / 1440)} d`;
}
// The default branch's words: "main is red 25 min: linux (0)". A red shows whatever runs after it.
export function mainWords(main, now) {
  if (!main) return { text: '', tone: '' };
  const last = main.state === 'red'
    ? 'red' + (main.since ? ` ${main.least ? 'at least ' : ''}${span(now - time(main.since))}` : '') + (main.failed.length ? `: ${main.failed.slice(0, 2).join(', ')}${main.failed.length > 2 ? ` and ${main.failed.length - 2} more` : ''}` : '')
    : main.state === 'green' ? 'green' : main.running ? '' : 'no checks';
  return { text: `${main.branch} ${[last, main.running && 'running'].filter(Boolean).join(', ')}`, tone: main.state ?? '' };
}

// The PR's chat: of those last shown on its branch, the one used last, with its state as a word. A front chat waits on the
// user here for its own Asks only (ownAsks): its workers' may have nothing to do with this pull request.
export function chatOf(ids, chats) {
  const c = chats.filter((x) => ids.includes(x.id)).sort((a, b) => (b.usedAt ?? 0) - (a.usedAt ?? 0))[0];
  return c ? { id: c.id, title: c.title, state: c.state === 'needs-review' || (c.ownAsks ?? c.asks) ? 'waiting on you' : c.state === 'running' ? 'working' : c.state === 'stopped' ? 'stopped' : 'idle' } : null;
}
