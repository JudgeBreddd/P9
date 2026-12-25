// The PR view's Comments tab on the built /next: threads with Reply and Resolve, Comment, and 👍, with a bridge
// answering as the daemon does (pr-comments.mjs; its own tests are in pr-comments.test.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDist, smallButtons, sticksOut, LIST, HISTORY } from './next-live-shared.mjs';

const FINDINGS = 'Verdict: needs a fix.\n\n```json\n{"findings":[{"n":1,"file":"cart.mjs:4","summary":"Rounds twice"}]}\n```';
const at = (h) => `2026-12-01T${h}:00:00Z`, said = (id, h, author, body, more) => ({ id, body, author, association: 'OWNER', at: at(h), up: { count: 0, mine: false }, ...more });
const thread = (id, comments, more) => ({ id, path: 'cart.mjs', line: 4, resolved: false, outdated: false, canReply: true, canResolve: true, missing: 0, comments, ...more });
const TALK = { repo: 'example/shop', number: 13, account: 'sam', locked: false, missing: { comments: 0, reviews: 0, threads: 0 },
  comments: [said('IC_1', '08', 'ann', FINDINGS, { up: { count: 2, mine: false } }), said('IC_2', '12', 'ann', 'Ship it after that. <img src=x onerror="window.ran=1">', { up: null })],
  reviews: [said('PRR_1', '09', 'ann', 'One thing in the cart.', { state: 'CHANGES_REQUESTED' })],
  threads: [thread('PRRT_1', [said('PRRC_1', '10', 'ann', 'Round **once**.'), said('PRRC_2', '11', 'sam', '1 fixed')]),
    thread('PRRT_2', [said('PRRC_3', '07', 'ann', 'Old name.')], { path: 'apps/shop/checkout/totals.mjs', line: 120, resolved: true, outdated: true }),
    thread('PRRT_3', [said('PRRC_4', '13', 'kim', 'Why not here?')], { canResolve: false, missing: 3 })] };
const PULL = { repo: 'example/shop', number: 13, kind: 'pull', url: 'https://github.com/example/shop/pull/13', title: 'Fix card checkout', state: 'OPEN', draft: false, author: 'sam', branch: 'fix-cards', base: 'main',
  head: 'a'.repeat(40), body: 'Cards keep their cents.', checks: [], commits: [], comments: [{ id: 1, body: 'From the old list.', author: 'ann', at: at('08'), association: 'OWNER' }], commentsIncomplete: false, canMerge: true };
const still = (page) => page.evaluate(async () => { await new Promise(r => setTimeout(r, 400)); await Promise.race([Promise.allSettled(document.getAnimations().filter(a => a.effect?.getTiming().iterations !== Infinity).map(a => a.finished)), new Promise(r => setTimeout(r, 3000))]); });

// window.talk: the read's answer; window.replies: the answers to the next acts, in order (then: done). An act that is
// done changes window.talk as GitHub would.
async function openTalk(t, { server, browser }, { talk = {}, pull = {}, answer, phone = false } = {}) {
  const context = await browser.newContext(phone ? { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true } : { viewport: { width: 1440, height: 900 } });
  t.after(() => context.close());
  const page = await context.newPage(), errors = []; page.on('pageerror', e => errors.push(e.message));
  const history = HISTORY.map(e => e.cursor === 7 ? { ...e, data: { ...e.data, content: { type: 'text', text: 'Look at #13.' } } } : e);
  await page.addInitScript(({ list, history, pull, talk, answer }) => {
    Object.assign(window, { acts: [], ops: {}, replies: [], pull, talk, answer, reads: 0, others: [] });
    const all = () => [...window.talk.comments, ...window.talk.reviews, ...window.talk.threads.flatMap(t => t.comments)];
    const done = (b) => { const mine = { id: 'NEW' + window.acts.length, body: b.text, author: 'sam', association: 'OWNER', at: '2026-12-02T08:00:00Z', up: { count: 0, mine: false } }, T = window.talk.threads.find(t => t.id === b.thread);
      if (b.act === 'comment') window.talk.comments.push(mine); if (b.act === 'reply') T.comments.push(mine); if (b.act === 'resolve') T.resolved = b.on;
      if (b.act === 'like') { const c = all().find(c => c.id === b.comment); c.up = { mine: b.on, count: c.up.count + (b.on ? 1 : -1) }; } return { status: 200, body: { ok: true } }; };
    window.p9 = { chat: async (action, body) => {
      if (action === 'list') return { status: 200, body: { conversations: list, lists: {} } };
      if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: 'Card shop', github: { repo: 'example/shop', folder: 'checkout' } }] } };
      if (action === 'events' && body.only) return { status: 200, body: { events: history.filter(e => body.only.includes(e.conversation)), cursor: 8 } };
      if (action === 'githubReference') return body.merge ? { status: 200, body: { merged: true } } : window.pullAnswer ?? { status: 200, body: window.pull };
      if (action === 'githubComments' && !body.act) { window.reads++; await window.hold; return window.answer ?? { status: 200, body: structuredClone(window.talk) }; }
      if (action === 'githubComments') { if (!window.ops[body.op]) { window.acts.push(body.act); window.ops[body.op] = (async () => { await new Promise(r => setTimeout(r, 300)); await window.gate; return window.replies.shift() ?? done(body.act); })(); } return window.ops[body.op]; }
      if (['prompt', 'githubReview'].includes(action) && (body.act || action === 'prompt')) window.others.push(action);
      return new Promise(() => {});
    } };
  }, { list: LIST, history, pull: { ...PULL, ...pull }, talk: { ...structuredClone(TALK), ...talk }, answer });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  const dialog = page.locator('[data-slot="github-reference"]'), link = page.getByRole('button', { name: /^#13( \(open\))?$/ }).first();
  for (let left = 6; ; left--) {
    if (!await dialog.count()) await link.click({ timeout: 15000 });
    try { await dialog.getByRole('tab', { name: /^Comments/ }).waitFor({ timeout: 3000 }); break; } catch (e) { if (!left) throw e; }
  }
  const tab = (name) => dialog.getByRole('tab', { name: new RegExp('^' + name) }).click();
  // A pull request's are read at once (the personal info check counts them), an issue's once the tab is opened.
  if (pull.kind === 'issue') assert.equal(await page.evaluate(() => window.reads), 0); else await page.waitForFunction(() => window.reads === 1);
  await tab('Comments');
  await page.waitForFunction(() => window.reads === 1);
  const shot = async (name) => { await still(page); if (!process.env.GITHUB_ACTIONS) console.log(`P9_SHOT ${name} ` + (await page.screenshot()).toString('base64')); };
  const at = (id) => dialog.locator(`[data-thread="${id}"]`), up = (id) => dialog.locator(`[data-comment="${id}"]`).getByRole('button', { name: /^Agree with this comment/ });
  return { page, errors, dialog, link, tab, shot, at, up, box: dialog.getByRole('region', { name: 'New comment' }), acts: () => page.evaluate(() => window.acts), replies: (...r) => page.evaluate((r) => window.replies.push(...r), r) };
}
const ON = { repo: 'example/shop', account: 'sam' };

test('threads keep their replies together; reply, resolve, unresolve and comment go once and show', { timeout: 90000 }, async (t) => {
  const p = await openTalk(t, await openDist(t));
  await p.at('PRRT_1').waitFor();
  const order = () => p.dialog.locator('[data-comment]').evaluateAll(cs => cs.map(c => c.dataset.comment));
  assert.deepEqual(await order(), ['IC_1', 'PRR_1', 'PRRC_1', 'PRRC_2', 'IC_2', 'PRRC_4'], 'by time, a thread where it began, resolved ones folded');
  assert.match(await p.dialog.locator('[data-comment="IC_1"]').innerText(), /Rounds twice\s*fixed/, 'a reply in a thread settles a finding');
  await p.dialog.locator('[data-comment="PRR_1"]').getByText('Requested changes').waitFor();
  await p.at('PRRT_3').getByText('3 earlier replies not shown').waitFor();
  await p.at('PRRT_3').getByText('GitHub does not let sam resolve this').waitFor();
  assert.equal(await p.at('PRRT_3').getByRole('button', { name: 'Resolve' }).isDisabled(), true);
  await p.shot('comments-desktop');

  const reply = p.at('PRRT_1').getByLabel('Reply');
  assert.equal(await p.at('PRRT_1').getByRole('button', { name: 'Reply' }).isDisabled(), true);
  await reply.fill('Done in the next commit.');
  assert.equal(await p.at('PRRT_1').locator('[data-slot="posts-as"]').innerText(), 'Posts as sam on example/shop');
  await p.tab('Overview'); await p.tab('Comments');
  assert.equal(await reply.inputValue(), 'Done in the next commit.', 'another tab does not lose the words');
  await p.shot('comments-reply-desktop');
  await p.at('PRRT_1').getByRole('button', { name: 'Reply' }).dblclick();
  await p.at('PRRT_1').locator('[data-comment="NEW1"]').getByText('Done in the next commit.').waitFor();
  await p.page.waitForFunction(() => document.querySelector('[data-thread="PRRT_1"] textarea').value === '');
  await p.at('PRRT_1').getByRole('button', { name: 'Resolve' }).click();
  await p.at('PRRT_1').waitFor({ state: 'detached' });
  await p.dialog.getByRole('button', { name: 'Show 2 resolved threads' }).click();
  await p.at('PRRT_2').getByText('Outdated').waitFor();
  await p.shot('comments-resolved-desktop');
  await p.at('PRRT_1').getByRole('button', { name: 'Unresolve' }).click();
  await p.dialog.getByRole('button', { name: 'Hide 1 resolved thread' }).waitFor();
  assert.equal(await p.box.locator('[data-slot="posts-as"]').innerText(), 'Posts as sam on example/shop');
  await p.box.getByLabel('Comment').fill('Thanks, all.'); await p.box.getByRole('button', { name: 'Comment' }).click();
  await p.dialog.locator('[data-comment="NEW4"]').getByText('Thanks, all.').waitFor();
  assert.deepEqual(await p.acts(), [{ act: 'reply', thread: 'PRRT_1', text: 'Done in the next commit.', ...ON }, { act: 'resolve', thread: 'PRRT_1', on: true, ...ON }, { act: 'resolve', thread: 'PRRT_1', on: false, ...ON }, { act: 'comment', text: 'Thanks, all.', ...ON }]);
  assert.equal(await p.page.evaluate(() => window.ran), undefined, 'a comment\'s HTML does not run');
  assert.deepEqual(p.errors, []);
});

test('a failed post keeps the words and says why; 👍 adds and takes back only his, goes back when refused, and approves nothing', { timeout: 90000 }, async (t) => {
  const p = await openTalk(t, await openDist(t), { talk: { missing: { comments: 1, reviews: 2, threads: 20 } } });
  await p.dialog.getByText('1 older comment and 2 older reviews not shown.').waitFor();
  await p.dialog.getByRole('tab', { name: /^Comments\s*7$/ }).waitFor(); // the tab counts what it lists
  await p.dialog.getByText('20 older threads not shown, so some may still be open.').waitFor();
  await p.replies({ status: 409, body: { error: 'github-refused', output: 'Must have write access.' } }, { status: 502, body: { error: 'post-unknown' } });
  await p.at('PRRT_1').getByLabel('Reply').fill('Keep me.'); await p.at('PRRT_1').getByRole('button', { name: 'Reply' }).click();
  await p.at('PRRT_1').getByText('GitHub refused it: Must have write access.').waitFor();
  await p.box.getByLabel('Comment').fill('Me too.'); await p.box.getByRole('button', { name: 'Comment' }).click();
  await p.box.getByText('GitHub did not say whether it was posted.').waitFor(); await p.page.waitForFunction(() => window.reads === 2);
  assert.deepEqual([await p.at('PRRT_1').getByLabel('Reply').inputValue(), await p.box.getByLabel('Comment').inputValue()], ['Keep me.', 'Me too.']);
  await p.shot('comments-failed-desktop');

  const up = p.up('IC_1'), is = async (n, on) => { await p.page.waitForFunction(([n, on]) => { const b = document.querySelector('[data-comment="IC_1"] [aria-pressed]'); return !b.disabled && b.textContent === n && b.getAttribute('aria-pressed') === on; }, [n, on]); };
  assert.equal(await p.up('IC_2').count(), 0, 'none where GitHub takes none');
  await up.hover(); await p.page.getByText('Agree with this comment. Does not approve the PR.', { exact: true }).waitFor();
  await up.click(); await is('3', 'true'); await p.shot('comments-like-desktop');
  await up.click(); await is('2', 'false');
  await p.replies({ status: 409, body: { error: 'github-refused', output: 'No.' } });
  await up.click(); await p.dialog.locator('[data-comment="IC_1"]').getByText('GitHub refused it: No.').waitFor(); await is('2', 'false');
  assert.deepEqual((await p.acts()).slice(2), [true, false, true].map(on => ({ act: 'like', comment: 'IC_1', on, ...ON })));
  assert.deepEqual(await p.page.evaluate(() => window.others), [], 'no chat and no review heard of it');
  assert.deepEqual(p.errors, []);
});

test('words outlive a failed read and a closed view, and a reply goes once though its thread is folded meanwhile', { timeout: 90000 }, async (t) => {
  const p = await openTalk(t, await openDist(t)), reply = p.at('PRRT_1').getByLabel('Reply');
  await reply.fill('Half a thought.'); await p.box.getByLabel('Comment').fill('And one more.');
  await p.page.evaluate(() => { window.pullAnswer = { status: 502, body: { error: 'gh-error' } }; });
  await p.dialog.getByRole('button', { name: 'Merge pull request…' }).click();
  const notRead = p.dialog.getByText('Not read again: GitHub did not answer.');
  await notRead.waitFor();
  assert.deepEqual([await reply.inputValue(), await p.box.getByLabel('Comment').inputValue()], ['Half a thought.', 'And one more.']);
  await p.page.evaluate(() => { window.pullAnswer = undefined; });
  await p.dialog.getByRole('button', { name: 'Retry' }).click(); await notRead.waitFor({ state: 'detached' });
  assert.deepEqual([await reply.inputValue(), await p.box.getByLabel('Comment').inputValue()], ['Half a thought.', 'And one more.']);

  // Closed while it posts, and refused: the reason is said, and the words are there when it opens again.
  await p.replies({ status: 409, body: { error: 'github-refused', output: 'Not now.' } });
  await p.at('PRRT_1').getByRole('button', { name: 'Reply' }).click(); await p.page.keyboard.press('Escape');
  await p.page.getByText('Your reply did not go through').waitFor();
  await p.dialog.waitFor({ state: 'detached' }); await p.link.click(); await p.tab('Comments');
  assert.equal(await reply.inputValue(), 'Half a thought.');

  // Opened again before GitHub answers, and the answer is not known: the open view reads once more, so a reply that landed shows.
  await p.page.evaluate(() => { window.gate = new Promise(r => { window.answerNow = r; }); });
  await p.replies({ status: 502, body: { error: 'post-unknown' } });
  await p.at('PRRT_1').getByRole('button', { name: 'Reply' }).click(); await p.page.keyboard.press('Escape');
  await p.dialog.waitFor({ state: 'detached' }); await p.link.click(); await p.tab('Comments');
  await p.at('PRRT_1').getByRole('button', { name: 'Posting…' }).waitFor();
  const reads = await p.page.evaluate(() => { const n = window.reads; window.gate = undefined; window.answerNow(); return n; });
  await p.page.waitForFunction((n) => window.reads === n + 1, reads);
  await p.at('PRRT_1').getByRole('button', { name: 'Reply' }).waitFor(); assert.equal(await reply.inputValue(), 'Half a thought.');

  // The words leave the box once posted; folding the thread while it is read again does not bring Reply back.
  await p.dialog.getByRole('button', { name: 'Show 1 resolved thread' }).click();
  const old = p.at('PRRT_2');
  await p.page.evaluate(() => { window.hold = new Promise(r => { window.release = r; }); });
  await old.getByLabel('Reply').fill('Only once.'); await old.getByRole('button', { name: 'Reply' }).click();
  await p.page.waitForFunction(() => document.querySelector('[data-thread="PRRT_2"] textarea').value === '');
  await p.dialog.getByRole('button', { name: 'Hide 1 resolved thread' }).click(); await p.dialog.getByRole('button', { name: 'Show 1 resolved thread' }).click();
  assert.deepEqual([await old.getByLabel('Reply').inputValue(), await old.getByRole('button', { name: 'Posting…' }).isDisabled()], ['', true]);
  await p.page.evaluate(() => { window.release(); window.hold = undefined; });
  await old.getByText('Only once.').waitFor(); await old.getByRole('button', { name: 'Reply' }).waitFor();
  assert.deepEqual((await p.acts()).map(a => a.text), ['Half a thought.', 'Half a thought.', 'Only once.']);
  assert.deepEqual(p.errors, []);
});

test('an issue has the same box without threads; a P9 without this read, or a failed one, shows the plain list', { timeout: 90000 }, async (t) => {
  const dist = await openDist(t);
  const issue = await openTalk(t, dist, { pull: { kind: 'issue', head: undefined }, talk: { comments: [said('IC_1', '08', 'ann', 'Same here.')], reviews: [], threads: [] } });
  await issue.box.getByLabel('Comment').fill('Looking.'); await issue.box.getByRole('button', { name: 'Comment' }).click();
  await issue.dialog.locator('[data-comment="NEW1"]').waitFor();
  assert.equal(await issue.dialog.locator('[data-slot="review-thread"], [data-slot="resolved-threads"]').count(), 0);
  const old = await openTalk(t, dist, { answer: { status: 404, body: {} } });
  await old.dialog.getByText('From the old list.').waitFor();
  assert.equal(await old.dialog.getByRole('alert').count(), 0);
  const failed = await openTalk(t, dist, { answer: { status: 502, body: { error: 'gh-signed-out' } } });
  await failed.dialog.getByText('GitHub is signed out on the machine running P9').waitFor(); await failed.dialog.getByText('From the old list.').waitFor();
  await failed.page.evaluate(() => { window.answer = undefined; }); await failed.dialog.getByRole('button', { name: 'Retry' }).click();
  await failed.at('PRRT_1').waitFor();
  assert.deepEqual([...issue.errors, ...old.errors, ...failed.errors], []);
});

test('on a phone the threads and boxes fit, and the buttons are big enough to press', { timeout: 90000 }, async (t) => {
  const p = await openTalk(t, await openDist(t), { phone: true });
  await p.at('PRRT_1').getByLabel('Reply').fill('Done.');
  await p.shot('comments-phone');
  await p.dialog.getByRole('button', { name: 'Show 1 resolved thread' }).click(); await p.at('PRRT_2').scrollIntoViewIfNeeded();
  await p.shot('comments-resolved-phone');
  assert.deepEqual(await sticksOut(p.page, '[data-slot="github-reference"]'), []);
  await p.box.getByRole('textbox').fill('Ship it.');
  for (const b of [p.dialog.locator('[data-slot="resolved-threads"]'), p.at('PRRT_1').getByRole('button', { name: /^(Reply|Resolve)$/ }), p.at('PRRT_2').getByRole('button', { name: 'Unresolve' }), p.box.getByRole('button', { name: 'Comment' })]) assert.deepEqual(await smallButtons(b), []);
  assert.ok((await p.up('IC_1').boundingBox()).height >= 35);
  assert.deepEqual(p.errors, []);
});
