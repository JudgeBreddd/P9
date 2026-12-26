// Item 15 (threat model row 61): deps.mjs's table. The AppArmor rule's command round-trips through the shell exactly
// (a path P9 cannot quote is refused), and scripts/deps.mjs exits 3 only when P9 cannot run without what is missing.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { chmod, mkdtemp, mkdir, readFile, realpath, rm, stat, symlink, utimes, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import os from 'node:os';
import path from 'node:path';
import { agentCli, updateCli, pathless, dependencies, placeTmux, profileText, sandboxDependency, PROFILE, TMUX_SHA256 } from '../apps/server/deps.mjs';
import { root } from './helpers.mjs';

const linux = process.platform === 'linux';
const restricted = (profile) => async (file) => {
  if (file === '/proc/sys/kernel/apparmor_restrict_unprivileged_userns') return '1\n';
  if (file === PROFILE && profile !== undefined) return profile;
  throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
};

test('Item 15 (row 61): the sandbox rule names this Electron only, and its command prints exactly that rule', { skip: !linux, timeout: 60000 }, async (t) => {
  for (const electron of ['/srv/p9/p9/node_modules/electron/dist/electron', "/opt/it's p9/my copy/node_modules/electron/dist/electron"]) {
    const missing = await sandboxDependency({ electron, read: restricted() });
    assert.deepEqual([missing.id, missing.ok, missing.admin], ['sandbox', false, true]);
    assert.match(profileText(electron), /^profile p9-electron "[^"]+" flags=\(unconfined\) \{\n {2}userns,\n\}\n$/m);
    const [printf, rest] = missing.command.split(' | ');
    assert.equal(rest, `sudo tee ${PROFILE} >/dev/null && sudo apparmor_parser -r ${PROFILE}`);
    assert.equal(execFileSync('sh', ['-c', printf]).toString(), profileText(electron), electron);
    // The rule already there, exactly: nothing to do. Another text (an older P9, or the clone moved): written again.
    const on = async () => ['brave.14', 'p9-electron.7'];
    assert.deepEqual(Object.values(await sandboxDependency({ electron, read: restricted(profileText(electron)), loaded: on })).slice(1, 3), [true, false]);
    // The file written but never loaded (apparmor_parser failed): still missing, so install.sh says so instead of passing.
    assert.equal((await sandboxDependency({ electron, read: restricted(profileText(electron)), loaded: async () => ['p9-electron-old.2'] })).ok, false);
    assert.equal((await sandboxDependency({ electron, read: restricted(profileText('/elsewhere/electron')), loaded: on })).ok, false);
    assert.equal((await sandboxDependency({ electron, read: async () => '0\n' })).command, null, 'a kernel that does not restrict userns needs no rule');
  }
  for (const electron of ['/a"b/electron', '/a\\b/electron', '/a\nb/electron', '/a\rb/electron', '/a\x00b/electron',
    '/a*b/electron', '/a?b/electron', '/a[b]/electron', '/a{b}/electron', '/a^b/electron']) {
    assert.throws(() => profileText(electron), /profile-path-refused/, JSON.stringify(electron));
  }
  // pnpm's layout: node_modules/electron is a link, and AppArmor attaches by the real path (CI run 40614561848). The rule
  // names the clone's real folder (here reached through a link, as a clone under a linked home is) and pnpm's real
  // layout, its version a glob, and it is the same before Electron is downloaded (a new install asks first) and after.
  const top = await realpath(await mkdtemp(path.join(os.tmpdir(), 'p9-pnpm-')));
  t.after(() => rm(top, { recursive: true, force: true }));
  const clone = path.join(top, 'clone'), linked = path.join(top, 'linked');
  await mkdir(path.join(clone, 'node_modules'), { recursive: true });
  await symlink(clone, linked);
  const electron = path.join(linked, 'node_modules/electron/dist/electron');
  const before = profileText(electron);
  assert.match(before, new RegExp('^profile p9-electron "' + clone + '/node_modules/\\.pnpm/electron@\\*/node_modules/electron/dist/electron" ', 'm'));
  const dist = path.join(clone, 'node_modules/.pnpm/electron@44.7.2/node_modules/electron/dist');
  await mkdir(dist, { recursive: true });
  await writeFile(path.join(dist, 'electron'), '');
  await symlink('.pnpm/electron@44.7.2/node_modules/electron', path.join(clone, 'node_modules/electron'));
  assert.equal(profileText(electron), before, 'the downloaded Electron needs no new rule');
  console.log('PASS item 15 sandbox rule: two paths round-trip through sh exactly; ten unquotable paths refused; a pnpm link names the real file');
});

test('Item 15: dependencies() gives each missing system package its reason and its manager\'s command; Windows has none', { timeout: 60000 }, async (t) => {
  const empty = await mkdtemp(path.join(os.tmpdir(), 'p9-deps-'));
  t.after(() => rm(empty, { recursive: true, force: true }));
  const manager = { name: 'apt', command: 'sudo apt-get update; sudo apt-get install -y' };
  const list = await dependencies({ platform: 'linux', env: { PATH: empty }, home: empty, manager, desktop: false });
  assert.deepEqual(list.map((x) => [x.id, x.ok, x.admin, x.command]), [['claude', false, false, null], ['codex', false, false, null], ['agy', false, false, null],
    ['tmux', false, true, 'sudo apt-get update; sudo apt-get install -y tmux'], ['ssh', false, true, 'sudo apt-get update; sudo apt-get install -y openssh-client']]);
  assert.ok(list.every((x) => x.why.length > 20), 'every item says why');
  assert.deepEqual((await dependencies({ platform: 'linux', env: { PATH: empty }, home: empty, manager: null, desktop: false })).filter((x) => x.admin).map((x) => x.command), [null, null]);
  assert.deepEqual((await dependencies({ platform: 'win32', env: { PATH: empty }, home: empty })).map((x) => x.id), ['claude', 'codex', 'agy']);
});

test('Item 15: scripts/deps.mjs exits 3 only when P9 cannot run without what is missing (install.sh tells that from a failed check)', { skip: !linux, timeout: 60000 }, async (t) => {
  const empty = await mkdtemp(path.join(os.tmpdir(), 'p9-deps-'));
  t.after(() => rm(empty, { recursive: true, force: true }));
  const run = (...args) => spawnSync(process.execPath, ['scripts/deps.mjs', '--headless', ...args], { cwd: root, env: { PATH: empty, HOME: empty } });
  const missing = run();
  assert.equal(missing.status, 3, missing.stderr.toString());
  assert.match(missing.stdout.toString(), /^- tmux: tmux is a small program, not part of P9[^\n]*\n- ssh: SSH is a separate program[^\n]*\n$/);
  const command = run('--command').stdout.toString().trim();
  assert.ok(command === '' || /^sudo .*install.* tmux .*openssh/.test(command), command);
  // Only ssh missing: P9 still runs, so the install goes on (0) after asking.
  const some = await mkdtemp(path.join(os.tmpdir(), 'p9-deps-'));
  t.after(() => rm(some, { recursive: true, force: true }));
  execFileSync('sh', ['-c', `printf '#!/bin/sh\\n' > "${some}/tmux" && chmod 755 "${some}/tmux"`]);
  const sshOnly = spawnSync(process.execPath, ['scripts/deps.mjs', '--headless'], { cwd: root, env: { PATH: some, HOME: empty } });
  assert.deepEqual([sshOnly.status, sshOnly.stdout.toString().split('\n')[0].slice(0, 6)], [0, '- ssh:']);
});

test('Item 15 (row 60): tmux comes from P9\'s pinned build with no admin password; a failed or changed download places nothing', { timeout: 60000 }, async (t) => {
  const bin = path.join(await mkdtemp(path.join(os.tmpdir(), 'p9-tmux-')), 'bin');
  t.after(() => rm(path.dirname(bin), { recursive: true, force: true }));
  const bytes = Buffer.from('a static tmux');
  const sums = { x64: createHash('sha256').update(bytes).digest('hex') };
  const urls = [];
  const serve = (body, ok = true) => async (url) => { urls.push(url); return new Response(body, { status: ok ? 200 : 404 }); };
  assert.equal(await placeTmux({ arch: 'x64', bin, sums, get: serve('a changed tmux') }), 'checksum-mismatch');
  assert.equal(await placeTmux({ arch: 'x64', bin, sums, get: serve(bytes, false) }), 'download-failed');
  assert.equal(await placeTmux({ arch: 'x64', bin, sums, get: async () => { throw new Error('offline'); } }), 'download-failed');
  assert.equal(await placeTmux({ arch: 'riscv64', bin, sums, get: serve(bytes) }), 'no-build');
  await assert.rejects(stat(path.join(bin, 'tmux')), /ENOENT/, 'nothing placed until the bytes match');
  assert.equal(await placeTmux({ arch: 'x64', bin, sums, get: serve(bytes) }), 'placed');
  assert.deepEqual([(await readFile(path.join(bin, 'tmux'))).equals(bytes), (await stat(path.join(bin, 'tmux'))).mode & 0o777], [true, 0o755]);
  assert.equal(urls[0], 'https://github.com/JudgeBreddd/P9/releases/download/deps-tmux-3.8/tmux-linux-x64');
  assert.deepEqual(Object.keys(TMUX_SHA256), ['x64', 'arm64']);
  // A server update imports scripts/deps.mjs for ensureDependencies() (apps/server/update.mjs): the import prints nothing.
  const imported = spawnSync(process.execPath, ['--input-type=module', '-e',
    'const m = await import(process.argv[1]); console.log(typeof m.ensureDependencies);', pathToFileURL(path.join(root, 'scripts/deps.mjs')).href]);
  assert.equal(imported.stdout.toString(), 'function\n', imported.stderr.toString());
  console.log('PASS item 15 tmux: mismatch, 404, offline and an unknown arch place nothing; matching bytes placed 0755; scripts/deps.mjs imports clean');
});

test('Item 15: a server update\'s check (update.mjs) leaves the agents\' launchers alone and answers on its last line', { skip: !linux, timeout: 60000 }, async (t) => {
  const home = await mkdtemp(path.join(os.tmpdir(), 'p9-deps-update-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  // The launcher the daemon wrote for its own tree; tmux on PATH, so nothing is downloaded.
  const bin = path.join(home, '.local', 'share', 'p9', 'bin');
  const tools = path.join(home, 'tools');
  await mkdir(bin, { recursive: true });
  await mkdir(tools);
  await writeFile(path.join(bin, 'claude'), '#!/bin/sh\necho the daemon\'s own\n', { mode: 0o755 });
  await writeFile(path.join(tools, 'tmux'), '#!/bin/sh\n', { mode: 0o755 });
  // update.mjs's own call, from a build folder, naming the checkout's Electron (none here: a headless checkout).
  const checked = spawnSync(process.execPath, ['--input-type=module', '-e',
    'const { ensureDependencies } = await import(process.argv[1]); process.stdout.write("\\n" + JSON.stringify(await ensureDependencies({ electron: process.argv[2] })) + "\\n");',
    pathToFileURL(path.join(root, 'scripts/deps.mjs')).href, path.join(home, 'source', 'node_modules', 'electron', 'dist', 'electron')],
  { env: { ...process.env, HOME: home, PATH: tools + path.delimiter + process.env.PATH }, timeout: 30000 });
  assert.equal(checked.status, 0, checked.stderr.toString());
  const result = JSON.parse(checked.stdout.toString().trim().split('\n').at(-1));
  assert.deepEqual(result.placed, []);
  assert.ok(Array.isArray(result.missing) && !result.missing.some((m) => m.id === 'sandbox' || m.id === 'tmux'), JSON.stringify(result));
  assert.equal(await readFile(path.join(bin, 'claude'), 'utf8'), '#!/bin/sh\necho the daemon\'s own\n', 'a launcher pointed at the build folder breaks when a failed update removes it');
  console.log('PASS item 15 update check: launcher untouched, no Electron at the checkout so no sandbox ask, JSON on the last line');
});

// K5: on an installed machine with no Node (not on PATH, not P9's own copy), install.sh's update path gets Node first so its
// system check runs; it used to skip the check and say "already installed". Here the download is a stand-in curl that fails.
test('install.sh update with no Node: it fetches Node for the system check instead of skipping it', { skip: !linux, timeout: 60000 }, async (t) => {
  const home = await mkdtemp(path.join(os.tmpdir(), 'p9-inst-')), bin = path.join(home, 'bin'), asked = path.join(home, 'curl-asked');
  t.after(() => rm(home, { recursive: true, force: true }));
  await mkdir(bin); await mkdir(path.join(home, '.config/systemd/user'), { recursive: true });
  await writeFile(path.join(home, '.config/systemd/user/p9-foundation.service'), '[Service]\n');
  for (const tool of ['git', 'systemctl', 'systemd-run', 'sha256sum', 'tar', 'gzip', 'flock', 'setsid', 'wc', 'realpath', 'dirname', 'uname', 'mktemp', 'mkdir', 'rm', 'rmdir', 'cat', 'ls', 'head']) {
    const found = spawnSync('sh', ['-c', 'command -v ' + tool], { encoding: 'utf8' }).stdout.trim();
    if (found) await symlink(found, path.join(bin, tool));
  }
  await writeFile(path.join(bin, 'curl'), '#!/bin/sh\necho "$*" > ' + JSON.stringify(asked) + '\nexit 22\n', { mode: 0o755 });
  const run = spawnSync('/bin/bash', ['scripts/install.sh', '--headless'], { cwd: root, encoding: 'utf8', timeout: 30000,
    env: { PATH: bin, HOME: home, XDG_RUNTIME_DIR: home } });
  assert.ok(existsSync(asked), 'went for Node: ' + run.stdout + run.stderr);
  assert.match(readFileSync(asked, 'utf8'), /nodejs\.org\/dist\/v26\.15\.1\//);
  assert.doesNotMatch(run.stdout, /P9 is already installed/);
  assert.notEqual(run.status, 0);
});

// K7: the AppImage carries the pinned tmux and places it from that copy: checked against the same pin, no download asked.
test('K7: placeTmux from the AppImage copy places it with no download; a changed or missing copy places nothing', { timeout: 30000 }, async (t) => {
  const folder = await mkdtemp(path.join(os.tmpdir(), 'p9-tmux-copy-')), bin = path.join(folder, 'bin'), copy = path.join(folder, 'tmux');
  t.after(() => rm(folder, { recursive: true, force: true }));
  const bytes = Buffer.from('a static tmux'), sums = { x64: createHash('sha256').update(bytes).digest('hex') };
  const get = async () => { throw new Error('no download from the AppImage'); };
  assert.equal(await placeTmux({ arch: 'x64', bin, sums, get, from: copy }), 'copy-missing');
  await writeFile(copy, 'a changed tmux');
  assert.equal(await placeTmux({ arch: 'x64', bin, sums, get, from: copy }), 'checksum-mismatch');
  await writeFile(copy, bytes);
  assert.equal(await placeTmux({ arch: 'x64', bin, sums, get, from: copy }), 'placed');
  assert.deepEqual(await readFile(path.join(bin, 'tmux')), bytes);
  assert.equal((await stat(path.join(bin, 'tmux'))).mode & 0o777, 0o755);
  // The AppImage build ships it under that name (package-linux.mjs fetches it into .build/tmux, pinned).
  const linuxBuild = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8')).build.linux.extraResources;
  assert.ok(linuxBuild.some((each) => each.from === '.build/tmux/tmux' && each.to === 'tmux/tmux'));
});

// Review of #1463: an update that keeps the file's mtime and size (npm extracts with a fixed mtime) is still seen; on
// Windows Claude needs its native claude.exe (claude-agent-acp refuses npm's claude.cmd); Codex's install command needs no npm.
test('agentCli: a too-old answer is asked again, a message for the phone has no path, Windows Claude takes only claude.exe, and Codex installs with no npm', { skip: !linux, timeout: 30000 }, async (t) => {
  const home = await mkdtemp(path.join(os.tmpdir(), 'p9-cli-')), bin = path.join(home, 'bin');
  t.after(() => rm(home, { recursive: true, force: true }));
  await mkdir(bin);
  const codex = path.join(bin, 'codex'), says = (version) => writeFile(codex, '#!/bin/sh\necho "codex-cli ' + version + '"\n', { mode: 0o755 });
  const options = { env: { PATH: bin }, home, platform: 'linux' };
  await says('0.150.0');
  const { mtime } = await stat(codex);
  const old = await agentCli('codex', options);
  assert.equal(old.error, 'too-old');
  // What reaches a phone (a chat's error, the phone's sign-in) drops the path; the desktop's message keeps it.
  assert.ok(old.message.includes(' at ' + codex), old.message);
  assert.equal(pathless(old), old.short, 'the app draws Update beside it: no command');
  assert.match(old.message, /Update it in a terminal: codex update /, 'p9 doctor and the log keep it');
  assert.ok(!pathless(old).includes(bin), pathless(old));
  await says('0.180.0'); await utimes(codex, mtime, mtime);
  assert.deepEqual(await agentCli('codex', options), { path: codex, version: '0.180.0' }, 'the same mtime and size, a new version');
  await writeFile(codex, '#!/bin/sh\nexit 0\n', { mode: 0o755 }); // runs, says no version
  const mute = await agentCli('codex', options);
  assert.deepEqual([mute.error, mute.path], ['no-version', codex]);
  assert.ok(mute.message.includes(codex) && !pathless(mute).includes(bin), pathless(mute));
  await rm(codex);
  const missing = await agentCli('codex', options);
  assert.equal(missing.error, 'not-installed');
  assert.match(missing.message, /curl -fsSL https:\/\/chatgpt\.com\/codex\/install\.sh \| sh/);
  assert.doesNotMatch(missing.message, /npm/);
  // Windows: only npm's claude.cmd is there, so Claude counts as not installed and the native installer is named.
  const win = path.join(home, 'win'); await mkdir(win);
  await writeFile(path.join(win, 'claude.cmd'), '@echo 2.1.400\r\n'); await chmod(path.join(win, 'claude.cmd'), 0o755);
  const cmdOnly = await agentCli('claude', { env: { PATH: win }, home, platform: 'win32' });
  assert.equal(cmdOnly.error, 'not-installed', JSON.stringify(cmdOnly));
  assert.match(cmdOnly.message, /claude\.exe/);
  assert.match(cmdOnly.message, /irm https:\/\/claude\.ai\/install\.ps1 \| iex/);
});

test('updateCli: agy keeps the setting that turns its background updater off, for --version and for update, and gets no token', { skip: !linux, timeout: 30000 }, async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'p9-agy-env-')), was = { ...process.env };
  t.after(async () => { for (const k of ['PATH', 'AGY_CLI_DISABLE_AUTO_UPDATE', 'P9_MCP_TOKEN']) if (was[k] === undefined) delete process.env[k]; else process.env[k] = was[k]; await rm(dir, { recursive: true, force: true }); });
  const agy = path.join(dir, 'agy'), ran = [];
  await writeFile(agy, '#!/bin/sh\n', { mode: 0o755 });
  Object.assign(process.env, { PATH: dir + ':' + was.PATH, AGY_CLI_DISABLE_AUTO_UPDATE: 'true', P9_MCP_TOKEN: 'planted' });
  // Nothing is run: run is a stand-in, which answers as agy would.
  const run = (file, args, { env }, done) => { ran.push([file, args[0], env.AGY_CLI_DISABLE_AUTO_UPDATE, env.P9_MCP_TOKEN]); done(null, '1.6.4', ''); };
  assert.equal((await updateCli('agy', { run })).before, '1.6.4');
  assert.deepEqual(ran, [[agy, '--version', 'true', undefined], [agy, 'update', 'true', undefined]]);
});
