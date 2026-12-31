// Shared by the next-new-build test files: a page left open while P9 updates. The daemon runs from a copy of the app whose
// built files are then replaced in place by another build's, as an update does, service worker and all. A helper, not a
// test file.
import path from 'node:path';
import { cp, mkdir, mkdtemp, readFile, readdir, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import assert from 'node:assert/strict';
import { remoteDaemon, root } from './helpers.mjs';
import { phonePage, setup } from './next-phone-shared.mjs';

export const SCREENS = [['phone', { width: 390, height: 844 }], ['desktop', { width: 1440, height: 900 }]];

export const PULL = { repo: 'example/shop', number: 21, kind: 'pull', url: 'https://github.com/example/shop/pull/21', title: 'Card prices keep their cents', state: 'OPEN',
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
export async function openPage(t, size, name) {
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
  // An update. self: the page may load it by itself; else it counts as tried, so its line stays.
  const { update } = app;
  app.update = async (self) => {
    await update();
    if (!self) await page.evaluate(async () => sessionStorage.setItem('p9-build-tried', new DOMParser().parseFromString(await (await fetch('/next/', { cache: 'no-store' })).text(), 'text/html').querySelector('script[type="module"][src^="/_astro/"]').getAttribute('src')));
  };
  let loads = 0;
  page.on('load', () => { loads++; });
  const openChat = async (title) => {
    if (size.width < 768) await page.getByRole('button', { name: 'Open threads sidebar' }).click();
    await page.locator('[data-slot="sidebar-thread"]').filter({ hasText: title, visible: true }).getByText(title).first().click();
  };
  const nav = (tab) => page.locator('[data-slot="phone-nav"]').getByRole('button', { name: tab, exact: true });
  // The mode the next message goes with, as the model menu shows it; name: picks that one first.
  const mode = async (name) => {
    const pop = page.locator('[data-slot="model-menu-popover"]'), trigger = pop.locator('[data-slot="permissions-trigger"]');
    await page.locator('[data-slot="model-menu-trigger"]').first().click();
    const one = pop.locator(`[data-slot="permissions-panel"] [title="${name}"]`);
    if (name) { await trigger.waitFor(); if (!await one.isVisible()) await trigger.click(); await one.click(); }
    const shown = name ?? (await trigger.innerText()).trim();
    for (let i = 0; i < 3 && await pop.isVisible(); i++) { await page.keyboard.press('Escape'); await page.waitForTimeout(300); }
    return shown;
  };
  const failed = page.locator('[data-slot="part-failed"], [data-slot="p9-updated"]').filter({ visible: true });
  // The line, whole, then its Reload.
  const says = async (what) => { await failed.waitFor({ timeout: 15000 }); await failed.getByText(what, { exact: true }).waitFor({ timeout: 10000 }).catch(async () => assert.equal(await failed.innerText(), what)); };
  const reload = () => Promise.all([page.waitForEvent('load', { timeout: 15000 }), failed.getByRole('button', { name: 'Reload' }).click()]);
  return { app, server, page, context, errors, mode, says, reload, failed, plain, nav, openChat, box: page.getByRole('textbox', { name: 'Message composer' }).first(), loads: () => loads };
}
