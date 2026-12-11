// What Mission Control's files may hold, field by field. mission.mjs's parsers check every record against these tables,
// and the P9 MCP server publishes them as JSON Schema with the docs, so what an agent reads is what the parser accepts.
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import icm from './templates/icm.json' with { type: 'json' };
import obsidian from './templates/obsidian.json' with { type: 'json' };
import homelab from './templates/homelab.json' with { type: 'json' };
import blank from './templates/blank.json' with { type: 'json' };
// A section's parts, in the order they draw when its order field names none; the page and the phone read the same list.
import { PARTS, WIDGETS as WIDGET_LIST, PINS_BYTES } from '../../packages/protocol/index.mjs';

export const ID = /^[a-z0-9][a-z0-9-]{0,63}$/;
export function relativePath(value) {
  return typeof value === 'string' && value && !path.isAbsolute(value) && !value.split('/').some((part) => !part || part === '.' || part === '..');
}
export const strings = (value) => Array.isArray(value) && value.every((item) => typeof item === 'string' && item && !item.includes('\0'));
export const optional = (record, key, check) => !(key in record) || check(record[key]);
export const web = (value) => typeof value === 'string' && /^https?:\/\/[^\s]+$/.test(value);
// One file or folder name every system can open: not hidden, no control or reserved characters, not a name Windows keeps for a
// device (CON, nul.txt, "com1 .md", CONIN$, CONOUT$), not ending in a dot or space (the file manager, sync tools and Node could not open or remove those).
export const DEVICE = /^(con|prn|aux|nul|conin\$|conout\$|com[0-9¹²³]|lpt[0-9¹²³])\s*(\.|$)/i;
const windowsOdd = (name) => DEVICE.test(name) || /[. ]$/.test(name);
export const portableName = (name) => typeof name === 'string' && Boolean(name) && !name.startsWith('.') && !/[\x00-\x1f\x7f/\\:*?"<>|]/.test(name) && !windowsOdd(name);

// A page may open with a scheme the user listed in settings.page_schemes. These never open, even when listed (they run code or read files).
const NEVER_SCHEMES = new Set(['javascript', 'file', 'data', 'vbscript', 'blob']);
// Two letters at least, so a Windows drive path (c:\...) is never a scheme.
const SCHEME = /^[a-z][a-z0-9+.-]{1,31}$/;
const schemeOf = (url) => url.match(/^([a-z][a-z0-9+.-]*):/i)?.[1].toLowerCase();
// A space link (threat model row 74): http(s), or another scheme that is not on the never list. Whether it may open is
// settings.page_schemes, checked when it opens: the space is read without the settings.
export const linkUrl = (value) => web(value) || (typeof value === 'string' && value.length <= 2000 && !/[\s\x00-\x1f\x7f]/.test(value)
  && schemeOf(value) !== undefined && !NEVER_SCHEMES.has(schemeOf(value)) && value.length > schemeOf(value).length + 1);
export { NEVER_SCHEMES, schemeOf };
// A page link: http(s), or a scheme from settings.page_schemes that is not on the never list (M6).
const pageUrl = (value, schemes = []) => web(value) || (typeof value === 'string' && value.length <= 2000 && !/[\s\x00-\x1f\x7f]/.test(value)
  && schemeOf(value) !== undefined && !NEVER_SCHEMES.has(schemeOf(value)) && schemes.includes(schemeOf(value)) && value.length > schemeOf(value).length + 1);
// A button argument may be a plain label or {label, choices: [...]}: the server then accepts only those values (M5).
// choices may also name a list P9 fills itself: "plans" is every plan.md under the scripts root (workspace-hub's list).
const NAMED_CHOICES = new Set(['plans']);
const argSpec = (arg) => typeof arg === 'string' || (arg && typeof arg === 'object' && typeof arg.label === 'string'
  && optional(arg, 'choices', (choices) => NAMED_CHOICES.has(choices) || (Array.isArray(choices) && choices.length >= 1 && choices.length <= 50
    && choices.every((choice) => typeof choice === 'string' && choice && choice.length <= 200))));

const text = (value) => typeof value === 'string';
const flag = (value) => typeof value === 'boolean';
const id = { type: 'string', required: true, check: (value) => typeof value === 'string' && ID.test(value),
  doc: 'Lowercase letters, digits and dashes, starting with a letter or digit, at most 64 characters. Unique: a duplicated ID drops every record that has it.' };
// A tile icon: an emoji or a few letters, never a link or a file path (no / \\ :), so nothing is fetched or opened for it.
const icon = { type: 'string', check: (value) => typeof value === 'string' && /^[^\s\x00-\x1f\x7f/\\:]{1,16}$/u.test(value),
  doc: 'The tile icon: an emoji, or up to 16 characters of text with no spaces. Never a link or a file path (no / \\ or :). Omit it for the lettered default.' };
// A tile picture: the name P9 gave a file it stored in the icons folder beside the registry (a hash and an extension), never a path.
export const PICTURE = /^[0-9a-f]{16}\.(png|jpg|webp|ico|svg)$/;
const picture = { type: 'string', check: (value) => typeof value === 'string' && PICTURE.test(value),
  doc: 'The tile picture, set by the Mission edit form: the name of a file P9 stored in the icons folder beside the registry. Never a path or a link.' };
const relative = (doc) => ({ type: 'string', check: relativePath, doc: doc + ' A relative path with / separators and no empty, . or .. parts.' });

// A registry script or app, and a space section's button (which runs like a registry script).
export const RECORD = {
  id,
  title: { type: 'string', required: true, check: text, doc: 'The button label.' },
  icon,
  picture,
  cmd: { type: 'array', items: 'string', required: true, check: (value) => strings(value) && value.length > 0,
    doc: 'The program and its fixed arguments, run without a shell. At least one non-empty string. ~ and ~/workspace expand (to the home folder and settings.scripts_root).' },
  args: { type: 'array', check: (value) => Array.isArray(value) && value.length <= 4 && value.every(argSpec),
    doc: 'Up to 4 arguments the user gives when running it, each a label string, or {label, choices}: 1 to 50 non-empty strings of at most 200 characters, or "plans" for every plan.md under the scripts root; only those are accepted. They go after cmd, before tail.' },
  tail: { type: 'array', items: 'string', check: strings, doc: 'Fixed arguments after the typed ones. Non-empty strings.' },
  cwd: relative('Where it runs, under settings.scripts_root (default: the workspace).'),
  url: { type: 'string', check: web, doc: 'Apps: an http(s) link opened after launch.' },
  repo: { type: 'string', check: (value) => typeof value === 'string' && /^https:\/\/github\.com\/[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})\/[A-Za-z0-9._-]{1,100}$/.test(value) && !/\/\.\.?$/.test(value),
    doc: 'Apps: the app\'s GitHub repository, https://github.com/<owner>/<name> and nothing after it. The overview carries it, so a Mission page may show a GitHub button.' },
  terminal: { type: 'boolean', check: flag, doc: 'Run in a new terminal window instead of capturing output.' },
  confirm: { type: 'boolean', check: flag, doc: 'Ask the user before every run.' },
  print_url: { type: 'boolean', check: flag, doc: 'Apps: run up to 30 s and open the last line it prints if it is an http(s) link.' },
  detach: { type: 'boolean', check: flag, doc: 'Scripts: let what it starts outlive the run.' },
  url_delay: { type: 'integer', check: (value) => Number.isSafeInteger(value) && value >= 0 && value <= 30000, doc: 'Apps: milliseconds to wait before opening url, 0 to 30000.' },
  desc: { type: 'string', check: text, doc: 'One line shown under the title.' },
  group: { type: 'string', check: text, doc: 'The heading it is listed under. A registry group named like a space section joins that section (the first one with the title). A space button keeps its group but draws in its own section.' },
  where: { type: 'string', check: text, doc: 'Which machine it runs on, shown to the user.' },
};
export const PAGE = {
  id,
  title: { type: 'string', required: true, check: text, doc: 'The link label.' },
  icon,
  picture,
  url: { type: 'string', required: true, check: pageUrl,
    doc: 'An http(s) link, or a link whose scheme is listed in settings.page_schemes (never javascript, file, data, vbscript or blob). A non-http(s) link asks the user before it opens.' },
};
export const LOG = {
  id,
  title: { type: 'string', required: true, check: text, doc: 'The log view label.' },
  path: { ...relative('The file it shows (the last 200 lines unless lines and from say otherwise), inside root or the workspace.'), required: true },
  root: { type: 'string', check: (value) => typeof value === 'string' && ID.test(value),
    doc: 'A key of settings.notes_roots (allow_folder asks the user to add one, e.g. a logs folder in the home folder): path is inside that folder. Without it, the workspace.' },
  heading: { type: 'string', check: (value) => typeof value === 'string' && Boolean(value.trim()) && value.length <= 200 && !/[\r\n\0]/.test(value),
    doc: 'Only the part of the file under this Markdown heading: from the first line that is a heading (#, ##, ...) with exactly this text (spaces at either end and '
      + 'a closing run of # ignored) to the next heading of the same or a higher level. A file without that heading shows a line saying so. lines and from then apply to that part.' },
  from: { type: 'string', check: (value) => value === 'start' || value === 'end',
    doc: 'Which end the lines are taken from: end (the default, the newest lines of a log) or start (the top, e.g. a status file).' },
  lines: { type: 'integer', check: (value) => Number.isSafeInteger(value) && value >= 1 && value <= 2000, doc: 'How many lines it shows, 1 to 2000. Default 200.' },
};
// A folder list (threat model row M2-a): file names and times only, read through packages/files. Its only write is archive: one
// file moved into a subfolder and back, never over a name.
export const FOLDER = {
  id,
  title: { type: 'string', required: true, check: text, doc: 'The list label.' },
  root: { type: 'string', check: (value) => typeof value === 'string' && ID.test(value),
    doc: 'A key of settings.notes_roots: the folder is in that root. Without it, the folder is in the workspace. Never a path.' },
  path: relative('The folder inside the root or the workspace. Without it, the root itself.'),
  pattern: { type: 'string', check: (value) => typeof value === 'string' && /^[^/\\\0]{1,120}$/.test(value),
    doc: 'File names to list: * is any run of characters, ? is one character, e.g. *.md. Default *. Names starting with a dot are never listed.' },
  recursive: { type: 'boolean', check: (value) => typeof value === 'boolean', doc: 'Look in subfolders too, 8 deep. Default false.' },
  match: { type: 'string', check: (value) => typeof value === 'string' && Boolean(value.trim()) && value.length <= 200 && !/[\r\n\0]/.test(value),
    doc: 'Only files holding a line that is exactly this text (spaces at either end ignored); the newest 200 files are checked.' },
  fix: { type: 'string', check: (value) => typeof value === 'string' && Boolean(value.trim()) && value.length <= 2000,
    doc: 'What a Claude chat should do with an opened file, at most 2000 characters. With it, the file viewer has Fix with Claude: a new Claude chat gets this text, then the file.',
    example: 'This is a doctor incident. Find the cause and fix it, then run doctor.sh --fix to confirm it passes.' },
  // Not a name File protection keeps (_private, secrets): the move would always be refused.
  archive: { type: 'string', check: (value) => portableName(value) && value.length <= 64 && !/^(_private|secrets)$/i.test(value),
    doc: 'A subfolder name. With it, the overview carries archive and POST /mission/folder/archive (desktop only) moves one file listed directly in the folder '
    + 'into this subfolder (made when missing), or back with back: true; a name already there is never replaced. A Mission page may show this as Archive and Undo.', example: '_archive' },
};
// A checklist (threat model row M4-a): rows like "- [x] text" and a "review: word" line in .md files, each changed one mark or
// one line at a time through the guarded save. The audit's Approve, Park, Deny and Apply, the Wiki inbox's merge or reject.
export const MARK = /^[^\[\]\r\n]{1,32}$/;
const label = (value) => typeof value === 'string' && Boolean(value.trim()) && value.length <= 40 && !/[\r\n]/.test(value);
export const CHECKLIST = {
  id,
  title: { type: 'string', required: true, check: text, doc: 'The checklist label.' },
  root: { type: 'string', check: (value) => typeof value === 'string' && ID.test(value),
    doc: 'A key of settings.notes_roots (allow_folder asks the user, naming these writes): the path is in that root. Without it, in the workspace. Never a path.' },
  path: relative('A .md file; with file, a folder whose subfolders each hold that file. Without it, the root itself.'),
  file: { type: 'string', check: (value) => typeof value === 'string' && /^[^/\\\0.][^/\\\0]{0,119}$/.test(value) && /\.md$/i.test(value),
    doc: 'The .md file each subfolder of path holds, e.g. _decision.md: one entry per subfolder, by name.' },
  newest: { type: 'boolean', check: (value) => typeof value === 'boolean', doc: 'Only the newest dated subfolder: the last by name of those starting YYYY-MM-DD (other folders are skipped). Default false.' },
  heading: { type: 'string', check: (value) => typeof value === 'string' && Boolean(value.trim()) && value.length <= 200 && !/[\r\n]/.test(value),
    doc: 'Only rows under the heading with this text, up to the next heading.' },
  marks: { type: 'object', check: (value) => object(value) && Object.keys(value).length >= 1
    && Object.keys(value).length <= 8 && Object.entries(value).every(([mark, name]) => MARK.test(mark) && label(name)),
    doc: 'The marks a row may take, each mark (what goes between [ and ], 1 to 32 characters, no brackets or line breaks) to its button label, 1 to 8: '
      + '{"x": "Approve", "parked": "Park", " ": "Deny"}. Rows show only when marks are set.' },
  review: { type: 'array', items: 'string', check: (value) => Array.isArray(value) && value.length >= 1 && value.length <= 8 && new Set(value).size === value.length
    && value.every((word) => typeof word === 'string' && /^[\w-]{1,32}$/.test(word)),
    doc: 'The words the file\'s one "review:" line may be set to, 1 to 8, e.g. ["merge", "reject", "pending"].' },
  apply: { type: 'string', check: (value) => typeof value === 'string' && ID.test(value),
    doc: 'A script or space button ID taking one arg: Apply sets "review: pending" to "review: apply", then runs it with the subfolder\'s name. Only from pending.' },
};
// A data tile (M3, threat model row 70): a registry script or space button, by ID, that P9 runs on its own and draws.
export const DATA_LIMITS = { everyMs: 30_000, timeoutMs: 10_000, bytes: 64 * 1024 };
export const DATA = {
  id,
  title: { type: 'string', required: true, check: text, doc: 'The tile label.' },
  script: { type: 'string', required: true, check: (value) => typeof value === 'string' && ID.test(value),
    doc: 'The ID of a registry script or space button with no args, confirm, terminal or detach. It runs only after the user answers Allow on the tile, '
      + 'only while Mission shows the tile, at most every 30 s, stopped at 10 s, 64 KiB of output read. It prints one JSON object: '
      + '{"type":"stat","value":12,"label":"Inbox","unit":"notes"}, {"type":"list","rows":[{"title":"Note","subtitle":"2 h ago","link":"https://example.com","badge":"new"}]}, '
      + '{"type":"table","columns":["Name","State"],"rows":[["web","up"]]} or {"type":"rings","rings":[{"label":"Disk","percent":42}]}. Any of them may add "level":"ok", "warn" or "bad": warn or bad draws the tile, '
      + 'its section\'s panel and the section\'s top-row tile amber or red. Anything else shows what it printed.' },
  frame: { type: 'boolean', check: (value) => typeof value === 'boolean', doc: 'false draws the tile without its own box and title (its section\'s already says it); title-bar buttons still show. Default true.' },
};
// A custom card (M5, threat model row M5): a workspace .html file drawn in the chat-artifact frame (no network, no P9,
// no navigation), fed one data script's JSON as data. The script runs under the data tile rules above.
export const CARD_BYTES = 256 * 1024;
export const CARD = {
  id,
  title: { type: 'string', required: true, check: text, doc: 'The card label.' },
  html: { ...relative('The workspace .html file the card draws (256 KiB at most). An agent writes it with its own file tool, which the user approves; Mission tools never write it.'), required: true, check: (value) => relativePath(value) && /\.html$/i.test(value) },
  script: { ...DATA.script, doc: 'The ID of a registry script or space button with no args, confirm, terminal or detach, run under the data tile rules: only after the user answers Allow on the card, '
    + 'only while Mission shows it, at most every 30 s, stopped at 10 s, 64 KiB read. It prints any JSON. The card reads it as window.p9data, and gets a p9data event (event.detail) on each run: '
    + 'both are the parsed JSON value (an object, array, string or number, never the raw text); before the first run window.p9data is undefined. '
    + 'The card is as wide as its section and as tall as its content (60 to 720 px; a page sized to 100vh grows to 720). Its page gets color-scheme light or dark from P9\'s theme, '
    + 'so system colours (Canvas, CanvasText) follow it; P9\'s own theme colours are not passed in. '
    + 'The card runs with no network (no fetch, no images or CSS from the web), no access to P9 and no navigation, like a chat artifact: put styles and scripts inline. '
    + 'This script is not drawn as its own button row.' },
  buttons: { type: 'array', items: 'string', check: (value) => Array.isArray(value) && value.length <= 4 && value.every((item) => typeof item === 'string' && ID.test(item)),
    doc: 'Up to 4 IDs of registry scripts or space buttons, drawn as small buttons in the card\'s title bar instead of as rows. A press opens the button\'s run window, '
    + 'which still asks before a confirm button runs. An ID nothing has shows "not found".', example: ['sprint-start', 'sprint-close'] },
  folder: { type: 'object', check: (value) => object(value)
    && Object.entries(value).every(([key, item]) => ['root', 'path', 'pattern', 'recursive', 'match', 'fix'].includes(key) && FOLDER[key].check(item)),
    doc: 'Files the card may open in P9\'s text viewer: root, path, pattern, recursive, match and fix as in a folder list, drawn as no row. The card calls '
    + 'p9open(path) from a click (a call with no click is ignored), path as the folder list gives it (from the root or the workspace). A file outside the list does not open.',
    example: { path: 'logs', pattern: '*.log' } },
  frame: { type: 'boolean', check: (value) => typeof value === 'boolean', doc: 'false draws the card without its own box and title (its section\'s already says it); title-bar buttons still show. Default true.' },
};
// A plain web link (M3): http and https only, so javascript:, file: and data: never open from a section.
export const WEBLINK = {
  id,
  title: { type: 'string', required: true, check: text, doc: 'The link label.' },
  url: { type: 'string', required: true, check: linkUrl,
    doc: 'An http:// or https:// address, or a link whose scheme is in settings.page_schemes (e.g. obsidian://open); never javascript, file, data, vbscript or blob. '
      + 'A link that is not http(s) shows the full link and asks before it opens, on the device that asked.' },
  ask: { type: 'string', check: (value) => typeof value === 'string' && Boolean(value.trim()) && value.length <= 40 && !/[\r\n]/.test(value),
    doc: 'Ask for one line of text first (this is its label, e.g. "Note title"). The text is URL-encoded and added to the end of url, which must end in =.' },
};
// What a data tile's script printed, checked against the four shapes: null when it fits, else what is wrong in plain words.
const cell = (value) => typeof value === 'string' || (typeof value === 'number' && Number.isFinite(value));
const listOf = (value, max, check) => Array.isArray(value) && value.length <= max && value.every(check);
const object = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
// Any shape may carry a level: warn or bad draws the tile, and the section holding it, amber or red.
export const LEVELS = ['ok', 'warn', 'bad'];
export function dataShape(value) {
  if (!object(value)) return 'printed JSON that is not an object';
  if (!optional(value, 'level', (l) => LEVELS.includes(l))) return 'printed a level that is not ok, warn or bad';
  if (value.type === 'stat') return cell(value.value) && optional(value, 'label', text) && optional(value, 'unit', text) ? null
    : 'printed a stat without a value (a number or text), or with a label or unit that is not text';
  if (value.type === 'list') return listOf(value.rows, 200, (row) => object(row) && text(row.title) && optional(row, 'subtitle', text) && optional(row, 'badge', cell)
    && optional(row, 'link', web)) ? null : 'printed a list whose rows are not each a title with an optional subtitle, badge and http(s) link (200 at most)';
  if (value.type === 'table') return listOf(value.columns, 20, text) && listOf(value.rows, 200, (row) => listOf(row, 20, cell)) ? null
    : 'printed a table without columns (text) and rows (lists of text or numbers)';
  if (value.type === 'rings') return listOf(value.rings, 12, (ring) => object(ring) && text(ring.label) && typeof ring.percent === 'number' && ring.percent >= 0 && ring.percent <= 100)
    ? null : 'printed rings that are not each a label with a percent from 0 to 100 (12 at most)';
  return 'printed JSON whose type is not stat, list, table or rings';
}
// A section's items: each array or key below with an example is one item type. describe_mission shows every one, so a
// new item type is a field here with doc and example, nothing else (M2 adds its own the same way).
// The widget ids, from packages/protocol's WIDGETS (CAT-2); its tile ones are P9's built-in tiles (W-D).
export const WIDGETS = WIDGET_LIST.map((w) => w.id);
// Where a section draws on the desktop page: a top-row tile that opens its window, or open in one of up to six columns (W-G).
export const PLACES = ['tile', 'col1', 'col2', 'col3', 'col4', 'col5', 'col6'];
export const SECTION = {
  id: { type: 'string', check: (value) => typeof value === 'string' && ID.test(value),
    doc: 'The section\'s id: lowercase letters, digits and dashes, unique among sections, and the key the tools and the page use (titles may repeat). Optional: P9 makes one from the title and saves it on the first write.' },
  title: { type: 'string', required: true, check: (value) => typeof value === 'string' && Boolean(value.trim()), doc: 'The section heading. Not blank.' },
  icon,
  picture,
  text: { type: 'string', check: text, doc: 'A paragraph shown under the heading.' },
  buttons: { type: 'array', check: Array.isArray, fields: RECORD, doc: 'Buttons, each a script record. They share the registry scripts\' IDs: an ID used in both drops both.',
    example: [{ id: 'disk-free', title: 'Disk free', icon: '💾', cmd: ['df', '-h'] }, { id: 'greet', title: 'Greet', cmd: ['echo', 'hello'], args: ['Name'] }] },
  logs: { type: 'array', check: Array.isArray, fields: LOG, doc: 'Log views, each a read-only view of one text file: by default its last 200 lines; heading, from and lines pick another part.',
    example: [{ id: 'backup-log', title: 'Backup log', path: 'logs/backup.log' }, { id: 'status-now', title: 'Status now', path: 'notes/status.md', heading: 'Now', from: 'start', lines: 40 }] },
  notes: { type: 'string', check: (value) => typeof value === 'string' && ID.test(value),
    doc: 'A key of settings.notes_roots: the section shows that folder\'s .md notes (threat model row 34). Never a path.', example: 'vault' },
  // Threat model row 76: a create-only form for one folder; no example, so the build guide's item list leaves it out.
  quick_note: { type: 'object', check: (value) => object(value)
    && Object.keys(value).every((key) => key === 'root' || key === 'path') && typeof value.root === 'string' && ID.test(value.root) && relativePath(value.path),
    doc: 'A Quick note form: {root, path}. Save writes one new .md (title as file name, at most 64 KiB) into that folder of the settings.notes_roots key; an existing name is refused, never replaced. POST /mission/notes/attach (desktop only) adds one file of any type, as its bytes, at most 8 MiB, to the same folder the same way: no type or byte check, the name must be one every system can open (not hidden, no device names such as CON), and the file is never made executable.' },
  folders: { type: 'array', check: Array.isArray, fields: FOLDER, doc: 'Folder lists: files in a folder, newest first, with a count. Each opens read-only; with archive, a file can be moved into a subfolder and back. A folder outside the workspace needs a notes_roots key (allow_folder asks the user).',
    example: [{ id: 'open-handoffs', title: 'Open handoffs', path: 'projects', pattern: 'HANDOFF.md', recursive: true, match: 'Status: open' }] },
  refs: { type: 'array', items: 'string', check: (value) => Array.isArray(value) && value.length <= 64 && value.every((item) => typeof item === 'string' && ID.test(item)),
    doc: 'IDs of registry scripts, apps or pages (or space buttons) shown in this section too, at most 64. An ID nothing has shows "not found".', example: ['disk-free', 'dashboard'] },
  data: { type: 'array', check: Array.isArray, fields: DATA, doc: 'Data tiles: a script\'s JSON drawn as a number, list, table or rings (threat model row 70).',
    example: [{ id: 'inbox-count', title: 'Inbox', script: 'count-inbox' }] },
  cards: { type: 'array', check: Array.isArray, fields: CARD, doc: 'Custom cards: your own HTML file, drawn in a sandbox with no network, showing one script\'s JSON (threat model row M5). Write the .html file first, then add the card here.',
    example: [{ id: 'inbox-card', title: 'Inbox', html: 'cards/inbox.html', script: 'count-inbox' }] },
  checklists: { type: 'array', check: Array.isArray, fields: CHECKLIST, doc: 'Checklists: the user sets each row\'s mark, or the file\'s review line, one at a time (threat model row M4-a). Each needs a .md path or a file.',
    example: [{ id: 'wiki-audit', title: 'Weekly Wiki audit', root: 'audit', path: 'runs', file: '_decision.md', newest: true, heading: 'Proposed register changes',
      marks: { x: 'Approve', parked: 'Park', ' ': 'Deny' }, apply: 'audit-apply' }] },
  links: { type: 'array', check: Array.isArray, fields: WEBLINK, doc: 'Web links, http and https only.',
    example: [{ id: 'docs', title: 'Docs', url: 'https://example.com/docs' }] },
  // Fresh-install finding 3a (threat model row 72): P9's built-in panels draw on a space only where a section names them.
  widget: { type: 'string', check: (value) => WIDGETS.includes(value),
    doc: 'One of P9\'s built-in panels, drawn as this section: ' + 'waiting (Waiting on you), usage (Usage: the plan limits; its window adds Tokens and Cost tabs unless Settings > General hides them), apps (Apps and pages) or notifications (Notifications)'
      + ' or primary (the Main project card). Without a space the first four show; on a space only the ones a section names. Or one of P9\'s built-in tiles, '
      + 'drawn where the section is under its title: idea (+ New idea), sprint (Sprint status; its window has this section\'s buttons and script refs in its footer, '
      + 'beside Open tmux) or edit (Edit names and icons). While no section names a built-in tile, all three '
      + 'show at the end of the top row (that unnamed Sprint status window offers the registry scripts sprint-start, sprint-close and sprint-heavy); once one does, only the named ones show.', example: 'waiting' },
  widgets: { type: 'array', items: 'string', check: (value) => Array.isArray(value) && value.length <= WIDGETS.length && value.every((item) => WIDGETS.includes(item)),
    doc: 'Built-in panels drawn inside this section, after its other parts unless order says otherwise; unlike widget, the section keeps its title, icon, text and buttons. Any of ' + WIDGETS.join(', ')
      + ' (idea, sprint and edit draw their tile\'s button). A panel named here shows as if a section named it in widget. On the phone each is a row that opens the phone\'s own window for it '
      + '(waiting, primary, idea, sprint, apps), or a line saying where it is (usage, notifications, edit).', example: ['notifications'] },
  order: { type: 'array', items: 'string', check: (value) => Array.isArray(value) && value.length <= 32 && value.every((item) => typeof item === 'string'),
    doc: 'The order the section\'s parts draw in, by field name, any of: ' + PARTS.join(', ') + ' (buttons are its button rows, widgets its panels). Parts left out follow '
      + 'the named ones in their usual order, the order of that list; an unknown name is ignored. At most 32. The phone keeps it too.', example: ['cards', 'checklists', 'folders', 'buttons'] },
  place: { type: 'string', check: (value) => PLACES.includes(value),
    doc: 'Where the section draws on the desktop Mission page: tile (the default) is a tile in the top row that opens the section\'s window; col1 to col6 draws it open in that column, '
      + 'its items shown in place (a widget section draws its panel there), in file order. Once any section has a column, the columns hold only the sections placed in them; '
      + 'a column nothing is placed in is left out and the others share its width. The phone ignores it.', example: 'col2' },
  // MC-20 / MC-8: the daemon keeps a tile's answer this long, so the page's ask every 30 s runs a remote or slow script less often.
  refresh: { type: 'integer', check: (value) => Number.isSafeInteger(value) && value >= 30 && value <= 3600,
    doc: 'How often, in seconds (30 to 3600, default 30), this section\'s data tiles and cards run their scripts. The page asks every 30 s and gets the last answer until it is older than this, '
      + 'so a script that opens an ssh connection or reads something slow runs less often.', example: 300 },
  span: { type: 'integer', check: (value) => Number.isSafeInteger(value) && value >= 1 && value <= 6,
    doc: 'How wide the section\'s column is, 1 to 6, against the other columns (2 is twice as wide as 1). A column takes the largest span of the sections placed in it, 1 when none has one. '
      + 'Only for a placed section (col1 to col6). While no section has span and only col1 to col3 are used, the columns keep P9\'s own widths. The phone ignores it.', example: 2 },
};

// The Bento board (#661): its named layouts, kept in the space so the board follows the space to another machine. The
// board is 24 columns wide; a tile is named by its key (BOARD_KEYS). Bento, place_tile and the file all use this shape.
// Community widgets (community/widgets on P9's main): a folder name, how many are read, and each file's size limit in bytes.
// An installed one is kept in the board's optional pins field, so every machine and editor of the space has the same copy.
export const COMMUNITY = { key: 'folder:ekiben:', slug: /^[a-z0-9][a-z0-9-]{0,39}$/, sha: /^[0-9a-f]{40}$/, widgets: 100, bytes: { 'widget.json': 16 * 1024, 'card.html': 200 * 1024 } };
export const BOARD = { columns: 24, layouts: 20, name: 40, tiles: 500, sections: 8, maxH: 80, maxY: 2000 };
export const BOARD_KEYS = 'section:<section id>, data:<data tile id>, card:<card id>, p9:<P9 panel: usage, waiting, apps or primary>, '
  + 'folder:<group>:<widget folder> (' + COMMUNITY.key + '<slug> a community widget, folder:tezukuri:<slug> one made here)';
export const BOARD_SECTION = /^(main|s[0-9]{1,6})$/;
function pinsProblem(pins) {
  if (!pins || typeof pins !== 'object' || Array.isArray(pins) || Object.keys(pins).length > COMMUNITY.widgets) return 'pins is an object of at most ' + COMMUNITY.widgets + ' community widgets';
  for (const [slug, p] of Object.entries(pins)) {
    const ok = COMMUNITY.slug.test(slug) && p && typeof p === 'object' && !Array.isArray(p) && Object.keys(p).every((k) => ['commit', 'tree', 'json', 'html'].includes(k))
      && COMMUNITY.sha.test(p.commit ?? '') && COMMUNITY.sha.test(p.tree ?? '') && typeof p.json === 'string' && typeof p.html === 'string'
      && Buffer.byteLength(p.json) <= COMMUNITY.bytes['widget.json'] && Buffer.byteLength(p.html) <= COMMUNITY.bytes['card.html'];
    if (!ok) return 'pins maps a community widget folder name to { commit, tree, json, html }: two 40-character shas, widget.json and card.html as text (16 KB and 200 KB at most)';
  }
  if (Buffer.byteLength(JSON.stringify(pins)) > PINS_BYTES) return 'pins: the installed community widgets come to more than ' + PINS_BYTES / 1024 / 1024 + ' MB together, too much for the space file; remove one first';
  return undefined;
}
export const BOARD_EXAMPLE = { active: 'Main', layouts: [
  { name: 'Main', items: { 'p9:waiting': { x: 0, y: 0, w: 8, h: 6 }, 'section:ops': { x: 8, y: 0, w: 16, h: 6, s: 's1' } }, hidden: ['p9:usage'],
    sections: [{ id: 's1', name: 'Servers', folded: false }, { id: 'main', name: 'Everything else', folded: false }],
    views: { tiles: { 'p9:waiting': 'min' }, secs: { s1: 'exp' }, mins: { 'p9:waiting': { w: 10 } } } },
  { name: 'School', items: {}, hidden: [], sections: [] }] };
// A layout's name as Bento reads it: runs of spaces are one space, ends trimmed, so names that differ only in spacing are one name.
export const boardNameKey = (value) => value.replace(/\s+/g, ' ').trim();
const boardName = (value) => typeof value === 'string' && value.trim().length >= 1 && value.length <= BOARD.name;
const boardKey = (value) => typeof value === 'string' && value.length >= 1 && value.length <= 200 && !/[\x00-\x1f\x7f]/.test(value);
const nat = (value) => Number.isSafeInteger(value) && value >= 0;
// A tile's view on the board: min (one line), norm (its saved size) or exp (wide, as tall as its content).
export const BOARD_VIEWS = ['min', 'norm', 'exp'];
// What is wrong with a layout's views, in words, or undefined. Each part is optional.
function viewsProblem(v) {
  if (!object(v)) return 'views is an object { tiles, secs, mins }';
  const extra = Object.keys(v).find((part) => !['tiles', 'secs', 'mins'].includes(part));
  if (extra !== undefined) return 'views holds only tiles, secs and mins, not ' + extra;
  for (const part of ['tiles', 'secs', 'mins']) {
    if (v[part] !== undefined && (!object(v[part]) || Object.keys(v[part]).length > BOARD.tiles)) return 'views.' + part + ' is an object of at most ' + BOARD.tiles + ' entries';
  }
  for (const [key, view] of Object.entries(v.tiles ?? {})) if (!boardKey(key) || !BOARD_VIEWS.includes(view)) return 'views.tiles maps a tile key to min, norm or exp';
  for (const [id, view] of Object.entries(v.secs ?? {})) if (!BOARD_SECTION.test(id) || !BOARD_VIEWS.includes(view)) return 'views.secs maps a section id (main or s1, s2, ...) to min, norm or exp';
  for (const [key, size] of Object.entries(v.mins ?? {})) {
    if (!boardKey(key) || !object(size) || !Number.isSafeInteger(size.w) || size.w < 1 || size.w > BOARD.columns) return 'views.mins maps a tile key to { w }, w 1 to ' + BOARD.columns;
  }
  return undefined;
}
// What is wrong with a tile's place, in words, or undefined.
export function placeProblem(p) {
  if (!p || typeof p !== 'object' || Array.isArray(p)) return 'a place is an object { x, y, w, h, s? }';
  if (!['x', 'y', 'w', 'h'].every((k) => nat(p[k]))) return 'x, y, w and h are whole numbers from 0';
  if (p.w < 1 || p.x + p.w > BOARD.columns) return 'w is at least 1 and x + w at most ' + BOARD.columns + ' (the board is ' + BOARD.columns + ' columns)';
  if (p.h < 1 || p.h > BOARD.maxH) return 'h is 1 to ' + BOARD.maxH;
  if (p.y > BOARD.maxY) return 'y is at most ' + BOARD.maxY;
  if (p.s !== undefined && !(typeof p.s === 'string' && BOARD_SECTION.test(p.s))) return 's is a section id (main or s1, s2, ...)';
  return undefined;
}
// The first thing wrong with a board, in words, or undefined when Bento can draw it.
export function boardProblem(board) {
  if (!board || typeof board !== 'object' || Array.isArray(board)) return 'board is an object { active, layouts }';
  if (!Array.isArray(board.layouts) || !board.layouts.length || board.layouts.length > BOARD.layouts) return 'layouts is a list of 1 to ' + BOARD.layouts + ' layouts';
  const names = new Set();
  for (const [n, l] of board.layouts.entries()) {
    const at = 'layout ' + (n + 1) + ': ';
    if (!l || typeof l !== 'object' || Array.isArray(l)) return at + 'a layout is an object { name, items, hidden, sections }';
    if (!boardName(l.name)) return at + 'name is 1 to ' + BOARD.name + ' characters';
    if (names.has(boardNameKey(l.name))) return at + 'another layout is already named ' + boardNameKey(l.name);
    names.add(boardNameKey(l.name));
    if (!l.items || typeof l.items !== 'object' || Array.isArray(l.items)) return at + 'items is an object of tile key to place';
    const keys = Object.keys(l.items);
    if (keys.length > BOARD.tiles) return at + 'at most ' + BOARD.tiles + ' tiles';
    for (const key of keys) {
      if (!boardKey(key)) return at + 'a tile key is 1 to 200 characters';
      const wrong = placeProblem(l.items[key]);
      if (wrong) return at + key + ': ' + wrong;
    }
    if (l.hidden !== undefined && !(Array.isArray(l.hidden) && l.hidden.length <= BOARD.tiles && l.hidden.every(boardKey))) return at + 'hidden is a list of tile keys';
    if (l.sections !== undefined) {
      if (!Array.isArray(l.sections) || l.sections.length > BOARD.sections) return at + 'sections is a list of at most ' + BOARD.sections;
      if (l.sections.length >= BOARD.sections && !l.sections.some((s) => s?.id === 'main')) return at + 'sections holds at most ' + (BOARD.sections - 1) + ' of its own without main, as the board adds main (Everything else) to them';
      const ids = new Set();
      for (const s of l.sections) {
        if (!s || typeof s !== 'object' || typeof s.id !== 'string' || !BOARD_SECTION.test(s.id) || ids.has(s.id)) return at + 'each section has its own id: main or s1, s2, ...';
        ids.add(s.id);
        if (s.name !== undefined && !boardName(s.name)) return at + 'a section name is 1 to ' + BOARD.name + ' characters';
        if (s.folded !== undefined && typeof s.folded !== 'boolean') return at + 'folded is true or false';
      }
    }
    const wrong = l.views === undefined ? undefined : viewsProblem(l.views);
    if (wrong) return at + wrong;
  }
  if (board.active !== undefined && !(typeof board.active === 'string' && names.has(boardNameKey(board.active)))) return 'active names one of the layouts';
  if (board.pins !== undefined) return pinsProblem(board.pins);
  return undefined;
}
// Two parsed space files that differ in nothing but the board's active layout. Picking the layout shown changes no button,
// command or tile, so File protection lets that one write through: a guard that stops every layout pick gets turned off.
// A layout's hidden and sections left out mean empty, and Bento sends them written out, so filling them in is no change.
export function activeOnly(before, after) {
  const rest = (space) => {
    if (!object(space) || !object(space.board)) return null;
    const { active, ...board } = space.board;
    if (Array.isArray(board.layouts)) board.layouts = board.layouts.map((l) => (object(l) ? { hidden: [], sections: [], ...l } : l));
    return { ...space, board };
  };
  const a = rest(before), b = rest(after);
  return a !== null && b !== null && isDeepStrictEqual(a, b);
}
// What a pick (activeOnly) writes under File protection: the file as read with only the board's active from now, so nothing
// else the new text holds (a repeated key, an added id) lands; or the board's problem when that active makes it one Bento cannot draw.
// ponytail: written back as 2-space JSON, so hand formatting in the space file is lost; a text-level splice if that matters.
export function pickedText(was, now) {
  const board = { ...was.board, active: now.board.active };
  const problem = boardProblem(board);
  return problem ? { problem } : { text: JSON.stringify({ ...was, board }, null, 2) + '\n' };
}
// The file P9 makes for the space when settings names none, next to settings.json (threat model row 69).
export const SPACE_FILE = 'mission-space.json';
// A scratch space's name (threat model row 71) becomes <settings folder>/spaces/<name>.json, so it is checked before any
// path is built: 1 to 32 of a-z 0-9 -, starting with a letter or digit, and never a Windows device name.
export const SPACES_DIR = 'spaces';
export const spaceName = (value) => typeof value === 'string' && /^[a-z0-9][a-z0-9-]{0,31}$/.test(value) && !/^(con|prn|aux|nul|com[0-9]|lpt[0-9])$/.test(value);
export const SPACE_NAME_RULE = 'a scratch space name: 1 to 32 of a-z 0-9 -, starting with a letter or digit';
export const SETTINGS = {
  // Fresh-install finding 1: all three are optional; a new Mission starts empty and is built from its onboarding card.
  primary: relative('The main project: its folder, or a workspace file naming it ("**Main project: Name** (`folder/`"). Optional.'),
  registry: relative('The registry JSON file (scripts, apps, pages). Optional: without it Mission has no registry buttons, apps or pages.'),
  waiting: relative('The folder of needs-you .md items. Optional: without it the Waiting on you list is empty.'),
  scripts_root: { type: 'string', check: (value) => typeof value === 'string' && path.isAbsolute(value) && !value.includes('\0'),
    doc: 'An absolute folder where registry commands run and ~/workspace expands to. Default: the workspace.' },
  // Read by the old built-in hub, gone since 0.1.6; still accepted so a settings file that names it keeps loading.
  hub: relative('Ignored: the workspace-hub folder the old built-in hub read.'),
  space: { type: 'string', check: (value) => relativePath(value) || (typeof value === 'string' && path.isAbsolute(value) && !value.includes('\0') && path.basename(value) === SPACE_FILE),
    doc: 'The space JSON file (free-form sections with buttons and log views): a relative workspace path, or the absolute path of a file named ' + SPACE_FILE + ' (P9 makes one beside settings.json on the first space write). A relative workspace path has / separators and no empty, . or .. parts.' },
  space_name: { type: 'string', check: spaceName,
    doc: 'The scratch space Mission shows instead of the main space, set by the space picker: ' + SPACE_NAME_RULE + '. Absent: the main space.' },
  page_schemes: { type: 'array', items: 'string', check: (value) => Array.isArray(value) && value.length >= 1 && value.length <= 16 && value.every((scheme) => typeof scheme === 'string' && SCHEME.test(scheme)),
    doc: 'Extra link schemes pages may use (e.g. obsidian), 1 to 16 lowercase schemes of 2 to 32 characters. javascript, file, data, vbscript and blob never open.' },
  server_host: { type: 'string', check: (value) => typeof value === 'string' && /^[\w.-]{1,64}$/.test(value), doc: 'Ignored: the server\'s host name the old built-in hub read, letters, digits, _ . and -, at most 64.' },
  notes_roots: { type: 'object', check: (value) => object(value) && Object.keys(value).length >= 1
    && Object.keys(value).length <= 16 && Object.entries(value).every(([name, folder]) => ID.test(name) && typeof folder === 'string' && path.isAbsolute(folder) && !folder.includes('\0')),
    doc: 'Notes folders a space section may show, by name (threat model row 34): 1 to 16 entries, each an ID mapped to an absolute folder, e.g. {"vault": "/srv/notes/Vault"}. A folder holding the workspace, the home folder or P9\'s recovery folder is refused.' },
};

// The first thing wrong with a record, in words, or undefined when the table accepts it. closed: unknown keys are wrong too.
// schemes: settings.page_schemes, for a page's url.
export function problem(record, fields, closed = false, schemes) {
  if (!record || typeof record !== 'object' || Array.isArray(record)) return 'must be a JSON object';
  for (const [key, field] of Object.entries(fields)) {
    if (!(key in record)) { if (field.required) return key + ' is required'; continue; }
    if (!field.check(record[key], schemes)) return key + ': ' + field.doc;
  }
  if (closed) return unknownFields(record, fields, 'this record')[0];
}

// Every field of record that fields does not know, in words, with the nearest known name when one is close (a typo).
export function unknownFields(record, fields, what) {
  if (!record || typeof record !== 'object' || Array.isArray(record)) return [];
  return Object.keys(record).filter((key) => !Object.hasOwn(fields, key)).map((key) => {
    const near = Object.keys(fields).map((name) => [name, distance(key.toLowerCase(), name)]).sort((a, b) => a[1] - b[1])[0];
    const guess = near && near[1] <= Math.max(2, Math.floor(key.length / 2)) ? ' Did you mean ' + near[0] + '?' : '';
    return key + ' is not a field of ' + what + '.' + guess + ' Known fields: ' + Object.keys(fields).join(', ') + '.';
  });
}
// The fields of record that fields does not know, kept as they are (W-F): an older or newer file's extra keys survive a read.
export const extras = (record, fields) => Object.fromEntries(Object.entries(record ?? {}).filter(([key]) => !Object.hasOwn(fields, key)));
// Edit distance, for "did you mean".
function distance(a, b) {
  let row = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    row = next;
  }
  return row[b.length];
}
// A section id from its title, unique against taken (a Set, which it joins): "Home lab!" -> home-lab, then home-lab-2.
export function sectionId(title, taken) {
  const base = String(title).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 56).replace(/-+$/, '') || 'section';
  let id = base;
  for (let n = 2; taken.has(id); n++) id = base + '-' + n;
  taken.add(id);
  return id;
}

export function jsonSchema(fields, extra = {}, closed = false) {
  const properties = Object.fromEntries(Object.entries(fields).map(([key, { type, items, doc }]) => [key,
    { type, ...(items ? { items: { type: items } } : {}), description: doc, ...extra[key] }]));
  return { type: 'object', required: Object.keys(fields).filter((key) => fields[key].required), properties, additionalProperties: !closed };
}

const list = (items, description) => ({ type: 'array', items, description });
const PLACE_SCHEMA = { type: 'object', required: ['x', 'y', 'w', 'h'], properties: { x: { type: 'integer', minimum: 0, maximum: BOARD.columns - 1 }, y: { type: 'integer', minimum: 0, maximum: BOARD.maxY },
  w: { type: 'integer', minimum: 1, maximum: BOARD.columns }, h: { type: 'integer', minimum: 1, maximum: BOARD.maxH }, s: { type: 'string', pattern: BOARD_SECTION.source, description: 'The board section it sits in.' } } };
const BOARD_SCHEMA = { type: 'object', required: ['layouts'], description: 'Optional. The Bento board\'s layouts, so the board follows the space to another machine (#661). '
  + 'The board is ' + BOARD.columns + ' columns wide (x + w at most ' + BOARD.columns + '). A tile is named by its key: ' + BOARD_KEYS + '. A tile with no place takes a free one. '
  + 'A bad board is named by validate_space and left out; Bento then keeps the layout it has. place_tile moves one tile.',
  properties: { active: { type: 'string', description: 'The name of the layout shown. Bento\'s layout pills and show_layout set it; a write that changes only this field goes through with File protection on.' },
    layouts: { type: 'array', minItems: 1, maxItems: BOARD.layouts, items: { type: 'object', required: ['name', 'items'], properties: {
      name: { type: 'string', minLength: 1, maxLength: BOARD.name },
      items: { type: 'object', description: 'Tile key to place.', additionalProperties: PLACE_SCHEMA },
      hidden: { type: 'array', maxItems: BOARD.tiles, items: { type: 'string' }, description: 'Tile keys taken off this layout.' },
      sections: { type: 'array', maxItems: BOARD.sections, description: 'Named bands of the board; a tile joins one with s.',
        items: { type: 'object', required: ['id'], properties: { id: { type: 'string', pattern: BOARD_SECTION.source }, name: { type: 'string', maxLength: BOARD.name }, folded: { type: 'boolean', description: 'true: folded, its tiles hidden under its title. Bento\'s fold button and set_section_view (folded) set it.' } } } },
      views: { type: 'object', description: 'Optional. How tiles show on this layout: min is one line (icon, title, the key number), norm is the tile at its place\'s size, exp is at least 12 columns wide and as tall as its content. '
        + 'A tile takes its own view (tiles), else its section\'s (secs), else norm. mins is a Minimal tile\'s own width; it stays one row. A view never changes the place in items, which always holds the norm size. '
        + 'Left out, every tile is norm. Bento, place_tile (view, min_w), set_section_view (secs) and the file all use this field.',
        properties: { tiles: { type: 'object', description: 'Tile key to its own view.', additionalProperties: { type: 'string', enum: BOARD_VIEWS } },
          secs: { type: 'object', description: 'Section id (main or s1, s2, ...) to the view its tiles take.', additionalProperties: { type: 'string', enum: BOARD_VIEWS } },
          mins: { type: 'object', description: 'Tile key to its Minimal width.', additionalProperties: { type: 'object', required: ['w'], properties: { w: { type: 'integer', minimum: 1, maximum: BOARD.columns } } } } } } } } },
    pins: { type: 'object', maxProperties: COMMUNITY.widgets, description: 'Optional. The community widgets installed in this space, by folder name: each the copy read from P9\'s main at that commit, '
      + 'used until Update replaces it, so every machine draws the same one, offline too. A widget is on a layout once it has a place there (' + COMMUNITY.key + '<name>). At most ' + PINS_BYTES / 1024 / 1024 + ' MB together. '
      + 'Bento\'s Add panel (Add, Update, Remove), community_widget and the file all use this field. Left out, only the community widgets that come with P9 are there.',
      propertyNames: { pattern: COMMUNITY.slug.source },
      additionalProperties: { type: 'object', required: ['commit', 'tree', 'json', 'html'], additionalProperties: false, properties: { commit: { type: 'string', pattern: COMMUNITY.sha.source }, tree: { type: 'string', pattern: COMMUNITY.sha.source },
        json: { type: 'string', maxLength: COMMUNITY.bytes['widget.json'], description: 'widget.json as text, ' + COMMUNITY.bytes['widget.json'] / 1024 + ' KB of UTF-8 at most (maxLength counts characters, so it is only an upper bound: text with non-ASCII letters is refused sooner).' },
        html: { type: 'string', maxLength: COMMUNITY.bytes['card.html'], description: 'card.html as text, ' + COMMUNITY.bytes['card.html'] / 1024 + ' KB of UTF-8 at most (maxLength counts characters, so it is only an upper bound: text with non-ASCII letters is refused sooner).' } } } } },
  example: BOARD_EXAMPLE };
// The space templates (M4, threat model row 72): files shipped with the app, sections with text and https links only.
export const TEMPLATES = Object.entries({ icm, obsidian, homelab, blank }).map(([name, template]) => ({ name, ...template }));
export const SCHEMAS = {
  settings: { description: 'P9 settings.json. Unknown fields make the whole file invalid (Mission Control then answers settings-invalid).', ...jsonSchema(SETTINGS, {}, true) },
  registry: { type: 'object', description: 'The registry. Each list is optional; a malformed record or a duplicated ID is dropped and listed as invalid, never run.',
    properties: { scripts: list(jsonSchema(RECORD), 'Buttons whose output Mission Control shows.'), apps: list(jsonSchema(RECORD), 'Programs launched and left running.'),
      pages: list(jsonSchema(PAGE), 'Links.') } },
  space: { type: 'object', required: ['sections'], additionalProperties: false, description: 'The space: free-form sections. A malformed section, button or log view, '
    + 'and a section repeating an earlier one\'s id, is dropped (titles may repeat) and listed as invalid. An unknown field of a section or an item is listed by name and kept as it is.',
    properties: { sections: list(jsonSchema(SECTION, { buttons: { items: jsonSchema(RECORD) }, logs: { items: jsonSchema(LOG) }, folders: { items: jsonSchema(FOLDER) },
      data: { items: jsonSchema(DATA) }, cards: { items: jsonSchema(CARD) }, links: { items: jsonSchema(WEBLINK) }, checklists: { items: jsonSchema(CHECKLIST) },
      widgets: { items: { type: 'string', enum: WIDGETS } } }), 'Sections in order.'), board: BOARD_SCHEMA } },
};

// describe_mission's answer (threat model row 68): constants only, never the user's files, so it is safe for any chat.
export function describeMission() {
  const items = Object.entries(SECTION).filter(([key, field]) => field.example !== undefined && key !== 'widget' && key !== 'place' && key !== 'order' && key !== 'widgets' && key !== 'span' && key !== 'refresh').map(([key, field]) => ({
    item: key, about: field.doc, ...(field.fields ? { fields: jsonSchema(field.fields).properties } : {}),
    example: { id: 'example-' + key, title: 'Example ' + key, [key]: field.example } }));
  return {
    about: 'Mission Control shows the space: one JSON file of sections in order. Each section has a title, optional text and icon, and items of the types below. '
      + 'A section\'s order field sets the order its parts draw in, and its widgets field draws P9\'s own panels inside it. Build it with add_section, add_button (with section) and the update and remove tools, or write a whole file and check it first with validate_space. '
      + 'patch_section, patch_item, move_section and move_button set any field and reorder. A section is named by its id (or by its title while only one section has it); '
      + 'a second section with the same id is refused, titles may repeat. An unknown field is named by validate_space but kept, never dropped. A button runs only when the user clicks it; a data tile only after the user answers Allow on it. '
      + 'Layout (schema.space has each field): place puts a section open in a column, col1 to col6, span sets its column\'s width; a card or data tile with frame false draws without its own box. '
      + 'A section with no place is a tile: a top-row tile whose items show only in its window, so a space of tiles leaves the page body empty. Put the sections meant to be seen at a glance '
      + '(cards, data tiles, lists, folders) in col1 to col6, and keep tiles for groups of buttons (MC-11). '
      + 'Scripts run on this machine, and folders, notes and quick_note read only its paths: for another machine, make the script run ssh <host> <command> and print the JSON (MC-7). '
      + 'A data tile\'s or card\'s script is stopped at 10 s; refresh (seconds) on its section runs it less often. For a slower check, have a timer or cron job write its result to a file, '
      + 'and make the tile\'s script print that file (MC-8). A button with terminal true opens konsole on Linux and a console window on Windows; without konsole the button says it did not start (MC-10). '
      + 'preview_card returns a card\'s page with sample data as one HTML document: show it to the user as an html artifact to see how it looks before placing it. '
      + 'add_button and patch_item refuse a field a button does not have (a misspelt confirm would run it without asking); a section and its other items keep one. '
      + 'Bento (the board view) keeps its layouts in the space\'s board field (schema.properties.board): move, size, hide or set the view of one tile with place_tile, and fold, open or size a whole board section (its sections[].folded and its tiles\' view) with set_section_view, and pick the layout shown (the board\'s active field) with show_layout; the user\'s own drags and views save there too. community_widget installs a community widget into the board\'s pins field (or removes it); place_tile then puts it on a layout. A layout\'s optional views field sets how its tiles show (one line, normal or expanded).',
    file: { sections: [{ id: 'ops', title: 'Ops', text: 'Server chores.', place: SECTION.place.example, buttons: SECTION.buttons.example.slice(0, 1), logs: SECTION.logs.example.slice(0, 1) }] },
    items, templates: TEMPLATES, schema: SCHEMAS.space,
  };
}
