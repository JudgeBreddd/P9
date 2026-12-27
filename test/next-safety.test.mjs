import assert from 'node:assert/strict';
import test from 'node:test';
import { remoteDaemon } from './helpers.mjs';
import { openDist } from './next-live-shared.mjs';
import { phonePage, setup, shot } from './next-phone-shared.mjs';
import { chatRoutes } from '../apps/desktop/chat-routes.mjs';
import { AGENT_IDS } from '../apps/server/agents.mjs';

const timeout = 20000;
const slot = (page, name) => page.locator('[data-slot="' + name + '"]');
async function screenshots(page, name) {
  for (const theme of ['light', 'dark']) {
    await page.evaluate((dark) => document.documentElement.classList.toggle('dark', dark), theme === 'dark');
    // The desktop update shows the fixture's working directory. Keep it out of the review images.
    const folder = slot(page, 'chat-folder');
    const visible = await folder.isVisible();
    if (visible) await folder.evaluate((node) => { node.style.visibility = 'hidden'; });
    try { await shot(page, name + '-' + theme); }
    finally { if (visible) await folder.evaluate((node) => { node.style.visibility = ''; }); }
  }
}

async function notice(page, device, button) {
  const note = slot(page, 'safety-update-note');
  await note.waitFor({ timeout });
  await screenshots(page, 'safety-' + device + '-update');
  await note.getByRole('button', { name: button, exact: true }).click();
  await note.waitFor({ state: 'detached', timeout });
}

async function security(page, device) {
  const settings = slot(page, 'settings-window');
  const security = slot(settings, 'settings-security');
  await security.waitFor({ timeout });
  await security.scrollIntoViewIfNeeded();
  await screenshots(page, 'safety-' + device + '-settings');
}

test('desktop safety update, Settings and wide chat folder confirmation', { timeout: 120000 }, async (t) => {
  const instance = await remoteDaemon(t, { setup });
  const created = await instance.desk('/chat', 'POST', { provider: 'claude', title: 'Workspace chat' });
  assert.equal(created.status, 201, created.text);
  const preview = await instance.desk('/chat-folder', 'POST', { chat: created.body.conversation, path: '/', use: 'work', check: true });
  assert.equal(preview.status, 200, preview.text);
  assert.equal(preview.body.wide, true);
  const original = (await instance.desk('/chat')).body.conversations.find((chat) => chat.id === created.body.conversation).folder;
  const { server, browser } = await openDist(t);
  const page = await browser.newPage({ viewport: { width: 1360, height: 900 } });
  const routes = chatRoutes(AGENT_IDS);
  await page.exposeFunction('safetyRoute', async (action, body) => {
    const { op, ...payload } = body ?? {};
    const route = routes[action]?.(payload);
    const reply = route ? await instance.desk(route[1], route[0], route[2]) : { status: 404, body: {} };
    return reply;
  });
  await page.exposeFunction('safetyFiles', (action, body) => instance.desk('/files/' + action + '?' + new URLSearchParams({ path: body.path })));
  await page.exposeFunction('safetyProtection', () => instance.desk('/file-protection'));
  await page.addInitScript(() => {
    localStorage.setItem('p9-welcome-skipped', '1');
    localStorage.setItem('p9-walked', '1');
    window.p9 = {
      firstRun: false,
      chat: window.safetyRoute,
      mission: window.safetyFiles,
      pickFolder: async () => ({ remote: true }),
      fileProtection: window.safetyProtection,
    };
  });
  await page.goto('http://127.0.0.1:' + server.address().port + '/next/#chat=' + created.body.conversation);
  await notice(page, 'desktop', 'Keep asking');
  assert.equal((await instance.desk('/chat-safety')).body.keepAsking, true);
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await security(page, 'desktop');
  await page.keyboard.press('Escape');
  await slot(page, 'settings-window').waitFor({ state: 'detached', timeout });
  await slot(page, 'chat-folder').getByRole('button').click();
  const picker = slot(page, 'remote-folders');
  const input = picker.getByRole('textbox', { name: 'Folder path' });
  await picker.getByText('Start in: Workspace', { exact: true }).waitFor({ timeout });
  await input.fill('/');
  await input.press('Enter');
  await picker.getByText('Start in: /', { exact: true }).waitFor({ timeout });
  await picker.getByRole('button', { name: 'Select', exact: true }).click();
  await picker.getByRole('heading', { name: 'Open this wide folder?' }).waitFor({ timeout }).catch(async (error) => {
    throw new Error(error.message + '\n' + (await picker.isVisible() ? await picker.innerText() : 'The folder picker closed.'));
  });
  await screenshots(page, 'safety-desktop-wide');
  await picker.getByRole('button', { name: 'Choose another folder' }).click();
  assert.equal((await instance.desk('/chat')).body.conversations.find((chat) => chat.id === created.body.conversation).folder, original);
});

test('phone safety update, Settings and wide Files folder confirmation', { timeout: 120000 }, async (t) => {
  const instance = await remoteDaemon(t, { setup });
  const { page } = await phonePage(t, instance, 'safety', { hasTouch: true, isMobile: true });
  await notice(page, 'phone', 'Dismiss');
  await page.getByRole('button', { name: 'Open threads sidebar' }).click();
  await slot(page, 'sidebar-footer-settings').click();
  await security(page, 'phone');
  await page.keyboard.press('Escape');
  await slot(page, 'settings-window').waitFor({ state: 'detached', timeout });
  await slot(page, 'phone-nav').getByRole('button', { name: 'Files', exact: true }).click();
  await page.getByRole('button', { name: 'Change folder' }).click();
  await page.locator('#files-folder-path').fill('/');
  const picker = slot(page, 'files-folder');
  await picker.getByRole('button', { name: 'Open folder', exact: true }).click();
  await picker.getByRole('heading', { name: /^Open all of / }).waitFor({ timeout });
  await screenshots(page, 'safety-phone-wide');
  await picker.getByRole('button', { name: 'Cancel', exact: true }).click();
  await picker.waitFor({ state: 'detached', timeout });
});
