// N1 point 12: the phone's chat list groups by project, as the desktop's left panel does: one section per
// project in the order they were made, then Chats for the rest. A chat's project is the daemon's id (GET /chat's
// project), never its folder; an id not in the list, or an archived project, puts the chat in Chats. Archived chats are
// not listed. /next keeps its rows and section look; this only decides the sections.
let projects = [];
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
// GET /projects on the phone's own listener. A failed read keeps the last good list rather than wiping it.
export const loadPhoneProjects = (request) => request('/projects').then((r) => { projects = (r.projects ?? []).filter((p) => !p.archived); }, () => {});
// listed: which chats the list shows at all; section(label, items, project): the caller's heading and rows. A project's
// section is drawn with no chats too (O210: its heading opens its sprints, and a prepared sprint may have no chat yet);
// Chats is '' when it has none.
export function phoneSections(conversations, listed, section) {
  const shown = conversations.filter((c) => !c.archived && listed(c)), ids = new Set(projects.map((p) => p.id));
  return projects.map((p) => section(esc(p.name), shown.filter((c) => c.project === p.id), p.id)).join('')
    + section('Chats', shown.filter((c) => !ids.has(c.project)));
}
export const projectName = (id) => projects.find((p) => p.id === id)?.name ?? '';
// Active only when confirmed in the last good non-archived /projects list.
export const projectActive = (id) => projects.some((p) => p.id === id);
