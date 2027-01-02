import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron } from '@playwright/test';
import { closeApp } from './helpers.mjs';
import { publicAgents } from '../apps/server/agents.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
test('Phase 4: real sandboxed Electron and its bridge boundary, on /next', { timeout: 90000 }, async () => {
  const profile = await mkdtemp(path.join(os.tmpdir(), 'p9-desktop-'));
  const env = { ...process.env, P9_SAMPLE_DATA: '1', P9_NEXT: '1' }; delete env.ELECTRON_RUN_AS_NODE;
  const application = await _electron.launch({ args: [path.join(root, 'apps/desktop/start.cjs'), '--user-data-dir=' + profile], env, chromiumSandbox: true, timeout: 15000 });
  try {
    const page = await application.firstWindow({ timeout: 15000 });
    const errors = []; page.on('pageerror', error => errors.push(error.message));
    await page.waitForSelector('#boot', { state: 'detached', timeout: 30000 }); // /next has mounted
    const preferences = await application.evaluate(({ BrowserWindow }) => {
      const window = BrowserWindow.getAllWindows()[0];
      return { preferences: window.webContents.getLastWebPreferences(), args: process.argv, pid: window.webContents.getOSProcessId() };
    });
    assert.equal(preferences.preferences.contextIsolation, true);
    assert.equal(preferences.preferences.sandbox, true);
    assert.equal(preferences.preferences.nodeIntegration, false);
    assert.ok(!preferences.args.includes('--no-sandbox'));
    if (process.platform === 'linux') assert.match(await readFile(`/proc/${preferences.pid}/status`, 'utf8'), /Seccomp:\s+2/);
    assert.deepEqual(await page.evaluate(() => [Object.keys(window.p9), typeof require, typeof process, Object.isFrozen(window.p9)]), [['getStatus', 'usage', 'usageTurns', 'telemetryTab', 'anymouse', 'mission', 'agentLogin', 'workspaceChange', 'restartService', 'repairService', 'rebuild', 'chat', 'lifecycle', 'devView', 'devStill', 'devOpenChat', 'devFolderTrust', 'onDevFiles', 'onToChat', 'preview', 'webPage', 'onWebPage', 'look', 'getSettings', 'setSettings', 'ping', 'openDocs', 'openUpdates', 'whatsNew', 'updates', 'onUpdateAsk', 'updateAnswer', 'onUpdates', 'openPetdex', 'openLink', 'openFound', 'stopFound', 'fileProtection', 'listPets', 'loadPet', 'addPets', 'importPets', 'installPets', 'removePet', 'server', 'serverOff', 'remotes', 'remoteKeep', 'remoteKeepSetting', 'remoteState', 'sendToServer', 'cancelMove', 'onMove', 'xferPlan', 'xferFolders', 'xferRun', 'onXfer', 'serverUpdate', 'remoteAdmin', 'remoteDepsCheck', 'sshAnswer', 'sshKey', 'sshKeySetting', 'remoteDeps', 'adminInstall', 'onServerUpdate', 'droppedFolder', 'pickFolder', 'openInDev', 'onFocus', 'terminal', 'terminalOpen', 'terminalSend', 'terminalClose', 'onTerminal', 'firstRun', 'version', 'sendCap', 'defaults', 'agents', 'mac', 'noLocal', 'source', 'sample'], 'undefined', 'undefined', true]);
    // Review 12 (CAT-2): the window gets this computer's agent catalog over the preload, before any daemon answers.
    assert.deepEqual(await page.evaluate(() => window.p9.agents), { agents: publicAgents().agents, local: true }, 'the catalog over the preload, from this computer\'s own daemon');
    // Before F10 and O12 (was a text check of main.mjs in cat-2-one-source): another sender gets no catalog, and the window's
    // defaults are main.mjs's DEFAULT_SETTINGS: on this fresh profile main's own settings are those with the computer's name filled in.
    assert.deepEqual(await application.evaluate(({ ipcMain }) => { const event = { sender: {} }; ipcMain.listeners('p9:agents')[0](event); return event.returnValue; }), { agents: [], local: false }, 'any other sender: none');
    const [defaults, fresh] = await page.evaluate(async () => [window.p9.defaults, await window.p9.getSettings()]);
    assert.ok(defaults?.xfer && fresh?.name, 'both read');
    assert.equal(defaults.name, '', 'main hands the window no name of its own');
    assert.deepEqual({ ...defaults, name: fresh.name }, fresh, 'the window\'s defaults are main.mjs DEFAULT_SETTINGS');
    assert.deepEqual(await page.evaluate(() => window.p9.getStatus()), { status: 'unavailable' });
    // Auto-update (threat model row 39): a source checkout never updates; the bridge takes only its three calls.
    const off = { state: 'off', current: JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8')).version, available: null, reason: 'source checkout', nightly: false, percent: null };
    assert.deepEqual(await page.evaluate(() => window.p9.updates()), off);
    assert.deepEqual(await page.evaluate(() => window.p9.updates({ check: true })), off);
    for (const ask of [{ check: 'yes' }, { install: true, check: true }, 'check', null]) await assert.rejects(page.evaluate(ask => window.p9.updates(ask), ask), /ipc-sender-refused/);
    const csp = await page.evaluate(async () => (await fetch(location.pathname)).headers.get('content-security-policy'));
    assert.match(csp, /default-src 'none'/); assert.match(csp, /script-src 'self'[^;]*;/); assert.ok(!/script-src[^;]*unsafe-inline/.test(csp)); assert.ok(!csp.includes('unsafe-eval')); // F8: no inline script left, so no hash is required
    assert.deepEqual(await page.evaluate(async () => {
      const script = document.createElement('script'); script.textContent = 'window.injected = true'; document.body.append(script);
      return [window.injected === undefined, (await fetch('/missing')).status, (await fetch('/%2e%2e/package.json')).status, (await fetch('/', { method: 'POST' })).status];
    }), [true, 404, 404, 404]);
    const hostile = await application.evaluateHandle(async ({ BrowserWindow }, preload) => {
      const window = new BrowserWindow({ show: false, webPreferences: { preload, sandbox: true, contextIsolation: true } });
      await window.loadURL('data:text/html,<title>attacker</title>'); return window;
    }, path.join(root, 'test/attacker-preload.cjs'));
    const refusal = await hostile.evaluate(window => window.webContents.executeJavaScript("window.probe.call().then(()=>({accepted:true}),error=>({accepted:false,message:error.message,sandboxed:window.probe.sandboxed}))"));
    assert.equal(refusal.accepted, false); assert.match(refusal.message, /ipc-sender-refused/); assert.equal(refusal.sandboxed, true);
    await hostile.evaluate(window => window.destroy());
    // Exercise the production handler with the genuine main frame and malformed arguments.
    const argsRefused = await application.evaluate(async ({ ipcMain, BrowserWindow }) => {
      const sender = BrowserWindow.getAllWindows()[0].webContents;
      try { await ipcMain._invokeHandlers.get('p9:get-status')({ sender, senderFrame: sender.mainFrame }, 'extra'); return false; }
      catch (error) { return error.message === 'ipc-sender-refused'; }
    });
    assert.equal(argsRefused, true);
    const missionRefused = await application.evaluate(async ({ ipcMain, BrowserWindow }) => {
      const sender = BrowserWindow.getAllWindows()[0].webContents, handler = ipcMain._invokeHandlers.get('p9:mission'), frame = { sender, senderFrame: sender.mainFrame };
      const refused = async (...args) => { try { await handler(frame, ...args); return false; } catch (error) { return error.message === 'ipc-sender-refused'; } };
      // deleteSpace was the old Mission screen's; main has no such action now, so it is refused like any unknown one.
      return [await refused('exec', { cmd: 'touch x' }), await refused('deleteSpace', { id: 'x' }), await refused('overview', {}, 'extra'), await refused('run', ['doctor']),
        await refused('overview', {}).then(() => false), (await handler(frame, 'run', { id: '../x' })).status, (await handler(frame, 'overview')).status];
    });
    assert.deepEqual(missionRefused, [true, true, true, true, false, 400, 503]);
    assert.deepEqual(await page.evaluate(() => window.p9.mission('overview')), { status: 503, body: { error: 'daemon-unavailable' } });
    // The usage ping: only the window's own page, and only nothing or one boolean; a build without an address answers off.
    const pingRefused = await application.evaluate(async ({ ipcMain, BrowserWindow }) => {
      const sender = BrowserWindow.getAllWindows()[0].webContents, handler = ipcMain._invokeHandlers.get('p9:ping'), frame = { sender, senderFrame: sender.mainFrame };
      const refused = async (event, ...args) => { try { await handler(event, ...args); return false; } catch (error) { return error.message === 'ipc-sender-refused'; } };
      return [await refused({ sender: {}, senderFrame: {} }), await refused(frame, 'yes'), await refused(frame, true, 'extra'), await handler(frame)];
    });
    assert.deepEqual(pingRefused, [true, true, true, { address: false, on: false }]);
    const chatRefused = await application.evaluate(async ({ ipcMain, BrowserWindow }) => {
      const sender = BrowserWindow.getAllWindows()[0].webContents, handler = ipcMain._invokeHandlers.get('p9:chat'), frame = { sender, senderFrame: sender.mainFrame };
      const refused = async (...args) => { try { await handler(frame, ...args); return false; } catch (error) { return error.message === 'ipc-sender-refused'; } };
      const id = '00000000-0000-4000-8000-000000000000';
      return [await refused('exec', {}), await refused('list', {}, 'extra'), (await handler(frame, 'prompt', { id: '../x', text: 'hi' })).status,
        (await handler(frame, 'prompt', { id, text: 'hi', op: 'not-a-uuid' })).status, (await handler(frame, 'events', { wait: 60000 })).status,
        (await handler(frame, 'stopAll', { unexpected: true })).status, (await handler(frame, 'stopAll', {})).status,
        (await handler(frame, 'prompt', { id, text: 'hi', op: id })).status];
    });
    assert.deepEqual(chatRefused, [true, true, 400, 400, 400, 400, 503, 503]);
    console.log('PASS phase4 Electron: actual sandbox + isolation, exact bridge, CSP enforcement, sender/argument refusal, external navigation/popup blocked');

    // Send to remote from a chat outside the workspace: main plans it as it is; no remote yet is said in words.
    // U4 (Unrestricted mode) stores such a chat's folder as a full path; main plans it (the same folder, or one picked there).
    const plan = (...args) => page.evaluate((a) => window.p9.xferPlan(...a).then((r) => r, (e) => 'threw ' + e.message), args);
    for (const folder of ['/ho' + 'me/someone/experiments', 'C:\\Users\\someone\\experiments']) {
      const r = await plan(folder);
      assert.equal(r.error, 'no-server', folder + ': ' + JSON.stringify(r));
      assert.equal(r.message, 'No remote yet: add one in Settings > Remote Connect first.');
      assert.equal((await plan(folder, '')).error, 'no-server');
    }
    // A workspace folder that climbs out is still a refused call, as before, and so is a landing folder that does.
    assert.match(await plan('work/../..'), /^threw .*ipc-sender-refused/);
    assert.match(await plan('/ho' + 'me/someone/experiments', 'work/../..'), /^threw .*ipc-sender-refused/);
    // The remote picker's listing needs a remote too.
    assert.deepEqual(await page.evaluate(() => window.p9.xferFolders('folders', '/')), { status: 409, body: { error: 'no-server' } });
    // The page cannot read the clipboard (threat model row 19).
    assert.equal(await page.evaluate(() => navigator.clipboard.readText().then(() => 'read', () => 'refused')), 'refused');
    // It may write it (every Copy button): main grants the write to the window's own page. The user's clipboard is put back.
    const saved = await application.evaluate(({ clipboard }) => clipboard.readText());
    try {
      assert.equal(await page.evaluate(() => navigator.clipboard.writeText('p9-probe').then(() => 'written', e => e.name)), 'written');
      assert.equal(await application.evaluate(({ clipboard }) => clipboard.readText()), 'p9-probe');
    } finally { await application.evaluate(({ clipboard }, text) => clipboard.writeText(text), saved); }
    assert.deepEqual(errors, []);
    const navigation = await application.evaluate(async ({ BrowserWindow }) => {
      const contents = BrowserWindow.getAllWindows()[0].webContents;
      const events = { will: [], started: [], committed: [] };
      const started = (_event, url) => events.started.push(url);
      const committed = (_event, url) => events.committed.push(url);
      const before = contents.getURL();
      return await new Promise((resolve, reject) => {
        const timeout = setTimeout(() => { cleanup(); reject(new Error('missing-will-navigate')); }, 5000);
        const cleanup = () => { clearTimeout(timeout); contents.off('will-navigate', will); contents.off('did-start-navigation', started); contents.off('did-navigate', committed); };
        const will = (event, url) => {
          events.will.push({ url, prevented: event.defaultPrevented });
          setImmediate(() => { cleanup(); resolve({ before, after: contents.getURL(), ...events }); });
        };
        contents.on('will-navigate', will);
        contents.on('did-start-navigation', started);
        contents.on('did-navigate', committed);
        void contents.executeJavaScript("window.open('https://example.com/'); location.href = 'https://example.com/';").catch(reject);
      });
    });
    assert.deepEqual(navigation.will, [{ url: 'https://example.com/', prevented: true }]);
    assert.deepEqual(navigation.committed, []);
    assert.ok(navigation.started.every(url => url === 'https://example.com/'));
    assert.equal(navigation.before, 'p9://app/next/index.html'); assert.equal(navigation.after, navigation.before);
    // The popup was refused: the only pages are /next, the Dev Focus view and the cards overlay.
    assert.deepEqual(application.windows().map(page => page.url()).filter(url => !url.startsWith('p9://dev/') && !url.startsWith('p9://cards/')), ['p9://app/next/index.html']);
  } finally {
    // closeApp bounds the close, clears its own timer and waits for the app to be gone — a hung close cannot hide
    // the real failure behind the test's timeout, a rejecting one cannot replace it, and the app is not still
    // writing into the profile while rm removes it.
    await closeApp(application);
    await rm(profile, { recursive: true, force: true });
  }
});

test('First launch D13.5: the main window is maximised when it is made', { timeout: 20000 }, async () => {
  // The test display has no window manager, so isMaximized() is false there whatever the code asks: check the call itself, right after the window is made.
  assert.match(await readFile(path.join(root, 'apps/desktop/main.mjs'), 'utf8'), /new BrowserWindow\([\s\S]{0,1100}?\n  if \(process\.platform !== 'darwin'\) window\.removeMenu\(\);[^\n]*\n(?:  \/\/[^\n]*\n)*  window\.maximize\(\);/);
});
