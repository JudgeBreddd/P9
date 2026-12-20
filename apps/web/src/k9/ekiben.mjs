// Ekiben (the station bentos, one from every place) = community widgets (phase 6). They live in P9's repo, in
// community/widgets/<slug>/ (widget.json + card.html, the same folder format as folder.mjs), reviewed in P9's pull request
// flow. The host hands the copies built into P9 to mountK9 with group 'ekiben'; the Add panel also lists main's widgets
// (catalog.mjs), and an installed one is kept pinned here (withPins). Unlike your own
// widgets they are not on the board until you add one from "+ Add" (a layout holds a community widget once it has a spot
// for it, so Reset sends them back to the panel). "Share to Ekiben" turns one of your widgets into the files and PR text
// for that folder; K9 never pushes anything: the host keeps the draft (K9's dev page keeps it in a git-ignored folder), and
// the user posts it.
import { slug, loadFolders } from './folder.mjs';
import { PINS_BYTES } from '../../../../packages/protocol/index.mjs';

// The "+ Add" panel's three groups, with the plain-English subtitle the UI shows beside each name.
export const GROUPS = [
  { id: 'makunouchi', name: 'Makunouchi', sub: 'built in', about: 'Built in: widgets that come with P9' },
  { id: 'tezukuri', name: 'Tezukuri', sub: 'custom', about: 'Custom: widgets you or an agent made' },
  { id: 'ekiben', name: 'Ekiben', sub: 'community', about: 'Community: widgets installed from the community catalog' },
];
export const groupOf = (inst) => (inst?.type === 'folder' ? (inst.group === 'ekiben' ? 'ekiben' : 'tezukuri') : 'makunouchi');
// A community widget, or a copy of any widget, is on a layout's board only once that layout has a spot for it; everything
// else is on unless hidden.
export const onBoard = (layout, inst) => (groupOf(inst) !== 'ekiben' && !inst.copy) || Object.hasOwn(layout?.items ?? {}, inst.key);
// A widget may sit on the board more than once (three clocks in three time zones): each copy is its own tile key, the
// widget's key and ~n, with its own spot, view and settings. It draws the widget it copies.
const COPY = /^(.+)~([2-9]|[1-9]\d)$/;
export const copyBase = (key) => COPY.exec(key)?.[1] ?? null;
export const copyOf = (base, key) => ({ ...base, key, copy: base.key, title: `${base.title ?? base.key} ${COPY.exec(key)[2]}` });

// Community widgets installed from the catalog (catalog.mjs): { slug: { commit, tree, json, html } }. Each is the copy read
// at that commit and never changes until Update replaces it, so a widget on the board keeps working offline and whatever
// main does next. Kept in the space file (the board's pins field) when P9 keeps the board there, so every machine and the
// p9 tools see the same ones; else in this browser (pinLoad), shared by every space. A space file takes this browser's
// ones once (k9.mjs: the file's own win by slug), on its first save from here.
const PINS = 'k9.community.v1';
export function pinLoad(storage) {
  try { const v = JSON.parse(storage.getItem(PINS) || '{}'); return v && typeof v === 'object' && !Array.isArray(v) ? v : {}; } catch { return {}; }
}
// The host's widgets with each installed copy (pins, as above) in place of the one that came with P9 (same slug, same key on the board).
export function withPins(widgets, pins) {
  const kept = Object.entries(pins ?? {}).filter(([from, p]) => p && typeof p === 'object' && loadFolders([{ from, json: p.json, html: p.html }]).ok.length); // a copy that no longer loads leaves the bundled one
  const mine = new Set(kept.map(([slug]) => slug));
  return [...widgets.filter((w) => w?.group !== 'ekiben' || !mine.has(w.from)),
    ...kept.map(([slug, p]) => ({ from: slug, json: p.json, html: p.html, group: 'ekiben', pin: { slug, commit: p.commit, tree: p.tree } }))];
}
// The installed copies are too much for the space file together (the file's own check, boardProblem, refuses the same).
export const pinsTooBig = (pins) => new TextEncoder().encode(JSON.stringify(pins)).length > PINS_BYTES;
// Keeps one catalog widget ({ slug, commit, tree, json, html }) as installed in this browser, or drops one (w: its slug alone);
// false when this browser would not store it.
export function pinSave(storage, w) {
  const all = pinLoad(storage);
  if (typeof w === 'string') delete all[w]; else all[w.slug] = { commit: w.commit, tree: w.tree, json: w.json, html: w.html };
  try { storage.setItem(PINS, JSON.stringify(all)); return true; } catch { return false; }
}

// A colour of the card's own: #hex in a CSS value, a colour function, a colour name in a colour property, or a script
// setting one (#hex or a colour name in the string given to .style.x =, fillStyle, strokeStyle, shadowColor or setProperty;
// a link's '#add' or a class called 'red' is no colour). System colours (Canvas, GrayText),
// currentColor and transparent follow the theme, so they pass. Advisory: a reviewer note, never a block.
// ponytail: the common colour names, not all 148; a rare one (papayawhip) slips through to the reviewer.
const NAMED = 'red|green|blue|black|white|gr[ae]y|silver|maroon|purple|fuchsia|lime|olive|yellow|navy|teal|aqua|orange|pink|gold|brown|tan|crimson|coral|salmon|tomato|violet|indigo|cyan|magenta|beige|ivory|khaki|lavender|plum|orchid|turquoise|chocolate|firebrick|hotpink|deeppink|skyblue|steelblue|royalblue|dodgerblue|seagreen|forestgreen|limegreen|rebeccapurple|whitesmoke|(?:dark|light)(?:red|blue|green|gr[ae]y)';
const CSS_OWN = new RegExp(`:[^;{}]*#[0-9a-f]{3,8}\\b(?![^;{}]*\\{)|\\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch)\\(|(?:^|[;{\\s"'])(?:color|background(?:-color)?|border(?:-(?:top|right|bottom|left))?(?:-color)?|outline(?:-color)?|fill|stroke|caret-color|accent-color|(?:box|text)-shadow)\\s*:[^;{}"]*\\b(?:${NAMED})\\b`, 'i');
const JS_OWN = new RegExp(`(?:\\.style\\.\\w+\\s*=|\\b(?:fillStyle|strokeStyle|shadowColor)\\s*=|\\bsetProperty\\([^,)]*,)\\s*(['"\`])[^'"\`\\n]*?(?:#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})(?![\\w-])|\\b(?:${NAMED})\\b)[^'"\`\\n]*\\1`, 'i');
// Only where a colour is set: style blocks; style= and the SVG colour attributes (fill, stroke, ...) in tags, quoted or
// not, comments out (a tag a script builds as a string counts, a script's own words do not; a quoted > does not end a tag);
// and scripts. url() and var() are taken out (a file or token name is no colour).
const noRefs = (text) => text.replace(/\b(?:url|var)\([^()]*\)/gi, '');
const ownColours = (html) => [...html.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style[^>]*>/gi)].map(([, css]) => css)
  .concat((html.match(/<!--[\s\S]*?-->|<[a-z](?:[^>"']|"[^"]*"|'[^']*')*>/gi) ?? []).filter((t) => !t.startsWith('<!--')).flatMap((tag) => [...tag.matchAll(/\s(style|fill|stroke|color|stop-color|flood-color|lighting-color)\s*=\s*(?:(["'])([\s\S]*?)\2|([^\s>"'`=]+))/gi)]
    .map(([, name, , q, u]) => (/^style$/i.test(name) ? ';' : ';fill:') + (q ?? u)))).some((css) => CSS_OWN.test(noRefs(css)))
  || [...html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script[^>]*>/gi)].some(([, js]) => JS_OWN.test(noRefs(js)));

// Things in a card.html that P9's card frame blocks (no network, no storage, no parent page), as sentences for the
// reviewer. Blocked anyway; the note only saves a reviewer from merging a widget that can never work.
const BLOCKED = [
  [/\bfetch\s*\(|XMLHttpRequest|WebSocket|EventSource|sendBeacon/, 'asks the network (fetch, XHR, WebSocket): the frame blocks it, so the widget must get its data from P9 instead.'],
  [/localStorage|sessionStorage|indexedDB|document\.cookie/, 'uses browser storage or cookies: the frame has none, so it forgets everything on reload.'],
  [/\b(parent|top|opener)\s*\.|window\.p9(?!(settings|kept|keep|answer)\b)/, 'reaches for the page around it (parent, top, window.p9): the frame cuts it off.'],
  [/<(script|link|img|iframe)\b[^>]*\b(src|href)\s*=\s*["']?(https?:)?\/\//i, 'loads a file from another site: the frame blocks it; put the CSS and JS inline.'],
  [/<form\b/i, 'has a form: the frame does not allow forms to send.'],
  // Not blocked, but it will not fit every theme: a colour of its own instead of the style kit's (kit.mjs).
  [ownColours, 'writes its own colours (#hex, rgb(), hsl(), a colour name): use the style kit\'s var(--p9-text) and the rest, so it fits every theme.'],
];
export const cardNotes = (html) => BLOCKED.filter(([t]) => (typeof t === 'function' ? t(String(html)) : t.test(String(html)))).map(([, say]) => 'card.html ' + say);

// What the Add panel says a widget asks for, before it is added: a community widget's settings and the data it needs,
// and, for any widget, that it can answer your Asks.
export const ASKS_LINE = 'Can read and answer your Asks';
export const needsOf = (i) => [groupOf(i) === 'ekiben' && i.settings?.length ? 'Settings: ' + i.settings.map((x) => x.label).join(', ') : '',
  groupOf(i) === 'ekiben' && i.data ? `Needs the data tile or card "${i.data}" in your space` : '', i.uses?.includes('asks') ? ASKS_LINE : ''].filter(Boolean).join(' · ');

// The review checklist, the same lines as community/widgets/README.md in P9's repo.
export const CHECKLIST = [
  'widget.json has only name, about, author, size, data, settings and uses, and Bento loads it (no "not loaded" note)',
  'a widget with uses: asks answers only on a click (or Enter in its text box), never on its own',
  'any memory it keeps with p9keep is small (under 4 KB) and works when p9settings and p9kept are missing',
  'card.html is inline CSS and JS only: no network, no storage, no files from other sites',
  'it follows the light and dark color scheme',
  'it uses the style kit\'s colours, none of its own (no #hex, rgb() or hsl())',
  'it reads only the data it names, and that data says nothing private',
  'it looks right at its size and one step smaller',
  'Minimal (html data-view="min") is one line about 40px tall, or the card leaves it to Bento\'s title line',
  'Expanded (data-view="exp") shows everything and nothing scrolls inside it',
];

// One of your widgets -> the files for community/widgets/<slug>/ and the PR's title and body. Nothing is sent anywhere.
export function shareDraft(inst, { author } = {}) {
  const name = inst.title, s = slug(name);
  const json = { name, about: inst.text, author: inst.author || author || 'you', size: inst.size ?? { w: 4, h: 4 } };
  if (inst.data) json.data = inst.data;
  if (Array.isArray(inst.settings) && inst.settings.length) json.settings = inst.settings;
  if (inst.uses?.length) json.uses = inst.uses;
  const notes = cardNotes(inst.html);
  if (inst.data) notes.push(`widget.json names the data "${inst.data}": that id is in your space; someone else's space needs a data tile or card with the same id, or the widget shows no data.`);
  const body = [
    `Adds the community widget **${name}** at \`community/widgets/${s}/\`.`,
    '',
    `What it shows: ${inst.text}`,
    `Size: ${json.size.w} × ${json.size.h}${inst.data ? ` · data: \`${inst.data}\`` : ' · no data'}`,
    '',
    notes.length ? '**Notes for the reviewer**\n' + notes.map((n) => '- ' + n).join('\n') + '\n' : '',
    '**Review checklist** (from `community/widgets/README.md`)',
    ...CHECKLIST.map((c) => '- [ ] ' + c),
    '',
    'Prepared with "Share to Ekiben" in Bento.',
  ].filter((l, i, a) => l !== '' || a[i - 1] !== '').join('\n');
  return {
    slug: s,
    folder: `community/widgets/${s}/`,
    files: { 'widget.json': JSON.stringify(json, null, 2) + '\n', 'card.html': inst.html.endsWith('\n') ? inst.html : inst.html + '\n' },
    title: `Ekiben: add the ${name} widget`,
    body,
    notes,
  };
}

// The whole draft as one text, for a host that can't keep files (copy it into the PR by hand).
export const draftText = (d) => [`# ${d.title}`, '', d.body, '', ...Object.entries(d.files).flatMap(([f, text]) => [`## ${d.folder}${f}`, '', '```' + (f.endsWith('.json') ? 'json' : 'html'), text.trimEnd(), '```', ''])].join('\n');
