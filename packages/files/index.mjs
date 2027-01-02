import { constants, realpathSync } from 'node:fs';
import { open, realpath, unlink, rename, link, readdir, lstat, mkdir, copyFile } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import path from 'node:path';
import os from 'node:os';
import { MAX_BYTES } from '../protocol/index.mjs';
export { openTrash, intoTrash, trashFor, topdirOf } from './trash.mjs';

// Windows has no /proc/self/fd or O_NOFOLLOW; win32.mjs gives the same walk on NT handles. Linux never loads it.
// Loading node:ffi warns "FFI is an experimental feature" on every daemon start (W4); only that warning is dropped.
const win = process.platform === 'win32' ? await quietFfi(() => import('./win32.mjs')) : null;
// A Mac has O_NOFOLLOW but no /proc/self/fd; darwin.mjs opens each name inside its folder's handle instead.
const mac = process.platform === 'darwin' ? await quietFfi(() => import('./darwin.mjs')) : null;
const io = mac?.calls ?? { open: (...args) => open(...args), lstat: (...args) => lstat(...args), mkdir: (...args) => mkdir(...args),
  link: (...args) => link(...args), unlink: (...args) => unlink(...args), rename: (...args) => rename(...args) };
// A name inside an open folder (what io's calls take), an open handle's real path now, and an open folder's names.
const at = mac?.at ?? ((folder, name) => `/proc/self/fd/${folder.fd}/${name}`);
const where = mac?.where ?? ((handle) => realpath(`/proc/self/fd/${handle.fd}`));
const list = mac?.list ?? ((folder) => readdir(`/proc/self/fd/${folder.fd}`));

export async function quietFfi(load) {
  const emitWarning = process.emitWarning;
  process.emitWarning = function (warning, ...rest) {
    if (!/^FFI is an experimental feature/.test(warning?.message ?? warning)) return emitWarning.call(this, warning, ...rest);
  };
  try { return await load(); } finally { process.emitWarning = emitWarning; }
}

export const hash = (content) => createHash('sha256').update(content).digest('hex');

// names: the root's (namesOf), when a caller asks for many paths.
function partsFor(relative, root, isLocked = locked, privateRoot = false, names) {
  if (typeof relative !== 'string' || !relative || !relative.isWellFormed() || relative.length > 4096
      || path.isAbsolute(relative) || /[\\\x00-\x1f:]/.test(relative)) throw new Error('unsafe-path');
  const parts = relative.split('/');
  if (parts.some((part) => !part || Buffer.byteLength(part) > 255 || part === '.' || part === '..')) throw new Error('locked-path');
  // The name File protection locks goes with the refusal (error.locked), so the person is told which one and why.
  const lockedPart = parts.find((part, index) => isLocked(part, parts.slice(0, index)));
  if (lockedPart !== undefined) throw Object.assign(new Error('locked-path'), { locked: lockedPart });
  if (root !== undefined) notPrivate(root, parts, privateRoot, names);
  return parts;
}
// v0.1.6 U5 (threat model rows 34 and 41): P9's own state, recovery and ownership folders. Unrestricted mode lets a root hold
// them (home, a drive root), so no read, listing, save, new file or rename reaches inside one, whatever the root. The daemon
// adds its own at start; the walks refuse links, so the joined path is where the file really is.
const guarded = new Set();
// Review 3 L3: each folder as given and as its real path (a symlinked ~/.config), the real path taken through the nearest
// folder that exists, so one made later is guarded too. Native, as fs.promises.realpath is: on Windows the JS realpathSync
// keeps an 8.3 short name (C:\Users\RUNNER~1) that a root's real path spells out, and the guard missed (Installers run 41586323003).
const realOf = (full) => { try { return realpathSync.native(full); } catch { const up = path.dirname(full); return up === full ? full : path.join(realOf(up), path.basename(full)); } };
export const guardFolders = (...folders) => { for (const folder of folders) if (folder) { guarded.add(path.resolve(folder)); guarded.add(realOf(path.resolve(folder))); } };
// Review 2 M1: the desktop app's data folder (P9's own ssh key, row 79, and its settings), packaged and from a source checkout,
// where Electron names it after the app. Only the ssh folder of the checkout's generic Electron folder, which other apps share.
export const desktopFolders = ({ platform = process.platform, home = os.homedir(), env = process.env } = {}) => {
  const base = platform === 'win32' ? env.APPDATA || path.join(home, 'AppData', 'Roaming')
    : platform === 'darwin' ? path.join(home, 'Library', 'Application Support') : env.XDG_CONFIG_HOME || path.join(home, '.config');
  // Review 3 L3: a daemon started with another XDG_CONFIG_HOME (or none) than the desktop's guards both. A source run's
  // desktop (electron start.cjs) keeps its files in the shared Electron folder: P9's own files there, not other apps'.
  const bases = [...new Set([base, ...(platform === 'win32' || platform === 'darwin' ? [] : [path.join(home, '.config')])])];
  // The packaged app's folder is p9 (Electron names it after package.json's name; productName sits only under build). It is
  // also the daemon's Mission settings folder (settings.json, mission-space.json, spaces/), so there, as in the shared
  // Electron folder, only the desktop's own names are guarded.
  const own = ['ssh', 'pets', 'xfer', 'p9-server.json', 'p9-trust.json', 'p9-settings.json', 'p9-pets.json', 'p9-ping.json',
    'p9-update.log', 'p9-freeze.log', 'p9-version.txt', 'update-state.json', 'update-channel.json', 'update-pending.json', 'opened',
    'Network', 'Local Storage', 'Session Storage'];
  return bases.flatMap((at) => [path.join(at, 'P9 Event Horizon'), ...['p9', 'Electron'].flatMap((app) => own.map((name) => path.join(at, app, name)))]);
};
const within = (parent, child) => { const relative = path.relative(parent, child); return !relative || (relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative)); };
// A path's names: itself, and on Windows, for a network path that leads to this same computer, its local path. Every rule
// about a closed folder asks all of them, so a share of this computer opens nothing its local path does not.
// Throws when the network path cannot be looked at. The last answer is kept for the running step only, as one action asks a few times.
// Only for a path that may be looked at: a look contacts the other computer.
let lastNames = null;
export const namesOf = (full) => {
  if (!win || !full.startsWith('\\\\')) return [full];
  if (lastNames?.full !== full) {
    lastNames = { full };
    queueMicrotask(() => { lastNames = null; });
    try { const here = win.localName(full, () => [...guarded, ...credentialPaths()]); lastNames.names = here ? [full, here] : [full]; }
    catch (error) { lastNames.error = error; }
  }
  if (lastNames.error) throw lastNames.error;
  return lastNames.names;
};
// Review 3 L8: for the U4 folder picker, which lists folders by absolute path outside packages/files' reads.
// A whole folder, name in root, that holds the workspace or is inside it (a folder move from a root above it, Unrestricted mode).
// Only the root is looked at: the name is not checked yet, and may say another computer.
export const holdsWorkspace = (root, name, ...workspaces) => {
  const names = namesOf(path.resolve(root)).map((at) => path.resolve(at, name));
  return workspaces.some((w) => w && [path.resolve(w), realOf(path.resolve(w))].some((each) => names.some((full) => within(full, each) || within(each, full))));
};
// A Mac's disk has a second name, /System/Volumes/Data: a folder in it is the same one without that start.
const diskName = (full, platform) => platform === 'darwin' ? full.replace(/^\/System\/Volumes\/Data(?=\/)/i, '') : full;
// names: the path's names when the caller has them; one that cannot be looked at counts as guarded.
export const isGuarded = (full, platform = process.platform, names) => {
  try { names ??= namesOf(full); } catch { return true; }
  return [...guarded].some((folder) => names.some((name) => within(diskName(folder, platform), diskName(name, platform))));
};
// A folder that is, holds or is inside one of P9's own folders or the usual places for sign-ins and keys. One that cannot be looked at counts.
export const touchesPrivate = (full) => {
  let names;
  try { names = namesOf(full); } catch { return true; }
  const at = (folder) => diskName(folder, process.platform);
  return [...guarded, ...credentialPaths()].some((folder) => names.some((name) => within(at(folder), at(name)) || within(at(name), at(folder))));
};
function notPrivate(root, parts, privateRoot = false, names = namesOf(path.resolve(root))) {
  for (const at of names) for (const folder of guarded)
    if (within(folder, path.join(at, ...parts)) && !(privateRoot && within(folder, at))) throw new Error('private-folder');
}
// File protection (threat model row 4): on unless the desktop turned it off (server.mjs keeps the choice in the ledger).
let protect = true;
export const setProtection = (on) => { protect = on !== false; }; // anything but false keeps it on
export const protection = () => protect;
const locked = (name) => protect && (/^(?:_private|\.git|secrets)$/i.test(name) || /^\.env/i.test(name) || /^\.p9-/i.test(name));
export const lockedName = (name) => locked(name);
// A locked name anywhere on a real path.
export const lockedOn = (full, names = namesOf(full)) => names.some((name) => name.split(path.sep).some((part) => part && locked(part)));
// #579 r2 (O299): the writer's own path rules (partsFor), for a caller choosing a path before it writes one.
export const pathAllowed = (relative) => { try { partsFor(relative); return true; } catch { return false; } };
// P11 (no restriction on access to a person's own machine or files): Mission's own reads of the folders the
// person's space names ({ space: true }) see _private too. Keys (.env, secrets, .git) stay hidden, and writes keep the lock.
const spaceLocked = (name) => locked(name) && !/^_private$/i.test(name);
// A folder the person opened outside the workspace (Dev Focus's or the phone's, { opened: true }): their own files, so File
// protection locks no name there but P9's own temporary .p9- names. P9's own folders stay refused
// (notPrivate), links are still not followed.
const unlocked = (name) => protect && /^\.p9-/i.test(name);
// Wide roots can reach credentials even when ordinary File protection is off.
export const credentialPaths = () => {
  const home = os.homedir();
  const config = process.env.XDG_CONFIG_HOME || path.join(home, '.config');
  const data = process.env.XDG_DATA_HOME || path.join(home, '.local', 'share');
  const local = process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
  const roaming = process.env.APPDATA || path.join(home, 'AppData', 'Roaming');
  const appSupport = path.join(home, 'Library', 'Application Support');
  return [
    ...['.ssh', '.gnupg', '.aws', '.mozilla', '.netrc', '.git-credentials', '.claude/.credentials.json', '.codex/auth.json',
      '.local/share/keyrings', '.local/share/kwalletd', '.librewolf', '.thunderbird', 'snap/chromium', 'snap/firefox', 'Library/Keychains', 'Library/Safari'].map((name) => path.join(home, name)),
    path.join(data, 'kwalletd'), path.join(data, 'keyrings'),
    ...['org.mozilla.firefox', 'org.chromium.Chromium', 'com.google.Chrome', 'com.brave.Browser', 'com.microsoft.Edge',
      'com.vivaldi.Vivaldi', 'com.opera.Opera', 'io.gitlab.librewolf-community', 'org.mozilla.Thunderbird']
      .map((app) => path.join(home, '.var', 'app', app)),
    ...[config, path.join(home, '.config')].flatMap((dir) => ['google-chrome', 'chromium', 'microsoft-edge', 'BraveSoftware', 'opera', 'vivaldi', '1Password', 'Bitwarden'].map((name) => path.join(dir, name))),
    ...['Google/Chrome', 'Chromium', 'Microsoft/Edge', 'BraveSoftware', 'Vivaldi', 'Microsoft/Credentials', 'Microsoft/Vault'].map((name) => path.join(local, name)),
    ...['Mozilla/Firefox', 'Opera Software', 'Microsoft/Credentials', 'Microsoft/Protect', '1Password', 'Bitwarden'].map((name) => path.join(roaming, name)),
    ...['Google/Chrome', 'Chromium', 'Microsoft Edge', 'BraveSoftware', 'Vivaldi', 'Firefox', '1Password', 'Bitwarden'].map((name) => path.join(appSupport, name)),
    ...(process.env.CODEX_HOME ? [path.join(process.env.CODEX_HOME, 'auth.json')] : []),
    ...(process.env.CLAUDE_CONFIG_DIR ? [path.join(process.env.CLAUDE_CONFIG_DIR, '.credentials.json')] : []),
  ].flatMap((name) => [path.resolve(name), realOf(path.resolve(name))]);
};
const lockOf = (root, relative, { opened = false, space = false, workspace, wide = false, folder = false, credentials = wide ? credentialPaths() : [] } = {}) => {
  const roots = namesOf(path.resolve(root));
  const inWorkspace = workspace && typeof relative === 'string' && roots.some((at) => within(workspace, path.resolve(at, relative)));
  const names = opened && !inWorkspace ? unlocked : space && !(wide && inWorkspace) ? spaceLocked : locked;
  if (!wide) return names;
  return (name, parents = []) => {
    const moved = folder && path.join(root, ...parents, name) === path.resolve(root, relative);
    return names(name) || roots.some((at) => { const target = path.join(at, ...parents, name); return credentials.some((secret) => within(secret, target) || (moved && within(target, secret))); });
  };
};

// Folders P9 never crawls (walking them must never run P9 out of memory): the file tree, Dev
// Focus's tree, search and watcher, and a tunnel send of a folder that is not a git repo.
export const HEAVY = Object.freeze(['node_modules', '.venv', 'venv', '__pycache__', '.cache', 'dist', 'build', '.astro']);
// K14: the one list a workspace walk leaves out (Mission's plans list, the setup wizard's "Use what's here"): HEAVY plus
// archive, private, intake, template and skill trees. Dot folders are skipped by each walk as well.
export const WALK_SKIP = Object.freeze([...HEAVY, '_archive', '_private', '_intake', '_templates', 'templates', 'recommended-delete', 'agent_skills']);

const FOLDER = constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW;
// The folders from root down, each opened inside the one before and none through a link; the last is returned. handles gets
// every one, for the caller to close. create: a missing folder is made on the way.
async function walk(root, parts, handles, create = false) {
  let parent = await open(root, FOLDER);
  handles.push(parent);
  if (await where(parent) !== root) throw new Error('path-changed');
  for (const [i, part] of parts.entries()) {
    const next = at(parent, part);
    if (create) await io.mkdir(next, 0o755).catch((error) => { if (error.code !== 'EEXIST') throw error; });
    parent = await io.open(next, FOLDER);
    handles.push(parent);
    // A Mac's disk opens "Docs" for "docs": only the folder's own spelling passes, so P9's folders and the locked names
    // are not reached under another one.
    if (mac && await where(parent) !== path.join(root, ...parts.slice(0, i + 1))) throw new Error('path-changed');
  }
  return parent;
}

// Walk with O_NOFOLLOW directory handles; subsequent access stays on these inodes.
// folder: the last part is a folder, opened and checked the same way (moveFile's folder move).
async function resolveSafe(root, relative, maxBytes = MAX_BYTES, isLocked = locked, privateRoot = false, folder = false) {
  const parts = partsFor(relative, root, isLocked, privateRoot);
  if (win) return win.resolveSafe(root, parts, maxBytes);
  const handles = [];
  try {
    const parent = await walk(root, parts.slice(0, -1), handles), anchored = at(parent, parts.at(-1));
    const file = await io.open(anchored, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK | (folder ? constants.O_DIRECTORY : 0));
    handles.push(file);
    const stat = await file.stat();
    if (folder ? !stat.isDirectory() : !stat.isFile() || stat.nlink !== 1 || stat.size > maxBytes) throw new Error('unsafe-file');
    if (await (mac ? where(file) : realpath(anchored)) !== path.join(root, ...parts)) throw new Error('path-changed');
    return { file, parent, stat, anchored, close: () => Promise.all(handles.map((handle) => handle.close())) };
  } catch (error) {
    await Promise.all(handles.map((handle) => handle.close()));
    throw error;
  }
}

// A workspace file of any size, opened like readFile (no links, locked names refused): a tunnel send reads it in pieces.
export const openSafe = (root, relative, options) => resolveSafe(root, relative, Infinity, lockOf(root, relative, options));
export function pathFilter(root, options) {
  const lock = lockOf(root, '', options), names = namesOf(path.resolve(root));
  return (relative) => { try { partsFor(relative, root, lock, false, names); return true; } catch { return false; } };
}

function textFrom(buffer) {
  if (buffer.length > MAX_BYTES || buffer.includes(0)) throw new Error('binary-or-oversize');
  try { return new TextDecoder('utf-8', { fatal: true }).decode(buffer); }
  catch { throw new Error('binary-or-oversize'); }
}

async function contents(file) {
  const buffer = Buffer.alloc(MAX_BYTES + 1);
  let length = 0;
  while (length < buffer.length) {
    const { bytesRead } = await file.read(buffer, length, buffer.length - length, length);
    if (!bytesRead) break;
    length += bytesRead;
  }
  const value = buffer.subarray(0, length);
  textFrom(value);
  return value;
}

// The type from a file's first bytes, never its name: PNG, JPEG, GIF or WebP, else null (threat model row 27; chat.mjs uses it too).
export const imageType = (bytes) => {
  const head = bytes.toString('latin1', 0, 12);
  return head.startsWith('\x89PNG\r\n\x1a\n') ? 'image/png' : head.startsWith('\xff\xd8\xff') ? 'image/jpeg'
    : /^GIF8[79]a/.test(head) ? 'image/gif' : head.startsWith('RIFF') && head.endsWith('WEBP') ? 'image/webp' : null;
};

// A workspace image for the Chat Focus file window (rows 23/26/27 adds): readFile's walk (no links, locked names refused, a
// regular file opened non-blocking), then row 27's checks: 12 bytes to 6 MiB, and the type from the bytes. Read-only.
export const MAX_IMAGE = 6 * 1024 * 1024;
export async function readImage(root, relative, { privateRoot = false, opened = false, workspace, wide = false } = {}) {
  const safe = await resolveSafe(root, relative, MAX_IMAGE, lockOf(root, relative, { opened, workspace, wide }), privateRoot);
  try {
    const bytes = Buffer.alloc(safe.stat.size);
    let length = 0;
    while (length < bytes.length) {
      const { bytesRead } = await safe.file.read(bytes, length, bytes.length - length, length);
      if (!bytesRead) break;
      length += bytesRead;
    }
    // An .svg is shown only as a picture (an img tag runs none of its scripts and fetches nothing), so its bytes need be
    // text with an svg tag, not a known image header.
    const mimeType = length === bytes.length && length >= 12 && (imageType(bytes)
      || /\.svg$/i.test(relative) && !bytes.includes(0) && /<svg[\s>]/i.test(bytes.toString('utf8', 0, 4096)) && 'image/svg+xml');
    if (!mimeType) throw new Error('not-an-image');
    return { mimeType, data: bytes.toString('base64') };
  } finally { await safe.close(); }
}

export async function readFile(root, relative, { space = false, privateRoot = false, opened = false, workspace, wide = false } = {}) {
  const safe = await resolveSafe(root, relative, MAX_BYTES, lockOf(root, relative, { opened, space, workspace, wide }), privateRoot);
  try {
    const buffer = await contents(safe.file);
    return { content: textFrom(buffer), hash: hash(buffer) };
  } finally { await safe.close(); }
}

// Regular files and subdirectories directly inside one workspace directory ('' is the root), walked like resolveSafe
// (no symlinks; locked names refused in the path and left out of the listing).
export async function listDirectory(root, relative, { space = false, privateRoot = false, opened = false, workspace, wide = false, credentials = wide ? credentialPaths() : [] } = {}) {
  const isLocked = lockOf(root, relative, { opened, space, workspace, wide, credentials });
  const parts = relative === '' ? [] : partsFor(relative, root, isLocked, privateRoot);
  if (credentials.length && namesOf(path.resolve(root)).some((at) => credentials.some((secret) => within(secret, at)))) throw new Error('locked-path');
  notPrivate(root, parts, privateRoot);
  if (win) return win.listDirectory(root, parts, (name) => isLocked(name, parts));
  const handles = [];
  try {
    const parent = await walk(root, parts, handles);
    // 64 lstat calls at a time, not one by one (finding 17); the sort below gives the same order.
    const entries = [], names = (await list(parent)).filter((name) => !isLocked(name, parts));
    for (let i = 0; i < names.length; i += 64) {
      const stats = await Promise.all(names.slice(i, i + 64).map((name) => io.lstat(at(parent, name)).then((stat) => [name, stat], () => [name, null])));
      for (const [name, stat] of stats) {
        if (stat?.isFile()) entries.push({ name, mtimeMs: stat.mtimeMs });
        else if (stat?.isDirectory()) entries.push({ name, mtimeMs: stat.mtimeMs, dir: true });
      }
    }
    return entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  } finally { await Promise.all(handles.map((handle) => handle.close())); }
}

async function preserveDraft(root, recovery, record) {
  const directory = win ? win.openRecovery(recovery)
    : await open(recovery, FOLDER);
  const name = `.p9-conflict-${randomUUID()}`;
  const target = win ? name : at(directory, name);
  async function update(fields) {
    const next = { ...record, ...fields };
    let temporary, copy;
    try {
      if (win) ({ name: temporary, file: copy } = win.createExclusive(directory, '.p9-record-'));
      else {
        temporary = at(directory, `.p9-record-${randomUUID()}`);
        copy = await io.open(temporary,
          constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
      }
      try { await copy.writeFile(JSON.stringify(next)); await copy.sync(); }
      finally { await copy.close(); }
      await (win ? win.renameAt(directory, temporary, target) : io.rename(temporary, target));
      temporary = undefined; // the name is vacant now; deleting it could remove someone else's file
      await directory.sync();
      record = next;
    } finally { if (temporary) await (win ? win.unlinkAt(directory, temporary) : io.unlink(temporary)).catch(() => {}); }
  }
  try {
    const stat = await directory.stat();
    const actual = win ? win.canonical(directory) : await where(directory);
    // v0.1.6 U1/U5: a root may hold the recovery folder (Unrestricted mode's home or drive root); the save may not land in it.
    // ponytail: no uid or mode bits on Windows; main.mjs leaves the private directories' ACLs to the installer there.
    // The daemon passes the recovery folder's realpath from startup; a parent swapped for a link since then lands elsewhere.
    if ((!win && (stat.uid !== process.getuid() || (stat.mode & 0o777) !== 0o700)) || actual !== path.resolve(recovery)
        || within(actual, path.join(path.resolve(root), record.path))) {
      throw new Error('unsafe-recovery-directory');
    }
    await update({});
    return { name, update, remove: () => (win ? win.unlinkAt(directory, name) : io.unlink(target)), close: () => directory.close() };
  } catch (error) {
    await directory.close();
    throw error;
  }
}

// A new file only (Mission's New idea): the name must not exist (O_EXCL / FILE_CREATE), so it never replaces anything,
// and the parent walk is the same no-symlink walk as resolveSafe. A failed write removes the half-written file.
// A Buffer is written as it is (Mission's Quick note files: the caller checked its name and size).
export async function createFile(root, relative, content, { privateRoot = false, opened = false, workspace, wide = false } = {}) {
  if (!Buffer.isBuffer(content)) {
    if (typeof content !== 'string' || !content.isWellFormed()) throw new Error('invalid-save');
    textFrom(Buffer.from(content));
  }
  const parts = partsFor(relative, root, lockOf(root, relative, { opened, workspace, wide }), privateRoot), canonicalRoot = path.resolve(root);
  if (win) {
    // Windows deletes through the handle it created, so the cleanup can only remove its own file.
    const created = await win.createNamed(canonicalRoot, parts);
    try {
      try { await created.file.writeFile(content); await created.file.sync(); }
      catch (error) {
        await created.file.close().catch(() => {});
        await win.unlinkAt(created.parent, parts.at(-1)).catch(() => {});
        throw error;
      }
      await created.file.close();
      await created.parent.sync();
      return { kind: 'created', hash: hash(content) };
    } finally { await created.close(); }
  }
  // Linux and macOS have no delete-by-handle: write a .p9-new- temp, then link() it to the name, which fails with EEXIST rather
  // than replacing. A failed write deletes only the temp, never a name someone else may have filled meanwhile.
  const handles = [];
  let temporary;
  try {
    const parent = await walk(canonicalRoot, parts.slice(0, -1), handles);
    temporary = at(parent, `.p9-new-${randomUUID()}`);
    const file = await io.open(temporary, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o644);
    try { await file.writeFile(content); await file.sync(); }
    finally { await file.close(); }
    await io.link(temporary, at(parent, parts.at(-1)));
    await io.unlink(temporary);
    temporary = undefined;
    await parent.sync();
    return { kind: 'created', hash: hash(content) };
  } finally {
    if (temporary) await io.unlink(temporary).catch(() => {});
    await Promise.all(handles.map((handle) => handle.close()));
  }
}

// A new folder only (the setup wizard's starter files, threat model row 17): the same no-symlink walk as createFile,
// then mkdir (Linux) or FILE_CREATE (Windows), so an existing name fails with EEXIST and is never replaced or followed.
export async function createDirectory(root, relative, { privateRoot = false, opened = false, workspace, wide = false } = {}) {
  const parts = partsFor(relative, root, lockOf(root, relative, { opened, workspace, wide }), privateRoot), canonicalRoot = path.resolve(root);
  if (win) return win.createDirectory(canonicalRoot, parts);
  const handles = [];
  try {
    const parent = await walk(canonicalRoot, parts.slice(0, -1), handles);
    await io.mkdir(at(parent, parts.at(-1)), 0o755);
    await parent.sync();
  } finally { await Promise.all(handles.map((handle) => handle.close())); }
}

// A new name for a file in the same folder (Mission notes, threat model row 34), never over a name that exists: Linux
// link()s the new name (EEXIST if taken) then unlinks the old one; Windows renames without REPLACE_IF_EXISTS.
export async function renameFile(root, relative, name) {
  const parts = partsFor(relative, root);
  if (partsFor(name).length !== 1) throw new Error('unsafe-path');
  notPrivate(root, [...parts.slice(0, -1), name]);
  if (win) return win.renameNamed(root, parts, name);
  const safe = await resolveSafe(root, relative);
  try {
    const target = at(safe.parent, name);
    // ponytail: a same-user process can swap the old name between these checks and the link or unlink, as it can race
    // guardedSave's final check; no rename-by-handle syscall exists. Each step checks the inode it opened.
    if ((await io.lstat(safe.anchored)).ino !== safe.stat.ino) throw new Error('path-changed');
    await io.link(safe.anchored, target);
    if ((await io.lstat(target)).ino !== safe.stat.ino) throw new Error('path-changed');
    await io.unlink(safe.anchored);
    await safe.parent.sync();
  } finally { await safe.close(); }
}

// Linux's renameat2 with RENAME_NOREPLACE (a Mac's renameatx_np with RENAME_EXCL): one atomic move between two open folders that fails with EEXIST
// rather than replace a name. Loaded on first use through node:ffi, as win32.mjs loads its calls (glibc's libc.so.6).
let libc;
async function renameNoReplace(fromFolder, from, toFolder, to) {
  if (mac) return mac.renameNoReplace(fromFolder, from, toFolder, to);
  libc ??= await quietFfi(async () => process.getBuiltinModule('node:ffi').dlopen('libc.so.6', {
    renameat2: { return: 'int32', arguments: ['int32', 'buffer', 'int32', 'buffer', 'uint32'] },
    __errno_location: { return: 'pointer', arguments: [] },
  }).functions);
  const name = (text) => Buffer.from(text + '\0');
  if (libc.renameat2(fromFolder.fd, name(from), toFolder.fd, name(to), 1 /* RENAME_NOREPLACE */) === 0) return;
  const errno = process.getBuiltinModule('node:ffi').getInt32(libc.__errno_location());
  const code = Object.keys(os.constants.errno).find((key) => os.constants.errno[key] === errno) ?? 'EIO';
  throw Object.assign(new Error('renameat2: ' + code), { code, errno });
}

// Tests only: code run inside moveFile's two Linux windows (beforeMove, beforeUndo). Not part of moveFile's signature.
export const moveRace = {};
// A name for a file sent back beside one that took its name: "<stem> (moved back xxxxxxxx)<ext>", cut by whole characters
// so it stays within the 255 bytes a Linux name may have (a long extension is dropped rather than cut).
export function movedBackName(name) {
  const ext = Buffer.byteLength(path.extname(name)) <= 32 ? path.extname(name) : '', tail = ` (moved back ${randomUUID().slice(0, 8)})${ext}`;
  const stem = [...name.slice(0, name.length - ext.length)];
  while (stem.length && Buffer.byteLength(stem.join('') + tail) > 255) stem.pop();
  return stem.join('') + tail;
}

// A file moved into another folder of the same root (Mission folder archive), never over a name that exists. Linux: one
// renameat2(RENAME_NOREPLACE) between the two opened folders, checked before and after to still be their paths in the
// root and to have moved the file checked, so a file swapped in at the old name is moved, never deleted, and a crash
// leaves one name. Windows renames into that folder's handle. A move undone under a fresh name throws path-changed with
// movedBack (that name).
// folder: a whole folder moves, only in a folder the person opened (opened: File protection locks no name inside it), and
// never one holding P9's own folders. recovery: a delete; the file or folder moves into that folder (P9's recovery folder,
// or the system trash's files) under the name to, so it can be brought back. One on another drive fails with EXDEV and
// nothing moves.
export async function moveFile(root, relative, to, { privateRoot = false, opened = false, workspace, wide = false, folder = false, recovery = null } = {}) {
  if (folder && (!opened || (workspace && [relative, ...(!recovery ? [to] : [])].some((name) => holdsWorkspace(root, name, workspace))))) throw new Error('folder-in-workspace');
  const lock = lockOf(root, relative, { opened, workspace, wide, folder }), parts = partsFor(relative, root, lock, privateRoot), canonicalRoot = path.resolve(root);
  if (recovery && (!/^[^\\/\0]{1,255}$/.test(to) || to === '.' || to === '..')) throw new Error('bad-input: recovery name');
  const toParts = recovery ? [to] : partsFor(to, root, lockOf(root, to, { opened, workspace, wide, folder }), privateRoot);
  if (folder) for (const at of namesOf(canonicalRoot)) for (const own of guarded) if (within(path.join(at, ...parts), own)) throw new Error('private-folder');
  // A folder moved into itself is refused here, the same on every system: Windows says EPERM for it, like a file held open.
  if (folder && !recovery && toParts.length > parts.length && parts.every((part, i) => win ? part.toLowerCase() === toParts[i].toLowerCase() : part === toParts[i])) throw Object.assign(new Error('into-itself'), { code: 'EINVAL' });
  // The folder moves into: one in the root, or the recovery folder (the daemon gives its real path).
  const into = recovery ? path.resolve(recovery) : path.join(canonicalRoot, ...toParts.slice(0, -1));
  if (win) return win.renameNamed(canonicalRoot, parts, toParts.at(-1), recovery ? null : toParts.slice(0, -1), { folder, recovery: recovery && into });
  // A move reads no bytes, so any size moves (Windows' renameNamed has no limit either); the link and nlink checks stay.
  const safe = await resolveSafe(root, relative, Infinity, lock, privateRoot, folder), handles = [];
  try {
    const parent = await walk(recovery ? into : canonicalRoot, toParts.slice(0, -1), handles);
    // Both opened folders are still where the walk says, inside the root (a folder moved away after it was opened is refused).
    const inPlace = async () => await where(safe.parent) === path.join(canonicalRoot, ...parts.slice(0, -1))
      && await where(parent) === into;
    if (!await inPlace()) throw new Error('path-changed');
    if ((await io.lstat(safe.anchored)).ino !== safe.stat.ino) throw new Error('path-changed');
    await moveRace.beforeMove?.();
    const name = parts.at(-1), dest = toParts.at(-1);
    await renameNoReplace(safe.parent, name, parent, dest);
    // Linux cannot hold a folder in place as Windows' handles do, so the move is checked after it: a file swapped in at the
    // old name, or a folder moved meanwhile (the file landing outside the root), sends it back and refuses the move. Any
    // error from here on (a folder deleted, a name taken) still tries the undo and always ends in path-changed.
    let moved = false, back;
    try { moved = (await io.lstat(at(parent, dest))).ino === safe.stat.ino && await inPlace(); } catch {}
    if (!moved) {
      try {
        await moveRace.beforeUndo?.();
        // ponytail: a name taken again before the second rename leaves the file under its own name in the archive folder;
        // only a process racing on purpose can do that twice.
        await renameNoReplace(parent, dest, safe.parent, name).catch((error) => {
          if (error.code !== 'EEXIST') throw error;
          // The old name was taken meanwhile: back beside it under a fresh name, never left in the archive folder.
          back = movedBackName(name);
          return renameNoReplace(parent, dest, safe.parent, back);
        });
      } catch { back = false; }
      // back === false: the undo itself failed, so the file may still be at the destination.
      throw Object.assign(new Error('path-changed'), back ? { movedBack: back } : back === false ? { undoFailed: true } : {});
    }
    await parent.sync();
    await safe.parent.sync();
  } finally { await Promise.all(handles.map((handle) => handle.close())); await safe.close(); }
}

const pending = new Map();
export async function drainSaves() {
  await Promise.all(pending.values());
}

function isPathConflict(error) {
  return ['ENOENT', 'ENOTDIR', 'ELOOP'].includes(error.code)
    || ['unsafe-file', 'path-changed', 'binary-or-oversize'].includes(error.message);
}

// ready (optional): run after any earlier save of the same file finishes and right before this one starts; it throws to
// cancel, so a caller gone while it waited in line (a revoked device, a dropped agent call) writes nothing.
export async function guardedSave(root, relative, expectedHash, content, recovery, ready, { privateRoot = false, opened = false, workspace, wide = false } = {}) {
  if (typeof content !== 'string' || typeof expectedHash !== 'string' || !/^[a-f0-9]{64}$/.test(expectedHash)) throw new Error('invalid-save');
  if (!content.isWellFormed()) throw new Error('invalid-save');
  textFrom(Buffer.from(content));
  const lock = lockOf(root, relative, { opened, workspace, wide });
  partsFor(relative, root, lock, privateRoot);
  // The daemon supplies its canonical startup root; do not follow a later root swap.
  const canonicalRoot = path.resolve(root);
  const key = path.join(canonicalRoot, relative);
  const operation = (pending.get(key) ?? Promise.resolve()).then(() => { ready?.(); return save(canonicalRoot, relative, expectedHash, content, recovery, privateRoot, lock, ready); });
  const settled = operation.catch(() => {});
  pending.set(key, settled);
  try { return await operation; }
  finally { if (pending.get(key) === settled) pending.delete(key); }
}

async function save(root, relative, expectedHash, content, recovery, privateRoot, lock = locked, ready) {
  let safe;
  let temporary;
  let draft;
  let replaced = false;
  let replacing = false;
  let durable = false;
  try {
    draft = await preserveDraft(root, recovery, { workspace: root, path: relative, expectedHash, content, draftHash: hash(content),
      reason: 'save-pending', createdAt: new Date().toISOString() });
    let current;
    try { safe = await resolveSafe(root, relative, MAX_BYTES, lock, privateRoot); current = await contents(safe.file); }
    catch (error) {
      if (!isPathConflict(error)) throw error;
      await safe?.close();
      safe = undefined;
    }
    const conflict = async (reason, current) => {
      await draft.update({ reason, ...(current ? { diskHash: hash(current) } : {}) });
      return { kind: 'conflict', reason, conflict: draft.name, content,
        ...(current ? { diskContent: textFrom(current), diskHash: hash(current) } : {}) };
    };
    if (!safe) return await conflict('path-conflict');
    await draft.update({ diskHash: hash(current) });
    if (hash(current) !== expectedHash) return await conflict('hash-conflict', current);
    let file;
    if (win) ({ name: temporary, file } = win.createExclusive(safe.parent, '.p9-save-', safe.file));
    else {
      temporary = at(safe.parent, `.p9-save-${randomUUID()}`);
      file = await io.open(temporary, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
    }
    try {
      await file.writeFile(content);
      await file.chmod(safe.stat.mode & 0o777);
      await file.sync();
    } finally { await file.close(); }
    let latest;
    try { latest = await resolveSafe(root, relative, MAX_BYTES, lock, privateRoot); }
    catch (error) {
      if (isPathConflict(error)) return await conflict('path-conflict');
      throw error;
    }
    try {
      const parent = await safe.parent.stat(), latestParent = await latest.parent.stat();
      if (parent.dev !== latestParent.dev || parent.ino !== latestParent.ino) return await conflict('path-conflict');
      let finalContent;
      try { finalContent = await contents(latest.file); }
      catch (error) { if (isPathConflict(error)) return await conflict('path-conflict'); throw error; }
      if (hash(finalContent) !== expectedHash) return await conflict('hash-conflict', finalContent);
      if (win && !win.matchSecurity(file, latest.file)) return await conflict('path-conflict');
      ready?.();
      // shortcut: independent same-user writers can race this final check; no hash-CAS syscall exists.
      replacing = true;
      await (win ? win.renameAt(safe.parent, temporary, safe.anchored, true, [safe.file, latest.file]) : io.rename(temporary, safe.anchored));
      replaced = true;
      await safe.parent.sync();
      durable = true;
    } finally { await latest.close(); }
    try { await draft.update({ reason: 'saved' }); await draft.remove(); }
    catch { return { kind: 'saved', hash: hash(content), draftRetained: true, conflict: draft.name }; }
    return { kind: 'saved', hash: hash(content) };
  } catch (error) {
    if (durable) return { kind: 'saved', hash: hash(content), draftRetained: true, conflict: draft.name };
    if (draft) {
      // notDone: Windows refused the rename itself (open in another program, or no right), so the old text surely stands.
      const refused = replacing && !replaced && error.notDone;
      const reason = replacing && !refused ? 'durability-uncertain' : 'save-failed';
      await draft.update({ reason }).catch(() => {});
      return { kind: 'failed', reason, conflict: draft.name, content, ...(error.system && { system: error.system }),
        code: refused ? 'EBUSY' : ['ENOSPC', 'EDQUOT', 'EACCES', 'EPERM', 'EROFS', 'EBUSY', 'EIO'].includes(error.code) ? error.code : 'INTERNAL_FAILURE' };
    }
    throw error;
  } finally {
    if (temporary && !replaced) await (win ? win.unlinkAt(safe.parent, temporary) : io.unlink(temporary)).catch(() => {});
    await draft?.close();
    await safe?.close();
  }
}

// A tunnel send's writes (threat model rows 4 and 7): a whole file from a staged copy, or a delete, never past a change
// made since the plan. The walk is resolveSafe's, creating missing folders on the way; the current file must hash to
// `expect` (null: must not exist). The old copy goes to <recovery>/replaced/<tag>/<path> (0600, fsynced) first.
// Windows (win32.mjs anchored): the same walk on NT handles, the file held without write sharing until the rename or delete.
async function anchored(root, relative, create, privateRoot = false, lock = locked) {
  const parts = partsFor(relative, root, lock, privateRoot), canonicalRoot = path.resolve(root), handles = [];
  if (win) return win.anchored(canonicalRoot, parts, create);
  try {
    const parent = await walk(canonicalRoot, parts.slice(0, -1), handles, create), name = at(parent, parts.at(-1));
    const file = await io.open(name, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK).catch((error) => {
      if (error.code === 'ENOENT') return null;
      throw error;
    });
    if (file) handles.push(file);
    const stat = file && await file.stat();
    if (stat && (!stat.isFile() || stat.nlink !== 1)) throw new Error('unsafe-file');
    if (stat && await (mac ? where(file) : realpath(name)) !== path.join(canonicalRoot, ...parts)) throw new Error('path-changed');
    return { parent, file, stat, name, close: () => Promise.all(handles.map((handle) => handle.close())) };
  } catch (error) {
    await Promise.all(handles.map((handle) => handle.close()));
    throw error;
  }
}
// Every piece read through `file`, a FileHandle or a win32.mjs handle (the same read()), never the name again.
async function* pieces(file) {
  const buffer = Buffer.alloc(1024 * 1024);
  for (let at = 0; ;) {
    const { bytesRead } = await file.read(buffer, 0, buffer.length, at);
    if (!bytesRead) return;
    yield { piece: buffer.subarray(0, bytesRead), at };
    at += bytesRead;
    // win32.mjs's calls are synchronous: give the daemon's other requests a turn between pieces of a big file.
    if (win) await new Promise(setImmediate);
  }
}
export const handleHash = async (file) => {
  const digest = createHash('sha256');
  for await (const { piece } of pieces(file)) digest.update(piece);
  return digest.digest('hex');
};
async function copyThrough(from, to) {
  for await (const { piece, at } of pieces(from)) {
    for (let done = 0; done < piece.length;) done += (await to.write(piece, done, piece.length - done, at + done)).bytesWritten;
  }
}
// The old bytes, read through the open handle, into the recovery folder.
async function keepCopy(recovery, tag, relative, file) {
  // ponytail: no uid or mode bits on Windows; the folder's ACL is the installer's there, as for preserveDraft.
  const directory = win ? win.openRecovery(recovery) : await open(recovery, FOLDER);
  try {
    const stat = await directory.stat();
    if (win ? win.canonical(directory) !== path.resolve(recovery) : stat.uid !== process.getuid() || (stat.mode & 0o777) !== 0o700) {
      throw new Error('unsafe-recovery-directory');
    }
  } finally { await directory.close(); }
  const target = path.join(recovery, 'replaced', tag, ...relative.split('/'));
  await mkdir(path.dirname(target), { recursive: true, mode: 0o700 });
  const copy = await open(target, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW ?? 0), 0o600);
  try { await copyThrough(file, copy); await copy.sync(); }
  finally { await copy.close(); }
  return path.join('replaced', tag, relative);
}
// The name still holds the inode the walk opened (or still nothing).
const unchanged = async (safe) => {
  if (win) return win.unchanged(safe);
  const now = await io.lstat(safe.name).catch(() => null);
  return safe.stat ? now?.ino === safe.stat.ino && now.dev === safe.stat.dev : !now;
};

export async function replaceFile(root, relative, staged, expect, recovery, tag, options) {
  const safe = await anchored(root, relative, true, false, lockOf(root, relative, options));
  let temporary;
  try {
    if ((safe.file ? await handleHash(safe.file) : null) !== expect) return { kind: 'changed' };
    const kept = safe.file ? await keepCopy(recovery, tag, relative, safe.file) : null;
    if (win) {
      // A staged temp (createExclusive): over an existing file it starts open only to this user and takes the file's
      // owner and DACL just before the rename, as a save does; metadata the copy would lose (EFS, a label) refuses.
      let copy;
      ({ name: temporary, file: copy } = win.createExclusive(safe.parent, '.p9-xfer-', safe.file ?? undefined));
      const from = await open(staged, 'r');
      try { await copyThrough(from, copy); } finally { await from.close(); }
      await copy.sync();
      if (safe.file && !win.matchSecurity(copy, safe.file)) return { kind: 'changed', ...(kept && { recovery: kept }) };
    } else {
      temporary = at(safe.parent, `.p9-xfer-${randomUUID()}`);
      if (mac) {
        const from = await open(staged, 'r');
        try {
          const copy = await io.open(temporary, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
          try { await copyThrough(from, copy); } finally { await copy.close(); }
        } finally { await from.close(); }
      } else await copyFile(staged, temporary, constants.COPYFILE_EXCL);
      const file = await io.open(temporary, constants.O_RDONLY | constants.O_NOFOLLOW);
      try { await file.chmod(safe.stat ? safe.stat.mode & 0o777 : 0o644); await file.sync(); }
      finally { await file.close(); }
    }
    // ponytail: a same-user process can move the file between this check and the rename, as in guardedSave (on Linux
    // also change it; on Windows the held handle shares no writes).
    if (!await unchanged(safe)) return { kind: 'changed', ...(kept && { recovery: kept }) };
    // A new name is link()ed (Linux) or renamed without replace (Windows), so a file created meanwhile fails with
    // EEXIST rather than being replaced.
    if (win) {
      try { await win.renameAt(safe.parent, temporary, safe.name, Boolean(safe.file), safe.file ? [safe.file] : []); }
      catch (error) { if (!safe.file && error.code === 'EEXIST') return { kind: 'changed' }; throw error; }
    } else if (safe.file) await io.rename(temporary, safe.name);
    else {
      try { await io.link(temporary, safe.name); } catch (error) { if (error.code === 'EEXIST') return { kind: 'changed' }; throw error; }
      await io.unlink(temporary);
    }
    temporary = undefined;
    await safe.parent.sync();
    return { kind: 'written', ...(kept && { recovery: kept }) };
  } finally {
    if (temporary) await (win ? win.unlinkAt(safe.parent, temporary) : io.unlink(temporary)).catch(() => {});
    await safe.close();
  }
}

// maxBytes: a bigger file is refused (too-big) before it is read, so the recovery copy stays small (Dev Focus's delete).
// After the hash check: move (the system trash) moves the file instead and returns its reply's fields, or null when no
// trash takes it (then the recovery copy as before); keep: false removes it with no copy (Delete permanently).
export async function removeFile(root, relative, expect, recovery, tag, { privateRoot = false, maxBytes = Infinity, opened = false, workspace, wide = false, move = null, keep = true } = {}) {
  const safe = await anchored(root, relative, false, privateRoot, lockOf(root, relative, { opened, workspace, wide })).catch((error) => {
    if (error.code === 'ENOENT') return null; // a parent folder is gone, so the file is too
    throw error;
  });
  if (!safe?.file) { await safe?.close(); return { kind: 'gone' }; }
  try {
    if (safe.stat.size > maxBytes) return { kind: 'too-big' };
    if (await handleHash(safe.file) !== expect) return { kind: 'changed' };
    // ponytail: moveFile walks to the file again and checks it is one file at the name, not that it is the one hashed
    // here; a same-user process swapping it in between sends its own file to the trash, where it can be restored.
    const moved = await move?.();
    if (moved) return { kind: 'removed', ...moved };
    const kept = keep ? await keepCopy(recovery, tag, relative, safe.file) : undefined;
    if (!await unchanged(safe)) return { kind: 'changed', ...(kept && { recovery: kept }) };
    if (win) win.deleteHeld(safe.file); else await io.unlink(safe.name);
    await safe.parent.sync();
    return { kind: 'removed', ...(kept && { recovery: kept }) };
  } finally { await safe.close(); }
}
