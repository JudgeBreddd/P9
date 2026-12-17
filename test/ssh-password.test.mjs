// Attempt 2 items 1-3 (threat model row 78): a remote with no ssh key asks for the password in P9's own window, once, and
// connects; a wrong one says so and is kept nowhere; the setup wizard connects to a remote itself, never through Settings.
// The stand-in ssh (fake-ssh.mjs) refuses key-only login to a host named password*, as OpenSSH does. Row 79: after a
// password login P9 offers its own key; a stand-in ssh-keygen beside the stand-in ssh makes it, and home/ plays the remote's home.
import test from 'node:test';
import assert from 'node:assert/strict';
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { _electron } from '@playwright/test';
import { daemon, root, welcomeFromBell } from './helpers.mjs';

const skip = process.platform === 'win32' ? 'Unix sockets and sh' : false;
const PASSWORD = "c0rrect horse 'battery'";
const q = (s) => "'" + s + "'";

async function stage(remote) {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'p9-sshpw-'));
  const server = path.join(directory, 'server'), local = path.join(directory, 'local'), log = path.join(directory, 'ssh.log'), profile = path.join(directory, 'profile'), home = path.join(directory, 'home');
  await mkdir(server); await mkdir(local, { mode: 0o700 }); await mkdir(profile); await mkdir(home);
  await symlink(remote.state, path.join(server, 'p9-foundation'));
  const ssh = path.join(directory, 'ssh');
  await writeFile(ssh, '#!/bin/sh\nFAKE_HOME=' + q(home) + ' FAKE_RUNTIME=' + q(server) + ' FAKE_SSH_LOG=' + q(log) + ' exec ' + q(process.execPath) + ' ' + q(path.join(root, 'test/fake-ssh.mjs')) + ' "$@"\n');
  await chmod(ssh, 0o755);
  await writeFile(path.join(directory, 'ssh-keygen'), '#!/bin/sh\nwhile [ $# -gt 0 ]; do [ "$1" = -f ] && f="$2"; shift; done\n'
    + 'umask 077; echo PRIVATE > "$f"; echo "ssh-ed25519 AAAAFAKE$$ p9-event-horizon" > "$f.pub"\n', { mode: 0o755 });
  const calls = () => readFile(log, 'utf8').then((text) => text.trim().split('\n').map((line) => JSON.parse(line)), () => []);
  const master = path.join(local, 'p9-ssh-' + process.getuid(), 'password-host'); // fake-ssh's control master: %C is the host
  return { directory, local, profile, home, ssh, calls, master, keys: path.join(home, '.ssh', 'authorized_keys') };
}
async function launch(t, s, local, more = {}) {
  const env = { ...process.env, P9_SSH: s.ssh, XDG_RUNTIME_DIR: s.local, FAKE_PASSWORD: PASSWORD, ...more }; delete env.ELECTRON_RUN_AS_NODE;
  const app = await _electron.launch({ args: [path.join(root, 'apps/desktop/start.cjs'), '--state', local.state, '--user-data-dir=' + s.profile], env, chromiumSandbox: true, timeout: 20000 });
  const proc = app.process();
  t.after(async () => { await Promise.race([app.close(), new Promise((resolve) => setTimeout(resolve, 15000))]); proc.kill(); });
  return Object.assign(await app.firstWindow(), { electron: app });
}
const shot = async (page, name, locator = page) => { await page.waitForTimeout(400); console.log('P9_SHOT ' + name + ' ' + (await locator.screenshot({ type: 'png' })).toString('base64')); };
// Dark (the default) then light, with the same look the theme menu gives.
const both = async (page, name, locator) => {
  await shot(page, name + '-dark', locator);
  const was = await page.evaluate(() => { const h = document.documentElement, was = [h.className, h.dataset.theme ?? null]; h.classList.remove('dark'); h.dataset.theme = 'daylight'; return was; });
  await shot(page, name + '-light', locator);
  // Back exactly as it was (its own theme name included), or the next dark shot comes out black.
  await page.evaluate(([cls, theme]) => { const h = document.documentElement; h.className = cls; if (theme === null) delete h.dataset.theme; else h.dataset.theme = theme; }, was);
};
// Every file under a folder, read, to show the password is in none of them.
async function filesHolding(folder, text) {
  const found = [];
  for (const entry of await readdir(folder, { recursive: true, withFileTypes: true }).catch(() => [])) {
    if (!entry.isFile()) continue;
    const file = path.join(entry.parentPath ?? entry.path, entry.name);
    if ((await readFile(file).catch(() => Buffer.alloc(0))).includes(text)) found.push(file);
  }
  return found;
}
// Polled by hand: the window reloads once it is on the remote, which ends any wait running in the page.
const connected = async (page) => {
  for (const end = Date.now() + 30000; Date.now() < end; await new Promise((resolve) => setTimeout(resolve, 500))) {
    const r = await page.evaluate(() => window.p9.getStatus()).catch(() => null);
    if (r?.status === 'ok' && r.mode === 'server') return;
  }
  assert.fail('not connected in 30 s');
};

test('No ssh key: P9 asks for the password once in its own window, then connects; nothing keeps it', { skip, timeout: 120000 }, async (t) => {
  const local = await daemon(t), remote = await daemon(t), s = await stage(remote);
  await writeFile(path.join(s.profile, 'p9-server.json'), JSON.stringify({ host: 'password-host' }));
  const page = await launch(t, s, local);
  const dialog = page.locator('dialog#sshDlg[open]');
  await dialog.waitFor({ timeout: 30000 });
  assert.equal(await page.locator('#sshT').textContent(), 'Password for password-host');
  assert.equal(await page.locator('#sshL').textContent(), "tester@password-host's password");
  assert.equal(await page.locator('#sshErr').isVisible(), false);
  await both(page, 'ssh-password-window', page);
  // Enter, as people press it: it must log in, not press Cancel (the form's first button).
  await page.fill('#sshPw', PASSWORD);
  await page.press('#sshPw', 'Enter');
  await connected(page);
  const calls = await s.calls(), asks = calls.filter((c) => 'askpass' in c);
  assert.equal(asks.length, 1, 'asked once: ' + JSON.stringify(asks));
  assert.deepEqual(asks[0].leaked, [], 'the password is in no environment variable ssh saw');
  // After the login, the read and the tunnel rode it: key-only ssh, no second ask.
  const login = calls.findIndex((c) => c.argv.includes('BatchMode=no'));
  assert.ok(login >= 0 && calls.slice(login + 1).some((c) => c.argv.includes('-L') && c.argv.includes('BatchMode=yes')), JSON.stringify(calls.map((c) => c.argv)));
  assert.ok(calls.every((c) => !c.argv.some((a) => a.includes(PASSWORD))), 'never on a command line');
  assert.deepEqual(await filesHolding(s.directory, PASSWORD), [], 'in no file, the ssh log included');
});

test('No ssh key, wrong password: the window says it did not work, Cancel stops, Try again asks again; nothing keeps it', { skip, timeout: 120000 }, async (t) => {
  const local = await daemon(t), remote = await daemon(t), s = await stage(remote);
  await writeFile(path.join(s.profile, 'p9-server.json'), JSON.stringify({ host: 'password-host' }));
  const page = await launch(t, s, local);
  await page.locator('dialog#sshDlg[open]').waitFor({ timeout: 30000 });
  await page.fill('#sshPw', 'not it');
  await page.click('#sshOk');
  await page.locator('#sshErr').waitFor({ state: 'visible', timeout: 15000 });
  assert.equal(await page.locator('#sshErr').textContent(), 'That password did not work. Check it and try again.');
  assert.equal(await page.locator('#sshPw').inputValue(), '', 'the field starts empty again');
  await both(page, 'ssh-password-wrong', page);
  await page.click('#sshDlg button[value="cancel"]');
  await page.locator('#connRetry').waitFor({ state: 'visible', timeout: 15000 });
  assert.match(await page.locator('#connWhy').textContent(), /Connecting stopped before the password was typed/);
  const status = await page.evaluate(() => window.p9.getStatus());
  assert.equal(status.error, 'ssh-cancelled');
  assert.equal(status.sshAsk, undefined);
  assert.deepEqual(await filesHolding(s.directory, 'not it'), [], 'the wrong password is in no file, the ssh log included');
  // No timer asks again by itself; Try again does.
  await page.waitForTimeout(3000);
  assert.equal((await s.calls()).filter((c) => 'askpass' in c).length, 2);
  await page.click('#connRetry');
  await page.locator('dialog#sshDlg[open]').waitFor({ timeout: 30000 });
  assert.equal(await page.locator('#sshErr').isVisible(), false);
});

// GitHub issue #566 (O296): the Which remote box starts empty, not on the ssh config's first Host (the box's own text
// filtered the list, so Connect went to a machine nobody chose); every Host is offered, and Connect uses the one picked.
test('Setup wizard: the remote box starts empty with each ssh config Host offered, and Connect uses the one picked', { skip, timeout: 90000 }, async (t) => {
  const local = await daemon(t), s = await stage(await daemon(t));
  await mkdir(path.join(s.home, '.ssh'), { recursive: true });
  await writeFile(path.join(s.home, '.ssh', 'config'), 'Host p9-alpha\n  User root\nHost p9-beta\n  User p9\n');
  const page = await launch(t, s, local, { HOME: s.home });
  await page.locator('#rChat').waitFor({ timeout: 20000 });
  await welcomeFromBell(page);
  await page.locator('#welDlg[open]').waitFor({ timeout: 10000 });
  for (let back = 0; back < 4 && (await page.locator('#welT').textContent()) !== 'Welcome to Event Horizon'; back++) await page.locator('#welFoot [data-act="back"]').click();
  await page.locator('#welBody [data-act="remote"]').click();
  const field = page.locator('#welBody #welHost');
  await field.waitFor({ timeout: 10000 });
  assert.equal(await field.inputValue(), '', 'no Host is picked for the person');
  assert.deepEqual(await page.locator('#welHosts option').evaluateAll((o) => o.map((x) => x.value)), ['p9-alpha', 'p9-beta']);
  await page.locator('#welBody [data-act="connect"]').click();
  await page.locator('#welBody [role="alert"]', { hasText: 'Type a Host name or user@address' }).waitFor({ timeout: 5000 });
  // #579 r1: the second Host picked (a datalist choice fills the box as typing does); ssh is called for it, never the first.
  await page.locator('#welBody #welHost').fill('p9-beta');
  await page.locator('#welBody [data-act="connect"]').click();
  const sshTo = async (host) => (await s.calls()).some((c) => c.argv?.includes(host));
  for (let i = 0; i < 100 && !await sshTo('p9-beta'); i++) await page.waitForTimeout(200);
  assert.equal(await sshTo('p9-beta'), true, 'Connect ran ssh for the Host picked');
  assert.equal(await sshTo('p9-alpha'), false, 'and never for the first Host');
});

test('Setup wizard card 1: says what connecting offers, and connects to a new remote in the wizard, never through Settings', { skip, timeout: 120000 }, async (t) => {
  const fake = path.join(root, 'test/fake-acp-agent.mjs');
  const local = await daemon(t, undefined, false, async () => ({ args: ['--acp-override', fake] })), remote = await daemon(t), s = await stage(remote);
  const page = await launch(t, s, local);
  await page.locator('#rChat').waitFor({ timeout: 20000 });
  await welcomeFromBell(page);
  await page.locator('#welDlg[open]').waitFor({ timeout: 10000 });
  for (let back = 0; back < 4 && (await page.locator('#welT').textContent()) !== 'Welcome to Event Horizon'; back++) await page.locator('#welFoot [data-act="back"]').click();
  const card = await page.locator('#welBody').innerText();
  assert.match(card, /Work on a remote over ssh\?/);
  assert.match(card, /kept running, so your phone and this desktop reach it any time, or only while you are connected\. A remote/);
  assert.doesNotMatch(card, /server/i);
  assert.doesNotMatch(card, /Four checks|Mission Control/, 'c21 item 8: the starter-files check is gone');
  await both(page, 'ssh-wizard-card1', page.locator('#welDlg'));
  await page.locator('#welBody [data-act="remote"]').click();
  const field = page.locator('#welBody #welHost');
  await field.waitFor({ timeout: 10000 });
  assert.doesNotMatch(await page.locator('#welBody [data-wiz-remote]').innerText(), /Settings|without a password/);
  await field.fill('password-host');
  await both(page, 'ssh-wizard-connect', page.locator('#welDlg'));
  await field.fill('bad host');
  await page.locator('#welBody [data-act="connect"]').click();
  await page.locator('#welBody [role="alert"]', { hasText: 'Type a Host name or user@address' }).waitFor({ timeout: 5000 });
  await field.fill('password-host');
  await page.locator('#welBody [data-act="connect"]').click();
  // The window goes onto the remote, asks for the password, and connects; Settings never opened.
  await page.locator('dialog#sshDlg[open]').waitFor({ timeout: 30000 });
  await page.fill('#sshPw', PASSWORD);
  await page.click('#sshOk');
  await connected(page);
  assert.equal(await page.locator('#setDlg[open]').count(), 0, 'Settings never opened');
  // The window reloads onto the remote around now; read again until it has settled.
  let st; for (const end = Date.now() + 15000; !st && Date.now() < end;) st = await page.evaluate(() => window.p9.server()).catch(() => page.waitForTimeout(500));
  assert.deepEqual(st?.remotes, ['password-host'], 'the new remote is in Settings > Remote Connect\'s list');
});

const typePassword = async (page) => {
  await page.locator('dialog#sshDlg[open]').waitFor({ timeout: 30000 });
  await page.fill('#sshPw', PASSWORD);
  await page.click('#sshOk');
};
const asks = async (s) => (await s.calls()).filter((c) => 'askpass' in c).length;
// The window reloads onto the remote it is sent to, which ends the call's page; main has it by then.
const reconnect = (page) => page.evaluate(() => window.p9.server('password-host')).catch(() => {});

// U6 (threat model row 50 U6): the key offer is a checkbox, unticked, on the window after connecting. This remote is not in
// background mode, so the Temporary or Always on question is not due: the window is titled Connected, with Done.
const keyWindow = async (page) => {
  await page.locator('dialog#keepDlg[open]').waitFor({ timeout: 30000 });
  assert.equal(await page.locator('#keepT').textContent(), 'Connected to password-host');
  assert.equal(await page.locator('#keepKeyRow').isVisible(), true);
  assert.equal(await page.locator('#keepKeyRow').textContent(), ' Log in without a password next time');
  assert.equal(await page.locator('#keepKey').isChecked(), false, 'unticked by default');
  assert.deepEqual(await page.locator('#keepDlg .dlg-foot button:visible').allTextContents(), ['Done']);
};
const keyLines = async (s, want) => {
  let lines = [];
  for (const end = Date.now() + 30000; Date.now() < end; await new Promise((resolve) => setTimeout(resolve, 250))) {
    lines = await readFile(s.keys, 'utf8').then((text) => text.split('\n').filter(Boolean), () => []);
    if (lines.length === want) break;
  }
  return lines;
};

test('Key checkbox ticked: Done makes P9\'s key, adds one line to the remote, and connects with no password; a key the remote no longer has asks again and offers again', { skip, timeout: 120000 }, async (t) => {
  const local = await daemon(t), remote = await daemon(t), s = await stage(remote);
  await writeFile(path.join(s.profile, 'p9-server.json'), JSON.stringify({ host: 'password-host' }));
  const page = await launch(t, s, local);
  await typePassword(page);
  await keyWindow(page);
  await page.check('#keepKey');
  await both(page, 'u6-key-checkbox', page);
  await page.click('#keepDone');
  await page.locator('dialog#keepDlg').waitFor({ state: 'hidden', timeout: 5000 });
  const lines = await keyLines(s, 1);
  assert.equal(lines.length, 1);
  assert.equal(lines[0], (await readFile(path.join(s.profile, 'ssh', 'p9_ed25519.pub'), 'utf8')).trim());
  assert.equal((await stat(path.join(s.profile, 'ssh', 'p9_ed25519'))).mode & 0o777, 0o600);
  assert.equal(await page.locator('#keepNote').isVisible(), false, 'success says nothing');
  // The login gone (as after 10 idle minutes): the key alone connects, and nothing asks.
  await rm(s.master, { force: true });
  const before = await asks(s);
  await reconnect(page);
  await connected(page);
  assert.equal(await asks(s), before, 'no password asked');
  await page.waitForTimeout(6000); // more than one status poll
  assert.equal(await page.locator('dialog#sshDlg[open], dialog#keepDlg[open]').count(), 0);
  // The remote dropped the key: the password window again, then the checkbox again. A second Done adds one line, not two.
  await writeFile(s.keys, '');
  await rm(s.master, { force: true });
  await reconnect(page);
  await typePassword(page);
  await keyWindow(page);
  await page.check('#keepKey');
  await page.click('#keepDone');
  assert.equal((await keyLines(s, 1)).length, 1);
});

test('Key checkbox unticked: nothing is made or added, the next password login offers nothing, and Settings > Remote offers it again', { skip, timeout: 120000 }, async (t) => {
  const local = await daemon(t), remote = await daemon(t), s = await stage(remote);
  await writeFile(path.join(s.profile, 'p9-server.json'), JSON.stringify({ host: 'password-host', remotes: ['password-host'] }));
  const page = await launch(t, s, local);
  await typePassword(page);
  await keyWindow(page);
  // Left as it opens (unticked), Done adds no key.
  await page.click('#keepDone');
  await page.locator('dialog#keepDlg').waitFor({ state: 'hidden', timeout: 5000 });
  for (const end = Date.now() + 10000; Date.now() < end && !(await page.evaluate(() => window.p9.server())).noKey?.length;) await page.waitForTimeout(250);
  assert.deepEqual((await page.evaluate(() => window.p9.server())).noKey, ['password-host']);
  await assert.rejects(stat(path.join(s.profile, 'ssh', 'p9_ed25519')), 'no key made');
  await assert.rejects(stat(s.keys), 'nothing added to the remote');
  await rm(s.master, { force: true });
  await reconnect(page);
  await typePassword(page);
  await connected(page);
  await page.waitForTimeout(6000); // more than one status poll
  assert.equal(await page.locator('dialog#keepDlg[open]').count(), 0, 'not offered again');
  await page.click('#setBtn');
  const again = page.locator('#setDlg [data-key-again="password-host"]');
  await page.click('[data-set-page="Remote Connect"]');
  await again.waitFor({ timeout: 10000 });
  await shot(page, 'ssh-key-settings-dark', page.locator('#setRemote'));
  await again.click();
  for (const end = Date.now() + 10000; Date.now() < end && (await page.evaluate(() => window.p9.server())).noKey?.length;) await page.waitForTimeout(250);
  assert.deepEqual((await page.evaluate(() => window.p9.server())).noKey, []);
  await page.locator('#setDlg [data-key-again]').waitFor({ state: 'detached', timeout: 5000 });
  await page.locator('#setRemote', { hasText: 'P9 offers its key at your next password login' }).waitFor({ timeout: 5000 });
});

// U6 gap b: Esc on the window is a no, the same as unticking: nothing made or added, remembered, not offered again.
test('Key checkbox, Esc: the same as unticked, nothing is made or added and the next password login offers nothing', { skip, timeout: 120000 }, async (t) => {
  const local = await daemon(t), remote = await daemon(t), s = await stage(remote);
  await writeFile(path.join(s.profile, 'p9-server.json'), JSON.stringify({ host: 'password-host', remotes: ['password-host'] }));
  const page = await launch(t, s, local);
  await typePassword(page);
  await keyWindow(page);
  await page.keyboard.press('Escape');
  await page.locator('dialog#keepDlg').waitFor({ state: 'hidden', timeout: 5000 });
  for (const end = Date.now() + 10000; Date.now() < end && !(await page.evaluate(() => window.p9.server())).noKey?.length;) await page.waitForTimeout(250);
  assert.deepEqual((await page.evaluate(() => window.p9.server())).noKey, ['password-host'], 'the no is remembered');
  await assert.rejects(stat(path.join(s.profile, 'ssh', 'p9_ed25519')), 'no key made');
  await assert.rejects(stat(s.keys), 'nothing added to the remote');
  await rm(s.master, { force: true });
  await reconnect(page);
  await typePassword(page);
  await connected(page);
  await page.waitForTimeout(6000); // more than one status poll
  assert.equal(await page.locator('dialog#keepDlg[open]').count(), 0, 'not offered again');
});

// U6 gap c: this computer cannot make the key (ssh-keygen fails). The status bar says so in plain words, nothing is added.
test('Key checkbox ticked but the key cannot be made: the status bar says so, nothing reaches the remote', { skip, timeout: 120000 }, async (t) => {
  const local = await daemon(t), remote = await daemon(t), s = await stage(remote);
  await writeFile(path.join(s.directory, 'ssh-keygen'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
  await writeFile(path.join(s.profile, 'p9-server.json'), JSON.stringify({ host: 'password-host' }));
  const page = await launch(t, s, local);
  await typePassword(page);
  await keyWindow(page);
  await page.check('#keepKey');
  await page.click('#keepDone');
  await page.locator('dialog#keepDlg').waitFor({ state: 'hidden', timeout: 5000 });
  const said = 'This computer could not make the key, so P9 asks for your password on password-host next time';
  await page.locator('#keepNote:not([hidden]) #keepText', { hasText: said }).waitFor({ timeout: 15000 });
  assert.equal(await page.locator('#keepBtn').isVisible(), false, 'nothing to press');
  await both(page, 'u6-key-not-made', page.locator('.statusbar'));
  await assert.rejects(stat(path.join(s.profile, 'ssh', 'p9_ed25519.pub')), 'no key');
  await assert.rejects(stat(s.keys), 'nothing added to the remote');
});

test('A dropped connection to a password-only remote says it dropped and asks for the password again', { skip, timeout: 120000 }, async (t) => {
  const local = await daemon(t), remote = await daemon(t), s = await stage(remote);
  await writeFile(path.join(s.profile, 'p9-server.json'), JSON.stringify({ host: 'password-host', noKey: ['password-host'] }));
  const page = await launch(t, s, local);
  await typePassword(page);
  await connected(page);
  await page.waitForTimeout(6000); // the window has shown the remote (a status poll after connecting)
  const tunnel = (await s.calls()).filter((c) => c.argv.includes('-L')).pop();
  await rm(s.master, { force: true });
  process.kill(tunnel.pid);
  await page.locator('dialog#sshDlg[open]').waitFor({ timeout: 30000 });
  assert.equal(await page.locator('#sshP').textContent(), 'The connection to password-host dropped. No ssh key works for password-host, so ssh needs your password to connect again.');
  assert.equal(await page.locator('#connT').textContent(), 'Reconnecting to password-host');
  assert.match(await page.locator('#connWhy').textContent(), /dropped\. No ssh key works there/);
  await both(page, 'ssh-reconnect', page);
  await page.fill('#sshPw', PASSWORD);
  await page.click('#sshOk');
  await connected(page);
  await page.locator('dialog#connecting').waitFor({ state: 'hidden', timeout: 15000 });
});

test('A changed host key: P9 says so and will not connect, offers no password window and no yes, and names the known_hosts line', { skip, timeout: 90000 }, async (t) => {
  const local = await daemon(t), remote = await daemon(t), s = await stage(remote);
  await writeFile(path.join(s.profile, 'p9-server.json'), JSON.stringify({ host: 'changed-host', remotes: ['changed-host'] }));
  const page = await launch(t, s, local);
  const why = page.locator('#connWhy', { hasText: 'host key' });
  await why.waitFor({ timeout: 30000 });
  await page.waitForTimeout(8000); // more than one status poll and the first timed retry would have been
  const text = await why.textContent();
  assert.match(text, /changed-host/);
  assert.equal(await page.locator('#connT').textContent(), 'Not connecting to changed-host');
  assert.match(text, /will not connect/);
  assert.match(text, /\/tmp\/fake-home\/\.ssh\/known_hosts line 7/);
  assert.match(text, /ssh-keygen -R changed-host/);
  assert.equal(await page.locator('dialog#sshDlg[open]').count(), 0, 'no password window');
  const calls = await s.calls();
  assert.equal(calls.filter((c) => 'askpass' in c).length, 0, 'ssh never asked');
  assert.ok(!calls.some((c) => c.argv.includes('BatchMode=no')), 'no password login was started');
  assert.equal(calls.filter((c) => c.argv.at(-1)?.includes('desktop.json')).length, 1, 'no timed retry');
  assert.equal(await page.locator('#connRetry').isVisible(), true, 'Try again is the way back');
  await both(page, 'ssh-host-key-changed', page.locator('#connWhy').locator('xpath=ancestor::dialog[1]'));
});

// H2 (SECURITY.md "Server mode ssh passwords"): Windows' OpenSSH has no control master, so P9 holds the password in memory
// for the window session and gives it to each later ssh call through a fresh askpass. P9_SSH_NO_MASTER=1 takes that path here.
test('sshFailure: a refused key asks for the password, on Windows too; a changed host key never does', { timeout: 10000 }, async () => {
  const { sshFailure } = await import('../apps/desktop/remote.mjs');
  assert.equal(sshFailure('tester@password-host: Permission denied (publickey,password).\n').message, 'ssh-login-needed');
  assert.equal(sshFailure('Received disconnect from 192.0.2.1 port 22:2: Too many authentication failures\nNo more authentication methods to try.\n').message, 'ssh-login-needed');
  assert.equal(sshFailure('ssh: connect to host password-host port 22: Connection refused\n').message, 'server-unreachable');
  const changed = sshFailure('@    WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED!     @\nOffending ED25519 key in C:\\Users\\tester\\.ssh\\known_hosts:4\nHost key verification failed.\n');
  assert.equal(changed.message, 'ssh-host-key-changed');
  assert.deepEqual(changed.knownHosts, { file: 'C:\\Users\\tester\\.ssh\\known_hosts', line: 4 });
});

// What Linux can check of the Windows helper: the .cmd text. cmd reads %name% as a variable even in quotes.
test('Windows askpass helper: a percent sign in the app path or TEMP is doubled for cmd', { timeout: 10000 }, async () => {
  const { askpassCmd } = await import('../apps/desktop/remote.mjs');
  assert.equal(askpassCmd('C:\\Users\\a%b%\\P9\\P9.exe', 'C:\\Users\\a%b%\\AppData\\Local\\Temp\\p9-ssh-0\\ask-1.js', '\\\\.\\pipe\\p9-askpass-1'),
    '@set ELECTRON_RUN_AS_NODE=1\r\n@"C:\\Users\\a%%b%%\\P9\\P9.exe" "C:\\Users\\a%%b%%\\AppData\\Local\\Temp\\p9-ssh-0\\ask-1.js" "" "\\\\.\\pipe\\p9-askpass-1"\r\n');
  assert.equal(askpassCmd('C:\\P9\\P9.exe', 'C:\\T\\ask-1.js', '\\\\.\\pipe\\x'), '@set ELECTRON_RUN_AS_NODE=1\r\n@"C:\\P9\\P9.exe" "C:\\T\\ask-1.js" "" "\\\\.\\pipe\\x"\r\n');
});

// Windows 10's own ssh (7.7) predates SSH_ASKPASS_REQUIRE=force (8.4): there a refused key says a key is needed, as before H2.
test('Windows ssh older than OpenSSH 8.4 says a key is needed; 8.4 and later asks for the password', { skip, timeout: 60000 }, async (t) => {
  const { asksForce, connectServer, holdsPassword } = await import('../apps/desktop/remote.mjs');
  const { keyNeeded, REMOTE_WHY } = await import('../apps/web/src/daemon-label.mjs');
  for (const [v, asks] of [['OpenSSH_for_Windows_7.7p1, LibreSSL 2.6.5', false], ['OpenSSH_for_Windows_8.1p1, LibreSSL 3.0.2', false],
    ['OpenSSH_for_Windows_8.6p1, LibreSSL 3.4.3', true], ['OpenSSH_8.4p1 Debian-5', true], ['OpenSSH_9.6p1, OpenSSL 3.0.13', true], ['OpenSSH_10.0p2', true], ['', false]]) assert.equal(asksForce(v), asks, v);
  const was = { P9_SSH_NO_MASTER: process.env.P9_SSH_NO_MASTER, FAKE_SSH_VERSION: process.env.FAKE_SSH_VERSION };
  t.after(() => { for (const [k, v] of Object.entries(was)) if (v === undefined) delete process.env[k]; else process.env[k] = v; });
  process.env.P9_SSH_NO_MASTER = '1';
  const old = await stage({ state: path.join(os.tmpdir(), 'p9-h2-no-server') }), current = await stage({ state: path.join(os.tmpdir(), 'p9-h2-no-server') });
  process.env.FAKE_SSH_VERSION = 'OpenSSH_for_Windows_7.7p1, LibreSSL 2.6.5';
  await assert.rejects(connectServer({ host: 'password-host', ssh: old.ssh, runtime: old.local }), /ssh-key-needed/);
  process.env.FAKE_SSH_VERSION = 'OpenSSH_for_Windows_8.6p1, LibreSSL 3.4.3';
  await assert.rejects(connectServer({ host: 'password-host', ssh: current.ssh, runtime: current.local }), /ssh-login-needed/);
  assert.equal(holdsPassword('password-host'), false);
  for (const said of [keyNeeded('password-host'), REMOTE_WHY['ssh-key-needed']]) { assert.match(said, /older than OpenSSH 8\.4/); assert.doesNotMatch(said, /on Windows, P9 connects/); }
});

// Review 2 finding 10: a failed `ssh -V` (an antivirus scan on first run) says a key is needed that once, and is not
// kept, so the next connect reads the version again and asks for the password.
test('Windows: a failed ssh version read is not kept, the next connect reads it again and asks for the password', { skip, timeout: 60000 }, async (t) => {
  const { connectServer, holdsPassword } = await import('../apps/desktop/remote.mjs');
  const was = { P9_SSH_NO_MASTER: process.env.P9_SSH_NO_MASTER, FAKE_SSH_VERSION: process.env.FAKE_SSH_VERSION };
  t.after(() => { for (const [k, v] of Object.entries(was)) if (v === undefined) delete process.env[k]; else process.env[k] = v; });
  process.env.P9_SSH_NO_MASTER = '1';
  const s = await stage({ state: path.join(os.tmpdir(), 'p9-h2-no-server') });
  process.env.FAKE_SSH_VERSION = 'fail';
  await assert.rejects(connectServer({ host: 'password-host', ssh: s.ssh, runtime: s.local }), /ssh-key-needed/);
  process.env.FAKE_SSH_VERSION = 'OpenSSH_for_Windows_8.6p1, LibreSSL 3.4.3';
  await assert.rejects(connectServer({ host: 'password-host', ssh: s.ssh, runtime: s.local }), /ssh-login-needed/);
  assert.equal(holdsPassword('password-host'), false);
});

// Review 1 finding 1: only ssh's own refusal forgets the password. A login that finds no P9 keeps it, so setUp can start
// or install P9 there with it, and the retry does not ask again.
test('Windows: a login that finds no P9 there keeps the held password, and the start after it gets the password', { skip, timeout: 60000 }, async (t) => {
  const { holdPassword, holdsPassword, forgetPassword, connectServer, startServer } = await import('../apps/desktop/remote.mjs');
  const was = { P9_SSH_NO_MASTER: process.env.P9_SSH_NO_MASTER, FAKE_PASSWORD: process.env.FAKE_PASSWORD };
  t.after(() => { forgetPassword(); for (const [k, v] of Object.entries(was)) if (v === undefined) delete process.env[k]; else process.env[k] = v; });
  const s = await stage({ state: path.join(os.tmpdir(), 'p9-h2-no-server') });
  process.env.FAKE_PASSWORD = PASSWORD; process.env.P9_SSH_NO_MASTER = '1';
  holdPassword('password-host', PASSWORD);
  await assert.rejects(connectServer({ host: 'password-host', ssh: s.ssh, runtime: s.local }), /server-no-p9/);
  assert.equal(holdsPassword('password-host'), true, 'kept: ssh logged in, there is just no P9 there');
  assert.equal(await startServer('password-host', s.ssh), 'none', 'the start logged in with it (nothing to start there)');
  const asks = (await s.calls()).filter((c) => 'askpass' in c);
  assert.equal(asks.length, 2, 'the read and the start each asked once: ' + JSON.stringify(asks));
  assert.ok(asks.every((a) => a.askpass === 0 && a.leaked.length === 0), JSON.stringify(asks));
  // An abort is not ssh refusing either.
  await assert.rejects(connectServer({ host: 'password-host', ssh: s.ssh, runtime: s.local, signal: AbortSignal.abort() }));
  assert.equal(holdsPassword('password-host'), true, 'kept after an abort');
});

test('Windows: a held password is forgotten when a connect fails and when P9 quits, and is never on a command line, in the environment or a file', { skip, timeout: 60000 }, async (t) => {
  const { holdPassword, holdsPassword, forgetPassword, connectServer } = await import('../apps/desktop/remote.mjs');
  const was = { P9_SSH_NO_MASTER: process.env.P9_SSH_NO_MASTER, FAKE_PASSWORD: process.env.FAKE_PASSWORD };
  t.after(() => { forgetPassword(); for (const [k, v] of Object.entries(was)) if (v === undefined) delete process.env[k]; else process.env[k] = v; });
  const s = await stage({ state: path.join(os.tmpdir(), 'p9-h2-no-server') });
  process.env.FAKE_PASSWORD = PASSWORD;
  // Off Windows the control master carries the login: nothing is held.
  delete process.env.P9_SSH_NO_MASTER;
  holdPassword('password-host', PASSWORD);
  assert.equal(holdsPassword('password-host'), false, 'held only where there is no control master');
  process.env.P9_SSH_NO_MASTER = '1';
  // A wrong (or since changed) password: ssh asks once, the connect fails, and the password is gone.
  holdPassword('password-host', 'not it');
  assert.equal(holdsPassword('password-host'), true);
  await assert.rejects(connectServer({ host: 'password-host', ssh: s.ssh, runtime: s.local }), /ssh-login-needed/);
  assert.equal(holdsPassword('password-host'), false, 'forgotten after a failed connect');
  const asks = (await s.calls()).filter((c) => 'askpass' in c);
  assert.equal(asks.length, 1, 'one ask per call: ' + JSON.stringify(asks));
  assert.equal(asks[0].askpass, 0, 'the askpass answered from memory');
  assert.deepEqual(asks[0].leaked, [], 'in no environment variable ssh saw');
  // An unreachable host: forgotten too.
  holdPassword('unreachable-host', PASSWORD);
  await assert.rejects(connectServer({ host: 'unreachable-host', ssh: s.ssh, runtime: s.local }), /server-unreachable/);
  assert.equal(holdsPassword('unreachable-host'), false);
  // Quitting forgets every host.
  holdPassword('password-a', PASSWORD); holdPassword('password-b', PASSWORD);
  forgetPassword();
  assert.equal(holdsPassword('password-a') || holdsPassword('password-b'), false);
  const calls = await s.calls();
  assert.ok(calls.every((c) => !c.argv.some((a) => a.includes(PASSWORD) || a.includes('not it'))), 'never on a command line');
  assert.deepEqual([...await filesHolding(s.directory, PASSWORD), ...await filesHolding(s.directory, 'not it')], [], 'in no file, the ssh log included');
});

test('Windows: no ssh key, P9 asks for the password once, every later ssh call gets it from memory, and a new start asks again', { skip, timeout: 150000 }, async (t) => {
  const local = await daemon(t), remote = await daemon(t), s = await stage(remote);
  await writeFile(path.join(s.profile, 'p9-server.json'), JSON.stringify({ host: 'password-host', remotes: ['password-host'] }));
  const page = await launch(t, s, local, { P9_SSH_NO_MASTER: '1' });
  await page.locator('dialog#sshDlg[open]').waitFor({ timeout: 30000 });
  await page.fill('#sshPw', PASSWORD);
  await page.press('#sshPw', 'Enter');
  await connected(page);
  await page.waitForTimeout(3000);
  assert.equal(await page.locator('dialog#sshDlg[open]').count(), 0, 'the window asked once');
  assert.equal((await page.evaluate(() => window.p9.getStatus())).sshAsk, undefined);
  const calls = await s.calls(), asks = calls.filter((c) => 'askpass' in c);
  // The login, then the read and the tunnel: no control master to ride, so each one's askpass answered from memory.
  assert.ok(asks.length >= 3, 'each call asked: ' + JSON.stringify(asks));
  assert.ok(asks.every((a) => a.askpass === 0 && a.leaked.length === 0), JSON.stringify(asks));
  assert.ok(!calls.some((c) => c.argv.some((a) => /^Control(Master|Path|Persist)=/.test(a))), 'no control master on this path');
  assert.ok(calls.some((c) => c.argv.includes('-L') && c.argv.includes('BatchMode=no')), 'the tunnel got the held password');
  assert.ok(calls.filter((c) => c.argv.includes('BatchMode=no')).every((c) => c.argv.includes('PreferredAuthentications=password')), 'password login only, never a key passphrase');
  assert.ok(calls.every((c) => !c.argv.some((a) => a.includes(PASSWORD))), 'never on a command line');
  assert.deepEqual([...await filesHolding(s.directory, PASSWORD), ...await filesHolding(local.state, PASSWORD)], [], 'in no file or log');
  // Nothing kept it: a new start asks again.
  await page.electron.close();
  const again = await launch(t, s, local, { P9_SSH_NO_MASTER: '1' });
  await again.locator('dialog#sshDlg[open]').waitFor({ timeout: 30000 });
});

