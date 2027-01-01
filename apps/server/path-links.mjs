// Clickable file paths in chat (F10 b): the one resolver for a path an agent wrote. A path is looked for against the chat's
// folder, then its project's folder (an absolute path and ~/ as they are), taken to its real path, and kept only when it
// exists and the chat's own reads could reach it: inside the workspace (no locked name, no P9 folder), in the chat's In P9
// project files, or anywhere else only in Unrestricted mode, P9's own folders never. The same call answers a click again.
import path from 'node:path';
import { realpath, stat } from 'node:fs/promises';
import { pathAllowed, isGuarded, lockedName, credentialPaths } from '../../packages/files/index.mjs';
import { kindOf, copyName } from './file-kind.mjs';

export { kindOf, copyName };

export const MAX_PATHS = 100;
// "src/a.mjs:12:3" -> the path and its line and column; a web link, an empty or over-long string, or a NUL is no path.
export function parsePath(text) {
  if (typeof text !== 'string' || !text || text.length > 1024 || text.includes('\0') || /^[a-z][a-z0-9+.-]*:\/\//i.test(text)) return null;
  const m = /^(.*?)(?::(\d{1,7})(?::(\d{1,5}))?)?$/.exec(text.trim());
  const file = m[1].replace(/[.,;)]+$/, '');
  return file ? { file, ...(m[2] && { line: Number(m[2]) }), ...(m[3] && { col: Number(m[3]) }) } : null;
}
const within = (parent, child) => { const r = path.relative(parent, child); return !r || (r !== '..' && !r.startsWith('..' + path.sep) && !path.isAbsolute(r)); };
// Windows' forms of a path on another computer or a device: two slashes of either kind first, or \??\.
export const networkPath = (file) => path.sep === '\\' && /^(?:[\\/]{2}|[\\/]\?\?[\\/])/.test(file);
// A path on another computer counts only inside a folder this chat already uses.
export const inReach = (file, folders) => {
  if (!networkPath(file)) return true;
  const full = path.resolve(file);
  return networkPath(full) && folders.some((folder) => folder && networkPath(folder) && within(folder, full));
};
const SYSTEM = process.platform === 'win32' ? [] : ['/proc', '/sys', '/dev']; // process secrets, and files whose read never ends
const outOfReach = (real, folders) => !inReach(real, folders) ? 'network-path' : SYSTEM.some((root) => within(root, real)) ? 'system-file' : null;
// The usual places of sign-ins and keys, by name anywhere on the path, so a copy in a backup counts too. Of .docker only its
// sign-in file: a repo often keeps its Dockerfiles in a folder of that name.
const SIGN_IN = [/\/(?:\.(?:ssh|gnupg|aws|azure|kube|password-store)|\.config\/(?:gh|gcloud|rclone|op))(?:\/|$)/i,
  /\/(?:\.docker\/config\.json|\.config\/git\/credentials|[._]netrc|\.git-credentials|\.npmrc|\.pypirc|\.pgpass|\.my\.cnf|\.vault-token|\.claude\.json|\.claude\/\.credentials\.json|\.codex\/auth\.json|id_(?:rsa|dsa|ecdsa|ed25519))$/i,
  /^\/etc\/shadow$/, /\.(?:pem|key|p12|pfx|ppk|jks|keystore|kdbx)$/i];
// whole: a folder to be moved or deleted, which may not hold such a file either.
// ponytail: .docker, .config and .config/git go by name alone here, not by a look inside; the terminal moves one that holds none.
const signIn = (real, whole, places = credentialPaths()) => { const name = real.replaceAll(path.sep, '/');
  return SIGN_IN.some((closed) => closed.test(name)) || whole && /\/\.(?:docker|config(?:\/git)?)$/i.test(name)
    || places.some((secret) => within(secret, real) || whole && within(real, secret)) ? 'sign-in-file' : null; };
// Why a signed-in phone may not open the linked file at this real path, or null: over what the desktop refuses. folders: the chat's (linkFolders).
// whole: signIn's. places: worked out once by a caller that asks for many, as it reads the disk.
export const phoneRefusal = (real, folders, whole = false, places) => outOfReach(real, folders) ?? signIn(real, whole, places);
// The folders a chat already uses (o: resolvePath's).
export const linkFolders = (o) => [o.workspace, o.named, o.home, ...o.bases, o.own, ...o.mine ?? []];
/** A .. part, as Windows reads one: the path leads somewhere else than it says. */
export const climbs = (file) => file.split(/[\\/]/).some((part) => /^\.\.[. ]*$/.test(part));
// A path on another computer that the chat may open once the user says yes (o.look), known from its words alone: nothing is
// looked at here. Only \\server\share\name (or with slashes, unless it reads as a web address), in Unrestricted mode, and
// with nothing in it that would make the question show another place than the one it opens: the server's name is plain
// letters, as another alphabet's can look the same.
export function shareAsk(text, o) {
  const file = parsePath(text)?.file;
  if (!file || !o.loose() || climbs(file) || /^\/\/[^\\/]*\./.test(file) || inReach(file, linkFolders(o))) return null;
  const full = path.resolve(file), [server, ...rest] = full.slice(2).split(path.sep);
  if (!/^(?:[\w-][\w.-]*(?:@ssl)?(?:@\d+)?|wsl\$)$/i.test(server) || rest.length < 2
    || rest.some((part) => !part || /[<>:"|?*\p{C}\p{Zl}\p{Zp}]/u.test(part) || lockedName(part))) return null;
  return { text, type: 'ask', server: server.toLowerCase(), path: full };
}
// phone: a signed-in phone asks. It views a file anywhere, whatever the chat's mode (the page shows it, the agent gets nothing),
// so each file outside the workspace comes with view; a sign-in file is found here and refused when it is opened.
// o: workspace (its real path), named (the workspace as P9 was given it), home, loose() (Unrestricted mode), bases (the
// chat's folder, then its project's, absolute), own (the chat's In P9 project files folder, or null), mine (the chat's own
// temp and attachments folders, real paths: a file there is the chat's own, so it is found in every mode, as a real path
// with chat set, and opens read-only), look (the path on another computer the user said yes to: only it is looked at).
export async function resolvePath(text, o) {
  const parsed = parsePath(text); if (!parsed) return null;
  const { file } = parsed, tries = o.look ? [o.look] : file === '~' || file.startsWith('~/') ? [path.join(o.home, file.slice(1))]
    : path.isAbsolute(file) ? [file] : o.bases.filter(Boolean).map((base) => path.resolve(base, file));
  const folders = linkFolders(o);
  for (const full of tries) {
    if (!o.look && !inReach(full, folders)) continue;
    const real = await realpath(full).catch(() => null);
    const mine = real ? (o.mine ?? []).find((root) => within(root, real)) : undefined;
    if (!real || !mine && isGuarded(real) && !(o.own && within(o.own, real))) continue;
    const info = await stat(real).catch(() => null);
    if (!info || !(info.isFile() || info.isDirectory())) continue;
    if (o.phone && outOfReach(real, folders)) continue;
    const view = o.phone && info.isFile() && { view: true };
    const found = { text, real, ...parsed.line && { line: parsed.line }, ...parsed.col && { col: parsed.col }, type: kindOf(real, info.isDirectory()) };
    if (mine) { if (info.isFile() && pathAllowed(path.relative(mine, real).split(path.sep).join('/'))) return { ...found, chat: true, ...view }; continue; }
    if (o.own && within(o.own, real)) {
      const rel = path.relative(o.own, real).split(path.sep).join('/');
      if (!rel || pathAllowed(rel)) return { ...found, rel, project: true, ...view };
    } else if (within(o.workspace, real)) {
      const rel = path.relative(o.workspace, real).split(path.sep).join('/');
      if (!rel || pathAllowed(rel)) return { ...found, rel };
    } else if ((o.phone || o.loose()) && !real.split(path.sep).some((part) => part && lockedName(part))) return { ...found, ...view }; // a locked name nowhere on it
  }
  return null;
}
