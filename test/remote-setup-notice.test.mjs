// O301: an update on connect with a missing setup item. The update's toast says only the update; the item is its own short
// notice, told once per remote, whose dialog holds the name, the why and the command in a copy box.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron } from '@playwright/test';
import { shellReady } from './helpers.mjs';
import { sandboxDependency } from '../apps/server/deps.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));

test('remote update: the toast has no command and is under 120 characters; the setup item is its own notice until opened', { timeout: 60000 }, async (t) => {
  // The real sandbox item, as a restricted Ubuntu remote reports it (deps.mjs), so its real command is what must stay out.
  const item = await sandboxDependency({ electron: '/srv/p9/node_modules/electron/dist/electron', read: async (f) => f.endsWith('userns') ? '1' : '', loaded: async () => [] });
  assert.ok(item.command?.includes('sudo'), 'the item carries its command');
  const profile = await mkdtemp(path.join(os.tmpdir(), 'p9-setup-notice-'));
  const env = { ...process.env, P9_SAMPLE_DATA: '1' }; delete env.ELECTRON_RUN_AS_NODE;
  const app = await _electron.launch({ args: [path.join(root, 'apps/desktop/start.cjs'), '--user-data-dir=' + profile], env, timeout: 15000 });
  t.after(() => app.close());
  const page = await app.firstWindow({ timeout: 15000 });
  await shellReady(page, { timeout: 15000 });
  const toasts = () => page.$$eval('#toasts .toast .truncate', els => els.map(e => e.textContent));
  // Every toast ever shown, so a count does not depend on toasts fading.
  const watch = () => page.evaluate(() => { window.__told = []; new MutationObserver(ms => ms.forEach(m => m.addedNodes.forEach(n => n.classList?.contains('toast') && window.__told.push(n.querySelector('.truncate').textContent)))).observe(document.querySelector('#toasts'), { childList: true }); });
  const told = () => page.evaluate(() => window.__told.filter(s => s.startsWith('Optional setup')).length);
  const send = (u) => page.evaluate(u => window.__serverUpdate(u), u);
  const open = async () => { await page.locator('#toasts .toast', { hasText: 'Optional setup' }).last().click(); await page.locator('#mdlBody h4').first().waitFor({ timeout: 5000 }); await page.keyboard.press('Escape'); };
  await watch();
  const update = { phase: 'done', host: 'buildbox', version: '0.1.9-beta.19', missing: [{ id: item.id, why: item.why, command: item.command }] };
  await page.evaluate(u => window.__serverUpdate(u), update);
  await page.waitForFunction(() => document.querySelectorAll('#toasts .toast').length >= 2, null, { timeout: 5000 });
  const said = await toasts();
  assert.ok(said.includes('P9 on buildbox is now 0.1.9-beta.19.'), JSON.stringify(said));
  assert.ok(said.includes('Optional setup on the remote: 1 item'), JSON.stringify(said));
  for (const s of said) assert.ok(s.length < 120 && !s.includes('sudo') && !s.includes('apparmor'), 'short and no command: ' + s);
  // Its dialog: the name, the why, that nothing is broken on this connection, and the command in a copy box.
  await page.locator('#toasts .toast', { hasText: 'Optional setup on the remote' }).click();
  const dlg = page.locator('#mdlBody');
  await dlg.locator('h4', { hasText: 'Window sandbox rule' }).waitFor({ timeout: 5000 });
  const text = await dlg.innerText();
  assert.ok(text.includes(item.why) && text.includes('Nothing is broken on this connection without it.'), text);
  assert.equal(await dlg.locator('pre code').innerText(), item.command);
  assert.equal(await dlg.locator('pre [data-copycode]').count(), 1, 'one Copy button');
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT o301-setup-dialog ' + (await page.screenshot()).toString('base64'));
  await dlg.evaluate(el => { el.scrollTop = el.scrollHeight; });
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT o301-setup-command ' + (await page.screenshot()).toString('base64'));
  await page.keyboard.press('Escape');
  const after = async (n, u, why) => { await send(u); await page.waitForTimeout(300); assert.equal(await told(), n, why); };
  // Opened, so the next update on the same remote with the same item tells the update only.
  await after(1, { ...update, version: '0.1.9-beta.20' }, 'an opened item with the same command is not told again');
  // Before the dependency check the list is empty: that is not "fixed". Then the item fixed (left out), then lost again.
  await after(1, { phase: 'building', host: 'buildbox', version: 'b', missing: [] }, 'an early empty list changes nothing');
  await after(1, { phase: 'done', host: 'buildbox', version: 'b', missing: [] }, 'fixed: nothing to tell');
  await after(2, update, 'fixed and missing again is told again');
  await open();
  // Command A, then B, then A again: each change is told.
  const b = { ...update, missing: [{ ...update.missing[0], command: 'sudo true' }] };
  await after(3, b, 'a changed command is told'); await open();
  await after(4, update, 'back to the first command is told too'); await open();
  // One update reports the list up to three times: told once. Not opened, it survives a reload, once.
  const other = { ...update, host: 'otherbox' };
  for (const phase of ['waiting-turns', 'restarting', 'done']) await after(5, { ...other, phase }, 'one notice for one update: ' + phase);
  await page.reload(); await shellReady(page, { timeout: 15000 }); await watch();
  const center = async () => { await page.keyboard.press('Control+Shift+N'); await page.locator('#mdlT', { hasText: 'Notification Center' }).waitFor({ timeout: 5000 });
    const n = await page.locator('#mdlBody .mlist li', { hasText: 'remote setup' }).count(); await page.keyboard.press('Escape'); return n; };
  assert.equal(await center(), 1, 'the unopened notice is back after a reload, the opened ones are not');
  await after(0, other, 'the restored notice is not told again by the same list');
  assert.equal(await center(), 1, 'still one');
  console.log('PASS O301 toasts', JSON.stringify(said));
});
