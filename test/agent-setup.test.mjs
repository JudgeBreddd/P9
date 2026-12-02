// D7/D8 (threat model row 53): an agent's sign-in command is typed into a new P9 terminal from a fixed table and never run
// by P9; the page names only the agent and the action. Item 15: there is no install command any more (both CLIs ship with
// P9; the wizard's Install writes a launcher, setup-wizard.test.mjs). Chat Focus's "not signed in" error opens the
// wizard's agents step. Stand-in CLIs on a private PATH and a private tmux socket: nothing here installs or signs in anything,
// and no test presses Enter in a terminal.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import { chmod, mkdir, mkdtemp, readdir, readFile, realpath, rm, stat, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { _electron } from '@playwright/test';
import { daemon, http, authenticated, root } from './helpers.mjs';

const linux = process.platform === 'linux';
const fake = path.join(root, 'test/fake-acp-agent.mjs');
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const call = (instance, route, method = 'GET', body) => http({ socketPath: instance.credentials.socketPath, route, method,
  headers: { ...authenticated(instance.credentials), ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
  body: body === undefined ? undefined : JSON.stringify(body) }).then((result) => ({ status: result.status, ...JSON.parse(result.text) }));
const COMMANDS = { 'claude:login': 'claude auth login', 'codex:login': 'codex login' };

// A daemon whose PATH holds node, tmux and the given stand-in CLIs only, on its own tmux socket and TMUX_TMPDIR.
// without: a machine lacking those programs instead (item 15): every program in /usr/bin but them, plus node and tmux.
async function start(t, clis, { without } = {}) {
  const tmpdir = await mkdtemp(path.join(os.tmpdir(), 'p9-tmux-')), bin = await mkdtemp(path.join(os.tmpdir(), 'p9-bin-')), socket = 'p9a-' + randomUUID().slice(0, 8);
  t.after(() => rm(bin, { recursive: true, force: true }));
  for (const name of clis) await writeFile(path.join(bin, name), '#!/bin/sh\necho stand-in "$0" "$@" ran >&2\nexit 9\n', { mode: 0o755 });
  const tmuxDir = path.dirname(execFileSync('sh', ['-c', 'command -v tmux']).toString().trim());
  let PATH = [bin, path.dirname(process.execPath), tmuxDir, '/bin'].join(':');
  if (without) {
    const programs = await mkdtemp(path.join(os.tmpdir(), 'p9-path-'));
    t.after(() => rm(programs, { recursive: true, force: true }));
    const links = [...(await readdir('/usr/bin')).map((name) => path.join('/usr/bin', name)), process.execPath, path.join(tmuxDir, 'tmux')];
    for (const file of links) if (!without.includes(path.basename(file))) await symlink(file, path.join(programs, path.basename(file))).catch(() => {});
    PATH = [bin, programs].join(':');
  }
  const env = { ...process.env, TMUX_TMPDIR: tmpdir };
  const instance = await daemon(t, undefined, false, async () => ({ args: ['--acp-override', fake, '--tmux-socket', socket], path: PATH, env: { TMUX_TMPDIR: tmpdir } }));
  t.after(() => { try { execFileSync('tmux', ['-L', socket, 'kill-server'], { env, stdio: 'ignore' }); } catch {} });
  const tmux = (...args) => execFileSync('tmux', ['-L', socket, ...args], { env }).toString();
  return { instance, tmux, PATH };
}
// The terminal's line holds the command and the shell has not run it (a run prints "stand-in ... ran" or "not found").
async function typedNotRun(tmux, terminal, command) {
  const target = '=p9-' + terminal + ':';
  let pane = '';
  for (const end = Date.now() + 10000; Date.now() < end && !(pane = tmux('capture-pane', '-p', '-J', '-t', target)).includes(command);) await wait(100);
  assert.ok(pane.includes(command), 'not typed: ' + pane);
  await wait(1000);
  pane = tmux('capture-pane', '-p', '-J', '-t', target);
  assert.ok(!/stand-in|not found|no such file|curl:/i.test(pane), 'it ran: ' + pane);
  return tmux('display-message', '-p', '-t', target, '#{pane_current_path}').trim();
}

test('D8: /setup says which agent CLIs are on PATH, in ~/.local/bin or in P9\'s bin folder', { skip: !linux, timeout: 60000 }, async (t) => {
  const { instance } = await start(t, ['claude']);
  let s = await call(instance, '/setup');
  assert.deepEqual([s.claudeCli, s.codexCli], [true, false]);
  // Claude's installer puts it in ~/.local/bin, often not on a service's PATH yet.
  await mkdir(path.join(instance.directory, '.local', 'bin'), { recursive: true });
  await writeFile(path.join(instance.directory, '.local', 'bin', 'codex'), '#!/bin/sh\n', { mode: 0o755 });
  s = await call(instance, '/setup');
  assert.deepEqual([s.claudeCli, s.codexCli], [true, true]);
  // A folder by that name is not a program.
  await rm(path.join(instance.directory, '.local', 'bin', 'codex'));
  await mkdir(path.join(instance.directory, '.local', 'bin', 'codex'));
  assert.equal((await call(instance, '/setup')).codexCli, false);
  // Item 15: the launcher the wizard's Install writes counts.
  await mkdir(path.join(instance.directory, '.local', 'share', 'p9', 'bin'), { recursive: true });
  await writeFile(path.join(instance.directory, '.local', 'share', 'p9', 'bin', 'codex'), '#!/bin/sh\n', { mode: 0o755 });
  assert.equal((await call(instance, '/setup')).codexCli, true);
});

test('D7/D8: /setup/agent-terminal types only the table\'s command into a new terminal in the workspace, never runs it', { skip: !linux, timeout: 60000 }, async (t) => {
  const { instance, tmux } = await start(t, ['claude', 'codex']);
  for (const body of [{}, { agent: 'claude' }, { agent: 'x', action: 'login' }, { agent: 'claude', action: 'run' }, { agent: ['claude'], action: 'login' },
    { agent: 'claude', action: ['login'] }, { agent: 'claude', action: 'toString' }, { agent: 'constructor', action: 'login' }, { agent: '__proto__', action: 'login' },
    { agent: 'claude', action: 'login', command: 'id' }, { agent: 'claude', action: 'login', cwd: '/' },
    // Item 15: the old official install commands are gone from the table.
    { agent: 'claude', action: 'install' }, { agent: 'codex', action: 'install' }]) {
    const r = await call(instance, '/setup/agent-terminal', 'POST', body);
    assert.deepEqual([r.status, r.error], [400, 'request-refused'], JSON.stringify(body));
  }
  assert.deepEqual((await call(instance, '/terminals')).terminals, [], 'nothing opened for a refused request');
  const workspace = await realpath(instance.workspace);
  for (const [key, command] of Object.entries(COMMANDS)) {
    const [agent, action] = key.split(':');
    const r = await call(instance, '/setup/agent-terminal', 'POST', { agent, action });
    assert.equal(r.status, 201, key);
    assert.equal(r.command, command);
    assert.match(r.terminal, /^[0-9a-f-]{36}$/);
    assert.equal(await realpath(await typedNotRun(tmux, r.terminal, command)), workspace, key + ' opens in the workspace');
  }
  assert.equal((await call(instance, '/terminals')).terminals.filter((x) => x.state === 'running').length, 2);
  console.log('PASS D7/D8 route: 13 bad bodies refused, install among them; the two sign-in commands typed, not run, in the workspace');
});

// The desktop: a chat that is not signed in offers Sign in, which opens the wizard at the agents step (by name: item 15
// put the pick step before it). Claude's CLI is not on PATH and Claude was never picked, yet the step shows Claude, the
// chat's own agent, with the browser sign-in (the CLI P9 ships); Codex's CLI is there, signed out (Sign in in a terminal).
// No row offers an install command. The terminal button closes the wizard and shows the dock on the typed command, not run.
test('D7/D8: Chat Focus "Sign in" opens the agents step with the chat\'s agent; Sign in in a terminal opens the dock on the typed command', { skip: !linux, timeout: 60000 }, async (t) => {
  const deadline = Date.now() + 55000, left = () => Math.max(1000, deadline - Date.now());
  const { instance, tmux } = await start(t, ['codex']);
  const id = (await call(instance, '/chat', 'POST', { provider: 'claude' })).conversation;
  assert.equal((await call(instance, '/chat/' + id + '/prompt', 'POST', { text: 'auth-required' })).status, 202);
  const home = await mkdtemp(path.join(os.tmpdir(), 'p9-d7-'));
  t.after(() => rm(home, { recursive: true }));
  const env = { ...process.env, HOME: home }; delete env.ELECTRON_RUN_AS_NODE;
  const app = await _electron.launch({ args: [path.join(root, 'apps/desktop/start.cjs'), '--state', instance.state, '--user-data-dir=' + path.join(home, 'profile')], env, chromiumSandbox: true, timeout: 20000 });
  const proc = app.process();
  t.after(async () => { await Promise.race([app.close(), wait(15000)]); proc.kill(); });
  const page = await app.firstWindow();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const shot = async (name, what = page) => { await page.waitForTimeout(400); const png = await what.screenshot({ type: 'png' }); if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT ' + name + ' ' + png.toString('base64')); };

  // The page may name an agent and an action only: anything else is refused before the daemon.
  for (const body of [{ agent: 'claude', action: 'login', command: 'id' }, { agent: 'claude', action: 'rm' }, { agent: 'x', action: 'login' }]) {
    assert.deepEqual(await page.evaluate((b) => window.p9.chat('agentTerminal', b), body), { status: 400, body: { error: 'request-refused' } }, JSON.stringify(body));
  }

  await page.locator('#nav .row[data-chat="' + id + '"]').click({ timeout: left() });
  const pane = page.locator('.pane[data-id="' + id + '"]');
  const signIn = pane.locator('[data-signin]');
  await signIn.waitFor({ timeout: left() });
  assert.match(await signIn.locator('xpath=..').innerText(), /^Claude Code is not signed in on this computer\./);
  await shot('d7-chat-not-signed-in');
  await signIn.click();
  await page.waitForFunction(() => document.querySelector('#welDlg').open && document.querySelector('#welT').textContent === 'Sign in to an agent', null, { timeout: left() });
  const body = page.locator('#welBody');
  assert.match(await body.innerText(), /Claude[\s\S]*Not signed in[\s\S]*Codex/);
  assert.equal(await body.locator('[data-act="start:claude"]').innerText(), 'Sign in', 'browser sign-in, with the CLI P9 ships');
  assert.equal(await body.locator('[data-act="term:claude:login"]').count(), 0, 'no terminal sign-in without the CLI on PATH');
  assert.equal(await body.locator('[data-act$=":install"]').count(), 0, 'no install command (item 15)');
  assert.doesNotMatch(await body.innerText(), /official install|claude\.ai\/install|npm install/);
  assert.equal(await body.locator('[data-act="term:codex:login"]').innerText(), 'Sign in in a terminal');
  await shot('d7-d8-wizard-agents', page.locator('#welDlg'));

  // Sign in in a terminal (Codex): codex login typed into a new terminal, not run.
  await body.locator('[data-act="term:codex:login"]').click();
  await page.waitForFunction(() => !document.querySelector('#welDlg').open, null, { timeout: left() });
  let fresh;
  for (const end = Date.now() + 10000; Date.now() < end && !fresh; await wait(100)) {
    fresh = (await call(instance, '/terminals')).terminals.find((x) => x.state === 'running');
  }
  await typedNotRun(tmux, fresh.id, COMMANDS['codex:login']);
  await page.locator('#dock:not([hidden])', { hasText: 'codex login' }).waitFor({ timeout: left() });
  await shot('d7-sign-in-in-terminal');
  assert.deepEqual(errors, []);
  console.log('PASS D7/D8 desktop: Sign in on the chat error opens the agents step with Claude on it; no install command; Sign in in a terminal types codex login, not run');
});

// Item 15: the wizard's Install for the agents picked writes a launcher in P9's bin folder for the CLI P9 ships (no
// download, no admin password); the page sends two booleans and nothing else.
test('Item 15: /setup/agents writes a launcher for each agent picked, pointing at the CLI P9 ships; no other body is accepted', { skip: !linux, timeout: 60000 }, async (t) => {
  const { instance } = await start(t, []);
  const bin = path.join(instance.directory, '.local', 'share', 'p9', 'bin');
  for (const body of [{}, { claude: true, codex: false, x: 1 }, { claude: true, agy: 'no' }, { claude: 'yes', codex: false }, { claude: false, codex: false }, [], ['claude'],
    { claude: true, codex: false, path: '/tmp/x' }, { claude: 1, codex: 0 }]) {
    const r = await call(instance, '/setup/agents', 'POST', body);
    assert.deepEqual([r.status, r.error], [400, 'request-refused'], JSON.stringify(body));
  }
  assert.deepEqual(await readdir(bin).catch(() => []), [], 'nothing written for a refused body');
  let s = await call(instance, '/setup');
  assert.deepEqual([s.claudeCli, s.codexCli, s.dependencies.filter((x) => x.id === 'claude' || x.id === 'codex').map((x) => [x.id, x.ok, x.admin])],
    [false, false, [['claude', false, false], ['codex', false, false]]]);

  // Review 670 #3: an older desktop's wizard names only claude and codex; an agent left out is false.
  const r = await call(instance, '/setup/agents', 'POST', { claude: false, codex: true });
  assert.deepEqual([r.status, r.installed], [200, ['codex']]);
  assert.deepEqual(await readdir(bin), ['codex']);
  assert.equal((await stat(bin)).mode & 0o077, 0, 'the bin folder is the owner\'s only');
  const mode = (await stat(path.join(bin, 'codex'))).mode;
  assert.ok((mode & 0o100) && !(mode & 0o022), 'the launcher runs for its owner, and only its owner can change it (the umask decides the rest): ' + mode.toString(8));
  const text = await readFile(path.join(bin, 'codex'), 'utf8');
  // Two absolute paths, node and the Codex CLI the adapter ships, and nothing from the request.
  assert.match(text, /^#!\/bin\/sh\n# Written by P9 \(item 15\)[^\n]*\nexec '\/[^'\n]+' '\/[^'\n]+\/@openai\/codex\/bin\/codex\.js' "\$@"\n$/);
  s = await call(instance, '/setup');
  assert.deepEqual([s.claudeCli, s.codexCli], [false, true]);
  // The launcher runs P9's own Codex, not the adapter (codex-acp answers --version with its own name).
  const version = execFileSync(path.join(bin, 'codex'), ['--version'], { timeout: 20000, env: { ...process.env, PATH: '/usr/bin:/bin' } }).toString();
  assert.match(version, /^codex-cli \d+\.\d+\.\d+/);

  const both = await call(instance, '/setup/agents', 'POST', { claude: true, codex: true, agy: false });
  assert.deepEqual([both.status, both.installed, await readdir(bin)], [200, ['claude', 'codex'], ['claude', 'codex']]);
  assert.equal((await call(instance, '/setup')).claudeCli, true);
  console.log('PASS item 15 agents: 9 bad bodies refused; Install writes owner-only launchers in an owner-only folder for the agents picked; the Codex one runs P9\'s copy: ' + version.trim());
});

// Item 15 (threat model row 61): a system package P9 cannot carry. The command comes from deps.mjs's table for a
// dependency that is missing now, and is typed into a new P9 terminal, never run: the owner presses Enter and sudo asks there.
test('Item 15 (threat model row 61): /setup/admin-terminal types the table\'s command for a missing system package, never runs it', { skip: !linux, timeout: 60000 }, async (t) => {
  const { instance, tmux } = await start(t, [], { without: ['ssh'] });
  const s = await call(instance, '/setup');
  const by = Object.fromEntries(s.dependencies.map((x) => [x.id, x]));
  assert.deepEqual([by.ssh.ok, by.ssh.admin, by.tmux.ok, by.tmux.admin, by.tmux.command], [false, true, true, false, null]);
  assert.match(by.ssh.why, /SSH/);
  assert.equal(by.sandbox, undefined, 'a window that opened has its sandbox: the wizard never asks for it');
  assert.match(by.ssh.command, /^sudo .*\bopenssh/, 'the package manager\'s command for the SSH client');
  for (const body of [{}, { id: ['ssh'] }, { id: 'ssh', command: 'id' }, { id: 'ssh', cwd: '/' }, [], { name: 'ssh' }]) {
    const r = await call(instance, '/setup/admin-terminal', 'POST', body);
    assert.deepEqual([r.status, r.error], [400, 'request-refused'], JSON.stringify(body));
  }
  // Only a dependency that is missing now: tmux is there, the agents need no admin, the rest are not in the table.
  for (const id of ['tmux', 'claude', 'codex', 'sandbox', 'libatomic1', '__proto__', 'constructor', 'x; id']) {
    const r = await call(instance, '/setup/admin-terminal', 'POST', { id });
    assert.deepEqual([r.status, r.error], [409, 'nothing-to-install'], id);
  }
  assert.deepEqual((await call(instance, '/terminals')).terminals, [], 'nothing opened for a refused request');
  const r = await call(instance, '/setup/admin-terminal', 'POST', { id: 'ssh' });
  assert.deepEqual([r.status, r.command], [201, by.ssh.command]);
  await typedNotRun(tmux, r.terminal, by.ssh.command);
  assert.doesNotMatch(tmux('capture-pane', '-p', '-J', '-t', '=p9-' + r.terminal + ':'), /\[sudo\]|password/i, 'sudo never started');
  console.log('PASS item 15 admin route: 6 bad bodies refused, 8 ids that are not missing refused; ' + by.ssh.command + ' typed, not run');
});

// Item 15 on the desktop: the wizard asks Claude, Codex or both with the one line that says why, Install writes the picked
// one and Next reaches its sign-in; the terminal step, with the SSH client missing, is the admin screen: the reason first,
// then why it needs the password, then the command. On its own computer the desktop asks for the admin password there and
// runs that command through sudo (row 61, commit C: stub sudo and apt-get here); the daemon's route still only types it.
test('Item 15: wizard asks Claude, Codex or both with its why line, installs the pick, reaches sign-in; the admin screen gives the reason first', { skip: !linux, timeout: 60000 }, async (t) => {
  const deadline = Date.now() + 55000, left = () => Math.max(1000, deadline - Date.now());
  const { instance, tmux, PATH } = await start(t, [], { without: ['ssh'] });
  const home = await mkdtemp(path.join(os.tmpdir(), 'p9-c13-'));
  t.after(() => rm(home, { recursive: true }));
  // sudo: records its arguments, reads the password line, validates for -v, else runs what follows --. apt-get: records.
  const stubs = path.join(home, 'stubs'), sudoLog = path.join(home, 'sudo.txt'), aptLog = path.join(home, 'apt.txt'), PASS = "it's p@ss $x";
  await mkdir(stubs);
  await writeFile(path.join(stubs, 'sudo'), '#!/bin/sh\nfor a; do printf "%s\\n" "$a"; done >> "' + sudoLog + '"; echo --- >> "' + sudoLog + '"\nIFS= read -r pw || true\n'
    + '[ "$pw" = "$(printf "%s" ' + "'it'\\''s p@ss $x'" + ')" ] || { echo "Sorry, try again." >&2; exit 1; }\n'
    + 'while [ $# -gt 0 ] && [ "$1" != -- ]; do [ "$1" = -v ] && exit 0; shift; done\nshift; exec "$@"\n', { mode: 0o755 });
  await writeFile(path.join(stubs, 'apt-get'), '#!/bin/sh\necho "apt-get $*" >> "' + aptLog + '"; cat >> "' + aptLog + '"\n', { mode: 0o755 });
  const env = { ...process.env, HOME: home, PATH: stubs + ':' + PATH }; delete env.ELECTRON_RUN_AS_NODE;
  const app = await _electron.launch({ args: [path.join(root, 'apps/desktop/start.cjs'), '--state', instance.state, '--user-data-dir=' + path.join(home, 'profile')], env, chromiumSandbox: true, timeout: 20000 });
  const proc = app.process();
  t.after(async () => { await Promise.race([app.close(), wait(15000)]); proc.kill(); });
  const page = await app.firstWindow();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const shot = async (name, what = page) => { await page.waitForTimeout(400); const png = await what.screenshot({ type: 'png' }); if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT ' + name + ' ' + png.toString('base64')); };
  const title = () => page.locator('#welT').innerText();
  const body = page.locator('#welBody'), foot = page.locator('#welFoot');

  // The page sends two booleans or a dependency's name only: anything else is refused before the daemon.
  for (const [action, b] of [['installAgents', { claude: true, codex: false, path: '/x' }], ['installAgents', { claude: 'yes', codex: false }], ['adminTerminal', { id: 'sandbox' }],
    ['adminTerminal', { id: 'ssh', command: 'id' }], ['adminTerminal', { id: 'libatomic1' }]]) {
    assert.deepEqual(await page.evaluate(([a, x]) => window.p9.chat(a, x), [action, b]), { status: 400, body: { error: 'request-refused' } }, action + JSON.stringify(b));
  }

  // Nothing installed or signed in: the setup card opens the wizard at the first step not done, the pick.
  await page.locator('#cards [data-key="welcome"] .open').click({ timeout: left() });
  await page.waitForFunction(() => document.querySelector('#welDlg').open, null, { timeout: left() });
  for (let i = 0; i < 4 && await title() !== 'Claude, Codex, AGY or several?'; i++) await foot.locator('[data-act="next"]').click({ timeout: left() });
  assert.equal(await title(), 'Claude, Codex, AGY or several?');
  // The why line comes first, then the two agents, each with what it needs; Install waits for a pick.
  const why = 'P9\'s chats run on an agent, and you need an account with the one you pick: pick the one you already have.';
  assert.equal(await body.locator('[data-why]').innerText(), why);
  const text = await body.innerText();
  assert.ok(text.indexOf(why) === 0 && text.indexOf('Claude Code, by Anthropic.') > 0 && text.indexOf('Codex, by OpenAI.') > text.indexOf('Claude Code, by Anthropic.'), text);
  assert.equal(await foot.locator('[data-act="install"]').isDisabled(), true, 'Install waits for a pick');
  await shot('c13-pick-step', page.locator('#welDlg'));
  await body.locator('[data-act="choose:codex"]').click();
  await body.locator('[data-act="choose:claude"]').click();
  assert.match(await body.innerText(), /Continue sets up both from the copy that comes with P9: nothing is downloaded and no admin password is needed\./);
  await body.locator('[data-act="choose:codex"]').click(); // Remove
  assert.match(await body.innerText(), /Continue sets up Claude from the copy/);
  assert.equal(await body.locator('[data-act="choose:codex"]').innerText(), 'Pick');
  await shot('c13-pick-claude', page.locator('#welDlg'));
  // D16: Continue sets up the pick and goes on to sign-in, for the one picked only.
  assert.equal(await foot.locator('[data-act="install"]').innerText(), 'Continue');
  await foot.locator('[data-act="install"]').click();
  await page.waitForFunction(() => document.querySelector('#welT').textContent === 'Sign in to an agent', null, { timeout: left() });
  assert.equal(await body.locator('[data-act="start:claude"]').innerText(), 'Sign in');
  assert.equal(await body.locator('[data-act="start:codex"]').count(), 0, 'Codex was not picked');
  assert.deepEqual(await readdir(path.join(instance.directory, '.local', 'share', 'p9', 'bin')), ['claude'], 'only the pick');
  assert.equal(await body.locator('[data-act="term:claude:login"]').innerText(), 'Sign in in a terminal', 'the launcher is a CLI on PATH now');
  await shot('c13-sign-in', page.locator('#welDlg'));

  // Signed in (the credential file a sign-in leaves; the wizard looks again every 10 s), then on to the terminal step:
  // tmux is there, the SSH client is not, so it is the admin screen.
  await mkdir(path.join(instance.directory, '.claude'), { recursive: true });
  await writeFile(path.join(instance.directory, '.claude', '.credentials.json'), '{}');
  await page.waitForFunction(() => document.querySelector('#welFoot [data-act="next"]')?.disabled === false, null, { timeout: left() });
  for (let i = 0; i < 3 && await title() !== 'This needs your admin password'; i++) await foot.locator('[data-act="next"]').click({ timeout: left() });
  assert.equal(await title(), 'This needs your admin password');
  const ssh = body.locator('[data-admin="ssh"]');
  const said = await ssh.innerText(), command = await ssh.locator('[data-command]').innerText();
  const reason = said.indexOf('P9 uses it only for Remote mode and Send to remote; everything else works without it.'), password = said.indexOf('only an admin can change that, so your computer asks for your password.');
  assert.ok(said.startsWith('SSH client') && reason > 0 && password > reason && said.indexOf(command) > password, 'reason, then why the password, then the command: ' + said);
  assert.match(command, /^sudo .*\bopenssh/);
  assert.equal(await body.locator('[data-admin="tmux"]').count(), 0, 'tmux is there');
  assert.equal(await ssh.locator('[data-act="admin:ssh"]').count(), 0, 'no terminal on its own computer');
  await shot('c13-admin-screen', page.locator('#welDlg'));
  // The page names the package only; anything else is refused in main, before sudo.
  for (const args of [['sandbox', 'x'], ['libatomic1', 'x'], ['ssh', 'a\nb'], ['ssh', ''], ['ssh', 'x'.repeat(1025)], ['ssh']]) {
    assert.match(await page.evaluate((a) => window.p9.adminInstall(...a).then(() => 'ran', (e) => e.message), args), /ipc-sender-refused/, JSON.stringify(args));
  }
  const aptRan = () => readFile(aptLog, 'utf8').catch(() => '');
  await ssh.locator('[data-admin-pw="ssh"]').fill('not it');
  await ssh.locator('[data-act="pw:ssh"]').click();
  await body.locator('[data-admin="ssh"] .wiz-fail', { hasText: 'That password did not work.' }).waitFor({ timeout: left() });
  assert.equal(await aptRan(), '', 'nothing ran as admin');
  assert.equal(await body.locator('[data-admin="ssh"] .wiz-fail [data-act="retry"]').count(), 0, 'a wrong password is fixed by Install, not Retry');
  await body.locator('[data-admin-pw="ssh"]').fill(PASS);
  await shot('c34-admin-password-event-horizon-prime', page.locator('#welDlg'));
  await page.evaluate(() => { document.getElementById('themeBtn').click(); document.querySelector('[data-theme-pick="daylight"]').click(); });
  await shot('c34-admin-password-daylight', page.locator('#welDlg'));
  await body.locator('[data-act="pw:ssh"]').click();
  for (const end = Date.now() + 10000; Date.now() < end && !(await aptRan()); ) await wait(100);
  const calls = (await readFile(sudoLog, 'utf8')).split('---\n').filter((c) => c.includes('p9-admin\n'));
  assert.equal(calls.at(-1).trimEnd().split('\n').at(-1), command.replace(/(^|; |&& |\| )sudo /g, '$1'), 'sudo ran the command shown, less its sudo');
  assert.ok(!(await aptRan()).includes('p@ss'), 'the admin command read nothing of the password');
  assert.equal(await body.locator('[data-admin-pw="ssh"]').inputValue(), '', 'the field is emptied');
  for (const name of await readdir(home)) if (!(await stat(path.join(home, name))).isDirectory()) assert.ok(!(await readFile(path.join(home, name), 'utf8')).includes('p@ss'), name);
  // Remote mode keeps the daemon's route: the command typed into a new terminal, never run.
  assert.equal((await page.evaluate(() => window.p9.chat('adminTerminal', { id: 'ssh' }))).status, 201);
  let made;
  for (const end = Date.now() + 10000; Date.now() < end && !made; await wait(100)) made = (await call(instance, '/terminals')).terminals.find((x) => x.state === 'running');
  await typedNotRun(tmux, made.id, command);
  assert.deepEqual(errors, []);
  console.log('PASS item 15 desktop: why line first, Install waits for a pick, Install writes Claude only, Next reaches its sign-in; admin screen: reason, why the password, command; the password runs it, the route types it');
});

// Row 61 on a remote: the terminal step in remote mode has no terminal or Copy button; Install with admin password opens
// the admin window (row I2) with the command the remote computed, and only the password goes back. main's own handlers
// refuse first (no remote connected here); then main's status, server and deps handlers are stand-ins for a remote.
test('Row 61 on a remote: tmux or ssh missing there opens the admin password window, never a terminal', { skip: !linux, timeout: 90000 }, async (t) => {
  const deadline = Date.now() + 85000, left = () => Math.max(1000, deadline - Date.now());
  // tmux is missing too: signed in, with a writable workspace, the terminal row is the one check the Set up card counts
  // that fails. Since fa58abe a fresh install's Mission files count as done, so with tmux there no card showed at all.
  const { instance, PATH } = await start(t, ['claude'], { without: ['ssh', 'tmux'] });
  await mkdir(path.join(instance.directory, '.claude'), { recursive: true });
  await writeFile(path.join(instance.directory, '.claude', '.credentials.json'), '{}');
  const home = await mkdtemp(path.join(os.tmpdir(), 'p9-c36-'));
  t.after(() => rm(home, { recursive: true }));
  const env = { ...process.env, HOME: home, PATH }; delete env.ELECTRON_RUN_AS_NODE;
  const app = await _electron.launch({ args: [path.join(root, 'apps/desktop/start.cjs'), '--state', instance.state, '--user-data-dir=' + path.join(home, 'profile')], env, chromiumSandbox: true, timeout: 20000 });
  const proc = app.process();
  t.after(async () => { await Promise.race([app.close(), wait(15000)]); proc.kill(); });
  const page = await app.firstWindow();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const shot = async (name, what) => { await page.waitForTimeout(400); const png = await what.screenshot({ type: 'png' }); if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT ' + name + ' ' + png.toString('base64')); };
  assert.deepEqual(await page.evaluate(() => window.p9.remoteDepsCheck()), { error: 'not-connected' });
  assert.deepEqual(await page.evaluate(() => window.p9.remoteDeps('pw')), { error: 'remote-deps-refused' });
  assert.match(await page.evaluate(() => window.p9.remoteDeps('a\nb').then(() => 'passed', (e) => e.message)), /ipc-sender-refused/);
  const COMMAND = 'apt-get install -y openssh-client';
  await app.evaluate(({ ipcMain }, command) => {
    const calls = globalThis.depsCalls = [];
    for (const name of ['p9:get-status', 'p9:server', 'p9:remote-deps-check', 'p9:remote-deps']) ipcMain.removeHandler(name);
    ipcMain.handle('p9:get-status', () => ({ status: 'ok', mode: 'server', host: 'test-remote' }));
    ipcMain.handle('p9:server', (e, ...a) => a.length ? { error: 'refused' } : { host: 'test-remote', last: 'test-remote', remotes: ['test-remote'], keep: {} });
    ipcMain.handle('p9:remote-deps-check', (e, ...a) => { calls.push(['check', a.length]); return { command }; });
    ipcMain.handle('p9:remote-deps', (e, ...a) => { calls.push(['install', a.length, a[0] === 'right p@ss']); return a[0] === 'right p@ss' ? { ok: true } : { error: 'wrong-password' }; });
  }, COMMAND);
  await page.reload();
  await page.locator('#cards [data-key="welcome"] .open').click({ timeout: left() });
  await page.waitForFunction(() => document.querySelector('#welDlg').open, null, { timeout: left() });
  const title = () => page.locator('#welT').innerText(), body = page.locator('#welBody'), foot = page.locator('#welFoot');
  for (let i = 0; i < 6 && await title() !== 'This needs your admin password'; i++) await foot.locator('[data-act="next"]').click({ timeout: left() });
  assert.equal(await title(), 'This needs your admin password');
  assert.equal(await body.locator('[data-act^="admin:"], [data-act^="copy:"], [data-admin-pw]').count(), 0, 'no terminal, Copy or local password field');
  assert.doesNotMatch(await body.innerText(), /Run in a terminal|your own terminal/);
  await shot('c36-remote-deps-step', page.locator('#welDlg'));
  await body.locator('[data-act="rdeps"]').click({ timeout: left() });
  await page.waitForFunction(() => document.querySelector('#adminDlg').open, null, { timeout: left() });
  assert.equal(await page.locator('#adminCmd').innerText(), COMMAND, 'the command the remote computed');
  assert.match(await page.locator('#adminT').innerText(), /test-remote/);
  await page.locator('#adminPw').fill('not it');
  await page.locator('#adminOk').click();
  await page.locator('#adminErr', { hasText: 'That password did not work.' }).waitFor({ timeout: left() });
  await page.waitForFunction(() => document.querySelector('#adminDlg').open, null, { timeout: left() });
  await page.locator('#adminPw').fill('right p@ss');
  await shot('c36-remote-deps-admin-event-horizon-prime', page.locator('#adminDlg'));
  await page.evaluate(() => { document.getElementById('themeBtn').click(); document.querySelector('[data-theme-pick="daylight"]').click(); });
  await shot('c36-remote-deps-admin-daylight', page.locator('#adminDlg'));
  await page.press('#adminPw', 'Enter'); // Enter installs; it used to press Cancel, the form's first button
  await page.waitForFunction(() => !document.querySelector('#adminDlg').open, null, { timeout: left() });
  let calls = [];
  for (const end = Date.now() + 5000; Date.now() < end && calls.length < 4; await wait(100)) calls = await app.evaluate(() => globalThis.depsCalls);
  assert.deepEqual(calls, [['check', 0], ['install', 1, false], ['check', 0], ['install', 1, true]], 'a check, then only the password, each time');
  assert.equal(await page.locator('#adminPw').inputValue(), '', 'the field is emptied');
  assert.deepEqual(errors, []);
});

// D17: a login that expired leaves its file, so /setup says signed in. The chat's "not signed in" opens the agents step
// on that agent as Sign-in expired with Sign in and the terminal row (it was "Signed in" with no button: a dead end), and
// the sign-in URL an agent prints in a P9 terminal opens on Ctrl+click through row 18's checked opener (threat model row 13).
test('D17: chat sign-in on an expired login is not a dead end; a URL in the terminal opens on Ctrl+click only, also when broken into rows', { skip: !linux, timeout: 90000 }, async (t) => {
  const deadline = Date.now() + 85000, left = () => Math.max(1000, deadline - Date.now());
  const { instance, tmux } = await start(t, ['claude']);
  await mkdir(path.join(instance.directory, '.claude'), { recursive: true });
  await writeFile(path.join(instance.directory, '.claude', '.credentials.json'), '{}');
  assert.equal((await call(instance, '/setup')).claude, true, 'the stale file reads as signed in');
  const id = (await call(instance, '/chat', 'POST', { provider: 'claude' })).conversation;
  assert.equal((await call(instance, '/chat/' + id + '/prompt', 'POST', { text: 'auth-required' })).status, 202);
  const home = await mkdtemp(path.join(os.tmpdir(), 'p9-d17-'));
  t.after(() => rm(home, { recursive: true }));
  const opened = path.join(home, 'opened.txt'), opener = path.join(home, 'open.sh');
  await writeFile(opener, '#!/bin/sh\nprintf "%s\\n" "$1" >> "' + opened + '"\n', { mode: 0o755 });
  const env = { ...process.env, HOME: home, P9_OPEN_URL: opener }; delete env.ELECTRON_RUN_AS_NODE;
  const app = await _electron.launch({ args: [path.join(root, 'apps/desktop/start.cjs'), '--state', instance.state, '--user-data-dir=' + path.join(home, 'profile')], env, chromiumSandbox: true, timeout: 20000 });
  const proc = app.process();
  t.after(async () => { await Promise.race([app.close(), wait(15000)]); proc.kill(); });
  const page = await app.firstWindow();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const shot = async (name, what = page) => { await page.waitForTimeout(400); const png = await what.screenshot({ type: 'png' }); if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT ' + name + ' ' + png.toString('base64')); };

  await page.locator('#nav .row[data-chat="' + id + '"]').click({ timeout: left() });
  await page.locator('.pane[data-id="' + id + '"] [data-signin]').click({ timeout: left() });
  await page.waitForFunction(() => document.querySelector('#welDlg').open && document.querySelector('#welT').textContent === 'Sign in to an agent', null, { timeout: left() });
  const body = page.locator('#welBody');
  await body.locator('[data-act="start:claude"]').waitFor({ timeout: left() });
  assert.match(await body.innerText(), /Claude[\s\S]*Sign-in expired/);
  assert.doesNotMatch(await body.innerText(), /Signed in/);
  assert.equal(await body.locator('[data-act="start:claude"]').innerText(), 'Sign in');
  assert.equal(await body.locator('[data-act="term:claude:login"]').innerText(), 'Sign in in a terminal');
  await shot('d17-wizard-expired', page.locator('#welDlg'));

  await body.locator('[data-act="term:claude:login"]').click();
  await page.waitForFunction(() => !document.querySelector('#welDlg').open, null, { timeout: left() });
  let fresh;
  for (const end = Date.now() + 10000; Date.now() < end && !fresh; await wait(100)) fresh = (await call(instance, '/terminals')).terminals.find((x) => x.state === 'running');
  await typedNotRun(tmux, fresh.id, 'claude auth login');
  const target = '=p9-' + fresh.id + ':';
  const cols = Number(tmux('display-message', '-p', '-t', target, '#{pane_width}').trim());
  // One URL the terminal wraps, one broken into full rows by the program (as Claude Code prints its sign-in URL).
  const soft = 'https://example.com/d17/soft?' + 'a'.repeat(cols + 20), hard = 'https://example.com/d17/hard?' + 'b'.repeat(cols + 20);
  tmux('send-keys', '-t', target, 'C-u', "clear; printf '%s\\n\\n%s\\n%s\\n' '" + soft + "' '" + hard.slice(0, cols) + "' '" + hard.slice(cols) + "'", 'Enter');
  const rows = page.locator('#termView .xterm-rows > div');
  await rows.filter({ hasText: /^b{20}/ }).waitFor({ timeout: left() });
  const read = () => readFile(opened, 'utf8').catch(() => '');
  const click = async (row, modifiers) => { const box = await row.boundingBox(); await page.mouse.move(box.x + 30, box.y + box.height / 2); await page.waitForTimeout(300); for (const key of modifiers) await page.keyboard.down(key); await page.mouse.down(); await page.mouse.up(); for (const key of modifiers) await page.keyboard.up(key); };
  await click(rows.filter({ hasText: /^https:\/\/example\.com\/d17\/soft/ }), []);
  await page.waitForTimeout(800);
  assert.equal(await read(), '', 'a plain click opens nothing');
  await click(rows.filter({ hasText: /^https:\/\/example\.com\/d17\/soft/ }), ['Control']);
  for (const end = Date.now() + 5000; Date.now() < end && !(await read()); await wait(100));
  await click(rows.filter({ hasText: /^b{20}/ }), ['Control']);
  for (const end = Date.now() + 5000; Date.now() < end && (await read()).split('\n').length < 3; await wait(100));
  assert.deepEqual((await read()).trim().split('\n'), [soft, hard], 'each whole URL, the second from a click on its second row');
  await shot('d17-terminal-link');
  // O4: the terminal resizing while the pointer rests on a link (the dock's first size landing late on a slow runner, a
  // dock drag, a window resize) must not lose the next Ctrl+click: what is under the pointer at the click opens.
  const at = await rows.filter({ hasText: /^https:\/\/example\.com\/d17\/soft/ }).boundingBox();
  const px = at.x + at.width / 2, py = at.y + at.height / 2, width = () => Number(tmux('display-message', '-p', '-t', target, '#{pane_width}').trim());
  await page.mouse.move(px, py); await page.waitForTimeout(300);
  const wide = width();
  await page.evaluate(() => { const dock = document.querySelector('#dock'); dock.style.width = dock.offsetWidth - 80 + 'px'; });
  for (const end = Date.now() + 5000; Date.now() < end && width() === wide; await wait(100));
  assert.notEqual(width(), wide, 'the terminal took the new size');
  await page.waitForTimeout(500);
  // The page shows tmux's screen after a resize (O83): narrower, tmux moves the URL's first row up into the scrollback, so
  // the pointer rests on its second row, which is the same link.
  const under = await page.evaluate((y) => [...document.querySelectorAll('#termView .xterm-rows > div')]
    .find((row) => { const box = row.getBoundingClientRect(); return y > box.top && y < box.bottom; })?.textContent.trim() ?? '', py);
  assert.ok(under && soft.includes(under), 'the pointer still rests on the link: ' + JSON.stringify(under));
  await page.keyboard.down('Control'); await page.mouse.down(); await page.mouse.up(); await page.keyboard.up('Control');
  for (const end = Date.now() + 5000; Date.now() < end && (await read()).split('\n').length < 4; await wait(100));
  assert.deepEqual((await read()).trim().split('\n'), [soft, hard, soft], 'a Ctrl+click right after a resize opens the link under the pointer');
  assert.deepEqual(errors, []);
  console.log('PASS D17: expired login shows Sign-in expired with Sign in and the terminal row; terminal URLs open on Ctrl+click only, whole');
});

// D16: step 3 always says Continue (a CLI installed under a version manager is outside the background service's PATH, so
// "installed" cannot be told); when setting up fails the reason shows and Continue without it goes on, never stuck.
test('D16: the pick step says Continue; a failed setup names why and still goes on to sign-in', { skip: !linux, timeout: 60000 }, async (t) => {
  const deadline = Date.now() + 55000, left = () => Math.max(1000, deadline - Date.now());
  const { instance } = await start(t, [], { without: ['ssh'] });
  const bin = path.join(instance.directory, '.local', 'share', 'p9', 'bin');
  const home = await mkdtemp(path.join(os.tmpdir(), 'p9-d16-'));
  t.after(() => rm(home, { recursive: true }));
  const env = { ...process.env, HOME: home }; delete env.ELECTRON_RUN_AS_NODE;
  const app = await _electron.launch({ args: [path.join(root, 'apps/desktop/start.cjs'), '--state', instance.state, '--user-data-dir=' + path.join(home, 'profile')], env, chromiumSandbox: true, timeout: 20000 });
  const proc = app.process();
  t.after(async () => { await Promise.race([app.close(), wait(15000)]); proc.kill(); });
  const page = await app.firstWindow();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const shot = async (name, what = page) => { await page.waitForTimeout(400); const png = await what.screenshot({ type: 'png' }); if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT ' + name + ' ' + png.toString('base64')); };
  const title = () => page.locator('#welT').innerText();
  const body = page.locator('#welBody'), foot = page.locator('#welFoot');
  await page.locator('#cards [data-key="welcome"] .open').click({ timeout: left() });
  await page.waitForFunction(() => document.querySelector('#welDlg')?.open, null, { timeout: left() });
  for (let i = 0; i < 4 && await title() !== 'Claude, Codex, AGY or several?'; i++) await foot.locator('[data-act="next"]').click({ timeout: left() });
  assert.equal(await title(), 'Claude, Codex, AGY or several?');
  await body.locator('[data-act="choose:claude"]').click();
  await body.locator('[data-act="choose:codex"]').click();
  assert.equal(await foot.locator('[data-act="install"]').innerText(), 'Continue');
  await mkdir(bin, { recursive: true });
  await chmod(bin, 0o500);
  t.after(() => chmod(bin, 0o700).catch(() => {}));
  await foot.locator('[data-act="install"]').click();
  await foot.locator('[data-act="install"]', { hasText: 'Continue without it' }).waitFor({ timeout: left() });
  assert.match(await body.innerText(), /P9 could not put the agent where its terminals find it\.[\s\S]*Continue without it goes on/);
  assert.equal(await title(), 'Claude, Codex, AGY or several?', 'a failure stays on the step to be read');
  await shot('d16-setup-failed', page.locator('#welDlg'));
  await foot.locator('[data-act="install"]').click();
  await page.waitForFunction(() => document.querySelector('#welT').textContent === 'Sign in to an agent', null, { timeout: left() });
  assert.equal(await body.locator('[data-act="start:claude"]').count(), 1);
  assert.equal(await body.locator('[data-act="start:codex"]').count(), 1);
  await shot('d16-on-to-sign-in', page.locator('#welDlg'));
  assert.deepEqual(errors, []);
  console.log('PASS D16: Continue on the pick step; a failed setup says why and Continue without it reaches sign-in');
});

// D8: Codex signs in with its one-time code (codex login --device-auth): the step shows the code and opens OpenAI's page
// only when asked, and says it opened only after main opened it. A codex without the flag is named, with the terminal way.
test('D8: Codex sign-in shows its one-time code, opens the page on request only, and names a codex with no code sign-in', { skip: !linux, timeout: 90000 }, async (t) => {
  const deadline = Date.now() + 85000, left = () => Math.max(1000, deadline - Date.now());
  const { instance } = await start(t, [], { without: ['ssh'] });
  const home = await mkdtemp(path.join(os.tmpdir(), 'p9-d8-')), opened = path.join(home, 'opened.txt'), browser = path.join(home, 'browser');
  t.after(() => rm(home, { recursive: true }));
  await writeFile(browser, '#!/bin/sh\nprintf "%s\\n" "$1" >> ' + opened + '\n');
  await chmod(browser, 0o755);
  const env = { ...process.env, HOME: home, P9_OPEN_URL: browser }; delete env.ELECTRON_RUN_AS_NODE;
  const app = await _electron.launch({ args: [path.join(root, 'apps/desktop/start.cjs'), '--state', instance.state, '--user-data-dir=' + path.join(home, 'profile')], env, chromiumSandbox: true, timeout: 20000 });
  const proc = app.process();
  t.after(async () => { await Promise.race([app.close(), wait(15000)]); proc.kill(); });
  const page = await app.firstWindow();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const shot = async (name, what = page) => { await page.waitForTimeout(400); const png = await what.screenshot({ type: 'png' }); if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT ' + name + ' ' + png.toString('base64')); };
  const title = () => page.locator('#welT').innerText();
  const body = page.locator('#welBody'), foot = page.locator('#welFoot');
  await page.locator('#cards [data-key="welcome"] .open').click({ timeout: left() });
  await page.waitForFunction(() => document.querySelector('#welDlg')?.open, null, { timeout: left() });
  for (let i = 0; i < 4 && await title() !== 'Claude, Codex, AGY or several?'; i++) await foot.locator('[data-act="next"]').click({ timeout: left() });
  await body.locator('[data-act="choose:codex"]').click();
  await foot.locator('[data-act="install"]').click();
  await page.waitForFunction(() => document.querySelector('#welT').textContent === 'Sign in to an agent', null, { timeout: left() });
  await body.locator('[data-act="start:codex"]').click();
  const code = body.locator('[data-device-code] code');
  await code.waitFor({ timeout: left() });
  assert.equal(await code.innerText(), 'ABCD-12345');
  assert.equal(await body.locator('[data-act="open:codex"]').innerText(), 'Open the sign-in page');
  assert.doesNotMatch(await body.innerText(), /Opened the sign-in page/, 'nothing claims a page opened before one did');
  assert.equal(await readFile(opened, 'utf8').catch(() => ''), '', 'nothing opens by itself');
  await shot('d8-codex-code', page.locator('#welDlg'));
  await body.locator('[data-act="open:codex"]').click();
  await body.getByText('Opened the sign-in page in your browser.').waitFor({ timeout: left() });
  // Main says opened once it has started the browser, not once the browser ran: the stand-in writes its line a moment later (CI run 42659942070).
  let line = '';
  for (let i = 0; i < 50 && !line; i++) { line = (await readFile(opened, 'utf8').catch(() => '')).trim(); if (!line) await wait(100); }
  assert.equal(line, 'https://auth.openai.com/codex/device');
  await body.locator('[data-act="stop:codex"]').click();
  // A later codex without the flag exits 2 naming it: the step says so and how to sign in instead.
  await writeFile(path.join(instance.workspace, 'fake-login-device'), 'unsupported');
  await body.locator('[data-act="start:codex"]').click();
  await body.getByText('This Codex has no sign-in with a code').waitFor({ timeout: left() });
  assert.match(await body.innerText(), /P9 was built with Codex 0\.171\.0/);
  assert.equal(await body.locator('[data-act="term:codex:login"]').count(), 1, 'the terminal way is offered');
  await shot('d8-codex-unsupported', page.locator('#welDlg'));
  assert.deepEqual(errors, []);
  console.log('PASS D8: the code shows, the page opens on request only, and a codex without the flag is named');
});

// D8: the flag is hidden in codex's help, so the codex P9 ships is pinned: the lockfile's version, and its login takes it.
test('D8: the codex P9 ships is 0.171.0 and its login takes --device-auth', { timeout: 30000 }, async () => {
  const lock = await readFile(path.join(root, 'pnpm-lock.yaml'), 'utf8');
  assert.deepEqual([...new Set([...lock.matchAll(/^ {2}'@openai\/codex@([0-9.]+)':/gm)].map((m) => m[1]))], ['0.171.0'], 'a new codex: check its login still has --device-auth, then move this pin');
  const pkg = createRequire(await realpath(path.join(root, 'node_modules/@agentclientprotocol/codex-acp/package.json'))).resolve('@openai/codex/package.json'); // pnpm: from the adapter's real folder
  assert.equal(JSON.parse(await readFile(pkg, 'utf8')).version, '0.171.0');
  const help = await new Promise((resolve) => execFile(process.execPath, [path.join(path.dirname(pkg), 'bin/codex.js'), 'login', '--help'], { timeout: 20000 }, (error, stdout, stderr) => resolve(stdout + stderr)));
  assert.match(help, /--device-auth/);
});

// D16: a daemon older than the app answers a route it lacks with a plain-text 404; the desktop names that as out of date
// (retrying never helps), not "not answering". A JSON reply, also a 404, passes through as it is.
test('D16: a plain-text 404 is daemon-outdated, no reply is daemon-unavailable, a JSON reply passes', { timeout: 20000 }, async (t) => {
  const { createServer } = await import('node:http');
  const { daemonRequest, failedReply } = await import('../scripts/teh.mjs');
  const state = await mkdtemp(path.join(os.tmpdir(), 'p9-d16s-')), socketPath = path.join(state, 'd.sock');
  t.after(() => rm(state, { recursive: true, force: true }));
  await writeFile(path.join(state, 'desktop.json'), JSON.stringify({ socketPath, cookie: 'c', csrf: 'x' }));
  const server = createServer((req, res) => req.url === '/json' ? res.writeHead(404, { 'content-type': 'application/json' }).end('{"error":"not-found"}') : res.writeHead(404).end('404 Not Found'));
  await new Promise((resolve) => server.listen(socketPath, resolve));
  t.after(() => server.close());
  const failed = (route) => daemonRequest(state, 'POST', route, {}).then(() => assert.fail('resolved'), failedReply);
  assert.deepEqual(await failed('/setup/agents'), { status: 404, body: { error: 'daemon-outdated' } });
  assert.deepEqual(await daemonRequest(state, 'POST', '/json', {}), { status: 404, body: { error: 'not-found' } });
  server.close();
  assert.deepEqual(await failed('/setup/agents'), { status: 503, body: { error: 'daemon-unavailable' } }, 'nothing listening: surely unsent');
  // O267 review 9: an error after the request went out may have reached the daemon, so it is unsure.
  for (const error of [new Error('timeout'), Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' }), Object.assign(new Error('dropped'), { status: 200 })])
    assert.deepEqual(failedReply(error), { status: 503, body: { error: 'daemon-unavailable', unsure: true } }, error.message);
});
