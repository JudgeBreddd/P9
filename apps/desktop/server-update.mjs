// The server updates itself on connect (item 14, apps/server/update.mjs, threat model row 62): this laptop's half.
// On a connect to a server whose P9 is older, a source checkout pushes `git archive HEAD` in pieces; a packaged app (no
// checkout) asks the server to download its version's release source. Then it follows the server's turn wait, build and
// restart until /health names the new version or the swap says it rolled back. A server newer than this app is never
// touched: the window is told to update the app instead.
import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { daemonRequest } from '../../scripts/teh.mjs';
import { newer } from '../server/update.mjs';
import { PIECE } from '../server/pieces.mjs';

// Following an update: every 2 s for the first minute (a quick update looks quick), then every 10 s (review item 25).
const git = promisify(execFile), run = (command, args) => git(command, args, { windowsHide: true }), LONG = 60_000, POLL_MS = 2000, SLOW_MS = 10_000;
// ponytail: 3 h, past the server's longest update: the build (20 min), the turn limit (2 h) and the swap (under 15 min).
const FOLLOW_MS = 3 * 60 * 60_000;
// A step line names files, never where they are on the server: any absolute path becomes its last part (a URL stays whole).
// Exported for its test.
export const names = (steps) => Array.isArray(steps) ? steps.map((line) => String(line).replace(/(^|[\s'"(=])(\/[^\s'",:)]+)/g, (_, before, p) => before + path.basename(p))) : steps;
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// What this app would send: a checkout's committed HEAD (its version from HEAD's package.json), or a packaged app's version.
async function offer({ checkout, version }) {
  if (!checkout) return { version };
  const head = await run('git', ['-C', checkout, 'show', 'HEAD:package.json']).then(({ stdout }) => JSON.parse(stdout).version, () => null);
  const commit = await run('git', ['-C', checkout, 'rev-parse', 'HEAD']).then(({ stdout }) => stdout.trim(), () => null);
  return head && commit ? { version: head, commit } : null;
}

// git archive into a temp folder, then its pieces to /update/<id>/part; a 409 with a size resumes from there.
async function push(state, checkout, target) {
  const folder = await mkdtemp(path.join(os.tmpdir(), 'p9-update-')), file = path.join(folder, 'p9.tar.gz');
  try {
    await run('git', ['-C', checkout, 'archive', '--format=tar.gz', '--prefix=p9/', '-o', file, target.commit]);
    const data = await readFile(file), id = randomUUID();
    for (let offset = 0; offset < data.length;) {
      const sent = await daemonRequest(state, 'POST', '/update/' + id + '/part', { offset, data: data.subarray(offset, offset + PIECE).toString('base64') }, undefined, LONG);
      if (sent.status === 200) offset = sent.body.size;
      else if (sent.status === 409 && sent.body.error === 'offset' && sent.body.size !== offset) offset = sent.body.size;
      else return sent;
    }
    return daemonRequest(state, 'POST', '/update/' + id + '/commit', { version: target.version, commit: target.commit, bytes: data.length,
      sha256: createHash('sha256').update(data).digest('hex') }, undefined, LONG);
  } finally { await rm(folder, { recursive: true, force: true }); }
}

// W1 (ask first, one rule for every build kind): a dialog naming both versions before this app changes the server's P9.
// box(options) shows it (main.mjs: the update window's message box, or the app's). Not now leaves it as it is, and that host
// and pair are not asked again until the next launch.
export function updateAsker(box) {
  const declined = new Map();
  return async ({ host, server: there, app: here }) => {
    if (declined.get(host) === there + '>' + here) return false;
    const options = { type: 'question', title: 'Update P9 on ' + host + '?', message: 'P9 on ' + host + ' is ' + there + '. This app is ' + here + '.',
      detail: 'Update the server to ' + here + '? It waits for running turns to finish, then restarts. Not now leaves it on ' + there + '.',
      buttons: ['Not now', 'Update to ' + here], defaultId: 1, cancelId: 0, noLink: true };
    const { response } = await box(options);
    if (response !== 1) declined.set(host, there + '>' + here);
    return response === 1;
  };
}
// Review 2 L2: a slim remote still on the old version after this launch reinstalled over it says still-older instead of
// installing again on every connect. true: reinstall now (the first time for this host and old version, each launch).
export function slimOnce() {
  const tried = new Map();
  return (host, old) => tried.get(host) === old ? false : (tried.set(host, old), true);
}

// A failed update in words for the window's card (here, not in the page, which has a startup size budget): what happened,
// and what to do. The server keeps a failed try and this app does not send that version again (above), so most failures
// need P9 restarted there first; an unknown code shows as is.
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

// tell(event): { phase, ... } for the window. live(): false once this connection is gone or replaced, which ends the follow.
// check(): the tunnel's health check, which picks up the restarted daemon's new credentials (remote.mjs).
// deadline: how long the follow waits for the server's end, then says so (timed-out) instead of waiting for ever.
// reinstall(): U8, the slim Temporary P9 there has no source to build; an older one is installed again from this app instead.
// ask({ host, server, app }): W1, true to go ahead; a yes given after this connection was replaced does nothing ('gone'),
// since the state may already be another server's. Asked before anything changes the server (an update or a slim reinstall),
// for every build kind; false leaves the server as it is ('declined'). A job the server already runs is followed, not asked.
export async function updateServer({ state, check, version, checkout, host, tell = () => {}, live = () => true, deadline = FOLLOW_MS, reinstall = null, ask = async () => true }) {
  const told = tell;
  tell = (event) => told(event.phase === 'failed' ? { ...event, ...failureWords(event) } : event);
  const health = await check().catch(() => null);
  if (!health?.version) return { phase: 'unknown' };
  if (newer(health.version, version)) return tell({ phase: 'app-older', host, server: health.version, app: version }) ?? { phase: 'app-older' };
  // Review 2 L2: reinstall(server version) is false when this launch already reinstalled over that same version and the
  // old daemon still answers: said once, instead of installing again on every connect.
  if (reinstall) {
    if (!newer(version, health.version)) return { phase: 'current' };
    if (!await ask({ host, server: health.version, app: version })) return { phase: 'declined' };
    if (!live()) return { phase: 'gone' };
    if (reinstall(health.version) !== false) return { phase: 'reinstall' };
    const event = { phase: 'failed', host, version, error: 'still-older' };
    tell(event);
    return event;
  }
  const target = await offer({ checkout, version });
  if (!target || !newer(target.version, health.version)) return { phase: 'current' };
  const status = await daemonRequest(state, 'GET', '/update/status').catch(() => null);
  // A server older than 0.1.6 has no /update routes: it cannot update itself, so the window says how to do it once by hand.
  if (status?.status === 404) return tell({ phase: 'too-old', host, server: health.version, app: target.version }) ?? { phase: 'too-old' };
  if (status?.status !== 200) return { phase: 'unknown' };
  if (!status.body.supported) return tell({ phase: 'unsupported', host, server: health.version, app: target.version }) ?? { phase: 'unsupported' };
  // A version this server already tried and could not start or build is not sent again on every connect (each try is a
  // rebuild, and a rollback two restarts): only a newer target tries again. A lost piece or download does retry.
  const { job: prior, result: tried } = status.body;
  if (tried?.version === target.version && !tried.ok) {
    const event = { phase: 'rolled-back', host, version: target.version, reason: tried.reason, rolledBack: tried.rolledBack, steps: names(tried.steps) };
    tell(event);
    return event;
  }
  if (prior?.phase === 'failed' && prior.version === target.version && !['incomplete', 'download-failed'].includes(prior.error)) {
    const event = { phase: 'failed', host, version: target.version, error: prior.error, log: prior.logTail };
    tell(event);
    return event;
  }
  let started = status.body.job && !['failed'].includes(status.body.job.phase) ? { status: 202, body: status.body.job } : null;
  if (!started && !await ask({ host, server: health.version, app: target.version })) return { phase: 'declined' };
  if (!started && !live()) return { phase: 'gone' };
  if (!started) started = checkout ? await push(state, checkout, target) : await daemonRequest(state, 'POST', '/update/fetch', { version: target.version }, undefined, LONG);
  if (started.status !== 202) return tell({ phase: 'failed', host, version: target.version, error: started.body?.error ?? 'update-refused' }) ?? { phase: 'failed' };
  const id = started.body.id;
  let last = '';
  const begun = Date.now(), end = begun + deadline;
  while (live()) {
    if (Date.now() > end) {
      const lost = { phase: 'timed-out', host, version: target.version, minutes: Math.round(deadline / 60_000) };
      tell(lost);
      return lost;
    }
    await wait(Date.now() - begun < 60_000 ? POLL_MS : SLOW_MS);
    // Through the restart nothing answers for a while; check() re-reads the new daemon's credentials once it is back.
    const now = await check().catch(() => null);
    const answer = await daemonRequest(state, 'GET', '/update/status').catch(() => null);
    const { job, result, report } = answer?.status === 200 ? answer.body : {};
    // O301: what the remote still lacks, from its dependency check, also when no poll saw a phase after that check.
    const missing = report?.id === id && Array.isArray(report.missing) ? { missing: report.missing } : {};
    // The Node the answering server runs on, from the server itself (one before 0.1.11 does not say).
    const node = typeof answer?.body?.node === 'string' ? { node: answer.body.node } : {};
    if (result?.id === id) {
      const done = result.ok ? { phase: 'done', host, version: target.version, ...node, ...missing } : { phase: 'rolled-back', host, version: target.version, reason: result.reason, rolledBack: result.rolledBack, steps: names(result.steps) };
      tell(done);
      return done;
    }
    if (job?.id === id && job.phase === 'failed') {
      const failed = { phase: 'failed', host, version: target.version, error: job.error, log: job.logTail };
      tell(failed);
      return failed;
    }
    if (job?.id === id) {
      const event = { phase: job.phase, host, version: target.version, turns: job.turns, missing: job.missing };
      const key = JSON.stringify(event);
      if (key !== last) { last = key; tell(event); }
    } else if (now?.version === target.version) { tell({ phase: 'done', host, version: target.version, ...node, ...missing }); return { phase: 'done' }; }
  }
  return { phase: 'left' };
}
