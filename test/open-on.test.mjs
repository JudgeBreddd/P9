// Settings > Remote Connect > Open P9 on (0.1.8): where P9 opens the next time it starts. Real Electron, two real daemons and
// the stand-in ssh of remote.test.mjs (test/fake-ssh.mjs: a host named unreachable* cannot be reached). On /next (P9_NEXT=1),
// as the window opens after flip day; main's half through window.p9, the Settings row itself in next-live-4.
import test from 'node:test';
import assert from 'node:assert/strict';
import { chmod, mkdir, mkdtemp, readFile, rmdir, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { _electron } from '@playwright/test';
import { daemon, root } from './helpers.mjs';

const skip = process.platform === 'win32' ? 'Unix sockets and sh; Windows OpenSSH is checked on a Windows desktop' : false;
// As remote-fixture.mjs: server is this side's view of the server's runtime folder, local this machine's, ssh the stand-in.
// A step with no wait of its own fails with its name instead of hanging until the test's 240 s are up.
const within = (ms, what, p) => { let timer; return Promise.race([p, new Promise((_, no) => { timer = setTimeout(() => no(new Error(what + ' took over ' + ms / 1000 + ' s')), ms); })]).finally(() => clearTimeout(timer)); };
async function stage(instance) {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'p9-open-on-'));
  const server = path.join(directory, 'server'), local = path.join(directory, 'local'), log = path.join(directory, 'ssh.log');
  await mkdir(server); await mkdir(local, { mode: 0o700 });
  await symlink(instance.state, path.join(server, 'p9-foundation'));
  const ssh = path.join(directory, 'ssh'), q = (s) => "'" + s + "'";
  await writeFile(ssh, '#!/bin/sh\nFAKE_RUNTIME=' + q(server) + ' FAKE_SSH_LOG=' + q(log) + ' exec ' + q(process.execPath) + ' ' + q(path.join(root, 'test/fake-ssh.mjs')) + ' "$@"\n');
  await chmod(ssh, 0o755);
  return { directory, server, local, ssh };
}

test('Open P9 on: Where it was last (as before), This computer or a remote; kept in p9-server.json for the next start; an unreachable remote keeps connecting as Connect does', { skip, timeout: 240000 }, async (t) => {
  const local = await daemon(t), remote = await daemon(t), s = await stage(remote);
  const profile = path.join(s.directory, 'profile'), file = path.join(profile, 'p9-server.json');
  await mkdir(profile);
  await writeFile(file, JSON.stringify({ host: null, last: 'test-host', remotes: ['test-host'] }));
  const env = { ...process.env, P9_NEXT: '1', P9_SSH: s.ssh, XDG_RUNTIME_DIR: s.local }; delete env.ELECTRON_RUN_AS_NODE;
  const launch = async () => {
    const app = await _electron.launch({ args: [path.join(root, 'apps/desktop/start.cjs'), '--state', local.state, '--user-data-dir=' + profile], env, chromiumSandbox: true, timeout: 20000 });
    const proc = app.process();
    t.after(async () => { await Promise.race([app.close(), new Promise((resolve) => setTimeout(resolve, 15000))]); proc.kill(); });
    const page = await within(30000, 'the first window', app.firstWindow());
    const status = async (check, what) => {
      let last;
      for (const end = Date.now() + 25000; Date.now() < end; await new Promise((resolve) => setTimeout(resolve, 250))) {
        last = await within(10000, 'reading the status', page.evaluate(() => window.p9.getStatus())).catch((error) => ({ error: error.message }));
        if (check(last)) return last;
      }
      assert.fail(what + '; status: ' + JSON.stringify(last));
    };
    return { app, page, status };
  };
  const saved = async () => JSON.parse(await readFile(file, 'utf8'));
  const savedOpenOn = async (want) => { for (const end = Date.now() + 5000; JSON.stringify((await saved()).openOn) !== JSON.stringify(want) && Date.now() < end;) await new Promise((resolve) => setTimeout(resolve, 100)); return (await saved()).openOn; };
  // The row itself (its choices, a refusal said in the group) is next-live-4's Settings → Remote Connect test; here main's half,
  // through the same bridge call the row makes: '' is this computer, null where it was last.
  const kept = (page) => within(15000, 'reading Open P9 on', page.evaluate(() => window.p9.server())).then((i) => i.openOn);
  const choose = (page, v) => within(15000, 'saving Open P9 on', page.evaluate((v) => window.p9.remotes('open-on', v).then((r) => r.openOn, (e) => 'refused: ' + e.message), v));
  // A close that stalls is said and the app killed: closing is not what this test checks, and the next start needs the profile.
  const close = (app) => within(15000, 'closing P9', app.close()).catch((error) => { t.diagnostic(error.message + '; killed'); app.process().kill('SIGKILL'); });
  const onLocal = (st) => st.status === 'ok' && st.mode !== 'server';
  // Nothing chosen: this computer, as saved (today's behaviour).
  let { app, page, status } = await launch();
  await status(onLocal, 'opened on this computer, as saved');
  assert.equal(await kept(page), null, 'where it was last until one is chosen');
  // A save main refuses changes nothing; a good save sent right behind it is kept.
  assert.match(String(await choose(page, 'not a host')), /refused/);
  assert.equal((await saved()).openOn, undefined, 'nothing was saved');
  await within(15000, 'two saves', page.evaluate(() => Promise.allSettled([window.p9.remotes('open-on', 'not a host'), window.p9.remotes('open-on', '')])));
  assert.equal(await savedOpenOn(''), '');
  assert.equal(await kept(page), '');
  // A write to disk that fails (a folder sits where the temp file goes): the file is as it was, main still holds the last
  // choice saved, and the choice that failed is not written by the next save of anything else.
  await mkdir(file + '.tmp');
  assert.notEqual(await choose(page, 'test-host'), 'test-host', 'a failed write is not reported as kept');
  assert.equal((await saved()).openOn, '', 'the file still holds the last choice that was saved');
  assert.equal(await kept(page), '', 'main still holds it');
  await rmdir(file + '.tmp');
  await within(15000, 'adding and removing a remote', page.evaluate(async () => { await window.p9.remotes('add', 'other-host'); await window.p9.remotes('remove', 'other-host'); }));
  assert.equal((await saved()).openOn, '', 'a later save did not write the choice that failed');
  assert.equal(await choose(page, 'test-host'), 'test-host');
  assert.equal(await savedOpenOn('test-host'), 'test-host');
  assert.equal((await saved()).host, null, 'this window stays where it is until the next start');
  // Saves that overlap. Every read during them is whole JSON, and the last one sent is the one kept.
  let reading = true, reads = 0;
  const reader = (async () => { while (reading) { JSON.parse(await readFile(file, 'utf8')); reads += 1; } })();
  await within(60000, '200 overlapping saves', page.evaluate(() => Promise.all(Array.from({ length: 200 }, (_, i) => window.p9.remotes('open-on', i % 2 ? 'test-host' : ''))))).finally(() => { reading = false; });
  await reader;
  assert.ok(reads > 0, 'the file was read while the saves ran');
  assert.equal((await saved()).openOn, 'test-host', 'the last of the overlapping saves is the one kept');
  await status(onLocal, 'still on this computer');
  await close(app);
  // Next start: on test-host.
  ({ app, page, status } = await launch());
  await status((st) => st.mode === 'server' && st.host === 'test-host' && st.status === 'ok', 'opened on test-host');
  assert.equal(await kept(page), 'test-host');
  // This computer: the next start is local although the remote is the host saved now.
  assert.equal(await choose(page, ''), '');
  assert.equal(await savedOpenOn(''), '');
  assert.equal((await saved()).host, 'test-host');
  await close(app);
  ({ app, page, status } = await launch());
  await status(onLocal, 'opened on this computer');
  assert.equal(await kept(page), '');
  // Where it was last: the choice goes, and Connect's remote is where P9 opens next, as before 0.1.8.
  assert.equal(await choose(page, null), null);
  assert.equal(await savedOpenOn(undefined), undefined);
  await within(15000, 'Connect', page.evaluate(() => window.p9.server('test-host'))).catch(() => {}); // Connect: main reloads the window onto the remote
  await status((st) => st.mode === 'server' && st.host === 'test-host' && st.status === 'ok', 'connected to test-host');
  await close(app);
  assert.equal((await saved()).host, 'test-host');
  ({ app, page, status } = await launch());
  await status((st) => st.mode === 'server' && st.host === 'test-host' && st.status === 'ok', 'opened where it was last');
  await close(app);
  // A chosen remote that cannot be reached: P9 opens connecting to it, as Connect does, and keeps trying.
  await writeFile(file, JSON.stringify({ host: null, last: 'test-host', remotes: ['test-host', 'unreachable-box'], openOn: 'unreachable-box' }));
  ({ app, page, status } = await launch());
  const st = await status((x) => x.mode === 'server' && x.host === 'unreachable-box' && x.status !== 'ok', 'connecting to the unreachable remote');
  assert.equal(st.status, 'unavailable');
  assert.equal((await saved()).openOn, 'unreachable-box', 'the choice stays for the next start');
  console.log('PASS Open P9 on: last / this computer / a remote kept and read at the next start; an unreachable remote shows connecting');
});

// Settings > Remote Connect's machine names: kept in p9-server.json beside the remotes, read back at the next start with
// this computer's hostname; a name that is not one is refused, an empty one goes back to the hostname, and Remove takes it.
test('machine names: kept in p9-server.json, read at the next start with the hostname, cleared by an empty name or Remove', { skip, timeout: 120000 }, async (t) => {
  const local = await daemon(t), directory = await mkdtemp(path.join(os.tmpdir(), 'p9-names-'));
  const profile = path.join(directory, 'profile'), file = path.join(profile, 'p9-server.json');
  await mkdir(profile);
  await writeFile(file, JSON.stringify({ host: null, remotes: ['test-host', 'box'], names: { '': ' Desk ', 'bad host!': 'x', box: 'a\u0007b', 'test-host': 'Garage' } }));
  const env = { ...process.env, P9_NEXT: '1' }; delete env.ELECTRON_RUN_AS_NODE;
  const launch = async () => {
    const app = await _electron.launch({ args: [path.join(root, 'apps/desktop/start.cjs'), '--state', local.state, '--user-data-dir=' + profile], env, chromiumSandbox: true, timeout: 20000 });
    const proc = app.process();
    t.after(async () => { await Promise.race([app.close(), new Promise((resolve) => setTimeout(resolve, 15000))]); proc.kill(); });
    const page = await app.firstWindow();
    await page.waitForFunction(() => document.querySelector('[data-slot="focus-switcher"]'));
    return { app, page };
  };
  const saved = async () => JSON.parse(await readFile(file, 'utf8')).names;
  let { app, page } = await launch();
  const info = await page.evaluate(() => window.p9.server());
  assert.deepEqual([info.self, info.names], [os.hostname(), { '': 'Desk', 'test-host': 'Garage' }], 'trimmed; a bad host or a control character is dropped');
  const name = (...a) => page.evaluate((a) => window.p9.remotes('name', ...a).then((r) => r.names, (e) => 'refused: ' + e.message), a);
  assert.deepEqual(await name('box', '  Workshop '), { '': 'Desk', 'test-host': 'Garage', box: 'Workshop' });
  for (const bad of [['box', 'x'.repeat(65)], ['box', 'a\nb'], ['box', '   '], ['not a host', 'x'], ['box']]) assert.match(String(await name(...bad)), /refused/, JSON.stringify(bad));
  assert.deepEqual(await name('', ''), { 'test-host': 'Garage', box: 'Workshop' }, 'an empty name goes back to the hostname');
  assert.deepEqual(await saved(), { 'test-host': 'Garage', box: 'Workshop' });
  await page.evaluate(() => window.p9.remotes('remove', 'box'));
  assert.deepEqual(await saved(), { 'test-host': 'Garage' }, 'Remove takes the name too');
  await app.close();
  ({ app, page } = await launch());
  assert.deepEqual((await page.evaluate(() => window.p9.server())).names, { 'test-host': 'Garage' }, 'read again at the next start');
});
