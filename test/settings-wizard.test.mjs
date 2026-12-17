// settings-wizard: split from test/settings.test.mjs (O120), by area — the Settings dialog's wizard surfaces.
// Same helpers, same fixtures, every test moved verbatim: none dropped, none weakened.
import test from 'node:test';
import assert from 'node:assert/strict';
import { chmod, mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, utimes, writeFile } from 'node:fs/promises';
import { deflateSync, crc32 } from 'node:zlib';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { _electron } from '@playwright/test';
import { daemon, http, authenticated, root, versionSeen, openFiles, welcomeFromBell, welcomeRow } from './helpers.mjs';
import { REPO } from '../apps/server/anymouse.mjs';
import { AZURE, FIXTURE, OTHERS } from './azure-fixture.mjs';
const look = (on, roles = {}) => ({ on, size: 48, claude: null, codex: null, system: null, top: null, pane: null, ...roles });
const PETS = { chat: look(true), dev: look(false), mission: look(false) };
const SKIPPER = { system: 'skipper' }, DEFAULT_PETS = { chat: look(false, SKIPPER), dev: look(false, SKIPPER), mission: look(false, SKIPPER) };
const DOCS_URL = 'https://github.com/' + REPO + '/blob/main/docs/guide.md'; // main.mjs loads only inside Electron
const RELEASES_URL = 'https://github.com/' + REPO + '/releases/latest';
const PETDEX_URL = 'https://petdex.dev';
// 0.1.8: Mode, Model and Effort are pills in the message bar (controller.mjs pillMenu); each opens a menu of menuitemradio choices.
// pillValue reads a pill's value from its aria-label; pillItems lists a menu (the checked ones marked); choose picks (no submenus).
const pillOf = (pane, kind) => pane.locator(`[data-pill="${kind}"]`);
const pillValue = async (pane, kind) => (await pillOf(pane, kind).getAttribute('aria-label')).replace(kind + ': ', '');
const menuItem = (page, label) => page.locator('#pillMenu .item').filter({ has: page.locator(`.truncate:text-is("${label}")`) });
const pillItems = async (page, pane, kind) => { await pillOf(pane, kind).click(); await page.locator('#pillMenu:not([hidden])').waitFor(); const items = await page.locator('#pillMenu .item').evaluateAll((l) => l.map((b) => b.firstElementChild.textContent + (b.getAttribute('aria-checked') === 'true' ? ' ✓' : ''))); await page.keyboard.press('Escape'); return items; };
const choose = async (page, pane, kind, ...labels) => { await pillOf(pane, kind).click(); for (const label of labels) await menuItem(page, label).click(); };
const fake = path.join(root, 'test/fake-acp-agent.mjs');
const call = (instance, route, method = 'GET', body) => http({ socketPath: path.join(instance.state, 'daemon.sock'), route, method,
  headers: { ...authenticated(instance.credentials), ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
  body: body === undefined ? undefined : JSON.stringify(body) }).then((result) => JSON.parse(result.text));


test('Setup wizard UI: every screen in order, sign-in through the fake CLI, starter files, skip into the Notification Center until done (threat model rows 17, 31)', { timeout: 180000 }, async (t) => {
  const instance = await daemon(t, undefined, false, async () => ({ args: ['--acp-override', fake] }));
  const home = await mkdtemp(path.join(os.tmpdir(), 'p9-welcome-')), profile = path.join(home, 'profile');
  const opened = path.join(home, 'opened.txt'), browser = path.join(home, 'browser');
  await writeFile(browser, '#!/bin/sh\nprintf "%s\\n" "$1" >> ' + opened + '\n');
  await chmod(browser, 0o755);
  // The usage ping's address, as a release build carries it; nothing listens there, so the startup send just fails.
  await mkdir(path.join(home, 'resources', 'ping'), { recursive: true }); await writeFile(path.join(home, 'resources', 'ping', 'url'), 'https://127.0.0.1:9/\n');
  const env = { ...process.env, P9_OPEN_URL: browser, P9_PING_RESOURCES: path.join(home, 'resources') }; delete env.ELECTRON_RUN_AS_NODE;
  const pinged = () => readFile(path.join(profile, 'p9-ping.json'), 'utf8').then(JSON.parse, () => null);
  const launch = async () => {
    const app = await _electron.launch({ args: [path.join(root, 'apps/desktop/start.cjs'), '--state', instance.state, '--user-data-dir=' + profile], env, chromiumSandbox: true, timeout: 20000 });
    const proc = app.process();
    t.after(async () => { await Promise.race([app.close(), new Promise((resolve) => setTimeout(resolve, 15000))]); proc.kill(); });
    const page = await app.firstWindow();
    await page.locator('#rChat').waitFor();
    return { app, page };
  };
  const until = async (check, what) => {
    for (let i = 0; i < 100; i++) { const value = await check(); if (value) return value; await new Promise((r) => setTimeout(r, 100)); }
    throw new Error('timed out: ' + what);
  };
  const ev = process.env.P9_EVIDENCE, shot = async (name) => { if (ev) { await page.waitForTimeout(600); await page.screenshot({ path: path.join(ev, name) }); } };
  const credentials = path.join(instance.directory, '.claude', '.credentials.json'), marker = 'P9-CREDENTIAL-MARKER-' + Date.now();
  const setup = () => call(instance, '/setup');
  let s = await setup();
  assert.deepEqual(Object.keys(s).sort(), ['agentsFile', 'agy', 'agyCli', 'claude', 'claudeCli', 'codex', 'codexCli', 'conflict', 'creates', 'dependencies', 'found', 'proposed', 'registryFile', 'settings', 'settingsError', 'settingsFile',
    'settingsInvalid', 'settingsPresent', 'tmux', 'workspace', 'workspaceEmpty', 'writable']);
  assert.deepEqual([s.settings, s.settingsPresent, s.claude, s.codex, s.writable], [false, false, false, false, true]);
  // Off Linux there is no Terminal screen and tmux counts as done; tmux missing here leaves that one check open.
  // Item 15: step 3 asks Claude, Codex or both; the card opens there unless a CLI is on PATH already.
  const total = s.tmux === null ? 7 : 8, first = s.claudeCli || s.codexCli || s.agyCli ? [4, 'Sign in to an agent'] : [3, 'Claude, Codex, AGY or several?'], rows = s.tmux === null ? 2 : 3, settingsFile = s.settingsFile;

  let { app, page } = await launch();
  const card = () => welcomeRow(page), body = () => page.locator('#welBody').innerText();
  const at = (n, title) => page.waitForFunction(([n, title, total]) => document.querySelector('#welDlg').open
    && document.querySelector('#welStep').textContent === 'Step ' + n + ' of ' + total && document.querySelector('#welT').textContent === title, [n, title, total]);
  const next = () => page.click('#welFoot [data-act="next"]');
  // The pick step: Claude unless something is picked already, Install, then the same button is Next.
  const pickThrough = async () => {
    await at(3, 'Claude, Codex, AGY or several?');
    if (await page.locator('#welFoot [data-act="install"]').isDisabled()) await page.click('#welBody [data-act="choose:claude"]');
    if (await page.locator('#welFoot [data-act="install"]').innerText() === 'Install') {
      await page.click('#welFoot [data-act="install"]'); await page.locator('#welBody [data-installed]').waitFor({ timeout: 10000 });
    }
    await page.click('#welFoot [data-act="install"]'); await at(4, 'Sign in to an agent');
  };
  // The Set up row waits in the Notification Center; it opens the wizard at the first step not done; Back walks to the start.
  await page.locator('#rBell').click();
  await card().waitFor({ timeout: 10000 });
  assert.match(await card().innerText(), new RegExp('Set up · ' + (rows - 1 - (s.tmux === false ? 1 : 0)) + ' of ' + rows + ' done[\\s\\S]*agent sign-in$'));
  await shot('setup-card.png');
  await card().click();
  await at(...first);
  if (first[0] === 4) { assert.ok(await page.locator('#welFoot [data-act="next"]').isDisabled(), 'no agent signed in: Next waits'); await page.click('[data-act="back"]'); }
  await at(3, 'Claude, Codex, AGY or several?');
  // Review 670 #2: AGY does not come with P9; picked while agy is missing, the step says to install it first.
  await page.click('#welBody [data-act="choose:agy"]');
  await page.waitForFunction((want) => !!document.querySelector('#welBody [data-external-missing]') === want, !s.agyCli);
  await page.click('#welBody [data-act="choose:agy"]');
  await page.waitForFunction(() => !document.querySelector('#welBody [data-external-missing]'));
  await page.click('[data-act="back"]'); await at(2, 'Your workspace');
  assert.equal(await page.locator('#welWs').textContent(), s.workspace);
  assert.match(await body(), /P9 can write here/);
  await shot('wizard-1-workspace.png');
  // Attempt 2, item 8: card 2 says what the folder is for, and nothing about starter files.
  assert.match(await body(), /This is your main working folder while you use P9\. You can change it any time in Settings\. If you have no workspace or project folder you prefer, P9 makes one for you\. Changing it restarts P9's background service/);
  assert.doesNotMatch(await body(), /starter/i);
  const wizShot = async (name) => { await page.waitForTimeout(400); const png = await page.locator('#welDlg').screenshot({ type: 'png' }); if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT ' + name + ' ' + png.toString('base64')); };
  const wizLight = async (name) => { const was = await page.evaluate(() => { const h = document.documentElement, was = h.dataset.theme; h.classList.remove('dark'); h.dataset.theme = 'daylight'; return was; });
    await wizShot(name); await page.evaluate((was) => { const h = document.documentElement; h.classList.add('dark'); if (was === undefined) delete h.dataset.theme; else h.dataset.theme = was; }, was); };
  await wizShot('wizard-card2-dark'); await wizLight('wizard-card2-light');
  await page.click('[data-act="back"]'); await at(1, 'Welcome to Event Horizon');
  await shot('wizard-0-welcome.png');
  await next(); await at(2, 'Your workspace'); await next(); await pickThrough();
  assert.ok(await page.locator('#welFoot [data-act="next"]').isDisabled(), 'no agent signed in: Next waits');

  // Sign-in: the fake CLI prints a claude.com URL and a paste prompt. The page learns only that a URL exists.
  await page.click('[data-act="start:claude"]');
  await page.locator('[data-act="open:claude"]').waitFor({ timeout: 10000 });
  await page.fill('#welCode', 'abc 123');
  await page.waitForTimeout(10500);
  assert.equal(await page.locator('#welCode').inputValue(), 'abc 123', 'a 10 s refresh keeps what is typed');
  await shot('wizard-2-signing-in.png');
  await page.click('[data-act="code:claude"]');
  assert.equal(await until(() => readFile(path.join(instance.workspace, 'fake-login-code'), 'utf8').catch(() => ''), 'the code'), '"abc 123"\n');
  await page.waitForFunction(() => document.querySelector('#welCode')?.value === '', null, { timeout: 5000 }); // sent: the box empties
  // O71: the owner is in the code box when "Browser didn't open?" redraws the step with its note. Before, the note went
  // above the box and the position-matched redraw replaced the box, so what was typed next was lost and Send sent ''
  // (CI: the sign-in never ended, the daemon still running). The click is made from the page so focus stays in the box.
  await page.focus('#welCode');
  await page.evaluate(() => document.querySelector('[data-act="open:claude"]').click());
  assert.equal((await until(() => readFile(opened, 'utf8').catch(() => ''), 'the open')).trim(), 'https://claude.com/cai/oauth/authorize?fake=1');
  await page.locator('#welBody', { hasText: 'Opened the sign-in page in your browser' }).waitFor({ timeout: 10000 });
  await page.keyboard.insertText('done');
  assert.deepEqual(await page.evaluate(() => [document.activeElement?.id, document.querySelector('#welCode').value]), ['welCode', 'done'], 'the code box kept focus and what was typed through the redraw');
  assert.ok(!(await page.content()).includes('oauth'), 'the page never holds the URL');
  // "done" ends the fake CLI without a credentials file: the cause, and Retry in place of Sign in.
  // O187: the window polls the sign-in record every 10 s (BL5) with one immediate refresh after a code send, so a
  // 10 s wait from the click can expire before the Retry state shows — the source-supported hypothesis for two CI
  // timeouts (the unforced order was never observed locally). The fake's login-exit-slow gate is a timed slow-exit
  // stress case for that shape, not a proof of the CI causal order, and the waits follow the real state: the
  // daemon's own login record first (the CLI really ended), then a UI watchdog for the window to catch up — not a
  // longer timeout from the click.
  // O71: the two later CI sightings (the CLI still running 30 s after 'done') had another cause, shown red above: the
  // open's note redraw replaced the code box, so 'done' was never sent.
  await writeFile(path.join(instance.workspace, 'login-exit-slow'), '');
  await page.click('[data-act="code:claude"]');
  for (let i = 0; i < 60; i++) { const s = await call(instance, '/setup/login'); if (s.claude && !s.claude.running && s.claude.exit !== null) break; await new Promise((r) => setTimeout(r, 500)); }
  const ended = await call(instance, '/setup/login');
  assert.ok(ended.claude && !ended.claude.running && ended.claude.exit !== null, 'the daemon recorded the sign-in end: ' + JSON.stringify(ended));
  await page.locator('[data-act="start:claude"]', { hasText: 'Retry' }).waitFor({ timeout: 12000 }); // a UI watchdog: one 10 s poll (BL5) plus slack, subject to scheduling and IPC delay, not a guarantee
  assert.match(await body(), /Claude sign-in ended without signing in/);
  await shot('wizard-2-ended.png');
  // The credentials file appears: shown within a refresh, never read.
  await mkdir(path.dirname(credentials), { recursive: true }); await writeFile(credentials, JSON.stringify({ token: marker }));
  await page.locator('#welBody .ok', { hasText: 'Signed in' }).waitFor({ timeout: 12000 }); // the 10 s poll (BL5)
  assert.ok(!(await page.content()).includes(marker));
  assert.ok(await page.locator('#welFoot [data-act="next"]').isEnabled());
  await shot('wizard-2-agents.png');

  await next();
  if (s.tmux !== null) {
    // Item 15: something only an admin can install (the SSH client on a machine without it) turns this step into the admin screen.
    const admin = s.dependencies.filter((x) => x.admin).map((x) => x.id);
    await at(5, admin.length ? 'Admin password required' : 'Terminal');
    if (admin.length) assert.deepEqual(await page.locator('#welBody [data-admin]').evaluateAll((all) => all.map((x) => x.dataset.admin)), admin);
    else assert.match(await body(), s.tmux ? /✓ Found/ : /tmux is not installed/);
    await shot('wizard-4-terminal.png');
    await next();
  }
  await at(total - 2, 'You');
  await page.fill('#welName', 'Ada');
  await page.waitForTimeout(10500); // across one 10 s poll (BL5)
  assert.equal(await page.locator('#welName').inputValue(), 'Ada');
  await page.locator('#welName').press('Tab');
  await until(() => page.evaluate(() => window.p9.getSettings().then((x) => x.name === 'Ada')), 'the name saved');
  // Issue #4 item 4, option C: petdex.dev, opened only through the fixed-address opener.
  await page.click('#welPetdex');
  await until(async () => (await readFile(opened, 'utf8')).includes(PETDEX_URL), 'petdex opened');
  // The usage ping: asked here, off until ticked; ticking saves a random ID (SECURITY.md § Usage ping).
  assert.equal(await page.locator('#welPing').isChecked(), false, 'off unless ticked');
  assert.deepEqual(await until(pinged, 'the ask saved'), { on: false }, 'asked: saved as No until ticked, so What\'s new never asks again');
  await page.check('#welPing');
  const yes = await until(async () => { const p = await pinged(); return p?.on && p; }, 'the ping switched on');
  assert.match(yes.id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.equal(await page.locator('#welPing').isChecked(), true, 'still ticked after the redraw');
  await shot('wizard-5-you.png');
  await next(); await at(total - 1, s.tmux === false ? 'Almost there' : 'You are set');
  await shot('wizard-6-done.png');
  // Attempt 2, item 8: no Mission Control check (Mission has no starter files); Mission Control is the last step.
  assert.doesNotMatch(await body(), /Mission/, 'no Mission Control row');
  await next(); await at(total, 'Mission Control');
  assert.equal(await page.locator('#welFoot [data-act="close"]').count(), 1, 'the last step: Close, not Skip');
  // Fresh-install finding 1: Mission starts empty and is built there. Open Mission Control is the main button, nothing is required, and an
  // older setup's files sit folded under "I already have Mission files", every path optional and empty (nothing found here).
  assert.match(await body(), /Last, build Mission Control: your control room for scripts, live numbers, logs, notes and links\. It starts empty\. Open Mission Control takes you to its own wizard/);
  assert.equal(await page.locator('#welFoot [data-act="mission-open"]').getAttribute('data-variant'), 'default', 'Open Mission Control is the main button');
  await wizShot('wizard-last-mission-dark'); await wizLight('wizard-last-mission-light');
  assert.equal(await page.locator('#welBody [data-have]').evaluate((d) => d.open), false, 'folded away at first');
  assert.equal(await page.locator('#welBody [data-act="starter"]').count(), 0, 'no button that makes files');
  await page.waitForTimeout(400);
  const step5 = async (name) => { const png = await page.locator('#welDlg').screenshot({ type: 'png' }); if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT ' + name + ' ' + png.toString('base64')); };
  await step5('wizard-mission-dark');
  await page.click('#welBody [data-have] > summary');
  assert.match(await page.locator('#welBody [data-have]').innerText(), /Main project folder \(optional\)[\s\S]*Buttons, apps and pages file \(optional\)[\s\S]*Folder of items waiting on you \(optional\)/);
  assert.deepEqual((await page.locator('#welBody [data-path]').evaluateAll((all) => all.map((box) => box.value))).slice(0, 3), ['', '', ''], 'no starter names filled in');
  assert.equal(await page.locator('#welBody [data-act="starter"]').count(), 0, 'Use these files waits for a path');
  // The path rows share one label column and one box column, as in Settings: every box at the same x and width.
  const wizEdges = await page.locator('#welBody [data-path]').evaluateAll((all) => all.map((box) => { const r = box.getBoundingClientRect(); return [Math.round(r.left), Math.round(r.width)]; }));
  assert.equal(wizEdges.length, 4);
  assert.deepEqual(wizEdges, wizEdges.map(() => wizEdges[0]), 'aligned wizard boxes');
  await page.waitForTimeout(10500); // across one 10 s poll (BL5): the section stays open
  assert.equal(await page.locator('#welBody [data-have]').evaluate((d) => d.open), true, 'still open after a refresh');
  await step5('wizard-mission-open-dark');
  // Daylight as the theme picker sets it (the picker sits behind the wizard).
  const theme = await page.evaluate(() => { const h = document.documentElement, was = h.dataset.theme; h.classList.remove('dark'); h.dataset.theme = 'daylight'; return was; });
  await step5('wizard-mission-open-light');
  await page.click('#welBody [data-have] > summary');
  await step5('wizard-mission-light');
  await page.evaluate((was) => { const h = document.documentElement; h.classList.add('dark'); if (was === undefined) delete h.dataset.theme; else h.dataset.theme = was; }, theme);
  // The desktop passes scripts_root through to the daemon like the other four paths (it was refused as request-refused).
  const checked = await page.evaluate(async (folder) => {
    const r = await window.p9.chat('setup', { ...(await window.p9.chat('setup', {})).body.proposed, scripts_root: folder });
    return [r.status, r.body?.pathsInvalid ?? false, r.body?.proposed?.scripts_root];
  }, instance.workspace);
  assert.deepEqual(checked, [200, false, instance.workspace], 'scripts_root checked');
  await page.click('#welBody [data-have] > summary');
  await page.click('[data-act="docs"]');
  await until(async () => (await readFile(opened, 'utf8')).includes('docs/guide.md#buttons-apps-and-pages'), 'the guide opened');
  // Typing one path offers Use these files; clearing it takes the button away again.
  await page.fill('#welBody [data-path="waiting"]', 'needs-you');
  await page.locator('#welBody [data-path="waiting"]').dispatchEvent('change');
  await page.locator('#welBody [data-act="starter"]', { hasText: 'Use these files' }).waitFor({ timeout: 10000 });
  await page.fill('#welBody [data-path="waiting"]', '');
  await page.locator('#welBody [data-path="waiting"]').dispatchEvent('change');
  await page.locator('#welBody [data-act="starter"]').waitFor({ state: 'detached', timeout: 10000 });
  for (const name of ['AGENTS.md', 'mission', 'needs-you', '_ideas']) await assert.rejects(stat(path.join(instance.workspace, name)), name);
  await page.click('[data-act="back"]'); await at(total - 1, s.tmux === false ? 'Almost there' : 'You are set');
  if (s.tmux !== false) await page.waitForFunction(() => document.querySelector('#rBell').dataset.items === '0', null, { timeout: 5000 }); // every check passes: no Set up row
  await page.click('[data-act="tour"]');
  await page.locator('#walk').waitFor({ timeout: 5000 });
  assert.equal(await page.locator('#welDlg').evaluate((d) => d.open), false);
  await page.keyboard.press('Escape');

  // Fresh-install finding 1: after the wizard, Mission opens at its onboarding card, with no error.
  await page.evaluate(() => document.querySelector('#welDlg')?.close());
  await page.click('#rMission');
  await page.locator('#fMission [data-onboard] [data-template="blank"]').waitFor({ timeout: 15000 });
  assert.doesNotMatch(await page.locator('#fMission').innerText(), /is required|could not be read|not found|error/i);
  // Fresh-install finding 2: P9 wrote its own settings file and no ICM files; none of the ICM widgets draw.
  assert.equal(await readFile(settingsFile, 'utf8'), '{}\n');
  for (const name of ['AGENTS.md', 'mission', 'needs-you', '_ideas']) await assert.rejects(stat(path.join(instance.workspace, name)), name);
  assert.equal(await page.locator('#fMission .needs').isVisible(), false, 'no Waiting on you');
  assert.deepEqual(await page.locator('#fMission [data-panel]').evaluateAll((all) => all.filter((p) => p.checkVisibility()).map((p) => p.dataset.panel)), [], 'no ICM panels');
  await page.waitForTimeout(400);
  const mission = await page.screenshot({ type: 'png' });
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT mission-after-next ' + mission.toString('base64'));
  await page.click('#rChat').catch(() => {});

  // Signed out again. Skip in the wizard: the Set up row stays in the Notification Center, also after a restart.
  await rm(credentials);
  await app.close();
  ({ app, page } = await launch());
  await page.locator('#rBell').click();
  await card().waitFor({ timeout: 10000 });
  assert.match(await card().innerText(), new RegExp('Set up · ' + (rows - 1 - (s.tmux === false ? 1 : 0)) + ' of ' + rows + ' done'));
  await card().click();
  await at(4, 'Sign in to an agent');
  await page.click('#welFoot [data-act="skip"]');
  await page.locator('#welDlg').waitFor({ state: 'hidden' });
  const centerRow = card;
  await page.keyboard.press('Control+Shift+N');
  await centerRow().waitFor();
  await shot('setup-in-center.png');
  await centerRow().click();
  await at(4, 'Sign in to an agent');
  await page.keyboard.press('Escape');
  await app.close();
  ({ app, page } = await launch());
  await page.keyboard.press('Control+Shift+N');
  await centerRow().waitFor({ timeout: 10000 });
  await page.click('#mdlX');
  // Settings → Setup opens it at the same step; signed in meanwhile, the notification goes.
  await page.click('#setBtn');
  assert.equal(await page.locator('#setWel').innerText(), 'Setup');
  await shot('settings-setup.png');
  await page.click('#setWel');
  await at(4, 'Sign in to an agent');
  await writeFile(credentials, JSON.stringify({ token: marker }));
  await page.locator('#welBody .ok', { hasText: 'Signed in' }).waitFor({ timeout: 12000 }); // the 10 s poll (BL5)
  await page.keyboard.press('Escape');
  if (s.tmux !== false) {
    await page.keyboard.press('Control+Shift+N');
    await page.locator('#mdlBody').waitFor();
    await page.waitForTimeout(500);
    assert.equal(await centerRow().count(), 0, 'done: gone from the Notification Center');
    await page.click('#mdlX');
  }
  // "Turn Mission off for now" stays on the Mission Control screen.
  await page.click('#setBtn'); await page.click('#setWel');
  await at(s.tmux === false ? 5 : 1, s.tmux === false ? 'Terminal' : 'Welcome to Event Horizon');
  if (s.tmux !== false) { await next(); await next(); await pickThrough(); }
  for (let i = 0; i < 4 && await page.locator('#welT').textContent() !== 'Mission Control'; i++) { await next(); await page.waitForTimeout(300); }
  await at(total, 'Mission Control');
  // Its button opens Mission's onboarding card.
  await page.click('[data-act="mission-open"]');
  await page.locator('#fMission [data-onboard] [data-template="blank"]').waitFor({ timeout: 15000 });
  assert.equal(await page.locator('#welDlg').evaluate((d) => d.open), false);
  await page.click('#setBtn'); await page.click('#setWel');
  await at(s.tmux === false ? 5 : 1, s.tmux === false ? 'Terminal' : 'Welcome to Event Horizon');
  if (s.tmux !== false) { await next(); await next(); await pickThrough(); }
  for (let i = 0; i < 4 && await page.locator('#welT').textContent() !== 'Mission Control'; i++) { await next(); await page.waitForTimeout(300); }
  await at(total, 'Mission Control');
  await page.click('[data-act="mission-off"]');
  await page.waitForFunction(() => document.querySelector('[data-focus-btn="mission"]').hidden && !document.querySelector('#welDlg').open);
  // Ctrl K offers no Mission command while Mission is off.
  await page.keyboard.press('Control+k'); await page.fill('#palIn', 'mission');
  const missionCmds = await page.locator('#palList li[data-i]').allTextContents(); await page.keyboard.press('Escape');
  assert.deepEqual(missionCmds, [], 'Ctrl K offers no Mission command while Mission is off');
  console.log('PASS setup wizard UI: card count, resume at the first step not done, sign-in code and open, ended shows Retry, starter files, name and petdex, tour, skip to the Notification Center across a restart, gone when done, Mission off');
});

test('Setup wizard UI: starter settings on a folder with its own layout show the found paths, editable, and Use these repoints (threat model row 38)', { skip: process.platform === 'win32', timeout: 120000 }, async (t) => {
  const hub = 'work/workspace-hub';
  const instance = await daemon(t, undefined, false, async ({ directory, workspace }) => {
    const file = path.join(directory, '.config', 'p9', 'settings.json');
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, JSON.stringify({ primary: 'AGENTS.md', registry: 'mission/registry.json', waiting: 'needs-you' }));
    await mkdir(path.join(directory, '.claude'), { recursive: true });
    await writeFile(path.join(directory, '.claude', '.credentials.json'), '{}'); // agent sign-in done: the card opens at Mission Control
    await mkdir(path.join(workspace, hub), { recursive: true });
    await writeFile(path.join(workspace, hub, 'registry.json'), '{"scripts":[],"apps":[],"pages":[]}');
    await writeFile(path.join(workspace, 'AGENTS.md'), '# Top\n');
    await mkdir(path.join(workspace, 'work/_owner'));
    await writeFile(path.join(workspace, 'work/_owner/AGENTS.md'), '# Waiting on me\n');
    return { args: ['--acp-override', fake] };
  });
  const profile = path.join(await mkdtemp(path.join(os.tmpdir(), 'p9-conflict-')), 'profile');
  const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE;
  const app = await _electron.launch({ args: [path.join(root, 'apps/desktop/start.cjs'), '--state', instance.state, '--user-data-dir=' + profile], env, chromiumSandbox: true, timeout: 20000 });
  const proc = app.process();
  t.after(async () => { await Promise.race([app.close(), new Promise((resolve) => setTimeout(resolve, 15000))]); proc.kill(); });
  const page = await app.firstWindow();
  await page.locator('#rChat').waitFor();
  await welcomeFromBell(page, { timeout: 10000 });
  await page.locator('#welDlg[open]').waitFor({ timeout: 10000 });
  await page.locator('#welBody [data-conflict]').waitFor({ timeout: 10000 });
  assert.deepEqual(await page.locator('#welBody [data-path]').evaluateAll((inputs) => inputs.map((input) => input.value)),
    ['AGENTS.md', hub + '/registry.json', 'work/_owner', '']);
  await page.waitForTimeout(400);
  const png = await page.screenshot({ type: 'png' });
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT conflict-card ' + png.toString('base64'));
  await page.click('[data-act="starter"]');
  await page.locator('#welBody .ok', { hasText: 'Created:' }).waitFor({ timeout: 10000 });
  const saved = JSON.parse(await readFile(path.join(instance.directory, '.config', 'p9', 'settings.json'), 'utf8'));
  assert.deepEqual(saved, { primary: 'AGENTS.md', registry: hub + '/registry.json', waiting: 'work/_owner' });
  assert.deepEqual((await readdir(instance.workspace)).sort(), ['AGENTS.md', 'note.txt', 'work'], 'no mission/ or needs-you/');
  console.log('PASS wizard UI: found paths shown in the conflict state; Use these repointed the settings and made nothing else');
});

test('Setup wizard: polls every 10 s while a check fails and stops once setup is done (BL5)', { skip: process.platform === 'win32', timeout: 180000 }, async (t) => {
  // darwin: no terminal check, so signing in is the only step left.
  const instance = await missionDaemon(t, false, ['--terminal-platform', 'darwin']);
  const profile = path.join(await mkdtemp(path.join(os.tmpdir(), 'p9-poll-')), 'profile');
  const { app, page } = await launchOn(t, instance, profile);
  // Count the renderer's setup checks in main, where every one passes.
  await app.evaluate(({ ipcMain }) => {
    const handler = ipcMain._invokeHandlers.get('p9:chat');
    globalThis.setupChecks = 0;
    ipcMain._invokeHandlers.set('p9:chat', (event, action, ...rest) => { if (action === 'setup') globalThis.setupChecks++; return handler(event, action, ...rest); });
  });
  const checks = () => app.evaluate(() => globalThis.setupChecks);
  await welcomeFromBell(page, { timeout: 10000 });
  await page.locator('#welDlg[open]').waitFor({ timeout: 10000 });
  const before = await checks();
  await page.waitForTimeout(25000);
  const failing = (await checks()) - before;
  assert.ok(failing >= 1 && failing <= 3, 'about one check per 10 s while sign-in is missing, got ' + failing + ' in 25 s');
  await mkdir(path.join(instance.directory, '.claude'), { recursive: true });
  await writeFile(path.join(instance.directory, '.claude', '.credentials.json'), '{}');
  await page.waitForTimeout(12000); // the next check sees it done
  const done = await checks();
  await page.waitForTimeout(22000);
  assert.equal((await checks()) - done, 0, 'no checks once setup is done');
  assert.equal(await page.locator('#welDlg[open]').count(), 1, 'the wizard is still open');
  // The row itself, not the bell's count (another item may come or go meanwhile).
  await page.keyboard.press('Escape');
  await page.locator('#welDlg[open]').waitFor({ state: 'detached', timeout: 5000 });
  await page.click('#rBell');
  await page.locator('#mdlT:text-is("Notification Center")').waitFor({ timeout: 5000 });
  assert.equal(await welcomeRow(page).count(), 0, 'setup done: the Set up row left the bell');
  console.log('PASS wizard poll: ' + failing + ' checks in 25 s while a check fails, none once done');
});

// CAT-1e: the wizard's agents come from GET /agents. A first read that fails (a daemon still starting) leaves the pick step
// empty; the 10 s refresh reads them again, so the rows come without reopening the wizard.
test('Setup wizard: the agents read again on refresh after a failed first read, and an older answer shows full names (CAT-1e)', { skip: process.platform === 'win32', timeout: 120000 }, async (t) => {
  const instance = await missionDaemon(t, false, ['--terminal-platform', 'darwin']);
  const profile = path.join(await mkdtemp(path.join(os.tmpdir(), 'p9-agents-')), 'profile');
  const { app, page } = await launchOn(t, instance, profile);
  await app.evaluate(({ ipcMain }) => {
    const handler = ipcMain._invokeHandlers.get('p9:chat');
    globalThis.agentReads = 0;
    // The second read answers as an older P9 would: no wizard fields.
    const old = (r) => ({ ...r, body: { agents: r.body.agents.map(({ id, name, modes }) => ({ id, name, modes })) } });
    ipcMain._invokeHandlers.set('p9:chat', async (event, action, ...rest) => action !== 'agents' ? handler(event, action, ...rest)
      : (globalThis.agentReads++, !globalThis.agentsUp) ? { status: 503, body: { error: 'daemon-unavailable' } } : old(await handler(event, action, ...rest)));
  });
  await page.reload(); // the first-run tour may have read them already: start the page again behind the stand-in
  await page.locator('#rChat').waitFor();
  await welcomeFromBell(page, { timeout: 10000 });
  await page.locator('#welDlg[open]').waitFor({ timeout: 10000 });
  const body = page.locator('#welBody');
  // The pick step, or sign-in when a CLI is on PATH already: either shows Claude's row once the agents are read, named
  // by its full name when the answer has no short one.
  const claude = body.locator('strong', { hasText: /^Claude Code$/ });
  assert.equal(await claude.count(), 0, 'the failed read shows no agents');
  await app.evaluate(() => { globalThis.agentsUp = true; });
  await claude.first().waitFor({ timeout: 15000 });
  assert.equal(await body.getByText('undefined').count(), 0, 'no field reads undefined');
  assert.ok(await app.evaluate(() => globalThis.agentReads) >= 2);
  console.log('PASS wizard agents: read again on refresh after a failed first read; an older answer shows full names');
});

// CAT-1e review: on a computer whose setup is done, the refresh would stop at once even with the agents unread, so a failed
// first read left the pick step empty for good. The reads fail until released; the step fills without reopening.
test('Setup wizard: a done setup keeps reading the agents until one answers (CAT-1e)', { skip: process.platform === 'win32', timeout: 120000 }, async (t) => {
  const instance = await missionDaemon(t, true, ['--terminal-platform', 'darwin']);
  const profile = path.join(await mkdtemp(path.join(os.tmpdir(), 'p9-agents-done-')), 'profile');
  const { app, page } = await launchOn(t, instance, profile);
  await app.evaluate(({ ipcMain }) => {
    const handler = ipcMain._invokeHandlers.get('p9:chat');
    ipcMain._invokeHandlers.set('p9:chat', (event, action, ...rest) => action === 'agents' && !globalThis.agentsUp ? { status: 503, body: { error: 'daemon-unavailable' } } : handler(event, action, ...rest));
  });
  await page.reload(); await page.locator('#rChat').waitFor();
  await page.click('#setBtn'); await page.click('#setWel');
  await page.locator('#welDlg[open]').waitFor({ timeout: 10000 });
  await page.waitForTimeout(1000); // the opening read and refresh have failed
  await app.evaluate(() => { globalThis.agentsUp = true; });
  await page.waitForTimeout(12000); // one 10 s refresh
  for (let i = 0; i < 4 && await page.locator('#welT').innerText() !== 'Claude, Codex, AGY or several?'; i++) await page.locator('#welFoot [data-act="next"]').click();
  assert.equal(await page.locator('#welT').innerText(), 'Claude, Codex, AGY or several?');
  await page.locator('#welBody').getByText('Claude Code, by Anthropic.').waitFor({ timeout: 2000 });
  console.log('PASS wizard agents: a done setup read them again after the first reads failed');
});

const MISSION_FILES = { primary: 'AGENTS.md', registry: 'mission/registry.json', waiting: 'needs-you' };
const missionDaemon = (t, signedIn, args = []) => daemon(t, undefined, false, async ({ directory, workspace }) => {
  const file = path.join(directory, '.config', 'p9', 'settings.json');
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, JSON.stringify(MISSION_FILES));
  await writeFile(path.join(workspace, 'AGENTS.md'), '# Top\n');
  await mkdir(path.join(workspace, 'mission')); await mkdir(path.join(workspace, 'needs-you')); await mkdir(path.join(workspace, 'inbox'));
  await writeFile(path.join(workspace, 'mission/registry.json'), '{"scripts":[],"apps":[],"pages":[]}');
  if (signedIn) { await mkdir(path.join(directory, '.claude'), { recursive: true }); await writeFile(path.join(directory, '.claude', '.credentials.json'), '{}'); }
  return { args: ['--acp-override', fake, ...args] };
});
const launchOn = async (t, instance, profile) => {
  const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE;
  const app = await _electron.launch({ args: [path.join(root, 'apps/desktop/start.cjs'), '--state', instance.state, '--user-data-dir=' + profile], env, chromiumSandbox: true, timeout: 20000 });
  const proc = app.process();
  t.after(async () => { await Promise.race([app.close(), new Promise((resolve) => setTimeout(resolve, 15000))]); proc.kill(); });
  const page = await app.firstWindow();
  await page.locator('#rChat').waitFor();
  return { app, page };
};
const pickNext = (app, filePaths) => app.evaluate(({ dialog }, filePaths) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths }); }, filePaths);

// The chunk missing: the dialog itself says so with Reload and Try again, and the close-to-tour handoff lives in
// the shell, so the first run's tour still starts with no chunk loaded at all. The chunk is blocked in this test's
// own page alone, so no shared file changes and a second instance launched beside this one still gets the wizard.
test('Setup wizard: the chunk missing shows Reload, the tour still starts on close, and a second instance still gets the real wizard', { skip: process.platform === 'win32', timeout: 120000 }, async (t) => {
  const instance = await missionDaemon(t, false); // signed out: the first run opens the wizard
  const astro = path.join(root, 'apps/web/dist/_astro');
  const built = (await readdir(astro)).filter((f) => /^setup-wizard[\w.-]*\.js$/i.test(f));
  assert.equal(built.length, 1, 'the built wizard chunk: ' + built.join(', '));
  const profile = path.join(await mkdtemp(path.join(os.tmpdir(), 'p9-chunk-missing-')), 'profile');
  const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE; delete env.P9_LANDING; delete env.P9_FIRST_RUN; // the first run on (start-chat's recipe)
  const app = await _electron.launch({ args: [path.join(root, 'apps/desktop/start.cjs'), '--state', instance.state, '--user-data-dir=' + profile], env, chromiumSandbox: true, timeout: 20000 });
  const proc = app.process();
  t.after(async () => { await Promise.race([app.close(), new Promise((resolve) => setTimeout(resolve, 15000))]); proc.kill(); });
  const page = await app.firstWindow();
  // The block can only go in once the page exists, so the auto-open may already have the real wizard up: arm the
  // first run again and reload, and the wizard opens with the block surely live. What a P9 update took away under
  // an open window looks like to the import, without touching the files every other instance reads.
  await page.route('**/_astro/' + built[0], (route) => route.abort());
  // Wait for the first page's own first start to write its marker, or it could write it again after the clear below.
  await page.waitForFunction(() => localStorage.getItem('p9-walked'), null, { timeout: 20000 });
  await page.evaluate(() => localStorage.removeItem('p9-walked'));
  await page.reload();
  await page.locator('#welDlg[open]').waitFor({ timeout: 20000 });
  assert.equal(await page.locator('#welT').textContent(), 'Setup', 'the chunk-missing words, not a half-drawn step');
  assert.match(await page.locator('#welBody').innerText(), /setup wizard could not load/);
  const foot = page.locator('#welFoot button');
  assert.deepEqual(await foot.allTextContents(), ['Reload', 'Try again']);
  // Reload reads the new files: the window starts again, and with the first run spent it comes up clean.
  await foot.nth(0).click();
  await page.locator('#rChat').waitFor({ timeout: 20000 });
  assert.equal(await page.locator('#welDlg[open]').count(), 0, 'no wizard after the reload');
  // The close-to-tour handoff survives the missing chunk: the first run armed again, and close starts the tour.
  await page.evaluate(() => localStorage.removeItem('p9-walked'));
  await page.reload();
  await page.locator('#welDlg[open]').waitFor({ timeout: 20000 });
  await page.keyboard.press('Escape');
  await page.locator('#walk').waitFor({ timeout: 5000 });
  // No shared file was touched, so this instance missing its chunk costs no other instance anything: a second one
  // from the same build opens Setup for its own first run and loads the real wizard.
  const secondProfile = path.join(await mkdtemp(path.join(os.tmpdir(), 'p9-chunk-second-')), 'profile');
  const second = await _electron.launch({ args: [path.join(root, 'apps/desktop/start.cjs'), '--state', instance.state, '--user-data-dir=' + secondProfile], env, chromiumSandbox: true, timeout: 20000 });
  const secondProc = second.process();
  t.after(async () => { await Promise.race([second.close(), new Promise((resolve) => setTimeout(resolve, 15000))]); secondProc.kill(); });
  const secondPage = await second.firstWindow();
  await secondPage.locator('#welDlg[open]').waitFor({ timeout: 20000 });
  // A drawn wizard step: every step's footer has Skip or Close, and the fallback dialog has neither.
  await secondPage.locator('#welFoot [data-act="skip"], #welFoot [data-act="close"]').first().waitFor({ timeout: 20000 });
  assert.doesNotMatch(await secondPage.locator('#welBody').innerText(), /setup wizard could not load/, 'the second instance loads the real wizard');
  assert.notDeepEqual(await secondPage.locator('#welFoot button').allTextContents(), ['Reload', 'Try again'], 'a real wizard step, not the missing-chunk dialog');
  console.log('PASS wizard chunk missing: Reload shown, the tour still starts on close, and a second instance gets the real wizard');
});


