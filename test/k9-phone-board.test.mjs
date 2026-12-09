import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { mkdir, writeFile } from 'node:fs/promises';
import { remoteDaemon } from './helpers.mjs';
import { phone } from './phone-c16-helpers.mjs';

// Bento on the phone: with Bento turned on in the phone's Settings, Mission shows the desktop's widget board, read-only
// (no Edit layout, no Omakase, no tile menu, nothing written); off, Mission is the phone's own list and none of the board loads.
const node = process.execPath;
const print = (value) => [node, '-e', `process.stdout.write(${JSON.stringify(JSON.stringify(value))})`];
async function setup(paths) {
  const ws = paths.workspace;
  for (const dir of ['hub', 'projects', '_waiting']) await mkdir(path.join(ws, dir), { recursive: true });
  await writeFile(path.join(ws, 'hub/registry.json'), JSON.stringify({ scripts: [
    { id: 'count', title: 'Count', cmd: print({ type: 'stat', value: 12, label: 'Inbox', unit: 'notes' }) },
    { id: 'hello', title: 'Say hello', section: 'home', cmd: print('hello') },
  ], apps: [], pages: [] }));
  await writeFile(path.join(ws, 'projects/AGENTS.md'), '# Projects\n');
  await writeFile(path.join(ws, '_waiting/pick-a-color.md'), '# Pick a color\n\nUse the blue one unless it clashes.\n\nQ. Which one?\n\nA.\n');
  await writeFile(path.join(ws, 'hub/space.json'), JSON.stringify({ sections: [{ id: 'home', title: 'Home', text: 'Tiles and buttons.',
    data: [{ id: 'tile-count', title: 'Count', script: 'count' }] },
    { id: 'waits', title: 'Waiting', widget: 'waiting' }] }));
  await writeFile(path.join(paths.directory, 'settings.json'),
    JSON.stringify({ registry: 'hub/registry.json', primary: 'projects/AGENTS.md', waiting: '_waiting', space: 'hub/space.json' }));
  return { args: ['--settings', path.join(paths.directory, 'settings.json')] };
}
const setBento = async (page, on) => {
  await page.click('[data-nav="chat"]'); await page.click('#setBtn');
  await page.locator('#setBento').waitFor({ timeout: 15000 });
  if ((await page.locator('#setBento').isChecked()) !== on) await page.locator('#setBento').click();
  await page.keyboard.press('Escape');
  await page.click('[data-nav="mission"]');
};

test('Bento on the phone: Mission shows the widget board read-only when Bento is on, the phone list when off', { timeout: 150000 }, async (t) => {
  const server = await remoteDaemon(t, { setup });
  assert.equal((await server.desk('/mission/data/allow', 'POST', { id: 'tile-count' })).status, 200);
  const { page } = await phone(t, server);
  const writes = [];
  page.on('request', (r) => { if (r.method() !== 'GET' && /^\/(mission|scripts|apps|pages)\b/.test(new URL(r.url()).pathname)) writes.push(r.method() + ' ' + new URL(r.url()).pathname); });

  // Off by default: the phone's own Mission list, and nothing of the board.
  await page.click('[data-nav="mission"]');
  await page.waitForSelector('#mission .tile[data-open="queue"]', { timeout: 15000 });
  assert.equal(await page.locator('#missionBoard, .k9-root').count(), 0, 'Bento off: no board on the page');

  // On: the board, with the space's tiles, drawn from the same overview the desktop reads.
  await setBento(page, true);
  await page.locator('#missionBoard .k9-root .grid-stack-item').first().waitFor({ timeout: 20000 });
  await page.waitForFunction(() => /12/.test(document.querySelector('#missionBoard')?.innerText ?? ''), null, { timeout: 20000 });
  assert.equal(await page.locator('#mission').isHidden(), true, 'the phone list steps aside for the board');
  const text = await page.locator('#missionBoard').innerText();
  assert.match(text, /1 waiting/, 'Waiting on you is on the board');
  assert.match(text, /Say hello/, 'the space\'s section and its button are on the board');
  const png = await page.screenshot({ type: 'png', fullPage: true });
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT k9-phone-board ' + png.toString('base64'));
  // Read-only: no Edit layout, no Omakase, and a long press opens no tile menu.
  assert.equal(await page.locator('#missionBoard [data-k9="edit"], #missionBoard [data-k9="omakase"]').count(), 0, 'no Edit layout or Omakase');
  const tile = page.locator('#missionBoard .grid-stack-item').first();
  await tile.click({ button: 'right' });
  assert.equal(await page.locator('.k9-menu:not([hidden]), [role="menu"]:not([hidden])').count(), 0, 'no tile menu');
  // The tile menu and Allow are not drawn here; a section's script button is shown but does not run it.
  assert.equal(await page.locator('#missionBoard [data-k9="menu"]:visible, #missionBoard [data-k9="allow"]:visible').count(), 0, 'no tile menu or Allow button shown');
  const run = page.locator('#missionBoard [data-k9="run"]').first();
  assert.equal(await run.evaluate((b) => getComputedStyle(b).pointerEvents), 'none', 'a section button is shown dimmed and does not take a tap');
  await run.click({ force: true });
  await page.waitForTimeout(1500);
  assert.deepEqual(writes, [], 'the read-only board wrote nothing');

  // Off again: the board ends and the phone's list is back.
  await setBento(page, false);
  await page.waitForSelector('#mission .tile[data-open="queue"]', { timeout: 15000 });
  assert.equal(await page.locator('#missionBoard, .k9-root').count(), 0, 'Bento off: the board is gone');
  console.log('PASS Bento on the phone: board read-only when on, phone list when off, no writes');
});
