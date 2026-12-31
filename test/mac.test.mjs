// What only a Mac's window does (apps/desktop/mac.mjs), with stand-ins for electron and electron-updater. The real swap runs
// in mac-swap.test.mjs (the shell) and mac-proof.yaml (a real Mac).
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { promisify } from 'node:util';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { unpackApp } from '../apps/desktop/mac-swap.mjs';
import { startUpdater } from '../apps/desktop/updater.mjs';
import { mergeLatest } from '../scripts/merge-latest.mjs';
import { dropFailed, isMac, keepRunning, macUpdater, menuTemplate, placeReason, previousVersion, UNPACK } from '../apps/desktop/mac.mjs';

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
  const logged = []; updater.logger = { error: (line) => logged.push(line) };
  updater.on('update-downloaded', ({ version }) => order.push('ready ' + version));
  updater.quitAndInstall();
  assert.deepEqual(order, [], 'nothing downloaded: no swap and no quit');
  await updater.updateDownloaded({}, { downloadedFile: '/cache/a.zip', version: '1.1.0' });
  updater.quitAndInstall();
  assert.deepEqual(order, ['unpack /cache/a.zip', 'ready 1.1.0',
    { app: '/Applications/P9.app', next: path.join(share, 'next', 'P9.app'), old: path.join(share, 'previous.app') }, 'quit']);
  order.length = 0; broken = true;
  await assert.rejects(updater.updateDownloaded({}, { downloadedFile: '/cache/b.zip', version: '1.2.0' }), /could not be unpacked\. Check again\. If it still fails, free some disk space/);
  assert.ok(UNPACK.length <= 200, 'the updater shows 200 characters of a reason');
  assert.deepEqual(logged, ['unpack failed: a sealed resource is missing or invalid'], 'the cause is in the log');
  updater.quitAndInstall();
  assert.deepEqual(order, ['unpack /cache/b.zip'], 'neither the bad one nor the one before it is swapped in');
});

test('the update log holds the unpacking program\'s own reason, whole, on its first line', { skip: process.platform === 'win32' }, async () => {
  const share = await temp(), log = [];
  await writeFile(path.join(share, 'app-update.yml'), 'provider: github\n');
  class Fails extends MacUpdater { async checkForUpdates() { await this.updateDownloaded({}, { downloadedFile: 'a.zip', version: '1.0.1' }).catch((error) => this.emit('error', error)); } }
  const program = (file) => (file.endsWith('ditto') ? promisify(execFile)('/bin/sh', ['-c', 'echo "ditto: a.zip:" >&2; echo "No space left on device" >&2; exit 1']) : Promise.resolve());
  const updater = await startUpdater({ app: { isPackaged: true }, version: '1.0.0', log: (line) => log.push(line), resources: share, platform: 'win32', env: {},
    load: () => macUpdater({ app: {}, share, load: async () => Fails, unpack: (zip, dir, say) => unpackApp(zip, dir, say, program) }) });
  updater.check();
  for (const end = Date.now() + 5000; updater.read().state !== 'error' && Date.now() < end; await new Promise((resolve) => setTimeout(resolve, 20)));
  assert.equal(updater.read().reason, UNPACK);
  assert.ok(log.includes('unpack failed: ditto: a.zip: No space left on device'), log.join('\n'));
});

// electron-updater's own answer to "is there an update", for a P9 of that chip and for one from before the chip was asked.
test('a release with one chip\'s Mac files is an update for that chip only; a P9 too old to ask for its chip sees none', async () => {
  const { AppUpdater } = createRequire(import.meta.url)('electron-updater/out/AppUpdater');
  const theirs = createRequire(createRequire(import.meta.url).resolve('electron-updater')), { SemVer } = theirs('semver'), yaml = theirs('js-yaml');
  const sha = 'a'.repeat(86) + '==', entry = name => `  - url: ${name}\n    sha512: ${sha}\n    size: 1\n`;
  const feed = (arch, chip) => ({ [`mac-${arch}`]: `version: 0.2.0-beta.20\nfiles:\n${entry(`p9-event-horizon-0.2.0-beta.20-mac-${arch}.zip`)}${entry(`p9-event-horizon-0.2.0-beta.20-mac-${chip}.dmg`)}path: p9-event-horizon-0.2.0-beta.20-mac-${arch}.zip\nsha512: ${sha}\nreleaseDate: '2026-10-24T00:00:00.000Z'\n` });
  const intel = feed('x64', 'intel'), apple = feed('arm64', 'apple-chip');
  const offered = (info, own) => AppUpdater.prototype.isUpdateAvailable.call({ currentVersion: new SemVer('0.2.0-beta.11'), _logger: { info() {}, warn() {} }, isUserWithinRollout: () => true,
    isUpdateSupported: AppUpdater.prototype.checkIfUpdateSupported, ...own }, info);
  const share = await temp(), of = async (arch) => ({ isUpdateSupported: (await macUpdater({ app: {}, share, arch, load: async () => MacUpdater })).isUpdateSupported });
  const seen = async (...feeds) => { const info = yaml.load(mergeLatest('0.2.0-beta.20', Object.assign({}, ...feeds))); return [await offered(info, await of('x64')), await offered(info, await of('arm64')), await offered(info)]; };
  assert.deepEqual(await seen(intel), [true, false, false], 'Intel only: Intel, Apple chip, older P9');
  assert.deepEqual(await seen(apple), [false, true, false], 'Apple chip only');
  assert.deepEqual(await seen(intel, apple), [true, true, true], 'both');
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
