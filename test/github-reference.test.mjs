import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createGit } from '../apps/server/git-actions.mjs';
import { cacheOf } from './github-cache-shared.mjs';
import { linkName } from './helpers.mjs';
import { putAway, refView } from './next-live-shared.mjs';

test('GitHub references read only the linked repository and expose PR checks, comments and diff', async (t) => {
  const bin = await mkdtemp(path.join(tmpdir(), 'p9-github-'));
  const before = process.env.PATH;
  process.env.PATH = bin + path.delimiter + before;
  t.after(async () => { process.env.PATH = before; await rm(bin, { recursive: true, force: true }); });
  const head = 'a'.repeat(40);
  const long = 'x'.repeat(15_000), findings = '\n```json\n{"findings": []}\n```';
  const responses = {
    'repos/example/shop/issues/12': { title: 'Issue title', state: 'open', body: 'Issue description', user: { login: 'author' } },
    'repos/example/shop/issues/13': { title: 'PR title', state: 'open', body: 'PR description', pull_request: {}, user: { login: 'author' },
      created_at: '2026-12-01T10:00:00Z', updated_at: '2026-12-02T11:30:00Z', closed_at: null },
    // The PR view's header and Commits tab (Part 2b).
    'repos/example/shop/pulls/13': { head: { ref: 'fix-cards' }, base: { ref: 'main' }, additions: 42, deletions: 7, changed_files: 3, merged_at: null },
    'repos/example/shop/pulls/13/commits?per_page=100': [
      { sha: 'b'.repeat(40), commit: { message: 'Keep the cents\n\nLonger text', author: { name: 'Ann', date: '2026-12-01T09:00:00Z' } }, author: { login: 'ann' } },
      { sha: 'c'.repeat(40), commit: { message: 'Name the 100', author: { name: 'Bo', date: 'not a date' } }, author: null },
    ],
    'repos/example/shop/issues/12/comments?per_page=30': [],
    'repos/example/shop/issues/13/comments?per_page=30': [{ id: 1, body: 'Looks good', user: { login: 'reviewer' }, author_association: 'MEMBER', created_at: '2026-12-02T08:00:00Z' },
      // Longer than a plain comment may be: a review comes whole, its findings block being at the end.
      { id: 3, body: long + findings, user: { login: 'reviewer' }, created_at: '2026-12-02T10:00:00Z' }, { id: 4, body: long, user: { login: 'reviewer' }, created_at: '2026-12-02T11:00:00Z' }],
    'repos/example/shop/pulls/13/comments?per_page=30&sort=created&direction=desc': [{ id: 2, path: 'app.js', body: 'Inline comment', user: { login: 'reviewer' }, author_association: 'OWNER, trust me', created_at: '2026-12-02T09:00:00Z' }],
    // 31 comments: the viewer reads the last page, so the newest one is shown.
    'repos/example/shop/issues/14': { title: 'Busy issue', state: 'open', body: '', comments: 31, user: { login: 'author' } },
    'repos/example/shop/issues/14/comments?per_page=30&page=1': Array.from({ length: 30 }, (_, i) => ({ id: 100 + i, body: 'old ' + i, user: { login: 'bot' } })),
    'repos/example/shop/issues/14/comments?per_page=30&page=2': [{ id: 200, body: 'newest', user: { login: 'bot' } }],
    graphql: { data: { repository: { squashMergeAllowed: true, pullRequest: {
      id: 'PR_13', state: 'OPEN', headRefOid: head, baseRefName: 'main', commits: { nodes: [{ commit: {
        statusCheckRollup: { state: 'SUCCESS', contexts: { nodes: [
          { name: 'Build', conclusion: 'SUCCESS', detailsUrl: 'https://github.com/example/shop/actions/runs/1', startedAt: '2026-12-01T10:00:00Z', completedAt: '2026-12-01T10:01:35Z' },
          { name: 'Lint', conclusion: null, status: 'IN_PROGRESS', detailsUrl: 'javascript:alert(1)', startedAt: '2026-12-01T10:00:00Z', completedAt: null },
        ] } },
      } }] },
    } } } },
  };
  const gh = `#!/usr/bin/env node
const [command, flag, host, ...args] = process.argv.slice(2);
if (command !== 'api' || flag !== '--hostname' || host !== 'github.com') process.exit(1);
const responses = ${JSON.stringify(responses)};
if (args.join(' ') === '-H Accept:application/vnd.github.diff repos/example/shop/pulls/13') {
  console.log('diff --git a/app.js b/app.js'); process.exit(0);
}
if (!Object.hasOwn(responses, args[0])) { console.error('HTTP 404'); process.exit(1); }
console.log(JSON.stringify(responses[args[0]]));`;
  await writeFile(path.join(bin, 'gh'), gh, { mode: 0o755 });
  const id = randomUUID();
  let github = { repo: 'example/shop', folder: 'checkout' };
  const git = createGit({ link: { row: (chat) => chat === id ? { id } : null, githubOf: () => github } });
  const issue = await git.reference(id, '12');
  assert.deepEqual([issue.status, issue.kind, issue.title, issue.url], [200, 'issue', 'Issue title', 'https://github.com/example/shop/issues/12']);
  const pr = await git.reference(id, '13');
  assert.deepEqual([pr.status, pr.kind, pr.state, pr.head], [200, 'pull', 'OPEN', head]);
  // Each check's log link (https only) and how long it ran; a running one has no time yet.
  assert.deepEqual(pr.checks, [{ name: 'Build', state: 'SUCCESS', url: 'https://github.com/example/shop/actions/runs/1', seconds: 95 },
    { name: 'Lint', state: 'IN_PROGRESS', url: null, seconds: null }]);
  assert.deepEqual([pr.author, pr.branch, pr.base, pr.opened, pr.updated, pr.mergedAt, pr.additions, pr.deletions, pr.files],
    ['author', 'fix-cards', 'main', '2026-12-01T10:00:00Z', '2026-12-02T11:30:00Z', null, 42, 7, 3]);
  assert.deepEqual(pr.commits, [{ sha: 'b'.repeat(40), title: 'Keep the cents', author: 'ann', at: '2026-12-01T09:00:00Z' },
    { sha: 'c'.repeat(40), title: 'Name the 100', author: 'Bo', at: null }]);
  assert.equal(pr.comments[0].at, '2026-12-02T08:00:00Z');
  assert.deepEqual(pr.comments.map((c) => c.association), ['MEMBER', null, null, null], 'GitHub\'s word for the author, or null when it is not one');
  assert.equal(issue.commits, undefined);
  // Both kinds in one list, by time.
  assert.deepEqual(pr.comments.map((c) => c.body), ['Looks good', 'Inline comment', long + findings, long.slice(0, 12_000)]);
  assert.match((await git.reference(id, '13', true)).diff, /^diff --git/);
  const busy = await git.reference(id, '14');
  assert.deepEqual([busy.status, busy.comments.length, busy.comments[0].body, busy.comments.at(-1)?.body, busy.commentsIncomplete], [200, 30, 'old 1', 'newest', true]);
  assert.equal((await git.reference(id, '12/../../user')).status, 400);
  assert.equal((await git.reference(id, '99')).status, 404);
  github = null;
  assert.equal((await git.reference(id, '13')).status, 409);
});

test('the PR list reads the linked repository\'s open PRs and issues from GitHub, whatever the folder has checked out', async (t) => {
  const bin = await mkdtemp(path.join(tmpdir(), 'p9-github-'));
  const before = process.env.PATH;
  process.env.PATH = bin + path.delimiter + before;
  t.after(async () => { process.env.PATH = before; await rm(bin, { recursive: true, force: true }); });
  const answer = { data: { r0: { pullRequests: { nodes: [
    { number: 21, title: 'Card prices', isDraft: false, headRefName: 'prices', author: { login: 'ann' }, updatedAt: '2026-12-02T10:00:00Z', statusCheckRollup: { state: 'FAILURE' } },
    { number: 20, title: 'Draft idea', isDraft: true, headRefName: 'idea', author: null, statusCheckRollup: null },
  ] }, issues: { nodes: [{ number: 7, title: 'Broken total' }, { number: 'x', title: 'not a number' }] } } } };
  // Answers only a query naming the linked repository by variables (never in the query text); anything else fails.
  const gh = `#!/usr/bin/env node
const [command, flag, host, ...args] = process.argv.slice(2);
if (command !== 'api' || flag !== '--hostname' || host !== 'github.com' || args[0] !== 'graphql') process.exit(1);
if (require('node:fs').existsSync(__dirname + '/signed-out')) { console.error('To get started with GitHub CLI, please run:  gh auth login'); process.exit(4); }
const q = args.find(a => a.startsWith('query=')) ?? '';
if (!args.includes('o0=example') || !args.includes('n0=shop') || /example|shop/.test(q) || !/pullRequests\\(states:OPEN/.test(q) || !/issues\\(states:OPEN/.test(q)) process.exit(1);
console.log(JSON.stringify(${JSON.stringify(answer)}));`;
  await writeFile(path.join(bin, 'gh'), gh, { mode: 0o755 });
  const id = randomUUID();
  let github = { repo: 'example/shop', folder: 'checkout' };
  const git = createGit({ cache: cacheOf(['example/shop']), link: { row: (chat) => chat === id ? { id } : null, githubOf: () => github } });
  const { age, ...list } = await git.pulls(id);
  assert.equal(list.status, 200, JSON.stringify(list));
  assert.deepEqual(list, { status: 200, repo: 'example/shop', pulls: [
    { number: 21, title: 'Card prices', draft: false, branch: 'prices', author: 'ann', checks: 'FAILURE' },
    { number: 20, title: 'Draft idea', draft: true, branch: 'idea', author: '', checks: null },
  ], issues: [{ number: 7, title: 'Broken total' }] });
  await writeFile(path.join(bin, 'signed-out'), '');
  const kept = await git.pulls(id, false, true); // what was read stays, with why it is not newer
  assert.deepEqual([kept.status, kept.pulls.length, kept.problem], [200, 2, 'gh-signed-out']);
  const none = createGit({ cache: cacheOf(['example/shop']), link: { row: () => ({ id }), githubOf: () => github } });
  assert.deepEqual([(await none.pulls(id)).status, (await none.pulls(id)).error], [502, 'gh-signed-out']);
  await rm(path.join(bin, 'signed-out'));
  assert.equal((await git.pulls(randomUUID())).status, 404);
  github = null;
  assert.deepEqual([(await git.pulls(id)).status, (await git.pulls(id)).error], [409, 'github-not-linked']);
});

test('GitHub references in chat open a view with the status, checks, comments and on-demand diff', { timeout: 60000 }, async (t) => {
  const { openDist, LIST, HISTORY } = await import('./next-live-shared.mjs');
  const { server, browser } = await openDist(t);
  for (const width of [1440, 390]) {
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    const reply = 'Review #13. Keep `#14` as code. [The old PR #15](https://github.com/example/shop/pull/15).';
    const history = HISTORY.map(e => {
      if (e.cursor === 1) return { ...e, data: { text: 'Start with #12 and keep `#16` as code.' } };
      return e.cursor === 7 ? { ...e, data: { ...e.data, content: { type: 'text', text: reply } } } : e;
    });
    await page.addInitScript(({ LIST, history }) => {
      window.p9 = { chat: async (action, body) => {
        if (action === 'list') return { status: 200, body: { conversations: LIST, lists: {} } };
        if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: 'Card shop', github: { repo: 'example/shop', folder: 'checkout' } }] } };
        if (action === 'events' && body.only) return { status: 200, body: { events: history.filter(e => body.only.includes(e.conversation)), cursor: 8 } };
        if (action === 'githubReference' && body.number === 12) return { status: 200, body: {
          repo: 'example/shop', number: 12, kind: 'issue', url: 'https://github.com/example/shop/issues/12',
          title: 'Track card checkout', state: 'OPEN', body: 'A checkout issue.', comments: [],
        } };
        if (action === 'githubReference' && body.number === 13) return { status: 200, body: body.diff ? { diff: 'diff --git a/app.js b/app.js' } : {
          repo: 'example/shop', number: 13, kind: 'pull', url: 'https://github.com/example/shop/pull/13', title: 'Fix card checkout', state: 'OPEN',
          body: 'Cards should keep their prices.', checks: [{ name: 'Build', state: 'SUCCESS' }], comments: [{ id: 1, author: 'reviewer', body: 'Looks good.' }],
        } };
        return new Promise(() => {});
      } };
    }, { LIST, history });
    await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
    await page.getByRole('button', { name: linkName(12) }).click({ timeout: 15000 });
    const issue = refView(page, '#12 Track card checkout');
    await issue.getByText('A checkout issue.').waitFor();
    assert.equal(await page.getByRole('button', { name: linkName(16) }).count(), 0);
    await putAway(page, issue);
    await page.getByRole('button', { name: linkName(13) }).click({ timeout: 15000 });
    assert.equal(await page.getByRole('button', { name: /^#1[45]$/ }).count(), 0);
    const dialog = refView(page, '#13 Fix card checkout');
    await dialog.getByText('Cards should keep their prices.').waitFor();
    await dialog.getByRole('tab', { name: /^Checks/ }).click();
    await dialog.locator('[data-check="Build"]').waitFor();
    await dialog.getByRole('tab', { name: /^Comments/ }).click();
    await dialog.getByText('Looks good.').waitFor();
    await dialog.getByRole('tab', { name: /^Diff/ }).click();
    await dialog.getByRole('region', { name: 'app.js' }).waitFor();
    if (!process.env.GITHUB_ACTIONS) console.log(`P9_SHOT github-details-${width} ` + (await page.screenshot()).toString('base64'));
    await page.close();
  }
});

test('a detached folder switches to main from the Git card, and Pull requests lists the linked repo\'s open PRs', { timeout: 60000 }, async (t) => {
  const { openDist, LIST, HISTORY } = await import('./next-live-shared.mjs');
  const { server, browser } = await openDist(t);
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(({ LIST, HISTORY }) => {
    const ST = { root: '/w', branch: null, isDefault: false, defaultBranch: 'main', head: 'abc1234', remote: 'origin', upstream: null, ahead: 0, behind: 0, stamp: 's1', files: [] };
    window.st = ST; window.sent = [];
    window.p9 = { openLink: async () => ({ opened: true }), chat: async (action, body) => {
      if (action === 'list') return { status: 200, body: { conversations: LIST, lists: {} } };
      if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: 'Card shop', github: { repo: 'example/shop', folder: 'checkout' } }] } };
      if (action === 'events' && body.only) return { status: 200, body: { events: HISTORY.filter(e => body.only.includes(e.conversation)), cursor: 8 } };
      if (action === 'gitStatus') return { status: 200, body: window.st };
      if (action === 'gitPr') return { status: 200, body: { root: '/w', remote: 'origin', branch: 'main', local: 'main', gh: 'ok', pr: null } };
      if (action === 'gitAct') { window.sent.push(body.act); window.st = { ...ST, branch: 'main', isDefault: true }; return { status: 200, body: { done: ['switch'], branch: 'main', git: window.st } }; }
      if (action === 'githubPulls') { window.sent.push('pulls'); return { status: 200, body: { repo: 'example/shop', pulls: [
        { number: 21, title: 'Card prices keep their cents', draft: false, branch: 'prices', author: 'ann', checks: 'SUCCESS' },
        { number: 20, title: 'Checkout totals', draft: false, branch: 'totals', author: 'bo', checks: 'FAILURE' },
        { number: 19, title: 'A draft idea', draft: true, branch: 'idea', author: 'ann', checks: 'PENDING' },
      ] } }; }
      if (action === 'githubReference' && body.number === 21) return { status: 200, body: {
        repo: 'example/shop', number: 21, kind: 'pull', url: 'https://github.com/example/shop/pull/21', title: 'Card prices keep their cents', state: 'OPEN',
        body: 'Prices.', checks: [{ name: 'Build', state: 'SUCCESS' }], comments: [] } };
      if (action === 'macros') return { status: 200, body: { macros: [] } };
      if (action === 'macroRuns') return { status: 200, body: { runs: [] } };
      if (action === 'chatFolder') return { status: 200, body: { folder: '/w', branch: null, cursor: 8 } };
      return new Promise(() => {});
    } };
  }, { LIST, HISTORY });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  const shot = async (name, el) => { if (!process.env.GITHUB_ACTIONS) console.log(`P9_SHOT ${name} ` + (await (el ?? page).screenshot()).toString('base64')); };
  // Detached: the card's button is Switch to main, not a dead end; pressing it sends the folder the card showed.
  const go = page.locator('[data-slot="git-go"]');
  await go.filter({ hasText: 'Switch to main' }).waitFor({ timeout: 15000 });
  assert.equal(await go.isDisabled(), false);
  await shot('git-switch-main-dark', page.locator('[data-slot="git-actions"]').locator('..'));
  await go.click();
  await page.locator('[data-slot="toast-title"]').filter({ hasText: 'Switched to main.' }).waitFor();
  assert.deepEqual(await page.evaluate(() => window.sent[0]), { action: 'switch-main', root: '/w' });
  // Pull requests (the card's menu): the open PRs from GitHub, with each one's checks, branch and author.
  await page.locator('[data-slot="git-menu"]').click();
  await page.locator('[data-git-item="pulls"]').click();
  const list = refView(page, 'Pull requests');
  await list.getByText('example/shop · 3 open').waitFor();
  const rows = list.locator('[data-pull]');
  assert.deepEqual(await rows.evaluateAll(r => r.map(b => b.innerText.replace(/\s+/g, ' ').trim())), [
    '#21 Card prices keep their cents passed · prices · ann', '#20 Checkout totals failing · totals · bo', '#19 A draft idea running · draft · idea · ann']);
  // State colours in the PR list: ready green, failing red, draft grey, in both dark and light.
  const tones = () => rows.locator('b').evaluateAll((bs) => bs.map((b) => b.dataset.prTone));
  assert.deepEqual(await tones(), ['green', 'red', 'grey'], 'PR list state tones');
  await shot('github-pulls-dark', list);
  await page.evaluate(() => document.documentElement.classList.remove('dark'));
  await page.waitForTimeout(500); // the theme's colour fade
  await shot('github-pulls-light', list);
  assert.deepEqual(await tones(), ['green', 'red', 'grey'], 'PR list state tones in light too');
  // A row opens that PR's view; the list keeps its own tab.
  await rows.first().click();
  const detail = refView(page, '#21 Card prices keep their cents');
  await detail.getByRole('tab', { name: /^Checks/ }).click();
  await detail.locator('[data-check="Build"]').waitFor();
  await page.locator('[data-tab="refs"]').click();
  await list.getByText('example/shop · 3 open').waitFor();
  await putAway(page, list);
  assert.deepEqual(errors, []);
});

test('the Git card lists the repository\'s folders with their chats, PR and changes, and a row commits in its own folder', { timeout: 60000 }, async (t) => {
  const { openDist, LIST, HISTORY } = await import('./next-live-shared.mjs');
  const { server, browser } = await openDist(t);
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  const D = '44444444-4444-4444-8444-444444444444';
  const list = [...LIST, { id: D, provider: 'claude', title: 'Prices in cents', folder: '/w-prices', project: 'p1', created: LIST[0].created, used: LIST[0].used - 1000, state: 'turn' }];
  await page.addInitScript(({ list, HISTORY, D }) => {
    const ST = { root: '/w', branch: 'main', isDefault: true, defaultBranch: 'main', head: 'a'.repeat(40), remote: 'origin', upstream: 'origin/main', ahead: 0, behind: 0, stamp: 's1', files: [] };
    const AT = {
      '/w-prices': { ...ST, root: '/w-prices', branch: 'prices', isDefault: false, upstream: 'origin/prices', head: 'b'.repeat(40), stamp: 's2', files: [{ path: 'cart.ts', xy: '.M' }, { path: 'price.ts', xy: '??' }] },
      '/w-old': { ...ST, root: '/w-old', branch: null, isDefault: false, upstream: null, head: 'c1d2e3f4'.repeat(5), stamp: 's3' },
    };
    window.sent = []; window.opened = [];
    window.p9 = { openLink: async () => ({ opened: true }), chat: async (action, body) => {
      if (action === 'list') return { status: 200, body: { conversations: list, lists: {} } };
      if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: 'Card shop', github: { repo: 'example/shop', folder: 'checkout' } }] } };
      if (action === 'events' && body.only) { window.opened.push(...body.only); return { status: 200, body: { events: HISTORY.filter(e => body.only.includes(e.conversation)), cursor: 8 } }; }
      if (action === 'gitStatus') return { status: 200, body: AT[body.folder] ?? ST };
      if (action === 'gitWorktrees') return { status: 200, body: { here: '/w', worktrees: [
        { folder: '/w', head: ST.head, branch: 'main', bare: false, prunable: false, chats: [list[0].id] },
        { folder: '/w-prices', head: AT['/w-prices'].head, branch: 'prices', bare: false, prunable: false, chats: [D] },
        { folder: '/w-old', head: AT['/w-old'].head, branch: null, bare: false, prunable: false, chats: [] },
      ] } };
      if (action === 'gitPr') return { status: 200, body: { root: '/w', remote: 'origin', branch: 'main', local: 'main', gh: 'ok', pr: null } };
      if (action === 'gitAct') { window.sent.push(body.act); return { status: 200, body: { done: ['commit'], git: { ...AT[body.act.folder], files: [{ path: 'price.ts', xy: '??' }] } } }; }
      if (action === 'githubPulls') return { status: 200, body: { repo: 'example/shop', pulls: [
        { number: 21, title: 'Card prices keep their cents', draft: false, branch: 'prices', author: 'ann', checks: 'SUCCESS' }] } };
      if (action === 'githubReference' && body.number === 21) return { status: 200, body: {
        repo: 'example/shop', number: 21, kind: 'pull', url: 'https://github.com/example/shop/pull/21', title: 'Card prices keep their cents', state: 'OPEN',
        body: 'Prices.', checks: [{ name: 'Build', state: 'SUCCESS' }], comments: [] } };
      if (action === 'macros') return { status: 200, body: { macros: [] } };
      if (action === 'macroRuns') return { status: 200, body: { runs: [] } };
      if (action === 'chatFolder') return { status: 200, body: { folder: '/w', branch: 'main', cursor: 8 } };
      return new Promise(() => {});
    } };
  }, { list, HISTORY, D });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  const shot = async (name, el) => { await page.waitForTimeout(400); if (!process.env.GITHUB_ACTIONS) console.log(`P9_SHOT ${name} ` + (await (el ?? page).screenshot()).toString('base64')); };
  // The card's summary line: the folders git links to this repository, and how many open chats are in them.
  const line = page.locator('[data-slot="git-trees"]');
  await line.filter({ hasText: '3 folders · 2 agents in them' }).waitFor({ timeout: 15000 });
  await shot('git-trees-line-dark', page.locator('[data-slot="git-actions"]').first().locator('..'));
  await line.click();
  const dialog = page.getByRole('dialog', { name: 'Folders of this repository' });
  const rows = dialog.locator('[data-worktree]');
  await page.waitForFunction(() => document.querySelectorAll('[data-slot="tree-changed"]').length === 3);
  await dialog.locator('[data-tree-pr="21"]').waitFor();
  assert.deepEqual(await rows.evaluateAll(r => r.map(li => li.dataset.worktree)), ['/w', '/w-prices', '/w-old']);
  const text = async (f) => (await dialog.locator(`[data-worktree="${f}"] > div`).first().innerText()).replace(/\s+/g, ' ').trim();
  assert.equal(await text('/w'), 'w main project folder 0 changed');
  assert.equal(await text('/w-prices'), 'w-prices prices 2 changed #21 passed');
  assert.equal(await text('/w-old'), 'w-old detached at c1d2e3f 0 changed');
  // The chats there, by title; a working one says so, in P9's blue.
  const chat = dialog.locator(`[data-tree-chat="${D}"]`);
  assert.equal((await chat.innerText()).replace(/\s+/g, ' ').trim(), 'Prices in cents working');
  assert.equal(await dialog.locator('[data-worktree="/w-old"] [data-tree-chat]').count(), 0);
  await shot('git-trees-dark', dialog);
  await page.evaluate(() => document.documentElement.classList.remove('dark'));
  await shot('git-trees-light', dialog);
  // A row's menu has only Commit, Push and Pull; its Commit sends that folder with the files it listed.
  const row = dialog.locator('[data-worktree="/w-prices"]');
  await row.locator('[data-slot="git-menu"]').click();
  await page.locator('[data-slot="git-menu-items"] [data-git-item="pull"]').waitFor();
  assert.deepEqual(await page.locator('[data-slot="git-menu-items"] [data-git-item]').evaluateAll(r => r.map(i => i.dataset.gitItem)), ['commit', 'push', 'pull']);
  await page.keyboard.press('Escape');
  await row.locator('[data-slot="git-go"]').filter({ hasText: 'Commit' }).click();
  const commit = page.locator('[data-slot="git-commit"]');
  await commit.locator('textarea[name="msg"]').fill('Prices keep their cents');
  await commit.locator('[data-slot="git-commit-ok"]').click();
  await page.waitForFunction(() => window.sent.length === 1);
  assert.deepEqual(await page.evaluate(() => window.sent[0]), { action: 'commit', root: '/w-prices', branch: 'prices', head: 'b'.repeat(40), stamp: 's2',
    message: 'Prices keep their cents', files: ['cart.ts', 'price.ts'], folder: '/w-prices' });
  await row.locator('[data-slot="tree-changed"]').filter({ hasText: '2 changed' }).waitFor(); // read again after the commit (the fake keeps two)
  // View PR closes the list and opens that PR's view.
  await row.locator('[data-tree-pr="21"]').click();
  await dialog.waitFor({ state: 'hidden' });
  const pr = refView(page, '#21 Card prices keep their cents');
  await pr.waitFor();
  await putAway(page, pr);
  // A chat there opens that chat.
  await line.click();
  await chat.click();
  await dialog.waitFor({ state: 'hidden' });
  await page.waitForFunction((D) => window.opened.includes(D), D);
  assert.deepEqual(errors, []);
});

test('Work on PR in the PR view makes the folder, starts a chat there in the same project, and says why when refused', { timeout: 60000 }, async (t) => {
  const { openDist, LIST, HISTORY } = await import('./next-live-shared.mjs');
  const { server, browser } = await openDist(t);
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const history = HISTORY.map(e => e.cursor === 7 ? { ...e, data: { ...e.data, content: { type: 'text', text: 'Pick up #13.' } } } : e);
  await page.addInitScript(({ LIST, history }) => {
    window.calls = []; let tries = 0;
    window.p9 = { chat: async (action, body) => {
      window.calls.push([action, body]);
      if (action === 'list') return { status: 200, body: { conversations: LIST, lists: {} } };
      if (action === 'agents') return { status: 200, body: { agents: [{ id: 'claude', name: 'Claude', modes: [] }] } };
      if (action === 'newChatDefaults') return { status: 200, body: {} };
      if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: 'Card shop', github: { repo: 'example/shop', folder: 'checkout' } }] } };
      if (action === 'events' && body.only) return { status: 200, body: { events: history.filter(e => body.only.includes(e.conversation)), cursor: 8 } };
      if (action === 'githubReference' && body.number === 13) return { status: 200, body: {
        repo: 'example/shop', number: 13, kind: 'pull', url: 'https://github.com/example/shop/pull/13', title: 'Fix card checkout', state: 'OPEN',
        branch: 'fix', base: 'main', body: 'Cards should keep their prices.', checks: [], comments: [],
      } };
      if (action === 'gitAct' && body.act?.action === 'work-pr') return ++tries === 1 ? { status: 409, body: { error: 'folder-refused' } }
        : tries === 2 ? { status: 409, body: { error: 'step-failed', step: 'fetch', output: "fatal: couldn't find remote ref refs/heads/fix" } }
        : tries < 5 ? { status: 200, body: { folder: '/w-pr-13', branch: 'fix', reused: tries > 3, notPrHead: true } }
        : { status: 200, body: { folder: '/w-pr-13', branch: 'fix', reused: true } };
      if (action === 'create') return { status: 201, body: { conversation: '00000000-0000-4000-8000-0000000000d' + window.calls.filter(([a]) => a === 'create').length } };
      return new Promise(() => {});
    } };
  }, { LIST, history });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  await page.getByRole('button', { name: linkName(13) }).click({ timeout: 15000 });
  const dialog = refView(page, '#13 Fix card checkout');
  await dialog.getByText('Cards should keep their prices.').waitFor();
  const work = dialog.locator('[data-slot="pr-work"]');
  assert.equal(await work.textContent(), 'Work on PR');
  // Refused: the reason in red, and no chat made.
  await work.click();
  const said = dialog.locator('[data-slot="pr-work-error"]');
  await said.filter({ hasText: 'Choose a folder in this workspace or locate the project’s checkout again.' }).waitFor();
  const red = await said.evaluate((e) => [getComputedStyle(e).color, getComputedStyle(document.querySelector('[data-slot="pr-state"]')).color]);
  assert.notEqual(red[0], red[1], 'the refusal is not the state chip\'s colour');
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT pr-work-refused-dark ' + (await page.screenshot()).toString('base64'));
  await page.evaluate(() => document.documentElement.classList.remove('dark'));
  await page.waitForTimeout(500); // the theme's colour fade
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT pr-work-refused-light ' + (await dialog.screenshot()).toString('base64'));
  await page.evaluate(() => document.documentElement.classList.add('dark'));
  await work.click();
  await said.filter({ hasText: "Fetching the upstream failed: fatal: couldn't find remote ref refs/heads/fix" }).waitFor();
  assert.ok(!(await page.evaluate(() => window.calls)).some(([a]) => a === 'create'));
  // Made, but its branch was kept off the PR's head: the view says so (in the info colour, not the refusal's red) and
  // starts no chat yet; the button now reads Start the chat there.
  await work.click();
  const note = dialog.locator('[data-slot="pr-work-note"]');
  await note.filter({ hasText: 'The folder /w-pr-13 is ready. Its branch fix was kept as it was: it is not at the pull request’s head.' }).waitFor();
  assert.equal(await said.count(), 0, 'the earlier refusal is cleared');
  assert.notEqual(await note.evaluate((e) => getComputedStyle(e).color), red[0], 'the note is not the refusal\'s red');
  assert.equal(await work.textContent(), 'Start the chat there');
  assert.ok(!(await page.evaluate(() => window.calls)).some(([a]) => a === 'create'));
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT pr-work-off-head-dark ' + (await page.screenshot()).toString('base64'));
  // Pressed again: a chat in that folder, in this chat's project; the view closes and the new chat opens.
  await work.click();
  await dialog.waitFor({ state: 'hidden' });
  const calls = await page.evaluate(() => window.calls);
  assert.deepEqual(calls.filter(([a]) => a === 'gitAct').map(([, { op, ...b }]) => b), Array(4).fill({ id: LIST[0].id, act: { action: 'work-pr', number: 13 } }));
  const made = calls.find(([a]) => a === 'create')[1];
  assert.deepEqual([made.folder, made.project, made.provider], ['/w-pr-13', 'p1', 'claude']);
  // The sidebar's open row is the new chat, no longer the one the view was read from.
  await page.waitForFunction(() => { const on = document.querySelector('[data-slot="sidebar-thread-card"][data-active="true"]'); return on && !on.textContent.includes('Deploy check'); });
  // It names its folder before the daemon's 'created' arrives (this fake sends none).
  await page.getByText('/w-pr-13').first().waitFor();
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT pr-work-opened-dark ' + (await page.screenshot()).toString('base64'));
  // Back in the first chat, the folder now at the PR's head: one press makes the chat and closes the view.
  await page.locator('[data-slot="sidebar-thread-card"]').filter({ hasText: 'Deploy check' }).click();
  await page.getByRole('button', { name: linkName(13) }).click({ timeout: 15000 });
  await dialog.getByText('Cards should keep their prices.').waitFor();
  assert.equal(await work.textContent(), 'Work on PR');
  await work.click();
  await dialog.waitFor({ state: 'hidden' });
  assert.equal((await page.evaluate(() => window.calls)).filter(([a]) => a === 'create').length, 2);
  await page.close();
});

test('# in the message box lists the linked repo\'s open PRs and issues; picking one writes #N, and the phone opens the PR list', { timeout: 90000 }, async (t) => {
  const { openDist, LIST, HISTORY } = await import('./next-live-shared.mjs');
  const { server, browser } = await openDist(t);
  const refs = { repo: 'example/shop', pulls: [
    { number: 21, title: 'Card prices keep their cents', draft: false, branch: 'prices', author: 'ann', checks: 'SUCCESS' },
    { number: 20, title: 'Checkout totals', draft: false, branch: 'totals', author: 'bo', checks: 'FAILURE' },
    { number: 19, title: 'A draft idea', draft: true, branch: 'idea', author: 'ann', checks: 'PENDING' },
  ], issues: [{ number: 7, title: 'Broken total' }, { number: 2, title: 'Second total' }] };
  const pull21 = { repo: 'example/shop', number: 21, kind: 'pull', url: 'https://github.com/example/shop/pull/21', title: 'Card prices keep their cents',
    state: 'OPEN', body: 'Prices.', checks: [{ name: 'Build', state: 'SUCCESS' }], comments: [] };
  const projects = [{ id: 'p1', name: 'Card shop', github: { repo: 'example/shop', folder: 'checkout' } }];
  for (const phone of [false, true]) {
    const page = await browser.newPage({ viewport: { width: phone ? 390 : 1440, height: 900 }, hasTouch: phone });
    const errors = []; page.on('pageerror', e => errors.push(e.message));
    if (phone) {
      // A phone's /next: the daemon marks the page, and the live store calls this origin's HTTP (phoneChat).
      await page.addInitScript(() => { try { sessionStorage.setItem('p9-csrf', 'token'); } catch {} });
      await page.route('**/next/', async (route) => {
        const response = await route.fetch();
        await route.fulfill({ response, body: (await response.text()).replace('</head>', '<meta name="p9-remote"></head>') });
      });
      await page.addInitScript(({ LIST, HISTORY, projects, refs, pull21 }) => {
        window.acts = [];
        const fetchReal = window.fetch.bind(window);
        window.fetch = (url, init) => {
          const { pathname, searchParams } = new URL(url, location.href);
          if (pathname.startsWith('/_astro/')) return fetchReal(url, init);
          if (/^\/chat\/[^/]+\/github$/.test(pathname)) { window.acts.push('pulls'); return Promise.resolve(Response.json(refs)); }
          if (/^\/chat\/[^/]+\/github\/21$/.test(pathname)) return Promise.resolve(Response.json(pull21));
          if (/^\/chat\/[^/]+\/github\/21\//.test(pathname)) return Promise.resolve(Response.json({}, { status: 404 })); // a P9 without the view's other reads
          if ((init?.method ?? 'GET') !== 'GET') window.acts.push(init.method + ' ' + pathname);
          if (pathname === '/chat') return Promise.resolve(Response.json({ conversations: LIST, lists: {} }));
          if (pathname === '/projects') return Promise.resolve(Response.json({ projects }));
          if (pathname === '/chat/events') {
            const only = searchParams.get('only')?.split(',') ?? [];
            return only.length ? Promise.resolve(Response.json({ events: HISTORY.filter(e => only.includes(e.conversation)), cursor: 8 })) : new Promise(() => {});
          }
          return Promise.resolve(Response.json({}));
        };
      }, { LIST, HISTORY, projects, refs, pull21 });
    } else await page.addInitScript(({ LIST, HISTORY, projects, refs }) => {
      window.acts = [];
      window.p9 = { chat: async (action, body) => {
        if (action === 'list') return { status: 200, body: { conversations: LIST, lists: {} } };
        if (action === 'projects') return { status: 200, body: { projects } };
        if (action === 'events' && body.only) return { status: 200, body: { events: HISTORY.filter(e => body.only.includes(e.conversation)), cursor: 8 } };
        if (action === 'githubPulls') { window.acts.push('pulls'); return { status: 200, body: refs }; }
        window.acts.push(action);
        return new Promise(() => {});
      } };
    }, { LIST, HISTORY, projects, refs });
    await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
    const shot = async (name) => { if (!process.env.GITHUB_ACTIONS) console.log(`P9_SHOT ${name} ` + (await page.screenshot()).toString('base64')); };
    const box = page.locator('[data-slot="chat-dock"] textarea[aria-label="Message composer"]');
    await box.waitFor({ timeout: 15000 });
    const list = page.locator('[data-slot="hash-list"]'), rows = list.locator('[data-ref]');
    const shown = () => rows.evaluateAll(r => r.map(b => b.innerText.replace(/\s+/g, ' ').trim()));
    const say = phone ? 'phone' : 'desktop';
    // # alone: every open PR, then every open issue, each #N in P9's blue.
    await box.fill('#');
    await list.waitFor();
    assert.deepEqual(await shown(), ['#21 Card prices keep their cents PR', '#20 Checkout totals PR', '#19 A draft idea PR', '#7 Broken total issue', '#2 Second total issue'], say);
    // Digits match the number's start, the exact number first (so a typed #2 stays #2); a word matches the title.
    await box.fill('Fix #2');
    assert.deepEqual(await shown(), ['#2 Second total issue', '#21 Card prices keep their cents PR', '#20 Checkout totals PR'], say);
    await shot(`hash-picker-${say}-dark`);
    if (!phone) {
      await box.press('Tab');
      assert.equal(await box.inputValue(), 'Fix #2 ', 'Tab on a complete #N keeps it');
      await box.fill('Fix #2');
    }
    await rows.nth(1).click();
    assert.equal(await box.inputValue(), 'Fix #21 ', 'the pick writes #N and a space: ' + say);
    await list.waitFor({ state: 'hidden' });
    await box.fill('Fix #21 #broken');
    assert.deepEqual(await shown(), ['#7 Broken total issue'], say);
    if (phone) await rows.first().click(); else await box.press('Enter');
    assert.equal(await box.inputValue(), 'Fix #21 #7 ', say);
    if (!phone) {
      // Esc hides the list and leaves the text.
      await box.fill('#');
      await list.waitFor();
      await box.press('Escape');
      await list.waitFor({ state: 'hidden' });
      assert.equal(await box.inputValue(), '#');
    }
    await page.evaluate(() => document.documentElement.classList.remove('dark'));
    await box.fill('');
    await box.fill('#c');
    await list.waitFor();
    await page.waitForTimeout(500); // the theme's colour fade
    assert.deepEqual(await shown(), ['#21 Card prices keep their cents PR', '#20 Checkout totals PR', '#2 Second total issue'], 'title match: ' + say);
    await shot(`hash-picker-${say}-light`);
    const acts = await page.evaluate(() => window.acts);
    assert.deepEqual(acts.filter(a => /prompt|send/i.test(a)), [], 'picking sends nothing');
    if (!phone) {
      // Enter on a draft ending in a complete #N sends it, as with no list showing.
      await box.fill('Look at #20');
      await list.waitFor();
      await box.press('Enter');
      for (const end = Date.now() + 5000; !(await page.evaluate(() => window.acts.includes('prompt')));) { assert.ok(Date.now() < end, 'Enter sent the message'); await page.waitForTimeout(100); }
    }
    if (phone) {
      // The phone's header opens the linked repo's PR list, and a row its view.
      await box.fill('');
      await page.getByRole('button', { name: 'PRs', exact: true }).click();
      const prs = refView(page, 'Pull requests');
      await prs.getByText('example/shop · 3 open').waitFor();
      await prs.locator('[data-pull]').first().click();
      const view = refView(page, '#21 Card prices keep their cents');
      await view.getByRole('tab', { name: /^Checks/ }).click();
      await view.locator('[data-check="Build"]').waitFor();
      await shot('github-pulls-phone-light');
    }
    assert.deepEqual(errors, [], say);
    await page.close();
  }
});

test('the PR view: a header, tabs, Markdown, review findings, checks with icons, a coloured diff and commits', { timeout: 120000 }, async (t) => {
  const { openDist, LIST, HISTORY } = await import('./next-live-shared.mjs');
  const { server, browser } = await openDist(t);
  const review = '**Review, round 1, head abc1234: changes (1 of 2 findings block)**\n\nOne blocks.\n\n```json\n' + JSON.stringify({ simplest_fix: 'Round once.', findings: [
    { n: 1, file: 'src/cart.js:3', label: 'important', summary: 'Rounds each price before the sum.' },
    { n: 2, file: 'src/price.js:1', label: 'nit', summary: 'Name the 100.' }, { n: 3, file: 'src/price.js', label: 'nit', summary: 'Say why.' }] }) + '\n```';
  // A later findings block's outcome counts (skipped is its own word); a numbered list item does not.
  const round2 = '**Round 2**\n\n```json\n' + JSON.stringify({ findings: [{ n: 3, file: 'src/price.js', summary: 'Say why.', outcome: 'skipped' }] }) + '\n```';
  const diff = ['diff --git a/src/cart.js b/src/cart.js', 'index 1111111..2222222 100644', '--- a/src/cart.js', '+++ b/src/cart.js', '@@ -1,4 +1,5 @@',
    ' export function total(items) { // sum', '-  return items.reduce((s, i) => s + i.price, 0) // floats', '+  const cents = items.reduce((s, i) => s + Math.round(i.price * 100), 0) // whole cents', '+  return cents / 100', ' }',
    'diff --git a/src/price.js b/src/price.js', 'new file mode 100644', '--- /dev/null', '+++ b/src/price.js', '@@ -0,0 +1,2 @@', '+export const CENTS = 100', '+export const cents = (p) => Math.round(p * CENTS)', ''].join('\n');
  const pull = { repo: 'example/shop', number: 13, kind: 'pull', url: 'https://github.com/example/shop/pull/13', title: 'Fix card checkout', state: 'OPEN', draft: false,
    author: 'ann', branch: 'fix-cards', base: 'main', opened: '2026-12-01T10:00:00Z', updated: '2026-12-02T11:30:00Z', mergedAt: null, additions: 42, deletions: 7, files: 2,
    body: '## What changed\n- **Cards** keep their cents.\n- See [the issue](https://github.com/example/shop/issues/12).\n\n| Price | Before | After |\n|---|---|---|\n| 1.505 | 1.5 | 1.51 |\n\n```js\nconst cents = Math.round(price * 100)\n```',
    checks: [{ name: 'Build', state: 'SUCCESS', url: 'https://github.com/example/shop/actions/runs/1', seconds: 95 },
      { name: 'Tests (linux)', state: 'FAILURE', url: 'https://github.com/example/shop/actions/runs/2', seconds: 312 },
      { name: 'Lint', state: 'IN_PROGRESS', url: null, seconds: null }, { name: 'Deploy', state: 'SKIPPED', url: null, seconds: null }],
    comments: [{ id: 1, author: 'reviewer', at: '2026-12-02T08:00:00Z', body: review }, { id: 2, author: 'ann', association: 'OWNER', at: '2026-12-02T09:00:00Z', body: '1 fixed' }, { id: 4, author: 'bob', at: '2026-12-02T09:10:00Z', body: '2. Fixed the typo' },
      { id: 5, author: 'reviewer', association: 'COLLABORATOR', at: '2026-12-02T09:20:00Z', body: round2 },
      { id: 3, author: 'reviewer', at: '2026-12-02T10:00:00Z', body: 'Looks **good**.' }],
    commentsIncomplete: false, canMerge: true, head: 'a'.repeat(40),
    commits: [{ sha: 'b'.repeat(40), title: 'Keep the cents', author: 'ann', at: '2026-12-01T09:00:00Z' }, { sha: 'c'.repeat(40), title: 'Name the 100', author: 'ann', at: '2026-12-01T09:30:00Z' }] };
  const history = HISTORY.map(e => e.cursor === 7 ? { ...e, data: { ...e.data, content: { type: 'text', text: 'Review #13.' } } } : e);
  for (const [say, width] of [['desktop', 1440], ['phone', 390]]) {
    // The phone's PR has 100 commits, as many as one read returns: the tab says only the first are shown.
    const many = say === 'phone' ? { ...pull, commits: Array.from({ length: 100 }, (_, i) => ({ sha: (i + 10).toString(16).padStart(40, 'd'), title: `Step ${i}`, author: 'ann', at: null })) } : pull;
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    await page.addInitScript(({ LIST, history, pull, diff }) => {
      window.opened = [];
      window.p9 = { openLink: async (url) => { window.opened.push(url); return { opened: true }; }, chat: async (action, body) => {
        if (action === 'list') return { status: 200, body: { conversations: LIST, lists: {} } };
        if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: 'Card shop', github: { repo: 'example/shop', folder: 'checkout' } }] } };
        if (action === 'events' && body.only) return { status: 200, body: { events: history.filter(e => body.only.includes(e.conversation)), cursor: 8 } };
        if (action === 'githubReference' && body.number === 13) return { status: 200, body: body.diff ? { diff } : pull };
        return new Promise(() => {});
      } };
    }, { LIST, history, pull: many, diff });
    await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
    await page.getByRole('button', { name: linkName(13) }).click({ timeout: 15000 });
    const dialog = refView(page, '#13 Fix card checkout');
    const shot = async (name) => { await page.waitForTimeout(400); if (!process.env.GITHUB_ACTIONS) console.log(`P9_SHOT pr-view-${say}-${name} ` + (await page.screenshot()).toString('base64')); };
    const colour = (loc) => loc.evaluate((el) => getComputedStyle(el).color);
    // The header: state, author, head -> base, dates, size.
    const header = dialog.locator('[data-slot="pr-header"]');
    await header.getByText('fix-cards → main').waitFor();
    for (const text of ['Open', 'ann', '2 files', '+42', '−7']) await header.getByText(text, { exact: true }).waitFor();
    assert.notEqual(await colour(header.getByText('+42', { exact: true })), await colour(header.getByText('−7', { exact: true })), 'added green, removed red');
    assert.equal(await colour(header.getByText('fix-cards → main')), await colour(dialog.getByText('#13', { exact: true }).first()), 'branches in the PR number\'s blue');
    // Wide on a desktop, the whole screen on a phone.
    // Measured once the opening animation, which scales it, has ended.
    await dialog.evaluate((el) => Promise.allSettled(el.getAnimations().map((a) => a.finished)));
    const box = await dialog.boundingBox();
    if (say === 'phone') assert.ok(box.width >= 389 && box.height >= 899, 'phone: full screen ' + JSON.stringify(box));
    else assert.ok(box.width >= 480 && box.height >= 700, 'desktop: fills the side panel ' + JSON.stringify(box));
    // Tabs, Overview first: the body as the chat's Markdown, its code coloured.
    assert.deepEqual(await dialog.getByRole('tab').allTextContents(), ['Overview', 'Diff', 'Checks4', 'Comments5', `Commits${many.commits.length}`]);
    assert.equal(await dialog.getByRole('tab', { name: 'Overview' }).getAttribute('aria-selected'), 'true');
    const body = dialog.getByRole('tabpanel');
    await body.getByRole('heading', { name: 'What changed' }).waitFor();
    assert.equal(await body.locator('strong').first().textContent(), 'Cards');
    assert.equal(await body.locator('table').count(), 1);
    await body.locator('pre code span[style]').first().waitFor();
    await shot('overview-dark');
    // Checks: each with its icon (green passed, red failed, plain running and skipped), its time and a log link.
    await dialog.getByRole('tab', { name: /^Checks/ }).click();
    const check = (n) => dialog.locator(`[data-check="${n}"]`);
    await check('Build').getByText('1m 35s').waitFor();
    await check('Tests (linux)').getByText('5m 12s').waitFor();
    assert.equal(await colour(check('Build').locator('svg').first()), await colour(header.getByText('+42', { exact: true })), 'passed: green');
    assert.equal(await colour(check('Tests (linux)').locator('svg').first()), await colour(header.getByText('−7', { exact: true })), 'failed: red');
    assert.equal(await colour(check('Lint').locator('svg').first()), await colour(check('Deploy').locator('svg').first()), 'running and skipped: plain');
    assert.notEqual(await colour(check('Lint').locator('svg').first()), await colour(check('Build').locator('svg').first()));
    assert.equal(await check('Lint').getByRole('button', { name: /Log/ }).count(), 0, 'no link, no Log');
    await check('Tests (linux)').getByRole('button', { name: /Log/ }).click();
    assert.deepEqual(await page.evaluate(() => window.opened), ['https://github.com/example/shop/actions/runs/2']);
    await shot('checks-dark');
    // Comments: the review's JSON as findings, fixed from the later "1 fixed"; raw behind Show raw; others as Markdown.
    await dialog.getByRole('tab', { name: /^Comments/ }).click();
    const findings = dialog.getByRole('list', { name: 'Review findings' }).first();
    await findings.waitFor();
    assert.deepEqual((await findings.getByRole('listitem').allInnerTexts()).map((x) => x.replace(/\s+/g, ' ').trim()),
      ['1 src/cart.js:3 Rounds each price before the sum. fixed', '2 src/price.js:1 Name the 100. open', '3 src/price.js Say why. skipped']);
    assert.equal(await dialog.getByText('"simplest_fix"').count(), 0, 'the raw JSON is hidden');
    await dialog.getByRole('button', { name: 'Show raw' }).first().click();
    await dialog.getByText(/"simplest_fix"/).waitFor();
    await dialog.getByRole('button', { name: 'Hide raw' }).click();
    assert.equal(await dialog.locator('strong', { hasText: 'good' }).count(), 1, 'a plain comment is Markdown');
    await shot('comments-dark');
    // A finding's file:line opens the Diff tab at that line.
    await findings.getByRole('button', { name: 'src/cart.js:3' }).click();
    assert.equal(await dialog.getByRole('tab', { name: 'Diff' }).getAttribute('aria-selected'), 'true');
    const cart = dialog.getByRole('region', { name: 'src/cart.js' });
    const target = cart.locator('[data-line="3"]');
    await target.waitFor();
    assert.equal(await target.getAttribute('data-target'), '');
    assert.match(await target.innerText(), /return cents \/ 100/);
    // Diff: green added, red removed, each file coloured in its own language.
    const added = cart.locator('[data-kind="add"]').first(), removed = cart.locator('[data-kind="del"]').first();
    assert.equal(await cart.locator('[data-kind="add"]').count(), 2);
    assert.equal(await cart.locator('[data-kind="del"]').count(), 1);
    const bg = (loc) => loc.evaluate((el) => getComputedStyle(el).backgroundColor);
    assert.notEqual(await bg(added), await bg(removed));
    assert.notEqual(await bg(added), 'rgba(0, 0, 0, 0)');
    await cart.locator('[data-kind="add"] span[style]').first().waitFor();
    const hues = await cart.locator('[data-kind="add"] span[style]').evaluateAll((els) => new Set(els.map((el) => getComputedStyle(el).color)).size);
    assert.ok(hues > 1, 'the diff\'s code is coloured, not one plain colour: ' + hues);
    await dialog.getByRole('region', { name: 'src/price.js' }).getByText('+2').waitFor();
    // A finding naming only a file opens Diff at that file.
    await dialog.getByRole('tab', { name: /^Comments/ }).click();
    await findings.getByRole('button', { name: 'src/price.js', exact: true }).click();
    await dialog.getByRole('region', { name: 'src/price.js' }).and(dialog.locator('[data-target]')).waitFor();
    await shot('diff-dark');
    // Azure's diff code takes Azure's own colours (next.css --code-*).
    await page.evaluate(() => { document.documentElement.dataset.theme = 'p9-event-horizon-azure'; });
    await page.waitForTimeout(300);
    // A diff sits on the dialog, lighter than a chat's code block, under a green or red tint: comments stay readable.
    const ratios = await cart.locator('[data-kind] span[style]').evaluateAll((els) => {
      const ctx = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
      const paint = (layers) => { ctx.fillStyle = '#000'; ctx.fillRect(0, 0, 1, 1); for (const c of layers) { ctx.fillStyle = c; ctx.fillRect(0, 0, 1, 1); } return [...ctx.getImageData(0, 0, 1, 1).data].slice(0, 3); };
      const light = (rgb) => rgb.map((v) => v / 255).map((v) => v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4).reduce((s, v, i) => s + v * [0.2126, 0.7152, 0.0722][i], 0);
      return els.filter((s) => s.textContent.trim().startsWith('//')).map((s) => {
        const under = [];
        for (let n = s; n; n = n.parentElement) under.unshift(getComputedStyle(n).backgroundColor);
        const [hi, lo] = [light(paint([...under, getComputedStyle(s).color])), light(paint(under))].sort((a, b) => b - a);
        return (hi + 0.05) / (lo + 0.05);
      });
    });
    assert.equal(ratios.length, 3, 'a comment on a context, a removed and an added line');
    assert.ok(Math.min(...ratios) >= 4.5, 'Azure diff comments read at ' + ratios.map((r) => r.toFixed(2)));
    await shot('diff-azure');
    await page.evaluate(() => { delete document.documentElement.dataset.theme; });
    // Commits.
    await dialog.getByRole('tab', { name: /^Commits/ }).click();
    if (say === 'phone') await dialog.getByText('Showing the first 100 commits.').waitFor();
    else {
      await dialog.getByText('bbbbbbb').waitFor();
      await dialog.getByText('Name the 100', { exact: true }).waitFor(); // a comment, on its hidden tab, has the words too
      assert.equal(await dialog.getByText('Showing the first 100 commits.').count(), 0);
    }
    // Light theme.
    await page.evaluate(() => document.documentElement.classList.remove('dark'));
    await shot('commits-light');
    await dialog.getByRole('tab', { name: 'Overview' }).click();
    await body.getByRole('heading', { name: 'What changed' }).waitFor();
    await shot('overview-light');
    await dialog.getByRole('tab', { name: 'Diff' }).click();
    await shot('diff-light');
    await dialog.getByRole('tab', { name: /^Checks/ }).click();
    await shot('checks-light');
    await page.close();
  }
});

test('the PR view draws what P9 kept, then GitHub\'s answer: no merge from the kept one, and a failed read says so with Retry', { timeout: 90000 }, async (t) => {
  const { openDist, LIST, HISTORY, smallButtons } = await import('./next-live-shared.mjs');
  const { server, browser } = await openDist(t);
  const history = HISTORY.map(e => e.cursor === 7 ? { ...e, data: { ...e.data, content: { type: 'text', text: 'Review #13.' } } } : e);
  const pr = { repo: 'example/shop', number: 13, kind: 'pull', url: 'https://github.com/example/shop/pull/13', title: 'Update prices', state: 'OPEN', draft: false, canMerge: true,
    head: 'a'.repeat(40), base: 'main', body: 'Prices.', checks: [{ name: 'Build', state: 'IN_PROGRESS' }], comments: [] };
  for (const width of [1440, 390]) {
    const page = await browser.newPage({ viewport: { width, height: 900 }, hasTouch: width === 390 });
    const errors = []; page.on('pageerror', e => errors.push(e.message));
    await page.addInitScript(({ LIST, history, pr }) => {
      window.waits = []; window.diffs = 0; // each fresh read waits for answer()
      window.answer = (r) => window.waits.splice(0).forEach(done => done(r));
      window.p9 = { chat: async (action, body) => {
        if (action === 'list') return { status: 200, body: { conversations: LIST, lists: {} } };
        if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: 'Card shop', github: { repo: 'example/shop', folder: 'checkout' } }] } };
        if (action === 'events' && body.only) return { status: 200, body: { events: history.filter(e => body.only.includes(e.conversation)), cursor: 8 } };
        if (action === 'githubReference' && body.kept) return { status: 200, body: { ...pr, canMerge: false, kept: true, age: 7_200_000 } };
        if (action === 'githubReference' && body.diff) { window.diffs++; return { status: 200, body: { diff: `diff --git a/${window.diffs}.js b/${window.diffs}.js\n--- a/${window.diffs}.js\n+++ b/${window.diffs}.js\n@@ -1 +1 @@\n-a\n+b` } }; }
        if (action === 'githubReference') return new Promise(done => window.waits.push(done));
        return new Promise(() => {});
      } };
    }, { LIST, history, pr });
    await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
    const shot = async (name) => { if (!process.env.GITHUB_ACTIONS) for (const theme of ['light', 'dark']) {
      await page.evaluate((dark) => document.documentElement.classList.toggle('dark', dark), theme === 'dark');
      await page.waitForTimeout(500); // the colours fade
      console.log(`P9_SHOT ${name}-${width}-${theme} ` + (await page.screenshot()).toString('base64'));
    } };
    const asked = () => page.waitForFunction(() => window.waits.length === 1);
    const dialog = refView(page, '#13 Update prices'), merge = dialog.getByRole('button', { name: 'Merge pull request…' }), kept = dialog.locator('[data-slot="pr-kept"]');
    await page.getByRole('button', { name: linkName(13) }).click({ timeout: 15000 });
    await dialog.getByText('Prices.').waitFor();
    assert.equal(await kept.innerText(), 'As read 2 h ago. Reading GitHub…');
    assert.equal(await merge.isDisabled(), true, 'no merge from what was kept');
    assert.equal(await dialog.locator('[data-slot="pr-chat"]').count(), 0, 'and no review of it');
    await page.waitForTimeout(300); // the window's fade
    await shot('pr-view-kept');
    // GitHub does not answer: the kept view stays, says why, and still offers no merge.
    await asked();
    await page.evaluate(() => window.answer({ status: 502, body: { error: 'gh-signed-out' } }));
    await kept.getByText(/^As read 2 h ago\. Not read again: Sign in to GitHub/).waitFor();
    assert.equal(await merge.isDisabled(), true);
    await shot('pr-view-not-read');
    if (width === 390) assert.deepEqual(await smallButtons(kept.getByRole('button', { name: 'Retry' }), 24), [], 'on a phone Retry takes a tap just past its edge');
    await dialog.getByRole('tab', { name: /^Diff/ }).click();
    await dialog.getByRole('region', { name: '1.js' }).waitFor();
    // Retry, and it answers with a newer head: the note goes, Merge is on, and the diff on screen is read for that head.
    await kept.getByRole('button', { name: 'Retry' }).click();
    await kept.getByText('Reading GitHub…').waitFor();
    await asked();
    await page.evaluate((pr) => window.answer({ status: 200, body: { ...pr, head: 'b'.repeat(40) } }), pr);
    await kept.waitFor({ state: 'detached' });
    assert.equal(await merge.isDisabled(), false);
    await dialog.locator('[data-slot="pr-chat"]').waitFor();
    await dialog.getByRole('region', { name: '2.js' }).waitFor();
    assert.equal(await page.evaluate(() => window.diffs), 2);
    // A reference GitHub no longer has: its kept copy goes.
    await putAway(page, dialog);
    await page.getByRole('button', { name: linkName(13) }).click();
    await dialog.getByRole('tab', { name: 'Overview' }).click(); // the side panel comes back on Diff, as it was left
    await dialog.getByText('Prices.').waitFor();
    await asked();
    await page.evaluate(() => window.answer({ status: 404, body: { error: 'github-reference-unavailable' } }));
    await page.locator('[data-slot="github-reference"]').getByText('GitHub could not find this reference').waitFor();
    assert.equal(await page.getByText('Prices.').count(), 0);
    assert.deepEqual(errors, []);
    await page.close();
  }
});

test('the # list and the PR list draw their last answer at once, and again when P9 hears of a change; a failed read keeps them', { timeout: 60000 }, async (t) => {
  const { openDist, LIST, HISTORY } = await import('./next-live-shared.mjs');
  const { server, browser } = await openDist(t);
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await page.addInitScript(({ LIST, HISTORY }) => {
    window.refs = { status: 200, body: { repo: 'example/shop', age: 0, pulls: [{ number: 21, title: 'Card prices', draft: false, branch: 'prices', author: 'ann', checks: 'PENDING' }], issues: [] } };
    window.hold = null;
    window.p9 = { chat: async (action, body) => {
      if (action === 'list') return { status: 200, body: { conversations: LIST, lists: {} } };
      if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: 'Card shop', github: { repo: 'example/shop', folder: 'checkout' } }] } };
      if (action === 'events' && body.only) return { status: 200, body: { events: HISTORY.filter(e => body.only.includes(e.conversation)), cursor: 8 } };
      if (action === 'githubPulls') { await window.hold; return window.refs; }
      if (action === 'gitStatus') return { status: 200, body: { root: '/w', branch: 'main', isDefault: true, defaultBranch: 'main', head: 'abc1234', remote: 'origin', upstream: null, ahead: 0, behind: 0, stamp: 's1', files: [] } };
      if (action === 'gitPr') return { status: 200, body: { root: '/w', remote: 'origin', branch: 'main', local: 'main', gh: 'ok', pr: null } };
      return new Promise(() => {});
    } };
    window.moved = (pull, more = {}) => { const { body } = window.refs; window.refs = { status: 200, body: { ...body, ...more, pulls: [{ ...body.pulls[0], ...pull }] } }; dispatchEvent(new Event('p9-github-seen')); };
  }, { LIST, HISTORY });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  const box = page.locator('[data-slot="chat-dock"] textarea[aria-label="Message composer"]'), list = page.locator('[data-slot="hash-list"]');
  await box.waitFor({ timeout: 15000 });
  await box.fill('#');
  await list.getByText('Card prices', { exact: true }).waitFor();
  await page.evaluate(() => window.moved({ title: 'Card prices keep their cents' }));
  await list.getByText('Card prices keep their cents', { exact: true }).waitFor();
  // Opened again while P9 has not answered: the last answer is there.
  await box.fill('');
  await list.waitFor({ state: 'hidden' });
  await page.evaluate(() => { window.hold = new Promise(done => { window.release = done; }); });
  await box.fill('#');
  await list.getByText('Card prices keep their cents', { exact: true }).waitFor();
  await page.evaluate(() => { window.refs = { status: 502, body: { error: 'gh-error' } }; window.release(); });
  await page.waitForTimeout(200);
  assert.equal(await list.getByText('Card prices keep their cents', { exact: true }).count(), 1, 'a failed read keeps the rows');
  await box.fill('');
  await page.evaluate(() => { window.refs = { status: 200, body: { repo: 'example/shop', age: 0, pulls: [{ number: 21, title: 'Card prices', draft: false, branch: 'prices', author: 'ann', checks: 'PENDING' }] } }; });
  await page.locator('[data-slot="git-menu"]').click();
  await page.locator('[data-git-item="pulls"]').click();
  const prs = refView(page, 'Pull requests');
  await prs.getByText('running · prices · ann').waitFor();
  await page.evaluate(() => window.moved({ checks: 'SUCCESS' }, { age: 180_000, problem: 'gh-limit' }));
  await prs.getByText('passed · prices · ann').waitFor();
  await prs.getByText(/^Read 3 min ago\. GitHub’s limit for this login/).waitFor();
  if (!process.env.GITHUB_ACTIONS) for (const theme of ['light', 'dark']) {
    await page.evaluate((dark) => document.documentElement.classList.toggle('dark', dark), theme === 'dark');
    await page.waitForTimeout(500); // the colours fade
    console.log(`P9_SHOT github-pulls-kept-1440-${theme} ` + (await page.screenshot()).toString('base64'));
  }
  await page.close();
});

test('#N row under the box, hover card, state colours in list and messages, live recolouring without re-parsing, and x removes the right number', { timeout: 120000 }, async (t) => {
  const { openDist, LIST, HISTORY, chunk } = await import('./next-live-shared.mjs');
  const { server, browser } = await openDist(t);
  const projects = [{ id: 'p1', name: 'Card shop', github: { repo: 'example/shop', folder: 'checkout' } }];
  const nowIso = new Date(Date.now() - 2 * 3_600_000).toISOString();
  const initialRefs = {
    repo: 'example/shop', age: 0,
    pulls: [
      { number: 21, title: 'Ready PR', state: 'OPEN', draft: false, branch: 'ready', author: 'ann', checks: 'SUCCESS', mergeable: 'MERGEABLE', opened: nowIso, updated: nowIso },
      { number: 20, title: 'Failing PR', state: 'OPEN', draft: false, branch: 'fail', author: 'bo', checks: 'FAILURE', mergeable: 'MERGEABLE', opened: nowIso, updated: nowIso },
      { number: 19, title: 'Failing draft PR', state: 'OPEN', draft: true, branch: 'draft', author: 'ann', checks: 'FAILURE', mergeable: 'MERGEABLE', opened: nowIso, updated: nowIso },
      { number: 18, title: 'Conflict PR', state: 'OPEN', draft: false, branch: 'conflict', author: 'bo', checks: 'SUCCESS', mergeable: 'CONFLICTING', opened: nowIso, updated: nowIso },
      { number: 17, title: 'Running PR', state: 'OPEN', draft: false, branch: 'run', author: 'ann', checks: 'PENDING', mergeable: 'MERGEABLE', opened: nowIso, updated: nowIso },
    ],
    issues: [
      { number: 7, title: 'Open issue', state: 'OPEN', author: 'ann', opened: nowIso, updated: nowIso },
      { number: 2, title: 'Short issue', state: 'OPEN', author: 'bo', opened: nowIso, updated: nowIso },
    ],
    merged: [
      { number: 15, title: 'Merged PR', state: 'MERGED', draft: false, branch: 'done', author: 'ann', checks: 'SUCCESS', mergeable: 'UNKNOWN', opened: nowIso, updated: nowIso, mergedAt: nowIso },
    ],
    closed: [
      { number: 14, title: 'Closed PR', state: 'CLOSED', draft: false, branch: 'drop', author: 'bo', checks: 'FAILURE', mergeable: 'UNKNOWN', opened: nowIso, updated: nowIso },
    ],
  };
  const msgHistory = [
    ...HISTORY,
    chunk(9, LIST[0].id, 'States: #21 #20 #19 #18 #17 #7 #15 #14'),
  ];
  const pull21 = { repo: 'example/shop', number: 21, kind: 'pull', url: 'https://github.com/example/shop/pull/21', title: 'Ready PR', state: 'OPEN', body: 'Ready.', checks: [{ name: 'Build', state: 'SUCCESS' }], comments: [] };

  for (const phone of [false, true]) {
    const page = await browser.newPage({ viewport: { width: phone ? 390 : 1440, height: 900 }, hasTouch: phone });
    const errors = []; page.on('pageerror', e => errors.push(e.message));
    const say = phone ? 'phone' : 'desktop';
    if (phone) {
      await page.addInitScript(() => { try { sessionStorage.setItem('p9-csrf', 'token'); } catch {} });
      await page.route('**/next/', async (route) => {
        const response = await route.fetch();
        await route.fulfill({ response, body: (await response.text()).replace('</head>', '<meta name="p9-remote"></head>') });
      });
      await page.addInitScript(({ LIST, msgHistory, projects, initialRefs, pull21 }) => {
        window.refs = structuredClone(initialRefs);
        const fetchReal = window.fetch.bind(window);
        window.fetch = (url, init) => {
          const { pathname, searchParams } = new URL(url, location.href);
          if (pathname.startsWith('/_astro/')) return fetchReal(url, init);
          if (/^\/chat\/[^/]+\/github$/.test(pathname)) return Promise.resolve(Response.json(window.refs));
          if (/^\/chat\/[^/]+\/github\/21$/.test(pathname)) return Promise.resolve(Response.json(pull21));
          if (/^\/chat\/[^/]+\/github\/\d+$/.test(pathname)) return Promise.resolve(Response.json({ error: 'github-reference-unavailable' }, { status: 404 }));
          if (pathname === '/chat') return Promise.resolve(Response.json({ conversations: LIST, lists: {} }));
          if (pathname === '/projects') return Promise.resolve(Response.json({ projects }));
          if (pathname === '/chat/events') {
            const only = searchParams.get('only')?.split(',') ?? [];
            return only.length ? Promise.resolve(Response.json({ events: msgHistory.filter(e => only.includes(e.conversation)), cursor: 9 })) : new Promise(() => {});
          }
          return Promise.resolve(Response.json({}));
        };
        window.moveState = (fn) => { fn(window.refs); dispatchEvent(new Event('p9-github-seen')); };
      }, { LIST, msgHistory, projects, initialRefs, pull21 });
    } else await page.addInitScript(({ LIST, msgHistory, projects, initialRefs, pull21 }) => {
      window.refs = structuredClone(initialRefs);
      window.prompts = [];
      window.summaryCalls = [];
      window.p9 = { chat: async (action, body) => {
        if (action === 'list') return { status: 200, body: { conversations: LIST, lists: {} } };
        if (action === 'projects') return { status: 200, body: { projects } };
        if (action === 'events' && body.only) return { status: 200, body: { events: msgHistory.filter(e => body.only.includes(e.conversation)), cursor: 9 } };
        if (action === 'githubPulls') return { status: 200, body: window.refs };
        if (action === 'githubReference' && body.summary) { window.summaryCalls.push(body.number); return { status: 404, body: { error: 'github-reference-unavailable' } }; }
        if (action === 'githubReference' && body.number === 21) return { status: 200, body: pull21 };
        if (action === 'prompt') { window.prompts.push(body); return { status: 202, body: {} }; }
        return new Promise(() => {});
      } };
      window.moveState = (fn) => { fn(window.refs); dispatchEvent(new Event('p9-github-seen')); };
    }, { LIST, msgHistory, projects, initialRefs, pull21 });
    await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
    const box = page.locator('[data-slot="chat-dock"] textarea[aria-label="Message composer"]');
    await box.waitFor({ timeout: 15000 });

    // 1. Message #N links have the exact "anywhere else" colour table (draft is blue, not grey!).
    const msgLink = (n) => page.locator(`[data-msg] [data-github-reference="${n}"]`).first();
    await page.waitForFunction(() => document.querySelector('[data-msg] [data-github-reference="21"]')?.getAttribute('data-pr-tone') === 'green', { timeout: 10000 });
    const expectedMsg = [[21, 'green'], [20, 'red'], [19, 'blue'], [18, 'red'], [17, 'blue'], [7, 'blue'], [15, 'purple'], [14, 'blue']];
    for (const [n, tone] of expectedMsg) {
      assert.equal(await msgLink(n).getAttribute('data-pr-tone'), tone, `${say} message #${n} tone`);
    }
    assert.match(await msgLink(21).getAttribute('aria-label') ?? '', /ready/, 'state in link label');
    assert.match(await msgLink(15).getAttribute('aria-label') ?? '', /merged/, 'merged state in link label');

    // 2. Live recolouring without re-parsing replies: DOM node stays identical (===).
    await page.evaluate(() => { window.__btn20 = document.querySelector('[data-msg] [data-github-reference="20"]'); });
    await page.evaluate(() => window.moveState((r) => { r.pulls.find((p) => p.number === 20).checks = 'SUCCESS'; }));
    await page.waitForFunction(() => document.querySelector('[data-msg] [data-github-reference="20"]')?.getAttribute('data-pr-tone') === 'green', { timeout: 5000 });
    assert.equal(await page.evaluate(() => window.__btn20 === document.querySelector('[data-msg] [data-github-reference="20"]')), true, 'recoloured without re-parsing reply');
    // Restore failing state for screenshots.
    await page.evaluate(() => window.moveState((r) => { r.pulls.find((p) => p.number === 20).checks = 'FAILURE'; }));
    await page.waitForFunction(() => document.querySelector('[data-msg] [data-github-reference="20"]')?.getAttribute('data-pr-tone') === 'red', { timeout: 5000 });

    // 3. # list order (open PRs -> issues -> recently merged) and list colour table (draft is grey even when failing!).
    await box.fill('#');
    const list = page.locator('[data-slot="hash-list"]');
    await list.waitFor();
    const order = await list.locator('[data-ref]').evaluateAll((els) => els.map((e) => [Number(e.dataset.ref), e.dataset.prTone]));
    assert.deepEqual(order, [
      [21, 'green'], [20, 'red'], [19, 'grey'], [18, 'red'], [17, 'blue'],
      [7, 'blue'], [2, 'blue'],
      [15, 'purple'],
    ], `${say} # list order and colours`);
    if (!process.env.GITHUB_ACTIONS) {
      for (const theme of ['dark', 'light']) {
        await page.evaluate((dark) => document.documentElement.classList.toggle('dark', dark), theme === 'dark');
        await page.waitForTimeout(400);
        console.log(`P9_SHOT o577-list-${say}-${theme} ` + (await page.screenshot()).toString('base64'));
      }
      await page.evaluate(() => document.documentElement.classList.add('dark'));
    }

    // 4. Typed existing and missing numbers: row under box shows only existing ones; x removes the shorter number cleanly.
    await box.fill('Check #21 #2 #15 #999');
    const row = page.locator('[data-slot="pr-row"]');
    await row.waitFor({ timeout: 5000 });
    if (phone) {
      await row.locator('[data-slot="pr-more"]').waitFor();
      assert.match(await row.locator('[data-slot="pr-more"]').textContent() ?? '', /#21.*\+2/, 'phone shows first and +2');
      if (!process.env.GITHUB_ACTIONS) {
        for (const theme of ['dark', 'light']) {
          await page.evaluate((dark) => document.documentElement.classList.toggle('dark', dark), theme === 'dark');
          await page.waitForTimeout(400);
          console.log(`P9_SHOT o577-row-${say}-${theme} ` + (await page.screenshot()).toString('base64'));
        }
      }
      await row.locator('[data-slot="pr-more"]').click();
      const pop = page.locator('[data-slot="pr-list"]');
      await pop.waitFor();
      await pop.locator('[data-slot="pr-remove"][aria-label="Remove #2"]').click();
      assert.equal(await box.inputValue(), 'Check #21 #15 #999', 'phone x removes #2 without touching #21');
    } else {
      assert.deepEqual(await row.locator('[data-slot="pr-chip"]').evaluateAll((els) => els.map((e) => Number(e.dataset.githubReference))), [21, 2, 15], 'missing #999 omitted from row');
      // Hover card on a message link and on a row chip (desktop mouse feature).
      await msgLink(21).hover();
      const card = page.locator('[data-slot="link-preview"][data-pr-preview="21"]');
      await card.waitFor({ timeout: 5000 });
      const cardText = await card.innerText();
      assert.match(cardText, /#21\s+Ready PR/);
      assert.match(cardText, /Checks: passed/i);
      assert.match(cardText, /ann/);
      if (!process.env.GITHUB_ACTIONS) {
        for (const theme of ['dark', 'light']) {
          await page.evaluate((dark) => document.documentElement.classList.toggle('dark', dark), theme === 'dark');
          await page.waitForTimeout(400);
          await msgLink(21).hover();
          await card.waitFor({ timeout: 5000 });
          console.log(`P9_SHOT o577-card-${say}-${theme} ` + (await page.screenshot()).toString('base64'));
        }
        await page.evaluate(() => document.documentElement.classList.add('dark'));
      }
      // Hover card on the composer row chip too.
      await row.locator('[data-slot="pr-chip"][data-github-reference="15"]').hover();
      await page.locator('[data-slot="link-preview"][data-pr-preview="15"]').waitFor({ timeout: 5000 });
      // Typing a multi-digit trailing number does not fire summary lookups for intermediate prefixes.
      await page.evaluate(() => { window.summaryCalls = []; });
      await box.fill('Check #1527');
      await page.waitForTimeout(400);
      assert.deepEqual(await page.evaluate(() => window.summaryCalls), [], 'trailing digits wait before lookup');
      await box.fill('Check #21 #2 #15 #999');
      await row.waitFor({ timeout: 5000 });
      // x removes the shorter number without touching the longer one.
      await row.locator('[data-slot="pr-remove"][aria-label="Remove #2"]').click();
      assert.equal(await box.inputValue(), 'Check #21 #15 #999', 'desktop x removes #2 without touching #21');
      // Click chip opens PR view.
      await row.locator('[data-slot="pr-chip"][data-github-reference="21"]').click();
      await refView(page, '#21 Ready PR').waitFor({ timeout: 5000 });
    }
    assert.deepEqual(errors, [], say);
    await page.close();
  }
});

async function openComposerPrPage(t) {
  const { openDist, LIST, HISTORY } = await import('./next-live-shared.mjs');
  const { server, browser } = await openDist(t);
  const projects = [
    { id: 'p1', name: 'Card shop', github: { repo: 'example/shop', folder: 'checkout' } },
    { id: 'p2', name: 'Second repo', github: { repo: 'example/other', folder: 'other' } },
  ];
  const chats = LIST.map((c, i) => (i === 1 ? { ...c, project: 'p2' } : c));
  const nowIso = new Date(Date.now() - 2 * 3_600_000).toISOString();
  const initialRefs = {
    repo: 'example/shop', age: 0,
    pulls: [
      { number: 21, title: 'Ready PR', state: 'OPEN', draft: false, branch: 'ready', author: 'ann', checks: 'SUCCESS', mergeable: 'MERGEABLE', opened: nowIso, updated: nowIso },
      { number: 17, title: 'Open PR', state: 'OPEN', draft: false, branch: 'open', author: 'ann', checks: 'PENDING', mergeable: 'MERGEABLE', opened: nowIso, updated: nowIso },
    ],
    issues: [],
    merged: [
      { number: 15, title: 'Merged PR', state: 'MERGED', draft: false, branch: 'done', author: 'ann', checks: 'SUCCESS', mergeable: 'UNKNOWN', opened: nowIso, updated: nowIso, mergedAt: nowIso },
    ],
    closed: [],
  };
  const otherRefs = {
    repo: 'example/other', age: 0,
    pulls: [{ number: 42, title: 'Right pane PR', state: 'OPEN', draft: false, branch: 'other', author: 'bo', checks: 'SUCCESS', mergeable: 'MERGEABLE', opened: nowIso, updated: nowIso }],
    issues: [], merged: [], closed: [],
  };
  const pull21 = { repo: 'example/shop', number: 21, kind: 'pull', url: 'https://github.com/example/shop/pull/21', title: 'Ready PR', state: 'OPEN', body: 'Ready.', checks: [{ name: 'Build', state: 'SUCCESS' }], comments: [] };
  const pull42 = { repo: 'example/other', number: 42, kind: 'pull', url: 'https://github.com/example/other/pull/42', title: 'Right pane PR', state: 'OPEN', body: 'Other.', checks: [{ name: 'Build', state: 'SUCCESS' }], comments: [] };
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(({ chats, HISTORY, projects, initialRefs, otherRefs, pull21, pull42 }) => {
    const rightId = chats[1]?.id;
    window.p9 = { chat: async (action, body) => {
      if (action === 'list') return { status: 200, body: { conversations: chats, lists: {} } };
      if (action === 'projects') return { status: 200, body: { projects } };
      if (action === 'events' && body.only) return { status: 200, body: { events: HISTORY.filter(e => body.only.includes(e.conversation)), cursor: 9 } };
      if (action === 'githubPulls') return { status: 200, body: body.id === rightId ? otherRefs : initialRefs };
      if (action === 'githubReference' && body.summary) return { status: 404, body: { error: 'github-reference-unavailable' } };
      if (action === 'githubReference' && body.number === 21 && body.id !== rightId) return { status: 200, body: pull21 };
      if (action === 'githubReference' && body.number === 42 && body.id === rightId) return { status: 200, body: pull42 };
      return new Promise(() => {});
    } };
  }, { chats, HISTORY, projects, initialRefs, otherRefs, pull21, pull42 });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  const box = page.locator('[data-slot="chat-dock"] textarea[aria-label="Message composer"]');
  await box.waitFor({ timeout: 15000 });
  return { page, box, errors };
}

test('#N in the message box is coloured for an existing PR and clicking it opens the PR view without changing the draft', { timeout: 90000 }, async (t) => {
  const { page, box, errors } = await openComposerPrPage(t);
  const draft = 'Look at #21 and #17 and #999 please';
  await box.fill(draft);
  const mark21 = page.locator('[data-slot="composer-marks"] [data-slot="pr-mark"][data-mark-click="21"]');
  await mark21.waitFor({ timeout: 5000 });
  assert.equal(await page.locator('[data-slot="composer-marks"] [data-slot="pr-mark"]').count(), 2, 'only existing PRs are marked, not #999');
  const [boxColor, markColor] = await page.evaluate(() => {
    const ta = document.querySelector('[data-slot="chat-dock"] textarea[aria-label="Message composer"]');
    const mk = document.querySelector('[data-slot="composer-marks"] [data-slot="pr-mark"][data-mark-click="21"]');
    return [getComputedStyle(ta).color, getComputedStyle(mk).color];
  });
  assert.notEqual(markColor, boxColor, '#21 is link-coloured, distinct from plain text');

  // Capture dark and light screenshots of the composer with highlighted #N links.
  if (!process.env.GITHUB_ACTIONS) {
    for (const theme of ['dark', 'light']) {
      await page.evaluate((dark) => document.documentElement.classList.toggle('dark', dark), theme === 'dark');
      await page.waitForTimeout(300);
      console.log(`P9_SHOT o621-composer-pr-link-${theme} ` + (await page.screenshot()).toString('base64'));
    }
    await page.evaluate(() => document.documentElement.classList.add('dark'));
  }

  // Clicking directly on #21 opens the PR view and leaves the draft unchanged.
  const rect = await mark21.boundingBox();
  assert.ok(rect && rect.width > 0 && rect.height > 0, '#21 mark has layout geometry');
  await page.mouse.click(rect.x + rect.width / 2, rect.y + rect.height / 2);
  const dialog = refView(page, '#21 Ready PR');
  await dialog.waitFor({ timeout: 5000 });
  assert.equal(await box.inputValue(), draft, 'draft is unchanged after opening PR view');
  await putAway(page, dialog);

  // Double-clicking #21 selects it and does not open the PR view.
  await page.mouse.dblclick(rect.x + rect.width / 2, rect.y + rect.height / 2);
  await page.waitForTimeout(300);
  assert.equal(await page.locator('[data-slot="github-reference"]').count(), 0, 'double-clicking #21 does not open PR view');
  const dblSelected = await box.evaluate((el) => el.value.slice(el.selectionStart, el.selectionEnd));
  assert.ok(dblSelected.includes('21'), `double-clicking selected 21, got ${JSON.stringify(dblSelected)}`);

  // Dragging across #21 selects text and does not open the PR view.
  await page.mouse.move(rect.x - 10, rect.y + rect.height / 2);
  await page.mouse.down();
  await page.mouse.move(rect.x + rect.width + 20, rect.y + rect.height / 2, { steps: 5 });
  await page.mouse.up();
  await page.waitForTimeout(300);
  assert.equal(await page.locator('[data-slot="github-reference"]').count(), 0, 'dragging across #21 does not open PR view');
  const selected = await box.evaluate((el) => el.value.slice(el.selectionStart, el.selectionEnd));
  assert.ok(selected.includes('#21'), `dragging selected text containing #21, got ${JSON.stringify(selected)}`);

  // Split view: clicking #42 in the right pane opens that pane's own PR view, not the left pane's.
  await page.locator('[data-slot="sidebar-footer-split"]').click();
  const paneBox = page.locator('[data-slot="split-pane"] textarea[aria-label="Message composer"]');
  await paneBox.waitFor({ timeout: 5000 });
  await paneBox.fill('See #42 in right pane');
  const paneMark = page.locator('[data-slot="split-pane"] [data-slot="composer-marks"] [data-slot="pr-mark"][data-mark-click="42"]');
  await paneMark.waitFor({ timeout: 5000 });
  const paneRect = await paneMark.boundingBox();
  assert.ok(paneRect && paneRect.width > 0, 'right pane #42 mark has layout geometry');
  await page.mouse.click(paneRect.x + paneRect.width / 2, paneRect.y + paneRect.height / 2);
  await refView(page, '#42 Right pane PR').waitFor({ timeout: 5000 });
  assert.equal(await page.locator('[data-slot="github-reference"]').count(), 1, 'only the right pane PR view opened');
  assert.equal(await paneBox.inputValue(), 'See #42 in right pane', 'right pane draft unchanged');
  assert.deepEqual(errors, []);
  await page.close();
});

test('clicking anywhere else in a draft with #N only moves the cursor and does not open the PR view', { timeout: 90000 }, async (t) => {
  const { page, box, errors } = await openComposerPrPage(t);
  const draft = 'Look at #21 and #999 please';
  await box.fill(draft);
  const mark21 = page.locator('[data-slot="composer-marks"] [data-slot="pr-mark"][data-mark-click="21"]');
  await mark21.waitFor({ timeout: 5000 });

  const taRect = await box.boundingBox();
  const markRect = await mark21.boundingBox();
  assert.ok(taRect && markRect, 'textarea and mark have bounding boxes');

  // Click near the start ("Look") before #21.
  await page.mouse.click(taRect.x + 12, markRect.y + markRect.height / 2);
  await page.waitForTimeout(200);
  assert.equal(await page.locator('[data-slot="github-reference"]').count(), 0, 'clicking before #21 does not open PR view');
  const startPos = await box.evaluate((el) => [el.selectionStart, el.selectionEnd]);
  assert.equal(startPos[0], startPos[1], 'cursor is collapsed');
  assert.ok(startPos[0] >= 0 && startPos[0] <= 5, `cursor moved to start of draft, got ${startPos[0]}`);

  // Click to the right of #21 (on "please" / end of line).
  await page.mouse.click(taRect.x + taRect.width - 20, markRect.y + markRect.height / 2);
  await page.waitForTimeout(200);
  assert.equal(await page.locator('[data-slot="github-reference"]').count(), 0, 'clicking after #21 does not open PR view');
  const endPos = await box.evaluate((el) => [el.selectionStart, el.selectionEnd]);
  assert.equal(endPos[0], endPos[1], 'cursor is collapsed');
  assert.equal(endPos[0], draft.length, 'cursor moved to end of draft');
  assert.equal(await box.inputValue(), draft, 'draft unchanged');

  // Typing still works normally after clicking.
  await page.keyboard.type('!');
  assert.equal(await box.inputValue(), draft + '!');
  assert.deepEqual(errors, []);
  await page.close();
});

test('git.reference() lists conflicting files against the base commit GitHub names, without touching the working tree', async (t) => {
  const { execFileSync } = await import('node:child_process');
  const dir = await mkdtemp(path.join(tmpdir(), 'p9-conflict-tree-'));
  const bin = await mkdtemp(path.join(tmpdir(), 'p9-conflict-gh-'));
  const saved = process.env.PATH;
  process.env.PATH = bin + path.delimiter + saved;
  t.after(async () => { process.env.PATH = saved; await rm(dir, { recursive: true, force: true }); await rm(bin, { recursive: true, force: true }); });
  const g = (...a) => execFileSync('git', a, { cwd: dir, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 'A', GIT_AUTHOR_EMAIL: 'a@b', GIT_COMMITTER_NAME: 'A', GIT_COMMITTER_EMAIL: 'a@b' } }).trim();
  g('init', '-b', 'main');
  await writeFile(path.join(dir, 'a.txt'), 'base-a\n');
  await writeFile(path.join(dir, 'b.txt'), 'base-b\n');
  // 52 more files that only #52 and its base change.
  const many = async (word) => { await mkdir(path.join(dir, 'm'), { recursive: true }); for (let i = 0; i < 52; i++) await writeFile(path.join(dir, 'm', `f-${i}.txt`), word + '\n'); g('add', '.'); g('commit', '-m', word); return g('rev-parse', 'HEAD'); };
  await many('base');
  g('checkout', '-b', 'feat');
  await writeFile(path.join(dir, 'a.txt'), 'feat-a\n');
  await writeFile(path.join(dir, 'b.txt'), 'feat-b\n');
  g('add', '.'); g('commit', '-m', 'feat');
  const featSha = g('rev-parse', 'HEAD');
  g('checkout', 'main');
  await writeFile(path.join(dir, 'a.txt'), 'main-a\n');
  g('add', '.'); g('commit', '-m', 'main');
  // The base moved on GitHub (another pull request merged): this checkout has the commit, but its main is still behind it,
  // and only the newer commit conflicts in b.txt.
  g('checkout', '--detach');
  await writeFile(path.join(dir, 'b.txt'), 'main-b\n');
  g('add', '.'); g('commit', '-m', 'main moved');
  const baseSha = g('rev-parse', 'HEAD');
  g('checkout', 'main');
  g('checkout', '--detach'); const manyHead = await many('theirs');
  g('checkout', '--detach', 'main'); const manyBase = await many('ours');
  g('checkout', 'main');
  // #50: the base commit is here. #51: it is not (nothing fetched it yet). #52: more files conflict than are listed.
  // #53: neither commit is here, so fetching the base would not be enough.
  const responses = {};
  for (const [n, base, head = featSha] of [[50, baseSha], [51, 'f'.repeat(40)], [52, manyBase, manyHead], [53, 'f'.repeat(40), 'e'.repeat(40)]]) Object.assign(responses, {
    [`repos/example/shop/issues/${n}`]: { title: 'Conflicting PR', state: 'open', body: 'Body', pull_request: {}, comments: 0, user: { login: 'ann' } },
    [`repos/example/shop/issues/${n}/comments?per_page=30`]: [],
    [`repos/example/shop/pulls/${n}`]: { head: { ref: 'feat' }, additions: 2, deletions: 2, changed_files: 2 },
    [`repos/example/shop/pulls/${n}/comments?per_page=30&sort=created&direction=desc`]: [],
    [`repos/example/shop/pulls/${n}/commits?per_page=100`]: [],
    [`graphql k=${n}`]: { data: { repository: { squashMergeAllowed: true, pullRequest: {
      id: 'PR_' + n, state: 'OPEN', isDraft: false, mergeable: 'CONFLICTING', mergeStateStatus: 'DIRTY', headRefOid: head, baseRefOid: base, baseRefName: 'main',
      commits: { nodes: [{ commit: { statusCheckRollup: { state: 'SUCCESS', contexts: { nodes: [] } } } }] },
    } } } },
  });
  await writeFile(path.join(bin, 'gh'), `#!/usr/bin/env node
const args = process.argv.slice(5);
const r = ${JSON.stringify(responses)};
const key = args[0] === 'graphql' ? 'graphql ' + args.find((a) => a.startsWith('k=')) : args[0];
if (!Object.hasOwn(r, key)) process.exit(1);
console.log(JSON.stringify(r[key]));`, { mode: 0o755 });
  const id = randomUUID();
  const git = createGit({ link: { row: (c) => c === id ? { id } : null, githubOf: () => ({ repo: 'example/shop', folder: 'checkout' }), gitCheckout: async () => dir } });
  const pr = await git.reference(id, '50');
  assert.equal(pr.status, 200);
  assert.deepEqual(pr.conflictFiles, ['a.txt', 'b.txt'], 'against the commit GitHub names, not the older local main');
  assert.equal('conflictFilesCut' in pr, false);
  assert.equal('conflictBaseMissing' in pr, false);
  const cut = await git.reference(id, '52');
  assert.equal(cut.conflictFiles.length, 50, 'the first 50 of 52');
  assert.equal(cut.conflictFilesCut, true, 'and the answer says the list is cut');
  const far = await git.reference(id, '51');
  assert.equal(far.status, 200);
  assert.equal(far.mergeable, 'CONFLICTING');
  assert.equal('conflictFiles' in far, false, 'no list, rather than one made from an older base, when the base commit is not here');
  assert.equal(far.conflictBaseMissing, true, 'and the answer says that is why (O644)');
  const gone = await git.reference(id, '53');
  assert.deepEqual([gone.status, 'conflictFiles' in gone, 'conflictBaseMissing' in gone], [200, false, false], 'no list and no reason given when the head is not here either');
  assert.equal(g('status', '--porcelain'), '', 'working tree stays untouched');
  assert.equal(g('rev-parse', '--abbrev-ref', 'HEAD'), 'main');
});

test('PR view: colours, Artifacts 0, status header, conflict files, Capcom fallback, and Fix findings bullets + inline list (desktop and phone)', { timeout: 120000 }, async (t) => {
  const { openDist, LIST, HISTORY, chunk } = await import('./next-live-shared.mjs');
  const { server, browser } = await openDist(t);
  const history = [...HISTORY, chunk(9, LIST[0].id, 'Inspect #41 #42 #43 #44 #45 #46 #47 #48 #49 #50 #51 #52 #53 #54 #55 #56 #57.')];
  const HEAD = 'a'.repeat(40);
  const reviewFindings = (items) => 'Review round 1\n\n```json\n' + JSON.stringify({ findings: items }) + '\n```';
  const PRS = {
    // #41: Ready PR (green badge, passing checks, Ready to merge, ahead/up-to-date from GithubManage, Artifacts 0, bulleted fixed findings -> 0 open).
    41: {
      title: 'Ready PR with settled bulleted findings', state: 'OPEN', draft: false, checksState: 'SUCCESS', mergeable: 'MERGEABLE', mergeState: 'CLEAN',
      checks: [{ name: 'linux', state: 'SUCCESS', url: null, seconds: 12 }, { name: 'quick', state: 'SUCCESS', url: null, seconds: 4 }],
      comments: [
        { id: 1, author: 'reviewer', association: 'OWNER', at: '2026-12-24T10:00:24Z', body: reviewFindings([
          { n: 1, file: 'a.mjs', summary: 'Fix ask state' },
          { n: 2, file: 'b.mjs', summary: 'Withdraw nested asks' },
          { n: 3, file: 'c.mjs', summary: 'Scroll asks list' },
          { n: 4, file: 'd.mjs', summary: 'Handle empty queue' },
        ]) },
        { id: 2, author: 'builder', association: 'OWNER', at: '2026-12-24T10:00:25Z', body: 'Round 1 findings, all fixed:\n\n- 1 fixed: ask state\n- 2 fixed: nested asks\n* 3 fixed: scroll\n- 4 fixed: empty queue' },
      ],
      manage: { ahead: 3, behind: 0, conflicts: false },
      review: { chat: { id: 'c-worker', title: 'Worker chat', archived: false }, how: 'worker' },
    },
    // #42: Conflicting PR with open findings (red badge, conflict files, Capcom fallback, open findings listed next to Fix findings; "1. fixed" must NOT settle #1).
    42: {
      title: 'Conflicting PR with open findings', state: 'OPEN', draft: false, checksState: 'FAILURE', mergeable: 'CONFLICTING', mergeState: 'DIRTY',
      conflictFiles: ['apps/server/chat.mjs', 'apps/web/src/next/NextApp.tsx'],
      checks: [{ name: 'linux', state: 'FAILURE', url: null, seconds: 10 }, { name: 'quick', state: 'SUCCESS', url: null, seconds: 3 }],
      comments: [
        { id: 10, author: 'reviewer', association: 'OWNER', at: '2026-12-24T11:00:00Z', body: reviewFindings([
          { n: 1, file: 'apps/server/chat.mjs', summary: 'Guard null folder on resume' },
          { n: 2, file: 'apps/web/src/next/NextApp.tsx', summary: 'Avoid duplicate key warning' },
        ]) },
        { id: 11, author: 'builder', association: 'OWNER', at: '2026-12-24T11:05:00Z', body: '1. fixed should not count as settled' },
      ],
      manage: { ahead: 2, behind: 5, conflicts: true },
      review: { chat: { id: 'c-capcom', title: 'Capcom', archived: false }, how: 'fallback' },
    },
    43: { title: 'Draft PR', state: 'OPEN', draft: true, checksState: 'FAILURE', mergeable: 'MERGEABLE', mergeState: 'DRAFT', checks: [], comments: [], manage: { ahead: 1, behind: 0, conflicts: false }, review: { chat: null, how: null } },
    44: { title: 'Merged PR', state: 'MERGED', draft: false, checksState: 'SUCCESS', mergeable: null, mergeState: null, checks: [], comments: [], manage: { ahead: 0, behind: 0, conflicts: false }, review: { chat: null, how: null } },
    45: { title: 'Blocked passing PR', state: 'OPEN', draft: false, checksState: 'SUCCESS', mergeable: 'MERGEABLE', mergeState: 'BLOCKED', checks: [{ name: 'linux', state: 'SUCCESS', url: null, seconds: 8 }], comments: [], manage: { ahead: 1, behind: 0, conflicts: false }, review: { chat: null, how: null } },
    // #47: GitHub calls a PR whose checks still run BLOCKED; the header says what it waits on.
    47: { title: 'Blocked PR with checks running', state: 'OPEN', draft: false, checksState: 'PENDING', mergeable: 'MERGEABLE', mergeState: 'BLOCKED', checks: [{ name: 'linux', state: 'PENDING', url: null, seconds: null }], comments: [], manage: { ahead: 1, behind: 0, conflicts: false }, review: { chat: null, how: null } },
    // #48: many conflict files stay in a list that scrolls, so the tabs keep their room.
    48: { title: 'PR with many conflict files', state: 'OPEN', draft: false, checksState: 'SUCCESS', mergeable: 'CONFLICTING', mergeState: 'DIRTY', conflictFiles: Array.from({ length: 40 }, (_, i) => `apps/web/src/next/a-long-folder-name/file-${i}.tsx`), checks: [], comments: [], manage: { ahead: 1, behind: 3, conflicts: true }, review: { chat: null, how: null } },
    // #51: the read has only the first 50 conflict files. #52: a review whose findings name long files, and a long comment.
    51: { title: 'PR with more conflict files than are listed', state: 'OPEN', draft: false, checksState: 'SUCCESS', mergeable: 'CONFLICTING', mergeState: 'DIRTY', conflictFiles: Array.from({ length: 50 }, (_, i) => `src/file-${i}.tsx`), conflictFilesCut: true, checks: [],
      // With open findings and a stand-in chat too: the most there is above the tabs.
      comments: [{ id: 30, author: 'reviewer', association: 'OWNER', at: '2026-12-24T13:00:00Z', body: reviewFindings([{ n: 1, file: 'src/file-0.tsx', summary: 'Keep both sides' }, { n: 2, file: 'src/file-1.tsx', summary: 'Read the base again' }]) }],
      manage: { ahead: 1, behind: 3, conflicts: true }, review: { chat: { id: 'c-capcom', title: 'Capcom', archived: false }, how: 'fallback' } },
    52: {
      title: 'PR with long comments', state: 'OPEN', draft: false, checksState: 'SUCCESS', mergeable: 'MERGEABLE', mergeState: 'CLEAN', checks: [],
      comments: [
        { id: 20, author: 'reviewer', association: 'OWNER', at: '2026-12-24T12:00:00Z', body: reviewFindings([
          { n: 1, file: 'apps/web/src/next/github-reference-dialog.tsx:505', summary: 'The status line reads the checks again on every render, so a slow read shows the old count for a moment before the new one.' },
          { n: 2, file: 'apps/server/a-long-folder-name/another-long-folder/pull-request-manage.mjs:1170', summary: 'Refuse the update when the base moved.' },
          { n: 3, file: 'apps/web/src/next/a-file-name-too-long-for-a-phone-row.test.tsx:1234', summary: 'Keep the line.' },
        ]) },
        { id: 21, author: 'builder', association: 'OWNER', at: '2026-12-24T12:05:00Z', body: 'A long comment that has to wrap on a phone: the fix keeps both sides of the conflict, reads the base commit GitHub names instead of the local one, and leaves the working tree alone, so nothing a person was typing is lost.' },
      ],
      manage: { ahead: 1, behind: 0, conflicts: false }, review: { chat: null, how: null },
    },
    // #49: behind its base, said once (the count). #50: checks that could not be read are not called "No checks".
    49: { title: 'PR GitHub calls behind', state: 'OPEN', draft: false, checksState: 'SUCCESS', mergeable: 'MERGEABLE', mergeState: 'BEHIND', checks: [{ name: 'linux', state: 'SUCCESS', url: null, seconds: 6 }], comments: [], manage: { ahead: 2, behind: 2, conflicts: false }, review: { chat: null, how: null } },
    50: { title: 'PR with unread checks', state: 'OPEN', draft: false, checksState: null, mergeable: 'MERGEABLE', mergeState: 'UNKNOWN', checks: null, comments: [], manage: { ahead: 1, behind: 0, conflicts: false }, review: { chat: null, how: null } },
    // #53: conflicts, and no list because the base commit is not in the folder yet: one line says so. #54: no list for another reason: no line.
    53: { title: 'PR whose base is not fetched', state: 'OPEN', draft: false, checksState: 'SUCCESS', mergeable: 'CONFLICTING', mergeState: 'DIRTY', conflictBaseMissing: true, checks: [], comments: [], manage: { ahead: 1, behind: 3, conflicts: true }, review: { chat: null, how: null } },
    54: { title: 'PR with conflicts and no list', state: 'OPEN', draft: false, checksState: 'SUCCESS', mergeable: 'CONFLICTING', mergeState: 'DIRTY', checks: [], comments: [], manage: { ahead: 1, behind: 3, conflicts: true }, review: { chat: null, how: null } },
    // #55: a failed check. #56: closed without merging. #57: no checks at all.
    55: { title: 'PR with a failed check', state: 'OPEN', draft: false, checksState: 'FAILURE', mergeable: 'MERGEABLE', mergeState: 'BLOCKED', checks: [{ name: 'linux', state: 'FAILURE', url: null, seconds: 6 }], comments: [], manage: { ahead: 1, behind: 0, conflicts: false }, review: { chat: null, how: null } },
    56: { title: 'Closed PR', state: 'CLOSED', draft: false, checksState: 'SUCCESS', mergeable: null, mergeState: null, checks: [], comments: [], manage: { ahead: 1, behind: 0, conflicts: false }, review: { chat: null, how: null } },
    57: { title: 'PR with no checks', state: 'OPEN', draft: false, checksState: null, mergeable: 'MERGEABLE', mergeState: 'CLEAN', checks: [], comments: [], manage: { ahead: 1, behind: 0, conflicts: false }, review: { chat: null, how: null } },
    46: { title: 'Clean PR behind base', state: 'OPEN', draft: false, checksState: 'SUCCESS', mergeable: 'MERGEABLE', mergeState: 'CLEAN', checks: [{ name: 'linux', state: 'SUCCESS', url: null, seconds: 6 }], comments: [], manage: { ahead: 2, behind: 1, conflicts: false }, review: { chat: null, how: null } },
  };
  const offTone = []; // read for every pull request before it is judged
  for (const [label, viewport] of [['desktop', { width: 1280, height: 820 }], ['phone', { width: 390, height: 844 }]]) {
    const page = await browser.newPage({ viewport, hasTouch: label === 'phone' });
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.addInitScript(({ LIST, history, HEAD, PRS }) => {
      window.p9 = { version: '0.1.10', chat: async (action, body) => {
        if (action === 'list') return { status: 200, body: { conversations: LIST, lists: {} } };
        if (action === 'newChatDefaults') return { status: 200, body: {} };
        if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: 'Card shop', github: { repo: 'example/shop', folder: 'checkout' } }] } };
        if (action === 'events' && body.only) return { status: 200, body: { events: history.filter((e) => body.only.includes(e.conversation)), cursor: 10 } };
        if (action === 'githubArtifacts') return { status: 200, body: { repo: 'example/shop', artifacts: [] } };
        const p = PRS[body.number];
        if (action === 'githubReview' && p) return { status: 200, body: { repo: 'example/shop', number: body.number, account: 'sam', author: 'ann', mine: false, state: p.state, draft: p.draft, head: HEAD, chat: p.review.chat, how: p.review.how, choices: [], reviewed: null, merge: 'me', auto: { on: false, stale: false, offered: false, why: 'repo', ended: false } } };
        if (action === 'githubManage' && p) return { status: 200, body: { repo: 'example/shop', number: body.number, account: 'sam', state: p.state, draft: p.draft, head: HEAD, author: 'ann', base: 'main', ahead: p.manage.ahead, behind: p.manage.behind, conflicts: p.manage.conflicts, labels: [], assignees: [], reviewers: [], teams: [], choices: { labels: [], people: [] }, can: { triage: false, edit: false, close: false, reopen: false, branch: false }, chat: p.review.chat, text: 'Carry on' } };
        if (action === 'githubChecks' && p) return { status: 200, body: { repo: 'example/shop', head: HEAD, checks: p.checks ?? [], total: p.checks?.length ?? 0, canRerun: false } };
        if (action === 'githubReference' && !body.kept && p) return { status: 200, body: { repo: 'example/shop', number: body.number, kind: 'pull', url: `https://github.com/example/shop/pull/${body.number}`, branch: 'feat', base: 'main', body: 'PR overview details.', head: HEAD, author: 'ann', commentsIncomplete: false, ...p } };
        if (action === 'githubReference' && body.kept) return { status: 404, body: { error: 'not-kept' } };
        return new Promise(() => {});
      } };
    }, { LIST, history, HEAD, PRS });
    await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
    // #41: green badge, Artifacts 0, Ready to merge, 3 ahead · up to date with main, 0 open findings (bulleted replies settled all 4).
    await page.getByRole('button', { name: linkName(41) }).first().click({ timeout: 15000 });
    let dialog = refView(page, '#41 Ready PR with settled bulleted findings');
    await dialog.locator('[data-slot="pr-status-branch"]').waitFor();
    assert.equal(await dialog.locator('[data-slot="pr-state"]').getAttribute('data-pr-tone'), 'green');
    assert.equal(await dialog.getByRole('tab', { name: /^Artifacts/ }).textContent(), 'Artifacts0');
    assert.equal(await dialog.locator('[data-slot="pr-status-checks"]').textContent(), 'Checks passing (2/2)');
    assert.equal(await dialog.locator('[data-slot="pr-status-ready"]').textContent(), 'Ready to merge');
    assert.equal(await dialog.locator('[data-slot="pr-status-branch"]').textContent(), '3 ahead · up to date with main');
    await dialog.getByRole('button', { name: 'Continue…' }).waitFor();
    assert.equal(await dialog.locator('[data-slot="pr-behind"]').count(), 0, 'up to date is said once, in the header');
    assert.equal(await dialog.locator('[data-slot="pr-fix"]').count(), 0, 'bulleted fixed lines settle all 4 findings');
    assert.equal(await dialog.locator('[data-slot="pr-open-findings"]').count(), 0);
    if (!process.env.GITHUB_ACTIONS) { await page.waitForTimeout(300); console.log(`P9_SHOT pr-view-ready-${label}-dark ` + (await page.screenshot()).toString('base64')); }
    await putAway(page, dialog);

    // Phone: each button above the tabs, and the unseen rim around it that takes taps (measured from inside its border).
    const taps = () => dialog.evaluate((d) => [...d.querySelectorAll('[data-slot=pr-status] button, [data-slot=pr-conflicts] button, [data-slot=pr-actions] button, [data-slot=pr-chat] button, [data-slot=pr-verdicts] button, [data-slot=pr-manage] button')].map((b) => {
      const r = b.getBoundingClientRect(), a = getComputedStyle(b, '::after'), rim = a.position === 'absolute', px = (v) => rim ? parseFloat(v) || 0 : 0;
      const tap = [r.left + b.clientLeft + px(a.left), r.top + b.clientTop + px(a.top), r.right - b.clientLeft - px(a.right), r.bottom - b.clientTop - px(a.bottom)];
      const hit = b.disabled || document.elementFromPoint((r.left + r.right) / 2, tap[1] + 1)?.closest('button') === b;
      return { name: b.textContent, row: b.parentElement.closest('[data-slot]:not([data-slot=button])')?.getAttribute('data-slot'), h: r.height, tap, rim, hit };
    }));
    const rims = (top, say) => {
      assert.deepEqual(top.filter((b) => !b.rim || !b.hit || b.tap[3] - b.tap[1] < b.h + 7.5 || b.tap[2] - b.tap[0] < 7.5).map((b) => `${b.name} ${b.rim} ${b.hit} ${b.h} ${b.tap[3] - b.tap[1]}`), [], `${say}: every button above the tabs has a 4 px rim that takes taps`);
      const over = [];
      for (const a of top) for (const b of top) if (a !== b && Math.min(a.tap[2], b.tap[2]) - Math.max(a.tap[0], b.tap[0]) > 0.5 && Math.min(a.tap[3], b.tap[3]) - Math.max(a.tap[1], b.tap[1]) > 0.5) over.push(`${a.name} / ${b.name}`);
      assert.deepEqual(over, [], `${say}: no tap area overlaps a neighbour's`);
    };

    // #42: red badge, conflict files, Capcom fallback, 2 open findings shown inline ("1. fixed" did not settle #1).
    await page.getByRole('button', { name: linkName(42) }).first().click();
    dialog = refView(page, '#42 Conflicting PR with open findings');
    await dialog.locator('[data-slot="pr-conflicts"]').waitFor();
    assert.equal(await dialog.locator('[data-slot="pr-state"]').getAttribute('data-pr-tone'), 'red');
    assert.match(await dialog.locator('[data-slot="pr-conflicts"]').textContent() ?? '', /Resolve 2 conflicts:.*apps\/server\/chat\.mjs.*apps\/web\/src\/next\/NextApp\.tsx/);
    assert.equal(await dialog.locator('[data-slot="pr-status-branch"]').textContent(), '2 ahead, 5 behind main');
    await dialog.locator('[data-slot="pr-chat-fallback"]').waitFor();
    assert.match(await dialog.locator('[data-slot="pr-chat"]').textContent() ?? '', /Fallback chat.*Capcom.*\(PR chat not found\)/);
    assert.equal(await dialog.locator('[data-slot="pr-fix"]').textContent(), 'Fix findings (2)');
    const openList = await dialog.locator('[data-slot="pr-open-findings"]').textContent();
    assert.match(openList ?? '', /Guard null folder on resume/);
    assert.match(openList ?? '', /Avoid duplicate key warning/);
    await dialog.getByRole('button', { name: 'Continue…' }).waitFor();
    await dialog.getByRole('button', { name: 'Approve' }).waitFor();
    await dialog.getByRole('button', { name: 'Work on PR' }).waitFor();
    await dialog.getByRole('button', { name: 'Fix findings (2)' }).waitFor();
    if (label === 'phone') {
      // The view grows as it opens: measure once that has ended.
      await dialog.evaluate((d) => Promise.all(d.getAnimations({ subtree: true }).map((x) => x.finished.catch(() => {}))));
      const top = await taps();
      const rows = ['pr-actions', 'pr-verdicts', 'pr-manage'], big = top.filter((b) => rows.includes(b.row));
      assert.deepEqual(big.map((b) => b.name), ['Open on GitHub', 'Work on PR', 'Explain this PR', 'Ask a question', 'Fix findings (2)', 'Approve', 'Request changes', 'Ask', 'Continue…', 'Manage']);
      assert.deepEqual(top.filter((b) => b.h > 28).map((b) => `${b.name} ${b.h}`), [], 'no button above the tabs is taller than the desktop\'s 28 px');
      assert.deepEqual(big.filter((b) => b.h !== 28 || b.tap[3] - b.tap[1] < 35.5 || !b.hit).map((b) => `${b.name} ${b.h} ${b.tap[3] - b.tap[1]} ${b.hit}`), [], 'each is 28 px high with a tap area of 36 px or more that reaches it');
      rims(top, '#42');
    }
    if (!process.env.GITHUB_ACTIONS) { await page.waitForTimeout(300); console.log(`P9_SHOT pr-view-conflicts-findings-${label}-dark ` + (await page.screenshot()).toString('base64')); }
    await putAway(page, dialog);

    // #48: of 40 conflict files three show, then a count line that opens the rest in place; the tab's content keeps its room.
    await page.getByRole('button', { name: linkName(48) }).first().click();
    dialog = refView(page, '#48 PR with many conflict files');
    const list = dialog.locator('[data-slot="pr-conflicts"]'), roomy = async (say) => {
      // The view scrolls as one, its header with it: at its end the tab's content is inside it.
      const [panel, end] = await dialog.evaluate((d) => {
        const v = d.querySelector('[data-slot="pr-scroll"]'), was = v.scrollTop; v.scrollTop = v.scrollHeight;
        const p = d.querySelector('[role="tabpanel"]').getBoundingClientRect(); v.scrollTop = was;
        return [{ height: p.height, bottom: p.bottom }, d.getBoundingClientRect().bottom];
      });
      assert.ok(panel.height >= 120 && panel.bottom <= end + 1, `${label}, ${say}: the tab's content is ${panel.height}px high and ends at ${panel.bottom}, in a view that ends at ${end}`);
    };
    await list.getByRole('button', { name: 'and 37 more' }).waitFor();
    await dialog.getByText('PR overview details.').waitFor();
    await dialog.getByRole('button', { name: 'Manage' }).waitFor();
    if (label === 'phone') rims(await taps(), '#48 closed');
    assert.match(await list.textContent() ?? '', /^Resolve 40 conflicts:.*file-0\.tsx.*file-2\.tsx\s*and 37 more$/);
    assert.equal(await list.getByText('file-3.tsx').count(), 0);
    assert.equal(await list.getByRole('button').getAttribute('aria-expanded'), 'false');
    assert.ok((await list.boundingBox()).height <= 120, `${label}: the closed conflict list is ${(await list.boundingBox()).height}px high`);
    await roomy('closed');
    if (!process.env.GITHUB_ACTIONS) { await page.waitForTimeout(300); console.log(`P9_SHOT pr-view-many-conflicts-${label}-dark ` + (await page.screenshot()).toString('base64')); }
    await list.getByRole('button', { name: 'and 37 more' }).click();
    await list.getByRole('button', { name: 'Show fewer' }).waitFor();
    await list.getByText('file-39.tsx').waitFor({ state: 'attached' });
    assert.equal(await list.getByRole('button').getAttribute('aria-expanded'), 'true');
    assert.ok(await list.getByRole('button', { name: 'Show fewer' }).isVisible(), 'Show fewer stays in view below the open list');
    await roomy('open');
    assert.deepEqual(await dialog.locator('[data-slot="dialog-header"]').evaluate((h) => [h.scrollHeight - h.clientHeight, h.scrollWidth - h.clientWidth]), [0, 0], 'with room for it, the open list does not make the header scroll');
    if (label === 'phone') assert.equal(await dialog.evaluate((d) => { const box = d.querySelector('[data-slot="pr-scroll"]') ?? d; return box.scrollHeight - box.clientHeight; }), 0, `${label}: nor the view`);
    if (label === 'phone') rims(await taps(), '#48 open');
    if (!process.env.GITHUB_ACTIONS) { await page.waitForTimeout(300); console.log(`P9_SHOT pr-view-many-conflicts-open-${label}-dark ` + (await page.screenshot()).toString('base64')); }
    // By keyboard the count line keeps the focus as it closes and opens the list, so the next Tab goes on from it.
    const focused = () => page.evaluate(() => document.activeElement?.textContent);
    await list.getByRole('button', { name: 'Show fewer' }).focus();
    await page.keyboard.press('Enter');
    await list.getByRole('button', { name: 'and 37 more' }).waitFor();
    assert.equal(await list.getByText('file-39.tsx').count(), 0);
    assert.equal(await focused(), 'and 37 more', 'closing the list keeps the focus on its count line');
    await page.keyboard.press('Enter');
    await list.getByRole('button', { name: 'Show fewer' }).waitFor();
    assert.equal(await focused(), 'Show fewer', 'opening the list keeps the focus on its count line');
    await page.keyboard.press('Enter');
    await list.getByRole('button', { name: 'and 37 more' }).waitFor();
    await putAway(page, dialog);

    if (label === 'desktop') {
      // Too narrow for the panel and wider than a phone: a window, whose header gives way so the tab's content keeps its room.
      await page.setViewportSize({ width: 760, height: 800 });
      await page.getByRole('button', { name: linkName(48) }).first().click();
      dialog = page.getByRole('dialog', { name: '#48 PR with many conflict files' });
      await dialog.getByRole('button', { name: 'Manage' }).waitFor();
      await dialog.getByRole('button', { name: 'and 37 more' }).click(); await dialog.getByRole('button', { name: 'Show fewer' }).waitFor();
      const seen = await dialog.evaluate((d) => { const p = d.querySelector('[role="tabpanel"]').getBoundingClientRect(); return { flow: !!d.querySelector('[data-flow]'), height: p.height, under: d.getBoundingClientRect().bottom - p.bottom }; });
      assert.ok(!seen.flow && seen.height >= 120 && seen.under >= -1, `a window with the list open: ${JSON.stringify(seen)}`);
      if (!process.env.GITHUB_ACTIONS) { await page.waitForTimeout(300); console.log('P9_SHOT pr-view-many-conflicts-window-dark ' + (await page.screenshot()).toString('base64')); }
      await page.keyboard.press('Escape'); await dialog.waitFor({ state: 'detached' }); await page.setViewportSize(viewport);
    }

    // #51: the read has the first 50 names only; the line says so and points at GitHub.
    await page.getByRole('button', { name: linkName(51) }).first().click();
    dialog = refView(page, '#51 PR with more conflict files than are listed');
    const cut = dialog.locator('[data-slot="pr-conflicts"]');
    await cut.getByRole('button', { name: 'and 47 more' }).waitFor();
    assert.match(await cut.textContent() ?? '', /^Resolve more than 50 conflicts:.*and 47 more\s*Only the first 50 are listed here\.\s*Open on GitHub shows the rest\.$/);
    await cut.getByRole('button', { name: 'Open on GitHub' }).waitFor();
    // The most there is above the tabs (a cut list open, open findings, a stand-in chat): the tab's content keeps its room.
    await dialog.getByRole('button', { name: 'Fix findings (2)' }).waitFor();
    await dialog.getByRole('button', { name: 'Change chat' }).waitFor();
    await dialog.getByRole('button', { name: 'Manage' }).waitFor();
    await cut.getByRole('button', { name: 'and 47 more' }).click();
    await cut.getByRole('button', { name: 'Show fewer' }).waitFor();
    await roomy('a cut list open, with findings');
    assert.ok((await cut.getByText('src/file-0.tsx').locator('..').boundingBox()).height >= 40, 'the open list keeps two lines when it gives room back');
    if (label === 'phone') rims(await taps(), '#51 open');
    if (!process.env.GITHUB_ACTIONS) { await page.waitForTimeout(300); console.log(`P9_SHOT pr-view-cut-conflicts-open-${label}-dark ` + (await page.screenshot()).toString('base64')); }
    await putAway(page, dialog);

    // #52: on a phone a finding's words take the card's full width, under its file, and a long comment wraps as words.
    await page.getByRole('button', { name: linkName(52) }).first().click();
    dialog = refView(page, '#52 PR with long comments');
    await dialog.getByRole('tab', { name: /^Comments/ }).click();
    const [above, , long] = await dialog.locator('[data-slot="pr-open-findings"] li').evaluateAll((rows) => rows.map((li) => {
      const button = li.querySelector('button'), b = button.getBoundingClientRect(), [folder, , name, line] = button.querySelectorAll('span');
      const cut = (el) => el.scrollWidth - el.clientWidth, off = (el) => { const r = el.getBoundingClientRect(); return Math.max(b.left - r.left, r.right - b.right); };
      const seen = (el) => { const r = el.getBoundingClientRect(); return [r.left + 1, r.right - 1].every((x) => button.contains(document.elementFromPoint(x, r.top + r.height / 2))); };
      return { file: b.width, say: li.querySelector('span.flex-1').getBoundingClientRect().width, out: li.parentElement.scrollWidth - li.parentElement.clientWidth, text: button.textContent,
        folder: cut(folder), name: name.textContent, nameCut: cut(name), nameOk: off(name) <= 0.5 && seen(name), line: line.textContent, lineOk: cut(line) <= 0 && off(line) <= 0.5 && seen(line) };
    }));
    // A long path gives way in its folder part: the file's name and line are whole, inside the button and in view. (Not a
    // cut from the front by text direction, which browsers do differently.)
    const { smallButtons } = await import('./next-live-shared.mjs');
    if (label === 'phone') assert.deepEqual(await smallButtons(dialog.locator('[data-slot="pr-open-findings"]').getByRole('button'), 18), []);
    assert.equal(above.text, 'apps/web/src/next/github-reference-dialog.tsx:505');
    assert.deepEqual([above.name, above.line], ['github-reference-dialog.tsx', ':505']);
    assert.ok(above.nameCut <= 0 && above.nameOk && above.lineOk && (label !== 'phone' || above.folder > 20), `${label}: of ${above.text} the name is cut ${above.nameCut}px (in its place: ${above.nameOk}), the line in its place: ${above.lineOk}; the folder part is cut ${above.folder}px`);
    // A file name too long for the row on its own is cut next; its line number never is.
    assert.equal(long.line, ':1234');
    assert.ok(long.lineOk && long.nameCut > 20, `${label}: of ${long.text} the line is whole and in view: ${long.lineOk}; the name is cut ${long.nameCut}px`);
    for (const row of [above, long]) assert.ok(row.file >= 60 && row.say >= 60 && row.out <= 0, `${label}: above the tabs a finding's file is ${row.file}px and its words ${row.say}px, sticking out ${row.out}px`);
    const finding = dialog.getByRole('list', { name: 'Review findings' }).getByRole('listitem').first();
    await finding.waitFor();
    const wide = await finding.evaluate((li) => { const say = li.querySelector('span.flex-1'), r = say.getBoundingClientRect(), all = li.getBoundingClientRect(); return { say: r.width, row: all.width, lines: Math.round(r.height / parseFloat(getComputedStyle(say).lineHeight)), out: li.scrollWidth - li.clientWidth }; });
    if (!process.env.GITHUB_ACTIONS) { await page.waitForTimeout(300); console.log(`P9_SHOT pr-view-long-comment-${label}-dark ` + (await page.screenshot()).toString('base64')); }
    assert.ok(wide.say >= 0.85 * wide.row, `${label}: a finding's words are ${wide.say}px of ${wide.row}px`);
    assert.ok(wide.lines <= 6 && wide.out <= 0, `${label}: a finding's words take ${wide.lines} lines, and stick out ${wide.out}px`);
    await putAway(page, dialog);

    // #53: no file list, and the reason under "Has conflicts with main" (O644). A list (#42 above) or no known reason (#54): no such line.
    await page.getByRole('button', { name: linkName(53) }).first().click();
    dialog = refView(page, '#53 PR whose base is not fetched');
    const why = dialog.locator('[data-slot="pr-conflicts-unlisted"]');
    await why.waitFor();
    assert.equal(await why.textContent(), 'The conflicting files can’t be listed until the latest main is fetched.');
    assert.equal(await dialog.locator('[data-slot="pr-status-ready"]').textContent(), 'Has conflicts with main');
    assert.equal(await dialog.locator('[data-slot="pr-conflicts"]').count(), 0);
    assert.ok((await why.boundingBox()).y > (await dialog.locator('[data-slot="pr-status-ready"]').boundingBox()).y, 'the line is under the status line');
    await dialog.getByRole('button', { name: 'Manage' }).waitFor();
    if (!process.env.GITHUB_ACTIONS) { await page.waitForTimeout(300); console.log(`P9_SHOT pr-view-base-not-fetched-${label}-dark ` + (await page.screenshot()).toString('base64')); }
    await putAway(page, dialog);
    for (const [n, slot] of [[42, 'pr-conflicts'], [54, 'pr-status-ready']]) {
      await page.getByRole('button', { name: linkName(n) }).first().click();
      dialog = refView(page, `#${n} ${PRS[n].title}`);
      await dialog.locator(`[data-slot="${slot}"]`).waitFor();
      await dialog.getByRole('button', { name: 'Manage' }).waitFor();
      assert.equal(await dialog.locator('[data-slot="pr-conflicts-unlisted"]').count(), 0, `#${n} has no "can’t be listed" line`);
      await putAway(page, dialog);
    }

    {
      // The view's own state pill: open is green whatever its checks still do, red when one failed or it conflicts. ready '': no readiness text at all.
      const shown = { 43: 'draft', 47: 'running', 55: 'failed' };
      for (const [n, tone, ready, branchText] of [[43, 'grey', 'Draft', null], [44, 'purple', null, null], [45, 'green', 'Blocked', null], [46, 'green', 'Ready to merge', '2 ahead, 1 behind main'], [47, 'green', 'Waiting on checks', null], [54, 'red', null, null], [55, 'red', null, null], [56, 'blue', null, null], [57, 'green', null, null], [49, 'green', '', '2 ahead, 2 behind main'], [50, 'green', '', '1 ahead · up to date with main']]) {
        if (label === 'phone' && !shown[n]) continue;
        await page.getByRole('button', { name: linkName(n) }).first().click();
        dialog = refView(page, `#${n} ${PRS[n].title}`);
        await dialog.locator('[data-slot="pr-state"]').waitFor();
        const is = await dialog.locator('[data-slot="pr-state"]').getAttribute('data-pr-tone');
        if (is !== tone) offTone.push(`${label} #${n}: ${is}, not ${tone}`);
        if (shown[n] && !process.env.GITHUB_ACTIONS) { await dialog.getByRole('button', { name: 'Manage' }).waitFor(); await page.waitForTimeout(300); console.log(`P9_SHOT pr-pill-${shown[n]}-${label}-dark ` + (await page.screenshot()).toString('base64')); }
        if (branchText) {
          await dialog.locator('[data-slot="pr-status-branch"]').waitFor();
          assert.equal(await dialog.locator('[data-slot="pr-status-branch"]').textContent(), branchText);
        }
        if (ready) assert.equal(await dialog.locator('[data-slot="pr-status-ready"]').textContent(), ready);
        if (ready === '') assert.equal(await dialog.locator('[data-slot="pr-status-ready"]').count(), 0, `#${n} says nothing about readiness`);
        if (n === 50) assert.equal(await dialog.locator('[data-slot="pr-status-checks"]').count(), 0, 'checks that were not read are not "No checks"');
        await putAway(page, dialog);
      }
    }
    {
      // A short window, and a phone with its browser's bars showing: with the conflict list open, the tab's content still ends inside the dialog, which scrolls
      // to it when the rows above leave it no room (#51: the cut list's own line makes the header taller).
      const size = label === 'desktop' ? { width: 1280, height: 560 } : { width: 390, height: 664 };
      await page.setViewportSize(size);
      const short = [];
      for (const n of [48, 51]) {
        await page.getByRole('button', { name: linkName(n) }).first().click();
        dialog = refView(page, `#${n} ${PRS[n].title}`);
        await dialog.getByRole('button', { name: 'Manage' }).waitFor();
        await dialog.getByRole('button', { name: /^and \d+ more$/ }).click();
        await dialog.getByRole('button', { name: 'Show fewer' }).waitFor();
        await dialog.evaluate((d) => Promise.all(d.getAnimations({ subtree: true }).map((x) => x.finished.catch(() => {}))));
        // The open list is in view without scrolling the header, and the close button stays in view and on top at the end.
        const listed = await dialog.evaluate((d) => {
          const h = d.querySelector('[data-slot="dialog-header"]'), c = d.querySelector('[data-slot="pr-conflicts"]'), last = [...c.querySelectorAll('button')].at(-1).getBoundingClientRect();
          return { hidden: h.scrollHeight - h.clientHeight, past: Math.max(0, Math.round(last.bottom - h.getBoundingClientRect().bottom)) };
        });
        if (!process.env.GITHUB_ACTIONS) { await page.waitForTimeout(300); console.log(`P9_SHOT pr-view-short-window-top-${n}-${label}-dark ` + (await page.screenshot()).toString('base64')); }
        const scrolled = await dialog.evaluate((d) => { const box = d.querySelector('[data-slot="pr-scroll"]') ?? d; box.scrollTop = box.scrollHeight; return box.scrollTop; });
        const x = await dialog.evaluate((d) => {
          if (d.dataset.slot === 'side-view') return { top: 8, right: 8, hit: true }; // a tab's x is in the panel's bar
          const r = d.querySelector('[data-slot="dialog-close"]').getBoundingClientRect(), b = d.getBoundingClientRect();
          return { top: Math.round(r.top - b.top), right: Math.round(b.right - r.right), hit: !!document.elementFromPoint((r.left + r.right) / 2, (r.top + r.bottom) / 2)?.closest('[data-slot="dialog-close"]') };
        });
        if (listed.hidden || listed.past) short.push(`#${n}: ${listed.hidden}px of the header show only by scrolling it`);
        if (x.top !== 8 || x.right !== 8 || !x.hit) short.push(`#${n}: at the end of the view the close button is ${x.top}px from the dialog's top, ${x.hit ? 'on top' : 'covered or out of view'}`);
        const panel = await dialog.getByRole('tabpanel').first().boundingBox(), box = await dialog.boundingBox();
        console.log(`P9_O659 #${n} panel ${Math.round(panel.y)}..${Math.round(panel.y + panel.height)} dialog ${Math.round(box.y)}..${Math.round(box.y + box.height)} scrolled ${Math.round(scrolled)}`);
        assert.ok(panel.height >= 119, `#${n}: the tab's content keeps its 120 px in a short window, has ${panel.height}`);
        if (panel.y + panel.height > box.y + box.height + 1) short.push(`#${n}: the tab's content ends at ${Math.round(panel.y + panel.height)}, the dialog at ${Math.round(box.y + box.height)}`);
        if (!process.env.GITHUB_ACTIONS) { await page.waitForTimeout(300); console.log(`P9_SHOT pr-view-short-window-${n}-${label}-dark ` + (await page.screenshot()).toString('base64')); }
        await putAway(page, dialog);
      }
      assert.deepEqual(short, [], `in a window ${size.width} x ${size.height}`);
    }
    assert.deepEqual(errors, [], label);
    await page.close();
  }
  assert.deepEqual(offTone, [], 'the state pill\'s colour');
});
