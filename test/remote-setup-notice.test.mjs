// O301: an update on connect with a missing setup item. The update's toast says only the update; the item is its own short
// notice, told once per item per remote until its command changes (part 4), whose dialog holds the name, the why and the
// command in a copy box. setup-step.test.mjs walks the rules; this checks the page keeps them across a reload.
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

test('remote update: the toast has no command and is under 120 characters; the setup item is its own notice, once until its command changes', { timeout: 60000 }, async (t) => {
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
  assert.equal(await dlg.locator('[data-codewrap] > [data-copycode]').count(), 1, 'one Copy button');
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT o301-setup-dialog ' + (await page.screenshot()).toString('base64'));
  await dlg.evaluate(el => { el.scrollTop = el.scrollHeight; });
  // The code block sits behind no other layer: Copy takes the click (a positioned pre once drew over it).
  await dlg.locator('[data-copycode]').click({ trial: true, timeout: 3000 });
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT o301-setup-command ' + (await page.screenshot()).toString('base64'));
  await page.keyboard.press('Escape');
  const after = async (n, u, why) => { await send(u); await page.waitForTimeout(300); assert.equal(await told(), n, why); };
  const center = async () => { await page.keyboard.press('Control+Shift+N'); await page.locator('#mdlT', { hasText: 'Notification Center' }).waitFor({ timeout: 5000 }); };
  const alerts = async () => { await center(); const n = await page.locator('#mdlBody .mlist li', { hasText: 'remote setup' }).count(); await page.keyboard.press('Escape'); return n; };
  // One update reports the list up to three times (waiting, restarting, done), and the next update the same item with the
  // same command: told once. Before the dependency check the list is empty, and an older daemon's done has none: nothing.
  const next = { ...update, version: '0.1.9-beta.20' };
  await after(1, { ...next, phase: 'building', missing: [] }, 'an early empty list tells nothing');
  for (const phase of ['waiting-turns', 'restarting', 'done']) await after(1, { ...next, phase }, 'same item, same command: ' + phase);
  await after(1, { phase: 'done', host: 'buildbox', version: '0.1.9-beta.20' }, 'no list (an older daemon) tells nothing');
  assert.equal(await alerts(), 1, 'its alert stays in the Notification Center');
  // A reload: the alert is drawn from the stored record, with no toast.
  await page.reload(); await shellReady(page, { timeout: 15000 }); await watch();
  await page.waitForTimeout(500);
  assert.equal(await told(), 0, 'no toast on reload'); assert.equal(await alerts(), 1, 'the alert is back after a reload');
  // Dismissed in the Notification Center: quiet for that command, also after a reload; a new command is told again.
  await center(); await page.locator('#mdlBody .mlist [data-i]', { hasText: 'Optional setup' }).click();
  await page.locator('#mdlFoot [data-dismiss]').click(); await page.keyboard.press('Escape');
  await after(0, { ...next, version: '0.1.9-beta.21' }, 'dismissed: the next update with the same command is quiet');
  await page.reload(); await shellReady(page, { timeout: 15000 }); await watch();
  assert.equal(await alerts(), 0, 'dismissed stays dismissed after a reload');
  const moved = { ...next, version: '0.1.9-beta.22', missing: [{ ...update.missing[0], command: item.command + ' # new' }] };
  await after(1, moved, 'a new command is told again');
  // Fixed (listed no more): its alert goes; if it comes back, it is told.
  await after(1, { ...moved, missing: [] }, 'fixed tells nothing');
  assert.equal(await alerts(), 0, 'a fixed item has no alert');
  await after(2, moved, 'back again: told');
  // A full localStorage: the record is not kept, but the alert shown stays until an event with a list says otherwise; a
  // dropped connection or a failed update carries none.
  await page.evaluate(() => { const set = Storage.prototype.setItem; Storage.prototype.setItem = function (k, v) { if (k.startsWith('eh-setup:')) throw new DOMException('full', 'QuotaExceededError'); return set.call(this, k, v); }; });
  await after(3, { ...update, host: 'otherbox' }, 'a write that fails still tells');
  assert.equal(await alerts(), 2, 'both remotes have an alert');
  for (const phase of ['dropped', 'failed', 'rolled-back']) await send({ phase, host: 'otherbox', version: '0.1.9-beta.19', error: 'x' });
  await page.waitForTimeout(300);
  assert.equal(await alerts(), 2, 'events with no list keep the alert a failed write could not store');
  // A remote that did not start on the new version: went back, or could not, with both journal commands (the same hint
  // install.sh prints, release-install.test.mjs).
  const rolled = async (host, rolledBack) => {
    await send({ phase: 'rolled-back', host, version: '0.1.9-beta.23', reason: 'start-failed', rolledBack });
    await page.waitForFunction(h => window.__told.some(s => s.startsWith('P9 on ' + h + ' ')), host, { timeout: 5000 });
    return page.evaluate(h => window.__told.find(s => s.startsWith('P9 on ' + h + ' ')), host);
  };
  assert.equal(await rolled('backbox', true), 'P9 on backbox did not start on 0.1.9-beta.23 and went back to its old copy (start-failed).');
  assert.match(await rolled('stuckbox', false), /^P9 on stuckbox did not start on 0\.1\.9-beta\.23 and could not go back by itself \(start-failed\): see journalctl --user -u p9-foundation on the remote \(or journalctl _SYSTEMD_USER_UNIT=p9-foundation\.service /);
  console.log('PASS O301 toasts', JSON.stringify(said));
});
