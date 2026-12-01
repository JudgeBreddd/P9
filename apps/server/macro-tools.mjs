// U11 PR6: the macro tools of the P9 MCP server (SECURITY.md § Macros, S4). list_macros reads; add_macro and run_macro
// follow run_script's rules: refused while the agent lock is on, the user allows each one in the chat first (Unrestricted
// acts without asking), the approval shows the whole macro, never cut, and what runs or is saved is what the user saw.
import { randomUUID } from 'node:crypto';
import { macroError } from './macros.mjs';

const WAIT_MS = 45_000; // as run_script's: under the agents' 60 s MCP call limit
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const LIVE = ['starting', 'running', 'ending'];
// Every switch, as the form and card name it. A switch a stored entry has that is not listed here would still show (by key).
const SWITCHES = { setup: 'Run on chat start', wait: 'Wait for it before the first turn', settle: 'Run when the chat settles',
  stopOnSettle: 'Stop when the chat settles', afterTurn: 'Run after each turn', openPreview: 'Open preview on run' };

export const MACRO_TOOLS = (input) => {
  const id = { type: 'string', description: 'A macro id from list_macros.' };
  return [
    ['list_macros', 'The macros of this chat\'s project: each one\'s id, name, kind, command or text, preview URL, switches, rev, whether it changed outside P9 (trusted: false) and who added it (by), with this chat\'s latest runs.', input({})],
    ['add_macro', 'Add a macro to this chat\'s project. Refused while the agent lock or File protection is on; with both off (Unrestricted) it is added at once. It shows with an "added by an agent" mark. '
      + 'Refused too when settle is taken by another macro (the user moves it in the macro form). A key and the other switches are the user\'s to set in the form.',
    input({ name: { type: 'string', maxLength: 60, description: 'One line.' }, kind: { type: 'string', enum: ['command', 'prompt'] },
      command: { type: 'string', maxLength: 4000, description: 'kind command: run with the user\'s shell in the chat\'s folder.' },
      text: { type: 'string', maxLength: 4000, description: 'kind prompt: sent to the chat when the user clicks it.' },
      icon: { type: 'string', description: 'Optional: a-z 0-9 -, at most 40.' },
      url: { type: 'string', description: 'Optional preview address, http(s) on localhost, 127.0.0.1 or [::1]. Command macros only.' },
      settle: { type: 'boolean', description: SWITCHES.settle + ': when the chat is stopped, archived or deleted. One macro per project.' },
      openPreview: { type: 'boolean', description: SWITCHES.openPreview + '. Needs url.' } }, ['name', 'kind'])],
    ['run_macro', 'Run a command macro of this chat\'s project in this chat\'s folder, after the user allows it in this chat. Waits up to 45 s for it to end and returns its state, exit code and the end of its output. '
      + 'A macro changed after the user allowed it does not run: call again to ask with what it holds now.', input({ id }, ['id'])],
  ];
};

// The macro as the user approves it: every field that changes what it does, each on its own line, nothing cut.
const shown = (m) => [
  m.kind === 'command' ? 'Command: ' + JSON.stringify(m.command) : 'Prompt: ' + JSON.stringify(m.text),
  ...(m.url !== undefined ? ['Preview URL: ' + JSON.stringify(m.url)] : []),
  'Switches: ' + [...new Set(['settle', 'openPreview', ...Object.keys(SWITCHES).filter((k) => m[k])])].map((k) => SWITCHES[k] + ': ' + (m[k] ? 'on' : 'off')).join('; '),
].join('\n');
// The approval is refused rather than cut (run_script's rule): over this the user could not read it all.
const TOO_LONG = 5000;
const ADDS = ['name', 'kind', 'command', 'text', 'icon', 'url', 'settle', 'openPreview'];

// chat: chat.mjs's (lock, loose, approve, macroLink, projects). macros: macros.mjs's store. protection: File protection's state.
export function createMacroTools({ chat, macros, allowed, protection }) {
  const at = (conversation) => chat.macroLink.row(conversation);
  const projectOf = async (conversation) => {
    const row = at(conversation);
    if (!row) return { error: 'unknown-conversation' };
    if (!row.project) return { error: 'no-project', detail: 'This chat is in no project, so it has no macros.' };
    const record = await chat.projects.record(row.project);
    return record ? { row, record } : { error: 'unknown-project' };
  };
  const failed = ({ status: _, ...rest }) => rest;
  const ask = (conversation, title, signal) => allowed(conversation, { toolCallId: 'p9-mcp-' + randomUUID(), title, kind: 'execute' }, signal);

  async function list(conversation) {
    const found = await projectOf(conversation);
    if (found.error) return found;
    const listed = await macros.list(found.row.project);
    if (listed.error) return failed(listed);
    const { runs, refused } = macros.runs(conversation); // refused: no command can run here (macros-need-tmux)
    return { project: found.record.name, macros: listed.macros, ...(listed.damaged && { damaged: true, detail: 'macros.json holds entries P9 cannot read; P9 saves nothing over it until it is fixed.' }), runs: runs ?? [], ...(refused && { refused }) };
  }

  async function add(conversation, args, signal) {
    if (chat.lock(conversation).on) return { error: 'agent-lock-on' };
    // Only the fields the tool lists: a key, or a switch such as setup or afterTurn, is the user's to set in the form.
    const extra = Object.keys(Object(args)).filter((k) => !ADDS.includes(k));
    if (extra.length) return { error: 'request-refused', detail: 'add_macro takes only ' + ADDS.join(', ') + '; not ' + extra.join(', ') + '. The user sets the rest in the macro form.' };
    if (protection()) return { error: 'file-protection-on', detail: 'File protection is on: agents add no macros then. The user turns it off on the desktop.' };
    const found = await projectOf(conversation);
    if (found.error) return found;
    const body = Object.fromEntries(Object.entries(Object(args)).filter(([, v]) => v !== undefined));
    // The store's own checks before the user is asked: a macro the form would refuse never reaches the approval.
    const wrong = macroError(body);
    if (wrong) return { error: wrong, detail: 'Fields as the tool lists them; command for kind command, text for kind prompt; a prompt macro has no url or switches.' };
    const TAKEN = { error: 'role-taken', detail: 'Another macro runs when the chat settles; nothing was added. The user moves that switch in the macro form.' };
    if (body.settle && (await macros.list(found.row.project)).macros?.some((m) => m.settle)) return TAKEN; // asked again by the save, after the yes
    const title = 'P9 macros: add the ' + body.kind + ' macro ' + JSON.stringify(body.name) + ' to the project ' + JSON.stringify(found.record.name) + ', marked as added by an agent.\n' + shown(body);
    if (title.length > TOO_LONG) return { error: 'request-refused', reason: 'the macro is too long to show the user in full; add it in the macro form' };
    // ponytail: today File protection off with the lock off is Unrestricted, so this ask is not reached; it stays so an
    // add asks as run_script does if Unrestricted ever narrows (the unit tests drive it with a stand-in).
    if (!await ask(conversation, title, signal)) return { error: 'not-allowed', detail: 'The user did not allow it.' };
    // The project the user saw: a chat moved meanwhile adds nothing.
    if (at(conversation)?.project !== found.row.project) return { error: 'changed-since-allowed', detail: 'The chat moved to another project after the user allowed it; nothing was added.' };
    const saved = await macros.save(found.row.project, randomUUID(), body, undefined, 'agent');
    if (saved.error === 'role-taken') return TAKEN;
    return saved.error ? failed(saved) : { action: 'added', macro: saved.macro };
  }

  async function run(conversation, { id }, signal) {
    if (chat.lock(conversation).on) return { error: 'agent-lock-on' };
    if (typeof id !== 'string') return { error: 'request-refused' };
    const found = await projectOf(conversation);
    if (found.error) return found;
    const listed = await macros.list(found.row.project);
    if (listed.error) return failed(listed);
    const macro = listed.macros.find((m) => m.id === id);
    if (!macro) return { error: 'unknown-macro', id };
    if (macro.kind !== 'command') return { error: 'prompt-macro', detail: 'A prompt macro is text for the chat: the user sends it from the card.' };
    const title = 'P9 macros: run ' + JSON.stringify(macro.name) + ' from the project ' + JSON.stringify(found.record.name) + ' in this chat\'s folder.'
      + (macro.trusted ? '' : ' It was changed outside P9 since it was last saved in P9.') + '\n' + shown(macro);
    if (title.length > TOO_LONG) return { error: 'request-refused', reason: 'the macro is too long to show the user in full; run it from the card' };
    if (!await ask(conversation, title, signal)) return { error: 'not-allowed', detail: 'The user did not allow it.' };
    // The entry the user saw (its rev): one changed or deleted since, or a chat moved to another project, runs nothing.
    const started = await macros.run(conversation, id, 'agent', macro.rev);
    if (['macro-changed', 'unknown-macro'].includes(started.error)) return { error: 'changed-since-allowed', detail: 'The macro changed after the user allowed it; nothing ran. Call again to ask with what it holds now.' };
    if (!started.run) return failed(started);
    const until = Date.now() + WAIT_MS;
    let now = started.run;
    while (LIVE.includes(now.state) && Date.now() < until && !signal?.aborted) {
      await wait(250);
      now = macros.runs(conversation).runs?.find((r) => r.id === started.run.id) ?? now;
    }
    return { run: now, ...(LIVE.includes(now.state) && { detail: 'Still running: list_macros shows its state later; the user stops it from the card.' }) };
  }

  return { list_macros: (_args, conversation) => list(conversation), add_macro: (args, conversation, signal) => add(conversation, args, signal), run_macro: (args, conversation, signal) => run(conversation, args, signal) };
}
