// The widget style kit: the page's theme colours and a few ready parts as plain CSS classes, put into every card frame,
// so a widget an agent writes (or one from community/widgets) matches the board in every theme, light and dark.
// The frame is its own document and cannot see the page's CSS variables, so K9 copies their values in when it draws.

// A card's name for each colour, the page's theme variables it copies (the first one set), and what it uses when the
// page has none. The themes name their status colours --ok and --warn (a few also --success); the fallbacks are K9's own.
const TOKENS = [
  ['bg', '--background', 'Canvas'], ['card', '--card', 'Canvas'], ['text', '--foreground', 'CanvasText'],
  ['muted', '--muted-foreground', 'GrayText'], ['line', '--border', 'color-mix(in oklab, CanvasText 15%, transparent)'],
  ['accent', '--primary', 'LinkText'], ['good', ['--ok', '--success'], 'oklch(0.75 0.14 165)'], ['warn', ['--warn', '--warning'], 'oklch(0.8 0.15 80)'],
  ['bad', '--destructive', 'red'], ['radius', '--radius', '0.5rem'],
  // A visual reply's own (VISUAL): P9's blue for what matters, the theme's --ring (most themes' --primary and so --brand
  // are the ink or another colour), or P9's starlight blue where --ring is a grey (BLUE, light and dark), and its type.
  ['blue', '--ring', ''], ['font', '--font-sans', 'system-ui, sans-serif'], ['mono', '--font-mono', 'ui-monospace, monospace'],
];

// Every rule is :where(), so it weighs nothing: a card's own CSS always wins over the kit.
const PARTS = ':where(.is-good){--p9-tone:var(--p9-good)}:where(.is-warn){--p9-tone:var(--p9-warn)}:where(.is-bad){--p9-tone:var(--p9-bad)}'
  + ':where(.p9-row){display:flex;align-items:center;justify-content:space-between;gap:.5em;padding:.35em 0}'
  + ':where(.p9-row+.p9-row,.p9-list>li+li){border-top:1px solid var(--p9-line)}'
  + ':where(.p9-stat){font-size:2em;font-weight:650;line-height:1.1;font-variant-numeric:tabular-nums}'
  + ':where(.p9-muted){color:var(--p9-muted);font-size:.85em}'
  + ':where(.p9-bar){height:.5em;border-radius:999px;background:var(--p9-line);overflow:hidden}'
  + ':where(.p9-bar>*){display:block;height:100%;border-radius:inherit;background:var(--p9-tone,var(--p9-accent))}'
  + ':where(.p9-dot){display:inline-block;width:.6em;height:.6em;border-radius:50%;background:var(--p9-tone,var(--p9-muted))}'
  + ':where(.p9-list){list-style:none;margin:0;padding:0}:where(.p9-list>li){padding:.35em 0}'
  + ':where(.p9-badge){display:inline-block;padding:.1em .55em;border-radius:999px;font-size:.8em;'
  + 'color:var(--p9-tone,var(--p9-muted));border:1px solid color-mix(in oklab,var(--p9-tone,var(--p9-muted)) 45%,transparent)}';

// A visual reply (artifact.mjs mountVisual) gets the kit and this after it: P9's type and text colour on the page, and its
// table (header, a line between rows, numbers right-aligned in their own digits, wide ones scroll sideways). :where() too,
// so a visual's own CSS wins. A td or th with data-num or align=right (helpers.mjs sets it on a Markdown table's number columns) aligns right.
export const VISUAL = '<style>:where(body){font-family:var(--p9-font);color:var(--p9-text);font-size:14px;line-height:1.55}'
  + ':where(code,pre,kbd){font-family:var(--p9-mono)}:where(a){color:var(--p9-blue)}'
  + ':where(table){border-collapse:collapse;display:block;max-width:100%;overflow-x:auto;font-variant-numeric:tabular-nums}'
  + ':where(th,td){padding:.45em .9em;text-align:left;vertical-align:top}:where(th,[data-num]){white-space:nowrap}:where(td){border-top:1px solid var(--p9-line)}'
  + ':where(th){font-weight:550;font-size:.92em;color:var(--p9-muted);border-bottom:1px solid var(--p9-line)}:where(tr:first-child>td){border-top:0}'
  + ':where(th,td):first-child{padding-left:0}:where([data-num],[align=right]){text-align:right}</style>';

const BLUE = ['#3a5fc8', '#8ca6ec']; // light (6:1 on white), dark (next.css --accent-starlight)

// -> the kit's CSS for a frame: the page's light or dark scheme (over a card's own, so system colours match P9) and its
// theme colours. read(name): the page's value of a theme variable ('' when it has none).
export function kitCss(dark, read = (v) => getComputedStyle(document.documentElement).getPropertyValue(v)) {
  const vars = TOKENS.map(([name, from, none]) => {
    let v = [from].flat().map((f) => String(read(f) ?? '').trim()).find(Boolean) ?? '';
    if (name === 'blue' && (!v || /^oklch\(\S+ 0[ )]/.test(v))) v = BLUE[+dark]; // ponytail: a grey written as oklch(L 0 …) only, the form P9's own themes use
    return `--p9-${name}:${v && !/[<>{};\\]|\/\*/.test(v) ? v : none}`; // a value that could end the rule or open a comment is not copied
  });
  return `:where(:root){color-scheme:${dark ? 'dark' : 'light'} !important;${vars.join(';')}}${PARTS}`;
}

// Every card frame (Bento's frameCard, Mission's mountCard) adds kitTag() after the card's HTML, then kitFollow(frame)
// once the frame is in the page: on a theme switch (html's class, data-theme) each drawn frame gets the new kit in place;
// the frame page puts it in the last style[data-p9-kit]. One observer serves every frame; a frame no longer in the page is
// dropped when the next one is followed or on the next theme switch. One not yet in the page is kept until the next switch, so a
// frame followed just before its box is attached still hears it, and one already taken out cannot hold the observer forever.
// kitFollow returns stop().
const isDark = () => !!globalThis.document?.documentElement.classList.contains('dark');
export const kitTag = () => `<style data-p9-kit>${kitCss(isDark())}</style>`;
const frames = new Set();
const theme = () => { const d = document.documentElement; return [isDark(), d.dataset?.theme, d.hasAttribute?.('data-amoled')].join(); };
let look = null;
const inPage = new WeakSet(); // frames seen in the page: only those count as taken out when they are not (one followed before its box is attached stays)
const prune = (switched = false) => { for (const f of frames) if (f.isConnected) inPage.add(f); else if (switched || inPage.has(f)) frames.delete(f); if (!frames.size) { look?.disconnect(); look = null; } };
export function kitFollow(frame) {
  if (typeof MutationObserver !== 'function') return () => {};
  prune();
  frames.add(frame); if (frame.isConnected) inPage.add(frame);
  if (!look) {
    let was = theme();
    look = new MutationObserver(() => {
      const now = theme();
      prune(now !== was); was = now; // another class on html (a pop-up opening) is no switch
      const css = kitCss(isDark());
      for (const f of frames) f.contentWindow?.postMessage({ p9: 'theme', css }, '*');
    });
    look.observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'data-theme', 'data-amoled'] });
  }
  return () => { frames.delete(frame); if (!frames.size) prune(); };
}

// The one-page guide an agent gets with the user's ask (omakase.mjs); community/widgets/README.md says the same.
export const KIT_GUIDE = [
  'P9 puts a style kit into the card frame; use it so the widget matches P9 in every theme, light and dark:',
  '- Colours: var(--p9-text), --p9-muted, --p9-accent, --p9-line, --p9-card, --p9-bg, and for state --p9-good,',
  '  --p9-warn, --p9-bad; corners var(--p9-radius). Write no colour of your own (no #hex, rgb() or hsl()).',
  '- Ready parts: .p9-row (label left, value right; rows get a line between), .p9-stat (the big number),',
  '  .p9-muted (small grey text), .p9-bar with one child whose width is the share, .p9-dot (status dot),',
  '  .p9-list (a ul with lines between items), .p9-badge (a small pill). Add is-good, is-warn or is-bad to a',
  '  dot, badge or bar for its state colour.',
];
