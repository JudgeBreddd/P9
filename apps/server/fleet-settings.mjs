// "Same settings on all my machines" (SECURITY.md § Linked machines, Settings): one switch, off until the user turns it on.
// The record is one row a setting in fleet_settings: its value, when it changed (at) and on which machine (by). The row
// 'switch' is the switch itself, so turning it off reaches the others the way a setting does.
//   off:  no other row is kept, and only the switch row is sent. Never pressed: nothing is.
//   on:   every setting has a row. A local change is found by comparing what the setting reads now with `seen`, what it
//         read after the last change here, so no setter has to know of this. The newer change wins; equal: the larger by.
// A value this machine can't take (a provider it does not have, a setting of a newer P9) stays in its row with an older
// `seen`: it is passed on as it is, and tried again at each round.
// The time to delete archived chats is the exception, as what it deletes is gone: turning the switch on or linking a machine
// never shortens it. A machine that joins, or hears a newly linked one for the first time, keeps its own when that is longer,
// dated as the row it was sent, and of two rows with the same date the longer wins, so whatever order they join in, all end
// at the longest. A later pick may shorten it.
// Order: the row is written before the setting. A stop in between leaves seen behind value, which the next round applies.
// A new setting belongs in fleetList below unless it describes one machine or one screen; its PR then says why.
import { ARCHIVE_HOURS } from './auto-archive.mjs';
import { STOP_MINUTES } from './idle-stop.mjs';
import { DELETE_DAYS } from './retention.mjs';

const SWITCH = 'switch', DELETE = 'delete-after', DAY = 86_400_000;
const KEY = /^[a-z][\w:.-]{0,119}$/i, BY = /^[\w-]{1,64}$/;
const VALUE_MAX = 130_000, UNKNOWN_MAX = 32_000; // one value; all the values of settings this P9 does not know
const longer = (a, b) => (Number(a) || Infinity) > (Number(b) || Infinity); // 0: never
const text = (v) => (v === undefined ? undefined : JSON.stringify(v));

// find(key): { get(), set(value) } or null. keys(): every key this P9 knows now. get() undefined: nothing to share yet.
export function createFleetSettings({ db, self, keys, find, changed = () => {}, now = Date.now }) {
  db.exec('CREATE TABLE IF NOT EXISTS fleet_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL, at INTEGER NOT NULL, by TEXT NOT NULL, seen TEXT)');
  const row = (key) => db.prepare('SELECT * FROM fleet_settings WHERE key = ?').get(key);
  const all = () => db.prepare('SELECT * FROM fleet_settings').all();
  const put = (key, value, at, by, seen) => db.prepare(`INSERT INTO fleet_settings (key, value, at, by, seen) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value, at = excluded.at, by = excluded.by, seen = excluded.seen`).run(key, value, at, by, seen ?? null);
  const on = () => row(SWITCH)?.value === 'true';
  const fresh = new Set(); // machines linked while on here, not heard since
  const read = (key) => { try { return text(find(key)?.get()); } catch { return undefined; } };
  // Later than every change known here, so a machine whose clock is behind can still change what another set.
  const stamp = (was) => Math.max(now(), (was ?? 0) + 1);
  const clear = () => db.prepare('DELETE FROM fleet_settings WHERE key <> ?').run(SWITCH);

  // Changes made on this machine since the last look; how many. first: the time of a setting with no row yet.
  function scan(first = now()) {
    if (!on()) return 0;
    let found = 0;
    const had = new Map(all().map((r) => [r.key, r]));
    for (const key of new Set([...keys(), ...had.keys()])) {
      if (key === SWITCH) continue;
      const value = read(key), was = had.get(key);
      if (value === undefined || value.length > VALUE_MAX || (was && (value === was.seen || was.seen === null))) continue; // seen null: never applied here, so no edit of it either
      put(key, value, was ? stamp(was.at) : first, self(), value);
      found++;
    }
    return found;
  }
  function apply(key) {
    const r = row(key), setting = r && find(key);
    if (!setting) return;
    if (read(key) !== r.value) { try { setting.set(JSON.parse(r.value)); } catch { /* kept in its row, tried again */ } }
    db.prepare('UPDATE fleet_settings SET seen = ? WHERE key = ?').run(read(key) ?? null, key);
  }
  const retry = () => { for (const r of all()) if (r.key !== SWITCH && r.seen !== r.value) apply(r.key); };

  function take(incoming) {
    if (!incoming || typeof incoming !== 'object') return false;
    const { key, at, by } = incoming, value = text(incoming.value);
    // A clock more than a day ahead would win every later change: that machine's changes stay there.
    if (typeof key !== 'string' || !KEY.test(key) || value === undefined || value.length > VALUE_MAX || !Number.isSafeInteger(at) || at < 0 || at > now() + DAY
      || typeof by !== 'string' || !BY.test(by) || (key === SWITCH && value !== 'true' && value !== 'false')) return false;
    const was = row(key);
    if (was && (was.at > at || (was.at === at && (key === DELETE ? !longer(value, was.value) : was.by >= by)))) return false;
    if (key !== SWITCH && !find(key)) {
      const kept = all().filter((r) => r.key !== SWITCH && r.key !== key && !find(r.key)).reduce((n, r) => n + r.key.length + r.value.length, 0);
      if (kept + key.length + value.length > UNKNOWN_MAX) return false;
    }
    put(key, value, at, by, was?.seen);
    return true;
  }

  return {
    on,
    // A change made here on one screen: the others open on this machine read again too.
    scan() { const found = scan(); if (found) changed(); return found; },
    // What a sync sends: null before the switch was ever pressed on a machine linked to this one.
    send() {
      if (!row(SWITCH)) return null;
      scan(); retry();
      return all().filter((r) => r.key === SWITCH || on()).map((r) => ({ key: r.key, value: JSON.parse(r.value), at: r.at, by: r.by }));
    },
    // What another machine (from: its id) sent; how many rows were news here (the caller passes news on to the others).
    receive(rows, from) {
      if (!Array.isArray(rows) || rows.length > 500) return 0;
      scan();
      const was = on();
      let news = rows.filter((r) => r?.key === SWITCH).filter(take).length;
      if (news && !on()) clear();
      if (on()) {
        // news: a switch turned on since, so this machine joins, also when it never heard of an off before it.
        const joins = fresh.delete(from) || news > 0, own = joins ? read(DELETE) : undefined;
        const taken = rows.filter((r) => r?.key !== SWITCH).filter(take);
        const sent = row(DELETE);
        if (own !== undefined && sent && longer(own, sent.value)) put(DELETE, own, sent.at, self(), own);
        taken.forEach((r) => apply(r.key));
        news += taken.length;
        retry(); // a Git writer whose profile came later in the same list
        if (!was) scan(0); // what the others did not send, as the oldest: any change of theirs wins
      }
      if (news) changed();
      return news;
    },
    // The user's switch. On: this machine's settings, all as changed now, become everyone's.
    turn(value) {
      if (typeof value !== 'boolean') return { status: 400, error: 'request-refused' };
      if (value === on()) return { status: 200, on: value };
      const at = stamp(row(SWITCH)?.at);
      clear();
      put(SWITCH, String(value), at, self(), null);
      scan(at);
      changed();
      return { status: 200, on: value };
    },
    // A new link: a switch that is on counts as pressed now, so one turned off earlier on the other side does not end it.
    linked(id) { if (on()) { fresh.add(id); put(SWITCH, 'true', stamp(row(SWITCH).at), self(), null); } },
    // The last link is gone: nothing to share with, and a machine linked later starts from off.
    reset() { if (!row(SWITCH)) return; db.prepare('DELETE FROM fleet_settings').run(); changed(); },
  };
}

// The settings only a window keeps (the desktop's file, a browser's own store), mirrored here so they can travel and so
// a P9 with no window has them (Stable or Nightly). A window writes its own while the switch is off and takes these while on.
const bool = (v) => typeof v === 'boolean';
export const WINDOW = {
  name: (v) => typeof v === 'string' && v.length <= 40 && !/[\p{Cc}\p{Cf}]/u.test(v),
  focus: (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).length <= 6 && Object.entries(v).every(([k, x]) => /^[a-z]{1,20}$/.test(k) && bool(x)) && Object.values(v).includes(true),
  nightly: bool, 'warn-loose': bool, 'ask-links': bool,
};

// Every setting that follows the user. Not here, on purpose: this machine's paths, name, Hold, memory limit, addresses and
// usage ping (consent is asked on each install); a screen's theme, zoom, layout, alerts and favourite models; the script
// library and skills, which are code, and no code crosses a link.
export function fleetList({ db, chat, asks, limitResume, prWake, protection, protect }) {
  const pref = (key) => db.prepare('SELECT value FROM prefs WHERE key = ?').get(key)?.value;
  const write = (key, value) => db.prepare('INSERT INTO prefs (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, value);
  const ok = (test, set) => (v) => { if (!test(v)) throw new Error('setting-refused'); return set(v); };
  const shown = (key) => ({ get: () => pref(key) !== 'off', set: ok(bool, (v) => write(key, v ? 'on' : 'off')) }); // on unless hidden
  const offered = (list) => (v) => list.includes(v);
  const fixed = {
    'agent-lock': { get: () => chat.lock().on, set: ok(bool, (v) => { void Promise.resolve(chat.setLock({ on: v })).catch(() => {}); }) },
    'file-protection': { get: protection, set: ok(bool, protect) },
    'scripts-allow': { get: () => chat.allowScripts(), set: ok(bool, (v) => chat.setAllowScripts(v)) },
    delegation: { get: () => chat.delegation().start, set: ok((v) => ['off', 'ask', 'agent'].includes(v), (v) => chat.setDelegation({ start: v })) },
    asks: { get: () => pref('asks') === 'on', set: (v) => asks()?.setOn(v) },
    'keep-warm': { get: () => pref('keep-warm') !== 'off', set: (v) => asks()?.setOn(undefined, v) },
    'idle-compact': { get: () => pref('idle-compact') === 'on', set: ok(bool, (v) => asks()?.warm.setCompacts(v)) },
    front: { get: () => chat.frontOn(), set: (v) => chat.setFrontOn(v) },
    'front-wake': { get: () => chat.frontWakes(), set: (v) => chat.setFrontWakes(v) },
    'next-message': { get: () => chat.nextMessage().on, set: (v) => chat.setNextMessage(v) },
    'next-message-codex': { get: () => chat.nextMessage().codex, set: (v) => chat.setCodexGuess(v) },
    'chat-notes': { get: () => chat.notesSetting().on, set: ok(bool, (v) => chat.setNotes({ on: v })) },
    learn: { get: () => chat.memorySetting().learn, set: ok((v) => ['on', 'mine', 'off'].includes(v), (v) => chat.setMemory({ learn: v })) },
    'limit-resume': { get: () => pref('limit-resume') === 'on', set: ok(bool, (v) => limitResume()?.setOn(v)) },
    'pr-wake': { get: () => prWake.on(), set: (v) => prWake.setOn(v) },
    'pr-words': { get: () => chat.prWords().words, set: (v) => chat.setPrWords({ words: v }) },
    'git-style': { get: () => chat.gitWriter().style, set: (v) => chat.setGitWriter({ style: v }) },
    'git-writer': { get: () => { const { style, ...who } = chat.gitWriter(); return who; }, set: (v) => chat.setGitWriter({ provider: v.provider, model: v.model, effort: v.effort }) },
    // The checks of these run at their own times, not at once as after a press in Settings.
    'archive-after': { get: () => chat.archiveAfter(), set: ok(offered(ARCHIVE_HOURS), (v) => chat.setArchiveAfter(v)) },
    [DELETE]: { get: () => chat.deleteAfter(), set: ok(offered(DELETE_DAYS), (v) => chat.setDeleteAfter(v)) },
    'stop-after': { get: () => chat.stopAfter(), set: ok(offered(STOP_MINUTES), (v) => chat.setStopAfter(v)) },
    'terminal-greeting': shown('terminal-greeting'),
    'telemetry-tab': shown('telemetry-tab'),
  };
  // null: the shipped prompt, so an edit made in a newer P9 is never replaced by an older one's shipped words.
  for (const kind of ['front', 'lane']) fixed['prompt:' + kind] = { get: () => pref('prompt:' + kind) ?? null, set: (v) => chat.setPrompt(kind, v) };
  fixed['chat-notes-text'] = { get: () => pref('chat-notes-text') ?? null, set: (v) => chat.setNotes({ text: v }) };
  // Nothing to share until some were written here, so a machine without any never empties another's.
  fixed['every-chat'] = { get: () => chat.projects.everyChat() ?? undefined, set: ok((v) => typeof v === 'string', (v) => chat.projects.setEveryChat(v)) };
  for (const [key, valid] of Object.entries(WINDOW)) fixed['window:' + key] = {
    get: () => { try { return JSON.parse(pref('window:' + key)); } catch { return undefined; } }, set: ok(valid, (v) => write('window:' + key, JSON.stringify(v))) };
  for (const kind of Object.keys(chat.notices())) fixed['notice:' + kind] = { get: () => chat.notices()[kind], set: ok((v) => v === 'note' || v === 'message', (v) => chat.setNotices({ [kind]: v })) };
  // One a field, so a model picked here and an effort picked there while apart are both kept.
  for (const agent of Object.keys(chat.newChatDefaults())) for (const field of ['model', 'effort', 'mode']) fixed[`start:${agent}:${field}`] = {
    get: () => chat.newChatDefaults()[agent][field] ?? '',
    set: ok((v) => typeof v === 'string' && v.length <= 200 && (field !== 'mode' || v === '' || chat.modeNames(agent).includes(v)), (v) => chat.setNewChatDefaults({ [agent]: { [field]: v } })) };
  // A provider profile without its key or key command; null: removed. The key is asked for on each machine.
  const profile = (id) => ({ get: () => { const p = chat.profiles.shared(id); return p ?? (db.prepare('SELECT 1 FROM fleet_settings WHERE key = ?').get('profile:' + id) ? null : undefined); },
    set: (v) => chat.profiles.adopt(id, v) });
  return {
    keys: () => [...Object.keys(fixed), ...chat.profiles.ids().map((id) => 'profile:' + id)],
    find: (key) => (Object.hasOwn(fixed, key) ? fixed[key] : /^profile:[0-9a-f-]{36}$/.test(key) ? profile(key.slice(8)) : null),
    window: () => Object.fromEntries(Object.keys(WINDOW).map((k) => [k, fixed['window:' + k].get()]).filter(([, v]) => v !== undefined)),
    setWindow(patch) {
      if (!patch || typeof patch !== 'object' || Array.isArray(patch) || !Object.keys(patch).length || !Object.entries(patch).every(([k, v]) => Object.hasOwn(WINDOW, k) && WINDOW[k](v))) return false;
      for (const [k, v] of Object.entries(patch)) fixed['window:' + k].set(v);
      return true;
    },
  };
}
