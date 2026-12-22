// The usage ping, on by default once asked (SECURITY.md § Usage ping): the address a release build carries, the saved answer, the once-a-day
// send, and Settings → Privacy against a real window.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { _electron } from '@playwright/test';
import { daemon, root } from './helpers.mjs';
import { checkPing, pingAddress, pingStore, pingUrl, quiet, sendPing } from '../apps/desktop/ping.mjs';

const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const DAY = 24 * 60 * 60 * 1000;
const folder = () => mkdtemp(path.join(os.tmpdir(), 'p9-ping-'));
const withUrl = async (text) => { const dir = await folder(); await mkdir(path.join(dir, 'ping')); await writeFile(path.join(dir, 'ping', 'url'), text); return dir; };

test('usage ping: only an https address in resources/ping/url counts; none, empty or anything else is no ping', async () => {
  assert.equal(await pingUrl(await withUrl('https://ping.example/p9-ping/\n')), 'https://ping.example/p9-ping/');
  assert.equal(await pingUrl(await withUrl('https://ping.example/p9-ping')), 'https://ping.example/p9-ping/', 'a base saved without its last slash keeps its path');
  for (const text of ['', 'http://ping.example/', 'not a url', 'file:///etc/passwd']) assert.equal(await pingUrl(await withUrl(text)), null, text);
  assert.equal(await pingUrl(await folder()), null, 'no file');
  assert.equal(await pingUrl(''), null, 'no resources folder (a source checkout)');
  assert.equal(await pingUrl(undefined), null);
});

test('usage ping: the saved answer is off unless it is a clean yes; yes makes an ID, no forgets it, yes again is a new one', async () => {
  for (const bad of [null, [], 'on', { on: 'yes' }, { on: true }, { on: true, id: 'abc' }]) assert.equal(checkPing(bad), null, JSON.stringify(bad));
  assert.deepEqual(checkPing({ on: false, id: '0d6f5c1e-0000-4000-8000-000000000000', last: 5 }), { on: false }, 'off keeps nothing');
  assert.deepEqual(checkPing({ on: true, id: '0d6f5c1e-0000-4000-8000-000000000000', last: -1 }), { on: true, id: '0d6f5c1e-0000-4000-8000-000000000000', last: 0 });
  const file = path.join(await folder(), 'p9-ping.json'), store = pingStore(file);
  assert.deepEqual(await store.read(), { on: false }, 'no file: off');
  assert.equal(await store.answered(), false, 'never asked');
  await writeFile(file, '{ damaged');
  assert.deepEqual(await store.read(), { on: false }, 'a damaged file: off');
  assert.equal(await store.answered(), false, 'a damaged file is asked again');
  await writeFile(file, '{"on":false}\n');
  assert.equal(await store.answered(), false, "0.1.9's no is asked once more");
  assert.deepEqual(checkPing({ on: false, asked: 2 }), { on: false, asked: true }, "this round's answer");
  assert.deepEqual(checkPing({ on: false, asked: 1 }), { on: false }, 'any other round is not');
  const yes = await store.set(true);
  assert.match(yes.id, ID); assert.equal(yes.last, 0); assert.equal(yes.asked, true);
  assert.equal(await store.answered(), true, 'answered: asked no more');
  assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), { on: true, id: yes.id, last: 0, asked: 2 });
  assert.deepEqual(await store.set(true), yes, 'yes twice keeps the ID');
  assert.deepEqual(await store.set(false), { on: false, asked: true });
  assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), { on: false, asked: 2 }, 'the file forgets the ID, not the answer');
  assert.equal(await store.answered(), true, 'a no is asked no more');
  assert.notEqual((await store.set(true)).id, yes.id, 'a later yes is a new install');
});

test('usage ping: sends the ID, version and system once a day at most; no address, off, refused and offline send nothing more', async () => {
  const store = pingStore(path.join(await folder(), 'p9-ping.json')), sent = [];
  let answer = { ok: true };
  const fetch = async (url, init) => { sent.push([String(url), init.method, JSON.parse(init.body)]); if (answer instanceof Error) throw answer; return answer; };
  const send = (now, more = {}) => sendPing({ store, url: 'https://ping.example/p9-ping/', version: '0.1.9', platform: 'win32', now, fetch, ...more });
  assert.equal(await send(1e12, { url: null }), 'no-address');
  assert.equal(await send(1e12), 'off', 'nothing before a yes');
  assert.equal(sent.length, 0);
  const { id } = await store.set(true);
  assert.equal(await send(1e12), 'sent');
  assert.deepEqual(sent, [['https://ping.example/p9-ping/v1/ping', 'POST', { id, version: '0.1.9', os: 'windows' }]], 'only the ID, the version and the system');
  assert.equal(await send(1e12 + DAY - 1), 'today', 'once a day at most');
  answer = { ok: false };
  assert.equal(await send(1e12 + DAY), 'refused');
  assert.equal(await send(1e12 + DAY + 1), 'refused', 'a refusal is not counted as sent: the next start tries again');
  answer = new Error('offline');
  assert.equal(await send(1e12 + DAY + 2), 'failed');
  assert.equal((await store.read()).asked, true, 'a send keeps the answer asked');
  answer = { ok: true };
  assert.equal(await send(1e12 + DAY + 3, { platform: 'freebsd' }), 'sent');
  assert.equal(sent.at(-1)[2].os, 'other');
  assert.deepEqual(sent.map(([, , body]) => body.os), ['windows', 'windows', 'windows', 'windows', 'other']);
  await store.set(false);
  assert.equal(await send(1e12 + 3 * DAY), 'off', 'no stops it');
});

test('usage ping: DO_NOT_TRACK (anything but 0) never pings, nor does a packaged build on CI; a source checkout on CI still can', () => {
  for (const env of [{ DO_NOT_TRACK: '1' }, { DO_NOT_TRACK: 'true' }]) assert.equal(quiet(env, false), true, JSON.stringify(env));
  assert.equal(quiet({ DO_NOT_TRACK: '0' }, true), false);
  assert.equal(quiet({}, true), false);
  assert.equal(quiet({ CI: 'true' }, true), true, 'a packaged build on CI');
  assert.equal(quiet({ CI: 'true' }, false), false, "a source checkout on CI (this suite's own windows)");
});

test('usage ping: a slow endpoint is given up at the time limit and counted as failed, not waited on', async () => {
  const store = pingStore(path.join(await folder(), 'p9-ping.json'));
  await store.set(true);
  // Answers only when the request is called off, the way fetch does on an abort.
  const fetch = (url, init) => new Promise((resolve, reject) => init.signal.addEventListener('abort', () => reject(init.signal.reason)));
  const start = Date.now();
  assert.equal(await sendPing({ store, url: 'https://ping.example/p9-ping/', version: '0.1.9', fetch, limit: 50 }), 'failed');
  assert.ok(Date.now() - start < 2000, `gave up at the limit, not later (${Date.now() - start} ms)`);
  assert.equal((await store.read()).last, 0, 'not counted as sent');
});

test('usage ping: the release address is checked at package time; a bad or non-https value stops the build without printing it', () => {
  assert.equal(pingAddress('https://ping.example/p9-ping/'), 'https://ping.example/p9-ping/');
  for (const bad of ['http://secret-host.example/p9-ping/', 'secret-host not a url', 'file:///secret-host']) {
    assert.throws(() => pingAddress(bad), (e) => /P9_PING_URL/.test(e.message) && !e.message.includes('secret-host'), bad);
  }
});

// Both on /next (the window's only page now): one launcher for the two tests below.
const launcher = (t, instance, profile, base) => async (more) => {
  const env = { ...process.env, P9_NEXT: '1', ...base, ...more }; delete env.ELECTRON_RUN_AS_NODE;
  const app = await _electron.launch({ args: [path.join(root, 'apps/desktop/start.cjs'), '--state', instance.state, '--user-data-dir=' + profile], env, chromiumSandbox: true, timeout: 20000 });
  const proc = app.process();
  t.after(async () => { await Promise.race([app.close(), new Promise((resolve) => setTimeout(resolve, 15000))]); proc.kill(); });
  const page = await app.firstWindow();
  await page.locator('[data-slot="daemon-status"]', { hasText: /^Daemon connected$/ }).waitFor({ timeout: 30000 });
  return { app, page };
};
const until = async (check, what) => {
  for (let i = 0; i < 150; i++) { const value = await check(); if (value) return value; await new Promise((r) => setTimeout(r, 100)); }
  throw new Error('timed out: ' + what);
};
const settings = async (page) => {
  await page.getByRole('button', { name: 'Settings', exact: true }).first().click();
  await page.locator('[data-slot="settings-name"]').waitFor({ timeout: 15000 });
};

test('usage ping: /next Settings shows the switch only where the build has an address, off at first; on saves an ID, off forgets it', { timeout: 120000 }, async (t) => {
  const instance = await daemon(t);
  const home = await mkdtemp(path.join(os.tmpdir(), 'p9-ping-ui-')), profile = path.join(home, 'profile'), resources = await withUrl('https://127.0.0.1:9/\n');
  const saved = () => readFile(path.join(profile, 'p9-ping.json'), 'utf8').then(JSON.parse, () => null);
  const launch = launcher(t, instance, profile, {});
  let { app, page } = await launch({ P9_PING_RESOURCES: '' });
  await settings(page);
  // Main's answer to the page's own read came first (one channel, in order), so Privacy has drawn whatever it will.
  assert.deepEqual(await page.evaluate(() => window.p9.ping()), { address: false, on: false });
  assert.equal(await page.locator('[data-slot="settings-privacy"]').count(), 0, 'no address: no switch');
  await app.close();
  ({ app, page } = await launch({ P9_PING_RESOURCES: resources }));
  await settings(page);
  const privacy = page.locator('[data-slot="settings-privacy"]'), box = privacy.getByRole('checkbox', { name: 'Send a usage ping' });
  await box.waitFor({ timeout: 15000 });
  assert.match(await privacy.innerText(), /^Privacy\n/);
  assert.equal(await box.getAttribute('aria-checked'), 'false', 'off at first');
  assert.match(await privacy.innerText(), /random ID for this install, the P9 version and the system/);
  await box.click();
  const yes = await until(async () => { const p = await saved(); return p?.on && p; }, 'switched on');
  assert.match(yes.id, ID);
  await until(async () => await box.getAttribute('aria-checked') === 'true', 'shown on');
  await box.click();
  await until(async () => (await saved())?.on === false, 'switched off');
  assert.deepEqual(await saved(), { on: false, asked: 2 }, 'off forgets the ID');
  await until(async () => await box.getAttribute('aria-checked') === 'false', 'shown off');
});

test("usage ping: an updated install that said no in 0.1.9 is asked once more in /next's What's new, ticked, saved as yes as it is asked; unticking is no", { timeout: 180000 }, async (t) => {
  const instance = await daemon(t);
  const home = await mkdtemp(path.join(os.tmpdir(), 'p9-ping-new-')), profile = path.join(home, 'profile'), resources = await withUrl('https://127.0.0.1:9/p9-ping\n');
  await mkdir(profile, { recursive: true });
  await writeFile(path.join(profile, 'p9-version.txt'), '0.0.1'); // an install from before this version
  await writeFile(path.join(profile, 'p9-ping.json'), '{"on":false}\n'); // its 0.1.9 answer: no
  const saved = () => readFile(path.join(profile, 'p9-ping.json'), 'utf8').then(JSON.parse, () => null);
  const launch = launcher(t, instance, profile, { P9_PING_RESOURCES: resources });
  let { app, page } = await launch({});
  const news = page.locator('[data-slot="whats-new"]'), ask = news.getByRole('checkbox', { name: 'Send a usage ping' });
  await ask.waitFor({ timeout: 20000 });
  assert.equal(await ask.getAttribute('aria-checked'), 'true', 'ticked');
  assert.match(await news.locator('[data-slot="ping-ask"]').innerText(), /^The usage ping is on\. Untick it to turn it off; Settings → Privacy changes it later\. What is sent$/);
  const yes = await until(async () => { const p = await saved(); return p?.on && p; }, 'asked: saved as yes at once, so closing is yes');
  assert.match(yes.id, ID); assert.equal(yes.asked, 2);
  await ask.click();
  await until(async () => (await saved())?.on === false, 'unticked');
  assert.deepEqual(await saved(), { on: false, asked: 2 }, 'no, and asked no more');
  await app.close();
  ({ app, page } = await launch({}));
  await settings(page);
  assert.equal(await page.locator('[data-slot="whats-new"]').count(), 0, 'asked once: no second What\'s new');
  const box = page.locator('[data-slot="settings-privacy"]').getByRole('checkbox', { name: 'Send a usage ping' });
  await box.waitFor({ timeout: 15000 });
  assert.equal(await box.getAttribute('aria-checked'), 'false', 'the no from What\'s new');
  await app.close();
  ({ app, page } = await launch({ DO_NOT_TRACK: '1' }));
  await settings(page);
  assert.deepEqual(await page.evaluate(() => window.p9.ping()), { address: false, on: false }, 'DO_NOT_TRACK: no ping and no switch');
  assert.equal(await page.locator('[data-slot="settings-privacy"]').count(), 0);
});
