// PD-2 (second half): the update's pnpm install (plus Electron's download settings, INSTALL_NAMES) and the phone's Rebuild + reload start with childEnv() plus child-env.mjs's
// TOOL_NAMES, not the daemon's whole environment. A token the daemon holds (npm_config__authToken) or a GIT_DIR from a
// git hook stays behind; the owner's proxy (HTTPS_PROXY) still reaches pnpm. The agents fetch (setup-routes.mjs) runs only in
// a daemon bundle (agents.json beside it; slim-bundle.test.mjs drives it), so here its list is read from the source.
import test from 'node:test';
import assert from 'node:assert/strict';
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { chromium } from '@playwright/test';
import { remoteDaemon, passkeyDevice, enrollDevice } from './helpers.mjs';
import { createUpdate } from '../apps/server/update.mjs';
import * as childEnvModule from '../apps/server/child-env.mjs';

const skip = process.platform === 'win32' ? 'the update and the rebuild are Linux only' : false;
const PLANTED = { npm_config__authToken: 'planted-token', GIT_DIR: '/nonexistent/planted-git-dir', HTTPS_PROXY: 'http://127.0.0.1:9',
  P9_GITHUB_TOKEN: 'planted-github', P9_MCP_TOKEN: 'planted-mcp' };
// The Electron download's own settings (child-env.mjs INSTALL_NAMES): only the update's pnpm install gets them.
const ELECTRON = { ELECTRON_GET_USE_PROXY: '1', ELECTRON_MIRROR: 'http://127.0.0.1:9/mirror/', ELECTRON_NIGHTLY_MIRROR: 'http://127.0.0.1:9/nightly/',
  ELECTRON_CUSTOM_DIR: '{{ version }}', ELECTRON_CUSTOM_FILENAME: 'electron.zip', electron_config_cache: '/h/cache', electron_use_remote_checksums: '1' };
// A node stand-in (no shell) that writes the environment it was given to `out` and fails, so nothing builds for real.
async function standIn(file, out) {
  await writeFile(file, '#!' + process.execPath + '\nrequire("fs").writeFileSync(' + JSON.stringify(out) + ', JSON.stringify({ ...process.env, STANDIN_ARGS: process.argv.slice(2).join(" ") })); process.exit(1);\n');
  await chmod(file, 0o755);
}
// The JSON in `out` once it exists and `done` holds (a file read mid-write counts as not there yet).
const seen = async (out, done = () => true, what = 'the stand-in never ran') => {
  for (let end = Date.now() + 30000; Date.now() < end; await new Promise((r) => setTimeout(r, 100))) {
    const value = await readFile(out, 'utf8').then(JSON.parse).catch(() => null);
    if (value && done(value)) return value;
  }
  assert.fail(what);
};
const check = (env, what) => {
  assert.equal(env.npm_config__authToken, undefined, what + ': the daemon\'s npm token stayed behind');
  assert.equal(env.GIT_DIR, undefined, what + ': the daemon\'s GIT_DIR stayed behind');
  for (const name of ['P9_GITHUB_TOKEN', 'P9_MCP_TOKEN']) assert.equal(env[name], undefined, what + ': the daemon\'s ' + name + ' stayed behind');
  assert.equal(env.HTTPS_PROXY, PLANTED.HTTPS_PROXY, what + ': the owner\'s proxy reached it');
};

test('the update\'s pnpm install gets childEnv() plus the install names: no npm token, no GIT_DIR, the proxy and Electron\'s download settings kept', { skip, timeout: 75000 }, async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'p9-toolenv-'));
  const source = path.join(dir, 'share', 'source'), bin = path.join(dir, 'bin'), out = path.join(dir, 'pnpm-env.json');
  const saved = { ...process.env };
  t.after(async () => { for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key]; Object.assign(process.env, saved); await rm(dir, { recursive: true, force: true }); });
  // A desktop checkout (Electron's dist is there), so the install runs Electron's install script.
  for (const [name, text] of Object.entries({ 'package.json': JSON.stringify({ version: '0.1.0' }), 'pnpm-lock.yaml': '', 'apps/server/main.mjs': '', 'node_modules/electron/dist/version': '' })) {
    await mkdir(path.dirname(path.join(source, name)), { recursive: true });
    await writeFile(path.join(source, name), text);
  }
  await mkdir(bin);
  await standIn(path.join(bin, 'pnpm'), out);
  const src = path.join(dir, 'src', 'p9');
  await mkdir(src, { recursive: true });
  await writeFile(path.join(src, 'package.json'), JSON.stringify({ version: '0.2.0' }));
  const tarball = path.join(dir, 'p9.tar.gz');
  execFileSync('tar', ['-czf', tarball, '-C', path.dirname(src), 'p9']);
  const data = await readFile(tarball);
  // The daemon's own environment: systemd's INVOCATION_ID (an update needs it), the stand-in first on PATH, and the planted names.
  Object.assign(process.env, { INVOCATION_ID: 'test', PATH: bin + path.delimiter + process.env.PATH }, PLANTED, ELECTRON);
  const update = createUpdate({ ownership: path.join(dir, 'own'), state: path.join(dir, 'state'), chat: {}, lifecycle: {}, version: '0.1.0', root: source });
  const id = randomUUID();
  assert.equal((await update.part(id, { offset: 0, data: data.toString('base64') })).status, 200);
  assert.equal((await update.commit(id, { version: '0.2.0', bytes: data.length, sha256: createHash('sha256').update(data).digest('hex') })).status, 202);
  const env = await seen(out);
  // The stand-in wrote `out` before it exited: after that the update still writes its log, removes its tree beside the
  // source and rewrites last-try.json, all inside `dir`. Clean-up waits for that last write, or its rm races them (ENOTEMPTY);
  // waiting before the asserts keeps a failing assert from racing it too.
  await seen(path.join(dir, 'own', 'update', 'last-try.json'), (last) => last.phase === 'failed', 'the update never settled');
  assert.equal(env.STANDIN_ARGS, 'install --frozen-lockfile', 'update: the desktop install runs scripts (no --ignore-scripts)');
  check(env, 'update');
  for (const [name, value] of Object.entries(ELECTRON)) assert.equal(env[name], value, 'update: the install keeps ' + name);
  assert.equal(env.CI, '1', 'update: CI=1 as before');
  console.log('PASS tool child env: the update\'s pnpm install got no npm_config__authToken, GIT_DIR, P9_GITHUB_TOKEN or P9_MCP_TOKEN; HTTPS_PROXY, CI=1 and ' + Object.keys(ELECTRON).join(', ') + ' reached it');
});

test('the phone\'s Rebuild + reload gets childEnv() plus the tool names: no npm token, no GIT_DIR, the proxy kept', { skip, timeout: 120000 }, async (t) => {
  let out;
  const server = await remoteDaemon(t, { setup: async (paths) => {
    out = path.join(paths.directory, 'build-env.json');
    const file = path.join(paths.directory, 'build');
    await standIn(file, out);
    return { env: { ...PLANTED, ...ELECTRON, P9_BUILD: file } };
  } });
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const session = await enrollDevice(server, await passkeyDevice(browser, server, 'phone'));
  const built = await server.remote('/rebuild', { method: 'POST', session, body: {} });
  assert.equal(built.status, 500, 'the stand-in fails on purpose');
  const env = await seen(out);
  check(env, 'rebuild');
  for (const name of Object.keys(ELECTRON)) assert.equal(env[name], undefined, 'rebuild: ' + name + ' is the update install\'s alone');
  console.log('PASS tool child env: the rebuild got no npm_config__authToken, GIT_DIR, P9_GITHUB_TOKEN, P9_MCP_TOKEN or Electron download settings; HTTPS_PROXY reached it');
});

// CI on the first head: the fetch was given TOOL_NAMES alone, so scripts/agents.mjs lost P9_AGENTS_FROM, went for the real
// download, and slim-bundle.test.mjs hung on its FIFO. Whatever list the fetch's start names must keep every P9_* name the
// script reads, and still drop the planted token and GIT_DIR.
test('the agents fetch keeps the P9_* names scripts/agents.mjs reads, and drops the npm token and GIT_DIR', async () => {
  const route = await readFile(new URL('../apps/server/setup-routes.mjs', import.meta.url), 'utf8');
  const start = route.slice(route.indexOf("'/setup/agents-fetch'"));
  const list = /execFile\(process\.execPath, \[script[^\n]*env: childEnv\(process\.env, process\.platform, (\w+)\)/.exec(start)?.[1];
  assert.ok(list && Array.isArray(childEnvModule[list]), 'the fetch starts with childEnv() and a list child-env.mjs exports: ' + list);
  const script = await readFile(new URL('../scripts/agents.mjs', import.meta.url), 'utf8');
  const reads = [...new Set([...script.matchAll(/process\.env\.(P9_\w+)/g)].map(([, name]) => name))];
  assert.ok(reads.includes('P9_AGENTS_FROM'), 'agents.mjs reads P9_AGENTS_FROM');
  const source = { HOME: '/h', PATH: '/usr/bin', ...PLANTED, ...Object.fromEntries(reads.map((name) => [name, '/from'])) };
  const env = childEnvModule.childEnv(source, 'linux', childEnvModule[list]);
  for (const name of reads) assert.equal(env[name], '/from', 'the fetch keeps ' + name);
  check(env, 'agents fetch');
  console.log('PASS tool child env: the agents fetch keeps ' + reads.join(', ') + ' and HTTPS_PROXY, drops the npm token, GIT_DIR, P9_GITHUB_TOKEN and P9_MCP_TOKEN');
});
