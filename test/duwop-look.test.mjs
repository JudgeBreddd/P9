// /next's look with its UI from DUWOP (design-suite DUWOP plan, Phase 6): Chat, Dev and Bento at 1440 px and Chat on a
// 390 px phone, from the built dist on the fake store. No page errors, no sideways scroll; screenshots go out as
// "P9_SHOT duwop-<view>-<width>" so the same test run on main and on a branch gives a before and after.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';

const dist = fileURLToPath(new URL('../apps/web/dist', import.meta.url));
const MIME = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript', '.mjs': 'text/javascript', '.json': 'application/json', '.svg': 'image/svg+xml', '.woff2': 'font/woff2' };

test('/next Chat, Dev and Bento draw with no errors at 1440 px, and Chat at 390 px', { timeout: 120000 }, async (t) => {
  const server = http.createServer(async (req, res) => {
    let file = path.join(dist, new URL(req.url, 'http://x').pathname);
    try {
      if ((await stat(file)).isDirectory()) file = path.join(file, 'index.html');
      res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' }).end(await readFile(file));
    } catch { res.writeHead(404).end(); }
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const bad = [];
  for (const [width, views] of [[1440, ['chat', 'dev', 'bento']], [390, ['chat']]]) {
    const page = await browser.newPage({ viewport: { width, height: width > 400 ? 900 : 844 } });
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    const res = await page.goto(`http://127.0.0.1:${server.address().port}/next/`, { waitUntil: 'networkidle' });
    assert.equal(res.status(), 200, 'dist/next is built'); // a missing dist would draw a blank page with no errors
    await page.evaluate(() => document.fonts.ready);
    for (const [i, view] of views.entries()) {
      if (view !== 'chat') await page.keyboard.press(`Control+${i + 1}`);
      // The key really switched views: the browser build draws each one's placeholder.
      if (view !== 'chat') await page.getByText(view === 'dev' ? 'Dev Focus opens in the P9 desktop app' : /The widget board did not (start|load)/).first().waitFor({ timeout: 10000 });
      await page.waitForTimeout(1200);
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      console.log(`${view}@${width}: errors ${errors.length}; sideways ${overflow}px`);
      if (!process.env.GITHUB_ACTIONS) console.log(`P9_SHOT duwop-${view}-${width} ` + (await page.screenshot()).toString('base64'));
      if (errors.length || overflow > 0) bad.push(`${view}@${width}: ${errors.join(' | ')} overflow ${overflow}`);
    }
    await page.close();
  }
  assert.deepEqual(bad, []);
});
