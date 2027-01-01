// Runs the import of the chats from before P9 (import-chats.mjs, loaded when first needed) for the windows: one thing at a
// time, answered at once and read again for its end (setup-routes.mjs /import-chats). Kept in prefs: import-asked ('yes', or
// 'bringing' until an import is over, so one that P9's end cut short goes on when a window next asks) and import-last, what the
// newest import did, for Settings.
const LOOK_MS = 1000; // for a folder's real path: a network share that is off may not answer for minutes
const WORK = ['find', 'bring', 'remove']; // 'folders' and 'later' answer at once
// Has the user put this chat in a project, or taken it out of one? P9's own moves are marked (projects.mjs chats.move).
export const MOVED = `SELECT 1 FROM events WHERE conversation = ? AND type = 'project' AND data ->> '$.removed' IS NULL AND data ->> '$.imported' IS NULL LIMIT 1`;

export function createImportRun({ db, load, stopping, done, tell = () => {}, now = Date.now, real = async (folder) => folder }) {
  const get = (key) => db.prepare('SELECT value FROM prefs WHERE key = ?').get(key)?.value;
  const put = (key, value) => db.prepare('INSERT INTO prefs (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, value);
  const parsed = (value) => { try { return JSON.parse(value ?? 'null'); } catch { return null; } };
  const written = db.prepare("SELECT 1 FROM events WHERE conversation = ? AND cursor > ? AND type = 'user' LIMIT 1");
  const shut = db.prepare(`SELECT p.value ->> '$.shut' AS folder, COUNT(*) AS chats FROM prefs p JOIN conversations c ON c.id = substr(p.key, 10)
    WHERE p.key >= 'imported:' AND p.key < 'imported;' AND p.value ->> '$.shut' IS NOT NULL AND c.project IS NULL
    AND NOT EXISTS (${MOVED.replace('?', 'c.id')}) GROUP BY 1 ORDER BY 2 DESC, 1`);
  // Each folder by its real path, the one "Use this folder" opens: an old chat may name it through a link, or on Windows with a
  // small drive letter. One that is not there now, or does not answer in time, stays as it was written: the yes is still for the
  // real folder its question shows. One look at a time for each, so reading again does not pile up on a share that is off.
  // Looked up only when the user asks to see the folders (act 'folders'): a window reads the state by itself as it opens, and a
  // Mac asks the user before a program may look in some folders. names: what was found then.
  const looks = new Map(), names = new Map();
  function realOf(folder) {
    if (!looks.has(folder)) looks.set(folder, real(folder).catch(() => folder).finally(() => looks.delete(folder)));
    let timer;
    return Promise.race([looks.get(folder), new Promise((resolve) => { timer = setTimeout(resolve, LOOK_MS, folder); })]).finally(() => clearTimeout(timer));
  }
  async function waiting(look) {
    const out = new Map(), rows = shut.all();
    if (look) await Promise.all(rows.map(async (row) => names.set(row.folder, await realOf(row.folder))));
    for (const [folder, chats] of rows.map((row) => [names.get(row.folder) ?? row.folder, row.chats])) out.set(folder, (out.get(folder) ?? 0) + chats);
    return [...out].map(([folder, chats]) => ({ folder, chats })).sort((a, b) => b.chats - a.chats);
  }
  let running = null, found = null, ended = null;

  async function run(what) {
    let result;
    try { const { status, ...out } = await (await load())[what](); result = out; }
    catch (error) { console.error('P9_IMPORT_FAILED', error?.code ?? error?.message); result = { error: 'import-failed' }; }
    running = null;
    if (stopping()) return; // cut short: 'bringing' stays
    ended = { do: what, ...result };
    if (what === 'find') { found = result.error ? null : result; if (found && !found.chats) put('import-asked', 'yes'); }
    else {
      found = null;
      if (what === 'bring') { put('import-asked', 'yes'); if (!result.error) put('import-last', JSON.stringify({ at: now(), ...result })); }
      else if (!result.error) { put('import-asked', 'yes'); db.prepare("DELETE FROM prefs WHERE key = 'import-last'").run(); } // taken out by the user: not asked again
      done();
    }
  }
  const start = (what) => { running = what; ended = null; if (what === 'bring') put('import-asked', 'bringing'); void run(what); };
  // asked: the question is not put again. imported: the chats brought in that are still here, which grows while one runs.
  // outside: the folders P9 may not open, with the imported chats of each that are still in no project. ended: what the last thing
  // done since P9 started came to.
  async function state(look = false) {
    if (!running && get('import-asked') === 'bringing' && !stopping()) start('bring');
    const { n } = db.prepare("SELECT COUNT(*) AS n FROM prefs WHERE key >= 'imported:' AND key < 'imported;'").get();
    return { asked: get('import-asked') !== undefined, running, found, ended, last: parsed(get('import-last')), imported: n, outside: await waiting(look) };
  }
  return {
    state,
    busy: () => running !== null,
    async act(what) {
      if (what === 'later') { if (!get('import-asked')) put('import-asked', 'yes'); return { status: 200, body: await state() }; }
      if (what === 'folders') return { status: 200, body: await state(true) };
      if (!WORK.includes(what)) return null;
      if (running) return { status: 409, body: { error: 'import-busy', running } };
      start(what);
      return { status: 202, body: await state() };
    },
    // The folder the user just said yes to (server.mjs /import-chats/use): its project, and how many waiting chats went in.
    async use(target) {
      if (running) return { status: 409, body: { error: 'import-busy', running } };
      running = 'use';
      let out;
      try { out = await (await load()).use(target); } finally { running = null; }
      if (out.status !== 200) return { status: out.status, body: { error: out.error } };
      done();
      return { status: 200, body: { ...await state(), used: { project: out.project, name: out.name, chats: out.chats } } };
    },
    // Opened, by the user: listed from now on like any chat, in every window (tell).
    opened(id) {
      const kept = parsed(get('imported:' + id));
      if (!kept) return { status: 404, body: { error: 'not-found' } };
      if (!kept.opened) { put('imported:' + id, JSON.stringify({ ...kept, opened: now() })); tell(id); }
      return { status: 200, body: { ok: true } };
    },
    // Whether a chat is an imported one that nobody has opened or written in: value, its pref; newest, its newest event.
    unopened(value, id, newest) {
      const kept = value === undefined ? null : parsed(value);
      return Boolean(kept) && !kept.opened && !(newest > kept.last && written.get(id, kept.last));
    },
  };
}
