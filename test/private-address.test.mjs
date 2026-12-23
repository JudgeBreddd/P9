// This machine's private https address, turned on and off from Settings while P9 runs (apps/server/address.mjs). Real
// daemons and a stand-in tailscale that keeps a serve config; nothing here touches this machine's own.
import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import { promisify } from 'node:util';
import { once } from 'node:events';
import { http, authenticated, ledgerPath, remoteDaemon, restart } from './helpers.mjs';
import { start, call, events, pause, until } from './delegate-helpers.mjs';
import { openDist } from './next-live-shared.mjs';
import { chatRoutes } from '../apps/desktop/chat-routes.mjs';
import { createAddress } from '../apps/server/address.mjs';
import { fakeTailscale, HOST, STATUS } from './fake-tailscale.mjs';

const skip = process.platform === 'win32'; // the stand-in is a shell script
const ORIGIN = 'https://' + HOST;
const boot = async (t) => { const tailscale = await fakeTailscale(); return { tailscale, p9: await start(t, tailscale.env) }; };
const turn = async (p9, on) => { const { status, body } = await call(p9, '/machines/address', 'POST', { on }); return { status, ...body }; };
const state = async (p9) => (await call(p9, '/machines/address')).body;
const proxied = (config, https = 443) => Number(/^http:\/\/127\.0\.0\.1:(\d+)$/.exec(config.Web[HOST + ':' + https].Handlers['/'].Proxy)[1]);
const saved = (p9) => { const db = new DatabaseSync(ledgerPath(p9), { readOnly: true }); try { return JSON.parse(db.prepare("SELECT value FROM prefs WHERE key = 'phone-address'").get().value); } finally { db.close(); } };
const page = (port, host = HOST) => http({ port, route: '/login', headers: { host } });
const other = { TCP: { 443: { HTTPS: true } }, Web: { [HOST + ':443']: { Handlers: { '/': { Proxy: 'http://127.0.0.1:3000' }, '/docs': { Path: '/srv/docs' } } } } };
const listening = async (t, port, host) => { const server = net.createServer().listen(port, host); t.after(() => server.close()); await once(server, 'listening'); return server; };

test('on opens the address in the running daemon, a turn keeps going, and off cuts every connection', { timeout: 120000, skip }, async (t) => {
  const { tailscale, p9 } = await boot(t);
  assert.deepEqual(await state(p9), { on: false, origin: null, by: null });
  assert.equal((await call(p9, '/devices')).status, 404);
  assert.deepEqual(await tailscale.changes(), [], 'reading changes nothing');

  const { body: { conversation } } = await call(p9, '/chat', 'POST', { provider: 'claude' });
  await call(p9, `/chat/${conversation}/prompt`, 'POST', { text: 'slow' });
  const busy = async () => (await call(p9, '/chat')).body.conversations.find((c) => c.id === conversation).state;
  for (let i = 0; i < 100 && await busy() !== 'turn'; i += 1) await pause(50);
  assert.equal(await busy(), 'turn');

  assert.deepEqual(await turn(p9, true), { status: 200, on: true, origin: ORIGIN, by: 'p9' });
  const port = proxied(await tailscale.serve());
  assert.deepEqual(await tailscale.changes(), [`serve --bg --https=443 http://127.0.0.1:${port}`]);
  assert.equal((await page(port)).status, 200);
  assert.equal((await page(port, 'other.tail1234.ts.net')).status, 403, 'the Host is pinned');
  assert.equal((await http({ port, route: '/machines/address', headers: { host: HOST } })).status, 401, 'no session, no answer');
  const devices = await call(p9, '/devices');
  assert.equal(devices.status, 200);
  assert.deepEqual(devices.body.devices, []);
  assert.equal(await busy(), 'turn', 'the turn never stopped');
  assert.equal(p9.child.exitCode, null);
  // Again while on: the same address, nothing asked of tailscale.
  assert.equal((await turn(p9, true)).origin, ORIGIN);
  assert.deepEqual(await tailscale.changes(), []);

  const held = net.connect(port, '127.0.0.1'); held.on('error', () => {}); await once(held, 'connect');
  const cut = once(held, 'close');
  assert.deepEqual(await turn(p9, false), { status: 200, on: false, origin: null, by: null });
  await cut;
  assert.deepEqual(await tailscale.changes(), ['serve --https=443 --set-path=/ off']);
  assert.deepEqual(await tailscale.serve(), { TCP: {}, Web: {} });
  await assert.rejects(page(port), /ECONNREFUSED/);
  assert.equal((await call(p9, '/devices')).status, 404);
  assert.equal(await busy(), 'turn');
  await call(p9, `/chat/${conversation}/cancel`, 'POST');
});

test('a message a phone left waiting is sent after the address went off and on; one from a phone signed out meanwhile is not', { timeout: 120000, skip }, async (t) => {
  const { tailscale, p9 } = await boot(t);
  await turn(p9, true);
  const port = proxied(await tailscale.serve());
  // Two phones already signed in, as the passkey login leaves them.
  const db = new DatabaseSync(ledgerPath(p9)); t.after(() => db.close()); db.exec('PRAGMA busy_timeout = 5000');
  for (const id of ['kept', 'gone']) {
    db.prepare("INSERT INTO devices VALUES (?, ?, ?, ?, 0, 'active', 0)").run(id, id, id, Buffer.from([1]));
    db.prepare('INSERT INTO sessions (hash, device, csrf, expires, created) VALUES (?, ?, ?, ?, ?)')
      .run(createHash('sha256').update('token-' + id).digest('hex'), id, 'csrf-' + id, Date.now() + 12 * 3600e3, Date.now());
  }
  const { body: { conversation } } = await call(p9, '/chat', 'POST', { provider: 'claude' });
  await call(p9, `/chat/${conversation}/prompt`, 'POST', { text: 'slow 1\n' + 'x'.repeat(80) }); // about 8 s
  const send = (id) => http({ port, route: `/chat/${conversation}/prompt`, method: 'POST', body: JSON.stringify({ text: 'from ' + id, when: 'queue' }),
    headers: { host: HOST, origin: ORIGIN, 'content-type': 'application/json', cookie: 'p9s=token-' + id, 'x-p9-csrf': 'csrf-' + id } });
  for (const id of ['kept', 'gone']) { const r = await send(id); assert.equal(r.status, 202, r.text); assert.ok(JSON.parse(r.text).held, 'it waits for the turn'); }
  await turn(p9, false); await turn(p9, true);
  db.prepare("UPDATE devices SET state = 'revoked' WHERE id = 'gone'").run();
  const { hit } = await until(p9, (e) => e.type === 'user' && JSON.stringify(e.data).includes('from kept'));
  assert.doesNotMatch(JSON.stringify(hit.data), /from gone/);
  const back = (await events(p9, conversation)).filter((e) => e.type === 'unheld' && e.data.why === 'session-ended');
  assert.deepEqual(back.map((e) => e.data.text), ['from gone']);
});

test('another service on 443, a public port and a busy port are left alone', { timeout: 120000, skip }, async (t) => {
  const { tailscale, p9 } = await boot(t);
  await tailscale.setServe(other);
  assert.equal((await turn(p9, true)).origin, ORIGIN + ':8443');
  const both = await tailscale.serve();
  assert.deepEqual(both.Web[HOST + ':443'], other.Web[HOST + ':443']);
  assert.equal((await page(proxied(both, 8443), HOST + ':8443')).status, 200);
  await turn(p9, false);
  assert.deepEqual(await tailscale.serve(), other, '443 is as it was, after on and off');

  // 443 open to the internet with nothing behind it now, 8443 held by a program tailscale does not list.
  await tailscale.setServe({ AllowFunnel: { [HOST + ':443']: true } });
  if (process.platform === 'linux') await listening(t, 8443, '127.0.0.77');
  const on = await turn(p9, true);
  assert.equal(on.origin, ORIGIN + (process.platform === 'linux' ? ':9443' : ':8443'));
  // P9's own port opened to the internet by hand: turning on again moves off it.
  const mine = new URL(on.origin).port, config = await tailscale.serve();
  await tailscale.setServe({ ...config, AllowFunnel: { ...config.AllowFunnel, [HOST + ':' + mine]: true } });
  const moved = await turn(p9, true);
  assert.equal(moved.status, 200);
  assert.notEqual(new URL(moved.origin).port, mine);
  assert.equal((await tailscale.serve()).Web[HOST + ':' + mine], undefined);
  await turn(p9, false);

  // Every port taken.
  await tailscale.setServe({ TCP: Object.fromEntries([443, 8443, 9443, 10443].map((port) => [port, { HTTPS: true }])) });
  await tailscale.changes();
  assert.deepEqual(await turn(p9, true), { status: 409, on: false, origin: null, by: null, error: 'no-port' });
  assert.deepEqual(await tailscale.changes(), []);
});

test('a missing step is named, nothing stays half on, and the same press works once it is done', { timeout: 120000, skip }, async (t) => {
  const { tailscale, p9 } = await boot(t);
  const off = { status: 409, on: false, origin: null, by: null };
  await tailscale.status({ ...STATUS, BackendState: 'NeedsLogin' });
  assert.deepEqual(await turn(p9, true), { ...off, error: 'tailscale-off' });
  await tailscale.status({ ...STATUS, CertDomains: null });
  assert.deepEqual(await turn(p9, true), { ...off, error: 'no-certificates', link: 'https://login.tailscale.com/admin/dns' });
  assert.deepEqual(await tailscale.changes(), [], 'tailscale is not asked to change anything before that');
  await tailscale.status(STATUS);
  await tailscale.refuse('enable'); // exits 0 with a page to open
  assert.equal((await turn(p9, true)).error, 'no-certificates');
  await tailscale.refuse('denied');
  assert.deepEqual(await turn(p9, true), { ...off, ...(process.platform === 'linux' ? { error: 'no-operator', command: 'sudo tailscale set --operator=$USER' } : { error: 'serve-denied' }) });
  assert.equal((await call(p9, '/devices')).status, 404, 'the listener closed again');
  await tailscale.refuse(null);
  assert.equal((await turn(p9, true)).status, 200);

  // The entry taken away behind P9's back: said, and turned on again.
  await tailscale.setServe({});
  assert.equal((await state(p9)).error, 'entry-gone');
  assert.deepEqual(await turn(p9, true), { status: 200, on: true, origin: ORIGIN, by: 'p9' });
  // Off while tailscale refuses: the listener is closed all the same, and the entry left behind is named.
  const port = proxied(await tailscale.serve());
  await tailscale.refuse('denied');
  const left = await turn(p9, false);
  assert.deepEqual([left.status, left.on, left.left], [200, false, (process.platform === 'linux' ? 'sudo ' : '') + 'tailscale serve --https=443 --set-path=/ off']);
  await assert.rejects(page(port), /ECONNREFUSED/);
  await tailscale.refuse(null);
  await turn(p9, true); await turn(p9, false);
  assert.deepEqual(await tailscale.serve(), { TCP: {}, Web: {} });
  assert.equal((await call(p9, '/machines/address', 'POST', { on: 'yes' })).status, 400);
});

test('an address made by hand is used and never removed; the start-up flags win', { timeout: 120000, skip }, async (t) => {
  const { tailscale, p9 } = await boot(t);
  await turn(p9, true);
  const port = proxied(await tailscale.serve());
  await turn(p9, false);
  const hand = { TCP: { 443: { HTTPS: true } }, Web: { [HOST + ':443']: { Handlers: { '/': { Proxy: 'http://localhost:' + port } } } } };
  await tailscale.setServe(hand); await tailscale.changes();
  assert.deepEqual(await turn(p9, true), { status: 200, on: true, origin: ORIGIN, by: 'hand' });
  assert.equal((await page(port)).status, 200);
  assert.deepEqual(await turn(p9, false), { status: 200, on: false, origin: null, by: null });
  assert.deepEqual(await tailscale.serve(), hand);
  assert.deepEqual(await tailscale.changes(), []);

  const flagged = await remoteDaemon(t);
  assert.deepEqual((await flagged.desk('/machines/address')).body, { on: true, origin: flagged.origin, by: 'flags' });
  const refused = await flagged.desk('/machines/address', 'POST', { on: false });
  assert.deepEqual([refused.status, refused.body.error], [409, 'set-by-flags']);
  assert.equal((await flagged.desk('/devices')).status, 200);
});

test('the choice outlives a restart, on another port when its own was taken', { timeout: 120000, skip }, async (t) => {
  const { tailscale, p9 } = await boot(t);
  await turn(p9, true);
  const port = proxied(await tailscale.serve());
  await tailscale.changes();
  const again = async (from, name) => { from.child.kill('SIGTERM'); await once(from.child, 'exit'); return restart(t, from, name); };
  const settled = async (instance) => { for (let i = 0; i < 100 && !(await state(instance)).on; i += 1) await pause(50); return state(instance); };
  let next = await again(p9, 'state-2');
  assert.deepEqual(await settled(next), { on: true, origin: ORIGIN, by: 'p9' });
  assert.equal((await page(port)).status, 200);
  assert.deepEqual(await tailscale.changes(), [], 'tailscale kept its entry');

  next.child.kill('SIGTERM'); await once(next.child, 'exit');
  const thief = await listening(t, port, '127.0.0.1');
  next = await restart(t, next, 'state-3');
  assert.deepEqual(await settled(next), { on: true, origin: ORIGIN, by: 'p9' });
  const moved = proxied(await tailscale.serve());
  assert.notEqual(moved, port, 'the address never leads to the other program');
  assert.equal((await page(moved)).status, 200);
  thief.close();

  await turn(next, false);
  next = await again(next, 'state-4');
  await pause(500);
  assert.deepEqual(await state(next), { on: false, origin: null, by: null }, 'off stays off');
});

test('a new name in Tailscale is said, and turning on again uses it; an entry added by hand after a refused try stays', { timeout: 120000, skip }, async (t) => {
  const { tailscale, p9 } = await boot(t);
  await turn(p9, true);
  const name = 'renamed.tail1234.ts.net';
  await tailscale.status({ ...STATUS, CertDomains: [name], Self: { ...STATUS.Self, DNSName: name + '.' } });
  assert.deepEqual(await state(p9), { on: true, origin: ORIGIN, by: 'p9', error: 'renamed' });
  // The stand-in, like tailscale, takes out only an entry under the name the machine has now, so 443 still counts as used.
  assert.deepEqual(await turn(p9, true), { status: 200, on: true, origin: `https://${name}:8443`, by: 'p9' });
  assert.deepEqual(await turn(p9, false), { status: 200, on: false, origin: null, by: null });

  await tailscale.status(STATUS); await tailscale.setServe({}); await tailscale.refuse('denied');
  assert.equal((await turn(p9, true)).status, 409);
  await tailscale.refuse(null);
  // A refused try leaves nothing of P9's: the same entry, now typed by the owner, is the owner's.
  const { port } = saved(p9);
  const hand = { TCP: { 443: { HTTPS: true } }, Web: { [HOST + ':443']: { Handlers: { '/': { Proxy: 'http://127.0.0.1:' + port } } } } };
  await tailscale.setServe(hand);
  assert.equal((await turn(p9, true)).by, 'hand');
  await turn(p9, false);
  assert.deepEqual(await tailscale.serve(), hand);
});

test('a read waits for a change under way, a Temporary P9 says so, and a failed reopen is tried again at the next start', async () => {
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE prefs (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
  let config = {}, running = true;
  const answer = (value) => ({ error: null, stdout: JSON.stringify(value), stderr: '' });
  const run = async (args) => {
    if (args[0] === 'status') return answer({ ...STATUS, BackendState: running ? 'Running' : 'Stopped', Self: { ...STATUS.Self, TailscaleIPs: [] } });
    if (args[1] === 'status') return answer(config);
    await pause(100);
    config = args.at(-1) === 'off' ? {} : { TCP: { 443: { HTTPS: true } }, Web: { [HOST + ':443']: { Handlers: { '/': { Proxy: args.at(-1) } } } } };
    return answer({});
  };
  const make = () => { let server; return createAddress({ db, run, idles: () => true, open: () => (server = net.createServer()), close: () => server.close() }); };
  const address = make();
  const turning = address.on();
  assert.deepEqual(await address.state(), { on: true, origin: ORIGIN, by: 'p9', temporary: true });
  assert.equal((await turning).status, 200);

  // The next start: its port is still held (by the listener above) and tailscale is not up yet.
  running = false;
  const next = make();
  assert.equal(await next.reopen(), false);
  assert.equal((await next.state()).error, 'not-reopened');
  running = true;
  const kept = config;
  // Left off instead: the next start does not try, and the row says no more about it.
  const prefs = db.prepare("SELECT value FROM prefs WHERE key = 'phone-address'").get().value;
  const leave = make();
  assert.equal((await leave.off()).on, false);
  assert.equal((await leave.state()).error, undefined);
  assert.equal(JSON.parse(db.prepare("SELECT value FROM prefs WHERE key = 'phone-address'").get().value).on, false);
  db.prepare("UPDATE prefs SET value = ? WHERE key = 'phone-address'").run(prefs); config = kept;
  const third = make();
  assert.equal(await third.reopen(), true);
  assert.deepEqual(await third.state(), { on: true, origin: ORIGIN, by: 'p9', temporary: true });
  await third.off(); await address.off();
});

test('uninstalling takes the address out first; Change the folder keeps it', { timeout: 120000, skip: process.platform !== 'linux' }, async (t) => {
  const { tailscale, p9 } = await boot(t);
  await turn(p9, true);
  const home = await mkdtemp(path.join(os.tmpdir(), 'p9-test-uninstall-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  await mkdir(path.join(home, 'bin')); await mkdir(path.join(home, 'p9-foundation'));
  await writeFile(path.join(home, 'bin', 'systemctl'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  await writeFile(path.join(home, 'p9-foundation', 'desktop.json'), JSON.stringify(p9.credentials), { mode: 0o600 });
  const uninstall = (...more) => promisify(execFile)(process.execPath, [new URL('../scripts/uninstall-service.mjs', import.meta.url).pathname, ...more],
    { env: { HOME: home, XDG_RUNTIME_DIR: home, PATH: path.join(home, 'bin') + path.delimiter + process.env.PATH } });
  await uninstall('--keep-menu');
  assert.equal((await state(p9)).on, true);
  assert.match((await uninstall()).stdout, /P9_STOP_ALL_DONE/);
  assert.equal((await state(p9)).on, false);
  assert.deepEqual(await tailscale.serve(), { TCP: {}, Web: {} });
});

test('the desktop bridge takes only read, on and off', () => {
  const routes = chatRoutes(['claude']);
  assert.deepEqual(routes.machineLink({ address: null }), ['GET', '/machines/address']);
  assert.deepEqual(routes.machineLink({ address: true }), ['POST', '/machines/address', { on: true }]);
  assert.deepEqual(routes.machineLink({ address: false }), ['POST', '/machines/address', { on: false }]);
  assert.equal(routes.machineLink({ address: 'on' }), false);
  assert.equal(routes.machineLink({ address: true, origin: ORIGIN }), false);
});

test('/next UI: the Private https address switch, its missing steps and its words', { timeout: 120000, skip }, async (t) => {
  const { tailscale, p9 } = await boot(t);
  const routes = chatRoutes(['claude', 'codex']);
  const { server, browser } = await openDist(t);
  const tab = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = [], opened = [];
  let more = {}; // what a daemon in a state this one is not in adds: started to stop when unused, or its address did not reopen
  tab.on('pageerror', (e) => errors.push(e.message));
  await tab.exposeFunction('__p9Open', (href) => { opened.push(href); });
  await tab.exposeFunction('__p9Primary', async (action, { op, ...payload } = {}) => {
    const route = routes[action]?.(payload);
    if (!route) return { status: 400, body: { error: 'request-refused' } };
    const r = await http({ socketPath: p9.credentials.socketPath, method: route[0], route: route[1], body: route[2] && JSON.stringify(route[2]),
      headers: { ...authenticated(p9.credentials), ...(route[2] ? { 'content-type': 'application/json' } : {}), ...(op ? { 'x-p9-op': op } : {}) } }).catch(() => null);
    return r ? { status: r.status, body: { ...(r.text ? JSON.parse(r.text) : {}), ...(action === 'machineLink' ? more : {}) } } : { status: 503, body: { error: 'daemon-unavailable' } };
  });
  await tab.addInitScript(() => {
    window.p9 = {
      version: '0.2.0',
      getSettings: async () => ({ zoom: 1, closeOnSend: false, focus: { chat: true, dev: true, bento: true }, pet: {}, name: '' }),
      setSettings: async (s) => s,
      server: async () => ({ host: window.__host ?? null, connected: false, hosts: [], remotes: [], self: 'my-server', names: {} }),
      remotes: async () => ({ remotes: [], names: {} }),
      mission: async () => ({ status: 200, body: { queue: [] } }),
      openLink: (href) => window.__p9Open(href),
      chat: (action, payload) => window.__p9Primary(action, payload),
    };
  });
  const row = tab.locator('[data-slot="private-address"]'), toggle = row.getByRole('checkbox'), step = row.locator('[data-slot="private-address-step"]');
  const shots = async (name) => {
    for (const dark of [false, true]) {
      await tab.evaluate((d) => document.documentElement.classList.toggle('dark', d), dark);
      await tab.waitForTimeout(500);
      if (!process.env.GITHUB_ACTIONS) console.log(`P9_SHOT ${name}-${dark ? 'dark' : 'light'} ` + (await tab.screenshot({ type: 'png' })).toString('base64'));
    }
  };
  try {
    await tab.goto(`http://127.0.0.1:${server.address().port}/next/`);
    await tab.locator('[data-slot="sidebar-footer-settings"]').click();
    await tab.getByRole('button', { name: 'Remote Connect' }).click();
    await row.waitFor({ timeout: 20000 });
    await row.getByText("Off: your phone and linked machines can't reach this machine.").waitFor();
    await shots('o553-off');

    await tailscale.status({ ...STATUS, CertDomains: null });
    await toggle.click();
    await step.getByText('HTTPS certificates are off for your tailnet').waitFor();
    await shots('o553-certificates');
    await step.getByRole('button', { name: "Open Tailscale's DNS page" }).click();
    await tab.waitForTimeout(200);
    assert.deepEqual(opened, ['https://login.tailscale.com/admin/dns']);

    await tailscale.status(STATUS); await tailscale.refuse('denied');
    await step.getByRole('button', { name: 'Check again' }).click();
    if (process.platform === 'linux') await step.getByText('sudo tailscale set --operator=$USER').waitFor();
    else await step.getByText('Tailscale refused the change').waitFor();
    await shots('o553-operator');

    await tailscale.refuse(null);
    await step.getByRole('button', { name: 'Check again' }).click();
    await row.getByText(ORIGIN).waitFor();
    assert.equal(await toggle.getAttribute('aria-checked'), 'true');
    assert.equal(await step.count(), 0);
    await tab.locator('[data-slot="settings-devices"]').getByText('No phones yet.').waitFor({ timeout: 3000 }); // sooner than its own 5 s look
    await shots('o553-on');

    await tailscale.setServe({});
    await tab.keyboard.press('Escape');
    await tab.locator('[data-slot="sidebar-footer-settings"]').click();
    await tab.getByRole('button', { name: 'Remote Connect' }).click();
    await step.getByRole('button', { name: 'Turn on again' }).click();
    await step.waitFor({ state: 'detached' });
    await toggle.click();
    await row.getByText("Off: your phone and linked machines can't reach this machine.").waitFor();

    // A window on the P9 of another machine: the words name that one.
    await tab.keyboard.press('Escape');
    await tab.evaluate(() => { window.__host = 'my-remote'; });
    await tab.locator('[data-slot="sidebar-footer-settings"]').click();
    await tab.getByRole('button', { name: 'Remote Connect' }).click();
    await row.getByText("Off: your phone and linked machines can't reach my-remote.").waitFor();
    more = { temporary: true };
    await toggle.click();
    await row.getByText('P9 on my-remote is on Temporary, so the address stops with it.').waitFor();
    await shots('o553-temporary');
    await toggle.click();
    await row.getByText("Off: your phone and linked machines can't reach my-remote.").waitFor();

    // It did not open again at the start: turned on again, or left off for good.
    more = { error: 'not-reopened' };
    await tab.keyboard.press('Escape');
    await tab.locator('[data-slot="sidebar-footer-settings"]').click();
    await tab.getByRole('button', { name: 'Remote Connect' }).click();
    await step.getByText('It was on, but is not open now.').waitFor();
    await step.getByRole('button', { name: 'Turn on again' }).waitFor();
    await shots('o553-not-reopened');
    more = {};
    await step.getByRole('button', { name: 'Leave it off' }).click();
    await step.waitFor({ state: 'detached' });
    assert.equal(await toggle.getAttribute('aria-checked'), 'false');
    assert.deepEqual(errors, []);
  } finally { await tab.close().catch(() => {}); }
});
