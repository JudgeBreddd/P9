// A sprint's state on the phone's project sheet, and what its one button asks for. Start and Close stay
// presses on the desktop (SECURITY.md § Start sprint, § Close sprint): the phone asks an agent of the project, which asks
// the user in the chat (start_sprint, close_sprint). A closed sprint asks for nothing.
export const sprintAsk = (s) => s.closed ? null : s.prep || !s.started ? 'start' : 'close';
export const askText = (s, ask) => `${ask === 'start' ? 'Start' : 'Close'} the sprint "${s.title}" (sprint ${s.lead}) with ${ask}_sprint.`;
// The chat that asks: the project's newest chat that is no sprint's (no parent, not a lead), else none.
export function askingChat(conversations, project, sprints) {
  const leads = new Set(sprints.map((s) => s.lead));
  return conversations.filter((c) => c.project === project && !c.archived && !c.parent && !leads.has(c.id))
    .sort((a, b) => (b.used ?? b.created ?? 0) - (a.used ?? a.created ?? 0))[0]?.id ?? null;
}
