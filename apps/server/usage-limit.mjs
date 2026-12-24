// What an agent says when its plan's usage runs out: whether a text is that message, which window ran out and when it
// resets. The agents word it differently and some name no time, so a time P9 cannot read is null, never a guess.

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const UNIT = { d: 86400000, h: 3600000, m: 60000, s: 1000 };
const DAY = UNIT.d;
// A reset this little past is the one the message names: the end of a turn is handled seconds after the agent wrote it.
const JUST = 5 * UNIT.m;
const QUOTA_EXCEEDED = -32003; // ACP's code for a used-up quota

// The clock in a time zone at a moment, as if it were UTC; null for a zone this computer does not know.
function wallClock(at, timeZone) {
  try {
    const part = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' })
      .formatToParts(at).map(({ type, value }) => [type, Number(value)]));
    return Date.UTC(part.year, part.month - 1, part.day, part.hour, part.minute, part.second);
  } catch { return null; }
}
// The moment a clock in timeZone (this computer's own when none is named) shows wall. Twice: the first guess can sit on
// the other side of a clock change.
function momentOf(wall, timeZone) {
  let at = wall;
  for (let i = 0; i < 2; i += 1) {
    const shown = wallClock(at, timeZone);
    if (shown === null) return null;
    at += wall - shown;
  }
  return at;
}

// "in 4h54m17s", "in 3 days 2 hours".
function after(text, at) {
  const found = /\b(?:resets?|try again|reset after)\s+(?:in\s+)?((?:\d+\s*(?:d(?:ays?)?|h(?:(?:ou)?rs?)?|m(?:in(?:ute)?s?)?|s(?:ec(?:ond)?s?)?)(?![a-z])[\s,]*|\d+\s*[dhms](?=\d)[\s,]*)+)/i.exec(text);
  if (!found) return null;
  let ms = 0;
  for (const [, n, unit] of found[1].matchAll(/(\d+)\s*([dhms])/gi)) ms += Number(n) * UNIT[unit.toLowerCase()];
  return ms > 0 ? at + ms : null;
}

// "resets 3:10am (America/Chicago)", "resets Dec 25, 9am (…)", "try again at Dec 22nd, 2026 1:06 AM". A time of day
// past by more than JUST means the next day; a date already past with no year means the next year.
function clockTime(text, at) {
  const found = /\b(?:resets?|try again)\s+(?:at\s+|on\s+)?(?:([a-z]{3})[a-z]*\.?\s+(\d{1,2})(?:st|nd|rd|th)?(?:,?\s+(\d{4}))?,?\s+(?:at\s+)?)?(\d{1,2})(?::(\d{2}))?\s*([ap])\.?m\b\.?(?:\s*\(([^()]{1,60})\))?/i.exec(text);
  if (!found) return null;
  const [, monthName, date, year, hour12, minute = '0', half, timeZone] = found;
  const month = monthName ? MONTHS.indexOf(monthName.toLowerCase()) : -1;
  if ((monthName && month < 0) || Number(hour12) < 1 || Number(hour12) > 12 || Number(minute) > 59) return null;
  const now = wallClock(at, timeZone);
  if (now === null) return null;
  const today = new Date(now), hour = Number(hour12) % 12 + (half.toLowerCase() === 'p' ? 12 : 0);
  const wall = (y, m, d) => Date.UTC(y, m, d, hour, Number(minute));
  if (!monthName) {
    let next = wall(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate()) - DAY;
    while (next <= now - JUST) next += DAY;
    return momentOf(next, timeZone);
  }
  if (Number(date) < 1 || Number(date) > 31) return null;
  let on = wall(year ? Number(year) : today.getUTCFullYear(), month, Number(date));
  if (!year && on < now - DAY) on = wall(today.getUTCFullYear() + 1, month, Number(date));
  return momentOf(on, timeZone);
}

// { window, resetsAt }, either null when the text does not say. at: when the message came, which a relative time counts from.
export function readLimit(text, at = Date.now()) {
  const said = String(text ?? '');
  const window = /\b5[\s-]?hour\b|you['’]ve hit your session limit\b/i.test(said) ? 'five_hour' : /\b(?:weekly|7[\s-]?day)\b/i.test(said) ? 'seven_day' : null;
  return { window, resetsAt: after(said, at) ?? clockTime(said, at) };
}

// The window that holds a Claude chat back, as Claude itself gave it: { window, resetsAt }, or null. info: Claude Code's
// last rejected reading; error: the failed turn's, if one failed. With the 5-hour and the weekly window both full a retry
// fails until the later one resets, while the reading names only one of them.
export function ownLimit(info, error, at = Date.now()) {
  const full = info ? [[info.rateLimitType, info.resetsAt * 1000]] : [];
  for (const type of ['five_hour', 'seven_day']) {
    const window = info?.unifiedWindows?.[type];
    if (window?.status === 'rejected') full.push([type, window.resetsAt * 1000]);
  }
  if (error?.code === QUOTA_EXCEEDED) full.push([error.data?.meterId, Date.parse(error.data?.resetsAt)]);
  let last = null;
  for (const [window, resetsAt] of full) if (resetsAt > at - JUST && !(resetsAt <= last?.resetsAt)) last = { window: window ?? null, resetsAt };
  return last;
}

// Whether a rate-limit error says only that requests come too fast, not that the plan's usage ran out.
const USED_UP = /(?<!not your )usage[\s_-]?limit|you['’]ve hit your\b.{0,40}\blimit\b|quota/i;
export const onlyBusy = (error) => error.code !== QUOTA_EXCEEDED && error.data?.rateLimit?.status !== 'rejected'
  && ![error, error.error].flatMap((e) => [e?.message, e?.code, e?.data?.errorKind, e?.data?.codexErrorInfo, e?.data?.code]).some((said) => USED_UP.test(String(said ?? '')));

// An agent that ends its turn normally at a limit says so in its reply. Only the reply's last line counts, and only as the
// agents' own programs write it, so a chat that talks about limits is not taken for one that hit its own.
const LIMIT_LINE = /^(?:⚠\s.*\b(?:limit|quota) reached\b.*|You['’]ve hit your\b.{0,40}\blimit\b.*)$/;
export function limitLine(reply) {
  const line = String(reply ?? '').trimEnd().split('\n').at(-1).trim();
  return line.length <= 400 && LIMIT_LINE.test(line) ? line : null;
}
