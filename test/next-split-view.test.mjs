// /next's split view: a second whole chat in a right pane beside the open one, one sidebar for both. A row's right-click
// menu opens a chat in the right pane (Split view), and once split in the left or right pane; a row dropped on a pane opens
// there; the sidebar foot's split button turns it on and off; a message sent from the right pane goes to its own chat.
// The page runs on the built /next with the window's bridge answering as the daemon does.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDist } from './next-live-shared.mjs';

const A = '11111111-1111-4111-8111-111111111111', B = '22222222-2222-4222-8222-222222222222', D = '44444444-4444-4444-8444-444444444444';
const shot = async (page, name) => { if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT ' + name + ' ' + (await page.screenshot({ type: 'png' })).toString('base64')); };

let server, browser;
test.before(async () => {
  ({ server, browser } = await openDist({ after() {} })); // one for the whole file, closed below
});
test.after(async () => { await browser?.close(); server?.close(); });

// Three chats: A (newest, opened first), B (the newest other), D (oldest). Each has one reply of its own.
// swap: an empty fourth chat E, and a second agent with its own model, so E can change agent (replaced by a new chat).
const E = '55555555-5555-4555-8555-555555555555', N = '66666666-6666-4666-8666-666666666666';
// running: A is mid-turn (a tool call running); width: the window's; paths: B's reply names a file, which opens.
async function open(t, swap = false, { running = false, width = 1600, paths = false } = {}) {
  const page = await browser.newPage({ viewport: { width, height: 900 } });
  t.after(() => page.close());
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  const now = Date.now();
  const ev = (cursor, conversation, type, data) => ({ cursor, conversation, type, at: now - (10 - cursor) * 60000, data });
  const reply = (cursor, id, text) => ev(cursor, id, 'update', { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text }, messageId: 'm' + cursor });
  const HISTORY = [ev(1, A, 'user', { text: 'Check the deploy' }), reply(2, A, 'Alpha reply.'), ev(3, B, 'user', { text: 'Write the notes' }), reply(4, B, 'Bravo reply.' + (paths ? '\n\nSee `small.py`.' : '')),
    ev(5, D, 'user', { text: 'Read the docs' }), reply(6, D, 'Delta reply.')];
  if (running) HISTORY.push(ev(7, A, 'update', { sessionUpdate: 'tool_call', toolCallId: 't', title: 'Run the build', kind: 'execute', status: 'in_progress' }));
  const LIST = [
    { id: A, provider: 'claude', title: 'Deploy check', folder: '/w', project: 'p1', created: now - 9e5, used: now - 60000, state: running ? 'turn' : 'idle' },
    { id: B, provider: 'codex', title: 'Release notes', folder: '/w', project: 'p1', created: now - 9e6, used: now - 120000, state: 'idle' },
    { id: D, provider: 'claude', title: 'Docs pass', folder: '/w', project: 'p1', created: now - 9e7, used: now - 9e6, state: 'idle' },
  ];
  if (swap) LIST.push({ id: E, provider: 'claude', title: 'Empty one', folder: '/w', project: 'p1', created: now - 9e8, used: now - 9e7, state: 'idle' });
  const lists = swap ? { claude: { state: 'ok', at: 9.6e12, model: { current: 'm', options: [{ value: 'm', name: 'M' }] }, pickers: [] },
    codex: { state: 'ok', at: 9.6e12, model: { current: 'x', options: [{ value: 'x', name: 'X' }, { value: 'y', name: 'Model Y' }] }, pickers: [] } } : {};
  await page.addInitScript(({ LIST, HISTORY, lists, swap, N }) => {
    window.__calls = [];
    window.p9 = { chat: async (action, body) => {
      window.__calls.push([action, body]);
      if (action === 'list') return { status: 200, body: { conversations: LIST, lists } };
      if (swap && action === 'agents') return { status: 200, body: { agents: [{ id: 'claude', name: 'Claude', modes: [] }, { id: 'codex', name: 'Codex', modes: [] }] } };
      if (swap && action === 'create') return { status: 201, body: { conversation: N } };
      if (swap && action === 'deleteChat') return { status: 200, body: {} };
      if (swap && action === 'quickNote') return { status: 200, body: { text: '', rev: 0 } };
      if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: 'P9 · Event Horizon', folder: '/w' }] } };
      if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: 6 } };
      if (action === 'events' && body.only) return { status: 200, body: { events: HISTORY.filter(e => body.only.includes(e.conversation)), cursor: 6 } };
      if (action === 'chatPaths') return { status: 200, body: { found: body.paths.map(p => ({ text: p, real: '/w/' + p, type: 'text', rel: p })) } };
      if (action === 'prompt') return window.__prompt ?? { status: 202, body: {} };
      return new Promise(() => {});
    }, mission: async (action) => action === 'read' ? { status: 200, body: { content: 'one\ntwo\n', hash: 'h' } } : new Promise(() => {}) };
  }, { LIST, HISTORY, lists, swap, N });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  await page.getByText('Alpha reply.', { exact: true }).waitFor({ timeout: 15000 });
  const left = page.locator('main[data-slot="chat-main"]').first(), right = page.locator('[data-slot="split-pane"] [data-slot="chat-main"]');
  const row = title => page.locator('[data-slot="sidebar-thread"]', { hasText: title });
  // A row's menu by right-click; returns the menu (closed again with Escape by the caller when nothing is picked).
  const menu = async title => { await row(title).click({ button: 'right' }); const m = page.locator('[data-slot="thread-menu"]'); await m.waitFor(); return m; };
  const shows = async (pane, text) => { await pane.getByText(text, { exact: true }).waitFor({ timeout: 5000 }); };
  // Each pane's reading column and message box inside its own pane (none runs under the other), held past the column's
  // width animation.
  const settled = async () => {
    const inside = () => [...document.querySelectorAll('[data-slot="chat-main"]')].every(m => {
      const r = m.getBoundingClientRect();
      return [...m.querySelectorAll('.next-col')].every(c => { const b = c.getBoundingClientRect(); return b.left >= r.left - 1 && b.right <= r.right + 1 && !c.getAnimations().length; });
    });
    await page.waitForFunction(inside, null, { timeout: 5000 });
    await page.waitForTimeout(300);
    assert.ok(await page.evaluate(inside), 'each pane\'s column fits its pane');
  };
  return { page, errors, left, right, row, menu, shows, settled };
}

test('/next split view: a row\'s right-click Split view opens that chat in a right pane beside the open one', { timeout: 60000 }, async (t) => {
  const { page, errors, left, right, menu, shows, settled } = await open(t);
  const m = await menu('Docs pass');
  const item = m.getByRole('menuitem', { name: 'Split view' });
  await item.waitFor();
  assert.equal(await m.getByRole('menuitem', { name: /^(Left|Right)$/ }).count(), 0, 'no Left or Right before the window is split');
  await shot(page, 'split-menu-before');
  await item.click();
  await m.waitFor({ state: 'hidden' });
  await shows(right, 'Delta reply.');
  await shows(left, 'Alpha reply.');
  assert.equal(await right.getByText('Alpha reply.', { exact: true }).count(), 0, 'the right pane holds only its own chat');
  assert.equal(await left.getByText('Delta reply.', { exact: true }).count(), 0, 'the left pane keeps the open chat');
  assert.equal(await page.locator('[data-slot="split-pane"] textarea[aria-label="Message composer"]').count(), 1, 'the right pane has its own message box');
  assert.equal(await page.locator('[data-slot="sidebar-nav"]').count(), 1, 'one sidebar for both panes');
  await settled();
  // The stage left of the floating Workspace card is shared evenly; the right pane's own header keeps its chat's name.
  // Measured as what each pane can use: its reading column and its message box, which keep clear of the card.
  const [lw, rw] = await page.evaluate(() => [...document.querySelectorAll('[data-slot="chat-main"]')].map(m => [...m.querySelectorAll('.next-col')].map(c => Math.round(c.getBoundingClientRect().width))));
  assert.equal(lw.length, 2); assert.equal(rw.length, 2);
  for (const i of [0, 1]) assert.ok(Math.abs(lw[i] - rw[i]) <= 4, `the two panes' columns are the same width (left ${lw}, right ${rw})`);
  assert.ok(await page.getByText('Workspace', { exact: true }).first().isVisible(), 'the Workspace card is open');
  assert.ok(await page.locator('[data-slot="split-pane"] [data-slot="breadcrumb-column"]').getByText('Docs pass', { exact: true }).isVisible(), 'the right pane names its chat');
  await page.mouse.move(800, 450);
  await shot(page, 'split-two-chats');
  assert.deepEqual(errors, []);
});

test('/next split view: once split, the row menu offers Left and Right, and each replaces the chat in that pane', { timeout: 60000 }, async (t) => {
  const { page, errors, left, right, menu, shows, settled } = await open(t);
  await (await menu('Release notes')).getByRole('menuitem', { name: 'Split view' }).click();
  await shows(right, 'Bravo reply.');
  await settled();
  let m = await menu('Docs pass');
  await m.getByRole('menuitem', { name: 'Right' }).waitFor();
  assert.equal(await m.getByRole('menuitem', { name: 'Split view' }).count(), 0, 'Split view gives way to Left and Right');
  await shot(page, 'split-menu-after');
  await m.getByRole('menuitem', { name: 'Right' }).click();
  await shows(right, 'Delta reply.');
  assert.equal(await right.getByText('Bravo reply.', { exact: true }).count(), 0, 'Right replaced the right pane\'s chat');
  await shows(left, 'Alpha reply.');
  m = await menu('Release notes');
  await m.getByRole('menuitem', { name: 'Left' }).click();
  await shows(left, 'Bravo reply.');
  assert.equal(await left.getByText('Alpha reply.', { exact: true }).count(), 0, 'Left replaced the left pane\'s chat');
  await shows(right, 'Delta reply.');
  // The chat in the other pane, picked for this one: the two swap, so no chat is in both.
  m = await menu('Docs pass');
  await m.getByRole('menuitem', { name: 'Left' }).click();
  await shows(left, 'Delta reply.');
  await shows(right, 'Bravo reply.');
  assert.deepEqual(errors, []);
});

test('/next split view: the sidebar foot\'s split button turns it on with the newest other chat, off, and on again with the same chat', { timeout: 60000 }, async (t) => {
  const { page, errors, left, right, menu, shows } = await open(t);
  const button = page.locator('[data-slot="sidebar-footer-split"]');
  await button.click();
  await shows(right, 'Bravo reply.');
  await shows(left, 'Alpha reply.');
  assert.equal(await button.getAttribute('aria-pressed'), 'true');
  assert.equal(await page.getByText('Two chats side by side is not on this screen yet.').count(), 0, 'no placeholder page');
  await (await menu('Docs pass')).getByRole('menuitem', { name: 'Right' }).click();
  await shows(right, 'Delta reply.');
  await button.click();
  await page.locator('[data-slot="split-pane"]').waitFor({ state: 'detached' });
  assert.equal(await button.getAttribute('aria-pressed'), 'false');
  await shows(left, 'Alpha reply.');
  await button.click();
  await shows(right, 'Delta reply.');
  assert.deepEqual(errors, []);
});

// The old chip clipped in a narrow pane, cutting off its right end. In the narrowest split (an 800 px window, the sidebar
// open), mid-turn with text typed, Steer, Queue, Interrupt and the send mark are each whole inside the left pane and its
// box, and each is what a click at its middle hits.
test('/next split view: at the narrowest split, mid-turn, Steer, Queue, Interrupt and the send mark show whole and on top', { timeout: 60000 }, async (t) => {
  const { page, errors, left, right, shows } = await open(t, false, { running: true, width: 800 });
  await page.locator('[data-slot="sidebar-footer-split"]').click();
  await shows(right, 'Bravo reply.');
  const box = left.getByRole('textbox', { name: 'Message composer' });
  await box.fill('a note for the turn');
  const group = left.getByRole('group', { name: 'Send while the agent works' });
  await group.waitFor({ timeout: 5000 });
  await page.waitForTimeout(300); // the pane's width animation
  const seen = await left.evaluate((pane) => {
    const dock = pane.querySelector('[data-slot="composer"]'), p = pane.getBoundingClientRect(), d = dock.getBoundingClientRect();
    const buttons = [...pane.querySelectorAll('[aria-label="Send while the agent works"] button'), dock.querySelector('button[aria-label="Stop"], button[aria-label="Send"]')];
    return buttons.map((b) => {
      const r = b.getBoundingClientRect(), hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      const inside = (o) => r.left >= o.left - 0.5 && r.right <= o.right + 0.5 && r.top >= o.top - 0.5 && r.bottom <= o.bottom + 0.5;
      return { name: b.getAttribute('aria-label') || b.textContent, whole: b.scrollWidth <= b.clientWidth + 1, inPane: inside(p), inBox: inside(d), onTop: b.contains(hit) };
    });
  });
  await shot(page, 'split-narrow-midturn');
  assert.equal(seen.length, 4, JSON.stringify(seen));
  for (const b of seen) assert.deepEqual([b.whole, b.inPane, b.inBox, b.onTop], [true, true, true, true], JSON.stringify(b));
  assert.deepEqual(errors, []);
});

test('/next split view: a row dragged from the sidebar and dropped on a pane opens there', { timeout: 60000 }, async (t) => {
  const { page, errors, left, right, row, shows } = await open(t);
  await page.locator('[data-slot="sidebar-footer-split"]').click();
  await shows(right, 'Bravo reply.');
  await row('Docs pass').dragTo(right);
  await shows(right, 'Delta reply.');
  await shows(left, 'Alpha reply.');
  await row('Release notes').dragTo(left);
  await shows(left, 'Bravo reply.');
  await shows(right, 'Delta reply.');
  assert.deepEqual(errors, []);
});

test('/next split view: an empty chat, in either pane, that changes agent while a file is read keeps its words, and a key joins them', { timeout: 60000 }, async (t) => {
  for (const side of ['right', 'left']) {
    const { page, errors, row, menu } = await open(t, true);
    if (side === 'left') { await row('Empty one').click(); await page.locator(`[data-thread-chat="${E}"]`).waitFor(); }
    await (await menu(side === 'left' ? 'Release notes' : 'Empty one')).getByRole('menuitem', { name: 'Split view' }).click();
    await page.locator('[data-slot="split-pane"]').waitFor();
    const pane = side === 'right' ? page.locator('[data-slot="split-pane"]') : page.locator('main[data-slot="chat-main"]').first(), box = pane.locator('textarea[aria-label="Message composer"]');
    await box.fill('Before.');
    await page.evaluate(() => { const read = new Promise((r) => { window.__read = r; }), url = FileReader.prototype.readAsDataURL; FileReader.prototype.readAsDataURL = function (f) { void read.then(() => url.call(this, f)); }; });
    await box.evaluate((el) => { const dt = new DataTransfer(); dt.items.add(new File(['one'], 'slow.txt', { type: 'text/plain' })); el.focus(); el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true })); });
    await pane.getByRole('button', { name: 'Model and reasoning menu' }).click();
    await page.getByRole('button', { name: 'Codex', exact: true }).click();
    await page.waitForFunction(() => window.__calls.some(([a]) => a === 'deleteChat'));
    await page.waitForTimeout(500);
    assert.equal(await box.inputValue(), 'Before.', `${side}: the words stay while the file is read`);
    await page.keyboard.press('Escape'); await box.click(); await box.press('End'); await page.keyboard.type('!');
    await page.evaluate(() => window.__read());
    await pane.locator('[data-slot="attach-chip"]').getByText('slow.txt').waitFor();
    await page.locator(`[data-thread-chat="${N}"]`).waitFor();
    assert.equal(await box.inputValue(), 'Before.!', `${side}: and go to the new chat with the key`);
    assert.deepEqual(errors, []);
  }
});

test('/next split view: a message sent from the right pane goes to the right pane\'s chat', { timeout: 60000 }, async (t) => {
  const { page, errors, right, menu, shows } = await open(t);
  await (await menu('Release notes')).getByRole('menuitem', { name: 'Split view' }).click();
  await shows(right, 'Bravo reply.');
  const box = page.locator('[data-slot="split-pane"] textarea[aria-label="Message composer"]');
  await box.fill('Sent from the right');
  await box.press('Enter');
  // A live send is drawn from the daemon's own event; the bridge call is what says where it went.
  await page.waitForFunction(() => window.__calls.some(([a]) => a === 'prompt'));
  const sent = await page.evaluate(() => window.__calls.filter(([a]) => a === 'prompt').map(([, b]) => [b.id, b.text]));
  assert.deepEqual(sent, [[B, 'Sent from the right']]);
  assert.equal(await box.inputValue(), '', 'the right pane\'s box cleared');
  assert.equal(await page.locator('main[data-slot="chat-main"]').first().locator('textarea[aria-label="Message composer"]').inputValue(), '', 'the left box never had it');
  assert.deepEqual(errors, []);
});

test('/next split view: lines asked about in a file opened from the right pane\'s chat go in the right pane\'s box', { timeout: 60000 }, async (t) => {
  const { page, errors, left, right, menu, shows } = await open(t, false, { paths: true });
  await (await menu('Release notes')).getByRole('menuitem', { name: 'Split view' }).click();
  await shows(right, 'Bravo reply.');
  await right.locator('[data-path-link]').click();
  const text = page.locator('[data-slot="file-text"]');
  await text.waitFor();
  await text.press('ControlOrMeta+Home'); await text.press('Shift+End');
  await page.getByRole('button', { name: 'Ask the agent' }).click();
  await text.waitFor({ state: 'detached' });
  const boxOf = pane => pane.locator('textarea[aria-label="Message composer"]');
  assert.equal(await boxOf(right).inputValue(), '`small.py` line 1:\n```python\none\n```\n');
  assert.equal(await boxOf(left).inputValue(), '', 'the left box never had it');
  await page.waitForFunction(() => document.activeElement?.matches('[data-slot="split-pane"] textarea[aria-label="Message composer"]'), null, { timeout: 5000 });
  assert.deepEqual(errors, []);
});

test('/next split view: a send from the right pane the daemon refuses goes back in the right pane\'s box with its reason; the left box stays empty', { timeout: 60000 }, async (t) => {
  const { page, errors, left, right, menu, shows } = await open(t);
  await (await menu('Release notes')).getByRole('menuitem', { name: 'Split view' }).click();
  await shows(right, 'Bravo reply.');
  await page.evaluate(() => { window.__prompt = { status: 409, body: { error: 'handed-off' } }; });
  const box = page.locator('[data-slot="split-pane"] textarea[aria-label="Message composer"]');
  const leftBox = left.locator('textarea[aria-label="Message composer"]');
  await box.fill('Refused on the right');
  await box.press('Enter');
  await page.waitForFunction(() => window.__calls.some(([a]) => a === 'prompt'));
  await right.getByText(/back in the box/).first().waitFor({ timeout: 5000 });
  await page.waitForFunction(() => document.querySelector('[data-slot="split-pane"] textarea[aria-label="Message composer"]')?.value === 'Refused on the right', null, { timeout: 5000 });
  assert.deepEqual(await page.evaluate(() => window.__calls.filter(([a]) => a === 'prompt').map(([, b]) => b.id)), [B]);
  assert.equal(await leftBox.inputValue(), '', 'the left box stays empty');
  assert.equal(await left.getByText(/back in the box/).count(), 0, 'the reason shows only in the right pane');
  // The refused text belongs to its chat: shown on the left later, it is there once, not twice.
  await (await menu('Release notes')).getByRole('menuitem', { name: 'Left' }).click();
  await shows(left, 'Bravo reply.');
  assert.equal(await leftBox.inputValue(), 'Refused on the right');
  assert.deepEqual(errors, []);
});

test('/next split view: words typed in the right pane stay with their chat when another chat takes the pane, as the left pane keeps them', { timeout: 60000 }, async (t) => {
  const { page, errors, left, right, menu, shows } = await open(t);
  await (await menu('Release notes')).getByRole('menuitem', { name: 'Split view' }).click();
  await shows(right, 'Bravo reply.');
  const box = page.locator('[data-slot="split-pane"] textarea[aria-label="Message composer"]');
  await box.fill('Half typed on the right');
  await (await menu('Docs pass')).getByRole('menuitem', { name: 'Right' }).click();
  await shows(right, 'Delta reply.');
  assert.equal(await box.inputValue(), '', 'the next chat starts with its own empty box');
  await (await menu('Release notes')).getByRole('menuitem', { name: 'Right' }).click();
  await shows(right, 'Bravo reply.');
  assert.equal(await box.inputValue(), 'Half typed on the right', 'back in the pane, its words are there');
  assert.equal(await left.locator('textarea[aria-label="Message composer"]').inputValue(), '');
  assert.deepEqual(errors, []);
});

test('/next split view: the right pane\'s empty chat changing agent stays in the right pane, as its replacement, with its words', { timeout: 60000 }, async (t) => {
  const { page, errors, left, menu, shows } = await open(t, true);
  await (await menu('Empty one')).getByRole('menuitem', { name: 'Split view' }).click();
  const pane = page.locator('[data-slot="split-pane"]'), box = pane.locator('textarea[aria-label="Message composer"]');
  await box.waitFor();
  await box.fill('Words for the new agent');
  await pane.getByRole('button', { name: 'Model and reasoning menu' }).click();
  // What the pane shows at every change of the page: it never closes, and never draws one of the other chats.
  await page.evaluate(() => {
    const seen = window.__seen = new Set(), look = () => seen.add(((t) => !t ? 'closed' : ['Deploy check', 'Release notes', 'Docs pass'].find((x) => t.includes(x)) ?? 'its own')(document.querySelector('[data-slot="split-pane"]')?.textContent));
    look(); new MutationObserver(look).observe(document.body, { childList: true, subtree: true, characterData: true });
  });
  // No frame comes while the chat changes: its words are drawn with it all the same, and the box is never seen empty.
  await page.evaluate(() => {
    const real = window.requestAnimationFrame, held = [], words = window.__words = new Set(), look = () => words.add(document.querySelector('[data-slot="split-pane"] textarea[aria-label="Message composer"]')?.value);
    window.requestAnimationFrame = (f) => held.push(f);
    const looking = setInterval(look);
    window.__frames = () => { look(); clearInterval(looking); window.requestAnimationFrame = real; for (const f of held) f(performance.now()); return [...words]; };
  });
  await page.getByRole('button', { name: 'Codex', exact: true }).click();
  await page.waitForFunction(() => window.__calls.some(([a]) => a === 'deleteChat'), null, { polling: 50 });
  await page.waitForTimeout(300);
  assert.deepEqual(await page.evaluate(() => window.__frames()), ['Words for the new agent'], 'the box keeps its words through the change');
  await page.getByRole('option', { name: /Model Y/ }).click(); // the menu stays open through the change
  await page.locator('[data-slot="sidebar-thread"]', { hasText: 'Empty one' }).waitFor({ state: 'detached' });
  await page.waitForTimeout(500);
  await shot(page, 'split-swapped');
  assert.equal(await pane.count(), 1, 'the split stays on');
  assert.equal(await box.inputValue(), 'Words for the new agent', 'the words moved with the chat');
  assert.deepEqual(await page.evaluate(() => [...window.__seen]), ['its own']);
  await shows(left, 'Alpha reply.');
  await pane.getByRole('button', { name: 'Send', exact: true }).click();
  await page.waitForFunction(() => window.__calls.some(([a]) => a === 'prompt'));
  assert.equal(await page.evaluate(() => window.__calls.find(([a]) => a === 'prompt')[1].id), N, 'sent to the new chat');
  assert.deepEqual(errors, []);
});
