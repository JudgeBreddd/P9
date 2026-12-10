// O152: setHTML (apps/web/src/morph.mjs, used by controller.mjs) patches a changed string in place instead of rebuilding the element. Mission's
// tiles, windows and top row go through it every poll (20-30 s); a rebuild replaced the node under the pointer, so a click that
// spanned a poll landed on the parent, and scroll and focus inside the patched element reset. The module is read from the
// shipped source and run in a plain page, so this checks the code that ships, not a copy.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { chromium, webkit } from '@playwright/test';
import { root } from './helpers.mjs';

// morph.mjs has no imports, so the whole module runs in the page as a plain script (its export keywords dropped).
const source = await readFile(path.join(root, 'apps/web/src/morph.mjs'), 'utf8');
assert.doesNotMatch(source, /^import /m, 'morph.mjs stays free of imports, so it loads alone');
const code = source.replace(/^export /gm, '') + '\nwindow.setHTML = setHTML;';

const tile = (count, label = 'Open') => `<p class="count">${count}</p><button id="b" style="width:120px;height:40px">${label}</button>`
  + `<div id="s" style="height:60px;overflow:auto"><div style="height:600px">rows</div></div><input id="i" value="">`;

// One page per test, so each of (a), (b), (c) passes or fails on its own. The moveBefore fallback tests take `fallback`:
// with P9_WEBKIT=1 (CI's linux shard 0) they run in WebKit, a real engine of the kind the fallback is for.
const fallback = process.env.P9_WEBKIT === '1' ? webkit : chromium;
async function open(t, engine = chromium) {
  const browser = await engine.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.setContent('<div id="box"></div>');
  await page.addScriptTag({ content: code });
  await page.evaluate((html) => {
    window.setHTML(document.getElementById('box'), html);
    window.hits = [];
    document.addEventListener('click', (e) => window.hits.push(e.target.closest('button')?.id ?? e.target.id));
  }, tile(1));
  page.patch = (html) => page.evaluate((h) => window.setHTML(document.getElementById('box'), h), html);
  return page;
}

test('O152 (a) a redraw between press and release keeps the click on the button', { timeout: 30000 }, async (t) => {
  const page = await open(t);
  const b = await page.locator('#b').boundingBox();
  await page.mouse.move(b.x + 10, b.y + 10);
  await page.mouse.down();
  await page.patch(tile(2));
  await page.mouse.up();
  assert.deepEqual(await page.evaluate(() => window.hits), ['b'], 'the click lands on the button');
});

test('O152 (b) scroll and focus inside the patched element survive a changed answer', { timeout: 30000 }, async (t) => {
  const page = await open(t);
  await page.evaluate(() => { document.getElementById('s').scrollTop = 200; document.getElementById('i').focus(); window.keep = document.getElementById('s'); });
  await page.patch(tile(3));
  assert.deepEqual(await page.evaluate(() => [document.getElementById('s').scrollTop, document.activeElement?.id, window.keep === document.getElementById('s')]), [200, 'i', true]);
});

test('O152 (c) the hovered button is patched in place; ordinary patches land; an unchanged string is skipped', { timeout: 30000 }, async (t) => {
  const page = await open(t);
  const b = await page.locator('#b').boundingBox();
  await page.mouse.move(b.x + 10, b.y + 10);
  await page.evaluate(() => { window.hovered = document.querySelector('#b:hover'); });
  await page.patch(tile(4, 'Opened'));
  assert.deepEqual(await page.evaluate(() => [!!window.hovered, window.hovered === document.getElementById('b'), document.getElementById('b').textContent]), [true, true, 'Opened']);
  for (let n = 5; n < 10; n += 1) {
    await page.patch(tile(n));
    assert.equal(await page.locator('.count').textContent(), String(n));
  }
  const same = await page.evaluate((html) => { const box = document.getElementById('box'); const before = box.firstChild; box.firstChild.textContent = 'x'; window.setHTML(box, html); return [box.firstChild === before, box.firstChild.textContent]; }, tile(9));
  assert.deepEqual(same, [true, 'x'], 'an unchanged string is skipped (written)');
});

// O311 split (#630 r2): with data-key, a keyed row drawn under a row that goes away keeps its node; where the browser has no
// Element.moveBefore (older Safari), putting a kept node in place with insertBefore drops its focus, so the row that went away
// has to be gone before the kept one is placed. Chromium has moveBefore, so it is deleted here to run the fallback (a no-op
// where the browser lacks it).
test('O152 (d) without moveBefore, removing a keyed row above keeps focus in the keyed row below', { timeout: 30000 }, async (t) => {
  const page = await open(t, fallback);
  const row = '<div data-key="card:a"><button id="x">×</button></div>';
  const kept = await page.evaluate(([html, after]) => {
    const box = document.getElementById('box');
    delete Element.prototype.moveBefore;
    window.setHTML(box, html);
    const was = document.getElementById('x'); was.focus();
    window.setHTML(box, after);
    return [document.activeElement === was, box.children.length, document.getElementById('x') === was];
  }, ['<div data-key="plan">Plan</div>' + row, row]);
  assert.deepEqual(kept, [true, 1, true], 'the × keeps focus and stays the same node');
});

// Without moveBefore, two kept keyed rows that swap: the focused one stays put and the other moves past it.
test('O152 (d2) without moveBefore, two keyed rows that swap keep focus in the focused row', { timeout: 30000 }, async (t) => {
  const page = await open(t, fallback);
  const a = '<div data-key="a"><button id="a">a</button></div>', b = '<div data-key="b"><button id="b">b</button></div>';
  const kept = await page.evaluate(([before, after]) => {
    const box = document.getElementById('box');
    delete Element.prototype.moveBefore;
    window.setHTML(box, before);
    const was = document.getElementById('b'); was.focus();
    window.setHTML(box, after);
    return [document.activeElement === was, [...box.children].map(n => n.dataset.key).join(''), document.getElementById('b') === was];
  }, [a + b, b + a]);
  assert.deepEqual(kept, [true, 'ba', true], 'b keeps focus and stays the same node, and the rows swap');
});

// The macro card loads after the chat's first draw and is drawn first in the pane. Without a key, morph paired the pane's
// children by position, so the chat's .hist node was patched into the header row (a reader's scroll and a test's read of the
// chat landed on the header). The card's own opening tag, and the text pane() writes around it, are read from the shipped
// source: whitespace there splits into one more text node when the card is drawn, which shifts the pairing again.
test('O152 (e) the macro card drawn above a chat already shown keeps the chat\'s node', { timeout: 30000 }, async (t) => {
  const card = /<aside class="pcard"[^>]*>/.exec(await readFile(path.join(root, 'apps/web/src/macro-card.mjs'), 'utf8'))[0].replace(/\$\{[^}]*\}/g, 'x');
  const [, pre, post] = /chat">(\s*)\$\{\(sprintDoor\(\), macroCard\(s, bare\)\)\}(\s*)<div class="ptool">/.exec(await readFile(path.join(root, 'apps/web/src/chat-view.mjs'), 'utf8'));
  const page = await open(t);
  const chat = post + '<div class="ptool">Long chat</div>\n    <div class="hist">answer 300.</div>\n    <div class="bottom">box</div>';
  const kept = await page.evaluate(([before, after]) => {
    const box = document.getElementById('box');
    window.setHTML(box, before);
    const was = box.querySelector('.hist'), bottom = box.querySelector('.bottom');
    window.setHTML(box, after);
    return [box.querySelector('.hist') === was, was.className, was.textContent, box.querySelector('.bottom') === bottom];
  }, [pre + chat, pre + card + 'Macros</aside>' + chat]);
  assert.deepEqual(kept, [true, 'hist', 'answer 300.', true], 'the chat and its composer stay the same nodes under the card');
});

// Children with no data-key pair by position among their own tag, so a status line of another tag drawn above a list does
// not shift every row onto the next item (keyed rows pair by key whatever is drawn above them).
test('O357 (f) a status line drawn above unkeyed rows: the press and focus stay on their item', { timeout: 30000 }, async (t) => {
  const page = await open(t);
  const row = (id) => `<div class="sprint-row"><button id="run-${id}" style="width:120px;height:30px">Run ${id}</button></div>`;
  await page.patch(row('a') + row('b') + row('c'));
  await page.evaluate(() => { window.was = document.getElementById('run-b'); window.was.focus(); });
  await page.patch('<p class="said" role="status">Saved.</p>' + row('a') + row('b') + row('c'));
  const kept = await page.evaluate(() => [document.getElementById('run-b') === window.was, document.activeElement === window.was, window.was.textContent]);
  assert.deepEqual(kept, [true, true, 'Run b'], 'b keeps its node and focus under the status line');
});

test('O357 (h) the real checklist: a file reviewed above leaves the next file\'s node and its focused mark in place', { timeout: 30000 }, async (t) => {
  const { checklistHtml } = await import('../apps/web/src/checklist.mjs');
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
  const file = (name) => ({ name, path: 'lists/' + name, rows: [], review: null });
  const html = (names) => checklistHtml('ck', { files: names.map(file), marks: { done: 'Done' }, review: ['ok'] }, esc);
  const page = await open(t);
  const kept = await page.evaluate(([before, after]) => {
    const box = document.getElementById('box');
    window.setHTML(box, before);
    const was = box.querySelectorAll('.ck-file')[1], btn = was.querySelector('button'); btn?.focus();
    window.setHTML(box, after);
    return [box.querySelector('.ck-file') === was, !!btn && document.activeElement === btn];
  }, [html(['one.md', 'two.md']), html(['two.md'])]);
  assert.deepEqual(kept, [true, true], 'two.md keeps its node (and focus) when one.md above it goes');
});

test('O357 (j) the real Sprint View: an item drawn above and another closed leave the focused Close on its own item', { timeout: 30000 }, async (t) => {
  const { statusHtml } = await import('../apps/web/src/sprint-view.mjs');
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
  const html = (items) => statusHtml({ done: { merged: 0, total: 0, ticked: 0 }, items: [], workers: [], scripts: { running: 0 }, running_ms: null,
    sprint: { id: 'L', title: 'T' }, owner: { total: items.length, done: 0, items } }, esc);
  const item = (id, done = false) => ({ id, text: 'item ' + id, done });
  const page = await open(t);
  await page.evaluate(() => document.addEventListener('click', (e) => window.items.push(e.target.closest('[data-item]')?.dataset.item)));
  await page.patch(html([item('o1'), item('o2')]));
  await page.evaluate(() => { window.was = document.querySelector('[data-item="o2"]'); window.was.focus(); window.items = []; });
  await page.patch(html([item('o0'), item('o1', true), item('o2')]));
  await page.keyboard.press('Enter');
  const kept = await page.evaluate(() => [document.querySelector('[data-item="o2"]') === window.was, document.activeElement === window.was, window.items]);
  assert.deepEqual(kept, [true, true, ['o2']], 'o2\'s Close keeps its node and focus, and Enter closes o2');
});

// morph pairs a list's direct children, so the key must sit on the <li>, not the button inside it. The sprint card's row
// markup is read from the shipped source (sprintSection lives inside installCard's closure); only the id is filled in.
test('O357 (l) the sprint card: a worker archived above leaves the focused worker row\'s node and focus in place', { timeout: 30000 }, async (t) => {
  const [, li, btn] = /html: `(<li[^>]*>)(<button type="button" class="sp-row"[^>]*>)/.exec(await readFile(path.join(root, 'apps/web/src/macro-card.mjs'), 'utf8'));
  const fill = (s, id) => s.replaceAll('${esc(k.id)}', id).replace(/\$\{[^}]*\}/g, 'x');
  const list = (ids) => `<ul class="sp-rows">${ids.map(id => `${fill(li, id)}${fill(btn, id)}${id}</button></li>`).join('')}</ul>`;
  const page = await open(t);
  await page.patch(list(['w1', 'w2', 'w3']));
  await page.evaluate(() => { window.was = document.querySelector('[data-sprint-open="w3"]'); window.was.focus(); });
  await page.patch(list(['w2', 'w3']));
  const kept = await page.evaluate(() => [document.querySelector('[data-sprint-open="w3"]') === window.was, document.activeElement === window.was]);
  assert.deepEqual(kept, [true, true], 'w3\'s row keeps its node and focus when w1 above it is archived');
});

// Mission's Usage panel: the page redraws each panel with an empty .pscroll, then fills it with setHTML. Once morph keeps
// that .pscroll (now that unkeyed children pair by tag), its fill is emptied while written still holds it, so the fill was
// skipped and Usage showed only its head (CI linux 3, phone.test.mjs Phase 11). A node morph rewrites forgets its last fill.
test('O357 (m) an inner box morph empties is filled again by the same setHTML', { timeout: 30000 }, async (t) => {
  const page = await open(t);
  const panel = (tag) => `<${tag} class="lead"></${tag}><section><h4>Usage</h4><div class="pscroll"></div></section>`;
  const shown = await page.evaluate(([a, b]) => {
    const box = document.getElementById('box'), fill = () => window.setHTML(box.querySelector('.pscroll'), '<p>Session 58% left</p>');
    window.setHTML(box, a); fill();
    window.setHTML(box, b); fill();
    return box.querySelector('.pscroll').textContent;
  }, [panel('p'), panel('div')]);
  assert.equal(shown, 'Session 58% left');
});

// Every list that redraws on events keys its rows (repo AGENTS.md). Most of these renderers live inside install closures that
// need the whole app, so the row's opening markup is read from the shipped source; (h) and (j) show what the key buys.
test('O357 (k) every redrawn list row carries its item\'s data-key', async () => {
  const rows = {
    'panel.mjs': ['<div class="rowwrap" data-key="${id}"', '<button class="bot" data-key="${esc(s.id)}"'],
    'phone.ts': ['<button type="button" class="row" data-key="${escape(id)}"', '<div class="sprint-row macro-row" data-key="m:${escape(m.id)}"'],
    'chat-view.mjs': ['" data-id="${esc(s.id)}" data-key="${esc(s.id)}"'],
    'projects-view.mjs': ['<button class="crow" data-key="${esc(s.id)}"', '<div class="crow file" data-key="${esc(x.name)}"', '<div class="crow arch" data-key="${key}"',
      '<button class="crow" data-key="sp:${esc(sp.lead)}"', '<button class="crow file" data-key="f:${esc(f.name)}"'],
    'schedule-card.mjs': ['<li class="pc-run pc-sch" data-key="${esc(x.id)}"'],
    'macro-card.mjs': ['<li class="pc-run" data-key="${esc(r.id)}"', '<li data-key="${esc(k.id)}"><button type="button" class="sp-row"', '<li data-key="${esc(a.k.id)}"><button type="button" data-sprint-ask'],
    'sprint-view.mjs': ['<li data-key="${esc(w.chat)}">', '<li data-key="${esc(i.id)}" ${a}=', '<li data-key="${esc(i.id)}" data-sv-item='],
    'mission-view.mjs': ['<li data-key="${esc(r.file || r.txt)}">', '<li data-key="${esc(a.kind + a.at + a.txt)}">'],
    'checklist.mjs': ['<div class="ck-file" data-key="${esc(f.path)}"'],
  };
  for (const [file, keys] of Object.entries(rows)) {
    const src = await readFile(path.join(root, 'apps/web/src', file), 'utf8');
    for (const k of keys) assert.ok(src.includes(k), `${file}: a row drawn as ${k}`);
  }
});
