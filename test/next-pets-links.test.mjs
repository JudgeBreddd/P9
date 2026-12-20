// /next in the desktop app with a real daemon and the fake agent: pets (crafted folders refused, per-agent picks, the file
// shape older P9 reads, each chat's own pet and its dragged spot, add, remove, import, install), the agent words in the top
// bar, an agent reply's Markdown and links (the question first, main's own checks), attachments, and chat rows across a restart.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { deflateSync, crc32 } from 'node:zlib';
import os from 'node:os';
import path from 'node:path';
import { _electron } from '@playwright/test';
import { daemon, http, authenticated, root, versionSeen } from './helpers.mjs';

const look = (on, roles = {}) => ({ on, size: 48, claude: null, codex: null, system: null, top: null, pane: null, ...roles });
// The pet check of every released P9 (main.mjs before the per-agent pets): an older P9 refuses the whole settings file, and
// resets every setting, unless each focus's pet block has exactly these keys.
const exactly = (value, keys) => value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).sort().join() === keys;
const oldPetsOk = (file) => exactly(file.pet, 'chat,dev,mission') && ['chat', 'dev', 'mission'].every((f) => exactly(file.pet[f], 'claude,codex,on,pane,size,system,top'));
const fake = path.join(root, 'test/fake-acp-agent.mjs');
const call = (instance, route, method = 'GET', body) => http({ socketPath: path.join(instance.state, 'daemon.sock'), route, method,
  headers: { ...authenticated(instance.credentials), ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
  body: body === undefined ? undefined : JSON.stringify(body) }).then((result) => JSON.parse(result.text || '{}'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// A petdex-shaped sheet: 8 x 9 frames of 192 x 208, with `filled[row]` opaque frames in each row.
function sheet(filled) {
  const w = 1536, h = 1872, raw = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < (filled[Math.floor(y / 208)] ?? 0) * 192; x++) raw.writeUInt32BE(0x3fa0ffff, y * (w * 4 + 1) + 1 + x * 4);
  const chunk = (type, data) => { const len = Buffer.alloc(4), crc = Buffer.alloc(4), body = Buffer.concat([Buffer.from(type), data]); len.writeUInt32BE(data.length); crc.writeUInt32BE(crc32(body)); return Buffer.concat([len, body, crc]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr.set([8, 6, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

test('/next desktop: pets refused, picked, shown per chat and kept; the top bar words; a hostile reply and its links; attachments; rows after a restart (threat model rows 16, 18, 20)', { timeout: 300000 }, async (t) => {
  const instance = await daemon(t, undefined, false, async () => ({ args: ['--acp-override', fake] }));
  const home = await mkdtemp(path.join(os.tmpdir(), 'p9-next-pets-')), profile = path.join(home, 'profile'), pets = path.join(profile, 'pets'), src = path.join(home, 'src');
  t.after(() => rm(home, { recursive: true, force: true }));
  const pet = async (dir, name, meta, files = {}) => {
    await mkdir(path.join(dir, name), { recursive: true });
    await writeFile(path.join(dir, name, 'pet.json'), JSON.stringify({ id: name, displayName: name, description: 'x', spritesheetPath: 'spritesheet.png', ...meta }));
    for (const [file, data] of Object.entries(files)) await writeFile(path.join(dir, name, file), data);
  };
  const png = sheet({ 0: 2, 3: 4, 4: 5, 6: 3, 7: 5 }), PIP = '<img src=x onerror=alert(1)>Pip';
  await pet(pets, 'good-pet', { displayName: PIP }, { 'spritesheet.png': png });
  await pet(pets, 'other-pet', { displayName: 'Other' }, { 'spritesheet.png': png });
  await pet(pets, 'dotdot', { spritesheetPath: '../good-pet/spritesheet.png' });
  await pet(pets, 'slash', { spritesheetPath: 'sub/spritesheet.png' });
  await pet(pets, 'link-image', {}); await symlink(path.join(pets, 'good-pet', 'spritesheet.png'), path.join(pets, 'link-image', 'spritesheet.png'));
  await symlink(path.join(pets, 'good-pet'), path.join(pets, 'link-folder'));
  await pet(pets, 'text', { spritesheetPath: 'spritesheet.webp' }, { 'spritesheet.webp': 'RIFF but not an image at all' });
  await pet(pets, 'huge', {}, { 'spritesheet.png': Buffer.concat([png.subarray(0, 8), Buffer.alloc(9 << 20)]) });
  await pet(pets, 'Bad_Name', {}, { 'spritesheet.png': png });
  // Folders offered to Add pets: one good (with an extra file and field that must not come along), and four that must be refused.
  await pet(src, 'new-pet', { displayName: 'New', extra: 'not copied' }, { 'spritesheet.png': png, 'run.sh': '#!/bin/sh\n' });
  await pet(src, 'Bad_Name', {}, { 'spritesheet.png': png });
  await pet(src, 'good-pet', {}, { 'spritesheet.png': png });
  await pet(src, 'link-sheet', {}); await symlink(path.join(src, 'new-pet', 'spritesheet.png'), path.join(src, 'link-sheet', 'spritesheet.png'));
  await pet(src, 'no-sheet', {});
  // From before pets per agent: one shared pet, here a refused one.
  await writeFile(path.join(profile, 'p9-settings.json'), JSON.stringify({ zoom: 1, closeOnSend: false, focus: { chat: true, dev: true, mission: true }, pet: 'dotdot' }));
  await versionSeen(profile);

  const env = { ...process.env, P9_NEXT: '1' }; delete env.ELECTRON_RUN_AS_NODE;
  const launch = async () => {
    const app = await _electron.launch({ args: [path.join(root, 'apps/desktop/start.cjs'), '--state', instance.state, '--user-data-dir=' + profile], env, chromiumSandbox: true, timeout: 20000 });
    const proc = app.process();
    t.after(async () => { await Promise.race([app.close(), sleep(15000)]); proc.kill(); });
    const page = await app.firstWindow();
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.locator('[data-slot="chat-dock"] textarea').first().waitFor({ timeout: 30000 });
    return { app, page };
  };
  let { app, page } = await launch();
  const shot = async (name) => { if (!process.env.GITHUB_ACTIONS) { await page.waitForTimeout(400); console.log('P9_SHOT ' + name + ' ' + (await page.screenshot({ type: 'png' })).toString('base64')); } };
  // main's handlers called as the /next window would call them, with arguments the page's bridge would never send.
  const ipc = (channel, ...args) => app.evaluate(async ({ ipcMain, BrowserWindow }, [channel, args]) => {
    const sender = BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().includes('/next/')).webContents;
    return ipcMain._invokeHandlers.get(channel)({ sender, senderFrame: sender.mainFrame }, ...args).then((r) => r, (e) => e.message);
  }, [channel, args]);

  // listPets and loadPet, from the /next page: only the two sound pets are listed; every crafted folder is refused.
  const seen = await page.evaluate(async (names) => {
    const out = { list: await window.p9.listPets() };
    for (const name of names) out[name] = await window.p9.loadPet(name).then((p) => p.sprite.slice(0, 22), (e) => e.message.split(': ').pop());
    return out;
  }, ['good-pet', 'dotdot', 'slash', 'link-image', 'link-folder', 'text', 'huge', 'Bad_Name', '../good-pet']);
  assert.deepEqual({ ...seen.list, pets: seen.list.pets.sort((a, b) => a.name.localeCompare(b.name)), importable: typeof seen.list.importable },
    { folder: pets, pets: [{ name: 'good-pet', displayName: PIP }, { name: 'other-pet', displayName: 'Other' }], importable: 'number' });
  assert.equal(seen['good-pet'], 'data:image/png;base64,');
  for (const name of ['dotdot', 'slash', 'link-image', 'link-folder', 'text', 'huge', 'Bad_Name', '../good-pet']) assert.equal(seen[name], 'pet-refused', name);
  const settingsNow = () => page.evaluate(() => window.p9.getSettings());
  // The old one-pet file became every focus's System pet, shown in Chat only.
  assert.deepEqual((await settingsNow()).pet, { chat: look(true, { system: 'dotdot' }), dev: look(false, { system: 'dotdot' }), mission: look(false, { system: 'dotdot' }) });

  // The top bar's words: a running turn says Working…, and they go when it ends.
  let ind = page.locator('[data-slot="agent-ind"]'); const row = (title) => page.locator('[data-slot="sidebar-thread-card"]', { hasText: title });
  const chat = async (provider, title) => {
    const id = (await call(instance, '/chat', 'POST', { provider })).conversation;
    await call(instance, `/chat/${id}/prompt`, 'POST', { text: 'title ' + title });
    await row(title).waitFor({ timeout: 15000 });
    return id;
  };
  const id = await chat('claude', 'Claude one');
  await call(instance, `/chat/${id}/prompt`, 'POST', { text: 'slow' });
  await ind.and(page.locator('[data-state="working"]')).waitFor({ timeout: 15000 });
  assert.equal(await ind.getAttribute('title'), 'Working…');
  await call(instance, `/chat/${id}/cancel`, 'POST', {});
  await ind.waitFor({ state: 'detached', timeout: 15000 });

  // Settings → Pets: one pick per agent of the catalog, the markup in a pet's name kept as text.
  let settingsWin = page.locator('[data-slot="settings-window"]'), group = settingsWin.locator('[data-slot="settings-pets"]');
  const openSettings = async () => { await page.getByRole('button', { name: 'Settings', exact: true }).first().click(); await group.getByRole('button', { name: 'Add pets…' }).waitFor({ timeout: 15000 }); };
  const closeSettings = async () => { await page.keyboard.press('Escape'); await settingsWin.waitFor({ state: 'detached', timeout: 5000 }); };
  const pick = async (agent, shown) => {
    await group.getByRole('button', { name: agent + ' pet', exact: true }).click();
    await page.getByRole('menuitemradio', { name: shown, exact: true }).click();
  };
  await openSettings();
  assert.equal(await group.locator('figcaption', { hasText: PIP }).count(), 1, 'the name is shown as its text');
  assert.equal(await settingsWin.locator('img').count(), 0, 'the pet name stays text');
  await pick('Codex', 'Other');
  await pick('AGY', PIP);
  await page.waitForFunction(() => window.p9.getSettings().then((s) => s.pet.chat.agy === 'good-pet'), null, { timeout: 5000 });
  // On disk the settings file keeps the shape older P9 versions read; AGY's pet sits in p9-pets.json, which they never read.
  const onDisk = async () => [JSON.parse(await readFile(path.join(profile, 'p9-settings.json'), 'utf8')), await readFile(path.join(profile, 'p9-pets.json'), 'utf8').then(JSON.parse, (e) => e.code)];
  // The pets file is written after the settings read answers, so wait for it to say what is expected.
  const settled = async (want) => { let got; for (let i = 0; i < 50; i++) { got = await onDisk(); if (JSON.stringify(got[1]) === JSON.stringify(want)) break; await sleep(100); } return got; };
  let [file, side] = await settled({ chat: { agy: 'good-pet' } });
  assert.ok(oldPetsOk(file), 'an older P9 still reads the settings file: ' + JSON.stringify(file.pet));
  assert.deepEqual(side, { chat: { agy: 'good-pet' } });
  // Cleared, no AGY key is left anywhere; picked again, it is kept across the restart below.
  await pick('AGY', 'Same as System');
  await page.waitForFunction(() => window.p9.getSettings().then((s) => !s.pet.chat.agy), null, { timeout: 5000 });
  [file, side] = await settled({});
  assert.ok(oldPetsOk(file), 'cleared: ' + JSON.stringify(file.pet));
  assert.deepEqual(side, {});
  await pick('AGY', PIP);
  await pick('Claude', PIP);
  await page.waitForFunction(() => window.p9.getSettings().then((s) => s.pet.chat.agy === 'good-pet' && s.pet.chat.claude === 'good-pet'), null, { timeout: 5000 });
  await shot('next-pets-agent-picks');
  await closeSettings();

  // Waiting: one agent, then two, in the top bar's words.
  await call(instance, `/chat/${id}/prompt`, 'POST', { text: 'permission' });
  await ind.and(page.locator('[data-state="waiting"]')).waitFor({ timeout: 15000 });
  assert.equal(await ind.getAttribute('title'), 'An agent waits on you');
  const codex = await chat('codex', 'Codex one');
  await call(instance, `/chat/${codex}/prompt`, 'POST', { text: 'permission' });
  await page.locator('[data-slot="agent-ind"][title="2 agents wait on you"]').waitFor({ timeout: 15000 });

  // Each chat shows its own agent's pet; a dragged one keeps its spot, saved for that chat.
  let chatPet = page.locator('[data-slot="chat-main"] [data-slot="chat-pet"]');
  const inChat = {};
  for (const [title, cid] of [['Claude one', id], ['Codex one', codex]]) {
    await row(title).click();
    await page.waitForFunction((n) => document.querySelector('[data-slot="chat-main"] [data-slot="chat-pet"]')?.dataset.petName === n, cid === id ? 'good-pet' : 'other-pet', { timeout: 15000 }).catch(() => {});
    inChat[cid] = await chatPet.getAttribute('data-pet-name', { timeout: 15000 });
  }
  assert.deepEqual(inChat, { [id]: 'good-pet', [codex]: 'other-pet' });
  await shot('next-pet-in-chat');
  const mainBox = await page.locator('[data-slot="chat-main"]').boundingBox(), cv = await chatPet.boundingBox();
  await page.mouse.move(cv.x + cv.width / 2, cv.y + cv.height / 2); await page.mouse.down();
  await page.mouse.move(mainBox.x + mainBox.width * 0.25, mainBox.y + mainBox.height / 3, { steps: 5 }); await page.mouse.up();
  await page.waitForFunction(() => localStorage.getItem('p9-pet-spots'));
  const petSpots = () => page.evaluate(() => JSON.parse(localStorage.getItem('p9-pet-spots') || '{}'));
  const dragged = (await petSpots())['next:' + codex];
  assert.deepEqual(Object.keys(await petSpots()), ['next:' + codex], 'only the dragged chat kept a spot');
  assert.ok(Array.isArray(dragged?.box) && dragged.box.every(Number.isInteger) && dragged.box[1] < 0, JSON.stringify(dragged));

  // An agent's reply shows as Markdown, and markup in it stays text: no script, image or frame. Only plain http(s)
  // addresses become links, opening outside P9, with the real host after text that is not it.
  const md = await chat('claude', 'Hostile');
  const hostile = '\n# Plan\n\n- **one**\n- two\n\n```js\nlet a = 1;\n```\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n<script>window.pwned = 1</script>\n\n<img src=x onerror="window.pwned = 2"> <iframe src="https://example.com"></iframe>\n\n[click](javascript:window.pwned=3) <https://example.com>'
    + ' [github.com](https://docs.example.test/p) [d](data:text/html,hi) [f](file:///etc/passwd) [r](/chat) [u](https://u:p@a.example.test/)';
  await call(instance, `/chat/${md}/prompt`, 'POST', { text: hostile });
  await row('Hostile').click();
  const reply = page.locator('[data-slot="chat-main"] [data-reply]').last();
  await reply.locator('table').waitFor({ timeout: 15000 });
  assert.deepEqual(await reply.evaluate((m) => [...m.querySelectorAll('a')].map((a) => [a.getAttribute('href'), a.target, a.rel, a.textContent, a.nextElementSibling?.matches('.link-host') ? a.nextElementSibling.textContent : null])),
    [['https://example.com/', '_blank', 'noopener noreferrer', 'https://example.com', null], ['https://docs.example.test/p', '_blank', 'noopener noreferrer', 'github.com', '(docs.example.test)']]);
  // A click asks first, naming the whole address; then main opens it in the browser, not in a P9 window.
  await app.evaluate(({ shell }) => { globalThis.linkSeen = []; shell.openExternal = async (url) => { globalThis.linkSeen.push(url); }; });
  const linkSeen = () => app.evaluate(() => globalThis.linkSeen);
  const windows = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length);
  const ask = page.locator('[data-slot="link-ask"]'), link = reply.locator('a[href="https://docs.example.test/p"]');
  const linkAsk = async (answer) => {
    await link.click();
    await ask.getByText('https://docs.example.test/p', { exact: true }).waitFor({ timeout: 5000 });
    await ask.getByRole('button', { name: answer, exact: true }).click();
    await ask.waitFor({ state: 'detached', timeout: 5000 });
  };
  await linkAsk('Cancel');
  await sleep(500);
  assert.deepEqual(await linkSeen(), [], 'Cancel: not opened');
  await linkAsk('Open');
  for (let i = 0; i < 50 && !(await linkSeen()).length; i++) await sleep(100);
  assert.deepEqual(await linkSeen(), ['https://docs.example.test/p']);
  // "Open, don't ask again": opened, and the next click opens with no question.
  await linkAsk("Open, don't ask again");
  await link.click();
  for (let i = 0; i < 50 && (await linkSeen()).length < 3; i++) await sleep(100);
  assert.equal(await ask.count(), 0, 'no question after don\'t ask again');
  assert.deepEqual(await linkSeen(), Array(3).fill('https://docs.example.test/p'));
  // Settings → Security shows "don't ask again" as the switch off; turning it on asks again, and the question opens with
  // Cancel focused, so a stray Enter opens nothing.
  await openSettings();
  const linksBox = settingsWin.getByRole('checkbox', { name: 'Ask before opening agent links' });
  assert.equal(await linksBox.getAttribute('aria-checked'), 'false', 'the switch shows don\'t ask again');
  await linksBox.click();
  await settingsWin.locator('[role="checkbox"][aria-label="Ask before opening agent links"][aria-checked="true"]').waitFor({ timeout: 5000 });
  assert.equal(await page.evaluate(() => localStorage.getItem('p9-link-ok')), null);
  await closeSettings();
  await link.click();
  await ask.waitFor({ timeout: 5000 });
  assert.equal(await page.evaluate(() => document.activeElement?.textContent), 'Cancel', 'Cancel is focused');
  await page.keyboard.press('Enter');
  await ask.waitFor({ state: 'detached', timeout: 5000 });
  await sleep(500);
  assert.equal((await linkSeen()).length, 3, 'Enter on the question opens nothing');
  assert.equal(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length), windows, 'no P9 window opened');
  // main checks the address again and refuses anything else the page could send.
  const refused = [];
  for (const args of [['javascript:alert(1)'], ['https://u:p@a.test/'], ['file:///etc/passwd'], [42], ['https://a.test/', 'x'], ['https://a.test/‮']]) refused.push(await ipc('p9:open-link', ...args));
  assert.deepEqual(refused, Array(6).fill('ipc-sender-refused'));
  assert.equal((await linkSeen()).length, 3);
  assert.deepEqual(await reply.evaluate((m) => ({
    shape: ['h1', 'ul li strong', 'pre code', 'table td'].map((q) => !!m.querySelector(q)),
    // The Code Block's own buttons draw lucide icons; only what the reply itself made is counted.
    banned: [...m.querySelectorAll('script, img, iframe, object, embed, svg')].filter((el) => !el.closest('[data-slot="code-block-header"], button')).length,
    on: [...m.querySelectorAll('*')].some((el) => [...el.attributes].some((a) => /^on/i.test(a.name))),
    shown: ['<script>', 'onerror', '<iframe'].map((t) => m.textContent.includes(t)), pwned: window.pwned,
  })), { shape: [true, true, true, true], banned: 0, on: false, shown: [true, true, true], pwned: undefined });
  await shot('next-markdown-reply');

  // Attach file: a picked photo shows as a chip with its picture, typed text stays, x removes it, and sending delivers it.
  // A photo over 1568 px arrives scaled, as JPEG. An SVG is not a photo: a chip with its name, never drawn, so its script never runs.
  const dock = page.locator('[data-slot="chat-main"] [data-slot="chat-dock"]'), box = dock.locator('textarea').first(), chips = dock.locator('[data-slot="attach-chip"]');
  const big = await page.evaluate(() => { const c = document.createElement('canvas'); c.width = 2400; c.height = 1600; const g = c.getContext('2d'); g.fillStyle = '#3a7'; g.fillRect(0, 0, 2400, 1600); return c.toDataURL('image/png').split(',')[1]; });
  await writeFile(path.join(home, 'big.png'), Buffer.from(big, 'base64'));
  const small = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
  await writeFile(path.join(home, 'small.png'), Buffer.from(small, 'base64'));
  await writeFile(path.join(home, 'note.svg'), '<svg xmlns="http://www.w3.org/2000/svg"><script>window.pwned = 4</script></svg>');
  await box.fill('describe this');
  const chooser = page.waitForEvent('filechooser');
  await dock.getByRole('button', { name: 'Attach file' }).click();
  await (await chooser).setFiles(['small.png', 'big.png', 'note.svg'].map((f) => path.join(home, f)));
  await chips.nth(2).waitFor({ timeout: 10000 });
  assert.deepEqual(await chips.evaluateAll((l) => l.map((c) => [c.textContent.trim(), !!c.querySelector('img')])), [['small.png', true], ['big.png', true], ['note.svg', false]]);
  assert.deepEqual([await box.inputValue(), await page.evaluate(() => window.pwned)], ['describe this', undefined]);
  await shot('next-attach');
  for (const name of ['small.png', 'note.svg']) await dock.getByRole('button', { name: 'Remove ' + name }).click();
  assert.deepEqual(await chips.allTextContents(), ['big.png']);
  await box.press('Enter');
  await page.getByText(/^echo:describe this\[image image\/jpeg \d+\]$/).waitFor({ timeout: 30000 });
  assert.deepEqual([await chips.count(), await box.inputValue()], [0, '']);
  // A pasted screenshot and a file dropped on the chat attach the same way (synthetic events: the desktop clipboard is never touched).
  const fire = (sel, kind, name) => page.locator(sel).first().evaluate((el, [kind, name, b64]) => {
    const dt = new DataTransfer(); dt.items.add(new File([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))], name, { type: 'image/png' }));
    el.dispatchEvent(kind === 'paste' ? new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }) : new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }));
  }, [kind, name, small]);
  await box.fill('pasted');
  await fire('[data-slot="chat-main"] [data-slot="chat-dock"] textarea', 'paste', 'image.png');
  await chips.first().waitFor({ timeout: 5000 });
  await fire('[data-slot="chat-main"]', 'drop', 'dropped.png');
  await chips.nth(1).waitFor({ timeout: 5000 });
  assert.deepEqual([await chips.allTextContents(), await box.inputValue()], [['image.png', 'dropped.png'], 'pasted']);
  for (const name of ['image.png', 'dropped.png']) await dock.getByRole('button', { name: 'Remove ' + name }).click();
  await box.fill('');

  // A chat stopped before any message is not listed after a restart; the row's Stop stops a turn, and the chat keeps its row.
  const stopped = (await call(instance, '/chat', 'POST', { provider: 'claude' })).conversation;
  await call(instance, `/chat/${stopped}/stop`, 'POST');
  await call(instance, `/chat/${md}/prompt`, 'POST', { text: 'slow' });
  const stop = page.locator('[data-slot="thread-stop"][aria-label="Stop Hostile"]');
  await row('Hostile').hover();
  await stop.click({ timeout: 15000 });
  await stop.waitFor({ state: 'detached', timeout: 15000 });
  assert.equal(await row('Hostile').count(), 1, 'a stopped chat that was sent stays listed');

  // Restart: the picks, the AGY pet from p9-pets.json and the dragged spot are read back; the waits still show.
  await app.close();
  ({ app, page } = await launch());
  // The locators made before the restart point at the closed page.
  ind = page.locator('[data-slot="agent-ind"]'); settingsWin = page.locator('[data-slot="settings-window"]'); group = settingsWin.locator('[data-slot="settings-pets"]');
  chatPet = page.locator('[data-slot="chat-main"] [data-slot="chat-pet"]');
  [file, side] = await onDisk();
  assert.deepEqual(file.pet.chat, look(true, { system: 'dotdot', claude: 'good-pet', codex: 'other-pet' }));
  assert.ok(oldPetsOk(file), 'after the restart: ' + JSON.stringify(file.pet));
  assert.equal((await settingsNow()).pet.chat.agy, 'good-pet', 'the AGY pet from p9-pets.json is read back');
  assert.deepEqual(await petSpots(), { ['next:' + codex]: dragged });
  await page.locator('[data-slot="agent-ind"][title="2 agents wait on you"]').waitFor({ timeout: 15000 });
  await row('Hostile').waitFor({ timeout: 15000 });
  const titles = await page.locator('[data-slot="sidebar-thread-card"] [data-slot="thread-title"]').allTextContents();
  assert.deepEqual(titles.sort(), ['Claude one', 'Codex one', 'Hostile'], 'the sent chats are listed, the stopped unsent one is not');
  // A message reaching it from elsewhere (another window, an agent's send) lists it again, live.
  await call(instance, `/chat/${stopped}/prompt`, 'POST', { text: 'hello' });
  await page.waitForFunction(() => document.querySelectorAll('[data-slot="sidebar-thread-card"]').length === 4, null, { timeout: 15000 })
    .catch(async () => assert.fail('the chat a message reached is listed: ' + JSON.stringify(await page.locator('[data-slot="sidebar-thread-card"] [data-slot="thread-title"]').allTextContents())));

  // Pets off in Chat: no chat pet, the words stay. No agent active: the words go.
  await row('Codex one').click();
  await chatPet.waitFor({ timeout: 15000 });
  await openSettings();
  await group.getByRole('checkbox', { name: 'Show pets in Chat Focus' }).click();
  await page.waitForFunction(() => window.p9.getSettings().then((s) => s.pet.chat.on === false), null, { timeout: 5000 });
  await closeSettings();
  await chatPet.waitFor({ state: 'detached', timeout: 10000 });
  assert.equal(await ind.getAttribute('title'), '2 agents wait on you');
  for (const c of [id, codex]) await call(instance, `/chat/${c}/cancel`, 'POST', {});
  await ind.waitFor({ state: 'detached', timeout: 15000 });

  // Add pets: the folder picker (stubbed) offers five folders; only the good one is copied, and only its two files.
  await app.evaluate(({ dialog }, filePaths) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths }); },
    ['new-pet', 'Bad_Name', 'good-pet', 'link-sheet', 'no-sheet'].map((name) => path.join(src, name)));
  const toast = (text) => page.locator('[data-slot="toast"]', { hasText: text });
  await openSettings();
  await group.getByRole('button', { name: 'Add pets…' }).click();
  const added = await toast('Added new-pet.').innerText({ timeout: 10000 });
  for (const part of ['Bad_Name not added: its folder name', 'good-pet not added: a pet with that name is already in P9', 'link-sheet not added: it is not a petdex pet', 'no-sheet not added']) assert.ok(added.includes(part), part + ' in ' + added);
  assert.deepEqual((await readdir(path.join(pets, 'new-pet'))).sort(), ['pet.json', 'spritesheet.png']);
  assert.deepEqual(JSON.parse(await readFile(path.join(pets, 'new-pet', 'pet.json'), 'utf8')), { id: 'new-pet', displayName: 'New', description: 'x', spritesheetPath: 'spritesheet.png' });
  await group.locator('figcaption', { hasText: /^New$/ }).waitFor();
  // The long toast can sit over the pet menu: close it first.
  await toast('Added new-pet.').locator('[data-slot="toast-close"]').click();
  await toast('Added new-pet.').waitFor({ state: 'detached', timeout: 5000 });
  await group.getByRole('button', { name: 'Mission Control', exact: true }).click();
  await pick('System', 'New');
  await page.waitForFunction(() => window.p9.getSettings().then((s) => s.pet.mission.system === 'new-pet'), null, { timeout: 5000 });
  await shot('next-settings-pets');
  // Remove: a cancel keeps it; a yes removes the folder and clears it from Mission's pets.
  page.once('dialog', (d) => d.dismiss());
  await group.getByRole('button', { name: 'Remove New' }).click();
  await sleep(300);
  assert.deepEqual((await readdir(path.join(pets, 'new-pet'))).sort(), ['pet.json', 'spritesheet.png']);
  page.once('dialog', (d) => { assert.equal(d.message(), 'Remove New from P9? Any copy in ~/.codex/pets stays.'); d.accept(); });
  await group.getByRole('button', { name: 'Remove New' }).click();
  await group.getByRole('button', { name: 'Remove New' }).waitFor({ state: 'detached', timeout: 5000 });
  await assert.rejects(readdir(path.join(pets, 'new-pet')), { code: 'ENOENT' });
  await page.waitForFunction(() => window.p9.getSettings().then((s) => s.pet.mission.system === null), null, { timeout: 5000 });

  // "Use these pets in all focus modes" copies Chat's picks, System and one per agent (AGY's included); show, size and spots stay per focus.
  await group.getByRole('button', { name: 'Chat Focus', exact: true }).click();
  const before = (await settingsNow()).pet, picks = (o) => ({ system: o.system, claude: o.claude, codex: o.codex, agy: o.agy ?? null });
  const all = group.getByRole('button', { name: 'Use these pets in all focus modes' });
  await all.click();
  await page.waitForFunction(() => document.querySelector('[data-slot="settings-pets"]') && [...document.querySelectorAll('[data-slot="settings-pets"] button')].some((b) => b.textContent.includes('Use these pets in all focus modes') && b.disabled), null, { timeout: 5000 });
  const after = (await settingsNow()).pet;
  for (const m of ['dev', 'mission']) assert.deepEqual(picks(after[m]), picks(before.chat), m);
  for (const m of ['dev', 'mission']) assert.deepEqual([after[m].on, after[m].size], [before[m].on, before[m].size], m + ' keeps its show and size');
  assert.deepEqual(after.chat, before.chat);
  assert.notDeepEqual(picks(before.dev), picks(before.chat), 'the copy changed something');
  [file, side] = await onDisk();
  assert.ok(oldPetsOk(file), 'after Use these pets in all focus modes: ' + JSON.stringify(file.pet));
  assert.deepEqual(side, { chat: { agy: 'good-pet' }, dev: { agy: 'good-pet' }, mission: { agy: 'good-pet' } });
  // main's pet handlers refuse a link, a path and a bad name, whatever the page sends.
  assert.deepEqual([await ipc('p9:pet-remove', 'link-folder'), await ipc('p9:pet-remove', '../good-pet'), await ipc('p9:pet-remove', 'Bad_Name'), await ipc('p9:pet-remove'), await ipc('p9:pet-add', '/tmp')],
    ['pet-refused', 'ipc-sender-refused', 'ipc-sender-refused', 'ipc-sender-refused', 'ipc-sender-refused']);
  assert.equal((await readdir(path.join(pets, 'good-pet'))).length, 2, 'the link target is untouched');
  await closeSettings();

  // Import: only names in ~/.codex/pets that P9 lacks are offered, and each goes through Add's checks.
  const petdex = path.join(home, 'fake-home', '.codex', 'pets');
  await pet(petdex, 'imp-pet', { displayName: 'Imp', extra: 'not copied' }, { 'spritesheet.png': png, 'run.sh': '#!/bin/sh\n' });
  await pet(petdex, 'good-pet', {}, { 'spritesheet.png': png });
  await pet(petdex, 'Bad_Name', {}, { 'spritesheet.png': png });
  await pet(petdex, 'imp-link', {}); await symlink(path.join(petdex, 'imp-pet', 'spritesheet.png'), path.join(petdex, 'imp-link', 'spritesheet.png'));
  await app.evaluate(({ app }, dir) => app.setPath('home', dir), path.join(home, 'fake-home'));
  await openSettings();
  const importBtn = group.getByRole('button', { name: /^Import \d+ new petdex pets?$/ });
  assert.equal(await importBtn.textContent({ timeout: 5000 }), 'Import 2 new petdex pets');
  await importBtn.click();
  const imported = await toast('Added imp-pet.').innerText({ timeout: 10000 });
  assert.ok(imported.includes('imp-link not added: it is not a petdex pet'), imported);
  assert.deepEqual((await readdir(path.join(pets, 'imp-pet'))).sort(), ['pet.json', 'spritesheet.png']);
  assert.equal((await readdir(path.join(pets, 'good-pet'))).length, 2, 'an existing pet is not replaced');
  await group.locator('figcaption', { hasText: /^Imp$/ }).waitFor();
  await group.getByRole('button', { name: 'Import 1 new petdex pet', exact: true }).waitFor({ timeout: 5000 }); // the refused one is still offered
  assert.equal(await ipc('p9:pet-import', '/tmp'), 'ipc-sender-refused');
  await closeSettings();
  // CODEX_HOME: Codex's own pets folder is offered too (petdex itself still writes ~/.codex/pets, so that one stays).
  await pet(path.join(home, 'codex-home', 'pets'), 'ch-pet', {}, { 'spritesheet.png': png });
  await app.evaluate(({}, dir) => { process.env.CODEX_HOME = dir; }, path.join(home, 'codex-home'));
  await openSettings();
  await group.getByRole('button', { name: 'Import 2 new petdex pets', exact: true }).click({ timeout: 5000 });
  await toast('Added ch-pet.').waitFor({ timeout: 10000 });
  assert.deepEqual((await readdir(path.join(pets, 'ch-pet'))).sort(), ['pet.json', 'spritesheet.png']);
  await app.evaluate(() => { delete process.env.CODEX_HOME; });
  await closeSettings();

  // Install (the npm command petdex.dev shows): main fetches only petdex.dev's manifest and the pet's two files from
  // assets.petdex.dev (a stand-in fetch here), never runs npx, and each pet goes through Add's checks.
  await app.evaluate(({}, b64) => {
    const files = { 'https://petdex.dev/api/manifest/v2': JSON.stringify({ v: 2, assetBase: 'https://assets.petdex.dev', fields: [], pets: [
      ['dex-pet', 'Dex', 'creature', null, 'pets/dex/sprite.png', 'pets/dex/petjson.json', null, 1],
      ['far-pet', 'Far', 'creature', null, 'https://evil.example/sprite.png', 'https://evil.example/pet.json', null, 1]] }),
      'https://assets.petdex.dev/pets/dex/petjson.json': JSON.stringify({ id: 'dex', displayName: 'Dex', description: 'x', spritesheetPath: '../../evil.png' }),
      'https://assets.petdex.dev/pets/dex/sprite.png': Buffer.from(b64, 'base64') };
    globalThis.petdexSeen = [];
    globalThis.fetch = async (url) => { globalThis.petdexSeen.push(String(url)); return files[url] ? new Response(files[url]) : new Response('no', { status: 404 }); };
  }, png.toString('base64'));
  await openSettings();
  const cmd = group.getByRole('textbox', { name: 'Pet install command' }), install = group.getByRole('button', { name: 'Install', exact: true });
  await cmd.fill('npx petdex@latest install dex-pet far-pet nope-pet');
  await install.click();
  const installed = await toast('Added dex-pet.').innerText({ timeout: 10000 });
  assert.ok(installed.includes('far-pet not added: it is not a petdex pet') && installed.includes('nope-pet not added: petdex.dev has no pet by that name'), installed);
  assert.deepEqual((await readdir(path.join(pets, 'dex-pet'))).sort(), ['pet.json', 'spritesheet.png']);
  assert.ok(!(await app.evaluate(() => globalThis.petdexSeen)).some((u) => !u.startsWith('https://petdex.dev/') && !u.startsWith('https://assets.petdex.dev/')), 'only petdex hosts fetched');
  await group.locator('figcaption', { hasText: /^Dex$/ }).waitFor();
  await cmd.fill('rm -rf ~'); await install.click();
  await toast('not added: paste the install command from petdex.dev').waitFor({ timeout: 10000 });
  await shot('next-settings-pets-install');
  assert.equal(await ipc('p9:pet-install', 42), 'ipc-sender-refused');
  // A long typo is refused at once (a one-regex parse once took hours on this: catastrophic backtracking in main).
  const typo = await app.evaluate(async ({ ipcMain, BrowserWindow }) => {
    const sender = BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().includes('/next/')).webContents, started = performance.now();
    const result = await ipcMain._invokeHandlers.get('p9:pet-install')({ sender, senderFrame: sender.mainFrame }, 'install ' + 'a'.repeat(290) + '!');
    return { why: result.refused[0]?.why, ms: performance.now() - started };
  });
  assert.equal(typo.why, 'command'); assert.ok(typo.ms < 500, typo.ms + ' ms');
});
