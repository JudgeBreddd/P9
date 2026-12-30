// settings-wizard: the /next setup wizard in real Electron on a real daemon, where a stand-in bridge cannot show it: the
// 10 s refresh while a check fails, Claude's own sign-in through the fake CLI, and the agents read again after a failed read.
// The old screen's wizard tests are gone. Their covers: next-live-4.test.mjs "the setup wizard opens itself on the first
// start ..." (every step, each failure and fix, Skip into the bell, the usage ping, Settings → Setup, the chunk that does
// not load and Try again) and agent-setup.test.mjs (the pick on a real daemon, Codex's code, the admin screen). The old
// wizard's Mission files step, its tour and its petdex link have no /next counterpart (Mission's screen goes at the flip).
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { _electron } from '@playwright/test';
import { closeApp, daemon, http, authenticated, root, versionSeen } from './helpers.mjs';

const fake = path.join(root, 'test/fake-acp-agent.mjs');
// The fake adapter, and a stand-in claude on PATH that answers --version only: the wizard's Continue checks it is installed and new enough.
async function wizardDaemon(t) {
  const bin = await mkdtemp(path.join(os.tmpdir(), 'p9-bin-'));
  t.after(() => rm(bin, { recursive: true, force: true }));
  await writeFile(path.join(bin, 'claude'), '#!/bin/sh\n[ "$1" = --version ] && { echo 99.0.0; exit 0; }\nexit 9\n', { mode: 0o755 });
  return daemon(t, undefined, false, async () => ({ args: ['--acp-override', fake, '--terminal-platform', 'none'], path: bin + path.delimiter + process.env.PATH }));
}
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const call = (instance, route) => http({ socketPath: path.join(instance.state, 'daemon.sock'), route, method: 'GET', headers: authenticated(instance.credentials) })
  .then((result) => JSON.parse(result.text));
// No terminal backend: no terminal check, so the agent is the only check left.
const signedIn = (instance) => mkdir(path.join(instance.directory, '.claude'), { recursive: true })
  .then(() => writeFile(path.join(instance.directory, '.claude', '.credentials.json'), '{}'));
// A /next window with a fresh profile. first: the runner's P9_FIRST_RUN=off dropped, so the wizard opens itself.
async function launchNext(t, instance, { first = false, env = {} } = {}) {
  const home = await mkdtemp(path.join(os.tmpdir(), 'p9-wizard-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const profile = path.join(home, 'profile');
  await mkdir(profile); await versionSeen(profile);
  const all = { ...process.env, P9_NEXT: '1', ...env }; delete all.ELECTRON_RUN_AS_NODE; if (first) delete all.P9_FIRST_RUN;
  const app = await _electron.launch({ args: [path.join(root, 'apps/desktop/start.cjs'), '--state', instance.state, '--user-data-dir=' + profile], env: all, chromiumSandbox: true, timeout: 20000 });
  instance.beforeStop(() => closeApp(app)); // before the folder goes: hooks run in registration order
  const page = await app.firstWindow();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const shot = async (name) => { await page.waitForTimeout(400); const png = await page.screenshot({ type: 'png' }); if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT ' + name + ' ' + png.toString('base64')); };
  return { app, page, errors, shot, home, wiz: page.locator('[data-slot="setup-wizard"]') };
}

// The page's own clock goes on second by second, so the 10 s refresh comes without waiting for it; the daemon's clock is real.
const later = async (page, seconds) => { for (let i = 0; i < seconds; i++) { await page.clock.runFor(1000); await page.waitForTimeout(40); } };
const reads = async (count, more, what) => { for (let i = 0; i < 100; i++) { if (await count() >= more) return; await wait(100); } assert.fail(what); };

describe('/next setup wizard on a real daemon', { concurrency: 2 }, () => {
// BL5, threat model rows 17 and 31: the wizard reads /setup every 10 s while a check fails and stops once all pass. Claude's
// own sign-in runs on the daemon: the page learns only that a sign-in page exists, a refresh keeps the code being typed, an
// end without a login says so with Retry, and the credentials file showing up is seen within a refresh and never read.
test('/next wizard on a real daemon: Claude signs in through its own CLI, the 10 s refresh keeps what is typed, and the refresh stops once setup is done', { skip: process.platform === 'win32', timeout: 180000 }, async (t) => {
  const instance = await wizardDaemon(t);
  const opened = path.join(instance.directory, 'opened.txt'), browser = path.join(instance.directory, 'browser');
  await writeFile(browser, '#!/bin/sh\nprintf "%s\\n" "$1" >> ' + opened + '\n', { mode: 0o755 });
  const { app, page, errors, shot, wiz } = await launchNext(t, instance, { first: true, env: { P9_OPEN_URL: browser } });
  // Count the window's /setup reads in main.
  await app.evaluate(({ ipcMain }) => {
    const handler = ipcMain._invokeHandlers.get('p9:chat');
    globalThis.setupChecks = 0;
    ipcMain._invokeHandlers.set('p9:chat', (event, action, ...rest) => { if (action === 'setup') globalThis.setupChecks++; return handler(event, action, ...rest); });
  });
  const checks = () => app.evaluate(() => globalThis.setupChecks);
  await wiz.waitFor({ timeout: 30000 }); // it opens itself on the first start only, and that is marked just before
  await page.evaluate(() => localStorage.removeItem('p9-walked')); // so the reload is a first start again
  await page.clock.install(); await page.reload(); // now the wizard's timer is on the page's clock
  await wiz.waitFor({ timeout: 30000 });
  // The wizard opens on its first step and moves on once the setup read answers; read the step after that.
  await wiz.and(page.locator('[data-step="pick"], [data-step="agents"]')).waitFor({ timeout: 15000 });
  if (await wiz.getAttribute('data-step') === 'pick') {
    await wiz.getByRole('button', { name: 'Pick Claude' }).click();
    await wiz.getByRole('button', { name: 'Continue', exact: true }).click();
  }
  await wiz.and(page.locator('[data-step="agents"]')).waitFor({ timeout: 15000 });
  const claude = wiz.locator('[data-agent="claude"]');
  await claude.getByRole('button', { name: 'Sign in to Claude' }).click();
  await claude.getByText('Waiting for the browser…').waitFor({ timeout: 15000 });
  const box = claude.getByLabel('Sign-in code');
  await box.fill('abc 123');
  const typed = await checks();
  await later(page, 11);
  await reads(checks, typed + 1, 'a refresh came while the code was typed');
  await page.waitForTimeout(500); // its answer is drawn
  assert.equal(await box.inputValue(), 'abc 123', 'a 10 s refresh keeps what is typed');
  await claude.getByRole('button', { name: 'Send', exact: true }).click();
  let sent = '';
  for (let i = 0; i < 100 && !sent; i++) { sent = await readFile(path.join(instance.workspace, 'fake-login-code'), 'utf8').catch(() => ''); if (!sent) await wait(100); }
  assert.equal(sent, '"abc 123"\n');
  await page.waitForFunction(() => document.querySelector('[aria-label="Sign-in code"]')?.value === '', null, { timeout: 5000 });
  // The sign-in page through the fixed opener: the page holds no URL, only that there is one.
  await claude.getByRole('button', { name: "Browser didn't open?" }).click();
  let line = '';
  for (let i = 0; i < 100 && !line; i++) { line = (await readFile(opened, 'utf8').catch(() => '')).trim(); if (!line) await wait(100); }
  assert.equal(line, 'https://claude.com/cai/oauth/authorize?fake=1');
  assert.ok(!(await page.content()).includes('oauth'), 'the page never holds the URL');
  await shot('next-bl5-signing-in');
  // "done" ends the fake CLI with no credentials file: the cause, and Retry in place of Sign in.
  await box.fill('done');
  await claude.getByRole('button', { name: 'Send', exact: true }).click();
  for (let i = 0; i < 60; i++) { const s = await call(instance, '/setup/login'); if (s.claude && !s.claude.running && s.claude.exit !== null) break; await wait(500); }
  await later(page, 11);
  await claude.getByText('Claude sign-in ended without signing in. Retry starts it again; finish in the browser before closing it.').waitFor({ timeout: 12000 });
  await claude.getByRole('button', { name: 'Retry the Claude sign-in' }).waitFor();
  // About one read per 10 s while the check fails.
  const before = await checks();
  await later(page, 25);
  await page.waitForTimeout(500);
  const failing = (await checks()) - before;
  assert.ok(failing >= 1 && failing <= 3, 'about one check per 10 s while sign-in is missing, got ' + failing + ' in 25 s');
  // The credentials file appears: shown within a refresh, never read; then the refresh stops.
  const marker = 'P9-CREDENTIAL-MARKER-' + Date.now();
  await mkdir(path.join(instance.directory, '.claude'), { recursive: true });
  await writeFile(path.join(instance.directory, '.claude', '.credentials.json'), JSON.stringify({ token: marker }));
  await later(page, 11);
  await claude.getByText('✓ Signed in').waitFor({ timeout: 12000 });
  assert.ok(!(await page.content()).includes(marker));
  assert.equal(await wiz.getByRole('button', { name: 'Next', exact: true }).isEnabled(), true);
  await shot('next-bl5-signed-in');
  const done = await checks();
  await later(page, 22);
  await page.waitForTimeout(500);
  assert.equal((await checks()) - done, 0, 'no checks once setup is done');
  assert.equal(await wiz.count(), 1, 'the wizard is still open');
  await page.keyboard.press('Escape');
  await wiz.waitFor({ state: 'detached', timeout: 5000 });
  await page.locator('[data-slot="bell"]').click();
  await page.waitForTimeout(500);
  assert.equal(await page.locator('[data-slot="center-setup"]').count(), 0, 'setup done: the Set up row left the bell');
  assert.deepEqual(errors, []);
});

// CAT-1e: the wizard's agents come from the daemon's agents list. A first read that fails (a daemon still starting) leaves
// the pick empty, and the refresh reads them again, also on a computer whose setup is done, so the rows come without
// reopening the wizard; an older daemon's answer, with no short names, shows the full names.
test('/next wizard on a real daemon: a done setup reads the agents again after failed reads, and an older answer shows full names', { skip: process.platform === 'win32', timeout: 120000 }, async (t) => {
  const instance = await wizardDaemon(t);
  await signedIn(instance);
  const { app, page, errors, shot, wiz } = await launchNext(t, instance);
  await app.evaluate(({ ipcMain }) => {
    const handler = ipcMain._invokeHandlers.get('p9:chat');
    globalThis.agentReads = 0;
    const old = (r) => ({ ...r, body: { agents: r.body.agents.map(({ id, name, modes }) => ({ id, name, modes })) } });
    ipcMain._invokeHandlers.set('p9:chat', async (event, action, ...rest) => action !== 'agents' ? handler(event, action, ...rest)
      : (globalThis.agentReads++, !globalThis.agentsUp) ? { status: 503, body: { error: 'daemon-unavailable' } } : old(await handler(event, action, ...rest)));
  });
  await page.getByRole('button', { name: 'Settings', exact: true }).first().waitFor({ timeout: 30000 });
  await page.clock.install(); // before the wizard opens, so its timer is on this clock
  await page.getByRole('button', { name: 'Settings', exact: true }).first().click();
  await page.getByRole('button', { name: 'Setup', exact: true }).click();
  await wiz.waitFor({ timeout: 10000 });
  await page.waitForTimeout(1500); // the opening reads have failed
  const failed = await app.evaluate(() => globalThis.agentReads);
  assert.ok(failed >= 1);
  await app.evaluate(() => { globalThis.agentsUp = true; });
  await later(page, 12); // one 10 s refresh
  await reads(() => app.evaluate(() => globalThis.agentReads), failed + 1, 'the refresh read the agents again');
  for (let i = 0; i < 4 && await wiz.getAttribute('data-step') !== 'pick'; i++) {
    const step = await wiz.getAttribute('data-step');
    await wiz.getByRole('button', { name: /^(Set up this computer|Next|Continue)$/ }).last().click();
    await page.waitForFunction((was) => document.querySelector('[data-slot="setup-wizard"]')?.dataset.step !== was, step, { timeout: 10000 });
  }
  assert.equal(await wiz.locator('h2').innerText(), 'Claude Code, Codex, Antigravity or several?', 'full names: the answer has no short ones');
  await wiz.getByText('Claude Code', { exact: true }).first().waitFor({ timeout: 2000 });
  assert.equal(await wiz.getByText('undefined').count(), 0, 'no field reads undefined');
  assert.ok(await app.evaluate(() => globalThis.agentReads) >= 2);
  await shot('next-cat1e-pick');
  assert.deepEqual(errors, []);
});
});
