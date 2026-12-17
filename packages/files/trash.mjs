// The system trash on Linux (the freedesktop.org Trash spec), where Dolphin, Nautilus and VS Code put what they delete:
// $XDG_DATA_HOME/Trash for an item on the home folder's drive, else <the drive's top>/.Trash-<uid>. Each item is
// files/<name> with info/<name>.trashinfo (its old path and when), so the file manager lists it and can put it back.
import { lstat, mkdir, open, realpath, stat, unlink } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

// The top of the drive holding abs: the highest folder above it still on the same device.
// ponytail: by device number, not /proc/self/mountinfo, so a bind mount reads as its drive's top; a move there that
// fails with EXDEV falls back to the recovery folder.
export async function topdirOf(abs, statOf = stat) {
  let dir = path.dirname(abs);
  const dev = (await statOf(dir)).dev;
  while (dir !== path.dirname(dir) && (await statOf(path.dirname(dir))).dev === dev) dir = path.dirname(dir);
  return dir;
}

// Which trash abs goes to: { dir, home } (home: the home trash, made with its parents; else a drive's own .Trash-<uid>).
export async function trashFor(abs, { dataHome = dataHomeOf(), uid = process.getuid(), statOf = stat } = {}) {
  const home = await statOf(dataHome).catch(() => null);
  if (home && home.dev === (await statOf(path.dirname(abs))).dev) return { dir: path.join(dataHome, 'Trash'), home: true };
  return { dir: path.join(await topdirOf(abs, statOf), '.Trash-' + uid), home: false };
}
const dataHomeOf = () => (path.isAbsolute(process.env.XDG_DATA_HOME ?? '') ? process.env.XDG_DATA_HOME : path.join(os.homedir(), '.local', 'share'));

// The trash for abs, made when missing (owner-only), as the real paths of its files and info folders. A drive's
// .Trash-<uid> must be a real folder of this user, never a link (the spec's check). Throws when there is none to use
// (a read-only drive, a folder that cannot be made); the caller then keeps the item in P9's recovery folder.
export async function openTrash(abs, options = {}) {
  const dataHome = options.dataHome ?? dataHomeOf(), uid = options.uid ?? process.getuid();
  await mkdir(dataHome, { recursive: true, mode: 0o700 });
  const { dir, home } = await trashFor(abs, { ...options, dataHome, uid });
  await mkdir(dir, { recursive: home, mode: 0o700 }).catch((error) => { if (error.code !== 'EEXIST') throw error; });
  if (!home) {
    const own = await lstat(dir);
    if (!own.isDirectory() || own.uid !== uid) throw Object.assign(new Error('trash-not-ours'), { code: 'EACCES' });
  }
  const [files, info] = await Promise.all(['files', 'info'].map(async (part) => {
    await mkdir(path.join(dir, part), { mode: 0o700 }).catch((error) => { if (error.code !== 'EEXIST') throw error; });
    return realpath(path.join(dir, part));
  }));
  return { files, info };
}

// Local time, as the spec's DeletionDate: YYYY-MM-DDThh:mm:ss.
const local = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}T`
  + [d.getHours(), d.getMinutes(), d.getSeconds()].map((n) => String(n).padStart(2, '0')).join(':');

// Puts abs in the trash: info/<name>.trashinfo is written first and create-only, then move(trash.files, name) moves the
// item (the caller's checked rename). A taken name tries name.2, name.3 and on; a failed move takes its .trashinfo back.
// Returns the name it has in the trash.
export async function intoTrash(abs, trash, move, now = new Date()) {
  // The name with ".trashinfo" and a ".<n>" fits the 255 bytes a name may have, cut a whole character at a time.
  const chars = [...path.basename(abs)];
  while (Buffer.byteLength(chars.join('')) > 255 - '.trashinfo'.length - 4) chars.pop();
  const base = chars.join(''), text = `[Trash Info]\nPath=${abs.split('/').map(encodeURIComponent).join('/')}\nDeletionDate=${local(now)}\n`;
  for (let n = 1; n < 1000; n++) {
    const name = n === 1 ? base : base + '.' + n, info = path.join(trash.info, name + '.trashinfo');
    let file;
    try { file = await open(info, 'wx', 0o600); } catch (error) { if (error.code === 'EEXIST') continue; throw error; }
    try { await file.writeFile(text); await file.sync(); } catch (error) { await file.close(); await unlink(info).catch(() => {}); throw error; }
    await file.close();
    try { await move(trash.files, name); return name; }
    catch (error) { await unlink(info).catch(() => {}); if (error.code !== 'EEXIST') throw error; }
  }
  throw Object.assign(new Error('trash names taken'), { code: 'EEXIST' });
}
