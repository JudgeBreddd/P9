// The server updates itself on connect (item 14, spec tunnel-file-transfer.md checks 1 and 6, threat model row 62).
// Throwaway daemons in throwaway homes, each pointed (--update-root) at a stand-in checkout in its own temp folder, with
// stand-in pnpm and systemd-run first on PATH: nothing builds for real and no service restarts. The swap script runs
// directly against a tiny daemon that a stand-in systemctl restarts.
import test from 'node:test';
import assert from 'node:assert/strict';
import { chmod, mkdir, mkdtemp, readFile, readdir, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { existsSync, readFileSync } from 'node:fs';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import http2 from 'node:http';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { chromium, _electron } from '@playwright/test';
import { daemon, remoteDaemon, http, authenticated, root, passkeyDevice, enrollDevice } from './helpers.mjs';
import { failureWords, newer, newestRelease, RELEASE_FILES, releaseFiles, releasesAsk, triedBefore } from '../apps/server/update.mjs';
import { unitOf } from '../apps/server/windows.mjs';
import { PIECE } from '../apps/server/pieces.mjs';
import { daemonRequest } from '../scripts/teh.mjs';
import { draftFiles } from '../scripts/nightly.mjs';
import { updateServer, updateAsker, slimOnce, names } from '../apps/desktop/server-update.mjs';
import { rebuildStandIns } from '../apps/server/server.mjs';

const skip = process.platform === 'win32' ? 'a server update is Linux only (systemd, a source checkout)' : false;
const VERSION = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8')).version;
const bump = (v) => v.replace(/^(\d+)\.(\d+)\.(\d+).*$/, (_, a, b, c) => a + '.' + b + '.' + (Number(c) + 1));
const NEXT = bump(VERSION);
const fake = path.join(root, 'test/fake-acp-agent.mjs');
// more: what the test can see at the timeout, said with it (O95: W1's saved CI log had only the test's name).
const until = async (check, what, ms = 20000, more) => {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise((resolve) => setTimeout(resolve, 100))) { const v = await check(); if (v) return v; }
  assert.fail('timed out: ' + what + (more ? '; ' + await more().catch((error) => 'more failed: ' + error.message) : ''));
};
const call = (instance, route, method = 'GET', body) => http({ socketPath: path.join(instance.state, 'daemon.sock'), route, method,
  headers: { ...authenticated(instance.credentials), ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
  body: body === undefined ? undefined : JSON.stringify(body) }).then((r) => ({ status: r.status, ...(r.status === 404 ? {} : JSON.parse(r.text)) }));
const sh = async (file, text) => { await writeFile(file, '#!/bin/sh\n' + text); await chmod(file, 0o755); };
const lines = (file) => readFile(file, 'utf8').then((t) => t.trim().split('\n').filter(Boolean), () => []);
// The phase says restarting a moment before the stand-in systemd-run has written its line.
const swapCall = (instance) => until(async () => (await lines(instance.log.run))[0], 'systemd-run called');

// A checkout's few files: what update.mjs checks for. extra: more files (name -> text).
async function tree(folder, version, extra = {}) {
  for (const [name, text] of Object.entries({ 'package.json': JSON.stringify({ name: 'p9', version }), 'pnpm-lock.yaml': '', 'apps/server/main.mjs': '', ...extra })) {
    await mkdir(path.dirname(path.join(folder, name)), { recursive: true });
    await writeFile(path.join(folder, name), text);
  }
}
// git archive's shape: one top folder (p9/), gzipped.
async function archive(version, extra) {
  const folder = await mkdtemp(path.join(os.tmpdir(), 'p9-upd-src-'));
  await tree(path.join(folder, 'p9'), version, extra);
  const file = path.join(folder, 'p9.tar.gz');
  execFileSync('tar', ['-czf', file, '-C', folder, 'p9']);
  const data = await readFile(file);
  return { file, data, sha256: createHash('sha256').update(data).digest('hex') };
}

// A daemon whose update root is a stand-in checkout of its own version, with stand-in pnpm and systemd-run.
async function server(t, { remote = false, args = [], systemdRun = '', env = {}, scopes = false } = {}) {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'p9-upd-'));
  const source = path.join(directory, 'share', 'source'), bin = path.join(directory, 'bin');
  await tree(source, VERSION);
  await mkdir(bin);
  const log = { pnpm: path.join(directory, 'pnpm.log'), run: path.join(directory, 'systemd-run.log') };
  // pnpm: notes each call and marks the tree built; a tree with a fail-build file fails.
  await sh(path.join(bin, 'pnpm'), `echo "$PWD $*" >> '${log.pnpm}'\n[ -e fail-build ] && { echo 'build broke' >&2; exit 1; }\necho built > built-$1\n`);
  // systemd-run: notes its argv (the swap command) and starts nothing, or what systemdRun says.
  // scopes: a chat's scope call runs its command here, unlogged, with no scope (holders on with no user manager).
  await sh(path.join(bin, 'systemd-run'), (scopes ? 'case " $* " in *" --scope "*) while [ "$1" != -- ]; do shift; done; shift; exec "$@";; esac\n' : '')
    + `printf '%s\\n' "$*" >> '${log.run}'\n` + systemdRun);
  // Settings as mission.test.mjs's teammate has them, so the phone's Mission tab answers.
  const setup = async ({ directory: home, workspace }) => {
    for (const folder of ['_waiting', 'hub', 'projects']) await mkdir(path.join(workspace, folder));
    await writeFile(path.join(workspace, 'hub/registry.json'), JSON.stringify({ scripts: [], apps: [], pages: [] }));
    await writeFile(path.join(workspace, 'projects/AGENTS.md'), '# Projects\n');
    await writeFile(path.join(home, 'settings.json'), JSON.stringify({ waiting: '_waiting', registry: 'hub/registry.json', primary: 'projects/AGENTS.md' }));
    return { path: bin + path.delimiter + process.env.PATH, env: { INVOCATION_ID: 'test', ...env },
      args: ['--acp-override', fake, '--update-root', source, '--settings', path.join(home, 'settings.json'), ...args] };
  };
  const instance = remote ? await remoteDaemon(t, { setup }) : await daemon(t, undefined, false, setup);
  return { ...instance, source, share: path.dirname(source), log };
}
async function push(instance, pushed, version, id = randomUUID()) {
  for (let offset = 0; offset < pushed.data.length; offset += PIECE) {
    const sent = await call(instance, '/update/' + id + '/part', 'POST', { offset, data: pushed.data.subarray(offset, offset + PIECE).toString('base64') });
    assert.equal(sent.status, 200, JSON.stringify(sent));
  }
  return call(instance, '/update/' + id + '/commit', 'POST', { version, bytes: pushed.data.length, sha256: pushed.sha256 });
}
const job = async (instance) => (await call(instance, '/update/status')).job;
const leftovers = async (instance) => (await readdir(instance.share)).filter((name) => name !== 'source');

test('update: semver order, a pre-release below its release', () => {
  assert.ok(newer('0.1.7', '0.1.6') && newer('0.2.0', '0.1.9') && newer('1.0.0', '0.9.9') && newer('0.1.10', '0.1.9'));
  assert.ok(newer('0.1.6', '0.1.6-rc.1') && newer('0.1.6-rc.2', '0.1.6-rc.1') && newer('0.1.6-rc.10', '0.1.6-rc.9') && newer('0.1.6-rc.1.1', '0.1.6-rc.1'));
  assert.ok(!newer('0.1.6', '0.1.6') && !newer('0.1.5', '0.1.6') && !newer('0.1.6-rc.1', '0.1.6') && !newer('x', '0.1.6') && !newer('0.1.7', 'x'));
});

test('a release says by its own files which systems and chips it is for', () => {
  const V = '0.2.0-beta.15', name = (end) => ({ name: `p9-event-horizon-${V}-${end}`, state: 'uploaded' });
  const assets = [name('linux-x86_64.AppImage'), name('windows-arm64.exe'), name('windows-x64.exe'), name('windows-x64.exe.blockmap'), { name: 'latest.yml', state: 'uploaded' }];
  assert.deepEqual(releaseFiles({ tag_name: 'v' + V, assets }).sort(), ['linux-x64', 'windows-arm64', 'windows-x64']);
  assert.ok(releaseFiles({ tag_name: 'v' + V, assets: [...assets, name('mac-arm64.zip')] }).includes('mac-arm64'));
  assert.deepEqual(releaseFiles({ tag_name: 'v' + V, assets: [name('mac-x64.dmg'), { ...name('mac-x64.zip'), state: 'starter' }, { name: 'p9-event-horizon-0.1.0-mac-x64.zip', state: 'uploaded' }, null] }), []);
  assert.deepEqual(releaseFiles({ tag_name: 'v' + V, assets: draftFiles(V).map((file) => ({ name: file, state: 'uploaded' })) }), Object.keys(RELEASE_FILES), 'the names a nightly is published with');
  for (const unknown of [null, {}, { tag_name: 'v' + V }, { tag_name: 'v' + V, assets: 'x' }]) assert.equal(releaseFiles(unknown), null);
});

test('update from the phone and p9 doctor: the newest release for the server\'s own kind, never a draft; a failed try is not tried again', () => {
  // A stable server asks GitHub's latest stable release (the list's first page is mostly nightlies); a beta reads the list.
  assert.equal(releasesAsk('https://x/releases', '0.1.9'), 'https://x/releases/latest');
  assert.equal(releasesAsk('https://x/releases', '0.2.0-beta.1'), 'https://x/releases?per_page=100');
  assert.equal(newestRelease({ tag_name: 'v0.1.10', prerelease: false }, '0.1.9'), '0.1.10', '/latest answers one release');
  const list = [{ tag_name: 'v0.3.0', draft: true }, { tag_name: 'v0.2.0-beta.3', prerelease: true }, { tag_name: 'v0.1.10' }, { tag_name: 'v0.1.9' }, { tag_name: 'nightly' }, null];
  assert.equal(newestRelease(list, '0.1.9'), '0.1.10', 'a stable server: stable releases only');
  assert.equal(newestRelease(list, '0.2.0-beta.1'), '0.2.0-beta.3', 'a beta server: betas and releases');
  assert.equal(newestRelease([{ tag_name: 'v0.1.11' }, { tag_name: 'v0.1.12-beta.1', prerelease: true }], '0.1.12-beta.0'), '0.1.12-beta.1');
  assert.equal(newestRelease({ message: 'API rate limit exceeded' }, '0.1.9'), null);
  assert.deepEqual(triedBefore({ result: { version: '0.1.10', ok: false, reason: 'start-failed', rolledBack: true, steps: [] } }, '0.1.10'),
    { phase: 'rolled-back', reason: 'start-failed', rolledBack: true, steps: [] });
  assert.deepEqual(triedBefore({ job: { phase: 'failed', version: '0.1.10', error: 'build-failed', logTail: 'x' } }, '0.1.10'), { phase: 'failed', error: 'build-failed', log: 'x' });
  for (const error of ['incomplete', 'download-failed']) assert.equal(triedBefore({ job: { phase: 'failed', version: '0.1.10', error } }, '0.1.10'), null, error + ' tries again');
  assert.equal(triedBefore({ result: { version: '0.1.10', ok: false } }, '0.1.11'), null, 'a newer version tries again');
  assert.equal(triedBefore({ result: { version: '0.1.10', ok: true } }, '0.1.10'), null);
});

// A stand-in GitHub: the release list at /releases and each tag's source archive at /archive/v<version>.tar.gz.
async function github(t, releases, archives) {
  const asked = [];
  const site = http2.createServer((req, res) => {
    asked.push(req.url);
    // GitHub's list (one page of 100) and its latest stable release (404 when there is none).
    if (req.url.startsWith('/releases')) {
      if (typeof releases === 'number') return res.writeHead(releases).end();
      if (req.url === '/releases/latest') { const one = releases.find((r) => !r.draft && !r.prerelease); return one ? res.end(JSON.stringify(one)) : res.writeHead(404).end(); }
      return res.end(JSON.stringify(releases.slice(0, 100)));
    }
    const file = archives[req.url.replace(/^\/archive\/v|\.tar\.gz$/g, '')];
    file ? res.end(file.data) : res.writeHead(404).end();
  });
  await new Promise((resolve) => site.listen(0, '127.0.0.1', resolve));
  t.after(() => site.close());
  const base = 'http://127.0.0.1:' + site.address().port;
  return { asked, args: ['--update-releases', base + '/releases', '--update-archive', base + '/archive/'] };
}

test('update from the phone: GET /update names the newest release; POST takes no version, needs CSRF and runs /update/fetch\'s path', { skip, timeout: 90000 }, async (t) => {
  // The pre-release is the newest; only a server on a pre-release takes it.
  const PRE = bump(NEXT) + '-beta.1', expected = /-/.test(VERSION) ? PRE : NEXT;
  const site = await github(t, [{ tag_name: 'v' + PRE, prerelease: true }, { tag_name: 'v' + NEXT }, { tag_name: 'v9.9.9', draft: true }],
    { [NEXT]: await archive(NEXT), [PRE]: await archive(PRE) });
  const instance = await server(t, { remote: true, args: site.args });
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const session = await enrollDevice(instance, await passkeyDevice(browser, instance, 'phone'));
  const phone = (method, body, headers = {}) => instance.remote('/update', { method, session, body, headers: { 'x-p9-op': randomUUID(), ...headers } });

  const offer = await phone('GET');
  assert.equal(offer.status, 200, offer.text);
  assert.deepEqual(offer.body, { version: VERSION, supported: true, latest: expected, newer: true });
  assert.equal((await phone('POST', {}, { 'x-p9-csrf': 'wrong' })).status, 403, 'no CSRF token, no update');
  const named = await phone('POST', { version: '9.9.9' });
  assert.deepEqual([named.status, named.body.error], [400, 'request-refused'], 'the phone names no version');
  assert.equal(await job(instance), undefined);

  const started = await phone('POST', {});
  assert.equal(started.status, 202, started.text);
  await until(async () => (await job(instance))?.phase === 'restarting', 'downloaded, built and handed over');
  await swapCall(instance);
  const releases = (asked) => asked.filter((url) => url.startsWith('/releases'));
  assert.deepEqual(site.asked.filter((url) => !url.startsWith('/releases')), ['/archive/v' + expected + '.tar.gz']);
  assert.equal(releases(site.asked).length, 1, 'one ask of GitHub, kept for the POST');
  const during = await phone('GET');
  assert.deepEqual(during.body.job, { id: started.body.id, phase: 'restarting', version: expected, turns: 0 });
  assert.ok(!/logTail|steps|\/tmp\//.test(during.text), 'no build log or paths for the phone: ' + during.text);
  const again = await phone('POST', {});
  assert.deepEqual([again.status, again.body.error], [409, 'update-running']);
  assert.deepEqual((await call(instance, '/update/latest')).job.phase, 'restarting', 'p9 doctor reads the same check');
  assert.equal(releases(site.asked).length, 1, 'while the update runs, its state alone: no ask of GitHub');
});

test('update from the phone: a version that failed to build is tried again on a press, with its failure in words; no newer release or no answer from GitHub offers nothing', { skip, timeout: 90000 }, async (t) => {
  const site = await github(t, [{ tag_name: 'v' + NEXT }], { [NEXT]: await archive(NEXT, { 'fail-build': '' }) });
  const instance = await server(t, { remote: true, args: site.args });
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const session = await enrollDevice(instance, await passkeyDevice(browser, instance, 'phone'));
  const phone = (method, body) => instance.remote('/update', { method, session, body, headers: { 'x-p9-op': randomUUID() } });
  assert.equal((await phone('POST', {})).status, 202);
  await until(async () => (await job(instance))?.phase === 'failed', 'the build failed');
  const offer = (await phone('GET')).body;
  assert.deepEqual([offer.newer, offer.tried, offer.job.phase, offer.job.error, offer.job.why], [true, undefined, 'failed', 'build-failed', 'the new version did not build']);
  assert.ok(!('logTail' in offer.job));
  const first = offer.job.id, again = await phone('POST', {});
  assert.equal(again.status, 202, 'a press tries a failed build again: ' + again.text);
  await until(async () => { const j = await job(instance); return j?.id !== first && j?.phase === 'failed'; }, 'the second build failed too');
  assert.equal((await lines(instance.log.run)).length, 0, 'nothing swapped');

  for (const [releases, want] of [[[{ tag_name: 'v' + VERSION }], { latest: VERSION, newer: false }], [500, { latest: null, newer: false, error: 'check-failed: HTTP 500' }]]) {
    const other = await github(t, releases, {});
    const desk = await server(t, { args: other.args });
    const check = await call(desk, '/update/latest');
    assert.deepEqual({ latest: check.latest, newer: check.newer, ...(check.error ? { error: check.error } : {}) }, want, JSON.stringify(releases));
    if (check.error) assert.equal((await call(desk, '/update/latest')).error, check.error, 'a failed ask is kept a while');
    if (check.error) assert.equal(other.asked.length, 1, 'so a GitHub that is down is not asked on every look');
  }
});

test('update check 1: every /update route needs the desktop cookie and is not on the phone listener', { skip, timeout: 60000 }, async (t) => {
  const instance = await server(t, { remote: true });
  const ROUTES = [['POST', '/update/' + randomUUID() + '/part', { offset: 0, data: '' }], ['POST', '/update/' + randomUUID() + '/commit', { version: NEXT }],
    ['POST', '/update/fetch', { version: NEXT }], ['GET', '/update/status'], ['GET', '/update/latest']];
  for (const [method, route, body] of ROUTES) {
    const anonymous = await http({ socketPath: path.join(instance.state, 'daemon.sock'), route, method,
      headers: body ? { 'content-type': 'application/json' } : {}, body: body && JSON.stringify(body) });
    assert.equal(anonymous.status, 401, method + ' ' + route + ' without the cookie');
  }
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const session = await enrollDevice(instance, await passkeyDevice(browser, instance, 'phone'));
  for (const [method, route, body] of ROUTES) {
    const phone = await instance.remote(route, { method, session, body, headers: { 'x-p9-op': randomUUID() } });
    assert.equal(phone.status, 404, method + ' ' + route + ' on the phone listener');
  }
  const status = await call(instance, '/update/status');
  assert.equal(status.status, 200);
  assert.deepEqual([status.version, status.supported], [VERSION, true]);
  assert.deepEqual(await lines(instance.log.run), []);
});

test('update check 6: the same or an older version is refused on every route, and nothing is unpacked', { skip, timeout: 60000 }, async (t) => {
  const instance = await server(t);
  // x.y.0-0, the lowest version of x.y.0 (a number sorts below a word): -rc.1 is newer than 0.2.0-beta.0.
  const older = VERSION.replace(/^(\d+)\.(\d+)\.\d+.*$/, (_, a, b) => a + '.' + b + '.0-0');
  for (const version of [VERSION, older, '0.0.1']) {
    const pushed = await push(instance, await archive(version), version);
    assert.deepEqual([pushed.status, pushed.error, pushed.version], [409, 'not-newer', VERSION], version);
    const fetched = await call(instance, '/update/fetch', 'POST', { version });
    assert.deepEqual([fetched.status, fetched.error], [409, 'not-newer'], version);
  }
  assert.equal((await call(instance, '/update/fetch', 'POST', { version: 'v' + NEXT })).status, 400);
  assert.equal(await job(instance), undefined);
  assert.deepEqual(await leftovers(instance), []);
  assert.deepEqual([await lines(instance.log.pnpm), await lines(instance.log.run)], [[], []]);
  assert.equal(JSON.parse(await readFile(path.join(instance.source, 'package.json'), 'utf8')).version, VERSION);
});

test('update: a newer version builds beside the checkout, waits for the turn, then holds new starts and hands over to the swap', { skip, timeout: 60000 }, async (t) => {
  const instance = await server(t);
  const id = (await call(instance, '/chat', 'POST', { provider: 'claude' })).conversation;
  assert.equal((await call(instance, '/chat/' + id + '/prompt', 'POST', { text: 'slow' })).status, 202);
  await until(async () => (await call(instance, '/chat')).conversations.find((c) => c.id === id).state === 'turn', 'the slow turn started');
  // The stub hands back the Electron it was asked about: the checkout's, where the swap moves the build (c13).
  const deps = 'export async function ensureDependencies(o) { console.log("placing"); return { placed: ["git"], missing: [{ id: "tmux", why: "terminals", command: "sudo apt install tmux" }, { id: "electron", why: o.electron, command: "" }] }; }\n';
  const pushed = await push(instance, await archive(NEXT, { 'scripts/deps.mjs': deps }), NEXT);
  assert.equal(pushed.status, 202, JSON.stringify(pushed));
  const waiting = await until(async () => { const j = await job(instance); return j?.phase === 'waiting-turns' && j; }, 'waiting for the turn');
  assert.equal(waiting.turns, 1);
  assert.deepEqual(waiting.missing, [{ id: 'tmux', why: 'terminals', command: 'sudo apt install tmux' },
    { id: 'electron', why: path.join(instance.source, 'node_modules', 'electron', 'dist', 'electron'), command: '' }]);
  // O301: the same list is kept beside the swap's result, so it outlives the restart that ends this job.
  assert.deepEqual((await call(instance, '/update/status')).report, { id: pushed.id, missing: waiting.missing });
  const next = path.join(instance.share, 'source.new-' + pushed.id);
  assert.ok(existsSync(path.join(next, 'built-install')) && existsSync(path.join(next, 'built-build')), 'built in the new tree');
  assert.deepEqual((await lines(instance.log.pnpm)).map((l) => l.split(' ').slice(1).join(' ')), ['install --frozen-lockfile --ignore-scripts', 'build']);
  assert.equal(JSON.parse(await readFile(path.join(instance.source, 'package.json'), 'utf8')).version, VERSION, 'the running checkout untouched');
  const mission = await call(instance, '/mission');
  assert.deepEqual([mission.status, mission.update], [200, { phase: 'waiting-turns', version: NEXT, turns: 1 }], JSON.stringify(mission));
  // A second update meanwhile is refused; the turn keeps running for 2 more polls and nothing restarts.
  assert.equal((await call(instance, '/update/fetch', 'POST', { version: bump(NEXT) })).error, 'update-running');
  await new Promise((resolve) => setTimeout(resolve, 4500));
  assert.deepEqual(await lines(instance.log.run), []);
  assert.equal((await call(instance, '/chat/' + id + '/stop', 'POST')).status, 200);
  await until(async () => (await job(instance))?.phase === 'restarting', 'the swap started');
  const swap = await swapCall(instance);
  assert.match(swap, new RegExp('^--user --unit p9-update-' + pushed.id.slice(0, 8) + ' --collect --quiet -- \\S+ \\S+/scripts/update-swap\\.mjs --root ' + instance.source
    + ' --next ' + next + ' --version ' + NEXT + ' --from ' + VERSION + ' --id ' + pushed.id + ' '));
  // O6: the swap restarts this daemon's own unit, named from its state folder; a dev daemon's (p9-dev) never the daily one.
  assert.match(swap, / --service p9-foundation --wait /);
  assert.deepEqual(['/run/user/1000/p9-dev', '/run/user/1000/p9-foundation', '/tmp/x/state', '/run/p9-Dev'].map(unitOf),
    ['p9-dev', 'p9-foundation', 'p9-foundation', 'p9-foundation']);
  // Held: a message now would start a turn the restart cuts off.
  const refused = await call(instance, '/chat/' + id + '/prompt', 'POST', { text: 'hello' });
  assert.deepEqual([refused.status, refused.error], [503, 'updating']);
});

// CVE-2026-143945: the unit names one Node by its version, so the update moves it to the new version's pin before the swap.
// The new tree's dependency check is this checkout's real one, down to install.sh; only the download is a stand-in.
test('update: the service moves to the new Node before the swap; a bad download stops the update with the unit and the running P9 as they were', { skip, timeout: 60000 }, async (t) => {
  const pinned = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8')).engines.node, arch = process.arch === 'arm64' ? 'arm64' : 'x64';
  const deps = `export { ensureDependencies } from ${JSON.stringify(path.join(root, 'scripts/deps.mjs'))};\n`;
  for (const good of [false, true]) {
    const home = await mkdtemp(path.join(os.tmpdir(), 'p9-upd-home-'));
    t.after(() => rm(home, { recursive: true, force: true }));
    const instance = await server(t, { env: { HOME: home } }), bin = path.join(path.dirname(instance.share), 'bin'), share = path.join(home, '.local', 'share', 'p9');
    const at = (version) => path.join(share, `node-v${version}-linux-${arch}`, 'bin', 'node'), unit = path.join(home, '.config', 'systemd', 'user', 'p9-foundation.service');
    await sh(path.join(bin, 'systemctl'), `echo "$*" >> '${bin}/systemctl.log'\n`);
    await sh(path.join(bin, 'curl'), 'while [ $# -gt 0 ]; do [ "$1" = -o ] && out=$2; shift; done\necho tarball > "$out"\n');
    await sh(path.join(bin, 'sha256sum'), `cat >/dev/null\nexit ${good ? 0 : 1}\n`);
    await sh(path.join(bin, 'tar'), `case "$*" in *node.tar.gz*) ;; *) exec /usr/bin/tar "$@";; esac\nwhile [ $# -gt 0 ]; do [ "$1" = -C ] && d=$2; shift; done\n`
      + `mkdir -p "$d/node-v${pinned}-linux-${arch}/bin"\nf="$d/node-v${pinned}-linux-${arch}/bin/node"\nprintf '#!/bin/sh\\necho v${pinned}\\n' > "$f"\nchmod +x "$f"\n`);
    const text = `[Service]\nExecStart="${at('26.10.0')}" "${instance.source}/apps/server/main.mjs"\n`;
    await mkdir(path.dirname(unit), { recursive: true }); await writeFile(unit, text);
    const pushed = await push(instance, await archive(NEXT, { 'scripts/deps.mjs': deps }), NEXT);
    assert.equal(pushed.status, 202, JSON.stringify(pushed));
    const ended = await until(async () => { const j = await job(instance); return ['failed', 'restarting'].includes(j?.phase) && j; }, 'the update ended', 40000);
    if (good) {
      assert.equal(ended.phase, 'restarting', JSON.stringify(ended));
      assert.equal(await readFile(unit, 'utf8'), text.replace(at('26.10.0'), at(pinned)));
      assert.deepEqual(await lines(path.join(bin, 'systemctl.log')), ['--user daemon-reload']);
      await swapCall(instance);
    } else {
      assert.deepEqual([ended.phase, ended.error], ['failed', 'dependency-check-failed'], JSON.stringify(ended));
      assert.match(ended.logTail, /Node was not updated, so P9 was not either: .*does not match its pinned checksum/);
      assert.equal(await readFile(unit, 'utf8'), text);
      assert.deepEqual([await lines(instance.log.run), await leftovers(instance)], [[], []], 'no swap, and the new tree is gone');
      const status = await call(instance, '/update/status');
      assert.deepEqual([status.version, status.node], [VERSION, process.versions.node], 'the running P9 answers, with its Node');
    }
  }
});

// Agents survive a server update (holders.mjs): with holders on, a running turn outlives the restart, so the update does
// not wait for it; it writes the pass with a deadline just before the swap and tells the swap where it is. The holders
// themselves, on a real user manager: test/systemd/survive-update.mjs.
test('update with holders on: no wait for the running turn, the pass is written just before the swap and handed to it', { skip, timeout: 60000 }, async (t) => {
  const runtime = await mkdtemp(path.join(os.tmpdir(), 'p9-run-'));
  await mkdir(path.join(runtime, 'systemd'));
  await writeFile(path.join(runtime, 'systemd', 'private'), ''); // what hasUserManager looks for
  const instance = await server(t, { env: { XDG_RUNTIME_DIR: runtime }, scopes: true });
  // The stubbed swap never removes the pass: removed before the daemon stops (t.after hooks run in order, after server()'s), so
  // its close stops the chat and leaves no holder; then the folder.
  let pass = null;
  instance.beforeStop(async () => { if (pass) await rm(pass, { force: true }); });
  t.after(() => rm(runtime, { recursive: true, force: true }));
  const id = (await call(instance, '/chat', 'POST', { provider: 'claude' })).conversation;
  assert.equal((await call(instance, '/chat/' + id + '/prompt', 'POST', { text: 'slow' })).status, 202);
  await until(async () => (await call(instance, '/chat')).conversations.find((c) => c.id === id).state === 'turn', 'the slow turn started');
  const pushed = await push(instance, await archive(NEXT), NEXT);
  assert.equal(pushed.status, 202, JSON.stringify(pushed));
  await until(async () => (await job(instance))?.phase === 'restarting', 'the swap started with the turn still running');
  assert.equal((await call(instance, '/chat')).conversations.find((c) => c.id === id).state, 'turn', 'the turn was not stopped');
  const [holders] = await readdir(path.join(runtime, 'p9-holders'));
  pass = path.join(runtime, 'p9-holders', holders, 'pass.json');
  const { deadline } = JSON.parse(await readFile(pass, 'utf8'));
  assert.ok(deadline > Date.now() + 15 * 60_000 && deadline <= Date.now() + 20 * 60_000, 'a 20-minute pass');
  assert.match(await swapCall(instance), new RegExp(' --pass ' + pass.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '( |$)'));
  const refused = await call(instance, '/chat/' + id + '/prompt', 'POST', { text: 'hello' });
  assert.deepEqual([refused.status, refused.error], [503, 'updating'], 'new starts are still held');
});

test('update: a failed build removes the new tree, the old checkout runs on, and starts are not held', { skip, timeout: 60000 }, async (t) => {
  const instance = await server(t);
  const pushed = await push(instance, await archive(NEXT, { 'fail-build': '' }), NEXT);
  assert.equal(pushed.status, 202);
  const failed = await until(async () => { const j = await job(instance); return j?.phase === 'failed' && j; }, 'the build failed');
  assert.equal(failed.error, 'build-failed');
  assert.match(failed.logTail, /build broke/);
  assert.match(failed.logTail, /-> exit \d+\nfailed: build-failed\n$/, 'the step\'s exit code, then the failure');
  assert.deepEqual(await leftovers(instance), []);
  assert.deepEqual(await lines(instance.log.run), []);
  const id = (await call(instance, '/chat', 'POST', { provider: 'claude' })).conversation;
  assert.equal((await call(instance, '/chat/' + id + '/prompt', 'POST', { text: 'hello' })).status, 202);
  // A tarball whose package.json names another version than the commit said is refused before any build.
  const lying = await push(instance, await archive(bump(NEXT)), NEXT);
  assert.equal(lying.status, 202);
  assert.equal((await until(async () => { const j = await job(instance); return j?.phase === 'failed' && j.id === lying.id && j; }, 'refused')).error, 'version-mismatch');
  assert.equal((await lines(instance.log.pnpm)).length, 1);
});

test('update: a last result that cannot be removed fails the update before the swap, and starts are not held', { skip, timeout: 60000 }, async (t) => {
  const instance = await server(t);
  await mkdir(path.join(updateFolder(instance), 'result.json'), { recursive: true }); // a folder there: the removal is refused
  assert.equal((await push(instance, await archive(NEXT), NEXT)).status, 202);
  const failed = await until(async () => { const j = await job(instance); return j?.phase === 'failed' && j; }, 'the update failed');
  assert.equal(failed.error, 'update-failed');
  assert.deepEqual([await lines(instance.log.run), await leftovers(instance)], [[], []]);
  const id = (await call(instance, '/chat', 'POST', { provider: 'claude' })).conversation;
  assert.equal((await call(instance, '/chat/' + id + '/prompt', 'POST', { text: 'hello' })).status, 202);
});

test('update: a packaged app has the server download its version; a missing release fails cleanly', { skip, timeout: 60000 }, async (t) => {
  const pushed = await archive(NEXT);
  const asked = [];
  const site = http2.createServer((req, res) => { asked.push(req.url); req.url === '/v' + NEXT + '.tar.gz' ? res.end(pushed.data) : res.writeHead(404).end(); });
  await new Promise((resolve) => site.listen(0, '127.0.0.1', resolve));
  t.after(() => site.close());
  const instance = await server(t, { args: ['--update-archive', 'http://127.0.0.1:' + site.address().port + '/'] });
  const started = await call(instance, '/update/fetch', 'POST', { version: NEXT });
  assert.equal(started.status, 202, JSON.stringify(started));
  await until(async () => (await job(instance))?.phase === 'restarting', 'downloaded, built and handed over');
  assert.deepEqual(asked, ['/v' + NEXT + '.tar.gz']);
  await swapCall(instance);
  assert.equal((await lines(instance.log.run)).length, 1);
});

test('update: a missing release fails as download-failed, nothing is built, and last-try.json keeps the try for p9 doctor', { skip, timeout: 60000 }, async (t) => {
  const site = http2.createServer((req, res) => res.writeHead(404).end());
  await new Promise((resolve) => site.listen(0, '127.0.0.1', resolve));
  t.after(() => site.close());
  const instance = await server(t, { args: ['--update-archive', 'http://127.0.0.1:' + site.address().port + '/'] });
  assert.equal((await call(instance, '/update/fetch', 'POST', { version: NEXT })).status, 202);
  const failed = await until(async () => { const j = await job(instance); return j?.phase === 'failed' && j; }, 'failed');
  assert.deepEqual([failed.error, failed.detail], ['download-failed', 'HTTP 404']);
  assert.deepEqual([await lines(instance.log.pnpm), await leftovers(instance)], [[], []]);
  const tried = JSON.parse(await readFile(path.join(updateFolder(instance), 'last-try.json'), 'utf8'));
  assert.deepEqual([tried.id, tried.version, tried.from, tried.phase, tried.error, tried.detail, typeof tried.at], [failed.id, NEXT, VERSION, 'failed', 'download-failed', 'HTTP 404', 'number']);
});

// The laptop's half (apps/desktop/server-update.mjs) against a real daemon: check() is the tunnel's /health.
const laptop = (instance, options) => {
  const events = [];
  const check = () => daemonRequest(instance.state, 'GET', '/health').then((r) => r.body);
  return { events, run: () => updateServer({ state: instance.state, check, host: 'test', tell: (event) => { events.push(event); }, ...options }) };
};

test('update, laptop: an app older than its server is told so and never starts an update', { skip, timeout: 60000 }, async (t) => {
  const instance = await server(t);
  const { events, run } = laptop(instance, { version: '0.0.1', checkout: root });
  assert.equal((await run()).phase, 'app-older');
  assert.deepEqual(events, [{ phase: 'app-older', host: 'test', server: VERSION, app: '0.0.1' }]);
  assert.deepEqual([(await call(instance, '/update/status')).job ?? null, await lines(instance.log.pnpm), await leftovers(instance)], [null, [], []]);
});

test('update, laptop: a checkout one version ahead pushes its HEAD and follows the server to the restart', { skip, timeout: 60000 }, async (t) => {
  const instance = await server(t);
  const checkout = await mkdtemp(path.join(os.tmpdir(), 'p9-upd-checkout-'));
  await tree(checkout, NEXT);
  const git = (...args) => execFileSync('git', ['-C', checkout, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args]);
  git('init', '-q'); git('add', '-A'); git('commit', '-qm', 'next');
  // Uncommitted edits are not sent: the server builds HEAD.
  await writeFile(path.join(checkout, 'package.json'), JSON.stringify({ name: 'p9', version: bump(NEXT) }));
  let stop = false;
  const { events, run } = laptop(instance, { version: NEXT, checkout, live: () => !stop });
  const following = run();
  await until(() => events.some((e) => e.phase === 'restarting'), 'the laptop saw the restart', 30000);
  stop = true;
  assert.equal((await following).phase, 'left');
  assert.equal(events.at(-1).phase, 'restarting');
  assert.ok(events.every((e) => ['building', 'waiting-turns', 'restarting'].includes(e.phase) && e.version === NEXT), JSON.stringify(events));
  const commit = git('rev-parse', 'HEAD').toString().trim();
  assert.equal((await call(instance, '/update/status')).job.commit, commit);
  assert.ok((await swapCall(instance)).includes(' --version ' + NEXT + ' '));
});

// The daemon's NODE_OPTIONS: removing the last update's result.json takes a second, as on a busy disk.
const slowRemoval = '--import=data:text/javascript,' + encodeURIComponent(`import fs from 'node:fs/promises'; import { syncBuiltinESMExports } from 'node:module';
  const rm = fs.rm; fs.rm = async (file, options) => { if (String(file).endsWith('/update/result.json')) await new Promise((done) => setTimeout(done, 1000)); return rm(file, options); }; syncBuiltinESMExports();`);

// O301: the laptop's last event says what the remote still lacks, read from the report beside the result, so a poll that
// never saw a phase after the dependency check loses nothing; and a long command arrives whole (it was cut at 500).
test('update, laptop: the done event carries the whole setup list from the report beside the result', { skip, timeout: 60000 }, async (t) => {
  const instance = await server(t, { env: { NODE_OPTIONS: slowRemoval } }); // so a result written once the phase says restarting is not the one removed
  const checkout = await mkdtemp(path.join(os.tmpdir(), 'p9-upd-checkout-'));
  const command = 'sudo tee /etc/apparmor.d/p9 <<EOF\n' + 'x'.repeat(900) + '\nEOF';
  await tree(checkout, NEXT, { 'scripts/deps.mjs': 'export async function ensureDependencies() { return { placed: [], missing: [{ id: "sandbox", why: "window", command: ' + JSON.stringify(command) + ' }] }; }\n' });
  const git = (...args) => execFileSync('git', ['-C', checkout, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args]);
  git('init', '-q'); git('add', '-A'); git('commit', '-qm', 'next');
  const { events, run } = laptop(instance, { version: NEXT, checkout, deadline: 40000 }); // a lost result ends as timed-out, not as a hang
  const following = run();
  const restarting = await until(async () => { const j = await job(instance); return j?.phase === 'restarting' && j; }, 'the swap started', 30000);
  await writeFile(path.join(updateFolder(instance), 'result.json'), JSON.stringify({ id: restarting.id, version: NEXT, from: VERSION, ok: true, steps: [] }));
  assert.equal((await following).phase, 'done');
  assert.deepEqual(events.at(-1), { phase: 'done', host: 'test', version: NEXT, node: process.versions.node, missing: [{ id: 'sandbox', why: 'window', command }] }, JSON.stringify(events.at(-1)).slice(0, 300));
});

// W1: ask first, one rule for every build kind. ask names both versions; "Not now" leaves the server as
// it was (no job, nothing built, no pieces), for a checkout, a packaged app and a slim server alike.
test('W1: every build kind asks with both versions before it changes the server; declining leaves it as it was', { skip, timeout: 60000 }, async (t) => {
  const instance = await server(t);
  const checkout = await mkdtemp(path.join(os.tmpdir(), 'p9-upd-checkout-'));
  await tree(checkout, NEXT);
  const git = (...args) => execFileSync('git', ['-C', checkout, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args]);
  git('init', '-q'); git('add', '-A'); git('commit', '-qm', 'next');
  const asked = [], no = async (question) => { asked.push(question); return false; };
  for (const kind of [{ checkout }, { checkout: null }]) {
    // deadline: without the ask the update starts and is followed; this ends that follow in a second instead of hanging.
    const { events, run } = laptop(instance, { version: NEXT, ...kind, ask: no, deadline: 1000 });
    assert.deepEqual(await run(), { phase: 'declined' });
    assert.deepEqual(events, []);
  }
  let reinstalled = 0;
  const slim = await updateServer({ state: null, check: async () => ({ version: '0.1.5' }), version: NEXT, checkout: null, host: 'test', reinstall: () => { reinstalled++; }, ask: no });
  assert.deepEqual([slim, reinstalled], [{ phase: 'declined' }, 0]);
  assert.deepEqual(asked, [{ host: 'test', server: VERSION, app: NEXT }, { host: 'test', server: VERSION, app: NEXT }, { host: 'test', server: '0.1.5', app: NEXT }]);
  assert.deepEqual([(await call(instance, '/update/status')).job ?? null, await lines(instance.log.pnpm), await leftovers(instance)], [null, [], []]);
  // A yes given after the connection was replaced (the dialog stayed open while the window moved on) does nothing.
  let open = true;
  const late = laptop(instance, { version: NEXT, checkout, live: () => open, ask: async () => { open = false; return true; } });
  assert.deepEqual(await late.run(), { phase: 'gone' });
  const slimLate = await updateServer({ state: null, check: async () => ({ version: '0.1.5' }), version: NEXT, checkout: null, host: 'test', live: () => false, reinstall: () => { reinstalled++; }, ask: async () => true });
  assert.deepEqual([slimLate, reinstalled], [{ phase: 'gone' }, 0]);
  assert.deepEqual([(await call(instance, '/update/status')).job ?? null, await lines(instance.log.pnpm)], [null, []]);
  // A yes goes ahead as before (the checkout test above follows it to the restart): here the job starts.
  const { run } = laptop(instance, { version: NEXT, checkout, deadline: 1000, ask: async () => true });
  assert.notEqual((await run()).phase, 'gone');
  assert.equal((await call(instance, '/update/status')).job.version, NEXT);
});

// W1 in the window: the app itself, connected through the stand-in ssh to a server that says an older version, raises its
// own box. Both programs read one package.json, so the server's answers pass through a relay that rewrites its version
// to an older one of the same length. The box is the system's: the test takes its options and answers Not now.
test('W1 in the window: the app raises the two-versions box on connect; Not now leaves the server alone and is not asked again', { skip, timeout: 120000 }, async (t) => {
  const local = await daemon(t), remote = await server(t);
  // An older version of the same length whatever VERSION is: its first digit that is not 0, one lower.
  const OLD = VERSION.replace(/[1-9]/, (d) => d - 1);
  assert.ok(OLD.length === VERSION.length && newer(VERSION, OLD), OLD);
  const directory = await mkdtemp(path.join(os.tmpdir(), 'p9-w1-'));
  const runtime = path.join(directory, 'server'), there = path.join(runtime, 'p9-foundation'), here = path.join(directory, 'local'), profile = path.join(directory, 'profile');
  await mkdir(there, { recursive: true, mode: 0o700 }); await mkdir(here, { mode: 0o700 }); await mkdir(profile);
  for (const name of await readdir(remote.state)) if (name !== 'daemon.sock') await symlink(path.join(remote.state, name), path.join(there, name));
  // The relay: what the server says, with its version made older. A piece that ends partway into the version field is
  // kept until the next piece, so the field is rewritten wherever the stream is cut. statusAnswers: the server's
  // answers to the app's own /update/status requests, handed to the app; the answer is the last thing the app waits
  // for before it would ask. Both the request path and the answer are found wherever the stream is cut.
  const field = '"version":"' + VERSION + '"', route = '/update/status', mark = '"supported"';
  let statusAnswers = 0;
  const relay = net.createServer((client) => {
    const daemonSide = net.connect(path.join(remote.state, 'daemon.sock'));
    let sent = '', owed = 0, got = '';
    client.on('data', (data) => {
      sent += data.toString('latin1');
      owed += sent.split(route).length - 1;
      sent = sent.slice(sent.lastIndexOf(route) + 1).slice(-(route.length - 1));
      daemonSide.write(data);
    });
    client.on('end', () => daemonSide.end());
    let kept = '';
    daemonSide.on('data', (data) => {
      if (owed) { got += data.toString('latin1'); if (got.includes(mark)) { owed -= 1; got = ''; setImmediate(() => { statusAnswers += 1; }); } }
      let text = (kept + data.toString('latin1')).replaceAll(field, '"version":"' + OLD + '"');
      kept = '';
      for (let n = Math.min(field.length - 1, text.length); n > 0; n -= 1) if (field.startsWith(text.slice(-n))) { kept = text.slice(-n); text = text.slice(0, -n); break; }
      client.write(Buffer.from(text, 'latin1'));
    });
    daemonSide.on('end', () => client.end(Buffer.from(kept, 'latin1')));
    for (const side of [client, daemonSide]) { side.on('error', () => { client.destroy(); daemonSide.destroy(); }); side.on('close', () => { client.destroy(); daemonSide.destroy(); }); }
  });
  await new Promise((resolve) => relay.listen(path.join(there, 'daemon.sock'), resolve));
  t.after(() => relay.close());
  const ssh = path.join(directory, 'ssh');
  await sh(ssh, `FAKE_RUNTIME='${runtime}' FAKE_SSH_LOG='${path.join(directory, 'ssh.log')}' exec '${process.execPath}' '${path.join(root, 'test/fake-ssh.mjs')}' "$@"\n`);
  // P9_PACKAGED: the build kind that needs no git checkout to know its version (the staged copy has none).
  const env = { ...process.env, P9_SSH: ssh, XDG_RUNTIME_DIR: here, P9_PACKAGED: '1' }; delete env.ELECTRON_RUN_AS_NODE;
  const app = await _electron.launch({ args: [path.join(root, 'apps/desktop/start.cjs'), '--state', local.state, '--user-data-dir=' + profile], env, chromiumSandbox: true, timeout: 20000 });
  const proc = app.process();
  t.after(async () => { await Promise.race([app.close(), new Promise((resolve) => setTimeout(resolve, 15000))]); proc.kill(); });
  let page = await app.firstWindow();
  // Only the app's IPC is driven here; a packaged build ignores P9_NEXT, so no page is named.
  await page.waitForFunction(() => !!window.p9?.server, null, { timeout: 30000 });
  await app.evaluate(({ dialog }) => { globalThis.asked = []; dialog.showMessageBox = async (...args) => { globalThis.asked.push(args.at(-1)); return { response: 0 }; }; });
  // A switch is the IPC reaching the app. A call that fails may never have left the window (one still loading); swallowed,
  // the wait below passed on the connection already up and the update status never came (O95). So a failed call is made
  // again until the app has run ssh for the new connection; an extra switch is harmless here.
  const calls = () => lines(path.join(directory, 'ssh.log')).then((l) => l.length);
  // What the window and the app held, for a wait that times out: the status and connection the window sees, the update
  // event it was told, the boxes asked, the server's status answers seen, each ssh call, and the forward folder.
  const held = async () => JSON.stringify({
    status: await page.evaluate(() => window.p9.getStatus()).catch((error) => error.message),
    server: await page.evaluate(() => window.p9.server()).catch((error) => error.message),
    asked: await app.evaluate(() => globalThis.asked).catch((error) => error.message), statusAnswers,
    ssh: (await lines(path.join(directory, 'ssh.log'))).map((l) => { const { argv } = JSON.parse(l); return argv.includes('-L') ? 'tunnel' : 'read'; }),
    forward: await readdir(path.join(here, 'p9-server', 'test-host')).catch((error) => error.code) });
  const connect = async () => {
    const before = await calls();
    await until(() => page.evaluate(() => window.p9.server('test-host')).then((r) => r?.ok, async () => await calls() > before), 'the switch to test-host reached the app', undefined, held);
    await until(() => page.evaluate(() => window.p9.server().then((s) => s.connected && s.host === 'test-host')).catch(() => false), 'connected to the server', undefined, held);
  };
  await connect();
  const asked = await until(() => app.evaluate(() => globalThis.asked.length && globalThis.asked), 'the box', undefined, held);
  assert.deepEqual(asked, [{ type: 'question', title: 'Update P9 on test-host?', message: 'P9 on test-host is ' + OLD + '. This app is ' + VERSION + '.',
    detail: 'Update the server to ' + VERSION + '? It waits for running turns to finish, then restarts. Not now leaves it on ' + OLD + '.',
    buttons: ['Not now', 'Update to ' + VERSION], defaultId: 1, cancelId: 0, noLink: true }]);
  // Not now: no job on the server, nothing built, nothing unpacked.
  await new Promise((resolve) => setTimeout(resolve, 1000));
  assert.deepEqual([(await call(remote, '/update/status')).job ?? null, await lines(remote.log.pnpm), await leftovers(remote)], [null, [], []]);
  // The same host and pair of versions is not asked again in this launch: two more connects, each waited for until the
  // server's update status has reached the app (the app asks straight after it, with no timer between), then 3 s.
  assert.ok(statusAnswers >= 1, 'the app had the server\'s update status before the box');
  for (const which of ['second', 'third']) {
    const before = statusAnswers;
    await connect();
    await until(() => statusAnswers > before, 'the ' + which + ' connect had the update status', undefined, held);
    await new Promise((resolve) => setTimeout(resolve, 3000));
    assert.equal((await app.evaluate(() => globalThis.asked)).length, 1, 'asked again after Not now, ' + which + ' connect');
  }
  assert.deepEqual([(await call(remote, '/update/status')).job ?? null, await lines(remote.log.pnpm), await leftovers(remote)], [null, [], []]);
});

test('W1: the app\'s dialog names both versions, Not now is the cancel and is kept for that host and pair this launch', async () => {
  // updateAsker (main.mjs's askUpdate, Electron's message box in a real app): both versions in it, "Not now" the cancel. Not now is kept for
  // that host and pair until the next launch; another pair or host is asked.
  const shown = [], answers = [0, 1, 1], askUpdate = updateAsker(async (options) => { shown.push(options); return { response: answers.shift() }; });
  assert.equal(await askUpdate({ host: 'h', server: '0.1.5', app: NEXT }), false);
  assert.deepEqual(shown[0], { type: 'question', title: 'Update P9 on h?', message: 'P9 on h is 0.1.5. This app is ' + NEXT + '.',
    detail: 'Update the server to ' + NEXT + '? It waits for running turns to finish, then restarts. Not now leaves it on 0.1.5.',
    buttons: ['Not now', 'Update to ' + NEXT], defaultId: 1, cancelId: 0, noLink: true });
  assert.equal(await askUpdate({ host: 'h', server: '0.1.5', app: NEXT }), false);
  assert.equal(shown.length, 1, 'Not now is not asked again this launch');
  assert.equal(await askUpdate({ host: 'h', server: '0.1.4', app: NEXT }), true);
  assert.equal(await askUpdate({ host: 'other', server: '0.1.5', app: NEXT }), true);
  assert.equal(shown.length, 3);
});

// O95: W1's connect (#149) makes the switch again when a call's answer does not come back, so a second switch to the
// same host can come while the first connection is still being made. Both use the one forward folder; the first,
// finishing after the second was up and finding itself replaced, closed and removed that folder, the second's socket in
// it: the window still said ok (its checks ride a kept-alive socket), but each new request, the update status's among
// them, found no socket, and no box came. Forced: the first connection is held at its first ssh call (reading the
// server's credentials) until the second is connected.
test('O95: a second switch to the same host while the first still connects leaves the second connection working', { skip, timeout: 60000 }, async (t) => {
  const local = await daemon(t), remote = await daemon(t);
  const directory = await mkdtemp(path.join(os.tmpdir(), 'p9-o95-'));
  const runtime = path.join(directory, 'server'), here = path.join(directory, 'local'), profile = path.join(directory, 'profile');
  await mkdir(runtime); await mkdir(here, { mode: 0o700 }); await mkdir(profile);
  await symlink(remote.state, path.join(runtime, 'p9-foundation'));
  // The stand-in ssh: the first call takes the hold file and waits for go (its pid in held.pid), then leaves released.
  const at = (name) => path.join(directory, name), ssh = at('ssh');
  await sh(ssh, `if mv '${at('hold')}' '${at('held')}' 2>/dev/null; then echo $$ > '${at('held.pid')}'; while [ ! -e '${at('go')}' ]; do sleep 0.05; done; touch '${at('released')}'; fi\n`
    + `FAKE_RUNTIME='${runtime}' FAKE_SSH_LOG='${at('ssh.log')}' exec '${process.execPath}' '${path.join(root, 'test/fake-ssh.mjs')}' "$@"\n`);
  await writeFile(at('hold'), '');
  const env = { ...process.env, P9_SSH: ssh, XDG_RUNTIME_DIR: here, P9_NEXT: '1' }; delete env.ELECTRON_RUN_AS_NODE;
  const app = await _electron.launch({ args: [path.join(root, 'apps/desktop/start.cjs'), '--state', local.state, '--user-data-dir=' + profile], env, chromiumSandbox: true, timeout: 20000 });
  const proc = app.process();
  t.after(async () => { await writeFile(at('go'), ''); await Promise.race([app.close(), new Promise((resolve) => setTimeout(resolve, 15000))]); proc.kill(); });
  const page = await app.firstWindow();
  await page.locator('[data-slot="focus-switcher"]').waitFor({ timeout: 30000 });
  const gone = (pid) => { try { process.kill(pid, 0); return false; } catch { return true; } };
  await page.evaluate(() => window.p9.server('test-host')).catch(() => {});
  const first = await until(() => readFile(at('held.pid'), 'utf8').then(Number, () => 0), 'the first connection held at its first ssh call');
  await until(() => page.evaluate(() => window.p9.server('test-host')).then((r) => r?.ok, () => false), 'the second switch reached the app');
  await until(() => page.evaluate(() => window.p9.server().then((s) => s.connected && s.host === 'test-host')).catch(() => false), 'connected to the server');
  // The first connection goes on now. It is over once its held call is gone, and, if that call went on (released), once the
  // close() of the replaced connection has removed the forward folder (where it ends on main; with the fix it never goes on).
  const forward = path.join(here, 'p9-server', 'test-host', 'desktop.json');
  const credentials = JSON.parse(await readFile(forward, 'utf8'));
  await writeFile(at('go'), '');
  await until(() => gone(first) && (!existsSync(at('released')) || !existsSync(forward)), 'the first connection over');
  // A new request through the second connection's socket, as updateServer makes them.
  const fresh = await http({ socketPath: credentials.socketPath, route: '/health', headers: authenticated(credentials) }).then((r) => r.status, (error) => error.code);
  assert.equal(fresh, 200, 'a new request through the second connection answers after the first one is over');
  // Closed here: the hooks stop the daemons first, and one still serving this live forward waits out its 10 s to SIGKILL.
  await app.close();
});

// The swap against a tiny daemon: answers /health on <state>/daemon.sock with its tree's version, or exits at once when
// its tree has a "broken" file. The stand-in systemctl restarts it from whatever the root folder holds now.
const TINY = `import { createServer } from 'node:http'; import { readFileSync, writeFileSync, rmSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
const [state] = process.argv.slice(2), here = fileURLToPath(new URL('.', import.meta.url));
if (existsSync(here + 'broken')) process.exit(1);
if (existsSync(here + 'slow')) await new Promise((resolve) => setTimeout(resolve, 4000));
const version = JSON.parse(readFileSync(here + 'package.json', 'utf8')).version;
rmSync(state + '/daemon.sock', { force: true });
writeFileSync(state + '/desktop.json', JSON.stringify({ cookie: 'c', csrf: 'x', socketPath: state + '/daemon.sock' }));
createServer((req, res) => res.end(req.headers.cookie === 'p9=c' ? JSON.stringify({ version }) : '{}')).listen(state + '/daemon.sock');
`;
async function swapStage(t, { broken = false, slow = false, activeAfter = 0, wait = 5000, pass = null, prefix = 'p9-swap-' } = {}) {
  const directory = await mkdtemp(path.join(os.tmpdir(), prefix));
  const source = path.join(directory, 'source'), next = path.join(directory, 'source.new-x'), state = path.join(directory, 'state'), bin = path.join(directory, 'bin');
  await tree(source, VERSION, { 'tiny.mjs': TINY });
  await tree(next, NEXT, { 'tiny.mjs': TINY, ...(broken ? { broken: '' } : {}), ...(slow ? { slow: '' } : {}) });
  await mkdir(state); await mkdir(bin);
  const pid = path.join(directory, 'pid'), log = path.join(directory, 'systemctl.log');
  const at = path.join(directory, 'restarted'), gap = path.join(directory, '.config/systemd/user/p9-test.service.d/swap-gap.conf');
  // daemon-reload is logged, and keeps a copy of the swap's drop-in (gone once the swap ends) as swap-gap.seen.
  await sh(path.join(bin, 'systemctl'), `[ "$2" = daemon-reload ] && { echo "$*" >> '${log}'; [ -e '${gap}' ] && cp '${gap}' '${gap}.seen'; exit 0; }\n`
    + `[ "$2" = is-active ] && { [ $(( $(date +%s%3N) - $(cat '${at}' 2>/dev/null || echo 0) )) -ge ${activeAfter * 1000} ] && echo active || echo activating; exit 0; }\n`
    + `date +%s%3N > '${at}'\necho "$*" >> '${log}'\n[ -e '${pid}' ] && kill "$(cat '${pid}')" 2>/dev/null\n`
    + `'${process.execPath}' '${source}/tiny.mjs' '${state}' </dev/null >/dev/null 2>&1 &\necho $! > '${pid}'\n`);
  t.after(() => { try { process.kill(Number(readFileSync(pid, 'utf8'))); } catch {} });
  // The old one running, as the service would be.
  execFileSync(path.join(bin, 'systemctl'), ['--user', 'start', 'test'], { env: process.env });
  const result = path.join(directory, 'result.json');
  const run = () => new Promise((resolve) => spawn(process.execPath, [path.join(root, 'scripts/update-swap.mjs'), '--root', source, '--next', next, '--version', NEXT,
    '--from', VERSION, '--id', 'job', '--state', state, '--result', result, '--service', 'p9-test', '--wait', String(wait), ...(pass ? ['--pass', pass] : [])],
  { env: { ...process.env, HOME: directory, PATH: bin + path.delimiter + process.env.PATH }, stdio: 'ignore' }).on('exit', resolve));
  return { directory, source, next, result, log, run, pass, gap };
}
const versionOf = async (folder) => JSON.parse(await readFile(path.join(folder, 'package.json'), 'utf8')).version;

test('update swap: the new tree starts healthy, and the old checkout is kept as .previous', { skip, timeout: 60000 }, async (t) => {
  const stage = await swapStage(t);
  // A .previous from an earlier update is replaced only once this one is healthy.
  await tree(stage.source + '.previous', '0.0.9');
  await stage.run();
  const result = JSON.parse(await readFile(stage.result, 'utf8'));
  assert.deepEqual([result.ok, result.id, result.version, result.from], [true, 'job', NEXT, VERSION], JSON.stringify(result));
  assert.deepEqual([await versionOf(stage.source), await versionOf(stage.source + '.previous')], [NEXT, VERSION]);
  assert.deepEqual((await readdir(stage.directory)).filter((n) => n.startsWith('source')).sort(), ['source', 'source.previous']);
  assert.deepEqual(await lines(stage.log), ['--user start test', '--user daemon-reload', '--user restart p9-test', '--user daemon-reload']);
});

// Agents survive a server update (holders.mjs): the swap removes the update's pass when it ends, whatever the end, so a
// later crash or plain restart stops the agents. Only when neither tree answers does it stop this P9's chat scopes itself.
test('update swap: the pass is removed at every end; the chat scopes are stopped only when no P9 came back', { skip, timeout: 60000 }, async (t) => {
  // The pass sits in a folder named after the P9 instance whose chats it keeps (holders.mjs).
  const passAt = async () => { const dir = path.join(await mkdtemp(path.join(os.tmpdir(), 'p9-pass-')), 'abcd1234'); await mkdir(dir); await writeFile(path.join(dir, 'pass.json'), '{"deadline":9e15}'); return path.join(dir, 'pass.json'); };
  const stop = '--user stop p9-chat-abcd1234-*.scope';
  for (const [name, options, broke, reason] of [['healthy', {}, false, undefined], ['rolled back', { broken: true }, false, 'start-failed'], ['neither answers', { broken: true }, true, 'rollback-start-failed']]) {
    const stage = await swapStage(t, { ...options, pass: await passAt() });
    if (broke) await writeFile(path.join(stage.source, 'broken'), ''); // the old tree does not start again either
    await stage.run();
    const result = JSON.parse(await readFile(stage.result, 'utf8'));
    assert.equal(result.reason, reason, name + ': ' + JSON.stringify(result));
    assert.ok(!existsSync(stage.pass), name + ': the pass is gone');
    assert.equal((await lines(stage.log)).includes(stop), broke, name + ': chat scopes stopped only when no P9 runs');
  }
});

test('update swap: a new tree that does not start goes aside and the old checkout comes back and answers', { skip, timeout: 60000 }, async (t) => {
  const stage = await swapStage(t, { broken: true });
  await tree(stage.source + '.previous', '0.0.9');
  await stage.run();
  const result = JSON.parse(await readFile(stage.result, 'utf8'));
  assert.deepEqual([result.ok, result.rolledBack, result.reason], [false, true, 'start-failed'], JSON.stringify(result));
  assert.equal(await versionOf(stage.source), VERSION);
  assert.equal(await versionOf(stage.source + '.previous'), '0.0.9', 'the earlier kept copy is back as it was');
  assert.equal(await versionOf(path.join(stage.directory, result.failed)), NEXT);
  assert.ok(result.failed.startsWith('source.failed-' + NEXT + '-'));
  assert.deepEqual(await lines(stage.log), ['--user start test', '--user daemon-reload', '--user restart p9-test', '--user restart p9-test', '--user daemon-reload']);
});

// A swap cut short between its renames (a power cut) leaves no source tree for the unit to start. While the swap runs, its
// drop-in has the next start put .previous back; with the tree there it does nothing, and the swap's end removes it. The
// folder name holds what systemd unquotes ($, %, a quote, a space), and the line is split and unquoted as systemd does.
test('update swap: while it runs, its drop-in puts .previous back at a start that finds no source tree', { skip, timeout: 60000 }, async (t) => {
  const stage = await swapStage(t, { prefix: 'p9-swap $HOME %h "q" ' });
  await stage.run();
  assert.ok(!existsSync(stage.gap), 'removed at the end of the swap');
  const line = (await readFile(stage.gap + '.seen', 'utf8')).match(/^ExecStartPre=-(.*)$/m)[1].replaceAll('$$', '$').replaceAll('%%', '%');
  const words = [...line.matchAll(/'([^']*)'|"((?:[^"\\]|\\.)*)"|(\S+)/g)].map(([, single, double, bare]) => single ?? bare ?? double.replace(/\\(.)/g, '$1'));
  assert.deepEqual(words.slice(-2), [stage.source + '.previous', stage.source], 'both paths come back whole');
  const start = () => execFileSync(words[0], words.slice(1));
  start();
  assert.deepEqual([await versionOf(stage.source), await versionOf(stage.source + '.previous')], [NEXT, VERSION], 'a tree there is left alone');
  // Cut short after the old tree moved aside and before the new one moved in.
  await rename(stage.source, stage.source + '.new-y');
  await rename(stage.source + '.previous', stage.source + '.previous-y');
  await rename(stage.source + '.new-y', stage.source + '.previous');
  start();
  assert.equal(await versionOf(stage.source), NEXT, 'the kept tree is back where the unit starts it');
  assert.ok(!existsSync(stage.source + '.previous'));
});

// Review r3 (2026-10-28), findings 1 to 3.
async function checkoutAt(version, extra) {
  const checkout = await mkdtemp(path.join(os.tmpdir(), 'p9-upd-checkout-'));
  await tree(checkout, version, extra);
  for (const args of [['init', '-q'], ['add', '-A'], ['commit', '-qm', 'next']]) execFileSync('git', ['-C', checkout, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args]);
  return checkout;
}
const updateFolder = (instance) => path.join(instance.directory, '.local', 'state', 'p9-foundation', 'update');

test('update, laptop: a version that rolled back, or failed to build, is not sent again on the next connect', { skip, timeout: 60000 }, async (t) => {
  // The follow loop has no deadline of its own: it ends with the test, so a resend that never restarts cannot hold the run open.
  const live = () => !t.signal.aborted;
  const instance = await server(t);
  // What the swap leaves after a rollback; the daemon answering is the old one, restarted.
  await until(() => existsSync(updateFolder(instance)), 'the update folder');
  await writeFile(path.join(updateFolder(instance), 'result.json'), JSON.stringify({ id: randomUUID(), version: NEXT, from: VERSION, ok: false, rolledBack: true, reason: 'start-failed', steps: [] }));
  const again = laptop(instance, { version: NEXT, checkout: await checkoutAt(NEXT), live });
  assert.equal((await again.run()).phase, 'rolled-back');
  assert.deepEqual(again.events.map((e) => [e.phase, e.reason, e.version]), [['rolled-back', 'start-failed', NEXT]]);
  assert.deepEqual([await job(instance) ?? null, await lines(instance.log.pnpm), await readdir(updateFolder(instance))], [null, [], ['result.json']], 'nothing sent, nothing built');

  // A build that fails: the first connect sends it once; the next one only says so.
  const broken = await server(t);
  const checkout = await checkoutAt(NEXT, { 'fail-build': '' });
  const first = laptop(broken, { version: NEXT, checkout, live });
  assert.deepEqual([(await first.run()).phase, first.events.at(-1).error], ['failed', 'build-failed']);
  const built = await lines(broken.log.pnpm);
  const second = laptop(broken, { version: NEXT, checkout, live });
  assert.equal((await second.run()).phase, 'failed');
  assert.deepEqual(second.events.map((e) => [e.phase, e.error]), [['failed', 'build-failed']]);
  assert.deepEqual([await lines(broken.log.pnpm), (await readdir(updateFolder(broken))).filter((n) => n.endsWith('.tar.gz'))], [built, []], 'not sent or built again');
});

test('update: two commits at once start one build; the second is refused update-running', { skip, timeout: 60000 }, async (t) => {
  const instance = await server(t);
  // Big enough that hashing the staged archive takes several ticks, the window the second commit used to get through.
  const pushed = await archive(NEXT, { noise: randomBytes(12 * 1024 * 1024).toString('base64') });
  const id = randomUUID();
  for (let offset = 0; offset < pushed.data.length; offset += PIECE) {
    assert.equal((await call(instance, '/update/' + id + '/part', 'POST', { offset, data: pushed.data.subarray(offset, offset + PIECE).toString('base64') })).status, 200);
  }
  const body = { version: NEXT, bytes: pushed.data.length, sha256: pushed.sha256 };
  const both = await Promise.all([call(instance, '/update/' + id + '/commit', 'POST', body), call(instance, '/update/' + id + '/commit', 'POST', body)]);
  assert.deepEqual(both.map((r) => r.status).sort(), [202, 409], JSON.stringify(both));
  assert.equal(both.find((r) => r.status === 409).error, 'update-running');
  await until(async () => (await job(instance))?.phase === 'restarting', 'the one build handed over');
  assert.deepEqual((await lines(instance.log.pnpm)).map((l) => l.split(' ')[1]), ['install', 'build'], 'one build');
});

test('update: a swap that fails before any restart gives new starts back, and the daemon answers a prompt', { skip, timeout: 60000 }, async (t) => {
  // systemd-run starts the real swap after taking its --next folder away, so its rename fails (swap-failed).
  const instance = await server(t, { systemdRun: 'while [ "$1" != -- ]; do shift; done; shift\nn=; p=; for a in "$@"; do [ "$p" = --next ] && n=$a; p=$a; done\n'
    + 'rm -rf "$n"\n"$@" </dev/null >/dev/null 2>&1 &\n' });
  const pushed = await push(instance, await archive(NEXT), NEXT);
  assert.equal(pushed.status, 202, JSON.stringify(pushed));
  const failed = await until(async () => { const j = await job(instance); return j?.phase === 'failed' && j; }, 'the job failed with the swap');
  assert.equal(failed.error, 'swap-failed');
  const result = JSON.parse(await readFile(path.join(updateFolder(instance), 'result.json'), 'utf8'));
  assert.deepEqual([result.id, result.ok, result.reason], [pushed.id, false, 'swap-failed']);
  assert.equal(await versionOf(instance.source), VERSION, 'the checkout is where it was');
  const id = (await call(instance, '/chat', 'POST', { provider: 'claude' })).conversation;
  const prompt = await call(instance, '/chat/' + id + '/prompt', 'POST', { text: 'hello' });
  assert.equal(prompt.status, 202, JSON.stringify(prompt));
});

// A file the update reads that does not parse (a broken tarball, a disk fault) reads as none, never as a thrown error:
// a package.json that does not parse is version-mismatch; a result.json being replaced is read again on the next poll, and
// /update/status answers without it.
test('update: a pushed package.json that does not parse is version-mismatch, and nothing is built', { skip, timeout: 60000 }, async (t) => {
  const instance = await server(t);
  const pushed = await push(instance, await archive(NEXT, { 'package.json': '{"version": ' }), NEXT);
  assert.equal(pushed.status, 202, JSON.stringify(pushed));
  const failed = await until(async () => { const j = await job(instance); return j?.phase === 'failed' && j; }, 'refused');
  assert.deepEqual([failed.error, failed.found], ['version-mismatch', null]);
  assert.equal(JSON.parse(await readFile(path.join(updateFolder(instance), 'last-try.json'), 'utf8')).found, null, 'last-try.json keeps what was found');
  assert.match(failed.logTail, /failed: version-mismatch \(found null\)\n$/);
  assert.deepEqual(await lines(instance.log.pnpm), [], 'nothing built');
});

test('update: a swap result that does not parse yet is read again; the swap\'s real result then ends the job', { skip, timeout: 60000 }, async (t) => {
  // systemd-run leaves a half-written result.json, then the swap's real one 2 s later.
  const instance = await server(t, { systemdRun: 'r=; i=; p=; for a in "$@"; do [ "$p" = --result ] && r=$a; [ "$p" = --id ] && i=$a; p=$a; done\n'
    + 'printf \'{"id": "%s", "ok": fa\' "$i" > "$r"\n( sleep 2; printf \'{"id": "%s", "ok": false, "reason": "swap-failed"}\' "$i" > "$r" ) </dev/null >/dev/null 2>&1 &\n' });
  const pushed = await push(instance, await archive(NEXT), NEXT);
  assert.equal(pushed.status, 202, JSON.stringify(pushed));
  const failed = await until(async () => { const j = await job(instance); return j?.phase === 'failed' && j; }, 'the job ended with the swap');
  assert.equal(failed.error, 'swap-failed', 'the real result, not update-failed from the half-written one');
});

test('update: /update/status answers when result.json does not parse, with no result', { skip, timeout: 60000 }, async (t) => {
  const instance = await server(t);
  await until(() => existsSync(updateFolder(instance)), 'the update folder');
  await writeFile(path.join(updateFolder(instance), 'result.json'), '{"id": ');
  const status = await call(instance, '/update/status');
  assert.deepEqual([status.status, status.result], [200, undefined], JSON.stringify(status));
});

// K1: a server before 0.1.6 has no /update routes. The laptop says it is too old (the window shows the steps), not nothing.
test('update, laptop: a server with no /update routes (before 0.1.6) is too-old, with its version', { skip, timeout: 30000 }, async (t) => {
  const state = await mkdtemp(path.join(os.tmpdir(), 'p9-upd-old-')), socketPath = path.join(state, 'daemon.sock');
  await writeFile(path.join(state, 'desktop.json'), JSON.stringify({ cookie: 'c', csrf: 'x', socketPath }));
  const old = http2.createServer((req, res) => { res.statusCode = req.url === '/health' ? 200 : 404; res.end(JSON.stringify(req.url === '/health' ? { version: '0.1.5' } : { error: 'not-found' })); });
  await new Promise((resolve) => old.listen(socketPath, resolve));
  t.after(() => old.close());
  const events = [];
  const done = await updateServer({ state, check: async () => ({ version: '0.1.5' }), version: NEXT, checkout: null, host: 'test', tell: (event) => { events.push(event); } });
  assert.deepEqual(events, [{ phase: 'too-old', host: 'test', server: '0.1.5', app: NEXT }]);
  assert.equal(done.phase, 'too-old');
});

// Review 2 L2: a slim remote still on the old version after this launch reinstalled over it says so once (still-older),
// instead of installing again on every connect. main.mjs keeps the version it reinstalled over, per host (slimOnce).
test('update, slim: one reinstall per old version; still older after it is said, not installed again', { timeout: 30000 }, async () => {
  const events = [], first = slimOnce();
  // main.mjs's reinstall: false when this host and old version had its one reinstall, else it reinstalls (no answer).
  const reinstall = (old) => (first('test', old) ? undefined : false);
  const run = () => updateServer({ state: null, check: async () => ({ version: '0.1.5' }), version: NEXT, checkout: null, host: 'test', reinstall, tell: (event) => { events.push(event); } });
  assert.equal((await run()).phase, 'reinstall');
  assert.deepEqual(events, []);
  assert.deepEqual(await run(), { phase: 'failed', host: 'test', version: NEXT, error: 'still-older' });
  // The window gets the failure in words: what happened and what to do (failureWords), never a bare code.
  assert.deepEqual(events, [{ phase: 'failed', host: 'test', version: NEXT, error: 'still-older', why: 'its old P9 kept running after the reinstall', fix: 'Restart that computer, then connect again.' }]);
  assert.match(failureWords({ host: 'box', error: 'build-failed' }).fix, /^Nothing changed on box\. To try again, restart P9 on box \(systemctl --user restart p9-foundation there\), then connect again; if it repeats/);
  assert.deepEqual(failureWords({ host: 'box', error: 'new-code' }).why, 'new-code', 'an unknown code shows as is');
  const again = slimOnce();
  assert.deepEqual([again('a', '0.1.5'), again('a', '0.1.5'), again('b', '0.1.5'), again('a', '0.1.4'), again('a', '0.1.5')], [true, false, true, true, true],
    'one per host and old version: another host or version reinstalls');
  console.log('PASS L2: first connect reinstalls, the second with the same old version says still-older once');
});

// K3: a turn that never ends fails the update (turn-never-ended) and gives the starts back; the laptop's follow has its own
// deadline and says timed-out instead of waiting for ever.
test('update: a turn that never ends fails as turn-never-ended, and the laptop stops following at its deadline', { skip, timeout: 60000 }, async (t) => {
  const instance = await server(t, { args: ['--update-turn-ms', '6000'] });
  const id = (await call(instance, '/chat', 'POST', { provider: 'claude' })).conversation;
  assert.equal((await call(instance, '/chat/' + id + '/prompt', 'POST', { text: 'slow' })).status, 202);
  await until(async () => (await call(instance, '/chat')).conversations.find((c) => c.id === id).state === 'turn', 'the slow turn started');
  const { events, run } = laptop(instance, { version: NEXT, checkout: await checkoutAt(NEXT), deadline: 3000 });
  const followed = await run();
  assert.deepEqual([followed.phase, followed.version], ['timed-out', NEXT], JSON.stringify(events));
  assert.equal(events.at(-1).phase, 'timed-out');
  const failed = await until(async () => { const j = await job(instance); return j?.phase === 'failed' && j; }, 'the turn limit', 20000);
  assert.equal(failed.error, 'turn-never-ended');
  assert.deepEqual(await lines(instance.log.run), [], 'no restart');
  const other = (await call(instance, '/chat', 'POST', { provider: 'claude' })).conversation;
  assert.equal((await call(instance, '/chat/' + other + '/prompt', 'POST', { text: 'hello' })).status, 202, 'starts are not held');
});

// K2: the health clock starts once systemd says active. Here the unit is active 3 s after the restart and the new daemon
// answers 1 s later: a 2 s clock from the restart failed it; from active it passes. The update passes its window in.
test('update swap: a slow start passes when it answers within the window from active, not from the restart', { skip, timeout: 60000 }, async (t) => {
  const stage = await swapStage(t, { slow: true, activeAfter: 3, wait: 3000 });
  await stage.run();
  const result = JSON.parse(await readFile(stage.result, 'utf8'));
  assert.deepEqual([result.ok, await versionOf(stage.source)], [true, NEXT], JSON.stringify(result));
});

// K4: result.steps leave the server, so they carry file names, never paths.
test('update swap: a failed swap reports file names only, no path from the server', { skip, timeout: 60000 }, async (t) => {
  const stage = await swapStage(t);
  execFileSync('rm', ['-rf', stage.next]);
  await stage.run();
  const result = JSON.parse(await readFile(stage.result, 'utf8'));
  assert.equal(result.reason, 'swap-failed', JSON.stringify(result));
  assert.ok(result.steps.some((line) => /source\.new-x/.test(line)), JSON.stringify(result.steps));
  assert.ok(result.steps.every((line) => !line.includes(stage.directory) && !line.includes(os.tmpdir() + '/')), JSON.stringify(result.steps));
});

// K6: the update's stand-ins are test flags: a daemon outside the test home refuses to start with them.
test('update: --update-root, --update-archive and --update-turn-ms outside the test home stop the daemon', { skip, timeout: 30000 }, async () => {
  const home = await mkdtemp(path.join(os.tmpdir(), 'p9-upd-flag-'));
  for (const flag of [['--update-root', home], ['--update-archive', 'http://127.0.0.1:1/'], ['--update-turn-ms', '1']]) {
    const run = spawnSync(process.execPath, ['apps/server/main.mjs', '--workspace', path.join(home, 'w'), '--state', path.join(home, 's'), '--recovery', path.join(home, 'r'), ...flag],
      { cwd: root, env: { PATH: process.env.PATH, HOME: home, XDG_STATE_HOME: home }, encoding: 'utf8', timeout: 10000 });
    assert.equal(run.status, 1, flag[0] + ' served: ' + run.stderr);
    assert.match(run.stderr, new RegExp('invalid-test-flag ' + flag[0]));
  }
});

// K4: a path becomes its name; a URL in the same line stays whole.
test('update steps: paths become file names, URLs stay whole', () => {
  assert.deepEqual(names(["rename '/srv/a/p9/source.new-x' failed", '/srv/p9/next gone, see https://github.com/x/y/issues/1']),
    ["rename 'source.new-x' failed", 'next gone, see https://github.com/x/y/issues/1']);
});

// K6: the rebuild's stand-ins (P9_PACKAGED, P9_BUILD) count only under the test home.
test('rebuild stand-ins: P9_PACKAGED and P9_BUILD are ignored outside the test home', () => {
  assert.deepEqual(rebuildStandIns({ P9_PACKAGED: '1', P9_BUILD: '/bin/true' }), { packaged: false, build: null });
  assert.deepEqual(rebuildStandIns({ P9_TEST_HOME: '/t', P9_PACKAGED: '1', P9_BUILD: '/bin/true' }), { packaged: true, build: '/bin/true' });
  assert.deepEqual(rebuildStandIns({ P9_TEST_HOME: '/t' }), { packaged: false, build: null });
});
