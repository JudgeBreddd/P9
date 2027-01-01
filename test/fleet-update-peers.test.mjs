// One press updates every linked machine, with real daemons: each has a stand-in checkout, pnpm and systemd-run, and one
// loopback server is GitHub. A restart into the new version is this test starting the daemon again as that version.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { execFileSync } from 'node:child_process';
import { chmod, mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { root, stopChild } from './helpers.mjs';
import { linkPeers, restartPeer, startPeer } from './link-peers.mjs';
import { checkoutHasWork } from '../apps/server/fleet-engine.mjs';

const skip = process.platform === 'win32' ? 'a source checkout updates itself on Linux only' : false;
const VERSION = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8')).version, NEXT = '99.1.0';
const until = async (check, what, ms = 30000) => {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 200))) { const v = await check(); if (v) return v; }
  assert.fail('timed out: ' + what);
};
const sh = async (file, text) => { await writeFile(file, '#!/bin/sh\n' + text); await chmod(file, 0o755); };
async function tree(folder, version) {
  for (const [name, text] of Object.entries({ 'package.json': JSON.stringify({ name: 'p9', version }), 'pnpm-lock.yaml': '', 'apps/server/main.mjs': '' })) {
    await mkdir(path.dirname(path.join(folder, name)), { recursive: true });
    await writeFile(path.join(folder, name), text);
  }
}
// GitHub's three answers here: the newest stable, the list, one release by its tag; and the source archive.
async function gitHub(t, assets) {
  const folder = await mkdtemp(path.join(os.tmpdir(), 'p9-fleet-'));
  await tree(path.join(folder, 'p9'), NEXT);
  execFileSync('tar', ['-czf', path.join(folder, 'p9.tar.gz'), '-C', folder, 'p9']);
  const release = { tag_name: 'v' + NEXT, draft: false, prerelease: false, assets }, archive = await readFile(path.join(folder, 'p9.tar.gz')), downloads = [];
  const server = createServer((req, res) => {
    if (req.url.startsWith('/archive/')) { downloads.push(req.url); return res.end(archive); }
    const body = req.url === '/releases/latest' || req.url === '/releases/tags/v' + NEXT ? release : req.url.startsWith('/releases?') ? [release] : req.url.startsWith('/agy/') ? { version: '1.6.5' } : null;
    res.writeHead(body ? 200 : 404, { 'content-type': 'application/json' }); res.end(JSON.stringify(body ?? {}));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  return { base: 'http://127.0.0.1:' + server.address().port, downloads };
}
async function machine(t, label, base, checkout = true) {
  const folder = await mkdtemp(path.join(os.tmpdir(), 'p9-fleet-')), bin = path.join(folder, 'bin'), source = path.join(folder, 'share', 'source');
  await tree(source, VERSION); await mkdir(bin);
  const log = path.join(folder, 'agents.log');
  await sh(path.join(bin, 'pnpm'), 'exit 0\n'); await sh(path.join(bin, 'systemd-run'), 'exit 0\n');
  await sh(path.join(bin, 'agy'), `[ "$1" = update ] && { echo '${label}' >> '${log}'; sed -i 's/^echo .*/echo 1.6.5/' "$0"; exit 0; }\necho 1.6.4\n`);
  const peer = await startPeer(t, label, null, { path: bin + path.delimiter + process.env.PATH, env: { INVOCATION_ID: checkout ? 'test' : '', P9_AGENT_RELEASES: base + '/agy' },
    args: ['--update-root', source, '--update-archive', base + '/archive/', '--update-releases', base + '/releases'] });
  return { peer, log };
}
const updates = async (peer) => (await peer.desk('/machines/updates')).body;
const p9 = (view, i = 0) => view.machines[i].products.p9;
// The end of an update: this machine's daemon stops and comes back as the new version, on its own data.
async function become(t, peer, version) {
  await stopChild(peer.child);
  return restartPeer(t, { ...peer, extra: { ...peer.extra, args: [...peer.extra.args, '--update-version', version] } }, 'after-' + version);
}

test('a machine with no link answers at once, without waiting for GitHub', { skip, timeout: 60000 }, async (t) => {
  const silent = createServer(() => {}); // takes the question and never answers
  await new Promise((r) => silent.listen(0, '127.0.0.1', r));
  t.after(() => { silent.closeAllConnections(); silent.close(); });
  const { peer } = await machine(t, 'alone', 'http://127.0.0.1:' + silent.address().port), asked = Date.now();
  assert.equal((await updates(peer)).machines.length, 1);
  assert.ok(Date.now() - asked < 2000, `answered after ${Date.now() - asked} ms`);
});

test('real daemons: one press updates another machine first, then this one, and one that was off when it returns', { skip, timeout: 240000 }, async (t) => {
  const { base, downloads } = await gitHub(t);
  let { peer: a } = await machine(t, 'alpha', base), { peer: b, log } = await machine(t, 'beta', base), { peer: c } = await machine(t, 'gamma', base);
  assert.equal((await linkPeers(a, b)).status, 200); assert.equal((await linkPeers(a, c)).status, 200);
  assert.equal((await a.desk('/machines/updates', 'POST', { product: 'p9', version: NEXT })).status, 400, 'a page names a product, never a version');
  await stopChild(c.child);
  const shown = await updates(a);
  assert.deepEqual(shown.newest, { stable: NEXT, nightly: NEXT }); assert.equal(p9(shown).version, VERSION);
  assert.deepEqual([p9(shown).behind, shown.machines[0].products.agy.behind], [true, true]);
  assert.equal((await a.desk('/machines/updates', 'POST', { product: 'p9' })).status, 202);
  await until(async () => p9(await updates(b)).state === 'restarting', 'the first machine is at its restart');
  assert.equal(p9(await updates(a)).state, 'waiting'); assert.equal(downloads.length, 1, 'nobody else has started');
  b = await become(t, b, NEXT);
  await until(async () => p9(await updates(a)).state === 'restarting', 'then the machine that was pressed');
  a = await become(t, a, NEXT);
  await until(async () => (await updates(a)).press.phase === 'done', 'the press is over');
  assert.equal(p9(await updates(b)).state, 'current'); assert.equal(p9(await updates(b)).behind, false);
  c = await restartPeer(t, c, 'back');
  await until(async () => p9(await updates(c)).state === 'restarting', 'the one that was off catches up');

  // An agent program: each machine runs its own command once, whichever machine was pressed.
  assert.equal((await b.desk('/machines/updates', 'POST', { product: 'agy' })).status, 202);
  await until(async () => (await updates(b)).machines.every((m) => m.products.agy?.state === 'current' && m.products.agy.version === '1.6.5'), 'agy on every machine');
  assert.equal((await readFile(log, 'utf8')), 'beta\n');
});

test('real daemons: a release with no file for a machine is not offered to it, and the other one updates', { skip, timeout: 180000 }, async (t) => {
  const { base, downloads } = await gitHub(t, [{ name: `p9-event-horizon-${NEXT}-windows-x64.exe`, state: 'uploaded' }]);
  const { peer: a } = await machine(t, 'alpha', base), { peer: b } = await machine(t, 'beta', base, false);
  assert.equal((await linkPeers(a, b)).status, 200);
  const shown = await until(async () => { const v = await updates(a); return p9(v, 1)?.file && v; }, 'the other machine says which file it needs');
  assert.deepEqual([p9(shown).file, p9(shown).behind], ['none', true]);
  assert.deepEqual([p9(shown, 1).behind, p9(shown, 1).none], [false, { version: NEXT, other: false }]);
  assert.equal((await a.desk('/machines/updates', 'POST', { product: 'p9' })).status, 202);
  await until(async () => p9(await updates(a)).state === 'restarting', 'this one updates');
  assert.equal(p9(await updates(b)).state, 'current'); assert.equal(downloads.length, 1);
});

test('real daemons: an update request needs an active link, and names a published release only', { skip, timeout: 120000 }, async (t) => {
  const { base, downloads } = await gitHub(t);
  const { peer: a } = await machine(t, 'alpha', base), { peer: b } = await machine(t, 'beta', base);
  const token = 'x'.repeat(43), first = { product: 'p9', stable: '98.0.0', nightly: null, at: Date.now(), by: 'someone' };
  for (const headers of [{}, { authorization: 'Bearer ' + token }]) assert.equal((await b.remote('/machines/update', { method: 'POST', body: { first }, headers, omitOrigin: true })).status, 401);
  assert.equal((await b.remote('/machines/update', { method: 'POST', body: {} })).status, 403, 'never from a page');
  assert.equal((await b.remote('/update/window', { method: 'POST', body: { installs: true } })).status, 401);
  await linkPeers(a, b);
  assert.equal((await b.remote('/machines/update', { method: 'POST', body: { first }, omitOrigin: true })).status, 401);
  assert.deepEqual(downloads, []);
});

test('an open window is asked first; its yes, its later and its closing each count', { skip, timeout: 180000 }, async (t) => {
  const { base, downloads } = await gitHub(t);
  const { peer: a } = await machine(t, 'alpha', base), { peer: b } = await machine(t, 'beta', base);
  await linkPeers(a, b);
  const window = (peer, body = {}) => peer.desk('/update/window', 'POST', { installs: false, ...body }).then((r) => r.body.update);
  assert.equal((await b.desk('/update/window', 'POST', { installs: false, command: 'x' })).status, 400);
  assert.equal(await window(b), null);
  await a.desk('/machines/updates', 'POST', { product: 'p9' });
  const asked = await until(() => window(b), 'the window is asked');
  assert.deepEqual([asked.version, asked.pressed], [NEXT, false]); assert.equal(p9(await updates(b)).state, 'asking'); assert.equal(downloads.length, 0);
  await window(b, { at: asked.at, state: 'later' });
  // Later passes the turn on: this machine, with nobody else to go first, updates.
  await until(async () => p9(await updates(a)).state === 'restarting', 'the pressed machine goes on');
  assert.equal(p9(await updates(b)).state, 'later');
  assert.equal(await window(b, { at: asked.at, state: 'yes' }), null);
  await until(async () => p9(await updates(b)).state === 'restarting', 'its yes lets the daemon update');
});

test('a checkout with work of its own is told apart from a clean one', { skip }, async () => {
  const folder = await mkdtemp(path.join(os.tmpdir(), 'p9-fleet-git-')), git = (...args) => execFileSync('git', ['-C', folder, '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { stdio: 'pipe' });
  assert.equal(await checkoutHasWork(folder), false, 'not a checkout: the installer unpacked it');
  git('init', '-q'); await writeFile(path.join(folder, 'a'), '1'); git('add', '.'); git('commit', '-qm', 'one');
  assert.equal(await checkoutHasWork(folder), true, 'a commit no remote has');
  git('update-ref', 'refs/remotes/origin/main', 'HEAD'); assert.equal(await checkoutHasWork(folder), false);
  await writeFile(path.join(folder, 'a'), '2'); assert.equal(await checkoutHasWork(folder), true);
});

// The desktop app on this machine's daemon, its updater on: it finds NEXT at once and installs by writing the file `installed`.
async function desktop(t, peer) {
  const { _electron } = await import('@playwright/test');
  const dir = await mkdtemp(path.join(os.tmpdir(), 'p9-fleet-app-')), at = (name) => path.join(dir, name), url = (name) => JSON.stringify(pathToFileURL(path.join(root, 'apps/desktop', name)).href);
  await writeFile(at('app-update.yml'), 'provider: github\n');
  await writeFile(at('updater.mjs'), `import { EventEmitter } from 'node:events'; import { appendFileSync } from 'node:fs'; import * as real from ${url('updater.mjs')};
    export * from ${url('updater.mjs')};
    const fake = Object.assign(new EventEmitter(), { checkForUpdates: async () => { fake.emit('update-available', { version: '${NEXT}' }); }, downloadUpdate: async () => { fake.emit('update-downloaded', { version: '${NEXT}', releaseNotes: '- One fix' }); },
      quitAndInstall: () => appendFileSync(${JSON.stringify(at('installed'))}, 'installed\\n') });
    export const startUpdater = (o) => real.startUpdater({ ...o, app: { isPackaged: true }, platform: 'win32', env: {}, resources: ${JSON.stringify(dir)}, load: async () => fake });`);
  await writeFile(at('main.mjs'), `import { registerHooks } from 'node:module';
    registerHooks({ resolve: (name, context, next) => (name === './updater.mjs' && context.parentURL === ${url('main.mjs')} ? { url: ${JSON.stringify(pathToFileURL(at('updater.mjs')).href)}, shortCircuit: true } : next(name, context)) });
    export const { createDesktop } = await import(${url('main.mjs')});`);
  const env = { ...process.env, P9_TEST_MAIN: at('main.mjs') }; delete env.ELECTRON_RUN_AS_NODE;
  const app = await _electron.launch({ args: [path.join(root, 'apps/desktop/start.cjs'), '--state', peer.state, '--user-data-dir=' + at('profile')], env, timeout: 20000 });
  const proc = app.process();
  t.after(async () => { await Promise.race([app.close().catch(() => {}), new Promise((r) => setTimeout(r, 15000))]); if (proc.exitCode === null && proc.signalCode === null) proc.kill('SIGKILL'); });
  return { app, installed: at('installed') };
}

test('the desktop\'s update-ready window: Update all machines updates the other machine, then installs here with no second question', { skip, timeout: 240000 }, async (t) => {
  const { base } = await gitHub(t), { peer: a } = await machine(t, 'alpha', base, false);
  let { peer: b } = await machine(t, 'beta', base);
  assert.equal((await linkPeers(a, b)).status, 200);
  const { app, installed } = await desktop(t, a);
  await app.evaluate(({ dialog }) => { globalThis.shown = []; dialog.showMessageBox = async (_window, { signal, ...options }) => { globalThis.shown.push(options); return { response: options.defaultId }; }; });
  const shown = () => app.evaluate(() => globalThis.shown);
  const [first, then] = await until(async () => { const all = await shown(); return all.length > 1 && all; }, 'the window, and what it says after the press');
  assert.deepEqual([first.message, first.buttons], [`P9 ${NEXT} is ready to install.`, ['Update all machines', 'Only this one', 'Later']]);
  assert.equal(then.title, 'P9 is updating your machines');
  await until(async () => p9(await updates(b)).state === 'restarting', 'the other machine goes first');
  await assert.rejects(readFile(installed), 'this one waits');
  b = await become(t, b, NEXT);
  await until(() => readFile(installed, 'utf8').catch(() => null), 'then this one', 60000);
  await new Promise((r) => setTimeout(r, 6000)); // one more round of the window
  assert.equal(await readFile(installed, 'utf8'), 'installed\n');
  assert.equal((await shown()).length, 2, 'asked once');
  assert.equal(await (await app.firstWindow()).locator('[data-slot="update-ask"]').count(), 0);
});

test('the desktop\'s update-ready window closes as Later when another machine\'s press asks here', { skip, timeout: 240000 }, async (t) => {
  const { base } = await gitHub(t), { peer: a } = await machine(t, 'alpha', base, false), { peer: b } = await machine(t, 'beta', base);
  assert.equal((await linkPeers(a, b)).status, 200);
  const { app, installed } = await desktop(t, a);
  // The real dialog, left open.
  await app.evaluate(({ dialog }) => { globalThis.asked = []; const real = dialog.showMessageBox.bind(dialog);
    dialog.showMessageBox = async (window, options) => { const one = { cancel: options.cancelId, title: options.title }; globalThis.asked.push(one); const said = await real(window, options); one.said = said.response; return said; }; });
  const asked = () => app.evaluate(() => globalThis.asked), page = await app.firstWindow();
  await until(async () => (await asked()).length, 'the window');
  assert.equal((await b.desk('/machines/updates', 'POST', { product: 'p9' })).status, 202);
  await page.locator('[data-slot="update-ask"]').waitFor({ timeout: 60000 });
  await until(async () => 'said' in (await asked())[0], 'the first question closes');
  assert.deepEqual(await asked(), [{ cancel: 2, title: 'P9 is ready to update', said: 2 }]);
  await assert.rejects(readFile(installed), 'nothing is installed by it');
});
