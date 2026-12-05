// The opt-in usage ping (SECURITY.md § Usage ping): the address a release build carries, the saved answer, the once-a-day
// send, and Settings → Privacy against a real window.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { _electron } from '@playwright/test';
import { daemon, root } from './helpers.mjs';
import { checkPing, pingStore, pingUrl, sendPing } from '../apps/desktop/ping.mjs';

const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const DAY = 24 * 60 * 60 * 1000;
const folder = () => mkdtemp(path.join(os.tmpdir(), 'p9-ping-'));
const withUrl = async (text) => { const dir = await folder(); await mkdir(path.join(dir, 'ping')); await writeFile(path.join(dir, 'ping', 'url'), text); return dir; };

test('usage ping: only an https address in resources/ping/url counts; none, empty or anything else is no ping', async () => {
  assert.equal(await pingUrl(await withUrl('https://ping.example/p9-ping/\n')), 'https://ping.example/p9-ping/');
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
  await writeFile(file, '{ damaged');
  assert.deepEqual(await store.read(), { on: false }, 'a damaged file: off');
  const yes = await store.set(true);
  assert.match(yes.id, ID); assert.equal(yes.last, 0);
  assert.deepEqual(await store.set(true), yes, 'yes twice keeps the ID');
  assert.deepEqual(await store.set(false), { on: false });
  assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), { on: false }, 'the file forgets the ID');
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
  answer = { ok: true };
  assert.equal(await send(1e12 + DAY + 3, { platform: 'freebsd' }), 'sent');
  assert.equal(sent.at(-1)[2].os, 'other');
  assert.deepEqual(sent.map(([, , body]) => body.os), ['windows', 'windows', 'windows', 'windows', 'other']);
  await store.set(false);
  assert.equal(await send(1e12 + 3 * DAY), 'off', 'no stops it');
});

test('usage ping: Settings → Privacy shows the switch only where the build has an address, off at first; on saves an ID, off forgets it', { timeout: 120000 }, async (t) => {
  const instance = await daemon(t);
  const home = await mkdtemp(path.join(os.tmpdir(), 'p9-ping-ui-')), profile = path.join(home, 'profile'), resources = await withUrl('https://127.0.0.1:9/\n');
  const saved = () => readFile(path.join(profile, 'p9-ping.json'), 'utf8').then(JSON.parse, () => null);
  const launch = async (more) => {
    const env = { ...process.env, ...more }; delete env.ELECTRON_RUN_AS_NODE;
    const app = await _electron.launch({ args: [path.join(root, 'apps/desktop/start.cjs'), '--state', instance.state, '--user-data-dir=' + profile], env, chromiumSandbox: true, timeout: 20000 });
    const proc = app.process();
    t.after(async () => { await Promise.race([app.close(), new Promise((resolve) => setTimeout(resolve, 15000))]); proc.kill(); });
    const page = await app.firstWindow();
    await page.locator('#rChat').waitFor();
    await page.click('#setBtn'); await page.locator('#setDlg[open] #setBody').waitFor();
    return { app, page };
  };
  const until = async (check, what) => {
    for (let i = 0; i < 100; i++) { const value = await check(); if (value) return value; await new Promise((r) => setTimeout(r, 100)); }
    throw new Error('timed out: ' + what);
  };
  let { app, page } = await launch({ P9_PING_RESOURCES: '' });
  assert.equal(await page.locator('#setPrivacy, #setPing').count(), 0, 'no address: no switch');
  await app.close();
  ({ app, page } = await launch({ P9_PING_RESOURCES: resources }));
  assert.equal(await page.locator('#setPrivacy legend').innerText(), 'Privacy');
  assert.equal(await page.locator('#setPing').isChecked(), false, 'off at first');
  assert.match(await page.locator('#setPrivacy').innerText(), /random ID for this install, the P9 version and the system/);
  await page.check('#setPing');
  const yes = await until(async () => { const p = await saved(); return p?.on && p; }, 'switched on');
  assert.match(yes.id, ID);
  assert.equal(await page.locator('#setPing').isChecked(), true, 'still on after the redraw');
  await page.uncheck('#setPing');
  await until(async () => (await saved())?.on === false, 'switched off');
  assert.deepEqual(await saved(), { on: false }, 'off forgets the ID');
  assert.equal(await page.locator('#setPing').isChecked(), false);
});
