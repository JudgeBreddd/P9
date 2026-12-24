// Mission Control: workspace-hub's registry, waiting queue and main project card, read through packages/files.
// Scripts run only by registry ID as a fixed argv (spawn without a shell); the client never supplies command text.
import { spawn } from 'node:child_process';
import { childEnv } from './child-env.mjs';
import { stillAuthorized, captureAuthority } from './authority.mjs';
import { randomUUID, createHash } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { realpath, readdir as fsReaddir, readFile as fsReadFile } from 'node:fs/promises';
import { readFile, listDirectory, guardedSave, createFile, createDirectory, moveFile, lockedName, WALK_SKIP } from '../../packages/files/index.mjs';
import { replaceFile } from '../desktop/rollback.mjs';
import { digest, object, text, upTo } from '../desktop/route.mjs';
import { launchTree, endTree, stopScopes, system32, windowsArgv, windowsJobCommand } from './process-tree.mjs';
import { answering, refusal, refuse } from './routes.mjs';
import { isId, web, problem, unknownFields, boardProblem, extras, sectionId, dataShape, RECORD, PAGE, SECTION, FOLDER, CHECKLIST, MARK, DATA, CARD, CARD_BYTES, WEBLINK, DATA_LIMITS, SETTINGS, spaceName, portableName } from './mission-fields.mjs';

const SPACE = { space: true }; // Mission's reads of the folders a space names see _private (packages/files spaceLocked)

const windows = process.platform === 'win32';

const ITEM = /^[\w.-]{1,120}\.md$/;
// The answer line: empty "A." or "Answer:", "Answer: (not answered)", or "A:" holding only an _italic placeholder_.
const EMPTY_ANSWER = /^(?:Answer:|A[.:])[ \t]*(?:_[^_\n]*_|\(not answered\))?[ \t]*$/m;
// Answered = an answer line EMPTY_ANSWER does not match, so the hint rule lives in that one regex (the mission tests
// guard it). ponytail: an answer typed on the line under an empty marker still shows as waiting (the workspace reader
// counts it); reading the lines below would also read a "**Project:**" line under an empty A. as the answer.
const hasAnswer = (text) => text.split('\n').some((line) => /^(?:Answer:|A[.:])/.test(line) && !EMPTY_ANSWER.test(line));
// Every argument: no control characters (a NUL ends the C string the program gets).
const CONTROL = /[\x00-\x1f\x7f]/;
// Only a batch file (cmd.exe parses its line again) or ssh (its remote shell parses the command) can read these as syntax;
// any other target gets the argument as one plain argv entry (spawn has no shell).
const STRICT = /[;&|`$<>\\]/;
const STRICT_MAX = 1000;
// ponytail: 8,000 is under cmd.exe's 8,191-character line and far under Linux's 128 KiB per argument; a longer total
// command line is refused by the OS and shows as "could not start", so no total is counted here.
const ARG_MAX = 8000;
// ssh joins its remote command with spaces and the remote shell splits and globs it: an ssh button takes one plain word.
const SSH_WORD = /^[\w.@%+=:,/-]+$/;
const RUN_LIMIT_MS = 15 * 60 * 1000;
const PRINT_URL_MS = 30000;
const OUTPUT_LIMIT = 1024 * 1024;
const LAST_TAIL = 400; // O237: the end of a script's output kept as its last run
const MAX_RUNNING = 4;

// Windows editors save UTF-8 with a leading U+FEFF, which JSON.parse refuses; one is dropped (M1). Settings, registry and space all read through here.
export const stripBom = (text) => (text.charCodeAt(0) === 0xFEFF ? text.slice(1) : text);

export function parseSettings(text) {
  const settings = JSON.parse(stripBom(text));
  // detail: what is wrong, for the P9 MCP server's validate; the error message stays the code callers match.
  const detail = problem(settings, SETTINGS, true);
  if (detail) throw Object.assign(new Error('invalid-settings'), { detail });
  return Object.freeze(settings);
}

// Folders the plans list never walks into: the shared WALK_SKIP (K14), as the setup wizard's scan.
const PLAN_SKIP = new Set(WALK_SKIP);

// Whether another of these records has the same ID.
const repeats = (records) => { const ids = records.map((record) => record?.id); return ({ id }) => ids.indexOf(id) !== ids.lastIndexOf(id); };

// Malformed records and every record sharing a duplicated ID are dropped and reported, never run. The field tables
// (mission-fields.mjs) are the rules; an invalid entry's detail says which one failed.
export function parseRegistry(content, schemes = []) {
  const registry = JSON.parse(stripBom(content));
  if (!object(registry)) throw new Error('invalid-registry');
  const result = { invalid: [] };
  for (const kind of ['scripts', 'apps', 'pages']) {
    const records = Array.isArray(registry[kind]) ? registry[kind] : [], repeated = repeats(records);
    result[kind] = records.filter((record, index) => {
      const detail = problem(record, kind === 'pages' ? PAGE : RECORD, false, schemes);
      if (detail) result.invalid.push({ kind, index, reason: 'malformed-record', detail });
      else if (repeated(record)) result.invalid.push({ kind, index, id: record.id, reason: 'duplicate-id' });
      else return true;
    });
  }
  return result;
}

// Checklist lines (threat model row M4-a). Every write keeps the file's own line breaks: split keeps them as odd pieces.
const BREAKS = /(\r\n|\n|\r)/;
const ROW = /^(\s*[-*] \[)([^\[\]\r\n]{1,32})(\] )(.*)$/;
const REVIEW = /^review:/;
const HEADING = /^#{1,6}\s+(.*?)\s*#*\s*$/;
// A checklist file's review word (null unless exactly one review: line) and its rows, under item.heading when set.
function checklistParse(content, item) {
  const pieces = content.split(BREAKS), reviews = pieces.filter((piece, index) => index % 2 === 0 && REVIEW.test(piece));
  const review = reviews.length === 1 ? reviews[0].slice(7).trim().replace(/^(["'])(.*)\1$/, '$2') : null;
  const rows = [];
  let under = !item.heading;
  for (let line = 0; item.marks && line < pieces.length; line += 2) {
    const heading = pieces[line].match(HEADING);
    if (heading && item.heading) { under = heading[1] === item.heading.trim(); continue; }
    const row = pieces[line].match(ROW);
    if (under && row && MARK.test(row[2])) rows.push({ n: rows.length, mark: row[2], text: row[4], line });
  }
  return { review, rows };
}
// The guard every checklist write passes: the same pieces and line breaks, exactly one line different, and that line
// differing only between [ and ] (kind mark) or after "review: " (kind review).
export function oneLineChange(before, after, kind) {
  const a = before.split(BREAKS), b = after.split(BREAKS);
  if (a.length !== b.length) return false;
  const changed = a.flatMap((piece, index) => (piece === b[index] ? [] : [index]));
  if (changed.length !== 1 || changed[0] % 2) return false;
  const [x, y] = [a[changed[0]], b[changed[0]]];
  if (kind === 'review') return REVIEW.test(x) && y.startsWith('review: ') && /^[\w-]{1,32}$/.test(y.slice(8));
  const m = x.match(ROW), n = y.match(ROW);
  return Boolean(kind === 'mark' && m && n && m[1] === n[1] && m[3] === n[3] && m[4] === n[4]);
}

// The free-form space (settings.space, one JSON file): sections, each with optional text, buttons and notes.
// A button is a registry script record and runs the same way, by ID;
// notes names a folder from settings.notes_roots by its key, never by path.

// The Mission UI's own tiles (idea, sprint, edit) went with it: a section naming one still draws without it, the name listed
// as unknown like an old field (validate_space shows it, the page does not).
const RETIRED = new Set(['idea', 'sprint', 'edit']);
function retire(was, index, invalid) {
  if (!object(was)) return was;
  for (const name of [was.widget, ...(Array.isArray(was.widgets) ? was.widgets : [])]) {
    if (RETIRED.has(name)) invalid.push({ kind: 'space', index, reason: 'unknown-field', detail: 'P9 has no built-in ' + name + ' tile now; this section draws without it.' });
  }
  const section = { ...was };
  dropRetired(section);
  return section;
}

// An MCP write to a section drops a retired tile from it first, so a section an agent built with one still takes a rename
// or a patch, and the file loses the name. A write naming one is still refused (the SECTION check runs after).
export function dropRetired(section) {
  if (RETIRED.has(section.widget)) delete section.widget;
  if (Array.isArray(section.widgets)) { section.widgets = section.widgets.filter((name) => !RETIRED.has(name)); if (!section.widgets.length) delete section.widgets; }
}

// A section's lists of records: each one's field table, what a record is called, and the key an invalid entry counts it under.
const LISTS = Object.entries({ buttons: [RECORD, 'a button', 'button'], data: [DATA, 'a data tile'], cards: [CARD, 'a card'], links: [WEBLINK, 'a link'],
  folders: [FOLDER, 'a folder list', 'folder'], checklists: [CHECKLIST, 'a checklist'] });

// Strict: an unknown field is listed by name (kept, so an older or newer file still draws), a bad record is dropped and named
// while the rest of its section stays, and a section repeating an earlier one's id is dropped; titles may repeat, the id is
// the key. A section with no id gets one from its title here, in memory only (withIds). A button keeps its own group;
// section names the section it sits in.
export function parseSpace(content) {
  const space = JSON.parse(stripBom(content));
  if (!space || typeof space !== 'object' || !Array.isArray(space.sections)) throw new Error('invalid-space');
  const result = { sections: [], invalid: [] };
  const invalid = (reason, detail, at) => { result.invalid.push({ kind: 'space', ...at, reason, detail }); };
  const unknown = (record, fields, what, at) => { for (const detail of unknownFields(record, fields, what)) invalid('unknown-field', detail, at); };
  unknown(space, { sections: true, board: true }, 'the space');
  // The Bento board: a bad one is named and left out, so Bento keeps the layout it has in the browser.
  if (space.board !== undefined && space.board !== null) {
    const detail = boardProblem(space.board);
    if (detail) invalid('malformed-board', detail); else result.board = space.board;
  }
  const ids = new Set();
  withIds(space.sections).forEach((was, index) => {
    const section = retire(was, index, result.invalid), wrong = problem(section, SECTION);
    if (wrong) return invalid('malformed-section', wrong, { index });
    if (ids.has(section.id)) return invalid('duplicate-section', 'Another section already has the id ' + section.id + '; ids must be unique (titles may repeat). This one is not shown.', { index });
    ids.add(section.id);
    unknown(section, SECTION, 'a section', { index });
    const kept = { ...section, title: section.title.trim(), text: section.text ?? '', refs: section.refs ?? [] };
    for (const [key, [fields, what, number = key]] of LISTS) {
      kept[key] = (section[key] ?? []).filter((record, n) => {
        const at = { index, [number]: n };
        unknown(record, fields, what, at);
        const detail = problem(record, fields) ?? (key !== 'checklists' || record.file || /\.md$/i.test(record.path ?? '') ? undefined
          : 'path must be a .md file, or file must name the .md file in each subfolder');
        if (detail) invalid('malformed-record', detail, at);
        return !detail;
      });
    }
    kept.buttons = kept.buttons.map((record) => ({ ...record, section: section.id }));
    for (const key of ['data', 'cards', 'links', 'checklists', 'widgets']) if (!kept[key]?.length) delete kept[key];
    result.sections.push(kept);
  });
  return result;
}
// Every record a space's sections hold under one of those keys, and the tiles (data and cards) of one section.
const all = (space, key) => space.flatMap((section) => section[key] ?? []);
const tilesOf = (section) => [...(section.data ?? []), ...(section.cards ?? [])];

// A file name against a folder list's pattern: * any run, ? one character. Two pointers with one star to fall back to,
// so a crafted pattern costs at most name x pattern steps (a regex of many stars can backtrack far longer).
export function wildcard(pattern, name) {
  let p = 0, n = 0, star = -1, mark = 0;
  while (n < name.length) {
    if (p < pattern.length && (pattern[p] === '?' || pattern[p] === name[n])) { p++; n++; }
    else if (pattern[p] === '*') { star = p++; mark = n; }
    else if (star >= 0) { p = star + 1; n = ++mark; }
    else return false;
  }
  while (pattern[p] === '*') p++;
  return p === pattern.length;
}

// The sections with an id on each one that has none, made from its title and unique against every id the file already
// has. Copies: the file's own objects are untouched. The MCP write path saves the same ids, so they never change once seen.
export function withIds(sections) {
  const taken = new Set(sections.map((section) => section?.id).filter((id) => typeof id === 'string'));
  return sections.map((section) => (object(section) && section.id === undefined && text(section.title)
    ? { id: sectionId(section.title.trim(), taken), ...section } : section));
}

// Where the space file is read and written: a workspace path under the workspace, or the absolute mission-space.json
// (threat model row 69) under its own folder, through the same no-symlink walk.
export const spaceAt = (workspace, file) => (path.isAbsolute(file) ? [path.dirname(file), path.basename(file)] : [workspace, file]);
// A scratch space's file (threat model row 71): drafts is <settings folder>/spaces. The name is checked before the join, and the
// file must sit directly in drafts; read and saved through spaceAt, whose walk refuses a link at the folder or the file. null: refused.
export function draftAt(drafts, name) {
  if (!drafts || !spaceName(name)) return null;
  const file = path.join(drafts, name + '.json');
  return path.dirname(file) === drafts ? file : null;
}
// The space file a name points at (W-A): a scratch space by name, else ("" or absent) the main space. Mission draws
// settings.space_name's, and every MCP default and the edit form use the same one, so what they read is what is shown.
export const spaceFile = (settings, drafts, name = settings.space_name) => (name ? draftAt(drafts, name) : settings.space);
// #667 r2: which file a board came from, without sending its path: a Main draft never follows the user into another Main file.
export const fileId = (file) => (file ? createHash('sha256').update(String(file)).digest('hex').slice(0, 16) : null);
// The scratch spaces there are, by name; a file whose name fails the rule is not one.
export async function draftNames(drafts) {
  if (!drafts) return [];
  try { return (await fsReaddir(drafts, { withFileTypes: true })).filter((entry) => entry.isFile() && entry.name.endsWith('.json') && spaceName(entry.name.slice(0, -5)))
    .map((entry) => entry.name.slice(0, -5)).sort(); }
  catch { return []; }
}

// The registry plus the space: a space button joins the registry's scripts, so run() finds it by ID like any script.
// Exported so the P9 MCP server's validate tools merge exactly as Mission Control does.
export function combine(reg, space) {
  const invalid = [...reg.invalid, ...space.invalid];
  // Every record sharing an ID with another is dropped and reported, as parseRegistry does within one kind.
  const unique = (records, kind) => {
    const repeated = repeats(records);
    for (const record of records) if (repeated(record)) invalid.push({ kind, id: record.id, reason: 'duplicate-id' });
    return records.filter((record) => !repeated(record));
  };
  const scripts = unique([...reg.scripts, ...all(space.sections, 'buttons')], 'scripts');
  const kept = new Set([...unique(space.sections.flatMap(tilesOf), 'space'),
    ...unique(space.sections.flatMap((section) => [...section.folders, ...(section.checklists ?? [])]), 'space')]);
  const sections = space.sections.map((section) => Object.fromEntries(Object.entries(section).map(([key, value]) =>
    [key, ['folders', 'checklists', 'data', 'cards'].includes(key) ? value.filter((record) => kept.has(record)) : value])));
  return { ...reg, scripts, invalid, space: sections, board: space.board ?? null };
}

const age = (ms) => { const minutes = Math.max(0, Math.round((Date.now() - ms) / 60000));
  return minutes < 60 ? `${minutes} min` : minutes < 2880 ? `${Math.round(minutes / 60)} h` : `${Math.round(minutes / 1440)} d`; };

// workspace-hub's argv_for: cmd with ~ expanded, then the non-blank arguments, then tail.
export function argvFor(item, args, scriptsRoot) {
  const expand = (value) => {
    const replaced = value.replaceAll('~/workspace', scriptsRoot);
    return replaced === '~' || replaced.startsWith('~/') ? path.join(os.homedir(), replaced.slice(1)) : replaced;
  };
  return [...item.cmd.map(expand), ...args.filter((arg) => arg.trim()), ...(item.tail ?? []).map(expand)];
}

// Why an argument is refused, naming the character, or undefined when it is fine (M5). Control characters and length apply to
// every target; the shell-syntax set only to a batch file or ssh, where something downstream parses it again.
const shown = (char) => (CONTROL.test(char) ? 'U+' + char.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0') : '"' + char + '"');
export function argRefusal(item, arg, index) {
  const name = 'argument ' + (index + 1);
  if (!text(arg)) return name + ' is not text';
  // ssh.exe is ssh: Windows registries name it so (release review finding 3).
  const target = item.cmd[0].split(/[\\/]/).pop().toLowerCase().replace(/\.exe$/, ''), strict = target === 'ssh' || /\.(cmd|bat)$/.test(target);
  const max = strict ? STRICT_MAX : ARG_MAX;
  if (arg.length > max) return name + ' is ' + arg.length + ' characters; the limit is ' + max;
  const control = arg.match(CONTROL)?.[0];
  if (control) return name + ' contains the control character ' + shown(control);
  const spec = item.args?.[index];
  if (spec?.choices && arg !== '' && !spec.choices.includes(arg)) return name + ' must be one of the listed choices';
  if (strict) {
    const bad = arg.match(STRICT)?.[0];
    if (bad) return name + ' contains ' + shown(bad) + ', which ' + (target === 'ssh' ? 'the remote shell' : 'cmd.exe') + ' would read as syntax';
  }
  if (target === 'ssh' && !SSH_WORD.test(arg)) return name + ' may use only letters, digits and . @ % + = : , / -';
}

// One folder, as two absolute paths: Windows paths are compared without case (C:\Users and c:\users are one folder).
const samePath = (a, b) => (process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b);
// Review #659 round 4: a list's archive folder as it is spelled on disk. The exact name wins; else (Windows) the one folder
// matching without case, so _archive in the space finds an existing _Archive. A folder that is case-sensitive (NTFS allows
// it per folder) holding both keeps the other one a normal subfolder. Round 5: two folders matching without case and neither
// exact is ambiguous, and the configured name is used (no wrong folder is picked). None there: the configured name.
const archiveFolder = (entries, archive) => {
  const dirs = entries.filter((entry) => entry.dir), loose = dirs.filter((entry) => samePath(entry.name, archive));
  return dirs.find((entry) => entry.name === archive)?.name ?? (loose.length === 1 ? loose[0].name : archive);
};
export const inside = (parent, child) => { const relative = path.relative(parent, child); return !relative || (relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative)); };
// A folder P9 reaches outside the workspace (notes, threat model row 34; the Dev Focus root, row 41). One that holds the
// workspace, the recovery folder, the home folder or one of `also` (a drive root holds them all), or sits inside recovery or
// `also`, would reach P9's own files, and guardedSave keeps its drafts only outside the folder it saves in.
// loose (v0.1.6 U1, Unrestricted mode: chat.loose()): any folder may hold them, home and a drive root included; packages/files
// then refuses every path inside P9's own folders (U5). One inside recovery or `also` is refused either way.
export async function rootRefused(root, { workspace, recovery, also = [], loose = false }) {
  const home = await realpath(os.homedir()).catch(() => os.homedir());
  return (!loose && [workspace, recovery, home, ...also].some((guarded) => inside(root, guarded))) || [recovery, ...also].some((folder) => inside(folder, root));
}
// A path under a folder, both with / separators; '' is the folder itself.
const under = (folder, name) => (folder ? folder + '/' + name : name);
// These fields of a record, those it has.
const pick = (record, ...keys) => Object.fromEntries(keys.flatMap((key) => (record[key] === undefined ? [] : [[key, record[key]]])));
const find = (records, id) => records.find((record) => record.id === id) ?? refuse(404, 'unknown-id');
const asked = (ok) => { if (!ok) refuse(400, 'request-refused'); };
const fields = (body, keys) => object(body) && Object.keys(body).sort().join(',') === keys;
const isPath = upTo(1024);
const isGone = (error) => ['ENOENT', 'ENOTDIR', 'ELOOP'].includes(error.code);
// What a started program's end says: it ran and exited with 0.
const succeeds = (child) => new Promise((done) => {
  child.once('error', () => done(false));
  child.once('exit', (code) => done(code === 0));
});
// allowed: the file holding the user's Allow answers for data tiles (threat model row 70), beside settings.json; none keeps them in memory.
// loose: Unrestricted mode, asked at each use (server.mjs passes chat.loose()).
// lastRuns: the file holding each script's last run (O237), beside settings.json; none keeps them in memory.
// Quick note's file limit; server.mjs sizes the attach route's body limit from it (review #659 5).
export const ATTACH_LIMIT = 8 * 1024 * 1024;
// configReadOnly: server.mjs's File protection rule for the space and script registry (a workspace path), so a Mission move or new file never reaches them.
export function createMission({ workspace, recovery, settings, instance = 'test', lifecycle, allowed, drafts, lastRuns, loose = () => false, configReadOnly = () => false }) {
  // The settings file is read again when it changes (M2); setSettings swaps the parsed value, the next request sees it.
  const setSettings = (next) => { settings = next; plansCache.at = 0; };
  const runs = new Map();
  // O237: each script's last run (when it started, exit code, seconds, the output's end), so a button's window shows it after a
  // poll, on another device and after a restart. Written whole and renamed into place, one save at a time; memory first, so a
  // failed save still shows the run until the daemon stops. ponytail: a removed script's record stays in the file (a few hundred bytes).
  // The file is read once, by the first caller; every other caller waits on that same read, so a slow first read can never put
  // an old copy over a run recorded meanwhile (#489 fix 1).
  let last = lastRuns ? null : {}, lastLoad = null, lastSaves = Promise.resolve();
  const lastOf = () => (last ? Promise.resolve(last) : (lastLoad ??= fsReadFile(lastRuns, 'utf8').then(JSON.parse)
    .then((v) => (object(v) ? v : {}), () => ({})).then((v) => (last ??= v))));
  const remember = (script, record) => { lastSaves = lastSaves.then(async () => {
    last = { ...(await lastOf()), [script]: record };
    if (lastRuns) await replaceFile(lastRuns, JSON.stringify(last) + '\n');
  }).catch(() => {}); return lastSaves; };
  const recovered = stopScopes('p9-run', instance);
  // Registry commands run where the registry's relative paths resolve: the hub's ~/workspace, which can sit above P9's workspace.
  const root = () => settings?.scripts_root ?? workspace;
  // A settings key's file that is not there names itself (server.mjs answers file-not-found), not "storage unavailable".
  // A key left out (all three are optional) reads as `none`: no file is opened.
  const settingFile = (key, read, none) => settings[key] === undefined ? Promise.resolve(none) : read(settings[key]).catch((error) => {
    throw error.code === 'ENOENT' ? Object.assign(new Error('file-not-found'), { setting: key, file: settings[key] }) : error;
  });
  // The "plans" list: every plan.md under the scripts root, as the root-relative paths the button's command takes. Read only
  // when a button names it; links are never followed.
  // ponytail: kept a minute and at most 8 folders deep; a watcher if a large workspace shows it in a profile.
  const plansCache = { at: 0, list: [] };
  async function plans() {
    if (Date.now() - plansCache.at < 60000) return plansCache.list;
    const list = [];
    const walk = async (relative, depth) => {
      for (const entry of await fsReaddir(path.join(root(), relative), { withFileTypes: true }).catch(() => [])) {
        const child = under(relative, entry.name);
        if (entry.isFile() && entry.name === 'plan.md') list.push(child);
        else if (entry.isDirectory() && depth < 8 && !entry.name.startsWith('.') && !PLAN_SKIP.has(entry.name)) await walk(child, depth + 1);
      }
    };
    await walk('', 0);
    Object.assign(plansCache, { at: Date.now(), list: list.sort().slice(0, 500) });
    return plansCache.list;
  }
  const named = async (records) => {
    if (!records.some((record) => record.args?.some((arg) => arg?.choices === 'plans'))) return records;
    const list = await plans();
    return records.map((record) => (record.args ? { ...record, args: record.args.map((arg) => (arg?.choices === 'plans' ? { ...arg, choices: list } : arg)) } : record));
  };
  // The registry plus the space: a space button joins the registry's scripts, so run() finds it by ID like any script.
  // Both files are still read each call (a guarded read hashes what it reads); they are parsed again only when either hash,
  // the space file or the settings changed (finding 13). Callers never change what it returns.
  const parsed = { key: null, settings: null, combined: null };
  async function registry() {
    if (!settings) throw new Error('settings-missing');
    const at = settings; // #667 r1: the space read and the name sent with it come from one settings, even if the picker switches mid-read
    const regFile = await settingFile('registry', (file) => readFile(workspace, file), { content: '{}', hash: 'none' });
    let spaceText = null, spaceHash = 'none';
    // The scratch space settings.space_name names is shown instead of the main one; the main file is not read then.
    const file = spaceFile(at, drafts);
    if (file || at.space_name) {
      try { ({ content: spaceText, hash: spaceHash } = await readFile(...spaceAt(workspace, file))); }
      catch { spaceText = null; spaceHash = 'unreadable'; }
    }
    const key = JSON.stringify([regFile.hash, spaceHash, file ?? null]);
    if (parsed.key !== key || parsed.settings !== settings) {
      const reg = parseRegistry(regFile.content, settings.page_schemes);
      let space = { sections: [], invalid: [] };
      if (spaceText !== null || spaceHash === 'unreadable') {
        try { space = parseSpace(spaceText); } catch { space.invalid.push({ kind: 'space', reason: 'unreadable-space' }); }
      }
      Object.assign(parsed, { key, settings, combined: combine(reg, space) });
    }
    const combined = parsed.combined;
    return { ...combined, spaceName: at.space_name ?? null, spaceId: fileId(file), scripts: await named(combined.scripts), apps: await named(combined.apps) };
  }
  async function queue() {
    const items = [];
    for (const entry of await settingFile('waiting', (folder) => listDirectory(workspace, folder), [])) {
      if (entry.dir || !entry.name.endsWith('.md') || ['AGENTS.md', 'CLAUDE.md'].includes(entry.name)) continue;
      let file;
      try { file = await readFile(workspace, `${settings.waiting}/${entry.name}`); } catch { continue; }
      if (hasAnswer(file.content)) continue; // answered: an agent wires it in and removes the file
      const title = file.content.split('\n').find((line) => line.trim())?.replace(/^#+\s*/, '').trim() || entry.name.slice(0, -3);
      // O181: the project a waiting item came from is a "**Project:** <name>" line in the file, never the file's own
      // name (that showed as a slug on the mission list). No line, no project: the row shows only its age.
      const project = file.content.match(/^\*\*Project:\*\*[ \t]*(\S.*?)[ \t]*$/m)?.[1].slice(0, 120) ?? '';
      items.push({ name: entry.name, project, title, age: age(entry.mtimeMs), updated: entry.mtimeMs, hash: file.hash,
        content: file.content, answerable: EMPTY_ANSWER.test(file.content) });
    }
    // Newest first by file time, for every screen and the MCP list alike; equal times keep listDirectory's name order.
    return items.sort((a, b) => b.updated - a.updated);
  }
  async function primary() {
    if (settings.primary === undefined) return null;
    // A folder (the wizard's pick since fresh-install finding 1) is the main project itself, named by its folder.
    const folder = await listDirectory(workspace, settings.primary).then(() => true, () => false);
    const text = folder ? '' : (await settingFile('primary', (file) => readFile(workspace, file))).content;
    const match = folder ? [, path.posix.basename(settings.primary.replace(/\/$/, ''))] : text.match(/\*\*Main project: ([^*]+)\*\* \(`([^`]+)`/);
    if (!match) return null;
    const directory = folder ? settings.primary.replace(/\/$/, '') : path.posix.join(path.posix.dirname(settings.primary), match[2].replace(/\/$/, ''));
    let status = '';
    try { status = (await readFile(workspace, `${directory}/AGENTS.md`)).content.match(/^\*\*Status:\*\*\s*(.+)$/m)?.[1].trim() ?? ''; }
    catch {}
    return { name: match[1].trim(), path: directory, status: status.slice(0, 240) };
  }
  async function overview() {
    const reg = await registry(), waiting = await queue(), lasts = await lastOf();
    const strip = (record) => ({ desc: '', group: '', confirm: false, terminal: false, url: '',
      ...pick(record, 'id', 'title', 'icon', 'picture', 'desc', 'group', 'section', 'confirm', 'terminal', 'url'),
      args: (record.args ?? []).map((arg) => (text(arg) ? arg : arg.choices ? pick(arg, 'label', 'choices') : arg.label)) });
    // An app's repo, and its folder (its cwd) as a workspace path for the file view: only when that folder is in the workspace.
    const appOf = (record) => {
      const where = record.cwd === undefined ? '' : path.relative(workspace, path.resolve(root(), record.cwd)).split(path.sep).join('/');
      const folder = where && inside(workspace, path.resolve(root(), record.cwd)) ? where : '';
      return { ...strip(record), ...pick(record, 'repo'), ...(folder ? { folder } : {}) };
    };
    // A button a checklist runs as its Apply is not drawn again as its own row; it still runs by ID through the checklist.
    const applies = new Set(all(reg.space, 'checklists').map((item) => item.apply));
    // A card's or data tile's feeder script and a card's title-bar buttons are not rows either; they come marked hidden, so a
    // title-bar press still finds them.
    const onCards = new Set(reg.space.flatMap(tilesOf).flatMap((item) => [item.script, ...(item.buttons ?? [])]));
    // A card file's version (its hash, cut short): an edit to the HTML changes the overview, so an open card draws again.
    const cardV = new Map();
    for (const item of all(reg.space, 'cards')) cardV.set(item.id, await readFile(workspace, item.html, SPACE).then((file) => file.hash.slice(0, 12), () => ''));
    // What the page gets of a record: these fields and any the table does not know.
    const open = (item, table, ...keys) => ({ ...extras(item, table), ...pick(item, 'id', 'title', ...keys) });
    return { waiting: settings.waiting, icmFiles: Boolean(settings.registry || settings.waiting),
      scripts: reg.scripts.filter((script) => !applies.has(script.id)).map((script) => ({ ...strip(script), ...(onCards.has(script.id) ? { hidden: true } : {}), ...(Object.hasOwn(lasts, script.id) ? { last: lasts[script.id] } : {}) })),
      apps: reg.apps.map(appOf), pages: reg.pages.map(strip), invalid: reg.invalid.filter((entry) => entry.reason !== 'unknown-field'), // shown and kept: only validate names them
      // Every field the parser kept goes to the page as it is, except a section's buttons (scripts above) and what P9 alone
      // reads: a folder's path and filters, a data tile's or card's script and file.
      space: reg.space.map(({ buttons, data, cards, checklists, ...rest }) => ({ ...rest,
        folders: rest.folders.map((item) => open(item, FOLDER, 'root', 'archive')), refs: rest.refs.map((id) => reference(reg, id)),
        ...(data ? { data: data.map((item) => open(item, DATA, 'frame')) } : {}),
        ...(cards ? { cards: cards.map((item) => ({ ...open(item, CARD, 'buttons', 'frame'), v: cardV.get(item.id) })) } : {}),
        ...(checklists ? { checklists: checklists.map((item) => open(item, CHECKLIST)) } : {}) })),
      board: reg.board ?? null, // #661: Bento's layouts, as the file has them (checked by parseSpace)
      queue: waiting, primary: await primary(), spaceName: reg.spaceName, spaceId: reg.spaceId, spaces: await draftNames(drafts), mainFile: Boolean(settings.space),
      // A fresh profile (M4): nothing to show, so Mission draws only the onboarding card.
      empty: !settings.space_name && !reg.space.length && !reg.scripts.length && !reg.apps.length && !reg.pages.length && !waiting.length };
  }
  // A section's reference to a script, app or page by ID (M2): the tile names what it found, or says it is missing.
  function reference(reg, id) {
    for (const kind of ['scripts', 'apps', 'pages']) {
      const found = reg[kind].find((record) => record.id === id);
      if (found) return { id, kind, ...pick(found, 'title', 'icon') };
    }
    return { id, missing: true };
  }

  // Notes (threat model row 34): a folder named in settings.notes_roots and shown by a space section. Every path is
  // relative to the folder's realpath and goes through packages/files, so links out of it and locked names are refused.
  const configFile = (root, relative) => { const full = path.join(root, ...relative.split('/')); return inside(workspace, full) && configReadOnly(path.relative(workspace, full).split(path.sep).join('/')); };
  // The space and script registry are read-only to P9 while File protection is on, and a move or a new file is a write.
  const notConfig = (root, ...files) => { if (files.some((file) => configFile(root, file))) refuse(403, 'registry-read-only'); };
  // .md only; a name starting with a dot (.obsidian, .trash, .git, .env) is neither listed nor opened.
  const note = (value) => isPath(value) && /\.md$/i.test(value) && !value.split('/').some((part) => part.startsWith('.'));
  async function notesRoot(name) {
    asked(isId(name));
    return (await registry()).space.some((section) => section.notes === name) ? namedRoot(name) : refuse(404, 'unknown-root');
  }
  // A settings.notes_roots folder by its key, as its realpath; refused when it holds the workspace, home or recovery folder.
  // write, for a new file or a move: the folder as saved, which allow_folder saves as its real path, must still be its own
  // real path, so a root later replaced by a link to another tree takes no write; and no part of it may be a name File
  // protection keeps (a root that is itself _private or secrets), which the walk below the root never sees.
  async function namedRoot(name, { write = false } = {}) {
    const folder = settings.notes_roots && Object.hasOwn(settings.notes_roots, name) ? settings.notes_roots[name] : refuse(404, 'unknown-root');
    const root = await realpath(folder).catch(() => refuse(404, 'root-not-found'));
    if (await rootRefused(root, { workspace, recovery, loose: loose() })
      || (write && (!samePath(root, path.resolve(folder)) || root.split(path.sep).some((part) => part && lockedName(part))))) refuse(403, 'root-refused');
    return root;
  }
  const rootOf = (item, options) => (item.root ? namedRoot(item.root, options) : workspace);
  // ponytail: a breadth-first walk of at most 2,000 folders, 8 deep; the newest 500 notes are sent, with the total found.
  const NOTES_SHOWN = 500, NOTES_FOLDERS = 2000, NOTES_DEPTH = 8;
  // The files of a folder that pass wanted(name), newest first; in subfolders too when recursive, except its archive folder,
  // so an archived file leaves the list. A subfolder that cannot be read is skipped; the folder itself throws.
  async function filesUnder(root, base, wanted, { recursive = true, archive } = {}) {
    const files = [], folders = [base], depth = base ? base.split('/').length : 0;
    for (let walked = 0; folders.length && walked < NOTES_FOLDERS; walked++) {
      const folder = folders.shift(), top = folder === base;
      let entries;
      try { entries = await listDirectory(root, folder, SPACE); } catch (error) { if (top) throw error; continue; }
      const skip = top && archive ? archiveFolder(entries, archive) : null;
      for (const entry of entries) {
        if (entry.name.startsWith('.')) continue;
        const relative = under(folder, entry.name);
        if (entry.dir) { if (recursive && relative.split('/').length - depth < NOTES_DEPTH && entry.name !== skip) folders.push(relative); }
        else if (wanted(entry.name)) files.push({ path: relative, modified: entry.mtimeMs, top });
      }
    }
    return { files: files.sort((a, b) => b.modified - a.modified), partial: folders.length > 0 };
  }
  const listed = (files, partial) => ({ status: 200, files: files.slice(0, NOTES_SHOWN), total: files.length, shown: NOTES_SHOWN, partial });
  async function notesList(name) {
    const { files, partial } = await filesUnder(await notesRoot(name), '', note);
    return listed(files.map(({ top, ...file }) => file), partial);
  }
  // Folder lists (threat model row M2-a): a space item names a folder in the workspace or a notes root. The walk is
  // listDirectory's (no links, no locked names) with the notes limits; only names and times are read, plus, for match,
  // the newest FOLDER_MATCHED files through readFile. A file opens only when this walk lists it, and archive moves only one it lists.
  const FOLDER_MATCHED = 200;
  // A card's folder is listed under the card's ID, so the card can open its own files and no others.
  const folderItem = async (id) => {
    asked(isId(id));
    const { space } = await registry();
    return find([...all(space, 'folders'), ...all(space, 'cards').filter((card) => card.folder).map((card) => ({ ...card.folder, id: card.id }))], id);
  };
  // Whether a file has the line a list's match asks for.
  const holds = (root, file, match) => readFile(root, file, SPACE).then(({ content }) => content.split('\n').some((line) => line.trim() === match.trim()), () => false);
  async function folderFiles(id) {
    const item = await folderItem(id), base = item.path ?? '', root = await rootOf(item);
    const walk = await filesUnder(root, base, (name) => wildcard(item.pattern ?? '*', name), { recursive: Boolean(item.recursive), archive: item.archive }).catch(() => refuse(404, 'not-found'));
    let { partial } = walk, files = walk.files.map(({ path: file, modified, top }) => ({ path: file, name: file.slice(base ? base.length + 1 : 0), modified, ...(item.archive && top ? { archive: true } : {}) }));
    if (item.match) {
      partial ||= files.length > FOLDER_MATCHED;
      const found = [];
      for (const file of files.slice(0, FOLDER_MATCHED)) if (await holds(root, file.path, item.match)) found.push(file);
      files = found;
    }
    return { root, ...listed(files, partial), ...pick(item, 'fix') };
  }
  async function folderList(id) {
    const { root, ...list } = await folderFiles(id);
    return list;
  }
  // Folder archive: a folder list with archive moves one file listed directly in its folder into that subfolder;
  // back: true moves a file directly in the subfolder back. Either way a name already there is refused (409), never replaced.
  // One rule both ways: only a file directly in the folder or the subfolder, passing the list's pattern and match (a
  // recursive list's nested files are listed without archive: true, so a page shows no Archive on them).
  async function folderArchive(body) {
    asked((fields(body, 'id,path') || (fields(body, 'back,id,path') && body.back === true)) && isPath(body.path));
    const item = await folderItem(body.id);
    if (!item.archive) refuse(403, 'no-archive');
    const base = item.path ?? '', name = path.posix.basename(body.path), folder = path.posix.dirname(body.path);
    asked(samePath(folder, (body.back ? under(base, item.archive) : base) || '.') && !name.startsWith('.') && wildcard(item.pattern ?? '*', name));
    const root = await rootOf(item, { write: true });
    // The archive folder by its name on disk, so the match read, the move and the path returned (which Undo sends back) all
    // agree with the folder itself. Linux spells a folder one way, so only Windows looks. Undo takes the folder the path
    // names when it is there with that exact spelling (a new _archive beside _Archive cannot turn Undo of _Archive/a.md onto
    // another a.md); gone (renamed away) is 404, never another folder's file of that name.
    // ponytail: Windows Archive lists the base folder here and again in folderFiles; one more directory read per click.
    const entries = windows ? await listDirectory(root, base, SPACE).catch(() => []) : [], named = path.posix.basename(folder);
    if (windows && body.back && !entries.some((entry) => entry.dir && entry.name === named)) refuse(404, 'not-found');
    const box = under(base, body.back ? (windows ? named : item.archive) : archiveFolder(entries, item.archive));
    const source = under(body.back ? box : base, name), moved = under(body.back ? base : box, name);
    notConfig(root, source, moved);
    if (body.back ? item.match && !await holds(root, source, item.match)
      : !(await folderFiles(body.id)).files.some((file) => file.path === source && file.archive)) refuse(404, 'not-found');
    stillAuthorized();
    try {
      if (!body.back) await createDirectory(root, box).catch((error) => { if (error.code !== 'EEXIST') throw error; });
      await moveFile(root, source, moved);
    } catch (error) {
      if (error.code === 'EEXIST') refuse(409, 'exists');
      // movedBack: the file that was at the old name came back beside it under this name (the move raced another program);
      // undoFailed: putting it back failed too, so it may still be at the destination
      if (isGone(error) || ['unsafe-file', 'path-changed'].includes(error.message)) refuse(404, 'not-found', { ...(error.movedBack ? { movedBack: error.movedBack } : {}), ...(error.undoFailed ? { undoFailed: true } : {}) });
      throw error;
    }
    return { status: 200, path: moved };
  }
  // toAgent (Fix with Claude) reads under File protection's own lock, not Mission's: the user may see a _private file here,
  // but sending it to an agent's provider waits until File protection is off. Off, nothing changes.
  async function folderRead(id, relative, { toAgent = false } = {}) {
    asked(isPath(relative));
    const list = await folderFiles(id);
    if (!list.files.some((file) => file.path === relative)) refuse(404, 'not-found');
    const { content } = await readFile(list.root, relative, toAgent ? {} : SPACE).catch((error) => (toAgent && error.message === 'locked-path'
      ? refuse(403, 'file-protection', { detail: 'File protection is on, so this file is not sent to an agent. Turn it off in Settings to use Fix.' }) : refuse(404, 'not-found')));
    return { status: 200, text: content, ...pick(list, 'fix') };
  }
  // Checklists (threat model row M4-a): the files an item names, read through packages/files: in the workspace, or in a
  // notes root the user said yes to (allow_folder, whose question names these writes). A write is one mark or one review
  // line, checked again by oneLineChange, saved only over the hash the client read.
  const CHECK_FILES = 200;
  // Review 3 L2: a file P11 lets Mission show but File protection still keeps from writes (_private with it on). The page
  // shows it with no save, rename or mark instead of offering one that is refused.
  const readOnly = (relative) => relative.split('/').some(lockedName);
  // The checklist an ID names: its item, the root its files are in, and those files read and parsed.
  async function checklistOf(id) {
    asked(isId(id));
    const item = find(all((await registry()).space, 'checklists'), id), root = await rootOf(item), base = item.path ?? '';
    let paths = [[base, path.posix.basename(base)]];
    if (item.file) {
      const entries = await listDirectory(root, base, SPACE).catch(() => refuse(404, 'not-found'));
      let names = entries.filter((entry) => entry.dir && !entry.name.startsWith('.')).map((entry) => entry.name).sort();
      // Newest is the last date-named folder (YYYY-MM-DD...): a run folder like backfill-undated sorts after every date.
      if (item.newest) names = names.filter((name) => /^\d{4}-\d{2}-\d{2}/.test(name)).slice(-1);
      paths = names.slice(0, CHECK_FILES).map((name) => [under(base, name) + '/' + item.file, name]);
    }
    const files = [];
    for (const [relative, name] of paths) {
      const file = await readFile(root, relative, SPACE).catch(() => (item.file ? null : refuse(404, 'not-found')));
      if (file) files.push({ path: relative, name, ...file, ...checklistParse(file.content, item) });
    }
    return { item, root, files };
  }
  async function checklist(id) {
    const { item, files } = await checklistOf(id);
    return { status: 200, marks: item.marks ?? null, review: item.review ?? null, apply: Boolean(item.apply),
      files: files.map(({ path: relative, name, hash, review, rows }) => ({ path: relative, name, hash, review, rows: rows.map(({ line, ...row }) => row), ...(readOnly(relative) ? { readOnly: true } : {}) })) };
  }
  async function checklistSet(body) {
    const kind = { 'hash,id,mark,path,row': 'mark', 'hash,id,path,review': 'review', 'apply,hash,id,path': 'apply' }[object(body) ? Object.keys(body).sort().join(',') : ''];
    asked(kind && isPath(body.path) && digest(body.hash));
    const { item, root, files } = await checklistOf(body.id);
    const file = files.find((entry) => entry.path === body.path) ?? refuse(404, 'not-found');
    if (file.hash !== body.hash) return { status: 409, kind: 'conflict', reason: 'hash-conflict', diskHash: file.hash };
    const pieces = file.content.split(BREAKS);
    if (kind === 'mark') {
      const row = Number.isInteger(body.row) ? file.rows[body.row] : undefined;
      asked(item.marks && text(body.mark) && Object.hasOwn(item.marks, body.mark) && row);
      const [, start, , end, rest] = pieces[row.line].match(ROW);
      pieces[row.line] = start + body.mark + end + rest;
    } else {
      asked(kind === 'review' ? item.review?.includes(body.review)
        : body.apply === true && item.apply && /^\w[\w.-]{0,63}$/.test(file.name)); // never a leading -, which the script would take as a flag
      const lines = pieces.flatMap((piece, index) => (index % 2 === 0 && REVIEW.test(piece) ? [index] : []));
      if (kind === 'apply' && (lines.length !== 1 || pieces[lines[0]] !== 'review: pending')) refuse(409, 'not-pending');
      if (lines.length !== 1) refuse(409, 'review-line-count');
      pieces[lines[0]] = 'review: ' + (kind === 'apply' ? 'apply' : body.review);
    }
    const content = pieces.join('');
    asked(oneLineChange(file.content, content, kind === 'mark' ? 'mark' : 'review'));
    stillAuthorized();
    const saved = await guardedSave(root, file.path, body.hash, content, recovery, stillAuthorized);
    if (saved.kind !== 'saved') return savedAs(saved);
    // The write changed files the section's tiles and cards may read, so their next ask runs again, past the 30 s answer.
    for (const section of (await registry()).space) if (section.checklists?.some((record) => record.id === body.id)) for (const record of tilesOf(section)) tileRuns.delete(record.id);
    if (kind !== 'apply') return { status: 200, hash: saved.hash };
    stillAuthorized();
    // The line is saved by now, so a refused run still answers with its hash.
    return { ...await run(item.apply, { args: [file.name], confirm: true }).catch(refusal), hash: saved.hash };
  }
  // Whether a new file would sit directly in a section's Quick note folder.
  const inQuickNote = async ({ root, path: file }) => (await registry()).space.some(({ quick_note: quick }) => quick?.root === root
    && quick.path === file.slice(0, Math.max(file.lastIndexOf('/'), 0)));
  async function newFile(root, file, data) {
    stillAuthorized();
    try { return { status: 201, path: file, hash: (await createFile(root, file, data)).hash }; }
    catch (error) {
      if (error.code === 'EEXIST') refuse(409, 'exists');
      if (isGone(error)) refuse(404, 'no-such-folder');
      throw error;
    }
  }
  async function notesCreate(body) {
    asked(fields(body, 'content,path,root') && note(body.path) && text(body.content));
    // A Quick note (threat model row 76): only a new file directly in the section's folder, so the vault never gets the full editor.
    const name = body.path.split('/').pop(), quick = await inQuickNote(body);
    asked(!quick || (name.length <= 103 && !/[\x00-\x1f\x7f\\:*?"<>|#^[\]]/.test(name)));
    if (quick && Buffer.byteLength(body.content) > 64 * 1024) refuse(413, 'too-large');
    return newFile(await (quick ? namedRoot : notesRoot)(body.root), body.path, body.content);
  }
  // Any file into a Quick note folder (photos, PDFs, documents, anything): one new file directly in
  // a section's quick_note folder, never a replace, never executable (createFile opens it 0644 under the umask). data is base64; at most 8 MiB (the
  // base64 fits under the body limit). P9 never renders a kept file as a page: /files answers JSON text and /files/image
  // checks image bytes itself, so an .html or .svg kept here is only bytes on disk.
  async function notesAttach(body) {
    asked(fields(body, 'data,path,root') && text(body.root) && isPath(body.path) && text(body.data));
    const name = body.path.split('/').pop();
    asked(await inQuickNote(body) && name.length <= 103 && portableName(name) && !/[#^[\]]/.test(name));
    if (body.data.length > Math.ceil(ATTACH_LIMIT / 3) * 4) refuse(413, 'too-large');
    asked(body.data.length % 4 === 0 && /^[A-Za-z0-9+/]*={0,2}$/.test(body.data));
    const bytes = Buffer.from(body.data, 'base64');
    if (bytes.length > ATTACH_LIMIT) refuse(413, 'too-large');
    asked(bytes.length);
    const root = await namedRoot(body.root, { write: true });
    notConfig(root, body.path);
    // locked-path: a name File protection keeps (secrets, _private, ...)
    return newFile(root, body.path, bytes).catch((error) => { asked(error.message !== 'locked-path'); throw error; });
  }

  // Resolves false when the program did not start (no konsole or xdg-open, a command not found), so the button says
  // so instead of "launched" (D1). Windows resolves the command first and runs a .cmd through cmd.exe (D3).
  function launchDetached(argv, cwd, stdio = 'ignore') {
    let child;
    try {
      const { argv: full, verbatim } = windows ? windowsArgv(argv, childEnv()) : { argv, verbatim: false };
      child = spawn(full[0], full.slice(1), { cwd, shell: false, env: childEnv(), detached: true, stdio, windowsVerbatimArguments: verbatim, windowsHide: true });
    } catch { return Promise.resolve(null); }
    return new Promise((done) => {
      child.once('spawn', () => done(child));
      child.once('error', () => done(null));
    }).then((started) => { if (started && stdio === 'ignore') started.unref(); return started; });
  }
  // Windows: the host script starts the command outside the daemon's job, so it outlives a daemon restart (W2), and exits 0
  // once it has (D1). Console gives it a new console window, Launch none.
  async function hosted(argv, cwd, mode) {
    let host;
    try { host = windowsJobCommand(argv, childEnv(), mode); } catch { return false; }
    return succeeds(spawn(host[0], host.slice(1), { cwd, shell: false, env: childEnv(), stdio: 'ignore', windowsHide: true }));
  }
  // Linux: a window app or a link starts as a transient unit of the user's systemd, the way the desktop's own launcher
  // starts apps. It gets the session's environment (X refuses a client without XAUTHORITY), not this unit's
  // NoNewPrivileges (an AppImage needs the setuid fusermount), and it outlives a daemon restart. systemd-run passes on
  // none of its own environment, and that is childEnv, so the daemon's secrets stay here. Type exec: a program that
  // cannot start fails here (D1). ExitType=cgroup: a launcher that starts its app and exits (hub.sh wave) leaves it running.
  // No systemd-run, no user manager or systemd before 250: the plain spawn. Scripts and terminals keep the plain spawn.
  const transient = async (argv, cwd) => await succeeds(spawn('systemd-run', ['--user', '--collect', '--quiet', '--service-type=exec', '-p', 'ExitType=cgroup',
    `--working-directory=${cwd}`, '--', ...argv], { cwd, shell: false, env: childEnv(), stdio: 'ignore' })) || launchDetached(argv, cwd);
  // Linux: konsole.
  const terminal = (argv, cwd) => windows ? hosted(argv, cwd, 'Console') : launchDetached(['konsole', '--workdir', cwd, '-e', ...argv], cwd);
  const app = (argv, cwd) => windows ? hosted(argv, cwd, 'Launch') : transient(argv, cwd);
  // Windows opens a URL through its protocol handler, never cmd's start, which would parse an & in the URL (D1).
  const open = (url) => windows ? app([system32('rundll32.exe'), 'url.dll,FileProtocolHandler', url], root()) : transient(['xdg-open', url], root());
  // The answer to a launch, once what it started says whether it did.
  const launched = (started, more) => (started ? { status: 200, launched: true, ...more } : refuse(502, 'could-not-start'));
  // Work that keeps P9 from going down until it is done.
  async function held(work) {
    const release = lifecycle.begin() || refuse(503, lifecycle.refusal());
    try { return await work(); } finally { release(); }
  }
  // The record a request names, once its body holds only keys it may. reg: the registry the caller has read already
  // (tile()), so a request reads it once.
  async function requested(kind, id, body, keys, reg) {
    if (!isId(id)) refuse(404, 'unknown-id');
    asked(object(body) && Object.keys(body).every((key) => keys.includes(key)));
    return find((reg ?? await registry())[kind], id);
  }
  async function resolve(kind, id, body, keys = ['args', 'confirm'], reg) {
    const item = await requested(kind, id, body, keys, reg), args = body.args ?? [];
    const reason = !Array.isArray(args) || args.length > (item.args?.length ?? 0) ? 'too many arguments' : args.map((arg, index) => argRefusal(item, arg, index)).find(Boolean);
    if (reason) refuse(400, 'request-refused', { reason });
    if (item.confirm && body.confirm !== true) refuse(409, 'confirm-required');
    const argv = argvFor(item, args, root());
    stillAuthorized();
    return { item, argv, cwd: path.join(root(), item.cwd ?? '') };
  }

  async function run(id, body) {
    await recovered;
    return held(async () => {
      const target = await resolve('scripts', id, body);
      if (target.item.terminal) { const answer = launched(await terminal(target.argv, target.cwd)); await remember(id, { at: Date.now(), terminal: true }); return answer; }
      if ([...runs.values()].filter((entry) => entry.done === false).length >= MAX_RUNNING) refuse(429, 'too-many-runs');
      // ponytail: runs live in memory (latest 20); a daemon restart forgets them, the hub never kept them either.
      for (const key of [...runs.keys()].slice(0, Math.max(0, runs.size - 19))) if (runs.get(key).done) runs.delete(key);
      const entry = { id: randomUUID(), script: id, output: `$ ${target.argv.join(' ')}\n\n`, done: false, code: null, started: Date.now() };
      runs.set(entry.id, entry);
      const append = (chunk) => {
        if (entry.output.length >= OUTPUT_LIMIT) return;
        entry.output += chunk.toString('utf8');
        if (entry.output.length >= OUTPUT_LIMIT) entry.output = entry.output.slice(0, OUTPUT_LIMIT) + '\n[output truncated at 1 MB]\n';
      };
      // ponytail: the unit's KillMode=process lets a running script outlive a daemon stop; per-run cgroups (systemd-run --scope) if that matters.
      let proc, timer;
      const finish = (code, message) => {
        if (entry.done) return;
        clearTimeout(timer);
        if (message) append(`[could not start: ${message}]\n`);
        const secs = (Date.now() - entry.started) / 1000;
        append(`\n[exit ${code} in ${secs.toFixed(1)}s]\n`);
        Object.assign(entry, { done: true, code });
        remember(id, { at: entry.started, code, secs: Math.round(secs * 10) / 10, tail: entry.output.slice(-LAST_TAIL) });
      };
      // Windows resolves the executable before launch and throws when it is missing; the run must still finish and free its slot.
      try { proc = launchTree(target.argv, target.cwd, { instance, prefix: 'p9-run', scope: true, stdio: ['ignore', 'pipe', 'pipe'], detach: target.item.detach === true }); }
      catch (error) { finish(127, error.message); return { status: 202, run: entry.id }; }
      const { child } = proc;
      entry.proc = proc;
      child.stdout.on('data', append);
      child.stderr.on('data', append);
      // A detach script's kept children inherit its output pipes, so 'close' would wait for them: once the script exits,
      // read what is buffered, then let go. ponytail: a 1 s drain; what a kept child writes after that is not shown.
      if (target.item.detach === true) child.once('exit', () => setTimeout(() => { child.stdout.destroy(); child.stderr.destroy(); }, 1000).unref());
      timer = setTimeout(() => { endTree(proc).then(() => append('\n[stopped: 15 minute limit]\n')); }, RUN_LIMIT_MS);
      child.on('error', (error) => finish(127, error.code ?? 'error'));
      child.on('close', (code, signal) => finish(code ?? signal));
      return { status: 202, run: entry.id };
    });
  }

  function output(id, from) {
    const entry = runs.get(id);
    if (!entry) return { status: 404, error: 'unknown-run' };
    const start = Number.isSafeInteger(from) && from >= 0 ? Math.min(from, entry.output.length) : 0;
    return { status: 200, script: entry.script, output: entry.output.slice(start), next: entry.output.length, done: entry.done, code: entry.code, at: entry.started }; // at: the last run's at (O237)
  }

  // A server that prints its URL (hub's vscode-web): run it up to 30 s, open the last stdout line if it is http(s).
  // ponytail: on Windows it stays in the daemon's job (the host gives no stdout back), so a daemon restart ends what it left running.
  async function printUrl(target) {
    const allowed = captureAuthority();
    const child = await launchDetached(target.argv, target.cwd, ['ignore', 'pipe', 'ignore']);
    if (!child) return launched(false);
    // Windows has no process groups: taskkill /T ends the tree (before D1 the kill threw there and the request hung).
    const kill = () => windows ? spawn(system32('taskkill.exe'), ['/PID', String(child.pid), '/T', '/F'], { shell: false, env: childEnv(), stdio: 'ignore', windowsHide: true }).on('error', () => {})
      : process.kill(-child.pid, 'SIGKILL');
    const timer = setTimeout(() => { try { kill(); } catch {} }, PRINT_URL_MS);
    let stdout = '';
    child.stdout.on('data', (chunk) => { if (stdout.length < 65536) stdout += chunk; });
    await new Promise((closed) => child.on('close', closed));
    clearTimeout(timer);
    const url = stdout.trim().split('\n').pop()?.trim() ?? '';
    if (!web(url)) refuse(502, 'no-url-printed');
    if (!allowed()) refuse(401, 'login-required');
    return launched(await open(url), { url });
  }
  const launch = (kind, id, body) => held(async () => {
    if (kind === 'pages') {
      const { url } = await requested('pages', id, body, ['confirm']);
      // A link that is not http(s) opens another program: the page must have shown the full link and sent confirm:true.
      if (!web(url) && body.confirm !== true) refuse(409, 'confirm-required', { url });
      stillAuthorized();
      return launched(await open(url));
    }
    const target = await resolve('apps', id, body);
    if (target.item.print_url) return printUrl(target);
    const allowed = captureAuthority();
    const answer = launched(await (target.item.terminal ? terminal : app)(target.argv, target.cwd));
    if (target.item.url) setTimeout(() => { if (allowed()) open(target.item.url); }, target.item.url_delay ?? 0).unref();
    return answer;
  });
  const savedAs = (saved) => ({ status: saved.kind === 'saved' ? 200 : saved.kind === 'conflict' ? 409 : 500, ...saved });

  // The answer lands on the empty answer line (A. or Answer:) through the guarded save; a file changed since it was read is kept.
  async function answer(body) {
    asked(fields(body, 'answer,hash,name') && text(body.name) && ITEM.test(body.name) && !['AGENTS.md', 'CLAUDE.md'].includes(body.name) && digest(body.hash)
      && upTo(4000)(body.answer) && body.answer.trim() && !/[\x00-\x08\x0a-\x1f\x7f]/.test(body.answer));
    if (settings.waiting === undefined) refuse(404, 'file-not-found');
    const relative = `${settings.waiting}/${body.name}`;
    const current = await readFile(workspace, relative);
    if (current.hash !== body.hash) return { status: 409, kind: 'conflict', reason: 'hash-conflict', diskContent: current.content, diskHash: current.hash };
    if (!EMPTY_ANSWER.test(current.content)) refuse(409, 'no-empty-answer-line');
    const content = current.content.replace(EMPTY_ANSWER, (line) => `${line.startsWith('Answer:') ? 'Answer:' : 'A.'} ${body.answer.trim()}`);
    stillAuthorized();
    return savedAs(await guardedSave(workspace, relative, body.hash, content, recovery, stillAuthorized));
  }

  async function stopAll() {
    await recovered;
    const results = await Promise.all([...runs.values()].filter((entry) => !entry.done && entry.proc).map((entry) => endTree(entry.proc)));
    results.push(await stopScopes('p9-run', instance));
    await lastSaves; // a run that just ended keeps its last-run record across the stop (O237)
    if (!results.includes('cleanup-failed')) return 'stopped';
    return results.at(-1) === 'cleanup-failed' ? 'cleanup-failed-reconcile' : 'cleanup-failed-runs';
  }

  // Data tiles (threat model row 70). A tile runs the script it names only after the user's Allow, which is kept with a hash of
  // the exact argv and folder: a tile pointed somewhere else, or a script whose command changed, asks again.
  let answers = allowed ? null : {};
  let answerSaves = Promise.resolve();
  const answered = async () => (answers ??= await fsReadFile(allowed, 'utf8').then(JSON.parse).catch(() => ({})));
  async function tile(id) {
    asked(isId(id));
    const reg = await registry();
    // A card runs its script by the same rules; its answer is any JSON. A tile and a card share one ID space.
    const item = find(reg.space.flatMap(tilesOf), id), home = reg.space.find((section) => tilesOf(section).includes(item));
    const script = reg.scripts.find((record) => record.id === item.script)
      ?? refuse(404, 'unknown-script', { detail: 'No registry script or space button has the ID ' + item.script + '.' });
    if (script.args?.length || script.confirm || script.terminal || script.detach) {
      refuse(409, 'not-a-data-script', { detail: script.title + ' takes arguments or is marked confirm, terminal or detach, so a tile never runs it.' });
    }
    const target = await resolve('scripts', script.id, {}, [], reg);
    const key = createHash('sha256').update(JSON.stringify([id, target.argv, target.cwd])).digest('hex');
    return { ...target, script, key, card: 'html' in item, everyMs: home.refresh ? home.refresh * 1000 : DATA_LIMITS.everyMs };
  }
  async function allow(body) {
    asked(fields(body, 'id'));
    const target = await tile(body.id);
    const turn = answerSaves.then(async () => {
      const next = { ...(await answered()), [body.id]: target.key };
      // Owner-only, written whole and renamed into place: a crash leaves the old answers, never half a file.
      if (allowed) await replaceFile(allowed, JSON.stringify(next, null, 2) + '\n');
      answers = next;
    });
    answerSaves = turn.catch(() => {});
    await turn;
    return { status: 200, allowed: body.id };
  }
  // A card's HTML (threat model row M5): read through packages/files (inside the workspace, symlinks resolved), sent as text.
  // It runs only in the artifact frame on the page, so reading it needs no Allow; its script still does.
  async function card(id) {
    asked(isId(id));
    const { html } = find(all((await registry()).space, 'cards'), id);
    const file = await readFile(workspace, html, SPACE).catch(() => refuse(404, 'not-found', { detail: 'The card file ' + html + ' was not found in the workspace.' }));
    if (Buffer.byteLength(file.content) > CARD_BYTES) refuse(413, 'too-big', { detail: 'The card file ' + html + ' is over 256 KiB.' });
    return { status: 200, html: file.content };
  }
  // The last run per tile: a second ask within its section's refresh (30 s unless set), or while it runs, gets the same answer, so a tile never runs more often.
  const tileRuns = new Map();
  async function data(id) {
    const target = await tile(id);
    if ((await answered())[id] !== target.key) refuse(409, 'allow-required', { script: target.script.title, every: target.everyMs / 1000 });
    const last = tileRuns.get(id);
    if (last?.key === target.key && Date.now() - last.at < target.everyMs) return { status: 200, ...(await last.result) };
    const result = runTile(target);
    tileRuns.set(id, { key: target.key, at: Date.now(), result });
    return { status: 200, ...(await result) };
  }
  // One run: stdout only, 64 KiB at most, the whole tree ended at 10 s. Every outcome is an answer the tile draws as text.
  async function runTile(target) {
    const release = lifecycle?.begin();
    if (lifecycle && !release) return { why: 'did not run: P9 is stopping' };
    try {
      let proc;
      try { proc = launchTree(target.argv, target.cwd, { instance, prefix: 'p9-run', scope: true, stdio: ['ignore', 'pipe', 'ignore'] }); }
      catch (error) { return { why: 'could not start (' + error.message + ')' }; }
      const { child } = proc;
      let out = Buffer.alloc(0), over = false, late = false;
      const timer = setTimeout(() => { late = true; endTree(proc).catch(() => {}); }, DATA_LIMITS.timeoutMs);
      child.stdout.on('data', (chunk) => {
        if (over) return;
        out = Buffer.concat([out, chunk]);
        if (out.length > DATA_LIMITS.bytes) { over = true; out = out.subarray(0, DATA_LIMITS.bytes); endTree(proc).catch(() => {}); }
      });
      const code = await new Promise((done) => { child.once('error', () => done(127)); child.once('close', (exit, signal) => done(exit ?? signal)); });
      clearTimeout(timer);
      const printed = out.toString('utf8');
      const head = printed.slice(0, 2000);
      if (late) return { why: 'took longer than 10 s and was stopped', printed: head };
      if (over) return { why: 'printed more than 64 KiB and was stopped', printed: head };
      if (code !== 0) return { why: 'ended with code ' + code, printed: head };
      let value;
      try { value = JSON.parse(printed); } catch { return { why: 'printed something that is not JSON', printed: head }; }
      if (target.card) return { json: value };
      const wrong = dataShape(value);
      return wrong ? { why: wrong, printed: head } : { shape: value };
    } finally { release?.(); }
  }

  // A refusal thrown anywhere in one of these is its answer.
  const calls = { overview, run, launch, answer, notesList, notesCreate, notesAttach, folderList, folderRead, folderArchive, checklist, checklistSet, data, allow, card };
  return { output, stopAll, setSettings, named, ...answering(calls) };
}
