// U11: the macro tools of the P9 MCP server (SECURITY.md § Macros, S4). list_macros only reads, so it is allowed under
// the agent lock and during peer help. run_macro follows run_script's rules: refused while the agent lock is on, the user
// allows each run in the chat first (Unrestricted runs without asking), the approval shows the whole macro, never cut.
// add_macro adds only in Unrestricted (lock and File protection off), so it never asks. The store checks again where it
// acts, with nothing awaited after: an add as its file is published, a run at its claim (the project the user saw, the
// lock, and for an add or an unasked run that the chat is still Unrestricted).
// schedule_macro (SECURITY.md § Scheduled macros) puts a macro on a schedule the same way: the user is asked first,
// with the whole macro, its inputs, times and folder, at every change and every resume too; Unrestricted asks no one, and
// such a job is approved by no one (script-jobs.mjs).
import { randomUUID } from 'node:crypto';
import { macroError, inputsError, LIMITS } from './macros.mjs';
import { MINUTES, MINUTES_MAX } from './script-jobs.mjs';
import { EVERY_MAX } from './schedules.mjs';
import { outsideFiles } from '../../packages/protocol/index.mjs';

const WAIT_MS = 45_000; // as run_script's: under the agents' 60 s MCP call limit
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const LIVE = ['starting', 'running', 'ending'];
// Every switch, as the form and card name it. A switch a stored entry has that is not listed here would still show (by key).
const SWITCHES = { setup: 'Run on chat start', wait: 'Wait for it before the first turn', settle: 'Run when the chat settles',
  stopOnSettle: 'Stop when the chat settles', afterTurn: 'Run after each turn', openPreview: 'Open preview on run' };

export const MACRO_TOOLS = (input) => {
  const id = { type: 'string', description: 'A macro id from list_macros.' };
  return [
    ['list_macros', 'The macros of this chat\'s project: each one\'s id, name, kind, command or text, preview URL, switches, rev, whether it changed outside P9 (trusted: false), and this chat\'s latest runs as metadata only (state, exit code, times; never their output).', input({})],
    ['add_macro', 'Add a macro to this chat\'s project. Refused while the agent lock or File protection is on; with both off (Unrestricted) it is added at once. Its entry records that an agent added it (by: agent). '
      + 'Refused too when settle is taken by another macro (the user moves it in the macro form). A key and the other switches are the user\'s to set in the form.',
    input({ name: { type: 'string', maxLength: 60, description: 'One line.' }, kind: { type: 'string', enum: ['command', 'prompt'] },
      command: { type: 'string', maxLength: LIMITS.text, description: 'kind command: run with the user\'s shell in the chat\'s folder; a first line "#!<interpreter>" runs it with that interpreter.' },
      text: { type: 'string', maxLength: LIMITS.text, description: 'kind prompt: sent to the chat when the user clicks it.' },
      icon: { type: 'string', description: 'Optional: a-z 0-9 -, at most 40.' },
      url: { type: 'string', description: 'Optional preview address, http(s) on localhost, 127.0.0.1 or [::1]. Command macros only.' },
      settle: { type: 'boolean', description: SWITCHES.settle + ': when the chat is stopped, archived or deleted. One macro per project.' },
      openPreview: { type: 'boolean', description: SWITCHES.openPreview + ': the preview opens beside the chat when the user runs it from the card; an agent\'s run opens none. Needs url.' },
      args: { type: 'array', minItems: 1, maxItems: 4, description: 'Optional, command macros only: inputs asked for on each run, each a label or {label, choices} (a choice: no \'|\' and no space at either end). They reach the command as its own arguments ($1.. or "$@" in sh, $argv in fish, $args in PowerShell), never as shell text: write the command to use them, e.g. ./merge.sh "$@". Not with settle.',
        items: { anyOf: [{ type: 'string', maxLength: 60 }, { type: 'object', properties: { label: { type: 'string', maxLength: 60 }, choices: { type: 'array', minItems: 1, maxItems: 50, items: { type: 'string', maxLength: 200 } } }, required: ['label', 'choices'], additionalProperties: false }] } } }, ['name', 'kind'])],
    ['run_macro', 'Run a command macro of this chat\'s project in this chat\'s folder, after the user allows it in this chat. Waits up to 45 s for it to end and returns its state, exit code and the end of its output. '
      + 'A macro changed after the user allowed it does not run: call again to ask with what it holds now. A macro with args needs inputs: one value per entry, in order.',
    input({ id, inputs: { type: 'array', maxItems: 4, items: { type: 'string', maxLength: 1000 }, description: 'One line each; a choice must be one of its list. Passed as separate arguments, never as shell text.' } }, ['id'])],
    ['schedule_macro', 'Have P9 run a command macro of this chat\'s project at set times, in the project\'s work folder, with no chat and no agent, after the user allows it in this chat. '
      + 'Use this, not cron, at or a systemd timer, for a script that should run on a schedule: the user sees it in P9, with its runs and failures, and can stop it. (Only a job that must run while P9 is off, or as admin, needs cron.) '
      + 'Add the script with add_macro first, or use one from list_macros. Say when with one of: at (once), every (minutes, first at at), or clock (days and a time). A run still going when the next is due skips that one; one missed while P9 was off runs once when it is back. '
      + 'With id: change one you set in this chat, or, with nothing else, resume it; the user is asked again. A macro changed after the user approved it does not run until the user approves it again in P9. list_schedules lists yours, pause_schedule and remove_schedule take their ids.',
    input({ id: { type: 'string', description: 'A macro schedule of yours to change, from list_schedules.' }, macro: { type: 'string', description: 'A macro id from list_macros. Needed for a new one.' },
      at: { type: 'string', description: 'When it first runs, an ISO time like 2026-11-17T09:30:00Z.' }, every: { type: 'integer', minimum: 1, maximum: EVERY_MAX, description: 'Minutes between runs.' },
      clock: { type: 'object', properties: { time: { type: 'string', description: 'HH:MM, 24 hours, on this computer\'s clock.' }, days: { type: 'array', minItems: 1, maxItems: 7, items: { type: 'integer', minimum: 0, maximum: 6 }, description: '0 is Sunday, 6 is Saturday.' } }, required: ['time', 'days'], additionalProperties: false },
      inputs: { type: 'array', maxItems: 4, items: { type: 'string', maxLength: 1000 }, description: 'For a macro with args: one value per entry, in order, the same at every run.' },
      minutes: { type: 'integer', minimum: 1, maximum: MINUTES_MAX, description: 'Stop a run after this many minutes. Left out: ' + MINUTES + '.' } })],
  ];
};

// A value as an approval shows it, JSON-quoted. An allowlist, not a list of bad characters: only printable ASCII
// (0x20-0x7E) shows as itself and every other character as \u{hex}, so nothing can hide, join or reorder what the user
// reads. Each value is quoted on its own, so none can move the text P9 puts around it. Cost: non-English names and paths show escaped. ponytail: display only, never what runs; readable non-ASCII needs direction isolation.
const plain = (text) => text.replace(/[^\x20-\x7e]/gu, (c) => '\\u{' + c.codePointAt(0).toString(16) + '}');
export const quote = (value) => plain(JSON.stringify(value));
// The macro as the user approves it: every field that changes what it does, each on its own line, nothing cut.
const shown = (m) => [
  m.kind === 'command' ? 'Command: ' + quote(m.command) : 'Prompt: ' + quote(m.text),
  ...(m.url !== undefined ? ['Preview URL: ' + quote(m.url)] : []),
  ...(m.args ? ['Inputs it asks for: ' + m.args.map((a) => quote(typeof a === 'string' ? a : a.label)).join(', ')] : []),
  'Switches: ' + [...new Set(['settle', 'openPreview', ...Object.keys(SWITCHES).filter((k) => m[k])])].map((k) => SWITCHES[k] + ': ' + (m[k] ? 'on' : 'off') + (k === 'openPreview' && m[k] ? ' (this run opens no preview: only a run from the card does)' : '')).join('; '),
].join('\n');
// The approval is refused rather than cut (run_script's rule): over this the user could not read it all. Only an
// approval that will be shown is held to it: in Unrestricted nothing is shown (answer_chat's relay too).
export const TOO_LONG = 5000;
const CHANGED = { error: 'changed-since-allowed', detail: 'The macro, the chat\'s project or its folder changed after it was allowed, or the chat left Unrestricted; nothing ran. Call again to ask with what it holds now.' };
const ADDS = ['name', 'kind', 'command', 'text', 'icon', 'url', 'settle', 'openPreview', 'args'];

const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const zone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;
// When a job runs, in the approval's words: from schedules.mjs's own dry save, so it is what would be kept.
const times = (w) => { const first = new Date(w.nextRun).toString().replace(/ \(.*/, '');
  return w.clock ? 'at ' + w.clock.time + ' (' + zone() + ') on ' + (w.clock.days.length === 7 ? 'every day' : w.clock.days.map((d) => DAYS[d]).join(', ')) + ', next ' + first
    : w.everyMinutes ? 'every ' + w.everyMinutes + ' minute' + (w.everyMinutes === 1 ? '' : 's') + ', next ' + first : Date.parse(w.nextRun) <= Date.now() ? 'once, as soon as you allow it' : 'once, ' + first; };

// Explicit allowlists, so a field the store gains later never reaches an agent unlisted. A run's output tail (and its tmux
// session and pane) stays out: command output can hold secrets, and the agent lock does not stop this read.
const MACRO = ['id', 'name', 'icon', 'kind', 'command', 'text', 'key', 'url', 'args', 'setup', 'wait', 'settle', 'stopOnSettle', 'afterTurn', 'openPreview', 'by', 'rev', 'trusted'];
const RUN = ['id', 'macro', 'name', 'trigger', 'state', 'why', 'code', 'started', 'ended'];
// run_macro's own run also hands back its output's end: the user allowed that run in this chat (or it is Unrestricted).
const OWN = [...RUN, 'tail'];
const pick = (keys) => (row) => Object.fromEntries(keys.filter((k) => row[k] !== undefined).map((k) => [k, row[k]]));

// chat: chat.mjs's (lock, loose, macroLink, projects). allowed: mcp.mjs's ask. macros: macros.mjs's store. protection: File protection's state.
// jobs: delegate.mjs's (its agent part), for schedule_macro.
export function createMacroTools({ chat, macros, allowed, protection, jobs = null }) {
  const at = (conversation) => chat.macroLink.row(conversation);
  const projectOf = async (conversation) => {
    const row = at(conversation);
    if (!row) return { error: 'unknown-conversation' };
    if (!row.project) return { error: 'no-project', detail: 'This chat is in no project, so it has no macros.' };
    const record = await chat.projects.record(row.project);
    return record ? { row, record } : { error: 'unknown-project' };
  };
  const failed = ({ status: _, ...rest }) => rest;
  // Read by the store with nothing awaited before its write or claim: why the agent may not act now, or null.
  // unasked: a run the user was not asked about because the chat was Unrestricted, which it must still be.
  // place: the run's folders as the approval named them; the claim passes the ones it resolved, which must be the same.
  const still = (conversation, project, adding, unasked, place) => (now) => chat.lock(conversation).on ? 'agent-lock-on'
    : adding && protection() ? 'file-protection-on' : unasked && !chat.loose(conversation) ? 'changed-since-allowed'
      : at(conversation)?.project !== project ? 'changed-since-allowed'
        : place && (now?.cwd !== place.cwd || now?.folder !== place.folder) ? 'changed-since-allowed' : null;
  const ask = (conversation, title, signal) => allowed(conversation, { toolCallId: 'p9-mcp-' + randomUUID(), title, kind: 'execute' }, signal);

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
  async function add(conversation, args) {
    if (chat.lock(conversation).on) return { error: 'agent-lock-on' };
    // Only the fields the tool lists: a key, or a switch such as setup or afterTurn, is the user's to set in the form.
    const extra = Object.keys(Object(args)).filter((k) => !ADDS.includes(k));
    if (extra.length) return { error: 'request-refused', detail: 'add_macro takes only ' + ADDS.join(', ') + '; not ' + extra.join(', ') + '. The user sets the rest in the macro form.' };
    if (protection()) return { error: 'file-protection-on', detail: 'File protection is on: agents add no macros then. The user turns it off on the desktop.' };
    const found = await projectOf(conversation);
    if (found.error) return found;
    const body = Object.fromEntries(Object.entries(Object(args)).filter(([, v]) => v !== undefined));
    // The store's own checks first: a macro the form would refuse is refused here, with what the fields must be.
    const wrong = macroError(body);
    if (wrong) return { error: wrong, detail: 'Fields as the tool lists them; command for kind command, text for kind prompt; a prompt macro has no url or switches.' };
    const TAKEN = { error: 'role-taken', detail: 'Another macro runs when the chat settles; nothing was added. The user moves that switch in the macro form.' };
    // The lock and File protection are off here, which is Unrestricted: an add asks no one. The store checks both again,
    // and that the chat is still in this project, just before it writes.
    const saved = await macros.save(found.row.project, randomUUID(), body, undefined, 'agent', still(conversation, found.row.project, true));
    if (saved.error === 'role-taken') return TAKEN;
    return saved.error ? failed(saved) : { action: 'added', macro: saved.macro };
  }

  async function run(conversation, { id, inputs }, signal) {
    const calledAt = Date.now(); // the ask and the run share one wait, under the agent's 60 s call limit
    if (chat.lock(conversation).on) return { error: 'agent-lock-on' };
    if (typeof id !== 'string') return { error: 'request-refused' };
    const found = await projectOf(conversation);
    if (found.error) return found;
    const listed = await macros.list(found.row.project);
    if (listed.error) return failed(listed);
    const macro = listed.macros.find((m) => m.id === id);
    if (!macro) return { error: 'unknown-macro', id };
    if (macro.kind !== 'command') return { error: 'prompt-macro', detail: 'A prompt macro is text for the chat: the user sends it from the card.' };
    const wrong = inputsError(macro, inputs);
    if (wrong) return { error: wrong, detail: 'inputs: one string per entry of the macro\'s args (' + (macro.args?.length ?? 0) + '), one line each, a choice one of its list.' };
    const place = await macros.where(conversation);
    if (!place) return { error: 'folder-unavailable', detail: 'This chat\'s folder or its project\'s folder cannot be found.' };
    const title = 'P9 macros: run ' + quote(macro.name) + ' from the project ' + quote(found.record.name) + ' in the folder ' + quote(place.cwd)
      + (place.folder && place.folder !== place.cwd ? ', with the project folder ' + quote(place.folder) + ' (P9_PROJECT_FOLDER)' : '') + '.'
      + (macro.trusted ? '' : ' It was changed outside P9 since it was last saved in P9.') + '\n' + shown(macro)
      + (inputs?.length ? '\nWith the inputs: ' + inputs.map(quote).join(', ') : '');
    const unasked = chat.loose(conversation); // the claim checks again that it still is
    if (!unasked && title.length > TOO_LONG) return { error: 'request-refused', reason: 'the macro is too long to show the user in full; run it from the card' };
    if (!await ask(conversation, title, signal)) return { error: 'not-allowed', detail: 'The user did not allow it.' };
    // The entry the user saw (its rev): one changed or deleted since, or a chat moved to another project, runs nothing.
    const started = await macros.run(conversation, id, 'agent', macro.rev, undefined, still(conversation, found.row.project, false, unasked, place), inputs);
    if (['macro-changed', 'unknown-macro', 'chat-changed', 'changed-since-allowed'].includes(started.error)) return CHANGED;
    if (!started.run) return failed(started);
    const until = calledAt + WAIT_MS;
    let now = started.run;
    while (LIVE.includes(now.state) && Date.now() < until && !signal?.aborted) {
      await wait(250);
      now = macros.runOf(started.run.id) ?? now;
    }
    return { run: pick(OWN)(now), ...(LIVE.includes(now.state) && { detail: 'Still running: list_macros shows its state later; the user stops it from the card.' }) };
  }

  async function schedule(conversation, args, signal) {
    if (chat.lock(conversation).on) return { error: 'agent-lock-on' };
    const mine = jobs?.agent;
    if (!mine) return { error: 'schedules-unavailable' };
    const shut = mine.shut(conversation);
    if (shut) return shut;
    const { id, macro: wanted, inputs, minutes, ...when } = args ?? {};
    if (Object.keys(when).some((k) => !['at', 'every', 'clock'].includes(k))) return { error: 'request-refused', detail: 'schedule_macro takes only id, macro, at, every, clock, inputs and minutes.' };
    const old = id === undefined ? null : mine.row(conversation, id);
    if (id !== undefined && !old) return { error: 'schedule-not-found', detail: 'Only a macro this chat put on a schedule (list_schedules, macros). The user changes the others in P9.' };
    const found = await projectOf(conversation);
    if (found.error) return found;
    const project = found.row.project, had = old && JSON.parse(old.script);
    if (had && had.project !== project) return { error: 'project-changed', detail: 'This chat moved to another project since. Remove that schedule and set a new one.' };
    const listed = await macros.list(project);
    if (listed.error) return failed(listed);
    const macro = listed.macros.find((m) => m.id === (wanted ?? had?.macro));
    if (!macro) return { error: 'unknown-macro', detail: 'macro: an id from list_macros.' };
    // The old inputs are for the old macro: another one is given its own.
    const values = inputs ?? (had?.macro === macro.id ? had.inputs : undefined);
    const ready = await mine.prepare({ project, macro: macro.id, rev: macro.rev, ...(values?.length && { inputs: values }), minutes: minutes ?? had?.minutes ?? MINUTES }, conversation);
    if (ready.error) return failed(ready);
    const folderOf = () => chat.macroLink.projectFolder(project).catch(() => null), folder = await folderOf();
    if (!folder) return { error: 'folder-unavailable', detail: 'The project has no work folder P9 can find, and a scheduled macro runs there.' };
    const body = { ...(id !== undefined && { id }), ...Object.fromEntries(Object.entries(when).filter(([, v]) => v !== undefined)), ...(old && { paused: false }), text: ready.macro.name, script: ready.script };
    const planned = mine.dry(body);
    if (planned.error) return planned;
    const outside = outsideFiles(ready.macro.command);
    const title = 'P9 macros: ' + (old ? 'change the schedule of ' + quote(old.text) + ', to run ' : 'run on a schedule ') + quote(ready.macro.name) + ' from the project ' + quote(found.record.name)
      + '\nWhen: ' + plain(times(planned)) + '\nIn the folder: ' + quote(folder) + ', with no chat open and without asking again'
      + '\nStopped after: ' + ready.script.minutes + ' minutes'
      + (macro.trusted ? '' : '\nIt was changed outside P9 since it was last saved in P9.')
      + (outside.length ? '\nRuns files outside this macro, which can change without P9 asking you: ' + outside.map(quote).join(', ') : '')
      + '\nCommand: ' + quote(ready.macro.command) + (values?.length ? '\nWith the inputs: ' + values.map((v, i) => { const a = ready.macro.args[i]; return quote(a.label ?? a) + ' ' + quote(v); }).join(', ') : '');
    const unasked = chat.loose(conversation);
    if (!unasked && title.length > TOO_LONG) return { error: 'request-refused', reason: 'the macro is too long to show the user in full; the user schedules it in the Library' };
    if (!await ask(conversation, title, signal)) return { error: 'not-allowed', detail: 'The user did not allow it.' };
    // What the user read must still be so; from the last check to the save nothing is awaited.
    const now = await folderOf(), again = old && mine.row(conversation, id), same = (k) => again?.[k] === old[k];
    if (now !== folder || (old && !['text', 'script', 'every', 'clock'].every(same)) || mine.shut(conversation) || still(conversation, project, false, unasked)())
      return { error: 'changed-since-allowed', detail: 'The schedule, the chat\'s project or its folder changed after it was allowed, or the chat left Unrestricted; nothing was scheduled. Call again.' };
    // Approved only by an answer: a chat that turned Unrestricted meanwhile may have been let through with none.
    return mine.save(body, !unasked && !chat.loose(conversation));
  }

  return { schedule_macro: (args, conversation, signal) => schedule(conversation, args, signal), list_macros: (_args, conversation) => list(conversation), add_macro: (args, conversation) => add(conversation, args), run_macro: (args, conversation, signal) => run(conversation, args, signal) };
}
