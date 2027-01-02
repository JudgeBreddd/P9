// Settings > Chat Focus, the folders where Capcom may start workers: picked, read, confirmed, shown and removed, at both widths.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { remoteDaemon } from './helpers.mjs';
import { openDist, sticksOut } from './next-live-shared.mjs';
import { setup, both } from './next-phone-shared.mjs';
import { chatRoutes } from '../apps/desktop/chat-routes.mjs';
import { AGENT_IDS } from '../apps/server/agents.mjs';
import { agent, until } from './delegate-helpers.mjs';

for (const [device, viewport] of [['desktop', { width: 1360, height: 900 }], ['phone', { width: 390, height: 844 }]]) test('the allowed parent folders in Settings, ' + device, { skip: process.platform === 'win32' && 'no browser', timeout: 120000 }, async (t) => {
  const instance = await remoteDaemon(t, { setup });
  assert.equal((await instance.desk('/front/setting', 'POST', { on: true })).status, 200);
  const base = fs.realpathSync.native(instance.directory), repos = path.join(base, 'repos');
  for (const name of ['website', 'garden-app']) fs.mkdirSync(path.join(repos, name), { recursive: true });
  // The page sees a made-up home in place of the test's own folder, so no picture shows a real path.
  const swap = (value, from, to) => value === undefined ? undefined : JSON.parse(JSON.stringify(value).replaceAll(JSON.stringify(from).slice(1, -1), to));
  const real = (body) => swap(body, '/srv/sam', JSON.stringify(base).slice(1, -1)), shown = ({ status, body }) => ({ status, body: swap(body, base, '/srv/sam') });
  const routes = chatRoutes(AGENT_IDS), { server, browser } = await openDist(t), page = await browser.newPage({ viewport });
  await page.exposeFunction('daemonRoute', async (action, body) => {
    const { op, ...payload } = real(body ?? {}), route = routes[action]?.(payload);
    return route ? shown(await instance.desk(route[1], route[0], route[2])) : { status: 404, body: {} };
  });
  await page.exposeFunction('daemonFiles', async (action, body) => shown(await instance.desk('/files/' + action + '?' + new URLSearchParams(real({ path: body.path })))));
  await page.addInitScript(() => {
    localStorage.setItem('p9-welcome-skipped', '1'); localStorage.setItem('p9-walked', '1');
    window.p9 = { firstRun: false, chat: window.daemonRoute, mission: window.daemonFiles };
  });
  await page.goto('http://127.0.0.1:' + server.address().port + '/next/');
  const win = page.locator('[data-slot="settings-window"]');
  const openSettings = async () => {
    const button = page.getByRole('button', { name: 'Settings', exact: true }).first();
    if (device === 'phone' && !await button.isVisible()) await page.getByRole('button', { name: 'Open threads sidebar' }).click();
    await button.click();
    await win.getByRole('button', { name: 'Chat Focus', exact: true }).click();
  };
  await openSettings();
  const group = win.locator('[data-slot="settings-worker-parents"]'), picker = page.locator('[data-slot="remote-folders"]');
  const inView = async (name) => { await group.evaluate((node) => node.scrollIntoView({ block: 'center', behavior: 'instant' })); await both(page, 'parents-' + device + '-' + name); };
  const choose = async (folder) => {
    await group.getByRole('button', { name: 'Add a folder…' }).click();
    const input = picker.getByRole('textbox', { name: 'Folder path' });
    await picker.getByText('Parent folder: ', { exact: false }).waitFor();
    await input.fill(folder); await input.press('Enter');
    await picker.getByText('Parent folder: ' + folder, { exact: true }).waitFor();
    await picker.getByRole('button', { name: 'Select', exact: true }).click();
  };
  await group.getByText('Folders where Capcom may start workers').waitFor({ timeout: 20000 });
  assert.equal(await group.getByRole('listitem').count(), 0, 'nothing is allowed by default');
  await inView('empty');
  // The folder's real path and what the yes means, before it. Cancel saves nothing.
  await choose('/srv/sam/repos');
  await picker.getByRole('heading', { name: 'Let Capcom start workers in every folder under this one?' }).waitFor();
  await picker.getByText('/srv/sam/repos', { exact: true }).waitFor();
  for (const words of [/start workers in any folder under it without asking, in folders made later too/, /own instructions and hooks may run there/, /does not stop workers already made, and does not take back a yes you gave on a card/]) assert.equal(await picker.getByText(words).count(), 1, String(words));
  assert.equal(await picker.getByRole('button', { name: 'Cancel' }).evaluate((b) => b === document.activeElement), true);
  await both(page, 'parents-' + device + '-confirm');
  await picker.getByRole('button', { name: 'Cancel' }).click();
  assert.deepEqual((await instance.desk('/worker-parents')).body.parents, []);
  // The yes is for the folder as it was when the question came up.
  await choose('/srv/sam/repos');
  await picker.getByRole('button', { name: 'Allow this folder' }).waitFor();
  fs.renameSync(repos, repos + '-was'); fs.mkdirSync(repos);
  await picker.getByRole('button', { name: 'Allow this folder' }).click();
  await picker.getByText('That folder changed, or the question is too old. Choose it again.').waitFor();
  await picker.getByRole('button', { name: 'Cancel' }).click();
  assert.deepEqual((await instance.desk('/worker-parents')).body.parents, []);
  fs.rmdirSync(repos); fs.renameSync(repos + '-was', repos);
  // The workspace, which the picker starts at, says why not.
  await group.getByRole('button', { name: 'Add a folder…' }).click();
  await picker.getByText('Parent folder: ', { exact: false }).waitFor();
  await picker.getByRole('button', { name: 'Select', exact: true }).click();
  await group.getByRole('alert').getByText('The workspace needs no yes here: workers start in it without one.').waitFor();
  await inView('workspace');
  await choose('/srv/sam/repos');
  await picker.getByRole('button', { name: 'Allow this folder' }).click();
  await group.getByRole('listitem').getByText('/srv/sam/repos', { exact: true }).waitFor();
  assert.deepEqual((await instance.desk('/worker-parents')).body.parents, [{ folder: repos, ok: true }]);
  await inView('one');
  // The card for a folder outside it, with P9's line: only the card is pictured, as the chat shows the test agent's own settings.
  const card = async (folder, line, name) => {
    fs.mkdirSync(path.join(base, folder), { recursive: true });
    const pending = p.tool('open_chat', { text: 'Fix the footer', title: 'Footer', folder: path.join(base, folder) }).catch(() => null);
    const ask = await until(instance, (e) => e.conversation === p.conversation && e.type === 'approval', after); after = ask.cursor;
    const asked = page.locator('[data-slot="ask-card"]').filter({ hasText: line });
    await asked.waitFor({ timeout: 20000 });
    for (const theme of ['light', 'dark']) {
      await page.evaluate((dark) => document.documentElement.classList.toggle('dark', dark), theme === 'dark');
      if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT parents-' + device + '-' + name + (theme === 'light' ? '-light ' : ' ') + (await asked.screenshot({ animations: 'disabled' })).toString('base64'));
    }
    assert.equal(await asked.getByRole('button').count(), 2, 'Allow and Cancel, no third answer');
    await instance.desk(`/chat/${p.conversation}/answer`, 'POST', { request: ask.hit.data.request, answer: { optionId: 'reject' } });
    await pending;
  };
  const p = await agent(t, instance, { front: true, mode: 'Auto' });
  let after = p.cursor;
  await page.keyboard.press('Escape'); await win.waitFor({ state: 'detached' });
  await page.goto('http://127.0.0.1:' + server.address().port + '/next/#chat=' + p.conversation);
  await page.reload();
  await card('tools/menu', 'To allow a parent folder once for all folders under it, use Settings > Chat Focus.', 'card');
  fs.renameSync(repos, repos + '-moved');
  await card('repos-moved/website', 'P9 asks because the allowed folder above this one was changed or not found', 'card-changed');
  fs.renameSync(repos + '-moved', repos);
  await openSettings();
  // The home folder is refused with why.
  await choose('/srv/sam');
  await group.getByRole('alert').getByText(/your home folder/).waitFor();
  assert.match(await group.getByRole('alert').textContent(), /^\/srv\/sam: That is a whole drive/, 'the folder refused is named');
  await inView('refused');
  assert.deepEqual(await sticksOut(page, '[data-slot="settings-worker-parents"]'), []);
  // A character that turns the text round shows as its code.
  const odd = path.join(base, 'odd\u202Egnp');
  fs.mkdirSync(odd);
  const { token } = (await instance.desk('/worker-parents', 'POST', { path: odd, check: true })).body;
  assert.equal((await instance.desk('/worker-parents', 'POST', { path: odd, token })).status, 200);
  await page.keyboard.press('Escape'); await win.waitFor({ state: 'detached' });
  await openSettings();
  await group.getByText('/srv/sam/odd\\u{202e}gnp', { exact: true }).waitFor();
  await inView('odd');
  await group.getByRole('button', { name: 'Remove /srv/sam/odd\\u{202e}gnp' }).click();
  await group.getByText('odd', { exact: false }).waitFor({ state: 'detached' });
  // A folder that is gone says so, and Remove takes it back.
  fs.renameSync(repos, repos + '-moved');
  await page.keyboard.press('Escape'); await win.waitFor({ state: 'detached' });
  await openSettings();
  await group.getByText('Not found, changed, or a disk does not answer.').waitFor();
  await inView('gone');
  await group.getByRole('button', { name: 'Remove /srv/sam/repos' }).click();
  await group.getByRole('listitem').waitFor({ state: 'detached' });
  assert.deepEqual((await instance.desk('/worker-parents')).body.parents, []);
});
