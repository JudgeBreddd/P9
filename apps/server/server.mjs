import { createServer } from 'node:http';
import { gzipSync } from 'node:zlib';
import { execFile } from 'node:child_process';
import { readdir, readFile as readAsset, writeFile, rename, stat, mkdir, open, realpath, link, unlink, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID, timingSafeEqual } from 'node:crypto';
import { existsSync, realpathSync, statSync } from 'node:fs';
import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { getRequestListener } from '@hono/node-server';
import { WebSocketServer } from 'ws';
import { ORIGIN, MAX_BYTES, PUBLIC_ROUTES, FRAME_CSP, parseSave, SIGN_IN_ORIGINS, DEVICE_CODE, signInUrl, LINK_PREVIEW_ROUTE } from '../../packages/protocol/index.mjs';
import { readFile as readWorkspaceFile, readImage as readWorkspaceImage, listDirectory, guardedSave, createFile, createDirectory, moveFile, removeFile, openTrash, intoTrash, setProtection, protection, guardFolders, isGuarded, holdsWorkspace, inside, lockedName, HEAVY, WALK_SKIP } from '../../packages/files/index.mjs';
import { createXfer } from './xfer.mjs';
import { createUpdate, toolPath } from './update.mjs';
import { childEnv, testMs, TOOL_NAMES } from './child-env.mjs';
import { createMission, ATTACH_LIMIT, parseSettings, rootRefused, stripBom } from './mission.mjs';
import { SPACES_DIR, activeOnly, pickedText } from './mission-fields.mjs';
import { openLedger, operations, prefsOf } from './ledger.mjs';
import { createAnymouse } from './anymouse.mjs';
import { createCommunity } from './community.mjs';
import { createChat } from './chat.mjs';
import { autoArchive as archiveUnused } from './auto-archive.mjs';
import { deleteOld } from './retention.mjs';
import { chatSlice, idleStop as stopUnused, subagentAtWork } from './idle-stop.mjs';
import { readMachine, readSlice, startMemoryGuard } from './memory-guard.mjs';
import { biggestCommand, stopCommand } from './chat-command.mjs';
// How often four checks run; the tests run them sooner.
const P9_IDLE_CHECK_MS = testMs('P9_IDLE_CHECK_MS', 300_000), P9_LINK_SYNC_MS = testMs('P9_LINK_SYNC_MS', 300_000), P9_KEEP_WARM_MS = testMs('P9_KEEP_WARM_MS', 60_000),
  P9_LIMIT_CHECK_MS = testMs('P9_LIMIT_CHECK_MS', 30_000);
import { createMcp } from './mcp.mjs';
import { createLifecycle } from './lifecycle.mjs';
import { createTerminals } from './terminals.mjs';
import { createMacros, attachLine } from './macros.mjs';
import { createProcessRunner } from './macro-process.mjs';
import { createGit, ghApi, ghWhy, githubCheckout } from './git-actions.mjs';
import { createGithubCache } from './github-cache.mjs';
import { createPrChecks } from './pr-checks.mjs';
import { createPrComments } from './pr-comments.mjs';
import { createPrReview } from './pr-review.mjs';
import { previewSock } from './preview-sock.mjs';
import { createAuth, SESSION_MS } from './auth.mjs';
import { createAddress } from './address.mjs';
import { agentDirs, claudeWindow, planLimits, usageReport } from './limits.mjs';
import { ACCOUNTS, createAccountUsage, createOpenRouterPrices, unreadKeyReason } from './provider-usage.mjs';
import { readTurns } from './usage-turns.mjs';
import { startUsageHistory } from './usage-history.mjs';
import { planSizes } from './plan-size.mjs';
import { CATALOG, publicAgents, SIGN_IN_KIND } from './agents.mjs';
import { loginPage, loginScript } from './login-page.mjs';
import { authority, stillAuthorized } from './authority.mjs';
import { createPhoneErrors } from './phone-errors.mjs';
import { daemonEditor, editorProblem, editorDownload, EDITOR_DIR } from '../desktop/editor-host.mjs';
import { found as onPath } from './deps.mjs';
import pkg from '../../package.json' with { type: 'json' };
import { setupRoutes } from './setup-routes.mjs';
import { fileRunRoutes } from './file-runs.mjs';
import { askFor, call, fits, id, json, param, query, refused, reply, send, sendTo, soft, takes } from './routes.mjs';
import { flag, matching, maybe, object, oneOf, orNull, text, yes } from '../desktop/route.mjs';
import { linkPreviews } from './link-preview.mjs';
import { webLink } from '../../packages/protocol/web-link.mjs';
import { createMachine } from './machine.mjs';
import { createMachineLinks } from './machine-links.mjs';
import { createLinkOverSsh } from './link-over-ssh.mjs';
import { tailnet } from './tailnet.mjs';
import { sshHosts } from '../desktop/remote.mjs';

// A restart is done when /health names a different boot, not when the old process is gone.
const boot = { pid: process.pid, started: Date.now() };
// Imported, so the daemon bundle carries it inline and needs no package.json beside it.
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
const TERMINAL_SOCKET = /^\/terminals\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/socket$/;
// An upgrade's path, or null. Only '/x' is parsed: 'GET //' throws in new URL, and an upgrade callback is outside Hono's
// error handler, so it would end the daemon.
const upgradeRoute = (url) => {
  if (!/^\/(?![/\\])/.test(url ?? '')) return null;
  try { return new URL(url, 'http://p9.invalid').pathname; } catch { return null; }
};
// A request slower than this is logged with its route and start: a blocked thread slows every request in flight, and the
// one that started first is the suspect.
export const SLOW_MS = 500;
// Not timed: a request that waits on purpose.
const waits = (route, url) => route === '/mcp' || route === '/script'
  || (route === '/chat/events' && Number(new URL(url, 'http://p9.invalid').searchParams.get('wait')) > 0);
export const timed = (listener, listen, log = (line) => console.error(line)) => (req, res) => {
  const started = Date.now(), t = performance.now(), route = upgradeRoute(req.url) ?? '?';
  // 'close' also comes for a request its client gave up on, often the one that started a stall.
  if (!waits(route, req.url)) res.once('close', () => {
    const ms = Math.round(performance.now() - t);
    if (ms > SLOW_MS) log(JSON.stringify({ event: 'P9_SLOW_REQUEST', listen, method: req.method, route, status: res.statusCode, ms, at: new Date(started).toISOString(), ...(!res.writableFinished && { aborted: true }) }));
  });
  return listener(req, res);
};
const refuse = (socket, status) => socket.end('HTTP/1.1 ' + status + ' Refused\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
// The setup wizard's starter files: settings.json's three required paths and the two notes.
const STARTER_SETTINGS = Object.freeze({ primary: 'AGENTS.md', registry: 'mission/registry.json', waiting: 'needs-you' });
const STARTER_AGENTS = '# My workspace\n\nAgents working in this folder read this file first. Write here what they should know: your projects,\n'
  + 'where things live, and how you like work done.\n';
const STARTER_WAITING = '# Needs you\n\nAgents put a note here when they need your answer or your OK. Each .md file in this folder shows\n'
  + 'on Mission Control as an item that needs you, until it is moved or deleted.\n';
const webRoot = fileURLToPath(new URL('../web/dist/', import.meta.url));
const types = { '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml', '.webmanifest': 'application/manifest+json', '.png': 'image/png', '.woff2': 'font/woff2', '.webp': 'image/webp' };

export function authorize(headers, method, transport, credentials) {
  // The desktop check. The remote listener never accepts desktop credentials, proxy headers or source IP.
  if (!['unix', 'pipe'].includes(transport)) return 401;
  if (!equal(cookieValue(headers.cookie, 'p9'), credentials.cookie)) return 401;
  if (headers.origin !== ORIGIN || headers.host !== 'p9.local') return 403;
  if ((!READS.includes(method) || headers.upgrade)
      && !equal(headers['x-p9-csrf'], credentials.csrf)) return 403;
  return 0;
}

// The remote check: this device's passkey session, the pinned origin (or a linked machine's, for HTTP requests and
// /auth/pass) and host, and the session's CSRF token on writes. Tailscale's identity headers and the source IP are never consulted.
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
  const session = auth.session(cookieValue(headers.cookie, 'p9s'));
  if (session.status) return session;
  // A browser WebSocket cannot send x-p9-csrf, so upgrades stay pinned to this machine's exact origin.
  if (upgrade) return sameOrigin ? session : { status: 403 };
  const originOk = sameOrigin || linkedOrigin;
  // A browser sends Origin on every mutation, so a missing one is refused like a foreign one.
  if ((headers.origin !== undefined || mutating) && !originOk) return { status: 403 };
  if (mutating && !equal(headers['x-p9-csrf'], session.csrf)) return { status: 403 };
  return session;
}

// The rebuild's test stand-ins, under the test home only: P9_PACKAGED=1 answers as a packaged app would, P9_BUILD runs
// instead of pnpm build.
export const rebuildStandIns = (env) => ({ packaged: !!env.P9_TEST_HOME && env.P9_PACKAGED === '1', build: (env.P9_TEST_HOME && env.P9_BUILD) || null });

// What a delete left in the recovery folder goes for good after this, so its space comes back the same afternoon. The age
// is the time in the name (dev-delete-<time>-<id>), since a move keeps the folder's own times. Copies kept by a save, an
// upload or a sync have other names and stay.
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
const absolute = (value) => text(value) && path.isAbsolute(value);
// Sends an answer gzipped when the client takes it and it is min bytes or more. What build() names never changes, so it is
// packed harder, once, and kept. A write's answer (x-p9-op) stays plain, for the operations ledger to store.
const compress = (min, packs, build = () => false) => {
  const kept = new Map();
  return async (c, next) => {
    await next();
    if (c.req.header('x-p9-op') || !c.req.header('accept-encoding')?.includes('gzip')) return;
    const res = c.res, route = c.req.path, keep = build(route);
    if (!res || res.headers.get('content-encoding') || !packs(res)) return;
    let packed = keep && kept.get(route);
    if (!packed) {
      const plain = Buffer.from(await res.arrayBuffer());
      if (plain.length < min) { c.res = new Response(plain, { status: res.status, headers: res.headers }); return; }
      packed = gzipSync(plain, { level: keep ? 6 : 1 });
      if (keep) {
        if (kept.size >= 64) kept.delete(kept.keys().next().value);
        kept.set(route, packed);
      }
    }
    const headers = new Headers(res.headers);
    headers.set('content-encoding', 'gzip');
    headers.set('content-length', String(packed.length));
    headers.append('vary', 'Accept-Encoding');
    c.res = new Response(packed, { status: res.status, headers });
  };
};
const holds = (body, key) => Boolean(body) && typeof body === 'object' && Object.hasOwn(body, key);
const wordOf = (error) => String(error.message).slice(0, 200);
// A check on a timer: one that fails is tried again on the next tick.
const quietly = (run) => () => { try { run(); } catch { /* the next check tries again */ } };

export function createListener({ workspace, savedWorkspace, recovery, state, ownership, credentials, transport, settings, settingsInvalid = false, settingsFile, ledger = openLedger(':memory:'), adapterOverride, share, instance = 'test', tmuxSocket = 'p9-' + instance, terminalPlatform, remote, anymouse = createAnymouse(), community = createCommunity(), updateRoot = fileURLToPath(new URL('../../', import.meta.url)).replace(/[\\/]$/, ''), updateArchive, updateReleases, updateTurnMs, polls = {}, accountApi = {} }) {
  const prefs = prefsOf(ledger.db);
  const lifecycle = createLifecycle();
  // Kept beside settings.json, so never in the space and kept over a restart: the user's Allow answers for data tiles, the
  // scratch spaces and each script's last run.
  const beside = (name) => (settingsFile ? path.join(path.dirname(settingsFile), name) : undefined);
  const allowed = beside('mission-allowed.json'), drafts = beside(SPACES_DIR), lastRuns = beside('mission-runs.json');
  // Unrestricted mode; chat is made below, and this is asked only at request time.
  const loose = () => chat.loose();
  let mission = createMission({ workspace, recovery, settings, instance, lifecycle, allowed, drafts, lastRuns, loose, configReadOnly: (file) => readOnly(file) });
  const chat = createChat({ ledger, workspace, adapterOverride, share, instance, lifecycle, socketPath: credentials?.socketPath, state, ownership });
  const autoArchive = () => archiveUnused({ chat, db: ledger.db });
  const deleteArchived = () => deleteOld({ chat, ledger }).catch(() => []); // the next daily run tries again
  const idleStop = (only) => stopUnused({ chat, db: ledger.db, only, kept: (id) => mcp.ownerAsks?.warm.kept(id) });
  // Near P9's memory cap, the oldest quiet chat stops. Tests name a fake slice folder.
  const testing = process.env.P9_TEST_HOME;
  const slice = testing ? process.env.P9_TEST_SLICE : chatSlice(), fake = process.env.P9_TEST_MACHINE;
  const machineNow = async () => (!testing ? readMachine() : fake ? readMachine({ proc: fake, cgroup: fake }) : null);
  // What a memory limit is judged by: this machine's RAM and what P9 holds that the kernel cannot drop.
  const memoryRoom = async () => {
    const [m, r] = await Promise.all([machineNow(), slice ? readSlice(slice) : null]);
    return { ...(m && { total: m.total }), used: r?.held ?? 0 };
  };
  const memory = startMemoryGuard({ dir: slice, machine: machineNow, scopes: chat.scopes,
    // The chats that could stop now, by the idle stop's own rules, none stopped.
    idle: () => { const ids = []; stopUnused({ chat, db: ledger.db, oldest: Infinity, stop: (id) => ids.push(id) }); return ids; },
    command: async (folder) => biggestCommand(folder),
    tell: (id, text) => { chat.remark(id, text).catch(() => {}); },
    // The tests' daemon checks only when asked, so a slow machine says nothing on other tests' screens.
    everyMs: testing ? Number(process.env.P9_MEMORY_CHECK_MS) || 0 : undefined,
    // With the setting at Never, no chat stops until the cap is at its limit, where P9 itself slows down. There, a job an
    // agent left running holds no chat.
    act: (level, except) => {
      const list = chat.list(undefined, chat.liveFamily()), byId = new Map(list.map((c) => [c.id, c]));
      const live = list.filter((c) => chat.isLive(c.id)).map((c) => ({ id: c.id, state: c.state }));
      if (level !== 'at' && !chat.stopAfter()) return { live, stopped: [] };
      return { live, stopped: stopUnused({ chat, db: ledger.db, oldest: 1, list, except, ...(level === 'at' ? { job: () => false } : {}) }).map((id) => ({ id, title: byId.get(id)?.title })) };
    } });
  // An archived chat stops once idle. Many archived in one turn share one pass.
  let archivedNow = null;
  chat.archived((id) => {
    if (archivedNow) return void archivedNow.push(id);
    archivedNow = [id];
    setImmediate(() => { const ids = archivedNow; archivedNow = null; quietly(() => idleStop(ids))(); });
  });
  const xfer = createXfer({ workspace, ownership, recovery, loose });
  const update = createUpdate({ ownership, state, chat, lifecycle, version: VERSION, root: updateRoot, archive: updateArchive, releases: updateReleases, turnLimit: updateTurnMs });
  // Rebuild and reload, for a source checkout only: a bundled daemon has no lockfile or web sources. Fixed argv, no shell,
  // 10 minutes, one at a time; the error carries only the end of stderr.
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
  // Settings > General's switches, on unless the user turned them off: the shell's welcome message, and the Usage window's
  // Tokens and Cost tabs (the watcher writes telemetry.db either way).
  const greeting = () => prefs.get('terminal-greeting') !== 'off';
  const telemetryTab = () => prefs.get('telemetry-tab') !== 'off';
  const terminals = createTerminals({ ledger, workspace, lifecycle, socket: tmuxSocket, platform: terminalPlatform, greeting });
  // Macros run in the terminals' tmux server, so Stop All ends both (SECURITY.md § Macros).
  const macros = createMacros({ db: ledger.db, home: (ownership || state) && path.join(ownership || state, 'projects'), record: chat.projects.record,
    link: chat.macroLink, lifecycle, tmux: terminals.tmux, proc: process.platform !== 'linux' ? createProcessRunner() : null, ensureServer: terminals.ensureServer, serverState: terminals.serverState });
  chat.macroHooks(macros.hooks);
  // The one GitHub reader: a change in what it keeps wakes the live poll, and a changed link drops or reads a repository.
  const github = createGithubCache({ db: ledger.db, gh: ghApi, why: ghWhy, changed: chat.wakeAll });
  chat.githubCache(github);
  chat.projectsChanged(github.relinked);
  const git = createGit({ link: chat.macroLink, cache: github, writer: { who: chat.gitWriterFor, write: chat.writeOnce } }); // SECURITY.md § Git actions
  const prComments = createPrComments({ linkedRepo: git.linkedRepo }); // SECURITY.md § Pull request comments
  const prChecks = createPrChecks({ linkedRepo: git.linkedRepo }); // SECURITY.md § Pull request checks
  const prReview = createPrReview({ db: ledger.db, chat, link: chat.macroLink, linkedRepo: git.linkedRepo }); // SECURITY.md § Pull request review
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
    made.onClose((device) => phoneRoots.delete(device));
    return made;
  };
  let auth = null; // made with the phone listener: at the start with the remote flags, or later by openRemote
  links = createMachineLinks({ db: ledger.db, machine });
  // Server mode's Dev Focus: Linux daemons only, the editor's socket beside the daemon's own.
  const editor = transport === 'unix' && state ? daemonEditor({ socket: path.join(state, 'editor.sock'), unit: 'p9-editor-server-' + instance }) : null;
  // The macro preview's socket on a remote P9, the tunnel's third forward (SECURITY.md § Macros).
  const preview = transport === 'unix' && state ? previewSock(path.join(state, 'pv.sock'), macros.previewAllowed) : null;
  // No read or write reaches inside P9's own folders, whatever root a request names. File protection is on unless turned off.
  guardFolders(state, recovery, ownership && (() => { try { return realpathSync.native(ownership); } catch { return ownership; } })());
  setProtection(prefs.get('file-protection') !== 'off');
  // EBUSY is 503 (try again): clients read 409 as "the file changed" and 423 as a locked device.
  const statuses = { ENOENT: 404, EACCES: 403, EPERM: 403, EROFS: 403, EBUSY: 503, ENOSPC: 507, EDQUOT: 507, EIO: 500 };
  const failed = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
  const onError = (error) => {
    const { message } = error;
    if (message === 'session-ended') return failed(401, { error: 'login-required' });
    // A Mission file settings.json names is not there: which key and which workspace path, never the system's error text.
    if (message === 'file-not-found') return failed(404, { error: message, setting: error.setting, file: error.file });
    if (message === 'private-folder') return failed(403, { error: message });
    const known = Object.hasOwn(statuses, error.code);
    if (!known && (error instanceof SyntaxError || ['unsafe-path', 'locked-path', 'unsafe-file', 'path-changed',
      'binary-or-oversize', 'invalid-save', 'json-required'].includes(message) || ['ELOOP', 'ENOTDIR'].includes(error.code))) {
      // locked: the name in the path that File protection locks, so a refusal can say which one.
      return failed(400, { error: 'request-refused', ...(typeof error.locked === 'string' && { locked: error.locked }) });
    }
    console.error(JSON.stringify({ event: 'P9_REQUEST_FAILED', code: known ? error.code : 'INTERNAL_FAILURE' }));
    return failed(statuses[error.code] ?? 500, { error: 'storage-unavailable' });
  };
  const hardening = async (c, next) => {
    c.header('Cache-Control', 'no-store');
    c.header('X-Content-Type-Options', 'nosniff');
    await next();
  };
  const sizeLimit = (maxSize, error, more) => bodyLimit({ maxSize, onError: (c) => c.json({ error, ...more }, 413) });
  const messageLimit = sizeLimit(MAX_BYTES * 6 + 8192, 'body-too-large', { message: 'The message and its files are over 12 MiB; nothing was sent.' });
  // An attached file as base64 plus its JSON. Picked here, so the read stops at it before the operations ledger reads the body.
  const attachLimit = sizeLimit(Math.ceil(ATTACH_LIMIT / 3) * 4 + 4096, 'too-large');
  const linkLimit = sizeLimit(256 * 1024, 'payload-too-large');
  const limit = (c, next) => (c.req.path === '/mission/notes/attach' ? attachLimit : messageLimit)(c, next);

  // The routes both listeners serve. The login routes are remote-only.
  const api = new Hono();
  api.onError(onError);
  api.use('*', compress(2048, (res) => res.headers.get('content-type')?.startsWith('application/json')));
  // A phone gets no workspace path here. savedWorkspace: the folder the task or unit names when it was not there at start.
  // version: the installed app counts a start healthy only when it matches its own. from: the folder this daemon runs from,
  // so a window of another version can say where the old one is.
  api.get('/health', async (c) => c.json({ status: 'ok', phase: 11, writes: 'guarded', ...(c.get('device') ? {} : { workspace, boot, version: VERSION, from: checkout.replace(/[\\/]$/, ''), ...(savedWorkspace ? { savedWorkspace } : {}) }),
    recoveryRecordCount: await recoveryCount() }));
  api.get('/machine', (c) => c.json(machine.read()));
  api.post('/machine', async (c) => {
    const result = machine.update(await json(c).catch(() => null));
    return c.json(result.status === 200 ? result.machine : { error: result.error }, result.status);
  });
  // Read again only when the recovery folder's mtime moved, not on every poll.
  // ponytail: with whole-second mtimes, a record written in the same second as the last read shows at the next change.
  let recoveryCounted = { mtime: null, count: 0 };
  const recoveryCount = async () => {
    const { mtimeMs } = await stat(recovery);
    if (mtimeMs !== recoveryCounted.mtime) recoveryCounted = { mtime: mtimeMs, count: (await readdir(recovery)).filter((name) => name.startsWith('.p9-conflict-')).length };
    return recoveryCounted.count;
  };
  // File protection off also lifts these three read-only file rules.
  const readOnly = (file, name = file.toLowerCase()) => {
    if (!protection()) return false;
    const { registry, space } = settings ?? {};
    // The registry is the script allowlist, and the space holds button commands: an API that can rewrite either could run
    // anything. workspace-hub runs its own Python beside its registry, so that file too.
    // ponytail: registry.json is edited outside P9; a reviewed registry editor would need its own confirm step.
    return [registry, space || undefined, registry === undefined ? undefined : path.posix.join(path.posix.dirname(registry), 'mission_control.py')]
      .some((own) => own?.toLowerCase() === name);
  };
  // One change to settings.json at a time, each on what the one before it wrote.
  let settingsSaves = Promise.resolve();
  const inTurn = (change) => {
    const turn = settingsSaves.then(change);
    settingsSaves = turn.then(() => {}, () => {});
    return turn;
  };
  // The space P9 made on the first space write goes into settings.json.
  const useSpace = (file) => inTurn(async () => {
    await reloadSettings();
    const disk = await settingsOnDisk();
    if (!disk.parsed) throw new Error(disk.error ? 'settings-invalid' : 'settings-missing');
    if (disk.parsed.space !== file) await replaceSettings(disk.text, parseSettings(JSON.stringify({ ...disk.parsed, space: file })));
  });
  const mcp = createMcp({ workspace, recovery, state, settingsFile, settings: () => settings, mission: () => mission, chat, readOnly, protection, useSpace, changeSettings: (change) => changeSettings(change), usage: async () => ({ ...await usageNow(), planSizes: sizes?.() }), macros, community });
  // Dev Focus's second root, a folder outside the workspace: set only by the desktop, kept in memory, checked again on
  // every use. A save names it by its path, so one from the page of a folder Dev Focus has left never lands in the new one.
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
    if (!(await stat(root)).isDirectory()) return { status: 403, error: 'root-refused' };
    // An In P9 project's own files/ sits in P9's state, which rootRefused refuses: that exact folder, found again from its
    // project id, is allowed; nothing else inside the state is.
    if (await ownProjectFiles(root)) return { root, privateRoot: true };
    if (await rootRefused(root, { workspace, recovery, also, loose: loose() })) return { status: 403, error: 'root-refused' };
    // A folder inside the workspace is opened as the workspace, with its own guards.
    if (inside(await realpath(workspace), root)) return { status: 409, error: 'inside-workspace' };
    // The person's own files, so File protection locks no name in it.
    return { root, opened: true };
  };
  // The folder a request acts in: the workspace, or the outside folder it names, which must be the one open now.
  const rootTarget = (own, named, root) => (!named ? { root: workspace } : !own ? { status: 409, error: 'dev-root-unset' }
    : root === own ? devCheck(own) : { status: 409, error: 'dev-root-changed' });
  const devTarget = (body) => rootTarget(devRoot, holds(body, 'root'), body?.root);
  // The phone's own outside folder, with Dev Focus's checks but apart from Dev Focus's, so neither moves the other's saves.
  // One per signed-in device: a phone never acts in another phone's folder, and its folder goes with its sessions.
  const phoneRoots = new Map();
  const phoneTarget = (c, root) => rootTarget(phoneRoots.get(c.get('device')), root !== undefined, root);
  // Takes { path }: a folder outside the workspace, or null for the workspace again. A refused folder leaves none set.
  const chooseRoot = async (c, input, set) => {
    if (!fits(input, { path: orNull(absolute) })) return refused(c);
    set(null);
    if (input.path === null) return c.json({ root: null });
    const target = await devCheck(input.path);
    if (target.error) return reply(c, target);
    stillAuthorized(); // a device revoked during the check gets no folder back
    set(target.root);
    return c.json({ root: target.root });
  };
  // A file a chat's reply links outside the workspace, by its absolute path: the desktop's only, and only in Unrestricted
  // mode, asked again at each read and save. P9's own folders and a locked name anywhere on the path are refused.
  const absTarget = async (file) => {
    if (file.length > 4096 || file.includes('\0')) return { status: 400, error: 'request-refused' };
    const real = await realpath(file).catch(() => null);
    if (!real) return { status: 404, error: 'not-found' };
    if (isGuarded(real) || real.split(path.sep).some((part) => part && lockedName(part))) return { status: 403, error: 'locked-path' };
    const target = await devCheck(path.dirname(real));
    return target.error ? target : { root: target.root, file: path.basename(real) };
  };
  // Out of Unrestricted mode an absolute path takes the workspace route, which refuses it.
  const outsidePath = (c, file) => loose() && !c.get('device') && absolute(file);
  const readTarget = async (c) => {
    const asked = c.req.query('path'), theChat = c.req.query('chat'), project = c.req.query('project');
    if (c.get('device')) return theChat !== undefined || project !== undefined ? { status: 404, error: 'not-found' } : phoneTarget(c, c.req.query('root'));
    // A file in a chat's own temp or attachments folder, linked in its reply: in any mode, read-only.
    if (theChat !== undefined) return chat.mine(theChat, asked);
    if (project === undefined) return outsidePath(c, asked) ? absTarget(asked) : { root: workspace };
    const got = await chat.projects?.readRoot?.(project, c.req.query('folder'))?.catch((error) => error);
    if (got instanceof Error) return got.code === 'ENOENT' ? { status: 404, error: 'not-found' } : { status: 400, error: got.message };
    return got ?? { status: 404, error: 'unknown-project' };
  };
  // Reads the asked file or folder; missing: what a name that is not there answers, else it is the server's own error.
  const reads = (read, answers = {}) => async (c) => {
    const target = await readTarget(c);
    if (target.error) return reply(c, target);
    try { return c.json(await read(target.root, answers.folder ? c.req.query('path') ?? '' : target.file ?? c.req.query('path'), target)); }
    catch (error) {
      if (target.privateRoot && answers.locked && error.message === 'locked-path') return refused(c, 'locked-path');
      if (error.message === 'not-an-image') return refused(c, 'not-an-image', 415);
      if (answers.missing && error.code === 'ENOENT') return refused(c, 'not-found', 404);
      throw error;
    }
  };
  api.get('/files', reads(readWorkspaceFile, { locked: true }));
  // Only a real image's bytes leave here.
  api.get('/files/image', reads(readWorkspaceImage, { missing: true }));
  // The file tree never shows the folders P9 does not crawl (HEAVY: node_modules, .venv and the like).
  api.get('/files/list', reads(async (root, folder, target) => ({
    entries: (await listDirectory(root, folder, target)).filter((entry) => !(entry.dir && HEAVY.includes(entry.name))) }), { missing: true, folder: true }));
  // The New chat picker in Unrestricted mode walks the whole computer, folders only, links not listed. The chat's own start
  // check still decides.
  api.get('/files/folders', async (c) => {
    if (!loose()) return refused(c, 'unrestricted-only', 403);
    const asked = c.req.query('path') || workspace;
    if (!path.isAbsolute(asked) || asked.length > 4096 || asked.includes('\0')) return refused(c);
    let at; try { at = await realpath(asked); } catch { return refused(c, 'not-found', 404); }
    // P9's own folders are neither walked nor listed.
    if (isGuarded(at)) return refused(c, 'private-folder', 403);
    const entries = await readdir(at, { withFileTypes: true }).catch(() => null);
    if (!entries) return refused(c, 'not-readable', 403);
    const parent = path.dirname(at);
    return c.json({ path: at, workspace: await realpath(workspace), parent: parent === at ? null : parent,
      dirs: entries.filter((e) => e.isDirectory() && !isGuarded(path.join(at, e.name))).map((e) => e.name).sort().map((name) => ({ name, path: path.join(at, name) })) });
  });
  // The desktop's is POST /dev/root, from main.
  const phoneOnly = (c, next) => (c.get('device') ? next() : refused(c, 'not-found', 404));
  api.get('/files/root', phoneOnly, (c) => c.json({ root: phoneRoots.get(c.get('device')) ?? null }));
  api.post('/files/root', phoneOnly, async (c) => chooseRoot(c, await json(c), (root) => phoneRoots.set(c.get('device'), root)));
  const withoutRoot = (body) => { if (!holds(body, 'root')) return body; const { root, ...rest } = body; return rest; };
  const fileTarget = (c, body) => (c.get('device') ? phoneTarget(c, holds(body, 'root') ? body.root : undefined) : devTarget(body));
  // The folder a save or a run of this body acts in, and the body with its path a name in that folder.
  const writeTarget = async (c, body) => {
    const dev = holds(body, 'root'), outside = !dev && outsidePath(c, body?.path);
    const target = await (outside ? absTarget(body.path) : fileTarget(c, body));
    return { target, dev, outside, input: outside ? { ...body, path: target.file } : withoutRoot(body) };
  };
  const fileRuns = fileRunRoutes({ api, db: ledger.db, workspace, terminals, writeTarget, readOnly: (file) => readOnly(file), platform: terminalPlatform });
  api.put('/files', async (c) => {
    if (c.req.header('content-type') !== 'application/json') return refused(c, 'json-required', 415);
    const { target, dev, outside, input: given } = await writeTarget(c, await c.req.json());
    if (target.error) return reply(c, target);
    const input = parseSave(given);
    await reloadSettings();
    // Read-only names are workspace paths, so an outside file has none. The space file still takes a pick of the board's
    // active layout alone, checked against the exact bytes the save replaces. The server writes its own text, the file as
    // read with only active changed: the sent bytes could hide more in a repeated key. null: not a pick, so it is refused.
    const activePick = async () => {
      if (!settings?.space || input.path.toLowerCase() !== settings.space.toLowerCase()) return null;
      try {
        const disk = await readWorkspaceFile(target.root, input.path, target);
        const was = JSON.parse(stripBom(disk.content)), now = JSON.parse(stripBom(input.content));
        return disk.hash === input.hash && activeOnly(was, now) ? pickedText(was, now) : null;
      } catch { return null; }
    };
    let content = input.content;
    if (!dev && !outside && readOnly(input.path)) {
      const picked = await activePick();
      if (!picked) return refused(c, 'registry-read-only', 403);
      if (picked.problem) return c.json({ error: 'request-refused', detail: picked.problem }, 400);
      content = picked.text;
    }
    const result = await guardedSave(target.root, input.path, input.hash, content, recovery, stillAuthorized, target);
    if (result.draftRetained) console.error(JSON.stringify({ event: 'P9_DRAFT_RETAINED' }));
    if (result.kind === 'failed') console.error(JSON.stringify({ event: 'P9_REQUEST_FAILED', code: result.code }));
    // A text other than the one sent comes back, so the editor shows what the file holds.
    return c.json(result.kind === 'saved' && content !== input.content ? { ...result, content } : result, result.kind === 'saved' ? 200 : result.kind === 'conflict' ? 409 : statuses[result.code] ?? 500);
  });
  // New files and folders, rename and delete, for Dev Focus's editor and the Files panel. Create-only: never replaces a name.
  api.post('/files', async (c) => {
    if (c.req.header('content-type') !== 'application/json') return refused(c, 'json-required', 415);
    const body = await c.req.json(), target = await fileTarget(c, body), input = withoutRoot(body);
    stillAuthorized(); // a phone signed out during the folder check writes nothing
    const folder = fits(input, { path: text, folder: yes });
    if (!folder && !fits(input, { path: text, content: text })) return refused(c);
    if (target.error) return reply(c, target);
    if (target.root === workspace && readOnly(input.path)) return refused(c, 'registry-read-only', 403);
    try {
      if (!folder) return c.json(await createFile(target.root, input.path, input.content, target), 201);
      await createDirectory(target.root, input.path, target);
      return c.json({ kind: 'created' }, 201);
    } catch (error) { if (error.code === 'EEXIST') return refused(c, 'file-exists', 409); throw error; }
  });
  // Rename or move (PATCH { path, to }) and delete (POST /files/remove { path, hash }). A delete needs the bytes the page read
  // (hash) and keeps a copy first; permanent: true keeps none. folder: true takes a whole folder, which moves and so needs no
  // hash, only in a folder opened outside the workspace: inside it, a folder may hold names File protection locks.
  const explorer = async (c, deleting = false) => {
    const body = await json(c), target = await fileTarget(c, body), given = withoutRoot(body);
    stillAuthorized(); // a phone signed out during the folder check writes nothing
    const { folder, permanent, ...input } = object(given) ? given : {};
    if (!maybe(yes)(folder) || !(permanent === undefined || (deleting && permanent === true))
      || !fits(input, { path: text, ...(!deleting ? { to: text } : !folder && { hash: text }) })) return { status: 400, error: 'request-refused' };
    if (target.error) return target;
    if (folder && (!target.opened || holdsWorkspace(path.resolve(target.root, ...input.path.split('/')), workspace, savedWorkspace))) return { status: 403, error: 'folder-in-workspace' };
    if (target.root === workspace && [input.path, input.to].some((name) => name !== undefined && readOnly(name))) return { status: 403, error: 'registry-read-only' };
    return { root: target.root, input, folder, permanent, options: { privateRoot: target.privateRoot, opened: target.opened, folder } };
  };
  // Refused in words, nothing moved. EINVAL: a folder into itself; EXDEV: a recovery folder on another drive; EBUSY (EACCES or
  // EPERM on Windows): a file open inside.
  const moveRefused = (c, error) => {
    const code = { EEXIST: 'file-exists', EINVAL: 'into-itself', EXDEV: 'recovery-elsewhere', ENOTEMPTY: 'file-exists', EBUSY: 'file-open', ...(process.platform === 'win32' && { EACCES: 'file-open', EPERM: 'file-open' }) }[error.code];
    if (code) return refused(c, code, 409);
    throw error;
  };
  api.patch('/files', async (c) => {
    const asked = await explorer(c);
    if (asked.error) return reply(c, asked);
    try { await moveFile(asked.root, asked.input.path, asked.input.to, asked.options); fileRuns.moved(asked.root, asked.input.path, asked.input.to); return c.json({ kind: 'moved' }); }
    catch (error) {
      if (error.code === 'ENOENT') return refused(c, 'not-found', 404);
      // Here the other drive is the chosen folder's (one mounted inside the root), not the recovery folder's.
      if (error.code === 'EXDEV') return refused(c, 'other-drive', 409);
      return moveRefused(c, error);
    }
  });
  // A delete goes to the system trash (where: 'trash'); with none to use, to the recovery folder (where: 'recovery').
  // permanent frees the space at once (where: 'gone').
  // ponytail: the system trash on Linux only. Node has no Recycle Bin call, so Windows and macOS keep the recovery folder.
  const trashFallback = (error) => ['EXDEV', 'EROFS', 'EACCES', 'EPERM', 'ENOSPC', 'EDQUOT'].includes(error.code);
  // A trash that cannot be opened (a read-only drive, a file where its folder goes) is no trash.
  const trashOf = (abs) => (process.platform === 'linux' ? openTrash(abs).catch(() => null) : null);
  api.post('/files/remove', async (c) => {
    const asked = await explorer(c, true);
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
    const removed = (where, more) => c.json({ kind: 'removed', where, ...more });
    const refusal = (error) => (error.code === 'ENOENT' ? c.json({ kind: 'gone' }, 404) : moveRefused(c, error));
    if (folder) {
      // The recovery folder's name: the tag and the folder's own, trimmed to the 255 bytes a name may have.
      let kept = tag + '-' + path.basename(input.path);
      while (Buffer.byteLength(kept) > 255) kept = [...kept].slice(0, -1).join('');
      try {
        if (permanent) {
          // Moved whole by the checked rename into a folder P9 made (the recovery folder, or on another drive that drive's
          // trash), then removed there: rm only ever runs on that new path, never on the person's folder.
          let place = recovery;
          try { await into(place, kept); }
          catch (error) { if (error.code !== 'EXDEV') throw error; place = (await openTrash(abs)).files; await into(place, kept); }
          // The folder has left its place, so an rm that stops part way is not a refusal: the reply says where the rest is.
          const where = place === recovery ? 'recovery' : 'trash';
          try { await rm(path.join(place, kept), { recursive: true, force: true }); } catch { return removed(where, { [where]: path.join(place, kept) }); }
          return removed('gone');
        }
        const trashed = await toTrash();
        if (trashed) return removed('trash', trashed);
        await into(recovery, kept);
        return removed('recovery', { recovery: path.join(recovery, kept) });
      } catch (error) { return refusal(error); }
    }
    // A file over the editor's own limit is refused unread, so each recovery copy stays small.
    let result;
    try {
      result = await removeFile(root, input.path, input.hash, recovery, tag, { ...asked.options, maxBytes: MAX_BYTES,
        ...(permanent ? { keep: false } : { move: toTrash }) });
    } catch (error) { return refusal(error); }
    if (result.kind === 'removed' && !result.where) result.where = permanent ? 'gone' : 'recovery';
    return c.json(result, { removed: 200, gone: 404, 'too-big': 413 }[result.kind] ?? 409);
  });
  // The settings file is read again on every Mission request, so an edit shows in the next refresh. One that no longer parses
  // keeps the last good settings (the overview says so).
  // ponytail: one small file read per Mission request; a watcher if that ever shows up in a profile.
  let settingsText, settingsError = null, firstWrite;
  const reloadSettings = async (firstRun = false) => {
    if (!settingsFile) return;
    let text;
    try { text = await readAsset(settingsFile, 'utf8'); } catch (error) { if (error.code !== 'ENOENT') return; }
    // Mission's first request with no settings file writes {} once, so Mission starts empty at its onboarding card. A file
    // deleted later is not written again. It lands whole: {} goes into a temp file that link() then names, so no reader sees
    // an empty file, and link() fails rather than replace one someone made meanwhile.
    // ponytail: needs hard links where settings.json lives. Without them (vfat, some FUSE mounts) no file is made and
    // Mission answers settings-missing until the user saves settings.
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
    if (text === undefined) { settingsError = null; return; }
    try { settings = parseSettings(text); settingsInvalid = false; settingsError = null; }
    catch (error) { settingsError = wordOf(error); if (!settings) settingsInvalid = true; return; }
    mission.setSettings(settings);
  };
  // settings.json is read per request, so the only reason to restart is a saved workspace folder that was missing at start.
  const restart = () => (savedWorkspace ? { needed: true, reason: 'workspace-folder-missing', folder: savedWorkspace } : { needed: false });
  const needsSettings = async (c, next) => { await reloadSettings(true); return settings ? next() : refused(c, settingsInvalid ? 'settings-invalid' : 'settings-missing', 503); };
  for (const route of ['/mission', '/mission/*', '/scripts/*', '/runs/*', '/apps/*', '/pages/*']) api.use(route, needsSettings);
  // mission is made again when the settings change, so each call finds it then.
  const onMission = (name, ...parts) => call((...given) => mission[name](...given), ...parts);
  api.get('/mission', async (c) => c.json({ ...(await mission.overview()), fileProtection: protection(), settingsError, restart: restart(), update: update.brief() }));
  api.post('/mission/answer', onMission('answer', json));
  // Asked only while Mission shows the tile; each tile runs at most once in 30 s.
  api.get('/mission/data', onMission('data', query('id')));
  api.get('/mission/card', onMission('card', query('id')));
  // Read from GitHub only when Bento's Add panel asks.
  api.get('/mission/community', call(community));
  api.post('/mission/data/allow', onMission('allow', json));
  // Fix with Claude: the client names only the folder and file, never prompt text. The daemon reads the file again and seeds
  // a chat with the folder's own fix text and the file. mode: the start mode on the window's pill.
  api.post('/mission/fix', async (c) => {
    const { id, path: file, mode } = (await json(c)) ?? {};
    if (mode !== undefined && !chat.modeNames('claude').includes(mode)) return refused(c);
    if (id === undefined) return refused(c, 'bad-request');
    const read = await mission.folderRead(id, file, { toAgent: true });
    if (read.status !== 200) return reply(c, read);
    if (!read.fix) return reply(c, { status: 404, error: 'no-fix', detail: 'This folder has no fix text in the space file.' });
    const made = await chat.create({ provider: 'claude', title: 'Fix: ' + file.split('/').pop().slice(0, 100) });
    const sent = await chat.prompt(made.conversation, { text: `${read.fix}\n\nThe file is ${file}:\n\n${read.text.slice(-90_000)}`, ...(mode && { mode }) });
    return reply(c, sent.status === 202 ? { status: 201, conversation: made.conversation } : sent);
  });
  api.get('/mission/folder', onMission('folderList', query('id')));
  api.get('/mission/checklist', onMission('checklist', query('id')));
  api.post('/mission/checklist', onMission('checklistSet', json));
  api.post('/mission/folder/archive', onMission('folderArchive', json));
  api.get('/mission/folder/file', onMission('folderRead', query('id'), query('path')));
  api.get('/mission/notes', onMission('notesList', query('root')));
  api.post('/mission/notes/create', onMission('notesCreate', json));
  api.post('/mission/notes/attach', onMission('notesAttach', json));
  api.post('/scripts/:id/run', onMission('run', id, json));
  api.get('/runs/:id', onMission('output', id, (c) => Number(c.req.query('from') ?? 0)));
  for (const kind of ['apps', 'pages']) api.post(`/${kind}/:id/launch`, onMission('launch', () => kind, id, json));
  api.get('/agent-lock', (c) => reply(c, chat.lock()));
  api.get('/agents', (c) => c.json(publicAgents(chat.offeredModes()))); // no paths or commands
  api.post('/agent-lock', send(chat.setLock));
  // The cursor is read before the list, so a client can start its feed from it and miss nothing. lists=fresh: the first such
  // ask of a daemon run reads each agent's lists again.
  const headCursor = ledger.db.prepare('SELECT COALESCE(MAX(cursor), 0) AS n FROM events');
  api.get('/chat', (c) => {
    const cursor = Number(headCursor.get().n);
    return c.json({ cursor, conversations: chat.list().filter((row) => !chat.laneOf(row.id)), lists: chat.lists(c.req.query('lists') === 'fresh') });
  });
  // Names only, for New chat in a window whose own P9 is older than /profiles.
  api.get('/profiles/names', call(chat.profiles.names));
  // Provider profiles, on the desktop and a signed-in phone. A key goes in and never comes out: no answer holds one.
  api.get('/profiles', call(chat.profiles.list));
  api.post('/profiles', send(chat.profiles.save));
  api.delete('/profiles/:id', askFor(chat.profiles.remove));
  // The front chat's switch and name, and the one open now.
  api.get('/front', (c) => c.json(chat.frontSetting()));
  // The front chat's switch ({ on }), one of its two prompts ({ prompt, text }; text null: the shipped one again) or whether it
  // may wake stopped chats ({ wake }).
  api.post('/front/setting', async (c) => { const b = await soft(c);
    return reply(c, { status: 200, ...(b && Object.hasOwn(b, 'prompt') ? chat.setPrompt(b.prompt, b.text) : b && Object.hasOwn(b, 'wake') ? chat.setFrontWakes(b.wake) : chat.setFrontOn(b?.on)) }); });
  // Suggest my next message: { on }, or { codex } for Codex chats.
  api.get('/next-message', (c) => c.json(chat.nextMessage()));
  api.post('/next-message', async (c) => { const b = await soft(c); return reply(c, { status: 200, ...(b?.codex !== undefined ? chat.setCodexGuess(b.codex) : chat.setNextMessage(b?.on)) }); });
  api.post('/chat', call(chat.create, json, (c) => c.req.header('x-p9-op')));
  api.get('/chat/events', async (c) => { const only = c.req.query('only'), until = c.req.query('until'), tail = c.req.query('tail');
    // github (sent only while the page is on screen): the count of GitHub changes it last heard. The reply carries the count
    // now, at once when it is another; the page then reads again what it shows of them.
    const heard = c.req.query('github'); if (heard !== undefined) github.seen();
    const read = await chat.events(Number(c.req.query('after') ?? 0), heard !== undefined && Number(heard) !== github.changes() ? 0 : Number(c.req.query('wait') ?? 0), only === undefined ? undefined : only.split(',').filter(Boolean), until === undefined ? undefined : Number(until), tail === undefined ? undefined : Number(tail), c.req.query('shots') === '1');
    // memory: what P9 says near its cap. boot: a feed that names another tells the screen P9 restarted. health: each reading
    // that went wrong or came back.
    const health = memory.health();
    return reply(c, read.status === 200 ? { ...read, boot: boot.started, github: github.changes(), ...(memory.state() && { memory: memory.state() }), ...(health && { health }) } : read); });
  // The memory now and its last 24 h, for p9 doctor and a report.
  api.get('/memory', (c) => c.json({ state: memory.state(), history: memory.history() }));
  // The usage clock: the tests shift it, to hold the UTC day their stored readings are dated by.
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
  // look = false takes each poll's last answer and starts no read. An agent with no plan figure of its own shows its last
  // limit hit. A signed-out Codex has no row, since its old sessions would show one months old; Claude is left out of that,
  // as on a Mac its login is in the Keychain and a missing credentials file says nothing.
  const usageNow = async (look = true) => {
    const { claudeLive, ...usage } = ledger.usage(), window = await claudeWindow(agentDirs(os.homedir()).claudeDir);
    const contexts = usage.contexts?.map((item) => (window && item.provider === 'claude' && item.size > window ? { ...item, size: window } : item));
    // An agent P9 does not ship and that is not installed is not polled and has no row.
    const absent = new Set((await Promise.all(CATALOG.map(async (a) => a.signIn.kind === 'external' && !(await onPath(a.binary)) && a.id))).filter(Boolean));
    const limits = await planLimits({ home: os.homedir(), polled: Object.fromEntries(Object.entries(polls).map(([id, poll]) => [id, absent.has(id) ? null : look ? poll.look() : poll.peek?.() ?? null])), live: { claude: claudeLive } });
    const on = await signedIn(), signedOut = CATALOG.filter((a) => a.usage.hideSignedOut && !on[a.id] && !absent.has(a.id)).map((a) => a.id);
    const hits = chat.limitHits();
    const builtIn = Object.fromEntries(Object.entries(limits).filter(([id]) => !absent.has(id)).map(([id, row]) => {
      if (signedOut.includes(id)) return [id, null];
      const hit = Number.isFinite(hits[id]) ? hits[id] : null;
      if (row || hit === null) return [id, row && hit !== null ? { ...row, lastLimitHit: hit } : row || null];
      const agent = CATALOG.find((a) => a.id === id);
      return [id, { name: agent?.name ?? id, notReported: true, reason: 'no plan limits recorded yet', lastLimitHit: hit, asOf: hit, stale: true, pool: agent?.usage.pool ?? id, sharedWith: [] }];
    }));
    const all = { ...builtIn, ...accountUsage.read(look), signedOut };
    return { ...usage, ...(contexts && { contexts }), limits: look && history ? history.annotate(all) : all };
  };
  // A row per provider and window every 10 minutes, in usage-limits.db beside the ledger.
  const history = ownership && startUsageHistory({ file: path.join(ownership, 'usage-limits.db'), now: usageClock, read: async () => (await usageNow(false)).limits, everyMs: testMs('P9_USAGE_HISTORY_MS') });
  api.get('/usage', async (c) => c.json({ ...await usageNow(), telemetryTab: telemetryTab() }));
  // The Tokens and Cost views: the turns from telemetry.db, and each account key's spend per UTC day with why a key is not
  // read (gaps), even while the turns cannot be. OpenRouter's prices are asked for only when a turn ran there, and waited for
  // at most 2 s: past that the turns come back unpriced and a later read has them.
  const openRouterPrices = createOpenRouterPrices({ base: accountApi.openrouter });
  api.get('/usage/turns', async (c) => {
    if (!ownership) return c.json({ state: 'unavailable' });
    const file = path.join(ownership, 'telemetry.db');
    let exists = true; // only ENOENT is no turns yet; a stat that fails otherwise lets the reader say unavailable
    try { exists = Boolean(statSync(file, { throwIfNoEntry: false })); } catch {}
    const days = c.req.query('days'), page = readTurns({ file, exists, days });
    const openRouter = page.rows?.some((row) => row.pool === 'openrouter') ? await openRouterPrices(2000) : null;
    const turns = openRouter ? readTurns({ file, exists, days, openRouter }) : page;
    const spend = history.readSpend(turns.days), profiles = chat.profiles.list().profiles, savedKey = (id) => chat.profileSavedKey(id);
    const gaps = ACCOUNTS.filter((a) => a.keySpend).map((a) => ({ name: a.name, reason: unreadKeyReason(a, profiles, savedKey) })).filter((g) => g.reason);
    const rows = spend.rows.map((row) => ({ ...row, name: ACCOUNTS.find((a) => a.id === row.provider)?.name ?? row.provider }));
    return c.json({ ...turns, keySpend: { ...spend, rows, gaps } });
  });
  // Each plan's size, learned from this P9's own turns and readings, for plan_usage's size and workLeft.
  const sizes = ownership && planSizes({ limitsFile: path.join(ownership, 'usage-limits.db'), turnsFile: path.join(ownership, 'telemetry.db') });
  api.get('/usage/plan', async (c) => c.json(usageReport((await usageNow()).limits, Date.now(), sizes?.()))); // plan_usage's answer
  api.post('/anymouse', send(anymouse));
  const previewLink = linkPreviews();
  api.post(LINK_PREVIEW_ROUTE, async (c) => {
    const url = webLink((await soft(c))?.url);
    if (!url) return refused(c, 'invalid-url');
    stillAuthorized();
    const preview = await previewLink(url);
    return preview ? c.json(preview) : c.body(null, 204);
  });
  api.get('/chat/:id/notes', askFor(chat.workerNotes));
  api.get('/chat/:id/folder', askFor(chat.folder));
  api.post('/chat/:id/paths', call(chat.paths, id, async (c) => (await c.req.json().catch(() => null))?.paths));
  // A linked document in pieces: desktop main copies it to its own machine and opens it there, a phone builds the file from
  // them. A phone gets workspace files only.
  const fromPhone = (c) => !!c.get('device');
  api.post('/chat/:id/found-piece', call(chat.foundPiece, id, json, fromPhone));
  // An auto-archived chat comes back, with its group, once its message or note is taken.
  const taken = (id, r) => { if (r.status < 300) chat.projects.chats.used(id); return r; };
  // A prompt macro's send goes only as that macro's entry is now.
  api.post('/chat/:id/prompt', async (c) => { const id = c.req.param('id'), body = await json(c), bad = await macros.promptCheck(id, body);
    return reply(c, bad ?? taken(id, await chat.prompt(id, body))); });
  api.post('/chat/:id/upload', sendTo(chat.upload));
  api.post('/chat/:id/answer', sendTo(chat.answer));
  // The Sprint View's note to a chat: it starts no turn; a running turn takes it when it can, else it waits for the next message.
  api.post('/chat/:id/note', takes({ text: (words) => text(words) && words.trim() && words.length <= 20000 }, async (c, { text: words }) =>
    reply(c, taken(id(c), await chat.note(id(c), words, 'user', 'You, from the Sprint View')))));
  // reason: what sent the stop ('escape-key', 'stop-button', ...), written on the turn's end.
  api.post('/chat/:id/cancel', async (c) => { const reason = (c.req.header('content-type') ? await json(c) : null)?.reason ?? 'unnamed';
    return text(reason) && /^[a-z][a-z0-9-]{0,39}$/.test(reason) ? reply(c, await chat.cancel(id(c), undefined, undefined, reason)) : refused(c); });
  api.post('/chat/:id/unhold', sendTo(chat.unhold));
  // A waiting message's words, edited where it waits. An edited one needs its editor signed in too, not only its sender.
  api.post('/chat/:id/held-text', call(chat.editHeld, id, json, (c) => c.req.header('x-p9-op')));
  api.post('/chat/:id/stop', call(chat.stop, id, (c) => (c.req.header('content-type') ? json(c) : {})));
  // Hand off: the chat stops, and a new terminal opens in its folder with the claude command typed in. The user presses
  // Enter, so nothing reaches claude.ai before they do.
  // Stop command (memory-guard.mjs): ends the one command a memory notice named, never the chat.
  api.post('/chat/:id/stop-command', async (c) => {
    const body = await json(c), unit = chat.scopeOf(id(c));
    if (!fits(body, { pid: Number.isSafeInteger, start: matching(/^\d{1,20}$/) })) return refused(c, 'bad-request');
    return reply(c, unit && slice ? await stopCommand(path.join(slice, unit + '.scope'), body) : { status: 409, error: 'command-gone' });
  });
  api.post('/chat/:id/handoff', async (c) => {
    const { cwd, command, ...result } = await chat.handoff(id(c));
    if (result.status !== 200) return reply(c, result);
    const made = await terminals.create({}, { cwd, typed: command, phone: fromPhone(c) });
    return reply(c, made.terminal ? { ...result, terminal: made.terminal } : { ...made, command });
  });
  // Projects, and a chat's project, title, archive and delete (projects.mjs).
  api.get('/projects', call(chat.projects.list));
  api.post('/projects', send(chat.projects.create));
  api.get('/projects/:id', askFor(chat.projects.get));
  api.post('/projects/:id', sendTo(chat.projects.update));
  api.post('/projects/:id/locate', sendTo(chat.projects.relocate));
  api.post('/projects/:id/delete', sendTo(chat.projects.remove));
  api.post('/projects/:id/sprint-file', sendTo(chat.projects.sprintFile));
  api.post('/projects/:id/files', sendTo(chat.projects.addFile));
  api.post('/projects/:id/files/remove', takes({ name: text }, async (c, { name }) => reply(c, await chat.projects.removeFile(id(c), name))));
  // Skills (SECURITY.md § Skills): a project's, and the all-chats ones, which have no project id.
  const scope = (c) => id(c) ?? null, skill = param('name');
  for (const base of ['/projects/:id/skills', '/skills']) {
    api.get(base, call(chat.projects.skills, scope));
    api.post(base, call(chat.projects.addSkill, scope, json));
    api.get(base + '/:name', call(chat.projects.skillText, scope, skill));
    api.post(base + '/:name', call(chat.projects.setSkill, scope, skill, json));
    api.post(base + '/:name/remove', call(chat.projects.removeSkill, scope, skill));
  }
  api.get('/chat/search', call(chat.search, query('q'), (c) => ({ warm: c.req.query('warm') === '1', quick: c.req.query('quick') === '1' }))); // chats by what was said in them
  api.get('/chat/started-in', call(chat.projects.chats.startedIn, query('folder')));
  api.post('/chat/:id/project', sendTo(chat.projects.chats.move));
  api.post('/chat/:id/rename', sendTo(chat.projects.chats.rename));
  api.post('/chat/:id/archive', sendTo(chat.projects.chats.archive));
  api.post('/chat/:id/goal', sendTo(chat.setGoal)); // the goal line's Set again and Clear
  // Opens a chat to questions from other chats in its project.
  api.post('/chat/:id/askable', sendTo(chat.setAskable));
  api.post('/chat/:id/unlink', sendTo(chat.unlink)); // made by a message's links (prompt)
  api.post('/chat/:id/pin', sendTo(chat.setPinned));
  api.post('/chat/:id/repo', sendTo(chat.setRepo)); // the chat's git repository folder
  api.post('/chat/:id/delete', sendTo(chat.projects.chats.delete));
  api.get('/chat/:id/images/:hash', call(chat.image, id, param('hash')));
  api.get('/chat/:id/shots/:cursor/:n', call(chat.shot, id, param('cursor'), param('n')));
  api.post('/projects/:id/github', call(chat.projects.setGithub, id, json, () => async (folder) => githubCheckout(folder, await chat.checkedFolder(folder))));
  api.get('/projects/:id/macros', askFor(macros.list));
  // rev: an edit's, the entry as the form opened it; the rest is the macro.
  api.put('/projects/:id/macros/:mid', async (c) => { const { rev, ...body } = Object(await json(c));
    return reply(c, await macros.save(id(c), c.req.param('mid'), body, rev)); });
  api.delete('/projects/:id/macros/:mid', call(macros.remove, id, param('mid'), query('rev'))); // rev in the query: a DELETE goes without a body
  // trigger: the phone's runs are 'phone' whatever the body says; the desktop sends click or key.
  api.post('/chat/:id/macros/:mid/run', async (c) => {
    const body = await json(c).catch(() => ({}));
    const trigger = c.get('device') ? 'phone' : body?.trigger === 'key' ? 'key' : 'click';
    return reply(c, await macros.run(id(c), c.req.param('mid'), trigger, body?.rev, undefined, undefined, body?.inputs)); // inputs: one per macro input
  });
  const runOf = async (c) => (await soft(c))?.run;
  api.post('/chat/:id/macros/:mid/stop', call(macros.stop, id, param('mid'), runOf));
  api.get('/chat/:id/macro-runs', askFor(macros.runs));
  // The person's own scheduled prompts, and the agent's to pause or remove; then the sidebar's Scheduled jobs, set in no chat.
  const planned = (run, ...parts) => call(async (...given) => {
    const r = await run(...given);
    return { ...r, status: r.status ?? (!r.error ? 200 : /not-found$/.test(r.error) ? 404 : r.error === 'request-refused' ? 400 : 409) };
  }, ...parts);
  const { ownerSchedules, jobs } = mcp;
  api.get('/chat/:id/schedules', planned(ownerSchedules.list, id));
  api.post('/chat/:id/schedules', planned(ownerSchedules.save, id, soft));
  api.delete('/chat/:id/schedules/:sid', planned(ownerSchedules.remove, id, param('sid'), query('by')));
  api.get('/jobs', planned(jobs.list));
  api.post('/jobs', planned(jobs.save, soft));
  api.delete('/jobs/:sid', planned(jobs.remove, param('sid')));
  // The open questions agents put to the user, answered or dismissed here and delivered to the chat that asked.
  const asks = (name, ...parts) => planned((...given) => mcp.ownerAsks?.[name](...given) ?? { status: 503, error: 'asks-unavailable' }, ...parts);
  api.get('/asks', asks('list', (c) => ({ chat: c.req.query('chat'), all: c.req.query('state') === 'all' })));
  api.post('/asks/setting', asks('setOn', async (c) => (await soft(c))?.on, async (c) => (await soft(c))?.warm));
  api.post('/asks/:id/answer', asks('answer', id, soft));
  api.post('/asks/:id/withdraw', asks('withdraw', id, () => 'user'));
  // A chat a usage limit stopped: the Settings switch, and each chat's own row and buttons; no MCP tool.
  const only = (key) => async (c) => { const body = await soft(c); return body && typeof body === 'object' && Object.keys(body).join() === key ? body[key] : undefined; };
  const limits = (ok, act) => (...given) => (!ok(given.at(-1)) ? { error: 'request-refused' } : mcp.limitResume ? act(...given) : { error: 'limit-resume-unavailable' });
  api.get('/limit-resume', planned(limits(() => true, () => ({ on: mcp.limitResume.on() }))));
  api.post('/limit-resume', planned(limits((on) => typeof on === 'boolean', (on) => ({ on: mcp.limitResume.setOn(on) })), only('on')));
  api.get('/chat/:id/limit', planned((chatId) => ({ limit: mcp.limitResume?.view(chatId) ?? null }), id));
  api.post('/chat/:id/limit', planned(limits((action) => ['at-reset', 'now', 'cancel'].includes(action), async (chatId, action) => {
    const done = await mcp.limitResume.act(chatId, action);
    return done.error ? done : { limit: mcp.limitResume.view(chatId) };
  }), id, only('action')));
  // Git actions (SECURITY.md § Git actions): the chat folder's status, commit, push and the rest, and the linked repo's PRs
  // and issues; no MCP tool.
  const number = param('number'), yesIn = (name) => (c) => c.req.query(name) === '1';
  api.get('/chat/:id/git', call(git.status, id, query('folder')));
  api.get('/chat/:id/git/diff', call(git.fileDiff, id, query('file')));
  api.get('/chat/:id/git/worktrees', askFor(git.worktrees));
  api.post('/chat/:id/github/:number/merge', call(git.mergeReference, id, number, soft));
  // Which chat pushed the PR, and the user's Approve, Request changes and Ask (SECURITY.md § Pull request review).
  api.get('/chat/:id/github/:number/review', call(prReview.read, id, number));
  api.post('/chat/:id/github/:number/review', call(prReview.act, id, number, soft));
  // Its review threads and comments, and the user's Reply, Resolve, Comment and 👍 (SECURITY.md § Pull request comments).
  api.get('/chat/:id/github/:number/comments', call(prComments.read, id, number));
  api.post('/chat/:id/github/:number/comments', call(prComments.act, id, number, soft));
  // The Checks tab: its read, one check's log (?job=N, &whole=1 for all of it), and Run again.
  api.get('/chat/:id/github/:number/checks', call((chatId, n, job, whole) => job === undefined ? prChecks.read(chatId, n) : prChecks.log(chatId, n, job, whole), id, number, query('job'), yesIn('whole')));
  api.post('/chat/:id/github/:number/checks', call(prChecks.act, id, number, soft));
  api.get('/chat/:id/github', call(git.pulls, id, yesIn('wide'), yesIn('fresh'), yesIn('refs')));
  api.get('/chat/:id/github/:number', call(git.reference, id, number, yesIn('diff'), yesIn('kept'), yesIn('summary')));
  api.get('/chat/:id/github/:number/artifacts', call(git.artifacts, id, number));
  api.get('/chat/:id/github/:number/artifacts/:artifact/:picture', call(git.artifactPicture, id, number, param('artifact'), param('picture')));
  api.get('/chat/:id/git/pr', askFor(git.pr));
  api.post('/chat/:id/git', call(async (chatId, body) => {
    const r = await git.act(chatId, body);
    if (body?.action === 'open-pr' && r.status === 200 && r.pr && !r.reused) prReview.opened(chatId, r.pr.repo, r.pr.number);
    return r;
  }, id, soft));
  // A terminal attached to the running macro's own session. exec: it ends when that session does or the person detaches, so
  // one per press does not pile up.
  api.post('/chat/:id/macros/:mid/output', async (c) => { const r = macros.output(id(c), c.req.param('mid'), await runOf(c));
    return reply(c, r.status !== 200 ? r : await terminals.create({}, { typed: attachLine(terminals.socket, r.session), run: true, phone: fromPhone(c) })); });
  api.post('/chat/:id/goal-line', call(macros.goalLine, id, async (c) => (await json(c))?.text));
  api.get('/chat/:id/quick-note', askFor(chat.quickNote));
  api.post('/chat/:id/quick-note', sendTo(chat.saveQuickNote));
  api.get('/terminals', async (c) => {
    try { return c.json({ terminals: fileRuns.named(await terminals.list()) }); } catch (error) {
      if (error.message === 'tmux-not-found') return refused(c, 'tmux-not-found', 503);
      if (error.message === 'terminal-unavailable') return c.json({ error: 'terminal-unavailable', reason: error.reason }, 503);
      throw error;
    }
  });
  api.post('/terminals', call(terminals.create, json, (c) => ({ phone: fromPhone(c) })));
  api.post('/terminals/:id/stop', askFor(terminals.stop));
  api.post('/stop-all', async (c) => {
    // Checked after the lifecycle wait for running starts, so a device revoked meanwhile stops nothing.
    // ponytail: a desktop Stop All that joins this one in that window gets its 401 too; pressing it again works.
    const results = await lifecycle.stopAll(() => {
      stillAuthorized();
      // Macros first: the terminals' Stop All ends the tmux server their runs are in. A macro stop that fails is reported.
      const ran = macros.stopAll().catch((error) => 'cleanup-failed: ' + error.message);
      return Promise.all([chat.stopAll(), mission.stopAll(), ran.then(async (m) => [m, await terminals.stopAll()])]).then(([a, b, [m, t]]) => [a, b, t, m]);
    });
    const result = results.some((value) => String(value).startsWith('cleanup-failed')) ? 'cleanup-failed' : 'stopped';
    return c.json({ result, components: { chat: results[0], scripts: results[1], terminals: results[2], macros: results[3] } }, result === 'stopped' ? 200 : 500);
  });

  const app = new Hono();
  app.onError(onError);
  // The P9 MCP server, with a chat's token instead of the desktop cookie, so before the desktop check. A stopped chat's token
  // stops working. A chat's relay reaches it over the desktop socket (agents without HTTP MCP), the rest over the loopback
  // listener below, so no relay process runs per chat.
  const mcpPost = async (c, token, accepted) => {
    const conversation = chat.mcpConversation(token);
    if (!conversation) return refused(c, 'login-required', 401);
    let message;
    try { message = await c.req.json(); } catch { return c.json({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }); }
    const ended = new AbortController();
    // The caller closing its request cancels an approval still waiting. close also follows a sent answer, so only a request
    // closed before its answer was written counts: work the call queued keeps this check, and it must stay true after one.
    c.env.outgoing.once('close', () => { if (!c.env.outgoing.writableFinished) ended.abort(); });
    await reloadSettings(); // an agent's settings.json edit counts at once
    if (!chat.mcpConversation(token)) return refused(c, 'login-required', 401); // the chat stopped while the body came in
    const answer = await mcp.handle(conversation, message, ended.signal);
    return answer ? c.json(answer) : c.body(null, accepted);
  };
  const desktopOnly = (c, next) => (['unix', 'pipe'].includes(transport) ? next() : refused(c, 'login-required', 401));
  app.post('/mcp', hardening, limit, desktopOnly, (c) => mcpPost(c, c.req.header('x-p9-mcp'), 204));
  // A running sprint script's note or queued prompt to its sprint's chats, with its run's token. A body that is not JSON is
  // refused after the token check.
  app.post('/script', hardening, limit, desktopOnly, call(mcp.scriptSay, (c) => c.req.header('x-p9-script'), (c) => c.req.json().catch(() => null)));
  app.use('*', async (c, next) => {
    const status = authorize(Object.fromEntries(c.req.raw.headers), c.req.method, transport, credentials);
    if (status) return refused(c, status === 401 ? 'login-required' : 'request-refused', status);
    await next();
  });
  app.use('*', hardening, limit);
  // Before operations(), so a raw single-use pass or a machine's ssh password is never written to p9.db.
  app.post('/machines/links/:id/pass', call(links.requestPassFor, id, () => ({ kind: 'desktop' })));
  app.post('/machines/links/ssh', send((body) => server.linkOverSsh.start(body)));
  app.post('/machines/links/ssh/cancel', (c) => reply(c, server.linkOverSsh.cancel()));
  app.get('/machines/links/ssh', (c) => reply(c, server.linkOverSsh.state()));
  app.use('*', operations(ledger, 'desktop'));
  // This machine's private https address. The desktop socket only: turning it off from a phone would cut that phone off with
  // no way back.
  app.get('/machines/address', async (c) => c.json(await server.phoneAddress.state()));
  app.post('/machines/address', async (c) => {
    const { on } = await json(c) ?? {};
    return flag(on) ? reply(c, await server.phoneAddress[on ? 'on' : 'off']()) : refused(c);
  });
  // The machines on the tailnet, for the list Link starts from; the shared route below gives a phone the name alone.
  app.get('/machines/tailnet', async (c) => c.json(await tailnet({ hosts: await sshHosts() })));
  const offset = (c) => Number(c.req.query('offset'));
  // Send files over the tunnel (xfer.mjs): desktop main copies a folder between two daemons.
  app.post('/xfer/manifest', send(xfer.manifest));
  app.get('/xfer/file', call(xfer.file, query('path'), offset, query('root')));
  app.post('/xfer/:id/part', sendTo(xfer.part));
  app.post('/xfer/:id/commit', sendTo(xfer.commit));
  app.post('/xfer/:id/abort', askFor(xfer.abort));
  // The server updates itself on connect (update.mjs); the phone starts the same update through remoteApp /update below.
  app.post('/update/:id/part', sendTo(update.part));
  app.post('/update/:id/commit', sendTo(update.commit));
  app.post('/update/fetch', send(update.fetch));
  app.get('/update/status', call(update.status));
  // p9 doctor's check for a newer release; doctor then updates through /update/fetch.
  app.get('/update/latest', call(update.check));
  // Dev Focus's Open Folder outside the workspace: main sends it after the native picker and confirm. check: true only answers
  // where the path really is, for Server mode's Open Folder to ask the user after: a link inside the workspace that points
  // outside is outside.
  app.post('/dev/root', async (c) => {
    const input = await json(c);
    if (!fits(input, { check: yes, path: absolute })) return chooseRoot(c, input, (root) => { devRoot = root; });
    let root; try { root = await realpath(input.path); } catch { return refused(c, 'root-not-found', 404); }
    const real = await realpath(workspace);
    if (inside(real, root)) return (await stat(root)).isDirectory() ? c.json({ root, workspace: real, inside: true }) : refused(c, 'root-refused', 403);
    const target = await devCheck(root);
    return target.error ? reply(c, target) : c.json({ root: target.root, workspace: real, inside: false });
  });
  // Server mode's Dev Focus: the server's own editor, on editor.sock in the state folder; the tunnel's second forward carries
  // it. A failure names the cause, and whether Install can fix it.
  if (editor) {
    app.post('/dev/editor', takes({}, async (c) => {
      try { const { token, commit, data } = await editor.start(); return c.json({ token, commit, data }); }
      catch (error) {
        return c.json({ error: editorProblem(error), message: String(error.message).slice(0, 300), download: Boolean(editorDownload()),
          place: process.env.P9_EDITOR_HOST ?? path.join(EDITOR_DIR, 'codium-server') }, 503);
      }
    }));
    // The same pinned, checked download as the desktop's Install button, run here on the server.
    app.post('/dev/editor/install', takes({}, async (c) => {
      try { await editor.install(); return c.json({ ok: true }); }
      catch (error) { return refused(c, wordOf(error), error.message === 'editor-running' ? 409 : 502); }
    }));
    // The dev view's writes into the editor's own data folder: checked where the folder is.
    app.post('/dev/editor/writable', takes({ path: text, kind: oneOf('write', 'name') }, async (c, input) => c.json({ ok: await editor.writable(input.path, input.kind) })));
  }
  // The wizard keeps no progress: each call reads the disk again. Credential files are stat'ed, never opened.
  const present = (file) => (file ? stat(file).then((s) => s.isFile(), () => false) : false);
  const settingsOnDisk = async () => {
    let text;
    if (!settingsFile) return {};
    try { text = await readAsset(settingsFile, 'utf8'); } catch (error) { if (error.code === 'ENOENT') return {}; throw error; }
    try { return { text, parsed: parseSettings(text) }; } catch (error) { return { text, error: wordOf(error) }; }
  };
  // The old file is kept as settings.json.bak; the new one lands by rename, never half written.
  const replaceSettings = async (old, next) => {
    if (old !== undefined) await writeFile(settingsFile + '.bak', old, { mode: 0o600 });
    const file = await open(settingsFile + '.tmp', 'w', 0o600);
    try { await file.writeFile(JSON.stringify(next, null, 2) + '\n'); await file.sync(); } finally { await file.close(); }
    await rename(settingsFile + '.tmp', settingsFile);
    await reloadSettings();
  };
  const isFolder = (relative) => stat(path.join(workspace, relative)).then((s) => s.isDirectory(), () => false);
  // "Use what's here": what the wizard can point at in a folder that already has things in it, instead of making its own: a
  // workspace-hub checkout, an AGENTS.md, a needs-you or waiting folder. Links are never followed; three folders deep.
  const SKIP = new Set(WALK_SKIP);
  // The folder names a workspace keeps what is waiting on its owner in.
  const WAITING_NAMES = new Set(['needs-you', '_needs-you', 'waiting', '_waiting', '_tyler']);
  const byDepth = (a, b) => a.split('/').length - b.split('/').length;
  const existing = async () => {
    const found = {};
    let hubFolder;
    const agents = [], registries = [], waits = [];
    const walk = async (relative, depth) => {
      for (const entry of await readdir(path.join(workspace, relative), { withFileTypes: true }).catch(() => [])) {
        const child = path.posix.join(relative, entry.name);
        if (entry.isFile() && entry.name === 'AGENTS.md') agents.push(child);
        if (entry.isFile() && entry.name === 'registry.json') registries.push(child);
        if (entry.isDirectory() && WAITING_NAMES.has(entry.name)) waits.push(child);
        if (!entry.isDirectory() || entry.name.startsWith('.') || SKIP.has(entry.name)) continue;
        if (entry.name === 'workspace-hub' && !hubFolder && await present(path.join(workspace, child, 'registry.json'))) hubFolder = child;
        else if (depth < 3) await walk(child, depth + 1);
      }
    };
    await walk('', 1);
    if (hubFolder) {
      found.registry = hubFolder + '/registry.json';
      // Registry commands written relative to the folder above the workspace only resolve with scripts_root set there.
      const text = stripBom(await readAsset(path.join(workspace, found.registry), 'utf8').catch(() => ''));
      const base = path.basename(workspace) + '/', above = path.dirname(workspace);
      let records = [];
      try { const reg = JSON.parse(text); records = [...(reg.scripts ?? []), ...(reg.apps ?? [])]; } catch {}
      // An ssh record's paths name the other machine, and a path that is not there above the workspace proves nothing.
      const local = records.filter((r) => Array.isArray(r?.cmd) && !/^ssh(\.exe)?$/i.test(path.basename(String(r.cmd[0]))));
      const candidates = local.flatMap((r) => [r.cwd, ...r.cmd]).filter((v) => typeof v === 'string' && v.startsWith(base) && !v.includes('..'));
      let proven = false;
      for (const v of candidates.slice(0, 50)) if (await stat(path.join(above, v)).then(() => true, () => false)) { proven = true; break; }
      if (path.basename(workspace) && proven) found.scripts_root = above;
    } else if (await present(path.join(workspace, STARTER_SETTINGS.registry))) found.registry = STARTER_SETTINGS.registry;
    else {
      // The shallowest registry.json that holds buttons, apps or pages.
      for (const file of registries.sort(byDepth)) {
        const reg = await readAsset(path.join(workspace, file), 'utf8').then((text) => JSON.parse(stripBom(text))).catch(() => null);
        if (reg && typeof reg === 'object' && ['scripts', 'apps', 'pages'].some((key) => Array.isArray(reg[key]))) { found.registry = file; break; }
      }
    }
    // An AGENTS.md with the line Mission parses (**Main project: ...** (`path`)), else the shallowest one.
    const mainLine = async (file) => /\*\*Main project: [^*]+\*\* \(`[^`]+`/.test(await readAsset(path.join(workspace, file), 'utf8').catch(() => ''));
    for (const file of agents.sort(byDepth)) if (!found.primary && await mainLine(file)) found.primary = file;
    if (!found.primary && agents.length) found.primary = agents[0];
    for (const folder of ['needs-you', 'waiting']) if (!found.waiting && await isFolder(folder)) found.waiting = folder;
    if (!found.waiting && waits.length) found.waiting = waits.sort(byDepth)[0];
    // Else a folder whose own AGENTS.md first heading says it holds what is waiting on the owner.
    for (const file of agents.filter((name) => name !== 'AGENTS.md')) {
      if (found.waiting) break;
      const text = await readAsset(path.join(workspace, file), 'utf8').catch(() => '');
      if (/waiting on/i.test(text.split('\n').find((line) => /^#+\s/.test(line)) ?? '')) found.waiting = path.posix.dirname(file);
    }
    return Object.fromEntries(Object.entries(found).filter(([, value]) => value));
  };
  // What a starter run with these paths makes: each of the three that is missing, and _ideas/ only in an empty workspace.
  const WIZARD_KEYS = ['primary', 'registry', 'waiting', 'scripts_root'];
  const planFor = async (paths, empty) => [
    ...(paths.primary === undefined || await present(path.join(workspace, paths.primary)) ? [] : [paths.primary]),
    ...(paths.registry === undefined || await present(path.join(workspace, paths.registry)) ? [] : [paths.registry]),
    ...(paths.waiting === undefined || await isFolder(paths.waiting) ? [] : [paths.waiting + '/AGENTS.md']),
    ...(empty && !(await isFolder('_ideas')) ? ['_ideas/'] : [])];
  // The names setup-routes.mjs shares with this function. Those that change while P9 runs, or are made below, are read live.
  const { signedIn } = setupRoutes({ STARTER_AGENTS, STARTER_SETTINGS, STARTER_WAITING, WIZARD_KEYS, allowed, api, app, autoArchive, chat, deleteArchived, drafts,
    existing, greeting, idleStop, inTurn, instance, lastRuns, lifecycle, loose, mcp, memoryRoom, planFor, prefs, present, recovery, reloadSettings, replaceSettings,
    settingsFile, settingsOnDisk, telemetryTab, terminals, workspace,
    get mission() { return mission; }, set mission(v) { mission = v; }, get remote() { return remote; }, get server() { return server; },
    get settings() { return settings; }, set settings(v) { settings = v; }, get settingsInvalid() { return settingsInvalid; }, set settingsInvalid(v) { settingsInvalid = v; } });
  // A settings.json change from the daemon itself. change(parsed, text) returns the next settings, or an { error } that writes nothing.
  const changeSettings = (change) => inTurn(async () => {
    await reloadSettings();
    const disk = await settingsOnDisk();
    if (disk.error || !disk.parsed) return { error: 'settings-invalid', ...(disk.error ? { detail: disk.error } : {}) };
    const next = change(disk.parsed, disk.text);
    if (next.error) return next;
    let parsed;
    try { parsed = parseSettings(JSON.stringify(next)); } catch (error) { return { error: 'settings-refused', detail: error.detail ?? error.message }; }
    stillAuthorized(); // a caller gone meanwhile (a revoked phone, a dropped MCP call) writes nothing
    await replaceSettings(disk.text, parsed);
    return { settings: parsed };
  });
  // rev names the last change, new at each write and each daemon start. A write that sends one changes nothing unless it is
  // still that one, so Settings' put-back never undoes a newer change from another device.
  let protectRev = randomUUID();
  api.get('/file-protection', (c) => c.json({ on: protection(), rev: protectRev }));
  api.post('/file-protection', takes({ on: flag, rev: maybe(text) }, (c, { on, rev }) => {
    if (rev === undefined || rev === protectRev) {
      prefs.set('file-protection', on ? 'on' : 'off');
      setProtection(on); protectRev = randomUUID();
    }
    return c.json({ on: protection(), rev: protectRev });
  }));
  // Bento's board: the user's own layout, saved into the space it was drawn from. File protection refuses it until the user
  // confirms on Bento; the agent lock does not, since the drag is the user's own. base: the board it started from.
  // A board at every limit and its base are about 4.5 MB of JSON.
  // ponytail: sized for ASCII tile keys; a board of long non-ASCII keys at every limit can still be over it.
  const boardLimit = sizeLimit(12 * 1024 * 1024, 'too-large'), sent = (value) => value !== undefined;
  api.post('/mission/board', boardLimit, needsSettings, takes({ board: sent, space: sent, base: () => true, confirm: maybe(flag), file: maybe(orNull(text)) }, async (c, body) => {
    const { error, ...result } = await mcp.saveBoard(body.space, body.board, body.base, body.confirm, body.file);
    return c.json(error ? { error, ...result } : result, !error ? 200 : error === 'registry-read-only' ? 403 : ['space-changed', 'hash-conflict', 'board-changed'].includes(error) ? 409 : ['save-failed', 'file-missing'].includes(error) ? 500 : 400);
  }));
  // Send to server (move.mjs): a chat moves to another P9, its pieces carried by the desktop over ssh or by a signed-in page
  // between two linked machines.
  const optional = async (c) => (c.req.header('content-type') ? await json(c) ?? {} : {});
  api.get('/chat/:id/move', call(chat.moveState, id, query('carry')));
  api.post('/chat/:id/send-away', call(chat.sendAway, id, optional));
  api.get('/chat/:id/move-part', call(chat.part, id, query('kind'), (c) => Number(c.req.query('offset')), query('move'), (c) => c.req.query('size') === undefined ? undefined : Number(c.req.query('size'))));
  api.post('/chat/:id/moved', call(chat.moved, id, json, (c) => !!c.get('device')));
  api.post('/chat-import/:id/part', sendTo(chat.take));
  api.post('/chat-import/:id/cancel', call(chat.cancelUpload, id, optional));
  api.post('/chat-import/:id', sendTo(chat.land));
  // Devices and linked machines. A linked machine's window (link:<id>) reads them and changes nothing: what it approved would
  // outlive its own unlinking.
  const actor = (c) => c.get('device') ?? 'desktop';
  const ownDevice = (c, next) => (c.req.method !== 'GET' && c.get('device')?.startsWith('link:') ? refused(c, 'device-required', 403) : next());
  api.use('/devices/*', ownDevice, (c, next) => (auth ? next() : refused(c, 'remote-disabled', 404)));
  api.use('/machines/links/*', ownDevice);
  // self: the caller's own device. A linked machine's window gets no audit and no enrollment ids: whoever has an approved id
  // can finish that enrollment.
  api.get('/devices', (c) => {
    const { audit, ...list } = auth.list(), self = c.get('device');
    if (self?.startsWith('link:')) return c.json({ ...list, enrollments: list.enrollments.map(({ id, ...asking }) => asking), self });
    return c.json({ ...list, audit, ...(self && { self }) });
  });
  // auth changes with the phone listener, so each call finds it then.
  const onAuth = (name, ...parts) => call((...given) => auth[name](...given), ...parts);
  for (const act of ['approve', 'refuse']) api.post('/devices/enrollments/:id/' + act, onAuth(act, id, actor));
  api.post('/devices/reset', onAuth('reset', actor));
  for (const act of ['lock', 'revoke']) api.post('/devices/:id/' + act, onAuth(act, id, actor));
  // claimHash is for the check link-over-ssh.mjs makes through the desktop socket; no other caller gets it.
  api.get('/machines/links', (c) => {
    const all = links.list(), device = c.get('device');
    if (!device) return c.json(all);
    // A linked machine's window can neither finish nor cancel a request made here, so it hears of none.
    return c.json({ ...all, requests: all.requests.map(({ claimHash, ...request }) => request), outbound: device.startsWith('link:') ? [] : all.outbound, self: device });
  });
  api.get('/machines/tailnet', async (c) => c.json({ suffix: (await tailnet()).suffix }));
  api.post('/machines/links/request', async (c) => {
    const { claimHash, ...asked } = await links.askToLink((await json(c))?.origin, actor(c));
    return reply(c, asked);
  });
  api.post('/machines/links/complete', call(links.finishRequest, async (c) => (await json(c))?.requestId, actor));
  api.post('/machines/links/requests/:id/approve', call(links.approveRequest, id, actor));
  api.post('/machines/links/requests/:id/cancel', call(links.cancelRequest, id));
  api.post('/machines/links/requests/:id/refuse', call(links.refuseRequest, id, actor));
  api.post('/machines/links/:id/unlink', call(links.removeLink, id, actor));
  api.post('/machines/links/sync', async (c) => { await links.broadcastSync(); return c.json({ ok: true }); });
  app.route('/', api);

  const wss = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 });
  const attachTerminal = (request, socket, head, route) => {
    const match = TERMINAL_SOCKET.exec(route);
    if (!match) return refuse(socket, 404);
    wss.handleUpgrade(request, socket, head, (ws) => {
      // First: ws reports a protocol error as an 'error' event, and an unheard one would end the daemon. attach's close handler
      // stops its tmux client.
      ws.on('error', () => ws.terminate());
      terminals.attach(match[1], ws, socket).catch(() => (ws.readyState === ws.OPEN ? ws.close(1011, 'terminal-failed') : ws.terminate()));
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
  // A connection over the cap is closed with no answer: the client sees only a dropped request, so the log says it.
  const capped = (made, name) => {
    made.maxConnections = 32;
    made.on('drop', () => console.error(JSON.stringify({ event: 'P9_CONNECTION_DROPPED', server: name, max: made.maxConnections })));
  };
  capped(server, 'local');
  Object.assign(server, { chat, mission, terminals, lifecycle, macros });
  // An upgraded socket is outside closeAllConnections, so an open terminal window would hold server.close until the forced
  // exit. Its tmux session keeps running; the window reattaches to the next daemon.
  server.closeTerminals = () => { for (const ws of wss.clients) ws.terminate(); };
  if (history) server.on('close', () => history.close());
  server.closeAccountUsage = () => accountUsage.close();
  server.on('close', () => { void accountUsage.close(); });
  server.on('close', github.stop);
  // Saving one of these settings runs its check too. Unused chats: a minute after the start, then hourly. Archived chats past
  // their days: five minutes after the start, then daily. Idle chats: every 5 minutes. The keep-warm message to a long chat
  // waiting on an Ask: each minute. Chats a usage limit stopped, whose usage has reset: every 30 seconds. Deleted items: at
  // the start, then every 15 minutes.
  const archiveTimers = [setTimeout(quietly(autoArchive), 60_000), setInterval(quietly(autoArchive), 3600_000),
    setTimeout(deleteArchived, 300_000), setInterval(deleteArchived, 24 * 3600_000), setInterval(quietly(() => idleStop()), P9_IDLE_CHECK_MS),
    setInterval(() => { mcp.ownerAsks?.warm.tick(subagentAtWork).catch(() => { /* the next check tries again */ }); }, P9_KEEP_WARM_MS),
    setInterval(() => { mcp.limitResume?.tick().catch(() => { /* the next check tries again */ }); }, P9_LIMIT_CHECK_MS)];
  if (recovery) { void pruneDeleted(recovery); archiveTimers.push(setInterval(() => void pruneDeleted(recovery), 15 * 60_000)); }
  // The device lists both ways, so a revoke made while a machine was off still arrives. A change here also pushes at once.
  const linkSync = () => { void links?.broadcastSync().catch(() => { /* the next round tries again */ }); };
  archiveTimers.push(setTimeout(linkSync, Math.min(10_000, P9_LINK_SYNC_MS)), setInterval(linkSync, P9_LINK_SYNC_MS));
  archiveTimers.forEach((timer) => timer.unref());
  server.on('close', () => { archiveTimers.forEach(clearTimeout); memory.close(); });
  // The phone listener, bound on 127.0.0.1 by main.mjs or address.mjs. It opens and closes while the daemon runs: the routes
  // above read remote and auth when a request comes in, so nothing restarts.
  const openRemote = (options) => {
    if (server.remote) throw new Error('remote-already-open');
    remote = options;
    auth = makeAuth();
    links.bind({ remote, auth });
    return (server.remote = remoteListener(remote, auth));
  };
  // Every connection on it ends at once, a terminal's upgraded socket too. The devices and their sessions stay in the ledger.
  server.closeRemote = () => {
    const closing = server.remote;
    if (!closing) return;
    remote = auth = server.remote = null;
    links.bind({ remote, auth });
    closing.cut();
  };
  server.phoneAddress = createAddress({ db: ledger.db, flags: remote ?? null, open: openRemote, close: server.closeRemote, changed: linkSync, idles: () => server.stopsUnused === true });
  if (remote) openRemote(remote);
  server.linkOverSsh = createLinkOverSsh({ links, machine, address: server.phoneAddress, root: updateRoot, version: VERSION });
  server.on('close', () => server.linkOverSsh.close());
  server.linksWaiting = () => links.waiting();
  // The MCP listener on 127.0.0.1: /mcp only, a chat's token only. A request with an Origin is a web page, never an agent, so a
  // browser cannot probe it. P9 never opens a stream to the agent, so GET is 405.
  const mcpApp = new Hono();
  mcpApp.onError(onError);
  mcpApp.use('*', hardening, async (c, next) => (c.req.header('origin') !== undefined ? refused(c, 'forbidden', 403) : next()));
  // The token before the body: a caller without one never gets the body read or held.
  mcpApp.post('/mcp', (c, next) => (chat.mcpConversation(c.req.header('x-p9-mcp')) ? next() : refused(c, 'login-required', 401)), limit,
    (c) => mcpPost(c, c.req.header('x-p9-mcp'), 202));
  mcpApp.all('/mcp', (c) => c.body(null, 405, { allow: 'POST' }));
  mcpApp.all('*', (c) => refused(c, 'not-found', 404));
  server.mcp = createServer(options, getRequestListener(mcpApp.fetch));
  server.editor = editor;
  if (preview) server.on('close', () => preview.close());
  return server;

  // Its own remote and auth: a request still being answered when the address closes keeps the ones it came in on.
  function remoteListener(remote, auth) {
    const phoneErrors = createPhoneErrors();
    // Every open socket of each device: revoke, lock, reset and a new login of that device destroy them at once, so nothing
    // keeps working on an old session.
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
    const COMPRESSIBLE = /^(?:application\/(?:json|manifest\+json)|text\/(?:html|javascript|css)|image\/svg\+xml)/;
    remoteApp.use('*', compress(1024, (res) => res.status === 200 && COMPRESSIBLE.test(res.headers.get('content-type') ?? ''), (route) => route.startsWith('/_astro/')));
    const LINK_COMPLETE_RE = /^\/machines\/link\/([^/]+)\/complete$/;
    const LINK_DAEMON_PATHS = new Set(['/machines/link', '/machines/sync', '/machines/pass', '/machines/unlink']);
    const isLinkDaemonPath = (p) => LINK_DAEMON_PATHS.has(p) || LINK_COMPLETE_RE.test(p);
    const setCors = (c, origin) => {
      c.header('Access-Control-Allow-Origin', origin);
      c.header('Access-Control-Allow-Credentials', 'true');
      c.header('Vary', 'Origin', { append: true });
    };
    // Daemon-to-daemon link routes: any Origin header is refused, and a peer's token is checked before its JSON is read.
    const linkDaemonApp = new Hono();
    linkDaemonApp.onError(onError);
    linkDaemonApp.use('*', hardening, async (c, next) => {
      if (c.req.header('host') !== remote.host || c.req.header('origin') !== undefined) return refused(c, undefined, 403);
      if (c.req.method !== 'POST') return refused(c, undefined, 405);
      await next();
    });
    const requirePeer = async (c, next) => {
      const peer = links.authenticatePeer(c.req.header('authorization'));
      if (!peer) return refused(c, 'unauthorized', 401);
      c.set('peer', peer);
      await next();
    };
    linkDaemonApp.post('/machines/link', linkLimit, send(links.receiveRequest));
    linkDaemonApp.post('/machines/link/:id/complete', linkLimit, async (c) => {
      let id;
      try { id = decodeURIComponent(c.req.param('id')); } catch { return refused(c); }
      return reply(c, links.completeRequest(id, await json(c)));
    });
    const peer = (c) => c.get('peer');
    linkDaemonApp.post('/machines/sync', requirePeer, linkLimit, call(links.receiveSync, peer, json));
    linkDaemonApp.post('/machines/pass', requirePeer, linkLimit, call(links.receivePass, peer, json));
    linkDaemonApp.post('/machines/unlink', requirePeer, linkLimit, call(links.receiveUnlink, peer));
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
      // A page opened with no session goes to the login page; fetches and sockets keep the JSON 401.
      // ponytail: keyed on Sec-Fetch-Mode (Safari 16.4+, every current Chromium).
      if (result.status === 401 && c.req.method === 'GET' && headers['sec-fetch-mode'] === 'navigate') return c.redirect('/login');
      if (result.status) {
        if (linkedOrigin) setCors(c, headers.origin);
        return refused(c, { 401: 'login-required', 423: 'locked' }[result.status], result.status);
      }
      // A keep-alive socket belongs to the devices with a request still running on it plus this request's: a login on it must
      // not be cut by its own rotation, nor one device's revoke cut another's request, nor a pipelined request untrack a poll.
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
      // Handlers call stillAuthorized() before a side effect that follows an await; this is the check they run. Counted until
      // the response has gone out: queued bytes stay cuttable.
      c.env.outgoing.once('close', () => running.set(device, running.get(device) - 1));
      await authority.run(() => auth.session(token, false).status === 0, next);
      if (linkedOrigin) setCors(c, headers.origin);
      // So the browser keeps a renewed session as long as the daemon does.
      if (result.renewed) c.header('Set-Cookie', cookie(token, result.expires - Date.now()), { append: true });
    });
    remoteApp.use('*', hardening, limit);
    remoteApp.use('*', async (c, next) => {
      await next();
      // img-src data: an agent's images and attachment chips. frame-src: the artifact frame, which has its own sandboxed policy
      // and may sit only in this origin's pages. connect-src: this origin and each active linked machine's.
      const connectSrc = ["'self'", ...links.activeOrigins()].join(' ');
      c.header('Content-Security-Policy', c.req.path === '/frame/' ? FRAME_CSP + "; frame-ancestors 'self'"
        : `default-src 'none'; script-src 'self'; connect-src ${connectSrc}; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; manifest-src 'self'; worker-src 'self'; frame-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'`);
      c.header('Referrer-Policy', 'no-referrer');
    });
    const login = (c, { status, token, csrf, expires, created, ...result }) => {
      if (token) c.header('Set-Cookie', cookie(token, expires ? Math.max(0, expires - Date.now()) : SESSION_MS));
      return c.json(csrf ? { ...result, csrf } : result, status);
    };
    remoteApp.get('/login', (c) => c.html(loginPage));
    remoteApp.get('/login.js', (c) => c.body(loginScript, 200, { 'content-type': 'text/javascript; charset=utf-8' }));
    remoteApp.post('/auth/enroll', send(auth.request));
    remoteApp.post('/auth/enroll/:id/options', askFor(auth.enrollOptions));
    remoteApp.post('/auth/enroll/:id/verify', async (c) => login(c, await auth.enrollVerify(c.req.param('id'), await json(c))));
    remoteApp.post('/auth/login/options', async (c) => reply(c, await auth.loginOptions(c.req.header('content-type') === 'application/json' ? await json(c) : {})));
    remoteApp.post('/auth/login/verify', async (c) => login(c, await auth.loginVerify(await json(c))));
    remoteApp.post('/auth/pass', async (c) => login(c, auth.redeemPass((await json(c))?.pass)));
    // The body can take a while to arrive: re-check the session once it has, before any handler acts on it.
    remoteApp.use('*', async (c, next) => {
      if (!['GET', 'HEAD'].includes(c.req.method)) { await c.req.text(); stillAuthorized(); }
      await next();
    });
    // Before the operations ledger, so a raw pass is never stored.
    const passHits = new Map();
    const PASS_FOR_WINDOW = 5 * 60 * 1000, PASS_FOR_MAX = 20;
    remoteApp.get('/machines/peers', (c) => c.json({ peers: links.listPeers() }));
    remoteApp.post('/machines/pass-for', async (c) => {
      const device = c.get('device');
      if (typeof device !== 'string' || device.startsWith('link:')) return refused(c, 'device-required', 403);
      const nowMs = Date.now();
      const list = (passHits.get(device) ?? []).filter((t) => t >= nowMs - PASS_FOR_WINDOW);
      if (list.length >= PASS_FOR_MAX) { passHits.set(device, list); return refused(c, 'rate-limited', 429); }
      list.push(nowMs);
      passHits.set(device, list);
      const body = await json(c);
      const result = await links.requestPassFor(body?.machineId, { kind: 'device', deviceId: device, sessionCreated: c.get('sessionCreated') });
      stillAuthorized();
      return reply(c, result);
    });
    // The phone's own errors, one log line each. Before the operations ledger: a report takes no ledger row and spends none of
    // the device's quota (it has its own).
    remoteApp.post('/phone-error', async (c) => {
      const result = phoneErrors(c.get('device'), await c.req.text());
      return result.status === 204 ? c.body(null, 204) : c.json(result.body, result.status);
    });
    // Bound to the device, so one can never replay or read another's stored reply.
    remoteApp.use('*', operations(ledger, (c) => 'device:' + c.get('device')));
    // What became of one of this device's own operations, for a retry that cannot rebuild its body (a file it carried is gone
    // from the phone).
    remoteApp.get('/operation/:id', (c) => {
      const row = ledger.operation(c.req.param('id'));
      if (!row || row.login !== 'device:' + c.get('device')) return c.json({ state: 'unknown' }, 404);
      return c.json(row.state === 'done' ? { state: 'done', status: row.status, body: row.body } : { state: row.state });
    });
    // /phone: the old page's address, kept by home-screen apps and bookmarks.
    for (const route of ['/', '/phone', '/phone/', '/next']) remoteApp.get(route, (c) => c.redirect('/next/'));
    // The desktop's build, marked so its chats talk to this listener over HTTP. p9-host: the Workspace card's machine line.
    remoteApp.get('/next/', async (c) => c.html((await readAsset(path.join(webRoot, 'next', 'index.html'), 'utf8'))
      .replace('<head>', () => '<head><meta name="p9-remote" content="1"><meta name="p9-host" content="' + os.hostname().replace(/[^\w.-]/g, '') + '">')));
    const asset = async (c, file, headers) => c.body(await readAsset(path.join(webRoot, file)), 200, { 'content-type': types[path.extname(file)] ?? 'application/octet-stream', ...headers });
    for (const file of ['manifest.webmanifest', 'p9-mark.png', 'p9-icon.png', 'p9-touch-icon.png']) remoteApp.get('/' + file, (c) => asset(c, file));
    remoteApp.get('/sw.js', (c) => asset(c, 'sw.js', { 'service-worker-allowed': '/' }));
    // The artifact frame's page, and the runtimes the phone page fetches and hands to it (Mermaid, React, TypeScript).
    remoteApp.get('/frame/', async (c) => c.html(await readAsset(path.join(webRoot, 'frame', 'index.html'), 'utf8')));
    remoteApp.get('/frame/:file', async (c) => {
      const file = c.req.param('file');
      return /^[a-z0-9-]+\.js$/.test(file) ? asset(c, 'frame/' + file) : refused(c);
    });
    remoteApp.get('/_astro/:file', async (c) => {
      const file = c.req.param('file');
      // Build files are named by their content, so the phone keeps them.
      return /^[a-zA-Z0-9_.-]+$/.test(file) ? asset(c, '_astro/' + file, { 'cache-control': 'private, max-age=31536000, immutable' }) : refused(c);
    });
    // A phone that locks or removes itself is answered on its own socket, so that one is spared.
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
    // The UI build runs in the checkout this daemon serves the phone from, and the page's files are read per request, so the
    // next load gets the new build. Chats keep running and nothing restarts.
    const noBody = async (c, next) => (['', '{}'].includes((await c.req.text()).trim()) ? next() : refused(c));
    remoteApp.get('/rebuild', (c) => c.json({ available: buildable(), running: !!building }));
    remoteApp.post('/rebuild', noBody, async (c) => {
      if (!buildable()) return refused(c, 'rebuild-unsupported', 403);
      if (building || update.brief()) return refused(c, building ? 'rebuild-running' : 'update-running', 409);
      building = rebuild(c.get('device')).finally(() => { building = null; });
      return reply(c, await building);
    });
    // The desktop's server update, started from the phone, which names no version: this daemon takes the newest release for
    // its own kind, newer only. The answer carries no build log or file paths.
    remoteApp.get('/update', call(update.check));
    remoteApp.post('/update', noBody, async (c) => {
      if (building) return refused(c, 'rebuild-running', 409);
      const answer = await update.latest();
      console.error(JSON.stringify({ event: 'P9_UPDATE_FROM_PHONE', device: c.get('device'), status: answer.status, ...(answer.error ? { error: answer.error } : {}) }));
      return reply(c, answer);
    });
    // The wizard's own login. The phone has no main, so the daemon checks the URL and the code itself; POST answers carry
    // neither, since the operations ledger keeps them.
    remoteApp.get('/phone/sign-in', async (c) => {
      const state = chat.login.state(), on = await signedIn();
      return c.json(Object.fromEntries(Object.keys(SIGN_IN_ORIGINS).map((agent) => { const l = state[agent]; return [agent, { signedIn: on[agent],
        running: l.running, url: typeof l.url === 'string' ? signInUrl(agent, l.url) : null, code: SIGN_IN_KIND[agent] === 'device-code' && DEVICE_CODE.test(l.code ?? '') ? l.code : null,
        unsupported: l.unsupported, exit: l.exit }]; }).concat(
        // An agent that signs in only in its own program is a line that says how, with no sign-in to start.
        CATALOG.filter((a) => SIGN_IN_KIND[a.id] === 'external').map((a) => [a.id, { signedIn: on[a.id] === true, external: true, name: a.short, how: a.account }]))));
    });
    remoteApp.post('/phone/sign-in', send(chat.login.start));
    remoteApp.post('/phone/sign-in/code', send(chat.login.code));
    remoteApp.post('/phone/sign-in/stop', send(chat.login.stop));
    remoteApp.route('/', api);
    const remoteServer = createServer(options, timed(getRequestListener(remoteApp.fetch), 'phone'));
    remoteServer.on('upgrade', (request, socket, head) => {
      const route = upgradeRoute(request.url);
      if (!route) return refuse(socket, 400);
      const result = isPublic(route) ? { status: 404 } : authorizeRemote(request.headers, request.method, route, auth, remote);
      if (result.status) return refuse(socket, result.status);
      track(result.device, socket);
      // An open terminal ends with its session.
      const expiry = setTimeout(() => socket.destroy(), Math.max(0, result.expires - Date.now()));
      expiry.unref();
      socket.once('close', () => clearTimeout(expiry));
      attachTerminal(request, socket, head, route);
    });
    capped(remoteServer, 'remote');
    const sockets = new Set();
    remoteServer.on('connection', (socket) => { sockets.add(socket); socket.once('close', () => sockets.delete(socket)); });
    remoteServer.cut = () => { remoteServer.close(); for (const socket of sockets) socket.destroy(); };
    return remoteServer;
  }
}
