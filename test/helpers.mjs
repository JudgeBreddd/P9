import { mkdtemp, mkdir, open, readFile, writeFile } from 'node:fs/promises';
import { constants as fsConstants, readdirSync, rmSync, statSync } from 'node:fs';
import { spawn, execFileSync } from 'node:child_process';
import { once } from 'node:events';
import net from 'node:net';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { request } from 'node:http';
import { randomUUID } from 'node:crypto';

export const root = fileURLToPath(new URL('../', import.meta.url));
// The shell has drawn what waits on you: bell items from loaded data on a visible bell. One render (renderCards) writes the
// count from the loaded chats, waiting items and the setup row. data-items leaves out kept alerts (a remote-update alert can
// come before the data has loaded), so an alert alone never passes this.
export const shellReadyCheck = () => Number(document.querySelector('#rBell')?.dataset.items) > 0 && document.querySelector('#rBell').checkVisibility({ visibilityProperty: true });
// The Set up row in the Notification Center (setup not done): open the bell, then the row, which opens the setup wizard.
export const welcomeRow = (page) => page.locator('#mdlBody .mlist [data-i]', { hasText: 'Set up · ' });
export async function welcomeFromBell(page, opts = {}) {
  await page.locator('#rBell').click(opts);
  await welcomeRow(page).click(opts);
}
export const shellReady = (page, opts) => page.waitForFunction(shellReadyCheck, null, opts);
// D13: a profile seeded with a desktop's files (p9-settings.json) looks updated from an older P9, and the what's-new popup
// would cover the window. Tests that seed one mark this version as already run.
export const versionSeen = async (profile) => writeFile(path.join(profile, 'p9-version.txt'), JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8')).version);
// The daemon's socket is state/daemon.sock under this folder, and Linux takes 107 bytes at most. A long TMPDIR (a P9 chat's
// is about 63 characters, plus the runner's per-file folder) goes past that, so the folder moves to a short base then.
const moved = new Set();
export async function fixture() {
  let base = os.tmpdir();
  if (process.platform !== 'win32' && Buffer.byteLength(path.join(base, 'p9-test-XXXXXX', 'state', 'daemon.sock')) > 107) {
    base = process.env.XDG_RUNTIME_DIR || '/tmp';
  }
  const directory = await mkdtemp(path.join(base, 'p9-test-'));
  // Outside TMPDIR the runner's per-file sweep misses it, and some tests leave their fixture to that sweep: remove it at exit.
  if (base !== os.tmpdir()) {
    if (!moved.size) {
      process.once('exit', () => { for (const d of moved) try { rmSync(d, { recursive: true, force: true }); } catch {} });
      // A killed run skips that, and the base may be RAM (/run/user): a fixture folder over a week old there is a leftover.
      for (const name of readdirSync(base)) {
        const old = path.join(base, name);
        if (name.startsWith('p9-test-')) try { if (statSync(old).mtimeMs < Date.now() - 7 * 86400000) rmSync(old, { recursive: true, force: true }); } catch {}
      }
    }
    moved.add(directory);
  }
  const workspace = path.join(directory, 'workspace');
  const state = path.join(directory, 'state');
  const recovery = path.join(directory, 'recovery');
  await mkdir(workspace);
  await mkdir(recovery, { mode: 0o700 });
  await writeFile(path.join(workspace, 'note.txt'), 'original');
  return { directory, workspace, state, recovery };
}
// The nightly's Dev Focus tests (O293): a daemon that runs the editor host needs the user bus, since the host starts in a
// systemd-run --user scope. startDaemon's clean env drops it, so those daemons pass it on with this; the rest stay without.
// The daemon's ledger in a fixture home: its ownership folder as main.mjs picks it on each platform.
export const ledgerPath = (instance) => path.join(instance.directory, ...(process.platform === 'win32' ? ['local-app-data', 'P9'] : ['.local', 'state', 'p9-foundation']), 'p9.db');
export const userBus = () => Object.fromEntries(['XDG_RUNTIME_DIR', 'DBUS_SESSION_BUS_ADDRESS'].flatMap(k => process.env[k] ? [[k, process.env[k]]] : []));
// Ends a child process with SIGTERM, escalating to SIGKILL after ms, and fails with the PID if exit still never arrives.
export async function stopChild(child, ms = 10000, killMs = 5000) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  let termTimer, killTimer;
  const exited = once(child, 'exit');
  try {
    try { child.kill('SIGTERM'); } catch {}
    await Promise.race([
      exited,
      new Promise((_, reject) => {
        termTimer = setTimeout(() => {
          try { child.kill('SIGKILL'); } catch {}
          killTimer = setTimeout(() => reject(new Error(`stopChild: child ${child.pid} did not exit after SIGKILL (${killMs} ms)`)), killMs);
        }, ms);
      }),
    ]);
  } finally {
    clearTimeout(termTimer);
    clearTimeout(killTimer);
    exited.catch(() => {});
  }
}
// Ends a Playwright-launched Electron app bounded: close() has no limit of its own, so a hung close would hold the
// test until its own timeout, and a rejecting close in a finally would replace the test's real failure — race it
// against 15 s and clear that timer once it settles (it must not outlive a good close), then wait for the process to
// actually be gone before the caller's cleanup runs: kill() only signals, and a profile removed or a daemon stopped
// around a child still writing is the race this closes.
export async function closeApp(app, ms = 15000) {
  const proc = app.process();
  let late;
  try {
    await Promise.race([Promise.resolve().then(() => app.close()).catch(() => {}),
      new Promise((resolve) => { late = setTimeout(resolve, ms); })]);
  } finally { clearTimeout(late); }
  await stopChild(proc).catch(() => {});
}
export async function daemon(t, entry = 'apps/server/main.mjs', nested = false, setup) {
  const fixturePaths = await fixture();
  if (nested) {
    fixturePaths.workspace = path.join(fixturePaths.workspace, 'root');
    await mkdir(fixturePaths.workspace);
    await writeFile(path.join(fixturePaths.workspace, 'note.txt'), 'original');
  }
  const extra = setup ? await setup(fixturePaths) : {};
  return startDaemon(t, entry, fixturePaths, extra);
}
// A second daemon on the same home (same ledger) after the first was stopped or killed; runtime state is fresh.
export async function restart(t, instance, name) {
  return startDaemon(t, 'apps/server/main.mjs', { ...instance, state: path.join(instance.directory, name) }, instance.extra);
}
async function startDaemon(t, entry, fixturePaths, extra) {
  const daemonArgs = [process.execPath, '--import', './test/home-fixture.mjs', entry, '--workspace', fixturePaths.workspace,
    '--state', fixturePaths.state, '--recovery', fixturePaths.recovery, ...(extra.args ?? [])];
  const windows = process.platform === 'win32';
  if (windows) {
    await mkdir(path.join(fixturePaths.directory, 'local-app-data'), { recursive: true });
    await mkdir(path.join(fixturePaths.directory, 'roaming-app-data'), { recursive: true }); // a setup may have made it
  }
  const command = windows ? 'powershell.exe' : daemonArgs.shift();
  const inherited = windows ? Object.fromEntries(['SystemRoot', 'WINDIR', 'COMSPEC', 'PATHEXT', 'USERPROFILE', 'USERNAME',
    'TEMP', 'TMP', 'ProgramData'].flatMap((key) => process.env[key] === undefined ? [] : [[key, process.env[key]]])) : {};
  // O345: TMPDIR/TEMP/TMP too. The clean env dropped them, so every parallel test daemon wrote its temp files (usage
  // reads, shell snapshots, scratch folders) into the real /tmp, which a run never empties, instead of this file's
  // per-file folder (tmp-per-file.mjs), which is removed when the file ends. Passed on only when the test process has
  // one; extra.env still overrides.
  const tmp = Object.fromEntries(['TMPDIR', 'TEMP', 'TMP'].flatMap((key) => process.env[key] === undefined ? [] : [[key, process.env[key]]]));
  const environment = { ...inherited, ...tmp, PATH: extra.path ?? process.env.PATH, ...extra.env, P9_TEST_HOME: fixturePaths.directory,
    XDG_STATE_HOME: fixturePaths.directory, ...(windows ? { LOCALAPPDATA: path.join(fixturePaths.directory, 'local-app-data'),
      APPDATA: path.join(fixturePaths.directory, 'roaming-app-data') } : {}) };
  const payload = Buffer.from(JSON.stringify({ argv: daemonArgs, env: environment })).toString('base64');
  const args = windows ? ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File',
    path.join(root, 'scripts', 'windows-host.ps1'), '-Mode', 'Daemon', '-Payload', payload] : daemonArgs;
  const child = spawn(command, args, { cwd: root,
    env: environment, stdio: ['ignore', 'pipe', 'pipe', 'ipc'] });
  let output = '', errors = '';
  child.stdout.on('data', (chunk) => { output += chunk; });
  child.stderr.on('data', (chunk) => { errors += chunk; });
  const said = () => `\nstdout: ${output.slice(-2000)}\nstderr: ${errors.slice(-2000)}`;
  const ready = new Promise((resolve, reject) => {
    // Windows pays three PowerShell starts (host, folder ACL check, pipe lock) and an Add-Type compile before P9_READY.
    // Linux had 5 s until CI job 129295763700 (shard 4): 14 starts that had written p9.db, with no error and no exit, missed it
    // in one busy minute. Only a start that fails waits longer.
    const timer = setTimeout(() => reject(new Error('daemon-timeout' + said() + stuck(child.pid, fixturePaths.directory))),
      20000);
    // O345: 'close', not 'exit' — the stdio streams have drained by then, so a failed start's message carries its whole
    // output: a P9_START_FAILED_CODE EADDRINUSE line can land after 'exit' fires (and remoteDaemon retries on it). A
    // daemon that said P9_READY and then died resolves here first, so this reject is its no-op.
    child.once('close', (code) => { clearTimeout(timer); reject(new Error(`daemon-exit-${code}` + said())); });
    child.stdout.on('data', () => { if (output.includes('P9_READY')) { clearTimeout(timer); resolve(); } });
  });
  // A daemon that ignores SIGTERM would hold this test's result line back forever (probe run 2026-10-23-134527): SIGKILL after 10 s.
  // O345: t.after hooks run in registration order (probed on this node: first-registered first), so a cleanup registered
  // after this one — openFirst's app close, remoteDaemon's /stop-all for its tmux servers and windows — ran against a
  // daemon this hook had already killed. One hook: whatever must stop while the daemon still answers registers on
  // beforeStop and runs first. Each callback bounds itself (the existing ones do: http()'s timeout, openFirst's 15 s
  // race) and is best-effort, so a failed one cannot leave the daemon alive.
  const beforeStop = [];
  // Each callback is caught around its own await — a synchronous throw (Promise.resolve(stop()) called stop before
  // any catch existed) used to skip the later callbacks — and the stop itself sits in a finally, so nothing above
  // can leave the daemon alive.
  t.after(async () => { try { for (const stop of beforeStop) { try { await stop(); } catch {} } } finally { await stopChild(child); } });
  await ready;
  const credentials = JSON.parse(await readFile(path.join(fixturePaths.state, 'desktop.json'), 'utf8'));
  return { ...fixturePaths, child, credentials, extra, beforeStop: (stop) => beforeStop.push(stop) };
}

// Where a start hung: the files the daemon wrote (how far it got; this path has no log file) and, on Windows, every
// process under the host with its CPU time and command line (runs 39732594547 and 39736142911 printed nothing in 20 s).
function stuck(pid, directory) {
  let text = '\nfiles: ' + readdirSync(directory, { recursive: true }).join(', ');
  if (process.platform !== 'win32') return text;
  const script = `$all = Get-CimInstance Win32_Process; $tree = @(${pid}); do { $n = $tree.Count; $tree = @($tree + ($all | `
    + `Where-Object { $tree -contains $_.ParentProcessId } | ForEach-Object ProcessId) | Select-Object -Unique) } while ($tree.Count -gt $n); `
    + `$all | Where-Object { $tree -contains $_.ProcessId } | ForEach-Object { $c = "$($_.CommandLine)"; 'proc ' + $_.ProcessId + ' <- ' + `
    + `$_.ParentProcessId + ' cpu ' + [int](($_.KernelModeTime + $_.UserModeTime) / 1e7) + ' s: ' + $c.Substring(0, [Math]::Min(300, $c.Length)) }`;
  try {
    text += '\n' + execFileSync('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script], { encoding: 'utf8', timeout: 30000 });
  } catch (error) { text += '\nprocess list failed: ' + error.message; }
  return text;
}

async function freePort() {
  const probe = net.createServer().listen(0, '127.0.0.1');
  await once(probe, 'listening');
  const { port } = probe.address();
  await new Promise((resolve) => probe.close(resolve));
  return port;
}

export async function remoteDaemon(t, extra = {}) {
  // O345: freePort's port is only free until its probe closes it, so a parallel file's daemon can take the port before
  // this one binds it (the daemon refuses port 0, so it cannot pick and report its own). The daemon answers with
  // P9_START_FAILED_CODE EADDRINUSE, which startDaemon now reports from drained stdio; retry on that with a fresh
  // port. extra.port pins the first attempt (the retry's test); a retry always takes a fresh port.
  let port, origin, host, instance;
  for (let attempt = 0; ; attempt++) {
    port = !attempt && extra.port !== undefined ? extra.port : await freePort();
    origin = 'http://app.p9.localhost:' + port;
    host = 'app.p9.localhost:' + port;
    const tmux = 'p9t-' + randomUUID().slice(0, 8);
    try {
      instance = await daemon(t, undefined, false, async (paths) => {
        const configured = extra.setup ? await extra.setup(paths) : {};
        return { ...configured, args: ['--remote-port', String(port), '--remote-origin', origin, '--tmux-socket', tmux,
          ...(configured.args ?? []), ...(extra.args ?? [])] };
      });
      break;
    } catch (error) {
      // Retry only the daemon's own failed start on a taken port — the exact P9_START_FAILED_CODE EADDRINUSE marker
      // on a daemon-exit rejection — never an error from this file's setup, or a timeout, that merely mentions the
      // code in its diagnostic text.
      const lostPort = /^Error: daemon-exit-/.test(String(error)) && String(error).includes('P9_START_FAILED_CODE EADDRINUSE');
      if (attempt >= 2 || !lostPort) throw error;
    }
  }
  const desk = async (route, method = 'GET', body) => {
    const result = await http({ socketPath: instance.credentials.socketPath, route, method,
      headers: { ...authenticated(instance.credentials), ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body) });
    let parsed;
    try { parsed = JSON.parse(result.text); } catch {}
    return { ...result, body: parsed };
  };
  // O345: this was a t.after of its own, which (hooks run in registration order) ran after startDaemon's hook had
  // already stopped the daemon — it called a daemon already killed, and the tmux servers and windows it was to stop
  // stayed for the rest of the shard. Inside the daemon's own hook it runs before the stop, while it still answers.
  instance.beforeStop(() => desk('/stop-all', 'POST').catch(() => {}));
  const remote = async (route, { method = 'GET', session, body, headers = {} } = {}) => {
    const result = await http({ port, route, method, body: body === undefined ? undefined : JSON.stringify(body),
      headers: { host, origin, ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        ...(session ? { cookie: 'p9s=' + session.token, 'x-p9-csrf': session.csrf } : {}), ...headers } })
      .catch((error) => { throw new Error(method + ' ' + route + ': ' + error.message); });
    let parsed;
    try { parsed = JSON.parse(result.text); } catch {}
    return { ...result, body: parsed };
  };
  return { ...instance, port, origin, host, desk, remote };
}

export async function passkeyDevice(browser, server, name, contextOptions = {}) {
  const context = await browser.newContext(contextOptions);
  const page = await context.newPage();
  const cdp = await context.newCDPSession(page);
  await cdp.send('WebAuthn.enable');
  await cdp.send('WebAuthn.addVirtualAuthenticator', { options: { protocol: 'ctap2', transport: 'internal',
    hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } });
  await page.goto(server.origin + '/login');
  return { name, page, context };
}

const ceremony = (page, kind, options, rpID = null) => page.evaluate(async ({ kind, o, rpID }) => {
  const bytes = (text) => Uint8Array.from(atob(text.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
  const text = (buffer) => btoa(String.fromCharCode(...new Uint8Array(buffer))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const credential = kind === 'create'
    ? await navigator.credentials.create({ publicKey: { ...o, rp: rpID ? { ...o.rp, id: rpID } : o.rp, challenge: bytes(o.challenge),
      user: { ...o.user, id: bytes(o.user.id) }, excludeCredentials: [] } })
    : await navigator.credentials.get({ publicKey: { ...o, challenge: bytes(o.challenge), allowCredentials: [] } });
  const r = credential.response;
  const response = { clientDataJSON: text(r.clientDataJSON) };
  if (r.attestationObject) Object.assign(response, { attestationObject: text(r.attestationObject), transports: r.getTransports() });
  else Object.assign(response, { authenticatorData: text(r.authenticatorData), signature: text(r.signature), userHandle: r.userHandle ? text(r.userHandle) : undefined });
  return { id: credential.id, rawId: text(credential.rawId), type: credential.type, response, clientExtensionResults: credential.getClientExtensionResults() };
}, { kind, o: options, rpID });
export const createPasskey = (page, options, rpID) => ceremony(page, 'create', options, rpID);
export const assertPasskey = (page, options) => ceremony(page, 'get', options);
export const remoteSession = (result) => ({ token: /p9s=([^;]+)/.exec(result.headers['set-cookie']?.[0] ?? '')?.[1], csrf: result.body?.csrf });

export async function askEnrollment(server, name) {
  const asked = await server.remote('/auth/enroll', { method: 'POST', body: { name } });
  assert.equal(asked.status, 201, asked.text);
  return asked.body.enrollment;
}
export async function enrollDevice(server, dev) {
  const id = await askEnrollment(server, dev.name);
  assert.equal((await server.desk('/devices/enrollments/' + id + '/approve', 'POST')).status, 200);
  const options = await server.remote('/auth/enroll/' + id + '/options', { method: 'POST' });
  assert.equal(options.status, 200, options.text);
  const verified = await server.remote('/auth/enroll/' + id + '/verify', { method: 'POST', body: await createPasskey(dev.page, options.body.options) });
  assert.equal(verified.status, 201, verified.text);
  return { ...remoteSession(verified), device: verified.body.device };
}
export async function loginDevice(server, dev) {
  const options = await server.remote('/auth/login/options', { method: 'POST' });
  assert.equal(options.status, 200, options.text);
  const response = await assertPasskey(dev.page, options.body.options);
  const result = await server.remote('/auth/login/verify', { method: 'POST', body: response });
  return { result, response, ...remoteSession(result) };
}
export function http({ socketPath, port, route = '/health', method = 'GET', headers = {}, body, timeout = 10000 }) {
  return new Promise((resolve, reject) => {
    // Every mutation carries an operation ID (phase 6); a test that is about operation IDs sets its own.
    if (!['GET', 'HEAD', 'OPTIONS'].includes(method) && !Object.hasOwn(headers, 'x-p9-op')) headers = { ...headers, 'x-p9-op': randomUUID() };
    // A fresh connection each time: lock and revoke destroy a device's sockets, and a pooled one could be reused mid-close.
    const req = request({ agent: false,...(socketPath ? { socketPath } : { hostname: '127.0.0.1', port }),
      path: route, method, headers, timeout }, (res) => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => { text += chunk; });
      res.on('end', () => resolve({ status: res.statusCode, text, headers: res.headers }));
      // O345: a response cut after its headers (the daemon dying mid-body: FIN before the content-length is reached)
      // settles nowhere — no 'end', no request 'error'; the abort lands on the response, which nobody was listening to.
      // Reject the moment the response says it ended early. After 'end' both are no-ops (the promise has settled).
      res.on('error', reject);
      res.on('close', () => reject(new Error('response closed before end')));
    });
    req.on('error', reject);
    req.on('timeout', () => req.destroy(new Error(`timeout: ${method} ${route} had no answer in ${timeout} ms`)));
    req.end(body);
  });
}
// Linux CI hang (OPEN-ITEMS, no ID; run 44201371127 linux (6)): writeFile on a FIFO blocks a libuv thread until a reader
// opens it, and no test timeout or after hook can end that wait, so the file's process outlived U8 by 960 s with no child
// left. A non-blocking open answers ENXIO while no reader has the FIFO open, so this waits on a timer and fails by ms.
// ponytail: one non-blocking write; data past the pipe's 64 KiB buffer fails with EAGAIN (loud, not a hang).
export async function writeFifo(fifo, data, ms = 30000) {
  for (const end = Date.now() + ms; ; await new Promise((r) => setTimeout(r, 50))) {
    const file = await open(fifo, fsConstants.O_WRONLY | fsConstants.O_NONBLOCK).catch((error) => {
      if (error.code !== 'ENXIO' || Date.now() > end) throw Object.assign(error, { message: 'no reader opened ' + fifo + ' in ' + ms + ' ms: ' + error.message });
    });
    if (file) { try { return await file.writeFile(data); } finally { await file.close(); } }
  }
}
export function authenticated(credentials) {
  return { host: 'p9.local', origin: 'http://p9.local', cookie: `p9=${credentials.cookie}`, 'x-p9-csrf': credentials.csrf };
}
export function externalEdit(file, kind = 'write') {
  execFileSync(process.execPath, ['--input-type=module', '-e', `
    import { writeFileSync, renameSync, unlinkSync, symlinkSync } from 'node:fs';
    const [file, kind] = process.argv.slice(1);
    if (kind === 'replace') { writeFileSync(file + '.agent', 'competing'); renameSync(file + '.agent', file); }
    else if (kind === 'symlink') { unlinkSync(file); symlinkSync(file + '.outside', file); }
    else writeFileSync(file, 'competing');
  `, file, kind], { env: { PATH: process.env.PATH } });
}

// A terminal socket's key frames start with the newest lease the daemon sent, as the phone's do (threat model
// surface 13). keys(text, lease) sends with an older lease when given one.
export function leased(ws) {
  let lease = null;
  ws.on('message', (data, binary) => { if (!binary) try { lease = Buffer.from(JSON.parse(String(data)).lease, 'hex'); } catch {} });
  return {
    lease: () => lease,
    async keys(text, use) {
      for (let i = 0; i < 100 && !lease; i++) await new Promise((resolve) => setTimeout(resolve, 50));
      ws.send(Buffer.concat([use ?? lease ?? Buffer.alloc(0), Buffer.from(text)]));  // no lease: a bare frame, which closes 4408
    },
  };
}

// Files is a tool in a chat pane's header (N1: the rail that had it is gone). With no chat shown, a new Claude chat
// gives the window a pane to open it from. It waits for the daemon first: a chat made before "Chat live" is the window's
// own, and the window drops it when the daemon's chats arrive (chat-view.mjs, liveChat.on), so its Files is never there.
// The Files card on /next: the side cards open (a window under 1400 px at start has them closed), then the palette's
// Toggle files pane, until the tree shows.
export async function openFiles(page, timeout = 20000) {
  const cards = page.getByRole('button', { name: 'Toggle side cards' });
  await cards.waitFor({ timeout });
  if (await cards.getAttribute('aria-pressed') !== 'true') await cards.click();
  const tree = page.locator('[data-slot="files-panel"] [data-slot="file-tree"]');
  if (await tree.isVisible()) return; // the palette item toggles: open already, it would close it
  await page.keyboard.press('Control+k');
  await page.getByRole('combobox', { name: 'Search commands and chats' }).fill('Toggle files pane');
  await page.locator('[data-slot="command-item"]', { hasText: 'Toggle files pane' }).first().click();
  await tree.waitFor({ state: 'visible', timeout });
}
// O58 (l) / O71: the desktop window's startup waits (the live chat row, 'Chat live') timed out on CI and never in the dev space.
// watchStartup(page) right after firstWindow() keeps the page's console errors and warnings; waitStartup() then waits as before
// and, on a timeout, prints what the page drew and how long each startup read takes now (the desktop gives each daemon read
// 10 s, so a read that hangs is the 15 s shape), then throws the same error. Each read here is capped at 3 s so the dump
// itself cannot hold the test; a capped read prints as '> 3000 ms'.
export function watchStartup(page) {
  const watch = { opened: Date.now(), logged: [] };
  page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') watch.logged.push(m.type() + ': ' + m.text().slice(0, 300)); });
  page.on('pageerror', (e) => watch.logged.push('pageerror: ' + String(e.message).slice(0, 300)));
  return watch;
}
export async function waitStartup(page, watch, locator, { what, chat, timeout }) {
  const started = Date.now();
  return locator.waitFor({ timeout }).catch(async (error) => {
    // O278: the page as it was at the timeout, taken before any read (a row drawn while one is out would hide the empty list).
    const seen = await Promise.race([page.evaluate(async (chat) => {
      const nav = document.querySelector('#nav'), r = chat && document.querySelector('#navList .row[data-chat="' + chat + '"]');
      const drawn = { note: document.querySelector('#dataNote')?.textContent, focus: document.querySelector('.shell')?.dataset.focus, hidden: document.hidden,
        rows: document.querySelectorAll('#navList .row').length, wrap: r ? r.closest('.rowwrap')?.outerHTML.slice(0, 400) ?? null : null,
        // The list is never drawn while the panel is folded to the strip (panel.mjs stripped()).
        panel: { collapsed: nav?.hasAttribute('data-collapsed'), narrow: nav?.parentElement?.hasAttribute('data-narrow'), width: innerWidth, strip: document.querySelectorAll('#rBots > *').length, html: document.querySelector('#navList')?.innerHTML.length } };
      const timed = async (action, body) => {
        const at = performance.now();
        const r = await Promise.race([Promise.resolve().then(() => window.p9.chat(action, body)).catch((e) => ({ status: String(e) })), new Promise((resolve) => setTimeout(() => resolve({ status: 'no answer', capped: true }), 3000))]);
        return { r, line: action + ' ' + r.status + (r.capped ? ' > 3000' : ' ' + Math.round(performance.now() - at)) + ' ms' };
      };
      // Fresh reads now, not the page's own startup reads. The list is drawn only after agents, profiles and start defaults
      // answer (chat-view list()), so all three are timed; they run together. events needs chat ids: the one waited on, else
      // every listed chat (none listed: skipped, it would only answer 400).
      const [list, profiles, agents, starts] = await Promise.all([timed('list', {}), timed('profiles', {}), timed('agents', {}), timed('newChatDefaults', {})]);
      const only = chat ? [chat] : (list.r.body?.conversations || []).map((c) => c.id);
      const events = only.length ? await timed('events', { after: 0, only, tail: 200 }) : { r: {}, line: 'events skipped (no chat listed)' };
      return { ...drawn, reads: [list.line, events.line + ' ' + (events.r.body?.events?.length ?? '-') + ' events', profiles.line, agents.line, starts.line],
        listed: (list.r.body?.conversations || []).map((c) => ({ id: c.id.slice(0, 8), state: c.state })) };
    }, chat ?? null).catch((e) => String(e)), new Promise((resolve) => setTimeout(() => resolve('the page did not answer in 8 s'), 8000).unref())]);
    console.log('startup wait timed out (' + what + '): ' + JSON.stringify({ afterWindowMs: Date.now() - watch.opened, waitedMs: Date.now() - started, seen, logged: watch.logged }));
    throw error;
  });
}
