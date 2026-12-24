// The ledger's prefs table: one text per key. json and put read and save a value as JSON; json gives the fallback for a
// key that is missing or cannot be read.
export function prefsOf(db) {
  const get = (key) => db.prepare('SELECT value FROM prefs WHERE key = ?').get(key)?.value;
  const set = (key, value) => db.prepare('INSERT INTO prefs (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, value);
  const json = (key, fallback = null) => { try { return JSON.parse(get(key) ?? 'null') ?? fallback; } catch { return fallback; } };
  const put = (key, value) => set(key, JSON.stringify(value));
  const drop = (key) => db.prepare('DELETE FROM prefs WHERE key = ?').run(key);
  return { get, set, json, put, drop };
}
