// Send to server (D14, threat model row 51): a Claude or Codex chat moves, between turns, from this computer's P9 to a server's P9.
// The sending daemon: sendAway freezes the chat (state moving; prompts, Stop and Hand off are refused), stages its P9
// history and says what the move needs; part hands the transcript and history out in pieces; moved settles it, moved for
// good or back to stopped. The receiving daemon: take appends the pieces, land checks them and the files the chat
// edited, writes the transcript where Claude Code finds it and adds the chat with the same ID and session.
// Desktop main carries the pieces over the Server mode tunnel (apps/desktop/move.mjs); a signed-in page carries them between
// two linked machines (apps/web/src/next/carry.mjs). Each move has an id: Keep it here makes the other machine refuse that id
// for good, so a page that wakes later cannot land a second live copy.
import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { appendFile, chmod, copyFile, mkdir, open, readdir, readFile, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { listDirectory } from '../../packages/files/index.mjs';
import { IN_P9 } from './projects.mjs';
import { WORKER } from './worker-folders.mjs';
import { NOTE_MAX } from './ledger.mjs';
import { stillAuthorized } from './authority.mjs';

const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/, HASH = /^[0-9a-f]{64}$/;
const KINDS = ['transcript', 'events'];
// Raw bytes a piece: as base64 in JSON it stays well under the daemon's 12 MiB body limit.
export const PIECE = 4 * 1024 * 1024;
const MAX_PART = 512 * 1024 * 1024, MAX_FILES = 500;
// An upload nobody finished (app quit, lost link) is swept after this long (6 h); the sweep runs at
// daemon start and every hour.
export const ABANDONED = 6 * 3600_000;
const SWEEP_EVERY = 3600_000;
// The sender's old folder, as the moved note puts it in the agent's prompt: an absolute path (POSIX or Windows), at most
// 1024 characters, with no control or format character and no ']' (the note's own end), so it cannot add instructions.
const fromOk = (value) => typeof value === 'string' && value.length > 0 && value.length <= 1024 && (path.posix.isAbsolute(value) || path.win32.isAbsolute(value))
  && !/[\p{Cc}\p{Cf}\]]/u.test(value);
// The Hand off host check (remote.mjs HOST), for the host named in a moved event.
const HOST = /^[A-Za-z0-9_][A-Za-z0-9_.@-]{0,252}$/;
// A linked machine's name, as the page knows it; it goes into the moved notice and the failed-move note, so it may hold
// spaces but nothing that could end the note or add a line.
const nameOk = (value) => typeof value === 'string' && value.trim().length > 0 && value.length <= 80 && !/[\p{Cc}\p{Cf}\]"]/u.test(value);
const refused = (status, error, extra) => ({ status, error, ...extra });
const BUSY = 'Finish or stop the turn first, then send the chat to the remote.';
const sha256 = (file) => new Promise((resolve, reject) => {
  const hash = createHash('sha256');
  createReadStream(file).on('error', reject).on('data', (chunk) => hash.update(chunk)).on('end', () => resolve(hash.digest('hex')));
});
const fileHash = async (file) => (await stat(file).catch(() => null))?.isFile() ? sha256(file) : null;
// Claude Code's own folder (claude-agent-acp's claudeConfigDir). Agents get no CLAUDE_CONFIG_DIR (child-env.mjs), so it is HOME's.
// Under the test home (test/helpers.mjs sets P9_TEST_HOME) it is that home's, so a test never writes a real ~/.claude.
const projects = () => path.join(process.env.P9_TEST_HOME || os.homedir(), '.claude', 'projects');
// The folder Claude Code keeps a working directory's sessions in: every non-alphanumeric made '-' (the Agent SDK's rule).
// ponytail: past 200 characters the SDK adds a hash; claude-agent-acp's resume searches every project folder, so it still resumes.
const projectFolder = (cwd) => cwd.replace(/[^a-zA-Z0-9]/g, '-').slice(0, 200);
// Codex's own folder (item 10): agents get no CODEX_HOME (child-env.mjs), so it is HOME's .codex. Codex keeps a chat as
// sessions/YYYY/MM/DD/rollout-<time>-<session>.jsonl and resumes it by id: its state database first, then by file name
// under sessions/, so a rollout put back at the same place on the server resumes there.
const codexSessions = () => path.join(process.env.P9_TEST_HOME || os.homedir(), '.codex', 'sessions');
const ROLLOUT = /^(\d{4})\/(\d{2})\/(\d{2})\/rollout-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-([0-9a-f-]{36})\.jsonl$/;
// A session's transcript: Claude's in any project folder, as claude-agent-acp's findTranscript looks it up; Codex's
// rollout by its name in the day folders, newest first.
// ponytail: walks every day folder Codex has; a few thousand stats on a years-old ~/.codex, once per move.
async function transcriptOf(session, provider = 'claude') {
  if (provider === 'codex') {
    const root = codexSessions(), names = async (dir) => (await readdir(dir).catch(() => [])).filter((n) => /^\d+$/.test(n)).sort().reverse();
    for (const y of await names(root)) for (const m of await names(path.join(root, y))) for (const d of await names(path.join(root, y, m))) {
      const name = (await readdir(path.join(root, y, m, d)).catch(() => [])).find((n) => ROLLOUT.exec(y + '/' + m + '/' + d + '/' + n)?.[4] === session);
      if (name && (await stat(path.join(root, y, m, d, name)).catch(() => null))?.isFile()) return path.join(root, y, m, d, name);
    }
    return null;
  }
  for (const folder of await readdir(projects()).catch(() => [])) {
    const file = path.join(projects(), folder, session + '.jsonl');
    if ((await stat(file).catch(() => null))?.isFile()) return file;
  }
  return null;
}
const AGENT = { claude: 'Claude Code', codex: 'Codex' };
// A workspace-relative path a manifest names: no absolute path, no '..', no empty or '.' part.
const relative = (value) => typeof value === 'string' && value.length > 0 && value.length <= 1024 && !value.includes('\0') && !path.isAbsolute(value)
  && value.split(/[\\/]/).every((part) => part && part !== '.' && part !== '..');

export function createMove({ db, ledger, chatNotes, workspace, ownership, row, emit, stopConversation, recovered, outsideFolder = async () => null, bypassMode = () => false, idleDone = () => undefined, owed = () => false }) {
  const moves = ownership && path.join(ownership, 'moves');
  const staged = (name) => path.join(moves, name);
  // An Unrestricted-mode chat's folder is absolute (v0.1.6 U4); resolve keeps it as is.
  const cwdOf = (conversation) => path.resolve(workspace, conversation.folder ?? '');
  const unfreeze = (id) => db.prepare("UPDATE conversations SET state = 'stopped' WHERE id = ? AND state = 'moving'").run(id).changes > 0;
  const appending = new Set(), folderReviews = new Map();
  const FOLDER_REVIEW_MS = 30 * 60000;
  // The move a chat is in, kept until it settles: { move, to: { machineId, name } or null (the desktop's own mover) }.
  const getPref = db.prepare('SELECT value FROM prefs WHERE key = ?'), dropPref = db.prepare('DELETE FROM prefs WHERE key = ?');
  const setPref = db.prepare('INSERT INTO prefs (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');
  const moveOf = (id) => { try { return JSON.parse(getPref.get('move:' + id)?.value ?? 'null'); } catch { return null; } };
  const keepMove = (id, value) => setPref.run('move:' + id, JSON.stringify(value));
  // On the receiving machine: a move its owner gave up. ponytail: one small row per cancelled move, never pruned.
  const dead = (move) => !!move && !!getPref.get('move-dead:' + move);
  // The move that brought a chat here, kept with the chat: this machine has had it, even once it has gone on to a third.
  const landedBy = (id, move) => !!move && getPref.get('move-landed:' + id)?.value === move;
  const badMove = (move) => move !== undefined && (typeof move !== 'string' || !ID.test(move));
  // When a moving chat's last piece went out. Not kept over a restart: nothing is carrying it then.
  const lastPiece = new Map();

  // Abandoned uploads (item 6, row 51): an upload here older than the limit whose chat never landed, the sender's staged
  // history of a chat that is no longer moving, and a file send's staging (item 23) older than the limit. A piece being
  // appended is never touched. Each removal is logged without its path.
  async function sweep(now = Date.now()) {
    if (!moves) return;
    const gone = async (file, kind) => {
      const info = await stat(file).catch(() => null);
      if (!info) return;
      await rm(file, { force: true });
      console.error(JSON.stringify({ event: 'P9_MOVE_SWEPT', kind, bytes: info.size }));
    };
    for (const name of await readdir(moves).catch(() => [])) {
      const file = staged(name), incoming = /^in-([0-9a-f-]{36})\.(transcript|events)$/.exec(name), outgoing = /^([0-9a-f-]{36})\.events$/.exec(name);
      if (incoming && ID.test(incoming[1]) && !appending.has(file) && !row(incoming[1])) {
        const info = await stat(file).catch(() => null);
        if (info && now - info.mtimeMs > ABANDONED && !appending.has(file)) await gone(file, 'upload');
      } else if (outgoing && ID.test(outgoing[1]) && row(outgoing[1])?.state !== 'moving') await gone(file, 'staged');
    }
    // Send files' staging (xfer.mjs, by its own upload id): a piece being appended touches only its own file, not the
    // folder, so the folder goes only when it and every piece in it are older than the limit.
    const xfer = path.join(ownership, 'xfer');
    for (const name of await readdir(xfer).catch(() => [])) {
      if (!/^in-[0-9a-f-]{36}$/.test(name)) continue;
      const dir = path.join(xfer, name), pieces = await readdir(dir).catch(() => null);
      const infos = pieces && await Promise.all([dir, ...pieces.map((piece) => path.join(dir, piece))].map((file) => stat(file).catch(() => null)));
      if (!infos?.[0] || infos.some((info) => info && now - info.mtimeMs <= ABANDONED)) continue;
      await rm(dir, { force: true, recursive: true });
      console.error(JSON.stringify({ event: 'P9_MOVE_SWEPT', kind: 'files', bytes: infos.slice(1).reduce((n, info) => n + (info?.size ?? 0), 0) }));
    }
  }
  if (moves) {
    recovered?.then(() => sweep()).catch(() => {});
    setInterval(() => sweep().catch(() => {}), SWEEP_EVERY).unref();
  }

  // The files the chat changed: its edit, delete and move tool calls' locations (ACP), relative to base (the workspace; a chat
  // outside it, U4, its own folder), each with its sha256 here (null: not a file here now, so it must not be one on the
  // server either). Files outside base are only counted. ponytail: files changed through a shell command are not tool-call
  // locations, so they are not checked.
  async function edited(id, base = workspace) {
    const kinds = new Map(), paths = new Set(), real = await realpath(base).catch(() => base);
    let outside = 0;
    for (const { data } of db.prepare("SELECT data FROM events WHERE conversation = ? AND type = 'update' AND instr(data, 'tool_call') > 0 ORDER BY cursor").iterate(id)) {
      let update;
      try { update = JSON.parse(data); } catch { continue; }
      if (update?.sessionUpdate !== 'tool_call' && update?.sessionUpdate !== 'tool_call_update') continue;
      if (typeof update.kind === 'string') kinds.set(update.toolCallId, update.kind);
      if (!['edit', 'delete', 'move'].includes(kinds.get(update.toolCallId)) || !Array.isArray(update.locations)) continue;
      for (const location of update.locations) {
        if (typeof location?.path !== 'string' || !path.isAbsolute(location.path)) continue;
        const inside = [base, real].map((from) => path.relative(from, location.path)).find((rel) => relative(rel));
        if (inside) paths.add(inside.split(path.sep).join('/')); else outside += 1;
      }
    }
    if (paths.size > MAX_FILES) return null;
    return { files: await Promise.all([...paths].sort().map(async (rel) => ({ path: rel, sha256: await fileHash(path.join(base, rel)) }))), outside };
  }

  // Why a chat cannot leave now, or null.
  async function stays(conversation) {
    if (!AGENT[conversation.provider]) return refused(409, 'move-unavailable', { message: 'Only a Claude Code or Codex chat without a provider profile can move.' });
    // Its files are not sent along, and the marker it has for a folder names nothing on the other machine.
    if (conversation.folder === IN_P9) return refused(409, 'move-unavailable', { message: 'This chat was started in a project whose files P9 keeps on this computer, so it cannot move.' });
    if (conversation.folder === WORKER) return refused(409, 'move-unavailable', { message: 'This chat works in its own worktree on this computer, so it cannot move.' });
    // Switched to another agent and not messaged since: what that agent is owed of the chat is kept on this computer.
    if (owed(conversation.id)) return refused(409, 'move-unavailable', { message: 'This chat was switched to another agent and has had no message since. Send it a message first.' });
    if (!ID.test(conversation.session ?? '')) return refused(409, 'move-unavailable', { message: 'This chat has no ' + AGENT[conversation.provider] + ' session yet. Send it a message first.' });
    if (!moves) return refused(503, 'move-unavailable', { message: 'This P9 cannot stage a move.' });
    if (conversation.state === 'turn') return refused(409, 'turn-running', { message: BUSY });
    if (conversation.state === 'moved') return refused(409, 'moved', { message: 'This chat has moved already.' });
    if (!await transcriptOf(conversation.session, conversation.provider)) return refused(409, 'transcript-missing', { message: AGENT[conversation.provider] + '\'s history of this chat is not on this computer, so it cannot move.' });
    return null;
  }

  return {
    // What a page shows before and during a move: whether the chat can go and about how much it is; once paused, where it
    // was going and how long ago its last piece went out (quiet, ms; null: nothing has carried it since P9 started).
    // carry: the page carrying that move is there still, though no piece goes out while the other machine's files sync.
    async moveState(id, carry) {
      await recovered;
      const conversation = ID.test(id) && row(id);
      if (!conversation) return refused(404, 'unknown-conversation');
      if (conversation.state === 'moving') {
        const kept = moveOf(id);
        if (carry && carry === kept?.move) lastPiece.set(id, Date.now());
        const at = lastPiece.get(id);
        return { status: 200, state: 'moving', move: kept?.move ?? null, to: kept?.to ?? null, quiet: at === undefined ? null : Date.now() - at };
      }
      const why = await stays(conversation);
      if (why) return { status: 200, state: conversation.state, no: why.message ?? why.error };
      const events = db.prepare('SELECT COALESCE(SUM(length(CAST(data AS BLOB)) + 60), 0) AS n FROM events WHERE conversation = ?').get(id).n;
      return { status: 200, state: conversation.state, bytes: events + (await stat(await transcriptOf(conversation.session, conversation.provider))).size,
        ...(path.isAbsolute(conversation.folder ?? '') && { folder: conversation.folder, bypassFolderReview: bypassMode(id) }) };
    },
    // to: the linked machine a page carries the chat to. None: the desktop's own mover, over ssh.
    async sendAway(id, { to } = {}) {
      if (to !== undefined && (!ID.test(to?.machineId ?? '') || !nameOk(to?.name))) return refused(400, 'request-refused');
      await recovered;
      if (ID.test(id)) await idleDone(id); // #654: an archive's idle stop still running ends first, not a 409 stopping
      const conversation = ID.test(id) && row(id);
      if (!conversation) return refused(404, 'unknown-conversation');
      const why = await stays(conversation);
      if (why) return why;
      // A paused move goes on to the machine it started for: that one may have the chat already.
      const paused = conversation.state === 'moving' ? moveOf(id) ?? { to: null } : null; // no record: an older P9 froze it
      if (paused && (paused.to?.machineId ?? null) !== (to?.machineId ?? null)) return refused(409, 'moving-elsewhere', { message: paused.to
        ? 'This chat is paused on its way to ' + paused.to.name + '. Continue that move, or keep the chat here first.'
        : 'This chat is paused on its way to the remote it was sent to over SSH. Finish that move on the computer that started it.' });
      stillAuthorized();
      // moving already: a retry after a lost answer; the chat is frozen and nothing has changed since.
      if (conversation.state !== 'moving') {
        if (!['idle', 'running', 'stopped'].includes(conversation.state)) return refused(409, conversation.state, { message: 'The chat is ' + conversation.state + '. Try again in a moment.' });
        const result = await stopConversation(id);
        if (result !== 'stopped') return { status: 500, result };
        stillAuthorized();
        keepMove(id, { move: randomUUID(), to: to ? { machineId: to.machineId, name: to.name } : null });
        // A prompt that came in once the Stop finished wins: the chat is in a turn again, and stays here. So does a switch
        // to another agent meanwhile: the session checked above is no longer the chat's.
        if (!db.prepare("UPDATE conversations SET state = 'moving' WHERE id = ? AND state = 'stopped' AND provider = ? AND session = ?").run(id, conversation.provider, conversation.session).changes) { dropPref.run('move:' + id); return refused(409, 'turn-running', { message: BUSY }); }
        emit(id, 'moving', to && { host: to.name, machine: to.machineId });
      } else if (!paused.move) keepMove(id, { move: randomUUID(), to: null });
      lastPiece.set(id, Date.now());
      // Another page may keep the chat here while this is read; its staged file goes with that.
      const { move } = moveOf(id), given = () => moveOf(id)?.move !== move;
      try {
        // U4: a chat outside the workspace names its files from its own folder; the desktop says where they land.
        const files = await edited(id, path.isAbsolute(conversation.folder ?? '') ? cwdOf(conversation) : workspace);
        if (!files) { unfreeze(id); dropPref.run('move:' + id); emit(id, 'move-failed', { message: 'This chat changed more than ' + MAX_FILES + ' files; P9 cannot check them all on the remote.' }); return refused(409, 'too-many-files'); }
        await mkdir(moves, { recursive: true, mode: 0o700 });
        // The history the server shows, without this computer's own move events or its pin (O305: the pin is kept in prefs, which stay here).
        const lines = [];
        for (const event of db.prepare("SELECT type, data, at FROM events WHERE conversation = ? AND type NOT IN ('moving', 'moved', 'move-failed', 'pinned') ORDER BY cursor").iterate(id)) {
          try { lines.push(JSON.stringify({ type: event.type, at: event.at, data: JSON.parse(event.data) })); } catch {}
        }
        await writeFile(staged(id + '.events'), lines.join('\n') + '\n', { mode: 0o600 });
        const transcript = await transcriptOf(conversation.session, conversation.provider);
        const part = async (file) => ({ bytes: (await stat(file)).size, sha256: await sha256(file) });
        // Codex: where the rollout goes on the server, the same day folder and name (no path of this computer's).
        const rollout = conversation.provider === 'codex' ? path.relative(codexSessions(), transcript).split(path.sep).join('/') : undefined;
        // The quick note is not an event, so it travels beside them.
        const note = ledger.quickNote(id).text, notes = chatNotes.carry(id); // and the agent's own notes file
        const parts = { transcript: await part(transcript), events: await part(staged(id + '.events')) };
        // A move begun since then has its own staged file.
        if (given()) {
          if (row(id)?.state !== 'moving') await rm(staged(id + '.events'), { force: true });
          return refused(409, 'not-moving');
        }
        return { status: 200, move, provider: conversation.provider, ...(note && { note }), ...(notes && { notes }), ...(rollout && { rollout }), session: conversation.session, title: conversation.title, folder: conversation.folder, created: conversation.created, from: cwdOf(conversation), parts, ...files, ...(bypassMode(id) && { bypassFolderReview: true }) };
      } catch (error) { if (given()) return refused(409, 'not-moving'); console.error(JSON.stringify({ event: 'P9_MOVE_STAGE_FAILED', code: error.code })); return refused(500, 'move-stage-failed'); }
    },
    // One piece of a frozen chat's transcript or history, base64.
    // size: how much at most; a page on a slow link asks for less than PIECE.
    async part(id, kind, offset, move, size = PIECE) {
      const conversation = ID.test(id) && row(id);
      if (!conversation || conversation.state !== 'moving') return refused(409, 'not-moving');
      if (!KINDS.includes(kind) || !Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(size) || size < 1 || size > PIECE) return refused(400, 'request-refused');
      const mine = () => { const kept = moveOf(id); return !kept?.to || kept.move === move; };
      if (!mine()) return refused(409, 'other-move');
      const file = kind === 'events' ? staged(id + '.events') : await transcriptOf(conversation.session, conversation.provider);
      const handle = file && await open(file, 'r').catch(() => null);
      if (!handle) return refused(409, 'move-stage-missing');
      try {
        const buffer = Buffer.alloc(size), { bytesRead } = await handle.read(buffer, 0, size, offset);
        // The move may have been given up while this was read: then the piece stays here.
        if (!mine() || row(id)?.state !== 'moving') return refused(409, 'other-move');
        lastPiece.set(id, Date.now());
        return { status: 200, bytes: bytesRead, data: buffer.subarray(0, bytesRead).toString('base64') };
      } finally { await handle.close(); }
    },
    // ok: the server has the chat, so this copy is moved for good. Not ok: the server refused it, so the chat runs here again.
    // A page's move names itself (move), and the machine's name is the one kept when it started. It may bring the chat back
    // here only once the other machine said it does not have the chat and never will (dead, from its cancel).
    // page: a signed-in page asks. A move the desktop started over ssh is the desktop's to settle.
    async moved(id, body, page = false) {
      const conversation = ID.test(id) && row(id);
      if (!conversation) return refused(404, 'unknown-conversation');
      const kept = moveOf(id), to = kept?.to;
      if (typeof body?.ok !== 'boolean' || badMove(body.move) || (body.move === undefined && (typeof body.host !== 'string' || !HOST.test(body.host)))
          || (body.message !== undefined && (typeof body.message !== 'string' || body.message.length > 600))) return refused(400, 'request-refused');
      if (conversation.state === 'moved' && body.ok) return { status: 200, ok: true };
      if (conversation.state !== 'moving') return refused(409, 'not-moving');
      if (page && !to) return refused(409, 'other-move');
      if (to ? body.move !== kept.move : body.move !== undefined && body.move !== kept?.move) return refused(409, 'other-move');
      if (to && !body.ok && body.dead !== true) return refused(409, 'may-be-there', { message: to.name + ' may have this chat already.' });
      stillAuthorized();
      const host = to?.name ?? body.host, where = { ...(host && { host }), ...(to && { machine: to.machineId }) };
      if (body.ok) { db.prepare("UPDATE conversations SET state = 'moved' WHERE id = ?").run(id); emit(id, 'moved', where); }
      else { unfreeze(id); emit(id, 'move-failed', { ...where, ...(body.message && { message: body.message }) }); }
      dropPref.run('move:' + id);
      lastPiece.delete(id);
      await rm(staged(id + '.events'), { force: true });
      return { status: 200, ok: true };
    },

    // The receiving daemon. A piece is appended only at the exact size so far; 409 with that size lets a lost answer resume.
    async take(id, body) {
      if (!ID.test(id) || !KINDS.includes(body?.kind) || !Number.isSafeInteger(body.offset) || body.offset < 0
          || typeof body.data !== 'string' || body.data.length > Math.ceil(PIECE / 3) * 4 || !/^[A-Za-z0-9+/]*={0,2}$/.test(body.data) || badMove(body.move)) return refused(400, 'request-refused');
      if (!moves) return refused(503, 'move-unavailable');
      if (row(id)) return refused(409, row(id).state === 'moved' ? 'moved-away' : 'already-here');
      if (dead(body.move)) return refused(409, 'move-ended');
      // An abandoned upload (moves/in-<id>.*, up to 512 MiB per kind) goes with Cancel, a later land of the same id, or the sweep.
      const file = staged('in-' + id + '.' + body.kind);
      if (appending.has(file)) return refused(409, 'busy');
      appending.add(file);
      try {
        await mkdir(moves, { recursive: true, mode: 0o700 });
        const size = (await stat(file).catch(() => null))?.size ?? 0, bytes = Buffer.from(body.data, 'base64');
        if (body.offset !== size) return refused(409, 'offset', { size });
        if (size + bytes.length > MAX_PART) return refused(413, 'move-too-large');
        stillAuthorized();
        await appendFile(file, bytes, { mode: 0o600 });
        return { status: 200, size: size + bytes.length };
      } finally { appending.delete(file); }
    },
    // Cancel during the upload: what the server has of it goes at once. A chat already here is not touched.
    // Named apart from chat.mjs's cancel (a turn's), which this object is spread beside.
    // With the move's id, that move can never land here again, even from a page that wakes up later: dead says so.
    async cancelUpload(id, { move } = {}) {
      if (!ID.test(id) || badMove(move)) return refused(400, 'request-refused');
      if (!moves) return refused(503, 'move-unavailable');
      const here = row(id);
      if (here && (!move || here.state !== 'moved' || landedBy(id, move))) return refused(409, 'already-here');
      stillAuthorized();
      if (move) setPref.run('move-dead:' + move, JSON.stringify({ chat: id, at: Date.now() }));
      const files = KINDS.map((kind) => staged('in-' + id + '.' + kind)), busy = files.some((file) => appending.has(file));
      if (busy && !move) return refused(409, 'busy');
      // A piece still being written keeps its file for the sweep.
      if (!busy) await Promise.all(files.map((file) => rm(file, { force: true })));
      return { status: 200, cancelled: true, ...(move && { dead: true }) };
    },
    sweep,
    async land(id, body, device = '', transferApproved = async () => false) {
      const part = (value) => value && Number.isSafeInteger(value.bytes) && value.bytes >= 0 && value.bytes <= MAX_PART && HASH.test(value.sha256);
      // Codex (item 10): a provider of the two, and its rollout's day folder and name, which must name this session.
      const provider = body?.provider ?? 'claude';
      if (!AGENT[provider] || (provider === 'codex' ? typeof body.rollout !== 'string' || ROLLOUT.exec(body.rollout)?.[4] !== body.session : body.rollout !== undefined)) return refused(400, 'request-refused');
      if (!ID.test(id) || !ID.test(body?.session ?? '') || typeof body.title !== 'string' || body.title.length > 120 || typeof body.folder !== 'string' || body.folder.length > 4096 || body.folder.includes('\0')
          || (body.note !== undefined && (typeof body.note !== 'string' || body.note.length > NOTE_MAX)) || (body.notes !== undefined && !chatNotes.fits(body.notes)) || !fromOk(body.from) || !Number.isSafeInteger(body.created) || !KINDS.every((kind) => part(body.parts?.[kind]))
          || badMove(body.move) || !Array.isArray(body.files) || body.files.length > MAX_FILES || !body.files.every((f) => relative(f?.path) && (f.sha256 === null || HASH.test(f.sha256)))) return refused(400, 'request-refused');
      if (!moves) return refused(503, 'move-unavailable');
      // The copy left behind when this chat moved away from here is not the chat: answering "already here" would leave no live
      // one. Unless this very move brought it: then it was here, and has gone on from here.
      const taken = (it) => (it.session !== body.session ? refused(409, 'id-taken') : it.state === 'moved' && !landedBy(id, body.move) ? refused(409, 'moved-away') : { status: 200, already: true });
      const here = row(id);
      if (here) return taken(here);
      if (dead(body.move)) return refused(409, 'move-ended');
      if (db.prepare('SELECT 1 FROM conversations WHERE session = ?').get(body.session)) return refused(409, 'session-here');
      // A move confirmation binds the destination directory identity. The receipt stays here,
      // and is tied to the authenticated surface and this exact chat and move.
      let base = workspace, folder = body.folder, outside = null;
      if (path.isAbsolute(folder)) {
        const real = await realpath(folder).catch(() => null);
        outside = real && await outsideFolder(real);
        if (!outside) return refused(409, 'folder-missing', { folder });
        base = folder = outside.folder;
        const key = JSON.stringify([device, id, body.move]);
        if (body.folderReview === true) {
          if (!ID.test(body.move ?? '')) return refused(400, 'request-refused');
          const now = Date.now();
          for (const [each, saved] of folderReviews) if (saved.until <= now) folderReviews.delete(each);
          const token = randomUUID();
          stillAuthorized();
          folderReviews.set(key, { ...outside, token, until: now + FOLDER_REVIEW_MS });
          const approved = !device && body.transferTicket && await transferApproved(folder, body.transferTicket, id);
          return { status: 200, folder, wide: outside.wide, wideKind: outside.wideKind, machine: os.hostname(), token, ...(approved && { approved: true }) };
        }
        const saved = folderReviews.get(key);
        if (!saved || saved.token !== body.folderToken || saved.until <= Date.now() || saved.folder !== folder || saved.identity !== outside.identity)
          return refused(409, 'folder-confirmation-required', { folder });
      } else if (!await listDirectory(workspace, folder).then(() => true, () => false)) return refused(409, 'folder-missing', { folder });
      const files = Object.fromEntries(KINDS.map((kind) => [kind, staged('in-' + id + '.' + kind)]));
      if (body.check !== true) for (const kind of KINDS) {
        const size = (await stat(files[kind]).catch(() => null))?.size ?? 0;
        if (size !== body.parts[kind].bytes || await sha256(files[kind]).catch(() => null) !== body.parts[kind].sha256) {
          // A wrong piece cannot be fixed by appending: start the upload again.
          await Promise.all(KINDS.map((k) => rm(files[k], { force: true })));
          return refused(409, 'upload-mismatch');
        }
      }
      // Syncthing (or whatever syncs the workspace) may still be on its way: every file the chat changed must be the same here.
      const root = await realpath(base), behind = [];
      for (const file of body.files) {
        const full = path.join(base, file.path), real = await realpath(full).catch(() => null);
        const same = file.sha256 === null ? !(await stat(full).catch(() => null))
          : !!real && !path.relative(root, real).startsWith('..') && !path.isAbsolute(path.relative(root, real)) && await fileHash(real) === file.sha256;
        if (!same) behind.push(file.path);
      }
      if (behind.length) return refused(409, 'files-not-synced', { files: behind.slice(0, 5), count: behind.length });
      if (body.check === true) return { status: 200, fits: true }; // asked before the pieces go out: the folder and files are right here
      // History lines: a short event type, a time and a JSON object; stored as data, never run.
      const events = [];
      for (const line of (await readFile(files.events, 'utf8')).split('\n')) {
        if (!line) continue;
        let event;
        try { event = JSON.parse(line); } catch { return refused(400, 'events-refused'); }
        if (typeof event?.type !== 'string' || !/^[a-z][a-z-]{0,39}$/.test(event.type) || !Number.isSafeInteger(event.at) || !event.data || typeof event.data !== 'object') return refused(400, 'events-refused');
        // #601 r1 (O293): the other computer's unused-chats check is its own; here it would read as a check that just ran.
        if (event.type === 'archived') delete event.data.auto;
        events.push(event);
      }
      const cwd = path.isAbsolute(folder) ? folder : folder ? path.join(workspace, folder) : workspace;
      // The transcript goes where Claude Code keeps this folder's sessions, a rollout in the same day folder Codex had it in.
      // One already here for this session is never replaced.
      const existing = await transcriptOf(body.session, provider);
      if (outside && (await outsideFolder(folder))?.identity !== outside.identity) return refused(409, 'folder-confirmation-required', { folder });
      stillAuthorized();
      if (existing && await sha256(existing) !== body.parts.transcript.sha256) return refused(409, 'session-here');
      const target = provider === 'codex' ? path.join(codexSessions(), ...body.rollout.split('/')) : path.join(projects(), projectFolder(cwd), body.session + '.jsonl');
      if (!existing) {
        const folder = path.dirname(target);
        await mkdir(folder, { recursive: true, mode: 0o700 });
        await copyFile(files.transcript, target + '.p9-tmp');
        await chmod(target + '.p9-tmp', 0o600);
        await rename(target + '.p9-tmp', target);
      }
      // Synchronous from here: no other request can add this chat in between.
      if (row(id)) return taken(row(id));
      if (dead(body.move)) {
        if (!existing) await rm(target, { force: true }); // left here, it would refuse this chat's next move as session-here
        return refused(409, 'move-ended');
      }
      stillAuthorized();
      const insert = db.prepare('INSERT INTO events (conversation, type, data, at) VALUES (?, ?, ?, ?)');
      db.exec('BEGIN');
      try {
        db.prepare("INSERT INTO conversations (id, provider, title, session, state, created, folder) VALUES (?, ?, ?, ?, 'stopped', ?, ?)")
          .run(id, provider, body.title, body.session, body.created, folder);
        for (const event of events) insert.run(id, event.type, JSON.stringify(event.data), event.at);
        if (body.note) ledger.setQuickNote(id, body.note);
        if (body.move) setPref.run('move-landed:' + id, body.move);
        if (outside) setPref.run('outside:' + id, JSON.stringify(outside));
        db.exec('COMMIT');
      } catch (error) { db.exec('ROLLBACK'); throw error; }
      if (body.notes) chatNotes.land(id, body.notes);
      emit(id, 'moved-in', { from: body.from, to: cwd });
      await Promise.all(KINDS.map((kind) => rm(files[kind], { force: true })));
      return { status: 200, conversation: id };
    },
  };
}

// The first prompt after a move: the transcript names this chat's old folder, so the agent is told where it is now.
// The old folder is the sender's word, checked by land (fromOk) and again here for a row stored before that check.
// chat.mjs keeps the note in the message's user event, so the history shows what the agent was told.
export function movedNote(db, id) {
  const last = db.prepare("SELECT type, data FROM events WHERE conversation = ? AND type IN ('moved-in', 'user') ORDER BY cursor DESC LIMIT 1").get(id);
  if (last?.type !== 'moved-in') return null;
  let data;
  try { data = JSON.parse(last.data); } catch { return null; }
  if (!fromOk(data?.from) || typeof data.to !== 'string' || data.from === data.to) return null;
  return `[P9: this chat moved here from another computer. Its working folder there was ${data.from}; here it is ${data.to}. `
    + `A path under ${data.from} is at the same place under ${data.to}.]\n\n`;
}

// O10: the next prompt after a failed Send to remote. Asked why a send failed, an agent that did not know P9 moves chats
// blamed git and cloud sessions and offered to push the folder to GitHub. It is told what P9 did and what P9 said, once:
// a later message (not a slash command, which carries no note) has had it. message is desktop main's own text (moved, at
// most 600), host passed HOST there; a page's move (machine) names a linked machine, whose name passed nameOk.
export function failedMoveNote(db, id) {
  const last = db.prepare("SELECT type, data FROM events WHERE conversation = ? AND (type = 'move-failed' OR (type = 'user' AND json_valid(data) AND data ->> '$.command' IS NULL)) ORDER BY cursor DESC LIMIT 1").get(id);
  if (last?.type !== 'move-failed') return null;
  let data;
  try { data = JSON.parse(last.data); } catch { return null; }
  const page = ID.test(data?.machine ?? ''), named = page ? nameOk(data.host) : typeof data?.host === 'string' && HOST.test(data.host), to = named ? ' to ' + data.host : '';
  const said = typeof data?.message === 'string' && data.message ? ' P9 said: "' + data.message.slice(0, 600) + '"' : '';
  return `[P9: the user pressed Send to remote, P9's own button that moves this chat${to}, their other computer, ${page ? 'through the page they have open' : 'over SSH'}. `
    + `The move did not finish, and the chat stayed on this computer as it was.${said} This was P9's move of the chat, not git, GitHub or a cloud session. `
    + `If the user asks why it failed, tell them what P9 said; pressing Send to remote again tries the move again.]\n\n`;
}
