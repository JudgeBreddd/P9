import { createServer } from 'node:http';
import { gzipSync } from 'node:zlib';
import { execFile } from 'node:child_process';
import { readdir, readFile as readAsset, writeFile, rename, stat, access, mkdir, open, realpath, link, unlink, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID, timingSafeEqual } from 'node:crypto';
import { constants as fsConstants, existsSync, realpathSync } from 'node:fs';
import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { getRequestListener } from '@hono/node-server';
import { WebSocketServer } from 'ws';
import { ORIGIN, MAX_BYTES, PUBLIC_ROUTES, FRAME_CSP, parseSave, SIGN_IN_ORIGINS, DEVICE_CODE, signInUrl, LINK_PREVIEW_ROUTE } from '../../packages/protocol/index.mjs';
import { checkNamed, inReach, networkPath, phoneRefusal, withMapped } from './path-links.mjs';
import { mappedShares } from './mapped-drives.mjs';
import { credentialPaths, readFile as readWorkspaceFile, readImage as readWorkspaceImage, listDirectory, guardedSave, createFile, createDirectory, moveFile, removeFile, openTrash, intoTrash, setProtection, protection, guardFolders, isGuarded, holdsWorkspace, HEAVY, WALK_SKIP, namesOf, lockedOn } from '../../packages/files/index.mjs';
import { createXfer } from './xfer.mjs';
import { createUpdate, toolPath } from './update.mjs';
import { childEnv, TOOL_NAMES } from './child-env.mjs';
import { createMission, ATTACH_LIMIT, parseSettings, rootRefused, wideFolder, wideFolderKind, mountedDrives, nearestFolder, inside, draftAt, stripBom } from './mission.mjs';
import { SETTINGS, SPACES_DIR, activeOnly, pickedText } from './mission-fields.mjs';
import { openLedger, operations } from './ledger.mjs';
import { createAnymouse } from './anymouse.mjs';
import { createCommunity } from './community.mjs';
import { createChat, STOP_AFTER } from './chat.mjs';
import { autoArchive as archiveUnused } from './auto-archive.mjs';
import { deleteOld } from './retention.mjs';
import { chatSlice, idleStop as stopUnused, ownWork, scopeJobOf, subagentAtWork } from './idle-stop.mjs';
import { readMachine, readSlice, startMemoryGuard } from './memory-guard.mjs';
import { biggestCommand, stopCommand } from './chat-command.mjs';
import { ownMachine, ownPrograms } from './own-programs.mjs';
const P9_IDLE_CHECK_MS = process.env.P9_TEST_HOME && Number(process.env.P9_IDLE_CHECK_MS) > 0 ? Number(process.env.P9_IDLE_CHECK_MS) : 300_000; // tests: check sooner
const P9_KEEP_WARM_MS = process.env.P9_TEST_HOME && Number(process.env.P9_KEEP_WARM_MS) > 0 ? Number(process.env.P9_KEEP_WARM_MS) : 60_000;
const P9_LIMIT_CHECK_MS = process.env.P9_TEST_HOME && Number(process.env.P9_LIMIT_CHECK_MS) > 0 ? Number(process.env.P9_LIMIT_CHECK_MS) : 30_000;
const P9_LINK_SYNC_MS = process.env.P9_TEST_HOME && Number(process.env.P9_LINK_SYNC_MS) > 0 ? Number(process.env.P9_LINK_SYNC_MS) : 300_000; // tests: sync sooner
import { createMcp } from './mcp.mjs';
import { createLifecycle } from './lifecycle.mjs';
import { createTerminals } from './terminals.mjs';
import { createMacros } from './macros.mjs';
import { createProcessRunner } from './macro-process.mjs';
import { createGit, ghApi, ghWhy, githubCheckout } from './git-actions.mjs';
import { createGithubCache } from './github-cache.mjs';
import { createPrChecks } from './pr-checks.mjs';
import { createPrComments } from './pr-comments.mjs';
import { createPrManage } from './pr-manage.mjs';
import { createPrFiles } from './pr-files.mjs';
import { createIssueManage } from './issue-manage.mjs';
import { createPrReview } from './pr-review.mjs';
import { createPrWake } from './pr-wake.mjs';
import { PR_EVERY_MS } from './delegate.mjs';
import { previewSock } from './preview-sock.mjs';
import { createAuth, SESSION_MS } from './auth.mjs';
import { createAddress } from './address.mjs';
import { agentDirs, claudeWindow, planLimits, usageReport } from './limits.mjs';
import { ACCOUNTS, createAccountUsage, createOpenRouterPrices, unreadKeyReason } from './provider-usage.mjs';
import { readTurns } from './usage-turns.mjs';
import { startUsageHistory } from './usage-history.mjs';
import { planSizes } from './plan-size.mjs';
import { CATALOG, COMMANDS, publicAgents } from './agents.mjs';
import { SIGN_IN_KIND } from './agents.mjs'; // its own line: CAT-1a edits the one above
import { loginPage, loginScript } from './login-page.mjs';
import { authority, stillAuthorized } from './authority.mjs';
import { createPhoneErrors } from './phone-errors.mjs';
import { createPush } from './push.mjs';
import { daemonEditor, editorProblem, editorDownload, EDITOR_DIR } from '../desktop/editor-host.mjs';
import { AGENTS, adminCommand, latestCli, wizardDependencies, found as onPath } from './deps.mjs';
import pkg from '../../package.json' with { type: 'json' };
import { setupRoutes } from './setup-routes.mjs';
import { fileRunRoutes } from './file-runs.mjs';
import { linkPreviews } from './link-preview.mjs';
import { webLink } from '../../packages/protocol/web-link.mjs';
import { createMachine } from './machine.mjs';
import { createMachineLinks } from './machine-links.mjs';
import { createFleetSettings, fleetList } from './fleet-settings.mjs';
import { createFleetUpdate } from './fleet-update.mjs';
import { createWindowsUpdate, installedDaemon } from './windows-update.mjs';
import { createFleetEngine, fleetPrograms } from './fleet-engine.mjs';
import { createLinkOverSsh } from './link-over-ssh.mjs';
import { createAddMachine } from './add-machine.mjs';
import { tailnet } from './tailnet.mjs';
import { sshHosts } from '../desktop/remote.mjs';

// RS1: a restart is done when /health names a different boot, not when the old process is gone.
const boot = { pid: process.pid, started: Date.now() };
// The daemon's version: package.json's, imported so the daemon bundle (bundle-daemon.mjs) carries it inline and needs no
// package.json beside it at runtime.
const VERSION = pkg.version;

function equal(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const left = Buffer.from(a), right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}
function cookieValue(header, name) {
  const values = (header ?? '').split(';').map((part) => part.trim()).filter((part) => part.startsWith(name + '='));
  return values.length === 1 ? values[0].slice(name.length + 1) : '';
}
const READS = ['GET', 'HEAD', 'OPTIONS'];
const isPublic = (route) => PUBLIC_ROUTES.some((prefix) => route === prefix || route.startsWith(prefix + '/'));
// What a browser loads by itself, with no header of the page's: the page, its files, the frame's, the worker, the manifest
// and the icons. None holds anything of the user's; every other route asks a phone for its session's token.
const BY_BROWSER = /^\/(?:(?:next|phone)?\/?|(?:_astro|frame)\/[\w.-]*|manifest\.webmanifest|sw\.js|p9-(?:mark|icon|touch-icon)\.png)$/;
const CHAT_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const TERMINAL_SOCKET = /^\/terminals\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/socket$/;
// An upgrade's path, or null. Only an origin-form target ('/x') is parsed: 'GET //' throws in new URL, and an upgrade
// callback is outside Hono's error handler, so it would end the daemon.
const upgradeRoute = (url) => {
  if (!/^\/(?![/\\])/.test(url ?? '')) return null;
  try { return new URL(url, 'http://p9.invalid').pathname; } catch { return null; }
};
// A request that took over SLOW_MS to finish is logged with its route and start, so a stall can be pinned to what
// was running then (a blocked thread makes every request in flight slow; the one that started first is the suspect).
export const SLOW_MS = 500;
// Not timed: a request that waits on purpose (the live poll's wait, an agent's tool call on /mcp, a script's /script).
const waits = (route, url) => route === '/mcp' || route === '/script'
  || (route === '/chat/events' && Number(new URL(url, 'http://p9.invalid').searchParams.get('wait')) > 0);
export const timed = (listener, listen, log = (line) => console.error(line)) => (req, res) => {
  const started = Date.now(), t = performance.now(), route = upgradeRoute(req.url) ?? '?';
  // 'close' also comes for a request its client gave up on, which in a stall is often the one that started it.
  if (!waits(route, req.url)) res.once('close', () => {
    const ms = Math.round(performance.now() - t);
    if (ms > SLOW_MS) log(JSON.stringify({ event: 'P9_SLOW_REQUEST', listen, method: req.method, route, status: res.statusCode, ms, at: new Date(started).toISOString(), ...(!res.writableFinished && { aborted: true }) }));
  });
  return listener(req, res);
};
const refuse = (socket, status) => socket.end('HTTP/1.1 ' + status + ' Refused\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
// The setup wizard's starter files (threat model row 17): settings.json's three required paths and the two notes.
const STARTER_SETTINGS = Object.freeze({ primary: 'AGENTS.md', registry: 'mission/registry.json', waiting: 'needs-you' });
const STARTER_AGENTS = '# My workspace\n\nAgents working in this folder read this file first. Write here what they should know: your projects,\n'
  + 'where things live, and how you like work done.\n';
const STARTER_WAITING = '# Needs you\n\nAgents put a note here when they need your answer or your OK. Each .md file in this folder shows\n'
  + 'on Mission Control as an item that needs you, until it is moved or deleted.\n';
const webRoot = fileURLToPath(new URL('../web/dist/', import.meta.url));
const types = { '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml', '.webmanifest': 'application/manifest+json', '.woff2': 'font/woff2', '.webp': 'image/webp' };

export function authorize(headers, method, transport, credentials) {
  // The desktop check. The remote listener never accepts desktop credentials, proxy headers or source IP.
  if (!['unix', 'pipe'].includes(transport)) return 401;
  const cookies = (headers.cookie ?? '').split(';').map((part) => part.trim());
  if (cookies.filter((part) => part.startsWith('p9=')).length !== 1
      || !equal(cookies.find((part) => part.startsWith('p9='))?.slice(3), credentials.cookie)) return 401;
  if (headers.origin !== ORIGIN || headers.host !== 'p9.local') return 403;
  if ((!READS.includes(method) || headers.upgrade)
      && !equal(headers['x-p9-csrf'], credentials.csrf)) return 403;
  return 0;
}

// The remote check: this device's passkey session, the pinned Serve origin (or an active linked machine's exact
// origin for HTTP requests and /auth/pass) and host, and the session's CSRF token on all but BY_BROWSER. Tailscale
// identity headers and source IP are never consulted.
export function authorizeRemote(headers, method, route, auth, remote, linkedOrigins = null) {
  if (headers.host !== remote.host) return { status: 403 };
  const sameOrigin = headers.origin === remote.origin;
  const linkedOrigin = Boolean(headers.origin && linkedOrigins?.has(headers.origin));
  const upgrade = Boolean(headers.upgrade);
  const mutating = !READS.includes(method) || upgrade;
  if (isPublic(route)) {
    const originOk = route === '/auth/pass' ? (sameOrigin || linkedOrigin) : sameOrigin;
    return { status: mutating && !originOk ? 403 : 0 };
  }
  // P9's own frames load from this origin, so a cross-site one is never the signed-in page asking.
  const framed = headers['sec-fetch-dest'] === 'iframe' && headers['sec-fetch-site'] === 'cross-site';
  const session = framed ? { status: 401 } : auth.session(cookieValue(headers.cookie, 'p9s'), !/^\/(?:frame\/|[^/]*%)/i.test(route)); // nothing under /frame/ renews the sign-in, nor a path whose first part is still percent-encoded
  if (session.status) return session;
  // A browser WebSocket cannot send x-p9-csrf: the page names the token among the socket's subprotocols (p9.<token>), and
  // upgrades stay pinned to this machine's exact origin.
  const named = upgrade && String(headers['sec-websocket-protocol'] ?? '').split(',').map((name) => name.trim()).find((name) => name.startsWith('p9.'));
  if (upgrade) return sameOrigin && equal(named?.slice(3), session.csrf) ? session : { status: 403 };
  const originOk = sameOrigin || linkedOrigin;
  // A browser sends Origin on every mutation, so a missing one is refused like a foreign one.
  if ((headers.origin !== undefined || mutating) && !originOk) return { status: 403 };
  const token = headers['x-p9-csrf'];
  if (equal(token, session.csrf)) return session;
  if (mutating) return { status: 403 };
  // A linked machine's app (link:) may be an older one that sends no token on a read; no browser holds its cookie.
  if (BY_BROWSER.test(route) || session.device.startsWith('link:')) return session;
  // Another session's token: sign in again (a linked machine's page gets a new pass). None at all is a page from before
  // this rule, which shows the words; its Terminal shows a reason only beside this error.
  const reason = sameOrigin || !linkedOrigin ? 'P9 was updated: close and open it again' : 'update the P9 you opened this page on, then open it again';
  return token ? { status: 401 } : { status: 403, error: route === '/terminals' ? 'terminal-unavailable' : reason, reason };
}

// D7/D8: the agents' sign-in commands. P9 ships no agent program; a missing one is named with its official install
// command (agents.mjs cli), never installed by P9.
const AGENT_COMMANDS = COMMANDS;

// The rebuild's test stand-ins count only under the test home (P9_TEST_HOME, the daemon's test switch): P9_PACKAGED=1
// answers as a packaged app would, P9_BUILD runs instead of pnpm build. Outside it both are ignored.
export const rebuildStandIns = (env) => ({ packaged: !!env.P9_TEST_HOME && env.P9_PACKAGED === '1', build: (env.P9_TEST_HOME && env.P9_BUILD) || null });

// What Dev Focus and Files deleted stays in the recovery folder for DELETED_KEEP_MS, then goes for good, so a delete
// frees its space the same afternoon: a whole folder (dev-delete-<time>-<id>-<name>) and a file's copy (replaced/
// dev-delete-<time>-<id>). The age is the time in the name, since a move keeps the folder's own times. Copies kept by a
// save, an upload or a sync (other names under replaced/) stay.
export const DELETED_KEEP_MS = 2 * 3600_000;
export async function pruneDeleted(recovery, now = Date.now()) {
  const old = (name) => {
    const at = /^dev-delete-(\d{4}-\d\d-\d\dT\d\d)-(\d\d)-(\d\d)-(\d{3})Z-/.exec(name);
    return at && now - Date.parse(`${at[1]}:${at[2]}:${at[3]}.${at[4]}Z`) > DELETED_KEEP_MS;
  };
  for (const folder of [recovery, path.join(recovery, 'replaced')]) {
    const names = await readdir(folder).catch(() => []);
    // ponytail: rm on a folder P9 owns (0700); a link inside is removed, never followed.
    for (const name of names.filter(old)) await rm(path.join(folder, name), { recursive: true, force: true }).catch(() => {});
  }
}

export function createListener({ workspace, savedWorkspace, recovery, state, ownership, credentials, transport, settings, settingsInvalid = false, settingsFile, ledger = openLedger(':memory:'), adapterOverride, share, instance = 'test', tmuxSocket = 'p9-' + instance, terminalPlatform, remote, anymouse = createAnymouse(), community = createCommunity(), updateRoot = fileURLToPath(new URL('../../', import.meta.url)).replace(/[\\/]$/, ''), updateArchive, updateReleases, updateDownloads, updateTurnMs, updateVersion = VERSION, polls = {}, accountApi = {} }) {
  // outer: createListener's names that the modules split out of it (F9) read and set; getters and setters keep them live.
  const outer = { get AGENT_COMMANDS() { return AGENT_COMMANDS; },
    get STARTER_AGENTS() { return STARTER_AGENTS; }, get STARTER_SETTINGS() { return STARTER_SETTINGS; },
    get STARTER_WAITING() { return STARTER_WAITING; }, get WIZARD_KEYS() { return WIZARD_KEYS; },
    get allowed() { return allowed; }, get lastRuns() { return lastRuns; },
    get api() { return api; }, get app() { return app; }, get autoArchive() { return autoArchive; }, get deleteArchived() { return deleteArchived; }, get idleStop() { return idleStop; }, get memoryRoom() { return memoryRoom; }, get chat() { return chat; }, get drafts() { return drafts; }, get prWake() { return prWake; },
    get existing() { return existing; }, get greeting() { return greeting; }, get telemetryTab() { return telemetryTab; }, get instance() { return instance; }, get json() { return json; },
    get ledger() { return ledger; }, get lifecycle() { return lifecycle; }, get loose() { return loose; },
    get mcp() { return mcp; }, get mission() { return mission; }, set mission(v) { mission = v; }, get planFor() { return planFor; }, get present() { return present; },
    get recovery() { return recovery; }, get reloadSettings() { return reloadSettings; }, get remote() { return remote; },
    get replaceSettings() { return replaceSettings; }, get approveNotesRoots() { return approveNotesRoots; }, get notesRootAllowed() { return notesRootAllowed; }, get reply() { return reply; }, get server() { return server; },
    get settings() { return settings; }, set settings(v) { settings = v; }, get settingsFile() { return settingsFile; },
    get settingsInvalid() { return settingsInvalid; }, set settingsInvalid(v) { settingsInvalid = v; }, get settingsOnDisk() { return settingsOnDisk; },
    get settingsSaves() { return settingsSaves; }, set settingsSaves(v) { settingsSaves = v; }, get terminals() { return terminals; },
    get workspace() { return workspace; } };
  const lifecycle = createLifecycle();
  // The user's Allow answers for data tiles (threat model row 70): P9's own file beside settings.json, never in the space.
  const allowed = settingsFile ? path.join(path.dirname(settingsFile), 'mission-allowed.json') : undefined;
  // Scratch spaces (threat model row 71): <settings folder>/spaces/<name>.json.
  const drafts = settingsFile ? path.join(path.dirname(settingsFile), SPACES_DIR) : undefined;
  // Each script's last run (O237): beside settings.json too, so a restart keeps it.
  const lastRuns = settingsFile ? path.join(path.dirname(settingsFile), 'mission-runs.json') : undefined;
  // Unrestricted mode (v0.1.6 U1): chat is made on the next line; Mission asks only at request time.
  const loose = () => chat.loose();
  let mission = createMission({ workspace, recovery, settings, instance, lifecycle, allowed, drafts, lastRuns, notesRootAllowed: (...args) => notesRootAllowed(...args), configReadOnly: (file) => readOnly(file) });
  const chat = createChat({ ledger, workspace, adapterOverride, share, instance, lifecycle, socketPath: credentials?.socketPath, state, ownership, recovery });
  const autoArchive = () => archiveUnused({ chat, db: ledger.db }); // O302
  const deleteArchived = () => deleteOld({ chat, ledger }).catch(() => []); // the next daily run tries again
  const idleStop = (only) => stopUnused({ chat, db: ledger.db, only, kept: (id) => mcp.ownerAsks?.warm.kept(id) }); // the idle-chats stop
  // Near p9.slice's cap, the oldest quiet chat stops (memory-guard.mjs). Tests name a fake slice folder.
  const testing = process.env.P9_TEST_HOME;
  const own = process.platform === 'linux' ? null : ownPrograms(); // no slice there: P9 adds up its own programs
  const slice = own ? null : testing ? process.env.P9_TEST_SLICE : chatSlice();
  const unitOf = (id) => chat.scopes().find((c) => c.id === id)?.unit;
  const machineNow = () => (!testing ? (own ? ownMachine() : readMachine()) : process.env.P9_TEST_MACHINE ? readMachine({ proc: process.env.P9_TEST_MACHINE, cgroup: process.env.P9_TEST_MACHINE }) : Promise.resolve(null));
  // What a memory limit is judged by: this machine's RAM and what P9 holds that the kernel cannot drop.
  const memoryRoom = async () => {
    const [m, r] = await Promise.all([machineNow(), slice ? readSlice(slice) : null]);
    return { ...(m && { total: m.total }), used: r?.held ?? 0 };
  };
  const ownJob = own ? { job: (id) => own.job(unitOf(id)) } : {}; // a job its agent left running, where no scope tells
  const memory = startMemoryGuard({ dir: slice, machine: machineNow, ...(own && { whole: () => own.read(chat.scopes().map((c) => c.unit)), part: async (unit) => own.size(unit) }),
    scopes: () => chat.scopes(),
    // The chats that could stop now, by the idle stop's own rules, none stopped.
    idle: () => { const ids = []; stopUnused({ chat, db: ledger.db, oldest: Infinity, ...ownJob, stop: (id) => { ids.push(id); return true; } }); return ids; },
    command: async (folder) => (own ? own.biggest(folder) : biggestCommand(folder)),
    tell: (id, text) => { chat.remark(id, text).catch(() => {}); },
    // Under the test home it checks only when a test asks, so a slow test machine says nothing to other tests' screens.
    everyMs: testing ? Number(process.env.P9_MEMORY_CHECK_MS) || 0 : undefined,
    // Never in Settings > Chats: no chat stops for memory until the cap is at its limit (AT), where P9 itself slows down.
    // At the limit a job its agent left running (idle-stop.mjs scopeJob: a build tool's daemon too) holds no chat.
    act: (level, except) => {
      const list = chat.list(undefined, chat.liveFamily()), byId = new Map(list.map((c) => [c.id, c]));
      const live = list.filter((c) => chat.isLive(c.id)).map((c) => ({ id: c.id, state: c.state }));
      if (level !== 'at' && !chat.stopAfter()) return { live, stopped: [] };
      return { live, stopped: stopUnused({ chat, db: ledger.db, oldest: 1, list, except, ...(level === 'at' ? { job: () => false } : ownJob) }).map((id) => ({ id, title: byId.get(id)?.title })) };
    } });
  // archived = done with: stop it once idle. Archives in one turn (the unused-chats check's many) share one pass.
  let archivedNow = null;
  chat.archived((id) => {
    if (archivedNow) return void archivedNow.push(id);
    archivedNow = [id];
    setImmediate(() => { const ids = archivedNow; archivedNow = null; try { idleStop(ids); } catch { /* the 5-minute check tries again */ } });
  });
  const xfer = createXfer({ workspace, ownership, recovery, configReadOnly: (...args) => readOnlyAt(...args) });
  const update = createUpdate({ ownership, state, chat, lifecycle, version: updateVersion, root: updateRoot, archive: updateArchive, releases: updateReleases, turnLimit: updateTurnMs, nightly: () => nightlyHere() });
  // Rebuild + reload (remoteApp /rebuild): source checkouts only, as on the desktop (main.mjs source). A bundled daemon has no
  // lockfile or web sources; P9_PACKAGED=1 lets a test see what one answers (under the test home only, as P9_BUILD). Fixed argv, no shell, 10 minutes, one at a
  // time; the error carries only the last 3 lines of stderr, at most 300 characters. P9_BUILD is the tests' stand-in.
  const checkout = fileURLToPath(new URL('../../', import.meta.url));
  const buildable = () => !rebuildStandIns(process.env).packaged
    && ['package.json', 'pnpm-lock.yaml', 'apps/web/src/pages/next.astro'].every((name) => existsSync(path.join(checkout, name)));
  let building = null;
  const rebuild = (device) => new Promise((resolve) => {
    const stand = rebuildStandIns(process.env).build;
    const [command, args] = stand ? [stand, []] : ['pnpm', ['build']];
    const started = Date.now();
    console.error(JSON.stringify({ event: 'P9_REBUILD_STARTED', device, command: [path.basename(command), ...args].join(' ') }));
    execFile(command, args, { cwd: checkout, timeout: 600_000, maxBuffer: 16 * 1024 * 1024, windowsHide: true, env: { ...childEnv(process.env, process.platform, TOOL_NAMES), PATH: toolPath() } }, (error, _stdout, stderr) => {
      console.error(JSON.stringify({ event: 'P9_REBUILD_DONE', device, ok: !error, ms: Date.now() - started }));
      resolve(error ? { status: 500, error: 'build-failed', detail: String(stderr).trim().split('\n').slice(-3).join('\n').slice(0, 300) } : { status: 200, rebuilt: true });
    });
  });
  // Settings > General: the shell's welcome message is shown unless the desktop hid it (createChat made the prefs table).
  const greeting = () => ledger.db.prepare("SELECT value FROM prefs WHERE key = 'terminal-greeting'").get()?.value !== 'off';
  // A3 (3): Settings > General shows the Usage window's Tokens and Cost tabs (desktop and phone) unless it hid them. The
  // watcher writes telemetry.db either way.
  const telemetryTab = () => ledger.db.prepare("SELECT value FROM prefs WHERE key = 'telemetry-tab'").get()?.value !== 'off';
  const terminals = createTerminals({ ledger, workspace, lifecycle, socket: tmuxSocket, platform: terminalPlatform, greeting });
  // U11 Macros (SECURITY.md § Macros): runs in the terminals' tmux server (tmux only), so Stop All ends both.
  const macros = createMacros({ db: ledger.db, home: (ownership || state) && path.join(ownership || state, 'projects'), record: chat.projects.record,
    link: chat.macroLink, lifecycle, tmux: terminals.tmux, proc: process.platform !== 'linux' ? createProcessRunner() : null, ensureServer: terminals.ensureServer, serverState: terminals.serverState });
  chat.macroHooks(macros.hooks); // U11 hooks: settle
  // The one GitHub reader: a change in what it keeps wakes the live poll, and a changed link drops or reads a repository.
  const github = createGithubCache({ db: ledger.db, gh: ghApi, why: ghWhy, changed: chat.wakeAll });
  chat.githubCache(github);
  chat.projectsChanged(github.relinked);
  const git = createGit({ link: chat.macroLink, cache: github, wakeStopped: (repo, number) => prWake.stopped(repo, number), chatOf: (...pr) => prReview.find(...pr).chat, stopAfter: () => chat.stopAfter() || STOP_AFTER, writer: { who: chat.gitWriterFor, write: chat.writeOnce } }); // Git actions (SECURITY.md § Git actions)
  const prComments = createPrComments({ linkedRepo: git.linkedRepo }); // SECURITY.md § Pull request comments
  const prChecks = createPrChecks({ linkedRepo: git.linkedRepo }); // SECURITY.md § Pull request checks
  const prFiles = createPrFiles({ linkedRepo: git.linkedRepo }); // SECURITY.md § Pull request files
  const prReview = createPrReview({ db: ledger.db, chat, link: chat.macroLink, linkedRepo: git.linkedRepo }); // SECURITY.md § Pull request review
  const prManage = createPrManage({ chat, linkedRepo: git.linkedRepo, find: prReview.find, allOn: prReview.allOn, wrote: github.wrote }); // SECURITY.md § Managing a pull request
  const issueManage = createIssueManage({ linkedRepo: git.linkedRepo, wrote: github.wrote }); // SECURITY.md § Issues
  const machine = createMachine({ db: ledger.db, version: VERSION });
  let links = null;
  const makeAuth = () => {
    const made = createAuth({
      ledger,
      rpID: remote.rpID,
      legacyRpID: remote.legacyRpID ?? null,
      origin: remote.origin,
      isLinkActive: (id) => Boolean(links?.isLinkActive(id)),
      onDeviceChange: () => { void links?.broadcastSync(); },
    });
    made.onClose((device) => { phoneRoots.delete(device); push.sweep(); }); // unpaired: its alerts end with it
    return made;
  };
  let auth = null; // made with the phone listener: at the start with the remote flags, or later by openRemote below
  links = createMachineLinks({ db: ledger.db, machine });
  // Server mode's Dev Focus (threat model row 50): Linux and Mac daemons only, the editor's socket beside the daemon's own.
  const editor = transport === 'unix' && state ? daemonEditor({ socket: path.join(state, 'editor.sock'), unit: 'p9-editor-server-' + instance }) : null;
  // U11 preview on a remote P9 (SECURITY.md § Macros S9): pv.sock (0600) beside it, the tunnel's third forward.
  // Any port on this machine but P9's own: its phone and MCP listeners, as they are when a connection comes.
  const preview = transport === 'unix' && state ? previewSock(path.join(state, 'pv.sock'), async (_host, port) => ![server.remote, server.mcp].some((l) => l?.address()?.port === port)) : null;
  // File protection (threat model row 4): on unless the desktop turned it off; createChat made the prefs table.
  // v0.1.6 U5: no read or write reaches inside P9's own folders, whatever root a request names.
  guardFolders(state, recovery, ownership && (() => { try { return realpathSync.native(ownership); } catch { return ownership; } })());
  setProtection(ledger.db.prepare("SELECT value FROM prefs WHERE key = 'file-protection'").get()?.value !== 'off');
  const json = async (c) => {
    if (c.req.header('content-type') !== 'application/json') throw new Error('json-required');
    return c.req.json();
  };
  const reply = (c, { status, ...result }) => c.json(result, status);
  // EBUSY is 503 (try again), not 409, which the clients read as "the file changed", nor 423, which means a locked device.
  const statuses = { ENOENT: 404, EACCES: 403, EPERM: 403, EROFS: 403, EBUSY: 503, ENOSPC: 507, EDQUOT: 507, EIO: 500 };
  const onError = (error) => {
    if (error.message === 'session-ended') return new Response(JSON.stringify({ error: 'login-required' }), { status: 401, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
    // A Mission file a settings key names is not there (mission.mjs): which key, and its workspace-relative path from
    // settings.json, never the system's error text.
    if (error.message === 'file-not-found') return new Response(JSON.stringify({ error: 'file-not-found', setting: error.setting, file: error.file }), { status: 404, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
    // v0.1.6 U5: a path inside P9's state, recovery or ownership folder (packages/files guardFolders).
    if (error.message === 'private-folder') return new Response(JSON.stringify({ error: 'private-folder' }), { status: 403, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
    const invalid = error instanceof SyntaxError || ['unsafe-path', 'locked-path', 'unsafe-file', 'path-changed',
      'binary-or-oversize', 'invalid-save', 'json-required'].includes(error.message) || ['ELOOP', 'ENOTDIR'].includes(error.code);
    const code = Object.hasOwn(statuses, error.code) ? error.code : invalid ? 'REQUEST_REFUSED' : 'INTERNAL_FAILURE';
    if (code !== 'REQUEST_REFUSED') console.error(JSON.stringify({ event: 'P9_REQUEST_FAILED', code, system: error.system }));
    // locked: the name in the path File protection locks (packages/files partsFor), so a refusal can say which one.
    const locked = code === 'REQUEST_REFUSED' && typeof error.locked === 'string' ? { locked: error.locked } : {};
    return new Response(JSON.stringify({ error: code === 'REQUEST_REFUSED' ? 'request-refused' : 'storage-unavailable', ...locked }), {
      status: statuses[code] ?? (invalid ? 400 : 500), headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
    });
  };
  const hardening = async (c, next) => {
    c.header('Cache-Control', 'no-store');
    c.header('X-Content-Type-Options', 'nosniff');
    await next();
  };
  const messageLimit = bodyLimit({ maxSize: MAX_BYTES * 6 + 8192, onError: (c) => c.json({ error: 'body-too-large', message: 'The message and its files are over 12 MiB; nothing was sent.' }, 413) });
  // Review #659 5: the attach route's own cap (the 8 MiB file as base64 plus its JSON), picked here so the read stops at
  // it before the operation ledger reads the body, not after the 12 MiB every other route has.
  const attachLimit = bodyLimit({ maxSize: Math.ceil(ATTACH_LIMIT / 3) * 4 + 4096, onError: (c) => c.json({ error: 'too-large' }, 413) });
  const linkLimit = bodyLimit({ maxSize: 256 * 1024, onError: (c) => c.json({ error: 'payload-too-large' }, 413) });
  const limit = (c, next) => (c.req.path === '/mission/notes/attach' ? attachLimit : messageLimit)(c, next);

  // The routes both listeners serve. The login routes are remote-only.
  const api = new Hono();
  api.onError(onError);
  // Compress large read-only JSON API responses when the client accepts gzip (skip x-p9-op writes so operations() stores plain JSON).
  api.use('*', async (c, next) => {
    await next();
    if (c.req.header('x-p9-op') || !c.req.header('accept-encoding')?.includes('gzip')) return;
    const res = c.res;
    if (!res || res.headers.get('content-encoding') || !res.headers.get('content-type')?.startsWith('application/json')) return;
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length < 2048) { c.res = new Response(buf, { status: res.status, headers: res.headers }); return; }
    const gz = gzipSync(buf, { level: 1 });
    const headers = new Headers(res.headers);
    headers.set('content-encoding', 'gzip');
    headers.set('content-length', String(gz.length));
    headers.append('vary', 'Accept-Encoding');
    c.res = new Response(gz, { status: res.status, headers });
  });
  // Same settings on all my machines: a setting this request changed goes to the linked machines at once.
  api.use('*', async (c, next) => {
    await next();
    if (c.req.method !== 'GET' && fleet.on() && fleet.scan()) void links.broadcastSync().catch(() => { /* the next round tries again */ });
  });
  // F2: health hides the workspace path from phones. Row 24 separately exposes a chat's starting path to authenticated phones.
  // savedWorkspace: the folder the task or unit names, when it was not there at start and this run uses the default (main.mjs).
  // version: the daemon's own; the installed app counts a start healthy only when it matches its own (AU5, rollback.mjs).
  // from (O135): the folder this daemon runs from, so a window whose version differs can say where the old one is.
  api.get('/health', async (c) => c.json({ status: 'ok', phase: 11, writes: 'guarded', ...(c.get('device') ? {} : { workspace, boot, version: VERSION, node: process.versions.node, from: checkout.replace(/[\\/]$/, ''), ...(savedWorkspace ? { savedWorkspace } : {}) }),
    recoveryRecordCount: await recoveryCount() }));
  api.get('/machine', (c) => c.json(machine.read()));
  api.post('/machine', async (c) => {
    const result = machine.update(await json(c).catch(() => null));
    return c.json(result.status === 200 ? result.machine : { error: result.error }, result.status);
  });
  // The recovery folder is read again only when its mtime moved (an entry added or removed), not on every poll (finding 18).
  // ponytail: on a file system with whole-second mtimes, a record written in the same second as the last read shows at the next change.
  let recoveryCounted = { mtime: null, count: 0 };
  const recoveryCount = async () => {
    const { mtimeMs } = await stat(recovery);
    if (mtimeMs !== recoveryCounted.mtime) recoveryCounted = { mtime: mtimeMs, count: (await readdir(recovery)).filter((name) => name.startsWith('.p9-conflict-')).length };
    return recoveryCounted.count;
  };
  // File protection off also lifts these three read-only file rules.
  const readOnly = (file, name = file.toLowerCase()) => protection() && Boolean(
    // The registry is the script allowlist: an API that can rewrite it could run anything, so P9 never writes it.
    // ponytail: Builder edits registry.json outside P9; a reviewed registry editor would need its own confirm step.
    (settings?.registry !== undefined && name === settings.registry.toLowerCase())
    // The space holds button commands too, so it is read-only to P9 for the same reason.
    || (settings?.space && name === settings.space.toLowerCase())
    // workspace-hub still runs its own Python beside its registry until it retires, so the same rule covers that file.
    || (settings?.registry !== undefined && name === path.posix.join(path.posix.dirname(settings.registry), 'mission_control.py').toLowerCase()));
  // names: the root's (namesOf), when a caller asks for many files.
  const workspaceFile = (root, file, names = namesOf(root)) => {
    const absolute = names.map((at) => path.resolve(at, file)).find((full) => inside(workspace, full));
    return absolute ? path.relative(workspace, absolute).split(path.sep).join('/') : null;
  };
  const readOnlyAt = (root, file, names) => readOnly(workspaceFile(root, file, names) ?? '');
  // The space P9 made on the first space write (threat model row 69) goes into settings.json through the same queue as Settings saves.
  const useSpace = (file) => {
    const turn = settingsSaves.then(async () => {
      await reloadSettings();
      const disk = await settingsOnDisk();
      if (!disk.parsed) throw new Error(disk.error ? 'settings-invalid' : 'settings-missing');
      if (disk.parsed.space !== file) await replaceSettings(disk.text, parseSettings(JSON.stringify({ ...disk.parsed, space: file })));
    });
    settingsSaves = turn.then(() => {}, () => {});
    return turn;
  };
  const mcp = createMcp({ workspace, recovery, state, settingsFile, settings: () => settings, mission: () => mission, chat, links, readOnly, protection, useSpace, changeSettings: (change, granted) => changeSettings(change, granted), usage: async () => ({ ...await usageNow(), planSizes: sizes?.() }), macros, community, github });
  // SECURITY.md § A pull request's news. An answered Ask takes the news held for it along.
  const prWake = createPrWake({ db: ledger.db, chat, link: chat.macroLink, find: prReview.find, gate: (id) => mcp.ownerAsks?.gate(id, true) ?? null, askOpen: (id) => Boolean(mcp.ownerAsks?.unanswered(id)) });
  mcp.ownerAsks?.onAnswered((id) => prWake.along(id));
  // Same settings on all my machines (fleet-settings.mjs): carried by the links' own sync, both ways.
  let fleetTurn = Date.now(); // counts up at each change another machine made here, so an open window reads its settings again; from the clock, so no start of P9 repeats a count
  const fleetHas = fleetList({ db: ledger.db, chat, asks: () => mcp.ownerAsks, limitResume: () => mcp.limitResume, prWake, protection: () => protection(), protect: (on) => protect(on) });
  const fleet = createFleetSettings({ db: ledger.db, self: () => machine.read().id, keys: fleetHas.keys, find: fleetHas.find, changed: () => { fleetTurn++; chat.wakeAll(); } });
  links.shareSettings(fleet);
  // Stable or Nightly on this machine: the shared setting, which is also where a window keeps its own; with neither, the kind it runs.
  const nightlyHere = () => fleetHas.window().nightly ?? updateVersion.includes('-');
  // One press updates every linked machine (fleet-update.mjs).
  const fleetEngine = createFleetEngine({ db: ledger.db, update, root: updateRoot,
    installer: ownership && installedDaemon({ state }) ? createWindowsUpdate({ ownership, update, downloads: updateDownloads }) : null });
  const fleetUpdate = createFleetUpdate({ db: ledger.db, self: () => machine.read().id, version: updateVersion, nightly: nightlyHere, engine: fleetEngine, programs: fleetPrograms(),
    links: () => links.list().links, ask: links.askUpdate, spread: () => links.broadcastSync(), newest: update.channels, published: update.released, files: update.files, changed: () => chat.wakeAll() });
  links.shareUpdates(fleetUpdate);
  // Alerts on paired devices (SECURITY.md § Alerts): sent only while a device can reach this P9.
  const push = createPush({ db: ledger.db, chat, asks: mcp.ownerAsks, on: () => Boolean(auth) });
  // Dev Focus's second root (threat model row 41): a folder outside the workspace, set only by the desktop (POST /dev/root),
  // kept in memory only, and checked again on every use, as notes roots are. A save names it by the path main set, so a save from
  // the page of a folder Dev Focus has since left is refused, never written into the new one.
  let devRoot = null;
  const ownProjectFiles = async (root) => {
    const home = (ownership || state) && path.join(ownership || state, 'projects');
    const rel = home && path.relative(await realpath(home).catch(() => home), root).split(path.sep);
    if (rel?.length !== 2 || rel[1] !== 'files' || !/^[0-9a-f-]{36}$/i.test(rel[0])) return false;
    const own = await chat.projects?.filesStart?.(rel[0])?.catch(() => null);
    return !!own && await realpath(own).catch(() => null) === root;
  };
  const devCheck = async (folder) => {
    let root;
    try { root = await realpath(folder); } catch { return { status: 404, error: 'root-not-found' }; }
    const also = [state, ownership && await realpath(ownership).catch(() => ownership)].filter(Boolean);
    const info = await stat(root, { bigint: true }).catch(() => null);
    if (!info?.isDirectory()) return { status: 403, error: 'root-refused' };
    // An In P9 project's own files/ sits in P9's state, which rootRefused refuses: exactly that
    // folder, found again from its project id (filesStart: a real folder, no link), is allowed; nothing else inside the state.
    const identity = String(info.dev) + ':' + String(info.ino);
    if (await ownProjectFiles(root)) return { root, identity, privateRoot: true };
    if (await rootRefused(root, { workspace, recovery, also, loose: true })) return { status: 403, error: 'root-refused' };
    // A folder inside the workspace is opened as the workspace, with its own guards (File protection's read-only files).
    if (inside(await realpath(workspace), root)) return { status: 409, error: 'inside-workspace' };
    // A folder the person opened: their own files, so File protection locks no name in it (packages/files { opened }).
    const wideKind = await wideFolderKind(root, await realpath(workspace));
    return { root, opened: true, identity, wide: Boolean(wideKind), wideKind };
  };
  const notesKey = (name) => 'notes-root:' + name;
  const notesRootAllowed = async (name, root, wide) => {
    const saved = ledger.db.prepare('SELECT value FROM prefs WHERE key = ?').get(notesKey(name))?.value;
    if (!saved) return !wide || loose() || !await rootRefused(root, { workspace, recovery });
    if (isGuarded(root)) return false;
    const info = await stat(root, { bigint: true }).catch(() => null);
    return info?.isDirectory() && saved === JSON.stringify([root, String(info.dev), String(info.ino)]);
  };
  const rootConsentForNotes = (name, root, identity) => ledger.db.prepare('SELECT value FROM prefs WHERE key = ?')
    .get(notesKey(name))?.value === JSON.stringify([root, ...identity]);
  const keepNotesRoot = (name, root, identity) => ledger.db.prepare(
    'INSERT INTO prefs (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
  ).run(notesKey(name), JSON.stringify([root, ...identity]));
  async function approveNotesRoots(before, next, token, device) {
    const changed = [];
    for (const [name, folder] of Object.entries(next ?? {})) {
      const same = before?.[name] === folder;
      const root = await realpath(folder).catch(() => null);
      if ((!root || isGuarded(root)) && same) continue;
      if (!root || isGuarded(root)) return { status: 403, error: 'root-refused', detail: 'Choose a folder outside P9’s private data.' };
      const info = await stat(root, { bigint: true }).catch(() => null);
      if (!info?.isDirectory()) return { status: 404, error: 'root-not-found', detail: 'Choose an existing folder.' };
      const identity = [String(info.dev), String(info.ino)], wide = await wideFolder(root, await realpath(workspace));
      if (same && (!wide || rootConsentForNotes(name, root, identity))) continue;
      changed.push({ name, root, identity, wide });
    }
    const wide = changed.filter((target) => target.wide);
    const keep = () => { for (const { name, root, identity } of changed) keepNotesRoot(name, root, identity); };
    if (!wide.length) return { keep };
    const surface = 'notes:' + (device ?? 'desktop');
    const target = { root: JSON.stringify(wide.map(({ name, root }) => [name, root])), identity: JSON.stringify(wide), wide: true };
    if (!confirmRoot(surface, { grant: token }, target)) {
      const { grant, machine } = previewRoot(surface, target);
      return { status: 409, error: 'folder-confirmation-required', grant, machine, folders: wide.map(({ root }) => root) };
    }
    return { keep };
  }
  const rootChanged = { status: 409, error: 'dev-root-changed' };
  const rooted = async (granted) => {
    const target = await devCheck(granted.root);
    return target.root === granted.root && target.identity === granted.identity ? target : rootChanged;
  };
  const devTarget = (body) => {
    if (!body || typeof body !== 'object' || !Object.hasOwn(body, 'root')) return { root: workspace };
    if (!devRoot) return { status: 409, error: 'dev-root-unset' };
    return body.root === devRoot.root ? rooted(devRoot) : rootChanged;
  };
  const phoneRoots = new Map();
  // Files > Change folder on a phone names no chat, so the folders in use are the workspace, the home folder and the mapped drives.
  const phoneFolders = async (file) => networkPath(file) ? [await realpath(workspace), workspace, os.homedir(), ...await mappedShares(file)] : [];
  // A network path outside those is refused from its words, before the disk is asked: asking would contact the other computer.
  const phoneReach = async (file) => inReach(file, await phoneFolders(file));
  // asked: the request's path and to, names in that folder; folder: they name whole folders. One closed to a phone (phoneRefusal) is refused here, for every action.
  const phoneTarget = async (c, root, asked) => {
    const own = phoneRoots.get(c.get('device'));
    if (root === undefined) return { root: workspace };
    if (!own) return { status: 409, error: 'dev-root-unset' };
    if (root !== own.root) return rootChanged;
    for (const name of [asked?.path ?? '', asked?.to]) if (typeof name === 'string' && !name.includes('\0')) {
      const full = path.resolve(own.root, name);
      if (!await phoneReach(full)) return { status: 403, error: 'network-path' };
      // The real spelling, on a disk that takes any case; a name not there yet goes by its folder's.
      const real = await realpath(full).catch(() => realpath(path.dirname(full)).then((dir) => path.join(dir, path.basename(full)), () => full));
      const why = phoneRefusal(real, await phoneFolders(real), asked?.folder === true);
      if (why) return { status: 403, error: why };
    }
    return rooted(own);
  };
  // A preview can be confirmed once, by the same owner surface, for the directory identity it showed.
  const rootPreviews = new Map();
  const rootConsentKey = (surface, root) => 'folder-consent:' + JSON.stringify([surface, root]);
  const rootConsent = ledger.db.prepare('SELECT value FROM prefs WHERE key = ?');
  const saveRootConsent = ledger.db.prepare('INSERT INTO prefs (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');
  const rememberedRoot = (surface, target) => !target.wide && rootConsent.get(rootConsentKey(surface, target.root))?.value === target.identity;
  const rememberRoot = (surface, target) => {
    if (!target.wide) saveRootConsent.run(rootConsentKey(surface, target.root), target.identity);
  };
  function previewRoot(surface, target) {
    const until = Date.now() + 120000;
    for (const [key, preview] of rootPreviews) if (preview.until < Date.now() || key === surface) rootPreviews.delete(key);
    const grant = randomUUID();
    rootPreviews.set(surface, { grant, until, root: target.root, identity: target.identity });
    return { root: target.root, wide: target.wide ?? false, wideKind: target.wideKind ?? null, grant, machine: os.hostname(), ...(rememberedRoot(surface, target) && { remembered: true }) };
  }
  function confirmRoot(surface, input, target) {
    const preview = rootPreviews.get(surface);
    if (!preview || preview.grant !== input.grant || preview.until < Date.now()) return false;
    rootPreviews.delete(surface);
    return preview.root === target.root && preview.identity === target.identity;
  }
  const projectPicks = new Map();
  const projectSurface = (c) => 'project:' + (c.get('device') ?? 'desktop');
  // strict: the yes was asked for by name, so it is needed for any folder, wide or not. A yes is used once.
  const projectPick = (c, strict = false) => async (folder) => {
    if (!path.isAbsolute(folder)) {
      await listDirectory(workspace, folder);
      return null;
    }
    const target = await chat.outsideFolder(folder);
    const surface = projectSurface(c), confirmed = projectPicks.get(surface);
    if (!target || ((strict || target.wide) && !(confirmed?.root === target.folder && confirmed.identity === target.identity && confirmed.until >= Date.now())))
      throw new Error('unsafe-path');
    projectPicks.delete(surface);
    return target;
  };
  api.post('/project-folder', async (c) => {
    const body = await json(c), fields = body && Object.keys(body).sort().join();
    if (!['check,path', 'path,token'].includes(fields) || typeof body.path !== 'string' || !path.isAbsolute(body.path) ||
        (fields === 'check,path' ? body.check !== true : typeof body.token !== 'string')) return c.json({ error: 'request-refused' }, 400);
    const found = await chat.outsideFolder(body.path);
    if (!found) return c.json({ error: 'root-refused' }, 403);
    const target = { ...found, root: found.folder }, surface = projectSurface(c);
    if (body.check) {
      const { grant, machine, wide, wideKind } = previewRoot(surface, target);
      return c.json({ folder: found.folder, token: grant, machine, wide, wideKind, bypass: !wide });
    }
    if (!confirmRoot(surface, { grant: body.token }, target)) return c.json({ error: 'folder-changed' }, 409);
    for (const [key, receipt] of projectPicks) if (receipt.until < Date.now()) projectPicks.delete(key);
    projectPicks.set(surface, { ...target, until: Date.now() + 120000 });
    return c.json({ folder: found.folder });
  });
  // A file a chat's reply links outside the workspace is read and saved by its absolute path, on the desktop
  // and an enrolled phone, with authority from the chat that linked it (a phone reads one in any chat mode). Its folder passes Dev Focus's root
  // checks (devCheck); P9's own folders and a locked name anywhere on it are refused, as the link check refuses them.
  // folders: for a link of a signed-in phone or a linked machine's window, its chat's (linkFolders), to which a mapped drive is added and which phoneRefusal narrows further.
  const absTarget = async (file, folders = null) => {
    if (file.length > 4096 || file.includes('\0')) return { status: 400, error: 'request-refused' };
    const reach = folders && await withMapped(file, folders, mappedShares);
    if (reach && !inReach(file, reach)) return { status: 403, error: 'network-path' };
    // The links on the way are read before they are followed, as when it was found.
    try { if (reach) await checkNamed(file, reach, { phone: true, mapped: mappedShares }); }
    catch (error) { return error.away ? { status: 403, error: 'network-path' } : { status: 404, error: 'not-found' }; }
    const real = await realpath(file).catch(() => null);
    if (!real) return { status: 404, error: 'not-found' };
    // Asked for once: a look at a network drive that is off holds P9 until Windows gives up on it.
    let names; try { names = namesOf(real); } catch { return { status: 503, error: 'storage-unavailable' }; }
    if (isGuarded(real, undefined, names) || lockedOn(real, names)) return { status: 403, error: 'locked-path' };
    const why = folders && phoneRefusal(real, await withMapped(real, folders, mappedShares), false, undefined, names);
    if (why) return { status: 403, error: why };
    const target = await devCheck(path.dirname(real));
    // The folder was swapped since: the refusals above were asked of another one. The top of a share may come with its last slash or without.
    if (folders && !target.error && path.relative(target.root, path.dirname(real))) return { status: 403, error: 'locked-path' };
    return target.error ? target : { ...target, file: path.basename(real) };
  };
  // An enrolled device's own session, on this machine or by its pass from a linked one; never a linked machine's window (link:<id>).
  const isPhone = (c) => !!c.get('device') && !c.get('device').startsWith('link:');
  const isFar = (c) => !!c.get('device') && !isPhone(c);
  const outsidePath = (c, file, source) => (!c.get('device') || isPhone(c)) && typeof source === 'string' && CHAT_ID.test(source)
    && typeof file === 'string' && path.isAbsolute(file) && chat.providerCeiling(source) === 4;
  // A linked file outside the workspace, for a phone in any chat mode, for a linked machine's window only in Unrestricted mode (narrowed: asked again once it is read).
  const linkedTarget = async (c, source, file) => {
    const narrowed = () => (isFar(c) && chat.providerCeiling(source) !== 4 ? { status: 403, error: 'outside-folder' } : null);
    return narrowed() ?? { ...await absTarget(file, await chat.linkFolders(source)), narrowed };
  };
  // The desktop's reads stay in the workspace (its outside folder is read by Dev Focus's editor); a root here is the phone's.
  // No list takes a linked file's place (chat, source, project), and writeTarget saves one outside the workspace only in Unrestricted mode and never for a linked machine's window.
  const readTarget = async (c, list = false) => {
    const closed = c.get('device') && list;
    // A file in a chat's own temp or attachments folder, linked in its reply, in any mode, read-only.
    if (c.req.query('chat') !== undefined) return closed ? { status: 404, error: 'not-found' } : chat.mine(c.req.query('chat'), c.req.query('path'));
    if (c.req.query('source') !== undefined) {
      const source = c.req.query('source'), file = c.req.query('path');
      if (c.get('device') && !closed && CHAT_ID.test(source) && typeof file === 'string' && path.isAbsolute(file)) return linkedTarget(c, source, file);
      const target = outsidePath(c, file, source) ? await absTarget(file) : null;
      return target && outsidePath(c, file, source) ? target : { status: 403, error: 'outside-folder', detail: 'Open this folder in Dev Focus.' };
    }
    const project = c.req.query('project');
    if (project !== undefined) {
      if (closed) return { status: 404, error: 'not-found' };
      // O309: a folder project's tree reads its work folder too (readRoot), not only an In P9 project's files/.
      const got = await chat.projects?.readRoot?.(project, c.req.query('folder'))?.catch((error) => error);
      if (got instanceof Error) return got.code === 'ENOENT' ? { status: 404, error: 'not-found' } : { status: 400, error: got.message };
      // A phone's link names only an In P9 project's own files; a folder project's are found as workspace or outside files.
      if (c.get('device') && !got?.privateRoot) return { status: 404, error: 'not-found' };
      return got ?? { status: 404, error: 'unknown-project' };
    }
    return c.get('device') ? phoneTarget(c, c.req.query('root'), c.req.query()) : { root: workspace };
  };
  api.get('/files', async (c) => { const target = await readTarget(c); if (target.error) return reply(c, target);
    try { const got = await readWorkspaceFile(target.root, target.file ?? c.req.query('path'), { privateRoot: target.privateRoot, opened: target.opened, workspace, wide: target.wide }); stillAuthorized(); const narrowed = target.narrowed?.(); return narrowed ? reply(c, narrowed) : c.json(got); }
    catch (error) {
      if (target.privateRoot && error.message === 'locked-path') return c.json({ error: 'locked-path' }, 400);
      if (error.code === 'ENOENT') return c.json({ error: 'not-found' }, 404); // not there, not a disk fault
      throw error;
    } });
  // A workspace image for the Chat Focus file window (rows 23/26/27 adds): GET /files's walk and target, then row 27's size and
  // byte checks; anything else is not-an-image or request-refused, and its bytes stay here.
  api.get('/files/image', async (c) => {
    const target = await readTarget(c); if (target.error) return reply(c, target);
    try { const got = await readWorkspaceImage(target.root, target.file ?? c.req.query('path'), { privateRoot: target.privateRoot, opened: target.opened, workspace, wide: target.wide }); stillAuthorized(); const narrowed = target.narrowed?.(); return narrowed ? reply(c, narrowed) : c.json(got); }
    catch (error) {
      if (error.message === 'not-an-image') return c.json({ error: 'not-an-image' }, 415);
      if (error.code === 'ENOENT') return c.json({ error: 'not-found' }, 404);
      throw error;
    }
  });
  // The file tree never shows the folders P9 does not crawl (HEAVY: node_modules, .venv and the like).
  api.get('/files/list', async (c) => {
    const target = await readTarget(c, true); if (target.error) return reply(c, target);
    let entries;
    try { entries = await listDirectory(target.root, c.req.query('path') ?? '', { privateRoot: target.privateRoot, opened: target.opened, workspace, wide: target.wide }); }
    catch (error) { if (error.code === 'ENOENT') return c.json({ error: 'not-found' }, 404); throw error; }
    return c.json({ entries: entries.filter((entry) => !(entry.dir && HEAVY.includes(entry.name))) });
  });
  // U4 on a remote (a picker that steps in and out of folders): in Unrestricted mode the
  // desktop's New chat picker walks the whole computer, folders only, from an absolute path ('': the workspace). Links are
  // not listed; the chat's own start check (chat.mjs folderCheck) still decides. Off: refused.
  // for=files, a phone's Change folder: also its shortcuts (home, mounted drives), and a folder closed to it is listed with why.
  api.get('/files/folders', async (c) => {
    const browse = isPhone(c) && c.req.query('for') === 'files', places = browse ? credentialPaths() : [];
    const asked = (c.req.query('path') || workspace).replace(/^~(?=[\\/]|$)/, () => os.homedir());
    if (!path.isAbsolute(asked) || asked.length > 4096 || asked.includes('\0')) return c.json({ error: 'request-refused' }, 400);
    if (browse && !await phoneReach(asked)) return c.json({ error: 'network-path' }, 403);
    let at; try { at = await realpath(asked); } catch { return c.json({ error: 'not-found', ...(browse && { nearest: await nearestFolder(asked) }) }, 404); }
    const folders = browse ? await phoneFolders(at) : [];
    let names; try { names = namesOf(at); } catch { return c.json({ error: 'not-readable' }, 403); }
    // One look for the whole list: a listed folder is no link, so its names are the folder's with its own added.
    const closed = (name = '') => { const each = names.map((dir) => path.join(dir, name)); return (isGuarded(each[0], undefined, each) ? 'private-folder' : browse && phoneRefusal(each[0], folders, false, places, each)) || null; };
    // Review 3 L8: P9's own folders (U5) are neither walked nor listed; a chat cannot start in one either (folderCheck).
    const shut = closed(); if (shut) return c.json({ error: shut }, 403);
    const entries = await listDirectory(at, '', { wide: true, workspace, opened: true, ...(browse && { credentials: [] }) }).catch(() => null);
    if (!entries) return c.json({ error: 'not-readable' }, 403);
    const parent = path.dirname(at);
    const dirs = entries.filter((e) => e.dir).map((e) => e.name).sort().map((name) => { const full = path.join(at, name), why = closed(name); return { name, path: full, ...(why && { closed: why }) }; });
    return c.json({ path: at, workspace: await realpath(workspace), parent: parent === at ? null : parent, ...(browse && { home: os.homedir(), drives: await mountedDrives() }),
      dirs: browse ? dirs : dirs.filter((dir) => !dir.closed) });
  });
  api.get('/files/root', (c) => (c.get('device') ? c.json({ root: phoneRoots.get(c.get('device'))?.root ?? null }) : c.json({ error: 'not-found' }, 404)));
  api.post('/files/root', async (c) => {
    if (!isPhone(c)) return c.json({ error: 'not-found' }, 404); // the desktop's is POST /dev/root, from main; a linked machine's window has none
    const input = await json(c), device = c.get('device');
    const fields = input && typeof input === 'object' && Object.keys(input).sort().join();
    if (input?.path === null && fields === 'path') {
      phoneRoots.delete(device);
      rootPreviews.delete(device);
      return c.json({ root: null });
    }
    const preview = fields === 'check,path' && input.check === true;
    if ((!preview && fields !== 'grant,path' && fields !== 'path') || typeof input?.path !== 'string' || !path.isAbsolute(input.path))
      return c.json({ error: 'request-refused' }, 400);
    if (!await phoneReach(input.path)) return c.json({ error: 'network-path' }, 403);
    const target = await devCheck(input.path);
    if (target.error) return reply(c, target);
    const why = !target.privateRoot && isGuarded(target.root) ? 'private-folder' : phoneRefusal(target.root, await phoneFolders(target.root)); if (why) return c.json({ error: why }, 403);
    stillAuthorized();
    if (preview) return c.json(previewRoot(device, target));
    if (!confirmRoot(device, input, target) && !(fields === 'path' && rememberedRoot(device, target))) return c.json({ error: 'folder-confirmation-required' }, 409);
    rememberRoot(device, target);
    phoneRoots.set(device, target);
    return c.json({ root: target.root });
  });
  const withoutRoot = (body) => (body && typeof body === 'object' && Object.hasOwn(body, 'root') ? Object.fromEntries(Object.entries(body).filter(([key]) => key !== 'root')) : body);
  // The folder a save or a run of this body acts in, and the body with its path a name in that folder.
  const writeTarget = async (c, body) => {
    const dev = Boolean(body) && typeof body === 'object' && Object.hasOwn(body, 'root');
    if (!dev && body?.source !== undefined && c.req.method === 'PUT') {
      const { source, path: file, ...values } = body;
      const valid = () => outsidePath(c, file, source);
      const refusal = { status: 403, error: 'outside-folder', detail: 'Open this folder in Dev Focus.' };
      const target = valid() ? await absTarget(file, isPhone(c) ? await chat.linkFolders(source) : null) : null;
      if (!target || !valid()) return { target: refusal };
      return { target, dev, outside: true, narrowed: () => (valid() ? null : refusal), input: { ...values, path: target.file }, check: () => {
        stillAuthorized();
        if (!valid()) throw new Error('session-ended');
      } };
    }
    const target = await (c.get('device') ? phoneTarget(c, dev ? body.root : undefined, body) : devTarget(body));
    return { target, dev, outside: false, input: withoutRoot(body) };
  };
  const fileRuns = fileRunRoutes({ api, json, reply, db: ledger.db, workspace, terminals, writeTarget, readOnly: (file) => readOnly(file), platform: terminalPlatform });
  api.put('/files', async (c) => {
    if (c.req.header('content-type') !== 'application/json') return c.json({ error: 'json-required' }, 415);
    const { target, input: given, narrowed, check = stillAuthorized } = await writeTarget(c, await c.req.json());
    if (target.error) return reply(c, target);
    const input = parseSave(given);
    await reloadSettings();
    // The space file still
    // takes a pick of the board's active layout alone, checked against the exact bytes the save replaces (its hash). The server
    // writes its own text (pickedText), the file as read with only active changed: the sent bytes could hide more in a repeated key.
    // null: not a pick, so File protection refuses it.
    const activePick = async () => {
      if (!settings?.space || workspaceFile(target.root, input.path)?.toLowerCase() !== settings.space.toLowerCase()) return null;
      try {
        const disk = await readWorkspaceFile(target.root, input.path, { privateRoot: target.privateRoot, opened: target.opened, workspace, wide: target.wide });
        const was = JSON.parse(stripBom(disk.content)), now = JSON.parse(stripBom(input.content));
        return disk.hash === input.hash && activeOnly(was, now) ? pickedText(was, now) : null;
      } catch { return null; }
    };
    let content = input.content;
    if (readOnlyAt(target.root, input.path)) {
      const picked = await activePick();
      if (!picked) return c.json({ error: 'registry-read-only' }, 403);
      if (picked.problem) return c.json({ error: 'request-refused', detail: picked.problem }, 400);
      content = picked.text;
    }
    const result = await guardedSave(target.root, input.path, input.hash, content, recovery, check, { privateRoot: target.privateRoot, opened: target.opened, workspace, wide: target.wide }).catch((error) => {
      if (error.message !== 'session-ended' || !narrowed?.()) throw error;
      stillAuthorized(); // narrowed while it waited behind another save: the mode is why, not the sign-in
      return { kind: 'failed', reason: 'save-failed' };
    });
    if (result.kind === 'conflict') stillAuthorized(); // it carries the disk's text
    const why = result.reason === 'save-failed' && narrowed?.(); // the chat's mode was narrowed on the way: nothing was written
    if (why) return reply(c, why);
    if (result.draftRetained) console.error(JSON.stringify({ event: 'P9_DRAFT_RETAINED' }));
    if (result.kind === 'failed') console.error(JSON.stringify({ event: 'P9_REQUEST_FAILED', code: result.code, system: result.system }));
    // A text other than the one sent comes back, so the editor shows what the file holds.
    return c.json(result.kind === 'saved' && content !== input.content ? { ...result, content } : result, result.kind === 'saved' ? 200 : result.kind === 'conflict' ? 409 : statuses[result.code] ?? 500);
  });
  // New files and folders, rename and delete (threat model row 4, amended for the phone's Files view): Dev Focus's editor and
  // the /next Files panel on the desktop and a paired phone, behind the phone's session and CSRF token. A root names the
  // desktop's Dev Focus folder (devTarget) or the phone's own outside folder (phoneTarget), as for a save.
  const fileTarget = (c, body) => (c.get('device') ? phoneTarget(c, body && typeof body === 'object' && Object.hasOwn(body, 'root') ? body.root : undefined, body) : devTarget(body));
  // Create-only through packages/files, so it never replaces a file.
  api.post('/files', async (c) => {
    if (c.req.header('content-type') !== 'application/json') return c.json({ error: 'json-required' }, 415);
    const body = await c.req.json(), target = await fileTarget(c, body), input = withoutRoot(body);
    stillAuthorized(); // a phone signed out during the folder check writes nothing
    // { path, folder: true }: New Folder, createDirectory's no-link walk; never replaces a name.
    const folder = Object.keys(input ?? {}).sort().join() === 'folder,path' && input.folder === true;
    if (!input || typeof input !== 'object' || (!folder && Object.keys(input).sort().join() !== 'content,path') || typeof input.path !== 'string' || (!folder && typeof input.content !== 'string')) return c.json({ error: 'request-refused' }, 400);
    if (target.error) return reply(c, target);
    if (readOnlyAt(target.root, input.path)) return c.json({ error: 'registry-read-only' }, 403);
    try { return folder ? (await createDirectory(target.root, input.path, { privateRoot: target.privateRoot, opened: target.opened, workspace, wide: target.wide }), c.json({ kind: 'created' }, 201)) : c.json(await createFile(target.root, input.path, input.content, { privateRoot: target.privateRoot, opened: target.opened, workspace, wide: target.wide }), 201); }
    catch (error) { if (error.code === 'EEXIST') return c.json({ error: 'file-exists' }, 409); throw error; }
  });
  // Rename or move (PATCH { path, to }) and delete (POST /files/remove { path, hash }) of one file, through packages/files'
  // guarded walk: locked names refused, no link followed, the real folder inside the root. A rename never replaces a name;
  // a delete needs the bytes the page read (hash) and keeps a copy in the recovery folder first.
  // folder: true renames or deletes a whole folder (a delete moves it into the recovery folder, so it needs no hash), only
  // in a folder the person opened outside the workspace: in the workspace a folder may hold names File protection locks.
  // permanent: true (a delete only): Delete permanently.
  const explorer = async (c, keys, deleting = false) => {
    const body = await json(c), target = await fileTarget(c, body), given = withoutRoot(body);
    stillAuthorized(); // a phone signed out during the folder check writes nothing
    const { folder, permanent, ...input } = given && typeof given === 'object' ? given : { folder: null };
    if (![undefined, true].includes(folder) || ![undefined, ...(deleting ? [true] : [])].includes(permanent) || Object.keys(input).sort().join() !== (folder ? keys.replace('hash,', '') : keys) || Object.values(input).some((value) => typeof value !== 'string')) return { status: 400, error: 'request-refused' };
    if (target.error) return target;
    // A whole folder is renamed or deleted only in a folder opened outside the workspace, and never one holding the workspace.
    if (folder && (!target.opened || [input.path, input.to].some((name) => name !== undefined && holdsWorkspace(target.root, name, workspace, savedWorkspace)))) return { status: 403, error: 'folder-in-workspace' };
    if ([input.path, input.to].some((name) => name !== undefined && readOnlyAt(target.root, name))) return { status: 403, error: 'registry-read-only' };
    return { root: target.root, input, folder, permanent: permanent === true, options: { privateRoot: target.privateRoot, opened: target.opened, workspace, wide: target.wide, folder } };
  };
  // A folder moved into itself (EINVAL), a recovery folder on another drive (EXDEV), a folder with a file open inside it
  // (EBUSY; Windows says EACCES or EPERM): refused in words, nothing moved.
  const moveRefused = (c, error) => {
    const code = { EEXIST: 'file-exists', EINVAL: 'into-itself', EXDEV: 'recovery-elsewhere', ENOTEMPTY: 'file-exists', EBUSY: 'file-open', ...(process.platform === 'win32' && { EACCES: 'file-open', EPERM: 'file-open' }) }[error.code];
    if (code) return c.json({ error: code }, 409);
    throw error;
  };
  api.patch('/files', async (c) => {
    const asked = await explorer(c, 'path,to');
    if (asked.error) return reply(c, asked);
    try { await moveFile(asked.root, asked.input.path, asked.input.to, asked.options); fileRuns.moved(asked.root, asked.input.path, asked.input.to); return c.json({ kind: 'moved' }); }
    catch (error) {
      if (error.code === 'ENOENT') return c.json({ error: 'not-found' }, 404);
      // Here the other drive is the chosen folder's (one mounted inside the root), not the recovery folder's.
      if (error.code === 'EXDEV') return c.json({ error: 'other-drive' }, 409);
      return moveRefused(c, error);
    }
  });
  // A delete goes to the system trash (where: 'trash'), as a file manager's does; where there is none to use, the
  // recovery folder keeps it for DELETED_KEEP_MS (where: 'recovery'). permanent frees the space at once (where: 'gone').
  // ponytail: the system trash on Linux only. Node has no Recycle Bin call, so Windows (and macOS) keep the recovery folder.
  const trashFallback = (error) => ['EXDEV', 'EROFS', 'EACCES', 'EPERM', 'ENOSPC', 'EDQUOT'].includes(error.code);
  // A trash that cannot be opened (a read-only drive, a file where its folder goes) is no trash: the recovery folder keeps it.
  const trashOf = (abs) => (process.platform === 'linux' ? openTrash(abs).catch(() => null) : null);
  api.post('/files/remove', async (c) => {
    const asked = await explorer(c, 'hash,path', true);
    if (asked.error) return reply(c, asked);
    const { root, input, folder, permanent } = asked, abs = path.resolve(root, ...input.path.split('/'));
    const tag = 'dev-delete-' + new Date().toISOString().replace(/[:.]/g, '-') + '-' + randomUUID().slice(0, 8);
    const into = (place, name) => moveFile(root, input.path, name, { ...asked.options, recovery: place });
    // The checked move into the trash; null when that trash cannot take it, so the delete falls back.
    const toTrash = async () => {
      const trash = await trashOf(abs);
      if (!trash) return null;
      try { const name = await intoTrash(abs, trash, into); return { where: 'trash', trash: path.join(trash.files, name) }; }
      catch (error) { if (trashFallback(error)) return null; throw error; }
    };
    if (folder) {
      // The recovery folder's name: the tag and the folder's own, trimmed to the 255 bytes a name may have.
      let kept = tag + '-' + path.basename(input.path);
      while (Buffer.byteLength(kept) > 255) kept = [...kept].slice(0, -1).join('');
      try {
        if (permanent) {
          // Moved whole by the checked rename into a folder P9 made (the recovery folder, or on another drive that
          // drive's trash), then removed there: rm only ever runs on that new path, never on the person's folder.
          let place = recovery;
          try { await into(place, kept); }
          catch (error) { if (error.code !== 'EXDEV' || process.platform === 'win32' /* no trash to open there */) throw error; place = (await openTrash(abs)).files; await into(place, kept); }
          // The folder has left its place now: an rm that stops part way (a read-only folder inside) is not a refusal.
          // What is left stays where it was moved, and the reply says where.
          try { await rm(path.join(place, kept), { recursive: true, force: true }); }
          catch { return c.json(place === recovery ? { kind: 'removed', where: 'recovery', recovery: path.join(recovery, kept) } : { kind: 'removed', where: 'trash', trash: path.join(place, kept) }); }
          return c.json({ kind: 'removed', where: 'gone' });
        }
        const trashed = await toTrash();
        if (trashed) return c.json({ kind: 'removed', ...trashed });
        await into(recovery, kept);
        return c.json({ kind: 'removed', where: 'recovery', recovery: path.join(recovery, kept) });
      } catch (error) { if (error.code === 'ENOENT') return c.json({ kind: 'gone' }, 404); return moveRefused(c, error); }
    }
    // MAX_BYTES, the editor's own file limit: a bigger file is refused unread, so each recovery copy (kept DELETED_KEEP_MS) stays small.
    let result;
    try {
      result = await removeFile(root, input.path, input.hash, recovery, tag, { ...asked.options, maxBytes: MAX_BYTES,
        ...(permanent ? { keep: false } : { move: toTrash }) });
    } catch (error) { if (error.code === 'ENOENT') return c.json({ kind: 'gone' }, 404); return moveRefused(c, error); }
    if (result.kind === 'removed' && !result.where) result.where = permanent ? 'gone' : 'recovery';
    return c.json(result, { removed: 200, gone: 404, 'too-big': 413 }[result.kind] ?? 409);
  });
  // M2: the settings file is read again on every Mission request and swapped in when its text changed, so an edit shows
  // in the next refresh with no restart. A file that no longer parses keeps the last good settings (the overview says so).
  // ponytail: one small file read per Mission request; a watcher if that ever shows up in a profile.
  let settingsText, settingsError = null, firstWrite;
  const reloadSettings = async (firstRun = false) => {
    if (!settingsFile) return;
    let text;
    try { text = await readAsset(settingsFile, 'utf8'); } catch (error) { if (error.code !== 'ENOENT') return; }
    // Fresh-install finding 2 (threat model row 17): Mission's first request with no settings file writes {} once, create-only and
    // owner-only, so Mission starts empty at its onboarding card. No workspace file is made. A file deleted after settings
    // loaded is not written again (the last good settings stay, as below), and an existing file is never opened for writing.
    // One write for the daemon's life, and it lands whole (O4b): {} goes into a temp file that link() then names, so no
    // reader (another request, /setup, another process) ever sees the name with an empty file behind it. link() fails
    // with EEXIST rather than replacing, so a file someone made meanwhile is kept.
    // ponytail: needs hard links where settings.json lives (ext4, NTFS, APFS have them). On a filesystem without them
    // (vfat, some FUSE mounts) no file is made and Mission answers settings-missing until the user saves settings.
    if (firstRun && text === undefined && !settings && settingsText === undefined) {
      firstWrite ??= (async () => {
        await mkdir(path.dirname(settingsFile), { recursive: true, mode: 0o700 }).catch(() => {});
        const temporary = settingsFile + '.' + randomUUID() + '.new', file = await open(temporary, 'wx', 0o600).catch(() => null);
        if (!file) return;
        try { try { await file.writeFile('{}\n'); await file.sync(); } finally { await file.close(); } await link(temporary, settingsFile).catch(() => {}); }
        finally { await unlink(temporary).catch(() => {}); }
      })().catch(() => {});
      await firstWrite;
      text = await readAsset(settingsFile, 'utf8').catch(() => undefined);
    }
    if (text === settingsText) return;
    settingsText = text;
    if (text === undefined) { settingsError = null; return; } // deleted: the last good settings stay until a valid file returns
    try { settings = parseSettings(text); settingsInvalid = false; settingsError = null; }
    catch (error) { settingsError = String(error.message).slice(0, 200); if (!settings) settingsInvalid = true; return; }
    mission.setSettings(settings);
  };
  // What a restart would apply: no settings.json key needs one (all of them are read per request), so the only reason is a
  // saved workspace folder that was missing at start (main.mjs); the desktop button restarts the service once it is back.
  const restart = () => (savedWorkspace ? { needed: true, reason: 'workspace-folder-missing', folder: savedWorkspace } : { needed: false });
  for (const route of ['/mission', '/mission/*', '/scripts/*', '/runs/*', '/apps/*', '/pages/*']) {
    api.use(route, async (c, next) => { await reloadSettings(true); return settings ? next() : c.json({ error: settingsInvalid ? 'settings-invalid' : 'settings-missing' }, 503); });
  }
  api.get('/mission', async (c) => c.json({ ...(await mission.overview()), fileProtection: protection(), settingsError, restart: restart(), update: update.brief() }));
  api.post('/mission/answer', async (c) => reply(c, await mission.answer(await json(c))));
  // Data tiles (row 70): the client asks only while Mission shows the tile; the daemon holds each tile to one run per 30 s.
  api.get('/mission/data', async (c) => reply(c, await mission.data(c.req.query('id'))));
  api.get('/mission/card', async (c) => reply(c, await mission.card(c.req.query('id'))));
  // Bento's community catalog (community.mjs): read from GitHub only when the Add panel asks.
  api.get('/mission/community', async (c) => reply(c, await community()));
  api.post('/mission/data/allow', async (c) => reply(c, await mission.allow(await json(c))));
  // Fix with Claude: the daemon reads the file again and seeds a Claude chat with it; the client names only the folder
  // and file, never prompt text.
  api.post('/mission/fix', async (c) => {
    // MC-1: mode, the start mode the window shows on its pill, so the chat runs in what the pill says (one of Claude's names).
    const { id, path: file, mode } = (await json(c)) ?? {};
    if (mode !== undefined && !chat.modeNames('claude').includes(mode)) return reply(c, { status: 400, error: 'request-refused' });
    // Wall 15: a space folder's file. The folder's own fix text (the user's space file) leads; the daemon reads both again.
    if (id !== undefined) {
      const read = await mission.folderRead(id, file, { toAgent: true });
      if (read.status !== 200) return reply(c, read);
      if (!read.fix) return reply(c, { status: 404, error: 'no-fix', detail: 'This folder has no fix text in the space file.' });
      const made = await chat.create({ provider: 'claude', title: 'Fix: ' + file.split('/').pop().slice(0, 100) });
      const sent = await chat.prompt(made.conversation, { text: `${read.fix}\n\nThe file is ${file}:\n\n${read.text.slice(-90_000)}`, ...(mode && { mode }) });
      return reply(c, sent.status === 202 ? { status: 201, conversation: made.conversation } : sent);
    }
    return reply(c, { status: 400, error: 'bad-request' });
  });
  // Notes (threat model row 34): both listeners, the same gates; mission.mjs checks the root, path and kind.
  api.get('/mission/folder', async (c) => reply(c, await mission.folderList(c.req.query('id'))));
  // Checklists (threat model row M4-a): mission.mjs lists the files, and writes one mark or one review line over the hash read.
  api.get('/mission/checklist', async (c) => reply(c, await mission.checklist(c.req.query('id'))));
  api.post('/mission/checklist', async (c) => reply(c, await mission.checklistSet(await json(c))));
  // Both listeners: the phone's Bento has the same Archive control as the desktop's.
  api.post('/mission/folder/archive', async (c) => reply(c, await mission.folderArchive(await json(c))));
  api.get('/mission/folder/file', async (c) => reply(c, await mission.folderRead(c.req.query('id'), c.req.query('path'))));
  api.get('/mission/notes', async (c) => reply(c, await mission.notesList(c.req.query('root'))));
  api.post('/mission/notes/create', async (c) => reply(c, await mission.notesCreate(await json(c))));
  api.post('/mission/notes/attach', async (c) => reply(c, await mission.notesAttach(await json(c))));
  api.post('/scripts/:id/run', async (c) => reply(c, await mission.run(c.req.param('id'), await json(c))));
  api.get('/runs/:id', (c) => reply(c, mission.output(c.req.param('id'), Number(c.req.query('from') ?? 0))));
  api.post('/apps/:id/launch', async (c) => reply(c, await mission.launch('apps', c.req.param('id'), await json(c))));
  api.post('/pages/:id/launch', async (c) => reply(c, await mission.launch('pages', c.req.param('id'), await json(c))));
  api.get('/chat-safety', async (c) => {
    const id = c.req.query('chat');
    return id === undefined ? c.json(chat.safetyState()) : reply(c, await chat.safetyFor(id));
  });
  api.post('/chat-safety', async (c) => reply(c, chat.setSafety(await json(c))));
  api.get('/agent-lock', (c) => reply(c, chat.lock()));
  api.get('/agents', (c) => c.json(publicAgents(chat.offeredModes()))); // CAT-1: the agent catalog, no paths or commands
  // Settings > Security (c18, threat model rows 15, 4, 49 and 66): the phone changes the agent lock, File protection and
  // Mission Control files too, through the desktop's own handlers, behind its session, CSRF and the op ledger.
  api.post('/agent-lock', async (c) => reply(c, await chat.setLock(await json(c))));
  // ?lists=fresh (O47): a window or phone asks, and the first ask of a daemon run reads each agent's lists fresh.
  // Read head cursor before chat.list() so clients can bootstrap cursor + list in one ordered round-trip.
  const headCursor = ledger.db.prepare('SELECT COALESCE(MAX(cursor), 0) AS n FROM events');
  // name: Settings' "Your name", as a desktop window told it, for a signed-in phone's greeting; a linked machine's window gets none.
  api.get('/chat', (c) => {
    const cursor = Number(headCursor.get().n), name = c.get('device')?.startsWith('link:') ? null : fleetHas.find('window:name').get();
    return c.json({ cursor, ...(name && { name }), conversations: chat.list().filter((row) => !chat.hidden(row.id)), lists: chat.lists(c.req.query('lists') === 'fresh') });
  });
  // Each provider profile's id, name and model names, for New chat in a window whose own P9 is
  // older than /profiles below on this listener.
  api.get('/profiles/names', (c) => reply(c, chat.profiles.names()));
  // Provider profiles, on the desktop and a signed-in phone. A key goes in and never comes out: no answer holds one.
  api.get('/profiles', (c) => reply(c, chat.profiles.list()));
  api.post('/profiles', async (c) => reply(c, chat.profiles.save(await json(c))));
  api.delete('/profiles/:id', (c) => reply(c, chat.profiles.remove(c.req.param('id'))));
  // The front chat's switch and name, and the one open now (chat.mjs frontSetting). The phone reads and sets it as the desktop does.
  // machine: whose P9 this is, since a window with linked machines shows chats that read their own machine's prompts.
  const frontNow = () => ({ ...chat.frontSetting(), machine: machine.read().name, machineId: machine.read().id }), frontJob = scopeJobOf(chat);
  api.get('/front', (c) => c.json(frontNow()));
  // The open front chat goes on with the saved prompt, once it is idle (chat.mjs reloadFront).
  api.post('/front/reload', async (c) => { const r = await chat.reloadFront((id) => { const row = ledger.db.prepare('SELECT id, provider, session FROM conversations WHERE id = ?').get(id); return ownWork(row, row.session, frontJob); });
    return reply(c, r.status === 200 ? { status: 200, ...frontNow() } : r); });
  // Or one of its two prompts: { prompt: 'front' | 'lane', text } (text null: back to the shipped one).
  // Or whether it may wake stopped chats: { wake }.
  api.post('/front/setting', async (c) => { const b = await json(c).catch(() => null);
    const r = b && Object.hasOwn(b, 'prompt') ? chat.setPrompt(b.prompt, b.text) : b && Object.hasOwn(b, 'wake') ? chat.setFrontWakes(b.wake) : chat.setFrontOn(b?.on);
    return reply(c, r.error ? r : { status: 200, ...frontNow() }); });
  // The notes every chat keeps (chat-notes.mjs): { on }, or { text } (null: back to the shipped instructions).
  const notesNow = () => ({ ...chat.notesSetting(), machine: machine.read().name, machineId: machine.read().id });
  api.get('/chat-notes', (c) => c.json(notesNow()));
  api.post('/chat-notes', async (c) => { const r = chat.setNotes(await json(c).catch(() => null)); return reply(c, r.error ? r : { status: 200, ...notesNow() }); });
  // The user's rules for every chat, what P9 learned, the pages' lines and the ideas (chat.mjs memorySetting, setMemory, setLines).
  const memoryNow = (r) => ({ status: 200, ...r, machine: machine.read().name, machineId: machine.read().id });
  api.get('/work-memory', (c) => reply(c, memoryNow(chat.memorySetting())));
  api.post('/work-memory', async (c) => { const r = await chat.setMemory(await json(c).catch(() => null)); return reply(c, r.error ? r : memoryNow(r)); });
  api.get('/work-memory/ideas', (c) => reply(c, chat.ideas()));
  api.post('/work-memory/lines', async (c) => reply(c, await chat.setLines(await json(c).catch(() => null))));
  api.get('/projects/:id/memory', async (c) => reply(c, await chat.projectMemory(c.req.param('id'))));
  // Suggest my next message (chat.mjs nextMessage): { on }, or { codex } for Codex chats.
  api.get('/next-message', (c) => c.json(chat.nextMessage()));
  api.post('/next-message', async (c) => { const b = await json(c).catch(() => null);
    return reply(c, { status: 200, ...(b?.codex !== undefined ? chat.setCodexGuess(b.codex) : chat.setNextMessage(b?.on)) }); });
  api.post('/chat', async (c) => reply(c, await chat.create(await json(c), c.req.header('x-p9-op'), undefined, c.get('device') ?? '')));
  api.get('/chat/events', async (c) => { const only = c.req.query('only'), look = c.req.query('look')?.split(',').filter((id) => CHAT_ID.test(id)).slice(0, 16), until = c.req.query('until'), tail = c.req.query('tail');
    // look: the chats a focused window has on screen as it asks, so an alert about one is not sent (push.mjs).
    if (look?.length) push.look(look);
    // github (sent only while the page is on screen): the count of GitHub changes it last heard. The reply carries the count
    // now, at once when it is another; the page then reads again what it shows of them.
    const heard = c.req.query('github'); if (heard !== undefined) github.seen();
    const read = await chat.events(Number(c.req.query('after') ?? 0), heard !== undefined && Number(heard) !== github.changes() ? 0 : Number(c.req.query('wait') ?? 0), only === undefined ? undefined : only.split(',').filter(Boolean), until === undefined ? undefined : Number(until), tail === undefined ? undefined : Number(tail), c.req.query('shots') === '1', c.req.query('far') === '1');
    // Near its memory cap, every screen's feed carries what P9 says about it (memory-guard.mjs). boot: this daemon's start,
    // so a screen whose feed now names another knows P9 restarted. health: every reading that went wrong or came back,
    // by name, for /next to say each once (memory-guard.mjs health()).
    const health = { ...memory.health(), ...mcp.jobs.notices() };
    // Its connection ends with a closing answer: kept, the screen would ask again on it, round and round, and hold the stop.
    if (read.closing) c.header('connection', 'close');
    return reply(c, read.status === 200 ? { ...read, boot: boot.started, fleet: fleetTurn, github: github.changes(), ...(memory.state() && { memory: memory.state() }), ...(Object.keys(health).length && { health }) } : read); });
  // The slice's memory now and its last 24 h, a reading a minute (memory-guard.mjs), for p9 doctor and a report.
  api.get('/memory', (c) => c.json({ state: memory.state(), history: memory.history() }));
  // P8: a signed-out Codex has no plan figure (its old sessions would show one months old) and is named signed out. Claude
  // is left out: on a Mac its login is in the Keychain, so a missing credentials file says nothing.
  // One answer for the page and for a sprint script's input (sprint-hooks.mjs). look = false (the usage history's tick)
  // takes each poll's last answer and starts no read, and leaves the projection to the tick. O244: each window carries
  // its projected % at the reset.
  // Test home only: the usage poll and the key spend store share a clock shifted by P9_TEST_CLOCK_SHIFT_MS, so a test
  // holds the UTC day its stored readings are dated by.
  const shift = process.env.P9_TEST_HOME ? Number(process.env.P9_TEST_CLOCK_SHIFT_MS) || 0 : 0, usageClock = () => Date.now() + shift;
  const accountUsage = createAccountUsage({
    now: usageClock,
    profiles: () => chat.profiles.list().profiles,
    savedKey: (id) => chat.profileSavedKey(id),
    liveAccounts: () => chat.liveAccounts(),
    limitHits: () => chat.limitHits(),
    onLimitHit: (account) => chat.recordAccountLimitHit(account),
    onSpend: (reading) => history?.recordSpend(reading),
    apiOverrides: accountApi,
  });
  const usageNow = async (look = true) => {
    const { claudeLive, ...usage } = ledger.usage(), window = await claudeWindow(agentDirs(os.homedir()).claudeDir);
    const contexts = usage.contexts?.map((item) => (window && item.provider === 'claude' && item.size > window ? { ...item, size: window } : item));
    // r3 4: an agent P9 does not ship (AGY) and that is not installed is not polled and has no usage row (not "not logged in").
    const absent = new Set((await Promise.all(CATALOG.map(async (a) => a.signIn.kind === 'external' && !(await onPath(a.binary)) && a.id))).filter(Boolean));
    const limits = await planLimits({ home: os.homedir(), polled: Object.fromEntries(Object.entries(polls).map(([id, poll]) => [id, absent.has(id) ? null : look ? poll.look() : poll.peek?.() ?? null])), live: { claude: claudeLive } });
    const on = await signedIn(), signedOut = CATALOG.filter((a) => a.usage.hideSignedOut && !on[a.id] && !absent.has(a.id)).map((a) => a.id);
    const hits = chat.limitHits();
    const builtIn = Object.fromEntries(Object.entries(limits).filter(([id]) => !absent.has(id)).map(([id, row]) => {
      if (signedOut.includes(id)) return [id, null];
      const hit = Number.isFinite(hits[id]) ? hits[id] : null;
      if (row) return [id, hit !== null ? { ...row, lastLimitHit: hit } : row];
      if (hit !== null) {
        const agent = CATALOG.find((a) => a.id === id);
        return [id, { name: agent?.name ?? id, notReported: true, reason: 'no plan limits recorded yet', lastLimitHit: hit, asOf: hit, stale: true, pool: agent?.usage.pool ?? id, sharedWith: [] }];
      }
      return [id, null];
    }));
    const accounts = accountUsage.read(look);
    const all = { ...builtIn, ...accounts, signedOut };
    return { ...usage, ...(contexts && { contexts }), limits: look && history ? history.annotate(all) : all };
  };
  // O244 (b): a row per provider and window every 10 min in usage-limits.db beside the ledger (P9_USAGE_HISTORY_MS: tests).
  const history = ownership && startUsageHistory({ file: path.join(ownership, 'usage-limits.db'), now: usageClock, read: async () => (await usageNow(false)).limits,
    ...(process.env.P9_TEST_HOME && Number(process.env.P9_USAGE_HISTORY_MS) > 0 && { everyMs: Number(process.env.P9_USAGE_HISTORY_MS) }) });
  api.get('/usage', async (c) => c.json({ ...await usageNow(), telemetryTab: telemetryTab() }));
  // The Tokens and Cost views, from the watcher's telemetry.db (usage-turns.mjs), and the Cost view's stored account key
  // spend per UTC day (usage-limits.db), with why an account's key is not read (gaps), even while the turns cannot be. ?days=1|7|30|90. OpenRouter's price list is asked for only when a turn in the range
  // ran on OpenRouter, and waited for at most 2 s (the desktop gives a read 10 s): past that the turns come back unpriced
  // and a later read has the prices.
  const openRouterPrices = createOpenRouterPrices({ base: accountApi.openrouter });
  api.get('/usage/turns', async (c) => {
    if (!ownership) return c.json({ state: 'unavailable' });
    const file = path.join(ownership, 'telemetry.db');
    const days = c.req.query('days'), page = readTurns({ file, days });
    const openRouter = page.rows?.some((row) => row.pool === 'openrouter') ? await openRouterPrices(2000) : null;
    const turns = openRouter ? readTurns({ file, days, openRouter }) : page;
    const spend = history.readSpend(turns.days), profiles = chat.profiles.list().profiles, savedKey = (id) => chat.profileSavedKey(id);
    const gaps = ACCOUNTS.filter((a) => a.keySpend).map((a) => ({ name: a.name, reason: unreadKeyReason(a, profiles, savedKey) })).filter((g) => g.reason);
    const rows = spend.rows.map((row) => ({ ...row, name: ACCOUNTS.find((a) => a.id === row.provider)?.name ?? row.provider }));
    return c.json({ ...turns, keySpend: { ...spend, rows, gaps } });
  });
  // Each plan's size, learned from this P9's own turns and readings (plan-size.mjs), for plan_usage's size and workLeft.
  const sizes = ownership && planSizes({ limitsFile: path.join(ownership, 'usage-limits.db'), turnsFile: path.join(ownership, 'telemetry.db') });
  api.get('/usage/plan', async (c) => c.json(usageReport((await usageNow()).limits, Date.now(), sizes?.()))); // USE-1: plan_usage's answer
  api.post('/anymouse', async (c) => reply(c, await anymouse(await json(c))));
  const previewLink = linkPreviews();
  api.post(LINK_PREVIEW_ROUTE, async (c) => {
    const url = webLink((await json(c).catch(() => null))?.url);
    if (!url) return c.json({ error: 'invalid-url' }, 400);
    stillAuthorized();
    const preview = await previewLink(url);
    return preview ? c.json(preview) : c.body(null, 204);
  });
  api.get('/chat/:id/notes', (c) => reply(c, chat.workerNotes(c.req.param('id'))));
  api.get('/chat/:id/folder', async (c) => reply(c, await chat.folder(c.req.param('id'))));
  api.post('/chat/:id/paths', async (c) => { const body = await c.req.json().catch(() => null); return reply(c, await chat.paths(c.req.param('id'), body?.paths, { asks: !c.get('device'), look: body?.look, phone: isPhone(c), far: isFar(c) })); });
  // A linked pdf or document in pieces: desktop main copies it to its own machine and opens it there; a phone builds the file
  // from them and opens or shares it itself (files.tsx openReplyPath). A signed-in phone gets one from anywhere, a linked machine's window by linkedTarget's rule.
  api.post('/chat/:id/found-piece', async (c) => {
    const got = await chat.foundPiece(c.req.param('id'), await json(c), c.get('device') ? async (real) => ({ ...await linkedTarget(c, c.req.param('id'), real), workspace }) : null, isFar(c));
    stillAuthorized(); // a phone removed or locked while the file was read gets nothing of it
    return reply(c, got);
  });
  // O302: a chat the unused-chats check archived comes back, with its group, once its message or note is taken (#601 r2).
  const taken = (id, r) => { if (r.status < 300) chat.projects.chats.used(id); return r; };
  // macro (U11): a prompt macro's send carries its macro's id and rev, and goes only as that entry is now (macros.promptCheck).
  api.post('/chat/:id/prompt', async (c) => { const id = c.req.param('id'), body = await json(c), bad = await macros.promptCheck(id, body);
    return reply(c, bad ?? taken(id, await chat.prompt(id, body))); });
  api.post('/chat/:id/upload', async (c) => reply(c, await chat.upload(c.req.param('id'), await json(c))));
  api.post('/chat/:id/answer', async (c) => reply(c, chat.answer(c.req.param('id'), await json(c))));
  // I3 worker window (the Sprint View's Note): the owner's note to a chat, as send_chat's note: it starts no turn, a
  // running turn takes it when it can, else it waits for the next message. Text only, at most 20000 characters.
  api.post('/chat/:id/note', async (c) => { const body = await json(c);
    return reply(c, body && typeof body === 'object' && Object.keys(body).join() === 'text' && typeof body.text === 'string' && body.text.trim() && body.text.length <= 20000
      ? taken(c.req.param('id'), await chat.note(c.req.param('id'), body.text, 'user', 'You, from the Sprint View')) : { status: 400, error: 'request-refused' }); });
  // reason: what sent the stop (a client's 'escape-key', 'stop-button', ...), written on the turn's end; none is 'unnamed'.
  api.post('/chat/:id/cancel', async (c) => { const reason = (c.req.header('content-type') ? await json(c) : null)?.reason ?? 'unnamed';
    return reply(c, typeof reason === 'string' && /^[a-z][a-z0-9-]{0,39}$/.test(reason) ? await chat.cancel(c.req.param('id'), undefined, undefined, reason) : { status: 400, error: 'request-refused' }); });
  api.post('/chat/:id/unhold', async (c) => reply(c, await chat.unhold(c.req.param('id'), await json(c))));
  // A waiting message's words, edited where it waits. An edited one needs its editor signed in too, not only its sender (chat.mjs editHeld).
  api.post('/chat/:id/held-text', async (c) => reply(c, chat.editHeld(c.req.param('id'), await json(c), c.req.header('x-p9-op'))));
  // Stop command (memory-guard.mjs): ends the one command a memory notice named, never the chat.
  api.post('/chat/:id/stop-command', async (c) => {
    const body = await json(c), unit = unitOf(c.req.param('id'));
    if (!body || typeof body !== 'object' || Object.keys(body).sort().join() !== 'pid,start' || !Number.isSafeInteger(body.pid) || !/^\d{1,20}$/.test(body.start)) return c.json({ error: 'bad-request' }, 400);
    if (own && unit) return reply(c, await own.stop(chat.scopes().map((x) => x.unit), unit, body));
    return reply(c, unit && slice ? await stopCommand(path.join(slice, unit + '.scope'), body) : { status: 409, error: 'command-gone' });
  });
  api.post('/chat/:id/stop', async (c) => reply(c, await chat.stop(c.req.param('id'), c.req.header('content-type') ? await json(c) : {})));
  // Switch the chat to another agent (chat.mjs switch): its plan's room is read here, as a worker's start reads it.
  api.post('/chat/:id/switch', async (c) => reply(c, await chat.switch(c.req.param('id'), await json(c), { limits: (await usageNow()).limits })));
  api.post('/chat/:id/handover/skip', (c) => reply(c, chat.skipHandover(c.req.param('id'))));
  // Hand off (PH5): the chat stops; a new P9 terminal opens in its folder with the claude command typed in. The user
  // presses Enter, so nothing reaches claude.ai before they do.
  api.post('/chat/:id/handoff', async (c) => {
    const { cwd, command, ...result } = await chat.handoff(c.req.param('id'));
    if (result.status !== 200) return reply(c, result);
    const made = await terminals.create({}, { cwd, typed: command, phone: !!c.get('device') });
    return reply(c, made.terminal ? { ...result, terminal: made.terminal } : { ...made, command });
  });
  api.post('/chat/:id/fork', async (c) => reply(c, await chat.fork(c.req.param('id'), await json(c))));
  // N1 (threat model row N1): projects and a chat's project, title, archive and delete, on both listeners like the chat
  // routes (the phone's list groups by project). Shapes: apps/server/projects.mjs; every POST carries its x-p9-op.
  api.get('/projects', async (c) => reply(c, await chat.projects.list()));
  api.post('/projects', async (c) => reply(c, await chat.projects.create(await json(c), projectPick(c))));
  api.get('/projects/:id', async (c) => reply(c, await chat.projects.get(c.req.param('id'))));
  api.post('/projects/:id', async (c) => reply(c, await chat.projects.update(c.req.param('id'), await json(c))));
  api.post('/projects/:id/locate', async (c) => reply(c, await chat.projects.relocate(c.req.param('id'), await json(c), projectPick(c))));
  // "Use this folder" beside the chats an import brought in from it (import-chats.mjs use), after the same /project-folder yes.
  api.post('/import-chats/use', async (c) => {
    const body = await json(c);
    if (!body || typeof body !== 'object' || Object.keys(body).join() !== 'folder' || typeof body.folder !== 'string' || !path.isAbsolute(body.folder)) return c.json({ error: 'request-refused' }, 400);
    let target;
    try { target = await projectPick(c, true)(body.folder); } catch { return c.json({ error: 'folder-refused' }, 400); }
    const done = await chat.importRun.use(target);
    return c.json(done.body, done.status);
  });
  // The one yes for a project's folder outside the workspace: { allow: true } after /project-folder, { allow: false } takes it back.
  api.post('/projects/:id/folder', async (c) => {
    const body = await json(c), id = c.req.param('id');
    if (!body || typeof body !== 'object' || Object.keys(body).join() !== 'allow' || typeof body.allow !== 'boolean') return c.json({ error: 'request-refused' }, 400);
    return reply(c, body.allow ? await chat.projects.allowFolder(id, projectPick(c, true)) : await chat.projects.takeFolder(id));
  });
  api.post('/projects/:id/delete', async (c) => reply(c, await chat.projects.remove(c.req.param('id'), await json(c))));
  api.post('/projects/:id/sprint-file', async (c) => reply(c, await chat.projects.sprintFile(c.req.param('id'), await json(c))));
  api.post('/projects/:id/files', async (c) => reply(c, await chat.projects.addFile(c.req.param('id'), await json(c))));
  api.post('/projects/:id/files/remove', async (c) => { const body = await json(c);
    return reply(c, body && typeof body === 'object' && Object.keys(body).join() === 'name' ? await chat.projects.removeFile(c.req.param('id'), body.name) : { status: 400, error: 'request-refused' }); });
  // Skills (SECURITY.md § Skills): a project's (:id) and the all-chats ones (/skills). Adding names a path on this
  // computer. All of them are on both listeners like Files.
  const skillScope = (c) => (c.req.param('id') === undefined ? null : c.req.param('id'));
  for (const base of ['/projects/:id/skills', '/skills']) {
    api.get(base, async (c) => reply(c, await chat.projects.skills(skillScope(c))));
    api.post(base, async (c) => reply(c, await chat.projects.addSkill(skillScope(c), await json(c))));
    api.get(base + '/:name', async (c) => reply(c, await chat.projects.skillText(skillScope(c), c.req.param('name'))));
    api.post(base + '/:name', async (c) => reply(c, await chat.projects.setSkill(skillScope(c), c.req.param('name'), await json(c))));
    api.post(base + '/:name/remove', async (c) => reply(c, await chat.projects.removeSkill(skillScope(c), c.req.param('name'))));
  }
  api.get('/chat/search', async (c) => reply(c, await chat.search(c.req.query('q'), { warm: c.req.query('warm') === '1', quick: c.req.query('quick') === '1' }))); // chats by what was said in them
  api.get('/chat/started-in', (c) => reply(c, chat.projects.chats.startedIn(c.req.query('folder'))));
  api.post('/chat/:id/project', async (c) => reply(c, await chat.projects.chats.move(c.req.param('id'), await json(c))));
  api.post('/chat/:id/rename', async (c) => reply(c, chat.projects.chats.rename(c.req.param('id'), await json(c))));
  api.post('/chat/:id/archive', async (c) => reply(c, chat.projects.chats.archive(c.req.param('id'), await json(c))));
  api.post('/chat/:id/goal', async (c) => reply(c, await chat.setGoal(c.req.param('id'), await json(c)))); // O265: the goal line's Set again and Clear
  // Peer help: the user opens a chat to questions from other chats in its project.
  api.post('/chat/:id/askable', async (c) => reply(c, chat.setAskable(c.req.param('id'), await json(c))));
  api.post('/chat/:id/pr-wake', async (c) => reply(c, chat.setPrWake(c.req.param('id'), await json(c)))); // the chat menu: a PR's news may wake it
  api.post('/chat/:id/unlink', async (c) => reply(c, chat.unlink(c.req.param('id'), await json(c)))); // made by a message's links (prompt)
  api.post('/chat/:id/pin', async (c) => reply(c, chat.setPinned(c.req.param('id'), await json(c))));
  api.post('/chat/:id/repo', async (c) => reply(c, await chat.setRepo(c.req.param('id'), await json(c), c.get('device') ?? ''))); // the chat's git repository folder
  api.post('/chat/:id/delete', async (c) => reply(c, await chat.projects.chats.delete(c.req.param('id'), await json(c))));
  api.get('/chat/:id/images/:hash', async (c) => reply(c, await chat.image(c.req.param('id'), c.req.param('hash'))));
  api.get('/chat/:id/shots/:cursor/:n', (c) => reply(c, chat.shot(c.req.param('id'), c.req.param('cursor'), c.req.param('n'))));
  api.post('/projects/:id/github', async (c) => reply(c,
    await chat.projects.setGithub(c.req.param('id'), await json(c), async (folder) => {
      let picked;
      try { picked = await projectPick(c)(folder); } catch { return { error: 'folder-unavailable' }; }
      const checked = await githubCheckout(folder, picked?.folder ?? await chat.checkedFolder(folder));
      return picked && !checked.error ? { ...checked, identity: picked.identity } : checked;
    })));
  // U11 Macros: listed, saved, removed and run on both listeners.
  api.get('/projects/:id/macros', async (c) => reply(c, await macros.list(c.req.param('id'))));
  // rev: an edit's, the entry as the form opened it; the rest is the macro.
  api.put('/projects/:id/macros/:mid', async (c) => { const { rev, ...body } = Object(await json(c));
    return reply(c, await macros.save(c.req.param('id'), c.req.param('mid'), body, rev)); });
  api.delete('/projects/:id/macros/:mid', async (c) =>
    reply(c, await macros.remove(c.req.param('id'), c.req.param('mid'), c.req.query('rev')))); // rev in the query: a DELETE goes without a body
  // trigger: the phone's runs are 'phone' whatever the body says; the desktop sends click or key.
  api.post('/chat/:id/macros/:mid/run', async (c) => {
    const body = await json(c).catch(() => ({}));
    const trigger = c.get('device') ? 'phone' : body?.trigger === 'key' ? 'key' : 'click';
    return reply(c, await macros.run(c.req.param('id'), c.req.param('mid'), trigger, body?.rev, undefined, undefined, body?.inputs)); // inputs: one per macro input
  });
  api.post('/chat/:id/macros/:mid/stop', async (c) => reply(c, await macros.stop(c.req.param('id'), c.req.param('mid'), (await json(c).catch(() => null))?.run)));
  api.get('/chat/:id/macro-runs', (c) => reply(c, macros.runs(c.req.param('id'))));
  // The Macro card's scheduled prompts (delegate.mjs ownerSchedules): the person's own, and the agent's to pause or remove.
  const planned = (c, { status, ...r }) => c.json(r, status ?? (!r.error ? 200 : /not-found$/.test(r.error) ? 404 : r.error === 'request-refused' ? 400 : 409));
  // The phone listener mounts the same api: a paired phone lists, sets, changes, pauses and removes them as the desktop does.
  api.get('/chat/:id/schedules', (c) => planned(c, mcp.ownerSchedules.list(c.req.param('id'))));
  api.post('/chat/:id/schedules', async (c) => planned(c, mcp.ownerSchedules.save(c.req.param('id'), await json(c).catch(() => null))));
  api.delete('/chat/:id/schedules/:sid', (c) => planned(c, mcp.ownerSchedules.remove(c.req.param('id'), c.req.param('sid'), c.req.query('by'))));
  // Scheduled jobs (delegate.mjs jobs), set in no chat; the phone the same.
  api.get('/jobs', (c) => planned(c, mcp.jobs.list()));
  api.post('/jobs', async (c) => planned(c, await mcp.jobs.save(await json(c).catch(() => null))));
  api.delete('/jobs/:sid', async (c) => planned(c, await mcp.jobs.remove(c.req.param('sid'))));
  // A job that runs a macro (script-jobs.mjs): its runs and what it was approved with, and Stop for the run it has going.
  api.get('/jobs/:sid/runs', async (c) => planned(c, await mcp.jobs.detail(c.req.param('sid'))));
  api.post('/jobs/:sid/stop', async (c) => planned(c, await mcp.jobs.stop(c.req.param('sid'))));
  // The Library page (delegate.mjs allSchedules): every chat's scheduled prompts, Remove all on the archived chats', and Run now on
  // a job or one of the person's own.
  api.get('/schedules', (c) => planned(c, mcp.allSchedules.list()));
  api.post('/schedules/remove', async (c) => planned(c, mcp.allSchedules.clear(await json(c).catch(() => null))));
  api.post('/schedules/:sid/run', async (c) => planned(c, await mcp.allSchedules.run(c.req.param('sid'))));
  // Asks (asks.mjs): the open questions agents put to the user, answered or dismissed here and delivered to the chat that
  // asked. The phone answers and turns Asks on or off as the desktop does.
  const asked = (c, r) => (mcp.ownerAsks ? planned(c, r) : c.json({ error: 'asks-unavailable' }, 503));
  api.get('/asks', (c) => asked(c, mcp.ownerAsks?.list({ chat: c.req.query('chat'), all: c.req.query('state') === 'all' })));
  api.post('/asks/setting', async (c) => { const body = await json(c).catch(() => null); return asked(c, mcp.ownerAsks?.setOn(body?.on, body?.warm)); });
  api.post('/asks/:id/answer', async (c) => asked(c, await mcp.ownerAsks?.answer(c.req.param('id'), await json(c).catch(() => null))));
  api.post('/asks/:id/withdraw', (c) => asked(c, mcp.ownerAsks?.withdraw(c.req.param('id'), 'user')));
  // Compacting long idle chats (keep-warm.mjs): the Settings switch. No agent has a way in here.
  const compacts = () => (mcp.ownerAsks ? { on: mcp.ownerAsks.warm.compacts() } : { error: 'idle-compact-unavailable' });
  api.get('/idle-compact', (c) => planned(c, compacts()));
  api.post('/idle-compact', async (c) => { const on = only(await json(c).catch(() => null), 'on');
    if (typeof on === 'boolean') mcp.ownerAsks?.warm.setCompacts(on);
    return planned(c, typeof on === 'boolean' ? compacts() : { error: 'request-refused' }); });
  // A chat a usage limit stopped (limit-resume.mjs): the Settings switch, and each chat's own row and buttons, on the
  // desktop and a signed-in phone. No MCP tool.
  const only = (body, key) => body && typeof body === 'object' && Object.keys(body).join() === key ? body[key] : undefined;
  api.get('/limit-resume', (c) => planned(c, mcp.limitResume ? { on: mcp.limitResume.on() } : { error: 'limit-resume-unavailable' }));
  api.post('/limit-resume', async (c) => { const on = only(await json(c).catch(() => null), 'on');
    return planned(c, typeof on !== 'boolean' ? { error: 'request-refused' } : mcp.limitResume ? { on: mcp.limitResume.setOn(on) } : { error: 'limit-resume-unavailable' }); });
  api.get('/chat/:id/limit', (c) => planned(c, { limit: mcp.limitResume?.view(c.req.param('id')) ?? null }));
  api.post('/chat/:id/limit', async (c) => { const id = c.req.param('id'), action = only(await json(c).catch(() => null), 'action');
    if (!['at-reset', 'now', 'cancel'].includes(action)) return planned(c, { error: 'request-refused' });
    const done = mcp.limitResume ? await mcp.limitResume.act(id, action) : { error: 'limit-resume-unavailable' };
    return planned(c, done.error ? done : { limit: mcp.limitResume.view(id) }); });
  // Git actions (SECURITY.md § Git actions): the chat folder's status, the card's commit, push and the
  // rest, and the linked repo's PRs and issues; the desktop and a signed-in phone, no MCP tool.
  api.get('/chat/:id/git', async (c) => reply(c, await git.status(c.req.param('id'), c.req.query('folder'))));
  api.get('/chat/:id/git/diff', async (c) => reply(c, await git.fileDiff(c.req.param('id'), c.req.query('file'))));
  api.get('/chat/:id/git/worktrees', async (c) => reply(c, await git.worktrees(c.req.param('id'))));
  api.get('/chat/:id/git/branches', async (c) => reply(c, await git.branches(c.req.param('id'))));
  api.post('/chat/:id/github/:number/merge', async (c) => reply(c,
    await git.mergeReference(c.req.param('id'), c.req.param('number'), await json(c).catch(() => null))));
  // Which chat pushed the PR, and the user's Approve, Request changes and Ask (SECURITY.md § Pull request review): the
  // desktop and a signed-in phone, no MCP tool.
  api.get('/chat/:id/github/:number/review', async (c) => reply(c, await prReview.read(c.req.param('id'), c.req.param('number'))));
  api.post('/chat/:id/github/:number/review', async (c) => reply(c,
    await prReview.act(c.req.param('id'), c.req.param('number'), await json(c).catch(() => null))));
  // The PR's labels, people, state and branch, and Continue (SECURITY.md § Managing a pull request): the desktop and a
  // signed-in phone, no MCP tool.
  api.get('/chat/:id/github/:number/manage', async (c) => reply(c, await prManage.read(c.req.param('id'), c.req.param('number'))));
  api.post('/chat/:id/github/:number/manage', async (c) => reply(c,
    await prManage.act(c.req.param('id'), c.req.param('number'), await json(c).catch(() => null))));
  // An issue's title, text, labels, people and state, or with 'new' as the number a new one (SECURITY.md § Issues): the
  // desktop and a signed-in phone, no MCP tool.
  api.get('/chat/:id/github/:number/issue', async (c) => reply(c, await issueManage.read(c.req.param('id'), c.req.param('number'))));
  api.post('/chat/:id/github/:number/issue', async (c) => reply(c,
    await issueManage.act(c.req.param('id'), c.req.param('number'), await json(c).catch(() => null))));
  // Its review threads and comments, and the user's Reply, Resolve, Comment and 👍 (SECURITY.md § Pull request comments).
  api.get('/chat/:id/github/:number/comments', async (c) => reply(c, await prComments.read(c.req.param('id'), c.req.param('number'))));
  api.post('/chat/:id/github/:number/comments', async (c) => reply(c,
    await prComments.act(c.req.param('id'), c.req.param('number'), await json(c).catch(() => null))));
  // Its checks, one check's log (?job=, and &whole=1 for all of it), and the user's Run again (SECURITY.md § Pull request checks).
  api.get('/chat/:id/github/:number/checks', async (c) => reply(c, c.req.query('job') === undefined ? await prChecks.read(c.req.param('id'), c.req.param('number'))
    : await prChecks.log(c.req.param('id'), c.req.param('number'), c.req.query('job'), c.req.query('whole') === '1')));
  api.post('/chat/:id/github/:number/checks', async (c) => reply(c,
    await prChecks.act(c.req.param('id'), c.req.param('number'), await json(c).catch(() => null))));
  // Which files the user ticked Viewed on GitHub and that tick, or the open CodeQL notes (?notes=1) (SECURITY.md § Pull request files).
  api.get('/chat/:id/github/:number/files', async (c) => reply(c, await prFiles[c.req.query('notes') === '1' ? 'notes' : 'files'](c.req.param('id'), c.req.param('number'))));
  api.post('/chat/:id/github/:number/files', async (c) => reply(c,
    await prFiles.act(c.req.param('id'), c.req.param('number'), await json(c).catch(() => null))));
  api.get('/chat/:id/github', async (c) => reply(c, await git.pulls(c.req.param('id'), c.req.query('wide') === '1', c.req.query('fresh') === '1', c.req.query('refs') === '1')));
  api.get('/chat/:id/github/:number', async (c) => reply(c,
    await git.reference(c.req.param('id'), c.req.param('number'), c.req.query('diff') === '1', c.req.query('kept') === '1', c.req.query('summary') === '1')));
  api.get('/chat/:id/github/:number/artifacts', async (c) => reply(c, await git.artifacts(c.req.param('id'), c.req.param('number'))));
  api.get('/chat/:id/github/:number/artifacts/:artifact/:picture', async (c) => reply(c,
    await git.artifactPicture(c.req.param('id'), c.req.param('number'), c.req.param('artifact'), c.req.param('picture'))));
  api.get('/chat/:id/git/pr', async (c) => reply(c, await git.pr(c.req.param('id'))));
  api.post('/chat/:id/git', async (c) => { const id = c.req.param('id'), body = await json(c).catch(() => null), r = await git.act(id, body);
    if (body?.action === 'work-pr' && r.status === 200 && !await chat.workPrFolder(id, r.folder, c.get('device') ?? ''))
      return c.json({ error: 'folder-refused' }, 409);
    if (body?.action === 'open-pr' && r.status === 200 && r.pr && !r.reused) prReview.opened(id, r.pr.repo, r.pr.number);
    return reply(c, r); });
  // Output (the card): the running run's own terminal, which the terminal socket opens by the run's id (SECURITY.md § Macros).
  api.post('/chat/:id/macros/:mid/output', async (c) => reply(c, macros.output(c.req.param('id'), c.req.param('mid'), (await json(c).catch(() => null))?.run)));
  api.post('/chat/:id/goal-line', async (c) => reply(c, macros.goalLine(c.req.param('id'), (await json(c))?.text)));
  // The chat's quick note; a signed-in phone reads and writes it too.
  api.get('/chat/:id/quick-note', (c) => reply(c, chat.quickNote(c.req.param('id'))));
  api.post('/chat/:id/quick-note', async (c) => reply(c, chat.saveQuickNote(c.req.param('id'), await json(c))));
  api.get('/terminals', async (c) => {
    try { return c.json({ terminals: fileRuns.named(await terminals.list()) }); } catch (error) {
      if (error.message === 'tmux-not-found') return c.json({ error: 'tmux-not-found' }, 503);
      if (error.message === 'terminal-unavailable') return c.json({ error: 'terminal-unavailable', reason: error.reason }, 503);
      throw error;
    }
  });
  api.post('/terminals', async (c) => reply(c, await terminals.create(await json(c), { phone: !!c.get('device') })));
  api.post('/terminals/:id/stop', async (c) => reply(c, await terminals.stop(c.req.param('id'))));
  api.post('/stop-all', async (c) => {
    // Checked after the lifecycle wait for running starts, so a device revoked meanwhile stops nothing.
    // ponytail: a desktop Stop All that joins this one in that window gets its 401 too; pressing it again works.
    const results = await lifecycle.stopAll(() => {
      stillAuthorized();
      // Macros first: the terminals' Stop All ends the tmux server their runs are in. It answers only once every macro
      // stop has settled (one that fails is reported), and the terminals start after that.
      const ran = macros.stopAll().catch((error) => 'cleanup-failed: ' + error.message);
      return Promise.all([chat.stopAll(), mission.stopAll(), ran.then(async (m) => [m, await terminals.stopAll()])]).then(([a, b, [m, t]]) => [a, b, t, m]);
    });
    const result = results.some((value) => String(value).startsWith('cleanup-failed')) ? 'cleanup-failed' : 'stopped';
    return c.json({ result, components: { chat: results[0], scripts: results[1], terminals: results[2], macros: results[3] } }, result === 'stopped' ? 200 : 500);
  });

  const app = new Hono();
  app.onError(onError);
  // The P9 MCP server (mcp.mjs), with a chat's token instead of the desktop cookie, so it comes before the desktop check.
  // A stopped chat's token stops working. Reached two ways: a chat's relay over the desktop socket (agents without HTTP
  // MCP), and the loopback listener below (O316), which the agent itself calls, so no relay process runs per chat.
  const mcpPost = async (c, token, accepted) => {
    const conversation = chat.mcpConversation(token);
    if (!conversation) return c.json({ error: 'login-required' }, 401);
    let message;
    try { message = await c.req.json(); } catch { return c.json({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }); }
    // The caller closing its request (the relay exiting, the agent cancelling or ending) cancels an approval still waiting.
    const ended = new AbortController();
    // close also follows a sent answer; only a request closed before its answer was written is a cancel. Work the call queued
    // (a message, a paused sprint's prompt) keeps this check, so it must stay true after a normal answer.
    c.env.outgoing.once('close', () => { if (!c.env.outgoing.writableFinished) ended.abort(); });
    await reloadSettings(); // as on every Mission request (M2), so an agent's settings.json edit counts at once
    if (!chat.mcpConversation(token)) return c.json({ error: 'login-required' }, 401); // the chat stopped while the body came in
    const answer = await mcp.handle(conversation, message, ended.signal);
    return answer ? c.json(answer) : c.body(null, accepted);
  };
  app.post('/mcp', hardening, limit, (c) => (['unix', 'pipe'].includes(transport) ? mcpPost(c, c.req.header('x-p9-mcp'), 204) : c.json({ error: 'login-required' }, 401)));
  // O189: a running sprint script's note or queued prompt to its sprint's chats (sprint-hooks.mjs say), with its run's
  // token instead of the desktop cookie. Like /mcp: the desktop socket or pipe only, never the phone's listener.
  app.post('/script', hardening, limit, async (c) => {
    if (!['unix', 'pipe'].includes(transport)) return c.json({ error: 'login-required' }, 401);
    let body = null;
    try { body = await c.req.json(); } catch { /* say answers 400 after the token check */ }
    return reply(c, await mcp.scriptSay(c.req.header('x-p9-script'), body));
  });
  app.use('*', async (c, next) => {
    const status = authorize(Object.fromEntries(c.req.raw.headers), c.req.method, transport, credentials);
    if (status) return c.json({ error: status === 401 ? 'login-required' : 'request-refused' }, status);
    await next();
  });
  app.use('*', hardening, limit);
  // Desktop pass relay sits before operations() so raw single-use passes are never written to p9.db.
  app.post('/machines/links/:id/pass', async (c) => reply(c, await links.requestPassFor(c.req.param('id'), { kind: 'desktop' })));
  // Link a machine over ssh, before operations() for the same reason: its body can carry that machine's password.
  app.post('/machines/links/ssh', async (c) => reply(c, server.linkOverSsh.start(await json(c))));
  app.post('/machines/links/ssh/cancel', (c) => reply(c, server.linkOverSsh.cancel()));
  app.get('/machines/links/ssh', (c) => reply(c, server.linkOverSsh.state()));
  // Add this machine to my others: this machine's own window only, since it turns the address on.
  app.post('/machines/links/add', async (c) => reply(c, await server.addMachine.start(await json(c), 'desktop')));
  app.post('/machines/links/add/cancel', async (c) => reply(c, await server.addMachine.cancel()));
  app.get('/machines/links/add', (c) => reply(c, server.addMachine.state()));
  app.get('/machines/links/nearby', async (c) => reply(c, await server.addMachine.nearby()));
  app.use('*', operations(ledger, 'desktop'));
  // This machine's private https address (address.mjs): read it, turn it on, turn it off. The desktop socket only: turning
  // it off from a phone would cut that phone off with no way back.
  app.get('/machines/address', async (c) => c.json(await server.phoneAddress.state()));
  app.post('/machines/address', async (c) => {
    const { on } = await json(c) ?? {};
    return typeof on === 'boolean' ? reply(c, await server.phoneAddress[on ? 'on' : 'off']()) : c.json({ error: 'request-refused' }, 400);
  });
  // The person's machines on the tailnet, for the list Link starts from: the desktop's, before the shared route that gives a phone the name alone.
  app.get('/machines/tailnet', async (c) => c.json(await tailnet({ hosts: await sshHosts() })));
  // Send files over the tunnel (item 23, xfer.mjs): desktop main copies a folder between two daemons; never the phone's.
  app.post('/xfer/root', async (c) => reply(c, await xfer.review(await json(c))));
  app.post('/xfer/manifest', async (c) => reply(c, await xfer.manifest(await json(c))));
  app.get('/xfer/file', async (c) => reply(c, await xfer.file(c.req.query('path'), Number(c.req.query('offset')), c.req.query('root'), c.req.query('ticket'))));
  app.post('/xfer/:id/part', async (c) => reply(c, await xfer.part(c.req.param('id'), await json(c))));
  app.post('/xfer/:id/commit', async (c) => reply(c, await xfer.commit(c.req.param('id'), await json(c))));
  app.post('/xfer/:id/abort', async (c) => reply(c, await xfer.abort(c.req.param('id'))));
  // The server updates itself on connect (update.mjs, threat model row 62): these routes are the desktop's; the phone starts
  // the same update through remoteApp /update below.
  app.post('/update/:id/part', async (c) => reply(c, await update.part(c.req.param('id'), await json(c))));
  app.post('/update/:id/commit', async (c) => reply(c, await update.commit(c.req.param('id'), await json(c))));
  app.post('/update/fetch', async (c) => reply(c, await update.fetch(await json(c))));
  app.get('/update/status', async (c) => reply(c, await update.status()));
  // The open window, every 5 s: whether an update approved on another machine waits for its answer (fleet-engine.mjs).
  app.post('/update/window', async (c) => reply(c, await fleetEngine.window(await json(c))));
  // p9 doctor's check: the newest release for this server (update.mjs check); doctor then updates through /update/fetch.
  app.get('/update/latest', async (c) => reply(c, await update.check()));
  // Dev Focus's Open Folder outside the workspace (threat model row 41): main sends it after the native picker and confirm;
  // null goes back to the workspace. A refused folder leaves the root unset.
  // check: true only answers where the path really is (Server mode's Open Folder asks the user after this), and sets nothing:
  // a link inside the workspace that points outside is outside, as the local picker's realpath makes it.
  app.post('/dev/root', async (c) => {
    const input = await json(c), check = input?.check === true && typeof input.path === 'string';
    if (check) {
      if (Object.keys(input).sort().join() !== 'check,path' || !path.isAbsolute(input.path)) return c.json({ error: 'request-refused' }, 400);
      let root; try { root = await realpath(input.path); } catch { return c.json({ error: 'root-not-found' }, 404); }
      const real = await realpath(workspace);
      if (inside(real, root)) return (await stat(root)).isDirectory() ? c.json({ root, workspace: real, inside: true }) : c.json({ error: 'root-refused' }, 403);
      const target = await devCheck(root);
      return target.error ? reply(c, target) : c.json({ ...previewRoot('desktop', target), workspace: real, inside: false });
    }
    const fields = input && typeof input === 'object' && Object.keys(input).sort().join();
    if (input?.path === null && fields === 'path') { devRoot = null; rootPreviews.delete('desktop'); return c.json({ root: null }); }
    if (!['grant,path', 'path', 'path,trusted'].includes(fields) || typeof input?.path !== 'string' || !path.isAbsolute(input.path))
      return c.json({ error: 'request-refused' }, 400);
    const target = await devCheck(input.path);
    if (target.error) return reply(c, target);
    const sameRoot = devRoot?.root === target.root && devRoot.identity === target.identity;
    const confirmed = fields === 'grant,path' && confirmRoot('desktop', input, target);
    if (fields === 'grant,path' && !confirmed || target.wide && !sameRoot && input.trusted !== true && !confirmed)
      return c.json({ error: 'folder-confirmation-required' }, 409);
    if (confirmed) rememberRoot('desktop', target);
    devRoot = target;
    return c.json({ root: target.root });
  });
  // An authenticated owner's approval for an exact chat folder. The preview binds the device, chat, use and directory identity.
  api.post('/chat-folder', async (c) => reply(c, await chat.allowFolder(await json(c), c.get('device') ?? '')));
  // The folders a front chat's workers start under without asking: read, added and removed by the callers of /chat-folder, never by a tool.
  api.get('/worker-parents', async (c) => reply(c, await chat.workerParents.list()));
  api.post('/worker-parents', async (c) => reply(c, await chat.workerParents.change(await json(c), c.get('device') ?? '')));
  // Server mode's Dev Focus (threat model row 50): the desktop asks the server's daemon for its editor, which listens on
  // editor.sock (0600) in the state folder; the tunnel's second forward carries it. Same answer as the desktop's own start:
  // the token, the release and the data folder; a failure names the cause as Dev Focus's page does, and whether Install can fix it.
  if (editor) {
    const empty = async (c) => { const input = await json(c); return input && typeof input === 'object' && !Array.isArray(input) && !Object.keys(input).length; };
    app.post('/dev/editor', async (c) => {
      if (!(await empty(c))) return c.json({ error: 'request-refused' }, 400);
      try { const host = await editor.start(); return c.json({ token: host.token, commit: host.commit, data: host.data }); }
      catch (error) {
        return c.json({ error: editorProblem(error), message: String(error.message).slice(0, 300), download: Boolean(editorDownload()),
          place: process.env.P9_EDITOR_HOST ?? path.join(EDITOR_DIR, 'codium-server') }, 503);
      }
    });
    // Install (threat model row 52): the same pinned, checked download as the desktop's button, run here on the server.
    app.post('/dev/editor/install', async (c) => {
      if (!(await empty(c))) return c.json({ error: 'request-refused' }, 400);
      try { await editor.install(); return c.json({ ok: true }); }
      catch (error) { return c.json({ error: String(error.message).slice(0, 200) }, error.message === 'editor-running' ? 409 : 502); }
    });
    // The dev view's writes into the editor's own data folder (p9dev:host-path): checked where the folder is.
    app.post('/dev/editor/writable', async (c) => {
      const input = await json(c);
      if (!input || typeof input !== 'object' || Object.keys(input).sort().join() !== 'kind,path' || typeof input.path !== 'string' || !['write', 'name'].includes(input.kind)) return c.json({ error: 'request-refused' }, 400);
      return c.json({ ok: await editor.writable(input.path, input.kind) });
    });
  }
  // First-run welcome (threat model row 17): what is missing, as booleans; the credential files are stat'ed, never opened.
  // Desktop only (F2): it names the workspace and settings file, which the phone never shows.
  // The credential files are looked for where the agents keep them: CLAUDE_CONFIG_DIR and CODEX_HOME when set (BL10).
  // Every call re-reads the disk (the wizard stores no progress): the settings file as it is now, not as it was at start.
  const present = (file) => (file ? stat(file).then((s) => s.isFile(), () => false) : false);
  const settingsOnDisk = async () => {
    let text;
    if (!settingsFile) return {};
    try { text = await readAsset(settingsFile, 'utf8'); } catch (error) { if (error.code === 'ENOENT') return {}; throw error; }
    try { return { text, parsed: parseSettings(text) }; } catch (error) { return { text, error: String(error.message).slice(0, 200) }; }
  };
  // The old file is kept as settings.json.bak (an older .bak is replaced); the new one lands by rename, never half written.
  const replaceSettings = async (old, next, accept) => {
    if (old !== undefined) await writeFile(settingsFile + '.bak', old, { mode: 0o600 });
    const file = await open(settingsFile + '.tmp', 'w', 0o600);
    try { await file.writeFile(JSON.stringify(next, null, 2) + '\n'); await file.sync(); } finally { await file.close(); }
    stillAuthorized();
    await accept?.();
    stillAuthorized();
    await rename(settingsFile + '.tmp', settingsFile);
    await reloadSettings();
  };
  const isFolder = (relative) => stat(path.join(workspace, relative)).then((s) => s.isDirectory(), () => false);
  // "Use what's here" (needs-done p9-wizard-respects-existing-workspace): with no settings in a folder that already has things
  // in it, what the wizard can point at instead of making its own: a workspace-hub checkout (its registry and folder), an
  // AGENTS.md at the top, a needs-you or waiting folder. Links are never followed; at most three folders deep.
  const SKIP = new Set(WALK_SKIP);
  // The folder names a workspace keeps what is waiting on its owner in (the kit's _tyler included; Mission Control labels come from the owner's own folder).
  const WAITING_NAMES = new Set(['needs-you', '_needs-you', 'waiting', '_waiting', '_tyler']);
  const byDepth = (a, b) => a.split('/').length - b.split('/').length;
  const existing = async () => {
    const found = {};
    let hubFolder;
    const agents = [], registries = [], waits = [];
    const walk = async (relative, depth) => {
      const entries = await readdir(path.join(workspace, relative), { withFileTypes: true }).catch(() => []);
      for (const entry of entries) {
        if (entry.isFile() && entry.name === 'AGENTS.md') agents.push(relative ? relative + '/AGENTS.md' : 'AGENTS.md');
        if (entry.isFile() && entry.name === 'registry.json') registries.push(relative ? relative + '/registry.json' : 'registry.json');
        if (entry.isDirectory() && WAITING_NAMES.has(entry.name)) waits.push(relative ? relative + '/' + entry.name : entry.name);
        if (!entry.isDirectory() || entry.name.startsWith('.') || SKIP.has(entry.name)) continue;
        const child = relative ? relative + '/' + entry.name : entry.name;
        if (entry.name === 'workspace-hub' && !hubFolder && await present(path.join(workspace, child, 'registry.json'))) hubFolder = child;
        else if (depth < 3) await walk(child, depth + 1);
      }
    };
    await walk('', 1);
    if (hubFolder) {
      found.registry = hubFolder + '/registry.json';
      // Registry commands written relative to the folder above the workspace (the workspace is a folder inside a bigger one)
      // only resolve with scripts_root set there.
      const text = (await readAsset(path.join(workspace, found.registry), 'utf8').catch(() => '')).replace(/^﻿/, '');
      const base = path.basename(workspace) + '/', above = path.dirname(workspace);
      let records = [];
      try { const reg = JSON.parse(text); records = [...(reg.scripts ?? []), ...(reg.apps ?? [])]; } catch {}
      // S2: an ssh record's paths name the other machine, and a path that is not there above the workspace proves nothing.
      const local = records.filter((r) => Array.isArray(r?.cmd) && !/^ssh(\.exe)?$/i.test(path.basename(String(r.cmd[0]))));
      const candidates = local.flatMap((r) => [r.cwd, ...r.cmd]).filter((v) => typeof v === 'string' && v.startsWith(base) && !v.includes('..'));
      let proven = false;
      for (const v of candidates.slice(0, 50)) if (await stat(path.join(above, v)).then(() => true, () => false)) { proven = true; break; }
      if (path.basename(workspace) && proven) found.scripts_root = above;
    } else if (await present(path.join(workspace, STARTER_SETTINGS.registry))) found.registry = STARTER_SETTINGS.registry;
    else {
      // D6: a workspace with its own registry.json and no workspace-hub folder: the shallowest one that holds buttons, apps or pages.
      for (const file of registries.sort(byDepth)) {
        const reg = await readAsset(path.join(workspace, file), 'utf8').then((text) => JSON.parse(text.replace(/^\uFEFF/, ''))).catch(() => null);
        if (reg && typeof reg === 'object' && ['scripts', 'apps', 'pages'].some((key) => Array.isArray(reg[key]))) { found.registry = file; break; }
      }
    }
    // primary: an AGENTS.md with the line Mission parses (**Main project: ...** (`path`)), else the top one.
    const mainLine = async (file) => /\*\*Main project: [^*]+\*\* \(`[^`]+`/.test(await readAsset(path.join(workspace, file), 'utf8').catch(() => ''));
    for (const file of agents.sort((a, b) => a.split('/').length - b.split('/').length)) if (!found.primary && await mainLine(file)) found.primary = file;
    // D6: no top AGENTS.md (the workspace's own sits in a folder such as Work/): the shallowest one.
    if (!found.primary && agents.length) found.primary = agents.includes('AGENTS.md') ? 'AGENTS.md' : agents.sort(byDepth)[0];
    for (const folder of ['needs-you', 'waiting']) if (!found.waiting && await isFolder(folder)) found.waiting = folder;
    if (!found.waiting && waits.length) found.waiting = waits.sort(byDepth)[0];
    // waiting: no such folder, so one whose own AGENTS.md first heading says it holds what is waiting on the owner.
    for (const file of agents.filter((name) => name !== 'AGENTS.md')) {
      if (found.waiting) break;
      const text = await readAsset(path.join(workspace, file), 'utf8').catch(() => '');
      if (/waiting on/i.test(text.split('\n').find((line) => /^#+\s/.test(line)) ?? '')) found.waiting = path.posix.dirname(file);
    }
    return Object.fromEntries(Object.entries(found).filter(([, value]) => value));
  };
  // Exactly what a starter run with these paths makes: each of the three that is missing (a missing waiting folder gets its
  // AGENTS.md; an existing one is left as it is), and _ideas/ only in an empty workspace.
  const WIZARD_KEYS = ['primary', 'registry', 'waiting', 'scripts_root'];
  const planFor = async (paths, empty) => [
    ...(paths.primary === undefined || await present(path.join(workspace, paths.primary)) ? [] : [paths.primary]),
    ...(paths.registry === undefined || await present(path.join(workspace, paths.registry)) ? [] : [paths.registry]),
    ...(paths.waiting === undefined || await isFolder(paths.waiting) ? [] : [paths.waiting + '/AGENTS.md']),
    ...(empty && !(await isFolder('_ideas')) ? ['_ideas/'] : [])];
  const { signedIn } = setupRoutes(outer);
  let settingsSaves = Promise.resolve();
  // A settings.json change from the daemon itself (allow_folder, row 69), in the same queue and writer as this route.
  // change(parsed, text) returns the next settings, or an { error } that writes nothing.
  function changeSettings(change, granted) {
    const turn = settingsSaves.then(async () => {
      await reloadSettings();
      const disk = await settingsOnDisk();
      if (disk.error || !disk.parsed) return { error: 'settings-invalid', ...(disk.error ? { detail: disk.error } : {}) };
      const next = await change(disk.parsed, disk.text);
      if (next.error) return next;
      let parsed;
      try { parsed = parseSettings(JSON.stringify(next)); } catch (error) { return { error: 'settings-refused', detail: error.detail ?? error.message }; }
      stillAuthorized(); // a caller gone meanwhile (a revoked phone, a dropped MCP call) writes nothing
      await replaceSettings(disk.text, parsed, granted && (async () => {
        const info = await stat(granted.root, { bigint: true }).catch(() => null);
        if (!info?.isDirectory() || await realpath(granted.root).catch(() => null) !== granted.root
            || String(info.dev) !== granted.identity[0] || String(info.ino) !== granted.identity[1]) throw new Error('folder-changed');
        stillAuthorized();
        keepNotesRoot(granted.name, granted.root, granted.identity);
      }));
      return { settings: parsed };
    });
    settingsSaves = turn.then(() => {}, () => {});
    return turn;
  }
  // O267b: rev names the last change (new at each write and each daemon start). A write that sends rev changes nothing
  // unless that revision is still current. POST /agent-lock uses the same check.
  let protectRev = randomUUID();
  const protect = (on) => {
    ledger.db.prepare("INSERT INTO prefs (key, value) VALUES ('file-protection', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(on ? 'on' : 'off');
    setProtection(on); protectRev = randomUUID();
  };
  api.get('/file-protection', (c) => c.json({ on: protection(), rev: protectRev }));
  api.post('/file-protection', async (c) => {
    const body = await json(c), { on, rev, ...rest } = body && typeof body === 'object' ? body : {};
    if (typeof on !== 'boolean' || Object.keys(rest).length || (rev !== undefined && typeof rev !== 'string')) return c.json({ error: 'request-refused' }, 400);
    if (rev !== undefined && rev !== protectRev) return c.json({ on: protection(), rev: protectRev });
    protect(on);
    return c.json({ on: protection(), rev: protectRev });
  });
  // Bento's board needs the settings: with none, it answers 503 as every Mission route does.
  const editing = async (c, next) => { await reloadSettings(true); return settings ? next() : c.json({ error: settingsInvalid ? 'settings-invalid' : 'settings-missing' }, 503); };
  // Bento's board (#661): the user's own layout, saved into the space it was drawn from. File protection refuses it (403) until the
  // user confirms on Bento; the agent lock does not, since the drag is the user's own. base: the board it started from (409 board-changed).
  // The change and its base: a board at every limit (mission-fields BOARD, 200-character keys) is about 4.5 MB of JSON.
  // ponytail: sized for ASCII tile keys; a board of long non-ASCII keys at every limit can still be over it.
  const boardLimit = bodyLimit({ maxSize: 12 * 1024 * 1024, onError: (c) => c.json({ error: 'too-large' }, 413) });
  // Both listeners: a phone's Bento saves its layout too (only the full-width layout is saved, k9.mjs).
  api.post('/mission/board', boardLimit, editing, async (c) => {
    const body = (await json(c)) ?? {};
    const keys = body && typeof body === 'object' ? Object.keys(body) : [];
    if (!keys.includes('board') || !keys.includes('space') || !keys.every((k) => ['board', 'space', 'base', 'confirm', 'file'].includes(k))
      || (body.confirm !== undefined && typeof body.confirm !== 'boolean') || (body.file !== undefined && body.file !== null && typeof body.file !== 'string')) return c.json({ error: 'request-refused' }, 400);
    const { error, ...result } = await mcp.saveBoard(body.space, body.board, body.base, body.confirm, body.file);
    return c.json(error ? { error, ...result } : result, !error ? 200 : error === 'registry-read-only' ? 403 : ['space-changed', 'hash-conflict', 'board-changed'].includes(error) ? 409 : ['save-failed', 'durability-uncertain', 'file-missing'].includes(error) ? 500 : 400);
  });
  // Send to server (threat model row 51, move.mjs): a chat moves to another P9, its pieces carried by the desktop over ssh or
  // by a signed-in page between two linked machines.
  const optional = async (c) => (c.req.header('content-type') ? await json(c) ?? {} : {});
  api.get('/chat/:id/move', async (c) => reply(c, await chat.moveState(c.req.param('id'), c.req.query('carry'))));
  api.post('/chat/:id/send-away', async (c) => reply(c, await chat.sendAway(c.req.param('id'), await optional(c))));
  api.get('/chat/:id/move-part', async (c) => reply(c, await chat.part(c.req.param('id'), c.req.query('kind'), Number(c.req.query('offset')), c.req.query('move'), c.req.query('size') === undefined ? undefined : Number(c.req.query('size')))));
  api.post('/chat/:id/moved', async (c) => reply(c, await chat.moved(c.req.param('id'), await json(c), !!c.get('device'))));
  api.post('/chat-import/:id/part', async (c) => reply(c, await chat.take(c.req.param('id'), await json(c))));
  api.post('/chat-import/:id/cancel', async (c) => reply(c, await chat.cancelUpload(c.req.param('id'), await optional(c))));
  api.post('/chat-import/:id', async (c) => reply(c, await chat.land(c.req.param('id'), await json(c), c.get('device') ?? '', xfer.confirmedMove)));
  // Devices and linked machines: the desktop, or a signed-in phone. A linked machine's window (link:<id>) reads them and
  // changes nothing here: what it approved would outlive its own unlinking.
  const actor = (c) => c.get('device') ?? 'desktop';
  const ownDevice = (c, next) => (c.req.method !== 'GET' && c.get('device')?.startsWith('link:') ? c.json({ error: 'device-required' }, 403) : next());
  api.use('/devices/*', ownDevice, (c, next) => (auth ? next() : c.json({ error: 'remote-disabled' }, 404)));
  api.use('/machines/links/*', ownDevice);
  // self: the caller's own device, so a phone knows which row is the one in your hand. A linked machine's window gets no
  // audit and no enrollment ids: whoever has an approved id can finish one
  // asked for without a secret (a login page from before it), and the audit names it too.
  api.get('/devices', (c) => {
    const { audit, ...list } = auth.list(), self = c.get('device');
    if (self?.startsWith('link:')) return c.json({ ...list, enrollments: list.enrollments.map(({ id, ...asking }) => asking), self });
    return c.json({ ...list, audit, ...(self && { self }) });
  });
  api.post('/devices/enrollments/:id/approve', (c) => reply(c, auth.approve(c.req.param('id'), actor(c))));
  api.post('/devices/enrollments/:id/refuse', (c) => reply(c, auth.refuse(c.req.param('id'), actor(c))));
  api.post('/devices/reset', (c) => reply(c, auth.reset(actor(c))));
  api.post('/devices/:id/lock', (c) => reply(c, auth.lock(c.req.param('id'), actor(c))));
  api.post('/devices/:id/revoke', (c) => reply(c, auth.revoke(c.req.param('id'), actor(c))));
  // claimHash is for the check link-over-ssh.mjs makes through the desktop socket; no other caller gets it.
  api.get('/machines/links', (c) => {
    const all = links.list(), device = c.get('device');
    if (!device) return c.json({ ...all, group: links.groupView() });
    // A linked machine's window can neither finish nor cancel a request made here, so it hears of none.
    return c.json({ ...all, group: links.groupView(), requests: all.requests.map(({ claimHash, ...request }) => request), outbound: device.startsWith('link:') ? [] : all.outbound, self: device });
  });
  api.get('/machines/tailnet', async (c) => c.json({ suffix: (await tailnet()).suffix }));
  api.post('/machines/links/request', async (c) => {
    const { claimHash, ...asked } = await links.askToLink((await json(c))?.origin, actor(c));
    return reply(c, asked);
  });
  api.post('/machines/links/complete', async (c) => reply(c, await links.finishRequest((await json(c))?.requestId, actor(c))));
  api.post('/machines/links/requests/:id/approve', async (c) => reply(c, await links.answerRequest(c.req.param('id'), 'approve', actor(c), c.req.header('content-type') === 'application/json' ? (await json(c))?.with : undefined)));
  api.post('/machines/links/requests/:id/refuse', async (c) => reply(c, await links.answerRequest(c.req.param('id'), 'refuse', actor(c))));
  api.post('/machines/links/requests/:id/cancel', async (c) => reply(c, await links.cancelRequest(c.req.param('id'))));
  api.post('/machines/links/:id/unlink', async (c) => reply(c, await links.removeLink(c.req.param('id'), actor(c))));
  // Remove from my machines, and Link them (link-group.mjs). Never an agent's: no tool calls these.
  api.post('/machines/links/:id/remove', async (c) => reply(c, await links.group.remove(c.req.param('id'), (await json(c))?.also, actor(c))));
  api.post('/machines/links/:id/join', async (c) => reply(c, await links.group.connect(c.req.param('id'), (await json(c))?.with)));
  api.post('/machines/links/:id/level', async (c) => reply(c, links.setLevel(c.req.param('id'), (await json(c))?.level, actor(c))));
  // The switch and what only a window keeps (WINDOW). { on } is the user's switch; { window: { name.. } } a window's own values.
  const fleetNow = () => ({ on: fleet.on(), window: fleetHas.window() });
  api.get('/machines/links/settings', (c) => c.json(fleetNow()));
  api.post('/machines/links/settings', async (c) => {
    const body = await json(c), key = body && typeof body === 'object' && Object.keys(body).join();
    if (key === 'on') {
      if (body.on === true && !links.list().links.length) return c.json({ error: 'no-links' }, 409);
      const { status, ...done } = fleet.turn(body.on);
      if (status !== 200) return c.json(done, status);
      void links.broadcastSync();
    } else if (key !== 'window' || !fleetHas.setWindow(body.window)) return c.json({ error: 'request-refused' }, 400);
    return c.json(fleetNow());
  });
  // One press updates every linked machine (fleet-update.mjs): how each one is, and the press, from a window or a phone.
  let lookedAt = 0;
  api.get('/machines/updates', async (c) => {
    c.header('cache-control', 'no-store');
    if (!links.list().links.length) return c.json(fleetUpdate.view()); // no linked machine: the popover shows this one's own list, without waiting for GitHub
    if (Date.now() - lookedAt > 4000) { lookedAt = Date.now(); await Promise.race([fleetUpdate.refresh(), new Promise((r) => setTimeout(r, 3000))]); } // a machine slow to answer shows at the next look
    const newest = await update.channels().catch(() => null);
    const programs = await Promise.all(fleetUpdate.programs.map(async (p) => ({ ...p, newest: await latestCli(p.id) })));
    return c.json({ newest, programs, ...fleetUpdate.view({ p9: newest, ...Object.fromEntries(programs.map((p) => [p.id, { stable: p.newest }])) }) });
  });
  api.post('/machines/updates', ownDevice, async (c) => {
    const body = await json(c);
    if (!body || typeof body !== 'object' || Object.keys(body).join() !== 'product') return c.json({ error: 'request-refused' }, 400);
    return reply(c, await fleetUpdate.start(body.product));
  });
  api.post('/machines/links/sync', async (c) => { await links.broadcastSync(); return c.json({ ok: true }); });
  app.route('/', api);

  // A page that offers subprotocols must be answered with one of them: P9's name, never the one that holds its token.
  const wss = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024, handleProtocols: (offered) => offered.has('p9') && 'p9' });
  const attachTerminal = (request, socket, head, route) => {
    const match = TERMINAL_SOCKET.exec(route);
    if (!match) return refuse(socket, 404);
    wss.handleUpgrade(request, socket, head, (ws) => {
      // Before anything else: ws reports a protocol error (an over-limit frame, bad UTF-8) as an 'error' event, and an
      // unheard one would end the daemon. The socket is cut; attach's close handler stops its tmux client.
      ws.on('error', () => ws.terminate());
      terminals.attach(match[1], ws, socket, macros.session(match[1])).catch(() => (ws.readyState === ws.OPEN ? ws.close(1011, 'terminal-failed') : ws.terminate()));
    });
  };
  const options = { maxHeaderSize: 8192, requestTimeout: 10000, headersTimeout: 5000 };
  const server = createServer(options, timed(getRequestListener(app.fetch), 'desktop'));
  server.on('upgrade', (request, socket, head) => {
    const status = authorize(request.headers, request.method, transport, credentials);
    if (status) return refuse(socket, status);
    const route = upgradeRoute(request.url);
    if (!route) return refuse(socket, 400);
    attachTerminal(request, socket, head, route);
  });
  server.maxConnections = 32;
  // A connection over the cap is closed with no answer; the log says so, as the client sees only a dropped request.
  server.on('drop', () => console.error(JSON.stringify({ event: 'P9_CONNECTION_DROPPED', server: 'local', max: server.maxConnections })));
  Object.assign(server, { chat, mission, terminals, lifecycle, macros });
  // Daemon stop: an upgraded socket is outside closeAllConnections, so an open terminal window would hold server.close until
  // the forced exit. Its tmux session keeps running; the window reattaches to the next daemon.
  server.closeTerminals = () => { for (const ws of wss.clients) ws.terminate(); };
  if (history) server.on('close', () => history.close());
  server.closeAccountUsage = () => accountUsage.close();
  server.on('close', () => { void accountUsage.close(); });
  server.on('close', github.stop);
  // O302: the unused-chats check, each hour and a minute after the daemon starts; saving its setting runs it too (/auto-archive).
  const archiveTimers = [setTimeout(() => { try { autoArchive(); } catch { /* the hourly check tries again */ } }, 60_000),
    setInterval(() => { try { autoArchive(); } catch { /* the next hour tries again */ } }, 3600_000)];
  // Archived chats past their days (retention.mjs): five minutes after the start, then daily; saving the setting runs it too.
  archiveTimers.push(setTimeout(deleteArchived, 300_000), setInterval(deleteArchived, 24 * 3600_000));
  // #646: the idle-chats stop, every 5 minutes; saving its setting runs it too (/idle-stop).
  archiveTimers.push(setInterval(() => { try { idleStop(); } catch { /* the next check tries again */ } }, P9_IDLE_CHECK_MS));
  // a long idle chat's cache hour is nearly up: the keep-warm message, or its compaction (keep-warm.mjs).
  archiveTimers.push(setInterval(() => { mcp.ownerAsks?.warm.tick(subagentAtWork, scopeJobOf(chat)).catch(() => { /* the next check tries again */ }); }, P9_KEEP_WARM_MS));
  // A PR's news wakes its chat (pr-wake.mjs). A failed read is not news: the next one tries again.
  archiveTimers.push(setInterval(() => { prWake.tick().catch(() => { /* the next read */ }); }, PR_EVERY_MS));
  // The chats a usage limit stopped, whose usage has reset.
  archiveTimers.push(setInterval(() => { mcp.limitResume?.tick().catch(() => { /* the next check tries again */ }); }, P9_LIMIT_CHECK_MS));
  // Deleted items past their keep time: at start, then every 15 minutes.
  if (recovery) { void pruneDeleted(recovery); archiveTimers.push(setInterval(() => void pruneDeleted(recovery), 15 * 60_000)); }
  // Linked machines: the device lists both ways shortly after the start, then every 5 minutes, so a revoke made while
  // a machine was off or unreachable still arrives (a change here also pushes at once, through onDeviceChange).
  const linkSync = () => { void links?.broadcastSync().catch(() => { /* the next round tries again */ }); };
  // News of workers on linked machines: each 10 s while one is at work there (link-chats.mjs tick).
  archiveTimers.push(setInterval(() => mcp.linkChats?.tick(), Math.min(10_000, P9_LINK_SYNC_MS)));
  archiveTimers.push(setTimeout(linkSync, Math.min(10_000, P9_LINK_SYNC_MS)), setInterval(linkSync, P9_LINK_SYNC_MS));
  // While an update of all machines has something to do here. A machine with no address of its own hears of one at its sync.
  archiveTimers.push(setInterval(() => { if (fleetUpdate.busy()) void fleetUpdate.tick(); }, Math.min(3000, P9_LINK_SYNC_MS)));
  // A machine that is to join and was off is linked soon after it is back.
  archiveTimers.push(setInterval(() => links.group.tick(), Math.min(30_000, P9_LINK_SYNC_MS)));
  let heardAt = 0;
  archiveTimers.push(setInterval(() => { if (!remote?.origin && !fleet.on() && Date.now() - heardAt > 30_000 && links.list().links.length) { heardAt = Date.now(); linkSync(); } }, Math.min(10_000, P9_LINK_SYNC_MS)));
  // While settings are shared, sooner: a machine that was asleep follows within 30 s, and one no other can call (it has no
  // address of its own) asks every 10. A change some other way than a request (POST below) is found here too.
  let fleetTick = 0, fleetBusy = false;
  archiveTimers.push(setInterval(() => {
    if (fleetBusy || !fleet.on() || !(fleet.scan() || !remote?.origin || ++fleetTick % 3 === 0)) return;
    fleetBusy = true;
    void links.broadcastSync().catch(() => { /* the next round tries again */ }).finally(() => { fleetBusy = false; });
  }, Math.min(10_000, P9_LINK_SYNC_MS)));
  archiveTimers.forEach((timer) => timer.unref());
  server.on('close', () => { archiveTimers.forEach(clearTimeout); memory.close(); push.stop(); });
  // The phone listener: made here, bound on 127.0.0.1 by main.mjs (the start-up flags) or address.mjs. It opens and closes
  // while the daemon runs: the routes above read remote and auth when a request comes in, so nothing restarts.
  const openRemote = (options) => {
    if (server.remote) throw new Error('remote-already-open');
    remote = options;
    auth = makeAuth();
    links.bind({ remote, auth });
    return (server.remote = remoteListener(remote, auth));
  };
  // Every connection on it ends at once, a terminal's upgraded socket too. The devices and their sessions stay in the ledger,
  // as over a restart.
  server.closeRemote = () => {
    const closing = server.remote;
    if (!closing) return;
    remote = auth = server.remote = null;
    links.bind({ remote, auth });
    closing.cut();
  };
  server.phoneAddress = createAddress({ db: ledger.db, flags: remote ?? null, open: openRemote, close: server.closeRemote, changed: linkSync, idles: () => server.stopsUnused === true });
  if (remote) openRemote(remote);
  server.addMachine = createAddMachine({ links, address: server.phoneAddress });
  server.linkOverSsh = createLinkOverSsh({ links, machine, address: server.phoneAddress, root: updateRoot, version: VERSION });
  server.on('close', () => server.linkOverSsh.close());
  server.linksWaiting = () => links.waiting();
  // O316: the MCP listener on 127.0.0.1 (main.mjs binds a free port and hands the URL to chat.mcpUrl). /mcp only, a chat's
  // token only. A request with an Origin is a web page, never an agent: refused, so a browser cannot probe it. Answers
  // are plain JSON (MCP streamable HTTP allows it); P9 never opens a stream to the agent, so GET is 405.
  const mcpApp = new Hono();
  mcpApp.onError(onError);
  mcpApp.use('*', hardening, async (c, next) => (c.req.header('origin') !== undefined ? c.json({ error: 'forbidden' }, 403) : next()));
  // The token before the body: a caller without one (another local account) never gets the body read or held.
  mcpApp.post('/mcp', (c, next) => (chat.mcpConversation(c.req.header('x-p9-mcp')) ? next() : c.json({ error: 'login-required' }, 401)), limit,
    (c) => mcpPost(c, c.req.header('x-p9-mcp'), 202));
  mcpApp.all('/mcp', (c) => c.body(null, 405, { allow: 'POST' }));
  mcpApp.all('*', (c) => c.json({ error: 'not-found' }, 404));
  server.mcp = createServer(options, getRequestListener(mcpApp.fetch));
  server.editor = editor;
  if (preview) server.on('close', () => preview.close());
  return server;

  // Its own remote and auth: a request still being answered when the address closes keeps the ones it came in on.
  function remoteListener(remote, auth) {
    const phoneErrors = createPhoneErrors();
    // Every open socket of each device (requests in flight, long polls, terminal sockets): revoke, lock, reset and a
    // new login of that device destroy them at once, so nothing keeps working on an old session.
    const open = new Map();
    const watched = new WeakSet();
    const busy = new WeakMap();  // socket -> Map(device -> requests still running on it; HTTP pipelining can stack them)
    const track = (device, socket) => {
      if (!open.has(device)) open.set(device, new Set());
      open.get(device).add(socket);
      if (watched.has(socket)) return;
      watched.add(socket);
      socket.once('close', () => { for (const sockets of open.values()) sockets.delete(socket); });
    };
    auth.onClose((device) => { for (const socket of open.get(device) ?? []) socket.destroy(); open.delete(device); });
    const cookie = (token, ms) => 'p9s=' + token + '; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=' + Math.max(0, Math.floor(ms / 1000));
    const remoteApp = new Hono();
    remoteApp.onError(onError);
    // Compress text, JS, CSS, and JSON responses on the remote listener to cut cellular transfer size.
    const astroGz = new Map();
    const COMPRESSIBLE = /^(?:application\/(?:json|manifest\+json)|text\/(?:html|javascript|css)|image\/svg\+xml)/;
    remoteApp.use('*', async (c, next) => {
      await next();
      if (c.req.header('x-p9-op') || !c.req.header('accept-encoding')?.includes('gzip')) return;
      const res = c.res;
      if (!res || res.status !== 200 || res.headers.get('content-encoding')) return;
      const ct = res.headers.get('content-type') ?? '';
      if (!COMPRESSIBLE.test(ct)) return;
      const p = c.req.path;
      const isAstro = p.startsWith('/_astro/');
      let gz = isAstro ? astroGz.get(p) : null;
      if (!gz) {
        const buf = Buffer.from(await res.arrayBuffer());
        if (buf.length < 1024) { c.res = new Response(buf, { status: res.status, headers: res.headers }); return; }
        gz = gzipSync(buf, { level: isAstro ? 6 : 1 });
        if (isAstro) {
          if (astroGz.size >= 64) astroGz.delete(astroGz.keys().next().value);
          astroGz.set(p, gz);
        }
      }
      const headers = new Headers(res.headers);
      headers.set('content-encoding', 'gzip');
      headers.set('content-length', String(gz.length));
      headers.append('vary', 'Accept-Encoding');
      c.res = new Response(gz, { status: res.status, headers });
    });
    const LINK_COMPLETE_RE = /^\/machines\/link\/([^/]+)\/complete$/;
    const LINK_DAEMON_PATHS = new Set(['/machines/link', '/machines/sync', '/machines/update', '/machines/pass', '/machines/unlink', '/machines/chats', '/machines/answer']);
    const isLinkDaemonPath = (p) => LINK_DAEMON_PATHS.has(p) || LINK_COMPLETE_RE.test(p);
    const setCors = (c, origin) => {
      c.header('Access-Control-Allow-Origin', origin);
      c.header('Access-Control-Allow-Credentials', 'true');
      c.header('Vary', 'Origin', { append: true });
    };
    // Dedicated sub-app for daemon-to-daemon link routes: refuses any Origin header, authenticates peer bearer
    // tokens before reading/parsing JSON, and applies standard hardening + 256 KiB linkLimit middleware.
    const linkDaemonApp = new Hono();
    linkDaemonApp.onError(onError);
    linkDaemonApp.use('*', hardening, async (c, next) => {
      if (c.req.header('host') !== remote.host || c.req.header('origin') !== undefined) return c.json({ error: 'request-refused' }, 403);
      if (c.req.method !== 'POST') return c.json({ error: 'request-refused' }, 405);
      await next();
    });
    const requirePeer = async (c, next) => {
      const peer = links.authenticatePeer(c.req.header('authorization'));
      if (!peer) return c.json({ error: 'unauthorized' }, 401);
      c.set('peer', peer);
      await next();
    };
    // A machine can be removed while the rest of its call is still coming in: asked again once all of it is here.
    const fromPeer = (answer) => async (c) => {
      const body = await json(c), peer = links.authenticatePeer(c.req.header('authorization'));
      return peer ? reply(c, await answer(peer, body)) : c.json({ error: 'unauthorized' }, 401);
    };
    linkDaemonApp.post('/machines/link', linkLimit, async (c) => reply(c, links.receiveRequest(await json(c))));
    linkDaemonApp.post('/machines/link/:id/complete', linkLimit, async (c) => {
      let id;
      try { id = decodeURIComponent(c.req.param('id')); } catch { return c.json({ error: 'request-refused' }, 400); }
      return reply(c, links.completeRequest(id, await json(c)));
    });
    linkDaemonApp.post('/machines/sync', requirePeer, linkLimit, fromPeer((peer, body) => links.receiveSync(peer, body)));
    linkDaemonApp.post('/machines/update', requirePeer, linkLimit, fromPeer((_, body) => fleetUpdate.answer(body)));
    linkDaemonApp.post('/machines/pass', requirePeer, linkLimit, fromPeer((peer, body) => links.receivePass(peer, body)));
    linkDaemonApp.post('/machines/unlink', requirePeer, linkLimit, async (c) => reply(c, links.receiveUnlink(c.get('peer'))));
    linkDaemonApp.post('/machines/answer', requirePeer, linkLimit, fromPeer((peer, body) => links.receiveAnswer(peer, body)));
    linkDaemonApp.post('/machines/chats', requirePeer, linkLimit, fromPeer(async (peer, body) => ({ status: 200, ...await mcp.linkChats.serve(peer, body) })));
    remoteApp.use('*', async (c, next) => (isLinkDaemonPath(c.req.path) ? linkDaemonApp.fetch(c.req.raw) : next()));
    remoteApp.use('*', async (c, next) => {
      const headers = Object.fromEntries(c.req.raw.headers);
      const linkedOrigins = links.activeOrigins();
      const linkedOrigin = Boolean(headers.host === remote.host && headers.origin && linkedOrigins.has(headers.origin));
      if (c.req.method === 'OPTIONS' && linkedOrigin) {
        setCors(c, headers.origin);
        c.header('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
        c.header('Access-Control-Allow-Headers', 'content-type, x-p9-csrf, x-p9-op');
        return c.body(null, 204);
      }
      const result = authorizeRemote(headers, c.req.method, c.req.path, auth, remote, linkedOrigins);
      // A browser opening a page with no session (the installed phone app starting on /phone/) goes to the login page;
      // fetches and sockets keep the JSON 401. ponytail: keyed on Sec-Fetch-Mode (Safari 16.4+, every current Chromium).
      if (result.status === 401 && c.req.method === 'GET' && headers['sec-fetch-mode'] === 'navigate') return c.redirect('/login');
      if (result.status) {
        if (linkedOrigin) setCors(c, headers.origin);
        return c.json({ error: result.error ?? { 401: 'login-required', 423: 'locked' }[result.status] ?? 'request-refused', reason: result.reason }, result.status);
      }
      // A keep-alive socket belongs to the devices with a request still running on it plus this request's device: a
      // public login on it must not be cut by that login's own rotation, one device's revoke must not cut another
      // device's request, and a request pipelined behind a long poll must not untrack the poll.
      const socket = c.env.incoming.socket;
      const running = busy.get(socket) ?? new Map();
      busy.set(socket, running);
      for (const [device, sockets] of open) if (!running.get(device)) sockets.delete(socket);
      if (!result.device) {
        await next();
        if (linkedOrigin) setCors(c, headers.origin);
        return;
      }
      const device = result.device, token = cookieValue(headers.cookie, 'p9s');
      c.set('device', device);
      c.set('sessionCreated', result.created);
      track(device, socket);
      running.set(device, (running.get(device) ?? 0) + 1);
      // Handlers call stillAuthorized() before a side effect that follows an await; this is the check they run.
      // Counted until the response has gone out, not just until the handler returns: queued bytes stay cuttable.
      c.env.outgoing.once('close', () => running.set(device, running.get(device) - 1));
      await authority.run(() => auth.session(token, false).status === 0, next);
      if (linkedOrigin) setCors(c, headers.origin);
      // A renewed session gets its cookie again with the new end, so the browser keeps it as long as the daemon does.
      if (result.renewed) c.header('Set-Cookie', cookie(token, result.expires - Date.now()), { append: true });
    });
    remoteApp.use('*', hardening, limit);
    remoteApp.use('*', async (c, next) => {
      await next();
      // img-src data: an agent's own images and attachment chips; a data: image makes no request.
      // font-src 'self': the theme picker's fonts, the same bundled files the desktop loads.
      // frame-src: only addresses under /frame/, the artifact frame's, which gets its own sandboxed CSP and may sit only in this origin's pages.
      // connect-src: this origin and each active linked machine's exact origin.
      const connectSrc = ["'self'", ...links.activeOrigins()].join(' ');
      c.header('Content-Security-Policy', c.req.path === '/frame/' ? FRAME_CSP + "; frame-ancestors 'self'"
        : `default-src 'none'; script-src 'self'; connect-src ${connectSrc}; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; manifest-src 'self'; worker-src 'self'; frame-src ${remote.origin}/frame/; frame-ancestors 'none'; base-uri 'none'; form-action 'none'`);
      c.header('Referrer-Policy', 'no-referrer');
    });
    const login = (c, { status, token, csrf, expires, created, ...result }) => {
      if (token) c.header('Set-Cookie', cookie(token, expires ? Math.max(0, expires - Date.now()) : SESSION_MS));
      return c.json(csrf ? { ...result, csrf } : result, status);
    };
    remoteApp.get('/login', (c) => c.html(loginPage));
    remoteApp.get('/login.js', (c) => c.body(loginScript, 200, { 'content-type': 'text/javascript; charset=utf-8' }));
    remoteApp.post('/auth/enroll', async (c) => reply(c, auth.request(await json(c))));
    remoteApp.post('/auth/enroll/:id/options', async (c) => reply(c, await auth.enrollOptions(c.req.param('id'), c.req.header('content-type') === 'application/json' ? await json(c) : {})));
    remoteApp.post('/auth/enroll/:id/verify', async (c) => login(c, await auth.enrollVerify(c.req.param('id'), await json(c))));
    remoteApp.post('/auth/login/options', async (c) => reply(c, await auth.loginOptions(c.req.header('content-type') === 'application/json' ? await json(c) : {})));
    remoteApp.post('/auth/login/verify', async (c) => login(c, await auth.loginVerify(await json(c))));
    remoteApp.post('/auth/pass', async (c) => login(c, auth.redeemPass((await json(c))?.pass, cookieValue(c.req.header('cookie'), 'p9s'))));
    // The body can take a while to arrive: re-check the session once it has, before any handler acts on it.
    remoteApp.use('*', async (c, next) => {
      if (!['GET', 'HEAD'].includes(c.req.method)) { await c.req.text(); stillAuthorized(); }
      await next();
    });
    // Linked peers and one-time pass relay: authenticated phone routes before the operations ledger so raw passes are never stored.
    const passHits = new Map();
    const PASS_FOR_WINDOW = 5 * 60 * 1000, PASS_FOR_MAX = 20;
    remoteApp.get('/machines/peers', (c) => c.json({ peers: links.listPeers() }));
    remoteApp.post('/machines/pass-for', async (c) => {
      const device = c.get('device');
      if (typeof device !== 'string' || device.startsWith('link:')) return c.json({ error: 'device-required' }, 403);
      const nowMs = Date.now();
      const list = (passHits.get(device) ?? []).filter((t) => t >= nowMs - PASS_FOR_WINDOW);
      if (list.length >= PASS_FOR_MAX) { passHits.set(device, list); return c.json({ error: 'rate-limited' }, 429); }
      list.push(nowMs);
      passHits.set(device, list);
      const body = await json(c);
      const result = await links.requestPassFor(body?.machineId, { kind: 'device', deviceId: device, sessionCreated: c.get('sessionCreated') });
      stillAuthorized();
      return reply(c, result);
    });
    // The phone's own errors and the times of its returns to P9, one journal line each. Before the operations ledger: a report
    // is not an operation, so it takes no ledger row and spends none of the device's quota (it has its own, 10 a minute).
    remoteApp.post('/phone-error', async (c) => {
      const result = phoneErrors(c.get('device'), await c.req.text());
      return result.status === 204 ? c.body(null, 204) : c.json(result.body, result.status);
    });
    // Operation IDs bind to the device, so one device can never replay or read another device's stored reply.
    remoteApp.use('*', operations(ledger, (c) => 'device:' + c.get('device')));
    // O262: what became of one of this device's own operations, as its replay would say, for a retry that cannot rebuild its body
    // (the phone's Send again when a file it carried is gone from the phone). Bound to the device as the replay is.
    remoteApp.get('/operation/:id', (c) => {
      const row = ledger.operation(c.req.param('id'));
      if (!row || row.login !== 'device:' + c.get('device')) return c.json({ state: 'unknown' }, 404);
      return c.json(row.state === 'done' ? { state: 'done', status: row.status, body: row.body } : { state: row.state });
    });
    // Alerts (SECURITY.md § Alerts): each paired device turns its own on and off. A linked machine's window has no device here.
    remoteApp.use('/push/*', (c, next) => (c.get('device').startsWith('link:') ? c.json({ error: 'device-required' }, 403) : next()));
    remoteApp.get('/push', (c) => reply(c, push.shown(c.get('device'))));
    remoteApp.post('/push/save', async (c) => reply(c, push.save(c.get('device'), await json(c))));
    remoteApp.post('/push/off', (c) => reply(c, push.off(c.get('device'))));
    remoteApp.post('/push/test', async (c) => reply(c, await push.test(c.get('device'))));
    remoteApp.get('/', (c) => c.redirect('/next/'));
    // The old phone page's address, kept by home-screen apps and bookmarks, with any #chat= link (kept by the browser).
    remoteApp.get('/phone', (c) => c.redirect('/next/'));
    remoteApp.get('/phone/', (c) => c.redirect('/next/'));
    // A phone's /next: the desktop's build, marked so its chats talk to this listener over HTTP (next/phone-chat.mjs). Behind
    // the same session as every other page here.
    // p9-host: this machine's hostname, the Workspace card's machine line.
    remoteApp.get('/next', (c) => c.redirect('/next/'));
    remoteApp.get('/next/', async (c) => c.html((await readAsset(path.join(webRoot, 'next', 'index.html'), 'utf8'))
      .replace('<head>', () => '<head><meta name="p9-remote" content="1"><meta name="p9-host" content="' + os.hostname().replace(/[^\w.-]/g, '') + '">')));
    remoteApp.get('/manifest.webmanifest', async (c) => c.body(await readAsset(path.join(webRoot, 'manifest.webmanifest')), 200,
      { 'content-type': types['.webmanifest'] }));
    remoteApp.get('/sw.js', async (c) => c.body(await readAsset(path.join(webRoot, 'sw.js')), 200,
      { 'content-type': types['.js'], 'service-worker-allowed': '/' }));
    remoteApp.get('/p9-mark.png', async (c) => c.body(await readAsset(path.join(webRoot, 'p9-mark.png')), 200,
      { 'content-type': 'image/png' }));
    remoteApp.get('/p9-icon.png', async (c) => c.body(await readAsset(path.join(webRoot, 'p9-icon.png')), 200,
      { 'content-type': 'image/png' }));
    // The home-screen icon: square, since iOS rounds it; p9-icon.png has its own round corners for desktop bars.
    remoteApp.get('/p9-touch-icon.png', async (c) => c.body(await readAsset(path.join(webRoot, 'p9-touch-icon.png')), 200,
      { 'content-type': 'image/png' }));
    // Item 19 (row 65): the artifact frame's page, and the runtimes the phone page fetches and hands to it (Mermaid, React, TypeScript).
    remoteApp.get('/frame/', async (c) => c.html(await readAsset(path.join(webRoot, 'frame', 'index.html'), 'utf8')));
    remoteApp.get('/frame/:file', async (c) => {
      const file = c.req.param('file');
      if (!/^[a-z0-9-]+\.js$/.test(file)) return c.json({ error: 'request-refused' }, 400);
      return c.body(await readAsset(path.join(webRoot, 'frame', file)), 200, { 'content-type': types['.js'] });
    });
    remoteApp.get('/_astro/:file', async (c) => {
      const file = c.req.param('file');
      if (!/^[a-zA-Z0-9_.-]+$/.test(file)) return c.json({ error: 'request-refused' }, 400);
      // P1: build files are named by their content, so the phone keeps them (every open read 1 MB again under no-store).
      return c.body(await readAsset(path.join(webRoot, '_astro', file)), 200,
        { 'content-type': types[path.extname(file)] ?? 'application/octet-stream', 'cache-control': 'private, max-age=31536000, immutable' });
    });
    // A phone that locks or removes itself, or resets every device, is answered on its own socket, so that one is spared;
    // every other socket of the device closes.
    const spare = (c) => {
      const socket = c.env.incoming.socket, device = c.get('device');
      if (busy.get(socket)?.get(device) === 1) open.get(device)?.delete(socket);  // not when another request of it runs there
    };
    remoteApp.post('/lock', (c) => { spare(c); return reply(c, auth.lock(c.get('device'), 'self')); });
    remoteApp.post('/devices/:id/:action?', (c, next) => {
      const { id, action } = c.req.param(), device = c.get('device');
      if (!device.startsWith('link:') && (id === 'reset' ? !action : id === device && ['lock', 'revoke'].includes(action))) spare(c);
      return next();
    });
    // Rebuild + reload (c18, threat model row 64): the desktop's p9:rebuild for the phone. The UI build runs in the checkout
    // this daemon serves the phone from; the phone page and its files are read from disk per request, so the next load
    // gets the new build. Chats keep running and nothing restarts. The phone only, as the desktop has its own.
    remoteApp.get('/rebuild', (c) => c.json({ available: buildable(), running: !!building }));
    remoteApp.post('/rebuild', async (c) => {
      if (!['', '{}'].includes((await c.req.text()).trim())) return c.json({ error: 'request-refused' }, 400);
      if (!buildable()) return c.json({ error: 'rebuild-unsupported' }, 403);
      if (building || update.brief()) return c.json({ error: building ? 'rebuild-running' : 'update-running' }, 409);
      building = rebuild(c.get('device')).finally(() => { building = null; });
      return reply(c, await building);
    });
    // Update P9 from the phone: the desktop's server update, started here with no laptop. The phone names no version: this
    // daemon takes the newest release for its own kind, newer only, then waits for turns, swaps and rolls back as /update/fetch.
    // The answer carries no build log or file paths (update.mjs check).
    remoteApp.get('/update', async (c) => { c.header('cache-control', 'no-store'); return reply(c, await update.check()); });
    remoteApp.post('/update', async (c) => {
      if (!['', '{}'].includes((await c.req.text()).trim())) return c.json({ error: 'request-refused' }, 400);
      if (building) return c.json({ error: 'rebuild-running' }, 409);
      const answer = await update.latest();
      console.error(JSON.stringify({ event: 'P9_UPDATE_FROM_PHONE', device: c.get('device'), status: answer.status, ...(answer.error ? { error: answer.error } : {}) }));
      return reply(c, answer);
    });
    // P9 (threat model row 31): the phone's sign-in, the wizard's own login. The phone has no main, so the daemon checks
    // the URL and the code itself; POST answers carry neither, since the operations ledger keeps them.
    remoteApp.get('/phone/sign-in', async (c) => {
      const state = chat.login.state(), on = await signedIn();
      c.header('cache-control', 'no-store');
      return c.json(Object.fromEntries(Object.keys(SIGN_IN_ORIGINS).map((agent) => { const l = state[agent]; return [agent, { signedIn: on[agent],
        running: l.running, url: typeof l.url === 'string' ? signInUrl(agent, l.url) : null, code: SIGN_IN_KIND[agent] === 'device-code' && DEVICE_CODE.test(l.code ?? '') ? l.code : null,
        unsupported: l.unsupported, exit: l.exit }]; }).concat(
        // Review 670 #10: an agent that signs in only in its own program (AGY) is a line that says how, with no sign-in to start.
        CATALOG.filter((a) => SIGN_IN_KIND[a.id] === 'external').map((a) => [a.id, { signedIn: on[a.id] === true, external: true, name: a.short, how: a.account }]))));
    });
    remoteApp.post('/phone/sign-in', async (c) => reply(c, await chat.login.start(await json(c))));
    remoteApp.post('/phone/sign-in/code', async (c) => reply(c, chat.login.code(await json(c))));
    remoteApp.post('/phone/sign-in/stop', async (c) => reply(c, await chat.login.stop(await json(c))));
    remoteApp.route('/', api);
    const remoteServer = createServer(options, timed(getRequestListener(remoteApp.fetch), 'phone'));
    remoteServer.on('upgrade', (request, socket, head) => {
      const route = upgradeRoute(request.url);
      if (!route) return refuse(socket, 400);
      const result = isPublic(route) ? { status: 404 } : authorizeRemote(request.headers, request.method, route, auth, remote);
      if (result.status) return refuse(socket, result.status);
      track(result.device, socket);
      // An open terminal ends with its session, not only when the next HTTP request finds it expired.
      const expiry = setTimeout(() => socket.destroy(), Math.max(0, result.expires - Date.now()));
      expiry.unref();
      socket.once('close', () => clearTimeout(expiry));
      attachTerminal(request, socket, head, route);
    });
    remoteServer.maxConnections = 32;
    const sockets = new Set();
    remoteServer.on('connection', (socket) => { sockets.add(socket); socket.once('close', () => sockets.delete(socket)); });
    remoteServer.cut = () => { remoteServer.close(); for (const socket of sockets) socket.destroy(); };
    remoteServer.on('drop', () => console.error(JSON.stringify({ event: 'P9_CONNECTION_DROPPED', server: 'remote', max: remoteServer.maxConnections })));
    return remoteServer;
  }
}
