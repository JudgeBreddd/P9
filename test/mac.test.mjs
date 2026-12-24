// What only a Mac's window does (apps/desktop/mac.mjs), with stand-ins for electron and electron-updater. The real swap runs
// in mac-swap.test.mjs (the shell) and mac-proof.yaml (a real Mac).
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { dropFailed, isMac, keepRunning, macUpdater, menuTemplate, placeReason, previousVersion } from '../apps/desktop/mac.mjs';

const temp = () => mkdtemp(path.join(os.tmpdir(), 'p9-mac-'));

test('a Mac is a Mac; P9_MAC=1 stands in for one in a source checkout only', () => {
  assert.equal(isMac({ packaged: true, platform: 'darwin', env: {} }), true);
  assert.equal(isMac({ packaged: false, platform: 'linux', env: { P9_MAC: '1' } }), true);
  assert.equal(isMac({ packaged: true, platform: 'linux', env: { P9_MAC: '1' } }), false);
  assert.equal(isMac({ packaged: false, platform: 'linux', env: {} }), false);
});

test('an app that was never moved to Applications says so instead of offering an update', async () => {
  assert.match(await placeReason('/private/var/folders/x/AppTranslocation/1/d/P9.app/Contents/MacOS/P9'), /not in Applications/);
  assert.match(await placeReason('/Volumes/P9/P9.app/Contents/MacOS/P9'), /not in Applications/);
  assert.equal(await placeReason('/usr/bin/node'), 'P9 is not running as an app');
  const home = await temp();
  assert.equal(await placeReason(path.join(home, 'P9.app', 'Contents', 'MacOS', 'P9')), null);
});

// electron-updater's MacUpdater as macUpdater uses it: a finished download calls updateDownloaded, whose error is the update's.
class MacUpdater extends EventEmitter {
  dispatchUpdateDownloaded(event) { this.emit('update-downloaded', { version: event.version }); }
}
test('an update is ready only once it is unpacked and checked; Update now swaps it in and quits; a bad one is never offered', async () => {
  const share = path.join(await temp(), 'p9'), order = [];
  let broken = false;
  const updater = await macUpdater({ app: { quit: () => order.push('quit') }, share, exe: '/Applications/P9.app/Contents/MacOS/P9', load: async () => MacUpdater,
    unpack: async (zip, dir) => { order.push(`unpack ${zip}`); if (broken) throw new Error('a sealed resource is missing or invalid'); return path.join(dir, 'P9.app'); },
    swap: ({ log, ...paths }) => { assert.equal(typeof log, 'number'); order.push(paths); } });
  updater.on('update-downloaded', ({ version }) => order.push('ready ' + version));
  updater.quitAndInstall();
  assert.deepEqual(order, [], 'nothing downloaded: no swap and no quit');
  await updater.updateDownloaded({}, { downloadedFile: '/cache/a.zip', version: '1.1.0' });
  updater.quitAndInstall();
  assert.deepEqual(order, ['unpack /cache/a.zip', 'ready 1.1.0',
    { app: '/Applications/P9.app', next: path.join(share, 'next', 'P9.app'), old: path.join(share, 'previous.app') }, 'quit']);
  order.length = 0; broken = true;
  await assert.rejects(updater.updateDownloaded({}, { downloadedFile: '/cache/b.zip', version: '1.2.0' }), /sealed resource/);
  updater.quitAndInstall();
  assert.deepEqual(order, ['unpack /cache/b.zip'], 'neither the bad one nor the one before it is swapped in');
});

test('the version to go back to is the kept app\'s own; a healthy start drops the failed one only', async () => {
  const share = await temp();
  assert.equal(await previousVersion(share), null);
  for (const name of ['previous.app', 'failed.app']) await mkdir(path.join(share, name, 'Contents'), { recursive: true });
  assert.equal(await previousVersion(share), null, 'an app with no Info.plist');
  await writeFile(path.join(share, 'previous.app', 'Contents', 'Info.plist'), '<dict>\n\t<key>CFBundleShortVersionString</key>\n\t<string>1.0.0-nightly.2</string>\n</dict>');
  assert.equal(await previousVersion(share), '1.0.0-nightly.2');
  await dropFailed(share);
  assert.deepEqual([existsSync(path.join(share, 'failed.app')), existsSync(path.join(share, 'previous.app'))], [false, true]);
  await dropFailed(share); // none left: nothing thrown
});

test('closing the window hides it and P9 runs on; the Dock brings it back; quitting closes it', () => {
  const app = new EventEmitter(), window = new EventEmitter(), did = [];
  let full = false, minimized = false;
  Object.assign(window, { isDestroyed: () => false, isMinimized: () => minimized, restore: () => did.push('restore'), show: () => did.push('show'), focus: () => did.push('focus'),
    hide: () => did.push('hide'), isFullScreen: () => full, setFullScreen: on => { did.push('full ' + on); full = on; } });
  keepRunning(app, window);
  const close = () => { let kept = false; window.emit('close', { preventDefault: () => { kept = true; } }); return kept; };
  assert.equal(close(), true);
  assert.deepEqual(did.splice(0), ['hide']);
  app.emit('activate');
  assert.deepEqual(did.splice(0), ['show', 'focus']);
  minimized = true; app.emit('second-instance');
  assert.deepEqual(did.splice(0), ['restore', 'show', 'focus']);
  full = true;
  assert.equal(close(), true);
  assert.deepEqual(did.splice(0), ['full false'], 'a full-screen window leaves it first');
  window.emit('leave-full-screen');
  assert.deepEqual(did.splice(0), ['hide']);
  app.emit('before-quit');
  assert.equal(close(), false);
});

test('the menu bar has Quit, the editing keys and Close', () => {
  const roles = menuTemplate().flatMap(({ role, submenu = [] }) => [role, ...submenu.map(item => item.role)]);
  for (const role of ['quit', 'hide', 'editMenu', 'close', 'minimize', 'reload']) assert.ok(roles.includes(role), role);
});
