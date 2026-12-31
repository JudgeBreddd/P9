// Settings > Chats, "Delete archived chats after" (default 30 days, 0 never): the ledger stops keeping every chat for
// good. An archived chat goes once both its last use and its archiving are older than the days, the same way as a delete
// by hand (projects.mjs delete: its events, row, photos, attachments, temp folder, maps and the scheduled prompts it keeps).
// Kept, whatever their age: a pinned chat and every chat under one, a chat with a scheduled prompt to or from another
// chat (it may still run), one moving or moved to another machine (its delete is refused), and an archived lead with a
// chat under it that is not going too. A chat's prompts to itself do not run while it is archived, so they do not keep
// it; they did in earlier builds, so the days of such a chat count from the first run that no longer does (prefs
// schedules-go-since), and an update by itself removes none. Run a few minutes after each start, then daily, and when
// the setting is saved (server.mjs).
// A large chat goes in steps: each blanks a batch of its events in one short write, then yields, so the daemon keeps
// answering. The batch follows the time a step took, aiming at STEP_MS (a step's cost is mostly its rows' size). The
// first step marks the chat (prefs purging:<chat>), so it cannot be brought back half blanked, and a start finishes any
// chat a stopped daemon left marked, even with the setting since turned off.
// Then the freed pages go back to the disk a few at a time (incremental_vacuum), once the ledger has auto_vacuum on
// (ledger.mjs compact: a new file has it, an older file gets it at the first start after a cleanup).
import { ends } from './ledger.mjs';

export const DELETE_DAYS = [0, 30, 90, 365]; // The choices Settings offers. 0: never.
const STEP_MS = 25, PAGES = 500;
const running = new WeakSet();
const pause = () => new Promise((resolve) => setImmediate(resolve));

// The ids deleted.
export async function deleteOld({ chat, ledger, now = Date.now() }) {
  const { db } = ledger;
  if (running.has(db)) return [];
  running.add(db);
  try {
    const days = chat.deleteAfter(), before = now - days * 86400_000;
    const all = new Map(chat.list().map((c) => [c.id, c]));
    const state = db.prepare('SELECT state FROM conversations WHERE id = ?'), moved = (id) => ['moving', 'moved'].includes(state.get(id)?.state);
    const marked = new Set(db.prepare("SELECT substr(key, 9) AS id FROM prefs WHERE key LIKE 'purging:%'").all().map((r) => r.id).filter((id) => all.has(id) && !moved(id)));
    db.prepare("INSERT INTO prefs (key, value) VALUES ('schedules-go-since', ?) ON CONFLICT(key) DO NOTHING").run(String(now));
    const since = Number(db.prepare("SELECT value FROM prefs WHERE key = 'schedules-go-since'").get().value);
    // The chats a scheduled prompt keeps, as it is now. A read that fails ends the run, so it never looks like none.
    const scheduled = () => new Set(ends(db).flatMap(([home, to]) => (home === to && since < before ? [] : [home, to])));
    const planned = scheduled();
    const archivedAt = db.prepare("SELECT MAX(at) AS at FROM events WHERE conversation = ? AND type = 'archived'");
    const underPin = (c) => { for (let i = 0; i < 20 && c; i += 1, c = all.get(c.parent)) if (c.pinned) return true; return false; };
    const due = new Set(marked);
    if (days) for (const c of all.values()) {
      if (!c.archived || underPin(c) || planned.has(c.id) || moved(c.id)) continue;
      if (Math.max(c.used ?? 0, c.created ?? 0, archivedAt.get(c.id)?.at ?? 0) < before) due.add(c.id);
    }
    // A lead goes only with everything under it.
    for (let changed = true; changed;) {
      changed = false;
      for (const c of all.values()) if (c.parent && due.has(c.parent) && !due.has(c.id) && !marked.has(c.parent)) { due.delete(c.parent); changed = true; }
    }
    const depth = (c) => { let n = 0; for (; n < 20 && all.has(c.parent); n += 1) c = all.get(c.parent); return n; };
    const done = [];
    let batch = 200;
    // Read again just before a chat is marked, in the same tick as the mark (a run takes a while, and unarchiving is
    // refused only once it is marked): still archived, not pinned, not used or scheduled since, nothing left under it.
    const last = db.prepare('SELECT MAX(at) AS at FROM events WHERE conversation = ?');
    const stillDue = (id) => {
      if (moved(id)) return false;
      if (marked.has(id)) return true;
      if (db.prepare('SELECT archived FROM conversations WHERE id = ?').get(id)?.archived !== 1) return false;
      if (db.prepare('SELECT 1 FROM conversations WHERE parent = ? LIMIT 1').get(id)) return false;
      for (let c = all.get(id), i = 0; c && i < 20; i += 1, c = all.get(c.parent)) if (chat.pinned(c.id)) return false;
      if (scheduled().has(id)) return false;
      return (last.get(id)?.at ?? 0) < before;
    };
    for (const id of [...due].sort((a, b) => depth(all.get(b)) - depth(all.get(a)))) {
      if (!stillDue(id)) continue;
      db.prepare("INSERT INTO prefs (key, value) VALUES (?, 'on') ON CONFLICT(key) DO NOTHING").run('purging:' + id);
      for (let full = true; full; await pause()) {
        const at = performance.now(), n = ledger.blank(id, batch), ms = performance.now() - at;
        full = n === batch;
        batch = Math.max(20, Math.min(5000, Math.round(batch * (ms > STEP_MS ? 0.5 : ms < STEP_MS / 3 ? 1.5 : 1))));
      }
      try { if ((await chat.projects.chats.delete(id)).status === 200) done.push(id); } catch { /* the next run tries again */ }
      await pause();
    }
    if (db.prepare('PRAGMA auto_vacuum').get().auto_vacuum === 2) {
      while (db.prepare('PRAGMA freelist_count').get().freelist_count > 0) { db.exec(`PRAGMA incremental_vacuum(${PAGES})`); await pause(); }
    }
    return done;
  } finally { running.delete(db); }
}
