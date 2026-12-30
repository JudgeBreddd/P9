// /next's Asks (asks.mjs's questions an agent puts without stopping): the block under the message that asked, Asks (N) in
// the card, the chat list's count, an answer sent from the block, live changes from the daemon's 'ask' event, and the
// block on a narrow screen. The page runs on the built /next with the window's bridge answering as the daemon does.
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import { openDist, putAway, refView } from './next-live-shared.mjs';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { linkName, root } from './helpers.mjs';
import { kitCss } from '../apps/web/src/k9/kit.mjs';

const A = '11111111-1111-4111-8111-111111111111', B = '22222222-2222-4222-8222-222222222222';
const Q1 = 'aaaaaaaa-0000-4000-8000-000000000001', Q2 = 'aaaaaaaa-0000-4000-8000-000000000002', Q3 = 'aaaaaaaa-0000-4000-8000-000000000003', Q4 = 'aaaaaaaa-0000-4000-8000-000000000004';

describe('Asks on /next', { concurrency: 2 }, () => {
test('/next Asks: the block under its message, Asks N and the chat badge, an answer sent and shrunk, live from the push, and a narrow screen', { timeout: 90000 }, async (t) => {
  const { server, browser } = await openDist(t);
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message)); page.on('console', m => m.type() === 'error' && errors.push('console: ' + m.text()));

  const now = Date.now(), iso = ms => new Date(now - ms).toISOString();
  const long = 'Keep the old export endpoint for one more release and log every caller so the owners can move first';
  // Q1: asked in A's loaded transcript, open. Q2: A's, older, not in the loaded page (only the list has it). Q3: asked and
  // withdrawn in A's transcript (two events, one block).
  const q1 = { id: Q1, chat: A, folder: '/w', question: 'Ship the migration tonight or wait for the backup?', recommended: 'Wait for the backup', options: ['Ship tonight', 'Wait for the backup', long], why: 'The backup finishes at 02:00.', at: iso(5.5 * 60000), state: 'open' };
  const q2 = { id: Q2, chat: A, folder: '/w', question: 'Which region first?', options: ['EU', 'US'], merges: 'https://github.com/o/r/pull/8', at: iso(3 * 3600000), state: 'open' };
  const MERGED = 'aaaaaaaa-0000-4000-8000-000000000009';
  const q3 = { id: Q3, chat: A, folder: '/w', question: 'Rename the table too?', at: iso(20 * 60000), state: 'open' };
  const ev = (cursor, conversation, type, data = {}) => ({ cursor, conversation, type, at: now - (10 - cursor) * 60000, data });
  const HISTORY = [
    ev(1, A, 'user', { text: 'Plan the migration' }),
    ev(2, A, 'update', { sessionUpdate: 'tool_call', toolCallId: 't3', title: 'ask_user', kind: 'other', status: 'completed' }),
    ev(3, A, 'ask', q3),
    ev(4, A, 'ask', { ...q3, state: 'withdrawn', withdrawnBy: 'agent' }),
    ev(4.5, A, 'ask', { id: MERGED, chat: A, folder: '/w', question: 'Merge the phone fix?', merges: 'https://github.com/o/r/pull/7', at: iso(20 * 60000), state: 'withdrawn', withdrawnBy: 'merged' }),
    ev(5, A, 'update', { sessionUpdate: 'tool_call', toolCallId: 't1', title: 'ask_user', kind: 'other', status: 'completed' }),
    ev(6, A, 'ask', q1),
    ev(7, A, 'update', { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Asked; working on the schema meanwhile.' }, messageId: 'm1' }),
  ];
  const LIST = [
    { id: A, provider: 'claude', title: 'Deploy check', folder: '/w', project: 'p1', created: now - 9e5, used: now - 60000, state: 'idle' },
    { id: B, provider: 'codex', title: 'Release notes', folder: '/w', project: 'p1', created: now - 9e6, used: now - 9e6, state: 'idle' },
  ];
  await page.addInitScript(({ LIST, HISTORY, OPEN }) => {
    window.__calls = []; window.__queue = []; window.__wake = null;
    window.__push = (...e) => { window.__queue.push(...e); window.__wake?.(); };
    window.p9 = { chat: async (action, body) => {
      window.__calls.push([action, body]);
      if (action === 'list') return { status: 200, body: { conversations: LIST, lists: {} } };
      if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: 'P9 · Event Horizon', folder: '/w' }] } };
      if (action === 'asks') return { status: 200, body: { on: true, asks: OPEN } };
      if (action === 'answerAsk') {
        const was = OPEN.find(a => a.id === body.id);
        if (was.question === 'Which region first?') return { status: 409, body: { error: 'ask-delivering', state: 'delivering' } };
        return { status: 200, body: { ask: { ...was, state: 'answered', answer: body.text, answeredAt: new Date().toISOString(), via: body.via }, delivered: { chat: was.chat } } };
      }
      if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: 7 } };
      if (action === 'events' && body.only) return { status: 200, body: { events: HISTORY.filter(e => body.only.includes(e.conversation)), cursor: 7 } };
      if (action === 'events') {
        if (!window.__queue.length) await new Promise(r => { window.__wake = r; });
        const events = window.__queue.splice(0);
        return { status: 200, body: { events, cursor: Math.max(body.after, ...events.map(e => e.cursor)) } };
      }
      return new Promise(() => {});
    } };
  }, { LIST, HISTORY, OPEN: [q2, q1] });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  await page.getByText('Asked; working on the schema meanwhile.', { exact: true }).waitFor({ timeout: 15000 });

  // The open block: question, why, the recommended answer as the main button, the other options, None of these, a box, its age.
  const block = page.locator(`[data-ask-block="${Q1}"]`);
  await block.waitFor();
  assert.match(await block.textContent(), /Ship the migration tonight or wait for the backup\?/);
  assert.match(await block.textContent(), /The backup finishes at 02:00\./);
  assert.match(await block.textContent(), /asked 5m ago/, 'its age while open');
  const buttons = await block.getByRole('button').allTextContents();
  assert.deepEqual(buttons.filter(b => b !== 'Send'), ['Dismiss', 'Wait for the backup', 'Ship tonight', long, 'None of these'], 'the recommended first, each option once, None of these always');
  assert.deepEqual(await block.getByRole('button').evaluateAll(bs => bs.map(b => b.classList.contains('bg-primary'))), [false, true, false, false, false, false], 'the recommended one is the main button, alone');
  assert.equal(await block.getByRole('textbox', { name: 'Your answer' }).count(), 1, 'a box for an answer in the user\'s own words');
  // The withdrawn one: one line, once, though its open event came first.
  const gone = page.locator(`[data-ask-block="${Q3}"]`);
  assert.equal(await gone.count(), 1);
  assert.equal((await gone.textContent()).trim(), 'Withdrawn: Rename the table too?');
  assert.equal((await page.locator(`[data-ask-block="${MERGED}"]`).textContent()).trim(), 'PR #7 merged: Merge the phone fix?');
  const shots = async name => { if (!process.env.GITHUB_ACTIONS) for (const look of ['light', 'dark']) {
    await page.evaluate(d => document.documentElement.classList.toggle('dark', d), look === 'dark');
    await page.waitForTimeout(600); // the colours fade
    console.log(`P9_SHOT ${name}-${look} ` + (await page.screenshot()).toString('base64'));
  } };
  await shots('ask-merged');

  // Asks (N) in the card and the chat list's count.
  await page.getByRole('button', { name: 'Asks (2)' }).waitFor({ timeout: 5000 });
  const badge = name => page.locator('[data-slot="sidebar-thread"]', { hasText: name }).locator('[data-slot="thread-asks"]');
  assert.equal(await badge('Deploy check').textContent(), '2 Asks');
  assert.equal(await badge('Release notes').count(), 0, 'no badge at 0');
  // The list: oldest first; the one in the loaded transcript jumps to its message, the older one has no jump.
  await page.getByRole('button', { name: 'Asks (2)' }).click();
  const list = page.locator('[data-slot="asks-panel"]');
  await list.waitFor();
  const shown = await list.locator('section[data-slot="panel"] p.text-sm').allTextContents();
  assert.deepEqual(shown, ['Which region first?', 'Ship the migration tonight or wait for the backup?'], 'oldest first');
  assert.deepEqual(await list.locator('[data-ask-merges]').allTextContents(), ['Closes by itself once PR #8 is merged.'], 'the open Ask names its pull request');
  await shots('ask-merges');
  assert.equal(await list.getByRole('button', { name: 'Show in chat' }).count(), 1, 'only the one in the loaded transcript has a jump');

  // A narrow screen: the block fits, its long option wraps inside it, every button is a full button's height.
  await page.setViewportSize({ width: 390, height: 844 });
  // The narrow layout lands after the resize (a media-query change, then a redraw that rebuilds the chat column). A read
  // straight after the resize can see the desktop columns, or measure a block the redraw just threw away (every button
  // 0 high). Measure once the narrow layout's own threads button is drawn.
  await page.getByRole('button', { name: 'Open threads sidebar' }).waitFor({ timeout: 5000 });
  // The page redraws its columns for the narrow layout, so the block is found again in each read (no held handle).
  await block.evaluate(e => e.scrollIntoView({ block: 'center' }));
  const fit = await block.evaluate(e => {
    const r = e.getBoundingClientRect(), bs = [...e.querySelectorAll('button')].map(b => b.getBoundingClientRect());
    // What a short read saw, so a red names its cause: each button's height and min-height, the block's width, and whether
    // the desktop columns were still drawn, and whether the block was still on the page.
    const seen = { heights: bs.map(b => Math.round(b.height)), minHeight: [...e.querySelectorAll('button')].map(b => getComputedStyle(b).minHeight), blockWidth: Math.round(r.width), desktop: !!document.getElementById('next-sidebar'), connected: e.isConnected };
    return { right: r.right, width: window.innerWidth, scroll: e.scrollWidth - e.clientWidth, out: bs.filter(b => b.right > r.right + 1 || b.left < r.left - 1).length, low: bs.filter(b => b.height < 28).length, seen };
  });
  assert.ok(fit.right <= fit.width, `the block is on screen (${fit.right} of ${fit.width})`);
  assert.equal(fit.scroll, 0, 'nothing in it scrolls sideways');
  assert.equal(fit.out, 0, 'every button inside the block');
  assert.equal(fit.low, 0, `every button tall enough to tap: ${JSON.stringify(fit.seen)}`);
  await page.setViewportSize({ width: 1440, height: 900 });

  // Answering from the block: the POST goes once, from the chat, and the block shrinks to one line; the counts follow.
  await block.getByRole('button', { name: 'Wait for the backup' }).click();
  await block.getByText('You answered: Wait for the backup').waitFor({ timeout: 5000 });
  const sent = await page.evaluate(() => window.__calls.filter(c => c[0] === 'answerAsk').map(c => { const { op, ...b } = c[1]; return b; }));
  assert.deepEqual(sent, [{ id: Q1, text: 'Wait for the backup', via: 'chat' }]);
  assert.equal(await block.getByRole('button').count(), 0, 'shrunk: no buttons left');
  await page.getByRole('button', { name: 'Asks (1)' }).waitFor({ timeout: 5000 });
  assert.equal(await badge('Deploy check').textContent(), '1 Ask');

  // Live: a new Ask on another chat comes as the daemon's event, no list read again; withdrawn, its count goes.
  const reads = await page.evaluate(() => window.__calls.filter(c => c[0] === 'asks').length);
  const q4 = { id: Q4, chat: B, folder: '/w', question: 'Tag the release?', at: new Date().toISOString(), state: 'open' };
  await page.evaluate(e => window.__push(e), ev(8, B, 'ask', q4));
  await badge('Release notes').waitFor({ timeout: 5000 });
  assert.equal(await badge('Release notes').textContent(), '1 Ask');
  await page.evaluate(e => window.__push(e), ev(9, B, 'ask', { ...q4, state: 'withdrawn', withdrawnBy: 'agent' }));
  await badge('Release notes').waitFor({ state: 'detached', timeout: 5000 });
  assert.equal(await page.evaluate(() => window.__calls.filter(c => c[0] === 'asks').length), reads, 'no polling: the list was read once');

  // Another window's answer still being delivered: this one's answer is refused as retryable, the Ask shows as being sent
  // with no buttons and says why; that delivery failing opens it again, buttons back, note gone.
  if (!(await list.isVisible())) await page.getByRole('button', { name: 'Asks (1)' }).click();
  const q2Block = list.locator('section[data-slot="panel"]', { hasText: 'Which region first?' });
  await q2Block.getByRole('button', { name: 'EU', exact: true }).click();
  const q2Line = list.locator('[data-ask-state="delivering"]');
  await q2Line.waitFor({ timeout: 5000 });
  assert.match(await q2Line.textContent(), /An answer is being sent.*Another answer to this Ask is being sent/);
  assert.equal(await q2Line.getByRole('button').count(), 0, 'no second answer while one is delivered');
  await page.evaluate(e => window.__push(e), ev(10, A, 'ask', q2));
  await q2Block.getByRole('button', { name: 'EU', exact: true }).waitFor({ timeout: 5000 });
  assert.equal(await list.getByRole('alert').count(), 0);
  assert.deepEqual(errors, []);
});

// The Workspace card's Asks switch: on, Asks (0) with none open; off, gone at 0 and back while one waits, until answered
// or withdrawn. Asks and Scheduled are in the card's checklist.
test('/next card: Asks on shows Asks (0); switched off it shows only while an Ask waits', { timeout: 60000 }, async (t) => {
  const { server, browser } = await openDist(t);
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message)); page.on('console', m => m.type() === 'error' && errors.push('console: ' + m.text()));
  const shot = async name => { if (!process.env.GITHUB_ACTIONS) console.log(`P9_SHOT ${name} ` + (await page.screenshot()).toString('base64')); };
  const now = Date.now();
  const LIST = [{ id: A, provider: 'claude', title: 'Deploy check', folder: '/w', project: 'p1', created: now - 9e5, used: now - 60000, state: 'idle' }];
  const HISTORY = [{ cursor: 1, conversation: A, type: 'user', at: now - 60000, data: { text: 'Plan the migration' } }];
  await page.addInitScript(({ LIST, HISTORY }) => {
    window.__queue = []; window.__wake = null;
    window.__push = (...e) => { window.__queue.push(...e); window.__wake?.(); };
    window.p9 = { chat: async (action, body) => {
      if (action === 'list') return { status: 200, body: { conversations: LIST, lists: {} } };
      if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: 'P9', folder: '/w' }] } };
      if (action === 'asks') return { status: 200, body: { on: true, asks: [] } };
      if (action === 'events' && body.only) return { status: 200, body: { events: HISTORY.filter(e => body.only.includes(e.conversation)), cursor: 1 } };
      if (action === 'events') {
        if (!window.__queue.length) await new Promise(r => { window.__wake = r; });
        const events = window.__queue.splice(0);
        return { status: 200, body: { events, cursor: Math.max(body.after, ...events.map(e => e.cursor)) } };
      }
      return new Promise(() => {});
    } };
  }, { LIST, HISTORY });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  await page.getByText('Plan the migration', { exact: true }).waitFor({ timeout: 15000 });
  const card = page.locator('[data-slot="workspace-panel"]');
  const asks = card.locator('[data-slot="asks-button"]');
  await asks.waitFor({ timeout: 5000 });
  assert.equal(await asks.innerText(), 'Asks (0)', 'on: shown with none open');

  await card.click({ button: 'right', position: { x: 40, y: 20 } });
  const menu = page.locator('[data-slot="card-sections-menu"]');
  await menu.waitFor();
  for (const name of ['Asks', 'Scheduled']) assert.equal(await menu.getByRole('menuitemcheckbox', { name, exact: true }).getAttribute('aria-checked'), 'true', `${name} is listed, on`);
  await shot('card-checklist-asks');
  await menu.getByRole('menuitemcheckbox', { name: 'Asks', exact: true }).click();
  await page.keyboard.press('Escape');
  if (await menu.isVisible()) await page.keyboard.press('Escape');
  await menu.waitFor({ state: 'hidden', timeout: 5000 });
  await asks.waitFor({ state: 'detached', timeout: 5000 });

  const q = { id: Q1, chat: A, folder: '/w', question: 'Ship tonight?', options: ['Yes', 'No'], at: new Date().toISOString(), state: 'open' };
  await page.evaluate(e => window.__push(e), { cursor: 2, conversation: A, type: 'ask', at: Date.now(), data: q });
  await card.getByRole('button', { name: 'Asks (1)' }).waitFor({ timeout: 5000 });
  await shot('card-asks-off-waiting');
  await page.evaluate(e => window.__push(e), { cursor: 3, conversation: A, type: 'ask', at: Date.now(), data: { ...q, state: 'withdrawn', withdrawnBy: 'agent' } });
  await asks.waitFor({ state: 'detached', timeout: 5000 });
  assert.deepEqual(await page.evaluate(() => JSON.parse(localStorage.getItem('p9-next-workspace-card'))), ['asks'], 'the switch is kept');
  assert.deepEqual(errors, []);
});

// The chat list's quick actions: a row waiting on you jumps to its Ask, an idle row archives from hover, a row's PR number
// opens that chat's PR view, and the row menu (a phone's long press) carries the same.
test('/next rows: Go to the Ask scrolls to it, the PR number opens the PR view, Archive on hover, the row menu', { timeout: 90000 }, async (t) => {
  const { server, browser } = await openDist(t);
  const now = Date.now();
  const q = { id: Q1, chat: A, folder: '/w', question: 'Ship the migration tonight?', options: ['Yes', 'No'], at: new Date(now - 9e5).toISOString(), state: 'open' };
  const HISTORY = [
    { cursor: 1, conversation: A, type: 'user', at: now - 9e5, data: { text: 'Plan the migration' } },
    { cursor: 2, conversation: A, type: 'ask', at: now - 9e5, data: q },
    // Enough after the Ask that the chat, opened at its end, has the Ask out of sight.
    ...Array.from({ length: 30 }, (_, i) => ({ cursor: 3 + i, conversation: A, type: 'update', at: now - 8e5 + i, data: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: `Step ${i + 1} of the schema work is done and checked.\n\n` }, messageId: `m${i}` } })),
  ];
  const C = '33333333-3333-4333-8333-333333333333', W = '44444444-4444-4444-8444-444444444444';
  // A is a front chat whose worker W also waits on an Ask: the front chat's open Asks list W's first, and the jump is to A's own.
  const qw = { id: '55555555-5555-4555-8555-555555555555', chat: W, folder: '/w', question: 'Which table first?', options: ['Users', 'Orders'], at: new Date(now - 6e5).toISOString(), state: 'open' };
  const LIST = [
    { id: A, provider: 'claude', title: 'Deploy check', folder: '/w', project: 'p1', created: now - 9e5, used: now - 60000, state: 'idle', front: true },
    { id: W, provider: 'claude', title: 'Schema worker', folder: '/w', project: 'p1', created: now - 9e5, used: now - 9e6 - 2, state: 'idle', parent: A },
    { id: B, provider: 'codex', title: 'Release notes', folder: '/b', project: 'p1', created: now - 9e6, used: now - 9e6, state: 'idle' },
    { id: C, provider: 'claude', title: 'Build run', folder: '/w', project: 'p1', created: now - 9e6, used: now - 9e6 - 1, state: 'turn', turnAt: now - 60000 },
  ];
  const open = async (viewport) => {
    const page = await browser.newPage({ viewport, ...(viewport.width < 500 && { hasTouch: true, isMobile: true }) });
    const errors = []; page.on('pageerror', e => errors.push(e.message));
    await page.addInitScript(({ LIST, HISTORY, q, qw, B }) => {
      window.__calls = [];
      const ST = { root: '/b', branch: 'feat/x', isDefault: false, defaultBranch: 'main', head: 'abc1234', remote: 'origin', upstream: 'origin/feat/x', upRemote: 'origin', upBranch: 'feat/x', ahead: 0, behind: 0, stamp: 's1', files: [] };
      window.answers = [];
      window.p9 = { onUpdateAsk: (cb) => { window.askUpdate = cb; }, updateAnswer: async (...a) => { window.answers.push(a); return true; }, chat: async (action, body) => {
        window.__calls.push([action, body]);
        if (action === 'list') return { status: 200, body: { conversations: LIST, lists: {} } };
        if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: 'P9', folder: '/w', github: { repo: 'o/r' } }] } };
        if (action === 'asks') return { status: 200, body: { on: true, asks: [q, qw] } };
        if (action === 'gitStatus') return body.id === B ? { status: 200, body: ST } : { status: 200, body: { error: 'not-a-repo' } };
        if (action === 'gitPr') return { status: 200, body: { root: '/b', remote: 'origin', branch: 'feat/x', local: 'feat/x', head: 'abc1234', gh: 'ok', pr: { number: 7, url: 'https://github.com/o/r/pull/7', title: 'Add the thing', isDraft: false, checksWord: '2 passed', detail: { state: 'OPEN', checks: 'SUCCESS' } } } };
        if (action === 'githubReference') return { status: 200, body: { repo: 'o/r', number: 7, title: 'Add the thing', kind: 'pull', state: 'OPEN', canMerge: false, head: 'a'.repeat(40), url: 'https://github.com/o/r/pull/7', comments: [], checks: [] } };
        if (action === 'archiveChat' || action === 'cancel') return { status: 200, body: {} };
        if (action === 'chatFolder') return { status: 200, body: body.id === B ? { folder: '/b', branch: 'feat/x', cursor: 40 } : { folder: '/w', branch: null, cursor: 40 } };
        if (action === 'events' && body.only) return { status: 200, body: { events: HISTORY.filter(e => body.only.includes(e.conversation)), cursor: 40 } };
        return new Promise(() => {});
      } };
    }, { LIST, HISTORY, q, qw, B });
    await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
    const row = name => page.locator('[data-slot="sidebar-thread"]', { has: page.locator('[data-slot="thread-title"]', { hasText: new RegExp(`^${name}$`) }) });
    const shot = async name => { await page.waitForTimeout(300); if (!process.env.GITHUB_ACTIONS) console.log(`P9_SHOT ${name} ` + (await page.screenshot()).toString('base64')); };
    const calls = action => page.evaluate(a => window.__calls.filter(c => c[0] === a).map(c => c[1]), action);
    return { page, errors, row, shot, calls };
  };

  const { page, errors, row, shot, calls } = await open({ width: 1440, height: 900 });
  await row('Release notes').waitFor({ timeout: 15000 });
  // B first, so its folder (and PR) is read; its row then carries #7.
  await row('Release notes').click();
  const pr = row('Release notes').locator('[data-slot="thread-pr"]');
  await pr.waitFor({ timeout: 5000 });
  assert.equal(await pr.textContent(), '#7');

  // A waits on you: its hover action is Go to the Ask, not Archive; it opens A at the Ask, not at the chat's end.
  await row('Deploy check').hover();
  assert.equal(await row('Deploy check').locator('[data-slot="thread-archive"]').count(), 0, 'no Archive on a row that waits on you');
  const go = row('Deploy check').locator('[data-slot="thread-go-ask"]');
  assert.equal(await go.getAttribute('aria-label'), 'Go to the Ask in Deploy check');
  await shot('row-go-ask-hover');
  await go.click();
  const block = page.locator(`[data-ask-block="${Q1}"]`);
  await block.waitFor({ timeout: 5000 });
  await page.waitForFunction(id => { const e = document.querySelector(`[data-ask-block="${id}"]`); const r = e?.getBoundingClientRect(); return r && r.bottom > 0 && r.top < innerHeight; }, Q1, { timeout: 5000 });
  const at = await block.evaluate(e => { let p = e.parentElement; while (p && !(p.scrollHeight > p.clientHeight + 4 && /auto|scroll/.test(getComputedStyle(p).overflowY))) p = p.parentElement; return p && [p.scrollTop, p.clientHeight, p.scrollHeight]; });
  assert.ok(at && at[0] + at[1] < at[2] - 40, 'scrolled up from the end: ' + JSON.stringify(at));
  await shot('row-go-ask-landed');

  // An update started on another machine: an answer typed and not sent is named, also with its chat no longer shown.
  const ask = page.locator('[data-slot="update-ask"]'), push = (id) => page.evaluate((id) => window.askUpdate({ id, at: 1, version: '99.1.0', until: Date.now() }), id);
  await block.getByLabel('Your answer').fill('Half an answer');
  await row('Release notes').click(); await block.waitFor({ state: 'detached' });
  await push('u1'); await ask.getByText('your answer to an Ask').waitFor(); assert.deepEqual(await page.evaluate(() => window.answers), []);
  await shot('update-ask-unsent-answer');
  await ask.getByRole('button', { name: 'Later' }).click(); await ask.waitFor({ state: 'detached' });
  await row('Deploy check').hover(); await go.click(); await block.getByLabel('Your answer').fill('');
  await push('u2'); await page.waitForFunction(() => window.answers.length === 2); assert.deepEqual(await page.evaluate(() => window.answers), [['u1', 'later'], ['u2', 'now']]);

  // B's #7, clicked from A: B opens with its PR view.
  await pr.click();
  const view = page.locator('[data-slot="github-reference"]');
  await view.waitFor({ timeout: 5000 });
  assert.deepEqual((await calls('githubReference')).filter(b => !b.kept && !b.diff).map(b => [b.id, b.number]), [[B, 7]]);
  await page.waitForFunction(() => document.querySelector('[data-slot="sidebar-thread-card"][data-active="true"]')?.textContent.includes('Release notes'));
  await shot('row-pr-view');
  await putAway(page, view);

  // The row menu: Go to the Ask on A, Open PR #7 on B (no Stop the turn: no turn runs there).
  await row('Deploy check').hover();
  await page.getByRole('button', { name: 'More for Deploy check' }).click();
  const menu = page.locator('[data-slot="thread-menu"]');
  await menu.waitFor();
  assert.equal(await menu.locator('[data-slot="chat-go-ask"]').count(), 1);
  assert.equal(await menu.locator('[data-slot="chat-open-pr"]').count(), 0, 'no PR on A');
  await page.keyboard.press('Escape'); await menu.waitFor({ state: 'detached' });
  await row('Release notes').hover();
  await page.getByRole('button', { name: 'More for Release notes' }).click();
  await menu.waitFor();
  assert.equal(await menu.locator('[data-slot="chat-open-pr"]').innerText(), 'Open PR #7');
  assert.equal(await menu.locator('[data-slot="chat-go-ask"]').count(), 0, 'B waits on nobody');
  assert.equal(await menu.locator('[data-slot="chat-stop-turn"]').count(), 0);
  await page.keyboard.press('Escape'); await menu.waitFor({ state: 'detached' });

  // B is idle: Archive on hover archives it.
  await row('Release notes').hover();
  const archive = row('Release notes').locator('[data-slot="thread-archive"]');
  assert.equal(await archive.getAttribute('aria-label'), 'Archive Release notes');
  await shot('row-archive-hover-dark');
  await archive.click();
  await page.waitForFunction(() => window.__calls.some(c => c[0] === 'archiveChat'));
  assert.deepEqual((await calls('archiveChat')).map(({ op, ...b }) => b), [{ id: B, archived: true }]);
  assert.deepEqual(errors, []);

  // A phone: no hover actions; the row menu holds them.
  const ph = await open({ width: 390, height: 844 });
  await ph.page.getByRole('button', { name: 'Open threads sidebar' }).click({ timeout: 15000 });
  // Stop is offered once the daemon has confirmed the turn, as on a desktop row: the chat is opened first.
  await ph.row('Build run').click();
  await ph.page.getByRole('button', { name: 'Open threads sidebar' }).click();
  await ph.page.getByRole('button', { name: 'More for Build run' }).click();
  await ph.page.locator('[data-slot="chat-stop-turn"]').click();
  await ph.page.waitForFunction(() => window.__calls.some(c => c[0] === 'cancel'));
  assert.deepEqual((await ph.calls('cancel')).map(b => b.id), [C]);
  await ph.row('Deploy check').waitFor();
  assert.equal(await ph.row('Deploy check').locator('[data-slot="thread-go-ask"]').isVisible(), false, 'hidden on a touch screen');
  await ph.page.getByRole('button', { name: 'More for Deploy check' }).click();
  const pm = ph.page.locator('[data-slot="thread-menu"]');
  await pm.waitFor();
  assert.equal(await pm.locator('[data-slot="chat-go-ask"]').innerText(), 'Go to the Ask');
  await ph.shot('row-menu-phone');
  await pm.locator('[data-slot="chat-go-ask"]').click();
  await ph.page.waitForFunction(id => { const e = document.querySelector(`[data-ask-block="${id}"]`); const r = e?.getBoundingClientRect(); return r && r.bottom > 0 && r.top < innerHeight; }, Q1, { timeout: 5000 });
  await ph.shot('row-go-ask-phone');
  assert.deepEqual(ph.errors, []);
});

// What the agent goes with when no answer comes: the open Ask says it beforehand; once chosen, live, the block shows
// the choice and why with Keep it first. The same on a phone's width, and in the Asks inbox widget.
// Times whose minutes a test reads sit mid-minute (7.5, 5.5): a clock set back a second or two still reads the same.
const chosen = (now) => {
  const at = new Date(now - 12 * 60000).toISOString();
  const first = { id: Q1, chat: A, folder: '/w', agent: 'Claude', question: 'Which name should the export button have?', recommended: 'Export', options: ['Export', 'Save a copy', 'Download'], at, state: 'open', ifNoAnswer: { choice: 'Export', at: new Date(now + 7.5 * 60000).toISOString() } };
  const { ifNoAnswer, ...rest } = first;
  return { first, timed: { ...rest, chose: { choice: 'Export', by: 'timer', at: new Date(now).toISOString() } }, own: { ...rest, chose: { choice: 'Download', why: 'The other pages already say Download.', by: 'agent', at: new Date(now).toISOString() } } };
};

test('/next Asks: what the agent goes with is said beforehand, then shown live with Keep it first; kept is sent as the choice; it fits a phone', { timeout: 90000 }, async (t) => {
  const { server, browser } = await openDist(t);
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message)); page.on('console', m => m.type() === 'error' && errors.push('console: ' + m.text()));
  const shot = async name => { if (process.env.GITHUB_ACTIONS) return; for (const look of ['light', 'dark']) { await page.evaluate(d => document.documentElement.classList.toggle('dark', d), look === 'dark'); await page.waitForTimeout(300); console.log(`P9_SHOT ${name}-${look} ` + (await page.screenshot()).toString('base64')); } };
  const now = Date.now(), { first, timed, own } = chosen(now);
  const LIST = [{ id: A, provider: 'claude', title: 'Export page', folder: '/w', project: 'p1', created: now - 9e5, used: now - 60000, state: 'idle' }];
  const HISTORY = [{ cursor: 1, conversation: A, type: 'user', at: now - 15 * 60000, data: { text: 'Build the export page' } },
    { cursor: 2, conversation: A, type: 'ask', at: now - 12 * 60000, data: first },
    { cursor: 3, conversation: A, type: 'update', at: now - 11 * 60000, data: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Asked; building the rest meanwhile.' }, messageId: 'm1' } }];
  await page.addInitScript(({ LIST, HISTORY, OPEN }) => {
    window.__calls = []; window.__queue = []; window.__wake = null;
    window.__push = (...e) => { window.__queue.push(...e); window.__wake?.(); };
    window.p9 = { chat: async (action, body) => {
      if (action === 'list') return { status: 200, body: { conversations: LIST, lists: {} } };
      if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: 'P9', folder: '/w' }] } };
      if (action === 'asks') return { status: 200, body: { on: true, asks: OPEN } };
      if (action === 'answerAsk') { window.__calls.push([body.text, body.via]); return { status: 200, body: { ask: { ...window.__last, state: 'answered', answer: body.text, via: body.via }, delivered: { chat: LIST[0].id } } }; }
      if (action === 'events' && body.only) return { status: 200, body: { events: HISTORY.filter(e => body.only.includes(e.conversation)), cursor: 3 } };
      if (action === 'events') {
        if (!window.__queue.length) await new Promise(r => { window.__wake = r; });
        const events = window.__queue.splice(0);
        window.__last = events.at(-1)?.data;
        return { status: 200, body: { events, cursor: Math.max(body.after, ...events.map(e => e.cursor)) } };
      }
      return new Promise(() => {});
    } };
  }, { LIST, HISTORY, OPEN: [first] });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  const block = page.locator(`[data-ask-block="${Q1}"]`);
  await block.waitFor({ timeout: 15000 });
  assert.match(await block.locator('[data-ask-if-none]').textContent(), /^With no answer, Claude goes with Export in [78] min\.$/);
  await shot('ask-before-choice');

  const push = (cursor, data) => page.evaluate(e => window.__push(e), { cursor, conversation: A, type: 'ask', at: Date.now(), data });
  const labels = async () => (await block.getByRole('button').allTextContents()).filter(b => b !== 'Send');
  const main = () => block.getByRole('button').evaluateAll(bs => bs.filter(b => b.classList.contains('bg-primary')).map(b => b.textContent));
  await push(4, timed);
  await block.getByText('Claude went with Export', { exact: true }).waitFor({ timeout: 5000 });
  assert.match(await block.textContent(), /No answer came in time\./);
  assert.equal(await block.locator('[data-ask-if-none]').count(), 0);
  assert.deepEqual(await labels(), ['Dismiss', 'Keep it', 'Save a copy', 'Download', 'None of these']);
  await push(5, own);
  await block.getByText('Claude went with Download', { exact: true }).waitFor({ timeout: 5000 });
  assert.match(await block.textContent(), /The other pages already say Download\./);
  assert.deepEqual(await labels(), ['Dismiss', 'Keep it', 'Export', 'Save a copy', 'None of these'], 'the recommended answer it did not take is one of the others');
  assert.deepEqual(await main(), ['Keep it'], 'Keep it is the main button, alone');
  assert.equal(await block.getByRole('textbox', { name: 'Your answer' }).count(), 1);
  await shot('ask-choice');

  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole('button', { name: 'Open threads sidebar' }).waitFor({ timeout: 5000 });
  await block.evaluate(e => e.scrollIntoView({ block: 'center' }));
  assert.deepEqual(await block.evaluate(e => { const r = e.getBoundingClientRect(); return [r.right <= innerWidth, e.scrollWidth - e.clientWidth, [...e.querySelectorAll('button')].filter(b => b.getBoundingClientRect().right > r.right + 1).length]; }), [true, 0, 0], 'it fits a narrow screen');
  await shot('ask-choice-phone');
  await page.setViewportSize({ width: 1280, height: 800 });

  await block.getByRole('button', { name: 'Keep it' }).click();
  await block.getByText('You kept: Download').waitFor({ timeout: 5000 });
  assert.deepEqual(await page.evaluate(() => window.__calls), [['Download', 'chat']], 'kept is the choice itself');
  await shot('ask-kept');
  assert.deepEqual(errors, []);
});

test('Asks inbox widget: a choice made while its row is drawn replaces the row, keeps the typed text, and Keep it answers with the choice', { timeout: 60000 }, async (t) => {
  const { server, browser } = await openDist(t);
  const now = Date.now(), { first, own } = chosen(now);
  const shape = ({ chat, folder, state, ...x }) => ({ ...x, title: 'Export page', folder: 'web', age: 12 * 60000 });
  for (const look of ['light', 'dark']) {
    const page = await browser.newPage({ viewport: { width: 360, height: 300 } });
    const errors = []; page.on('pageerror', e => errors.push(e.message));
    await page.goto(`http://127.0.0.1:${server.address().port}/next/`); // P9's own theme colours, for the kit
    const vars = await page.evaluate(d => { document.documentElement.classList.toggle('dark', d); const s = getComputedStyle(document.documentElement), out = {}; for (const r of [...document.styleSheets].flatMap(x => [...x.cssRules])) for (const m of r.cssText.matchAll(/(--[\w-]+):/g)) out[m[1]] ??= s.getPropertyValue(m[1]); return out; }, look === 'dark');
    await page.goto('about:blank');
    await page.setContent('<script>window.sent = []; window.p9answer = (id, text) => sent.push([id, text]);</script>' + readFileSync(path.join(root, 'community/widgets/asks-inbox/card.html'), 'utf8').replace('<!doctype html>', '') + `<style>body{background:${vars['--background'] ?? ''}}${kitCss(look === 'dark', v => vars[v] ?? '')}</style>`);
    const draw = asks => page.evaluate(detail => dispatchEvent(new CustomEvent('p9data', { detail })), { asks: asks.map(shape) });
    await draw([first]);
    assert.match(await page.locator('li').innerText(), /With no answer, Claude goes with Export at /);
    await page.getByRole('textbox').fill('my own');
    // A later time alone (P9 started again after it was held) changes the line in place.
    const line = await page.locator('li p.why').last().innerText();
    await draw([{ ...first, ifNoAnswer: { ...first.ifNoAnswer, at: new Date(Date.parse(first.ifNoAnswer.at) + 7 * 60000).toISOString() } }]);
    const later = await page.locator('li p.why').last().innerText();
    assert.match(later, /With no answer, Claude goes with Export at /);
    assert.notEqual(later, line);
    assert.equal(await page.getByRole('textbox').inputValue(), 'my own');
    await draw([own]);
    await page.getByText('Claude went with Download', { exact: true }).waitFor({ timeout: 5000 });
    assert.equal(await page.locator('li').count(), 1);
    assert.equal(await page.getByRole('textbox').inputValue(), 'my own');
    assert.deepEqual(await page.getByRole('button').allTextContents(), ['Keep it', 'Export', 'Save a copy', 'None of these', 'Send']);
    if (!process.env.GITHUB_ACTIONS) console.log(`P9_SHOT asks-inbox-choice-${look} ` + (await page.screenshot()).toString('base64'));
    await page.getByRole('button', { name: 'Keep it' }).click();
    assert.deepEqual(await page.evaluate(() => window.sent), [[Q1, 'Download']]);
    assert.deepEqual(errors, []);
    await page.close();
  }
});

// the keep-warm switch under Asks, on the desktop and at a phone's width, and the one line a waiting chat gets.
test('/next Asks: the keep-warm switch under the Asks switch, greyed when Asks are off, and the chat\'s Kept warm line', { timeout: 90000 }, async (t) => {
  const { server, browser } = await openDist(t);
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message)); page.on('console', m => m.type() === 'error' && errors.push('console: ' + m.text()));
  const shot = async name => { if (process.env.GITHUB_ACTIONS) return; for (const look of ['light', 'dark']) { await page.evaluate(d => document.documentElement.classList.toggle('dark', d), look === 'dark'); await page.waitForTimeout(300); console.log(`P9_SHOT ${name}-${look} ` + (await page.screenshot({ animations: 'disabled' })).toString('base64')); } };
  const now = Date.now(), at = ms => now - ms * 60000;
  const IDLE = '99999999-9999-4999-8999-999999999999', BUSY = 'bbbbbbbb-9999-4999-8999-999999999999';
  const LIST = [{ id: A, provider: 'claude', title: 'Deploy check', folder: '/w', project: 'p1', created: at(200), used: at(130), state: 'idle' },
    { id: IDLE, provider: 'claude', title: 'Tidy the docs', folder: '/w', project: 'p1', created: at(400), used: at(260), state: 'idle' },
    { id: BUSY, provider: 'claude', title: 'Sort the photos', folder: '/w', project: 'p1', created: at(410), used: at(270), state: 'idle' }];
  const q = { id: Q1, chat: A, folder: '/w', question: 'Ship tonight?', options: ['Yes', 'No'], at: new Date(at(130)).toISOString(), state: 'open' };
  const HISTORY = [{ cursor: 1, conversation: A, type: 'user', at: at(131), data: { text: 'Plan the migration' } },
    { cursor: 2, conversation: A, type: 'ask', at: at(130), data: q },
    { cursor: 3, conversation: A, type: 'update', at: at(130), data: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Asked; waiting on you.' }, messageId: 'm1' } },
    { cursor: 4, conversation: A, type: 'turn-end', at: at(130), data: { stopReason: 'end_turn' } },
    { cursor: 5, conversation: A, type: 'warm', at: at(75), data: { n: 1 } },
    { cursor: 6, conversation: A, type: 'warm', at: at(20), data: { n: 2 } },
    { cursor: 7, conversation: IDLE, type: 'user', at: at(262), data: { text: 'Tidy the docs' } },
    { cursor: 8, conversation: IDLE, type: 'update', at: at(261), data: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Done: the docs are tidy.' }, messageId: 'm2' } },
    { cursor: 9, conversation: IDLE, type: 'turn-end', at: at(260), data: { stopReason: 'end_turn' } },
    ...[1, 2, 3].map(n => ({ cursor: 9 + n, conversation: IDLE, type: 'warm', at: at(260 - 53 * n), data: { n, idle: true } })),
    { cursor: 13, conversation: IDLE, type: 'idle-compact', at: at(48), data: { from: 412345, to: 12400 } },
    { cursor: 14, conversation: BUSY, type: 'user', at: at(54), data: { text: 'Sort the photos' } },
    { cursor: 15, conversation: BUSY, type: 'turn-end', at: at(53), data: { stopReason: 'end_turn' } },
    { cursor: 16, conversation: BUSY, type: 'idle-compacting', at: at(1), data: {} },
    { cursor: 17, conversation: BUSY, type: 'held', at: at(0), data: { id: 'h1', text: 'Then name the albums', when: 'queue', compacting: true } }];
  const fake = ({ LIST, HISTORY, q }) => {
    window.__asks = { on: true }; window.__compact = false;
    window.p9 = { chat: async (action, body) => {
      if (action === 'list') return { status: 200, body: { conversations: LIST, lists: {} } };
      if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: 'P9', folder: '/w' }] } };
      if (action === 'asks') return { status: 200, body: { ...window.__asks, asks: [q] } };
      if (action === 'asksSetting') { Object.assign(window.__asks, body); if (window.__asks.warm === true) delete window.__asks.warm; return { status: 200, body: body }; }
      if (action === 'idleCompact') { if (body?.on !== undefined) window.__compact = body.on; return { status: 200, body: { on: window.__compact } }; }
      if (action === 'events' && body.only) return { status: 200, body: { events: HISTORY.filter(e => body.only.includes(e.conversation)), cursor: 17 } };
      return new Promise(() => {});
    } };
  };
  await page.addInitScript(fake, { LIST, HISTORY, q });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  const line = page.getByText('Kept warm 2 times while waiting');
  await line.waitFor({ timeout: 15000 });
  assert.equal(await page.getByText(/Kept warm/).count(), 1, 'one line, updated');
  await shot('keep-warm-line');
  // A long idle chat P9 compacted: that line takes the place of the kept-warm one.
  await page.getByText('Tidy the docs').first().click();
  await page.getByText(/^Compacted while idle, 412k to 12k · \d/).waitFor({ timeout: 15000 });
  assert.equal(await page.getByText(/Kept warm/).count(), 0, 'one line, not two');
  assert.equal(await page.locator('[data-slot="chat-state"]').innerText(), 'Idle');
  // A message sent while P9 is compacting the chat.
  await page.getByText('Sort the photos').first().click();
  const waiting = p => p.getByText('Sends after compacting', { exact: true }), state = p => p.locator('[data-slot="chat-state"]').innerText();
  await waiting(page).waitFor({ timeout: 15000 });
  assert.equal(await state(page), 'Compacting');
  await page.setViewportSize({ width: 390, height: 844 });
  await waiting(page).waitFor();
  assert.equal(await page.locator('[data-slot="chat-state"]').count(), 0, 'a phone keeps that room for the title, as for Idle');
  assert.ok((await waiting(page).boundingBox()).height < 24, 'one line on a phone');
  // The pictures: each look on a page opened in it.
  if (!process.env.GITHUB_ACTIONS) for (const look of ['light', 'dark']) {
    const p = await browser.newPage({ viewport: { width: 1440, height: 900 }, colorScheme: look });
    await p.addInitScript(fake, { LIST, HISTORY, q });
    if (look === 'light') await p.route('**/next/', async r => { const res = await r.fetch(); await r.fulfill({ response: res, body: (await res.text()).replace(/(<html[^>]*?) class="?dark"?/, '$1') }); });
    await p.goto(page.url().split('#')[0]);
    const take = async name => { await p.waitForTimeout(400); console.log(`P9_SHOT ${name}-${look} ` + (await p.screenshot({ animations: 'disabled' })).toString('base64')); };
    await p.getByText('Tidy the docs').first().click();
    await p.getByText(/^Compacted while idle/).waitFor({ timeout: 15000 });
    assert.equal(await p.evaluate(() => document.documentElement.classList.contains('dark')), look === 'dark');
    await take('idle-compact-line');
    await p.getByText('Sort the photos').first().click();
    await waiting(p).waitFor({ timeout: 15000 });
    await take('idle-compact-waiting');
    await p.setViewportSize({ width: 390, height: 844 });
    await waiting(p).waitFor();
    await take('idle-compact-waiting-phone');
    await p.close();
  }
  await page.setViewportSize({ width: 1440, height: 900 });

  await page.getByRole('button', { name: 'Settings', exact: true }).first().click();
  const win = page.locator('[data-slot="settings-window"]');
  await win.getByRole('navigation', { name: 'Settings pages' }).getByRole('button', { name: 'Chat Focus' }).click();
  const asks = win.getByRole('checkbox', { name: 'Agents can ask without stopping' });
  const warm = win.getByRole('checkbox', { name: 'Keep long chats warm while they wait on you' });
  await warm.scrollIntoViewIfNeeded();
  assert.equal(await warm.isChecked(), true, 'on unless turned off');
  await shot('keep-warm-setting');
  await warm.click();
  await page.waitForFunction(() => window.__asks.warm === false);
  assert.equal(await warm.isChecked(), false);
  await asks.click();
  await page.waitForFunction(() => window.__asks.on === false);
  assert.equal(await warm.isDisabled(), true, 'greyed when Asks are off');
  await shot('keep-warm-setting-asks-off');
  await asks.click();
  await warm.click();
  const compact = win.getByRole('checkbox', { name: 'Compact long idle chats' });
  await compact.scrollIntoViewIfNeeded();
  assert.equal(await compact.isChecked(), false, 'off unless turned on');
  await shot('idle-compact-setting-off');
  await compact.click();
  await page.waitForFunction(() => window.__compact === true);
  assert.equal(await compact.isChecked(), true);
  await shot('idle-compact-setting');
  await page.setViewportSize({ width: 390, height: 844 });
  await warm.scrollIntoViewIfNeeded();
  await shot('keep-warm-setting-narrow');
  assert.deepEqual(errors, []);
});

// An Ask's #N opens P9's PR view, read from the asking chat's repository: in place when the open chat links the same one,
// by opening the asking chat when it does not (a worker's Ask in a front chat), and no link where it has no repository.
test('/next Asks: #N in an Ask opens that pull request\'s view, from the chat and the Asks list, desktop and phone', { timeout: 120000 }, async (t) => {
  const { server, browser } = await openDist(t);
  const now = Date.now();
  const [W, X, N] = ['66666666-6666-4666-8666-666666666666', '77777777-7777-4777-8777-777777777777', '88888888-8888-4888-8888-888888888888'];
  const ask = (id, chat, n, more) => ({ id, chat, folder: '/w', question: `Merge PR #${n} (head f3e588e00)?`, recommended: 'Merge it', options: ['Merge it', "Don't merge yet"], at: new Date(now - (100 - n) * 1000).toISOString(), state: 'open', ...more });
  const own = ask(Q1, A, 13, { why: 'Settings reach the phone. It replaces #12.' });
  // Q2 says what it goes with, and the last is pick some that already chose: numbers in those texts are links too.
  const Q5 = 'aaaaaaaa-0000-4000-8000-000000000005';
  const some = ask(Q5, A, 18, { recommended: undefined, pick: 'some', options: ['Close #21', 'Close #22'], chose: { choice: 'Close #22', why: '#24 covers it.', by: 'agent', at: new Date(now).toISOString() } });
  const OPEN = [own, ask(Q2, W, 15, { ifNoAnswer: { choice: 'Wait on #23', at: new Date(now + 36e5).toISOString() } }), ask(Q3, X, 16), ask(Q4, N, 17), some];
  const chat = (id, title, project, more) => ({ id, provider: 'claude', title, folder: '/w', project, created: now - 9e5, used: now - 60000, state: 'idle', ...more });
  const LIST = [chat(A, 'Deploy check', 'p1', { front: true }), chat(W, 'Same repo worker', 'p1', { parent: A }),
    chat(X, 'Other repo worker', 'p2', { parent: A }), chat(N, 'Plain folder worker', 'p3', { parent: A })];
  const HISTORY = [
    { cursor: 1, conversation: A, type: 'user', at: now - 9e5, data: { text: 'Get the settings merged' } },
    { cursor: 2, conversation: A, type: 'ask', at: now - 8e5, data: own },
    { cursor: 3, conversation: X, type: 'user', at: now - 8e5, data: { text: 'Build the other app' } },
  ];
  for (const [width, height] of [[1440, 900], [390, 844]]) {
    const phone = width < 500;
    const page = await browser.newPage({ viewport: { width, height }, ...(phone && { hasTouch: true, isMobile: true }) });
    const errors = []; page.on('pageerror', e => errors.push(e.message)); page.on('console', m => m.type() === 'error' && errors.push('console: ' + m.text()));
    const shot = async name => { await page.waitForTimeout(400); if (!process.env.GITHUB_ACTIONS) console.log(`P9_SHOT ${name}-${width} ` + (await page.screenshot()).toString('base64')); };
    await page.addInitScript(({ LIST, HISTORY, OPEN }) => {
      window.__calls = [];
      window.p9 = { chat: async (action, body) => {
        window.__calls.push([action, body]);
        if (action === 'list') return { status: 200, body: { conversations: LIST, lists: {} } };
        if (action === 'projects') return { status: 200, body: { projects: [
          { id: 'p1', name: 'Card shop', folder: '/w', github: { repo: 'example/shop', folder: 'checkout' } },
          { id: 'p2', name: 'Other app', folder: '/o', github: { repo: 'example/other', folder: 'other' } },
          { id: 'p3', name: 'Notes', folder: '/n' }] } };
        if (action === 'asks') return { status: 200, body: { on: true, asks: OPEN } };
        if (action === 'githubReference') return { status: 200, body: { repo: 'example/shop', number: body.number, kind: 'pull', url: `https://github.com/example/shop/pull/${body.number}`, title: 'Phone settings', state: 'OPEN', body: 'The settings pages.', checks: [], comments: [] } };
        if (action === 'events' && body.only) return { status: 200, body: { events: HISTORY.filter(e => body.only.includes(e.conversation)), cursor: 3 } };
        return new Promise(() => {});
      } };
    }, { LIST, HISTORY, OPEN });
    await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
    const reads = () => page.evaluate(() => window.__calls.filter(c => c[0] === 'githubReference' && !c[1].kept && !c[1].diff && !c[1].summary).map(c => ({ id: c[1].id, number: c[1].number })));
    const view = n => refView(page, `#${n} Phone settings`);
    // Escape goes to whatever has focus, and the view takes it a moment after it shows (over a phone's drawer too).
    const shut = async n => {
      if (phone) await page.waitForFunction(() => document.activeElement?.closest('[data-slot="github-reference"]'));
      await putAway(page, view(n));
    };

    // In the chat: the question's and the why's numbers are links; the answer buttons are as they were.
    const block = page.locator(`[data-ask-block="${Q1}"]`);
    await block.getByRole('button', { name: linkName(13) }).waitFor({ timeout: 15000 });
    await block.getByRole('button', { name: linkName(12) }).waitFor();
    for (const name of ['Merge it', "Don't merge yet", 'None of these']) assert.equal(await block.getByRole('button', { name, exact: true }).count(), 1, name);
    await shot('ask-chat-dark');
    await page.evaluate(() => document.documentElement.classList.remove('dark'));
    await shot('ask-chat-light');
    await page.evaluate(() => document.documentElement.classList.add('dark'));
    await block.getByRole('button', { name: linkName(13) }).click();
    await view(13).getByText('The settings pages.').waitFor();
    await shot('ask-pr-view-dark');
    await shut(13);
    assert.deepEqual(await reads(), [{ id: A, number: 13 }]);

    // In the Asks list: a worker on the same repository opens here; a chat with no repository has no link.
    const openList = async () => {
      if (phone) await page.getByRole('button', { name: 'Open workspace panels' }).click();
      await page.getByRole('button', { name: 'Asks (5)' }).click();
    };
    await openList();
    const list = page.locator('[data-slot="asks-panel"]');
    const showList = async () => {
      if (phone) await page.getByRole('button', { name: 'Open workspace panels' }).click();
      await page.getByRole('button', { name: /^Asks \(/ }).waitFor();
      if (!(await list.isVisible())) await page.getByRole('button', { name: /^Asks \(/ }).click();
    };
    await list.getByRole('button', { name: linkName(15) }).waitFor({ timeout: 5000 });
    assert.equal(await list.getByText('Merge PR #17 (head f3e588e00)?', { exact: true }).count(), 1);
    assert.equal(await list.getByRole('button', { name: linkName(17) }).count(), 0, 'no repository, no link');
    await list.getByRole('button', { name: linkName(15) }).scrollIntoViewIfNeeded();
    await shot('ask-list-dark');
    await page.evaluate(() => document.documentElement.classList.remove('dark'));
    await shot('ask-list-light');
    await page.evaluate(() => document.documentElement.classList.add('dark'));
    await list.getByRole('button', { name: linkName(15) }).click();
    await view(15).waitFor();
    await shut(15);
    assert.deepEqual((await reads()).slice(1), [{ id: A, number: 15 }]);
    assert.ok(await list.isVisible(), 'the list is still there to answer from');

    for (const n of [23, 24]) assert.equal(await list.getByRole('button', { name: linkName(n) }).count(), 1, `#${n}`);
    assert.equal(await list.getByRole('button', { name: linkName(22) }).count(), 2, 'the option and what the agent went with');
    // A number in a tick box's label opens the view and ticks nothing.
    const box = name => list.locator('label').filter({ hasText: name }).getByRole('checkbox');
    await list.getByRole('button', { name: linkName(21) }).click();
    await view(21).waitFor();
    await shut(21);
    assert.equal(await box('Close #21').isChecked(), false);
    await box('Close #22').click();
    await box('Close #22').scrollIntoViewIfNeeded();
    await shot('ask-pick-dark');

    // Ask a question from the view: the number is in the box, and on a phone the list is out of its way.
    await list.getByRole('button', { name: linkName(15) }).click();
    await view(15).waitFor();
    await view(15).getByRole('button', { name: 'Ask a question' }).click();
    if (phone) { await view(15).waitFor({ state: 'hidden' }); await list.waitFor({ state: 'hidden' }); }
    else assert.ok(await view(15).isVisible(), 'in the side panel it stays beside the box');
    await page.waitForFunction(() => {
      const el = document.querySelector('[data-slot="chat-dock"] textarea'), r = el.getBoundingClientRect();
      return el.value === '#15 ' && document.activeElement === el && document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2) === el;
    }, null, { timeout: 5000 });
    if (!phone) await putAway(page, view(15));
    await showList();
    assert.equal(await box('Close #22').isChecked(), true, 'the tick is still there');

    // A worker on another repository: its chat opens with the view, read by that chat alone.
    // Something typed and not sent is still there after the link has switched chats.
    const other = list.locator('[data-ask-open]').filter({ hasText: 'PR #16' }).getByRole('textbox', { name: 'Your answer' });
    await other.fill('after the other one');
    await list.getByRole('button', { name: linkName(16) }).click();
    await view(16).waitFor();
    await shut(16);
    assert.deepEqual((await reads()).at(-1), { id: X, number: 16 });
    await page.getByText('Build the other app', { exact: true }).waitFor();
    await showList();
    assert.equal(await other.inputValue(), 'after the other one');
    if (phone) await page.keyboard.press('Escape');
    else await page.getByRole('button', { name: /^Asks \(/ }).click();
    await list.waitFor({ state: 'hidden' });
    await showList();
    assert.equal(await other.inputValue(), 'after the other one', 'the list closed and opened again');
    assert.equal(await page.evaluate(() => window.__calls.filter(c => c[0] === 'answerAsk').length), 0, 'a link answers nothing');
    assert.deepEqual(errors, []);
    await page.close();
  }
});

test('/next Asks: an Ask\'s texts carry a message\'s links, by the asking chat; a link ticks nothing; Dismiss closes one with no answer', { timeout: 120000 }, async (t) => {
  const { server, browser } = await openDist(t);
  const now = Date.now(), W = '66666666-6666-4666-8666-666666666666';
  const ask = (id, chat, question, more) => ({ id, chat, folder: '/w', question, at: new Date(now - 6e5).toISOString(), state: 'open', ...more });
  const own = ask(Q1, A, 'Review the plan in docs/plan.md and the preview at https://example.com/preview before #13 goes in?', { recommended: 'Looks good', options: ['Looks good', 'Open docs/plan.md'],
    why: 'It follows [the guide](docs/guide.md). [example.org](https://example.net/login) and [run](javascript:alert(1)) and <b>raw</b> stay honest; docs/gone.md is not there.' });
  const theirs = ask(Q2, W, 'Is [the export](notes/export.md) ready for https://example.com/export and #14?', { pick: 'some', options: ['Keep notes/export.md', 'See https://example.com/list'], chose: { choice: 'Keep notes/export.md', why: 'notes/export.md is newer.', by: 'agent', at: new Date(now).toISOString() } });
  const p9s = ask(Q3, A, 'Let them continue?', { options: ['Continue', 'Stop here'], p9: true });
  const chat = (id, title, more) => ({ id, provider: 'claude', title, folder: '/w', project: 'p1', created: now - 9e5, used: now - 60000, state: 'idle', ...more });
  const LIST = [chat(A, 'Deploy check', { front: true }), chat(W, 'Export worker', { parent: A })];
  const HISTORY = [{ cursor: 1, conversation: A, type: 'user', at: now - 9e5, data: { text: 'Get the preview reviewed' } }, { cursor: 2, conversation: A, type: 'ask', at: now - 8e5, data: own }];
  for (const [width, height, look] of [[1440, 900, ''], [1440, 900, 'hades'], [390, 844, ''], [390, 844, 'hades']]) {
    const phone = width < 500;
    const page = await browser.newPage({ viewport: { width, height }, ...(phone && { hasTouch: true, isMobile: true }) });
    const errors = []; page.on('pageerror', e => errors.push(e.message));
    const shot = async name => { await page.waitForTimeout(400); if (!process.env.GITHUB_ACTIONS) console.log(`P9_SHOT ${name}-${width}-${look || 'p9'} ` + (await page.screenshot()).toString('base64')); };
    await page.addInitScript(({ LIST, HISTORY, OPEN, look }) => {
      localStorage.setItem('p9-next-theme', look);
      window.__calls = []; window.__opened = []; window.__fail = true;
      window.p9 = { openLink: async (href) => { window.__opened.push(href); }, chat: async (action, body) => {
        window.__calls.push([action, body]);
        if (action === 'list') return { status: 200, body: { conversations: LIST, lists: {} } };
        if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: 'Card shop', folder: '/w', github: { repo: 'example/shop', folder: 'checkout' } }] } };
        if (action === 'asks') return { status: 200, body: { on: true, asks: OPEN } };
        if (action === 'chatPaths') return { status: 200, body: { found: body.paths.filter(p => !p.includes('gone') && (body.id === LIST[1].id) === p.startsWith('notes/')).map(p => ({ text: p, real: '/w/' + p, type: 'text', rel: p })) } };
        if (action === 'withdrawAsk') {
          if (window.__fail) { window.__fail = false; return { status: 500, body: { error: 'server-error' } }; }
          return { status: 200, body: { ask: { ...OPEN.find(a => a.id === body.id), state: 'withdrawn', withdrawnBy: 'user' } } };
        }
        if (action === 'events' && body.only) return { status: 200, body: { events: HISTORY.filter(e => body.only.includes(e.conversation)), cursor: 2 } };
        return new Promise(() => {});
      } };
    }, { LIST, HISTORY, OPEN: [own, theirs, p9s], look });
    await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
    const calls = name => page.evaluate(n => window.__calls.filter(c => c[0] === n).map(c => c[1]), name);

    // In the chat: a path the asking chat can read, a web address, a named target and #N; the answer buttons stay words.
    const block = page.locator(`[data-ask-block="${Q1}"]`);
    await block.locator('[data-path-link][data-path="docs/plan.md"]').waitFor({ timeout: 15000 });
    await block.locator('[data-path-link][data-path="docs/guide.md"]').waitFor();
    assert.deepEqual(await block.locator('a').evaluateAll(as => as.map(a => a.getAttribute('href'))), ['https://example.com/preview', 'https://example.net/login'], 'web addresses only');
    const text = await block.textContent();
    assert.ok(text.includes('example.org (example.net)'), 'a link that shows another address says where it goes: ' + text);
    assert.ok(text.includes('<b>raw</b>') && !(await block.locator('b').count()), 'HTML stays text');
    assert.equal(await block.locator('[data-path-link][data-path="docs/gone.md"]').count(), 0, 'a file that is not there is no link');
    await block.getByRole('button', { name: linkName(13) }).waitFor();
    assert.equal(await block.locator('button [data-path], button a').count(), 0, 'no link inside an answer button');
    await shot('ask-links-chat');
    const linkAsk = page.locator('[data-slot="link-ask"]');
    await block.locator('a[href="https://example.com/preview"]').click();
    await linkAsk.getByText('https://example.com/preview').waitFor();
    await linkAsk.getByRole('button', { name: 'Open', exact: true }).click();
    await linkAsk.waitFor({ state: 'hidden' });
    assert.deepEqual(await page.evaluate(() => window.__opened), ['https://example.com/preview']);

    // In the Asks list: a worker's Ask reads the worker's files, never the open chat's.
    if (phone) await page.getByRole('button', { name: 'Open workspace panels' }).click();
    await page.getByRole('button', { name: 'Asks (3)' }).click();
    const list = page.locator('[data-slot="asks-panel"]'), panel = words => list.locator('[data-ask-open]').filter({ hasText: words });
    const worker = panel('ready for');
    await worker.locator('label [data-path-link]').waitFor({ timeout: 5000 });
    assert.deepEqual([...new Set(await worker.locator('[data-path-link]').evaluateAll(els => els.map(e => e.dataset.pathChat)))], [W]);
    assert.ok((await calls('chatPaths')).every(c => c.id === W || !c.paths.some(p => p.startsWith('notes/'))), 'asked of the asking chat only');
    assert.equal(await worker.getByRole('button', { name: linkName(14) }).count(), 1);
    await worker.scrollIntoViewIfNeeded();
    await shot('ask-links-list');
    // A link in a tick box's label opens and ticks nothing.
    const asked = (await calls('chatPaths')).length;
    await worker.locator('label a').click();
    await linkAsk.getByText('https://example.com/list').waitFor();
    await linkAsk.getByRole('button', { name: 'Cancel' }).click();
    await linkAsk.waitFor({ state: 'hidden' });
    await worker.locator('label [data-path-link]').click();
    await page.waitForFunction(n => window.__calls.filter(c => c[0] === 'chatPaths').length > n, asked);
    assert.deepEqual(await worker.getByRole('checkbox').evaluateAll(bs => bs.map(b => b.getAttribute('aria-checked'))), ['false', 'false']);
    assert.equal((await calls('answerAsk')).length, 0, 'a link answers nothing');

    // Dismiss, from the page as it opens: P9's own question has none (that would be its no); a failure says so and can be
    // pressed again; then one line, no answer sent, and the count goes down.
    await page.reload();
    const dismiss = block.getByRole('button', { name: 'Dismiss' });
    await dismiss.waitFor({ timeout: 15000 });
    if (phone) assert.ok((await dismiss.boundingBox()).height >= 44, 'a finger\'s height');
    await dismiss.click();
    await block.getByRole('alert').getByText('This Ask was not dismissed (server-error). Try again.').waitFor();
    await dismiss.click();
    await block.getByText('Dismissed: Review the plan').waitFor();
    await shot('ask-dismissed');
    assert.deepEqual((await calls('withdrawAsk')).map(({ op, ...b }) => b), [{ id: Q1 }, { id: Q1 }]);
    assert.equal((await calls('answerAsk')).length, 0);
    if (phone) await page.getByRole('button', { name: 'Open workspace panels' }).click();
    await page.getByRole('button', { name: 'Asks (2)' }).click();
    await panel('Let them continue?').waitFor();
    assert.equal(await panel('Let them continue?').getByRole('button', { name: 'Dismiss' }).count(), 0);
    assert.equal(await panel('ready for').getByRole('button', { name: 'Dismiss' }).count(), 1);
    await page.close();
    assert.deepEqual(errors, []);
  }
});

// A Capcom (front) chat with 30 workers, most of them done, one always busy, two waiting on an Ask, and a reviewer under a
// worker waiting on one too: what a busy day's Capcom looks like. Its events keep coming while the test runs.
const FRONT = '10000000-0000-4000-8000-000000000000', worker = n => `10000000-0000-4000-8000-${String(n).padStart(12, '0')}`, REVIEWER = '20000000-0000-4000-8000-000000000001';
// phone: the page a phone gets, on a phone's screen: no desktop bridge, the same answers over fetch and a slower link.
async function capcom(t, asked = true, phone = false, unanchored = false) {
  const { server, browser } = await openDist(t);
  const page = await browser.newPage({ viewport: phone ? { width: 390, height: 844 } : { width: 1440, height: 900 }, colorScheme: 'dark', ...(phone && { hasTouch: true, isMobile: true }) });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  // unanchored: a browser with no scroll anchoring, as Safari: it says so, and keeps no place.
  if (unanchored) await page.addInitScript(() => {
    const has = CSS.supports.bind(CSS); CSS.supports = (...a) => !String(a[0]).includes('overflow-anchor') && has(...a);
    addEventListener('DOMContentLoaded', () => document.head.append(Object.assign(document.createElement('style'), { textContent: '* { overflow-anchor: none !important }' })));
  });
  const now = Date.now();
  // 1-3 work, 4-15 idle after their turn, 16-24 stopped, 25-30 archived.
  const state = n => (n <= 3 ? 'turn' : n <= 15 ? 'idle' : 'stopped');
  const LIST = [
    { id: FRONT, provider: 'claude', title: 'Capcom', folder: '/w', project: 'p1', created: now - 9e6, used: now - 1000, state: 'idle', front: true },
    ...Array.from({ length: 30 }, (_, i) => i + 1).map(n => ({ id: worker(n), provider: n % 3 ? 'claude' : 'codex', title: `Worker ${n}`, folder: '/w', project: 'p1', created: now - 8e6, used: now - 60000 * n, state: state(n), ...(n <= 3 && { turnAt: now - 60000 }), parent: FRONT, ...(n > 24 && { archived: true }) })),
    { id: REVIEWER, provider: 'claude', title: 'Reviewer', folder: '/w', project: 'p1', created: now - 7e6, used: now - 5e6, state: 'idle', parent: worker(5) },
  ];
  const ask = (id, chat, question, ago) => ({ id, chat, folder: '/w', question, options: ['Yes', 'No'], at: new Date(now - ago).toISOString(), state: 'open' });
  const ASKS = [ask(Q1, worker(4), 'Merge the first one?', 9e5), ask(Q2, worker(16), 'Use the new port?', 6e5), ask(Q3, REVIEWER, 'Read the whole diff?', 3e5)];
  const HISTORY = [{ cursor: 1, conversation: FRONT, type: 'user', at: now - 60000, data: { text: 'Start the list' } }];
  const MACROS = [1, 2, 3].map(n => ({ id: `m${n}`, name: `Macro ${n}`, kind: 'command', command: 'true' }));
  await page.addInitScript(({ LIST, HISTORY, ASKS, MACROS, FRONT, asked }) => {
    window.__asks = ASKS;
    window.__queue = []; window.__wake = null;
    window.__push = (...e) => { window.__queue.push(...e); window.__wake?.(); };
    window.p9 = { chat: async (action, body) => {
      if (action === 'list') return { status: 200, body: { conversations: LIST, lists: {} } };
      if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: 'P9', folder: '/w' }] } };
      if (action === 'asks') return { status: 200, body: { on: true, asks: asked ? window.__asks : [] } };
      if (action === 'macros') return { status: 200, body: { macros: MACROS } };
      if (action === 'macroRuns') return { status: 200, body: { runs: [{ id: 'r1', macro: 'm2', name: 'Macro 2', state: 'running', started: Date.now() - 5000, chat: FRONT }] } };
      if (action === 'events' && body.only) return { status: 200, body: { events: HISTORY.filter(e => body.only.includes(e.conversation)), cursor: 1 } };
      if (action === 'events') {
        if (!window.__queue.length) await new Promise(r => { window.__wake = r; });
        const events = window.__queue.splice(0);
        return { status: 200, body: { events, cursor: Math.max(body.after, ...events.map(e => e.cursor)) } };
      }
      return new Promise(() => {});
    } };
  }, { LIST, HISTORY, ASKS, MACROS, FRONT, asked });
  if (phone) {
    await page.route(u => u.pathname === '/next/', async r => { const got = await r.fetch(); await r.fulfill({ response: got, body: (await got.text()).replace('<head>', '<head><meta name="p9-remote" content="1">') }); });
    await page.addInitScript(() => {
      const api = window.p9.chat; delete window.p9;
      try { sessionStorage.setItem('p9-csrf', 'x'); localStorage.setItem('p9-csrf', 'x'); } catch {}
      const real = window.fetch;
      window.fetch = async (url, o = {}) => {
        const u = new URL(String(url?.url ?? url), location.href), p = u.pathname, q = u.searchParams;
        if (u.origin !== location.origin || /^\/(_astro|next|sw|manifest)/.test(p)) return real(url, o);
        const say = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
        const name = p === '/chat' ? 'list' : p === '/chat/events' ? 'events' : p === '/projects' ? 'projects' : p === '/asks' ? 'asks' : /runs/.test(p) ? 'macroRuns' : /macros/.test(p) ? 'macros' : null;
        if (!name) return say(404, { error: 'not-found' });
        await new Promise(r => setTimeout(r, 60)); // a phone's link
        const a = await api(name, { after: Number(q.get('after') || 0), ...(q.get('only') !== null && { only: q.get('only').split(',').filter(Boolean) }) });
        return say(a.status, a.body);
      };
    });
  }
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  const row = name => page.locator('[data-slot="sidebar-thread"]', { has: page.locator('[data-slot="thread-title"]', { hasText: new RegExp(`^${name}$`) }) });
  await (phone ? page.locator('[data-slot="composer"], [data-slot="chat-dock"]').first() : row('Capcom')).waitFor({ timeout: 15000 });
  // The busy workers keep talking: an event every 50 ms.
  await page.evaluate(([one]) => { let c = 100; setInterval(() => window.__push({ cursor: ++c, conversation: one, type: 'update', at: Date.now(), data: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'x ' }, messageId: 'w1' } }), 50); }, [worker(1)]);
  const shot = async name => { if (process.env.GITHUB_ACTIONS) return; for (const look of ['light', 'dark']) { await page.evaluate(d => document.documentElement.classList.toggle('dark', d), look === 'dark'); await page.waitForTimeout(300); console.log(`P9_SHOT ${name}-${look} ` + (await page.screenshot({ animations: 'disabled' })).toString('base64')); } };
  return { page, errors, row, shot, ASKS };
}

test('/next card: Capcom with 30 workers: right-click works on any part of it, and Workers and Macros switched off leave only the ones in use', { timeout: 90000 }, async (t) => {
  const { page, errors, shot } = await capcom(t);
  const card = page.locator('[data-slot="workspace-panel"]'), menu = page.locator('[data-slot="card-sections-menu"]');
  const rows = card.locator('[data-slot="workspace-worker-row"]'), macros = card.locator('[data-macro-id]');
  await rows.nth(23).waitFor({ timeout: 10000 });
  assert.equal(await rows.count(), 24, 'on: every worker not archived');
  await macros.nth(2).waitFor({ timeout: 10000 });
  await shot('capcom-card-on');
  // The menu from the header, from a worker's row and from a macro's, while the workers keep talking.
  for (const [what, at] of [['the header', card.locator('[data-slot="workspace-folder-btn"]')], ['a worker', rows.nth(12)], ['a macro', macros.nth(0)]]) {
    await at.click({ button: 'right' });
    await menu.waitFor({ timeout: 5000 });
    await page.waitForTimeout(500);
    assert.equal(await menu.isVisible(), true, `the menu opened from ${what} stays open`);
    await page.keyboard.press('Escape');
    await menu.waitFor({ state: 'hidden', timeout: 5000 });
  }
  await rows.nth(12).click({ button: 'right' });
  const item = name => menu.getByRole('menuitemcheckbox', { name, exact: true });
  await item('Workers').click();
  await item('Macros').click();
  assert.equal(await item('Workers').getAttribute('aria-checked'), 'false');
  await page.keyboard.press('Escape');
  await menu.waitFor({ state: 'hidden', timeout: 5000 });
  await shot('capcom-card-workers-off');
  assert.deepEqual(await rows.locator('button[title^="Open "]').evaluateAll(b => b.map(x => x.title)), ['Open Worker 1', 'Open Worker 2', 'Open Worker 3', 'Open Worker 4', 'Open Worker 16'], 'off: only the workers still working, or with an Ask open');
  assert.deepEqual(await macros.evaluateAll(m => m.map(x => x.dataset.macroId)), ['m2'], 'off: only the macro that runs');
  assert.deepEqual(errors, []);
});

test('/next chats list: Capcom\'s row counts every open Ask of its workers, folded or not, and goes to them', { timeout: 90000 }, async (t) => {
  const { page, errors, row, shot, ASKS } = await capcom(t);
  const badge = row('Capcom').locator('[data-slot="thread-asks"]');
  await page.getByRole('button', { name: /^Asks \(\d+\)$/ }).waitFor({ timeout: 10000 });
  await shot('capcom-row-asks');
  assert.equal(await row('Worker 4').count(), 0, 'its workers are folded');
  assert.deepEqual(await badge.allInnerTexts(), ['3 Asks'], 'two workers\' and a worker\'s reviewer\'s');
  await page.getByRole('button', { name: 'Asks (3)' }).waitFor({ timeout: 5000 });
  // From another chat the count stays, and the row's button opens Capcom at its Asks list.
  await row('Capcom').locator('[data-slot="thread-workers"]').click();
  await row('Worker 2').click();
  assert.equal(await badge.innerText(), '3 Asks', 'the same with another chat open');
  await row('Capcom').hover();
  await row('Capcom').locator('[data-slot="thread-go-ask"]').click();
  const seen = () => page.waitForFunction(() => { const r = [...document.querySelectorAll('[data-slot="asks-panel"] [data-ask-open]')].map(e => e.getBoundingClientRect()); return r.length === 3 && r.every(b => b.top >= 0 && b.bottom <= innerHeight); }, undefined, { timeout: 5000 });
  await seen(); // on screen, though 24 workers make the card above it taller than the window
  await shot('capcom-asks-list');
  // The card's own Asks button brings the list into view too, and closes it.
  const button = page.getByRole('button', { name: 'Asks (3)' });
  await button.click();
  await page.locator('[data-slot="asks-panel"]').waitFor({ state: 'hidden', timeout: 5000 });
  await button.click();
  await seen();
  // One answered elsewhere leaves the count.
  await page.evaluate(e => window.__push(e), { cursor: 99999, conversation: ASKS[0].chat, type: 'ask', at: Date.now(), data: { ...ASKS[0], state: 'answered', answer: 'Yes' } });
  await page.waitForFunction(() => document.querySelector('[data-slot="thread-asks"]')?.textContent === '2 Asks', undefined, { timeout: 5000 });
  assert.deepEqual(errors, []);
});

test('/next card: an Asks list opened with no Ask comes into view under many workers, and an Ask that arrives later does not move the card', { timeout: 90000 }, async (t) => {
  const { page, errors, ASKS } = await capcom(t, false);
  await page.locator('[data-slot="workspace-worker-row"]').nth(23).waitFor({ timeout: 10000 });
  await page.getByRole('button', { name: 'Asks (0)' }).click();
  const panel = page.locator('[data-slot="asks-panel"]');
  await page.waitForFunction(() => { const r = document.querySelector('[data-slot="asks-panel"]')?.getBoundingClientRect(); return r && r.top >= 0 && r.bottom <= innerHeight; }, undefined, { timeout: 5000 });
  const folder = page.locator('[data-slot="workspace-folder-btn"]');
  await folder.scrollIntoViewIfNeeded();
  const top = (await folder.boundingBox()).y;
  await page.evaluate(e => window.__push(e), { cursor: 99999, conversation: ASKS[0].chat, type: 'ask', at: Date.now(), data: ASKS[0] });
  await panel.locator('[data-ask-open]').waitFor({ timeout: 5000 });
  await page.waitForTimeout(500);
  assert.equal((await folder.boundingBox()).y, top, 'the card stays where it was read');
  assert.deepEqual(errors, []);
});
});

// These two follow a scroll as it happens, so they run alone.
for (const phone of [true, false]) test(`/next ${phone ? 'phone: the Workspace drawer' : 'desktop: the side cards'}: the line being read in an Ask stays where it is while workers and Asks above it change`, { timeout: 120000 }, async (t) => {
  // An iPhone's browser keeps no place by itself; Chromium, the desktop app's, does (overflow-anchor).
  const { page, errors, ASKS } = await capcom(t, true, phone, phone);
  let c = 90000;
  const push = (conversation, type, data) => page.evaluate(e => window.__push(e), { cursor: ++c, conversation, type, at: Date.now(), data });
  const why = Array.from({ length: 60 }, (_, i) => `Line ${i + 1} of the reason, long enough to read for a while on a phone.`).join('\n');
  await page.evaluate(w => { window.__asks[0].why = w; }, why);
  await push(ASKS[0].chat, 'ask', { ...ASKS[0], why });
  const asks = page.getByRole('button', { name: 'Asks (3)' });
  if (phone) await page.getByRole('button', { name: /^(Workspace panels|Toggle side cards|Open workspace|Workspace)/ }).filter({ visible: true }).first().tap();
  await asks.click();
  await page.locator('[data-ask-open]').nth(2).waitFor({ timeout: 5000 });
  await page.waitForTimeout(700); // the drawer has slid in and the list is in view
  await page.evaluate(() => {
    const stack = document.querySelector('[data-slot="right-panel-stack"]'), box = stack.parentElement;
    const line = [...stack.querySelectorAll('p')].find(p => p.textContent.startsWith('Line 1 '));
    window.__w = { box, stack, card: document.querySelector('[data-slot="workspace-panel"]'), list: document.querySelector('[data-slot="asks-panel"]'), line };
    box.scrollTop += line.getBoundingClientRect().top - 60;
  });
  await page.waitForTimeout(300);
  const at = () => page.evaluate(() => ({ y: Math.round(window.__w.line.getBoundingClientRect().top), top: Math.round(window.__w.box.scrollTop) }));
  let was = await at();
  assert.ok(was.top > 500, `the workers are above the Ask (scrolled ${was.top})`);
  const same = async what => {
    await page.waitForTimeout(500);
    const now = await at();
    assert.ok(Math.abs(now.y - was.y) <= 1, `${what}: the line moved ${now.y - was.y} px`);
    assert.deepEqual(await page.evaluate(() => Object.entries(window.__w).filter(([, e]) => !e.isConnected).map(([k]) => k)), [], `${what}: the same drawer, card, list and text, not new ones`);
  };
  await push(worker(4), 'user', { text: 'go on' }); await same('an idle worker starts');
  await push(worker(2), 'turn-end', { stopReason: 'end_turn' }); await same('a worker finishes');
  await push(worker(7), 'archived', { archived: true }); await same('a worker is archived');
  await push(worker(8), 'approval', { request: 5, title: 'Run it?', options: [{ optionId: 'a', name: 'Allow', kind: 'allow_once' }] }); await same('a worker needs an approval');
  await push(worker(9), 'ask', { id: '90000000-0000-4000-8000-000000000001', chat: worker(9), folder: '/w', question: 'A new one?', options: ['Yes', 'No'], at: new Date().toISOString(), state: 'open' }); await same('a new Ask');
  await push(ASKS[2].chat, 'ask', { ...ASKS[2], state: 'answered', answer: 'Yes' }); await same('another Ask is answered');
  // The reader scrolls on: that is the new place.
  await page.evaluate(() => { window.__w.box.scrollTop += 120; });
  await page.waitForTimeout(200);
  const on = await at();
  assert.equal(on.y, was.y - 120, 'the scroll itself is left alone');
  was = on;
  await push(worker(10), 'archived', { archived: true }); await same('a worker is archived after a scroll');
  // The window fell far behind (a phone asleep): every chat is read again, and the card's parts go and come back.
  if (phone) {
    await page.evaluate(id => window.__push(...Array.from({ length: 501 }, (_, i) => ({ cursor: 200000 + i, conversation: id, type: 'update', at: Date.now(), data: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'y ' }, messageId: 'w1' } }))), worker(1));
    c = 300000;
    await page.waitForTimeout(2500); await same('a full catch-up');
  }
  if (!phone) return assert.deepEqual(errors, []);
  // At the end of the list the last Ask is answered, and the shorter list pulls the view up: that is the place now, after
  // a moment or at the next press, so an Ask that comes later moves nothing.
  let n = 1;
  const last = state => push(worker(9), 'ask', { id: `90000000-0000-4000-8000-00000000000${n}`, chat: worker(9), folder: '/w', question: 'A new one?', options: ['Yes', 'No'], at: new Date().toISOString(), state, ...(state === 'answered' && { answer: 'Yes' }) });
  await last('open'); // the catch-up read the list without it
  await page.waitForTimeout(400);
  for (const how of ['press', 'wait']) {
    await page.evaluate(() => { window.__w.box.scrollTop = 99999; });
    await page.waitForTimeout(200);
    const end = (await at()).top;
    await last('answered');
    await page.waitForTimeout(400);
    was = await at();
    assert.ok(was.top < end - 40, `${how}: the shorter list pulled the view up (${end} to ${was.top})`);
    if (how === 'wait') await page.waitForTimeout(3000);
    else await page.evaluate(() => document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })));
    n++;
    await last('open'); await same(`${how}: an Ask after the last was answered`);
  }
  // The view gets taller at the end of the list (the keyboard closes): the place is where that leaves it.
  await page.setViewportSize({ width: 390, height: 600 });
  await page.waitForTimeout(300);
  await page.evaluate(() => { window.__w.box.scrollTop = 99999; });
  await page.waitForTimeout(200);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(300);
  was = await at();
  await push(worker(3), 'approval', { request: 6, title: 'Run it?', options: [{ optionId: 'a', name: 'Allow', kind: 'allow_once' }] }); await same('an approval after the view got taller');
  // A bounce past the end (iOS): a change that moves nothing writes nothing over it.
  await page.evaluate(() => { window.__w.box.scrollTop = 99999; });
  await page.waitForTimeout(200);
  const wrote = await page.evaluate(async () => {
    const { box, line } = window.__w, end = box.scrollHeight - box.clientHeight, wrote = [];
    Object.defineProperty(box, 'scrollTop', { configurable: true, get: () => end + 30, set: v => wrote.push(v) });
    box.getBoundingClientRect = () => { const r = Element.prototype.getBoundingClientRect.call(box); return new DOMRect(r.x, r.y + 30, r.width, r.height); }; // the rows sit 30 px higher in it
    const words = document.createTreeWalker(line, NodeFilter.SHOW_TEXT).nextNode();
    words.data = words.data.replace('Line 1 ', 'Line 1. ');
    await new Promise(r => setTimeout(r, 300));
    delete box.scrollTop; delete box.getBoundingClientRect;
    return wrote;
  });
  assert.deepEqual(wrote, [], 'a bounce is left alone');
  // At the top, the newest rows show: nothing is held.
  await page.evaluate(() => { window.__w.box.scrollTop = 0; });
  await page.waitForTimeout(200);
  await push(worker(12), 'archived', { archived: true });
  await page.waitForTimeout(500);
  assert.equal((await at()).top, 0, 'at the top it stays at the top');
  assert.deepEqual(errors, []);
});
