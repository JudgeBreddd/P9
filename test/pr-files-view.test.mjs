// The PR view's Viewed boxes on the Diff tab and its CodeQL notes on the Checks tab, on the built /next, with a bridge
// answering as the daemon does (pr-files.mjs; its own tests are in pr-files.test.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDist, smallButtons, sticksOut, LIST, HISTORY } from './next-live-shared.mjs';
import { linkName } from './helpers.mjs';

const HEAD = 'a'.repeat(40), HOME = '/ho' + 'me/sam'; // joined here, so the repository's own scans do not read it as someone's
const lines = (n, word) => Array.from({ length: n }, (_, i) => `+const ${word}${i + 1} = ${i + 1};`);
const part = (name, body) => [`diff --git ${name('a')} ${name('b')}`, `--- ${name('a')}`, `+++ ${name('b')}`, `@@ -0,0 +1,${body.length} @@`, ...body];
const DIFF = [...part((x) => `${x}/cart.mjs`, lines(40, 'cart')), ...part((x) => `"${x}/caf\\303\\251.mjs"`, lines(6, 'cafe')), ...part((x) => `${x}/price.mjs`, [...lines(60, 'price'), `+// built in ${HOME}/shop`]), ''].join('\n');
const FILES = { repo: 'example/shop', number: 13, head: HEAD, total: 4, files: [{ path: 'cart.mjs', state: 'UNVIEWED' }, { path: 'café.mjs', state: 'DISMISSED' }, { path: 'price.mjs', state: 'VIEWED' }, { path: 'big.lock', state: 'UNVIEWED' }] };
const note = (number, more = {}) => ({ number, level: 'high', title: 'Uncontrolled data used in path expression', text: 'This path depends on a <img src=x onerror="window.ran=1"> value.', path: 'price.mjs', line: 50, url: `https://github.com/example/shop/security/code-scanning/${number}`, ...more });
const NOTES = { repo: 'example/shop', number: 13, head: HEAD, checked: 'now', more: false, notes: [note(4), note(5, { level: 'warning', title: 'Unused variable', text: '', path: 'big.lock', line: 3 })] };
const PULL = { repo: 'example/shop', number: 13, kind: 'pull', url: 'https://github.com/example/shop/pull/13', title: 'Fix card checkout', state: 'OPEN', draft: false, author: 'sam', branch: 'fix-cards', base: 'main',
  head: HEAD, body: 'Cards keep their cents.', checks: [{ name: 'Lint', state: 'FAILURE', url: 'https://github.com/example/shop/actions/runs/9/job/91', seconds: 60 }], commits: [], comments: [], commentsIncomplete: false, canMerge: true };
const TALK = { repo: 'example/shop', number: 13, account: 'sam', locked: false, missing: { comments: 0, reviews: 0, threads: 0 }, comments: [], reviews: [], threads: [] };
const still = (page) => page.evaluate(async () => { await new Promise(r => setTimeout(r, 400)); await Promise.race([Promise.allSettled(document.getAnimations().filter(a => a.effect?.getTiming().iterations !== Infinity).map(a => a.finished)), new Promise(r => setTimeout(r, 3000))]); });

// window.files and window.notes: the two reads' answers; window.replies: the answers to the next ticks, in order.
async function openPull(t, { server, browser }, { phone = false, head = HEAD, truncated = false, files = { status: 200, body: FILES }, notes = { status: 200, body: NOTES } } = {}) {
  const context = await browser.newContext(phone ? { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true } : { viewport: { width: 1440, height: 900 } });
  t.after(() => context.close());
  const page = await context.newPage(), errors = []; page.on('pageerror', e => errors.push(e.message));
  const history = HISTORY.map(e => e.cursor === 7 ? { ...e, data: { ...e.data, content: { type: 'text', text: 'Look at #13.' } } } : e);
  await page.addInitScript(({ list, history, ...given }) => {
    Object.assign(window, given, { acts: [], replies: [], reads: { files: 0, notes: 0 }, others: [], opened: [] });
    window.p9 = { openLink: async (u) => { window.opened.push(u); return { opened: true }; }, chat: async (action, body) => {
      if (action === 'list') return { status: 200, body: { conversations: list, lists: {} } };
      if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: 'Card shop', github: { repo: 'example/shop', folder: 'checkout' } }] } };
      if (action === 'events' && body.only) return { status: 200, body: { events: history.filter(e => body.only.includes(e.conversation)), cursor: 8 } };
      if (action === 'githubReference') return { status: 200, body: body.diff ? { diff: window.diff, truncated: window.truncated } : structuredClone(window.pull) };
      if (action === 'githubComments' && !body.act) return { status: 200, body: structuredClone(window.talk) };
      if (action === 'prWords') return { status: 200, body: { words: '' } };
      if (action === 'prDismissed') return { status: 200, body: { keys: [] } };
      if (action === 'githubChecks' && !body.act) return body.job ? { status: 200, body: { job: body.job, step: 'Lint', text: 'one\ntwo', errors: [], left: 0 } }
        : { status: 200, body: { repo: 'example/shop', number: 13, head: window.pull.head, missing: 0, checks: [{ ...window.pull.checks[0], job: 91, run: 9 }] } };
      if (action === 'githubFiles' && !body.act) { const k = body.notes ? 'notes' : 'files'; window.reads[k]++; const r = structuredClone(window[k]); if (window.holdRead) await new Promise(r => { window.freeRead = r; }); return r; }
      if (action === 'githubFiles') { window.acts.push(body.act); if (window.hold) await new Promise(r => { window.free = r; }); else await new Promise(r => setTimeout(r, 100)); const r = window.replies.shift() ?? { status: 200, body: { ok: true } };
        if (r.status === 200) window.files.body.files.find(f => f.path === body.act.path).state = body.act.on ? 'VIEWED' : 'UNVIEWED'; return r; }
      if (action === 'prompt' || body.act) window.others.push(action);
      return new Promise(() => {});
    } };
  }, { list: LIST, history, pull: { ...PULL, head }, talk: TALK, diff: DIFF, truncated, files, notes });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  const dialog = page.locator('[data-slot="github-reference"]'), link = page.getByRole('button', { name: linkName(13) }).first();
  for (let left = 6; ; left--) {
    if (!await dialog.count()) await link.click({ timeout: 15000 });
    try { await dialog.getByRole('tab', { name: /^Diff/ }).waitFor({ timeout: 3000 }); break; } catch (e) { if (!left) throw e; }
  }
  const get = (k) => page.evaluate((k) => window[k], k), file = (name) => dialog.locator(`[data-file="${name}"]`);
  assert.deepEqual(await get('reads'), { files: 0, notes: 0 }, 'each is read only once its tab is opened');
  return { page, errors, dialog, file, get, tab: (name) => dialog.getByRole('tab', { name: new RegExp('^' + name) }).click(), box: (name) => dialog.getByRole('checkbox', { name: `Viewed ${name}`, exact: true }),
    rows: (name) => file(name).locator('[data-line]').count(), line: dialog.locator('[data-slot="pr-viewed"]'), notes: dialog.locator('[data-slot="codeql"]'), set: (f, x) => page.evaluate(f, x), replies: (...r) => page.evaluate((r) => window.replies.push(...r), r),
    seen: (name, n) => page.waitForFunction(([name, n]) => { const e = document.querySelector(`[data-file="${name}"] [data-line="${n}"]`)?.getBoundingClientRect(), b = document.querySelector('[data-slot="github-reference"] [data-keep-scroll]').getBoundingClientRect(); return e && e.top >= b.top && e.bottom <= b.bottom; }, [name, n]),
    shot: async (name) => { await still(page); if (!process.env.GITHUB_ACTIONS) console.log(`P9_SHOT ${name} ` + (await page.screenshot()).toString('base64')); } };
}
const button = (at, name) => at.getByRole('button', { name, exact: true });

test('the boxes are GitHub\'s: a viewed file is folded, a tick goes there and folds, an untick opens it', { timeout: 90000 }, async (t) => {
  const p = await openPull(t, await openDist(t)); await p.tab('Diff');
  await p.line.getByText('1 / 4 viewed', { exact: true }).waitFor(); await p.line.getByText('1 file is not in the diff shown here. Open on GitHub shows it.').waitFor();
  assert.deepEqual([await p.rows('price.mjs'), await p.rows('cart.mjs')], [0, 40]);
  await p.file('café.mjs').getByText('Changed since you viewed it').waitFor(); assert.equal(await p.box('café.mjs').getAttribute('aria-checked'), 'false');
  await p.shot('viewed-desktop');
  await p.box('cart.mjs').click(); await p.line.getByText('2 / 4 viewed', { exact: true }).waitFor(); assert.equal(await p.rows('cart.mjs'), 0);
  await p.box('café.mjs').click(); await p.line.getByText('3 / 4 viewed', { exact: true }).waitFor(); assert.equal(await p.dialog.getByText('Changed since').count(), 0);
  await button(p.file('price.mjs'), 'Open price.mjs').click(); assert.equal(await p.rows('price.mjs'), 61); assert.equal(await p.box('price.mjs').getAttribute('aria-checked'), 'true', 'opening it unticks nothing');
  await button(p.file('price.mjs'), 'Fold price.mjs').click(); assert.equal(await p.rows('price.mjs'), 0);
  await p.box('price.mjs').click(); await p.line.getByText('2 / 4 viewed', { exact: true }).waitFor(); assert.equal(await p.rows('price.mjs'), 61);
  const act = (path, on) => ({ act: 'viewed', path, on, repo: 'example/shop', head: HEAD });
  assert.deepEqual([await p.get('acts'), await p.get('others'), p.errors], [[act('cart.mjs', true), act('café.mjs', true), act('price.mjs', false)], [], []]);
});

test('a refused tick goes back and says why; after a push the boxes stop; a failed read or an older P9 leaves the diff', { timeout: 90000 }, async (t) => {
  const dist = await openDist(t), p = await openPull(t, dist); await p.tab('Diff'); await p.box('cart.mjs').waitFor();
  await p.replies({ status: 409, body: { error: 'github-refused', output: 'Could not find that file' } }, { status: 409, body: { error: 'pr-moved' } });
  await p.box('cart.mjs').click(); await p.line.getByText('cart.mjs: GitHub refused it: Could not find that file').waitFor();
  assert.deepEqual([await p.box('cart.mjs').getAttribute('aria-checked'), await p.rows('cart.mjs')], ['false', 40]);
  await p.box('cart.mjs').click(); await p.line.getByText('New commits were pushed, so this diff is an older one.').waitFor();
  assert.deepEqual([await p.dialog.getByRole('checkbox').count(), await p.rows('cart.mjs')], [0, 40]); await p.shot('viewed-moved-desktop');
  await p.set(() => { window.pull.head = window.files.body.head = 'b'.repeat(40); }); await button(p.line, 'Refresh').click();
  await p.box('cart.mjs').click(); await p.line.getByText('2 / 4 viewed', { exact: true }).waitFor(); assert.equal((await p.get('acts'))[2].head, 'b'.repeat(40));

  const failed = await openPull(t, dist, { files: { status: 502, body: { error: 'gh-signed-out' } } }); await failed.tab('Diff');
  await failed.line.getByText('The Viewed boxes could not be read. GitHub is signed out on the machine running P9').waitFor(); assert.equal(await failed.rows('price.mjs'), 61);
  await failed.set((files) => { window.files = { status: 200, body: files }; }, FILES); await button(failed.line, 'Retry').click(); await failed.box('cart.mjs').waitFor();
  const old = await openPull(t, dist, { files: { status: 404, body: {} }, notes: { status: 404, body: {} } }); await old.tab('Diff'); await old.file('cart.mjs').waitFor();
  await old.tab('Checks'); await old.dialog.locator('[data-check="Lint"]').waitFor(); await old.page.waitForFunction(() => window.reads.files && window.reads.notes);
  await old.page.waitForTimeout(300); assert.deepEqual([await old.line.count(), await old.notes.count(), await old.dialog.getByRole('checkbox').count()], [0, 0, 0]);
  assert.deepEqual([...p.errors, ...failed.errors, ...old.errors], []);
});

test('a read never overlaps a tick, and one a tick stopped is made again once the last tick settles', { timeout: 90000 }, async (t) => {
  const p = await openPull(t, await openDist(t)); await p.tab('Diff'); await p.box('cart.mjs').waitFor(); const reads = async () => (await p.get('reads')).files;
  const state = async (name) => [await p.box(name).getAttribute('aria-checked'), await p.box(name).isDisabled()];
  // The tab left and opened again while a tick is on its way: GitHub still has the old state, and is asked only after.
  await p.set(() => { window.hold = true; }); await p.box('cart.mjs').click(); await p.page.waitForFunction(() => window.free);
  await p.tab('Checks'); await p.tab('Diff'); await p.page.waitForTimeout(300);
  assert.deepEqual([await reads(), ...await state('cart.mjs')], [1, 'true', true]);
  await p.set(() => { window.hold = false; window.free(); }); await p.page.waitForFunction(() => window.reads.files === 2); await p.page.waitForTimeout(300);
  assert.deepEqual(await state('cart.mjs'), ['true', false]); await p.line.getByText('2 / 4 viewed', { exact: true }).waitFor();
  // A tick GitHub took without saying so, and another file ticked while that is being read again.
  await p.set(() => { window.holdRead = true; }); await p.replies({ status: 502, body: { error: 'viewed-unknown' } });
  await p.box('café.mjs').click(); await p.line.getByText('café.mjs: GitHub did not say whether it took the tick.').waitFor(); await p.page.waitForFunction(() => window.freeRead);
  await p.set(() => { window.files.body.files[1].state = 'VIEWED'; window.holdRead = false; }); await p.box('price.mjs').click(); await p.page.waitForFunction(() => window.reads.files === 4);
  await p.line.getByText('2 / 4 viewed', { exact: true }).waitFor(); await p.set(() => window.freeRead()); await p.page.waitForTimeout(300);
  assert.deepEqual([await state('café.mjs'), await state('price.mjs'), p.errors], [['true', false], ['false', false], []]);
});

test('a tick\'s error goes once a read shows it was taken, and on Refresh; one left on an unseen commit is said', { timeout: 90000 }, async (t) => {
  const p = await openPull(t, await openDist(t)); await p.tab('Diff'); await p.box('cart.mjs').waitFor(); const said = p.line.getByText('GitHub did not say whether it took the tick.');
  await p.set(() => { window.holdRead = true; }); await p.replies({ status: 502, body: { error: 'viewed-unknown' } }); await p.box('cart.mjs').click(); await said.waitFor();
  await p.page.waitForFunction(() => window.freeRead); await p.set(() => { window.files.body.files[0].state = 'VIEWED'; });
  await p.set(() => { window.holdRead = false; window.freeRead(); }); await p.page.waitForTimeout(300); assert.equal(await said.count(), 1, 'that read still had it unticked');
  await p.tab('Checks'); await p.tab('Diff'); await said.waitFor({ state: 'detached' }); assert.equal(await p.box('cart.mjs').getAttribute('aria-checked'), 'true');
  // An untick, and then no answer to the read after it: nothing shows that it was taken, so it is still said.
  await p.replies({ status: 502, body: { error: 'viewed-unknown' } }); await p.set(() => { window.kept = window.files; window.files = { status: 502, body: { error: 'gh-error' } }; }); await p.box('price.mjs').click();
  await p.line.getByText('The Viewed boxes could not be read.').waitFor(); await p.line.getByText('price.mjs: GitHub did not say whether it took the tick.').waitFor();
  await p.set(() => { window.files = window.kept; }); await button(p.line, 'Retry').click(); await p.box('café.mjs').waitFor();
  await p.replies({ status: 409, body: { error: 'pr-moved', left: true } }); await p.set(() => { window.files.body.head = 'b'.repeat(40); window.files.body.files[1].state = 'VIEWED'; });
  await p.box('café.mjs').click(); const left = p.line.getByText('café.mjs is now ticked Viewed at the newer commit, which you have not seen, and P9 could not take that back. Refresh, then untick it.');
  await left.waitFor(); await p.page.waitForFunction(() => window.reads.files === 6); await p.page.waitForTimeout(300); assert.equal(await left.count(), 1); await p.shot('viewed-left-desktop');
  await p.set(() => { window.pull.head = 'b'.repeat(40); }); await button(p.line, 'Refresh').click(); await p.box('café.mjs').waitFor(); assert.equal(await left.count(), 0); assert.deepEqual(p.errors, []);
});

test('with no newest commit to compare, both tabs say so and offer to read again', { timeout: 90000 }, async (t) => {
  const p = await openPull(t, await openDist(t), { head: null, files: { status: 502, body: { error: 'gh-error' } }, notes: { status: 502, body: { error: 'gh-error' } } });
  await p.tab('Checks'); await p.notes.getByText('GitHub did not answer.').waitFor(); assert.equal(await button(p.notes, 'Read again').count(), 1);
  await p.set((body) => { window.notes = { status: 200, body }; }, NOTES); await button(p.notes, 'Read again').click(); await p.notes.locator('[data-note="4"]').waitFor(); assert.equal(await p.notes.getByText('has not read the newest commit').count(), 0);
  await p.tab('Diff'); await p.line.getByText('GitHub did not give this pull request’s newest commit, so there are no Viewed boxes here.').waitFor();
  assert.equal(await p.dialog.getByRole('checkbox').count(), 0); await p.shot('viewed-no-commit-desktop');
  await p.set(([files, head]) => { window.files = { status: 200, body: files }; window.pull.head = head; }, [FILES, HEAD]); await button(p.line, 'Refresh').click(); await p.box('cart.mjs').waitFor(); assert.deepEqual(p.errors, []);
});

test('a diff that was cut says so on its last file, where the box is', { timeout: 90000 }, async (t) => {
  const p = await openPull(t, await openDist(t), { truncated: true }), cut = p.dialog.locator('[data-slot="diff-cut"]'); await p.tab('Diff'); await p.box('price.mjs').waitFor();
  assert.equal(await cut.count(), 0, 'the last file is viewed, so folded'); await button(p.file('price.mjs'), 'Open price.mjs').click();
  await p.file('price.mjs').getByText('The diff was cut in this file, so the rest of it is not shown. Open on GitHub shows it.').waitFor(); assert.equal(await cut.count(), 1); await cut.scrollIntoViewIfNeeded(); await p.shot('viewed-cut-desktop'); assert.deepEqual(p.errors, []);
});

test('a CodeQL note is plain text and opens its line, in a folded file too; so does the personal info check', { timeout: 90000 }, async (t) => {
  const p = await openPull(t, await openDist(t)); await p.tab('Checks');
  await p.notes.getByText('Uncontrolled data used in path expression').waitFor(); await p.dialog.locator('[data-check="Lint"]').waitFor(); await p.shot('codeql-desktop');
  assert.equal(await p.notes.locator('img').count(), 0); assert.match(await p.notes.innerText(), /<img src=x onerror="window\.ran=1">/);
  await button(p.notes.locator('[data-note="4"]'), 'Open').click(); await p.page.waitForFunction(() => window.opened.length === 1); assert.deepEqual(await p.get('opened'), ['https://github.com/example/shop/security/code-scanning/4']);
  await button(p.dialog.locator('[data-check="Lint"]'), 'Log').click(); await p.dialog.locator('[data-slot="check-log"]').waitFor(); assert.equal(await p.notes.isVisible(), false, 'an open log has the tab to itself');
  await button(p.dialog, 'All checks').click(); await button(p.notes, 'price.mjs:50').click(); await p.seen('price.mjs', 50); await p.box('price.mjs').waitFor();
  assert.equal(await p.box('price.mjs').getAttribute('aria-checked'), 'true'); await p.seen('price.mjs', 50); await p.shot('codeql-jump-desktop');
  await p.tab('Checks'); await button(p.notes, 'big.lock:3').click(); await p.dialog.getByText('big.lock is not in the diff shown here. Open on GitHub shows it.').waitFor();
  await button(p.file('price.mjs'), 'Fold price.mjs').click(); assert.equal(await p.rows('price.mjs'), 0);
  await p.dialog.locator('[data-slot="pr-marks-count"]').click(); await p.seen('price.mjs', 61);
  assert.deepEqual([await p.get('ran'), await p.get('acts'), await p.get('others'), p.errors], [undefined, [], [], []]);
});

test('no notes is said only when CodeQL read the newest commit; anything else says what is missing', { timeout: 90000 }, async (t) => {
  const p = await openPull(t, await openDist(t), { notes: { status: 200, body: { ...NOTES, notes: [], checked: 'older' } } }); await p.tab('Checks');
  const then = async (body, words, status = 200) => { await p.set(([status, body]) => { window.notes = { status, body }; }, [status, body]); await button(p.notes, 'Read again').click(); await p.notes.getByText(words).waitFor(); assert.equal(await p.notes.getByText('No CodeQL notes.').count(), 0); };
  await p.notes.getByText('CodeQL has not read the newest commit in every language.', { exact: true }).waitFor(); assert.equal(await p.notes.getByText('No CodeQL notes.').count(), 0);
  await then({ ...NOTES, checked: 'older' }, 'These are from an earlier one, so a line may have moved.'); assert.equal(await p.notes.locator('[data-note]').count(), 2);
  await then({ ...NOTES, notes: [], checked: 'never' }, 'CodeQL has not read this pull request, so there may be notes later.');
  await then({ error: 'no-code-scanning' }, 'CodeQL is not set up for this repository, or the current login cannot read its notes.', 409); await p.shot('codeql-none-desktop');
  await then({ error: 'gh-error' }, 'GitHub did not answer.', 502); await p.dialog.locator('[data-check="Lint"]').waitFor();
  await p.set((body) => { window.notes = { status: 200, body }; }, { ...NOTES, notes: [] }); await button(p.notes, 'Read again').click(); await p.notes.getByText('No CodeQL notes.').waitFor();
  assert.deepEqual([await button(p.notes, 'Read again').count(), p.errors], [0, []]);
});

test('on a phone the boxes and the notes fit, small with room to press', { timeout: 90000 }, async (t) => {
  const p = await openPull(t, await openDist(t), { phone: true }), fits = async () => assert.deepEqual(await sticksOut(p.page, '[data-slot="github-reference"]'), []);
  await p.tab('Diff'); await p.box('cart.mjs').waitFor(); await p.shot('viewed-phone'); await fits();
  assert.ok((await p.file('cart.mjs').locator('label').boundingBox()).height >= 43);
  const wrong = [...await smallButtons(p.dialog.getByRole('button', { name: /^(Open|Fold) .*\.mjs$/ }), 24), ...await smallButtons(button(p.dialog, 'Look for extra code'))];
  await p.file('cart.mjs').locator('label').tap(); await p.line.getByText('2 / 4 viewed', { exact: true }).waitFor(); assert.equal((await p.get('acts')).length, 1, 'one press, one tick');
  await p.tab('Checks'); await p.notes.locator('[data-note]').first().waitFor(); await p.shot('codeql-phone'); await fits();
  wrong.push(...await smallButtons(button(p.notes, 'Open'), 24), ...await smallButtons(p.notes.getByRole('button', { name: /:\d+$/ }), 18)); assert.deepEqual(wrong, []);
  assert.deepEqual(p.errors, []);
});
