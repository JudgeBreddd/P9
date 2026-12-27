// a fold over the ledger saved where it got to, so a start reads only the events after it instead of all
// of them (usage totals on the main thread, the memory and telemetry workers' replays). The saved state is the fold's
// own object, written whole with v8.serialize (Maps and Sets included), next to the ledger cursor it reached and the
// `at` of that event. It is used only when all of these still hold, else the start replays from event 0 as before:
// - version: a hash of the source file of the code that built it (plus any extra key and the V8 version), so any change
//   to that code, a P9 update included, drops it. Nobody has to remember to bump a number.
// - the ledger still has an event at that cursor with the same `at` (a ledger restored from a backup or swapped fails it).
// Any read or write error is a missed save or a full replay, never a wrong total.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import v8 from 'node:v8';

// SQL that is true of an event neither a fork nor the import of earlier chats copied (ledger.mjs copy, bring). JSON text never holds this unescaped inside a string.
// Kept here, not in ledger.mjs: the telemetry and memory workers ship as loose files beside the bundled daemon and import
// only Node's standard library and each other, while ledger.mjs also needs packages/.
export const NOT_COPIED = `(instr(data, '"p9/fork":true') = 0 AND instr(data, '"p9/import":true') = 0)`;

const TABLE = 'CREATE TABLE IF NOT EXISTS checkpoints (key TEXT PRIMARY KEY, version TEXT NOT NULL, cursor INTEGER NOT NULL, at INTEGER NOT NULL, state BLOB NOT NULL)';

// moduleUrl: import.meta.url of the file whose code makes the state. db: where it is kept. ledger: the ledger it folds
// (same db or another handle), to check the cursor. extra: anything else the state depends on (settings, rule hashes).
export function checkpoint({ db, ledger = db, key, moduleUrl, extra = '' }) {
  const version = createHash('sha256').update(readFileSync(fileURLToPath(moduleUrl))).update('\0' + extra + '\0' + process.versions.v8).digest('hex').slice(0, 16);
  db.exec(TABLE);
  const get = db.prepare('SELECT version, cursor, at, state FROM checkpoints WHERE key = ?');
  const put = db.prepare('INSERT OR REPLACE INTO checkpoints (key, version, cursor, at, state) VALUES (?, ?, ?, ?, ?)');
  const drop = db.prepare('DELETE FROM checkpoints WHERE key = ?');
  const atOf = ledger.prepare('SELECT at FROM events WHERE cursor = ?');
  return {
    version,
    // The saved state, or null (none, other code, or the ledger no longer matches).
    load() {
      try {
        const row = get.get(key);
        if (!row || row.version !== version) return null;
        if (Number(row.cursor) > 0 && Number(atOf.get(row.cursor)?.at) !== Number(row.at)) return null;
        return v8.deserialize(row.state);
      } catch { return null; }
    },
    // cursor: the last ledger event the state has folded. Returns whether it was written.
    save(state, cursor) {
      try {
        const at = cursor > 0 ? atOf.get(cursor)?.at : 0;
        if (at === undefined) return false;
        put.run(key, version, cursor, Number(at), v8.serialize(state));
        return true;
      } catch { return false; }
    },
    clear() { try { drop.run(key); } catch {} },
  };
}
