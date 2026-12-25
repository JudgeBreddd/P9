// The words of the row under a chat a usage limit stopped (limit-line.tsx, server limit-resume.mjs viewOf), and its buttons.
const MINUTE = 60_000, DAY = 1440;
// "4:12 PM" today, "Thu 9:00 AM" on another day.
export const clock = (at, now) => {
  const d = new Date(at), time = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  return d.toDateString() === new Date(now).toDateString() ? time : d.toLocaleDateString([], { weekday: 'short' }) + ' ' + time;
};
export const left = (ms) => {
  const m = Math.ceil(ms / MINUTE), h = Math.floor(m / 60);
  return m < 60 ? `${m} m` : m < DAY ? `${h} h${m % 60 ? ` ${m % 60} m` : ''}` : `${Math.floor(m / DAY)} d${h % 24 ? ` ${h % 24} h` : ''}`;
};
const WHY = {
  limits: () => 'The limit came back each time this chat resumed, so P9 stopped trying. ',
  refused: () => 'P9 tried to resume this chat and could not. ',
  overdue: () => 'P9 could not resume this chat within a day of the reset. ',
  closed: () => "Its sprint is closed, so this chat won't resume by itself. ",
  busy: (name) => `${name} was too busy to answer. This chat won't resume by itself. `,
};
// { before, time, after, acts }: the time is drawn apart. acts: the buttons, in order.
export function limitWords(limit, name, now) {
  const { at, resetsAt, off } = limit, whose = `your ${name} ${{ five_hour: '5-hour ', seven_day: 'weekly ' }[limit.window] ?? ''}limit`;
  const on = (t) => new Date(t).toDateString() === new Date(now).toDateString() ? ' at ' : ' ';
  if (limit.waiting) {
    const acts = ['now', 'cancel'];
    if (at === null) return { before: `Resumes when ${name} shows room again`, acts };
    if (at <= now) return { before: 'Resumes as soon as this chat can go on', acts };
    return { before: 'Resumes' + on(at), time: clock(at, now), after: `${resetsAt > now ? `, when ${whose} resets` : ''} (in ${left(at - now)})`, acts };
  }
  const why = WHY[off ?? (limit.busy && resetsAt === null ? 'busy' : '')]?.(name) ?? '', Whose = 'Y' + whose.slice(1);
  // Nothing starts a chat in a closed sprint, so its row has no button.
  if (off === 'closed') return { before: why.trim(), acts: [] };
  if (resetsAt === null) return { before: why.trim() || `P9 can't tell when your ${name} limit resets, so this chat won't resume by itself.`, acts: ['now'] };
  if (resetsAt <= now) return { before: `${why}${Whose} was due to reset${on(resetsAt)}`, time: clock(resetsAt, now), after: '', acts: ['now'] };
  return { before: `${why}${Whose} resets${on(resetsAt)}`, time: clock(resetsAt, now), after: ` (in ${left(resetsAt - now)})`, acts: off === 'too-far' ? ['now'] : ['at-reset', 'now'] };
}
