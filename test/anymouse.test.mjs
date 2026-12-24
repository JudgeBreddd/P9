// Phase 13: Anymouse. With a token the daemon files a GitHub issue (stand-in API on loopback), labelled by kind; without
// one it answers with GitHub's prefilled new-issue page. DUWOP's length and rate limits hold, and no page sees the token.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { chmod, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import { _electron } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { daemon, http, authenticated, root } from './helpers.mjs';
import { createAnymouse, NEW_ISSUE, REPO } from '../apps/server/anymouse.mjs';

const TOKEN = 'ghp_' + 'x'.repeat(36);
async function fakeGitHub(t, status = 201) {
  const seen = [];
  const server = createServer((req, res) => {
    let text = '';
    req.on('data', (c) => { text += c; });
    req.on('end', () => {
      seen.push({ method: req.method, url: req.url, auth: req.headers.authorization, body: JSON.parse(text) });
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ number: 7, html_url: 'https://github.com/' + REPO + '/issues/7' }));
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  return { api: 'http://127.0.0.1:' + server.address().port, seen };
}
const call = (instance, body) => http({ socketPath: path.join(instance.state, 'daemon.sock'), route: '/anymouse', method: 'POST',
  headers: { ...authenticated(instance.credentials), 'content-type': 'application/json', 'x-p9-op': randomUUID() },
  body: JSON.stringify(body) }).then((r) => ({ status: r.status, body: JSON.parse(r.text) }));

test('Anymouse through the daemon: token files an issue, no token returns the prefilled page', async (t) => {
  const gh = await fakeGitHub(t);
  const withToken = await daemon(t, undefined, false, () => ({ env: { P9_GITHUB_TOKEN: TOKEN, P9_GITHUB_API: gh.api } }));
  const filed = await call(withToken, { kind: 'bug', text: 'Save button @sam\nsecond line', page: 'chat' });
  assert.deepEqual(filed, { status: 200, body: { ok: true, number: 7, url: 'https://github.com/' + REPO + '/issues/7' } });
  assert.equal(gh.seen.length, 1);
  const [req] = gh.seen;
  assert.equal(req.url, '/repos/' + REPO + '/issues');
  assert.equal(req.auth, 'Bearer ' + TOKEN);
  assert.deepEqual(req.body.labels, ['bug']);
  assert.equal(req.body.title, 'Bug: Save button @​sam');
  assert.match(req.body.body, /Sent with Anymouse from P9 \(chat\)/);
  assert.equal(JSON.stringify(filed).includes(TOKEN), false);
  assert.equal((await call(withToken, { kind: 'idea', text: '   ' })).status, 400);
  assert.equal((await call(withToken, { kind: 'idea', text: 'x'.repeat(50_001) })).status, 400);
  assert.equal(gh.seen.length, 1, 'refused notes never reach GitHub');

  const noToken = await daemon(t);
  const prefilled = await call(noToken, { kind: 'gripe', text: 'too many clicks' });
  assert.equal(prefilled.status, 200);
  assert.ok(prefilled.body.open.startsWith(NEW_ISSUE));
  const q = new URL(prefilled.body.open).searchParams;
  assert.deepEqual([q.get('title'), q.get('labels')], ['Gripe: too many clicks', 'gripe']);
});

test('Anymouse limits: an unknown kind is an idea, the rate limit holds, a GitHub refusal is reported', async (t) => {
  const gh = await fakeGitHub(t);
  const send = createAnymouse({ token: TOKEN, api: gh.api, limit: 2 });
  assert.equal((await send({ kind: 'exec', text: 'a' })).status, 200);
  assert.deepEqual(gh.seen[0].body.labels, ['idea']);
  assert.equal((await send({ text: 'b' })).status, 200);
  assert.equal((await send({ text: 'c' })).status, 429);
  assert.equal(gh.seen.length, 2);
  const failing = await fakeGitHub(t, 500);
  assert.deepEqual(await createAnymouse({ token: TOKEN, api: failing.api })({ text: 'd' }), { status: 502, error: 'GitHub refused it (500)' });
});

// Correction 13: a refused token (401, 403, and 404 for a token that cannot see the repository) says why and what to do,
// and the same note can go the tokenless way instead.
test('Anymouse on a refused token: the reply says why and the fix, and browser: true returns the prefilled page', async (t) => {
  const why = { 401: 'wrong or expired', 403: 'it lacks Issues write on ' + REPO, 404: 'it cannot see ' + REPO };
  for (const status of [401, 403, 404]) {
    const gh = await fakeGitHub(t, status);
    const send = createAnymouse({ token: TOKEN, api: gh.api });
    const refused = await send({ kind: 'bug', text: 'the save button' });
    assert.equal(refused.status, 502);
    assert.equal(refused.refused, true);
    assert.match(refused.error, new RegExp('^GitHub refused the token P9 files notes with \\(' + status + ': ' + why[status] + '\\)'));
    assert.match(refused.error, /Issues: Read and write/);
    assert.match(refused.error, /Open on GitHub/);
    assert.equal(refused.error.includes(TOKEN), false);
    const web = await send({ kind: 'bug', text: 'the save button', browser: true });
    assert.equal(web.status, 200);
    assert.ok(web.open.startsWith(NEW_ISSUE));
    assert.deepEqual([new URL(web.open).searchParams.get('title'), new URL(web.open).searchParams.get('labels')], ['Bug: the save button', 'bug']);
    assert.equal(gh.seen.length, 1, 'the browser path never calls GitHub with the token');
  }
});

test('M4: 50,000 characters go through; one more is refused with its count; a tokenless link keeps to GitHub\'s size and says it cut', async (t) => {
  const gh = await fakeGitHub(t);
  const send = createAnymouse({ token: TOKEN, api: gh.api });
  assert.equal((await send({ text: 'x'.repeat(50_000) })).status, 200);
  const over = await send({ text: 'x'.repeat(50_001) });
  assert.deepEqual(over, { status: 400, error: 'keep it under 50,000 characters (it is 50,001)' });
  assert.equal(gh.seen.length, 1);
  const link = await createAnymouse()({ text: 'y'.repeat(50_000) });
  assert.equal(link.status, 200);
  assert.equal(link.cut, true);
  assert.ok(link.open.length <= 7200, String(link.open.length));
  assert.equal((await createAnymouse()({ text: 'short' })).cut, undefined);
});

// D13: no GitHub token ships with P9 (the daemon reads one only from its own environment, which no installer sets), so a
// tester's note goes out as the prefilled link: at most 7,000 characters, and the reply says how much of the note it kept.
test('D13: the tokenless link stays within 7,000 characters, keeps the start of the note, and says how much', { timeout: 60000 }, async () => {
  for (const name of ['scripts/install.sh', 'scripts/install-service.mjs', 'scripts/install-windows.ps1', 'scripts/installer.nsh', 'scripts/package-windows.mjs', 'scripts/package-linux.mjs', 'scripts/package-steps.mjs', 'package.json']) {
    const text = await readFile(path.join(root, name), 'utf8');
    assert.doesNotMatch(text, /GITHUB_TOKEN|ghp_|github_pat_/, name + ' ships no token');
  }
  const note = Array.from({ length: 1500 }, (_, i) => 'line ' + i + ' of a long bug report').join('\n');
  assert.ok(note.length > 30000 && note.length < 50000, String(note.length));
  const r = await createAnymouse()({ kind: 'bug', text: note });
  assert.equal(r.status, 200);
  assert.ok(r.open.startsWith(NEW_ISSUE), r.open.slice(0, 60));
  assert.ok(r.open.length <= 7000, String(r.open.length));
  const body = new URL(r.open).searchParams.get('body');
  const full = note + '\n\n---\nSent with Anymouse from P9.';
  assert.deepEqual([r.cut, r.total], [true, full.length]);
  assert.ok(r.kept > 1000 && r.kept < r.total, String(r.kept));
  assert.equal(body, full.slice(0, r.kept) + '\n\n[cut to fit a link; the full note is in P9]');
  const short = await createAnymouse()({ text: 'short' });
  assert.deepEqual([short.cut, short.kept, short.total], [undefined, undefined, undefined]);
});


// The box in /next on the real desktop: each send goes page → main → daemon, and main opens only GitHub's new-issue page.
// One run covers a refused token, the browser way whole and cut, a bug note's doctor block, markup in a note, and main's
// refusals. Its saved workspace folder is missing at start, so the status bar also says so.
test('/next Anymouse in the desktop: a refused token keeps the note and Open on GitHub opens the prefilled page; a long note opens the cut link and says how much; main refuses odd calls; a missing workspace folder is in the status bar', { timeout: 120000 }, async (t) => {
  const gh = await fakeGitHub(t, 403);
  const home = await mkdtemp(path.join(os.tmpdir(), 'p9-anymouse-next-')), opened = path.join(home, 'opened.txt'), browser = path.join(home, 'browser');
  await writeFile(browser, '#!/bin/sh\nprintf "%s\\n" "$1" >> ' + opened + '\n');
  await chmod(browser, 0o755);
  // The later --workspace wins: a saved folder that is not there at start.
  const instance = await daemon(t, undefined, false, () => ({ env: { P9_GITHUB_TOKEN: TOKEN, P9_GITHUB_API: gh.api }, args: ['--workspace', path.join(home, 'gone')] }));
  const env = { ...process.env, P9_NEXT: '1', P9_OPEN_URL: browser }; delete env.ELECTRON_RUN_AS_NODE;
  const app = await _electron.launch({ args: [path.join(root, 'apps/desktop/start.cjs'), '--state', instance.state, '--user-data-dir=' + path.join(home, 'profile')], env, chromiumSandbox: true, timeout: 20000 });
  const proc = app.process();
  t.after(async () => { await Promise.race([app.close(), new Promise((resolve) => setTimeout(resolve, 15000))]); proc.kill(); });
  const page = await app.firstWindow();
  const shot = async (name) => { if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT ' + name + ' ' + (await page.screenshot()).toString('base64')); };
  await page.waitForFunction(() => document.querySelector('[data-slot="focus-switcher"]'), null, { timeout: 30000 });
  const urls = async (n) => {
    let got = [];
    for (const end = Date.now() + 10000; Date.now() < end && got.length < n; await new Promise((r) => setTimeout(r, 100))) got = (await readFile(opened, 'utf8').catch(() => '')).trim().split('\n').filter(Boolean);
    assert.equal(got.length, n, got.join('\n'));
    return got.map((u) => new URL(u));
  };
  // The missing folder (the old Mission screen's restart notice): the status bar names it, its hover says how to go back.
  const gone = path.join(home, 'gone'), status = page.locator('[data-slot="daemon-status"]', { hasText: 'Workspace folder not found: ' + gone });
  await status.waitFor({ timeout: 20000 });
  assert.match(await status.getAttribute('title'), /^P9 goes back to .*gone the next time its background service starts with that folder there \(plug the drive in, then restart P9 or sign in again\)\.$/);
  await shot('anymouse-next-missing-folder');
  const top = page.locator('header.next-topbar'), box = page.locator('[data-slot="anymouse"]'), text = box.getByRole('textbox', { name: 'Your note' });
  const send = box.getByRole('button', { name: 'Send', exact: true }), web = box.getByRole('button', { name: 'Open on GitHub' }), said = box.getByRole('status');
  await top.getByRole('button', { name: 'Anymouse', exact: true }).click();
  // The count over the limit (the old screen's counter shot): the text stays and Send waits.
  await text.fill('x'.repeat(50001));
  await box.getByText('50,001 / 50,000: 1 too many. Your text is kept; shorten it to send.', { exact: true }).waitFor();
  assert.equal(await send.isDisabled(), true);
  // A pasted long note scrolls inside its box: the kinds and Send stay in the window.
  for (const b of [box.getByRole('radio', { name: 'Bug' }), send]) assert.ok(await b.evaluate((e) => { const r = e.getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight; }), 'in view');
  // A bug note with markup in it, refused token: the reason and its fix show, the note stays, Open on GitHub appears.
  const xss = '<img src=x onerror=alert(1)> the save button';
  await box.getByRole('radio', { name: 'Bug' }).click();
  await text.fill(xss);
  await send.click();
  await said.filter({ hasText: 'GitHub refused the token' }).waitFor({ timeout: 15000 });
  assert.match(await said.innerText(), /Issues: Read and write/);
  assert.equal(await text.inputValue(), xss);
  assert.equal(await box.locator('img').count(), 0, 'the note never becomes markup');
  await shot('anymouse-next-refused-token');
  // The browser way, whole: main opens the prefilled page, the box closes, and the next open starts empty.
  await web.click();
  await box.waitFor({ state: 'detached', timeout: 10000 });
  const [first] = await urls(1);
  assert.ok(first.href.startsWith(NEW_ISSUE), first.href);
  assert.deepEqual([first.searchParams.get('title'), first.searchParams.get('labels')], ['Bug: ' + xss, 'bug']);
  // A bug note carries p9 doctor's check of this computer (scripts/doctor.mjs), after the note itself.
  assert.match(first.searchParams.get('body'), /^<img src=x onerror=alert\(1\)> the save button\n\n<details><summary>p9 doctor<\/summary>\n\n```\nChecking P9 at .*\n[✓✗] /);
  await top.getByRole('button', { name: 'Anymouse', exact: true }).click();
  assert.equal(await text.inputValue(), '', 'GitHub got the whole note, so the next open starts empty');
  // A long note the browser way: the link keeps to 7,000 characters, the box says how much GitHub got and stays open.
  const note = Array.from({ length: 1000 }, (_, i) => 'step ' + i + ': the save button eats my edits').join('\n');
  assert.equal(await box.getByRole('radio', { name: 'Bug' }).getAttribute('aria-checked'), 'true', 'the kind is kept between opens');
  await box.getByRole('radio', { name: 'Idea' }).click();
  await text.fill(note);
  await send.click();
  await web.click();
  await said.filter({ hasText: 'GitHub got only the start' }).waitFor({ timeout: 15000 });
  const [, kept, total] = (await said.innerText()).match(/GitHub got only the start \(the first ([\d,]+) of ([\d,]+) characters\); paste the rest from here\./) ?? [];
  assert.ok(kept, await said.innerText());
  const n = (s) => Number(s.replaceAll(',', ''));
  // The footer names the page the note came from: a few dozen characters past the note.
  assert.ok(n(total) > note.length && n(total) < note.length + 300 && n(kept) < n(total), kept + ' of ' + total);
  assert.equal(await text.inputValue(), note, 'the whole note stays in the box to paste the rest from');
  const [, cut] = await urls(2);
  assert.ok(cut.href.startsWith(NEW_ISSUE) && cut.href.length <= 7000, String(cut.href.length));
  assert.ok(cut.searchParams.get('body').startsWith(note.slice(0, n(kept))));
  await shot('anymouse-next-cut');
  assert.equal(gh.seen.length, 2, 'only the two Sends reached GitHub; the browser way never sends the token');
  // Main opens nothing but the new-issue page, and takes only one plain object from the page.
  const refused = await app.evaluate(async ({ ipcMain, BrowserWindow }) => {
    const sender = BrowserWindow.getAllWindows()[0].webContents, handler = ipcMain._invokeHandlers.get('p9:anymouse'), frame = { sender, senderFrame: sender.mainFrame };
    const results = [];
    for (const args of [[], [{ text: 'a' }, 'extra'], [['a']]]) { try { await handler(frame, ...args); results.push(false); } catch (e) { results.push(e.message === 'ipc-sender-refused'); } }
    return results;
  });
  assert.deepEqual(refused, [true, true, true]);
});
