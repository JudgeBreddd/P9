// Folder archive (phase 8, Ideas Archive with Undo). A folder list whose space entry names an archive subfolder
// (P9's folder field archive, e.g. ideas with archive _archive) gets an Archive button on each file directly in it.
// The press sends p9.mission('folderArchive', { id, path }); P9 moves the file into the subfolder and never replaces a
// name already there. Undo sends { id, path: <the moved path>, back: true }. Pure: no DOM, no bridge.

// A file row can be archived: the list has an archive, P9 marked the file archive: true (folderFiles does so only for a
// file directly in the folder, and folderArchive moves only those), and its name, relative to the folder, has no '/', so
// a file already in the archive or in another subfolder gets no button.
export const archivable = (f, file) => typeof f?.archive === 'string' && Boolean(f.archive) && file?.archive === true
  && typeof file?.name === 'string' && Boolean(file.name) && !file.name.includes('/') && !file.name.startsWith('.');

const why = (r) => r?.body?.error || r?.status || 'no answer';

// What to say after an Archive (back = false) or an Undo (back = true) press. ok = it moved; undo = the path Undo sends.
export function archiveWords(r, name, box, back = false) {
  if (r?.status === 200 && typeof r.body?.path === 'string') {
    return back ? { ok: true, text: `${name} is back in the list.` }
      : { ok: true, text: `Archived ${name} (moved to ${box}).`, undo: r.body.path };
  }
  if (!r) return { ok: false, text: 'P9 did not answer, so nothing moved. This P9 may not have Archive yet.' };
  if (r.status === 409) return { ok: false, text: back ? `The list already has a file named ${name}, so it stayed in ${box}.` : `${box} already has a file named ${name}, so nothing moved.` };
  if (r.status === 404 && typeof r.body?.movedBack === 'string') return { ok: false, text: `${name} changed on disk while it moved, so nothing moved. The file is back in the list as ${r.body.movedBack}.` };
  if (r.status === 404 && r.body?.undoFailed === true) return { ok: false, text: `${name} changed on disk while it moved and could not be put back, so it may be ${back ? 'back in the list' : `in ${box}`}. The list is read again.` };
  if (r.status === 404) return { ok: false, text: `${name} is not where it was any more, so nothing moved. The list is read again.` };
  if (r.status === 403 && r.body?.error === 'no-archive') return { ok: false, text: 'This list has no archive folder in the space, so nothing moved.' };
  return { ok: false, text: `P9 refused it (${why(r)}), so nothing moved.` };
}
