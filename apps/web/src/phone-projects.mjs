// N1 point 12: the phone's chat list groups by project, as the desktop's left panel does (panel.mjs): one section per
// project in the order they were made, then Chats for the rest. A chat's project is the daemon's id (GET /chat's
// project), never its folder; an id not in the list, or an archived project, puts the chat in Chats. Archived chats are
// not listed. phone.ts keeps its rows and section look; this only decides the sections.
import { nested } from './panel.mjs';
let projects = [];
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
// GET /projects on the phone's own listener. A failed read keeps the last good list rather than wiping it.
export const loadPhoneProjects = (request) => request('/projects').then((r) => { projects = (r.projects ?? []).filter((p) => !p.archived); }, () => {});
// listed: which chats the list shows at all; section(label, rows, project, folded): phone.ts's heading and rows. A project's
// section is drawn with no chats too (O210: its heading opens its sprints, and a prepared sprint may have no chat yet);
// Chats is '' when it has none. rows are the desktop's (panel.mjs nested): { s, depth } per chat, a worker under the
// chat that started it, and { fold } rows for a group of more than three. opened: the reader's own Show/Hide per group;
// cur: the chat on screen, never folded away. A folded project keeps only the groups holding a chat that waits on the
// reader or is pinned, so a chat that needs you is never hidden.
export function phoneSections(conversations, listed, section, { folded = new Set(), opened = {}, cur = [] } = {}) {
  const shown = conversations.filter((c) => !c.archived && listed(c)), ids = new Set(projects.map((p) => p.id));
  const tree = (chats) => nested(chats.map((c) => ({ ...c, pending: c.waiting })), opened, cur);
  return projects.map((p) => { const rows = tree(shown.filter((c) => c.project === p.id)), shut = folded.has(p.id);
    return section(esc(p.name), shut ? held(rows) : rows, p.id, shut); }).join('')
    + section('Chats', tree(shown.filter((c) => !ids.has(c.project))));
}
const held = (rows) => { const out = []; let group = [];
  const flush = () => { if (group.some((e) => e.s?.pending || e.s?.pinned)) out.push(...group); group = []; };
  for (const e of rows) { if (e.s && e.depth === 0) flush(); group.push(e); }
  flush(); return out; };
export const projectName = (id) => projects.find((p) => p.id === id)?.name ?? '';
// Active only when confirmed in the last good non-archived /projects list.
export const projectActive = (id) => projects.some((p) => p.id === id);
// O210 (plan A): a sprint's state on the phone's project sheet, and what its one button asks for. Start and Close stay
// presses on the desktop (SECURITY.md § Start sprint, § Close sprint): the phone asks an agent of the project, which asks
// the user in the chat (start_sprint, close_sprint). A closed sprint asks for nothing.
export const sprintAsk = (s) => s.closed ? null : s.prep || !s.started ? 'start' : 'close';
export const askText = (s, ask) => `${ask === 'start' ? 'Start' : 'Close'} the sprint "${s.title}" (sprint ${s.lead}) with ${ask}_sprint.`;
// The chat that asks: the project's newest chat that is no sprint's (no parent, not a lead), else none (phone.ts makes one).
export function askingChat(conversations, project, sprints) {
  const leads = new Set(sprints.map((s) => s.lead));
  return conversations.filter((c) => c.project === project && !c.archived && !c.parent && !leads.has(c.id))
    .sort((a, b) => (b.used ?? b.created ?? 0) - (a.used ?? a.created ?? 0))[0]?.id ?? null;
}
