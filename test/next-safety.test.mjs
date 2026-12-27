import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { ledgerPath, remoteDaemon } from './helpers.mjs';
import { openLedger } from '../apps/server/ledger.mjs';
import { openDist } from './next-live-shared.mjs';
import { phonePage, setup, shot } from './next-phone-shared.mjs';
import { chatRoutes } from '../apps/desktop/chat-routes.mjs';
import { AGENT_IDS } from '../apps/server/agents.mjs';

async function previousInstall(paths) {
  const configured = await setup(paths), file = ledgerPath(paths);
  await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  const ledger = openLedger(file);
  try {
    ledger.db.prepare("INSERT INTO conversations (id, provider, title, state, created, folder) VALUES (?, 'claude', 'Previous chat', 'stopped', 1, '')").run(randomUUID());
  } finally { ledger.db.close(); }
  return configured;
}

test('a fresh installation never shows the chat safety update note', async (t) => {
  const instance = await remoteDaemon(t, { setup });
  assert.equal((await instance.desk('/chat-safety')).body.notice, false);
  assert.equal((await instance.desk('/chat', 'POST', { provider: 'claude' })).status, 201);
  assert.equal((await instance.desk('/chat-safety')).body.notice, false);
});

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
  if (device === 'desktop') {
    await slot(settings, 'settings-import').waitFor({ timeout });
    await slot(settings, 'settings-sprints').waitFor({ timeout });
  }
  const security = slot(settings, 'settings-security');
  await security.getByText('Safety', { exact: true }).evaluate((heading) => {
    heading.scrollIntoView({ block: 'start', behavior: 'instant' });
  });
  await screenshots(page, 'safety-' + device + '-settings');
  assert.ok(await security.evaluate((group) => {
    const panel = group.closest('section').getBoundingClientRect();
    const rows = group.getBoundingClientRect();
    return rows.top >= panel.top - 1 && rows.bottom <= panel.bottom + 1;
  }), 'the Safety controls must be in the screenshot');
}

async function modePicker(page, device) {
  await slot(page, 'model-menu-trigger').click();
  await slot(page, 'permissions-trigger').click();
  const panel = slot(page, 'permissions-panel');
  await panel.getByText(device === 'desktop'
    ? /Keep asking is on. P9 asks before making changes/
    : /P9 allows routine work and asks before sensitive changes/).waitFor({ timeout });
  await screenshots(page, 'safety-' + device + '-mode');
  await page.keyboard.press('Escape');
  await slot(page, 'model-menu-popover').waitFor({ state: 'detached', timeout });
}

async function wideWarning(picker, agent) {
  await picker.getByRole('heading', { name: /^Open all of \/ on / }).waitFor({ timeout });
  await picker.getByText(/P9 can show and change files throughout this drive/).waitFor({ timeout });
  await picker.getByText(/This is a whole drive/).waitFor({ timeout });
  const risk = picker.getByText(/P9 can't stop its commands from reading or changing your keys and saved logins/);
  assert.equal(await risk.count(), agent ? 1 : 0);
  assert.equal(await picker.getByRole('button', { name: 'Open whole drive', exact: true }).count(), 1);
  assert.equal(await picker.getByRole('button', { name: 'Choose a folder instead', exact: true }).count(), 1);
  const cancel = picker.getByRole('button', { name: 'Cancel', exact: true });
  assert.equal(await cancel.evaluate((button) => button === document.activeElement), true);
}

test('desktop safety update, Settings and wide chat folder confirmation', { timeout: 120000 }, async (t) => {
  const instance = await remoteDaemon(t, { setup: previousInstall });
  const created = await instance.desk('/chat', 'POST', { provider: 'claude', title: 'Workspace chat' });
  assert.equal(created.status, 201, created.text);
  const preview = await instance.desk('/chat-folder', 'POST', { chat: created.body.conversation, path: '/', use: 'work', check: true });
  assert.equal(preview.status, 200, preview.text);
  assert.equal(preview.body.wide, true);
  assert.equal(preview.body.wideKind, 'drive');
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
  await wideWarning(picker, true);
  await screenshots(page, 'safety-desktop-wide');
  await picker.getByRole('button', { name: 'Choose a folder instead', exact: true }).click();
  await input.waitFor({ timeout });
  await picker.getByRole('button', { name: 'Select', exact: true }).click();
  await wideWarning(picker, true);
  await page.keyboard.press('Enter');
  await picker.waitFor({ state: 'detached', timeout });
  assert.equal((await instance.desk('/chat')).body.conversations.find((chat) => chat.id === created.body.conversation).folder, original);
  const sent = await instance.desk('/chat/' + created.body.conversation + '/prompt', 'POST', { text: 'Check the project', mode: 'Auto' });
  assert.equal(sent.status, 202, sent.text);
  await page.getByText('echo:Check the project', { exact: true }).waitFor({ timeout });
  await modePicker(page, 'desktop');
});

test('phone safety update, Settings and wide Files folder confirmation', { timeout: 120000 }, async (t) => {
  const instance = await remoteDaemon(t, { setup: previousInstall });
  const created = await instance.desk('/chat', 'POST', { provider: 'claude', title: 'Workspace chat' });
  assert.equal(created.status, 201, created.text);
  const sent = await instance.desk('/chat/' + created.body.conversation + '/prompt', 'POST', { text: 'Check the project', mode: 'Auto' });
  assert.equal(sent.status, 202, sent.text);
  const { page } = await phonePage(t, instance, 'safety', { hasTouch: true, isMobile: true });
  await notice(page, 'phone', 'Dismiss');
  assert.equal((await instance.desk('/chat-safety')).body.keepAsking, false);
  await modePicker(page, 'phone');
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
  await wideWarning(picker, false);
  await screenshots(page, 'safety-phone-wide');
  await picker.getByRole('button', { name: 'Cancel', exact: true }).click();
  await picker.waitFor({ state: 'detached', timeout });
});

test('desktop can reconfirm the exact saved folder without replacing the chat', { timeout: 60000 }, async (t) => {
  const { server, browser } = await openDist(t);
  const page = await browser.newPage({ viewport: { width: 1360, height: 900 }, colorScheme: 'dark' });
  const instance = await remoteDaemon(t, { setup });
  const created = await instance.desk('/chat', 'POST', { provider: 'claude', title: 'Saved chat' });
  const id = created.body.conversation, folder = '/workspace';
  const sent = await instance.desk('/chat/' + id + '/prompt', 'POST', { text: 'Existing message' });
  assert.equal(sent.status, 202, sent.text);
  const routes = chatRoutes(AGENT_IDS);
  await page.exposeFunction('safetyRoute', async (action, body) => {
    const { op, ...payload } = body ?? {};
    const route = routes[action]?.(payload);
    return route ? instance.desk(route[1], route[0], route[2]) : { status: 404, body: {} };
  });
  await page.addInitScript(({ id, folder }) => {
    localStorage.setItem('p9-welcome-skipped', '1');
    localStorage.setItem('p9-walked', '1');
    window.folderCalls = [];
    let approved = false;
    window.p9 = {
      firstRun: false,
      // The native picker represents the workspace as an empty relative path.
      pickFolder: async () => '',
      chat: async (action, body) => {
        if (action === 'chatFolder') return approved ? { status: 200, body: { folder, cursor: 1 } }
          : { status: 404, body: { folderToConfirm: folder, error: 'folder-unavailable', cursor: 0 } };
        if (action === 'allowFolder') {
          window.folderCalls.push(body);
          if (body.path !== folder || body.chat !== id) return { status: 400 };
          if (body.check) return { status: 200, body: { folder, token: 'exact-folder-token', machine: 'test machine' } };
          if (body.token === 'exact-folder-token') { approved = true; return { status: 200, body: { folder } }; }
        }
        return window.safetyRoute(action, body);
      },
    };
  }, { id, folder });
  await page.goto('http://127.0.0.1:' + server.address().port + '/next/#chat=' + id);
  await page.getByText('echo:Existing message', { exact: true }).waitFor({ timeout });
  const confirm = page.getByRole('button', { name: 'Confirm working folder' });
  await confirm.click({ timeout });
  const dialog = slot(page, 'remote-folders');
  await dialog.getByText('/workspace', { exact: true }).waitFor({ timeout: 3000 });
  assert.equal(await dialog.getByRole('textbox').count(), 0);
  await screenshots(page, 'safety-desktop-reconfirm');
  await dialog.getByRole('button', { name: 'Use this folder', exact: true }).click();
  await confirm.waitFor({ state: 'detached', timeout });
  assert.deepEqual(await page.evaluate(() => window.folderCalls), [
    { chat: id, use: 'work', path: folder, check: true },
    { chat: id, use: 'work', path: folder, token: 'exact-folder-token' },
  ]);
});
