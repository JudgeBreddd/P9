// A page left open while P9 updates: the daemon runs from a copy of the app whose built files are then replaced in place by
// another build's, as an update does, service worker and all. On a phone and in a desktop-wide browser.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { cp, mkdir, mkdtemp, readFile, readdir, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { Client } from '../node_modules/.pnpm/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js';
import { StdioClientTransport } from '../node_modules/.pnpm/node_modules/@modelcontextprotocol/sdk/dist/esm/client/stdio.js';
import { remoteDaemon, root } from './helpers.mjs';
import { phonePage, setup, shot } from './next-phone-shared.mjs';

const SCREENS = [['phone', { width: 390, height: 844 }], ['desktop', { width: 1440, height: 900 }]];

const PULL = { repo: 'example/shop', number: 21, kind: 'pull', url: 'https://github.com/example/shop/pull/21', title: 'Card prices keep their cents', state: 'OPEN',
  body: 'Prices keep their cents:\n\n```py\nprice = round(total, 2)\n```', checks: [{ name: 'Build', state: 'SUCCESS' }], comments: [] };

// The app in a folder of its own. update(): the same version's next build, with every script and style under a new name.
async function ownApp(t) {
  const at = await mkdtemp(path.join(tmpdir(), 'p9-new-build-')), dist = path.join(at, 'apps/web/dist');
  t.after(() => rm(at, { recursive: true, force: true }));
  await mkdir(path.join(at, 'apps/web'), { recursive: true });
  for (const same of [...(await readdir(root)).filter((f) => f !== 'apps'), 'apps/desktop', 'apps/dev']) await symlink(path.join(root, same), path.join(at, same));
  await cp(path.join(root, 'apps/server'), path.join(at, 'apps/server'), { recursive: true, verbatimSymlinks: true });
  await cp(path.join(root, 'apps/web/dist'), dist, { recursive: true });
  const update = async () => {
    const next = dist + '-next';
    await cp(dist, next, { recursive: true });
    const astro = path.join(next, '_astro'), names = new Set((await readdir(astro)).filter((f) => /\.(js|css)$/.test(f)));
    const renamed = (text) => text.replace(/[\w.-]+\.(?:js|css)\b/g, (f) => (names.has(f) ? 'n2-' + f : f));
    for (const f of names) { await writeFile(path.join(astro, 'n2-' + f), renamed(await readFile(path.join(astro, f), 'utf8'))); await rm(path.join(astro, f)); }
    const html = path.join(next, 'next/index.html');
    await writeFile(html, renamed(await readFile(html, 'utf8')));
    await rename(dist, `${dist}-old-${Date.now()}`); await rename(next, dist);
  };
  return { entry: path.join(at, 'apps/server/main.mjs'), update };
}

// A signed-in page on a chat of no project, and one of a project linked to a repository. loads(): how often the page loaded since.
async function openPage(t, size, name) {
  const app = await ownApp(t), server = await remoteDaemon(t, { setup, entry: app.entry });
  const project = (await server.desk('/projects', 'POST', { name: 'Card shop', work: { kind: 'p9' } })).body.project.id;
  const made = async (title, extra) => (await server.desk('/chat', 'POST', { provider: 'claude', title, ...extra })).body.conversation;
  const linked = await made('Prices', { project }), plain = await made('Plain', {});
  for (const id of [linked, plain]) assert.equal((await server.desk('/chat/' + id + '/prompt', 'POST', { text: 'hello ' + (id === plain ? 'plain' : 'prices') })).status, 202);
  const { page, errors } = await phonePage(t, server, name);
  await page.setViewportSize(size);
  const context = page.context();
  await context.route((url) => url.pathname === '/projects', async (r) => {
    const { body } = await server.desk('/projects').catch(() => ({})); // asked as the test ends: the daemon is gone
    if (!body) return r.abort().catch(() => {});
    for (const p of body.projects ?? []) if (p.id === project) p.github = { repo: 'example/shop', folder: 'shop' };
    await r.fulfill({ json: body });
  });
  await context.route((url) => /^\/chat\/[^/]+\/github(\/21)?$/.test(url.pathname), (r) => r.fulfill({ json: new URL(r.request().url()).pathname.endsWith('/21') ? PULL
    : { repo: 'example/shop', totals: { pulls: 1, issues: 0 }, me: 'ann', issues: [], merged: [], closed: [], pulls: [
      { number: 21, title: PULL.title, draft: false, branch: 'prices', author: 'ann', checks: 'SUCCESS', labels: [], assignees: [], opened: '2026-12-01T10:00:00Z', updated: '2026-12-02T10:00:00Z' }] } }));
  await page.evaluate(() => localStorage.setItem('p9-next-github', '{"show":"all"}')); // the GitHub page lists every PR
  await page.goto(server.origin + '/next/#chat=' + plain);
  await page.reload();
  await page.getByText('echo:hello plain', { exact: true }).waitFor({ timeout: 30000 });
  await page.waitForFunction(() => navigator.serviceWorker.controller); // it serves the files this build loaded
  await page.waitForTimeout(1500); // what loads by itself after the first draw is in
  let loads = 0;
  page.on('load', () => { loads++; });
  const openChat = async (title) => {
    if (size.width < 768) await page.getByRole('button', { name: 'Open threads sidebar' }).click();
    await page.locator('[data-slot="sidebar-thread"]').filter({ hasText: title, visible: true }).getByText(title).first().click();
  };
  const nav = (tab) => page.locator('[data-slot="phone-nav"]').getByRole('button', { name: tab, exact: true });
  return { app, server, page, context, errors, plain, nav, openChat, box: page.getByRole('textbox', { name: 'Message composer' }).first(), loads: () => loads,
    failed: page.locator('[data-slot="part-failed"]').filter({ visible: true }) };
}

for (const [screen, size] of SCREENS) {
  test(`/next on a ${screen}, left open over an update, loads the new build once when a part of it is gone: the same chat, the PRs asked for, the unsent words and file`, { timeout: 120000 }, async (t) => {
    const { app, page, errors, nav, openChat, box, loads, failed } = await openPage(t, size, 'new-build-' + screen);
    await box.fill('half a thought');
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByRole('button', { name: 'Attach file' }).first().click()]);
    await chooser.setFiles({ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('my notes') });
    await page.locator('[data-slot="attach-chip"]').waitFor({ timeout: 10000 });
    await page.waitForTimeout(2500); // done typing
    await app.update();
    await openChat('Prices');
    await page.getByText('echo:hello prices', { exact: true }).waitFor({ timeout: 15000 });
    if (screen === 'phone') await page.getByRole('button', { name: 'Open threads sidebar' }).click();
    await page.locator('[data-slot="sidebar-footer-github"]').click();
    await page.waitForEvent('load', { timeout: 15000 }).catch(async (e) => { await shot(page, `new-build-${screen}-red`); throw e; });
    await page.locator('[data-page="github"]').getByText(PULL.title).waitFor({ timeout: 20000 });
    await page.waitForTimeout(1000);
    await shot(page, `new-build-${screen}-back`);
    assert.match(await page.evaluate(() => document.querySelector('script[type="module"][src]').src), /\/n2-/, 'the page is the new build');
    await nav('Chat').click();
    await page.getByText('echo:hello prices', { exact: true }).waitFor({ timeout: 10000 });
    assert.equal(new URL(page.url()).hash, '', 'the address is as before');
    await openChat('Plain');
    await page.getByText('echo:hello plain', { exact: true }).waitFor({ timeout: 15000 });
    assert.equal(await box.inputValue(), 'half a thought');
    await page.locator('[data-slot="attach-chip"]', { hasText: 'notes.txt' }).waitFor({ timeout: 10000 });
    assert.deepEqual([loads(), await failed.count(), errors], [1, 0, []]);
  });

  test(`/next on a ${screen}, left open over an update, comes back to what was open: a pull request in the chat, a page of Settings, a project`, { timeout: 120000 }, async (t) => {
    const { app, page, openChat, loads } = await openPage(t, size, 'new-build-pull-' + screen);
    await openChat('Prices');
    await page.getByText('echo:hello prices', { exact: true }).waitFor({ timeout: 15000 });
    await page.getByRole('button', { name: 'PRs', exact: true }).click();
    await page.getByText(PULL.title).waitFor({ timeout: 15000 });
    await app.update();
    // Its description has code, whose colours this page had not loaded yet.
    await page.getByText(PULL.title).click();
    await page.waitForEvent('load', { timeout: 15000 });
    await page.getByText('Prices keep their cents:').waitFor({ timeout: 20000 });
    await shot(page, `new-build-${screen}-pull`);
    await page.waitForTimeout(1500);
    assert.equal(loads(), 1);
    // The next update, with Settings open: the page of it that was asked for.
    await page.locator('[data-slot="dialog-close"]').first().click();
    if (screen === 'phone') await page.getByRole('button', { name: 'Open threads sidebar' }).click();
    await page.locator('[data-slot="sidebar-footer-settings"]').click();
    const git = page.locator('[data-slot="settings-window"]').getByRole('button', { name: 'Git', exact: true });
    await git.waitFor({ timeout: 15000 });
    await app.update();
    await git.click();
    await page.waitForEvent('load', { timeout: 15000 });
    await page.locator('[data-slot="settings-window"] section[aria-label="Git"]').waitFor({ timeout: 20000 });
    await page.waitForTimeout(1500);
    assert.equal(loads(), 2);
    // And the project's page.
    await page.locator('[data-slot="dialog-close"]').first().click();
    await app.update();
    await page.getByTitle("Open this project's page").first().click();
    await page.waitForEvent('load', { timeout: 15000 });
    await page.locator('[data-slot="project-page"]').waitFor({ timeout: 20000 });
    await page.waitForTimeout(1500);
    assert.ok(await page.locator('[data-slot="project-page"]').isVisible(), 'it stays once the chats are in');
    assert.equal(loads(), 3);
  });

  test(`/next on a ${screen}, left open over an update, does not load by itself while a message is sent or over a typed answer: it says so with Reload`, { timeout: 120000 }, async (t) => {
    const { app, server, page, context, plain, nav, openChat, box, loads, failed } = await openPage(t, size, 'new-build-kept-' + screen);
    await server.desk('/asks/setting', 'POST', { on: true });
    const chat = (await server.desk('/chat', 'POST', { provider: 'claude', title: 'Asker' })).body.conversation;
    await server.desk('/chat/' + chat + '/prompt', 'POST', { text: 'mcp' });
    let entry;
    for (let after = 0, i = 0; !entry && i < 40; i++) {
      const { body } = await server.desk(`/chat/events?after=${after}&wait=2000`);
      after = body.cursor;
      const hit = body.events.find((e) => e.conversation === chat && e.data?.content?.text?.startsWith('mcp:'));
      if (hit) [entry] = JSON.parse(hit.data.content.text.slice(4));
    }
    const client = new Client({ name: 'p9-test', version: '1' });
    await client.connect(new StdioClientTransport({ command: entry.command, args: entry.args, env: Object.fromEntries(entry.env.map(({ name, value }) => [name, value])) }));
    t.after(() => client.close());
    await client.callTool({ name: 'ask_user', arguments: { question: 'Ship tonight?', recommended: 'Wait', options: ['Ship', 'Wait'], ifNoAnswer: 'wait' } });
    await openChat('Asker');
    const mine = page.locator('[data-ask-open]').getByRole('textbox', { name: 'Your answer' }).first();
    await mine.waitFor({ timeout: 20000 });
    await openChat('Plain');
    await page.getByText('echo:hello plain', { exact: true }).waitFor({ timeout: 15000 });
    await app.update();
    // The message's answer is held, as on a slow line.
    let answer; const held = new Promise((r) => { answer = r; });
    await context.route((url) => url.pathname === `/chat/${plain}/prompt`, async (r) => { await held; await r.continue(); });
    await box.fill('a message on its way');
    await box.press('Enter');
    await nav('Usage').click();
    await failed.waitFor({ timeout: 15000 });
    assert.match(await failed.innerText(), /^P9 was updated\. Reload to open this part\. A reload loses what is being sent right now\.\s*Reload$/);
    assert.equal(loads(), 0);
    answer();
    await nav('Chat').click();
    await page.getByText('echo:a message on its way', { exact: true }).waitFor({ timeout: 15000 });
    // An answer typed in an Ask and not sent.
    await openChat('Asker');
    await mine.fill('After the last check');
    await nav('Library').click();
    await failed.waitFor({ timeout: 15000 });
    assert.match(await failed.innerText(), /^P9 was updated\. Reload to open this part\. A reload loses your answer to an Ask\.\s*Reload$/);
    await page.waitForTimeout(1500);
    assert.equal(loads(), 0, 'it stays until the user loads it');
    await shot(page, `new-build-${screen}-says`);
    await failed.getByRole('button', { name: 'Reload' }).click();
    await page.waitForEvent('load', { timeout: 15000 });
    await page.locator('[data-page="library"]').waitFor({ timeout: 20000 });
    assert.equal(await nav('Library').getAttribute('aria-current'), 'page');
    assert.equal(loads(), 1);
  });

  test(`/next on a ${screen}: a part that still fails after the new build came says so and loads nothing again, and neither does a dropped connection on the same build`, { timeout: 120000 }, async (t) => {
    const { app, page, context, nav, loads, failed } = await openPage(t, size, 'new-build-loop-' + screen);
    const says = async () => { await failed.waitFor({ timeout: 15000 }); assert.match(await failed.innerText(), /^This part of P9 did not load\.\s*Try again$/); };
    const usage = /\/_astro\/(n2-)?usage-page[-.][^/]*\.js$/;
    await context.route(usage, (r) => r.abort());
    await nav('Usage').click();
    await says();
    await failed.getByRole('button', { name: 'Try again' }).click();
    await page.waitForTimeout(1500);
    await says();
    assert.equal(loads(), 0, 'the same build: nothing loads again');
    await app.update();
    await failed.getByRole('button', { name: 'Try again' }).click();
    await page.waitForEvent('load', { timeout: 15000 });
    await says(); // the new build is here, on the same page, and its part fails too
    assert.equal(await nav('Usage').getAttribute('aria-current'), 'page');
    await failed.getByRole('button', { name: 'Try again' }).click();
    await page.waitForTimeout(1500);
    await says();
    assert.equal(loads(), 1);
    // A server that keeps naming a build this page cannot reach: it was tried, so it is not tried again.
    await page.evaluate(() => { document.querySelector('script[type="module"][src]').setAttribute('src', '/_astro/older.js'); });
    await failed.getByRole('button', { name: 'Try again' }).click();
    await page.waitForTimeout(1500);
    await says();
    assert.equal(loads(), 1, 'one load for each new build');
    await context.unroute(usage);
    await failed.getByRole('button', { name: 'Try again' }).click();
    await page.locator('[data-page="usage"]').waitFor({ timeout: 15000 });
  });
}
