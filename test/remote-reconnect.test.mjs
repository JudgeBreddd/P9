// D20: once this window has connected to a remote, a slow or lost remote shows nothing in the background: no full Connecting
// layer, no title-bar note, the label stays. Only what the user does waits where they did it (a send's Sending… line), and a
// draft in the composer stays editable and copyable throughout. The full layer is only for a remote with nothing to show yet.
// On /next (P9_NEXT=1), with real main and the stand-in ssh.
import test from 'node:test';
import assert from 'node:assert/strict';
import { chmod, mkdir, mkdtemp, rename, symlink, writeFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { _electron } from '@playwright/test';
import { daemon, http, authenticated, root } from './helpers.mjs';

// Quarantined on CI (0.1.9 O4b): GitHub run 42433821869 lost the X display mid-test ("Missing X server or $DISPLAY") once
// in about 12 runs, and it never failed in the dev space. Repro off CI: bash test/repro/remote-reconnect.sh 20. On CI, set
// P9_UNQUARANTINE=1 to run it anyway.
const skip = process.platform === 'win32' ? 'Unix sockets and sh'
  : process.env.CI === 'true' && !process.env.P9_UNQUARANTINE ? 'quarantined on CI: test/repro/remote-reconnect.sh' : false;
const call = (instance, route, method = 'GET', body) => http({ socketPath: path.join(instance.state, 'daemon.sock'), route, method,
  headers: { ...authenticated(instance.credentials), ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
  body: body === undefined ? undefined : JSON.stringify(body) }).then((result) => ({ status: result.status, ...JSON.parse(result.text) }));

test('D20: after connecting, slow and failed requests show no layer and no code; a send waits where it was made; the draft stays usable', { skip, timeout: 120000 }, async (t) => {
  const local = await daemon(t), remote = await daemon(t, undefined, false, async () => ({ args: ['--acp-override', path.join(root, 'test/fake-acp-agent.mjs')] }));
  const id = (await call(remote, '/chat', 'POST', { provider: 'claude' })).conversation;
  await call(remote, '/chat/' + id + '/prompt', 'POST', { text: 'first words here' });
  // The stand-in ssh reaches the remote through server/p9-foundation; moving that link away is a remote that stops answering.
  const directory = await mkdtemp(path.join(os.tmpdir(), 'p9-reconnect-'));
  const server = path.join(directory, 'server'), runtime = path.join(directory, 'local'), link = path.join(server, 'p9-foundation');
  await mkdir(server); await mkdir(runtime, { mode: 0o700 });
  await symlink(remote.state, link);
  const ssh = path.join(directory, 'ssh'), log = path.join(directory, 'ssh.log'), q = (s) => "'" + s + "'";
  await writeFile(ssh, '#!/bin/sh\nFAKE_RUNTIME=' + q(server) + ' FAKE_SSH_LOG=' + q(log) + ' exec ' + q(process.execPath) + ' ' + q(path.join(root, 'test/fake-ssh.mjs')) + ' "$@"\n');
  await chmod(ssh, 0o755);
  const profile = path.join(directory, 'profile');
  await mkdir(profile);
  await writeFile(path.join(profile, 'p9-server.json'), JSON.stringify({ host: 'test-host' }));
  const env = { ...process.env, P9_NEXT: '1', P9_SSH: ssh, XDG_RUNTIME_DIR: runtime }; delete env.ELECTRON_RUN_AS_NODE;
  const app = await _electron.launch({ args: [path.join(root, 'apps/desktop/start.cjs'), '--state', local.state, '--user-data-dir=' + profile], env, chromiumSandbox: true, timeout: 20000 });
  const proc = app.process();
  t.after(async () => { remote.child.kill('SIGCONT'); await Promise.race([app.close(), new Promise((resolve) => setTimeout(resolve, 15000))]); proc.kill(); });
  try {
  const page = await app.firstWindow();
  const layer = page.locator('[data-slot="connecting"]');
  await page.locator('[data-slot="focus-switcher"]').waitFor({ timeout: 30000 });
  await layer.waitFor({ state: 'detached', timeout: 30000 });
  // /next opens the newest chat: the remote's one.
  await page.getByText('echo:first words here', { exact: true }).waitFor({ timeout: 30000 });
  const box = page.locator('[data-slot="chat-dock"] textarea');
  await box.click(); await page.keyboard.type('A long draft that must survive');
  // Nothing in the background shows for 6 s (a 2 s health limit, retried every second): no layer, no alert.
  const quiet = async (why) => {
    for (const end = Date.now() + 6000; Date.now() < end; await page.waitForTimeout(250)) {
      assert.equal(await layer.count(), 0, 'the full layer opened: ' + why);
      // The sidebar's live line may say the remote is not reached, in words: never a code.
      for (const said of await page.locator('[role="alert"]').allTextContents()) assert.match(said, /^Cannot reach (test-host|P9)\. Retrying…$/, 'an alert showed: ' + why);
    }
  };
  // Slow: the remote daemon stops answering in time (stopped, not gone), so every health check times out.
  remote.child.kill('SIGSTOP');
  await quiet('slow remote');
  await box.click(); await page.keyboard.press('End'); await page.keyboard.type(' (slow)');
  remote.child.kill('SIGCONT');
  // Failed: the tunnel ends and the remote is gone; main rebuilds it.
  await rename(link, link + '.away');
  const tunnel = readFileSync(log, 'utf8').trim().split('\n').map((line) => JSON.parse(line)).filter((c) => c.argv.includes('-L')).pop();
  process.kill(tunnel.pid, 'SIGTERM');
  await quiet('lost tunnel');
  await box.click(); await page.keyboard.press('ControlOrMeta+a'); await page.keyboard.press('ControlOrMeta+c');
  assert.equal(await app.evaluate(({ clipboard }) => clipboard.readText()), 'A long draft that must survive (slow)');
  // A send to a remote that is gone waits in the box, in words, and the bottom bar still names the remote.
  await page.keyboard.press('Enter');
  const dock = page.locator('[data-slot="chat-dock"]');
  await dock.getByText('Cannot reach test-host. Retrying…', { exact: true }).waitFor({ timeout: 20000 });
  // The send is tried once more after a second before its text comes back.
  await page.waitForFunction(() => document.querySelector('[data-slot="chat-dock"] textarea')?.value === 'A long draft that must survive (slow)', null, { timeout: 20000 });
  await page.getByText('Connected to test-host', { exact: true }).waitFor({ timeout: 5000 });
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT d23-send-held ' + (await page.screenshot()).toString('base64'));
  await rename(link + '.away', link);
  await dock.getByText('Cannot reach test-host. Retrying…', { exact: true }).waitFor({ state: 'detached', timeout: 30000 });
  // An action waits where it was taken: a send says Sending… under the box at once, even while the remote is slow, and no layer.
  remote.child.kill('SIGSTOP');
  await box.click(); await page.keyboard.press('Enter');
  await page.locator('[data-slot="live-status"]').getByText(/^Sending…/).waitFor({ timeout: 1500 });
  assert.equal(await layer.count(), 0);
  remote.child.kill('SIGCONT');
  console.log('PASS D20: slow and failed requests after connecting showed no layer and no code; a held send waited in the box; a send showed at once');
  } catch (error) { console.log('D20 FAILED: ' + error.message.slice(0, 300)); throw error; } finally { remote.child.kill('SIGCONT'); }
});
