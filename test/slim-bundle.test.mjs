// U8 (threat model row 50 U8 and U9): the slim Temporary P9 a remote gets. Built from this checkout as an unpackaged app
// builds it (bundle-daemon.mjs slimBundle), sent as remote-install.mjs slimArchive sends it, unpacked outside this checkout
// (no node_modules above it), and started there with no source. Its agents' fetcher (scripts/agents.mjs) installs only a
// package whose sha512 matches the pin.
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
import { slimArchive, slimSource } from '../apps/desktop/remote-install.mjs';
import { authenticated, daemon, http, root, writeFifo } from './helpers.mjs';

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

test('U8: the slim bundle holds the daemon and its helpers only, pins both Linux arches\' agents from the lockfile, and starts with no source', { skip, timeout: 240000 }, async (t) => {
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
  for (const good of ['apps/server/main.mjs', 'apps/server/mcp-relay.mjs', 'apps/desktop/tools.sh', 'apps/desktop/editor-host.mjs', 'scripts/install.sh', 'scripts/background.sh', 'scripts/agents.mjs', 'scripts/install-editor.mjs', 'scripts/deps.mjs', 'agents.json', 'NOTICES.md', 'LICENSE'])
    assert.ok(names.includes(good), good + ' is missing');
  // The pins: linux-x64 and linux-arm64 (an arm64 server), each codex and claude, at this checkout's versions and lockfile hashes.
  const lock = await readFile(path.join(root, 'pnpm-lock.yaml'), 'utf8'), pins = JSON.parse(await readFile(path.join(there, 'agents.json'), 'utf8'));
  assert.deepEqual(Object.keys(pins).sort(), ['linux-arm64', 'linux-x64']);
  const codexVersion = JSON.parse(await readFile(path.join(there, 'node_modules', '@openai', 'codex', 'package.json'), 'utf8')).version;
  const sdkVersion = JSON.parse(await readFile(path.join(there, 'node_modules', '@anthropic-ai', 'claude-agent-sdk', 'package.json'), 'utf8')).version;
  for (const [arch, list] of Object.entries(pins)) {
    assert.deepEqual(list.map((p) => p.folder), ['@openai/codex-' + arch, '@anthropic-ai/claude-agent-sdk-' + arch]);
    assert.equal(list[0].url, 'https://registry.npmjs.org/@openai/codex/-/codex-' + codexVersion + '-' + arch + '.tgz');
    assert.equal(list[1].url, 'https://registry.npmjs.org/@anthropic-ai/claude-agent-sdk-' + arch + '/-/claude-agent-sdk-' + arch + '-' + sdkVersion + '.tgz');
    for (const p of list) assert.ok(/^sha512-/.test(p.integrity) && lock.includes('resolution: {integrity: ' + p.integrity), p.folder);
  }
  // What the remote fetches itself for this arch, measured from this checkout's own copies (no network here).
  let agents = 0;
  for (const p of pins['linux-' + process.arch] ?? []) {
    const dir = path.join(root, 'node_modules', '.pnpm');
    const found = (await readdir(dir)).find((n) => n.startsWith(p.folder.replace('/', '+') + '@'));
    if (found) agents += (await size(path.join(dir, found, 'node_modules', p.folder))).bytes;
  }
  console.log('P9_SLIM sent ' + mb(archive) + ' compressed, ' + mb(sent.bytes) + ' in ' + sent.files + ' files unpacked; the agents for linux-' + process.arch + ' it fetches: ' + mb(agents));
  // It starts from there: no checkout, no node_modules above it.
  const started = await daemon(t, path.join(there, 'apps', 'server', 'main.mjs'));
  const health = await http({ socketPath: started.credentials.socketPath, headers: authenticated(started.credentials) });
  assert.equal(health.status, 200, JSON.stringify(health));
  assert.equal(JSON.parse(health.text).version, JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8')).version);
  // The desktop's agents fetch after connecting (no network here): a body that picks none or is not
  // booleans is refused; a checkout's daemon, with no agents.json, says it is not a bundle.
  const fetchAgents = (d, body) => http({ socketPath: d.credentials.socketPath, method: 'POST', route: '/setup/agents-fetch',
    headers: { ...authenticated(d.credentials), 'content-type': 'application/json' }, body: JSON.stringify(body) });
  assert.equal((await fetchAgents(started, { claude: false, codex: false })).status, 400);
  assert.equal((await fetchAgents(started, { claude: 'yes', codex: true })).status, 400);
  const checkout = await fetchAgents(await daemon(t), { claude: true, codex: false, agy: false });
  assert.deepEqual([checkout.status, JSON.parse(checkout.text).error], [409, 'not-a-bundle']);
  // Review 3 L4: one fetch at a time. The package is read from a FIFO (P9_AGENTS_FROM), so the first fetch waits until the
  // test writes it; a second meanwhile is 409 and starts no agents.mjs. Once the first ends, a fetch runs again.
  const from = path.join(tmp, 'from'); await mkdir(from);
  const claudePin = pins['linux-' + process.arch]?.find((p) => p.folder.startsWith('@anthropic-ai/'));
  if (claudePin) {
    const fifo = path.join(from, path.basename(new URL(claudePin.url).pathname));
    assert.equal((await run('mkfifo', [fifo])).code, 0);
    const held = await daemon(t, path.join(there, 'apps', 'server', 'main.mjs'), false, async () => ({ env: { P9_AGENTS_FROM: from } }));
    const first = fetchAgents(held, { claude: true, codex: false, agy: false });
    for (let i = 0; i < 100 && !(await readdir(path.join(there, 'node_modules')).then((n) => n.some((x) => x.startsWith('.agents-')), () => false)); i++) await new Promise((r) => setTimeout(r, 100));
    const second = await Promise.race([fetchAgents(held, { claude: true, codex: false, agy: false }), new Promise((r) => setTimeout(() => r({ status: 0, text: '{"error":"still waiting: it ran a second fetch"}' }), 5000))]);
    assert.deepEqual([second.status, JSON.parse(second.text).error], [409, 'fetch-running'], 'a second fetch while one runs');
    await writeFifo(fifo, 'not the package');
    assert.equal((await first).status, 500, 'the first ends on the checksum');
    await rm(fifo); await writeFile(fifo, 'not the package');
    assert.equal((await fetchAgents(held, { claude: true, codex: false, agy: false })).status, 500, 'after the first ends a fetch runs again');
  }
  // The limit outlasts both downloads (agents.mjs 600 s each), and the desktop waits longer than the daemon.
  const { AGENTS_FETCH_MS } = await import('../apps/server/server.mjs');
  const perDownload = Number(/AbortSignal\.timeout\((\d+)\)/.exec(await readFile(path.join(root, 'scripts', 'agents.mjs'), 'utf8'))[1]);
  const desktop = Number(/'\/setup\/agents-fetch'[^\n]*undefined, (\d+)\)/.exec(await readFile(path.join(root, 'apps', 'desktop', 'main.mjs'), 'utf8'))[1]);
  assert.ok(AGENTS_FETCH_MS > 2 * perDownload && desktop > AGENTS_FETCH_MS, [perDownload, AGENTS_FETCH_MS, desktop].join(' '));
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

// U8, packaged: a packaged app sends resources/daemon (remote-install.mjs slimSource), never a fresh slimBundle. This lays that folder
// out the way the AppImage gets it: package-linux.mjs's daemon-extra (its extra files, then bundleDaemon for linux-x64), placed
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
  assert.match(packager, /bundleDaemon\(root, daemonExtra, 'linux-x64'\)/);
  for (const file of extras) { await mkdir(path.dirname(path.join(extra, file)), { recursive: true }); await cp(path.join(root, file), path.join(extra, file)); }
  await bundleDaemon(root, extra, 'linux-x64');
  const build = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8')).build;
  const entries = [...build.extraResources, ...build.linux.extraResources].filter((e) => e.to === 'daemon' || e.to.startsWith('daemon/'));
  for (const { from, to } of entries) {
    const source = from.startsWith('.build/daemon-extra') ? path.join(extra, from.slice('.build/daemon-extra'.length))
      : from === '.build/node-linux/bin/node' ? null : path.join(root, from);
    const dest = path.join(resources, to);
    await mkdir(path.dirname(dest), { recursive: true });
    if (!source) { await writeFile(dest, 'the bundled node\n'); continue; } // its own pinned binary, never sent
    // node_modules holds this computer's agent binaries (about 240 MiB): hard links, not a second copy in a 1 GiB /tmp.
    if (path.basename(from) === 'node_modules') { await mkdir(dest, { recursive: true }); assert.equal((await run('cp', ['-al', source + '/.', dest])).code, 0); continue; }
    await cp(source, dest, { recursive: true, filter: (f) => !path.relative(source, f).split(path.sep).includes('node_modules') });
  }
  const daemonFolder = path.join(resources, 'daemon');
  // What a packaged app's slimSource (remote-install.mjs, main.mjs's U8 install) gives: resources/daemon when agents.json is there,
  // else null (the full install).
  assert.deepEqual(await slimSource({ packaged: true, resources, temp: () => tmp }), { folder: daemonFolder });
  assert.equal(await slimSource({ packaged: true, resources: path.join(tmp, 'no-resources'), temp: () => tmp }), null);
  assert.ok(existsSync(path.join(daemonFolder, 'agents.json')), 'resources/daemon/agents.json');
  for (const own of ['node', 'node_modules/@openai/codex-linux-x64', 'node_modules/@anthropic-ai/claude-agent-sdk-linux-x64', 'scripts/teh.mjs'])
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
  assert.ok(!names(packaged).some((n) => /linux-x64\//.test(n)), 'this computer\'s agent binaries were sent');
  const started = await daemon(t, path.join(tmp, 'from-packaged', 'apps', 'server', 'main.mjs'));
  const health = await http({ socketPath: started.credentials.socketPath, headers: authenticated(started.credentials) });
  assert.equal(health.status, 200, JSON.stringify(health));
  console.log('P9_SLIM packaged ' + packaged.size + ' files, the same as the checkout\'s');
});

// The fetcher in a P9 folder; CAT-1i: with the agent catalog it reads, which SLIM ships with apps/server.
async function fetcherIn(folder) {
  for (const file of ['scripts/agents.mjs', 'apps/server/agents.mjs']) {
    await mkdir(path.dirname(path.join(folder, file)), { recursive: true }); await cp(path.join(root, file), path.join(folder, file));
  }
}

// A stand-in for registry.npmjs.org: P9_AGENTS_FROM, a folder of .tgz files, with the same check.
async function agentsStage(tamper, args = []) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'p9-agents-')), p9 = path.join(dir, 'p9'), from = path.join(dir, 'from');
  await mkdir(path.join(p9, 'scripts'), { recursive: true }); await mkdir(path.join(dir, 'pkg', 'package'), { recursive: true }); await mkdir(from);
  await fetcherIn(p9);
  await writeFile(path.join(dir, 'pkg', 'package', 'codex'), 'the binary\n');
  await writeFile(path.join(dir, 'pkg', 'package', 'package.json'), '{"version":"1.0.0-linux"}');
  assert.equal((await run('tar', ['-czf', path.join(from, 'codex-1.0.0-linux.tgz'), '-C', path.join(dir, 'pkg'), 'package'])).code, 0);
  const bytes = await readFile(path.join(from, 'codex-1.0.0-linux.tgz'));
  const integrity = 'sha512-' + createHash('sha512').update(tamper ? Buffer.concat([bytes, Buffer.from('x')]) : bytes).digest('base64');
  await writeFile(path.join(p9, 'agents.json'), JSON.stringify({ [process.platform + '-' + process.arch]: [{ folder: '@openai/codex-linux', url: 'https://registry.npmjs.org/@openai/codex/-/codex-1.0.0-linux.tgz', integrity }] }));
  const result = await run(process.execPath, [path.join(p9, 'scripts', 'agents.mjs'), ...args], { env: { ...process.env, P9_AGENTS_FROM: from } });
  return { ...result, dir, p9, from, modules: path.join(p9, 'node_modules') };
}

test('U8 agents.mjs: a package matching its pinned sha512 is installed for this machine', { skip, timeout: 30000 }, async () => {
  const s = await agentsStage(false);
  assert.equal(s.code, 0, s.out);
  assert.equal(await readFile(path.join(s.modules, '@openai', 'codex-linux', 'codex'), 'utf8'), 'the binary\n');
  assert.deepEqual((await readdir(s.modules)).filter((n) => n.startsWith('.agents-')), []);
});

test('U8 agents.mjs: a package that does not match its pin installs nothing and fails the install', { skip, timeout: 30000 }, async () => {
  const s = await agentsStage(true);
  assert.equal(s.code, 1, s.out);
  assert.match(s.out, /does not match its pinned checksum; nothing was installed/);
  assert.equal(existsSync(path.join(s.modules, '@openai')), false);
  assert.deepEqual((await readdir(s.modules)).filter((n) => n.startsWith('.agents-')), []);
});

// The slim install keeps the agents the old one had (install.sh --slim runs --keep), and the desktop
// fetches only the ones the owner picked once connected (POST /setup/agents-fetch runs agents.mjs claude and/or codex).
test('agents.mjs: fetches only the agents named, skips one already there, and --keep links the old install\'s instead of downloading', { skip, timeout: 30000 }, async () => {
  const s = await agentsStage(false, ['claude']);
  assert.equal(s.code, 0, s.out);
  assert.equal(existsSync(path.join(s.modules, '@openai')), false, 'codex was not picked');
  const again = (args, env = {}, cwd = s.p9) => run(process.execPath, [path.join(cwd, 'scripts', 'agents.mjs'), ...args], { env: { ...process.env, P9_AGENTS_FROM: s.from, ...env } });
  assert.equal((await again(['codex'])).code, 0);
  const binary = path.join(s.modules, '@openai', 'codex-linux', 'codex');
  assert.equal(await readFile(binary, 'utf8'), 'the binary\n');
  // Already there at its pinned version: nothing is read (an empty P9_AGENTS_FROM would fail a download).
  const empty = path.join(s.dir, 'empty'); await mkdir(empty);
  const skipped = await again([], { P9_AGENTS_FROM: empty });
  assert.equal(skipped.code, 0, skipped.out);
  // A new install beside it keeps the old one's, linked, with no download and none named.
  const next = path.join(s.dir, 'next');
  await mkdir(path.join(next, 'scripts'), { recursive: true });
  await fetcherIn(next); await cp(path.join(s.p9, 'agents.json'), path.join(next, 'agents.json'));
  const kept = await again(['--keep', s.p9], { P9_AGENTS_FROM: empty }, next);
  assert.equal(kept.code, 0, kept.out);
  assert.match(kept.out, /\(kept\)/);
  assert.equal((await stat(path.join(next, 'node_modules', '@openai', 'codex-linux', 'codex'))).ino, (await stat(binary)).ino);
  // --keep with nothing to keep fetches nothing.
  const none = path.join(s.dir, 'none');
  await mkdir(path.join(none, 'scripts'), { recursive: true });
  await fetcherIn(none); await cp(path.join(s.p9, 'agents.json'), path.join(none, 'agents.json'));
  assert.equal((await again(['--keep', empty], { P9_AGENTS_FROM: empty }, none)).code, 0);
  assert.equal(existsSync(path.join(none, 'node_modules', '@openai')), false);
});
