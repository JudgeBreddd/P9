// A file linked in a chat, outside the workspace, is saved from a signed-in phone while that chat is in Unrestricted mode, and only then.
import test from 'node:test';
import assert from 'node:assert/strict';
import { link, mkdir, mkdtemp, readFile, realpath, rename, symlink, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium } from '@playwright/test';
import { enrollDevice, passkeyDevice, remoteDaemon } from './helpers.mjs';
import { linkPeers, startPeer } from './link-peers.mjs';
import { fillFile, fileReadOnly, fileTextIs } from './file-text.mjs';
import { putAway } from './next-live-shared.mjs';

const skip = process.platform === 'win32' ? 'Windows CI has no Playwright Chromium' : false;
const LOCKED = '_private'; // a folder name File protection locks
const WIDE = 'Bypass permissions';
const until = async (check, what, ms = 15000) => { for (const end = Date.now() + ms; !await check();) { assert.ok(Date.now() < end, 'timeout: ' + what); await new Promise((r) => setTimeout(r, 50)); } };
const folder = async () => { const dir = await realpath(await mkdtemp(path.join(os.tmpdir(), 'p9-far-'))); return (name) => path.join(dir, name); };
const chatOf = async (server) => (await server.desk('/chat', 'POST', { provider: 'claude' })).body.conversation;
// One turn in this mode; its reply says the words again. Then the chat rests in the mode.
const say = async (server, id, text, mode) => {
  const ends = async () => (await server.desk('/chat/events?after=0&only=' + id)).body.events.filter((e) => e.type === 'turn-end').length, before = await ends();
  const sent = await server.desk(`/chat/${id}/prompt`, 'POST', { text, mode }); assert.equal(sent.status, 202, sent.text);
  await until(async () => await ends() > before, 'the turn in ' + mode);
};

test('a phone saves a linked outside file only while its chat is in Unrestricted mode, and every refusal holds', { skip, timeout: 180000 }, async (t) => {
  const hold = path.join(await mkdtemp(path.join(os.tmpdir(), 'p9-hold-')), 'h');
  const server = await remoteDaemon(t, { setup: async () => ({ args: ['--acp-override', path.resolve('test/fake-acp-agent.mjs')],
    env: { P9_HOLD_OPEN: hold, NODE_OPTIONS: '--import=' + pathToFileURL(path.resolve('test/hold-open.mjs')) } }) });
  const chat = await chatOf(server), other = await chatOf(server), at = await folder(), home = await realpath(server.directory);
  const browser = await chromium.launch(); t.after(() => browser.close());
  const session = await enrollDevice(server, await passkeyDevice(browser, server, 'phone'));
  const read = async (file, s = session) => (await server.remote('/files?' + new URLSearchParams({ path: file, source: chat }), { session: s })).body;
  const save = (file, hash, content, more = { source: chat }, s = session) => server.remote('/files', { method: 'PUT', session: s, body: { path: file, hash, content, ...more } });
  const found = async () => (await server.remote(`/chat/${chat}/paths`, { method: 'POST', session, body: { paths: [note] } })).body.found[0];
  const note = at('note.txt'), text = () => readFile(note, 'utf8'); await writeFile(note, 'first\n');
  const { hash } = await read(note);
  const refused = async (what, more, s) => { const got = await save(note, hash, 'no', more, s); assert.equal(got.status, 403, what + ': ' + got.text); assert.equal(await text(), 'first\n', what); return got.body.error; };

  // Every mode but Unrestricted, a new chat's first one too: the file opens, and is not saved.
  assert.equal(await refused('a new chat'), 'outside-folder'); assert.equal((await found()).save, false);
  for (const mode of ['Plan', 'Manual', 'Accept edits', 'Auto']) { await say(server, chat, 'go on', mode); assert.equal(await refused(mode), 'outside-folder'); assert.equal((await found()).save, false, mode); }

  await say(server, chat, 'go on', WIDE); assert.equal((await found()).save, true);
  assert.equal(await refused('another chat, in a narrower mode', { source: other }), 'outside-folder');
  await refused('a chat that is not there', { source: '00000000-0000-4000-8000-0000000000c1' });
  await refused('a wrong token', { source: chat }, { ...session, csrf: 'wrong' });
  for (const more of [{}, { chat }]) { assert.ok((await save(note, hash, 'no', more)).status >= 400, 'no source'); assert.equal(await text(), 'first\n'); }
  assert.equal((await save(note, hash, 'no', undefined, null)).status, 401);

  const good = await save(note, hash, 'second\n'); assert.equal(good.status, 200, good.text); assert.equal(await text(), 'second\n');
  assert.equal((await read(note)).hash, good.body.hash);
  // Changed since it was opened: the disk's text stays and comes back.
  const old = await save(note, hash, 'stale'); assert.deepEqual([old.status, old.body.kind, old.body.diskContent], [409, 'conflict', 'second\n']); assert.equal(await text(), 'second\n');
  // Saving alone: no new file, rename, delete, run or list goes by the chat.
  for (const [method, route, body] of [['POST', '/files', { path: at('new.txt'), content: 'x' }], ['PATCH', '/files', { path: note, to: at('b.txt') }], ['POST', '/files/remove', { path: note, hash: good.body.hash }], ['POST', '/files/run', { path: note, hash: good.body.hash }]]) {
    const got = await server.remote(route, { method, session, body: { ...body, source: chat } }); assert.ok(got.status >= 400 && got.status < 500, method + ' ' + route + ' ' + got.status);
  }
  assert.deepEqual([await text(), existsSync(at('new.txt')), existsSync(at('b.txt'))], ['second\n', false, false]);

  // What a phone does not open it does not save either, by the real path, also with File protection off.
  await mkdir(at(LOCKED)); await mkdir(at('b/.ssh'), { recursive: true });
  const base = path.join(home, '.local', 'state', 'p9-foundation'), closed = [at('b/.ssh/config'), at('b/id_rsa'), at('b/a.pem'), at('b/.npmrc'), path.join(base, 'made-up.txt')], locked = [at(`${LOCKED}/plan.txt`), at('.env')];
  for (const file of [...closed, ...locked]) await writeFile(file, 'made-up');
  await symlink(at('b/.ssh/config'), at('to-keys.txt')); await symlink(at(`${LOCKED}/plan.txt`), at('to-locked.txt')); await writeFile(at('one.txt'), 'made-up'); await link(at('one.txt'), at('two.txt'));
  const { createHash } = await import('node:crypto'), madeUp = createHash('sha256').update('made-up').digest('hex');
  const shut = async (file) => { const got = await save(file, madeUp, 'no'); assert.ok([400, 403, 409].includes(got.status) && got.body.diskContent === undefined, file + ' ' + got.text); assert.equal(await readFile(file, 'utf8'), 'made-up', file); };
  for (const file of [...closed, ...locked, at('to-keys.txt'), at('to-locked.txt'), at('two.txt')]) await shut(file);
  if (process.platform === 'linux') assert.equal((await save('/proc/self/comm', madeUp, 'no')).body.error, 'system-file');
  await server.desk('/file-protection', 'POST', { on: false }); for (const file of [...closed, at('to-keys.txt')]) await shut(file); await server.desk('/file-protection', 'POST', { on: true });

  // Something changes while the save is on its way, after P9's first check and before it replaces the file: nothing is written.
  // Each time a file of its own: a removed phone's save is still ending when its answer is cut off.
  let held, n = 0;
  const during = async (act, was, s) => {
    held = at('held.t' + ++n); await writeFile(held, 'as it was'); const h = createHash('sha256').update(was).digest('hex');
    for (const end of ['.waiting', '.go']) if (existsSync(hold + end)) await rename(hold + end, hold + end + Date.now());
    await writeFile(hold + '.on', ''); const answer = save(held, h, 'no', undefined, s).catch((error) => ({ status: 499, text: 'cut off: ' + error.message, body: {} })); // a removed phone's line is cut
    await until(() => existsSync(hold + '.waiting'), 'the save to start'); await act(); await writeFile(hold + '.go', ''); return answer;
  };
  const narrowed = await during(() => say(server, chat, 'go on', 'Manual'), 'as it was');
  assert.deepEqual([narrowed.status, narrowed.body.error, await readFile(held, 'utf8')], [403, 'outside-folder', 'as it was'], narrowed.text);
  await say(server, chat, 'go on', WIDE);
  for (const act of ['revoke', 'lock']) for (const was of ['as it was', 'another text']) {
    const s = await enrollDevice(server, await passkeyDevice(browser, server, act + was.length));
    const got = await during(async () => assert.equal((await server.desk(`/devices/${s.device}/${act}`, 'POST')).status, 200), was, s);
    assert.ok(got.status >= 400 && got.body?.diskContent === undefined, act + ' during the save: ' + got.status + ' ' + got.text); assert.equal(await readFile(held, 'utf8'), 'as it was');
  }
  const swapped = await during(async () => { await rename(held, at('aside.txt')); await symlink(at(`${LOCKED}/plan.txt`), held); }, 'as it was');
  assert.notEqual(swapped.status, 200, swapped.text); assert.equal(await readFile(at(`${LOCKED}/plan.txt`), 'utf8'), 'made-up');

  // The agent lock closes it whatever the mode.
  const now = await read(note); assert.equal((await server.desk('/agent-lock', 'POST', { on: true, rev: (await server.desk('/agent-lock')).body.rev })).status, 200);
  const off = await save(note, now.hash, 'no'); assert.deepEqual([off.status, await text()], [403, 'second\n'], off.text);
});

test('a linked machine\'s window saves no outside file here, in Unrestricted mode either', { skip, timeout: 120000 }, async (t) => {
  const here = await startPeer(t, 'here'), far = await startPeer(t, 'far', null, { agents: true });
  assert.equal((await linkPeers(here, far)).status, 200);
  const { createPeerChat } = await import('../apps/desktop/peer-chat.mjs'), { createHash } = await import('node:crypto');
  const at = await folder(), chat = await chatOf(far), peer = (await here.desk('/machines/links')).body.links[0].machineId; await writeFile(at('note.txt'), 'first\n');
  await say(far, chat, 'go on', WIDE);
  const window = createPeerChat({ daemonRequest: async (_state, method, route, body) => here.desk(route, method, body) });
  const got = await window.request(null, peer, 'PUT', '/files', { path: at('note.txt'), source: chat, hash: createHash('sha256').update('first\n').digest('hex'), content: 'no' });
  assert.equal(got.status, 403); assert.equal(await readFile(at('note.txt'), 'utf8'), 'first\n');
});

test('at 390 px a phone edits a linked file here and on a linked machine by each chat\'s mode, and keeps what was typed', { skip, timeout: 300000 }, async (t) => {
  const here = await startPeer(t, 'here', null, { agents: true }), far = await startPeer(t, 'far', null, { agents: true });
  await here.desk('/machine', 'POST', { name: 'Desk' }); await far.desk('/machine', 'POST', { name: 'Shelf' });
  assert.equal((await linkPeers(here, far)).status, 200);
  const at = await folder(); for (const name of ['compose.yml', 'shelf.yml']) await writeFile(at(name), 'services: {}\n');
  const make = async (peer, title, file, mode) => { const id = await chatOf(peer); await peer.desk(`/chat/${id}/rename`, 'POST', { title }); await say(peer, id, 'File: `' + at(file) + '`', mode); return id; };
  const desk = await make(here, 'Chat on the desk', 'compose.yml', 'Manual'); await make(far, 'Chat on the shelf', 'shelf.yml', WIDE);
  const browser = await chromium.launch(); t.after(() => browser.close());
  const device = await passkeyDevice(browser, here, 'pocket-phone', { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, colorScheme: 'dark' }), { page, context } = device;
  const session = await enrollDevice(here, device);
  await context.addCookies([{ name: 'p9s', value: session.token, url: here.origin, httpOnly: true, secure: true, sameSite: 'Strict' }]);
  await context.addInitScript(() => {
    Object.defineProperty(navigator, 'onLine', { get: () => true, configurable: true });
    const real = window.fetch.bind(window); // old: the machines answer as a P9 from before this, with no save in what they find
    window.fetch = async (url, o) => { const answer = await real(url, o); if (!window.old || !String(url).endsWith('/paths')) return answer;
      const body = await answer.json(); for (const f of body.found ?? []) delete f.save; return new Response(JSON.stringify(body), { status: answer.status, headers: { 'content-type': 'application/json' } }); };
  });
  const start = async () => { await page.goto(here.origin + '/next/'); await page.evaluate((csrf) => sessionStorage.setItem('p9-csrf', csrf), session.csrf); await page.reload(); };
  await start();
  const shot = async (name) => { if (process.env.GITHUB_ACTIONS) return; for (const look of ['dark', 'light']) { await page.evaluate((l) => document.documentElement.classList.toggle('dark', l === 'dark'), look); await page.waitForTimeout(400); console.log(`P9_SHOT ${name}-${look} ` + (await page.screenshot()).toString('base64')); } };
  const editor = page.locator('[data-slot="file-editor"]'), box = editor.locator('[data-slot="file-text"]'), foot = editor.locator('[data-slot="file-foot"]'), press = (name) => editor.getByRole('button', { name, exact: true }).tap();
  const open = async (title, file) => {
    if (title) { const tab = page.locator('[data-slot="phone-nav"]').getByRole('button', { name: 'Chat', exact: true }); if (await tab.count()) await tab.tap(); await page.getByRole('button', { name: 'Open threads sidebar' }).tap({ timeout: 30000 }); await page.locator('[data-slot="sidebar-thread"]', { hasText: title }).tap({ timeout: 40000 }); }
    await page.locator(`[data-reply] [data-path="${at(file)}"][data-path-link]`).first().tap({ timeout: 30000 }); await box.waitFor({ timeout: 15000 });
  };
  const kept = () => page.evaluate(() => localStorage.getItem('p9-next-file-drafts'));

  // The chat here is in Manual: read-only, and it says what to do.
  await open('Chat on the desk', 'compose.yml'); await foot.getByText('Read-only: set this chat to Unrestricted to edit.', { exact: true }).waitFor(); await shot('read-only');
  assert.equal(await fileReadOnly(page), true); assert.equal(await editor.getByRole('button', { name: /^(Save|Run|Discard)$/ }).count(), 0); await putAway(page);
  // The chat on the linked machine is in Unrestricted: saved there, by its own mode.
  await open('Chat on the shelf', 'shelf.yml'); await fillFile(box, 'services: { a: {} }\n'); await shot('far-draft'); await press('Save'); await foot.getByText('saved', { exact: true }).waitFor(); await shot('far-saved');
  assert.equal(await readFile(at('shelf.yml'), 'utf8'), 'services: { a: {} }\n'); await putAway(page);
  await page.evaluate(() => { window.old = true; }); await open(null, 'shelf.yml');
  await foot.getByText('Read-only: P9 on Shelf needs an update before a phone can edit this file.', { exact: true }).waitFor(); await shot('far-old'); assert.equal(await fileReadOnly(page), true);
  await page.evaluate(() => { window.old = false; }); await putAway(page);

  // Here too once the chat is set to it. Narrowed while the file is open: the save says why, and the words stay.
  await say(here, desk, 'File: `' + at('compose.yml') + '`', WIDE); await open('Chat on the desk', 'compose.yml'); await fillFile(box, 'services: { b: {} }\n');
  await say(here, desk, 'go on', 'Manual'); await press('Save');
  await page.locator('[data-slot="toast-title"]', { hasText: 'this chat is not in Unrestricted mode' }).first().waitFor(); await shot('narrowed'); await fileTextIs(page, 'services: { b: {} }\n');
  assert.equal(await readFile(at('compose.yml'), 'utf8'), 'services: {}\n');
  // Put away and opened again, it is still a draft, not a read-only page of words that are on no disk.
  await putAway(page); await open(null, 'compose.yml'); await fileTextIs(page, 'services: { b: {} }\n'); await editor.getByRole('button', { name: 'Save', exact: true }).waitFor();
  await say(here, desk, 'go on', WIDE); await press('Save'); await foot.getByText('saved', { exact: true }).waitFor(); assert.equal(await readFile(at('compose.yml'), 'utf8'), 'services: { b: {} }\n');

  // Changed on the disk meanwhile: both texts are offered, and neither is lost.
  await fillFile(box, 'services: { mine: {} }\n'); await writeFile(at('compose.yml'), 'services: { disk: {} }\n'); await press('Save');
  await editor.locator('[data-slot="file-conflict"]').waitFor(); await shot('conflict'); assert.equal(await readFile(at('compose.yml'), 'utf8'), 'services: { disk: {} }\n');
  await press('Load disk version'); await fileTextIs(page, 'services: { disk: {} }\n');

  // The sign-in ends. A file only read leaves nothing; words not saved come back with their file, and are saved by the same check.
  const end = async (tap) => {
    const mine = (u) => u.origin === here.origin && /^\/(chat|files)(\/|$)/.test(u.pathname); await page.route(mine, (r) => r.fulfill({ status: 401, json: { error: 'login-required' } }));
    await tap(); await page.waitForURL(/\/login(#.*)?$/, { timeout: 60000 }); const left = await kept(); await page.unroute(mine);
    await page.evaluate((csrf) => sessionStorage.setItem('p9-csrf', csrf), session.csrf); await page.goto(here.origin + '/next/'); return left; // as the login page does
  };
  await putAway(page); assert.equal(await end(() => page.locator(`[data-reply] [data-path="${at('compose.yml')}"][data-path-link]`).first().tap()), null, 'a file with no unsaved words is not kept');
  await open('Chat on the desk', 'compose.yml'); await fillFile(box, 'services: { typed: {} }\n');
  assert.match(await end(() => press('Save')), /typed/);
  await box.waitFor({ timeout: 30000 }); await fileTextIs(page, 'services: { typed: {} }\n'); await shot('came-back'); assert.equal(await kept(), null, 'taken back, the copy is gone');
  await press('Save'); await foot.getByText('saved', { exact: true }).waitFor(); assert.equal(await readFile(at('compose.yml'), 'utf8'), 'services: { typed: {} }\n');
});
