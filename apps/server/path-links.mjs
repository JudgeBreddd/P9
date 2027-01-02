// Clickable file paths in chat (F10 b): the one resolver for a path an agent wrote. A path is looked for against the chat's
// folder, then its project's folder (an absolute path and ~/ as they are), taken to its real path, and kept only when it
// exists and the chat's own reads could reach it: inside the workspace (no locked name, no P9 folder), in the chat's In P9
// project files, or anywhere else only in Unrestricted mode, P9's own folders never. The same call answers a click again.
import path from 'node:path';
import { lstatSync, readlinkSync } from 'node:fs';
import { lstat, readlink, realpath, stat } from 'node:fs/promises';
import { pathAllowed, isGuarded, lockedName, lockedOn, credentialPaths, namesOf } from '../../packages/files/index.mjs';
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
// A signed-in phone also opens a network path on a mapped drive. mapped: the shares that count for a path (mappedShares), asked only
// for one outside the folders, so a path of this computer looks up nothing.
export const withMapped = async (file, folders, mapped) => (inReach(file, folders) ? folders : [...folders, ...await mapped(file)]);
// The links on the way to file, by Windows' rules, each read before it is followed: yields every path to look at, and takes back
// where it links to, or null. Throws at one that leads to another computer outside folders, with away: the path it leads to.
// Looks start below the chat's own folder that holds the path: a folder the user chose may itself be a link.
function* linksOf(file, folders) {
  let full = path.resolve(file);
  for (let left = 40; left; left--) {
    const root = folders.filter((folder) => folder && within(folder, full)).sort((a, b) => b.length - a.length)[0] ?? path.parse(full).root;
    const parts = path.relative(root, full).split(path.sep).filter(Boolean);
    let at = root, to = null, i = 0;
    while (!to && i < parts.length) { at = path.join(at, parts[i++]); to = yield at; }
    if (!to) return;
    // Windows may end another computer's path with a slash, which the question would show twice.
    full = [networkPath(to) ? to.replace(/(?<=[^\\/])[\\/]+$/, '') : path.resolve(path.dirname(at), to), ...parts.slice(i)].join(path.sep);
    if (!inReach(full, folders)) throw Object.assign(new Error('network-path'), { away: full });
  }
  throw new Error('too-many-links');
}
// Before realpath or an open of a path nobody clicked. Windows only; elsewhere nothing is looked at here. A look that fails
// throws too, so what is behind it is not followed. seen: one Map for many paths, so each folder is looked at once.
// ponytail: Node follows an entry whose target it cannot read, and a link can be swapped before the open; both take a program already running here.
export async function checkLinks(file, folders, seen = new Map()) {
  if (path.sep !== '\\') return;
  const look = (at) => lstat(at).then((info) => info.isSymbolicLink() ? readlink(at) : null);
  const links = linksOf(file, folders);
  for (let step = links.next(); !step.done;) {
    const at = step.value;
    if (!seen.has(at)) seen.set(at, look(at));
    step = links.next(await seen.get(at));
  }
}
export function checkLinksSync(file, folders) {
  if (path.sep !== '\\') return;
  const links = linksOf(file, folders);
  for (let step = links.next(); !step.done;) {
    step = links.next(lstatSync(step.value).isSymbolicLink() ? readlinkSync(step.value) : null);
  }
}
// The same for a file a reply names: on a phone a link may also lead to a mapped drive, asked of the path it leads to.
export async function checkNamed(file, folders, o) {
  try { await checkLinks(file, folders, o.seen); } catch (error) {
    const wider = o.phone && error.away ? await withMapped(error.away, folders, o.mapped) : null;
    if (!wider || !inReach(error.away, wider)) throw error;
    await checkNamed(file, wider, o);
  }
}
const SYSTEM = process.platform === 'win32' ? [] : ['/proc', '/sys', '/dev']; // process secrets, and files whose read never ends
const outOfReach = (real, folders) => !inReach(real, folders) ? 'network-path' : SYSTEM.some((root) => within(root, real)) ? 'system-file' : null;
// The usual places of sign-ins and keys, by name anywhere on the path, so a copy in a backup counts too. Of .docker only its
// sign-in file: a repo often keeps its Dockerfiles in a folder of that name.
const SIGN_IN = [/\/(?:\.(?:ssh|gnupg|aws|azure|kube|password-store)|\.config\/(?:gh|gcloud|rclone|op))(?:\/|$)/i,
  /\/(?:\.docker\/config\.json|\.config\/git\/credentials|[._]netrc|\.git-credentials|\.npmrc|\.pypirc|\.pgpass|\.my\.cnf|\.vault-token|\.claude\.json|\.claude\/\.credentials\.json|\.codex\/auth\.json|id_(?:rsa|dsa|ecdsa|ed25519))$/i,
  /^\/etc\/shadow$/, /\.(?:pem|key|p12|pfx|ppk|jks|keystore|kdbx)$/i];
// whole: a folder to be moved or deleted, which may not hold such a file either.
// ponytail: .docker, .config and .config/git go by name alone here, not by a look inside; the terminal moves one that holds none.
// names: the path's names (namesOf), when the caller has them.
const signIn = (real, whole, places = credentialPaths(), names = namesOf(real)) => names.some((each) => { const name = each.replaceAll(path.sep, '/');
  return SIGN_IN.some((closed) => closed.test(name)) || whole && /\/\.(?:docker|config(?:\/git)?)$/i.test(name)
    || places.some((secret) => within(secret, each) || whole && within(each, secret)); }) ? 'sign-in-file' : null;
// Why a signed-in phone or a linked machine's window may not open the linked file at this real path, or null: over what the desktop refuses. folders: the chat's (linkFolders, withMapped).
// whole: signIn's. places: worked out once by a caller that asks for many, as it reads the disk.
export const phoneRefusal = (real, folders, whole = false, places, names) => outOfReach(real, folders) ?? signIn(real, whole, places, names);
// The folders a chat already uses (o: resolvePath's).
export const linkFolders = (o) => [o.workspace, o.named, o.home, ...o.bases, o.own, ...o.mine ?? []];
/** A .. part, as Windows reads one: the path leads somewhere else than it says. */
export const climbs = (file) => file.split(/[\\/]/).some((part) => /^\.\.[. ]*$/.test(part));
// A path on another computer that the chat may open once the user says yes (o.look), known from its words alone: nothing is
// looked at here. Only \\server\share\name (or with slashes, unless it reads as a web address), in Unrestricted mode, and
// with nothing in it that would make the question show another place than the one it opens: the server's name is plain
// letters, as another alphabet's can look the same.
export const shareAsk = (text, o) => askFor(text, parsePath(text)?.file, o);
// file: the path text names, or the one a link on its way leads to.
function askFor(text, file, o) {
  if (!file || !o.loose() || climbs(file) || /^\/\/[^\\/]*\./.test(file) || inReach(file, linkFolders(o))) return null;
  const full = path.resolve(file), [server, ...rest] = full.slice(2).split(path.sep);
  if (!/^(?:[\w-][\w.-]*(?:@ssl)?(?:@\d+)?|wsl\$)$/i.test(server) || rest.length < 2
    || rest.some((part) => !part || /[<>:"|?*\p{C}\p{Zl}\p{Zp}]/u.test(part) || lockedName(part))) return null;
  return { text, type: 'ask', server: server.toLowerCase(), path: full };
}
// A real path's names (namesOf), or null when it cannot be looked at. A real path is no link, so they are its folder's with its
// own name added; kept: the folders already asked, so a reply with many links into one folder waits for it once.
const namesUnder = (real, kept = new Map()) => {
  const dir = path.dirname(real);
  if (!kept.has(dir)) { let names = null; try { names = namesOf(dir); } catch {} kept.set(dir, names); }
  return kept.get(dir)?.map((at) => path.join(at, path.relative(dir, real))) ?? null;
};
// phone: a signed-in phone asks. It views a file anywhere, whatever the chat's mode (the page shows it, the agent gets nothing),
// so each file outside the workspace comes with view; a sign-in file is found here and refused when it is opened. save: whether the
// chat's mode lets the phone save one named by its full path (asked again at the save).
// far: a linked machine's window asks. It gets what a phone does, with view, but a file outside the workspace only in Unrestricted mode, and never save.
// o: workspace (its real path), named (the workspace as P9 was given it), home, loose() (Unrestricted mode), bases (the
// chat's folder, then its project's, absolute), own (the chat's In P9 project files folder, or null), mine (the chat's own
// temp and attachments folders, real paths: a file there is the chat's own, so it is found in every mode, as a real path
// with chat set, and opens read-only), look (the path on another computer the user said yes to: only it is looked at),
// asks (a path on another computer, named or reached by a link, comes back as shareAsk's question), seen (checkLinks'), names (namesUnder's kept),
// mapped (withMapped's, for a phone or a linked machine's window).
export async function resolvePath(text, o) {
  const parsed = parsePath(text); if (!parsed) return null;
  const { file } = parsed, tries = o.look ? [o.look] : file === '~' || file.startsWith('~/') ? [path.join(o.home, file.slice(1))]
    : path.isAbsolute(file) ? [file] : o.bases.filter(Boolean).map((base) => path.resolve(base, file));
  const wide = o.phone || o.far && o.loose(), own = linkFolders(o), reach = (at) => (wide ? withMapped(at, own, o.mapped) : own);
  for (const full of tries) {
    const folders = await reach(full);
    if (!o.look && !inReach(full, folders)) continue;
    try { if (!o.look) await checkNamed(full, folders, { ...o, phone: wide }); }
    catch (error) { const ask = o.asks && error.away ? askFor(text, error.away, o) : null; if (ask) return ask; continue; }
    const real = await realpath(full).catch(() => null);
    const mine = real ? (o.mine ?? []).find((root) => within(root, real)) : undefined;
    if (!real) continue;
    const names = mine ? null : namesUnder(real, o.names);
    if (!mine && (!names || isGuarded(real, undefined, names)) && !(o.own && within(o.own, real))) continue;
    const info = await stat(real).catch(() => null);
    if (!info || !(info.isFile() || info.isDirectory())) continue;
    if ((o.phone || o.far) && outOfReach(real, await reach(real))) continue;
    const view = (o.phone || o.far) && info.isFile() && { view: true };
    const found = { text, real, ...parsed.line && { line: parsed.line }, ...parsed.col && { col: parsed.col }, type: kindOf(real, info.isDirectory()) };
    if (mine) { if (info.isFile() && pathAllowed(path.relative(mine, real).split(path.sep).join('/'))) return { ...found, chat: true, ...view }; continue; }
    if (o.own && within(o.own, real)) {
      const rel = path.relative(o.own, real).split(path.sep).join('/');
      if (!rel || pathAllowed(rel)) return { ...found, rel, project: true, ...view };
    } else if (within(o.workspace, real)) {
      const rel = path.relative(o.workspace, real).split(path.sep).join('/');
      if (!rel || pathAllowed(rel)) return { ...found, rel };
    } else if ((o.phone || o.loose()) && !lockedOn(real, names)) return { ...found, ...view, ...view && o.phone && { save: o.loose() } }; // a locked name nowhere on it
  }
  return o.asks && !o.look ? shareAsk(text, o) : null;
}
