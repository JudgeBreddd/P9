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

// The built dist on a throwaway local server, closed with the test.
async function serveDist(t) {
  const server = http.createServer(async (req, res) => {
    let file = path.join(dist, new URL(req.url, 'http://x').pathname);
    try {
      if ((await stat(file)).isDirectory()) file = path.join(file, 'index.html');
      res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' }).end(await readFile(file));
    } catch { res.writeHead(404).end(); }
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  return `http://127.0.0.1:${server.address().port}/next/`;
}

test('/next Chat, Dev and Bento draw with no errors at 1440 px, and Chat at 390 px', { timeout: 120000 }, async (t) => {
  const url = await serveDist(t);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const bad = [];
  for (const [width, views] of [[1440, ['chat', 'dev', 'bento']], [390, ['chat']]]) {
    const page = await browser.newPage({ viewport: { width, height: width > 400 ? 900 : 844 } });
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    const res = await page.goto(url, { waitUntil: 'networkidle' });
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

// The fades at the chat's edges and beside the floating cards end in the theme's own background, so over an empty
// stretch of chat they cannot be seen. A fixed colour in a stop shows as a band under every other background.
test('/next edge fades are invisible over an empty chat in the default and coloured themes', { timeout: 120000 }, async (t) => {
  const url = await serveDist(t);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const shot = (name, png) => { if (!process.env.GITHUB_ACTIONS) console.log(`P9_SHOT ${name} ` + png.toString('base64')); };
  const bands = [];
  for (const [theme, width] of [['', 1440], ['olympus', 1440], ['aphrodite-blue', 1440], ['olympus', 390]]) {
    const name = `${theme || 'default'}-${width}`;
    const page = await browser.newPage({ viewport: { width, height: width > 400 ? 900 : 844 } });
    await page.addInitScript((id) => localStorage.setItem('p9-next-theme', id), theme);
    await page.goto(url, { waitUntil: 'networkidle' });
    await page.evaluate(() => document.fonts.ready);
    assert.equal(await page.evaluate(() => document.documentElement.dataset.theme ?? ''), theme);
    await page.waitForTimeout(1200);
    shot(`fade-${name}`, await page.screenshot());

    // Only the fades are left over the background: the thread's text and the cards' drop shadows are taken away.
    await page.addStyleTag({ content: '[data-slot="thread-scroll"] { visibility: hidden !important } * { box-shadow: none !important; transition: none !important }' });
    const areas = await page.evaluate(() => {
      const box = (r, x = r.x, w = r.width) => ({ x, y: r.y, width: w, height: r.height });
      const at = (s) => document.querySelector(s).getBoundingClientRect();
      const side = [...document.querySelectorAll('.next-fade-edge-l')].find((el) => el.getBoundingClientRect().width);
      // The top and bottom areas stop short of the floating cards, which lie over those fades.
      const clear = (r) => box(r, r.x, (side ? side.getBoundingClientRect().x - 32 : r.right) - r.x);
      return {
        top: clear(at('[data-slot="thread-fade-top"]')),
        bottom: clear(at('[data-slot="thread-fade-bottom"]')),
        ...(side && { side: box(side.getBoundingClientRect(), side.getBoundingClientRect().x - 32, 32) }),
        plain: { x: at('[data-slot="thread-scroll"]').x + 4, y: at('[data-slot="thread-scroll"]').y + at('[data-slot="thread-scroll"]').height / 2, width: 1, height: 1 },
      };
    });
    if (width > 400) assert.ok(areas.side, `${name}: a floating card with its side fade is on screen`);
    // A fade that stopped painting would also match the background, so each one still has its gradient.
    const painted = await page.evaluate(() => [['[data-slot="thread-fade-top"]'], ['[data-slot="thread-fade-bottom"]'], ['.next-fade-edge-l', '::before']]
      .flatMap(([selector, pseudo]) => [...document.querySelectorAll(selector)].filter((el) => el.getBoundingClientRect().width).slice(0, 1)
        .map((el) => getComputedStyle(el, pseudo).backgroundImage.startsWith('linear-gradient('))));
    assert.deepEqual(painted, areas.side ? [true, true, true] : [true, true], `${name}: every fade paints a gradient`);
    // The most any pixel of an area differs from the first pixel of the plain background, per channel.
    const pixels = async (clip) => page.evaluate(async (src) => {
      const img = new Image();
      img.src = src;
      await img.decode();
      const canvas = new OffscreenCanvas(img.width, img.height).getContext('2d');
      canvas.drawImage(img, 0, 0);
      return [...canvas.getImageData(0, 0, img.width, img.height).data];
    }, 'data:image/png;base64,' + (await page.screenshot({ clip })).toString('base64'));
    const plain = await pixels(areas.plain);
    for (const [area, clip] of Object.entries(areas)) {
      if (area === 'plain') continue;
      const data = await pixels(clip);
      let off = 0;
      for (let i = 0; i < data.length; i++) off = Math.max(off, Math.abs(data[i] - plain[i % 4]));
      console.log(`${name} ${area} fade: ${off} levels off the background`);
      if (off > 3) bands.push(`${name} ${area}: ${off}`);
    }
    await page.close();
  }
  assert.deepEqual(bands, []);
});
