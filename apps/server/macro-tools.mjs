// U11 PR6a: the macro tool of the P9 MCP server (SECURITY.md § Macros, S4). list_macros only reads, so it is allowed under
// the agent lock and during peer help. Adding and running macros as an agent is PR6b's.

export const MACRO_TOOLS = (input) => [
  ['list_macros', 'The macros of this chat\'s project: each one\'s id, name, kind, command or text, preview URL, switches, rev, whether it changed outside P9 (trusted: false), and this chat\'s latest runs as metadata only (state, exit code, times; never their output).', input({})],
];

// Explicit allowlists, so a field the store gains later never reaches an agent unlisted. A run's output tail (and its tmux
// session and pane) stays out: command output can hold secrets, and the agent lock does not stop this read.
const MACRO = ['id', 'name', 'icon', 'kind', 'command', 'text', 'key', 'url', 'setup', 'wait', 'settle', 'stopOnSettle', 'afterTurn', 'openPreview', 'by', 'rev', 'trusted'];
const RUN = ['id', 'macro', 'name', 'trigger', 'state', 'why', 'code', 'started', 'ended'];
const pick = (keys) => (row) => Object.fromEntries(keys.filter((k) => row[k] !== undefined).map((k) => [k, row[k]]));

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
    // The chat may have moved to another project during either read: never hand back the old project's macros.
    if (chat.macroLink.row(conversation)?.project !== row.project) return { error: 'project-changed', detail: 'This chat moved to another project while its macros were read; ask again.' };
    const { runs, refused } = macros.runs(conversation); // refused: no command can run here (macros-need-tmux)
    return { project: record.name, macros: listed.macros.map(pick(MACRO)), ...(listed.damaged && { damaged: true, detail: 'macros.json holds entries P9 cannot read; P9 saves nothing over it until it is fixed.' }), runs: (runs ?? []).map(pick(RUN)), ...(refused && { refused }) };
  }
  return { list_macros: (_args, conversation) => list(conversation) };
}
