import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { cp, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import { root, daemon } from './helpers.mjs';
import { bundleDaemon } from '../scripts/bundle-daemon.mjs';

// B10: package-windows.mjs builds the installer's daemon folder with bundleDaemon; this builds the same layout and runs it,
// so a bundle that cannot start or load its adapters fails here before Windows CI.
// O71: CI jobs 132372666811 (#108) and #111's linux (2) sat on this file for 29 min with no result. Every wait here is
// bounded, so a stuck step fails with this test's name: the test, each child run, and the adapters (killed outright).
// A synchronous run blocks every timer until its child exits, so each one is killed with SIGKILL (SIGTERM can be ignored)
// and must exit 0: output printed before a timeout is not a pass.
test('B10: the bundled daemon is a few dozen files, starts, and its adapters answer from the bundled layout', { timeout: 180000 }, async (t) => {
  // Outside the repo, so nothing resolves from the workspace's node_modules.
  const out = await mkdtemp(path.join(os.tmpdir(), 'p9-bundle-'));
  t.after(() => rm(out, { recursive: true, force: true }));
  const notices = await bundleDaemon(root, out);
  const files = (await readdir(out, { recursive: true, withFileTypes: true })).filter((entry) => entry.isFile());
  // 0.1.3 shipped 26,028 files in daemon/node_modules; codex's binary package alone is about 46 of these.
  assert.ok(files.length < 100, files.length + ' files in the bundled daemon');

  const instance = await daemon(t, path.join(out, 'apps', 'server', 'main.mjs'));
  assert.ok(files.some((entry) => entry.name === 'mcp-relay.mjs'), 'the MCP relay is beside main.mjs');
  // No community widget folder: the board's build carries the built-in ones, and community_widget (mcp.mjs) knows them
  // from the built-in list inlined into main.mjs, so a folder on main that is not on the list installs from GitHub.
  assert.deepEqual(files.filter((e) => e.parentPath.includes(path.join(out, 'community'))).map((e) => e.name), [], 'no widget folder comes with the daemon');
  const builtIn = JSON.parse(await readFile(path.join(root, 'community', 'widgets', 'built-in.json'), 'utf8'));
  assert.ok((await readFile(path.join(out, 'apps', 'server', 'main.mjs'), 'utf8')).replace(/\s/g, '').includes(JSON.stringify(builtIn)), 'the built-in list is inlined');
  // The installed daemon folder also holds package.json, scripts/teh.mjs (package-windows.mjs, package-linux.mjs) and
  // packages/ (package.json extraResources); teh doctor run from there must load and reach the bundled daemon.
  await cp(path.join(root, 'package.json'), path.join(out, 'package.json'));
  await cp(path.join(root, 'scripts', 'teh.mjs'), path.join(out, 'scripts', 'teh.mjs'));
  await cp(path.join(root, 'packages'), path.join(out, 'packages'), { recursive: true });
  const doctor = spawnSync(process.execPath, [path.join(out, 'scripts', 'teh.mjs'), 'doctor', '--state', instance.state], { encoding: 'utf8', timeout: 30000, killSignal: 'SIGKILL' });
  assert.equal(doctor.status, 0, 'teh doctor from the daemon folder: ' + doctor.stderr.slice(-1000));
  assert.equal(JSON.parse(doctor.stdout).daemon.status, 'ok');
  // p9 doctor (scripts/doctor.mjs, copied beside teh.mjs by both packages) loads every module it imports from this folder.
  await cp(path.join(root, 'scripts', 'doctor.mjs'), path.join(out, 'scripts', 'doctor.mjs'));
  const loads = spawnSync(process.execPath, ['--input-type=module', '-e', `await import(${JSON.stringify(pathToFileURL(path.join(out, 'scripts', 'doctor.mjs')).href)})`], { encoding: 'utf8', timeout: 30000 });
  assert.equal(loads.status, 0, 'p9 doctor loads from the daemon folder: ' + loads.stderr.slice(-1000));
  for (const name of ['hono', 'ws', '@simplewebauthn/server', '@agentclientprotocol/sdk', 'zod']) assert.match(notices, new RegExp('\n## ' + name + '@'), name + ' notice');
  for (const section of notices.split('\n## ').slice(1)) assert.match(section, /\n### /, section.split('\n')[0] + ' has no licence text');

  const modules = path.join(out, 'node_modules');
  const home = await mkdtemp(path.join(os.tmpdir(), 'p9-bundle-home-'));
  // CI #159 linux (0): removing home failed with ENOTEMPTY on .codex/.tmp. node:test runs after hooks in the order they
  // were added and stops at the first that throws, so the rm ran before the adapters' kill (which nothing waited for), and
  // when it threw the kill never ran and the adapters held the run open. codex-acp also starts `codex app-server` as its own
  // child, which a kill of the adapter leaves running with this HOME. So each adapter gets its own process group, and one
  // hook kills every group and waits until none of its processes is left (a zombie writes nothing) before home is removed.
  // Elsewhere (no /proc; B10 runs only on the Linux CI shards) the hook kills each adapter and waits for its exit first.
  // ponytail: off Linux an adapter's own children are not waited for.
  const linux = process.platform === 'linux', groups = [], children = [];
  const left = (group) => readdirSync('/proc').filter((pid) => /^\d+$/.test(pid)).filter((pid) => {
    try { const stat = readFileSync(`/proc/${pid}/stat`, 'utf8'), [state, , pgrp] = stat.slice(stat.lastIndexOf(')') + 2).split(' '); return state !== 'Z' && Number(pgrp) === group; } catch { return false; }
  });
  t.after(async () => {
    for (const child of linux ? [] : children) if (child.exitCode === null && child.signalCode === null) {
      const exited = once(child, 'exit');
      child.kill('SIGKILL');
      await exited;
    }
    for (const group of groups) try { process.kill(-group, 'SIGKILL'); } catch {}
    for (let i = 0; groups.some((group) => left(group).length); i++) {
      if (i === 100) throw new Error('adapter processes still running 10 s after SIGKILL: ' + groups.flatMap(left).join(' ') + '; home left at ' + home);
      await sleep(100);
    }
    await rm(home, { recursive: true, force: true });
  });
  // P9 ships no codex: codex-acp gets CODEX_PATH (as chat.mjs sets it), here a stand-in app-server that answers each
  // request with an empty result, enough for initialize.
  const codex = path.join(home, 'codex');
  await writeFile(codex, `#!${process.execPath}\nrequire('readline').createInterface({ input: process.stdin }).on('line', (l) => { const m = JSON.parse(l); if (m.id !== undefined && m.method) process.stdout.write(JSON.stringify({ id: m.id, result: {} }) + '\\n'); });\n`, { mode: 0o755 });
  for (const adapter of ['claude-agent-acp', 'codex-acp']) {
    const child = spawn(process.execPath, [path.join(modules, '@agentclientprotocol', adapter, 'dist', 'index.js')], { env: { PATH: process.env.PATH, HOME: home, CODEX_PATH: codex }, detached: linux });
    if (linux) groups.push(child.pid); else children.push(child);
    let output = '', errors = '';
    child.stderr.on('data', (chunk) => { errors += chunk; });
    await new Promise((resolve) => {
      child.stdout.on('data', (chunk) => { output += chunk; if (output.includes('\n')) resolve(); });
      child.once('exit', resolve);
      setTimeout(resolve, 15000).unref();
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: 1, clientCapabilities: {} } }) + '\n');
    });
    assert.equal(JSON.parse(output.split('\n')[0]).result?.agentInfo?.name, '@agentclientprotocol/' + adapter, adapter + ' said: ' + output.slice(0, 500) + errors.slice(-500));
  }
  // claude-usage.mjs (the Claude 5 h meter) imports the SDK by path from the adapter's folder: 0.1.6's Windows build
  // shipped without sdk.mjs and the meter showed a dash.
  const claudeDist = path.join(modules, '@agentclientprotocol', 'claude-agent-acp', 'dist');
  await writeFile(path.join(claudeDist, 'probe-sdk.mjs'), "import { createRequire } from 'node:module';\n"
    + "const sdk = await import(createRequire(import.meta.url).resolve('@anthropic-ai/claude-agent-sdk'));\n"
    + "console.log(typeof sdk.query);\n");
  const sdkProbe = spawnSync(process.execPath, [path.join(claudeDist, 'probe-sdk.mjs')], { encoding: 'utf8', timeout: 30000, killSignal: 'SIGKILL' });
  assert.ok(!sdkProbe.error && sdkProbe.status === 0, 'probe-sdk: ' + (sdkProbe.error?.message ?? 'exit ' + sdkProbe.status + ' ' + sdkProbe.signal) + ' ' + sdkProbe.stderr.slice(-500));
  assert.equal(sdkProbe.stdout.trim(), 'function', sdkProbe.stderr);
});
