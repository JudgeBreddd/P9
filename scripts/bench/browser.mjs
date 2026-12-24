// Desktop browser /next performance benchmark (Chromium via Playwright).
// Usage:
//   node scripts/with-tmp.mjs node --test scripts/bench/browser.mjs                  (runs on a synthetic ledger)
//   P9_BENCH_DB=/path/to/copy.db node scripts/with-tmp.mjs node --test scripts/bench/browser.mjs
//   P9_BENCH_OUT=/path/to/metrics.json ...
import test from 'node:test';
import path from 'node:path';
import { mkdir, writeFile, copyFile, chmod } from 'node:fs/promises';
import { writeFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { chromium } from '@playwright/test';
import { remoteDaemon, passkeyDevice, enrollDevice, ledgerPath, root } from '../../test/helpers.mjs';
import { seedLedger } from './seed.mjs';

const log = (...a) => console.log('PERF', ...a);
const pct = (xs, p) => { const s = [...xs].sort((a, b) => a - b); return s.length ? Math.round(s[Math.min(s.length - 1, Math.floor(s.length * p))]) : 0; };
const frames = (d) => ({
  count: d.frames.length,
  p50Ms: pct(d.frames, 0.5),
  p95Ms: pct(d.frames, 0.95),
  maxMs: pct(d.frames, 1),
  over50: d.frames.filter((f) => f > 50).length,
  longTasks: d.long.length,
  longTotalMs: Math.round(d.long.reduce((a, b) => a + b, 0)),
  longestMs: Math.round(Math.max(0, ...d.long)),
});
const fmtFrames = (f) => `frames=${f.count} p50=${f.p50Ms}ms p95=${f.p95Ms}ms max=${f.maxMs}ms over50=${f.over50} longTasks=${f.longTasks} longTotal=${f.longTotalMs}ms longest=${f.longestMs}ms`;

test('browser /next benchmark', { timeout: 1_800_000 }, async (t) => {
  const src = process.env.P9_BENCH_DB || null;
  const metrics = { source: src ? 'custom' : 'synthetic', timestamp: new Date().toISOString() };
  let big = null;

  const setup = async (paths) => {
    const dbFile = ledgerPath(paths);
    const dir = path.dirname(dbFile);
    await mkdir(dir, { recursive: true, mode: 0o700 }); await chmod(dir, 0o700);
    if (src) await copyFile(src, dbFile);
    else seedLedger(dbFile);
    const ro = new DatabaseSync(dbFile, { readOnly: true });
    big = ro.prepare('SELECT c.id, c.title, (SELECT count(*) FROM events e WHERE e.conversation = c.id) n FROM conversations c WHERE c.archived = 0 AND c.parent IS NULL ORDER BY n DESC LIMIT 1').get();
    ro.close();
    await mkdir(path.join(paths.workspace, 'hub'), { recursive: true });
    await writeFile(path.join(paths.workspace, 'hub', 'registry.json'), JSON.stringify({ scripts: [], apps: [], pages: [] }));
    await writeFile(path.join(paths.directory, 'settings.json'), JSON.stringify({ registry: 'hub/registry.json', hub: 'hub', server_host: 'bench-server', deleteArchivedDays: 0 }));
    return { args: ['--settings', path.join(paths.directory, 'settings.json'), '--acp-override', path.join(root, 'test/fake-acp-agent.mjs')] };
  };

  let a = performance.now();
  const server = await remoteDaemon(t, { setup });
  metrics.daemonUpMs = Math.round(performance.now() - a);
  log(`B0 daemon up in ${metrics.daemonUpMs} ms; biggest live chat: ${big.id.slice(0, 8)} events=${big.n}`);

  const browser = await chromium.launch();
  t.after(() => browser.close());
  const device = await passkeyDevice(browser, server, 'bench-' + Math.random().toString(36).slice(2, 7));
  const session = await enrollDevice(server, device);
  await device.context.addCookies([{ name: 'p9s', value: session.token, url: server.origin, httpOnly: true, secure: true, sameSite: 'Strict' }]);
  await device.context.addInitScript(() => {
    Object.defineProperty(navigator, 'onLine', { get: () => true, configurable: true });
    window.__perf = { long: [], frames: [], on: false };
    new PerformanceObserver((l) => { if (window.__perf.on) for (const e of l.getEntries()) window.__perf.long.push(e.duration); }).observe({ type: 'longtask', buffered: false });
    let last = 0; const f = (ts) => { if (window.__perf.on && last) window.__perf.frames.push(ts - last); last = ts; requestAnimationFrame(f); }; requestAnimationFrame(f);
  });
  const { page } = device, errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const cdp = await device.context.newCDPSession(page);
  await cdp.send('Performance.enable');
  const heap = async () => {
    await cdp.send('HeapProfiler.collectGarbage');
    const m = (await cdp.send('Performance.getMetrics')).metrics;
    const g = (n) => m.find((x) => x.name === n)?.value ?? 0;
    return { heapMb: +(g('JSHeapUsedSize') / 1048576).toFixed(1), domNodes: g('Nodes') };
  };
  const record = async (f) => {
    await page.evaluate(() => { window.__perf.long = []; window.__perf.frames = []; window.__perf.on = true; });
    await f();
    return page.evaluate(() => { window.__perf.on = false; return window.__perf; });
  };

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(server.origin + '/next/');
  await page.evaluate((csrf) => sessionStorage.setItem('p9-csrf', csrf), session.csrf);

  const r1Times = [];
  for (let i = 0; i < 3; i += 1) {
    a = performance.now();
    await page.reload();
    await page.locator('[data-slot="sidebar-thread-card"]').first().waitFor({ timeout: 120000 });
    r1Times.push(Math.round(performance.now() - a));
  }
  const r1Sorted = [...r1Times].sort((x, y) => x - y);
  const h1 = await heap();
  metrics.r1Load = { timesMs: r1Times, medianMs: r1Sorted[1], cards: await page.locator('[data-slot="sidebar-thread-card"]').count(), ...h1 };
  log(`R1 load /next (3 runs): times=[${r1Times.join(',')}] median=${r1Sorted[1]}ms; cards=${metrics.r1Load.cards}; heap=${h1.heapMb}MB dom=${h1.domNodes}`);

  const view = '[data-slot="thread-scroll"]';
  const cards = page.locator('[data-slot="sidebar-thread-card"]');
  const matched = cards.filter({ hasText: big.title || big.id.slice(0, 8) });
  const targetCard = (await matched.count()) > 0 ? matched.first() : cards.first();
  let r2Cold = 0;
  let d = await record(async () => {
    a = performance.now();
    await targetCard.click();
    await page.waitForFunction(([v]) => { const el = document.querySelector(v); return el?.dataset.threadChat && el.querySelector('[data-cur]'); }, [view], { timeout: 30000 });
    r2Cold = Math.round(performance.now() - a);
  });
  const openedId = await page.locator(view).getAttribute('data-thread-chat');
  const f2 = frames(d);
  metrics.r2Cold = { ms: r2Cold, msgs: await page.locator(view + ' [data-cur]').count(), frames: f2, ...(await heap()) };
  log(`R2 open biggest chat (cold, ${big.n} events): ${r2Cold}ms; msgs=${metrics.r2Cold.msgs}; ${fmtFrames(f2)}`);

  const cardCount = await cards.count();
  if (cardCount > 1) {
    const otherIdx = (await targetCard.textContent()) === (await cards.nth(0).textContent()) ? 1 : 0;
    await cards.nth(otherIdx).click();
    await page.waitForTimeout(500);
    let r2Warm = 0;
    d = await record(async () => {
      a = performance.now();
      await targetCard.click();
      await page.waitForFunction(([v, id]) => { const el = document.querySelector(v); return el?.dataset.threadChat === id && el.querySelector('[data-cur]'); }, [view, openedId], { timeout: 30000 });
      r2Warm = Math.round(performance.now() - a);
    });
    const f2b = frames(d);
    metrics.r2Warm = { ms: r2Warm, frames: f2b };
    log(`R2b re-open biggest chat (warm): ${r2Warm}ms; ${fmtFrames(f2b)}`);
  }

  d = await record(async () => {
    await server.desk('/chat/' + openedId + '/prompt', 'POST', { text: 'stream 100' });
    for (let i = 0; i < 600 && (await server.desk('/chat')).body.conversations.find((c) => c.id === openedId)?.state === 'turn'; i += 1) await page.waitForTimeout(100);
    await page.waitForTimeout(1000);
  });
  const f3 = frames(d);
  metrics.r3Stream = { frames: f3 };
  log(`R3 stream 300 updates: ${fmtFrames(f3)}`);

  d = await record(async () => {
    for (let i = 0; i < 40; i += 1) { await page.locator(view).evaluate((el) => { el.scrollTop = Math.max(0, el.scrollTop - 600); }); await page.waitForTimeout(100); }
    for (let i = 0; i < 5; i += 1) { await page.locator(view).evaluate((el) => { el.scrollTop = 0; }); await page.waitForTimeout(1200); }
  });
  const f4 = frames(d);
  metrics.r4Scroll = { frames: f4, msgs: await page.locator(view + ' [data-cur]').count(), ...(await heap()) };
  log(`R4 scroll + 5 pulls: ${fmtFrames(f4)}; msgs=${metrics.r4Scroll.msgs}`);

  const n = Math.min(8, cardCount);
  const switchTimes = [];
  d = await record(async () => {
    for (let i = 0; i < n; i += 1) {
      const card = cards.nth(i);
      if ((await card.getAttribute('data-active')) === 'true') continue;
      const prev = await page.locator(view).getAttribute('data-thread-chat');
      const t0 = performance.now();
      await card.click();
      await page.waitForFunction(([v, p]) => {
        const el = document.querySelector(v);
        return el?.dataset.threadChat && el.dataset.threadChat !== p && el.querySelector('[data-cur]');
      }, [view, prev], { timeout: 30000 });
      switchTimes.push(Math.round(performance.now() - t0));
      await page.waitForTimeout(400);
    }
  });
  const swSorted = [...switchTimes].sort((x, y) => x - y);
  const f5 = frames(d);
  metrics.r5Switch = { chats: n, medianMs: swSorted[swSorted.length >> 1], maxMs: swSorted.at(-1), frames: f5, ...(await heap()) };

  // R6: the chat list itself, every chat shown, scrolled by wheel down and back up.
  const more = page.locator('[data-slot="sidebar-show-more"]');
  if (await more.count()) await more.click();
  await page.locator('[data-slot="sidebar-nav"]').hover();
  d = await record(async () => {
    for (let i = 0; i < 80; i += 1) { await page.mouse.wheel(0, i < 40 ? 200 : -200); await page.waitForTimeout(50); }
  });
  metrics.r6List = { rows: await cards.count(), frames: frames(d) };
  log(`R6 scroll the chat list (${metrics.r6List.rows} rows): ${fmtFrames(metrics.r6List.frames)}`);

  // R7: an idle window's CPU, every browser process, as a share of one core, with the space art's glow, the still picture and
  // no picture, in turns so the machine's own load falls on all three alike. Headless Chromium draws on the CPU, so this is
  // the worst case; a window with a GPU spends less.
  const root7 = await browser.newBrowserCDPSession();
  const cpu = async () => (await root7.send('SystemInfo.getProcessInfo')).processInfo.reduce((s, p) => s + p.cpuTime, 0);
  const idle = await device.context.newPage();
  await page.goto('about:blank');
  await idle.setViewportSize({ width: 1440, height: 900 });
  const share = { glow: [], still: [], off: [] };
  for (let i = 0; i < 9; i += 1) {
    const look = ['glow', 'still', 'off'][i % 3];
    await idle.emulateMedia({ reducedMotion: look === 'still' ? 'reduce' : 'no-preference' });
    await idle.goto(server.origin + '/next/');
    await idle.evaluate((v) => { localStorage.setItem('p9-next-space-art', v); }, look === 'off' ? 'off' : 'on');
    await idle.reload();
    await idle.locator('[data-slot="sidebar-thread-card"]').first().waitFor({ timeout: 120000 });
    await idle.evaluate(() => { window.__perf = null; }); // ends this bench's own frame counter, which draws every frame
    await idle.waitForTimeout(5000);
    const c0 = await cpu(), t0 = performance.now();
    await idle.waitForTimeout(18000);
    share[look].push(+((await cpu() - c0) / (performance.now() - t0) * 1e5).toFixed(2));
  }
  metrics.r7Idle = share;
  log(`R7 idle window, % of a core: glow=[${share.glow}] still=[${share.still}] off=[${share.off}]`);
  metrics.errors = errors;
  log(`R5 switch ${n} chats: median=${metrics.r5Switch.medianMs}ms max=${metrics.r5Switch.maxMs}ms; ${fmtFrames(f5)}`);
  log(`errors: ${errors.length ? errors.slice(0, 3).join(' | ') : 'none'}`);
  if (process.env.P9_BENCH_OUT) writeFileSync(process.env.P9_BENCH_OUT, JSON.stringify(metrics, null, 2));
});
