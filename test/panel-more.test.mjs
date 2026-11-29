// N1 step 2 (points 1, 2, 5, 6, 7), the parts panel.test.mjs does not cover: the line of help with no project, Show more,
// Ctrl Tab to the chat shown before, Split on the last two chats shown, a drag onto a project (with Undo), the width kept
// over a restart, the fold to the strip under 1000 px, and each agent's icon from its one module.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { _electron } from '@playwright/test';
import { daemon, http, authenticated, root } from './helpers.mjs';
import { agentIcon } from '../apps/web/src/agent-icons.mjs';

const fake = path.join(root, 'test/fake-acp-agent.mjs');
const call = (instance, route, method = 'GET', body) => http({ socketPath: path.join(instance.state, 'daemon.sock'), route, method,
  headers: { ...authenticated(instance.credentials), ...(body === undefined ? {} : { 'content-type': 'application/json', 'x-p9-op': randomUUID() }) },
  body: body === undefined ? undefined : JSON.stringify(body) }).then((r) => ({ status: r.status, ...JSON.parse(r.text) }));
const until = async (check, what, ms = 15000) => {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise((resolve) => setTimeout(resolve, 200))) if (await check()) return;
  assert.fail('timed out: ' + what);
};
const conv = async (instance, id) => (await call(instance, '/chat')).conversations.find((c) => c.id === id);
const ended = (instance, id) => until(async () => (await call(instance, '/chat/events?after=0&only=' + id)).events.some((e) => e.type === 'turn-end'), id + ' answered');

async function launch(t, instance, profile) {
  profile ??= path.join(await mkdtemp(path.join(os.tmpdir(), 'p9-panel-')), 'profile');
  const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE;
  const app = await _electron.launch({ args: [path.join(root, 'apps/desktop/start.cjs'), '--state', instance.state, '--user-data-dir=' + profile], env, chromiumSandbox: true, timeout: 20000 });
  const proc = app.process();
  t.after(async () => { await Promise.race([app.close(), new Promise((resolve) => setTimeout(resolve, 15000))]); proc.kill(); });
  const page = await app.firstWindow();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.setViewportSize({ width: 1400, height: 900 }).catch(() => {});
  await page.locator('#dataNote', { hasText: 'Chat live' }).waitFor({ timeout: 20000 });
  return { app, page, errors, profile };
}
const zoneOf = (page, id) => page.evaluate((id) => document.querySelector(`#navList .row[data-chat="${id}"]`)?.closest('[data-zone]')?.dataset.zone ?? null, id);
const panes = (page) => page.evaluate(() => [...document.querySelectorAll('#chats .pane')].map((p) => p.dataset.id));
const centre = async (locator) => { const b = await locator.boundingBox(); return [b.x + b.width / 2, b.y + b.height / 2]; };

test('panel: help with no project, Show more, Ctrl Tab, Split, drag with Undo, width kept, narrow fold, agent icons', { timeout: 240000 }, async (t) => {
  const instance = await daemon(t, undefined, false, async () => ({ args: ['--acp-override', fake] }));

  // No project yet: one line of help in place of the list.
  const one = await launch(t, instance);
  await one.page.locator('#navList .pempty', { hasText: 'Projects keep chats, instructions and files together.' }).waitFor({ timeout: 10000 });
  await one.app.close();

  await mkdir(path.join(instance.workspace, 'big'), { recursive: true });
  const made = await call(instance, '/projects', 'POST', { name: 'Big', work: { kind: 'linked', folder: 'big' } });
  assert.equal(made.status, 201, JSON.stringify(made));
  const big = made.project.id;
  const create = async (body, text) => {
    const r = await call(instance, '/chat', 'POST', { provider: 'claude', ...body });
    assert.equal(r.status, 201, JSON.stringify(r));
    await call(instance, '/chat/' + r.conversation + '/prompt', 'POST', { text }); await ended(instance, r.conversation);
    return r.conversation;
  };
  for (let i = 1; i <= 7; i++) await create({ project: big }, 'title Big chat ' + i);
  const first = await create({}, 'title First chat'), second = await create({}, 'title Second chat');

  const two = await launch(t, instance, one.profile);
  const { page } = two;
  const kids = () => page.locator(`#navList [data-zone="${big}"] .row[data-chat]`).count();

  // Show more: five chats under a project, then the rest.
  await until(async () => (await kids()) === 5, 'five chats under Big');
  await page.locator(`#navList [data-showmore="${big}"]`, { hasText: 'Show 2 more' }).click();
  await until(async () => (await kids()) === 7, 'seven after Show more');
  await page.locator(`#navList [data-showmore="${big}"]`, { hasText: 'Show fewer' }).waitFor({ timeout: 5000 });

  // Ctrl Tab flips to the chat shown before; Split shows the last two shown.
  await page.locator(`#navList .row[data-chat="${first}"]`).click();
  await page.locator(`#chats .pane[data-id="${first}"]`).waitFor({ timeout: 10000 });
  await page.locator(`#navList .row[data-chat="${second}"]`).click();
  await page.locator(`#chats .pane[data-id="${second}"]`).waitFor({ timeout: 10000 });
  await page.locator('#chats .hist').first().click({ position: { x: 5, y: 5 } });
  await page.keyboard.press('Control+Tab');
  await until(async () => (await panes(page)).join() === first, 'Ctrl Tab showed the first chat (' + (await panes(page)) + ')');
  await page.keyboard.press('Control+Tab');
  await until(async () => (await panes(page)).join() === second, 'Ctrl Tab back to the second chat');
  await page.locator(`#chats .pane[data-id="${second}"] [data-tool="split"]`).click();
  await until(async () => (await panes(page)).sort().join() === [first, second].sort().join(), 'Split shows the last two chats (' + (await panes(page)) + ')');
  await page.locator(`#chats .pane[data-id="${second}"] [data-tool="split"]`).click();
  await until(async () => (await panes(page)).length === 1, 'Split off');

  // Drag the first chat onto Big: it moves on the daemon; Undo puts it back.
  const [x0, y0] = await centre(page.locator(`#navList .row[data-chat="${first}"]`));
  const [x1, y1] = await centre(page.locator(`#navList .row.proj[data-proj="${big}"]`));
  await page.mouse.move(x0, y0); await page.mouse.down();
  await page.mouse.move(x0 + 10, y0 - 10, { steps: 3 }); await page.mouse.move(x1, y1, { steps: 8 });
  await page.locator('.lp-ghost .to', { hasText: 'Move to Big' }).waitFor({ timeout: 5000 });
  await page.mouse.up();
  await until(async () => (await conv(instance, first))?.project === big, 'the drag moved it on the daemon');
  await page.locator('.lp-toast button', { hasText: 'Undo' }).click();
  await until(async () => (await conv(instance, first))?.project == null, 'Undo moved it back');
  await until(async () => (await zoneOf(page, first)) === '', 'listed under Chats again');
  // The drop goes to the zone under the release, not the last move's: dragged onto Big, released over the chat pane, it stays.
  const [a0, b0] = await centre(page.locator(`#navList .row[data-chat="${first}"]`));
  await page.mouse.move(a0, b0); await page.mouse.down();
  await page.mouse.move(a0 + 10, b0 - 10, { steps: 3 }); await page.mouse.move(x1, y1, { steps: 8 });
  await page.locator('.lp-ghost .to', { hasText: 'Move to Big' }).waitFor({ timeout: 5000 });
  const [px, py] = await centre(page.locator('#chats'));
  await page.evaluate(([x, y]) => dispatchEvent(new PointerEvent('pointerup', { pointerId: 1, isPrimary: true, pointerType: 'mouse', clientX: x, clientY: y })), [px, py]);
  await page.mouse.up(); await page.waitForTimeout(500);
  assert.equal((await conv(instance, first))?.project ?? null, null, 'a release off every project moves nothing');
  assert.equal(await page.locator('.lp-ghost').count(), 0, 'the drag ended');
  // The window losing focus mid-drag puts the row back: a release over Big afterwards moves nothing.
  await page.mouse.move(a0, b0); await page.mouse.down();
  await page.mouse.move(a0 + 10, b0 - 10, { steps: 3 }); await page.mouse.move(x1, y1, { steps: 8 });
  await page.locator('.lp-ghost .to', { hasText: 'Move to Big' }).waitFor({ timeout: 5000 });
  await page.evaluate(() => dispatchEvent(new Event('blur')));
  assert.equal(await page.locator('.lp-ghost').count(), 0, 'blur ends the drag');
  await page.mouse.up(); await page.waitForTimeout(500);
  assert.equal((await conv(instance, first))?.project ?? null, null, 'a release after blur moves nothing');
  // Another window moves the chat while its menu is open: the More drawn in the new place reads open; Escape closes the menu, and that More reads closed and gets focus.
  await page.locator(`#navList .more[data-more="${first}"]`).click();
  await page.locator('.lp-menu').waitFor({ timeout: 5000 });
  assert.equal((await call(instance, '/chat/' + first + '/project', 'POST', { project: big })).status, 200);
  await until(async () => (await zoneOf(page, first)) === big, 'the other window\'s move redrew the row under Big');
  const moreBtn = page.locator(`#navList .more[data-more="${first}"]`);
  assert.equal(await moreBtn.getAttribute('aria-expanded'), 'true', 'the redrawn More reads open while its menu is');
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('.lp-menu').count(), 0, 'Escape closes the menu');
  assert.equal(await moreBtn.getAttribute('aria-expanded'), 'false', 'the More in its new place reads closed');
  assert.ok(await moreBtn.evaluate((el) => el === document.activeElement), 'focus goes back to the More in its new place');

  // Width: the grip's End key makes it widest; a restart keeps it.
  await page.locator('#nav .p-grip').focus();
  await page.keyboard.press('End');
  assert.equal(await page.evaluate(() => document.querySelector('#nav').style.getPropertyValue('--pw')), '420px');
  await two.app.close();
  // A chat waiting on an approval says so in its header (Waiting on you, not Running).
  const asks = (await call(instance, '/chat', 'POST', { provider: 'claude' })).conversation;
  await call(instance, '/chat/' + asks + '/prompt', 'POST', { text: 'permission' });
  await until(async () => (await call(instance, '/chat/events?after=0&only=' + asks)).events.some((e) => e.type === 'approval'), 'the chat asks for approval');
  const three = await launch(t, instance, one.profile);
  await three.page.locator(`#navList .row[data-chat="${asks}"]`).click();
  const needs = three.page.locator(`#chats .pane[data-id="${asks}"] .ptool .state[data-s="needs"]`, { hasText: 'Waiting on you' });
  await needs.waitFor({ timeout: 10000 });
  // In a split pane the header is narrow; the label stays on one line (it wrapped to two before).
  await three.page.locator(`#chats .pane[data-id="${asks}"] [data-tool="split"]`).click();
  await until(async () => (await panes(three.page)).length === 2, 'split shows two panes');
  const h = await needs.evaluate((el) => el.getBoundingClientRect().height / parseFloat(getComputedStyle(el).fontSize));
  assert.ok(h < 1.8, '"Waiting on you" stays on one line in a split pane (height ' + h.toFixed(2) + ' em)');
  await three.page.locator(`#chats .pane[data-id="${asks}"] [data-tool="split"]`).click();
  await until(async () => (await panes(three.page)).length === 1, 'split off again');
  // Row marks by shape: a hand for the waiting chat, a ring for a running one; hovering a row shows its time beside Stop and ⋯.
  await three.page.locator(`#navList .row[data-chat="${asks}"] .mk-needs svg`).waitFor({ state: 'attached', timeout: 5000 }); // shown, it is in the time's place; the clicked row has focus, so the time shows
  const row = three.page.locator(`#navList .row[data-chat="${second}"]`);
  await row.locator('.mk-run').waitFor({ state: 'attached', timeout: 5000 });
  // The list can still grow or reorder above this row after the hover (a late render), so the row slides out from under the
  // parked mouse; Chromium drops :hover at the next frame and .when is display:none without it (a 40 px shift plus two frames
  // gives the CI null box). So hover and read the boxes together, again until both are there.
  let when, stopAt;
  await until(async () => {
    await row.hover();
    [when, stopAt] = [await row.locator('.when').boundingBox(), await three.page.locator(`#navList .rstop[data-stop="${second}"]`).boundingBox()];
    return when && stopAt;
  }, 'the time shows on hover', 5000);
  assert.ok(when.x + when.width <= stopAt.x, 'the time sits left of Stop, not under it');
  assert.equal(await three.page.evaluate(() => document.querySelector('#nav').style.getPropertyValue('--pw')), '420px', 'the width after a restart');

  // Under 1000 px it folds to the strip by itself, and opens again when the window is wide.
  await three.page.setViewportSize({ width: 960, height: 760 });
  await three.page.locator('#nav[data-collapsed]').waitFor({ timeout: 5000 });
  // On the strip, each chat's head is the agent's icon from agent-icons.mjs (the one place it is drawn).
  const same = await three.page.evaluate(([id, icon]) => {
    const b = document.querySelector(`#rBots .bot[data-chat="${id}"] > svg`), d = document.createElement('div'); d.innerHTML = icon;
    return !!b && b.outerHTML === d.firstElementChild.outerHTML;
  }, [second, agentIcon('claude')]);
  assert.ok(same, 'the strip head is agentIcon("claude")');
  await three.page.setViewportSize({ width: 1400, height: 900 });
  await three.page.locator('#nav:not([data-collapsed])').waitFor({ timeout: 5000 });

  assert.deepEqual([...one.errors, ...two.errors, ...three.errors], []);
  console.log('PASS panel-more: help line with no project, Show more 5 then 7, Ctrl Tab both ways, Split on the last two, drag onto a project and Undo agreed with the daemon, width kept over a restart, Needs you in the header, row marks and the time on hover, fold under 1000 px, strip head from agent-icons');
});

test('worker toggle follows an open group', { timeout: 5000 }, async () => {
  const { nested } = await import('../apps/web/src/panel.mjs');
  const rows = [{ id: 'lead' }, ...Array.from({ length: 4 }, (_, i) => ({ id: `worker${i}`, parent: 'lead' }))];
  const opened = nested(rows, { lead: true });
  assert.equal(opened.at(-1).fold, 'lead');
  assert.equal(opened[1].s.id, 'worker0');
  assert.equal(nested(rows, { lead: false })[1].fold, 'lead');
});

 test('project cut preserves workers of the first five chats', { timeout: 5000 }, async () => {
  const { nested, cutTree } = await import('../apps/web/src/panel.mjs');
  const chats = Array.from({ length: 7 }, (_, i) => ({ id: `chat${i}` }));
  const workers = Array.from({ length: 4 }, (_, i) => ({ id: `worker${i}`, parent: 'chat0' }));
  const result = cutTree(nested([...chats, ...workers], { chat0: true }), false);
  assert.equal(result.count, 7);
  const closed = cutTree(nested([...chats, ...workers], { chat0: false }), false);
  assert.equal(closed.rows[1].fold, 'chat0');
  assert.equal(closed.count - 5, 2);
  assert.deepEqual(result.rows.filter(e => e.s).map(e => e.s.id), ['chat0', 'worker0', 'worker1', 'worker2', 'worker3', 'chat1', 'chat2', 'chat3', 'chat4']);
  assert.equal(result.rows.at(-1).s.id, 'chat4');
});

// O304: the strip is one list in the owner's order (a stopped chat with an unseen result keeps its place among the live ones),
// and a project's cut of five never hides a chat that waits on the owner.
test('O304 strip order and the cut: a stopped unseen chat keeps its place; a waiting chat is never under Show more', { timeout: 5000 }, async () => {
  const { stripChats, nested, cutTree } = await import('../apps/web/src/panel.mjs');
  const strip = stripChats([{ id: 'old-live', state: 'idle', said: 1 }, { id: 'stopped-unread', state: 'stopped', done: true, said: 3 }, { id: 'live', state: 'running', said: 2 },
    { id: 'stopped-read', state: 'stopped', said: 9 }, { id: 'failed', state: 'stopped', failed: true, said: 4 }, { id: 'archived', state: 'idle', archived: true, said: 8 }]);
  assert.deepEqual(strip.map(s => s.id), ['failed', 'stopped-unread', 'live', 'old-live']);
  const chats = Array.from({ length: 8 }, (_, i) => ({ id: `chat${i}`, ...(i === 6 && { pending: {} }) }));
  const cut = cutTree(nested([...chats, { id: 'w', parent: 'chat6' }], { chat6: true }), false);
  assert.deepEqual(cut.rows.map(e => e.s.id), ['chat0', 'chat1', 'chat2', 'chat3', 'chat4', 'chat6', 'w']);
  assert.equal(cut.more, 2);
  assert.equal(cutTree(nested(chats, {}), true).more, 0);
  // #604 r2 (O293): an idle lead past the first five whose worker waits stays above the cut, and a folded group of more
  // than three workers opens for a waiting one (two levels down too).
  const idle = Array.from({ length: 8 }, (_, i) => ({ id: `chat${i}` }));
  const kids = [{ id: 'w1', parent: 'chat6' }, { id: 'w2', parent: 'chat6' }, { id: 'w3', parent: 'chat6' }, { id: 'w4', parent: 'chat6' }, { id: 'deep', parent: 'w4', pending: {} }];
  const held = cutTree(nested([...idle, ...kids], {}), false);
  assert.deepEqual(held.rows.filter(e => e.s).map(e => e.s.id), ['chat0', 'chat1', 'chat2', 'chat3', 'chat4', 'chat6', 'w1', 'w2', 'w3', 'w4', 'deep']);
  assert.equal(held.more, 2);
});

// #607 r1 #3 (the owner: a pin always shows its chat) and #619 r1 #2: a pinned worker opens its folded group and keeps its
// idle lead above the five-row cut, as a waiting one does; the fold row of a group held open says so (the Hide is disabled).
test('a pinned worker opens its group past the cut; a held group\'s fold row is marked held', { timeout: 5000 }, async () => {
  const { nested, cutTree } = await import('../apps/web/src/panel.mjs');
  const idle = Array.from({ length: 8 }, (_, i) => ({ id: `chat${i}` }));
  const kids = [1, 2, 3, 4].map(i => ({ id: `w${i}`, parent: 'chat6', ...(i === 3 && { pinned: true }) }));
  const cut = cutTree(nested([...idle, ...kids], { chat6: false }), false);
  assert.deepEqual(cut.rows.filter(e => e.s).map(e => e.s.id), ['chat0', 'chat1', 'chat2', 'chat3', 'chat4', 'chat6', 'w1', 'w2', 'w3', 'w4']);
  assert.equal(cut.more, 2);
  const fold = cut.rows.find(e => e.fold === 'chat6');
  assert.equal(fold.open, true); assert.equal(fold.held, true);
  // The same group with nothing pinned: closed when the owner closed it; opened by hand it is not held, so Hide works.
  const plain = [...idle, ...kids.map(({ pinned, ...k }) => k)];
  assert.deepEqual(cutTree(nested(plain, { chat6: false }), false).rows.filter(e => e.s).map(e => e.s.id), ['chat0', 'chat1', 'chat2', 'chat3', 'chat4']);
  assert.equal(nested(plain, { chat6: true }).find(e => e.fold === 'chat6').held, false);
});
