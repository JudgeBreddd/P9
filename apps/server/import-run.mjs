// Runs the import of the chats from before P9 (import-chats.mjs, loaded when first needed) for the windows: one thing at a
// time, answered at once and read again for its end (setup-routes.mjs /import-chats). Kept in prefs: import-asked ('yes', or
// 'bringing' until an import is over, so one that P9's end cut short goes on when a window next asks) and import-last, what the
// newest import did, for Settings.
const WORK = ['find', 'bring', 'remove'];
// Whether the windows offer the import at all. Off while nothing is learned from the chats, which the question's one yes covers too.
export const OFFERED = process.env.P9_IMPORT === '1';

export function createImportRun({ db, load, stopping, done, tell = () => {}, now = Date.now }) {
  const get = (key) => db.prepare('SELECT value FROM prefs WHERE key = ?').get(key)?.value;
  const put = (key, value) => db.prepare('INSERT INTO prefs (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, value);
  const parsed = (value) => { try { return JSON.parse(value ?? 'null'); } catch { return null; } };
  const written = db.prepare("SELECT 1 FROM events WHERE conversation = ? AND cursor > ? AND type = 'user' LIMIT 1");
  const shut = db.prepare(`SELECT p.value ->> '$.shut' AS folder, COUNT(*) AS chats FROM prefs p JOIN conversations c ON c.id = substr(p.key, 10)
    WHERE p.key >= 'imported:' AND p.key < 'imported;' AND p.value ->> '$.shut' IS NOT NULL AND c.project IS NULL GROUP BY 1 ORDER BY 2 DESC, 1`);
  let running = null, found = null, foundDevice, ended = null;

  async function run(what, device, tokens) {
    let result;
    try { const { status, ...out } = await (await load())[what](device, tokens); result = out; }
    catch (error) { console.error('P9_IMPORT_FAILED', error?.code ?? error?.message); result = { error: 'import-failed' }; }
    running = null;
    if (stopping()) return; // cut short: 'bringing' stays
    const { review, ...publicResult } = result;
    ended = { do: what, ...publicResult };
    if (what === 'find') { foundDevice = device; found = result.error ? null : result; if (found && !found.chats) put('import-asked', 'yes'); }
    else {
      found = null;
      if (what === 'bring') { put('import-asked', 'yes'); if (!result.error) put('import-last', JSON.stringify({ at: now(), ...result })); }
      else if (!result.error) { put('import-asked', 'yes'); db.prepare("DELETE FROM prefs WHERE key = 'import-last'").run(); } // taken out by the user: not asked again
      done();
    }
  }
  const start = (what, device, tokens) => { running = what; ended = null; if (what === 'bring') put('import-asked', 'bringing'); void run(what, device, tokens); };
  // asked: the question is not put again. imported: the chats brought in that are still here, which grows while one runs.
  // outside: the folders P9 may not open, with the imported chats of each that are still in no project. ended: what the last thing
  // done since P9 started came to.
  function state(device) {
    if (!running && get('import-asked') === 'bringing' && !stopping()) start('bring');
    const { n } = db.prepare("SELECT COUNT(*) AS n FROM prefs WHERE key >= 'imported:' AND key < 'imported;'").get();
    const shown = found?.review && foundDevice !== device ? { ...found, review: undefined } : found;
    return { asked: get('import-asked') !== undefined, running, found: shown, ended, last: parsed(get('import-last')), imported: n, outside: shut.all().map((row) => ({ ...row })) };
  }
  return {
    state,
    act(what, device, tokens) {
      if (what === 'later') { if (!get('import-asked')) put('import-asked', 'yes'); return { status: 200, body: state(device) }; }
      if (!WORK.includes(what)) return null;
      if (running) return { status: 409, body: { error: 'import-busy', running } };
      start(what, device, tokens);
      return { status: 202, body: state(device) };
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
