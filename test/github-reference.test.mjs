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

test('the PR list reads the linked repository\'s open PRs and issues from GitHub, whatever the folder has checked out', async (t) => {
  const bin = await mkdtemp(path.join(tmpdir(), 'p9-github-'));
  const before = process.env.PATH;
  process.env.PATH = bin + path.delimiter + before;
  t.after(async () => { process.env.PATH = before; await rm(bin, { recursive: true, force: true }); });
  const answer = { data: { repository: { pullRequests: { nodes: [
    { number: 21, title: 'Card prices', isDraft: false, headRefName: 'prices', author: { login: 'ann' }, commits: { nodes: [{ commit: { statusCheckRollup: { state: 'FAILURE' } } }] } },
    { number: 20, title: 'Draft idea', isDraft: true, headRefName: 'idea', author: null, commits: { nodes: [{ commit: { statusCheckRollup: null } }] } },
  ] }, issues: { nodes: [{ number: 7, title: 'Broken total' }, { number: 'x', title: 'not a number' }] } } } };
  // Answers only a query naming the linked repository by variables (never in the query text); anything else fails.
  const gh = `#!/usr/bin/env node
const [command, flag, host, ...args] = process.argv.slice(2);
if (command !== 'api' || flag !== '--hostname' || host !== 'github.com' || args[0] !== 'graphql') process.exit(1);
if (require('node:fs').existsSync(__dirname + '/signed-out')) { console.error('To get started with GitHub CLI, please run:  gh auth login'); process.exit(4); }
const q = args.find(a => a.startsWith('query=')) ?? '';
if (!args.includes('o=example') || !args.includes('n=shop') || /example|shop/.test(q) || !/pullRequests\\(states:OPEN/.test(q) || !/issues\\(states:OPEN/.test(q)) process.exit(1);
console.log(JSON.stringify(${JSON.stringify(answer)}));`;
  await writeFile(path.join(bin, 'gh'), gh, { mode: 0o755 });
  const id = randomUUID();
  let github = { repo: 'example/shop', folder: 'checkout' };
  const git = createGit({ link: { row: (chat) => chat === id ? { id } : null, githubOf: () => github } });
  const list = await git.pulls(id);
  assert.equal(list.status, 200, JSON.stringify(list));
  assert.deepEqual(list, { status: 200, repo: 'example/shop', pulls: [
    { number: 21, title: 'Card prices', draft: false, branch: 'prices', author: 'ann', checks: 'FAILURE' },
    { number: 20, title: 'Draft idea', draft: true, branch: 'idea', author: '', checks: null },
  ], issues: [{ number: 7, title: 'Broken total' }] });
  await writeFile(path.join(bin, 'signed-out'), '');
  assert.deepEqual([(await git.pulls(id)).status, (await git.pulls(id)).error], [502, 'gh-signed-out']);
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
  const list = page.getByRole('dialog', { name: 'Pull requests' });
  await list.getByText('example/shop · 3 open').waitFor();
  const rows = list.locator('[data-pull]');
  assert.deepEqual(await rows.evaluateAll(r => r.map(b => b.innerText.replace(/\s+/g, ' ').trim())), [
    '#21 Card prices keep their cents passed · prices · ann', '#20 Checkout totals failing · totals · bo', '#19 A draft idea running · draft · idea · ann']);
  // The theme's --link: clearly blue in both themes (rgb or oklch, as the theme writes it).
  const blue = async () => {
    const c = await rows.first().locator('b').evaluate((b) => getComputedStyle(b).color);
    const o = /^oklch\(([\d.]+) ([\d.]+) ([\d.]+)\)$/.exec(c), r = /^rgb\((\d+), (\d+), (\d+)\)$/.exec(c);
    return o ? +o[2] > 0.1 && +o[3] >= 240 && +o[3] <= 270 : !!r && +r[3] - Math.max(+r[1], +r[2]) > 40;
  };
  assert.ok(await blue(), '#N in P9\'s blue');
  await shot('github-pulls-dark', list);
  await page.evaluate(() => document.documentElement.classList.remove('dark'));
  await page.waitForTimeout(500); // the theme's colour fade
  await shot('github-pulls-light', list);
  assert.ok(await blue(), 'blue in light too, not the light theme\'s grey --ring');
  // A row opens that PR's view; All pull requests comes back to the list.
  await rows.first().click();
  const detail = page.getByRole('dialog', { name: '#21 Card prices keep their cents' });
  await detail.getByText('Build · success').waitFor();
  await detail.getByRole('button', { name: 'All pull requests' }).click();
  await list.getByText('example/shop · 3 open').waitFor();
  await page.keyboard.press('Escape');
  await list.waitFor({ state: 'hidden' });
  assert.deepEqual(errors, []);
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
    assert.equal(acts.filter(a => a === 'pulls').length, 1, 'read once for the chat: ' + acts);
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
      const prs = page.getByRole('dialog', { name: 'Pull requests' });
      await prs.getByText('example/shop · 3 open').waitFor();
      await prs.locator('[data-pull]').first().click();
      await page.getByRole('dialog', { name: '#21 Card prices keep their cents' }).getByText('Build · success').waitFor();
      await shot('github-pulls-phone-light');
    }
    assert.deepEqual(errors, [], say);
    await page.close();
  }
});
