// A project's icon and colour: picked on its page beside its name, saved at once, and drawn where the project is
// listed. The test checks the page, the project switcher, a chat row and the top-left title; the Move to project menus and
// archived list draw the same component.
import test from 'node:test';
import assert from 'node:assert/strict';
import { HISTORY, LIST, openDist } from './next-live-shared.mjs';

test('/next: a project\'s page picks its icon and colour, saves each at once, and the switcher, chat rows and title draw them', { timeout: 60000 }, async (t) => {
  const { server, browser } = await openDist(t);
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', (e) => errors.push(e.message));
  const list = LIST;
  const project = { id: 'p1', name: 'Garden', archived: false, work: { kind: 'p9', folder: null }, found: true, agentFiles: [], instructions: '', files: [], sprints: [] };
  await page.addInitScript(({ list, project, HISTORY }) => {
    window.saves = [];
    window.p9 = { chat: async (action, body) => {
      if (action === 'list') return { status: 200, body: { conversations: list, lists: {} } };
      if (action === 'projects') return { status: 200, body: { projects: [project] } };
      if (action === 'project') return { status: 200, body: { project } };
      if (action === 'updateProject') {
        const { id, op, ...fields } = body;
        window.saves.push(fields);
        for (const [k, v] of Object.entries(fields)) { if (v) project[k] = v; else delete project[k]; }
        return { status: 200, body: { project } };
      }
      if (action === 'events' && body.only) return { status: 200, body: { events: HISTORY.filter((e) => body.only.includes(e.conversation)), cursor: 8 } };
      return new Promise(() => {});
    } };
  }, { list, project, HISTORY });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  await page.getByTitle("Open this project's page").click({ timeout: 15000 });
  const picker = page.locator('[data-slot="project-page"] [data-slot="project-icon-picker"]');
  await picker.waitFor();
  assert.equal(await picker.locator('svg').getAttribute('data-icon'), 'folder', 'no icon picked: the folder');

  await picker.click();
  await page.getByRole('group', { name: 'Icon' }).getByRole('button', { name: 'rocket', exact: true }).click();
  await page.getByRole('group', { name: 'Colour' }).getByRole('button', { name: 'violet', exact: true }).click();
  await page.waitForFunction(() => window.saves.length === 2);
  assert.deepEqual(await page.evaluate(() => window.saves), [{ icon: 'rocket' }, { color: 'violet' }], 'each pick saved at once, on its own');
  await page.waitForFunction(() => document.querySelector('[data-slot="project-icon-picker"] svg')?.getAttribute('data-icon') === 'rocket');
  assert.match(await picker.locator('svg').getAttribute('class'), /text-violet-500/);
  assert.equal(await page.getByRole('group', { name: 'Icon' }).getByRole('button', { name: 'rocket', exact: true }).getAttribute('aria-pressed'), 'true');
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT project-icon-picker ' + (await page.screenshot()).toString('base64'));
  await page.keyboard.press('Escape');

  // The switcher's list draws the picked icon in the picked colour, and so does its button once the project is chosen.
  const trigger = page.locator('[data-slot="project-switcher-trigger"]');
  await trigger.click();
  const item = page.locator('[data-slot="project-switcher-popover"]').getByRole('option', { name: 'Garden' });
  await item.locator('svg[data-icon="rocket"]').waitFor();
  assert.match(await item.locator('svg[data-icon="rocket"]').getAttribute('class'), /text-violet-500/);
  await item.click();
  assert.match(await trigger.locator('svg[data-icon="rocket"]').getAttribute('class'), /text-violet-500/);

  // The project's chat row and the top-left title draw it before the project name, at the name's own size.
  const row = page.locator('[data-slot="sidebar-thread"]', { hasText: 'Deploy check' }).locator('[data-slot="thread-project"]');
  const title = page.getByTitle("Open this project's page");
  for (const [place, at] of [['row', row], ['title', title]]) {
    const icon = at.locator('svg[data-icon="rocket"]');
    await icon.waitFor();
    assert.match(await icon.getAttribute('class'), /text-violet-500/, place);
    const [size, font] = await icon.evaluate((el) => [el.getBoundingClientRect().height, parseFloat(getComputedStyle(el.parentElement).fontSize)]);
    assert.ok(Math.abs(size - font) <= 1, `${place}: icon ${size}px, text ${font}px`);
    assert.equal(await at.evaluate((el) => el.textContent.trim()), 'Garden', `${place}: the name follows the icon`);
  }
  for (const dark of [false, true]) {
    await page.evaluate((d) => document.documentElement.classList.toggle('dark', d), dark);
    await page.waitForTimeout(500); // the theme's colour fade
    if (!process.env.GITHUB_ACTIONS) console.log(`P9_SHOT project-icon-row-title-${dark ? 'dark' : 'light'} ` + (await page.screenshot({ clip: { x: 0, y: 0, width: 900, height: 900 } })).toString('base64'));
  }
  assert.deepEqual(errors, []);
});
