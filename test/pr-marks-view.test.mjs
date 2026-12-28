// The PR view's personal info check on the built /next: the count, the steps across tabs and the amber marks, with a
// bridge answering as the daemon does (what is found: personal-info.test.mjs), and the box for one's own words.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDist, smallButtons, sticksOut, LIST, HISTORY } from './next-live-shared.mjs';
import { linkName } from './helpers.mjs';

// Joined here, so the repository's own scans do not read them as someone's.
const HOME = '/ho' + 'me/sam', MAIL = 'sam@' + 'shop.dev', PHONE = '(312) 867' + '-5309', KEY = 'gh' + 'p_' + 'a1B2'.repeat(9);
const said = (id, h, author, body) => ({ id, body, author, association: 'OWNER', at: `2026-12-01T${h}:00:00Z`, up: { count: 0, mine: false } });
const TALK = { repo: 'example/shop', number: 13, account: 'sam', locked: false, missing: { comments: 0, reviews: 0, threads: 0 },
  comments: [said('IC_1', '08', 'ann', `Call ${PHONE} first.`), said('IC_2', '09', 'kim', `No, call ${PHONE}.`)], reviews: [{ ...said('PRR_1', '10', 'ann', `Ask ${MAIL}.`), state: 'APPROVED' }],
  threads: [{ id: 'PRRT_1', path: 'cart.mjs', line: 4, resolved: true, outdated: false, canReply: true, canResolve: true, missing: 0, comments: [said('PRRC_1', '11', 'ann', 'It ran on 192.168.1.20.')] }] };
const added = (n) => Array.from({ length: n }, (_, i) => `+const line${i + 1} = ${i + 1};`);
const DIFF = ['diff --git a/cart.mjs b/cart.mjs', '--- a/cart.mjs', '+++ b/cart.mjs', '@@ -1,2 +1,122 @@', ` // kept: ${HOME}/kept`, `-// gone: ${HOME}/gone`, ...added(120), `+const key = '${KEY}'; // kestrel`, ''].join('\n');
const PULL = { repo: 'example/shop', number: 13, kind: 'pull', url: 'https://github.com/example/shop/pull/13', title: 'Fix card checkout', state: 'OPEN', draft: false, author: 'sam', branch: 'fix-cards', base: 'main',
  head: 'a'.repeat(40), body: `Built in ${HOME}/shop. The placeholder /ho${'me'}/user/shop is fine.\n\n[Notes](https://files.example.com/kestrel)`, checks: [], commits: [], comments: [{ id: 1, body: `Call ${PHONE} first.`, author: 'ann', at: '2026-12-01T08:00:00Z' }], commentsIncomplete: false, canMerge: true };
const still = (page) => page.evaluate(async () => { await new Promise(r => setTimeout(r, 400)); await Promise.race([Promise.allSettled(document.getAnimations().filter(a => a.effect?.getTiming().iterations !== Infinity).map(a => a.finished)), new Promise(r => setTimeout(r, 3000))]); });

async function openPull(t, { server, browser }, { phone = false, pull = {}, talk = { status: 200, body: TALK }, hold = false, diff = { status: 200, body: { diff: DIFF, truncated: false } }, words = { status: 200, body: { words: 'Kestrel' } }, gone = [], colours } = {}) {
  const context = await browser.newContext(phone ? { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true } : { viewport: { width: 1440, height: 900 } });
  t.after(() => context.close());
  const page = await context.newPage(), errors = []; page.on('pageerror', e => errors.push(e.message));
  const history = HISTORY.map(e => e.cursor === 7 ? { ...e, data: { ...e.data, content: { type: 'text', text: 'Look at #13.' } } } : e);
  await page.addInitScript(({ hold, list, history, ...given }) => {
    Object.assign(window, given, { diffs: 0, others: [] });
    window.p9 = { chat: async (action, body) => {
      if (action === 'list') return { status: 200, body: { conversations: list, lists: {} } };
      if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: 'Card shop', github: { repo: 'example/shop', folder: 'checkout' } }] } };
      if (action === 'events' && body.only) return { status: 200, body: { events: history.filter(e => body.only.includes(e.conversation)), cursor: 8 } };
      if (action === 'githubReference' && body.diff) { window.diffs++; return structuredClone(window.diff); }
      if (action === 'githubReference') return { status: 200, body: structuredClone(window.pull) };
      if (action === 'githubComments' && !body.act) { await window.held; return structuredClone(window.talk); }
      if (action === 'prDismissed') {
        if (window.refuse) return window.refuse;
        if (!('key' in body)) return { status: 200, body: { keys: [...window.gone] } };
        window.gone = window.gone.filter((k) => k !== body.key); if (body.on) window.gone.push(body.key);
        return { status: 200, body: { ok: true } };
      }
      if (action === 'prWords') { if ('words' in body) window.others.push(action); return window.words; }
      if (action === 'prompt' || body.act) window.others.push(action);
      return new Promise(() => {});
    } };
    if (hold) window.held = new Promise(r => { window.release = r; });
  }, { hold, list: LIST, history, pull: { ...PULL, ...pull }, talk, diff, words, gone, refuse: null });
  if (colours) await page.route('**/_astro/*.js', async (route) => {
    const response = await route.fetch();
    if ((await response.text()).includes('FormatString')) await colours;
    await route.fulfill({ response });
  });
  const show = async () => {
    await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
    for (let left = 6; ; left--) {
      if (!await dialog.count()) await link.click({ timeout: 15000 });
      try { await dialog.locator('[data-slot="pr-marks-count"], [data-slot="pr-marks"]').first().waitFor({ timeout: 3000 }); break; } catch (e) { if (!left) throw e; }
    }
  };
  const dialog = page.locator('[data-slot="github-reference"]'), link = page.getByRole('button', { name: linkName(13) }).first();
  await show();
  const strip = dialog.locator('[data-slot="pr-marks"]'), count = dialog.locator('[data-slot="pr-marks-count"]');
  // Read once none is empty: the diff's colours arriving put new text in its place, and the marks are drawn on that a frame later.
  const marked = async (name = 'p9-personal') => { await page.waitForFunction((name) => [...CSS.highlights.get(name) ?? []].every(String), name); return page.evaluate((name) => [...CSS.highlights.get(name) ?? []].map(String), name); };
  // The one the strip is at: marked, and inside the part of the tab that shows.
  const at = (text) => page.waitForFunction((text) => { const r = [...CSS.highlights.get('p9-personal-one') ?? []][0]; if (!r || String(r) !== text) return false;
    const a = r.getBoundingClientRect(), b = document.querySelector('[data-slot="github-reference"] [data-keep-scroll]').getBoundingClientRect(); return a.height > 0 && a.top >= b.top && a.bottom <= b.bottom && a.left < b.right; }, text);
  const shot = async (name) => { await still(page); if (!process.env.GITHUB_ACTIONS) console.log(`P9_SHOT ${name} ` + (await page.screenshot()).toString('base64')); };
  return { page, errors, dialog, strip, count, show, press: (name) => strip.getByRole('button', { name, exact: true }).click(), marked, at, shot, next: strip.getByRole('button', { name: 'Next thing to check' }), back: strip.getByRole('button', { name: 'Previous thing to check' }),
    tab: () => dialog.getByRole('tab', { selected: true }).innerText(), get: (k) => page.evaluate((k) => window[k], k) };
}

test('it counts what is there and steps through it across the tabs, each one marked and in view', { timeout: 90000 }, async (t) => {
  const p = await openPull(t, await openDist(t));
  await p.count.getByText('8 things to check', { exact: true }).waitFor(); // two in the description, four in the comments, two in the diff
  await p.page.waitForFunction(() => CSS.highlights.get('p9-personal')?.size); assert.deepEqual(await p.marked(), [`${HOME}/shop`], 'the placeholder is not marked');
  await p.shot('marks-desktop');
  await p.count.click(); await p.at(`${HOME}/shop`); await p.strip.getByText(`1 of 8. Home folder in the description: ${HOME}/shop`).waitFor();
  await p.next.click(); await p.strip.getByText('2 of 8. Your word in the description: kestrel It is not on the page as shown').waitFor();
  await p.next.click(); await p.at(PHONE); await p.strip.getByText('3 of 8. Phone number in a comment by ann').waitFor(); assert.match(await p.tab(), /^Comments/);
  const inside = () => p.page.evaluate(() => [...CSS.highlights.get('p9-personal-one')][0].startContainer.parentElement.closest('[data-comment]').dataset.comment);
  assert.equal(await inside(), 'IC_1');
  await p.next.click(); await p.strip.getByText('4 of 8. Phone number in a comment by kim').waitFor(); await p.at(PHONE); assert.equal(await inside(), 'IC_2', 'the same number, the other comment');
  await p.next.click(); await p.at(MAIL); await p.strip.getByText('5 of 8. Email address in a comment by ann').waitFor(); await p.shot('marks-comments-desktop');
  await p.next.click(); await p.strip.getByText('6 of 8. Private network address in a comment by ann: 192.168.1.20 It is not on the page as shown').waitFor();
  await p.dialog.getByRole('button', { name: 'Show 1 resolved thread' }).click(); await p.at('192.168.1.20');
  assert.equal(await p.strip.getByText('It is not on the page').count(), 0, 'found once the thread is open');
  await p.next.click(); await p.at(KEY); await p.strip.getByText('7 of 8. Key in cart.mjs:122').waitFor(); assert.match(await p.tab(), /^Diff/);
  assert.deepEqual(await p.marked(), [KEY, 'kestrel'], 'added lines only'); await p.shot('marks-diff-desktop');
  await p.next.click(); await p.at('kestrel'); await p.next.click(); await p.at(`${HOME}/shop`); assert.match(await p.tab(), /^Overview/);
  await p.back.click(); await p.at('kestrel'); await p.strip.getByText('8 of 8.').waitFor();
  assert.deepEqual([await p.get('diffs'), await p.get('others'), p.errors], [1, [], []], 'read once; it sends nothing');
});

test('stepping to a mark opens its enclosing disclosures and keeps it visible when code colours arrive', { timeout: 90000 }, async (t) => {
  const colours = Promise.withResolvers();
  const body = [
    '<details><summary>Build logs</summary>',
    '<details><summary>Paths</summary>',
    '<p>Built in ' + HOME + '/shop.</p>',
    '',
    '```py',
    'def retry():',
    '    return 3',
    '```',
    '',
    '</details></details>',
    '',
    '<details><summary>Other logs</summary>',
    '<p>Built in ' + HOME + '/other.</p>',
    '</details>',
  ].join('\n');
  try {
    const p = await openPull(t, await openDist(t), { pull: { body, comments: [] }, colours: colours.promise });
    const overview = p.dialog.locator('[data-pr-text="overview"]');
    const shown = async () => {
      assert.deepEqual(await overview.locator('details[open] > summary').allTextContents(), ['Build logs', 'Paths']);
      assert.ok((await overview.innerText()).includes(HOME + '/shop'), 'the marked path is visible');
      assert.ok(!(await overview.innerText()).includes(HOME + '/other'), 'the other mark remains hidden');
    };
    await p.count.waitFor();
    assert.equal(await overview.locator('details[open]').count(), 0);
    await p.count.click();
    await p.at(HOME + '/shop');
    await shown();
    assert.equal(await overview.locator('pre code span[class]').count(), 0);
    colours.resolve();
    await overview.locator('pre code span[class]').first().waitFor();
    await p.at(HOME + '/shop');
    await shown();
    assert.deepEqual(p.errors, []);
  } finally {
    colours.resolve();
  }
});

test('nothing found never says clean, and what was not read is named', { timeout: 90000 }, async (t) => {
  const dist = await openDist(t), none = { pull: { body: 'Cards keep their cents.', comments: [] }, talk: { status: 200, body: { ...TALK, comments: [], reviews: [], threads: [] } }, diff: { status: 200, body: { diff: 'diff --git a/a b/a\n--- a/a\n+++ b/a\n@@ -1 +1 @@\n+ok\n', truncated: true } } };
  const cut = await openPull(t, dist, none);
  await cut.strip.getByText('Nothing found in the description, comments or added lines. It can miss things.').waitFor(); await cut.strip.getByText('The diff is longer than P9 reads, so the rest of it was not checked.').waitFor();
  assert.doesNotMatch(await cut.strip.innerText(), /clean|safe/i); assert.equal(await cut.next.count(), 0); await cut.shot('marks-none-desktop');
  const bad = await openPull(t, dist, { ...none, diff: { status: 502, body: { error: 'gh-error' } }, talk: { status: 404, body: {} }, words: { status: 503, body: {} } });
  await bad.strip.getByText('The diff could not be read, so it was not checked. Some comments, or the end of a long text, were not read, so they were not checked. Your own words could not be read, so they were not checked.').waitFor();
  await bad.page.evaluate((d) => { window.diff = d; }, { status: 200, body: { diff: DIFF, truncated: false } });
  await bad.strip.getByRole('button', { name: 'Read the diff again' }).click(); await bad.count.getByText('1 thing to check', { exact: true }).waitFor();
  assert.equal(await bad.strip.getByText('The diff could not be read').count(), 0);
  assert.deepEqual([...cut.errors, ...bad.errors], []);
});

test('a step stays on what it named while the comments arrive, and comments that could not be read again are named', { timeout: 90000 }, async (t) => {
  const p = await openPull(t, await openDist(t), { hold: true, pull: { body: 'Cards.', comments: [], failed: 'gh-error' } });
  await p.count.getByText('2+ things to check', { exact: true }).waitFor(); await p.count.click(); await p.at(KEY); await p.strip.getByText('1 of 2. Key in cart.mjs:122').waitFor();
  await p.page.evaluate(() => window.release()); await p.strip.getByText('5 of 6. Key in cart.mjs:122').waitFor(); await p.at(KEY);
  // Another open view's marks are in the same list: this one leaves them there.
  await p.page.evaluate(() => { const r = document.createRange(); r.selectNodeContents(document.body.appendChild(Object.assign(document.createElement('p'), { textContent: 'another view' }))); CSS.highlights.get('p9-personal').add(r); });
  await p.next.click(); await p.at('kestrel'); assert.deepEqual((await p.marked()).sort(), ['another view', KEY, 'kestrel'].sort());
  await p.page.evaluate(() => { window.talk = { status: 502, body: { error: 'gh-error' } }; });
  await p.dialog.locator('[data-slot="pr-kept"]').getByRole('button', { name: 'Retry', exact: true }).click(); // reads the pull request and its comments again
  await p.strip.getByText('Newer comments could not be read, so they were not checked.').waitFor(); await p.strip.getByText('6 of 6.').waitFor();
  assert.deepEqual(p.errors, []);
});

test('a copy the page does not show is said, and the one stepped to can be read in the light theme too', { timeout: 90000 }, async (t) => {
  const p = await openPull(t, await openDist(t), { pull: { body: '[Notes](https://files.example.com/kestrel) by kestrel', comments: [] } });
  await p.count.getByText('8 things to check', { exact: true }).waitFor(); await p.count.click(); await p.at('kestrel');
  await p.strip.getByText('1 of 8. Your word in the description: kestrel The page does not show every copy of it, so the one marked may be another.').waitFor();
  await p.next.click(); await p.at('kestrel'); await p.strip.getByText('2 of 8.').waitFor();
  const contrast = () => p.page.evaluate(() => {
    const c = document.createElement('canvas').getContext('2d', { willReadFrequently: true }), of = getComputedStyle(document.querySelector('[data-pr-text] p'), '::highlight(p9-personal-one)');
    const light = (x) => { c.clearRect(0, 0, 1, 1); c.fillStyle = x; c.fillRect(0, 0, 1, 1); const [r, g, b, a] = [...c.getImageData(0, 0, 1, 1).data].map((v) => { v /= 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return a < 1 ? NaN : 0.2126 * r + 0.7152 * g + 0.0722 * b; };
    const [a, b] = [light(of.color), light(of.backgroundColor)].sort((x, y) => y - x); return (a + 0.05) / (b + 0.05);
  });
  const dark = await contrast(); await p.page.evaluate(() => document.documentElement.classList.remove('dark')); const light = await contrast();
  assert.ok(dark >= 4.5 && light >= 4.5, `letters on amber: dark ${dark}, light ${light}`); await p.shot('marks-light-desktop');
  assert.deepEqual(p.errors, []);
});

test('the count stands on the tabs’ line whichever is open, and leads to what it counts', { timeout: 90000 }, async (t) => {
  const p = await openPull(t, await openDist(t)); await p.count.getByText('8 things to check', { exact: true }).waitFor();
  for (const name of ['Overview', 'Diff', 'Checks', 'Comments', 'Commits']) {
    const tab = p.dialog.getByRole('tab', { name: new RegExp('^' + name) }); await tab.click(); await p.count.waitFor();
    const [a, b] = [await tab.boundingBox(), await p.count.boundingBox()];
    assert.ok(Math.abs(a.y + a.height / 2 - b.y - b.height / 2) <= 4 && b.x > a.x + a.width, `${name}: on the same line, after the tabs`);
  }
  await p.shot('marks-commits-desktop');
  await p.count.click(); await p.at(`${HOME}/shop`); assert.match(await p.tab(), /^Overview/);
  await p.next.click(); await p.next.click(); await p.at(PHONE); await p.dialog.getByRole('tab', { name: /^Commits/ }).click();
  await p.count.click(); await p.at(PHONE); await p.strip.getByText('3 of 8.').waitFor(); assert.match(await p.tab(), /^Comments/, 'back to the one it was at');
  assert.deepEqual(p.errors, []);
});

test('a dismissed one stops counting, stays so after a reload, and comes back with Undo or when its line changes', { timeout: 120000 }, async (t) => {
  const dist = await openDist(t), line = (n, end = '') => `+const key${n} = '${KEY}';${end}`, diffOf = (...rows) => ({ status: 200, body: { truncated: false, diff: ['diff --git a/cart.mjs b/cart.mjs', '--- a/cart.mjs', '+++ b/cart.mjs', `@@ -0,0 +1,${rows.length} @@`, ...rows, ''].join('\n') } });
  const given = { pull: { body: `In ${HOME}/shop.`, comments: [] }, talk: { status: 200, body: { ...TALK, comments: [], reviews: [], threads: [] } }, diff: diffOf(line(1), line(1), line(2)) };
  const p = await openPull(t, dist, given), counts = (n) => p.count.getByText(`${n} thing${n === 1 ? '' : 's'} to check`, { exact: true }).waitFor();
  await counts(4); await p.count.click(); await p.at(`${HOME}/shop`);
  await p.press('Dismiss'); await counts(3); await p.strip.getByText('1 of 3. Key in cart.mjs:1:').waitFor(); await p.at(KEY);
  await p.press('Dismiss'); await counts(2); await p.strip.getByText('1 of 2. Key in cart.mjs:2:').waitFor(); await p.at(KEY);
  assert.equal((await p.marked()).length, 2, 'the line alike it is still marked'); await p.shot('marks-dismissed-desktop');
  const gone = await p.get('gone'); assert.equal(gone.length, 2); for (const k of gone) assert.match(k, /^[0-9a-f]{64}$/, 'a hash, never the text');

  // Undo: the newest one dismissed is the one it opens on, and it counts again.
  await p.press('2 dismissed'); await p.strip.getByText('Dismissed, 2 of 2. Key in cart.mjs:1:').waitFor(); await p.shot('marks-undo-desktop');
  await p.press('Undo'); await counts(3); await p.strip.getByText('1 of 3. Key in cart.mjs:1:').waitFor(); await p.at(KEY);
  await p.press('Dismiss'); await counts(2);

  // The page loaded again, with what P9 kept: two lines added above move them, and one of the three keys' lines changed.
  const again = async (diff) => { const kept = await p.get('gone'); await p.page.addInitScript(({ kept, diff }) => { window.gone = kept; window.diff = diff; }, { kept, diff }); await p.show(); };
  await again(given.diff); await counts(2); await p.strip.getByText('2 dismissed').waitFor(); assert.deepEqual(await p.marked(), [], 'the one in the description is not marked');
  await again(diffOf('+// one', '+// two', line(1), line(1), line(2))); await counts(2);
  await again(diffOf(line(1, ' // changed'), line(1))); await counts(2); await p.strip.getByText('1 dismissed').waitFor(); // the line alike it, never dismissed, does not take its place
  await again(diffOf(line(1, ' // changed'), line(2))); await counts(2); await p.count.click(); await p.strip.getByText('1 of 2. Key in cart.mjs:1:').waitFor();

  // A double click, or a key held down, takes one and not the next under the same button.
  const press = p.strip.getByRole('button', { name: 'Dismiss', exact: true });
  await press.dblclick(); await counts(1); await p.press('2 dismissed'); await p.strip.getByRole('button', { name: 'Undo', exact: true }).dblclick(); await counts(2);
  await press.focus(); await p.page.keyboard.down('Enter'); await p.page.keyboard.down('Enter'); await p.page.keyboard.up('Enter'); await counts(1);
  await p.press('2 dismissed'); await p.press('Undo'); await counts(2);

  // Not taken: it counts again, and that is said.
  await p.page.evaluate(() => { window.refuse = { status: 503, body: {} }; }); await p.press('Dismiss'); await p.strip.getByText(`Not dismissed: ${KEY}. P9 did not take it.`).waitFor(); await counts(2);
  await p.page.evaluate(() => { window.refuse = null; });
  await p.press('Dismiss'); await counts(1); await p.press('Dismiss'); await p.strip.getByText('Nothing left to check. It can miss things.').waitFor(); assert.equal(await p.count.count(), 0);
  assert.doesNotMatch(await p.strip.innerText(), /clean|safe/i); await p.shot('marks-all-dismissed-desktop');
  assert.deepEqual([await p.get('others'), p.errors], [[], []]);
});

test('thousands on one long line are counted soon, each line hashed once', { timeout: 90000 }, async (t) => {
  const dist = await openDist(t), row = '+' + JSON.stringify(Array.from({ length: 5000 }, (_, i) => `u${i}@${'shop' + '.dev'}`)), diff = { status: 200, body: { truncated: false, diff: `diff --git a/a.json b/a.json\n--- a/a.json\n+++ b/a.json\n@@ -0,0 +1 @@\n${row}\n` } };
  const p = await openPull(t, dist, { pull: { body: 'Cards.', comments: [] }, talk: { status: 200, body: { ...TALK, comments: [], reviews: [], threads: [] } } });
  await p.page.addInitScript((diff) => { window.diff = diff; window.hashed = 0; const own = crypto.subtle.digest.bind(crypto.subtle); crypto.subtle.digest = (a, b) => { window.hashed += b.byteLength; return own(a, b); }; }, diff);
  await p.show(); await p.count.getByText('5000 things to check', { exact: true }).waitFor({ timeout: 15000 });
  const hashed = await p.get('hashed'); assert.ok(hashed > row.length && hashed < 5e6, `${hashed} bytes hashed for a line of ${row.length}`);
  assert.deepEqual(p.errors, []);
});

test('what was dismissed and cannot be read hides nothing, and a P9 that keeps none offers no Dismiss', { timeout: 90000 }, async (t) => {
  const p = await openPull(t, await openDist(t)), as = async (refuse) => { await p.page.addInitScript((refuse) => { window.refuse = refuse; }, refuse); await p.show(); await p.count.getByText('8 things to check', { exact: true }).waitFor(); };
  await as({ status: 503, body: {} }); await p.strip.getByText('What you dismissed could not be read, so all of it shows.').waitFor();
  await as({ status: 404, body: {} }); await p.count.click(); await p.strip.getByText('1 of 8.').waitFor(); assert.equal(await p.strip.getByRole('button', { name: 'Dismiss' }).count(), 0);
  assert.deepEqual(p.errors, []);
});

test('on a phone the count and the steps fit, small with room to press', { timeout: 90000 }, async (t) => {
  const dist = await openDist(t), p = await openPull(t, dist, { phone: true });
  await p.count.waitFor(); await still(p.page); assert.equal(await p.count.innerText(), '8 to check'); await p.shot('marks-count-phone'); await p.count.click(); await p.at(`${HOME}/shop`); await p.shot('marks-phone');
  assert.deepEqual([...await smallButtons(p.count, 24), ...await smallButtons(p.strip.getByRole('button'), 24)], []); assert.equal(await p.strip.getByRole('button').count(), 3);
  assert.deepEqual(await sticksOut(p.page, '[data-slot="github-reference"]'), []);
  const held = await openPull(t, dist, { phone: true, hold: true }); await held.page.waitForFunction(() => /^\d\+ to check$/.test(document.querySelector('[data-slot="pr-marks-count"]').innerText)); // more may come
  await held.page.evaluate(() => window.release()); await held.page.waitForFunction(() => document.querySelector('[data-slot="pr-marks-count"]').innerText === '8 to check');
  for (let i = 0; i < 6; i++) await p.next.click();
  await p.at(KEY); await p.shot('marks-diff-phone');
  // Deep in the diff the steps are still there to press, under the tabs, and the marked line is clear of them.
  const [reach, low, line] = await p.strip.evaluate((s) => { const r = s.getBoundingClientRect(); return [[...s.querySelectorAll('button')].map((b) => { const c = b.getBoundingClientRect(); return b.contains(document.elementFromPoint((c.left + c.right) / 2, (c.top + c.bottom) / 2)); }), r.bottom, [...CSS.highlights.get('p9-personal-one')][0].getBoundingClientRect().top]; });
  assert.deepEqual(reach, [true, true, true], 'Previous, Next and Dismiss are in view'); assert.ok(low <= line, `the strip ends at ${low}, the marked line starts at ${line}`);
  const [widths, wide] = await p.dialog.locator('[data-file="cart.mjs"] [data-kind="add"]').evaluateAll((es) => [[...new Set(es.map((e) => Math.round(e.getBoundingClientRect().width)))], es[0].closest('.overflow-x-auto').scrollWidth]);
  assert.ok(widths.length === 1 && Math.abs(widths[0] - wide) <= 1, `a line's colour runs as far as the longest line: ${widths} of ${wide}`); assert.deepEqual(p.errors, []);
});

test('Settings → Git keeps his own words on leaving the box, and says when they were not saved', { timeout: 90000 }, async (t) => {
  const { server, browser } = await openDist(t), page = await browser.newPage({ viewport: { width: 1440, height: 900 } }), errors = []; page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(() => {
    window.calls = []; let words = 'Kestrel';
    window.p9 = { version: '0.1.10', setSettings: async s => s, mission: async () => new Promise(() => {}),
      getSettings: async () => ({ zoom: 1, closeOnSend: false, focus: { chat: true, dev: true, mission: true }, pet: {}, name: '', xfer: { fileMiB: 512, files: 20000, sendGiB: 4 }, nextChat: true }),
      chat: async (action, body) => {
        if (action === 'list') return { status: 200, body: { conversations: [], lists: {} } };
        if (action === 'projects') return { status: 200, body: { projects: [] } };
        if (action === 'agents') return { status: 200, body: { agents: [] } };
        if (action === 'profiles') return { status: 200, body: { profiles: [] } };
        if (action === 'gitWriter') return { status: 200, body: { provider: null, model: null, effort: null, style: '' } };
        if (action === 'prWords' && 'words' in body) { window.calls.push(body); if (window.refuse) return { status: 400, body: { error: 'request-refused' } }; words = body.words; return { status: 200, body: { ok: true } }; }
        if (action === 'prWords') return { status: 200, body: { words } };
        if (action === 'events' && body.only) return { status: 200, body: { events: [], cursor: 1 } };
        return new Promise(() => {});
      } };
  });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`); await page.waitForFunction(() => document.querySelector('[data-slot="sidebar-footer"]')); await page.waitForTimeout(500);
  await page.getByRole('button', { name: 'Settings', exact: true }).first().click();
  await page.locator('[data-slot="settings-window"] nav').getByRole('button', { name: 'Git', exact: true }).click();
  const g = page.locator('[data-slot="settings-git"]'), box = g.getByRole('textbox', { name: 'Words to mark in pull requests' });
  await box.waitFor(); assert.equal(await box.inputValue(), 'Kestrel');
  await box.focus(); await box.blur(); await box.fill('Kestrel\nMaple Street'); await box.blur(); await page.waitForFunction(() => window.calls.length);
  assert.deepEqual(await page.evaluate(() => window.calls), [{ words: 'Kestrel\nMaple Street' }], 'only a change is saved');
  await box.scrollIntoViewIfNeeded(); await still(page); if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT settings-words ' + (await page.screenshot()).toString('base64'));
  await page.evaluate(() => { window.refuse = true; }); await box.fill('Other'); await box.blur();
  await g.getByText('Not saved: P9 did not take it. Try again in a moment.').waitFor(); assert.equal(await box.inputValue(), 'Other', 'his words stay in the box');
  await page.evaluate(() => { window.refuse = false; window.calls = []; }); await box.focus(); await box.blur(); await page.waitForFunction(() => window.calls.length); await g.getByText('Not saved').waitFor({ state: 'detached' });
  await box.fill('Typed last'); await page.keyboard.press('Escape'); await g.waitFor({ state: 'detached' });
  assert.deepEqual((await page.evaluate(() => window.calls)).map((c) => c.words), ['Other', 'Typed last'], 'tried again on leaving it again, and saved when Settings closes');
  assert.deepEqual(errors, []);
});
