// U11 PR6a: the macro tool of the P9 MCP server (SECURITY.md § Macros, S4). list_macros only reads, so it is allowed under
// the agent lock and during peer help. Adding and running macros as an agent is PR6b's.

export const MACRO_TOOLS = (input) => [
  ['list_macros', 'The macros of this chat\'s project: each one\'s id, name, kind, command or text, preview URL, switches, rev, whether it changed outside P9 (trusted: false), with this chat\'s latest runs.', input({})],
];

// chat: chat.mjs's (macroLink, projects). macros: macros.mjs's store.
export function createMacroTools({ chat, macros }) {
  async function list(conversation) {
    const row = chat.macroLink.row(conversation);
    if (!row) return { error: 'unknown-conversation' };
    if (!row.project) return { error: 'no-project', detail: 'This chat is in no project, so it has no macros.' };
    const record = await chat.projects.record(row.project);
    if (!record) return { error: 'unknown-project' };
    const { status: _, ...listed } = await macros.list(row.project);
    if (listed.error) return listed;
    const { runs, refused } = macros.runs(conversation); // refused: no command can run here (macros-need-tmux)
    return { project: record.name, macros: listed.macros, ...(listed.damaged && { damaged: true, detail: 'macros.json holds entries P9 cannot read; P9 saves nothing over it until it is fixed.' }), runs: runs ?? [], ...(refused && { refused }) };
  }
  return { list_macros: (_args, conversation) => list(conversation) };
}
