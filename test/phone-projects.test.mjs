// N1 step 2 point 12: the phone's chat list groups by project the way the desktop's left panel does. One section per
// project in the order they were made, then Chats; a chat's project is the daemon's id, never its folder; an archived
// project's chats are under Chats and an archived chat is not listed. A chat moved into a project on the desktop moves
// on the phone without a reload.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { mkdir, rename } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { chromium } from '@playwright/test';
import { remoteDaemon, passkeyDevice, enrollDevice, http, authenticated, root } from './helpers.mjs';

// The desktop's own calls (every POST carries an x-p9-op).
const call = (server, route, body) => http({ socketPath: server.credentials.socketPath, route, method: body === undefined ? 'GET' : 'POST',
  headers: { ...authenticated(server.credentials), ...(body === undefined ? {} : { 'content-type': 'application/json', 'x-p9-op': randomUUID() }) },
  body: body === undefined ? undefined : JSON.stringify(body) }).then((r) => ({ status: r.status, ...JSON.parse(r.text) }));
const until = async (check, what) => {
  for (let i = 0; i < 150; i++) { if (await check()) return; await new Promise((resolve) => setTimeout(resolve, 100)); }
  throw new Error('timed out: ' + what);
};
// The list as the phone draws it: each heading with the chat ids under it, in order.
const groups = (page) => page.evaluate(() => {
  const out = []; for (const el of document.querySelectorAll('#chatList > *')) {
    if (el.matches('h2.sec')) out.push([el.textContent, []]); else if (el.dataset.chat && out.length) out.at(-1)[1].push(el.dataset.chat);
  } return out;
});

test('phone: the chat list groups by project (point 12)', { timeout: 180000 }, async (t) => {
  const server = await remoteDaemon(t, { args: ['--acp-override', path.join(root, 'test/fake-acp-agent.mjs')] });
  await mkdir(path.join(server.workspace, 'site'), { recursive: true });
  const project = async (name, work) => { const r = await call(server, '/projects', { name, work }); assert.equal(r.status, 201, JSON.stringify(r)); return r.project.id; };
  const site = await project('Site', { kind: 'linked', folder: 'site' });
  const garden = await project('Garden', { kind: 'p9' });
  const old = await project('Old', { kind: 'p9' });
  const chat = async (body) => { const r = await call(server, '/chat', { provider: 'claude', ...body }); assert.equal(r.status, 201, JSON.stringify(r)); return r.conversation; };
  const inSite = await chat({ project: site }), inGarden = await chat({ project: garden }), loose = await chat({});
  const sameFolder = await chat({ folder: 'site' }), inOld = await chat({ project: old }), hidden = await chat({ project: site });
  assert.equal((await call(server, '/projects/' + old, { archived: true })).status, 200);
  assert.equal((await call(server, '/chat/' + hidden + '/archive', { archived: true })).status, 200);

  const browser = await chromium.launch();
  t.after(() => browser.close());
  const device = await passkeyDevice(browser, server, 'phone-projects');
  const session = await enrollDevice(server, device);
  const { page, context } = device;
  await page.setViewportSize({ width: 390, height: 844 });
  await context.addCookies([{ name: 'p9s', value: session.token, url: server.origin, httpOnly: true, secure: true, sameSite: 'Strict' }]);
  await context.addInitScript(() => { Object.defineProperty(navigator, 'onLine', { get: () => true, configurable: true }); if (navigator.serviceWorker) navigator.serviceWorker.register = async () => undefined; });
  await page.goto(server.origin + '/phone/');
  await page.evaluate((csrf) => sessionStorage.setItem('p9-csrf', csrf), session.csrf);
  await page.reload();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForSelector('h1:text("Chats")');
  await until(async () => (await groups(page)).length >= 3, 'the sections drawn: ' + JSON.stringify(await groups(page)));
  const sorted = (g) => g.map(([label, ids]) => [label, [...ids].sort()]);
  assert.deepEqual(sorted(await groups(page)), sorted([['Site', [inSite]], ['Garden', [inGarden]], ['Chats', [loose, sameFolder, inOld]]]),
    'projects in the order made, then Chats; the folder alone decides nothing, an archived project\'s chat is in Chats, an archived chat is not listed');

  // Moved into Garden on the desktop: the phone follows on its next poll.
  assert.equal((await call(server, '/chat/' + loose + '/project', { project: garden })).status, 200);
  await until(async () => JSON.stringify(sorted(await groups(page))) === JSON.stringify(sorted([['Site', [inSite]], ['Garden', [inGarden, loose]], ['Chats', [sameFolder, inOld]]])),
    'the moved chat under Garden: ' + JSON.stringify(await groups(page)));
});

test('phone: an empty chat shows and changes its starting folder', { timeout: 180000 }, async (t) => {
  const server = await remoteDaemon(t, { args: ['--acp-override', path.join(root, 'test/fake-acp-agent.mjs')] });
  await mkdir(path.join(server.workspace, 'site'), { recursive: true });
  // O12 piece 3: the folder is a git repository, so its branch shows beside it and follows a switch after a turn.
  const gitSite = (...args) => execFileSync('git', args, { cwd: path.join(server.workspace, 'site') });
  gitSite('init', '-q', '-b', 'o12-site');
  await until(async () => (await call(server, '/chat?lists=fresh')).lists?.claude?.state === 'ok', 'the agent model list is available');
  const original = (await call(server, '/chat', { provider: 'claude' })).conversation;
  const browser = await chromium.launch(); t.after(() => browser.close());
  const device = await passkeyDevice(browser, server, 'phone-folder');
  const session = await enrollDevice(server, device);
  const { page, context } = device;
  await page.setViewportSize({ width: 390, height: 844 });
  await context.addCookies([{ name: 'p9s', value: session.token, url: server.origin, httpOnly: true, secure: true, sameSite: 'Strict' }]);
  await context.addInitScript(() => { Object.defineProperty(navigator, 'onLine', { get: () => true, configurable: true }); if (navigator.serviceWorker) navigator.serviceWorker.register = async () => undefined; });
  await page.goto(server.origin + '/phone/'); await page.evaluate((csrf) => sessionStorage.setItem('p9-csrf', csrf), session.csrf); await page.reload();
  // #618 r1: a folder read whose 404 is newer than a folder event the phone already has: the line says unavailable and the
  // empty chat offers no picker (the 404's cursor is kept; the line and the picker read one folder state).
  await mkdir(path.join(server.workspace, 'o12-plain'), { recursive: true });
  const plainChat = (await call(server, '/chat', { provider: 'claude', folder: 'o12-plain' })).conversation;
  // A #chat= change names only a chat the phone already lists, so wait for the new chat before the hash change (CI race).
  await until(() => page.evaluate((id) => [...document.querySelectorAll('#conversation option')].some((o) => o.value === id), plainChat), 'the phone lists the new chat');
  let answer;
  // Only plainChat's read: the phone may read another chat's folder first, and holding that one let plainChat's read publish
  // its folder event before gotFolder listens (CI, O339).
  const plainFolder = (url) => url.pathname === '/chat/' + plainChat + '/folder';
  await page.route(plainFolder, (route) => { answer = (json) => route.fulfill({ status: 404, json }); }, { times: 1 });
  await page.goto(server.origin + '/phone/#chat=' + plainChat);
  await until(async () => !!answer, 'the phone folder read, held');
  // Every events read from the available event on is held, so the phone has that event and not the newer unavailable one.
  let known, holdFrom, wakeEvents; const knownAt = new Promise((resolve) => { known = resolve; }), eventsAsleep = new Promise((resolve) => { wakeEvents = resolve; });
  const eventReads = (url) => new URL(url).pathname.endsWith('/chat/events');
  await page.route(eventReads, async (route) => {
    const from = await knownAt, after = Number(new URL(route.request().url()).searchParams.get('after'));
    if (after >= from) await eventsAsleep;
    await route.continue().catch(() => {});
  });
  // plainChat's folder event only: another chat's unheld read publishes its own folder event (#777 r1).
  const plainFolderEvent = (text) => { try { return (JSON.parse(text).events ?? []).some((e) => e.type === 'folder' && JSON.stringify(e).includes(plainChat)); } catch { return false; } };
  const gotFolder = page.waitForResponse(async (r) => eventReads(r.url()) && plainFolderEvent(await r.text().catch(() => '')), { timeout: 30000 });
  const available = await call(server, '/chat/' + plainChat + '/folder');
  assert.equal(available.status, 200); holdFrom = available.cursor; known(holdFrom);
  await gotFolder;
  await rename(path.join(server.workspace, 'o12-plain'), path.join(server.workspace, 'o12-plain-gone'));
  const gone = await call(server, '/chat/' + plainChat + '/folder');
  assert.equal(gone.error, 'folder-unavailable'); assert.ok(gone.cursor > holdFrom, 'the 404 is the newer event');
  // The read's 5 s retry is held too, so nothing below depends on how fast the runner is (cut r1, O293).
  let retry; await page.route(plainFolder, (route) => { retry = route; }, { times: 1 });
  await answer({ error: 'folder-unavailable', cursor: gone.cursor });
  await page.locator('#events .empty', { hasText: 'Folder unavailable' }).waitFor({ timeout: 5000 });
  assert.match(await page.locator('#events .empty').innerText(), /Folder unavailable/, 'the 404 newer than the event the phone has wins');
  assert.equal(await page.locator('[data-chat-folder]').count(), 0, 'no picker for a folder the daemon says is gone');
  // #618 r2 (cut): the folder comes back and its event reaches the phone before the read's 5 s retry. The line shows it, but
  // the picker waits for a read that answered (a failed one has no workspace, so the root would be saved as an absolute path).
  await rename(path.join(server.workspace, 'o12-plain-gone'), path.join(server.workspace, 'o12-plain'));
  const back = await call(server, '/chat/' + plainChat + '/folder');
  assert.equal(back.status, 200); assert.ok(back.cursor > gone.cursor, 'the folder is back as a newer event');
  wakeEvents(); await page.unroute(eventReads);
  await page.locator('#events .empty', { hasText: path.join(server.workspace, 'o12-plain') }).waitFor({ timeout: 10000 });
  await until(async () => !!retry, 'the retry read, held');
  assert.equal(await page.locator('[data-chat-folder]').count(), 0, 'no picker until a read answers with the workspace');
  await retry.continue();
  await page.locator('[data-chat-folder]').first().waitFor({ timeout: 10000 }); // the retry answered: the picker is back
  assert.equal((await call(server, '/chat/' + plainChat + '/delete', {})).status, 200); // the steps below count one chat
  await page.goto(server.origin + '/phone/');
  // #617 r1: a folder read that fails shows as unavailable and is asked again by itself, with nothing else drawn meanwhile.
  // O293 batch 5: the retry read is held; until it answers, the line still says unavailable (the 5 s timer deleted the
  // answer, so the line showed the older folder event meanwhile and a slow runner's check could land there).
  // Only original's reads, kept narrow like plainFolder so a chat added later cannot take the hold (O339).
  const originalFolder = (url) => url.pathname === '/chat/' + original + '/folder';
  let retried; await page.route(originalFolder, (route) => { retried = route; }, { times: 1 });
  await page.route(originalFolder, (route) => route.abort(), { times: 1 }); // the newer route answers first
  await page.locator(`[data-chat="${original}"]`).click();
  await page.locator('#events', { hasText: 'Folder unavailable' }).waitFor({ timeout: 15000 });
  await until(async () => !!retried, 'the retry read, held', 15000);
  await page.waitForTimeout(300);
  assert.match(await page.locator('#events').innerText(), /Folder unavailable/, 'the failed answer shows until the retry answers');
  await retried.continue();
  await page.locator('[data-chat-folder]').filter({ hasText: server.workspace }).waitFor({ timeout: 15000 });
  assert.equal(await page.locator('#gap').isHidden(), true, 'no gap before swap');
  await page.waitForFunction(() => [...document.querySelectorAll('#model option')].some(o => o.value === 'haiku'), null, { timeout: 20000 });
  await page.click('#modePill'); await page.click('#sheet[open] [data-mode="Plan"]');
  await page.click('#modelBtn'); await page.click('#sheet[open] [data-model="haiku"]');
  await page.locator('#prompt').fill('draft survives');
  await page.locator('#attachInput').setInputFiles({ name: 'photo.png', mimeType: 'image/png', buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64') });
  await page.locator('#attached img[alt="photo.png"]').waitFor();
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT phone-folder-welcome ' + (await page.screenshot()).toString('base64'));
  await page.locator('[data-chat-folder]').click();
  await page.locator('[data-chat-folder-at="site"]').waitFor();
  await page.waitForTimeout(500);
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT phone-folder-picker ' + (await page.screenshot()).toString('base64'));
  await page.locator('[data-chat-folder-at="site"]').click();
  // O61: the chat list read after the swap is held; text typed meanwhile (the sheet dismissed) must go with the new chat.
  let swapped = false, free; const gate = new Promise((done) => { free = done; });
  await page.route('**/chat/*/delete', (route) => { swapped = true; return route.continue(); });
  await page.route(/\/chat\?lists=fresh/, async (route) => { if (swapped) await gate; return route.continue().catch(() => {}); });
  await page.locator('[data-chat-folder-select]').click();
  await until(async () => { const x = (await call(server, '/chat')).conversations; return x.length === 1 && x[0].folder === 'site' && x[0].id !== original; }, 'phone folder swap');
  await page.waitForTimeout(300);
  await page.evaluate(() => document.querySelector('#sheet').close());
  assert.equal(await page.locator('#prompt').inputValue(), 'draft survives', 'the box lost its text during the swap');
  await page.locator('#prompt').fill('draft survives, with more typed during the swap');
  // The chat on screen is already the new one, so the text is saved under it and a send would go to it, with the read still held.
  const swappedTo = (await call(server, '/chat')).conversations[0].id;
  await page.waitForFunction((id) => location.hash === '#chat=' + encodeURIComponent(id) && document.querySelector('#conversation').value === id && JSON.parse(localStorage.getItem('p9-drafts') ?? '{}')[id] === 'draft survives, with more typed during the swap', swappedTo, { timeout: 5000 });
  assert.equal(await page.evaluate((id) => Object.keys(JSON.parse(localStorage.getItem('p9-drafts') ?? '{}')).includes(id), original), false, 'text is kept under the deleted chat');
  free(); await page.unroute(/\/chat\?lists=fresh/);
  await page.locator('[data-chat-folder]').filter({ hasText: path.join(server.workspace, 'site') }).waitFor();
  assert.equal(await page.locator('#mode').inputValue(), 'Plan');
  assert.equal(await page.locator('#model').inputValue(), 'haiku');
  await page.locator('#attached img[alt="photo.png"]').waitFor({ timeout: 10000 });
  assert.equal(await page.locator('#prompt').inputValue(), 'draft survives, with more typed during the swap');
  await page.reload();
  await page.locator('#attached img[alt="photo.png"]').waitFor({ timeout: 15000 });
  assert.equal(await page.locator('#prompt').inputValue(), 'draft survives, with more typed during the swap');
  assert.equal(await page.locator('#gap').isHidden(), true, 'no gap immediately after swap');
  const id = (await call(server, '/chat')).conversations[0].id;
  await page.locator('#prompt').fill('photo check'); await page.locator('#composer button[type=submit]').click();
  await page.locator('#events', { hasText: '[image image/png' }).waitFor({ timeout: 20000 });
  await page.locator('#prompt').fill('cwd'); await page.locator('#composer button[type=submit]').click();
  await page.locator('#events', { hasText: 'cwd:new:' + path.join(server.workspace, 'site') }).waitFor({ timeout: 20000 });
  await page.locator('.chat-folder-readonly', { hasText: ' · o12-site' }).waitFor({ timeout: 10000 });
  gitSite('symbolic-ref', 'HEAD', 'refs/heads/o12-next');
  for (const text of ['hello', 'again']) { await page.locator('#prompt').fill(text); await page.locator('#composer button[type=submit]').click(); await page.locator('#events', { hasText: 'echo:' + text }).waitFor({ timeout: 20000 }); }
  assert.equal(await page.locator('[data-chat-folder]').count(), 0, 'sent chat cannot change folder');
  await page.locator('.chat-folder-readonly', { hasText: ' · o12-next' }).waitFor({ timeout: 10000 });
  assert.equal(await page.locator('.chat-folder-readonly').innerText(), path.join(server.workspace, 'site') + ' · o12-next');
  // The daemon sends a 'folder' event only when a turn end changed the folder or branch: a turn that changed nothing still
  // ends on its own end event.
  const say = async (text) => { await page.locator('#prompt').fill(text); await page.locator('#composer button[type=submit]').click(); await page.locator('#events', { hasText: 'echo:' + text }).waitFor({ timeout: 20000 }); };
  const newest = async () => (await call(server, '/chat/events?after=0&tail=1&only=' + id)).events.at(-1);
  await say('same');
  await until(async () => (await newest()).type === 'turn-end', 'the unchanged turn ends');
  // A folder read that answers after a newer folder event does not win (#616): the page opens again with its read held,
  // answering what the daemon said before the switch.
  const before = (await newest()).cursor;
  let release;
  await page.route(/\/chat\/[^/]+\/folder$/, (route) => { release = () => route.fulfill({ json: { folder: path.join(server.workspace, 'site'), workspace: server.workspace, branch: 'o12-next', cursor: before } }); }, { times: 1 });
  await page.reload();
  await until(async () => !!release, 'the held folder read');
  gitSite('symbolic-ref', 'HEAD', 'refs/heads/o12-new');
  await say('new');
  await until(async () => (await newest()).type === 'folder', 'the folder event after the switch');
  await release();
  await page.locator('.chat-folder-readonly', { hasText: ' · o12-new' }).waitFor({ timeout: 15000 });
  const folders = (await call(server, '/chat/events?after=0&only=' + id)).events.filter((event) => event.type === 'folder');
  assert.deepEqual(folders.map((event) => event.data.branch), ['o12-site', 'o12-next', 'o12-new'], 'the first turn end records the branch, then one event per switch, none for the unchanged turns');
  // #617 r1: a catch-up (a full page behind) keeps only the newest blocks, which no longer hold the folder event; the line
  // keeps the newest branch, not the held read's older one. #617 r2: a folder read started before the catch-up and answered
  // after it (the older branch) is dropped, and the line reads again.
  let late, asks = 0;
  const folderReads = async (route) => { asks += 1; if (asks === 1) return route.abort(); late = () => route.fulfill({ json: { folder: path.join(server.workspace, 'site'), workspace: server.workspace, branch: 'o12-next', cursor: before } }); };
  await page.route(/\/chat\/[^/]+\/folder$/, folderReads, { times: 2 });
  await page.reload(); // its first folder read fails; the one 5 s later is held across the catch-up
  await until(async () => !!late, 'the folder read held across the catch-up');
  let wake; const asleep = new Promise((resolve) => { wake = resolve; });
  const reads = (url) => new URL(url).pathname.endsWith('/chat/events');
  await page.route(reads, async (route) => { await asleep; await route.continue().catch(() => {}); });
  const mark = (await newest()).cursor;
  await call(server, '/chat/' + id + '/prompt', { text: 'stream 600' });
  await until(async () => { const last = await newest(); return last.type === 'turn-end' && last.cursor > mark + 500; }, 'the streamed turn ends, a full page behind');
  wake();
  await page.locator('text=step 600 done. >> visible=true').first().waitFor({ timeout: 60000 });
  await page.unroute(reads);
  await late();
  await page.locator('.chat-folder-readonly', { hasText: ' · o12-new' }).waitFor({ timeout: 15000 });
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT phone-folder-readonly ' + (await page.screenshot()).toString('base64'));
  assert.equal(await page.locator('#gap').isHidden(), true, 'the empty chat swap does not report a history gap');
  assert.notEqual(id, original);
});

test('phone: folder browsing and outside chat folders require unrestricted mode', { timeout: 120000 }, async (t) => {
  const server = await remoteDaemon(t, {});
  const outside = path.join(server.directory, 'outside-workspace'); await mkdir(outside, { recursive: true });
  const browser = await chromium.launch(); t.after(() => browser.close());
  const device = await passkeyDevice(browser, server, 'phone-folder-security');
  const session = await enrollDevice(server, device);
  const folderRoute = '/files/folders?' + new URLSearchParams({ path: outside });
  const remote = (route, options = {}) => server.remote(route, { session, ...options });
  assert.equal((await remote(folderRoute)).status, 403, 'file protection on refuses outside browsing');
  assert.equal((await server.desk('/file-protection', 'POST', { on: false })).status, 200);
  assert.equal((await remote(folderRoute)).status, 200, 'unrestricted permits folder browsing');
  const create = () => remote('/chat', { method: 'POST', body: { provider: 'claude', folder: outside }, headers: { 'x-p9-op': randomUUID() } });
  assert.equal((await create()).status, 201, 'unrestricted permits outside chat folder');
  assert.equal((await server.desk('/agent-lock', 'POST', { on: true })).status, 200);
  assert.equal((await remote(folderRoute)).status, 403, 'agent lock refuses outside browsing');
  assert.equal((await create()).status, 400, 'agent lock refuses outside chat folder');
  assert.equal((await server.desk('/agent-lock', 'POST', { on: false })).status, 200);
  assert.equal((await server.desk('/file-protection', 'POST', { on: true })).status, 200);
  assert.equal((await create()).status, 400, 'file protection refuses outside chat folder');
});

// O210 (plan A): a project's heading opens its sprints (GET /projects/:id on the phone's listener), drawn with no chats too.
// A sprint not closed has one button that types the ask into a chat of the project: its newest chat that is no sprint's,
// else a new one in the project. The text is added once to what the chat already has typed. Start and Close stay
// desktop presses; the agent asks the user here. A multi-line approval (start_sprint's scripts) shows its lines.
test('O210: the phone shows a project\'s sprints, and Ask to start / close types the ask into a chat of the project', { timeout: 180000 }, async (t) => {
  const server = await remoteDaemon(t, { args: ['--acp-override', path.join(root, 'test/fake-acp-agent.mjs')] });
  const project = async (name) => { const r = await call(server, '/projects', { name, work: { kind: 'p9' } }); assert.equal(r.status, 201, JSON.stringify(r)); return r.project.id; };
  const site = await project('Site'), empty = await project('Empty');
  const own = (await call(server, '/chat', { provider: 'claude', project: site })).conversation;
  const prep = async (id, title) => { const r = await call(server, '/projects/' + id + '/sprints', { title }); assert.equal(r.status, 201, JSON.stringify(r)); return r.sprint; };
  const s1 = await prep(empty, 'S1'), s2 = await prep(site, 'S2');

  const browser = await chromium.launch();
  t.after(() => browser.close());
  const device = await passkeyDevice(browser, server, 'phone-sprints');
  const session = await enrollDevice(server, device);
  const { page, context } = device;
  await page.setViewportSize({ width: 390, height: 844 });
  await context.addCookies([{ name: 'p9s', value: session.token, url: server.origin, httpOnly: true, secure: true, sameSite: 'Strict' }]);
  await context.addInitScript(() => { Object.defineProperty(navigator, 'onLine', { get: () => true, configurable: true }); if (navigator.serviceWorker) navigator.serviceWorker.register = async () => undefined; });
  await page.goto(server.origin + '/phone/');
  await page.evaluate((csrf) => sessionStorage.setItem('p9-csrf', csrf), session.csrf);
  await page.reload();
  await page.setViewportSize({ width: 390, height: 844 });
  await until(async () => JSON.stringify(await groups(page)) === JSON.stringify([['Site', [own]], ['Empty', []]]), 'a project with no chat is listed too: ' + JSON.stringify(await groups(page)));
  const rows = () => page.evaluate(() => [...document.querySelectorAll('#sheet[open] .sprint-row')].map((r) => [r.querySelector('b').textContent, r.querySelector('small').textContent, r.querySelector('button')?.textContent ?? null]));
  const prompt = () => page.locator('#prompt').inputValue();
  const shown = (id) => page.waitForFunction((id) => location.hash === '#chat=' + id && document.querySelector('#conversation').value === id, id, { timeout: 10000 });

  // A project with no chat: its prepared sprint, and the ask goes to a new chat made in that project.
  await page.click(`#chatList [data-project="${empty}"]`);
  await until(async () => (await rows()).length === 1, 'Empty\'s sprint row: ' + await page.evaluate(() => document.querySelector('#sheetBody')?.innerHTML.slice(0, 300)));
  assert.deepEqual(await rows(), [['S1', 'Prepared, not started', 'Ask to start']]);
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT phone-sprints ' + (await page.screenshot()).toString('base64'));
  await page.click('#sheet[open] [data-sprint-ask="start"]');
  await until(async () => (await call(server, '/chat')).conversations.some((c) => c.project === empty), 'a chat made in Empty');
  const made = (await call(server, '/chat')).conversations.find((c) => c.project === empty).id;
  await shown(made);
  assert.equal(await prompt(), `Start the sprint "S1" (sprint ${s1}) with start_sprint.`);

  // A project with its own chat: the ask is added once to that chat's typed text, never sent by the tap.
  await page.click('[data-bar="chat"] [data-back]'); await page.click(`#chatList [data-chat="${own}"]`); await shown(own);
  await page.fill('#prompt', 'first this'); await page.click('[data-bar="chat"] [data-back]');
  for (let i = 0; i < 2; i++) {
    await page.click(`#chatList [data-project="${site}"]`);
    await until(async () => (await rows()).length === 1, 'Site\'s sprint row');
    await page.click('#sheet[open] [data-sprint-ask="start"]');
    await shown(own);
    if (i === 0) await page.click('[data-bar="chat"] [data-back]');
  }
  assert.equal(await prompt(), `first this\nStart the sprint "S2" (sprint ${s2}) with start_sprint.`);
  assert.equal((await call(server, '/chat/events?after=0&only=' + own)).events.filter((e) => e.type === 'user').length, 0, 'the tap sent something');
  assert.equal((await call(server, '/chat')).conversations.length, 2, 'a chat was made though the project has one');

  // Every state, as GET /projects/:id gives it: a started sprint asks to close (paused too), a closed one asks nothing.
  // The started sprint's lead is the project's chat here, so the ask goes to a new chat: a lead (or a worker) never asks.
  const at = Date.now();
  const real = await call(server, '/projects/' + site);
  await page.route('**/projects/' + site, async (route) => { const body = structuredClone(real);
    body.project.sprints = [real.project.sprints[0], { lead: own, title: 'Run', files: [], prep: false, started: at }, { lead: 'p1', title: 'Held', files: [], prep: false, started: at, paused: true },
      { lead: 'c1', title: 'Done', files: [], prep: false, started: at, closed: { at, by: 'owner' } }];
    return route.fulfill({ json: body }); });
  await page.click('[data-bar="chat"] [data-back]');
  await page.click(`#chatList [data-project="${site}"]`);
  await until(async () => (await rows()).length === 4, 'four sprint rows');
  const time = new Date(at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  assert.deepEqual(await rows(), [['S2', 'Prepared, not started', 'Ask to start'], ['Run', 'Started ' + time, 'Ask to close'], ['Held', 'Paused · Started ' + time, 'Ask to close'], ['Done', 'Closed ' + time, null]]);
  await page.click('#sheet[open] [data-lead="' + own + '"]');
  await until(async () => (await call(server, '/chat')).conversations.filter((c) => c.project === site).length === 2, 'a new chat in Site');
  const asker = (await call(server, '/chat')).conversations.find((c) => c.project === site && c.id !== own).id;
  await shown(asker);
  assert.equal(await prompt(), `Close the sprint "Run" (sprint ${own}) with close_sprint.`);
  await page.unroute('**/projects/' + site);

  // A question of several lines (start_sprint's, one script per line) is drawn line by line, and its spaces are kept
  // (#650 r1 3: two spaces inside a quoted argument stay two, so it reads as it will run).
  const question = 'Start it. Scripts, one per line:\na (after-close): node a.mjs\nb (after-close): cp "two  spaces.txt" "/tmp/out  dir/"';
  assert.equal((await call(server, '/chat/' + asker + '/prompt', { text: 'perm-json ' + JSON.stringify({ title: question }) })).status, 202);
  await page.waitForSelector('#events .msg.ask.open', { timeout: 15000 });
  assert.equal(await page.locator('#events .msg.ask.open > div').first().innerText(), question);
  await page.locator('#events .msg.ask.open').scrollIntoViewIfNeeded();
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT phone-approval-spaces ' + (await page.screenshot()).toString('base64'));

  // O210 fix1 (Reviewer on #402): a reply for a sheet no longer open is dropped. Empty's GET is held; the sheet is closed
  // and Site's opened and drawn; Empty's reply then arrives and must not replace Site's rows, or Ask would go to Empty.
  let release; const held = new Promise((r) => { release = r; });
  const hold = async (route) => { await held; return route.fulfill({ json: await call(server, '/projects/' + empty) }); };
  const arrived = () => page.waitForResponse((r) => r.url().endsWith('/projects/' + empty));
  const settle = () => page.evaluate(() => new Promise((r) => requestAnimationFrame(() => setTimeout(r, 200)))); // ponytail: the dropped reply's parse and draw are a few microtasks after its response
  const closeSheet = () => page.evaluate(() => document.querySelector('#sheet').close());
  await page.route('**/projects/' + empty, hold);
  await page.click('[data-bar="chat"] [data-back]');
  await page.click(`#chatList [data-project="${empty}"]`);
  await closeSheet();
  await page.click(`#chatList [data-project="${site}"]`);
  await until(async () => (await rows()).length === 1, 'Site\'s row while Empty\'s reply is held');
  let late = arrived(); release(); await late; await settle();
  assert.deepEqual([await page.locator('#sheetTitle').textContent(), await rows()], ['Site', [['S2', 'Prepared, not started', 'Ask to start']]], 'a late reply for Empty replaced Site\'s sheet');
  await page.click('#sheet[open] [data-sprint-ask="start"]');
  await shown(asker); // Site's newest chat that is no sprint's (Empty's would be `made`)
  // The same with a failing reply, while another sheet is open: that sheet stays as it is.
  release = null; const held2 = new Promise((r) => { release = r; });
  await page.unroute('**/projects/' + empty, hold);
  const hold2 = async (route) => { await held2; return route.fulfill({ status: 500, json: { error: 'held' } }); };
  await page.route('**/projects/' + empty, hold2);
  await page.click('[data-bar="chat"] [data-back]');
  await page.click(`#chatList [data-project="${empty}"]`);
  await closeSheet();
  await page.evaluate(() => dispatchEvent(new CustomEvent('p9-sheet', { detail: { title: 'Other', html: '<p id="otherSheet">another picker</p>' } })));
  late = arrived(); release(); await late; await settle();
  assert.deepEqual(await page.evaluate(() => [document.querySelector('#sheetTitle').textContent, document.querySelector('#sheetBody').innerHTML]), ['Other', '<p id="otherSheet">another picker</p>'], 'a late failure for Empty replaced another sheet');
  await page.unroute('**/projects/' + empty, hold2);
});

// O247: a tap on a chat row made while the list redraws still opens that chat. Before, any change to a row (another chat
// starting a turn reads "Working…") rewrote the whole list under the finger, and the tap went nowhere until tried again.
test('O247 phone: a tap held while the chat list redraws still opens the chat', { timeout: 180000 }, async (t) => {
  const server = await remoteDaemon(t, { args: ['--acp-override', path.join(root, 'test/fake-acp-agent.mjs')] });
  const chat = async (title) => {
    const r = await call(server, '/chat', { provider: 'claude', title }); assert.equal(r.status, 201, JSON.stringify(r));
    await call(server, '/chat/' + r.conversation + '/prompt', { text: 'hello' });
    await until(async () => (await call(server, '/chat/events?after=0&only=' + r.conversation)).events.some((e) => e.type === 'turn-end'), title + ' answered');
    return r.conversation;
  };
  for (let i = 1; i <= 8; i++) await chat('Filler ' + i); // below the two used: the list overflows a short screen (the scroll case)
  const tapped = await chat('Tapped'), busy = await chat('Busy');
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const device = await passkeyDevice(browser, server, 'phone-o247');
  const session = await enrollDevice(server, device);
  const { page, context } = device;
  await page.setViewportSize({ width: 390, height: 844 });
  await context.addCookies([{ name: 'p9s', value: session.token, url: server.origin, httpOnly: true, secure: true, sameSite: 'Strict' }]);
  await context.addInitScript(() => { Object.defineProperty(navigator, 'onLine', { get: () => true, configurable: true }); if (navigator.serviceWorker) navigator.serviceWorker.register = async () => undefined; });
  await page.goto(server.origin + '/phone/');
  await page.evaluate((csrf) => sessionStorage.setItem('p9-csrf', csrf), session.csrf);
  await page.reload();
  await page.waitForSelector(`#chatList .row[data-chat="${tapped}"]`);
  // Real touches (CDP): a finger down, then up, as a phone sends them, with pointer events and the tap's click.
  const cdp = await context.newCDPSession(page);
  await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 });
  const touch = (type, x, y) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] });
  const middle = async (id) => { const r = await page.locator(`#chatList .row[data-chat="${id}"]`).boundingBox(); return [r.x + r.width / 2, r.y + r.height / 2]; };
  const run = (id) => page.locator(`#chatList .row[data-chat="${id}"]`).getAttribute('data-run').catch(() => '');
  // Prompts a chat, then waits until the phone has taken in that prompt's events: it saves its event cursor (p9-cursor) after
  // each read it has handled, and the list redraw is asked for right after. A held list still shows the chat idle.
  const newest = async (id) => Math.max(0, ...(await call(server, '/chat/events?after=0&only=' + id)).events.map((e) => Number(e.cursor)));
  const prompted = async (id) => {
    const before = await newest(id);
    await call(server, '/chat/' + id + '/prompt', { text: 'slow' });
    await until(async () => (await call(server, '/chat')).conversations.find((c) => c.id === id)?.state === 'turn', id + ' running');
    const after = await newest(id); assert.ok(after > before, 'the prompt made events');
    await until(async () => Number(await page.evaluate(() => localStorage.getItem('p9-cursor'))) >= after, 'the phone took in the prompt');
    await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 100)));
  };
  await page.evaluate(() => { const now = () => performance.now(); addEventListener('pointerdown', (e) => { window.__ids = { down: e.pointerId, downAt: now() }; }, true); addEventListener('click', (e) => { Object.assign(window.__ids, { click: e.pointerId, at: now() }); }, true); addEventListener('pointerup', (e) => { Object.assign(window.__ids, { upAt: now() }); }, true); addEventListener('pointercancel', (e) => { Object.assign(window.__ids, { cancel: e.pointerId, cancelAt: now() }); }, true); window.__watch = (sel, attr, value) => { delete window.__ids.seen; const mo = new MutationObserver(() => { if (document.querySelector(sel)?.getAttribute(attr) === value) { window.__ids.seen = now(); mo.disconnect(); } }); mo.observe(document.body, { subtree: true, childList: true, attributes: true }); }; });
  let [x, y] = await middle(tapped);
  await touch('touchStart', x, y);
  await prompted(busy); // its row turns to "Working…": the list redraws
  assert.notEqual(await run(busy), 'working', 'the list waits while the finger is down');
  await page.evaluate((id) => window.__watch(`#chatList .row[data-chat="${id}"]`, 'data-run', 'working'), busy);
  await touch('touchEnd');
  await until(async () => page.evaluate(() => location.hash), 'a chat opened');
  assert.equal(await page.evaluate(() => decodeURIComponent(location.hash)), '#chat=' + tapped, 'the tapped chat opened');
  await until(async () => (await page.evaluate(() => window.__ids.seen)) !== undefined, 'the list redrew after the tap');
  const ids = await page.evaluate(() => window.__ids);
  assert.equal(ids.click, ids.down, 'the tap\'s click carries its touch\'s pointer id');
  assert.ok(ids.seen >= ids.at && ids.seen - ids.upAt < 500, 'redrawn ' + Math.round(ids.seen - ids.upAt) + ' ms after the lift, after its click and before the fallback');
  await page.evaluate(() => history.back());
  await until(async () => (await run(busy)) === 'working', 'the list redrew after the tap');
  // A finger that scrolls instead of tapping. The browser takes the touch (pointercancel): the list scrolls, redraws while the
  // finger is still down, and no chat opens.
  await page.setViewportSize({ width: 390, height: 420 });
  const scrolled = () => page.evaluate(() => { let e = document.querySelector('#chatList'); while (e && !(e.scrollHeight > e.clientHeight && /auto|scroll/.test(getComputedStyle(e).overflowY))) e = e.parentElement; return (e || document.scrollingElement).scrollTop; });
  assert.equal(await scrolled(), 0, 'the list starts at the top');
  [x, y] = await middle(tapped);
  await touch('touchStart', x, y);
  await prompted(tapped);
  assert.notEqual(await run(tapped), 'working', 'held while the finger rests on the row');
  await page.evaluate((id) => window.__watch(`#chatList .row[data-chat="${id}"]`, 'data-run', 'working'), tapped);
  for (let i = 1; i <= 8; i++) await touch('touchMove', x, y - i * 15);
  await until(async () => (await scrolled()) > 0, 'the list scrolled');
  await until(async () => (await run(tapped)) === 'working', 'the list redrew once the scroll took the touch, the finger still down');
  // The cancel ended the hold, not the 10 s cap: the browser cancelled this touch, and the list redrew right after the cancel,
  // sooner than 10 s from the touch's start (both timed in the page).
  const cancel = await page.evaluate(() => window.__ids);
  assert.equal(cancel.cancel, cancel.down, 'the browser cancelled this touch');
  assert.ok(cancel.seen >= cancel.cancelAt && cancel.seen - cancel.cancelAt < 300, 'redrawn right after the cancel');
  assert.ok(cancel.seen - cancel.downAt < 9500, 'redrawn ' + Math.round(cancel.seen - cancel.downAt) + ' ms after the touch began, before the 10 s cap');
  await touch('touchEnd');
  await page.waitForTimeout(300);
  assert.equal(await page.evaluate(() => location.hash), '', 'a scroll opens no chat');
  console.log('PASS O247 phone: a touch held while the list redrew opened the tapped chat; the list redrew after it and after a scroll');
});

// Starting a new chat inside a project from the phone: a project's sheet offers New chat with the same agent and
// profile rows as the + sheet, and the + sheet inside a project chat offers that project first while plain + keeps
// making a general chat under Chats.
test('phone: new chat inside a project from the project sheet and from the + sheet', { timeout: 180000 }, async (t) => {
  const server = await remoteDaemon(t, { args: ['--acp-override', path.join(root, 'test/fake-acp-agent.mjs')] });
  await mkdir(path.join(server.workspace, 'site'), { recursive: true });
  const project = async (name, work) => { const r = await call(server, '/projects', { name, work }); assert.equal(r.status, 201, JSON.stringify(r)); return r.project.id; };
  const site = await project('Site', { kind: 'linked', folder: 'site' });
  const garden = await project('Garden', { kind: 'p9' });
  const { profile } = await call(server, '/profiles', { name: 'Custom', baseUrl: 'https://models.example.test/api/', models: ['fast-1'], key: 'sk-profile-test-0f3a9c71d2e84b56' });
  assert.ok(profile?.id, 'saved real provider profile');

  const browser = await chromium.launch();
  t.after(() => browser.close());
  const device = await passkeyDevice(browser, server, 'phone-project-new-chat');
  const session = await enrollDevice(server, device);
  const { page, context } = device;
  await page.setViewportSize({ width: 390, height: 844 });
  await context.addCookies([{ name: 'p9s', value: session.token, url: server.origin, httpOnly: true, secure: true, sameSite: 'Strict' }]);
  await context.addInitScript(() => { Object.defineProperty(navigator, 'onLine', { get: () => true, configurable: true }); if (navigator.serviceWorker) navigator.serviceWorker.register = async () => undefined; });
  await page.goto(server.origin + '/phone/');
  await page.evaluate((csrf) => sessionStorage.setItem('p9-csrf', csrf), session.csrf);
  await page.reload();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForSelector('h1:text("Chats")');
  await until(async () => JSON.stringify(await groups(page)) === JSON.stringify([['Site', []], ['Garden', []]]), 'project sections listed: ' + JSON.stringify(await groups(page)));

  // 1. Project heading sheet: New chat button opens the shared agent + profile picker scoped to that project.
  await page.click(`#chatList [data-project="${site}"]`);
  await page.locator(`#sheet[open] [data-project-new="${site}"]`).waitFor({ timeout: 5000 });
  await page.locator('#sheet[open] .empty', { hasText: 'No sprints in this project' }).waitFor({ timeout: 5000 });
  await page.waitForTimeout(300);
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT phone-project-sheet-new-chat ' + (await page.screenshot()).toString('base64'));
  await page.click(`#sheet[open] [data-project-new="${site}"]`);
  await page.locator(`#sheet[open] [data-profile="${profile.id}"][data-profile-model="fast-1"][data-project="${site}"]`).waitFor({ timeout: 5000 });
  await page.click(`#sheet[open] [data-new="codex"][data-project="${site}"]`);
  await until(async () => (await call(server, '/chat')).conversations.length === 1, 'chat created from project sheet');
  const fromSheet = (await call(server, '/chat')).conversations[0];
  assert.equal(fromSheet.project, site, 'chat created from project sheet belongs to Site');
  assert.equal(fromSheet.provider, 'codex', 'non-Claude agent works from project sheet');
  assert.equal(fromSheet.folder, 'site', 'linked project chat starts in the project work folder');
  await page.waitForFunction((id) => location.hash === '#chat=' + encodeURIComponent(id), fromSheet.id, { timeout: 10000 });

  // Clicking a real project-scoped provider profile row sends profile, model and project on POST /chat.
  await page.click('[data-bar="chat"] [data-back]');
  await until(async () => JSON.stringify(await groups(page)) === JSON.stringify([['Site', [fromSheet.id]], ['Garden', []]]), 'chat shows under Site section');
  const profilePosts = [];
  await page.route(/\/chat$/, async (route) => {
    if (route.request().method() === 'POST') profilePosts.push(JSON.parse(route.request().postData() || '{}'));
    return route.continue();
  });
  await page.click(`#chatList [data-project="${site}"]`);
  await page.locator(`#sheet[open] [data-project-new="${site}"]`).waitFor({ timeout: 5000 });
  await page.click(`#sheet[open] [data-project-new="${site}"]`);
  await page.locator(`#sheet[open] [data-profile="${profile.id}"][data-profile-model="fast-1"][data-project="${site}"]`).click();
  await until(async () => (await call(server, '/chat')).conversations.length === 2, 'profile chat created from project sheet');
  await page.unroute(/\/chat$/);
  const fromProfile = (await call(server, '/chat')).conversations.find((c) => c.id !== fromSheet.id);
  assert.deepEqual(profilePosts.at(-1), { provider: 'claude', profile: profile.id, model: 'fast-1', project: site }, 'POST /chat carries profile, model and project');
  assert.equal(fromProfile.project, site, 'profile chat belongs to Site');
  assert.deepEqual(fromProfile.profile, { id: profile.id, name: 'Custom', model: 'fast-1', gone: false }, 'daemon recorded the profile and model');
  await page.waitForFunction((id) => location.hash === '#chat=' + encodeURIComponent(id), fromProfile.id, { timeout: 10000 });

  await page.click('[data-bar="chat"] [data-back]');
  await page.waitForSelector('h1:text("Chats")');

  // 2. From inside a project chat, the + sheet offers "In <project>" first; its first choice makes a chat in that project.
  await page.click(`#chatList [data-chat="${fromSheet.id}"]`);
  await page.waitForFunction((id) => location.hash === '#chat=' + encodeURIComponent(id), fromSheet.id, { timeout: 10000 });
  if (!process.env.GITHUB_ACTIONS) {
    console.log('P9_SHOT phone-chat-bar-390 ' + (await page.screenshot()).toString('base64'));
    await page.setViewportSize({ width: 320, height: 568 });
    await page.waitForTimeout(150);
    console.log('P9_SHOT phone-chat-bar-320 ' + (await page.screenshot()).toString('base64'));
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(150);
  }
  await page.click('[data-bar="chat"] #newChat');
  await page.locator('#sheet[open] h3.sheet-h', { hasText: 'In Site' }).waitFor({ timeout: 5000 });
  await page.locator(`#sheet[open] [data-profile="${profile.id}"][data-project="${site}"]`).waitFor({ timeout: 5000 });
  await page.locator(`#sheet[open] [data-profile="${profile.id}"]:not([data-project])`).waitFor({ timeout: 5000 });
  await page.waitForTimeout(300);
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT phone-plus-sheet-in-project ' + (await page.screenshot()).toString('base64'));
  await page.locator('#sheet[open] .opt').first().click();
  await until(async () => (await call(server, '/chat')).conversations.length === 3, 'third chat created from + inside project chat');
  const fromPlusInProject = (await call(server, '/chat')).conversations.find((c) => c.id !== fromSheet.id && c.id !== fromProfile.id);
  assert.equal(fromPlusInProject.project, site, 'first choice in + sheet inside a project chat makes a chat in that project');
  await page.waitForFunction((id) => location.hash === '#chat=' + encodeURIComponent(id), fromPlusInProject.id, { timeout: 10000 });

  // Plain choice under Chats from inside a project chat still makes a general chat under Chats.
  await page.click('[data-bar="chat"] #newChat');
  await page.locator('#sheet[open] [data-new="codex"]:not([data-project])').waitFor({ timeout: 5000 });
  await page.click('#sheet[open] [data-new="codex"]:not([data-project])');
  await until(async () => (await call(server, '/chat')).conversations.length === 4, 'plain chat created from + inside project chat');
  const plainFromInside = (await call(server, '/chat')).conversations.find((c) => ![fromSheet.id, fromProfile.id, fromPlusInProject.id].includes(c.id));
  assert.equal(plainFromInside.project, null, 'plain choice inside a project chat creates a general chat');
  await page.waitForFunction((id) => location.hash === '#chat=' + encodeURIComponent(id), plainFromInside.id, { timeout: 10000 });

  // 3. Plain + from the Chats list still makes a general chat under Chats.
  for (let i = 0; i < 3; i++) await page.click('[data-bar="chat"] [data-back]');
  await page.waitForSelector('h1:text("Chats")');
  await page.click('[data-bar="chat"] #newChat');
  await page.locator('#sheet[open] [data-new="claude"]:not([data-project])').waitFor({ timeout: 5000 });
  assert.equal(await page.locator('#sheet[open] h3.sheet-h').count(), 0, 'plain + on the Chats list shows no project heading');
  await page.click('#sheet[open] [data-new="claude"]');
  await until(async () => (await call(server, '/chat')).conversations.length === 5, 'plain chat created from Chats list +');
  const plainFromList = (await call(server, '/chat')).conversations.find((c) => ![fromSheet.id, fromProfile.id, fromPlusInProject.id, plainFromInside.id].includes(c.id));
  assert.equal(plainFromList.project, null, 'plain + makes a general chat with no project');
  await page.waitForFunction((id) => location.hash === '#chat=' + encodeURIComponent(id), plainFromList.id, { timeout: 10000 });

  await page.click('[data-bar="chat"] [data-back]');
  const sorted = (g) => g.map(([label, ids]) => [label, [...ids].sort()]);
  await until(async () => JSON.stringify(sorted(await groups(page))) === JSON.stringify(sorted([
    ['Site', [fromSheet.id, fromProfile.id, fromPlusInProject.id]],
    ['Garden', []],
    ['Chats', [plainFromInside.id, plainFromList.id]],
  ])), 'chats grouped under Site and Chats: ' + JSON.stringify(await groups(page)));

  // 4. When POST /chat fails (linked project folder missing), the failure reason is shown and no chat opens.
  await rename(path.join(server.workspace, 'site'), path.join(server.workspace, 'site-gone'));
  await page.click(`#chatList [data-project="${site}"]`);
  await page.locator(`#sheet[open] [data-project-new="${site}"]`).waitFor({ timeout: 5000 });
  await page.click(`#sheet[open] [data-project-new="${site}"]`);
  await page.click(`#sheet[open] [data-new="claude"][data-project="${site}"]`);
  await page.locator('#sheet[open] [role="status"]').waitFor({ state: 'visible', timeout: 5000 });
  assert.match(await page.locator('#sheet[open] [role="status"]').textContent(), /folder-unavailable/, 'failure notice shows the daemon refusal reason on the list');
  assert.equal(await page.evaluate(() => location.hash), '', 'no chat opened after failure');
  assert.equal((await call(server, '/chat')).conversations.length, 5, 'no chat was created after failure');
  await page.evaluate(() => document.querySelector('#sheet').close());

  // Inside a project chat, a failed create shows the reason in the existing composer notice.
  await page.click(`#chatList [data-chat="${fromSheet.id}"]`);
  await page.waitForFunction((id) => location.hash === '#chat=' + encodeURIComponent(id), fromSheet.id, { timeout: 10000 });
  await page.click('[data-bar="chat"] #newChat');
  await page.locator(`#sheet[open] [data-new="claude"][data-project="${site}"]`).click();
  await page.locator('#composerNote').waitFor({ state: 'visible', timeout: 5000 });
  assert.match(await page.locator('#composerNote').textContent(), /folder-unavailable/, 'failure notice shows in #composerNote inside a chat');
  assert.equal(await page.evaluate(() => location.hash), '#chat=' + encodeURIComponent(fromSheet.id), 'stays in current chat after failure');
  assert.equal((await call(server, '/chat')).conversations.length, 5, 'no chat created after failure inside chat');
});

// Navigation, race, focus and refusal invariants for phone New chat: browser Back after A -> + -> B lands on A,
// delayed creates do not hijack a newer sheet, focus on + stays on + when a turn starts, and Ask to start shows
// create refusals.
test('phone: new chat back history, delayed creates, + focus stability, and sprint ask refusal', { timeout: 180000 }, async (t) => {
  const server = await remoteDaemon(t, { args: ['--acp-override', path.join(root, 'test/fake-acp-agent.mjs')] });
  await mkdir(path.join(server.workspace, 'site'), { recursive: true });
  const site = (await call(server, '/projects', { name: 'Site', work: { kind: 'linked', folder: 'site' } })).project.id;
  const chatA = (await call(server, '/chat', { provider: 'claude', project: site })).conversation;
  const broken = (await call(server, '/projects', { name: 'Broken', work: { kind: 'linked', folder: 'site' } })).project.id;
  await call(server, '/projects/' + broken + '/sprints', { title: 'S1' });

  const browser = await chromium.launch();
  t.after(() => browser.close());
  const device = await passkeyDevice(browser, server, 'phone-project-invariants');
  const session = await enrollDevice(server, device);
  const { page, context } = device;
  await page.setViewportSize({ width: 390, height: 844 });
  await context.addCookies([{ name: 'p9s', value: session.token, url: server.origin, httpOnly: true, secure: true, sameSite: 'Strict' }]);
  await context.addInitScript(() => { Object.defineProperty(navigator, 'onLine', { get: () => true, configurable: true }); if (navigator.serviceWorker) navigator.serviceWorker.register = async () => undefined; });
  await page.goto(server.origin + '/phone/');
  await page.evaluate((csrf) => sessionStorage.setItem('p9-csrf', csrf), session.csrf);
  await page.reload();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForSelector(`#chatList [data-chat="${chatA}"]`);

  // 1. Browser Back after A -> + -> B lands on A (from Chats list and from a deep link).
  await page.click(`#chatList [data-chat="${chatA}"]`);
  await page.waitForFunction((id) => location.hash === '#chat=' + encodeURIComponent(id), chatA, { timeout: 10000 });
  await page.click('[data-bar="chat"] #newChat');
  await page.locator('#sheet[open] .opt').first().click();
  await until(async () => (await call(server, '/chat')).conversations.length === 2, 'chat B created');
  const chatB = (await call(server, '/chat')).conversations.find((c) => c.id !== chatA).id;
  await page.waitForFunction((id) => location.hash === '#chat=' + encodeURIComponent(id), chatB, { timeout: 10000 });
  await page.evaluate(() => history.back());
  await page.waitForFunction((id) => location.hash === '#chat=' + encodeURIComponent(id), chatA, { timeout: 5000 });
  await page.evaluate(() => history.back());
  await page.waitForSelector('h1:text("Chats")');

  await page.goto(server.origin + '/phone/#chat=' + encodeURIComponent(chatA));
  await page.waitForSelector('[data-bar="chat"] #newChat');
  await page.click('[data-bar="chat"] #newChat');
  await page.locator('#sheet[open] .opt').first().click();
  await until(async () => (await call(server, '/chat')).conversations.length === 3, 'chat C created from deep link');
  const chatC = (await call(server, '/chat')).conversations.find((c) => c.id !== chatA && c.id !== chatB).id;
  await page.waitForFunction((id) => location.hash === '#chat=' + encodeURIComponent(id), chatC, { timeout: 10000 });
  await page.evaluate(() => history.back());
  await page.waitForFunction((id) => location.hash === '#chat=' + encodeURIComponent(id), chatA, { timeout: 5000 });

  // 2. Keyboard focus on + stays on + when a turn starts, and pressing Enter opens New chat without cancelling.
  let cancelled = 0;
  await page.route(/\/chat\/[^/]+\/cancel$/, (route) => { cancelled++; return route.continue(); });
  await page.locator('[data-bar="chat"] #newChat').focus();
  assert.equal(await page.evaluate(() => document.activeElement?.id), 'newChat', '+ is focused');
  await call(server, '/chat/' + chatA + '/prompt', { text: 'slow' });
  await page.waitForSelector('[data-bar="chat"] #stopTurn', { timeout: 10000 });
  assert.equal(await page.evaluate(() => document.activeElement?.id), 'newChat', 'focus stayed on + when Stop appeared');
  await page.keyboard.press('Enter');
  await page.waitForSelector('#sheet[open] [data-new]', { timeout: 5000 });
  assert.equal(cancelled, 0, 'pressing Enter on focused + never sent /cancel');
  await page.evaluate(() => document.querySelector('#sheet').close());
  await call(server, '/chat/' + chatA + '/cancel', {});

  // 3. A delayed create does not close a newer sheet or navigate away.
  const holdNextCreate = async () => {
    let markCaught, release, caughtOne = false, timer;
    const caught = new Promise((resolve, reject) => {
      timer = setTimeout(() => reject(new Error('timed out waiting for held POST /chat')), 10000);
      markCaught = (req) => { clearTimeout(timer); resolve(req); };
    });
    const hold = new Promise((r) => { release = r; });
    const handler = async (route) => {
      if (route.request().method() !== 'POST' || caughtOne) return route.continue();
      caughtOne = true;
      markCaught(route.request());
      await hold;
      return route.continue();
    };
    await page.route(/\/chat$/, handler);
    return { caught, release, stop: async () => { clearTimeout(timer); release(); await page.unroute(/\/chat$/, handler); } };
  };
  await page.goto(server.origin + '/phone/');
  await page.waitForSelector('h1:text("Chats")');
  const delayed = await holdNextCreate();
  try {
    await page.click('[data-bar="chat"] #newChat');
    await page.click('#sheet[open] [data-new="claude"]');
    const req = await delayed.caught;
    await page.click('[data-bar="chat"] #themeBtn');
    await page.waitForSelector('#sheet[open] #themeMenu');
    const resPromise = page.waitForResponse((r) => r.request() === req, { timeout: 10000 });
    delayed.release();
    const res = await resPromise;
    assert.equal(res.status(), 201, 'delayed create returned 201');
    const createdId = String((await res.json()).conversation);
    await page.locator(`#chatList [data-chat="${createdId}"]`).waitFor({ timeout: 10000 });
    await page.evaluate(() => new Promise((r) => setTimeout(r, 0)));
  } finally {
    await delayed.stop();
  }
  assert.equal((await call(server, '/chat')).conversations.length, 4, 'delayed create finished on server');
  assert.equal(await page.locator('#sheet[open] #themeMenu').count(), 1, 'delayed create did not close Theme sheet');
  assert.equal(await page.evaluate(() => location.hash), '', 'delayed create did not navigate away from Chats');
  await page.evaluate(() => document.querySelector('#sheet').close());

  // 4. Project sheet keeps keyboard focus on New chat when sprints finish loading (both success and error).
  for (const mode of ['ok', 'fail']) {
    let releaseProject;
    const projectHold = new Promise((r) => { releaseProject = r; });
    await page.route('**/projects/' + site, async (route) => {
      await projectHold;
      return mode === 'fail' ? route.fulfill({ status: 500, json: { error: 'boom' } }) : route.continue();
    }, { times: 1 });
    await page.click(`#chatList [data-project="${site}"]`);
    const btn = page.locator(`#sheet[open] [data-project-new="${site}"]`);
    await btn.waitFor({ timeout: 5000 });
    await btn.focus();
    assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('data-project-new')), site, 'New chat focused before load (' + mode + ')');
    releaseProject();
    await page.locator('#sheet[open] .empty', { hasText: mode === 'fail' ? 'This project could not be read.' : 'No sprints in this project' }).waitFor({ timeout: 5000 });
    assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('data-project-new')), site, 'New chat kept focus after load (' + mode + ')');
    await page.keyboard.press('Enter');
    await page.locator(`#sheet[open] [data-new="claude"][data-project="${site}"]`).waitFor({ timeout: 5000 });
    await page.evaluate(() => document.querySelector('#sheet').close());
  }

  // 5. After a good /projects load, an observed 503 refresh keeps "In <name>"; on a fresh deep link with 503, + offers plain choices only.
  const blockProjects = (route) => route.fulfill({ status: 503, json: { error: 'unavailable' } });
  await page.route(/\/projects$/, blockProjects);
  const failedProjects = page.waitForResponse((r) => new URL(r.url()).pathname === '/projects' && r.status() === 503, { timeout: 10000 });
  await call(server, '/chat/' + chatA + '/rename', { title: 'Site chat' });
  await failedProjects;
  await page.click(`#chatList [data-chat="${chatA}"]`);
  await page.waitForFunction((id) => location.hash === '#chat=' + encodeURIComponent(id), chatA, { timeout: 10000 });
  await page.click('[data-bar="chat"] #newChat');
  await page.locator('#sheet[open] h3.sheet-h', { hasText: 'In Site' }).waitFor({ timeout: 5000 });
  await page.locator(`#sheet[open] [data-new="claude"][data-project="${site}"]`).click();
  await until(async () => (await call(server, '/chat')).conversations.length === 5, 'chat created in Site using cached project list during 503');
  const fromCached = (await call(server, '/chat')).conversations.find((c) => c.project === site && ![chatA, chatB, chatC].includes(c.id));
  assert.equal(fromCached?.project, site, 'cached project list kept Site scope during GET /projects 503');
  await page.waitForFunction((id) => location.hash === '#chat=' + encodeURIComponent(id), fromCached.id, { timeout: 10000 });

  await page.goto(server.origin + '/phone/#chat=' + encodeURIComponent(chatA));
  await page.reload();
  await page.waitForSelector('[data-bar="chat"] #newChat');
  await page.click('[data-bar="chat"] #newChat');
  await page.locator('#sheet[open] [data-new="claude"]:not([data-project])').waitFor({ timeout: 5000 });
  assert.equal(await page.locator('#sheet[open] h3.sheet-h').count(), 0, 'fresh deep link under GET /projects 503 shows no project heading');
  assert.equal(await page.locator('#sheet[open] [data-project]').count(), 0, 'fresh deep link under GET /projects 503 offers plain choices only');
  await page.evaluate(() => document.querySelector('#sheet').close());
  await page.unroute(/\/projects$/, blockProjects);

  // 6. Ask to start writes the sprint prompt to the new chat's draft even if Theme opens while create is in flight.
  await page.goto(server.origin + '/phone/');
  await page.waitForSelector('h1:text("Chats")');
  const ask = await holdNextCreate();
  try {
    await page.click(`#chatList [data-project="${broken}"]`);
    await page.locator('#sheet[open] [data-sprint-ask="start"]').waitFor({ timeout: 5000 });
    await page.click('#sheet[open] [data-sprint-ask="start"]');
    const req = await ask.caught;
    await page.click('[data-bar="chat"] #themeBtn');
    await page.waitForSelector('#sheet[open] #themeMenu');
    const resPromise = page.waitForResponse((r) => r.request() === req, { timeout: 10000 });
    ask.release();
    const res = await resPromise;
    assert.equal(res.status(), 201, 'Ask to start create returned 201');
    const createdId = String((await res.json()).conversation);
    await page.locator(`#chatList [data-chat="${createdId}"]`).waitFor({ timeout: 10000 });
    await page.evaluate(() => new Promise((r) => setTimeout(r, 0)));
  } finally {
    await ask.stop();
  }
  assert.equal(await page.locator('#sheet[open] #themeMenu').count(), 1, 'delayed Ask to start did not close Theme');
  const askChat = (await call(server, '/chat')).conversations.find((c) => c.project === broken);
  assert.ok(askChat, 'Ask to start created a chat in Broken');
  await page.evaluate(() => document.querySelector('#sheet').close());
  await page.click(`#chatList [data-chat="${askChat.id}"]`);
  await page.waitForFunction((id) => location.hash === '#chat=' + encodeURIComponent(id), askChat.id, { timeout: 10000 });
  assert.match(await page.locator('#prompt').inputValue(), /Start the sprint "S1"/, 'new chat composer holds the sprint prompt even when Theme was open during create');
  assert.equal((await call(server, '/chat/' + askChat.id + '/delete', {})).status, 200);

  // 7. Ask to start shows the refusal notice when chat creation fails (and inside another open sheet if one opened).
  await page.goto(server.origin + '/phone/');
  await page.waitForSelector('h1:text("Chats")');
  await rename(path.join(server.workspace, 'site'), path.join(server.workspace, 'site-missing'));
  await page.click(`#chatList [data-project="${broken}"]`);
  await page.locator('#sheet[open] [data-sprint-ask="start"]').waitFor({ timeout: 5000 });
  await page.click('#sheet[open] [data-sprint-ask="start"]');
  await page.locator('#sheet[open] [role="status"]').waitFor({ state: 'visible', timeout: 5000 });
  assert.match(await page.locator('#sheet[open] [role="status"]').textContent(), /folder-unavailable/, 'Ask to start shows refusal notice');
  assert.equal((await call(server, '/chat')).conversations.length, 5, 'no chat created on Ask to start refusal');
  await page.evaluate(() => document.querySelector('#sheet').close());

  const refused = await holdNextCreate();
  try {
    await page.click(`#chatList [data-project="${broken}"]`);
    await page.locator(`#sheet[open] [data-project-new="${broken}"]`).waitFor({ timeout: 5000 });
    await page.click(`#sheet[open] [data-project-new="${broken}"]`);
    await page.click(`#sheet[open] [data-new="claude"][data-project="${broken}"]`);
    await refused.caught;
    await page.click('[data-bar="chat"] #themeBtn');
    await page.waitForSelector('#sheet[open] #themeMenu');
    refused.release();
    await page.locator('#sheet[open] [data-create-error]').waitFor({ state: 'visible', timeout: 5000 });
  } finally {
    await refused.stop();
  }
  assert.match(await page.locator('#sheet[open] [data-create-error]').textContent(), /folder-unavailable/, 'refusal notice shows inside open Theme sheet');
});
test('phone: workers sit under the chat that started them, a project folds, and its + starts a chat in it', { timeout: 180000 }, async (t) => {
  const server = await remoteDaemon(t, { args: ['--acp-override', path.join(root, 'test/fake-acp-agent.mjs')] });
  const project = async (name) => { const r = await call(server, '/projects', { name, work: { kind: 'p9' } }); assert.equal(r.status, 201, JSON.stringify(r)); return r.project.id; };
  const chat = async (body) => { const r = await call(server, '/chat', { provider: 'claude', ...body }); assert.equal(r.status, 201, JSON.stringify(r)); return r.conversation; };
  const site = await project('Site');
  // Made in this order, so the newest-first list drew each worker above its lead before nesting.
  const lead = await chat({ project: site }), worker = await chat({ project: site }), ask = await chat({ project: site });
  const big = await chat({}), crew = [await chat({}), await chat({}), await chat({}), await chat({})];
  // The HTTP route cannot name a parent (only Delegate can), so the page's own reads of GET /chat get the lineage added
  // (in the page: Node cannot resolve the test host). test-lineage in storage: { parents, waits }.
  const lineage = { parents: { [worker]: lead, ...Object.fromEntries(crew.map((id) => [id, big])) }, waits: [] };
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const device = await passkeyDevice(browser, server, 'phone-nest-fold');
  const session = await enrollDevice(server, device);
  const { page, context } = device;
  await context.addInitScript(() => {
    const real = window.fetch;
    window.fetch = async (input, init) => {
      const res = await real(input, init), url = new URL(String(input instanceof Request ? input.url : input), location.href);
      if (url.pathname !== '/chat' || (init?.method ?? 'GET') !== 'GET') return res;
      const { parents = {}, waits = [] } = JSON.parse(localStorage.getItem('test-lineage') ?? '{}'), body = await res.json();
      for (const c of body.conversations ?? []) { if (parents[c.id]) c.parent = parents[c.id]; if (waits.includes(c.id)) c.waiting = true; }
      return new Response(JSON.stringify(body), { status: res.status, headers: res.headers });
    };
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await context.addCookies([{ name: 'p9s', value: session.token, url: server.origin, httpOnly: true, secure: true, sameSite: 'Strict' }]);
  await context.addInitScript(() => { Object.defineProperty(navigator, 'onLine', { get: () => true, configurable: true }); if (navigator.serviceWorker) navigator.serviceWorker.register = async () => undefined; });
  await page.goto(server.origin + '/phone/');
  await page.evaluate(([csrf, l]) => { sessionStorage.setItem('p9-csrf', csrf); localStorage.setItem('test-lineage', l); }, [session.csrf, JSON.stringify(lineage)]);
  await page.reload();
  await page.waitForSelector('h1:text("Chats")');
  const rows = () => page.evaluate(() => [...document.querySelectorAll('#chatList > .row')].map((el) => el.dataset.chat ? `${el.dataset.chat}@${el.dataset.depth}` : `fold:${el.textContent}`));
  // Chats made in the same millisecond may sort either way: what counts is the worker right under its lead.
  const site0 = [`${ask}@0`, `${lead}@0`, `${worker}@1`];
  const siteOpen = (r) => [...r.slice(0, 3)].sort().join() === [...site0].sort().join() && r.indexOf(`${worker}@1`) === r.indexOf(`${lead}@0`) + 1;
  await until(async () => siteOpen(await rows()), 'the worker under its lead: ' + JSON.stringify(await rows()));
  assert.deepEqual((await rows()).slice(3), [`${big}@0`, 'fold:Show 4 workers'], 'more than three workers start folded behind one row');
  await page.waitForTimeout(300);
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT phone-list-nested ' + (await page.screenshot()).toString('base64'));

  await page.click('#chatList [data-subs]');
  await until(async () => (await rows()).length === 9, 'the four workers shown: ' + JSON.stringify(await rows()));
  assert.deepEqual([...(await rows()).slice(4, 8)].sort(), crew.map((id) => `${id}@1`).sort(), 'the workers under their lead');
  assert.equal((await rows())[8], 'fold:Hide 4 workers');

  // A folded project keeps a chat that waits on the reader, and stays folded after a reload.
  await page.click(`#chatList [data-fold="${site}"]`);
  await until(async () => !(await rows()).some((r) => site0.includes(r)), 'Site folded: ' + JSON.stringify(await rows()));
  assert.equal(await page.getAttribute(`#chatList [data-fold="${site}"]`, 'aria-expanded'), 'false');
  lineage.waits.push(ask);
  await page.evaluate((l) => localStorage.setItem('test-lineage', l), JSON.stringify(lineage));
  await page.reload();
  await page.waitForSelector('h1:text("Chats")');
  await until(async () => JSON.stringify((await rows()).slice(0, 2)) === JSON.stringify([`${ask}@0`, `${big}@0`]), 'only the waiting chat under folded Site: ' + JSON.stringify(await rows()));
  await page.waitForTimeout(300);
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT phone-list-folded ' + (await page.screenshot()).toString('base64'));
  await page.click(`#chatList [data-fold="${site}"]`);
  await until(async () => siteOpen(await rows()), 'Site open again: ' + JSON.stringify(await rows()));

  // The heading's + opens New chat for that project straight away.
  await page.click(`#chatList [data-newin="${site}"]`);
  await page.locator('#sheet[open]', { hasText: 'New chat in Site' }).waitFor({ timeout: 5000 });
  await page.click(`#sheet[open] [data-new="claude"][data-project="${site}"]`);
  await until(async () => (await call(server, '/chat')).conversations.length === 9, 'the chat made from the +');
  const made = (await call(server, '/chat')).conversations.find((c) => ![lead, worker, ask, big, ...crew].includes(c.id));
  assert.equal(made.project, site, 'the + made the chat in Site');
});
