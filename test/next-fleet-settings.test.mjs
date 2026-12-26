// Settings > Remote Connect > Same settings on all my machines, in two desktop windows and a signed-in phone, each on a real
// daemon, with the two daemons linked.
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { chatRoutes } from '../apps/desktop/chat-routes.mjs';
import { createPeerChat } from '../apps/desktop/peer-chat.mjs';
import { passkeyDevice, enrollDevice } from './helpers.mjs';
import { startPeer, linkPeers } from './link-peers.mjs';
import { openDist } from './next-live-shared.mjs';

const TITLE = 'Same settings on all my machines';

// A desktop window of its own (its own storage and settings file) on a daemon.
async function desktop(browser, url, peer, name) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } }), page = await context.newPage(), errors = [], asked = [];
  const routes = chatRoutes(['claude', 'codex']), kept = { zoom: 1, closeOnSend: false, focus: { chat: true, dev: true, bento: true }, pet: {}, name };
  const others = createPeerChat({ daemonRequest: (_s, method, route, body) => peer.desk(route, method, body) });
  let nightly = false;
  page.on('pageerror', (e) => errors.push(e.message));
  await page.exposeFunction('__chat', async (action, payload) => {
    asked.push(action);
    if (action === 'setup') return { status: 200, body: { writable: true, claude: true, tmux: true } };
    const { op = randomUUID(), peer: other, ...rest } = payload, route = routes[action]?.(rest);
    if (!route) return { status: 400, body: { error: 'request-refused' } };
    if (other) return others.request({}, other, route[0], route[1], route[2], op);
    return peer.desk(route[1], route[0], route[2], { 'x-p9-op': op }).then((r) => ({ status: r.status, body: r.body ?? {} }), () => ({ status: 503, body: { error: 'daemon-unavailable' } }));
  });
  await page.exposeFunction('__keep', (s) => Object.assign(kept, s ?? {}));
  await page.exposeFunction('__updates', (ask) => { if (typeof ask?.nightly === 'boolean') nightly = ask.nightly; return { state: 'idle', nightly }; });
  await page.addInitScript(() => {
    window.p9 = {
      version: '0.2.0', getSettings: () => window.__keep(), setSettings: (s) => window.__keep(s), updates: (ask) => window.__updates(ask), openLink: async () => {},
      server: async () => ({ host: null, connected: false, hosts: [], remotes: [], keep: {}, noKey: [], self: 'here', names: {} }),
      remotes: async () => ({ remotes: [], names: {} }), mission: async () => ({ status: 200, body: { queue: [] } }),
      chat: (action, payload) => window.__chat(action, payload ?? {}),
    };
  });
  await page.goto(url);
  return { page, errors, asked, kept, nightly: () => nightly, turnNightly: () => { nightly = true; } };
}
const settingsPage = async (page, name) => {
  const tab = page.getByRole('dialog').getByRole('button', { name, exact: true });
  if (!await tab.count()) await page.getByRole('button', { name: 'Settings', exact: true }).click({ timeout: 20000 });
  await tab.click();
};
const until = async (what, fn) => { for (const end = Date.now() + 30000; !await fn();) { assert.ok(Date.now() < end, what); await new Promise((r) => setTimeout(r, 200)); } };
const pick = async (page, label, choice) => { await page.getByRole('button', { name: label, exact: true }).click(); await page.getByRole('menuitemradio', { name: choice, exact: true }).click(); };
async function shots(page, name) {
  await page.locator('[data-slot="machine-row"][data-status="connected"]').nth(1).waitFor({ timeout: 30000 });
  await page.locator('[data-slot="same-settings"]').scrollIntoViewIfNeeded();
  for (const dark of [false, true]) {
    await page.evaluate((d) => document.documentElement.classList.toggle('dark', d), dark);
    await page.waitForTimeout(400);
    assert.equal(await page.getByText(/\/tmp\/|\/run\/user\/|p9-(test|file)-/).count(), 0, 'no test path on screen before the shots');
    if (!process.env.GITHUB_ACTIONS) console.log(`P9_SHOT ${name}-${dark ? 'dark' : 'light'} ` + (await page.screenshot({ type: 'png' })).toString('base64'));
  }
}

// A phone signed in to a daemon, on its Settings.
async function signedInPhone(browser, peer) {
  const phone = await passkeyDevice(browser, peer, 'pocket', { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  const session = await enrollDevice(peer, phone);
  await phone.context.addCookies([{ name: 'p9s', value: session.token, url: peer.origin, httpOnly: true, secure: true, sameSite: 'Strict' }]);
  await phone.context.addInitScript(() => { Object.defineProperty(navigator, 'onLine', { get: () => true, configurable: true }); });
  await phone.page.goto(peer.origin + '/next/');
  await phone.page.evaluate((csrf) => sessionStorage.setItem('p9-csrf', csrf), session.csrf);
  await phone.page.reload();
  await phone.page.getByRole('button', { name: 'Open threads sidebar', exact: true }).click({ timeout: 30000 });
  return phone;
}

test('one switch makes linked machines share settings, both ways; the screen\'s own stay, and off leaves each as it is', { timeout: 180000 }, async (t) => {
  const [a, b] = await Promise.all([startPeer(t, 'home'), startPeer(t, 'studio')]);
  await a.desk('/machine', 'POST', { name: 'Home Server', kind: 'server' });
  await b.desk('/machine', 'POST', { name: 'Studio Rig', kind: 'desktop' });
  const { server, browser } = await openDist(t), url = `http://127.0.0.1:${server.address().port}/next/`;
  const here = await desktop(browser, url, a, 'Ada'), there = await desktop(browser, url, b, 'Bea');
  const box = here.page.getByRole('checkbox', { name: TITLE }), shared = async (m) => (await m.desk('/machines/links/settings')).body.on;
  here.turnNightly();

  await settingsPage(here.page, 'Remote Connect');
  await here.page.getByLabel('Machine address to link').waitFor();
  assert.equal(await box.count(), 0, 'no switch with no linked machine');
  assert.equal((await linkPeers(a, b)).status, 200);
  await box.waitFor({ timeout: 15000 });

  await box.click();
  await here.page.getByText("Your other machines will use this machine's settings.", { exact: false }).waitFor();
  await here.page.getByText('archived more than 30 days ago are deleted on all of them', { exact: false }).waitFor();
  assert.equal(await box.isChecked(), false, 'not on until Turn on');
  await shots(here.page, 'same-settings-ask-desktop');
  await here.page.getByRole('group', { name: TITLE }).getByRole('button', { name: 'Cancel' }).click();
  assert.equal(await box.isChecked(), false);
  assert.equal(await shared(a), false, 'Cancel changes nothing');
  await box.click();
  await here.page.getByRole('button', { name: 'Turn on', exact: true }).click();
  await until('on here', () => shared(a));
  await until('the other window follows', () => there.kept.name === 'Ada' && there.nightly());
  await here.page.getByText('A setting changed on one linked machine changes on all of them.', { exact: false }).waitFor();
  await shots(here.page, 'same-settings-on-desktop');

  // The mode new chats start in goes over; the theme and the zoom stay on their own screen.
  await settingsPage(there.page, 'General');
  const theme = there.page.getByRole('button', { name: 'Theme', exact: true }), was = await theme.getAttribute('data-value');
  await settingsPage(here.page, 'General');
  await here.page.getByRole('button', { name: 'Theme', exact: true }).click();
  await here.page.locator('[role="menuitemradio"][aria-checked="false"]').first().click();
  await here.page.getByTitle('Zoom in').click();
  await settingsPage(here.page, 'Chat Focus');
  await pick(here.page, 'Default mode for Codex', 'Read-only');
  const mode = (page) => page.evaluate(() => localStorage.getItem('p9-mode-default:codex'));
  const want = await mode(here.page);
  assert.ok(want);
  await until('the mode arrives', async () => await mode(there.page) === want);
  assert.deepEqual([await theme.getAttribute('data-value'), there.kept.zoom, here.kept.zoom], [was, 1, 1.1]);

  // An edit in the other window comes back.
  const name = there.page.locator('[data-slot="settings-name"]');
  await name.fill('Grace');
  await name.blur();
  await until('the name comes back', () => here.kept.name === 'Grace');

  // A phone signed in to the other machine has the same switch, and turns it off for both.
  const phone = await signedInPhone(browser, b);
  await settingsPage(phone.page, 'Remote Connect');
  const onPhone = phone.page.getByRole('checkbox', { name: TITLE });
  await onPhone.waitFor({ timeout: 20000 });
  assert.equal(await onPhone.isChecked(), true);
  await shots(phone.page, 'same-settings-on-phone');
  await onPhone.click();
  await until('off on both', async () => !await shared(a) && !await shared(b));
  await onPhone.click();
  await phone.page.getByText("Your other machines will use this machine's settings.", { exact: false }).waitFor();
  await phone.page.getByText('archived more than 30 days ago', { exact: false }).waitFor();
  await shots(phone.page, 'same-settings-ask-phone');

  await settingsPage(here.page, 'General');
  const mine = here.page.locator('[data-slot="settings-name"]');
  await mine.fill('Ada');
  await mine.blur();
  await until('its own daemon has it', async () => (await a.desk('/machines/links/settings')).body.window.name === 'Ada');
  await a.desk('/machines/links/sync', 'POST', {});
  assert.equal((await b.desk('/machines/links/settings')).body.window.name, 'Grace', 'off: a change stays where it was made');
  assert.equal(there.kept.name, 'Grace');
  assert.deepEqual([here.errors, there.errors], [[], []]);
});

test('turned on, every machine takes the values of the machine it was pressed at, not another window\'s or the phone\'s', { timeout: 180000 }, async (t) => {
  const [a, b] = await Promise.all([startPeer(t, 'home'), startPeer(t, 'studio')]);
  const { server, browser } = await openDist(t), url = `http://127.0.0.1:${server.address().port}/next/`;
  const here = await desktop(browser, url, a, 'Ada'), there = await desktop(browser, url, b, 'Bea');
  assert.equal((await linkPeers(a, b)).status, 200);
  const on = async (m) => (await m.desk('/machines/links/settings')).body.on, warns = async (m) => (await m.desk('/machines/links/settings')).body.window['warn-loose'];
  const turnOn = async (page) => {
    await settingsPage(page, 'Remote Connect');
    await page.getByRole('checkbox', { name: TITLE }).click({ timeout: 20000 });
    await page.getByRole('button', { name: 'Turn on', exact: true }).click();
    await until('on for both', async () => await on(a) && await on(b));
  };
  const off = async () => { await a.desk('/machines/links/settings', 'POST', { on: false }); await until('off for both', async () => !await on(a) && !await on(b)); };
  const mode = (page) => page.evaluate(() => localStorage.getItem('p9-mode-default:codex') ?? '');

  await turnOn(here.page);
  await until('the other window follows', () => there.kept.name === 'Ada');

  // An open window shows what another machine changed: Security on its open page, and the profiles New chat offers.
  await settingsPage(here.page, 'General');
  const lock = here.page.getByRole('checkbox', { name: 'Agent lock' });
  await until('the lock is read', async () => await lock.isEnabled() && !await lock.isChecked());
  const reads = here.asked.filter((x) => x === 'profiles').length;
  await b.desk('/agent-lock', 'POST', { on: true });
  await until('the open page shows the lock', () => lock.isChecked());
  await until('the profiles are read again', () => here.asked.filter((x) => x === 'profiles').length > reads);

  // A mode picked here while off is this machine's own: the other machine's switch is not answered with it.
  await off();
  await here.page.waitForTimeout(3000); // both windows have seen off
  await settingsPage(here.page, 'Chat Focus');
  await pick(here.page, 'Default mode for Codex', 'Read-only');
  assert.ok(await mode(here.page));
  await turnOn(there.page);
  await until('the other machine\'s mode here', async () => !await mode(here.page));
  await here.page.waitForTimeout(3000);
  assert.deepEqual([await mode(here.page), await mode(there.page)], ['', '']);

  // Pressed on a phone: the computer's warnings, not the phone's own switch.
  await off();
  await settingsPage(here.page, 'General');
  await here.page.getByRole('checkbox', { name: 'Warn before Full access and Bypass permissions' }).click();
  await until('the daemon has it', async () => await warns(a) === false);
  const phone = await signedInPhone(browser, a);
  await turnOn(phone.page);
  await here.page.waitForTimeout(4000);
  assert.deepEqual([await warns(a), await warns(b)], [false, false]);
  assert.deepEqual([here.errors, there.errors], [[], []]);
});
