const { app, crashReporter, protocol } = require('electron');
// Before ready, as Windows needs: dumps stay in this profile's crashDumps folder, and the next start's black box notes them.
crashReporter.start({ uploadToServer: false });
// allowServiceWorkers: Dev Focus extension pages (p9://webview) get their files through VS Code's service worker; without it an
// image preview stays blank (share-ready item 2, A/B). stream: media served from p9:// plays and seeks.
protocol.registerSchemesAsPrivileged([{ scheme: 'p9', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, allowServiceWorkers: true, stream: true } }]);
const path = require('node:path');
// A Mac has no XDG_RUNTIME_DIR, and its temp folder's path is too long for ssh's sockets (104 characters). Set before
// main.mjs loads: remote.mjs reads it then.
if (process.platform === 'darwin' && !process.env.XDG_RUNTIME_DIR) {
  const own = path.join(require('node:os').homedir(), '.p9'), fs = require('node:fs');
  fs.mkdirSync(own, { recursive: true, mode: 0o700 });
  fs.chmodSync(own, 0o700);
  process.env.XDG_RUNTIME_DIR = own;
}
const index = process.argv.indexOf('--state');
// The Linux AppImage's daemon is the p9-foundation unit (teh.mjs appImageService), whose state install-service.mjs puts here.
const linuxApp = process.platform === 'linux' && app.isPackaged && process.env.XDG_RUNTIME_DIR ? path.join(process.env.XDG_RUNTIME_DIR, 'p9-foundation') : undefined;
// A Mac's is its LaunchAgent's (launchd.mjs), always in the .p9 folder whatever XDG_RUNTIME_DIR says: launchd passes none of it. Only the
// installed app has one; opened from its disk image or its download folder, the window works on a remote alone (carriedDaemon).
const macApp = process.platform === 'darwin' && app.isPackaged && !/\/AppTranslocation\/|^\/Volumes\//.test(process.resourcesPath)
  && require('node:fs').existsSync(path.join(process.resourcesPath, 'daemon', 'node')) ? path.join(require('node:os').homedir(), '.p9', 'p9-foundation') : undefined;
const state = index === -1 ? (process.platform === 'win32' ? path.join(process.env.LOCALAPPDATA || path.join(require('node:os').homedir(), 'AppData', 'Local'), 'P9', 'runtime') : linuxApp ?? macApp) : process.argv[index + 1];
if (index !== -1 && (!state || !path.isAbsolute(state))) throw new Error('state-must-be-absolute');
// p9 edit / p9 diff (scripts/p9.mjs, threat model row 14): the request rides Electron's single-instance lock to the running
// app, which checks it again; with no app running, this one starts and opens it.
const at = process.argv.indexOf('--p9-open');
let open = null;
try { open = at === -1 ? null : JSON.parse(process.argv[at + 1]); } catch {}
// P9_TEST_MAIN: a test's stand-in for main.mjs (test/events-desktop.test.mjs); a packaged app never reads it.
const testMain = !app.isPackaged && process.env.P9_TEST_MAIN;
// A version that dies before main.mjs loads never reaches its rollback watch (begin in main.mjs), so the failed start is
// counted here, where updates are on (or for the test's stand-in).
// ponytail: a crash inside rollback.mjs's own imports is recorded but not counted.
const countFailed = async () => {
  const [{ offReason }, { readState, writeState, begin, timedOut }] = await Promise.all([import('./updater.mjs'), import('./rollback.mjs')]);
  if (!testMain && offReason({ packaged: app.isPackaged, resources: process.resourcesPath, platform: process.platform, env: process.env }) !== null) return;
  const file = path.join(app.getPath('userData'), 'update-state.json'), version = require('../../package.json').version, start = readState(file);
  begin(start, version);
  timedOut(start, version);
  writeState(file, start);
};
if (!app.requestSingleInstanceLock(open ?? {})) app.exit(0);
else {
  const events = require('../server/events.cjs'), blackBox = path.join(app.getPath('userData'), 'p9-events.jsonl');
  events.open(blackBox, { proc: 'main', version: require('../../package.json').version, dumps: app.getPath('crashDumps') });
  app.on('will-quit', () => events.record(blackBox, { proc: 'main', kind: 'stop' }));
  let loaded = false;
  import(testMain ? require('node:url').pathToFileURL(testMain).href : './main.mjs').then(({ createDesktop }) => {
    loaded = true;
    return createDesktop({ state, open });
  }).catch(async error => {
    console.error(error.message);
    events.record(blackBox, { proc: 'main', kind: 'crash', reason: error.message, stack: error.stack });
    if (!loaded) await countFailed().catch(() => {});
    app.exit(1);
  });
}
app.on('window-all-closed', () => app.quit());
