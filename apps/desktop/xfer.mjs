// Send files to the server (item 23, spec tunnel-file-transfer.md): desktop main compares a folder's manifest on this
// computer's daemon and the server's (apps/server/xfer.mjs) with the record of what was last sent, asks when the two
// sides disagree, then copies pieces between the daemons as the chat move does (move.mjs), over a tunnel of its own.
// Every replaced or deleted file lands in that daemon's recovery folder; the record is updated only for what landed.
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { daemonRequest } from '../../scripts/teh.mjs';
import { connectServer } from './remote.mjs';

const LONG = 120_000; // a 4 MiB piece over a slow link, or a daemon hashing a big folder
const BATCH = 2000;   // files a commit: keeps its body under the daemon's 12 MiB limit
// The limits (each a Setting, and a refusal names it): defaults and the largest each Setting allows
// (the server's ceilings, apps/server/xfer.mjs MAX_FILE and MAX_COUNT).
export const XFER_LIMITS = Object.freeze({
  fileMiB: { label: 'Largest file to send', unit: 'MiB', default: 512, max: 64 * 1024 },
  files: { label: 'Most files in one send', unit: 'files', default: 20000, max: 200000 },
  sendGiB: { label: 'Most data in one send', unit: 'GiB', default: 4, max: 1024 },
});
const MiB = 1024 ** 2, GiB = 1024 ** 3;
const size = (bytes) => bytes >= GiB ? (bytes / GiB).toFixed(1) + ' GiB' : bytes >= MiB ? (bytes / MiB).toFixed(1) + ' MiB' : Math.ceil(bytes / 1024) + ' KiB';
const clock = (ms) => new Date(ms).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });

// The record: { path: sha256 } as last sent or received, one file per server (0600). A chat folder outside the workspace
// (U4) keeps its own, one per pair of folders (pair: the two, hashed into the name), as its paths are relative to them.
const recordFile = (userData, host, pair) => path.join(userData, 'xfer', encodeURIComponent(host) + (pair ? '-' + createHash('sha256').update(pair).digest('hex').slice(0, 16) : '') + '.json');
export async function readRecord(userData, host, pair) {
  try {
    const value = JSON.parse(await readFile(recordFile(userData, host, pair), 'utf8'));
    return value && typeof value === 'object' && !Array.isArray(value) ? value : null;
  } catch { return null; }
}
async function writeRecord(userData, host, record, pair) {
  const file = recordFile(userData, host, pair), temporary = file + '.' + randomUUID();
  await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  await writeFile(temporary, JSON.stringify(record), { mode: 0o600 });
  await rename(temporary, file);
}

// The plan, from the two manifests and the record (null: nothing sent to this server yet). Each file is in at most one list:
// send (laptop's copy goes over), deletes (deleted on the laptop since the last send: asked), conflicts (changed on both
// sides, or deleted on one and changed on the other: asked), first (no record, both have it, they differ: asked).
// A file changed only on the server stays as it is: a Send goes one way.
export function plan(laptop, server, record, folder) {
  const L = new Map(laptop.files.map((f) => [f.path, f])), S = new Map(server.files.map((f) => [f.path, f]));
  const exclusions = (side) => Array.isArray(side.protected) ? side.protected : null;
  const here = exclusions(laptop), there = exclusions(server);
  const blocked = new Set([...(here ?? []), ...(there ?? [])]);
  const isProtected = (name) => {
    for (let at = name; at !== '.'; at = path.posix.dirname(at)) {
      if (blocked.has(at)) return true;
      if (at === '/') break;
    }
    return false;
  };
  const send = [], deletes = [], conflicts = [], first = [], same = [];
  let unverifiedSkipped = 0;
  for (const name of [...new Set([...L.keys(), ...S.keys()])].sort()) {
    if (isProtected(name)) continue;
    const l = L.get(name), s = S.get(name), r = record?.[name];
    // A legacy manifest cannot distinguish protection from deletion. Keep the record until both can answer.
    if (r !== undefined && (!l && !here || !s && !there)) { unverifiedSkipped++; continue; }
    if (l && s && l.sha256 === s.sha256) { same.push({ path: name, sha256: l.sha256 }); continue; }
    const item = { path: name, laptop: l ?? null, server: s ?? null };
    if (l && s) {
      if (!record) first.push(item);
      else if (r === s.sha256) send.push(item);
      else if (r !== l.sha256) conflicts.push(item);
    } else if (l) {
      if (r === undefined) send.push(item);       // new on the laptop
      else if (r !== l.sha256) conflicts.push(item); // changed on the laptop, deleted on the remote
    } else if (r !== undefined) {
      if (r === s.sha256) deletes.push(item);     // deleted on the laptop
      else conflicts.push(item);                  // deleted on the laptop, changed on the remote
    }
  }
  const newer = (item) => !item.server ? 'laptop' : !item.laptop ? 'server' : item.laptop.mtimeMs >= item.server.mtimeMs ? 'laptop' : 'server';
  const count = (list, side) => list.filter((item) => newer(item) === side).length;
  return { folder, send, deletes, conflicts, first, same,
    summary: { laptopNewer: count([...conflicts, ...first], 'laptop'), serverNewer: count([...conflicts, ...first], 'server') },
    protectedSkipped: blocked.size, unverifiedSkipped, skipped: laptop.skipped, truncated: laptop.truncated || server.truncated,
    syncthing: { laptop: laptop.syncthing ?? [], server: server.syncthing ?? [] } };
}

// What differs about one asked-about file, in words (NEXT-ROUND item 23 wording).
export function describe(item, record) {
  const { laptop: l, server: s } = item;
  if (!l) return record ? 'deleted on the laptop; changed on the remote since your last send (' + clock(s.mtimeMs) + ')' : 'only on the remote';
  if (!s) return 'changed on the laptop (' + clock(l.mtimeMs) + '); deleted on the remote since your last send';
const WHO = { laptop: 'laptop', server: 'remote' }; // the side's internal name, the side's name on screen
  const side = l.mtimeMs >= s.mtimeMs ? ['laptop', l, 'server', s] : ['server', s, 'laptop', l];
  return (record ? 'changed on both since your last send; ' : 'different on the two; ')
    + 'the ' + WHO[side[0]] + '\'s copy is newer (' + clock(side[1].mtimeMs) + ') than the ' + WHO[side[2]] + '\'s (' + clock(side[3].mtimeMs) + ')';
}

// The work a choice makes of the plan. choice: 'laptop' | 'server' | 'newer' for conflicts and first-send differences
// (first has no 'server'); deleteToo: the laptop's deletes go to the server too.
export function resolve(p, choice, deleteToo) {
  const toServer = [...p.send], toLaptop = [], serverDeletes = [], laptopDeletes = [], forget = [];
  const asked = [...p.conflicts, ...p.first];
  if (asked.length && !['laptop', 'server', 'newer'].includes(choice)) return null;
  if (p.first.length && choice === 'server') return null;
  for (const item of asked) {
    // "Newer": a changed copy beats a delete (answer 8: a delete is never silent).
    const side = choice !== 'newer' ? choice : !item.server ? 'laptop' : !item.laptop ? 'server' : item.laptop.mtimeMs >= item.server.mtimeMs ? 'laptop' : 'server';
    if (side === 'laptop') (item.laptop ? toServer : serverDeletes).push(item);
    else (item.server ? toLaptop : laptopDeletes).push(item);
  }
  for (const item of p.deletes) (deleteToo ? serverDeletes : forget).push(item);
  return { toServer, toLaptop, serverDeletes, laptopDeletes, forget };
}

// Refused before anything is sent when past a limit: the message names the Setting.
export function overLimit(work, limits, truncated) {
  const moving = [...work.toServer.map((i) => i.laptop), ...work.toLaptop.map((i) => i.server)];
  const largest = moving.reduce((big, f) => (f.size > (big?.size ?? -1) ? f : big), null);
  const total = moving.reduce((sum, f) => sum + f.size, 0);
  const refuse = (setting, message) => ({ error: 'limit', setting, message: message + ' Change it in Settings, ' + XFER_LIMITS[setting].label + '.' });
  if (truncated || moving.length > limits.files) return refuse('files', 'This send has ' + (truncated ? 'more than ' + XFER_LIMITS.files.max : moving.length) + ' files; the limit is ' + limits.files + ' files.');
  if (largest && largest.size > limits.fileMiB * MiB) return refuse('fileMiB', largest.path + ' is ' + size(largest.size) + '; the limit is ' + limits.fileMiB + ' MiB a file.');
  if (total > limits.sendGiB * GiB) return refuse('sendGiB', 'This send is ' + size(total) + '; the limit is ' + limits.sendGiB + ' GiB a send.');
  return null;
}

// D19: a request with no answer says which P9 it was, so the message is not "this computer" for both.
export const tagSide = (side, asked) => asked.catch((error) => { throw Object.assign(error, { side: error.side ?? side }); });
// What a send says when a daemon gave no answer. bad-response is a non-JSON answer: a daemon without the route, older than this app.
export function noAnswer(error, host) {
  const why = String(error?.message ?? error).slice(0, 200);
  if (error?.side === 'remote') return why === 'bad-response' ? 'P9 on ' + host + ' is older than this app and cannot take files or chats. Update P9 there, then send again.'
    : 'P9 on ' + host + ' did not answer (' + why + '). Check it in Settings > Remote Connect, then send again.';
  if (error?.side === 'local') return why === 'bad-response' ? 'P9\'s background service on this computer is older than this app. Restart P9 (Settings), then send again.'
    : 'P9 on this computer did not answer (' + why + '). Restart P9 (Settings), then send again.';
  return 'The send stopped (' + why + ').';
}

// Opens the tunnel and gives the two daemons' requests. Closed by the caller.
export async function open({ local, host, ssh, runtime = process.env.XDG_RUNTIME_DIR || os.tmpdir() }) {
  const tunnel = await connectServer({ host, ssh, editor: false, runtime: path.join(runtime, 'p9-xfer-' + randomUUID().slice(0, 8)) });
  return { tunnel, laptopCall: (method, route, body) => tagSide('local', daemonRequest(local, method, route, body, undefined, LONG)),
    serverCall: (method, route, body) => tagSide('remote', daemonRequest(tunnel.state, method, route, body, undefined, LONG)) };
}

export const isFull = (folder) => path.posix.isAbsolute(folder) || path.win32.isAbsolute(folder);
// U4 (a chat started outside the workspace can Send to remote): its folder, a full path here, goes to
// the same full path on the remote when that folder is there and the remote may use it; otherwise the answer is
// pick-folder, the window's remote folder picker opens, and the plan is made again with to, the folder picked there (a full
// path, or a remote workspace folder, '' its top). The files go by the same rules as a workspace chat's; their paths are
// relative to the two folders (roots).
export async function planFolder({ local, host, folder, to, chat, confirmFolders = async () => false, userData, ssh = 'ssh', runtime = process.env.XDG_RUNTIME_DIR || os.tmpdir() }) {
  const outside = isFull(folder);
  const here = outside ? { root: folder, folder: '' } : { folder };
  const laptopCall = (method, route, body) => tagSide('local', daemonRequest(local, method, route, body, undefined, LONG));
  // A chat that cannot leave says why before anything is listed or reached. No answer, or an older daemon: sendAway says it later.
  const stays = chat && (await laptopCall('GET', '/chat/' + chat + '/move').catch(() => null))?.body?.no;
  if (stays) return { error: 'move-unavailable', message: stays };
  const localReview = outside ? await laptopCall('POST', '/xfer/root', { root: folder, chat }) : null;
  if (localReview && localReview.status !== 200)
    return { error: localReview.body?.error, message: 'Choose an existing folder on this computer.' };
  const localManifest = () => laptopCall('POST', '/xfer/manifest', here);
  const workspaceManifest = outside ? null : await localManifest();
  let link;
  try { link = await open({ local, host, ssh, runtime }); }
  catch (error) { return { error: 'unreachable', message: 'Could not reach the remote (' + error.message + ').' }; }
  try {
    let there = { folder };
    if (outside) {
      there = { root: to ?? folder, folder: '' };
      const remoteReview = isFull(there.root) ? await link.serverCall('POST', '/xfer/root', { root: there.root, chat }) : null;
      if (remoteReview && remoteReview.status !== 200)
        return { error: to === undefined ? 'pick-folder' : remoteReview.body.error, message: 'Choose an existing folder on the remote.' };
      const view = chat ? await laptopCall('GET', '/chat/' + chat + '/move') : null;
      const bypass = view?.body?.folder === folder && view.body.bypassFolderReview === true;
      if (!bypass) {
        const answer = await confirmFolders(localReview.body, remoteReview?.body, there.root);
        if (answer === 'pick-folder') return { error: answer, chooseAgain: true, message: 'Choose a narrower folder on the remote.' };
        if (answer === 'pick-source') return { error: answer, message: chat
          ? 'This chat stays here. Start a chat in the narrower source folder to send it.'
          : 'Select a narrower source folder in Files, then press Send files.' };
        if (answer !== true) return { error: 'cancelled' };
      }
      here.root = localReview.body.folder;
      here.ticket = localReview.body.ticket;
      if (remoteReview) {
        there.root = remoteReview.body.folder;
        there.ticket = remoteReview.body.ticket;
      }
      to = there.root;
    }
    const laptop = workspaceManifest ?? await localManifest();
    if (laptop.status !== 200) return { error: laptop.body.error, message: laptop.body.message ?? 'This computer could not list ' + (folder || 'the workspace') + '.' };
    const server = await link.serverCall('POST', '/xfer/manifest', there);
    if (server.status === 409 && server.body.error === 'folder-absent' && !outside)
      server.body = { files: [], protected: [], skipped: {}, truncated: false, syncthing: [] };
    else if (server.status !== 200) return { error: server.body.error, message: server.body.message ?? 'The remote could not list ' + (to || folder || 'its workspace') + '.' };
    const pair = outside ? folder + '\0' + to : undefined, record = await readRecord(userData, host, pair);
    // Nothing recorded under this folder yet: a first send for it.
    const entries = Object.entries(record ?? {}).filter(([name]) => outside || !folder || name.startsWith(folder + '/'));
    const p = plan(laptop.body, server.body, entries.length ? Object.fromEntries(entries) : null, folder);
    return { plan: outside ? { ...p, roots: { laptop: here.root, server: to }, tickets: { laptop: here.ticket, server: there.ticket }, chat, pair } : p };
  } finally { await link.tunnel.close().catch(() => {}); }
}

// Carries one file's pieces from one daemon to the other. A 409 with a size is the target saying how much it has.
async function copy(from, to, id, file, counted, signal) {
  for (let offset = 0; offset < file.size;) {
    if (signal?.aborted) throw Object.assign(new Error('cancelled'), { code: 'cancelled' });
    const piece = await from('GET', '/xfer/file?path=' + encodeURIComponent(file.path) + '&offset=' + offset);
    if (piece.status !== 200 || !piece.body.bytes) throw Object.assign(new Error('read'), { file: file.path, code: piece.body.error ?? 'changed' });
    const sent = await to('POST', '/xfer/' + id + '/part', { path: file.path, offset, data: piece.body.data });
    if (sent.status === 200) { counted(sent.body.size - offset); offset = sent.body.size; }
    else if (sent.status === 409 && sent.body.error === 'offset' && sent.body.size !== offset) offset = sent.body.size;
    else throw Object.assign(new Error('refused'), { file: file.path, code: sent.body.error });
  }
}

// Sends the files one way and commits them in batches. Returns what landed and what changed meanwhile.
async function oneWay(from, to, files, deletes, onBytes, signal) {
  const id = randomUUID(), landed = { written: [], removed: [], changed: [], replaced: [], skipped: 0 };
  try {
    for (let round = 0; ; round++) {
      for (const f of files) await copy(from, to, id, f.source, onBytes, signal);
      const mismatch = [];
      for (let i = 0; i < Math.max(files.length, deletes.length); i += BATCH) {
        const body = { files: files.slice(i, i + BATCH).map((f) => ({ path: f.source.path, size: f.source.size, sha256: f.source.sha256, expect: f.expect })),
          deletes: deletes.slice(i, i + BATCH) };
        if (!body.files.length && !body.deletes.length) continue;
        const done = await to('POST', '/xfer/' + id + '/commit', body);
        if (done.status === 409 && done.body.error === 'upload-mismatch') { mismatch.push(...done.body.files); continue; }
        if (done.status !== 200 && done.body.error !== 'changed') throw Object.assign(new Error('commit'), { code: done.body.error });
        landed.skipped += done.body.skipped ?? 0;
        landed.written.push(...done.body.written); landed.removed.push(...done.body.removed.map((r) => r.path));
        landed.replaced.push(...done.body.replaced, ...done.body.removed.filter((r) => r.recovery));
        if (done.body.error === 'changed') landed.changed.push(...done.body.files);
      }
      // A piece went wrong on the way: those files once more, then stop (spec: one resend).
      if (!mismatch.length) return landed;
      if (round) throw Object.assign(new Error('mismatch'), { code: 'upload-mismatch' });
      files = files.filter((f) => mismatch.includes(f.source.path));
      deletes = [];
    }
  } finally { await to('POST', '/xfer/' + id + '/abort', {}).catch(() => {}); }
}

// Runs a resolved plan. onProgress({ total, sent }) as bytes are acknowledged by the receiving daemon. signal: a move's Cancel,
// checked before each piece; what was committed already stays.
export async function runPlan({ local, host, userData, plan: p, work, ssh = 'ssh', runtime = process.env.XDG_RUNTIME_DIR || os.tmpdir(), onProgress = () => {}, signal, onLanded }) {
  const total = [...work.toServer.map((i) => i.laptop.size), ...work.toLaptop.map((i) => i.server.size)].reduce((a, b) => a + b, 0);
  let sent = 0;
  const counted = (bytes) => { sent += bytes; onProgress({ total, sent }); };
  onProgress({ total, sent });
  let link;
  try { link = await open({ local, host, ssh, runtime }); }
  catch (error) { return { error: 'unreachable', message: 'Could not reach the remote (' + error.message + '). Nothing was sent.' }; }
  // U4: each side's folder goes with its file reads and commits (planFolder roots); a workspace plan has none.
  const rooted = (call, root, ticket) => root === undefined ? call : (method, route, body) =>
    call(method, route.startsWith('/xfer/file?') ? route + '&' + new URLSearchParams({ root, ...(ticket && { ticket }) }) : route,
      /\/(commit|part)$/.test(route) ? { ...body, root, ticket } : body);
  const laptopCall = rooted(link.laptopCall, p.roots?.laptop, p.tickets?.laptop), serverCall = rooted(link.serverCall, p.roots?.server, p.tickets?.server);
  const record = { ...(await readRecord(userData, host, p.pair) ?? {}) };
  const result = { sent: [], received: [], deletedOnServer: [], deletedHere: [], recovery: { server: [], laptop: [] }, changed: [] };
  try {
    for (const { path: name, sha256 } of p.same) record[name] = sha256;
    for (const item of work.forget) delete record[item.path];
    const up = await oneWay(laptopCall, serverCall, work.toServer.map((i) => ({ source: i.laptop, expect: i.server?.sha256 ?? null })),
      work.serverDeletes.map((i) => ({ path: i.path, expect: i.server.sha256 })), counted, signal);
    for (const name of up.written) record[name] = work.toServer.find((i) => i.path === name).laptop.sha256;
    for (const name of up.removed) delete record[name];
    Object.assign(result, { sent: up.written, deletedOnServer: up.removed, changed: up.changed });
    result.recovery.server = up.replaced;
    const down = await oneWay(serverCall, laptopCall, work.toLaptop.map((i) => ({ source: i.server, expect: i.laptop?.sha256 ?? null })),
      work.laptopDeletes.map((i) => ({ path: i.path, expect: i.laptop.sha256 })), counted, signal);
    for (const name of down.written) record[name] = work.toLaptop.find((i) => i.path === name).server.sha256;
    for (const name of down.removed) delete record[name];
    const skipped = up.skipped + down.skipped;
    if (skipped) result.skipped = skipped;
    Object.assign(result, { received: down.written, deletedHere: down.removed, changed: [...result.changed, ...down.changed] });
    result.recovery.laptop = down.replaced;
    if (!result.changed.length) await onLanded?.();
    return result.changed.length ? { ...result, error: 'changed', message: result.changed.length + ' file(s) changed while sending; nothing was written over them. Send again to see them.' } : result;
  } catch (error) {
    return { ...result, error: error.code ?? 'lost', message: error.file ? error.file + ': ' + (error.code ?? error.message) + '. The rest was not sent; send again.'
      : 'The send stopped (' + (error.code ?? error.message) + '). Files already written are kept; send again to finish.' };
  } finally {
    await Promise.all([[link.laptopCall, p.roots?.laptop, p.tickets?.laptop], [link.serverCall, p.roots?.server, p.tickets?.server]]
      .filter(([, , ticket]) => ticket).map(([call, root, ticket]) => call('POST', '/xfer/root', { root, ticket, release: true }).catch(() => {})));
    await writeRecord(userData, host, record, p.pair).catch(() => {});
    await link.tunnel.close().catch(() => {});
  }
}
