// The third part of next-live.test.mjs: next-live-2.test.mjs alone ran past CI's per-file time limit.
// Same fixtures and bridge, from next-live-shared.mjs.

import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createLiveStore, ago } from '../apps/web/src/next/live-store.mjs';
import { createSeededFakeStore } from '../apps/web/src/next/demo-store.mjs';
import { canonKey } from '../packages/protocol/index.mjs';
import { modes } from '../apps/web/src/helpers.mjs';
import { A, B, C, HISTORY, LIST, LONG, T0, CLICK_CODE, NOT_LOADED, bridge, chunk, ev, fadesWhole, jump, openDist, opened, root, sends, until, updateAskInit, updateNames, waitFor } from './next-live-shared.mjs';
// An idle chat whose PR checks are running: the 30 s re-read of the PR changes nothing on screen while GitHub answers
// the same thing. The row stays, the cards under it do not move, and the thread is not touched and keeps its place.
test('/next: an idle chat stays still while its running PR checks are read again', { timeout: 90000 }, async (t) => {
  const { server, browser } = await openDist(t);
  const LONG = [{ ...LIST[0], used: T0 + 200000 }];
  const LONG_HISTORY = Array.from({ length: 30 }, (_, i) => [ev(3 * i + 1, A, 'user', { text: 'Question ' + i }),
    ev(3 * i + 2, A, 'update', { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: `Answer ${i}: ` + 'some words to read '.repeat(30) }, messageId: 'm' + i }),
    ev(3 * i + 3, A, 'turn-end', { stopReason: 'end_turn' })]).flat();
  // Desktop, then the phone (the card is not on the phone's chat screen; its thread must stay still all the same).
  for (const [name, viewport] of [['desk', { width: 1440, height: 900 }], ['phone', { width: 390, height: 844 }]]) {
    const page = await browser.newPage({ viewport });
    const errors = []; page.on('pageerror', e => errors.push(e.message));
    await page.clock.install();
    await page.addInitScript(({ LIST, HISTORY }) => {
      const ST = { root: '/w', branch: 'feat/x', isDefault: false, defaultBranch: 'main', head: 'abc1234', remote: 'origin', upstream: 'origin/feat/x', upRemote: 'origin', upBranch: 'feat/x', ahead: 0, behind: 0, stamp: 's1', files: [] };
      const pr = { number: 7, url: 'https://github.com/o/r/pull/7', title: 'Add the thing', isDraft: false, checksWord: '3 running', detail: { state: 'OPEN', isDraft: false, mergeable: 'MERGEABLE', checks: 'PENDING', methods: ['squash'], base: 'main', headOid: 'abc1234' } };
      // Each PR read waits for the test to answer it, as GitHub takes its time.
      window.prReads = 0; window.prAnswers = [];
      window.p9 = { chat: async (action, body) => {
        if (action === 'list') return { status: 200, body: { conversations: LIST, lists: {} } };
        if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: 'P9 · Event Horizon', folder: '/w' }] } };
        if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: 90 } };
        if (action === 'events' && body.only) return { status: 200, body: { events: HISTORY.filter(e => body.only.includes(e.conversation)), cursor: 90 } };
        if (action === 'events') return new Promise(r => setTimeout(() => r({ status: 200, body: { events: [], cursor: 90 } }), body.wait));
        if (action === 'gitStatus') return { status: 200, body: ST };
        if (action === 'gitPr') { window.prReads++; return new Promise(r => window.prAnswers.push(() => r({ status: 200, body: { root: '/w', remote: 'origin', branch: 'feat/x', local: 'feat/x', head: 'abc1234', gh: 'ok', pr } }))); }
        if (action === 'macros') return { status: 200, body: { macros: [] } };
        if (action === 'macroRuns') return { status: 200, body: { runs: [] } };
        if (action === 'chatFolder') return { status: 200, body: { folder: '/w', branch: 'feat/x', cursor: 90 } };
        return new Promise(() => {});
      } };
    }, { LIST: LONG, HISTORY: LONG_HISTORY });
    await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
    const answer = () => page.evaluate(() => window.prAnswers.splice(0).forEach(f => f()));
    await page.waitForFunction(() => window.prReads === 1);
    await answer();
    const row = page.locator('[data-slot="git-pr"]');
    if (name === 'desk') await row.filter({ hasText: '3 running' }).waitFor();
    await page.getByText('Answer 29:').waitFor();
    // A message's Copy loads after the thread is drawn and is shown on a timer: let every one in before the thread is watched.
    for (const rows = page.locator('[data-slot="msg-controls"]'); await rows.count() !== await rows.getByRole('button', { name: 'Copy this message' }).count();) await page.clock.runFor(500);
    // A jump to the thread's last reply scrolls the thread only: nothing in a message sticks out of the stage, so the screen stays put.
    assert.deepEqual(await page.locator('[data-reply]').last().evaluate(e => { e.scrollIntoView({ block: 'center' }); const moved = []; for (let p = e.closest('[data-slot="thread-scroll"]').parentElement; p; p = p.parentElement) if (p.scrollTop || p.scrollHeight > p.clientHeight) moved.push(p.tagName + '.' + p.className); return moved; }), [], name + ': a jump to the last reply moves the thread only');
    await page.locator('[data-slot="thread-scroll"]').evaluate(e => { e.scrollTop = Math.round((e.scrollHeight - e.clientHeight) / 2); });
    const watch = () => page.evaluate(() => {
      const thread = document.querySelector('[data-slot="thread-scroll"]'), card = document.querySelector('[data-slot="git-actions"]');
      window.seen = { thread: 0, row: 0, top: thread.scrollTop };
      new MutationObserver(l => { window.seen.thread += l.length; }).observe(thread, { subtree: true, childList: true, attributes: true, characterData: true });
      if (card) new MutationObserver(l => { window.seen.row += l.filter(m => [...m.removedNodes].some(n => n.dataset?.slot === 'git-pr')).length; }).observe(card, { childList: true });
    });
    await watch();
    // The re-read's timer fires: one read goes out, and while GitHub has not answered the row should still be there.
    await page.clock.runFor(30001);
    await page.waitForFunction(() => window.prReads === 2);
    await page.waitForTimeout(100);
    if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT chat-jump-' + name + '-during-reread ' + (await page.screenshot({ type: 'png' })).toString('base64'));
    const during = await row.count();
    await answer();
    await page.waitForTimeout(100);
    const seen = await page.evaluate(() => ({ ...window.seen, now: document.querySelector('[data-slot="thread-scroll"]').scrollTop }));
    // The row is on the desktop's card only; the phone's chat screen has no card.
    assert.deepEqual({ ...seen, during }, { thread: 0, row: 0, top: seen.top, now: seen.top, during: name === 'desk' ? 1 : 0 }, name + ': the row stayed while its checks were read again, nothing in the thread changed, and the reader is where they were');
    assert.deepEqual(errors, []);
    await page.close();
  }
});

// The Workspace card's PR row on a live chat: Ready on a draft, Fix puts the failing checks in the chat's box, Merge
// asks first and sends the confirmation, View PR opens the link GitHub gave again, Open PR's dialog starts from the
// commit and refuses no title; the sidebar row carries #N.
test('/next: the PR row readies, fixes into the box, merges after its ask, views and opens a PR', { timeout: 60000 }, async (t) => {
  const { server, browser } = await openDist(t);
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(({ LIST, HISTORY }) => {
    const ST = { root: '/w', branch: 'feat/x', isDefault: false, defaultBranch: 'main', head: 'abc1234', remote: 'origin', upstream: 'origin/feat/x', upRemote: 'origin', upBranch: 'feat/x',
      ahead: 0, behind: 0, stamp: 's1', files: [] };
    const D = { state: 'OPEN', isDraft: true, mergeable: 'MERGEABLE', checks: 'SUCCESS', methods: ['squash'], base: 'main', headOid: 'abc1234' };
    // The branch's PR as GitHub has it; the test changes it between steps.
    window.setPr = (detail) => { window.pr = detail && { number: 7, url: 'https://github.com/o/r/pull/7', title: 'Add the thing', isDraft: detail.isDraft, checksWord: detail.checks === 'FAILURE' ? '1 failing' : '2 passed', detail: { ...D, ...detail } }; };
    window.setPr({});
    window.sent = []; window.opened = [];
    let n = 0;
    const ANSWERS = [
      () => ({ status: 200, body: { number: 7, repo: 'o/r' } }),
      () => ({ status: 409, body: { error: 'confirm-merge', number: 7, title: 'Add the thing', base: 'main', repo: 'o/r', prHead: 'abc1234', method: 'squash', token: 'm1' } }),
      () => ({ status: 200, body: { merged: true, number: 7, repo: 'o/r' } }),
      () => ({ status: 409, body: { error: 'confirm-pr', source: 'o/r', branch: 'feat/x', base: 'o/r', baseBranch: 'main', subject: 'From the commit', text: 'Its body', token: 'p1' } }),
      () => ({ status: 200, body: { source: 'o/r', branch: 'feat/x', pr: { number: 8, repo: 'o/r', isDraft: true } } }),
      () => ({ status: 409, body: { error: 'confirm-pr', source: 'o/r', branch: 'feat/x', base: 'o/r', baseBranch: 'main', subject: 'S'.repeat(300), text: 'Its body', token: 'p2' } }),
      () => ({ status: 502, body: { error: 'gh-down' } }),
      () => ({ status: 409, body: { error: 'confirm-pr', source: 'o/r', branch: 'feat/x', base: 'o/r', baseBranch: 'main', subject: 'From the commit', text: 'Its body', token: 'p3' } }),
      () => ({ status: 409, body: { error: 'confirm-pr', source: 'o/r', branch: 'feat/y', base: 'o/r', baseBranch: 'main', subject: 'Other branch', text: 'Its body', token: 'p4' } }),
    ];
    window.p9 = { openLink: async (u) => { window.opened.push(u); return { opened: true }; }, chat: async (action, body) => {
      if (action === 'list') return { status: 200, body: { conversations: LIST, lists: {} } };
      if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: 'P9 · Event Horizon', folder: '/w' }] } };
      if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: 8 } };
      if (action === 'events' && body.only) return { status: 200, body: { events: HISTORY.filter(e => body.only.includes(e.conversation)), cursor: 8 } };
      if (action === 'gitStatus') return { status: 200, body: ST };
      if (action === 'gitPr') return { status: 200, body: { root: '/w', remote: 'origin', branch: 'feat/x', local: 'feat/x', head: 'abc1234', gh: 'ok', pr: window.pr } };
      if (action === 'macros') return { status: 200, body: { macros: [] } };
      if (action === 'macroRuns') return { status: 200, body: { runs: [] } };
      if (action === 'chatFolder') return { status: 200, body: { folder: '/w', branch: 'feat/x', cursor: 8 } };
      if (action === 'gitAct') { window.sent.push(body.act); return ANSWERS[n++](); }
      return new Promise(() => {});
    } };
  }, { LIST, HISTORY });
  await page.addInitScript(updateAskInit);
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  const row = page.locator('[data-slot="git-pr"]'), prGo = row.locator('[data-slot="git-pr-go"]'), said = page.locator('[data-slot="toast-title"]');
  const sent = () => page.evaluate(() => window.sent);
  const menu = async () => { await page.locator('[data-slot="git-menu"]').click(); await page.locator('[data-git-item="view-pr"]').waitFor(); };
  await prGo.filter({ hasText: 'Ready' }).waitFor({ timeout: 15000 });
  assert.equal(await row.locator('b').textContent(), '#7');
  assert.equal(await row.locator('b').getAttribute('title'), '#7 Add the thing');
  assert.equal(await page.locator('[data-slot="thread-pr"]').textContent(), '#7', 'the sidebar row carries the PR number');
  // Ready: the PR is no longer a draft, and its checks now fail.
  await page.evaluate(() => window.setPr({ isDraft: false, checks: 'FAILURE', failing: [{ name: 'lint', url: 'https://ci.example/1' }] }));
  await prGo.click();
  await said.filter({ hasText: 'Pull request #7 is ready for review.' }).waitFor();
  assert.deepEqual((await sent())[0], { action: 'ready', root: '/w', branch: 'feat/x', number: 7, prHead: 'abc1234' });
  // Fix: the task goes into the chat's box, nothing is sent.
  const fix = prGo.filter({ hasText: 'Fix' });
  await fix.evaluate(button => {
    // The Ready toast is still up. Check where focus goes in the frame after Fix.
    window.fixFocus = new Promise(resolve => {
      window.addEventListener('click', function onFix(event) {
        if (!button.contains(event.target)) return;
        window.removeEventListener('click', onFix);
        requestAnimationFrame(() => resolve(document.activeElement?.getAttribute('aria-label')));
      });
    });
  });
  await fix.click();
  assert.equal(await page.evaluate(() => window.fixFocus), 'Message composer');
  const box = page.locator('[data-slot="chat-dock"] textarea[aria-label="Message composer"]');
  await page.waitForFunction(() => /failing checks/.test(document.querySelector('[data-slot="chat-dock"] textarea[aria-label="Message composer"]')?.value));
  assert.equal(await box.inputValue(), 'Pull request #7 (Add the thing) has failing checks:\n- lint https://ci.example/1\nFind why each fails, fix it, and push.');
  assert.equal((await sent()).length, 1, 'Fix sends nothing');
  // The checks pass now: opening the menu reads the PR again; View PR opens the link GitHub gave.
  await page.evaluate(() => window.setPr({ isDraft: false }));
  await menu();
  await page.locator('[data-git-item="view-pr"]', { hasText: 'View PR #7' }).click();
  await page.waitForFunction(() => window.opened.length === 1);
  assert.deepEqual(await page.evaluate(() => window.opened), ['https://github.com/o/r/pull/7']);
  // Merge asks first, naming the method, PR, base, repository and commit, then sends the confirmation.
  await prGo.filter({ hasText: 'Squash and merge' }).click();
  const ask = page.locator('[data-slot="git-merge-ask"]');
  await ask.getByText('Squash and merge #7?').waitFor();
  assert.match(await ask.textContent(), /Add the thing goes into main on o\/r, at commit abc1234/);
  await page.evaluate(() => window.setPr(null));
  await ask.getByRole('button', { name: 'Squash and merge' }).click();
  await said.filter({ hasText: 'Merged pull request #7 on o/r.' }).waitFor();
  assert.deepEqual((await sent()).slice(1).map(a => [a.action, a.number, a.prHead, a.confirm]), [['merge', 7, 'abc1234', undefined], ['merge', 7, 'abc1234', 'm1']]);
  await row.waitFor({ state: 'detached' });
  // Open PR: the dialog starts from the commit, refuses no title, and sends what was typed with the confirmation.
  await menu();
  await page.locator('[data-git-item="open-pr"]:not([data-disabled])').click();
  const dlg = page.locator('[data-slot="git-open-pr"]');
  await dlg.getByText('feat/x').first().waitFor();
  assert.equal(await dlg.locator('input[name="title"]').inputValue(), 'From the commit');
  assert.equal(await dlg.locator('textarea[name="body"]').inputValue(), 'Its body');
  await dlg.locator('input[name="title"]').fill('');
  await dlg.locator('[data-slot="git-open-pr-ok"]').click();
  await dlg.getByRole('alert').filter({ hasText: 'Write a title.' }).waitFor();
  await dlg.locator('input[name="title"]').fill('The new PR');
  await dlg.locator('[data-slot="git-open-pr-ok"]').click();
  await said.filter({ hasText: 'Opened pull request #8 on o/r as a draft. View PR opens it.' }).waitFor();
  assert.deepEqual(await updateNames(page), [], 'an opened pull request holds up no update');
  assert.deepEqual((await sent()).slice(3), [{ action: 'open-pr', root: '/w', branch: 'feat/x', head: 'abc1234' },
    { action: 'open-pr', root: '/w', branch: 'feat/x', head: 'abc1234', confirm: 'p1', title: 'The new PR', body: 'Its body', draft: true }]);
  // A commit subject past GitHub's 256 is said in the dialog (the field's limit holds only typing), not sent.
  const openPr = async () => { await menu(); await page.locator('[data-git-item="open-pr"]:not([data-disabled])').click(); await dlg.waitFor(); };
  await openPr();
  assert.equal((await dlg.locator('input[name="title"]').inputValue()).length, 300);
  await dlg.locator('[data-slot="git-open-pr-ok"]').click();
  await dlg.getByRole('alert').filter({ hasText: 'The title is 300 characters; shorten it to 256.' }).waitFor();
  assert.equal((await sent()).length, 6, 'a long title is not sent');
  // A failed open keeps what was typed, for its own branch only.
  await dlg.locator('input[name="title"]').fill('Kept title');
  await dlg.getByRole('checkbox').click();
  await dlg.locator('[data-slot="git-open-pr-ok"]').click();
  await said.filter({ hasText: 'Git action failed (gh-down).' }).waitFor();
  assert.deepEqual(await updateNames(page), ['the pull request you are writing'], 'a refused one is kept with its dialog closed, so an update names it');
  await openPr();
  assert.equal(await dlg.locator('input[name="title"]').inputValue(), 'Kept title', 'the same branch reopens with what was typed');
  assert.equal(await dlg.getByRole('checkbox').getAttribute('aria-checked'), 'false', 'and with the draft box as it was left');
  await page.keyboard.press('Escape');
  await dlg.waitFor({ state: 'detached' });
  await openPr();
  assert.equal(await dlg.locator('input[name="title"]').inputValue(), 'Other branch', 'another branch starts from its own commit');
  await page.keyboard.press('Escape');
  await dlg.waitFor({ state: 'detached' });
  assert.deepEqual(errors, []);
});

// Write it in /next's commit and Open PR dialogs: the ticked files go to the writer, its text fills an empty message (and
// never one typed while it wrote), the button is off while the message has text, no ticked file says so and sends
// nothing, a refusal says the old toast's words in the dialog, and the PR's title and body fill only if untouched.
test('/next: Write it drafts the commit message and the PR text, and never replaces what was typed', { timeout: 60000 }, async (t) => {
  const { server, browser } = await openDist(t);
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(({ LIST, HISTORY }) => {
    const ST = { root: '/w', branch: 'feat/x', isDefault: false, defaultBranch: 'main', head: 'abc1234', remote: 'origin', upstream: 'origin/feat/x', upRemote: 'origin', upBranch: 'feat/x',
      ahead: 1, behind: 0, stamp: 's1', files: [{ path: 'a.txt', xy: ' M' }, { path: 'b.txt', xy: '??' }] };
    window.sent = [];
    // Each Write it waits for the test's answer (window.release), so the test can type while it writes.
    window.p9 = { chat: async (action, body) => {
      if (action === 'list') return { status: 200, body: { conversations: LIST, lists: {} } };
      if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: 'P9 · Event Horizon', folder: '/w' }] } };
      if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: 8 } };
      if (action === 'events' && body.only) return { status: 200, body: { events: HISTORY.filter(e => body.only.includes(e.conversation)), cursor: 8 } };
      if (action === 'gitStatus') return { status: 200, body: ST };
      if (action === 'gitPr') return { status: 200, body: { root: '/w', remote: 'origin', branch: 'feat/x', local: 'feat/x', head: 'abc1234', gh: 'ok', pr: null } };
      if (action === 'macros') return { status: 200, body: { macros: [] } };
      if (action === 'macroRuns') return { status: 200, body: { runs: [] } };
      if (action === 'chatFolder') return { status: 200, body: { folder: '/w', branch: 'feat/x', cursor: 8 } };
      if (action === 'gitAct') {
        window.sent.push(body.act);
        if (body.act.action === 'open-pr') return { status: 409, body: { error: 'confirm-pr', source: 'o/r', branch: 'feat/x', base: 'o/r', baseBranch: 'main', subject: 'From the commit', text: 'Its body', token: 'p1' } };
        return new Promise(r => { window.release = r; });
      }
      return new Promise(() => {});
    } };
  }, { LIST, HISTORY });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  const sent = () => page.evaluate(() => window.sent);
  // Waits for the Write it the page sent, then answers it; each answer is used once.
  const release = async (answer) => { await page.waitForFunction(() => window.release); await page.evaluate(a => { const r = window.release; window.release = null; r(a); }, answer); };
  const go = page.locator('[data-slot="git-go"]');
  await go.filter({ hasText: 'Commit' }).waitFor({ timeout: 15000 });
  await go.click();
  const dlg = page.locator('[data-slot="git-commit"]'), msg = dlg.locator('textarea'), write = dlg.locator('[data-slot="git-write"]');
  await write.waitFor();
  await dlg.locator('label', { hasText: 'b.txt' }).getByRole('checkbox').click();
  await write.click();
  await write.filter({ hasText: 'Writing…' }).waitFor();
  assert.ok(await write.isDisabled(), 'off while it writes');
  assert.deepEqual((await sent())[0], { action: 'write', kind: 'commit', files: ['a.txt'] }, 'only the ticked files');
  await release({ status: 200, body: { message: 'Drafted message' } });
  await page.waitForFunction(() => document.querySelector('[data-slot="git-commit"] textarea')?.value === 'Drafted message');
  await write.filter({ hasText: 'Write it' }).waitFor();
  assert.ok(await write.isDisabled(), 'off while the message has text');
  // Typed while it wrote: the answer fills nothing.
  await msg.fill('');
  await write.click();
  await msg.fill('Mine');
  await release({ status: 200, body: { message: 'Second draft' } });
  await write.filter({ hasText: 'Write it' }).waitFor();
  assert.equal(await msg.inputValue(), 'Mine', 'what was typed meanwhile wins');
  // A refusal says why in the dialog.
  await msg.fill('');
  await write.click();
  // The daemon refuses with 409 (a 503 is no answer, which the call asks once more).
  await release({ status: 409, body: { error: 'agent-lock-on' } });
  await dlg.getByRole('alert').filter({ hasText: 'The agent lock is on, so no agent starts. Write it yourself, or turn the lock off.' }).waitFor();
  assert.equal(await msg.inputValue(), '');
  // No ticked file: said, nothing sent.
  await dlg.locator('label', { hasText: 'a.txt' }).getByRole('checkbox').click();
  await write.click();
  await dlg.getByRole('alert').filter({ hasText: 'Pick at least one file.' }).waitFor();
  assert.equal((await sent()).length, 3, 'nothing sent with no file ticked');
  await dlg.getByRole('button', { name: 'Cancel' }).click();
  // Open PR: Write it sends the base and fills the untouched title and body.
  await page.locator('[data-slot="git-menu"]').click();
  await page.locator('[data-git-item="open-pr"]:not([data-disabled])').click();
  const pr = page.locator('[data-slot="git-open-pr"]'), pw = pr.locator('[data-slot="git-write"]');
  await pw.waitFor();
  await pw.click();
  assert.deepEqual((await sent()).at(-1), { action: 'write', kind: 'pr', base: 'o/r', baseBranch: 'main' });
  await release({ status: 200, body: { title: 'Drafted title', body: 'Drafted body' } });
  await page.waitForFunction(() => document.querySelector('[data-slot="git-open-pr"] input[name="title"]')?.value === 'Drafted title');
  assert.equal(await pr.locator('textarea[name="body"]').inputValue(), 'Drafted body');
  // The title changed while it wrote: neither field is filled.
  await pw.click();
  await pr.locator('input[name="title"]').fill('My title');
  await release({ status: 200, body: { title: 'Other', body: 'Other body' } });
  await pw.filter({ hasText: 'Write it' }).waitFor();
  assert.equal(await pr.locator('input[name="title"]').inputValue(), 'My title');
  assert.equal(await pr.locator('textarea[name="body"]').inputValue(), 'Drafted body', 'what was typed meanwhile wins');
  assert.deepEqual(errors, []);
});

test('live store: the macro form saves, edits and deletes in the open chat\'s project, the card takes each answer at once, a refusal and no answer are said', async (t) => {
  const M1 = '44444444-4444-4444-8444-444444444444', M2 = '55555555-5555-4555-8555-555555555555';
  let list = [{ id: M1, rev: 'r1', name: 'Run tests', kind: 'command', command: 'pnpm t' }], next = [];
  const b = bridge({ act: (a, body) => a === 'macros' ? body.id === 'p1' && { status: 200, body: { macros: list } }
    : a === 'macroRuns' ? { status: 200, body: { runs: [] } }
    : a === 'saveMacro' || a === 'deleteMacro' ? (async x => {
      // The daemon keeps what it saved, so the card's next read of the list has it.
      const r = await (typeof x === 'function' ? x() : x), m = r.body?.macro;
      if (r.status === 200) list = a === 'deleteMacro' ? list.filter(y => y.id !== body.macro) : [...list.filter(y => y.id !== m.id), m].sort((p, q) => (p.id > q.id) - (p.id < q.id));
      return r;
    })(next.shift()) : null });
  const store = createLiveStore(createSeededFakeStore(), b.bridge).start();
  t.after(() => { store.stop(); b.push(); });
  await until(store, s => s.macros.length === 1);
  assert.deepEqual(store.macroProject(), { id: 'p1', name: 'P9 · Event Horizon', macros: list }, 'the open chat\'s project and its macros');
  const noOp = ({ op, ...x }) => x, sent = a => b.calls.filter(([x]) => x === a).map(([, y]) => noOp(y));
  // A new one: no rev; the card shows it before the list is read again.
  const made = { id: M2, rev: 'r9', name: 'Lint', kind: 'command', command: 'pnpm lint' };
  next.push({ status: 200, body: { macro: made, released: [] } });
  let r = await store.saveMacro('p1', M2, undefined, { name: 'Lint', kind: 'command', command: 'pnpm lint' });
  assert.equal(r.status, 200);
  assert.deepEqual(sent('saveMacro'), [{ id: 'p1', macro: M2, fields: { name: 'Lint', kind: 'command', command: 'pnpm lint' } }], 'a new macro is sent with no rev');
  assert.deepEqual(store.getState().macros.map(m => m.title), ['Run tests', 'Lint'], 'the saved macro is on the card at once');
  // An edit: the rev as it opened, and the card row takes the new rev (so Save and run runs what was saved).
  next.push({ status: 200, body: { macro: { ...list[0], rev: 'r2', name: 'Run all tests' } } });
  await store.saveMacro('p1', M1, 'r1', { name: 'Run all tests', kind: 'command', command: 'pnpm t' });
  assert.deepEqual(sent('saveMacro')[1], { id: 'p1', macro: M1, rev: 'r1', fields: { name: 'Run all tests', kind: 'command', command: 'pnpm t' } });
  assert.deepEqual(store.macroProject().macros.map(m => [m.name, m.rev]), [['Run all tests', 'r2'], ['Lint', 'r9']]);
  // A refusal comes back as the daemon said it, and changes nothing.
  next.push({ status: 409, body: { error: 'key-taken' } });
  r = await store.saveMacro('p1', M2, 'r9', { name: 'Lint', kind: 'command', command: 'pnpm lint', key: 'Alt+R' });
  assert.deepEqual(r, { status: 409, body: { error: 'key-taken' } });
  assert.equal(store.macroProject().macros.length, 2);
  // Delete: its rev; the row goes at once.
  next.push({ status: 200, body: {} });
  await store.deleteMacro('p1', M2, 'r9');
  assert.deepEqual(sent('deleteMacro'), [{ id: 'p1', macro: M2, rev: 'r9' }]);
  assert.deepEqual(store.getState().macros.map(m => m.title), ['Run all tests'], 'the deleted macro left the card');
  // No answer from the daemon: daemon-unavailable, nothing changed.
  next.push(() => Promise.reject(new Error('gone')));
  r = await store.saveMacro('p1', M1, 'r2', { name: 'X', kind: 'command', command: 'x' });
  assert.deepEqual(r, { status: 503, body: { error: 'daemon-unavailable' } }, 'no answer reads as the daemon not answering');
  assert.deepEqual(store.macroProject().macros.map(m => m.name), ['Run all tests']);
  // The list is read again after a save (a save can take a role from another macro).
  await waitFor(() => b.calls.filter(([a]) => a === 'macros').length >= 2, 'the list read again after a save');
});

test('/next: the macro form adds, refuses a taken key, edits, and deletes after its ask, sending the fields typed', { timeout: 60000 }, async (t) => {
  const { server, browser } = await openDist(t);
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(({ LIST, HISTORY }) => {
    let list = [{ id: '44444444-4444-4444-8444-444444444444', rev: 'r1', name: 'Run tests', kind: 'command', command: 'pnpm t', key: 'Alt+R', settle: true }];
    window.sent = [];
    window.p9 = { chat: async (action, body) => {
      if (action === 'list') return { status: 200, body: { conversations: LIST, lists: {} } };
      if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: 'P9 · Event Horizon', folder: '/w' }] } };
      if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: 8 } };
      if (action === 'events' && body.only) return { status: 200, body: { events: HISTORY.filter(e => body.only.includes(e.conversation)), cursor: 8 } };
      if (action === 'macros') return { status: 200, body: { macros: list } };
      if (action === 'macroRuns') return { status: 200, body: { runs: [] } };
      if (action === 'chatFolder') return { status: 200, body: { folder: '/w', branch: 'main', cursor: 8 } };
      if (action === 'gitStatus') return { status: 200, body: { branch: 'main', ahead: 0, behind: 0, files: [] } };
      if (action === 'saveMacro') {
        const { op, ...b } = body; window.sent.push(['saveMacro', b]);
        const m = { ...b.fields, id: b.macro, rev: 'r' + (window.sent.length + 1) };
        const released = b.fields.settle ? list.filter(x => x.settle && x.id !== b.macro).map(x => ({ name: x.name, roles: ['settle'] })) : [];
        list = [...list.filter(x => x.id !== b.macro).map(x => b.fields.settle ? { ...x, settle: undefined } : x), m];
        return { status: 200, body: { macro: m, released } };
      }
      if (action === 'deleteMacro') { const { op, ...b } = body; window.sent.push(['deleteMacro', b]); list = list.filter(x => x.id !== b.macro); return { status: 200, body: {} }; }
      return new Promise(() => {});
    } };
  }, { LIST, HISTORY });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  const sent = () => page.evaluate(() => window.sent);
  await page.locator('[data-macro-id]').first().waitFor({ timeout: 15000 });
  await page.getByRole('button', { name: 'New', exact: true }).click();
  const dlg = page.locator('[data-slot="macro-form"]'), err = dlg.locator('[data-slot="macro-form-err"]');
  await dlg.getByText('Add macro').waitFor();
  await dlg.getByText('A command or prompt for every chat in').waitFor();
  // Save with nothing typed: the first rule, nothing sent.
  await dlg.getByRole('button', { name: 'Save', exact: true }).click();
  assert.equal(await err.textContent(), 'Give it a name.');
  await dlg.locator('[name="name"]').fill('Lint');
  // A long command in a short window: the form stays inside the window and Save can be reached.
  await page.setViewportSize({ width: 1440, height: 480 });
  await dlg.locator('[name="body"]').fill(Array.from({ length: 80 }, (_, i) => 'echo ' + i).join('\n'));
  const fits = await dlg.boundingBox();
  assert.ok(fits.y >= 0 && fits.y + fits.height <= 480, `the form fits the window (${fits.y}+${fits.height})`);
  const save = dlg.getByRole('button', { name: 'Save', exact: true });
  await save.scrollIntoViewIfNeeded();
  const at = await save.boundingBox();
  assert.ok(at.y >= 0 && at.y + at.height <= 480, 'Save is on screen');
  await page.setViewportSize({ width: 1440, height: 900 });
  await dlg.locator('[name="body"]').fill('pnpm lint');
  // A key P9 keeps, then one another macro has: each refused under the form, nothing sent.
  const key = dlg.locator('[name="key"]');
  await key.focus(); await page.keyboard.press('Control+KeyS');
  assert.equal(await key.inputValue(), 'Ctrl+S', 'the key box takes the press');
  await dlg.getByRole('button', { name: 'Save', exact: true }).click();
  assert.equal(await err.textContent(), 'Ctrl S is P9\'s key for “Save (the editor, and a chat box\'s drafts)”. Pick another key.');
  await key.focus(); await page.keyboard.press('Alt+KeyR');
  await dlg.getByRole('button', { name: 'Save', exact: true }).click();
  assert.equal(await err.textContent(), '“Run tests” already uses Alt+R. Pick another key.');
  await key.focus(); await page.keyboard.press('Backspace');
  assert.equal(await key.inputValue(), '', 'Backspace clears it');
  // Run when the chat settles: the note names the macro it takes the role from.
  await dlg.locator('label', { hasText: 'Run when the chat settles' }).locator('[role="checkbox"], input[type="checkbox"]').first().click();
  assert.equal(await dlg.locator('[data-slot="macro-roles"]').textContent(), 'Saving this: “Run tests” stops running when the chat settles.');
  assert.deepEqual(await sent(), [], 'no refused form was sent');
  await dlg.getByRole('button', { name: 'Save', exact: true }).click();
  await dlg.waitFor({ state: 'detached' });
  const [[a1, s1]] = await sent();
  assert.equal(a1, 'saveMacro');
  assert.match(s1.macro, /^[0-9a-f-]{36}$/, 'a new id');
  assert.deepEqual(s1, { id: 'p1', macro: s1.macro, fields: { name: 'Lint', kind: 'command', command: 'pnpm lint', settle: true } }, 'exactly the fields typed, no rev for a new one');
  const took = page.locator('[data-slot="toast"]', { hasText: '“Run tests” stops running when the chat settles.' });
  await took.waitFor();
  assert.equal(await took.locator('[data-slot="toast-description"]').textContent(), 'macro', 'the role it took is said in a notice');
  await page.locator(`[data-macro-id="${s1.macro}"]`).waitFor();
  // Edit it: the form opens on what was saved, and sends the rev it opened on.
  await page.locator(`[data-macro-id="${s1.macro}"]`).hover();
  await page.getByRole('button', { name: 'Edit Lint', exact: true }).click();
  await dlg.getByText('Edit macro').waitFor();
  assert.equal(await dlg.locator('[name="name"]').inputValue(), 'Lint');
  assert.equal(await dlg.locator('[name="body"]').inputValue(), 'pnpm lint');
  await dlg.locator('[name="name"]').fill('Lint all');
  await dlg.getByRole('button', { name: 'Save', exact: true }).click();
  await dlg.waitFor({ state: 'detached' });
  assert.deepEqual((await sent())[1], ['saveMacro', { id: 'p1', macro: s1.macro, rev: 'r2', fields: { name: 'Lint all', kind: 'command', command: 'pnpm lint', settle: true } }]);
  await page.getByRole('button', { name: 'Edit Lint all', exact: true }).waitFor({ state: 'attached' });
  // Delete asks first; Keep it keeps it; Delete macro sends its rev and the row goes.
  await page.locator(`[data-macro-id="${s1.macro}"]`).hover();
  await page.getByRole('button', { name: 'Edit Lint all', exact: true }).click();
  await dlg.getByRole('button', { name: 'Delete', exact: true }).click();
  await dlg.getByText('Delete “Lint all”? It goes from every chat in this project.').waitFor();
  await dlg.getByRole('button', { name: 'Keep it', exact: true }).click();
  assert.equal((await sent()).length, 2, 'Keep it sends nothing');
  await dlg.getByRole('button', { name: 'Delete', exact: true }).click();
  await dlg.getByRole('button', { name: 'Delete macro', exact: true }).click();
  await dlg.waitFor({ state: 'detached' });
  assert.deepEqual((await sent())[2], ['deleteMacro', { id: 'p1', macro: s1.macro, rev: 'r3' }]);
  await page.locator(`[data-macro-id="${s1.macro}"]`).waitFor({ state: 'detached' });
  assert.deepEqual(errors, []);
});

test('/next: a project with no macros adds its first from the card, and a chat outside a project has no New', { timeout: 60000 }, async (t) => {
  const { server, browser } = await openDist(t);
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(({ LIST, HISTORY }) => {
    let list = [];
    window.sent = [];
    window.p9 = { chat: async (action, body) => {
      if (action === 'list') return { status: 200, body: { conversations: LIST, lists: {} } };
      if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: 'P9 · Event Horizon', folder: '/w' }] } };
      if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: 8 } };
      if (action === 'events' && body.only) return { status: 200, body: { events: HISTORY.filter(e => body.only.includes(e.conversation)), cursor: 8 } };
      if (action === 'macros') return { status: 200, body: { macros: list } };
      if (action === 'macroRuns') return { status: 200, body: { runs: [] } };
      if (action === 'chatFolder') return { status: 200, body: { folder: '/w', branch: 'main', cursor: 8 } };
      if (action === 'gitStatus') return { status: 200, body: { branch: 'main', ahead: 0, behind: 0, files: [] } };
      if (action === 'saveMacro') {
        const { op, ...b } = body; window.sent.push(b);
        const m = { ...b.fields, id: b.macro, rev: 'r1' }; list = [m];
        return { status: 200, body: { macro: m, released: [] } };
      }
      return new Promise(() => {});
    } };
  }, { LIST, HISTORY });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  const card = page.locator('[data-slot="macro-card"]'), newBtn = card.getByRole('button', { name: 'New', exact: true });
  // The project's chat with no macros yet: the card's Macros heading and its New, no rows.
  await newBtn.waitFor({ timeout: 15000 });
  assert.equal(await card.locator('[data-macro-id]').count(), 0, 'no macros yet');
  await newBtn.click();
  const dlg = page.locator('[data-slot="macro-form"]');
  await dlg.getByText('Add macro').waitFor();
  await dlg.locator('[name="name"]').fill('Lint');
  await dlg.locator('[name="body"]').fill('pnpm lint');
  await dlg.getByRole('button', { name: 'Save', exact: true }).click();
  await dlg.waitFor({ state: 'detached' });
  const [s1] = await page.evaluate(() => window.sent);
  assert.deepEqual(s1, { id: 'p1', macro: s1.macro, fields: { name: 'Lint', kind: 'command', command: 'pnpm lint' } }, 'the first macro is saved in the chat\'s project');
  await card.locator(`[data-macro-id="${s1.macro}"]`).waitFor();
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT next-first-macro ' + (await page.screenshot({ type: 'png' })).toString('base64'));
  // A chat outside any project: macros belong to a project, so there is no New to press.
  await page.getByText('Old chat', { exact: true }).click();
  await newBtn.waitFor({ state: 'detached', timeout: 10000 });
  await page.locator('[data-slot="sidebar-thread-card"]', { hasText: 'Deploy check' }).click();
  await newBtn.waitFor();
  assert.deepEqual(errors, []);
});

test('/next: a 100001-character paste shows too long and Save stays off; a row\'s Output shows a finished run\'s output and opens a running one\'s terminal', { timeout: 90000 }, async (t) => {
  const { server, browser } = await openDist(t);
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  const shot = async (name, el = page) => { const png = await el.screenshot({ animations: 'disabled' }); if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT ' + name + ' ' + png.toString('base64')); };
  await page.addInitScript(({ LIST, HISTORY }) => {
    const list = [{ id: 'm-py', rev: 'r1', name: 'Eras', kind: 'command', command: '#!/usr/bin/env python3\nprint("era 1")' }, { id: 'm-watch', rev: 'r1', name: 'Watch', kind: 'command', command: 'sleep 60' }];
    const runs = [{ id: 'r-py', macro: 'm-py', state: 'exited', code: 0, started: Date.now() - 5000, tail: 'era 1: 12 PRs\nera 2: 30 PRs' },
      { id: 'r-watch', macro: 'm-watch', state: 'running', started: Date.now() - 1000 }];
    window.sent = []; window.term = [];
    window.p9 = {
      // The desktop's terminal relay: the run's terminal opens, gets a lease and one line of output.
      terminal: async (action) => { window.term.push(action); return { status: 200, body: { terminals: [] } }; },
      terminalOpen: async (id) => { window.term.push('open ' + id); setTimeout(() => { window.relay('s1', { open: true }); window.relay('s1', { text: '{"lease":"0123456789abcdef"}' }); window.relay('s1', { bytes: new TextEncoder().encode('watching: 3 of 9 done\r\n').buffer }); }, 50); return 's1'; },
      terminalSend: () => {}, terminalClose: (serial) => window.term.push('close ' + serial),
      onTerminal: (cb) => { window.relay = cb; },
      chat: async (action, body) => {
      if (action === 'list') return { status: 200, body: { conversations: LIST, lists: {} } };
      if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: 'P9 · Event Horizon', folder: '/w' }] } };
      if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: 8 } };
      if (action === 'events' && body.only) return { status: 200, body: { events: HISTORY.filter(e => body.only.includes(e.conversation)), cursor: 8 } };
      if (action === 'macros') return { status: 200, body: { macros: list } };
      if (action === 'macroRuns') return { status: 200, body: { runs } };
      if (action === 'chatFolder') return { status: 200, body: { folder: '/w', branch: 'main', cursor: 8 } };
      if (action === 'gitStatus') return { status: 200, body: { branch: 'main', ahead: 0, behind: 0, files: [] } };
      if (action === 'saveMacro' || action === 'macroOutput') { const { op, ...b } = body; window.sent.push([action, b]); }
      if (action === 'macroOutput') return { status: 201, body: { terminal: 't-watch' } };
      return new Promise(() => {});
    } };
  }, { LIST, HISTORY });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  const sent = () => page.evaluate(() => window.sent);
  await page.locator('[data-macro-id="m-py"]').waitFor({ timeout: 15000 });
  // A finished run: Output shows the lines the daemon kept, with how it ended; nothing is asked of the daemon.
  await page.locator('[data-macro-id="m-py"]').hover();
  await page.getByRole('button', { name: 'Output of Eras', exact: true }).click();
  const view = page.locator('[data-slot="macro-output-view"]');
  await view.getByText('Finished · exit 0. The last lines of its output:').waitFor();
  assert.equal(await view.locator('[data-slot="macro-output-tail"]').textContent(), 'era 1: 12 PRs\nera 2: 30 PRs');
  await shot('macro-output-finished');
  await page.keyboard.press('Escape');
  await view.waitFor({ state: 'detached' });
  // A running one: Output asks for the run's own terminal and shows it.
  await page.locator('[data-macro-id="m-watch"]').hover();
  await page.getByRole('button', { name: 'Output of Watch', exact: true }).click();
  await view.getByText('Its own terminal:').waitFor();
  assert.deepEqual((await sent()).filter(([a]) => a === 'macroOutput'), [['macroOutput', { id: LIST[0].id, macro: 'm-watch', run: 'r-watch' }]]);
  await view.getByText('watching: 3 of 9 done').waitFor();
  assert.deepEqual(await page.evaluate(() => window.term), ['open t-watch'], 'the run\'s own terminal opens, no other is picked or made');
  await shot('macro-output-running');
  for (const name of ['Choose terminal', 'New terminal', 'Stop terminal']) assert.equal(await view.getByRole('button', { name }).count(), 0, 'Output has no ' + name);
  // Escape goes to the terminal (a program may want it): the terminal's own Hide (the only X) shuts the view and its link.
  assert.equal(await view.locator('[data-slot="dialog-close"]').count(), 0, 'one X, not two');
  await view.getByRole('button', { name: 'Hide the terminal', exact: true }).click();
  await view.waitFor({ state: 'detached' });
  assert.deepEqual(await page.evaluate(() => window.term), ['open t-watch', 'close s1'], 'closing the view lets go of the terminal');
  // A pasted script over the limit is kept whole, the box says so, and neither Save sends anything.
  await page.getByRole('button', { name: 'New', exact: true }).click();
  const dlg = page.locator('[data-slot="macro-form"]');
  await dlg.locator('[name="name"]').fill('Huge');
  const huge = '#!/usr/bin/env python3\n' + 'x'.repeat(100001 - 23);
  await dlg.locator('[name="body"]').fill(huge);
  assert.equal((await dlg.locator('[name="body"]').inputValue()).length, 100001, 'nothing cut');
  assert.equal(await dlg.locator('[data-slot="macro-too-long"]').textContent(), 'too long, 100000 max (100001 now)');
  for (const name of ['Save', 'Save and run']) assert.equal(await dlg.getByRole('button', { name, exact: true }).isDisabled(), true, name + ' is off');
  await shot('macro-form-too-long', dlg);
  await dlg.locator('[name="body"]').press('End');
  await dlg.locator('[name="body"]').press('Backspace');
  await dlg.locator('[data-slot="macro-too-long"]').waitFor({ state: 'detached' });
  assert.equal(await dlg.getByRole('button', { name: 'Save', exact: true }).isDisabled(), false, 'at the limit it can save');
  assert.deepEqual((await sent()).filter(([a]) => a === 'saveMacro'), [], 'nothing over the limit was sent');
  // The phone: the same Output, fitting its width.
  await page.keyboard.press('Escape');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.reload();
  await page.getByRole('button', { name: 'Open workspace panels', exact: true }).click();
  await page.getByRole('button', { name: 'Output of Eras', exact: true }).click();
  await view.locator('[data-slot="macro-output-tail"]').waitFor();
  const box = await view.boundingBox();
  assert.ok(box.x >= 0 && box.x + box.width <= 390, `the view fits the narrow window (${box.x}+${box.width})`);
  await shot('macro-output-narrow');
  assert.deepEqual(errors, []);
});

test('/next: a macro with inputs asks for them before it runs; Cancel runs nothing, Run sends them in order', { timeout: 60000 }, async (t) => {
  const { server, browser } = await openDist(t);
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(({ LIST, HISTORY }) => {
    const list = [{ id: 'm-ship', rev: 'r1', name: 'Ship', kind: 'command', command: 'ship $1 $2', args: ['PR number', { label: 'Row', choices: ['G2', 'G3'] }] }];
    window.sent = [];
    window.p9 = { chat: async (action, body) => {
      if (action === 'list') return { status: 200, body: { conversations: LIST, lists: {} } };
      if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: 'P9 · Event Horizon', folder: '/w' }] } };
      if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: 8 } };
      if (action === 'events' && body.only) return { status: 200, body: { events: HISTORY.filter(e => body.only.includes(e.conversation)), cursor: 8 } };
      if (action === 'macros') return { status: 200, body: { macros: list } };
      if (action === 'macroRuns') return { status: 200, body: { runs: [] } };
      if (action === 'chatFolder') return { status: 200, body: { folder: '/w', branch: 'main', cursor: 8 } };
      if (action === 'gitStatus') return { status: 200, body: { branch: 'main', ahead: 0, behind: 0, files: [] } };
      if (action === 'runMacro') { const { op, ...b } = body; window.sent.push(b); return { status: 201, body: { run: { id: 'r1', macro: 'm-ship', state: 'running', started: Date.now() } } }; }
      return new Promise(() => {});
    } };
  }, { LIST, HISTORY });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  const row = page.locator('[data-macro-id="m-ship"] button').first(), dlg = page.locator('[data-slot="macro-inputs"]');
  await row.waitFor({ timeout: 15000 });
  await row.click();
  await dlg.getByText('Run Ship').waitFor();
  assert.equal(await dlg.getByRole('textbox', { name: 'PR number' }).count(), 1, 'a box for a plain input');
  const pick = dlg.getByRole('group', { name: 'Row' });
  assert.deepEqual(await pick.getByRole('radio').allTextContents().catch(() => []).then(x => x.length ? x : pick.locator('button').allTextContents()), ['G2', 'G3'], 'an input with choices is a pick of them');
  await dlg.getByRole('button', { name: 'Cancel' }).click();
  await dlg.waitFor({ state: 'detached' });
  await new Promise(r => setTimeout(r, 100));
  assert.deepEqual(await page.evaluate(() => window.sent), [], 'Cancel runs nothing');
  await row.click();
  await dlg.locator('[name="i0"]').fill('912');
  await pick.getByText('G3', { exact: true }).click();
  if (!process.env.GITHUB_ACTIONS) { await page.waitForTimeout(400); console.log('P9_SHOT macro-inputs ' + (await page.screenshot()).toString('base64')); }
  await dlg.locator('[name="i0"]').press('Enter');
  await dlg.waitFor({ state: 'detached' });
  await page.waitForFunction(() => window.sent.length === 1);
  const [b] = await page.evaluate(() => window.sent);
  assert.match(b.id, /^[0-9a-f-]{36}$/, 'the open chat');
  assert.deepEqual({ ...b, id: undefined }, { id: undefined, macro: 'm-ship', rev: 'r1', trigger: 'click', inputs: ['912', 'G3'] }, 'Run (or Enter) sends the inputs in order with the run');
  await page.locator('[data-macro-id="m-ship"][data-running="true"]').waitFor();
  assert.deepEqual(errors, []);
});

// store-clicks.mjs loads in the background once the page is up, or at a click before that. When it does not load, a click says
// so and nothing is sent; the same click works once it loads.
// onCode: what a request for that file meets. runs: the macro runs the daemon lists.
async function clickPage(t, onCode, runs = []) {
  const { server, browser } = await openDist(t);
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(({ LIST, HISTORY, runs }) => {
    window.sent = []; window.kept = HISTORY; window.later = []; let cur = 8;
    window.push = (...events) => { for (const e of events) window.later.push({ at: Date.now(), ...e, cursor: ++cur }); };
    window.p9 = { chat: async (action, body) => {
      if (action === 'list') return { status: 200, body: { conversations: LIST, lists: {} } };
      if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: 'P9 · Event Horizon', folder: '/w' }] } };
      if (action === 'events' && body.only) { if (body.only.length) window.reads = (window.reads ?? 0) + 1; return { status: 200, body: { events: window.kept.filter(e => body.only.includes(e.conversation)), cursor: cur } }; }
      if (action === 'events') { await new Promise(r => setTimeout(r, 100)); return { status: 200, body: { events: window.later.splice(0), cursor: cur } }; }
      if (action === 'macros') return { status: 200, body: { macros: [{ id: 'm-lint', rev: 'r1', name: 'Lint', kind: 'command', command: 'pnpm lint', key: 'Alt+Shift+L' }] } };
      if (action === 'macroRuns') return { status: 200, body: { runs, goal: 'Ship 0.2' } };
      if (action === 'chatFolder') return { status: 200, body: { folder: '/w', branch: 'main', cursor: 8 } };
      if (action === 'gitStatus') return { status: 200, body: { branch: 'main', ahead: 0, behind: 0, files: [] } };
      if (['goalLine', 'runMacro', 'archiveChat', 'stopMacro', 'heldText'].includes(action)) window.sent.push(action);
      if (action === 'goalLine') return { status: 200, body: { goal: body.text } };
      if (action === 'runMacro') return { status: 201, body: { run: { id: 'r1', macro: body.macro, state: 'running', started: Date.now() } } };
      if (action === 'stopMacro') return window.stopAnswer ?? { status: 500, body: {} };
      if (action === 'archiveChat') return { status: 200, body: {} };
      return new Promise(() => {});
    } };
  }, { LIST, HISTORY, runs });
  await page.route(CLICK_CODE, onCode);
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  await page.locator('[data-macro-id="m-lint"]').waitFor({ timeout: 15000 });
  await page.waitForFunction(() => document.querySelector('[data-slot="goal-line"] input')?.value === 'Ship 0.2');
  const archive = async () => { await page.locator('[data-slot="sidebar-thread"]', { hasText: 'Old chat' }).hover(); await page.getByRole('button', { name: 'More for Old chat' }).click(); await page.getByRole('menuitem', { name: 'Archive', exact: true }).click(); };
  return { page, errors, archive, sent: () => page.evaluate(() => window.sent), row: page.locator('[data-macro-id="m-lint"]') };
}

test('/next: a macro, the goal line and a chat row whose code did not load say so, send nothing, and work at the next try', { timeout: 60000 }, async (t) => {
  let asked = 0;
  const { page, errors, archive, sent, row } = await clickPage(t, (route) => { asked++; return route.abort(); });
  for (const end = Date.now() + 10000; !asked;) { assert.ok(Date.now() < end, 'it loads in the background with no click'); await page.waitForTimeout(50); }
  await page.waitForTimeout(200);
  assert.equal(await page.getByText('did not load').count(), 0, 'a background load that fails says nothing');
  const goal = page.getByRole('textbox', { name: 'Goal' });

  await goal.fill('Ship 0.3');
  await goal.press('Enter');
  await page.getByText(`(${NOT_LOADED}).`).first().waitFor({ timeout: 5000 });
  assert.equal(await goal.inputValue(), 'Ship 0.3', 'the text stays in the box');
  await archive();
  await page.locator('[data-slot="row-note"]').getByText(`That did not work (${NOT_LOADED}).`).waitFor({ timeout: 5000 });
  await page.evaluate(() => document.activeElement?.blur());
  await page.keyboard.press('Alt+Shift+L');
  await page.getByText(`Lint did not start: ${NOT_LOADED}.`).waitFor({ timeout: 5000 });
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT click-code-failed ' + (await page.screenshot()).toString('base64'));
  assert.deepEqual(await sent(), [], 'nothing went to the daemon');

  await page.unrouteAll();
  await page.keyboard.press('Alt+Shift+L');
  await page.locator('[data-macro-id="m-lint"][data-running="true"]').waitFor({ timeout: 5000 });
  assert.equal(await page.getByText('Lint did not start').count(), 0, 'the macro\'s own retry clears its words');
  await goal.focus();
  await goal.press('Enter');
  await page.waitForFunction(() => window.sent.includes('goalLine'), null, { timeout: 5000 });
  await archive();
  await page.locator('[data-slot="row-note"]').getByText('Archived Old chat').waitFor({ timeout: 5000 });
  assert.deepEqual(await sent(), ['runMacro', 'goalLine', 'archiveChat']);
  assert.equal(await page.getByText('did not load').count(), 0, 'the words are gone');
  assert.equal(await row.getAttribute('data-running'), 'true');
  assert.deepEqual(errors, []);
});

test('/next: the Goal box waits for a composing keyboard: Enter and Escape are its own until the word is taken', { timeout: 60000 }, async (t) => {
  const { page, errors, sent } = await clickPage(t, (route) => route.continue());
  const goal = page.getByRole('textbox', { name: 'Goal' });
  const bad = [];
  for (const key of ['Enter', 'Escape']) for (const how of [{ isComposing: true }, { keyCode: 229 }]) { // Safari marks it only by keyCode 229
    await goal.fill('Ship 0.3');
    await goal.evaluate((n, init) => n.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init })), { key, ...how });
    if (!(await goal.evaluate((n) => document.activeElement === n)) || await goal.inputValue() !== 'Ship 0.3') bad.push({ key, ...how, value: await goal.inputValue() });
  }
  assert.deepEqual(bad, [], 'a composing key left the box or dropped its text');
  assert.deepEqual(await sent(), [], 'nothing was saved');
  // Android: Enter while a plain word is still underlined enters a line break, so it saves.
  await goal.fill('Ship '); await goal.press('End');
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Input.imeSetComposition', { text: 'it', selectionStart: 2, selectionEnd: 2 });
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 229, text: '\r' });
  await page.waitForFunction(() => window.sent.includes('goalLine'), null, { timeout: 5000 });
  assert.equal(await goal.evaluate((n) => document.activeElement === n), false, "Android's Enter leaves the box");
  await goal.fill('Ship 0.4'); await goal.press('Enter');
  await page.waitForFunction(() => window.sent.filter((a) => a === 'goalLine').length === 2, null, { timeout: 5000 });
  assert.deepEqual(errors, []);
});

test('/next: a page left open across an update still archives a chat, its click code loaded after the first paint', { timeout: 60000 }, async (t) => {
  const { page, errors, archive } = await clickPage(t, (route) => route.continue());
  const code = () => page.evaluate(() => performance.getEntriesByType('resource').find(e => /\/store-clicks[-.]/.test(e.name) && e.responseEnd)?.startTime ?? null);
  let at; for (const end = Date.now() + 10000; (at = await code()) == null;) { assert.ok(Date.now() < end, 'it loads with no click'); await page.waitForTimeout(50); }
  const paint = await page.evaluate(() => performance.getEntriesByName('first-contentful-paint')[0].startTime);
  assert.ok(at > paint, `asked for at ${at} ms, after the first paint at ${paint} ms`);
  await page.unrouteAll();
  await page.route('**/_astro/**', (route) => route.fulfill({ status: 404, body: 'not found' })); // the update took the old build's files
  await archive();
  await page.locator('[data-slot="row-note"]').getByText('Archived Old chat').waitFor({ timeout: 5000 });
  assert.deepEqual(errors, []);
});

// Why a restart failed is in wiz-err.mjs, which loads in the background once the page is up, or at a click before that. The
// restart itself never waits for it; without it the toast has the error's own code. onWords: what a request for it meets.
const WORDS = /\/wiz-err[-.][^/]*\.js(\?.*)?$/, WHY = 'P9\'s background service is not installed. Run P9\'s installer again (P9\'s guide, under Install), then Retry.';
async function restartPage(t, onWords, { bridge = true, clock = false } = {}) {
  const { server, browser } = await openDist(t);
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  let asked = 0;
  await page.addInitScript(({ LIST, HISTORY, bridge }) => {
    window.restarts = 0;
    window.p9 = { ...(bridge && { restartService: async () => { window.restarts++; return { error: 'service-missing' }; } }), chat: async (action, body) => {
      if (action === 'list') return { status: 200, body: { conversations: LIST, lists: {} } };
      if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: 'P9 · Event Horizon', folder: '/w' }] } };
      if (action === 'events' && body.only) return { status: 200, body: { events: HISTORY.filter(e => body.only.includes(e.conversation)), cursor: 9 } };
      return new Promise(() => {});
    } };
  }, { LIST, HISTORY: [...HISTORY, ev(9, A, 'restart-request', { reason: 'a new MCP tool' })], bridge });
  await page.route(WORDS, (route) => { asked++; return onWords(route); });
  if (clock) await page.clock.install();
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  const notice = page.locator('[data-slot="chat-notice"]', { hasText: 'The agent asks you to restart P9' });
  await notice.waitFor({ timeout: 15000 });
  const until = async (ok, why, ms = 10000) => { for (const end = Date.now() + ms; !await ok();) { assert.ok(Date.now() < end, why); await page.waitForTimeout(50); } };
  return { page, errors, until, asked: () => asked, restarts: () => page.evaluate(() => window.restarts),
    press: () => notice.getByRole('button', { name: 'Restart P9' }).click(), toast: (text) => page.locator('[data-slot="toast"]').filter({ hasText: text }) };
}

test('/next: a page left open across an update still says why a restart failed, its words loaded after the first paint', { timeout: 60000 }, async (t) => {
  const { page, errors, until, press, toast } = await restartPage(t, (route) => route.continue());
  const words = () => page.evaluate(() => performance.getEntriesByType('resource').find(e => /\/wiz-err[-.]/.test(e.name) && e.responseEnd)?.startTime ?? null);
  await until(async () => await words() != null, 'it loads with no click');
  const at = await words(), paint = await page.evaluate(() => performance.getEntriesByName('first-contentful-paint')[0].startTime);
  assert.ok(at > paint, `asked for at ${at} ms, after the first paint at ${paint} ms`);
  await page.unrouteAll();
  await page.route('**/_astro/**', (route) => route.fulfill({ status: 404, body: 'not found' })); // the update took the old build's files
  await press();
  await toast(WHY).waitFor({ timeout: 5000 });
  if (!process.env.GITHUB_ACTIONS) { await page.waitForTimeout(400); console.log('P9_SHOT restart-why ' + (await page.screenshot()).toString('base64')); }
  assert.deepEqual(errors, []);
});

test('/next: Restart P9 pressed before its words load restarts at once and says why it failed when they come', { timeout: 60000 }, async (t) => {
  let go; const held = new Promise((r) => { go = r; });
  const { page, errors, until, press, toast, restarts, asked } = await restartPage(t, async (route) => { await held; return route.continue(); });
  await press();
  await until(async () => await restarts() === 1, 'the restart does not wait for the words', 1500);
  assert.ok(asked() > 0, 'the press asks for them');
  assert.equal(await toast('service').count(), 0, 'nothing is said yet');
  go();
  await toast(WHY).waitFor({ timeout: 5000 });
  assert.equal(await toast('service-missing').count(), 0);
  assert.equal(await restarts(), 1);
  assert.deepEqual(errors, []);
});

test('/next: a failed restart says its error\'s code when its words hang or do not load, and the words at the next try', { timeout: 60000 }, async (t) => {
  let hang = true; const stuck = [];
  const { page, errors, until, press, toast, restarts, asked } = await restartPage(t, (route) => hang ? void stuck.push(route) : route.abort(), { clock: true });
  await press();
  await toast('Could not restart P9 (service-missing)').waitFor({ timeout: 8000 });
  assert.equal(await restarts(), 1);
  await until(() => asked() > 0, 'it was asked for');
  hang = false;
  await Promise.all(stuck.map((route) => route.abort()));
  await jump(page, 20000);
  await toast('Could not restart P9 (service-missing)').waitFor({ state: 'detached', timeout: 20000 });
  await press();
  await toast('Could not restart P9 (service-missing)').waitFor({ timeout: 5000 });
  if (!process.env.GITHUB_ACTIONS) { await page.waitForTimeout(400); console.log('P9_SHOT restart-code ' + (await page.screenshot()).toString('base64')); }
  await page.unrouteAll();
  await press();
  await toast(WHY).waitFor({ timeout: 5000 });
  assert.equal(await restarts(), 3);
  assert.deepEqual(errors, []);
});

test('/next: a page that cannot restart P9, such as a phone\'s, never asks for the restart\'s words', { timeout: 60000 }, async (t) => {
  const { page, errors, asked } = await restartPage(t, (route) => route.continue(), { bridge: false, clock: true });
  await jump(page, 3500);
  assert.equal(asked(), 0);
  assert.deepEqual(errors, []);
});

test('/next: a macro\'s Stop that fails says so when its code did not load, and one that works clears the words', { timeout: 60000 }, async (t) => {
  const { page, errors, sent } = await clickPage(t, (route) => route.abort(), [{ id: 'r1', macro: 'm-lint', state: 'running', started: Date.now() }]);
  await page.locator('[data-macro-id="m-lint"][data-running="true"]').waitFor({ timeout: 5000 });
  await page.getByRole('button', { name: 'Stop Lint', exact: true }).click();
  await page.getByText('Not stopped (HTTP 500).').waitFor({ timeout: 5000 });
  assert.deepEqual(await sent(), ['stopMacro'], 'the Stop itself went');
  await page.evaluate(() => { window.stopAnswer = { status: 200, body: { run: { id: 'r1', macro: 'm-lint', state: 'ended', started: 1, ended: 2 } } }; });
  await page.getByRole('button', { name: 'Stop Lint', exact: true }).click();
  await page.getByText('Not stopped').waitFor({ state: 'detached', timeout: 5000 });
  assert.deepEqual(await sent(), ['stopMacro', 'stopMacro']);
  assert.deepEqual(errors, []);
});

test('/next: a queued message that left while its edit\'s code failed to load gives the words back to the box', { timeout: 60000 }, async (t) => {
  let fail; const failing = new Promise((r) => { fail = r; });
  const { page, errors, sent } = await clickPage(t, async (route) => { await failing; return route.abort(); });
  await page.evaluate((A) => window.push({ conversation: A, type: 'held', data: { id: 'h1', text: 'then fix the docs', when: 'queue' } }), A);
  await page.getByRole('button', { name: 'Edit it where it waits' }).click();
  const editor = page.getByRole('textbox', { name: 'Edit this queued message (Enter saves, Esc cancels)' });
  await editor.fill('then fix the docs and tests');
  await editor.press('Enter');
  // The window fell a full page of events behind, so it reads the chat again: the message is not in it any more.
  await page.evaluate((B) => { window.reads = 0; window.push(...Array.from({ length: 500 }, () => ({ conversation: B, type: 'noop', data: {} }))); }, B);
  await page.waitForFunction(() => window.reads > 0, null, { timeout: 5000 });
  await page.waitForTimeout(300);
  fail();
  await page.waitForFunction(() => document.querySelector('[aria-label="Message composer"]')?.value === 'then fix the docs and tests', null, { timeout: 5000 });
  await page.getByText('was not saved: the message left first', { exact: false }).waitFor({ timeout: 5000 });
  assert.deepEqual(await sent(), []);
  assert.deepEqual(errors, []);
});

// /next's macro keys and goal line (the old card's macroKeys and pcGoal): a macro's key is shown on its row and runs it
// on the open chat as a key run; the goal line shows the saved text, Enter saves, a refused save says why and keeps the
// text, Escape puts the saved text back.
test('/next: a macro\'s key runs it on the open chat; the goal line saves on Enter, says a refused save, Escape puts it back', { timeout: 60000 }, async (t) => {
  const { server, browser } = await openDist(t);
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(({ LIST, HISTORY }) => {
    const list = [{ id: 'm-lint', rev: 'r1', name: 'Lint', kind: 'command', command: 'pnpm lint', key: 'Alt+Shift+L' }];
    window.sent = []; window.goals = []; window.goalIds = [];
    window.p9 = { chat: async (action, body) => {
      if (action === 'list') return { status: 200, body: { conversations: LIST, lists: {} } };
      if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: 'P9 · Event Horizon', folder: '/w' }] } };
      if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: 8 } };
      if (action === 'events' && body.only) return { status: 200, body: { events: HISTORY.filter(e => body.only.includes(e.conversation)), cursor: 8 } };
      if (action === 'events' && !window.push) { const e = await new Promise(r => { window.push = r; }); return { status: 200, body: { events: [e], cursor: e.cursor } }; }
      if (action === 'macros') return { status: 200, body: { macros: list } };
      if (action === 'macroRuns') return { status: 200, body: { runs: [], goal: 'Ship 0.2' } };
      if (action === 'chatFolder') return { status: 200, body: { folder: '/w', branch: 'main', cursor: 8 } };
      if (action === 'gitStatus') return { status: 200, body: { branch: 'main', ahead: 0, behind: 0, files: [] } };
      if (action === 'goalLine') { window.goals.push(body.text); window.goalIds.push(body.id); if (window.goalHold) await window.goalHold; return body.text.includes('\t') ? { status: 400, body: { error: 'goal-refused' } } : { status: 200, body: { goal: body.text } }; }
      if (action === 'runMacro') { const { op, ...b } = body; window.sent.push(b); return { status: 201, body: { run: { id: 'r1', macro: b.macro, state: 'running', started: Date.now() } } }; }
      return new Promise(() => {});
    } };
  }, { LIST, HISTORY });
  await page.addInitScript(updateAskInit);
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  const row = page.locator('[data-macro-id="m-lint"]');
  await row.waitFor({ timeout: 15000 });
  assert.match(await row.innerText(), /Alt Shift L/, 'the row shows the macro\'s key');
  const goal = page.getByRole('textbox', { name: 'Goal' });
  await page.waitForFunction(() => document.querySelector('[data-slot="goal-line"] input')?.value === 'Ship 0.2');
  assert.equal(await goal.getAttribute('title'), 'Only you see this; it is never sent to the agent');
  if (!process.env.GITHUB_ACTIONS) { await page.waitForTimeout(400); console.log('P9_SHOT macro-goal-line ' + (await page.screenshot()).toString('base64')); }
  // L175: the card's right-click list switches the Goal line off; a set goal still shows it, an empty one hides it.
  await page.locator('[data-slot="workspace-panel"]').click({ button: 'right', position: { x: 40, y: 20 } });
  const sections = page.locator('[data-slot="card-sections-menu"]');
  await sections.getByRole('menuitemcheckbox', { name: 'Goal line', exact: true }).click();
  await page.keyboard.press('Escape');
  if (await sections.isVisible()) await page.keyboard.press('Escape');
  await page.waitForTimeout(200);
  assert.equal(await goal.isVisible(), true, 'off, but a goal is set: still shown');
  await goal.fill('');
  await goal.press('Enter');
  await page.locator('[data-slot="goal-line"]').waitFor({ state: 'detached', timeout: 5000 });
  assert.equal(await row.isVisible(), true, 'Macros stay with the Goal line off');
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT macro-goal-off ' + (await page.screenshot()).toString('base64'));
  await page.locator('[data-slot="workspace-panel"]').click({ button: 'right', position: { x: 40, y: 20 } });
  await sections.getByRole('menuitemcheckbox', { name: 'Goal line', exact: true }).click();
  await page.keyboard.press('Escape');
  if (await sections.isVisible()) await page.keyboard.press('Escape');
  await goal.fill('Ship 0.2');
  await goal.press('Enter');
  await page.waitForFunction(() => document.querySelector('[data-slot="goal-line"] input')?.value === 'Ship 0.2');
  await page.evaluate(() => { window.goals = []; window.goalIds = []; });
  // A page over the chat (Usage) takes the key, nothing focused; with the page gone the same key runs it.
  const usage = page.locator('[data-slot="sidebar-footer"]').getByRole('button', { name: 'Usage', exact: true });
  await usage.click();
  await page.locator('[data-page="usage"]').waitFor({ timeout: 3000 });
  await page.evaluate(() => document.activeElement?.blur());
  await page.keyboard.press('Alt+Shift+L');
  await page.waitForTimeout(150);
  assert.equal((await page.evaluate(() => window.sent)).length, 0, 'no run with Usage over the chat');
  await usage.click();
  await page.locator('[data-page="usage"]').waitFor({ state: 'detached', timeout: 3000 });
  await page.evaluate(() => document.activeElement?.blur());
  // AltGr (its Ctrl+Alt types a character) runs no macro: the same keys with AltGraph held, on the body as a real key is.
  const press = (altGraph) => page.evaluate((altGraph) => document.body.dispatchEvent(new KeyboardEvent('keydown',
    { key: 'L', code: 'KeyL', altKey: true, shiftKey: true, modifierAltGraph: altGraph, bubbles: true, cancelable: true })), altGraph);
  await press(true);
  await page.waitForTimeout(150);
  assert.equal((await page.evaluate(() => window.sent)).length, 0, 'AltGr ran the macro');
  // A held key's repeats run nothing; the same key without AltGraph is the macro's key.
  const keyed = altGraph => ({ code: 'KeyL', altKey: true, shiftKey: true, getModifierState: m => altGraph && m === 'AltGraph' });
  assert.deepEqual([canonKey(keyed(false)), canonKey(keyed(true)), canonKey({ ...keyed(false), repeat: true })], ['Alt+Shift+L', null, null]);
  // The control: the same event without AltGraph runs it, once (so the AltGr check above was not a key that never runs).
  // A toast is up meanwhile (another macro's end): it is a dialog by its role, but not a modal one.
  await page.evaluate(e => window.push(e), ev(9, A, 'macro', { run: { id: 'r0', macro: 'm1', name: 'Build', state: 'failed', code: 2 } }));
  const ended = page.locator('[data-slot="toast"]', { hasText: 'Build failed with exit code 2' });
  await ended.waitFor();
  await press(false);
  await page.waitForTimeout(150);
  assert.equal(await ended.count(), 1, 'the toast is still up');
  await page.waitForFunction(() => window.sent.length === 1);
  await page.waitForTimeout(150);
  assert.equal((await page.evaluate(() => window.sent)).length, 1, 'the key without AltGraph ran the macro once');
  const [b] = await page.evaluate(() => window.sent);
  assert.deepEqual({ macro: b.macro, trigger: b.trigger }, { macro: 'm-lint', trigger: 'key' }, 'the key runs the macro on the open chat as a key run');
  await row.and(page.locator('[data-running="true"]')).waitFor();
  await goal.fill('Ship 0.3');
  await goal.press('Enter');
  await page.waitForFunction(() => window.goals.length === 1);
  assert.deepEqual(await page.evaluate(() => window.goals), ['Ship 0.3'], 'Enter saves the typed text');
  assert.equal(await goal.evaluate(e => document.activeElement === e), false, 'Enter leaves the box');
  await goal.evaluate(e => { const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; set.call(e, 'Ship\t0.4'); e.dispatchEvent(new Event('input', { bubbles: true })); });
  await goal.press('Enter');
  await page.getByText(/The goal line was not saved: it has a character P9 does not keep/).waitFor();
  assert.equal(await goal.inputValue(), 'Ship\t0.4', 'a refused save keeps the text in the box');
  await goal.fill('Something else');
  await goal.press('Escape');
  assert.equal(await goal.inputValue(), 'Ship 0.3', 'Escape puts back the saved text');
  assert.equal((await page.evaluate(() => window.goals)).length, 2, 'Escape saves nothing');
  // The key does nothing in a dialog (Ctrl K) or in another box (the goal line), as the old one ran only in the chat's pane.
  await page.keyboard.press('Control+k');
  await page.getByRole('combobox', { name: 'Search commands and chats' }).waitFor();
  await page.keyboard.press('Alt+Shift+L');
  await page.keyboard.press('Escape');
  await goal.focus();
  await page.keyboard.press('Alt+Shift+L');
  await page.waitForTimeout(150);
  assert.equal((await page.evaluate(() => window.sent)).length, 1, 'no run from a dialog or another box');
  // A draft belongs to its chat: leaving the box for another chat saves it on the chat it was typed in, and the other
  // chat's box shows its own text.
  const first = b.id;
  await goal.fill('Draft for this chat');
  await page.locator('[data-slot="sidebar-thread"]', { hasText: 'Old chat' }).click();
  await page.waitForFunction(() => window.goals.length === 3);
  assert.deepEqual(await page.evaluate(() => [window.goals[2], window.goalIds[2]]), ['Draft for this chat', first], 'saved on the chat it was typed in');
  await page.waitForFunction(() => document.querySelector('[data-slot="goal-line"] input')?.value === 'Ship 0.2');
  // A refused draft stays on its chat: another chat and back finds it in the box, not the saved text.
  await goal.focus();
  await goal.evaluate(e => { const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; set.call(e, 'Ship\t0.5'); e.dispatchEvent(new Event('input', { bubbles: true })); });
  await page.locator('[data-slot="sidebar-thread"]', { hasText: 'Deploy check' }).click();
  await page.waitForFunction(() => window.goals.at(-1) === 'Ship\t0.5');
  await page.locator('[data-slot="sidebar-thread"]', { hasText: 'Old chat' }).click();
  await page.waitForFunction(() => document.querySelector('[data-slot="goal-line"] input')?.value === 'Ship\t0.5', null, { timeout: 5000 });
  assert.deepEqual(await updateNames(page), ['a chat\'s goal, not saved yet'], 'a refused goal is named');
  // A space after the saved goal is no draft, and a goal saved after another chat was opened is none either.
  await goal.press('Escape');
  await goal.fill('Ship 0.2 '); await goal.press('Enter');
  assert.equal(await goal.inputValue(), 'Ship 0.2');
  assert.deepEqual(await updateNames(page), [], 'only a space more: nothing to save');
  await page.evaluate(() => { window.goalHold = new Promise(r => { window.goalGo = r; }); });
  await goal.fill('Ship 0.6'); await goal.press('Enter');
  await page.waitForFunction(() => window.goals.at(-1) === 'Ship 0.6');
  await page.locator('[data-slot="sidebar-thread"]', { hasText: 'Deploy check' }).click();
  await page.waitForFunction(() => document.querySelector('[data-slot="goal-line"] input')?.value === 'Draft for this chat');
  assert.deepEqual(await updateNames(page), ['a chat\'s goal, not saved yet'], 'its save has no answer yet');
  await page.evaluate(() => { window.goalGo(); }); await page.waitForTimeout(200);
  assert.deepEqual(await updateNames(page), [], 'saved with another chat open');
  assert.deepEqual(errors, []);
});

// /next's agent goal line (the old screen's data-goal, server setGoal): not met yet with the agent's checks and its last
// check, Set again and Clear while active; another state shows instead, without Set again; a refused press says why.
test('/next: the agent\'s goal shows its checks and last check, Set again and Clear go to the agent, and a refusal is said', { timeout: 60000 }, async (t) => {
  const { server, browser } = await openDist(t);
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  const goals = { [LIST[0].id]: { objective: 'ship the goal line', status: 'active', iterations: 2, lastReason: 'one test still fails' }, [LIST[1].id]: { objective: 'tidy up', status: 'paused' } };
  await page.addInitScript(({ LIST, HISTORY }) => {
    window.acts = [];
    window.p9 = { chat: async (action, body) => {
      if (action === 'list') return { status: 200, body: { conversations: LIST, lists: {} } };
      if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: 'P9 · Event Horizon', folder: '/w' }] } };
      if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: 8 } };
      if (action === 'events' && body.only) return { status: 200, body: { events: HISTORY.filter(e => body.only.includes(e.conversation)), cursor: 8 } };
      if (action === 'goal') { window.acts.push(body); return body.action === 'set' ? { status: 200, body: {} } : { status: 409, body: { error: 'turn-running' } }; }
      return new Promise(() => {});
    } };
  }, { LIST: LIST.map(c => ({ ...c, goal: goals[c.id] })), HISTORY });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  const line = page.locator('[data-slot="agent-goal"]');
  await line.waitFor({ timeout: 15000 });
  assert.equal(await line.locator('[data-slot="goal-state"]').innerText(), 'not met yet · 2 checks');
  assert.equal(await line.locator('[data-slot="goal-state"]').getAttribute('title'), 'Last check: one test still fails');
  assert.deepEqual(await line.getByRole('button').evaluateAll(bs => bs.map(b => b.title)), ["A restart drops the agent's goal: send it to the agent again", 'Clear the goal, here and in the agent']);
  if (!process.env.GITHUB_ACTIONS) { await page.waitForTimeout(400); console.log('P9_SHOT next-agent-goal ' + (await page.screenshot()).toString('base64')); }
  await line.getByRole('button', { name: 'Set again' }).click();
  await line.getByRole('button', { name: 'Clear the goal' }).click();
  await page.getByText('Goal not cleared (turn-running)').waitFor({ timeout: 5000 });
  assert.deepEqual(await page.evaluate(() => window.acts.map(({ id, action }) => ({ id, action }))), [{ id: LIST[0].id, action: 'set' }, { id: LIST[0].id, action: 'clear' }], 'each press goes to the agent for the open chat');
  // A later press that works takes the refusal away.
  await line.getByRole('button', { name: 'Set again' }).click();
  await page.getByText('Goal not cleared (turn-running)').waitFor({ state: 'detached', timeout: 5000 });
  // On a phone's width the state and buttons go under the bar rather than squeeze it.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForFunction(() => { const b = document.querySelector('[data-slot="goal-bar"]').getBoundingClientRect(), g = document.querySelector('[data-slot="agent-goal"]').getBoundingClientRect(); return g.top >= b.bottom; });
  if (!process.env.GITHUB_ACTIONS) { await page.waitForTimeout(400); console.log('P9_SHOT next-agent-goal-narrow ' + (await page.screenshot()).toString('base64')); }
  await page.setViewportSize({ width: 1440, height: 900 });
  // A paused goal shows its state, with Clear only.
  await page.locator('[data-slot="sidebar-thread"]', { hasText: 'Old chat' }).click();
  await page.waitForFunction(() => document.querySelector('[data-slot="goal-state"]')?.textContent === 'paused');
  assert.deepEqual(await line.getByRole('button').evaluateAll(bs => bs.map(b => b.getAttribute('aria-label') ?? b.textContent)), ['Clear the goal']);
  assert.deepEqual(errors, []);
});

// /next's chats list, as the old panel's rows: an unread or failed mark, Stop on a row whose turn runs, more than three
// workers folded under a Show N workers row, project jumps in Ctrl K and the top bar's who-is-working line.
test('/next: rows show unread and failed marks and a Stop, big worker families fold, Ctrl K jumps to projects, the top bar says who works', { timeout: 60000 }, async (t) => {
  const { server, browser } = await openDist(t);
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  const W = [1, 2, 3, 4, 5].map(n => `7777777${n}-7777-4777-8777-777777777777`);
  const list = [{ ...LIST[0], state: 'turn', turnAt: T0 }, ...LIST.slice(1),
    ...W.map((id, i) => ({ id, provider: 'codex', title: `Worker ${i + 1}`, folder: '/w', project: 'p1', created: T0, used: T0 - i, state: 'stopped', parent: LIST[0].id })),
    // A lead whose four workers include a pinned one: that group stays open too, right under its lead.
    { id: '55555550-5555-4555-8555-555555555555', provider: 'claude', title: 'Pinned lead', folder: '/w', project: 'p1', created: T0, used: T0 - 50, state: 'stopped' },
    ...[1, 2, 3, 4].map(n => ({ id: `5555555${n}-5555-4555-8555-555555555555`, provider: 'codex', title: `Runner ${n}`, folder: '/w', project: 'p1', created: T0, used: T0 - 50 - n, state: 'stopped', parent: '55555550-5555-4555-8555-555555555555', ...(n === 3 && { pinned: true }) })),
    // Old chat's four workers, one waiting on you: that group stays open.
    ...[1, 2, 3, 4].map(n => ({ id: `6666666${n}-6666-4666-8666-666666666666`, provider: 'codex', title: `Helper ${n}`, folder: '/w', project: 'p1', created: T0, used: T0 - 9 - n, state: 'stopped', parent: LIST[1].id, ...(n === 1 && { state: 'idle', waiting: true }) })),
    // Past the cut: a lead whose first worker is running (the whole family shows, lead first), then a plain chat (cut).
    { id: '44444440-4444-4444-8444-444444444444', provider: 'claude', title: 'Late lead', folder: '/w', project: null, created: T0 - 9.1e6, used: T0 - 9.1e6, state: 'stopped' },
    ...[1, 2].map(n => ({ id: `4444444${n}-4444-4444-8444-444444444444`, provider: 'codex', title: `Late ${n}`, folder: '/w', project: null, created: T0 - 9.1e6, used: T0 - 9.1e6 - n, state: n === 1 ? 'turn' : 'stopped', turnAt: T0, parent: '44444440-4444-4444-8444-444444444444' })),
    { id: '33333330-3333-4333-8333-333333333333', provider: 'claude', title: 'Plain old chat', folder: '/w', project: null, created: T0 - 9.2e6, used: T0 - 9.2e6, state: 'stopped' }];
  await page.addInitScript(({ LIST, HISTORY, unseen }) => {
    localStorage.setItem('p9-unseen', JSON.stringify(unseen));
    window.acts = [];
    window.p9 = { chat: async (action, body) => {
      if (action === 'list') return { status: 200, body: { conversations: LIST, lists: {} } };
      if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: 'P9 · Event Horizon', folder: '/w' }] } };
      if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: 8 } };
      if (action === 'events' && body.only) return { status: 200, body: { events: HISTORY.filter(e => body.only.includes(e.conversation)), cursor: 8 } };
      if (action === 'cancel') { window.acts.push([action, body.id]); return { status: 200, body: {} }; }
      return new Promise(() => {});
    } };
  }, { LIST: list, HISTORY: HISTORY.slice(0, -1), unseen: { [LIST[1].id]: 'failed', [W[0]]: 'done', '66666661-6666-4666-8666-666666666666': 'failed' } }); // A's turn has not ended
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  const row = name => page.locator('[data-slot="sidebar-thread"]', { has: page.locator('[data-slot="thread-title"]', { hasText: new RegExp(`^${name}$`) }) });
  await row('Old chat').locator('[data-slot="thread-unseen"]').waitFor({ timeout: 15000 });
  assert.equal(await row('Old chat').locator('[data-slot="thread-unseen"]').getAttribute('aria-label'), 'Failed');
  // The top bar: one waits on you, which outranks the one working.
  const ind = page.locator('[data-slot="agent-ind"]');
  await ind.waitFor();
  assert.deepEqual([await ind.getAttribute('data-state'), await ind.innerText()], ['waiting', 'An agent waits on you']);
  // A group holding a chat that waits on you stays open, and its button says why instead of folding it.
  const held = row('Old chat').locator('[data-slot="thread-workers"]');
  assert.deepEqual([await held.innerText(), await held.getAttribute('aria-disabled'), await held.getAttribute('title')],
    ['Hide 4 workers', 'true', 'Stays open: a worker here is on screen, pinned or waiting on you']);
  await held.dispatchEvent('click'); // a press does nothing (Playwright will not press an aria-disabled button)
  // The list shows 10 rows, then Show N more; a group the cut falls in shows whole, the cut comes after it.
  assert.equal(await row('Helper 4').count(), 1, 'still open');
  const titles0 = await page.locator('[data-slot="sidebar-thread"] [data-slot="thread-title"]').allInnerTexts();
  assert.deepEqual(titles0.slice(-8), ['Old chat', 'Helper 1', 'Helper 2', 'Helper 3', 'Helper 4', 'Late lead', 'Late 1', 'Late 2'], titles0.join(' | '));
  assert.match(await page.locator('[data-slot="sidebar-show-more"]').innerText(), /\b1\b/, 'the plain chat past the cut is not the one left under it');
  assert.equal(await row('Helper 1').locator('[data-slot="thread-unseen"]').count(), 0, 'no mark while it waits on you');
  // A pinned worker holds its group open the same way, and is listed first in its group under its lead, not on its own at the top.
  const pinnedFold = row('Pinned lead').locator('[data-slot="thread-workers"]');
  assert.deepEqual([await pinnedFold.innerText(), await pinnedFold.getAttribute('aria-disabled')], ['Hide 4 workers', 'true']);
  const titles = await page.locator('[data-slot="sidebar-thread"] [data-slot="thread-title"]').allInnerTexts();
  assert.deepEqual(titles.slice(titles.indexOf('Pinned lead'), titles.indexOf('Pinned lead') + 5), ['Pinned lead', 'Runner 3', 'Runner 1', 'Runner 2', 'Runner 4'], titles.join(' | '));
  // Five workers start folded under the chat that started them.
  const fold = row('Deploy check').locator('[data-slot="thread-workers"]');
  assert.equal(await fold.innerText(), 'Show 5 workers');
  assert.equal(await row('Worker 1').count(), 0, 'folded away');
  await fold.click();
  await row('Worker 5').waitFor();
  assert.equal(await fold.innerText(), 'Hide 5 workers');
  assert.equal(await row('Worker 1').locator('[data-slot="thread-unseen"]').getAttribute('aria-label'), 'Finished, not read yet');
  if (!process.env.GITHUB_ACTIONS) { await row('Deploy check').hover(); await page.waitForTimeout(300); console.log('P9_SHOT next-chats-list ' + (await page.screenshot()).toString('base64')); }
  // Stop on the running row stops that chat.
  const stop = row('Deploy check').locator('[data-slot="thread-stop"]');
  assert.equal(await stop.getAttribute('aria-label'), 'Stop Deploy check');
  await stop.click();
  await page.waitForFunction(() => window.acts.length === 1);
  assert.deepEqual(await page.evaluate(() => window.acts), [['cancel', LIST[0].id]]);
  assert.equal(await row('Old chat').locator('[data-slot="thread-stop"]').count(), 0, 'no Stop where no turn runs');
  await fold.click();
  await row('Worker 1').waitFor({ state: 'detached' });
  // Ctrl K: a typed name finds the project too, and it opens its page.
  const box = page.getByRole('combobox', { name: 'Search commands and chats' });
  await page.keyboard.press('Control+KeyK');
  await box.fill('event');
  const proj = page.locator('[data-slot="command-item"]', { has: page.locator('span.truncate', { hasText: /^P9 · Event Horizon$/ }) });
  assert.equal(await proj.locator('[data-slot="command-shortcut"]').innerText(), 'Project');
  await proj.click();
  await page.locator('[data-slot="project-page"]').waitFor({ timeout: 5000 });
  await page.keyboard.press('Control+KeyK');
  await box.waitFor();
  assert.deepEqual(await page.locator('[data-slot="command-shortcut"]').allInnerTexts().then(h => h.filter(x => x === 'Project')), [], 'no project rows with nothing typed');
  assert.deepEqual(errors, []);
});

// /next's live preview. Open preview on run and a row's Open preview button open it, as a tab of the side panel, or as a card where
// there is no room for that; it asks the desktop's
// view (window.p9.preview, a stand-in here; the real view is test/macro-preview.test.mjs) to lie over its area, steps the
// view aside while a dialog is open or another tab is in front, says the old refusal words, and ends the view when closed.
test('/next: a live preview is a full-height tab with the desktop view over its area, hidden under a dialog, a toast, another tab or another chat, says why it was refused, ends on close; a card in a narrow window', { timeout: 90000 }, async (t) => {
  const { server, browser } = await openDist(t);
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(({ LIST, HISTORY }) => {
    const list = [{ id: 'm-serve', rev: 'r1', name: 'Serve', kind: 'command', command: 'pnpm dev', url: 'http://127.0.0.1:5173/', openPreview: true },
      { id: 'm-docs', rev: 'r1', name: 'Docs', kind: 'command', command: 'pnpm docs', url: 'http://localhost:9000/' },
      { id: 'm-lint', rev: 'r1', name: 'Lint', kind: 'command', command: 'pnpm lint' }];
    window.asks = []; window.links = []; window.macros = list;
    // The desktop's part (preview-ipc.mjs): it loads the page when asked to, or for an address that is not the live one.
    let held = null; window.loads = [];
    window.p9 = { openLink: async (u) => { window.links.push(u); return true; }, preview: async (p) => {
        window.asks.push(p);
        if (p.url === null) held = null;
        if (p.visible && (p.reload || p.url !== held)) { held = p.url; window.loads.push(p.url); }
        if (p.visible && p.url.includes(':9000')) { held = null; return { error: 'preview-port-refused' }; }
        return { ok: true };
      },
      chat: async (action, body) => {
        if (action === 'list') return { status: 200, body: { conversations: LIST, lists: {} } };
        if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: 'P9 · Event Horizon', folder: '/w' }] } };
        if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: 8 } };
        if (action === 'events' && !body.only && !window.push) return new Promise(done => { window.push = e => { window.push = null; done({ status: 200, body: { events: [e], cursor: e.cursor ?? 9 } }); }; });
        if (action === 'events' && body.only) return { status: 200, body: { events: HISTORY.filter(e => body.only.includes(e.conversation)), cursor: 8 } };
        if (action === 'macros') return { status: 200, body: { macros: list } };
        if (action === 'macroRuns') return { status: 200, body: { runs: [] } };
        if (action === 'chatFolder') return { status: 200, body: { folder: '/w', branch: 'main', cursor: 8 } };
        if (action === 'gitStatus') return { status: 200, body: { branch: 'main', ahead: 0, behind: 0, files: [] } };
        if (action === 'runMacro') await window.starting;
        if (action === 'runMacro') return { status: 201, body: { run: { id: 'r1', macro: body.macro, state: 'running', started: Date.now() } } };
        return new Promise(() => {});
      } };
  }, { LIST, HISTORY });
  // Not by a loopback name or number the page knows, as in the desktop app, whose page is p9://app.
  await page.goto(`http://app.localhost:${server.address().port}/next/`);
  const side = page.locator('[data-slot="side-panel"]'), panel = side.locator('[data-slot="preview-tab"]'), area = panel.locator('[data-slot="preview-area"]');
  const last = () => page.evaluate(() => window.asks.at(-1));
  const ended = () => page.waitForFunction(() => window.asks.at(-1)?.url === null);
  const cards = async () => { await side.getByRole('button', { name: 'Show the side cards' }).click(); await page.locator('[data-macro-id="m-serve"]').waitFor(); };
  await page.locator('[data-macro-id="m-lint"]').waitFor({ timeout: 15000 });
  assert.equal(await page.locator('[data-macro-id="m-lint"] [data-slot="macro-preview"]').count(), 0, 'a macro with no preview address has no Open preview');
  // Open preview on run: the run starts, then the tab opens and the view is asked to load over the area.
  await page.locator('[data-macro-id="m-serve"] button').first().click();
  await side.getByRole('tab', { name: 'Serve', selected: true }).waitFor();
  await panel.getByText('http://127.0.0.1:5173/').waitFor();
  await page.waitForFunction(() => window.asks.some(a => a.visible && a.reload));
  await page.waitForTimeout(400);
  const over = (b) => ({ visible: true, url: 'http://127.0.0.1:5173/', macro: true, x: Math.round(b.x), y: Math.round(b.y), width: Math.round(b.width), height: Math.round(b.height) });
  const placed = async (what) => { const a = await page.evaluate(() => window.asks.findLast(x => x.visible)); delete a.reload; assert.deepEqual(a, over(await area.boundingBox()), what); };
  await placed('the view lies exactly over the area');
  const loads = () => page.evaluate(() => window.loads.filter(u => u === 'http://127.0.0.1:5173/').length);
  const chat = (title) => page.locator('[data-slot="sidebar-thread"]', { hasText: title }).click();
  const hidden = () => page.waitForFunction(() => window.asks.at(-1)?.visible === false);
  const back = () => page.waitForFunction(() => window.asks.at(-1)?.visible === true);
  assert.equal(await loads(), 1, 'and loads the page once');
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.waitForTimeout(400);
  await placed('the view follows the area in a taller window');
  const box = await area.boundingBox();
  assert.ok(box.height >= 750, 'the full height of the panel: ' + box.height);
  assert.ok(box.y + box.height <= 1000 && box.x + box.width <= 1440, 'the view stays inside the window: ' + JSON.stringify(box));
  if (!process.env.GITHUB_ACTIONS) for (const scheme of ['dark', 'light']) {
    await page.evaluate(d => document.documentElement.classList.toggle('dark', d), scheme === 'dark'); await page.waitForTimeout(400);
    console.log('P9_SHOT preview-tab-' + scheme + ' ' + (await page.screenshot()).toString('base64'));
  }
  await page.evaluate(() => document.documentElement.classList.add('dark'));
  // A dialog or a menu over the page: the view steps aside, and comes back (without loading again) once it closes.
  await page.keyboard.press('Control+k');
  await page.waitForFunction(() => window.asks.at(-1)?.visible === false);
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => window.asks.at(-1)?.visible === true);
  assert.equal((await last()).reload, undefined, 'coming back only places the view');
  // The panel dragged wider: the view is out of the pointer's way until the drag ends, then lies over the new area.
  const grip = await page.getByRole('separator', { name: 'Resize side panel' }).boundingBox();
  await page.mouse.move(grip.x + grip.width / 2, grip.y + 300); await page.mouse.down(); await page.mouse.move(grip.x - 60, grip.y + 300, { steps: 4 });
  await page.waitForFunction(() => window.asks.at(-1)?.visible === false);
  await page.mouse.up();
  await page.waitForFunction(() => window.asks.at(-1)?.visible === true);
  await page.mouse.move(400, 300);
  await page.waitForTimeout(400);
  await placed('the view follows the area in a wider panel');
  assert.ok((await area.boundingBox()).width > box.width + 30, 'the panel is wider');
  assert.equal(await loads(), 1, 'none of it loaded the page again');
  // A toast that slides in over the view changes nothing on the page as it lands, so the view steps aside when its
  // animation or transition ends, and comes back once the toast goes.
  for (const how of ['animation', 'transition']) {
    await page.evaluate(({ how, b }) => {
      const s = document.createElement('style'); s.id = 'slide-css';
      s.textContent = '@keyframes slide-in { from { transform: translateY(2000px) } to { transform: none } }';
      const t = document.createElement('div'); t.dataset.slot = 'toast'; t.id = 'slider';
      t.style.cssText = `position:fixed;left:${b.x + 20}px;top:${b.y + 20}px;width:120px;height:40px;transform:translateY(2000px)`;
      if (how === 'animation') t.style.animation = 'slide-in 300ms 150ms both';
      else t.style.transition = 'transform 300ms';
      document.head.append(s); document.body.append(t);
      if (how === 'transition') setTimeout(() => { t.style.transform = 'none'; }, 150);
      else t.style.transform = 'none';
    }, { how, b: box });
    await page.waitForFunction(() => window.asks.at(-1)?.visible === false, null, { timeout: 4000 }).catch(() => assert.fail(how + ': the view steps aside once the toast lands over it'));
    await page.evaluate(() => { document.getElementById('slider').remove(); document.getElementById('slide-css').remove(); });
    await page.waitForFunction(() => window.asks.at(-1)?.visible === true);
  }
  await panel.getByRole('button', { name: 'Reload' }).click();
  await page.waitForFunction(() => window.asks.filter(a => a.url === 'http://127.0.0.1:5173/' && a.reload).length === 2);
  await panel.getByRole('button', { name: 'Open in browser' }).click();
  await page.waitForFunction(() => window.links.length === 1);
  assert.deepEqual(await page.evaluate(() => window.links), ['http://127.0.0.1:5173/']);
  // Another tab, chat or the cards in front only hides the page: back in front it is as it was left, never loaded again.
  assert.equal(await loads(), 2);
  await side.getByRole('button', { name: 'Open in a new tab' }).click();
  await page.getByRole('menuitem', { name: 'Files' }).click();
  await hidden();
  assert.equal(await panel.count(), 0);
  await side.getByRole('tab', { name: 'Serve' }).click();
  await back();
  await chat('Old chat'); await hidden();
  await side.waitFor({ state: 'detached' });
  await chat('Deploy check'); await panel.waitFor(); await back();
  await cards(); await hidden();
  await page.getByRole('button', { name: 'Toggle side panel' }).click(); await back();
  await page.waitForTimeout(400);
  assert.equal(await loads(), 2, 'shown again, not loaded again');
  assert.equal(await page.evaluate(() => window.asks.filter(a => a.url === null).length), 0, 'and never ended');
  // Opening the same page from its row goes to its tab and loads it again.
  await cards();
  await page.locator('[data-macro-id="m-serve"] [data-slot="macro-preview"]').click();
  await page.waitForFunction(() => window.loads.length === 3);
  assert.equal(await side.getByRole('tab', { name: 'Serve' }).count(), 1, 'one tab for one macro');
  // A notice stands beside the panel, clear of the page and the message box: the page stays.
  await page.evaluate(e => window.push(e), ev(9, A, 'macro', { run: { id: 'r0', macro: 'm-lint', name: 'Lint', state: 'failed', code: 2 } }));
  const notice = page.locator('[data-slot="toast"]', { hasText: 'Lint failed with exit code 2' });
  await notice.waitFor(); await page.waitForTimeout(700);
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT preview-notice ' + (await page.screenshot()).toString('base64'));
  const n = await notice.boundingBox(), from = await side.boundingBox(), dock = await page.getByRole('button', { name: 'Send' }).first().boundingBox();
  assert.ok(n.x + n.width <= from.x, 'the notice is beside the panel: ' + JSON.stringify([n, from]));
  assert.ok(n.y + n.height <= dock.y || n.x + n.width <= dock.x, 'and clear of Send: ' + JSON.stringify([n, dock]));
  assert.equal((await last()).visible, true, 'the page stays under no notice');
  // A run that answers after the user went to another chat: its tab is in its own chat.
  await page.waitForFunction(() => window.push);
  await page.evaluate(e => window.push(e), ev(10, A, 'macro', { run: { id: 'r1', macro: 'm-serve', name: 'Serve', state: 'stopped' } }));
  await page.waitForFunction(() => window.push); // its first run has ended, so the click below starts another
  await page.evaluate(() => { window.starting = new Promise(go => { window.started = go; }); });
  await side.getByRole('tab', { name: 'Serve' }).press('Delete'); await ended();
  await cards();
  await page.locator('[data-macro-id="m-serve"] button').first().click();
  await chat('Old chat');
  // Its address was changed meanwhile: the tab opens the one it has now.
  await page.evaluate(() => { window.macros[0] = { ...window.macros[0], url: 'http://127.0.0.1:5173/new' }; window.started(); });
  await page.waitForTimeout(500);
  assert.equal(await side.count(), 0, 'no tab in the chat the user went to');
  await chat('Deploy check');
  await side.getByRole('tab', { name: 'Serve', selected: true }).waitFor();
  await panel.getByText('http://127.0.0.1:5173/new').waitFor();
  await page.waitForFunction(() => window.loads.at(-1) === 'http://127.0.0.1:5173/new');
  assert.equal(await side.getByRole('tab', { name: 'Serve' }).count(), 1);
  // The new address is the one kept, so a window reload never loads the old one first.
  await page.waitForFunction(() => JSON.parse(localStorage.getItem('p9-next-tabs')).some(([, v]) => v.tabs.some(t => t.id === 'preview:m-serve' && t.path === 'http://127.0.0.1:5173/new')));
  // The window loaded again: the tab in front is still there, and loads its page once.
  await page.reload();
  await side.getByRole('tab', { name: 'Serve', selected: true }).waitFor({ timeout: 15000 });
  await page.waitForFunction(() => window.loads.length > 0);
  await page.waitForTimeout(400);
  assert.equal(await loads(), 1, 'loaded once after the window reload');
  // Another address has its own tab; the desktop's refusal shows the old screen's words and hides the view.
  await cards();
  await page.locator('[data-macro-id="m-docs"] [data-slot="macro-preview"]').click();
  await side.getByRole('tab', { name: 'Docs', selected: true }).waitFor();
  await area.getByText(/^The P9 there does not open this address\. Either the port is one of P9's own, or that P9 is older/).waitFor();
  assert.ok(await page.evaluate(() => window.asks.some(a => a.url === 'http://localhost:9000/' && a.reload)), 'the new address is loaded');
  assert.equal((await last()).visible, false, 'a refused page leaves no view over the panel');
  await side.getByRole('tab', { name: 'Docs' }).press('Delete');
  await side.getByRole('tab', { name: 'Serve', selected: true }).waitFor();
  await back(); // its page loads again: the other address took its place
  assert.equal(await loads(), 2);
  await side.getByRole('tab', { name: 'Serve' }).press('Delete');
  await ended();
  // No room for the side panel: the card, at the top of the stack, so a stack scrolled down to its last macro comes up to show it.
  await page.setViewportSize({ width: 900, height: 420 });
  await page.waitForTimeout(400);
  const toggle = page.getByRole('button', { name: 'Toggle side cards' });
  if (await toggle.getAttribute('aria-pressed') !== 'true') await toggle.click();
  const scrolled = () => page.evaluate(() => Math.round(document.querySelector('[data-slot="right-panel-stack"]').parentElement.scrollTop));
  await page.waitForFunction(() => { const box = document.querySelector('[data-slot="right-panel-stack"]')?.parentElement; return box && box.scrollHeight - box.clientHeight > 40; }, null, { timeout: 5000 });
  await page.evaluate(() => { const box = document.querySelector('[data-slot="right-panel-stack"]').parentElement; box.scrollTop += document.querySelector('[data-macro-id="m-serve"]').getBoundingClientRect().top - box.getBoundingClientRect().top - 40; });
  await page.waitForTimeout(200);
  assert.ok(await scrolled() > 40, 'the cards are scrolled: ' + await scrolled());
  await page.locator('[data-macro-id="m-serve"] [data-slot="macro-preview"]').click();
  const card = page.locator('[data-slot="preview-panel"]');
  await card.getByText('Preview · Serve').waitFor();
  assert.equal(await side.count(), 0);
  await page.waitForTimeout(400);
  assert.equal(await scrolled(), 0, 'the stack comes up to show it');
  assert.ok(await card.evaluate((el) => { const r = el.getBoundingClientRect(); return r.top >= 0 && r.top < innerHeight / 2; }), 'the card is in view');
  await page.waitForFunction(() => window.asks.at(-1)?.visible === true);
  await card.getByRole('button', { name: 'Close Preview · Serve' }).click();
  await card.waitFor({ state: 'detached' });
  await ended();
  assert.deepEqual(errors, []);
});

// A reply long enough to scroll the thread.
test('/next: Dev Focus lays the editor view over its area, steps aside under a dialog, stills it under a menu, goes files-only beside the chat, docks a terminal', { timeout: 90000 }, async (t) => {
  const { server, browser } = await openDist(t);
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(({ LIST, HISTORY }) => {
    window.asks = []; window.term = []; window.files = { tabs: 1, list: 260, rest: 48 };
    const still = 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"><rect width="8" height="8" fill="gray"/></svg>');
    window.p9 = {
      devView: async (a) => { window.asks.push(a); return { ok: true, files: window.files }; },
      devStill: async () => { window.stills = (window.stills || 0) + 1; return still; },
      onDevFiles: (cb) => { window.sayFiles = (f) => { window.files = f; cb(f); }; },
      onFocus: (cb) => { window.focusKey = cb; },
      onToChat: (cb) => { window.toChat = cb; },
      openLink: async () => true,
      // lists: how many more list calls are answered before they fail; made: the terminal this stand-in started.
      terminal: async (action) => { window.term.push(action); await window.slow;
        if (action === 'list') return window.lists !== undefined && window.lists-- <= 0 ? { status: 503, body: {} } : { status: 200, body: { terminals: window.shells ?? window.made ?? [{ id: 'old', state: 'exited' }] } };
        window.made = [{ id: 'tm1', state: 'running', created: Date.now() }]; return { status: 201, body: { terminal: 'tm1' } }; },
      terminalOpen: async (id) => { window.term.push('open ' + id); setTimeout(() => { window.relay('s1', { open: true }); window.relay('s1', { text: '{"lease":"0123456789abcdef"}' }); }, 50); return 's1'; },
      terminalSend: () => {}, terminalClose: (serial) => window.term.push('close ' + serial),
      onTerminal: (cb) => { window.relay = cb; },
      chat: async (action, body) => {
        if (action === 'list') return { status: 200, body: { conversations: LIST, lists: {} } };
        if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: 'P9 · Event Horizon', folder: '/w' }] } };
        if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: 8 } };
        if (action === 'events' && body.only) return { status: 200, body: { events: HISTORY.filter(e => body.only.includes(e.conversation)), cursor: 8 } };
        if (action === 'macros') return { status: 200, body: { macros: [] } };
        if (action === 'macroRuns') return { status: 200, body: { runs: [] } };
        if (action === 'chatFolder') return { status: 200, body: { folder: '/w', branch: 'main', cursor: 8 } };
        if (action === 'gitStatus') return { status: 200, body: { root: '/w', branch: 'main', isDefault: true, defaultBranch: 'main', head: 'abc1234', remote: 'origin', upstream: 'origin/main', upRemote: 'origin', upBranch: 'main', ahead: 0, behind: 1, stamp: 's1', files: [] } };
        if (action === 'archiveChat' || action === 'deleteChat') return { status: 200, body: {} };
        if (action === 'gitAct') return { status: 409, body: { error: 'step-failed', step: 'pull', output: 'not possible to fast-forward' } };
        return new Promise(() => {});
      } };
  }, { LIST, HISTORY: LONG });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  await page.locator('[data-slot="sidebar-thread"]', { hasText: 'Deploy check' }).waitFor({ timeout: 15000 });
  const pane = page.locator('[data-slot="dev-focus"]'), area = page.locator('[data-slot="dev-area"]');
  const last = () => page.evaluate(() => window.asks.at(-1));
  // Where the view should be: over the area.
  const want = () => page.evaluate(() => {
    const r = document.querySelector('[data-slot="dev-area"]').getBoundingClientRect();
    return { x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height) };
  });
  await page.getByRole('group', { name: 'Focus mode' }).getByRole('button', { name: 'Dev' }).click();
  // Dev opens with the chats sidebar closed; its button opens it there (the menu below is on a sidebar row).
  await page.getByRole('button', { name: 'Chats sidebar', pressed: false }).click();
  await page.locator('[data-slot="next-sidebar-surface"]').waitFor();
  await page.getByRole('button', { name: 'Toggle side cards' }).click(); // the cards too, closed in Dev at first
  await pane.waitFor();
  await page.waitForFunction(() => window.asks.some(a => a.visible));
  // The side cards float beside the editor, as in Chat, and the view keeps clear of their column.
  const column = page.locator('[data-slot="right-panel-column"]');
  if (!(await column.count())) await page.getByRole('button', { name: 'Toggle side cards' }).click();
  await column.waitFor();
  assert.equal(await page.locator('[data-slot="chat-main"]').isVisible(), false, 'the chat is off beside the editor until turned on');
  assert.equal(await page.locator('[data-slot="chat-dock"]').count(), 0);
  const placed = await want();
  assert.ok(placed.width > 600 && placed.height > 600, 'the editor gets the stage: ' + JSON.stringify(placed));
  await page.waitForFunction((w) => { const a = window.asks.at(-1); return a.visible && a.x === w.x && a.y === w.y && a.width === w.width && a.height === w.height; }, placed);
  assert.equal((await last()).only, false, 'a tab is open: the whole editor');
  // The cards float over the stage's right edge; the pane (its buttons, the view) keeps clear of them.
  const card = await column.locator('[data-slot="panel-header"]').first().boundingBox();
  assert.ok(placed.x + placed.width <= card.x - 8, 'the view ends left of the cards: ' + JSON.stringify([placed, card]));
  const buttons = await pane.getByRole('button', { name: 'Terminal' }).boundingBox();
  assert.ok(buttons.x + buttons.width <= card.x, 'the pane\'s buttons are not under the cards');
  // A notice is not a dialog: the editor stays, or a still takes its place where the notice reaches over it; never a blank.
  const asked = await page.evaluate(() => window.asks.length);
  await column.locator('[data-slot="git-go"]').filter({ hasText: 'Pull' }).click();
  await page.locator('[data-slot="toast"]').waitFor();
  await page.waitForTimeout(700); // its entry animation
  const reachesIt = await page.evaluate(() => { const a = document.querySelector('[data-slot="dev-area"]').getBoundingClientRect(), p = document.querySelector('[data-slot="toast"]').getBoundingClientRect(); return p.right > a.left && p.left < a.right && p.bottom > a.top && p.top < a.bottom; });
  if (reachesIt) await page.locator('[data-slot="dev-still"]').waitFor();
  else assert.ok(await page.evaluate((n) => window.asks.slice(n).every(a => a.visible), asked), 'a notice beside the editor leaves it up');
  await page.locator('[data-slot="toast-close"]').click();
  await page.locator('[data-slot="toast"]').waitFor({ state: 'detached' });
  await page.waitForFunction(() => window.asks.at(-1)?.visible === true && !document.querySelector('[data-slot="dev-still"]'));
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT dev-focus ' + (await page.screenshot()).toString('base64'));
  // A dialog over the page: the view steps aside, and comes back once it closes.
  await page.keyboard.press('Control+k');
  await page.locator('[role="dialog"]').first().waitFor();
  await page.waitForFunction(() => window.asks.at(-1)?.visible === false);
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => window.asks.at(-1)?.visible === true);
  // A menu reaching over it: a still of the editor takes the view's place while it is open.
  const thread = page.locator('[data-slot="sidebar-thread"]', { hasText: 'Deploy check' });
  await thread.hover();
  await page.getByRole('button', { name: 'More for Deploy check' }).click();
  const menu = page.getByRole('menu');
  await menu.waitFor();
  const menuBox = await menu.boundingBox();
  if (menuBox.x + menuBox.width > placed.x) {
    await page.locator('[data-slot="dev-still"]').waitFor();
    await page.waitForFunction(() => window.asks.at(-1)?.visible === false);
    const stillBox = await page.locator('[data-slot="dev-still"]').boundingBox();
    assert.deepEqual([stillBox.x, stillBox.y, stillBox.width, stillBox.height].map(Math.round), [placed.x, placed.y, placed.width, placed.height], 'the still lies where the view was');
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => window.asks.at(-1)?.visible === true);
    await page.locator('[data-slot="dev-still"]').waitFor({ state: 'detached' });
    assert.equal((await last()).focus, false, 'shown again, the view leaves the keys with the page');
    assert.equal((await page.evaluate(() => window.asks.find(a => a.visible))).focus, undefined, 'shown first, the editor takes the keys');
  } else assert.fail('the row menu should reach over the editor: ' + JSON.stringify(menuBox));
  // A dialog opened from that menu: the menu goes as the dialog comes, and the view stays aside under it.
  await thread.hover();
  await page.getByRole('button', { name: 'More for Deploy check' }).click();
  await page.locator('[data-slot="dev-still"]').waitFor();
  const renaming = await page.evaluate(() => window.asks.length);
  await page.getByRole('menuitem', { name: 'Rename…' }).click();
  await page.getByRole('dialog', { name: 'Rename chat' }).waitFor();
  await page.waitForTimeout(300);
  assert.ok(await page.evaluate((n) => window.asks.slice(n).every(a => !a.visible), renaming), 'the editor never comes up over the dialog');
  assert.equal((await last()).visible, false);
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => window.asks.at(-1)?.visible === true);
  // A still that comes back after its menu closed is dropped: the editor is shown, not a stale picture.
  await page.evaluate(() => { const was = window.p9.devStill; window.p9.devStill = () => new Promise(r => setTimeout(() => r(was()), 300)); });
  await thread.hover();
  await page.getByRole('button', { name: 'More for Deploy check' }).click();
  await menu.waitFor();
  await page.keyboard.press('Escape');
  await menu.waitFor({ state: 'detached' });
  const closed = await page.evaluate(() => window.asks.length);
  await page.waitForTimeout(600);
  assert.ok(await page.evaluate((n) => window.asks.slice(n).every(a => a.visible), closed), 'the late still does not take the editor down');
  assert.equal(await page.locator('[data-slot="dev-still"]').count(), 0);
  // A chat's row note (Archived, with its Undo) reaching over the editor takes the still, as a notice does. The cards are
  // closed here, so the editor reaches the stage's right edge, where the note is.
  await page.getByRole('button', { name: 'Toggle side cards' }).click();
  await column.waitFor({ state: 'detached' });
  const oldRow = page.locator('[data-slot="sidebar-thread"]', { hasText: 'Old chat' });
  await oldRow.hover();
  await page.getByRole('button', { name: 'More for Old chat' }).click();
  await page.getByRole('menuitem', { name: 'Archive' }).click();
  const note = page.locator('[data-slot="row-note"]');
  await note.waitFor();
  await menu.waitFor({ state: 'detached' });
  await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
  assert.ok(await page.evaluate(() => { const a = document.querySelector('[data-slot="dev-area"]').getBoundingClientRect(), p = document.querySelector('[data-slot="row-note"]').getBoundingClientRect(); return p.right > a.left && p.left < a.right && p.bottom > a.top && p.top < a.bottom; }), 'the note reaches over the editor');
  await page.locator('[data-slot="dev-still"]').waitFor({ timeout: 3000 });
  assert.equal((await last()).visible, false, 'the editor steps aside for the note');
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT dev-row-note ' + (await page.screenshot()).toString('base64'));
  await note.getByRole('button', { name: 'Undo' }).click();
  await note.waitFor({ state: 'detached' });
  await page.waitForFunction(() => window.asks.at(-1)?.visible === true && !document.querySelector('[data-slot="dev-still"]'));
  // With the chat off, whatever goes to the chat column turns Chat beside on, so it is seen: the editor's Send to chat
  // (a file chip in the box; the thread at its newest line, as it was left in Chat), a footer page, a chat picked.
  const chatMain = page.locator('[data-slot="chat-main"]'), chatOff = async () => { await pane.getByRole('button', { name: 'Chat beside the editor' }).click(); await chatMain.waitFor({ state: 'hidden' }); };
  await page.evaluate(() => window.toChat({ path: '/w/src/a.ts', lines: '2-3', text: 'const a = 1\nconst b = 2' }));
  await chatMain.waitFor();
  const chip = page.locator('[data-slot="quote-chip"]');
  await chip.waitFor();
  assert.match(await chip.innerText(), /a\.ts:2-3/);
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT dev-to-chat ' + (await page.screenshot()).toString('base64'));
  assert.ok(await page.evaluate(() => { const s = document.querySelector('[data-slot="thread-scroll"]'); return s.scrollHeight > s.clientHeight + 200; }), 'the thread is long enough to scroll');
  await page.waitForFunction(() => { const s = document.querySelector('[data-slot="thread-scroll"]'); return s.scrollHeight - s.scrollTop - s.clientHeight < 4; }, null, { timeout: 3000 });
  await chip.getByRole('button', { name: 'Remove quote' }).click();
  await chatOff();
  await page.locator('[data-slot="sidebar-footer"]').getByRole('button', { name: 'Usage', exact: true }).click();
  await page.locator('[data-page="usage"]').waitFor({ timeout: 3000 });
  assert.ok(await chatMain.isVisible(), 'Usage beside the editor');
  await page.locator('[data-slot="sidebar-footer"]').getByRole('button', { name: 'Usage', exact: true }).click();
  await chatOff();
  await oldRow.click();
  await chatMain.waitFor({ timeout: 3000 });
  await chatOff();
  // The open chat deleted: the store opens another, but nobody asked for the chat, so it stays off.
  await oldRow.hover();
  await page.getByRole('button', { name: 'More for Old chat' }).click();
  await page.getByRole('menuitem', { name: 'Delete…' }).click();
  await page.getByRole('button', { name: 'Delete chat' }).click();
  await note.waitFor();
  await oldRow.waitFor({ state: 'detached' });
  await page.waitForTimeout(300);
  assert.equal(await chatMain.isVisible(), false, 'deleting the open chat leaves the chat off');
  await thread.click();
  await chatMain.waitFor({ timeout: 3000 });
  await chatOff();
  // Chat beside, no tab open: files-only, as wide as the icon strip and the file list; the chat takes the rest.
  await pane.getByRole('button', { name: 'Chat beside the editor' }).click();
  await page.locator('[data-slot="chat-main"]').waitFor();
  await page.locator('[data-slot="chat-dock"]').waitFor();
  assert.equal(await page.evaluate(() => localStorage.getItem('eh-dan-chat:dev')), 'on', 'the switch is kept where the old screen kept it');
  // Swap puts the chat on the editor's left, kept under the old screen's side-panel edge key, and the view follows the pane.
  const swap = pane.getByRole('button', { name: 'Swap the editor and the chat' });
  const sides = () => page.evaluate(() => { const c = document.querySelector('[data-slot="chat-main"]').getBoundingClientRect(), d = document.querySelector('[data-slot="dev-focus"]').getBoundingClientRect(); return c.right <= d.left + 1 ? 'chat left' : d.right <= c.left + 1 ? 'chat right' : 'overlap'; });
  const viewOnArea = () => page.waitForFunction(() => { const a = document.querySelector('[data-slot="dev-area"]').getBoundingClientRect(), l = window.asks.at(-1); return l?.visible === true && Math.abs(l.x - Math.round(a.x)) <= 1 && Math.abs(l.width - Math.round(a.width)) <= 1; }, null, { timeout: 3000 });
  assert.equal(await sides(), 'chat right');
  await swap.click();
  await page.waitForFunction(() => localStorage.getItem('eh-side-edge:dev') === 'left');
  assert.equal(await sides(), 'chat left');
  // The delete's note sits at the window's bottom right, now over the editor: the view steps aside until it goes.
  await page.waitForFunction(() => window.asks.at(-1)?.visible === false, null, { timeout: 3000 });
  await note.waitFor({ state: 'detached', timeout: 8000 });
  await viewOnArea();
  // The grip moves to the editor's chat side, and widening it is a move to the left.
  const gripEl = pane.locator('[data-slot="dev-grip"]');
  assert.ok(Math.abs((await gripEl.boundingBox()).x + 4 - (await pane.boundingBox()).x) <= 2, 'the grip is on the editor\'s left edge');
  const narrow = (await pane.boundingBox()).width;
  await gripEl.focus();
  await page.keyboard.press('ArrowLeft');
  await page.waitForFunction((w) => document.querySelector('[data-slot="dev-focus"]').getBoundingClientRect().width > w, narrow, { timeout: 3000 });
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT dev-chat-left ' + (await page.screenshot()).toString('base64'));
  await swap.click();
  await page.waitForFunction(() => localStorage.getItem('eh-side-edge:dev') === 'right');
  assert.equal(await sides(), 'chat right');
  await viewOnArea();
  // Beside the chat the cards are the drawer again, closed until asked for: they never float over the chat.
  assert.equal(await column.count(), 0, 'chat beside: no floating cards column');
  await page.evaluate(() => window.sayFiles({ tabs: 0, list: 260, rest: 48 }));
  await page.waitForFunction(() => window.asks.at(-1)?.only === true);
  assert.equal(Math.round((await pane.boundingBox()).width), 308, 'files-only is the icon strip plus the file list');
  await pane.locator('[data-slot="dev-tab"]', { hasText: 'Files' }).waitFor();
  // The file list hidden leaves the strip; shown again, its width comes back.
  await page.evaluate(() => window.sayFiles({ tabs: 0, list: 0, rest: 48 }));
  await page.waitForFunction(() => Math.round(document.querySelector('[data-slot="dev-focus"]').getBoundingClientRect().width) === 48);
  await page.evaluate(() => window.sayFiles({ tabs: 0, list: 260, rest: 48 }));
  await page.waitForFunction(() => Math.round(document.querySelector('[data-slot="dev-focus"]').getBoundingClientRect().width) === 308);
  // The grip widens the file list, never under its narrowest.
  const grip = await pane.locator('[data-slot="dev-grip"]').boundingBox();
  await page.mouse.move(grip.x + grip.width / 2, grip.y + 200); await page.mouse.down(); await page.mouse.move(grip.x + 100, grip.y + 200, { steps: 4 }); await page.mouse.up();
  assert.ok(Math.abs((await pane.boundingBox()).width - 404) <= 6, 'dragged wider: ' + (await pane.boundingBox()).width);
  const grip2 = await pane.locator('[data-slot="dev-grip"]').boundingBox();
  await page.mouse.move(grip2.x + grip2.width / 2, grip2.y + 200); await page.mouse.down(); await page.mouse.move(grip2.x - 400, grip2.y + 200, { steps: 4 }); await page.mouse.up();
  assert.equal(Math.round((await pane.boundingBox()).width), 48 + 170, 'the file list keeps its narrowest width');
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT dev-files-only ' + (await page.screenshot()).toString('base64'));
  // A tab opened: the split, half the stage each.
  const hides = () => page.evaluate(() => window.asks.filter(a => !a.visible).length), hid = await hides();
  await page.evaluate(() => window.sayFiles({ tabs: 1, list: 260, rest: 48 }));
  await page.waitForFunction(() => window.asks.at(-1)?.only === false);
  assert.equal(await hides(), hid, 'leaving files-only moves the view without taking it down');
  await pane.locator('[data-slot="dev-tab"]', { hasText: 'Editor' }).waitFor();
  // The chat's Model menu is a popover, not a dialog: the editor stays, or a still where it reaches over it; never a blank.
  const shownNow = await page.evaluate(() => window.asks.length);
  await page.locator('[data-slot="model-menu-trigger"]').click();
  const pop = page.locator('[data-slot="model-menu-popover"]');
  await pop.waitFor();
  await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
  const reaches = await page.evaluate(() => { const a = document.querySelector('[data-slot="dev-area"]').getBoundingClientRect(), p = document.querySelector('[data-slot="model-menu-popover"]').getBoundingClientRect(); return p.right > a.left && p.left < a.right && p.bottom > a.top && p.top < a.bottom; });
  if (reaches) await page.locator('[data-slot="dev-still"]').waitFor();
  else assert.ok(await page.evaluate((n) => window.asks.slice(n).every(a => a.visible), shownNow), 'a popover beside the editor leaves it up');
  await page.keyboard.press('Escape');
  await pop.waitFor({ state: 'detached' });
  await page.waitForFunction(() => window.asks.at(-1)?.visible === true && !document.querySelector('[data-slot="dev-still"]'));
  // The terminal docks under the editor: the newest running shell, or a new one; the view moves up for it.
  const before = (await last()).height;
  await pane.getByRole('button', { name: 'Terminal' }).click();
  await page.locator('[data-slot="dev-terminal-state"]', { hasText: 'Connected' }).waitFor();
  assert.deepEqual(await page.evaluate(() => window.term), ['list', 'create', 'open tm1', 'list'], 'no running shell: a new one is made and opened, and the picker reads the list');
  await page.waitForFunction((h) => window.asks.at(-1)?.visible && window.asks.at(-1).height < h - 150, before);
  // The picker is ready with the terminal's time, once its list is read.
  const choose = pane.getByRole('button', { name: 'Choose terminal' }), timed = () => page.waitForFunction(() => { const b = document.querySelector('[data-slot="dev-terminal"] [aria-label="Choose terminal"]'); return b && !b.disabled && /^Terminal · \d\d:\d\d$/.test(b.textContent); }, null, { timeout: 5000 });
  await timed();
  if (!process.env.GITHUB_ACTIONS) await page.waitForTimeout(400); // the buttons' fade from disabled
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT dev-terminal ' + (await page.screenshot()).toString('base64'));
  // The chat off again: the cards float beside the editor once more, and the view keeps clear of them.
  await pane.getByRole('button', { name: 'Chat beside the editor' }).click();
  await page.locator('[data-slot="chat-main"]').waitFor({ state: 'hidden' });
  if (!(await column.count())) await page.getByRole('button', { name: 'Toggle side cards' }).click();
  await column.waitFor();
  const alone = await want(), card2 = await column.locator('[data-slot="panel-header"]').first().boundingBox();
  assert.ok(alone.x + alone.width <= card2.x - 8, 'chat off: the editor ends left of the cards: ' + JSON.stringify([alone, card2]));
  // The terminal hidden with the chat off: the header says it still runs, and the editor stays, with no notice over it.
  await page.evaluate(() => { window.shells = [{ id: 'tm1', state: 'running', created: Date.now() }]; });
  const sofar = await page.evaluate(() => window.asks.length), left = pane.locator('[data-slot="dev-terminal-left"]');
  await pane.getByRole('button', { name: 'Hide the terminal' }).click();
  await left.getByText('Terminal still running', { exact: true }).waitFor({ timeout: 5000 });
  await page.waitForTimeout(1000);
  assert.ok(await page.evaluate((n) => window.asks.length > n && window.asks.slice(n).every(a => a.visible), sofar), 'the editor stayed up');
  assert.equal(await page.locator('[data-slot="dev-still"], [data-slot="toast"]').count(), 0);
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT dev-terminal-hidden ' + (await page.screenshot()).toString('base64'));
  await pane.getByRole('button', { name: 'Open the terminal' }).click();
  await page.locator('[data-slot="dev-terminal-state"]', { hasText: 'Connected' }).waitFor();
  assert.equal(await left.innerText(), '', 'open again, the header says nothing');
  // A list that answers after the line's 6 seconds is not said: nothing would take it away.
  await page.evaluate(() => { window.slow = new Promise((r) => { window.answerNow = r; }); });
  await pane.getByRole('button', { name: 'Hide the terminal' }).click();
  await page.waitForTimeout(6500);
  await page.evaluate(() => { window.slow = undefined; window.answerNow(); });
  await page.waitForTimeout(500);
  assert.equal(await left.innerText(), '', 'a late list is not said');
  await pane.getByRole('button', { name: 'Terminal', exact: true }).click();
  await page.locator('[data-slot="dev-terminal-state"]', { hasText: 'Connected' }).waitFor();
  // The list fails right after the terminal opened: the picker can still be pressed, which reads the list again.
  await timed();
  await pane.getByRole('button', { name: 'Hide the terminal' }).click();
  await left.getByText('Terminal still running', { exact: true }).waitFor({ timeout: 5000 });
  await page.evaluate(() => { window.lists = 1; });
  await pane.getByRole('button', { name: 'Terminal', exact: true }).click();
  await page.locator('[data-slot="dev-terminal-state"]', { hasText: 'Connected' }).waitFor();
  await page.waitForFunction(() => window.lists < 0);
  await page.evaluate(() => { window.lists = undefined; });
  await choose.click({ timeout: 5000 });
  await page.locator('[data-slot="terminal-picker"]').getByRole('menuitemradio', { name: /^Terminal · / }).waitFor({ timeout: 5000 });
  await page.keyboard.press('Escape'); await timed();
  await page.evaluate(() => { window.shells = window.made = undefined; });
  // Ctrl or Alt 1 typed inside the editor comes back as a focus: Chat, and the view goes.
  await page.evaluate(() => window.focusKey('chat'));
  await pane.waitFor({ state: 'detached' });
  await page.waitForFunction(() => window.asks.at(-1)?.visible === false);
  assert.ok((await page.evaluate(() => window.term)).includes('close s1'), 'leaving Dev closes the terminal socket');
  // Chat has its own terminal: the footer's Terminal floats it over the chat, its bar moves it, Dock puts it under the chat.
  const dock = page.locator('[data-slot="dev-terminal"]');
  assert.equal(await dock.count(), 0, "Dev's terminal stays in Dev");
  await page.locator('[data-sidebar="footer"], [data-slot="sidebar-footer"]').getByRole('button', { name: 'Terminal' }).click();
  await page.locator('[data-slot="dev-terminal-state"]', { hasText: 'Connected' }).waitFor();
  assert.equal(await dock.getAttribute('data-float'), 'true', 'Chat floats its terminal first');
  const at = await dock.boundingBox(), bar = await dock.locator('[data-slot="dev-terminal-state"]').boundingBox();
  await page.mouse.move(bar.x + 4, bar.y + 4); await page.mouse.down(); await page.mouse.move(bar.x - 196, bar.y - 96, { steps: 4 }); await page.mouse.up();
  const moved = await dock.boundingBox();
  assert.ok(Math.abs(moved.x - (at.x - 200)) < 3 && Math.abs(moved.y - (at.y - 100)) < 3, 'the bar drags it: ' + JSON.stringify([at, moved]));
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT chat-terminal-float ' + (await page.screenshot()).toString('base64'));
  // Sized from its corner (the browser writes the width inline), then docked: the dock is full width again.
  await dock.evaluate((el) => { el.style.width = '400px'; });
  await dock.getByRole('button', { name: 'Dock the terminal' }).click();
  await page.waitForFunction(() => !document.querySelector('[data-slot="dev-terminal"]')?.dataset.float);
  const docked = await dock.boundingBox(), main = await page.locator('[data-slot="chat-main"]').boundingBox();
  assert.ok(docked.y >= main.y + main.height - 2 && docked.width > 600, 'docked under the chat: ' + JSON.stringify([main, docked]));
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT chat-terminal-docked ' + (await page.screenshot()).toString('base64'));
  // Ctrl ` hides it and shows it again, docked as left; Bento keeps its own (none open yet).
  await page.keyboard.press('Control+Backquote');
  await dock.waitFor({ state: 'detached' });
  await page.keyboard.press('Control+Backquote');
  await page.locator('[data-slot="dev-terminal-state"]', { hasText: 'Connected' }).waitFor();
  assert.equal(await dock.getAttribute('data-float'), null, 'shown again, still docked');
  const bar2 = page.locator('[data-slot="focus-switcher"]');
  await bar2.locator('button', { hasText: /^Bento$/ }).click();
  await dock.waitFor({ state: 'detached' });
  await bar2.locator('button', { hasText: /^Chat$/ }).click();
  await dock.waitFor();
  // On Chat the Dev pane is not mounted; main naming Dev (p9 edit, p9 diff) still opens it.
  await page.evaluate(() => window.focusKey('dev'));
  await pane.waitFor();
  await bar2.locator('button[aria-pressed="true"]', { hasText: /^Dev$/ }).waitFor();
  assert.deepEqual(errors, []);
});

test('/next: in Dev, an empty chat beside the editor greets in its own column, its message box in the middle', { timeout: 60000 }, async (t) => {
  const { server, browser } = await openDist(t);
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript((LIST) => {
    localStorage.setItem('eh-dan-chat:dev', 'on');
    window.p9 = {
      getSettings: async () => ({ zoom: 1, closeOnSend: false, focus: { chat: true, dev: true, bento: true }, pet: {}, name: 'Sam' }),
      devView: async () => ({ ok: true, files: { tabs: 1, list: 260, rest: 48 } }), devStill: async () => null, onDevFiles: () => {}, onFocus: () => {}, onToChat: () => {},
      chat: async (action, body) => {
        if (action === 'list') return { status: 200, body: { conversations: LIST, lists: {} } };
        if (action === 'projects') return { status: 200, body: { projects: [] } };
        if (action === 'events' && body.only) return { status: 200, body: { events: [], cursor: 8 } };
        if (action === 'macros') return { status: 200, body: { macros: [] } };
        if (action === 'macroRuns') return { status: 200, body: { runs: [] } };
        return new Promise(() => {});
      } };
  }, [{ ...LIST[0], title: 'New chat', project: null }]);
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  const hello = page.locator('[data-slot="chat-welcome"] h2'), main = page.locator('[data-slot="chat-main"]');
  await hello.filter({ hasText: 'Sam' }).waitFor({ timeout: 15000 });
  await page.getByRole('group', { name: 'Focus mode' }).getByRole('button', { name: 'Dev' }).click();
  await page.locator('[data-slot="dev-grip"]').waitFor();
  for (const width of [1440, 1000]) {
    await page.setViewportSize({ width, height: 900 }); await page.waitForTimeout(400);
    const [m, h, w, b] = [await main.boundingBox(), await hello.boundingBox(), await page.locator('[data-slot="chat-welcome"]').boundingBox(), await main.locator('[data-slot="chat-dock"] [data-slot="composer"]').first().boundingBox()];
    const at = JSON.stringify({ width, m, h, w, b }), mid = (r) => r.x + r.width / 2;
    for (const r of [h, w, b]) assert.ok(r.x >= m.x && r.x + r.width <= m.x + m.width + 1, 'inside the chat: ' + at);
    assert.ok(Math.abs(mid(h) - mid(b)) < 2 && Math.abs(mid(b) - mid(m)) < 8, 'one centre line: ' + at);
    assert.ok(w.y + w.height <= b.y && b.y - w.y - w.height < 80, 'the greeting sits just over the box: ' + at);
    const under = m.y + m.height - b.y - b.height;
    assert.ok(under > m.height / 4 && under < m.height / 2, 'the box is near the middle: ' + at);
    for (const dark of [false, true]) {
      await page.evaluate((d) => document.documentElement.classList.toggle('dark', d), dark); await page.waitForTimeout(200);
      if (!process.env.GITHUB_ACTIONS) console.log(`P9_SHOT dev-empty-chat-${width}-${dark ? 'dark' : 'light'} ` + (await page.screenshot({ type: 'png' })).toString('base64'));
    }
  }
  assert.deepEqual(errors, []);
});

test('/next: Dev closes and opens the chats sidebar (button and Ctrl B), drags the editor/chat divider, keeps both over a reload', { timeout: 60000 }, async (t) => {
  const { server, browser } = await openDist(t);
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(({ LIST, HISTORY }) => {
    // The chat beside the editor is on, as a returning user left it: the pane opens with the split on its first render.
    localStorage.setItem('eh-dan-chat:dev', 'on');
    window.p9 = {
      devView: async () => ({ ok: true, files: { tabs: 1, list: 260, rest: 48 } }),
      devStill: async () => null,
      onDevFiles: () => {}, onFocus: () => {}, onToChat: () => {},
      chat: async (action, body) => {
        if (action === 'list') return { status: 200, body: { conversations: LIST, lists: {} } };
        if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: 'P9 · Event Horizon', folder: '/w' }] } };
        if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: 8 } };
        if (action === 'events' && body.only) return { status: 200, body: { events: HISTORY.filter(e => body.only.includes(e.conversation)), cursor: 8 } };
        if (action === 'macros') return { status: 200, body: { macros: [] } };
        if (action === 'macroRuns') return { status: 200, body: { runs: [] } };
        return new Promise(() => {});
      } };
  }, { LIST, HISTORY });
  const open = async () => {
    await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
    await page.locator('[data-slot="sidebar-thread"]', { hasText: 'Deploy check' }).or(page.locator('[data-slot="dev-focus"]')).or(page.getByRole('button', { name: 'Chats sidebar', pressed: false })).first().waitFor({ timeout: 15000 });
    if (!(await page.locator('[data-slot="dev-focus"]').count())) await page.getByRole('group', { name: 'Focus mode' }).getByRole('button', { name: 'Dev' }).click();
    await page.locator('[data-slot="chat-main"]').waitFor();
    await page.locator('[data-slot="dev-grip"]').waitFor();
  };
  await open();
  const pane = page.locator('[data-slot="dev-focus"]'), chat = page.locator('[data-slot="chat-main"]'), bar = page.locator('[data-slot="next-sidebar-surface"]');
  const widths = async () => ({ editor: Math.round((await pane.boundingBox()).width), chat: Math.round((await chat.boundingBox()).width) });
  const settle = () => page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
  const toggle = page.getByRole('button', { name: 'Chats sidebar' });
  // Moving to Dev closes the sidebar; its button opens it there.
  await page.getByRole('button', { name: 'Chats sidebar', pressed: false }).waitFor();
  await toggle.click();
  await bar.waitFor();
  assert.equal(await toggle.getAttribute('aria-pressed'), 'true');
  const start = await widths();
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT dev-sidebar-open ' + (await page.screenshot()).toString('base64'));
  // Closed: the sidebar goes and the editor and the chat share its room.
  await toggle.click();
  await bar.waitFor({ state: 'detached' });
  await settle();
  const shut = await widths();
  assert.ok(shut.editor > start.editor + 50 && shut.chat > start.chat + 50, 'the editor and the chat widen: ' + JSON.stringify([start, shut]));
  assert.equal(await toggle.getAttribute('aria-pressed'), 'false');
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT dev-sidebar-closed ' + (await page.screenshot()).toString('base64'));
  // Opened again: back as it was.
  await toggle.click();
  await bar.waitFor();
  await settle();
  assert.deepEqual(await widths(), start, 'reopened, the widths are back');
  // The divider drags: the editor widens by the drag and the chat narrows by as much.
  const grip = await page.locator('[data-slot="dev-grip"]').boundingBox();
  await page.mouse.move(grip.x + grip.width / 2, grip.y + 300); await page.mouse.down(); await page.mouse.move(grip.x + grip.width / 2 + 120, grip.y + 300, { steps: 4 }); await page.mouse.up();
  await settle();
  const dragged = await widths();
  assert.ok(Math.abs(dragged.editor - start.editor - 120) <= 4 && Math.abs(start.chat - dragged.chat - 120) <= 4, 'dragged 120 right: ' + JSON.stringify([start, dragged]));
  // By keyboard: an arrow on the focused divider steps it.
  await page.locator('[data-slot="dev-grip"]').focus();
  await page.keyboard.press('ArrowLeft');
  await settle();
  assert.ok(Math.abs((await widths()).editor - (dragged.editor - 24)) <= 2, 'ArrowLeft steps it back 24');
  // Never under the chat's narrowest: a drag far right stops short of the stage's edge.
  const grip2 = await page.locator('[data-slot="dev-grip"]').boundingBox();
  await page.mouse.move(grip2.x + grip2.width / 2, grip2.y + 300); await page.mouse.down(); await page.mouse.move(1430, grip2.y + 300, { steps: 4 }); await page.mouse.up();
  await settle();
  assert.ok((await widths()).chat >= 270, 'the chat keeps its narrowest: ' + JSON.stringify(await widths()));
  await page.locator('[data-slot="dev-grip"]').focus();
  for (let i = 0; i < 12; i++) await page.keyboard.press('ArrowLeft');
  // Ctrl B closes it too (from the page, not the terminal).
  await page.locator('[data-slot="dev-tab"]').click();
  await page.keyboard.press('Control+b');
  await bar.waitFor({ state: 'detached' });
  await settle();
  const before = await widths();
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT dev-sidebar-dragged ' + (await page.screenshot()).toString('base64'));
  // A reload keeps both: the sidebar closed and the editor's share of the stage.
  await open();
  await settle();
  assert.equal(await bar.count(), 0, 'the sidebar stays closed over a reload');
  const after = await widths();
  assert.ok(Math.abs(after.editor - before.editor) <= 2 && Math.abs(after.chat - before.chat) <= 2, 'the split is kept: ' + JSON.stringify([before, after]));
  await toggle.click();
  await bar.waitFor();
  assert.equal(await page.evaluate(() => localStorage.getItem('p9-next-sidebar')), 'on');
  assert.deepEqual(errors, []);
});

test('/next: Dev\'s docked terminal grows from its grip, stops at 120 px and at 70% of the window, and steps 24 px by key', { timeout: 60000 }, async (t) => {
  const { server, browser } = await openDist(t);
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(({ LIST, HISTORY }) => {
    // A desktop window with a terminal: it opens and stays empty; the grip is the dock's either way.
    window.p9 = {
      devView: async () => ({ ok: true, files: { tabs: 1, list: 260, rest: 48 } }), devStill: async () => null,
      onDevFiles: () => {}, onFocus: () => {}, onToChat: () => {},
      terminal: async (action) => (action === 'list' ? { status: 200, body: { terminals: [] } } : { status: 201, body: { terminal: 'tm1' } }),
      terminalOpen: async () => { setTimeout(() => window.relay?.('s1', { open: true }), 50); return 's1'; },
      terminalSend: () => {}, terminalClose: () => {}, onTerminal: (cb) => { window.relay = cb; },
      chat: async (action, body) => {
        if (action === 'list') return { status: 200, body: { conversations: LIST, lists: {} } };
        if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: 'P9 · Event Horizon', folder: '/w' }] } };
        if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: 8 } };
        if (action === 'events' && body.only) return { status: 200, body: { events: HISTORY.filter(e => body.only.includes(e.conversation)), cursor: 8 } };
        if (action === 'macros') return { status: 200, body: { macros: [] } };
        if (action === 'macroRuns') return { status: 200, body: { runs: [] } };
        if (action === 'chatFolder') return { status: 200, body: { folder: '/w', branch: 'main', cursor: 8 } };
        if (action === 'gitStatus') return { status: 200, body: { branch: 'main', ahead: 0, behind: 0, files: [] } };
        return new Promise(() => {});
      } };
  }, { LIST, HISTORY });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  await page.locator('[data-slot="focus-switcher"] button', { hasText: /^Dev$/ }).click({ timeout: 15000 });
  const pane = page.locator('[data-slot="dev-focus"]');
  await pane.waitFor({ timeout: 15000 });
  await pane.getByRole('button', { name: 'Terminal' }).click();
  const dock = page.locator('[data-slot="dev-terminal"]'), grip = dock.getByRole('separator', { name: /Resize terminal/ });
  await grip.waitFor();
  const height = async () => Math.round((await dock.boundingBox()).height);
  const settle = () => page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
  const pull = async (dy) => {
    const g = await grip.boundingBox(), x = g.x + 40, y = g.y + g.height / 2;
    await page.mouse.move(x, y); await page.mouse.down(); await page.mouse.move(x, y + dy, { steps: 6 }); await page.mouse.up(); await settle();
  };
  const h0 = await height();
  await pull(-100);
  assert.ok(Math.abs(await height() - (h0 + 100)) <= 2, `the dock grew 100 px: ${h0} → ${await height()}`);
  await pull(2000);
  assert.equal(await height(), 120, 'and stops at 120 px');
  await pull(-2000);
  assert.equal(await height(), Math.round(900 * 0.7), 'and at 70% of the window');
  await grip.focus(); await page.keyboard.press('ArrowDown'); await settle();
  assert.equal(await height(), Math.round(900 * 0.7) - 24, 'ArrowDown shrinks it 24 px');
  await page.keyboard.press('ArrowUp'); await settle();
  assert.equal(await height(), Math.round(900 * 0.7), 'ArrowUp grows it back');
  assert.deepEqual(errors, []);
});

test('/next: Chat closes its chats sidebar too (button, Ctrl B from the message box), one state with Dev, kept over a reload', { timeout: 60000 }, async (t) => {
  const { server, browser } = await openDist(t);
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(({ LIST, HISTORY }) => {
    window.p9 = {
      devView: async () => ({ ok: true, files: { tabs: 1, list: 260, rest: 48 } }),
      devStill: async () => null,
      onDevFiles: () => {}, onFocus: () => {}, onToChat: () => {},
      chat: async (action, body) => {
        if (action === 'list') return { status: 200, body: { conversations: LIST, lists: {} } };
        if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: 'P9 · Event Horizon', folder: '/w' }] } };
        if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: 8 } };
        if (action === 'events' && body.only) return { status: 200, body: { events: HISTORY.filter(e => body.only.includes(e.conversation)), cursor: 8 } };
        if (action === 'macros') return { status: 200, body: { macros: [] } };
        if (action === 'macroRuns') return { status: 200, body: { runs: [] } };
        return new Promise(() => {});
      } };
  }, { LIST, HISTORY });
  const focusTo = (name) => page.getByRole('group', { name: 'Focus mode' }).getByRole('button', { name }).click();
  const open = async () => {
    await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
    await page.locator('[data-slot="chat-main"]').waitFor({ timeout: 15000 });
  };
  await open();
  const chat = page.locator('[data-slot="chat-main"]'), bar = page.locator('[data-slot="next-sidebar-surface"]');
  const toggle = page.getByRole('button', { name: 'Chats sidebar' }), box = page.getByRole('textbox', { name: 'Message composer' });
  const settle = () => page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
  const wide = async () => Math.round((await chat.boundingBox()).width);
  await bar.waitFor();
  assert.equal(await toggle.getAttribute('aria-pressed'), 'true', 'Chat focus has the sidebar button, pressed while open');
  await settle();
  const start = await wide();
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT chat-sidebar-open ' + (await page.screenshot()).toString('base64'));
  // The button closes it: the chat takes its room.
  await toggle.click();
  await bar.waitFor({ state: 'detached' });
  await settle();
  assert.ok((await wide()) > start + 100, 'the chat widens: ' + JSON.stringify([start, await wide()]));
  assert.equal(await toggle.getAttribute('aria-pressed'), 'false');
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT chat-sidebar-closed ' + (await page.screenshot()).toString('base64'));
  // Ctrl B opens it, typed in the message box, which keeps what was typed.
  await box.click();
  await box.fill('half a thought');
  await page.keyboard.press('Control+b');
  await bar.waitFor();
  await settle();
  assert.equal(await wide(), start, 'reopened, the chat is back to its width');
  assert.equal(await box.inputValue(), 'half a thought');
  // Closed in Chat is closed in Dev, and opened in Dev is open in Chat.
  await toggle.click();
  await bar.waitFor({ state: 'detached' });
  await focusTo('Dev');
  await page.locator('[data-slot="dev-focus"]').waitFor();
  assert.equal(await bar.count(), 0, 'closed in Chat, closed in Dev');
  assert.equal(await toggle.getAttribute('aria-pressed'), 'false');
  await toggle.click();
  await bar.waitFor();
  await focusTo('Chat');
  await page.locator('[data-slot="dev-focus"]').waitFor({ state: 'detached' });
  assert.equal(await bar.count(), 1, 'opened in Dev, open in Chat');
  // A reload keeps it closed.
  await toggle.click();
  await bar.waitFor({ state: 'detached' });
  await open();
  await settle();
  assert.equal(await bar.count(), 0, 'the sidebar stays closed over a reload');
  assert.equal(await toggle.getAttribute('aria-pressed'), 'false');
  assert.deepEqual(errors, []);
});

test('/next: the chats are one list, pinned first, then the newest message; a turn starting or ending moves nothing', { timeout: 60000 }, async (t) => {
  const { server, browser } = await openDist(t);
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  const P = '44444444-4444-4444-8444-444444444444', X = '55555555-5555-4555-8555-555555555555', Y = '66666666-6666-4666-8666-666666666666';
  const list = [
    { id: P, provider: 'claude', title: 'Pinned chat', folder: '/w', project: 'p1', created: T0 - 9e6, used: T0 - 9e6, said: T0 - 9e6, state: 'idle', pinned: true },
    { id: X, provider: 'codex', title: 'Older message', folder: '/w', project: 'p1', created: T0 - 9000, used: T0 - 1000, said: T0 - 5000, raised: T0 - 1000, state: 'idle' },
    { id: Y, provider: 'claude', title: 'Newer message', folder: '/w', project: 'p1', created: T0 - 9000, used: T0 - 2000, said: T0 - 2000, state: 'idle' },
  ];
  const projects = Array.from({ length: 12 }, (_, i) => ({ id: 'p' + (i + 1), name: 'Project ' + (i + 1), folder: '/w' + i }));
  await page.addInitScript(({ list, projects }) => {
    let queue = [], wake = null;
    window.push = (...e) => { queue.push(...e); wake?.(); };
    window.p9 = { chat: async (action, body) => {
      if (action === 'list') return { status: 200, body: { conversations: list, lists: {} } };
      if (action === 'projects') return { status: 200, body: { projects } };
      if (action === 'events' && body.only) return { status: 200, body: { events: [], cursor: 8 } };
      if (action === 'events') {
        if (!queue.length) await new Promise(r => { wake = r; });
        const events = queue.splice(0);
        return { status: 200, body: { events, cursor: Math.max(body.after, ...events.map(e => e.cursor)) } };
      }
      if (action === 'macros') return { status: 200, body: { macros: [] } };
      if (action === 'macroRuns') return { status: 200, body: { runs: [] } };
      return new Promise(() => {});
    } };
  }, { list, projects });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  const titles = () => page.locator('[data-slot="sidebar-nav"] [data-slot="thread-title"]').allInnerTexts();
  const rowOf = title => page.locator('[data-slot="sidebar-thread-card"]', { hasText: title });
  await rowOf('Older message').waitFor({ timeout: 15000 });
  assert.deepEqual(await titles(), ['Pinned chat', 'Newer message', 'Older message'], 'pinned first, then the newer message; a later turn end does not count');
  assert.equal(await page.locator('[data-slot="sidebar-nav"]').getByText(/^(Working|Settled)$/).count(), 0, 'no Working or Settled sections');
  // Another chat's message starts a turn in the older chat: its row shows Working in its place.
  await page.evaluate(e => window.push(...e), [ev(9, X, 'user', { text: 'from the lead', from: Y, fromTitle: 'Newer message' })]);
  await rowOf('Older message').getByText(/^Working/).waitFor();
  assert.deepEqual(await titles(), ['Pinned chat', 'Newer message', 'Older message'], 'a turn starting moves nothing');
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT one-list-working ' + (await page.screenshot()).toString('base64'));
  await page.evaluate(e => window.push(...e), [ev(10, X, 'turn-end', { stopReason: 'end_turn' })]);
  await rowOf('Older message').getByText(/^Working/).waitFor({ state: 'detached' });
  assert.deepEqual(await titles(), ['Pinned chat', 'Newer message', 'Older message'], 'a turn ending moves nothing');
  // The user's own message moves it up, under the pinned chat.
  await page.evaluate(e => window.push(...e), [ev(11, X, 'user', { text: 'my own message' })]);
  await page.waitForFunction(() => [...document.querySelectorAll('[data-slot="sidebar-nav"] [data-slot="thread-title"]')].map(e => e.textContent).join() === 'Pinned chat,Older message,Newer message');
  assert.deepEqual(errors, []);
});

test('/next: the projects menu shows all 12 projects in a tall window and scrolls only once it would pass the bottom of a short one', { timeout: 60000 }, async (t) => {
  const { server, browser } = await openDist(t);
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  const projects = Array.from({ length: 12 }, (_, i) => ({ id: 'p' + (i + 1), name: 'Project ' + (i + 1), folder: '/w' + i }));
  await page.addInitScript(({ LIST, projects }) => {
    window.p9 = { chat: async (action, body) => {
      if (action === 'list') return { status: 200, body: { conversations: LIST, lists: {} } };
      if (action === 'projects') return { status: 200, body: { projects } };
      if (action === 'events' && body.only) return { status: 200, body: { events: [], cursor: 8 } };
      if (action === 'macros') return { status: 200, body: { macros: [] } };
      if (action === 'macroRuns') return { status: 200, body: { runs: [] } };
      return new Promise(() => {});
    } };
  }, { LIST, projects });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  const list = page.locator('[data-slot="project-switcher-popover"] [data-slot="command-list"]');
  // Measured once the menu's open animation (a slide and a zoom) has finished.
  const measure = () => list.evaluate(async e => {
    const pop = e.closest('[data-slot="project-switcher-popover"]'), frame = () => new Promise(r => requestAnimationFrame(r));
    for (let last = NaN; ; last = e.getBoundingClientRect().bottom) {
      await frame();
      if (!pop.getAnimations({ subtree: true }).some(a => a.playState === 'running') && e.getBoundingClientRect().bottom === last) break;
    }
    return { scroll: e.scrollHeight, client: e.clientHeight, bottom: e.getBoundingClientRect().bottom };
  });
  // A tall window: every project shows, no scrollbar, inside the window.
  await page.getByRole('button', { name: 'Switch project' }).click({ timeout: 15000 });
  await page.getByRole('option', { name: 'Project 12', exact: true }).waitFor();
  let box = await measure();
  assert.ok(box.scroll <= box.client + 1, 'all 12 projects show without a scrollbar: ' + JSON.stringify(box));
  assert.ok(box.bottom <= 900, 'inside the window: ' + JSON.stringify(box));
  if (!process.env.GITHUB_ACTIONS) { await page.waitForTimeout(300); console.log('P9_SHOT one-list-projects ' + (await page.screenshot()).toString('base64')); }
  // A short window: the list scrolls and still ends inside the window, and the last project is reachable.
  await page.keyboard.press('Escape');
  await page.setViewportSize({ width: 1440, height: 400 });
  await page.getByRole('button', { name: 'Switch project' }).click();
  await page.getByRole('option', { name: 'Project 1', exact: true }).waitFor();
  box = await measure();
  assert.ok(box.scroll > box.client, 'the list scrolls: ' + JSON.stringify(box));
  assert.ok(box.bottom <= 400, 'it ends inside the window: ' + JSON.stringify(box));
  await page.getByRole('option', { name: 'Project 12', exact: true }).scrollIntoViewIfNeeded();
  assert.ok(await page.getByRole('option', { name: 'Project 12', exact: true }).isVisible(), 'the last project is reached by scrolling');
  assert.deepEqual(errors, []);
});

test('live store: a turn that ends off screen leaves its unseen mark until the chat is on screen, an error marks it failed', async (t) => {
  const b = bridge();
  const store = createLiveStore(createSeededFakeStore(), b.bridge).start();
  t.after(() => { store.stop(); b.push(); });
  let s = await until(store, s => s.activeChatId === A && s.chats.find(c => c.id === A)?.messages.length);
  const mark = (s, id) => s.chats.find(c => c.id === id).unseen;
  assert.equal(mark(s, B), null, 'no mark before any turn ends');
  b.push(ev(9, B, 'turn-end', { stopReason: 'end_turn' }), ev(10, A, 'turn-end', { stopReason: 'end_turn' }));
  s = await until(store, s => mark(s, B) === 'done');
  assert.equal(mark(s, A), null, 'the open chat in Chat focus is seen as its turn ends');
  store.setFocus('dev');
  b.push(ev(11, A, 'turn-end', { stopReason: 'end_turn' }));
  s = await until(store, s => mark(s, A) === 'done');
  store.setFocus('chat');
  s = await until(store, s => mark(s, A) === null);
  assert.equal(mark(s, B), 'done', 'back in Chat focus, only the open chat is seen');
  store.selectChat(B);
  s = await until(store, s => mark(s, B) === null);
  b.push(ev(12, A, 'error', { message: 'agent crashed' }));
  s = await until(store, s => mark(s, A) === 'failed');
  // The turn-end after the error keeps failed (it outranks done); B's later mark shows A's turn-end was read first.
  store.setFocus('dev');
  b.push(ev(13, A, 'turn-end', { stopReason: 'end_turn' }), ev(14, B, 'turn-end', { stopReason: 'end_turn' }));
  s = await until(store, s => mark(s, B) === 'done');
  assert.equal(mark(s, A), 'failed', 'a turn-end does not wipe the failed mark');
  // Cleared in the bell, then its next turn ends: marked again.
  store.dismissUnseen(B);
  s = await until(store, s => mark(s, B) === null);
  b.push(ev(15, B, 'turn-end', { stopReason: 'end_turn' }));
  await until(store, s => mark(s, B) === 'done');
});

test('/next: the bell counts what waits, Ctrl+Shift+N opens the Notification Center, a notice waits there until dismissed, a row opens its chat', { timeout: 60000 }, async (t) => {
  const { server, browser } = await openDist(t);
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const D = '44444444-4444-4444-8444-444444444444', errors = []; page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(({ LIST, HISTORY }) => {
    const ST = { root: '/w', branch: 'main', isDefault: true, defaultBranch: 'main', head: 'abc1234', remote: 'origin', upstream: 'origin/main', upRemote: 'origin', upBranch: 'main',
      ahead: 0, behind: 1, stamp: 's1', files: [] };
    let queue = [], wake = null;
    window.push = (...e) => { queue.push(...e); wake?.(); };
    window.p9 = { chat: async (action, body) => {
      if (action === 'list') return { status: 200, body: { conversations: LIST, lists: {} } };
      if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: 'P9 · Event Horizon', folder: '/w' }] } };
      if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: 8 } };
      if (action === 'events' && body.only) return { status: 200, body: { events: HISTORY.filter(e => body.only.includes(e.conversation)), cursor: 8 } };
      if (action === 'events') {
        if (!queue.length) await new Promise(r => { wake = r; });
        const events = queue.splice(0);
        return { status: 200, body: { events, cursor: Math.max(body.after, ...events.map(e => e.cursor)) } };
      }
      if (action === 'gitStatus') return { status: 200, body: ST };
      if (action === 'macros') return { status: 200, body: { macros: [] } };
      if (action === 'macroRuns') return { status: 200, body: { runs: [] } };
      if (action === 'chatFolder') return { status: 200, body: { folder: '/w', branch: 'main', cursor: 8 } };
      if (action === 'gitAct') return { status: 409, body: { error: 'step-failed', step: 'pull', output: 'not possible to fast-forward' } };
      return new Promise(() => {});
    } };
  }, { LIST: [...LIST, { id: D, provider: 'codex', title: 'Lint run', folder: '/w', project: null, created: T0, used: T0 + 7000, state: 'idle' }], HISTORY });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  const bell = page.locator('[data-slot="bell"]'), center = page.locator('[data-slot="notification-center"]');
  const pull = page.locator('[data-slot="git-go"]').filter({ hasText: 'Pull' });
  await pull.waitFor({ timeout: 15000 });
  assert.equal(await bell.getAttribute('aria-label'), 'Notification Center', 'nothing counted yet');
  await page.keyboard.press('Control+Shift+KeyN');
  await center.getByText('Nothing waiting on you.').waitFor();
  await page.keyboard.press('Control+Shift+KeyN');
  await center.waitFor({ state: 'detached' });
  // B finishes off screen; D fails off screen; A (open) asks for an approval; a refused pull's notice (not done) is kept.
  await page.evaluate(e => window.push(...e), [ev(9, B, 'turn-end', { stopReason: 'end_turn' }),
    ev(10, A, 'approval', { request: 'r9', toolCall: { title: 'Run tests' }, options: [{ optionId: 'y', name: 'Allow', kind: 'allow_once' }] }),
    ev(11, D, 'error', { message: 'agent crashed' }), ev(12, D, 'turn-end', { stopReason: 'end_turn' })]);
  await page.locator('[data-slot="bell"][aria-label="Notification Center (3)"]').waitFor();
  await pull.click();
  await page.locator('[data-slot="toast"][data-type="warning"]').waitFor();
  await page.locator('[data-slot="bell"][aria-label="Notification Center (4)"]').waitFor();
  assert.match(await bell.getAttribute('title'), /^Notification Center \(4\) · Ctrl Shift N$/);
  await bell.click();
  const chats = center.locator('[data-slot="center-chat"]'), kept = center.locator('[data-slot="center-notice"]');
  await kept.waitFor();
  assert.deepEqual(await chats.allInnerTexts(), ['Claude needs you\nDeploy check', 'Codex failed\nLint run', 'Codex finished\nOld chat'], 'chats that need you first, then failed, then finished ones');
  assert.equal(await kept.getAttribute('data-level'), 'warn');
  assert.match(await kept.innerText(), /\ngit · just now$/, 'the notice keeps its kind, and when it was said');
  if (!process.env.GITHUB_ACTIONS) { await page.waitForTimeout(800); console.log('P9_SHOT center ' + (await page.screenshot()).toString('base64')); }
  await kept.getByRole('button', { name: 'Dismiss' }).click();
  await kept.waitFor({ state: 'detached' });
  await page.locator('[data-slot="bell"][aria-label="Notification Center (3)"]').waitFor();
  await chats.filter({ hasText: 'Codex finished' }).click();
  await center.waitFor({ state: 'detached' });
  await page.locator('[data-slot="bell"][aria-label="Notification Center (2)"]').waitFor({ timeout: 5000 });
  assert.deepEqual(errors, []);
});

test('/next: the bell\'s x clears one finished or failed chat, Dismiss all the rest and the notices, not a chat that needs you; a front chat\'s finished worker has no row, a failed one has; cleared rows stay gone after a reload', { timeout: 60000 }, async (t) => {
  const { server, browser } = await openDist(t);
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  const id = n => `8888888${n}-8888-4888-8888-888888888888`, [OLD, LEFT, SHELVED, HELPER] = [1, 2, 3, 4].map(n => `7777777${n}-7777-4777-8777-777777777777`);
  const chat = (n, title, more) => ({ id: id(n), provider: 'claude', title, folder: '/w', project: 'p1', created: T0, used: T0 - n, state: 'idle', ...more });
  const list = [...LIST.filter(c => c.id === A || c.id === B),
    chat(1, 'Which port?', { waiting: true }), chat(2, 'Front', { front: true }),
    chat(3, 'Front worker', { parent: id(2) }), chat(4, 'Its reviewer', { parent: id(3) }), chat(5, 'Broken worker', { parent: id(2) }),
    chat(6, 'Lead'), chat(7, 'Lead worker', { parent: id(6) }), chat(8, 'Nightly notes'),
    { ...chat(1, 'Old front', { front: true, archived: true }), id: OLD }, { ...chat(9, 'Old front worker', { parent: OLD }), id: LEFT },
    { ...chat(9, 'Shelved worker', { parent: id(2), archived: true }), id: SHELVED }, { ...chat(9, 'Its helper', { parent: SHELVED }), id: HELPER },
    ...Array.from({ length: 70 }, (_, i) => ({ ...chat(9, `Done ${i + 1}`), id: `99999999-9999-4999-8999-${String(i).padStart(12, '0')}`, used: T0 - 100 - i }))];
  await page.addInitScript(({ list, HISTORY, unseen }) => {
    if (!localStorage.getItem('p9-unseen')) localStorage.setItem('p9-unseen', JSON.stringify(unseen));
    let queue = [], wake = null;
    window.push = (...e) => { queue.push(...e); wake?.(); };
    window.p9 = { chat: async (action, body) => {
      if (action === 'list') return { status: 200, body: { conversations: list, lists: {} } };
      if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: 'P9 · Event Horizon', folder: '/w' }] } };
      if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: 8 } };
      if (action === 'events' && body.only) return { status: 200, body: { events: HISTORY.filter(e => body.only.includes(e.conversation)), cursor: 8 } };
      if (action === 'events') {
        if (!queue.length) await new Promise(r => { wake = r; });
        const events = queue.splice(0);
        return { status: 200, body: { events, cursor: Math.max(body.after, ...events.map(e => e.cursor)) } };
      }
      return new Promise(() => {});
    } };
  }, { list, HISTORY, unseen: { [id(3)]: 'done', [id(4)]: 'done', [id(5)]: 'failed', [id(7)]: 'done', [id(8)]: 'done', [LEFT]: 'done', [HELPER]: 'done' } });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  const bell = page.locator('[data-slot="bell"]'), center = page.locator('[data-slot="notification-center"]');
  const counted = n => page.locator(`[data-slot="bell"][aria-label="Notification Center${n ? ` (${n})` : ''}"]`).waitFor({ timeout: 15000 });
  const rows = center.locator('[data-slot="center-chat"]'), kept = center.locator('[data-slot="center-notice"]');
  const all = center.getByRole('button', { name: 'Dismiss all' });
  const x = title => center.locator('li', { hasText: title }).getByRole('button', { name: 'Dismiss', exact: true });
  const stored = () => page.evaluate(() => JSON.parse(localStorage.getItem('p9-unseen')));
  const shot = async name => {
    if (process.env.GITHUB_ACTIONS) return;
    for (const [size, viewport] of [['desk', { width: 1440, height: 900 }], ['phone', { width: 390, height: 844 }]]) for (const look of ['light', 'dark']) {
      await page.setViewportSize(viewport);
      await page.evaluate(d => document.documentElement.classList.toggle('dark', d), look === 'dark');
      await page.waitForTimeout(500);
      console.log(`P9_SHOT ${name}-${size}-${look} ` + (await page.screenshot({ animations: 'disabled' })).toString('base64'));
    }
    await page.setViewportSize({ width: 1440, height: 900 });
  };
  await counted(6);
  await page.evaluate(e => window.push(e), ev(9, B, 'stopped', { by: 'idle', minutes: 30 }));
  await counted(7);
  await bell.click();
  await kept.waitFor();
  assert.deepEqual(await rows.allInnerTexts(), ['Claude needs you\nWhich port?', 'Claude failed\nBroken worker', 'Claude finished\nLead worker', 'Claude finished\nNightly notes', 'Claude finished\nOld front worker', 'Claude finished\nIts helper'],
    'a worker that finished under a front chat, and one below that, has no row; a failed one has, and so has another lead\'s, and one whose front chat or lead is archived and told nothing');
  await x('Old front worker').click(); await x('Its helper').click();
  await counted(5);
  assert.equal(await x('Which port?').count(), 0, 'a chat that needs you has no x');
  await shot('bell-clear');
  // Another window cleared Lead worker: this one's x saves its own chat only and does not write that mark back.
  await page.evaluate(k => { const all = JSON.parse(localStorage.getItem('p9-unseen')); delete all[k]; localStorage.setItem('p9-unseen', JSON.stringify(all)); }, id(7));
  await x('Nightly notes').click();
  await counted(4);
  assert.equal(await center.isVisible(), true, 'an x leaves the center open and opens no chat');
  assert.deepEqual(Object.keys(await stored()).sort(), [id(3), id(4), id(5)]);
  await all.click();
  await counted(1);
  assert.deepEqual(await rows.allInnerTexts(), ['Claude needs you\nWhich port?'], 'Dismiss all leaves the chat that needs you');
  assert.deepEqual([await kept.count(), await all.count()], [0, 0], 'the notices go too, and the button with them');
  await shot('bell-cleared');
  await page.reload();
  await counted(1);
  await bell.click();
  await rows.first().waitFor();
  assert.deepEqual(await rows.allInnerTexts(), ['Claude needs you\nWhich port?'], 'what was cleared stays gone after a reload');
  // Seventy finished chats: the list scrolls and Dismiss all stays on screen under it, on the phone too.
  await page.evaluate(ids => localStorage.setItem('p9-unseen', JSON.stringify(Object.fromEntries(ids.map(i => [i, 'done'])))), list.slice(-70).map(c => c.id));
  await page.reload();
  await counted(71);
  await bell.click();
  await all.waitFor();
  await shot('bell-long');
  for (const [width, height] of [[390, 844], [1440, 900]]) {
    await page.setViewportSize({ width, height });
    const [button, list70] = [await all.boundingBox(), await center.locator('ul').boundingBox()];
    assert.ok(button.y >= list70.y + list70.height && button.y + button.height <= height, `under the list and on screen at ${width}: ` + JSON.stringify([button, list70]));
  }
  await all.click();
  await counted(1);
  assert.deepEqual(errors, []);
});

test('/next: with P9 open in two windows, a chat cleared or opened in one leaves the other\'s bell without a reload, and one that finished meanwhile stays', { timeout: 60000 }, async (t) => {
  const { server, browser } = await openDist(t);
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const errors = [], id = n => `99999999-9999-4999-8999-${String(n).padStart(12, '0')}`;
  const chat = (n, title, more) => ({ id: id(n), provider: 'claude', title, folder: '/w', project: 'p1', created: T0, used: T0 - n, state: 'idle', ...more });
  const list = [...LIST.filter(c => c.id === A || c.id === B), chat(1, 'Broken build'), chat(2, 'Nightly notes'), chat(3, 'Port scan'),
    chat(4, 'Late one', { state: 'turn', turnAt: T0 }), chat(5, 'Late two', { state: 'turn', turnAt: T0 }),
    ...Array.from({ length: 40 }, (_, i) => chat(10 + i, `Done ${i + 1}`))];
  await context.addInitScript(({ list, HISTORY, unseen }) => {
    if (!localStorage.getItem('p9-unseen')) localStorage.setItem('p9-unseen', JSON.stringify(unseen));
    let queue = [], wake = null;
    window.push = (...e) => { queue.push(...e); wake?.(); };
    window.p9 = { chat: async (action, body) => {
      if (action === 'list') return { status: 200, body: { conversations: list, lists: {} } };
      if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: 'P9 · Event Horizon', folder: '/w' }] } };
      if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: 8 } };
      if (action === 'events' && body.only) return { status: 200, body: { events: HISTORY.filter(e => body.only.includes(e.conversation)), cursor: 8 } };
      if (action === 'events') {
        if (!queue.length) await new Promise(r => { wake = r; });
        const events = queue.splice(0);
        return { status: 200, body: { events, cursor: Math.max(body.after, ...events.map(e => e.cursor)) } };
      }
      return new Promise(() => {});
    } };
  }, { list, HISTORY, unseen: { [id(1)]: 'failed', [id(2)]: 'done', [id(3)]: 'done', ...Object.fromEntries(list.slice(-40).map(c => [c.id, 'done'])) } });
  const open = async () => {
    const page = await context.newPage(); page.on('pageerror', e => errors.push(e.message));
    await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
    const center = page.locator('[data-slot="notification-center"]');
    return { page, center, bell: page.locator('[data-slot="bell"]'), row: title => center.locator('li', { hasText: title }),
      counted: n => page.locator(`[data-slot="bell"][aria-label="Notification Center${n ? ` (${n})` : ''}"]`).waitFor({ timeout: 5000 }) };
  };
  const one = await open(), two = await open();
  await one.counted(43); await two.counted(43);
  await one.bell.click(); await two.bell.click();
  // A turn ends and only the second window has heard of it when the first clears another chat.
  await two.page.evaluate(e => window.push(e), ev(9, id(4), 'turn-end', { stopReason: 'end_turn' }));
  await two.counted(44);
  await one.row('Nightly notes').getByRole('button', { name: 'Dismiss', exact: true }).click();
  await two.counted(43);
  assert.deepEqual([await two.row('Nightly notes').count(), await two.row('Late one').count()], [0, 1], 'its x: the other window drops that chat and keeps the one that finished');
  // Opening it is reading it.
  await one.row('Broken build').locator('[data-slot="center-chat"]').click();
  await two.counted(42);
  assert.equal(await two.row('Broken build').count(), 0, 'opened there, gone here');
  // Dismiss all: gone in the other window too, in a few draws, not one for each chat.
  await two.page.evaluate(() => { window.draws = 0; new MutationObserver(() => window.draws++).observe(document.querySelector('[data-slot="bell"]'), { attributeFilter: ['aria-label'] }); });
  await one.bell.click();
  await one.center.getByRole('button', { name: 'Dismiss all' }).click();
  await two.counted(0);
  const draws = await two.page.evaluate(() => window.draws);
  assert.ok(draws <= 5, `the other window drew ${draws} times for one Dismiss all`);
  // The next one to finish shows in both, though only the first window has heard of it.
  await one.page.evaluate(e => window.push(e), ev(10, id(5), 'turn-end', { stopReason: 'end_turn' }));
  await one.counted(1); await two.counted(1);
  assert.deepEqual(errors, []);
});

test('/next: P9\'s own events are notices kept in the bell: a chat it stopped for idle time or memory, near its memory limit, restarting, not answering and back up', { timeout: 60000 }, async (t) => {
  const { server, browser } = await openDist(t);
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  // The live poll as the daemon answers it: its boot on every reply; window.push(events, extra) adds one reply's fields
  // (closing, memory), window.boot is the daemon now running, window.fail(n) refuses the next n polls.
  await page.addInitScript(({ LIST, HISTORY }) => {
    let queue = [], extra = null, fail = 0, wake = null;
    window.boot = 1;
    window.push = (e = [], x = {}) => { queue.push(...e); extra = x; wake?.(); };
    window.fail = n => { fail = n; wake?.(); };
    window.p9 = { chat: async (action, body) => {
      if (action === 'machine' || action === 'machineLink') return { status: 404, body: {} };
      if (action === 'list') return { status: 200, body: { conversations: LIST, lists: {} } };
      if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: 'P9 · Event Horizon', folder: '/w' }] } };
      if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: 8 } };
      if (action === 'events' && body.only) return { status: 200, body: { events: HISTORY.filter(e => body.only.includes(e.conversation)), cursor: 8 } };
      if (action === 'events') {
        if (!fail && !queue.length && !extra) await new Promise(r => { wake = r; });
        if (fail) { fail -= 1; return { status: 503, body: { error: 'daemon-unavailable' } }; }
        const events = queue.splice(0), x = extra; extra = null;
        return { status: 200, body: { events, cursor: Math.max(body.after, ...events.map(e => e.cursor)), boot: window.boot, ...x } };
      }
      return new Promise(() => {});
    } };
  }, { LIST, HISTORY });
  await page.clock.install();
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  await page.getByText('Live commit is 4b33af2a.').waitFor({ timeout: 15000 });
  const toast = text => page.locator('[data-slot="toast"]', { hasText: text }).first().waitFor();
  // A Claude chat stopped for idle time, a Codex one for memory, an archived one (done with: nothing said), and the memory notice.
  const MEM = { at: Date.now(), kind: 'memory', level: 'warn', txt: 'P9 is near its memory limit: it uses 6.6 GB of its 8.0 GB memory cap.' };
  await page.evaluate(([e, x]) => window.push(e, x), [[ev(9, A, 'stopped', { result: 'stopped', by: 'idle', minutes: 61 }),
    ev(10, B, 'stopped', { result: 'stopped', by: 'memory' }), ev(11, C, 'stopped', { result: 'stopped', by: 'idle', minutes: 61 }),
    // A macro's end: finished and failed, each said once and kept.
    ev(12, A, 'macro', { run: { id: 'r1', macro: 'm1', name: 'Build', state: 'failed', code: 2 } }), ev(13, A, 'macro', { run: { id: 'r2', macro: 'm2', name: 'Lint', state: 'exited' } })], { health: { working: MEM } }]);
  const asked = Date.now();
  await toast('P9 is near its memory limit');
  assert.ok(Date.now() - asked < 4000, 'one machine: said at once, not after the wait for a name (5 s)');
  await toast('Claude chat “Deploy check” stopped after 61 minutes unused');
  await toast('Codex chat “Old chat” stopped to free memory');
  await toast('P9 is near its memory limit');
  await toast('Build failed with exit code 2');
  await toast('Lint finished');
  if (!process.env.GITHUB_ACTIONS) { await page.waitForTimeout(600); console.log('P9_SHOT notices-stopped ' + (await page.screenshot()).toString('base64')); }
  // Going down: said once, and the failed polls after it say nothing more; the new daemon's first reply says it is back.
  await page.evaluate(() => window.push([], { closing: true }));
  await toast('P9 is restarting or shutting down');
  await page.evaluate(() => { window.boot = 2; window.fail(3); window.push([]); });
  await toast('P9 restarted and is back up.');
  // Not answering with no word first (a crash): said after 30 s of it, then back on the same daemon.
  await page.evaluate(() => window.fail(1000));
  await page.waitForTimeout(300); // the first failed poll starts the 30 s, counted second by second: runFor, not one jump
  await page.clock.runFor(20000);
  assert.equal(await page.locator('[data-slot="toast"]', { hasText: "P9 isn't answering" }).count(), 0, 'not before 30 s');
  await page.clock.runFor(11000);
  await page.locator('[data-slot="toast"]', { hasText: "P9 isn't answering" }).first().waitFor({ timeout: 45000 });
  await page.evaluate(() => { window.fail(0); window.push([]); });
  await toast('P9 is answering again.');
  const center = page.locator('[data-slot="notification-center"]'), kept = center.locator('[data-slot="center-notice"]');
  await page.locator('[data-slot="bell"]').click();
  await kept.first().waitFor();
  // L88: P9 down, closing and back are one reading: the newest replaces the one before, so the bell keeps only where it is now.
  // The memory warning was the P9 before the restart's: the new one does not report it, so it is gone.
  assert.deepEqual((await kept.allInnerTexts()).sort(), [
    'Claude chat “Deploy check” stopped after 61 minutes unused, to free its agent. A message resumes it.\nchat stopped · just now',
    'Codex chat “Old chat” stopped to free memory. A message resumes it.\nchat stopped · just now',
    'Build failed with exit code 2\nmacro · just now',
    'Lint finished\nmacro · just now',
    'P9 is answering again.\nP9 · just now'].sort(), 'each said once and kept in the bell, P9\'s own state only as it is now; the archived chat says nothing');
  if (!process.env.GITHUB_ACTIONS) { await page.waitForTimeout(600); console.log('P9_SHOT notices-center ' + (await page.screenshot()).toString('base64')); }
  assert.deepEqual(errors, []);
});

test('/next: P9\'s health readings are notices said once each way: total memory at the cap, P9 answering slowly, and back to normal; a back notice the window never heard go wrong says nothing; P9\'s own failures too', { timeout: 60000 }, async (t) => {
  const { server, browser } = await openDist(t);
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  // The live poll as the daemon answers it: window.health rides on every reply, as the daemon's does; window.poll() answers once more.
  await page.addInitScript(({ LIST, HISTORY }) => {
    let wake = null, more = 0;
    window.health = { working: { at: 1, kind: 'memory', level: 'ok', txt: 'P9\'s memory in use is back under its limit: 1.0 GB of 8.0 GB.' } };
    window.poll = () => { more += 1; wake?.(); };
    window.p9 = { chat: async (action, body) => {
      if (action === 'machine' || action === 'machineLink') return { status: 404, body: {} };
      if (action === 'list') return { status: 200, body: { conversations: LIST, lists: {} } };
      if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: 'P9 · Event Horizon', folder: '/w' }] } };
      if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: 8 } };
      if (action === 'events' && body.only) return { status: 200, body: { events: HISTORY.filter(e => body.only.includes(e.conversation)), cursor: 8 } };
      if (action === 'events') {
        if (!more) await new Promise(r => { wake = r; });
        more -= 1;
        return { status: 200, body: { events: [], cursor: body.after, boot: 1, health: window.health } };
      }
      return new Promise(() => {});
    } };
  }, { LIST, HISTORY });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  await page.getByText('Live commit is 4b33af2a.').waitFor({ timeout: 15000 });
  const toasts = page.locator('[data-slot="toast"]'), toast = text => toasts.filter({ hasText: text }).first().waitFor();
  const NOW = Date.now(), MIN = 60000;
  const TOTAL = { at: NOW - 3 * MIN, restart: true, kind: 'memory', level: 'warn', txt: 'P9\'s total memory is at its limit: 8.1 GB of 8.1 GB, 5.0 GB of it file cache the system can free. P9 slows down while it frees it. If P9 feels slow, stop chats you are not using or restart P9 (Settings > Maintenance > Restart daemon).' };
  const SLOW = { at: NOW - 2 * MIN, restart: true, kind: 'P9', level: 'warn', txt: 'P9 is answering slowly: it fell up to 5.2 s behind. Screens and chats lag. Stop chats you are not using; if it goes on, restart P9 (Settings > Maintenance > Restart daemon).' };
  const FAILED = { at: NOW - 2 * MIN, restart: true, kind: 'P9', level: 'bad', txt: 'P9 could not save part of a chat (database or disk is full), so chat history may have gaps. Check the disk has free space, then restart P9 (Settings > Maintenance > Restart daemon).' };
  // The stale back notice on the first replies: this window never heard memory go wrong, so nothing is said.
  await page.evaluate(() => { window.poll(); window.poll(); });
  await page.waitForTimeout(500);
  assert.equal(await toasts.count(), 0, 'a back notice alone says nothing');
  // Both go wrong; three more replies carry the same notices: each is said once.
  // A failure P9 only logged (failures.mjs: a chat event not saved) rides the same way, said once.
  await page.evaluate(([a, b, c]) => { window.health = { ...window.health, total: a, loop: b, ledger: c }; window.poll(); window.poll(); window.poll(); }, [TOTAL, SLOW, FAILED]);
  await toast('P9\'s total memory is at its limit');
  await toast('P9 is answering slowly');
  await toast('P9 could not save part of a chat');
  await page.waitForTimeout(500);
  assert.deepEqual([await toasts.filter({ hasText: 'total memory is at' }).count(), await toasts.filter({ hasText: 'answering slowly' }).count(), await toasts.filter({ hasText: 'could not save' }).count()], [1, 1, 1], 'once each, not on every reply');
  if (!process.env.GITHUB_ACTIONS) {
    console.log('P9_SHOT health-desktop ' + (await page.screenshot()).toString('base64'));
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(400);
    console.log('P9_SHOT health-phone ' + (await page.screenshot()).toString('base64'));
    await page.setViewportSize({ width: 1440, height: 900 });
  }
  // Back to normal: once each.
  await page.evaluate(() => { window.health = { ...window.health, total: { at: Date.now(), kind: 'memory', level: 'ok', txt: 'P9\'s total memory is back under its limit: 3.9 GB of 8.1 GB.' }, loop: { at: Date.now() + 1, kind: 'P9', level: 'ok', txt: 'P9 is answering at normal speed again.' } }; window.poll(); window.poll(); });
  await toast('P9\'s total memory is back under its limit');
  await toast('P9 is answering at normal speed again.');
  const kept = page.locator('[data-slot="notification-center"] [data-slot="center-notice"]');
  await page.locator('[data-slot="bell"]').click();
  await kept.first().waitFor();
  // A reading's return replaces its warning in the bell; each row says how long ago it happened.
  assert.deepEqual((await kept.allInnerTexts()).sort(), [FAILED.txt + '\nP9 · 2m ago',
    'P9\'s total memory is back under its limit: 3.9 GB of 8.1 GB.\nmemory · just now', 'P9 is answering at normal speed again.\nP9 · just now'].sort(), 'each kept once in the bell, the newer of one reading replacing the older; the stale back notice is not');
  if (!process.env.GITHUB_ACTIONS) { await page.waitForTimeout(600); console.log('P9_SHOT bell-times-center ' + (await page.screenshot()).toString('base64')); }
  // A notice that asks for a restart opens with its time and a Restart P9 button, which runs Settings' restart.
  await page.evaluate(() => { window.restarts = 0; window.p9.restartService = async () => (window.restarts += 1, { restarted: true }); });
  await kept.filter({ hasText: 'could not save' }).locator('[data-slot="center-notice-open"]').click();
  const win = page.locator('[data-slot="alert-window"]');
  assert.match(await win.locator('[data-slot="alert-when"]').innerText(), /\(2m ago\)$/);
  if (!process.env.GITHUB_ACTIONS) { await page.waitForTimeout(400); console.log('P9_SHOT bell-restart-window ' + (await page.screenshot()).toString('base64')); }
  await win.getByRole('button', { name: 'Restart P9' }).click();
  await toast('P9 restarted.');
  assert.equal(await page.evaluate(() => window.restarts), 1);
  // A back notice asks for nothing: no Restart P9 in its window.
  await page.locator('[data-slot="bell"]').click();
  await kept.filter({ hasText: 'normal speed again' }).locator('[data-slot="center-notice-open"]').click();
  await win.getByText('just now').waitFor();
  assert.equal(await win.getByRole('button', { name: 'Restart P9' }).count(), 0);
    assert.deepEqual(errors, []);
});

test('/next: a memory notice that names a chat and its command opens the chat, or stops the command alone', { timeout: 60000 }, async (t) => {
  const { server, browser } = await openDist(t);
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(({ LIST, HISTORY }) => {
    let health = null, wake = null;
    window.stops = []; window.answer = { status: 200, body: { stopped: true } };
    window.push = h => { health = h; wake?.(); };
    window.p9 = { chat: async (action, body) => {
      if (action === 'machine' || action === 'machineLink') return { status: 404, body: {} };
      if (action === 'list') return { status: 200, body: { conversations: LIST, lists: {} } };
      if (action === 'projects') return { status: 200, body: { projects: [] } };
      if (action === 'stopCommand') { window.stops.push(body); return window.answer; }
      if (action === 'events' && body.only) return { status: 200, body: { events: HISTORY.filter(e => body.only.includes(e.conversation)), cursor: 8 } };
      if (action === 'events') {
        if (!health) await new Promise(r => { wake = r; });
        const h = health; health = null;
        return { status: 200, body: { events: [], cursor: body.after, boot: 1, health: h } };
      }
      return new Promise(() => {});
    } };
  }, { LIST, HISTORY });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  await page.getByText('Live commit is 4b33af2a.').waitFor({ timeout: 15000 });
  const command = { pid: 4242, start: '991', text: 'python3 load.py' }, win = page.locator('[data-slot="alert-window"]');
  const kept = page.locator('[data-slot="notification-center"] [data-slot="center-notice"]').filter({ hasText: 'python3 load.py' });
  const show = async (at) => {
    await page.evaluate(n => window.push({ machine: n }), { at, kind: 'memory', level: 'warn', chat: B, command, txt: 'This computer is short of memory. The chat “Old chat” is using the most new memory: its command python3 load.py grew by 3.0 GB.' });
    await page.locator('[data-slot="toast"]', { hasText: 'python3 load.py' }).first().waitFor();
    await page.locator('[data-slot="bell"]').click();
    await kept.locator('[data-slot="center-notice-open"]').click();
    await win.waitFor();
  };
  const at = Date.now();
  await show(at);
  if (!process.env.GITHUB_ACTIONS) { await page.waitForTimeout(400); console.log('P9_SHOT memory-command-window ' + (await page.screenshot()).toString('base64')); }
  await win.getByRole('button', { name: 'Stop command' }).click();
  await page.locator('[data-slot="toast"]', { hasText: 'Stopped python3 load.py.' }).first().waitFor();
  assert.deepEqual(await page.evaluate(() => window.stops), [{ id: B, pid: 4242, start: '991' }]);
  // Ended by itself since: said so, with nothing failed.
  await page.evaluate(() => { window.answer = { status: 409, body: { error: 'command-gone' } }; });
  await show(at + 1);
  await win.getByRole('button', { name: 'Stop command' }).click();
  await page.locator('[data-slot="toast"]', { hasText: 'python3 load.py had already ended.' }).first().waitFor();
  await show(at + 2);
  await win.getByRole('button', { name: 'Open chat' }).click();
  await win.waitFor({ state: 'detached' });
  await page.locator('[data-slot="bell"]').waitFor();
  assert.equal(await page.evaluate(() => window.stops.length), 2, 'opening the chat stops nothing');
  assert.deepEqual(errors, []);
});

test('/next: a notice opens its one-notice window from its toast or its row in the center; Back and Dismiss return to the center', { timeout: 60000 }, async (t) => {
  const { server, browser } = await openDist(t);
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(({ LIST, HISTORY }) => {
    const ST = { root: '/w', branch: 'main', isDefault: true, defaultBranch: 'main', head: 'abc1234', remote: 'origin', upstream: 'origin/main', upRemote: 'origin', upBranch: 'main',
      ahead: 0, behind: 1, stamp: 's1', files: [] };
    let queue = [], wake = null;
    window.push = (...e) => { queue.push(...e); wake?.(); };
    window.p9 = { chat: async (action, body) => {
      if (action === 'list') return { status: 200, body: { conversations: LIST, lists: {} } };
      if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: 'P9 · Event Horizon', folder: '/w' }] } };
      if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: 8 } };
      if (action === 'events' && body.only) return { status: 200, body: { events: HISTORY.filter(e => body.only.includes(e.conversation)), cursor: 8 } };
      if (action === 'events') {
        if (!queue.length) await new Promise(r => { wake = r; });
        const events = queue.splice(0);
        return { status: 200, body: { events, cursor: Math.max(body.after, ...events.map(e => e.cursor)) } };
      }
      if (action === 'gitStatus') return { status: 200, body: ST };
      if (action === 'macros') return { status: 200, body: { macros: [] } };
      if (action === 'macroRuns') return { status: 200, body: { runs: [] } };
      if (action === 'chatFolder') return { status: 200, body: { folder: '/w', branch: 'main', cursor: 8 } };
      if (action === 'gitAct') return { status: 409, body: { error: 'step-failed', step: 'pull', output: 'not possible to fast-forward' } };
      return new Promise(() => {});
    } };
  }, { LIST, HISTORY });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  const bell = page.locator('[data-slot="bell"]'), center = page.locator('[data-slot="notification-center"]'), win = page.locator('[data-slot="alert-window"]');
  const pull = page.locator('[data-slot="git-go"]').filter({ hasText: 'Pull' });
  await pull.waitFor({ timeout: 15000 });
  await pull.click();
  const toast = page.locator('[data-slot="toast"][data-type="warning"]');
  await toast.locator('[data-slot="toast-action"]', { hasText: 'Open' }).click();
  await win.waitFor();
  assert.equal(await win.getByRole('heading').innerText(), 'git', 'the kind is the title');
  assert.equal(await win.getAttribute('data-level'), 'warn');
  await win.getByText('The pull step failed: not possible to fast-forward').waitFor();
  assert.equal(await win.getByRole('button', { name: 'Back' }).count(), 0, 'opened from its toast: nothing to go back to');
  if (!process.env.GITHUB_ACTIONS) { await page.waitForTimeout(800); console.log('P9_SHOT alert ' + (await page.screenshot()).toString('base64')); }
  await page.keyboard.press('Escape');
  await win.waitFor({ state: 'detached' });
  await page.locator('[data-slot="bell"][aria-label="Notification Center (1)"]').waitFor(); // closing is not dismissing
  await bell.click();
  await center.locator('[data-slot="center-notice-open"]').click();
  await center.waitFor({ state: 'detached' });
  await win.getByRole('button', { name: 'Back' }).click();
  await win.waitFor({ state: 'detached' });
  await center.locator('[data-slot="center-notice-open"]').click();
  await win.getByRole('button', { name: 'Dismiss' }).click();
  await win.waitFor({ state: 'detached' });
  await center.getByText('Nothing waiting on you.').waitFor();
  assert.equal(await bell.getAttribute('aria-label'), 'Notification Center', 'dismissed from its window, it leaves the center');
  // Its window's code did not load: nothing is said until a notice is opened, Close takes that back, Try again opens it.
  await page.route(/\/bell-windows[-.][^/]*\.js(\?.*)?$/, (route) => route.abort());
  await page.reload();
  const failed = page.locator('[data-slot="part-failed"]');
  await failed.waitFor({ state: 'attached', timeout: 15000 });
  assert.equal(await failed.isVisible(), false, 'no line nobody asked for');
  await pull.click();
  await toast.locator('[data-slot="toast-action"]', { hasText: 'Open' }).click();
  await failed.waitFor({ state: 'visible', timeout: 5000 });
  if (!process.env.GITHUB_ACTIONS) { await page.waitForTimeout(400); console.log('P9_SHOT alert-not-loaded ' + (await page.screenshot()).toString('base64')); }
  // The notice it was opened from is still up: the line is above it, so its buttons can be pressed.
  await failed.getByRole('button', { name: 'Close' }).click();
  await failed.waitFor({ state: 'hidden', timeout: 5000 });
  await bell.click();
  await center.locator('[data-slot="center-notice-open"]').click();
  await failed.waitFor({ state: 'visible', timeout: 5000 });
  await page.unrouteAll();
  await failed.getByRole('button', { name: 'Try again' }).click();
  await win.getByText('The pull step failed: not possible to fast-forward').waitFor({ timeout: 15000 });
  assert.deepEqual(errors, []);
});

test('/next: a press on the toast stack does not close an open dialog', { timeout: 60000 }, async (t) => {
  const { server, browser } = await openDist(t);
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(({ LIST, HISTORY }) => {
    const ST = { root: '/w', branch: 'main', isDefault: true, defaultBranch: 'main', head: 'abc1234', remote: 'origin', upstream: 'origin/main', upRemote: 'origin', upBranch: 'main',
      ahead: 0, behind: 1, stamp: 's1', files: [] };
    let queue = [], wake = null;
    window.push = (...e) => { queue.push(...e); wake?.(); };
    window.p9 = { chat: async (action, body) => {
      if (action === 'list') return { status: 200, body: { conversations: LIST, lists: {} } };
      if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: 'P9 · Event Horizon', folder: '/w' }] } };
      if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: 8 } };
      if (action === 'events' && body.only) return { status: 200, body: { events: HISTORY.filter(e => body.only.includes(e.conversation)), cursor: 8 } };
      if (action === 'events') {
        if (!queue.length) await new Promise(r => { wake = r; });
        const events = queue.splice(0);
        return { status: 200, body: { events, cursor: Math.max(body.after, ...events.map(e => e.cursor)) } };
      }
      if (action === 'gitStatus') return { status: 200, body: ST };
      if (action === 'macros') return { status: 200, body: { macros: [] } };
      if (action === 'macroRuns') return { status: 200, body: { runs: [] } };
      if (action === 'chatFolder') return { status: 200, body: { folder: '/w', branch: 'main', cursor: 8 } };
      if (action === 'gitAct') return { status: 409, body: { error: 'step-failed', step: 'pull', output: 'not possible to fast-forward' } };
      return new Promise(() => {});
    } };
  }, { LIST, HISTORY });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  const center = page.locator('[data-slot="notification-center"]'), pull = page.locator('[data-slot="git-go"]').filter({ hasText: 'Pull' });
  await pull.waitFor({ timeout: 15000 });
  await pull.click();
  const toast = page.locator('[data-slot="toast"][data-type="warning"]');
  await toast.waitFor();
  await page.locator('[data-slot="bell"]').click(); // the dialog opens after the toast is up
  await center.waitFor();
  await page.waitForTimeout(300);
  await toast.locator('[data-slot="toast-close"]').click({ force: true });
  await toast.waitFor({ state: 'detached' });
  await page.waitForTimeout(400); // a close would have started by now
  assert.equal(await center.count(), 1, 'the center stays open');
  assert.equal(await center.getAttribute('data-closed'), null, 'and is not closing');
  assert.deepEqual(errors, []);
});

test('/next: a toast raised before Settings opened is on top of it, and a plain click on its Open opens its notice', { timeout: 60000 }, async (t) => {
  const { server, browser } = await openDist(t);
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(({ LIST, HISTORY }) => {
    const ST = { root: '/w', branch: 'main', isDefault: true, defaultBranch: 'main', head: 'abc1234', remote: 'origin', upstream: 'origin/main', upRemote: 'origin', upBranch: 'main',
      ahead: 0, behind: 1, stamp: 's1', files: [] };
    let queue = [], wake = null;
    window.push = (...e) => { queue.push(...e); wake?.(); };
    window.p9 = { chat: async (action, body) => {
      if (action === 'list') return { status: 200, body: { conversations: LIST, lists: {} } };
      if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: 'P9 · Event Horizon', folder: '/w' }] } };
      if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: 8 } };
      if (action === 'events' && body.only) return { status: 200, body: { events: HISTORY.filter(e => body.only.includes(e.conversation)), cursor: 8 } };
      if (action === 'events') {
        if (!queue.length) await new Promise(r => { wake = r; });
        const events = queue.splice(0);
        return { status: 200, body: { events, cursor: Math.max(body.after, ...events.map(e => e.cursor)) } };
      }
      if (action === 'gitStatus') return { status: 200, body: ST };
      if (action === 'macros') return { status: 200, body: { macros: [] } };
      if (action === 'macroRuns') return { status: 200, body: { runs: [] } };
      if (action === 'chatFolder') return { status: 200, body: { folder: '/w', branch: 'main', cursor: 8 } };
      if (action === 'gitAct') return { status: 409, body: { error: 'step-failed', step: 'pull', output: 'not possible to fast-forward' } };
      return new Promise(() => {});
    } };
  }, { LIST, HISTORY });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  // A notice raised, then Settings opened over it: the toast is still what a
  // person's click at its middle hits, and a plain click on its Open (no force) opens its notice over Settings.
  const pull = page.locator('[data-slot="git-go"]').filter({ hasText: 'Pull' });
  await pull.waitFor({ timeout: 15000 });
  await pull.click();
  const toast = page.locator('[data-slot="toast"][data-type="warning"]');
  await toast.waitFor();
  const title = (await toast.locator('[data-slot="toast-title"]').textContent()).trim();
  await toast.hover();
  await page.getByRole('button', { name: 'Settings', exact: true }).first().click();
  const win = page.locator('[data-slot="settings-window"]');
  await win.waitFor({ timeout: 15000 });
  await page.waitForTimeout(400); // the window's fade-in done, so the hit test reads the screen as drawn
  await toast.hover(); // opening Settings moved the pointer off it: hover again so its timer holds until the click
  assert.equal(await toast.evaluate((el) => { const r = el.getBoundingClientRect(); return el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)); }), true, 'the toast is on top of Settings');
  await toast.locator('[data-slot="toast-action"]', { hasText: 'Open' }).click({ timeout: 5000 });
  const notice = page.locator('[data-slot="alert-window"]');
  await notice.waitFor({ timeout: 5000 });
  assert.ok((await notice.textContent()).includes(title), 'its notice opens: ' + title);
  assert.deepEqual(errors, []);
});

test('/next: Ctrl+K opens the command list: its commands with their keys, then the open chats; typing narrows it, Enter runs the row', { timeout: 60000 }, async (t) => {
  const { server, browser } = await openDist(t);
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(({ LIST, HISTORY }) => {
    window.p9 = { chat: async (action, body) => {
      if (action === 'list') return { status: 200, body: { conversations: LIST, lists: {} } };
      if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: 'P9 · Event Horizon', folder: '/w' }] } };
      if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: 8 } };
      if (action === 'events' && body.only) return { status: 200, body: { events: HISTORY.filter(e => body.only.includes(e.conversation)), cursor: 8 } };
      return new Promise(() => {});
    } };
  }, { LIST, HISTORY });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  await page.locator('[data-slot="bell"]').waitFor({ timeout: 15000 });
  const box = page.getByRole('combobox', { name: 'Search commands and chats' }), rows = page.locator('[data-slot="command-item"]');
  const labels = async () => (await rows.locator('span.truncate').allInnerTexts());
  await page.keyboard.press('Control+KeyK');
  await box.waitFor();
  const all = await labels();
  assert.deepEqual(all.slice(0, 14), ['Notification Center', 'Chats sidebar', 'Chat Focus', 'Dev Focus', 'Bento', 'Settings', 'Usage', 'GitHub', 'Library', 'Stop all sessions', 'Toggle files pane', 'Browse files', 'Toggle chat split', 'Reload window'],
    'the commands first (each focus mode, as none is switched off); of Maintenance only Reload window, as the page has no desktop calls');
  assert.deepEqual(all.slice(14).sort(), ['Deploy check', 'Old chat'], 'then the open chats, no archived one, no Anymouse and no New chat rows before the agents answer');
  assert.equal(await rows.first().locator('[data-slot="command-shortcut"]').innerText(), 'Ctrl Shift N', 'a command shows its key');
  assert.ok(!all.includes('Command list'), 'Ctrl+K itself is not a row');
  await box.fill('old');
  await page.waitForFunction(() => document.querySelectorAll('[data-slot="command-item"]').length === 1);
  assert.match(await rows.first().innerText(), /Old chat[\s\S]*No project · /, 'a chat row says where it lives and when');
  if (!process.env.GITHUB_ACTIONS) { await box.fill(''); await page.waitForTimeout(500); console.log('P9_SHOT commands ' + (await page.screenshot()).toString('base64')); await box.fill('old'); }
  await page.keyboard.press('Enter');
  await box.waitFor({ state: 'detached' });
  await page.locator('[data-active="true"]').filter({ hasText: 'Old chat' }).waitFor({ timeout: 5000 });
  await page.keyboard.press('Control+KeyK');
  await box.fill('zzz');
  await page.getByText('Nothing matches.').waitFor();
  await box.fill('settings');
  await page.keyboard.press('Enter');
  await page.locator('[data-slot="settings-window"]').waitFor({ timeout: 5000 });
  await page.keyboard.press('Escape');
  await page.locator('[data-slot="settings-window"]').waitFor({ state: 'detached' });
  await page.keyboard.press('Control+KeyK');
  await box.waitFor();
  await page.keyboard.press('Control+KeyK');
  await box.waitFor({ state: 'detached' });
  await page.keyboard.press('Control+KeyK');
  await box.fill('notification');
  await page.keyboard.press('Enter');
  await page.locator('[data-slot="notification-center"]').waitFor({ timeout: 5000 });
  await page.keyboard.press('Escape');
  // Toggle files pane: Files counts as open only while the side cards show it.
  const files = page.locator('[data-slot="files-panel"]'), filesRow = async () => { await page.keyboard.press('Control+KeyK'); await box.fill('files pane'); await page.keyboard.press('Enter'); await box.waitFor({ state: 'detached' }); };
  // Browse files, before Files was ever opened (its code still loading): Files opens with its search box ready to type in.
  await page.keyboard.press('Control+KeyK'); await box.fill('browse files'); await page.keyboard.press('Enter');
  await files.waitFor({ timeout: 5000 });
  await page.waitForFunction(() => document.activeElement?.getAttribute('aria-label') === 'Search files', null, { timeout: 5000 });
  await filesRow();
  await files.waitFor({ state: 'hidden' });
  await filesRow();
  await files.waitFor({ timeout: 5000 });
  await page.getByRole('button', { name: 'Toggle side cards' }).click();
  await files.waitFor({ state: 'hidden' });
  await filesRow();
  await files.waitFor({ timeout: 5000 });
  await filesRow();
  await files.waitFor({ state: 'hidden' });
  // Toggle chat split: the other chat opens in a right pane, and the row closes it again.
  const right = page.locator('[data-slot="split-pane"] [data-slot="chat-main"]'), splitRow = async () => { await page.keyboard.press('Control+KeyK'); await box.fill('chat split'); await page.keyboard.press('Enter'); await box.waitFor({ state: 'detached' }); };
  await splitRow();
  await right.waitFor({ timeout: 5000 });
  if (!process.env.GITHUB_ACTIONS) { await page.waitForTimeout(500); console.log('P9_SHOT commands-split ' + (await page.screenshot()).toString('base64')); }
  await splitRow();
  await right.waitFor({ state: 'detached' });
  assert.deepEqual(errors, []);
});

test('/next: the project switcher, model menu and command list by keyboard: the arrows, Home and End move the row a screen reader hears, Enter picks, Escape hands focus back', { timeout: 60000 }, async (t) => {
  const { server, browser } = await openDist(t);
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(({ LIST, HISTORY }) => {
    const lists = { claude: { state: 'ok', at: 1, def: { model: 'm1', pickers: {} }, model: { current: 'm1', options: [1, 2, 3, 4].map((n) => ({ value: 'm' + n, name: 'Model ' + n })) }, pickers: [] } };
    window.p9 = { chat: async (action, body) => {
      if (action === 'agents') return { status: 200, body: { agents: [{ id: 'claude', name: 'Claude', short: 'Claude', first: 'Manual', modes: [] }] } };
      if (action === 'list') return { status: 200, body: { conversations: LIST, lists } };
      if (action === 'newChatDefaults') return { status: 200, body: {} };
      if (action === 'projects') return { status: 200, body: { projects: [1, 2, 3].map((n) => ({ id: 'p' + n, name: 'Project ' + n, folder: '/w' + n })) } };
      if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: 8 } };
      if (action === 'events' && body.only) return { status: 200, body: { events: HISTORY.filter(e => body.only.includes(e.conversation)), cursor: 8 } };
      return new Promise(() => {});
    } };
  }, { LIST, HISTORY });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  await page.locator('[data-slot="bell"]').waitFor({ timeout: 15000 });
  // The row the search box names to a screen reader, which is also the one drawn as selected; focus stays in the box.
  const on = async (key, box, row) => {
    await page.keyboard.press(key);
    await page.waitForFunction(({ box, row }) => { const a = document.activeElement, r = document.getElementById(a?.getAttribute('aria-activedescendant'));
      return a.getAttribute('aria-label') === box && a.getAttribute('role') === 'combobox' && r?.getAttribute('role') === 'option' && r.getAttribute('aria-selected') === 'true' && r.innerText.trim().startsWith(row); }, { box, row }, { timeout: 5000 })
      .catch(async () => assert.fail(`${box}: ${key} should land on ${row}, not ` + await page.evaluate(() => document.activeElement.outerHTML.slice(0, 300))));
  };
  const focused = (l) => l.evaluate((el) => new Promise((ok) => { const end = Date.now() + 5000, look = () => (document.activeElement === el || Date.now() > end ? ok(document.activeElement === el) : setTimeout(look, 30)); look(); }));
  const box = (name) => page.getByRole('combobox', { name });

  const projects = page.getByRole('button', { name: 'Switch project' });
  await projects.click();
  await box('Search projects').waitFor();
  assert.equal(await focused(box('Search projects')), true, 'the project switcher opens with its search box ready');
  for (const [key, row] of [['ArrowDown', 'All projects'], ['ArrowDown', 'Project 1'], ['ArrowUp', 'All projects'], ['End', 'Project 3'], ['Home', 'Add project']]) await on(key, 'Search projects', row);
  await page.keyboard.press('Escape');
  await box('Search projects').waitFor({ state: 'detached' });
  assert.equal(await focused(projects), true, 'Escape closes the switcher and hands focus back to its button');

  const models = page.locator('[data-slot="model-menu-trigger"]').first();
  await models.click();
  await page.locator('[data-slot="model-agent-rail"]').getByRole('button', { name: 'Claude', exact: true }).click();
  await box('Search models').focus();
  for (const [key, row] of [['ArrowDown', 'Model 2'], ['End', 'Model 4'], ['Home', 'Model 1'], ['ArrowDown', 'Model 2']]) await on(key, 'Search models', row);
  await page.keyboard.press('Enter');
  await models.filter({ hasText: 'Model 2' }).waitFor({ timeout: 5000 });
  await page.keyboard.press('Escape');
  await box('Search models').waitFor({ state: 'detached' });
  assert.equal(await focused(models), true, 'Escape closes the model menu and hands focus back to its button');

  await page.keyboard.press('Control+KeyK');
  await box('Search commands and chats').waitFor();
  assert.equal(await focused(box('Search commands and chats')), true, 'the command list opens with its search box ready');
  await on('ArrowDown', 'Search commands and chats', 'Chats sidebar');
  await on('Home', 'Search commands and chats', 'Notification Center');
  await page.keyboard.press('Escape');
  await box('Search commands and chats').waitFor({ state: 'detached' });
  assert.equal(await focused(models), true, 'Escape closes the command list and hands focus back to where it was');
  assert.deepEqual(errors, []);
});

test('/next: Ctrl+K starts a chat on each agent, runs this chat\'s macros and the Maintenance fixes; Stop all sessions opens Settings at Sessions, whose Stop all asks once, stops every session and keeps Persistent', { timeout: 60000 }, async (t) => {
  const { server, browser } = await openDist(t);
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(({ LIST, HISTORY }) => {
    window.calls = []; window.modes = []; window.restarts = 0; window.stopAnswer = { status: 409, body: { error: 'stop-all-running' } };
    window.p9 = {
      lifecycle: async (action, body) => { window.modes.push([action, body]); return { ok: true }; },
      restartService: async () => { window.restarts++; return { restarted: true }; },
      chat: async (action, body) => {
        window.calls.push([action, body]);
        if (action === 'list') return { status: 200, body: { conversations: LIST, lists: {} } };
        if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: 'P9 · Event Horizon', folder: '/w' }] } };
        if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: 8 } };
        if (action === 'events' && body.only) return { status: 200, body: { events: HISTORY.filter(e => body.only.includes(e.conversation)), cursor: 8 } };
        if (action === 'agents') return { status: 200, body: { agents: [{ id: 'claude', name: 'Claude Code', short: 'Claude', modes: [] }, { id: 'codex', name: 'Codex CLI', short: 'Codex', modes: [] }] } };
        if (action === 'macros') return { status: 200, body: { macros: body.id === 'p1' ? [{ id: 'm1', rev: 1, name: 'Run tests', kind: 'command', command: 'pnpm t' }] : [] } };
        if (action === 'macroRuns') return { status: 200, body: { runs: [] } };
        if (action === 'runMacro') return { status: 201, body: { run: { id: 'r1', macro: 'm1', state: 'running', started: Date.now() } } };
        if (action === 'newChatDefaults') return { status: 200, body: {} };
        if (action === 'create') return { status: 500, body: { error: 'test-stops-here' } };
        if (action === 'stopAll') return window.stopAnswer;
        return new Promise(() => {});
      },
    };
  }, { LIST, HISTORY: [...HISTORY, ev(9, A, 'restart-request', { reason: 'a new MCP tool' })] });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  await page.locator('[data-slot="bell"]').waitFor({ timeout: 15000 });
  await page.waitForFunction(() => window.modes.length === 1);
  assert.deepEqual(await page.evaluate(() => window.modes), [['mode', { persistent: true }]], 'the desktop is told the mode at the start: Persistent when never chosen');
  const box = page.getByRole('combobox', { name: 'Search commands and chats' }), rows = page.locator('[data-slot="command-item"]');
  const run = async (q, label) => {
    await page.keyboard.press('Control+KeyK'); await box.fill(q);
    const row = rows.filter({ hasText: label }); await row.first().waitFor({ timeout: 5000 });
    return row;
  };
  // The chat's macros come with its card's read; the agents with GET /agents.
  await (await run('deploy', 'Deploy check')).first().click();
  // An agent's restart request: its notice has Restart P9 (pressed below, after Ctrl K's own restart).
  const asked = page.locator('[data-slot="chat-notice"]', { hasText: 'The agent asks you to restart P9: a new MCP tool' });
  await asked.waitFor({ timeout: 5000 });
  const macro = await run('run tests', 'Run tests');
  assert.equal(await macro.locator('[data-slot="command-shortcut"]').innerText(), 'Macro', 'a macro row says it is one');
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => window.calls.some(([a]) => a === 'runMacro'));
  assert.deepEqual(await page.evaluate(() => { const { op, ...b } = window.calls.find(([a]) => a === 'runMacro')[1]; return b; }),
    { id: '11111111-1111-4111-8111-111111111111', macro: 'm1', rev: 1, trigger: 'click' }, 'the row runs the macro as the card\'s Run does');
  await page.keyboard.press('Control+KeyK'); await box.fill('new');
  await rows.filter({ hasText: 'New Codex chat' }).waitFor({ timeout: 5000 });
  assert.deepEqual(await rows.locator('span.truncate').allInnerTexts(), ['New Claude chat', 'New Codex chat'], 'a New chat row for each agent this computer has');
  await rows.filter({ hasText: 'New Codex chat' }).click();
  await page.waitForFunction(() => window.calls.some(([a]) => a === 'create'));
  assert.equal(await page.evaluate(() => window.calls.find(([a]) => a === 'create')[1].provider), 'codex', 'it starts on that agent');
  assert.equal(await page.evaluate(() => window.calls.find(([a]) => a === 'create')[1].project), undefined, 'All projects is picked: no project, as New chat');
  await (await run('restart', 'Restart daemon')).first().click();
  await page.waitForFunction(() => window.restarts === 1);
  await page.locator('[data-slot="toast"]').filter({ hasText: 'P9 restarted.' }).waitFor({ timeout: 5000 });
  await asked.getByRole('button', { name: 'Restart P9' }).click();
  await page.waitForFunction(() => window.restarts === 2);
  // Sessions in Settings → General, from Ctrl K; no Stop all button in the top bar.
  assert.equal(await page.getByRole('button', { name: 'Stop all', exact: true }).count(), 0, 'no Stop all in the top bar');
  const dlg = page.locator('[data-slot="settings-window"] [data-slot="session-controls"]');
  await (await run('stop all', 'Stop all sessions')).first().click();
  await dlg.waitFor();
  await page.waitForTimeout(200);
  assert.ok(await dlg.evaluate(el => { const a = el.getBoundingClientRect(), b = el.closest('section').getBoundingClientRect(); return a.top >= b.top - 1 && a.top < b.bottom; }), 'Sessions is scrolled into view');
  for (const c of ['Close Window', 'Quit UI', 'Stop session']) await dlg.getByText(c, { exact: true }).waitFor();
  await dlg.getByText('Persistent is the default.').waitFor();
  await dlg.getByRole('checkbox', { name: 'Persistent' }).click();
  await dlg.getByText('Dies with app is on.').waitFor();
  assert.deepEqual(await page.evaluate(() => [window.modes.at(-1), localStorage.getItem('p9-session-mode')]), [['mode', { persistent: false }], 'dies-with-app'],
    'Persistent off is kept under the old screen\'s key and told to the desktop');
  await dlg.getByRole('button', { name: 'Stop all', exact: true }).click();
  await dlg.getByText('Stop every agent, script and terminal P9 started?').waitFor();
  if (!process.env.GITHUB_ACTIONS) { await page.waitForTimeout(400); console.log('P9_SHOT session-controls ' + (await page.screenshot()).toString('base64')); }
  await dlg.getByRole('button', { name: 'Keep running' }).click();
  assert.equal(await page.evaluate(() => window.calls.some(([a]) => a === 'stopAll')), false, 'Keep running stops nothing');
  await dlg.getByRole('button', { name: 'Stop all', exact: true }).click();
  await dlg.getByRole('button', { name: 'Stop sessions' }).click();
  await page.waitForFunction(() => window.calls.some(([a]) => a === 'stopAll'));
  await page.locator('[data-slot="toast"]').filter({ hasText: 'Stop all did not finish (stop-all-running).' }).waitFor({ timeout: 5000 });
  await page.keyboard.press('Escape'); await dlg.waitFor({ state: 'detached' });
  // Again from Ctrl K; an answered Stop all says nothing more, and the choice stays.
  await page.evaluate(() => { window.stopAnswer = { status: 200, body: { ok: true } }; });
  await (await run('stop all', 'Stop all sessions')).first().click();
  await dlg.getByText('Dies with app is on.').waitFor();
  await dlg.getByRole('button', { name: 'Stop all', exact: true }).click();
  await dlg.getByRole('button', { name: 'Stop sessions' }).click();
  await page.waitForFunction(() => window.calls.filter(([a]) => a === 'stopAll').length === 2);
  await page.keyboard.press('Escape'); await dlg.waitFor({ state: 'detached' });
  // No desktop lifecycle (a phone or browser): no Persistent switch.
  await page.evaluate(() => { delete window.p9.lifecycle; });
  await (await run('stop all', 'Stop all sessions')).first().click();
  await dlg.waitFor();
  assert.equal(await dlg.getByRole('checkbox', { name: 'Persistent' }).count(), 0, 'no Persistent box where nothing can hold the mode');
  assert.deepEqual(errors, []);
});

test('/next: the Git rows in Ctrl+K: only the ones the branch allows; a row opens the side cards and runs as the Git card\'s menu does', { timeout: 60000 }, async (t) => {
  const { server, browser } = await openDist(t);
  // 1280: the side cards start closed, so a row has to open them.
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(({ LIST, HISTORY }) => {
    const ST = { root: '/w', branch: 'main', isDefault: true, defaultBranch: 'main', head: 'abc1234', remote: 'origin', upstream: 'origin/main', upRemote: 'origin', upBranch: 'main',
      ahead: 0, behind: 0, stamp: 's1', files: [{ path: 'a.txt', xy: ' M' }] };
    let cur = ST, n = 0;
    window.sent = []; window.reads = 0;
    const ANSWERS = [
      () => new Promise(r => { window.refuse = () => r({ status: 422, body: { error: 'commit-failed' } }); }),
      () => ({ status: 200, body: { git: (cur = { ...ST, files: [], ahead: 1, head: 'def5678' }) } }),
      () => ({ status: 409, body: { error: 'confirm-push', ref: 'main', remote: 'origin', label: 'git@example.com:o/r.git', isDefault: true, token: 't1' } }),
    ];
    window.p9 = { chat: async (action, body) => {
      if (action === 'list') return { status: 200, body: { conversations: LIST, lists: {} } };
      if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: 'P9 · Event Horizon', folder: '/w' }] } };
      if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: 8 } };
      if (action === 'events' && body.only) return { status: 200, body: { events: HISTORY.filter(e => body.only.includes(e.conversation)), cursor: 8 } };
      if (action === 'gitStatus') { window.reads++; return { status: 200, body: cur }; }
      if (action === 'macros') return { status: 200, body: { macros: [] } };
      if (action === 'macroRuns') return { status: 200, body: { runs: [] } };
      if (action === 'chatFolder') return { status: 200, body: { folder: '/w', branch: 'main', cursor: 8 } };
      if (action === 'gitAct') { window.sent.push(body.act); return ANSWERS[n++](); }
      return new Promise(() => {});
    } };
  }, { LIST, HISTORY });
  await page.addInitScript(updateAskInit);
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  await page.locator('[data-slot="bell"]').waitFor({ timeout: 15000 });
  await page.waitForFunction(() => window.reads > 0, null, { timeout: 15000 });
  const box = page.getByRole('combobox', { name: 'Search commands and chats' }), rows = page.locator('[data-slot="command-item"]');
  const gitRows = async () => { if (!(await box.isVisible())) await page.keyboard.press('Control+KeyK'); await box.waitFor({ timeout: 5000 }).catch(() => { throw new Error('no list; page errors: ' + JSON.stringify(errors)); }); await box.fill('git:'); await page.waitForTimeout(200); return rows.locator('span.truncate').allInnerTexts(); };
  // Wait for the rows (the status read and git-state.mjs both arrive after the page).
  let first = [];
  for (let i = 0; i < 20 && !first.length; i++) { first = await gitRows(); if (!first.length) { await page.keyboard.press('Escape'); await box.waitFor({ state: 'detached' }); await page.waitForTimeout(250); } }
  assert.ok(first.includes('Git: Commit…') && first.includes('Git: Pull'), 'Commit and Pull with a changed file: ' + JSON.stringify(first));
  assert.ok(!first.includes('Git: Push'), 'no Push row when everything is pushed');
  assert.equal(await rows.first().locator('[data-slot="command-shortcut"]').innerText(), 'Git', 'a Git row says Git');
  assert.equal(await page.locator('[data-slot="right-panel-column"]').count(), 0, 'the side cards are closed at 1280');
  await box.fill('git: commit');
  await page.keyboard.press('Enter');
  const dlg = page.locator('[data-slot="git-commit"]');
  await dlg.waitFor({ timeout: 5000 });
  assert.equal(await page.locator('[data-slot="right-panel-column"]').count(), 1, 'the row opened the side cards');
  await dlg.locator('textarea').fill('From the list');
  await dlg.locator('[data-slot="git-commit-ok"]').click();
  await dlg.waitFor({ state: 'detached', timeout: 5000 });
  assert.equal((await page.evaluate(() => window.sent))[0].message, 'From the list', 'the commit the card sends');
  // Refused with its dialog closed: an update names the message, until a commit lands. One still on its way is not named.
  await page.waitForFunction(() => window.refuse);
  assert.deepEqual(await updateNames(page), []);
  await page.evaluate(() => window.refuse());
  await page.locator('[data-slot="toast-title"]').first().waitFor();
  assert.deepEqual(await updateNames(page), ['the commit message you are writing']);
  await gitRows(); await box.fill('git: commit'); await page.keyboard.press('Enter');
  await dlg.waitFor({ timeout: 5000 });
  assert.equal(await dlg.locator('textarea').inputValue(), 'From the list', 'the refused message is still there');
  await dlg.locator('[data-slot="git-commit-ok"]').click();
  await dlg.waitFor({ state: 'detached', timeout: 5000 });
  await page.waitForFunction(() => window.sent.length === 2);
  const after = await gitRows();
  assert.ok(after.includes('Git: Push') && !after.includes('Git: Commit…'), 'Push once a commit waits, no Commit with nothing changed: ' + JSON.stringify(after));
  await page.keyboard.press('Escape'); await box.waitFor({ state: 'detached' });
  assert.deepEqual(await updateNames(page), [], 'committed: nothing left to name');
  await gitRows();
  await box.fill('git: push');
  await page.keyboard.press('Enter');
  await page.locator('[data-slot="git-push-ask"]').waitFor({ timeout: 5000 });
  assert.equal((await page.evaluate(() => window.sent))[2].action, 'push', 'the push asks first, as from the card');
  assert.deepEqual(errors, []);
});

test('/next: the waiting folder in the bell: new items need you, old ones wait, the review window saves and skips', { timeout: 60000 }, async (t) => {
  const { server, browser } = await openDist(t);
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(({ LIST, HISTORY }) => {
    const ST = { root: '/w', branch: 'main', isDefault: true, defaultBranch: 'main', head: 'abc1234', remote: 'origin', upstream: 'origin/main', upRemote: 'origin', upBranch: 'main',
      ahead: 0, behind: 1, stamp: 's1', files: [] };
    let queue = [], wake = null;
    window.push = (...e) => { queue.push(...e); wake?.(); };
    let waits = [{ name: 'old.md', title: 'Pick a port', project: '', age: '2 d', hash: 'h0', content: 'Q1: which port?\nA.' }];
    window.setQueue = q => { waits = q; };
    window.answers = []; let refuse = 1;
    window.p9 = { waits: () => waits, mission: async (action, body) => {
      if (action === 'overview') return { status: 200, body: { waiting: '/w/_inbox', queue: waits } };
      if (action === 'answer') { window.answers.push(body); if (refuse-- > 0) return { status: 409, body: { error: 'changed' } }; waits = waits.filter(q => q.name !== body.name); return { status: 200, body: {} }; }
      return new Promise(() => {});
    }, chat: async (action, body) => {
      if (action === 'list') return { status: 200, body: { conversations: LIST, lists: {} } };
      if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: 'P9 · Event Horizon', folder: '/w' }] } };
      if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: 8 } };
      if (action === 'events' && body.only) return { status: 200, body: { events: HISTORY.filter(e => body.only.includes(e.conversation)), cursor: 8 } };
      if (action === 'events') {
        if (!queue.length) await new Promise(r => { wake = r; });
        const events = queue.splice(0);
        return { status: 200, body: { events, cursor: Math.max(body.after, ...events.map(e => e.cursor)) } };
      }
      if (action === 'gitStatus') return { status: 200, body: ST };
      if (action === 'macros') return { status: 200, body: { macros: [] } };
      if (action === 'macroRuns') return { status: 200, body: { runs: [] } };
      if (action === 'chatFolder') return { status: 200, body: { folder: '/w', branch: 'main', cursor: 8 } };
      if (action === 'gitAct') return { status: 409, body: { error: 'step-failed', step: 'pull', output: 'not possible to fast-forward' } };
      return new Promise(() => {});
    } };
  }, { LIST, HISTORY });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  const bell = page.locator('[data-slot="bell"]'), center = page.locator('[data-slot="notification-center"]'), win = page.locator('[data-slot="review-window"]');
  await page.locator('[data-slot="bell"][aria-label="Notification Center (1)"]').waitFor({ timeout: 15000 }); // there at the first read: quiet
  await page.evaluate(() => window.setQueue([{ name: 'old.md', title: 'Pick a port', project: '', age: '2 d', hash: 'h0', content: 'Q1: which port?\nA.' },
    { name: 'new.md', title: 'Ship it?', project: 'p9', age: '1 m', hash: 'h1', content: 'Q1: ship tonight?\nA.' }]));
  await bell.click();
  const rows = center.locator('[data-slot="center-waiting"]');
  await rows.nth(1).waitFor();
  assert.deepEqual(await rows.allInnerTexts(), ['1 item needs you\n_inbox/ · p9', '1 item in _inbox/\nwaiting'], 'new first, then the old count');
  assert.equal(await bell.getAttribute('aria-label'), 'Notification Center (2)');
  await rows.first().click();
  await win.waitFor();
  assert.match(await win.locator('h2').innerText(), /^2 of 2 · p9$/);
  assert.equal(await win.locator('[data-slot="review-file"]').innerText(), 'Q1: ship tonight?\nA.');
  if (!process.env.GITHUB_ACTIONS) { await page.waitForTimeout(800); console.log('P9_SHOT review ' + (await page.screenshot()).toString('base64')); }
  const toast = page.locator('[data-slot="toast"]');
  await win.locator('[data-slot="review-save"]').click();
  await toast.filter({ hasText: 'Write an answer first.' }).waitFor();
  await win.locator('[data-slot="review-answer"]').fill('yes\n  tonight');
  // An item arriving before the open one, on the reload after a refused save, does not move the window or lose the answer.
  await page.evaluate(() => window.setQueue([{ name: 'a.md', title: 'First?', project: '', age: '0 m', hash: 'ha', content: 'Q1: first?\nA.' }, ...window.p9.waits()]));
  await win.locator('[data-slot="review-save"]').click();
  await toast.filter({ hasText: '_inbox/new.md changed on disk since you opened it' }).waitFor();
  await win.locator('h2').filter({ hasText: /^3 of 3 · p9$/ }).waitFor();
  assert.equal(await win.locator('[data-slot="review-answer"]').inputValue(), 'yes\n  tonight');
  await win.locator('[data-slot="review-save"]').click();
  await toast.filter({ hasText: 'Answer saved to _inbox/new.md' }).waitFor();
  assert.deepEqual(await page.evaluate(() => window.answers.at(-1)), { name: 'new.md', hash: 'h1', answer: 'yes tonight' }, 'lines joined, as the old answer');
  await win.locator('h2').filter({ hasText: /^2 of 2$/ }).waitFor(); // it moves on to what is left
  await fadesWhole(page, 'review-window', () => win.locator('[data-slot="review-skip"]').click());
  await bell.click();
  await rows.filter({ hasText: '1 item in _inbox/' }).click();
  await win.locator('[data-slot="review-row"]').first().waitFor();
  assert.match(await win.locator('h2').innerText(), /^2 items need you$/);
  await win.getByRole('button', { name: 'Back' }).click();
  await center.waitFor();
  // Saving the last item ends the window; an item arriving later reaches only the bell.
  await page.evaluate(() => window.setQueue([{ name: 'z.md', title: 'Last?', project: '', age: '0 m', hash: 'hz', content: 'Q1: last?\nA.' }]));
  await page.keyboard.press('Escape');
  await center.waitFor({ state: 'detached' });
  await bell.click();
  await rows.filter({ hasText: '1 item needs you' }).click();
  await win.locator('h2').filter({ hasText: /^1 of 1$/ }).waitFor();
  await win.locator('[data-slot="review-answer"]').fill('done');
  await win.locator('[data-slot="review-save"]').click();
  await win.waitFor({ state: 'detached' });
  await page.evaluate(() => window.setQueue([{ name: 'y.md', title: 'Later', project: '', age: '0 m', hash: 'hy', content: 'Q1: later?\nA.' }]));
  await bell.click();
  await rows.filter({ hasText: '1 item needs you' }).waitFor();
  assert.equal(await win.count(), 0, 'the review window stays closed');
  assert.deepEqual(errors, []);
});

// A DUWOP theme from Settings → General → Theme repaints /next in its colours, stays after a reload, and its colours go to the
// Dev Focus editor (window.p9.look); P9 puts P9's own back. A saved theme P9 does not offer loads as P9.
test('/next: Settings → General → Theme repaints the page in a DUWOP theme\'s colours, keeps it after a reload, sends the colours to the editor; P9 goes back', { timeout: 60000 }, async (t) => {
  const { server, browser } = await openDist(t);
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript((LIST) => {
    if (!sessionStorage.getItem('seeded')) { localStorage.setItem('p9-next-theme', 'not-a-theme'); sessionStorage.setItem('seeded', '1'); }
    window.looks = [];
    window.p9 = {
      getSettings: async () => ({ zoom: 1, closeOnSend: false, focus: { chat: true, dev: true, mission: true }, pet: {}, name: '', xfer: { fileMiB: 512, files: 20000, sendGiB: 4 } }),
      setSettings: async s => s,
      look: async look => { window.looks.push(look); return { ok: true }; },
      chat: async (action, body) => {
        if (action === 'list') return { status: 200, body: { conversations: LIST, lists: {} } };
        if (action === 'projects') return { status: 200, body: { projects: [] } };
        if (action === 'events' && body.only) return { status: 200, body: { events: [], cursor: 1 } };
        return new Promise(() => {});
      },
    };
  }, LIST);
  const look = () => page.evaluate(() => [document.documentElement.dataset.theme ?? '', getComputedStyle(document.body).backgroundColor, window.looks.at(-1)]);
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  await page.getByRole('button', { name: 'Settings', exact: true }).first().click();
  const win = page.locator('[data-slot="settings-window"]'), pick = win.getByRole('button', { name: 'Theme' });
  await pick.waitFor({ timeout: 15000 });
  const [theme0, bg0, sent0] = await look();
  assert.deepEqual([theme0, bg0, sent0?.theme], ['', 'rgb(0, 0, 0)', ''], 'a saved theme P9 does not offer loads as P9, and P9\'s colours go to the editor');
  assert.equal(sent0.colors.background, '#000000ff');
  assert.equal(await pick.innerText(), 'P9');
  await pick.click();
  await page.getByRole('menuitemradio').first().waitFor();
  const names = await page.getByRole('menuitemradio').allInnerTexts();
  for (const name of ['P9', 'Duskwood', 'Midnight', 'Event Horizon Azure']) assert.ok(names.includes(name), name + ' in ' + names);
  assert.ok(!names.includes('Daylight') && !names.includes('Linen'), 'no light-only theme: ' + names);
  await page.getByRole('menuitemradio', { name: 'Midnight' }).click();
  await page.waitForFunction(() => document.documentElement.dataset.theme === 'midnight');
  const [, bg1, sent1] = await look();
  assert.notEqual(bg1, bg0, 'the page takes the theme\'s background');
  assert.equal(sent1.theme, 'midnight');
  assert.notEqual(sent1.colors.background, '#000000ff', 'the editor gets the theme\'s colours');
  assert.equal(await page.evaluate(() => getComputedStyle(document.documentElement).fontFamily), await page.evaluate(() => getComputedStyle(document.body).fontFamily), 'the font stays P9\'s');
  assert.match(await page.evaluate(() => getComputedStyle(document.body).fontFamily), /Inter Variable/);
  await page.keyboard.press('Escape');
  if (!process.env.GITHUB_ACTIONS) { await page.waitForTimeout(800); console.log('P9_SHOT theme-midnight ' + (await page.screenshot()).toString('base64')); }
  await page.reload();
  await page.locator('[data-slot="sidebar-nav"], nav').first().waitFor({ timeout: 15000 });
  const [theme2, bg2, sent2] = await look();
  assert.deepEqual([theme2, bg2, sent2?.theme], ['midnight', bg1, 'midnight'], 'kept after a reload, and sent to the editor at start');
  await page.getByRole('button', { name: 'Settings', exact: true }).first().click();
  await pick.click();
  await page.getByRole('menuitemradio', { name: 'P9' }).click();
  await page.waitForFunction(() => !document.documentElement.dataset.theme);
  const [, bg3, sent3] = await look();
  assert.deepEqual([bg3, sent3.theme, sent3.colors.background], ['rgb(0, 0, 0)', '', '#000000ff']);
  assert.deepEqual(errors, []);
});

test('/next: the Settings window has the old six pages (Bento for Mission), General\'s rows and each focus mode\'s switch; each saves through the bridge, and Your name reaches the waiting item', { timeout: 60000 }, async (t) => {
  const { server, browser } = await openDist(t);
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript((LIST) => {
    let saved = { zoom: 1, closeOnSend: false, focus: { chat: true, dev: true, mission: true }, pet: {}, name: '', xfer: { fileMiB: 512, files: 20000, sendGiB: 4 }, nextChat: true };
    const waits = [{ name: 'new.md', title: 'Ship it?', project: 'p9', age: '1 m', hash: 'h1', content: 'Q1: ship tonight?\nA.' }];
    window.calls = []; window.release = null;
    window.p9 = {
      getSettings: async () => saved,
      // Slow, so two quick zoom clicks are both asked before the first save is back.
      setSettings: async s => { window.calls.push(['save', s]); await new Promise(r => setTimeout(r, 150)); saved = s; return s; },
      terminal: async (action, body) => { window.calls.push(['terminal', action, body]); return { status: 200, body: { show: body.show ?? true } }; },
      usage: async () => ({ status: 200, body: { limits: [], telemetryTab: true } }),
      telemetryTab: async show => { window.calls.push(['tab', show]); await new Promise(r => { window.release = r; }); return { status: 200, body: { show } }; },
      openLink: async url => { window.calls.push(['link', url]); return { opened: true }; },
      openDocs: async (...a) => { window.calls.push(['docs', ...a]); return { opened: true }; },
      mission: async action => action === 'overview' ? { status: 200, body: { waiting: '/w/_inbox', queue: waits } } : new Promise(() => {}),
      chat: async (action, body) => {
        if (action === 'list') return { status: 200, body: { conversations: LIST, lists: {} } };
        if (action === 'projects') return { status: 200, body: { projects: [] } };
        if (action === 'events' && body.only) return { status: 200, body: { events: [], cursor: 1 } };
        if (action === 'missionFiles') return { status: 200, body: { settings: { primary: '/w/p9', page_schemes: ['obsidian'] } } };
        if (action === 'saveMissionFiles') { window.calls.push(['files', body]); return body.waiting === 'bad' ? { status: 400, body: { error: 'x', detail: 'not a folder' } } : { status: 200, body: { settings: { primary: '/w/p9', page_schemes: ['obsidian'], ...body } } }; }
        return new Promise(() => {});
      },
      pickFolder: async kind => { window.calls.push(['pick', kind]); return '/w/space.json'; },
    };
  }, LIST);
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  await page.getByRole('button', { name: 'Settings', exact: true }).first().click();
  const win = page.locator('[data-slot="settings-window"]');
  await win.waitFor({ timeout: 15000 });
  assert.deepEqual(await win.getByRole('navigation', { name: 'Settings pages' }).getByRole('button').allInnerTexts(),
    ['General', 'Chat Focus', 'Skills', 'Dev Focus', 'Git', 'Bento', 'Remote Connect']);
  await win.locator('[data-slot="zoom-value"]').filter({ hasText: '100%' }).waitFor();
  if (!process.env.GITHUB_ACTIONS) { await page.waitForTimeout(800); console.log('P9_SHOT settings ' + (await page.screenshot()).toString('base64')); }
  // One size on every page, and the body scrolls only up and down with the shared pill, its bar beside the words.
  const body = win.locator('section[aria-label="General"]');
  assert.deepEqual(await body.evaluate(e => [e.scrollWidth <= e.clientWidth, e.classList.contains('next-scroll'), getComputedStyle(e).overflowX, getComputedStyle(e).scrollbarGutter]), [true, true, 'hidden', 'stable']);
  // Measured once the open animation is over (CI skips the screenshot wait, so it would catch the window mid-fade).
  const size = async () => { await win.evaluate(e => Promise.allSettled(e.getAnimations({ subtree: true }).map(a => a.finished))); const b = await win.boundingBox(); return [Math.round(b.width), Math.round(b.height)]; };
  const general = await size();
  assert.ok(general[0] >= 880 && general[1] >= 660, 'bigger than before (672 wide, as tall as the page): ' + general);
  await win.getByRole('navigation', { name: 'Settings pages' }).getByRole('button', { name: 'Dev Focus' }).click();
  await win.getByRole('checkbox', { name: 'Dev Focus' }).waitFor();
  assert.deepEqual(await size(), general, 'a short page keeps the same size');
  await win.getByRole('navigation', { name: 'Settings pages' }).getByRole('button', { name: 'General' }).click();
  await win.locator('[data-slot="zoom-value"]').filter({ hasText: '100%' }).waitFor();
  const calls = () => page.evaluate(() => window.calls);
  // Two quick zoom steps: the second builds on the first, and each save sends the whole object (the New Chat switch too).
  await win.getByTitle('Zoom in').click(); await win.getByTitle('Zoom in').click();
  await win.locator('[data-slot="zoom-value"]').filter({ hasText: '120%' }).waitFor();
  const saves = (await calls()).filter(c => c[0] === 'save').map(c => c[1]);
  assert.deepEqual(saves.map(s => s.zoom), [1.1, 1.2]);
  assert.equal(saves[1].nextChat, true, 'the fields this window does not draw are sent back');
  await win.getByRole('button', { name: 'Reset' }).click();
  await win.locator('[data-slot="zoom-value"]').filter({ hasText: '100%' }).waitFor();
  // Your name: control characters out, trimmed, 40 at most, saved when the field is left. Leaving it by a Zoom click
  // sends the zoom save before the name save is back: it carries the new name, so neither undoes the other.
  await win.locator('[data-slot="settings-name"]').fill('  Sam\u0007 ');
  await win.getByTitle('Zoom in').click();
  await win.locator('[data-slot="zoom-value"]').filter({ hasText: '110%' }).waitFor();
  assert.deepEqual((await calls()).filter(c => c[0] === 'save').slice(-2).map(c => [c[1].name, c[1].zoom]), [['Sam', 1], ['Sam', 1.1]]);
  await win.getByRole('button', { name: 'Reset' }).click();
  await win.locator('[data-slot="zoom-value"]').filter({ hasText: '100%' }).waitFor();
  // The zoom keys, as the old screen's: the window has no menu to answer them.
  for (const [key, shown] of [['Control+Equal', '110%'], ['Control+Equal', '120%'], ['Control+Minus', '110%'], ['Control+Digit0', '100%']]) {
    await page.keyboard.press(key);
    await win.locator('[data-slot="zoom-value"]').filter({ hasText: shown }).waitFor();
  }
  await win.getByRole('navigation', { name: 'Settings pages' }).getByRole('button', { name: 'Dev Focus' }).click();
  // A focus turned off is skipped by its key.
  const devOn = win.getByRole('checkbox', { name: 'Dev Focus' });
  await devOn.click();
  while (await devOn.isChecked()) await page.waitForTimeout(50);
  await page.keyboard.press('Control+Digit2');
  await page.waitForTimeout(300);
  assert.notEqual((await page.locator('[data-slot="focus-switcher"] button[aria-pressed="true"]').innerText()).trim(), 'Dev', 'Ctrl 2 skips Dev while it is off');
  await devOn.click();
  while (!(await devOn.isChecked())) await page.waitForTimeout(50);
  await win.getByRole('navigation', { name: 'Settings pages' }).getByRole('button', { name: 'General' }).click();
  await win.getByRole('checkbox', { name: 'Show the shell\'s welcome message in terminals' }).click();
  await page.waitForFunction(() => window.calls.some(c => c[0] === 'terminal' && c[2].show === false));
  // The Usage tabs switch: off until the daemon answers (one change at a time).
  const tabs = win.getByRole('checkbox', { name: 'Show Tokens and Cost in Usage' });
  await tabs.click();
  await page.waitForFunction(() => window.release);
  assert.equal(await tabs.isDisabled(), true, 'one change at a time');
  await page.evaluate(() => window.release());
  await page.waitForFunction(() => { const b = document.querySelector('[role="checkbox"][aria-label="Show Tokens and Cost in Usage"]');
    return b && !b.hasAttribute('data-disabled') && b.getAttribute('aria-checked') === 'false'; });
  await win.getByRole('button', { name: 'P9 docs on GitHub' }).click();
  await page.waitForFunction(() => window.calls.some(c => c[0] === 'docs'));
  const all = await calls();
  assert.deepEqual(all.find(c => c[0] === 'docs'), ['docs'], 'the desktop picks the docs address');
  assert.equal(await win.getByRole('button', { name: 'Back to the old screen' }).count(), 0, '/next is the only screen');
  // Each focus mode's switch is on its page; one switched off leaves the top bar. Bento stands for Mission: an older
  // file with Mission on and no Bento shows it on, and its switch sets both.
  const nav = win.getByRole('navigation', { name: 'Settings pages' }), bar = page.locator('[data-slot="focus-switcher"]');
  assert.deepEqual(await bar.locator('button').allInnerTexts(), ['Chat', 'Dev', 'Bento']); // behind the window: aria-hidden, so no roles
  await nav.getByRole('button', { name: 'Dev Focus' }).click();
  await win.getByRole('checkbox', { name: 'Dev Focus' }).click();
  await page.waitForFunction(() => window.calls.some(c => c[0] === 'save' && c[1].focus.dev === false));
  await bar.locator('button[title^="Dev"]').waitFor({ state: 'detached' });
  await nav.getByRole('button', { name: 'Bento' }).click();
  const bento = win.getByRole('checkbox', { name: 'Bento' });
  assert.equal(await bento.getAttribute('aria-checked'), 'true', 'Mission on, no Bento key: Bento shows on');
  await bento.click();
  await page.waitForFunction(() => window.calls.some(c => c[0] === 'save' && c[1].focus.bento === false && c[1].focus.mission === false));
  await bar.locator('button[title="Bento"]').waitFor({ state: 'detached' });
  // Chat is the last one on: its switch stays on.
  await nav.getByRole('button', { name: 'Chat Focus' }).click();
  assert.equal(await win.getByRole('checkbox', { name: 'Chat Focus' }).isDisabled(), true, 'the last focus on stays on');
  // Bento's files: the old Mission Control files rows, with their saved values, a Pick button, and the daemon's refusal under a row.
  await nav.getByRole('button', { name: 'Bento' }).click();
  const files = win.locator('[data-slot="bento-files"]');
  assert.equal(await files.getByRole('textbox', { name: 'Main project folder (optional)' }).inputValue(), '/w/p9');
  assert.equal(await files.getByRole('textbox', { name: /^Extra link types/ }).inputValue(), 'obsidian');
  await files.getByRole('button', { name: 'Pick Extra sections file (optional)' }).click();
  await page.waitForFunction(() => window.calls.some(c => c[0] === 'files' && c[1].space === '/w/space.json'));
  assert.deepEqual((await calls()).find(c => c[0] === 'pick'), ['pick', 'setup-file']);
  await files.locator('input[value="/w/space.json"]').waitFor();
  const waiting = files.getByRole('textbox', { name: 'Folder of items waiting on you (optional)' });
  await waiting.fill('bad'); await waiting.press('Enter');
  await files.getByText('Not saved: not a folder').waitFor();
  assert.equal(await waiting.getAttribute('aria-invalid'), 'true');
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT settings-bento ' + (await page.screenshot()).toString('base64'));
  // Put back as saved: the refusal goes.
  await waiting.fill(''); await waiting.press('Enter');
  await files.getByText('Not saved: not a folder').waitFor({ state: 'detached' });
  assert.equal(await win.getByText('Nothing to set here in this window.').count(), 0);
  await fadesWhole(page, 'settings-window', () => page.keyboard.press('Escape'));
  assert.equal(await page.evaluate(() => !!document.elementFromPoint(5, 5)?.closest('[data-slot="dialog-overlay"], [data-base-ui-inert]')), false, 'nothing is left over the page once it has faded');
  assert.equal(await page.evaluate(() => document.activeElement?.closest('button')?.textContent.trim() || document.activeElement?.getAttribute('aria-label')), 'Settings', 'the cursor goes back to the button that opened it');
  // A window's buttons stay in place while it opens, so a press that starts as it opens and ends once it is open counts.
  const held = await page.addStyleTag({ content: '[data-slot="settings-window"] { animation-duration: 60s !important; }' });
  await page.getByRole('button', { name: 'Settings', exact: true }).first().click();
  await page.waitForFunction(() => document.querySelector('[data-slot="settings-window"]')?.getAnimations().length);
  const shut = win.getByRole('button', { name: 'Close', exact: true }), at = await shut.boundingBox();
  await page.mouse.move(at.x + at.width / 2, at.y + at.height / 2);
  await page.mouse.down();
  await held.evaluate((e) => { document.querySelector('[data-slot="settings-window"]').getAnimations().forEach((a) => a.finish()); e.remove(); });
  assert.deepEqual(await shut.boundingBox(), at, 'the close button stays where it was while the window opens');
  await page.mouse.up();
  await win.waitFor({ state: 'detached' });
  // Escape saves what was typed in a box, as the X and a press outside do.
  await page.getByRole('button', { name: 'Settings', exact: true }).first().click();
  const named = win.locator('[data-slot="settings-name"]'), had = await named.inputValue();
  await named.fill('Alex');
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => window.calls.some(c => c[0] === 'save' && c[1].name === 'Alex'));
  await win.waitFor({ state: 'detached' });
  await page.getByRole('button', { name: 'Settings', exact: true }).first().click();
  assert.equal(await named.inputValue(), 'Alex');
  await named.fill(had); await named.press('Enter');
  await page.keyboard.press('Escape');
  await win.waitFor({ state: 'detached' });
  // Your name reaches the waiting folder's item, as the old "needs" label.
  await page.locator('[data-slot="bell"]').click();
  await page.locator('[data-slot="center-waiting"]').filter({ hasText: '1 item in _inbox/' }).click();
  await page.locator('[data-slot="review-row"]').click();
  await page.locator('[data-slot="review-window"]').getByText('needs Sam · 1 m').waitFor();
  await page.keyboard.press('Escape');
  // Chat switched off moves the window to Dev once; a chat opened after that (here from the command list) still shows.
  await page.getByRole('button', { name: 'Settings', exact: true }).first().click();
  await nav.getByRole('button', { name: 'Dev Focus' }).click();
  await win.getByRole('checkbox', { name: 'Dev Focus' }).click();
  await nav.getByRole('button', { name: 'Chat Focus' }).click();
  await win.getByRole('checkbox', { name: 'Chat Focus' }).click();
  await page.waitForFunction(() => window.calls.some(c => c[0] === 'save' && c[1].focus.chat === false && c[1].focus.dev === true));
  await page.keyboard.press('Escape');
  await win.waitFor({ state: 'detached' });
  await page.locator('[data-slot="focus-switcher"] button[title^="Dev"][aria-pressed="true"]').waitFor();
  await page.keyboard.press('Control+KeyK');
  await page.getByRole('combobox', { name: 'Search commands and chats' }).fill('old');
  await page.locator('[data-slot="command-item"]').filter({ hasText: 'Old chat' }).click();
  await page.locator('[data-slot="focus-switcher"] button[aria-pressed="true"]').waitFor({ state: 'detached' });
  await page.waitForTimeout(500);
  assert.equal(await page.locator('[data-slot="focus-switcher"] button[aria-pressed="true"]').count(), 0, 'the chat stays shown, no bounce back to Dev');
  assert.deepEqual(errors, []);
});

test('/next: pets are off by default; Settings → General → Pets turns them on in Claude and Codex chats and off again', { timeout: 60000 }, async (t) => {
  const { server, browser } = await openDist(t);
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  const chunks = []; page.on('request', r => { if (r.url().endsWith('.js')) chunks.push(r.url()); });
  const list = [{ ...LIST[0] }, { id: B, provider: 'codex', title: 'Codex chat', folder: '/w', project: 'p1', created: T0, used: T0 + 4000, state: 'idle' }];
  await page.addInitScript(([list, history]) => {
    // A fresh install's pets: every focus off, the bundled System pet picked; Codex has its own. Claude's pick in Chat
    // Focus names a pet folder that is gone (deleted, or removed under an older release).
    const look = (codex, claude = null) => ({ on: false, size: 64, claude, codex, system: 'skipper', top: null, pane: null });
    let saved = { zoom: 1, closeOnSend: false, focus: { chat: true, dev: true, mission: true }, pet: { chat: look('boba', 'gone-pet'), dev: look(null), mission: look(null) }, name: '', xfer: { fileMiB: 512, files: 20000, sendGiB: 4 }, nextChat: true };
    window.calls = [];
    const pets = [{ name: 'skipper', displayName: 'Skipper' }, { name: 'boba', displayName: 'Boba' }];
    // An 8 x 9 sheet of 192 x 208 frames, one colour per pet.
    const sheet = async colour => { const c = new OffscreenCanvas(8 * 192, 9 * 208), g = c.getContext('2d'); g.fillStyle = colour; g.fillRect(0, 0, c.width, c.height); return URL.createObjectURL(await c.convertToBlob()); };
    window.p9 = {
      getSettings: async () => saved,
      setSettings: async s => { window.calls.push(['save', s]); saved = s; return s; },
      listPets: async () => ({ pets: [...pets], importable: 0 }),
      installPets: async cmd => { window.calls.push(['install', cmd]); pets.push({ name: 'pixel', displayName: 'Pixel' }); return { added: [{ name: 'pixel' }], refused: [] }; },
      loadPet: async name => { window.calls.push(['loadPet', name]); if (name === 'gone-pet') throw new Error('no such pet'); return { sprite: await sheet(name === 'boba' ? 'tan' : 'teal'), displayName: name }; },
      chat: async (action, body) => {
        if (action === 'list') return { status: 200, body: { conversations: list, lists: {} } };
        if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: 'P9', folder: '/w' }] } };
        if (action === 'agents') return { status: 200, body: { agents: [{ id: 'claude', name: 'Claude' }, { id: 'codex', name: 'Codex' }] } };
        if (action === 'events' && body.only) { const events = history.filter(e => body.only.includes(e.conversation)); return { status: 200, body: { events, cursor: 8 } }; }
        return new Promise(() => {});
      },
    };
  }, [list, HISTORY]);
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  const pet = page.locator('[data-slot="chat-main"] [data-slot="chat-pet"]');
  await page.locator('[data-slot="composer"]').first().waitFor();
  await page.getByText('Live commit is 4b33af2a.').waitFor();
  await page.waitForTimeout(500);
  assert.equal(await pet.count(), 0, 'no pet in a chat by default');
  assert.deepEqual((await page.evaluate(() => window.calls)).filter(c => c[0] === 'loadPet'), [], 'no sheet loaded at startup');
  assert.ok(!chunks.some(u => /\/pets[-.]/.test(u)), 'the pet chunk is not loaded at startup: ' + chunks.filter(u => /pets/.test(u)));
  // Turned on in Settings → General → Pets: Chat Focus's Show switch.
  await page.getByRole('button', { name: 'Settings', exact: true }).first().click();
  const win = page.locator('[data-slot="settings-window"]'), group = win.locator('[data-slot="settings-pets"]');
  await group.getByRole('figure', { name: 'Boba' }).waitFor({ timeout: 15000 });
  assert.equal(await group.getByRole('button', { name: 'Chat Focus' }).getAttribute('aria-pressed'), 'true');
  const show = group.getByRole('checkbox', { name: 'Show pets in Chat Focus' });
  assert.equal(await show.getAttribute('aria-checked'), 'false');
  assert.deepEqual(await Promise.all(['System pet', 'Codex pet'].map(n => group.getByRole('button', { name: n, exact: true }).getAttribute('data-value'))), ['skipper', 'boba']);
  // The missing pick cannot be listed, so the picker shows what the chat will: System's pet.
  const claudePick = group.getByRole('button', { name: 'Claude pet', exact: true });
  assert.deepEqual([await claudePick.getAttribute('data-value'), (await claudePick.textContent()).trim()], ['', 'Same as System']);
  // The Install button installs the pasted command, and the new pet joins the library.
  await group.getByRole('textbox', { name: 'Pet install command' }).fill('npx petdex@latest install pixel');
  await group.getByRole('button', { name: 'Install', exact: true }).click();
  await group.getByRole('figure', { name: 'Pixel' }).waitFor({ timeout: 5000 });
  assert.deepEqual((await page.evaluate(() => window.calls)).filter(c => c[0] === 'install'), [['install', 'npx petdex@latest install pixel']]);
  await show.scrollIntoViewIfNeeded();
  if (!process.env.GITHUB_ACTIONS) { await page.waitForTimeout(600); console.log('P9_SHOT pets-settings ' + (await page.screenshot()).toString('base64')); }
  await show.click();
  await page.waitForFunction(() => window.calls.some(c => c[0] === 'save' && c[1].pet.chat.on === true));
  const saved = (await page.evaluate(() => window.calls)).filter(c => c[0] === 'save').at(-1)[1];
  assert.deepEqual([saved.pet.chat.on, saved.pet.chat.codex, saved.pet.chat.claude, saved.pet.dev.on, saved.zoom], [true, 'boba', 'gone-pet', false, 1], 'one focus changes; the rest is sent back as it was');
  await page.keyboard.press('Escape');
  await win.waitFor({ state: 'detached' });
  // The Claude chat shows System's pet, beside its message box.
  await pet.waitFor({ timeout: 10000 });
  assert.equal(await pet.getAttribute('data-pet-name'), 'skipper');
  assert.ok((await page.evaluate(() => window.calls)).some(c => c[0] === 'loadPet' && c[1] === 'gone-pet'), 'the chat tried Claude\'s own pick first');
  const [cv, box] = await Promise.all([pet.boundingBox(), page.locator('[data-slot="chat-main"] [data-slot="composer"]').boundingBox()]);
  assert.ok(cv.width > 0 && cv.height === 64 && cv.y < box.y + box.height, 'drawn at its size, by the message box: ' + JSON.stringify([cv, box]));
  if (!process.env.GITHUB_ACTIONS) { await page.waitForTimeout(400); console.log('P9_SHOT pets-claude-chat ' + (await page.screenshot()).toString('base64')); }
  // Dragged, it keeps its place beside the message box when the box moves (here a narrower window), and the spot is saved.
  const composer = page.locator('[data-slot="chat-main"] [data-slot="chat-dock"] [data-slot="composer"]');
  const from = async () => { const p = await pet.boundingBox(), b = await composer.boundingBox(); return [p.x + p.width / 2 - b.x, p.y + p.height / 2 - b.y, b.x]; };
  const [p0, b0] = [await pet.boundingBox(), await composer.boundingBox()];
  await page.mouse.move(p0.x + p0.width / 2, p0.y + p0.height / 2); await page.mouse.down();
  await page.mouse.move(b0.x + 60, b0.y - 40, { steps: 5 }); await page.mouse.up();
  await page.waitForFunction(() => Object.values(JSON.parse(localStorage.getItem('p9-pet-spots') || '{}')).some(s => Array.isArray(s.box)));
  await page.waitForTimeout(300);
  const before = await from();
  assert.ok(Math.abs(before[0] - 60) <= 2 && Math.abs(before[1] + 40) <= 2, 'dropped where let go: ' + JSON.stringify(before));
  const vp = page.viewportSize();
  await page.setViewportSize({ width: vp.width - 200, height: vp.height });
  await page.waitForTimeout(400);
  const after = await from();
  assert.notEqual(after[2], before[2], 'the narrower window moved the message box');
  assert.ok(Math.abs(after[0] - before[0]) <= 2 && Math.abs(after[1] - before[1]) <= 2, 'the pet moved with the box: ' + JSON.stringify({ before, after }));
  await page.setViewportSize(vp);
  // The Codex chat shows Codex's own pet.
  await page.locator('[data-slot="sidebar-thread-card"]').filter({ hasText: 'Codex chat' }).click();
  await page.waitForFunction(() => document.querySelector('[data-slot="chat-main"] [data-slot="chat-pet"]')?.dataset.petName === 'boba');
  if (!process.env.GITHUB_ACTIONS) { await page.waitForTimeout(400); console.log('P9_SHOT pets-codex-chat ' + (await page.screenshot()).toString('base64')); }
  // Turned off again: the pet is gone.
  await page.getByRole('button', { name: 'Settings', exact: true }).first().click();
  await show.click();
  await page.waitForFunction(() => window.calls.filter(c => c[0] === 'save').at(-1)[1].pet.chat.on === false);
  await page.keyboard.press('Escape');
  await win.waitFor({ state: 'detached' });
  await pet.waitFor({ state: 'detached' });
  assert.deepEqual(errors, []);
});

test('/next: the Updates popover checks and installs P9 through the updater; Settings → General has Nightly and the fixes with the old toasts', { timeout: 60000 }, async (t) => {
  const { server, browser } = await openDist(t);
  // updater: this window's updater is on; source: a source checkout (Rebuild shows).
  const open = async ({ updater, source }) => {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    const errors = []; page.on('pageerror', e => errors.push(e.message));
    await page.addInitScript(({ updater, source }) => {
      window.calls = []; window.release = null;
      let u = { state: 'idle', current: '0.1.9', nightly: false };
      window.p9 = {
        source, version: '0.1.9',
        getSettings: async () => ({ zoom: 1, closeOnSend: false, focus: { chat: true, dev: true, mission: true }, pet: {}, name: '', xfer: { fileMiB: 512, files: 20000, sendGiB: 4 }, nextChat: true }),
        setSettings: async s => s,
        terminal: async () => ({ status: 200, body: { show: true } }),
        usage: async () => ({ status: 200, body: { limits: [], telemetryTab: true } }),
        openUpdates: async () => { window.calls.push(['openUpdates']); return { opened: true }; },
        restartService: async () => { window.calls.push(['restart']); return { restarted: true }; },
        repairService: async () => { window.calls.push(['repair']); return { error: 'dev-task-missing' }; },
        rebuild: async () => { window.calls.push(['rebuild']); await new Promise(r => { window.release = r; }); return { error: 'build-failed', detail: 'pnpm build exited 1' }; },
        mission: async () => new Promise(() => {}),
        chat: async (action, body) => {
          if (action === 'list') return { status: 200, body: { conversations: [], lists: {} } };
          if (action === 'projects') return { status: 200, body: { projects: [] } };
          if (action === 'fleetUpdates') return { status: 200, body: { machines: [] } };
          if (action === 'events' && body.only) return { status: 200, body: { events: [], cursor: 1 } };
          return new Promise(() => {});
        },
      };
      // A check runs, and the next read finds a downloaded release.
      if (updater) window.p9.updates = async a => {
        window.calls.push(['updates', a ?? null]);
        if (a?.check) u = { ...u, state: 'checking' };
        else if (a?.nightly !== undefined) u = { ...u, nightly: a.nightly };
        else if (a?.install) return u;
        else if (u.state === 'checking') u = { ...u, state: 'ready', available: '0.2.0' };
        return u;
      };
    }, { updater, source });
    await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
    // The sidebar's Updates arrow opens the popover with P9's row; Settings has the rest of Maintenance.
    const arrow = page.locator('[data-slot="sidebar-footer-updates"]');
    await arrow.click({ timeout: 15000 });
    const pop = page.locator('[data-slot="updates"]');
    await pop.waitFor();
    const settings = async () => {
      await arrow.click();
      await pop.waitFor({ state: 'detached' });
      await page.getByRole('button', { name: 'Settings', exact: true }).first().click();
      const win = page.locator('[data-slot="settings-maintenance"]');
      await win.waitFor({ timeout: 15000 });
      return win;
    };
    return { page, pop, settings, errors, calls: () => page.evaluate(() => window.calls) };
  };
  const { page, pop, settings, errors, calls } = await open({ updater: true, source: true });
  const toast = page.locator('[data-slot="toast"]');
  await pop.getByText('You have P9 0.1.9. You have the newest P9.').waitFor();
  assert.equal(await pop.locator('[data-slot="up-to-date"]').count(), 1, 'P9 is up to date (the programs are still being read)');
  // Check now: checking (the button off), then the 2 s re-read finds the download, and Restart to update installs it.
  await pop.getByRole('button', { name: 'Check now' }).click();
  await pop.getByText('Checking for a newer P9…').waitFor();
  assert.equal(await pop.getByRole('button', { name: 'Check now' }).isDisabled(), true);
  await pop.getByRole('button', { name: 'Restart to update' }).click({ timeout: 5000 });
  await pop.getByText('P9 0.2.0 is downloaded.', { exact: false }).waitFor();
  await page.waitForFunction(() => window.calls.some(c => c[0] === 'updates' && c[1]?.install));
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT updates-popover ' + (await page.screenshot()).toString('base64'));
  const win = await settings();
  if (!process.env.GITHUB_ACTIONS) { await win.scrollIntoViewIfNeeded(); await page.waitForTimeout(800); console.log('P9_SHOT maintenance ' + (await page.screenshot()).toString('base64')); }
  assert.deepEqual(await win.getByRole('button').allInnerTexts(), ['Reload', 'Restart', 'Repair', 'Rebuild'], 'no Updates row (the popover has it), and no Refresh Mission: /next has no Mission');
  const nightly = win.getByRole('checkbox', { name: 'Nightly builds' });
  await nightly.click();
  await page.waitForFunction(() => window.calls.some(c => c[0] === 'updates' && c[1]?.nightly === true));
  await page.waitForFunction(() => document.querySelector('[role="checkbox"][aria-label="Nightly builds"]')?.getAttribute('aria-checked') === 'true');
  // Restart: the old words. Repair: a dev window's missing task, as cause and fix.
  await win.getByRole('button', { name: 'Restart', exact: true }).click();
  await toast.filter({ hasText: 'P9 restarted.' }).waitFor();
  await win.getByRole('button', { name: 'Repair', exact: true }).click();
  await toast.filter({ hasText: 'This window runs on a second (dev) P9' }).waitFor();
  // Rebuild: Rebuilding… while the build runs, then the failure with its detail. Clicked as an element, not a point: the
  // Restart and Repair toasts can still sit over the window's bottom-right corner on a loaded run.
  await win.getByRole('button', { name: 'Rebuild', exact: true }).dispatchEvent('click');
  await win.getByRole('button', { name: 'Rebuilding…' }).waitFor();
  assert.equal(await win.getByRole('button', { name: 'Rebuilding…' }).isDisabled(), true);
  await page.evaluate(() => window.release());
  await toast.filter({ hasText: 'Could not rebuild P9 (build-failed: pnpm build exited 1)' }).waitFor();
  await win.getByRole('button', { name: 'Rebuild', exact: true }).waitFor();
  // Reload loads the page again.
  await Promise.all([page.waitForEvent('load'), win.getByRole('button', { name: 'Reload', exact: true }).click()]);
  assert.deepEqual(errors, []);
  // No updater, not a source checkout: the off line says how to update, Check now opens the releases page, no Nightly or Rebuild.
  const off = await open({ updater: false, source: false });
  await off.pop.getByText("Automatic updates are off. Check now opens GitHub's newest release in your browser", { exact: false }).waitFor();
  await off.pop.getByRole('button', { name: 'Check now' }).click();
  await off.page.waitForFunction(() => window.calls.some(c => c[0] === 'openUpdates'));
  const offWin = await off.settings();
  assert.deepEqual(await offWin.getByRole('button').allInnerTexts(), ['Reload', 'Restart', 'Repair']);
  assert.equal(await offWin.getByRole('checkbox', { name: 'Nightly builds' }).count(), 0);
  assert.deepEqual(off.errors, []);
});
