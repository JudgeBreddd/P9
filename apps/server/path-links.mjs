// Clickable file paths in chat (F10 b): the one resolver for a path an agent wrote. A path is looked for against the chat's
// folder, then its project's folder (an absolute path and ~/ as they are), taken to its real path, and kept only when it
// exists and the chat's own reads could reach it: inside the workspace (no locked name, no P9 folder), in the chat's In P9
// project files, or anywhere else only in Unrestricted mode, P9's own folders never. The same call answers a click again.
import path from 'node:path';
import { realpath, stat } from 'node:fs/promises';
import { pathAllowed, isGuarded, lockedName } from '../../packages/files/index.mjs';
import { DEVICE, portableName } from './mission-fields.mjs';

export const MAX_PATHS = 100;
// Documents and media a default app only shows or plays: the only kinds a click hands to another app. Formats that can
// carry macros (doc, xls, ppt, docm...) are left out. Everything else that is not a picture, svg or pdf is 'text' and opens
// in P9's editor (a binary one shows as not readable), so a script type nobody listed never reaches an app that runs it.
const DOCUMENT = /^(docx|xlsx|pptx|odt|ods|odp|odg|rtf|epub|mp3|wav|ogg|oga|flac|m4a|aac|opus|mp4|m4v|webm|mkv|mov|avi|ttf|otf|woff2?|zip|7z|tar|gz|tgz|bz2|xz)$/;
const IMAGE = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp']);
// What a click does with it: image and svg show as pictures, pdf in P9's viewer, a folder in the file list, a listed
// document or media file in the default app of the device that clicked, and anything else as words in the editor.
export function kindOf(file, isDirectory) {
  if (isDirectory) return 'dir';
  const name = path.basename(file).toLowerCase(), ext = name.includes('.') ? name.split('.').pop() : name;
  return IMAGE.has(ext) ? 'image' : ext === 'svg' ? 'svg' : ext === 'pdf' ? 'pdf' : DOCUMENT.test(ext) ? 'other' : 'text';
}
// The name desktop main saves a server file's copy under (main.mjs fromServer), or null: the server's name and kind are
// only its word, so the kind is worked out here again from the name, and a name Windows cannot hold (report 10:30.pdf,
// what?.docx) is saved with _ for each such character and a leading dot, and with _ in front of a device name (con.pdf).
export function copyName(name, type) {
  const clean = typeof name === 'string' ? path.basename(name).replace(/[\x00-\x1f\x7f\\/:*?"<>|]/g, '_').replace(/^\./, '_').replace(DEVICE, '_$&') : '';
  return (type === 'pdf' || type === 'other') && portableName(clean) && kindOf(clean) === type ? clean : null;
}
// "src/a.mjs:12:3" -> the path and its line and column; a web link, an empty or over-long string, or a NUL is no path.
export function parsePath(text) {
  if (typeof text !== 'string' || !text || text.length > 1024 || text.includes('\0') || /^[a-z][a-z0-9+.-]*:\/\//i.test(text)) return null;
  const m = /^(.*?)(?::(\d{1,7})(?::(\d{1,5}))?)?$/.exec(text.trim());
  const file = m[1].replace(/[.,;)]+$/, '');
  return file ? { file, ...(m[2] && { line: Number(m[2]) }), ...(m[3] && { col: Number(m[3]) }) } : null;
}
const within = (parent, child) => { const r = path.relative(parent, child); return !r || (r !== '..' && !r.startsWith('..' + path.sep) && !path.isAbsolute(r)); };
// o: workspace (its real path), home, loose() (Unrestricted mode), bases (the chat's folder, then its project's, absolute),
// own (the chat's In P9 project files folder, or null).
export async function resolvePath(text, o) {
  const parsed = parsePath(text); if (!parsed) return null;
  const { file } = parsed, tries = file === '~' || file.startsWith('~/') ? [path.join(o.home, file.slice(1))]
    : path.isAbsolute(file) ? [file] : o.bases.filter(Boolean).map((base) => path.resolve(base, file));
  for (const full of tries) {
    const real = await realpath(full).catch(() => null);
    if (!real || isGuarded(real) && !(o.own && within(o.own, real))) continue;
    const info = await stat(real).catch(() => null);
    if (!info || !(info.isFile() || info.isDirectory())) continue;
    const found = { text, real, ...parsed.line && { line: parsed.line }, ...parsed.col && { col: parsed.col }, type: kindOf(real, info.isDirectory()) };
    if (o.own && within(o.own, real)) {
      const rel = path.relative(o.own, real).split(path.sep).join('/');
      if (!rel || pathAllowed(rel)) return { ...found, rel, project: true };
    } else if (within(o.workspace, real)) {
      const rel = path.relative(o.workspace, real).split(path.sep).join('/');
      if (!rel || pathAllowed(rel)) return { ...found, rel };
    } else if (o.loose() && !real.split(path.sep).some((part) => part && lockedName(part))) return found; // a locked name nowhere on it
  }
  return null;
}
