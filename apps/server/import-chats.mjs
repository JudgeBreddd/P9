// Copies the chats from before P9 into it, and takes them out again (SECURITY.md § Earlier chats). old-chats.mjs finds and
// reads them in a worker; here each becomes a chat of P9's own. Loaded on first use (chat.mjs importChats).
// What is kept, in prefs: imported:<chat> { session, start, folder, at, last, opened?, shut?: the folder P9 may not open }, imported-project:<project> (what the
// project was when made), import-gone:<session> (the user deleted that chat, so it is not brought in again) and fork:<chat>,
// which has its first message start from a fork of the original (chat.mjs connect).
import { randomUUID } from 'node:crypto';
import { existsSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { inside } from './mission.mjs';
import { NAME } from './agents.mjs';
import { cutAt, openOldChats } from './old-chats.mjs';
import { MOVED } from './import-run.mjs';

const CHUNK = 20_000; // an agent's text, a piece
const busy = { status: 409, error: 'import-busy' };

// home: whose Claude Code and Codex folders are read. apart: P9's own folders. projectHome: where P9 keeps its projects' files.
// leaving: the chats "Remove" is taking out now; chat.mjs reads it, so those are not kept as deleted by the user.
// unlearn(): what the memory took from imported chats that are gone goes too.
// stopping: P9 is shutting down, so no further chat is started on.
export function createImportChats({ db, ledger, projects, workspace, home, apart, projectHome, leaving, unlearn = () => {}, folderCheck, outsideFolder, stopping = () => false, now = Date.now, open = openOldChats }) {
  const put = db.prepare('INSERT INTO prefs (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');
  const add = db.prepare("INSERT INTO conversations (id, provider, title, state, created, folder, project) VALUES (?, ?, ?, 'idle', ?, ?, ?)");
  const drop = db.prepare('DELETE FROM prefs WHERE key = ?');
  const kept = (prefix) => db.prepare('SELECT substr(key, ?) AS id, value FROM prefs WHERE key >= ? AND key < ?').all(prefix.length + 1, prefix, prefix.slice(0, -1) + ';')
    .flatMap(({ id, value }) => { try { return [{ id, value: JSON.parse(value) }]; } catch { return []; } });
  // As P9 keeps a folder: from the workspace when it is inside, else whole. Native, as the daemon resolves the workspace:
  // on Windows the JS realpathSync keeps a short name (RUNNER~1).
  const stored = (folder) => {
    let real = folder;
    try { real = realpathSync.native(folder); } catch {}
    return inside(workspace, real) ? path.relative(workspace, real).split(path.sep).join('/') : real;
  };
  const parsed = (value) => { try { return JSON.parse(value ?? 'null'); } catch { return null; } };
  const row = db.prepare('SELECT value FROM prefs WHERE key = ?'), place = db.prepare('SELECT project, session, folder FROM conversations WHERE id = ?');
  const moved = db.prepare(MOVED);
  const allowed = (folder) => folderCheck(folder).then(() => true, () => false);

  // Every session P9 has, or was told to drop: { session: why it is left out }.
  function known() {
    const out = {};
    for (const { session } of db.prepare('SELECT session FROM conversations WHERE session IS NOT NULL').all()) out[session] = 'here';
    for (const { value } of kept('sessions:')) for (const one of Object.values(value ?? {})) if (typeof one?.session === 'string') out[one.session] = 'here';
    for (const { id } of kept('import-gone:')) out[id] = 'deleted';
    for (const { value } of kept('imported:')) out[value.session] = 'here';
    return out;
  }
  // The same for one session, as of now.
  const has = db.prepare(`SELECT EXISTS (SELECT 1 FROM conversations WHERE session = ?1) OR EXISTS (SELECT 1 FROM prefs WHERE key = 'import-gone:' || ?1)
    OR EXISTS (SELECT 1 FROM prefs WHERE (key >= 'sessions:' AND key < 'sessions;' OR key >= 'imported:' AND key < 'imported;') AND instr(value, ?1)) AS n`);
  // The project on a folder, by its full path. With several on one: one not archived first, then one P9 may open, so an import
  // and "Use this folder" always mean the same project.
  const byFolder = async () => {
    const on = new Map(), rank = (p) => (p.archived ? 0 : 2) + (p.work.identity && !p.work.taken ? 1 : 0);
    for (const p of await projects.records()) if (typeof p.work?.folder === 'string') {
      const at = path.resolve(workspace, p.work.folder);
      if (!on.has(at) || rank(p) > rank(on.get(at))) on.set(at, p);
    }
    return on;
  };
  // Each chat with its place: on the folder as P9 keeps it, project the one already on it, shut when P9 may not open it.
  // One folder under two names (a link, a short name) is one place.
  async function look(reader) {
    const on = await byFolder();
    const { chats, left } = await reader.scan({ known: known(), projects: [...on.keys()], apart, now: now() });
    const places = new Map();
    for (const { folder } of chats) if (folder && !places.has(folder)) {
      const at = stored(folder), saved = on.get(path.resolve(workspace, at));
      const same = [...places.values()].find((p) => p.at === at);
      if (same) { places.set(folder, same); continue; }
      const outside = path.isAbsolute(at), expected = saved?.work.identity;
      const grant = outside && expected && !saved.work.taken ? await outsideFolder?.(at, expected) : null;
      const shut = outside ? !grant : !saved && !await allowed(at);
      places.set(folder, { at, project: shut ? null : saved?.id ?? null, shut, grant, chats: 0 });
    }
    for (const chat of chats) if (chat.folder) places.get(chat.folder).chats += 1;
    return { chats, left, places };
  }
  // What can be brought in: chats, the projects they go to, left out by reason, and the folders P9 may not open.
  const told = ({ chats, left, places }) => {
    const each = [...new Set(places.values())];
    return { chats: chats.length, from: [...new Set(chats.map((c) => c.provider))].sort().map((id) => NAME[id] ?? id), projects: each.filter((p) => !p.shut).length, left, outside: each.filter((p) => p.shut).map(({ at, chats }) => ({ folder: path.resolve(workspace, at), chats })) };
  };

  // What a project is, as far as the user can change it: the same later means they have not used it.
  const FIELDS = ['name', 'about', 'instructions', 'files', 'skills', 'icon', 'color', 'needsLabel', 'github', 'prMerge', 'archived', 'work', 'sprints', 'sprint'];
  const shape = (project) => JSON.stringify(FIELDS.map((key) => project[key] ?? null));

  async function projectOn(place) {
    if (place.project || place.shut) return place.project;
    const made = await projects.create({ name: cutAt(path.basename(path.resolve(workspace, place.at)), 120), work: { kind: 'linked', folder: place.at } });
    if (made.status !== 201) { place.shut = true; return null; }
    put.run('imported-project:' + made.project.id, JSON.stringify({ was: shape(made.project) }));
    return place.project = made.project.id;
  }
  // One chat, whole or not at all. Its session is not made P9's own, so P9 never writes to the original: the first message
  // forks it. There is a session to fork only in the folder it started in (home: whether the chat has that one); any other
  // chat starts from its text. start: that folder, looked at again before the fork. said, used: an open window lists the chat from this event alone.
  function copy(chat, turns, project, folder, home, shut, grant) {
    const said = turns.findLast((t) => t.role === 'user' && t.at)?.at ?? chat.first;
    const id = randomUUID(), events = [{ type: 'created', at: chat.first, data: { provider: chat.provider, title: chat.title, folder, ...(project && { project }), imported: true, said, used: chat.last ?? said } }];
    let at = chat.first, open = false;
    const end = () => { if (open) events.push({ type: 'turn-end', at, data: { stopReason: 'end_turn' } }); open = false; };
    for (const turn of turns) {
      if (turn.role === 'user') end();
      at = turn.at ?? at;
      if (turn.role === 'user') events.push({ type: 'user', at, data: { text: turn.text } });
      else for (let rest = (events.at(-1).type === 'update' ? '\n\n' : '') + turn.text; rest;) {
        const text = cutAt(rest, CHUNK);
        events.push({ type: 'update', at, data: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } } });
        rest = rest.slice(text.length);
      }
      open = true;
    }
    end();
    let made;
    db.exec('BEGIN');
    try {
      add.run(id, chat.provider, chat.title, chat.first, folder, project);
      made = ledger.bring(id, events);
      if (grant) put.run('outside:' + id, JSON.stringify({ folder, identity: grant.identity }));
      put.run('imported:' + id, JSON.stringify({ session: chat.session, start: chat.start, folder: chat.folder, at: now(), last: made.last, ...(shut && { shut }) }));
      put.run('fork:' + id, JSON.stringify({ session: chat.session, imported: true, through: made.last, since: made.last, ...(home ? { start: folder } : { history: true }) }));
      db.exec('COMMIT');
    } catch (error) { db.exec('ROLLBACK'); throw error; }
    // The watcher learns which agent the chat has, so a turn sent in it later is counted under that agent.
    try { ledger.tap?.({ cursor: made.first, conversation: id, ...events[0] }); } catch {}
  }
  // Before the question, by itself as a window opens: the chats are counted from their files alone. Their folders, some of
  // which a Mac asks the user about, are looked in once the user has said yes (bring).
  async function find(reader) {
    const { chats, from, left } = told({ ...await reader.scan({ known: known(), projects: [], apart, now: now(), look: false }), places: new Map() });
    return { status: 200, chats, from, left };
  }
  async function bring(reader) {
    const seen = await look(reader), made = { chats: 0, failed: 0 }, starts = new Map(), joined = new Set();
    for (const chat of seen.chats) {
      if (stopping()) break;
      try {
        const turns = await reader.read(chat);
        const place = chat.folder ? seen.places.get(chat.folder) : null, start = stored(chat.start);
        if (place?.grant && !await outsideFolder(place.at, place.grant.identity)) { place.shut = true; place.project = null; }
        const project = place && await projectOn(place);
        const grant = project && start === place.at && place.grant;
        if (!starts.has(start) && !path.isAbsolute(start)) starts.set(start, await allowed(start));
        const home = Boolean(grant || starts.get(start));
        if (has.get(chat.session).n) continue; // it came in another way meanwhile
        copy(chat, turns, project, home ? start : '', home, place?.shut && path.resolve(workspace, place.at), grant);
        made.chats += 1;
        if (project) joined.add(project);
      } catch (error) { made.failed += 1; console.error('P9_IMPORT_FAILED', error?.code ?? error?.message); }
    }
    return { status: 200, ...told(seen), ...made, projects: joined.size };
  }
  // "Use this folder": the user's one yes for a folder P9 could not open (target: that folder as just confirmed, chat.mjs
  // outsideCheck). Makes the project on it, or takes the one there, and puts the chats waiting for it in: nothing is read or
  // brought in again. A chat the user has moved stays where it is. Pressed twice, nothing is left to do the second time.
  async function use(target) {
    const at = target.folder, waits = () => kept('imported:').filter(({ value }) => value?.shut && stored(value.shut) === at);
    const on = (await byFolder()).get(at);
    if (!on && !waits().length) return { status: 409, error: 'nothing-waiting' };
    const pick = async () => { if (!await outsideFolder(at, target.identity)) throw new Error('unsafe-path'); return target; };
    const made = on ? await projects.allowFolder(on.id, pick) : await projects.create({ name: cutAt(path.basename(at) || at, 120), work: { kind: 'linked', folder: at } }, pick);
    if (!made.project) return { status: made.status, error: made.error };
    const project = made.project.id;
    if (!on) put.run('imported-project:' + project, JSON.stringify({ was: shape(made.project) }));
    let chats = 0;
    for (const { id, value } of waits()) {
      const chat = place.get(id);
      if (!chat || chat.project || moved.get(id)) continue;
      // Its first message is still to come and it began in this folder: it goes on from the original there.
      const fork = parsed(row.get('fork:' + id)?.value), home = fork?.imported && !chat.session && stored(value.start) === at;
      const { shut, ...rest } = value;
      if (home) {
        const { history, ...from } = fork;
        db.exec('BEGIN');
        try {
          db.prepare('UPDATE conversations SET folder = ? WHERE id = ?').run(at, id);
          put.run('fork:' + id, JSON.stringify({ ...from, start: at }));
          db.exec('COMMIT');
        } catch (error) { db.exec('ROLLBACK'); throw error; }
      }
      // It waits until it is in: a move that did not go through leaves it as it was, for the next press.
      const went = await projects.chats.move(id, { project }, { imported: true }).catch(() => null);
      if (went?.status !== 200) {
        if (home && place.get(id)) {
          db.prepare('UPDATE conversations SET folder = ? WHERE id = ?').run(chat.folder, id);
          put.run('fork:' + id, JSON.stringify(fork));
        }
        continue;
      }
      put.run('imported:' + id, JSON.stringify(rest));
      chats += 1;
    }
    return { status: 200, project, name: made.project.name, chats };
  }

  // A chat the user has not touched since: no event after the copy but what P9 writes by itself, nothing set on it and no
  // scheduled prompt from or to it. Leaving a project is P9's own only when that project's removal
  // did it (projects.mjs marks it removed).
  const touched = db.prepare(`SELECT 1 FROM events WHERE conversation = ? AND cursor > ? AND type NOT IN ('folder', 'archived', 'opened')
    AND NOT (type = 'project' AND (data ->> '$.removed' IS NOT NULL OR data ->> '$.imported' IS NOT NULL)) LIMIT 1`);
  const state = db.prepare('SELECT state FROM conversations WHERE id = ?'), pref = db.prepare('SELECT 1 FROM prefs WHERE key IN (?, ?) LIMIT 1');
  const planned = (where, ...of) => { try { return db.prepare(`SELECT 1 FROM schedules WHERE ${where} LIMIT 1`).get(...of); } catch { return null; } }; // no schedules table: none
  const used = (id, last) => state.get(id)?.state !== 'idle' || Boolean(touched.get(id, last) || pref.get('pinned:' + id, 'quick-note:' + id)
    || planned('chat = ? OR owner = ?', id, id));
  // What the user made in a project that is not part of what it is (FIELDS): macros, rules or ideas of their own, and a scheduled
  // prompt or script that runs in it.
  const own = db.prepare('SELECT 1 FROM project_memory WHERE project = ? AND chat IS NULL LIMIT 1');
  const holds = (id) => Boolean(own.get(id) || planned("start ->> '$.project' = ? OR script ->> '$.project' = ?", id, id)) || Boolean(projectHome) && existsSync(path.join(projectHome, id, 'macros.json'));
  async function remove() {
    const out = { chats: 0, kept: 0, projects: 0 };
    for (const { id, value } of kept('imported:')) {
      if (!state.get(id)) { drop.run('imported:' + id); continue; }
      if (used(id, value.last)) { out.kept += 1; continue; }
      leaving.add(id);
      const gone = await projects.chats.delete(id).catch(() => null);
      leaving.delete(id);
      out[gone?.status === 200 ? 'chats' : 'kept'] += 1;
    }
    unlearn();
    for (const { id, value } of kept('imported-project:')) {
      const { project } = await projects.get(id);
      if (!project) { drop.run('imported-project:' + id); continue; }
      if (project.chats || shape(project) !== value.was || holds(id)) continue;
      if ((await projects.remove(id, {})).status === 200) out.projects += 1;
    }
    return { status: 200, ...out };
  }

  let running = false;
  const alone = (work) => async (...args) => {
    if (running) return busy;
    running = true;
    try { return await work(...args); } finally { running = false; }
  };
  const reading = (work) => alone(async () => {
    const reader = open({ home });
    try { return await work(reader); } finally { await reader.close(); }
  });
  return { find: reading(find), bring: reading(bring), remove: alone(remove), use: alone(use) };
}
