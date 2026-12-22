// Phone /next performance benchmark under simulated LTE (390x844, 350 ms RTT, 2 Mbps down, 1 Mbps up).
// Usage:
//   node scripts/with-tmp.mjs node --test scripts/bench/phone-lte.mjs                  (runs on a synthetic ledger)
//   P9_BENCH_DB=/path/to/copy.db node scripts/with-tmp.mjs node --test scripts/bench/phone-lte.mjs
//   P9_BENCH_OUT=/path/to/metrics.json ...
import test from 'node:test';
import path from 'node:path';
import { mkdir, writeFile, copyFile, chmod } from 'node:fs/promises';
import { writeFileSync } from 'node:fs';
import { chromium } from '@playwright/test';
import { remoteDaemon, passkeyDevice, enrollDevice, ledgerPath, root } from '../../test/helpers.mjs';
import { seedLedger } from './seed.mjs';

const log = (...a) => console.log('PERF_PHONE', ...a);

test('phone /next benchmark under simulated LTE', { timeout: 1_800_000 }, async (t) => {
  const src = process.env.P9_BENCH_DB || null;
  const metrics = { source: src ? 'custom' : 'synthetic', timestamp: new Date().toISOString() };

  const setup = async (paths) => {
    const dbFile = ledgerPath(paths);
    const dir = path.dirname(dbFile);
    await mkdir(dir, { recursive: true, mode: 0o700 }); await chmod(dir, 0o700);
    if (src) await copyFile(src, dbFile);
    else seedLedger(dbFile);
    await mkdir(path.join(paths.workspace, 'hub'), { recursive: true });
    await writeFile(path.join(paths.workspace, 'hub', 'registry.json'), JSON.stringify({ scripts: [], apps: [], pages: [] }));
    await writeFile(path.join(paths.directory, 'settings.json'), JSON.stringify({ registry: 'hub/registry.json', hub: 'hub', server_host: 'bench-server', deleteArchivedDays: 0 }));
    return { args: ['--settings', path.join(paths.directory, 'settings.json'), '--acp-override', path.join(root, 'test/fake-acp-agent.mjs')] };
  };

  const server = await remoteDaemon(t, { setup });
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const device = await passkeyDevice(browser, server, 'phone-' + Math.random().toString(36).slice(2, 7));
  const session = await enrollDevice(server, device);
  await device.context.addCookies([{ name: 'p9s', value: session.token, url: server.origin, httpOnly: true, secure: true, sameSite: 'Strict' }]);
  await device.context.addInitScript(() => { Object.defineProperty(navigator, 'onLine', { get: () => true, configurable: true }); });
  const { page } = device, errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.setViewportSize({ width: 390, height: 844 });

  const cdp = await device.context.newCDPSession(page);
  await cdp.send('Network.enable');
  let wireBytes = 0;
  cdp.on('Network.loadingFinished', (e) => { wireBytes += e.encodedDataLength || 0; });

  await page.goto(server.origin + '/login');
  await page.evaluate((csrf) => { sessionStorage.setItem('p9-csrf', csrf); localStorage.setItem('p9-csrf', csrf); }, session.csrf);
  await cdp.send('Network.clearBrowserCache');
  await cdp.send('Network.emulateNetworkConditions', {
    offline: false,
    latency: 350,
    downloadThroughput: (2 * 1024 * 1024) / 8,
    uploadThroughput: (1 * 1024 * 1024) / 8,
  });

  const view = '[data-slot="thread-scroll"]';
  wireBytes = 0;
  let a = performance.now();
  await page.goto(server.origin + '/next/');
  await page.waitForFunction(([v]) => { const el = document.querySelector(v); return el?.dataset.threadChat && el.querySelector('[data-cur]'); }, [view], { timeout: 60000 });
  metrics.p1Cold = { ms: Math.round(performance.now() - a), wireKb: Math.round(wireBytes / 1024) };
  log(`P1 cold open /next on LTE (empty cache -> messages shown): ${metrics.p1Cold.ms} ms; wire=${metrics.p1Cold.wireKb} KB`);

  await page.waitForTimeout(2000);

  wireBytes = 0;
  a = performance.now();
  await page.reload();
  await page.waitForFunction(([v]) => { const el = document.querySelector(v); return el?.dataset.threadChat && el.querySelector('[data-cur]'); }, [view], { timeout: 60000 });
  metrics.p2Reopen = { ms: Math.round(performance.now() - a), wireKb: Math.round(wireBytes / 1024) };
  log(`P2 reopen /next on LTE (reload -> messages shown): ${metrics.p2Reopen.ms} ms; wire=${metrics.p2Reopen.wireKb} KB`);

  await page.waitForTimeout(1500);

  const openDrawer = async () => {
    await page.getByRole('button', { name: 'Open threads sidebar' }).click();
    const drawer = page.getByRole('dialog', { name: 'Chats' });
    await drawer.locator('[data-slot="sidebar-thread-card"]').first().waitFor({ timeout: 15000 });
    return drawer;
  };

  let drawer = await openDrawer();
  let cards = drawer.locator('[data-slot="sidebar-thread-card"]');
  const cardCount = await cards.count();
  const firstId = await page.locator(view).getAttribute('data-thread-chat');

  if (cardCount >= 2) {
    wireBytes = 0;
    a = performance.now();
    await cards.nth(1).click();
    await page.waitForFunction(([v, prev]) => { const el = document.querySelector(v); return el?.dataset.threadChat && el.dataset.threadChat !== prev && el.querySelector('[data-cur]'); }, [view, firstId], { timeout: 60000 });
    metrics.p3SecondChat = { ms: Math.round(performance.now() - a), wireKb: Math.round(wireBytes / 1024) };
    log(`P3 open 2nd chat on LTE: ${metrics.p3SecondChat.ms} ms; wire=${metrics.p3SecondChat.wireKb} KB`);
  }

  const box = page.locator('textarea[data-slot="composer-input"], textarea').first();
  await box.waitFor({ timeout: 15000 });
  const marker = 'lte-ping-' + Date.now();
  await box.fill(marker);
  a = performance.now();
  await box.press('Enter');
  await page.waitForFunction(([v, txt]) => (document.querySelector(v)?.textContent ?? '').includes(txt), [view, marker], { timeout: 30000 });
  metrics.p4Send = { ms: Math.round(performance.now() - a) };
  log(`P4 tap Send -> message visible in thread on LTE: ${metrics.p4Send.ms} ms`);

  const switchTimes = [];
  const limit = Math.min(3, cardCount);
  if (limit >= 2) for (let i = 0; i < limit; i += 1) {
    drawer = await openDrawer();
    cards = drawer.locator('[data-slot="sidebar-thread-card"]');
    const prev = await page.locator(view).getAttribute('data-thread-chat');
    const targetIdx = (await cards.nth(i).getAttribute('data-active')) === 'true' ? (i + 1) % limit : i;
    const t0 = performance.now();
    await cards.nth(targetIdx).click();
    await page.waitForFunction(([v, p]) => {
      const el = document.querySelector(v);
      return el?.dataset.threadChat && el.dataset.threadChat !== p && el.querySelector('[data-cur]');
    }, [view, prev], { timeout: 30000 });
    switchTimes.push(Math.round(performance.now() - t0));
    await page.waitForTimeout(300);
  }
  const sorted = [...switchTimes].sort((x, y) => x - y);
  metrics.p5Switch = { chats: limit, timesMs: switchTimes, medianMs: sorted[sorted.length >> 1], maxMs: sorted.at(-1) };
  metrics.errors = errors;
  log(`P5 switch top ${limit} chats on LTE: times=[${switchTimes.join(',')}] median=${metrics.p5Switch.medianMs} ms max=${metrics.p5Switch.maxMs} ms`);
  log(`errors: ${errors.length ? errors.slice(0, 3).join(' | ') : 'none'}`);
  if (process.env.P9_BENCH_OUT) writeFileSync(process.env.P9_BENCH_OUT, JSON.stringify(metrics, null, 2));
});
