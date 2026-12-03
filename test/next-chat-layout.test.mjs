import test from 'node:test';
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

test('/next v4 chat layout: floating overlay clearance, model menu, project switcher, state groups, red stop, and 390px bounds', { timeout: 60000 }, async (t) => {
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

  // 2. Composer taller than Solid Glass default + AskCard fully visible above dock + Usage & Macros padding
  const dockGeometry = await page.evaluate(() => {
    const scroll = document.querySelector('[data-slot="thread-scroll"]')?.getBoundingClientRect();
    const dock = document.querySelector('[data-slot="chat-dock"]')?.getBoundingClientRect();
    const ask = document.querySelector('[data-slot="ask-card"]')?.getBoundingClientRect();
    const macros = document.querySelector('[data-slot="macros-panel"]')?.getBoundingClientRect();
    const usage = document.querySelector('[data-slot="usage-pace"]')?.getBoundingClientRect();
    const comp = document.querySelector('[data-slot="composer"]')?.getBoundingClientRect();
    const ta = document.querySelector('[data-slot="composer"] textarea');
    return {
      scrollBottom: scroll?.bottom ?? 0,
      scrollTop: scroll?.top ?? 0,
      dockTop: dock?.top ?? 0,
      askTop: ask?.top ?? 0,
      askBottom: ask?.bottom ?? 0,
      usageLeftInset: macros && usage ? usage.left - macros.left : 0,
      usageRightInset: macros && usage ? macros.right - usage.right : 0,
      composerHeight: comp?.height ?? 0,
      taMinHeight: ta ? parseFloat(getComputedStyle(ta).minHeight) : 0,
    };
  });
  assert.ok(dockGeometry.taMinHeight >= 48 && dockGeometry.composerHeight >= 80, 'composer must remain taller than default');
  assert.ok(dockGeometry.scrollBottom <= dockGeometry.dockTop + 1, 'thread scroll must not sit under dock');
  assert.ok(dockGeometry.askBottom > 0 && dockGeometry.askBottom <= dockGeometry.dockTop + 1, 'AskCard must be visible above dock');
  assert.ok(dockGeometry.usageLeftInset >= 10 && dockGeometry.usageRightInset >= 10, 'Usage & Macros must have horizontal padding');

  // 3. Working / Settled counts match fake data (2 Working, 12 Settled, Show 2 more)
  const workingCount = await page.locator('[data-slot="sidebar-working-count"]').textContent();
  const settledCount = await page.locator('[data-slot="sidebar-settled-count"]').textContent();
  assert.equal(workingCount?.trim(), '2', 'Working count must match seeded running chats (2)');
  assert.equal(settledCount?.trim(), '12', 'Settled count must match seeded non-running chats (12)');
  const showMoreBtn = page.locator('[data-slot="sidebar-show-more"]');
  assert.equal(await showMoreBtn.isVisible(), true, 'Settled must cap at 10 and show Show N more');
  assert.match((await showMoreBtn.textContent()) || '', /Show 2 more/);

  // 4. Project switcher filters sidebar list and updates counts
  await page.click('[data-slot="project-switcher-trigger"]');
  await page.waitForTimeout(150);
  assert.equal(await page.locator('[data-slot="project-switcher-popover"]').isVisible(), true, 'project switcher popover must open');
  await page.locator('[data-slot="project-switcher-popover"] [data-slot="command-item"]', { hasText: 'LaunchBay' }).click();
  await page.waitForTimeout(150);
  assert.match((await page.locator('[data-slot="project-switcher-trigger"]').textContent()) || '', /LaunchBay/);
  assert.equal((await page.locator('[data-slot="sidebar-working-count"]').textContent())?.trim(), '0', 'LaunchBay has 0 working chats');
  assert.equal((await page.locator('[data-slot="sidebar-settled-count"]').textContent())?.trim(), '2', 'LaunchBay has 2 settled chats');

  // Switch back to All projects
  await page.click('[data-slot="project-switcher-trigger"]');
  await page.waitForTimeout(150);
  await page.locator('[data-slot="project-switcher-popover"] [data-slot="command-item"]', { hasText: 'All projects' }).click();
  await page.waitForTimeout(150);
  assert.equal((await page.locator('[data-slot="sidebar-working-count"]').textContent())?.trim(), '2');
  assert.equal((await page.locator('[data-slot="sidebar-settled-count"]').textContent())?.trim(), '12');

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

  // 6. Composer while running: send becomes a round red stop button
  await page.locator('[data-slot="sidebar-working-group"] [data-slot="sidebar-thread-card"]').first().click();
  await page.waitForTimeout(150);
  const stopBtnInfo = await page.evaluate(() => {
    const btn = document.querySelector('[data-slot="composer"] button[aria-label="Stop"]');
    if (!btn) return null;
    const cs = getComputedStyle(btn);
    return { radius: parseFloat(cs.borderRadius), bg: cs.backgroundColor };
  });
  assert.ok(stopBtnInfo, 'running chat must show Stop button in composer');
  assert.ok(stopBtnInfo.radius >= 16, `Stop button must be round (radius=${stopBtnInfo.radius})`);
  assert.notEqual(stopBtnInfo.bg, 'rgba(0, 0, 0, 0)', `Stop button must have red fill, got ${stopBtnInfo.bg}`);

  // Switch back to Coordinator thread
  await page.locator('[data-slot="sidebar-settled-group"] [data-slot="sidebar-thread-card"]', { hasText: 'P9 0.1.9 Coordinator' }).click();
  await page.waitForTimeout(150);

  // 7. (a) Floating overlay + Macros stability + left x unchanged + zero thread text nodes intersecting panel box (1440 & 1200)
  const macrosBefore = await page.locator('[data-slot="macros-panel"]').boundingBox();
  const mainBefore = await page.locator('[data-slot="chat-main"]').boundingBox();
  const colBefore = await page.locator('[data-slot="thread-column"]').boundingBox();
  assert.ok(macrosBefore && mainBefore && colBefore);

  await page.click('button[aria-label="Toggle Files panel"]');
  await page.waitForTimeout(260);
  const filesBox = await page.locator('[data-slot="files-panel"]').boundingBox();
  const macrosWithFiles = await page.locator('[data-slot="macros-panel"]').boundingBox();
  const mainWithFiles = await page.locator('[data-slot="chat-main"]').boundingBox();
  const colWithFiles = await page.locator('[data-slot="thread-column"]').boundingBox();
  assert.ok(filesBox && filesBox.y >= macrosWithFiles.y + macrosWithFiles.height - 2, 'Files must stack below Macros');
  assert.ok(Math.abs(macrosWithFiles.y - macrosBefore.y) <= 1 && Math.abs(macrosWithFiles.x - macrosBefore.x) <= 1, 'Macros must not move');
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

  // Close Files and Macros at 1200px and confirm left x stays unchanged (<= 1px) while right edge expands back
  await page.click('button[aria-label="Toggle Files panel"]');
  await page.click('button[aria-label="Toggle Macros panel"]');
  await page.waitForTimeout(300);
  const col1200Closed = await page.locator('[data-slot="thread-column"]').boundingBox();
  assert.ok(Math.abs(col1200Open.x - col1200Closed.x) <= 1,
    `thread-column left x must stay unchanged at 1200px when panels close (${col1200Open.x} -> ${col1200Closed.x})`);
  assert.ok(col1200Closed.width > col1200Open.width + 80,
    `thread-column right edge should expand when overlapping panels close (${col1200Open.width} -> ${col1200Closed.width})`);

  // Restore 1440px and Macros open
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.click('button[aria-label="Toggle Macros panel"]');
  await page.waitForTimeout(260);

  // 8. (b) Thread text column x stays within 1px when gaining or losing a scrollbar
  const colWithScroll = await page.evaluate(() => {
    const sc = document.querySelector('[data-slot="thread-scroll"]');
    const col = document.querySelector('[data-slot="thread-column"]');
    return { overflows: sc.scrollHeight > sc.clientHeight, x: col.getBoundingClientRect().x };
  });
  assert.equal(colWithScroll.overflows, true, 'seeded coordinator thread should overflow');
  await page.locator('[data-slot="sidebar-settled-group"] [data-slot="sidebar-thread-card"]', { hasText: 'Sandbox code mode' }).click();
  await page.waitForTimeout(150);
  const colWithoutScroll = await page.evaluate(() => {
    const sc = document.querySelector('[data-slot="thread-scroll"]');
    const col = document.querySelector('[data-slot="thread-column"]');
    return { overflows: sc.scrollHeight > sc.clientHeight, x: col.getBoundingClientRect().x };
  });
  assert.equal(colWithoutScroll.overflows, false, 'empty thread should not overflow');
  assert.ok(Math.abs(colWithScroll.x - colWithoutScroll.x) <= 1,
    `thread column x must stay within 1px when gaining/losing scrollbar (${colWithScroll.x} vs ${colWithoutScroll.x})`);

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
