// The daemon's durable record (sqlite, in the 0700 state home): chat events with monotonic cursors, conversations,
// and operation IDs. Every mutation carries an operation ID bound to its login and payload; a retry gets the stored
// reply, an ID whose first attempt never finished gets "outcome unknown", and nothing runs twice.
import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, linkSync, readdirSync, readFileSync, renameSync, rmSync, statfsSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { RAISE, LINK_PREVIEW_ROUTE } from '../../packages/protocol/index.mjs';
import { checkpoint } from './checkpoint.mjs';
import { agentKey } from './agents.mjs';

// The schedules' table (schedules.mjs) as a chat's delete needs it. Here, as p9 doctor ships this file without that one.
// Who a row is kept by (owner): a chat's id, the row its agent set, or USER and that id, the person's own for that chat.
export const USER = 'user:';
export const homeOf = (owner) => (owner.startsWith(USER) ? owner.slice(USER.length) : owner);
const table = (db) => db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'schedules'").get(); // none in a ledger no daemon has opened yet
// Each row's two chats: the one that keeps it and the one it sends to (a job: neither is a chat's id).
export const ends = (db) => (table(db) ? db.prepare('SELECT owner, chat FROM schedules').all().map((r) => [homeOf(r.owner), r.chat]) : []);
export const hasOwned = (db, id) => Boolean(table(db) && db.prepare('SELECT 1 FROM schedules WHERE owner IN (?, ?) LIMIT 1').get(id, USER + id));
// A chat deleted for good takes the rows it keeps, whichever chat they send to, in the delete's own transaction
// (remove). Another chat's row to it is that chat's, and stays.
function dropOwned(db, id) {
  if (table(db)) db.prepare('DELETE FROM schedules WHERE owner IN (?, ?)').run(id, USER + id);
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const WEEK = 7 * 24 * 3600 * 1000;
// Rows are kept forever, so a remote device gets a rate: 600 new operation IDs an hour (10 a minute sustained).
// ponytail: an hourly cap per device bounds growth to ~0.8 GB a device a year at worst; add pruning if that ever matters.
const REMOTE_OPS_PER_HOUR = 600;
const READ_POST = /^\/chat\/[^/]+\/found-piece$/;

// Schema versions: MIGRATIONS[n] takes the ledger from version n to n + 1 (version 0 is every pre-release file, which
// has the same tables). Append a step; never edit a shipped one.
export const MIGRATIONS = [`
    CREATE TABLE IF NOT EXISTS events (cursor INTEGER PRIMARY KEY AUTOINCREMENT, conversation TEXT NOT NULL, type TEXT NOT NULL, data TEXT NOT NULL, at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS conversations (id TEXT PRIMARY KEY, provider TEXT NOT NULL, title TEXT NOT NULL, session TEXT, state TEXT NOT NULL, created INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS operations (id TEXT PRIMARY KEY, login TEXT NOT NULL, fingerprint TEXT NOT NULL, state TEXT NOT NULL, status INTEGER, body TEXT, at INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS operations_login_at ON operations (login, at);`,
  // 2: a chat's folder, workspace-relative ('' is the workspace; threat model row 24).
  `ALTER TABLE conversations ADD COLUMN folder TEXT NOT NULL DEFAULT '';`,
  // 3 (N1): a chat's project, the id the user put it in (NULL is a general chat, as every chat before this step), and
  // its archive flag (archived chats are hidden, not deleted).
  `ALTER TABLE conversations ADD COLUMN project TEXT; ALTER TABLE conversations ADD COLUMN archived INTEGER NOT NULL DEFAULT 0;`,
  // 4 (A7 Delegate): the chat that started this one through open_chat (NULL: the user did), and the name that chat
  // gave it, one per parent, so the same open_chat sent twice makes one chat.
  `ALTER TABLE conversations ADD COLUMN parent TEXT; ALTER TABLE conversations ADD COLUMN key TEXT;
    CREATE UNIQUE INDEX IF NOT EXISTS conversations_parent_key ON conversations (parent, key) WHERE key IS NOT NULL;`];
export const SCHEMA = MIGRATIONS.length;
const backupOf = (file, version) => `${file}.v${version}.bak`;
const replaceWith = (file, copy) => {
  for (const extra of ['-wal', '-shm']) rmSync(file + extra, { force: true });
  copyFileSync(copy, file + '.restoring');
  renameSync(file + '.restoring', file);
};

// Rollback (daemon stopped): the newest <file>.v<N>.bak this build can open (N <= SCHEMA; N names the schema before
// that migration, release r1 R1-8) replaces the ledger; the current file is kept beside it as
// <file>.rolled-back-<time>, so a rollback can itself be undone. Returns the backup used, or null when there is none.
// Release r2: a file this build already opens is not rolled back (state-current; R2-2). The copy is staged and
// lands by one rename, so p9.db is never missing part way (R2-4). Phones revoked in the current file stay revoked
// and every session is dropped (R2-2); a current file that cannot be read revokes every phone in the copy.
export function rollbackLedger(file) {
  const directory = path.dirname(file), base = path.basename(file);
  let current = null;
  try {
    const db = new DatabaseSync(file, { open: existsSync(file) });
    try {
      const version = db.prepare('PRAGMA user_version').get().user_version;
      if (version <= SCHEMA) throw Object.assign(new Error(`state-current: ${file} is schema ${version}; this build opens it, so there is nothing to roll back`), { current: true });
      db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
      current = db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE name = 'devices'").get().n
        ? db.prepare("SELECT id FROM devices WHERE state = 'revoked'").all().map(({ id }) => id) : [];
    } finally { db.close(); }
  } catch (error) { if (error.current) throw error; }
  const backups = readdirSync(directory).map((name) => name.match(/^(.+)\.v(\d+)\.bak$/)).filter((m) => m && m[1] === base && Number(m[2]) <= SCHEMA)
    .sort((a, b) => Number(b[2]) - Number(a[2]));
  if (!backups.length) return null;
  const backup = path.join(directory, backups[0][0]), kept = file + '.rolled-back-' + Date.now(), staged = file + '.restoring';
  copyFileSync(backup, staged);
  const copy = new DatabaseSync(staged);
  try {
    if (copy.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE name = 'devices'").get().n) {
      const revoke = copy.prepare("UPDATE devices SET state = 'revoked' WHERE id = ?");
      if (current) for (const id of current) revoke.run(id); else copy.prepare("UPDATE devices SET state = 'revoked'").run();
      copy.exec('DELETE FROM sessions');
    }
  } finally { copy.close(); }
  if (existsSync(file)) linkSync(file, kept);
  for (const extra of ['-wal', '-shm']) rmSync(file + extra, { force: true });
  rmSync(file + '.migrating', { force: true });  // a rollback replaces whatever a dead migration left
  renameSync(staged, file);
  return backup;
}

// Before a migration the ledger is copied (VACUUM INTO: a consistent copy even with a live WAL) to <file>.v<old>.bak,
// then a <file>.migrating marker naming that copy is written. A start that finds the marker (the last migration died
// part way) restores the copy first. A file newer than this build is refused, never opened for writing.
// steps: test hook to stand in for a later build's longer migration list.
// The event types the phone draws as a block of their own (P20's tail read counts them).
const BLOCKS = new Set(['user', 'approval', 'answered', 'question', 'error', 'steer-lost', 'interrupted', 'exited', 'stopped']);
const COMMANDS = '"sessionUpdate":"available_commands_update"';
// The one rule for an open ask (events a): an approval or question asked since the chat's last end and not answered since,
// both read up to the cursor upto when one is given. The chat list's waiting (chat.mjs) and the tail read use it.
// ends: the events that close an ask; a restart's come-back (chat.mjs comeBack) asks of the last turn instead ('user').
const ENDS = "'turn-end', 'interrupted', 'exited', 'stopped', 'closed', 'error'";
export const openAsk = (chat, upto, ends = ENDS) => `a.conversation = ${chat} AND a.type IN ('approval', 'question')
  AND a.cursor > COALESCE((SELECT cursor FROM events WHERE conversation = ${chat} AND type IN (${ends})${upto ? ` AND cursor <= ${upto}` : ''} ORDER BY cursor DESC LIMIT 1), 0)
  AND NOT EXISTS (SELECT 1 FROM events b WHERE b.conversation = ${chat} AND b.type = 'answered' AND b.cursor > a.cursor${upto ? ` AND b.cursor <= ${upto}` : ''}
    AND json_extract(b.data, '$.request') = json_extract(a.data, '$.request'))`;
// O249: an update's image blocks in one fixed order (its content, or each content item's content), each given to fn with
// its index; parsed() and chat.shot() walk the same order, so a place names the same picture.
export const eachImage = (update, fn) => {
  let n = 0; const one = (b) => (b?.type === 'image' ? fn(b, n++) : b);
  if (Array.isArray(update?.content)) return { ...update, content: update.content.map((i) => (i?.type === 'content' ? { ...i, content: one(i.content) } : one(i))) };
  return update?.content?.type === 'image' ? { ...update, content: one(update.content) } : update;
};
// An event as a reader that asks for places gets it (chat.events with shots): each image its place (shot: "cursor/n"), not
// its data, fetched when seen (/chat/:id/shots), so a chat of screenshots loads as fast as one without. A reader that does not
// ask (a window older than this) gets the data, as before. The stored row keeps the data.
export const placed = (e) => {
  if (e.type !== 'update') return e;
  let any = false; const data = eachImage(e.data, ({ data: _, ...b }, n) => { any = true; return { ...b, shot: e.cursor + '/' + n }; });
  return any ? { ...e, data } : e;
};
const parsed = (row) => {
  try { return { ...row, data: JSON.parse(row.data) }; }
  catch { return { ...row, type: 'invalid', data: { error: 'malformed-event' } }; }
};

// An older file has auto_vacuum off, and switching it on takes a full copy. It is made at a start once the old-chat
// cleanup (retention.mjs) has freed a good part of the file, so it copies only what is kept: VACUUM INTO a file beside
// it (the pending auto_vacuum carries over; no temp copy, no WAL), then a rename over the ledger. A crash before the
// rename leaves the ledger as it was. Skipped, never failing the start, when the disk lacks room for the copy; the
// next start tries again. True when the file was replaced (the caller opens it again).
function compact(db, file) {
  if (file === ':memory:' || db.prepare('PRAGMA auto_vacuum').get().auto_vacuum !== 0) return false;
  const { page_count: pages } = db.prepare('PRAGMA page_count').get(), { freelist_count: free } = db.prepare('PRAGMA freelist_count').get();
  if (free * 4 < pages) return false;
  const copy = file + '.compact';
  try {
    rmSync(copy, { force: true });
    const kept = (pages - free) * db.prepare('PRAGMA page_size').get().page_size, disk = statfsSync(path.dirname(file));
    if (disk.bavail * disk.bsize < kept * 1.5) return false;
    db.exec(`PRAGMA auto_vacuum = INCREMENTAL; VACUUM INTO '${copy.replaceAll("'", "''")}'`);
    // Another connection on the file would keep its WAL from being merged: then the old file stays as it is.
    if (db.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get().busy) { rmSync(copy, { force: true }); return false; }
    db.close();
    for (const extra of ['-wal', '-shm']) rmSync(file + extra, { force: true }); // the old file's (merged, empty), never the copy's
    renameSync(copy, file);
    return true;
  } catch (error) {
    rmSync(copy, { force: true });
    console.error(JSON.stringify({ event: 'P9_LEDGER_COMPACT_SKIPPED', error: String(error?.message ?? error) }));
    return !db.isOpen;
  }
}

// The longest quick note, in UTF-16 units, as a textarea's maxLength counts them.
export const NOTE_MAX = 20000;
export const FULL = 500; // the most events one read of the feed brings

export function openLedger(file, { steps = MIGRATIONS, crashAfter } = {}) {
  const marker = file + '.migrating';
  if (file !== ':memory:' && existsSync(marker)) { replaceWith(file, readFileSync(marker, 'utf8')); rmSync(marker); }
  const db = new DatabaseSync(file);
  const version = db.prepare('PRAGMA user_version').get().user_version;
  if (version > steps.length) { db.close(); throw new Error(`state-schema-newer: ${file} is schema ${version}; this build reads up to ${steps.length}. Install the newer P9, or roll back its state (scripts/rollback.mjs).`); }
  // WAL with synchronous = NORMAL: every commit survives a process crash or SIGKILL (the WAL is appended before the commit
  // returns; session-durability.test checks it); only a power cut or OS crash can lose the last transactions, which SECURITY.md
  // puts out of scope. FULL fsynced the WAL on every commit, and chat.mjs commits once per streamed chunk on the event-loop
  // thread, so a streaming reply stalled every request and terminal once per chunk (review 2026-11-03).
  // O306: busy_timeout, so a write lock another connection holds for a moment is waited out (up to 1 s, as memory.mjs's store),
  // not a failed write: with none, a message was refused and a worker's turn never ended.
  // A new file hands freed pages back to the disk a few at a time (retention.mjs); this must be set before its first table.
  if (!version && !db.prepare("SELECT COUNT(*) AS n FROM sqlite_master").get().n) db.exec('PRAGMA auto_vacuum = INCREMENTAL');
  db.exec('PRAGMA busy_timeout = 1000; PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;');
  if (version === steps.length && compact(db, file)) return openLedger(file, { steps, crashAfter });
  if (version < steps.length) {
    // A new, empty file has nothing to lose; any file that already holds the tables is copied first.
    if (file !== ':memory:' && db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'table'").get().n) {
      rmSync(backupOf(file, version) + '.tmp', { force: true });
      db.exec(`VACUUM INTO '${(backupOf(file, version) + '.tmp').replaceAll("'", "''")}'`);
      renameSync(backupOf(file, version) + '.tmp', backupOf(file, version));
      writeFileSync(marker + '.tmp', backupOf(file, version));
      renameSync(marker + '.tmp', marker);
    }
    db.exec('BEGIN');
    for (let step = version; step < steps.length; step += 1) {
      db.exec(steps[step]);
      if (crashAfter === step) process.exit(70);  // test hook: die mid-migration, after a step, before the commit
    }
    db.exec(`PRAGMA user_version = ${steps.length}; COMMIT`);
    rmSync(marker, { force: true });
  }
  // Operation IDs are never forgotten: after a week only the stored reply is dropped, so a later retry is refused
  // (operation-expired) instead of running again. A row is an ID and a hash, about 150 bytes.
  // Again each day for a daemon that runs for weeks (finding 19); a timer that finds the database closed stops itself.
  const expire = () => db.prepare("UPDATE operations SET state = 'expired', body = NULL WHERE at < ? AND state != 'expired'").run(Date.now() - WEEK);
  expire();
  const daily = setInterval(() => { try { expire(); } catch { clearInterval(daily); } }, 24 * 3600 * 1000).unref();
  // E2: one chat's events (or a few chats') without reading the rest. An index, not a schema change: an older build
  // opens the file unchanged and SQLite keeps the index up to date for it, so it stays outside MIGRATIONS.
  db.exec('CREATE INDEX IF NOT EXISTS events_conversation ON events (conversation, cursor)');
  db.exec("CREATE INDEX IF NOT EXISTS events_user ON events (conversation, cursor) WHERE type = 'user'"); // O304: the list's sent and said read only these
  // The list's raised reads only these. A new name for each change of RAISE (an older build makes its own again on open).
  db.exec('DROP INDEX IF EXISTS events_raise');
  db.exec(`CREATE INDEX IF NOT EXISTS events_raise2 ON events (conversation, cursor) WHERE type IN (${RAISE.map((t) => `'${t}'`).join(', ')})`);
  db.exec("CREATE INDEX IF NOT EXISTS events_held ON events (conversation, cursor) WHERE type = 'held'"); // O304: said counts a held message from its send
  db.exec("CREATE INDEX IF NOT EXISTS events_handoff ON events (conversation, cursor) WHERE type IN ('handed-off', 'taken-back')"); // chat.mjs handedOff on every prompt
  db.exec("CREATE INDEX IF NOT EXISTS events_switched ON events (conversation, cursor) WHERE type = 'switched'"); // chat.mjs switchedAt on every prompt
  // The chat list's "renamed?" check reads only these rows. Without the index, its EXISTS walks every event of each chat
  // never renamed, a full-ledger scan on the daemon's one thread every time anything lists the chats.
  db.exec("CREATE INDEX IF NOT EXISTS events_renamed ON events (conversation) WHERE type = 'renamed'");
  // opening a chat (tail() below) read four things by walking every event of the chat, slow on a long chat. Each has its own small index now; each query keeps its WHERE terms word for word so SQLite uses it.
  db.exec("CREATE INDEX IF NOT EXISTS events_kept ON events (conversation, cursor) WHERE type IN ('card', 'unpin', 'config')");
  db.exec("CREATE INDEX IF NOT EXISTS events_held_all ON events (conversation, cursor) WHERE type IN ('held', 'held-text')");
  db.exec("CREATE INDEX IF NOT EXISTS events_ask ON events (conversation, cursor) WHERE type = 'ask'"); // project-memory.mjs sources, as a turn ends
  db.exec("CREATE INDEX IF NOT EXISTS events_asks ON events (conversation, cursor) WHERE type IN ('approval', 'question')");
  db.exec(`CREATE INDEX IF NOT EXISTS events_plan ON events (conversation, cursor) WHERE type = 'update' AND instr(data, '"sessionUpdate":"plan"') > 0`);
  // usage() reads only turn-end, usage, deleted, and usage_update (or malformed) updates; a partial index avoids a full-ledger scan on cold starts.
  db.exec(`CREATE INDEX IF NOT EXISTS events_usage ON events (cursor) WHERE type IN ('turn-end', 'usage', 'deleted') OR (type = 'update' AND (instr(data, 'usage_update') > 0 OR NOT json_valid(data)))`);
  // memory.mjs fast-forwards past chat content when capture is off by reading only lifecycle and memory control events.
  db.exec(`CREATE INDEX IF NOT EXISTS events_lifecycle ON events (cursor) WHERE type IN ('memory', 'created', 'project', 'deleted')`);
  // telemetry.mjs replays turn lifecycle and tool events without scanning millions of streamed text chunks.
  db.exec(`CREATE INDEX IF NOT EXISTS events_telemetry ON events (cursor) WHERE type IN ('turn-end', 'error', 'exited', 'interrupted', 'user', 'config', 'created', 'approval', 'question', 'answered', 'deleted') OR (type = 'update' AND (instr(data, '"tool_call"') > 0 OR (instr(data, '"tool_call_update"') > 0 AND (instr(data, '"completed"') > 0 OR instr(data, '"failed"') > 0))))`);
  // chat search's index (chat.mjs), one row per prompt or reply with its text in a trigram FTS table. Outside
  // MIGRATIONS like the indexes above: an older build leaves it alone and chat.mjs catches it up from search_state's cursor.
  // contentless: the text is not stored twice, only its trigrams; a delete takes those (forgetSearch below).
  db.exec(`CREATE TABLE IF NOT EXISTS search_sayings (id INTEGER PRIMARY KEY, conversation TEXT NOT NULL, lo INTEGER NOT NULL, hi INTEGER);
    CREATE INDEX IF NOT EXISTS search_sayings_conversation ON search_sayings (conversation);
    CREATE INDEX IF NOT EXISTS search_sayings_open ON search_sayings (conversation) WHERE hi IS NULL;
    CREATE VIRTUAL TABLE IF NOT EXISTS search_text USING fts5(text, tokenize = 'trigram', content = '', contentless_delete = 1);
    CREATE TABLE IF NOT EXISTS search_state (id INTEGER PRIMARY KEY CHECK (id = 1), cursor INTEGER NOT NULL)`);
  // A delete from search_text leaves SQLite's last insert rowid at an fts5 tombstone row's id (above 2^53), and node:sqlite
  // throws on every later run() of this connection until an insert sets it again: the chat's delete answered 500. An
  // insert into a temp table puts it back to a small number (resetRowid, also used by chat.mjs after its purge).
  db.exec('CREATE TEMP TABLE IF NOT EXISTS rowid_reset (x)');
  const resetRowid = () => db.exec('INSERT INTO temp.rowid_reset VALUES (NULL); DELETE FROM temp.rowid_reset');
  const forgetSearch = (id) => {
    // exec, not run(): run() reports that rowid and throws. The ids are integers from search_sayings, never outside text.
    const rows = db.prepare('SELECT id FROM search_sayings WHERE conversation = ?').all(id).map((r) => Number(r.id)).filter(Number.isSafeInteger);
    if (rows.length) { db.exec(`DELETE FROM search_text WHERE rowid IN (${rows.join(',')})`); resetRowid(); }
    db.prepare('DELETE FROM search_sayings WHERE conversation = ?').run(id);
  };

  // A2: the few updates that carry a goal, for chat.mjs goalNow (its WHERE must keep these two terms, word for word, so
  // SQLite uses it). json_valid first: a row that is not JSON (a test inserts one) is left out, not an error on insert or build.
  // Without it the chat list's first read after a start scanned every event, 1.6 to 3.3 s on a 2.1M-event ledger;
  // with it, 2 ms. Built once (1.5 s on that ledger), same as the index above.
  db.exec("CREATE INDEX IF NOT EXISTS events_goal ON events (conversation, cursor) WHERE type = 'update' AND CASE WHEN json_valid(data) THEN json_type(data, '$._meta.jetbrains.air.goal') END IS NOT NULL");
  // O191: the usage read joins a chat's provider profile (prefs profile:<chat>, O48). The same table chat.mjs makes, outside
  // MIGRATIONS as it is there, so a ledger opened without chat.mjs can prepare the read.
  db.exec('CREATE TABLE IF NOT EXISTS prefs (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
  const statements = {
    append: db.prepare('INSERT INTO events (conversation, type, data, at) VALUES (?, ?, ?, ?)'),
    after: db.prepare('SELECT cursor, conversation, type, data, at FROM events WHERE cursor > ? ORDER BY cursor LIMIT ?'),
    top: db.prepare('SELECT COALESCE(MAX(cursor), 0) AS n FROM events'),
    copy: db.prepare(`INSERT INTO events (conversation, type, data, at)
      SELECT ?1, type, json_set(json_remove(CASE type WHEN 'update' THEN json_set(data, '$._meta."p9/by"', COALESCE(data ->> '$._meta."p9/by"',
        (SELECT s.data ->> '$.from' FROM events s WHERE s.conversation = ?2 AND s.type = 'switched' AND s.cursor > events.cursor AND json_valid(s.data) ORDER BY s.cursor LIMIT 1), ?4)) ELSE data END,
        '$.usage', '$.counted'), '$._meta."p9/fork"', json('true')), at FROM events
      WHERE conversation = ?2 AND cursor <= ?3 AND type IN ('user', 'update', 'turn-end', 'interrupted', 'error', 'note', 'config', 'mode') AND json_valid(data)
        AND NOT (type = 'update' AND data ->> '$.sessionUpdate' IN ('usage_update', 'cursor_update', 'session_info_update')) ORDER BY cursor`),
    of: db.prepare('SELECT cursor, conversation, type, data, at FROM events WHERE cursor > ? AND cursor <= ? AND conversation IN (SELECT value FROM json_each(?)) ORDER BY cursor LIMIT ?'),
    // E5: only rows after the last fold, and only updates that can be usage (or are malformed: those count as discarded).
    // Agent chunks, images included, are skipped in SQL instead of parsed. JSON.stringify never escapes 'usage_update'.
    // O35: a deleted chat's 'deleted' event carries what it had spent, so the totals keep it once its own rows are gone.
    usage: db.prepare("SELECT cursor, conversation, type, data, at FROM events"
      + " WHERE cursor > ? AND (type IN ('turn-end', 'usage', 'deleted') OR (type = 'update' AND (instr(data, 'usage_update') > 0 OR NOT json_valid(data)))) ORDER BY cursor"),
    usageProviders: db.prepare('SELECT id, provider FROM conversations'),
    usageProfiles: db.prepare("SELECT key, value FROM prefs WHERE key LIKE 'profile:%'"),
    // A chat's switches to another agent, oldest first, read through their own index: who it left, who it went to, and
    // whether that agent got its old session back. The handover text stays unread.
    switches: db.prepare("SELECT cursor, conversation, d ->> '$.from' AS provider, d -> '$.fromProfile' AS profile, d ->> '$.to' AS next, d -> '$.profile' AS nextProfile, d ->> '$.resumes' AS resumes"
      + " FROM (SELECT cursor, conversation, CASE WHEN json_valid(data) THEN data ELSE '{}' END AS d FROM events INDEXED BY events_switched"
      + " WHERE type = 'switched' AND conversation IN (SELECT value FROM json_each(?))) ORDER BY cursor"),
    switched: db.prepare("SELECT conversation FROM events INDEXED BY events_switched WHERE type = 'switched' AND cursor > ?"),
    spent: db.prepare("SELECT cursor, conversation, type, NULL AS provider, data, at FROM events WHERE conversation = ? AND cursor > ?"
      + " AND (type IN ('turn-end', 'usage') OR type = 'update' AND (instr(data, 'usage_update') > 0 OR NOT json_valid(data))) ORDER BY cursor"),
    // O35: the photo hashes a chat's messages name (sent, steered or held), and which of those any other event still names.
    photos: db.prepare("SELECT DISTINCT i.value ->> '$.hash' AS hash FROM events e, json_each(CASE WHEN json_valid(e.data) THEN e.data ELSE '{}' END, '$.images') i"
      + " WHERE e.conversation = ? AND e.type IN ('user', 'held')"),
    named: db.prepare("SELECT DISTINCT i.value ->> '$.hash' AS hash FROM events e, json_each(CASE WHEN json_valid(e.data) THEN e.data ELSE '{}' END, '$.images') i"
      + " WHERE e.type IN ('user', 'held') AND instr(e.data, '\"images\"') AND i.value ->> '$.hash' IN (SELECT value FROM json_each(?))"),
    // P20, the tail read: a chat's events newest first, with only what a block count needs (malformed data reads as none).
    back: db.prepare("SELECT cursor, type, CASE WHEN type = 'update' AND json_valid(data) THEN json_extract(data, '$.sessionUpdate') END AS u,"
      + " CASE WHEN type = 'turn-end' AND json_valid(data) THEN json_extract(data, '$.stopReason') END AS r FROM events WHERE conversation = ? AND cursor <= ? ORDER BY cursor DESC LIMIT ?"),
    span: db.prepare('SELECT cursor, conversation, type, data, at FROM events WHERE conversation = ? AND cursor >= ? AND cursor <= ? ORDER BY cursor'),
    kept: db.prepare("SELECT cursor, conversation, type, data, at FROM events WHERE conversation = ? AND cursor < ? AND type IN ('card', 'unpin', 'config')"),
    asks: db.prepare(`SELECT cursor, conversation, type, data, at FROM events a WHERE a.cursor < $from AND ${openAsk('$chat', '$top')}`),
    // O251: a message still held at the read's cursor (no user event up to it took it, no unheld named it); the queue is drawn from these,
    // with its newest edit before the cut (held-text, A2 step 3; tail drops it when the span has a newer one), so a reload shows the words it will go with.
    held: db.prepare("SELECT cursor, conversation, type, data, at FROM events h WHERE conversation = ? AND cursor < ? AND type IN ('held', 'held-text') AND NOT (type = 'held-text' AND EXISTS (SELECT 1 FROM events y WHERE y.conversation = h.conversation"
      + " AND y.type = 'held-text' AND y.cursor > h.cursor AND y.cursor < ? AND json_extract(CASE WHEN json_valid(y.data) THEN y.data END, '$.id') = json_extract(CASE WHEN json_valid(h.data) THEN h.data END, '$.id')))"
      + " AND NOT EXISTS ("
      + "SELECT 1 FROM events x WHERE x.conversation = h.conversation AND x.cursor > h.cursor AND x.cursor <= ? AND x.type IN ('user', 'unheld') AND ("
      + "x.type = 'unheld' AND json_extract(CASE WHEN json_valid(x.data) THEN x.data END, '$.id') = json_extract(CASE WHEN json_valid(h.data) THEN h.data END, '$.id') OR "
      + "x.type = 'user' AND EXISTS (SELECT 1 FROM json_each(CASE WHEN json_valid(x.data) THEN x.data ELSE '{}' END, '$.held') AS j WHERE j.value = json_extract(CASE WHEN json_valid(h.data) THEN h.data END, '$.id'))))"),
    latest: db.prepare('SELECT cursor, conversation, type, data, at FROM events WHERE conversation = ? AND cursor < ? AND type = ? AND instr(data, ?) > 0 ORDER BY cursor DESC LIMIT 1'),
    plan: db.prepare(`SELECT cursor, conversation, type, data, at FROM events WHERE conversation = ? AND cursor < ? AND type = 'update' AND instr(data, '"sessionUpdate":"plan"') > 0 ORDER BY cursor DESC LIMIT 1`),
    // O249: the newest slash-command list before a cursor, by its top-level kind (a tool's output may hold the same words).
    commands: db.prepare(`SELECT cursor, conversation, type, data, at FROM events WHERE conversation = ? AND cursor < ? AND type = 'update' AND instr(data, '${COMMANDS}') > 0 AND CASE WHEN json_valid(data) THEN json_extract(data, '$.sessionUpdate') END = 'available_commands_update' ORDER BY cursor DESC LIMIT 1`),
    operation: db.prepare('SELECT * FROM operations WHERE id = ?'),
    recent: db.prepare('SELECT COUNT(*) AS n FROM operations WHERE login = ? AND at > ?'),
    begin: db.prepare("INSERT INTO operations (id, login, fingerprint, state, at) VALUES (?, ?, ?, 'running', ?)"),
    finish: db.prepare("UPDATE operations SET state = 'done', status = ?, body = ? WHERE id = ?"),
  };
  const fresh = () => ({ cursor: 0, totals: { inputTokens: 0, outputTokens: 0, cachedTokens: 0 }, contexts: new Map(), costs: new Map(),
    latest: 0, discarded: 0, samples: 0, claudeLive: null, profiles: new Map() });
  // O191: a chat on a provider profile is stored as provider claude but spends neither the Claude plan nor its bill. Its
  // tokens, turns and the cost its adapter estimates at Claude prices go to the profile's own row, never into totals.
  // The profile comes from the usage read's join, or, once the chat is deleted, from its 'deleted' event (remove below).
  const bucket = (into, row, data) => {
    let p = null;
    try { p = row.type === 'deleted' ? data?.usage?.profile : row.profile && JSON.parse(row.profile); } catch {}
    if (!p || typeof p.id !== 'string') return into;
    if (!into.profiles.has(p.id)) into.profiles.set(p.id, { id: p.id, name: String(p.name), totals: { inputTokens: 0, outputTokens: 0, cachedTokens: 0 }, costs: new Map(), samples: 0 });
    return into.profiles.get(p.id);
  };
  let fold = fresh();
  // a start picks the usage fold up where the last run saved it (checkpoint.mjs: same code, same ledger),
  // so the first usage() reads only the rows after it instead of every event (6.6 s on the main thread, 4.2M events).
  // Saved at most once a minute from usage() and after each remove(). A read-only ledger (scripts) keeps no checkpoint.
  let saved = null, savedAt = 0;
  try { saved = checkpoint({ db, key: 'usage', moduleUrl: import.meta.url }); fold = saved.load() ?? fresh(); } catch { saved = null; }
  const keep = (now = Date.now()) => { if (saved && fold.cursor && now - savedAt >= 60_000 && saved.save(fold, fold.cursor)) savedAt = now; };
  // O190: token counts come from a prompted turn's reply (turn-end, its counted() figure when it has one) and from a Claude
  // chat's 'usage' events: the result of a run Claude Code started itself (a background task's notification, another
  // agent's message), which claude-agent-acp 0.106.0 leaves out of the turn's usage and sends as a raw SDK result only when
  // asked (chat.mjs OWN_RUNS). A compaction in a prompted turn (P9's /compact, or Claude Code's own mid-turn) counts through
  // counted(). Not counted: a Codex turn P9 never prompted (no usage reaches P9), the adapter's own idle /compact (its reply
  // goes to the adapter), and an own run's result that lands during a prompted turn. The cost (usage_update) counts every run.
  const TOKENS = 'prompted turns and Claude Code\'s own runs';
  const SPENT = ['inputTokens', 'outputTokens', 'cachedTokens', 'costUsd', 'samples', 'discarded', 'latest'], PART = SPENT.slice(0, 5);
  // What the adapters send (ACP, checked against claude-agent-acp 0.88.0 and 0.104.1): token counts per turn in the prompt
  // reply's usage (stored on turn-end), and usage_update {used, size, cost: {amount, currency}} where cost is the
  // session's running total, so each conversation counts its latest cost once. add folds one row into a fold.
  const count = (value) => value === undefined || value === null || (Number.isSafeInteger(value) && value >= 0);
  // A chat that switched agents is a row of stretches, one per agent it was on. A usage row belongs to the agent of its
  // stretch, not to the one the chat is on now, and each session's running cost is kept under a key of its own (the
  // chat's id for its first stretch), so a new session's cost never replaces an earlier one's. An agent that got its
  // old session back goes on under that session's key. stretchOf sets a row's cost key and returns the switch that ended
  // its stretch (none for the stretch the chat is in).
  const stretches = (ids) => {
    const chats = new Map();
    const agent = (provider, profile) => { try { return agentKey(provider, profile && JSON.parse(profile)); } catch { return provider; } };
    for (const s of ids.length ? statements.switches.all(JSON.stringify(ids)) : []) {
      let chat = chats.get(s.conversation);
      if (!chat) chats.set(s.conversation, chat = { ends: [], keys: new Map(), key: s.conversation });
      chat.ends.push({ cursor: s.cursor, provider: s.provider, profile: s.profile, key: chat.key });
      chat.keys.set(agent(s.provider, s.profile), chat.key);
      chat.key = (s.resumes && chat.keys.get(agent(s.next, s.nextProfile))) || s.conversation + '/' + s.cursor;
    }
    return chats;
  };
  const stretchOf = (chats, row) => {
    const chat = chats.get(row.conversation), end = chat?.ends.find((e) => e.cursor > row.cursor);
    row.costKey = end ? end.key : chat?.key;
    return end;
  };
  const foldUsage = () => {
    // A switch ends the old agent's context meter: the new agent fills it with its first turn.
    for (const s of fold.contexts.size ? statements.switched.all(fold.cursor) : []) fold.contexts.delete(s.conversation);
    const rows = statements.usage.all(fold.cursor);
    if (!rows.length) return;
    const providers = new Map(statements.usageProviders.all().map((r) => [r.id, r.provider]));
    const profiles = new Map(statements.usageProfiles.all().map((r) => [r.key.slice('profile:'.length), r.value]));
    const chats = stretches([...new Set(rows.map((row) => row.conversation))]);
    for (const row of rows) {
      const end = stretchOf(chats, row);
      row.provider = end ? end.provider : providers.get(row.conversation); row.profile = end ? end.profile : profiles.get(row.conversation);
      add(fold, row);
      if (end) fold.contexts.delete(row.conversation);
    }
  };
  const add = (into, row) => {
    into.cursor = row.cursor;
    let data;
    try { data = JSON.parse(row.data); } catch { into.discarded += 1; return; }
    const to = bucket(into, row, data);
    if (row.type === 'deleted') {
      // O35: spent stays spent. The chat's own fold, taken as it was deleted; its context meter goes with it.
      const spent = data?.usage;
      if (!spent || !SPENT.every((key) => Number.isFinite(spent[key]) && spent[key] >= 0)) return;
      to.totals.inputTokens += spent.inputTokens; to.totals.outputTokens += spent.outputTokens; to.totals.cachedTokens += spent.cachedTokens;
      to.samples += spent.samples; into.discarded += spent.discarded;
      if (spent.costUsd) to.costs.set(row.conversation, spent.costUsd);
      into.latest = Math.max(into.latest, spent.latest);
      // A chat that switched agents spent in more than one place: the rest of it, each part where it was spent.
      for (const part of Array.isArray(spent.parts) ? spent.parts : []) {
        if (!PART.every((key) => Number.isFinite(part?.[key]) && part[key] >= 0)) continue;
        const at = bucket(into, row, { usage: part });
        at.totals.inputTokens += part.inputTokens; at.totals.outputTokens += part.outputTokens; at.totals.cachedTokens += part.cachedTokens;
        at.samples += part.samples;
        if (part.costUsd) at.costs.set(row.conversation, part.costUsd);
      }
      return;
    }
    if (row.type === 'turn-end' || row.type === 'usage') {
      const usage = data?.counted ?? data?.usage;
      if (usage === undefined) return;
      if (!usage || !['inputTokens', 'outputTokens', 'cachedReadTokens'].every((key) => count(usage[key]))) { into.discarded += 1; return; }
      to.totals.inputTokens += usage.inputTokens ?? 0; to.totals.outputTokens += usage.outputTokens ?? 0;
      to.totals.cachedTokens += usage.cachedReadTokens ?? 0; to.samples += 1;
    } else {
      if (data?.sessionUpdate !== 'usage_update') return;
      // claude-agent-acp (0.88.0 to 0.113.0, on ACP 1 and 2 alike) attaches the SDK's rate_limit_info to a usage_update each turn: the live 5 h / 7 d use.
      const windows = data._meta?.['_claude/rateLimit']?.unifiedWindows;
      if (windows && typeof windows === 'object') into.claudeLive = { windows, at: row.at };
      const context = Number.isSafeInteger(data.used) && data.used >= 0 && Number.isSafeInteger(data.size) && data.size > 0 && data.used <= data.size;
      const cost = data.cost === undefined || data.cost === null
        || data.cost.currency === 'USD' && Number.isFinite(data.cost.amount) && data.cost.amount >= 0;
      if (!context || !cost) { into.discarded += 1; return; }
      into.contexts.set(row.conversation, { conversation: row.conversation, provider: row.provider ?? 'unknown', used: data.used, size: data.size });
      if (data.cost) to.costs.set(row.costKey ?? row.conversation, data.cost.amount);
    }
    into.latest = Math.max(into.latest, row.at);
  };
  return {
    db, resetRowid,
    // text: data already serialized by the caller (chat.mjs trim()), else it is serialized here.
    append(conversation, type, data, text) {
      const at = Date.now();
      const cursor = Number(statements.append.run(conversation, type, text ?? JSON.stringify(data), at).lastInsertRowid);
      // The watcher (telemetry.mjs, set by main.mjs) sees each event as written; it never fails or delays the append.
      try { this?.tap?.({ cursor, conversation, type, data, at }); } catch {}
      return cursor;
    },
    // A fork's history: one chat's shown events up to a cursor, written again under another chat with their own times.
    // What it leaves out is what must not be there twice or belongs to the first chat's session: what was spent (usage
    // rows, a turn's usage), its fork points and its session's title. Each copy is marked (NOT_COPIED, checkpoint.mjs), so a reader that
    // counts turns or learns from them (telemetry.mjs, memory.mjs) passes it by. What an agent did names that agent (p9/by),
    // since the switches are not copied. by: the agent the chat has now.
    copy(from, to, through, by) {
      return Number(statements.copy.run(to, from, through, by).changes);
    },
    // A chat from before P9 (import-chats.mjs): its events with their own times, each but 'created' marked (NOT_COPIED), past
    // the watcher like a fork's. In the caller's transaction. Returns the first and the last cursor.
    bring(conversation, events) {
      const cursors = events.map(({ type, data, at }) => Number(statements.append.run(conversation, type,
        JSON.stringify(type === 'created' ? data : { ...data, _meta: { 'p9/import': true } }), at).lastInsertRowid));
      return { first: cursors[0], last: cursors.at(-1) };
    },
    after(cursor, limit = FULL) {
      return statements.after.all(cursor, limit).map(parsed);
    },
    // The events of the conversations in only, after cursor and up to until (default: the newest). The cursor returned
    // is how far the scan got, matching or not, so a caller can carry on from it.
    of(only, cursor, until = Infinity, limit = FULL) {
      const top = Math.min(until, statements.top.get().n), rows = statements.of.all(cursor, top, JSON.stringify(only), limit);
      return { events: rows.map(parsed), cursor: rows.length === limit ? rows.at(-1).cursor : Math.max(cursor, top) };
    },
    // P20: the newest blocks of each chat in only, up to until, counted as the phone draws them: a
    // run of streamed chunks is one block, bookkeeping updates are none. Older events the chat screen still needs come
    // along (pinned cards, the agent's picks, the latest mode, plan and slash commands, every ask still open), and the chat's latest message from
    // the user when the kept blocks hold none, so a turn still running reads as running, and every message still held. O251: it used to read back to
    // that message instead, and one long turn (4,500 updates) came whole, a megabyte over a remote. more[id] is the first cursor
    // kept, for a chat with older events left out; the next read asks up to the one before it.
    tail(only, until = Infinity, blocks = 30) {
      const top = Math.min(until, statements.top.get().n), events = [], more = {};
      for (const id of only) {
        let count = 0, run = null, user = false, from = 0, cut = false;
        for (let before = top; !cut;) {
          const rows = statements.back.all(id, before, 500);
          for (const { cursor, type, u, r } of rows) {
            const chunk = type === 'update' && (u === 'agent_message_chunk' || u === 'agent_thought_chunk') ? u : null;
            const starts = chunk ? chunk !== run : BLOCKS.has(type) || (type === 'update' && u === 'tool_call') || (type === 'turn-end' && r !== 'end_turn');
            if (starts) { if (count >= blocks) { cut = true; break; } count++; run = chunk; }
            if (type === 'user') user = true;
            from = cursor;
          }
          if (rows.length < 500) break;
          before = rows.at(-1).cursor - 1;
        }
        // Only the newest slash-command list is used, and each is about 70 KB: a busy chat's
        // tail carried ten of them, 0.7 MB of a launch read over a remote. The older ones in the span stay out.
        // The top-level kind only: a tool's input or output may hold the same words (parsed only for a row that does).
        const commands = (e) => { if (e.type !== 'update' || !e.data.includes(COMMANDS)) return false; try { return JSON.parse(e.data)?.sessionUpdate === 'available_commands_update'; } catch { return false; } };
        const span = statements.span.all(id, from, top), last = span.findLastIndex(commands);
        events.push(...span.filter((e, i) => i === last || !commands(e)));
        if (cut) {
          more[id] = from;
          events.push(...statements.kept.all(id, from), ...statements.held.all(id, from, from, top), ...statements.asks.all({ chat: id, from, top }), ...[statements.plan.get(id, from)].filter(Boolean), ...[['mode', ''], ...(user ? [] : [['user', '']])]
            .map(([type, text]) => statements.latest.get(id, from, type, text)).filter(Boolean), ...(last < 0 ? [statements.commands.get(id, from)].filter(Boolean) : []));
        }
      }
      // A2 step 3: a held message's newest edit only (each save is one event; a long message saved often would fill a slow read).
      const sorted = events.map(parsed).sort((a, b) => a.cursor - b.cursor), edits = new Map(sorted.filter((e) => e.type === 'held-text').map((e) => [e.data?.id, e]));
      return { events: sorted.filter((e) => e.type !== 'held-text' || edits.get(e.data?.id) === e), cursor: top, more };
    },
    // Events are append-only, so the fold so far is kept and each call reads only the rows after it (E5). A delete
    // starts it again (remove).
    usage() {
      foldUsage();
      keep();
      const { totals, contexts, costs, latest, samples, discarded, claudeLive } = fold;
      const sum = (map) => { let n = 0; for (const amount of map.values()) n += amount; return n; };
      const costUsd = sum(costs), any = samples || contexts.size;
      // O191: profiles, one row each: what its chats used, and costUsd, the adapter's estimate at Claude prices (never billed by Claude).
      const profiles = [...fold.profiles.values()].map((p) => ({ id: p.id, name: p.name, ...p.totals, costUsd: sum(p.costs), turns: p.samples }));
      return { state: any ? (Date.now() - latest > 15 * 60 * 1000 ? 'stale' : 'recorded') : 'unavailable',
        updatedAt: latest || null, samples, discarded, tokens: TOKENS, totals: { ...totals, costUsd }, contexts: [...contexts.values()], claudeLive, profiles };
    },
    // Row 716: one chat's own spend (list_chats, sprint_status). into is the fold the caller keeps (chat.mjs gauge), so each
    // call reads only that chat's usage rows after it. usage is null until the chat reports a turn's tokens or a cost.
    spent(id, into = fresh()) {
      const rows = statements.spent.all(id, into.cursor), chats = stretches(rows.length ? [id] : []);
      for (const row of rows) { stretchOf(chats, row); add(into, row); }
      let costUsd = 0;
      for (const amount of into.costs.values()) costUsd += amount;
      const { inputTokens, outputTokens, cachedTokens } = into.totals;
      return { into, usage: into.samples || into.costs.size ? { inputTokens, outputTokens, cachedTokens, costUsd, turns: into.samples, tokens: TOKENS } : null };
    },
    // One quick note per chat, { text, rev }. Not an event: history, search and memory never read it.
    quickNote(id) {
      const value = db.prepare('SELECT value FROM prefs WHERE key = ?').get('quick-note:' + id)?.value;
      return value ? JSON.parse(value) : { text: '', rev: 0 };
    },
    // The rev stays on an emptied note, so a device still holding the old text is told it changed.
    setQuickNote(id, text) {
      const note = { text, rev: this.quickNote(id).rev + 1 };
      db.prepare('INSERT INTO prefs (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run('quick-note:' + id, JSON.stringify(note));
      return note;
    },
    // O35: a chat's events, row and schedules go in one transaction. Returned: what it had spent (its own fold, for the
    // 'deleted' event the caller appends next) and the photo hashes it named that no other event names now. The running fold takes
    // the chat's own fold back out, and the 'deleted' event puts the same spend back in: the totals a restart reads.
    remove(id) {
      // O191: the 'deleted' event carries the chat's profile, so its spend stays on the profile's row (chat.mjs drops its prefs next).
      let profile = null, now = null;
      try { now = db.prepare('SELECT value FROM prefs WHERE key = ?').get('profile:' + id)?.value ?? null; const p = JSON.parse(now ?? 'null'); if (typeof p?.id === 'string') profile = { id: p.id, name: String(p.name) }; } catch {}
      // Its own fold, each row with the agent that ran it: the plan's part in own, a profile's part in own.profiles.
      const own = fresh(), chats = stretches([id]);
      for (const row of statements.spent.all(id, 0)) { const end = stretchOf(chats, row); row.profile = end ? end.profile : now; add(own, row); }
      const sum = (map) => { let n = 0; for (const amount of map.values()) n += amount; return n; };
      const part = (from) => ({ ...from.totals, costUsd: sum(from.costs), samples: from.samples });
      // The event's own figures are those of the agent the chat is on; what it spent elsewhere goes in parts.
      const mine = profile ? own.profiles.get(profile.id) ?? { totals: fresh().totals, costs: new Map(), samples: 0 } : own;
      const parts = [...(profile ? [{ profile: null, ...part(own) }] : []), ...[...own.profiles.values()].filter((p) => p !== mine).map((p) => ({ profile: { id: p.id, name: p.name }, ...part(p) }))]
        .filter((p) => p.samples || p.costUsd);
      const { discarded, latest } = own;
      const hashes = statements.photos.all(id).map((row) => row.hash).filter((hash) => typeof hash === 'string');
      // The running fold reads up to now first, so every row of this chat is in it when it gives them back below.
      foldUsage();
      let unused;
      db.exec('BEGIN');
      try {
        // Keep anonymous cursor placeholders so readers can distinguish deletion from lost history.
        db.prepare("UPDATE events SET conversation = '', type = 'deleted-cursor', data = '{}', at = 0 WHERE conversation = ?").run(id);
        db.prepare('DELETE FROM conversations WHERE id = ?').run(id);
        db.prepare('DELETE FROM prefs WHERE key = ?').run('quick-note:' + id);
        dropOwned(db, id);
        forgetSearch(id); // a deleted chat's words leave the search index with it
        // Only a chat that named photos asks which are still named, and only rows that name any are parsed.
        const still = new Set(hashes.length ? statements.named.all(JSON.stringify(hashes)).map((row) => row.hash) : []);
        unused = hashes.filter((hash) => !still.has(hash));
        db.exec('COMMIT');
      } catch (error) { db.exec('ROLLBACK'); throw error; }
      for (const [had, from] of [[own, fold], ...[...own.profiles.values()].map((p) => [p, fold.profiles.get(p.id)])]) {
        if (!from) continue;
        from.totals.inputTokens -= had.totals.inputTokens; from.totals.outputTokens -= had.totals.outputTokens; from.totals.cachedTokens -= had.totals.cachedTokens;
        from.samples -= had.samples;
        for (const key of had.costs.keys()) from.costs.delete(key);
      }
      fold.discarded -= discarded; fold.contexts.delete(id);
      savedAt = 0; keep();
      return { usage: { ...part(mine), discarded, latest, ...(profile && { profile }), ...(parts.length && { parts }) }, unused };
    },
    // The old-chat cleanup (retention.mjs): up to limit of a chat's events blanked as remove() blanks them, in one short
    // write, so a chat of a million events goes in steps that never hold the daemon. Left for remove(): the rows its
    // spend and photo reads use, and the archive events the cleanup reads. Returns how many it blanked.
    blank(id, limit) {
      forgetSearch(id);
      return Number(db.prepare("UPDATE events SET conversation = '', type = 'deleted-cursor', data = '{}', at = 0 WHERE cursor IN (SELECT cursor FROM events"
        + " WHERE conversation = ? AND type NOT IN ('turn-end', 'usage', 'user', 'held', 'archived', 'switched')"
        + " AND NOT (type = 'update' AND (instr(data, 'usage_update') > 0 OR NOT json_valid(data))) LIMIT ?)").run(id, limit).changes);
    },
    operation: (id) => statements.operation.get(id),
    recent: (login, since) => statements.recent.get(login, since).n,
    begin: (id, login, fingerprint) => statements.begin.run(id, login, fingerprint, Date.now()),
    finish: (id, status, body) => statements.finish.run(status, body, id),
  };
}

// Hono middleware for every route that is not a read.
export function operations(ledger, login) {
  return async (c, next) => {
    // A file's pieces are a read sent as a POST (its offset in the body): nothing to replay, and up to 4 MiB of base64 each
    // that would otherwise sit in the ledger for a week. Link previews are also reads and stay out of the ledger.
    if (['GET', 'HEAD', 'OPTIONS'].includes(c.req.method) || READ_POST.test(c.req.path) || c.req.path === LINK_PREVIEW_ROUTE) return next();
    const id = c.req.header('x-p9-op') ?? '';
    if (!UUID.test(id)) return c.json({ error: 'operation-id-required' }, 428);
    const fingerprint = createHash('sha256').update(c.req.method + ' ' + c.req.path + '\n' + await c.req.text()).digest('hex');
    // A function names the login per request (one per remote device); a string is the desktop's single login.
    const owner = typeof login === 'function' ? login(c) : login;
    const prior = ledger.operation(id);
    if (prior) {
      if (prior.login !== owner || prior.fingerprint !== fingerprint) return c.json({ error: 'operation-reused' }, 409);
      if (prior.state === 'expired') return c.json({ error: 'operation-expired', operation: id }, 409);
      if (prior.state !== 'done') return c.json({ error: 'outcome-unknown', operation: id }, 409);
      return new Response(prior.body, { status: prior.status,
        headers: { 'content-type': 'application/json', 'cache-control': 'no-store', 'x-p9-replayed': '1' } });
    }
    if (typeof login === 'function' && ledger.recent(owner, Date.now() - 3600 * 1000) >= REMOTE_OPS_PER_HOUR) return c.json({ error: 'operation-quota' }, 429);
    ledger.begin(id, owner, fingerprint);
    await next();
    ledger.finish(id, c.res.status, await c.res.clone().text());
  };
}

// O190: what a prompted turn counts. The reply's usage is the main loop only: a /compact turn answers all 0 (claude-agent-acp
// 0.106.0, seen live). Its _meta.quota.model_usage rows (the SDK's modelUsage for this turn, per model) also count internal
// calls such as compaction, subagents and side calls. counted is their sum, never below the reply's usage in any field;
// null when the reply has no model_usage or any row is not plain counts (the reply's usage is counted then, as before).
const ROW = [['inputTokens', 'inputTokens'], ['outputTokens', 'outputTokens'], ['cachedReadTokens', 'cachedInputTokens'], ['cachedWriteTokens', 'cachedWriteTokens']];
export function counted(result) {
  const rows = result?._meta?.quota?.model_usage;
  if (!Array.isArray(rows) || rows.length === 0) return null;
  const whole = (n) => Number.isSafeInteger(n) && n >= 0;
  if (!rows.every((row) => row?.token_count && typeof row.token_count === 'object' && ROW.every(([, key]) => whole(row.token_count[key] ?? 0)))) return null;
  // Each row's counters are safe, but their sum may not be (two near MAX_SAFE_INTEGER): then null, so the reply's usage counts.
  const sums = ROW.map(([, key]) => rows.reduce((sum, row) => sum + (row.token_count[key] ?? 0), 0));
  if (!sums.every(whole)) return null;
  const own = result.usage ?? {};
  return Object.fromEntries(ROW.map(([to], i) => [to, Math.max(sums[i], whole(own[to]) ? own[to] : 0)]));
}

