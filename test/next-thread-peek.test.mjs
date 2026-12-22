// A sidebar row's hover card on a real daemon: a mouse resting on a chat's row opens a card beside it with the full title,
// its project, agent and status; leaving the row closes it, a click still opens the chat, and a press on its More
// button or a drag of the row never brings the card up.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { mkdir, writeFile } from 'node:fs/promises';
import { chromium } from '@playwright/test';
import { remoteDaemon, passkeyDevice, enrollDevice, root } from './helpers.mjs';

async function setup(paths) {
  await mkdir(path.join(paths.workspace, 'hub'), { recursive: true });
  await writeFile(path.join(paths.workspace, 'hub', 'registry.json'), JSON.stringify({ scripts: [], apps: [], pages: [] }));
  await writeFile(path.join(paths.directory, 'settings.json'), JSON.stringify({ registry: 'hub/registry.json', hub: 'hub', server_host: 'test-server' }));
  return { args: ['--settings', path.join(paths.directory, 'settings.json'), '--acp-override', path.join(root, 'test/fake-acp-agent.mjs')] };
}

test('a sidebar row\'s hover card shows the full title, project, agent and status, and closes when the pointer leaves', { timeout: 180000 }, async (t) => {
  const server = await remoteDaemon(t, { setup });
  const project = (await server.desk('/projects', 'POST', { name: 'Garden', work: { kind: 'p9' } })).body.project.id;
  const title = 'A chat title long enough that the sidebar row has to cut it short before the end';
  const id = (await server.desk('/chat', 'POST', { provider: 'claude', title, project })).body.conversation;
  assert.equal((await server.desk('/chat/' + id + '/prompt', 'POST', { text: 'hello' })).status, 202);
  for (let i = 0; i < 200 && !(await server.desk('/chat')).body.conversations.find((c) => c.id === id && c.state !== 'turn'); i++) await new Promise((r) => setTimeout(r, 50));

  const browser = await chromium.launch();
  t.after(() => browser.close());
  const device = await passkeyDevice(browser, server, 'next-peek-' + Math.random().toString(36).slice(2, 7));
  const session = await enrollDevice(server, device);
  await device.context.addCookies([{ name: 'p9s', value: session.token, url: server.origin, httpOnly: true, secure: true, sameSite: 'Strict' }]);
  await device.context.addInitScript(() => { Object.defineProperty(navigator, 'onLine', { get: () => true, configurable: true }); });
  const { page } = device, errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(server.origin + '/next/');
  await page.evaluate((csrf) => sessionStorage.setItem('p9-csrf', csrf), session.csrf);
  await page.reload();
  const row = page.locator('[data-slot="sidebar-thread-card"]', { hasText: 'A chat title' }).first();
  await row.waitFor({ timeout: 30000 });

  const card = page.locator('[data-slot="thread-peek"]');
  await row.hover();
  await card.filter({ hasText: title }).waitFor({ timeout: 5000 });
  const text = await card.innerText();
  assert.ok(text.includes(title), text);
  for (const want of [/Project\s+Garden/, /Agent\s+Claude/, /Status\s+Idle/]) assert.match(text, want);
  // Beside the row, not over it.
  const [r, c] = [await row.boundingBox(), await card.boundingBox()];
  assert.ok(c.x >= r.x + r.width, `card at ${c.x}, row ends at ${r.x + r.width}`);
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT thread-peek-1440 ' + (await page.screenshot({ clip: { x: 0, y: 0, width: 760, height: 420 } })).toString('base64'));

  await page.mouse.move(1200, 800);
  await card.waitFor({ state: 'detached', timeout: 5000 });
  await row.click();
  await page.waitForFunction((id) => document.querySelector('[data-slot="thread-scroll"]')?.dataset.threadChat === id, id, { timeout: 10000 });

  // A press before the card shows cancels it: the More menu opens alone, and the card never comes up beside it.
  await row.hover();
  await page.waitForTimeout(100);
  await page.getByRole('button', { name: 'More for ' + title, exact: true }).click();
  await page.getByRole('menuitem', { name: 'Archive' }).waitFor({ timeout: 5000 });
  await page.waitForTimeout(900);
  assert.equal(await card.count(), 0, 'no hover card beside the open menu');
  await page.keyboard.press('Escape');

  // A drag of the row toward the chat pane, held past the card's delay, never opens it (it would cover the drop).
  const box = await row.boundingBox();
  await page.mouse.move(box.x + 40, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + 200, box.y + box.height / 2, { steps: 5 });
  await page.mouse.move(700, 400, { steps: 10 });
  await page.waitForTimeout(900);
  assert.equal(await card.count(), 0, 'no hover card during a drag');
  await page.mouse.up();
  assert.deepEqual(errors, []);
});
