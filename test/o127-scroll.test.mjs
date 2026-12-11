// O127: a reader scrolled up in a desktop chat stays on the same block at the same offset while tool calls start, update,
// finish and the agent's text streams. Real Electron with the sample data; the chat's events are set through the sample
// door (window.__sprint.set), which repaints through the same paint() a live batch does.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron } from '@playwright/test';
import { shellReady } from './helpers.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));

test('O127: a scrolled-up desktop chat does not move while tool calls arrive, finish and text streams', { timeout: 120000 }, async (t) => {
  const profile = await mkdtemp(path.join(os.tmpdir(), 'p9-o127-'));
  const env = { ...process.env, P9_SAMPLE_DATA: '1' }; delete env.ELECTRON_RUN_AS_NODE;
  const app = await _electron.launch({ args: [path.join(root, 'apps/desktop/start.cjs'), '--user-data-dir=' + profile], env, timeout: 15000 });
  t.after(() => app.close());
  const page = await app.firstWindow({ timeout: 15000 });
  page.on('pageerror', e => console.log('PAGEERROR ' + e.message));
  await shellReady(page, { timeout: 15000 });
  await page.evaluate(() => window.__setup({ writable: false }));
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1400, 900));
  const id = 's-claude-2';
  await page.evaluate(id => document.querySelector('#navList .row[data-chat="' + id + '"]')?.click(), id);
  const pane = page.locator(`.pane[data-id="${id}"]`);
  await pane.locator('.hist').waitFor({ timeout: 5000 });
  // 260 steps (more than the 200 drawn), so every new event slides the drawn window. Event 100 is a tool still running
  // (drawn open, with output) above the reader; the reader reads 'reply 130.'.
  await page.evaluate(id => {
    const ev = [];
    for (let i = 0; i < 260; i++) ev.push(i % 3 === 0 ? { t: 'user', text: `msg ${i}.` } : i % 3 === 1 ? { t: 'agent', text: `reply ${i}.\n\nA second paragraph for ${i}.` }
      : { t: 'tool', title: `Read file${i}.txt`, status: 'completed', output: `out ${i}` });
    ev[100] = { t: 'tool', title: 'Bash long run', status: 'in_progress', output: Array.from({ length: 12 }, (_, k) => 'line ' + k).join('\n') };
    window.__o127 = ev; window.__sprint.set(id, { events: ev });
  }, id);
  await page.waitForFunction(() => [...document.querySelectorAll('.hist .col > *')].some(c => c.textContent.includes('reply 130.')), null, { timeout: 5000 });
  await pane.locator('.hist').evaluate(h => { h.style.scrollBehavior = 'auto'; const el = [...h.querySelectorAll(':scope > .col > *')].find(c => c.textContent.includes('reply 130.'));
    h.scrollTop += el.getBoundingClientRect().top - h.getBoundingClientRect().top - 100; });
  const offset = () => pane.locator('.hist').evaluate(h => { const el = [...h.querySelectorAll(':scope > .col > *')].find(c => c.textContent.includes('reply 130.'));
    return el ? Math.round(el.getBoundingClientRect().top - h.getBoundingClientRect().top) : null; });
  assert.equal(await offset(), 100, 'the reader starts at 100 px');
  const step = (fn, arg) => page.evaluate(([id, fn, arg]) => { new Function('ev', 'arg', fn)(window.__o127, arg); window.__sprint.set(id, { events: window.__o127 }); }, [id, fn, arg]);
  const steps = [
    ['a tool call starts', `ev.push({ t: 'tool', title: 'Bash npm test', status: 'in_progress' })`],
    ['its output arrives', `ev.at(-1).output = 'ok 1\\nok 2\\nok 3'`],
    ['it finishes', `ev.at(-1).status = 'completed'`],
    ['the running tool above the reader finishes and closes', `ev[100].status = 'completed'`],
    ['the agent starts a reply', `ev.push({ t: 'agent', text: 'Strea' })`],
    ['its text streams', `ev.at(-1).text += 'ming a longer reply.\\n\\nWith a second paragraph.'`],
    ['thirty more tool calls', `for (let i = 0; i < 30; i++) ev.push({ t: 'tool', title: 'Grep ' + i, status: 'completed', output: 'hit' })`],
    // O127 rest: more new steps than the 200 drawn, so the drawn window would slide past the reader's block
    ['250 more tool calls (more than the drawn window)', `for (let i = 0; i < 250; i++) ev.push({ t: 'tool', title: 'Glob ' + i, status: 'completed', output: 'hit' })`],
    // review #377 FIX1: the list changes before the reader, so every drawn block's index shifts by one
    ['a step above the reader is removed', `ev.splice(120, 1)`],
    ['a step is added at the start (history loaded)', `ev.unshift({ t: 'user', text: 'an older message.' })`],
  ];
  // Scroll positions are whole pixels and block heights are not, so 'the same offset' is within 1 px (main moves it 78 px).
  const near = async (what) => { const o = await offset(); assert.ok(Math.abs(o - 100) <= 1, `the reader moved when ${what}: ${o} px, was 100`); };
  for (const [what, fn] of steps) { await step(fn); await near(what); }
  await pane.locator('textarea').click(); await page.keyboard.type('typing here');
  await near('typing in the box');
  // A block below the held one removed (reply 130 itself): the held block stays where it was on screen.
  const heldAt = () => pane.locator('.hist').evaluate(h => { const top = h.getBoundingClientRect().top;
    const el = [...h.querySelectorAll(':scope > .col > [data-at]')].find(c => c.getBoundingClientRect().bottom > top); return { y: el.getBoundingClientRect().top - top, text: el.textContent }; });
  const h0 = await heldAt();
  await step(`ev.splice(ev.findIndex(e => e.text?.startsWith('reply 130.')), 1)`);
  const h1 = await heldAt();
  assert.equal(h1.text, h0.text, 'the same block is first on screen');
  assert.ok(Math.abs(h1.y - h0.y) <= 1, `the held block moved when the block below it was removed: ${h1.y}, was ${h0.y}`);
  // The held block itself (the first one on screen) removed: nothing to hold, so the old pixel position stays (no jump, no error).
  const before = await pane.locator('.hist').evaluate(h => { const top = h.getBoundingClientRect().top;
    const el = [...h.querySelectorAll(':scope > .col > [data-at]')].find(c => c.getBoundingClientRect().bottom > top); return { top: h.scrollTop, at: +el.dataset.at, text: el.textContent }; });
  await step('ev.splice(arg, 1)', before.at);
  const after = await pane.locator('.hist').evaluate((h, text) => ({ top: h.scrollTop, still: [...h.querySelectorAll(':scope > .col > [data-at]')].some(c => c.textContent === text) }), before.text);
  assert.equal(after.still, false, `the held block is gone: ${before.text.slice(0, 60)}`);
  assert.ok(Math.abs(after.top - before.top) <= 1, `with its block gone the reader stays at the same scroll position: ${after.top}, was ${before.top}`);
  const shot = await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].webContents.capturePage()).toPNG().toString('base64'));
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT o127-reader-held ' + shot);
  // A reader at the bottom still follows the new steps.
  // instant: a repaint puts the pane's smooth scrolling back, and a smooth scroll would still be on its way
  await pane.locator('.hist').evaluate(h => h.scrollTo({ top: h.scrollHeight, behavior: 'instant' }));
  await step(`ev.push({ t: 'agent', text: 'The last reply.' })`);
  const gap = await pane.locator('.hist').evaluate(h => h.scrollHeight - h.scrollTop - h.clientHeight);
  assert.ok(gap < 24, `a reader at the bottom no longer follows: ${gap} px short`);
  // The window grew to keep the reader's block; following the bottom again puts it back to 200 blocks drawn.
  assert.equal(await pane.locator('.hist .col > [data-at]').count(), 200, 'back at the bottom, the drawn window is 200 steps again');
  // CI #390 fix: up is judged against where the last paint left the scroll. A small scroll up just after the chat followed a
  // long new reply still counts as reading up, so 250 new steps keep that reply drawn where it was.
  await step(`ev.push({ t: 'agent', text: Array.from({ length: 40 }, (_, k) => 'long reply paragraph ' + k + '.').join('\\n\\n') })`);
  await pane.locator('.hist').evaluate(h => h.scrollTo({ top: h.scrollTop - 150, behavior: 'instant' }));
  const longAt = () => pane.locator('.hist').evaluate(h => { const el = [...h.querySelectorAll(':scope > .col > *')].find(c => c.textContent.includes('long reply paragraph 0.'));
    return el ? Math.round(el.getBoundingClientRect().top - h.getBoundingClientRect().top) : null; });
  const l0 = await longAt();
  await step(`for (let i = 0; i < 250; i++) ev.push({ t: 'tool', title: 'Step ' + i, status: 'completed', output: 'hit' })`);
  const l1 = await longAt();
  assert.ok(l1 !== null && Math.abs(l1 - l0) <= 1, `a small scroll up after the chat followed holds the long reply: ${l1} px, was ${l0}`);
  await pane.locator('.hist').evaluate(h => h.scrollTo({ top: h.scrollHeight, behavior: 'instant' }));
  await step(`ev.push({ t: 'agent', text: 'Back down.' })`);
  // Show earlier pressed while the window is grown keeps the larger window: the user asked for it.
  await pane.locator('.hist').evaluate(h => h.scrollTo({ top: 0, behavior: 'instant' }));
  await step(`for (let i = 0; i < 250; i++) ev.push({ t: 'tool', title: 'Find ' + i, status: 'completed', output: 'hit' })`);
  const grown = await pane.locator('.hist .col > [data-at]').count();
  assert.ok(grown > 200, `the window grew to keep the top block: ${grown} drawn`);
  await pane.locator('[data-earlier]').click();
  await page.waitForFunction(([id, n]) => document.querySelectorAll(`.pane[data-id="${id}"] .hist .col > [data-at]`).length > n, [id, grown], { timeout: 5000 });
  await pane.locator('.hist').evaluate(h => h.scrollTo({ top: h.scrollHeight, behavior: 'instant' }));
  await step(`ev.push({ t: 'agent', text: 'After Show earlier.' })`);
  assert.ok(await pane.locator('.hist .col > [data-at]').count() > grown, 'following the bottom after Show earlier keeps the window the user asked for');
  // FIX2 (review of the CI fix): a newly drawn pane had no view record until its next paint, so content growing below the
  // reader before that paint (an image loading) read as reading up. A fresh pane, content grows below it with no repaint
  // in between, then 250 steps arrive: the reader never scrolled, so 200 steps stay drawn.
  const id2 = 's-codex-1', pane2 = page.locator(`.pane[data-id="${id2}"]`);
  await page.evaluate(id2 => { window.__o127b = Array.from({ length: 30 }, (_, i) => ({ t: 'agent', text: `fresh ${i}.` })); }, id2);
  await page.evaluate(id2 => { const s = window.__o127b; window.__sprint.set(id2, { events: s }); document.querySelector('#navList .row[data-chat="' + id2 + '"]')?.click(); }, id2);
  await pane2.locator('.hist .col > [data-at]').last().waitFor({ timeout: 5000 });
  await page.evaluate(() => document.fonts.ready.then(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))));
  // The browser's scroll anchoring follows content appended below a reader at the bottom (run 164346: scrollTop 1208 -> 1822),
  // but not an image growing in place, which is what CI hit. Anchoring off stands in for that.
  const gap2 = await pane2.locator('.hist').evaluate(h => { h.style.overflowAnchor = 'none'; const d = document.createElement('div'); d.style.height = '600px'; h.querySelector(':scope > .col').append(d);
    return h.scrollHeight - h.scrollTop - h.clientHeight; });
  assert.ok(gap2 > 24, `content grown below the fresh pane leaves the reader short of the bottom: ${gap2} px`);
  await page.evaluate(id2 => { for (let i = 0; i < 250; i++) window.__o127b.push({ t: 'tool', title: 'Late ' + i, status: 'completed', output: 'hit' }); window.__sprint.set(id2, { events: window.__o127b }); }, id2);
  assert.equal(await pane2.locator('.hist .col > [data-at]').count(), 200, 'a fresh pane whose content grew below the reader still draws 200 steps');
});

// O127 two panes (#390's weakest part): the same chat drawn twice shares one drawn window (s.tail). Here Chat Focus holds it
// scrolled up while Dev Focus shows it beside the editor at the bottom. Steps arriving while the user is in Dev Focus must not
// take the Chat Focus reader's block out of the window, and the pane at the bottom keeps drawing 200 steps.
test('O127 two panes: a chat read scrolled up in Chat Focus keeps its block while the same chat follows the bottom beside the editor', { timeout: 120000 }, async (t) => {
  const profile = await mkdtemp(path.join(os.tmpdir(), 'p9-o127b-'));
  const env = { ...process.env, P9_SAMPLE_DATA: '1' }; delete env.ELECTRON_RUN_AS_NODE;
  const app = await _electron.launch({ args: [path.join(root, 'apps/desktop/start.cjs'), '--user-data-dir=' + profile], env, timeout: 15000 });
  t.after(() => app.close());
  const page = await app.firstWindow({ timeout: 15000 });
  page.on('pageerror', e => console.log('PAGEERROR ' + e.message));
  await shellReady(page, { timeout: 15000 });
  await page.evaluate(() => window.__setup({ writable: false }));
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1400, 900));
  const id = 's-claude-2';
  await page.evaluate(id => document.querySelector('#navList .row[data-chat="' + id + '"]')?.click(), id);
  const pane = page.locator(`#chats .pane[data-id="${id}"]`);
  await pane.locator('.hist').waitFor({ timeout: 5000 });
  await page.evaluate(id => {
    const ev = [];
    for (let i = 0; i < 260; i++) ev.push(i % 2 ? { t: 'agent', text: `reply ${i}.\n\nA second paragraph for ${i}.` } : { t: 'user', text: `msg ${i}.` });
    window.__o127 = ev; window.__sprint.set(id, { events: ev });
  }, id);
  await page.waitForFunction(() => [...document.querySelectorAll('#chats .hist .col > *')].some(c => c.textContent.includes('reply 131.')), null, { timeout: 5000 });
  await pane.locator('.hist').evaluate(h => { h.style.scrollBehavior = 'auto'; const el = [...h.querySelectorAll(':scope > .col > *')].find(c => c.textContent.includes('reply 131.'));
    h.scrollTop += el.getBoundingClientRect().top - h.getBoundingClientRect().top - 100; });
  const offset = () => pane.locator('.hist').evaluate(h => { const el = [...h.querySelectorAll(':scope > .col > *')].find(c => c.textContent.includes('reply 131.'));
    return el ? Math.round(el.getBoundingClientRect().top - h.getBoundingClientRect().top) : null; });
  assert.equal(await offset(), 100, 'the reader starts at 100 px');
  // A small step first, so the Chat Focus pane has been painted once since the reader scrolled up (it records reading up).
  const push = n => page.evaluate(([id, n]) => { for (let i = 0; i < n; i++) window.__o127.push({ t: 'tool', title: 'Glob ' + i, status: 'completed', output: 'hit' }); window.__sprint.set(id, { events: window.__o127 }); }, [id, n]);
  await push(1);
  assert.ok(Math.abs(await offset() - 100) <= 1, 'one new step keeps the reader');
  await page.click('#rDev');
  if (!(await page.locator('#sideChats').isVisible())) await page.click('#sideToggle');
  await page.locator('#sidePick').waitFor({ state: 'attached' });
  if (await page.locator('#sidePick').isVisible()) await page.selectOption('#sidePick', id);
  const side = page.locator(`#sideChats .pane[data-id="${id}"]`);
  await side.locator('.hist').waitFor({ timeout: 5000 });
  await side.locator('.hist').evaluate(h => h.scrollTo({ top: h.scrollHeight, behavior: 'instant' }));
  // More new steps than the drawn window, while the user is in Dev Focus, in two batches (each paints both panes).
  await push(150); await push(150);
  const sideGap = await side.locator('.hist').evaluate(h => h.scrollHeight - h.scrollTop - h.clientHeight);
  assert.ok(sideGap < 24, `the pane beside the editor follows the bottom: ${sideGap} px short`);
  assert.equal(await side.locator('.hist .col > [data-at]').count(), 200, 'the pane at the bottom draws 200 steps');
  assert.ok(await pane.locator('.hist .col > [data-at]').count() > 200, 'the Chat Focus pane grew its window to keep the reader (else this test proves nothing)');
  await page.click('#rChat');
  const o = await offset();
  assert.ok(o !== null && Math.abs(o - 100) <= 1, `back in Chat Focus the reader's block is where it was: ${o} px, was 100`);
  // And one more step after coming back: still held.
  await push(1);
  const o2 = await offset();
  assert.ok(o2 !== null && Math.abs(o2 - 100) <= 1, `a step after coming back keeps the reader: ${o2} px, was 100`);
  // The grown window has a ceiling: 10 windows (2,000 steps). A reader that far up gets the old pixel restore instead of
  // every step drawn on each batch. Show earlier past the ceiling still adds 200: the user asked for it.
  await push(2500);
  assert.equal(await pane.locator('.hist .col > [data-at]').count(), 2000, 'the grown window stops at 2,000 steps');
  await pane.locator('[data-earlier]').click();
  await page.waitForFunction(id => document.querySelectorAll(`#chats .pane[data-id="${id}"] .hist .col > [data-at]`).length === 2200, id, { timeout: 5000 });
  // Read from the very top of those 2,200: the reader's block is now more than 2,000 steps from the end, and a step must not
  // cut the window back to the ceiling (that would drop the block the reader is on).
  await pane.locator('.hist').evaluate(h => h.scrollTo({ top: 0, behavior: 'instant' }));
  assert.equal(await pane.locator('.hist').evaluate(h => h.scrollTop), 0, 'the reader is at the top of the 2,200');
  await push(1);
  assert.equal(await pane.locator('.hist .col > [data-at]').count(), 2200, 'a step after Show earlier, read from its top, keeps the 2,200 the user asked for');
});

test('O127 review: a reader scrolled up inside a tall pending approval, with no step in view, still gets the next step', { timeout: 120000 }, async (t) => {
  const profile = await mkdtemp(path.join(os.tmpdir(), 'p9-o127c-'));
  const env = { ...process.env, P9_SAMPLE_DATA: '1' }; delete env.ELECTRON_RUN_AS_NODE;
  const app = await _electron.launch({ args: [path.join(root, 'apps/desktop/start.cjs'), '--user-data-dir=' + profile], env, timeout: 15000 });
  t.after(() => app.close());
  const page = await app.firstWindow({ timeout: 15000 });
  const errors = []; page.on('pageerror', e => { errors.push(e.message); console.log('PAGEERROR ' + e.message); });
  await shellReady(page, { timeout: 15000 });
  await page.evaluate(() => window.__setup({ writable: false }));
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1400, 900));
  const id = 's-claude-2';
  await page.evaluate(id => document.querySelector('#navList .row[data-chat="' + id + '"]')?.click(), id);
  const pane = page.locator(`#chats .pane[data-id="${id}"]`);
  await pane.locator('.hist').waitFor({ timeout: 5000 });
  // The approval card has no data-at: scrolled up inside it, no step block is in view, so the paint has no anchor.
  await page.evaluate(id => {
    const ev = [];
    for (let i = 0; i < 260; i++) ev.push(i % 2 ? { t: 'agent', text: `reply ${i}.` } : { t: 'user', text: `msg ${i}.` });
    ev.push({ t: 'approval', title: 'Edit a long file', diff: Array.from({ length: 90 }, (_, k) => ['add', 'line ' + k]), options: [['allow_once', 'Allow once'], ['reject', 'Deny']] });
    window.__o127c = ev; window.__sprint.set(id, { events: ev, pending: 'approval' });
  }, id);
  await pane.locator('.pending[aria-label="Approval"]').waitFor({ timeout: 5000 });
  const h = pane.locator('.hist');
  await h.evaluate(h => h.scrollTo({ top: h.scrollHeight - h.clientHeight - 100, behavior: 'instant' }));
  const seen = await h.evaluate(h => { const top = h.getBoundingClientRect().top, bottom = h.getBoundingClientRect().bottom;
    return [...h.querySelectorAll(':scope > .col > [data-at]')].filter(c => c.getBoundingClientRect().bottom > top && c.getBoundingClientRect().top < bottom).length; });
  assert.equal(seen, 0, 'no step block is in view (the card fills the pane), else this test proves nothing');
  await page.evaluate(id => { window.__o127c.splice(260, 0, { t: 'tool', title: 'Glob after', status: 'completed', output: 'hit' }); window.__sprint.set(id, { events: window.__o127c }); }, id);
  await pane.locator('.hist .col > [data-at]', { hasText: 'Glob after' }).waitFor({ state: 'attached', timeout: 5000 });
  assert.deepEqual(errors, [], 'the paint threw');
});

// The card room tests: a desktop window at the given width with the chat open on n plain steps. The folded macro card
// covers the text column at 1400 wide (a room above the text) and not at 1900 (no room).
async function roomChat(t, tag, width, n = 260) {
  const profile = await mkdtemp(path.join(os.tmpdir(), 'p9-o127' + tag + '-'));
  const env = { ...process.env, P9_SAMPLE_DATA: '1' }; delete env.ELECTRON_RUN_AS_NODE;
  const app = await _electron.launch({ args: [path.join(root, 'apps/desktop/start.cjs'), '--user-data-dir=' + profile], env, timeout: 15000 });
  t.after(() => app.close());
  const page = await app.firstWindow({ timeout: 15000 });
  const errors = []; page.on('pageerror', e => { errors.push(e.message); console.log('PAGEERROR ' + e.message); });
  await shellReady(page, { timeout: 15000 });
  const size = w => app.evaluate(({ BrowserWindow }, w) => BrowserWindow.getAllWindows()[0].setContentSize(w, 900), w);
  await size(width);
  const id = 's-claude-2';
  await page.evaluate(id => document.querySelector('#navList .row[data-chat="' + id + '"]')?.click(), id);
  const pane = page.locator(`#chats .pane[data-id="${id}"]`), h = pane.locator('.hist');
  await h.waitFor({ timeout: 5000 });
  await page.evaluate(([id, n]) => { const ev = []; for (let i = 0; i < n; i++) ev.push(i % 2 ? { t: 'agent', text: `reply ${i}.` } : { t: 'user', text: `msg ${i}.` }); window.__room = ev; window.__sprint.set(id, { events: ev }); }, [id, n]);
  const room = () => pane.evaluate(p => p.style.getPropertyValue('--pc-room'));
  // Waits until the pane has a room (any) or none; no catch, so a room that never comes fails here.
  const roomIs = has => page.waitForFunction(([id, has]) => { const r = document.querySelector(`#chats .pane[data-id="${id}"]`)?.style.getPropertyValue('--pc-room');
    return has ? !!r && r !== '0px' : r === '0px'; }, [id, has], { timeout: 5000 });
  const push = js => page.evaluate(([id, js]) => { new Function('ev', js)(window.__room); window.__sprint.set(id, { events: window.__room }); }, [id, js]);
  const offset = text => h.evaluate((h, text) => { const el = [...h.querySelectorAll(':scope > .col > *')].find(c => c.textContent.includes(text));
    return el ? Math.round(el.getBoundingClientRect().top - h.getBoundingClientRect().top) : null; }, text);
  const putAt = (text, y) => h.evaluate((h, [text, y]) => { const el = [...h.querySelectorAll(':scope > .col > *')].find(c => c.textContent.includes(text));
    h.scrollTo({ top: h.scrollTop + el.getBoundingClientRect().top - h.getBoundingClientRect().top - y, behavior: 'instant' }); }, [text, y]);
  // Resolves once the history has not scrolled for 10 frames in a row.
  const settle = () => h.evaluate(h => new Promise(r => { let last = -1, same = 0;
    const tick = () => { if (h.scrollTop === last) { if (++same >= 10) return r(); } else { same = 0; last = h.scrollTop; } requestAnimationFrame(tick); }; tick(); }));
  return { page, errors, pane, h, size, room, roomIs, push, offset, putAt, settle };
}

// The folded card's room above the text shrinks outside a paint (the window widened past where the card covers the column):
// a reader at the bottom stays at the bottom and keeps following new steps.
test('O127 card room: a reader at the bottom stays there when the window widens past the folded card', { timeout: 120000 }, async (t) => {
  const c = await roomChat(t, 'r', 1400, 120);
  await c.roomIs(true);
  assert.notEqual(await c.room(), '0px', 'the folded card covers the text column at 1400 wide (else this test proves nothing)');
  await c.h.evaluate(h => h.scrollTo({ top: h.scrollHeight, behavior: 'instant' }));
  await c.size(1900);
  await c.roomIs(false);
  await c.push(`ev.push({ t: 'agent', text: 'reply after.' })`);
  await c.pane.locator('.hist .col > [data-at]', { hasText: 'reply after.' }).waitFor({ timeout: 5000 });
  const gap = await c.h.evaluate(h => h.scrollHeight - h.scrollTop - h.clientHeight);
  assert.ok(gap < 24, `a reader at the bottom still follows after the room went: ${gap} px short`);
  assert.deepEqual(c.errors, [], 'the page threw');
});

// A hand scroll up made since the last paint, then the room grows outside a paint (the window narrowed): the reader still
// counts as reading up, so 250 new steps keep their block drawn where it was.
test('O127 card room grows: a hand scroll up since the last paint still holds the reader through 250 new steps', { timeout: 120000 }, async (t) => {
  const c = await roomChat(t, 'a', 1900);
  await c.roomIs(false);
  await c.push(`ev.push({ t: 'agent', text: 'reply at the bottom.' })`); // a paint with the reader at the bottom
  await c.putAt('reply 201.', 100);
  assert.equal(await c.offset('reply 201.'), 100, 'the reader starts at 100 px');
  await c.size(1400);
  await c.roomIs(true);
  await c.settle();
  assert.ok(Math.abs(await c.offset('reply 201.') - 100) <= 1, 'the room grew and the reader kept their text');
  await c.push(`for (let i = 0; i < 250; i++) ev.push({ t: 'tool', title: 'Glob ' + i, status: 'completed', output: 'hit' })`);
  const o = await c.offset('reply 201.');
  assert.ok(o !== null && Math.abs(o - 100) <= 1, `the reader's block moved or left the drawn window: ${o} px, was 100`);
  assert.deepEqual(c.errors, [], 'the page threw');
});

// A smooth scroll in the history (as a needs-you item does) still arrives when the room changes on its way.
test('O127 card room smooth: a smooth scroll on its way still arrives when the room grows', { timeout: 120000 }, async (t) => {
  const c = await roomChat(t, 'c', 1900);
  await c.roomIs(false);
  const to = await c.h.evaluate(h => { const el = [...h.querySelectorAll(':scope > .col > *')].find(c => c.textContent.includes('reply 101.'));
    const top = h.scrollTop + el.getBoundingClientRect().top - h.getBoundingClientRect().top - 100; h.scrollTo({ top, behavior: 'smooth' }); return top; });
  await c.size(1400);
  const left = await c.h.evaluate((h, to) => Math.abs(h.scrollTop - to), to);
  assert.ok(left > 200, `the scroll had already arrived when the window narrowed, so this test proves nothing: ${left} px left`);
  await c.roomIs(true);
  await c.settle();
  // It arrives at the place it set out for: the text there sits lower by at most the room that grew on the way.
  const o = await c.offset('reply 101.'), r = parseFloat(await c.room());
  assert.ok(o !== null && o >= 98 && o <= 100 + r + 2, `the smooth scroll stopped short: its target is at ${o} px, wanted 100 to ${100 + r}`);
  assert.deepEqual(c.errors, [], 'the page threw');
});

// A reader scrolled down less than the room when it grows: the chat's first lines end up clear of the card.
test('O127 card room near the top: the first lines are not left under the card when the room grows', { timeout: 120000 }, async (t) => {
  const c = await roomChat(t, 'd', 1900);
  await c.roomIs(false);
  await c.h.evaluate(h => h.scrollTo({ top: 20, behavior: 'instant' }));
  await c.size(1400);
  await c.roomIs(true);
  await c.settle();
  const gap = await c.pane.evaluate(p => Math.round(p.querySelector('.hist > .col > *').getBoundingClientRect().top - p.querySelector(':scope > .pcard').getBoundingClientRect().bottom));
  assert.ok(gap >= 0, `the chat's first lines are under the card: ${gap} px`);
  assert.deepEqual(c.errors, [], 'the page threw');
});

// Back to Chat Focus from Dev Focus: the chat pane has its Chat Focus width from the first frame, so the folded card
// never shows open on the way.
test('O127 card room focus: back in Chat Focus the pane never shows at the strip width and the card stays folded', { timeout: 120000 }, async (t) => {
  const c = await roomChat(t, 'e', 1400, 40);
  await c.roomIs(true);
  const chatW = await c.pane.evaluate(p => Math.round(p.getBoundingClientRect().width));
  await c.page.click('#rDev');
  await c.page.waitForFunction(() => document.querySelector('.lpanel').getBoundingClientRect().width < 60, null, { timeout: 5000 });
  // Each sample is taken after the frame's resize observers ran, so it is what that frame painted.
  const seen = await c.pane.evaluate(p => new Promise(r => { const out = [], ch = new MessageChannel();
    ch.port1.onmessage = () => { out.push({ w: Math.round(p.getBoundingClientRect().width), folded: p.querySelector(':scope > .pcard').dataset.folded });
      if (out.length >= 20) r(out); else requestAnimationFrame(() => ch.port2.postMessage(0)); };
    document.querySelector('#rChat').click(); requestAnimationFrame(() => ch.port2.postMessage(0)); }));
  const bad = seen.filter(s => Math.abs(s.w - chatW) > 1 || s.folded !== 'true');
  assert.deepEqual(bad, [], `frames back in Chat Focus at another width (Chat Focus is ${chatW} px) or with the card open`);
  assert.deepEqual(c.errors, [], 'the page threw');
});
