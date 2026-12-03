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

test('/next v4 chat layout: floating overlay right panels, Macros stability, scrollbar stability, resizable sidebar, fonts, and 390px bounds', { timeout: 60000 }, async (t) => {
  const port = await startStaticDist(t);
  const browser = await chromium.launch();
  t.after(() => browser.close());

  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  const pageErrors = [];
  page.on('pageerror', (e) => pageErrors.push(e.message));

  await page.goto(`http://127.0.0.1:${port}/next/`, { waitUntil: 'networkidle' });
  await page.evaluate(() => document.fonts.ready);

  // 1. Inter and JetBrains Mono loaded from installed font packages, pure black void
  const themeInfo = await page.evaluate(() => ({
    loaded: [...new Set([...document.fonts].filter((f) => f.status === 'loaded').map((f) => f.family))],
    bodyFont: getComputedStyle(document.body).fontFamily,
    bodyBg: getComputedStyle(document.body).backgroundColor,
    dockBg: getComputedStyle(document.querySelector('[data-slot="chat-dock"]')).backgroundColor,
  }));
  assert.ok(themeInfo.loaded.some((f) => /Inter/i.test(f)), `Inter font must load; got ${themeInfo.loaded.join(', ')}`);
  assert.ok(themeInfo.loaded.some((f) => /JetBrains Mono/i.test(f)), `JetBrains Mono must load; got ${themeInfo.loaded.join(', ')}`);
  assert.match(themeInfo.bodyFont, /Inter/i, 'body must use Inter');
  assert.equal(themeInfo.bodyBg, 'rgb(0, 0, 0)', 'page background must be full black #000');
  assert.equal(themeInfo.dockBg, themeInfo.bodyBg, 'dock background must equal page background');

  // 2. Composer taller than Solid Glass default
  const composerMetrics = await page.evaluate(() => {
    const box = document.querySelector('[data-slot="composer"]')?.getBoundingClientRect();
    const ta = document.querySelector('[data-slot="composer"] textarea');
    return { height: box?.height ?? 0, taMinHeight: ta ? parseFloat(getComputedStyle(ta).minHeight) : 0 };
  });
  assert.ok(composerMetrics.taMinHeight >= 48, `composer textarea min-height (${composerMetrics.taMinHeight}px) must be taller than default`);
  assert.ok(composerMetrics.height >= 80, `composer height (${composerMetrics.height}px) must be taller than default`);

  // 3. No thread element sits under the bottom dock, AskCard fully visible, and Usage & Macros has inner padding
  const dockGeometry = await page.evaluate(() => {
    const scroll = document.querySelector('[data-slot="thread-scroll"]')?.getBoundingClientRect();
    const dock = document.querySelector('[data-slot="chat-dock"]')?.getBoundingClientRect();
    const ask = document.querySelector('[data-slot="ask-card"]')?.getBoundingClientRect();
    const macros = document.querySelector('[data-slot="macros-panel"]')?.getBoundingClientRect();
    const usage = document.querySelector('[data-slot="usage-pace"]')?.getBoundingClientRect();
    return {
      scrollBottom: scroll?.bottom ?? 0,
      scrollTop: scroll?.top ?? 0,
      dockTop: dock?.top ?? 0,
      askTop: ask?.top ?? 0,
      askBottom: ask?.bottom ?? 0,
      usageLeftInset: macros && usage ? usage.left - macros.left : 0,
      usageRightInset: macros && usage ? macros.right - usage.right : 0,
    };
  });
  assert.ok(dockGeometry.scrollBottom <= dockGeometry.dockTop + 1,
    `thread scroll bottom (${dockGeometry.scrollBottom}) must not sit under dock top (${dockGeometry.dockTop})`);
  assert.ok(dockGeometry.askBottom > 0 && dockGeometry.askBottom <= dockGeometry.dockTop + 1,
    `AskCard bottom (${dockGeometry.askBottom}) must be fully visible above dock top (${dockGeometry.dockTop})`);
  assert.ok(dockGeometry.askTop >= dockGeometry.scrollTop - 1,
    `AskCard top (${dockGeometry.askTop}) must be inside visible scroll area (${dockGeometry.scrollTop})`);
  assert.ok(dockGeometry.usageLeftInset >= 10 && dockGeometry.usageRightInset >= 10,
    `Usage & Macros card must have inner horizontal padding (left=${dockGeometry.usageLeftInset}, right=${dockGeometry.usageRightInset})`);

  // 4. (a) Opening Files floats above chat: chat-main box, thread-column x, and Macros box all stay unchanged (<= 1px)
  const macrosBefore = await page.locator('[data-slot="macros-panel"]').boundingBox();
  const mainBefore = await page.locator('[data-slot="chat-main"]').boundingBox();
  const colBefore = await page.locator('[data-slot="thread-column"]').boundingBox();
  assert.ok(macrosBefore && mainBefore && colBefore, 'Macros, chat-main, and thread-column must be visible');

  await page.click('button[aria-label="Toggle Files panel"]');
  await page.waitForTimeout(200);
  const filesBox = await page.locator('[data-slot="files-panel"]').boundingBox();
  const macrosWithFiles = await page.locator('[data-slot="macros-panel"]').boundingBox();
  const mainWithFiles = await page.locator('[data-slot="chat-main"]').boundingBox();
  const colWithFiles = await page.locator('[data-slot="thread-column"]').boundingBox();
  assert.ok(filesBox, 'Files panel must open');
  assert.ok(filesBox.y >= macrosWithFiles.y + macrosWithFiles.height - 2, 'Files must stack below Macros');
  assert.ok(Math.abs(macrosWithFiles.y - macrosBefore.y) <= 1, 'Macros y must not move when Files opens');
  assert.ok(Math.abs(macrosWithFiles.x - macrosBefore.x) <= 1, 'Macros x must not move when Files opens');
  assert.ok(Math.abs(macrosWithFiles.width - macrosBefore.width) <= 1, 'Macros width must not change when Files opens');
  assert.ok(Math.abs(macrosWithFiles.height - macrosBefore.height) <= 1, 'Macros height must not change when Files opens');
  assert.ok(Math.abs(mainWithFiles.x - mainBefore.x) <= 1 && Math.abs(mainWithFiles.width - mainBefore.width) <= 1,
    `opening Files must leave chat-main box unchanged (${mainBefore.x},${mainBefore.width} -> ${mainWithFiles.x},${mainWithFiles.width})`);
  assert.ok(Math.abs(colWithFiles.x - colBefore.x) <= 1,
    `opening Files must leave thread-column x unchanged (${colBefore.x} -> ${colWithFiles.x})`);

  // Close Files and Macros so all right panels close, then reopen Files: chat-main box and thread-column x still unchanged
  await page.click('button[aria-label="Toggle Files panel"]');
  await page.click('button[aria-label="Toggle Macros panel"]');
  await page.waitForTimeout(200);
  const mainNoPanels = await page.locator('[data-slot="chat-main"]').boundingBox();
  const colNoPanels = await page.locator('[data-slot="thread-column"]').boundingBox();
  assert.ok(Math.abs(mainNoPanels.width - mainBefore.width) <= 1,
    `closing all right panels must leave chat-main width unchanged (${mainBefore.width} -> ${mainNoPanels.width})`);
  assert.ok(Math.abs(colNoPanels.x - colBefore.x) <= 1,
    `closing all right panels must leave thread-column x unchanged (${colBefore.x} -> ${colNoPanels.x})`);

  await page.click('button[aria-label="Toggle Files panel"]');
  await page.waitForTimeout(200);
  const mainOnlyFiles = await page.locator('[data-slot="chat-main"]').boundingBox();
  const colOnlyFiles = await page.locator('[data-slot="thread-column"]').boundingBox();
  assert.ok(Math.abs(mainOnlyFiles.width - mainNoPanels.width) <= 1,
    `opening Files from closed must leave chat-main width unchanged (${mainNoPanels.width} -> ${mainOnlyFiles.width})`);
  assert.ok(Math.abs(colOnlyFiles.x - colNoPanels.x) <= 1,
    `opening Files from closed must leave thread-column x unchanged (${colNoPanels.x} -> ${colOnlyFiles.x})`);

  // Restore Macros open, Files closed
  await page.click('button[aria-label="Toggle Macros panel"]');
  await page.click('button[aria-label="Toggle Files panel"]');
  await page.waitForTimeout(200);

  // Verify top fade element renders at top of thread scroll area
  const fadeTop = await page.locator('[data-slot="thread-fade-top"]').boundingBox();
  assert.ok(fadeTop && fadeTop.height >= 40, `top thread fade must render visibly (height=${fadeTop?.height ?? 0})`);

  // 5. (b) Thread text column x stays within 1px when the thread gains or loses a scrollbar
  const colWithScroll = await page.evaluate(() => {
    const sc = document.querySelector('[data-slot="thread-scroll"]');
    const col = document.querySelector('[data-slot="thread-column"]');
    return {
      overflows: sc.scrollHeight > sc.clientHeight,
      x: col.getBoundingClientRect().x,
    };
  });
  assert.equal(colWithScroll.overflows, true, 'seeded coordinator thread should overflow and have a scrollbar');

  // Switch to an empty thread (no scrollbar) and compare column x
  await page.click('button:has-text("Sandbox code mode")');
  await page.waitForTimeout(150);
  const colWithoutScroll = await page.evaluate(() => {
    const sc = document.querySelector('[data-slot="thread-scroll"]');
    const col = document.querySelector('[data-slot="thread-column"]');
    return {
      overflows: sc.scrollHeight > sc.clientHeight,
      x: col.getBoundingClientRect().x,
    };
  });
  assert.equal(colWithoutScroll.overflows, false, 'empty thread should not have a scrollbar');
  assert.ok(Math.abs(colWithScroll.x - colWithoutScroll.x) <= 1,
    `thread column x must stay within 1px when gaining/losing scrollbar (with=${colWithScroll.x}, without=${colWithoutScroll.x})`);

  // Switch back to Coordinator thread
  await page.click('button:has-text("P9 0.1.9 Coordinator")');
  await page.waitForTimeout(150);

  // 6. Left sidebar drag-resizable with shadcn resizable, min/max enforced, persisted across reload
  const handle = page.locator('[data-slot="resizable-handle"]');
  const sidebar = page.locator('[data-slot="next-sidebar-surface"]');
  const handleBox = await handle.boundingBox();
  const initialSidebar = await sidebar.boundingBox();
  assert.ok(handleBox && initialSidebar, 'resizable handle and sidebar must render');

  await page.mouse.move(handleBox.x + handleBox.width / 2, handleBox.y + handleBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(handleBox.x + handleBox.width / 2 + 90, handleBox.y + handleBox.height / 2, { steps: 8 });
  await page.mouse.up();
  await page.waitForTimeout(150);

  const grownSidebar = await sidebar.boundingBox();
  assert.ok(grownSidebar.width > initialSidebar.width + 40, `sidebar should grow on drag (${initialSidebar.width} -> ${grownSidebar.width})`);
  const savedWidth = await page.evaluate(() => Number(localStorage.getItem('p9-next-sidebar-width')));
  assert.ok(savedWidth >= 200 && savedWidth <= 420, `saved width ${savedWidth} must be within [200, 420]`);

  await page.reload({ waitUntil: 'networkidle' });
  const reloadedSidebar = await page.locator('[data-slot="next-sidebar-surface"]').boundingBox();
  assert.ok(Math.abs(reloadedSidebar.width - grownSidebar.width) <= 25,
    `reloaded sidebar width (${reloadedSidebar.width}) should match persisted width (${grownSidebar.width})`);

  const h2 = await page.locator('[data-slot="resizable-handle"]').boundingBox();
  await page.mouse.move(h2.x + h2.width / 2, h2.y + h2.height / 2);
  await page.mouse.down();
  await page.mouse.move(h2.x + 500, h2.y + h2.height / 2, { steps: 10 });
  await page.mouse.up();
  await page.waitForTimeout(150);
  const maxSidebar = await page.locator('[data-slot="next-sidebar-surface"]').boundingBox();
  assert.ok(maxSidebar.width <= 425, `sidebar width (${maxSidebar.width}) must respect max bound`);

  const h3 = await page.locator('[data-slot="resizable-handle"]').boundingBox();
  await page.mouse.move(h3.x + h3.width / 2, h3.y + h3.height / 2);
  await page.mouse.down();
  await page.mouse.move(40, h3.y + h3.height / 2, { steps: 10 });
  await page.mouse.up();
  await page.waitForTimeout(150);
  const minSidebar = await page.locator('[data-slot="next-sidebar-surface"]').boundingBox();
  assert.ok(minSidebar.width >= 170, `sidebar width (${minSidebar.width}) must respect min bound`);

  // 7. (c) Phone width (<48rem): drawer instead of split sidebar, and nothing wider than 390px viewport
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(250);
  assert.equal(await page.locator('[data-slot="resizable-handle"]').count(), 0, 'phone width must not render desktop resize handle');

  const phoneOverflow = await page.evaluate(() => {
    const vw = window.innerWidth;
    const docScrollWidth = document.documentElement.scrollWidth;
    const dockEls = [...document.querySelectorAll('[data-slot="chat-dock"] button, [data-slot="chat-dock"] textarea')];
    const clipped = dockEls
      .map((el) => {
        const r = el.getBoundingClientRect();
        return { text: (el.textContent || el.getAttribute('aria-label') || '').trim().slice(0, 30), left: Math.round(r.left), right: Math.round(r.right), width: Math.round(r.width) };
      })
      .filter((r) => r.width > 0 && (r.left < 0 || r.right > vw + 1));
    return { vw, docScrollWidth, clipped };
  });
  assert.ok(phoneOverflow.docScrollWidth <= phoneOverflow.vw,
    `page scrollWidth (${phoneOverflow.docScrollWidth}) must not exceed viewport (${phoneOverflow.vw}) at 390px`);
  assert.deepEqual(phoneOverflow.clipped, [],
    `no dock control may overflow 390px viewport: ${JSON.stringify(phoneOverflow.clipped)}`);

  await page.click('button[aria-label="Open threads sidebar"]');
  assert.equal(await page.locator('[data-slot="next-sidebar-surface"]').isVisible(), true, 'phone sidebar drawer must open');

  assert.deepEqual(pageErrors, [], `unexpected page errors: ${pageErrors.join('; ')}`);
  await context.close();
});
