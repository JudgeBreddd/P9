import { mkdir, open, lstat, chmod, unlink, readdir, realpath, readFile, rm, writeFile } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { constants } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { createServer as createNetServer } from 'node:net';
import path from 'node:path';
import os from 'node:os';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';
import { createListener } from './server.mjs';
import { remoteOptions } from './address.mjs';
import { openLedger } from './ledger.mjs';
import { startTelemetry } from './telemetry.mjs';
import events from './events.cjs';
import { serviceSample, startHeartbeat } from './heartbeat.mjs';
import { chatSlice } from './idle-stop.mjs';
import pkg from '../../package.json' with { type: 'json' };
import { startMemory } from './memory.mjs';
import { createCommunity } from './community.mjs';
import { createAnymouse } from './anymouse.mjs';
import { createHash } from 'node:crypto';
import { parseSettings } from './mission.mjs';
import { drainSaves, guardFolders, desktopFolders } from '../../packages/files/index.mjs';
import { childEnv } from './child-env.mjs';
import { removeLaunchers } from './deps.mjs';
import { internalEndpoint, lockFolders, lockPipe, trimLog, windowsLockEndpoint, windowsStateRoot } from './windows.mjs';
import { keepOldPhotos } from './chat.mjs';
import { createClaudeUsage, openQuery } from './claude-usage.mjs';
import { createCodexUsage, readOnce } from './codex-usage.mjs';
import { createAgyUsage } from './agy-usage.mjs';
import { CATALOG } from './agents.mjs';
import { watchIdle } from './idle.mjs';
import { reportFailure } from './failures.mjs';
import { AUTOMATIC, updateLimit } from './memory-limit.mjs';

const windowsHost = fileURLToPath(new URL('../../scripts/windows-host.ps1', import.meta.url));

const { values } = parseArgs({ options: { workspace: { type: 'string' }, state: { type: 'string' }, recovery: { type: 'string' }, settings: { type: 'string' }, 'acp-override': { type: 'string' }, 'acp-share': { type: 'string' }, 'usage-sdk': { type: 'string' }, 'codex-usage': { type: 'string' }, 'tmux-socket': { type: 'string' }, 'terminal-platform': { type: 'string' },
  'remote-port': { type: 'string' }, 'remote-origin': { type: 'string' }, ownership: { type: 'string' },
  // The checkout a server update rebuilds, and where a packaged app's version is downloaded from (update.mjs); tests point them elsewhere.
  'update-root': { type: 'string' }, 'update-archive': { type: 'string' }, 'update-releases': { type: 'string' }, 'update-downloads': { type: 'string' }, 'update-turn-ms': { type: 'string' }, 'update-version': { type: 'string' },
  // Background mode only (install.sh's start script, row I1): stop after this many seconds with nobody using P9.
  'idle-exit': { type: 'string' } } });
if (['workspace', 'state', 'recovery'].some((key) => !values[key] || !path.isAbsolute(values[key]))) {
  throw new Error('absolute-workspace-state-and-recovery-required');
}
process.umask(0o077);
const windows = process.platform === 'win32', mac = process.platform === 'darwin';
// A saved folder that is not there at start (an unplugged drive, a locked or offline share, a deleted folder) does not stop
// the daemon: this run uses the installer's default folder, /health names both, and the next start tries the saved folder
// again, which the task or unit still holds (Fable review finding 1; before, Windows replaced it for good and Linux crash-looped).
const saved = path.resolve(values.workspace);
let workspace = await realpath(saved).then(async (real) => (await lstat(real)).isDirectory() ? real : null).catch(() => null);
let savedWorkspace;
if (!workspace) {
  const fallback = path.join(os.homedir(), process.platform === 'linux' ? 'work' : 'P9');
  await mkdir(fallback, { recursive: true });
  workspace = await realpath(fallback);
  if (workspace !== saved) savedWorkspace = saved;
}
function inside(parent, child) {
  const relative = path.relative(parent, child);
  return !relative || (relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative));
}
async function canonicalDestination(directory) {
  try { return await realpath(directory); }
  catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return path.join(await canonicalDestination(path.dirname(directory)), path.basename(directory));
  }
}
for (const directory of [values.state, values.recovery]) {
  if (inside(workspace, await canonicalDestination(directory))) throw new Error('private-directory-inside-workspace');
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const stat = await lstat(directory);
  if (!stat.isDirectory() || (!windows && (stat.uid !== process.getuid() || (stat.mode & 0o777) !== 0o700))
      || inside(workspace, await realpath(directory))) throw new Error('unsafe-private-directory');
}
const state = await realpath(values.state), recovery = await realpath(values.recovery);
if (inside(state, recovery) || inside(recovery, state)) throw new Error('state-and-recovery-must-be-separate');
guardFolders(...desktopFolders()); // review 2 M1: no file route reads the desktop's ssh key
const socketPath = internalEndpoint(state);
// Linux keeps a Unix socket's path in 108 bytes, a Mac in 104, ending NUL: a longer one fails at listen with no reason given.
if (!windows && Buffer.byteLength(socketPath) > (mac ? 103 : 107)) throw new Error('socket-path-too-long: ' + socketPath);
const idleSeconds = values['idle-exit'] === undefined ? null : Number(values['idle-exit']);
if (idleSeconds !== null && !(Number.isInteger(idleSeconds) && idleSeconds >= 1 && idleSeconds <= 86400)) throw new Error('invalid-idle-exit');
// ponytail: --ownership gives a second daemon (the dev build's p9-dev unit, or a second Windows task) its own ledger, lock and tmux socket;
// only a unit's ExecStart passes it. Without it, the one folder every install uses.
if (values.ownership !== undefined && !path.isAbsolute(values.ownership)) throw new Error('absolute-ownership-required');
const ownershipDirectory = values.ownership ?? (windows ? windowsStateRoot() : path.join(os.homedir(), '.local', 'state', 'p9-foundation'));
if (inside(workspace, await canonicalDestination(ownershipDirectory))) throw new Error('private-directory-inside-workspace');
await mkdir(ownershipDirectory, { recursive: true, mode: 0o700 });
// The black box beside p9.db, not in the state folder: the unit's state folder (RuntimeDirectory) goes at every stop,
// and the record of a stop must outlive it.
const blackBox = path.join(ownershipDirectory, 'p9-events.jsonl');
const ownershipStat = await lstat(ownershipDirectory);
if (!ownershipStat.isDirectory() || inside(workspace, await realpath(ownershipDirectory))
    || (!windows && (ownershipStat.uid !== process.getuid() || (ownershipStat.mode & 0o777) !== 0o700))) throw new Error('unsafe-ownership-directory');
// Windows has no mode bits: the three folders' ACLs may grant only this user, SYSTEM and Administrators (B8). The
// installer makes %LOCALAPPDATA%\P9 owner-only; a source run's folders inherit the profile's ACL, which holds those three.
if (windows) lockFolders({ host: windowsHost, folders: [state, recovery, ownershipDirectory], env: childEnv() });
let workspaceLock;
if (windows) {
  workspaceLock = createNetServer();
  await new Promise((resolve, reject) => {
    workspaceLock.once('error', (error) => reject(new Error(error.code === 'EADDRINUSE' ? 'daemon-already-running' : 'workspace-lock-unavailable')));
    workspaceLock.listen(windowsLockEndpoint(ownershipDirectory), resolve);
  });
} else {
  // A Mac has no flock command; there open itself takes the same lock (O_EXLOCK, 0x20), and O_NONBLOCK makes a held one an error.
  workspaceLock = await open(path.join(ownershipDirectory, 'daemon.lock'),
    constants.O_RDWR | constants.O_CREAT | constants.O_NOFOLLOW | (mac ? 0x20 | constants.O_NONBLOCK : 0), 0o600)
    .catch((error) => { throw mac && ['EAGAIN', 'EWOULDBLOCK'].includes(error.code) ? new Error('daemon-already-running') : error; });
  const lockStat = await workspaceLock.stat();
  if (!lockStat.isFile() || lockStat.nlink !== 1 || lockStat.uid !== process.getuid()
      || (lockStat.mode & 0o777) !== 0o600) throw new Error('unsafe-ownership-file');
  // The daemon retains this open description; process exit releases its kernel lock.
  const ownership = mac ? { status: 0 } : spawnSync('/usr/bin/flock', ['--exclusive', '--nonblock', '3'],
    { stdio: ['ignore', 'ignore', 'ignore', workspaceLock.fd], env: childEnv() });
  if (ownership.status !== 0) {
    await workspaceLock.close();
    throw new Error(ownership.status === 1 ? 'daemon-already-running' : 'workspace-lock-unavailable');
  }
}
await keepOldPhotos(state, ownershipDirectory);
// v0.1.5 cached site icons in <state>/icons, which made every later Windows start refuse. It is only a cache: drop it.
if ((await lstat(path.join(state, 'icons')).catch(() => null))?.isDirectory()) await rm(path.join(state, 'icons'), { recursive: true });
const stateEntries = await readdir(state);
if (windows) {
  if (stateEntries.some((name) => !['desktop.json', 'mcp-port'].includes(name))) throw new Error('state-directory-not-empty');
  await unlink(path.join(state, 'desktop.json')).catch((error) => { if (error.code !== 'ENOENT') throw error; });
} else {
  const socketName = path.basename(socketPath);
  // editor.sock: Server mode's Dev Focus editor (server.mjs /dev/editor), and pv.sock (U11 macro preview), left by a
  // daemon that died; the next start replaces them. mcp-port: where an older start kept its MCP port.
  if (stateEntries.some((name) => !['desktop.json', socketName, 'editor.sock', 'pv.sock', 'mcp-port'].includes(name))) throw new Error('state-directory-not-empty');
  await unlink(path.join(state, 'desktop.json')).catch((error) => { if (error.code !== 'ENOENT') throw error; });
  await unlink(socketPath).catch((error) => { if (error.code !== 'ENOENT') throw error; });
}
// Mission Control's ICM paths (workspace-relative); without the file the Mission routes answer settings-missing.
const settingsFile = values.settings ?? (windows ? path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'P9', 'settings.json')
  : path.join(os.homedir(), '.config', 'p9', 'settings.json'));
if (!path.isAbsolute(settingsFile)) throw new Error('absolute-settings-required');
let settings, settingsInvalid = false;
try { settings = parseSettings(await readFile(settingsFile, 'utf8')); }
// A broken file turns off Mission Control only; Chat, terminals and the phone stay up (release r1 R1-3).
catch (error) { if (error.code !== 'ENOENT') { settingsInvalid = true; console.error('P9_SETTINGS_INVALID ' + settingsFile + ': ' + String(error.message).slice(0, 200)); } }
const credentials = { cookie: randomBytes(32).toString('hex'), csrf: randomBytes(32).toString('hex'), socketPath };
// Chat history and operation IDs outlive the daemon: they live in the 0700 ownership directory, not the state directory.
const ledger = openLedger(path.join(ownershipDirectory, 'p9.db'));
// The watcher: one row per turn in telemetry.db beside the ledger, written by a worker off the chat path (telemetry.mjs).
// Phase 3: per-turn CPU and peak memory from each chat's scope, and 60 s samples, in telemetry-samples.db beside it.
// scopeOf reaches the chat made below; a turn before then has no scope to read (telemetry.mjs catches the early call).
const telemetry = startTelemetry({ ledgerFile: path.join(ownershipDirectory, 'p9.db'), file: path.join(ownershipDirectory, 'telemetry.db'),
  scopeOf: (conversation) => server.chat.scopeOf(conversation) });
// Memory capture (memory.mjs, learning layers 2-5): one record per prompted turn in memory.db beside the ledger, only while
// the memory switch (a 'memory' ledger event) is on; its worker reads the ledger itself, push only wakes it at a turn's end.
const memory = startMemory({ ledgerFile: path.join(ownershipDirectory, 'p9.db'), file: path.join(ownershipDirectory, 'memory.db'), workspace });
ledger.tap = (event) => { telemetry.push(event); memory.push(event); };
// ponytail: --acp-override swaps the real adapters for a test or recording shim; only the unit's ExecStart can pass it.
const adapterOverride = values['acp-override'];
// With the shim, an agent shares one process across its chats only when named here (a test of the sharing itself).
const share = adapterOverride === undefined ? undefined : Object.fromEntries((values['acp-share'] ?? '').split(',').filter(Boolean).map((agent) => [agent, true]));
if (adapterOverride !== undefined && !path.isAbsolute(adapterOverride)) throw new Error('absolute-acp-override-required');
// ponytail: --usage-sdk, with --acp-override only, swaps the SDK the live Claude usage poll loads for a test stand-in.
const usageSdk = values['usage-sdk'];
if (usageSdk !== undefined && !path.isAbsolute(usageSdk)) throw new Error('absolute-usage-sdk-required');
// ponytail: --codex-usage, with --acp-override only, swaps the program the live Codex usage read starts for a test stand-in.
const codexUsageEntry = values['codex-usage'];
if (codexUsageEntry !== undefined && !path.isAbsolute(codexUsageEntry)) throw new Error('absolute-codex-usage-required');
const instance = createHash('sha256').update(ownershipDirectory).digest('hex').slice(0, 8);
const tmuxSocket = values['tmux-socket'] ?? `p9-${instance}`;
if (!/^[a-zA-Z0-9_-]{1,64}$/.test(tmuxSocket)) throw new Error('invalid-tmux-socket');
// ponytail: --terminal-platform is for tests (another platform's terminal backend, or none); it can only take terminals away.
// BL4: honoured only under the test home (test/helpers.mjs sets P9_TEST_HOME), so a shipped unit never takes it.
const terminalPlatform = values['terminal-platform'];
if (terminalPlatform !== undefined && (!process.env.P9_TEST_HOME || !['none', process.platform].includes(terminalPlatform))) throw new Error('invalid-terminal-platform');
// The update's stand-ins (another checkout, a loopback archive or release list, a short turn limit, the version it says it is) are test flags too: refused the same way.
const updateFlag = ['update-root', 'update-archive', 'update-releases', 'update-downloads', 'update-turn-ms', 'update-version'].find((name) => values[name] !== undefined);
if (updateFlag && !process.env.P9_TEST_HOME) throw new Error('invalid-test-flag --' + updateFlag);
// Remote logins (phase 10) by hand: both flags. The port binds 127.0.0.1 only, for tailscale serve to proxy. Without them the
// address is Settings' Private https address (address.mjs), off until turned on there.
let remote;
if (values['remote-port'] !== undefined || values['remote-origin'] !== undefined) {
  remote = remoteOptions(values['remote-port'], values['remote-origin']);
}
// Anymouse's GitHub token (Builder's install only, from secrets.sh): read once, then gone from the environment children see.
const githubToken = process.env.P9_GITHUB_TOKEN || undefined;
delete process.env.P9_GITHUB_TOKEN;
// ponytail: P9_GITHUB_API points the API at a loopback stand-in for tests; nothing else is accepted, so the token cannot be sent elsewhere.
const loopback = (v) => (/^http:\/\/127\.0\.0\.1:\d+$/.test(v ?? '') ? v : undefined);
const githubApi = loopback(process.env.P9_GITHUB_API);
delete process.env.P9_GITHUB_API;
// ponytail: loopback-only overrides for account usage tests so profile keys never leave the test host.
const accountApi = {
  ...(loopback(process.env.P9_OLLAMA_USAGE_API) && { ollama: loopback(process.env.P9_OLLAMA_USAGE_API) }),
  ...(loopback(process.env.P9_OPENROUTER_USAGE_API) && { openrouter: loopback(process.env.P9_OPENROUTER_USAGE_API) }),
};
delete process.env.P9_OLLAMA_USAGE_API;
delete process.env.P9_OPENROUTER_USAGE_API;
// W2: kept here so stop() ends the processes they hold open (the unit's KillMode=process signals only the daemon).
// USE-1: one live usage poll per catalog agent whose usage names one, keyed by agent id. With --acp-override, a poll runs
// only when its flag above gives a stand-in.
const POLLS = { 'claude-sdk': { make: createClaudeUsage, stub: usageSdk && { open: () => openQuery(usageSdk) } },
  'codex-app': { make: createCodexUsage, stub: codexUsageEntry && { read: () => readOnce(codexUsageEntry) } },
  // ponytail: no test stand-in; under --acp-override the agy poll does not run (test/agy-usage.test.mjs covers its read).
  'agy-cli': { make: createAgyUsage, stub: null } };
const polls = Object.fromEntries(CATALOG.flatMap((a) => {
  const poll = Object.hasOwn(POLLS, a.usage.poll ?? '') ? POLLS[a.usage.poll] : null;
  const made = poll && (adapterOverride === undefined ? poll.make() : poll.stub && poll.make(poll.stub));
  return made ? [[a.id, made]] : [];
}));
const server = createListener({ workspace, savedWorkspace, recovery, state, credentials, transport: windows ? 'pipe' : 'unix', settings, settingsInvalid, settingsFile, ledger, adapterOverride, share, polls, accountApi, instance, tmuxSocket, terminalPlatform, ownership: ownershipDirectory, remote, anymouse: createAnymouse({ token: githubToken, api: githubApi }), community: createCommunity(githubApi ? { api: githubApi, raw: githubApi } : {}),
  ...(values['update-root'] ? { updateRoot: path.resolve(values['update-root']) } : {}), updateArchive: values['update-archive'], updateReleases: values['update-releases'], updateDownloads: values['update-downloads'],
  ...(values['update-turn-ms'] ? { updateTurnMs: Number(values['update-turn-ms']) } : {}), updateVersion: values['update-version'] });
try {
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(socketPath, resolve);
  });
  if (remote) {
    await new Promise((resolve, reject) => {
      server.remote.once('error', reject);
      server.remote.listen(remote.port, '127.0.0.1', resolve);
    });
  }
  // The address turned on in Settings before the restart. Not awaited: one that cannot open never holds the daemon's start.
  server.phoneAddress.reopen().catch(() => false).then((ok) => { if (!ok) reportFailure('phone-address', `P9 could not reopen this machine's private https address, so the phone and linked machines cannot reach it. Settings > Remote Connect > Private https address turns it on again.`, 'warn'); });
  // O316: the MCP listener for agents that take HTTP. A free port on 127.0.0.1; if it cannot bind, chats keep the relay.
  try {
    // The last start's port first: an agent an update kept running (holders.mjs) still calls the URL it was given. Kept
    // beside p9.db, as the black box is: the state folder (the unit's RuntimeDirectory) goes at every stop.
    const portFile = path.join(ownershipDirectory, 'mcp-port'), last = Number(await readFile(portFile, 'utf8').catch(() => ''));
    const bind = (port) => new Promise((resolve, reject) => { server.mcp.once('error', reject); server.mcp.listen(port, '127.0.0.1', () => { server.mcp.off('error', reject); resolve(); }); });
    await (Number.isInteger(last) && last > 1023 && last < 65536 ? bind(last).catch(() => bind(0)) : bind(0));
    await writeFile(portFile, String(server.mcp.address().port), { mode: 0o600 }).catch(() => {});
    const url = (port) => 'http://127.0.0.1:' + port + '/mcp';
    server.chat.mcpUrl(url(server.mcp.address().port), Number.isInteger(last) && last > 0 ? url(last) : null);
  } catch (error) {
    const code = String(error?.code ?? 'unknown').slice(0, 40);
    console.error(JSON.stringify({ event: 'P9_MCP_LISTEN_FAILED', code }));
    reportFailure('tools-server', `P9's tools server could not start (${code}), so agents reach P9's tools through the relay instead. Restarting P9 (Settings > Maintenance > Restart daemon) tries again.`, 'warn');
  }
  if (!windows) await chmod(socketPath, 0o600);
  else lockPipe({ host: windowsHost, pipe: socketPath, env: childEnv() });
  // A second process must bind successfully before it may create credentials.
  const credentialFile = await open(path.join(values.state, 'desktop.json'), 'wx', 0o600);
  try { await credentialFile.writeFile(JSON.stringify(credentials)); await credentialFile.sync(); }
  finally { await credentialFile.close(); }
} catch (error) {
  console.error('P9_START_FAILED');
  // N6-1 (a): the error's code or name only (EADDRINUSE, EEXIST, PIPE_ACL), never its message, which can hold a path.
  // A line of its own, so teh.mjs still matches 'P9_START_FAILED' exactly.
  console.error('P9_START_FAILED_CODE ' + ([error?.code, error?.name].find((v) => /^[A-Za-z][A-Za-z0-9_]{0,39}$/.test(v ?? '')) ?? 'unknown'));
  process.exit(1);
}
// daemon.log beside the state folder is checked every 10 min, not only when its starter runs: the Windows task's
// (install-windows.ps1), and on Linux background mode's (background.sh up, which trims it only before a start). The unit's
// state folder has no daemon.log beside it (the journal), so there it finds nothing.
setInterval(() => trimLog(path.join(values.state, '..', 'daemon.log')).catch(() => {}), 600000).unref();
// P9 ships no agent CLI now, so the launchers an older P9 wrote into its bin folder go (deps.mjs removeLaunchers).
removeLaunchers().catch((error) => console.error('P9_AGENT_LAUNCHERS_NOT_REMOVED ' + (error.code ?? error.message)));
let stopping = false;
function stop(signal) {
  if (stopping) return;
  stopping = true;
  // First, so a drain that hangs and is then killed still shows the stop before the gone.
  events.record(blackBox, { proc: 'daemon', kind: 'stop', reason: typeof signal === 'string' ? signal : 'idle' });
  // O300: desktop.json goes first, so a forced or failed stop does not leave it saying a daemon runs here (the background
  // script's stop waits only for the lock, and the desktop reads it to connect). Async, so a stalled disk cannot hold the exit.
  const gone = unlink(path.join(values.state, 'desktop.json')); gone.catch(() => {});
  // A stuck request or filesystem must not keep systemctl stop waiting indefinitely.
  setTimeout(() => { server.closeAllConnections(); process.exit(1); }, 10000).unref();
  // A read answered during the stop ends its connection then: kept for Node's usual 6 s, it would hold server.close.
  server.keepAliveTimeout = 1; server.keepAliveTimeoutBuffer = 0;
  server.closeRemote();
  if (server.mcp.listening) server.mcp.close(); // its connections end with the others below, inside the guarded cleanup
  server.closeTerminals();
  // W2: the Claude usage poll's SDK process (claude) would outlive the daemon; Codex's app server ends with its stdin.
  const usage = Promise.all([...Object.values(polls).map((poll) => poll.close()), server.closeAccountUsage?.()].filter(Boolean));
  server.editor?.stop(); // Server mode's editor runs as its own systemd service, so it would outlive the daemon
  // Agents stop first, alongside the request drain: an open long poll would otherwise hold server.close for 8 s.
  // The woken polls answer, then sit idle on keep-alive; close them once the agents are down.
  // Command runs with no tmux are the daemon's own children: they end with it, not after it (macro-process.mjs).
  const work = Promise.all([server.chat.shutdown(), server.mission.stopAll(), server.macros.shutdown()]).then((result) => { server.closeIdleConnections(); return result; });
  server.close(async () => {
    try {
      if ((await work).some((value) => String(value).startsWith('cleanup-failed'))) console.error('P9_CLEANUP_FAILED');
      await drainSaves();
      await usage; // W2 FIX1: a usage read still opening closes its process before the exit
      server.closeAllConnections();
      server.mcp.closeAllConnections();
      await gone;
      if (windows) await new Promise((resolve) => workspaceLock.close(resolve));
      else await workspaceLock?.close();
      process.exit(0);
    } catch { await gone.catch(() => {}); process.exit(1); } // its removal may still be pending; the 10 s exit still caps it
  });
}
process.on('SIGTERM', stop);
process.on('SIGINT', stop);
// A rejection nobody awaited (a listener's chain, a sweep) is logged, not fatal: Node's default would end the daemon and every
// chat and terminal it owns (review 2026-11-03). Thrown exceptions still end it: their state is unknown.
// A thrown exception is recorded with its stack, then ends the daemon as Node would (stack on stderr, exit 1).
process.on('uncaughtException', (error) => {
  events.record(blackBox, { proc: 'daemon', kind: 'crash', reason: String(error?.message ?? error).slice(0, 500), stack: String(error?.stack ?? '').slice(0, 4000), exitCode: 1 });
  console.error(error);
  process.exit(1);
});
process.on('unhandledRejection', (reason) => console.error('P9_UNHANDLED_REJECTION ' + String(reason?.stack ?? reason).slice(0, 1000)));
server.stopsUnused = Boolean(idleSeconds);
if (idleSeconds) watchIdle({ seconds: idleSeconds, servers: () => [server, server.remote].filter(Boolean), turns: () => server.chat.turning() > 0 || server.linksWaiting(), stop });
// On Windows the task's host waits on the daemon and writes gone; ending the task (restart, update, logoff) ends both.
events.open(blackBox, { proc: 'daemon', version: pkg.version, hosted: windows });
startHeartbeat({ record: (event) => events.record(blackBox, event), sample: serviceSample({ running: () => server.chat.running(), slice: chatSlice() }) });
console.log('P9_READY');
// After the start, so a slow systemd never delays it. A daemon with no slice file has nothing to update.
updateLimit().then((was) => { if (was) console.error(JSON.stringify({ event: 'P9_LIMIT', was, now: AUTOMATIC + '%' })); },
  (error) => console.error(JSON.stringify({ event: 'P9_LIMIT', error: String(error?.message ?? error).slice(0, 300) })));
