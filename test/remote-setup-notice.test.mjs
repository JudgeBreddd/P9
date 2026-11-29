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

test('remote update: the toast has no command and is under 120 characters; the setup item is its own notice, once', { timeout: 60000 }, async (t) => {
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
  // The next update on the same remote, same item: the update is told, the item is not told again.
  const before = (await toasts()).filter(s => s.startsWith('Optional setup')).length;
  await page.evaluate(u => window.__serverUpdate({ ...u, version: '0.1.9-beta.20' }), update);
  await page.waitForFunction(() => [...document.querySelectorAll('#toasts .toast .truncate')].some(e => e.textContent.includes('beta.20')), null, { timeout: 5000 });
  assert.equal((await toasts()).filter(s => s.startsWith('Optional setup')).length, before, 'the same item on the same remote is told once');
  console.log('PASS O301 toasts', JSON.stringify(said));
});
