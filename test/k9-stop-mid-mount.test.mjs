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
