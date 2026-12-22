import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createGit } from '../apps/server/git-actions.mjs';

test('GitHub references read only the linked repository and expose PR checks, comments and diff', async (t) => {
  const bin = await mkdtemp(path.join(tmpdir(), 'p9-github-'));
  const before = process.env.PATH;
  process.env.PATH = bin + path.delimiter + before;
  t.after(async () => { process.env.PATH = before; await rm(bin, { recursive: true, force: true }); });
  const head = 'a'.repeat(40);
  const responses = {
    'repos/example/shop/issues/12': { title: 'Issue title', state: 'open', body: 'Issue description', user: { login: 'author' } },
    'repos/example/shop/issues/13': { title: 'PR title', state: 'open', body: 'PR description', pull_request: {}, user: { login: 'author' } },
    'repos/example/shop/issues/12/comments?per_page=30': [],
    'repos/example/shop/issues/13/comments?per_page=30': [{ id: 1, body: 'Looks good', user: { login: 'reviewer' } }],
    'repos/example/shop/pulls/13/comments?per_page=30&sort=created&direction=desc': [{ id: 2, path: 'app.js', body: 'Inline comment', user: { login: 'reviewer' } }],
    // 31 comments: the viewer reads the last page, so the newest one is shown.
    'repos/example/shop/issues/14': { title: 'Busy issue', state: 'open', body: '', comments: 31, user: { login: 'author' } },
    'repos/example/shop/issues/14/comments?per_page=30&page=1': Array.from({ length: 30 }, (_, i) => ({ id: 100 + i, body: 'old ' + i, user: { login: 'bot' } })),
    'repos/example/shop/issues/14/comments?per_page=30&page=2': [{ id: 200, body: 'newest', user: { login: 'bot' } }],
    graphql: { data: { repository: { squashMergeAllowed: true, pullRequest: {
      id: 'PR_13', state: 'OPEN', headRefOid: head, baseRefName: 'main', commits: { nodes: [{ commit: {
        statusCheckRollup: { state: 'SUCCESS', contexts: { nodes: [{ name: 'Build', conclusion: 'SUCCESS' }] } },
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
  assert.deepEqual([pr.status, pr.kind, pr.state, pr.head, pr.checks], [200, 'pull', 'OPEN', head, [{ name: 'Build', state: 'SUCCESS' }]]);
  assert.deepEqual(pr.comments.map((c) => c.body), ['Looks good', 'Inline comment']);
  assert.match((await git.reference(id, '13', true)).diff, /^diff --git/);
  const busy = await git.reference(id, '14');
  assert.deepEqual([busy.status, busy.comments.length, busy.comments[0].body, busy.comments.at(-1)?.body, busy.commentsIncomplete], [200, 30, 'old 1', 'newest', true]);
  assert.equal((await git.reference(id, '12/../../user')).status, 400);
  assert.equal((await git.reference(id, '99')).status, 404);
  github = null;
  assert.equal((await git.reference(id, '13')).status, 409);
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
    await page.getByRole('button', { name: '#12', exact: true }).click({ timeout: 15000 });
    const issue = page.getByRole('dialog', { name: '#12 Track card checkout' });
    await issue.getByText('A checkout issue.').waitFor();
    assert.equal(await page.getByRole('button', { name: '#16', exact: true }).count(), 0);
    await page.keyboard.press('Escape');
    await issue.waitFor({ state: 'hidden' });
    await page.getByRole('button', { name: '#13', exact: true }).click({ timeout: 15000 });
    assert.equal(await page.getByRole('button', { name: /^#1[45]$/ }).count(), 0);
    const dialog = page.getByRole('dialog', { name: '#13 Fix card checkout' });
    await dialog.getByText('Build · success').waitFor();
    await dialog.getByText('Looks good.').waitFor();
    await dialog.getByRole('button', { name: 'View diff' }).click();
    await dialog.getByText('diff --git a/app.js b/app.js').waitFor();
    if (!process.env.GITHUB_ACTIONS) console.log(`P9_SHOT github-details-${width} ` + (await page.screenshot()).toString('base64'));
    await page.close();
  }
});
