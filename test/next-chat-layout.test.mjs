import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';

const root = fileURLToPath(new URL('../', import.meta.url));
const distDir = path.join(root, 'apps/web/dist');
const MIME = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2', '.woff': 'font/woff',
};

async function startStaticDist(t) {
  const server = http.createServer(async (req, res) => {
    const pathname = new URL(req.url, 'http://127.0.0.1').pathname;
    let filePath = path.join(distDir, pathname === '/' ? 'index.html' : pathname);
    try {
      const s = await stat(filePath);
      if (s.isDirectory()) filePath = path.join(filePath, 'index.html');
      res.writeHead(200, { 'Content-Type': MIME[path.extname(filePath)] || 'application/octet-stream' });
      res.end(await readFile(filePath));
    } catch {
      res.writeHead(404);
      res.end('not found');
    }
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  return server.address().port;
}

describe('the chat layout', { concurrency: 2 }, () => {
test('/next v4 chat layout: floating overlay clearance, model menu, project switcher, state groups, round stop, and 390px bounds', { timeout: 60000 }, async (t) => {
  const port = await startStaticDist(t);
  const browser = await chromium.launch();
  t.after(() => browser.close());

  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  const pageErrors = [];
  page.on('pageerror', (e) => pageErrors.push(e.message));

  await page.goto(`http://127.0.0.1:${port}/next/`, { waitUntil: 'networkidle' });
  await page.evaluate(() => document.fonts.ready);

  // 1. Inter and JetBrains Mono loaded, pure black void, dock bg = page bg, no bottom-right context ring in composer footer
  const themeInfo = await page.evaluate(() => ({
    loaded: [...new Set([...document.fonts].filter((f) => f.status === 'loaded').map((f) => f.family))],
    bodyFont: getComputedStyle(document.body).fontFamily,
    bodyBg: getComputedStyle(document.body).backgroundColor,
    dockBg: getComputedStyle(document.querySelector('[data-slot="chat-dock"]')).backgroundColor,
    composerFooterRingCount: document.querySelectorAll('[data-slot="composer-footer"] [data-slot="context-ring"]').length,
  }));
  assert.ok(themeInfo.loaded.some((f) => /Inter/i.test(f)), `Inter font must load; got ${themeInfo.loaded.join(', ')}`);
  assert.ok(themeInfo.loaded.some((f) => /JetBrains Mono/i.test(f)), `JetBrains Mono must load; got ${themeInfo.loaded.join(', ')}`);
  assert.match(themeInfo.bodyFont, /Inter/i, 'body must use Inter');
  assert.equal(themeInfo.bodyBg, 'rgb(0, 0, 0)', 'page background must be full black #000');
  assert.equal(themeInfo.dockBg, themeInfo.bodyBg, 'dock background must equal page background');
  assert.equal(themeInfo.composerFooterRingCount, 0, 'separate spinner/ring at bottom right of composer must be removed');

  // 2. Composer taller than Solid Glass default + AskCard fully visible above dock + Workspace card padding
  // The goal bar loads late and makes the dock taller, and the thread follows. This checks the settled layout: the bar in, one frame painted.
  await page.waitForSelector('[data-slot="goal-bar"]');
  await page.evaluate(() => new Promise((painted) => requestAnimationFrame(() => setTimeout(painted))));
  const dockGeometry = await page.evaluate(() => {
    const scroll = document.querySelector('[data-slot="thread-scroll"]')?.getBoundingClientRect();
    const dock = document.querySelector('[data-slot="chat-dock"]')?.getBoundingClientRect();
    const ask = document.querySelector('[data-slot="ask-card"]')?.getBoundingClientRect();
    const macros = document.querySelector('[data-slot="workspace-panel"]')?.getBoundingClientRect();
    const usage = document.querySelector('[data-slot="usage-pace"]')?.getBoundingClientRect();
    const comp = document.querySelector('[data-slot="composer"]')?.getBoundingClientRect();
    return {
      scrollBottom: scroll?.bottom ?? 0,
      scrollTop: scroll?.top ?? 0,
      dockTop: dock?.top ?? 0,
      askTop: ask?.top ?? 0,
      askBottom: ask?.bottom ?? 0,
      usageLeftInset: macros && usage ? usage.left - macros.left : 0,
      usageRightInset: macros && usage ? macros.right - usage.right : 0,
      composerHeight: comp?.height ?? 0,
    };
  });
  // The controls have their own row under the text, so the box keeps its height without a tall text area.
  assert.ok(dockGeometry.composerHeight >= 80, 'composer must remain taller than default: ' + dockGeometry.composerHeight);
  assert.ok(dockGeometry.scrollBottom <= dockGeometry.dockTop + 1, 'thread scroll must not sit under dock');
  assert.ok(dockGeometry.askBottom > 0 && dockGeometry.askBottom <= dockGeometry.dockTop + 1, 'AskCard must be visible above dock');
  assert.ok(dockGeometry.usageLeftInset >= 10 && dockGeometry.usageRightInset >= 10, 'usage inside the Workspace card must have horizontal padding');

  // 3. One list of chats (pinned first, running ones in place with their spinner): the first 10, then Show 4 more
  const cards = page.locator('[data-slot="sidebar-chats"] [data-slot="sidebar-thread-card"]');
  assert.equal(await cards.count(), 10, 'the list shows the first 10 of the 14 open chats');
  assert.match((await cards.first().textContent()) || '', /P9 0\.1\.9 Coordinator/, 'the pinned chat is first');
  assert.match((await cards.nth(1).textContent()) || '', /Working/, 'a running chat keeps its Working spinner in its own row');
  const showMoreBtn = page.locator('[data-slot="sidebar-show-more"]');
  assert.equal(await showMoreBtn.isVisible(), true, 'the list caps at 10 and shows Show N more');
  assert.match((await showMoreBtn.textContent()) || '', /Show 4 more/);

  // 4. Project switcher filters sidebar list and updates counts
  await page.click('[data-slot="project-switcher-trigger"]');
  await page.waitForTimeout(150);
  assert.equal(await page.locator('[data-slot="project-switcher-popover"]').isVisible(), true, 'project switcher popover must open');
  await page.locator('[data-slot="project-switcher-popover"] [data-slot="command-item"]', { hasText: 'Dockyard' }).click();
  await page.waitForTimeout(150);
  assert.match((await page.locator('[data-slot="project-switcher-trigger"]').textContent()) || '', /Dockyard/);
  assert.equal(await cards.count(), 2, 'Dockyard has 2 chats');

  // Switch back to All projects
  await page.click('[data-slot="project-switcher-trigger"]');
  await page.waitForTimeout(150);
  await page.locator('[data-slot="project-switcher-popover"] [data-slot="command-item"]', { hasText: 'All projects' }).click();
  await page.waitForTimeout(150);
  assert.equal(await cards.count(), 10);

  // 5. Model menu opens, picks a model and effort, and chip text updates
  const modelTrigger = page.locator('[data-slot="model-menu-trigger"]');
  assert.match((await modelTrigger.textContent()) || '', /Model Large · High/);
  await modelTrigger.click();
  await page.waitForTimeout(150);
  assert.equal(await page.locator('[data-slot="model-menu-popover"]').isVisible(), true, 'model menu popover must open');
  await page.locator('[data-slot="model-menu-popover"] [data-slot="command-item"]', { hasText: 'Model Balanced' }).click();
  await page.locator('[data-slot="model-reasoning-column"] button[data-effort="xhigh"]').click();
  await page.waitForTimeout(100);
  assert.match((await modelTrigger.textContent()) || '', /Model Balanced · Extra High/, 'model menu chip must update after picking model and effort');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(150);

  // 6. Composer while running: send becomes a round Stop, grey at rest (next-colour-touches covers its red).
  await cards.filter({ hasText: 'Working' }).first().click();
  await page.waitForTimeout(150);
  const stopBtnInfo = await page.evaluate(() => {
    const btn = document.querySelector('[data-slot="composer"] button[aria-label="Stop"]');
    if (!btn) return null;
    const probe = document.createElement('i');
    probe.style.backgroundColor = 'var(--destructive)';
    btn.parentElement.appendChild(probe);
    const red = getComputedStyle(probe).backgroundColor;
    probe.remove();
    const cs = getComputedStyle(btn);
    return { radius: parseFloat(cs.borderRadius), bg: cs.backgroundColor, red };
  });
  assert.ok(stopBtnInfo, 'running chat must show Stop button in composer');
  assert.ok(stopBtnInfo.radius >= 16, `Stop button must be round (radius=${stopBtnInfo.radius})`);
  assert.notEqual(stopBtnInfo.bg, stopBtnInfo.red, 'Stop is not red at rest');

  // Switch back to Coordinator thread
  await page.locator('[data-slot="sidebar-chats"] [data-slot="sidebar-thread-card"]', { hasText: 'P9 0.1.9 Coordinator' }).click();
  await page.waitForTimeout(150);

  // 7. (a) Floating overlay + Workspace card stability + left x unchanged + zero thread text nodes intersecting panel box (1440 & 1200)
  const macrosBefore = await page.locator('[data-slot="workspace-panel"]').boundingBox();
  const mainBefore = await page.locator('[data-slot="chat-main"]').boundingBox();
  const colBefore = await page.locator('[data-slot="thread-column"]').boundingBox();
  assert.ok(macrosBefore && mainBefore && colBefore);

  await page.click('[data-slot="workspace-folder-btn"]');
  await page.waitForTimeout(260);
  const filesBox = await page.locator('[data-slot="files-panel"]').boundingBox();
  const macrosWithFiles = await page.locator('[data-slot="workspace-panel"]').boundingBox();
  const mainWithFiles = await page.locator('[data-slot="chat-main"]').boundingBox();
  const colWithFiles = await page.locator('[data-slot="thread-column"]').boundingBox();
  assert.ok(filesBox && filesBox.y >= macrosWithFiles.y + macrosWithFiles.height - 2, 'Files must stack below the Workspace card');
  assert.ok(Math.abs(macrosWithFiles.y - macrosBefore.y) <= 1 && Math.abs(macrosWithFiles.x - macrosBefore.x) <= 1, 'the Workspace card must not move');
  assert.ok(Math.abs(mainWithFiles.width - mainBefore.width) <= 1, 'chat-main box must not change');
  assert.ok(Math.abs(colWithFiles.x - colBefore.x) <= 1, 'thread-column left x must not change at 1440');

  // Verify top fade element renders visibly
  const fadeTop = await page.locator('[data-slot="thread-fade-top"]').boundingBox();
  assert.ok(fadeTop && fadeTop.height >= 40, `top thread fade must render visibly (height=${fadeTop?.height ?? 0})`);

  // At 1200x800 with Files open: left x stays fixed across panel toggle, NO thread text node intersects any right panel, and Files sits above dock
  await page.setViewportSize({ width: 1200, height: 800 });
  await page.waitForTimeout(300);
  const col1200Open = await page.locator('[data-slot="thread-column"]').boundingBox();
  const overlap1200 = await page.evaluate(() => {
    const panels = [...document.querySelectorAll('[data-slot="right-panel-column"] [data-slot="panel"]')]
      .map((el) => el.getBoundingClientRect());
    const col = document.querySelector('[data-slot="thread-column"]');
    const walker = document.createTreeWalker(col, NodeFilter.SHOW_TEXT);
    const hits = [];
    let node;
    while ((node = walker.nextNode())) {
      if (!node.textContent || !node.textContent.trim()) continue;
      const range = document.createRange();
      range.selectNodeContents(node);
      for (const r of range.getClientRects()) {
        if (r.width <= 0 || r.height <= 0) continue;
        for (const p of panels) {
          const ix = Math.min(r.right, p.right) - Math.max(r.left, p.left);
          const iy = Math.min(r.bottom, p.bottom) - Math.max(r.top, p.top);
          if (ix > 1 && iy > 1) {
            hits.push({ text: node.textContent.trim().slice(0, 30), rRight: Math.round(r.right), pLeft: Math.round(p.left) });
          }
        }
      }
    }
    const parseZ = (el) => {
      const z = parseInt(getComputedStyle(el).zIndex, 10);
      return Number.isFinite(z) ? z : 0;
    };
    const asideZ = parseZ(document.querySelector('[data-slot="right-panel-column"]'));
    const dockZ = parseZ(document.querySelector('[data-slot="chat-dock"]'));
    return { hits, asideZ, dockZ };
  });
  assert.deepEqual(overlap1200.hits, [], `no thread text node may intersect right panels at 1200px: ${JSON.stringify(overlap1200.hits)}`);
  assert.ok(overlap1200.asideZ > overlap1200.dockZ, `right panels z-index (${overlap1200.asideZ}) must sit above dock (${overlap1200.dockZ})`);

  // Close Files and the Workspace card at 1200px and confirm left x stays unchanged (<= 1px) while right edge expands back
  await page.click('[data-slot="workspace-folder-btn"]');
  await page.click('button[aria-label="Toggle side cards"]');
  await page.waitForTimeout(300);
  const col1200Closed = await page.locator('[data-slot="thread-column"]').boundingBox();
  assert.ok(Math.abs(col1200Open.x - col1200Closed.x) <= 1,
    `thread-column left x must stay unchanged at 1200px when panels close (${col1200Open.x} -> ${col1200Closed.x})`);
  assert.ok(col1200Closed.width > col1200Open.width + 80,
    `thread-column right edge should expand when overlapping panels close (${col1200Open.width} -> ${col1200Closed.width})`);

  // Restore 1440px and the Workspace card open
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.click('button[aria-label="Toggle side cards"]');
  await page.waitForTimeout(260);

  // The theme's pill shadow hides a ring drawn as a shadow, so a keyboard-focused answer draws an outline.
  { const answer = page.locator('[data-slot="ask-card"] button').first(); await page.keyboard.press('Shift'); await answer.focus(); assert.equal(await answer.evaluate((e) => getComputedStyle(e).outlineStyle), 'solid', 'a focused Ask answer shows it has the keyboard'); await answer.evaluate((e) => e.blur()); }

  // 7b. One Workspace card: macros and usage are sections inside it, not a card of their own; git, Initialize Git, Open in Dev
  const wsBox = await page.locator('[data-slot="workspace-panel"]').boundingBox();
  assert.ok(wsBox, 'Workspace panel must open');
  assert.equal(await page.locator('[data-slot="macros-panel"]').count(), 0, 'no separate Usage & Macros card');
  assert.equal(await page.locator('[data-slot="workspace-panel"] [data-slot="macro-card"]').count(), 1, 'macros sit in the Workspace card');
  assert.equal(await page.locator('[data-slot="workspace-panel"] [data-slot="usage-pace"]').count(), 1, 'usage sits in the Workspace card');
  // L87: project scripts are the Macros above, so the card has no scripts list of its own; Session became Workers.
  assert.equal(await page.locator('[data-slot="workspace-scripts"], [data-slot="workspace-script-row"]').count(), 0, 'no scripts list');
  assert.match((await page.locator('[data-slot="workspace-git-status"]').textContent()) || '', /next\/chat-layout/);

  // Top bar is calm: no panel pills, no server picker; one side-card toggle
  assert.equal(await page.locator('header [data-slot="panel-toggle-group"], header [data-slot="server-picker"]').count(), 0, 'top bar has no panel pills or server picker');
  assert.equal(await page.locator('header button[aria-label="Toggle side cards"]').count(), 1);

  // Background tasks: 2 running = accordion row on the Workspace card; 1 = plain row; 0 = hidden
  const tasksRow = page.locator('[data-slot="workspace-tasks"]');
  assert.match((await tasksRow.textContent()) || '', /2 background tasks/);
  await tasksRow.locator('[data-slot="collapsible-trigger"]').click();
  await page.waitForTimeout(200);
  assert.equal(await page.locator('[data-slot="workspace-task-row"]:visible').count(), 2, 'accordion lists both running tasks');
  // A task's Stop is grey until pointed at. Only the preview has one: no live agent takes a stop for one task.
  const taskStop = page.locator('button[aria-label="Stop Index workspace search"]');
  const redNow = (stop = taskStop) => stop.evaluate((el) => { const i = el.appendChild(document.createElement('i')); i.style.color = 'var(--destructive)'; const same = getComputedStyle(i).color === getComputedStyle(el).color; i.remove(); return same; });
  assert.equal(await redNow(), false, 'a task\'s Stop is not red at rest');
  await taskStop.hover();
  for (let i = 0; i < 40 && !await redNow(); i++) await page.waitForTimeout(50);
  assert.equal(await redNow(), true, 'and red under the pointer');
  // A running macro's Stop is the same: grey at rest, red under the pointer.
  await page.locator('[data-slot="macro-card"] button', { hasText: 'Run Test Suite' }).click();
  const macroStop = page.locator('button[aria-label="Stop Run Test Suite"]');
  const cardShots = async (name) => {
    if (process.env.GITHUB_ACTIONS) return;
    for (const theme of ['dark', 'light']) {
      await page.evaluate((dark) => document.documentElement.classList.toggle('dark', dark), theme === 'dark');
      await page.waitForTimeout(300);
      console.log(`P9_SHOT macro-stop-${name}-${theme} ` + (await page.locator('[data-slot="macro-card"]').screenshot()).toString('base64'));
    }
    await page.evaluate(() => document.documentElement.classList.add('dark'));
  };
  await page.mouse.move(5, 5);
  await page.waitForTimeout(300);
  assert.equal(await redNow(macroStop), false, 'a macro\'s Stop is not red at rest');
  await cardShots('rest');
  await macroStop.hover();
  for (let i = 0; i < 40 && !await redNow(macroStop); i++) await page.waitForTimeout(50);
  assert.equal(await redNow(macroStop), true, 'and red under the pointer');
  // Dark mode: the backing under the pointer is the red tint, not the ghost button's grey.
  const redBacking = () => macroStop.evaluate((el) => { const c = document.createElement('canvas').getContext('2d'); c.fillStyle = getComputedStyle(el).backgroundColor; c.fillRect(0, 0, 1, 1); const [r, g, b] = c.getImageData(0, 0, 1, 1).data; return r > g + 40 && r > b + 40; });
  for (let i = 0; i < 40 && !await redBacking(); i++) await page.waitForTimeout(50);
  assert.equal(await redBacking(), true, 'with a red backing in dark mode');
  await cardShots('hover');
  await macroStop.click();
  await page.click('button[aria-label="Stop Index workspace search"]');
  await page.waitForTimeout(100);
  assert.equal(await tasksRow.count(), 0, 'one running task drops the accordion');
  assert.equal(await page.locator('[data-slot="workspace-task-row"]').count(), 1, 'one running task shows as a row');
  await page.click('button[aria-label="Stop Nightly test shard 2"]');
  await page.waitForTimeout(100);
  assert.equal(await page.locator('[data-slot="workspace-task-row"]').count(), 0, 'no running tasks hides the row');

  // Model chip sits inside the composer, before send; composer shows a border while in use
  assert.equal(await page.locator('[data-slot="composer"] [data-slot="model-menu-trigger"]').count(), 1, 'model chip is inside the composer');
  await page.locator('textarea[aria-label="Message composer"]').focus();
  await page.waitForTimeout(200);
  const composerBorder = await page.locator('[data-slot="composer"]').evaluate((el) => getComputedStyle(el).borderTopColor);
  assert.notEqual(composerBorder, 'rgba(0, 0, 0, 0)', `composer border shows while focused (got ${composerBorder})`);
  await page.locator('textarea[aria-label="Message composer"]').blur();

  // Sidebar footer: Usage (bars) and Terminal each open their page (Split view is a toggle, next-split-view.test.mjs) and toggle closed; Settings opens its window
  for (const label of ['Usage', 'Terminal']) {
    const btn = page.locator(`[data-slot="sidebar-footer"] button[aria-label="${label}"]`);
    await btn.click();
    await page.waitForTimeout(100);
    assert.match((await page.locator('[data-slot="footer-page"]').textContent()) || '', new RegExp(label));
    await btn.click();
    await page.waitForTimeout(100);
    assert.equal(await page.locator('[data-slot="footer-page"]').count(), 0, `${label} closes on second click`);
  }
  await page.locator('[data-slot="sidebar-footer"] button[aria-label="Settings"]').click();
  await page.getByRole('dialog', { name: 'Settings' }).waitFor();
  assert.equal(await page.locator('[data-slot="footer-page"]').count(), 0, 'Settings is a window, not a footer page');
  await page.keyboard.press('Escape');
  await page.getByRole('dialog', { name: 'Settings' }).waitFor({ state: 'detached' });

  // Breadcrumb sits at the chat's left edge, not with the centred reading column
  const crumb = await page.locator('[data-slot="breadcrumb-column"]').boundingBox();
  const mainBox = await page.locator('[data-slot="chat-main"]').boundingBox();
  assert.ok(Math.abs(crumb.x - (mainBox.x + 32)) <= 2, `breadcrumb starts at the chat edge (${crumb.x} vs ${mainBox.x + 32})`);

  // A project without git shows Initialize Git, which then shows a branch
  await page.locator('[data-slot="sidebar-thread-card"]', { hasText: 'Server radar health check' }).click();
  await page.waitForTimeout(150);
  assert.equal(await page.locator('[data-slot="workspace-init-git"]').isVisible(), true, 'folder without a repo shows Initialize Git');
  await page.click('[data-slot="workspace-init-git"]');
  await page.waitForTimeout(100);
  assert.match((await page.locator('[data-slot="workspace-git-status"]').textContent()) || '', /main/);

  // Open in Dev switches focus, then back to Chat
  await page.click('[data-slot="workspace-open-dev"]');
  await page.waitForTimeout(150);
  await page.locator('[data-slot="dev-focus"]').waitFor({ state: 'visible' });
  await page.click('[data-slot="focus-switcher"] button[title^="Chat"]');
  await page.waitForTimeout(150);
  await page.locator('[data-slot="sidebar-thread-card"]', { hasText: 'P9 0.1.9 Coordinator' }).click();
  await page.waitForTimeout(260);

  // 8. (b) Thread text column x stays within 1px when gaining or losing a scrollbar
  const colWithScroll = await page.evaluate(() => {
    const sc = document.querySelector('[data-slot="thread-scroll"]');
    const col = document.querySelector('[data-slot="thread-column"]');
    return { overflows: sc.scrollHeight > sc.clientHeight, x: col.getBoundingClientRect().x };
  });
  assert.equal(colWithScroll.overflows, true, 'seeded coordinator thread should overflow');
  await page.locator('[data-slot="sidebar-chats"] [data-slot="sidebar-thread-card"]', { hasText: 'Sandbox code mode' }).click();
  await page.waitForTimeout(150);
  const colWithoutScroll = await page.evaluate(() => {
    const sc = document.querySelector('[data-slot="thread-scroll"]');
    const col = document.querySelector('[data-slot="thread-column"]');
    return { overflows: sc.scrollHeight > sc.clientHeight, x: col.getBoundingClientRect().x };
  });
  assert.equal(colWithoutScroll.overflows, false, 'empty thread should not overflow');
  assert.ok(Math.abs(colWithScroll.x - colWithoutScroll.x) <= 1,
    `thread column x must stay within 1px when gaining/losing scrollbar (${colWithScroll.x} vs ${colWithoutScroll.x})`);

  // 8b. Sidebar drag: sample text column x on every step of a scripted 300px drag and after release (max 1px drift, no snap)
  await page.locator('[data-slot="sidebar-thread-card"]', { hasText: 'P9 0.1.9 Coordinator' }).click();
  await page.waitForTimeout(150);
  const colX = () => page.evaluate(() => document.querySelector('[data-slot="thread-column"]').getBoundingClientRect().x);
  const scriptedDrag = async (dx, steps) => {
    const hb = await page.locator('[data-slot="resizable-handle"]').boundingBox();
    const sx = hb.x + hb.width / 2;
    const sy = hb.y + hb.height / 2;
    const xs = [await colX()];
    await page.mouse.move(sx, sy);
    await page.mouse.down();
    for (let i = 1; i <= steps; i++) {
      await page.mouse.move(sx + (dx * i) / steps, sy);
      // sample in the very next frame, before anything could settle
      xs.push(await page.evaluate(() => new Promise((r) => requestAnimationFrame(() =>
        r(document.querySelector('[data-slot="thread-column"]').getBoundingClientRect().x)))));
    }
    await page.mouse.up();
    xs.push(await colX());
    await page.waitForTimeout(400);
    xs.push(await colX());
    return xs;
  };

  // At 1920 the free space always fits the 760px column, so it must not move at all: +300px drag (sidebar clamps at max), then back
  await page.setViewportSize({ width: 1920, height: 1000 });
  await page.waitForTimeout(250);
  const dragOut = await scriptedDrag(300, 30);
  const dragBack = await scriptedDrag(-300, 30);
  const all1920 = [...dragOut, ...dragBack];
  const spread1920 = Math.max(...all1920) - Math.min(...all1920);
  assert.ok(spread1920 <= 1, `text column x must vary <= 1px during a 300px sidebar drag at 1920 (spread=${spread1920.toFixed(2)}, xs=${all1920.map((x) => x.toFixed(1)).join(',')})`);

  // At 1440 a wide sidebar leaves too little free space, so the column may shift, but it must never snap after release
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.waitForTimeout(250);
  const drag1440 = await scriptedDrag(300, 30);
  const lastStep = drag1440[drag1440.length - 3];
  const settled = drag1440[drag1440.length - 1];
  assert.ok(Math.abs(settled - lastStep) <= 1, `no snap after release at 1440 (last step ${lastStep}, settled ${settled})`);
  for (let i = 1; i < drag1440.length - 2; i++) {
    assert.ok(drag1440[i] >= drag1440[i - 1] - 1, `column must not move back during a one-way drag (step ${i}: ${drag1440[i - 1]} -> ${drag1440[i]})`);
  }

  // 8c. Sidebar resize persistence and min/max bounds
  const savedWidth = await page.evaluate(() => Number(localStorage.getItem('p9-next-sidebar-width')));
  assert.ok(savedWidth >= 200 && savedWidth <= 420, `saved width ${savedWidth} must be within [200, 420]`);
  const grownSidebar = await page.locator('[data-slot="next-sidebar-surface"]').boundingBox();
  assert.ok(grownSidebar.width <= 425, `sidebar width (${grownSidebar.width}) must respect max bound`);
  await page.reload({ waitUntil: 'networkidle' });
  const reloadedSidebar = await page.locator('[data-slot="next-sidebar-surface"]').boundingBox();
  assert.ok(Math.abs(reloadedSidebar.width - grownSidebar.width) <= 25,
    `reloaded sidebar width (${reloadedSidebar.width}) should match persisted width (${grownSidebar.width})`);
  const h3 = await page.locator('[data-slot="resizable-handle"]').boundingBox();
  await page.mouse.move(h3.x + h3.width / 2, h3.y + h3.height / 2);
  await page.mouse.down();
  await page.mouse.move(40, h3.y + h3.height / 2, { steps: 10 });
  await page.mouse.up();
  await page.waitForTimeout(150);
  const minSidebar = await page.locator('[data-slot="next-sidebar-surface"]').boundingBox();
  assert.ok(minSidebar.width >= 170, `sidebar width (${minSidebar.width}) must respect min bound`);

  // 8d. The Chats drawer open in a narrow window, then the window made wide: the drawer fades out over the sidebar, and a drag after that is still saved
  await page.setViewportSize({ width: 740, height: 900 });
  await page.getByRole('button', { name: 'Open threads sidebar' }).click();
  await page.getByRole('dialog', { name: 'Chats' }).waitFor();
  await page.setViewportSize({ width: 1440, height: 900 });
  assert.equal(await drawerGone(page), 0, 'the drawer is gone in a wide window');
  const beforeDrag = await page.evaluate(() => Number(localStorage.getItem('p9-next-sidebar-width')));
  await scriptedDrag(120, 10);
  const afterDrag = await page.evaluate(() => Number(localStorage.getItem('p9-next-sidebar-width')));
  assert.ok(afterDrag > beforeDrag + 60, `a drag after the drawer closed is saved (${beforeDrag} -> ${afterDrag})`);

  // 9. (c) Phone width 390px: no overflow AND model menu fits on screen at 390px
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(250);
  assert.equal(await page.locator('[data-slot="resizable-handle"]').count(), 0, 'phone width must not render desktop resize handle');

  const phoneOverflow = await page.evaluate(() => ({
    vw: window.innerWidth,
    docScrollWidth: document.documentElement.scrollWidth,
  }));
  assert.ok(phoneOverflow.docScrollWidth <= phoneOverflow.vw,
    `page scrollWidth (${phoneOverflow.docScrollWidth}) must not exceed viewport (${phoneOverflow.vw}) at 390px`);

  await page.click('[data-slot="model-menu-trigger"]');
  await page.waitForTimeout(200);
  const popBox = await page.locator('[data-slot="model-menu-popover"]').boundingBox();
  assert.ok(popBox, 'model menu popover must open at 390px');
  assert.ok(popBox.x >= -1 && popBox.x + popBox.width <= 391,
    `model menu must fit horizontally on 390px screen (x=${popBox.x}, right=${popBox.x + popBox.width})`);
  assert.ok(popBox.y >= -1 && popBox.y + popBox.height <= 845,
    `model menu must fit vertically on 390px screen (y=${popBox.y}, bottom=${popBox.y + popBox.height})`);

  assert.deepEqual(pageErrors, [], `unexpected page errors: ${pageErrors.join('; ')}`);
  await context.close();
});

// Review round 1 on #683: one test per blocking finding (each failed before its fix).
async function openNext(t, viewport, init, arg) {
  const port = await startStaticDist(t);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const context = await browser.newContext({ viewport });
  const page = await context.newPage();
  if (init) await page.addInitScript(init, arg);
  await page.goto(`http://127.0.0.1:${port}/next/`, { waitUntil: 'networkidle' });
  await page.waitForTimeout(300);
  return { page, context };
}

test('review #683 r1 #6: at 900px the side cards never cover the reading or composer column', { timeout: 30000 }, async (t) => {
  const { page } = await openNext(t, { width: 900, height: 800 });
  const hit = await page.evaluate(() => {
    const cards = [...document.querySelectorAll('[data-slot="right-panel-column"] [data-slot="panel"]')].map((el) => el.getBoundingClientRect());
    const cols = ['thread-column', 'dock-column'].map((s) => document.querySelector(`[data-slot="${s}"]`)?.getBoundingClientRect()).filter(Boolean);
    return cards.some((p) => cols.some((c) => Math.min(c.right, p.right) - Math.max(c.left, p.left) > 1 && Math.min(c.bottom, p.bottom) - Math.max(c.top, p.top) > 1));
  });
  assert.equal(hit, false, 'floating cards overlap the chat at 900px');
  // The cards are still reachable, as a drawer
  await page.click('button[aria-label="Toggle side cards"]');
  await page.waitForTimeout(250);
  assert.equal(await page.locator('[role="dialog"] [data-slot="workspace-panel"]').isVisible(), true, 'side cards open as a drawer at 900px');
});

test('review #683 r1 #7: Attach file on a phone shows the file list', { timeout: 30000 }, async (t) => {
  const { page } = await openNext(t, { width: 390, height: 844 });
  await page.click('button[aria-label="Attach file"]');
  await page.waitForTimeout(250);
  assert.equal(await page.locator('[data-slot="files-panel"]').isVisible(), true, 'file list must show after Attach file at 390px');
});

test('review #683 r1 #8: an unsent draft and its chips stay with their own chat', { timeout: 30000 }, async (t) => {
  const { page } = await openNext(t, { width: 1440, height: 900 });
  const box = page.locator('textarea[aria-label="Message composer"]');
  await box.fill('draft for coordinator');
  await page.locator('[data-slot="sidebar-thread-card"]', { hasText: 'Sandbox code mode' }).click();
  await page.waitForTimeout(150);
  assert.equal(await box.inputValue(), '', 'draft must not follow into another chat');
  assert.equal(await page.locator('[data-slot="composer"] [data-slot="tag"]').count(), 0, 'chips must not follow into another chat');
  await page.locator('[data-slot="sidebar-thread-card"]', { hasText: 'P9 0.1.9 Coordinator' }).click();
  await page.waitForTimeout(150);
  assert.equal(await box.inputValue(), 'draft for coordinator', 'draft comes back with its chat');
});

test('review #683 r1 #9: sidebar width holds across reloads', { timeout: 30000 }, async (t) => {
  const { page } = await openNext(t, { width: 1440, height: 900 });
  const widths = [];
  for (let i = 0; i < 3; i++) {
    widths.push((await page.locator('[data-slot="next-sidebar-surface"]').boundingBox()).width);
    await page.reload({ waitUntil: 'networkidle' });
    await page.waitForTimeout(300);
  }
  widths.push((await page.locator('[data-slot="next-sidebar-surface"]').boundingBox()).width);
  assert.ok(Math.max(...widths) - Math.min(...widths) <= 1, `sidebar width drifts across reloads: ${widths.join(', ')}`);
});

// At the narrowest drag width every footer button (Updates included) stays inside the sidebar and still works, and the
// top-left P9 mark keeps the app icon's rounded-square corners whatever the theme's radius.
test('the sidebar footer fits at the narrowest sidebar, and the P9 mark is a rounded square', { timeout: 30000 }, async (t) => {
  const { page } = await openNext(t, { width: 1440, height: 900 }, () => {
    localStorage.setItem('p9-next-sidebar-width', '200');
    window.p9 = { updates: async () => ({ state: 'idle', available: '0.2.0' }) };
  });
  const footer = page.locator('[data-slot="sidebar-footer"]');
  await footer.locator('[data-slot="sidebar-footer-updates"]').waitFor();
  const shot = async (name) => { if (!process.env.GITHUB_ACTIONS) console.log(`P9_SHOT ${name} ` + (await page.screenshot({ clip: { x: 0, y: 0, width: 520, height: 900 } })).toString('base64')); };
  for (const dark of [false, true]) {
    await page.evaluate((d) => document.documentElement.classList.toggle('dark', d), dark);
    await page.waitForTimeout(500); // the theme's colour fade
    const fit = await footer.evaluate((f) => {
      const s = f.closest('[data-slot="next-sidebar-surface"]').getBoundingClientRect();
      return { width: Math.round(s.width), out: [...f.querySelectorAll('button')].map((b) => [b.getAttribute('aria-label'), b.getBoundingClientRect()])
        .filter(([, r]) => r.left < s.left || r.right > s.right - 1 || r.width < 20).map(([n, r]) => `${n} ${Math.round(r.left)}..${Math.round(r.right)} of ${Math.round(s.left)}..${Math.round(s.right)}`) };
    });
    assert.ok(fit.width < 200, `the sidebar is at its narrowest (${fit.width})`);
    assert.equal(await footer.locator('button').count(), 7);
    assert.deepEqual(fit.out, [], 'every footer button is inside the sidebar and at least 20px wide');
    const corner = await page.locator('header [data-slot="brand-mark"]').evaluate((el) => getComputedStyle(el).borderTopLeftRadius);
    assert.equal(corner, '23%', 'the P9 mark has the app icon\'s corners, not a circle');
    await shot(`sidebar-footer-narrow-${dark ? 'dark' : 'light'}`);
  }
  await footer.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('dialog', { name: 'Settings' }).waitFor();
});

// The drawer is a Dialog with an exit animation: after it is told to close it stays in the DOM until the animation ends.
// A fixed sleep then count() reads 1 on a slow runner (O339), so wait for the dialog itself to leave, then assert.
async function drawerGone(page) {
  // Every one of them: a list picked from inside the drawer fades out beside it, and a locator refuses to wait on two.
  await page.waitForFunction(() => !document.querySelector('[role="dialog"]'), null, { timeout: 5000 }).catch(() => {});
  return page.locator('[role="dialog"]').count();
}

test('review #683 r1 #10: phone drawer traps focus and closes on Escape', { timeout: 30000 }, async (t) => {
  const { page } = await openNext(t, { width: 390, height: 844 });
  await page.click('button[aria-label="Open workspace panels"]');
  await page.waitForTimeout(250);
  for (let i = 0; i < 6; i++) await page.keyboard.press('Tab');
  assert.equal(await page.evaluate(() => Boolean(document.activeElement?.closest('[role="dialog"]'))), true, 'Tab must stay inside the drawer');
  await page.keyboard.press('Escape');
  assert.equal(await drawerGone(page), 0, 'Escape closes the drawer');
});

test('review #683 r1 #11: a model can be favorited from the keyboard', { timeout: 30000 }, async (t) => {
  const { page } = await openNext(t, { width: 1440, height: 900 });
  await page.click('[data-slot="model-menu-trigger"]');
  await page.waitForTimeout(200);
  const star = page.locator('[data-slot="model-menu-popover"] [data-slot="command-item"] button[aria-label^="Unfavorite "]').first();
  const label = await star.getAttribute('aria-label');
  const triggerBefore = await page.locator('[data-slot="model-menu-trigger"]').textContent();
  await star.focus();
  assert.equal(await star.evaluate((el) => el === document.activeElement), true, 'favorite star must take keyboard focus');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(150);
  assert.equal(await page.locator(`[aria-label="${label}"]`).count(), 0, 'Enter toggles the favorite off');
  assert.equal(await page.locator('[data-slot="model-menu-popover"]').count(), 1, 'Enter on the star must not also choose the model and close the menu');
  assert.equal(await page.locator('[data-slot="model-menu-trigger"]').textContent(), triggerBefore, 'model choice unchanged');
});

test('review #683 r2 #16: a click on the resize handle never lets a window resize overwrite the saved width', { timeout: 40000 }, async (t) => {
  const { page } = await openNext(t, { width: 1440, height: 900 });
  const handle = page.locator('[aria-label="Resize sidebar"]');
  const hb = await handle.boundingBox();
  await page.mouse.move(hb.x + hb.width / 2, hb.y + hb.height / 2);
  await page.mouse.down();
  await page.mouse.move(hb.x + 90, hb.y + hb.height / 2, { steps: 8 });
  await page.mouse.up();
  await page.waitForTimeout(300);
  await page.reload({ waitUntil: 'networkidle' });
  await page.waitForTimeout(300);
  const saved = (await page.locator('[data-slot="next-sidebar-surface"]').boundingBox()).width;
  await handle.click();
  await handle.focus();
  await page.setViewportSize({ width: 1030, height: 900 });
  await page.waitForTimeout(300);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.waitForTimeout(300);
  await page.reload({ waitUntil: 'networkidle' });
  await page.waitForTimeout(300);
  const after = (await page.locator('[data-slot="next-sidebar-surface"]').boundingBox()).width;
  assert.ok(Math.abs(after - saved) <= 1, `saved width ${saved} replaced by ${after} after a click and a window resize`);
});

test('review #683 r2 #17: Ctrl+K is the command list\'s key: the page takes it and opens the list, and shows no stray Ctrl K hint', { timeout: 30000 }, async (t) => {
  const { page } = await openNext(t, { width: 900, height: 800 });
  assert.equal(await page.getByText('Ctrl K', { exact: true }).count(), 0, 'no Ctrl K hint on the page');
  const prevented = await page.evaluate(() => {
    const e = new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true, cancelable: true });
    document.body.dispatchEvent(e);
    return e.defaultPrevented;
  });
  assert.equal(prevented, true, 'Ctrl+K is taken by the page, not the browser');
  await page.getByRole('combobox', { name: 'Search commands and chats' }).waitFor({ timeout: 5000 });
});

test('side cards start closed below 1400px and the header button opens them; 1440 starts open', { timeout: 40000 }, async (t) => {
  const { page } = await openNext(t, { width: 1280, height: 800 });
  const toggle = page.locator('button[aria-label="Toggle side cards"]');
  assert.equal(await page.locator('[data-slot="right-panel-column"]').count(), 0, 'no cards at 1280 on start');
  assert.equal(await toggle.getAttribute('aria-pressed'), 'false');
  await toggle.click();
  await page.waitForTimeout(300);
  assert.equal(await page.locator('[data-slot="right-panel-column"]').count(), 1, 'the button opens them');
  assert.equal(await page.locator('[role="dialog"]').count(), 0, 'they float, not a drawer, at 1280');
  const { page: wide } = await openNext(t, { width: 1440, height: 900 });
  assert.equal(await wide.locator('[data-slot="right-panel-column"]').count(), 1, 'cards open at 1440 on start');
});

test('review #683 r2 #18: widening the window closes the drawer its floating twin replaces', { timeout: 30000 }, async (t) => {
  const { page } = await openNext(t, { width: 900, height: 800 });
  await page.click('button[aria-label="Toggle side cards"]');
  await page.waitForTimeout(300);
  assert.equal(await page.locator('[role="dialog"]').count(), 1, 'drawer opens at 900px');
  await page.setViewportSize({ width: 1600, height: 900 });
  assert.equal(await drawerGone(page), 0, 'drawer closes once the stack floats');
  await page.setViewportSize({ width: 900, height: 800 });
  await page.waitForTimeout(400);
  assert.equal(await page.locator('[role="dialog"]').count(), 0, 'narrowing again does not bring back a stale drawer');
  const composer = page.locator('[data-slot="composer"] textarea, [data-slot="composer"] [contenteditable]').first();
  await composer.click();
  assert.equal(await composer.evaluate((el) => el === document.activeElement), true, 'composer is usable');
});

test('review #683 r2 #14: no old fixture name left in the fake data', async () => {
  const src = await (await import('node:fs/promises')).readFile(new URL('../apps/web/src/next/demo-store.mjs', import.meta.url), 'utf8');
  assert.equal(/launchbay/i.test(src), false);
});

test('review #683 r1b #1: sending clears the chips with the text', { timeout: 30000 }, async (t) => {
  const { page } = await openNext(t, { width: 1440, height: 900 });
  const box = page.locator('textarea[aria-label="Message composer"]');
  assert.ok(await page.locator('[data-slot="composer"] [data-slot="tag"]').count() > 0, 'seeded chips present');
  await box.fill('first message');
  await box.press('Enter');
  await page.waitForTimeout(200);
  assert.equal(await page.locator('[data-slot="composer"] [data-slot="tag"]').count(), 0, 'chips go with the sent message');
});

test('review #683 r1b #2: the side-card toggle hides and restores the whole stack', { timeout: 30000 }, async (t) => {
  const { page } = await openNext(t, { width: 1440, height: 900 });
  await page.click('button[aria-label="Attach file"]');
  await page.waitForTimeout(200);
  const toggle = page.locator('button[aria-label="Toggle side cards"]');
  await toggle.click();
  await page.waitForTimeout(300);
  assert.equal(await page.locator('[data-slot="right-panel-column"]').count(), 0, 'no card left on the right after toggling off');
  assert.equal(await toggle.getAttribute('aria-pressed'), 'false');
  await toggle.click();
  await page.waitForTimeout(300);
  assert.equal(await page.locator('[data-slot="right-panel-column"]').count(), 1, 'the stack comes back');
  assert.equal(await toggle.getAttribute('aria-pressed'), 'true');
});

test('review #683 r1b #3: the top search never filters the chat list; its results open in a dropdown under it', { timeout: 30000 }, async (t) => {
  const { page } = await openNext(t, { width: 1440, height: 900 });
  const all = await page.locator('[data-slot="sidebar-thread-card"]').count();
  await page.fill('input[aria-label="Search chats"]', 'Sandbox');
  await page.locator('[data-slot="command-item"]').first().waitFor();
  assert.ok(await page.locator('[data-slot="command-item"]').count() > 0, 'the dropdown lists the matching chats');
  assert.equal(await page.locator('[data-slot="sidebar-thread-card"]').count(), all, 'the list keeps every chat at 1440');
  await page.setViewportSize({ width: 900, height: 800 });
  await page.waitForTimeout(300);
  assert.equal(await page.locator('[data-slot="sidebar-thread-card"]').count(), all, 'and below 64rem');
});

test('review #683 r1b #4: a dragged sidebar width survives a trip below phone width', { timeout: 40000 }, async (t) => {
  const { page } = await openNext(t, { width: 1440, height: 900 });
  const handle = page.locator('[aria-label="Resize sidebar"]');
  const hb = await handle.boundingBox();
  await page.mouse.move(hb.x + hb.width / 2, hb.y + hb.height / 2);
  await page.mouse.down();
  await page.mouse.move(hb.x + 80, hb.y + hb.height / 2, { steps: 8 });
  await page.mouse.up();
  await page.waitForTimeout(300);
  const dragged = (await page.locator('[data-slot="next-sidebar-surface"]').boundingBox()).width;
  await page.setViewportSize({ width: 600, height: 900 });
  await page.waitForTimeout(300);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.waitForTimeout(400);
  const back = (await page.locator('[data-slot="next-sidebar-surface"]').boundingBox()).width;
  assert.ok(Math.abs(back - dragged) <= 2, `dragged ${dragged}, came back at ${back}`);
});

test('L174: Dev and Bento open with the chats sidebar and the cards closed, Chat with both open', { timeout: 30000 }, async (t) => {
  const { page } = await openNext(t, { width: 1440, height: 900 });
  const side = page.locator('[data-slot="next-sidebar-surface"]'), cards = page.locator('[data-slot="workspace-panel"]');
  const shows = async (on, why) => { for (const l of [side, cards]) await l.waitFor({ state: on ? 'visible' : 'hidden', timeout: 5000 }).catch(() => assert.fail(why)); };
  await shows(true, 'Chat starts with both open');
  for (const [key, focus] of [['Control+Digit2', 'Dev'], ['Control+Digit1', 'Chat'], ['Control+Digit3', 'Bento'], ['Control+Digit1', 'Chat']]) {
    await page.keyboard.press(key);
    await page.locator('[data-slot="focus-switcher"] button[aria-pressed="true"]', { hasText: focus }).waitFor({ timeout: 5000 });
    await shows(focus === 'Chat', `${focus}: both ${focus === 'Chat' ? 'open' : 'closed'}`);
    if (!process.env.GITHUB_ACTIONS) console.log(`P9_SHOT l174-${focus.toLowerCase()} ` + (await page.screenshot()).toString('base64'));
  }
  // Closed in Chat, both come back the next time Chat is picked; opened in Dev by its button, it opens there.
  await page.keyboard.press('Control+b');
  await side.waitFor({ state: 'hidden', timeout: 5000 });
  await page.keyboard.press('Control+Digit2');
  await page.keyboard.press('Control+b');
  await side.waitFor({ state: 'visible', timeout: 5000 });
  await page.keyboard.press('Control+Digit1');
  await shows(true, 'Chat again: both open');
  // A move to Dev is not the user's choice: P9 starts again in Chat with the sidebar as they left it (open).
  await page.keyboard.press('Control+Digit2');
  await side.waitFor({ state: 'hidden', timeout: 5000 });
  await page.reload();
  await side.waitFor({ state: 'visible', timeout: 10000 }).catch(() => assert.fail('after a Dev visit and a reload, Chat has its sidebar'));
  // Bento's sidebar opens and closes by its key, as Dev's does.
  await page.keyboard.press('Control+Digit3');
  await side.waitFor({ state: 'hidden', timeout: 5000 });
  await page.keyboard.press('Control+b');
  await side.waitFor({ state: 'visible', timeout: 5000 }).catch(() => assert.fail('Bento: Ctrl B opens the sidebar'));
  await page.keyboard.press('Control+b');
  await side.waitFor({ state: 'hidden', timeout: 5000 }).catch(() => assert.fail('Bento: Ctrl B closes it again'));
});

test('Ctrl or Alt 1-3 switch focus and Ctrl Tab goes back to the chat before; macros advertise no key they do not have', { timeout: 30000 }, async (t) => {
  const { page } = await openNext(t, { width: 1440, height: 900 });
  for (const [key, focus] of [['Control+Digit2', 'Dev'], ['Alt+Digit3', 'Bento'], ['Control+Digit3', 'Bento'], ['Control+Digit1', 'Chat']]) {
    await page.keyboard.press(key);
    await page.locator('[data-slot="focus-switcher"] button[aria-pressed="true"]', { hasText: focus }).waitFor({ timeout: 5000 });
  }
  assert.match(await page.locator('[data-slot="focus-switcher"] button', { hasText: 'Bento' }).getAttribute('title'), /Ctrl 3/, 'Bento says its key');
  // Its one Tab stop is the mode shown, also when a key switched to it and the switch was never focused.
  const stops = () => page.locator('[data-slot="focus-switcher"] button').evaluateAll((all) => all.filter((b) => b.tabIndex === 0).map((b) => b.textContent));
  await page.keyboard.press('Control+Digit2');
  await page.locator('[data-slot="focus-switcher"] button[aria-pressed="true"]', { hasText: 'Dev' }).waitFor({ timeout: 5000 });
  assert.deepEqual(await stops(), ['Dev'], 'Tab lands on the mode shown');
  await page.keyboard.press('Control+Digit1');
  await page.locator('[data-slot="focus-switcher"] button[aria-pressed="true"]', { hasText: 'Chat' }).waitFor({ timeout: 5000 });
  assert.deepEqual(await stops(), ['Chat'], 'and follows it back');
  // The switch is one Tab stop: an arrow only moves the keyboard, so passing over Dev does not open it; Enter switches.
  await page.locator('[data-slot="focus-switcher"] button', { hasText: 'Chat' }).focus();
  await page.keyboard.press('ArrowRight');
  assert.equal(await page.evaluate(() => document.activeElement.textContent), 'Dev', 'ArrowRight moves the keyboard to Dev');
  await page.waitForTimeout(150);
  assert.equal(await page.locator('[data-slot="focus-switcher"] button[aria-pressed="true"]').innerText(), 'Chat', 'an arrow alone does not switch');
  await page.keyboard.press('Enter');
  await page.locator('[data-slot="focus-switcher"] button[aria-pressed="true"]', { hasText: 'Dev' }).waitFor({ timeout: 5000 });
  await page.keyboard.press('Control+Digit1');
  await page.locator('[data-slot="focus-switcher"] button[aria-pressed="true"]', { hasText: 'Chat' }).waitFor({ timeout: 5000 });
  // Windows sends AltGr as Ctrl+Alt: AltGr+2 types a character (² on a German layout) and leaves the focus alone.
  await page.keyboard.press('Control+Alt+Digit2');
  await page.waitForTimeout(150);
  assert.equal(await page.locator('[data-slot="focus-switcher"] button[aria-pressed="true"]').innerText(), 'Chat', 'Ctrl+Alt+2 (AltGr) leaves Chat focus');
  const card = (name, on = '') => page.locator(`[data-slot="sidebar-chats"] [data-slot="sidebar-thread-card"]${on}`, { hasText: name });
  await card('P9 0.1.9 Coordinator').click();
  await card('Sandbox code mode').click();
  await card('Sandbox code mode', '[data-active="true"]').waitFor({ timeout: 5000 });
  await page.keyboard.press('Control+Tab');
  await card('P9 0.1.9 Coordinator', '[data-active="true"]').waitFor({ timeout: 5000 }); // back to the chat before
  await page.keyboard.press('Control+Tab');
  await card('Sandbox code mode', '[data-active="true"]').waitFor({ timeout: 5000 }); // and again to the other
  await page.keyboard.press('Control+Shift+Tab');
  await card('P9 0.1.9 Coordinator', '[data-active="true"]').waitFor({ timeout: 5000 }); // Shift flips back the same way
  await page.keyboard.press('Alt+Digit1');
  await page.waitForTimeout(150);
  assert.equal(await page.locator('[data-running="true"]', { hasText: 'Run Test Suite' }).count(), 0, 'Alt+1 is not a macro key in the preview');
  assert.equal(await page.getByText(/^Alt \d+$/).count(), 0, 'no Alt hint on any macro');
});

test('review #683 r2b #10: cards reopened in the drawer stay open after widening', { timeout: 30000 }, async (t) => {
  const { page } = await openNext(t, { width: 1440, height: 900 });
  const toggle = page.locator('button[aria-label="Toggle side cards"]');
  await toggle.click();
  await page.waitForTimeout(300);
  assert.equal(await page.locator('[data-slot="right-panel-column"]').count(), 0, 'stack off at 1440');
  await page.setViewportSize({ width: 800, height: 800 });
  await page.waitForTimeout(300);
  await toggle.click();
  await page.waitForTimeout(300);
  assert.equal(await page.locator('[role="dialog"]').count(), 1, 'drawer open at 800');
  await page.setViewportSize({ width: 1440, height: 900 });
  assert.equal(await drawerGone(page), 0, 'drawer gives way');
  assert.equal(await page.locator('[data-slot="right-panel-column"]').count(), 1, 'the floating stack carries the reopened cards');
});

test('review #683 r1c #1: every cards control shares one open state across widths', { timeout: 30000 }, async (t) => {
  const { page } = await openNext(t, { width: 390, height: 844 });
  await page.click('button[aria-label="Open workspace panels"]');
  await page.waitForTimeout(300);
  assert.equal(await page.locator('[role="dialog"]').count(), 1, 'phone button opens the drawer');
  await page.keyboard.press('Escape');
  assert.equal(await drawerGone(page), 0, 'Escape closes the drawer');
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.waitForTimeout(400);
  assert.equal(await page.locator('[data-slot="right-panel-column"]').count(), 0, 'cards closed in the drawer stay closed after widening');
  await page.click('button[aria-label="Toggle side cards"]');
  await page.waitForTimeout(300);
  assert.equal(await page.locator('[data-slot="right-panel-column"]').count(), 1, 'the header toggle reopens them');
});

test('review #683 r1c #2: opening a chat leaves the footer page', { timeout: 30000 }, async (t) => {
  const { page } = await openNext(t, { width: 1440, height: 900 });
  await page.click('[data-slot="sidebar-footer"] button[aria-label="Usage"]');
  // The Usage page's code loads when it is first opened: wait for it, not a fixed time.
  await page.locator('[data-slot="footer-page"]').waitFor({ timeout: 10000 });
  await page.locator('[data-slot="sidebar-thread-card"]', { hasText: 'Sandbox code mode' }).click();
  await page.waitForTimeout(200);
  assert.equal(await page.locator('[data-slot="footer-page"]').count(), 0, 'the chosen chat replaces the page');
});

test('review #683 r1c #3: the reply names the model the composer shows', { timeout: 30000 }, async (t) => {
  const { page } = await openNext(t, { width: 1440, height: 900 });
  await page.click('[data-slot="model-menu-trigger"]');
  await page.locator('[data-slot="model-menu-popover"]').getByText('Model Balanced').click();
  const box = page.locator('textarea[aria-label="Message composer"]');
  await box.fill('hello');
  await box.press('Enter');
  await page.waitForTimeout(300);
  assert.ok((await page.getByText('Model Balanced').count()) >= 2, 'the composer and the reply both say Model Balanced');
  const last = await page.getByText(/^(Primary|Review|Fast) Agent · Model /).last().textContent();
  assert.match(last ?? '', /Model Balanced/, `last reply author was ${last}`);
});

test('review #683 r1c #4: no Workspace command that does nothing', { timeout: 30000 }, async (t) => {
  const { page } = await openNext(t, { width: 1440, height: 900 });
  assert.equal(await page.locator('button[aria-label="More ways to open workspace"]').count(), 0, 'the open-elsewhere menu waits for a handler');
});

test('Workspace card: right-click picks its sections, the pick is kept, Reset brings all back, live lists every section working', { timeout: 45000 }, async (t) => {
  const { page } = await openNext(t, { width: 1440, height: 900 });
  const card = page.locator('[data-slot="workspace-panel"]');
  const menu = page.locator('[data-slot="card-sections-menu"]');
  const item = name => menu.getByRole('menuitemcheckbox', { name });
  await card.click({ button: 'right', position: { x: 40, y: 20 } });
  await menu.waitFor();
  assert.equal(await menu.getByRole('menuitemcheckbox').count(), 13, 'every section is listed');
  assert.equal(await menu.locator('[aria-checked="true"]').count(), 12, 'all on by default but the quick note');
  await item('Macros').click();
  await item('Context').click();
  await item('Background tasks').click();
  await item('Machine and folder').click();
  assert.equal(await menu.isVisible(), true, 'the menu stays open while ticking');
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT card-checklist ' + (await page.screenshot()).toString('base64'));
  await page.keyboard.press('Escape');
  // Switched off, a part in use still shows: two background tasks run. Machine and folder has no such state: gone.
  assert.equal(await card.locator('[data-slot="workspace-tasks"]').count(), 1, 'running tasks show though switched off');
  assert.equal(await card.locator('[data-slot="workspace-folder-btn"]').count(), 0, 'machine and folder gone');
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT card-tasks-off-running ' + (await page.screenshot()).toString('base64'));
  assert.equal(await card.getByText('Run Test Suite').count(), 0, 'macros gone from the card');
  assert.equal(await card.locator('[data-slot="usage-pace"]').getByText(/^Context \d+%$/).count(), 0, 'context gone');
  assert.equal(await card.locator('[data-slot="usage-pace"]').count(), 1, 'usage stays');
  await page.reload({ waitUntil: 'networkidle' });
  await card.waitFor();
  assert.equal(await card.getByText('Run Test Suite').count(), 0, 'the pick survives a reload');
  await card.click({ button: 'right', position: { x: 40, y: 20 } });
  await menu.waitFor();
  await menu.getByText('Reset to default').click();
  await page.waitForTimeout(150);
  assert.equal(await card.getByText('Run Test Suite').count(), 1, 'Reset brings macros back');
  assert.equal(await page.evaluate(() => localStorage.getItem('p9-next-workspace-card')), null, 'Reset clears the kept pick');

  // With the window's bridge (a live chat).
  const live = await page.context().newPage();
  await live.addInitScript(() => { window.p9 = { chat: () => new Promise(() => {}) }; });
  await live.goto(page.url());
  const liveCard = live.locator('[data-slot="workspace-panel"]');
  await liveCard.waitFor();
  assert.equal(await liveCard.locator('[data-slot="workspace-git-empty"]').innerText(), 'Loading…', 'the git line is the card\'s, not "No git repository", while the chat loads');
  assert.equal(await liveCard.locator('[data-slot="workspace-scripts"]').count(), 0, 'no scripts section on a live chat');
  await liveCard.click({ button: 'right', position: { x: 40, y: 20 } });
  const liveMenu = live.locator('[data-slot="card-sections-menu"]');
  await liveMenu.waitFor();
  // L87: nothing waits on a source any more: every section is a working tick, Background tasks and Workers among them.
  assert.equal(await liveMenu.getByText('Coming soon').count(), 0, 'no Coming soon');
  assert.equal(await liveMenu.locator('[data-slot="context-menu-checkbox-item"][data-disabled]').count(), 0, 'nothing greyed');
  for (const name of ['Background tasks', 'Workers']) assert.equal(await liveMenu.getByRole('menuitemcheckbox', { name }).count(), 1, `${name} is listed`);
  assert.equal(await liveMenu.getByText(/^(Project scripts|Session)$/).count(), 0, 'Project scripts and Session are gone');
});

test('Workspace card: its text stays selectable, and the header button opens the same checklist from the keyboard', { timeout: 30000 }, async (t) => {
  const { page } = await openNext(t, { width: 1440, height: 900 });
  const card = page.locator('[data-slot="workspace-panel"]');
  await card.waitFor();
  assert.notEqual(await card.evaluate(el => getComputedStyle(el).userSelect), 'none', 'the right-click area does not turn off text selection');
  const button = card.getByRole('button', { name: 'Show in this card' });
  await button.focus();
  await page.keyboard.press('Enter');
  const menu = page.locator('[data-slot="card-sections-menu"]');
  await menu.waitFor();
  assert.equal(await menu.getByRole('menuitemcheckbox').count(), 13, 'every section is listed');
  await menu.getByRole('menuitemcheckbox', { name: 'Macros' }).focus();
  await page.keyboard.press('Space');
  assert.equal(await menu.getByRole('menuitemcheckbox', { name: 'Macros' }).getAttribute('aria-checked'), 'false', 'Space unticks Macros');
  await page.keyboard.press('Escape');
  assert.equal(await card.getByText('Run Test Suite').count(), 0, 'macros gone from the card');
  await button.focus();
  await page.keyboard.press('Enter');
  await menu.waitFor();
  await menu.getByRole('menuitem', { name: 'Reset to default' }).focus();
  await page.keyboard.press('Enter');
  await page.waitForTimeout(150);
  assert.equal(await card.getByText('Run Test Suite').count(), 1, 'Reset from the keyboard brings macros back');
});

// A test browser opens no on-screen keyboard, so visualViewport is stood in for: a keyboard shrinks it (Android, and iOS
// Safari, which also offsets it when it scrolls the page up), and the composer must stay whole above it.
test('/next on a phone: the composer stays fully above the on-screen keyboard', { timeout: 30000 }, async (t) => {
  const { page } = await openNext(t, { width: 390, height: 844 }, () => {
    const vv = Object.assign(new EventTarget(), { width: 390, height: 844, offsetTop: 0, offsetLeft: 0, scale: 1 });
    Object.defineProperty(window, 'visualViewport', { get: () => vv, configurable: true });
    window.keyboard = (height, offsetTop) => { Object.assign(vv, { height, offsetTop }); vv.dispatchEvent(new Event('resize')); };
  });
  const box = () => page.evaluate(() => {
    const c = document.querySelector('[data-slot="composer"]').getBoundingClientRect();
    return { top: Math.round(c.top), bottom: Math.round(c.bottom) };
  });
  const open = await box();
  assert.ok(open.bottom <= 844 && open.top > 400, 'no keyboard: the composer sits at the bottom of the screen');
  // A keyboard 400 px tall: the visible part is the top 444 px.
  await page.evaluate(() => window.keyboard(444, 0));
  await page.waitForTimeout(150);
  const up = await box();
  assert.ok(up.bottom <= 444 && up.top >= 0, `the composer is whole above the keyboard (${up.top}-${up.bottom}, visible 0-444)`);
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT phone-keyboard ' + (await page.screenshot()).toString('base64'));
  // iOS: the page was scrolled up 200 px under the visible part, which now shows 200-644.
  await page.evaluate(() => window.keyboard(444, 200));
  await page.waitForTimeout(150);
  const ios = await box();
  assert.ok(ios.top >= 200 && ios.bottom <= 644, `the composer is whole in the visible part (${ios.top}-${ios.bottom}, visible 200-644)`);
  // The keyboard closes: back to the full screen.
  await page.evaluate(() => window.keyboard(844, 0));
  await page.waitForTimeout(150);
  assert.deepEqual(await box(), open, 'the keyboard closed puts the composer back');
});

test('phone: New chat says the project it starts in, and one tap opens a chat there', { timeout: 30000 }, async (t) => {
  const { page } = await openNext(t, { width: 390, height: 844 });
  await page.click('button[aria-label="Open threads sidebar"]');
  await page.click('[data-slot="project-switcher-trigger"]');
  await page.locator('[data-slot="project-switcher-popover"] [data-slot="command-item"]', { hasText: 'Dockyard' }).click();
  const button = page.getByRole('button', { name: 'New chat in Dockyard' });
  assert.equal(await button.isVisible(), true, 'with Dockyard picked the button names Dockyard');
  await button.click();
  assert.equal(await drawerGone(page), 0, 'the drawer closes on the new chat');
  assert.match(await page.locator('body').innerText(), /Dockyard\s*\/\s*New chat/, 'the new chat is in Dockyard');
});

test('the goal bar opens to the whole goal and "No plan yet" when the plan is empty, on desktop and phone', { timeout: 40000 }, async (t) => {
  const goal = 'Review every merged PR of the goal run against the review bar and file a row for each finding that holds';
  for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
    const { page } = await openNext(t, viewport);
    if (viewport.width < 768) await page.click('button[aria-label="Open threads sidebar"]');
    await page.locator('[data-slot="sidebar-thread-card"]', { hasText: 'Goal run reviewer' }).click();
    const bar = page.locator('[data-slot="goal-bar"]', { hasText: 'Review every merged PR' });
    await bar.waitFor();
    await bar.getByRole('button').click();
    const open = bar.locator('[data-slot="goal-bar-open"]');
    assert.equal(await open.isVisible(), true, `${viewport.width}px: the open bar shows something with an empty plan`);
    assert.equal((await open.innerText()).replace(/\s+/g, ' ').includes(goal), true, `${viewport.width}px: the whole goal text is there`);
    assert.match(await open.innerText(), /No plan yet/, `${viewport.width}px: an empty plan says so`);
    const box = await open.boundingBox();
    assert.ok(box.x >= 0 && box.x + box.width <= viewport.width, `${viewport.width}px: the open bar fits the screen (${box.x}-${box.x + box.width})`);
    if (!process.env.GITHUB_ACTIONS) console.log(`P9_SHOT goal-bar-empty-${viewport.width} ` + (await page.screenshot()).toString('base64'));
  }
  // A goal with steps still opens to its goal and its steps.
  const { page } = await openNext(t, { width: 1440, height: 900 });
  await page.locator('[data-slot="sidebar-thread-card"]', { hasText: 'Event Horizon 0.1.9 goal' }).click();
  const bar = page.locator('[data-slot="goal-bar"]', { hasText: 'Finish Phase 3 chat layout' });
  await bar.waitFor();
  await bar.getByRole('button').click();
  const text = await bar.locator('[data-slot="goal-bar-open"]').innerText();
  for (const s of ['Finish Phase 3 chat layout on /next', 'Map every v4 element to library parts', 'Keep Macros fixed when Files opens', 'Verify drag-resizable sidebar']) assert.ok(text.includes(s), `the open bar shows "${s}"`);
  assert.doesNotMatch(text, /No plan yet/, 'a plan with steps never says No plan yet');
});

test('phone: the goal line fits one row, opens the whole width from the bar and closes from its header; with the keyboard up the composer stays in view', { timeout: 60000 }, async (t) => {
  const { page } = await openNext(t, { width: 390, height: 844 });
  await page.click('button[aria-label="Open threads sidebar"]');
  await page.locator('[data-slot="sidebar-thread-card"]', { hasText: 'Event Horizon 0.1.9 goal' }).click();
  const bar = page.locator('[data-slot="goal-bar"]'), head = bar.getByRole('button').first();
  await bar.waitFor();
  const row = await page.evaluate(() => [...document.querySelector('[data-slot="goal-bar"]').parentElement.parentElement.children].flatMap((el) => [...(el.matches('[data-slot="agent-goal"]') ? el.querySelectorAll('button') : [el])]).map((el) => Math.round(el.getBoundingClientRect().top)));
  assert.equal(new Set(row).size, 1, `the bar, Set again and Clear sit on one row (tops ${row})`);
  assert.equal(await page.getByTitle('Open the plan to comment on it').count(), 0, 'no Open button beside the closed bar');
  await head.click();
  const open = bar.locator('[data-slot="goal-bar-open"]');
  await open.waitFor();
  const w = (await bar.boundingBox()).width;
  assert.ok(w > 390 * 0.85, `the open bar takes the row's width (${w}px)`);
  // Open, Set again and Clear move into the open bar's Open plan row, the same small size, and none sit under the bar.
  const sizes = await page.evaluate(() => [...document.querySelectorAll('[data-slot="goal-bar-open"] button')].filter((b) => b.getClientRects().length).map((b) => [b.textContent.trim() || b.getAttribute('aria-label'), Math.round(b.getBoundingClientRect().top), Math.round(b.getBoundingClientRect().height)]));
  assert.deepEqual(sizes.map((x) => x[0]), ['Open plan', 'Set again', 'Clear the goal'], 'the open bar\'s row has Open plan, Set again and Clear');
  assert.equal(new Set(sizes.map((x) => x[1])).size, 1, `one row (${JSON.stringify(sizes)})`);
  assert.equal(new Set(sizes.map((x) => x[2])).size, 1, `one height (${JSON.stringify(sizes)})`);
  assert.equal(await page.evaluate(() => [...document.querySelectorAll('[data-slot="agent-goal"]')].filter((el) => !el.closest('[data-slot="goal-bar"]') && el.getClientRects().length).length), 0, 'nothing under the open bar');
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT goal-open-phone ' + (await page.screenshot()).toString('base64'));
  await open.getByTitle('Open the plan to comment on it').click();
  await page.locator('[data-slot="artifact-view"]').waitFor();
  await page.keyboard.press('Escape');
  await page.locator('[data-slot="artifact-view"]').waitFor({ state: 'detached' });
  await head.click();
  await open.waitFor({ state: 'detached' });
  // The keyboard up: the visible height drops to about half (an iPhone's 844 less its keyboard, suggestion and accessory bars,
  // ~420-470), and next.astro sets --vvh. A 200px box used to push Send under the keyboard there.
  await page.setViewportSize({ width: 390, height: 420 });
  const box = page.locator('[data-slot="chat-dock"] textarea[aria-label="Message composer"]');
  await box.fill(Array.from({ length: 20 }, (_, i) => 'line ' + (i + 1)).join('\n'));
  await page.waitForTimeout(300);
  const dock = await page.locator('[data-slot="chat-dock"]').boundingBox();
  assert.ok(dock.y + dock.height <= 420 + 1, `the composer's bottom (${Math.round(dock.y + dock.height)}) stays above the keyboard (420)`);
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT composer-kbd-phone ' + (await page.screenshot()).toString('base64'));
});

// iOS Safari zooms the page in when a text field under 16px gets focus. The browser here never zooms, so the check is
// the computed size of every text field on screen, the viewport an iPhone gets, and the layout before and after focus.
// The composer is the chat's size: on iOS the viewport's maximum scale stops the zoom (iOS keeps pinch zoom with it).
test('phone: the composer is the chat\'s size and no other text field is under 16px; an iPhone\'s viewport stops focus zoom, others never limit zoom; desktop keeps its sizes', { timeout: 40000 }, async (t) => {
  const viewport = await readFile(path.join(root, 'apps/web/src/pages/next.astro'), 'utf8');
  assert.doesNotMatch(viewport.match(/<meta name="viewport"[^>]*>/)[0], /maximum-scale|user-scalable/, 'the page as served never limits zoom');
  const meta = (page) => page.evaluate(() => document.querySelector('meta[name="viewport"]').content);
  const small = (page) => page.evaluate(() => [...document.querySelectorAll('input, textarea, select, [contenteditable]')]
    .filter((el) => el.getClientRects().length && !/^(checkbox|radio|range|color|file|button|submit|reset|image|hidden)$/.test(el.type || '') && el.contentEditable !== 'false')
    .map((el) => ({ what: el.getAttribute('aria-label') || el.getAttribute('placeholder') || el.tagName, px: parseFloat(getComputedStyle(el).fontSize) }))
    .filter((f) => f.px < 16 && f.what !== 'Message composer'));
  const { page } = await openNext(t, { width: 390, height: 844 });
  assert.doesNotMatch(await meta(page), /maximum-scale/, 'pinch zoom is never limited off iOS (Android would block it)');
  // The chat's replies are text-sm, 14px (the page here may show none).
  const reply = await page.evaluate(() => { const el = document.querySelector('[data-reply]'); return el ? getComputedStyle(el).fontSize : '14px'; });
  assert.equal(reply, '14px');
  assert.equal(await page.locator('[data-slot="composer"] textarea').evaluate((el) => getComputedStyle(el).fontSize), reply, 'the composer is the chat\'s size');
  const layout = () => page.evaluate(() => ['header', '[data-slot="composer"]'].map((s) => {
    const r = document.querySelector(s)?.getBoundingClientRect();
    return r && [r.left, r.top, r.width, r.height].map(Math.round).join(',');
  }));
  const before = await layout();
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT phone-before-focus ' + (await page.screenshot()).toString('base64'));
  await page.locator('[data-slot="composer"] textarea').focus();
  await page.waitForTimeout(150);
  assert.deepEqual(await small(page), [], 'the composer and every other field on the page');
  assert.deepEqual(await layout(), before, 'the header and composer keep their place on focus');
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT phone-after-focus ' + (await page.screenshot()).toString('base64'));
  // A field whose own class sets a smaller size: the project search.
  await page.click('button[aria-label="Open threads sidebar"]');
  await page.click('[data-slot="project-switcher-trigger"]');
  await page.locator('[data-slot="project-switcher-popover"] input').focus();
  assert.deepEqual(await small(page), [], 'the project search');
  for (const ua of ['Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1',
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15']) {
    const ios = await openNext(t, { width: 390, height: 844 }, (ua) => {
      Object.defineProperty(navigator, 'userAgent', { get: () => ua });
      if (ua.includes('Macintosh')) Object.defineProperty(navigator, 'maxTouchPoints', { get: () => 5 });
    }, ua);
    assert.match(await meta(ios.page), /maximum-scale=1/, 'iOS (and an iPad asking for the desktop site) does not zoom on focus');
  }
  const desk = await openNext(t, { width: 1440, height: 900 });
  assert.equal(await desk.page.locator('[data-slot="composer"] textarea').evaluate((el) => getComputedStyle(el).fontSize), '14px', 'from md up the composer keeps its size');
});

// A reply line showed through the goal bar on a phone: every bar in the dock over the thread is solid, and the dock sits
// above the reading column, so text scrolled under a bar is hidden. The pinned cards and worker report come only from a
// live agent, so stand-ins with their slots check that the same rule covers them.
test('the goal bar and pinned bars over the thread are solid: no text shows through, at 390 and 1440', { timeout: 40000 }, async (t) => {
  for (const viewport of [{ width: 390, height: 844 }, { width: 1440, height: 900 }]) {
    const { page } = await openNext(t, viewport);
    if (viewport.width < 768) await page.click('button[aria-label="Open threads sidebar"]');
    await page.locator('[data-slot="sidebar-thread-card"]', { hasText: 'Event Horizon 0.1.9 goal' }).click();
    await page.locator('[data-slot="goal-bar"]').waitFor();
    assert.equal(await drawerGone(page), 0, `${viewport.width}px: the chats drawer has closed`);
    const seen = await page.evaluate(() => {
      const col = document.querySelector('[data-slot="thread-column"]'), dockCol = document.querySelector('[data-slot="dock-column"]');
      for (let i = 0; i < 40; i++) col.append(Object.assign(document.createElement('p'), { textContent: `A long reply line ${i} that scrolls under the goal bar.` }));
      for (const slot of ['pinned-card', 'worker-report']) { const el = document.createElement('div'); el.dataset.slot = slot; el.textContent = slot; dockCol.prepend(el) }
      const fold = document.createElement('details'); fold.dataset.slot = 'pinned-fold'; fold.innerHTML = '<summary>1 pinned</summary>'; dockCol.prepend(fold);
      const scroll = document.querySelector('[data-slot="thread-scroll"]');
      scroll.scrollTop = scroll.scrollHeight;
      const alpha = (c) => { const m = /\/\s*([\d.]+%?)\s*\)$/.exec(c) ?? /^rgba\([^,]+,[^,]+,[^,]+,\s*([\d.]+)\)$/.exec(c); return m ? parseFloat(m[1]) / (m[1].endsWith('%') ? 100 : 1) : 1 };
      const bars = ['goal-bar', 'pinned-card', 'worker-report'].map((s) => document.querySelector(`[data-slot="chat-dock"] [data-slot="${s}"]`)).concat(fold.querySelector('summary'));
      const dock = document.querySelector('[data-slot="chat-dock"]');
      return {
        see: bars.map((el) => ({ slot: el.dataset.slot ?? 'pinned-fold summary', bg: getComputedStyle(el).backgroundColor, a: alpha(getComputedStyle(el).backgroundColor) })).filter((b) => b.a < 1),
        dockZ: getComputedStyle(dock).zIndex, dockPos: getComputedStyle(dock).position,
        gap: Math.round(dock.getBoundingClientRect().top - scroll.getBoundingClientRect().bottom),
        hit: (() => { const r = bars[0].getBoundingClientRect(), el = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return bars[0].contains(el) || `${el?.tagName} ${el?.dataset?.slot ?? ''}` })(),
      };
    });
    assert.deepEqual(seen.see, [], `${viewport.width}px: every bar over the thread has a solid background`);
    assert.equal(seen.dockPos, 'relative', `${viewport.width}px: the dock is positioned`);
    assert.ok(Number(seen.dockZ) > 10, `${viewport.width}px: the dock sits above the thread's fades (z ${seen.dockZ})`);
    assert.ok(seen.gap >= 0, `${viewport.width}px: the thread's scroll area ends at or above the dock (${seen.gap})`);
    assert.equal(seen.hit, true, `${viewport.width}px: the goal bar is on top where it is drawn (${seen.hit})`);
    if (!process.env.GITHUB_ACTIONS) console.log(`P9_SHOT goal-bar-solid-${viewport.width} ` + (await page.screenshot()).toString('base64'));
  }
});

test('phone: scrolling past the end of a chat moves only the thread, never the whole screen', { timeout: 40000 }, async (t) => {
  const { page } = await openNext(t, { width: 390, height: 844 });
  await page.click('button[aria-label="Open threads sidebar"]');
  await page.locator('[data-slot="sidebar-thread-card"]', { hasText: 'Event Horizon 0.1.9 goal' }).click();
  await page.locator('[data-slot="goal-bar"]').waitFor();
  const scroll = page.locator('[data-slot="thread-scroll"]');
  await scroll.evaluate((el) => {
    const col = document.querySelector('[data-slot="thread-column"]');
    for (let i = 0; i < 40; i++) col.append(Object.assign(document.createElement('p'), { textContent: `A long reply line ${i}.` }));
    el.scrollTop = el.scrollHeight;
  });
  const where = () => page.evaluate(() => {
    const el = document.querySelector('[data-slot="thread-scroll"]'), shell = document.querySelector('[data-slot="next-app-shell"]');
    const css = (n) => getComputedStyle(n).overscrollBehaviorY;
    return {
      page: [window.scrollY, document.documentElement.scrollTop, document.body.scrollTop, visualViewport?.offsetTop ?? 0],
      shell: Math.round(shell.getBoundingClientRect().top), gap: Math.round(el.scrollHeight - el.scrollTop - el.clientHeight),
      overscroll: { thread: css(el), html: css(document.documentElement), body: css(document.body) },
      pageScrolls: document.documentElement.scrollHeight > innerHeight && getComputedStyle(document.documentElement).overflowY !== 'hidden',
    };
  });
  const before = await where();
  assert.equal(before.gap, 0, 'the thread starts at its end');
  await scroll.hover();
  for (let i = 0; i < 6; i++) { await page.mouse.wheel(0, 800); await page.waitForTimeout(60); }
  await page.waitForTimeout(300);
  const after = await where();
  assert.deepEqual(after.page, [0, 0, 0, 0], 'the page itself did not scroll');
  assert.equal(after.shell, before.shell, 'the whole screen did not move');
  assert.equal(after.gap, 0, 'the thread stays at its end');
  assert.deepEqual(after.overscroll, { thread: 'contain', html: 'none', body: 'none' }, 'a bounce past the end stays in the thread, and the page never bounces');
  assert.equal(after.pageScrolls, false, 'the page has nothing of its own to scroll');
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT overscroll-end-390 ' + (await page.screenshot()).toString('base64'));
});

// Too old with an Update button: no terminal command on screen. It comes only after the update really failed.
test('the Updates popover leaves a too-old program to its Update button, and gives the terminal command after a failed update', { timeout: 60000 }, async (t) => {
  const { page } = await openNext(t, { width: 1440, height: 900 }, () => {
    const program = (id, name, version, latest, needs) => ({ id, name, version, latest, error: 'too-old', install: `install ${id}`, update: `${id} update`,
      message: `${name} ${version} is too old for P9, which needs ${needs} or newer.` });
    const programs = [program('claude', 'Claude Code', '2.1.200', '2.1.400', '2.1.300'), program('codex', 'Codex', '0.170.0', '0.180.0', '0.177.4')];
    window.p9 = { updates: async () => ({ state: 'idle' }), chat: async (action, body) => {
      if (action === 'programs') return { status: 200, body: { programs } };
      // The first try changes nothing; the second moves the version but stops short of what P9 needs.
      if (action === 'updateProgram') {
        const after = window.tried ? '0.175.0' : '0.170.0';
        window.tried = true;
        return { status: 200, body: { before: '0.170.0', after, failed: after === '0.170.0', output: after === '0.170.0' ? 'no network' : '', program: { ...programs.find((p) => p.id === body.agent), version: after } } };
      }
      throw new Error('not in this test');
    } };
  });
  await page.locator('[data-slot="sidebar-footer-updates"]').click();
  const pop = page.locator('[data-slot="updates"]');
  await pop.getByText('Codex 0.170.0 is too old for P9, which needs 0.177.4 or newer.').waitFor();
  assert.equal(await pop.getByRole('button', { name: 'Update', exact: true }).count(), 2, 'Claude Code and Codex each have the button');
  assert.doesNotMatch(await pop.innerText(), /terminal|codex update|claude update/i);
  const shot = async (name) => { await page.waitForTimeout(300); if (!process.env.GITHUB_ACTIONS) console.log(`P9_SHOT ${name} ` + (await page.screenshot()).toString('base64')); };
  await shot('updates-popover-too-old-dark');
  await page.evaluate(() => document.documentElement.classList.remove('dark'));
  await shot('updates-popover-too-old-light');
  await page.evaluate(() => document.documentElement.classList.add('dark'));
  await pop.getByRole('button', { name: 'Update', exact: true }).last().click();
  await pop.getByText('Codex is still 0.170.0. It said: no network In a terminal: codex update').waitFor();
  assert.doesNotMatch(await pop.innerText(), /claude update/i);
  await shot('updates-popover-failed-dark');
  await page.evaluate(() => document.documentElement.classList.remove('dark'));
  await shot('updates-popover-failed-light');
  await pop.getByRole('button', { name: 'Update', exact: true }).last().click();
  await pop.getByText('Codex is now 0.175.0, still too old for P9. In a terminal: codex update').waitFor();
});

// The sidebar's Updates arrow, colored while a P9 update is ready or an agent program is too old. It opens the Updates popover: a row for P9 and one for
// each agent program (Claude Code, Codex), each with its update, a green check when up to date, or the install command to
// copy when missing. Settings no longer has an Updates row. A page with no daemon: no arrow.
test('L168: the Updates arrow opens a popover with P9 and the agent programs, each updated or checked', { timeout: 60000 }, async (t) => {
  const none = await openNext(t, { width: 1440, height: 900 });
  assert.equal(await none.page.locator('[data-slot="sidebar-footer-updates"]').count(), 0, 'no daemon, no arrow');
  const shot = async (page, name) => { if (!process.env.GITHUB_ACTIONS) console.log(`P9_SHOT ${name} ` + (await page.screenshot()).toString('base64')); };
  const program = (id, name, version, latest, error) => ({ id, name, version, latest, error, install: `install ${id}`, update: `${id} update`,
    message: error === 'not-installed' ? `${name} is not installed on this computer.` : error === 'too-old' ? `${name} ${version} is too old for P9.` : null });
  // Ready colors it. A failed download keeps its version but is not waiting; a window that can only open the updates page shows
  // the arrow muted. Then: P9 is current but Codex is too old, so the arrow is colored for the program alone. Last: Claude Code is behind
  // npm's newest but not too old (a stable channel runs behind it), so the arrow stays plain; its read does not ask npm.
  for (const [state, waits, programOnly] of [[{ state: 'ready', available: '0.2.0' }, true], [{ state: 'idle' }, false], [{ state: 'error', available: '0.2.0' }, false], [{ only: true }, false],
    [{ state: 'idle' }, true, true], [{ state: 'idle' }, false, 'npm']]) {
    const programs = programOnly === 'npm' ? [program('claude', 'Claude Code', '2.1.399', null, null), program('codex', 'Codex', '0.180.0', null, null)]
      : waits ? [program('claude', 'Claude Code', '2.1.400', '2.1.400', null), program('codex', 'Codex', '0.170.0', '0.180.0', 'too-old')]
      : [program('claude', 'Claude Code', null, '2.1.400', 'not-installed'), program('codex', 'Codex', '0.180.0', '0.180.0', null)];
    const { page } = await openNext(t, { width: 1440, height: 900 }, ([u, programs]) => {
      const chat = async (action, body) => {
        if (action === 'programs') { (window.asked ??= []).push(body); return { status: 200, body: { programs: programs.map((p) => ({ ...p, latest: body?.latest === false ? null : p.latest ?? '2.1.400' })) } }; }
        if (action === 'updateProgram') { window.updated = body; const p = { ...programs.find((q) => q.id === body.agent), version: '0.180.0', error: null, message: null }; return { status: 200, body: { before: '0.170.0', after: '0.180.0', output: '', program: p } }; }
        throw new Error('not in this test');
      };
      window.p9 = u.only ? { openUpdates() {}, chat } : { updates: async () => u, chat };
    }, [state, programs]);
    const arrow = page.locator('[data-slot="sidebar-footer-updates"]');
    await arrow.waitFor();
    if (programOnly === 'npm') {
      await page.waitForFunction(() => window.asked?.length);
      await page.waitForTimeout(300);
      assert.deepEqual(await page.evaluate(() => window.asked), [{ latest: false }], 'the arrow reads the programs without npm');
    }
    const says = !waits ? 'Updates' : programOnly ? 'Codex needs an update' : 'P9 0.2.0 is ready. Click to update';
    await page.waitForFunction(label => document.querySelector('[data-slot="sidebar-footer-updates"]')?.getAttribute('aria-label') === label, says);
    const [c, muted] = await arrow.evaluate((el) => [getComputedStyle(el).color, getComputedStyle(el.nextElementSibling || el.previousElementSibling).color]);
    assert.equal(c !== muted, waits, `the arrow is ${waits ? '' : 'not '}colored (${c} vs ${muted})`);
    if (!['idle', 'ready'].includes(state.state) || state.only || programOnly) continue;
    await arrow.click();
    const pop = page.locator('[data-slot="updates"]');
    await pop.waitFor();
    if (waits) {
      await pop.getByText('P9 0.2.0 is downloaded.', { exact: false }).waitFor();
      await pop.getByText('Claude Code 2.1.400 is the newest.').waitFor();
      assert.equal(await pop.locator('[data-slot="up-to-date"]').count(), 1, 'Claude Code alone is up to date');
      await pop.getByText('Codex 0.170.0 is too old for P9.').waitFor();
      await shot(page, 'updates-popover-waiting');
      await pop.getByRole('button', { name: 'Update', exact: true }).click();
      await pop.getByText('Updated from 0.170.0 to 0.180.0.').waitFor();
      assert.deepEqual(await page.evaluate(() => window.updated), { agent: 'codex' });
      assert.equal(await pop.locator('[data-slot="up-to-date"]').count(), 2, 'Codex is up to date after its update');
    } else {
      await pop.getByText('Claude Code is not installed on this computer.').waitFor();
      await pop.getByText('install claude', { exact: true }).waitFor();
      await pop.getByRole('button', { name: 'Copy the command' }).waitFor();
      assert.equal(await pop.locator('[data-slot="up-to-date"]').count(), 2, 'P9 and Codex are up to date');
      await shot(page, 'updates-popover-missing');
    }
    // The arrow closes it again, and Settings has no Updates row now.
    await arrow.click();
    await pop.waitFor({ state: 'detached' });
    await page.locator('[data-slot="sidebar-footer-settings"]').click();
    const dlg = page.getByRole('dialog', { name: 'Settings' });
    await dlg.locator('[data-slot="settings-maintenance"]').waitFor();
    assert.equal(await dlg.locator('[data-slot="settings-maintenance"]').getByText('Updates', { exact: true }).count(), 0, 'no Updates row in Settings');
  }
});

test('the model menu names each agent as text in its rail, on desktop and on a phone, and a long name stays inside', { timeout: 60000 }, async (t) => {
  for (const [size, viewport] of [['desktop', { width: 1440, height: 900 }], ['phone', { width: 390, height: 844 }]]) {
    const { page, context } = await openNext(t, viewport);
    await page.click('[data-slot="model-menu-trigger"]');
    const rail = page.locator('[data-slot="model-agent-rail"]');
    await rail.waitFor();
    for (const theme of ['light', 'dark']) {
      await page.evaluate((dark) => document.documentElement.classList.toggle('dark', dark), theme === 'dark');
      await page.waitForTimeout(400); // the theme's colour fade
      if (!process.env.GITHUB_ACTIONS) console.log(`P9_SHOT rail-${size}-${theme} ` + (await page.screenshot()).toString('base64'));
    }
    // Each name is drawn whole, inside the rail, and is the button's exact accessible name.
    const read = () => rail.evaluate((el) => {
      const r = el.getBoundingClientRect(), menu = el.closest('[data-slot="model-menu-popover"]').getBoundingClientRect();
      return {
        inMenu: r.left >= menu.left - 1 && r.right <= menu.right + 1,
        agents: [...el.querySelectorAll('button')].slice(1).map((b) => {
          const s = b.querySelector('span'), q = b.getBoundingClientRect(), n = s?.getBoundingClientRect();
          return { text: b.innerText.trim(), whole: !!s && s.scrollWidth <= s.clientWidth, inside: q.left >= r.left && q.right <= r.right && q.top >= r.top && q.bottom <= r.bottom && !!n && n.left >= q.left && n.right <= q.right };
        }),
      };
    });
    const names = ['Primary Agent', 'Review Agent', 'Fast Agent'];
    assert.deepEqual(await read(), { inMenu: true, agents: names.map((text) => ({ text, whole: true, inside: true })) }, `${size}: the rail names each agent`);
    for (const name of names) assert.equal(await rail.getByRole('button', { name, exact: true }).count(), 1, `${size}: ${name} by its name`);
    await rail.getByRole('button', { name: 'Review Agent', exact: true }).click();
    assert.equal(await rail.getByRole('button', { name: 'Review Agent', exact: true }).getAttribute('aria-pressed'), 'true', `${size}: a name still picks its agent`);
    // A profile's name can be long: it is cut short inside the rail.
    await rail.locator('button span').first().evaluate((s) => { s.textContent = 'A very long provider profile name that no rail has the room to show whole'; });
    const long = await read();
    assert.deepEqual([long.inMenu, long.agents.every((a) => a.inside), long.agents[0].whole], [true, true, false], `${size}: a long name is cut short inside the rail`);
    // The rail's names take room from the models: a model name cut short is whole in its tooltip.
    assert.equal(await page.locator('[data-slot="model-menu-popover"]').getByTitle('Model Review', { exact: true }).count(), 1, `${size}: a model name has its tooltip`);
    await context.close();
  }
});
});
