import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';
import { createFakeStore, createSeededFakeStore } from '../apps/web/src/next/fake-store.mjs';
import { storeContract } from './next-store-contract.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const distDir = path.join(root, 'apps/web/dist');
const MIME = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2', '.woff': 'font/woff',
};

async function runSharedControllerAssertions(page) {
  await page.waitForSelector('#rDev', { state: 'visible', timeout: 15000 });
  const initialFocus = await page.locator('.shell').getAttribute('data-focus');
  const pending = await page.locator('.shell').getAttribute('data-pending');
  assert.equal(initialFocus, 'chat', 'starts in chat focus');
  assert.equal(pending, null, 'data-pending removed after mountShell');

  await page.click('#rDev');
  assert.equal(await page.locator('.shell').getAttribute('data-focus'), 'dev');
  assert.equal(await page.locator('#rDev').getAttribute('aria-pressed'), 'true');
  assert.equal(await page.locator('#rChat').getAttribute('aria-pressed'), 'false');

  await page.click('#rMission');
  assert.equal(await page.locator('.shell').getAttribute('data-focus'), 'mission');
  assert.equal(await page.locator('#rMission').getAttribute('aria-pressed'), 'true');

  await page.click('#rChat');
  assert.equal(await page.locator('.shell').getAttribute('data-focus'), 'chat');
  assert.equal(await page.locator('#rChat').getAttribute('aria-pressed'), 'true');
}

test('fake store is stateful in-memory (add appears, delete removes)', () => {
  const store = createFakeStore();
  assert.deepEqual(store.listChats(), []);
  const chat = store.addChat({ title: 'Test thread', agent: 'claude' });
  assert.equal(store.listChats().length, 1);
  assert.equal(store.listChats()[0].id, chat.id);

  store.sendMessage(chat.id, 'Hello');
  assert.equal(store.listChats()[0].messages.length, 1);
  assert.equal(store.listChats()[0].messages[0].text, 'Hello');

  assert.equal(store.deleteChat(chat.id), true);
  assert.deepEqual(store.listChats(), []);

  const proj = store.addProject({ name: 'P9', folder: '/workspace' });
  assert.equal(store.listProjects().length, 1);
  assert.equal(store.deleteProject(proj.id), true);
  assert.deepEqual(store.listProjects(), []);
});

test('shared controller contract passes against both controller.mjs and fake-controller.mjs', { timeout: 60000 }, async (t) => {
  const shellHtml = await readFile(path.join(root, 'apps/web/src/shell.html'), 'utf8');
  const holeHtml = await readFile(path.join(root, 'apps/web/src/black-hole.html'), 'utf8');
  const fakeHarnessHtml = `<!doctype html><html lang="en" class="dark"><head><meta charset="utf-8"><title>Fake</title></head><body>${shellHtml.replace('<!--black-hole-->', holeHtml)}<script type="module">import { mountShell } from '/__fake/fake-controller.mjs'; window.__unmount = mountShell();</script></body></html>`;

  const server = http.createServer(async (req, res) => {
    const pathname = new URL(req.url, 'http://127.0.0.1').pathname;
    if (pathname === '/__fake/index.html') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(fakeHarnessHtml);
      return;
    }
    if (pathname === '/__fake/fake-controller.mjs' || pathname === '/__fake/fake-store.mjs') {
      const file = path.join(root, 'apps/web/src/next', path.basename(pathname));
      res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8' });
      res.end(await readFile(file));
      return;
    }
    let filePath = path.join(distDir, pathname === '/' ? 'index.html' : pathname);
    try {
      const s = await stat(filePath);
      if (s.isDirectory()) filePath = path.join(filePath, 'index.html');
      res.writeHead(200, { 'Content-Type': MIME[path.extname(filePath)] || 'application/octet-stream' });
      res.end(await readFile(filePath));
    } catch {
      res.writeHead(404);
      res.end('not found');
    }
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const { port } = server.address();

  const browser = await chromium.launch();
  t.after(() => browser.close());

  // 1. Run against real controller.mjs (built into apps/web/dist/index.html)
  {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    await context.addInitScript(() => {
      const ok = (body = {}) => Promise.resolve({ status: 200, body });
      const noop = () => {};
      const settings = {
        firstRunDone: true, seenWalkthrough: true,
        focus: { chat: true, dev: true, mission: true, bento: false },
        pet: { mode: 'off', chat: {}, dev: {}, mission: {} },
        chat: {}, dev: {}, mission: {}, defaults: {}, look: {},
      };
      window.p9 = {
        getStatus: () => Promise.resolve({ status: 'ok', workspace: '/workspace', agents: { claude: { installed: true } } }),
        getSettings: () => Promise.resolve(settings),
        setSettings: (s) => Promise.resolve(s),
        usage: () => ok({}), usageTurns: () => ok({ turns: [] }),
        telemetryTab: () => Promise.resolve({}), anymouse: () => ok({}),
        chat: (a) => a === 'list' ? ok({ chats: [], projects: [], waiting: [] }) : ok({}),
        mission: (a) => (a === 'load' || a === 'get') ? ok({ registry: { apps: [], pages: [], scripts: [] }, space: { sections: [] }, waiting: [], spaces: [] }) : ok({}),
        lifecycle: () => ok({}), devView: () => Promise.resolve({}), devStill: () => Promise.resolve({}),
        cards: () => Promise.resolve({}), look: () => Promise.resolve({}),
        whatsNew: () => Promise.resolve(null), updates: () => Promise.resolve({}),
        fileProtection: () => Promise.resolve({ enabled: false }),
        listPets: () => Promise.resolve([]), loadPet: () => Promise.resolve(null),
        server: () => Promise.resolve({ host: null, remotes: [] }), remotes: () => Promise.resolve({}),
        onDevFiles: noop, onToChat: noop, onCardAct: noop, onTerminal: noop, onChatEvent: noop, onFocus: noop,
      };
    });
    const page = await context.newPage();
    await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: 'load' });
    await runSharedControllerAssertions(page);
    await context.close();
  }

  // 2. Run the exact same assertions against fake-controller.mjs
  {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();
    await page.goto(`http://127.0.0.1:${port}/__fake/index.html`, { waitUntil: 'load' });
    await runSharedControllerAssertions(page);
    const cleaned = await page.evaluate(() => {
      window.__unmount();
      return window.__p9FakeStore === undefined;
    });
    assert.equal(cleaned, true, 'fake mountShell cleanup detaches cleanly');
    await context.close();
  }
});

test('store contract: the fake store keeps what every /next store promises the page', async () => {
  const store = createSeededFakeStore();
  await storeContract(store, { until: async fn => { const s = store.getState(); assert.ok(fn(s), 'the fake store answers at once'); return s; } });
});
