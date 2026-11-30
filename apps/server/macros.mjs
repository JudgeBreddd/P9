// U11 Macros, the store (design note O282; SECURITY.md § Macros): a project's saved commands and prompts, kept in
// <projects>/<id>/macros.json. This module saves, lists and deletes them; nothing here runs one.
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { replace } from './projects.mjs';

const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export const LIMITS = { macros: 50, text: 4000 };
const refused = (status, error) => ({ status, error });

const BOOLS = ['setup', 'wait', 'settle', 'stopOnSettle', 'afterTurn', 'openPreview'];
const FIELDS = ['name', 'icon', 'kind', 'command', 'text', 'key', 'url', ...BOOLS];
const str = (v, max) => typeof v === 'string' && !!v.trim() && v.length <= max && v.isWellFormed();
const plain = (v) => !/[\p{Cc}\p{Zl}\p{Zp}]/u.test(v); // a name is one line: no control characters, newlines included
// Ctrl, Alt or Meta with a letter, digit or F key (Shift alone would take a typed capital), or an F key alone.
const keyOk = (k) => typeof k === 'string' && /^(?:(?:Ctrl|Alt|Shift|Meta)\+){0,4}(?:[A-Z0-9]|F(?:[1-9]|1[0-2]))$/.test(k)
  && new Set(k.split('+')).size === k.split('+').length && (/(Ctrl|Alt|Meta)\+/.test(k) || /(^|\+)F\d+$/.test(k));
// http(s) on this machine. With no port written, the port is the scheme's (80 or 443), as the URL itself means.
const urlOk = (u) => { if (typeof u !== 'string') return false; try { const x = new URL(u); return u.length <= 2000 && ['http:', 'https:'].includes(x.protocol)
  && ['localhost', '127.0.0.1', '[::1]'].includes(x.hostname) && !x.username && !x.password; } catch { return false; } };
// null, or why a macro is refused. stored: a macro read back from the file, which also has its id and by.
export function macroError(m, stored = false) {
  if (!m || typeof m !== 'object' || Array.isArray(m) || Object.keys(m).some((k) => !FIELDS.includes(k) && !(stored && ['id', 'by'].includes(k)))) return 'request-refused';
  if (stored && (typeof m.id !== 'string' || !ID.test(m.id) || !['user', 'agent'].includes(m.by))) return 'request-refused';
  const body = m.kind === 'command' ? 'command' : m.kind === 'prompt' ? 'text' : null;
  if (!body || !str(m.name, 60) || !plain(m.name) || m[body === 'command' ? 'text' : 'command'] !== undefined || BOOLS.some((k) => m[k] !== undefined && typeof m[k] !== 'boolean')) return 'request-refused';
  if (!str(m[body], LIMITS.text)) return typeof m[body] === 'string' && m[body].length > LIMITS.text ? 'too-long' : 'request-refused';
  if (m.icon !== undefined && (typeof m.icon !== 'string' || !/^[a-z0-9-]{1,40}$/.test(m.icon))) return 'request-refused';
  if (m.key !== undefined && !keyOk(m.key)) return 'bad-key';
  if (m.url !== undefined && !urlOk(m.url)) return 'bad-url';
  // A prompt macro's send would start the next turn (after-turn) or reach a stopped chat (settle): only click, key, agent,
  // phone and setup. wait holds a chat's first prompt for the setup run, so it needs setup.
  if (m.kind === 'prompt' && (m.settle || m.afterTurn || m.stopOnSettle || m.wait || m.openPreview || m.url !== undefined)) return 'prompt-trigger';
  if (m.wait && !m.setup) return 'request-refused';
  return null;
}

// db: the ledger's (prefs is createChat's). home: <ownership>/projects. record: projects.mjs's (a project's record, or null).
// The file is written whole by replace(). Each entry's hash (its rev) as P9 last saved it is kept in prefs, not in the
// file, so an entry changed outside P9 lists as trusted: false until it is saved in P9 again (S3).
export function createMacros({ db, home, record }) {
  const pref = (key) => db.prepare('SELECT value FROM prefs WHERE key = ?').get(key)?.value ?? null;
  const put = (key, value) => db.prepare('INSERT INTO prefs (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, value);
  const revOf = (macro) => createHash('sha256').update(JSON.stringify(macro)).digest('hex');
  const fileOf = (project) => path.join(home, project, 'macros.json');

  // The entries P9 can use, and whether that is the whole file. An entry that would be refused on save (a hand edit) is
  // left out of the list, and then the file is never written over: a save or delete would lose what P9 could not read.
  async function read(project) {
    let text, list;
    try { text = await readFile(fileOf(project)); } catch (error) { if (error.code !== 'ENOENT') throw error; return { macros: [], whole: true }; }
    try { list = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(text)); } catch {} // a byte that is not UTF-8 is damage, not U+FFFD
    const macros = Array.isArray(list) ? list.filter((m) => !macroError(m, true)) : [];
    // Two entries with one id: a save or delete by that id would change both.
    return { macros, whole: Array.isArray(list) && macros.length === list.length && new Set(macros.map((m) => m.id)).size === macros.length };
  }
  const hashes = (project) => { try { return Object(JSON.parse(pref('macros-hash:' + project))); } catch { return {}; } };
  const listed = (project, macros) => { const kept = hashes(project); return macros.map((m) => ({ ...m, rev: revOf(m), trusted: kept[m.id] === revOf(m) })); };
  // Trust is added only after the file holds the entry, and removed before the file loses it, so a crash or a failed
  // write between the two leaves an entry untrusted, never the reverse. saved: the one entry P9 is saving now; every
  // other entry keeps the hash it had, so a save never trusts a hand edit.
  const trust = (project, list, saved) => {
    const old = hashes(project), kept = Object.fromEntries(list.filter((m) => typeof old[m.id] === 'string').map((m) => [m.id, old[m.id]]));
    if (saved) kept[saved.id] = revOf(saved);
    try { put('macros-hash:' + project, JSON.stringify(kept)); return true; } catch (error) {
      console.error(JSON.stringify({ event: 'P9_MACROS_HASH_FAILED', project, error: String(error.code ?? error.message).slice(0, 200) }));
      return false;
    }
  };
  const write = (project, list) => replace(fileOf(project), JSON.stringify(list, null, 2) + '\n');
  // Saves one at a time, so two edits never lose one another.
  let saving = Promise.resolve();
  const serial = (fn) => { const next = saving.then(fn); saving = next.catch(() => {}); return next; };
  const project = async (id) => (!home ? refused(503, 'projects-unavailable') : ID.test(id ?? '') && await record(id) ? null : refused(404, 'unknown-project'));

  return {
    list: async (id) => (await project(id)) ?? (async ({ macros, whole }) => ({ status: 200, macros: listed(id, macros), ...(!whole && { damaged: true }) }))(await read(id)),
    save: async (id, mid, body) => (await project(id)) ?? serial(async () => {
      const error = macroError(body);
      if (!ID.test(mid ?? '') || error) return refused(400, error ?? 'request-refused');
      const { macros, whole } = await read(id), others = macros.filter((m) => m.id !== mid), macro = { id: mid, ...body, by: 'user' };
      if (!whole) return refused(409, 'macros-file-invalid');
      if (others.length >= LIMITS.macros) return refused(409, 'too-many-macros');
      if (body.key && others.some((m) => m.key === body.key)) return refused(409, 'key-taken');
      for (const hook of ['setup', 'settle']) if (body[hook] && others.some((m) => m[hook])) return refused(409, hook + '-taken');
      const at = macros.findIndex((m) => m.id === mid);
      const next = at < 0 ? [...macros, macro] : macros.map((m) => (m.id === mid ? macro : m));
      // An approval this save does not match goes first, as on delete, whatever the file holds now.
      const old = hashes(id)[mid];
      if (old !== undefined && old !== revOf(macro) && !trust(id, others)) return refused(500, 'macros-trust-failed');
      await write(id, next);
      trust(id, next, macro); // a failed hash write keeps the save: the entry lists untrusted until it is saved again
      return { status: 200, macro: listed(id, [macro])[0] };
    }),
    remove: async (id, mid) => (await project(id)) ?? serial(async () => {
      const { macros, whole } = await read(id);
      if (!whole) return refused(409, 'macros-file-invalid');
      if (!macros.some((m) => m.id === mid)) return refused(404, 'unknown-macro');
      const next = macros.filter((m) => m.id !== mid);
      if (!trust(id, next)) return refused(500, 'macros-trust-failed');
      await write(id, next);
      return { status: 200, removed: mid };
    }),
  };
}
