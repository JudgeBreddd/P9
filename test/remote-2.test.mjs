// Server mode, the second half of remote.test.mjs, from Disconnect on: a file fails and is run again as a whole, so each half
// costs half. What both share is in remote-fixture.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { chmod, mkdir, mkdtemp, readFile, rm, stat, symlink, utimes, writeFile } from 'node:fs/promises';
import { once } from 'node:events';
import os from 'node:os';
import path from 'node:path';
import { _electron } from '@playwright/test';
import { closeApp, daemon, restart, http, authenticated, root, openFiles, userBus } from './helpers.mjs';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, existsSync } from 'node:fs';
import { createServer, request } from 'node:http';
import { connectServer } from '../apps/desktop/remote.mjs';
import { daemonRequest } from '../scripts/teh.mjs';
import { failureWords } from '../apps/server/update.mjs';
import { EDITOR_COMMIT, EDITOR_DOWNLOADS } from '../apps/desktop/editor-host.mjs';
import { editorFor } from './editor-fixture.mjs';
import { skip, switchServer, mode, waitedOut, holdFor, stage, cardsOn, evidence } from './remote-fixture.mjs';

const reEsc = (x) => x.replace(/[\\^$.*+?()[\]{}|-]/g, '\\$&');

// U6 gap a: P9 there starts (its start script says ok and leaves desktop.json) but its daemon never answers. The connecting
// screen does not sit on "Starting P9" forever: about 30 s after the start, a plain line and Try again; nothing is installed
// over it; Try again starts it again.
// O8 rule 3b: Disconnect while P9 there is still being started (setUp's startServer in flight). The stop waits for that
// start, so the start cannot land after it and leave P9 on there.
test('O8 Disconnect while P9 there is still starting: the stop comes after the start, not before it', { skip, timeout: 90000 }, async (t) => {
  const local = await daemon(t), s = await stage(null), home = path.join(s.directory, 'home');
  const profile = path.join(s.directory, 'profile'), run = path.join(home, '.local/share/p9/run'), asked = path.join(s.directory, 'asked'), go = path.join(s.directory, 'go');
  await mkdir(profile); await mkdir(run, { recursive: true });
  await writeFile(path.join(profile, 'p9-server.json'), JSON.stringify({ host: 'test-host' }));
  // The start waits for the test's go and writes what it was asked when it ends; a stop writes at once.
  // This stop does not work, so the window says so (a dialog: the window has reloaded on this computer by then).
  await writeFile(path.join(run, 'start'), '[ "$1" = up ] && ' + holdFor(go) + '\necho "$1" >> ' + JSON.stringify(asked) + '\n[ "$1" = stop ] && exit 1\nexit 0\n');
  const env = { ...process.env, P9_SSH: s.ssh, XDG_RUNTIME_DIR: s.local, FAKE_HOME: home }; delete env.ELECTRON_RUN_AS_NODE;
  const app = await _electron.launch({ args: [path.join(root, 'apps/desktop/start.cjs'), '--state', local.state, '--user-data-dir=' + profile], env, chromiumSandbox: true, timeout: 20000 });
  local.beforeStop(() => closeApp(app));
  const page = await app.firstWindow();
  await app.evaluate(({ dialog }) => { globalThis.told = []; dialog.showMessageBox = async (w, o) => { globalThis.told.push(o.title + ' | ' + o.message); return { response: 0 }; }; });
  await page.locator('[data-slot="conn-progress"]', { hasText: 'Starting P9' }).waitFor({ timeout: 20000 }).catch(async (error) => {
    // This has failed in CI with nothing to say why: name what the window showed and what the main process answers.
    const soon = (ask) => Promise.race([ask.catch((e) => e.message), new Promise((r) => setTimeout(r, 5000, 'no answer in 5 s'))]);
    const [shows, says] = await Promise.all([soon(page.evaluate(() => document.body.innerText)), soon(page.evaluate(() => window.p9.getStatus()))]);
    throw new Error(`${error.message}\nthe window shows: ${JSON.stringify(String(shows).slice(0, 1500))}\nthe main process says: ${JSON.stringify(says)}\nssh calls: ${(await s.calls()).length}`);
  });
  assert.equal(await readFile(asked, 'utf8').catch(() => ''), '', 'the start is still running');
  await page.evaluate(() => { void window.p9.serverOff(); }); // Disconnect's own call
  await new Promise((r) => setTimeout(r, 1500));
  assert.equal(await readFile(asked, 'utf8').catch(() => ''), '', 'the stop ran while the start was still running');
  await writeFile(go, '');
  for (const end = Date.now() + 20000; Date.now() < end && !(await readFile(asked, 'utf8').catch(() => '')).includes('stop'); await new Promise((r) => setTimeout(r, 100)));
  await new Promise((r) => setTimeout(r, 1500)); // and a start after the stop would have come by now
  assert.equal(await readFile(asked, 'utf8'), 'up\nstop\n');
  assert.equal(JSON.parse(await readFile(path.join(profile, 'p9-server.json'), 'utf8')).host, null, 'back on this computer');
  assert.deepEqual(await app.evaluate(() => globalThis.told), ['P9 is still on test-host | P9 could not turn itself off on test-host.']);
});

// O8 FIX1: a window on a remote with no running P9 (so U6 starts it there), whose start script is start(asked, dir): it
// writes each action it was asked to the file asked when it ends; one that waits goes on at go(). Main's dialogs are recorded, not shown.
async function offApp(t, start, saved = { host: 'test-host' }) {
  const local = await daemon(t), s = await stage(null), home = path.join(s.directory, 'home'), gate = path.join(s.directory, 'go');
  const profile = path.join(s.directory, 'profile'), run = path.join(home, '.local/share/p9/run'), asked = path.join(s.directory, 'asked');
  await mkdir(profile); await mkdir(run, { recursive: true });
  await writeFile(path.join(profile, 'p9-server.json'), JSON.stringify(saved));
  await writeFile(path.join(run, 'start'), start(JSON.stringify(asked), holdFor(gate), JSON.stringify(path.join(s.directory, 'held'))));
  const env = { ...process.env, P9_SSH: s.ssh, XDG_RUNTIME_DIR: s.local, FAKE_HOME: home }; delete env.ELECTRON_RUN_AS_NODE;
  const app = await _electron.launch({ args: [path.join(root, 'apps/desktop/start.cjs'), '--state', local.state, '--user-data-dir=' + profile], env, chromiumSandbox: true, timeout: 20000 });
  local.beforeStop(() => closeApp(app));
  const page = await app.firstWindow();
  await app.evaluate(({ dialog }) => { globalThis.told = []; dialog.showMessageBox = async (w, o) => { globalThis.told.push(o.title); return { response: 0 }; }; });
  const read = () => readFile(asked, 'utf8').catch(() => '');
  // A window call, retried while the window reloads after a switch.
  const call = async (fn, arg) => { for (const end = Date.now() + 20000; ; await page.waitForTimeout(200)) { try { return await page.evaluate(fn, arg); } catch (error) { if (Date.now() > end) throw error; } } };
  const until = async (check, ms = 20000) => { for (const end = Date.now() + ms; Date.now() < end && !(await check()); await page.waitForTimeout(100)); };
  // held: whether a script is waiting for go() (the scripts below make this folder as they start to wait).
  return { app, page, read, call, until, profile, go: () => writeFile(gate, ''), held: () => existsSync(path.join(s.directory, 'held')) };
}

test('O8 FIX1 Connect again while Disconnect waits for a start: the newer Connect wins, and P9 there is not stopped', { skip, timeout: 90000 }, async (t) => {
  const { page, read, call, until, profile, go } = await offApp(t, (asked, wait) => '[ "$1" = up ] && ' + wait + '\necho "$1" >> ' + asked + '\nexit 0\n');
  await page.locator('[data-slot="conn-progress"]', { hasText: 'Starting P9' }).waitFor({ timeout: 20000 });
  // Disconnect, then Connect to the same machine, before the start in flight has ended.
  await call(() => { void window.p9.serverOff(); void window.p9.server('test-host'); });
  await page.waitForTimeout(1000);
  await go();
  await until(async () => (await read()) === 'up\nup\n'); // both starts end
  await page.waitForTimeout(1500); // and a stop would have come after them
  assert.equal(await read(), 'up\nup\n', 'stopped by the older Disconnect, or not started again');
  assert.equal(JSON.parse(await readFile(path.join(profile, 'p9-server.json'), 'utf8')).host, 'test-host', 'on the remote, as last asked');
});

test('O8 FIX1 Connect while that remote\'s stop is still running: the Connect waits for it, then P9 starts there again', { skip, timeout: 90000 }, async (t) => {
  const { page, read, call, until, go, held } = await offApp(t, (asked, wait, held) => 'if [ "$1" = stop ]; then mkdir ' + held + '; ' + wait + '; fi\necho "$1" >> ' + asked + '\nexit 0\n');
  await page.locator('[data-slot="conn-progress"]', { hasText: 'Starting P9' }).waitFor({ timeout: 20000 });
  await until(async () => (await read()) === 'up\n');
  await call(() => { void window.p9.serverOff(); });
  await until(held); // the stop is running there
  await call(() => { void window.p9.server('test-host'); });
  await page.waitForTimeout(1500);
  assert.equal(await read(), 'up\n', 'started again while the stop still ran');
  await go();
  await until(async () => (await read()).split('\n').length > 3);
  await page.waitForTimeout(1000);
  assert.equal(await read(), 'up\nstop\nup\n', 'started again after the stop, not before it');
});

test('O8 FIX2 a Connect held by that remote\'s stop gives way to a newer ask: Switch to another machine, or This computer', { skip, timeout: 150000 }, async (t) => {
  for (const [to, want, saved] of [['other-host', 'up\nup\nstop\n', 'other-host'], [null, 'up\nstop\n', null]]) {
    await t.test(String(to), async (t) => {
      const { page, read, call, until, profile, go, held } = await offApp(t, (asked, wait, held) => 'if [ "$1" = stop ]; then mkdir ' + held + '; ' + wait + '; fi\necho "$1" >> ' + asked + '\nexit 0\n',
        { host: 'test-host', remotes: ['test-host', 'other-host'] });
      await page.locator('[data-slot="conn-progress"]', { hasText: 'Starting P9' }).waitFor({ timeout: 20000 });
      await until(async () => (await read()) === 'up\n');
      await call(() => { void window.p9.serverOff(); });
      await until(held); // the stop is running there
      // Connect to it (held by the stop), then a newer ask while the stop still runs.
      await call((to) => { void window.p9.server('test-host'); void window.p9.server(to); }, to);
      if (to) await until(async () => (await read()) === 'up\nup\n'); // the other machine's start does not wait for this stop
      else await page.waitForTimeout(1000);
      await go();
      await until(async () => /stop/.test(await read()));
      await page.waitForTimeout(2000); // a held Connect would start P9 there again by now
      assert.equal(await read(), want, 'P9 not started again on test-host after its stop');
      assert.equal(JSON.parse(await readFile(path.join(profile, 'p9-server.json'), 'utf8')).host ?? null, saved, 'the window is where the newer ask put it');
    });
  }
});

test('O8 FIX1 Disconnect waits for every start there still running, also one begun before a switch to another machine', { skip, timeout: 120000 }, async (t) => {
  // The first start waits for go(); the others (other-host's, then test-host's again) end at once.
  const { page, read, call, until, go } = await offApp(t, (asked, wait, held) => 'if [ "$1" = up ] && mkdir ' + held + ' 2>/dev/null; then ' + wait + '; fi\necho "$1" >> ' + asked + '\nexit 0\n',
    { host: 'test-host', remotes: ['test-host', 'other-host'] });
  await page.locator('[data-slot="conn-progress"]', { hasText: 'Starting P9' }).waitFor({ timeout: 20000 });
  await call(() => { void window.p9.server('other-host'); });
  await until(async () => (await read()) === 'up\n');
  await call(() => { void window.p9.server('test-host'); });
  await until(async () => (await read()) === 'up\nup\n');
  await call(() => { void window.p9.serverOff(); });
  await page.waitForTimeout(1500);
  assert.equal(await read(), 'up\nup\n', 'the stop came while the first start still ran');
  await go();
  await until(async () => /stop/.test(await read()), 20000);
  await page.waitForTimeout(1000);
  assert.equal(await read(), 'up\nup\nup\nstop\n', 'the stop came after the first start, which ended last');
});

test('U6: a remote P9 that starts but never answers stops with a plain line and Try again, not Starting P9 forever', { skip, timeout: 150000 }, async (t) => {
  const local = await daemon(t), s = await stage(null), home = path.join(s.directory, 'home');
  const profile = path.join(s.directory, 'profile'), run = path.join(home, '.local/share/p9/run'), dead = path.join(s.server, 'p9-foundation');
  await mkdir(profile); await mkdir(run, { recursive: true });
  await writeFile(path.join(profile, 'p9-server.json'), JSON.stringify({ host: 'test-host' }));
  // The start leaves the credentials file of a daemon that is not there: no daemon.sock behind the forward.
  await writeFile(path.join(run, 'start'), 'mkdir -p ' + JSON.stringify(dead) + '; printf %s ' + JSON.stringify(JSON.stringify({ cookie: 'c', csrf: 'x' })) + ' > ' + JSON.stringify(path.join(dead, 'desktop.json')) + '\nexit 0\n');
  const env = { ...process.env, P9_SSH: s.ssh, XDG_RUNTIME_DIR: s.local, FAKE_HOME: home }; delete env.ELECTRON_RUN_AS_NODE;
  const app = await _electron.launch({ args: [path.join(root, 'apps/desktop/start.cjs'), '--state', local.state, '--user-data-dir=' + profile], env, chromiumSandbox: true, timeout: 20000 });
  local.beforeStop(() => closeApp(app));
  const page = await app.firstWindow();
  const retry = page.locator('[data-slot="connecting"] button', { hasText: 'Try again' });
  await page.locator('[data-slot="connecting"]').waitFor({ timeout: 20000 });
  await page.locator('[data-slot="conn-progress"]', { hasText: 'Starting P9' }).waitFor({ timeout: 20000 });
  await waitedOut(app, s, 30000);
  const why = 'Setting up P9 on test-host stopped: P9 started there but did not answer. Press Try again.';
  await page.locator('[data-slot="connecting"] [data-slot="dialog-description"]', { hasText: why }).waitFor({ timeout: 100000 });
  assert.equal(await retry.isVisible(), true); assert.equal(await retry.isDisabled(), false);
  assert.equal(await page.locator('[data-slot="conn-progress"]').count(), 0, 'no progress line once it stopped');
  await evidence(page, 'u6-start-not-answering');
  const ran = await s.calls(), count = (word) => ran.filter((c) => c.argv.some((a) => a.includes(word))).length;
  assert.deepEqual([count('P9_START'), count('P9_INSTALL')], [1, 0], 'started once, never installed over');
  await retry.click();
  // Try again first waits out connectServer's ready loop on the dead daemon (60 checks, one ssh each: 15 s or more), then the 5 s status poll.
  await page.locator('[data-slot="conn-progress"]', { hasText: 'Starting P9' }).waitFor({ timeout: 60000 });
  for (const end = Date.now() + 20000; Date.now() < end && count('P9_START') < 2; await page.waitForTimeout(250)) ran.splice(0, Infinity, ...await s.calls());
  assert.equal(count('P9_START'), 2, 'Try again starts it again');
  // Quitting while that start's forward still waits for /health ends the forward too: no ssh is left running on its own.
  const tunnel = () => ran.slice(ran.findLastIndex((c) => c.argv.some((a) => a.includes('P9_START')))).find((c) => c.argv.includes('-L'));
  for (const end = Date.now() + 20000; Date.now() < end && !tunnel(); await page.waitForTimeout(250)) ran.splice(0, Infinity, ...await s.calls());
  const { pid } = tunnel();
  await Promise.race([app.close(), new Promise((resolve) => setTimeout(resolve, 15000))]);
  const alive = () => { try { process.kill(pid, 0); return true; } catch { return false; } };
  for (const end = Date.now() + 5000; Date.now() < end && alive(); await new Promise((resolve) => setTimeout(resolve, 100)));
  const left = alive();
  if (left) process.kill(pid, 'SIGKILL'); // without the fix, so the file ends instead of hanging on it
  assert.equal(left, false, 'the forward is ended when P9 quits mid-connect');
  console.log('PASS U6 start that never answers: a plain line and Try again');
});

// U9: Disconnect beside the remote label goes back to this computer (p9:server(null)), and U8: on the slim Temporary P9 the
// window has no Mission Control button and the status line says it comes with Always on.
test('U9 Disconnect on the remote label goes back to this computer and O8 turns P9 off there; U8 the slim Temporary P9 hides Mission Control', { skip, timeout: 120000 }, async (t) => {
  const local = await daemon(t), remote = await daemon(t), s = await stage(remote);
  const profile = path.join(s.directory, 'profile');
  await mkdir(profile);
  await writeFile(path.join(profile, 'p9-server.json'), JSON.stringify({ host: 'test-host', remotes: ['test-host'] }));
  // O8: the remote's home has a start script that writes what it was asked (stopServer's Temporary branch), and no unit, so
  // the stop never reaches this machine's own systemctl.
  const home = path.join(s.directory, 'home'), run = path.join(home, '.local/share/p9/run'), asked = path.join(s.directory, 'asked');
  await mkdir(run, { recursive: true });
  await writeFile(path.join(run, 'start'), 'echo "$1" >> \'' + asked + '\'\n');
  const env = { ...process.env, P9_SSH: s.ssh, XDG_RUNTIME_DIR: s.local, FAKE_HOME: home }; delete env.ELECTRON_RUN_AS_NODE;
  const app = await _electron.launch({ args: [path.join(root, 'apps/desktop/start.cjs'), '--state', local.state, '--user-data-dir=' + profile], env, chromiumSandbox: true, timeout: 20000 });
  local.beforeStop(() => closeApp(app));
  const page = await app.firstWindow();
  await page.locator('[data-slot="daemon-status"]').waitFor({ timeout: 20000 });
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1400, 900));
  await page.locator('[data-slot="daemon-status"]', { hasText: 'Connected to test-host' }).waitFor({ timeout: 30000 });
  const disconnect = page.getByRole('button', { name: 'Disconnect', exact: true }), bento = page.locator('[data-slot="focus-switcher"] button', { hasText: 'Bento' });
  await disconnect.waitFor({ timeout: 15000 });
  assert.equal(await disconnect.textContent(), 'Disconnect');
  assert.equal(await disconnect.getAttribute('title'), 'Back to this computer, and turns P9 off on test-host until you connect again or it restarts.');
  // The full P9 there: Bento (Mission Control's place on this screen) is offered.
  assert.equal(await bento.isVisible(), true);
  await evidence(page, 'u9-disconnect-remote');
  // The machine menu says it too.
  await cardsOn(page);
  await page.locator('[data-slot="workspace-server"]').click();
  await page.getByRole('menuitem', { name: 'Disconnect and turn off P9 on test-host' }).waitFor({ timeout: 10000 });
  await page.keyboard.press('Escape');
  await page.locator('[role="menu"]').waitFor({ state: 'detached' });
  assert.equal(await readFile(asked, 'utf8').catch(() => ''), '', 'nothing stopped before the press');
  await disconnect.click();
  await page.locator('[data-slot="daemon-status"]', { hasText: 'Daemon connected' }).waitFor({ timeout: 30000 });
  await disconnect.waitFor({ state: 'detached', timeout: 15000 });
  assert.equal(JSON.parse(await readFile(path.join(profile, 'p9-server.json'), 'utf8')).host, null, 'remembered: this computer');
  // O8: then P9 there was told to stop, once, after this window had left it.
  for (const end = Date.now() + 10000; Date.now() < end && !(await readFile(asked, 'utf8').catch(() => '')); await new Promise((r) => setTimeout(r, 100)));
  assert.equal(await readFile(asked, 'utf8'), 'stop\n');
  await evidence(page, 'u9-disconnected-local');
  // U8: main's answers for a slim Temporary P9 there, replayed (remote-keep.test.mjs runs what makes them).
  await app.evaluate(({ ipcMain }) => {
    const k = globalThis.slimTest = { calls: [] };
    ipcMain.removeHandler('p9:get-status'); ipcMain.handle('p9:get-status', () => ({ status: 'ok', mode: 'server', host: 'test-host', background: true, slim: true, ask: false }));
    ipcMain.removeHandler('p9:server-off'); ipcMain.handle('p9:server-off', () => { k.calls.push(['off']); return { ok: true }; });
    ipcMain.removeHandler('p9:server'); ipcMain.handle('p9:server', (_, ...a) => { k.calls.push(a); return a.length ? { ok: true } : { host: 'test-host', last: 'test-host', connected: true, slim: true, error: null, hosts: [], remotes: ['test-host'], keep: {}, noKey: [] }; });
  });
  // Ctrl K offers Bento before slim (the control for the check after it).
  const missionCmds = async () => {
    await page.keyboard.press('Control+k');
    await page.getByRole('combobox', { name: 'Search commands and chats' }).fill('bento');
    await page.waitForTimeout(300);
    const names = await page.locator('[data-slot="command-item"]').allTextContents();
    await page.keyboard.press('Escape');
    return names.filter((n) => /^Bento/.test(n));
  };
  assert.equal((await missionCmds()).length, 1, 'Ctrl K offers Bento on a full P9');
  await page.reload();
  await page.locator('[data-slot="daemon-status"]').waitFor({ timeout: 20000 });
  await page.locator('[data-slot="keep-note"] [role="status"]', { hasText: 'P9 on test-host is temporary (no Mission Control): it stops when you disconnect' }).waitFor({ timeout: 15000 });
  await bento.waitFor({ state: 'detached', timeout: 10000 });
  assert.equal(await page.locator('[data-slot="focus-switcher"] button', { hasText: 'Chat' }).isVisible(), true);
  assert.equal(await disconnect.getAttribute('title'), 'Back to this computer, and turns P9 off on test-host.', 'O8: Temporary is turned off too');
  // Ctrl K does not offer it there either.
  await page.locator('[data-slot="chat-feed"]', { hasText: 'Chat live' }).waitFor({ timeout: 10000 });
  assert.deepEqual(await missionCmds(), [], 'Ctrl K offers no Bento on the slim P9');
  // Ctrl 3 pressed inside the editor comes from main as p9:focus mission: no Bento there either.
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.send('p9:focus', 'mission'));
  await page.waitForTimeout(500);
  assert.equal(await page.locator('[data-slot="focus-switcher"] button[aria-pressed="true"]', { hasText: 'Chat' }).count(), 1, 'Ctrl 3 from the editor opens no Bento on the slim P9');
  assert.equal(await bento.count(), 0);
  await evidence(page, 'u8-slim-no-mission');
  await disconnect.click();
  for (const end = Date.now() + 5000; Date.now() < end && !(await app.evaluate(() => globalThis.slimTest.calls.some((c) => c.length)));) await page.waitForTimeout(100);
  assert.deepEqual((await app.evaluate(() => globalThis.slimTest.calls)).filter((c) => c.length), [['off']], 'O8: Disconnect is p9:server-off');
});

// D3: Settings > Remote lists only what this person has: the remotes added here and their own ~/.ssh/config Hosts, none built
// in. Add remote takes a name ssh cannot read as an option; Remove takes it off again, in p9-server.json too.
test('Remote list in Settings: nothing built in, Add remote refuses an option, adds, removes', { skip, timeout: 60000 }, async (t) => {
  const local = await daemon(t), s = await stage(null);
  const profile = path.join(s.directory, 'profile'), home = path.join(s.directory, 'home');
  await mkdir(profile); await mkdir(path.join(home, '.ssh'), { recursive: true });
  await writeFile(path.join(home, '.ssh', 'config'), 'Host from-config\n  HostName 192.0.2.1\n');
  const env = { ...process.env, HOME: home, P9_SSH: s.ssh, XDG_RUNTIME_DIR: s.local }; delete env.ELECTRON_RUN_AS_NODE;
  const app = await _electron.launch({ args: [path.join(root, 'apps/desktop/start.cjs'), '--state', local.state, '--user-data-dir=' + profile], env, chromiumSandbox: true, timeout: 20000 });
  local.beforeStop(() => closeApp(app));
  const page = await app.firstWindow();
  await page.locator('[data-slot="daemon-status"]').waitFor({ timeout: 20000 });
  await page.locator('[data-slot="sidebar-footer-settings"]').click();
  const sw = page.locator('[data-slot="settings-window"]'), list = sw.locator('[data-slot="settings-remote"]');
  await sw.locator('nav').getByRole('button', { name: 'Remote Connect', exact: true }).click();
  const box = list.getByLabel('Remote to add'), addBtn = list.getByRole('button', { name: 'Add remote', exact: true });
  const listed = async () => { await list.getByRole('button', { name: 'Add remote' }).waitFor(); return list.locator('button[aria-label^="Connect to "]').evaluateAll((b) => b.map((x) => x.getAttribute('aria-label').slice(11))); };
  assert.deepEqual(await listed(), ['from-config'], 'only the ~/.ssh/config Host, nothing built in');
  await box.fill('-oProxyCommand=x'); await addBtn.click();
  await list.locator('[role="alert"]').waitFor();
  assert.deepEqual(await listed(), ['from-config']);
  await box.fill('test-host'); await addBtn.click();
  await list.locator('> div', { hasText: 'test-host' }).getByText('Added here').waitFor({ timeout: 10000 });
  assert.deepEqual(JSON.parse(await readFile(path.join(profile, 'p9-server.json'), 'utf8')).remotes, ['test-host']);
  await evidence(page, 'd3-remote-list');
  await list.getByRole('button', { name: 'Remove test-host' }).click();
  await list.locator('> div', { hasText: 'test-host' }).waitFor({ state: 'detached', timeout: 10000 });
  assert.deepEqual(JSON.parse(await readFile(path.join(profile, 'p9-server.json'), 'utf8')).remotes, []);
  // K1: a remote before 0.1.6 (main's p9:server-update too-old): a dialog with the steps by hand, at once.
  await page.keyboard.press('Escape');
  await sw.waitFor({ state: 'detached' });
  const win = page.locator('[data-slot="alert-window"]');
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.send('p9:server-update', { phase: 'too-old', host: 'test-host', server: '0.1.5', app: '0.1.6' }));
  await win.locator('[data-slot="alert-steps"]').waitFor({ timeout: 10000 });
  assert.match(await win.innerText(), /P9 on test-host runs 0\.1\.5, too old to update itself\. Update it once by hand/);
  assert.deepEqual(await win.locator('[data-slot="alert-steps"] li').allTextContents(), ['git pull', 'pnpm install --frozen-lockfile', 'pnpm build', 'bash scripts/install.sh', 'systemctl --user restart p9-foundation']);
  assert.doesNotMatch(await win.innerText(), /In the real app/);
  await page.evaluate(() => Promise.allSettled(document.getAnimations().filter((a) => a.effect?.getTiming().iterations !== Infinity).map((a) => a.finished)));
  await evidence(page, 'k1-too-old');
  await page.keyboard.press('Escape');
  await win.waitFor({ state: 'detached' });
  // A failed update says what happened and what to do, never a bare code (the words: update.mjs failureWords).
  const failedEvent = (version, error) => ({ phase: 'failed', host: 'test-host', version, error, ...failureWords({ host: 'test-host', error }) });
  await app.evaluate(({ BrowserWindow }, event) => BrowserWindow.getAllWindows()[0].webContents.send('p9:server-update', event), failedEvent('0.1.9-beta.27', 'version-mismatch'));
  await page.locator('[data-slot="toast"]', { hasText: 'was not updated to 0.1.9-beta.27' }).getByRole('button', { name: 'Open', exact: true }).click();
  await win.getByText('Where to start:').waitFor({ timeout: 10000 });
  const failText = await win.innerText();
  assert.match(failText, /was not updated to 0\.1\.9-beta\.27: the release's files name another version inside/);
  assert.match(failText, /Where to start: The release is at fault, not test-host: nothing to do there\. The next release fixes it/);
  assert.doesNotMatch(failText, /\(version-mismatch\)|In the real app/);
  await evidence(page, 'remote-update-failed');
  await page.keyboard.press('Escape');
  await win.waitFor({ state: 'detached' });
  // A failed build is not sent again on connect (the server keeps the failed try): the card says to restart P9 there first.
  await app.evaluate(({ BrowserWindow }, event) => BrowserWindow.getAllWindows()[0].webContents.send('p9:server-update', event), failedEvent('0.1.9-beta.28', 'build-failed'));
  await page.locator('[data-slot="toast"]', { hasText: 'was not updated to 0.1.9-beta.28' }).getByRole('button', { name: 'Open', exact: true }).click();
  await page.locator('[data-slot="alert-window"]', { hasText: 'beta.28' }).waitFor({ timeout: 10000 });
  assert.match(await win.innerText(), /To try again, restart P9 on test-host \(systemctl --user restart p9-foundation there\), then connect again/);
  console.log('PASS remote list: nothing built in, an option refused, added and removed; too-old shows the steps');
});

// Send to server (D14) in the window: the button beside Hand off, then the pane frozen as moved. Screenshots go to the log (P9_SHOT).
test('Send to server in the window: the button, then Moved to the server', { skip, timeout: 60000 }, async (t) => {
  const markers = async ({ workspace }) => {
    for (const marker of ['uuid-sessions', 'claude-home']) await writeFile(path.join(workspace, marker), '');
    return { args: ['--acp-override', path.join(root, 'test/fake-acp-agent.mjs')] };
  };
  const local = await daemon(t, undefined, false, markers), remote = await daemon(t, undefined, false, markers), s = await stage(remote);
  const call = (instance, route, method = 'GET', body) => http({ socketPath: path.join(instance.state, 'daemon.sock'), route, method,
    headers: { ...authenticated(instance.credentials), ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body) }).then(result => JSON.parse(result.text));
  const id = (await call(local, '/chat', 'POST', { provider: 'claude' })).conversation;
  await call(local, '/chat/' + id + '/prompt', 'POST', { text: 'v2 diff out' }  /* #610: files changed, for its Changes tab once moved */);
  for (const end = Date.now() + 15000; !(await call(local, '/chat/events?after=0&only=' + id)).events.some(e => e.type === 'turn-end'); await new Promise(resolve => setTimeout(resolve, 100)))
    assert.ok(Date.now() < end, 'the first turn ended');
  const profile = path.join(s.directory, 'profile');
  await mkdir(profile);
  await writeFile(path.join(profile, 'p9-server.json'), JSON.stringify({ host: null, last: 'test-host' }));
  const env = { ...process.env, P9_SSH: s.ssh, XDG_RUNTIME_DIR: s.local }; delete env.ELECTRON_RUN_AS_NODE;
  const app = await _electron.launch({ args: [path.join(root, 'apps/desktop/start.cjs'), '--state', local.state, '--user-data-dir=' + profile], env, chromiumSandbox: true, timeout: 20000 });
  local.beforeStop(() => closeApp(app));
  const page = await app.firstWindow();
  await page.setViewportSize({ width: 1280, height: 800 });
  const shot = async name => { if (process.env.CI !== 'true') console.log('P9_SHOT ' + name + ' ' + (await page.screenshot()).toString('base64')); };
  const button = page.locator('[data-slot="send-remote"]'), box = page.locator('[data-slot="composer"] textarea');
  await page.locator('[data-slot="sidebar-thread-card"]').first().click({ timeout: 20000 });
  await button.waitFor({ timeout: 20000 });
  assert.match(await button.getAttribute('title'), /test-host/);
  await button.hover();
  await shot('send-to-server-button');
  await button.click();
  await page.locator('[data-slot="away-label"]', { hasText: 'Moved to test-host' }).waitFor({ timeout: 30000 });
  assert.equal(await box.isDisabled(), true);
  assert.equal(await page.locator('[data-slot="composer"] button[aria-label="Send"]').isDisabled(), true);
  assert.equal(await button.count(), 0);
  await shot('send-to-server-moved');
  // #610 round 1 finding 2: a moved chat takes no messages here, so its Changes rows offer no Send to chat (Copy path stays).
  // The move asks whether to open the chat on the remote; staying keeps this window here.
  await page.getByRole('button', { name: 'Stay here', exact: true }).click({ timeout: 15000 });
  await cardsOn(page);
  await page.getByRole('button', { name: /^Artifacts \(/ }).click();
  await page.locator('[data-slot="artifacts-panel"]').getByRole('tab', { name: /^Changes/ }).click();
  await page.getByRole('button', { name: 'Copy path', exact: true }).first().waitFor({ timeout: 8000 });
  assert.equal(await page.getByRole('button', { name: 'Send to chat', exact: true }).count(), 0, 'no Send to chat on a moved chat');
  assert.equal((await call(remote, '/chat')).conversations.find(c => c.id === id)?.state, 'stopped');
});


// Send files (item 23) in the window (Local mode, a server chosen before): the files panel's button, the first-send prompt, the conflict prompt
// with the delete box and the Syncthing warning, and a limit refusal that opens its Setting. The pictures go out in
// the log as "P9_SHOT <name> <base64>" (the dev space keeps no files; not on GitHub).
test('xfer window: the first-send and conflict prompts ask in words, and a limit refusal opens its Setting', { skip, timeout: 60000 }, async (t) => {
  const at = (hhmm) => new Date('2026-10-27T' + hhmm + ':00Z'); // the window runs at TZ=UTC
  // Mission's settings (the page goes live, and the files panel with it, once Mission answers), the same on both sides,
  // so those files are "same" in the plan.
  const fill = (files) => async ({ workspace, directory }) => {
    files = { ...files, 'hub/registry.json': JSON.stringify({ scripts: [], apps: [], pages: [] }), 'projects/AGENTS.md': '# Projects\n' };
    for (const [name, text] of Object.entries(files)) { await mkdir(path.dirname(path.join(workspace, name)), { recursive: true }); await writeFile(path.join(workspace, name), text); }
    await mkdir(path.join(workspace, 'waiting'));
    await writeFile(path.join(directory, 'settings.json'), JSON.stringify({ registry: 'hub/registry.json', primary: 'projects/AGENTS.md', waiting: 'waiting' }));
    return { args: ['--settings', path.join(directory, 'settings.json')] };
  };
  const laptop = await daemon(t, undefined, false, fill({ 'docs/a.md': '# A, the laptop\'s', 'docs/plan.md': 'plan, laptop', 'src/new.js': 'new' }));
  const server = await daemon(t, undefined, false, fill({ 'docs/a.md': '# A, the server\'s', 'docs/plan.md': 'plan, server' }));
  await utimes(path.join(laptop.workspace, 'docs/a.md'), at('11:02'), at('11:02'));
  await utimes(path.join(server.workspace, 'docs/a.md'), at('13:40'), at('13:40'));
  await utimes(path.join(laptop.workspace, 'docs/plan.md'), at('16:20'), at('16:20'));
  await utimes(path.join(server.workspace, 'docs/plan.md'), at('09:15'), at('09:15'));
  const s = await stage(server), profile = path.join(s.directory, 'profile');
  await mkdir(profile);
  await writeFile(path.join(profile, 'p9-server.json'), JSON.stringify({ host: null, last: 'test-host' }));
  const env = { ...process.env, P9_SSH: s.ssh, XDG_RUNTIME_DIR: s.local, TZ: 'UTC' }; delete env.ELECTRON_RUN_AS_NODE;
  const app = await _electron.launch({ args: [path.join(root, 'apps/desktop/start.cjs'), '--state', laptop.state, '--user-data-dir=' + profile], env, chromiumSandbox: true, timeout: 20000 });
  laptop.beforeStop(() => closeApp(app));
  const page = await app.firstWindow();
  await page.setViewportSize({ width: 1280, height: 800 });
  const shot = async (name) => { if (process.env.CI !== 'true') console.log('P9_SHOT ' + name + ' ' + (await page.screenshot()).toString('base64')); };
  const dialog = page.locator('[data-slot="xfer-ask"]'), title = dialog.locator('[data-slot="dialog-title"]'), said = dialog.locator('[data-slot="dialog-description"]');
  const sendBtn = page.locator('[data-slot="files-send"]');
  // The dialog opens on "Checking the workspace…" and asks once the plan is read.
  const send = async () => { await sendBtn.click(); await dialog.waitFor({ timeout: 20000 }); await page.waitForFunction(() => !/^Checking/.test(document.querySelector('[data-slot="xfer-ask"] [data-slot="dialog-title"]')?.textContent ?? 'Checking'), null, { timeout: 20000 }); };
  await openFiles(page);
  await page.getByRole('group', { name: 'Which files' }).getByText('Workspace', { exact: true }).click();
  await sendBtn.waitFor({ timeout: 20000 });
  assert.match(await sendBtn.getAttribute('title'), /test-host/);

  // First send: nothing recorded, two files differ; one choice for the list, and no "Keep the server's".
  await send();
  assert.equal(await title.innerText(), 'First send to test-host');
  const asked = await dialog.locator('[data-xfer-asked]').innerText();
  assert.match(asked, /2 files differ between the two/);
  assert.match(asked, /1 newer on the laptop, 1 newer on the remote/);
  assert.match(asked, /docs\/a\.md different on the two; the remote's copy is newer \([^)]*1:40[^)]*\) than the laptop's \([^)]*11:02[^)]*\)/);
  assert.deepEqual(await dialog.locator('[data-xfer-choice]').allInnerTexts(), ['Laptop wins', 'Keep the newer of each']);
  assert.equal(await dialog.locator('[data-xfer-syncthing]').count(), 0);
  await shot('xfer-first-send');
  await dialog.locator('[data-xfer-choice="newer"]').click();
  for (const end = Date.now() + 20000; (await title.innerText()) !== 'Sent'; await new Promise((resolve) => setTimeout(resolve, 100))) assert.ok(Date.now() < end, 'sent: ' + await dialog.innerText());
  assert.equal(await said.innerText(), "2 sent, 1 protected file skipped, 1 taken from the remote, 2 old copies kept in recovery.");
  const read = (box, name) => readFile(path.join(box.workspace, name), 'utf8');
  assert.deepEqual([await read(laptop, 'docs/a.md'), await read(server, 'docs/plan.md'), await read(server, 'src/new.js')], ['# A, the server\'s', 'plan, laptop', 'new']);
  await dialog.getByRole('button', { name: 'Close', exact: true }).click(); await dialog.waitFor({ state: 'detached' });
  console.log('PASS xfer window first send: asked in words with the summary line; keep the newer settled each file');

  // Since: docs/a.md changed on both, src/new.js deleted here, and the server's docs is a Syncthing folder.
  await writeFile(path.join(laptop.workspace, 'docs/a.md'), '# A, laptop edit');
  await writeFile(path.join(server.workspace, 'docs/a.md'), '# A, server edit');
  await utimes(path.join(laptop.workspace, 'docs/a.md'), at('11:02'), at('11:02'));
  await utimes(path.join(server.workspace, 'docs/a.md'), at('13:40'), at('13:40'));
  await rm(path.join(laptop.workspace, 'src/new.js'));
  await mkdir(path.join(server.workspace, 'docs/.stfolder'));
  await send();
  assert.equal(await title.innerText(), 'Files changed on both sides');
  assert.match(await dialog.locator('[data-xfer-asked]').innerText(),
    /docs\/a\.md changed on both since your last send; the remote's copy is newer \([^)]*1:40[^)]*\) than the laptop's \([^)]*11:02[^)]*\)/);
  assert.match(await dialog.locator('[data-xfer-asked]').innerText(), /0 newer on the laptop, 1 newer on the remote/);
  assert.match(await dialog.locator('[data-xfer-deletes]').innerText(), /Delete on the remote too\s*1 file was deleted on the laptop since your last send/);
  assert.match(await dialog.locator('[data-xfer-syncthing]').innerText(), /Syncthing already syncs this folder.*docs \(server\)/s);
  assert.deepEqual(await dialog.locator('[data-xfer-choice]').allInnerTexts(), ['Keep the laptop\'s', 'Keep the remote\'s', 'Keep the newer of each']);
  await page.locator('[data-slot="xfer-ask"] [data-xfer-deletes] [role="checkbox"]').click();
  await shot('xfer-conflict');
  await dialog.locator('[data-xfer-choice="server"]').click();
  for (const end = Date.now() + 20000; (await title.innerText()) !== 'Sent'; await new Promise((resolve) => setTimeout(resolve, 100))) assert.ok(Date.now() < end, 'sent: ' + await dialog.innerText());
  assert.match(await said.innerText(), /1 taken from the remote, 1 deleted on the remote, 2 old copies kept in recovery/);
  assert.equal(await read(laptop, 'docs/a.md'), '# A, server edit');
  await assert.rejects(stat(path.join(server.workspace, 'src/new.js')));
  await dialog.getByRole('button', { name: 'Close', exact: true }).click(); await dialog.waitFor({ state: 'detached' });
  console.log('PASS xfer window conflict: asked with the delete box and the Syncthing warning; keep the server\'s and the delete landed');

  // A limit: 1 MiB a file, a 2 MiB file. Refused before anything is copied; Open Settings lands on that limit.
  await page.evaluate(() => window.p9.getSettings().then((s) => window.p9.setSettings({ ...s, xfer: { ...s.xfer, fileMiB: 1 } })));
  await rm(path.join(server.workspace, 'docs/.stfolder'), { recursive: true });
  await writeFile(path.join(laptop.workspace, 'docs/big.bin'), Buffer.alloc(2 * 1024 * 1024, 1));
  await send();
  for (const end = Date.now() + 20000; (await title.innerText()) !== 'Not sent'; await new Promise((resolve) => setTimeout(resolve, 100))) assert.ok(Date.now() < end, 'refused: ' + await dialog.innerText());
  assert.match(await said.innerText(), /docs\/big\.bin is 2\.0 MiB; the limit is 1 MiB a file\. Change it in Settings, Largest file to send\./);
  await shot('xfer-limit');
  await dialog.getByRole('button', { name: 'Open Settings', exact: true }).click();
  await page.locator('[data-slot="settings-window"] #xfer-fileMiB').waitFor({ timeout: 10000 });
  for (const end = Date.now() + 5000; await page.evaluate(() => document.activeElement?.id) !== 'xfer-fileMiB'; await new Promise((resolve) => setTimeout(resolve, 100)))
    assert.ok(Date.now() < end, 'Open Settings focused Largest file to send');
  await assert.rejects(stat(path.join(server.workspace, 'docs/big.bin')));
  console.log('PASS xfer window limit: refused before sending, named Largest file to send, and Open Settings focused it');
});

// Send to server with the chat's folder (item 23): a folder that needs a choice shows the Send files prompt
// before the chat is frozen ("Same prompt first"); Cancel freezes nothing, a choice sends the folder and then the chat. A
// Syncthing folder sends no files and keeps the wait ("Keep today's wait").
test('xfer window move: the prompt comes before the freeze, the folder goes first; a Syncthing folder sends no files', { skip, timeout: 60000 }, async (t) => {
  const fill = (files) => async ({ workspace, directory }) => {
    files = { ...files, 'hub/registry.json': JSON.stringify({ scripts: [], apps: [], pages: [] }), 'projects/AGENTS.md': '# Projects\n', 'uuid-sessions': '', 'claude-home': '' };
    for (const [name, text] of Object.entries(files)) { await mkdir(path.dirname(path.join(workspace, name)), { recursive: true }); await writeFile(path.join(workspace, name), text); }
    await mkdir(path.join(workspace, 'waiting'));
    await writeFile(path.join(directory, 'settings.json'), JSON.stringify({ registry: 'hub/registry.json', primary: 'projects/AGENTS.md', waiting: 'waiting' }));
    return { args: ['--settings', path.join(directory, 'settings.json'), '--acp-override', path.join(root, 'test/fake-acp-agent.mjs')] };
  };
  const laptop = await daemon(t, undefined, false, fill({ 'docs/a.md': 'laptop' }));
  const server = await daemon(t, undefined, false, fill({ 'docs/a.md': 'server' }));
  const call = (instance, route, method = 'GET', body) => http({ socketPath: path.join(instance.state, 'daemon.sock'), route, method,
    headers: { ...authenticated(instance.credentials), ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body) }).then((result) => ({ status: result.status, ...(result.status === 404 ? {} : JSON.parse(result.text)) }));
  const until = async (check, what, ms = 20000) => {
    for (const end = Date.now() + ms; Date.now() < end; await new Promise((resolve) => setTimeout(resolve, 100))) if (await check()) return;
    assert.fail('timed out: ' + what);
  };
  const listed = async (instance, id) => (await call(instance, '/chat')).conversations.find((c) => c.id === id);
  const chat = async (text) => {
    const id = (await call(laptop, '/chat', 'POST', { provider: 'claude' })).conversation;
    assert.equal((await call(laptop, '/chat/' + id + '/prompt', 'POST', { text })).status, 202);
    await until(async () => (await call(laptop, '/chat/events?after=0&only=' + id)).events.some((e) => e.type === 'turn-end'), text + ' answered');
    assert.equal((await call(laptop, '/chat/' + id + '/rename', 'POST', { title: 'chat ' + id })).status, 200); // the sidebar card to press
    return id;
  };
  const s = await stage(server), profile = path.join(s.directory, 'profile');
  await mkdir(profile);
  await writeFile(path.join(profile, 'p9-server.json'), JSON.stringify({ host: null, last: 'test-host' }));
  const env = { ...process.env, P9_SSH: s.ssh, XDG_RUNTIME_DIR: s.local, TZ: 'UTC' }; delete env.ELECTRON_RUN_AS_NODE;
  const app = await _electron.launch({ args: [path.join(root, 'apps/desktop/start.cjs'), '--state', laptop.state, '--user-data-dir=' + profile], env, chromiumSandbox: true, timeout: 20000 });
  laptop.beforeStop(() => closeApp(app));
  const page = await app.firstWindow();
  await page.setViewportSize({ width: 1280, height: 800 });
  const shot = async (name) => { if (process.env.CI !== 'true') console.log('P9_SHOT ' + name + ' ' + (await page.screenshot()).toString('base64')); };
  const dialog = page.locator('[data-slot="xfer-ask"]'), read = (box, name) => readFile(path.join(box.workspace, name), 'utf8');
  const press = async (id) => {
    await page.locator('[data-slot="sidebar-thread-card"]', { has: page.locator('[data-slot="thread-title"]', { hasText: 'chat ' + id }) }).click({ timeout: 20000 });
    await page.locator('[data-slot="send-remote"]').click({ timeout: 20000 });
  };

  // docs/a.md differs and nothing was sent before: the first-send prompt, with the chat still runnable here.
  const id = await chat('edit moved-notes.md');
  await press(id);
  await dialog.waitFor({ timeout: 20000 });
  assert.equal(await dialog.locator('[data-slot="dialog-title"]').innerText(), 'First send to test-host');
  assert.match(await dialog.locator('[data-slot="dialog-description"]').innerText(), /The chat moves once they are there\./);
  assert.deepEqual(await dialog.locator('[data-xfer-choice]').allInnerTexts(), ['Laptop wins', 'Keep the newer of each']);
  assert.notEqual((await listed(laptop, id)).state, 'moving', 'frozen before the choice');
  await shot('xfer-move-ask');
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
  await dialog.waitFor({ state: 'detached' });
  await page.waitForTimeout(500);
  assert.notEqual((await listed(laptop, id)).state, 'moving', 'Cancel froze it');
  assert.equal(await listed(server, id), undefined);
  // Laptop wins: the folder goes, then the chat; no Syncthing wait. Every label the move shows is kept, to check the uploading words.
  const said = () => page.evaluate(() => window.__said.splice(0));
  await page.evaluate(() => { window.__said = []; new MutationObserver(() => window.__said.push(document.querySelector('#moveWhat').textContent)).observe(document.querySelector('#moveWhat'), { childList: true, characterData: true, subtree: true }); });
  await press(id);
  await dialog.waitFor({ timeout: 20000 });
  await dialog.locator('[data-xfer-choice="laptop"]').click();
  await until(async () => (await listed(laptop, id))?.state === 'moved', 'the chat moved');
  assert.ok(await listed(server, id));
  assert.deepEqual([await read(server, 'docs/a.md'), await read(server, 'moved-notes.md')], ['laptop', await read(laptop, 'moved-notes.md')]);
  const ask = page.locator('[data-slot="move-ask"]');
  await ask.waitFor({ timeout: 20000 });
  await ask.getByRole('button', { name: 'Stay here', exact: true }).click();
  const words = await said();
  assert.ok(words.includes('Sending the files and the chat to test-host'), words.join(' | '));
  assert.ok(!words.includes('Waiting for the files…'), words.join(' | '));
  console.log('PASS xfer window move: the prompt came before the freeze, Cancel froze nothing, Laptop wins sent the folder and then the chat');

  // A Syncthing folder: no prompt and no files, though docs/a.md differs again; the chat moves once the server has its file.
  await writeFile(path.join(laptop.workspace, 'docs/a.md'), 'laptop again');
  await mkdir(path.join(laptop.workspace, '.stfolder'));
  const synced = await chat('edit synced.md');
  await writeFile(path.join(server.workspace, 'synced.md'), await read(laptop, 'synced.md')); // as Syncthing would
  await press(synced);
  await until(async () => (await listed(laptop, synced))?.state === 'moved', 'the Syncthing chat moved');
  assert.equal(await dialog.isVisible(), false, 'no prompt for a Syncthing folder');
  assert.equal(await read(server, 'docs/a.md'), 'laptop', 'no files sent into a Syncthing folder');
  assert.ok((await said()).includes('Sending the chat to test-host'));
  console.log('PASS xfer window move: a Syncthing folder moved with no prompt and no files');
});

// U4: a Bypass chat can move to the same folder without asking. A Manual chat with no usable destination
// opens the picker before freezing, then gets a confirmation for the exact outside folder.
test('Send to remote from outside the workspace in the window: Bypass uses the same folder; Manual can cancel or approve a different destination', { skip, timeout: 90000 }, async (t) => {
  const fill = async ({ workspace, directory }) => {
    const files = { 'hub/registry.json': JSON.stringify({ scripts: [], apps: [], pages: [] }), 'projects/AGENTS.md': '# Projects\n', 'uuid-sessions': '', 'claude-home': '' };
    for (const [name, text] of Object.entries(files)) { await mkdir(path.dirname(path.join(workspace, name)), { recursive: true }); await writeFile(path.join(workspace, name), text); }
    await mkdir(path.join(workspace, 'waiting'));
    await writeFile(path.join(directory, 'settings.json'), JSON.stringify({ registry: 'hub/registry.json', primary: 'projects/AGENTS.md', waiting: 'waiting' }));
    return { args: ['--settings', path.join(directory, 'settings.json'), '--acp-override', path.join(root, 'test/fake-acp-agent.mjs')] };
  };
  const laptop = await daemon(t, undefined, false, fill), server = await daemon(t, undefined, false, fill);
  const call = (instance, route, method = 'GET', body) => http({ socketPath: path.join(instance.state, 'daemon.sock'), route, method,
    headers: { ...authenticated(instance.credentials), ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body) }).then((result) => ({ status: result.status, ...(result.status === 404 ? {} : JSON.parse(result.text)) }));
  const until = async (check, what, ms = 20000) => {
    for (const end = Date.now() + ms; Date.now() < end; await new Promise((resolve) => setTimeout(resolve, 100))) if (await check()) return;
    assert.fail('timed out: ' + what);
  };
  const listed = async (instance, id) => (await call(instance, '/chat')).conversations.find((c) => c.id === id);
  for (const d of [laptop, server]) assert.equal((await call(d, '/file-protection')).on, true);
  const chat = async (folder, mode) => {
    await mkdir(folder, { recursive: true });
    const empty = await call(laptop, '/chat', 'POST', { provider: 'claude' });
    assert.equal(empty.status, 201, JSON.stringify(empty));
    const check = { chat: empty.conversation, path: folder };
    const preview = await call(laptop, '/chat-folder', 'POST', { ...check, check: true });
    assert.equal(preview.status, 200, JSON.stringify(preview));
    const approved = await call(laptop, '/chat-folder', 'POST', { ...check, token: preview.token });
    assert.equal(approved.status, 200, JSON.stringify(approved));
    const made = await call(laptop, '/chat', 'POST', { provider: 'claude', folder, replaces: empty.conversation });
    assert.equal(made.status, 201, JSON.stringify(made));
    const id = made.conversation;
    assert.equal((await call(laptop, '/chat/' + id + '/prompt', 'POST', { text: 'edit notes.md', mode })).status, 202);
    await until(async () => (await call(laptop, '/chat/events?after=0&only=' + id)).events.some((e) => e.type === 'turn-end'), 'the edit answered');
    assert.equal((await call(laptop, '/chat/' + id + '/rename', 'POST', { title: 'chat ' + id })).status, 200); // the sidebar card to press
    return id;
  };
  const s = await stage(server), profile = path.join(s.directory, 'profile');
  await mkdir(profile);
  await writeFile(path.join(profile, 'p9-server.json'), JSON.stringify({ host: null, last: 'test-host' }));
  const env = { ...process.env, P9_SSH: s.ssh, XDG_RUNTIME_DIR: s.local, TZ: 'UTC', GTK_THEME: 'Adwaita:dark' }; delete env.ELECTRON_RUN_AS_NODE;
  const app = await _electron.launch({ args: [path.join(root, 'apps/desktop/start.cjs'), '--state', laptop.state, '--user-data-dir=' + profile], env, chromiumSandbox: true, timeout: 20000 });
  laptop.beforeStop(() => closeApp(app));
  const page = await app.firstWindow();
  await app.evaluate(({ dialog, desktopCapturer }) => {
    globalThis.folderApprovals = [];
    globalThis.wideReview = null;
    globalThis.wideShot = null;
    const original = dialog.showMessageBox.bind(dialog);
    dialog.showMessageBox = async (win, options) => {
      if (options.message.startsWith('Open all of / on ')) {
        globalThis.wideReview = options;
        if (process.platform === 'linux' && !process.env.GITHUB_ACTIONS) {
          const stop = new AbortController();
          const displayed = original(win, { ...options, signal: stop.signal });
          try {
            await new Promise((resolve) => setTimeout(resolve, 400));
            const [source] = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 1280, height: 1024 } });
            globalThis.wideShot = source?.thumbnail.toPNG().toString('base64');
          } catch {} finally { stop.abort(); await displayed; }
        }
        return { response: 1 };
      }
      if (options.message !== 'Use these folders outside the workspace?') return original(win, options);
      globalThis.folderApprovals.push(options.detail);
      return { response: 1 };
    };
  });
  const approvals = () => app.evaluate(() => globalThis.folderApprovals);
  await page.setViewportSize({ width: 1280, height: 800 });
  const shot = async (name) => { if (process.env.CI !== 'true') console.log('P9_SHOT ' + name + ' ' + (await page.screenshot()).toString('base64')); };
  const picker = page.locator('[data-slot="remote-folders"]');
  const press = async (id) => {
    await page.locator('[data-slot="sidebar-thread-card"]', { has: page.locator('[data-slot="thread-title"]', { hasText: 'chat ' + id }) }).click({ timeout: 20000 });
    await page.locator('[data-slot="send-remote"]').click({ timeout: 20000 });
  };
  const moved = async (id) => {
    await until(async () => (await listed(laptop, id))?.state === 'moved', 'the chat moved');
    const ask = page.locator('[data-slot="move-ask"]');
    await ask.waitFor({ timeout: 20000 });
    await ask.getByRole('button', { name: 'Stay here', exact: true }).click();
    await ask.waitFor({ state: 'detached' });
  };

  // The same folder is on the remote (one computer plays both): it goes there, no picker.
  const same = path.join(laptop.directory, 'experiments'), first = await chat(same, 'Bypass permissions');
  await press(first);
  await moved(first);
  assert.equal(await picker.isVisible(), false, 'no picker when the folder is there');
  assert.equal((await listed(server, first)).folder, same);
  assert.deepEqual(await approvals(), [], 'Bypass did not ask');
  console.log('PASS outside window: the same folder on the remote took the chat with no question');

  // Not usable there (inside the remote's own recovery folder): the picker, saying why, before anything freezes.
  const outside = path.join(server.recovery, 'experiments'), id = await chat(outside, 'Manual');
  await press(id);
  await picker.waitFor({ timeout: 20000 });
  assert.equal(await picker.locator('[data-slot="dialog-title"]').innerText(), 'Choose where the chat goes on the remote');
  await picker.getByText('Choose an existing folder on the remote.', { exact: true }).waitFor({ timeout: 10000 });
  await shot('outside-picker');
  await picker.getByRole('button', { name: 'Cancel' }).click();
  await page.waitForTimeout(800);
  assert.notEqual((await listed(laptop, id)).state, 'moving', 'Cancel froze it');
  assert.notEqual((await listed(laptop, id)).state, 'moved');
  assert.ok(!(await call(laptop, '/chat/events?after=0&only=' + id)).events.some((e) => e.type === 'moving'), 'Cancel froze it for a moment');
  assert.equal(await listed(server, id), undefined);
  console.log('PASS outside window: Cancel in the picker kept the chat here');
  // The native Send files/Send to remote review offers a narrower destination before comparing a whole drive.
  const wider = await page.evaluate(({ source, chatId }) => window.p9.xferPlan(source, '/', chatId), { source: outside, chatId: id });
  assert.deepEqual([wider.error, wider.chooseAgain], ['pick-folder', true]);
  const wide = await app.evaluate(() => globalThis.wideReview);
  assert.deepEqual(wide.buttons, ['Cancel', 'Choose a folder instead', 'Open whole drive']);
  assert.equal(wide.defaultId, 0);
  assert.equal(wide.cancelId, 0);
  assert.match(wide.detail, /The agent works in this whole drive[\s\S]*keys and saved logins/);
  assert.ok(wide.detail.includes('From: ' + outside + ' on ') && wide.detail.includes('\nTo: / on '), wide.detail);
  const wideShot = await app.evaluate(() => globalThis.wideShot);
  if (wideShot) console.log('P9_SHOT o787-native-transfer-wide-dark ' + wideShot);
  const landing = path.join(server.directory, 'landing');
  await mkdir(landing);
  await press(id);
  await picker.waitFor({ timeout: 20000 });
  await picker.getByLabel('Folder path').fill(landing);
  await picker.getByLabel('Folder path').press('Enter');
  await until(async () => (await picker.locator('[data-slot="folder-at"]').innerText()) === 'Lands in: ' + landing, 'the picker went to ' + landing);
  await picker.getByRole('button', { name: 'Select' }).click();
  await moved(id);
  assert.equal((await listed(server, id)).folder, landing);
  const confirmed = await approvals();
  assert.equal(confirmed.length, 1);
  assert.ok(confirmed[0].startsWith('From: ' + outside + ' on ') && confirmed[0].includes('\nTo: ' + landing + ' on '), confirmed[0]);
  assert.equal(await readFile(path.join(landing, 'notes.md'), 'utf8'), await readFile(path.join(outside, 'notes.md'), 'utf8'));
  console.log('PASS outside window: the picked folder got the files and the chat');
});

// ---- Item 33: Dev Focus in Server mode (threat model row 50). The server's daemon starts its editor server on editor.sock;
// the tunnel's second forward carries it, and a loopback relay on the laptop hands it to the same Dev Focus page as Local's.
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
// GET over a Unix socket, answering the status (the REH's token check: 403 without the token).
const socketGet = (socketPath, route) => new Promise((resolve, reject) => {
  const req = request({ socketPath, path: route, headers: { host: 'localhost' }, timeout: 10000 }, res => { res.resume(); resolve(res.statusCode); });
  req.on('error', reject); req.on('timeout', () => req.destroy(new Error('timeout'))); req.end();
});
const refused = async (socketPath, ms = 15000) => {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) if (await socketGet(socketPath, '/').then(() => false, () => true)) return true;
  return false;
};
// A daemon set up as the server: the editor server (the fixture, or the real one) on its PATH and P9_EDITOR_HOST.
const editorDaemon = (t, editor, env = { P9_EDITOR_HOST: editor.host }) => daemon(t, undefined, false, async () => ({ path: editor.path, env: { ...userBus(), ...env } }));

test('Server mode Dev Focus: the server\'s daemon runs one editor on editor.sock, the tunnel forwards it, the daemon\'s stop ends it', { skip, timeout: 120000 }, async (t) => {
  const editor = await editorFor();
  if (!editor) return t.skip('needs the editor server (P9_EDITOR_HOST, or the fixtures reh.tar.gz)');
  const instance = await editorDaemon(t, editor), s = await stage(instance);
  const server = await connectServer({ host: 'test-host', ssh: s.ssh, runtime: s.local });
  t.after(() => server.close());
  // One ssh, three forwards: the daemon's socket, the editor's and the macro preview's, all into the owner-only folder.
  const tunnel = (await s.calls()).find(c => c.argv.includes('-L'));
  assert.deepEqual(tunnel.argv.flatMap((arg, i) => (arg === '-L' ? [tunnel.argv[i + 1]] : [])), [
    path.join(server.state, 'daemon.sock') + ':' + path.join(s.server, 'p9-foundation', 'daemon.sock'),
    path.join(server.state, 'editor.sock') + ':' + path.join(s.server, 'p9-foundation', 'editor.sock'),
    path.join(server.state, 'pv.sock') + ':' + path.join(s.server, 'p9-foundation', 'pv.sock')]);
  // Desktop only and exact: the route takes {} and nothing else.
  assert.equal((await daemonRequest(server.state, 'POST', '/dev/editor', { path: '/' })).status, 400);
  const started = await daemonRequest(server.state, 'POST', '/dev/editor', {}, undefined, 60000);
  assert.equal(started.status, 200, JSON.stringify(started.body));
  assert.equal(started.body.commit, EDITOR_COMMIT);
  assert.match(started.body.token, /^[0-9a-f]{64}$/);
  assert.equal(await mode(path.join(instance.state, 'editor.sock')), 0o600, 'the editor socket on the server is owner-only');
  // Through the forward, the editor's own token check: refused without it, served with it.
  const forwarded = path.join(server.state, 'editor.sock');
  assert.equal(await socketGet(forwarded, '/'), 403);
  assert.notEqual(await socketGet(forwarded, '/?tkn=' + started.body.token), 403);
  // One editor per daemon: asking again gets the same one; Install is refused while it runs.
  assert.equal((await daemonRequest(server.state, 'POST', '/dev/editor', {}, undefined, 60000)).body.token, started.body.token);
  assert.equal((await daemonRequest(server.state, 'POST', '/dev/editor/install', {})).status, 409);
  // The dev view's writes into the editor's data folder are checked on the server: inside it yes, the workspace no.
  const writable = (file, kind = 'write') => daemonRequest(server.state, 'POST', '/dev/editor/writable', { path: file, kind }).then(r => r.body.ok);
  assert.equal(await writable(path.join(started.body.data, 'settings.json')), true);
  assert.equal(await writable(path.join(instance.workspace, 'note.txt')), false);
  assert.equal((await daemonRequest(server.state, 'POST', '/dev/editor/writable', { path: '/x', kind: 'write', more: 1 })).status, 400);
  // The editor runs as its own systemd service, so it would outlive the daemon: the daemon's stop ends it.
  instance.child.kill('SIGTERM');
  await once(instance.child, 'exit');
  assert.ok(await refused(path.join(instance.state, 'editor.sock')), 'the editor server still answers after the daemon stopped');
  console.log('PASS server editor: three forwards, one editor on a 0600 socket, token checked through the tunnel, writable checked there, ended with the daemon');
});

test('Dev Focus in Server mode, in the window: the unavailable page names the server, Install there, then the server\'s files open and save', { skip, timeout: 300000 }, async (t) => {
  const editor = await editorFor(), tarball = path.join(root, '_private', 'fixtures', 'reh.tar.gz');
  if (!editor || !existsSync(tarball) || process.arch !== 'x64') return t.skip('needs the fixtures reh.tar.gz (x64) and the editor server');
  // The download Install fetches, from loopback: the pinned x64 file itself.
  const files = createServer((req, res) => createReadStream(tarball).pipe(res)).listen(0, '127.0.0.1');
  await once(files, 'listening');
  t.after(() => files.close());
  // The server has no editor server yet (no P9_EDITOR_HOST: its own ~/.local/share/p9/codium-server, which is missing).
  const remote = await editorDaemon(t, editor, { P9_EDITOR_SERVER_URL: 'http://127.0.0.1:' + files.address().port + '/reh.tar.gz', P9_EDITOR_SERVER_SHA256: EDITOR_DOWNLOADS.x64[1] });
  const local = await daemon(t), s = await stage(remote);
  const profile = path.join(s.directory, 'profile');
  await mkdir(profile);
  await writeFile(path.join(profile, 'p9-server.json'), JSON.stringify({ host: 'test-host' }));
  await writeFile(path.join(remote.workspace, 'on-server.txt'), 'before\n');
  // This computer's editor server would be "missing" too: a Dev Focus that worked here could only be the server's.
  const env = { ...process.env, P9_SSH: s.ssh, XDG_RUNTIME_DIR: s.local, HOME: s.directory, P9_EDITOR_HOST: path.join(s.directory, 'no-editor-here') };
  delete env.ELECTRON_RUN_AS_NODE;
  const app = await _electron.launch({ args: [path.join(root, 'apps/desktop/start.cjs'), '--state', local.state, '--user-data-dir=' + profile], env, chromiumSandbox: true, timeout: 20000 });
  const proc = app.process();
  t.after(async () => { await Promise.race([app.close(), sleep(15000)]); proc.kill(); });
  const shell = await app.firstWindow();
  await shell.locator('[data-slot="daemon-status"]', { hasText: 'Connected to test-host' }).waitFor({ timeout: 30000 }); // not the badge: a window that asked while the tunnel came up reloads once it answers (shell-start.ts), and a key pressed before that is lost
  const devPage = () => app.waitForEvent('window', { predicate: page => page.url().startsWith('p9://dev/'), timeout: 60000 });
  let opened = devPage();
  await shell.keyboard.press('Control+2');
  let dev = await opened;
  // Missing on the server: the page says where, and Install acts there.
  await dev.locator('#cause').waitFor({ timeout: 60000 });
  assert.match(await dev.locator('#cause').textContent(), /not installed on the remote test-host\. It belongs in .*\.local\/share\/p9\/codium-server\./);
  assert.equal(await dev.locator('#install').textContent(), 'Install the editor server on the remote');
  await evidence(dev, 'c10-server-unavailable');
  opened = devPage();
  await dev.locator('#install').click();
  dev = await opened;
  const errors = []; dev.on('pageerror', error => errors.push(error.stack ?? error.message));
  await dev.waitForFunction(() => window.devFocusReady || document.querySelector('#cause')?.textContent, null, { timeout: 120000 });
  assert.equal(await dev.locator('#cause').count(), 0, await dev.locator('#cause').textContent().catch(() => ''));
  const config = await dev.evaluate(() => window.p9dev.config());
  assert.equal(config.server, 'test-host');
  assert.equal(config.workspace, remote.workspace);
  assert.ok(existsSync(path.join(remote.directory, '.local', 'share', 'p9', 'codium-server', 'product.json')), 'installed in the server\'s ~/.local/share/p9');
  // The server's file opens, and Ctrl+S saves it on the server, through the guarded save over the tunnel.
  await dev.evaluate(async () => {
    const { v, open } = window.devFocus, editor = await open('on-server.txt');
    await editor.edit(edit => edit.insert(new v.Position(0, 0), 'typed '));
  });
  await dev.evaluate(() => window.devFocus.v.commands.executeCommand('workbench.action.focusActiveEditorGroup'));
  await dev.keyboard.press('Control+s');
  const saved = path.join(remote.workspace, 'on-server.txt');
  for (let i = 0; i < 60 && (await readFile(saved, 'utf8')) === 'before\n'; i++) await sleep(250);
  assert.equal(await readFile(saved, 'utf8'), 'typed before\n', 'Ctrl+S saved the server\'s file');
  await evidence(dev, 'c10-server-dev-focus');
  assert.deepEqual(errors.filter(error => !/EAI_AGAIN|ENOTFOUND|ECONNREFUSED/.test(error)), []);
  // The server's daemon restarts (an update, a reboot, an idle stop) and its stop ends the editor, while the tunnel stays up.
  // An unsaved edit first: the page's hot-exit backup holds it (written about a second after the edit).
  await dev.evaluate(async () => {
    const { v, open } = window.devFocus, editor = await open('on-server.txt');
    await editor.edit(edit => edit.insert(new v.Position(0, 0), 'unsaved '));
  });
  await sleep(2500);
  await shell.keyboard.press('Control+1');
  remote.child.kill('SIGTERM');
  await once(remote.child, 'exit');
  assert.ok(await refused(path.join(remote.state, 'editor.sock')), 'the daemon\'s stop ended its editor');
  const second = await restart(t, remote, 'state-2');
  await rm(path.join(s.server, 'p9-foundation'), { recursive: true, force: true });
  await symlink(second.state, path.join(s.server, 'p9-foundation'));
  // Back to Dev Focus: the window asks the new daemon, gets a new editor and reloads the page onto it.
  opened = devPage();
  await shell.keyboard.press('Control+2');
  dev = await opened;
  await dev.waitForFunction(() => window.devFocusReady || document.querySelector('#cause')?.textContent, null, { timeout: 120000 });
  assert.equal(await dev.locator('#cause').count(), 0, await dev.locator('#cause').textContent().catch(() => ''));
  assert.notEqual((await dev.evaluate(() => window.p9dev.config())).token, config.token, 'a new editor, not the dead one');
  const kept = await dev.evaluate(async () => { const editor = await window.devFocus.open('on-server.txt'); return [editor.document.getText(), editor.document.isDirty]; });
  assert.deepEqual(kept, ['unsaved typed before\n', true], 'the unsaved edit came back, still unsaved');
  assert.equal(await readFile(saved, 'utf8'), 'typed before\n', 'nothing was saved on the server');
  await evidence(dev, 'c10-server-dev-focus-after-restart');
  console.log('PASS server Dev Focus in the window: missing names the server, Install there, the server\'s file opened and saved; after a server daemon restart a new editor, the unsaved edit kept');
});

test('O19 Dev Focus left open on a remote that went away and came back: the editor reloads onto the new one by itself', { skip, timeout: 240000 }, async (t) => {
  const editor = await editorFor();
  if (!editor) return t.skip('needs the editor server (P9_EDITOR_HOST, or the fixtures reh.tar.gz)');
  const remote = await editorDaemon(t, editor), local = await daemon(t), s = await stage(remote);
  const profile = path.join(s.directory, 'profile');
  await mkdir(profile);
  await writeFile(path.join(profile, 'p9-server.json'), JSON.stringify({ host: 'test-host' }));
  const env = { ...process.env, P9_SSH: s.ssh, XDG_RUNTIME_DIR: s.local, HOME: s.directory, P9_EDITOR_HOST: path.join(s.directory, 'no-editor-here') };
  delete env.ELECTRON_RUN_AS_NODE;
  const app = await _electron.launch({ args: [path.join(root, 'apps/desktop/start.cjs'), '--state', local.state, '--user-data-dir=' + profile], env, chromiumSandbox: true, timeout: 20000 });
  const proc = app.process();
  t.after(async () => { await Promise.race([app.close(), sleep(15000)]); proc.kill(); });
  const shell = await app.firstWindow();
  await shell.locator('[data-slot="daemon-status"]', { hasText: 'Connected to test-host' }).waitFor({ timeout: 30000 });
  const devPage = (timeout = 60000) => app.waitForEvent('window', { predicate: page => page.url().startsWith('p9://dev/'), timeout });
  const ready = async dev => {
    await dev.waitForFunction(() => window.devFocusReady || document.querySelector('#cause')?.textContent, null, { timeout: 120000 });
    assert.equal(await dev.locator('#cause').count(), 0, await dev.locator('#cause').textContent().catch(() => ''));
    return (await dev.evaluate(() => window.p9dev.config())).token;
  };
  let opened = devPage();
  await shell.keyboard.press('Control+2');
  let dev = await opened;
  const first = await ready(dev);
  const drop = async () => { for (const call of (await s.calls()).filter(c => c.argv.includes('-L'))) try { process.kill(call.pid, 'SIGTERM'); } catch {} };
  // A blip first: the tunnel drops and comes back, the remote's P9 and editor keep running. The page stays (no reload, so
  // nothing open is lost) and its editor answers again through the same local port.
  let reloaded = false; app.on('window', page => { if (page.url().startsWith('p9://dev/')) reloaded = true; });
  await drop();
  await shell.waitForFunction(() => window.p9.getStatus().then(s => s.status === 'ok'), null, { timeout: 60000, polling: 500 });
  await writeFile(path.join(remote.workspace, 'blip.txt'), 'after the blip\n');
  assert.equal(await dev.evaluate(async () => (await window.devFocus.open('blip.txt')).document.getText()), 'after the blip\n', 'the same page reads the remote again');
  assert.equal(reloaded, false, 'a blip does not reload the editor');
  // The remote goes away while Dev Focus stays open: its P9 stops (ending its editor) and the tunnel drops. Then it comes back,
  // with a new P9 (new credentials, a new editor when asked). Nothing is pressed here.
  remote.child.kill('SIGTERM');
  await once(remote.child, 'exit');
  const second = await restart(t, remote, 'state-2');
  await rm(path.join(s.server, 'p9-foundation'), { recursive: true, force: true });
  await symlink(second.state, path.join(s.server, 'p9-foundation'));
  opened = devPage(90000);
  await drop();
  const token = await ready(await opened);
  assert.notEqual(token, first, 'a new editor, not the dead one');
  console.log('PASS O19: the editor left open came back by itself after the remote went away and came back');
});

test('O19 Dev Focus opened while the remote is away says so, then opens by itself when the remote is back', { skip, timeout: 240000 }, async (t) => {
  const editor = await editorFor();
  if (!editor) return t.skip('needs the editor server (P9_EDITOR_HOST, or the fixtures reh.tar.gz)');
  const remote = await editorDaemon(t, editor), local = await daemon(t), s = await stage(remote);
  const profile = path.join(s.directory, 'profile');
  await mkdir(profile);
  await writeFile(path.join(profile, 'p9-server.json'), JSON.stringify({ host: 'test-host' }));
  const env = { ...process.env, P9_SSH: s.ssh, XDG_RUNTIME_DIR: s.local, HOME: s.directory, P9_EDITOR_HOST: path.join(s.directory, 'no-editor-here') };
  delete env.ELECTRON_RUN_AS_NODE;
  const app = await _electron.launch({ args: [path.join(root, 'apps/desktop/start.cjs'), '--state', local.state, '--user-data-dir=' + profile], env, chromiumSandbox: true, timeout: 20000 });
  const proc = app.process();
  t.after(async () => { await Promise.race([app.close(), sleep(15000)]); proc.kill(); });
  const shell = await app.firstWindow();
  await shell.locator('[data-slot="daemon-status"]', { hasText: 'Connected to test-host' }).waitFor({ timeout: 30000 });
  const devPage = (timeout = 60000) => app.waitForEvent('window', { predicate: page => page.url().startsWith('p9://dev/'), timeout });
  // The remote goes away (its P9 stops, the tunnel drops), then Dev Focus is opened: its page says it cannot reach it.
  remote.child.kill('SIGTERM');
  await once(remote.child, 'exit');
  for (const call of (await s.calls()).filter(c => c.argv.includes('-L'))) try { process.kill(call.pid, 'SIGTERM'); } catch {}
  await shell.waitForFunction(() => window.p9.getStatus().then(s => s.status !== 'ok'), null, { timeout: 30000, polling: 250 });
  let opened = devPage();
  await shell.keyboard.press('Control+2');
  const down = await opened;
  await down.locator('#cause').waitFor({ timeout: 60000 });
  // It comes back. Dev Focus is still the one shown, and nothing is pressed.
  const second = await restart(t, remote, 'state-2');
  await rm(path.join(s.server, 'p9-foundation'), { recursive: true, force: true });
  await symlink(second.state, path.join(s.server, 'p9-foundation'));
  opened = devPage(120000);
  const dev = await opened;
  await dev.waitForFunction(() => window.devFocusReady || document.querySelector('#cause')?.textContent, null, { timeout: 120000 });
  assert.equal(await dev.locator('#cause').count(), 0, await dev.locator('#cause').textContent().catch(() => ''));
  assert.equal((await dev.evaluate(() => window.p9dev.config())).server, 'test-host');
  console.log('PASS O19: Dev Focus opened while the remote was away opened by itself when it came back');
});

test('O19 FIX1 Dev Focus whose failed open is still loading when the remote comes back opens by itself once it ends', { skip, timeout: 240000 }, async (t) => {
  const editor = await editorFor();
  if (!editor) return t.skip('needs the editor server (P9_EDITOR_HOST, or the fixtures reh.tar.gz)');
  const remote = await editorDaemon(t, editor), local = await daemon(t), s = await stage(remote);
  const profile = path.join(s.directory, 'profile');
  await mkdir(profile);
  await writeFile(path.join(profile, 'p9-server.json'), JSON.stringify({ host: 'test-host' }));
  const env = { ...process.env, P9_SSH: s.ssh, XDG_RUNTIME_DIR: s.local, HOME: s.directory, P9_EDITOR_HOST: path.join(s.directory, 'no-editor-here') };
  delete env.ELECTRON_RUN_AS_NODE;
  const app = await _electron.launch({ args: [path.join(root, 'apps/desktop/start.cjs'), '--state', local.state, '--user-data-dir=' + profile], env, chromiumSandbox: true, timeout: 20000 });
  const proc = app.process();
  t.after(async () => { await Promise.race([app.close(), sleep(15000)]); proc.kill(); });
  const shell = await app.firstWindow();
  await shell.locator('[data-slot="daemon-status"]', { hasText: 'Connected to test-host' }).waitFor({ timeout: 30000 });
  // The remote goes away (its P9 stops, the tunnel drops).
  remote.child.kill('SIGTERM');
  await once(remote.child, 'exit');
  for (const call of (await s.calls()).filter(c => c.argv.includes('-L'))) try { process.kill(call.pid, 'SIGTERM'); } catch {}
  await shell.waitForFunction(() => window.p9.getStatus().then(s => s.status !== 'ok'), null, { timeout: 30000, polling: 250 });
  // The next Dev Focus page load is held in main: the open has already failed, its error page is still loading.
  await app.evaluate(({ webContents }) => {
    const proto = Object.getPrototypeOf(webContents.getAllWebContents()[0]), load = proto.loadURL;
    proto.loadURL = function (url, ...rest) {
      if (!url.startsWith('p9://dev/') || globalThis.p9Held) return load.call(this, url, ...rest);
      globalThis.p9Held = 'held';
      return new Promise(resolve => { globalThis.p9Release = resolve; }).then(() => load.call(this, url, ...rest));
    };
  });
  await shell.keyboard.press('Control+2');
  for (let i = 0; i < 120 && await app.evaluate(() => globalThis.p9Held) !== 'held'; i++) await sleep(250);
  assert.equal(await app.evaluate(() => globalThis.p9Held), 'held', 'the failed open reached its page load');
  // It comes back while that open is still running, and the window is connected again before the page finishes.
  const second = await restart(t, remote, 'state-2');
  await rm(path.join(s.server, 'p9-foundation'), { recursive: true, force: true });
  await symlink(second.state, path.join(s.server, 'p9-foundation'));
  await shell.waitForFunction(() => window.p9.getStatus().then(s => s.status === 'ok'), null, { timeout: 60000, polling: 250 });
  await sleep(1000);
  await app.evaluate(() => globalThis.p9Release());
  // Nothing is pressed: the editor opens on the remote that came back, and only that page is left.
  const devPages = () => app.windows().filter(page => page.url().startsWith('p9://dev/'));
  let ready = null;
  for (let i = 0; i < 480 && !ready; i++) {
    for (const page of devPages()) if (await page.evaluate(() => !!window.devFocusReady).catch(() => false)) ready = page;
    if (!ready) await sleep(250);
  }
  assert.ok(ready, 'the editor opened by itself: ' + await Promise.all(devPages().map(page => page.locator('#cause').textContent().catch(() => '')))); 
  assert.equal(await ready.locator('#cause').count(), 0);
  assert.equal((await ready.evaluate(() => window.p9dev.config())).server, 'test-host');
  await sleep(3000);
  assert.equal(devPages().length, 1, 'one Dev Focus page, no stale error page left');
  console.log('PASS O19 FIX1: a failed open still loading when the remote came back ended, then the editor opened by itself');
});

test('O19 FIX2 an older Dev Focus open still running while a newer one is shown: a reconnect waits for it, and it changes nothing', { skip, timeout: 240000 }, async (t) => {
  const editor = await editorFor();
  if (!editor) return t.skip('needs the editor server (P9_EDITOR_HOST, or the fixtures reh.tar.gz)');
  const remote = await editorDaemon(t, editor), local = await daemon(t), s = await stage(remote);
  const profile = path.join(s.directory, 'profile');
  await mkdir(profile);
  await writeFile(path.join(profile, 'p9-server.json'), JSON.stringify({ host: 'test-host' }));
  const env = { ...process.env, P9_SSH: s.ssh, XDG_RUNTIME_DIR: s.local, HOME: s.directory, P9_EDITOR_HOST: path.join(s.directory, 'no-editor-here') };
  delete env.ELECTRON_RUN_AS_NODE;
  const app = await _electron.launch({ args: [path.join(root, 'apps/desktop/start.cjs'), '--state', local.state, '--user-data-dir=' + profile], env, chromiumSandbox: true, timeout: 20000 });
  const proc = app.process();
  t.after(async () => { await Promise.race([app.close(), sleep(15000)]); proc.kill(); });
  const shell = await app.firstWindow();
  await shell.locator('[data-slot="daemon-status"]', { hasText: 'Connected to test-host' }).waitFor({ timeout: 30000 });
  // Open A: its page load is held in main, so A is still running.
  await app.evaluate(({ webContents }) => {
    const proto = Object.getPrototypeOf(webContents.getAllWebContents()[0]), load = proto.loadURL;
    proto.loadURL = function (url, ...rest) {
      if (!url.startsWith('p9://dev/') || globalThis.p9Held) return load.call(this, url, ...rest);
      globalThis.p9Held = this;
      return new Promise(resolve => { globalThis.p9Release = resolve; }).then(() => load.call(this, url, ...rest));
    };
  });
  await shell.keyboard.press('Control+2');
  for (let i = 0; i < 120 && !await app.evaluate(() => !!globalThis.p9Held); i++) await sleep(250);
  assert.ok(await app.evaluate(() => !!globalThis.p9Held), 'open A reached its page load');
  // A's page crashes (the renderer-gone path), so the next show starts open B while A is still running. B opens the editor.
  const opened = app.waitForEvent('window', { predicate: page => page.url().startsWith('p9://dev/'), timeout: 90000 });
  await app.evaluate(() => globalThis.p9Held.emit('render-process-gone', {}, { reason: 'crashed', exitCode: 1 }));
  await shell.keyboard.press('Control+1');
  await shell.keyboard.press('Control+2');
  const dev = await opened;
  await dev.waitForFunction(() => window.devFocusReady || document.querySelector('#cause')?.textContent, null, { timeout: 120000 });
  assert.equal(await dev.locator('#cause').count(), 0, await dev.locator('#cause').textContent().catch(() => ''));
  const token = (await dev.evaluate(() => window.p9dev.config())).token;
  // The tunnel drops and comes back (the remote's P9 and editor keep running) while A is still held.
  let reloaded = 0; app.on('window', page => { if (page.url().startsWith('p9://dev/')) reloaded++; });
  const tunnels = async () => (await s.calls()).filter(c => c.argv.includes('-L'));
  const before = (await tunnels()).length;
  for (const call of await tunnels()) try { process.kill(call.pid, 'SIGTERM'); } catch {}
  for (let i = 0; i < 120 && (await tunnels()).length === before; i++) await sleep(250);
  await shell.waitForFunction(() => window.p9.getStatus().then(s => s.status === 'ok'), null, { timeout: 60000, polling: 500 });
  await sleep(1000);
  // Main still answers (no endless wait on B's finished open), and A ends.
  const answered = await Promise.race([app.evaluate(() => { globalThis.p9Release(); return 'answered'; }), sleep(20000).then(() => 'main did not answer')]);
  assert.equal(answered, 'answered');
  await sleep(3000);
  // A, ended late, changed nothing: B's page is the one shown, on the same editor, and nothing reloaded.
  const pages = app.windows().filter(page => page.url().startsWith('p9://dev/'));
  assert.ok(pages.length === 1 && pages[0] === dev, 'only B\'s page is left: ' + pages.length);
  assert.equal(await dev.evaluate(() => !!window.devFocusReady), true);
  assert.equal(await dev.locator('#cause').count(), 0);
  assert.equal((await dev.evaluate(() => window.p9dev.config())).token, token, 'the same editor');
  assert.equal(reloaded, 0, 'no reload');
  console.log('PASS O19 FIX2: a reconnect with an older open still running waited for it; it ended without touching the page shown');
});

test('Dev Focus\'s page when the editor server cannot start: no systemd user session says what to do', { skip, timeout: 120000 }, async (t) => {
  const editor = await editorFor();
  if (!editor) return t.skip('needs the editor server (P9_EDITOR_HOST, or the fixtures reh.tar.gz)');
  const local = await daemon(t), dir = await mkdtemp(path.join(os.tmpdir(), 'p9-nobus-'));
  // What systemd-run prints with no user manager to talk to (su, sudo, an ssh login on a server without lingering).
  await writeFile(path.join(dir, 'systemd-run'), '#!/bin/sh\necho "Failed to connect to user scope bus via local transport: $DBUS_SESSION_BUS_ADDRESS and $XDG_RUNTIME_DIR not defined" >&2\nexit 1\n', { mode: 0o755 });
  const env = { ...process.env, HOME: dir, PATH: dir + ':' + process.env.PATH, P9_EDITOR_HOST: editor.host };
  delete env.ELECTRON_RUN_AS_NODE;
  const app = await _electron.launch({ args: [path.join(root, 'apps/desktop/start.cjs'), '--state', local.state, '--user-data-dir=' + path.join(dir, 'profile')], env, chromiumSandbox: true, timeout: 20000 });
  const proc = app.process();
  t.after(async () => { await Promise.race([app.close(), sleep(15000)]); proc.kill(); });
  const shell = await app.firstWindow();
  await shell.locator('[data-slot="bell"]').waitFor();
  const opened = app.waitForEvent('window', { predicate: page => page.url().startsWith('p9://dev/'), timeout: 60000 });
  await shell.keyboard.press('Control+2');
  const dev = await opened;
  await dev.locator('#cause').waitFor({ timeout: 60000 });
  const cause = await dev.locator('#cause').textContent();
  assert.match(cause, /this computer has no systemd user session/);
  assert.match(cause, /loginctl enable-linger/);
  assert.equal(await dev.locator('#install').count(), 0, 'Install would not fix a missing user session');
  await evidence(dev, 'c10-no-user-session');
  console.log('PASS unavailable page: no user session named, with what to do, and no Install button');
});

// The machine menu's live state (threat model row 50, c23 adds): remotes saved here and the last one used are probed over ssh
// as the menu opens, at most once per 30 s each; a ~/.ssh/config host never saved or used is not, and the IPC refuses it.
test('Machine menu probes: saved remotes read P9 running, P9 not running or Unreachable; config-only hosts are not asked', { skip, timeout: 90000 }, async (t) => {
  const local = await daemon(t), remote = await daemon(t), s = await stage(remote);
  const profile = path.join(s.directory, 'profile'), home = path.join(s.directory, 'home');
  await mkdir(profile); await mkdir(path.join(home, '.ssh'), { recursive: true });
  await writeFile(path.join(home, '.ssh', 'config'), 'Host from-config\n  HostName 192.0.2.1\n');
  await writeFile(path.join(profile, 'p9-server.json'), JSON.stringify({ host: null, last: 'no-p9-box', remotes: ['test-host', 'unreachable-box'] }));
  const env = { ...process.env, HOME: home, P9_SSH: s.ssh, XDG_RUNTIME_DIR: s.local }; delete env.ELECTRON_RUN_AS_NODE;
  const app = await _electron.launch({ args: [path.join(root, 'apps/desktop/start.cjs'), '--state', local.state, '--user-data-dir=' + profile], env, chromiumSandbox: true, timeout: 20000 });
  local.beforeStop(() => closeApp(app));
  const page = await app.firstWindow();
  await page.locator('[data-slot="daemon-status"]').waitFor({ timeout: 20000 });
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1400, 900));
  const shot = async (name) => { if (process.env.CI !== 'true') console.log('P9_SHOT ' + name + ' ' + (await page.screenshot({ animations: 'disabled' })).toString('base64')); };
  const want = { 'no-p9-box': 'P9 not running', 'test-host': 'P9 running', 'unreachable-box': 'Unreachable' };
  // A config-only host is never checked, so it says nothing (not "Not connected", which read as P9 down there).
  const settled = async () => {
    const row = (h) => page.getByRole('menuitem').filter({ has: page.locator('span.truncate', { hasText: new RegExp('^' + reEsc(h) + '$') }) });
    for (const [h, say] of Object.entries(want)) await row(h).locator('span.text-xs', { hasText: say }).waitFor({ timeout: 15000 });
    assert.equal(await row('from-config').locator('span.text-xs').count(), 0);
  };
  const probes = async () => (await s.calls()).filter((c) => c.argv.includes('ConnectTimeout=4')).map((c) => c.argv.at(-2)).sort();
  await cardsOn(page);
  for (const open of ['first', 'again']) {
    await page.locator('[data-slot="workspace-server"]').click();
    await settled();
    await shot('c23-machine-probe-' + open);
    await page.keyboard.press('Escape');
    await page.locator('[role="menu"]').waitFor({ state: 'detached' });
  }
  // Three probes in all: the second open, within 30 s, used the cached answers; from-config was never asked.
  assert.deepEqual(await probes(), ['no-p9-box', 'test-host', 'unreachable-box']);
  assert.deepEqual(await page.evaluate(() => Promise.all(['from-config', 'somewhere-else', '-oProxyCommand=x'].map((h) => window.p9.remoteState(h).then(() => 'taken', (e) => e.message.includes('ipc-sender-refused'))))), [true, true, true]);
  console.log('PASS machine menu probes');
});

// Review 2 M2: ssh shares a login only through our own real folder; anything else at that path (here a file, as another
// user's folder would be) means ControlPath=none, so no socket there can answer as the server.
test('M2: the control folder is used only when it is our own folder', { skip: process.platform === 'win32' }, async (t) => {
  const run = await mkdtemp(path.join(os.tmpdir(), 'p9-control-')), uid = process.getuid();
  t.after(() => rm(run, { recursive: true, force: true }));
  const options = () => JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e',
    'import { sshOptions } from "./apps/desktop/remote.mjs"; console.log(JSON.stringify(sshOptions()))'], { cwd: root, env: { ...process.env, XDG_RUNTIME_DIR: run } }));
  const dir = path.join(run, 'p9-ssh-' + uid);
  assert.ok(options().includes('ControlPath=' + dir + '/%C'), 'made and used');
  assert.equal((await stat(dir)).mode & 0o777, 0o700);
  await chmod(dir, 0o755);
  assert.ok(options().includes('ControlPath=' + dir + '/%C'), 'ours, mode put back');
  assert.equal((await stat(dir)).mode & 0o777, 0o700);
  await rm(dir, { recursive: true }); await writeFile(dir, '');
  assert.ok(options().includes('ControlPath=none'), 'not a folder: no sharing');
  console.log('PASS M2: own folder used (0700), a file at that path gives ControlPath=none');
});

// No ssh program on this computer is said as ssh-missing (with how to install it), not as an unreachable
// remote, and is not retried on a timer. A connection that drops on its own is a notification; a disconnect or a quit is not.
test('ssh-missing, and a dropped connection is a notification', { timeout: 10000 }, async () => {
  const runtime = await mkdtemp(path.join(os.tmpdir(), 'p9-nossh-'));
  await assert.rejects(connectServer({ host: 'remote-a', ssh: path.join(runtime, 'no-such-ssh'), runtime }), { message: 'ssh-missing' });
  // In the window: the next test (Before F10 and O12; these were text checks of main.mjs and controller.mjs).
  const shell = await readFile(path.join(root, 'apps/web/src/daemon-label.mjs'), 'utf8'); // the words both status bars share
  assert.match(shell, /'ssh-missing': 'This computer has no ssh program[^']*Try again\.'/);
  await rm(runtime, { recursive: true, force: true });
  console.log('PASS ssh-missing: a missing ssh program names itself; drops notify');
});

// The same in the real app. No ssh program is not tried again on a timer: an ssh that appears later runs only on Try again.
// A tunnel that drops and comes back at once says nothing (D20); one still down 30 s later is an alert, kept in the
// Notification Center. The test shortens main's 30 s timer to 4 s (the delay main asks for is checked).
test('Server mode in the window: ssh-missing waits for Try again; a blip is quiet, a drop still down is an alert', { skip, timeout: 180000 }, async (t) => {
  const local = await daemon(t), remote = await daemon(t), s = await stage(remote);
  const profile = path.join(s.directory, 'profile'), ssh = path.join(s.directory, 'ssh-later'), down = path.join(s.directory, 'down'), q = (v) => "'" + v + "'";
  await mkdir(profile);
  await writeFile(path.join(profile, 'p9-server.json'), JSON.stringify({ host: 'test-host' }));
  const env = { ...process.env, P9_SSH: ssh, XDG_RUNTIME_DIR: s.local }; delete env.ELECTRON_RUN_AS_NODE;
  const began = Date.now(), app = await _electron.launch({ args: [path.join(root, 'apps/desktop/start.cjs'), '--state', local.state, '--user-data-dir=' + profile], env, chromiumSandbox: true, timeout: 20000 });
  local.beforeStop(() => closeApp(app));
  const page = await app.firstWindow();
  await page.locator('[data-slot="daemon-status"]').waitFor();
  const until = async (what, ok, ms = 20000) => {
    let last;
    for (const end = Date.now() + ms; Date.now() < end; await new Promise((resolve) => setTimeout(resolve, 250))) if (ok(last = await what().catch((error) => error.message))) return last;
    assert.fail(JSON.stringify(last));
  };
  const status = () => page.evaluate(() => window.p9.getStatus());
  await until(status, (u) => u?.error === 'ssh-missing');
  await writeFile(ssh, '#!/bin/sh\n[ -e ' + q(down) + ' ] && exit 255\nexec ' + q(s.ssh) + ' "$@"\n');
  await chmod(ssh, 0o755);
  // Timed retries start 1 s apart and double, so the next would come within the time already gone since the first try, plus 1 s.
  await new Promise((resolve) => setTimeout(resolve, Math.min(Date.now() - began, 30000) + 2000));
  assert.deepEqual(await s.calls(), [], 'no timed retry');
  await switchServer(page, 'test-host'); // Try again (the window reloads onto the remote)
  await page.locator('[data-slot="bell"]').waitFor({ timeout: 20000 });
  await until(status, (u) => u?.status === 'ok');
  const drops = async () => {
    await page.keyboard.press('Control+Shift+N');
    const center = page.locator('[data-slot="notification-center"]');
    await center.waitFor({ timeout: 5000 });
    // Each row's text, and whether its level says bad.
    const said = await center.locator('[data-slot="center-notice"]', { hasText: 'Lost the connection to test-host' }).evaluateAll((rows) => rows.map((row) => [row.innerText, row.dataset.level === 'bad']));
    await page.keyboard.press('Escape');
    await center.waitFor({ state: 'detached' });
    return said;
  };
  // main's dropped events to the window, counted (the window reloads on a switch; its webContents stays).
  await app.evaluate(({ BrowserWindow }) => {
    const wc = BrowserWindow.getAllWindows()[0].webContents, send = wc.send.bind(wc);
    globalThis.__dropped = 0; wc.send = (channel, u, ...rest) => { if (channel === 'p9:server-update' && u?.phase === 'dropped') globalThis.__dropped++; return send(channel, u, ...rest); };
  });
  await app.evaluate(() => { const set = globalThis.setTimeout; globalThis.__asked = 0; globalThis.setTimeout = (f, ms, ...a) => { if (ms === 30000) { globalThis.__asked++; ms = 4000; } return set(f, ms, ...a); }; });
  const tunnel = async () => (await s.calls()).findLast((c) => c.argv.includes('-L')).pid;
  // A blip: the tunnel ends and the next one connects at once. Nothing is said, also after the 30 s.
  const first = await tunnel();
  process.kill(first, 'SIGTERM');
  await until(async () => [await tunnel(), (await status()).status], ([pid, up]) => pid !== first && up === 'ok');
  assert.equal(await app.evaluate(() => globalThis.__asked), 1, 'a drop waits 30 s before it says anything');
  await new Promise((resolve) => setTimeout(resolve, 5000));
  assert.deepEqual(await drops(), [], 'a blip says nothing');
  // Down for good: ssh cannot reach it any more. After the 30 s it is an alert.
  await writeFile(down, '');
  process.kill(await tunnel(), 'SIGTERM');
  const said = await until(drops, (d) => d?.length === 1);
  assert.ok(said[0][0].includes('Lost the connection to test-host for 30 seconds. P9 keeps trying to connect again.') && said[0][1], JSON.stringify(said));
  // Back up, down again, and a switch to This computer before the 30 s: that drop is not told (the switch starts a new attempt).
  await rm(down);
  await until(status, (u) => u?.status === 'ok', 40000);
  await writeFile(down, '');
  process.kill(await tunnel(), 'SIGTERM');
  await until(status, (u) => u?.status !== 'ok');
  await switchServer(page, null);
  await new Promise((resolve) => setTimeout(resolve, 5000));
  assert.equal(await app.evaluate(() => globalThis.__dropped), 1, 'one dropped event for the drop, none later, none after the switch');
  console.log('PASS drop in the window: ssh-missing waits for Try again; a blip is quiet, a drop still down is an alert');
});

// O250: the editor keeps its place. Files open and a folder expanded in the server's Dev Focus are still there after time in
// Chat focus, after going to This computer and back to the remote (not closed), after P9 there restarts (an update, an idle
// stop), and after P9 here restarts: the workbench keeps them per workspace, and the workspace is the same each time.
// O258: the same for this computer's own editor through a restart of P9 here.
test('O250 Dev Focus on a remote keeps its open files and file tree through Chat focus, This computer and back, and restarts; O258 on this computer too', { skip, timeout: 540000 }, async (t) => {
  const editor = await editorFor();
  if (!editor) return t.skip('needs the editor server (P9_EDITOR_HOST, or the fixtures reh.tar.gz)');
  const remote = await editorDaemon(t, editor), local = await editorDaemon(t, editor), s = await stage(remote); // O258 opens Dev here too: the local daemon needs the user bus
  const profile = path.join(s.directory, 'profile');
  await mkdir(profile); await mkdir(path.join(remote.workspace, 'sub'));
  await writeFile(path.join(profile, 'p9-server.json'), JSON.stringify({ host: 'test-host', remotes: ['test-host'] }));
  for (const name of ['a.txt', 'b.txt', 'sub/inner.txt']) await writeFile(path.join(remote.workspace, name), name + '\n');
  // PATH: this computer's editor (O258) starts through the same systemd-run as the remote's (a stand-in in the dev space).
  const env = { ...process.env, PATH: editor.path, P9_SSH: s.ssh, XDG_RUNTIME_DIR: s.local, HOME: s.directory, P9_EDITOR_HOST: editor.host };
  delete env.ELECTRON_RUN_AS_NODE;
  // The desktop's runtime folder is the stand-in ssh's (s.local), where systemd-run --user looks for the user manager first:
  // this computer's editor (O258) finds the real bus and manager there through links (CI; a desktop login has its own).
  const runtime = userBus().XDG_RUNTIME_DIR;
  for (const name of ['bus', 'systemd']) if (runtime && existsSync(path.join(runtime, name))) await symlink(path.join(runtime, name), path.join(s.local, name));
  let app, shell;
  // The port the remote's name picks is taken by something else at the first open, then freed: the restart below still
  // opens on the port the editor first got (review: a fallback port given back at the next start lost the place).
  const holder = createServer().listen(20000 + createHash('sha256').update('test-host').digest().readUInt16BE(0) % 12000, '127.0.0.1');
  await once(holder, 'listening');
  t.after(() => holder.close());
  // on: the machine P9 opens on, '' for this computer.
  const launch = async (on = 'test-host') => {
    app = await _electron.launch({ args: [path.join(root, 'apps/desktop/start.cjs'), '--state', local.state, '--user-data-dir=' + profile], env, chromiumSandbox: true, timeout: 20000 });
    const mine = app, proc = app.process();
    t.after(async () => { await Promise.race([mine.close(), sleep(15000)]); proc.kill(); });
    shell = await app.firstWindow();
    // Connected, not the badge: a window that asked while the tunnel came up reloads once it answers, and eats a key pressed before.
    if (on) await shell.locator('[data-slot="daemon-status"]', { hasText: 'Connected to ' + on }).waitFor({ timeout: 30000 });
    else await shell.locator('[data-slot="bell"]').waitFor({ timeout: 30000 });
  };
  const badge = (host) => shell.locator('[data-slot="daemon-status"]', { hasText: host ? 'Connected to ' + host : 'Daemon connected' }).waitFor({ timeout: 30000 });
  // Dev Focus shown, on the remote's editor (or this computer's, '') and ready (not the page it replaces, nor the unavailable page).
  const devFocus = async (want = 'test-host') => {
    await shell.keyboard.press('Control+2');
    for (let i = 0; ; i++) {
      const dev = app.windows().find(page => page.url().startsWith('p9://dev/'));
      const on = await dev?.evaluate(async () => window.devFocusReady ? (await window.p9dev.config()).server ?? '' : null).catch(() => null);
      if (on === want) return dev;
      if (i === 240) assert.fail('Dev Focus did not open on ' + (want || 'this computer') + ': ' + await dev?.locator('#cause').textContent().catch(() => ''));
      await sleep(500);
    }
  };
  const openSome = d => d.evaluate(async () => {
    const { v, open, root } = window.devFocus;
    await open('a.txt'); await open('b.txt');
    await v.commands.executeCommand('workbench.view.explorer');
    await v.commands.executeCommand('revealInExplorer', v.Uri.joinPath(v.Uri.parse(root.toString()), 'sub', 'inner.txt'));
  });
  // What the editor shows: its tabs, and the file tree's rows (inner.txt only while sub is expanded).
  const place = d => d.evaluate(() => ({ tabs: window.devFocus.v.window.tabGroups.all.flatMap(g => g.tabs.map(tab => tab.label)).sort(),
    tree: [...document.querySelectorAll('.explorer-folders-view .monaco-list-row')].map(row => row.textContent.trim()).filter(Boolean) }));
  const want = { tabs: ['a.txt', 'b.txt'], tree: ['a.txt', 'b.txt', 'note.txt', 'sub', 'inner.txt'] };
  const kept = async (d, what) => {
    let got;
    for (let i = 0; i < 60; i++) { got = await place(d).catch(() => null); if (got && want.tabs.every(x => got.tabs.includes(x)) && want.tree.every(x => got.tree.includes(x))) return; await sleep(500); }
    assert.fail(what + ': the editor lost its place, it shows ' + JSON.stringify(got));
  };
  await launch();
  let dev = await devFocus();
  await openSome(dev);
  await kept(dev, 'before');
  const first = (await dev.evaluate(() => window.p9dev.config())).port;
  assert.notEqual(first, holder.address().port, 'the taken port is passed over');
  holder.close();
  // Chat focus for a while, then back.
  await shell.keyboard.press('Control+1');
  await sleep(10000);
  await kept(dev = await devFocus(), 'after Chat focus');
  // This computer, then the remote again (it was left running, not closed).
  await shell.keyboard.press('Control+1');
  await cardsOn(shell);
  await shell.locator('[data-slot="workspace-server"]').click();
  await shell.locator('[data-slot="server-row"]').first().click();
  await badge();
  await cardsOn(shell);
  await shell.locator('[data-slot="workspace-server"]').click();
  await shell.locator('[data-slot="server-row"]', { hasText: 'test-host' }).click();
  await badge('test-host');
  await kept(dev = await devFocus(), 'after This computer and back');
  // P9 there restarts while Chat focus is shown (its stop ends the editor); back in Dev Focus the page loads onto the new editor.
  const port = (await dev.evaluate(() => window.p9dev.config())).port;
  await shell.keyboard.press('Control+1');
  remote.child.kill('SIGTERM');
  await once(remote.child, 'exit');
  const second = await restart(t, remote, 'state-2');
  await rm(path.join(s.server, 'p9-foundation'), { recursive: true, force: true });
  await symlink(second.state, path.join(s.server, 'p9-foundation'));
  const fresh = app.waitForEvent('window', { predicate: page => page.url().startsWith('p9://dev/'), timeout: 120000 });
  await devFocus(); // shown again: it asks P9 there for its editor, and a new one loads a new page
  dev = await fresh;
  await dev.waitForFunction(() => window.devFocusReady || document.querySelector('#cause')?.textContent, null, { timeout: 120000 });
  await kept(dev, 'after P9 on the remote restarted');
  // P9 here restarts (an install, a reboot).
  await app.close();
  await launch();
  dev = await devFocus();
  const now = (await dev.evaluate(() => window.p9dev.config())).port;
  await kept(dev, 'after P9 here restarted (editor port ' + port + ', now ' + now + ')');
  assert.equal(now, first, 'the editor port the remote first got, though the one its name picks is free now');
  // O258: this computer's editor, on its own port picked the same way (from '', its fixed name), taken at the first start
  // and freed, as above: P9 here restarts, and the editor opens on the port it first got, with its place.
  await mkdir(path.join(local.workspace, 'sub'));
  for (const name of ['a.txt', 'b.txt', 'sub/inner.txt']) await writeFile(path.join(local.workspace, name), name + '\n');
  const here = createServer().listen(20000 + createHash('sha256').update('').digest().readUInt16BE(0) % 12000, '127.0.0.1');
  await once(here, 'listening');
  t.after(() => here.close());
  await shell.keyboard.press('Control+1');
  await cardsOn(shell);
  await shell.locator('[data-slot="workspace-server"]').click();
  await shell.locator('[data-slot="server-row"]').first().click();
  await badge();
  dev = await devFocus('');
  await openSome(dev);
  await kept(dev, 'this computer, before');
  const mine = (await dev.evaluate(() => window.p9dev.config())).port;
  assert.notEqual(mine, here.address().port, 'the taken port is passed over');
  assert.notEqual(mine, first, 'not the remote\'s kept port');
  here.close();
  // Quit 1 s after the open (the open files are saved 100 ms after they change, then written): no shutdown code is involved.
  await sleep(1000);
  await app.close();
  await launch('');
  dev = await devFocus('');
  const again = (await dev.evaluate(() => window.p9dev.config())).port;
  await kept(dev, 'this computer, after P9 here restarted (editor port ' + mine + ', now ' + again + ')');
  assert.equal(again, mine, 'the editor port this computer first got, though the one its name picks is free now');
  console.log('PASS O250 and O258: the editor keeps its place on the remote and on this computer, editor ports ' + first + ' and ' + mine);
});
