// A section's Quick note and folder lists (round 5a fix, builder 2026-11-30: "Only the backup is clickable? Also need to be
// able to insert files."). Pure, no DOM. Saving goes through P9's own mission noteCreate { root, path, content } (mission.mjs
// notesCreate: a new .md file directly in the section's quick_note folder, never a replace: 409 exists, 413 over 64 KB);
// the path and the words below are P9's (apps/web/src/data-tiles.mjs quickNotePath, quickNoteWords), so a note saved from
// K9 looks the same as one saved from P9. P9 takes .md text only, so "Add a file" takes a text file (.md, .txt) and puts
// its text in the note. Every other file (phase 8; builder 2026-12-01: "Brain dump needs to accept all file types") goes
// through P9's noteAttach { root, path, data } (the draft clone's mission.mjs notesAttach: base64 data, any type, a new
// file directly in the quick_note folder, at most 8 MiB, 409 exists, 413 too-large); a P9 without it gives no answer.

export const QUICK_LIMIT = 64 * 1024; // P9's quick note cap, in bytes

export const quickNotePath = (folder, title) => {
  const name = String(title).replace(/[\x00-\x1f\x7f\\/:*?"<>|#^[\]]/g, ' ').replace(/\s+/g, ' ').trim().replace(/^\.+/, '').slice(0, 100).trim();
  return name ? folder + '/' + name + '.md' : '';
};

export const quickNoteWords = (r, file, qn) => r?.status === 201 ? 'Saved ' + file + '.'
  : r?.body?.error === 'exists' ? 'A note named ' + file.split('/').pop() + ' is already there. Nothing was replaced: change the title.'
    : r?.body?.error === 'no-such-folder' ? 'There is no ' + qn.path + ' folder. Make it, then save again.'
      : r?.body?.error === 'unknown-root' || r?.body?.error === 'root-not-set' ? 'Pick the vault folder in the P9 desktop app first.'
        : r?.body?.error === 'too-large' ? 'The note is over 64 KB. Make it shorter.'
          : r ? 'Not saved (' + (r.body?.error || r.status) + ').' : 'Not saved: no answer from P9.';

// What the note's text becomes: trailing space trimmed, one newline at the end (P9's own save does the same).
export const noteContent = (body) => String(body ?? '').replace(/\s+$/, '') + '\n';

const TEXT_EXT = /\.(md|markdown|txt|text)$/i;
const TEXT_TYPE = /^text\/(plain|markdown|x-markdown)$/i;
export const ATTACH_LIMIT = 8 * 1024 * 1024; // P9's noteAttach cap, in bytes
// A file picked or dropped: { ok: true, title } when it is a small text file whose text can go into the note (or be kept
// as a file, when the note already took one), { ok: true } for any other file, kept as it is,
// else { ok: false, why } (a sentence: empty, which is also what a dropped folder looks like, or over 8 MB).
export function fileForNote({ name = '', type = '', size = 0 } = {}) {
  if (!size) return { ok: false, why: `${name || 'That file'} is empty (or a folder). Nothing was sent.` };
  if (size > ATTACH_LIMIT) return { ok: false, why: `${name} is over 8 MB, more than P9 keeps from here. Put it in the folder by hand.` };
  if ((TEXT_EXT.test(name) || TEXT_TYPE.test(type)) && size <= QUICK_LIMIT) return { ok: true, title: String(name).replace(/\.[^.]+$/, '') || 'Note' };
  return { ok: true };
}

// Where a kept file goes: its own name in the quick note folder, cleaned like a note title, the ending (if any) kept
// in lower case, at most 103 characters like P9's quick note names. A name Windows keeps for a device (CON, nul, com1...)
// gets a '_' right after the device word (con.tar.gz -> con_.tar.gz, as Windows reads only the part before the first
// dot); dots and spaces at the end are dropped (P9 refuses both). Control characters and line breaks (a name may hold
// a newline on Linux) become spaces first. '' when nothing is left of the name.
export const DEVICE = /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(?=\s*(\.|$))/i;
export const attachPath = (folder, fileName) => {
  const m = String(fileName).replace(/[\x00-\x1f\x7f\u0085\u2028\u2029]/g, ' ').match(/^(.*?)(\.[A-Za-z0-9]+)?$/);
  if (!m) return '';
  const ext = (m[2] ?? '').toLowerCase();
  let base = m[1].replace(/[\\/:*?"<>|#^[\]]/g, ' ').replace(/\s+/g, ' ').trim().replace(/^\.+/, '').replace(DEVICE, '$1_');
  base = base.slice(0, 103 - ext.length).replace(/[. ]+$/, '');
  return base ? folder + '/' + base + ext : '';
};

export const attachWords = (r, file, qn) => {
  const name = file.split('/').pop();
  return r?.status === 201 ? 'Saved ' + name + ' to ' + qn.path + '.'
    : r?.body?.error === 'exists' ? 'A file named ' + name + ' is already there. Nothing was replaced: rename it, then add it again.'
      : r?.body?.error === 'too-large' ? name + ' is over 8 MB. Put it in the folder by hand.'
        : r?.body?.error === 'no-such-folder' ? 'There is no ' + qn.path + ' folder. Make it, then add the file again.'
          : r?.body?.error === 'unknown-root' || r?.body?.error === 'root-not-set' ? 'Pick the vault folder in the P9 desktop app first.'
            : r?.body?.error === 'desktop-only' ? 'Files are added from the P9 desktop app; put ' + name + ' in ' + qn.path + ' there.'
            : r?.body?.error === 'request-refused' ? 'P9 did not take the name ' + name + '. Rename it, then add it again.'
              : r ? 'Not saved (' + (r.body?.error || r.status) + ').'
                : 'Not saved: P9 did not answer. This P9 may not keep files from here yet; put it in the folder by hand.';
};

// A File's bytes as base64, in pieces so a big photo does not overflow the call stack.
export async function fileBase64(file) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  let out = '';
  for (let i = 0; i < bytes.length; i += 0x8000) out += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(out);
}
// The note after a file's text is added: below what is already typed, with a blank line between.
export const withFileText = (body, text) => (String(body ?? '').trim() ? String(body).replace(/\s+$/, '') + '\n\n' : '') + String(text ?? '');

// A file in a folder list that K9 can show as text (P9's folderFile reads it as text).
export const readable = (path) => /\.(md|markdown|txt|text|json|csv|log|ya?ml)$/i.test(String(path));
