// #667 round 1, on the page: Bento's layout is a browser draft until the space file takes it, said on screen with the way to
// save it. A fake P9 bridge answers; the board's own module runs in Chromium as P9 loads it (GridStack handed in).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { chromium } from '@playwright/test';
import { root } from './helpers.mjs';

const k9 = path.join(root, 'apps/web/src/k9'), gs = path.join(root, 'node_modules/gridstack/dist/gridstack-all.js');
async function serve(t) {
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x').pathname;
    const file = url === '/gs.js' ? gs : url.startsWith('/k9/') ? path.join(k9, path.normalize(url.slice(4))) : null;
    if (url === '/') { res.setHeader('content-type', 'text/html'); return res.end('<!doctype html><div id="o" style="width:1200px"></div><script src="/gs.js"></script>'); }
    if (!file || !file.startsWith(k9 + path.sep) && file !== gs) { res.statusCode = 404; return res.end(); }
    try { const body = await readFile(file); res.setHeader('content-type', 'text/javascript'); res.end(body); } catch { res.statusCode = 404; res.end(); }
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  return 'http://127.0.0.1:' + server.address().port + '/';
}
const section = { id: 'ops', title: 'Ops', text: 'A note.', logs: [], folders: [], refs: [] };
const overview = (board, spaceName = null, more = {}) => ({ ...more, space: [section], scripts: [], apps: [], pages: [], queue: [], invalid: [], spaces: [], spaceName, board, waiting: '', icmFiles: false, primary: null, mainFile: true, empty: false });
// The page keeps a draft's base as sorted JSON (layout.mjs boardText).
const sorted = (v) => (Array.isArray(v) ? v.map(sorted) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sorted(v[k])])) : v);
const layout = (w) => ({ active: 'Main', layouts: [{ name: 'Main', items: { 'section:ops': { x: 0, y: 0, w, h: 6 } }, hidden: [], sections: [] }] });

// Mounts the board with a fake bridge: overviews in turn, board saves answered by answer(body) (a promise holds one open).
async function mount(page, url, { overviews, store = {}, answers }) {
  await page.goto(url);
  await page.evaluate(async ({ overviews, store, answers }) => {
    const { mountK9 } = await import('/k9/k9.mjs');
    const mem = { ...store }, sent = [];
    window.sent = sent; window.mem = mem; window.release = null;
    const storage = { getItem: (k) => (k in mem ? mem[k] : null), setItem: (k, v) => { mem[k] = String(v); }, removeItem: (k) => { delete mem[k]; } };
    let read = 0;
    const bridge = { mission: async (action, body) => {
      if (action === 'overview') return { status: 200, body: structuredClone(overviews[Math.min(read++, overviews.length - 1)]) };
      if (action !== 'board') return { status: 404, body: {} };
      sent.push(structuredClone(body));
      const a = answers[Math.min(sent.length - 1, answers.length - 1)];
      if (a === 'hold') await new Promise((resolve) => { window.release = resolve; });
      return a === 'hold' ? { status: 200, body: { action: 'board' } } : a;
    } };
    await mountK9(document.getElementById('o'), { GridStack: window.GridStack, bridge, storage });
  }, { overviews, store, answers });
}
const note = (page) => page.locator('.k9-board-note');
// A drag, as GridStack reports it: the ops tile resized to w.
const resize = (page, w) => page.evaluate((w) => { const el = [...document.querySelectorAll('.grid-stack-item')].find((e) => e.gridstackNode?.id === 'section:ops'); el.gridstackNode.grid.update(el, { w }); }, w);
const until = async (page, fn, arg) => { for (let n = 0; n < 60 && !(await page.evaluate(fn, arg)); n++) await page.waitForTimeout(100); return page.evaluate(fn, arg); };
const ops = (b) => b.layouts[0].items['section:ops'].w;

test('#667 Bento draft: an old browser layout is saved once File protection is confirmed; a file changed meanwhile asks which one stays; another space keeps its own board', { timeout: 60000 }, async (t) => {
  const url = await serve(t);
  const browser = await chromium.launch(); t.after(() => browser.close());

  // Finding 4 then 3: a layout kept in the browser before boards lived in the file is sent (base: no board); File protection
  // refuses it, so the page says so on screen and the button sends the user's confirm.
  let page = await browser.newPage();
  await mount(page, url, { overviews: [overview(null)], store: { 'k9.layouts.v3.main': JSON.stringify(layout(18)) },
    answers: [{ status: 403, body: { error: 'registry-read-only' } }, { status: 200, body: { action: 'board' } }] });
  await note(page).getByRole('button', { name: 'Save to space file' }).waitFor();
  assert.match(await note(page).innerText(), /Browser draft\.\s+File protection is on/);
  let sent = await page.evaluate(() => window.sent);
  assert.deepEqual([sent.length, sent[0].base, sent[0].board.layouts[0].items['section:ops'].w, sent[0].confirm], [1, null, 18, undefined]);
  await note(page).getByRole('button', { name: 'Save to space file' }).click();
  await page.waitForFunction(() => document.querySelector('.k9-board-note').hidden);
  sent = await page.evaluate(() => window.sent);
  assert.deepEqual([sent.length, sent[1].confirm, sent[1].base], [2, true, null]);
  assert.equal(await page.evaluate(() => window.mem['k9.board.base.v1.main'] ?? null), null, 'saved: no draft left');
  await page.close();

  // Finding 1 and 4: a draft the file moved past (an agent placed a tile first) is drawn and named, never dropped or sent over it.
  page = await browser.newPage();
  await mount(page, url, { overviews: [overview(layout(24))], store: { 'k9.layouts.v3.main': JSON.stringify(layout(18)), 'k9.board.base.v1.main': 'null' },
    answers: [{ status: 200, body: { action: 'board' } }] });
  await note(page).getByRole('button', { name: 'Keep this layout' }).waitFor();
  assert.match(await note(page).innerText(), /changed since this one was drawn/);
  await page.waitForTimeout(1500);
  assert.equal((await page.evaluate(() => window.sent)).length, 0, 'nothing is sent over the file until the user picks');
  await note(page).getByRole('button', { name: 'Keep this layout' }).click();
  await page.waitForFunction(() => document.querySelector('.k9-board-note').hidden);
  sent = await page.evaluate(() => window.sent);
  assert.deepEqual([sent.length, sent[0].base.layouts[0].items['section:ops'].w, sent[0].board.layouts[0].items['section:ops'].w], [1, 24, 18], 'sent over the board it saw');
  await page.close();

  // Finding 2: a read while this page's save is open, answered for another space, draws that space's own board.
  page = await browser.newPage();
  await mount(page, url, { overviews: [overview(layout(12)), overview(layout(24), 'other')], store: { 'k9.layouts.v3.main': JSON.stringify(layout(6)), 'k9.board.base.v1.main': JSON.stringify(sorted(layout(12))) },
    answers: ['hold'] });
  await page.waitForFunction(() => window.release); // the draft's save is on its way
  await page.evaluate(() => document.getElementById('o').dispatchEvent(new Event('k9:refresh')));
  const width = () => page.evaluate(() => [...document.querySelectorAll('.grid-stack-item')].find((e) => e.gridstackNode?.id === 'section:ops')?.gridstackNode.w ?? null);
  for (let n = 0; n < 50 && await width() !== 24; n++) await page.waitForTimeout(100);
  assert.deepEqual([await width(), await page.evaluate(() => window.mem['k9.board.base.v1.other'] ?? null)], [24, null], 'the other space\'s own board, no draft for it');
  await page.evaluate(() => window.release());
  await page.close();
});

test('#667 round 2: one save at a time, Use the file\'s layout sends nothing, the import asks when the file has a board, a draft stays with its file', { timeout: 60000 }, async (t) => {
  const url = await serve(t);
  const browser = await chromium.launch(); t.after(() => browser.close());
  const done = { 'k9.board.imported.v1.main': '1' };

  // Finding 4: an agent wrote a board before the first Bento open after the upgrade: the browser's layout is offered, not hidden.
  let page = await browser.newPage();
  await mount(page, url, { overviews: [overview(layout(24))], store: { 'k9.layouts.v3.main': JSON.stringify(layout(18)) }, answers: [{ status: 200, body: {} }] });
  await note(page).getByRole('button', { name: 'Keep this layout' }).waitFor({ timeout: 5000 });
  assert.equal((await page.evaluate(() => window.sent)).length, 0);
  await page.close();

  // Finding 11: a change made while the choice is up, then Use the file's layout before the change's save: nothing is sent.
  page = await browser.newPage();
  await mount(page, url, { overviews: [overview(layout(24))], store: { ...done, 'k9.layouts.v3.main': JSON.stringify(layout(18)), 'k9.board.base.v1.main': 'null' },
    answers: [{ status: 200, body: {} }] });
  await note(page).getByRole('button', { name: 'Use the file’s layout' }).waitFor({ timeout: 5000 });
  await resize(page, 20);
  await note(page).getByRole('button', { name: 'Use the file’s layout' }).click();
  await page.waitForTimeout(1600);
  assert.deepEqual([(await page.evaluate(() => window.sent)).length, await page.evaluate(() => window.mem['k9.board.base.v1.main'] ?? null)], [0, null], 'the discarded draft never reaches the file');
  await page.close();

  // Finding 13: a change made while the last save is on its way goes after it, from the board that save left.
  page = await browser.newPage();
  await mount(page, url, { overviews: [overview(layout(12))], store: { ...done, 'k9.layouts.v3.main': JSON.stringify(layout(18)), 'k9.board.base.v1.main': JSON.stringify(sorted(layout(12))) },
    answers: ['hold', { status: 200, body: {} }] });
  await page.waitForFunction(() => window.release, null, { timeout: 5000 });
  await resize(page, 20);
  await page.waitForTimeout(1600);
  assert.equal((await page.evaluate(() => window.sent)).length, 1, 'no second save while the first is open');
  await page.evaluate(() => window.release());
  assert.equal(await until(page, () => window.sent.length), 2);
  const sent = await page.evaluate(() => window.sent);
  assert.deepEqual([ops(sent[0].base), ops(sent[0].board), ops(sent[1].base), ops(sent[1].board)], [12, 18, 18, 20]);
  await page.close();

  // Finding 12: a draft made for one Main file, with Main now another file holding the same board: asked, never sent there.
  page = await browser.newPage();
  await mount(page, url, { overviews: [overview(layout(12), null, { spaceId: 'file-b' })],
    store: { ...done, 'k9.layouts.v3.main': JSON.stringify(layout(18)), 'k9.board.base.v1.main': JSON.stringify(sorted(layout(12))), 'k9.board.file.v1.main': 'file-a' },
    answers: [{ status: 200, body: {} }] });
  await note(page).getByRole('button', { name: 'Keep this layout' }).waitFor({ timeout: 5000 });
  await page.waitForTimeout(1500);
  assert.equal((await page.evaluate(() => window.sent)).length, 0);
  await note(page).getByRole('button', { name: 'Keep this layout' }).click();
  assert.equal(await until(page, () => window.sent.length), 1);
  assert.equal((await page.evaluate(() => window.sent))[0].file, 'file-b', 'kept on purpose: saved to the file shown now');
  await page.close();
});

test('#667 round 1 again: Use the file\'s layout on a file with no board draws defaults; no second choice while a save is on its way', { timeout: 60000 }, async (t) => {
  const url = await serve(t);
  const browser = await chromium.launch(); t.after(() => browser.close());
  const done = { 'k9.board.imported.v1.main': '1' };
  const width = (page) => page.evaluate(() => [...document.querySelectorAll('.grid-stack-item')].find((e) => e.gridstackNode?.id === 'section:ops')?.gridstackNode.w ?? null);

  // Finding 2: a draft from Main file A, Main now file B with no board: Use the file's layout leaves the old layout behind.
  let page = await browser.newPage();
  await mount(page, url, { overviews: [overview(null, null, { spaceId: 'file-b' })],
    store: { ...done, 'k9.layouts.v3.main': JSON.stringify(layout(18)), 'k9.board.base.v1.main': JSON.stringify(sorted(layout(12))), 'k9.board.file.v1.main': 'file-a' },
    answers: [{ status: 200, body: {} }] });
  await note(page).getByRole('button', { name: 'Use the file’s layout' }).click({ timeout: 5000 });
  await page.waitForFunction(() => document.querySelector('.k9-board-note')?.hidden, null, { timeout: 5000 });
  await page.waitForTimeout(1500);
  assert.notEqual(await width(page), 18, 'the discarded layout is not drawn');
  assert.equal((await page.evaluate(() => window.sent)).length, 0);
  await page.close();

  // Finding 3: Keep this layout sent; Use the file's layout clicked before the answer does nothing, and the answer is shown.
  page = await browser.newPage();
  await mount(page, url, { overviews: [overview(layout(24))], store: { ...done, 'k9.layouts.v3.main': JSON.stringify(layout(18)), 'k9.board.base.v1.main': 'null' },
    answers: ['hold'] });
  await note(page).getByRole('button', { name: 'Keep this layout' }).click({ timeout: 5000 });
  await page.waitForFunction(() => window.release, null, { timeout: 5000 });
  await page.evaluate(() => { const b = [...document.querySelectorAll('[data-k9-draft]')].find((e) => e.dataset.k9Draft === 'file'); b.disabled = false; b.click(); });
  assert.notEqual(await page.evaluate(() => window.mem['k9.board.base.v1.main'] ?? null), null, 'the choice waits for the save');
  await page.evaluate(() => window.release());
  await page.waitForFunction(() => document.querySelector('.k9-board-note')?.hidden, null, { timeout: 5000 });
  assert.equal(await width(page), 18, 'the kept layout stays');
  await page.close();
});
