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
/** @template {{ title: string }} N @param {string} text @param {N[]} names @returns {N[]} the ones the text names */
export const namesIn = (text, names) => names.filter((n) => nameParts(text, [n]).some((p) => typeof p !== 'string'));
// A provider's own colour (styles/next.css); one without a colour of its own takes the accent.
/** @param {string | undefined} agent */
export const agentColour = (agent) => `var(--agent-${/^[\w-]+$/.test(agent ?? '') ? agent : 'none'}, var(--ring))`;
