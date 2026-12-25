// The Mac's background service (apps/server/launchd.mjs), with a stand-in for launchctl: which plist it writes, and when the
// daemon is reloaded, started again or left alone. The real launchd runs in the Mac app workflow (scripts/mac-check.mjs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, stat, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { LABEL, carriedDaemon, macPlaces, plistText, readPlist, readStatus, searchPath, setUpMac, unload } from '../apps/server/launchd.mjs';

async function mac({ refuse = 0 } = {}) {
  const home = await mkdtemp(path.join(os.tmpdir(), 'p9-mac-'));
  const appAt = async (name, version) => {
    const daemon = path.join(home, name, 'P9.app', 'Contents', 'Resources', 'daemon');
    await mkdir(daemon, { recursive: true });
    await writeFile(path.join(daemon, 'node'), ''); await writeFile(path.join(daemon, 'package.json'), JSON.stringify({ version }));
    return daemon;
  };
  const m = { home, appAt, log: [], loaded: false, running: false, asked: 0, places: macPlaces(home), leaving: 0 };
  m.run = async (verb, ...args) => {
    if (verb !== 'print') m.log.push(verb);
    if (verb === 'print') {
      if (m.leaving && !--m.leaving) m.loaded = m.running = false;
      return m.loaded ? { ok: true, out: `gui/501/${LABEL} = {\n\tstate = ${m.running ? 'running' : 'not running'}\n\truns = 3\n${m.running ? '\tpid = 42\n' : ''}\tlast exit code = 1\n}` } : { ok: false, out: '', why: 'Could not find service' };
    }
    if (verb === 'bootout' && m.loaded) m.leaving = 3; // it answers before the daemon has gone
    if (verb === 'bootstrap') {
      if (m.loaded || refuse-- > 0) return { ok: false, why: 'Bootstrap failed: 5: Input/output error' };
      assert.equal(args[1], m.places.plist); assert.ok(existsSync(args[1]), 'the plist is there before it is loaded');
      m.loaded = m.running = true;
    }
    if (verb === 'kickstart') m.running = true;
    return { ok: true, out: '' };
  };
  m.setUp = (daemon, more = {}) => { m.log.length = 0; return setUpMac({ daemon, home, run: m.run, wait: async () => {}, ask: async () => { m.asked++; return '/opt/x/.nvm/bin:/usr/bin'; }, ...more }); };
  m.plist = async () => readPlist(await readFile(m.places.plist, 'utf8'));
  return m;
}
const RELOAD = ['bootout', 'enable', 'bootstrap'];

test('mac service: the plist says what the unit says on Linux, and reads back the same, odd folder names included', () => {
  const daemon = '/Applications/P9.app/Contents/Resources/daemon', workspace = '/opt/x/Work & <play>';
  const text = plistText({ daemon, workspace, version: '1.2.3', PATH: '/a:/b', home: '/opt/x' });
  assert.deepEqual(readPlist(text), { workspace, node: daemon + '/node', PATH: '/a:/b', version: '1.2.3' });
  assert.match(text, /<string>\/opt\/x\/Work &amp; &lt;play&gt;<\/string>/);
  assert.match(text, /<key>KeepAlive<\/key><dict>\n<key>PathState<\/key><dict>\n<key>\/Applications\/P9\.app\/Contents\/Resources\/daemon\/node<\/key><true\/>/);
  for (const key of ['RunAtLoad', 'AbandonProcessGroup']) assert.match(text, new RegExp(`<key>${key}</key><true/>`));
  assert.throws(() => plistText({ daemon, workspace: '/a\nb\0', version: '1', PATH: '', home: '/opt/x' }), /invalid-service-argument/);
  assert.equal(readPlist('<plist></plist>'), null); assert.equal(readPlist(null), null);
});

test('mac service: the first open sets it up in ~/P9, private to this user; the next open leaves it alone', async () => {
  const m = await mac(), daemon = await m.appAt('Applications', '1.0.0');
  assert.deepEqual(await m.setUp(daemon), { ok: true, changed: true });
  assert.deepEqual(m.log, RELOAD);
  assert.equal((await m.plist()).workspace, path.join(m.home, 'P9')); assert.ok(existsSync(path.join(m.home, 'P9')));
  assert.equal((await stat(m.places.runtime)).mode & 0o777, 0o700);
  assert.equal((await stat(m.places.plist)).mode & 0o022, 0, 'launchd refuses a plist others can write');
  const text = await readFile(m.places.plist, 'utf8'), lang = process.env.LANG;
  try { process.env.LANG = 'sv_SE.UTF-8'; assert.deepEqual(await m.setUp(daemon), { ok: true, changed: false }); }
  finally { if (lang === undefined) delete process.env.LANG; else process.env.LANG = lang; }
  assert.deepEqual(m.log, []); assert.equal(m.asked, 1, 'the login shell is asked once, not at every open');
  assert.equal(await readFile(m.places.plist, 'utf8'), text);
});

test('mac service: an update, a moved app, a new folder and Repair each reload it, waiting for the old daemon to go', async () => {
  const m = await mac(), one = await m.appAt('Applications', '1.0.0'), folder = path.join(m.home, 'work');
  await m.setUp(one, { workspace: folder });
  await writeFile(path.join(one, 'package.json'), '{"version":"1.1.0"}');
  assert.deepEqual(await m.setUp(one), { ok: true, changed: true });
  assert.deepEqual(m.log, RELOAD); assert.equal((await m.plist()).version, '1.1.0');
  assert.equal((await m.plist()).workspace, folder, 'an update keeps the folder');
  const two = await m.appAt('Elsewhere', '1.1.0');
  await m.setUp(two); assert.deepEqual(m.log, RELOAD); assert.equal((await m.plist()).node, path.join(two, 'node'));
  assert.ok(!(await m.plist()).PATH.includes('/Applications/P9.app'), 'the old app\'s tmux is off the PATH');
  await m.setUp(two, { workspace: path.join(m.home, 'other') }); assert.deepEqual(m.log, RELOAD);
  assert.equal((await m.plist()).workspace, path.join(m.home, 'other'));
  await m.setUp(two); assert.deepEqual(m.log, []);
  await m.setUp(two, { force: true }); assert.deepEqual(m.log, RELOAD);
});

test('mac service: loaded but stopped is started, unloaded is loaded, and a first refusal is tried again', async () => {
  const m = await mac({ refuse: 2 }), daemon = await m.appAt('Applications', '1.0.0');
  assert.deepEqual(await m.setUp(daemon), { ok: true, changed: true });
  assert.deepEqual(m.log, ['bootout', 'enable', 'bootstrap', 'bootstrap', 'bootstrap']);
  m.running = false;
  assert.deepEqual(await m.setUp(daemon), { ok: true, changed: true }); assert.deepEqual(m.log, ['kickstart']);
  m.loaded = m.running = false;
  assert.deepEqual(await m.setUp(daemon), { ok: true, changed: true }); assert.deepEqual(m.log, RELOAD);
});

test('mac service: a refusal and an app with no daemon in it say so, and the log keeps why', async () => {
  const m = await mac({ refuse: 99 }), daemon = await m.appAt('Applications', '1.0.0');
  const refused = await m.setUp(daemon);
  assert.equal(refused.error, 'service-refused'); assert.match(refused.detail, /Input\/output error/);
  assert.match(await readFile(m.places.installLog, 'utf8'), /launchd refused the service: Bootstrap failed: 5/);
  assert.equal((await m.setUp(null)).error, 'service-missing'); assert.deepEqual(m.log, []);
  assert.equal((await m.setUp(path.join(m.home, 'nothing'))).error, 'service-failed');
});

test('mac service: uninstall waits for launchd to let the service go, and keeps the plist when it never does', async () => {
  const m = await mac(), daemon = await m.appAt('Applications', '1.0.0'), options = { run: m.run, wait: async () => {}, plist: m.places.plist };
  await m.setUp(daemon);
  assert.equal(await unload(options), true);
  assert.equal(m.loaded, false, 'gone when it says so'); assert.ok(!existsSync(m.places.plist));
  await m.setUp(daemon);
  const stuck = { ...options, run: async (verb, ...args) => verb === 'bootout' ? { ok: true, out: '' } : m.run(verb, ...args) };
  assert.equal(await unload(stuck), false); assert.ok(existsSync(m.places.plist), 'there to run it again');
  assert.equal(await unload({ ...stuck, force: true }), false); assert.ok(!existsSync(m.places.plist), '--force removes it anyway');
});

test('mac service: a copy opened from its disk image or its download folder never becomes the service', async () => {
  const m = await mac();
  const at = async name => carriedDaemon(path.dirname(await m.appAt(name, '1.0.0')));
  assert.ok((await at('Applications')).endsWith('Applications/P9.app/Contents/Resources/daemon'));
  assert.equal(await at('AppTranslocation/ABC/d'), null);
  assert.equal(carriedDaemon('/nowhere'), null, 'nor a source checkout');
});

test('mac service: launchd\'s answer, and the PATH agents get', () => {
  assert.deepEqual(readStatus({ ok: true, out: 'x = {\n\tstate = running\n\tpid = 7\n\truns = 2\n\tlast exit code = (never exited)\n}' }),
    { loaded: true, running: true, pid: 7, runs: 2, detail: 'running' });
  assert.deepEqual(readStatus({ ok: false, why: 'x' }), { loaded: false, running: false, pid: 0, runs: 0, detail: 'not loaded' });
  const daemon = '/Applications/P9.app/Contents/Resources/daemon', first = searchPath('/opt/x/bin:relative:/usr/bin', daemon);
  assert.ok(first.startsWith('/opt/x/bin:/usr/bin:/opt/homebrew/bin:')); assert.ok(first.endsWith(':/Applications/P9.app/Contents/Resources/tmux'));
  assert.equal(searchPath(first, daemon), first, 'the same again, or every open would reload the daemon');
  assert.ok(searchPath(null, daemon).startsWith('/opt/homebrew/bin:'));
});
