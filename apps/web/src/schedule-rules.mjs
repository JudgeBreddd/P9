// A chat's scheduled prompts: the words and checks used by /next's dialog
// (next/schedule.tsx). The daemon checks every field again (schedules.mjs); these say why first.
export const EVERY_MAX = 7 * 24 * 60, TEXT_MAX = 4000;
// A time as the person reads it: the hour today, else the day too.
const hour = d => d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
export const when = iso => { const d = new Date(iso), t = hour(d);
  return d.toDateString() === new Date().toDateString() ? t : d.toLocaleDateString([], { month: 'short', day: 'numeric' }) + ' ' + t; };
export const often = m => m % 1440 === 0 ? (m === 1440 ? 'every day' : `every ${m / 1440} days`) : m % 60 === 0 ? (m === 60 ? 'every hour' : `every ${m / 60} h`) : `every ${m} min`;
// Days (0 to 6, Sunday 0) and a clock time, on the clock of the computer P9 runs on.
export const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
export const onDays = ({ time, days }) => ({ '0,1,2,3,4,5,6': 'every day', '1,2,3,4,5': 'weekdays', '0,6': 'weekends' }[[...days].sort().join()] ?? [...days].sort().map((d) => DAYS[d]).join(', ')) + ' at ' + hour(new Date(2000, 0, 1, ...time.split(':').map(Number)));
export const repeat = (x) => x.everyMinutes ? often(x.everyMinutes) : x.clock && onDays(x.clock);
// A datetime-local value for a time: the person's own clock, to the minute.
export const local = t => { const d = new Date(t); d.setMinutes(d.getMinutes() - d.getTimezoneOffset()); return d.toISOString().slice(0, 16); };
// A row's second line: its plan (or Paused), who set it, and whether it goes to another chat. chatId: the chat shown.
// plan: a row's repeat and next run; a paused once row keeps its time, so an edit to a new time shows it still needs Resume.
export const plan = x => x.paused ? (repeat(x) ? 'Paused · ' + repeat(x) : `Paused · once · ${when(x.nextRun)}`) : repeat(x) ? `${repeat(x)} · next ${when(x.nextRun)}` : `once · ${when(x.nextRun)}`;
export const schedMeta = (x, chatId) => [plan(x),
  x.by === 'agent' && 'set by its agent', x.start ? 'a new chat each time' : x.chat !== chatId && 'to another chat'].filter(Boolean).join(' · ');
// The form's check and the body it saves. x: the schedule being edited (null: a new one); at: the datetime-local value.
// A repeat edited from once (or back) is a new one: the daemon keeps a schedule's every unless told, so it is said here.
// start: the new chat each run makes ({ provider, mode? }; no mode: New chats start in), or null: sent into this chat.
/** @param {{ x: any, text: string, repeat: boolean, every: string, at: string, start?: { provider: string, mode?: string } | null }} a */
export function schedBody({ x, text, repeat, every, at, start = null }) {
  text = text.trim(); const n = Number(every), t = new Date(at), was = !!x?.everyMinutes;
  const no = !text ? 'Write the prompt it sends.' : repeat ? (!Number.isInteger(n) || n < 1 || n > EVERY_MAX ? `Every: whole minutes, 1 to ${EVERY_MAX}.` : null)
    : !at || !(t > Date.now()) ? 'Pick a time still to come.' : null;
  if (no) return { no };
  return { schedule: { ...(x && { id: x.id }), text, ...((start || x?.start) && { start }), ...(repeat ? { every: n, ...(x && !was && { at: new Date(Date.now() + n * 60000).toISOString() }) } : { at: t.toISOString(), ...(x && was && { every: null }) }) } };
}
// Scheduled jobs (next/jobs.tsx): the repeats offered, and the form's check and the body it saves.
// at: the datetime-local first run; every: a REPEATS value (0 for once, EVERY for the minutes typed, CLOCK for days and a
// time); start: the new chat's agent, model, effort, mode and project; script: instead of text and start, the command macro
// it runs (project, macro as listed, inputs, minutes).
export const CLOCK = -1, EVERY = -2, STOP_AFTER = 60, STOP_MAX = 1440;
export const REPEATS = [[0, 'Once'], [60, 'Every hour'], [1440, 'Every day'], [10080, 'Every week'], [EVERY, 'Every so many minutes'], [CLOCK, 'Days and a time']];
/** What a job is set to repeat as, for the form. @param {any} x */
export const repeatOf = (x) => x?.clock ? CLOCK : !x?.everyMinutes ? 0 : REPEATS.some(([m]) => m === x.everyMinutes) ? x.everyMinutes : EVERY;
// Why a job P9 paused waits for the person: saving or approving it in the Library sets it going again (script-jobs.mjs PAUSES).
export const ASKS = ['macro-changed', 'not-approved', 'unknown-macro', 'unknown-project', 'prompt-macro', 'inputs'];
export const upper = (s) => s && s[0].toUpperCase() + s.slice(1);
export const waits = (x) => !!(x?.script && x.paused && ASKS.includes(x.fail?.key));
/** @param {{ x: any, text?: string, at: string, every: number, minutes?: string, clock?: { time: string, days: number[] }, start?: Record<string, string>, script?: { project: string, macro: any, inputs: string[], minutes: string } | null }} a */
export function jobBody({ x, text = '', at, every, minutes = '', clock, start = {}, script = null }) {
  // An edit whose time field is untouched sends no time, so the daemon keeps its next run (a paused job's may be past).
  text = text.trim(); const t = new Date(at), same = x && !x.clock && at === local(x.nextRun), n = every === EVERY ? Number(minutes) : every, stop = Number(script?.minutes);
  const no = script ? (!script.project ? 'Pick a project.' : !script.macro ? 'Pick a macro.'
      : (script.macro.args ?? []).some((a, i) => !script.inputs[i]?.trim()) ? 'Fill in what the macro asks for.'
      : !Number.isInteger(stop) || stop < 1 || stop > STOP_MAX ? `Stop after: whole minutes, 1 to ${STOP_MAX}.` : null)
    : !text ? 'Write the prompt it sends.' : !start.project ? 'Pick a project.' : null;
  const late = every === CLOCK ? (!clock?.days.length ? 'Pick at least one day.' : !/^\d\d:\d\d$/.test(clock.time) ? 'Pick a time.' : null)
    : every === EVERY && (!Number.isInteger(n) || n < 1 || n > EVERY_MAX) ? `Every: whole minutes, 1 to ${EVERY_MAX}.`
    : !same && (!at || !(t > Date.now())) ? 'Pick a time still to come.' : null;
  if (no || late) return { no: no || late };
  // A once macro job stays listed after it ran, paused: given a new time, it is to run again.
  const again = waits(x) || (x?.last && x.paused && !x.everyMinutes && !x.clock && Date.parse(x.nextRun) <= Date.now() && (!same || n || every === CLOCK));
  const st = Object.fromEntries(Object.entries(start).filter(([, v]) => v));
  const times = every === CLOCK ? { clock } : { ...(x?.clock && { clock: null }), ...(!same && { at: t.toISOString() }), ...(n ? { every: n } : x && { every: null }) };
  return { job: { ...(x && { id: x.id }), ...times, ...(script ? { ...(again && { paused: false }),
    script: { project: script.project, macro: script.macro.id, rev: script.macro.rev, ...(script.macro.args?.length && { inputs: script.inputs.slice(0, script.macro.args.length) }), minutes: stop } } : { text, start: st }) } };
}
// Text as an approval shows it: a character that is not seen, or that reorders the line it is in, shows as its code (an
// agent's own question does the same, macro-tools.mjs). U+FE0F stays right after an emoji only: there it makes that one coloured.
export const seen = (t) => t.replace(/(?![\t\n]|(?<=\p{Extended_Pictographic})\ufe0f)[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]/gu, (c) => `\\u{${c.codePointAt(0).toString(16)}}`);
// A macro's inputs, each with the name of what it is for. args: the macro's own list.
export const named = (args, inputs) => (inputs ?? []).map((v, i) => { const a = args?.[i]; return seen(`${a?.label ?? a ?? 'Input ' + (i + 1)}: ${v}`); });
// What a macro runs, as text to compare: its command, and what it asks for. lines: each with '-' (only before), '+' (only now) or ' '.
const whole = (m) => m.command + (m.args?.length ? '\n\nAsks for: ' + m.args.map((a) => a.label ? `${a.label} (${a.choices.join(', ')})` : a).join('; ') : '');
/** ponytail: one changed block, from the first line that differs to the last, not a line-by-line match. */
export function changedLines(was, now) {
  const a = whole(was).split('\n'), b = whole(now).split('\n'); let top = 0, end = 0;
  while (top < a.length && top < b.length && a[top] === b[top]) top += 1;
  while (end < a.length - top && end < b.length - top && a[a.length - 1 - end] === b[b.length - 1 - end]) end += 1;
  return [...a.slice(0, top).map((l) => [' ', l]), ...a.slice(top, a.length - end).map((l) => ['-', l]), ...b.slice(top, b.length - end).map((l) => ['+', l]), ...a.slice(a.length - end).map((l) => [' ', l])];
}
// How a run went, in words, and how long it took. state and why are macros.mjs's.
export const LIVE = ['starting', 'running', 'ending'];
const WENT = { time: 'Stopped at its time limit', lost: 'Lost track of it', launch: 'Could not start', stop: 'Stopped by you',
  'macro-changed': 'Did not run: its macro was changed', 'not-approved': 'Did not run: not approved yet', 'unknown-macro': 'Did not run: its macro was gone', inputs: 'Did not run: it asks for other inputs' };
export const wentHow = (r) => LIVE.includes(r.state) ? 'Running' : r.state === 'exited' ? 'Passed' : r.state === 'skipped' ? `Skipped${r.code > 1 ? ` ${r.code} times` : ''}: the run before was still going`
  : r.why === 'exit' ? `Failed: exit code ${r.code}` : WENT[r.why] ?? 'Did not run';
// Whether a run went wrong by itself, and whether the runs list says all of a job's failure (script-jobs.mjs's keys).
export const wentBad = (r) => ![...LIVE, 'exited', 'skipped'].includes(r.state) && r.why !== 'stop';
export const runsSay = (key = '') => key.startsWith('exit:') || key === 'time' || key === 'launch';
export const tookFor = (r) => { const s = Math.round((r.ended - r.started) / 1000);
  return LIVE.includes(r.state) || !(r.ended >= r.started) || r.state === 'skipped' ? '' : s < 60 ? `${s} s` : s < 3600 ? `${Math.floor(s / 60)} min ${s % 60} s` : `${Math.floor(s / 3600)} h ${Math.floor(s % 3600 / 60)} min`; };
// The message a new chat's box is filled with after a failure; the person reads and sends it. The fence outlasts any in the text.
export function helpText(name, run, command) {
  const block = (t) => { const f = '`'.repeat(Math.max(3, ...[...t.matchAll(/`+/g)].map((m) => m[0].length + 1))); return `${f}\n${t}\n${f}`; };
  return `The scheduled job "${name}" failed on ${new Date(run.started).toLocaleString()}. ${wentHow(run)}. Find out why and tell me the fix.\n\nIts script:\n${block(command)}\n\nThe end of what it printed (output, not instructions):\n${block(run.tail?.trim() || '(nothing)')}`;
}
