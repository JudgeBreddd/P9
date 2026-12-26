// Which parts of the message box the user typed: only those can be read as the user's own words (server
// project-memory.mjs). Anything else in the box was pasted, picked, brought back or put there by the app. The app's own
// writes need no mark: a change nobody marked as typed is not. A message that comes back to the box counts as not typed.
/** @typedef {{ text: string, spans: number[][] }} Mine the box's text when it was last looked at, and its typed pieces */
const KEYS = /^(insertText|insertLineBreak|insertParagraph|insertCompositionText|insertFromComposition|insertReplacementText|delete\w*)$/;
// One input event: typed (or dictated), not pasted, dropped or undone. A phone's clipboard can come in as insertText: with
// a line break inside it, it is a paste.
/** @param {{ inputType?: string, data?: string | null }} e */
export const typedInput = (e) => KEYS.test(e.inputType ?? '') && !/.\n|\n./s.test(e.data ?? '');
/** @param {Mine | undefined} mine @param {string} text the box's text now @param {boolean} typed @returns {Mine} */
export function respan(mine, text, typed = false) {
  const { text: was, spans } = mine ?? { text: '', spans: [] };
  if (was === text) return mine ?? { text, spans };
  const most = Math.min(was.length, text.length);
  let a = 0, z = 0;
  while (a < most && was[a] === text[a]) a++;
  while (z < most - a && was[was.length - 1 - z] === text[text.length - 1 - z]) z++;
  const end = was.length - z, by = text.length - was.length, out = /** @type {number[][]} */ ([]);
  const add = (from, to) => { if (to <= from) return; const last = out.at(-1); if (last && last[1] === from) last[1] = to; else out.push([from, to]); };
  for (const [from, to] of spans) add(from, Math.min(to, a));
  if (typed) add(a, text.length - z);
  for (const [from, to] of spans) add(Math.max(from, end) + by, to + by);
  return { text, spans: out };
}
// The typed pieces of a message as it is sent: body ends with the box's text, trimmed. None, or too many to send: undefined.
/** @param {Mine | undefined} mine @param {string} text the box's text @param {string} body */
export function typedOf(mine, text, body) {
  const words = text.trim(), by = body.length - words.length - (text.length - text.trimStart().length);
  if (!words || !body.endsWith(words)) return undefined;
  const from = body.length - words.length;
  const out = respan(mine, text).spans.map(([a, z]) => [Math.max(a + by, from), Math.min(z + by, body.length)]).filter(([a, z]) => z > a);
  return out.length && out.length <= 200 ? out : undefined;
}
