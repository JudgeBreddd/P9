// Skills (SECURITY.md § Skills): a skill is a folder holding SKILL.md (a name, a one-line description, then
// instructions) and the files it needs, the shape the agents' own skills have. P9 keeps copies in its own folders
// (a project's skills/, and skills/ beside projects/ for all chats), never runs anything in them, and hands one to an
// agent only through read_skill. Which are switched on, and each one's digest at that moment, is kept in the project's
// record (or P9's prefs for all chats), never in the skill's folder: a skill changed on disk since stops being handed out.
import { cp, lstat, mkdir, open, readdir, readFile, rename, rm } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import path from 'node:path';
import { lockedName } from '../../packages/files/index.mjs';

export const NAME = /^[A-Za-z0-9-]{1,64}$/;
export const MAX_SKILL_MD = 256 * 1024, MAX_SKILL = 20 * 1024 * 1024, MAX_ENTRIES = 500, MAX_LISTED = 40, MAX_DESCRIPTION = 120;

// The front matter's name and description (one line each, quotes taken off). null when there is none.
export function frontMatter(text) {
  const head = /^---\r?\n([\s\S]*?)\r?\n---(\r?\n|$)/.exec(text);
  if (!head) return null;
  const field = (key) => {
    const line = new RegExp('^' + key + ':[ \\t]*(.*)$', 'm').exec(head[1])?.[1].trim() ?? '';
    return line.replace(/^(["'])(.*)\1$/, '$2').trim();
  };
  return { name: field('name'), description: field('description') };
}

// Every file in a skill folder, walked without following links: refused when a link, a device, a locked or .p9- name,
// more than 500 entries or more than 20 MB is found, or SKILL.md is missing or over 256 KB. hash: false for the size
// check alone (before a copy). Returns { files: [{ path, size }], sums (path -> sha256), digest } or { error, reason }.
export async function walk(folder, { hash = true } = {}) {
  const top = await lstat(folder).catch(() => null);
  if (!top?.isDirectory()) return { error: 'skill-not-found' };
  const entries = await readdir(folder, { recursive: true, withFileTypes: true }).catch(() => null);
  if (!entries) return { error: 'skill-not-found' };
  if (entries.length > MAX_ENTRIES) return { error: 'skill-too-large', reason: 'more than 500 files and folders' };
  const files = [];
  let total = 0;
  for (const entry of entries) {
    const full = path.join(entry.parentPath ?? entry.path, entry.name), rel = path.relative(folder, full).split(path.sep).join('/');
    if (rel.split('/').some((part) => /^\.p9-/i.test(part) || lockedName(part))) return { error: 'skill-refused', reason: `${rel}: a locked name (secrets, .env, .git, _private) is not copied into a skill` };
    if (entry.isDirectory()) continue;
    if (!entry.isFile()) return { error: 'skill-refused', reason: `${rel}: links and special files are not taken` };
    const size = (await lstat(full)).size;
    total += size;
    if (total > MAX_SKILL) return { error: 'skill-too-large', reason: 'over 20 MB' };
    files.push({ path: rel, size });
  }
  const main = files.find((f) => f.path === 'SKILL.md');
  if (!main) return { error: 'skill-refused', reason: 'no SKILL.md at the top of the folder' };
  if (main.size > MAX_SKILL_MD) return { error: 'skill-too-large', reason: 'SKILL.md is over 256 KB' };
  files.sort((a, b) => (a.path < b.path ? -1 : 1));
  if (!hash) return { files };
  const digest = createHash('sha256');
  const sums = {};
  for (const f of files) { sums[f.path] = createHash('sha256').update(await readFile(path.join(folder, f.path))).digest('hex'); digest.update(f.path + '\0' + sums[f.path] + '\n'); }
  return { files, sums, digest: digest.digest('hex') };
}

// A skill's SKILL.md read and checked: { name, description, text } or { error, reason }.
export async function card(folder, fallback) {
  const handle = await open(path.join(folder, 'SKILL.md'), 'r').catch(() => null);
  if (!handle) return { error: 'skill-refused', reason: 'no SKILL.md' };
  let text;
  try { if ((await handle.stat()).size > MAX_SKILL_MD) return { error: 'skill-too-large', reason: 'SKILL.md is over 256 KB' }; text = await handle.readFile('utf8'); } finally { await handle.close(); }
  if (!text.isWellFormed()) return { error: 'skill-refused', reason: 'SKILL.md is not text' };
  const head = frontMatter(text), name = head?.name || fallback;
  if (!NAME.test(name ?? '')) return { error: 'skill-refused', reason: 'the name (SKILL.md\'s name:, else the folder\'s) must be 1 to 64 letters, digits and dashes' };
  if (!head?.description) return { error: 'skill-refused', reason: 'SKILL.md has no description: line in its front matter' };
  return { name, description: head.description.slice(0, MAX_DESCRIPTION), text };
}

// A copy of a skill (a folder, or one .md file taken as SKILL.md) in root/.p9-new-<uuid>, checked after the copy (what
// was copied is what is checked and shown): { temp, name, description, text, files, digest } or { error, reason }.
export async function stage(source, root) {
  const info = await lstat(source).catch(() => null);
  if (!info || !(info.isDirectory() || (info.isFile() && /\.md$/i.test(source)))) return { error: 'skill-not-found', reason: 'a folder holding SKILL.md, or one .md file' };
  if (info.isDirectory()) { const sized = await walk(source, { hash: false }); if (sized.error) return sized; }
  else if (info.size > MAX_SKILL_MD) return { error: 'skill-too-large', reason: 'SKILL.md is over 256 KB' };
  await mkdir(root, { recursive: true, mode: 0o700 });
  if (!(await lstat(root)).isDirectory()) throw new Error('unsafe-path');
  const temp = path.join(root, '.p9-new-' + randomUUID());
  try {
    if (info.isDirectory()) await cp(source, temp, { recursive: true, errorOnExist: true, force: false, verbatimSymlinks: true });
    else { await mkdir(temp, { mode: 0o700 }); await cp(source, path.join(temp, 'SKILL.md'), { errorOnExist: true, force: false }); }
    const checked = await walk(temp);
    const read = checked.error ? checked : await card(temp, info.isDirectory() ? path.basename(source) : null);
    if (read.error) { await drop(temp); return read; }
    return { temp, ...read, files: checked.files, digest: checked.digest };
  } catch (error) { await drop(temp); throw error; }
}
// The staged copy under its name. A name already there is refused (rename never replaces a folder that has files).
export async function publish(staged, root) {
  const target = path.join(root, staged.name);
  if (await lstat(target).catch(() => null)) { await drop(staged.temp); return { error: 'skill-exists' }; }
  try { await rename(staged.temp, target); }
  catch (error) { await drop(staged.temp); if (error.code === 'ENOTEMPTY' || error.code === 'EEXIST') return { error: 'skill-exists' }; throw error; }
  return { name: staged.name };
}
// Only P9's own staged copies and skill folders, never a path a caller named.
export const drop = (folder) => rm(folder, { recursive: true, force: true }).catch(() => {});

// The on record (name -> { digest, description }) as kept, with anything malformed left out.
export const onOf = (value) => Object.fromEntries(Object.entries(value && typeof value === 'object' && !Array.isArray(value) ? value : {})
  .filter(([name, s]) => NAME.test(name) && typeof s?.digest === 'string' && typeof s.description === 'string'));

// The skills in a root: each folder's name, description and whether it is on (and changed since it was switched on,
// which costs a walk, so only for the ones on). A folder that does not read as a skill shows with its error.
export async function listIn(root, on) {
  const out = [];
  for (const name of (await readdir(root).catch(() => [])).sort()) {
    if (name.startsWith('.p9-') || !NAME.test(name)) continue;
    const folder = path.join(root, name);
    if (!(await lstat(folder).catch(() => null))?.isDirectory()) continue;
    const read = await card(folder, name);
    const kept = Object.hasOwn(on, name) ? on[name] : null;
    const changed = kept ? (await walk(folder)).digest !== kept.digest : false;
    out.push({ name, description: read.error ? '' : read.description, on: Boolean(kept), ...(changed && { changed: true }), ...(read.error && { problem: read.reason ?? read.error }) });
  }
  return out;
}
