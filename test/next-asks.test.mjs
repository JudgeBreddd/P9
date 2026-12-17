// /next's Asks (asks.mjs's questions an agent puts without stopping): the block under the message that asked, Asks (N) in
// the card, the chat list's count, an answer sent from the block, live changes from the daemon's 'ask' event, and the
// block on a narrow screen. The page runs on the built /next with the window's bridge answering as the daemon does.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';

const root = fileURLToPath(new URL('../', import.meta.url));
const distDir = path.join(root, 'apps/web/dist');
const MIME = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.woff': 'font/woff' };
const A = '11111111-1111-4111-8111-111111111111', B = '22222222-2222-4222-8222-222222222222';
const Q1 = 'aaaaaaaa-0000-4000-8000-000000000001', Q2 = 'aaaaaaaa-0000-4000-8000-000000000002', Q3 = 'aaaaaaaa-0000-4000-8000-000000000003', Q4 = 'aaaaaaaa-0000-4000-8000-000000000004';

test('/next Asks: the block under its message, Asks N and the chat badge, an answer sent and shrunk, live from the push, and a narrow screen', { timeout: 90000 }, async (t) => {
  const server = http.createServer(async (req, res) => {
    let f = path.join(distDir, new URL(req.url, 'http://x').pathname);
    try { if ((await stat(f)).isDirectory()) f = path.join(f, 'index.html'); res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); res.end(await readFile(f)); } catch { res.writeHead(404); res.end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message)); page.on('console', m => m.type() === 'error' && errors.push('console: ' + m.text()));

  const now = Date.now(), iso = ms => new Date(now - ms).toISOString();
  const long = 'Keep the old export endpoint for one more release and log every caller so the owners can move first';
  // Q1: asked in A's loaded transcript, open. Q2: A's, older, not in the loaded page (only the list has it). Q3: asked and
  // withdrawn in A's transcript (two events, one block).
  const q1 = { id: Q1, chat: A, folder: '/w', question: 'Ship the migration tonight or wait for the backup?', recommended: 'Wait for the backup', options: ['Ship tonight', 'Wait for the backup', long], why: 'The backup finishes at 02:00.', at: iso(5 * 60000), state: 'open' };
  const q2 = { id: Q2, chat: A, folder: '/w', question: 'Which region first?', options: ['EU', 'US'], at: iso(3 * 3600000), state: 'open' };
  const q3 = { id: Q3, chat: A, folder: '/w', question: 'Rename the table too?', at: iso(20 * 60000), state: 'open' };
  const ev = (cursor, conversation, type, data = {}) => ({ cursor, conversation, type, at: now - (10 - cursor) * 60000, data });
  const HISTORY = [
    ev(1, A, 'user', { text: 'Plan the migration' }),
    ev(2, A, 'update', { sessionUpdate: 'tool_call', toolCallId: 't3', title: 'ask_user', kind: 'other', status: 'completed' }),
    ev(3, A, 'ask', q3),
    ev(4, A, 'ask', { ...q3, state: 'withdrawn', withdrawnBy: 'agent' }),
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
  assert.deepEqual(buttons.filter(b => b !== 'Send'), ['Wait for the backup', 'Ship tonight', long, 'None of these'], 'the recommended first, each option once, None of these always');
  assert.deepEqual(await block.getByRole('button').evaluateAll(bs => bs.map(b => b.classList.contains('bg-primary'))), [true, false, false, false, false], 'the recommended one is the main button, alone');
  assert.equal(await block.getByRole('textbox', { name: 'Your answer' }).count(), 1, 'a box for an answer in the user\'s own words');
  // The withdrawn one: one line, once, though its open event came first.
  const gone = page.locator(`[data-ask-block="${Q3}"]`);
  assert.equal(await gone.count(), 1);
  assert.equal((await gone.textContent()).trim(), 'Withdrawn: Rename the table too?');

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
  const server = http.createServer(async (req, res) => {
    let f = path.join(distDir, new URL(req.url, 'http://x').pathname);
    try { if ((await stat(f)).isDirectory()) f = path.join(f, 'index.html'); res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); res.end(await readFile(f)); } catch { res.writeHead(404); res.end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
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
