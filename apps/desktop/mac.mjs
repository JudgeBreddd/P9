// What only a Mac's window does: closing it leaves P9 running, the menu bar, and an updater that replaces the .app itself
// (mac-swap.mjs), since electron-updater's own Mac step refuses an app without a paid Apple signature.
import { openSync } from 'node:fs';
import { mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { bundleOf, clearApp, swapAfterQuit, swapBlock, unpackApp, why } from './mac-swap.mjs';
import { shareRoot } from './rollback.mjs';

// P9_MAC=1 lets the Linux tests see a Mac's window; a packaged app never reads it.
export const isMac = ({ packaged, platform = process.platform, env = process.env }) => platform === 'darwin' || (!packaged && env.P9_MAC === '1');

const WHY = { 'not-in-applications': 'P9 is not in Applications. Quit P9, drag it there and open it again',
  'not-writable': 'this account cannot change the folder P9 is in', 'not-an-app': 'P9 is not running as an app' };
// What an update that did not unpack says (also over the links, fleet-ask.mjs).
export const UNPACK = 'the update was downloaded but could not be unpacked. Check again. If it still fails, free some disk space, or download P9 from its GitHub releases page and drag it to Applications';
// Why updates cannot replace this P9, in words for Settings, or null.
export const placeReason = async (exe = process.execPath) => WHY[await swapBlock(bundleOf(exe))] ?? null;

// electron-updater finds, downloads and checks (sha512) the zip for this Mac's chip; what follows is P9's: unpack it beside
// the data folder and check its signature, then put it in place after P9 has quit.
export async function macUpdater({ app, share = shareRoot(), exe = process.execPath, load = () => import('electron-updater').then((module) => module.default.MacUpdater),
  unpack = unpackApp, swap = swapAfterQuit, arch = process.arch } = {}) {
  const MacUpdater = await load();
  let next = null;
  class Updater extends MacUpdater {
    async updateDownloaded(_zip, event) {
      next = null;
      try { next = await unpack(event.downloadedFile, path.join(share, 'next'), (line) => this.logger?.warn(line)); } catch (error) {
        this.logger?.error('unpack failed: ' + why(error)); // the cause, for the update log; the window gets words
        throw new Error(UNPACK);
      }
      this.dispatchUpdateDownloaded(event);
      return [];
    }
    quitAndInstall() {
      if (!next) return;
      swap({ app: bundleOf(exe), next, old: path.join(share, 'previous.app'), log: openSync(path.join(share, 'update-swap.log'), 'a') });
      app.quit();
    }
  }
  const updater = new Updater();
  // A nightly can hold one chip's Mac files only: no update for the other, where electron-updater would take the Intel app
  // on an Apple chip. Its own check here reads only minimumSystemVersion, which merge-latest.mjs sets for older P9s alone.
  updater.isUpdateSupported = (info) => (info.files ?? []).some((file) => file.url.endsWith(`-mac-${arch}.zip`));
  updater.disableDifferentialDownload = true; // it needs a second copy of the last zip kept
  await mkdir(share, { recursive: true });
  return updater;
}

// The version of the app an update replaced, or null: what a rollback can go back to.
export async function previousVersion(share = shareRoot()) {
  const plist = await readFile(path.join(share, 'previous.app', 'Contents', 'Info.plist'), 'utf8').catch(() => '');
  return /<key>CFBundleShortVersionString<\/key>\s*<string>([^<]+)<\/string>/.exec(plist)?.[1] ?? null;
}
// The app a rollback took out, kept until a start is healthy again, and what a swap that did not finish left. -> why something is left, or null.
export const dropFailed = (share = shareRoot()) => clearApp(['failed.app', 'failed.app.older', 'previous.app.partial'].map((name) => path.join(share, name)));

// The red button closes the window and P9 stays in the Dock, connected; Cmd+Q, the Dock's Quit and a logout quit it.
export function keepRunning(app, window) {
  let leaving = false;
  const show = () => { if (window.isDestroyed()) return; if (window.isMinimized()) window.restore(); window.show(); window.focus(); };
  app.on('before-quit', () => { leaving = true; });
  app.on('activate', show);
  app.on('second-instance', show);
  window.on('close', (event) => {
    if (leaving) return;
    event.preventDefault();
    // Hiding a full-screen window leaves its empty black space behind.
    if (!window.isFullScreen()) return window.hide();
    window.once('leave-full-screen', () => window.hide());
    window.setFullScreen(false);
  });
}

// The menu bar: without it Cmd+Q, Cmd+C and Cmd+V do nothing. A key P9's page uses reaches the page first.
export const menuTemplate = () => [
  { label: 'P9', submenu: [{ role: 'about', label: 'About P9' }, { type: 'separator' }, { role: 'hide', label: 'Hide P9' }, { role: 'hideOthers' }, { role: 'unhide' },
    { type: 'separator' }, { role: 'quit', label: 'Quit P9' }] },
  { role: 'editMenu' },
  { label: 'View', submenu: [{ role: 'reload', label: 'Reload P9' }, { role: 'togglefullscreen' }] },
  { label: 'Window', submenu: [{ role: 'close' }, { role: 'minimize' }, { role: 'zoom' }, { type: 'separator' }, { role: 'front' }] },
];
