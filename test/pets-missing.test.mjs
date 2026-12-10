// An agent's chosen pet whose folder is gone (deleted, or an agent's pet removed under an older release): the Settings picker
// and the chat must show the same thing. The picker cannot list a pet that is not there, so it shows "Same as System", and the
// chat shows the System pet too, not the spinner.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { _electron } from '@playwright/test';
import { daemon, http, authenticated, root, versionSeen } from './helpers.mjs';

const fake = path.join(root, 'test/fake-acp-agent.mjs');
const call = (instance, route, method = 'GET', body) => http({ socketPath: path.join(instance.state, 'daemon.sock'), route, method,
  headers: { ...authenticated(instance.credentials), ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
  body: body === undefined ? undefined : JSON.stringify(body) }).then((result) => JSON.parse(result.text));

test('Pets: a pick naming a missing pet folder shows the same in the picker and the chat', { timeout: 120000 }, async (t) => {
  const instance = await daemon(t, undefined, false, async () => ({ args: ['--acp-override', fake] }));
  const profile = path.join(await mkdtemp(path.join(os.tmpdir(), 'p9-pet-gone-')), 'profile');
  await mkdir(profile); await versionSeen(profile);
  const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE;
  const app = await _electron.launch({ args: [path.join(root, 'apps/desktop/start.cjs'), '--state', instance.state, '--user-data-dir=' + profile], env, chromiumSandbox: true, timeout: 20000 });
  const proc = app.process();
  t.after(async () => { await Promise.race([app.close(), new Promise((resolve) => setTimeout(resolve, 15000))]); proc.kill(); });
  const page = await app.firstWindow();
  await page.locator('#rChat').waitFor();
  // The bundled System pet stays; Claude's own pick names a folder that is not there.
  const system = await page.evaluate(async () => {
    const s = await window.p9.getSettings();
    await window.p9.setSettings({ ...s, pet: { ...s.pet, chat: { ...s.pet.chat, on: true, claude: 'gone-pet' } } });
    return s.pet.chat.system;
  });
  await page.reload(); await page.locator('#rChat').waitFor(); // the window reads its settings as it loads
  assert.ok(system, 'a System pet is set by default');
  const id = (await call(instance, '/chat', 'POST', { provider: 'claude' })).conversation;
  await page.locator(`#nav .row[data-chat="${id}"]`).click();
  const pane = `#chats .pane[data-id="${id}"]`;
  await page.locator(pane).waitFor();
  await page.click('#setBtn');
  await page.locator('#setPet-claude').waitFor({ state: 'attached' });
  const picker = await page.evaluate(() => { const sel = document.querySelector('#setPet-claude'); return sel.selectedOptions[0]?.textContent; });
  assert.equal(picker, 'Same as System', 'the picker cannot list a missing pet');
  // Pets load in the background; the chat's pet settles within a few ticks.
  const inChat = await page.waitForFunction((sel) => document.querySelector(sel + ' > canvas.pet')?.dataset.petName, pane, { timeout: 10000 })
    .then((h) => h.jsonValue(), () => 'the spinner');
  assert.equal(inChat, system, 'the chat follows the picker: the System pet');
});
