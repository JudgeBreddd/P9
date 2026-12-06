// Clickable file paths in chat (F10 b): the one resolver for a path an agent wrote. A path is looked for against the chat's
// folder, then its project's folder (an absolute path and ~/ as they are), taken to its real path, and kept only when it
// exists and the chat's own reads could reach it: inside the workspace (no locked name, no P9 folder), in the chat's In P9
// project files, or anywhere else only in Unrestricted mode, P9's own folders never. The same call answers a click again.
import path from 'node:path';
import { realpath, stat } from 'node:fs/promises';
import { pathAllowed, isGuarded, lockedName } from '../../packages/files/index.mjs';

export const MAX_PATHS = 100;
const TEXT = new Set(['txt', 'md', 'markdown', 'mdx', 'json', 'jsonl', 'yml', 'yaml', 'toml', 'ini', 'cfg', 'conf', 'env', 'csv', 'tsv', 'log', 'xml', 'html',
  'htm', 'css', 'scss', 'less', 'js', 'mjs', 'cjs', 'jsx', 'ts', 'tsx', 'mts', 'cts', 'vue', 'svelte', 'py', 'pyi', 'rb', 'go', 'rs', 'java', 'kt', 'kts',
  'swift', 'c', 'h', 'cc', 'cpp', 'hpp', 'cs', 'php', 'lua', 'pl', 'r', 'sql', 'sh', 'bash', 'zsh', 'fish', 'ps1', 'psm1', 'bat', 'cmd', 'dockerfile',
  'gitignore', 'gitattributes', 'editorconfig', 'lock', 'service', 'timer', 'tf', 'gradle', 'properties', 'tex', 'rst', 'adoc', 'patch', 'diff']);
const IMAGE = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp']);
// A program's kind (reopened F10 b): never handed to a default app, which would run it; it is 'text', so a click opens its
// words in the editor (a binary one shows as not readable). Desktop main checks this list again, with the executable bit.
export const PROGRAM = /\.(exe|com|scr|msi|msix|msp|appx|appxbundle|lnk|url|pif|hta|cpl|msc|jar|vbs|vbe|vb|jse|ws|wsf|wsh|wsc|sct|chm|hlp|application|appref-ms|gadget|xll|ppkg|settingcontent-ms|msu|mst|cab|diagcab|reg|inf|scf|app|command|pkg|dmg|appimage|desktop|deb|rpm|run|bin|flatpak|snap|apk|elf|so|dll|dylib|o|out|iso|img)$/i;
// What a click does with it: text opens in the Files pane's editor (scripts and programs too: never run), image and svg show
// as pictures, pdf in P9's viewer, a folder in the file list, anything else on the device that clicked.
export function kindOf(file, isDirectory) {
  if (isDirectory) return 'dir';
  const name = path.basename(file).toLowerCase(), ext = name.includes('.') ? name.split('.').pop() : name;
  return IMAGE.has(ext) ? 'image' : ext === 'svg' ? 'svg' : ext === 'pdf' ? 'pdf' : TEXT.has(ext) || !name.includes('.') || PROGRAM.test(name) ? 'text' : 'other';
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
