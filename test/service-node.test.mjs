// The service's Node on an existing install (scripts/service-node.mjs, CVE-2026-143945): an update moves a Node P9 itself
// downloaded to the pinned one, once, and any failure leaves every file as it was. Throwaway homes and stand-in tools only:
// no real unit is read or written, nothing is downloaded and no service restarts.
import test from 'node:test';
import assert from 'node:assert/strict';
import { chmod, mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { spawn, spawnSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { leftWords, moveServiceNode } from '../scripts/service-node.mjs';
import { root } from './helpers.mjs';

const skip = process.platform === 'linux' ? false : 'the source install is Linux only';
const PINNED = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8')).engines.node;
const ARCH = process.arch === 'arm64' ? 'arm64' : 'x64';
const node = (version, share = '') => `${share}/node-v${version}-linux-${ARCH}/bin/node`;
// A Node that answers --version with the given one and runs everything else on the real one.
const fakeNode = async (file, version) => { await mkdir(path.dirname(file), { recursive: true }); await writeFile(file, `#!/bin/sh\n[ "$1" = --version ] && { echo v${version}; exit 0; }\nexec '${process.execPath}' "$@"\n`); await chmod(file, 0o755); };

// A home with a checkout, P9's own old Node and the unit install-service.mjs writes; more: { file under the unit folder: text }.
async function install(t, { old = '26.14.0', more = {} } = {}) {
  const home = await realpath(await mkdtemp(path.join(os.tmpdir(), 'p9-node-')));
  t.after(() => rm(home, { recursive: true, force: true }));
  const share = path.join(home, '.local', 'share', 'p9'), source = path.join(share, 'source'), units = path.join(home, '.config', 'systemd', 'user');
  const main = path.join(source, 'apps', 'server', 'main.mjs'), was = node(old, share), target = node(PINNED, share);
  await mkdir(path.dirname(main), { recursive: true }); await writeFile(main, '');
  await writeFile(path.join(source, 'package.json'), JSON.stringify({ engines: { node: PINNED } }));
  await fakeNode(was, old);
  const unit = '[Unit]\nDescription=P9\n[Service]\nSlice=p9.slice\n' + `Environment="PATH=${path.dirname(was)}:/usr/bin"\n`
    + `ExecStart="${was}" "${main}" --workspace "/w" --state "%t/p9-foundation"\nExecStopPost=-"${was}" "${source}/scripts/stop.mjs"\nRestart=on-failure\n`;
  const files = { 'p9-foundation.service': unit, ...Object.fromEntries(Object.entries(more).map(([name, text]) => [name, text.replaceAll('$SHARE', share).replaceAll('$MAIN', main).replaceAll('$HOME', home)])) };
  for (const [name, text] of Object.entries(files)) { await mkdir(path.dirname(path.join(units, name)), { recursive: true }); await writeFile(path.join(units, name), text, { mode: 0o640 }); }
  const did = { placed: 0, reloads: 0 };
  const options = { root: source, source, home, place: async () => { did.placed++; await fakeNode(target, PINNED); return target; }, reload: async () => { did.reloads++; } };
  const read = (name) => readFileSync(path.join(units, name), 'utf8');
  return { home, share, source, units, main, was, target, unit, files, did, options, read, same: () => Object.entries(files).every(([name, text]) => read(name) === text) };
}

test('service Node: an old pin moves to the new one in the unit, nothing else in the file changes, and a second run changes nothing', { skip }, async (t) => {
  for (const old of ['26.10.0', '26.14.0']) {
    const p9 = await install(t, { old });
    const result = await moveServiceNode(p9.options);
    assert.deepEqual([result.moved, result.node, result.own, p9.did], [['p9-foundation.service'], p9.target, [], { placed: 1, reloads: 1 }]);
    assert.equal(p9.read('p9-foundation.service'), p9.unit.replace(`PATH=${path.dirname(p9.was)}`, `PATH=${path.dirname(p9.target)}:${path.dirname(p9.was)}`)
      .replace(`ExecStart="${p9.was}"`, `ExecStart="${p9.target}"`).replace(`ExecStopPost=-"${p9.was}"`, `ExecStopPost=-"${p9.target}"`));
    assert.ok(existsSync(p9.was), 'the old Node stays on disk');
    const now = p9.read('p9-foundation.service');
    assert.deepEqual([(await moveServiceNode(p9.options)).moved, p9.read('p9-foundation.service'), p9.did], [[], now, { placed: 1, reloads: 1 }], 'the second run');
  }
});

test('service Node: drop-ins that name P9\'s old Node move too, quoted, unquoted or with %h; one that runs another P9 is left', { skip }, async (t) => {
  const d = 'p9-foundation.service.d/';
  const p9 = await install(t, { more: {
    [d + 'a.conf']: `[Service]\nExecStart=\nExecStart="${node('26.10.0', '$SHARE')}" "$MAIN" --remote-port 8743\n`,
    [d + 'b.conf']: `# ExecStart=${node('26.10.0', '$SHARE')} $MAIN\n[Service]\nExecStart=\nExecStart=${node('26.10.0', '$SHARE')} --max-old-space-size=4096 $MAIN\n`,
    [d + 'c.conf']: `[Service]\nExecStart=\nExecStart=${node('26.10.0', '%h/.local/share/p9')} %h/.local/share/p9/source/apps/server/main.mjs\n`,
    [d + 'env.conf']: '[Service]\nEnvironment="A=1"\n',
    'p9-dev.service': `[Service]\nExecStart="${node('26.10.0', '$SHARE')}" "$HOME/clone/apps/server/main.mjs"\n`,
  } });
  await mkdir(path.join(p9.home, 'clone/apps/server'), { recursive: true }); await writeFile(path.join(p9.home, 'clone/apps/server/main.mjs'), '');
  const result = await moveServiceNode(p9.options);
  assert.deepEqual([result.moved.sort(), result.own], [['p9-foundation.service', d + 'a.conf', d + 'b.conf', d + 'c.conf'], []]);
  const swapped = (name) => p9.files[d + name].split('\n').map((line) => line.startsWith('#') ? line : line.replace('26.10.0', PINNED)).join('\n');
  for (const name of ['a.conf', 'b.conf', 'c.conf']) assert.equal(p9.read(d + name), swapped(name), name);
  for (const name of [d + 'env.conf', 'p9-dev.service']) assert.equal(p9.read(name), p9.files[name], name + ' is left alone');
});

test('service Node: one the person chose is left and named with its version; a fixed one is not named', { skip }, async (t) => {
  for (const [version, named] of [['26.12.0', true], ['26.15.1', false], ['27.0.0', false]]) {
    const own = path.join(await mkdtemp(path.join(os.tmpdir(), 'p9-own-')), 'bin', 'node');
    t.after(() => rm(path.dirname(path.dirname(own)), { recursive: true, force: true }));
    await fakeNode(own, version);
    // In the unit itself: nothing is written, placed or reloaded.
    const p9 = await install(t), file = path.join(p9.units, 'p9-foundation.service'), text = `[Service]\nExecStart="${own}" "${p9.main}"\n`;
    await writeFile(file, text);
    const result = await moveServiceNode(p9.options);
    assert.deepEqual([result.moved, readFileSync(file, 'utf8'), p9.did], [[], text, { placed: 0, reloads: 0 }]);
    assert.deepEqual(result.own, named ? [{ unit: 'p9-foundation', node: own, version }] : []);
    if (named) assert.match(leftWords(result).join(' '), new RegExp(`CVE-2026-143945.*your own Node 26\\.12\\.0 at .*update it to ${PINNED} or newer, then restart P9`));
    // In a drop-in over P9's unit: the drop-in is what runs, so it is named and left.
    const over = await install(t, { more: { 'p9-foundation.service.d/node.conf': `[Service]\nExecStart=\nExecStart=${own} $MAIN\n` } });
    assert.equal((await moveServiceNode(over.options)).own.length, named ? 1 : 0);
    assert.equal(over.read('p9-foundation.service.d/node.conf'), over.files['p9-foundation.service.d/node.conf']);
  }
});

// The p9 command and the start script as install.sh's own write_command and write_start print them.
const wrote = (name, values) => { const script = readFileSync(path.join(root, 'scripts/install.sh'), 'utf8');
  const body = script.slice(script.indexOf(`\n${name}() {`)).split('\n  {\n')[1].split('\n  } > ')[0];
  const out = spawnSync('bash', ['-c', `${script.split('\n').find((line) => line.startsWith('q() {'))}\n${body}`, 'install', values.node], { cwd: values.cwd ?? root, env: { HOME: '/h', PATH: values.PATH ?? process.env.PATH, ...values }, encoding: 'utf8' });
  assert.equal(out.status, 0, out.stderr); return out.stdout; };
const TAIL = ['apps/desktop/tools.sh', 'scripts/background.sh'].map((file) => readFileSync(path.join(root, file), 'utf8')).join('');
const commandText = (was, source) => wrote('write_command', { node: was, cwd: source });
const startText = (p9, tail) => { const text = wrote('write_start', { node: p9.was, run_dir: "/r it's", slim: p9.source, workspace: '/w', PATH: `${path.dirname(p9.was)}:/usr/bin:/bin` }).replace('slim=1\n', '');
  assert.ok(text.endsWith(TAIL)); return text.slice(0, -TAIL.length) + tail; };

test('service Node: the p9 command and the server start script P9 wrote for this checkout follow; another p9 is left', { skip }, async (t) => {
  const p9 = await install(t), command = path.join(p9.home, '.local/bin/p9'), start = path.join(p9.share, 'run/start');
  await mkdir(path.dirname(command), { recursive: true }); await mkdir(path.dirname(start), { recursive: true });
  const ours = commandText(p9.was, p9.source), starts = startText(p9, TAIL);
  await writeFile(command, ours, { mode: 0o755 }); await writeFile(start, starts, { mode: 0o755 });
  assert.deepEqual((await moveServiceNode(p9.options)).moved.sort(), ['p9', 'p9-foundation.service', 'start']);
  assert.deepEqual([readFileSync(command, 'utf8'), readFileSync(start, 'utf8')], [ours.replace(p9.was, p9.target),
    starts.replace(p9.was, p9.target).replace(path.dirname(p9.was) + ':', `${path.dirname(p9.target)}:${path.dirname(p9.was)}:`)]);
  assert.equal(spawnSync('test', ['-x', command]).status, 0, 'still executable');
  const other = await install(t), mine = path.join(other.home, '.local/bin/p9'), text = `#!/bin/sh\necho mine ${other.was}\n`;
  await mkdir(path.dirname(mine), { recursive: true }); await writeFile(mine, text);
  assert.deepEqual([(await moveServiceNode(other.options)).moved, readFileSync(mine, 'utf8')], [['p9-foundation.service'], text]);
});

test('service Node: a p9 command or start script the person changed is left as it is and named, once per update', { skip }, async (t) => {
  const edits = { p9: [(text) => text.replace('exec ', 'export NODE_OPTIONS=--trace-warnings\nexec '), (text) => text.replace('# Written by P9', '# Mine, from P9'), (text) => text.replace('"$@"', '--mine "$@"')],
    start: [(text) => text + 'echo mine\n', (text) => text.replace('; export PATH\n', '; export PATH\nexport MINE=1\n')] };
  for (const [name, changes] of Object.entries(edits)) for (const change of changes) {
    const p9 = await install(t), command = path.join(p9.home, '.local/bin/p9'), start = path.join(p9.share, 'run/start');
    const texts = { p9: commandText(p9.was, p9.source), start: startText(p9, TAIL) }, mine = change(texts[name]);
    assert.notEqual(mine, texts[name]);
    for (const [file, text] of [[command, name === 'p9' ? mine : texts.p9], [start, name === 'start' ? mine : texts.start]]) { await mkdir(path.dirname(file), { recursive: true }); await writeFile(file, text, { mode: 0o755 }); }
    const edited = name === 'p9' ? command : start, result = await moveServiceNode(p9.options);
    assert.deepEqual(result.moved.sort(), [name === 'p9' ? 'start' : 'p9', 'p9-foundation.service'].sort());
    assert.equal(readFileSync(edited, 'utf8'), mine, 'left as it is');
    assert.deepEqual(result.edited, [{ file: edited, node: p9.target }]);
    assert.ok(leftWords(result)[1].startsWith(`You changed ${edited}, so P9 left it as it is`) && leftWords(result)[1].endsWith(`the Node P9's service runs: ${p9.target}.`), leftWords(result)[1]);
    // Named again at the next update, until the person does it; nothing is downloaded for it.
    assert.deepEqual([(await moveServiceNode(p9.options)).edited.length, p9.did.placed], [1, 1]);
    await writeFile(edited, mine.replaceAll(p9.was, p9.target).replaceAll(path.dirname(p9.was) + ':', path.dirname(p9.target) + ':'));
    assert.deepEqual((await moveServiceNode(p9.options)).edited, []);
  }
});

test('service Node: what is left alone fits the 1000 characters an update keeps', () => {
  const home = '/srv/homes/a-rather-long-user-name', node = `${home}/.nvm/versions/node/v26.14.0/bin/node`;
  const words = leftWords({ pinned: PINNED, own: [{ unit: 'p9-foundation', node, version: '26.14.0' }], edited: [`${home}/.local/bin/p9`, `${home}/.local/share/p9/run/start`].map((file) => ({ file, node })) }).join(' ');
  assert.ok(words.length < 1000, String(words.length)); assert.equal(words.split('CVE-').length, 2);
});

test('service Node: a failed download, write or reload leaves every file as it was and says why', { skip }, async (t) => {
  const more = { 'p9-foundation.service.d/remote.conf': `[Service]\nExecStart=\nExecStart="${node('26.10.0', '$SHARE')}" "$MAIN"\n` };
  const offline = await install(t, { more });
  await assert.rejects(moveServiceNode({ ...offline.options, place: async () => { throw new Error('Node could not be downloaded'); } }), /could not be downloaded/);
  assert.ok(offline.same()); assert.equal(offline.did.reloads, 0);
  // The second file cannot be written (its .new is a folder): the first is put back.
  const stuck = await install(t, { more });
  await mkdir(path.join(stuck.units, 'p9-foundation.service.d/remote.conf.new/x'), { recursive: true });
  const untouched = path.join(stuck.units, 'p9-foundation.service.d/remote.conf'), before = statSync(untouched, { bigint: true }).ctimeNs;
  await assert.rejects(moveServiceNode(stuck.options));
  assert.equal(statSync(untouched, { bigint: true }).ctimeNs, before, 'the file that was never replaced is not written to put it back');
  assert.ok(stuck.same(), 'a failed write'); assert.equal(stuck.did.reloads, 1, 'systemd is told of the old lines again');
  const reload = await install(t, { more });
  let calls = 0;
  await assert.rejects(moveServiceNode({ ...reload.options, reload: async () => { if (!calls++) throw new Error('no user manager'); } }), /no user manager/);
  assert.ok(reload.same(), 'a failed reload'); assert.equal(calls, 2);
  assert.deepEqual(readdirSync(reload.units).filter((name) => name.endsWith('.new')), []);
  // The same machine a moment later, with the problem gone.
  assert.equal((await moveServiceNode(reload.options)).moved.length, 2);
});

// scripts/install.sh --place-node with stand-in curl, sha256sum and tar. sum: whether the checksum matches; net: whether curl works.
async function tools(home, { sum = true, net = true, runs = true } = {}) {
  const bin = path.join(home, 'tools');
  await mkdir(bin, { recursive: true });
  const stub = async (name, body) => { await writeFile(path.join(bin, name), '#!/bin/sh\n' + body + '\n'); await chmod(path.join(bin, name), 0o755); };
  await stub('curl', net ? 'while [ $# -gt 0 ]; do [ "$1" = -o ] && out=$2; shift; done\necho tarball > "$out"' : 'echo "curl: (6) Could not resolve host: nodejs.org" >&2\nexit 6');
  await stub('sha256sum', 'cat >/dev/null\nexit ' + (sum ? 0 : 1));
  await stub('tar', `while [ $# -gt 0 ]; do [ "$1" = -C ] && dir=$2; shift; done\nmkdir -p "$dir/node-v${PINNED}-linux-${ARCH}/bin"\nf="$dir${node(PINNED)}"\n`
    + `printf '%s\\n' '#!/bin/sh' '[ "$1" = --version ] && { echo ${runs ? 'v' + PINNED : 'broken'}; exit 0; }' 'exec "${process.execPath}" "$@"' > "$f"\nchmod +x "$f"`);
  return { PATH: bin + path.delimiter + process.env.PATH, bin, stub };
}
// moveServiceNode's own call of it, in a child so HOME and PATH are the throwaway ones.
const move = (p9, PATH) => spawnSync(process.execPath, ['--input-type=module', '-e',
  `const { moveServiceNode } = await import(${JSON.stringify(path.join(root, 'scripts/service-node.mjs'))}); await moveServiceNode({ root: process.argv[1], reload() {} }).then((r) => console.log(JSON.stringify(r)), (e) => { console.log(e.message); process.exit(1); });`, p9.source],
{ env: { ...process.env, HOME: p9.home, PATH }, encoding: 'utf8', timeout: 60000 });

test('service Node: a wrong checksum, no network and a Node that does not start each stop the move with nothing changed', { skip, timeout: 60000 }, async (t) => {
  for (const [how, says, left] of [[{ sum: false }, /does not match its pinned checksum/, false], [{ net: false }, /could not be downloaded from nodejs\.org/, false], [{ runs: false }, /does not start/, true]]) {
    const p9 = await install(t), { PATH } = await tools(p9.home, how);
    const result = move(p9, PATH);
    assert.equal(result.status, 1, result.stdout + result.stderr);
    assert.match(result.stdout, says);
    assert.ok(p9.same());
    assert.equal(existsSync(p9.target), left);
    assert.deepEqual(readdirSync(p9.share).filter((name) => name.startsWith('.download')), [], 'no temp folder left');
  }
  // A download that is too slow ends by its own limit, so install.sh still cleans up.
  const slow = await install(t), slowly = await tools(slow.home);
  await slowly.stub('timeout', 'echo "$1 $2" > "$HOME/limit"\nexit 124');
  assert.match(move(slow, slowly.PATH).stdout, /could not be downloaded/);
  assert.equal(readFileSync(path.join(slow.home, 'limit'), 'utf8'), '420 curl\n');
  assert.ok(slow.same()); assert.deepEqual(readdirSync(slow.share).filter((name) => name.startsWith('.download')), []);
  const p9 = await install(t), { PATH } = await tools(p9.home);
  const result = move(p9, PATH);
  assert.deepEqual(JSON.parse(result.stdout.trim().split('\n').at(-1)).moved, ['p9-foundation.service'], result.stdout + result.stderr);
});

// A stand-in systemd: daemon-reload reads the unit, restart runs what it last read, as the real one does.
const DAEMON = `import { createServer } from 'node:http'; import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
const state = process.env.XDG_RUNTIME_DIR + '/p9-foundation'; mkdirSync(state, { recursive: true }); rmSync(state + '/daemon.sock', { force: true });
writeFileSync(state + '/desktop.json', JSON.stringify({ cookie: 'c', csrf: 'x', socketPath: state + '/daemon.sock' }));
createServer((req, res) => res.end(JSON.stringify({ version: '9.9.9', boot: String(process.pid), node: process.argv[2] }))).listen(state + '/daemon.sock');`;
test('service Node: the command an update by hand ends with moves the unit, restarts P9 and says which Node the server is on', { skip, timeout: 60000 }, async (t) => {
  const p9 = await install(t), { PATH, bin, stub } = await tools(p9.home), pid = path.join(p9.home, 'pid'), file = path.join(p9.units, 'p9-foundation.service');
  // This checkout is the one the unit runs.
  await writeFile(file, p9.unit.replaceAll(p9.source, root));
  await writeFile(path.join(p9.home, 'daemon.mjs'), DAEMON);
  await stub('systemctl', `case "$*" in\n*daemon-reload*) cp '${file}' '${p9.home}/loaded';;\n*restart*) [ -e '${pid}' ] && kill "$(cat '${pid}')"\n`
    + `v=$(sed -n 's/^ExecStart="[^"]*node-v\\([0-9.]*\\)-linux.*/\\1/p' '${p9.home}/loaded')\n'${process.execPath}' '${p9.home}/daemon.mjs' "$v" </dev/null >/dev/null 2>&1 &\necho $! > '${pid}';;\nesac`);
  t.after(() => { try { process.kill(Number(readFileSync(pid, 'utf8'))); } catch {} });
  const env = { ...process.env, HOME: p9.home, PATH, XDG_RUNTIME_DIR: p9.home };
  for (const args of [['daemon-reload'], ['restart']]) spawnSync(path.join(bin, 'systemctl'), args, { env });
  const run = () => new Promise((resolve) => { let out = ''; const child = spawn(process.execPath, [path.join(root, 'scripts/service-node.mjs'), '--restart'], { env });
    for (const stream of [child.stdout, child.stderr]) stream.on('data', (chunk) => { out += chunk; }); child.once('close', (status) => resolve({ status, out })); });
  const first = await run();
  assert.equal(first.status, 0, first.out);
  assert.ok(first.out.includes(`P9's service now names Node ${PINNED}`) && first.out.includes(`P9 9.9.9 is running on Node ${PINNED}.`), first.out);
  const again = await run();
  assert.equal(again.status, 0, again.out);
  assert.equal(again.out.trim(), `P9 9.9.9 is running on Node ${PINNED}.`, 'the second run only restarts');
  // No service runs this checkout: nothing is restarted, and the command that fits this install is named.
  await rm(file);
  for (const [marker, ends] of [[false, 'install.sh'], [true, 'install.sh --headless --background']]) {
    if (marker) { await mkdir(path.join(p9.share, 'run'), { recursive: true }); await writeFile(path.join(p9.share, 'run/background'), ''); }
    const none = await run();
    assert.equal(none.status, 1); assert.match(none.out, /nothing was restarted\. Run this, with your workspace folder at the end if it is not ~\/work: bash /); assert.ok(none.out.trim().endsWith(ends), none.out);
  }
});
