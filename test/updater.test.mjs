// Auto-update (threat model row 39): when apps/desktop/updater.mjs is off, which page calls it takes, and its states,
// with a stand-in for electron-updater. The real download and install run in windows-installer.yaml.
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtemp, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { offReason, updateAction, startUpdater } from '../apps/desktop/updater.mjs';
import { mergeLatest } from '../scripts/merge-latest.mjs';
import { candidateVersion } from '../scripts/candidate-version.mjs';

const feed = async () => {
  const resources = await mkdtemp(path.join(os.tmpdir(), 'p9-updater-'));
  await writeFile(path.join(resources, 'app-update.yml'), 'provider: github\n');
  return resources;
};

test('updates are off for a source checkout, a build with no feed, another system, and Linux outside the AppImage', async () => {
  const resources = await feed(), bare = await mkdtemp(path.join(os.tmpdir(), 'p9-updater-'));
  const on = { packaged: true, resources, platform: 'win32', env: {} };
  assert.equal(offReason(on), null);
  assert.equal(offReason({ ...on, platform: 'linux', env: { APPIMAGE: '/x/P9.AppImage' } }), null);
  assert.equal(offReason({ ...on, packaged: false }), 'source checkout');
  assert.equal(offReason({ ...on, resources: bare }), 'this build has no update feed');
  assert.equal(offReason({ ...on, platform: 'darwin' }), null);
  assert.equal(offReason({ ...on, platform: 'freebsd' }), 'not built for this system');
  assert.equal(offReason({ ...on, platform: 'linux' }), 'not the AppImage');
  // Off means electron-updater is never loaded.
  let loaded = false;
  const off = await startUpdater({ app: { isPackaged: false }, version: '1.0.0', log() {}, resources, platform: 'win32', env: {}, load: () => { loaded = true; } });
  assert.deepEqual(off.check(), { state: 'off', current: '1.0.0', available: null, reason: 'source checkout', nightly: false, percent: null });
  // A Mac's app that P9 cannot replace where it is (mac.mjs) is off too, with the reason in words.
  const placed = await startUpdater({ app: { isPackaged: true }, version: '1.0.0', log() {}, resources, platform: 'darwin', env: {},
    place: async () => 'P9 is not in Applications', load: () => { loaded = true; } });
  assert.deepEqual([placed.read().state, placed.read().reason], ['off', 'P9 is not in Applications']);
  assert.equal(loaded, false);
});

test('the page may only read, check or install', () => {
  assert.equal(updateAction([]), 'read');
  assert.equal(updateAction([{ check: true }]), 'check');
  assert.equal(updateAction([{ install: true }]), 'install');
  assert.equal(updateAction([{ nightly: true }]), 'nightly');
  assert.equal(updateAction([{ nightly: false }]), 'nightly');
  for (const args of [[undefined], [null], ['check'], [[]], [{}], [{ check: 'true' }], [{ check: true, install: true }],
    [{ install: true, url: 'https://evil.example/' }], [{ check: true }, {}], [{ nightly: 'true' }], [{ nightly: 1 }], [{ nightly: true, check: true }]]) assert.equal(updateAction(args), null, JSON.stringify(args));
});

test('states follow electron-updater; install runs only once a download is ready; a check never interrupts a download', async () => {
  const fake = new EventEmitter(), calls = [];
  fake.checkForUpdates = async () => { calls.push('check'); };
  fake.quitAndInstall = (...args) => calls.push('install ' + args.join());
  fake.downloadUpdate = async () => { calls.push('download'); };
  const lines = [];
  const updates = await startUpdater({ app: { isPackaged: true }, version: '1.0.0', log: line => lines.push(line),
    resources: await feed(), platform: 'win32', env: {}, load: async () => fake });
  assert.deepEqual([fake.autoDownload, fake.autoInstallOnAppQuit, fake.allowPrerelease, fake.allowDowngrade], [false, false, false, false]);
  assert.equal(updates.read().state, 'idle');
  updates.install();
  await new Promise(setImmediate);
  assert.deepEqual(calls, [], 'install before a download is ready');
  assert.equal(updates.check().state, 'checking');
  fake.emit('update-available', { version: '1.0.1' });
  assert.deepEqual(updates.read(), { state: 'downloading', current: '1.0.0', available: '1.0.1', reason: null, nightly: false, percent: null });
  updates.check();
  fake.emit('update-downloaded', { version: '1.0.1' });
  updates.check();
  assert.deepEqual(calls, ['check', 'download'], 'a check while downloading or ready');
  assert.equal(updates.install().state, 'ready');
  await new Promise(setImmediate);
  assert.deepEqual(calls, ['check', 'download', 'install true,true']);
  fake.emit('error', new Error('net::ERR_INTERNET_DISCONNECTED\n<html>...'));
  assert.deepEqual(updates.read(), { state: 'error', current: '1.0.0', available: '1.0.1', reason: 'net::ERR_INTERNET_DISCONNECTED', nightly: false, percent: null });
  assert.ok(lines.includes('state ready 1.0.1'));
});

test('a Mac says in words that the newest version has no Mac download; elsewhere a missing feed keeps its own message', async () => {
  const missing = Object.assign(new Error('Cannot find latest-mac.yml in the latest release artifacts (https://example.invalid): HttpError: 404\n  at x'), { code: 'ERR_UPDATER_CHANNEL_FILE_NOT_FOUND' });
  for (const [platform, reason] of [['darwin', 'the newest version has no Mac download yet'], ['win32', missing.message.split('\n')[0]]]) {
    const fake = new EventEmitter();
    const updates = await startUpdater({ app: { isPackaged: true }, version: '1.0.0', log() {}, resources: await feed(), platform, env: {}, place: async () => null, load: async () => fake });
    fake.emit('error', missing);
    assert.deepEqual([updates.read().state, updates.read().reason], ['error', reason], platform);
  }
});

// The window is told each change of state and each new whole percent, so the sidebar's arrow can fill without asking.
test('each change of state and of the whole percent is pushed; a lower percent never goes back; percents are not logged', async () => {
  const fake = new EventEmitter(), told = [], lines = [];
  fake.checkForUpdates = async () => {};
  fake.downloadUpdate = async () => {};
  const updates = await startUpdater({ app: { isPackaged: true }, version: '1.0.0', log: line => lines.push(line), resources: await feed(),
    platform: 'win32', env: {}, load: async () => fake, onChange: s => told.push([s.state, s.available, s.percent]) });
  fake.emit('update-available', { version: '1.0.1' });
  const before = lines.length;
  for (const percent of [0.4, 45.2, 45.9, 30, NaN, 99.99, 100]) fake.emit('download-progress', { percent });
  assert.equal(lines.length, before, 'no line per percent');
  fake.emit('update-downloaded', { version: '1.0.1' });
  fake.emit('download-progress', { percent: 100 });
  fake.emit('error', new Error('no'));
  assert.deepEqual(told, [['idle', null, null], ['downloading', '1.0.1', null], ['downloading', '1.0.1', 0], ['downloading', '1.0.1', 45],
    ['downloading', '1.0.1', 99], ['downloading', '1.0.1', 100], ['ready', '1.0.1', null], ['error', '1.0.1', null]]);
  assert.equal(updates.read().percent, null);
});

test('Nightly turned off mid-download: the arrow is told idle, and the dropped download\'s progress says nothing', async () => {
  const fake = new EventEmitter(), told = [];
  fake.checkForUpdates = async () => {};
  fake.downloadUpdate = async () => {};
  let nightly = true;
  const updates = await startUpdater({ app: { isPackaged: true }, version: '1.0.0', log() {}, resources: await feed(), platform: 'win32', env: {},
    load: async () => fake, channel: { get: () => nightly, set: on => { nightly = on; } }, onChange: s => told.push(s.state) });
  fake.emit('update-available', { version: '1.0.1-nightly.1' });
  fake.emit('download-progress', { percent: 40 });
  updates.nightly({ nightly: false });
  fake.emit('download-progress', { percent: 60 });
  assert.deepEqual(told, ['idle', 'downloading', 'downloading', 'idle', 'checking']);
  assert.equal(updates.read().percent, null);
});

test('Nightly off mid-download with a newer stable out: the stable one is not given the dropped download\'s percent', async () => {
  const fake = new EventEmitter();
  let settle; const pending = new Promise(resolve => { settle = resolve; });
  fake.checkForUpdates = async () => {};
  fake.downloadUpdate = () => pending; // electron-updater answers a second ask with the download already running
  let nightly = true;
  const updates = await startUpdater({ app: { isPackaged: true }, version: '1.0.0', log() {}, resources: await feed(), platform: 'win32', env: {},
    load: async () => fake, channel: { get: () => nightly, set: on => { nightly = on; } } });
  const now = () => { const { state, available, percent } = updates.read(); return [state, available, percent]; };
  fake.emit('update-available', { version: '1.0.2-nightly.1' });
  updates.nightly({ nightly: false });
  fake.emit('update-available', { version: '1.0.1' });
  fake.emit('download-progress', { percent: 60 });
  assert.deepEqual(now(), ['downloading', '1.0.1', null]);
  settle();
  await new Promise(setImmediate);
  fake.emit('download-progress', { percent: 10 });
  assert.deepEqual(now(), ['downloading', '1.0.1', 10]);
});

// O2 (0.1.8): the Nightly switch is read at start, kept through channel.set, and turns electron-updater's pre-releases
// on and off with a new check; a download under way is kept. Downgrades stay off either way.
test('the Nightly switch: read at start, kept, and it turns pre-releases on and off without a downgrade', async () => {
  const fake = new EventEmitter(), calls = [];
  fake.checkForUpdates = async () => { calls.push('check ' + fake.allowPrerelease); };
  fake.downloadUpdate = async () => { calls.push('download'); };
  let saved = true;
  const channel = { get: () => saved, set: on => { saved = on; } };
  const updates = await startUpdater({ app: { isPackaged: true }, version: '1.0.0', log() {}, resources: await feed(), platform: 'win32',
    env: {}, load: async () => fake, channel });
  assert.deepEqual([fake.allowPrerelease, fake.allowDowngrade, updates.read().nightly], [true, false, true]);
  assert.equal(updates.nightly({ nightly: false }).state, 'checking');
  assert.deepEqual([fake.allowPrerelease, saved, updates.read().nightly, calls], [false, false, false, ['check false']]);
  updates.nightly({ nightly: true });
  fake.emit('update-available', { version: '1.0.1-nightly.1' });
  fake.emit('update-downloaded', { version: '1.0.1-nightly.1' });
  assert.deepEqual([updates.read().state, updates.read().available], ['ready', '1.0.1-nightly.1']);
  // Review finding 1: off drops the nightly that is ready, so nothing of it survives to install (O24b: it never would
  // anyway); one still arriving is dropped too.
  updates.nightly({ nightly: false });
  assert.deepEqual([updates.read().state, updates.read().available, fake.allowDowngrade], ['checking', null, false]);
  fake.emit('update-available', { version: '1.0.1-nightly.2' });
  fake.emit('update-downloaded', { version: '1.0.1-nightly.2' });
  assert.deepEqual([updates.read().state, calls], ['idle', ['check false', 'check true', 'download', 'check false']]);
  // A stable release still downloads and asks with the switch off.
  fake.emit('update-available', { version: '1.0.2' });
  fake.emit('update-downloaded', { version: '1.0.2' });
  assert.deepEqual([updates.read().state, updates.read().available, fake.autoInstallOnAppQuit], ['ready', '1.0.2', false]);
  // Off (a source checkout): the switch is still kept for when updates are on, and nothing loads.
  let loaded = false;
  const off = await startUpdater({ app: { isPackaged: false }, version: '1.0.0', log() {}, resources: await feed(), platform: 'win32', env: {},
    load: () => { loaded = true; }, channel });
  assert.deepEqual([off.nightly({ nightly: true }).nightly, saved, loaded], [true, true, false]);
});

// AU5: the version a rollback came back from is never downloaded again; the next different release is, and clears it.
test('a skipped version is not downloaded; a newer one is, and clears the skip', async () => {
  const fake = new EventEmitter(), calls = [];
  fake.checkForUpdates = async () => {};
  fake.downloadUpdate = async () => { calls.push('download'); };
  let skipped = '1.0.1';
  const updates = await startUpdater({ app: { isPackaged: true }, version: '1.0.0', log() {}, resources: await feed(), platform: 'win32',
    env: {}, load: async () => fake, skip: { get: () => skipped, clear: () => { skipped = null; } } });
  updates.check();
  fake.emit('update-available', { version: '1.0.1' });
  assert.deepEqual([updates.read().state, updates.read().available, calls, skipped], ['idle', null, [], '1.0.1']);
  updates.check();
  fake.emit('update-available', { version: '1.0.2' });
  assert.deepEqual([updates.read().state, updates.read().available, calls, skipped], ['downloading', '1.0.2', ['download'], null]);
});

// With no normal release GitHub answers its 404 page, and electron-updater logs the whole page after "Data:"; the log
// keeps only the first line.
test('an electron-updater error with GitHub\'s 404 page logs one line, without the page', async () => {
  const fake = new EventEmitter(), lines = [];
  fake.checkForUpdates = async () => {};
  await startUpdater({ app: { isPackaged: true }, version: '1.0.0', log: (l) => lines.push(l), resources: await feed(), platform: 'linux',
    env: { APPIMAGE: '/x/P9.AppImage' }, load: async () => fake });
  const page = '<!DOCTYPE html>\n<html lang="en">\n' + '<div>x</div>\n'.repeat(2000) + '</html>';
  fake.logger.error('Error: Error: Unable to find latest version on GitHub (https://github.com/o/r/releases/latest), please ensure a production release exists: HttpError: 404 \n"method: GET url: https://github.com/o/r/releases/latest\n\nData:\n ' + page);
  const logged = lines.at(-1);
  assert.match(logged, /^Error: Error: Unable to find latest version on GitHub \(https:\/\/github\.com\/o\/r\/releases\/latest\).*HttpError: 404 +\(\d+ more characters not logged\)$/);
  assert.equal(logged.includes('<'), false, 'no HTML in the log: ' + logged.slice(0, 300));
  fake.logger.info('Checking for update');
  assert.equal(lines.at(-1), 'Checking for update');
});

// AU3: CI merges the two Windows runners' latest.yml into the release's one. Written and read back with the js-yaml
// electron-builder writes it with and electron-updater reads it with.
test('the merged latest.yml lists both Windows installers and keeps the first one\'s top level', () => {
  const yaml = createRequire(createRequire(import.meta.url).resolve('electron-updater'))('js-yaml');
  const sha = (d) => d.repeat(86) + '==', own = (name) => `p9-event-horizon-0.1.6-${name}`;
  const dump = (...files) => yaml.dump({ version: '0.1.6', files, path: files[0].url, sha512: files[0].sha512, releaseDate: '2026-10-24T00:00:00.000Z' }, { lineWidth: 8000, noRefs: true });
  const latest = (arch, d) => dump({ url: own(`windows-${arch}.exe`), sha512: sha(d), size: 7 });
  const windows = { 'windows-x64': latest('x64', '1'), 'windows-arm64': latest('arm64', '2') };
  const text = mergeLatest('0.1.6', windows), merged = yaml.load(text);
  assert.deepEqual(merged.files.map((file) => [file.url, file.sha512]), [[own('windows-x64.exe'), sha('1')], [own('windows-arm64.exe'), sha('2')]]);
  assert.deepEqual([merged.version, merged.path, merged.sha512], ['0.1.6', own('windows-x64.exe'), sha('1')]);
  // One build's file goes through as it is.
  const linux = dump({ url: own('linux-x86_64.AppImage'), sha512: sha('3'), size: 7, blockMapSize: 9 });
  assert.equal(mergeLatest('0.1.6', { 'linux-x64': linux }), linux);
  // A Mac's file names two: the .zip the updater takes, which is the top level's, and the .dmg.
  const mac = (arch, chip, zip, dmg) => dump({ url: own(`mac-${arch}.zip`), sha512: sha(zip), size: 7 }, { url: own(`mac-${chip}.dmg`), sha512: sha(dmg), size: 8 });
  const intel = mac('x64', 'intel', '4', '5'), both = yaml.load(mergeLatest('0.1.6', { 'mac-x64': intel, 'mac-arm64': mac('arm64', 'apple-chip', '6', '7') }));
  assert.deepEqual(both.files.map((file) => [file.url, file.sha512, file.size]), [[own('mac-x64.zip'), sha('4'), 7], [own('mac-intel.dmg'), sha('5'), 8], [own('mac-arm64.zip'), sha('6'), 7], [own('mac-apple-chip.dmg'), sha('7'), 8]]);
  assert.deepEqual([both.path, both.sha512], [own('mac-x64.zip'), sha('4')]);
  // One chip's alone: the same file, and older apps are held back; a pair is not.
  assert.deepEqual(yaml.load(mergeLatest('0.1.6', { 'mac-x64': intel })), { ...yaml.load(intel), minimumSystemVersion: '99.0.0' });
  assert.equal(both.minimumSystemVersion, undefined);

  // Any other line, name or order stops the release: each of these is good YAML an updater would read.
  const refused = (change) => { const bad = change(windows['windows-x64']); assert.notEqual(bad, windows['windows-x64']); yaml.load(bad);
    assert.throws(() => mergeLatest('0.1.6', { ...windows, 'windows-x64': bad }), /update-feed-refused/, bad); };
  const other = `url: https://example.invalid/p9-arm64.exe\n    sha512: ${sha('9')}\n    size: 7\n`;
  refused((t) => t.replace('files:\n', `files:\n  - {url: "https://example.invalid/p9-arm64.exe", sha512: "${sha('9')}", size: 1}\n`));
  refused((t) => t.replace('files:\n', `files:\n  - ${other}`));
  refused((t) => t.replace('path:', `  - ${other}path:`));
  refused((t) => t.replace('  - url: p9-', '  - url: https://example.invalid/p9-'));
  refused((t) => t.replaceAll('windows-x64', 'windows-arm64'));
  refused((t) => t.replace('    size: 7\n', '    size: 7\n    isAdminRightsRequired: true\n'));
  refused((t) => t.replace(/^path: .*$/m, 'path: https://example.invalid/p9.exe'));
  refused((t) => t.replace(/^sha512: .*$/m, `sha512: ${sha('9')}`));
  refused((t) => t + 'stagingPercentage: 1\n');
  refused((t) => t + '# more\n');
  refused((t) => t.replaceAll('0.1.6', '0.1.5'));
  refused(() => 'version: 0.1.6\n');
});

test('a candidate build takes only <package.json version>-rc.<n>', () => {
  for (const wanted of ['0.1.5-rc.1', '0.1.5-rc.12']) assert.equal(candidateVersion('0.1.5', wanted), wanted);
  for (const wanted of ['', '0.1.5', '0.1.6-rc.1', '0.1.5-rc.0', '0.1.5-rc.01', '0.1.5-rc.1a', '0.1.5-rc.1 ', 'v0.1.5-rc.1', '0.1.5-rc.1\nx', '0.1.5-beta.1']) {
    assert.throws(() => candidateVersion('0.1.5', wanted), /not-a-candidate/, JSON.stringify(wanted));
  }
  assert.throws(() => candidateVersion('0.1.5-rc.1', '0.1.5-rc.1-rc.1'), /not-a-candidate/);
});

// O24/O24b (0.1.9): once an update is downloaded P9 asks, with the release's own list of changes. Update now closes P9,
// installs and reopens it (quitAndInstall silent and force-run: the assisted installer starts P9 again only then).
// O24b: Later, or no answer at all (the box closed without a button, or P9 quit), installs nothing — 0.1.9-before-O24b
// marked the version for the next open, which then installed it unasked — and every open asks again, forever; only
// Update now (or Settings → Maintenance) installs. quitting P9 never installs (0.1.8's install-on-quit ran behind a
// reopened window and never reopened P9).
test('O24b: Later or no answer installs nothing and the next open asks again; only Update now installs', async () => {
  const settle = () => new Promise(done => setTimeout(done, 20));
  const make = () => {
    const fake = new EventEmitter(), calls = [];
    fake.checkForUpdates = async () => { calls.push('check'); };
    fake.downloadUpdate = async () => { calls.push('download'); };
    fake.quitAndInstall = (...args) => calls.push('install ' + args.join());
    return { fake, calls };
  };
  // The "install at the next open" mark 0.1.9 wrote at download (update-pending.json, shared across opens). O24b's code
  // ignores it — it is passed anyway so the same test on the old code fails: the old code wrote it at download and
  // installed from it at the next open.
  let waiting = null;
  const pending = { get: () => waiting, set: v => { waiting = v; } };
  const resources = await feed();
  const start = (fake, more) => startUpdater({ app: { isPackaged: true }, version: '1.0.0', log() {}, resources, platform: 'win32', env: {},
    load: async () => fake, pending, ...more });
  // The release body as GitHub's feed gives it: the list before "## Install", tags and entities gone.
  const html = '<p>What changed (#19):</p>\n<ul>\n<li><strong>Restart</strong> &amp; reopen after an update.</li>\n'
    + '<li>Doctor shows <code>bash</code> output.</li>\n</ul>\n<h2>Install</h2>\n<ul><li>Download the .exe</li></ul>';
  const notes = ['Restart & reopen after an update.', 'Doctor shows bash output.'];

  // Update now: the popup lists the release's changes, and it installs (P9 reopens on the new version).
  let { fake, calls } = make(), asked = [];
  let updates = await start(fake, { ready: async q => { asked.push(q); return 'now'; } });
  updates.check();
  fake.emit('update-available', { version: '1.0.1' });
  fake.emit('update-downloaded', { version: '1.0.1', releaseNotes: html });
  await settle();
  assert.deepEqual(asked, [{ version: '1.0.1', notes }]);
  assert.deepEqual([calls, fake.autoInstallOnAppQuit], [['check', 'download', 'install true,true'], false]);

  // Later (notes as an array of { note } with Markdown still give the list): nothing installs, not even on quit.
  ({ fake, calls } = make()); asked = [];
  updates = await start(fake, { ready: async q => { asked.push(q); return 'later'; } });
  updates.check();
  fake.emit('update-available', { version: '1.0.1' });
  fake.emit('update-downloaded', { version: '1.0.1', releaseNotes: [{ version: '1.0.1', note: 'What changed:\n- **One** fix\n- `Two`\n\n## Install\n- x' }] });
  await settle();
  assert.deepEqual(asked, [{ version: '1.0.1', notes: ['One fix', 'Two'] }]);
  assert.deepEqual([calls, fake.autoInstallOnAppQuit, updates.read().state], [['check', 'download'], false, 'ready']);

  // The open after Later: the check finds the downloaded version again, the popup asks again, Later installs nothing
  // again — every open, forever, never on its own.
  for (const which of ['second', 'third']) {
    ({ fake, calls } = make()); asked = [];
    updates = await start(fake, { ready: async q => { asked.push(q); return 'later'; } });
    updates.check();
    fake.emit('update-available', { version: '1.0.1' });
    fake.emit('update-downloaded', { version: '1.0.1', releaseNotes: null });
    await settle();
    assert.deepEqual([asked, calls], [[{ version: '1.0.1', notes: [] }], ['check', 'download']], 'asked again, installed nothing: ' + which);
  }

  // No answer at all (the box closed without a button, or P9 quit before answering): nothing installs either, and the
  // next open asks again.
  ({ fake, calls } = make()); asked = [];
  updates = await start(fake, { ready: q => { asked.push(q); return new Promise(() => {}); } });
  updates.check();
  fake.emit('update-available', { version: '1.0.1' });
  fake.emit('update-downloaded', { version: '1.0.1', releaseNotes: null });
  await settle();
  assert.deepEqual([asked, calls], [[{ version: '1.0.1', notes: [] }], ['check', 'download']], 'no answer, no install');
  ({ fake, calls } = make()); asked = [];
  updates = await start(fake, { ready: async q => { asked.push(q); return 'later'; } });
  updates.check();
  fake.emit('update-available', { version: '1.0.1' });
  fake.emit('update-downloaded', { version: '1.0.1', releaseNotes: null });
  await settle();
  assert.deepEqual([asked, calls], [[{ version: '1.0.1', notes: [] }], ['check', 'download']], 'asked again after no answer');

  // No open ever installed on its own, and nothing was left marked to install: only Update now installs (Settings →
  // Maintenance installs at once the same way).
  assert.equal(waiting, null, 'no version was marked for the next open');
  ({ fake, calls } = make());
  updates = await start(fake, { ready: async () => 'later' });
  updates.check();
  fake.emit('update-available', { version: '1.0.1' });
  fake.emit('update-downloaded', { version: '1.0.1' });
  await settle();
  assert.equal(updates.install().state, 'ready');
  await settle();
  assert.deepEqual(calls, ['check', 'download', 'install true,true']);
});
