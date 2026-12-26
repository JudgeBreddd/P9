// The PR view's Manage line on the built /next, with a bridge answering as the daemon does (pr-manage.mjs; its own tests
// are in pr-manage.test.mjs): Update branch, Continue, labels, people, draft, close and reopen.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDist, smallButtons, sticksOut, LIST, HISTORY, B } from './next-live-shared.mjs';

const HEAD = 'a'.repeat(40), OLD = { id: B, title: 'Old chat', archived: false };
const PULL = { repo: 'example/shop', number: 13, kind: 'pull', url: 'https://github.com/example/shop/pull/13', title: 'Fix card checkout', state: 'OPEN', draft: false, author: 'sam',
  branch: 'fix-cards', base: 'main', head: HEAD, body: 'Cards keep their cents.', checks: [], commits: [], comments: [], commentsIncomplete: false, canMerge: true };
const MANAGE = { repo: PULL.repo, number: 13, account: 'sam', state: 'OPEN', draft: false, head: HEAD, author: 'sam', base: 'main', behind: 2, conflicts: false,
  labels: [{ name: 'bug', color: 'd93f0b' }], assignees: [], reviewers: [], teams: ['shop/crew'], choices: { labels: [{ name: 'bug', color: 'd93f0b' }, { name: 'checkout', color: '0e8a16' }], people: ['ann', 'sam'] },
  can: { triage: true, edit: true, close: true, reopen: true, branch: true }, chat: OLD, text: 'Carry on with #13.' };
const confirm = (more) => ({ status: 409, body: { error: 'confirm-manage', token: 'tok', account: 'sam', repo: PULL.repo, number: 13, title: PULL.title, ...more } });

// window.manage: what the read answers; window.replies: the answers to the next acts, in order (then: done).
async function openPr(t, { server, browser }, { manage = {}, phone = false } = {}) {
  const context = await browser.newContext(phone ? { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true } : { viewport: { width: 1440, height: 900 } });
  t.after(() => context.close());
  const page = await context.newPage(), errors = []; page.on('pageerror', (e) => errors.push(e.message));
  await page.addInitScript(({ list, history, pull, manage }) => {
    window.acts = []; window.replies = []; window.unarchived = []; window.manage = manage;
    window.p9 = { chat: async (action, body) => {
      if (action === 'list') return { status: 200, body: { conversations: list, lists: {} } };
      if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: 'Card shop', github: { repo: 'example/shop', folder: 'checkout' } }] } };
      if (action === 'events' && body.only) return { status: 200, body: { events: history.filter((e) => body.only.includes(e.conversation)), cursor: 8 } };
      if (action === 'githubReference') return { status: 200, body: { ...pull, state: window.manage.state ?? 'OPEN', draft: window.manage.draft, canMerge: !window.manage.draft } };
      if (action === 'githubReview') return { status: 404, body: null };
      if (action === 'githubManage' && !body.act) return window.manage.status ? window.manage : { status: 200, body: window.manage };
      if (action === 'githubManage') { window.acts.push(body.act); return window.replies.shift() ?? { status: 200, body: { done: body.act.act } }; }
      return new Promise(() => {});
    } };
  }, { list: LIST.map((c) => c.id === B ? { ...c, project: 'p1' } : c), history: HISTORY.map((e) => e.cursor === 7 ? { ...e, data: { ...e.data, content: { type: 'text', text: 'Look at #13.' } } } : e), pull: PULL, manage: { ...MANAGE, ...manage } });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  const dialog = page.locator('[data-slot="github-reference"]'), link = page.getByRole('button', { name: /^#13( \(open\))?$/ }).first(), slot = (name) => dialog.locator(`[data-slot="${name}"]`);
  // The view's code loads just after the page, and a click before that opens nothing: pressed again until it is there.
  for (let left = 6; ; left--) {
    if (!await dialog.count()) await link.click({ timeout: 15000 });
    try { await dialog.getByText('Cards keep their cents.').waitFor({ timeout: 3000 }); break; } catch (e) { if (!left) throw e; }
  }
  const box = (name) => dialog.getByRole('region', { name, exact: true }), button = (name) => slot('pr-manage').getByRole('button', { name, exact: true });
  // Dark, then light: the colours fade, so each waits.
  const shot = async (name) => {
    if (process.env.GITHUB_ACTIONS) return;
    for (const theme of ['', '-light']) {
      await page.evaluate((light) => document.documentElement.classList.toggle('dark', !light), !!theme);
      await page.waitForTimeout(700);
      console.log(`P9_SHOT ${name}${theme} ` + (await page.screenshot()).toString('base64'));
    }
    await page.evaluate(() => document.documentElement.classList.add('dark'));
  };
  return { page, errors, dialog, slot, box, button, shot, acts: () => page.evaluate(() => window.acts), replies: (...r) => page.evaluate((r) => window.replies.push(...r), r),
    now: (over) => page.evaluate((over) => { window.manage = { ...window.manage, ...over }; }, over) };
}

test('Update branch says how far behind, asks first and names the commit; a rebase under a working chat is refused by name', { timeout: 90000 }, async (t) => {
  const p = await openPr(t, await openDist(t));
  assert.equal(await p.slot('pr-behind').innerText(), '2 commits behind main');
  await p.shot('pr-manage-desktop');
  await p.replies(confirm({ act: 'update', method: 'MERGE', base: 'main', behind: 2 }), { status: 200, body: { done: 'update', told: [OLD] } });
  await p.button('Update branch…').click();
  assert.match(await p.box('Confirm update').innerText(), /Merge main into #13 in example\/shop as sam\? It is 2 commits behind\.\s+Its checks run again, and an approval covers only the earlier commit\./);
  await p.shot('pr-manage-update-desktop');
  await p.now({ behind: 0 });
  await p.button('Update it').click();
  await p.slot('pr-managed').getByText('GitHub is updating the branch, and its checks run again. Told to fetch it first:').waitFor();
  await p.slot('pr-status-branch').getByText('Up to date with main').waitFor();
  assert.equal(await p.slot('pr-behind').count(), 0, 'the header says it; Manage does not say it again');
  assert.equal(await p.button('Update branch…').count(), 0);
  const act = { act: 'update', method: 'MERGE', prHead: HEAD, repo: 'example/shop' };
  assert.deepEqual(await p.acts(), [act, { ...act, confirm: 'tok' }]);
  await p.now({ behind: 1 }); await p.page.keyboard.press('Escape');
  const q = await openPr(t, await openDist(t));
  await q.replies({ status: 409, body: { error: 'chat-working', chat: OLD } });
  await q.button('Update with rebase…').click();
  await q.slot('pr-manage-error').getByText(/^The chat Old chat is working on this branch/).waitFor();
  assert.deepEqual([...p.errors, ...q.errors], []);
});

test('conflicts offer no update; no right to change it offers nothing; a P9 without the route shows no line', { timeout: 120000 }, async (t) => {
  const dist = await openDist(t), none = { triage: false, edit: false, close: false, reopen: false, branch: false };
  const p = await openPr(t, dist, { manage: { conflicts: true } });
  assert.equal(await p.slot('pr-behind').innerText(), '2 commits behind main. It has conflicts, so it can’t be updated here');
  assert.equal(await p.button('Update branch…').count(), 0);
  const q = await openPr(t, dist, { manage: { can: none } });
  await q.button('Manage').click();
  await q.box('Labels, people and state').getByText('sam may not change this pull request.').waitFor();
  assert.equal(await q.button('Update branch…').count(), 0);
  const r = await openPr(t, dist, { manage: { status: 404, body: null } });
  await r.slot('pr-manage').waitFor({ state: 'detached' });
  assert.deepEqual([...p.errors, ...q.errors, ...r.errors], []);
});

test('Continue shows its words, takes an edit and goes once; an archived chat is unarchived first; none starts one', { timeout: 120000 }, async (t) => {
  const dist = await openDist(t), p = await openPr(t, dist), words = p.dialog.getByLabel('Message to its chat');
  await p.button('Continue…').click();
  assert.equal(await words.inputValue(), 'Carry on with #13.');
  assert.deepEqual(await p.acts(), [], 'nothing goes before Send');
  await words.fill('Finish the tests on #13.');
  await p.shot('pr-continue-desktop');
  await p.button('Send').click();
  await p.slot('pr-managed').getByText('Sent to').waitFor();
  assert.deepEqual(await p.acts(), [{ act: 'continue', chat: B, text: 'Finish the tests on #13.', repo: 'example/shop' }]);
  await p.slot('pr-managed').getByRole('button', { name: 'Old chat' }).click();
  await p.dialog.waitFor({ state: 'hidden' });
  const q = await openPr(t, dist, { manage: { chat: { ...OLD, archived: true } } });
  await q.button('Continue…').click();
  await q.box('Continue').getByRole('button', { name: 'Unarchive' }).waitFor();
  assert.equal(await q.box('Continue').getByRole('button', { name: 'Send' }).count(), 0);
  const r = await openPr(t, dist, { manage: { chat: null } });
  await r.button('Start a chat…').click();
  await r.box('Continue').getByRole('button', { name: 'Start a chat', exact: true }).waitFor();
  assert.deepEqual([...p.errors, ...q.errors, ...r.errors], []);
});

test('labels, people, draft and close on a phone: one act each, close asks first, and reopen after', { timeout: 90000 }, async (t) => {
  const p = await openPr(t, await openDist(t), { phone: true }), more = p.box('Labels, people and state');
  await p.button('Manage').click();
  await more.getByText('Also asked: shop/crew').waitFor();
  assert.deepEqual(await smallButtons(more.getByRole('button')), []);
  await more.getByRole('button', { name: /^Labels/ }).click();
  await p.page.getByRole('menuitemcheckbox', { name: 'checkout' }).waitFor();
  await p.shot('pr-manage-labels-phone');
  await p.page.getByRole('menuitemcheckbox', { name: 'checkout' }).click();
  await more.getByRole('button', { name: /^Reviewers/ }).click();
  await p.page.getByRole('menuitemcheckbox', { name: 'ann' }).waitFor();
  assert.deepEqual(await p.page.getByRole('menuitemcheckbox').allInnerTexts(), ['ann'], 'its author is not offered');
  await p.page.getByRole('menuitemcheckbox', { name: 'ann' }).click();
  await more.getByRole('button', { name: 'Make it a draft' }).click();
  await p.page.waitForFunction(() => window.acts.length === 3);
  await p.replies(confirm({ act: 'close' }));
  await more.getByRole('button', { name: 'Close…' }).click();
  assert.match(await p.box('Confirm close').innerText(), /Close #13 Fix card checkout in example\/shop as sam, without merging it\?/);
  assert.deepEqual(await sticksOut(p.page, '[data-slot="github-reference"]'), []);
  await p.shot('pr-manage-close-phone');
  assert.deepEqual(await smallButtons(p.box('Confirm close').getByRole('button')), []);
  await p.now({ state: 'CLOSED' });
  await p.button('Close it').click();
  await more.getByRole('button', { name: 'Reopen' }).waitFor();
  assert.deepEqual(await smallButtons(more.getByRole('button', { name: 'Reopen' })), []);
  assert.equal(await p.button('Continue…').count(), 0);
  const repo = 'example/shop';
  assert.deepEqual(await p.acts(), [{ act: 'label', name: 'checkout', on: true, repo }, { act: 'reviewer', name: 'ann', on: true, repo }, { act: 'draft', repo }, { act: 'close', repo }, { act: 'close', repo, confirm: 'tok' }]);
  assert.deepEqual(p.errors, []);
});

test('a draft: Ready for review stands where Merge does, and Merge takes its place; no right to it shows none', { timeout: 120000 }, async (t) => {
  const dist = await openDist(t);
  for (const phone of [false, true]) {
    const size = phone ? 'phone' : 'desktop', p = await openPr(t, dist, { phone, manage: { draft: true, behind: 0 } });
    const ready = p.slot('pr-actions').getByRole('button', { name: 'Ready for review' }), merge = p.slot('pr-actions').getByRole('button', { name: 'Merge pull request…' });
    await ready.waitFor();
    assert.equal(await merge.count(), 0);
    assert.equal(await ready.evaluate((b) => b.parentElement.previousElementSibling.dataset.slot), 'pr-work', 'right after Work on PR, as Merge is');
    assert.deepEqual([phone ? await smallButtons(ready) : [], await sticksOut(p.page, '[data-slot="github-reference"]')], [[], []]);
    await p.shot(`pr-draft-ready-${size}`);
    await p.button('Manage').click();
    assert.equal(await p.box('Labels, people and state').getByRole('button', { name: /Ready for review|Make it a draft/ }).count(), 0, 'one Ready for review, not two');
    // Refused, then done.
    await p.replies({ status: 409, body: { error: 'step-failed', output: 'No.' } });
    await ready.click();
    await p.slot('pr-manage-error').getByText('GitHub refused it: No.').waitFor();
    await p.now({ draft: false });
    await ready.click();
    await merge.waitFor(); await ready.waitFor({ state: 'detached' });
    await p.box('Labels, people and state').getByRole('button', { name: 'Make it a draft' }).waitFor();
    assert.deepEqual(await p.acts(), [{ act: 'ready', repo: 'example/shop' }, { act: 'ready', repo: 'example/shop' }]);
    assert.deepEqual(p.errors, []);
  }
  const none = await openPr(t, dist, { manage: { draft: true, can: { ...MANAGE.can, edit: false } } });
  await none.button('Manage').waitFor();
  assert.equal(await none.dialog.getByRole('button', { name: 'Ready for review' }).count(), 0);
});

test('Continue on a phone: its buttons are the small size, with room around them for a finger', { timeout: 90000 }, async (t) => {
  const dist = await openDist(t), p = await openPr(t, dist, { phone: true });
  await p.button('Continue…').click();
  await p.box('Continue').getByRole('button', { name: 'Send' }).waitFor();
  assert.deepEqual(await smallButtons(p.box('Continue').getByRole('button', { name: /^(Send|Cancel)$/ })), []);
  assert.deepEqual(await smallButtons(p.box('Continue').getByRole('button', { name: 'Old chat' }), 24), []);
  await p.shot('pr-continue-phone');
  const a = await openPr(t, dist, { phone: true, manage: { chat: { ...OLD, archived: true } } }), un = a.box('Continue').getByRole('button', { name: 'Unarchive' });
  await a.button('Continue…').click();
  await un.waitFor();
  assert.deepEqual(await smallButtons(un), []);
  const q = await openPr(t, dist, { phone: true, manage: { chat: null } });
  await q.button('Start a chat…').click();
  const start = q.box('Continue').getByRole('button', { name: 'Start a chat', exact: true });
  await start.waitFor();
  assert.deepEqual(await smallButtons(start), []);
  assert.deepEqual([...p.errors, ...a.errors, ...q.errors], []);
});
