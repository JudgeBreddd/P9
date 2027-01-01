// The server updates itself on connect (item 14, spec tunnel-file-transfer.md, threat model row 62). A laptop with a newer
// P9 pushes its source here in pieces (pieces.mjs), or a packaged app names its version and this daemon downloads that
// release's source archive; either way it is unpacked and built beside the running checkout (<root>.new-<id>), never in it.
// When no chat is mid-turn, new starts are held and scripts/update-swap.mjs, started outside this service by systemd-run,
// swaps the folders, restarts the service and puts the old checkout back if the new one does not answer with its version.
// The phone and p9 doctor start the same update with no laptop: this daemon picks the newest GitHub release itself
// (latest below) and downloads it as for a packaged app. Never an older or equal version: the check is here, not only on the laptop.
import { execFile, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createWriteStream, existsSync } from 'node:fs';
import { mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { appendPiece, checkStaged, validPiece } from './pieces.mjs';
import { unitOf } from './windows.mjs';
import { childEnv, INSTALL_NAMES, TOOL_NAMES } from './child-env.mjs';

const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/, HASH = /^[0-9a-f]{64}$/, COMMIT = /^[0-9a-f]{40}$/;
const VERSION = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/;
// A P9 source archive is a few MiB; this only stops a runaway upload or download.
export const MAX_ARCHIVE = 256 * 1024 * 1024;
export const BUILD_MS = 20 * 60_000;
const TURN_POLL_MS = 2000, LOG_TAIL = 4000;
// ponytail: a turn that has not ended in 2 h fails the update (turn-never-ended) and the server runs on; 5 min for the new
// version to answer /health once its service is active (a slow machine's first start builds caches).
export const TURN_LIMIT_MS = 2 * 60 * 60_000;
const START_WAIT_MS = 5 * 60_000;
export const ARCHIVE = 'https://github.com/JudgeBreddd/P9/archive/refs/tags/';
// The published releases, no token (60 asks an hour per address; one answer is kept LATEST_MS, a failed ask FAILED_MS).
export const RELEASES = 'https://api.github.com/repos/JudgeBreddd/P9/releases';
const LATEST_MS = 5 * 60_000, FAILED_MS = 30_000;
const SWAP = fileURLToPath(new URL('../../scripts/update-swap.mjs', import.meta.url));
const refused = (status, error, extra) => ({ status, error, ...extra });
// The service's PATH is systemd's default, which has no pnpm: install.sh puts it beside this node or in ~/.local/bin.
export const toolPath = () => [process.env.PATH, path.dirname(process.execPath), path.join(os.homedir(), '.local', 'bin')].filter(Boolean).join(path.delimiter);

// Semver order: a > b. A pre-release sorts below its release; its dot parts compare as numbers when both are digits.
export function newer(a, b) {
  const x = VERSION.exec(a), y = VERSION.exec(b);
  if (!x || !y) return false;
  for (let i = 1; i <= 3; i++) if (Number(x[i]) !== Number(y[i])) return Number(x[i]) > Number(y[i]);
  if (!x[4] || !y[4]) return !x[4] && !!y[4];
  const p = x[4].split('.'), q = y[4].split('.');
  for (let i = 0; i < Math.max(p.length, q.length); i++) {
    if (p[i] === undefined || q[i] === undefined) return q[i] === undefined;
    if (p[i] === q[i]) continue;
    const m = /^\d+$/.test(p[i]), n = /^\d+$/.test(q[i]);
    return m && n ? Number(p[i]) > Number(q[i]) : m !== n ? n : p[i] > q[i];
  }
  return false;
}

// A version this server already tried and could not build or start is not tried again on its own (each try is a rebuild,
// and a rollback two restarts): only a newer one is. A lost piece or download does try again. body: status()'s answer.
// -> { phase: 'rolled-back', ... } from the swap's result, { phase: 'failed', ... } from this run's job, or null.
export function triedBefore(body, version) {
  const { job, result } = body ?? {};
  if (result?.version === version && !result.ok) return { phase: 'rolled-back', reason: result.reason, rolledBack: result.rolledBack, steps: result.steps };
  if (job?.phase === 'failed' && job.version === version && !['incomplete', 'download-failed'].includes(job.error)) return { phase: 'failed', error: job.error, log: job.logTail };
  return null;
}

// A press on the phone or in p9 doctor is someone asking now, so only a version that swapped in and rolled back (a
// rollback is two restarts) waits for the next release; a build or turn that failed in this run is tried again on a press.
const pressedBefore = (body, version) => triedBefore({ result: body?.result }, version);

// A failed update's code in words: why, and what to do on host. The desktop shows both; the phone and p9 doctor the why.
export function failureWords({ host, error }) {
  const retry = 'restart P9 on ' + host + ' (systemctl --user restart p9-foundation there), then connect again';
  const log = '; if it repeats, its log is in ~/.local/state/p9-foundation/update/ on ' + host + '.';
  const [why, fix] = {
    'turn-never-ended': ['a chat\'s turn did not end within 2 hours', 'When no chat there is working, ' + retry + '.'],
    'still-older': ['its old P9 kept running after the reinstall', 'Restart that computer, then connect again.'],
    'version-mismatch': ['the release\'s files name another version inside', 'The release is at fault, not ' + host + ': nothing to do there. The next release fixes it.'],
    'download-failed': ['it could not download that version from GitHub Releases', 'Check that ' + host + ' can reach github.com, then ' + retry + '.'],
    'unpack-failed': ['the downloaded file did not unpack', 'To download it again, ' + retry + log],
    incomplete: ['the file sent to it arrived incomplete', 'Connect again to send it again.'],
    'build-failed': ['the new version did not build', 'Nothing changed on ' + host + '. To try again, ' + retry + log],
    'dependency-check-failed': ['the check of its Node and the other programs the new version needs did not finish', 'P9 on ' + host + ' keeps running as it was. Check that ' + host + ' can reach nodejs.org, then ' + retry + log],
    'restart-not-started': ['the restart into the new version did not start', 'Run systemctl --user status p9-foundation on ' + host + ', then ' + retry + '.'],
  }[error] ?? [error, 'To try again, ' + retry + log];
  return { why, fix };
}

// Where a server asks for its newest release. A stable server asks GitHub's latest stable release: the list's one page of
// 100 is mostly nightlies, so a stable release falls off it within weeks. A beta's newest is always on that first page.
export const releasesAsk = (releases, version, beta = !!VERSION.exec(version)?.[4]) => (beta ? releases + '?per_page=100' : releases + '/latest');

// The newest release in a GitHub releases list (or the one release /latest answers): never a draft, and a pre-release
// only when beta: by itself a server on a pre-release follows the betas and one on a stable release only the stable ones; the
// Nightly switch of this machine or of all of them says otherwise (createUpdate's nightly).
export function newestRelease(list, version, beta = !!VERSION.exec(version)?.[4]) {
  return (Array.isArray(list) ? list : list?.tag_name ? [list] : []).filter((r) => r && !r.draft && (beta || !r.prerelease))
    .map((r) => /^v(.+)$/.exec(String(r.tag_name))?.[1]).filter((v) => v && VERSION.test(v))
    .reduce((best, v) => (!best || newer(v, best) ? v : best), null);
}

// The file each system and chip installs (scripts/nightly.mjs, draftFiles). A release can go out without some of them.
export const RELEASE_FILES = { 'mac-x64': 'mac-x64.zip', 'mac-arm64': 'mac-arm64.zip', 'windows-x64': 'windows-x64.exe', 'windows-arm64': 'windows-arm64.exe', 'linux-x64': 'linux-x86_64.AppImage' };
export const fileHere = (platform = process.platform, arch = process.arch) => ({ darwin: 'mac', win32: 'windows' }[platform] ?? 'linux') + '-' + arch;
// Which of them a release in GitHub's answer has; null when the answer does not say.
export function releaseFiles(release) {
  const version = /^v(.+)$/.exec(String(release?.tag_name))?.[1];
  if (!version || !Array.isArray(release.assets)) return null;
  const names = new Set(release.assets.filter((a) => a?.state === 'uploaded').map((a) => a.name));
  return Object.keys(RELEASE_FILES).filter((kind) => names.has(`p9-event-horizon-${version}-${RELEASE_FILES[kind]}`));
}

// ~/.local/bin/p9 as install.sh writes it (its write_command) runs the copy the service runs. One that names another
// copy's scripts/p9.mjs (a second install into ~/p9 that nothing updates) is pointed at root, with node, the node this daemon
// runs on. Another program's p9, the AppImage's (it follows daemon/current itself) or none is left alone. home: the test home
// under the tests (test/helpers.mjs sets P9_TEST_HOME), so a test never writes a real one. -> the line for the update log, or null.
export async function repointCommand(root, node = process.execPath, home = process.env.P9_TEST_HOME || os.homedir()) {
  const file = path.join(home, '.local', 'bin', 'p9'), now = await readFile(file, 'utf8').catch(() => null);
  const q = (text) => "'" + text.replaceAll("'", "'\\''") + "'", own = q(path.join(root, 'scripts', 'p9.mjs'));
  if (!now?.split('\n')[1]?.startsWith("# Written by P9's install.sh") || now.includes(' ' + own + ' ')) return null;
  await writeFile(file + '.new', '#!/bin/sh\n' + now.split('\n')[1] + '\nexec ' + q(node) + ' ' + own + ' "$@"\n', { mode: 0o755 });
  await rename(file + '.new', file);
  return 'The p9 command ran another copy of P9; it now runs the one this service runs.';
}

// root: the checkout this daemon runs from. version: its package.json version (what /health says). archive: where a
// packaged app's version is downloaded from. unit: the service the swap restarts, this daemon's own.
// releases: where the newest release is read from (latest).
export function createUpdate({ ownership, state, chat, lifecycle, version, root, archive = ARCHIVE, releases = RELEASES, unit = unitOf(state), turnLimit = TURN_LIMIT_MS, nightly = () => !!VERSION.exec(version)?.[4] }) {
  const folder = ownership && path.join(ownership, 'update'), busy = new Set();
  const parent = path.dirname(root), base = path.basename(root);
  let job = null;
  const seen = new Map(); // channel (nightly or not) -> { at, version } or { at, error }
  const files = new Map(); // version -> releaseFiles, from the last answer that named it
  const learn = (release) => { const has = releaseFiles(release); if (has) files.set(release.tag_name.slice(1), has); };
  // The newest release for this server, or throws; one answer kept LATEST_MS, so a phone reopening Settings asks GitHub
  // once, and a failure FAILED_MS, so a GitHub that is down or rate-limited is not asked again on every look.
  async function newestHere(beta = nightly()) {
    const kept = seen.get(beta);
    if (kept && Date.now() - kept.at < (kept.error ? FAILED_MS : LATEST_MS)) { if (kept.error) throw kept.error; return kept.version; }
    try {
      const response = await askGitHub(releasesAsk(releases, version, beta));
      // /latest answers 404 while the project has no stable release.
      if (!response.ok && response.status !== 404) throw new Error('HTTP ' + response.status);
      const list = response.ok ? await response.json() : null, found = newestRelease(list, version, beta);
      learn([list].flat().find((r) => r?.tag_name === 'v' + found));
      seen.set(beta, { at: Date.now(), version: found });
    } catch (error) { seen.set(beta, { at: Date.now(), error }); throw error; }
    return seen.get(beta).version;
  }
  const askGitHub = (url) => fetch(url, { headers: { accept: 'application/vnd.github+json', 'user-agent': 'P9' }, signal: AbortSignal.timeout(15_000) });
  // A run killed mid-update leaves its staging and half-built tree; nothing resumes them.
  const swept = (async () => {
    if (!folder) return;
    await mkdir(folder, { recursive: true, mode: 0o700 });
    for (const name of await readdir(folder)) if (name.endsWith('.tar.gz')) await rm(path.join(folder, name), { force: true });
    for (const name of await readdir(parent).catch(() => [])) {
      if (name.startsWith(base + '.new-') && ID.test(name.slice(base.length + 5))) await rm(path.join(parent, name), { recursive: true, force: true });
    }
  })().catch(() => {});

  // Only a source checkout under systemd can be rebuilt and restarted (answer 6); a bundled or hand-started daemon cannot.
  const supported = () => process.platform !== 'win32' && !!process.env.INVOCATION_ID && !!folder
    && ['package.json', 'pnpm-lock.yaml', 'apps/server/main.mjs'].every((name) => existsSync(path.join(root, name)));
  const active = () => job && !['failed'].includes(job.phase);
  function gate(target) {
    if (typeof target !== 'string' || !VERSION.test(target)) return refused(400, 'request-refused');
    if (!newer(target, version)) return refused(409, 'not-newer', { version });
    if (!supported()) return refused(409, 'update-unsupported');
    if (active()) return refused(409, 'update-running', { phase: job.phase });
    return null;
  }
  const staged = (id) => path.join(folder, id + '.tar.gz');

  // The last update asked for, for p9 doctor (scripts/doctor.mjs): the job log keeps only its tail and result.json is the
  // swap's alone, so a try that failed before the swap left its version nowhere.
  const tried = (j = job) => (j && folder ? writeFile(path.join(folder, 'last-try.json'), JSON.stringify({ id: j.id, version: j.version, from: j.from,
    at: j.started, phase: j.phase, ...(j.error ? { error: j.error } : {}), ...(j.found !== undefined ? { found: j.found } : {}),
    ...(j.detail ? { detail: j.detail } : {}) }), { mode: 0o600 }).catch(() => {}) : undefined);
  // Every failure, at any step: the job says it, its log ends with it, the journal has it, and last-try.json keeps it.
  async function failed(j, error, extra = {}) {
    const why = 'failed: ' + error + (extra.found !== undefined ? ' (found ' + extra.found + ')' : '') + (extra.detail ? ' (' + extra.detail + ')' : '');
    console.error('p9 update to ' + j.version + ' ' + why);
    if (j === job) await log(why + '\n'); // before the phase, so a status that reads failed has the line too
    Object.assign(j, { phase: 'failed', error, ...extra });
    await tried(j);
  }
  async function log(text) { if (job) { job.log = (job.log + text).slice(-LOG_TAIL); await writeFile(path.join(folder, job.id + '.log'), job.log, { mode: 0o600 }).catch(() => {}); } }
  // names: child-env.mjs's TOOL_NAMES, or INSTALL_NAMES for the pnpm install alone.
  function run(command, args, cwd, timeout = BUILD_MS, names = TOOL_NAMES) {
    return new Promise((resolve) => execFile(command, args, { cwd, timeout, maxBuffer: 64 * 1024 * 1024, env: { ...childEnv(process.env, process.platform, names), PATH: toolPath(), CI: '1' } },
      async (error, stdout, stderr) => { await log('$ ' + [command, ...args].join(' ') + '\n' + stdout + stderr + '-> exit ' + (error ? error.code ?? error.signal ?? 'error' : 0) + '\n'); resolve({ ok: !error, stdout }); }));
  }

  // Waits for the running turns, telling how many, then holds new starts: true, or false after turnLimit or once on() is false.
  async function turnsEnd(tell, keeps = false, on = () => true) {
    for (const end = Date.now() + turnLimit; on() && Date.now() <= end; await new Promise((resolve) => setTimeout(resolve, TURN_POLL_MS))) {
      const turns = chat.turning(keeps);
      tell(turns);
      if (turns) continue;
      lifecycle.hold('updating');
      if (!chat.turning(keeps)) return true;
      lifecycle.release('updating');
    }
    return false;
  }

  // Unpack, check, build, check dependencies, wait for turns, hand over to the swap. Any failure before the swap removes
  // the new tree; the running checkout was never touched.
  async function prepare(archiveFile, wanted = async () => true) {
    const next = path.join(parent, base + '.new-' + job.id);
    const fail = async (error, extra) => {
      lifecycle.release?.('updating');
      await rm(next, { recursive: true, force: true }).catch(() => {});
      await failed(job, error, extra);
    };
    try {
      job.phase = 'building';
      await rm(next, { recursive: true, force: true });
      await mkdir(next, { mode: 0o755 });
      // GNU tar, no shell: it refuses names with .. and creates links last, so nothing lands outside `next`.
      if (!(await run('tar', ['-xzf', archiveFile, '-C', next, '--strip-components=1', '--no-same-owner', '--no-same-permissions'], parent)).ok) return fail('unpack-failed');
      await rm(archiveFile, { force: true });
      const unpacked = await readFile(path.join(next, 'package.json'), 'utf8').then(JSON.parse).catch(() => null);
      if (unpacked?.version !== job.version) return fail('version-mismatch', { found: unpacked?.version ?? null });
      // install.sh's steps: --ignore-scripts skips Electron's download, which only a desktop install has.
      const electron = existsSync(path.join(root, 'node_modules', 'electron', 'dist'));
      if (!(await run('pnpm', ['install', '--frozen-lockfile', ...(electron ? [] : ['--ignore-scripts'])], next, BUILD_MS, INSTALL_NAMES)).ok) return fail('build-failed');
      if (!(await run('pnpm', ['build'], next)).ok) return fail('build-failed');
      // The new version's own dependency check (scripts/deps.mjs, from 0.1.6), in a child so its code never loads here.
      // It never runs sudo; what it cannot place comes back as { id, why, command } for the laptop to show. The window's
      // rule is checked for the checkout's own Electron (root), where the swap moves this build, not for this folder.
      const deps = path.join(next, 'scripts', 'deps.mjs');
      if (existsSync(deps)) {
        const checked = await run(process.execPath, ['--input-type=module', '-e',
          'const { ensureDependencies } = await import(process.argv[1]); process.stdout.write("\\n" + JSON.stringify(await ensureDependencies({ electron: process.argv[2] })) + "\\n");',
          pathToFileURL(deps).href, path.join(root, 'node_modules', 'electron', 'dist', 'electron')], next, 10 * 60_000);
        const result = checked.ok ? (() => { try { return JSON.parse(checked.stdout.trim().split('\n').at(-1)); } catch { return null; } })() : null;
        if (!Array.isArray(result?.missing)) return fail('dependency-check-failed');
        job.missing = result.missing.filter((m) => m && typeof m.id === 'string').slice(0, 50)
          // O301: a command is pasted as given, so it is never cut (the sandbox rule names the clone's path; a path is at most 4096).
          .map((m) => ({ id: m.id.slice(0, 100), why: String(m.why ?? '').slice(0, 1000), command: String(m.command ?? '').slice(0, 8000) }));
        // O301: kept beside the swap's result, so the end of the update still says what is missing after the restart ends this job.
        await writeFile(path.join(folder, 'missing.json'), JSON.stringify({ id: job.id, missing: job.missing }));
      }
      // A machine left with ~/.local/bin/p9 on another copy (a second install into ~/p9) heals here.
      if (unit === 'p9-foundation') {
        const said = await repointCommand(root).catch((error) => 'the p9 command was not checked: ' + error.message);
        if (said) await log(said + '\n');
      }
      // An update of all machines may have been stopped meanwhile (fleet-update.mjs).
      if (!await wanted()) return fail('press-stopped');
      // The turn wait: a restart now would cut a turn off. Hold new starts, then look again: a prompt admitted before the
      // hold is already 'turn' (chat.mjs sets it in the same tick as its lifecycle start), so this second look sees it.
      // With holders (holders.mjs) a turn the pass keeps survives the restart, so only the others are waited for (an
      // ask_chat answer, a chat with no scope of its own).
      const keeps = chat.holders?.enabled === true;
      job.phase = 'waiting-turns';
      if (!await turnsEnd((n) => { job.turns = n; }, keeps)) return fail('turn-never-ended');
      // The last update's result goes before the phase says restarting: from then on a result there is this update's.
      await rm(path.join(folder, 'result.json'), { force: true });
      job.phase = 'restarting';
      // The one-time pass: until the swap ends (it removes the pass) the agents outlive this daemon. Written last, so no
      // failure above leaves one behind.
      if (keeps) chat.holders.grant();
      // Outside this service: the restart stops this process, so the swap must not be its child.
      const started = await run('systemd-run', ['--user', '--unit', 'p9-update-' + job.id.slice(0, 8), '--collect', '--quiet', '--',
        process.execPath, SWAP, '--root', root, '--next', next, '--version', job.version, '--from', version, '--id', job.id,
        '--state', state, '--result', path.join(folder, 'result.json'), '--service', unit, '--wait', String(START_WAIT_MS), ...(keeps ? ['--pass', chat.holders.pass] : [])], parent, 30_000);
      if (!started.ok) { if (keeps) chat.holders.revoke(); return fail('restart-not-started'); }
      // A swap that fails before any restart (swap-failed) leaves this process running and held: hand the starts back and
      // say why. A restart ends this process, and this watch with it. ponytail: 30 minutes, past the swap's longest path
      // (two restarts of up to 120 s, two waits for active of up to 120 s, two 5 min health waits).
      const current = job;
      for (const end = Date.now() + 30 * 60_000; Date.now() < end; await new Promise((resolve) => setTimeout(resolve, 1000))) {
        const result = await readFile(path.join(folder, 'result.json'), 'utf8').then(JSON.parse).catch(() => null);
        if (result?.id !== current.id) continue;
        if (!result.ok) { lifecycle.release?.('updating'); await failed(current, String(result.reason ?? 'swap-failed').slice(0, 100)); }
        return;
      }
    } catch (error) { await fail('update-failed', { detail: String(error?.message ?? error).slice(0, 300) }); }
  }
  async function status() {
    const result = folder && await readFile(path.join(folder, 'result.json'), 'utf8').then(JSON.parse).catch(() => null);
    const report = folder && await readFile(path.join(folder, 'missing.json'), 'utf8').then(JSON.parse).catch(() => null);
    const current = job && (({ log, ...rest }) => ({ ...rest, logTail: job.phase === 'failed' ? log.slice(-1500) : undefined }))(job);
    return { status: 200, version, node: process.versions.node, supported: supported(), ...(current ? { job: current } : {}), ...(result ? { result } : {}), ...(report ? { report } : {}) };
  }
  function start(id, target, commit, archiveFile, wanted) {
    job = { id, phase: 'building', version: target, ...(commit ? { commit } : {}), from: version, turns: 0, missing: [], log: '', started: Date.now() };
    prepare(archiveFile, wanted);
    return { status: 202, id, phase: job.phase };
  }

  const self = {
    async part(id, body) {
      await swept;
      if (!ID.test(id ?? '') || !validPiece(body?.offset, body?.data)) return refused(400, 'request-refused');
      if (!supported()) return refused(409, 'update-unsupported');
      if (active()) return refused(409, 'update-running', { phase: job.phase });
      return appendPiece(staged(id), body.offset, body.data, MAX_ARCHIVE, busy);
    },
    // { version, bytes, sha256, commit }: the pushed archive is whole, and its version is newer than this one.
    async commit(id, body) {
      await swept;
      if (!ID.test(id ?? '') || !Number.isSafeInteger(body?.bytes) || !HASH.test(body?.sha256 ?? '')
        || (body.commit !== undefined && !COMMIT.test(body.commit))) return refused(400, 'request-refused');
      const refusal = gate(body.version);
      if (refusal) return refusal;
      // The job exists before the hash read, as fetch's does: a second commit meanwhile gets update-running, not a second build.
      job = { id, phase: 'checking', version: body.version, from: version, turns: 0, missing: [], log: '', started: Date.now() };
      await tried();
      if (!await checkStaged(staged(id), body.bytes, body.sha256)) { await failed(job, 'incomplete'); return refused(409, 'incomplete'); }
      return start(id, body.version, body.commit, staged(id));
    },
    // A packaged app (answer 7): it has no checkout to push, so this daemon downloads its version's source archive.
    async fetch(body, wanted) {
      await swept;
      const refusal = gate(body?.version);
      if (refusal) return refusal;
      const id = randomUUID(), file = staged(id);
      job = { id, phase: 'downloading', version: body.version, from: version, turns: 0, missing: [], log: '', started: Date.now() };
      await tried();
      (async () => {
        let response;
        try { response = await fetch(archive + 'v' + body.version + '.tar.gz', { signal: AbortSignal.timeout(5 * 60_000) }); } catch {}
        if (!response?.ok) return failed(job, 'download-failed', { detail: response ? 'HTTP ' + response.status : 'unreachable' });
        let size = 0;
        const out = createWriteStream(file, { mode: 0o600 });
        try {
          for await (const chunk of response.body) {
            if ((size += chunk.length) > MAX_ARCHIVE) throw new Error('too-large');
            if (!out.write(chunk)) await new Promise((resolve) => out.once('drain', resolve));
          }
          await new Promise((resolve, reject) => out.end((error) => (error ? reject(error) : resolve())));
        } catch (error) {
          out.destroy(); await rm(file, { force: true });
          return failed(job, 'download-failed', { detail: String(error.message).slice(0, 200) });
        }
        start(id, body.version, undefined, file, wanted);
      })();
      return { status: 202, id, phase: job.phase };
    },
    // The update under way in this run, or else the last swap's result (it outlives the restart; the job does not).
    status,
    // For the phone and p9 doctor: the newest release, whether it is newer than this server, and the update's state.
    // The job and result without the build log or step lines, which name files on this server; a failure's code with its
    // words. While an update runs, its state alone: the phone asks every few seconds and GitHub is not needed for it.
    async check() {
      const now = await status();
      let found = null, error;
      if (!active()) try { found = await newestHere(); } catch (e) { error = 'check-failed: ' + String(e?.message ?? e).slice(0, 100); }
      const offer = !!found && newer(found, version), again = offer ? pressedBefore(now, found) : null;
      return { status: 200, version, supported: now.supported, latest: found, newer: offer, ...(error ? { error } : {}),
        ...(again ? { tried: { phase: again.phase, reason: again.reason, rolledBack: again.rolledBack } } : {}),
        ...(now.job ? { job: { id: now.job.id, phase: now.job.phase, version: now.job.version, turns: now.job.turns, error: now.job.error,
          ...(now.job.error ? { why: failureWords({ host: 'this server', error: now.job.error }).why } : {}) } } : {}),
        ...(now.result ? { result: { id: now.result.id, ok: now.result.ok, version: now.result.version, reason: now.result.reason, at: now.result.at } } : {}) };
    },
    // The phone's Update: the newest release, through fetch's path. The phone names no version: this daemon picks it.
    async latest() {
      let found;
      try { found = await newestHere(); } catch { return refused(502, 'check-failed'); }
      if (!found || !newer(found, version)) return refused(409, 'not-newer', { version });
      const again = pressedBefore(await status(), found);
      if (again) return refused(409, 'tried-before', { version: found, phase: again.phase, reason: again.reason });
      return self.fetch({ version: found });
    },
    // The newest of each channel, for an update of all linked machines (fleet-update.mjs), and whether a version is a published
    // release: a tag alone is not. null: GitHub did not answer.
    async channels() { const [stable, beta] = await Promise.all([newestHere(false), newestHere(true)]); return { stable, nightly: beta }; },
    async released(target) {
      if (!VERSION.test(target)) return false;
      const response = await askGitHub(releases + '/tags/v' + target).catch(() => null);
      if (response?.status === 404) return false;
      if (!response?.ok) return null;
      const release = await response.json().catch(() => null);
      if (!release) return null;
      learn(release);
      return release.tag_name === 'v' + target && release.draft !== true;
    },
    // Whether this daemon rebuilds its own checkout.
    supported,
    // The systems and chips a version read above has a file for; null: not known.
    files: (target) => files.get(target) ?? null,
    // The same wait for an update this module does not install (fleet-engine.mjs), and its end.
    turnsEnd: (tell, on) => turnsEnd(tell, false, on),
    letGo: () => lifecycle.release?.('updating'),
    // For the phone's Mission tab: what it says while the server is updating.
    brief: () => (active() ? { phase: job.phase, version: job.version, turns: job.turns } : null),
  };
  return self;
}
