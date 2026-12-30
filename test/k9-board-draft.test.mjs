// #667, on the page: a change goes to the space file a second after it; one the file refused is said on screen with the way to
// save it, and no draft is kept between loads (the owner's split, 2026-12-02). A fake P9 bridge answers; the board's own module runs in Chromium as P9 loads it (GridStack handed in).
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdir, mkdtemp, readFile, readdir, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { chromium, _electron } from '@playwright/test';
import { closeApp, daemon, root, versionSeen, http, authenticated } from './helpers.mjs';
import { shareDraft } from '../apps/web/src/k9/ekiben.mjs';
import { dropTile } from '../apps/web/src/k9/views.mjs';
import { chatTitle } from '../apps/web/src/k9/omakase.mjs';
import { tileMenu } from '../apps/web/src/k9/menu.mjs';
import { claudePrompt } from '../apps/web/src/k9/waiting-items.mjs';
import { PINS_BYTES } from '../packages/protocol/index.mjs';

const k9 = path.join(root, 'apps/web/src/k9'), gs = path.join(root, 'node_modules/gridstack/dist/gridstack-all.js');
const proto = path.join(root, 'packages/protocol/index.mjs'); // ekiben.mjs reads its limits from here
const keys = path.join(root, 'apps/web/src/next/keys.mjs'); // k9.mjs reads the key names from here
const gsCss = path.join(root, 'node_modules/gridstack/dist/gridstack.css');
// The real P9 app (/next) on a daemon instance, on a fresh profile; closed before the daemon stops.
async function bentoApp(instance) {
  const profile = path.join(await mkdtemp(path.join(os.tmpdir(), 'p9-bento-')), 'profile');
  await mkdir(profile, { recursive: true }); await versionSeen(profile);
  const env = { ...process.env, P9_NEXT: '1' }; delete env.ELECTRON_RUN_AS_NODE;
  const app = await _electron.launch({ args: [path.join(root, 'apps/desktop/start.cjs'), '--state', instance.state, '--user-data-dir=' + profile], env, chromiumSandbox: true, timeout: 20000 });
  instance.beforeStop(() => closeApp(app));
  const win = await app.firstWindow();
  await bentoButton(win).waitFor({ timeout: 30000 });
  return win;
}
const bentoButton = (win) => win.getByRole('group', { name: 'Focus mode' }).getByRole('button', { name: 'Bento', exact: true });
async function serve(t) {
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x').pathname;
    const file = url === '/gs.js' ? gs : url === '/gs.css' ? gsCss : url === '/packages/protocol/index.mjs' ? proto : url === '/next/keys.mjs' ? keys : url.startsWith('/k9/') ? path.join(k9, path.normalize(url.slice(4))) : null;
    if (url === '/') { res.setHeader('content-type', 'text/html'); return res.end('<!doctype html><div id="o" style="width:1200px"></div><script src="/gs.js"></script>'); }
    if (!file || !file.startsWith(k9 + path.sep) && file !== gs && file !== gsCss && file !== proto && file !== keys) { res.statusCode = 404; return res.end(); }
    try { const body = await readFile(file); res.setHeader('content-type', file.endsWith('.css') ? 'text/css' : 'text/javascript'); res.end(body); } catch { res.statusCode = 404; res.end(); }
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  return 'http://127.0.0.1:' + server.address().port + '/';
}
const section = { id: 'ops', title: 'Ops', text: 'A note.', logs: [], folders: [], refs: [] };
const overview = (board, spaceName = null, more = {}) => ({ ...more, space: [section], scripts: [], apps: [], pages: [], queue: [], invalid: [], spaces: [], spaceName, board, waiting: '', icmFiles: false, primary: null, mainFile: true, empty: false });
const layout = (w) => ({ active: 'Main', layouts: [{ name: 'Main', items: { 'section:ops': { x: 0, y: 0, w, h: 6 } }, hidden: [], sections: [] }] });

// Mounts the board with a fake bridge: overviews in turn, board saves answered by answer(body) (a promise holds one open).
// live: a read after a save gets the board saved last, as the space file would hold it.
async function mount(page, url, { overviews, store = {}, answers, setup = false, width = null, widgets = [], live = false, styles = [] }) {
  await page.goto(url);
  for (const href of styles) await page.addStyleTag({ url: href });
  await page.evaluate(async ({ overviews, store, answers, setup, width, widgets, live }) => {
    if (width) document.getElementById('o').style.width = width + 'px';
    const { mountK9 } = await import('/k9/k9.mjs');
    const mem = { ...store }, sent = [];
    window.sent = sent; window.mem = mem; window.release = null;
    const storage = { getItem: (k) => (k in mem ? mem[k] : null), setItem: (k, v) => { mem[k] = String(v); }, removeItem: (k) => { delete mem[k]; } };
    let read = 0;
    const bridge = { mission: async (action, body) => {
      if (action === 'overview') {
        window.reads = read + 1;
        const body = structuredClone(overviews[Math.min(read++, overviews.length - 1)]);
        if (live && sent.length) body.board = structuredClone(sent.at(-1).board); // live: the file holds what was saved last
        return { status: 200, body };
      }
      if (action !== 'board') return { status: 404, body: {} };
      sent.push(structuredClone(body));
      const a = answers[Math.min(sent.length - 1, answers.length - 1)];
      if (a === 'hold' || a?.hold) await new Promise((resolve) => { window.release = resolve; });
      return a === 'hold' ? { status: 200, body: { action: 'board' } } : a?.hold ?? a; // { hold: answer }: that answer, held
    } };
    const openSetup = setup ? () => { window.setupOpened = (window.setupOpened ?? 0) + 1; return true; } : null;
    await mountK9(document.getElementById('o'), { GridStack: window.GridStack, bridge, storage, openSetup, widgets });
  }, { overviews, store, answers, setup, width, widgets, live });
}
const note = (page) => page.locator('.k9-board-note');
// A drag, as GridStack reports it: the ops tile resized to w.
const resize = (page, w) => page.evaluate((w) => { const el = [...document.querySelectorAll('.grid-stack-item')].find((e) => e.gridstackNode?.id === 'section:ops'); el.gridstackNode.grid.update(el, { w }); }, w);
const until = async (page, fn, arg) => { for (let n = 0; n < 60 && !(await page.evaluate(fn, arg)); n++) await page.waitForTimeout(100); return page.evaluate(fn, arg); };
const ops = (b) => b.layouts[0].items['section:ops'].w;

const width = (page) => page.evaluate(() => [...document.querySelectorAll('.grid-stack-item')].find((e) => e.gridstackNode?.id === 'section:ops')?.gridstackNode.w ?? null);
const boardKeys = (page) => page.evaluate(() => Object.keys(window.mem).filter((k) => k.startsWith('k9.board.')));

describe('the Bento board', { concurrency: 2 }, async () => {
test('#667 Bento save: File protection and a changed file are said with their button; nothing kept between loads; another space keeps its own board', { timeout: 60000 }, async (t) => {
  const url = await serve(t);
  const browser = await chromium.launch(); t.after(() => browser.close());

  // A file with no board draws the browser's layout; a change is sent from no board. File protection refuses it, so the page
  // says so and the button sends the user's confirm.
  let page = await browser.newPage();
  await mount(page, url, { overviews: [overview(null)], store: { 'k9.layouts.v3.main': JSON.stringify(layout(18)) },
    answers: [{ status: 403, body: { error: 'registry-read-only' } }, { status: 200, body: { action: 'board' } }] });
  assert.equal(await width(page), 18, 'the browser layout, the file having none');
  await page.waitForTimeout(1500);
  assert.equal((await page.evaluate(() => window.sent)).length, 0, 'a load sends nothing');
  await resize(page, 20);
  await note(page).getByRole('button', { name: 'Save to space file' }).waitFor({ timeout: 5000 });
  assert.match(await note(page).innerText(), /Not saved\.\s+File protection is on/);
  let sent = await page.evaluate(() => window.sent);
  assert.deepEqual([sent.length, sent[0].base, ops(sent[0].board), sent[0].confirm], [1, null, 20, undefined]);
  await note(page).getByRole('button', { name: 'Save to space file' }).click();
  await page.waitForFunction(() => document.querySelector('.k9-board-note').hidden);
  sent = await page.evaluate(() => window.sent);
  assert.deepEqual([sent.length, sent[1].confirm, sent[1].base], [2, true, null]);
  assert.deepEqual(await boardKeys(page), ['k9.board.legacy.v1.main'], 'no draft is kept in the browser: only the mark that its old layouts are in the file');
  await page.close();

  // The file changed under the change (an agent placed a tile): said, and Save over it sends over the board the file now holds.
  page = await browser.newPage();
  await mount(page, url, { overviews: [overview(layout(12))],
    answers: [{ status: 409, body: { error: 'board-changed', board: layout(24) } }, { status: 200, body: { action: 'board' } }] });
  await resize(page, 18);
  await note(page).getByRole('button', { name: 'Save over it' }).waitFor({ timeout: 5000 });
  assert.match(await note(page).innerText(), /changed since this one was drawn/);
  await note(page).getByRole('button', { name: 'Save over it' }).click();
  await page.waitForFunction(() => document.querySelector('.k9-board-note').hidden);
  sent = await page.evaluate(() => window.sent);
  assert.deepEqual([sent.length, ops(sent[1].base), ops(sent[1].board)], [2, 24, 18], 'sent over the board it was told of');
  await page.close();

  // A read while this page's save is open, answered for another space, draws that space's own board.
  page = await browser.newPage();
  await mount(page, url, { overviews: [overview(layout(12)), overview(layout(24), 'other')], answers: ['hold'] });
  await resize(page, 6);
  await page.waitForFunction(() => window.release, null, { timeout: 5000 });
  await page.evaluate(() => document.getElementById('o').dispatchEvent(new Event('k9:refresh')));
  assert.equal(await until(page, () => [...document.querySelectorAll('.grid-stack-item')].find((e) => e.gridstackNode?.id === 'section:ops')?.gridstackNode.w === 24), true, 'the other space\'s own board');
  await page.evaluate(() => window.release());
  await page.close();
});

test('#667 Bento save: one save at a time, one choice per save, a read during a save never redraws the board from before it', { timeout: 60000 }, async (t) => {
  const url = await serve(t);
  const browser = await chromium.launch(); t.after(() => browser.close());

  // A change made while the last save is on its way goes after it, from the board that save left.
  let page = await browser.newPage();
  await mount(page, url, { overviews: [overview(layout(12))], answers: ['hold', { status: 200, body: {} }] });
  await resize(page, 18);
  await page.waitForFunction(() => window.release, null, { timeout: 5000 });
  await resize(page, 20);
  await page.waitForTimeout(1600);
  assert.equal((await page.evaluate(() => window.sent)).length, 1, 'no second save while the first is open');
  await page.evaluate(() => window.release());
  assert.equal(await until(page, () => window.sent.length), 2);
  let sent = await page.evaluate(() => window.sent);
  assert.deepEqual([ops(sent[0].base), ops(sent[0].board), ops(sent[1].base), ops(sent[1].board)], [12, 18, 18, 20]);
  await page.close();

  // Try again sent; a second click before its answer sends nothing more.
  page = await browser.newPage();
  await mount(page, url, { overviews: [overview(layout(12))], answers: [{ status: 500, body: { error: 'save-failed' } }, 'hold'] });
  await resize(page, 18);
  await note(page).getByRole('button', { name: 'Try again' }).click({ timeout: 5000 });
  await page.waitForFunction(() => window.release, null, { timeout: 5000 });
  await page.evaluate(() => { const b = document.querySelector('[data-k9-draft]'); b.disabled = false; b.click(); });
  await page.waitForTimeout(300);
  assert.equal((await page.evaluate(() => window.sent)).length, 2, 'one save per click, never two at once');
  await page.evaluate(() => window.release());
  await page.waitForFunction(() => document.querySelector('.k9-board-note').hidden, null, { timeout: 5000 });
  await page.close();

  // Round 4 finding 5: a read that began while a save was open (an agent renamed a section meanwhile) holds the board from
  // before the save; once the save lands, the board it left is drawn, not the old one.
  page = await browser.newPage();
  const renamed = overview(layout(12)); renamed.space = [{ ...section, title: 'Ops 2' }];
  await mount(page, url, { overviews: [overview(layout(12)), renamed], answers: ['hold'] });
  await resize(page, 18);
  await page.waitForFunction(() => window.release, null, { timeout: 5000 });
  // The page is busy (as with Edit layout open), so the read waits to be drawn until after the save landed.
  await page.evaluate(() => { const b = document.createElement('i'); b.dataset.k9Busy = '1'; b.id = 'busy'; document.getElementById('o').append(b); });
  await page.evaluate(() => document.getElementById('o').dispatchEvent(new Event('k9:refresh')));
  await page.waitForTimeout(500);
  await page.evaluate(() => window.release());
  await page.waitForTimeout(500);
  await page.evaluate(() => document.getElementById('busy').remove());
  assert.equal(await until(page, () => document.body.innerText.includes('Ops 2')), true, 'the rename is drawn');
  assert.equal(await width(page), 18, 'with the saved layout');
  await page.close();
});

// A waiting item's age ("5 min", then "6 min") is the server's clock moving, not a change: Bento works out its own ages, so a
// read that differs only there must not draw the board again (it did, about once a minute, and lost what you were doing).
// A new day still draws it once, so the Waiting tile's own day counts move on.
test('Bento refresh: a waiting item whose age text moved on is not a change, so the board is not drawn again', { timeout: 60000 }, async (t) => {
  const url = await serve(t);
  const browser = await chromium.launch(); t.after(() => browser.close());
  const page = await browser.newPage();
  const day = new Date(2026, 0, 5, 23, 0).getTime();
  await page.clock.setFixedTime(day);
  const item = { name: 'a.md', project: '', title: 'Pick one', age: '5 min', updated: 1, hash: 'h', content: '# Pick one', answerable: true };
  const at = (age) => ({ ...overview(layout(12)), queue: [{ ...item, age }] });
  await mount(page, url, { overviews: [at('5 min'), at('6 min')], answers: [{ status: 200, body: { action: 'board' } }] });
  const mark = () => page.evaluate(() => { document.querySelector('.grid-stack-item').dataset.mark = '1'; });
  const marked = () => page.evaluate(() => !!document.querySelector('.grid-stack-item[data-mark]'));
  const refresh = async (n) => {
    await page.evaluate(() => document.getElementById('o').dispatchEvent(new Event('k9:refresh')));
    assert.equal(await until(page, (n) => window.reads >= n, n), true, 'the overview was read again');
    await page.waitForTimeout(300);
  };
  await mark();
  await refresh(2);
  assert.equal(await marked(), true, 'an age that moved on does not draw the board again');
  // Past midnight the same read draws the board once more (the check is not blind).
  await page.clock.setFixedTime(day + 2 * 3600000);
  await refresh(3);
  assert.equal(await until(page, () => !document.querySelector('.grid-stack-item[data-mark]')), true, 'a new day draws the board again');
});

// Only what changed is drawn again (as P9's panes are): an answered waiting item repaints the Waiting tile alone, so a tile
// you are reading or a card you are in keeps its place; a tile added or gone still draws the whole board.
test('Bento refresh: a waiting item that changed repaints only the Waiting tile; a new tile draws the board again', { timeout: 60000 }, async (t) => {
  const url = await serve(t);
  const browser = await chromium.launch(); t.after(() => browser.close());
  const page = await browser.newPage();
  const item = (name, title) => ({ name, project: '', title, age: '1 h', updated: 1, hash: name, content: '# ' + title, answerable: true });
  const wait = { id: 'w', title: 'Waiting on you', text: '', widget: 'waiting', logs: [], folders: [], refs: [] };
  const at = (queue, more = []) => ({ ...overview(layout(12)), queue, space: [section, wait, ...more] });
  const extra = { ...section, id: 'ops2', title: 'Ops 2' };
  const linked = { ...section, links: [{ title: 'Docs', url: 'https://example.com/' }] };
  const two = [item('alpha-one.md', 'Pick one'), item('beta-two.md', 'Second ask')];
  await mount(page, url, { overviews: [at([item('alpha-one.md', 'Pick one')]), at(two), at(two, [extra]), { ...at(two, [extra]), space: [linked, wait, extra] }],
    answers: [{ status: 200, body: { action: 'board' } }] });
  const tile = (id) => `[...document.querySelectorAll('.grid-stack-item')].find((e) => e.gridstackNode?.id === '${id}')`;
  const marks = () => page.evaluate(`[${tile('section:ops')}?.dataset.mark ?? null, ${tile('p9:waiting')}?.querySelector('.grid-stack-item-content [data-mark]') ? 'inner' : null, ${tile('p9:waiting')}?.dataset.mark ?? null]`);
  await page.evaluate(`${tile('section:ops')}.dataset.mark = 'ops'; ${tile('p9:waiting')}.dataset.mark = 'w'; ${tile('p9:waiting')}.querySelector('.grid-stack-item-content').firstElementChild.dataset.mark = '1'`);
  assert.deepEqual(await marks(), ['ops', 'inner', 'w'], 'both tiles marked');
  const refresh = async (n) => {
    await page.evaluate(() => document.getElementById('o').dispatchEvent(new Event('k9:refresh')));
    assert.equal(await until(page, (n) => window.reads >= n, n), true, 'the overview was read again');
    await page.waitForTimeout(300);
  };
  await page.locator('.grid-stack-item [data-k9w="open"][data-p="alpha"]').focus();
  await refresh(2);
  assert.equal(await until(page, () => document.body.innerText.includes('beta')), true, 'the new waiting item is shown (its project row)');
  assert.deepEqual(await marks(), ['ops', null, 'w'], 'the Ops tile and the Waiting tile itself are kept; only its content is new');
  assert.equal(await page.evaluate(() => document.activeElement?.dataset.p ?? null), 'alpha', 'focus stays on the row it was on');
  await refresh(3);
  assert.equal(await until(page, () => document.body.innerText.includes('Ops 2')), true, 'the new tile is drawn');
  assert.deepEqual(await marks(), [null, null, null], 'by drawing the board again');
  // A section that gains a link needs a taller starting size: the board is drawn again, so the new row is not cut off.
  await page.evaluate(`${tile('section:ops')}.dataset.mark = 'ops'`);
  await refresh(4);
  assert.equal(await until(page, () => document.body.innerText.includes('Docs')), true, 'the link is drawn');
  assert.equal((await marks())[0], null, 'by drawing the board again');
});

test('#667 split round 1: no browser write once the file keeps boards; a held layout survives a redraw; another file is drawn as such; old browser layouts are offered', { timeout: 60000 }, async (t) => {
  const url = await serve(t);
  const browser = await chromium.launch(); t.after(() => browser.close());
  const refused = { status: 403, body: { error: 'registry-read-only' } };

  // Findings 1 and 2: a refused change is not written to the browser's layouts, and a redraw (here an agent's rename) keeps it and its note.
  let page = await browser.newPage();
  const renamed = overview(layout(12)); renamed.space = [{ ...section, title: 'Ops 2' }];
  await mount(page, url, { overviews: [overview(layout(12)), renamed], answers: [refused] });
  const before = await page.evaluate(() => JSON.stringify(window.mem));
  await resize(page, 20);
  await note(page).getByRole('button', { name: 'Save to space file' }).waitFor({ timeout: 5000 });
  assert.equal(await page.evaluate(() => JSON.stringify(window.mem)), before, 'nothing written to the browser');
  await page.evaluate(() => document.getElementById('o').dispatchEvent(new Event('k9:refresh')));
  assert.equal(await until(page, () => document.body.innerText.includes('Ops 2')), true, 'the rename is drawn');
  assert.deepEqual([await width(page), await note(page).getByRole('button', { name: 'Save to space file' }).count()], [20, 1], 'held across the redraw, still said');
  await page.close();

  // Finding 3: Main pointed at another file: that file's board is drawn, not this page's held layout.
  page = await browser.newPage();
  await mount(page, url, { overviews: [overview(layout(12), null, { spaceId: 'file-a' }), overview(layout(6), null, { spaceId: 'file-b' })], answers: [refused] });
  await resize(page, 20);
  await note(page).getByRole('button', { name: 'Save to space file' }).waitFor({ timeout: 5000 });
  await page.evaluate(() => document.getElementById('o').dispatchEvent(new Event('k9:refresh')));
  assert.equal(await until(page, () => [...document.querySelectorAll('.grid-stack-item')].find((e) => e.gridstackNode?.id === 'section:ops')?.gridstackNode.w === 6), true, 'file B\'s board');
  assert.equal(await note(page).isHidden(), true);
  await page.close();

  // Finding 4: the file got a board first (an agent's place_tile): the browser's older layouts are offered, and Use them saves them over it.
  page = await browser.newPage();
  await mount(page, url, { overviews: [overview(layout(24))], store: { 'k9.layouts.v3.main': JSON.stringify(layout(18)) }, answers: [{ status: 200, body: {} }] });
  assert.equal(await width(page), 24, 'the file\'s board is drawn');
  await note(page).getByRole('button', { name: 'Replace the file’s layouts' }).click({ timeout: 5000 });
  assert.equal(await until(page, () => window.sent.length), 1);
  const sent = await page.evaluate(() => window.sent);
  assert.deepEqual([ops(sent[0].base), ops(sent[0].board), await width(page)], [24, 18, 18]);
  assert.equal(await until(page, () => window.mem['k9.board.legacy.v1.main'] === '1'), true, 'offered once: saved');
  await page.close();

  // Keep the file's: not offered again.
  page = await browser.newPage();
  await mount(page, url, { overviews: [overview(layout(24))], store: { 'k9.layouts.v3.main': JSON.stringify(layout(18)) }, answers: [{ status: 200, body: {} }] });
  await note(page).getByRole('button', { name: 'Keep the file’s' }).click({ timeout: 5000 });
  assert.deepEqual([await page.evaluate(() => window.mem['k9.board.legacy.v1.main']), (await page.evaluate(() => window.sent)).length, await width(page)], ['1', 0, 24]);
  await page.close();
});

test('#667 split round 2: a redraw with no edit sends nothing; the import names the file-only layouts it removes', { timeout: 60000 }, async (t) => {
  const url = await serve(t);
  const browser = await chromium.launch(); t.after(() => browser.close());
  // Finding 5: a file with no board, no edit, a redraw: nothing is sent.
  let page = await browser.newPage();
  const renamed = overview(null); renamed.space = [{ ...section, title: 'Ops 2' }];
  await mount(page, url, { overviews: [overview(null), renamed], answers: [{ status: 403, body: { error: 'registry-read-only' } }] });
  await page.evaluate(() => document.getElementById('o').dispatchEvent(new Event('k9:refresh')));
  assert.equal(await until(page, () => document.body.innerText.includes('Ops 2')), true, 'redrawn');
  await page.waitForTimeout(1500);
  assert.deepEqual([(await page.evaluate(() => window.sent)).length, await note(page).isHidden()], [0, true], 'no save, no note');
  await page.close();
  // Finding 6: a layout only the file has is named before it is replaced.
  page = await browser.newPage();
  const file = layout(24); file.layouts.push({ ...file.layouts[0], name: 'Night shift' });
  await mount(page, url, { overviews: [overview(file)], store: { 'k9.layouts.v3.main': JSON.stringify(layout(18)) }, answers: [{ status: 200, body: {} }] });
  await note(page).getByRole('button', { name: 'Replace the file’s layouts' }).waitFor({ timeout: 5000 });
  assert.match(await note(page).innerText(), /removes Night shift, which only the file has/);
  assert.equal((await page.evaluate(() => window.sent)).length, 0, 'nothing sent before the click');
  await page.close();
});

test('#667 round 1 on d2f99d45: a deleted space\'s held layout is not given to a new space under its name', { timeout: 60000 }, async (t) => {
  const url = await serve(t);
  const browser = await chromium.launch(); t.after(() => browser.close());
  const page = await browser.newPage();
  const again = overview(layout(12), 'scratch'); again.space = [{ ...section, title: 'Ops 2' }];
  await mount(page, url, { overviews: [overview(layout(12), 'scratch'), again], answers: [{ status: 403, body: { error: 'registry-read-only' } }] });
  await resize(page, 20);
  await note(page).getByRole('button', { name: 'Save to space file' }).waitFor({ timeout: 5000 });
  await page.evaluate(() => { window.dispatchEvent(new CustomEvent('p9:space-deleted', { detail: { name: 'scratch' } })); document.getElementById('o').dispatchEvent(new Event('k9:refresh')); });
  assert.equal(await until(page, () => document.body.innerText.includes('Ops 2')), true, 'the new space is drawn');
  assert.deepEqual([await width(page), await note(page).isHidden()], [12, true], 'its own board, no note from the deleted one');
});

test('board: once the user chose, a file whose board is gone draws the default, never the browser\'s old layouts; a deleted space\'s live board never saves into the new one', { timeout: 60000 }, async (t) => {
  const url = await serve(t);
  const browser = await chromium.launch(); t.after(() => browser.close());
  let page = await browser.newPage();
  await mount(page, url, { overviews: [overview(null)], store: { 'k9.layouts.v3.main': JSON.stringify(layout(18)), 'k9.board.legacy.v1.main': '1' }, answers: [{ status: 200, body: {} }] });
  assert.notEqual(await width(page), 18, 'the browser\'s old layout came back after Keep the file\'s');
  assert.equal(await note(page).isHidden(), true);
  await page.close();

  page = await browser.newPage();
  await mount(page, url, { overviews: [overview(null, 'scratch'), overview(null, 'scratch')], answers: [{ status: 403, body: { error: 'registry-read-only' } }] });
  await resize(page, 20);
  await note(page).getByRole('button', { name: 'Save to space file' }).waitFor({ timeout: 5000 });
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('p9:space-deleted', { detail: { name: 'scratch' } })));
  await note(page).getByRole('button', { name: 'Save to space file' }).click();
  assert.equal(await until(page, () => !document.querySelector('.k9-board-note') || document.querySelector('.k9-board-note').hidden), true, 'the note goes with the deleted space');
  await page.waitForTimeout(1500);
  assert.equal((await page.evaluate(() => window.sent)).length, 1, 'only the first, refused save was sent');
  await page.close();
});

// Bento's own names: the Add panel's groups are Makunouchi, Tezukuri and Ekiben, one of your widgets has Share to Ekiben, and
// the agent button is Omakase. Each says in English what it is when hovered.
const namesOverview = overview(null);
// One of yours, one an agent made before the rename (its stored author is the old name), and the real community clock.
const community = path.join(root, 'community/widgets');
const widgets = [
  { from: 'mine', json: { name: 'Mine', about: 'One of my widgets.', size: { w: 2, h: 2 } }, html: '<p>mine</p>' },
  { from: 'older', json: { name: 'Older', about: 'Made by an agent earlier.', author: 'Omakase', size: { w: 2, h: 2 } }, html: '<p>older</p>' },
  { from: 'clock', json: await readFile(path.join(community, 'clock/widget.json'), 'utf8'), html: await readFile(path.join(community, 'clock/card.html'), 'utf8'), group: 'ekiben' },
];

test('Bento names: Makunouchi, Tezukuri and Ekiben in the Add panel, Share to Ekiben, Omakase, each with its English words on hover', { timeout: 120000 }, async (t) => {
  // Every quoted string under the board's source, so states the screen check never draws are covered too. The four Japanese
  // names are the board's own words again; the English ones they replaced must not come back on screen.
  const OLD = /Mission Control|Build with an agent|(Share to|Install from|from) Community\b|Community draft|\bYours\b|\bK9\b/;
  // Outside the board (its loader and the Settings page) Mission Control is still a focus's own name.
  const BENTO_OLD = /(Share to|Install from) Community\b|\bK9\b/;
  const dir = path.join(root, 'apps/web/src/k9'), web = path.join(root, 'apps/web/src');
  const files = [...(await readdir(dir, { recursive: true })).filter((n) => n.endsWith('.mjs')).map((n) => [path.join(dir, n), OLD]),
    ...['k9-board.mjs', 'next/settings-bento.tsx', 'next/phone-board.tsx', 'next/settings.tsx'].map((n) => [path.join(web, n), BENTO_OLD])];
  const found = [];
  for (const [file, old] of files) {
    const code = (await readFile(file, 'utf8')).replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|\s)\/\/.*$/gm, '$1');
    // A title attribute is the English on hover, so it is left out of the check.
    for (const lit of code.replace(/title="[^"]*"/g, '').match(/'(?:\\.|[^'\\\n])*'|"(?:\\.|[^"\\\n])*"|`(?:\\.|[^`\\])*`/g) ?? []) {
      if (old.test(lit)) found.push(path.relative(web, file) + ': ' + lit.slice(0, 80));
    }
  }
  assert.deepEqual(found, []);
  // The chat Waiting's Send starts says where the answers were given.
  assert.match(claudePrompt(null, []), /^I just answered waiting items from several projects in P9's Bento board\./);
  assert.match(claudePrompt('Trip', []), /^I just answered waiting items for the project "Trip" in P9's Bento board\./);
  const url = await serve(t);
  const browser = await chromium.launch(); t.after(() => browser.close());
  const page = await browser.newPage();
  await page.goto(url);
  await page.evaluate(async ({ overview, widgets }) => {
    const { mountK9 } = await import('/k9/k9.mjs');
    const mem = {};
    const storage = { getItem: (k) => (k in mem ? mem[k] : null), setItem: (k, v) => { mem[k] = String(v); }, removeItem: (k) => { delete mem[k]; } };
    const bridge = { mission: async (action) => (action === 'overview' ? { status: 200, body: structuredClone(overview) } : { status: 200, body: {} }) };
    await mountK9(document.getElementById('o'), { GridStack: window.GridStack, bridge, storage, widgets });
  }, { overview: namesOverview, widgets });

  assert.equal(await page.locator('.k9-bar .k9-title').innerText(), 'Bento', 'the board is Bento\'s');
  const agentButton = page.locator('.k9-bar [data-k9="omakase"]');
  assert.equal((await agentButton.innerText()).trim(), 'Omakase');
  assert.match(await agentButton.getAttribute('title'), /^Build with an agent/, 'English on hover');
  await agentButton.click();
  assert.match(await page.locator('#k9-omk-title').innerText(), /^Omakase/);
  assert.equal(await page.locator('#k9-omk-title').getAttribute('title'), 'Build with an agent');
  await page.locator('[data-k9="omakase-close"]').click();

  await page.locator('.k9-bar [data-k9="edit"]').click();
  assert.match(await page.locator('.k9-agent').innerText(), /^Omakase agent/);
  await page.locator('.k9-bar [data-k9="add"]').click();
  const heads = await page.locator('.k9-add-group h3').evaluateAll((hs) => hs.map((h) => h.firstChild.textContent.trim()));
  assert.deepEqual(heads, ['Makunouchi', 'Tezukuri', 'Ekiben']);
  assert.deepEqual(await page.locator('.k9-add-group h3').evaluateAll((hs) => hs.map((h) => h.title.split(':')[0])), ['Built in', 'Custom', 'Community'], 'English on hover');
  for (const href of ['/gs.css', '/k9/k9.css']) await page.addStyleTag({ url: href });
  await page.locator('.k9-add-group h3').first().hover();
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT names-add ' + (await page.locator('#o').screenshot({ type: 'png' })).toString('base64'));
  const by = (key) => page.locator(`.k9-add-item[data-key="${key}"] .k9-add-by`).innerText();
  assert.equal(await by('folder:tezukuri:older'), 'by an agent', 'an agent-made widget from before the rename');
  assert.equal(await by('folder:ekiben:clock'), 'by P9', 'a widget that comes with P9');
  const share = page.locator('.k9-add-item[data-key="folder:tezukuri:mine"] [data-k9="share"]');
  assert.equal((await share.innerText()).trim(), 'Share to Ekiben');
  assert.equal(await share.getAttribute('title'), 'Share to the community catalog');
  assert.equal(await share.getAttribute('aria-label'), 'Share Mine to Ekiben, the community catalog');
  const panel = await page.locator('#o').innerText();
  assert.doesNotMatch(panel, /Built in|Yours|Share to Community|Build with an agent|\bK9\b|Mission Control/, 'no English stand-in on screen');

  // The same names off the board: the tile menu, the draft's PR text and the agent's chat title.
  const labels = tileMenu({ own: true, wide: true }).map((i) => i.label);
  assert.ok(labels.includes('Share to Ekiben'), labels.join(', '));
  const d = shareDraft({ title: 'Mine', text: 'One of my widgets.', html: '<p>mine</p>' });
  assert.match(d.title, /^Ekiben: add the Mine widget/);
  assert.match(chatTitle('show the moon'), /^Omakase: /);
});

// An agent that is not installed fails its start inside the prompt (the daemon's 502) and leaves an error in the chat: the
// panel says so in place of the copy step. One that answers first stays at "is making it", whatever comes after.
test('Omakase says the picked agent is not installed when its chat answers with that error', { timeout: 120000 }, async (t) => {
  const url = await serve(t);
  const browser = await chromium.launch(); t.after(() => browser.close());
  const error = { type: 'error', data: { message: 'Ghost is not installed on this computer, and it does not come with P9. Install it, sign in to it once in a terminal, then send again.' } };
  for (const [prompt, answers, want] of [
    [502, [error], /^Ghost is not installed on this computer: pick another agent in Edit layout/],
    [202, [{ type: 'update', data: { sessionUpdate: 'agent_message_chunk' } }, error], /^Ghost is making it in the P9 chat/],
  ]) {
    const page = await browser.newPage();
    await page.goto(url);
    await page.evaluate(async ({ overview, prompt, answers }) => {
      const { mountK9 } = await import('/k9/k9.mjs');
      const mem = {};
      const storage = { getItem: (k) => (k in mem ? mem[k] : null), setItem: (k, v) => { mem[k] = String(v); }, removeItem: (k) => { delete mem[k]; } };
      const chat = '11111111-2222-4333-8444-555555555555';
      const bridge = {
        mission: async (action) => (action === 'overview' ? { status: 200, body: structuredClone(overview) } : { status: 200, body: {} }),
        chat: async (action) => action === 'agents' ? { status: 200, body: { agents: [{ id: 'ghost', name: 'Ghost' }] } }
          : action === 'create' ? { status: 201, body: { conversation: chat } } : action === 'prompt' ? { status: prompt, body: {} }
          : action === 'events' ? { status: 200, body: { events: [{ type: 'user', data: {} }, ...answers] } } : { status: 200, body: {} },
      };
      await mountK9(document.getElementById('o'), { GridStack: window.GridStack, bridge, storage, openChat: () => {} });
    }, { overview: namesOverview, prompt, answers });
    await page.locator('.k9-bar [data-k9="omakase"]').click();
    await page.locator('#k9-ask').fill('show the moon');
    await page.locator('.k9-omakase button[type="submit"]').click();
    await page.locator('.k9-omakase [data-k9="omakase-open"]').waitFor();
    await page.waitForTimeout(1500); // firstAnswer's first read is at once; give it a beat past that
    assert.match(await page.locator('.k9-omakase .k9-omk-text').innerText(), want);
    await page.close();
  }
});

// The owner: "Allow copies as many as I want. If I wanted to show 3 different time zones next to each other I should be
// able to." + Add's Add another puts a copy on the board under its own key (widget key ~n), saved with the board; one drawn
// from the file is on the board again; hiding a copy takes it off the layout instead of into Hidden widgets.
test('Bento: Add another puts a copy of a widget already on the board, with its own key, and hiding it removes it', { timeout: 120000 }, async (t) => {
  const url = await serve(t);
  const browser = await chromium.launch(); t.after(() => browser.close());
  const ok = { status: 200, body: { action: 'board' } };
  const tiles = (page) => page.evaluate(() => [...document.querySelectorAll('.grid-stack-item')].map((e) => e.gridstackNode?.id).sort());
  let page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  await mount(page, url, { overviews: [overview(layout(6))], answers: [ok] });
  await page.locator('.k9-bar [data-k9="edit"]').click();
  await page.locator('.k9-bar [data-k9="add"]').click();
  const ops = page.locator('.k9-add-item[data-key="section:ops"]');
  assert.match(await ops.innerText(), /On the board/, 'a widget on the board is still listed');
  await ops.locator('[data-k9="add-copy"]').click();
  await ops.locator('[data-k9="add-copy"]').click();
  assert.deepEqual(await tiles(page), ['section:ops', 'section:ops~2', 'section:ops~3']);
  assert.equal(await page.locator('.k9-add-item[data-key="section:ops~2"]').count(), 0, 'a copy is not listed in + Add');
  await until(page, () => window.sent.some((b) => b.board.layouts[0].items['section:ops~3']));
  const board = (await page.evaluate(() => window.sent)).at(-1).board;
  assert.deepEqual(Object.keys(board.layouts[0].items).sort(), ['section:ops', 'section:ops~2', 'section:ops~3'], 'each copy has its own place');
  await page.close();

  page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  await mount(page, url, { overviews: [overview(board)], answers: [ok] });
  assert.deepEqual(await tiles(page), ['section:ops', 'section:ops~2', 'section:ops~3'], 'the file\'s copies are drawn again');
  await page.locator('.k9-bar [data-k9="edit"]').click();
  await page.locator('[data-k9="hide"][aria-label="Hide Ops 2"]').click(); // a copy is named apart from its widget
  assert.deepEqual(await tiles(page), ['section:ops', 'section:ops~3']);
  await until(page, () => window.sent.length > 0 && !window.sent.at(-1).board.layouts[0].items['section:ops~2']);
  const after = (await page.evaluate(() => window.sent)).at(-1).board.layouts[0];
  assert.deepEqual([Object.keys(after.items).sort(), after.hidden], [['section:ops', 'section:ops~3'], []], 'off the layout, not in Hidden widgets');
  await page.close();
});

// A copy goes in the section of the widget it copies; hiding it keeps focus on a control (Add widget's Close); deleting a widget made by hand takes
// its copies off every layout, so a later widget of the same name does not bring them back.
test('Bento copies: a copy joins its widget\'s section, and Delete widget takes the copies with it', { timeout: 120000 }, async (t) => {
  const url = await serve(t);
  const browser = await chromium.launch(); t.after(() => browser.close());
  const board = twoSecs(); board.layouts[0].items['section:ops'].s = 's1';
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  await mount(page, url, { overviews: [overview(board)], answers: [{ status: 200, body: { action: 'board' } }], live: true });
  const last = () => page.evaluate(() => window.sent.at(-1)?.board.layouts[0].items ?? {});
  await page.locator('.k9-bar [data-k9="omakase"]').click();
  await page.locator('[data-k9="omakase-hand"]').click();
  await page.locator('#k9-hand-name').fill('Moon');
  await page.locator('#k9-hand-about').fill('The moon tonight.');
  await page.locator('#k9-hand-html').fill('<p>Full moon</p>');
  await page.locator('[data-k9="hand-form"] [type="submit"]').click();
  await page.locator('.grid-stack-item', { hasText: 'Moon' }).waitFor();
  await page.locator('.k9-bar [data-k9="edit"]').click();
  await page.locator('.k9-bar [data-k9="add"]').click();
  await page.locator('.k9-add-item[data-key="section:ops"] [data-k9="add-copy"]').click();
  const moon = page.locator('.k9-add-item', { hasText: 'Moon' }).first(), key = await moon.getAttribute('data-key');
  await moon.locator('[data-k9="add-copy"]').click();
  await moon.locator('[data-k9="add-copy"]').click();
  await until(page, ([k]) => window.sent.some((b) => b.board.layouts[0].items[k + '~3']), [key]);
  assert.equal((await last())['section:ops~2']?.s, 's1', 'the copy is in its widget\'s section');
  // From the keyboard: this board has no stylesheet, so a section's heading lies over the tile's Hide button.
  await page.locator('[data-k9="hide"][aria-label="Hide Ops 2"]').focus();
  await page.keyboard.press('Enter');
  assert.equal(await page.evaluate(() => document.activeElement?.closest('.k9-add') && document.activeElement.dataset.k9), 'add', 'hiding a copy with Add widget open puts focus on its Close button');
  assert.equal(await page.locator('[data-k9="wdel"]').count(), 1, 'Made by hand lists the widget, not its copies');
  await page.locator('[data-k9="wdel"]').click();
  await page.getByRole('button', { name: 'Delete widget' }).click();
  const items = await until(page, ([k]) => { const it = window.sent.at(-1)?.board.layouts[0].items; return it && !it[k] ? it : null; }, [key]);
  assert.deepEqual(Object.keys(items).filter((k) => k.startsWith(key)), [], 'no copy of the deleted widget is left on the layout');
  assert.deepEqual(dropTile({ Main: { tiles: { [key + '~2']: 'min', 'section:ops': 'min' }, mins: { [key + '~3']: { w: 4 } }, secs: {} } }, key).Main,
    { tiles: { 'section:ops': 'min' }, mins: {}, secs: {} }, 'its copies\' views go with it');
});

// A tile in Minimal view resizes in Edit layout (its handle, Shift and arrow keys) and keeps that as its own Minimal size: it
// comes back after a reload, and the board's saved Normal size does not change. Styled as P9 draws it, so the handle is real.
test('Minimal tile resizes in Edit layout and keeps its own size in the space file; the browser\'s views move there on the first save', { timeout: 60000 }, async (t) => {
  const url = await serve(t);
  const browser = await chromium.launch(); t.after(() => browser.close());
  const KEY = 'section:ops', board = layout(12), store = { 'k9.views.v1.main': JSON.stringify({ Main: { tiles: { [KEY]: 'min' }, secs: {} } }) };
  const styled = async (page, store, file = board) => {
    await mount(page, url, { overviews: [overview(file)], store, answers: [{ status: 200, body: { action: 'board' } }] });
    for (const href of ['/gs.css', '/k9/k9.css']) await page.addStyleTag({ url: href });
  };
  const size = (page) => page.evaluate((key) => { const n = [...document.querySelectorAll('.grid-stack-item')].find((e) => e.gridstackNode?.id === key)?.gridstackNode; return n && { w: n.w, h: n.h, view: n.el.dataset.view }; }, KEY);
  // The Minimal width as the space file gets it: the last board saved (a save goes a second after a change).
  const mins = async (page, w) => { await until(page, ([key, w]) => window.sent.at(-1)?.board.layouts[0].views?.mins?.[key]?.w === w, [KEY, w]); return page.evaluate((key) => window.sent.at(-1)?.board.layouts[0].views?.mins?.[key] ?? null, KEY); };
  const tile = (page) => page.locator('.grid-stack-item').filter({ has: page.locator('.k9-min') }).first();

  let page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  await styled(page, store);
  assert.deepEqual(await size(page), { w: 8, h: 1, view: 'min' }, 'Minimal starts as one line, 8 of 24 columns');
  // Edit layout, then the tile's right edge dragged 4 columns (the board is 1200px over 24 columns: 50px each).
  await page.getByRole('button', { name: 'Edit layout' }).click();
  const el = tile(page);
  await el.hover();
  const b = await el.locator('.ui-resizable-e').boundingBox();
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
  await page.mouse.down();
  for (let i = 1; i <= 10; i++) await page.mouse.move(b.x + b.width / 2 + 20 * i, b.y + b.height / 2);
  await page.mouse.up();
  assert.deepEqual(await size(page), { w: 12, h: 1, view: 'min' }, 'the drag made it 12 columns wide, still Minimal');
  assert.deepEqual(await mins(page, 12), { w: 12 }, 'kept as its own Minimal width, in the space file');
  assert.equal(await page.evaluate((key) => window.sent[0].board.layouts[0].views.tiles[key], KEY), 'min', 'the first save takes in the view this browser had');
  // Shift and an arrow key resize it too.
  await el.focus();
  await page.keyboard.press('Shift+ArrowRight');
  assert.deepEqual([await size(page), await mins(page, 13)], [{ w: 13, h: 1, view: 'min' }, { w: 13 }]);
  // Its bottom edge dragged 2 rows down: it goes back to one line, its width kept.
  await el.hover();
  const s = await el.locator('.ui-resizable-s').boundingBox();
  await page.mouse.move(s.x + s.width / 2, s.y + s.height / 2);
  await page.mouse.down();
  for (let i = 1; i <= 10; i++) await page.mouse.move(s.x + s.width / 2, s.y + s.height / 2 + 10 * i);
  await page.mouse.up();
  await page.waitForFunction((key) => [...document.querySelectorAll('.grid-stack-item')].find((e) => e.gridstackNode?.id === key)?.gridstackNode.h === 1, KEY);
  assert.deepEqual([await size(page), await mins(page, 13)], [{ w: 13, h: 1, view: 'min' }, { w: 13 }], 'a taller drag is put back to one line');
  await el.focus();
  // A Minimal tile stays one line: Shift and down, and Bigger in the tile menu, change its width only.
  await page.keyboard.press('Shift+ArrowDown');
  await page.keyboard.press('Shift+F10'); // the tile menu, from the keyboard
  await page.getByRole('menuitem', { name: /Bigger/ }).click();
  assert.deepEqual([await size(page), await mins(page, 14)], [{ w: 14, h: 1, view: 'min' }, { w: 14 }], 'one row tall after Shift+Down and Bigger');
  await page.getByRole('button', { name: 'Done' }).click();
  assert.deepEqual(await size(page), { w: 14, h: 1, view: 'min' }, 'Done keeps it');
  // The file's board holds only Normal sizes: it has nothing new to save (a save, if one went, keeps 12 by 6).
  await page.waitForTimeout(1500);
  const sent = await page.evaluate((key) => window.sent.map((x) => x.board.layouts[0].items[key]).map(({ w, h }) => [w, h]), KEY);
  assert.ok(sent.every(([w, h]) => w === 12 && h === 6), 'the Normal size is not changed: ' + JSON.stringify(sent));
  const kept = await page.evaluate(() => window.mem), saved = await page.evaluate(() => window.sent.at(-1).board);
  assert.deepEqual([kept['k9.views.v1.main'], kept['k9.views.moved.v1.main']], [store['k9.views.v1.main'], '1'], 'the browser\'s views are left as they were, and no longer read');
  await page.close();

  // A reload draws the space file's board: the Minimal width comes from there.
  page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  await styled(page, kept, saved);
  assert.deepEqual(await size(page), { w: 14, h: 1, view: 'min' }, 'the Minimal width comes back after a reload');
  await page.getByRole('button', { name: 'Edit layout' }).click();
  await tile(page).hover();
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT k9-minimal-resized ' + (await page.locator('#o').screenshot({ type: 'png' })).toString('base64'));
  await page.close();

  // The file is the only source now: an agent took the views out of it, so the tile is Normal, whatever the browser kept.
  page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  await styled(page, kept, { ...saved, layouts: saved.layouts.map((l) => { const c = { ...l }; delete c.views; return c; }) });
  assert.deepEqual(await size(page), { w: 12, h: 6, view: 'norm' }, 'the browser\'s old views are not read again');
  await page.close();
});

// A browser's own earlier views (from before views moved into space files) go only into a file with no views yet, once per file.
const mineViews = { 'k9.views.v1.main': JSON.stringify({ Main: { tiles: { 'section:ops': 'min' }, secs: { main: 'min' } } }) };
const firstSave = async (page) => { await resize(page, 10); await until(page, () => window.sent.length > 0); return page.evaluate(() => ({ views: window.sent[0].board.layouts[0].views, mem: window.mem })); };
test('Bento views: a file that already has views is the only source, the browser\'s earlier views are not merged in', { timeout: 60000 }, async (t) => {
  const url = await serve(t);
  const browser = await chromium.launch(); t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  // The file's views were all cleared (an empty views); this browser still holds Minimal ones from before views moved into files.
  await mount(page, url, { overviews: [overview({ ...layout(12), layouts: [{ ...layout(12).layouts[0], views: {} }] })], store: mineViews, answers: [{ status: 200, body: { action: 'board' } }] });
  assert.equal(await page.evaluate(() => [...document.querySelectorAll('.grid-stack-item')].find((e) => e.gridstackNode?.id === 'section:ops')?.dataset.view), 'norm', 'Normal, as the file says');
  const { views, mem } = await firstSave(page);
  assert.deepEqual(views, {}, 'the browser\'s views are not written back: Normal in the file is no entry, so a merge would undo it');
  assert.equal(mem['k9.views.moved.v1.main'], '1', 'and the browser\'s are not read again for this file');
});
test('Bento views: the views-moved mark is per space file, so another file of the same space still takes the browser\'s views', { timeout: 60000 }, async (t) => {
  const url = await serve(t);
  const browser = await chromium.launch(); t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  // Main's views moved into the file the space had before (no file id); Settings now points Main at another file.
  await mount(page, url, { overviews: [overview(layout(12), null, { spaceId: 'f2' })], store: { ...mineViews, 'k9.views.moved.v1.main': '1' }, answers: [{ status: 200, body: { action: 'board' } }] });
  assert.equal(await page.evaluate(() => [...document.querySelectorAll('.grid-stack-item')].find((e) => e.gridstackNode?.id === 'section:ops')?.dataset.view), 'min', 'the new file takes the browser\'s views');
  const { mem } = await firstSave(page);
  assert.equal(mem['k9.views.moved.v1.main.f2'], '1', 'marked for that file');
});

// A Minimal tile put back at its Normal size by the board itself (shown again from Hidden widgets; Move to section and a
// drag into another section add it the same way) is drawn one line again: only a resize by the user sets its width.
test('Minimal tile shown again from Hidden widgets is one line at its default width, its width not taken from Normal', { timeout: 60000 }, async (t) => {
  const url = await serve(t);
  const browser = await chromium.launch(); t.after(() => browser.close());
  const KEY = 'section:ops', page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  await mount(page, url, { overviews: [overview(layout(12))], store: { 'k9.views.v1.main': JSON.stringify({ Main: { tiles: { [KEY]: 'min' }, secs: {} } }) }, answers: [{ status: 200, body: { action: 'board' } }] });
  for (const href of ['/gs.css', '/k9/k9.css']) await page.addStyleTag({ url: href });
  const size = () => page.evaluate((key) => { const n = [...document.querySelectorAll('.grid-stack-item')].find((e) => e.gridstackNode?.id === key)?.gridstackNode; return n && { w: n.w, h: n.h, view: n.el.dataset.view }; }, KEY);
  await page.getByRole('button', { name: 'Edit layout' }).click();
  await page.getByRole('button', { name: 'Hide Ops' }).click();
  await page.locator('[data-k9="show"]').click();
  assert.deepEqual(await size(), { w: 8, h: 1, view: 'min' });
  await page.waitForTimeout(1500);
  assert.equal(await page.evaluate((key) => window.sent.some((x) => x.board.layouts[0].views?.mins?.[key]), KEY), false, 'no Minimal width saved');
  await page.close();
});

// The community catalog: read from GitHub's main (the daemon's /mission/community, a stand-in here) only when the Add panel
// opens; Add installs the copy at that commit, Update shows only once main's folder changed, a failed read is one line and
// the installed widget keeps drawing from its own copy.
test('Community catalog: listed when the Add panel opens, installed pinned to the commit sha, Update only when main moved, a failure is one line', { timeout: 60000 }, async (t) => {
  const url = await serve(t);
  const browser = await chromium.launch(); t.after(() => browser.close());
  const KEY = 'folder:ekiben:tide';
  const tide = (about) => JSON.stringify({ name: 'Tide', about, size: { w: 3, h: 2 }, settings: [{ id: 'place', label: 'Place', type: 'text', default: 'Here' }] });
  const catalog = (commit, tree, about) => ({ status: 200, body: { commit, widgets: [{ slug: 'tide', tree, json: tide(about), html: '<p>tide</p>\n' }, { slug: 'broken', tree: 'f'.repeat(40), error: 'its files did not load' }] } });
  const start = async (page, { store = {}, board = null, cat, widgets = [] }) => {
    await page.goto(url);
    await page.evaluate(async ({ overview, store, board, cat, widgets }) => {
      const { mountK9 } = await import('/k9/k9.mjs');
      const mem = { ...store };
      window.mem = mem; window.asked = []; window.cat = cat; window.board = board;
      const storage = { getItem: (k) => (k in mem ? mem[k] : null), setItem: (k, v) => { mem[k] = String(v); }, removeItem: (k) => { delete mem[k]; } };
      const bridge = { mission: async (action, body) => {
        window.asked.push(action);
        if (action === 'overview') return { status: 200, body: { ...structuredClone(overview), ...structuredClone(window.more ?? {}), board: structuredClone(window.board) } };
        if (action === 'board') { window.board = structuredClone(body.board); return { status: 200, body: { action: 'board' } }; }
        if (action === 'community') return structuredClone(window.cat);
        return { status: 404, body: {} };
      } };
      await mountK9(document.getElementById('o'), { GridStack: window.GridStack, bridge, storage, widgets });
    }, { overview: namesOverview, store, board, cat, widgets });
  };
  const onBoard = (page) => page.evaluate((key) => [...document.querySelectorAll('.grid-stack-item')].some((e) => e.gridstackNode?.id === key), KEY);
  const asked = (page) => page.evaluate(() => window.asked.filter((a) => a === 'community').length);
  const item = (page) => page.locator(`.k9-add-item[data-key="${KEY}"]`);
  const reopen = async (page) => { await page.locator('.k9-add [data-k9="add"]').click(); await page.locator('.k9-bar [data-k9="add"]').click(); };
  const one = 'a'.repeat(40), two = 'd'.repeat(40);

  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  await start(page, { cat: catalog(one, 'b'.repeat(40), 'High and low tide today') });
  await page.locator('.k9-bar [data-k9="edit"]').click();
  assert.equal(await asked(page), 0, 'nothing is read from GitHub until the Add panel opens');
  await page.locator('.k9-bar [data-k9="add"]').click();
  await item(page).waitFor();
  assert.equal(await asked(page), 1);
  const listed = await item(page).innerText();
  assert.match(listed, /High and low tide today/, 'what it shows');
  assert.match(listed, /Settings: Place/, 'the settings it needs');
  assert.equal(await item(page).locator('.k9-add-prev').count(), 1, 'its picture: a live preview in the card frame');
  assert.match(await page.locator('#k9-add-ekiben ~ .k9-note').innerText(), /^One community widget on GitHub did not load\. Try again$/);
  assert.equal(await onBoard(page), false, 'a catalog widget is not on the board until added');
  assert.equal(await item(page).locator('[data-k9="unpin"]').count(), 0, 'and has no Remove until it is installed');

  await item(page).locator('[data-k9="get"]').click();
  await until(page, (key) => [...document.querySelectorAll('.grid-stack-item')].some((e) => e.gridstackNode?.id === key), KEY);
  assert.equal(await onBoard(page), true, 'Add installs it and puts it on the board');
  const pinned = () => page.evaluate(() => window.board?.pins?.tide);
  await until(page, () => window.board?.pins?.tide);
  assert.equal((await pinned()).commit, one, 'pinned to the commit sha, never the branch, in the space file\'s board');
  assert.equal(await item(page).locator('[aria-label^="Update"]').count(), 0, 'no Update while main has the same copy');
  assert.equal(await item(page).locator('[aria-label="Remove Tide"]').count(), 1, 'installed: Remove');
  await reopen(page);
  await until(page, () => window.asked.filter((a) => a === 'community').length === 2 && !/Looking on GitHub/.test(document.querySelector('.k9-add').innerText));
  assert.equal(await asked(page), 2, 'each opening of the panel reads the list again');
  assert.equal(await item(page).locator('[aria-label^="Update"]').count(), 0, 'main moved, but not this widget\'s folder: no Update');

  await page.evaluate((c) => { window.cat = c; }, catalog(two, 'e'.repeat(40), 'High and low tide, with times'));
  await reopen(page);
  const update = item(page).locator('[aria-label="Update Tide to the newest copy"]');
  await update.waitFor();
  await update.click();
  await until(page, () => window.board?.pins?.tide?.commit === 'd'.repeat(40));
  assert.equal((await pinned()).commit, two, 'Update keeps main\'s newer copy, at its commit');
  assert.equal(await update.count(), 0, 'and the Update goes away');
  await until(page, () => window.board?.layouts?.[0]?.items?.['folder:ekiben:tide']);
  // A later change elsewhere (a waiting item) repaints only what it touches, and keeps the updated copy on the board.
  await page.locator('.k9-bar [data-k9="done"]').click();
  await page.waitForTimeout(500);
  await page.evaluate((key) => { [...document.querySelectorAll('.grid-stack-item')].find((e) => e.gridstackNode?.id === key).dataset.mark = '1'; }, KEY);
  const reads = await page.evaluate(() => window.asked.filter((a) => a === 'overview').length);
  await page.evaluate(() => { window.more = { queue: [{ name: 'a-b.md', project: '', title: 'New', age: '1 h', updated: 1, hash: 'n', content: '# New', answerable: true }] }; document.getElementById('o').dispatchEvent(new Event('k9:refresh')); });
  await until(page, (n) => window.asked.filter((a) => a === 'overview').length > n, reads);
  await page.waitForTimeout(500);
  assert.match(await page.evaluate((key) => [...document.querySelectorAll('.grid-stack-item')].find((e) => e.gridstackNode?.id === key).textContent, KEY), /High and low tide, with times/, 'the updated copy stays drawn');
  assert.equal(await page.evaluate((key) => !!document.querySelector('.grid-stack-item[data-mark]'), KEY), true, 'by a repaint of what changed, not the whole board');
  await page.locator('.k9-bar [data-k9="edit"]').click(); await page.locator('.k9-bar [data-k9="add"]').click(); // back where the rest of the test was

  // A failed read (here GitHub's rate limit) is one line; the installed copy still draws, on a fresh load too.
  const limited = { status: 503, body: { error: 'rate-limit', reset: 1900000000 } };
  await page.evaluate((c) => { window.cat = c; }, limited);
  await reopen(page);
  const state = page.locator('#k9-add-ekiben ~ .k9-note[role="status"]');
  await state.filter({ hasText: /hourly limit/ }).waitFor();
  assert.match(await state.innerText(), /^GitHub's hourly limit for P9 is used up; try again after .+\. Widgets you added keep working\. Try again$/);
  const store = await page.evaluate(() => ({ ...window.mem })), board = await page.evaluate(() => window.board);
  const again = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  await start(again, { store, board, cat: { status: 503, body: { error: 'offline' } } });
  assert.equal(await onBoard(again), true, 'the installed widget draws from its own copy with GitHub out of reach');
  assert.equal(await asked(again), 0, 'and loading the board asks GitHub nothing');
  assert.match(await again.evaluate((key) => [...document.querySelectorAll('.grid-stack-item')].find((e) => e.gridstackNode?.id === key).textContent, KEY), /High and low tide, with times/);
  assert.equal(store['k9.community.v1'], undefined, 'the space file keeps the copy (another machine draws it too), this browser none');
  // Main without it: the panel says so beside Remove; a widget that did not load has Try again, which reads the list again.
  await again.evaluate((c) => { window.cat = c; }, { status: 200, body: { commit: two, widgets: [{ slug: 'broken', tree: 'f'.repeat(40), error: 'its files did not load' }] } });
  await again.locator('.k9-bar [data-k9="edit"]').click();
  await again.locator('.k9-bar [data-k9="add"]').click();
  await item(again).filter({ hasText: /No longer on main/ }).waitFor();
  await again.locator('#k9-add-ekiben ~ .k9-note [data-k9="cat-again"]').click();
  await until(again, () => window.asked.filter((a) => a === 'community').length === 2);
  assert.equal(await asked(again), 2, 'Try again on a widget that did not load reads the list again');
  // Remove drops the installed copy and its spot on every layout, in the file; the file keeps an empty pins field.
  await item(again).locator('[aria-label="Remove Tide"]').click();
  await until(again, (key) => window.board?.pins && !window.board.pins.tide && !window.board.layouts[0].items[key], KEY);
  assert.deepEqual(await again.evaluate(() => window.board.pins), {});
  assert.equal(await onBoard(again), false, 'off the board');
  assert.match(await again.evaluate(() => document.querySelector('.k9-sr').textContent), /Removed the Tide widget/);
  // A copy that came with P9, checked out with CRLF line ends, is the same as main's LF copy (no Update); a stored copy
  // that no longer loads falls back to it instead of the widget vanishing.
  const crlf = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  await start(crlf, { store: { 'k9.community.v1': JSON.stringify({ tide: { commit: one, tree: 'b'.repeat(40), json: '{', html: '' } }) },
    cat: catalog(one, 'b'.repeat(40), 'High and low tide today'), widgets: [{ from: 'tide', json: tide('High and low tide today'), html: '<p>tide</p>\r\n', group: 'ekiben' }] });
  await crlf.locator('.k9-bar [data-k9="edit"]').click();
  await crlf.locator('.k9-bar [data-k9="add"]').click();
  await until(crlf, () => window.asked.includes('community') && !/Looking on GitHub/.test(document.querySelector('.k9-add').innerText));
  assert.equal(await item(crlf).locator('[data-k9="add-one"]').count(), 1, 'the copy that came with P9 is listed when the stored one does not load');
  assert.equal(await item(crlf).locator('[aria-label^="Update"]').count(), 0, 'line ends alone are no Update');
  // The stored copy that does not load is still listed, with Remove, so it can leave the file.
  await crlf.locator('[data-k9="unpin"][aria-label="Remove tide"]').click();
  await until(crlf, () => window.asked.includes('board'));
  assert.equal(await crlf.evaluate(() => window.board?.pins?.tide), undefined, 'the file does not keep it');
  assert.equal(await crlf.locator('[aria-label="Remove tide"]').count(), 0);

  // This browser's pins from before the file kept them: drawn beside the file's own (an agent wrote the file's pins first),
  // taken into the file once; Remove there leaves this browser's copy for the spaces still reading it.
  const fromHere = { tide: { commit: one, tree: 'b'.repeat(40), json: tide('From this browser'), html: '<p>tide</p>' } };
  const moon = { commit: one, tree: 'c'.repeat(40), json: JSON.stringify({ name: 'Moon', size: { w: 3, h: 2 } }), html: '<p>moon</p>' };
  const mix = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  await start(mix, { store: { 'k9.community.v1': JSON.stringify(fromHere) }, board: { ...board, pins: { moon } }, cat: catalog(one, 'b'.repeat(40), 'High and low tide today') });
  assert.equal(await onBoard(mix), true, 'the browser\'s widget still draws once the file has pins of its own');
  await mix.locator('.k9-bar [data-k9="edit"]').click();
  await mix.locator('.k9-bar [data-k9="add"]').click();
  await item(mix).locator('[aria-label="Remove Tide"]').click();
  await until(mix, (key) => window.board?.pins?.moon && !window.board.pins.tide && !window.board.layouts[0].items[key], KEY);
  const left = await mix.evaluate(() => ({ ...window.mem }));
  assert.deepEqual(JSON.parse(left['k9.community.v1']), fromHere, 'this browser\'s copy stays: other spaces may still read it');
  assert.ok(Object.keys(left).some((k) => k.startsWith('k9.pins.moved.v1.')), 'the file took this browser\'s pins once');
  const later = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  await start(later, { store: left, board: await mix.evaluate(() => window.board), cat: catalog(one, 'b'.repeat(40), 'High and low tide today') });
  assert.equal(await onBoard(later), false, 'removed stays removed: the browser\'s copy is not read for this file again');
});

// A space with nothing in it yet (a fresh profile): the board says what to do and opens the setup, and the Add panel does
// not claim everything built in is already on the board.
const emptyOverview = { ...overview(null), space: [], empty: true };
test('Bento empty space: the board says the space is empty and Set up this space opens the setup', { timeout: 60000 }, async (t) => {
  const url = await serve(t);
  const browser = await chromium.launch(); t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  await mount(page, url, { overviews: [emptyOverview], answers: [{ status: 200, body: { action: 'board' } }], setup: true });
  const empty = page.locator('.k9-empty-note');
  await empty.waitFor({ timeout: 5000 });
  assert.match(await empty.innerText(), /^This space is empty\. Set it up from a template or start blank/);
  await empty.getByRole('button', { name: 'Set up this space' }).click();
  assert.equal(await page.evaluate(() => window.setupOpened), 1);
});
test('Bento empty space: Add does not say everything built in is on the board when there is nothing built in', { timeout: 60000 }, async (t) => {
  const url = await serve(t);
  const browser = await chromium.launch(); t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  await mount(page, url, { overviews: [emptyOverview], answers: [{ status: 200, body: { action: 'board' } }] });
  await page.locator('.k9-bar [data-k9="edit"]').click();
  await page.locator('.k9-bar [data-k9="add"]').click();
  const built = page.locator('#k9-add-makunouchi ~ .k9-note');
  await built.waitFor({ timeout: 5000 });
  assert.match(await built.innerText(), /^None in this space yet: built-in widgets come from its sections/);
});

// Folding a section outside Edit layout is a look, not an edit: with File protection on it is kept quietly, never the
// Not saved banner. The next real edit still says it.
const twoSecs = () => ({ active: 'Main', layouts: [{ name: 'Main', items: { 'section:ops': { x: 0, y: 0, w: 12, h: 6 } }, hidden: [], sections: [{ id: 's1', name: 'Top' }] }] });
test('Bento fold outside Edit layout: File protection refusing it shows no Not saved banner', { timeout: 60000 }, async (t) => {
  const url = await serve(t);
  const browser = await chromium.launch(); t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  await mount(page, url, { overviews: [overview(twoSecs())], answers: [{ status: 403, body: { error: 'registry-read-only' } }] });
  await page.locator('[data-sec="main"] [data-k9="fold"]').click();
  await until(page, () => window.sent.length > 0);
  await page.waitForTimeout(800);
  assert.equal((await page.evaluate(() => window.sent)).length, 1, 'the fold was sent');
  assert.doesNotMatch(await note(page).innerText().catch(() => ''), /Not saved/);
  await page.locator('[data-sec="main"] [data-k9="fold"]').click();
  await until(page, () => window.sent.length > 1);
  await page.waitForTimeout(800);
  assert.doesNotMatch(await note(page).innerText().catch(() => ''), /Not saved/, 'not on the second fold either');
});

// Move to section into a section shown Minimal: the tile is drawn Minimal there, not left at Normal's look in a one-row box.
test('Bento Move to section: a tile moved into a Minimal section is drawn Minimal', { timeout: 60000 }, async (t) => {
  const url = await serve(t);
  const browser = await chromium.launch(); t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  await mount(page, url, { overviews: [overview(twoSecs())], store: { 'k9.views.v1.main': JSON.stringify({ Main: { tiles: {}, secs: { s1: 'min' } } }) }, answers: [{ status: 200, body: { action: 'board' } }] });
  for (const href of ['/gs.css', '/k9/k9.css']) await page.addStyleTag({ url: href });
  await page.locator('.k9-bar [data-k9="edit"]').click();
  await page.getByRole('button', { name: 'More for Ops' }).click();
  await page.locator('.k9-menu').getByText('Top', { exact: true }).click();
  const tile = () => page.evaluate(() => { const el = [...document.querySelectorAll('.grid-stack-item')].find((e) => e.gridstackNode?.id === 'section:ops'); return el && { view: el.dataset.view, h: el.gridstackNode.h, min: !!el.querySelector('.k9-min') }; });
  await until(page, () => [...document.querySelectorAll('[data-sec="s1"] .grid-stack-item')].length === 1);
  assert.deepEqual(await tile(), { view: 'min', h: 1, min: true });
});

// A gap in a section stays (the board never moves tiles on its own) until Tidy section packs it.
test('Bento Tidy section: a gap stays until Tidy section packs the section, and the packed spot is saved', { timeout: 60000 }, async (t) => {
  const url = await serve(t);
  const browser = await chromium.launch(); t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const board = twoSecs(); board.layouts[0].items['section:ops'] = { x: 6, y: 0, w: 6, h: 6 };
  await mount(page, url, { overviews: [overview(board)], answers: [{ status: 200, body: { action: 'board' } }] });
  for (const href of ['/gs.css', '/k9/k9.css']) await page.addStyleTag({ url: href });
  const x = () => page.evaluate(() => [...document.querySelectorAll('.grid-stack-item')].find((e) => e.gridstackNode?.id === 'section:ops')?.gridstackNode.x);
  await page.locator('.k9-bar [data-k9="edit"]').click();
  assert.equal(await x(), 6, 'the gap stays: nothing packs on its own');
  const tidy = page.locator('[data-sec="main"] [data-k9="sec-tidy"]');
  assert.equal(await tidy.getAttribute('aria-label'), 'Tidy section: Everything else');
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT tidy-before ' + (await page.locator('#o').screenshot({ type: 'png' })).toString('base64'));
  await tidy.click();
  assert.equal(await x(), 0, 'packed into the gap');
  await until(page, () => window.sent.length > 0);
  assert.equal((await page.evaluate(() => window.sent.at(-1))).board.layouts[0].items['section:ops'].x, 0, 'the packed spot is saved');
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT tidy-after ' + (await page.locator('#o').screenshot({ type: 'png' })).toString('base64'));
  assert.equal(await page.locator('[data-sec="s1"] [data-k9="sec-tidy"]').isDisabled(), false);
});

// A tile put lower down, with empty rows above it, stays there (it used to float up to row 0) until Tidy.
test('Bento rows: a tile placed lower down stays on its row, a removed section\'s tiles go under Everything else in order, Tidy still packs', { timeout: 60000 }, async (t) => {
  const { removeSection } = await import('../apps/web/src/k9/layout.mjs');
  const two = { sections: [{ id: 'main', name: 'E' }, { id: 'a', name: 'A' }, { id: 'b', name: 'B' }], items: { p: { x: 0, y: 0, w: 6, h: 4 }, q: { x: 0, y: 3, w: 6, h: 2, s: 'a' }, r: { x: 6, y: 6, w: 6, h: 2, s: 'a' } } };
  const out = removeSection(two, 'a').items;
  assert.deepEqual([out.q.y, out.r.y, out.q.s, out.r.s], [4, 7, undefined, undefined], 'under Everything else, gap kept, not 500 rows down');
  // A hidden tile keeps its spot in items but is not on the board: the bottom is worked out from the shown tiles only.
  const hid = removeSection({ ...two, items: { ...two.items, z: { x: 0, y: 4, w: 6, h: 9 } }, hidden: ['z'] }, 'a').items;
  assert.deepEqual([hid.q.y, hid.r.y], [4, 7], 'a hidden tile lower down does not push them under an empty band');
  const url = await serve(t);
  const browser = await chromium.launch(); t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const board = twoSecs(); board.layouts[0].items['section:ops'] = { x: 0, y: 6, w: 6, h: 6 };
  await mount(page, url, { overviews: [overview(board)], answers: [{ status: 200, body: { action: 'board' } }] });
  for (const href of ['/gs.css', '/k9/k9.css']) await page.addStyleTag({ url: href });
  const y = () => page.evaluate(() => [...document.querySelectorAll('.grid-stack-item')].find((e) => e.gridstackNode?.id === 'section:ops')?.gridstackNode.y);
  assert.equal(await y(), 6, 'drawn on its own row, not floated up');
  await page.locator('.k9-bar [data-k9="edit"]').click();
  // Dragged further down in Edit layout: it stays where it was dropped.
  await page.evaluate(() => { const el = [...document.querySelectorAll('[data-sec="main"] .grid-stack-item')].find((e) => e.gridstackNode?.id === 'section:ops'); el.gridstackNode.grid.update(el, { y: 9 }); });
  assert.equal(await y(), 9, 'moved down, stays down');
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT rows-stay ' + (await page.locator('#o').screenshot({ type: 'png' })).toString('base64'));
  await until(page, () => window.sent.length > 0);
  assert.equal((await page.evaluate(() => window.sent.at(-1))).board.layouts[0].items['section:ops'].y, 9, 'the lower row is saved');
  await page.locator('[data-sec="main"] [data-k9="sec-tidy"]').click();
  assert.equal(await y(), 0, 'Tidy section still packs it up');
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT rows-tidied ' + (await page.locator('#o').screenshot({ type: 'png' })).toString('base64'));
});

// A board saved by the release before the grid kept rows: a tile moved on a phone, added into a folded section or left by a
// removed section was saved hundreds of rows down for the grid to float up. Drawn now, it goes under its section's tiles.
test('Bento rows: a tile saved far down by the earlier release is drawn under the others, at its own size', { timeout: 60000 }, async (t) => {
  const url = await serve(t);
  const browser = await chromium.launch(); t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const space = ['ops', 'a', 'b'].map((id) => ({ ...section, id, title: id.toUpperCase() }));
  const items = { 'section:ops': { x: 0, y: 0, w: 6, h: 6 }, 'section:a': { x: 6, y: 1000, w: 8, h: 4 }, 'section:b': { x: 0, y: 520, w: 6, h: 3 } };
  await mount(page, url, { overviews: [{ ...overview({ active: 'Main', layouts: [{ name: 'Main', items, hidden: [], sections: [] }] }), space }], answers: [{ status: 200, body: { action: 'board' } }] });
  const node = (key) => page.evaluate((key) => { const n = [...document.querySelectorAll('.grid-stack-item')].find((e) => e.gridstackNode?.id === key)?.gridstackNode; return n && [n.y, n.w, n.h]; }, key);
  assert.deepEqual([await node('section:ops'), await node('section:a'), await node('section:b')], [[0, 6, 6], [6, 8, 4], [10, 6, 3]], 'under the others in order, each at its own size');
});

// A widget new to a board the user arranged (one made by hand, or a built-in added by an update) has no saved spot. Its
// default spot is for an unarranged board: taken here, it would sit on top of the user's tiles and push them down.
test('Bento rows: a widget with no saved spot on an arranged board goes under the others, and moves none of them', { timeout: 60000 }, async (t) => {
  const url = await serve(t);
  const browser = await chromium.launch(); t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const space = ['ops', 'a', 'b'].map((id) => ({ ...section, id, title: id.toUpperCase() }));
  const items = { 'section:a': { x: 0, y: 0, w: 6, h: 4 }, 'section:b': { x: 6, y: 2, w: 6, h: 3 } };
  await mount(page, url, { overviews: [{ ...overview({ active: 'Main', layouts: [{ name: 'Main', items, hidden: [], sections: [] }] }), space }], answers: [{ status: 200, body: { action: 'board' } }] });
  const spots = () => page.evaluate(() => Object.fromEntries([...document.querySelectorAll('.grid-stack-item')].map((e) => e.gridstackNode).map((n) => [n.id, [n.x, n.y]])));
  const before = await spots();
  await page.locator('.k9-bar [data-k9="omakase"]').click();
  await page.locator('[data-k9="omakase-hand"]').click();
  await page.locator('#k9-hand-name').fill('Moon');
  await page.locator('#k9-hand-about').fill('The moon tonight.');
  await page.locator('#k9-hand-html').fill('<p>Full moon</p>');
  await page.locator('[data-k9="hand-form"] [type="submit"]').click();
  await page.locator('.grid-stack-item', { hasText: 'Moon' }).waitFor();
  for (const href of ['/gs.css', '/k9/k9.css']) await page.addStyleTag({ url: href });
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT new-under ' + (await page.locator('#o').screenshot({ type: 'png' })).toString('base64'));
  const after = await spots(), made = Object.keys(after).find((k) => !before[k]);
  for (const k of ['section:a', 'section:b']) assert.deepEqual(after[k], before[k], k + ' (arranged) is not moved by the new widget');
  assert.equal(after[made][1], 5, 'the widget made by hand goes right under the arranged tiles');
  // ponytail: tiles with no saved spot are packed among themselves under the arranged ones, so this one may shift sideways.
  assert.equal(after['section:ops'][1], 5, 'the built-in with no saved spot stays under them too');
  assert.deepEqual(before['section:ops'], [0, 5], 'a built-in with no saved spot goes under the arranged tiles, at the left');
});

// The same, in a section holding a Minimal tile (drawn packed): a save there keeps a never-saved tile's Normal spot, and
// that must be the spot under the arranged tiles, or the tile jumps back on top once the section is all Normal again.
test('Bento rows: a save in a packed section keeps a widget with no saved spot under the arranged tiles', { timeout: 60000 }, async (t) => {
  const url = await serve(t);
  const browser = await chromium.launch(); t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const space = ['ops', 'a', 'b'].map((id) => ({ ...section, id, title: id.toUpperCase() }));
  const items = { 'section:a': { x: 0, y: 0, w: 6, h: 4 }, 'section:b': { x: 6, y: 2, w: 6, h: 3 } };
  const store = { 'k9.views.v1.main': JSON.stringify({ Main: { tiles: { 'section:a': 'min' }, secs: {} } }) };
  await mount(page, url, { overviews: [{ ...overview({ active: 'Main', layouts: [{ name: 'Main', items, hidden: [], sections: [] }] }), space }], store, answers: [{ status: 200, body: { action: 'board' } }] });
  await page.locator('.k9-bar [data-k9="omakase"]').click();
  await page.locator('[data-k9="omakase-hand"]').click();
  await page.locator('#k9-hand-name').fill('Moon');
  await page.locator('#k9-hand-about').fill('The moon tonight.');
  await page.locator('#k9-hand-html').fill('<p>Full moon</p>');
  await page.locator('[data-k9="hand-form"] [type="submit"]').click();
  await page.locator('.grid-stack-item', { hasText: 'Moon' }).waitFor();
  // Hide B and show it again in Edit layout: putting it back saves the whole section.
  await page.getByRole('button', { name: 'Edit layout' }).click();
  await page.locator('.grid-stack-item[gs-id="section:b"] [data-k9="hide"]').click();
  await page.locator('.k9-tray [data-k9="show"]').click();
  await page.locator('.k9-bar [data-k9="done"]').click();
  const saved = await until(page, () => { const it = window.sent.at(-1)?.board.layouts[0].items; return it && Object.keys(it).some((k) => k.includes('moon')) ? it : null; });
  const moon = Object.keys(saved).find((k) => k.includes('moon'));
  for (const k of ['section:a', 'section:b']) assert.deepEqual([saved[k].x, saved[k].y], [items[k].x, items[k].y], k + ' keeps its spot');
  assert.deepEqual([saved['section:ops'].y >= 5, saved[moon].y >= 5], [true, true], 'the tiles never placed are saved under the arranged ones: ' + JSON.stringify(saved));
});

// On the phone the column is P9's own order, never one the user arranged: a hidden tile leaves no hole in it.
test('Bento phone column: hiding a tile closes its gap', { timeout: 60000 }, async (t) => {
  const url = await serve(t);
  const browser = await chromium.launch(); t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 420, height: 900 } });
  const space = ['ops', 'a', 'b'].map((id) => ({ ...section, id, title: id.toUpperCase() }));
  const items = { 'section:ops': { x: 0, y: 0, w: 12, h: 4 }, 'section:a': { x: 0, y: 4, w: 12, h: 4 }, 'section:b': { x: 0, y: 8, w: 12, h: 4 } };
  await mount(page, url, { width: 400, overviews: [{ ...overview({ active: 'Main', layouts: [{ name: 'Main', items, hidden: [], sections: [] }] }), space }], answers: [{ status: 200, body: { action: 'board' } }] });
  await page.locator('.grid-stack-item[gs-id="section:a"] [data-k9="menu"]').click();
  await page.getByRole('menuitem', { name: 'Hide' }).click();
  const gaps = await page.evaluate(() => {
    const ns = [...document.querySelectorAll('.grid-stack-item')].map((e) => e.gridstackNode).filter(Boolean).sort((p, q) => p.y - q.y);
    return ns.map((n, i) => n.y - (i ? ns[i - 1].y + ns[i - 1].h : 0));
  });
  assert.deepEqual(gaps, [0, 0], 'two tiles left, one under the other with no gap');
});

test('Bento Tidy section: a section shown Minimal is already packed, so Tidy says so and saves nothing', { timeout: 60000 }, async (t) => {
  const url = await serve(t);
  const browser = await chromium.launch(); t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const board = twoSecs(); board.layouts[0].items['section:ops'] = { x: 6, y: 0, w: 6, h: 6 };
  await mount(page, url, { overviews: [overview(board)], store: { 'k9.views.v1.main': JSON.stringify({ Main: { tiles: {}, secs: { main: 'min' } } }) }, answers: [{ status: 200, body: { action: 'board' } }] });
  await page.locator('.k9-bar [data-k9="edit"]').click();
  await page.locator('[data-sec="main"] [data-k9="sec-tidy"]').click();
  assert.match(await page.locator('#o [aria-live]').first().textContent(), /already shown packed/);
  await page.waitForTimeout(1500);
  assert.equal((await page.evaluate(() => window.sent)).length, 0, 'nothing saved');
});

// A community widget that comes with P9 says so in the Add panel; Install from Ekiben takes GitHub's copy into the space
// file (pinned), and the panel then says which commit it came from.
test('Bento community widget that comes with P9: the panel says where it came from, and Install from Ekiben pins it', { timeout: 60000 }, async (t) => {
  const url = await serve(t);
  const browser = await chromium.launch(); t.after(() => browser.close());
  const KEY = 'folder:ekiben:tide', one = 'a'.repeat(40);
  const json = JSON.stringify({ name: 'Tide', about: 'High and low tide today', size: { w: 3, h: 2 } });
  const board = { active: 'Main', layouts: [{ name: 'Main', items: { 'section:ops': { x: 0, y: 0, w: 6, h: 4 }, [KEY]: { x: 6, y: 0, w: 3, h: 2 } }, hidden: [], sections: [] }] };
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  await page.goto(url);
  await page.evaluate(async ({ overview, board, cat, widgets }) => {
    const { mountK9 } = await import('/k9/k9.mjs');
    const mem = {};
    window.board = board;
    const storage = { getItem: (k) => (k in mem ? mem[k] : null), setItem: (k, v) => { mem[k] = String(v); }, removeItem: (k) => { delete mem[k]; } };
    const bridge = { mission: async (action, body) => {
      if (action === 'overview') return { status: 200, body: { ...structuredClone(overview), board: structuredClone(window.board) } };
      if (action === 'board') { window.board = structuredClone(body.board); return { status: 200, body: { action: 'board' } }; }
      if (action === 'community') return structuredClone(cat);
      return { status: 404, body: {} };
    } };
    await mountK9(document.getElementById('o'), { GridStack: window.GridStack, bridge, storage, widgets });
  }, { overview: overview(null), board, cat: { status: 200, body: { commit: one, widgets: [{ slug: 'tide', tree: 'b'.repeat(40), json, html: '<p>tide</p>\n' }] } },
    widgets: [{ from: 'tide', json, html: '<p>tide</p>\n', group: 'ekiben' }] });
  await page.locator('.k9-bar [data-k9="edit"]').click();
  await page.locator('.k9-bar [data-k9="add"]').click();
  const item = page.locator(`.k9-add-item[data-key="${KEY}"]`);
  const install = item.getByRole('button', { name: 'Install Tide from Ekiben' });
  await install.waitFor({ timeout: 5000 });
  assert.equal(await item.locator('.k9-add-from').innerText(), 'Comes with P9.');
  await install.click();
  await until(page, () => window.board?.pins?.tide);
  assert.equal(await page.evaluate(() => window.board.pins.tide.commit), one, 'pinned to the commit GitHub gave');
  await item.locator('.k9-add-from').filter({ hasText: 'Installed from Ekiben at aaaaaaa.' }).waitFor({ timeout: 5000 });
  assert.equal(await install.count(), 0, 'installed: no second Install');
  assert.match(await page.evaluate(() => document.querySelector('.k9-sr').textContent), /now uses the copy installed from Ekiben/);
});

// A narrow tile in Edit layout keeps its title readable: the edit buttons take the right of its head, so the icon and the
// about button step aside there (outside Edit layout they stay).
test('Bento Edit layout: a narrow tile\'s title stays readable beside the edit buttons', { timeout: 60000 }, async (t) => {
  const url = await serve(t);
  const browser = await chromium.launch(); t.after(() => browser.close());
  const KEY = 'folder:ekiben:today';
  const json = JSON.stringify({ name: 'Today', about: 'Today\'s date, big and plain', size: { w: 4, h: 3 } });
  const board = { active: 'Main', layouts: [{ name: 'Main', items: { 'section:ops': { x: 0, y: 0, w: 6, h: 4 }, [KEY]: { x: 6, y: 0, w: 4, h: 3 } }, hidden: [], sections: [] }] };
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  await page.goto(url);
  for (const href of ['/gs.css', '/k9/k9.css']) await page.addStyleTag({ url: href });
  await page.evaluate(async ({ overview, board, widgets }) => {
    const { mountK9 } = await import('/k9/k9.mjs');
    const mem = {};
    const storage = { getItem: (k) => (k in mem ? mem[k] : null), setItem: (k, v) => { mem[k] = String(v); }, removeItem: (k) => { delete mem[k]; } };
    const bridge = { mission: async (action) => (action === 'overview' ? { status: 200, body: { ...structuredClone(overview), board: structuredClone(board) } } : { status: 404, body: {} }) };
    await mountK9(document.getElementById('o'), { GridStack: window.GridStack, bridge, storage, widgets });
  }, { overview: overview(null), board, widgets: [{ from: 'today', json, html: '<p>today</p>\n', group: 'ekiben' }] });
  const tile = page.locator('.grid-stack-item').filter({ has: page.locator('.k9-head h2', { hasText: 'Today' }) }).first();
  const h2 = tile.locator('.k9-head h2');
  await h2.waitFor({ timeout: 10000 });
  const wide = () => h2.evaluate((e) => ({ tile: Math.round(e.closest('.grid-stack-item').getBoundingClientRect().width), title: Math.round(e.getBoundingClientRect().width), full: e.scrollWidth }));
  const before = await wide();
  assert.ok(await tile.locator('.k9-icon').isVisible(), 'outside Edit layout the icon is shown');
  await page.locator('.k9-bar [data-k9="edit"]').click();
  await tile.locator('.k9-hide').waitFor();
  const editing = await wide();
  console.log('TITLE_WIDTHS', JSON.stringify({ before, editing }));
  assert.ok(editing.tile < 240, 'the tile is narrow: ' + editing.tile);
  assert.ok(editing.title >= editing.full, 'the whole title shows in Edit layout: ' + JSON.stringify(editing));
  const png = await tile.screenshot();
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT k9-narrow-title ' + png.toString('base64'));
  // Its (i) is hidden there, so the menu's What this tile is for leaves focus on the menu button, and Esc closes the text.
  await tile.locator('[data-k9="menu"]').click();
  await page.getByRole('menuitem', { name: 'What this tile is for' }).click();
  await tile.locator('.k9-about:not([hidden])').waitFor({ timeout: 5000 });
  assert.equal(await page.evaluate(() => document.activeElement?.dataset.k9), 'menu', 'focus is on the tile\'s menu button');
  await page.keyboard.press('Escape');
  await tile.locator('.k9-about[hidden]').waitFor({ state: 'attached', timeout: 5000 });
  // Out of Edit layout the icon is back.
  await page.locator('.k9-bar [data-k9="done"]').click();
  assert.ok(await tile.locator('.k9-icon').isVisible(), 'the icon is back after Edit layout');
});

// On a touch screen the edit buttons are 44px each, so the head keeps more room free for them: the title's box ends
// before the hide button starts, on every tile.
test('Bento Edit layout on touch: the tile head keeps the edit buttons\' room free', { timeout: 60000 }, async (t) => {
  const url = await serve(t);
  const browser = await chromium.launch(); t.after(() => browser.close());
  const KEY = 'folder:ekiben:today';
  const json = JSON.stringify({ name: 'Today', about: 'Today\'s date, big and plain', size: { w: 4, h: 3 } });
  const board = { active: 'Main', layouts: [{ name: 'Main', items: { 'section:ops': { x: 0, y: 0, w: 6, h: 4 }, [KEY]: { x: 6, y: 0, w: 4, h: 3 } }, hidden: [], sections: [] }] };
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, hasTouch: true });
  const page = await ctx.newPage();
  await page.goto(url);
  for (const href of ['/gs.css', '/k9/k9.css']) await page.addStyleTag({ url: href });
  await page.evaluate(async ({ overview, board, widgets }) => {
    const { mountK9 } = await import('/k9/k9.mjs');
    const mem = {};
    const storage = { getItem: (k) => (k in mem ? mem[k] : null), setItem: (k, v) => { mem[k] = String(v); }, removeItem: (k) => { delete mem[k]; } };
    const bridge = { mission: async (action) => (action === 'overview' ? { status: 200, body: { ...structuredClone(overview), board: structuredClone(board) } } : { status: 404, body: {} }) };
    await mountK9(document.getElementById('o'), { GridStack: window.GridStack, bridge, storage, widgets });
  }, { overview: overview(null), board, widgets: [{ from: 'today', json, html: '<p>today</p>\n', group: 'ekiben' }] });
  assert.ok(await page.evaluate(() => matchMedia('(pointer: coarse)').matches), 'a touch screen');
  await page.locator('.k9-bar [data-k9="edit"]').click();
  await page.locator('.k9-hide').first().waitFor();
  const gaps = await page.evaluate(() => [...document.querySelectorAll('.grid-stack-item')].filter(i => i.querySelector('.k9-head') && i.querySelector('.k9-hide')).map((i) => {
    const head = i.querySelector('.k9-head'), r = head.getBoundingClientRect(), pad = parseFloat(getComputedStyle(head).paddingRight);
    return { title: head.querySelector('h2')?.textContent, gap: Math.round(i.querySelector('.k9-hide').getBoundingClientRect().left - (r.right - pad)) };
  }));
  console.log('EDIT_GAPS', JSON.stringify(gaps));
  assert.ok(gaps.length >= 2, 'both tiles measured: ' + JSON.stringify(gaps));
  for (const g of gaps) assert.ok(g.gap >= 0, 'the head\'s content ends before the hide button: ' + JSON.stringify(g));
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT k9-touch-edit ' + (await page.screenshot()).toString('base64'));
});

// Edit layout, on a mouse and on a touch screen: a Minimal tile's line ends before its two buttons (they show at once
// there), and on touch a tile just over the desktop's 300px cutoff still shows its whole title.
test('Bento Edit layout: a Minimal tile\'s line ends before its buttons, and a touch tile over 300px keeps its title', { timeout: 60000 }, async (t) => {
  const url = await serve(t);
  const browser = await chromium.launch(); t.after(() => browser.close());
  const KEY = 'folder:ekiben:today';
  const json = JSON.stringify({ name: 'Release notes today', about: 'What shipped today', size: { w: 7, h: 3 } });
  const board = { active: 'Main', layouts: [{ name: 'Main', items: { 'section:ops': { x: 0, y: 0, w: 12, h: 1 }, [KEY]: { x: 12, y: 0, w: 7, h: 3 } }, hidden: [], sections: [] }] };
  for (const touch of [false, true]) {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, hasTouch: touch });
    const page = await ctx.newPage();
    await page.goto(url);
    for (const href of ['/gs.css', '/k9/k9.css']) await page.addStyleTag({ url: href });
    await page.evaluate(async ({ overview, board, widgets }) => {
      const { mountK9 } = await import('/k9/k9.mjs');
      const mem = { 'k9.views.v1.main': JSON.stringify({ Main: { tiles: { 'section:ops': 'min' }, secs: {} } }) };
      const storage = { getItem: (k) => (k in mem ? mem[k] : null), setItem: (k, v) => { mem[k] = String(v); }, removeItem: (k) => { delete mem[k]; } };
      const bridge = { mission: async (action) => (action === 'overview' ? { status: 200, body: { ...structuredClone(overview), board: structuredClone(board) } } : { status: 404, body: {} }) };
      await mountK9(document.getElementById('o'), { GridStack: window.GridStack, bridge, storage, widgets });
    }, { overview: overview(null), board, widgets: [{ from: 'today', json, html: '<p>today</p>\n', group: 'ekiben' }] });
    assert.equal(await page.evaluate(() => matchMedia('(pointer: coarse)').matches), touch, 'touch: ' + touch);
    await page.locator('.k9-min').first().waitFor({ timeout: 10000 });
    await page.locator('.k9-bar [data-k9="edit"]').click();
    await page.locator('.k9-hide').first().waitFor();
    const got = await page.evaluate(() => {
      const min = document.querySelector('.grid-stack-item[data-view="min"]'), line = min.querySelector('.k9-min').getBoundingClientRect();
      const left = Math.min(...[...min.querySelectorAll('.k9-hide, .k9-more')].map((b) => b.getBoundingClientRect().left));
      const h2 = [...document.querySelectorAll('.k9-head h2')].find((e) => e.textContent === 'Release notes today');
      return { gap: Math.round(left - line.right), tile: (() => { const c = h2.closest('.grid-stack-item-content'), st = getComputedStyle(c); return Math.round(c.clientWidth - parseFloat(st.paddingLeft) - parseFloat(st.paddingRight)); })(), title: Math.round(h2.getBoundingClientRect().width), full: h2.scrollWidth };
    });
    console.log('MIN_EDIT', touch, JSON.stringify(got));
    assert.ok(got.gap >= 0, 'the Minimal line ends before its buttons: ' + JSON.stringify(got));
    if (touch) {
      assert.ok(got.tile > 300 && got.tile <= 340, 'a tile just over the desktop cutoff (its content box, as the container query reads it): ' + got.tile);
      assert.ok(got.title >= got.full, 'the whole title shows: ' + JSON.stringify(got));
    }
    if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT k9-min-edit-' + (touch ? 'touch' : 'mouse') + ' ' + (await page.screenshot({ clip: { x: 0, y: 0, width: 1280, height: 260 } })).toString('base64'));
    await ctx.close();
  }
});

// The phone column: a Normal tile is as tall as its content, shorter than its desktop size too (Clock stood tall and empty).
test('Bento phone column: a short tile takes its content height, not the taller desktop size', { timeout: 60000 }, async (t) => {
  const url = await serve(t);
  const browser = await chromium.launch(); t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  const board = { active: 'Main', layouts: [{ name: 'Main', items: { 'section:ops': { x: 0, y: 0, w: 12, h: 10 } }, hidden: [], sections: [] }] };
  await mount(page, url, { overviews: [overview(board)], answers: [{ status: 200, body: { action: 'board' } }], width: 360,
    styles: ['/gs.css', '/k9/k9.css'] }); // before the board, as in the app: a tile is measured as the board is laid out
  await until(page, () => { const el = [...document.querySelectorAll('.grid-stack-item')].find((e) => e.gridstackNode?.id === 'section:ops'); return el && el.gridstackNode.grid.getColumn() === 1 && el.gridstackNode.h < 10; });
  await page.waitForTimeout(500);
  const got = await page.evaluate(() => {
    const el = [...document.querySelectorAll('.grid-stack-item')].find((e) => e.gridstackNode?.id === 'section:ops'), box = el.querySelector('.grid-stack-item-content'), was = box.style.cssText;
    box.style.height = 'auto'; box.style.bottom = 'auto';
    const px = box.offsetHeight; box.style.cssText = was;
    return { cols: el.gridstackNode.grid.getColumn(), h: el.gridstackNode.h, rows: Math.ceil((px + 10) / el.gridstackNode.grid.getCellHeight()) };
  });
  assert.equal(got.cols, 1, 'the phone column');
  assert.equal(got.h, got.rows, 'as tall as its content, not the phone\'s default size for it');
});

// This browser's pins from before the file kept them: one the file's board no longer places was removed there and stays
// removed; a merge too big for the space file keeps the file's own pins only. A file that already holds views marks this
// browser's views as moved at once, so a later file of the space never takes them by mistake.
test('Bento browser pins: a widget removed in the file stays removed, and a merge too big for the file keeps the file\'s pins', { timeout: 60000 }, async (t) => {
  const url = await serve(t);
  const browser = await chromium.launch(); t.after(() => browser.close());
  const json = JSON.stringify({ name: 'Tide', about: 'High and low tide today', size: { w: 3, h: 2 } });
  const mine = { tide: { commit: 'a'.repeat(40), tree: 'b'.repeat(40), json, html: '<p>tide</p>' } };
  const drawn = (page) => page.evaluate(() => [...document.querySelectorAll('.grid-stack-item')].map((e) => e.gridstackNode?.id));
  let page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  await mount(page, url, { overviews: [overview({ ...layout(12), pins: {} })], store: { 'k9.community.v1': JSON.stringify(mine) }, answers: [{ status: 200, body: { action: 'board' } }] });
  assert.deepEqual(await drawn(page), ['section:ops'], 'removed in the file: not drawn from this browser');
  await resize(page, 10);
  await until(page, () => window.sent.length > 0);
  assert.deepEqual(await page.evaluate(() => window.sent[0].board.pins), {}, 'nor written back by the next save');
  await page.close();
  // Too big: this browser's copy plus the file's would pass the file's limit, so only the file's pins are kept.
  const big = { tide: { ...mine.tide, html: '<p>' + 'x'.repeat(PINS_BYTES + 1) + '</p>' } };
  const placedTide = { ...layout(12), layouts: [{ ...layout(12).layouts[0], items: { ...layout(12).layouts[0].items, 'folder:ekiben:tide': { x: 0, y: 6, w: 3, h: 2 } } }], pins: {} };
  page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  await mount(page, url, { overviews: [overview(placedTide)], store: { 'k9.community.v1': JSON.stringify(big) }, answers: [{ status: 200, body: { action: 'board' } }] });
  await resize(page, 10);
  await until(page, () => window.sent.length > 0);
  assert.deepEqual(await page.evaluate(() => window.sent[0].board.pins), {}, 'the save keeps the file\'s pins, never a set the file refuses');
});
test('Bento views: a file that already holds views marks this browser\'s views as moved when the board loads', { timeout: 60000 }, async (t) => {
  const url = await serve(t);
  const browser = await chromium.launch(); t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  await mount(page, url, { overviews: [overview({ ...layout(12), layouts: [{ ...layout(12).layouts[0], views: { tiles: { 'section:ops': 'exp' } } }] })], store: mineViews, answers: [{ status: 200, body: { action: 'board' } }] });
  await page.waitForTimeout(500);
  assert.deepEqual(await page.evaluate(() => Object.keys(window.mem).filter((k) => k.startsWith('k9.views.moved.v1.')).map((k) => window.mem[k])), ['1'], 'marked with no save');
  assert.equal((await page.evaluate(() => window.sent)).length, 0, 'and nothing sent');
  // The file's views win over this browser's different ones: the file's Expanded is drawn, never this browser's Minimal.
  assert.equal(await page.evaluate(() => [...document.querySelectorAll('.grid-stack-item')].find((e) => e.gridstackNode?.id === 'section:ops')?.dataset.view), 'exp');
});

// "Set up this space" in the real app: P9 has no setup screen for a space, so the button says where a space is set up,
// in its place, and keyboard focus moves to those words.
test('Bento empty space in P9: Set up this space says where a space is set up', { timeout: 120000 }, async (t) => {
  const instance = await daemon(t);
  const win = await bentoApp(instance);
  await bentoButton(win).click();
  const setUp = win.locator('.k9-empty-note').getByRole('button', { name: 'Set up this space' });
  await setUp.click({ timeout: 20000 });
  const said = "Pick this space's files in Settings, on the Bento page, or ask a chat to build it with the P9 tools.";
  await win.locator('.k9-empty-note').filter({ hasText: said }).waitFor({ timeout: 5000 });
  assert.equal(await setUp.count(), 0, 'the words take the button\'s place');
  assert.equal(await win.evaluate(() => document.activeElement?.textContent), said, 'keyboard focus moves to the words, not the page');
});

// A quiet save (a fold) in flight when an Edit layout change is made: File protection refusing the fold says Not saved,
// since the change made meanwhile is not saved either.
test('Bento save: an edit made while a fold is being saved gets the Not saved note when File protection refuses', { timeout: 60000 }, async (t) => {
  const url = await serve(t);
  const browser = await chromium.launch(); t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  await mount(page, url, { overviews: [overview(twoSecs())], answers: [{ hold: { status: 403, body: { error: 'registry-read-only' } } }] });
  await page.locator('[data-sec="main"] [data-k9="fold"]').click();
  await until(page, () => window.sent.length > 0 && !!window.release);
  await page.locator('[data-sec="main"] [data-k9="fold"]').click(); // open again, so the tile is there to resize
  await page.locator('.k9-bar [data-k9="edit"]').click();
  await resize(page, 10);
  await page.waitForTimeout(1500); // the edit's save timer fires while the fold's save is still out
  await page.evaluate(() => window.release());
  await note(page).filter({ hasText: /Not saved/ }).waitFor({ timeout: 5000 });
});

// The phone column, out of sight: a tile whose content changes while Bento is not shown keeps its height (it measured 0
// there and dropped to one row).
test('Bento phone column: a tile changed while the board is hidden keeps its height', { timeout: 60000 }, async (t) => {
  const url = await serve(t);
  const browser = await chromium.launch(); t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  const board = { active: 'Main', layouts: [{ name: 'Main', items: { 'section:ops': { x: 0, y: 0, w: 12, h: 10 } }, hidden: [], sections: [] }] };
  await mount(page, url, { overviews: [overview(board)], answers: [{ status: 200, body: { action: 'board' } }], width: 360 });
  for (const href of ['/gs.css', '/k9/k9.css']) await page.addStyleTag({ url: href });
  const h = () => page.evaluate(() => [...document.querySelectorAll('.grid-stack-item')].find((e) => e.gridstackNode?.id === 'section:ops')?.gridstackNode.h);
  await until(page, () => { const el = [...document.querySelectorAll('.grid-stack-item')].find((e) => e.gridstackNode?.id === 'section:ops'); return el && el.gridstackNode.grid.getColumn() === 1 && el.gridstackNode.h < 10; });
  await page.waitForTimeout(500);
  const was = await h();
  assert.ok(was > 1, 'a two-line section is more than one row: ' + was);
  await page.evaluate(() => {
    const el = [...document.querySelectorAll('.grid-stack-item')].find((e) => e.gridstackNode?.id === 'section:ops');
    document.getElementById('o').style.display = 'none';
    el.querySelector('.grid-stack-item-content').append(document.createElement('span'));
  });
  await page.waitForTimeout(600);
  assert.equal(await h(), was, 'out of sight: nothing to measure, the height stays');
});

// The legacy import: this browser's earlier layouts placing a widget only this browser kept bring that widget along.
test('Bento legacy import: this browser\'s layouts bring this browser\'s widgets they place, into the file\'s pins', { timeout: 60000 }, async (t) => {
  const url = await serve(t);
  const browser = await chromium.launch(); t.after(() => browser.close());
  const json = JSON.stringify({ name: 'Tide', about: 'High and low tide today', size: { w: 3, h: 2 } });
  const mine = { tide: { commit: 'a'.repeat(40), tree: 'b'.repeat(40), json, html: '<p>tide</p>' } };
  const old = layout(18); old.layouts[0].items['folder:ekiben:tide'] = { x: 0, y: 6, w: 3, h: 2 };
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  await mount(page, url, { overviews: [overview(layout(24))], store: { 'k9.layouts.v3.main': JSON.stringify(old), 'k9.community.v1': JSON.stringify(mine) }, answers: [{ status: 200, body: { action: 'board' } }] });
  await note(page).getByRole('button', { name: 'Replace the file’s layouts' }).click({ timeout: 5000 });
  await until(page, () => window.sent.length > 0);
  assert.deepEqual(Object.keys(await page.evaluate(() => window.sent[0].board.pins ?? {})), ['tide'], 'the widget goes into the file with the layout placing it');
  assert.equal(await until(page, () => [...document.querySelectorAll('.grid-stack-item')].some((e) => e.gridstackNode?.id === 'folder:ekiben:tide')), true, 'and is drawn');
});

// The same import when this browser's widgets would be too big for the space file: they stay out, and it is said.
test('Bento legacy import: this browser\'s widgets too big for the space file stay out, and it is said', { timeout: 60000 }, async (t) => {
  const url = await serve(t);
  const browser = await chromium.launch(); t.after(() => browser.close());
  const json = JSON.stringify({ name: 'Tide', about: 'High and low tide today', size: { w: 3, h: 2 } });
  const mine = { tide: { commit: 'a'.repeat(40), tree: 'b'.repeat(40), json, html: '<p>' + 'x'.repeat(1100000) + '</p>' } };
  const old = layout(18); old.layouts[0].items['folder:ekiben:tide'] = { x: 0, y: 6, w: 3, h: 2 };
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  await mount(page, url, { overviews: [overview(layout(24))], store: { 'k9.layouts.v3.main': JSON.stringify(old), 'k9.community.v1': JSON.stringify(mine) }, answers: [{ status: 200, body: { action: 'board' } }] });
  await note(page).getByRole('button', { name: 'Replace the file’s layouts' }).click({ timeout: 5000 });
  await until(page, () => window.sent.length > 0);
  assert.deepEqual(Object.keys(await page.evaluate(() => window.sent[0].board.pins ?? {})), [], 'no pins over the limit');
  assert.match(await page.evaluate(() => document.querySelector('.k9-sr').textContent), /too big for the space file/);
});

// Install from Ekiben then Remove, on a widget that comes with P9: the tile stays where it was, on P9's own copy.
test('Bento community widget that comes with P9: Remove after Install keeps its spot, on the copy that comes with P9', { timeout: 60000 }, async (t) => {
  const url = await serve(t);
  const browser = await chromium.launch(); t.after(() => browser.close());
  const KEY = 'folder:ekiben:tide', one = 'a'.repeat(40);
  const json = JSON.stringify({ name: 'Tide', about: 'High and low tide today', size: { w: 3, h: 2 } });
  const board = { active: 'Main', layouts: [{ name: 'Main', items: { 'section:ops': { x: 0, y: 0, w: 6, h: 4 }, [KEY]: { x: 6, y: 0, w: 3, h: 2 } }, hidden: [], sections: [] }] };
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  await page.goto(url);
  await page.evaluate(async ({ overview, board, cat, widgets }) => {
    const { mountK9 } = await import('/k9/k9.mjs');
    const mem = {};
    window.board = board;
    const storage = { getItem: (k) => (k in mem ? mem[k] : null), setItem: (k, v) => { mem[k] = String(v); }, removeItem: (k) => { delete mem[k]; } };
    const bridge = { mission: async (action, body) => {
      if (action === 'overview') return { status: 200, body: { ...structuredClone(overview), board: structuredClone(window.board) } };
      if (action === 'board') { window.board = structuredClone(body.board); return { status: 200, body: { action: 'board' } }; }
      if (action === 'community') return structuredClone(cat);
      return { status: 404, body: {} };
    } };
    await mountK9(document.getElementById('o'), { GridStack: window.GridStack, bridge, storage, widgets });
  }, { overview: overview(null), board, cat: { status: 200, body: { commit: one, widgets: [{ slug: 'tide', tree: 'b'.repeat(40), json, html: '<p>tide</p>\n' }] } },
    widgets: [{ from: 'tide', json, html: '<p>tide</p>\n', group: 'ekiben' }] });
  await page.locator('.k9-bar [data-k9="edit"]').click();
  await page.locator('.k9-bar [data-k9="add"]').click();
  const item = page.locator(`.k9-add-item[data-key="${KEY}"]`);
  await item.getByRole('button', { name: 'Install Tide from Ekiben' }).click({ timeout: 5000 });
  await until(page, () => window.board?.pins?.tide);
  await item.getByRole('button', { name: 'Remove Tide' }).click({ timeout: 5000 });
  await until(page, () => !window.board?.pins?.tide);
  assert.deepEqual(await page.evaluate((k) => window.board.layouts[0].items[k], KEY), { x: 6, y: 0, w: 3, h: 2 }, 'its spot is kept');
  assert.equal(await until(page, () => [...document.querySelectorAll('.grid-stack-item')].some((e) => e.gridstackNode?.id === 'folder:ekiben:tide')), true, 'and it is drawn');
  assert.match(await page.evaluate(() => document.querySelector('.k9-sr').textContent), /uses the copy that comes with P9 again/);
});

// Remove on an installed copy that does not load, of a widget that comes with P9: it says P9's own copy is back.
test('Bento community widget that comes with P9: Remove on a copy that does not load says P9\'s own copy is back', { timeout: 60000 }, async (t) => {
  const url = await serve(t);
  const browser = await chromium.launch(); t.after(() => browser.close());
  const KEY = 'folder:ekiben:tide', good = JSON.stringify({ name: 'Tide', about: 'High and low tide today', size: { w: 3, h: 2 } });
  const board = { active: 'Main', layouts: [{ name: 'Main', items: { 'section:ops': { x: 0, y: 0, w: 6, h: 4 }, [KEY]: { x: 6, y: 0, w: 3, h: 2 } }, hidden: [], sections: [] }],
    pins: { tide: { commit: 'a'.repeat(40), tree: 'b'.repeat(40), json: JSON.stringify({ name: 'Tide' }), html: '<p>tide</p>' } } };
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  await page.goto(url);
  await page.evaluate(async ({ overview, board, widgets }) => {
    const { mountK9 } = await import('/k9/k9.mjs');
    const mem = {};
    window.board = board;
    const storage = { getItem: (k) => (k in mem ? mem[k] : null), setItem: (k, v) => { mem[k] = String(v); }, removeItem: (k) => { delete mem[k]; } };
    const bridge = { mission: async (action, body) => {
      if (action === 'overview') return { status: 200, body: { ...structuredClone(overview), board: structuredClone(window.board) } };
      if (action === 'board') { window.board = structuredClone(body.board); return { status: 200, body: { action: 'board' } }; }
      return { status: 404, body: {} };
    } };
    await mountK9(document.getElementById('o'), { GridStack: window.GridStack, bridge, storage, widgets });
  }, { overview: overview(null), board, widgets: [{ from: 'tide', json: good, html: '<p>tide</p>\n', group: 'ekiben' }] });
  await page.locator('.k9-bar [data-k9="edit"]').click();
  await page.locator('.k9-bar [data-k9="add"]').click();
  await page.getByRole('button', { name: 'Remove tide', exact: true }).click({ timeout: 5000 });
  await until(page, () => !window.board?.pins?.tide);
  assert.deepEqual(await page.evaluate((k) => window.board.layouts[0].items[k], KEY), { x: 6, y: 0, w: 3, h: 2 }, 'its spot is kept');
  assert.match(await page.evaluate(() => document.querySelector('.k9-sr').textContent), /uses the copy that comes with P9 again/);
});

// A board using a widget's built-in copy, after that widget leaves the built-in list (never installed): the tile's spot
// stays, the bar says the widget is not installed, and its button opens + Add, where it installs from GitHub.
test('Bento: a tile whose widget left the built-in list keeps its spot and offers Install from Ekiben; one Ekiben lacks offers Remove tile', { timeout: 60000 }, async (t) => {
  const url = await serve(t);
  const browser = await chromium.launch(); t.after(() => browser.close());
  const KEY = 'folder:ekiben:moon';
  // sun is listed by Community but its files did not load: Try again may bring it, so it gets no Remove tile row.
  const SUN = 'folder:ekiben:sun';
  const board = { active: 'Main', layouts: [{ name: 'Main', items: { 'section:ops': { x: 0, y: 0, w: 6, h: 4 }, [KEY]: { x: 6, y: 0, w: 3, h: 2 }, [SUN]: { x: 9, y: 0, w: 3, h: 2 } }, hidden: [], sections: [], views: { tiles: { [KEY]: 'min' }, mins: { [KEY]: { w: 6 } } } }] };
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  await page.goto(url);
  await page.evaluate(async ({ overview, board }) => {
    const { mountK9 } = await import('/k9/k9.mjs');
    const mem = {};
    window.board = board;
    const storage = { getItem: (k) => (k in mem ? mem[k] : null), setItem: (k, v) => { mem[k] = String(v); }, removeItem: (k) => { delete mem[k]; } };
    const bridge = { mission: async (action, body) => {
      if (action === 'overview') return { status: 200, body: { ...structuredClone(overview), board: structuredClone(window.board) } };
      if (action === 'board') { window.board = structuredClone(body.board); return { status: 200, body: { action: 'board' } }; }
      // Community lists tide but not moon; it answers after a moment, once + Add has focus.
      if (action === 'community') { await new Promise((r) => setTimeout(r, 400)); return { status: 200, body: { commit: 'a'.repeat(40), widgets: [{ slug: 'tide', tree: 'b'.repeat(40), json: JSON.stringify({ name: 'Tide', size: { w: 3, h: 2 } }), html: '<p>tide</p>' }, { slug: 'sun', tree: 'c'.repeat(40), error: 'its files did not load' }] } }; }
      return { status: 404, body: {} };
    } };
    await mountK9(document.getElementById('o'), { GridStack: window.GridStack, bridge, storage, widgets: [] });
  }, { overview: overview(null), board });
  const lost = page.locator('.k9-bar [data-k9-lost]');
  await lost.waitFor({ timeout: 10000 });
  assert.match(await lost.innerText(), /moon, sun are not installed\. Install from Ekiben/);
  await page.locator('.k9-bar [data-k9="lost"]').click();
  await page.locator('#k9-add-title').waitFor({ timeout: 5000 });
  assert.equal(await page.locator('.k9-bar [data-k9="done"]').count(), 1, 'it opened Edit layout with + Add');
  assert.deepEqual(await page.evaluate((k) => window.board.layouts[0].items[k], KEY), { x: 6, y: 0, w: 3, h: 2 }, 'its spot is kept');
  // Community has no moon: + Add says so and offers Remove tile, and the catalog's redraw keeps focus in the panel.
  const stray = page.locator(`.k9-add-item[data-key="${KEY}"]`);
  await stray.waitFor({ timeout: 5000 });
  assert.match(await stray.innerText(), /Ekiben has no copy of this widget to install/);
  assert.equal(await page.locator(`.k9-add-item[data-key="${SUN}"]`).count(), 0, 'sun is listed, so it is not offered for removal');
  for (const href of ['/gs.css', '/k9/k9.css']) await page.addStyleTag({ url: href });
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT k9-stray ' + (await stray.screenshot()).toString('base64'));
  assert.equal(await page.evaluate(() => document.activeElement?.closest('.k9-add-top') ? document.activeElement.dataset.k9 : document.activeElement?.tagName), 'add', 'focus is on the panel\'s Close, not the page');
  await stray.getByRole('button', { name: 'Remove the moon tile' }).click();
  assert.ok(await until(page, (k) => !(k in window.board.layouts[0].items), KEY), 'the board saved without the tile');
  assert.deepEqual(await page.evaluate((k) => [k in (window.board.layouts[0].views?.tiles ?? {}), k in (window.board.layouts[0].views?.mins ?? {})], KEY), [false, false], 'nor its view');
  assert.ok(await page.evaluate((k) => k in window.board.layouts[0].items, SUN), 'sun keeps its spot');
  assert.equal(await stray.count(), 0, 'its row is gone');
  assert.equal(await page.evaluate(() => document.activeElement?.dataset.k9), 'add', 'focus stays in the panel');
  assert.match(await page.evaluate(() => document.querySelector('.k9-sr').textContent), /Removed the moon tile/);
});

// A community widget that does not come with P9 (and one in community/widgets that is not on the built-in list), added from the catalog in the real app: the daemon reads a loopback
// stand-in for GitHub (P9_GITHUB_API), so nothing leaves the machine. Added, it says it is installed at that commit and
// has Remove; the space file holds the copy, and a reload draws the same.
test('Bento in P9: a community widget that does not come with P9, added from the catalog, shows installed and stays after a reload', { timeout: 120000 }, async (t) => {
  const SLUG = 'tide-fixture', KEY = 'folder:ekiben:' + SLUG, commit = 'a'.repeat(40), tree = 'b'.repeat(40);
  assert.equal(await readdir(path.join(root, 'community/widgets', SLUG)).catch(() => null), null, 'the fixture is not one that comes with P9');
  const gh = createServer((req, res) => {
    const send = (body) => { res.writeHead(200); res.end(typeof body === 'string' ? body : JSON.stringify(body)); };
    if (req.url.endsWith('/git/ref/heads/main')) return send({ object: { sha: commit } });
    if (req.url.endsWith('/contents/community/widgets?ref=' + commit)) return send([SLUG, 'today'].map((name) => ({ name, type: 'dir', sha: tree })));
    if (req.url.endsWith(`/${commit}/community/widgets/today/widget.json`)) return send(JSON.stringify({ name: 'Today', about: 'Today\'s date' }));
    if (req.url.endsWith(`/${commit}/community/widgets/today/card.html`)) return send('<p>today</p>');
    if (req.url.endsWith(`/${commit}/community/widgets/${SLUG}/widget.json`)) return send(JSON.stringify({ name: 'Tide', about: 'High and low tide today', size: { w: 3, h: 2 } }));
    if (req.url.endsWith(`/${commit}/community/widgets/${SLUG}/card.html`)) return send('<p>tide</p>');
    res.writeHead(404); res.end('{}');
  });
  await new Promise((resolve) => gh.listen(0, '127.0.0.1', resolve));
  t.after(() => gh.close());
  const spaceFile = (dir) => path.join(dir, 'p9/mission-space.json');
  const instance = await daemon(t, undefined, false, async ({ directory, workspace }) => {
    await mkdir(path.join(workspace, 'p9'));
    await writeFile(spaceFile(workspace), JSON.stringify({ sections: [{ title: 'Ops', text: 'A note.' }] }));
    await writeFile(path.join(directory, 'settings.json'), JSON.stringify({ space: 'p9/mission-space.json' }));
    return { args: ['--settings', path.join(directory, 'settings.json')], env: { P9_GITHUB_API: 'http://127.0.0.1:' + gh.address().port } };
  });
  const win = await bentoApp(instance);
  const item = win.locator(`.k9-add-item[data-key="${KEY}"]`);
  const openAdd = async () => {
    await bentoButton(win).click();
    await win.locator('.k9-bar [data-k9="edit"]').click({ timeout: 20000 });
    await win.locator('.k9-bar [data-k9="add"]').click();
    await item.waitFor({ timeout: 15000 });
  };
  await openAdd();
  assert.equal(await item.locator('.k9-add-from').count(), 0, 'listed, not installed yet: it does not say installed');
  // today is a folder in community/widgets but not on the built-in list: the build leaves it out, so it is GitHub's to add.
  const today = win.locator('.k9-add-item[data-key="folder:ekiben:today"]');
  assert.deepEqual([await today.count(), await today.locator('.k9-add-from').count(), await today.getByRole('button', { name: 'Add Today' }).count()], [1, 0, 1], 'not on the built-in list: listed from GitHub with Add, never "Comes with P9."');
  assert.equal(await item.getByRole('button', { name: 'Remove Tide' }).count(), 0, 'listed, not installed yet: no Remove');
  await item.getByRole('button', { name: 'Add Tide' }).click();
  // File protection is on by default: added, the copy is not in the space file until the user saves by hand.
  const from = item.locator('.k9-add-from');
  await from.filter({ hasText: 'Installed from Ekiben at aaaaaaa. Not saved yet.' }).waitFor({ timeout: 10000 });
  await win.locator('.k9-board-note').getByRole('button', { name: 'Save to space file' }).click({ timeout: 10000 });
  const pinned = from.filter({ hasText: /^Installed from Ekiben at aaaaaaa\.$/ });
  await pinned.waitFor({ timeout: 10000 });
  assert.equal(await item.getByRole('button', { name: 'Remove Tide' }).count(), 1, 'installed: Remove');
  let kept = null;
  for (let n = 0; n < 50 && !kept; n++) { kept = JSON.parse(await readFile(spaceFile(instance.workspace), 'utf8')).board?.pins?.[SLUG] ?? null; if (!kept) await new Promise((r) => setTimeout(r, 200)); }
  assert.deepEqual([kept?.commit, kept?.tree, kept?.html], [commit, tree, '<p>tide</p>'], 'the space file keeps the copy at that commit');

  await win.reload();
  await openAdd();
  await pinned.waitFor({ timeout: 10000 });
  assert.equal(await win.evaluate((key) => [...document.querySelectorAll('.grid-stack-item')].some((e) => e.gridstackNode?.id === key), KEY), true, 'on the board after a reload');

  // Remove, from the open Add widget list: the tile goes and the list stays open, with Tide back to Add.
  await item.getByRole('button', { name: 'Remove Tide' }).click();
  await item.getByRole('button', { name: 'Add Tide' }).waitFor({ timeout: 10000 });
  assert.equal(await win.evaluate(() => document.activeElement?.dataset.k9 === 'add' && document.activeElement.textContent.trim()), 'Close', 'focus is on the open list\'s Close, not lost');
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT tide-removed ' + (await win.screenshot({ type: 'png' })).toString('base64'));
  assert.equal(await win.evaluate((key) => [...document.querySelectorAll('.grid-stack-item')].some((e) => e.gridstackNode?.id === key), KEY), false, 'off the board after Remove');
});

// Waiting on you: Save only saves (an answer given from inside a chat goes to that chat alone); Save and start a
// chat, beside it, starts the chat through the host's startChat (P9's New chat, with the saved New chats defaults), as
// Omakase does, not with the bridge's bare create.
test('Waiting on you: Save starts no chat; Save and start a chat starts one through the host\'s startChat', { timeout: 60000 }, async (t) => {
  const url = await serve(t);
  const browser = await chromium.launch(); t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  await page.goto(url);
  await page.evaluate(async () => {
    const { mountK9 } = await import('/k9/k9.mjs');
    const wait = { id: 'w', title: 'Waiting on you', text: '', logs: [], folders: [], refs: [], widget: 'waiting' };
    const item = { name: 'trip.md', hash: 'h1', content: 'Project: Trip\nWritten: 2026-12-14\n\nQ. Book the train?\nA.\n' };
    const home = { name: 'home-gutters.md', hash: 'h2', content: 'Written: 2026-12-14\n\nQ. Clean the gutters Saturday?\nA.\n' };
    const board = { active: 'Main', layouts: [{ name: 'Main', items: { 'p9:waiting': { x: 0, y: 0, w: 6, h: 4 } }, hidden: [], sections: [] }] };
    const ov = { space: [wait], scripts: [], apps: [], pages: [], queue: [item, home], invalid: [], spaces: [], spaceName: null, board, waiting: '_waiting', icmFiles: false, primary: null };
    window.calls = []; window.started = [];
    const bridge = { mission: async (action, body) => { window.calls.push(action); return action === 'overview' ? { status: 200, body: structuredClone(ov) } : action === 'answer' ? { status: 200, body: {} } : { status: 404, body: {} }; },
      chat: async (action) => { window.calls.push('chat:' + action); return action === 'setup' ? { status: 200, body: { workspace: '/w', writable: true, claude: true, codex: false, agy: false, claudeCli: true, codexCli: false, agyCli: false, tmux: null, found: {} } } : action === 'agents' ? { status: 200, body: { agents: [{ id: 'claude', name: 'Claude', modes: [{ name: 'Default', tier: 1 }, { name: 'Bypass permissions', tier: 4 }] }] } } : { status: 500, body: {} }; } };
    const mem = {}, storage = { getItem: (k) => mem[k] ?? null, setItem: (k, v) => { mem[k] = String(v); }, removeItem: (k) => { delete mem[k]; } };
    const startChat = async (ask) => { window.started.push(ask); return { how: 'sent', chat: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee' }; };
    await mountK9(document.getElementById('o'), { GridStack: window.GridStack, bridge, storage, startChat, openChat: () => {} });
  });
  await page.addStyleTag({ url: '/k9/k9.css' });
  await page.locator('[data-k9w="open"][data-p="trip"]').click();
  await page.locator('[data-q="trip.md"] textarea').fill('Yes, the 9:10');
  assert.equal(await page.locator('.k9-side [type="checkbox"], .k9-side [type="radio"]').count(), 0, 'no switch to remember');
  assert.deepEqual(await page.locator('.k9-side-save button').allInnerTexts(), ['Save', 'Save and start a chat'], 'the two, side by side');
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT waiting-save-buttons ' + (await page.locator('.k9-side').screenshot({ type: 'png' })).toString('base64'));
  await page.locator('[data-k9w="save"]').click();
  await page.getByText('Saved 1 answer for trip.').waitFor({ timeout: 5000 });
  assert.equal(await page.evaluate(() => window.started.length), 0, 'Save starts no chat');
  assert.ok(!(await page.evaluate(() => window.calls)).some((c) => c === 'chat:create' || c === 'chat:prompt'), 'nor asks the bridge for one');
  await page.locator('[data-k9w="open"][data-p="home"]').click();
  await page.locator('[data-q="home-gutters.md"] textarea').fill('Yes');
  assert.match(await page.locator('[data-k9w="savechat"]').first().getAttribute('title') ?? '', /acts without asking/, 'the button says so before it is pressed');
  await page.locator('[data-k9w="savechat"]').click();
  await page.waitForFunction(() => window.started.length, null, { timeout: 10000 });
  const got = await page.evaluate(() => ({ started: window.started, calls: window.calls }));
  assert.equal(got.started[0].title, 'Waiting: home');
  assert.match(got.started[0].text, /home-gutters\.md/);
  assert.equal(got.started[0].mode, 'Bypass permissions', 'the answers approved the work: the chat runs in the mode that acts without asking');
  assert.ok(!got.calls.some((c) => c === 'chat:create' || c === 'chat:prompt'), 'no bare create beside it: ' + got.calls.join(','));
  await page.getByText('started a Claude chat').waitFor({ timeout: 5000 });
});

// Look checks, styled as P9 draws the board: the agent picker is a dropdown that fits its text, and an empty Waiting on
// you tile does not scroll. The ask's example names no product.
test('Bento looks: the agent picker fits its text and is no pill, an empty Waiting on you does not scroll, the ask\'s example names no product', { timeout: 60000 }, async (t) => {
  const url = await serve(t);
  const browser = await chromium.launch(); t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const wait = { id: 'w', title: 'Waiting on you', text: '', logs: [], folders: [], refs: [], widget: 'waiting' };
  const board = { active: 'Main', layouts: [{ name: 'Main', items: { 'section:ops': { x: 0, y: 0, w: 6, h: 4 }, 'p9:waiting': { x: 6, y: 0, w: 4, h: 2 } }, hidden: [], sections: [] }] };
  await mount(page, url, { overviews: [{ ...overview(board), space: [section, wait] }], answers: [{ status: 200, body: { action: 'board' } }] });
  for (const href of ['/gs.css', '/k9/k9.css']) await page.addStyleTag({ url: href });
  await page.waitForTimeout(500);
  const waiting = await page.evaluate(() => { const box = [...document.querySelectorAll('.grid-stack-item')].find((e) => e.gridstackNode?.id === 'p9:waiting')?.querySelector('.grid-stack-item-content'); return box && { scroll: box.scrollHeight, client: box.clientHeight }; });
  assert.ok(waiting && waiting.scroll <= waiting.client, 'empty Waiting on you fits: ' + JSON.stringify(waiting));
  await page.locator('.k9-bar [data-k9="omakase"]').click();
  assert.doesNotMatch(await page.locator('#k9-ask').getAttribute('placeholder', { timeout: 5000 }), /Perkhound/);
  await page.locator('.k9-bar [data-k9="omakase"]').click();
  await page.locator('.k9-bar [data-k9="edit"]').click();
  const pick = page.locator('.k9-agent select');
  const got = await pick.evaluate((s) => ({ scroll: s.scrollHeight, client: s.clientHeight, radius: parseFloat(getComputedStyle(s).borderTopLeftRadius), h: s.offsetHeight }));
  assert.ok(got.scroll <= got.client, 'the text fits: ' + JSON.stringify(got));
  assert.ok(got.radius > 0 && got.radius < got.h / 2, 'rounded corners, not a pill, with no theme radius set: ' + JSON.stringify(got));
});

// A layout pill with File protection on, against the real daemon: the pick is saved to the space file and says no Not saved;
// a real edit after it still does. The page's bridge sends what the desktop's does (main.mjs's overview and board routes).
test('Bento layout pill with File protection on: the pick saves to the space file, no Not saved; a tile change still says it', { timeout: 60000 }, async (t) => {
  const items = { 'section:ops': { x: 0, y: 0, w: 12, h: 6 } };
  const board = { active: 'Main', layouts: [{ name: 'Main', items, hidden: [], sections: [] }, { name: 'School', items, hidden: [], sections: [] }] };
  const instance = await daemon(t, undefined, false, async ({ directory, workspace }) => {
    await mkdir(path.join(workspace, 'hub'));
    await writeFile(path.join(workspace, 'hub/registry.json'), JSON.stringify({ scripts: [] }));
    await writeFile(path.join(workspace, 'hub/space.json'), JSON.stringify({ sections: [{ id: 'ops', title: 'Ops', text: 'A note.' }], board }, null, 2) + '\n');
    await writeFile(path.join(directory, 'settings.json'), JSON.stringify({ registry: 'hub/registry.json', space: 'hub/space.json' }));
    return { args: ['--settings', path.join(directory, 'settings.json')] };
  });
  const call = (route, method = 'GET', body) => http({ socketPath: instance.credentials.socketPath, route, method,
    headers: { ...authenticated(instance.credentials), ...(body === undefined ? {} : { 'content-type': 'application/json' }) }, body: body === undefined ? undefined : JSON.stringify(body) })
    .then((r) => ({ status: r.status, body: r.text ? JSON.parse(r.text) : null }));
  assert.equal((await call('/file-protection')).body.on, true, 'File protection is on by default');
  const onDisk = async () => JSON.parse(await readFile(path.join(instance.workspace, 'hub/space.json'), 'utf8')).board;

  const url = await serve(t);
  const browser = await chromium.launch(); t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  await page.exposeFunction('p9mission', (action, body) => (action === 'overview' ? call('/mission')
    : action === 'board' ? call('/mission/board', 'POST', body) : { status: 404, body: {} }));
  await page.goto(url);
  await page.evaluate(async () => {
    const { mountK9 } = await import('/k9/k9.mjs');
    const mem = {}, storage = { getItem: (k) => (k in mem ? mem[k] : null), setItem: (k, v) => { mem[k] = String(v); }, removeItem: (k) => { delete mem[k]; } };
    await mountK9(document.getElementById('o'), { GridStack: window.GridStack, bridge: { mission: (a, b) => window.p9mission(a, b) }, storage });
  });
  await page.locator('.k9-pill', { hasText: 'School' }).click();
  for (let n = 0; n < 50 && (await onDisk()).active !== 'School'; n++) await page.waitForTimeout(100);
  assert.deepEqual(await onDisk(), { ...board, active: 'School' }, 'the pick, and nothing else, is in the space file');
  await page.waitForTimeout(500);
  assert.doesNotMatch(await note(page).innerText().catch(() => ''), /Not saved/);

  await page.locator('.k9-pill', { hasText: 'Main' }).click(); // and back: each pick saves
  for (let n = 0; n < 50 && (await onDisk()).active !== 'Main'; n++) await page.waitForTimeout(100);
  assert.equal((await onDisk()).active, 'Main');
  assert.doesNotMatch(await note(page).innerText().catch(() => ''), /Not saved/);

  await page.locator('.k9-bar [data-k9="edit"]').click();
  await resize(page, 18);
  await note(page).getByRole('button', { name: 'Save to space file' }).waitFor({ timeout: 5000 });
  assert.match(await note(page).innerText(), /Not saved\.\s+File protection is on/);
  assert.deepEqual(await onDisk(), board, 'the tile change is not written');
});
});
