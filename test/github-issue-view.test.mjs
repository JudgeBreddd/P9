// An issue's own line in the view, and the GitHub page's New issue box, on the built /next with a bridge answering as the
// daemon does (issue-manage.mjs; its own tests are in issue-manage.test.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { openDist, sticksOut, LIST, HISTORY } from './next-live-shared.mjs';

const P1 = randomUUID(), P2 = randomUUID(), REPO = 'example/shop';
const label = (name, color = 'd93f0b') => ({ name, color });
const ISSUE = { repo: REPO, number: 7, account: 'sam', title: 'Broken total', text: 'It is wrong.\r\nBadly.', version: 'v1', state: 'OPEN', reason: null, labels: [label('bug')], assignees: [],
  choices: { labels: [label('bug'), label('checkout', '0e8a16')], people: ['ann', 'sam'] }, can: { edit: true, label: true, assign: true, close: true, reopen: true } };
const FRESH = { repo: REPO, account: 'sam', visibility: 'PUBLIC', enabled: true, blank: true, triage: true, choices: ISSUE.choices,
  templates: [{ name: 'Idea', title: 'Idea: ', text: 'What is missing?', labels: ['checkout'], assignees: [] }], forms: [{ file: 'bug.yml', name: 'Bug report' }] };
const wide = (repo, issues) => ({ status: 200, body: { repo, me: 'sam', stopAfter: 61, totals: { pulls: 0, issues: issues.length }, main: { branch: 'main', state: 'green', running: false, failed: [], since: null, least: false }, pulls: [], issues } });
const row = (number, title) => ({ number, title, author: 'bo', bot: false, labels: [], assignees: [], comments: 0, opened: '2026-12-20T10:00:00Z', updated: '2026-12-21T10:00:00Z' });

// window.issue: what an issue's read answers; window.replies: the answers to the next acts, in order (then: done).
async function openPage(t, { server, browser }, { phone = false, issue = {}, fresh = {} } = {}) {
  const context = await browser.newContext(phone ? { viewport: { width: 390, height: 844 }, hasTouch: true } : { viewport: { width: 1440, height: 900 } });
  t.after(() => context.close());
  const page = await context.newPage(), errors = []; page.on('pageerror', (e) => errors.push(e.message));
  await page.addInitScript((g) => {
    Object.assign(window, { acts: [], replies: [], made: [], opened: [], issue: g.issue, fresh: g.fresh, wide: g.wide });
    localStorage.setItem('p9-next-github', JSON.stringify({ kind: 'issues' }));
    window.p9 = { openLink: (url) => { window.opened.push(url); }, chat: async (action, body) => {
      if (action === 'list') return { status: 200, body: { conversations: g.list, lists: {} } };
      if (action === 'projects') return { status: 200, body: { projects: g.projects } };
      if (action === 'events' && body.only) return { status: 200, body: { events: g.history.filter((e) => body.only.includes(e.conversation)), cursor: 8 } };
      if (action === 'agents') return { status: 200, body: { agents: [{ id: 'claude', name: 'Claude', modes: [] }] } };
      if (action === 'newChatDefaults') return { status: 200, body: {} };
      if (action === 'create') { window.made.push(body.project); return { status: 201, body: { conversation: 'chat-new' } }; }
      if (action === 'githubPulls') return window.wide[body.id];
      if (action === 'githubReference' && body.kept) return { status: 404, body: { error: 'not-kept' } };
      if (action === 'githubReference') return { status: 200, body: { repo: window.issue.repo, number: body.number, kind: 'issue', url: 'https://github.com/example/shop/issues/7', title: window.issue.title ?? '', state: window.issue.state ?? 'OPEN', author: 'bo', body: window.issue.text ?? '', comments: [], commentsIncomplete: false } };
      if (action !== 'githubIssue') return new Promise(() => {});
      if (!body.act) { const a = body.number ? window.issue : window.fresh; return a.status ? a : { status: 200, body: a }; }
      window.acts.push([body.number ?? 'new', body.act]);
      const next = window.replies.shift() ?? { status: 200, body: { done: body.act.act } };
      if (next.wait) await new Promise((go) => { window.go = go; });
      return next;
    } };
  }, { list: LIST, history: HISTORY, issue: { ...ISSUE, ...issue }, fresh: { ...FRESH, ...fresh },
    projects: [{ id: P1, name: 'Card shop', github: { repo: REPO, folder: 'shop' } }, { id: P2, name: 'Tools', github: { repo: 'example/tools', folder: 'tools' } }],
    wide: { [P1]: wide(REPO, [row(7, 'Broken total')]), [P2]: wide('example/tools', []) } });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  const composer = page.locator('textarea[aria-label="Message composer"]').first();
  await composer.waitFor({ timeout: 15000 });
  if (phone) await page.getByRole('button', { name: 'Open threads sidebar' }).click();
  await page.locator('[data-slot="sidebar-footer"]').getByRole('button', { name: 'GitHub', exact: true }).click();
  const hub = page.locator('[data-page="github"]'), view = page.locator('[data-slot="github-reference"]'), box = page.locator('[data-slot="new-issue"]'), line = view.locator('[data-slot="issue-manage"]');
  await hub.locator('[data-row]').first().waitFor();
  const shot = async (name) => {
    if (process.env.GITHUB_ACTIONS) return;
    for (const theme of ['', '-light']) {
      await page.evaluate((light) => document.documentElement.classList.toggle('dark', !light), !!theme);
      await page.waitForTimeout(700);
      console.log(`P9_SHOT ${name}-${phone ? 'phone' : 'desktop'}${theme} ` + (await page.screenshot()).toString('base64'));
    }
    await page.evaluate(() => document.documentElement.classList.add('dark'));
  };
  return { page, errors, hub, view, box, line, composer, shot, acts: () => page.evaluate(() => window.acts), replies: (...r) => page.evaluate((r) => { window.replies.push(...r); }, r),
    now: (over) => page.evaluate((over) => { window.issue = { ...window.issue, ...over }; }, over),
    open: async () => { await hub.getByRole('button', { name: 'Broken total' }).click(); await line.getByRole('button', { name: 'Edit' }).waitFor(); },
    button: (at, name) => at.getByRole('button', { name, exact: true }) };
}
const SENT = { repo: REPO, account: 'sam' };

for (const phone of [false, true]) test(`an issue on a ${phone ? 'phone' : 'desktop'}: labels, people, an edit that meets a newer one, close asks first, reopen`, { timeout: 90000 }, async (t) => {
  const p = await openPage(t, await openDist(t), { phone });
  await p.open(); await p.shot('issue-view');
  // One row of buttons, the link last; every button in the view is one height, on a phone too.
  // offsetHeight, since the dialog's opening zoom shrinks what getBoundingClientRect gives.
  const high = async (at) => [...new Set(await at.getByRole('button').evaluateAll((all) => all.map((b) => b.offsetHeight)))];
  assert.equal(await p.line.getByRole('button').last().innerText(), 'Open on GitHub');
  assert.equal(await p.view.locator('[data-slot="pr-actions"]').count(), 0);
  const [height, ...others] = await high(p.line); assert.deepEqual(others, []);
  assert.equal(await p.view.locator('[data-slot="pr-state"]').getAttribute('data-pr-tone'), 'green');
  await p.line.getByRole('button', { name: /^Labels/ }).click(); await p.page.getByRole('menuitemcheckbox', { name: 'checkout' }).click();
  await p.line.getByRole('button', { name: /^Assigned to/ }).click(); await p.page.getByRole('menuitemcheckbox', { name: 'ann' }).click();
  await p.page.waitForFunction(() => window.acts.length === 2);
  // An edit: only what was changed goes; one that met a newer text keeps yours, and the next Save is made from the newest.
  await p.button(p.line, 'Edit').click();
  await p.page.waitForFunction(() => document.activeElement?.getAttribute('aria-label') === 'Title');
  const edit = p.view.getByRole('region', { name: 'Edit issue' }), text = edit.getByLabel('Text');
  assert.deepEqual([await edit.getByLabel('Title').inputValue(), await text.inputValue()], ['Broken total', 'It is wrong.\nBadly.']);
  await text.fill('It is a cent off.');
  await p.page.keyboard.press('Escape'); await p.view.waitFor({ state: 'detached' });
  await p.hub.getByRole('button', { name: 'Broken total' }).click(); await text.waitFor();
  assert.equal(await text.inputValue(), 'It is a cent off.', 'closing the view keeps it');
  await p.shot('issue-edit'); assert.deepEqual(await high(edit), [height]);
  await p.replies({ status: 409, body: { error: 'issue-changed' } }); await p.now({ version: 'v2', title: 'Wrong total', text: 'Somebody wrote this.' });
  await p.button(edit, 'Save').click();
  await edit.getByRole('alert').getByText(/^It changed on GitHub since you began/).waitFor();
  await p.view.locator('[data-pr-text="overview"]').getByText('Somebody wrote this.').waitFor();
  assert.deepEqual([await edit.getByLabel('Title').inputValue(), await text.inputValue()], ['Wrong total', 'It is a cent off.'], 'a field not touched shows the newest');
  assert.deepEqual(await sticksOut(p.page, '[data-slot="github-reference"]'), []);
  await text.fill('It is wrong.\nBadly.'); // as it was before: that is still a change to the newest
  await p.button(edit, 'Save').click(); await edit.waitFor({ state: 'detached' });
  const saved = { act: 'edit', ...SENT, text: 'It is a cent off.' };
  assert.deepEqual((await p.acts()).slice(0, 4), [[7, { act: 'label', name: 'checkout', on: true, ...SENT }], [7, { act: 'assignee', name: 'ann', on: true, ...SENT }], [7, { ...saved, version: 'v1' }], [7, { ...saved, text: 'It is wrong.\nBadly.', version: 'v2' }]]);
  // Close asks first; reopen does not.
  await p.replies({ status: 409, body: { error: 'confirm-issue', act: 'close', token: 'tok', repo: REPO, account: 'sam', number: 7, title: 'Broken total', reason: 'NOT_PLANNED' } });
  await p.button(p.line, 'Close').click(); await p.page.getByRole('menuitem', { name: 'As not planned…' }).click();
  const ask = p.view.getByRole('region', { name: 'Confirm close' });
  assert.match(await ask.innerText(), /Close #7 Broken total in example\/shop as sam, marked not planned\?/);
  await p.shot('issue-close'); assert.deepEqual(await high(ask), [height]);
  await p.now({ state: 'CLOSED', reason: 'NOT_PLANNED' }); await p.button(ask, 'Close it').click();
  await p.line.getByText('Closed as not planned').waitFor();
  await p.button(p.line, 'Reopen').click(); await p.page.waitForFunction(() => window.acts.length === 7);
  assert.deepEqual((await p.acts()).slice(4).map((a) => a[1]), [{ act: 'close', reason: 'NOT_PLANNED', ...SENT }, { act: 'close', reason: 'NOT_PLANNED', ...SENT, confirm: 'tok' }, { act: 'reopen', ...SENT }]);
  assert.deepEqual(p.errors, []);
});

for (const phone of [false, true]) test(`New issue on a ${phone ? 'phone' : 'desktop'}: says who posts where, keeps the words on a failure, is sent once and opens`, { timeout: 90000 }, async (t) => {
  const p = await openPage(t, await openDist(t), { phone }), title = p.box.getByLabel('Title'), text = p.box.getByLabel('Text'), create = p.button(p.box, 'Create issue');
  await p.button(p.hub, 'New issue').click();
  await p.box.getByText('Posts as sam on example/shop, which is public: anyone can read it.').waitFor();
  assert.ok(await create.isDisabled(), 'no title yet');
  await text.fill('Mine first.');
  await p.button(p.box, 'Template').click(); await p.page.getByRole('menuitem', { name: 'Idea' }).click();
  assert.deepEqual([await title.inputValue(), await text.inputValue()], ['Idea: ', 'Mine first.\n\nWhat is missing?'], 'a template goes under what is typed');
  await title.fill('Idea: show the tax');
  await p.box.getByRole('button', { name: /^Labels\s*checkout/ }).waitFor();
  assert.deepEqual(await sticksOut(p.page, '[data-slot="new-issue"]'), []);
  await p.shot('new-issue');
  const tall = (b) => b.evaluate((el) => el.offsetHeight);
  assert.equal(await tall(create), await tall(p.button(p.box, 'Template')));
  await p.replies({ status: 409, body: { error: 'visibility-changed' } }); await create.click();
  await p.box.locator('[data-slot="new-issue-error"]').getByText(/^Who can see the repository changed/).waitFor();
  // Closed and opened again, and on another repository and back: the words are there.
  await p.page.keyboard.press('Escape'); await p.box.waitFor({ state: 'detached' }); await p.button(p.hub, 'New issue').click();
  await p.box.getByRole('button', { name: /example\/shop$/ }).click(); await p.page.getByRole('menuitemradio', { name: 'example/tools' }).click();
  await p.box.getByText(/^Posts as sam on example\/tools/).waitFor();
  await p.box.getByRole('button', { name: /example\/tools$/ }).click(); await p.page.getByRole('menuitemradio', { name: 'example/shop' }).click();
  await p.box.getByText(/^Posts as sam on example\/shop/).waitFor();
  assert.equal(await title.inputValue(), 'Idea: show the tax');
  // On its way: it cannot be pressed again, not even from the box opened anew.
  await p.replies({ wait: true, status: 200, body: { done: 'create', number: 8, left: ['checkout'] } });
  await create.click(); await p.button(p.box, 'Creating…').waitFor();
  await p.page.keyboard.press('Escape'); await p.box.waitFor({ state: 'detached' }); await p.button(p.hub, 'New issue').click();
  assert.ok(await p.button(p.box, 'Creating…').isDisabled());
  await p.page.evaluate(() => window.go());
  await p.page.getByText('GitHub left out: checkout.').waitFor();
  // The box is still open, empty, and takes the next one.
  await create.waitFor(); assert.equal(await title.inputValue(), '');
  await title.fill('The next one'); assert.equal(await title.inputValue(), 'The next one');
  await p.page.waitForFunction(() => [...document.querySelectorAll('[data-slot="new-issue"] button')].some((b) => b.textContent === 'Create issue' && !b.disabled));
  const sent = { act: 'create', ...SENT, visibility: 'PUBLIC', title: 'Idea: show the tax', text: 'Mine first.\n\nWhat is missing?', labels: ['checkout'], assignees: [] };
  assert.deepEqual(await p.acts(), [['new', sent], ['new', sent]]);
  assert.deepEqual(p.errors, []);
});

test('Create opens the new issue; Start a chat puts its number in a new chat of that project and sends nothing', { timeout: 90000 }, async (t) => {
  const p = await openPage(t, await openDist(t), { fresh: { blank: false } });
  await p.button(p.hub, 'New issue').click();
  await p.box.getByText('This repository asks for a template or a form.').waitFor(); await p.shot('new-issue-no-blank');
  await p.button(p.box, 'Bug report').click();
  await p.page.waitForFunction(() => window.opened.length === 1);
  assert.deepEqual(await p.page.evaluate(() => window.opened), ['https://github.com/example/shop/issues/new?template=bug.yml']);
  await p.box.getByLabel('Title').fill('Tax is missing');
  await p.replies({ status: 200, body: { done: 'create', number: 8 } }); await p.button(p.box, 'Create issue').click();
  await p.view.getByText('#8').first().waitFor(); assert.equal(await p.box.count(), 0);
  await p.button(p.line, 'Start a chat').click();
  await p.hub.waitFor({ state: 'detached' });
  await p.page.waitForFunction(() => document.querySelector('textarea[aria-label="Message composer"]')?.value === '#8 ');
  assert.deepEqual([await p.page.evaluate(() => window.made), await p.view.count()], [[P1], 0]);
  assert.deepEqual(p.errors, []);
});

test('no right to change an issue offers only the chat and the link; a P9 without the route says so in New issue and shows no buttons on an issue', { timeout: 90000 }, async (t) => {
  const dist = await openDist(t), none = { edit: false, label: false, assign: false, close: false, reopen: false };
  const p = await openPage(t, dist, { issue: { can: none } });
  await p.hub.getByRole('button', { name: 'Broken total' }).click();
  await p.line.getByText('sam may not change this issue.').waitFor();
  assert.deepEqual(await p.line.getByRole('button').allInnerTexts(), ['Start a chat', 'Open on GitHub']);
  const q = await openPage(t, dist, { fresh: { status: 404, body: null } });
  await q.button(q.hub, 'New issue').click();
  await q.box.getByText('The P9 on that machine is too old for this. Update it first.').waitFor();
  assert.ok(await q.button(q.box, 'Create issue').isDisabled());
  assert.deepEqual([...p.errors, ...q.errors], []);
});
