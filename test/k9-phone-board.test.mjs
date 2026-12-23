import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { remoteDaemon, root } from './helpers.mjs';
import { phoneNext } from './phone-c16-helpers.mjs';

// Bento on a phone's /next: the Bento tab shows the desktop's widget board, and it does what the desktop's does (a button
// runs, Allow allows, a Waiting card is answered).
const node = process.execPath;
const print = (value) => [node, '-e', `process.stdout.write(${JSON.stringify(JSON.stringify(value))})`];
let wsDir = null, vaultDir = null;
async function setup(paths) {
  const ws = wsDir = paths.workspace; vaultDir = path.join(paths.directory, 'vault');
  for (const dir of ['hub', 'projects', '_waiting']) await mkdir(path.join(ws, dir), { recursive: true });
  await writeFile(path.join(ws, 'hub/registry.json'), JSON.stringify({ scripts: [
    { id: 'count', title: 'Count', cmd: print({ type: 'stat', value: 12, label: 'Inbox', unit: 'notes' }) },
    { id: 'hello', title: 'Say hello', section: 'home', cmd: print('hello') },
    { id: 'fresh', title: 'Fresh', cmd: print('fresh') },
  ], apps: [], pages: [] }));
  await writeFile(path.join(ws, 'projects/AGENTS.md'), '# Projects\n');
  await writeFile(path.join(ws, '_waiting/pick-a-color.md'), '# Pick a color\n\nUse the blue one unless it clashes.\n\nQ. Which one?\n\nA.\n');
  // a second project, so the Waiting tile draws its sort buttons
  await writeFile(path.join(ws, '_waiting/plan-the-trip.md'), '# Plan the trip\n\nQ. Train or car?\n\nA.\n');
  await mkdir(path.join(paths.directory, 'vault/inbox'), { recursive: true });
  await writeFile(path.join(ws, 'hub/space.json'), JSON.stringify({ sections: [{ id: 'home', title: 'Home', text: 'Tiles and buttons.', quick_note: { root: 'vault', path: 'inbox' }, links: [{ id: 'docs', title: 'Docs', url: 'https://example.test/docs' }],
    data: [{ id: 'tile-count', title: 'Count', script: 'count' }, { id: 'tile-new', title: 'New', script: 'fresh' }] },
    { id: 'waits', title: 'Waiting', widget: 'waiting' }] }));
  await writeFile(path.join(paths.directory, 'settings.json'),
    JSON.stringify({ registry: 'hub/registry.json', primary: 'projects/AGENTS.md', waiting: '_waiting', space: 'hub/space.json', notes_roots: { vault: path.join(paths.directory, 'vault') } }));
  // The fake adapter: Save and start a chat starts a Claude chat, and this machine need not have claude installed.
  return { args: ['--settings', path.join(paths.directory, 'settings.json'), '--acp-override', path.join(root, 'test/fake-acp-agent.mjs')] };
}
test('Bento on a phone\'s /next: the widget board draws after Try again and writes (Allow, run, a link, an answer, a quick note, a picked layout)', { timeout: 150000 }, async (t) => {
  const server = await remoteDaemon(t, { setup });
  assert.equal((await server.desk('/mission/data/allow', 'POST', { id: 'tile-count' })).status, 200);
  const { page } = await phoneNext(t, server);
  const writes = [];
  page.on('request', (r) => { if (r.method() !== 'GET' && /^\/(mission|scripts|apps|pages)\b/.test(new URL(r.url()).pathname)) writes.push(r.method() + ' ' + new URL(r.url()).pathname); });
  const tab = (name) => page.locator('[data-slot="phone-nav"]').getByRole('button', { name, exact: true });
  const board = page.locator('[data-slot="phone-bento"]');

  // P9 not answering at first: the board says so and offers Try again, which draws it once P9 answers.
  let down = true;
  await page.route((u) => u.pathname === '/mission', (r) => (down ? r.fulfill({ status: 503, contentType: 'application/json', body: '{"error":"down"}' }) : r.continue()));
  await tab('Bento').click();
  await board.locator('[data-k9="retry"]').waitFor({ timeout: 20000 });
  down = false;
  await board.locator('[data-k9="retry"]').click();
  await board.locator('.k9-root .grid-stack-item').first().waitFor({ timeout: 20000 });
  await page.waitForFunction(() => /12/.test(document.querySelector('[data-slot="phone-bento"]')?.innerText ?? ''), null, { timeout: 20000 });
  const text = await board.innerText();
  assert.match(text, /waiting/, 'Waiting on you is on the board');
  assert.doesNotMatch(text, /Nothing (waiting|in P9's waiting folder)/, 'with its items, not the empty line');
  assert.match(text, /Say hello/, 'the space\'s section and its button are on the board');
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT k9-phone-board ' + (await page.screenshot({ type: 'png', fullPage: true })).toString('base64'));
  // The desktop's tools are here: Edit layout, and a tile waiting for its OK has Allow.
  assert.equal(await board.locator('[data-k9="edit"]').count(), 1, 'Edit layout is on the bar');
  assert.doesNotMatch(text, /Read-only here|Allow it on the desktop/, 'nothing says to go to the desktop');
  // Allow: the tile's OK goes to P9, and the tile then shows its answer.
  await board.locator('[data-k9-allow]').first().click();
  await board.locator('[data-k9-allow]').waitFor({ state: 'detached', timeout: 20000 });
  // A section's button runs its script.
  const run = board.locator('[data-k9="run"]').first();
  assert.equal(await run.isDisabled(), false, 'a section button can be pressed');
  await run.click();
  // A web link on the board opens.
  await page.context().route('https://example.test/**', (r) => r.fulfill({ contentType: 'text/html', body: 'docs' }));
  const popup = page.waitForEvent('popup');
  await board.locator('a.k9-link').first().click();
  await (await popup).waitForURL(/example\.test\/docs/);
  assert.doesNotMatch(await board.textContent(), /That link did not open/, 'the link opened');
  // Waiting's panel answers a card: Save and start a chat writes the answer into its file and closes the panel.
  await board.locator('[data-k9w="open"]').first().click();
  const ans = board.locator('.k9-side [data-q="pick-a-color.md"] textarea');
  await ans.waitFor({ timeout: 10000 });
  await board.locator('.k9-side').evaluate((e) => Promise.all(e.getAnimations().map((a) => a.finished)));
  assert.notEqual(await board.locator('.k9-side').evaluate((e) => getComputedStyle(e).backgroundColor), 'rgba(0, 0, 0, 0)', 'the panel has a card colour behind it');
  await ans.fill('The blue one.');
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT k9-phone-waiting ' + (await page.screenshot({ type: 'png' })).toString('base64'));
  await board.locator('.k9-side [data-k9w="savechat"]').click();
  await board.locator('.k9-side').waitFor({ state: 'detached', timeout: 15000 });
  assert.match(await readFile(path.join(wsDir, '_waiting/pick-a-color.md'), 'utf8'), /A\. The blue one\./, 'the answer is in the file');
  await board.getByText('Saved 1 answer for pick · started a Claude chat.').waitFor({ timeout: 15000 }); // Save and start a chat, as on the desktop
  // Leave Bento and come back: the board draws again.
  const away = async () => { await tab('Chat').click(); await tab('Bento').click(); };
  await away();
  await board.locator('.grid-stack-item').first().waitFor({ timeout: 10000 });
  assert.match(await board.innerText(), /Say hello/, 'the board is drawn again after coming back');
  // A section's Quick note saves a new note in its folder.
  await page.locator('#k9-qn-home-t').fill('From the phone');
  await page.locator('#k9-qn-home-b').fill('Written on Bento.');
  await board.getByRole('button', { name: 'Save to inbox' }).click();
  await board.getByText('Saved inbox/From the phone.md.').waitFor({ timeout: 15000 });
  assert.match(await readFile(path.join(vaultDir, 'inbox/From the phone.md'), 'utf8'), /Written on Bento\./, 'the note is in the folder');
  for (const w of ['POST /mission/data/allow', 'POST /scripts/hello/run', 'POST /mission/answer', 'POST /mission/notes/create']) assert.ok(writes.includes(w), w + ' went to P9');

  // A layout picked on the phone stays picked when the overview changes (a new waiting item redraws the board). The desktop gives the board a second layout first.
  const twoLayouts = { active: 'Main', layouts: ['Main', 'Wide'].map((name) => ({ name, items: {}, hidden: [], sections: [] })) };
  assert.equal((await server.desk('/mission/board', 'POST', { space: null, board: twoLayouts, confirm: true })).status, 200);
  const wide = board.locator('[data-k9="switch"]', { hasText: 'Wide' });
  await away(); await wide.waitFor({ timeout: 20000 });
  await wide.click();
  await page.waitForFunction(() => document.querySelector('[data-slot="phone-bento"] [data-k9="switch"][aria-pressed="true"]')?.textContent === 'Wide', null, { timeout: 10000 });
  await writeFile(path.join(wsDir, '_waiting/zebra-crossing.md'), '# Zebra crossing\n\nQ. Yes or no?\n\nA.\n');
  await away();
  await page.waitForFunction(() => /zebra/.test(document.querySelector('[data-slot="phone-bento"]')?.innerText ?? ''), null, { timeout: 20000 });
  assert.equal(await board.locator('[data-k9="switch"][aria-pressed="true"]').textContent(), 'Wide', 'the layout picked on the phone survives the redraw');
  console.log('PASS Bento on a phone\'s /next: board draws after Try again and writes (Allow, run, answer, note, layout)');
});

// The built-in community widgets load as chunks of their own when the board starts. One that does not load (P9's daemon
// rebuilt under an open page, a dropped connection) leaves Try again, which draws the board once it loads.
test('Bento on a phone\'s /next: a built-in widget chunk that does not load offers Try again and Reload, and Try again draws the board', { timeout: 120000 }, async (t) => {
  const server = await remoteDaemon(t, { setup });
  const { page } = await phoneNext(t, server);
  const board = page.locator('[data-slot="phone-bento"]'), tab = (name) => page.locator('[data-slot="phone-nav"]').getByRole('button', { name, exact: true });
  let down = true, refused = 0;
  // The build names each widget file's chunk after it (card.<hash>.js, widget.<hash>.js); refused counts that it matched.
  await page.route((u) => /\/(card|widget)\b[^/]*\.js$/.test(u.pathname), (r) => (down ? (refused++, r.fulfill({ status: 503, body: '' })) : r.continue()));
  await tab('Bento').click();
  await board.locator(':is([data-k9="retry"], .grid-stack-item)').or(board.getByText('did not start')).first().waitFor({ timeout: 20000 });
  assert.ok(refused > 0, 'a widget chunk was asked for and refused');
  assert.doesNotMatch(await board.innerText(), /did not start/, 'not the dead end');
  assert.equal(await board.locator('[data-k9="retry"]').count(), 1, 'Try again is offered');
  // Reload beside it (Safari may keep the failed module, so Try again would keep failing): the page loads again.
  await Promise.all([page.waitForEvent('load'), board.locator('[data-k9="reload"]').click()]);
  await tab('Bento').click();
  await board.locator('[data-k9="retry"]').waitFor({ timeout: 20000 });
  down = false;
  await board.locator('[data-k9="retry"]').click();
  await board.locator('.k9-root .grid-stack-item').first().waitFor({ timeout: 20000 });
});
