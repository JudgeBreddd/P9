import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createGit } from '../apps/server/git-actions.mjs';
import { cacheOf } from './github-cache-shared.mjs';
import { chatOf, mainWords, NOBODY, OLD_MS, pick, reposOf, rowsOf, sorted, span } from '../apps/web/src/next/github-rows.mjs';

const oid = (c) => c.repeat(40);
const commit = (c, parent, state) => ({ oid: oid(c), parents: { nodes: parent ? [{ oid: oid(parent) }] : [] }, statusCheckRollup: state && { state } });
const run = (name, conclusion, completedAt = null) => ({ name, conclusion, completedAt });

// A gh that answers the page's query and, for the default branch, the checks of the commits it names (all by variables).
async function fakeGh(t) {
  const bin = await mkdtemp(path.join(tmpdir(), 'p9-github-page-')), before = process.env.PATH;
  process.env.PATH = bin + path.delimiter + before;
  t.after(async () => { process.env.PATH = before; await rm(bin, { recursive: true, force: true }); });
  await writeFile(path.join(bin, 'gh'), `#!/usr/bin/env node
const args = process.argv.slice(2), answer = JSON.parse(require('node:fs').readFileSync(__dirname + '/answer.json', 'utf8'));
const v = Object.fromEntries(args.filter((a, i) => args[i - 1] === '-f').map(a => [a.slice(0, a.indexOf('=')), a.slice(a.indexOf('=') + 1)]));
if (args.slice(0, 4).join(' ') !== 'api --hostname github.com graphql' || /example|shop|mutation/.test(v.query)) process.exit(1);
const repo = answer[v.o0 + '/' + v.n0];
if (!repo) { console.log(JSON.stringify({ data: { viewer: { login: 'me' }, r0: null }, errors: [{ type: 'NOT_FOUND' }] })); process.exit(1); }
const commits = Object.keys(v).filter(k => /^c\\d+$/.test(k));
if (commits.length && !repo.contexts) process.exit(1);
console.log(JSON.stringify({ data: commits.length
  ? { repository: Object.fromEntries(commits.map(k => [k, { statusCheckRollup: { contexts: { pageInfo: { hasNextPage: !!repo.cut }, nodes: repo.contexts[v[k][0]] ?? [] } } }])) }
  : { viewer: { login: 'me' }, r0: repo.page } }));`, { mode: 0o755 });
  return (answer) => writeFile(path.join(bin, 'answer.json'), JSON.stringify(answer));
}
const page = (history, pulls = [], issues = []) => ({
  defaultBranchRef: { name: 'main', target: { history: { nodes: history } } },
  pullRequests: { totalCount: pulls.length, nodes: pulls }, issues: { totalCount: issues.length, nodes: issues } });

test('the GitHub page reads a linked repository by its project or a chat: PRs, issues, each PR\'s chat and when it was last touched', async (t) => {
  const answer = await fakeGh(t), project = randomUUID(), other = randomUUID(), chat = randomUUID(), far = randomUUID(), twin = randomUUID(), near = randomUUID();
  const pull = { number: 21, title: 'Card prices', isDraft: false, headRefName: 'prices', isCrossRepository: false, mergeable: 'CONFLICTING',
    createdAt: '2026-12-01T10:00:00Z', updatedAt: '2026-12-02T10:00:00Z', additions: 42, deletions: 7, author: { __typename: 'User', login: 'ann' },
    labels: { nodes: [{ name: 'critical path', color: 'd93f0b' }, { name: 'odd', color: 'red;}' }] }, assignees: { nodes: [{ login: 'bo' }] },
    statusCheckRollup: { state: 'SUCCESS' }, timelineItems: { nodes: [{ commit: { committedDate: '2026-12-01T12:00:00Z' } }] } };
  const shop = page([commit('a', null, 'SUCCESS')], [pull, { ...pull, number: 22, updatedAt: '2026-12-02T09:00:00Z', isCrossRepository: true, author: { __typename: 'Bot', login: 'renovate' }, timelineItems: { nodes: [] } }],
    [{ number: 7, title: 'Broken total', createdAt: '2026-12-01T10:00:00Z', updatedAt: 'soon', author: null, labels: { nodes: [] }, assignees: { nodes: [] }, comments: { totalCount: 3 } }]);
  shop.pullRequests.totalCount = 140;
  await answer({ 'example/shop': { page: shop } });
  const projects = { [project]: 'example/shop', [other]: 'example/gone', [twin]: 'Example/Shop' }, rows = { [chat]: project, [far]: other, [near]: twin }; // twin links the same one, typed another way
  const git = createGit({ cache: cacheOf(Object.values(projects)), link: { row: (id) => rows[id] ? { id, project: rows[id] } : null, githubOf: (row) => ({ repo: projects[row.project] }),
    projectGithub: (id) => projects[id] && { repo: projects[id] } }, stopAfter: () => 61,
    chatOf: (repo, number, branch) => repo.toLowerCase() === 'example/shop' && branch === 'prices' ? { id: chat, title: 'Prices', archived: true, project } : null });
  const { age, ...got } = await git.pulls(project, true), again = async (id) => { const { age, ...rest } = await git.pulls(id, true); return rest; };
  assert.ok(age >= 0 && age < 5000);
  assert.deepEqual(got, { status: 200, repo: 'example/shop', me: 'me', totals: { pulls: 140, issues: 1 }, stopAfter: 61,
    main: { branch: 'main', state: 'green', running: false, failed: [], since: null, least: false },
    pulls: [{ number: 21, title: 'Card prices', draft: false, branch: 'prices', author: 'ann', checks: 'SUCCESS', opened: '2026-12-01T10:00:00Z',
      updated: '2026-12-02T10:00:00Z', bot: false, labels: [{ name: 'critical path', color: 'd93f0b' }, { name: 'odd', color: null }],
      assignees: ['bo'], mergeable: 'CONFLICTING', additions: 42, deletions: 7, quietAt: '2026-12-01T12:00:00Z', chat: { id: chat, title: 'Prices', archived: true } },
    { ...got.pulls?.[0], number: 22, updated: '2026-12-02T09:00:00Z', author: 'renovate', bot: true, quietAt: '2026-12-01T10:00:00Z', chat: null }], // a fork's branch of the same name is not this chat's
    issues: [{ number: 7, title: 'Broken total', opened: '2026-12-01T10:00:00Z', updated: null, bot: false, labels: [], assignees: [], author: '', comments: 3 }] });
  assert.deepEqual(await again(chat), got); // a chat of that project reads the same
  assert.deepEqual([(await git.pulls(other, true)).status, (await git.pulls(other, true)).error], [502, 'gh-error']); // its own failure only
  assert.equal((await git.pulls(randomUUID(), true)).status, 404);
});

test('the GitHub page\'s main line: a red stays named and dated while a newer run goes, along the branch\'s own commits', async (t) => {
  const answer = await fakeGh(t), project = randomUUID();
  const git = createGit({ cache: cacheOf(['example/shop']), link: { row: () => null, projectGithub: () => ({ repo: 'example/shop' }) } });
  const main = async (history, contexts, cut) => { await answer({ 'example/shop': { page: page(history), contexts, cut } }); return (await git.pulls(project, true, true)).main; };
  const at = (n) => `2026-12-01T10:${n}:00Z`;
  // d is still running, c and b failed, a passed; e is a merged PR's own commit, listed between them by date.
  const history = [commit('d', 'c', 'PENDING'), commit('c', 'b', 'FAILURE'), commit('e', null, 'SUCCESS'), commit('b', 'a', 'FAILURE'), commit('a', null, 'SUCCESS')];
  assert.deepEqual(await main(history, { d: [run('linux', null)], c: [run('linux', 'FAILURE', at(40)), run('lint', 'SUCCESS', at(39))],
    b: [run('linux', 'FAILURE', at(21)), { context: 'deploy', state: 'ERROR', createdAt: at(20) }] }),
  { branch: 'main', state: 'red', running: true, failed: ['linux'], since: at(20), least: false });
  // Red at once: the run is still going and one of its checks failed.
  assert.deepEqual(await main([commit('d', 'a', 'PENDING'), commit('a', null, 'SUCCESS')], { d: [run('linux', null), run('lint', 'FAILURE', at(10))] }),
    { branch: 'main', state: 'red', running: true, failed: ['lint'], since: at(10), least: false });
  // A run a newer push cancelled is no failure, and a newer run going hides no pass.
  assert.deepEqual(await main([commit('d', 'c', 'PENDING'), commit('c', 'a', 'FAILURE'), commit('a', null, 'SUCCESS')], { c: [run('linux', 'CANCELLED', at(10))] }),
    { branch: 'main', state: 'green', running: true, failed: [], since: null, least: false });
  // No pass in reach: it has been red at least that long. The names unread: still red.
  assert.deepEqual(await main([commit('c', 'b', 'FAILURE')], { c: [run('linux', 'FAILURE', at(10))] }),
    { branch: 'main', state: 'red', running: false, failed: ['linux'], since: at(10), least: true });
  assert.deepEqual(await main([commit('c', 'a', 'FAILURE'), commit('a', null, 'SUCCESS')]),
    { branch: 'main', state: 'red', running: false, failed: [], since: null, least: false });
  // More checks than were read and none of those failed: the commit's own result, not a pass.
  assert.equal((await main([commit('c', 'a', 'FAILURE'), commit('a', null, 'SUCCESS')], { c: [run('linux', 'SUCCESS', at(10))] }, true)).state, 'red');
  // Nothing checks this branch, or there is no branch yet.
  assert.equal((await main([commit('c', null, null)])).state, null);
  assert.equal(await main([]), null);
});

test('the GitHub page\'s rows: one repository once, Needs me, ready first then oldest, filters and main\'s words', () => {
  const pr = (number, over = {}) => ({ number, title: 'PR ' + number, draft: false, branch: 'b' + number, author: 'me', bot: false, checks: 'SUCCESS', mergeable: 'MERGEABLE',
    labels: [], assignees: [], opened: `2026-12-0${number}T00:00:00Z`, updated: `2026-12-1${9 - number}T00:00:00Z`, ...over });
  const repos = reposOf([{ id: 'p1', github: { repo: 'example/shop' } }, { id: 'p2' }, { id: 'p3', github: { repo: 'Example/Shop' }, needsLabel: 'for me' },
    { id: 'p4', github: { repo: 'example/tools' }, needsLabel: 'urgent' }]);
  assert.deepEqual(repos, [{ repo: 'example/shop', id: 'p1', projects: ['p1', 'p3'], labels: ['critical path', 'for me'] },
    { repo: 'example/tools', id: 'p4', projects: ['p4'], labels: ['urgent'] }]);
  const reads = { 'example/shop': { data: { me: 'me', pulls: [
    pr(1), pr(2, { author: 'renovate', bot: true }), pr(3, { author: 'renovate', bot: true, checks: 'FAILURE' }), pr(4, { author: 'ann', checks: 'PENDING' }),
    pr(5, { labels: [{ name: 'Critical Path' }], draft: true }), pr(6, { labels: [{ name: 'for me' }], mergeable: 'CONFLICTING' }), pr(7, { checks: 'ERROR', assignees: ['bo'] })] } },
  'example/tools': { error: 'gh-error' } }; // one that never answered leaves the other's rows
  const rows = rowsOf(repos, reads, 'pulls'), n = (list) => list.map((x) => x.number);
  assert.deepEqual(n(rows.filter((x) => x.needs)), [3, 4, 5, 6, 7]); // not the owner's own passing PR, nor a passing bot's
  assert.deepEqual(n(sorted(rows.filter((x) => x.needs), 'ready')), [5, 3, 4, 6, 7]);
  assert.deepEqual([n(sorted(rows, 'age')), n(sorted(rows, 'updated'))], [[1, 2, 3, 4, 5, 6, 7], [1, 2, 3, 4, 5, 6, 7]]);
  assert.deepEqual(n(pick(rows, { q: 'critical' })), [5]);
  assert.deepEqual(n(pick(rows, { q: 'pr #7' })), [7]);
  assert.deepEqual([n(pick(rows, { draft: 'draft' })), n(pick(rows, { checks: 'failing' })), n(pick(rows, { author: 'ann' })), n(pick(rows, { assignee: 'bo' }))], [[5], [3, 7], [4], [7]]);
  assert.deepEqual(n(pick(rows, { assignee: NOBODY, checks: 'passed', label: 'for me' })), [6]);
  const now = Date.parse('2026-12-01T10:30:00Z'), red = { branch: 'main', state: 'red', running: true, failed: ['linux (0)', 'lint', 'tests'], since: '2026-12-01T10:05:00Z', least: false };
  assert.deepEqual(mainWords(red, now), { text: 'main red 25 min: linux (0), lint and 1 more, running', tone: 'red' });
  assert.equal(mainWords({ ...red, running: false, failed: [], least: true }, now).text, 'main red at least 25 min');
  assert.equal(mainWords({ ...red, state: 'green' }, now).text, 'main green, running');
  assert.equal(mainWords({ ...red, state: null }, now).text, 'main running');
  assert.deepEqual([span(30_000), span(59 * 60_000), span(OLD_MS), span(50 * 3_600_000)], ['under 1 min', '59 min', '3 h', '2 d']);
  assert.deepEqual(chatOf({ id: 'b', title: 'Then' }, [{ id: 'a', title: 'Old', state: 'running' }, { id: 'b', title: 'New', state: 'idle', asks: 1 }]), { id: 'b', title: 'New', state: 'waiting on you' });
  assert.deepEqual([chatOf({ id: 'z', title: 'Far' }, []).state, chatOf({ id: 'z', title: 'Far', archived: true }, []).state, chatOf(null, [])], ['', 'archived', null]);
});

test('the GitHub page\'s stalled PRs: quiet for as long as a chat may sit idle, no check running, and its chat at rest or none', () => {
  const now = Date.parse('2026-12-01T12:00:00Z'), chats = ['running', 'stopped', 'idle', 'needs-review'].map((state) => ({ id: state, title: state, state })).concat({ id: 'asks', title: 'asks', state: 'stopped', asks: 1 }, { id: 'task', title: 'task', state: 'idle', running: true });
  const row = (over, more = {}) => rowsOf([{ repo: 'example/shop', projects: [], labels: [] }], { 'example/shop': { data: { me: 'me', stopAfter: 61, ...more,
    pulls: [{ number: 1, author: 'me', bot: false, checks: 'SUCCESS', labels: [], quietAt: '2026-12-01T10:00:00Z', chat: { id: 'stopped' }, ...over }] } } }, 'pulls', chats, now)[0];
  assert.equal(row({}).stalled, 'Nothing for 2 h: its chat is stopped, checks passed');
  assert.equal(row({ chat: { id: 'idle' }, checks: null }).stalled, 'Nothing for 2 h: its chat is idle, no checks');
  assert.equal(row({ chat: { id: 'gone', archived: true } }).stalled, 'Nothing for 2 h: its chat is archived, checks passed');
  assert.equal(row({ chat: null, author: 'renovate', bot: true }).stalled, 'Nothing for 2 h: no chat found, checks passed');
  // Working, its background task running, touched since, a check running, a chat on another machine, or a P9 too old to say: not stalled.
  for (const over of [{ chat: { id: 'running' } }, { chat: { id: 'task' } }, { quietAt: '2026-12-01T11:00:00Z' }, { checks: 'PENDING' }, { chat: { id: 'elsewhere' } }, { quietAt: undefined }]) assert.equal(row(over).stalled, null, JSON.stringify(over));
  assert.equal(row({}, { stopAfter: undefined }).stalled, null);
  assert.equal(row({ quietAt: '2026-12-01T10:58:00Z' }, { stopAfter: 120 }).stalled, null);
  // Its chat waits on the user: Needs me, not stalled. So is anything else that needs them.
  for (const over of [{ chat: { id: 'asks' } }, { chat: { id: 'needs-review' } }, { checks: 'FAILURE' }, { author: 'ann' }]) assert.deepEqual([row(over).needs, row(over).stalled], [true, null], JSON.stringify(over));
});

test('the GitHub page: a front chat\'s row on a pull request waits on the user for its own Ask, not for one of its workers\'', async (t) => {
  const { createLiveStore } = await import('../apps/web/src/next/live-store.mjs');
  const { createSeededFakeStore } = await import('../apps/web/src/next/demo-store.mjs');
  const { swapBridge, ev, until, T0 } = await import('./next-live-shared.mjs');
  const F = 'front-1', W = 'worker-1', chat = (id, more) => ({ id, provider: 'codex', title: id, folder: '/w', created: T0, used: T0, state: 'idle', ...more });
  const b = swapBridge({ list: [chat(F, { front: true }), chat(W, { parent: F })] });
  const store = createLiveStore(createSeededFakeStore(), b.bridge, 5000).start();
  t.after(() => { store.stop(); b.push(); });
  await until(store, (s) => s.chats.some((c) => c.id === W));
  const ask = (n, id) => ev(n, id, 'ask', { id: `ask-${n}`, chat: id, question: 'Yes?', options: [], at: new Date(T0).toISOString(), state: 'open' });
  const front = (s) => s.chats.find((c) => c.id === F);
  b.push(ask(50, W));
  let s = await until(store, (s) => front(s).asks === 1);
  assert.equal(chatOf({ id: F }, s.chats).state, 'idle', 'its worker\'s Ask');
  assert.equal(chatOf({ id: W }, s.chats).state, 'waiting on you');
  b.push(ask(51, F));
  s = await until(store, (s) => front(s).asks === 2);
  assert.equal(chatOf({ id: F }, s.chats).state, 'waiting on you', 'its own Ask');
});

const changelogEntries = 700;
const releaseNotes = [
  'Bumps **sample-package** from 1.2.0 to 1.3.0.',
  '',
  '<details><summary>Release notes</summary>',
  '<blockquote><p>Includes fixes for <code>parse()</code>.<br />See the changes below.</p>',
  '<ul><li><a href="https://github.com/example/sample/releases/tag/v1.3.0"><code>v1.3.0</code></a> improves parsing.</li></ul></blockquote>',
  '',
  '- **Markdown inside** the release notes',
  '- [x] Update the lockfile',
  '- [ ] Publish the release',
  '',
  'Save the output to <Your Folder Name> before publishing.',
  '',
  'Supports 10<sup>6</sup> rows and H<sub>2</sub>O. <strike>Old limit</strike> updated.',
  '',
  'See the [upgrade checklist](../docs/upgrade.md).',
  '',
  '<p>See the <a href="../docs/&lt;overview&gt;.md">archived checklist</a>.</p>',
  '',
  '```py',
  'def retries():',
  '    return 3',
  '```',
  '',
  '</details>',
  '',
  '<!-- private release marker -->',
  '',
  'See the [upgrade guide](https://example.com/guide) for details.',
  '',
  '<details><summary>Full changelog</summary>',
  '<ul>' + '<li><a href="https://example.com/notes"><code>Update</code></a> with compatibility notes.</li>'.repeat(changelogEntries) + '</ul>',
  '</details>',
].join('\n');
const genericSample = [
  '<details>',
  '<summary>API types</summary>',
  'Returns Vec<Option<u8>> from parse.',
  '',
  'Next paragraph.',
  '',
  '</details>',
  '',
  '<table><tbody><tr><td>Promise<Array<string>> of names</td></tr>',
  '<tr><td>Keep <p\u00a0name> and the rest of this cell.</td></tr></tbody></table>',
  '',
  '<details open><summary>Compatibility</summary><p>Works on existing installations.</p></details>',
].join('\n');
const markupSample = [
  '<script>window.o800Executed = true</script><style>body { display: none }</style>',
  '<iframe src="https://outside.example/frame"></iframe><form><input autofocus></form>',
  '<svg><foreignObject><p onclick="window.o800Executed = true">foreign</p></foreignObject></svg><math><mi>x</mi></math>',
  '<unknown-widget data-copycode>unknown</unknown-widget> with its text.',
  '<div><kbd>Enter</kbd> and Array<string> after the placeholder.</div>',
  '<b><p is="sample-element">Plain paragraph</p></b>',
  '<p id="forged" class="fixed" style="position: fixed" onclick="window.o800Executed = true" data-slot="button" data-github-reference="21">Safe text',
  '<img src="https://outside.example/photo" onerror="window.o800Executed = true" alt="Image label">',
  '<a href="JaVaScRiPt&#58;void(0)">bad mixed case</a>',
  '<a href="java&#x09;script: void(0)">bad whitespace</a>',
  '<a href=" data:text/plain,unsafe">bad data link</a>',
  '<a href="data&#58;text/plain,unsafe">bad entity link</a>',
  '<a href="https&#58;//example.com/safe" target="_self" ping="https://outside.example/ping">Safe link</a>',
  '<strong>Unclosed formatting',
  '',
  '<div>First block.</div><div>Second block.</div><dl><dt>Term.</dt><dd>Definition.</dd></dl>',
  '<ins>Inserted.</ins> Save to <FolderName>.',
  '<picture><source srcset="https://outside.example/photo"><img alt="Picture label"></picture>',
  '',
  'Set the <title>, <script>, <button>, <select>, <textarea>, <label>, <svg> and <input> before publishing.',
  '',
  'First placeholder paragraph.',
  '',
  'Second placeholder paragraph.',
].join('\n');

test('the GitHub page: Needs me first over every linked repository, main\'s line, filters, the PR view and the row\'s chat, on a desktop and a phone', { timeout: 120000 }, async (t) => {
  const { openDist, LIST, HISTORY } = await import('./next-live-shared.mjs');
  const { server, browser } = await openDist(t);
  const P1 = randomUUID(), P2 = randomUUID(), P4 = randomUUID();
  const ago = (h) => new Date(Date.now() - h * 3_600_000 - 5000).toISOString();
  const chat = LIST.find((c) => !c.archived && !c.parent), second = LIST.find((c) => !c.archived && !c.parent && c !== chat),
    list = LIST.map((c) => (c.id === chat.id ? { ...c, project: P1 } : c === second ? { ...c, project: P4 } : c));
  const pr = (number, title, over = {}) => ({ number, title, draft: false, branch: 'b' + number, author: 'ann', bot: false, checks: 'SUCCESS', mergeable: 'MERGEABLE', labels: [], assignees: [],
    additions: number * 7, deletions: number, chat: null, quietAt: ago(0.2), opened: ago(1), updated: ago(0.2), ...over });
  const shop = { repo: 'example/shop', me: 'ann', stopAfter: 61, totals: { pulls: 5, issues: 2 },
    main: { branch: 'main', state: 'red', running: true, failed: ['linux (0)'], since: ago(0.5), least: false },
    pulls: [pr(21, 'Card prices keep their cents when a sale ends and the old price comes back', { chat: { id: chat.id, title: chat.title, archived: false }, labels: [{ name: 'critical path', color: 'b60205' }], draft: true, opened: ago(5) }),
      pr(20, 'Checkout totals', { checks: 'FAILURE', author: 'bo', mergeable: 'CONFLICTING', assignees: ['ann'], labels: [{ name: 'checkout', color: '0e8a16' }] }),
      pr(19, 'Own work that passes', { quietAt: ago(3), chat: { id: second.id, title: second.title, archived: false } }), pr(18, 'Update dependency hono to v5', { author: 'renovate', bot: true, opened: ago(200), quietAt: ago(50) }), pr(17, 'Search is faster', { author: 'bo', checks: 'PENDING', opened: ago(2) })],
    issues: [{ number: 7, title: 'Broken total', author: 'bo', bot: false, labels: [], assignees: [], comments: 3, opened: ago(30), updated: ago(3) },
      { number: 2, title: 'Second total', author: 'ann', bot: false, labels: [{ name: 'bug', color: null }], assignees: ['ann'], comments: 0, opened: ago(90), updated: ago(9) }] };
  const tools = { repo: 'example/tools', me: 'ann', totals: { pulls: 140, issues: 0 }, main: { branch: 'trunk', state: 'green', running: false, failed: [], since: null, least: false },
    pulls: [pr(4, 'A tool for labels', { labels: [{ name: 'for ann', color: '5319e7' }], opened: ago(26) })], issues: [] };
  const wide = { [P1]: { status: 200, body: shop }, [P2]: { status: 200, body: tools } };
  const view = { repo: 'example/shop', number: 21, kind: 'pull', url: 'https://github.com/example/shop/pull/21', title: 'Card prices', state: 'OPEN', body: [releaseNotes, genericSample, markupSample].join('\n\n'), checks: [{ name: 'Build', state: 'SUCCESS' }], comments: [{ id: 1, author: 'sample', body: '<details><summary>Comment markup</summary>Comment text.</details>' }] };
  const projects = [{ id: P1, name: 'Card shop', github: { repo: 'example/shop', folder: 'shop' } }, { id: P2, name: 'Tools', github: { repo: 'example/tools', folder: 'tools' }, needsLabel: 'for ann' }, { id: 'p3', name: 'Garden' },
    { id: P4, name: 'More tools', github: { repo: 'example/tools', folder: 'more' } }];
  for (const phone of [false, true]) {
    const say = phone ? 'phone' : 'desktop';
    const page = await browser.newPage({ viewport: { width: phone ? 390 : 1440, height: phone ? 844 : 900 }, hasTouch: phone });
    const errors = []; page.on('pageerror', (e) => errors.push(e.message));
    const outside = []; page.on('request', (r) => { if (r.url().startsWith('https://outside.example/')) outside.push(r.url()); });
    const given = { list, HISTORY, projects, wide, view };
    if (phone) {
      await page.addInitScript(() => { try { sessionStorage.setItem('p9-csrf', 'token'); } catch {} });
      await page.route('**/next/', async (route) => {
        const response = await route.fetch();
        await route.fulfill({ response, body: (await response.text()).replace('</head>', '<meta name="p9-remote"></head>') });
      });
      await page.addInitScript(({ list, HISTORY, projects, wide, view }) => {
        window.reads = []; window.fresh = 0; window.wide = wide;
        const real = window.fetch.bind(window);
        window.fetch = (url, init) => {
          const { pathname, searchParams } = new URL(url, location.href), at = /^\/chat\/([^/]+)\/github(\/\d+)?$/.exec(pathname);
          if (pathname.startsWith('/_astro/')) return real(url, init);
          if (/^\/chat\/[^/]+\/github\/\d+\//.test(pathname)) return Promise.resolve(Response.json({}, { status: 404 })); // a P9 without the view's other reads
          if (at && searchParams.get('kept') === '1') return Promise.resolve(Response.json({ error: 'not-kept' }, { status: 404 }));
          if (at) window.reads.push([at[1], at[2] ? searchParams.get('diff') ? 'diff' : 'view' : searchParams.get('wide') === '1' ? 'wide' : 'list']);
          if (at && window.hang === at[1]) return new Promise(() => {});
          if (at && searchParams.get('fresh') === '1') window.fresh++;
          if (at) { const a = at[2] ? { status: 200, body: view } : window.wide[at[1]]; return Promise.resolve(Response.json(a.body, { status: a.status })); }
          if (pathname === '/chat') return Promise.resolve(Response.json({ conversations: list, lists: {} }));
          if (pathname === '/projects') return Promise.resolve(Response.json({ projects }));
          if (pathname === '/chat/events') {
            const only = searchParams.get('only')?.split(',') ?? [];
            return only.length ? Promise.resolve(Response.json({ events: HISTORY.filter((e) => only.includes(e.conversation)), cursor: 8 })) : new Promise(() => {});
          }
          return Promise.resolve(Response.json({}));
        };
      }, given);
    } else await page.addInitScript(({ list, HISTORY, projects, wide, view }) => {
      window.reads = []; window.fresh = 0; window.wide = wide;
      window.p9 = { chat: async (action, body) => {
        if (action === 'list') return { status: 200, body: { conversations: list, lists: {} } };
        if (action === 'projects') return { status: 200, body: { projects } };
        if (action === 'events' && body.only) return { status: 200, body: { events: HISTORY.filter((e) => body.only.includes(e.conversation)), cursor: 8 } };
        if (action === 'githubPulls') { window.reads.push([body.id, body.wide ? 'wide' : 'list']); if (body.fresh) window.fresh++; return window.hang === body.id ? new Promise(() => {}) : window.wide[body.id]; }
        if (action === 'githubReference' && body.kept) return { status: 404, body: { error: 'not-kept' } };
        if (action === 'githubReference') { window.reads.push([body.id, body.diff ? 'diff' : 'view']); return { status: 200, body: { ...view, body: window.description ?? view.body, ...(window.owner ? { head: 'a'.repeat(40) } : {}) } }; }
        if (action === 'githubReview' && window.owner) return { status: 200, body: { repo: view.repo, number: 21, account: 'ann', author: 'ann', mine: true, state: 'OPEN', draft: false, head: 'a'.repeat(40), chat: { id: body.id, title: 'Its chat', archived: false }, how: 'branch', choices: [], reviewed: null, merge: 'me', auto: { on: false, stale: false, offered: false, why: null, ended: false } } };
        if (action === 'githubManage' && window.owner) return { status: 200, body: { repo: view.repo, number: 21, account: 'ann', state: 'OPEN', draft: false, head: 'a'.repeat(40), author: 'ann', base: 'main', behind: 0, conflicts: false,
          labels: [], assignees: [], reviewers: [], teams: [], choices: { labels: [], people: [] }, can: { triage: true, edit: true, close: true, reopen: true, branch: true }, chat: { id: body.id, title: 'Its chat', archived: false }, text: 'Carry on.' } };
        return new Promise(() => {});
      } };
    }, given);
    await page.addInitScript(() => {
      // Older template serializers left angle brackets in attribute values as written.
      const html = Object.getOwnPropertyDescriptor(Element.prototype, 'innerHTML');
      Object.defineProperty(HTMLTemplateElement.prototype, 'innerHTML', {
        ...html,
        get() {
          return html.get.call(this).replace(/ title="[^"]*"/g, value => value.replaceAll('&lt;', '<').replaceAll('&gt;', '>'));
        },
      });
      Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (text) => { window.copiedCode = text; } } });
    });
    const colours = Promise.withResolvers();
    if (!phone) await page.route('**/_astro/*.js', async (route) => {
      const response = await route.fetch();
      if ((await response.text()).includes('FormatString')) await colours.promise;
      await route.fulfill({ response });
    });
    await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
    const shot = async (name) => { await page.evaluate(() => Promise.allSettled(document.getAnimations().filter(a => a instanceof CSSTransition).map(a => a.finished))); if (!process.env.GITHUB_ACTIONS) console.log(`P9_SHOT ${name}-${say} ` + (await page.screenshot()).toString('base64')); };
    await page.locator('textarea[aria-label="Message composer"]').first().waitFor({ timeout: 15000 });
    const go = async () => {
      if (phone) await page.getByRole('button', { name: 'Open threads sidebar' }).click();
      await page.locator('[data-slot="sidebar-footer"]').getByRole('button', { name: 'GitHub', exact: true }).click();
    };
    await go();
    const hub = page.locator('[data-page="github"]'), rows = hub.locator('[data-row]'), ids = () => rows.evaluateAll((r) => r.map((x) => x.dataset.row));
    await rows.first().waitFor();
    // Ready first (a passing draft with the project's label), then the oldest; each project's own label counts.
    assert.deepEqual(await ids(), ['example/tools#4', 'example/shop#21', 'example/shop#17', 'example/shop#20'], say);
    assert.match(await hub.locator('[data-repo="example/shop"]').innerText(), /5 PRs, 2 issues\s+main red 30 min: linux \(0\), running/);
    assert.match(await hub.locator('[data-repo="example/tools"]').innerText(), /140 PRs, 0 issues\s+trunk green/);
    await hub.getByText('Only the 1 last changed of 140 in example/tools are listed.').waitFor();
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'nothing hangs past the edge: ' + say);
    await shot('github-page-needs-me');
    await page.evaluate(() => document.documentElement.classList.remove('dark'));
    await page.waitForTimeout(500); // the colours fade
    const clear = 'rgba(0, 0, 0, 0)', dot = (repo) => hub.locator(`[data-repo="${repo}"] [class*="bg-(--status-"]`).evaluate((el) => getComputedStyle(el).backgroundColor);
    const dots = [await dot('example/shop'), await dot('example/tools')];
    assert.ok(!dots.includes(clear) && dots[0] !== dots[1], 'red and green are told apart in light too: ' + dots);
    await shot('github-page-needs-me-light');
    await page.evaluate(() => document.documentElement.classList.add('dark'));
    await page.waitForTimeout(500);
    // P9 hears of a change on GitHub: the page reads what P9 keeps again, without asking for a fresh read of GitHub.
    const changed = (title) => page.evaluate(([id, title]) => {
      const { body } = window.wide[id];
      window.wide[id] = { status: 200, body: { ...body, age: 120_000, pulls: body.pulls.map((p) => p.number === 4 ? { ...p, title } : p) } };
      dispatchEvent(new Event('p9-github-seen'));
    }, [P2, title]);
    await changed('A tool for every label');
    await hub.getByRole('button', { name: /^A tool for every label/ }).waitFor();
    await hub.getByText('Read 2 min ago').waitFor();
    assert.equal(await page.evaluate(() => window.fresh), 0, say);
    // The first project's machine has only what it kept: the other one's answer shows, unless that is no better.
    const answers = (a, b) => page.evaluate(([a, b]) => { Object.assign(window.wide, a, b); dispatchEvent(new Event('p9-github-seen')); }, [{ [P2]: a }, { [P4]: b }]);
    const named = (title, over) => ({ status: 200, body: { ...tools, pulls: [pr(4, title, { labels: tools.pulls[0].labels })], ...over } }), signedOut = { problem: 'gh-signed-out' };
    await answers(named('Kept here', signedOut), named('Read there'));
    await hub.getByRole('button', { name: /^Read there/ }).waitFor();
    await answers(named('Kept here', signedOut), named('Kept there', signedOut));
    await hub.getByRole('button', { name: /^Kept here/ }).waitFor();
    await page.evaluate((id) => { window.hang = id; }, P4);
    await answers(named('Kept meanwhile', signedOut), named('Never sent'));
    await hub.getByRole('button', { name: /^Kept meanwhile/ }).waitFor();
    await page.evaluate(() => { window.hang = null; });
    await answers(wide[P2], undefined);
    await page.evaluate(() => { window.reads = []; });
    await hub.getByRole('button', { name: /^A tool for labels/ }).waitFor();
    // Its first project has no chat: the view is read by the chat of the other project that links the repository.
    await hub.getByRole('button', { name: /^A tool for labels/ }).click();
    await page.getByRole('dialog').waitFor();
    await page.keyboard.press('Escape');
    await page.getByRole('dialog').waitFor({ state: 'hidden' });
    assert.deepEqual(await page.evaluate(() => window.reads.filter((r) => r[1] === 'view')), [[second.id, 'view']], say);
    // Stalled: nobody is on it, and why.
    await hub.getByRole('button', { name: /^Stalled 2$/ }).click();
    assert.deepEqual(await ids(), ['example/shop#18', 'example/shop#19'], say);
    await hub.locator('[data-row="example/shop#18"]').getByText('Nothing for 2 d: no chat found, checks passed').waitFor();
    await hub.locator('[data-row="example/shop#18"]').getByRole('button', { name: 'Start a chat…' }).waitFor();
    await hub.locator('[data-row="example/shop#19"]').getByText('Nothing for 3 h: its chat is stopped, checks passed').waitFor();
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'nothing hangs past the edge: ' + say);
    assert.equal(await hub.getByRole('button', { name: /^Stalled 2$/ }).getAttribute('aria-pressed'), 'true');
    assert.equal(await hub.getByRole('button', { name: /^Needs me/ }).getAttribute('aria-pressed'), 'false');
    await shot('github-page-stalled');
    await page.evaluate(() => document.documentElement.classList.remove('dark'));
    await page.waitForTimeout(500);
    await shot('github-page-stalled-light');
    await page.evaluate(() => document.documentElement.classList.add('dark'));
    // Continue opens the PR view with its words ready.
    if (!phone) {
      await page.evaluate(() => { window.owner = true; });
      await hub.locator('[data-row="example/shop#19"]').getByRole('button', { name: 'Continue…' }).click();
      assert.equal(await page.getByRole('dialog').getByLabel('Message to its chat').inputValue(), 'Carry on.');
      await page.keyboard.press('Escape');
      await page.getByRole('dialog').waitFor({ state: 'hidden' });
      await page.evaluate(() => { window.owner = false; });
    }
    await page.evaluate(() => { window.reads = window.reads.filter((r) => r[1] !== 'view'); window.reads.push(['x', 'view']); });
    // One repository, All, search and a filter.
    await hub.locator('[data-repo="example/shop"] button').click();
    await hub.getByRole('button', { name: 'All', exact: true }).click();
    assert.deepEqual(await ids(), ['example/shop#18', 'example/shop#21', 'example/shop#19', 'example/shop#17', 'example/shop#20'], say);
    await hub.getByRole('searchbox', { name: 'Search' }).fill('total');
    assert.deepEqual(await ids(), ['example/shop#20'], say);
    await hub.getByRole('searchbox', { name: 'Search' }).fill('');
    await hub.getByRole('button', { name: 'Filter' }).click();
    await page.waitForTimeout(300); // the popover's fade
    await shot('github-page-filter');
    await page.getByRole('button', { name: /^Author/ }).click();
    await page.getByRole('menuitemradio', { name: 'bo' }).click();
    await page.keyboard.press('Escape');
    assert.deepEqual(await ids(), ['example/shop#17', 'example/shop#20'], say);
    await hub.getByRole('button', { name: 'Filter (1)' }).click();
    await page.getByRole('button', { name: 'Clear', exact: true }).click();
    await page.keyboard.press('Escape');
    // A row opens the PR view, read through its chat; closing it leaves the page.
    await hub.getByRole('button', { name: /^Card prices/ }).click();
    const dialog = page.getByRole('dialog', { name: '#21 Card prices' });
    await dialog.waitFor();
    const overview = dialog.locator('[data-pr-text="overview"]');
    const details = overview.locator('details').first();
    const comments = dialog.locator('[data-pr-text="comments"]');
    await details.locator('summary').waitFor();
    if (!phone) assert.equal(await details.locator('pre code span[class]').count(), 0, 'code starts without colours');
    assert.equal(await details.getAttribute('open'), null);
    await shot('github-html-closed');
    await details.locator('summary').click();
    colours.resolve();
    await details.locator('pre code span[class]').first().waitFor();
    assert.notEqual(await details.getAttribute('open'), null, 'the opened section survives syntax colours');
    await details.getByText('Markdown inside').waitFor();
    assert.equal(await details.locator('blockquote ul li a code').textContent(), 'v1.3.0');
    assert.equal(await overview.locator('details').nth(1).locator('li a code').count(), changelogEntries);
    assert.equal(await overview.getByRole('link', { name: 'upgrade guide' }).getAttribute('href'), 'https://example.com/guide');
    assert.doesNotMatch(await overview.innerHTML(), /private release marker/);
    assert.match(await details.locator('ul').last().textContent(), /☑\s*Update the lockfile[\s\S]*☐\s*Publish the release/);
    assert.match(await details.textContent(), /<Your Folder Name> before publishing/);
    assert.equal(await details.locator('folder, input').count(), 0);
    const api = overview.locator('details').filter({ has: page.getByText('API types', { exact: true }) });
    await api.locator('summary').click();
    assert.deepEqual([(await api.innerText()).replace(/\s+/g, ' '), ...(await overview.locator('td').allTextContents())], [
      'API types Returns Vec<Option<u8>> from parse. Next paragraph.',
      'Promise<Array<string>> of names',
      'Keep <p\u00a0name> and the rest of this cell.',
    ]);
    await api.locator('summary').click();
    assert.deepEqual(await details.locator('sup, sub, strike').allTextContents(), ['6', '2', 'Old limit']);
    const refused = details.locator('span').filter({ hasText: /^(upgrade|archived) checklist$/ });
    assert.deepEqual(await refused.evaluateAll(labels => labels.map(label => [label.textContent, label.getAttributeNames()])), [
      ['upgrade checklist', []], ['archived checklist', []],
    ]);
    assert.equal(await details.getByRole('link', { name: /^(upgrade|archived) checklist$/ }).count(), 0);
    assert.equal(await details.locator('b[style], [title*="overview"]').count(), 0);
    const compatibility = overview.locator('details[open]').filter({ has: page.getByText('Compatibility', { exact: true }) });
    assert.match(await compatibility.innerText(), /Works on existing installations/);
    await details.getByRole('button', { name: 'Copy', exact: true }).click();
    await details.getByRole('button', { name: 'Copied', exact: true }).waitFor();
    assert.equal((await page.evaluate(() => window.copiedCode)).trim(), 'def retries():\n    return 3');
    await details.getByRole('button', { name: 'Copy', exact: true }).waitFor();
    await shot('github-html-open');
    await page.evaluate(() => document.documentElement.classList.remove('dark'));
    await shot('github-html-open-light');
    await page.evaluate(() => document.documentElement.classList.add('dark'));
    if (!phone) {
      await page.evaluate(() => { window.p9.openLink = () => {}; });
      await overview.getByRole('link', { name: 'upgrade guide' }).click();
      const ask = page.getByRole('dialog', { name: 'Open this link in your browser?' });
      await ask.getByText('The link came from GitHub. Check the address before you open it.').waitFor();
      await ask.getByRole('button', { name: 'Cancel' }).click();
    }
    await details.locator('summary').click();
    assert.equal(await details.getAttribute('open'), null);

    const rendered = overview.locator('[data-md]');
    const prose = await rendered.textContent();
    for (const text of ['Image label', 'Picture label', '<unknown-widget data-copycode>unknown</unknown-widget> with its text.',
      'Enter and Array<string> after the placeholder', 'Plain paragraph', 'Inserted. Save to <FolderName>.',
      '<title>, <script>, <button>, <select>, <textarea>, <label>, <svg> and <input> before publishing.',
      'First placeholder paragraph.', 'Second placeholder paragraph.']) assert.ok(prose.includes(text), text);
    assert.match(await rendered.innerText(), /First block\.\n+Second block\.\n+Term\.\n+Definition\./);
    assert.doesNotMatch(prose, /<ins>|<source/);
    assert.equal(await rendered.locator('script, style, iframe, form, input, svg, math, source, img, unknown-widget, [is], #forged, [style], [onclick], [onerror], [data-github-reference="21"]').count(), 0);
    assert.deepEqual(await rendered.getByRole('link', { name: 'Safe link' }).evaluate(a => [a.href, a.target, a.rel]), ['https://example.com/safe', '_blank', 'noopener noreferrer']);
    assert.equal(await rendered.locator('a[href]').filter({ hasText: /^bad / }).count(), 0);
    assert.equal(await page.evaluate(() => window.o800Executed), undefined);
    assert.deepEqual(outside, []);

    await dialog.getByRole('tab', { name: /^Comments/ }).click();
    const comment = comments.first().locator('[data-md]');
    assert.match(await comment.textContent(), /<details><summary>Comment markup<\/summary>Comment text\.<\/details>/);
    assert.equal(await comment.locator('details').count(), 0);
    assert.equal(await dialog.getByRole('button', { name: 'Explain' }).count(), 0, 'no chat is showing to send it to: ' + say);
    assert.deepEqual(await page.evaluate(() => window.reads.filter((r) => r[1] === 'view')), [['x', 'view'], [chat.id, 'view']], say);
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'hidden' });
    if (!phone) {
      for (const end of ['</z>', '</i>', '</h1>']) {
        const prefix = '<details><summary>Deep sample</summary>' + '<q>'.repeat(10_000);
        const description = (prefix + end.repeat(10_000)).slice(0, 65_536);
        await page.evaluate(text => { window.description = text; }, description);
        await hub.getByRole('button', { name: /^Card prices/ }).click();
        await overview.getByText(/^<details><summary>Deep sample/).waitFor();
        assert.equal(await overview.locator('details').count(), 0);
        await page.keyboard.press('Escape');
        await dialog.waitFor({ state: 'hidden' });
      }
      await page.evaluate(() => { window.description = undefined; });
    }
    // A failed Refresh keeps the rows and says why.
    await page.evaluate((id) => { window.wide[id] = { status: 502, body: { error: 'gh-signed-out' } }; }, P1);
    await hub.getByRole('button', { name: 'Refresh' }).click();
    await hub.getByText('Not read again. Sign in to GitHub on the machine running P9').waitFor();
    assert.equal(await page.evaluate(() => window.fresh), 2, 'Refresh asks GitHub itself, once a repository: ' + say);
    assert.equal((await ids()).length, 5, say);
    await hub.getByRole('button', { name: /^Issues/ }).click();
    assert.deepEqual(await ids(), ['example/shop#2', 'example/shop#7'], say);
    await page.waitForTimeout(300); // the button's fade
    await shot('github-page-issues');
    assert.deepEqual(await page.evaluate(() => [...new Set(window.reads.filter((r) => r[1] !== 'view').map(String))].filter((r) => r.endsWith('wide')).sort()), [P1 + ',wide', P2 + ',wide'].sort(), say);
    // The list last used is kept; the row's chat opens that chat and leaves the page.
    await hub.getByRole('button', { name: 'Done' }).click();
    await go();
    assert.equal(await hub.getByRole('button', { name: /^Issues/ }).getAttribute('aria-pressed'), 'true', say);
    await page.evaluate(([id, body]) => { window.wide[id] = { status: 200, body }; }, [P1, shop]);
    await hub.getByRole('button', { name: /^Pull requests/ }).click();
    await hub.getByRole('button', { name: 'Refresh' }).click();
    await hub.locator('[data-row="example/shop#21"]').getByRole('button', { name: chat.title }).click();
    await hub.waitFor({ state: 'detached' });
    // The PR view's own chat link does too, though the view is read through that same chat.
    if (!phone) {
      await go(); await page.evaluate(() => { window.owner = true; });
      await hub.getByRole('button', { name: /^Card prices/ }).click();
      await page.locator('[data-slot="pr-chat"]').getByRole('button', { name: 'Its chat' }).click();
      await hub.waitFor({ state: 'detached' });
    }
    assert.deepEqual(errors, [], say);
    await page.close();
  }
});
