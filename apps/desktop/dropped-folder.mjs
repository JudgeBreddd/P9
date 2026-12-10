import { stat } from 'node:fs/promises';
import path from 'node:path';

// A folder dropped on a chat (preload droppedFolder): the path Electron read off the drop, checked here before the page
// gets it back. Nothing inside the folder is read. remote: the chats run on a server, where this computer's path means
// nothing. A line break in the name would split the box's "Folder: <path>" line, so it is refused. A link to a folder counts as the folder (the agent reads through it the same way).
export async function droppedFolder(p, remote) {
  if (remote) return { error: 'remote' };
  if (typeof p !== 'string' || !p || /[\0\r\n]/.test(p) || !path.isAbsolute(p)) return { error: 'no-path' };
  const s = await stat(p).catch(() => null);
  if (!s) return { error: 'missing' };
  if (!s.isDirectory()) return { error: 'not-folder' };
  return { path: p, name: path.basename(p) };
}
