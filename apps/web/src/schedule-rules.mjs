// A chat's scheduled prompts: the words and checks used by /next's dialog
// (next/schedule.tsx). The daemon checks every field again (schedules.mjs); these say why first.
export const EVERY_MAX = 7 * 24 * 60, TEXT_MAX = 4000;
// A time as the person reads it: the hour today, else the day too.
export const when = iso => { const d = new Date(iso), t = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  return d.toDateString() === new Date().toDateString() ? t : d.toLocaleDateString([], { month: 'short', day: 'numeric' }) + ' ' + t; };
export const often = m => m % 1440 === 0 ? (m === 1440 ? 'every day' : `every ${m / 1440} days`) : m % 60 === 0 ? (m === 60 ? 'every hour' : `every ${m / 60} h`) : `every ${m} min`;
// A datetime-local value for a time: the person's own clock, to the minute.
export const local = t => { const d = new Date(t); d.setMinutes(d.getMinutes() - d.getTimezoneOffset()); return d.toISOString().slice(0, 16); };
// A row's second line: its plan (or Paused), who set it, and whether it goes to another chat. chatId: the chat shown.
// plan: a row's repeat and next run; a paused once row keeps its time, so an edit to a new time shows it still needs Resume.
export const plan = x => x.paused ? (x.everyMinutes ? 'Paused' : `Paused · once · ${when(x.nextRun)}`) : x.everyMinutes ? `${often(x.everyMinutes)} · next ${when(x.nextRun)}` : `once · ${when(x.nextRun)}`;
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
// The sidebar's Scheduled jobs (next/jobs.tsx): the repeats offered, and the form's check and the body it saves.
// at: the datetime-local first run; every: minutes, 0 for once; start: the new chat's agent, model, effort, mode and project.
// ponytail: every day is 1440 minutes, so a daylight-saving change moves its hour; a calendar repeat would need a cron field.
export const REPEATS = [[0, 'Once'], [60, 'Every hour'], [1440, 'Every day'], [10080, 'Every week']];
/** @param {{ x: any, text: string, at: string, every: number, start: Record<string, string> }} a */
export function jobBody({ x, text, at, every, start }) {
  // An edit whose time field is untouched sends no time, so the daemon keeps its next run (a paused job's may be past).
  text = text.trim(); const t = new Date(at), same = x && at === local(x.nextRun);
  const no = !text ? 'Write the prompt it sends.' : !start.project ? 'Pick a project.' : !same && (!at || !(t > Date.now())) ? 'Pick a time still to come.' : null;
  if (no) return { no };
  const st = Object.fromEntries(Object.entries(start).filter(([, v]) => v));
  return { job: { ...(x && { id: x.id }), text, ...(!same && { at: t.toISOString() }), ...(every ? { every } : x && { every: null }), start: st } };
}
