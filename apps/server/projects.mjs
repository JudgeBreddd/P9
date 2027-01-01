// Projects (N1, threat model row N1, 2026-11-08). A project is an id that never changes plus its record. P9's own
// folder for it, <ownership>/projects/<id>/, holds project.json (name, about, where the work happens), instructions.md,
// files/ (the files added to the project) and state/ (kept for the memory layer's handoffs). The work folder is where
// the project's chats start: In P9, a folder the user already has (linked), or one new folder P9 made for it (new).
// Nothing here writes, moves or deletes anything in a work folder: the only write that names one is createDirectory for
// "new folder somewhere else". A chat's project is the conversations.project column, set only by the user.
import { remoteOk } from './worker-folders.mjs';
import { link, lstat, mkdir, open, readdir, readFile, rename, rm, unlink } from 'node:fs/promises';
import { mkdirSync, readFileSync, renameSync } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import path from 'node:path';
import { createDirectory, listDirectory, lockedName } from '../../packages/files/index.mjs';
import { MARKED, hashOf, isPlan, seenKey, writerKey } from './sprint-files.mjs';
import { stillAuthorized } from './authority.mjs';
import { hasOwned } from './ledger.mjs';
import { info, place } from './chat-notes.mjs';
import { MAX_LISTED, NAME, card, drop, listIn, onOf, publish, stage, walk } from './skills.mjs';

const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const MAX_NAME = 120, MAX_ABOUT = 4000, MAX_INSTRUCTIONS = 32000, MAX_FILE = 4 * 1024 * 1024, MAX_FILES = 200;
// What the user's Approve on a pull request does about merging, unless they change it for that one (pr-review.mjs).
// Nothing chosen is 'me'.
export const MERGES = ['agent', 'auto', 'me'];
const AGENT_FILES = ['AGENTS.md', 'CLAUDE.md'];
const refused = (status, error) => ({ status, error });
const text = (value, max) => typeof value === 'string' && value.length <= max && value.isWellFormed();
// One path part, as packages/files' partsFor checks each part: no separators, control characters or colons, not . or ..,
// at most 255 bytes, not a locked name (File protection's list, .p9-*) while File protection is on.
const partOk = (name) => typeof name === 'string' && name.length > 0 && name.isWellFormed() && Buffer.byteLength(name) <= 255
  && !/[\\/\x00-\x1f:]/.test(name) && name !== '.' && name !== '..' && !/^\.p9-/i.test(name) && !lockedName(name);
// A body with only these keys (an unknown key is refused, not ignored).
const only = (body, keys) => !!body && typeof body === 'object' && !Array.isArray(body) && Object.keys(body).every((key) => keys.includes(key));

// The record lands whole: a temp file in the same folder, synced, renamed over the old one.
// commit: for a caller whose last checks and own record must land with the file as one step (macros.mjs). It is called
// once the file is staged, with publish (a synchronous rename), so nothing runs between its checks, the rename and what
// it writes after. A reason it returns is returned; unless it published, the staged file is removed (a throw too).
export async function replace(file, content, commit) {
  const temporary = file + '.p9-tmp-' + randomUUID();
  const handle = await open(temporary, 'wx', 0o600);
  try { await handle.writeFile(content); await handle.sync(); } finally { await handle.close(); }
  if (commit) {
    let published = false;
    try { return commit(() => { renameSync(temporary, file); published = true; }); } finally { if (!published) await unlink(temporary).catch(() => {}); }
  }
  try { await rename(temporary, file); } catch (error) { await unlink(temporary).catch(() => {}); throw error; }
}
// An added file never replaces one: a temp file, then link() to the name, which fails with EEXIST (createFile's way).
async function addNew(folder, name, bytes) {
  const temporary = path.join(folder, '.p9-new-' + randomUUID());
  const handle = await open(temporary, 'wx', 0o600);
  try {
    try { await handle.writeFile(bytes); await handle.sync(); } finally { await handle.close(); }
    await link(temporary, path.join(folder, name));
  } finally { await unlink(temporary).catch(() => {}); }
}

// home: <ownership>/projects. folderCheck: chat.mjs's "Start in" check (row 24), which resolves to the folder's listing.
// db, row, emit, stop, recovered: chat.mjs's, for the chats in a project. remove: chat.mjs's delete of a chat's ledger rows and
// of its photos no other chat names (O35); it returns what the chat had spent.
// Step 1b (threat model row N1b): the stored folder of a chat that starts in its In P9 project's own files/. Not a path:
// ':' is refused in every workspace-relative folder, and it is never absolute, so no client can send it as one.
export const IN_P9 = ':project-files';
// settled (U11 hooks): called with a chat just archived, for its settle macro; restored, with one brought back; moved, with a chat moved to another project
// (its pending hooks are refused).
export function createProjects({ home, workspace, folderCheck, outsideCheck, db, row, emit, stop, settled, restored, moved, recovered, remove, opens, isOpen = () => false, sprintFiles, crashAt, refuseUnarchive, dropLinks, changed = () => {}, dropped = () => {}, everyOn = () => true }) {
  const folderOf = (id) => path.join(home, id);
  // U11 (O282): one read/write lock per project. Every read-then-save of its record (Locate, Settings, the sprint set)
  // holds it alone; a macro run's preflight (macros.mjs, from its first read of the chat to its first write) shares it, so
  // runs never block each other. Taken with no await before it; a conflict is refused, never queued. lock(id, shared): a
  // release function (safe to call twice), or null. locks: id -> -1 (a writer) or the count of readers.
  const locks = new Map();
  const lock = (id, shared = false) => {
    const n = locks.get(id) ?? 0;
    if (shared ? n < 0 : n !== 0) return null;
    locks.set(id, shared ? n + 1 : -1);
    let held = true;
    return () => { if (!held) return; held = false; const m = locks.get(id); if (m > 1) locks.set(id, m - 1); else locks.delete(id); };
  };
  const locked = async (id, fn) => { const unlock = lock(id); if (!unlock) return refused(409, 'locating'); try { return await fn(); } finally { unlock(); } };
  const filesOf = (id) => path.join(home, id, 'files');
  async function record(id) {
    if (!home || typeof id !== 'string' || !ID.test(id)) return null;
    try {
      // The project's own folder, not a link someone put in its place.
      if (!(await lstat(folderOf(id))).isDirectory()) return null;
      const value = JSON.parse(await readFile(path.join(folderOf(id), 'project.json'), 'utf8'));
      return value?.id === id && typeof value.name === 'string' && value.work && typeof value.work.kind === 'string' ? value : null;
    } catch { return null; }
  }
  const instructions = (id) => readFile(path.join(folderOf(id), 'instructions.md'), 'utf8').catch(() => '');
  // changed: a window reading the projects reads them again (a rename shows without a reload).
  const save = async (value) => { await replace(path.join(folderOf(value.id), 'project.json'), JSON.stringify(value, null, 2) + '\n'); changed(value.id); };
  // The user's instructions for every chat, in a project or not: instructions.md beside the projects' folders.
  const everyFile = home && path.join(home, 'instructions.md');
  // null: none was ever written (or something else has its name).
  const everyChat = () => { try { return home && info(everyFile)?.isFile() ? readFileSync(everyFile, 'utf8') : null; } catch { return null; } };
  async function files(id) {
    const names = await readdir(filesOf(id)).catch(() => []);
    const out = [];
    for (const name of names.sort()) {
      if (name.startsWith('.p9-')) continue;
      const info = await lstat(path.join(filesOf(id), name)).catch(() => null);
      if (info?.isFile()) out.push({ name, size: info.size });
    }
    return out;
  }
  // One yes per project (SECURITY.md § A chat's folder outside the workspace): the work record is the only place it is kept,
  // folder and identity, or taken when the user took it back. An older project has neither: its chats go by their own yes.
  const outside = (value) => value.work.kind !== 'p9' && path.isAbsolute(value.work.folder);
  // The project's word on a chat whose folder is the project's own, { folder, identity } or { taken: true }; null when it
  // has none. A project that cannot be read opens nothing.
  async function folderYes(chat) {
    if (!chat?.project || !path.isAbsolute(chat.folder ?? '')) return null;
    const value = await record(chat.project);
    if (!value) return { taken: true };
    return value.work.folder === chat.folder && (value.work.taken || value.work.identity) ? value.work : null;
  }
  // The project's folder outside the workspace, checked as it is now.
  const outsideNow = (value) => (value.work.taken ? Promise.reject(new Error('unsafe-path')) : outsideCheck(value.work.folder, value.work.identity));
  // Where a chat in this project starts: its work folder, or for In P9 the marker IN_P9 (step 1b, threat model row N1b).
  const startFolder = (value) => (value.work.kind === 'p9' ? IN_P9 : value.work.folder);
  // An IN_P9 chat's folder, found again from its project id at every start: that project's own files/, a real folder with
  // no link below projects/. null when the chat is no longer in an In P9 project (it then starts in the workspace).
  async function filesStart(id) {
    const value = await record(id); // null for anything but a project's UUID
    return value?.work.kind === 'p9' ? ownFiles(value.id) : null;
  }
  // O309: what the Current project file tree reads for a project: In P9 its own files/ (ownFiles), else its work folder,
  // checked against the saved work folder. A legacy absolute path is still checked on every read.
  // expect: the folder the asking window holds for it; another window's Locate since is a 409, so its copy is never tagged
  // with a folder it was not read from.
  async function readRoot(id, expect) {
    const value = await record(id);
    if (!value) return null;
    if (value.work.kind === 'p9') return { root: await ownFiles(value.id), privateRoot: true };
    if (expect !== undefined && expect !== value.work.folder) return { status: 409, error: 'project-moved' };
    if (path.isAbsolute(value.work.folder)) {
      const target = await outsideNow(value);
      return { root: target.folder, workspace, wide: target.wide };
    }
    await folderCheck(value.work.folder);
    return { root: path.resolve(workspace, value.work.folder), privateRoot: false };
  }
  // Any project's own files/ (step 1d, threat model row N1d: its chats' agents read there without being asked), with the
  // same check as filesStart: projects/<id>/ and files/ real folders, no link. null when there is no such project.
  async function ownFiles(id) {
    if (!(await record(id))) return null;
    for (const folder of [folderOf(id), filesOf(id)]) if (!(await lstat(folder)).isDirectory()) throw new Error('unsafe-path');
    return filesOf(id);
  }
  const pref = (key) => { try { return JSON.parse(db.prepare('SELECT value FROM prefs WHERE key = ?').get(key)?.value ?? 'null'); } catch { return null; } };
  const githubOf = (id) => ID.test(id ?? '') ? pref('project-github:' + id) : null;
  const mergeOf = (id) => { const v = ID.test(id ?? '') ? pref('project-merge:' + id) : null; return MERGES.includes(v) ? v : 'me'; };
  const prepOf = (sprint) => (ID.test(sprint ?? '') ? pref('prep:' + sprint) : null);
  const started = (sprint) => (ID.test(sprint ?? '') ? pref('sprint-start:' + sprint) : null);
  // Close sprint's record: { at, by, record } (delegate.mjs, closeSprint). Kept here, not in the sprint's folder, which an agent can write.
  const closed = (sprint) => (ID.test(sprint ?? '') ? pref('sprint-close:' + sprint) : null);
  // H2, standing merge (SECURITY.md § Standing merge): may the sprint's lead merge (sprint_event before-merge answers
  // merge allowed), or is merge the owner's. Kept here, never in the sprint's folder an agent writes; only the owner's
  // desktop route sets it. A sprint made from this version on starts with it off. The sprints there already the first
  // time this version runs keep merge allowed, as they had it: each is recorded on once, then never looked for again.
  const put = (key, value) => db.prepare('INSERT INTO prefs (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, JSON.stringify(value));
  if (db && sprintFiles && pref('merge-kept') === null) { for (const id of sprintFiles.all()) if (pref('merge:' + id) === null) put('merge:' + id, true); put('merge-kept', true); }
  const merge = (sprint) => ID.test(sprint ?? '') && pref('merge:' + sprint) === true;
  // H2: who wrote a Setup file the owner has not seen in this text: the writer P9 recorded (an agent through P9's tools),
  // or, for text P9 did not record, someone outside its Setup tools. Seen: the owner's own save, a Seen press, Start's
  // approval of that text, or New sprint's own files. An empty file and P9's empty plan are not marked.
  const unseen = (sprint, f) => {
    if (!MARKED.test(f.name) || !f.text.trim() || isPlan(f.text) || pref(seenKey(sprint, f.name)) === f.hash || started(sprint)?.files?.[f.name] === f.hash) return null;
    const w = pref(writerKey(sprint, f.name));
    return w?.hash !== f.hash || typeof w.by !== 'string' ? 'someone outside P9\'s Setup tools' : w.by === 'the user' ? null : w.by;
  };
  const listed = (sprint) => sprintFiles.list(sprint).map((f) => { const by = unseen(sprint, f); return by ? { ...f, unseen: by } : f; });
  const saw = (sprint, name, hash) => put(seenKey(sprint, name), hash);
  const preps = (project) => db.prepare("SELECT key, value FROM prefs WHERE key LIKE 'prep:%'").all()
    .map((r) => { try { return { id: r.key.slice(5), ...JSON.parse(r.value) }; } catch { return null; } }).filter((p) => p?.project === project);
  // A gone or refused work folder is reported, never thrown. AGENTS.md and CLAUDE.md are seen in the listing only.
  // full: one project the user opened. The list of all of them is read by itself whenever a window opens, so it looks in no
  // work folder: a Mac asks the user before a program may read some (Documents, a removable drive).
  async function view(value, full = true) {
    let entries = value.work.kind === 'p9' ? [] : null;
    if (full && !entries) try {
      if (path.isAbsolute(value.work.folder)) {
        const target = await outsideNow(value);
        entries = await listDirectory(target.folder, '', { workspace, wide: target.wide });
      } else entries = await folderCheck(value.work.folder);
    } catch { entries = null; }
    const chats = db.prepare('SELECT COUNT(*) AS n FROM conversations WHERE project = ?').get(value.id).n;
    // D1, D3, D4: each chat in the project that has a sprint folder, with its files' text (SECURITY.md § Sprint files).
    // A prep (Start sprint) is listed before its lead chat exists: prep true, its title the one it was made with.
    const sprints = full && sprintFiles ? [...db.prepare('SELECT id, title FROM conversations WHERE project = ? ORDER BY created').all(value.id),
      ...preps(value.id).filter((p) => !row(p.id))]
      .filter((c) => sprintFiles.exists(c.id)).map((c) => ({ lead: c.id, title: c.title, files: listed(c.id), prep: !row(c.id),
        ...(started(c.id) && { started: started(c.id) }), ...(pref('paused:' + c.id) && { paused: true }), merge: merge(c.id), ...(closed(c.id) && { closed: { at: closed(c.id).at, by: closed(c.id).by } }) })) : [];
    // Two projects may use one work folder (N1 spec, 2026-11-08): the others using it, for the dialog to name.
    const where = value.work.kind === 'p9' ? null : path.resolve(workspace, value.work.folder);
    const sharedWith = [];
    if (full && where) for (const name of await readdir(home).catch(() => [])) {
      const other = name === value.id ? null : await record(name);
      if (other && other.work.kind !== 'p9' && path.resolve(workspace, other.work.folder) === where) sharedWith.push({ id: other.id, name: other.name });
    }
    const github = githubOf(value.id);
    return { ...(github && { github }), id: value.id, name: value.name, about: value.about, archived: value.archived === true, created: value.created,
      ...(value.icon && { icon: value.icon }), ...(value.color && { color: value.color }), ...(typeof value.needsLabel === 'string' && { needsLabel: value.needsLabel }),
      ...(pref('project-merge:' + value.id) && { prMerge: mergeOf(value.id) }), work: { kind: value.work.kind, folder: value.work.kind === 'p9' ? null : value.work.folder },
      ...(outside(value) && { outside: value.work.taken ? 'taken' : value.work.identity ? 'allowed' : 'unconfirmed' }),
      chats,
      ...(full && { found: entries !== null, agentFiles: (entries ?? []).filter((entry) => !entry.dir && AGENT_FILES.includes(entry.name)).map((entry) => entry.name), instructions: await instructions(value.id), files: await files(value.id), skills: await listIn(skillsOf(value.id), onOf(value.skills)), sharedWith, sprints, sprint: sprintOf(value) }) };
  }

  // Skills (SECURITY.md § Skills). A project's are in its own skills/; the all-chats ones in skills/ beside projects/
  // (id null), switched on in prefs. A skill is on when its name is in the on record with the digest it had then.
  const skillsOf = (id) => (id === null ? path.join(path.dirname(home), 'skills') : path.join(folderOf(id), 'skills'));
  // One switch of the on record, with no await between its read and its write. Locked per project; all chats' is one pref.
  const switchOn = (id, change) => (id === null ? (async () => { put('skills-on', change(onOf(pref('skills-on')))); changed(); return { status: 200 }; })()
    : locked(id, async () => { const value = await record(id); if (!value) return refused(404, 'unknown-project'); await save({ ...value, skills: change(onOf(value.skills)) }); return { status: 200 }; }));
  const scopeOk = async (id) => (id === null ? Boolean(home && db) : Boolean(await record(id)));
  const skillList = async (id) => (id === null ? { status: 200, skills: await listIn(skillsOf(null), onOf(pref('skills-on'))) }
    : (await record(id)) ? { status: 200, skills: await listIn(skillsOf(id), onOf((await record(id)).skills)) } : refused(404, 'unknown-project'));
  // The skills a chat's agent is told about, in the order the note lists them: its project's, then the all-chats ones a
  // project's skill of the same name does not hide. A Delegate worker opened with skills keeps only those (skills:<chat>).
  async function skillsFor(conversation) {
    const value = conversation.project ? await record(conversation.project) : null, out = [], seen = new Set();
    for (const [scope, on] of [[value?.id ?? null, value && onOf(value.skills)], [null, onOf(pref('skills-on'))]]) {
      if (!on) continue;
      for (const [name, s] of Object.entries(on)) if (!seen.has(name)) { seen.add(name); out.push({ name, description: s.description, digest: s.digest, scope }); }
    }
    const only = ID.test(conversation.id ?? '') ? pref('skills:' + conversation.id) : null;
    return (Array.isArray(only) ? out.filter((s) => only.includes(s.name)) : out).slice(0, MAX_LISTED);
  }

  // A1, A4: a project's sprint source (a repository address, '' = the folder a worker would start in) and its own setup
  // command ('' = none; /delegation keeps none). Written only by the user's own route (SECURITY.md § Worker folders).
  const sprintOf = (value) => ({ source: typeof value.sprint?.source === 'string' && remoteOk(value.sprint.source) ? value.sprint.source : '',
    setup: typeof value.sprint?.setup === 'string' && value.sprint.setup.length <= 2000 ? value.sprint.setup : '' });

  const store = {
    githubOf, mergeOf,
    setGithub: (id, body, inspect) => locked(id, async () => {
      const value = await record(id);
      if (!value) return refused(404, 'unknown-project');
      if (!only(body, ['folder']) || !(body.folder === null || text(body.folder, 4096))) return refused(400, 'request-refused');
      const folder = body.folder;
      const choice = folder === null ? null : await inspect(folder);
      if (choice?.error) return refused(409, choice.error);
      stillAuthorized();
      put('project-github:' + id, choice);
      changed();
      return { status: 200, project: await view(value) };
    }),
    async sprintSet(id) { const value = await record(id); return value ? sprintOf(value) : null; },
    setSprintSet: (id, body) => locked(id, async () => {
      const value = await record(id);
      if (!value) return refused(404, 'unknown-project');
      if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).sort().join() !== 'setup,source' || !text(body.setup, 2000) || typeof body.source !== 'string') return refused(400, 'request-refused');
      const source = body.source.trim();
      if (source && !remoteOk(source)) return refused(400, 'source-refused');
      const next = { ...value, sprint: { source, setup: body.setup } };
      stillAuthorized();
      await save(next);
      return { status: 200, project: await view(next) };
    }),
    async list() {
      const names = home ? await readdir(home).catch(() => []) : [];
      const out = [];
      for (const name of names) { const value = await record(name); if (value) out.push(await view(value, false)); }
      return { status: 200, projects: out.sort((a, b) => a.created - b.created) };
    },
    async get(id) {
      const value = await record(id);
      return value ? { status: 200, project: await view(value) } : refused(404, 'unknown-project');
    },
    // work: { kind: 'p9' } | { kind: 'linked', folder } | { kind: 'new', parent, name }.
    async create(body, checkPick = folderCheck) {
      if (!home) return refused(503, 'projects-unavailable');
      if (!only(body, ['name', 'about', 'instructions', 'work']) || !text(body.name, MAX_NAME) || !body.name.trim()
          || (body.about !== undefined && !text(body.about, MAX_ABOUT)) || (body.instructions !== undefined && !text(body.instructions, MAX_INSTRUCTIONS))
          || !body.work || typeof body.work !== 'object') return refused(400, 'request-refused');
      const work = body.work;
      let folder = null, picked = null;
      if (work.kind === 'linked' && only(work, ['kind', 'folder']) && typeof work.folder === 'string') {
        try { picked = await checkPick(work.folder); } catch { return refused(400, 'folder-refused'); }
        folder = picked?.identity ? picked.folder : work.folder; // outside: as it was checked, so every comparison finds it
      } else if (work.kind === 'new' && only(work, ['kind', 'parent', 'name']) && typeof work.parent === 'string' && partOk(work.name)) {
        try { picked = await checkPick(work.parent); } catch { return refused(400, 'folder-refused'); }
        folder = path.isAbsolute(work.parent) ? path.join(path.resolve(work.parent), work.name) : (work.parent ? work.parent + '/' + work.name : work.name);
      } else if (!(work.kind === 'p9' && only(work, ['kind']))) return refused(400, 'request-refused');
      const id = randomUUID();
      const value = { id, name: body.name.trim(), about: body.about ?? '', work: { kind: work.kind, folder, ...(work.kind === 'linked' && picked?.identity && { identity: picked.identity }) }, created: Date.now(), archived: false };
      await mkdir(home, { recursive: true, mode: 0o700 });
      await mkdir(folderOf(id), { mode: 0o700 });
      try {
        await mkdir(filesOf(id), { mode: 0o700 });
        await mkdir(path.join(folderOf(id), 'state'), { mode: 0o700 });
        await replace(path.join(folderOf(id), 'instructions.md'), body.instructions ?? '');
        const outsideNew = work.kind === 'new' && path.isAbsolute(work.parent);
        if (!outsideNew) await save(value);
        // The one folder P9 makes outside its own: a single mkdir that fails on a name already there.
        if (work.kind === 'new') {
          try {
            if (outsideNew) {
              await outsideCheck(picked.folder, picked.identity);
              await createDirectory(picked.folder, work.name);
              value.work.identity = (await outsideCheck(folder)).identity;
            } else await createDirectory(workspace, folder);
          } catch (error) { throw Object.assign(new Error('folder'), { reply: refused(error.code === 'EEXIST' ? 409 : 400, error.code === 'EEXIST' ? 'folder-exists' : 'folder-refused') }); }
        }
        if (outsideNew) await save(value);
      } catch (error) {
        dropped(id); // no page is written into it any more
        await rm(folderOf(id), { recursive: true, force: true });
        if (error.reply) return error.reply;
        throw error;
      }
      return { status: 201, project: await view(value) };
    },
    // name, about, instructions, archived (archive hides without deleting), icon and color (names the web app draws
    // from its own list, project-icon.tsx; an unknown one draws the folder in the theme's colour; '' clears it),
    // needsLabel (the label that puts a PR under Needs me on the GitHub page; '' is the page's own default),
    // prMerge (mergeOf; kept in prefs, never in the project's folder).
    update: (id, body) => locked(id, async () => {
      const value = await record(id);
      if (!value) return refused(404, 'unknown-project');
      if (!only(body, ['name', 'about', 'instructions', 'archived', 'icon', 'color', 'needsLabel', 'prMerge']) || !Object.keys(body).length
          || ['icon', 'color'].some((k) => body[k] !== undefined && (typeof body[k] !== 'string' || !/^[a-z0-9-]{0,32}$/.test(body[k])))
          || (body.needsLabel !== undefined && !text(body.needsLabel, 50)) || (body.prMerge !== undefined && !MERGES.includes(body.prMerge))
          || (body.name !== undefined && (!text(body.name, MAX_NAME) || !body.name.trim())) || (body.about !== undefined && !text(body.about, MAX_ABOUT))
          || (body.instructions !== undefined && !text(body.instructions, MAX_INSTRUCTIONS)) || (body.archived !== undefined && typeof body.archived !== 'boolean'))
        return refused(400, 'request-refused');
      if (body.instructions !== undefined) await replace(path.join(folderOf(id), 'instructions.md'), body.instructions);
      const next = { ...value, ...(body.name !== undefined && { name: body.name.trim() }), ...(body.about !== undefined && { about: body.about }),
        ...(body.archived !== undefined && { archived: body.archived }), ...(body.icon !== undefined && { icon: body.icon || undefined }),
        ...(body.color !== undefined && { color: body.color || undefined }),
        ...(body.needsLabel !== undefined && { needsLabel: body.needsLabel.trim() || undefined }) };
      if (body.prMerge !== undefined) { stillAuthorized(); put('project-merge:' + id, body.prMerge); }
      await save(next);
      return { status: 200, project: await view(next) };
    }),
    // Locate: a linked or new project's work folder is somewhere else now. Only the record changes, and the project's
    // chats that started in the old folder start in the new one; neither folder is touched.
    // U11 (O282): the whole Locate holds the project's lock (the save, then the chats' move).
    relocate: (id, body, checkPick = folderCheck) => locked(id, async () => {
      const value = await record(id);
      if (!value) return refused(404, 'unknown-project');
      if (value.work.kind === 'p9') return refused(409, 'nothing-to-locate');
      if (!only(body, ['folder']) || typeof body.folder !== 'string') return refused(400, 'request-refused');
      let picked;
      try { picked = await checkPick(body.folder); } catch { return refused(400, 'folder-refused'); }
      stillAuthorized();
      const folder = picked?.identity ? picked.folder : body.folder;
      const next = { ...value, work: { kind: value.work.kind, folder, ...(picked?.identity && { identity: picked.identity }) } };
      await save(next);
      const moved = db.prepare('UPDATE conversations SET folder = ? WHERE project = ? AND folder = ? RETURNING id').all(folder, id, value.work.folder);
      for (const chat of moved) {
        if (picked?.identity) put('outside:' + chat.id, { folder, identity: picked.identity });
        else db.prepare('DELETE FROM prefs WHERE key = ?').run('outside:' + chat.id);
      }
      return { status: 200, project: await view(next) };
    }),
    // The user's yes for the folder this project has now: given again after it was taken back, or first for an older project.
    async allowFolder(id, checkPick) {
      const value = await record(id);
      if (!value) return refused(404, 'unknown-project');
      return outside(value) ? store.relocate(id, { folder: value.work.folder }, checkPick) : refused(409, 'nothing-to-allow');
    },
    // Taken back: saved first, so nothing starts there from here on. Then every chat still open in that folder which may no
    // longer be there is stopped: this project's, and one moved out of it since. A chat with its own yes, or another
    // project's, stays. left: how many could not be confirmed stopped.
    takeFolder: (id) => locked(id, async () => {
      const value = await record(id);
      if (!value) return refused(404, 'unknown-project');
      if (!outside(value)) return refused(409, 'nothing-to-take-back');
      stillAuthorized();
      const next = { ...value, work: { kind: value.work.kind, folder: value.work.folder, taken: true } };
      await save(next);
      const ended = [];
      for (const chat of db.prepare('SELECT id FROM conversations WHERE folder = ?').all(value.work.folder)) {
        if (isOpen(chat.id) && row(chat.id) && !await opens(row(chat.id))) ended.push(stop(chat.id, { by: { by: 'folder' } }));
      }
      const results = await Promise.all(ended.map((one) => one.catch(() => 'cleanup-failed')));
      return { status: 200, project: await view(next), stopped: results.filter((r) => r === 'stopped').length, left: results.filter((r) => r !== 'stopped').length };
    }),
    // Its chats always move to Chats, never deleted with it (N1 spec, 2026-11-08). Only P9's own folder for the
    // project is removed; the work folder, whatever its kind, is left as it is. The body is empty.
    async remove(id, body) {
      const value = await record(id);
      if (!value) return refused(404, 'unknown-project');
      if (!only(body, [])) return refused(400, 'request-refused');
      const moved = [];
      dropped(id); // its lines go first, so no chat takes them along
      for (const { id: chat } of db.prepare('SELECT id FROM conversations WHERE project = ?').all(id)) {
        await chats.move(chat, { project: null }, { removed: true });
        moved.push(chat);
      }
      await rm(folderOf(id), { recursive: true, force: true });
      db.prepare('DELETE FROM prefs WHERE key IN (?, ?, ?)').run('project-github:' + id, 'project-merge:' + id, 'imported-project:' + id);
      changed();
      return { status: 200, deleted: id, moved };
    },
    // Added files: saved in files/ only, never over a name already there.
    async addFile(id, body) {
      const value = await record(id);
      if (!value) return refused(404, 'unknown-project');
      if (!only(body, ['name', 'data']) || !partOk(body.name) || typeof body.data !== 'string' || body.data.length > Math.ceil(MAX_FILE / 3) * 4 + 4
          || !/^[A-Za-z0-9+/]*={0,2}$/.test(body.data)) return refused(400, 'request-refused');
      if ((await files(id)).length >= MAX_FILES) return refused(409, 'too-many-files');
      const folder = filesOf(id);
      if (!(await lstat(folder).catch(() => null))?.isDirectory()) return refused(409, 'files-unavailable');
      try { await addNew(folder, body.name, Buffer.from(body.data, 'base64')); }
      catch (error) { if (error.code === 'EEXIST') return refused(409, 'file-exists'); throw error; }
      return { status: 201, files: await files(id) };
    },
    async removeFile(id, name) {
      const value = await record(id);
      if (!value) return refused(404, 'unknown-project');
      if (!partOk(name)) return refused(400, 'request-refused');
      const target = path.join(filesOf(id), name);
      if (!(await lstat(target).catch(() => null))?.isFile()) return refused(404, 'unknown-file');
      await unlink(target);
      return { status: 200, files: await files(id) };
    },
    // The skills on a project's page (id) or in Settings (null). Adding (a path on this computer) copies
    // the folder, or one .md file as SKILL.md, into P9's folder and leaves it off: the user reads SKILL.md, then switches
    // it on, which records its digest then. Removing deletes P9's copy only.
    skills: skillList,
    async addSkill(id, body) {
      if (!(await scopeOk(id))) return refused(404, 'unknown-project');
      if (!only(body, ['folder']) || !text(body.folder, 4096) || body.folder.includes('\0')) return refused(400, 'request-refused');
      const staged = await stage(path.resolve(workspace, body.folder), skillsOf(id)); // the folder pickers name one in the workspace relative to it
      if (staged.error) return { status: staged.error === 'skill-not-found' ? 404 : 400, ...staged };
      const done = await publish(staged, skillsOf(id));
      if (done.error) return refused(409, done.error);
      changed();
      return { ...(await skillList(id)), added: done.name };
    },
    async skillText(id, name) {
      if (!(await scopeOk(id))) return refused(404, 'unknown-project');
      if (!NAME.test(name ?? '')) return refused(400, 'request-refused');
      const folder = path.join(skillsOf(id), name);
      if (!(await lstat(folder).catch(() => null))?.isDirectory()) return refused(404, 'unknown-skill');
      const [walked, read] = [await walk(folder), await card(folder, name)];
      if (read.error || walked.error) return { status: 409, ...(read.error ? read : walked) };
      // changedFiles: for a skill switched on whose files changed since, the ones added, removed or edited, so the page
      // can say what to look at; digest: what switching it on must send back (setSkill).
      const kept = onOf(id === null ? pref('skills-on') : (await record(id))?.skills)[name], was = kept?.sums;
      const changedFiles = kept && kept.digest !== walked.digest && was && typeof was === 'object'
        ? [...new Set([...Object.keys(was), ...Object.keys(walked.sums)])].filter((f) => was[f] !== walked.sums[f]).sort() : undefined;
      return { status: 200, name, text: read.text, files: walked.files, digest: walked.digest, ...(changedFiles && { changedFiles }) };
    },
    // on: true records the digest the page showed (skillText's), refused when the folder no longer has it; false takes
    // it out of the record.
    async setSkill(id, name, body) {
      if (!(await scopeOk(id))) return refused(404, 'unknown-project');
      if (!NAME.test(name ?? '') || !only(body, ['on', 'digest']) || typeof body.on !== 'boolean'
        || (body.on ? !/^[0-9a-f]{64}$/.test(body.digest ?? '') : body.digest !== undefined)) return refused(400, 'request-refused');
      const folder = path.join(skillsOf(id), name);
      if (!(await lstat(folder).catch(() => null))?.isDirectory()) return refused(404, 'unknown-skill');
      let kept = null;
      if (body.on) {
        const [walked, read] = [await walk(folder), await card(folder, name)];
        if (walked.error || read.error) return { status: 409, ...(walked.error ? walked : read) };
        if (walked.digest !== body.digest) return { status: 409, error: 'skill-changed', reason: 'its files changed since it was shown; read it again' };
        kept = { digest: walked.digest, description: read.description, sums: walked.sums };
      }
      const done = await switchOn(id, (on) => { const next = { ...on }; if (kept) next[name] = kept; else delete next[name]; return next; });
      return done.status === 200 ? skillList(id) : done;
    },
    async removeSkill(id, name) {
      if (!(await scopeOk(id))) return refused(404, 'unknown-project');
      if (!NAME.test(name ?? '')) return refused(400, 'request-refused');
      const folder = path.join(skillsOf(id), name);
      if (!(await lstat(folder).catch(() => null))?.isDirectory()) return refused(404, 'unknown-skill');
      const done = await switchOn(id, (on) => { const next = { ...on }; delete next[name]; return next; });
      if (done.status !== 200) return done;
      await drop(folder);
      return skillList(id);
    },
    skillsFor,
    // read_skill: a skill in this chat's list, its SKILL.md or one file of it (a path from its own file list, so never
    // outside it), and its folder for its scripts. A skill whose files changed since it was switched on is not handed out.
    async readSkill(conversation, name, file) {
      const skill = (await skillsFor(conversation)).find((s) => s.name === name);
      if (!skill) return { error: 'unknown-skill', detail: 'Not a skill in this chat\'s list (the Skills lines of the project note).' };
      const folder = path.join(skillsOf(skill.scope), name), walked = await walk(folder);
      if (walked.error || walked.digest !== skill.digest) return { error: 'skill-changed', detail: 'This skill\'s files changed since the user switched it on. Ask the user to look at it on the project page and switch it on again.' };
      const want = file ?? 'SKILL.md', entry = walked.files.find((f) => f.path === want);
      if (!entry) return { error: 'unknown-file', files: walked.files };
      // The bytes read are the ones the digest named: a file replaced after the walk is refused too.
      const bytes = await readFile(path.join(folder, want));
      if (createHash('sha256').update(bytes).digest('hex') !== walked.sums[want]) return { error: 'skill-changed', detail: 'This skill\'s files changed while it was read. Ask the user to look at it on the project page.' };
      const text = !bytes.includes(0) && bytes.toString('utf8');
      const shown = !text || !text.isWellFormed() ? { binary: true, size: bytes.length } : bytes.length > 262144 ? { tooLarge: true, size: bytes.length, detail: 'Over 256 KB: read it from folder.' } : { text };
      return { name, folder, file: want, ...shown, files: walked.files };
    },
    // add_skill: staged (copied and checked) before the user is asked, published only on a yes, switched on with the
    // digest of the copy that was shown. A chat outside a project has no project to add to.
    stageSkill: async (id, folder) => (await record(id) ? stage(folder, skillsOf(id)) : { error: 'unknown-project' }),
    dropStaged: (staged) => drop(staged.temp),
    async publishSkill(id, staged) {
      const done = await publish(staged, skillsOf(id));
      if (done.error) return done;
      // The user's yes switches it on: a moment's hold on the project's lock (a macro's preflight) is waited out.
      let set;
      for (let tries = 0; tries < 10; tries++) {
        set = await switchOn(id, (on) => ({ ...on, [staged.name]: { digest: staged.digest, description: staged.description, sums: staged.sums } }));
        if (set.error !== 'locating') break;
        await new Promise((res) => setTimeout(res, 200));
      }
      if (set.status !== 200) return { error: set.error, detail: 'The skill was added but is off; switch it on from the project page.' };
      return { name: staged.name };
    },
    // open_chat's skills: names from the parent's list, kept for the worker.
    setChildSkills: (id, names) => put('skills:' + id, names),
    // One sprint file, from the project page: the lead chat must be in this project, the name one of the sprint's.
    // hash: the file as the page opened it (list's hash), '' to make one again that was deleted since. The lead and the
    // workers edit these files too: one changed since is not replaced (sprintFiles.write checks it and puts the new
    // text in place as one guarded step, O97), and 409 sends the files as they are now; the page keeps the user's text.
    async sprintFile(id, body) {
      const value = await record(id);
      if (!value) return refused(404, 'unknown-project');
      if (!only(body, ['lead', 'name', 'text', 'hash']) || typeof body.lead !== 'string' || !ID.test(body.lead) || typeof body.text !== 'string' || typeof body.hash !== 'string') return refused(400, 'request-refused');
      if ((row(body.lead)?.project ?? prepOf(body.lead)?.project) !== id || !sprintFiles?.exists(body.lead)) return refused(404, 'unknown-sprint');
      const saved = sprintFiles.write(body.lead, body.name, body.text, body.hash);
      if (saved === 'changed') return { status: 409, error: 'sprint-file-changed', files: listed(body.lead) };
      if (saved === 'no-links') return refused(507, 'sprint-file-no-links');
      if (!saved) return refused(400, 'request-refused');
      // O171 (framing), H2: this text's writer is the user (kept for the files whose text reaches chats, and Setup's marks).
      if (MARKED.test(body.name)) db.prepare('INSERT INTO prefs (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(writerKey(body.lead, body.name), JSON.stringify({ by: 'the user', hash: hashOf(body.text) }));
      // The saved file as written, not as read back: a writer landing between the rename and the list would otherwise
      // become the page's base, and its next save would replace that writer's text unasked (O93).
      return { status: 200, files: listed(body.lead).map((f) => (f.name === body.name ? { name: f.name, text: body.text, hash: hashOf(body.text) } : f)) };
    },
    // Start sprint's prep: a sprint folder before its chats exist. Its id is the one the lead's chat gets at Start; the
    // project it belongs to is kept by P9 (prefs), never read from a file an agent can edit.
    async newSprint(id, body) {
      const value = await record(id);
      if (!value) return refused(404, 'unknown-project');
      if (!only(body, ['title']) || !text(body?.title, MAX_NAME) || !body.title.trim() || !sprintFiles) return refused(400, 'request-refused');
      stillAuthorized();
      const sprint = randomUUID();
      db.prepare('INSERT INTO prefs (key, value) VALUES (?, ?)').run('prep:' + sprint, JSON.stringify({ project: id, title: body.title.trim() }));
      const role = (key) => ({ key, provider: '', model: '', effort: '' });
      sprintFiles.prep(sprint, { roles: [role('lead'), role('review')] });
      for (const f of sprintFiles.list(sprint)) saw(sprint, f.name, f.hash); // H2: the owner's New sprint wrote these
      return { status: 201, sprint, folder: sprintFiles.folderOf(sprint), files: listed(sprint) };
    },
    // H2: the owner's Seen press on a marked Setup file. hash: the text the page showed; a file changed
    // since is not marked seen (409, with the files as they are now), so a later agent write is never cleared unseen.
    seen(sprint, body) {
      if (!ID.test(sprint ?? '') || !sprintFiles?.exists(sprint) || !(row(sprint) || prepOf(sprint))) return refused(404, 'unknown-sprint');
      if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).sort().join() !== 'hash,name' || typeof body.name !== 'string' || !MARKED.test(body.name) || typeof body.hash !== 'string') return refused(400, 'request-refused');
      const text = sprintFiles.read(sprint, body.name);
      if (text === null || hashOf(text) !== body.hash) return { status: 409, error: 'sprint-file-changed', files: listed(sprint) };
      saw(sprint, body.name, body.hash);
      return { status: 200, files: listed(sprint) };
    },
    prepOf,
    started,
    merge,
    // The owner's switch: on, the lead may merge what passed review; a closed sprint keeps its record.
    setMerge(sprint, on) {
      if (!ID.test(sprint ?? '') || !sprintFiles?.exists(sprint)) return refused(404, 'unknown-sprint');
      if (typeof on !== 'boolean') return refused(400, 'request-refused');
      if (closed(sprint)) return refused(409, 'sprint-closed');
      put('merge:' + sprint, on); return { status: 200, merge: on };
    },
    recordStart: (sprint, value) => { db.prepare('INSERT INTO prefs (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run('sprint-start:' + sprint, JSON.stringify(value)); },
    clearStart: (sprint) => { db.prepare('DELETE FROM prefs WHERE key = ?').run('sprint-start:' + sprint); },
    closed,
    recordClose: (sprint, value) => { db.prepare('INSERT INTO prefs (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run('sprint-close:' + sprint, JSON.stringify(value)); },
    record,
    records: async () => (await Promise.all((home ? await readdir(home).catch(() => []) : []).map(record))).filter(Boolean),
    everyChat,
    maxInstructions: MAX_INSTRUCTIONS,
    setEveryChat(value) {
      if (!home) return refused(503, 'projects-unavailable');
      if (!text(value, MAX_INSTRUCTIONS)) return refused(400, 'request-refused');
      if (!info(home)) mkdirSync(home, { recursive: true, mode: 0o700 });
      if (!info(home).isDirectory()) return refused(409, 'projects-unavailable');
      place(everyFile, value);
      return { status: 200 };
    },
    // One line more in the user's own rules: a project's, or those for every chat (id null).
    async addRule(id, line) {
      const longer = (was) => (was?.trim() ? was.trimEnd() + '\n' : '') + line + '\n', fits = (value) => value.length <= MAX_INSTRUCTIONS;
      if (id === null) { const next = longer(everyChat()); return fits(next) ? store.setEveryChat(next) : refused(409, 'rules-full'); }
      return locked(id, async () => {
        const value = await record(id);
        if (!value) return refused(404, 'unknown-project');
        const next = longer(await instructions(id));
        if (!fits(next)) return refused(409, 'rules-full');
        stillAuthorized();
        await replace(path.join(folderOf(id), 'instructions.md'), next);
        changed(id);
        return { status: 200 };
      });
    },
    lock,
    startFolder, folderYes,
    filesStart,
    readRoot,
    ownFiles,
    // What the agent gets (N1 chats): the project's instructions and its added files' paths, as one text block before
    // the message. hash names what was sent; prompt() sends it only when it differs from the chat's last message's.
    // The work folder's AGENTS.md or CLAUDE.md is the agent's to read; nothing here opens it.
    // And the skills on for it (skillsFor), name and description only, from the on record (never the skill's own
    // file, which may have changed since it was switched on); the agent reads one with read_skill. A chat outside a
    // project gets a note only when all-chats skills are on, or the user wrote instructions for every chat.
    async note(conversation) {
      const value = conversation.project ? await record(conversation.project) : null, skills = await skillsFor(conversation), every = everyOn() ? (everyChat() ?? '').trim() : '';
      const said = value ? (await instructions(value.id)).trim() : '', added = value ? await files(value.id) : [];
      const body = (every ? '\nThe user\'s instructions for every chat:\n' + every + '\n' : '') + (said ? '\nProject instructions:\n' + said + '\n' : '')
        + (added.length ? '\nFiles added to this project:\n' + added.map((file) => '- ' + path.join(filesOf(value.id), file.name)).join('\n') + '\n' : '')
        + (skills.length ? '\nSkills (read one with the read_skill tool when the work calls for it):\n' + skills.map((s) => '- ' + s.name + ': ' + s.description).join('\n') + '\n' : '');
      // Nothing to send: no hash, so a chat that was sent something is told it no longer holds (chat.mjs prompt).
      const hash = body && createHash('sha256').update((value?.id ?? '') + '\n' + body).digest('hex');
      // blank: what an older P9 kept for a project with nothing to send.
      const blank = value && createHash('sha256').update(value.id + '\n').digest('hex');
      return { hash, blank, text: body ? (value ? `[P9: this chat is in the project "${value.name}".\n` : every ? '[P9: for this chat.\n' : '[P9: skills for this chat.\n') + body + ']\n\n' : null };
    },
  };

  // The chats side: a chat's project, title, archive and delete, and the chats started inside a folder.
  const chat = (id) => typeof id === 'string' && ID.test(id) && row(id);
  // A chat that has had a message, waiting ones included, or is in its first turn: no longer an empty one.
  const sentTo = (id) => row(id)?.state === 'turn' || !!db.prepare("SELECT 1 FROM events WHERE conversation = ? AND type IN ('user', 'held') LIMIT 1").get(id);
  const chats = {
    sentTo,
    // project: an existing project's id, or null for general chats. The chat keeps its folder; its next message
    // carries the new project's instructions (note).
    // removed: set only by the project's own removal below, never from a request, so its event is not read as the user's move.
    // imported: "Use this folder" beside an import puts a waiting chat in its project; not the user's move either.
    async move(id, body, by = {}) {
      if (!chat(id)) return refused(404, 'unknown-conversation');
      if (!only(body, ['project']) || (body.project !== null && (typeof body.project !== 'string' || !ID.test(body.project)))) return refused(400, 'request-refused');
      if (body.project !== null && !await record(body.project)) return refused(404, 'unknown-project');
      const was = row(id).project ?? null, left = was !== body.project && await folderYes(row(id));
      if (!chat(id) || (row(id).project ?? null) !== was) return refused(409, 'chat-changed');
      db.prepare('UPDATE conversations SET project = ? WHERE id = ?').run(body.project, id);
      // The project's yes stays with the project: a chat that leaves it asks for its own.
      if (left) db.prepare('DELETE FROM prefs WHERE key = ?').run('outside:' + id);
      moved?.(id, was, body.project);
      emit(id, 'project', { project: body.project, ...by });
      return { status: 200, project: body.project };
    },
    rename(id, body) {
      if (!chat(id)) return refused(404, 'unknown-conversation');
      if (!only(body, ['title']) || !text(body.title, 120) || !body.title.trim()) return refused(400, 'request-refused');
      const title = body.title.replace(/\s+/g, ' ').trim();
      db.prepare('UPDATE conversations SET title = ? WHERE id = ?').run(title, id);
      emit(id, 'renamed', { title });
      return { status: 200, title };
    },
    // auto (O302): set only by the unused-chats check (auto-archive.mjs), never from a request: { hours, at } of that check.
    archive(id, body, auto) {
      if (!chat(id)) return refused(404, 'unknown-conversation');
      if (!only(body, ['archived']) || typeof body.archived !== 'boolean') return refused(400, 'request-refused');
      // The old-chat cleanup has started blanking this chat's events (retention.mjs): it can only finish going.
      if (!body.archived && db.prepare('SELECT 1 FROM prefs WHERE key = ?').get('purging:' + id)) return refused(409, 'being-deleted');
      // A refusal from the chat layer (one open front chat at a time): the same answer a create gets.
      const no = !body.archived && refuseUnarchive?.(id); if (no) return no;
      let unlinked; // its links go in the same write; the other chats are told after it
      // The flag and its event in one write, so a crash leaves both or neither (never an archive with no history).
      // A failed write leaves neither, and Archive fails (strict), so no window shows an archive the database does not have.
      if (!emit(id, 'archived', { archived: body.archived, ...(auto && { auto }) }, () => { db.prepare('UPDATE conversations SET archived = ? WHERE id = ?').run(body.archived ? 1 : 0, id); if (body.archived) unlinked = dropLinks?.(id); crashAt?.('archive-flag'); }, true)) return refused(500, 'archive-failed');
      if (body.archived) { unlinked?.(); settled?.(id); } else restored?.(id);
      return { status: 200, archived: body.archived };
    },
    // O302: the owner's message or note, once taken, to a chat the unused-chats check archived (it may still be open in a
    // tab): it comes back, with its lead and workers (#601 r2), as the check takes them as one. Their own archive is theirs, and stays.
    used(id) {
      // Only a chat the check archived brings its line back (#623 r2): a message to an open lead leaves its workers as they are.
      const byCheck = (c) => { if (chat(c)?.archived !== 1) return false; try { return !!JSON.parse(db.prepare("SELECT data FROM events WHERE conversation = ? AND type = 'archived' ORDER BY cursor DESC LIMIT 1").get(c)?.data ?? '{}').auto; } catch { return false; } };
      if (!byCheck(id)) return;
      // The line's top (a deleted parent ends it, as in the check), then every chat under it; seen: each once, a loop ends.
      const parent = db.prepare('SELECT parent FROM conversations WHERE id = ?'), under = db.prepare('SELECT id FROM conversations WHERE parent = ?');
      const seen = new Set([id]); let top = id;
      for (let up = parent.get(top)?.parent; up && chat(up) && !seen.has(up); up = parent.get(up)?.parent) { seen.add(up); top = up; }
      const group = new Set([id, top]); for (const c of group) for (const r of under.all(c)) group.add(r.id);
      for (const c of group) if (byCheck(c)) this.archive(c, { archived: false });
    },
    // The chat stops first; then its row, events and schedules go, with any sent photo no other chat names (photos are
    // content-addressed, so one may be in several chats). One 'deleted' event tells every window, and the watcher and
    // memory, which drop the chat's rows (O35); it carries what the chat had spent, which stays in the usage totals.
    // O29 (threat model row O29): empty: true is the Agent pill's switch, which deletes only a chat never sent to: no user or
    // held event and no turn under way (its user event is written after the turn starts), and no scheduled prompt, as nobody
    // is asked first. Checked before the stop and again with nothing awaited before its rows go, so a message that lands
    // meanwhile keeps the chat. Without it, as before.
    async delete(id, body = {}) {
      await recovered;
      if (!only(body, ['empty']) || (body.empty !== undefined && body.empty !== true)) return refused(400, 'request-refused');
      const conversation = chat(id);
      if (!conversation) return refused(404, 'unknown-conversation');
      if (['moving', 'moved'].includes(conversation.state)) return refused(409, conversation.state);
      const holds = () => body.empty && (conversation.parent || sentTo(id) ? 'not-empty' : hasOwned(db, id) && 'has-schedules');
      if (holds()) return refused(409, holds());
      const result = await stop(id);
      if (result !== 'stopped') return refused(500, 'chat-not-stopped');
      if (holds()) return refused(409, holds());
      emit(id, 'deleted', { usage: remove(id) });
      return { status: 200, deleted: id };
    },
    // The front chat (CAPCOM-PLAN phase 3): the project a worker's folder belongs to, the one whose work folder holds it most closely
    // (unarchived, linked or new; an In P9 project has no folder of its own here). null: no project holds it.
    async owning(folder) {
      if (!home || typeof folder !== 'string' || !folder || folder.startsWith(':')) return null;
      const target = path.resolve(workspace, folder);
      let best = null, depth = -1;
      for (const name of await readdir(home).catch(() => [])) {
        const value = await record(name);
        if (!value || value.archived === true || typeof value.work.folder !== 'string') continue;
        const root = path.resolve(workspace, value.work.folder), relative = path.relative(root, target);
        if ((relative === '' || (relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative))) && root.length > depth) { best = value.id; depth = root.length; }
      }
      return best;
    },
    // The offer to add chats already started in a linked folder: the chats whose folder is it or inside it, any project.
    startedIn(folder) {
      if (typeof folder !== 'string' || folder.length > 4096) return refused(400, 'request-refused');
      const target = path.resolve(workspace, folder);
      const inside = (value) => { const relative = path.relative(target, path.resolve(workspace, value ?? '')); return !relative || (relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative)); };
      return { status: 200, conversations: db.prepare('SELECT id, provider, title, folder, project, created FROM conversations ORDER BY created DESC').all().filter((c) => c.folder !== IN_P9 && inside(c.folder)) };
    },
  };
  return { ...store, chats };
}
