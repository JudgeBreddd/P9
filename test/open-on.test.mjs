// Settings > Remote Connect > Open P9 on (0.1.8): where P9 opens the next time it starts. Real Electron, two real daemons and
// the stand-in ssh of remote.test.mjs (test/fake-ssh.mjs: a host named unreachable* cannot be reached).
import test from 'node:test';
import assert from 'node:assert/strict';
import { chmod, mkdir, mkdtemp, readFile, rmdir, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { _electron } from '@playwright/test';
import { daemon, root } from './helpers.mjs';

const skip = process.platform === 'win32' ? 'Unix sockets and sh; Windows OpenSSH is checked on a Windows desktop' : false;
// As remote.test.mjs: server is this side's view of the server's runtime folder, local this machine's, ssh the stand-in.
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
  const env = { ...process.env, P9_SSH: s.ssh, XDG_RUNTIME_DIR: s.local }; delete env.ELECTRON_RUN_AS_NODE;
  const launch = async () => {
    const app = await _electron.launch({ args: [path.join(root, 'apps/desktop/start.cjs'), '--state', local.state, '--user-data-dir=' + profile], env, chromiumSandbox: true, timeout: 20000 });
    const proc = app.process();
    t.after(async () => { await Promise.race([app.close(), new Promise((resolve) => setTimeout(resolve, 15000))]); proc.kill(); });
    const page = await app.firstWindow();
    await page.locator('#rChat').waitFor();
    const status = async (check, what) => {
      let last;
      for (const end = Date.now() + 25000; Date.now() < end; await new Promise((resolve) => setTimeout(resolve, 250))) {
        last = await page.evaluate(() => window.p9.getStatus()).catch((error) => ({ error: error.message }));
        if (check(last)) return last;
      }
      assert.fail(what + '; status: ' + JSON.stringify(last));
    };
    return { app, page, status };
  };
  const saved = async () => JSON.parse(await readFile(file, 'utf8'));
  const savedOpenOn = async (want) => { for (const end = Date.now() + 5000; JSON.stringify((await saved()).openOn) !== JSON.stringify(want) && Date.now() < end;) await new Promise((resolve) => setTimeout(resolve, 100)); return (await saved()).openOn; };
  const openOn = async (page) => { await page.click('#setBtn'); await page.locator('#setDlg[open]').waitFor(); await page.click('[data-set-page="Remote Connect"]'); const pick = page.locator('#setOpenOn'); await pick.waitFor(); return pick; };
  const closeSettings = async (page) => { await page.keyboard.press('Escape'); await page.locator('#setDlg').waitFor({ state: 'hidden', timeout: 5000 }); };
  const onLocal = (st) => st.status === 'ok' && st.mode !== 'server';
  // Nothing chosen: this computer, as saved (today's behaviour). The row offers the three kinds of place.
  let { app, page, status } = await launch();
  await status(onLocal, 'opened on this computer, as saved');
  let pick = await openOn(page);
  assert.deepEqual([await pick.inputValue(), await pick.locator('option').allInnerTexts()], ['last', ['Where it was last', 'This computer', 'test-host']]);
  // Phase 2 review: a save main refuses says so and the row goes back; a good save sent right behind it still shows.
  const choose = (values) => page.evaluate((vs) => { const el = document.querySelector('#setOpenOn'); if (![...el.options].some(o => o.value === 'not a host')) el.add(new Option('bad', 'not a host')); for (const v of vs) { el.value = v; el.dispatchEvent(new Event('change', { bubbles: true })); } }, values);
  await choose(['not a host']);
  await page.locator('#toasts .toast', { hasText: 'Not saved' }).waitFor();
  assert.equal(await pick.inputValue(), 'last', 'the row is back on what is kept');
  assert.equal((await saved()).openOn, undefined, 'nothing was saved');
  await choose(['not a host', 'local']);
  assert.equal(await savedOpenOn(''), '');
  await page.waitForFunction(() => document.querySelector('#setOpenOn').value === 'local', null, { timeout: 5000 });
  await page.evaluate(() => document.querySelector('#setOpenOn option[value="not a host"]').remove());
  // A write to disk that fails (a folder sits where the temp file goes): the row goes back, the file is as it was, and
  // the choice that failed is not written by the next save of anything else.
  await mkdir(file + '.tmp');
  await choose(['test-host']);
  await page.waitForFunction(() => document.querySelector('#setOpenOn').value === 'local', null, { timeout: 5000 });
  assert.equal((await saved()).openOn, '', 'the file still holds the last choice that was saved');
  await rmdir(file + '.tmp');
  await page.evaluate(async () => { await window.p9.remotes('add', 'other-host'); await window.p9.remotes('remove', 'other-host'); });
  assert.equal((await saved()).openOn, '', 'a later save did not write the choice that failed');
  await pick.selectOption('test-host');
  assert.equal(await savedOpenOn('test-host'), 'test-host');
  assert.equal((await saved()).host, null, 'this window stays where it is until the next start');
  // Phase 2 review: saves that overlap. Every read during them is whole JSON, and the last one sent is the one kept.
  let reading = true, reads = 0;
  const reader = (async () => { while (reading) { JSON.parse(await readFile(file, 'utf8')); reads += 1; } })();
  await page.evaluate(() => Promise.all(Array.from({ length: 200 }, (_, i) => window.p9.remotes('open-on', i % 2 ? 'test-host' : ''))));
  reading = false; await reader;
  assert.ok(reads > 0, 'the file was read while the saves ran');
  assert.equal((await saved()).openOn, 'test-host', 'the last of the overlapping saves is the one kept');
  await closeSettings(page);
  await status(onLocal, 'still on this computer');
  await app.close();
  // Next start: on test-host.
  ({ app, page, status } = await launch());
  await status((st) => st.mode === 'server' && st.host === 'test-host' && st.status === 'ok', 'opened on test-host');
  await page.locator('#serverBadge', { hasText: 'Remote · test-host' }).waitFor();
  pick = await openOn(page);
  assert.equal(await pick.inputValue(), 'test-host');
  // This computer: the next start is local although the remote is the host saved now.
  await pick.selectOption('local');
  assert.equal(await savedOpenOn(''), '');
  assert.equal((await saved()).host, 'test-host');
  await closeSettings(page);
  await app.close();
  ({ app, page, status } = await launch());
  await status(onLocal, 'opened on this computer');
  pick = await openOn(page);
  assert.equal(await pick.inputValue(), 'local');
  // Where it was last: the choice goes, and Connect's remote is where P9 opens next, as before 0.1.8.
  await pick.selectOption('last');
  assert.equal(await savedOpenOn(undefined), undefined);
  await page.click('#setRemote [data-remote-go="test-host"]'); // main reloads the window onto the remote
  await page.locator('#rChat').waitFor({ timeout: 20000 });
  await status((st) => st.mode === 'server' && st.host === 'test-host' && st.status === 'ok', 'connected to test-host');
  await app.close();
  assert.equal((await saved()).host, 'test-host');
  ({ app, page, status } = await launch());
  await status((st) => st.mode === 'server' && st.host === 'test-host' && st.status === 'ok', 'opened where it was last');
  await app.close();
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
  const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE;
  const launch = async () => {
    const app = await _electron.launch({ args: [path.join(root, 'apps/desktop/start.cjs'), '--state', local.state, '--user-data-dir=' + profile], env, chromiumSandbox: true, timeout: 20000 });
    const proc = app.process();
    t.after(async () => { await Promise.race([app.close(), new Promise((resolve) => setTimeout(resolve, 15000))]); proc.kill(); });
    const page = await app.firstWindow();
    await page.locator('#rChat').waitFor();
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
