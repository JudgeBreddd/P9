// D7/D8 (threat model row 53): an agent's sign-in command is typed into a new P9 terminal from a fixed table and never run
// by P9; the page names only the agent and the action. Item 15: there is no install command in that table (the
// wizard's Continue names the official one when an agent is missing). A chat's "not signed in" error opens the /next
// wizard's agents step. Stand-in CLIs on a private PATH and a private tmux socket: nothing here installs or signs in anything,
// and no test presses Enter in a terminal.
// The old screen's wizard tests are gone: the three /next tests below cover them on a real daemon, and next-live-3.test.mjs
// covers the rest with a stand-in bridge ("the setup wizard ..." for every step and Retry, "... terminal screen ..." for the
// remote's admin screen, and Sign in on a not-signed-in error).
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, stat, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { _electron } from '@playwright/test';
import { closeApp, daemon, http, authenticated, root, versionSeen } from './helpers.mjs';

const linux = process.platform === 'linux';
const fake = path.join(root, 'test/fake-acp-agent.mjs');
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const call = (instance, route, method = 'GET', body) => http({ socketPath: instance.credentials.socketPath, route, method,
  headers: { ...authenticated(instance.credentials), ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
  body: body === undefined ? undefined : JSON.stringify(body) }).then((result) => ({ status: result.status, ...JSON.parse(result.text) }));
const COMMANDS = { 'claude:login': 'claude auth login', 'codex:login': 'codex login' };

// A daemon whose PATH holds node, tmux and the given stand-in CLIs only, on its own tmux socket and TMUX_TMPDIR.
// without: a machine lacking those programs instead (item 15): every program in /usr/bin but them, plus node and tmux.
async function start(t, clis, { without, env: more, real } = {}) { // real: the shipped adapters, not the fake agent
  const tmpdir = await mkdtemp(path.join(os.tmpdir(), 'p9-tmux-')), bin = await mkdtemp(path.join(os.tmpdir(), 'p9-bin-')), socket = 'p9a-' + randomUUID().slice(0, 8);
  t.after(() => rm(bin, { recursive: true, force: true }));
  // Each answers --version with a version above any floor (the wizard's Continue checks it), and says it ran otherwise.
  for (const name of clis) await writeFile(path.join(bin, name), '#!/bin/sh\n[ "$1" = --version ] && { echo 99.0.0; exit 0; }\necho stand-in "$0" "$@" ran >&2\nexit 9\n', { mode: 0o755 });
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
  const instance = await daemon(t, undefined, false, async () => ({ args: [...(real ? [] : ['--acp-override', fake]), '--tmux-socket', socket], path: PATH, env: { TMUX_TMPDIR: tmpdir, ...more } }));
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
  // Item 15: a program in P9's own bin folder counts (its tmux goes there).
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

// P9 ships no agent CLI. The wizard's Continue checks that each agent picked is installed on this computer and new
// enough, and names the official install or update command when it is not; the page sends booleans and nothing else.
// A stand-in that answers --version only, in ~/.local/bin (where Claude's own installer puts it).
const standIn = (instance, name, version) => mkdir(path.join(instance.directory, '.local', 'bin'), { recursive: true })
  .then(() => writeFile(path.join(instance.directory, '.local', 'bin', name), `#!/bin/sh\necho "${version}"\n`, { mode: 0o755 }));
test('O536: /setup/agents checks each agent picked is installed and new enough, naming the command that fixes it; no other body is accepted', { skip: !linux, timeout: 60000 }, async (t) => {
  const { instance } = await start(t, []);
  const bin = path.join(instance.directory, '.local', 'share', 'p9', 'bin');
  for (const body of [{}, { claude: true, codex: false, x: 1 }, { claude: true, agy: 'no' }, { claude: 'yes', codex: false }, { claude: false, codex: false }, [], ['claude'],
    { claude: true, codex: false, path: '/tmp/x' }, { claude: 1, codex: 0 }]) {
    const r = await call(instance, '/setup/agents', 'POST', body);
    assert.deepEqual([r.status, r.error], [400, 'request-refused'], JSON.stringify(body));
  }
  let s = await call(instance, '/setup');
  assert.deepEqual([s.claudeCli, s.codexCli, s.dependencies.filter((x) => x.id === 'claude' || x.id === 'codex').map((x) => [x.id, x.ok, x.admin])],
    [false, false, [['claude', false, false], ['codex', false, false]]]);

  // An older desktop asks a slim remote to fetch its agents: nothing to fetch now, and not a 404 it would show as a failure.
  const fetched = await call(instance, '/setup/agents-fetch', 'POST', { claude: true, codex: false });
  assert.deepEqual([fetched.status, fetched.fetched], [200, []]);
  // Review 670 #3: an older desktop's wizard names only claude and codex; an agent left out is false.
  let r = await call(instance, '/setup/agents', 'POST', { claude: false, codex: true });
  assert.deepEqual([r.status, r.error], [409, 'agents-not-installed']);
  assert.match(r.detail, /^Codex is not installed on this computer\. P9 runs your own copy, and does not come with one\. Install it in a terminal: curl -fsSL https:\/\/chatgpt\.com\/codex\/install\.sh \| sh /);
  await standIn(instance, 'codex', 'codex-cli 0.150.0');
  r = await call(instance, '/setup/agents', 'POST', { claude: false, codex: true });
  assert.deepEqual([r.status, r.error], [409, 'agents-not-installed']);
  assert.match(r.detail, /^Codex 0\.150\.0 is too old for P9, which needs 0\.178\.0 or newer\.$/, 'the wizard draws Update beside it, so no command and no path');
  await standIn(instance, 'codex', 'codex-cli 0.180.0');
  r = await call(instance, '/setup/agents', 'POST', { claude: false, codex: true });
  assert.deepEqual([r.status, r.installed], [200, ['codex']]);

  // Both picked, Claude missing: only Claude is named, with its official installer.
  r = await call(instance, '/setup/agents', 'POST', { claude: true, codex: true, agy: false });
  assert.deepEqual([r.status, r.detail], [409, 'Claude Code is not installed on this computer. P9 runs your own copy, and does not come with one. Install it in a terminal: curl -fsSL https://claude.ai/install.sh | bash Sign in to it once, then try again.']);
  await standIn(instance, 'claude', '2.1.357 (Claude Code)');
  r = await call(instance, '/setup/agents', 'POST', { claude: true, codex: true, agy: false });
  assert.deepEqual([r.status, r.installed], [200, ['claude', 'codex']]);
  assert.deepEqual(await readdir(bin).catch(() => []), [], 'P9 writes nothing into its bin folder');
  s = await call(instance, '/setup');
  assert.deepEqual([s.claudeCli, s.codexCli], [true, true]);
  console.log('PASS O536 agents: 9 bad bodies refused; a missing or old CLI is named with its install or update command; P9 writes no launcher');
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

// A /next window in real Electron on the given daemon, with its own HOME and a fresh profile: the wizard opens itself
// when a setup check fails, as on a first start (first: the runner's P9_FIRST_RUN=off dropped). env: more of the
// window's environment (PATH, P9_OPEN_URL).
async function nextWindow(t, instance, env = {}, first = false) {
  const home = await mkdtemp(path.join(os.tmpdir(), 'p9-wiz-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const profile = path.join(home, 'profile');
  await mkdir(profile); await versionSeen(profile);
  const all = { ...process.env, HOME: home, P9_NEXT: '1', ...env }; delete all.ELECTRON_RUN_AS_NODE; if (first) delete all.P9_FIRST_RUN;
  const app = await _electron.launch({ args: [path.join(root, 'apps/desktop/start.cjs'), '--state', instance.state, '--user-data-dir=' + profile], env: all, chromiumSandbox: true, timeout: 20000 });
  instance.beforeStop(() => closeApp(app)); // before the folder goes: hooks run in registration order
  const page = await app.firstWindow();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const shot = async (name) => { await page.waitForTimeout(400); const png = await page.screenshot({ type: 'png' }); if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT ' + name + ' ' + png.toString('base64')); };
  return { app, page, errors, shot, home, wiz: page.locator('[data-slot="setup-wizard"]') };
}
const running = async (instance) => {
  let made;
  for (const end = Date.now() + 10000; Date.now() < end && !made; await wait(100)) made = (await call(instance, '/terminals')).terminals.find((x) => x.state === 'running');
  assert.ok(made, 'a terminal was made');
  return made;
};

// D7/D8/D17: a login that expired leaves its file, so /setup says signed in while the agent says it is not. The chat's
// Sign in opens the agents step on that agent as Sign-in expired, with Sign in and the terminal row; the terminal row
// types the table's command into a new P9 terminal, never runs it; a URL the agent prints there opens on Ctrl+click
// only, whole, also when broken into rows and right after the terminal resizes (O4).
test('/next: a chat\'s Sign in opens the agents step as Sign-in expired; Sign in in a terminal types the command, and a URL there opens on Ctrl+click only', { skip: !linux, timeout: 120000 }, async (t) => {
  const { instance, tmux } = await start(t, ['claude']);
  await mkdir(path.join(instance.directory, '.claude'), { recursive: true });
  await writeFile(path.join(instance.directory, '.claude', '.credentials.json'), '{}');
  assert.equal((await call(instance, '/setup')).claude, true, 'the stale file reads as signed in');
  const id = (await call(instance, '/chat', 'POST', { provider: 'claude' })).conversation;
  assert.equal((await call(instance, '/chat/' + id + '/prompt', 'POST', { text: 'auth-required' })).status, 202);
  const opened = path.join(instance.directory, 'opened.txt'), opener = path.join(instance.directory, 'open.sh');
  await writeFile(opener, '#!/bin/sh\nprintf "%s\\n" "$1" >> "' + opened + '"\n', { mode: 0o755 });
  const { page, errors, shot, wiz } = await nextWindow(t, instance, { P9_OPEN_URL: opener });
  // The page may name an agent and an action only: anything else is refused before the daemon.
  await page.waitForFunction(() => window.p9?.chat);
  for (const body of [{ agent: 'claude', action: 'login', command: 'id' }, { agent: 'claude', action: 'rm' }, { agent: 'x', action: 'login' }]) {
    assert.deepEqual(await page.evaluate((b) => window.p9.chat('agentTerminal', b), body), { status: 400, body: { error: 'request-refused' } }, JSON.stringify(body));
  }
  const notice = page.locator('[data-slot="chat-notice"]', { hasText: 'Claude Code is not signed in on this computer.' });
  await notice.getByRole('button', { name: 'Sign in' }).click({ timeout: 30000 });
  await wiz.and(page.locator('[data-step="agents"]')).waitFor({ timeout: 15000 });
  const claude = wiz.locator('[data-agent="claude"]');
  await claude.getByText('Sign-in expired').waitFor({ timeout: 10000 }).catch(async (e) => { await shot('next-d17-debug'); console.log('WIZ ' + JSON.stringify(await wiz.innerText())); throw e; });
  assert.doesNotMatch(await claude.innerText(), /✓ Signed in/);
  await claude.getByRole('button', { name: 'Sign in to Claude' }).waitFor();
  await shot('next-d17-wizard-expired');
  await claude.getByRole('button', { name: "Run Claude's sign-in in a terminal" }).click();
  const view = page.locator('[data-slot="macro-output-view"]');
  await view.waitFor({ timeout: 10000 });
  const fresh = await running(instance);
  await typedNotRun(tmux, fresh.id, COMMANDS['claude:login']);
  const target = '=p9-' + fresh.id + ':';
  const width = () => Number(tmux('display-message', '-p', '-t', target, '#{pane_width}').trim());
  const rows = view.locator('.xterm-rows > div');
  // The typed command, read across rows: a long prompt (CI's workspace path) can wrap it mid-word. xterm spaces with U+00A0.
  const screen = async () => (await rows.allTextContents()).join('').replace(/\s+/g, ' ');
  for (const end = Date.now() + 10000; Date.now() < end && !(await screen()).includes('claude auth'); await wait(200));
  assert.ok((await screen()).includes('claude auth'), 'the terminal shows the typed command: ' + JSON.stringify(await screen()));
  const cols = width();
  // One URL the terminal wraps, one broken into full rows by the program (as Claude Code prints its sign-in URL).
  const soft = 'https://example.com/d17/soft?' + 'a'.repeat(cols + 20), hard = 'https://example.com/d17/hard?' + 'b'.repeat(cols + 20);
  tmux('send-keys', '-t', target, 'C-u', "clear; printf '%s\\n\\n%s\\n%s\\n' '" + soft + "' '" + hard.slice(0, cols) + "' '" + hard.slice(cols) + "'", 'Enter');
  await rows.filter({ hasText: /^b{20}/ }).waitFor({ timeout: 10000 });
  const read = () => readFile(opened, 'utf8').catch(() => '');
  const lines = async (n) => { for (const end = Date.now() + 5000; Date.now() < end && (await read()).split('\n').length < n + 1; await wait(100)); return (await read()).trim().split('\n'); };
  const click = async (row, ctrl) => {
    const box = await row.boundingBox(); await page.mouse.move(box.x + 30, box.y + box.height / 2); await page.waitForTimeout(300);
    if (ctrl) await page.keyboard.down('Control'); await page.mouse.down(); await page.mouse.up(); if (ctrl) await page.keyboard.up('Control');
  };
  const softRow = rows.filter({ hasText: /^https:\/\/example\.com\/d17\/soft/ });
  await click(softRow, false);
  await page.waitForTimeout(800);
  assert.equal(await read(), '', 'a plain click opens nothing');
  await click(softRow, true);
  await lines(1);
  await click(rows.filter({ hasText: /^b{20}/ }), true);
  assert.deepEqual(await lines(2), [soft, hard], 'each whole URL, the second from a click on its second row');
  await shot('next-d17-terminal-link');
  // The terminal resizing while the pointer rests on a link must not lose the next Ctrl+click.
  const at = await softRow.boundingBox(), px = at.x + at.width / 2, py = at.y + at.height / 2;
  await page.mouse.move(px, py); await page.waitForTimeout(300);
  const wide = width();
  // Narrower from the right only: the dialog's top-left and its text's rows held, so the link stays under the pointer.
  await view.evaluate((v) => {
    const r = v.getBoundingClientRect();
    Object.assign(v.style, { left: r.left + 'px', top: r.top + 'px', translate: 'none', transform: 'none', maxWidth: r.width - 80 + 'px', width: r.width - 80 + 'px' });
    for (const p of v.querySelectorAll('[data-slot="dialog-description"]')) p.style.whiteSpace = 'nowrap';
  });
  for (const end = Date.now() + 5000; Date.now() < end && width() === wide; await wait(100));
  assert.notEqual(width(), wide, 'the terminal took the new size');
  await page.waitForTimeout(500);
  const under = await page.evaluate((y) => [...document.querySelectorAll('[data-slot="macro-output-view"] .xterm-rows > div')]
    .find((row) => { const box = row.getBoundingClientRect(); return y > box.top && y < box.bottom; })?.textContent.trim() ?? '', py);
  assert.ok(under && soft.includes(under), 'the pointer still rests on the link: ' + JSON.stringify(under));
  await page.keyboard.down('Control'); await page.mouse.down(); await page.mouse.up(); await page.keyboard.up('Control');
  assert.deepEqual(await lines(3), [soft, hard, soft], 'a Ctrl+click right after a resize opens the link under the pointer');
  // Signed in there and closed, as the view says: the row no longer reads expired (the daemon's login record never changed).
  await view.getByRole('button', { name: 'Hide the terminal' }).click();
  await view.waitFor({ state: 'detached', timeout: 10000 });
  await claude.getByText('✓ Signed in').waitFor({ timeout: 10000 });
  assert.doesNotMatch(await claude.innerText(), /Sign-in expired/);
  assert.equal(await claude.getByRole('button', { name: "Run Claude's sign-in in a terminal" }).count(), 0, 'no terminal row once signed in');
  assert.deepEqual(errors, []);
});

// Item 15, D16, D8: on a computer with no agent set up, the wizard opens itself on the pick. Continue checks that the
// agents picked are installed (P9 ships none); one missing says why with its install command, and Retry checks again. Codex
// signs in with its one-time code (codex login --device-auth): the code shows, OpenAI's page opens only
// when asked, and a codex without code sign-in is named. The page sends two booleans and nothing else.
// The Updates popover's routes: each agent program's version here and the newest (a stand-in registry and release address), and Update runs
// the program's own update command, then reads the version again rather than trusting its exit code.
test('/setup/programs names each agent program with its version, the newest and its commands; Update runs its own update and reads the version again', { skip: !linux, timeout: 60000 }, async (t) => {
  const { createServer } = await import('node:http');
  let asked = 0;
  const registry = createServer((q, s) => {
    asked++;
    const agy = `/agy/linux_${process.arch === 'x64' ? 'amd64' : process.arch}.json`; // the file Antigravity's installer reads here
    const version = { '/@openai/codex/latest': '0.180.0', '/@anthropic-ai/claude-code/latest': '2.1.400', [agy]: '1.6.4' }[q.url];
    s.writeHead(version ? 200 : 404, { 'content-type': 'application/json' }).end(JSON.stringify(version ? { version } : {}));
  });
  await new Promise((r) => registry.listen(0, '127.0.0.1', r));
  t.after(() => registry.close());
  const at = `http://127.0.0.1:${registry.address().port}`;
  const { instance } = await start(t, [], { env: { P9_NPM_REGISTRY: at, P9_AGENT_RELEASES: at + '/agy', https_proxy: 'http://proxy.test:3128', NO_PROXY: '127.0.0.1' } });
  for (const body of [{}, { agent: 'gemini' }, { agent: 'constructor' }, { agent: 'codex', x: 1 }, { agent: 1 }, []]) {
    const r = await call(instance, '/setup/programs/update', 'POST', body);
    assert.deepEqual([r.status, r.error], [400, 'request-refused'], JSON.stringify(body));
  }
  // The sidebar arrow's read (?latest=0) asks for no newest version.
  let r = await call(instance, '/setup/programs?latest=0');
  assert.deepEqual([r.programs.map((p) => p.latest), asked], [[null, null, null], 0], 'npm and the release address are not asked');
  r = await call(instance, '/setup/programs');
  assert.deepEqual(r.programs.map((p) => [p.id, p.name, p.version, p.latest, p.error, p.install, p.update]), [
    ['claude', 'Claude Code', null, '2.1.400', 'not-installed', 'curl -fsSL https://claude.ai/install.sh | bash', 'claude update'],
    ['codex', 'Codex', null, '0.180.0', 'not-installed', 'curl -fsSL https://chatgpt.com/codex/install.sh | sh', 'codex update'],
    ['agy', 'Antigravity', null, '1.6.4', 'not-installed', 'curl -fsSL https://antigravity.google/cli/install.sh | bash', 'agy update']]);
  r = await call(instance, '/setup/programs/update', 'POST', { agent: 'codex' });
  assert.deepEqual([r.status, r.error], [409, 'agent-not-installed'], 'P9 installs nothing');
  assert.match(r.detail, /^Codex is not installed on this computer\./);
  // Codex's update replaces it with a newer one; Claude's says it updated and changes nothing.
  const dir = path.join(instance.directory, '.local', 'bin');
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, 'codex'), `#!/bin/sh\nif [ "$1" = update ]; then printf '#!/bin/sh\\necho "codex-cli 0.180.0"\\n' > "$0"; echo "updated via $https_proxy"; exit 0; fi\necho "codex-cli 0.170.0"\n`, { mode: 0o755 });
  await writeFile(path.join(dir, 'claude'), '#!/bin/sh\nif [ "$1" = update ]; then sleep 2; echo "Successfully updated"; exit 0; fi\necho "2.1.357 (Claude Code)"\n', { mode: 0o755 });
  await writeFile(path.join(dir, 'agy'), `#!/bin/sh\nif [ "$1" = update ]; then printf '#!/bin/sh\\necho 1.6.4\\n' > "$0"; echo "Update successful"; exit 0; fi\necho 1.5.0\n`, { mode: 0o755 });
  r = await call(instance, '/setup/programs');
  assert.deepEqual(r.programs.map((p) => [p.id, p.version, p.error]), [['claude', '2.1.357', null], ['codex', '0.170.0', 'too-old'], ['agy', '1.5.0', null]], 'Antigravity has no oldest version, so it is never too old');
  r = await call(instance, '/setup/programs/update', 'POST', { agent: 'agy' });
  assert.deepEqual([r.status, r.before, r.after, r.failed, r.output, r.program.version, r.program.latest], [200, '1.5.0', '1.6.4', false, 'Update successful', '1.6.4', '1.6.4']);
  r = await call(instance, '/setup/programs/update', 'POST', { agent: 'codex' });
  assert.deepEqual([r.status, r.before, r.after, r.failed, r.output, r.program.version, r.program.error], [200, '0.170.0', '0.180.0', false, 'updated via http://proxy.test:3128', '0.180.0', null], 'the updater gets the proxy settings');
  // One update per agent at a time: a second press while the first runs is told so.
  const both = await Promise.all([1, 2].map(() => call(instance, '/setup/programs/update', 'POST', { agent: 'claude' })));
  assert.deepEqual(both.map((x) => x.status).sort(), [200, 409]);
  assert.equal(both.find((x) => x.status === 409).error, 'update-running');
  r = both.find((x) => x.status === 200);
  assert.deepEqual([r.status, r.before, r.after, r.output, r.program.latest], [200, '2.1.357', '2.1.357', 'Successfully updated', '2.1.400'], 'an update that changed nothing says so');
  console.log('PASS programs: 6 bad bodies refused; versions, newest and commands named; an update is judged by the version read after it');
});

test('/next wizard on a real daemon: Continue checks the agents picked are installed, a missing one is named with its install command and Retry goes on, and Codex shows its code and opens its page on request', { skip: !linux, timeout: 120000 }, async (t) => {
  const { instance } = await start(t, [], { without: ['ssh'] });
  const bin = path.join(instance.directory, '.local', 'share', 'p9', 'bin');
  const opened = path.join(instance.directory, 'opened.txt'), browser = path.join(instance.directory, 'browser');
  await writeFile(browser, '#!/bin/sh\nprintf "%s\\n" "$1" >> ' + opened + '\n', { mode: 0o755 });
  const { page, errors, shot, wiz } = await nextWindow(t, instance, { P9_OPEN_URL: browser }, true);
  await page.waitForFunction(() => window.p9?.chat);
  for (const b of [{ claude: true, codex: false, path: '/x' }, { claude: 'yes', codex: false }]) {
    assert.deepEqual(await page.evaluate((x) => window.p9.chat('installAgents', x), b), { status: 400, body: { error: 'request-refused' } }, JSON.stringify(b));
  }
  await wiz.and(page.locator('[data-step="pick"]')).waitFor({ timeout: 30000 });
  assert.equal(await wiz.locator('h2').innerText(), 'Claude, Codex, AGY or several?');
  assert.match(await wiz.innerText(), /P9's chats run on an agent, and you need an account with the one you pick: pick the one you already have\./);
  await wiz.getByRole('button', { name: 'Pick Claude' }).click();
  await wiz.getByRole('button', { name: 'Pick Codex' }).click();
  // Neither installed: the reason and the commands show on the step, which stays to be read.
  await wiz.getByRole('button', { name: 'Continue', exact: true }).click();
  const failed = wiz.locator('[data-slot="wiz-fail"]').filter({ hasText: 'An agent you picked is not installed on this computer, or is too old.' });
  await failed.waitFor({ timeout: 10000 });
  assert.match(await failed.innerText(), /curl -fsSL https:\/\/claude\.ai\/install\.sh \| bash[\s\S]*curl -fsSL https:\/\/chatgpt\.com\/codex\/install\.sh \| sh/);
  assert.equal(await wiz.locator('h2').innerText(), 'Claude, Codex, AGY or several?', 'a failure stays on the step to be read');
  await shot('next-d16-setup-failed');
  // Installed now (stand-ins that answer --version), Retry and Continue go on to the two picked, and nothing else.
  await standIn(instance, 'claude', '2.1.357 (Claude Code)');
  await standIn(instance, 'codex', 'codex-cli 0.180.0');
  await failed.getByRole('button', { name: 'Retry' }).click();
  await wiz.getByRole('button', { name: 'Continue', exact: true }).click();
  await wiz.and(page.locator('[data-step="agents"]')).waitFor({ timeout: 10000 });
  assert.deepEqual(await readdir(bin).catch(() => []), [], 'P9 writes nothing into its bin folder');
  assert.deepEqual(await wiz.locator('[data-slot="wiz-agent"]').evaluateAll((n) => n.map((x) => x.dataset.agent)), ['claude', 'codex']);
  // Both are CLIs on this computer now, so each also offers its own sign-in in a terminal.
  await wiz.getByRole('button', { name: "Run Claude's sign-in in a terminal" }).waitFor({ timeout: 15000 });
  const codex = wiz.locator('[data-agent="codex"]');
  await codex.getByRole('button', { name: 'Sign in to Codex' }).click();
  await codex.locator('[data-slot="wiz-device-code"]').filter({ hasText: 'ABCD-12345' }).waitFor({ timeout: 15000 });
  assert.doesNotMatch(await codex.innerText(), /Opened the sign-in page/, 'nothing claims a page opened before one did');
  assert.equal(await readFile(opened, 'utf8').catch(() => ''), '', 'nothing opens by itself');
  await shot('next-d8-codex-code');
  await codex.getByRole('button', { name: 'Open the sign-in page' }).click();
  await codex.getByText('Opened the sign-in page in your browser.').waitFor({ timeout: 10000 });
  let line = '';
  for (let i = 0; i < 50 && !line; i++) { line = (await readFile(opened, 'utf8').catch(() => '')).trim(); if (!line) await wait(100); }
  assert.equal(line, 'https://auth.openai.com/codex/device');
  await codex.getByRole('button', { name: 'Cancel the Codex sign-in' }).click();
  // A later codex without the flag exits 2 naming it: the step says so and how to sign in instead.
  await writeFile(path.join(instance.workspace, 'fake-login-device'), 'unsupported');
  await codex.getByRole('button', { name: 'Retry the Codex sign-in' }).click();
  await codex.getByText(/This Codex has no sign-in with a code \(P9 was built with Codex 0\.172\.0/).waitFor({ timeout: 15000 });
  await codex.getByRole('button', { name: "Run Codex's sign-in in a terminal" }).waitFor();
  await shot('next-d8-codex-unsupported');
  assert.deepEqual(errors, []);
});

// Every screen that says a program is too old has the Updates popover's Update, and no terminal command: the wizard's
// Continue, a sign-in and a chat that cannot start. The shipped adapters, so the daemon's own check refuses.
test('/next: a too-old Codex has Update in the wizard, at a sign-in and in a chat that cannot start', { skip: !linux, timeout: 120000 }, async (t) => {
  const { instance } = await start(t, [], { real: true, env: { P9_NPM_REGISTRY: 'http://127.0.0.1:9' } });
  const file = path.join(instance.directory, '.local', 'bin', 'codex');
  // update: replaces it with a new enough one, or fails while the file "stuck" is there.
  const old = `#!/bin/sh\nif [ "$1" = update ]; then [ -e "$0.stuck" ] && { echo "no network"; exit 1; }; printf '#!/bin/sh\\necho "codex-cli 0.180.0"\\n' > "$0"; exit 0; fi\necho "codex-cli 0.150.0"\n`;
  await mkdir(path.dirname(file), { recursive: true });
  const reset = () => writeFile(file, old, { mode: 0o755 });
  const { page, errors, shot, wiz } = await nextWindow(t, instance, {}, true);
  const both = async (name) => { await shot(name + '-dark'); await page.evaluate(() => document.documentElement.classList.remove('dark')); await shot(name + '-light'); await page.evaluate(() => document.documentElement.classList.add('dark')); };
  const SAYS = 'Codex 0.150.0 is too old for P9, which needs 0.178.0 or newer.';
  const update = (at) => at.getByRole('button', { name: 'Update Codex', exact: true });
  await wiz.and(page.locator('[data-step="pick"]')).waitFor({ timeout: 30000 });
  await wiz.getByRole('button', { name: 'Pick Codex' }).click();
  await reset(); await writeFile(file + '.stuck', ''); // after the pick: the wizard skips that step when a program is there
  await wiz.getByRole('button', { name: 'Continue', exact: true }).click();
  const failed = wiz.locator('[data-slot="wiz-fail"]').filter({ hasText: SAYS });
  await update(failed).waitFor({ timeout: 15000 });
  assert.doesNotMatch(await failed.innerText(), /terminal|codex update/i);
  await failed.getByText('Press Update, then Retry.').waitFor();
  await both('too-old-wizard');
  // An update that fails gives the command, as the popover does, and the button stays.
  await update(failed).click();
  await failed.getByText('Codex is still 0.150.0. It said: no network In a terminal: codex update').waitFor({ timeout: 15000 });
  await update(failed).waitFor();
  await both('too-old-wizard-failed');
  await rm(file + '.stuck');
  await update(failed).click();
  await failed.getByText('Updated from 0.150.0 to 0.180.0.').waitFor({ timeout: 15000 });
  assert.equal(await update(failed).count(), 0);
  await failed.getByRole('button', { name: 'Retry' }).click();
  await wiz.getByRole('button', { name: 'Continue', exact: true }).click();
  await wiz.and(page.locator('[data-step="agents"]')).waitFor({ timeout: 10000 });
  // Too old at the sign-in.
  await reset();
  const codex = wiz.locator('[data-agent="codex"]');
  await codex.getByRole('button', { name: 'Sign in to Codex' }).click();
  await codex.getByText(SAYS).waitFor({ timeout: 15000 });
  await update(codex).waitFor({ timeout: 15000 });
  assert.doesNotMatch(await codex.locator('[data-slot="wiz-fail"]').innerText(), /terminal|codex update/i);
  await both('too-old-sign-in');
  // The chat that could not start.
  await page.keyboard.press('Escape');
  await wiz.waitFor({ state: 'hidden' });
  const id = (await call(instance, '/chat', 'POST', { provider: 'codex' })).conversation;
  const sent = await call(instance, '/chat/' + id + '/prompt', 'POST', { text: 'hello' });
  assert.equal(sent.status, 409, JSON.stringify(sent));
  await page.reload();
  const notice = page.locator('[data-slot="chat-notice"]', { hasText: SAYS });
  await update(notice).waitFor({ timeout: 15000 });
  assert.doesNotMatch(await notice.innerText(), /terminal|codex update/i);
  await both('too-old-chat');
  const arrow = page.locator('[data-slot="sidebar-footer-updates"]');
  await arrow.and(page.getByLabel('Codex needs an update')).waitFor();
  // Updated somewhere else meanwhile: the button says the version, not a failure.
  await standIn(instance, 'codex', 'codex-cli 0.180.0');
  await update(notice).click();
  await notice.getByText('Codex is 0.180.0 now.').waitFor({ timeout: 15000 });
  await page.waitForFunction(() => !/Codex/.test(document.querySelector('[data-slot="sidebar-footer-updates"]').getAttribute('aria-label') ?? ''));
  assert.equal(await update(notice).count(), 0);
  await both('too-old-chat-updated');
  assert.deepEqual(errors, []);
});

// Item 15 (threat model row 61): with tmux there and the SSH client not, the terminal step is the admin screen: the
// reason, why the password, then the command. The password runs exactly that command through sudo once and is kept
// nowhere; Run in a terminal types it into a new P9 terminal, never runs it. main refuses anything but a dependency's
// name and one password line, and the remote's handlers refuse with no remote connected (the remote's screen itself:
// next-live-3, "the setup wizard's terminal screen ... on a remote asks there").
test('/next wizard on a real daemon: the admin screen runs the shown command with the password through sudo, keeps the password nowhere, and types it into a terminal on request', { skip: !linux, timeout: 120000 }, async (t) => {
  const { instance, tmux, PATH } = await start(t, ['claude'], { without: ['ssh'] });
  await mkdir(path.join(instance.directory, '.claude'), { recursive: true });
  await writeFile(path.join(instance.directory, '.claude', '.credentials.json'), '{}');
  // sudo: records its arguments, reads the password line, validates for -v, else runs what follows --. apt-get: records.
  const stubs = path.join(instance.directory, 'stubs'), logs = await mkdtemp(path.join(os.tmpdir(), 'p9-sudo-'));
  t.after(() => rm(logs, { recursive: true, force: true }));
  const sudoLog = path.join(logs, 'sudo.txt'), aptLog = path.join(logs, 'apt.txt'), PASS = "it's p@ss $x";
  await mkdir(stubs);
  await writeFile(path.join(stubs, 'sudo'), '#!/bin/sh\nfor a; do printf "%s\\n" "$a"; done >> "' + sudoLog + '"; echo --- >> "' + sudoLog + '"\nIFS= read -r pw || true\n'
    + '[ "$pw" = "$(printf "%s" ' + "'it'\\''s p@ss $x'" + ')" ] || { echo "Sorry, try again." >&2; exit 1; }\n'
    + 'while [ $# -gt 0 ] && [ "$1" != -- ]; do [ "$1" = -v ] && exit 0; shift; done\nshift; exec "$@"\n', { mode: 0o755 });
  await writeFile(path.join(stubs, 'apt-get'), '#!/bin/sh\necho "apt-get $*" >> "' + aptLog + '"; cat >> "' + aptLog + '"\n', { mode: 0o755 });
  const { page, errors, shot, wiz, home } = await nextWindow(t, instance, { PATH: stubs + ':' + PATH });
  await page.waitForFunction(() => window.p9?.chat);
  for (const b of [{ id: 'sandbox' }, { id: 'ssh', command: 'id' }, { id: 'libatomic1' }]) {
    assert.deepEqual(await page.evaluate((x) => window.p9.chat('adminTerminal', x), b), { status: 400, body: { error: 'request-refused' } }, JSON.stringify(b));
  }
  for (const args of [['sandbox', 'x'], ['libatomic1', 'x'], ['ssh', 'a\nb'], ['ssh', ''], ['ssh', 'x'.repeat(1025)], ['ssh']]) {
    assert.match(await page.evaluate((a) => window.p9.adminInstall(...a).then(() => 'ran', (e) => e.message), args), /ipc-sender-refused/, JSON.stringify(args));
  }
  assert.deepEqual(await page.evaluate(() => window.p9.remoteDepsCheck()), { error: 'not-connected' });
  assert.deepEqual(await page.evaluate(() => window.p9.remoteDeps('pw')), { error: 'remote-deps-refused' });
  assert.match(await page.evaluate(() => window.p9.remoteDeps('a\nb').then(() => 'passed', (e) => e.message)), /ipc-sender-refused/);

  // A missing SSH client fails no setup row, so the wizard does not open itself: Settings → Setup, then on to Terminal.
  await page.getByRole('button', { name: 'Settings', exact: true }).first().click({ timeout: 30000 });
  await page.getByRole('button', { name: 'Setup', exact: true }).click();
  const atTerminal = wiz.and(page.locator('[data-step="terminal"]'));
  await wiz.waitFor({ timeout: 10000 });
  for (let i = 0; i < 6 && !(await atTerminal.count()); i++) {
    const step = await wiz.getAttribute('data-step');
    await wiz.getByRole('button', { name: /^(Set up this computer|Next|Continue)$/ }).last().click();
    await page.waitForFunction((was) => document.querySelector('[data-slot="setup-wizard"]')?.dataset.step !== was, step, { timeout: 10000 })
      .catch(async (e) => { await shot('next-c34-debug'); console.log('WIZ ' + JSON.stringify(await wiz.innerText())); throw e; });
  }
  await atTerminal.waitFor({ timeout: 10000 });
  assert.equal(await wiz.locator('h2').innerText(), 'Admin password required');
  assert.equal(await wiz.locator('[data-admin="tmux"]').count(), 0, 'tmux is there');
  const ssh = wiz.locator('[data-admin="ssh"]');
  const said = await ssh.innerText(), command = await ssh.locator('[data-slot="wiz-command"]').innerText();
  const reason = said.indexOf('P9 uses it only for Remote mode and Send to remote; everything else works without it.'), why = said.indexOf('only an admin can change that, so your computer asks for your password.');
  assert.ok(reason > 0 && why > reason && said.indexOf(command) > why, 'reason, then why the password, then the command: ' + said);
  assert.match(command, /^sudo .*\bopenssh/);
  const field = ssh.getByLabel('Admin password for your account on this computer'), install = ssh.getByRole('button', { name: /^Install / });
  const aptRan = () => readFile(aptLog, 'utf8').catch(() => '');
  await field.fill('not it');
  await install.click();
  await ssh.locator('[data-slot="wiz-fail"]').filter({ hasText: 'That password did not work.' }).waitFor({ timeout: 10000 });
  assert.equal(await aptRan(), '', 'nothing ran as admin');
  await field.fill(PASS);
  await shot('next-c34-admin-password');
  await install.click();
  for (const end = Date.now() + 10000; Date.now() < end && !(await aptRan()); ) await wait(100);
  const calls = (await readFile(sudoLog, 'utf8')).split('---\n').filter((c) => c.includes('p9-admin\n'));
  assert.equal(calls.at(-1).trimEnd().split('\n').at(-1), command.replace(/(^|; |&& |\| )sudo /g, '$1'), 'sudo ran the command shown, less its sudo');
  assert.ok(!(await aptRan()).includes('p@ss'), 'the admin command read nothing of the password');
  assert.equal(await field.inputValue(), '', 'the field is emptied');
  for (const dir of [home, instance.directory]) for (const name of await readdir(dir)) {
    if (!(await stat(path.join(dir, name))).isDirectory()) assert.ok(!(await readFile(path.join(dir, name), 'utf8')).includes('p@ss'), name);
  }
  // The daemon's route: the command typed into a new terminal, never run.
  assert.equal((await page.evaluate(() => window.p9.chat('adminTerminal', { id: 'ssh' }))).status, 201);
  await typedNotRun(tmux, (await running(instance)).id, command);
  assert.deepEqual(errors, []);
});

// D8: the flag is hidden in codex's help, so the oldest codex P9 runs is pinned: 0.178.0's login takes it (read in its binary
// before the floor moved). A new floor: check its login still has --device-auth, then move this pin.
test('D8: the oldest codex P9 runs is 0.178.0 and P9 signs in with --device-auth', async () => {
  const { CATALOG } = await import('../apps/server/agents.mjs');
  const codex = CATALOG.find((agent) => agent.id === 'codex');
  assert.equal(codex.cli.min, '0.178.0');
  assert.ok(codex.login.args.includes('--device-auth'));
});

// The codex floor is the oldest @openai/codex the installed codex-acp accepts (its ^range). CI has no old codex to run, so
// this pins the floor to that range: an adapter update that raises it fails here until agents.mjs's min moves with it.
test('D8: the codex floor is the lowest @openai/codex the installed codex-acp accepts', async () => {
  const { CLI } = await import('../apps/server/agents.mjs');
  const adapter = JSON.parse(await readFile(new URL('../node_modules/@agentclientprotocol/codex-acp/package.json', import.meta.url), 'utf8'));
  const range = adapter.dependencies?.['@openai/codex'] ?? adapter.peerDependencies?.['@openai/codex'];
  assert.match(range ?? '', /^\^\d+\.\d+\.\d+$/, `codex-acp ${adapter.version} names @openai/codex as ${range}; read its new range and move the floor`);
  assert.equal(CLI.codex.min, range.slice(1), `codex-acp ${adapter.version} needs @openai/codex ${range}`);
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
