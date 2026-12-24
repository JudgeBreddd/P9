// Which of a chat's files P9 can show, and the path of each inside the workspace.
// #619 r1 #5: a backslash is a separator only on Windows: the workspace the daemon reports is a drive or UNC path (before it is
// known, any path not starting with '/'). A Linux name may hold a literal backslash, which stays.
const WIN = /^([A-Za-z]:[\\/]|\\\\)/;
export const fwd = (p, CF) => (CF?.ws ? WIN.test(CF.ws) : !String(p).startsWith('/')) ? String(p).replace(/\\/g, '/') : String(p);
// An agent's file path as a workspace path ('proj/notes.md'), or null outside the workspace (or while its path is not known
// yet). A relative path is from the chat's folder.
const ABS = /^(\/|[A-Za-z]:[\\/])/;
// Absolute is ABS on the path as written, as Open in Dev's own test: a chat moved from Windows, shown on a Linux daemon, has
// drive paths that are outside this workspace (no button), never a relative name under the chat's folder.
export function wsPath(CF, p, folder) {
  const abs = ABS.test(p) || WIN.test(p); p = fwd(p, CF); const ws = CF.ws && fwd(CF.ws, CF).replace(/\/$/, '');
  const rel = abs ? (ws && p.startsWith(ws + '/') ? p.slice(ws.length + 1) : null) : (folder ? folder + '/' : '') + p;
  const parts = rel?.split('/').filter(x => x && x !== '.');
  return !parts?.length || parts.includes('..') ? null : parts.join('/');
}
// MC-14: what the newest write did. A file this chat created and then edited says so with the count of later edits, instead of
// "Created" forever; one edited by more than one call says how many.
// Counted from the newest create or delete, so a file deleted and written again counts only what came after.
export function kindOf(ws) {
  const i = ws.findLastIndex(w => w.created || w.deleted), after = ws.length - 1 - i;
  if (i >= 0 && ws[i].deleted && !after) return 'Deleted';
  if (i >= 0 && ws[i].created) return after ? `Created, edited ×${after}` : 'Created';
  return after > 1 ? `Edited ×${after}` : 'Edited';
}
// MC-13: the lines added and removed, summed over the file's writes in this chat (the + and - rows of each write's line diff).
// ponytail: each write's diff is kept to 2,000 rows (editFiles), so a bigger change counts only those; a Write over an existing
// file with no diff counts every line as added.
export function linesOf(ws) {
  let add = 0, del = 0;
  for (const w of ws) for (const [k] of w.diff ?? []) k === 'add' ? add++ : k === 'del' && del++;
  return { add, del };
}

// The diffs of a file's writes as one text, oldest first (the old screen's panel and /next's Changes tab both show it).
export const diffText = edits => edits.map((rows, i) => (edits.length > 1 ? `@@ Edit ${i + 1} of ${edits.length} @@\n` : '')
  + (rows?.length ? rows.map(([k, l]) => (k === 'file' || k === 'hunk' ? '' : k === 'add' ? '+ ' : k === 'del' ? '- ' : '  ') + l).join('\n') : 'No diff was recorded for this edit.')).join('\n\n');
// Create PR's message (both screens): the Changes list as one JSON array, so quotes, commas and newlines in names are kept and
// no line of it starts with ```.
export const prText = files => 'Create a pull request for the files this chat changed, listed below as JSON: path, from (a renamed file\'s old path) and deleted. '
  + 'First check each repository for staged files not in the list and unpushed commits: if there are any, name them, ask me whether to include them and wait. '
  + 'Then commit only these files on a new branch, push it and open the pull request, one per repository. Reply with the links.\n'
  + '```json\n' + JSON.stringify(files.map(f => ({ path: f.path, from: f.from || undefined, deleted: f.deleted || undefined })), null, 1) + '\n```';
