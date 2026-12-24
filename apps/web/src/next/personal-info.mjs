// Likely personal info in a pull request's text (github-marks.tsx): it only points, and it can miss things.
// ponytail: known shapes, not a proof. A key is found by its maker's prefix or by a name such as "token" before it; the
// full key list (apps/server/secret-rules.mjs) is 70 KB of rules, too much for the page. Add a shape here when one is missed.
const NOBODY = /^(?:pi|vagrant|ec2-user|gitpod|circleci|user(?:name)?|you|your-?(?:user-?)?name|me|someone|name|example|runner|node|ubuntu|vscode|codespace|linuxbrew|shared|public|default)$/i;
const FILE = /\.(?:png|jpe?g|gif|svg|webp|[cm]?[jt]sx?|css|json|tgz|gz|zip|map)$/i;
const FAKE = /example|placeholder|your[-_]|changeme|redacted|x{6}|\*{4}|\.{3}|(.)\1{7}/i;
const part = '(?:25[0-5]|2[0-4]\\d|1?\\d?\\d)';
// Others write this text, so no shape may read far ahead from many places in it: every open-ended part has an end or a start.
// [what it is called, its shape, true for a placeholder]. The named group `it` is what is marked, where that is not the whole match.
/** @type {[string, RegExp, ((m: RegExpMatchArray) => boolean)?][]} */
const SHAPES = [
  ['Home folder', /(?:(?<![\p{L}\p{N}_.~-])(?:(?:\/var)?\/home|(?:\/[a-z])?\/Users|\/mnt\/[a-z]\/[Uu]sers)\/|(?<![\p{L}\p{N}_])[A-Za-z]:(?:\\{1,2}|\/)[Uu]sers(?:\\{1,2}|\/))(?<who>[\p{L}\p{N}_](?:[\p{L}\p{N}_.-]*[\p{L}\p{N}_])?)(?:[\\/](?:[\p{L}\p{N}_.@+~-]*[\p{L}\p{N}_~])?)*/gu, (m) => NOBODY.test(m.groups?.who ?? '')],
  ['Email address', /(?<![\w.+%-])[\w.+%-]+@(?<host>(?:[a-z0-9-]+\.)+[a-z]{2,24})(?![\w-])/gi, (m) => /(?:^|\.)(?:example(?:\.(?:com|org|net|edu|co\.uk))?|test|invalid|localhost)$|^users\.noreply\.github\.com$/i.test(m.groups?.host ?? '') || /^(?:git|no-?reply)@/i.test(m[0]) || FILE.test(m[0])],
  // A whole range (10.0.0.0/8) names no machine.
  ['Private network address', new RegExp(`(?<![\\w.])(?:10\\.${part}|172\\.(?:1[6-9]|2\\d|3[01])|192\\.168|100\\.(?:6[4-9]|[7-9]\\d|1[01]\\d|12[0-7]))\\.${part}\\.${part}(?!\\.?\\d|\\w)(?:/\\d{1,2})?`, 'g'), (m) => /\.0\/\d+$/.test(m[0])],
  ['Private network address', /(?<![\w:])f[cde][0-9a-f]{2}:(?:[0-9a-f]{0,4}:){1,6}[0-9a-f]{1,4}(?![\w:])/gi],
  ['Private network address', /(?<![\w.-])[a-z0-9-]+\.[a-z0-9-]+\.ts\.net\b/gi],
  // Written the US way, or with a + and 9 to 15 digits, however they are parted.
  ['Phone number', /(?<![\w.+-])(?:(?:1[ .-]?)?(?:\(\d{3}\) ?|\d{3}[ .-])\d{3}[ .-]\d{4}|\+[1-9](?:[ .()-]{0,2}\d){8,14})(?![\w-]|[.:]\d)/g, (m) => /555\D?01\d\d$|123\D*456\D*7890$|000\D?0000$/.test(m[0])],
  ['Key', /\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_\w{30,}|glpat-[\w-]{18,}|sk-[A-Za-z0-9_-]{20,}|[sr]k_live_[A-Za-z0-9]{16,}|xox[abeoprs]-[\w-]{10,}|(?:AKIA|ASIA)[A-Z0-9]{16}|AIza[\w-]{35}|npm_[A-Za-z0-9]{36}|tskey-[\w-]{16,}|hf_[A-Za-z0-9]{30,}|eyJ[\w-]{10,2000}\.eyJ[\w-]{10,2000}\.[\w-]{10,})/g, (m) => FAKE.test(m[0])],
  ['Key', /-----BEGIN (?:[A-Z]+ )*PRIVATE KEY(?: BLOCK)?-----/g],
  // A name for a secret, then a quoted or bare value with both letters and digits in it.
  ['Key', /(?<![\w-])[\w-]*(?:secret|token|passw(?:or)?d|api[_-]?key|private[_-]?key)["']?\s*[:=]\s*["']?(?<it>(?=[^\s"',;]{0,200}\d)(?=[^\s"',;]{0,200}[A-Za-z])[A-Za-z0-9+/_=-]{16,500})(?![\w.(])/gi, (m) => FAKE.test(m[0])],
];

/** His own words, one a line.
 * @param {string} words */
export const wordList = (words) => [...new Set(words.split('\n').map((w) => w.trim()).filter((w) => w.length > 1))];

// What may not stand beside a word's end: a letter beside a letter, a digit beside a digit. So "ann" is not in "annual", but
// is in "ann_2". A script written without spaces has no such ends.
const UNSPACED = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u;
/** @param {string} c */
const beside = (c) => UNSPACED.test(c) ? '' : /\p{L}/u.test(c) ? '\\p{L}' : /\p{N}/u.test(c) ? '\\p{N}' : '';

/** The whole line each find stands on: what says whether it is still the same one after a push. Finds on one line get the
 * same string, looked up once, so a long line full of them costs one line. One over several lines takes them all.
 * @param {string} text
 * @param {{ at: number; text: string }[]} finds in order, none over another
 * @returns {string[]} */
export function linesOf(text, finds) {
  let from = 0, to = -1, line = '';
  return finds.map((x) => {
    const end = x.at + x.text.length;
    if (end <= to) return line;
    if (x.at >= to) from = text.lastIndexOf('\n', x.at - 1) + 1;
    to = text.indexOf('\n', end); if (to < 0) to = text.length;
    return line = text.slice(from, to);
  });
}

/** The check, with his words in it: text to what it found, in order, none over another.
 * @param {string} words
 * @returns {(text: string) => { at: number; text: string; kind: string }[]} */
export function finder(words) {
  /** @type {Map<string, string[]>} */
  const starts = new Map(); // the words by what may not stand before them, so that is asked once at each place, not once a word
  for (const w of wordList(words).sort((a, b) => b.length - a.length)) {
    const before = beside(String.fromCodePoint(w.codePointAt(0) ?? 0)), after = beside([...w].at(-1) ?? '');
    const as = w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+') + (after && `(?!${after})`);
    starts.set(before, [...starts.get(before) ?? [], as]);
  }
  const mine = starts.size ? new RegExp([...starts].map(([before, own]) => `${before && `(?<!${before})`}(?:${own.join('|')})`).join('|'), 'giu') : null;
  return (text) => {
    /** @type {{ at: number; text: string; kind: string }[]} */
    const all = [];
    for (const [kind, shape, skip] of SHAPES) for (const m of text.matchAll(shape)) {
      if (skip?.(m)) continue;
      const it = m.groups?.it ?? m[0];
      all.push({ at: m.index + m[0].lastIndexOf(it), text: it, kind });
    }
    if (mine) for (const m of text.matchAll(mine)) all.push({ at: m.index, text: m[0], kind: 'Your word' });
    all.sort((a, b) => a.at - b.at || b.text.length - a.text.length);
    let end = 0;
    return all.filter((x) => { if (x.at < end) return false; end = x.at + x.text.length; return true; });
  };
}
