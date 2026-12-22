// v0.1.6 c23's desktop polish, in the real Electron shell on /next. What moved elsewhere: D2's dragged pet, next-live-2's
// pets test; D14's docked terminal and Dev Focus opening with no chat, next-live-2's Dev Focus test; Settings' pages,
// next-live-2's Settings pages test; the machine menu, next-live-2's server menu test.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { _electron } from '@playwright/test';
import { daemon, root } from './helpers.mjs';

async function launch(t) {
  const instance = await daemon(t);
  const profile = await mkdtemp(path.join(os.tmpdir(), 'p9-c23-'));
  const env = { ...process.env, P9_NEXT: '1' }; delete env.ELECTRON_RUN_AS_NODE;
  const app = await _electron.launch({ args: [path.join(root, 'apps/desktop/start.cjs'), '--state', instance.state, '--user-data-dir=' + profile], env, timeout: 15000 });
  const proc = app.process();
  t.after(async () => { await Promise.race([app.close(), new Promise((resolve) => setTimeout(resolve, 15000))]); proc.kill(); });
  const page = await app.firstWindow({ timeout: 15000 });
  await page.locator('[data-slot="focus-switcher"]').waitFor({ timeout: 30000 });
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1400, 900));
  return { app, page };
}
const focus = (page, name) => page.locator('[data-slot="focus-switcher"] button', { hasText: new RegExp('^' + name + '$') }).click();

test('D11: a Dev Focus that could not start keeps one editor view while the layout moves (no new view to flash)', { timeout: 90000 }, async (t) => {
  const { app, page } = await launch(t);
  await focus(page, 'Dev');
  const view = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].contentView.children
    .filter((c) => c.webContents?.getURL().startsWith('p9://dev')).map((c) => ({ id: c.webContents.id, visible: c.getVisible() }))[0]);
  let first; const deadline = Date.now() + 10000;
  while (!(first = await view())?.visible && Date.now() < deadline) await page.waitForTimeout(150);
  assert.ok(first?.visible, 'the editor view shows');
  await page.waitForTimeout(800); // the failed start has finished
  first = await view();
  for (const width of [1300, 1200, 1350, 1400]) {
    await app.evaluate(({ BrowserWindow }, w) => BrowserWindow.getAllWindows()[0].setContentSize(w, 900), width);
    await page.waitForTimeout(250);
  }
  const last = await view();
  assert.deepEqual([last.id, last.visible], [first.id, true], 'the same view, moved');
  console.log('PASS D11');
});

test('D12: the brand mark is the P9 square in the theme\'s colours', { timeout: 90000 }, async (t) => {
  const { page } = await launch(t);
  const mark = page.locator('header [data-slot="brand-mark"]');
  const read = () => mark.evaluate((el) => { const r = el.getBoundingClientRect(), cs = getComputedStyle(el);
    return { size: [Math.round(r.width), Math.round(r.height)], text: el.textContent.trim(), bg: cs.backgroundImage, fg: cs.color }; });
  const own = await read();
  assert.deepEqual([own.size, own.text], [[24, 24], 'P9']);
  // P9's own colours: one tone, both stops the light ink.
  const stops = (bg) => bg.match(/(?:rgb|oklch|color)\([^)]*\)/g) ?? [];
  assert.equal(new Set(stops(own.bg)).size, 1, own.bg);
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT c23-d12-own ' + (await page.screenshot({ clip: { x: 0, y: 0, width: 400, height: 60 } })).toString('base64'));
  // A theme with a second tone makes the square two-toned.
  await page.evaluate(() => { document.documentElement.classList.add('dark'); document.documentElement.dataset.theme = 'midnight'; });
  const two = await read();
  assert.equal(new Set(stops(two.bg)).size, 2, two.bg);
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT c23-d12-midnight ' + (await page.screenshot({ clip: { x: 0, y: 0, width: 400, height: 60 } })).toString('base64'));
  console.log('PASS D12');
});
