import test from 'node:test';
import assert from 'node:assert/strict';
import { quoted, sentParts } from '../apps/web/src/helpers.mjs';
import { quoteContext } from '../apps/web/src/next/live-store.mjs';
import { A, HISTORY, LIST, ev, openDist } from './next-live-shared.mjs';

const Q1 = { text: 'files and then delete it.', before: 'You can compare anything in the backup folder against the real ', after: " I haven't touched anything yet, because the last step overwrites the local copy.", comment: 'Do that now, please.\n\nKeep the backup for a week.' };
const Q2 = { text: 'The terminal commands', before: 'There may be no button for this, so I won\'t guess at one.\n\n', after: ' above are the "reliable" route.', comment: 'Run them for me.' };
// What is read back: the context comes back on one line, as it was sent.
const line = s => s.replace(/\s+/g, ' ');
const part = ({ text, before = '', after = '' }) => ({ text, before: line(before), after: line(after) });
// The form sent before the context was put on one line: in quote marks, with the reply's own line breaks.
const old = (quotes, text) => [...quotes.map(q => q.text.replace(/^/gm, '> ') + (q.before || q.after ? `\n\nContext: "${q.before ?? ''}[quoted part]${q.after ?? ''}"` : '') + (q.comment ? '\n\n' + q.comment : '')), text].filter(Boolean).join('\n\n');
const raw = ({ text, before = '', after = '' }) => ({ text, before, after });
const TWO_WAYS = [
  ['Use a 6" pipe', 'pipe', 'Say "yes"'], ['One. Two.\n\nThree', 'Three', 'Say "yes"'],
  ['Intro.\n\nIt said "One. Two. Three."\n\nNext para here. End.', '. Three', 'why?'],
  ['The first page says "Backup failed. The disk is full. Free some space."\n\nThe second page says "Backup paused. Try again later." Both are wrong.', 'Free some space.', 'why?'],
  ['The error says "Backup failed. The disk is full. Free some space."\n\ngit commit -m "Fix the backup\nFree space first"\n\nThen run it again.', 'Free some space.', 'why?'],
  ['Stop it. Then restart it.', 'Then restart it.', 'Change it to "Save"'], ['Use a 6" pipe', 'pipe', 'Make it 5"'],
];
const REPLIES = [
  ['Press the button marked "Restart now"\n\nThen wait a minute. Done.', 'Restart now'],
  ['It said "Update failed."\n\nThen it stopped. Done.', 'Update failed'],
  ['It said "Update failed."\n\nThen it stopped. Done.', 'Update failed.'],
  ['First line.\n\nThe pick. Then more.', 'First line.'],
];
const pickOf = (reply, pick, comment) => ({ text: pick, ...quoteContext(reply, reply.indexOf(pick), pick.length), comment });

test('a sent message is cut back into its quotes and the words between them; anything not exactly in the format stays text', () => {
  const cut = (quotes, text) => sentParts(quoted(quotes, text));
  assert.deepEqual(cut([Q1, Q2], 'Works.'), [part(Q1), Q1.comment, part(Q2), Q2.comment + '\n\nWorks.']);
  assert.deepEqual(cut([Q1], ''), [part(Q1), Q1.comment]);
  assert.deepEqual(cut([{ ...Q1, comment: '' }, { ...Q2, comment: '' }], ''), [part(Q1), part(Q2)], 'no comments');
  assert.deepEqual(cut([{ text: 'one\n\n  two', comment: 'why?' }], 'go'), [part({ text: 'one\n\n  two' }), 'why?\n\ngo'], 'no context, several lines');
  assert.deepEqual(cut([{ text: 'a', after: ' b' }], ''), [part({ text: 'a', after: ' b' })], 'context on one side');
  assert.deepEqual(cut([{ text: 'a', before: 'He said "yes."\n\n', after: ' "b"' }], 'c'), [part({ text: 'a', before: 'He said "yes."\n\n', after: ' "b"' }), 'c'], 'quote marks in the context');
  // Picks out of real replies, with the context the app takes around them. The context is one line, so a quote mark
  // that ends the reply's paragraph or the comment's cannot be taken for its end: each of these reads one way only.
  for (const [reply, pick] of REPLIES) for (const comment of ['why?', 'Say "yes"', 'Say "yes"\n\nand "no"', '']) {
    const q = pickOf(reply, pick, comment);
    assert.deepEqual(cut([q, Q2], ''), [part(q), ...(comment ? [comment] : []), part(Q2), Q2.comment], reply + ' / ' + pick + ' / ' + comment);
  }
  for (const [reply, pick, comment] of TWO_WAYS) {
    const q = pickOf(reply, pick, comment);
    assert.deepEqual(cut([q], 'go'), [part(q), comment + '\n\ngo'], reply + ' / ' + comment);
    assert.doesNotMatch(quoted([q], '').split('\n\n')[1], /\n/, 'the context is one line');
  }
  for (const near of [
    'Read the deploy log', '', 'a > b', '>no space', 'Look:\n\n> the pick\n\nwhy?', // not a quote first
    '> the pick\nand the next line', // the quote runs into other words
    '> the pick\n\nContext: "before [quoted part] after\n\nwhy?', // the context never ends
    '> the pick\n\nContext: "before [quoted] after"\n\nwhy?', // no [quoted part]
    '> the pick\n\nContext: "before [quoted part] after" and more',
    `> the pick\n\nContext: "${'x'.repeat(301)}[quoted part]"`, // longer than P9 writes
    '> the pick\n\nIn context: before [quoted part] after\nand more',
    `> the pick\n\nIn context: ${'x'.repeat(301)}[quoted part]`, `> the pick\n\nIn context: [quoted part]${'x'.repeat(301)}`,
  ]) assert.deepEqual(sentParts(near), [near]);
  // A comment that only begins like a context line is a comment, and any break in the context is sent as a space.
  assert.deepEqual(cut([{ text: 'a', comment: 'In context: what does this mean?' }], ''), [part({ text: 'a' }), 'In context: what does this mean?']);
  assert.deepEqual(cut([{ text: 'a', before: 'x\u2028y\rz  ' }], 'go'), [part({ text: 'a', before: 'x y z ' }), 'go']);
  // After a good quote, a broken one is left as it was typed.
  assert.deepEqual(sentParts('> a\n\nwhy?\n\n> b\nrun on\n\n> c\n\nend'), [part({ text: 'a' }), 'why?\n\n> b\nrun on', part({ text: 'c' }), 'end']);
});

test('a message sent in the earlier form, its context in quote marks with line breaks, is still cut the same way', () => {
  const cut = (quotes, text) => sentParts(old(quotes, text));
  assert.deepEqual(cut([Q1, Q2], 'Works.'), [raw(Q1), Q1.comment, raw(Q2), Q2.comment + '\n\nWorks.']);
  assert.deepEqual(cut([{ text: 'a', before: 'He said "yes."\n\n', after: ' "b"' }], 'c'), [raw({ text: 'a', before: 'He said "yes."\n\n', after: ' "b"' }), 'c'], 'quote marks in the context');
  for (const [reply, pick] of REPLIES) for (const comment of ['why?', 'Say "yes"', 'Say "yes"\n\nand "no"', '']) {
    const q = pickOf(reply, pick, comment);
    assert.deepEqual(cut([q, Q2], ''), [raw(q), ...(comment ? [comment] : []), raw(Q2), Q2.comment], reply + ' / ' + pick + ' / ' + comment);
  }
  // In that form some text reads two ways. It is not cut: neither the comment nor the reply's next words land on the wrong side.
  for (const [reply, pick, comment] of TWO_WAYS.slice(0, 6)) { const sent = old([pickOf(reply, pick, comment)], ''); assert.deepEqual(sentParts(sent), [sent], reply); }
  for (const [reply, pick] of [['Use a 6" pipe', 'pipe'], ['One. Two.\n\nThree', 'Three']]) assert.equal(sentParts(old([pickOf(reply, pick, 'why "this" one?')], ''))[1], 'why "this" one?', reply);
});

test('/next draws each quote of a sent message in its own box, the pick marked and the comment under it, on desktop and phone', { timeout: 60000 }, async (t) => {
  const { server, browser } = await openDist(t);
  const near = '> the pick\n\nContext: "before [quoted] after"\n\nwhy?', path = quoted([{ text: 'and read it.', before: 'Open apps/web/src/components/ui/some-long-component-name.tsx ' }], ''), sent = quoted([Q1, Q2], 'Works.'), [mark, inch] = TWO_WAYS.slice(5).map(c => quoted([pickOf(...c)], ''));
  const history = [ev(1, A, 'user', { text: path }), ...HISTORY.slice(1, 3), ev(4, A, 'turn-end', { stopReason: 'end_turn' }), ev(5, A, 'user', { text: near }), ev(6, A, 'turn-end', { stopReason: 'end_turn' }), ev(7, A, 'user', { text: mark }), ev(8, A, 'turn-end', { stopReason: 'end_turn' }), ev(9, A, 'user', { text: inch }), ev(10, A, 'turn-end', { stopReason: 'end_turn' }), ev(11, A, 'user', { text: sent }), ev(12, A, 'held', { id: 'h1', text: sent, when: 'queue' })];
  for (const [name, phone, dark] of [['desktop', false, true], ['desktop', false, false], ['phone', true, true], ['phone', true, false]]) {
    const ctx = await browser.newContext(phone ? { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true } : { viewport: { width: 1440, height: 900 } });
    const page = await ctx.newPage();
    const errors = []; page.on('pageerror', e => errors.push(e.message));
    await page.addInitScript(({ list, history }) => {
      window.p9 = { chat: async (action, body) => {
        if (action === 'list') return { status: 200, body: { conversations: list, lists: {} } };
        if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: 'P9', folder: '/w' }] } };
        if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: 12 } };
        if (action === 'events' && body.only) return { status: 200, body: { events: history.filter(e => body.only.includes(e.conversation)), cursor: 12 } };
        return new Promise(() => {});
      } };
    }, { list: [{ ...LIST[0], state: 'turn' }, ...LIST.slice(1)], history });
    await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
    const msg = page.locator('[data-cur="11"]'), boxes = msg.locator('[data-slot="sent-quote"]');
    await boxes.nth(1).waitFor({ timeout: 15000 });
    assert.equal(await boxes.count(), 2);
    assert.deepEqual(await boxes.locator('mark').allTextContents(), [Q1.text, Q2.text]);
    assert.deepEqual(await boxes.allTextContents(), ["…in the backup folder against the real files and then delete it. I haven't touched anything yet,…", '…for this, so I won\'t guess at one. The terminal commands above are the "reliable" route.']);
    const said = await msg.innerText();
    assert.doesNotMatch(said, />|ontext:|\[quoted part\]/, 'none of the marks');
    assert.ok(said.indexOf('Keep the backup') > said.indexOf('delete it') && said.indexOf('Keep the backup') < said.indexOf('The terminal'), 'each comment is under its own quote');
    assert.match(await page.locator('[data-cur="1"]').innerText(), /^….*component-name\.tsx and read it\.$/, 'a path longer than the cut keeps its end');
    assert.equal(await page.locator('[data-cur="5"]').innerText(), near, 'a near miss reads as it was sent');
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false, 'nothing sticks out sideways');
    if (!dark) await page.evaluate(() => document.documentElement.classList.remove('dark'));
    await msg.scrollIntoViewIfNeeded();
    if (!process.env.GITHUB_ACTIONS) console.log(`P9_SHOT sent-quotes-${name}-${dark ? 'dark' : 'light'} ` + (await page.screenshot({ animations: 'disabled' })).toString('base64'));
    // A comment that ends in a quote mark, and an inch mark on both sides: the quote in its box, the comment under it.
    await page.locator('[data-cur="7"]').scrollIntoViewIfNeeded();
    if (!process.env.GITHUB_ACTIONS) console.log(`P9_SHOT sent-quotes-marks-${name}-${dark ? 'dark' : 'light'} ` + (await page.screenshot({ animations: 'disabled' })).toString('base64'));
    for (const [cur, [, pick, comment]] of [[7, TWO_WAYS[5]], [9, TWO_WAYS[6]]]) {
      const one = page.locator(`[data-cur="${cur}"]`);
      assert.deepEqual(await one.locator('[data-slot="sent-quote"] mark').allTextContents(), [pick]);
      const words = await one.innerText();
      assert.doesNotMatch(words, />|ontext:|\[quoted part\]/, 'none of the marks');
      assert.ok(words.trimEnd().endsWith(comment) && !(await one.locator('[data-slot="sent-quote"]').innerText()).includes(comment), 'the comment is under the box, not in it');
    }
    // A waiting message is drawn the same way, and its pencil still opens the words as they will be sent.
    assert.equal(await page.locator('[data-slot="sent-quote"]').count(), 7);
    await page.getByRole('button', { name: 'Edit it where it waits' }).click();
    assert.equal(await page.getByRole('textbox', { name: /^Edit this queued message/ }).inputValue(), sent);
    assert.deepEqual(errors, []);
    await ctx.close();
  }
});
