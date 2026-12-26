// The PR view's chat line and its Approve, Request changes and Ask, on the built /next with a bridge answering as the
// daemon does (pr-review.mjs; its own tests are in pr-review.test.mjs). And the project page's choice for merging.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { openDist, putAway, smallButtons, sticksOut, LIST, HISTORY, A, B } from './next-live-shared.mjs';

const HEAD = 'a'.repeat(40), MOVED = 'b'.repeat(40);
const PULL = { repo: 'example/shop', number: 13, kind: 'pull', url: 'https://github.com/example/shop/pull/13', title: 'Fix card checkout', state: 'OPEN', draft: false, author: 'sam',
  branch: 'fix-cards', base: 'main', head: HEAD, body: 'Cards keep their cents.', checks: [], commits: [], comments: [], commentsIncomplete: false, canMerge: true };
const OLD = { id: B, title: 'Old chat', archived: false }, HERE = { id: A, title: 'Deploy check', archived: false };
const AUTO = { on: false, stale: false, offered: true, why: null, ended: false };
const REVIEW = { repo: PULL.repo, number: 13, account: 'sam', author: 'sam', mine: true, state: 'OPEN', draft: false, head: HEAD, chat: OLD, how: 'branch', choices: [HERE, OLD], reviewed: null, merge: 'me', auto: AUTO };
const THEIRS = { mine: false, author: 'ann' };

// A picture taken once nothing fades any more.
const still = (page) => page.evaluate(async () => { await new Promise(r => setTimeout(r, 400)); await Promise.race([Promise.allSettled(document.getAnimations().filter(a => a.effect?.getTiming().iterations !== Infinity).map(a => a.finished)), new Promise(r => setTimeout(r, 3000))]); });

// window.review: what the read answers; window.replies: the answers to the next sends, in order (then: sent).
async function openPr(t, { server, browser }, { review = {}, phone = false, pull = {} } = {}) {
  const context = await browser.newContext(phone ? { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true } : { viewport: { width: 1440, height: 900 } });
  t.after(() => context.close());
  const page = await context.newPage();
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  const history = HISTORY.map(e => e.cursor === 7 ? { ...e, data: { ...e.data, content: { type: 'text', text: 'Look at #13.' } } } : e);
  await page.addInitScript(({ list, history, pull, review }) => {
    window.acts = []; window.ops = {}; window.replies = []; window.review = review; window.pull = pull;
    window.answers = [];
    window.p9 = { onUpdateAsk: (cb) => { window.askUpdate = cb; }, updateAnswer: async (...a) => { window.answers.push(a); return true; }, chat: async (action, body) => {
      if (action === 'list') return { status: 200, body: { conversations: list, lists: {} } };
      if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: 'Card shop', github: { repo: 'example/shop', folder: 'checkout' } }] } };
      if (action === 'events' && body.only) return { status: 200, body: { events: history.filter(e => body.only.includes(e.conversation)), cursor: 8 } };
      if (action === 'githubReference') return { status: 200, body: window.pull };
      if (action === 'githubReview' && !body.act) return { status: 200, body: window.review };
      // The same operation ID again gets its first answer again, as the daemon's ledger gives it.
      if (action === 'githubReview') { if (!window.ops[body.op]) { window.acts.push(body.act); window.ops[body.op] = window.replies.shift() ?? { status: 200, body: { sent: true, done: body.act.steps, held: false } }; } return window.ops[body.op]; }
      return new Promise(() => {});
    } };
  }, { list: LIST.map(c => c.id === B ? { ...c, project: 'p1' } : c), history, pull: { ...PULL, ...pull }, review: { ...REVIEW, ...review } });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  const dialog = page.locator('[data-slot="github-reference"]'), link = page.getByRole('button', { name: /^#13( \(open\))?$/ }).first();
  // The view's code loads just after the page, and a click before that opens nothing: pressed again until it is there.
  for (let left = 6; ; left--) {
    if (!await dialog.count()) await link.click({ timeout: 15000 });
    try { await dialog.locator('[data-slot="pr-chat"]').getByText(/From chat|No chat|Opened by/).waitFor({ timeout: 3000 }); break; } catch (e) { if (!left) throw e; }
  }
  const shot = async (name) => { await still(page); if (!process.env.GITHUB_ACTIONS) console.log(`P9_SHOT ${name} ` + (await page.screenshot()).toString('base64')); };
  const slot = (name) => dialog.locator(`[data-slot="${name}"]`), button = (name) => slot('pr-review-box').getByRole('button', { name, exact: true }), radio = (name) => slot('pr-review-box').getByRole('radio', { name, exact: true });
  return { page, errors, dialog, slot, button, radio, shot, start: (name) => slot('pr-verdicts').getByRole('button', { name, exact: true }).click(),
    note: (text) => dialog.getByLabel('Your note').fill(text), acts: () => page.evaluate(() => window.acts), replies: (...r) => page.evaluate((r) => window.replies.push(...r), r) };
}
const confirm = (more) => ({ status: 409, body: { error: 'confirm-review', token: 'tok', account: 'sam', repo: 'example/shop', number: 13, title: PULL.title, prHead: HEAD, verdict: 'approve', note: '', merge: 'me', method: null, steps: ['github'], chatTitle: null, ...more } });

test('your own pull request: its chat, what Approve will do, one send, and a link to the chat', { timeout: 90000 }, async (t) => {
  const p = await openPr(t, await openDist(t));
  assert.equal(await p.slot('pr-chat').innerText().then(s => s.replace(/\s+/g, ' ')), 'From chat Old chat Change chat');
  assert.deepEqual(await p.slot('pr-verdicts').getByRole('button').allTextContents(), ['Approve', 'Request changes', 'Ask']);
  assert.equal(await p.slot('pr-ask').count(), 1, 'the chat you are in is another one, so its own Ask stays');
  await p.shot('pr-review-desktop');
  await p.start('Approve');
  assert.match(await p.slot('pr-review-to').innerText(), /Goes to the chat Old chat\. GitHub doesn’t let you approve your own PR/);
  assert.deepEqual(await p.slot('pr-merge-choice').getByRole('radio').evaluateAll(rs => rs.map(r => [r.textContent, r.getAttribute('aria-checked')])), [['I merge', 'true'], ['The agent merges', 'false'], ['Auto-merge', 'false']]);
  await p.slot('pr-merge-choice').getByText('The chat is told not to merge. You merge it yourself.').waitFor();
  assert.deepEqual(await p.acts(), [], 'nothing goes before Send');
  await p.radio('The agent merges').click();
  await p.shot('pr-review-approve-desktop');
  await p.button('Send').click();
  await p.slot('pr-sent').getByText('Sent to').waitFor();
  assert.deepEqual(await p.acts(), [{ act: 'send', repo: 'example/shop', prHead: HEAD, verdict: 'approve', note: '', merge: 'agent', steps: ['chat'], chat: B }]);
  await p.shot('pr-review-sent-desktop');
  await p.slot('pr-sent').getByRole('button', { name: 'Old chat' }).click();
  await p.dialog.waitFor({ state: 'hidden' });
  await p.page.waitForFunction(() => /Old chat/.test(document.querySelector('[data-slot="sidebar-thread-card"][data-active="true"]')?.textContent ?? ''));
  assert.deepEqual(p.errors, []);
});

test('Request changes and Ask need a note; a moved pull request sends nothing and offers Refresh; one Ask in its own chat', { timeout: 90000 }, async (t) => {
  const p = await openPr(t, await openDist(t), { review: { chat: HERE } });
  await p.slot('pr-ask').waitFor({ state: 'detached' });
  await p.start('Request changes');
  assert.equal(await p.button('Send').isDisabled(), true);
  await p.note('Round once.');
  await p.replies({ status: 409, body: { error: 'pr-moved' } });
  await p.button('Send').click();
  await p.slot('pr-review-box').getByText('New commits came since you opened this. Nothing was sent.').waitFor();
  assert.equal(await p.button('Send').isDisabled(), true);
  await p.shot('pr-review-moved-desktop');
  await p.page.evaluate((head) => { window.pull = { ...window.pull, head }; window.review = { ...window.review, head, reviewed: { verdict: 'approve', current: false } }; }, MOVED);
  await p.button('Refresh').click();
  await p.slot('pr-reviewed').getByText('You approved an earlier commit').waitFor();
  assert.equal(await p.acts().then(a => a.length), 1);
  assert.deepEqual(p.errors, []);
});

test('someone else\'s pull request: both by default, asked first with the exact words, and only the chat part is sent again', { timeout: 90000 }, async (t) => {
  const dist = await openDist(t), p = await openPr(t, dist, { review: THEIRS, pull: { author: 'ann' } });
  await p.start('Request changes');
  assert.equal(await p.radio('Both').getAttribute('aria-checked'), 'true');
  await p.note('Round once.\n<b>Then</b> test it.');
  await p.replies(confirm({ verdict: 'changes', note: 'Round once.\n<b>Then</b> test it.', merge: null, steps: ['github', 'chat'], chatTitle: 'Old chat' }), { status: 503, body: { error: 'agent-down', step: 'chat', done: ['github'] } });
  await p.button('Send…').click();
  await p.button('Confirm and send').waitFor();
  assert.equal(await p.slot('pr-review-words').innerText(), 'Round once.\n<b>Then</b> test it.');
  assert.match((await p.slot('pr-review-box').innerText()).replace(/\s+/g, ' '), /as sam: Request changes on #13 Fix card checkout in example\/shop, commit aaaaaaa\..*Everyone who can see the pull request can read it/);
  await p.shot('pr-review-confirm-desktop');
  await p.button('Confirm and send').click();
  await p.slot('pr-review-done').getByText('Your review is posted on GitHub. That will not be done twice.').waitFor();
  await p.slot('pr-review-error').getByText('The chat did not take the message (agent-down).').waitFor();
  await p.shot('pr-review-half-desktop');
  await p.button('Send the rest').click();
  await p.slot('pr-sent').getByText('Your review is posted on GitHub.').waitFor();
  assert.deepEqual((await p.acts()).map(a => [a.steps, a.confirm ?? null]), [[['github', 'chat'], null], [['github', 'chat'], 'tok'], [['chat'], null]]);

  // No chat: GitHub only, said plainly; the agent cannot be the one who merges.
  const none = await openPr(t, dist, { review: { ...THEIRS, chat: null, how: null, merge: 'agent' }, pull: { author: 'ann' } });
  assert.match(await none.slot('pr-chat').innerText(), /^Opened by ann/);
  await none.start('Approve');
  assert.deepEqual([await none.radio('The agent merges').isDisabled(), await none.radio('I merge').getAttribute('aria-checked')], [true, 'true']);
  assert.match(await none.slot('pr-merge-choice').innerText(), /You merge it yourself\./); assert.doesNotMatch(await none.slot('pr-review-box').innerText(), /The chat is told/);
  await none.replies(confirm({}));
  await none.button('Send…').click();
  await none.button('Confirm and send').waitFor(); assert.doesNotMatch(await none.slot('pr-review-box').innerText(), /The chat is told/);
  await none.button('Confirm and send').click();
  await none.slot('pr-sent').getByText('Your review is posted on GitHub.').waitFor();
  assert.deepEqual((await none.acts()).map(a => [a.steps, a.chat]), [[['github'], null], [['github'], null]]);
  assert.deepEqual([...p.errors, ...none.errors], []);
});

test('auto-merge: off with its reason, on with Turn off, and said when new commits ended it; the chat can be changed', { timeout: 90000 }, async (t) => {
  const dist = await openDist(t), p = await openPr(t, dist, { review: { chat: { ...OLD, archived: true }, auto: { ...AUTO, offered: false, why: 'draft' }, merge: 'auto' } });
  await p.slot('pr-chat').getByText('(archived)').waitFor();
  await p.start('Approve');
  await p.slot('pr-review-box').getByText('That chat is archived. Unarchive it first.').waitFor();
  assert.deepEqual([await p.radio('Auto-merge').isDisabled(), await p.radio('I merge').getAttribute('aria-checked')], [true, 'true']);
  await p.slot('pr-merge-choice').getByText('Auto-merge is not offered: this is a draft.').waitFor();
  await p.replies({ status: 200, body: { ...REVIEW, chat: HERE, how: 'you' } });
  await p.slot('pr-chat').getByRole('button', { name: 'Change chat' }).click();
  await p.shot('pr-review-pick-desktop');
  await p.page.getByRole('menuitemradio', { name: 'Deploy check' }).click();
  await p.slot('pr-chat').getByRole('button', { name: 'Deploy check' }).waitFor();
  assert.deepEqual(await p.acts(), [{ act: 'pick', chat: A }]);

  const on = await openPr(t, dist, { review: { auto: { ...AUTO, on: true, offered: false } } });
  await on.start('Approve');
  assert.deepEqual(await on.slot('pr-merge-choice').getByRole('radio').evaluateAll(rs => rs.map(r => [r.disabled, r.getAttribute('aria-checked')])), [[true, 'false'], [true, 'false'], [false, 'true']]);
  await on.shot('pr-review-auto-desktop');
  await on.button('Cancel').click(); await on.start('Request changes');
  await on.slot('pr-review-to').getByText('Auto-merge is turned off first.').waitFor();
  // Auto-merge went off, then the chat refused the words: the line above follows.
  await on.note('Wait.'); await on.replies({ status: 503, body: { error: 'agent-down', step: 'chat', done: [] } });
  await on.page.evaluate(() => { window.review = { ...window.review, auto: { ...window.review.auto, on: false, offered: true } }; });
  await on.button('Send').click();
  await on.slot('pr-auto').waitFor({ state: 'detached' }); await on.slot('pr-review-error').getByText('(agent-down)').waitFor();
  await on.button('Cancel').click();
  await on.page.evaluate(() => { window.review = { ...window.review, auto: { ...window.review.auto, on: true, offered: false } }; });
  await on.start('Ask'); await on.note('x'); await on.replies({ status: 503, body: { error: 'agent-down', step: 'chat', done: [] } }); await on.button('Send').click();
  await on.slot('pr-auto').waitFor(); await on.button('Cancel').click();
  await on.replies({ status: 502, body: { error: 'step-failed', step: 'auto-off', output: 'No.' } });
  await on.slot('pr-auto').getByRole('button', { name: 'Turn off' }).click();
  await on.page.getByText('Auto-merge could not be turned off, so it is still on: No.').waitFor();
  await on.page.evaluate(() => { window.acts.length = 0; });
  await on.replies({ status: 200, body: { off: true } });
  await on.page.evaluate((auto) => { window.review = { ...window.review, auto: { ...auto, ended: true } }; }, AUTO);
  await on.slot('pr-auto').getByRole('button', { name: 'Turn off' }).click();
  await on.slot('pr-auto-ended').getByText('Auto-merge was turned off: new commits came after your approval.').waitFor();
  assert.deepEqual(await on.acts(), [{ act: 'auto-off', repo: 'example/shop' }]);
  // The message arrived and its agent did not start: said, and not offered again.
  await on.start('Ask'); await on.note('Why?');
  await on.replies({ status: 200, body: { sent: true, done: ['chat'], held: false, idle: true } });
  await on.button('Send').click();
  await on.slot('pr-sent').getByText('Its agent did not start. Open the chat to see why.').waitFor();
  assert.deepEqual([...p.errors, ...on.errors], []);
});

test('your own pull request with no chat has no Approve; auto-merge offers the methods the repository allows', { timeout: 120000 }, async (t) => {
  const dist = await openDist(t);
  const both = async (p, name) => { for (const theme of ['dark', 'light']) { await p.page.evaluate((dark) => document.documentElement.classList.toggle('dark', dark), theme === 'dark'); await p.page.waitForTimeout(700); await p.shot(`${name}-${theme}`); } await p.page.evaluate(() => document.documentElement.classList.add('dark')); };
  for (const phone of [false, true]) {
    const size = phone ? 'phone' : 'desktop', p = await openPr(t, dist, { phone, review: { chat: null, how: null } });
    assert.deepEqual(await p.slot('pr-verdicts').getByRole('button').allTextContents(), ['Request changes', 'Ask']);
    await both(p, `pr-own-no-chat-${size}`);
    // A chat chosen: Approve is back.
    await p.replies({ status: 200, body: { ...REVIEW, chat: HERE, how: 'you' } });
    await p.slot('pr-chat').getByRole('button', { name: 'Choose a chat' }).click();
    await p.page.getByRole('menuitemradio', { name: 'Deploy check' }).click();
    await p.slot('pr-verdicts').getByRole('button', { name: 'Approve' }).waitFor();

    const q = await openPr(t, dist, { phone, review: { methods: ['SQUASH', 'MERGE', 'REBASE'] } });
    await q.start('Approve');
    const how = q.dialog.getByRole('radiogroup', { name: 'How it merges' });
    assert.equal(await how.count(), 0, 'only auto-merge asks how');
    await q.radio('Auto-merge').click();
    assert.deepEqual(await how.getByRole('radio').evaluateAll(rs => rs.map(r => [r.textContent, r.getAttribute('aria-checked')])), [['Squash and merge', 'true'], ['Merge commit', 'false'], ['Rebase and merge', 'false']]);
    await q.radio('Rebase and merge').click();
    assert.deepEqual([phone ? await smallButtons(how.getByRole('radio')) : [], await sticksOut(q.page, '[data-slot="github-reference"]')], [[], []]);
    await both(q, `pr-auto-method-${size}`);
    await q.replies(confirm({ merge: 'auto', method: 'REBASE', steps: ['auto', 'chat'], chatTitle: 'Old chat' }));
    await q.button('Send…').click();
    await q.slot('pr-review-box').getByText('GitHub will merge that commit (Rebase and merge) once checks pass.').waitFor();
    await q.button('Confirm and send').click();
    await q.slot('pr-sent').waitFor();
    assert.deepEqual((await q.acts()).map(a => [a.merge, a.method, a.confirm ?? null]), [['auto', 'REBASE', null], ['auto', 'REBASE', 'tok']]);
    assert.deepEqual([...p.errors, ...q.errors], []);
  }
  const one = await openPr(t, dist, { review: { methods: ['SQUASH'] } });
  await one.start('Approve'); await one.radio('Auto-merge').click();
  assert.equal(await one.dialog.getByRole('radiogroup', { name: 'How it merges' }).count(), 0, 'one method: nothing to choose');
  // A project set to Auto-merge: only an approval says how; the daemon refuses a method with any other verdict.
  const ask = await openPr(t, dist, { review: { merge: 'auto', methods: ['SQUASH', 'MERGE'] } });
  for (const name of ['Ask', 'Request changes']) {
    await ask.start(name); await ask.note('Why this way?');
    await ask.button('Send').click();
    await ask.slot('pr-sent').waitFor();
  }
  assert.deepEqual((await ask.acts()).map(a => [a.verdict, 'merge' in a, 'method' in a]), [['ask', false, false], ['changes', false, false]]);
});

test('on a phone the review fits, its buttons are the small size, with room around them for a finger', { timeout: 90000 }, async (t) => {
  const p = await openPr(t, await openDist(t), { phone: true, review: { ...THEIRS, reviewed: { verdict: 'approve', current: true } }, pull: { author: 'ann' } });
  await p.shot('pr-review-phone');
  await p.slot('pr-verdicts').getByRole('button', { name: 'Approve' }).tap();
  const box = p.slot('pr-review-box');
  for (const role of ['button', 'radio']) assert.deepEqual(await smallButtons(box.getByRole(role)), []);
  assert.deepEqual(await sticksOut(p.page, '[data-slot="github-reference"]'), []);
  await p.shot('pr-review-approve-phone');
  await p.replies(confirm({ steps: ['github', 'chat'], chatTitle: 'Old chat' }));
  await p.button('Send…').tap();
  await p.button('Confirm and send').waitFor();
  assert.deepEqual(await smallButtons(box.getByRole('button')), []);
  assert.deepEqual(await sticksOut(p.page, '[data-slot="github-reference"]'), []);
  await p.shot('pr-review-confirm-phone');
  await p.replies({ status: 409, body: { error: 'pr-moved' } });
  await p.button('Confirm and send').tap();
  await p.button('Refresh').waitFor();
  assert.deepEqual(await smallButtons(p.button('Refresh')), []);
  assert.deepEqual(p.errors, []);
});

// Every dropdown and right-click menu takes the popover's own solid colour, whatever data-slot it is given: at 70% the text behind it read through.
test('menus are solid in every theme: no text shows through "Choose a chat" or a menu with its own slot', { timeout: 90000 }, async (t) => {
  for (const name of ['dropdown-menu', 'context-menu']) assert.doesNotMatch(await readFile(new URL(`../apps/web/src/components/ui/${name}.tsx`, import.meta.url), 'utf8'), /bg-popover\//, `${name} is painted see-through`);
  const themes = new Set([...(await readFile(new URL('../apps/web/src/styles/next-themes.css', import.meta.url), 'utf8')).matchAll(/data-theme="([^"]+)"/g)].map(m => m[1]));
  assert.ok(themes.size > 5);
  const p = await openPr(t, await openDist(t), { phone: true, review: { chat: null, how: null } });
  const solid = async (menu, what) => {
    await menu.waitFor();
    const seen = await menu.evaluate((el, themes) => {
      const html = document.documentElement, ctx = document.createElement('canvas').getContext('2d', { willReadFrequently: true }), was = html.dataset.theme;
      el.style.transition = 'none'; // a theme's colour is read at once, not on its way there
      const seen = ['', ...themes].map((theme) => {
        if (theme) html.dataset.theme = theme; else delete html.dataset.theme;
        const probe = document.body.appendChild(document.createElement('i')); probe.style.backgroundColor = 'var(--popover)';
        const bg = getComputedStyle(el).backgroundColor, popover = getComputedStyle(probe).backgroundColor; probe.remove();
        ctx.clearRect(0, 0, 1, 1); ctx.fillStyle = bg; ctx.fillRect(0, 0, 1, 1);
        return { theme, bg, popover, alpha: ctx.getImageData(0, 0, 1, 1).data[3] };
      });
      if (was) html.dataset.theme = was; else delete html.dataset.theme;
      el.style.transition = '';
      return seen;
    }, [...themes]);
    for (const s of seen) { assert.equal(s.bg, s.popover, `${what}, theme ${s.theme || 'P9'}`); assert.equal(s.alpha, 255, `${what} is see-through in theme ${s.theme || 'P9'}: ${s.bg}`); }
  };
  await p.slot('pr-chat').getByRole('button', { name: 'Choose a chat' }).tap();
  await solid(p.page.locator('[data-slot="dropdown-menu-content"]'), 'Choose a chat');
  await p.shot('solid-menu-phone');
  await p.page.evaluate(() => { document.documentElement.dataset.theme = 'aphrodite-charcoal'; });
  await p.shot('solid-menu-phone-charcoal');
  await p.page.evaluate(() => { delete document.documentElement.dataset.theme; });
  assert.deepEqual(p.errors, []);

  const d = await openPr(t, await openDist(t));
  await putAway(d.page, d.dialog);
  const row = d.page.locator('[data-slot="sidebar-thread"]').first();
  await row.hover(); await row.locator('[aria-haspopup="menu"]').click();
  await solid(d.page.locator('[data-slot="thread-menu"]'), 'a chat row\'s menu');
  await d.shot('solid-menu-thread-desktop');
  await d.page.keyboard.press('Escape'); await d.page.locator('[data-slot="thread-menu"]').waitFor({ state: 'hidden' });
  await d.page.locator('[data-slot="workspace-panel"]').click({ button: 'right', position: { x: 12, y: 12 } });
  await solid(d.page.locator('[data-slot="card-sections-menu"]'), 'the workspace card\'s right-click menu');
  assert.deepEqual(d.errors, []);
});

test('the project page keeps what Approve does about merging', { timeout: 60000 }, async (t) => {
  const { server, browser } = await openDist(t);
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const project = { id: 'p1', name: 'Card shop', about: '', archived: false, github: { repo: 'example/shop', folder: 'shop' }, work: { kind: 'folder', folder: '/w' }, found: true, agentFiles: [], instructions: '', files: [], sprints: [] };
  await page.addInitScript(({ list, project, history }) => {
    window.saved = [];
    window.p9 = { chat: async (action, body) => {
      if (action === 'list') return { status: 200, body: { conversations: list, lists: {} } };
      if (action === 'projects') return { status: 200, body: { projects: [project] } };
      if (action === 'project') return { status: 200, body: { project: { ...project } } };
      if (action === 'updateProject') { window.saved.push(body.prMerge); Object.assign(project, { prMerge: body.prMerge }); return { status: 200, body: { project: { ...project } } }; }
      if (action === 'events' && body.only) return { status: 200, body: { events: history.filter(e => body.only.includes(e.conversation)), cursor: 8 } };
      return new Promise(() => {});
    } };
  }, { list: LIST, project, history: HISTORY });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  await page.getByTitle("Open this project's page").click({ timeout: 15000 });
  const group = page.getByRole('radiogroup', { name: 'When I approve a pull request' }), on = (name) => group.getByRole('radio', { name, checked: true });
  await on('I merge').waitFor();
  await group.getByRole('radio', { name: 'The agent merges' }).click();
  await on('The agent merges').waitFor();
  assert.deepEqual(await page.evaluate(() => window.saved), ['agent']);
  await group.scrollIntoViewIfNeeded();
  await still(page);
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT pr-review-project-desktop ' + (await page.screenshot()).toString('base64'));
});

test('an update names a review note left in a tab that is not in front, and not one whose tab was closed', { timeout: 60000 }, async (t) => {
  const p = await openPr(t, await openDist(t)), panel = p.page.locator('[data-slot="side-panel"]'), ask = p.page.locator('[data-slot="update-ask"]');
  const push = (id) => p.page.evaluate((id) => window.askUpdate({ id, at: 1, version: '99.1.0', until: Date.now() }), id), answers = () => p.page.evaluate(() => window.answers);
  await p.start('Request changes'); await p.note('Keep the cents');
  await panel.getByRole('button', { name: 'Open in a new tab' }).click(); await p.page.getByRole('menuitem', { name: 'Files' }).click();
  await p.dialog.waitFor({ state: 'detached' });
  await push('u1'); await ask.getByText('the review note you are writing').waitFor(); assert.deepEqual(await answers(), []);
  await ask.getByRole('button', { name: 'Later' }).click(); await ask.waitFor({ state: 'detached' });
  await panel.locator('[data-tab="ref:13"]').click({ button: 'middle' }); await panel.locator('[data-tab="ref:13"]').waitFor({ state: 'detached' });
  await push('u2'); await p.page.waitForFunction(() => window.answers.length === 2); assert.deepEqual(await answers(), [['u1', 'later'], ['u2', 'now']]);
  assert.deepEqual(p.errors, []);
});
