import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { mkdir, writeFile } from 'node:fs/promises';
import { remoteDaemon } from './helpers.mjs';
import { phone } from './phone-c16-helpers.mjs';

// Bento on the phone: with Bento turned on in the phone's Settings, Mission shows the desktop's widget board, read-only
// (no Edit layout, no Build with an agent, no tile menu, nothing written); off, Mission is the phone's own list and none of the board loads.
const node = process.execPath;
const print = (value) => [node, '-e', `process.stdout.write(${JSON.stringify(JSON.stringify(value))})`];
let wsDir = null;
async function setup(paths) {
  const ws = wsDir = paths.workspace;
  for (const dir of ['hub', 'projects', '_waiting']) await mkdir(path.join(ws, dir), { recursive: true });
  await writeFile(path.join(ws, 'hub/registry.json'), JSON.stringify({ scripts: [
    { id: 'count', title: 'Count', cmd: print({ type: 'stat', value: 12, label: 'Inbox', unit: 'notes' }) },
    { id: 'hello', title: 'Say hello', section: 'home', cmd: print('hello') },
    { id: 'fresh', title: 'Fresh', cmd: print('fresh') },
  ], apps: [], pages: [] }));
  await writeFile(path.join(ws, 'projects/AGENTS.md'), '# Projects\n');
  await writeFile(path.join(ws, '_waiting/pick-a-color.md'), '# Pick a color\n\nUse the blue one unless it clashes.\n\nQ. Which one?\n\nA.\n');
  // a second project, so the Waiting tile draws its sort buttons: they only reorder the screen, so read-only keeps them
  await writeFile(path.join(ws, '_waiting/plan-the-trip.md'), '# Plan the trip\n\nQ. Train or car?\n\nA.\n');
  await writeFile(path.join(ws, 'hub/space.json'), JSON.stringify({ sections: [{ id: 'home', title: 'Home', text: 'Tiles and buttons.', links: [{ id: 'docs', title: 'Docs', url: 'https://example.test/docs' }],
    data: [{ id: 'tile-count', title: 'Count', script: 'count' }, { id: 'tile-new', title: 'New', script: 'fresh' }] },
    { id: 'waits', title: 'Waiting', widget: 'waiting' }] }));
  await writeFile(path.join(paths.directory, 'settings.json'),
    JSON.stringify({ registry: 'hub/registry.json', primary: 'projects/AGENTS.md', waiting: '_waiting', space: 'hub/space.json' }));
  return { args: ['--settings', path.join(paths.directory, 'settings.json')] };
}
const setBento = async (page, on) => {
  await page.click('[data-nav="chat"]'); await page.click('#setBtn');
  await page.locator('#setBento').waitFor({ timeout: 15000 });
  if ((await page.locator('#setBento').isChecked()) !== on) await page.locator('#setBento').click();
  // Bento on renames Mission's Settings heading too, right away
  await page.locator('#phoneSettings h2', { hasText: on ? 'Bento files' : 'Mission Control files' }).waitFor({ timeout: 10000 });
  assert.equal(await page.locator('#setBento + span .muted').textContent(), (on ? 'Bento' : 'Mission') + ' shows the widget board, read-only. Kept on this phone.', 'the switch\'s help names Mission as the tab does');
  await page.keyboard.press('Escape');
  await page.click('[data-nav="mission"]');
};

// Mission's tab and top bar, as the phone shows them
const names = (page) => page.evaluate(() => [document.querySelector('[data-nav="mission"]').textContent.trim(), document.querySelector('[data-bar="mission"] h1').textContent]);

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
  assert.deepEqual(await names(page), ['Mission', 'Mission'], 'Bento off: the tab and top bar say Mission');

  // On, with P9 not answering at first: the board says so and offers Try again, which draws it once P9 answers.
  let down = true;
  await page.route((u) => u.pathname === '/mission', (r) => (down ? r.fulfill({ status: 503, contentType: 'application/json', body: '{"error":"down"}' }) : r.continue()));
  await setBento(page, true);
  await page.locator('#missionBoard [data-k9="retry"]').waitFor({ timeout: 20000 });
  down = false;
  await page.locator('#missionBoard [data-k9="retry"]').click();
  await page.locator('#missionBoard .k9-root .grid-stack-item').first().waitFor({ timeout: 20000 });
  await page.waitForFunction(() => /12/.test(document.querySelector('#missionBoard')?.innerText ?? ''), null, { timeout: 20000 });
  await page.locator('#missionBoard').getByText('Allow it on the desktop.').waitFor({ timeout: 20000 });
  assert.equal(await page.locator('#mission').isHidden(), true, 'the phone list steps aside for the board');
  assert.deepEqual(await names(page), ['Bento', 'Bento'], 'Bento on: the tab and top bar say Bento');
  const text = await page.locator('#missionBoard').innerText();
  assert.match(text, /1 waiting/, 'Waiting on you is on the board');
  assert.match(text, /Say hello/, 'the space\'s section and its button are on the board');
  const png = await page.screenshot({ type: 'png', fullPage: true });
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT k9-phone-board ' + png.toString('base64'));
  // Read-only: no Edit layout, no Build with an agent, and a long press opens no tile menu.
  assert.equal(await page.locator('#missionBoard [data-k9="edit"], #missionBoard [data-k9="omakase"]').count(), 0, 'no Edit layout or Build with an agent');
  const tile = page.locator('#missionBoard .grid-stack-item').first();
  await tile.click({ button: 'right' });
  assert.equal(await page.locator('.k9-menu:not([hidden]), [role="menu"]:not([hidden])').count(), 0, 'no tile menu');
  // The tile menu and Allow are not drawn here; a section's script button is shown but does not run it.
  assert.equal(await page.locator('#missionBoard [data-k9="menu"]:visible, #missionBoard [data-k9="allow"]:visible').count(), 0, 'no tile menu or Allow button shown');
  const run = page.locator('#missionBoard [data-k9="run"]').first();
  assert.equal(await run.isDisabled(), true, 'a section button is shown disabled');
  // Every K9 control left to tap only looks; Allow says where to allow; the bar says where to change things.
  const look = { k9: ['switch', 'fold', 'peek', 'peek-close', 'about', 'retry'], k9w: ['open', 'all', 'record', 'close', 'prev', 'next', 'sort'], k9s: ['folder', 'file-open', 'back'], k9a: ['repo'] };
  const live = await page.locator('#missionBoard :is(button, input, select, textarea):visible:not(:disabled)').evaluateAll((cs) => cs.map((c) => ({ ...c.dataset, tag: c.tagName })));
  assert.deepEqual(live.filter((d) => !Object.entries(look).some(([k, v]) => v.includes(d[k]))), [], 'every control left to use only looks');
  assert.ok(live.length > 0, 'the look controls are still there');
  assert.equal(await page.locator('#missionBoard [data-k9w="sort"]').first().isEnabled(), true, 'Waiting\'s sort only reorders, so it stays');
  assert.match(text, /Allow it on the desktop\./, 'a tile waiting for its OK says where to give it');
  assert.match(text, /Read-only here/, 'the bar says the board is read-only');
  await run.click({ force: true });
  // A web link on the board opens.
  await page.context().route('https://example.test/**', (r) => r.fulfill({ contentType: 'text/html', body: 'docs' }));
  const tab = page.waitForEvent('popup');
  await page.locator('#missionBoard a.k9-link').first().click();
  await (await tab).waitForURL(/example\.test\/docs/);
  assert.doesNotMatch(await page.locator('#missionBoard').textContent(), /That link did not open/, 'the link opened');
  // Waiting's panel shows the question and says where to answer it: no answer box, choice or Save to be refused.
  await page.locator('#missionBoard [data-k9w="open"]').first().click();
  await page.locator('#missionBoard .k9-side').getByText('Answer it on the desktop.').waitFor({ timeout: 10000 });
  assert.equal(await page.locator('#missionBoard .k9-side :is(textarea, [data-k9w="opt"], [data-k9w="dec"], [data-k9w="save"])').count(), 0, 'Waiting panel offers no answer');
  await page.locator('#missionBoard .k9-side').evaluate((e) => Promise.all(e.getAnimations().map((a) => a.finished)));
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT k9-phone-waiting ' + (await page.screenshot({ type: 'png' })).toString('base64'));
  assert.notEqual(await page.locator('#missionBoard .k9-side').evaluate((e) => getComputedStyle(e).backgroundColor), 'rgba(0, 0, 0, 0)', 'the panel has the phone\'s card colour behind it');
  await page.locator('#missionBoard .k9-side [data-k9w="close"]').click();
  await page.locator('#missionBoard .k9-side').waitFor({ state: 'detached', timeout: 10000 });
  // Leave Mission and come back: the tiles are still there.
  await page.click('[data-nav="chat"]'); await page.click('[data-nav="mission"]');
  await page.locator('#missionBoard .grid-stack-item').first().waitFor({ timeout: 10000 });
  assert.match(await page.locator('#missionBoard').innerText(), /Say hello/, 'the board is drawn again after coming back');
  await page.waitForTimeout(1500);
  assert.deepEqual(writes, [], 'the read-only board wrote nothing');

  // A layout picked on the phone stays picked when the overview changes (a new waiting item redraws the board), and is
  // never written. The desktop gives the board a second layout first.
  const twoLayouts = { active: 'Main', layouts: ['Main', 'Wide'].map((name) => ({ name, items: {}, hidden: [], sections: [] })) };
  assert.equal((await server.desk('/mission/board', 'POST', { space: null, board: twoLayouts, confirm: true })).status, 200);
  const away = async () => { await page.click('[data-nav="chat"]'); await page.click('[data-nav="mission"]'); };
  const wide = page.locator('#missionBoard [data-k9="switch"]', { hasText: 'Wide' });
  await away(); await wide.waitFor({ timeout: 20000 });
  await wide.click();
  await page.waitForFunction(() => document.querySelector('#missionBoard [data-k9="switch"][aria-pressed="true"]')?.textContent === 'Wide', null, { timeout: 10000 });
  await writeFile(path.join(wsDir, '_waiting/zebra-crossing.md'), '# Zebra crossing\n\nQ. Yes or no?\n\nA.\n');
  await away();
  await page.waitForFunction(() => /zebra/.test(document.querySelector('#missionBoard')?.innerText ?? ''), null, { timeout: 20000 });
  assert.equal(await page.locator('#missionBoard [data-k9="switch"][aria-pressed="true"]').textContent(), 'Wide', 'the layout picked on the phone survives the redraw');
  await page.waitForTimeout(1500);
  assert.deepEqual(writes, [], 'the pick wrote nothing');

  // Off again: the board ends and the phone's list is back.
  await setBento(page, false);
  await page.waitForSelector('#mission .tile[data-open="queue"]', { timeout: 15000 });
  assert.equal(await page.locator('#missionBoard, .k9-root').count(), 0, 'Bento off: the board is gone');
  assert.deepEqual(await names(page), ['Mission', 'Mission'], 'Bento off again: Mission is back in the tab and top bar');
  // Switching Bento renames the files heading in place, so a file row's refusal that arrives after the switch is kept.
  await page.click('[data-nav="chat"]'); await page.click('#setBtn');
  const row = page.locator('#phoneSettings [data-mission="waiting"]');
  await page.route('**/setup/settings', async (r) => { await new Promise((done) => setTimeout(done, 500)); await r.continue(); });
  await row.fill('../b'); await row.blur(); await page.locator('#setBento').click();
  await page.locator('#missionFilesHead', { hasText: 'Bento files' }).waitFor({ timeout: 10000 });
  await page.locator('#phoneSettings [data-mission-err]', { hasText: 'Not saved' }).waitFor({ timeout: 10000 });
  assert.equal(await row.inputValue(), '../b', 'the typed path stays');
  await page.unroute('**/setup/settings');
  // First load with Bento already on: the tab and top bar say Bento before anything is switched.
  await page.reload(); await page.locator('[data-nav="mission"]').waitFor();
  assert.deepEqual(await names(page), ['Bento', 'Bento'], 'first load with Bento on: the tab and top bar say Bento');
  console.log('PASS Bento on the phone: board read-only when on, phone list when off, no writes');
});

// The built-in community widgets load as chunks of their own when the board starts. One that does not load (P9's daemon
// rebuilt under an open page, a dropped connection) leaves Try again, which draws the board once it loads.
test('Bento: a built-in widget chunk that does not load offers Try again, then Reload, which draws the board', { timeout: 120000 }, async (t) => {
  const server = await remoteDaemon(t, { setup });
  const { page } = await phone(t, server);
  let down = true, refused = 0;
  // The build names each widget file's chunk after it (card.<hash>.js, widget.<hash>.js); refused counts that it matched.
  await page.route((u) => /\/_astro\/(card|widget)\b[^/]*\.js$/.test(u.pathname), (r) => (down ? (refused++, r.fulfill({ status: 503, body: '' })) : r.continue()));
  await setBento(page, true);
  await page.locator('#missionBoard :is([data-k9="retry"], .grid-stack-item), #missionBoard:has-text("did not start")').first().waitFor({ timeout: 20000 });
  assert.ok(refused > 0, 'a widget chunk was asked for and refused');
  assert.doesNotMatch(await page.locator('#missionBoard').innerText(), /did not start/, 'not the dead end');
  assert.equal(await page.locator('#missionBoard [data-k9="retry"]').count(), 1, 'Try again is offered');
  // Try again that fails too offers Reload (Safari may keep the failed module, so the same import would keep failing).
  await page.locator('#missionBoard [data-k9="retry"]').click();
  await page.locator('#missionBoard [data-k9="reload"]').waitFor({ timeout: 20000 });
  assert.match(await page.locator('#missionBoard').innerText(), /Reload the page/, 'says to reload');
  down = false;
  await Promise.all([page.waitForEvent('load'), page.locator('#missionBoard [data-k9="reload"]').click()]);
  await page.click('[data-nav="mission"]');
  await page.locator('#missionBoard .k9-root .grid-stack-item').first().waitFor({ timeout: 20000 });
});
