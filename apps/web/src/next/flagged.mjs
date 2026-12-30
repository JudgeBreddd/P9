// Which part of a long request an approval's card shows: the lines around what the reason quotes.
const SIDE = 400, LINES = 3, PLACES = 5;

// Longer than this, a card folds it and shows a part.
export const isLong = text => text.length > 1200 || text.split('\n').length > 15;

const QUOTES = /`([^`]+)`|"([^"]+)"|“([^”]+)”|‘([^’]+)’|(?<!\w)'([^']+)'(?!\w)/g;
// What a reason quotes, longest first, without the dots of a quote it shortened.
const quotesIn = reason => [...new Set([...(reason ?? '').matchAll(QUOTES)].map(m => m.slice(1).find(Boolean).replace(/(?:…|\.\.\.)\s*$/, '').trim()).filter(q => q.length > 1))]
  .sort((a, b) => b.length - a.length);

// A few lines on each side, never half an emoji.
const before = (text, at) => text.slice(Math.max(0, at - SIDE), at).split('\n').slice(-LINES - 1).join('\n').replace(/^[\udc00-\udfff]/, '');
const after = (text, at) => text.slice(at, at + SIDE).split('\n').slice(0, LINES + 1).join('\n').replace(/[\ud800-\udbff]$/, '');

/**
 * The places of text the reason quotes, in the text's order: each with its line number, the quoted text and what stands
 * around it. more: how many further ones are not listed. Every quote gets its first place before any gets a second, so
 * a common word cannot push out the line that matters. None: the reason quotes nothing of the text.
 * @param {string} text @param {string} [reason]
 */
export function flagged(text, reason) {
  // A quoted word counts where it stands alone, and inside other words only after those.
  const alone = m => !(/^\w/.test(m[0]) && /[\w-]/.test(text[m.index - 1] ?? '')) && !(/\w$/.test(m[0]) && /[\w-]/.test(text[m.index + m[0].length] ?? ''));
  const hits = quotesIn(reason).map(q => {
    const all = [...text.matchAll(new RegExp(q.split(/\s+/).map(w => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('\\s+'), 'g'))];
    return all.map(m => ({ at: m.index, end: m.index + m[0].length, inside: !alone(m) })).sort((a, b) => a.inside - b.inside);
  });
  const places = [];
  let more = 0;
  for (const hit of [...hits.flatMap(list => list.slice(0, 1)), ...hits.flatMap(list => list.slice(1)).sort((a, b) => a.inside - b.inside)]) {
    if (places.some(p => hit.at >= p.from && hit.end <= p.to)) continue; // already on the card, around another one
    if (places.length === PLACES) { more++; continue; }
    const head = before(text, hit.at), tail = after(text, hit.end);
    places.push({ line: text.slice(0, hit.at).split('\n').length, head, hit: text.slice(hit.at, hit.end), tail, from: hit.at - head.length, to: hit.end + tail.length });
  }
  return { places: places.sort((a, b) => a.from - b.from), more };
}

/** The first lines of a text, for a card whose reason points at none. @param {string} text */
export const opening = text => after(text, 0);
