// Settings > Chats, "Delete archived chats after" (default 30 days, 0 never): the ledger stops keeping every chat for
// good. An archived chat goes once both its last use and its archiving are older than the days, the same way as a delete
// by hand (projects.mjs delete: its events, row, photos, attachments, temp folder and maps). Kept, whatever their age: a
// pinned chat and every chat under one, a chat a scheduled prompt is from or to, and an archived lead with a chat under it
// that is not going too. Run a few minutes after each start, then daily, and when the setting is saved (server.mjs).
// A large chat goes in steps: each blanks BATCH of its events in one short write, then yields, so the daemon keeps
// answering. The first step marks it (prefs purging:<chat>), so it cannot be brought back half blanked, and a start
// finishes any chat a stopped daemon left marked, even with the setting since turned off.
// Then the freed pages go back to the disk a few at a time (incremental_vacuum), once the ledger has auto_vacuum on
// (ledger.mjs incremental: a new file has it, an older file gets it at the first start after a cleanup).
export const DELETE_DAYS = [0, 30, 90, 365]; // The choices Settings offers. 0: never.
const BATCH = 5000, PAGES = 2000;
const running = new WeakSet();
const pause = () => new Promise((resolve) => setImmediate(resolve));

// The ids deleted.
export async function deleteOld({ chat, ledger, now = Date.now(), batch = BATCH }) {
  const { db } = ledger;
  if (running.has(db)) return [];
  running.add(db);
  try {
    const days = chat.deleteAfter(), before = now - days * 86400_000;
    const all = new Map(chat.list().map((c) => [c.id, c]));
    const marked = new Set(db.prepare("SELECT substr(key, 9) AS id FROM prefs WHERE key LIKE 'purging:%'").all().map((r) => r.id).filter((id) => all.has(id)));
    let scheduled = new Set();
    try { scheduled = new Set(db.prepare('SELECT owner, chat FROM schedules').all().flatMap((r) => [r.owner, r.chat])); } catch { /* no schedules table: none */ }
    const archivedAt = db.prepare("SELECT MAX(at) AS at FROM events WHERE conversation = ? AND type = 'archived'");
    const underPin = (c) => { for (let i = 0; i < 20 && c; i += 1, c = all.get(c.parent)) if (c.pinned) return true; return false; };
    const due = new Set(marked);
    if (days) for (const c of all.values()) {
      if (!c.archived || underPin(c) || scheduled.has(c.id)) continue;
      if (Math.max(c.used ?? 0, c.created ?? 0, archivedAt.get(c.id)?.at ?? 0) < before) due.add(c.id);
    }
    // A lead goes only with everything under it.
    for (let changed = true; changed;) {
      changed = false;
      for (const c of all.values()) if (c.parent && due.has(c.parent) && !due.has(c.id) && !marked.has(c.parent)) { due.delete(c.parent); changed = true; }
    }
    const depth = (c) => { let n = 0; for (; n < 20 && all.has(c.parent); n += 1) c = all.get(c.parent); return n; };
    const done = [];
    for (const id of [...due].sort((a, b) => depth(all.get(b)) - depth(all.get(a)))) {
      db.prepare("INSERT INTO prefs (key, value) VALUES (?, 'on') ON CONFLICT(key) DO NOTHING").run('purging:' + id);
      while (ledger.blank(id, batch) === batch) await pause();
      try { if ((await chat.projects.chats.delete(id)).status === 200) done.push(id); } catch { /* the next run tries again */ }
      await pause();
    }
    if (db.prepare('PRAGMA auto_vacuum').get().auto_vacuum === 2) {
      while (db.prepare('PRAGMA freelist_count').get().freelist_count > 0) { db.exec(`PRAGMA incremental_vacuum(${PAGES})`); await pause(); }
    }
    return done;
  } finally { running.delete(db); }
}
