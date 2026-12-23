// How a title answers the word after @: 2 it starts with it, 1 a later word in it does, 0 neither.
/** @param {string} title @param {string} word */
export function atMatch(title, word) {
  const t = title.toLowerCase(), w = word.toLowerCase();
  if (t.startsWith(w)) return 2;
  for (let i = t.indexOf(w); i > 0; i = t.indexOf(w, i + 1)) if (!/[\p{L}\p{N}]/u.test(t[i - 1])) return 1;
  return 0;
}
