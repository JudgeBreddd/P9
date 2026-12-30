// More of next-phone.test.mjs (one file came close to CI's per-file time limit): the chat list and new chats, the send box,
// Terminal and what is around a chat.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { mkdir, readFile, readdir } from 'node:fs/promises';
import { remoteDaemon, root } from './helpers.mjs';
import { sticksOut } from './next-live-shared.mjs';
import { setup, shot, both, phonePage, phoneWithChat, closeNotices, bothThemes } from './next-phone-shared.mjs';

test('a phone lands on /next: a bare / opens it, it installs as the app, and a Continue-on-phone link opens its chat, even one the first list lacks', { timeout: 120000 }, async (t) => {
  const server = await remoteDaemon(t, { setup });
  const made = async () => (await server.desk('/chat', 'POST', { provider: 'claude' })).body.conversation;
  const linked = await made();
  await made(); // the newest, the default pick, so the linked chat shows only through the link
  const { page, errors } = await phonePage(t, server, 'lands');
  const shown = () => page.locator('[data-thread-chat]').first().getAttribute('data-thread-chat').catch(() => null);
  const until = async (check, what) => { for (let i = 0; i < 150; i++) { if (await check()) return; await page.waitForTimeout(100); } throw new Error('timed out: ' + what); };

  await page.goto(server.origin + '/');
  assert.equal(new URL(page.url()).pathname, '/next/', 'a bare / opens /next');
  const head = await page.evaluate(async () => ({
    manifest: document.querySelector('link[rel="manifest"]')?.getAttribute('href'),
    theme: document.querySelector('meta[name="theme-color"]')?.getAttribute('content'),
    touch: document.querySelector('link[rel="apple-touch-icon"]')?.getAttribute('href'),
    served: await fetch('/p9-touch-icon.png').then((r) => r.status + ' ' + r.headers.get('content-type')),
    start: (await (await fetch('/manifest.webmanifest')).json()).start_url,
  }));
  assert.deepEqual(head, { manifest: '/manifest.webmanifest', theme: '#080b10', touch: '/p9-touch-icon.png', served: '200 image/png', start: '/next/' });
  const worker = page.context().serviceWorkers()[0] ?? await page.context().waitForEvent('serviceworker', { timeout: 20000 });
  assert.match(worker.url(), /\/sw\.js\?v=/);

  await page.goto(server.origin + '/next/#chat=' + linked);
  await until(async () => (await shown()) === linked, 'the linked chat is shown');
  await shot(page, 'phone-next-linked-chat');
  // Used once: the link leaves the address, so a reload opens the chat that was open, not the link's again.
  assert.equal(new URL(page.url()).hash, '');
  await page.reload();
  await until(async () => (await shown()) === linked, 'a reload shows the chat that was open, not the newest'); // the link itself is gone from the address

  // A cold link: the first list lacks the chat; it opens once a later list has it (Reload chats reads the list again).
  let hide = true;
  const fresh = await made();
  await page.route((u) => u.pathname === '/chat', async (route) => {
    if (route.request().method() !== 'GET' || !hide) return route.fallback();
    const u = new URL(route.request().url()), body = (await server.desk(u.pathname + u.search)).body;
    await route.fulfill({ json: { ...body, conversations: (body.conversations ?? []).filter((c) => c.id !== fresh) } });
  });
  await page.goto('about:blank'); // a cold load: on the open page the chat's created event would add it
  await page.goto(server.origin + '/next/#chat=' + fresh);
  await until(async () => (await shown()) !== null, 'a chat is shown');
  await page.waitForTimeout(500);
  assert.notEqual(await shown(), fresh, 'not in the first list, so not open yet');
  hide = false;
  await page.getByRole('button', { name: 'Open threads sidebar' }).click();
  await page.getByRole('dialog', { name: 'Chats' }).getByRole('button', { name: 'Reload chats' }).click();
  await until(async () => (await shown()) === fresh, 'the cold link opens once a list has its chat');
  assert.equal(new URL(page.url()).hash, '');
  // A chat you open while a link still waits wins: New chat here, then a list with the linked chat does not take over.
  hide = true;
  const later = await made();
  await page.route((u) => u.pathname === '/chat', async (route) => {
    if (route.request().method() !== 'GET' || !hide) return route.fallback();
    const u = new URL(route.request().url()), body = (await server.desk(u.pathname + u.search)).body;
    await route.fulfill({ json: { ...body, conversations: (body.conversations ?? []).filter((c) => c.id !== later) } });
  });
  await page.goto('about:blank');
  await page.goto(server.origin + '/next/#chat=' + later);
  await until(async () => (await shown()) !== null, 'a chat is shown');
  await page.getByRole('button', { name: 'Open threads sidebar' }).click();
  await page.getByRole('dialog', { name: 'Chats' }).getByRole('button').filter({ hasText: /\S/ }).first().click(); // New chat
  await page.locator('[data-slot="chat-folder"] button').waitFor({ timeout: 15000 });
  assert.equal(new URL(page.url()).hash, '', 'the overridden link leaves the address');
  hide = false;
  await page.getByRole('button', { name: 'Open threads sidebar' }).click();
  await page.getByRole('dialog', { name: 'Chats' }).getByRole('button', { name: 'Reload chats' }).click();
  await page.waitForTimeout(1500);
  assert.notEqual(await shown(), later, 'the link no longer takes over');
  assert.deepEqual(errors, []);
});

test('a phone\'s empty chat greets by the name the desktop has in Settings, from its first frame, and keeps the name out of what it stores', { timeout: 90000 }, async (t) => {
  const server = await remoteDaemon(t, { setup });
  assert.equal((await server.desk('/chat')).body.name, undefined, 'no name told yet');
  assert.equal((await server.desk('/machines/links/settings', 'POST', { window: { name: 'Sam' } })).status, 200);
  assert.equal((await server.desk('/chat', 'POST', { provider: 'claude' })).status, 201);
  const stranger = await server.remote('/chat');
  assert.equal(stranger.status, 401); assert.ok(!stranger.text.includes('Sam'), 'not without a sign-in');
  const { page, errors } = await phonePage(t, server, 'greets');
  const hello = page.locator('[data-slot="chat-welcome"] h2');
  await hello.filter({ hasText: /, Sam\??$/ }).waitFor({ timeout: 30000 });
  const dark = (on) => page.evaluate((d) => document.documentElement.classList.toggle('dark', d), on);
  await dark(false); await shot(page, 'phone-greeting-name-light'); await dark(true); await shot(page, 'phone-greeting-name-dark');
  // Opened again with the chats kept on the phone drawn first: no greeting without the name comes before the one with it.
  await page.waitForTimeout(500); // the kept list is written
  await page.addInitScript(() => { const said = window.__said = []; new MutationObserver(() => { const w = document.querySelector('[data-slot="chat-welcome"] h2')?.textContent.trim(); if (w && w !== said.at(-1)) said.push(w); }).observe(document, { subtree: true, childList: true, characterData: true }); });
  await page.reload();
  await hello.filter({ hasText: /, Sam\??$/ }).waitFor({ timeout: 30000 });
  assert.equal((await page.evaluate(() => window.__said)).length, 1, 'the greeting changed on screen');
  assert.ok(!(await page.evaluate(() => JSON.stringify([{ ...localStorage }, { ...sessionStorage }]))).includes('Sam'), 'the name is not kept on the phone');
  // The longest name Settings takes, in one word: it wraps, and the page never goes sideways.
  const long = 'W'.repeat(40);
  assert.equal((await server.desk('/machines/links/settings', 'POST', { window: { name: long } })).status, 200);
  await page.reload();
  await hello.filter({ hasText: long }).waitFor({ timeout: 30000 });
  const h = await hello.evaluate((e) => ({ inside: e.scrollWidth <= e.clientWidth + 1, page: document.documentElement.scrollWidth <= innerWidth }));
  assert.deepEqual(h, { inside: true, page: true });
  assert.deepEqual(await sticksOut(page, '[data-slot="chat-welcome"]'), []);
  await shot(page, 'phone-greeting-long-name');
  assert.deepEqual(errors, []);
});

test('a phone\'s /next New chat, at the top of the drawer, closes it and opens an empty chat whose folder picker fits the screen', { timeout: 120000 }, async (t) => {
  const long = 'a-folder-with-a-very-long-name-that-goes-on-and-on-past-the-card';
  const server = await remoteDaemon(t, { setup: async (paths) => { await mkdir(path.join(paths.workspace, long, long), { recursive: true }); return setup(paths); } });
  const created = await server.desk('/chat', 'POST', { provider: 'claude' });
  assert.equal((await server.desk('/chat/' + created.body.conversation + '/prompt', 'POST', { text: 'hello from the desk' })).status, 202);
  const { page, errors } = await phonePage(t, server, 'next-new-chat');
  await page.getByText('echo:hello from the desk', { exact: true }).waitFor({ timeout: 30000 });
  await page.getByRole('button', { name: 'Open threads sidebar' }).click();
  const drawer = page.getByRole('dialog', { name: 'Chats' });
  const first = drawer.getByRole('button').filter({ hasText: /\S/ }).first();
  assert.equal((await first.innerText()).trim(), 'New chat', 'New chat is at the top of the drawer');
  await first.click();
  await drawer.waitFor({ state: 'detached' });
  const where = page.locator('[data-slot="chat-folder"] button');
  await where.waitFor({ timeout: 15000 });
  assert.equal(await page.getByText('echo:hello from the desk', { exact: true }).count(), 0, 'the new chat is open, not the old one');
  assert.equal(await page.locator('[data-slot="chat-dock"] textarea').first().inputValue(), '');
  // The old screen's welcome: its question, the folder and the hint; the header says the chat is idle.
  const welcome = page.locator('[data-slot="chat-welcome"]');
  // A built-in greeting: this P9 was told no name, so none is in it and no gap where one would go; the message box stays at the bottom.
  const words = await welcome.locator('h2').innerText();
  assert.match(words, /^[A-Z][A-Za-z ]+\??$/);
  const under = await page.locator('[data-slot="chat-dock"]').evaluate((d) => d.parentElement.getBoundingClientRect().bottom - d.getBoundingClientRect().bottom);
  assert.ok(Math.abs(under) < 2, `a phone keeps its message box at the bottom (${under}px under it)`);
  assert.equal(await welcome.locator('[data-slot="start-hint"]').innerText(), 'Type your first message below to start.');
  assert.equal(await page.locator('[data-slot="chat-state"]').count(), 0, 'a phone leaves Idle out of its narrow header');
  let made;
  for (let i = 0; !made && i < 50; i++) { made = (await server.desk('/chat')).body.conversations.find((c) => c.id !== created.body.conversation); if (!made) await page.waitForTimeout(200); }
  assert.ok(made, 'New chat made a chat on the daemon');
  await shot(page, 'phone-next-new-chat');
  // Its folder button: the server folder walk, a long path inside the card.
  await where.click();
  const dialog = page.locator('[data-slot="remote-folders"]');
  await dialog.locator(`[data-fdir="${long}"]`).dblclick({ timeout: 10000 });
  await dialog.locator(`[data-fdir="${long}/${long}"]`).click();
  assert.equal(await dialog.locator('[data-slot="folder-at"]').textContent(), `Start in: ${long}/${long}`);
  await page.evaluate(() => Promise.allSettled(document.getAnimations().map((x) => x.finished)));
  assert.deepEqual(await sticksOut(page, '[data-slot="remote-folders"]'), []);
  for (const name of ['Cancel', 'Select']) assert.ok(await dialog.getByRole('button', { name, exact: true }).isVisible(), name);
  await shot(page, 'phone-next-folder-long');
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
  await dialog.waitFor({ state: 'detached' });
  // L167: under the folder, the project: "Choose project" with none; New project… makes one the chat joins, and the chat stays open.
  const proj = welcome.locator('[data-slot="chat-project"] button');
  assert.equal(await proj.innerText(), 'Choose project');
  await proj.click();
  await page.getByRole('menuitem', { name: 'New project…' }).click();
  const np = page.getByRole('dialog', { name: 'New project' });
  await np.getByLabel('Name').fill('Cards');
  await shot(page, 'phone-next-new-chat-project-dialog');
  await np.getByRole('button', { name: 'Create project', exact: true }).click();
  await np.waitFor({ state: 'detached', timeout: 10000 });
  await page.waitForFunction(() => document.querySelector('[data-slot="chat-project"] button')?.textContent === 'Cards', null, { timeout: 10000 });
  const cards = (await server.desk('/projects')).body.projects.find((p) => p.name === 'Cards');
  // The empty chat is made again in the project, so it starts in the project's work folder, as New chat in Cards does.
  const inCards = (await server.desk('/chat', 'POST', { provider: 'claude', project: cards.id })).body.conversation;
  const list = async () => (await server.desk('/chat')).body.conversations;
  let joined;
  for (let i = 0; !joined && i < 50; i++) { joined = (await list()).find((c) => c.project === cards.id && c.id !== inCards); if (!joined) await page.waitForTimeout(200); }
  assert.ok(joined, 'the new chat joined the project it made');
  assert.equal(joined.folder, (await list()).find((c) => c.id === inCards).folder, 'it starts in the project\'s work folder');
  assert.ok(!(await list()).some((c) => c.id === made.id), 'the empty chat it replaced is gone');
  assert.equal(await page.locator('[data-slot="chat-welcome"]').count(), 1, 'the new chat stays open, not the project page');
  assert.equal(await welcome.locator('h2').innerText(), words, 'made again in a project, it keeps its greeting');
  await proj.click();
  await page.getByRole('menuitem', { name: 'Cards' }).waitFor({ timeout: 5000 }); // the menu lists the projects to pick from
  await shot(page, 'phone-next-new-chat-project');
  // No project: made again outside any project, in the workspace.
  await page.getByRole('menuitem', { name: 'No project' }).click();
  await page.waitForFunction(() => document.querySelector('[data-slot="chat-project"] button')?.textContent === 'Choose project', null, { timeout: 10000 });
  let out;
  for (let i = 0; !out && i < 50; i++) { out = (await list()).find((c) => !c.project && ![made.id, created.body.conversation].includes(c.id)); if (!out) await page.waitForTimeout(200); }
  assert.ok(out && !(await list()).some((c) => c.id === joined.id), 'No project makes the chat again outside the project');
  assert.equal(out.folder ?? '', '', 'outside a project it starts in the workspace');
  const dark = (on) => page.evaluate((d) => document.documentElement.classList.toggle('dark', d), on);
  await dark(false); await shot(page, 'welcome-phone-light-empty'); await dark(true); await shot(page, 'welcome-phone-dark-empty');
  const box = page.locator('[data-slot="chat-dock"] textarea').first();
  await box.fill('hello there'); await page.getByRole('button', { name: 'Send', exact: true }).click();
  await page.locator('[data-slot="thread-messages"]', { hasText: 'echo:hello there' }).waitFor({ timeout: 20000 });
  assert.equal(await welcome.count(), 0, 'the greeting goes with the first message');
  await shot(page, 'welcome-phone-dark-sent'); await dark(false); await shot(page, 'welcome-phone-light-sent');
  assert.deepEqual(errors, []);
});

test('a phone\'s /next Add project closes the drawer and opens New project, which fits the screen and makes the project', { timeout: 120000 }, async (t) => {
  const server = await remoteDaemon(t, { setup: async (paths) => { await mkdir(path.join(paths.workspace, 'site'), { recursive: true }); return setup(paths); } });
  const created = await server.desk('/chat', 'POST', { provider: 'claude' });
  assert.equal((await server.desk('/chat/' + created.body.conversation + '/prompt', 'POST', { text: 'hello from the desk' })).status, 202);
  const { page, errors } = await phonePage(t, server, 'next-add-project');
  await page.getByText('echo:hello from the desk', { exact: true }).waitFor({ timeout: 30000 });
  await page.getByRole('button', { name: 'Open threads sidebar' }).click();
  const drawer = page.getByRole('dialog', { name: 'Chats' });
  await drawer.getByRole('button', { name: 'Switch project' }).click();
  await page.getByRole('option', { name: 'Add project' }).click();
  const dlg = page.getByRole('dialog', { name: 'New project' });
  await dlg.waitFor({ timeout: 10000 });
  await drawer.waitFor({ state: 'detached' });
  const name = 'Holiday cards for the whole family and every friend we have';
  await dlg.getByLabel('Name').fill(name);
  await dlg.getByRole('radio', { name: 'In a new folder somewhere else' }).click();
  assert.ok(await dlg.getByRole('button', { name: 'Change parent…' }).isVisible(), 'a new folder\'s parent is picked on the server too');
  // A folder I already have: the server folder walk, the one an empty chat's folder button opens, over New project.
  await dlg.getByRole('radio', { name: 'In a folder I already have' }).click();
  await dlg.getByRole('button', { name: 'Browse…' }).click();
  const pick = page.locator('[data-slot="remote-folders"]');
  await pick.getByText('Choose a folder on the server', { exact: true }).waitFor({ timeout: 10000 });
  await pick.locator('[data-fdir="site"]').click();
  assert.equal(await pick.locator('[data-slot="folder-at"]').textContent(), 'Folder: site', 'New project names the folder, not where a chat starts');
  for (const width of [360, 390]) {
    await page.setViewportSize({ width, height: 844 });
    await page.evaluate(() => Promise.allSettled(document.getAnimations().map((x) => x.finished)));
    assert.deepEqual(await sticksOut(page, '[data-slot="remote-folders"]'), [], `the picker fits at ${width}`);
    for (const b of ['Cancel', 'Select']) assert.ok(await pick.getByRole('button', { name: b, exact: true }).isVisible(), b);
  }
  await shot(page, 'phone-next-new-project-picker');
  await pick.getByRole('button', { name: 'Select', exact: true }).click();
  await pick.waitFor({ state: 'detached' });
  assert.equal(await dlg.locator('[data-show="linked"]').innerText(), 'site');
  for (const width of [360, 390]) {
    await page.setViewportSize({ width, height: 844 });
    await page.evaluate(() => Promise.allSettled(document.getAnimations().map((x) => x.finished)));
    assert.deepEqual(await sticksOut(page, '[data-slot="new-project"]'), [], `New project fits at ${width}`);
    for (const b of ['Cancel', 'Create project']) assert.ok(await dlg.getByRole('button', { name: b, exact: true }).isVisible(), b);
  }
  await shot(page, 'phone-next-new-project');
  await dlg.getByRole('button', { name: 'Create project', exact: true }).click();
  await dlg.waitFor({ state: 'detached', timeout: 10000 });
  await page.waitForFunction((n) => document.querySelector('[data-slot="project-page"] [aria-label="Project name"]')?.value === n, name, { timeout: 10000 });
  const made = (await server.desk('/projects')).body.projects.find((p) => p.name === name);
  assert.equal(made?.work?.folder, 'site', 'the daemon made it in the picked folder');
  await page.getByRole('button', { name: 'Open threads sidebar' }).click();
  await page.getByRole('dialog', { name: 'Chats' }).getByRole('button', { name: 'Switch project' }).click();
  await page.getByRole('option', { name }).waitFor({ timeout: 10000 });
  await shot(page, 'phone-next-new-project-made');
  assert.deepEqual(errors, []);
});

test('a phone\'s /next opens a project with no chats from the project picker by touch, and saves its instructions', { timeout: 120000 }, async (t) => {
  const server = await remoteDaemon(t, { setup });
  const id = (await server.desk('/projects', 'POST', { name: 'Garden', work: { kind: 'p9' } })).body.project.id;
  await server.desk('/projects', 'POST', { name: 'A long project name that runs on past the picker\'s width', work: { kind: 'p9' } });
  const { page, errors } = await phonePage(t, server, 'next-open-project', { hasTouch: true, isMobile: true });
  await page.getByRole('button', { name: 'Open threads sidebar' }).tap({ timeout: 30000 });
  const drawer = page.getByRole('dialog', { name: 'Chats' }), pop = page.locator('[data-slot="project-switcher-popover"]');
  await drawer.getByRole('button', { name: 'Switch project' }).tap();
  const open = pop.getByRole('button', { name: "Open Garden's page", exact: true });
  await open.waitFor();
  assert.equal(await pop.getByRole('button').count(), 2, 'one a project, none on All projects');
  for (const dark of [false, true]) { await page.evaluate((d) => document.documentElement.classList.toggle('dark', d), dark); await shot(page, `picker-phone-${dark ? 'dark' : 'light'}`); }
  await pop.evaluate((el) => Promise.all(el.getAnimations({ subtree: true }).map((a) => a.finished.catch(() => {})))); // it grows into place: measured at its full size
  for (const b of await pop.getByRole('button').all()) { const r = await b.boundingBox(); assert.ok(r.width >= 44 && r.height >= 44 && r.x + r.width <= 390, 'big enough for a thumb, on the screen: ' + JSON.stringify(r)); }
  await open.tap();
  await page.waitForFunction(() => document.querySelector('[data-slot="project-page"] [aria-label="Project name"]')?.value === 'Garden', null, { timeout: 10000 });
  await pop.waitFor({ state: 'detached' }); await drawer.waitFor({ state: 'detached' });
  assert.equal((await page.locator('[data-slot="project-crumb"]').innerText()).trim(), 'Garden', 'the header names the project');
  // Nothing on the page is cut off: both hints fit their one-line boxes, and a description wraps to be read in full.
  const about = page.getByLabel('What it is about'), line = 'Plans and notes for the vegetable garden,\nthe compost bins and what to plant after the last frost';
  const hint = (label) => page.getByLabel(label, { exact: true }).evaluate((el) => {
    const c = getComputedStyle(el), g = document.createElement('canvas').getContext('2d');
    g.font = `${c.fontWeight} ${c.fontSize} ${c.fontFamily}`;
    return { text: el.placeholder, needs: Math.ceil(g.measureText(el.placeholder).width), has: el.clientWidth - parseFloat(c.paddingLeft) - parseFloat(c.paddingRight) };
  });
  const cut = [];
  for (const width of [360, 390]) {
    await page.setViewportSize({ width, height: 844 });
    for (const label of ['What it is about', 'Skill folder']) { const h = await hint(label); if (!h.text || h.needs > h.has) cut.push({ width, label, ...h }); }
  }
  await about.tap();
  await about.fill(line); // pasted on two lines: saved as two
  await about.press('Enter');
  assert.equal(await about.evaluate((el) => document.activeElement === el), false, 'Enter saves and leaves the box');
  for (const width of [360, 390]) {
    await page.setViewportSize({ width, height: 844 });
    const d = await about.evaluate((el) => ({ text: el.value, wide: el.scrollWidth - el.clientWidth, tall: el.scrollHeight - el.clientHeight }));
    if (d.text !== line || d.wide > 0 || d.tall > 0) cut.push({ width, label: 'the description', ...d });
  }
  assert.deepEqual(cut, [], 'nothing is cut off at 360 or 390');
  // A refused save says so under the description, on the screen, naming the box, and keeps the text in it; Enter on the phone's keyboard sends it again.
  await page.setViewportSize({ width: 360, height: 844 });
  await page.route('**/projects/' + id, (r) => r.request().method() === 'GET' ? r.fallback() : r.fulfill({ status: 403, contentType: 'application/json', body: '{"error":"request-refused"}' }));
  await about.fill('Beds, pots and the greenhouse by the shed');
  await about.press('Enter');
  const note = page.locator('[data-slot="project-page"] [role="status"]').filter({ hasText: /^Not saved/ });
  await note.waitFor({ timeout: 10000 });
  assert.equal(await note.innerText(), 'Not saved. P9 refused that. Check the description and try again.');
  const at = await note.boundingBox(), box = await about.boundingBox();
  assert.ok(at.x >= 0 && at.x + at.width <= 360 && at.y >= box.y + box.height, 'the note is under the description, on the screen: ' + JSON.stringify({ at, box }));
  assert.equal(await about.inputValue(), 'Beds, pots and the greenhouse by the shed', 'the refused text is still in the box');
  const kept = page.locator('[data-slot="project-kept"]'), keptAt = await kept.boundingBox();
  assert.ok(keptAt && keptAt.x >= 0 && keptAt.x + keptAt.width <= 360, 'it says the text is not saved yet, on the screen: ' + JSON.stringify(keptAt));
  for (const dark of [false, true]) { await page.evaluate((d) => document.documentElement.classList.toggle('dark', d), dark); await shot(page, `project-kept-phone-${dark ? 'dark' : 'light'}`); }
  await page.unroute('**/projects/' + id);
  await about.tap(); // Android's Enter: key code 229, then a line break
  await (await page.context().newCDPSession(page)).send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 229, text: '\r' });
  await kept.waitFor({ state: 'detached' });
  assert.equal(await note.count(), 0, 'and the refusal is gone');
  assert.equal(await about.inputValue(), 'Beds, pots and the greenhouse by the shed', 'with no line added');
  await page.setViewportSize({ width: 390, height: 844 });
  const pj = page.locator('[data-slot="project-page"] section[aria-labelledby="pj-instr"]');
  await pj.getByRole('button', { name: 'Edit', exact: true }).tap();
  await pj.getByRole('textbox', { name: 'Instructions' }).fill('Water at dawn.');
  await pj.getByRole('button', { name: 'Save', exact: true }).tap();
  await pj.getByText('Water at dawn.', { exact: true }).waitFor({ timeout: 10000 });
  for (const dark of [false, true]) { await page.evaluate((d) => document.documentElement.classList.toggle('dark', d), dark); await shot(page, `project-page-phone-${dark ? 'dark' : 'light'}`); }
  const now = (await server.desk('/projects/' + id)).body.project;
  assert.equal(now?.instructions, 'Water at dawn.', 'the daemon has the text');
  assert.equal(now?.about, 'Beds, pots and the greenhouse by the shed', 'and the description that was sent again');
  assert.equal((await server.desk('/chat')).body.conversations.length, 0, 'no chat was made');
  assert.deepEqual(errors, []);
});

test('a phone\'s /next drawer lists the chats as one list, pinned first, then by the last message sent, and shows every project', { timeout: 120000 }, async (t) => {
  const server = await remoteDaemon(t, { setup });
  const make = async (title) => {
    const id = (await server.desk('/chat', 'POST', { provider: 'claude', title })).body.conversation;
    assert.equal((await server.desk('/chat/' + id + '/prompt', 'POST', { text: 'hello ' + title })).status, 202);
    for (let i = 0; i < 100 && !(await server.desk('/chat')).body.conversations.find((c) => c.id === id && c.state !== 'turn'); i++) await new Promise((r) => setTimeout(r, 100));
    return id;
  };
  const pinned = await make('Pinned chat'), older = await make('Older chat');
  await make('Newer chat');
  assert.equal((await server.desk('/chat/' + pinned + '/pin', 'POST', { on: true })).status, 200);
  for (let i = 1; i <= 12; i++) await server.desk('/projects', 'POST', { name: 'Project ' + i, work: { kind: 'p9' } });
  const { page, errors } = await phonePage(t, server, 'next-one-list');
  await page.getByRole('button', { name: 'Open threads sidebar' }).click({ timeout: 30000 });
  const drawer = page.getByRole('dialog', { name: 'Chats' });
  const titles = () => drawer.locator('[data-slot="sidebar-chats"] [data-slot="thread-title"]').allInnerTexts();
  await page.waitForFunction(() => document.querySelectorAll('[data-slot="thread-title"]').length >= 3, null, { timeout: 30000 });
  assert.deepEqual(await titles(), ['Pinned chat', 'Newer chat', 'Older chat'], 'pinned first, then the newest message');
  assert.equal(await drawer.getByText(/^(Working|Settled)$/).count(), 0, 'no Working or Settled sections');
  // A message sent to the older chat moves it up, under the pinned one.
  assert.equal((await server.desk('/chat/' + older + '/prompt', 'POST', { text: 'again' })).status, 202);
  await page.waitForFunction(() => [...document.querySelectorAll('[data-slot="sidebar-chats"] [data-slot="thread-title"]')].map((e) => e.textContent).join() === 'Pinned chat,Older chat,Newer chat', null, { timeout: 15000 });
  await shot(page, 'phone-next-one-list');
  // The projects menu shows all 12 projects with no scrolling.
  await drawer.getByRole('button', { name: 'Switch project' }).click();
  await page.getByRole('option', { name: 'Project 12', exact: true }).waitFor();
  const list = await page.locator('[data-slot="project-switcher-popover"] [data-slot="command-list"]').evaluate((e) => ({ scroll: e.scrollHeight, client: e.clientHeight, bottom: e.getBoundingClientRect().bottom }));
  assert.ok(list.scroll <= list.client + 1, 'no scrollbar: ' + JSON.stringify(list));
  assert.ok(list.bottom <= 844, 'inside the window: ' + JSON.stringify(list));
  await shot(page, 'phone-next-projects');
  assert.deepEqual(errors, []);
});

test('a phone\'s /next Chats drawer never scrolls sideways at 375 and 390 wide, with long titles and an Archived count', { timeout: 120000 }, async (t) => {
  const server = await remoteDaemon(t, { setup });
  const long = 'A chat title that runs on well past the width of any phone drawer, with no break';
  const project = (await server.desk('/projects', 'POST', { name: 'A-project-name-with-no-spaces-that-is-wider-than-the-drawer', work: { kind: 'p9' } })).body.project.id;
  const make = async (title, extra = {}) => {
    const id = (await server.desk('/chat', 'POST', { provider: 'claude', title, ...extra })).body.conversation;
    assert.equal((await server.desk('/chat/' + id + '/prompt', 'POST', { text: 'hi' })).status, 202);
    for (let i = 0; i < 100 && !(await server.desk('/chat')).body.conversations.find((c) => c.id === id && c.state !== 'turn'); i++) await new Promise((r) => setTimeout(r, 100));
    return id;
  };
  const pinned = await make(long, { project });
  await make('Unbroken-' + 'x'.repeat(90));
  await make(long + ' (second)');
  assert.equal((await server.desk('/chat/' + pinned + '/pin', 'POST', { on: true })).status, 200);
  for (const n of [1, 2, 3]) assert.equal((await server.desk('/chat/' + (await make('Archived ' + n + ' ' + long)) + '/archive', 'POST', { archived: true })).status, 200);
  const { page, errors } = await phonePage(t, server, 'next-drawer-width');
  for (const width of [375, 390]) {
    await page.setViewportSize({ width, height: 812 });
    await page.getByRole('button', { name: 'Open threads sidebar' }).click({ timeout: 30000 });
    const drawer = page.getByRole('dialog', { name: 'Chats' });
    await page.waitForFunction(() => document.querySelectorAll('[role="dialog"] [data-slot="thread-title"]').length >= 3, null, { timeout: 30000 });
    await drawer.locator('[data-slot="sidebar-archived-count"]', { hasText: '3' }).waitFor({ timeout: 15000 });
    await page.evaluate(() => Promise.allSettled(document.getAnimations().map((x) => x.finished)));
    const check = async (label, rows) => {
      await shot(page, 'phone-next-drawer-width-' + label);
      // Neither the drawer nor its scrolling list is wider than itself, and nothing in it reaches past its edges.
      const wide = await drawer.evaluate((d) => [d, d.querySelector('[data-slot="sidebar-nav"]')].map((e) => [e.scrollWidth, e.clientWidth]));
      for (const [scroll, client] of wide) assert.equal(scroll, client, `${label}: scrollWidth equals clientWidth ${JSON.stringify(wide)}`);
      assert.deepEqual(await sticksOut(page, '[role="dialog"]'), [], `${label}: nothing sticks out`);
      // Every row's card and ⋯ button, the pin and the Archived count sit inside the list, whole.
      const clipped = await drawer.evaluate((d) => {
        const nav = d.querySelector('[data-slot="sidebar-nav"]').getBoundingClientRect();
        const parts = [...d.querySelectorAll('[data-slot="thread-more"], [data-slot="thread-pinned"], [data-slot="sidebar-archived-count"], [data-slot="sidebar-thread-card"]')];
        return { more: d.querySelectorAll('[data-slot="thread-more"]').length, out: parts.filter((e) => { const b = e.getBoundingClientRect(); return b.left < nav.left - 0.5 || b.right > nav.right + 0.5; }).map((e) => e.dataset.slot + ' ' + Math.round(e.getBoundingClientRect().right) + ' > ' + Math.round(nav.right)) };
      });
      assert.equal(clipped.more, rows, `${label}: every row has its ⋯ button`);
      assert.deepEqual(clipped.out, [], `${label}: inside the list`);
      // A title too long for the row is cut short with an ellipsis, not pushed past the edge.
      assert.ok(await drawer.locator('[data-slot="thread-title"]').first().evaluate((e) => e.scrollWidth > e.clientWidth && getComputedStyle(e).textOverflow === 'ellipsis'), `${label}: the long title truncates`);
    };
    await check(String(width), 3);
    await drawer.getByRole('button', { name: /^Archived/ }).click();
    await page.waitForFunction(() => document.querySelectorAll('[role="dialog"] [data-slot="thread-more"]').length === 6, null, { timeout: 15000 });
    await check(width + '-archived', 6);
    await page.keyboard.press('Escape');
    await drawer.waitFor({ state: 'detached' });
  }
  assert.deepEqual(errors, []);
});

test('a touch phone\'s /next Chats drawer at 390 shows each row\'s ⋯ button beside its time, never on top of it', { timeout: 120000 }, async (t) => {
  const server = await remoteDaemon(t, { setup });
  const project = (await server.desk('/projects', 'POST', { name: 'A-project-name-with-no-spaces-that-is-wider-than-the-drawer', work: { kind: 'p9' } })).body.project.id;
  for (const [title, extra] of [['A chat title that runs on well past the width of any phone drawer', { project }], ['Short', {}]]) {
    const id = (await server.desk('/chat', 'POST', { provider: 'claude', title, ...extra })).body.conversation;
    assert.equal((await server.desk('/chat/' + id + '/prompt', 'POST', { text: 'hi' })).status, 202);
  }
  const { page, errors } = await phonePage(t, server, 'next-row-menu-time', { hasTouch: true });
  assert.ok(await page.evaluate(() => matchMedia('(hover: none)').matches), 'the touch phone has no hover');
  await page.getByRole('button', { name: 'Open threads sidebar' }).click({ timeout: 30000 });
  const drawer = page.getByRole('dialog', { name: 'Chats' });
  await page.waitForFunction(() => document.querySelectorAll('[role="dialog"] [data-slot="thread-updated"]').length >= 2, null, { timeout: 30000 });
  await page.evaluate(() => Promise.allSettled(document.getAnimations().map((x) => x.finished)));
  await shot(page, 'phone-next-row-menu-time');
  const rows = await drawer.evaluate((d) => [...d.querySelectorAll('[data-slot="sidebar-thread"]')].map((row) => {
    const more = row.querySelector('[data-slot="thread-more"]'), time = row.querySelector('[data-slot="thread-updated"]');
    const m = more.getBoundingClientRect(), r = time.getBoundingClientRect();
    return { time: time.textContent, shown: getComputedStyle(more).opacity, gap: Math.round(m.left - r.right), overlap: m.left < r.right && r.left < m.right && m.top < r.bottom && r.top < m.bottom };
  }));
  assert.ok(rows.length >= 2, 'two rows ' + JSON.stringify(rows));
  for (const row of rows) {
    assert.equal(row.shown, '1', 'the ⋯ button shows without a hover ' + JSON.stringify(row));
    assert.ok(row.time, 'the row shows its time ' + JSON.stringify(row));
    assert.equal(row.overlap, false, 'the ⋯ button and the time never overlap ' + JSON.stringify(row));
  }
  assert.deepEqual(errors, []);
});

// A phone opened again shows its saved list first and stays on the chat shown, with the words in its box, when another chat was
// written in since (here the list names no open chat). Once that chat is archived it opens the one last written in.
test('a phone\'s /next reopens on the chat that was open, in use or only read, when the fresh list has a newer one, and opens the newer one once it was archived', { timeout: 120000 }, async (t) => {
  const { server, page, errors, chat } = await phoneWithChat(t, 'next-saved-list');
  // Its question has a field in the thread, saved with the list once the page has read it.
  assert.equal((await server.desk('/chat/' + chat + '/prompt', 'POST', { text: 'ask-text' })).status, 202);
  await page.getByText('Name it').first().waitFor({ timeout: 20000 });
  await page.reload();
  await page.waitForFunction((id) => JSON.stringify(JSON.parse(localStorage.getItem('p9-phone-cache-v1') ?? '{}').tails?.[id] ?? '').includes('Name it'), chat, { timeout: 20000 });
  const newer = (await server.desk('/chat', 'POST', { provider: 'claude' })).body.conversation;
  assert.equal((await server.desk('/chat/' + newer + '/prompt', 'POST', { text: 'written at the desk since' })).status, 202);
  const saved = await page.evaluate((chat) => { const c = JSON.parse(localStorage.getItem('p9-phone-cache-v1')); c.active = null; c.conversations = c.conversations.filter((x) => x.id === chat); return JSON.stringify(c); }, chat);
  await page.addInitScript((saved) => { if (location.pathname.startsWith('/next')) localStorage.setItem('p9-phone-cache-v1', saved); }, saved);
  const box = page.locator('[data-slot="chat-dock"] textarea[aria-label="Message composer"]');
  const open = (id) => page.locator(`[data-thread-chat="${id}"]`), field = open(chat).locator('input:visible, textarea:visible').first();
  for (const use of ['tapped', 'a button tapped', 'an answer typed', 'typed', 'typed, the keyboard put away', 'only read']) {
    // The list as it was before the newer chat came, and the fresh one held until the box is in use.
    await page.goto('about:blank');
    let release; const held = new Promise((r) => { release = r; });
    await page.route((u) => u.pathname === '/chat', async (r) => { if (r.request().method() === 'GET') await held; await r.continue().catch(() => {}); });
    await page.goto(server.origin + '/next/');
    await open(chat).getByText('echo:hello from the desk', { exact: true }).waitFor({ timeout: 30000 });
    if (use === 'tapped') await box.click();
    // On an iPhone a tapped button takes no focus.
    if (use === 'a button tapped') await page.locator('[data-slot="chat-dock"] [aria-label="Attach file"]').first().dispatchEvent('pointerdown');
    if (use === 'an answer typed') await field.fill('half a name');
    if (use.startsWith('typed')) await box.fill('half a thought');
    if (use.endsWith('away')) await box.evaluate((b) => b.blur());
    release();
    await page.waitForFunction((id) => JSON.parse(localStorage.getItem('p9-phone-cache-v1')).conversations.some((c) => c.id === id), newer, { timeout: 30000 });
    await page.waitForTimeout(500);
    assert.equal(await open(chat).count(), 1, `the chat that was open stays open: ${use}`);
    // The words kept from last time are in its box too.
    if (use !== 'only read') assert.equal(await box.inputValue(), use.startsWith('typed') ? 'half a thought' : '', `its words stay in its box: ${use}`);
    if (use === 'an answer typed') assert.equal(await field.inputValue(), 'half a name', 'the answer stays in its field');
    await shot(page, 'phone-next-saved-list-' + use.replace(/\W+/g, '-'));
  }
  await page.unrouteAll({ behavior: 'ignoreErrors' });
  assert.equal((await server.desk(`/chat/${chat}/archive`, 'POST', { archived: true })).status, 200);
  await page.goto('about:blank'); await page.goto(server.origin + '/next/');
  await open(newer).getByText('echo:written at the desk since', { exact: true }).waitFor({ timeout: 30000 });
  assert.deepEqual(errors, []);
});

// The session ends as a message is sent: the 401 goes to the login, and after it the message is back in the box, not
// sent; sent again, the chat has it once.
test('a phone\'s /next gives a message back after a 401 on Send and the sign-in, and it is sent once', { timeout: 120000 }, async (t) => {
  const { server, page, errors, chat } = await phoneWithChat(t, 'next-send-401');
  const box = page.locator('[data-slot="chat-dock"] textarea[aria-label="Message composer"]');
  const posts = [];
  page.on('request', (r) => { if (r.method() === 'POST' && new URL(r.url()).pathname === `/chat/${chat}/prompt`) posts.push(r.postDataJSON()?.text); });
  await page.route((u) => u.pathname === `/chat/${chat}/prompt`, (r) => r.fulfill({ status: 401, json: { error: 'login-required' } }), { times: 1 });
  await box.fill('sent as the sign-in ended');
  await box.press('Enter');
  await page.waitForURL(/\/login(#chat=[0-9a-f-]{36})?$/);
  await page.getByRole('status').getByText(/Your sign-in ended/).waitFor({ timeout: 5000 });
  await page.goto(server.origin + '/next/#chat=' + chat);
  await page.getByText('echo:hello from the desk', { exact: true }).waitFor({ timeout: 30000 });
  for (const end = Date.now() + 10000; (await box.inputValue()) !== 'sent as the sign-in ended';) { assert.ok(Date.now() < end, 'the message is back in the box'); await page.waitForTimeout(100); }
  await shot(page, 'phone-next-send-401-kept');
  await box.press('Enter');
  await page.getByText('echo:sent as the sign-in ended', { exact: true }).waitFor({ timeout: 30000 });
  const said = (await server.desk(`/chat/events?after=0&only=${chat}`)).body.events.filter((e) => e.type === 'user' && e.data?.text === 'sent as the sign-in ended');
  assert.deepEqual([posts.length, said.length], [2, 1], 'one refused send, one that reached the chat');
  assert.deepEqual(errors, []);
});

// What this browser keeps of the unsent boxes: the words and the file names by chat, and the marks of boxes just sent. A
// chat with a + is what was typed there and is not joined to its older words yet.
const storedBoxes = (page) => page.evaluate(() => new Promise((resolve, reject) => {
  const open = indexedDB.open('p9-next-drafts', 2); open.onerror = () => reject(open.error);
  open.onsuccess = () => {
    const db = open.result, tx = db.transaction(['chats', 'files']), words = {}, files = {};
    const each = (name, put) => { const req = tx.objectStore(name).openCursor(); req.onsuccess = () => { const c = req.result; if (c) { put(c.key, c.value); c.continue(); } }; };
    const name = (k) => k.replace(/\n.*/s, '+');
    each('chats', (id, v) => { words[name(id)] = v.text; }); each('files', (id, v) => { files[name(id)] = v.map((x) => x.name); });
    tx.oncomplete = () => { db.close(); resolve({ words, files, sent: JSON.parse(localStorage.getItem('p9-next-drafts-cleared') || '{}') }); };
  };
}));
const storedUntil = async (page, want, what) => {
  let got; for (const end = Date.now() + 10000; Date.now() < end; await page.waitForTimeout(100)) { got = await storedBoxes(page); try { assert.deepEqual(got, want); return; } catch { /* not yet */ } }
  assert.deepEqual(got, want, what);
};

// Loads the page with 0.1.8's unsent words for a chat, and holds the code that reads them (old-phone, which the read of the
// kept boxes loads last) until the test calls what this answers. The page needs serviceWorkers: 'block'.
const holdOldPhone = async (page) => {
  let asked, open;
  await page.route(/\/old-phone[-.][^/]*\.js(\?.*)?$/, async (route) => { const gate = open.promise; asked.resolve(true); await gate; await route.continue().catch(() => {}); });
  return async (chat) => {
    asked = Promise.withResolvers(); open = Promise.withResolvers();
    await page.evaluate((id) => localStorage.setItem('p9-draft', JSON.stringify({ id, text: 'typed in 0.1.8' })), chat);
    await page.reload({ waitUntil: 'commit' });
    assert.ok(await Promise.race([asked.promise, new Promise((r) => { setTimeout(r, 30000, false).unref(); })]), 'the old-phone file was never asked for');
    return open.resolve;
  };
};
// Loads the page; with hold, the storage's answer to its read of the kept boxes waits for window.answer().
const HOLD = () => {
  if (!localStorage.getItem('t-hold')) return;
  const real = IDBDatabase.prototype.transaction, gate = new Promise((r) => { window.answer = r; });
  IDBDatabase.prototype.transaction = function (...a) {
    const tx = real.apply(this, a);
    if (this.name !== 'p9-next-drafts' || a[1] !== 'readonly') return tx;
    IDBDatabase.prototype.transaction = real; // the page's one read; the test's own come after it
    const done = new Promise((r) => tx.addEventListener('complete', r));
    Object.defineProperty(tx, 'oncomplete', { set: (f) => { window.reading = true; void Promise.all([done, gate]).then(() => f.call(tx)); } });
    return tx;
  };
};
const loadHeld = async (page, hold) => {
  await page.evaluate((on) => (on ? localStorage.setItem('t-hold', '1') : localStorage.removeItem('t-hold')), hold);
  await page.reload();
  await page.getByText('echo:hello from the desk', { exact: true }).waitFor({ timeout: 30000 });
  if (hold) await page.waitForFunction(() => window.reading);
};

// A slow phone: the kept boxes are read, but not on screen yet. The test holds that gap open with the code for 0.1.8's
// unsent words, which the read loads last. No write in it may take the empty box on screen for one just emptied.
test('a phone\'s /next keeps an unsent box through every write that comes before the box is on screen', { timeout: 120000 }, async (t) => {
  const { page, errors, chat } = await phoneWithChat(t, 'next-kept-slow', { serviceWorkers: 'block' });
  const box = page.locator('[data-slot="chat-dock"] textarea').first();
  const kept = { words: { [chat]: 'half a thought' }, files: {}, sent: {} };
  const hold = await holdOldPhone(page);
  const writes = {
    'the write planned at the first draw': () => page.waitForTimeout(800), // it runs 400 ms after the draw
    'the page hidden': () => page.evaluate(() => { Object.defineProperty(document, 'visibilityState', { get: () => 'hidden', configurable: true }); document.dispatchEvent(new Event('visibilitychange')); delete document.visibilityState; }),
    'the page left': () => page.evaluate(() => window.dispatchEvent(new Event('pagehide'))),
    'the sign-in ended': async () => {
      await page.route((u) => /^\/chat(\/|$)/.test(u.pathname), (r) => r.fulfill({ status: 401, json: { error: 'login-required' } }), { times: 1 });
      await page.waitForURL(/\/login(#chat=[0-9a-f-]{36})?$/);
    },
  };
  const lost = [];
  for (const [name, write] of Object.entries(writes)) {
    await box.fill('half a thought');
    await storedUntil(page, kept, 'the box is kept');
    const open = await hold(chat);
    await box.waitFor();
    assert.equal(await box.inputValue(), '', 'the kept box is not on screen yet');
    await write();
    try { assert.deepEqual(await storedBoxes(page), kept); } catch { lost.push(name); }
    open();
    if (name === 'the sign-in ended') break;
    await page.waitForFunction((el) => el.value === 'half a thought', await box.elementHandle(), { timeout: 10000 });
  }
  assert.deepEqual(lost, [], 'writes that deleted the kept box');
  assert.deepEqual(errors, []);
});

// The read itself is held: the browser's storage answers only when the test lets it, or never.
test('a phone\'s /next saves what is typed while the kept boxes are still being read, and a send then stays sent', { timeout: 120000 }, async (t) => {
  const { page, errors, chat } = await phoneWithChat(t, 'next-kept-reading');
  const box = page.locator('[data-slot="chat-dock"] textarea').first();
  await page.addInitScript(HOLD);
  const load = (hold) => loadHeld(page, hold);
  const value = async (text, what) => { for (const end = Date.now() + 10000; await box.inputValue() !== text;) { assert.ok(Date.now() < end, what + ': ' + await box.inputValue()); await page.waitForTimeout(100); } };
  // A box with words and a file is kept. Words typed before the read ends are written at once: a page left before the read
  // ends still has them.
  await box.fill('older words');
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByRole('button', { name: 'Attach file' }).first().click()]);
  await chooser.setFiles({ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('notes') });
  await storedUntil(page, { words: { [chat]: 'older words' }, files: { [chat]: ['notes.txt'] }, sent: {} }, 'the box is kept');
  await load(true);
  await box.fill('typed while it reads');
  await page.evaluate(() => window.dispatchEvent(new Event('pagehide')));
  assert.deepEqual((await storedBoxes(page)).words, { [chat]: 'older words', [chat + '+']: 'typed while it reads' }, 'written before the read ended, beside the older words');
  // The read ends: the older words come before the ones on screen, with their file, and the cursor stays in its word.
  const both = 'older words\ntyped while it reads', kept = { words: { [chat]: both }, files: { [chat]: ['notes.txt'] }, sent: {} };
  await box.evaluate((el) => el.setSelectionRange(5, 5));
  await page.evaluate(() => window.answer());
  await value(both, 'the older words and the typed ones');
  assert.equal(await box.evaluate((el) => el.value.slice(0, el.selectionStart)), 'older words\ntyped', 'the cursor moved');
  await storedUntil(page, kept, 'both are kept');
  // Typed and sent before the read ends: the send stays sent, and the box kept from before comes back and is kept again.
  await load(true);
  await box.fill('sent while it reads');
  await storedUntil(page, { ...kept, words: { [chat]: both, [chat + '+']: 'sent while it reads' } }, 'written while the read runs');
  await box.press('Enter');
  await page.getByText(/^echo:sent while it reads/).first().waitFor({ timeout: 30000 });
  await page.evaluate(() => window.answer());
  await value(both, 'the kept box comes back');
  await storedUntil(page, kept, 'and is kept again');
  // A read that never answers stops no save, for as long as the page is open: typed is kept, sent is gone.
  await load(true);
  await box.fill('sent without an answer');
  await storedUntil(page, { ...kept, words: { [chat]: both, [chat + '+']: 'sent without an answer' } }, 'saved with no answer to the read');
  await box.press('Enter');
  await page.getByText(/^echo:sent without an answer/).first().waitFor({ timeout: 30000 });
  await storedUntil(page, kept, 'the sent box is gone from storage');
  await box.fill('the last words');
  await storedUntil(page, { ...kept, words: { [chat]: both, [chat + '+']: 'the last words' } }, 'and the next words are saved');
  await load(false);
  await value(both + '\nthe last words', 'a reload has the older and the last words, not a sent box');
  assert.deepEqual(errors, []);
});

// The read still finds a box sent while it runs: the mark of the send, made after the read began, says so.
test('a phone\'s /next does not offer a box again that was sent while the kept boxes were being read', { timeout: 120000 }, async (t) => {
  const { page, errors, chat } = await phoneWithChat(t, 'next-kept-sent-reading');
  const box = page.locator('[data-slot="chat-dock"] textarea').first();
  await page.addInitScript(HOLD);
  const kept = { words: { [chat]: 'yes, go on' }, files: {}, sent: {} };
  const sends = {
    // The same words typed again and sent here, and the page dies before the delete of what was typed.
    'this page': async () => {
      await box.fill('yes, go on');
      await page.waitForTimeout(800); // written (400 ms after the last change)
      await page.evaluate(() => { indexedDB.open = () => ({}); });
      await box.press('Enter');
      await page.getByText(/^echo:yes, go on/).first().waitFor({ timeout: 30000 });
      await page.evaluate(() => { delete indexedDB.open; });
    },
    'another tab': () => page.evaluate((id) => localStorage.setItem('p9-next-drafts-cleared', JSON.stringify({ [id]: JSON.stringify(['yes, go on', []]) + '[]' })), chat),
  };
  const again = [];
  for (const [name, send] of Object.entries(sends)) {
    await page.evaluate(() => localStorage.removeItem('p9-next-drafts-cleared'));
    await box.fill('yes, go on');
    await storedUntil(page, kept, 'the box is kept');
    await loadHeld(page, true);
    await send();
    await page.evaluate(() => window.answer());
    await page.waitForTimeout(800);
    if (await box.inputValue()) again.push(name);
    await loadHeld(page, false); await page.waitForTimeout(800);
    if (await box.inputValue()) again.push(name + ', after a reload'); else await storedUntil(page, { words: {}, files: {}, sent: {} }, name + ': the sent box is gone from storage');
  }
  assert.deepEqual(again, [], 'sent words offered again');
  assert.deepEqual(errors, []);
});

test('a phone\'s /next does not bring 0.1.8\'s words back once they are sent, after another send while they were being read', { timeout: 120000 }, async (t) => {
  const { page, errors, chat } = await phoneWithChat(t, 'next-kept-old-sent', { serviceWorkers: 'block' });
  const box = page.locator('[data-slot="chat-dock"] textarea').first(), none = { words: {}, files: {}, sent: {} };
  const open = await (await holdOldPhone(page))(chat);
  await box.fill('first');
  await storedUntil(page, { ...none, words: { [chat + '+']: 'first' } }, 'kept while the read runs');
  await box.press('Enter');
  await page.getByText(/^echo:first/).first().waitFor({ timeout: 30000 });
  await storedUntil(page, none, 'the sent box is gone from storage');
  // Sent the moment they show, before the write that follows a change.
  await page.evaluate(() => { const at = setInterval(() => { const el = document.querySelector('[data-slot="chat-dock"] textarea'); if (el?.value !== 'typed in 0.1.8') return; clearInterval(at); el.focus(); el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true, cancelable: true })); }, 10); });
  open();
  await page.getByText(/^echo:typed in 0\.1\.8/).first().waitFor({ timeout: 30000 });
  await storedUntil(page, none, 'the sent words are gone from storage');
  await page.reload();
  await page.getByText(/^echo:typed in 0\.1\.8/).first().waitFor({ timeout: 30000 });
  await page.waitForTimeout(800);
  assert.equal(await box.inputValue(), '', 'the sent words are offered again');
  assert.deepEqual(errors, []);
});

// A phone with no saved chat list, loaded with the chat list held (list) and the read of the kept boxes held (window.answer).
// LAST is the chat the list opens, OTHER another. keep: what storage holds from before, by chat ('': the box of no chat).
// none: this P9 has no chats yet.
const beforeTheList = async (t, name, none) => {
  const bare = none && await remoteDaemon(t, { setup });
  const { page, server = bare, errors, chat: OTHER } = none ? await phonePage(t, bare, name, { serviceWorkers: 'block' }) : await phoneWithChat(t, name, { serviceWorkers: 'block' });
  const LAST = none ? null : (await server.desk('/chat', 'POST', { provider: 'claude' })).body.conversation;
  if (LAST) assert.equal((await server.desk('/chat/' + LAST + '/prompt', 'POST', { text: 'hello from the last chat' })).status, 202);
  await page.addInitScript(HOLD); await page.addInitScript(() => localStorage.removeItem('p9-phone-cache-v1'));
  const box = page.locator('[data-slot="chat-dock"] textarea').first(); let gate = Promise.withResolvers();
  await page.route((u) => u.pathname === '/chat', async (r) => { if (r.request().method() === 'GET') await gate.promise; await r.continue().catch(() => {}); });
  const value = async (text, what) => { for (const end = Date.now() + 10000; await box.inputValue() !== text;) { assert.ok(Date.now() < end, `${what}: ${JSON.stringify(await box.inputValue())}`); await page.waitForTimeout(100); } };
  let cdp;
  const go = async (id) => { await page.evaluate((x) => { location.hash = 'chat=' + x; }, id); await page.waitForTimeout(700); };
  return { page, server, errors, box, value, go, LAST, OTHER, said: async () => (await server.desk('/chat/events?after=0')).body.events.filter((e) => e.type === 'user').map((e) => e.data?.text),
    load: async (keep) => {
      gate = Promise.withResolvers();
      await page.goto(new URL('/next/icon.svg', server.origin).href); // no page of P9 is open to write its own boxes
      await page.evaluate((all) => new Promise((resolve, reject) => {
        localStorage.setItem('t-hold', '1'); localStorage.removeItem('p9-next-drafts-cleared');
        const open = indexedDB.open('p9-next-drafts', 2); open.onerror = () => reject(open.error);
        open.onupgradeneeded = () => { for (const n of ['chats', 'files']) if (!open.result.objectStoreNames.contains(n)) open.result.createObjectStore(n); };
        open.onsuccess = () => { const db = open.result, tx = db.transaction(['chats', 'files'], 'readwrite'); tx.objectStore('chats').clear(); tx.objectStore('files').clear();
          for (const [id, text] of Object.entries(all)) tx.objectStore('chats').put({ text, chips: [] }, id);
          tx.oncomplete = () => { db.close(); resolve(); }; };
      }), keep);
      await page.goto(server.origin + '/next/'); await box.waitFor(); await page.waitForFunction(() => window.reading);
    },
    open: () => gate.resolve(),
    fresh: async () => { await page.getByRole('button', { name: 'Open threads sidebar' }).click(); await page.getByRole('dialog', { name: 'Chats' }).getByRole('button', { name: /^New chat/ }).click(); },
    list: async () => { gate.resolve(); await page.getByText('echo:hello from the last chat', { exact: true }).waitFor({ timeout: 30000 }); },
    read: () => page.evaluate(() => window.answer()),
    // A word being put together by the keyboard, not in the box for good yet.
    ime: async (text) => { cdp ??= await page.context().newCDPSession(page); await box.click(); await cdp.send('Input.imeSetComposition', { text, selectionStart: text.length, selectionEnd: text.length }); },
    whole: (text) => cdp.send('Input.insertText', { text }),
    send: page.locator('[data-slot="chat-dock"]').getByRole('button', { name: 'Send', exact: true }), says: page.locator('[data-slot="live-status"]'),
    again: async () => { await page.evaluate(() => localStorage.removeItem('t-hold')); await page.reload(); await page.getByText('echo:hello from the last chat', { exact: true }).waitFor({ timeout: 30000 }); await page.waitForTimeout(800); } };
};

test('a phone\'s /next puts words typed before the chat list in the chat it opens at once, not when the kept boxes are read, and never in another chat', { timeout: 120000 }, async (t) => {
  const { page, errors, box, value, go, load, list, read, said, again, LAST, OTHER } = await beforeTheList(t, 'next-typed-early');
  await load({ [LAST]: 'its own draft', '': 'kept of no chat', [OTHER]: 'the other\'s draft' });
  await box.fill('typed early'); await box.evaluate((el) => el.setSelectionRange(5, 5));
  await list(); await value('typed early', 'the words are in the chat that opened');
  assert.equal(await box.evaluate((el) => el.selectionStart), 5, 'the cursor moved');
  await storedUntil(page, { words: { [LAST]: 'its own draft', [LAST + '+']: 'typed early', '': 'kept of no chat', [OTHER]: 'the other\'s draft' }, files: {}, sent: {} }, 'they are kept as that chat\'s');
  await go(OTHER); assert.equal(await box.inputValue(), '', 'they went along to another chat');
  await read(); await value('the other\'s draft', 'the other chat has its own draft only');
  await go(LAST); await value('its own draft\nkept of no chat\ntyped early', 'every box is there, the oldest first');
  await storedUntil(page, { words: { [LAST]: 'its own draft\nkept of no chat\ntyped early', [OTHER]: 'the other\'s draft' }, files: {}, sent: {} }, 'and kept so');
  // The usual order, the read first: the same boxes, the cursor still in its word.
  await load({ [LAST]: 'its own draft' });
  await read(); await page.waitForTimeout(500); await box.fill('typed early'); await box.evaluate((el) => el.setSelectionRange(5, 5));
  await list(); await value('its own draft\ntyped early', 'both, with the read first');
  assert.equal(await box.evaluate((el) => el.value.slice(0, el.selectionStart)), 'its own draft\ntyped', 'the cursor moved, with the read first');
  // The same words kept from before come once.
  await load({ [LAST]: 'the same words', '': 'the same words' });
  await box.fill('the same words'); await list(); await read(); await page.waitForTimeout(800);
  await value('the same words', 'one copy');
  // A read that never ends leaves them where they are.
  await load({ [LAST]: 'never read' });
  await box.fill('typed early'); await list(); await page.waitForTimeout(1500); await value('typed early', 'with no answer to the read');
  await again(); await value('never read\ntyped early', 'the page killed before the read ended keeps both'); await again(); await value('never read\ntyped early', 'once');
  assert.deepEqual((await said()).filter((x) => !x.startsWith('hello')), [], 'something was sent');
  assert.deepEqual(errors, []);
});

// box: what storage holds from before, and whose; wait: how long the words stand before the send (written after 400 ms).
for (const [name, whose, kept, wait] of [['the same words kept under no chat', '', 'yes, go on', 0], ['the same, once written', '', 'yes, go on', 800], ['the same words kept as that chat\'s', 'LAST', 'yes, go on', 0], ['an older draft', 'LAST', 'an older draft', 0]])
  test('a phone\'s /next: words typed before the chat list and sent before the kept boxes are read do not come back, there or in New chat; an older draft does: ' + name, { timeout: 120000 }, async (t) => {
    const { page, errors, box, value, load, list, read, said, fresh, LAST } = await beforeTheList(t, 'next-sent-early');
    await load({ [whose && LAST]: kept }); await box.fill('yes, go on'); await list(); await value('yes, go on', 'in the chat that opened'); await page.waitForTimeout(wait);
    await box.press('Enter'); await page.getByText(/^echo:yes, go on/).first().waitFor({ timeout: 30000 });
    await read(); await page.waitForTimeout(800); assert.equal(await box.inputValue(), kept === 'an older draft' ? kept : '');
    await fresh(); await page.waitForTimeout(1500); assert.equal(await box.inputValue(), '', 'offered again in New chat');
    assert.equal((await said()).filter((x) => x === 'yes, go on').length, 1, 'sent once');
    assert.deepEqual(errors, []);
  });

test('a phone\'s /next: New chat pressed before the chat list takes the words typed, and the kept boxes stay with their chats', { timeout: 120000 }, async (t) => {
  const { page, errors, box, value, go, load, open, read, said, fresh, LAST } = await beforeTheList(t, 'next-new-early');
  await load({ [LAST]: 'its own draft' });
  await box.fill('for a new one'); await fresh();
  open(); await page.waitForTimeout(2500); await value('for a new one', 'the new chat has them');
  await read(); await page.waitForTimeout(800); await value('for a new one', 'and nothing of another chat');
  await go(LAST); await value('its own draft', 'the last chat has its own draft only');
  assert.deepEqual((await said()).filter((x) => !x.startsWith('hello')), [], 'something was sent');
  assert.deepEqual(errors, []);
});

const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
for (const [what, ext, mimeType, bytes] of [['files', 'txt', 'text/plain', Buffer.from('some text').toString('base64')], ['pictures', 'png', 'image/png', PNG]])
  test(`a phone's /next keeps the ${what} kept for a chat beside one attached there before the kept boxes are read`, { timeout: 120000 }, async (t) => {
    const { page, errors, box, value, load, list, read, LAST } = await beforeTheList(t, 'next-early-' + what);
    const files = (put) => page.evaluate(([id, all]) => new Promise((resolve) => { const open = indexedDB.open('p9-next-drafts', 2); open.onsuccess = () => { const db = open.result, tx = db.transaction('files', 'readwrite'), at = tx.objectStore('files'); if (all) at.put(all, id); const r = at.get(id); tx.oncomplete = () => { db.close(); resolve(r.result); }; }; }), [LAST, put]);
    const kept = { name: 'kept.' + ext, data: bytes, mimeType, ...(ext === 'txt' && { file: true }) };
    await load({ [LAST]: 'its own draft' }); await files([kept]); // the files need the page's origin first; then it is loaded again
    await page.reload(); await box.waitFor(); await page.waitForFunction(() => window.reading);
    await box.fill('typed early'); await list();
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByRole('button', { name: 'Attach file' }).first().click()]);
    await chooser.setFiles({ name: 'early.' + ext, mimeType, buffer: Buffer.from(bytes, 'base64') });
    await page.getByText('early.' + ext).or(page.getByAltText('early.' + ext)).or(page.getByRole('button', { name: new RegExp('early\\.' + ext) })).first().waitFor();
    await read(); await value('its own draft\ntyped early', 'the words');
    await storedUntil(page, { words: { [LAST]: 'its own draft\ntyped early' }, files: { [LAST]: ['kept.' + ext, 'early.' + ext] }, sent: {} }, 'both are kept');
    await page.evaluate(() => { const put = IDBObjectStore.prototype.put; window.copies = 0; IDBObjectStore.prototype.put = function (...a) { if (this.name === 'files') window.copies++; return put.apply(this, a); }; });
    await box.press('End'); await page.keyboard.type(' and more'); await storedUntil(page, { words: { [LAST]: 'its own draft\ntyped early and more' }, files: { [LAST]: ['kept.' + ext, 'early.' + ext] }, sent: {} }, 'the words are written');
    assert.equal(await page.evaluate(() => window.copies), 0, 'the files were written again');
    const got = await files(); assert.deepEqual(got[0], kept, 'the kept one is as it was'); assert.ok(got[1].data.length > 10 && got[1].mimeType === mimeType, 'the new one is whole');
    assert.deepEqual(errors, []);
  });

// A phone keyboard puts a word together before it is in the box for good: older words that came in then would cut it off.
test('a phone\'s /next puts a kept draft before the words being typed only once the keyboard has finished its word', { timeout: 120000 }, async (t) => {
  const { page, errors, box, value, load, list, read, LAST } = await beforeTheList(t, 'next-composing');
  await load({ [LAST]: 'its own draft' }); await list();
  const cdp = await page.context().newCDPSession(page); await box.click();
  await cdp.send('Input.imeSetComposition', { text: 'hel', selectionStart: 3, selectionEnd: 3 });
  await read(); await page.waitForTimeout(500); assert.equal(await box.inputValue(), 'hel', 'the word was cut off');
  await cdp.send('Input.imeSetComposition', { text: 'hello', selectionStart: 5, selectionEnd: 5 }); await cdp.send('Input.insertText', { text: 'hello' });
  await value('its own draft\nhello', 'both, once the word is whole');
  await page.keyboard.type(' you'); await value('its own draft\nhello you', 'the next letters come after it');
  assert.deepEqual(errors, []);
});

// A send in the middle of a word empties the box and no event ends the word. The older draft waiting for it is in storage
// all along, once, with the words typed; a sent word does not come back with it.
for (const [name, after] of [['answered', ''], ['refused', 'refused']])
  test('a phone\'s /next: Send in the middle of a word brings the older drafts in, and only a refused word stays, also after a reload: ' + name, { timeout: 120000 }, async (t) => {
    const { page, errors, box, value, go, load, list, read, ime, send, again, said, LAST, OTHER } = await beforeTheList(t, 'next-mid-word-' + (after || 'sent'));
    await load({ [LAST]: 'its own draft', [OTHER]: 'the other\'s draft' }); await list(); await ime('hel'); await read();
    await storedUntil(page, { words: { [LAST]: 'its own draft', [LAST + '+']: 'hel', [OTHER]: 'the other\'s draft' }, files: {}, sent: {} }, 'both are kept while the older one waits');
    assert.equal(await box.inputValue(), 'hel', 'the word was cut off');
    if (after === 'refused') await page.route((u) => u.pathname === `/chat/${LAST}/prompt`, (r) => r.fulfill({ status: 409, json: { error: 'refused' } }));
    await send.click();
    const left = after === 'refused' ? 'hel\nits own draft' : 'its own draft';
    await value(left, 'the older draft'); await go(OTHER); await value('the other\'s draft', 'the other chat\'s draft'); await go(LAST);
    for (let i = 0; i < 2; i++) { await again(); assert.equal(await box.inputValue(), left, 'after a reload'); }
    await storedUntil(page, { words: { [LAST]: left, [OTHER]: 'the other\'s draft' }, files: {}, sent: {} }, 'each is kept once');
    const n = (await said()).filter((x) => x === 'hel').length;
    assert.equal(n, after ? 0 : 1, 'sent ' + n + ' times');
    assert.deepEqual(errors, []);
  });

// The page dies so long after the send. What was sent is not offered again, and the older draft is there, once.
for (const refused of [false, true])
  test('a phone\'s /next: a page killed just after Send in the middle of a word keeps the older draft and not the word sent: ' + (refused ? 'refused' : 'answered'), { timeout: 180000 }, async (t) => {
    const { page, errors, box, load, list, read, ime, send, said, LAST } = await beforeTheList(t, 'next-killed-' + (refused ? 'refused' : 'sent')), got = [];
    if (refused) await page.route((u) => u.pathname === `/chat/${LAST}/prompt`, (r) => r.fulfill({ status: 409, json: { error: 'refused' } }));
    for (const ms of [0, 10, 30, 100, 300]) {
      await load({ [LAST]: 'its own draft' }); await list(); await ime('hel'); await read();
      await storedUntil(page, { words: { [LAST]: 'its own draft', [LAST + '+']: 'hel' }, files: {}, sent: {} }, 'kept apart');
      await page.evaluate(() => localStorage.removeItem('t-hold'));
      await Promise.all([page.waitForEvent('load'), send.evaluate((b, wait) => { b.click(); if (wait) setTimeout(() => location.reload(), wait); else location.reload(); }, ms)]);
      await page.getByText('echo:hello from the last chat', { exact: true }).waitFor({ timeout: 30000 }); await page.waitForTimeout(1000); got.push([ms, await box.inputValue()]);
    }
    // A refusal the page lived to see puts the word back, before the older draft.
    assert.deepEqual(got.filter(([, v]) => v !== 'its own draft' && !(refused && ['hel\nits own draft', 'its own draft\nhel'].includes(v))), []);
    assert.equal((await said()).filter((x) => x === 'hel').length, refused ? 0 : 5); assert.deepEqual(errors, []);
  });

// The browser's storage takes the join whole or not at all: here it refuses, as when the page is killed in it.
test('a phone\'s /next: a page killed while two boxes are joined in storage has both apart, and joins them once on the next start; a deleted chat\'s go, both', { timeout: 120000 }, async (t) => {
  const { page, errors, value, load, list, read, box, again, LAST } = await beforeTheList(t, 'next-join-killed'), GONE = '00000000-0000-4000-8000-000000000000';
  await load({ [LAST]: 'its own draft', [GONE]: 'of a deleted chat', [GONE + '\nold']: 'typed there' });
  await page.evaluate(() => {
    const real = IDBDatabase.prototype.transaction;
    IDBDatabase.prototype.transaction = function (...a) { const tx = real.apply(this, a); if (a[1] === 'readwrite' && Array.isArray(a[0])) { window.refused = true; tx.objectStore('chats').get('x').onsuccess = () => tx.abort(); } return tx; };
  });
  await box.fill('typed early'); await list(); await read(); await value('its own draft\ntyped early', 'both on screen');
  await page.waitForFunction(() => window.refused); await page.waitForTimeout(500);
  const { words } = await storedBoxes(page); assert.deepEqual([words[LAST], words[LAST + '+']], ['its own draft', 'typed early'], 'both apart in storage');
  await again(); await value('its own draft\ntyped early', 'joined once');
  await storedUntil(page, { words: { [LAST]: 'its own draft\ntyped early' }, files: {}, sent: {} }, 'one record, and none of the deleted chat');
  assert.deepEqual(errors, []);
});

test('a phone\'s /next: a kept draft that waits for a word comes in after a reload or with the page hidden, once, and never in another window', { timeout: 120000 }, async (t) => {
  const { page, errors, box, value, load, list, read, ime, again, LAST } = await beforeTheList(t, 'next-word-left');
  await load({ [LAST]: 'its own draft' }); await list(); await ime('hel'); await read(); await page.waitForTimeout(800);
  await again(); await value('its own draft\nhel', 'both after a reload'); await box.press('End'); await page.keyboard.type('lo'); await page.waitForTimeout(800);
  await again(); await value('its own draft\nhello', 'once, after another');
  await load({ [LAST]: 'its own draft' }); await list(); await ime('hel'); await read(); await page.waitForTimeout(300);
  await page.evaluate(() => { Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' }); document.dispatchEvent(new Event('visibilitychange')); });
  await value('its own draft\nhel', 'the page hidden ends the word');
  // Another window, open on the same chat before this one holds its draft back: each keeps to its own words.
  const two = await page.context().newPage(), other = two.locator('[data-slot="chat-dock"] textarea').first();
  await load({ [LAST]: 'its own draft' }); await page.evaluate(() => localStorage.removeItem('t-hold'));
  await two.goto(new URL('/next/', page.url()).href); await two.getByText('echo:hello from the last chat', { exact: true }).waitFor({ timeout: 30000 });
  await two.waitForTimeout(800); assert.equal(await other.inputValue(), 'its own draft'); await page.bringToFront();
  await list(); await ime('hel'); await read(); await page.waitForTimeout(800); assert.equal(await other.inputValue(), 'its own draft', 'the other window took this one\'s words');
  await two.bringToFront(); await other.press('End'); await two.keyboard.type(' too'); await two.waitForTimeout(800); await page.bringToFront();
  await ime('hello'); await page.keyboard.press('Tab'); await value('its own draft\nhello', 'nothing of the other window');
  assert.equal(await other.inputValue(), 'its own draft too', 'nothing of this window');
  assert.deepEqual(errors, []);
});

test('a phone\'s /next: the chat list coming in the middle of a word does not double its letters', { timeout: 120000 }, async (t) => {
  const { page, errors, box, value, load, list, read, ime, whole, LAST } = await beforeTheList(t, 'next-word-list');
  await load({ [LAST]: 'its own draft' }); await read(); await page.waitForTimeout(500); await ime('hel');
  await list(); await page.waitForTimeout(500); assert.equal(await box.inputValue(), 'hel', 'the word was cut off');
  await ime('hello'); await whole('hello'); await page.keyboard.type(' you');
  await value('its own draft\nhello you', 'both, each letter once'); assert.deepEqual(errors, []);
});

test('a phone\'s /next with no chats: Send goes without the older draft read meanwhile, which stays in the box; a changed text says why it did not go', { timeout: 120000 }, async (t) => {
  const { page, errors, box, value, load, open, read, said, says } = await beforeTheList(t, 'next-first-send', true);
  let gate; await page.route((u) => u.pathname === '/chat', async (r) => { if (r.request().method() !== 'POST') return r.fallback(); await gate.promise; await r.continue().catch(() => {}); });
  gate = Promise.withResolvers(); await load({ '': 'older words' }); open(); await page.waitForTimeout(1500);
  await box.fill('go on'); await box.press('Enter'); await page.waitForTimeout(500); await read(); await page.waitForTimeout(500);
  assert.equal(await box.inputValue(), 'go on', 'the older draft waits for the send'); gate.resolve();
  await page.getByText('echo:go on', { exact: true }).waitFor({ timeout: 30000 }); await value('older words', 'the older draft stays');
  assert.deepEqual(await said(), ['go on']); assert.deepEqual(errors, []);
});

test('a phone\'s /next with no chats: words changed while the first chat is made are not sent, and it says so', { timeout: 120000 }, async (t) => {
  const { page, errors, box, value, load, open, read, said, says } = await beforeTheList(t, 'next-first-changed', true);
  const gate = Promise.withResolvers(); await page.route((u) => u.pathname === '/chat', async (r) => { if (r.request().method() !== 'POST') return r.fallback(); await gate.promise; await r.continue().catch(() => {}); });
  await load({}); open(); await read(); await page.waitForTimeout(1500);
  await box.fill('go on'); await box.press('Enter'); await page.waitForTimeout(500); await box.fill('no, wait'); gate.resolve();
  await says.getByText(/^Not sent: the words were changed/).waitFor({ timeout: 30000 }); await value('no, wait', 'the words stay');
  assert.deepEqual(await said(), []); assert.deepEqual(errors, []);
});

test('a phone\'s /next with no chats at first: a draft kept under no chat shows in the chat another window makes', { timeout: 120000 }, async (t) => {
  const { page, server, errors, value, load, open, read } = await beforeTheList(t, 'next-later-chat', true);
  await load({ '': 'kept of no chat' }); open(); await page.waitForTimeout(1500);
  await server.desk('/chat', 'POST', { provider: 'claude' }); await page.locator('[data-thread-chat]').first().waitFor({ timeout: 30000 }); await page.waitForTimeout(500);
  await read(); await value('kept of no chat', 'it is in that chat'); assert.deepEqual(errors, []);
});

test('a phone\'s /next: a box joined to five files is refused in words, and goes with four; a backward selection stays backward', { timeout: 120000 }, async (t) => {
  const { page, errors, box, value, load, list, read, send, says, said, LAST } = await beforeTheList(t, 'next-five-files');
  await load({ [LAST]: 'its own draft' });
  await page.evaluate((id) => new Promise((done) => { const o = indexedDB.open('p9-next-drafts', 2); o.onsuccess = () => { const db = o.result, tx = db.transaction('files', 'readwrite'); tx.objectStore('files').put([1, 2, 3, 4].map((n) => ({ name: `k${n}.txt`, data: btoa('file ' + n), mimeType: 'text/plain', file: true })), id); tx.oncomplete = () => { db.close(); done(); }; }; }), LAST);
  await page.reload(); await box.waitFor(); await page.waitForFunction(() => window.reading); await list(); await box.fill('one two three');
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByRole('button', { name: 'Attach file' }).first().click()]);
  await chooser.setFiles({ name: 'five.txt', mimeType: 'text/plain', buffer: Buffer.from('five') }); await page.getByText('five.txt').first().waitFor();
  await box.evaluate((el) => { el.focus(); el.setSelectionRange(4, 7, 'backward'); }); await read(); await value('its own draft\none two three', 'joined');
  assert.deepEqual(await box.evaluate((el) => [el.value.slice(el.selectionStart, el.selectionEnd), el.selectionDirection]), ['two', 'backward']);
  await send.click(); await says.getByText('Not sent: one message holds up to 4 pictures, 4 files and 12 MB. Take some out and press Send again.').waitFor();
  assert.equal(await box.inputValue(), 'its own draft\none two three', 'the words stay'); await storedUntil(page, { words: { [LAST]: 'its own draft\none two three' }, files: { [LAST]: ['k1.txt', 'k2.txt', 'k3.txt', 'k4.txt', 'five.txt'] }, sent: {} }, 'the files stay');
  await page.getByRole('button', { name: /^Remove .*five\.txt/ }).first().click(); await send.click();
  await page.getByText(/^echo:its own draft/).first().waitFor({ timeout: 30000 }); assert.equal((await said()).filter((x) => x.startsWith('its own draft')).length, 1);
  assert.deepEqual(errors, []);
});

test('a phone\'s /next: words typed with no chat open, after the only chat is deleted, stay in storage and are there after a reload', { timeout: 120000 }, async (t) => {
  const { page, errors } = await phoneWithChat(t, 'next-only-deleted'), box = page.locator('[data-slot="chat-dock"] textarea').first();
  await page.waitForTimeout(1000); await page.getByRole('button', { name: 'Open threads sidebar' }).click(); const drawer = page.getByRole('dialog', { name: 'Chats' });
  await drawer.locator('[data-slot="thread-more"]').first().click(); await page.getByRole('menuitem', { name: /^Delete/ }).click(); await page.getByRole('button', { name: 'Delete chat', exact: true }).click();
  await page.locator('[data-slot="sidebar-thread"]').first().waitFor({ state: 'detached' }); await page.keyboard.press('Escape'); await drawer.waitFor({ state: 'detached' }); await box.click();
  for (const part of ['one ', 'two ', 'three ', 'four']) { await page.keyboard.type(part); await page.waitForTimeout(600); }
  await storedUntil(page, { words: { '': 'one two three four' }, files: {}, sent: {} }, 'kept under no chat');
  await page.reload(); await box.waitFor(); await page.waitForTimeout(2000); assert.equal(await box.inputValue(), 'one two three four'); assert.deepEqual(errors, []);
});

test('a phone\'s /next with no chats at first: words typed there stay when another window\'s chat is opened and typed in, both also after a reload', { timeout: 120000 }, async (t) => {
  const { page, server, errors, box, value, load, open, read, go } = await beforeTheList(t, 'next-two-boxes', true);
  await load({}); open(); await read(); await page.waitForTimeout(1500); await box.fill('of no chat'); await page.waitForTimeout(800);
  const made = (await server.desk('/chat', 'POST', { provider: 'claude' })).body.conversation; await page.waitForTimeout(800); await go(made); await page.keyboard.press('Escape');
  await value('', 'the chat\'s own box'); await box.click(); await page.keyboard.type('of the chat'); await page.waitForTimeout(600); await page.keyboard.type(' too'); await page.waitForTimeout(800);
  await storedUntil(page, { words: { '': 'of no chat', [made]: 'of the chat too' }, files: {}, sent: {} }, 'each its own');
  await page.evaluate(() => localStorage.removeItem('t-hold')); await page.reload(); await box.waitFor(); await page.waitForTimeout(2000);
  const { words } = await storedBoxes(page); for (const x of ['of no chat', 'of the chat too']) assert.ok(Object.values(words).join('\n').includes(x), x + ' is gone: ' + JSON.stringify(words)); assert.deepEqual(errors, []);
});

// The browser refuses every write with this file in it, as when its storage is full.
test('a phone\'s /next: a joined box whose file storage refuses keeps the words typed after, and leaves nothing of one sent meanwhile', { timeout: 120000 }, async (t) => {
  const { page, errors, box, value, load, list, read, again, send, LAST } = await beforeTheList(t, 'next-join-refused');
  await page.addInitScript(() => { const put = IDBObjectStore.prototype.put; IDBObjectStore.prototype.put = function (v, k) { const tx = this.transaction; if (Array.isArray(v) && v.some((x) => x.name === 'big.txt')) tx.objectStore('files').get('x').onsuccess = () => tx.abort(); return put.call(this, v, k); }; });
  const early = async () => {
    await load({ [LAST]: 'its own draft' }); await list(); await box.fill('typed early');
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByRole('button', { name: 'Attach file' }).first().click()]);
    await chooser.setFiles({ name: 'big.txt', mimeType: 'text/plain', buffer: Buffer.from('big') }); await page.getByText('big.txt').first().waitFor(); await page.waitForTimeout(800);
  };
  await early(); await read(); await value('its own draft\ntyped early', 'joined'); await page.waitForTimeout(800);
  await box.press('End'); await page.keyboard.type(' and on'); await storedUntil(page, { words: { [LAST]: 'its own draft\ntyped early and on' }, files: {}, sent: {} }, 'the words without the file');
  await again(); await value('its own draft\ntyped early and on', 'after a reload');
  await early(); await send.evaluate((b) => { const at = setInterval(() => { if (!document.querySelector('[data-slot="chat-dock"] textarea').value.startsWith('its own')) return; clearInterval(at); b.click(); }, 0); }); await read();
  await page.getByText(/^echo:its own draft/).first().waitFor({ timeout: 30000 }); await storedUntil(page, { words: {}, files: {}, sent: {} }, 'nothing of what was sent'); assert.deepEqual(errors, []);
});

test('a phone\'s /next: words left by several starts killed before the read come back in the order typed', { timeout: 120000 }, async (t) => {
  const { page, errors, box, value, load, list, again } = await beforeTheList(t, 'next-four-starts'); await load({}); await list();
  for (const [i, word] of ['one', 'two', 'three', 'four'].entries()) { if (i) { await page.reload(); await box.waitFor(); await page.waitForFunction(() => window.reading); } await box.fill(word); await page.waitForTimeout(800); }
  await again(); await value('one\ntwo\nthree\nfour', 'in the order typed'); assert.deepEqual(errors, []);
});

test('a phone\'s /next: a deleted chat\'s draft leaves storage also when the boxes come in at two moments', { timeout: 120000 }, async (t) => {
  const { page, errors, value, load, list, read, LAST } = await beforeTheList(t, 'next-two-moments'), GONE = '00000000-0000-4000-8000-000000000000';
  await load({}); await list(); await read(); await page.waitForFunction((id) => localStorage.getItem('p9-phone-cache-v1')?.includes(id), LAST, { timeout: 20000 });
  await page.addInitScript((saved) => localStorage.setItem('p9-phone-cache-v1', saved), await page.evaluate(() => localStorage.getItem('p9-phone-cache-v1')));
  await load({ [GONE]: 'of a deleted chat', '': 'kept of no chat' }); await read(); await page.waitForTimeout(800); await list(); await value('kept of no chat', 'in the chat opened');
  await storedUntil(page, { words: { [LAST]: 'kept of no chat' }, files: {}, sent: {} }, 'nothing of the deleted chat'); assert.deepEqual(errors, []);
});

test('a phone\'s /next: a file already sent does not come back with the next words after a page killed between the two deletes', { timeout: 120000 }, async (t) => {
  const { page, errors, box, load, list, read, again, LAST } = await beforeTheList(t, 'next-sent-file'); await load({});
  await page.evaluate((id) => new Promise((done) => { localStorage.setItem('p9-next-drafts-cleared', JSON.stringify({ [id]: 'sent' })); const o = indexedDB.open('p9-next-drafts', 2); o.onsuccess = () => { const db = o.result, tx = db.transaction('files', 'readwrite'); tx.objectStore('files').put([{ name: 'sent.txt', data: btoa('sent'), mimeType: 'text/plain', file: true }], id); tx.oncomplete = () => { db.close(); done(); }; }; }), LAST);
  await page.reload(); await box.waitFor(); await page.waitForFunction(() => window.reading); await list(); await read(); await page.waitForTimeout(500);
  await box.fill('new words'); await storedUntil(page, { words: { [LAST]: 'new words' }, files: {}, sent: {} }, 'no file with them');
  await again(); assert.equal(await page.getByText('sent.txt').count(), 0); assert.equal(await box.inputValue(), 'new words'); assert.deepEqual(errors, []);
});

test('a phone\'s /next: 0.1.8\'s words for a chat with a sent mark left behind are still there after a reload', { timeout: 120000 }, async (t) => {
  const { page, errors, box, value, load, list, read, again, LAST } = await beforeTheList(t, 'next-old-marked'); await load({});
  await page.evaluate((id) => { localStorage.setItem('p9-next-drafts-cleared', JSON.stringify({ [id]: 'sent' })); localStorage.setItem('p9-draft', JSON.stringify({ id, text: 'typed in 0.1.8' })); }, LAST);
  await page.reload(); await box.waitFor(); await page.waitForFunction(() => window.reading); await list(); await read(); await value('typed in 0.1.8', 'shown once');
  await page.waitForTimeout(800); assert.deepEqual((await storedBoxes(page)).words, { [LAST]: 'typed in 0.1.8' }, 'gone from storage');
  await again(); assert.equal(await box.inputValue(), 'typed in 0.1.8', 'gone after a reload'); assert.deepEqual(errors, []);
});

// Storage refuses the join 1.5 s late, and takes what is typed meanwhile. Then the page is killed with nothing more written.
test('a phone\'s /next: a join refused late, typed on meanwhile, does not show words twice on the next start', { timeout: 120000 }, async (t) => {
  const { page, errors, box, value, load, list, read, again, LAST } = await beforeTheList(t, 'next-join-late'); await load({ [LAST]: 'its own draft' });
  await page.evaluate(() => {
    const real = IDBDatabase.prototype.transaction;
    IDBDatabase.prototype.transaction = function (...a) {
      const tx = real.apply(this, a); if (window.refused !== undefined || a[1] !== 'readwrite' || !Array.isArray(a[0])) return tx;
      window.refused = false; const end = Date.now() + 1500, s = tx.objectStore('chats');
      const hold = () => { if (Date.now() < end) s.get('x').onsuccess = hold; else { tx.abort(); window.refused = true; } }; hold(); return tx;
    };
  });
  await box.fill('typed early'); await list(); await page.waitForTimeout(600); await read(); await value('its own draft\ntyped early', 'joined');
  await box.press('End'); await page.keyboard.type(' and on'); await page.waitForFunction(() => window.refused); await page.waitForTimeout(600);
  await storedUntil(page, { words: { [LAST]: 'its own draft\ntyped early and on' }, files: {}, sent: {} }, 'one record');
  await page.evaluate(() => { for (const k of ['pagehide', 'visibilitychange']) addEventListener(k, (e) => e.stopImmediatePropagation(), true); }); // killed: no last write
  await again(); assert.equal(await box.inputValue(), 'its own draft\ntyped early and on'); assert.deepEqual(errors, []);
});

// Every read a signed-out phone still makes is refused. The login page's answer is held by the test, as on a slow network.
// The page answers no evaluate while that load is held, so what happens in it is set up before the sign-out.
test('a phone\'s /next asks for the login page once, however many requests are refused while it loads, and again once the browser brought it back', { timeout: 120000 }, async (t) => {
  const { page } = await phoneWithChat(t, 'next-login-once', { serviceWorkers: 'block' });
  const log = []; let open;
  const held = new Promise((r) => { open = r; });
  await page.route((u) => u.pathname === '/login', async (r) => { log.push('asked'); await held; await r.continue().catch(() => {}); });
  page.on('console', (m) => { if (m.text().startsWith('TEST ')) log.push(m.text().slice(5)); });
  const until = async (what, ok, ms) => { for (const end = Date.now() + ms; !ok(); await page.waitForTimeout(50)) assert.ok(Date.now() < end, `not ${what}: ${log}`); };
  await page.evaluate(() => {
    const real = window.fetch.bind(window), t0 = Date.now(), p0 = performance.now(), pause = (ms) => new Promise((r) => setTimeout(r, ms));
    Date.now = () => t0 + (performance.now() - p0) / 100; // the minute after which it is asked for anyway never comes here
    let poll = false, refused = 0, back = false, late;
    const release = new Promise((r) => { late = r; });
    window.fetch = async (...args) => {
      const first = !poll && String(args[0]?.url ?? args[0]).includes('/chat/events'); if (first) poll = true;
      const r = await real(...args);
      // A poll sent while signed in, whose good answer arrives when the login page was already asked for.
      if (first) { console.log('TEST poll ' + r.status); await release; return r; }
      if (r.status === 401 && sessionStorage.getItem('p9-ended')) {
        refused++;
        if (refused === 3) { console.log('TEST late'); late(); }
        if (refused === 6) { back = true; console.log('TEST back'); window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })); }
        if (back) await pause(500);
      }
      return r;
    };
  });
  await until('polled', () => log.length, 30000);
  await page.context().clearCookies();
  await until('asked again', () => log.filter((x) => x === 'asked').length > 1, 70000);
  assert.deepEqual(log, ['poll 200', 'asked', 'late', 'back', 'asked']);
  open();
  await page.waitForURL(/\/login/, { timeout: 30000 });
});

// The send box: one tap sends and keeps the box, an empty box sends nothing, text typed mid-turn turns Stop back into
// Send and goes as one steer with no cancel, text the box got with no input event goes on the Stop tap, and a Stop from
// another device leaves the box sending to this chat.
test('a phone\'s /next send box sends on one tap, steers mid-turn without a cancel, and still sends after a Stop elsewhere', { timeout: 120000 }, async (t) => {
  const { server, page, errors, chat } = await phoneWithChat(t, 'next-send-box');
  const dock = page.locator('[data-slot="chat-dock"]'), box = dock.locator('textarea[aria-label="Message composer"]');
  const mark = (name) => dock.getByRole('button', { name, exact: true });
  const posts = [];
  page.on('request', (r) => { const at = new URL(r.url()).pathname; if (r.method() === 'POST' && [`/chat/${chat}/prompt`, `/chat/${chat}/cancel`].includes(at)) posts.push([at.slice(chat.length + 7), r.postDataJSON()?.text ?? null]); });
  await box.fill('one tap');
  await mark('Send').click();
  await page.getByText('echo:one tap', { exact: true }).waitFor({ timeout: 30000 });
  assert.equal(await box.inputValue(), '');
  assert.equal(await box.evaluate((el) => el === document.activeElement), true, 'the box keeps the focus for the next message');
  assert.equal(await mark('Send').isDisabled(), true, 'an empty box has nothing to send');
  await mark('Send').click({ force: true });
  await page.waitForTimeout(500);
  assert.deepEqual(posts, [['prompt', 'one tap']], 'a tap on an empty box sends nothing');
  // Typed while a send is on its way: the box keeps every word, whatever the send's answer does when it lands.
  let release; const held = new Promise((r) => { release = r; });
  await page.route((u) => u.pathname === `/chat/${chat}/prompt`, async (r) => { await held; await r.continue(); }, { times: 1 });
  await box.fill('look');
  await box.press('Enter');
  await box.pressSequentially('up failed');
  release();
  await page.getByText('echo:look', { exact: true }).waitFor({ timeout: 30000 });
  await page.waitForTimeout(300);
  assert.equal(await box.inputValue(), 'up failed', 'nothing typed during the send is cut or lost');
  await box.fill('');
  // Mid-turn: the mark is Stop until text is typed, then Send, and the text goes in as a steer.
  await box.fill('tools 3');
  await box.press('Enter');
  await mark('Stop').waitFor({ timeout: 30000 });
  await box.fill('steer me');
  await mark('Send').waitFor({ timeout: 5000 });
  await mark('Send').click();
  await page.getByText('got:steer me', { exact: true }).waitFor({ timeout: 30000 });
  assert.deepEqual(posts.slice(2), [['prompt', 'tools 3'], ['prompt', 'steer me']], 'one steer, no cancel');
  await mark('Send').waitFor({ timeout: 30000 });
  // Stopped from the desk mid-turn: the phone's box still sends to this chat.
  await box.fill('slow');
  await box.press('Enter');
  await mark('Stop').waitFor({ timeout: 30000 });
  // Text in the box with no input event (a keyboard's late commit) leaves the mark at Stop: the tap sends it, nothing is stopped.
  // The keyboard commits on the tap itself, so the text lands in that click, ahead of P9's handler: set earlier, any
  // re-render of the box in between resets it to the empty draft and the test taps an empty box.
  await page.evaluate(() => addEventListener('click', () => { document.querySelector('[data-slot="chat-dock"] textarea[aria-label="Message composer"]').value = 'nudge'; }, { once: true, capture: true }));
  await mark('Stop').click();
  await page.getByText('nudge', { exact: true }).waitFor({ timeout: 15000 });
  await page.waitForTimeout(500);
  assert.deepEqual(posts.slice(4), [['prompt', 'slow'], ['prompt', 'nudge']], 'the tap sent the text and stopped nothing');
  assert.equal(await box.inputValue(), '');
  assert.equal((await server.desk(`/chat/${chat}/cancel`, 'POST', { reason: 'desk' })).status < 300, true);
  await mark('Send').waitFor({ timeout: 30000 });
  await box.fill('after the stop');
  await box.press('Enter');
  await page.getByText(/^(echo|got):after the stop$/).first().waitFor({ timeout: 30000 }); // the held nudge may still be running
  assert.deepEqual(posts.at(-1), ['prompt', 'after the stop']);
  await shot(page, 'phone-next-send-box');
  assert.deepEqual(errors, []);
});

test('a phone\'s /next keeps the status line off the chat screen and shows it at the foot of the drawer', { timeout: 120000 }, async (t) => {
  const { page, errors } = await phoneWithChat(t, 'next-status-drawer');
  await shot(page, 'phone-next-chat');
  const onChat = { bar: await page.locator('[data-slot="status-bar"]').count(), words: await page.getByText(/^(Chat live|\d+ running)$/).count() };
  await page.getByRole('button', { name: 'Open threads sidebar' }).click();
  const drawer = page.getByRole('dialog', { name: 'Chats' });
  await drawer.waitFor();
  await page.evaluate(() => Promise.allSettled(document.getAnimations().map((x) => x.finished)));
  await shot(page, 'phone-next-drawer');
  assert.deepEqual(onChat, { bar: 0, words: 0 }, 'no status line, Chat live or N running on the chat screen');
  const status = drawer.locator('[data-slot="status-bar"]');
  await status.locator('[data-slot="chat-feed"]', { hasText: 'Chat live' }).waitFor({ timeout: 15000 });
  assert.match(await status.locator('[data-slot="run-count"]').innerText(), /^\d+ running$/);
  // At the foot: the drawer's last row, under everything else in it.
  const above = await status.evaluate((s) => {
    const top = s.getBoundingClientRect().top;
    return [...s.closest('[role="dialog"]').querySelectorAll('button, a, span')].filter((e) => !s.contains(e) && e.getBoundingClientRect().height && e.getBoundingClientRect().bottom > top + 1).map((e) => e.textContent.trim() || e.ariaLabel);
  });
  assert.deepEqual(above, [], 'nothing in the drawer below the status line');
  assert.ok((await status.boundingBox()).y + 24 <= 844, 'the status line is on the screen');
  assert.deepEqual(await sticksOut(page, '[role="dialog"]'), []);
  assert.deepEqual(errors, []);
});

test('a phone\'s /next bottom nav has Terminal and Bento, and each opens its view', { timeout: 120000 }, async (t) => {
  const { page, errors } = await phoneWithChat(t, 'next-terminal-bento');
  const nav = page.locator('[data-slot="phone-nav"]');
  const tab = (name) => nav.getByRole('button', { name, exact: true });
  assert.deepEqual(await nav.getByRole('button').allInnerTexts(), ['Chat', 'Usage', 'Library', 'Files', 'Terminal', 'Bento']);
  await tab('Terminal').click();
  assert.equal(await tab('Terminal').getAttribute('aria-current'), 'page');
  const term = page.locator('[data-slot="dev-terminal"]');
  await term.waitFor({ timeout: 15000 });
  assert.equal(await page.locator('[data-slot="chat-dock"]').count(), 0, 'no message box under the terminal');
  // A shell on the daemon: what is typed runs there. (A machine without tmux says so instead.)
  await page.waitForFunction(() => document.querySelector('[data-slot="dev-terminal-note"]') || document.querySelector('[data-slot="dev-terminal-screen"] .xterm'), null, { timeout: 20000 });
  if (await page.locator('[data-slot="dev-terminal-note"]').count()) assert.match(await page.locator('[data-slot="dev-terminal-note"]').innerText(), /tmux/);
  else {
    await term.locator('[data-slot="terminal-keys"]').getByRole('button', { name: 'Esc', exact: true }).waitFor();
    await page.waitForFunction(() => document.querySelector('[data-slot="dev-terminal-state"]')?.textContent && !document.querySelector('[data-slot="terminal-keys"] button[disabled]'), null, { timeout: 20000 });
    await page.locator('[data-slot="dev-terminal-screen"]').click();
    await page.keyboard.type('echo phone-$((6*7))\n');
    await page.waitForFunction(() => /phone-42/.test(document.querySelector('[data-slot="dev-terminal-screen"]').textContent), null, { timeout: 20000 });
  }
  const fill = await term.evaluate((e) => ({ bottom: e.getBoundingClientRect().bottom, nav: document.querySelector('[data-slot="phone-nav"]').getBoundingClientRect().top }));
  assert.ok(fill.nav - fill.bottom < 64, 'the terminal fills the screen down to the nav: ' + JSON.stringify(fill));
  await shot(page, 'phone-next-terminal');
  await tab('Bento').click();
  assert.equal(await tab('Bento').getAttribute('aria-current'), 'page');
  await page.locator('[data-slot="phone-bento"] .k9-root').waitFor({ timeout: 15000 });
  await page.waitForFunction(() => document.querySelector('[data-slot="phone-bento"] .k9-root')?.childElementCount > 0, null, { timeout: 20000 });
  assert.equal(await term.count(), 0, 'the terminal left with its tab');
  // The desktop's board, Omakase too (the bar draws after the first tiles); Edit layout is hidden this narrow.
  await page.locator('[data-slot="phone-bento"] [data-k9="omakase"]').waitFor({ timeout: 15000 });
  assert.equal(await page.locator('[data-slot="phone-bento"] [data-k9="edit"]').isVisible(), false, 'no Edit layout on a phone');
  await page.waitForTimeout(1000);
  await shot(page, 'phone-next-bento');
  // Back from Bento by a search pick (not the Chat tab): the chat shows with its message box, which takes a tap.
  await page.getByRole('button', { name: 'Search chats' }).click();
  await page.locator('input[aria-label="Search chats"]').fill('hello from the desk');
  await page.locator('[data-slot="command-item"]', { hasText: 'hello from the desk' }).first().click({ timeout: 30000 });
  await page.getByText('echo:hello from the desk', { exact: true }).waitFor();
  assert.equal(await page.locator('[data-slot="phone-bento"]').count(), 0, 'Bento closed for the picked chat');
  assert.equal(await tab('Chat').getAttribute('aria-current'), 'page');
  const box = page.locator('[data-slot="chat-dock"] textarea');
  await box.click();
  assert.equal(await page.evaluate(() => document.activeElement === document.querySelector('[data-slot="chat-dock"] textarea')), true, 'the message box has the focus');
  assert.deepEqual(errors, []);
});

// The terminal's code (xterm, a third of the page's JS) is its own file, loaded when Terminal opens. When that load fails,
// Terminal says so, and opening it again loads it.
test('a phone\'s /next Terminal whose code did not load says so, and loads it when opened again', { timeout: 120000 }, async (t) => {
  const astro = path.join(root, 'apps/web/dist/_astro');
  const termFiles = [];
  for (const file of await readdir(astro)) if (file.endsWith('.js') && (await readFile(path.join(astro, file), 'utf8')).includes('xterm-helper-textarea')) termFiles.push(file);
  assert.ok(termFiles.length, 'the built terminal file');
  // The page's service worker would serve the file past the test's route.
  const { page } = await phoneWithChat(t, 'next-terminal-retry', { serviceWorkers: 'block' });
  let failed = 0;
  await page.route((url) => termFiles.some((file) => url.pathname.endsWith('/_astro/' + file)), (route) => { failed++; return route.abort(); });
  const tab = (name) => page.locator('[data-slot="phone-nav"]').getByRole('button', { name, exact: true });
  await tab('Terminal').click();
  await page.locator('[data-slot="dev-terminal-state"]', { hasText: 'Terminal did not load. Open it again to retry' }).waitFor({ timeout: 20000 });
  assert.ok(failed >= 1, 'the terminal file was asked for and failed');
  assert.equal(await page.locator('[data-slot="dev-terminal-screen"] .xterm').count(), 0);
  await page.unrouteAll();
  await tab('Chat').click();
  await tab('Terminal').click();
  await page.waitForFunction(() => document.querySelector('[data-slot="dev-terminal-note"]') || document.querySelector('[data-slot="dev-terminal-screen"] .xterm'), null, { timeout: 20000 });
  assert.notEqual(await page.locator('[data-slot="dev-terminal-state"]').innerText(), 'Terminal did not load. Open it again to retry');
});

test('a phone\'s /next Terminal pastes, copies, and picks, makes and stops terminals, at 360 and 390 px', { timeout: 120000 }, async (t) => {
  const { server, page, errors } = await phoneWithChat(t, 'next-terminal-picker');
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write'], { origin: server.origin });
  await page.locator('[data-slot="phone-nav"]').getByRole('button', { name: 'Terminal', exact: true }).click();
  const term = page.locator('[data-slot="dev-terminal"]'), screen = page.locator('[data-slot="dev-terminal-screen"]');
  const shows = (text) => page.waitForFunction((x) => document.querySelector('[data-slot="dev-terminal-screen"] .xterm-rows')?.textContent.includes(x), text, { timeout: 20000 });
  const connected = () => page.waitForFunction(() => document.querySelector('[data-slot="dev-terminal-state"]')?.textContent === 'Connected', null, { timeout: 20000 });
  await connected();
  // Paste: the clipboard goes in on the tap, and Enter runs it. A phone's terminal has P9_PHONE=1 (start.phone).
  await page.evaluate(() => navigator.clipboard.writeText('echo paste-$((6*7))-$P9_PHONE'));
  await term.getByRole('button', { name: 'Paste', exact: true }).click();
  await shows('echo paste-$((6*7))-$P9_PHONE');
  await screen.click();
  await page.keyboard.press('Enter');
  await shows('paste-42-1');
  // The copy sheet: a double tap opens the terminal's text to select and copy.
  const cdp = await page.context().newCDPSession(page), box = await screen.boundingBox(), at = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  for (let i = 0; i < 2; i++) { await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [at] }); await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }); await page.waitForTimeout(80); }
  const sheet = page.getByRole('dialog', { name: 'Copy from terminal' });
  await sheet.waitFor({ timeout: 5000 });
  assert.match(await sheet.locator('pre').innerText(), /paste-42/);
  assert.ok(await sheet.getByRole('button', { name: 'Copy all', exact: true }).isVisible());
  assert.deepEqual(await sticksOut(page, '[data-slot="terminal-copy"]'), [], 'the copy sheet fits at 390');
  await shot(page, 'phone-next-terminal-copy');
  await page.keyboard.press('Escape');
  await sheet.waitFor({ state: 'detached' });
  // The picker: New makes a second running terminal, listed in it; Stop ends the open one, which leaves the picker.
  const picker = page.locator('[data-slot="terminal-picker"]'), choose = term.getByRole('button', { name: 'Choose terminal' });
  const listed = async () => { await choose.click(); await picker.waitFor(); const n = await picker.getByRole('menuitemradio').count(); await page.keyboard.press('Escape'); await picker.waitFor({ state: 'detached' }); return n; };
  assert.equal(await listed(), 1);
  const first = (await server.desk('/terminals')).body.terminals.filter((x) => x.state === 'running').map((x) => x.id);
  await term.getByRole('button', { name: 'New terminal' }).click();
  await page.waitForFunction(() => document.querySelector('[data-slot="dev-terminal-screen"] .xterm-rows') && !/paste-42/.test(document.querySelector('[data-slot="dev-terminal-screen"] .xterm-rows').textContent), null, { timeout: 20000 });
  await connected();
  const running = () => server.desk('/terminals').then((r) => r.body.terminals.filter((x) => x.state === 'running').map((x) => x.id));
  const made = (await running()).filter((id) => !first.includes(id));
  assert.equal(made.length, 1, 'New made one terminal');
  await choose.click();
  await picker.waitFor();
  assert.equal(await picker.getByRole('menuitemradio').count(), 2, 'both terminals are in the picker');
  assert.equal(await picker.getByRole('menuitemradio', { checked: true }).count(), 1);
  // Two terminals made within the same minute read apart (two made in the same second share a name: by id they are still two), and
  // the picker's time is the button's, in one format.
  const names = await picker.getByRole('menuitemradio').allInnerTexts(), open = (await choose.innerText()).replace('Terminal · ', '').trim();
  const seconds = (await server.desk('/terminals')).body.terminals.filter((x) => x.id === first[0] || x.id === made[0]).map((x) => Math.floor(x.created / 1000));
  assert.equal(seconds.length, 2);
  assert.equal(new Set(names).size, new Set(seconds).size, 'the two terminals read apart: ' + names.join(' | '));
  assert.ok((await picker.getByRole('menuitemradio', { checked: true }).innerText()).includes(open), `the button's ${open} is in the open terminal's picker name`);
  for (const width of [360, 390]) {
    await page.setViewportSize({ width, height: 844 });
    await page.evaluate(() => Promise.allSettled(document.getAnimations().map((x) => x.finished)));
    // Its bar and key row (xterm keeps its own measuring spans off to the side).
    const out = await term.evaluate((d) => { const r = d.getBoundingClientRect(); return [...d.querySelectorAll('button, [data-slot="dev-terminal-state"]')]
      .map((e) => [e.textContent.trim() || e.ariaLabel, e.getBoundingClientRect()]).filter(([, b]) => b.left < Math.max(0, r.left) - 1 || b.right > Math.min(innerWidth, r.right) + 1).map(([n]) => n); });
    assert.deepEqual(out, [], `the terminal's bar and keys fit at ${width}`);
    for (const name of ['Choose terminal', 'New terminal', 'Stop terminal']) assert.ok(await term.getByRole('button', { name }).isVisible(), name + ' at ' + width);
  }
  await shot(page, 'phone-next-terminal-picker');
  await page.keyboard.press('Escape');
  await picker.waitFor({ state: 'detached' });
  await term.getByRole('button', { name: 'Stop terminal' }).click();
  for (let i = 0; i < 100 && (await running()).includes(made[0]); i++) await new Promise((r) => setTimeout(r, 100));
  assert.deepEqual(await running(), first, 'Stop ended the new terminal');
  await connected();
  await shows('paste-42'); // the first terminal is open again
  assert.equal(await listed(), 1, 'the stopped terminal left the picker');
  // Offline (as the old phone page): the terminal closes and says so, New and Stop wait; back online, it opens again.
  const state = () => page.locator('[data-slot="dev-terminal-state"]').innerText();
  const net = (on) => page.evaluate((v) => { Object.defineProperty(navigator, 'onLine', { get: () => v, configurable: true }); dispatchEvent(new Event(v ? 'online' : 'offline')); }, on);
  await net(false);
  await page.waitForFunction(() => document.querySelector('[data-slot="dev-terminal-state"]')?.textContent === 'Offline: closed', null, { timeout: 5000 });
  assert.deepEqual([await term.getByRole('button', { name: 'New terminal' }).isDisabled(), await term.getByRole('button', { name: 'Stop terminal' }).isDisabled()], [true, true], 'New and Stop wait offline');
  assert.equal(await term.getByRole('button', { name: 'Refresh', exact: true }).count(), 0, 'no Refresh while offline');
  assert.ok(await page.locator('[data-slot="dev-terminal-state"]').evaluate((e) => e.scrollWidth <= e.clientWidth), 'the offline words are whole at 390');
  await shot(page, 'phone-next-terminal-offline');
  await net(true);
  await connected();
  assert.equal(await state(), 'Connected');
  assert.deepEqual([await term.getByRole('button', { name: 'New terminal' }).isDisabled(), await term.getByRole('button', { name: 'Stop terminal' }).isDisabled()], [false, false]);
  assert.deepEqual(errors, []);
});

test('a phone\'s /next part whose code did not load says so in its place with Try again, and the rest of the window stays', { timeout: 120000 }, async (t) => {
  // The service worker would serve the chunk past page.route.
  const { page } = await phoneWithChat(t, 'next-part-failed', { serviceWorkers: 'block' });
  const chunk = /\/phone-board[-.][^/]*\.js(\?.*)?$/;
  await page.route(chunk, (route) => route.abort());
  const nav = page.locator('[data-slot="phone-nav"]');
  await nav.getByRole('button', { name: 'Bento', exact: true }).click();
  const failed = page.locator('[data-slot="part-failed"]');
  await failed.waitFor({ timeout: 15000 });
  assert.equal(await failed.getAttribute('role'), 'alert');
  assert.match(await failed.innerText(), /^This part of P9 did not load\.\s*Try again$/);
  assert.ok(await nav.isVisible(), 'the bottom nav is still there');
  await shot(page, 'phone-next-part-failed');
  // Try again while it still fails: the line stays, and its button comes back.
  await failed.getByRole('button', { name: 'Try again' }).click();
  await page.waitForTimeout(500);
  assert.ok(await failed.getByRole('button', { name: 'Try again' }).isEnabled());
  // Back on the network: Try again loads it, and the next visit has it at once.
  await page.unrouteAll();
  await failed.getByRole('button', { name: 'Try again' }).click();
  await page.locator('[data-slot="phone-bento"] .k9-root').waitFor({ timeout: 15000 });
  assert.equal(await failed.count(), 0);
  await nav.getByRole('button', { name: 'Chat', exact: true }).click();
  await nav.getByRole('button', { name: 'Bento', exact: true }).click();
  await page.locator('[data-slot="phone-bento"] .k9-root').waitFor({ timeout: 15000 });
  assert.equal(await failed.count(), 0, 'a later visit gets the loaded part');
});

test('a phone\'s /next whose chat dialogs did not load says nothing until one is asked for', { timeout: 120000 }, async (t) => {
  const { page } = await phoneWithChat(t, 'next-dialogs-failed', { serviceWorkers: 'block' });
  await page.route(/\/chat-dialogs[-.][^/]*\.js(\?.*)?$/, (route) => route.abort());
  await page.reload();
  await page.getByText('echo:hello from the desk', { exact: true }).waitFor({ timeout: 30000 });
  const failed = page.locator('[data-slot="part-failed"]');
  await failed.waitFor({ state: 'attached', timeout: 15000 });
  assert.equal(await failed.isVisible(), false, 'no line nobody asked for');
  await page.getByRole('button', { name: 'Open threads sidebar' }).click();
  const drawer = page.getByRole('dialog', { name: 'Chats' });
  await drawer.getByRole('button', { name: /^More for / }).first().click();
  await page.getByRole('menuitem', { name: 'Rename…' }).click();
  await failed.waitFor({ state: 'visible', timeout: 5000 });
  await page.unrouteAll();
  await page.keyboard.press('Escape'); // the Chats drawer, over the line
  await drawer.waitFor({ state: 'detached', timeout: 5000 });
  await failed.getByRole('button', { name: 'Try again' }).click();
  await page.locator('[data-slot="rename-chat"]').waitFor({ timeout: 15000 });
});

test('a phone\'s /next Terminal: the shell gets the phone\'s width, hostile output stays text, keys typed offline or older than their lease never run, and a locked phone\'s terminal closes', { timeout: 120000 }, async (t) => {
  const { server, page, errors } = await phoneWithChat(t, 'next-terminal-guard');
  const context = page.context();
  await page.locator('[data-slot="phone-nav"]').getByRole('button', { name: 'Terminal', exact: true }).click();
  const term = page.locator('[data-slot="dev-terminal"]'), rows = '[data-slot="dev-terminal-screen"] .xterm-rows';
  const screen = () => page.locator(rows).innerText();
  const shows = (text) => page.waitForFunction(([r, x]) => document.querySelector(r)?.textContent.includes(x), [rows, text], { timeout: 20000 });
  const stateIs = (re) => page.waitForFunction((src) => new RegExp(src).test(document.querySelector('[data-slot="dev-terminal-state"]')?.textContent ?? ''), re.source, { timeout: 20000 });
  const connected = () => stateIs(/^Connected$/);
  const type = async (line) => { await page.locator('[data-slot="dev-terminal-screen"]').click(); await page.keyboard.type(line); await page.keyboard.press('Enter'); };
  const refresh = async () => { await term.getByRole('button', { name: 'Refresh', exact: true }).click(); await connected(); };
  await connected();
  // Typed on the phone, run by the shell; the echo (not the typed line) holds the joined marker.
  await type('echo P9-PHONE-4""2');
  await shows('P9-PHONE-42');
  // The shell sees the phone's width, and a wider screen widens it.
  const cols = async () => Number([...(await screen()).matchAll(/COLS-(\d+)-END/g)].at(-1)?.[1]);
  await type('echo COLS-$(tput cols)-END');
  await page.waitForFunction((r) => /COLS-\d+-END/.test(document.querySelector(r)?.textContent), rows, { timeout: 10000 });
  const narrow = await cols();
  assert.ok(narrow >= 20 && narrow < 60, 'phone columns ' + narrow);
  await page.setViewportSize({ width: 844, height: 390 });
  await page.waitForTimeout(300);
  await type('clear; echo COLS-$(tput cols)-END');
  await page.waitForFunction(([r, old]) => { const m = /COLS-(\d+)-END/.exec(document.querySelector(r).textContent); return m && Number(m[1]) !== old; }, [rows, narrow], { timeout: 10000 });
  assert.ok((await cols()) > narrow, 'a wider screen gives more columns');
  await page.setViewportSize({ width: 390, height: 844 });
  // Hostile output is text: no script runs, OSC 52 does not write the clipboard, the markup shows literally, and an
  // OSC 8 link, hovered and tapped, opens nothing (xterm's core would confirm and then window.open).
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: server.origin });
  await page.evaluate(() => navigator.clipboard.writeText('clipboard-before'));
  await page.evaluate(() => {
    const calls = window.p9calls = { clip: 0, confirm: 0, open: 0 };
    const write = navigator.clipboard.writeText.bind(navigator.clipboard);
    navigator.clipboard.writeText = (text) => { calls.clip++; return write(text); };
    window.confirm = () => { calls.confirm++; return true; };
    window.open = () => { calls.open++; return null; };
  });
  await type("clear; printf '<img src=x onerror=window.p9pwn=1>\\x1b]52;c;cDlwd24=\\x07%s-OK\\n' HOSTILE");
  await shows('HOSTILE-OK');
  assert.ok((await screen()).includes('<img src=x onerror=window.p9pwn=1>'));
  assert.equal(await page.evaluate(() => window.p9pwn), undefined);
  assert.equal(await page.locator('[data-slot="dev-terminal-screen"] img').count(), 0);
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), 'clipboard-before');
  // The typed line holds '%s-OK' and 'LINK' apart, so the wait cannot return on the typed line.
  await type("clear; printf '\\x1b]8;;https://attacker.example/\\x07TAPLINK\\x1b]8;;\\x07 %s-OK\\n' LINK");
  await shows('LINK-OK');
  const link = await page.locator(rows + ' span', { hasText: 'TAPLINK' }).first().boundingBox();
  await page.mouse.move(link.x + 5, link.y + link.height / 2);
  await page.mouse.move(link.x + 15, link.y + link.height / 2);
  await page.mouse.down(); await page.mouse.up();
  await page.waitForTimeout(300);
  assert.deepEqual(await page.evaluate(() => window.p9calls), { clip: 0, confirm: 0, open: 0 });
  // Keys typed while offline are dropped, not sent when the terminal comes back.
  const net = (on) => page.evaluate((v) => { Object.defineProperty(navigator, 'onLine', { get: () => v, configurable: true }); dispatchEvent(new Event(v ? 'online' : 'offline')); }, on);
  await net(false);
  await stateIs(/^Offline/);
  await page.locator('[data-slot="dev-terminal-screen"]').click(); await page.keyboard.type('echo P9-OFF-4""2'); await page.keyboard.press('Enter');
  await net(true);
  await connected();
  await type('echo P9-ON-4""2');
  await shows('P9-ON-42');
  assert.ok(!(await screen()).includes('P9-OFF'), 'an offline key reached the shell');
  // A stalled page: a paste whose input event is 6.5 s older than the newest lease goes out with the lease the page held
  // when it happened, so the daemon refuses it (4408) rather than running it with a fresh lease.
  const area = '[data-slot="dev-terminal-screen"] .xterm-helper-textarea';
  await page.evaluate(async (sel) => {
    const data = new DataTransfer(); data.setData('text/plain', 'echo P9-STALL-4""2\r');
    const old = new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true });
    await new Promise((resolve) => setTimeout(resolve, 6500));
    document.querySelector(sel).dispatchEvent(old);
  }, area);
  await stateIs(/^Closed/);
  await refresh();
  await type('echo P9-AFTER-4""2');
  await shows('P9-AFTER-42');
  assert.ok(!(await screen()).includes('P9-STALL-42'), 'an input event older than its lease reached the shell');
  // IME text: the composition ended 6.5 s before a keydown forces xterm to send it; it goes out stamped with the
  // compositionend time, so it never reaches the shell. Then the same with a keydown 229 queued first.
  for (const [marker, key] of [['IME', { key: 'Enter', code: 'Enter', keyCode: 13 }], ['TWO', { key: 'Process', keyCode: 229 }]]) {
    await page.evaluate(async ([sel, marker, key]) => {
      const box = document.querySelector(sel), text = 'echo P9-' + marker + '-4""2' + (marker === 'TWO' ? '\r' : '');
      box.focus();
      box.dispatchEvent(new CompositionEvent('compositionstart', { data: '', bubbles: true }));
      box.value += text; box.selectionStart = box.selectionEnd = box.value.length;
      box.dispatchEvent(new CompositionEvent('compositionupdate', { data: text, bubbles: true }));
      await new Promise((resolve) => setTimeout(resolve, 50));
      const down = new KeyboardEvent('keydown', { ...key, bubbles: true, cancelable: true });
      const ended = new CompositionEvent('compositionend', { data: text, bubbles: true });
      await new Promise((resolve) => setTimeout(resolve, 6500));
      if (marker === 'IME') { box.dispatchEvent(ended); box.dispatchEvent(down); } else { box.dispatchEvent(down); box.dispatchEvent(ended); }
    }, [area, marker, key]);
    // Sent and refused: the daemon closes the terminal on an input older than its lease (4408), as the stall above.
    await stateIs(/^Closed/);
    await refresh();
    await type('echo P9-AFTER' + marker + '-4""2');
    await shows('P9-AFTER' + marker + '-42');
    assert.ok(!(await screen()).includes('P9-' + marker + '-42'), marker + ' text older than its lease reached the shell');
  }
  // A locked phone: its terminal shows closed, with the key row off.
  const devices = (await server.desk('/devices')).body.devices;
  assert.equal(devices.length, 1);
  assert.equal((await server.desk('/devices/' + devices[0].id + '/lock', 'POST')).status, 200);
  await stateIs(/^Closed/);
  assert.equal(await page.locator('[data-slot="terminal-keys"] button:not([disabled])').count(), 0);
  await shot(page, 'phone-next-terminal-locked');
  assert.deepEqual(errors.filter((e) => !/401|403|4408|WebSocket/.test(e)), []);
});

test('a phone\'s /next bottom nav fits its six tabs at 360 px, no label clipped or wrapped', { timeout: 120000 }, async (t) => {
  const { page, errors } = await phoneWithChat(t, 'next-nav-360');
  await page.setViewportSize({ width: 360, height: 780 });
  const nav = page.locator('[data-slot="phone-nav"]');
  assert.equal(await nav.getByRole('button').count(), 6);
  const bad = await nav.getByRole('button').evaluateAll((tabs) => tabs.flatMap((b) => {
    const r = b.getBoundingClientRect(), text = [...b.childNodes].find((n) => n.nodeType === 3 && n.textContent.trim());
    const range = document.createRange(); range.selectNodeContents(text);
    const lines = range.getClientRects(), t = range.getBoundingClientRect(), out = [];
    if (lines.length !== 1) out.push(text.textContent + ' wraps to ' + lines.length + ' lines');
    if (t.left < r.left - 0.5 || t.right > r.right + 0.5) out.push(text.textContent + ' ' + Math.round(t.left) + '..' + Math.round(t.right) + ' past its tab ' + Math.round(r.left) + '..' + Math.round(r.right));
    if (b.scrollWidth > b.clientWidth + 1) out.push(text.textContent + ' scrolls inside its tab');
    if (r.right > innerWidth + 0.5) out.push(text.textContent + ' past the screen');
    return out;
  }));
  assert.deepEqual(bad, []);
  await shot(page, 'phone-next-nav-360');
  assert.deepEqual(errors, []);
});

test('a phone\'s /next shows Comment under a touch selection in a reply, inside the thread, and Comment adds the quote to the message box', { timeout: 120000 }, async (t) => {
  const { page, errors } = await phoneWithChat(t, 'next-touch-comment', { hasTouch: true });
  const reply = page.locator('[data-reply]', { hasText: 'echo:hello from the desk' });
  // A touch on the reply, then a selection made as the screen's handles make one: no mouse or key up follows it.
  await reply.tap();
  await reply.evaluate((el) => {
    const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT); let n; while ((n = w.nextNode()) && !n.data.includes('hello from'));
    const r = document.createRange(); r.setStart(n, n.data.indexOf('hello')); r.setEnd(n, n.data.indexOf('the desk') + 8);
    getSelection().removeAllRanges(); getSelection().addRange(r);
  });
  const pop = page.locator('[data-slot="comment-pop"]');
  await pop.waitFor({ timeout: 5000 });
  // Under the selection's last line (the phone's own Copy menu sits over it), and inside the thread.
  const at = await pop.evaluate((b) => {
    const r = b.getBoundingClientRect(), s = [...getSelection().getRangeAt(0).getClientRects()].filter((x) => x.width).at(-1), v = document.querySelector('[data-slot="thread-scroll"]').getBoundingClientRect();
    return { top: r.top, bottom: r.bottom, left: r.left, right: r.right, line: s.bottom, view: { left: v.left, right: v.right, top: v.top, bottom: v.bottom } };
  });
  assert.ok(at.top >= at.line, 'Comment is under the last selected line ' + JSON.stringify(at));
  assert.ok(at.left >= at.view.left && at.right <= at.view.right && at.bottom <= at.view.bottom, 'Comment is inside the thread ' + JSON.stringify(at));
  assert.equal(await page.evaluate(() => getSelection().toString()), 'hello from the desk', 'the text stays selected, so Copy still works');
  await shot(page, 'phone-next-touch-comment');
  await pop.tap();
  const boxIn = page.locator('[data-slot="quote-box"] textarea');
  // A long comment with the keyboard up: the text scrolls and Add stays on screen.
  await page.setViewportSize({ width: 390, height: 500 });
  await boxIn.fill('a long comment line\n'.repeat(100));
  await page.waitForTimeout(300);
  await both(page, 'phone-quote-long-prompt-keyboard');
  const add = await page.locator('[data-slot="quote-box"]').getByRole('button', { name: 'Add', exact: true }).boundingBox();
  assert.ok(add && add.y >= 0 && add.y + add.height <= 500, 'Add is off screen ' + JSON.stringify(add));
  await page.setViewportSize({ width: 390, height: 844 });
  await boxIn.fill('why this?');
  await boxIn.press('Enter');
  await page.locator('[data-slot="quote-chip"]').first().waitFor({ timeout: 5000 });
  assert.equal((await page.locator('[data-slot="quote-chip"]').innerText()).trim(), '“hello from the desk” · why this?');
  await shot(page, 'phone-next-touch-comment-chip');
  assert.deepEqual(errors, []);
});

test('a phone\'s /next at 360 px wraps a long unbroken path inside its bubble, in your message and in the reply', { timeout: 120000 }, async (t) => {
  const long = ('/srv/' + 'a_very_long_folder_name_'.repeat(6)).slice(0, 120);
  const server = await remoteDaemon(t, { setup });
  const created = await server.desk('/chat', 'POST', { provider: 'claude' });
  assert.equal((await server.desk('/chat/' + created.body.conversation + '/prompt', 'POST', { text: long })).status, 202);
  const { page, errors } = await phonePage(t, server, 'next-wrap-360');
  await page.setViewportSize({ width: 360, height: 780 });
  await page.getByText('echo:' + long, { exact: true }).waitFor({ timeout: 30000 });
  // Your message's bubble (the box around its text) and the reply.
  const bubble = page.getByText(long, { exact: true }).locator('..');
  assert.equal(await bubble.count(), 1);
  await bubble.evaluate((b) => { b.dataset.test = 'your message'; });
  const over = await page.locator('[data-test], [data-reply]').evaluateAll((all) => all.flatMap((b) => {
    const r = b.getBoundingClientRect(), name = b.dataset.test ?? 'reply';
    return [...(b.scrollWidth > b.clientWidth ? [name + ' scrolls ' + b.scrollWidth + ' > ' + b.clientWidth] : []), ...(r.right > innerWidth ? [name + ' ends at ' + Math.round(r.right)] : [])];
  }));
  assert.deepEqual(over, []);
  await shot(page, 'phone-next-long-path-360');
  assert.deepEqual(errors, []);
});

// Running: the process is there and not a zombie waiting to be reaped.
const running = async (pid) => {
  try { if (process.platform !== 'linux') return process.kill(pid, 0); return !/\) Z /.test(await readFile('/proc/' + pid + '/stat', 'utf8')); } catch { return false; }
};
test('a chat whose turn ended with a background command still running offers Stop session in its side bar menu, which ends the command and says so, and a message resumes it', { timeout: 120000 }, async (t) => {
  const server = await remoteDaemon(t, { setup });
  const id = (await server.desk('/chat', 'POST', { provider: 'claude' })).body.conversation;
  assert.equal((await server.desk('/chat/' + id + '/prompt', 'POST', { text: 'bg-sleep' })).status, 202);
  const { page, errors } = await phonePage(t, server, 'next-stop-all');
  const reply = page.getByText(/^bg-sleep pid \d+$/);
  await reply.waitFor({ timeout: 30000 });
  const pid = Number((await reply.innerText()).split(' ').at(-1));
  assert.ok(await running(pid), 'the background command runs');
  // The turn is over (the composer's Stop is gone), and the chat's side bar menu still offers to stop what it left running.
  await page.locator('[data-slot="chat-dock"] textarea').first().waitFor();
  const halt = page.locator('[data-slot="chat-halt"]');
  await page.setViewportSize({ width: 1440, height: 900 });
  assert.equal(await page.getByRole('button', { name: 'Stop all', exact: true }).count(), 0, 'no Stop all in the header');
  const row = page.locator('[data-slot="sidebar-thread"]').first(), menu = async () => {
    await row.hover(); await row.locator('[data-slot="thread-more"]').click(); await page.locator('[data-slot="thread-menu"]').waitFor();
  };
  const shut = async () => { await page.keyboard.press('Escape'); await page.locator('[data-slot="thread-menu"]').waitFor({ state: 'detached' }); };
  await menu();
  for (let i = 0; i < 30 && !await halt.count(); i += 1) { await shut(); await page.waitForTimeout(500); await menu(); }
  assert.equal(await halt.innerText(), 'Stop session');
  assert.equal(await page.locator('[data-slot="chat-state"]').innerText(), 'Idle', 'the turn is over: the wide header says Idle');
  await shot(page, 'stop-session-menu-1440');
  await halt.click();
  await page.getByText('Stopped 1 background task. Everything this session started has ended.', { exact: true }).waitFor({ timeout: 15000 });
  for (let i = 0; i < 50 && await running(pid); i += 1) await page.waitForTimeout(100);
  assert.equal(await running(pid), false, 'the background command ended');
  await menu();
  assert.equal(await halt.count(), 0, 'nothing left to stop');
  await shut();
  await shot(page, 'stop-all-stopped-1440');
  await page.setViewportSize({ width: 390, height: 844 });
  await shot(page, 'stop-all-stopped-390');
  // Resume: the next message starts the agent again on the same chat.
  const box = page.locator('[data-slot="chat-dock"] textarea').first();
  await box.fill('after the stop');
  await box.press('Enter');
  await page.getByText('echo:after the stop', { exact: true }).waitFor({ timeout: 30000 });
  // The old screen's colours: a warning line amber, an error line red, a plain notice grey.
  for (const text of ['codex warning', 'rate-limit']) {
    await box.fill(text);
    await box.press('Enter');
    await page.locator('[data-slot="chat-notice"][data-level="' + (text === 'rate-limit' ? 'error' : 'warn') + '"]').last().waitFor({ timeout: 30000 });
  }
  const colour = (level) => page.locator('[data-slot="chat-notice"][data-level="' + level + '"]').last().evaluate((el) => getComputedStyle(el).color);
  const [warn, error, notice] = [await colour('warn'), await colour('error'), await colour('notice')];
  const text = await page.getByText('Glad she turned out just how you wanted!', { exact: true }).evaluate((el) => getComputedStyle(el).color);
  assert.equal(new Set([warn, error, notice, text]).size, 4, 'warning, error and notice each have their own colour, none the reply\'s: ' + [warn, error, notice, text]);
  await shot(page, 'chat-notice-colours-390');
  assert.deepEqual(errors, []);
});

test('a phone\'s /next lists, sets, changes, pauses and removes the chat\'s scheduled prompts', { timeout: 120000 }, async (t) => {
  const { server, page, errors, session, chat } = await phoneWithChat(t, 'next-schedules');
  const at = new Date(Date.now() + 3600000).toISOString();
  // On the phone listener a bad schedule is refused as on the desktop.
  const op = () => ({ 'x-p9-op': crypto.randomUUID() });
  const sch = (body) => server.remote(`/chat/${chat}/schedules`, { method: 'POST', session, body, headers: op() }).then((r) => r.status);
  assert.equal(await sch({ nope: 1 }), 400);
  assert.ok(await sch({ text: '', at }) >= 400);
  // The phone reads the linked repo's PRs and issues and merges one (SECURITY.md § Git actions): these reach git, which
  // refuses them here only because this chat has no GitHub link.
  const pulls = await server.remote(`/chat/${chat}/github`, { session });
  assert.deepEqual([pulls.status, pulls.body?.error], [409, 'github-not-linked'], 'the phone reaches the PR list');
  const reference = await server.remote(`/chat/${chat}/github/12`, { session });
  assert.deepEqual([reference.status, reference.body?.error], [409, 'github-not-linked'], 'and a GitHub reference');
  for (const route of ['artifacts', 'artifacts/1/0']) {
    const artifacts = await server.remote(`/chat/${chat}/github/12/${route}`, { session });
    assert.deepEqual([artifacts.status, artifacts.body?.error], [409, 'github-not-linked'], 'and its ' + route);
  }
  const merge = await server.remote(`/chat/${chat}/github/12/merge`, { method: 'POST', session, body: { repo: 'example/shop', prHead: 'a'.repeat(40) }, headers: op() });
  assert.deepEqual([merge.status, merge.body?.error], [409, 'github-link-changed'], 'and its Merge (no link: not the repo it names)');
  const review = await server.remote(`/chat/${chat}/github/12/review`, { session });
  assert.deepEqual([review.status, review.body?.error], [409, 'github-not-linked'], 'and its review');
  const verdict = await server.remote(`/chat/${chat}/github/12/review`, { method: 'POST', session, body: { act: 'send', repo: 'example/shop', prHead: 'a'.repeat(40), verdict: 'approve', merge: 'me', steps: ['chat'], chat }, headers: op() });
  assert.deepEqual([verdict.status, verdict.body?.error], [409, 'github-link-changed'], 'and Approve (no link: not the repo it names)');
  const sid = (await server.desk(`/chat/${chat}/schedules`, 'POST', { text: 'Check the nightly and say what broke', at })).body.id;
  const kept = async () => (await server.desk(`/chat/${chat}/schedules`)).body.schedules.map((x) => [x.text, x.paused, x.everyMinutes ?? null]);
  const open = async () => { await page.getByRole('button', { name: 'Schedule a prompt' }).click(); await dlg.waitFor(); };
  const dlg = page.locator('[data-slot="schedule-dialog"]');
  const row = (text) => dlg.locator('[data-slot="schedule-row"]', { hasText: text });
  // The card names it: its Scheduled section shows with a Schedule a prompt button, on the phone even with none.
  await page.getByRole('button', { name: 'Open workspace panels', exact: true }).click();
  const card = page.locator('[data-slot="workspace-scheduled"]');
  await card.locator('[data-slot="schedule-row"]', { hasText: 'Check the nightly' }).waitFor({ timeout: 10000 });
  await shot(page, 'phone-next-schedules-card');
  await card.getByRole('button', { name: 'Schedule a prompt' }).click();
  await dlg.waitFor();
  await row('Check the nightly').waitFor({ timeout: 10000 });
  assert.deepEqual(await row('Check the nightly').getByRole('button').allInnerTexts(), ['Edit', 'Pause', 'Remove']);
  await shot(page, 'phone-next-schedules');
  // A new one, on repeat.
  await dlg.locator('textarea').fill('Summarise the open PRs');
  await dlg.getByRole('button', { name: 'Repeat' }).click();
  await dlg.locator('input[name="every"]').fill('120');
  await shot(page, 'phone-next-schedules-new');
  // Every frame of its notice, coming, staying and going: how far it lies over the message box, and whether a leaving one takes taps.
  await page.evaluate(() => {
    const seen = window.__notice = { over: -Infinity, taps: 0, left: 0 };
    const look = () => {
      const dock = document.querySelector('[data-slot="chat-dock"]')?.getBoundingClientRect().top;
      for (const t of document.querySelectorAll('[data-slot="toast"]')) {
        seen.over = Math.max(seen.over, t.getBoundingClientRect().bottom - dock);
        if (t.hasAttribute('data-ending-style')) { seen.left++; if (getComputedStyle(t).pointerEvents !== 'none') seen.taps++; }
      }
      requestAnimationFrame(look);
    };
    look();
  });
  await dlg.getByRole('button', { name: 'Schedule', exact: true }).click();
  await dlg.waitFor({ state: 'hidden' });
  assert.deepEqual(await kept(), [['Check the nightly and say what broke', false, null], ['Summarise the open PRs', false, 120]], 'the new one reached the daemon');
  await card.locator('[data-slot="schedule-row"]', { hasText: 'Summarise the open PRs' }).waitFor({ timeout: 10000 }); // the card read them again
  // "Scheduled: every 2 h." is up now.
  await page.locator('[data-slot="toast"]').waitFor();
  await page.keyboard.press('Escape'); // the card's drawer
  await bothThemes(page, 'phone-next-schedules-notice');
  await closeNotices(page);
  const seen = await page.evaluate(() => window.__notice);
  assert.ok(seen.over <= 0, `the notice lay ${seen.over}px over the message box`);
  assert.ok(seen.left > 0, 'it was seen leaving');
  assert.equal(seen.taps, 0, 'a leaving notice takes no tap');
  // Edit the first one's text; pause it; remove the new one, from the composer's clock.
  await open();
  await row('Check the nightly').getByRole('button', { name: 'Edit' }).click();
  await dlg.locator('textarea').fill('Check the nightly and the flakes');
  await dlg.getByRole('button', { name: 'Save', exact: true }).click();
  await row('Check the nightly and the flakes').waitFor({ timeout: 10000 });
  await row('Check the nightly and the flakes').getByRole('button', { name: 'Pause' }).click();
  await row('Check the nightly and the flakes').getByRole('button', { name: 'Resume' }).waitFor({ timeout: 10000 });
  await row('Summarise the open PRs').getByRole('button', { name: 'Remove' }).click();
  await row('Summarise the open PRs').waitFor({ state: 'detached', timeout: 10000 });
  assert.deepEqual(await kept(), [['Check the nightly and the flakes', true, null]], 'the edit, pause and remove reached the daemon');
  assert.equal((await server.desk(`/chat/${chat}/schedules`)).body.schedules[0].id, sid);
  await shot(page, 'phone-next-schedules-edited');
  await dlg.getByRole('button', { name: 'Cancel' }).click();
  await dlg.waitFor({ state: 'hidden' });
  assert.deepEqual(errors, []);
});

// While /next's script is still on its way the page shows the P9 mark: drawn inline (no image asked for), bobbing in a
// turning ring; with reduced motion it stays still.
test('a phone\'s /next loading mark is drawn, not fetched, bobs in a turning ring and is still with reduced motion', { timeout: 120000 }, async (t) => {
  const server = await remoteDaemon(t, {});
  const { page } = await phonePage(t, server, 'next-boot', { serviceWorkers: 'block' }); // a worker's cached scripts would skip the hold below
  let release;
  const held = new Promise((resolve) => { release = resolve; });
  const images = [];
  await page.route('**/*', async (route) => {
    const request = route.request();
    if (request.resourceType() === 'image') { images.push(new URL(request.url()).pathname); return route.abort(); }
    if (request.resourceType() === 'script') await held;
    return route.fallback();
  });
  const parts = () => page.evaluate(() => ['.hole', '.shade', '.ring'].map((part) => { const style = getComputedStyle(document.querySelector('#boot ' + part)); return { name: style.animationName, at: style.transform }; }));
  page.reload().catch(() => {});
  await page.waitForSelector('#boot svg', { state: 'visible', timeout: 20000 });
  const mark = await page.evaluate(() => { const boot = document.querySelector('#boot');
    return { linked: boot.querySelectorAll('img, image, use, [src], [href]').length, core: getComputedStyle(boot.querySelector('.core')).fill,
      ring: getComputedStyle(boot.querySelector('.ring')).stroke.startsWith('url('),
      blurs: boot.querySelectorAll('feGaussianBlur').length }; });
  assert.deepEqual({ ...mark, blurs: mark.blurs <= 1 }, { linked: 0, core: 'rgb(0, 0, 0)', ring: true, blurs: true }, 'inline, black core, gradient ring, light glow');
  const first = await parts();
  await page.waitForTimeout(250);
  const second = await parts();
  assert.deepEqual(first.map((part) => part.name), ['bob', 'shade', 'spin']);
  assert.notEqual(first[0].at, second[0].at, 'the hole is not bobbing');
  assert.notEqual(first[2].at, second[2].at, 'the ring is not turning');
  const box = await page.locator('#boot svg').boundingBox();
  assert.ok(Math.abs(box.x + box.width / 2 - 195) < 2 && box.width >= 80, 'the mark is not centred on a 390 px screen: ' + JSON.stringify(box));
  await page.emulateMedia({ reducedMotion: 'reduce' });
  assert.deepEqual((await parts()).map((part) => part.name), ['none', 'none', 'none'], 'reduced motion: the mark is still');
  assert.equal(images.filter((name) => /p9-icon/.test(name)).length, 0, 'the 512 px icon is not fetched: ' + images.join(', '));
  release();
  await page.waitForSelector('#boot', { state: 'detached', timeout: 30000 });
  console.log('PASS /next loading mark: inline, bobbing and turning, still with reduced motion; ' + images.length + ' image requests refused');
});
