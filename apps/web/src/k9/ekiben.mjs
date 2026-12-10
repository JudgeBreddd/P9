// Ekiben (the station bentos, one from every place) = community widgets (phase 6). They live in P9's repo, in
// community/widgets/<slug>/ (widget.json + card.html, the same folder format as folder.mjs), bundled with P9 and reviewed
// in P9's pull request flow. The host reads that folder and hands the widgets to mountK9 with group 'ekiben'. Unlike your own
// widgets they are not on the board until you add one from "+ Add" (a layout holds a community widget once it has a spot
// for it, so Reset sends them back to the panel). "Share to Ekiben" turns one of your widgets into the files and PR text
// for that folder; K9 never pushes anything: the host keeps the draft (K9's dev page keeps it in a git-ignored folder), and
// the user posts it.
import { slug } from './folder.mjs';

// The "+ Add" panel's three groups, with the plain-English subtitle the UI shows beside each name.
export const GROUPS = [
  { id: 'makunouchi', name: 'Built in', sub: 'comes with P9' },
  { id: 'tezukuri', name: 'Yours', sub: 'made by you or an agent' },
  { id: 'ekiben', name: 'Community', sub: 'shared by others' },
];
export const groupOf = (inst) => (inst?.type === 'folder' ? (inst.group === 'ekiben' ? 'ekiben' : 'tezukuri') : 'makunouchi');
// A community widget is on a layout's board only once that layout has a spot for it; everything else is on unless hidden.
export const onBoard = (layout, inst) => groupOf(inst) !== 'ekiben' || Object.hasOwn(layout?.items ?? {}, inst.key);

// Things in a card.html that P9's card frame blocks (no network, no storage, no parent page), as sentences for the
// reviewer. Blocked anyway; the note only saves a reviewer from merging a widget that can never work.
const BLOCKED = [
  [/\bfetch\s*\(|XMLHttpRequest|WebSocket|EventSource|sendBeacon/, 'asks the network (fetch, XHR, WebSocket): the frame blocks it, so the widget must get its data from P9 instead.'],
  [/localStorage|sessionStorage|indexedDB|document\.cookie/, 'uses browser storage or cookies: the frame has none, so it forgets everything on reload.'],
  [/\b(parent|top|opener)\s*\.|window\.p9(?!(settings|kept|keep)\b)/, 'reaches for the page around it (parent, top, window.p9): the frame cuts it off.'],
  [/<(script|link|img|iframe)\b[^>]*\b(src|href)\s*=\s*["']?(https?:)?\/\//i, 'loads a file from another site: the frame blocks it; put the CSS and JS inline.'],
  [/<form\b/i, 'has a form: the frame does not allow forms to send.'],
  // Not blocked, but it will not fit every theme: a colour of its own instead of the style kit's (kit.mjs).
  [/:[^;{}]*#[0-9a-f]{3,8}\b(?![^;{}]*\{)|\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch)\(/i, 'writes its own colours (#hex, rgb(), hsl()): use the style kit\'s var(--p9-text) and the rest, so it fits every theme.'],
];
export const cardNotes = (html) => BLOCKED.filter(([re]) => re.test(String(html))).map(([, say]) => 'card.html ' + say);

// The review checklist, the same lines as community/widgets/README.md in P9's repo.
export const CHECKLIST = [
  'widget.json has only name, about, author, size, data and settings, and Bento loads it (no "not loaded" note)',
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
    'Prepared with "Share to Community" in Bento.',
  ].filter((l, i, a) => l !== '' || a[i - 1] !== '').join('\n');
  return {
    slug: s,
    folder: `community/widgets/${s}/`,
    files: { 'widget.json': JSON.stringify(json, null, 2) + '\n', 'card.html': inst.html.endsWith('\n') ? inst.html : inst.html + '\n' },
    title: `Community: add the ${name} widget`,
    body,
    notes,
  };
}

// The whole draft as one text, for a host that can't keep files (copy it into the PR by hand).
export const draftText = (d) => [`# ${d.title}`, '', d.body, '', ...Object.entries(d.files).flatMap(([f, text]) => [`## ${d.folder}${f}`, '', '```' + (f.endsWith('.json') ? 'json' : 'html'), text.trimEnd(), '```', ''])].join('\n');
