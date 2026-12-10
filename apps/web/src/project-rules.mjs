// /next's New project dialog's words and checks (next/new-project.tsx), the same as the old screen's (projects-view.mjs).
// The old screen keeps its own copy: importing this from there makes a shared chunk whose entry in the startup preload
// list costs startup bytes. Change a word in both. The daemon checks again on create (apps/server/projects.mjs); these say why first.
// daemon-outdated: a remote P9 older than this app answered a route it does not have (scripts/teh.mjs failedReply: its plain-text 404).
export const ERR = { 'daemon-outdated': 'The P9 on this server is older than this app and cannot do that yet. Update P9 on the server, then try again.', 'folder-exists': 'A folder with that name is already there. Change the name or the parent.', 'folder-refused': 'P9 can\'t use that folder. Pick another.',
  'file-exists': 'A file with that name is already added.', 'source-refused': 'P9 clones only from an https:// or ssh:// address, or user@host:path. Check the address.', 'too-many-files': 'This project has the most files it can hold (200).', 'request-refused': 'P9 refused that. Check the name and try again.', 'unknown-conversation': 'That chat is no longer there.',
  'locating': 'This project is being changed right now (a new folder, its settings, or a macro starting). Try again in a moment.' };
export const where = f => f === '' ? 'Workspace' : f;
export const slug = s => s.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'project';

// What to send for the dialog's choice: { work } or { why } (no name: back to the name, else to the folder pick).
export function newProjectWork({ name, where: w, linked, parent }) {
  if (!name) return { why: 'Give the project a name.' };
  if (w === 'linked' && linked === undefined) return { why: 'Pick the folder first.' };
  return { work: w === 'p9' ? { kind: 'p9' } : w === 'linked' ? { kind: 'linked', folder: linked } : { kind: 'new', parent, name: slug(name) } };
}
// The offer to add the chats already started in the picked folder, named newest first: up to 3, then "and N more".
export function startedLabel(offer) {
  const n = offer.length, t = offer.map(c => `“${c.title || 'Untitled chat'}”`), names = n > 3 ? `${t.slice(0, 3).join(', ')} and ${n - 3} more` : n > 1 ? `${t.slice(0, -1).join(', ')} and ${t[n - 1]}` : t[0];
  return `${n} chat${n > 1 ? 's were' : ' was'} started in this folder: ${names}. Add ${n > 1 ? 'them' : 'it'} to the project?`;
}
// Two projects may share one folder; the dialog names the others ('' for none).
export const sharedLine = others => others.length ? `${others.map(p => p.name).join(', ')} already use${others.length > 1 ? '' : 's'} this folder. Two projects can share one.` : '';
// Made, but some offered chats could not be moved (gone since the offer). how: where to move them by hand.
export const leftLine = (name, left, why, how) => `“${name}” is made, but ${left} chat${left > 1 ? 's' : ''} could not be added. ${ERR[why] || 'P9 refused the move (' + why + ').'}${why === 'unknown-conversation' ? '' : ` ${how(left > 1 ? 'them' : 'it')}`}`;
