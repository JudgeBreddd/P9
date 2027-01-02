// Send files over the tunnel (item 23, spec tunnel-file-transfer.md): the same routes on both daemons, so desktop main
// copies a folder either way by GETting pieces from one daemon and POSTing them to the other, as the chat move does.
// manifest lists a folder's files with their sha256; file hands one out in pieces; part stages pieces; commit writes the
// staged files and deletes through packages/files (each against the hash the plan saw, old copies to recovery); abort
// drops the staging. Desktop routes only, never the phone's.
import { randomUUID } from 'node:crypto';
import os from 'node:os';
import { appendFile, lstat, mkdir, readdir, realpath, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { HEAVY, credentialPaths, listDirectory, namesOf, pathFilter, handleHash, openSafe, removeFile, replaceFile } from '../../packages/files/index.mjs';
import { appendPiece, checkStaged, readPiece, validPiece } from './pieces.mjs';
import { childEnv } from './child-env.mjs';
import { runGit } from './git-program.mjs';
import { wideFolderKind } from './mission.mjs';

const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/, HASH = /^[0-9a-f]{64}$/;
// Ceilings: each the largest value its laptop Setting allows (main.mjs XFER_LIMITS); the Settings refuse below these.
export const MAX_FILE = 64 * 1024 ** 3, MAX_COUNT = 200_000;
const refused = (status, error, extra) => ({ status, error, ...extra });
// move.mjs relative(): workspace-relative, '/'-separated, no '..' or empty part.
const relative = (value) => typeof value === 'string' && value.length > 0 && value.length <= 4096 && !value.includes('\0') && !path.isAbsolute(value)
  && value.split('/').every((part) => part && part !== '.' && part !== '..' && !part.includes('\\'));

// git's own list of a repo folder's files (tracked and untracked, ignored left out), no shell; null when not a repo.
async function gitList(cwd, args) {
  try {
    const { stdout } = await runGit(['-C', cwd, 'ls-files', '-z', ...args], { maxBuffer: 256 * 1024 * 1024, windowsHide: true, env: { ...childEnv(), GIT_OPTIONAL_LOCKS: '0' } });
    return stdout.split('\0').filter(Boolean);
  } catch { return null; }
}

// One file the walk found (path relative to the manifest's base): counted as skipped, or kept with what the manifest and
// its hash cache need. False once more than MAX_COUNT are kept: the walk stops there (H1).
function keep(name, stat, skipped, out, allowed) {
  if (!allowed(name)) return ++skipped.locked <= MAX_COUNT;
  else if (!stat) return true;
  else if (stat.isSymbolicLink() || (stat.isFile() && stat.nlink !== 1)) skipped.links += 1;
  else if (!stat.isFile()) skipped.special += 1;
  else if (stat.size > MAX_FILE) skipped.large += 1;
  else { out.push({ path: name, size: stat.size, mtimeMs: stat.mtimeMs, ino: stat.ino }); return out.length <= MAX_COUNT; }
  return true;
}

// The desktop gets one receipt per exact absolute root, before either reading or writing it.
export function createXfer({ workspace, ownership, recovery, configReadOnly = () => false }) {
  const receipts = new Map();
  const validRoot = (root) => typeof root === 'string' && root.length <= 4096 && !root.includes('\0');
  const identity = async (root) => {
    const info = await stat(root, { bigint: true }).catch(() => null);
    return info?.isDirectory() ? String(info.dev) + ':' + String(info.ino) : null;
  };
  async function baseOf(root, ticket) {
    if (root === undefined) return { base: workspace };
    if (!validRoot(root)) return refused(400, 'request-refused');
    if (path.isAbsolute(root)) {
      const saved = receipts.get(ticket);
      if (saved?.folder !== root || saved.until <= Date.now() || await realpath(root).catch(() => null) !== root || saved.identity !== await identity(root))
        return refused(409, 'folder-confirmation-required', { message: 'Choose and confirm this folder again before sending files.' });
      if (receipts.get(ticket) !== saved || saved.until <= Date.now())
        return refused(409, 'folder-confirmation-required');
      saved.until = Date.now() + IDLE;
      return { base: root, wide: saved.wide };
    }
    if (root && !relative(root)) return refused(400, 'request-refused');
    return await listDirectory(workspace, root).then(() => true, () => false) ? { base: root ? path.join(workspace, root) : workspace } : refused(409, 'folder-missing', { folder: root });
  }
  const root = ownership && path.join(ownership, 'xfer');
  // No resume across daemon runs, so staging left by an earlier run is dropped at start.
  const swept = root ? rm(root, { recursive: true, force: true }).catch(() => {}) : Promise.resolve();
  const uploads = new Map(), busy = new Set(), hashes = new Map(), HASH_CACHE = 50_000;
  const staging = (id, n) => path.join(root, 'in-' + id, String(n));
  // A send whose client died mid-send never aborts: after an hour with no piece or commit its list and staging go
  // (finding 20). A send that comes back later starts those files again (upload-mismatch).
  const touched = new Map(), IDLE = 3600 * 1000;
  const touch = (id) => touched.set(id, Date.now());
  setInterval(() => {
    for (const [id, at] of touched) if (Date.now() - at > IDLE) {
      touched.delete(id); uploads.delete(id);
      if (root) rm(path.join(root, 'in-' + id), { recursive: true, force: true }).catch(() => {});
    }
  }, 10 * 60 * 1000).unref();

  // Files under `base` (absolute), relative to it. Git folders: git's list, nested repos by their own list; others: a
  // walk that leaves out HEAVY folders and .git. Locked names and links are counted, never followed. Each file is
  // checked as it is found and the walk stops past MAX_COUNT sendable files (H1): false then, true when it saw them all.
  async function list(base, prefix, skipped, out, allowed, excluded) {
    const info = (full, name) => lstat(full).catch((error) => {
      if (error.code !== 'ENOENT') excluded.add(name);
      return null;
    });
    const tracked = await gitList(base, ['--cached', '--others', '--exclude-standard']);
    if (tracked) {
      skipped.ignored += (await gitList(base, ['--others', '--ignored', '--exclude-standard', '--directory', '--no-empty-directory']))?.length ?? 0;
      for (const entry of tracked) {
        const name = entry.replace(/\/$/, ''), full = path.join(base, name);
        // An empty submodule folder (never checked out) lists itself as './': walking it again would never end.
        if (full === base) { skipped.ignored += 1; continue; }
        if (!allowed(prefix + name)) { if (++skipped.locked > MAX_COUNT) return false; continue; }
        const stat = await info(full, prefix + name);
        if (stat?.isDirectory()) { if (!await list(full, prefix + name + '/', skipped, out, allowed, excluded)) return false; }
        else if (!keep(prefix + name, stat, skipped, out, allowed)) return false;
      }
      return true;
    }
    const entries = await readdir(base, { withFileTypes: true }).catch((error) => {
      // A folder we cannot enumerate says nothing about the files it held.
      if (!prefix) throw error;
      excluded.add(prefix.slice(0, -1));
      return [];
    });
    for (const entry of entries) {
      const full = path.join(base, entry.name);
      if (entry.isDirectory()) {
        if (HEAVY.includes(entry.name) || entry.name === '.git') skipped.ignored += 1;
        else if (!allowed(prefix + entry.name)) { if (++skipped.locked > MAX_COUNT) return false; }
        else if (!await list(full, prefix + entry.name + '/', skipped, out, allowed, excluded)) return false;
      } else if (entry.isSymbolicLink()) skipped.links += 1;
      else if (entry.isFile()) { if (!keep(prefix + entry.name, await info(full, prefix + entry.name), skipped, out, allowed)) return false; }
      else skipped.special += 1;
    }
    return true;
  }

  async function hashOf(base, name, options) {
    const safe = await openSafe(base, name, options);
    const full = path.join(base, name), info = safe.stat;
    const key = [info.size, info.mtimeMs, info.ino].join(':'), known = hashes.get(full);
    let sha256;
    try { sha256 = known?.key === key ? known.sha256 : await handleHash(safe.file); } finally { await safe.close(); }
    // Keyed by absolute path for the daemon's life; a few manifests of large trees would otherwise hold tens of MB (review 2026-11-03).
    if (hashes.size >= HASH_CACHE) hashes.clear();
    hashes.set(full, { key, sha256 });
    return sha256;
  }

  // Syncthing marks each folder it syncs with .stfolder: in the folder, any folder above it, or any folder inside.
  async function syncthing(folder, files, base) {
    const found = new Set(), has = async (dir) => (await lstat(path.join(dir, '.stfolder')).catch(() => null)) !== null;
    for (let dir = path.dirname(base); ; dir = path.dirname(dir)) {
      if (await has(dir)) { found.add('..'); break; }
      if (dir === path.dirname(dir)) break;
    }
    const dirs = new Set(['']);
    for (let part = folder; part; part = part.includes('/') ? part.slice(0, part.lastIndexOf('/')) : '') dirs.add(part);
    for (const file of files) for (let dir = path.posix.dirname(file.path); dir !== '.'; dir = path.posix.dirname(dir)) dirs.add(dir);
    for (const dir of dirs) if (await has(path.join(base, dir))) found.add(dir);
    return [...found].sort();
  }

  return {
    async review(body) {
      if (!validRoot(body?.root) || !path.isAbsolute(body.root) || body.chat !== undefined && !ID.test(body.chat)) return refused(400, 'request-refused');
      if (body.release === true) {
        if (receipts.get(body.ticket)?.folder === body.root) receipts.delete(body.ticket);
        return { status: 200 };
      }
      const folder = await realpath(body.root).catch(() => null);
      if (!folder) return refused(409, 'folder-missing', { folder: body.root });
      const wideKind = await wideFolderKind(folder, workspace), wide = Boolean(wideKind), found = await identity(folder);
      if (!found || !await listDirectory(folder, '', { wide, workspace }).then(() => true, () => false)) return refused(403, 'folder-refused');
      const now = Date.now(), ticket = randomUUID();
      for (const [key, saved] of receipts) if (saved.until <= now) receipts.delete(key);
      receipts.set(ticket, { folder, wide, identity: found, chat: body.chat, until: now + IDLE });
      return { status: 200, folder, wide, wideKind, machine: os.hostname(), ticket };
    },
    async confirmedMove(root, ticket, chat) {
      if (receipts.get(ticket)?.chat !== chat) return false;
      return (await baseOf(root, ticket)).base === root;
    },
    async manifest(body) {
      const folder = body?.folder;
      if (typeof folder !== 'string' || (folder && !relative(folder))) return refused(400, 'request-refused');
      const { base, wide, ...no } = await baseOf(body.root, body.ticket);
      if (!base) return no;
      // Checked as a chat's folder is (threat model row 24): no links, no locked names on the way.
      const options = { wide, workspace, credentials: wide ? credentialPaths() : [] };
      try { await listDirectory(base, folder, options); }
      catch (error) {
        // Only a missing child of a reachable root can stand in for an empty manifest.
        const absent = folder && error.code === 'ENOENT' && await listDirectory(base, '', options).then(() => true, () => false);
        return refused(409, absent ? 'folder-absent' : 'folder-not-comparable', { folder });
      }
      const skipped = { ignored: 0, links: 0, large: 0, special: 0, locked: 0 }, kept = [];
      const allowed = pathFilter(base, options), names = namesOf(base), excluded = new Set(); // one look for the whole list
      const whole = await list(folder ? path.join(base, folder) : base, folder ? folder + '/' : '', skipped, kept,
        (name) => {
          if (allowed(name) && !configReadOnly(base, name, names)) return true;
          excluded.add(name);
          return false;
        }, excluded).catch(() => null);
      if (whole === null) return refused(409, 'folder-not-comparable', { folder });
      // Past the limit the desktop refuses the send (desktop/xfer.mjs overLimit), so nothing is hashed (O9): the answer
      // comes after the walk's first MAX_COUNT + 1 files, not after hashing them. Syncthing is still looked for in them.
      if (!whole) return { status: 200, files: [], skipped, truncated: true, syncthing: await syncthing(folder, kept, base) };
      const files = [];
      for (const f of kept.sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0)) {
        const sha256 = await hashOf(base, f.path, options).catch(() => null);
        if (sha256) files.push({ path: f.path, size: f.size, sha256, mtimeMs: Math.round(f.mtimeMs) });
        else excluded.add(f.path);
      }
      return { status: 200, files, protected: [...excluded].sort(), skipped, truncated: false, syncthing: await syncthing(folder, files, base) };
    },
    // One piece of a workspace file, opened without following links (packages/files openSafe).
    async file(relativePath, offset, folderRoot, ticket) {
      if (!relative(relativePath) || !Number.isSafeInteger(offset) || offset < 0) return refused(400, 'request-refused');
      const { base, wide, ...no } = await baseOf(folderRoot, ticket);
      if (!base) return no;
      const options = { wide, workspace };
      if (configReadOnly(base, relativePath) || (folderRoot && !pathFilter(base, options)(relativePath))) return refused(403, 'protected-file');
      const safe = await openSafe(base, relativePath, options);
      try { return await readPiece(safe.file, offset); } finally { await safe.close(); }
    },
    async part(id, body) {
      if (!ID.test(id) || !relative(body?.path) || !validPiece(body.offset, body.data)) return refused(400, 'request-refused');
      if (!root) return refused(503, 'xfer-unavailable');
      if (body.root !== undefined) {
        const { base, ...no } = await baseOf(body.root, body.ticket);
        if (!base) return no;
      }
      await swept;
      const paths = uploads.get(id) ?? new Map();
      uploads.set(id, paths); touch(id);
      if (!paths.has(body.path)) {
        if (paths.size >= MAX_COUNT) return refused(413, 'xfer-too-large');
        paths.set(body.path, paths.size);
      }
      await mkdir(path.dirname(staging(id, 0)), { recursive: true, mode: 0o700 });
      const { status, ...rest } = await appendPiece(staging(id, paths.get(body.path)), body.offset, body.data, MAX_FILE, busy, 'xfer-too-large');
      return { status, ...rest };
    },
    // Each staged file is checked whole first; then written one by one, so the answer says what was written if a
    // file changed meanwhile (all-or-nothing across files is not possible on a plain filesystem).
    async commit(id, body) {
      const file = (f) => relative(f?.path) && Number.isSafeInteger(f.size) && f.size >= 0 && f.size <= MAX_FILE && HASH.test(f.sha256) && (f.expect === null || HASH.test(f.expect));
      const gone = (f) => relative(f?.path) && HASH.test(f.expect);
      let files = body?.files ?? [], deletes = body?.deletes ?? [];
      if (!ID.test(id) || !Array.isArray(files) || !Array.isArray(deletes) || files.length + deletes.length > MAX_COUNT
          || !files.every(file) || !deletes.every(gone)) return refused(400, 'request-refused');
      if (!root) return refused(503, 'xfer-unavailable');
      const { base, wide, ...no } = await baseOf(body.root, body.ticket);
      if (!base) return no;
      const options = { wide, workspace }, allowed = pathFilter(base, options);
      if ([...files, ...deletes].some((file) => !allowed(file.path))) return refused(403, 'protected-file');
      let skipped = 0;
      const writable = (file) => {
        if (!configReadOnly(base, file.path)) return true;
        skipped++;
        return false;
      };
      files = files.filter(writable);
      deletes = deletes.filter(writable);
      await swept;
      const paths = uploads.get(id) ?? new Map(), mismatch = [];
      for (const f of files) {
        if (!paths.has(f.path)) paths.set(f.path, paths.size);
        const staged = staging(id, paths.get(f.path));
        if (f.size === 0) { await mkdir(path.dirname(staged), { recursive: true, mode: 0o700 }); await appendFile(staged, '', { mode: 0o600 }); }
        if (!await checkStaged(staged, f.size, f.sha256)) { mismatch.push(f.path); await rm(staged, { force: true }); }
      }
      uploads.set(id, paths); touch(id);
      // A wrong piece cannot be fixed by appending: those files start again.
      if (mismatch.length) { for (const name of mismatch) paths.delete(name); return refused(409, 'upload-mismatch', { files: mismatch }); }
      const tag = new Date().toISOString().replace(/[:.]/g, '-') + '-' + id.slice(0, 8);
      const written = [], replaced = [], removed = [], changed = [];
      const sameRoot = async () => !path.isAbsolute(body.root ?? '') || (await baseOf(body.root, body.ticket)).base === base;
      for (const f of files) {
        if (!await sameRoot()) { changed.push(f.path); continue; }
        if (!writable(f)) continue;
        const staged = staging(id, paths.get(f.path)), result = await replaceFile(base, f.path, staged, f.expect, recovery, tag, options);
        await rm(staged, { force: true });
        if (result.kind === 'written') written.push(f.path); else changed.push(f.path);
        if (result.recovery && result.kind === 'written') replaced.push({ path: f.path, recovery: result.recovery });
      }
      for (const f of deletes) {
        if (!await sameRoot()) { changed.push(f.path); continue; }
        if (!writable(f)) continue;
        const result = await removeFile(base, f.path, f.expect, recovery, tag, options);
        if (result.kind === 'changed') changed.push(f.path); else removed.push({ path: f.path, ...(result.recovery && { recovery: result.recovery }) });
      }
      const done = { written, replaced, removed, ...(skipped && { skipped }) };
      return changed.length ? refused(409, 'changed', { files: changed, ...done }) : { status: 200, ...done };
    },
    async abort(id) {
      if (!ID.test(id)) return refused(400, 'request-refused');
      uploads.delete(id); touched.delete(id);
      if (root) await rm(path.join(root, 'in-' + id), { recursive: true, force: true });
      return { status: 200, ok: true };
    },
  };
}
