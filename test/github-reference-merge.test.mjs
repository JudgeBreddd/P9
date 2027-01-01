import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createGit } from '../apps/server/git-actions.mjs';
import { chatRoutes } from '../apps/desktop/chat-routes.mjs';
import { cacheOf, fakeHub, pull, repoOf } from './github-cache-shared.mjs';
import { linkName } from './helpers.mjs';
import { refView } from './next-live-shared.mjs';

test('the desktop sends a PR merge as a POST and refuses one asking for the diff too', () => {
  const { githubReference } = chatRoutes([]), id = randomUUID(), merge = { repo: 'example/shop', prHead: 'a'.repeat(40) };
  assert.deepEqual(githubReference({ id, number: 13, merge }), ['POST', `/chat/${id}/github/13/merge`, merge]);
  assert.deepEqual(githubReference({ id, number: 13, diff: true }), ['GET', `/chat/${id}/github/13?diff=1`, undefined]);
  for (const bad of [{ diff: true, merge }, { merge: null }, { merge: [] }]) assert.equal(githubReference({ id, number: 13, ...bad }), false);
});

test('merging a numbered GitHub pull request requires confirmation and the reviewed head', async (t) => {
  const bin = await mkdtemp(path.join(tmpdir(), 'p9-github-merge-'));
  const saved = process.env.PATH;
  process.env.PATH = bin + path.delimiter + saved;
  t.after(async () => { process.env.PATH = saved; await rm(bin, { recursive: true, force: true }); });
  const log = path.join(bin, 'merge.log'), head = path.join(bin, 'head');
  await writeFile(head, 'a'.repeat(40));
  await writeFile(log, '');
  await writeFile(path.join(bin, 'gh'), `#!/usr/bin/env node
const fs = require('node:fs');
const args = process.argv.slice(2);
if (args.slice(0, 3).join(' ') !== 'api --hostname github.com') process.exit(1);
if (args[3] === 'graphql') {
  const pr = { id: 'PR_test', state: 'OPEN', headRefOid: fs.readFileSync(${JSON.stringify(head)}, 'utf8'), baseRefName: 'main' };
  console.log(JSON.stringify({ data: { repository: { squashMergeAllowed: true, rebaseMergeAllowed: true, pullRequest: pr } } }));
} else if (args[3] === 'repos/example/shop/pulls/13') {
  console.log(JSON.stringify({ title: 'Update prices' }));
} else if (args.slice(3).join(' ') === '--method PUT repos/example/shop/pulls/13/merge --input -') {
  fs.appendFileSync(${JSON.stringify(log)}, fs.readFileSync(0, 'utf8'));
  console.log(JSON.stringify({ merged: true }));
} else process.exit(1);`, { mode: 0o755 });
  const id = randomUUID();
  let github = { repo: 'example/shop', folder: 'checkout' };
  // What P9 keeps names the reviewed head all along: a merge reads GitHub itself, so a push it has not heard of refuses it.
  const hub = fakeHub({ 'example/shop': repoOf('example/shop', [pull(13, { headRefOid: 'a'.repeat(40) })]) }), cache = cacheOf(['example/shop'], { gh: hub.gh });
  await cache.list('example/shop');
  const git = createGit({ cache, link: { row: (chat) => chat === id ? { id } : null, githubOf: () => github } });
  const input = { repo: github.repo, prHead: 'a'.repeat(40) };
  const prompt = await git.mergeReference(id, '13', input);
  assert.deepEqual([prompt.error, prompt.title, prompt.base], ['confirm-merge', 'Update prices', 'main']);
  assert.equal(await readFile(log, 'utf8'), '', 'confirmation alone never sends a merge');
  const confirm = { ...input, confirm: prompt.token };
  await writeFile(head, 'b'.repeat(40));
  assert.equal((await git.mergeReference(id, '13', confirm)).error, 'pr-moved');
  await writeFile(head, input.prHead);
  github = { repo: 'other/shop', folder: 'other' };
  assert.equal((await git.mergeReference(id, '13', confirm)).error, 'github-link-changed');
  assert.equal(await readFile(log, 'utf8'), '', 'stale confirmation never sends a merge');
  github = { repo: input.repo, folder: 'checkout' };
  const merged = await git.mergeReference(id, '13', confirm);
  assert.deepEqual([merged.status, merged.merged], [200, true]);
  await cache.settled();
  assert.equal(hub.calls.length, 2, 'after the merge the lists are read again; a refused one reads nothing');
  assert.deepEqual(JSON.parse(await readFile(log, 'utf8')), { sha: input.prHead, merge_method: 'squash' });

  // A method of the user's own: only one the repository allows, and a yes to one is not a yes to another.
  await writeFile(log, '');
  for (const method of ['merge', 'SQUASH', '', ['rebase'], {}]) assert.equal((await git.mergeReference(id, '13', { ...input, method })).error, 'method-not-allowed', JSON.stringify(method));
  const rebase = await git.mergeReference(id, '13', { ...input, method: 'rebase' });
  assert.deepEqual([rebase.error, rebase.method], ['confirm-merge', 'rebase']);
  assert.equal((await git.mergeReference(id, '13', { ...input, confirm: rebase.token })).error, 'confirm-merge', 'its yes does not cover a squash');
  assert.equal(await readFile(log, 'utf8'), '');
  assert.equal((await git.mergeReference(id, '13', { ...input, method: 'rebase', confirm: rebase.token })).method, 'rebase');
  assert.deepEqual(JSON.parse(await readFile(log, 'utf8')), { sha: input.prHead, merge_method: 'rebase' });
});

// The view's shots, desktop and phone, dark and light.
const shots = async (page, name) => {
  if (process.env.GITHUB_ACTIONS) return;
  for (const theme of ['dark', 'light']) {
    await page.evaluate((dark) => document.documentElement.classList.toggle('dark', dark), theme === 'dark');
    await page.waitForTimeout(700); // the colours fade
    console.log(`P9_SHOT ${name}-${theme} ` + (await page.screenshot()).toString('base64'));
  }
  await page.evaluate(() => document.documentElement.classList.add('dark'));
};

test('the merge button has a menu of the methods the repository allows, squash first, and none when there is one', { timeout: 120000 }, async (t) => {
  const { openDist, LIST, HISTORY, smallButtons, sticksOut } = await import('./next-live-shared.mjs');
  const { server, browser } = await openDist(t);
  const repo = 'example/shop', sha = 'a'.repeat(40);
  const history = HISTORY.map(e => e.cursor === 7 ? { ...e, data: { ...e.data, content: { type: 'text', text: 'Review #13.' } } } : e);
  for (const [size, methods] of [['desktop', ['squash', 'merge', 'rebase']], ['phone', ['squash', 'merge', 'rebase']], ['desktop', ['merge']]]) {
    const phone = size === 'phone', context = await browser.newContext(phone ? { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true } : { viewport: { width: 1440, height: 900 } });
    const page = await context.newPage(), errors = []; page.on('pageerror', (e) => errors.push(e.message));
    await page.addInitScript(({ LIST, history, repo, sha, methods }) => {
      window.mergeCalls = []; window.refuse = null; window.methods = methods;
      window.p9 = { chat: async (action, body) => {
        if (action === 'list') return { status: 200, body: { conversations: LIST, lists: {} } };
        if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: 'Card shop', github: { repo, folder: 'checkout' } }] } };
        if (action === 'events' && body.only) return { status: 200, body: { events: history.filter(e => body.only.includes(e.conversation)), cursor: 8 } };
        if (action === 'githubReference' && !body.merge) return { status: 200, body: {
          repo, number: 13, title: 'Update prices', kind: 'pull', state: 'OPEN', canMerge: true, methods: window.methods, head: sha, url: `https://github.com/${repo}/pull/13`, comments: [], checks: [],
        } };
        if (action === 'githubReference') {
          const { method, confirm } = body.merge; window.mergeCalls.push([method ?? null, confirm ?? null]);
          if (window.refuse) { window.methods = ['squash', 'merge']; return { status: 409, body: { error: window.refuse } }; }
          return { status: 409, body: { error: 'confirm-merge', token: 'tok', title: 'Update prices', repo, base: 'main', method: method ?? window.methods[0], prHead: sha } };
        }
        return new Promise(() => {});
      } };
    }, { LIST, history, repo, sha, methods });
    await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
    await page.getByRole('button', { name: linkName(13) }).first().click({ timeout: 15000 });
    const dialog = refView(page, '#13 Update prices'), choose = dialog.getByRole('button', { name: 'Choose how to merge' }), confirm = dialog.getByRole('region', { name: 'Confirm merge' });
    const main = dialog.getByRole('button', { name: 'Merge pull request…' });
    await main.waitFor();
    if (methods.length === 1) { assert.equal(await choose.count(), 0, 'one method: a plain button'); await context.close(); continue; }
    // The two halves touch, so a finger near the seam gets the half it is over; every other side has its room.
    if (phone) assert.deepEqual(await smallButtons(dialog.locator('[data-slot="pr-merge"]').getByRole('button')), ['Merge pull request…: a tap 3px right of it misses', ': a tap 3px left of it misses']);
    await choose.click();
    const items = page.getByRole('menuitem');
    await items.first().waitFor();
    assert.deepEqual(await items.allInnerTexts(), ['Squash and merge…', 'Merge commit…', 'Rebase and merge…']);
    assert.deepEqual(await page.evaluate(() => window.mergeCalls), [], 'opening the menu asks nothing');
    await shots(page, `pr-merge-menu-${size}`);
    await items.filter({ hasText: 'Rebase' }).click();
    await confirm.getByText('Rebase and merge #13 into main on example/shop.').waitFor();
    assert.deepEqual(await sticksOut(page, '[data-slot="github-reference"]'), []);
    await shots(page, `pr-merge-method-confirm-${size}`);
    await confirm.getByRole('button', { name: 'Confirm merge' }).click();
    await page.waitForFunction(() => window.mergeCalls.length === 2);
    assert.deepEqual(await page.evaluate(() => window.mergeCalls), [['rebase', null], ['rebase', 'tok']]);
    await confirm.getByRole('button', { name: 'Cancel' }).click();
    await choose.click(); await items.filter({ hasText: 'Merge commit' }).click();
    await confirm.getByText('Merge #13 into main on example/shop with a merge commit.').waitFor();
    await confirm.getByRole('button', { name: 'Cancel' }).click();
    await main.click();
    await confirm.getByText('Squash and merge #13 into main on example/shop.').waitFor();
    // The repository stopped allowing it meanwhile: said, and the menu is read again.
    await confirm.getByRole('button', { name: 'Cancel' }).click();
    await page.evaluate(() => { window.refuse = 'method-not-allowed'; });
    await choose.click(); await items.filter({ hasText: 'Rebase' }).click();
    await dialog.locator('[data-slot="pr-merge-error"]').filter({ hasText: 'does not allow that merge method now' }).waitFor();
    await choose.click(); await items.first().waitFor();
    await items.filter({ hasText: 'Rebase' }).waitFor({ state: 'detached' });
    assert.equal(await items.count(), 2);
    assert.deepEqual(errors, []);
    await context.close();
  }
});

// The PR view's code comes after the page: it is held here until the test lets it go, so every press lands before it.
test('a press that opens a pull request while the view\'s code still loads opens it once the code is there', { timeout: 180000 }, async (t) => {
  const { openDist, LIST, HISTORY } = await import('./next-live-shared.mjs');
  const { server, browser } = await openDist(t);
  const repo = 'example/shop', history = HISTORY.map(e => e.cursor === 7 ? { ...e, data: { ...e.data, content: { type: 'text', text: 'Review #13 and #14.' } } } : e);
  history.push({ ...history.find(e => e.cursor === 7), cursor: 9, conversation: LIST[1].id, data: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Review #15.' }, messageId: 'm9' } });
  const list = LIST.map((c) => ({ ...c, project: 'p1' })); // the other chat has the same repository
  const link = (page, n) => page.getByRole('button', { name: linkName(n) }).first();
  const viewPr = (page, n) => page.evaluate((n) => window.dispatchEvent(new CustomEvent('p9-github', { detail: n })), n); // what the Git card's View PR sends
  const views = (page) => page.locator('[data-slot="github-reference"], [data-slot="github-pulls"]');
  const held = async (what, { phone = false, fails = false } = {}, act) => {
    const context = await browser.newContext(phone ? { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, serviceWorkers: 'block' } : { viewport: { width: 1440, height: 900 } });
    const page = await context.newPage(), errors = []; page.on('pageerror', (e) => errors.push(e.message));
    const gate = Promise.withResolvers(); let asked = 0;
    await page.route(/\.js(\?|$)/, async (route) => {
      const got = await route.fetch(), body = await got.text();
      if (body.includes('pr-merge-error')) { asked += 1; await gate.promise; if (fails) return route.abort(); }
      return route.fulfill({ response: got, body });
    });
    // A phone's /next: the daemon marks the page, and it asks over HTTP.
    if (phone) await page.addInitScript(() => { try { sessionStorage.setItem('p9-csrf', 'token'); } catch {} });
    if (phone) await page.route('**/next/', async (route) => { const got = await route.fetch(); await route.fulfill({ response: got, body: (await got.text()).replace('</head>', '<meta name="p9-remote"></head>') }); });
    await page.addInitScript(({ list, history, repo, phone }) => {
      window.reads = [];
      const answer = async (action, body) => {
        if (action === 'list') return { status: 200, body: { conversations: list, lists: {} } };
        if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: 'Card shop', github: { repo, folder: 'checkout' } }] } };
        if (action === 'events' && body.only) return { status: 200, body: { events: history.filter(e => body.only.includes(e.conversation)), cursor: 9 } };
        if (action === 'githubPulls') return { status: 200, body: { repo, pulls: [] } };
        if (action === 'githubReference') {
          if (!body.summary) { window.reads.push(body.number); window.readFor = body.id; }
          return { status: 200, body: { repo, number: body.number, title: 'Update prices', kind: 'pull', state: 'OPEN', head: 'a'.repeat(40), url: `https://github.com/${repo}/pull/${body.number}`, comments: [], checks: [] } };
        }
        return new Promise(() => {});
      };
      if (!phone) return void (window.p9 = { chat: answer });
      const real = window.fetch.bind(window);
      window.fetch = async (url, init) => {
        const { pathname, searchParams } = new URL(url, location.href), only = searchParams.get('only')?.split(',');
        if (pathname.startsWith('/_astro/')) return real(url, init);
        const action = { '/chat': 'list', '/projects': 'projects', '/chat/events': 'events' }[pathname] ?? (/^\/chat\/[^/]+\/github$/.test(pathname) ? 'githubPulls' : null);
        return action ? Response.json((await answer(action, { only })).body) : Response.json({}, { status: 404 });
      };
    }, { list, history, repo, phone });
    await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
    await link(page, 13).waitFor({ timeout: 15000 });
    await act(page, async () => {
      for (const end = Date.now() + 15000; !asked; await page.waitForTimeout(20)) assert.ok(Date.now() < end, what + ': the view\'s code was never asked for');
      gate.resolve();
    });
    assert.deepEqual(errors, [], what);
    await page.unrouteAll({ behavior: 'ignoreErrors' }); // a script still being answered would fail on the closed page
    await context.close();
  };
  const reads = async (page) => [...new Set(await page.evaluate(() => window.reads))];
  // Nothing opened, and the view works: the next press opens its own number, and the one before it was never read.
  const dropped = async (page, what) => {
    await page.waitForTimeout(1000);
    assert.equal(await views(page).count(), 0, what);
    await viewPr(page, 14);
    await refView(page, '#14 Update prices').waitFor();
    assert.deepEqual(await reads(page), [14], what);
  };
  await held('a #N in the chat', {}, async (page, go) => { await link(page, 13).click(); await go(); await refView(page, '#13 Update prices').waitFor(); });
  await held('View PR', {}, async (page, go) => { await viewPr(page, 13); await go(); await refView(page, '#13 Update prices').waitFor(); });
  await held('the phone\'s list', { phone: true }, async (page, go) => { await page.getByRole('button', { name: 'PRs', exact: true }).click(); await go(); await page.getByText('No open pull requests.').waitFor(); });
  await held('two presses', {}, async (page, go) => {
    await link(page, 13).click(); await link(page, 14).click(); await go();
    await refView(page, '#14 Update prices').waitFor();
    assert.equal(await views(page).count(), 1, 'one view');
    assert.deepEqual(await reads(page), [14], 'the last press wins');
  });
  await held('another chat opened meanwhile', {}, async (page, go) => {
    await link(page, 13).click();
    await page.locator('[data-slot="sidebar-thread"]', { hasText: 'Old chat' }).click();
    await link(page, 13).waitFor({ state: 'detached' }); await go();
    await dropped(page, 'it opened over the other chat');
  });
  for (const [where, leave] of [
    ['Bento', (page) => page.locator('[data-slot="focus-switcher"] button', { hasText: /^Bento$/ }).click()],
    ['the Library', (page) => page.locator('[data-slot="sidebar-footer-library"]').click()],
  ]) await held(where + ' opened meanwhile', {}, async (page, go) => { await link(page, 13).click(); await leave(page); await link(page, 13).waitFor({ state: 'hidden' }); await go(); await dropped(page, 'it opened over ' + where); });
  await held('the split view\'s right pane', {}, async (page, go) => {
    await page.locator('[data-slot="sidebar-thread"]', { hasText: 'Old chat' }).click({ button: 'right' });
    await page.locator('[data-slot="thread-menu"]').getByRole('menuitem', { name: 'Split view' }).click();
    await page.locator('[data-slot="split-pane"]').getByRole('button', { name: linkName(15) }).first().click(); await go();
    await refView(page, '#15 Update prices').waitFor();
    assert.equal(await views(page).count(), 1, 'one view');
    assert.deepEqual([await reads(page), await page.evaluate(() => window.readFor)], [[15], LIST[1].id], 'read for the right pane\'s chat');
  });
  await held('a press over 5 s old', {}, async (page, go) => { await link(page, 13).click(); await page.waitForTimeout(5500); await go(); await dropped(page, 'it opened long after the press'); });
  await held('code that does not load', { fails: true }, async (page, go) => { await link(page, 13).click(); await go(); await page.locator('[data-slot="part-failed"]').first().waitFor(); assert.equal(await views(page).count(), 0); });
});

test('the PR viewer confirms a merge before sending the reviewed head', { timeout: 60000 }, async (t) => {
  const { openDist, LIST, HISTORY } = await import('./next-live-shared.mjs');
  const { server, browser } = await openDist(t);
  for (const width of [1440, 390]) {
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    const repo = 'example/shop', sha = 'a'.repeat(40);
    const history = HISTORY.map(e => e.cursor === 7 ? { ...e, data: { ...e.data, content: { type: 'text', text: 'Review #13.' } } } : e);
    await page.addInitScript(({ LIST, history, repo, sha }) => {
      window.mergeCalls = [];
      let merged = false;
      window.p9 = { chat: async (action, body) => {
        if (action === 'list') return { status: 200, body: { conversations: LIST, lists: {} } };
        if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: 'Card shop', github: { repo, folder: 'checkout' } }] } };
        if (action === 'events' && body.only) return { status: 200, body: { events: history.filter(e => body.only.includes(e.conversation)), cursor: 8 } };
        if (action === 'githubReference' && !body.merge) return { status: 200, body: {
          repo, number: 13, title: 'Update prices', kind: 'pull', state: merged ? 'MERGED' : 'OPEN',
          canMerge: !merged, head: sha, url: `https://github.com/${repo}/pull/13`, comments: [], checks: [],
        } };
        if (action === 'githubReference' && body.merge) {
          window.mergeCalls.push(body.merge);
          if (body.merge.confirm === 'approved') { merged = true; return { status: 200, body: { merged } }; }
          return { status: 409, body: { error: 'confirm-merge', token: 'approved', title: 'Update prices', repo, base: 'main', method: 'squash', prHead: sha } };
        }
        return new Promise(() => {});
      } };
    }, { LIST, history, repo, sha });
    await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
    await page.getByRole('button', { name: linkName(13) }).click({ timeout: 15000 });
    const dialog = refView(page, '#13 Update prices');
    await dialog.getByRole('button', { name: 'Merge pull request…' }).click();
    const confirmation = dialog.getByRole('region', { name: 'Confirm merge' });
    await confirmation.getByText('aaaaaaa').waitFor();
    assert.deepEqual(await page.evaluate(() => window.mergeCalls.map(body => [body.repo, body.prHead, body.confirm ?? null])), [[repo, sha, null]]);
    if (!process.env.GITHUB_ACTIONS) console.log(`P9_SHOT github-merge-${width} ` + (await page.screenshot()).toString('base64'));
    await confirmation.getByRole('button', { name: 'Confirm merge' }).click();
    await dialog.getByText('Merged pull request #13.').waitFor();
    assert.deepEqual(await page.evaluate(() => window.mergeCalls.map(body => [body.repo, body.prHead, body.confirm ?? null])), [[repo, sha, null], [repo, sha, 'approved']]);
    await page.close();
  }
});

test('after new commits refuse a merge, the PR viewer reads the PR again and pins its new head', { timeout: 60000 }, async (t) => {
  const { openDist, LIST, HISTORY } = await import('./next-live-shared.mjs');
  const { server, browser } = await openDist(t);
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const repo = 'example/shop', old = 'a'.repeat(40), moved = 'b'.repeat(40);
  const history = HISTORY.map(e => e.cursor === 7 ? { ...e, data: { ...e.data, content: { type: 'text', text: 'Review #13.' } } } : e);
  await page.addInitScript(({ LIST, history, repo, old, moved }) => {
    window.mergeCalls = [];
    let head = old;
    window.p9 = { chat: async (action, body) => {
      if (action === 'list') return { status: 200, body: { conversations: LIST, lists: {} } };
      if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: 'Card shop', github: { repo, folder: 'checkout' } }] } };
      if (action === 'events' && body.only) return { status: 200, body: { events: history.filter(e => body.only.includes(e.conversation)), cursor: 8 } };
      if (action === 'githubReference' && !body.merge) return { status: 200, body: {
        repo, number: 13, title: 'Update prices', kind: 'pull', state: 'OPEN', canMerge: true, head, url: `https://github.com/${repo}/pull/13`, comments: [], checks: [],
      } };
      if (action === 'githubReference' && body.merge) {
        window.mergeCalls.push(body.merge.prHead);
        if (body.merge.prHead === old) { head = moved; return { status: 409, body: { error: 'pr-moved' } }; }
        return { status: 409, body: { error: 'confirm-merge', token: 't', title: 'Update prices', repo, base: 'main', method: 'squash', prHead: body.merge.prHead } };
      }
      return new Promise(() => {});
    } };
  }, { LIST, history, repo, old, moved });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  await page.getByRole('button', { name: linkName(13) }).click({ timeout: 15000 });
  const dialog = refView(page, '#13 Update prices');
  await dialog.getByRole('button', { name: 'Merge pull request…' }).click();
  await page.waitForFunction(() => window.mergeCalls.length === 1);
  await dialog.getByRole('button', { name: 'Merge pull request…' }).click();
  await dialog.getByRole('region', { name: 'Confirm merge' }).getByText('bbbbbbb').waitFor();
  assert.deepEqual(await page.evaluate(() => window.mergeCalls), [old, moved]);
  await page.close();
});

test('merge confirmation appears above review controls with focus, and step-failed shows GitHub refusal text', { timeout: 60000 }, async (t) => {
  const { openDist, LIST, HISTORY, smallButtons } = await import('./next-live-shared.mjs');
  const { server, browser } = await openDist(t);
  const page = await browser.newPage({ viewport: { width: 1280, height: 820 }, hasTouch: true });
  const repo = 'example/shop', sha = 'a'.repeat(40);
  const history = HISTORY.map(e => e.cursor === 7 ? { ...e, data: { ...e.data, content: { type: 'text', text: 'Review #13.' } } } : e);
  await page.addInitScript(({ LIST, history, repo, sha }) => {
    window.p9 = { chat: async (action, body) => {
      if (action === 'list') return { status: 200, body: { conversations: LIST, lists: {} } };
      if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: 'Card shop', github: { repo, folder: 'checkout' } }] } };
      if (action === 'events' && body.only) return { status: 200, body: { events: history.filter(e => body.only.includes(e.conversation)), cursor: 8 } };
      if (action === 'githubReview') return { status: 200, body: { repo, number: 13, account: 'sam', author: 'ann', mine: false, state: 'OPEN', draft: false, head: sha, chat: null, how: null, choices: [], reviewed: null, merge: 'me', auto: { on: false, stale: false, offered: false, why: 'repo', ended: false } } };
      if (action === 'githubReference' && !body.merge && !body.kept) return { status: 200, body: {
        repo, number: 13, title: 'Update prices', kind: 'pull', state: 'OPEN', canMerge: true, head: sha, url: `https://github.com/${repo}/pull/13`, comments: [], checks: [],
      } };
      if (action === 'githubReference' && body.kept) return { status: 404, body: { error: 'not-kept' } };
      if (action === 'githubReference' && body.merge) {
        if (body.merge.confirm === 'tok') return { status: 409, body: { error: 'step-failed', step: 'merge-pr', output: 'Required status check missing' } };
        return { status: 409, body: { error: 'confirm-merge', token: 'tok', title: 'Update prices', repo, base: 'main', method: 'squash', prHead: sha } };
      }
      return new Promise(() => {});
    } };
  }, { LIST, history, repo, sha });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  await page.getByRole('button', { name: linkName(13) }).click({ timeout: 15000 });
  const dialog = refView(page, '#13 Update prices');
  await dialog.getByRole('button', { name: 'Approve' }).waitFor();
  await dialog.getByRole('button', { name: 'Merge pull request…' }).click();
  const confirm = dialog.getByRole('region', { name: 'Confirm merge' });
  await confirm.waitFor();
  const order = await dialog.evaluate((el) => {
    const c = el.querySelector('section[aria-label="Confirm merge"]');
    const r = el.querySelector('section[aria-label="Your review"]');
    return c && r ? Boolean(c.compareDocumentPosition(r) & Node.DOCUMENT_POSITION_FOLLOWING) : false;
  });
  assert.equal(order, true, 'Confirm merge sits directly below pr-actions, above Your review');
  assert.equal(await page.evaluate(() => document.activeElement?.textContent), 'Cancel', 'focus lands on Cancel: a second Enter never merges');
  const ring = await confirm.getByRole('button', { name: 'Cancel' }).evaluate(async (b) => {
    await Promise.all(b.getAnimations().map((a) => a.finished.catch(() => {}))); // the ring fades in
    return getComputedStyle(b).boxShadow;
  });
  assert.match(ring, /0px 0px 0px 3px/, 'and its ring shows it, after a mouse click too');
  if (!process.env.GITHUB_ACTIONS) {
    await page.waitForTimeout(300);
    console.log('P9_SHOT pr-view-merge-confirm-desktop-dark ' + (await page.screenshot()).toString('base64'));
  }
  assert.deepEqual(await smallButtons(confirm.getByRole('button')), []);
  await confirm.getByRole('button', { name: 'Confirm merge' }).click();
  await dialog.locator('[data-slot="pr-merge-error"]').filter({ hasText: 'GitHub did not merge it: Required status check missing' }).waitFor();
  await page.close();
});
