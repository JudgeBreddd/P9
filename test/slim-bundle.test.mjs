// U8 (threat model row 50 U8 and U9): the slim Temporary P9 a remote gets. Built from this checkout as an unpackaged app
// builds it (bundle-daemon.mjs slimBundle), sent as remote-install.mjs slimArchive sends it, unpacked outside this checkout
// (no node_modules above it), and started there with no source. It ships no agent program: the remote runs its own
// installed claude and codex.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cp, mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { bundleDaemon, slimBundle } from '../scripts/bundle-daemon.mjs';
import { slimArchive } from '../apps/desktop/remote-install.mjs';
import { slimSource } from '../apps/desktop/slim-source.mjs';
import { authenticated, daemon, http, root } from './helpers.mjs';

const skip = process.platform === 'win32' ? 'sh and tar' : false;
const run = (command, args, options = {}) => new Promise((resolve) => execFile(command, args, { timeout: 60000, ...options }, (error, out, err) => resolve({ code: error?.code ?? 0, out: out + err })));
async function size(dir) {
  let bytes = 0, files = 0;
  for (const entry of await readdir(dir, { recursive: true, withFileTypes: true })) {
    if (entry.isFile()) { bytes += (await stat(path.join(entry.parentPath, entry.name))).size; files++; }
  }
  return { bytes, files };
}
const mb = (bytes) => (bytes / 1048576).toFixed(1) + ' MiB';

test('U8: the slim bundle holds the daemon and its helpers only, no agent program, and starts with no source', { skip, timeout: 240000 }, async (t) => {
  const tmp = await mkdtemp(path.join(os.tmpdir(), 'p9-slimb-')), folder = await slimBundle(root, tmp);
  // Sent: what the remote gets over ssh.
  const tgz = path.join(tmp, 'slim.tar.gz');
  await new Promise((resolve, reject) => { const out = spawn('sh', ['-c', 'cat > "$0"', tgz], { stdio: ['pipe', 'ignore', 'ignore'] }); slimArchive(folder).pipe(out.stdin); out.once('close', resolve); out.once('error', reject); });
  const there = path.join(tmp, 'remote');
  await mkdir(there);
  assert.equal((await run('tar', ['-xzf', tgz, '-C', there])).code, 0);
  const sent = await size(there), archive = (await stat(tgz)).size;
  // Never the source, docs or agent files; never this computer's agents' binaries.
  const names = (await readdir(there, { recursive: true })).map((n) => n.split(path.sep).join('/'));
  for (const bad of ['AGENTS.md', 'CLAUDE.md', 'README.md', 'docs', 'apps/web', 'apps/server/chat.mjs', 'node_modules/@openai/codex-linux-x64', 'node_modules/@anthropic-ai/claude-agent-sdk-linux-x64', 'test'])
    assert.ok(!names.includes(bad), bad + ' was sent');
  for (const good of ['apps/server/main.mjs', 'apps/server/mcp-relay.mjs', 'apps/desktop/tools.sh', 'apps/desktop/editor-host.mjs', 'scripts/install.sh', 'scripts/background.sh', 'scripts/install-editor.mjs', 'scripts/deps.mjs', 'NOTICES.md', 'LICENSE'])
    assert.ok(names.includes(good), good + ' is missing');
  assert.ok(!names.includes('agents.json') && !names.includes('scripts/agents.mjs') && !names.some((n) => /(^|\/)node_modules\/@openai\/codex(\/|$)/.test(n)), 'an agent program or its fetcher was sent');
  console.log('P9_SLIM sent ' + mb(archive) + ' compressed, ' + mb(sent.bytes) + ' in ' + sent.files + ' files unpacked');
  // It starts from there: no checkout, no node_modules above it.
  const started = await daemon(t, path.join(there, 'apps', 'server', 'main.mjs'));
  const health = await http({ socketPath: started.credentials.socketPath, headers: authenticated(started.credentials) });
  assert.equal(health.status, 200, JSON.stringify(health));
  assert.equal(JSON.parse(health.text).version, JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8')).version);
});

// The Linux CI hang: U8 timed out at 240 s and its file's process lived 960 s more with no child, until the per-file limit
// killed it. A FIFO nobody opens must fail the write within its limit and let the process exit.
test('U8: a FIFO write with no reader fails within its limit and leaves nothing holding the test process', { skip, timeout: 60000 }, async () => {
  const fifo = path.join(await mkdtemp(path.join(os.tmpdir(), 'p9-fifo-')), 'agent.tgz');
  assert.equal((await run('mkfifo', [fifo])).code, 0);
  const helpers = new URL('./helpers.mjs', import.meta.url).href;
  const child = spawn(process.execPath, ['--input-type=module', '-e', `const { writeFifo } = await import(${JSON.stringify(helpers)});
    const timer = setTimeout(() => { console.log('timed out'); process.exitCode = 3; }, 2000);
    await writeFifo(${JSON.stringify(fifo)}, 'x', 500).then(() => console.log('written'), (e) => console.log(e.code));
    clearTimeout(timer);`], { stdio: ['ignore', 'pipe', 'inherit'] });
  let out = ''; child.stdout.on('data', (d) => { out += d; });
  const ended = await Promise.race([new Promise((r) => child.once('exit', (code) => r('exit ' + code))), new Promise((r) => setTimeout(() => r('alive'), 20000))]);
  if (ended === 'alive') child.kill('SIGKILL');
  assert.deepEqual([ended, out.trim()], ['exit 0', 'ENXIO'], 'the write ends on its own and the process exits');
});

// U8, packaged: a packaged app sends resources/daemon (slim-source.mjs), never a fresh slimBundle. This lays that folder
// out the way the AppImage gets it: package-linux.mjs's daemon-extra (its extra files, then bundleDaemon), placed
// by package.json's electron-builder extraResources (the top list, then linux's), with node_modules left out of a folder
// unless the entry names it (what the 0.1.5 AppImage's resources/daemon holds). Its slim archive must be the checkout's,
// byte for byte, and start.
const archived = async (folder, into) => {
  const tgz = into + '.tar.gz';
  await new Promise((resolve, reject) => { const out = spawn('sh', ['-c', 'cat > "$0"', tgz], { stdio: ['pipe', 'ignore', 'ignore'] }); slimArchive(folder).pipe(out.stdin); out.once('close', resolve); out.once('error', reject); });
  await mkdir(into);
  // tar's own words go in the failure: an exit 2 seen once in 7 runs (O71) said nothing about why (O79).
  const untar = await run('tar', ['-xzf', tgz, '-C', into]);
  assert.equal(untar.code, 0, 'tar -xzf: ' + untar.out);
  const files = new Map();
  for (const entry of await readdir(into, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const file = path.join(entry.parentPath, entry.name), hash = createHash('sha256');
    await new Promise((resolve, reject) => createReadStream(file).on('data', (d) => hash.update(d)).on('end', resolve).on('error', reject));
    files.set(path.relative(into, file).split(path.sep).join('/'), hash.digest('hex'));
  }
  return files;
};
test('U8 packaged: the AppImage\'s resources/daemon, laid out as electron-builder\'s extraResources say, sends the same slim P9 as a checkout, and it starts', { skip: process.platform !== 'linux' || process.arch !== 'x64' ? 'the AppImage is linux-x64 only' : false, timeout: 300000 }, async (t) => {
  const tmp = await mkdtemp(path.join(os.tmpdir(), 'p9-slimp-'));
  t.after(() => rm(tmp, { recursive: true, force: true }).catch(() => {}));
  const extra = path.join(tmp, 'daemon-extra'), resources = path.join(tmp, 'resources');
  const packager = await readFile(path.join(root, 'scripts', 'package-linux.mjs'), 'utf8');
  const extras = JSON.parse(/for \(const file of (\[[^\]]*'scripts\/teh\.mjs'[^\]]*\])\)\s*await copyFile\(path\.join\(root, file\), path\.join\(daemonExtra, file\)\)/.exec(packager)[1].replaceAll("'", '"'));
  assert.match(packager, /bundleDaemon\(root, daemonExtra\)/);
  for (const file of extras) { await mkdir(path.dirname(path.join(extra, file)), { recursive: true }); await cp(path.join(root, file), path.join(extra, file)); }
  await bundleDaemon(root, extra);
  const build = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8')).build;
  const entries = [...build.extraResources, ...build.linux.extraResources].filter((e) => e.to === 'daemon' || e.to.startsWith('daemon/'));
  for (const { from, to } of entries) {
    const source = from.startsWith('.build/daemon-extra') ? path.join(extra, from.slice('.build/daemon-extra'.length))
      : from === '.build/node-linux/bin/node' ? null : path.join(root, from);
    const dest = path.join(resources, to);
    await mkdir(path.dirname(dest), { recursive: true });
    if (!source) { await writeFile(dest, 'the bundled node\n'); continue; } // its own pinned binary, never sent
    // node_modules: hard links, not a second copy in a 1 GiB /tmp.
    if (path.basename(from) === 'node_modules') { await mkdir(dest, { recursive: true }); assert.equal((await run('cp', ['-al', source + '/.', dest])).code, 0); continue; }
    await cp(source, dest, { recursive: true, filter: (f) => !path.relative(source, f).split(path.sep).includes('node_modules') });
  }
  const daemonFolder = path.join(resources, 'daemon');
  // What a packaged app's slimSource (slim-source.mjs, main.mjs's U8 install) gives: resources/daemon when NOTICES.md is there,
  // else null (the full install).
  assert.deepEqual(await slimSource({ packaged: true, resources, temp: () => tmp }), { folder: daemonFolder });
  assert.equal(await slimSource({ packaged: true, resources: path.join(tmp, 'no-resources'), temp: () => tmp }), null);
  assert.ok(existsSync(path.join(daemonFolder, 'NOTICES.md')), 'resources/daemon/NOTICES.md');
  for (const own of ['node', 'scripts/teh.mjs'])
    assert.ok(existsSync(path.join(daemonFolder, own)), own + ' is in resources/daemon (the AppImage\'s own)');
  const packaged = await archived(daemonFolder, path.join(tmp, 'from-packaged'));
  const checkout = await archived(await slimBundle(root, tmp), path.join(tmp, 'from-checkout'));
  const names = (m) => [...m.keys()].sort();
  assert.deepEqual(names(packaged), names(checkout), 'the same files as the checkout\'s slim P9');
  for (const [name, hash] of checkout) assert.equal(packaged.get(name), hash, name + ' differs');
  // Only what runs: no package README, changelog or other notes; licences and notices stay.
  const notes = names(packaged).filter((n) => /(^|\/)(readme|changelog|history)[^/]*$|\.(md|markdown)$/i.test(n) && !/(^|\/)(licen[cs]e|notice)[^/]*$/i.test(n));
  assert.deepEqual(notes, [], 'notes were sent');
  console.log('P9_SLIM files:\n' + names(packaged).join('\n'));
  // The installers' app.asar (electron-builder files): apps/desktop's notes stay out.
  assert.ok(build.files.includes('!apps/desktop/**/*.md'));
  for (const bad of ['node', 'scripts/teh.mjs'])
    assert.ok(!packaged.has(bad), bad + ' was sent');
  const started = await daemon(t, path.join(tmp, 'from-packaged', 'apps', 'server', 'main.mjs'));
  const health = await http({ socketPath: started.credentials.socketPath, headers: authenticated(started.credentials) });
  assert.equal(health.status, 200, JSON.stringify(health));
  console.log('P9_SLIM packaged ' + packaged.size + ' files, the same as the checkout\'s');
});
