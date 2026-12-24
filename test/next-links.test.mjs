// Chats linked with @ (links.mjs) in /next, on a real daemon: the @ list over the box, the name in its provider's colour in the
// box and in the sent message, the row of linked chats under the box, and a phone's short form of it.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { mkdir, writeFile } from 'node:fs/promises';
import { remoteDaemon, passkeyDevice, enrollDevice, root } from './helpers.mjs';
import { openDist } from './next-live-shared.mjs';
import { chatRoutes } from '../apps/desktop/chat-routes.mjs';
import { atMatch } from '../apps/web/src/next/at-match.mjs';
import { nameParts, namesIn } from '../apps/web/src/next/at-names.mjs';

async function setup(paths) {
  await mkdir(path.join(paths.workspace, 'hub'), { recursive: true });
  await writeFile(path.join(paths.workspace, 'hub', 'registry.json'), JSON.stringify({ scripts: [], apps: [], pages: [] }));
  await writeFile(path.join(paths.directory, 'settings.json'), JSON.stringify({ registry: 'hub/registry.json', hub: 'hub', server_host: 'test-server' }));
  return { args: ['--settings', path.join(paths.directory, 'settings.json'), '--acp-override', path.join(root, 'test/fake-acp-agent.mjs')] };
}

test('@names: a picked title is found where it stands as a word, the longest first', () => {
  const plan = { title: 'Plan' }, review = { title: 'Plan review' }, odd = { title: 'a.b (c)' };
  assert.deepEqual(nameParts('ask @Plan review, then @Plan.', [plan, review]), ['ask ', review, ', then ', plan, '.']);
  assert.deepEqual(namesIn('mail me@Plan or @Planner or @@Plan', [plan]), []);
  assert.deepEqual(namesIn('see @a.b (c)!', [odd]), [odd]);
  assert.deepEqual(nameParts('no names', [plan]), ['no names']);
  assert.deepEqual(nameParts('', [plan]), []);
  // One picked and erased does not link by standing at the front of a longer title; two of one title count as often as it stands there.
  assert.deepEqual(namesIn('see @Plan review', [plan, review]), [review]);
  assert.deepEqual(namesIn('see @Plan review and @Plan', [plan, review]), [plan, review]);
  const older = { title: 'Plan', id: 'a' }, newer = { title: 'Plan', id: 'b' };
  assert.deepEqual(namesIn('see @Plan', [older, newer]), [newer]);
  assert.deepEqual(namesIn('see @Plan and @Plan', [older, newer]), [older, newer]);
  assert.deepEqual(['fix', 'SRC', 'rc', 'lay', '', 'x'].map((w) => atMatch('Fix src layout', w)), [2, 1, 0, 1, 2, 0]);
});

test('/next: @ lists chats, a pick is coloured and links on send, the row under the box opens and unlinks, a reload keeps a picked name, a phone gets the short row', { timeout: 240000 }, async (t) => {
  const daemon = await remoteDaemon(t, { setup });
  const routes = chatRoutes(['claude', 'codex']);
  const project = async (name) => (await daemon.desk('/projects', 'POST', { name, work: { kind: 'p9' } })).body.project.id;
  const garden = await project('Garden'), shop = await project('Shop');
  const chat = async (title, provider, home) => (await daemon.desk('/chat', 'POST', { provider, title, project: home })).body.conversation;
  const ids = {};
  for (const [title, provider, home] of [['Seed order', 'claude', shop], ['Greenhouse sensors', 'codex', garden], ['Watering plan', 'claude', garden], ['Plant labels', 'codex', shop], ['Compost notes', 'claude', garden], ['Capcom', 'claude', garden], ['Garden layout', 'claude', garden]]) ids[title] = await chat(title, provider, home);
  await daemon.desk(`/chat/${await chat('Old seeds', 'claude', garden)}/archive`, 'POST', { archived: true });
  const main = ids['Garden layout'];
  assert.equal((await daemon.desk(`/chat/${main}/prompt`, 'POST', { text: 'Draw the beds.' })).status, 202);
  const linksOf = async () => (await daemon.desk('/chat')).body.conversations.find((c) => c.id === main).links ?? [];
  const until = async (check, what) => { for (let i = 0; i < 150; i++) { if (await check()) return; await new Promise((r) => setTimeout(r, 100)); } throw new Error('timed out: ' + what); };
  const send = (action, { op: _op, ...payload } = {}) => {
    if (action === 'machine') return daemon.desk('/machine', payload.name ? 'PUT' : 'GET', payload.name ? payload : undefined);
    const route = Object.hasOwn(routes, action) && routes[action](payload);
    return route ? daemon.desk(route[1], route[0], route[2]) : { status: 404, body: { error: 'unknown-action' } };
  };

  const { server, browser } = await openDist(t);
  const errors = [];
  const shot = async (page, name) => { if (process.env.GITHUB_ACTIONS) return; for (const look of ['light', 'dark']) { await page.evaluate((d) => document.documentElement.classList.toggle('dark', d), look === 'dark'); await page.waitForTimeout(300); await page.waitForFunction(() => !document.getAnimations().some((a) => a instanceof CSSTransition && a.playState === 'running')); console.log(`P9_SHOT ${name}-${look} ` + (await page.screenshot()).toString('base64')); } };
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  page.on('pageerror', (e) => errors.push(e.message));
  await page.exposeFunction('__p9Chat', (action, payload) => send(action, payload));
  await page.addInitScript(() => { localStorage.setItem('p9-welcome-skipped', '1'); window.p9 = { version: '0.2.0', chat: (action, payload) => window.__p9Chat(action, payload) }; });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  const open = async (title) => { await page.locator('[data-slot="sidebar-thread-card"]', { hasText: title }).first().click(); await page.waitForFunction((id) => document.querySelector('[data-slot="thread-scroll"]')?.dataset.threadChat === id, ids[title], { timeout: 15000 }); };
  await page.locator('[data-slot="sidebar-thread-card"]', { hasText: 'Garden layout' }).first().waitFor({ timeout: 30000 });
  await open('Garden layout');
  const box = page.locator('[data-slot="chat-dock"] textarea[aria-label="Message composer"]'), list = page.locator('[data-slot="at-list"]'), row = page.locator('[data-slot="link-row"]');
  assert.equal(await row.count(), 0, 'a row with nothing linked');

  // The list: other chats of any project by title, no archived one, not this one.
  await box.fill('Match this with @');
  await list.waitFor();
  const text = await list.innerText();
  assert.ok(text.includes('Seed order') && text.includes('Shop') && text.includes('Capcom'), text);
  assert.ok(!text.includes('Old seeds') && !text.includes('Garden layout'), text);
  await shot(page, 'at-list');
  await box.press('Escape');
  await list.waitFor({ state: 'detached' });
  await box.fill('Match this with @sens');
  await list.waitFor();
  assert.equal(await list.locator('[data-chat]').count(), 1);
  assert.equal(await list.locator('[aria-current]').count(), 0, 'Enter would send, not take a title that only has the word later');
  await box.press('Tab');
  assert.equal(await box.inputValue(), 'Match this with @Greenhouse sensors ');
  await list.waitFor({ state: 'detached' });

  // Coloured over the box, letter for letter: the overlay is as tall as the words and the name is where the box has it.
  const colour = (at) => at.evaluate((e) => getComputedStyle(e).color);
  const mark = page.locator('[data-slot="composer-marks"] [data-slot="at-name"]');
  assert.equal(await mark.innerText(), '@Greenhouse sensors');
  const codex = await colour(mark);
  const long = 'Match this with @Greenhouse sensors ' + 'and keep the beds where they are now, '.repeat(16);
  await box.fill(long);
  const same = () => page.evaluate(() => { const a = document.querySelector('[data-slot="chat-dock"] textarea'), b = document.querySelector('[data-slot="composer-marks"]'); return [a.clientWidth, a.scrollHeight, a.scrollTop, b.clientWidth, b.scrollHeight, b.scrollTop]; });
  await until(async () => { const [w, h, s, W, H, S] = await same(); return w === W && Math.abs(h - H) <= 1 && Math.abs(s - S) <= 1; }, 'the marks in step with the box: ' + await same());
  await box.fill('Match this with @Greenhouse sensors and keep the beds where they are.');
  await shot(page, 'at-box');

  // A reload gives back the words and the pick.
  await page.waitForTimeout(1500);
  await page.reload();
  await mark.waitFor({ timeout: 30000 });
  assert.deepEqual(await linksOf(), [], 'linked before the send');
  await box.press('Enter');
  await until(async () => (await linksOf()).includes(ids['Greenhouse sensors']), 'linked by the send');
  const sent = page.locator('[data-slot="thread-scroll"] [data-slot="at-name"]', { hasText: '@Greenhouse sensors' });
  await sent.waitFor();
  assert.equal(await colour(sent), codex);
  await row.locator('[data-slot="link"]').waitFor();

  // The pick went with its message: the same name typed by hand is only words.
  await box.fill('More on @Greenhouse sensors here');
  await page.waitForTimeout(300);
  assert.equal(await mark.count(), 0, 'a name typed by hand has the look of a link');

  // Six linked: four names, the newest first, then +2.
  for (const title of ['Seed order', 'Watering plan', 'Plant labels', 'Compost notes', 'Capcom']) {
    await until(async () => (await daemon.desk('/chat')).body.conversations.find((c) => c.id === main).state !== 'turn', 'the turn ends');
    await box.fill((title === 'Seed order' ? '/goal ' : '') + 'And @' + title.slice(0, 5).trim()); await list.waitFor(); await box.press('Enter'); await box.press('Enter');
    await until(async () => (await linksOf()).includes(ids[title]), title + ' linked');
  }
  // Four names already show before the last link reaches the page, so the wait is for the newest name, not for the count.
  await row.locator('> [data-slot="link"]').first().filter({ hasText: '@Capcom' }).waitFor();
  assert.deepEqual(await row.locator('> [data-slot="link"]').allInnerTexts(), ['@Capcom', '@Compost notes', '@Plant labels', '@Watering plan']);
  assert.equal(await row.locator('[data-slot="link-more"]').innerText(), '+2');
  assert.notEqual(await colour(row.getByRole('button', { name: '@Capcom' })), codex);
  assert.equal(await colour(row.getByRole('button', { name: '@Plant labels' })), codex);
  await shot(page, 'link-row');
  await row.getByRole('button', { name: '@Plant labels' }).hover();
  const card = page.locator('[data-slot="thread-peek"]');
  await card.filter({ hasText: 'Shop' }).waitFor({ timeout: 5000 });
  await shot(page, 'link-peek');
  await page.mouse.move(700, 200); await card.waitFor({ state: 'detached' });
  await row.locator('[data-slot="link-more"]').click();
  const rest = page.locator('[data-slot="link-list"]');
  await rest.waitFor();
  assert.deepEqual(await rest.locator('[data-slot="link"]').allInnerTexts(), ['@Seed order', '@Greenhouse sensors']);
  await shot(page, 'link-more');
  await rest.getByRole('button', { name: 'Unlink Seed order' }).click();
  await until(async () => !(await linksOf()).includes(ids['Seed order']), 'unlinked');
  await page.waitForFunction(() => document.querySelector('[data-slot="link-more"]')?.innerText === '+1');
  assert.ok(await page.locator('[data-slot="thread-scroll"] [data-slot="at-name"]', { hasText: '@Seed order' }).count(), 'its name lost its look in the message that linked it');
  await page.keyboard.press('Escape');
  await row.getByRole('button', { name: '@Capcom' }).click();
  await page.waitForFunction((id) => document.querySelector('[data-slot="thread-scroll"]')?.dataset.threadChat === id, ids.Capcom);
  assert.deepEqual(await row.locator('> [data-slot="link"]').allInnerTexts(), ['@Garden layout'], 'the other end shows it too');
  // One removed on the other side goes here without a reload.
  await daemon.desk(`/chat/${ids.Capcom}/unlink`, 'POST', { chat: main });
  await row.waitFor({ state: 'detached', timeout: 10000 });
  await daemon.desk(`/chat/${main}/prompt`, 'POST', { text: '@Capcom', links: [ids.Capcom], when: 'queue' });

  // A phone: the newest and how many more, its list with each x.
  const device = await passkeyDevice(browser, daemon, 'links-' + Math.random().toString(36).slice(2, 7), { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  const session = await enrollDevice(daemon, device);
  await device.context.addCookies([{ name: 'p9s', value: session.token, url: daemon.origin, httpOnly: true, secure: true, sameSite: 'Strict' }]);
  await device.context.addInitScript(() => { Object.defineProperty(navigator, 'onLine', { get: () => true, configurable: true }); });
  const phone = device.page;
  phone.on('pageerror', (e) => errors.push(e.message));
  await phone.goto(daemon.origin + '/next/?chat=' + main);
  await phone.evaluate((csrf) => sessionStorage.setItem('p9-csrf', csrf), session.csrf);
  await phone.reload();
  const short = phone.locator('[data-slot="link-row"]');
  await short.waitFor({ timeout: 30000 });
  assert.equal((await short.innerText()).replace(/\s/g, ''), '@Capcom+4');
  await shot(phone, 'link-row-phone');
  await short.locator('[data-slot="link-more"]').click();
  await phone.locator('[data-slot="link-list"]').waitFor();
  assert.equal(await phone.locator('[data-slot="link-list"] [data-slot="link"]').count(), 5);
  assert.equal(await phone.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, 'wider than the phone');
  await shot(phone, 'link-list-phone');
  await phone.locator('[data-slot="link-list"]').getByRole('button', { name: 'Unlink Watering plan' }).click();
  await until(async () => !(await linksOf()).includes(ids['Watering plan']), 'unlinked on the phone');
  await phone.keyboard.press('Escape');
  const mine = phone.locator('[data-slot="chat-dock"] textarea[aria-label="Message composer"]');
  await mine.fill('Ask @wat'); await phone.locator('[data-slot="at-list"] [data-chat]').first().click();
  assert.equal(await mine.inputValue(), 'Ask @Watering plan ');
  await shot(phone, 'at-box-phone');
  await phone.locator('[data-slot="chat-dock"]').getByRole('button', { name: /^Send/ }).first().click();
  await until(async () => (await linksOf()).includes(ids['Watering plan']), 'linked from the phone');

  // Sent with no network, taken back after a reload: the name comes back as the pick it was.
  await daemon.desk(`/chat/${main}/unlink`, 'POST', { chat: ids['Watering plan'] });
  await phone.context().addInitScript(() => { Object.defineProperty(navigator, 'onLine', { get: () => false, configurable: true }); });
  await phone.reload();
  await mine.waitFor({ timeout: 30000 });
  await mine.fill('Later @wat'); await phone.locator('[data-slot="at-list"] [data-chat]').first().click();
  await phone.locator('[data-slot="chat-dock"]').getByRole('button', { name: /^Send/ }).first().click();
  const back = phone.getByRole('button', { name: 'Take it back into the box' });
  await back.waitFor();
  await phone.reload();
  await back.waitFor({ timeout: 30000 }); await back.click();
  await phone.locator('[data-slot="composer-marks"] [data-slot="at-name"]', { hasText: '@Watering plan' }).waitFor();
  assert.equal(await mine.inputValue(), 'Later @Watering plan');
  assert.deepEqual(errors, []);
});
