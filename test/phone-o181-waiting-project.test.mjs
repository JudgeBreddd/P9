import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { mkdir, writeFile, readFile } from 'node:fs/promises';
import { remoteDaemon } from './helpers.mjs';
import { phoneNext } from './phone-c16-helpers.mjs';

// O181: the line under each waiting row in a phone's /next review list shows the project a waiting item came from, not the waiting
// file's own name. A waiting item says its project with a "**Project:** <name>" line in the file; one that does
// not say it shows only its age, never a file slug.
const shots = process.env.P9_SCREENSHOTS || '/tmp';
const shot = async (page, name) => { const png = await page.screenshot({ type: 'png', path: shots + '/' + name + '.png' }); if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT ' + name + ' ' + png.toString('base64')); };
let wsDir;
async function setup(paths) {
  const ws = wsDir = paths.workspace;
  for (const dir of ['hub', 'projects', '_waiting']) await mkdir(path.join(ws, dir), { recursive: true });
  await writeFile(path.join(ws, 'hub/registry.json'), JSON.stringify({ scripts: [], apps: [], pages: [] }));
  await writeFile(path.join(ws, 'projects/AGENTS.md'), '# Projects\n');
  // Two waiting items: one names its project in the file, one does not.
  await writeFile(path.join(ws, '_waiting/example-project-fix.md'),
    '# Fix the example bug?\n\n**Project:** Example Project\n\nThe report names the step; the fix lands it.\n\nQ. Round to halves?\n\nA.\n');
  await writeFile(path.join(ws, '_waiting/pick-a-color.md'),
    '# Pick a color\n\nUse the **blue** one unless it clashes.\n\nQ. Which one?\n\nA.\n');
  await writeFile(path.join(paths.directory, 'settings.json'),
    JSON.stringify({ registry: 'hub/registry.json', primary: 'projects/AGENTS.md', waiting: '_waiting' }));
  return { args: ['--settings', path.join(paths.directory, 'settings.json')] };
}
const openWaiting = async (page) => {
  await page.locator('[data-slot="bell"]').click();
  // Both items in one row: "2 items need you" when new, "2 items in _waiting/" once seen at the first read.
  const row = page.locator('[data-slot="center-waiting"]').first();
  await row.waitFor({ timeout: 30000 }).catch(async (e) => { console.log('O181 center: ' + await page.locator('[data-slot="notification-center"]').innerText().catch(() => '(none)')); throw e; });
  await row.click();
  await page.locator('[data-slot="review-window"] [data-slot="review-row"]').nth(1).waitFor({ timeout: 15000 });
};

test('O181: a waiting item that names its project shows the project under its title; one that does not shows no file slug', { timeout: 120000 }, async (t) => {
  const server = await remoteDaemon(t, { setup });
  const { page, session } = await phoneNext(t, server);
  await openWaiting(page);
  // Read everything first, so the wrong line is in the log either way.
  const mission = await server.remote('/mission', { session });
  const lineOf = (title) => page.locator('[data-slot="review-row"]', { hasText: title }).locator('span').nth(1).innerText();
  const withProject = await lineOf('Fix the example bug?');
  const withoutProject = await lineOf('Pick a color');
  const items = Object.fromEntries((mission.body.queue ?? []).map((item) => [item.name, item]));
  console.log('O181 lines: ' + JSON.stringify({ withProject, withoutProject, project: items['example-project-fix.md']?.project }));
  // The server sends the project the file says, not the file's own name.
  assert.equal(mission.status, 200);
  assert.equal(items['example-project-fix.md'].project, 'Example Project', 'the server reads the project from the file');
  assert.equal(items['pick-a-color.md'].project, '', 'an item with no project line has no project');
  assert.equal(items['example-project-fix.md'].title, 'Fix the example bug?', 'the title still comes from the file');
  assert.match(withProject, /Example Project/, 'the project shows under the title');
  assert.doesNotMatch(withProject, /example-project-fix/, 'the waiting file\'s own name is gone from the line');
  assert.match(withProject, /\bd\b|\bh\b|min/, 'the age still shows');
  assert.doesNotMatch(withoutProject, /pick-a-color/, 'an item with no project shows no file slug');
  await shot(page, 'phone-o181-waiting-project');
  // The phone answers too, through the daemon's phone route (CSRF token, operation ID), and the answer lands in the file.
  await page.locator('[data-slot="review-row"]', { hasText: 'Pick a color' }).click();
  await page.locator('[data-slot="review-answer"]').fill('the blue one');
  await page.locator('[data-slot="review-save"]').click();
  await page.locator('[data-slot="toast"]', { hasText: 'Answer saved to _waiting/pick-a-color.md' }).waitFor({ timeout: 15000 });
  assert.match(await readFile(path.join(wsDir, '_waiting/pick-a-color.md'), 'utf8'), /the blue one/, 'the answer is in the waiting file');
  console.log('PASS O181: waiting rows show the project from the file, no file slug');
});
