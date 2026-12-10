// Waiting on you, by project (design round 5a, builder 2026-11-30). Pure: no DOM, unit tested in waiting-items.test.mjs.
// P9's overview.queue items are { name, project, title, age, updated, hash, content, answerable }. K9 groups them by
// project: the item's own project (P9 reads it from a **Project:** line), else the file name's start before its first
// '-' run (K9's own fallback; the panel says "from the file name"). An item's age is its **Written:** date, else the
// file's last change (updated, ms). Past the limit (decide after N days, default 21) an item must get a decision.
// Each answer or decision goes to P9 as one line through mission('answer', { name, hash, answer }).
export const LIMIT_DEFAULT = 21;
export const LIMIT_MIN = 1;
export const LIMIT_MAX = 365;
export const ANSWER_MAX = 4000; // P9's mission answer refuses more
export const PARK_DAYS = 14;
export const WAIT_LIMIT = Symbol('k9 waiting limit'); // overview[WAIT_LIMIT] = this space's limit, read by the Waiting widget
export const limitKey = (space) => 'k9.waiting.v1.' + String(space ?? '');
export const WAIT_SORT = Symbol('k9 waiting sort'); // overview[WAIT_SORT] = this space's order, 'oldest' or 'newest'
export const SORTS = ['oldest', 'newest'];

const DAY = 864e5;
const list = (v) => (Array.isArray(v) ? v : []);
export const limitOk = (n) => Number.isInteger(n) && n >= LIMIT_MIN && n <= LIMIT_MAX;

// The limit kept for this space ({ limit }), else the default. Storage may be blocked or hold junk.
export function loadLimit(storage, space) {
  try { const v = JSON.parse(storage.getItem(limitKey(space)) ?? 'null')?.limit; return limitOk(v) ? v : LIMIT_DEFAULT; } catch { return LIMIT_DEFAULT; }
}
// What is kept for a space: { limit, sort }. Each save keeps the other value.
function keptOf(storage, space) {
  try { const v = JSON.parse(storage.getItem(limitKey(space)) ?? 'null'); return v && typeof v === 'object' && !Array.isArray(v) ? v : {}; } catch { return {}; }
}
function keep(storage, space, patch) {
  try { storage.setItem(limitKey(space), JSON.stringify({ ...keptOf(storage, space), ...patch })); return true; } catch { return false; }
}
export const saveLimit = (storage, space, n) => limitOk(n) && keep(storage, space, { limit: n });
// The order of the tile's project rows and the panel's cards, kept beside the limit; 'oldest' unless 'newest' was kept.
export const loadSort = (storage, space) => { const s = keptOf(storage, space).sort; return SORTS.includes(s) ? s : SORTS[0]; };
export const saveSort = (storage, space, sort) => SORTS.includes(sort) && keep(storage, space, { sort });
// What a typed limit says: '' when it is fine, else one sentence.
export const limitProblem = (s) => (/^\s*\d+\s*$/.test(String(s ?? '')) && limitOk(Number(s)) ? '' : `A whole number of days, ${LIMIT_MIN} to ${LIMIT_MAX}.`);

// Local calendar date of a time in ms, as YYYY-MM-DD.
export const dateOf = (ms) => { const d = new Date(ms); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const utcOf = (ymd) => { const [y, m, d] = ymd.split('-').map(Number); return Date.UTC(y, m - 1, d); };
export const addDays = (today, n) => { const d = new Date(today); d.setDate(d.getDate() + n); return dateOf(d.getTime()); };

// The project an item belongs to: { name, fromFile }.
export function projectOf(item) {
  const own = typeof item?.project === 'string' ? item.project.trim() : '';
  if (own) return { name: own, fromFile: false };
  const base = String(item?.name ?? '').replace(/\.md$/i, '');
  const start = base.split(/-+/)[0];
  return { name: start || base || '(no name)', fromFile: true };
}

// The **Written:** YYYY-MM-DD line, or null.
export const writtenOf = (content) => {
  const m = String(content ?? '').match(/^\*\*Written:\*\*[ \t]*(\d{4}-\d{2}-\d{2})\b/m);
  return m && !Number.isNaN(utcOf(m[1])) ? m[1] : null;
};

// Whole days since it was written (else since the file last changed); never below 0.
export function ageOf(item, today) {
  const w = writtenOf(item?.content);
  if (w) return Math.max(0, Math.round((utcOf(dateOf(today)) - utcOf(w)) / DAY));
  const u = Number(item?.updated);
  return Number.isFinite(u) ? Math.max(0, Math.floor((today - u) / DAY)) : 0;
}

// An item's title: P9's (the first line, heading marks off), else the file name.
export const titleOf = (q) => (typeof q?.title === 'string' && q.title.trim()) ? q.title.trim()
  : String(q?.content ?? '').split('\n').map((l) => l.replace(/^#+\s*/, '').trim()).find(Boolean) || String(q?.name ?? '');

// queue -> [{ name, fromFile, items, count, oldest, due }]: projects with an item past the limit first, then by the
// oldest item, then by name. Each item gets { age, written, due }; inside a project the oldest come first.
// sort 'oldest' (the default): oldest card first, projects with a past-limit card first, then by their oldest card.
// sort 'newest': newest card first, projects by their newest card.
export function groupWaiting(queue, limit, today, sort = 'oldest') {
  const newest = sort === 'newest', m = new Map();
  for (const q of list(queue)) {
    if (!q || typeof q !== 'object' || typeof q.name !== 'string') continue;
    const p = projectOf(q), age = ageOf(q, today);
    if (!m.has(p.name)) m.set(p.name, { name: p.name, fromFile: false, items: [] });
    const g = m.get(p.name);
    if (p.fromFile) g.fromFile = true;
    g.items.push({ ...q, age, written: writtenOf(q.content), due: age >= limit });
  }
  return [...m.values()].map((g) => {
    g.items.sort((a, b) => (newest ? a.age - b.age : b.age - a.age) || a.name.localeCompare(b.name));
    const ages = g.items.map((i) => i.age);
    return { ...g, count: g.items.length, oldest: Math.max(...ages), newest: Math.min(...ages), due: g.items.filter((i) => i.due).length };
  }).sort((a, b) => (newest ? a.newest - b.newest : (b.due > 0) - (a.due > 0) || b.oldest - a.oldest) || a.name.localeCompare(b.name));
}

// A typed answer as P9 takes it: one line (line breaks become " / "), no control characters, trimmed.
export const oneLine = (text) => String(text ?? '').split(/\r\n|\r|\n|\u2028|\u2029/)
  .map((l) => l.replace(/[\x00-\x1f\x7f]/g, ' ').trim()).filter(Boolean).join(' / ');

// The choices an item offers, read from its text: a **Options:** line split into
// numbered options ("1. ... 2. ..."), the agent's pick from a **Pick:** line starting with a number, else the first
// option saying "my pick" / "(recommended)" / "recommended:". With no options, a **Do:** line asking for "yes or no"
// gives the options yes and no, the pick from a Pick line starting with yes or no. -> { options: [{ n, text }], pick
// (an option's n or null), pickText (the Pick line's words), yesNo }. The answer a choice sends: the word for yes/no, else the option's number.
const FIELD = /^\*\*(Do|Options|Then I'll):\*\*(.*(?:\n(?![ \t]*$)(?!\*\*[^*\n]+:\*\*).*)*)/gm;
const OPTION = /(?:^|(?<=\s))(\d{1,2})[.)]\s+/g;
const PICK_LINE = /^\*\*Pick:\*\*[ \t]*(.*)$/m;
const PICKED = /\bmy pick\b|\(recommended\)|\brecommended:|^\*\*Pick:\*\*\s*\S/im;
const FIXED = /\byes or no\b|\byes\/no\b|\breply "?ok\b|"(?:apply|skip|all fine|signed off)"/i;
export function choicesOf(content) {
  const text = String(content ?? ''), fields = {};
  for (const m of text.matchAll(FIELD)) fields[m[1]] = m[2].split(/\s+/).filter(Boolean).join(' ');
  const raw = fields.Options ?? '', marks = [...raw.matchAll(OPTION)];
  let options = marks.map((m, i) => ({ n: Number(m[1]),
    text: raw.slice(m.index + m[0].length, i + 1 < marks.length ? marks[i + 1].index : raw.length).trim().replace(/[\s,;—-]*\bor none of these\.?$/i, '') })); // a trailing 'or none of these' goes; an option that IS 'none of these' stays
  const pickText = text.match(PICK_LINE)?.[1].trim() ?? '';
  let pick = null;
  if (options.length) {
    const lead = pickText.match(/^(\d{1,2})\b/);
    pick = lead ? Number(lead[1]) : options.find((o) => PICKED.test(o.text))?.n ?? null;
  } else if (FIXED.test(fields.Do ?? '') && /\byes\b/i.test(fields.Do ?? '')) {
    options = [{ n: 1, text: 'yes' }, { n: 2, text: 'no' }];
    const low = pickText.toLowerCase();
    pick = low.startsWith('yes') ? 1 : low.startsWith('no') ? 2 : null;
  }
  if (pick !== null && !options.some((o) => o.n === pick)) pick = null;
  return { options, pick, pickText, yesNo: options.length > 0 && options.every((o) => o.text === 'yes' || o.text === 'no') };
}
export const choiceAnswer = (c, n) => { const o = c?.options?.find((x) => x.n === n); return !o ? '' : c.yesNo ? o.text : String(o.n); };

export const DECISIONS = [['agent', 'Hand to Claude'], ['park', `Park ${PARK_DAYS / 7} weeks`], ['drop', 'Drop']];
// A decision as the one-line answer written into the file.
export function decisionText(kind, today) {
  if (kind === 'agent') return 'Decision: hand to Claude';
  if (kind === 'park') return `Decision: park until ${addDays(today, PARK_DAYS)}`;
  if (kind === 'drop') return 'Decision: drop';
  return '';
}

// The sweep: a job on the user's own machine that runs at every even hour of their local time and hands
// answered items to a Claude run. It skips a file changed in the last SWEEP_SETTLE_MIN minutes, so an answer saved now
// is picked up by the first even hour at least that far away, plus SWEEP_MARGIN_MIN: the file is written a moment after
// the click and the timer fires a few seconds late, so an hour exactly 30 min away would find it still settling
// (review panel 2026-12-01). The choice shows only where the space has its button.
export const SWEEP_BUTTON = 'feed-sweep';
export const SWEEP_SETTLE_MIN = 30, SWEEP_MARGIN_MIN = 5;
const HOUR = 3600e3;
// timeZone only for the tests; the page uses the viewer's own zone (the sweep runs on that same machine).
export function nextSweep(now, timeZone) {
  const hour = new Intl.DateTimeFormat('en-US', { hour: 'numeric', hourCycle: 'h23', ...(timeZone ? { timeZone } : {}) });
  let t = Math.ceil((now + (SWEEP_SETTLE_MIN + SWEEP_MARGIN_MIN) * 60e3) / HOUR) * HOUR; // assumes a whole-hour offset from UTC
  while (Number(hour.format(t)) % 2) t += HOUR;
  return t;
}
// "2:00 PM, in 1 h 20 min" (timeZone only for the tests; the page shows the viewer's own clock).
export function sweepWhen(at, now, timeZone) {
  const mins = Math.max(0, Math.round((at - now) / 60e3)), h = Math.floor(mins / 60), m = mins % 60;
  const clock = new Date(at).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', ...(timeZone ? { timeZone } : {}) });
  return `${clock}, in ${[h && `${h} h`, (m || !h) && `${m} min`].filter(Boolean).join(' ')}`;
}

// The one chat a save starts ("Send to Claude now"): for a project, or (project null) for the panel with every project.
export const chatTitleFor = (project) => { const t = 'Waiting: ' + (project == null ? 'all projects' : String(project).replace(/\s+/g, ' ').trim()); return t.length > 120 ? t.slice(0, 119) + '…' : t; };
export function claudePrompt(project, names) {
  return [
    project == null ? "I just answered waiting items from several projects in P9's Bento board."
      : `I just answered waiting items for the project "${String(project).replace(/\s+/g, ' ').trim()}" in P9's Bento board.`,
    'Each answer is now on the answer line (A. or Answer:) of its file in the waiting folder:',
    ...list(names).map((n) => '- ' + n),
    '',
    'Read each file and carry out its answer. A "Decision:" answer means: hand to Claude = you decide, do it, and tell me what you chose;',
    'park until a date = leave it until that date; drop = close it without doing it.',
    'Then tell me in a few lines what you did with each one.',
  ].join('\n');
}

// Your record (phase 8): how fast waiting items get answered. The numbers come from the data tile RECORD_TILE, whose
// script (the workspace's mc-data.py record) prints a stat with a record object: answered cards (from _waiting/_archive,
// Written: to the day git moved them there) split into same day, within 3 days and longer, plus every open card's age.
// The limit is K9's own (this space's), so the open ages come whole and K9 counts the ones past it.
export const RECORD_TILE = 'tile-record';
const whole = (n) => (Number.isInteger(n) && n >= 0 ? n : null);
// The tile's answer ({ shape } or { json }) -> the record, checked, or null.
export function recordOf(a) {
  const r = (a?.shape ?? a?.json)?.record;
  if (!r || typeof r !== 'object') return null;
  const keys = ['answered', 'sameDay', 'within3', 'longer', 'longest', 'median'];
  if (keys.some((k) => whole(r[k]) === null) || !Array.isArray(r.open) || !r.open.every((n) => whole(n) !== null)) return null;
  if (r.sameDay + r.within3 + r.longer !== r.answered) return null;
  return { ...Object.fromEntries(keys.map((k) => [k, r[k]])), unknown: whole(r.unknown) ?? 0, open: r.open.slice() };
}
// The words and bar sizes for the panel (plain text, no HTML). An age equal to the limit is past it, as in groupWaiting.
export function recordSummary(r, limit) {
  const past = r.open.filter((n) => n >= limit).length;
  const days = (n) => `${n} ${n === 1 ? 'day' : 'days'}`;
  return {
    answered: r.answered ? `${r.answered} answered. ${r.sameDay} the same day, ${r.within3} within 3 days, ${r.longer} took longer${r.longer ? ` (the longest ${days(r.longest)})` : ''}.`
      : 'Nothing answered yet.',
    open: r.open.length ? `${r.open.length} still open. ${past} ${past === 1 ? 'is' : 'are'} past ${days(limit)}; half are older than ${days(r.median)}.`
      : 'Nothing open.',
    unknown: r.unknown ? `${r.unknown} answered ${r.unknown === 1 ? 'card has' : 'cards have'} no Written date, so ${r.unknown === 1 ? 'it is' : 'they are'} not counted.` : '',
    bars: { answered: [r.sameDay, r.within3, r.longer], open: [r.open.length - past, past] },
  };
}

// The side panel's top and bottom (phase 12): inside the box that clips the board, so a host app's header and
// status line stay clear (P9 draws its header over the Bento pane); the whole window when nothing clips.
export function sideInset(clip, winH) {
  if (!clip || !(winH > 0)) return { top: 0, bottom: 0 };
  const top = Math.max(0, Math.round(clip.top)), bottom = Math.max(0, Math.round(winH - clip.bottom));
  return top + bottom < winH ? { top, bottom } : { top: 0, bottom: 0 };
}
