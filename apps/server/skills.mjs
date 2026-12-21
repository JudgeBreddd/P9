// Skills (SECURITY.md § Skills): a skill is a folder holding SKILL.md (a name, a one-line description, then
// instructions) and the files it needs, the shape the agents' own skills have. P9 keeps copies in its own folders
// (a project's skills/, and skills/ beside projects/ for all chats), never runs anything in them, and hands one to an
// agent only through read_skill. Which are switched on, and each one's digest at that moment, is kept in the project's
// record (or P9's prefs for all chats), never in the skill's folder: a skill changed on disk since stops being handed out.
import { cp, lstat, mkdir, open, opendir, readdir, readFile, realpath, rename, rm } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import path from 'node:path';
import { isGuarded, lockedName } from '../../packages/files/index.mjs';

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
export async function walk(folder, { hash = true, cache = null } = {}) {
  const top = await lstat(folder).catch(() => null);
  if (!top?.isDirectory()) return { error: 'skill-not-found' };
  // One folder at a time, stopping at the 501st entry or the first locked name, so a large folder named by mistake (a
  // repository, a home folder) is refused without listing all of it.
  const files = [], queue = [folder];
  let total = 0, count = 0;
  const rel = (full) => path.relative(folder, full).split(path.sep).join('/') || '.';
  while (queue.length) {
    const dir = queue.shift();
    let handle;
    try { handle = await opendir(dir); }
    catch (error) { return error.code === 'EACCES' || error.code === 'EPERM' ? { error: 'skill-refused', reason: `${rel(dir)}: P9 may not read it` } : { error: 'skill-not-found' }; }
    for await (const entry of handle) {
      if (++count > MAX_ENTRIES) return { error: 'skill-too-large', reason: 'more than 500 files and folders' };
      const full = path.join(dir, entry.name), name = rel(full);
      if (/^\.p9-/i.test(entry.name) || lockedName(entry.name)) return { error: 'skill-refused', reason: `${name}: a locked name (secrets, .env, .git, _private) is not copied into a skill` };
      if (entry.isDirectory()) { queue.push(full); continue; }
      if (!entry.isFile()) return { error: 'skill-refused', reason: `${name}: links and special files are not taken` };
      const info = await lstat(full);
      total += info.size;
      if (total > MAX_SKILL) return { error: 'skill-too-large', reason: 'over 20 MB' };
      files.push({ path: name, size: info.size, stamp: info.size + ':' + info.ctimeMs + ':' + info.ino });
    }
  }
  const main = files.find((f) => f.path === 'SKILL.md');
  if (!main) return { error: 'skill-refused', reason: 'no SKILL.md at the top of the folder' };
  if (main.size > MAX_SKILL_MD) return { error: 'skill-too-large', reason: 'SKILL.md is over 256 KB' };
  files.sort((a, b) => (a.path < b.path ? -1 : 1));
  const listed = files.map(({ stamp, ...f }) => f);
  if (!hash) return { files: listed };
  // cache (the list view only; read_skill and switching on always read the bytes): a file's sum kept by its size, ctime
  // and inode, which any write changes.
  const digest = createHash('sha256');
  const sums = {};
  for (const f of files) {
    const full = path.join(folder, f.path), hit = cache?.get(full);
    sums[f.path] = hit?.stamp === f.stamp ? hit.sum : createHash('sha256').update(await readFile(full)).digest('hex');
    cache?.set(full, { stamp: f.stamp, sum: sums[f.path] });
    digest.update(f.path + '\0' + sums[f.path] + '\n');
  }
  return { files: listed, sums, digest: digest.digest('hex') };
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
  // File protection's locked names and P9's own folders hold for the source too, not only for the files under it,
  // so add_skill cannot show what is in _private, .git, secrets or P9's state in its ask.
  const real = await realpath(source).catch(() => source);
  if (isGuarded(real) || real.split(path.sep).some((part) => lockedName(part))) return { error: 'skill-refused', reason: 'it is in a folder File protection locks (_private, .git, secrets, .env, .p9-) or in P9\'s own folders' };
  if (info.isDirectory()) { const sized = await walk(source, { hash: false }); if (sized.error) return sized; }
  else if (info.size > MAX_SKILL_MD) return { error: 'skill-too-large', reason: 'SKILL.md is over 256 KB' };
  await mkdir(root, { recursive: true, mode: 0o700 });
  if (!(await lstat(root)).isDirectory()) throw new Error('unsafe-path');
  // A copy left by a P9 stopped while the user was being asked (add_skill's finally never ran) goes after a day.
  for (const name of await readdir(root).catch(() => [])) {
    const info = name.startsWith('.p9-new-') ? await lstat(path.join(root, name)).catch(() => null) : null;
    if (info?.isDirectory() && Date.now() - info.mtimeMs > 86_400_000) await drop(path.join(root, name));
  }
  const temp = path.join(root, '.p9-new-' + randomUUID());
  try {
    if (info.isDirectory()) await cp(source, temp, { recursive: true, errorOnExist: true, force: false, verbatimSymlinks: true });
    else { await mkdir(temp, { mode: 0o700 }); await cp(source, path.join(temp, 'SKILL.md'), { errorOnExist: true, force: false }); }
    const checked = await walk(temp);
    const read = checked.error ? checked : await card(temp, info.isDirectory() ? path.basename(source) : null);
    if (read.error) { await drop(temp); return read; }
    return { temp, ...read, files: checked.files, sums: checked.sums, digest: checked.digest };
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
const SUMS = new Map(); // ponytail: one entry per file of a skill ever listed on; P9's restart clears it
export async function listIn(root, on) {
  const out = [];
  for (const name of (await readdir(root).catch(() => [])).sort()) {
    if (name.startsWith('.p9-') || !NAME.test(name)) continue;
    const folder = path.join(root, name);
    if (!(await lstat(folder).catch(() => null))?.isDirectory()) continue;
    const read = await card(folder, name);
    const kept = Object.hasOwn(on, name) ? on[name] : null;
    const changed = kept ? (await walk(folder, { cache: SUMS })).digest !== kept.digest : false;
    out.push({ name, description: read.error ? '' : read.description, on: Boolean(kept), ...(changed && { changed: true }), ...(read.error && { problem: read.reason ?? read.error }) });
  }
  return out;
}
