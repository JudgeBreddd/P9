// The PR view's Checks tab on the built /next: a check's log inside P9 and Run again, with a bridge answering as the
// daemon does (pr-checks.mjs; its own tests are in pr-checks.test.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDist, smallButtons, sticksOut, LIST, HISTORY } from './next-live-shared.mjs';
import { linkName } from './helpers.mjs';

const HEAD = 'a'.repeat(40), gh = (run, job) => `https://github.com/example/shop/actions/runs/${run}/job/${job}`;
const CHECKS = [{ name: 'Unit tests (linux)', state: 'FAILURE', url: gh(7, 71), seconds: 312, job: 71, run: 7 }, { name: 'Lint', state: 'TIMED_OUT', url: gh(9, 91), seconds: 600, job: 91, run: 9 },
  { name: 'Build', state: 'SUCCESS', url: gh(7, 72), seconds: 95, job: 72, run: 7 }, { name: 'Slow', state: 'IN_PROGRESS', url: gh(8, 81), seconds: null, job: 81, run: 8 },
  { name: 'Other scanner', state: 'FAILURE', url: 'https://scan.example/1', seconds: 4 }];
const LINES = [...Array.from({ length: 60 }, (_, i) => `ok ${i + 1} - cart case ${i + 1}`), '✖ cart rounds once', '  <img src=x onerror="window.ran=1"> https://evil.example/log', ...Array.from({ length: 60 }, (_, i) => `ok ${i + 61} - price case ${i + 1}`), 'Error: Process completed with exit code 1.'];
const PULL = { repo: 'example/shop', number: 13, kind: 'pull', url: 'https://github.com/example/shop/pull/13', title: 'Fix card checkout', state: 'OPEN', draft: false, author: 'sam', branch: 'fix-cards', base: 'main',
  head: HEAD, body: 'Cards keep their cents.', checks: CHECKS.map(({ job, run, ...c }) => c), commits: [], comments: [], commentsIncomplete: false, canMerge: true };
const still = (page) => page.evaluate(async () => { await new Promise(r => setTimeout(r, 400)); await Promise.race([Promise.allSettled(document.getAnimations().filter(a => a.effect?.getTiming().iterations !== Infinity).map(a => a.finished)), new Promise(r => setTimeout(r, 3000))]); });

// window.list: the list's answer; window.logs: each job's; window.replies: the answers to the next acts, in order.
async function openChecks(t, { server, browser }, { phone = false, answer, pull = PULL } = {}) {
  const context = await browser.newContext(phone ? { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true } : { viewport: { width: 1440, height: 900 } });
  t.after(() => context.close());
  const page = await context.newPage(), errors = []; page.on('pageerror', e => errors.push(e.message));
  await page.clock.install();
  const history = HISTORY.map(e => e.cursor === 7 ? { ...e, data: { ...e.data, content: { type: 'text', text: 'Look at #13.' } } } : e);
  await page.addInitScript(({ list, history, pull, checks, lines, answer }) => {
    const text = lines.join('\n'), errors = lines.flatMap((l, i) => /^✖|^Error:/.test(l) ? [i] : []);
    Object.assign(window, { acts: [], asked: [], ops: {}, replies: [], pull, answer, reads: 0, others: [], opened: [],
      list: { repo: 'example/shop', number: 13, head: 'a'.repeat(40), missing: 0, checks },
      logs: { 71: { step: 'Run the tests', text, errors, left: 3120 }, '71w': { step: null, text: 'Set up job\n' + text, errors: errors.map(i => i + 1), left: 0 }, 72: { step: null, text: 'built', errors: [], left: 0 } } });
    window.p9 = { openLink: async (u) => { window.opened.push(u); return { opened: true }; }, chat: async (action, body) => {
      if (action === 'list') return { status: 200, body: { conversations: list, lists: {} } };
      if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: 'Card shop', github: { repo: 'example/shop', folder: 'checkout' } }] } };
      if (action === 'events' && body.only) return { status: 200, body: { events: history.filter(e => body.only.includes(e.conversation)), cursor: 8 } };
      if (action === 'githubReference') return { status: 200, body: structuredClone(window.pull) };
      if (action === 'githubChecks' && body.job) { window.asked.push([body.job, !!body.whole]); const l = window.logs[body.job + (body.whole ? 'w' : '')]; return l?.error ? { status: 409, body: l } : l ? { status: 200, body: { job: body.job, ...l } } : { status: 409, body: { error: 'check-running' } }; }
      if (action === 'githubChecks' && !body.act) { window.reads++; return window.answer ?? { status: 200, body: structuredClone(window.list) }; }
      if (action === 'githubChecks') return window.ops[body.op] ??= (async () => { window.acts.push(body.act); await new Promise(r => setTimeout(r, 200)); return window.replies.shift() ?? { status: 200, body: { ok: true, ...(body.act.act === 'again-failed' && { started: [71, 91], refused: [] }) } }; })();
      if (action === 'prompt' || (action === 'githubReview' && body.act)) window.others.push(action);
      return new Promise(() => {});
    } };
  }, { list: LIST, history, pull, checks: CHECKS, lines: LINES, answer });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  const dialog = page.locator('[data-slot="github-reference"]'), link = page.getByRole('button', { name: linkName(13) }).first();
  for (let left = 6; ; left--) {
    if (!await dialog.count()) await link.click({ timeout: 15000 });
    try { await dialog.getByRole('tab', { name: /^Checks/ }).waitFor({ timeout: 3000 }); break; } catch (e) { if (!left) throw e; }
  }
  assert.equal(await page.evaluate(() => window.reads), 0, 'read only once the tab is opened');
  await dialog.getByRole('tab', { name: /^Checks/ }).click();
  const shot = async (name) => { await still(page); if (!process.env.GITHUB_ACTIONS) console.log(`P9_SHOT ${name} ` + (await page.screenshot()).toString('base64')); };
  const row = (name) => dialog.locator(`[data-check="${name}"]`), get = (k) => page.evaluate((k) => window[k], k);
  return { page, errors, dialog, shot, row, get, confirm: dialog.getByRole('region', { name: 'Confirm Run again' }), log: dialog.locator('[data-slot="check-log"]'), set: (f, x) => page.evaluate(f, x), replies: (...r) => page.evaluate((r) => window.replies.push(...r), r) };
}
// Scrolled into a long log, the view's tabs and the log's own buttons both stay, one under the other.
const tabsClear = async (p, where) => {
  const seen = await p.dialog.evaluate((d) => {
    const at = (e) => { const b = e.getBoundingClientRect(), h = document.elementFromPoint((b.left + b.right) / 2, (b.top + b.bottom) / 2); return e === h || e.contains(h); };
    return { scrolled: d.querySelector('[data-keep-scroll]').scrollTop, tabs: [...d.querySelectorAll('[role="tab"]')].slice(0, 3).map(at), back: at([...d.querySelectorAll('button')].find((b) => b.textContent === 'All checks')) };
  });
  assert.ok(seen.scrolled > 100, `${where}: ${JSON.stringify(seen)}`);
  assert.deepEqual([seen.tabs, seen.back], [[true, true, true], true], where);
};
const button = (at, name) => at.getByRole('button', { name, exact: true });

test('a failed check opens at its failed step, as plain text with its errors marked; the full log is one click away', { timeout: 90000 }, async (t) => {
  const p = await openChecks(t, await openDist(t));
  await button(p.row('Unit tests (linux)'), 'Run again').waitFor();
  assert.deepEqual([await button(p.row('Build'), 'Run again').count(), await button(p.row('Slow'), 'Run again').count(), await button(p.row('Other scanner'), 'Run again').count()], [0, 0, 0], 'only on a failed GitHub Actions check');
  await p.shot('checks-desktop');
  await button(p.row('Unit tests (linux)'), 'Log').click(); await p.log.waitFor();
  assert.equal(await p.dialog.locator('[data-slot="check-log-what"]').innerText(), 'The step that failed: Run the tests. The first 3,120 lines are left out. Full log shows more.');
  const errors = p.log.locator('[data-error]');
  assert.deepEqual(await errors.allInnerTexts(), ['✖ cart rounds once', 'Error: Process completed with exit code 1.']);
  const seen = (i) => p.page.waitForFunction((i) => { const e = document.querySelectorAll('[data-slot="check-log"] [data-error]')[i].getBoundingClientRect(), b = document.querySelector('[data-slot="github-reference"] [data-keep-scroll]').getBoundingClientRect(); return e.top >= b.top && e.bottom <= b.bottom; }, i);
  await seen(0);
  assert.equal(await p.log.locator('img, a, button').count(), 0, 'nothing in it is drawn, linked or pressed');
  assert.match(await p.log.innerText(), /<img src=x onerror="window\.ran=1"> https:\/\/evil\.example\/log/);
  await p.shot('checks-log-desktop');
  await button(p.dialog, 'Next error (1 of 2)').click(); await seen(1);
  await button(p.dialog, 'Full log').click(); await p.log.getByText('Set up job').waitFor({ state: 'attached' });
  assert.equal(await p.dialog.locator('[data-slot="check-log-what"]').innerText(), 'The full log.');
  await button(p.dialog, 'Failed step only').click(); await p.dialog.getByText('The step that failed:').waitFor();
  assert.deepEqual(await p.get('asked'), [[71, false], [71, true], [71, false]]);

  await button(p.dialog, 'All checks').click(); await button(p.row('Slow'), 'Log').click();
  await p.dialog.getByText('The log is ready when this check finishes.').waitFor(); await p.shot('checks-log-running-desktop');
  await p.set(() => { window.logs[81] = { step: null, text: 'done now', errors: [], left: 0 }; window.list.checks[3].state = 'SUCCESS'; });
  await p.page.clock.runFor(16000); await p.log.getByText('done now').waitFor();
  await button(p.dialog, 'All checks').click(); await p.set(() => { const l = window.logs[71]; window.logs[72] = { step: null, text: l.text, errors: [60], left: 0 }; });
  await button(p.row('Build'), 'Log').click(); await seen(0); await p.log.evaluate((e) => e.lastElementChild.scrollIntoView(false));
  await p.page.waitForFunction(() => document.querySelector('[data-slot="check-log"] [data-error]').getBoundingClientRect().bottom < document.querySelector('[data-slot="github-reference"] [data-keep-scroll]').getBoundingClientRect().top);
  await tabsClear(p, 'in a tab');
  await button(p.dialog, 'To the error').click(); await seen(0);
  await button(p.dialog, 'All checks').click(); await p.set(() => { window.logs[72] = { step: null, text: 'Error: x\n'.repeat(500), errors: Array.from({ length: 500 }, (_, i) => i), left: 0 }; });
  await button(p.row('Build'), 'Log').click(); await button(p.dialog, 'Next error (1 of the first 500)').waitFor();
  await button(p.dialog, 'All checks').click(); await p.set(() => { window.logs[72] = { error: 'log-gone' }; });
  await button(p.row('Build'), 'Log').click(); await p.dialog.getByText('GitHub has no log for this check that P9 can read.').waitFor();
  await button(p.dialog, 'All checks').click(); await button(p.row('Other scanner'), 'Log').click();
  await p.page.waitForFunction(() => window.opened.length === 1); assert.deepEqual(await p.get('opened'), ['https://scan.example/1'], 'another service\'s check opens there');
  assert.deepEqual([await p.get('ran'), await p.get('acts'), await p.get('others'), p.errors], [undefined, [], [], []]);
});

test('Run again asks first, goes once, shows as running and is read until it ends', { timeout: 90000 }, async (t) => {
  const p = await openChecks(t, await openDist(t)), unit = p.row('Unit tests (linux)');
  await button(unit, 'Run again').click();
  await p.confirm.getByText('Run Unit tests (linux) again on example/shop? Checks that depend on it run again too. This uses CI minutes.').waitFor();
  await p.shot('checks-again-desktop');
  assert.deepEqual(await p.get('acts'), [], 'nothing before the answer');
  await button(p.confirm, 'Cancel').click(); assert.equal(await p.confirm.count(), 0);
  await button(unit, 'Run again').click(); await button(p.confirm, 'Run again').dblclick(); await p.page.clock.runFor(1000);
  await unit.getByLabel('running').waitFor();
  await p.shot('checks-running-desktop');
  assert.deepEqual(await p.get('acts'), [{ act: 'again', job: 71, repo: 'example/shop', head: HEAD }]);
  await p.set(() => { Object.assign(window.list.checks[0], { job: 171, state: 'IN_PROGRESS', seconds: null }); }); await p.page.clock.runFor(16000);
  await unit.getByLabel('running').waitFor();
  await p.set(() => { Object.assign(window.list.checks[0], { state: 'SUCCESS', seconds: 300 }); window.list.checks[3].state = 'SUCCESS'; }); await p.page.clock.runFor(16000);
  await unit.getByLabel('passed').waitFor();
  const reads = await p.get('reads'); await p.page.clock.runFor(60000); assert.equal(await p.get('reads'), reads, 'nothing runs: not read again');

  await p.set(() => { window.list.checks[0].state = 'FAILURE'; }); await p.dialog.getByRole('tab', { name: 'Overview' }).click(); await p.dialog.getByRole('tab', { name: /^Checks/ }).click();
  await p.replies({ status: 200, body: { ok: true, started: [171], refused: [{ names: ['Lint'], error: 'github-refused', output: 'This workflow is already running' }] } });
  await button(p.dialog, 'Run all failed (2)').click(); await p.confirm.getByText('Run the 2 failed checks again on example/shop?').waitFor(); await p.shot('checks-all-desktop');
  await button(p.confirm, 'Run again').click(); await p.page.clock.runFor(1000);
  await p.dialog.getByText('Lint did not start. GitHub refused it: This workflow is already running').waitFor();
  await unit.getByLabel('running').waitFor(); await p.row('Lint').getByLabel('failed').waitFor();
  assert.deepEqual([(await p.get('acts'))[1], await p.get('others'), p.errors], [{ act: 'again-failed', repo: 'example/shop', head: HEAD }, [], []]);
});

test('after a push Run again stops and offers Refresh; an older P9 keeps GitHub\'s links; a failed read says so', { timeout: 90000 }, async (t) => {
  const dist = await openDist(t), p = await openChecks(t, dist), unit = p.row('Unit tests (linux)');
  await p.replies({ status: 409, body: { error: 'pr-moved' } });
  await button(unit, 'Run again').click(); await button(p.confirm, 'Run again').click(); await p.page.clock.runFor(1000);
  await p.dialog.getByText('New commits were pushed, so these checks are for an older one.').waitFor(); await p.shot('checks-moved-desktop');
  assert.equal(await button(unit, 'Run again').count(), 0);
  await p.set(() => { window.pull.head = window.list.head = 'b'.repeat(40); }); await button(p.dialog, 'Refresh').click();
  await button(unit, 'Run again').waitFor(); assert.equal(await button(p.dialog, 'Refresh').count(), 0);
  const old = await openChecks(t, dist, { answer: { status: 404, body: {} } });
  await old.row('Build').waitFor(); assert.deepEqual([await old.dialog.getByRole('alert').count(), await button(old.dialog, 'Run again').count()], [0, 0]);
  const failed = await openChecks(t, dist, { answer: { status: 502, body: { error: 'gh-signed-out' } } });
  await failed.dialog.getByText('GitHub is signed out on the machine running P9').waitFor(); await failed.row('Build').waitFor();
  await failed.set(() => { window.answer = undefined; }); await button(failed.dialog, 'Retry').click(); await button(failed.row('Lint'), 'Run again').waitFor();
  const part = await openChecks(t, dist, { pull: { ...PULL, head: null, checks: null } });
  await part.dialog.getByText('The pull request could not be read in full').waitFor(); assert.equal(await part.dialog.getByText('New commits were pushed').count(), 0);
  await part.set((head) => { window.pull.head = head; }, HEAD); await button(part.dialog, 'Refresh').click(); await button(part.row('Lint'), 'Run again').waitFor();
  assert.deepEqual([...p.errors, ...old.errors, ...failed.errors, ...part.errors], []);
});

test('on a phone the list, the question and the log fit, and the buttons are small with room to press', { timeout: 90000 }, async (t) => {
  const p = await openChecks(t, await openDist(t), { phone: true }), unit = p.row('Unit tests (linux)'), fits = async () => assert.deepEqual(await sticksOut(p.page, '[data-slot="github-reference"]'), []);
  await button(unit, 'Run again').click(); await p.confirm.waitFor(); await p.shot('checks-again-phone'); await fits();
  const wrong = [...await smallButtons(button(p.dialog, 'Log'), 24), ...await smallButtons(button(p.row('Lint'), 'Run again'), 24), ...await smallButtons(p.confirm.getByRole('button')), ...await smallButtons(button(p.dialog, 'Run all failed (2)'))];
  await button(p.confirm, 'Cancel').click(); await button(unit, 'Log').click(); await p.log.waitFor(); await p.shot('checks-log-phone'); await fits();
  wrong.push(...await smallButtons(p.dialog.locator('[data-slot="github-check"]').getByRole('button', { name: /^(All checks|Full log|Open on GitHub)/ }), 24)); assert.deepEqual(wrong, []);
  await p.dialog.locator('[data-keep-scroll]').evaluate((e) => { e.scrollTop = e.scrollHeight; }); await tabsClear(p, 'on a phone'); await p.shot('checks-log-phone-scrolled');
  assert.deepEqual(p.errors, []);
});
