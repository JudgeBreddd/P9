// The @names in a message: where each chat the user picked from the @ list stands in the text. The box, the sent message and
// the send itself read them the same way, so what is coloured is what links.
/** @template {{ title: string }} N @param {string} text @param {N[]} names @returns {(string | N)[]} */
export function nameParts(text, names) {
  const by = new Map(names.map((n) => [n.title, n]));
  if (!by.size || !text.includes('@')) return text ? [text] : [];
  // The longest title first: "Plan" never takes the front of "Plan review".
  const any = [...by.keys()].filter(Boolean).sort((a, b) => b.length - a.length).map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
  if (!any) return [text];
  return text.split(new RegExp(`(?<![\\w/@])@(${any})(?!\\w)`, 'gu')).map((p, i) => i % 2 ? by.get(p) ?? '@' + p : p).filter(Boolean);
}
// Two picked chats with one title: as many as the text has that title, the ones picked last.
/** @template {{ title: string }} N @param {string} text @param {N[]} names @returns {N[]} the ones the text names */
export function namesIn(text, names) {
  const left = new Map();
  for (const p of nameParts(text, names)) if (typeof p !== 'string') left.set(p.title, (left.get(p.title) ?? 0) + 1);
  return [...names].reverse().filter((n) => { const k = left.get(n.title) ?? 0; left.set(n.title, k - 1); return k > 0; }).reverse();
}
// How a title answers the word after @: 2 it starts with it, 1 a later word in it does, 0 neither.
/** @param {string} title @param {string} word */
export function atMatch(title, word) {
  const t = title.toLowerCase(), w = word.toLowerCase();
  if (t.startsWith(w)) return 2;
  for (let i = t.indexOf(w); i > 0; i = t.indexOf(w, i + 1)) if (!/[\p{L}\p{N}]/u.test(t[i - 1])) return 1;
  return 0;
}
// A provider's own colour (styles/next.css); one without a colour of its own takes the accent.
/** @param {string | undefined} agent */
export const agentColour = (agent) => `var(--agent-${/^[\w-]+$/.test(agent ?? '') ? agent : 'none'}, var(--ring))`;
