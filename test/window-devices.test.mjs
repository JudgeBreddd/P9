// O205 Settings > Remote Connect > Devices: real Electron, the real daemon with phone access on, one phone enrolled with a
// virtual passkey and one still asking. The list, Approve, Refuse and Remove go through main's IPC over the Unix socket;
// the TCP port has no /devices route, signed in or not. The window is /next (P9_NEXT=1).
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { _electron, chromium } from '@playwright/test';
import { remoteDaemon, root, passkeyDevice, enrollDevice, askEnrollment } from './helpers.mjs';

// The dev space keeps no files: the picture goes out in the log as "P9_SHOT <name> <base64>" (not on GitHub).
const shot = async (target, name) => { const png = await target.screenshot(); if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT ' + name + ' ' + png.toString('base64')); };

test('O205: /next Settings lists a waiting phone (code, lapse time) and a signed-in one; Approve, Refuse and Remove work there, and the network cannot reach /devices', { timeout: 120000 }, async (t) => {
  const server = await remoteDaemon(t, { setup: async ({ directory, workspace }) => {
    const file = path.join(directory, '.config', 'p9', 'settings.json');
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, JSON.stringify({ primary: 'AGENTS.md', registry: 'mission/registry.json', waiting: 'needs-you' }));
    await writeFile(path.join(workspace, 'AGENTS.md'), '# Top\n');
    await mkdir(path.join(workspace, 'mission')); await mkdir(path.join(workspace, 'needs-you'));
    await writeFile(path.join(workspace, 'mission/registry.json'), '{"scripts":[],"apps":[],"pages":[]}');
    return {};
  } });
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const phone = await enrollDevice(server, await passkeyDevice(browser, server, 'Pixel'));
  const asking = await askEnrollment(server, 'Kitchen tablet');
  const { code } = (await server.desk('/devices')).body.enrollments.find((e) => e.id === asking);

  // The network side: no /devices route on the TCP port for a signed-in phone (404), and login first for anyone else (401).
  for (const [session, status] of [[phone, 404], [undefined, 401]]) {
    assert.equal((await server.remote('/devices', { session })).status, status);
    for (const route of ['/devices/enrollments/' + asking + '/approve', '/devices/enrollments/' + asking + '/refuse', '/devices/' + phone.device + '/revoke', '/devices/reset'])
      assert.equal((await server.remote(route, { method: 'POST', session, body: {} })).status, status, route);
  }
  assert.equal((await server.desk('/devices')).body.enrollments.find((e) => e.id === asking).state, 'pending', 'nothing from the network changed it');

  const env = { ...process.env, P9_NEXT: '1' }; delete env.ELECTRON_RUN_AS_NODE;
  const profile = path.join(await mkdtemp(path.join(os.tmpdir(), 'p9-devices-')), 'profile');
  const app = await _electron.launch({ args: [path.join(root, 'apps/desktop/start.cjs'), '--state', server.state, '--user-data-dir=' + profile], env, chromiumSandbox: true, timeout: 20000 });
  const proc = app.process();
  t.after(async () => { await Promise.race([app.close(), new Promise((resolve) => setTimeout(resolve, 15000))]); proc.kill(); });
  const page = await app.firstWindow();
  // main checks what the page names: an id that is not a uuid, or anything beside it, is refused before the socket.
  for (const [action, payload] of [['deviceApprove', { id: '../reset' }], ['deviceRemove', { id: phone.device, all: true }], ['devices', { id: asking }]])
    assert.equal((await page.evaluate(([a, p]) => window.p9.chat(a, p), [action, payload])).status, 400, action);

  // /next's Settings > Remote Connect > Devices, through real main.
  await page.locator('[data-slot="focus-switcher"]').waitFor({ timeout: 30000 });
  await page.getByRole('button', { name: 'Settings', exact: true }).first().click();
  const win = page.locator('[data-slot="settings-window"]'), nav = win.getByRole('navigation', { name: 'Settings pages' });
  await nav.getByRole('button', { name: 'Remote Connect' }).click();
  const list = win.locator('[data-slot="settings-devices"]');
  const approve = list.getByRole('button', { name: 'Approve Kitchen tablet' }), refuse = list.getByRole('button', { name: 'Refuse Kitchen tablet' }), remove = list.getByRole('button', { name: 'Remove Pixel' });
  await approve.waitFor({ timeout: 10000 });
  const words = await list.innerText();
  assert.ok(words.includes('Code ' + code), words);
  assert.match(words, /asks until \d{1,2}:\d{2}/, 'the time the request lapses');
  assert.match(words, /Pixel[\s\S]*Added /);
  await refuse.waitFor(); await remove.waitFor();
  await shot(win, 'settings-devices');

  // Approve: the request waits for the phone to finish, and can still be refused.
  await approve.click();
  await list.getByText(/Approved: waiting for the phone to finish/).waitFor({ timeout: 5000 });
  assert.equal((await server.desk('/devices')).body.enrollments.find((e) => e.id === asking).state, 'approved');
  assert.equal(await approve.count(), 0);
  await refuse.click();
  await refuse.waitFor({ state: 'detached', timeout: 5000 });
  assert.equal((await server.desk('/devices')).body.enrollments.some((e) => e.id === asking), false);

  // Remove asks first; Cancel keeps the phone, OK revokes it and its session.
  page.once('dialog', (d) => d.dismiss());
  await remove.click();
  await page.waitForTimeout(300);
  assert.equal((await server.desk('/devices')).body.devices.find((d) => d.id === phone.device).state, 'active');
  page.once('dialog', (d) => d.accept());
  await remove.click();
  await remove.waitFor({ state: 'detached', timeout: 5000 });
  assert.equal((await server.desk('/devices')).body.devices.find((d) => d.id === phone.device).state, 'revoked');
  await list.getByText(/No phones yet/).waitFor();
  // A phone that asks while the page is open shows without Refresh.
  await askEnrollment(server, 'Laptop browser');
  await list.getByRole('button', { name: 'Refuse Laptop browser' }).waitFor({ timeout: 8000 });
  // Away on another page, then back: the list is read again (a request made meanwhile shows).
  await nav.getByRole('button', { name: 'General' }).click();
  await askEnrollment(server, 'Desk phone');
  await page.waitForTimeout(1000);
  await nav.getByRole('button', { name: 'Remote Connect' }).click();
  await list.getByRole('button', { name: 'Refuse Desk phone' }).waitFor({ timeout: 8000 });
  // Settings closed for over 5 s and opened again: a request refused from the desk meanwhile is gone, a new one shows.
  await page.keyboard.press('Escape'); await win.waitFor({ state: 'detached', timeout: 5000 });
  await page.waitForTimeout(6000);
  await server.desk('/devices/enrollments/' + (await server.desk('/devices')).body.enrollments.find((e) => e.name === 'Laptop browser').id + '/refuse', 'POST');
  await askEnrollment(server, 'Car tablet');
  await page.getByRole('button', { name: 'Settings', exact: true }).first().click();
  await nav.getByRole('button', { name: 'Remote Connect' }).click();
  await list.getByRole('button', { name: 'Refuse Car tablet' }).waitFor({ timeout: 8000 });
  assert.equal(await list.getByRole('button', { name: 'Refuse Laptop browser' }).count(), 0);
  // Left open, the list keeps reading: a phone that asks now shows within the 5 s refresh.
  await askEnrollment(server, 'Hall tablet');
  await list.getByRole('button', { name: 'Refuse Hall tablet' }).waitFor({ timeout: 8000 });
});
