// O600 step 1: a Mac's window (P9_MAC=1 stands in for one) with no P9 of its own: it asks which machine to work on, connects
// over ssh (fake-ssh.mjs), never offers this computer, and answers Cmd where the others answer Ctrl.
import test from 'node:test';
import assert from 'node:assert/strict';
import { chmod, mkdir, mkdtemp, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { _electron } from '@playwright/test';
import { daemon, root } from './helpers.mjs';

const skip = process.platform === 'win32' ? 'Unix sockets and sh' : false;
const q = (s) => "'" + s + "'";
// Both themes: name (dark) and name-light.
const shot = async (page, name) => {
  for (const dark of [false, true]) {
    await page.evaluate((d) => document.documentElement.classList.toggle('dark', d), dark);
    await page.waitForTimeout(400);
    console.log('P9_SHOT ' + name + (dark ? '' : '-light') + ' ' + (await page.screenshot({ type: 'png' })).toString('base64'));
  }
};
// Polled by hand: the window reloads on Connect and Disconnect, which ends any wait running in the page.
const until = async (page, what, ok) => {
  for (const end = Date.now() + 30000; Date.now() < end; await new Promise((resolve) => setTimeout(resolve, 250))) if (await ok().catch(() => false)) return;
  await shot(page, 'mac-stuck');
  assert.fail(what + ' did not happen in 30 s');
};

test('a Mac with no P9 of its own: pick a machine, work on it with Cmd keys, disconnect', { skip, timeout: 150000 }, async (t) => {
  const remote = await daemon(t), directory = await mkdtemp(path.join(os.tmpdir(), 'p9-macwin-')), at = (name) => path.join(directory, name);
  for (const name of ['server', 'profile', 'home']) await mkdir(at(name));
  await mkdir(at('local'), { mode: 0o700 });
  await symlink(remote.state, path.join(at('server'), 'p9-foundation'));
  await writeFile(at('ssh'), '#!/bin/sh\nFAKE_HOME=' + q(at('home')) + ' FAKE_RUNTIME=' + q(at('server')) + ' FAKE_SSH_LOG=' + q(at('ssh.log')) + ' exec ' + q(process.execPath) + ' ' + q(path.join(root, 'test/fake-ssh.mjs')) + ' "$@"\n');
  await chmod(at('ssh'), 0o755);
  const env = { ...process.env, P9_NEXT: '1', P9_MAC: '1', P9_SSH: at('ssh'), XDG_RUNTIME_DIR: at('local') }; delete env.ELECTRON_RUN_AS_NODE;
  const app = await _electron.launch({ args: [path.join(root, 'apps/desktop/start.cjs'), '--user-data-dir=' + at('profile')], env, chromiumSandbox: true, timeout: 20000 });
  const proc = app.process();
  t.after(async () => { await Promise.race([app.close(), new Promise((resolve) => setTimeout(resolve, 15000))]); proc.kill(); });
  const page = await app.firstWindow(), welcome = page.locator('[data-slot="mac-welcome"]');

  await welcome.waitFor({ timeout: 30000 });
  assert.equal(await welcome.locator('[data-slot="dialog-title"]').textContent(), 'Which machine should P9 work on?');
  assert.doesNotMatch(await welcome.innerText(), /this computer/i);
  await page.keyboard.press('Escape');
  await page.keyboard.press('Meta+k');
  assert.equal(await page.getByRole('dialog').count(), 1, 'nothing closes the welcome or opens over it');
  await welcome.getByLabel('Remote to add').fill('studio');
  await welcome.getByRole('button', { name: 'Add remote' }).click();
  await welcome.getByRole('button', { name: 'Connect to studio' }).waitFor();
  await shot(page, 'mac-welcome');
  await welcome.getByRole('button', { name: 'Connect to studio' }).click();
  await until(page, 'connecting', async () => { const r = await page.evaluate(() => window.p9.getStatus()); return r.status === 'ok' && r.mode === 'server'; });
  assert.equal(await welcome.count(), 0);
  // The question after connecting, and the setup a new P9 there may open, are the same as on any computer.
  const line = page.locator('[data-slot="workspace-server"]');
  await until(page, 'the window being free', async () => {
    for (const name of ['Done', 'Temporary', 'Skip']) { const b = page.getByRole('dialog').getByRole('button', { name, exact: true }); if (await b.count()) await b.first().click({ timeout: 1000 }); }
    return await page.getByText('Connected to studio').count() > 0 && await page.getByRole('dialog').count() === 0;
  });
  if (!await line.count()) await page.getByRole('button', { name: 'Toggle side cards' }).click();
  await line.waitFor();

  await page.getByRole('button', { name: 'Chats sidebar' }).and(page.locator('[title="Chats sidebar (⌘B)"]')).waitFor();
  await page.keyboard.press('Control+k');
  await page.waitForTimeout(300);
  assert.equal(await page.getByRole('dialog').count(), 0, 'Ctrl K is not the shortcut on a Mac');
  await page.keyboard.press('Meta+k');
  const list = page.getByRole('dialog');
  await list.getByText('⌘B', { exact: true }).waitFor();
  assert.doesNotMatch(await list.innerText(), /Ctrl|Repair daemon service/);
  await shot(page, 'mac-commands');
  await page.keyboard.press('Escape');
  await list.waitFor({ state: 'detached' });

  await line.click();
  const menu = page.getByRole('menu');
  await menu.getByText('Connected').waitFor();
  assert.doesNotMatch(await menu.innerText(), /This computer/);
  await shot(page, 'mac-server-menu');
  await menu.getByRole('menuitem', { name: 'Add a machine…' }).click();
  const settings = page.locator('[data-slot="settings-remote"]');
  await settings.getByText('studio', { exact: true }).waitFor();
  assert.doesNotMatch(await settings.innerText(), /this computer/i);
  await shot(page, 'mac-settings');
  await page.keyboard.press('Escape');
  await settings.waitFor({ state: 'detached' });
  await line.click();
  await menu.getByRole('menuitem', { name: 'Disconnect and turn off P9 on studio' }).click();
  await until(page, 'the welcome coming back', async () => await welcome.count() === 1);
  await welcome.getByRole('button', { name: 'Connect to studio' }).waitFor();
});
