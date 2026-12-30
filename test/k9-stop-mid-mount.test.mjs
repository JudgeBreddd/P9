// Bento switched off while the board is still loading: the host's k9:stop reaches the mount while P9 has not answered yet.
// When the answer comes, nothing is drawn and no timer of the board is left. K9's own module runs in Chromium; a fake
// P9 bridge holds the overview read open until the test releases it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { chromium } from '@playwright/test';
import { root } from './helpers.mjs';

const k9 = path.join(root, 'apps/web/src/k9'), gs = path.join(root, 'node_modules/gridstack/dist/gridstack-all.js');
const proto = path.join(root, 'packages/protocol/index.mjs'); // ekiben.mjs reads its limits from here
const keys = path.join(root, 'apps/web/src/next/keys.mjs'); // k9.mjs reads the key names from here
async function serve(t) {
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x').pathname;
    const file = url === '/gs.js' ? gs : url === '/packages/protocol/index.mjs' ? proto : url === '/next/keys.mjs' ? keys : url.startsWith('/k9/') ? path.join(k9, path.normalize(url.slice(4))) : null;
    if (url === '/') { res.setHeader('content-type', 'text/html'); return res.end('<!doctype html><div id="o" style="width:1200px"></div><script src="/gs.js"></script>'); }
    if (!file || !file.startsWith(k9 + path.sep) && file !== gs && file !== proto && file !== keys) { res.statusCode = 404; return res.end(); }
    try { const body = await readFile(file); res.setHeader('content-type', 'text/javascript'); res.end(body); } catch { res.statusCode = 404; res.end(); }
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  return 'http://127.0.0.1:' + server.address().port + '/';
}
const section = { id: 'ops', title: 'Ops', text: 'A note.', logs: [], folders: [], refs: [] };
const overview = { space: [section], scripts: [], apps: [], pages: [], queue: [], invalid: [], spaces: [], spaceName: null, board: null, waiting: '', icmFiles: false, primary: null, mainFile: true, empty: false };

test('Bento switched off mid-load: the late answer draws nothing and leaves no timer', { timeout: 30000 }, async (t) => {
  const url = await serve(t);
  const browser = await chromium.launch(); t.after(() => browser.close());
  const page = await browser.newPage();
  await page.goto(url);
  const out = await page.evaluate(async (overview) => {
    const { mountK9 } = await import('/k9/k9.mjs');
    // Every timer set from here on, until it runs or is cleared.
    const live = new Set(), set = window.setTimeout, clear = window.clearTimeout;
    window.setTimeout = (fn, ms, ...a) => { const id = set(() => { live.delete(id); typeof fn === 'function' && fn(...a); }, ms); live.add(id); return id; };
    window.clearTimeout = (id) => { live.delete(id); clear(id); };
    let release, reads = 0;
    const held = new Promise((r) => { release = r; });
    const bridge = { mission: async (action) => {
      if (action !== 'overview') return { status: 404, body: {} };
      reads++; await held; return { status: 200, body: structuredClone(overview) };
    } };
    const outer = document.getElementById('o');
    const mounting = mountK9(outer, { GridStack: window.GridStack, bridge, storage: { getItem: () => null, setItem: () => {} } });
    // The host turns Bento off: k9:stop on the board's root, then the root leaves the page (k9-board.mjs stop).
    outer.dispatchEvent(new Event('k9:stop'));
    outer.remove();
    release();
    const k9 = await mounting;
    await new Promise((r) => set(r, 2500)); // past the board's first read tick
    return { k9, bar: !!outer.querySelector('.k9-bar'), grids: outer.querySelectorAll('.grid-stack').length, timers: live.size, reads };
  }, overview);
  assert.equal(out.k9, null, 'the mount ends without a board');
  assert.deepEqual([out.bar, out.grids], [false, 0], 'nothing of the board is drawn');
  assert.equal(out.timers, 0, 'no timer of the board is left');
  assert.equal(out.reads, 1, 'P9 is read once, by the load that was cut short');
});

// A redraw (here a space switch) is drawn at once, even with P9's agent read still out, so Bento switched off right after it
// finds a whole board to end (its held layout sent by that board's teardown), never a load cut short that drops it.
test('Bento switched off right after a redraw: the redraw never waits on the agent read', { timeout: 30000 }, async (t) => {
  const url = await serve(t);
  const browser = await chromium.launch(); t.after(() => browser.close());
  const page = await browser.newPage();
  await page.goto(url);
  const out = await page.evaluate(async (overview) => {
    const { mountK9 } = await import('/k9/k9.mjs');
    const other = { ...structuredClone(overview), spaceName: 'Two', space: [{ ...overview.space[0], title: 'Second ops' }] };
    let reads = 0, chats = 0;
    const bridge = {
      mission: async (action) => (action === 'overview' ? { status: 200, body: structuredClone(reads++ ? other : overview) } : { status: 404, body: {} }),
      // The first agent read fails (no agent list yet); every later one stays out.
      chat: (action) => (chats++ < 2 ? Promise.resolve({ status: 500, body: {} }) : new Promise(() => {})),
    };
    const outer = document.getElementById('o');
    await mountK9(outer, { GridStack: window.GridStack, bridge, storage: { getItem: () => null, setItem: () => {} } });
    outer.dispatchEvent(new Event('k9:refresh')); // the host says P9 shows another space
    for (let n = 0; n < 50 && !outer.textContent.includes('Second ops'); n++) await new Promise((r) => setTimeout(r, 100));
    const redrawn = outer.textContent.includes('Second ops');
    outer.dispatchEvent(new Event('k9:stop'));
    outer.remove();
    return { redrawn, chats };
  }, overview);
  assert.equal(out.redrawn, true, 'the other space is drawn while the agent read is still out');
  assert.equal(out.chats, 4, 'the redraw asked for the agent list once more (agents and setup), without waiting');
});

// Bento left with a change not saved yet, then opened again: the save goes out as it closes. reopened() makes the change, leaves
// and opens a new board. P9 here answers the new board's read from before the save, and that answer comes after the save's own.
// save: 'never', the save gets no answer and is not written; 'lost', it is written and gets none; 'late', it is written after
// the new board stopped waiting for it. As P9 does, a save from another board than the file's is refused.
const reopened = (page, change, save = '') => page.evaluate(async ({ overview, change, save }) => {
  const [{ mountK9 }, { boardText }] = await Promise.all([import('/k9/k9.mjs'), import('/k9/layout.mjs')]);
  const items = { 'section:ops': { x: 0, y: 0, w: 6, h: 6 } }, wait = (ms) => new Promise((r) => setTimeout(r, ms));
  let file = { active: 'Main', layouts: ['Main', 'Wide'].map((name) => ({ name, items, hidden: [], sections: [] })) };
  let hold = false, late = false, readTaken, saveAnswered;
  const taken = new Promise((r) => { readTaken = r; }), saved = new Promise((r) => { saveAnswered = r; }), order = [];
  const bridge = { mission: async (action, body) => {
    if (action === 'overview') {
      const answer = { status: 200, body: structuredClone({ ...overview, board: file }) };
      if (hold) { hold = false; order.push('read taken'); readTaken(); if (!save) { await saved; await wait(50); } order.push('read answered'); }
      return answer;
    }
    if (action !== 'board') return { status: 404, body: {} };
    order.push('save sent');
    if (save === 'lost') file = structuredClone(body.board);
    if (save === 'never' || save === 'lost') return new Promise(() => {});
    if (save === 'late' && !late) { late = true; await wait(5500); }
    await taken;
    if (boardText(body.base) !== boardText(file)) { order.push('save refused'); return { status: 409, body: { error: 'board-changed', board: structuredClone(file) } }; }
    file = structuredClone(body.board); order.push('save answered'); setTimeout(saveAnswered);
    return { status: 200, body: { action: 'board' } };
  } };
  const open = () => { const outer = document.createElement('div'); outer.style.width = '1200px'; document.body.append(outer);
    return { outer, up: mountK9(outer, { GridStack: window.GridStack, bridge, storage: { getItem: () => null, setItem: () => {} } }) }; };
  const tile = (outer) => [...outer.querySelectorAll('.grid-stack-item')].find((e) => e.gridstackNode?.id === 'section:ops');
  const one = open(); await one.up;
  if (change === 'pick') one.outer.querySelector('[data-k9="switch"][data-i="1"]').click();
  else { const el = tile(one.outer); el.gridstackNode.grid.update(el, { x: 12 }); }
  hold = true;
  one.outer.dispatchEvent(new Event('k9:stop')); one.outer.remove();
  const from = performance.now(), two = open();
  const up = await Promise.race([two.up.then(() => true), wait(12000).then(() => false)]), took = performance.now() - from;
  const shown = () => ({ layout: two.outer.querySelector('[data-k9="switch"][aria-pressed="true"]')?.textContent, x: tile(two.outer)?.gridstackNode.x });
  const first = shown();
  if (save !== 'never') await wait(1500); // past the time a change waits for its save
  const said = two.outer.querySelector('.k9-board-note');
  let again = null; // how long a third board takes to open
  if (save === 'lost') { two.outer.dispatchEvent(new Event('k9:stop')); two.outer.remove(); const at = performance.now(); await open().up; again = performance.now() - at; }
  return { up, took, again, first, note: said && !said.hidden ? said.textContent : '', order, saves: order.filter((o) => o === 'save sent').length };
}, { overview, change, save });

for (const [change, want] of [['pick', { layout: 'Wide', x: 0 }], ['move', { layout: 'Main', x: 12 }]]) {
  test(`Bento left and opened again at once shows the last change: ${change === 'pick' ? 'a picked layout' : 'a moved tile'}`, { timeout: 30000 }, async (t) => {
    const url = await serve(t);
    const browser = await chromium.launch(); t.after(() => browser.close());
    const page = await browser.newPage();
    await page.goto(url);
    const out = await reopened(page, change);
    assert.deepEqual(out.order, ['save sent', 'read taken', 'save answered', 'read answered'], 'the order this test is about');
    assert.deepEqual(out.first, want, 'the new board draws the change');
    assert.deepEqual([out.note, out.saves], ['', 1], 'nothing is said to be unsaved, and it is saved once');
  });
}

test('Bento opens again though the save of the last change never gets an answer, and shows that change', { timeout: 30000 }, async (t) => {
  const url = await serve(t);
  const browser = await chromium.launch(); t.after(() => browser.close());
  const page = await browser.newPage();
  await page.goto(url);
  const out = await reopened(page, 'pick', 'never');
  assert.equal(out.up, true, 'the board opens');
  assert.ok(out.took < 9000, `within a few seconds, not ${Math.round(out.took)} ms`);
  assert.deepEqual(out.first, { layout: 'Wide', x: 0 }, 'with the change');
});

test('Bento says nothing is unsaved when a slow save lands after the change was sent again', { timeout: 30000 }, async (t) => {
  const url = await serve(t);
  const browser = await chromium.launch(); t.after(() => browser.close());
  const page = await browser.newPage();
  await page.goto(url);
  const out = await reopened(page, 'pick', 'late');
  assert.deepEqual(out.order.slice(-3), ['save answered', 'save sent', 'save refused'], 'the order this test is about');
  assert.deepEqual([out.first, out.note], [{ layout: 'Wide', x: 0 }, ''], 'the file holds the board on screen');
});

test('Bento waits once for a save whose answer was lost, not at every opening', { timeout: 30000 }, async (t) => {
  const url = await serve(t);
  const browser = await chromium.launch(); t.after(() => browser.close());
  const page = await browser.newPage();
  await page.goto(url);
  const out = await reopened(page, 'pick', 'lost');
  assert.deepEqual([out.up, out.first, out.saves], [true, { layout: 'Wide', x: 0 }, 1], 'the board opens with the change the file already has');
  assert.ok(out.again < 2500, `the next opening does not wait again: ${Math.round(out.again)} ms`);
});
