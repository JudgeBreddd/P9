// Auto-update (threat model row 39, SECURITY.md § Auto-update): the installed app asks P9's public GitHub releases
// (Stable, or Nightly too when the Settings switch is on; no sign-in) shortly after it starts and every 4 hours, downloads a newer version in the background, and
// asks once it is downloaded (O24, 0.1.9): Update now closes P9, installs and reopens it. Later installs nothing: O24b
// (0.1.9) removed 0.1.9's install-at-the-next-open, which installed an update the user had not said yes to. The popup
// asks again at every open, forever, until Update now (or Settings → Maintenance → Updates, window.p9.updates, which
// installs at once too). Nothing installs when P9 quits either: 0.1.8's install-on-quit ran the installer behind a
// window opened meanwhile and ended it, and never reopened P9.
// One more yes counts: Update pressed on a linked machine. fleet-ask.mjs asks this window for a minute, then calls install.
// Off for a source checkout, a build without app-update.yml (its feed), on Linux anything but the AppImage, and on a Mac an
// app P9 cannot replace where it is (mac.mjs, which also swaps the .app there).
// electron-updater is loaded only when on, so a source checkout never runs any of it.
import { existsSync } from 'node:fs';
import path from 'node:path';

const FIRST_CHECK_MS = 10_000, EVERY_MS = 4 * 3600_000;

// Why updates are off here, or null when they are on.
export function offReason({ packaged, resources, platform, env }) {
  if (!packaged) return 'source checkout';
  if (!['win32', 'linux', 'darwin'].includes(platform)) return 'not built for this system';
  if (!existsSync(path.join(resources, 'app-update.yml'))) return 'this build has no update feed';
  if (platform === 'linux' && !env.APPIMAGE) return 'not the AppImage';
  return null;
}

// The page's four calls: none reads the status, { check: true } starts a check, { install: true } restarts into a
// downloaded version, { nightly: true | false } picks the channel. Anything else is null and refused.
export function updateAction(args) {
  if (!args.length) return 'read';
  const [ask] = args;
  if (args.length !== 1 || !ask || typeof ask !== 'object' || Array.isArray(ask)) return null;
  const keys = Object.keys(ask).join();
  return keys === 'check' && ask.check === true ? 'check' : keys === 'install' && ask.install === true ? 'install'
    : keys === 'nightly' && typeof ask.nightly === 'boolean' ? 'nightly' : null;
}

// O24: the list of changes for the popup, from electron-updater's releaseNotes (the release body as GitHub's feed gives it, HTML;
// an array of { note } with fullChangelog). The running version's whats-new.mjs only knows its own list. Each list item
// before the first <h2> (the body's "## Install") as plain text, at most 12 of 240 characters; an unknown shape gives [].
export function noteLines(notes) {
  const html = Array.isArray(notes) ? notes.map(n => n?.note ?? '').join('\n') : typeof notes === 'string' ? notes : '';
  const text = s => s.replace(/<[^>]*>/g, ' ').replace(/&(lt|gt|quot|#39|amp);/g, (_, e) => ({ lt: '<', gt: '>', quot: '"', '#39': "'", amp: '&' })[e])
    .replace(/\s+/g, ' ').replace(/ ([.,;:)])/g, '$1').trim();
  const top = html.split(/<h2[\s>]|^## /im)[0];
  const items = /<li[\s>]/i.test(top) ? [...top.matchAll(/<li[^>]*>([^]*?)(?=<li[\s>]|<\/[uo]l>|$)/gi)].map(m => m[1])
    : top.split('\n').filter(l => /^\s*[-*] /.test(l)).map(l => l.replace(/^\s*[-*] /, '').replace(/\*\*|`/g, ''));
  return items.map(text).filter(Boolean).slice(0, 12).map(l => l.length > 240 ? l.slice(0, 239) + '…' : l);
}

// Returns { read, check, install, nightly }, each giving { state, current, available, reason, nightly, percent }. state: off, idle,
// checking, downloading, ready or error. percent: how much of the download is in, a whole number, never lower within one download;
// null when not downloading or not yet known. log(line) gets electron-updater's own lines and each change of state.
// onChange(status): each change of state and of the whole percent, so the window does not have to ask.
// load: the test's stand-in for electron-updater. skip: the version a rollback came back from (AU5, rollback.mjs), which
// is never downloaded again; get() reads it, clear() forgets it once a different release is offered. channel: the Nightly
// switch (O2, 0.1.8), get() and set(on); on, GitHub pre-releases (the nightlies) are offered as well as stable releases.
// O24: ready({ version, notes }) is the popup, answering 'now', 'later' or 'all' (all linked machines, fleet-ask.mjs; any other answer, or none at
// all — the box closed, P9 quit — installs nothing; only 'now' does, and the next open asks again).
// Turning it off never goes back down: a nightly stays until a stable release newer than it is out (allowDowngrade off).
// With it off, a pre-release already on its way (a download under way or done, or a check sent while it was on) is
// dropped and never installed on quit (phase 1 review finding 1).
export async function startUpdater({ app, version, log, resources = process.resourcesPath, platform = process.platform,
  env = process.env, place = () => import('./mac.mjs').then(module => module.placeReason()),
  load = () => platform === 'darwin' ? import('./mac.mjs').then(module => module.macUpdater({ app })) : import('electron-updater').then(module => module.default.autoUpdater), skip = { get: () => null, clear() {} },
  channel = { get: () => false, set() {} }, ready = async () => 'later', onChange = () => {} }) {
  const status = { state: 'off', current: version, available: null,
    reason: offReason({ packaged: app.isPackaged, resources, platform, env }), nightly: channel.get() === true, percent: null };
  if (!status.reason && platform === 'darwin') status.reason = await place();
  const read = () => ({ ...status });
  // Kept even while updates are off, so it holds once they are on.
  const pick = on => { channel.set(on); status.nightly = on; };
  if (status.reason) return { read, check: read, install: read, nightly: ask => { pick(ask.nightly); return read(); } };
  let updater;
  try { updater = await load(); }
  catch (error) {
    Object.assign(status, { state: 'error', reason: 'the updater did not load' }); log('load failed: ' + error.message);
    return { read, check: read, install: read, nightly: ask => { pick(ask.nightly); return read(); } };
  }
  // The download starts on update-available below, as autoDownload would start it, unless that version is skipped.
  updater.autoDownload = false;
  updater.autoInstallOnAppQuit = false;
  updater.allowPrerelease = status.nightly;
  updater.allowDowngrade = false;
  // One line per message: with no normal release, GitHub's 404 page (a whole HTML document) follows "Data:" in
  // electron-updater's error, and it used to fill p9-update.log. The first line names the error and the URL.
  const line = (message) => {
    const text = String(message ?? ''), first = text.split('\n')[0].slice(0, 500);
    return first.length < text.length ? first + ' (' + (text.length - first.length) + ' more characters not logged)' : first;
  };
  updater.logger = { info: m => log(line(m)), warn: m => log(line(m)), error: m => log(line(m)), debug() {} };
  const set = (state, fields = {}) => { Object.assign(status, { state, reason: null, percent: null }, fields); log(`state ${state}${status.available ? ' ' + status.available : ''}`); onChange(read()); };
  // The version really downloading: asked for another while one runs, electron-updater answers with the one running.
  let running = null;
  updater.on('checking-for-update', () => set('checking'));
  updater.on('update-not-available', () => set('idle', { available: null }));
  const pre = v => String(v ?? '').includes('-');
  const drop = v => { log('dropped ' + v + ': Nightly is off'); set('idle', { available: null }); };
  updater.on('update-available', info => {
    if (!status.nightly && pre(info.version)) return drop(info.version);
    const skipped = skip.get();
    if (info.version === skipped) { log('skipped ' + skipped + ': P9 went back from it'); return set('idle', { available: null }); }
    if (skipped) skip.clear();
    set('downloading', { available: info.version });
    running ??= info.version;
    updater.downloadUpdate().catch(() => {}).finally(() => { running = null; }); // a failure also arrives as 'error'
  });
  // electron-updater reports progress only while something listens. Not logged: hundreds of lines a download.
  updater.on('download-progress', progress => {
    // One dropped by Nightly off runs on, also after another version took its place.
    if (status.state !== 'downloading' || (running && running !== status.available)) return;
    const whole = Math.min(100, Math.floor(progress?.percent));
    if (!(whole >= 0) || (status.percent !== null && whole <= status.percent)) return;
    status.percent = whole;
    onChange(read());
  });
  // O24b: nothing here installs by itself. A downloaded version only asks; Update now (or fleet-ask.mjs) installs,
  // and any other answer, or none, leaves the next open asking again (the re-check re-downloads from electron-updater's
  // cache and fires this again), every open, forever.
  let asked = null;
  updater.on('update-downloaded', info => {
    if (!status.nightly && pre(info.version)) return drop(info.version);
    set('ready', { available: info.version });
    if (asked === info.version) return; // one ask per version per open
    asked = info.version;
    Promise.resolve(ready({ version: info.version, notes: noteLines(info.releaseNotes) }))
      .then(answer => { log('popup ' + info.version + ': ' + answer); if (answer === 'now') install(); }, () => {});
  });
  // The first line only: electron-updater's messages can run to a whole HTTP response. A nightly can go out without its Mac
  // files (nightly.yaml), and releases before the Mac app have none: said in words.
  updater.on('error', error => set('error', { reason: platform === 'darwin' && error?.code === 'ERR_UPDATER_CHANNEL_FILE_NOT_FOUND'
    ? 'the newest version has no Mac download yet' : String(error?.message ?? error).split('\n')[0].slice(0, 200) }));
  const check = ask => {
    // A download under way or done needs no new check; electron-updater would only find the same version. again (fleet-ask.mjs):
    // a newer one than the downloaded one is known to be out.
    if (status.state !== 'downloading' && (status.state !== 'ready' || ask?.again)) {
      set('checking');
      updater.checkForUpdates().catch(() => {}); // a failure also arrives as 'error'
    }
    return read();
  };
  const install = () => {
    // Silent, then start the new version (NSIS /S --force-run; the AppImage replaces itself and runs). The assisted
    // (oneClick false) installer starts P9 after an install only when it is both silent and force-run (electron-builder's
    // installSection.nsh), which is why install-on-quit (silent, no force-run) never reopened it.
    if (status.state === 'ready') setImmediate(() => updater.quitAndInstall(true, true));
    return read();
  };
  // A new channel checks again at once. Off drops a pre-release under way or done; a stable one is kept.
  const nightly = ask => {
    pick(ask.nightly); updater.allowPrerelease = ask.nightly; log('channel ' + (ask.nightly ? 'nightly' : 'stable'));
    if (!ask.nightly && pre(status.available) && (status.state === 'downloading' || status.state === 'ready')) drop(status.available);
    return check();
  };
  // The first check waits its usual few seconds; there is nothing to install early (O24b), so the user's work starts first.
  setTimeout(check, FIRST_CHECK_MS).unref();
  setInterval(check, EVERY_MS).unref();
  set('idle');
  return { read, check, install, nightly };
}
