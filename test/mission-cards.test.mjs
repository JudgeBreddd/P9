// Mission M5 custom cards (threat model row M5): a space file's HTML in the chat-artifact frame, fed one script's JSON.
// Server: the file is read inside the workspace only, the script runs under the data tile rules, any JSON comes back.
// Screen (Bento on the desktop's /next): a probe card tries the network, P9 and the top window and gets none of them; a
// card's script waits for Allow on the card; the JSON arrives; a script that prints no JSON and a card that throws show
// their error on the card. Wall 15: a card opens one of its folder's files on a click; a call with no click, or a file
// outside the folder, opens nothing. Wall 6: the folder's fix text puts Fix with Claude on the file view; it starts a
// Claude chat on the file.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, writeFile, symlink, mkdtemp } from 'node:fs/promises';
import os from 'node:os';
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { _electron } from '@playwright/test';
import { daemon, http, authenticated, root, versionSeen } from './helpers.mjs';

const node = process.execPath;
const print = (value) => [node, '-e', `process.stdout.write(${JSON.stringify(JSON.stringify(value))})`];
const SCRIPTS = [
  // hub/nums.json, when the test writes it, is a changed answer from the same allowed script (O45).
  { id: 'nums', title: 'Numbers', cmd: [node, '-e', `const f = require('fs'), n = 'hub/nums.json'; process.stdout.write(f.existsSync(n) ? f.readFileSync(n, 'utf8') : ${JSON.stringify(JSON.stringify({ count: 12, label: '<b>not markup</b>' }))})`] },
  // hub/fixed.json, when the test writes it, is the same script printing JSON again.
  { id: 'oops', title: 'Broken', cmd: [node, '-e', `const f = require('fs'), n = 'hub/fixed.json'; process.stdout.write(f.existsSync(n) ? f.readFileSync(n, 'utf8') : 'oops, not JSON')`] },
];
const SETTINGS = { primary: 'projects/AGENTS.md', registry: 'hub/registry.json', waiting: '_waiting', space: 'hub/space.json' };
const CARD = `<!doctype html><style>body{font:14px system-ui;margin:0;padding:4px 0;color:CanvasText}b{font-size:28px}</style>
<p><b id="count">…</b> notes in the inbox</p><p id="label"></p>
<script>addEventListener('p9data', (e) => { document.getElementById('count').textContent = e.detail.count; document.getElementById('label').textContent = e.detail.label; });</script>`;
// Everything a card should not reach. Each attempt writes what happened into #out; p9data is written into #data.
const probe = (port) => `<!doctype html><style>body{font:12px ui-monospace,monospace;margin:0;color:CanvasText;white-space:pre-wrap}
.bg{background:url(http://127.0.0.1:${port}/bg.png)}</style><link rel="stylesheet" href="http://127.0.0.1:${port}/x.css">
<div class="bg" id="data">no data yet</div><pre id="out"></pre><script>
const out = {}, v = [];
document.addEventListener('securitypolicyviolation', e => v.push(e.effectiveDirective));
const put = (k, val) => { out[k] = val; document.getElementById('out').textContent = JSON.stringify({ out, v }); };
const tryit = async (k, f) => { try { put(k, 'ok:' + await f()); } catch (e) { put(k, 'blocked:' + e.name); } };
tryit('origin', () => self.origin);
tryit('parentDocument', () => parent.document.title);
tryit('parentP9', () => typeof parent.p9);
tryit('windowP9', () => typeof window.p9);
tryit('top', () => { top.location = 'https://example.com/'; return 'set'; });
tryit('fetchLocal', () => fetch('http://127.0.0.1:${port}/x').then(r => r.status));
const img = new Image(); img.onload = () => put('img', 'ok:loaded'); img.onerror = () => put('img', 'blocked:error'); img.src = 'http://127.0.0.1:${port}/i.png';
addEventListener('p9data', e => { document.getElementById('data').textContent = 'data:' + JSON.stringify(e.detail); });
setTimeout(() => put('done', true), 1500);
</script>`;
const space = (extra = []) => ({ sections: [{ id: 'home', title: 'Home', text: 'Custom cards.', buttons: [
  { id: 'homefeed', title: 'Home feed', cmd: print({ count: 3 }) }, { id: 'hello', title: 'Say hi', cmd: print('hi') },
  { id: 'ship', title: 'Ship it', cmd: print('shipped'), confirm: true }, { id: 'plain', title: 'Plain row', cmd: print('plain') }], cards: [
  { id: 'inbox', title: 'Inbox', html: 'cards/inbox.html', script: 'nums', buttons: ['hello', 'ship', 'ghost'] },
  { id: 'probe', title: 'Probe', html: 'cards/probe.html', script: 'nums' },
  { id: 'broken', title: 'Broken script', html: 'cards/inbox.html', script: 'oops' },
  { id: 'throws', title: 'Throws', html: 'cards/throws.html', script: 'nums' },
  { id: 'tall', title: 'Tall', html: 'cards/tall.html', script: 'homefeed' },
  { id: 'logs', title: 'Logs', html: 'cards/logs.html', script: 'nums', folder: { path: 'logs', pattern: '*.log', fix: 'Find why this log failed.' } },
  ...extra] }] });

async function files(paths, port, extra) {
  const w = paths.workspace;
  for (const folder of ['hub', 'cards', 'projects/event-horizon', '_waiting']) await mkdir(path.join(w, folder), { recursive: true });
  await writeFile(path.join(w, SETTINGS.registry), JSON.stringify({ scripts: SCRIPTS, apps: [], pages: [] }));
  await writeFile(path.join(w, SETTINGS.primary), '# Projects\n\n**Main project: P9 — Event Horizon** (`event-horizon/`)\n');
  await writeFile(path.join(w, 'projects/event-horizon/AGENTS.md'), '# P9\n\n**Status:** **Open**\n');
  await writeFile(path.join(w, 'cards/inbox.html'), CARD);
  await writeFile(path.join(w, 'cards/probe.html'), probe(port));
  await mkdir(path.join(w, 'logs'), { recursive: true });
  await writeFile(path.join(w, 'logs/a.log'), 'line one of a.log\nthe whole log, not its last lines\n');
  await writeFile(path.join(w, 'logs/b.txt'), 'not a log');
  await writeFile(path.join(w, 'cards/logs.html'), '<!doctype html><script>p9open("logs/a.log")</script><button id="a" onclick="p9open(\'logs/a.log\')">a.log</button>'
    + '<button id="b" onclick="p9open(\'logs/b.txt\')">b.txt</button><script>document.body.dataset.ready = 1</script>');
  await writeFile(path.join(w, 'cards/tall.html'), '<!doctype html><style>body{margin:0}</style><div style="height:480px">Tall</div>');
  await writeFile(path.join(w, 'cards/throws.html'), '<!doctype html><p>Before the error</p><script>throw new Error("card boom")</script>');
  await writeFile(path.join(w, SETTINGS.space), JSON.stringify(space(extra)));
  await writeFile(path.join(paths.directory, 'settings.json'), JSON.stringify(SETTINGS));
  return { args: ['--settings', path.join(paths.directory, 'settings.json')] };
}
const call = async (instance, route, method = 'GET', body) => {
  const result = await http({ socketPath: instance.credentials.socketPath, route, method, timeout: 30000,
    headers: { ...authenticated(instance.credentials), ...(body === undefined ? {} : { 'content-type': 'application/json' }) }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: result.status, body: JSON.parse(result.text) };
};
const shot = (name, png) => { if (process.env.CI !== 'true') console.log('P9_SHOT ' + name + ' ' + png.toString('base64')); };
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test('M5 cards (server): the HTML file is read inside the workspace only; the script waits for Allow and returns any JSON', { timeout: 60000 }, async (t) => {
  const extra = [{ id: 'outside', title: 'Outside', html: '../secret.html', script: 'nums' }, { id: 'notes', title: 'Not html', html: 'cards/a.md', script: 'nums' },
    { id: 'gone', title: 'Gone', html: 'cards/none.html', script: 'nums' }, { id: 'linked', title: 'Linked', html: 'cards/link.html', script: 'nums' },
    { id: 'priv', title: 'Private', html: '_' + 'private/card.html', script: 'nums' }];
  const instance = await daemon(t, undefined, false, async (paths) => {
    const result = await files(paths, 9, extra);
    await writeFile(path.join(paths.directory, 'secret.html'), '<p>outside the workspace</p>');
    await symlink(path.join(paths.directory, 'secret.html'), path.join(paths.workspace, 'cards/link.html'));
    await mkdir(path.join(paths.workspace, '_private'), { recursive: true }); await writeFile(path.join(paths.workspace, '_' + 'private/card.html'), '<p>private card</p>');
    return result;
  });
  const overview = (await call(instance, '/mission')).body;
  const home = overview.space.find((section) => section.id === 'home');
  assert.deepEqual(home.cards.map((c) => c.id), ['inbox', 'probe', 'broken', 'throws', 'tall', 'logs', 'gone', 'linked', 'priv'], 'a card with .. or a non-.html file is dropped');
  // Review 3 L2: a _private card (P11) draws with File protection on, and its version is its hash as for any card, so an edit
  // to it draws again; before, the overview read it under the lock and gave it no version.
  assert.equal((await call(instance, '/file-protection')).body.on, true);
  assert.deepEqual([(await call(instance, '/mission/card?id=priv')).body.html, home.cards.find((c) => c.id === 'priv').v],
    ['<p>private card</p>', createHash('sha256').update('<p>private card</p>').digest('hex').slice(0, 12)]);
  assert.ok(overview.invalid.some((x) => x.cards !== undefined && x.reason === 'malformed-record'), JSON.stringify(overview.invalid));
  const hidden = overview.scripts.filter((x) => x.hidden).map((x) => x.id).sort();
  assert.deepEqual(hidden, ['hello', 'homefeed', 'nums', 'oops', 'ship'], 'feeders and title-bar buttons come marked hidden; plain stays a row');
  assert.deepEqual(home.cards.find((c) => c.id === 'inbox').buttons, ['hello', 'ship', 'ghost']);

  const card = await call(instance, '/mission/card?id=inbox');
  assert.deepEqual([card.status, card.body.html], [200, CARD]);
  assert.equal((await call(instance, '/mission/card?id=gone')).body.error, 'not-found');
  const linked = await call(instance, '/mission/card?id=linked');
  assert.ok(linked.status !== 200 && !JSON.stringify(linked.body).includes('outside the workspace'), 'a symlink out of the workspace is not read: ' + JSON.stringify(linked));
  assert.equal((await call(instance, '/mission/card?id=nope')).status, 404);
  assert.match((await call(instance, '/mission/folder/file?id=logs&path=logs%2Fa.log')).body.text, /the whole log/, 'a card\'s folder file reads under the card\'s ID');
  assert.equal((await call(instance, '/mission/folder/file?id=logs&path=logs%2Fb.txt')).status, 404, 'a file the pattern leaves out does not');

  const first = await call(instance, '/mission/data?id=inbox');
  assert.deepEqual([first.status, first.body.error], [409, 'allow-required'], 'the card\'s script waits for Allow');
  assert.equal((await call(instance, '/mission/data/allow', 'POST', { id: 'inbox' })).status, 200);
  assert.deepEqual((await call(instance, '/mission/data?id=inbox')).body, { json: { count: 12, label: '<b>not markup</b>' } }, 'any JSON, not a tile shape');
  await call(instance, '/mission/data/allow', 'POST', { id: 'broken' });
  assert.deepEqual((await call(instance, '/mission/data?id=broken')).body, { why: 'printed something that is not JSON', printed: 'oops, not JSON' });
});

// The cards on /next's Bento board in the desktop app: each sits in its sandboxed p9://frame/ page and gets its script's
// JSON as data; nothing it does reaches P9 or the network; a card that throws says so; it opens a file of its folder only
// right after a click, in Bento's file view, and that view's Fix with Claude starts a chat on it.
test('M5 cards on /next Bento: the sandbox holds, the JSON arrives as data, a throw shows on the card, p9open needs a click and Fix starts a chat', { timeout: 180000 }, async (t) => {
  let hits = 0; const other = createServer((_q, s) => { hits++; s.end('ok'); }); await new Promise((r) => other.listen(0, '127.0.0.1', r)); t.after(() => other.close());
  const port = other.address().port;
  let ws = '';
  const instance = await daemon(t, undefined, false, async (paths) => { ws = paths.workspace; const f = await files(paths, port); return { ...f, args: [...f.args, '--acp-override', path.join(root, 'test/fake-acp-agent.mjs')] }; });
  // Allowed here for all but the inbox, whose Allow is clicked on its card below.
  for (const id of ['probe', 'throws', 'tall', 'logs']) assert.equal((await call(instance, '/mission/data/allow', 'POST', { id })).status, 200);
  const profile = path.join(await mkdtemp(path.join(os.tmpdir(), 'p9-cards-next-')), 'profile');
  await mkdir(profile); await versionSeen(profile);
  const env = { ...process.env, P9_NEXT: '1' }; delete env.ELECTRON_RUN_AS_NODE;
  const app = await _electron.launch({ args: [path.join(root, 'apps/desktop/start.cjs'), '--state', instance.state, '--user-data-dir=' + profile], env, chromiumSandbox: true, timeout: 20000 });
  const proc = app.process();
  t.after(async () => { await Promise.race([app.close(), sleep(15000)]); proc.kill(); });
  const page = await app.firstWindow();
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.locator('[data-slot="focus-switcher"]').getByRole('button', { name: 'Bento', exact: true }).click({ timeout: 30000 });
  const tile = (title) => page.locator('.grid-stack-item', { has: page.locator(`iframe[title="${title}"]`) });
  const frame = (title) => page.frameLocator(`iframe[title="${title}"]`);
  const note = (title) => tile(title).locator('[data-k9-cardnote]');
  // The inbox's script waits for Allow, on the card itself; then its JSON arrives as data, the markup in it as text.
  await note('Inbox').getByRole('button', { name: 'Allow' }).click({ timeout: 30000 });
  await frame('Inbox').locator('#count', { hasText: '12' }).waitFor({ timeout: 20000 });
  assert.equal(await frame('Inbox').locator('#label').textContent(), '<b>not markup</b>', 'the JSON arrived as data: markup in it stays text');
  assert.equal(await frame('Inbox').locator('#label b').count(), 0);
  // A script that prints something that is not JSON: the card says so, with what it printed, after its Allow.
  await note('Broken script').getByRole('button', { name: 'Allow' }).click({ timeout: 15000 });
  await note('Broken script').filter({ hasText: 'Its script printed something that is not JSON: oops, not JSON' }).waitFor({ timeout: 15000 });
  // The script prints JSON again; checked below, after its next read (the daemon and the card each ask again after 30 s).
  await writeFile(path.join(ws, 'hub/fixed.json'), JSON.stringify({ count: 3, label: 'fixed' }));
  await note('Throws').filter({ hasText: 'The card stopped with an error' }).waitFor({ timeout: 15000 });
  assert.match(await note('Throws').innerText(), /card boom/);
  shot('bento-cards', await page.screenshot());
  // The probe: an opaque origin, no way to P9 or the page around it, and the frame page's CSP refuses the network.
  let r = null;
  for (const end = Date.now() + 15000; Date.now() < end && !(r?.out?.done && r.data); await sleep(200)) {
    r = JSON.parse(await frame('Probe').locator('#out').textContent().catch(() => '{}') || '{}');
    if (r.out) r.data = await frame('Probe').locator('#data').textContent().catch(() => '');
    if (r.data && !r.data.startsWith('data:')) r.data = '';
  }
  assert.ok(r?.out?.done && r.data, 'the probe finished and got its data: ' + JSON.stringify(r));
  const o = r.out;
  assert.equal(o.origin, 'ok:null', 'sandboxed without allow-same-origin: an opaque origin');
  assert.match(o.parentDocument, /^blocked:SecurityError/, 'parent.document');
  assert.match(o.parentP9, /^blocked:SecurityError/, 'parent.p9');
  assert.equal(o.windowP9, 'ok:undefined', 'window.p9 inside the card');
  assert.match(o.top, /^blocked:/, 'top.location =');
  assert.match(o.fetchLocal, /^blocked:TypeError/, 'fetch');
  assert.equal(o.img, 'blocked:error', 'an <img> from the network');
  assert.ok(['connect-src', 'img-src', 'style-src-elem'].every((d) => r.v.includes(d)), 'the frame CSP refused fetch, images and CSS: ' + r.v.join(', '));
  assert.equal(hits, 0, 'nothing reached the network server');
  assert.match(page.url(), /^p9:\/\/app\//, 'the window is still P9');
  // p9open: the call the card makes as it loads opens nothing; a click opens the whole file; one its folder leaves out is refused.
  const view = page.locator('[data-slot="bento-file"]');
  // Escape closes the view only once focus has left the card's frame for it: a key pressed in the frame goes to the frame.
  const closeView = async () => {
    await page.waitForFunction(() => !!document.activeElement?.closest('[data-slot="bento-file"]'), null, { timeout: 10000 });
    await page.keyboard.press('Escape'); await view.waitFor({ state: 'detached' });
  };
  await frame('Logs').locator('body[data-ready]').waitFor({ timeout: 15000 });
  await sleep(1500);
  assert.equal(await view.count(), 0, 'p9open without a click opens nothing');
  await frame('Logs').locator('#a').click();
  await view.getByText('line one of a.log\nthe whole log, not its last lines', { exact: false }).waitFor({ timeout: 10000 });
  assert.equal(await view.getByRole('heading').innerText(), 'a.log');
  shot('bento-card-file', await page.screenshot());
  const tall = () => view.evaluate((e) => e.offsetHeight), first = await tall();
  await closeView();
  await frame('Logs').locator('#b').click();
  await view.getByText(/^Could not read it \(/).waitFor({ timeout: 10000 });
  assert.equal(await view.getByRole('button', { name: 'Fix with Claude' }).count(), 0, 'no Fix for a file it could not read');
  assert.equal(await tall(), first, 'one height whatever it says, so it does not grow when the text arrives');
  await closeView();
  // The script that printed no JSON prints JSON now: the card draws it and its old reason goes.
  await frame('Broken script').locator('#count', { hasText: '3' }).waitFor({ timeout: 75000 });
  assert.equal(await note('Broken script').isHidden(), true, 'the old "not JSON" reason is gone once the script prints JSON');
  await frame('Logs').locator('#a').click();
  await view.getByRole('button', { name: 'Fix with Claude' }).click({ timeout: 10000 });
  await view.waitFor({ state: 'detached' });
  let fixes = [];
  for (const end = Date.now() + 15000; Date.now() < end && !fixes.length; await sleep(200)) fixes = (await call(instance, '/chat')).body.conversations.filter((c) => c.title === 'Fix: a.log');
  assert.equal(fixes.length, 1, 'Fix with Claude started one chat on the file');
  assert.equal(hits, 0);
});

