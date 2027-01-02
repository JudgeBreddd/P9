// The P9 MCP server (issue #11 enhancement 7): Mission Control's schemas, files and buttons for the agent of one P9 chat.
// The adapter starts mcp-relay.mjs (chat.mjs hands it over in ACP's mcpServers), which carries each stdio line to
// POST /mcp with that chat's token; the token says which chat is calling. Writes go through the same guarded save,
// parsers and File protection as the desktop; the agent lock turns every write off; running a script or answering a
// needs-you item asks the user in the chat first.
// ponytail: MCP by hand (JSON-RPC, tools and resources only, no SDK in the daemon); the SDK if P9 needs more of the protocol.
import { FRONT_NAME } from './agents.mjs';
import { DELEGATE_TOOLS, createDelegate } from './delegate.mjs';
import { MACRO_TOOLS, TOO_LONG, createMacroTools, quote } from './macro-tools.mjs';
import { readFile as readText, writeFile as writeText, open, mkdir, lstat, chmod, realpath, rename, stat } from 'node:fs/promises';
import { constants } from 'node:fs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createHash, randomUUID } from 'node:crypto';
import { AsyncLocalStorage } from 'node:async_hooks';
import { authority, stillAuthorized } from './authority.mjs';
import path from 'node:path';
import { checkLinks, climbs, inReach } from './path-links.mjs';
import { readFile, guardedSave, createFile, isGuarded, lockedName } from '../../packages/files/index.mjs';
import { parseSettings, parseRegistry, parseSpace, combine, argvFor, argRefusal, stripBom, rootRefused, wideFolder, withIds, dropRetired, spaceAt, draftAt, spaceFile, fileId } from './mission.mjs';
import { problem, unknownFields, jsonSchema, describeMission, sectionId, SCHEMAS, RECORD, PAGE, SECTION, WIDGETS, PLACES, SPACE_FILE, CARD_BYTES, ID, SPACES_DIR, SPACE_NAME_RULE, spaceName, BOARD, BOARD_KEYS, BOARD_SECTION, BOARD_VIEWS, boardProblem, boardNameKey, activeOnly, pickedText, COMMUNITY } from './mission-fields.mjs';
import { childEnv } from './child-env.mjs';
import { card, KINDS, MAX_TEXT, CARD_ID } from './artifacts.mjs';
import pkg from '../../package.json' with { type: 'json' };
import BUILT_IN from '../../community/widgets/built-in.json' with { type: 'json' };

const run = promisify(execFile);
const VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
// Under Codex's 60 s MCP tool timeout: a longer run is followed with status.
const WAIT_MS = 45_000;
// Two JSON values are the same whatever their key order (Bento's board as drawn vs as stored).
const sortedJson = (v) => (Array.isArray(v) ? v.map(sortedJson) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sortedJson(v[k])])) : v);
const sameJson = (a, b) => JSON.stringify(sortedJson(a)) === JSON.stringify(sortedJson(b));
const HASH = /^[a-f0-9]{64}$/;
const EMPTY_SPACE = '{\n  "sections": []\n}\n';
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const rpcError = (code, message) => Object.assign(new Error(message), { rpc: { code, message } });
const string = (value, max = 4000) => typeof value === 'string' && value.length <= max;
const object = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
// A title or a section name: any length, as in the file (W-O); the request body's own limit bounds it.
const words = (value) => typeof value === 'string';

export const INSTRUCTIONS = 'P9 Mission Control, for this chat. Call describe_mission before building the space (it also reads as p9://schema/space; the registry\'s is p9://schema/registry), '
  + 'and dry-run a whole file with validate_registry or validate_space. Every write tool says what changed and returns the file\'s new '
  + 'hash; pass it back as hash so a file changed meanwhile is reported instead of overwritten. '
  + 'P9 uses the effective chat mode for its tools. Manual allows reads and asks for changes and commands. Plan and Read-only allow reads. '
  + 'Accept edits and Workspace access also allow ordinary project edits. Auto allows ordinary project edits and commands, asks before opening a new outside folder, and asks before irreversible actions or opening secrets. '
  + 'Bypass allows those actions. Only Manual and Auto (including intermediate modes) ask before importing a skill or creating or changing a scheduled command. Bypass saves schedules directly and records consent for their saved command. '
  + 'Sprint approvals still apply. Keep asking uses Manual approvals below Bypass. Only the user changes P9 safety or enrolls devices. Agent lock stops acting tools. File protection applies to files. '
  + 'Your provider independently controls its tools and shell. P9 checks the launch of a script or macro, and the program runs with its OS permissions. '
  + 'P9 checks your mode again when a tool runs. request_restart asks the user.'
  + ' To show the user a visual (a chart, a table, a diagram, a page), put it in a fenced '
  + 'block whose info string is "<type> artifact [panel|pinned|full] [title]" (type: html, svg, mermaid, jsx, markdown, or any code '
  + 'language). With no placement word, the default, it draws inline at full width where the block sits in your reply; panel, pinned and full open it beside the chat. '
  + 'Use one for numbers, comparisons, timelines and tables of more than a few rows. It runs sandboxed with no network. P9 gives it its theme: '
  + 'use var(--p9-text), --p9-muted, --p9-line, --p9-blue (what matters), --p9-good and --p9-bad, not your own colours; tables come styled, '
  + 'and a td with data-num aligns right. For charts in html, add <script src="p9:charts"></script> and use window.d3 (line, bar, area, heatmap); '
  + 'plain SVG is fine for a simple one. To show a local picture in html, give <img> its absolute path: a PNG, JPEG, GIF or WebP '
  + 'up to 5 MB under the chat\'s real folder, its temp folder or its attachments, copied when the turn ends. '
  + 'React may import only react and react-dom. A visual that throws shows its error, '
  + 'and the error comes back to you as one message; the user\'s comments come back as one message too. '
  + 'To offer the user a web page, put its full https address, or one on this machine\'s localhost (http://localhost:5173/), alone in a fenced block whose info string is web-page: P9 shows the whole address with a button, '
  + 'and nothing loads until the user opens it. You cannot open or read that page; never put private text in the address.';

const hashField = { type: 'string', description: 'The file\'s hash from a resource read or the last write. A file changed since is reported as hash-conflict, not overwritten.' };
const sectionName = 'A space section: its id, or its title while only one section has it (two with the same title are named by id).';
const sectionField = { type: 'string', description: sectionName + ' Without it the button goes to (or comes from) the registry\'s scripts.' };
const placeField = { type: 'string', description: 'Where it draws on the desktop page: ' + PLACES.join(', ') + '. tile (the default) is a top-row tile; col1 to col6 draws it open in that column (span, set with patch_section, sets the column\'s width).' };
const orderField = { type: 'array', items: { type: 'string' }, maxItems: 32, description: SECTION.order.doc };
const widgetsField = { type: 'array', items: { type: 'string', enum: WIDGETS }, maxItems: WIDGETS.length, description: SECTION.widgets.doc };
const iconField = { type: 'string', description: RECORD.icon.doc + ' An empty string removes it.' };
const cardIdField = { type: 'string', description: 'Your name for the card, like status or todo: 1 to 64 of A-Z a-z 0-9 . _ -' };
const input = (properties, required = []) => ({ type: 'object', properties, required, additionalProperties: false });
// The section items an agent sets as a whole list: every SECTION list of records with an example except buttons, which
// have their own tools. A new item type with fields and an example (M2, M3) joins this tool with nothing else to change.
// Scratch spaces (threat model row 71): these tools write a named draft instead of the live space when given space.
const spaceField = { type: 'string', description: 'Optional. Without it a tool reads and writes the space Mission shows (the main space, or the scratch space '
  + 'settings.space_name names); every reply names the file. A name (' + SPACE_NAME_RULE + ') writes that scratch space instead, made on the first write; '
  + '"" writes the main space while a scratch space is shown.' };
const newBoard = () => ({ active: 'Main', layouts: [{ name: 'Main', items: {}, hidden: [], sections: [] }] }); // a space's first board
const SPACE_TOOLS = new Set(['validate_space', 'preview_card', 'add_button', 'add_section', 'update_button', 'update_section', 'remove_button', 'remove_section', 'set_section_items', 'patch_section', 'patch_item', 'move_section', 'move_button', 'place_tile', 'community_widget', 'set_section_view', 'show_layout']);
const setField = { type: 'object', description: 'The fields to write, by name, each to its new value; null removes one. Checked by the same tables as the file (describe_mission).' };
// A save racing another edit (the desktop form, or an agent that read the file a while ago): with base, a changed file is no reason to refuse.
const baseField = { type: 'object', description: 'Optional, with hash: each field of set as it was when you read the record (null or left out: it had none). If the file changed since hash, '
  + 'the write still goes ahead when every one of these fields is still as it was (another edit changed only other things); otherwise it is refused as hash-conflict, naming the fields that changed.' };
const ITEM_KINDS = Object.keys(SECTION).filter((key) => SECTION[key].fields && SECTION[key].example !== undefined && key !== 'buttons' && key !== 'widget');
export const TOOLS = [
  ['describe_mission', 'How to build the Mission space: its format, an example of every item type, and the templates. Reads nothing of yours.', input({})],
  ['validate_registry', 'Dry-run a registry file with Mission Control\'s own parser (the current space included, for IDs shared between them). Nothing is written.',
    input({ text: { type: 'string', description: 'The whole registry JSON. Default: the file on disk.' } })],
  ['validate_space', 'Dry-run a space file with Mission Control\'s own parser (the current registry included). Nothing is written.',
    input({ text: { type: 'string', description: 'The whole space JSON. Default: the file on disk.' }, space: { type: 'string', description: 'Optional. Check this scratch space\'s file ("" the main space\'s) instead of the space Mission shows.' } })],
  ['add_button', 'Add a script button to the registry, or to a space section. Refused if Mission Control would drop it.',
    input({ record: jsonSchema(RECORD, {}, true), section: sectionField, space: spaceField, hash: hashField }, ['record'])],
  ['add_app', 'Add an app to the registry.', input({ record: jsonSchema(RECORD, {}, true), hash: hashField }, ['record'])],
  ['add_page', 'Add a link to the registry.', input({ record: jsonSchema(PAGE, {}, true), hash: hashField }, ['record'])],
  ['add_section', 'Add a section to the space. set (as patch_section takes it) gives it any other fields in the same write: icon, widget, buttons, cards, data and the rest, so a section is one write.', input({ title: { type: 'string' }, id: { type: 'string', description: SECTION.id.doc }, text: { type: 'string' }, place: placeField, order: orderField, widgets: widgetsField, set: { ...setField, description: 'Optional: any other fields of the section, checked as patch_section checks them (MC-6).' }, space: spaceField, hash: hashField }, ['title'])],
  ['update_button', 'Change a script button\'s title or icon in the registry, or in a space section. icon "" removes the icon.',
    input({ id: { type: 'string' }, section: sectionField, title: { type: 'string' }, icon: iconField,
      move_to: { type: 'string', description: 'Move the button (with section, its current section) into this space section (its id, or a title only one section has), in one write, so nothing points at a missing ID in between.' },
      space: spaceField, hash: hashField }, ['id'])],
  ['update_app', 'Change an app\'s title or icon. icon "" removes the icon.', input({ id: { type: 'string' }, title: { type: 'string' }, icon: iconField, hash: hashField }, ['id'])],
  ['update_page', 'Change a link\'s title or icon. icon "" removes the icon.', input({ id: { type: 'string' }, title: { type: 'string' }, icon: iconField, hash: hashField }, ['id'])],
  ['update_section', 'Change a space section: rename it (new_title), change its icon, draw one of P9\'s built-in panels as it (widget) or inside it (widgets), place it on the page (place), '
    + 'set the order of its parts (order), show registry entries in it (refs) or show a notes folder (notes). "" or [] removes a field.',
    input({ title: { type: 'string', description: sectionName }, new_title: { type: 'string' }, icon: iconField,
      text: { type: 'string', description: 'The paragraph under the heading. "" removes it.' },
      widget: { type: 'string', description: 'One of ' + WIDGETS.join(', ') + '. "" removes it.' },
      place: { ...placeField, description: placeField.description + ' "" removes it.' },
      refs: { type: 'array', items: { type: 'string' }, description: 'IDs of registry scripts, apps or pages (read them from p9://registry) or of space buttons, at most 64. [] removes them.' },
      notes: { type: 'string', description: 'A key of settings.notes_roots (allow_folder asks the user to add one), never a path. "" removes it.' },
      order: { ...orderField, description: orderField.description + ' [] removes it.' }, widgets: { ...widgetsField, description: widgetsField.description + ' [] removes them.' },
      space: spaceField, hash: hashField }, ['title'])],
  ['remove_button', 'Remove a script button by ID from the registry, or from a space section.', input({ id: { type: 'string' }, section: sectionField, space: spaceField, hash: hashField }, ['id'])],
  ['remove_app', 'Remove an app by ID.', input({ id: { type: 'string' }, hash: hashField }, ['id'])],
  ['remove_page', 'Remove a link by ID.', input({ id: { type: 'string' }, hash: hashField }, ['id'])],
  ['remove_section', 'Remove a space section and everything in it, by id (or a title only one section has).', input({ title: { type: 'string', description: sectionName }, space: spaceField, hash: hashField }, ['title'])],
  ['allow_folder', 'Grant Mission Control access to a named folder. Manual asks, Auto remembers the confirmed folder for the same use, and Bypass grants directly: read-only, except that a space checklist can change review and mark lines in it, a section\'s Quick note can add new files of any type to it, and a folders list with archive can move a listed file into its archive subfolder and back (nothing is replaced or deleted). On yes it is added to settings.notes_roots '
    + 'as name: use name as a space folders item\'s root, or as a section\'s notes. Wide-folders have a separate warning when approval is needed. P9’s private folders stay closed.',
    input({ name: { type: 'string', description: 'The root\'s name: 1 to 64 of a-z 0-9 -, starting with a letter or digit, not already in settings.notes_roots.' },
      folder: { type: 'string', description: 'The folder, as an absolute path.' } }, ['name', 'folder'])],
  ['set_section_items', 'Replace one kind of item in a space section with this list ([] removes them): ' + ITEM_KINDS.join(', ')
    + '. describe_mission gives each kind\'s fields and an example (a card or data tile with frame false draws without its own box). A field P9 does not know is kept and named in the reply. '
    + 'A data tile runs only after the user answers Allow on it in Mission.',
    input({ title: { type: 'string', description: sectionName }, kind: { type: 'string', enum: ITEM_KINDS },
      items: { type: 'array', items: { type: 'object' } }, space: spaceField, hash: hashField }, ['title', 'kind', 'items'])],
  ['patch_section', 'Set any fields of a space section in one write (null removes one): every field of describe_mission, quick_note and id included, and its item lists whole. '
    + 'A field P9 does not know is kept and named in the reply.', input({ section: { type: 'string', description: sectionName }, set: setField, base: baseField, space: spaceField, hash: hashField }, ['section', 'set'])],
  ['patch_item', 'Set any fields of a script button, app or page in one write (null removes one), as add_button, add_app and add_page check them. A button in a space section needs section.',
    input({ kind: { type: 'string', enum: ['scripts', 'apps', 'pages'] }, id: { type: 'string' }, section: sectionField, set: setField, base: baseField, space: spaceField, hash: hashField }, ['kind', 'id', 'set'])],
  ['preview_card', 'How a space card looks (#5): its HTML file with sample data put in as window.p9data and the p9data event, as one HTML document. Show it to the user in a fenced block whose info string is '
    + '"html artifact panel <title>": the artifact frame is the same sandbox the card runs in. Reads the card\'s file; runs nothing.',
    input({ id: { type: 'string', description: 'The card\'s id in the space.' }, data: { description: 'Optional sample JSON, as the card\'s script would print it. Without it window.p9data is undefined, as before the first run.' },
      space: spaceField }, ['id'])],
  ['move_section', 'Move a space section to a place in the file\'s order: index 0 is first. The page draws its tiles and columns in this order.',
    input({ section: { type: 'string', description: sectionName }, index: { type: 'integer', minimum: 0 }, space: spaceField, hash: hashField }, ['section', 'index'])],
  ['move_button', 'Move a space button to index within its section (0 is first), or into another section with to (at index, default last).',
    input({ id: { type: 'string' }, section: { type: 'string', description: 'The button\'s section. ' + sectionName }, to: { type: 'string', description: 'The section to move it into. ' + sectionName },
      index: { type: 'integer', minimum: 0 }, space: spaceField, hash: hashField }, ['id', 'section'])],
  ['place_tile', 'Move, size or hide one tile of the Bento board, kept in the space\'s board field (#661). The board is ' + BOARD.columns + ' columns wide; x and y count from the top left. '
    + 'A tile is named by its key: ' + BOARD_KEYS + '. The first call on a space with no board makes one, with a layout named Main; every tile not placed keeps the place Bento gives it. '
    + 'A layout named that is not there yet is added. Bento moves a tile that overlaps another down when it draws. '
    + 'view sets how the tile shows on this layout (min one line, norm its place\'s size, exp wide and as tall as its content; null follows its section); min_w is its width while min. Both are kept in the layout\'s views field.',
    input({ tile: { type: 'string', description: 'The tile\'s key, like section:ops or p9:waiting.' }, layout: { type: 'string', description: 'The layout\'s name. Default: the one shown.' },
      x: { type: 'integer', minimum: 0 }, y: { type: 'integer', minimum: 0 }, w: { type: 'integer', minimum: 1 }, h: { type: 'integer', minimum: 1 },
      hidden: { type: 'boolean', description: 'true takes the tile off this layout, false puts it back.' },
      section: { type: ['string', 'null'], description: 'The board section it sits in: main or s1, s2, ... of this layout; null takes it out of one.' },
      view: { type: ['string', 'null'], enum: [...BOARD_VIEWS, null], description: 'The tile\'s own view on this layout; null drops it, so the tile follows its section\'s view.' },
      min_w: { type: ['integer', 'null'], minimum: 1, maximum: BOARD.columns, description: 'The tile\'s width while its view is min; null goes back to the default width.' }, space: spaceField, hash: hashField }, ['tile'])],
  ['community_widget', 'Install a community widget (community/widgets/<slug> on P9\'s main, read from GitHub) into the space\'s board pins field, or take one out with remove. '
    + 'Install keeps main\'s copy at its current commit, replacing an older one; a widget that comes with P9 keeps its own copy, as Bento\'s Add does, unless update is true. '
    + 'The widget\'s tile key is ' + COMMUNITY.key + '<slug>, and place_tile puts it on a layout. remove drops the copy and the tile from every layout (a widget that comes with P9 goes back to Bento\'s Add panel).',
    input({ slug: { type: 'string', description: 'The widget\'s folder name under community/widgets.' }, remove: { type: 'boolean' },
      update: { type: 'boolean', description: 'For a widget that comes with P9: take main\'s copy instead of its own (Bento\'s Update).' }, space: spaceField, hash: hashField }, ['slug'])],
  ['set_section_view', 'Fold, open or size one board section of a layout of the Bento board, as the board\'s own fold button and section view do. folded: true folds the section '
    + '(its tiles hidden under its title), false opens it (sections[].folded). view sets how its tiles show: min one line each, norm their place\'s size, exp wide and as tall '
    + 'as their content (views.secs); a tile\'s own view (place_tile view) wins over its section\'s. Give view, folded or both. The layout must be on the board.',
    input({ section: { type: 'string', description: 'The board section: main or s1, s2, ... of this layout. Folding needs one listed in the layout\'s sections.' },
      view: { type: ['string', 'null'], enum: [...BOARD_VIEWS, null], description: 'How the section\'s tiles show: min, norm or exp; null or norm goes back to the default (norm).' },
      folded: { type: 'boolean', description: 'true folds the section, false opens it.' },
      layout: { type: 'string', description: 'The layout\'s name, one already on the board. Default: the one shown.' }, space: spaceField, hash: hashField }, ['section'])],
  ['show_layout', 'Show one layout of the Bento board, as its layout pills do (the board\'s active field). It changes nothing else, so it works with File protection on.',
    input({ layout: { type: 'string', description: 'The layout\'s name, one already on the board.' }, space: spaceField, hash: hashField }, ['layout'])],
  ['run_script', 'Run a Mission Control script or space button by ID. Manual and intermediate modes ask. Auto and Bypass allow routine runs. Waits up to 45 s; follow a longer run with status.',
    input({ id: { type: 'string' }, args: { type: 'array', items: { type: 'string' }, maxItems: 4, description: 'The values for the script\'s args, in order.' } }, ['id'])],
  ['list_needs_you', 'The needs-you items waiting for the user, with each one\'s hash and whether it has an empty answer line.', input({})],
  ['answer_needs_you', 'Write an answer on a needs-you item\'s empty "A." line, after the user allows it in this chat.',
    input({ name: { type: 'string', description: 'The item\'s file name, like project.md.' }, hash: { type: 'string', description: 'From list_needs_you.' },
      answer: { type: 'string', description: 'One line, at most 4000 characters.' } }, ['name', 'hash', 'answer'])],
  ['status', 'P9\'s state (agent lock, File protection, settings, what Mission Control holds), or with run, a script run\'s output.',
    input({ run: { type: 'string', description: 'A run ID from run_script.' }, from: { type: 'integer', minimum: 0, description: 'Output offset: the last call\'s next.' } })],
  ['request_restart', 'Ask the user to restart P9 (after a settings change, say). Shows your reason in the chat; only the user restarts P9.',
    input({ reason: { type: 'string', maxLength: 500 } }, ['reason'])],
  ['pin_card', 'Pin a card above the composer of this chat, for the user to keep in view: Markdown, a checklist (- [ ] and - [x] items) or a table (GitHub '
    + 'Markdown). The same id replaces that card in place. Text only, at most 8 KB; HTML shows as text, a link as its text, an image as its alt text.',
    input({ id: cardIdField, kind: { type: 'string', enum: KINDS }, text: { type: 'string', description: 'Markdown, at most ' + MAX_TEXT + ' bytes of UTF-8.' } }, ['id', 'kind', 'text'])],
  ['unpin_card', 'Remove a card pinned in this chat.', input({ id: cardIdField }, ['id'])],
  // Skills (SECURITY.md § Skills).
  ['read_skill', 'Read one of the skills this chat\'s project note lists under Skills: its SKILL.md, or with file one of its files, and its folder (run its scripts from there under the chat\'s normal approvals). '
    + 'Read a skill when the work calls for it, then follow it. Do not read skills the work does not need.',
    input({ name: { type: 'string', description: 'A skill name from the Skills list.' }, file: { type: 'string', description: 'A path inside the skill, as its files list gives it, like scripts/run.sh. Without it, SKILL.md.' } }, ['name'])],
  ['add_skill', 'Add a skill to this chat\'s project and switch it on, Manual and Auto show the full import and ask. Bypass imports directly. '
    + 'folder: a folder you prepared holding SKILL.md (front matter with name: and description:, then the instructions) and any files it needs, or one .md file. P9 copies it; later changes to your folder do not reach the copy. '
    + 'Do not add a skill the user did not ask for or agree to when you offered it.',
    input({ folder: { type: 'string', description: 'An absolute path: a folder holding SKILL.md, or one .md file.' } }, ['folder'])],
  ...DELEGATE_TOOLS(input),
  ...MACRO_TOOLS(input),
].map(([name, description, inputSchema]) => ({ name, description, inputSchema }));

const RESOURCES = [
  ['p9://schema/settings', 'settings.json schema', 'application/schema+json'],
  ['p9://schema/registry', 'Registry schema', 'application/schema+json'],
  ['p9://schema/space', 'Space schema', 'application/schema+json'],
  ['p9://settings', 'The current settings.json and what is wrong with it', 'application/json'],
  ['p9://registry', 'The current registry, its hash and every entry Mission Control drops, with the reason', 'application/json'],
  ['p9://space', 'The current space, its hash and every entry Mission Control drops, with the reason', 'application/json'],
  ['p9://status', 'P9\'s state: agent lock, File protection, settings, counts', 'application/json'],
  ['p9://daemon-log', 'The last 100 lines of the P9 daemon\'s log', 'text/plain'],
].map(([uri, name, mimeType]) => ({ uri, name, mimeType }));

const empty = () => ({ sections: [], invalid: [] });
const unparsable = (error) => ({ error: error instanceof SyntaxError ? 'invalid-json' : error.message, detail: String(error.message).slice(0, 300) });

// The space file's state in words (technical writing: what is wrong, then what to do). subject: "The space file <path>" or "The text".
const spaceWords = (subject, error) => (error === 'empty'
  ? { error: 'empty-space-file', detail: subject + ' is empty. A space is a JSON object such as {"sections": []}; describe_mission shows the format.' }
  : error instanceof SyntaxError ? { error: 'invalid-json', detail: subject + ' is not valid JSON (' + String(error.message).slice(0, 200) + '). validate_space checks a whole text before you write it.' }
    : { error: 'invalid-space', detail: subject + ' is JSON but not a space: it must be an object with a "sections" list, such as {"sections": []}.' });

// The front chat (CAPCOM-PLAN phase 3): a front chat runs workers, not sprints, so the sprint tools are hidden from it and refused.
const SPRINT_ONLY = new Set(TOOLS.map((t) => t.name).filter((name) => name.includes('sprint') || ['ready', 'verdict', 'set_rules'].includes(name)));
const FRONT_TOOLS = TOOLS.filter((t) => !SPRINT_ONLY.has(t.name));
// The ledger is the front chat's own: hidden from and refused to every other chat.
const FRONT_ONLY = new Set(['ledger', 'hands_off', 'pass_ask', 'worker_goal']), PLAIN_TOOLS = TOOLS.filter((t) => !FRONT_ONLY.has(t.name));

// useSpace(file): records file as settings.space (server.mjs, through the settings save queue).
const ANSWERING = new Set(['describe_mission', 'status', 'validate_registry', 'validate_space', 'list_chats', 'list_providers', 'plan_usage', 'read_chat', 'wait_chat', 'list_macros', 'read_skill']);
const OWNER_REQUESTS = new Set(['ask_user', 'request_restart', 'chose_ask', 'withdraw_ask']);
const READ_TOOLS = new Set(['ask_chat', 'preview_card', 'list_machines', 'list_prs', 'list_needs_you', 'list_schedules', 'sprint_status', 'sprint_setup', 'sprint_scripts', 'ledger']);

export function createMcp({ workspace, recovery, state, settingsFile, settings: current, mission: currentMission, chat, links = null, readOnly, protection, useSpace, changeSettings, usage, macros, community, github }) {
  const inflight = new Map(); // conversation + request ID -> AbortController, for notifications/cancelled

  const need = () => { const settings = current(); if (!settings) throw new Error('settings-missing'); return settings; };
  // The scratch space a tool call or the desktop form writes (threat model row 71); undefined: the main space.
  const drafts = settingsFile ? path.join(path.dirname(settingsFile), SPACES_DIR) : null;
  const drafting = new AsyncLocalStorage();
  const actor = new AsyncLocalStorage();
  const badName = () => ({ error: 'request-refused', detail: 'space: ' + SPACE_NAME_RULE + ', or "" for the main space.' });
  // The space a call reads and writes (W-A): its space argument ("" the main space), else the one Mission shows (settings.space_name).
  const shown = () => drafting.getStore() ?? current()?.space_name ?? '';
  // Mission Control's own merge: a space that will not parse drops only the space (mission.mjs registry()), unless it is the file being checked.
  function merged(registryText, spaceText, strictSpace = false) {
    let space = empty();
    if (spaceText !== undefined) {
      try { space = parseSpace(spaceText); } catch (error) { if (strictSpace) throw error; space.invalid.push({ kind: 'space', reason: 'unreadable-space' }); }
    }
    return combine(parseRegistry(registryText, current()?.page_schemes), space);
  }
  // draft: a scratch space's name, "" the main space. file: the space file it names (null for a bad name, undefined with no main space).
  async function files(settings = need(), draft = shown()) {
    const registry = settings.registry === undefined ? { content: '{}' } : await readFile(workspace, settings.registry), file = spaceFile(settings, drafts, draft);
    const space = file ? await readFile(...spaceAt(workspace, file)).catch(() => null) : null;
    return { registry, space, file };
  }
  const counts = (all) => ({ scripts: all.scripts.length, apps: all.apps.length, pages: all.pages.length, sections: all.space.length, invalid: all.invalid.length });

  async function status() {
    let settings = 'missing';
    try { if (settingsFile) { parseSettings(await readText(settingsFile, 'utf8')); settings = 'ok'; } }
    catch (error) { if (error.code !== 'ENOENT') settings = 'invalid'; }
    const result = { version: pkg.version, agentLock: chat.lock().on, fileProtection: protection(), settings, missionControl: current() ? 'on' : 'off',
      ...(current() ? { space: spaceFile(current(), drafts) ?? 'no space file yet: the first add_section creates one', ...(current().space_name ? { spaceName: current().space_name } : {}) } : {}) };
    if (current()) {
      try { const { registry, space } = await files(current(), current().space_name ?? ''); result.mission = counts(merged(registry.content, space?.content)); }
      catch (error) { result.mission = unparsable(error); }
    }
    return result;
  }

  // Where P9 makes the space when settings names none: beside settings.json (threat model row 69).
  const defaultSpace = () => (settingsFile ? path.join(path.dirname(settingsFile), SPACE_FILE) : null);
  const noSpace = () => ({ error: 'no-space-file', detail: 'There is no space file yet. ' + (defaultSpace() && useSpace
    ? 'The first add_section creates ' + defaultSpace() + ' and names it in settings.' : 'Settings name none, and this P9 has no settings file to record one in.') });
  const missingSpace = (file) => ({ error: 'space-file-missing', file, detail: 'Settings name the space file ' + file + ', but P9 cannot read it there (moved or deleted?). '
    + 'The user can point Settings > Mission Control files at it again.' });

  async function validate(kind, text) {
    if (text !== undefined && !string(text, 6 * 1024 * 1024)) return { error: 'request-refused' };
    const settings = need(), draft = shown(), { registry, space, file } = await files(settings, draft);
    if (kind === 'space') {
      // Wall 8: a scratch space (space) is checked as its own file, so Main need not exist.
      if (text === undefined && draft && !space) return { ok: false, file, error: 'no-space-file', detail: 'No scratch space named ' + draft + ' yet: its first write makes it.' };
      if (text === undefined && !settings.space && !draft) return { ok: false, ...noSpace() };
      if (text === undefined && !space) return { ok: false, ...missingSpace(settings.space) };
      const subject = text === undefined ? 'The space file ' + (draft || settings.space) : 'The text';
      if (!(text ?? space.content).trim()) return { ok: false, ...spaceWords(subject, 'empty') };
      try { parseSpace(text ?? space.content); } catch (error) { return { ok: false, ...spaceWords(subject, error) }; }
    }
    try {
      const all = kind === 'registry' ? merged(text ?? registry.content, space?.content) : merged(registry.content, text ?? space?.content ?? '', true);
      return { ok: !all.invalid.length, ...(kind === 'space' ? { file } : {}), accepted: counts(all), invalid: all.invalid };
    } catch (error) { return { ok: false, ...unparsable(error) }; }
  }

  // One edit of the registry or the space: change(data) edits the parsed file and says what it did; the new file must
  // still parse, and accepted(all) says whether Mission Control keeps what was added. Then the guarded save.
  // by.user: the desktop's edit form. The agent lock is about agents, so it does not stop the user; File protection still
  // does, unless the form got the user's confirmation first (by.confirm), or the change picks the board's active layout and
  // nothing else (activeOnly, compared on the file as read and as it would be written).
  async function edit(which, hash, change, by = {}) {
    if (chat.lock().on && !by.user) return { error: 'agent-lock-on', detail: 'The agent lock is on: the user turns it off on the desktop.' };
    if (hash !== undefined && !(typeof hash === 'string' && HASH.test(hash))) return { error: 'request-refused', detail: 'hash: 64 hex characters' };
    // A tool's space argument, else the space Mission shows (W-A), for the tools and the desktop form alike. Only a named space refuses a registry write.
    const draft = shown();
    let refused; // File protection's answer, held until the change is known
    let settings = need(), file = which === 'registry' ? settings.registry : spaceFile(settings, drafts, draft);
    if (which === 'registry' && settings.registry === undefined) return { error: 'request-refused', detail: 'No registry file is set in settings.json.' };
    if (drafting.getStore() && which === 'registry') return { error: 'request-refused', detail: 'A scratch space holds sections only. Buttons outside a section, apps and pages go to the registry: leave space out.' };
    const firstMain = which === 'space' && !draft && !file;
    if (firstMain) {
      if (!defaultSpace() || !useSpace) return noSpace();
      file = defaultSpace();
    }
    if (which === 'space' && draft) {
      // A draft is written under the same rules as the live space: the lock (above), then File protection on every write.
      if (!file) return badName();
      if (by.user && protection() && !by.confirm) {
        refused = { error: 'registry-read-only', detail: 'File protection is on: P9 writes no space file then, scratch spaces included. The user turns it off on the desktop.' };
        if (!await lstat(file).catch(() => null)) return refused; // a draft not made yet has no active layout to pick
      }
    } else if (firstMain && by.user && protection() && !by.confirm) {
      return { error: 'registry-read-only', detail: 'File protection is on. Use the confirmed Bento edit to create a space.' };
    }
    if (by.user && readOnly(file) && !by.confirm) {
      const refusal = { error: 'registry-read-only', detail: 'File protection is on: P9 never writes ' + file + ' then. The user turns it off on the desktop.' };
      if (which !== 'space') return refusal;
      refused ??= refusal;
    }
    const both = await files(settings, draft);
    const existing = which === 'registry' ? both.registry
      : firstMain ? await readFile(...spaceAt(workspace, file)).catch(() => null) : both.space;
    const creating = !existing && which === 'space' && Boolean(draft || firstMain);
    const disk = creating ? { content: EMPTY_SPACE, hash: createHash('sha256').update(EMPTY_SPACE).digest('hex') } : existing;
    let was; // the file as read, when File protection lets only an active-layout pick through
    if (refused || by.active) {
      try { was = JSON.parse(stripBom(disk?.content ?? '')); } catch { if (refused) return refused; }
    }
    if (!disk) return which === 'space' ? missingSpace(file) : { error: 'file-missing', file };
    if (hash !== undefined && hash !== disk.hash) return { error: 'hash-conflict', file, diskHash: disk.hash };
    if (which === 'space' && !disk.content.trim()) return { file, ...spaceWords('The space file ' + file, 'empty') };
    let data;
    try { data = JSON.parse(stripBom(disk.content)); } catch (error) { return { file, ...(which === 'space' ? spaceWords('The space file ' + file, error) : unparsable(error)) }; }
    if (!object(data)) return which === 'space' ? { file, ...spaceWords('The space file ' + file) } : { error: 'invalid-' + which, file };
    // An older space gets its sections' ids saved now (the same ids parseSpace gives them on every load), its old text kept first.
    let before = which === 'space' && Array.isArray(data.sections) && data.sections.some((entry) => object(entry) && entry.id === undefined) ? disk.content : undefined;
    if (before !== undefined) data.sections = withIds(data.sections);
    const done = change(data);
    if (done.error) return { file, ...done };
    let text;
    if (refused || by.active) {
      // Layout selection changes only the active field, and a protected owner edit gets the same narrow path.
      // Through File protection only the pick goes: compared with the file as read (its ids filled in the same way), and the file
      // is written as it was read with only active changed, so no section id or filled-in default lands while protection is on.
      if (!activeOnly(before !== undefined ? { ...was, sections: withIds(was.sections) } : was, data)) return refused ?? { error: 'request-refused', detail: 'Choose an existing layout.' };
      const picked = pickedText(was, data);
      if (picked.problem) return { error: 'request-refused', file, detail: picked.problem };
      text = picked.text;
      before = undefined;
    } else {
      // ponytail: the file is written back as 2-space JSON, so hand formatting is lost; a text-level splice if that matters.
      text = JSON.stringify(data, null, 2) + '\n';
    }
    let all;
    try { all = which === 'registry' ? merged(text, both.space?.content) : merged(both.registry.content, text, true); }
    catch (error) { return { file, ...unparsable(error) }; }
    if (done.accepted && !done.accepted(all)) return { error: 'not-accepted', detail: 'Mission Control would drop it.', file, invalid: all.invalid };
    const caller = actor.getStore();
    if (!by.user && caller) {
      const title = 'Allow this action? Change ' + quote(file) + '. Your chat stays in its current mode.\n' + JSON.stringify(done.changed, null, 2);
      if (tier() < 2 && title.length > 5000) return { error: 'request-refused', detail: 'This change is too long to review in chat. Review and apply it in Bento.' };
      if (!await allowed(caller.conversation, { toolCallId: 'p9-mcp-' + randomUUID(), title, kind: 'edit' }, caller.signal, 2))
        return { error: 'not-allowed', detail: 'The user did not allow it.' };
    }
    const check = () => {
      stillAuthorized();
      if (settings !== need() || draft !== shown()) throw Object.assign(new Error('changed-since-allowed'), { detail: 'Mission Control settings changed. Reopen the change to review the current version.' });
    };
    check();
    if (creating) {
      const made = draft ? await makeDraft(file, text, check) : await makeSpace(file, text, check);
      if (made.error) return made;
    }
    if (firstMain) {
      check();
      await useSpace(file);
      settings = need();
      if (settings.space !== file) return { error: 'save-failed', detail: 'P9 could not name the new space in settings.' };
    }
    if (creating) return { file, ...done.changed, hash: createHash('sha256').update(text).digest('hex') };
    if (before !== undefined && !await keep(file, before)) return { error: 'save-failed', file, detail: 'P9 could not keep a copy of the space before adding section ids, so nothing was written.' };
    const saved = await guardedSave(...(which === 'space' ? spaceAt(workspace, file) : [workspace, file]), disk.hash, text, recovery, check);
    if (saved.kind === 'conflict') return { error: saved.reason, file, ...(saved.diskHash ? { diskHash: saved.diskHash } : {}) };
    if (saved.kind !== 'saved') return { error: saved.reason, file, code: saved.code, ...(saved.reason === 'durability-uncertain' && { detail: 'The change may or may not be in the file. Read it again before the next write.' }) };
    return { file, ...done.changed, hash: saved.hash };
  }
  // The Bento board (#661). place_tile changes one tile's place; a board that is there but bad is named, never replaced.
  function placeTile({ tile, layout, x, y, w, h, hidden, section, view, min_w: minW, hash }) {
    const box = { x, y, w, h };
    if (typeof tile !== 'string' || !tile || tile.length > 200 || tile in Object.prototype || /[\x00-\x1f\x7f]/.test(tile) || (layout !== undefined && !words(layout))
      || Object.values(box).some((n) => n !== undefined && !(Number.isSafeInteger(n) && n >= 0)) || (hidden !== undefined && typeof hidden !== 'boolean')
      || (section !== undefined && section !== null && !(typeof section === 'string' && BOARD_SECTION.test(section)))
      || (view !== undefined && view !== null && !BOARD_VIEWS.includes(view)) || (minW !== undefined && minW !== null && !(Number.isSafeInteger(minW) && minW >= 1 && minW <= BOARD.columns))) {
      return { error: 'request-refused', detail: 'tile: a tile key; layout: a name; x, y, w, h: whole numbers; hidden: true or false; section: main, s1, s2, ... or null; view: min, norm, exp or null; min_w: 1 to ' + BOARD.columns + ' or null' };
    }
    return edit('space', hash, (data) => {
      const got = boardLayout(data, layout);
      if (got.error) return got;
      const { board, at, name } = got;
      const old = Object.hasOwn(at.items, tile) ? at.items[tile] : undefined;
      if (Object.values(box).some((n) => n !== undefined) || section !== undefined) {
        if (!old && Object.values(box).some((n) => n === undefined)) return { error: 'request-refused', detail: tile + ' has no place on ' + name + ' yet: give x, y, w and h.' };
        const place = { ...old, ...Object.fromEntries(Object.entries(box).filter(([, n]) => n !== undefined)) };
        if (section === null || section === 'main') delete place.s; // a tile with no s is in Main's own section
        else if (section !== undefined) {
          if (!(at.sections ?? []).some((entry) => entry.id === section)) return { error: 'request-refused', detail: name + ' has no board section ' + section + '.' };
          place.s = section;
        }
        // Moved to another section with no row: under that section's shown tiles (the board keeps rows, nothing floats up).
        if (section !== undefined && box.y === undefined && (place.s ?? 'main') !== (old?.s ?? 'main')) {
          place.y = Object.entries(at.items).filter(([k, p]) => k !== tile && (p.s ?? 'main') === (place.s ?? 'main') && p.y < 500 && !(at.hidden ?? []).includes(k))
            .reduce((m, [, p]) => Math.max(m, p.y + p.h), 0);
        }
        at.items[tile] = place;
      }
      if (hidden !== undefined) at.hidden = hidden ? [...new Set([...(at.hidden ?? []), tile])] : (at.hidden ?? []).filter((key) => key !== tile);
      for (const [part, value] of [['tiles', view], ['mins', minW === undefined || minW === null ? minW : { w: minW }]]) if (value !== undefined) putView(board, at, part, tile, value);
      const wrong = boardProblem(board);
      if (wrong) return { error: 'request-refused', detail: wrong };
      data.board = board;
      return { changed: { action: 'placed', tile, layout: name, place: at.items[tile] ?? null, hidden: (at.hidden ?? []).includes(tile),
        view: at.views?.tiles?.[tile] ?? null, min_w: at.views?.mins?.[tile]?.w ?? null }, accepted: (all) => all.board !== null };
    });
  }
  // A widget that comes with P9: one on the built-in list (community/widgets/built-in.json), the only ones the board's build takes in.
  const bundled = (slug) => BUILT_IN.includes(slug);
  // Whether the shown space's board already holds a community copy of slug (the user pressed Update in Bento): read only, never made.
  const pinned = async (slug) => {
    try { const pins = JSON.parse(stripBom((await files()).space?.content ?? '{}'))?.board?.pins; return !!pins && Object.hasOwn(pins, slug); } catch { return false; }
  };
  // A community widget into the board's pins (or out): main's copy as the catalog (community.mjs) reads it; a bad board is named, never replaced.
  async function communityWidget({ slug, remove, update, hash }) {
    if (typeof slug !== 'string' || !COMMUNITY.slug.test(slug) || [remove, update].some((b) => b !== undefined && typeof b !== 'boolean')) return { error: 'request-refused', detail: 'slug: a community widget\'s folder name; remove and update: true or false' };
    let pin = null;
    if (!remove) {
      // Stop before catalog access when the agent lock is on.
      if (chat.lock().on) return { error: 'agent-lock-on', detail: 'The agent lock is on: the user turns it off on the desktop.' };
      // A space that already holds main's copy of a bundled widget gets it refreshed, since that copy is the one the board draws.
      if (!update && bundled(slug) && !await pinned(slug)) return { unchanged: true, slug, detail: slug + ' comes with P9 and uses its own copy, as Bento\'s Add does; update: true takes main\'s copy instead.' };
      const answer = await community?.();
      if (!answer?.widgets) return { error: 'catalog-unavailable', detail: 'The community list did not load from GitHub' + (answer?.error ? ' (' + answer.error + ')' : '') + '; try again later.' };
      const w = answer.widgets.find((x) => x.slug === slug);
      if (!w) return { error: 'not-found', detail: 'There is no community widget ' + slug + ' on main.' };
      if (w.error) return { error: 'not-loaded', detail: slug + ' did not load from GitHub (' + w.error + '); try again later.' };
      pin = { commit: answer.commit, tree: w.tree, json: w.json, html: w.html };
    }
    return edit('space', hash, (data) => {
      const wrong = data.board === undefined || data.board === null ? null : boardProblem(data.board);
      if (wrong) return { error: 'invalid-board', detail: 'The space\'s board is not one Bento can draw (' + wrong + '); fix it in the file first (validate_space names it).' };
      const board = data.board ?? newBoard(), pins = { ...board.pins }, key = COMMUNITY.key + slug;
      if (pin) pins[slug] = pin;
      else {
        if (!Object.hasOwn(pins, slug)) return { error: 'not-installed', detail: slug + ' is not installed in this space.' };
        delete pins[slug];
        for (const l of board.layouts) {
          delete l.items[key]; if (l.hidden) l.hidden = l.hidden.filter((k) => k !== key);
          for (const part of ['tiles', 'mins']) if (l.views?.[part]) delete l.views[part][key];
        }
      }
      board.pins = pins; // kept even when empty: the file's sign that its widgets were removed, not never set
      const bad = boardProblem(board);
      if (bad) return { error: 'request-refused', detail: bad };
      data.board = board;
      return { changed: { action: pin ? 'installed' : 'removed', slug, tile: key, ...(pin ? { commit: pin.commit } : {}) }, accepted: (all) => all.board !== null };
    });
  }
  // The space's board and its layout named (default: the one shown), each made when missing unless make is false (then a name
  // not on the board is refused, naming the ones that are); a board that is there but bad is named.
  function boardLayout(data, layout, make = true) {
    if (data.board !== undefined && data.board !== null) {
      const wrong = boardProblem(data.board);
      if (wrong) return { error: 'invalid-board', detail: 'The space\'s board is not one Bento can draw (' + wrong + '); fix it in the file first (validate_space names it).' };
    }
    if ((data.board === undefined || data.board === null) && !make) return { error: 'request-refused', detail: 'The space has no board yet: place_tile or Bento makes it first.' };
    const board = data.board ?? newBoard();
    const name = boardNameKey(layout ?? board.active ?? board.layouts[0].name);
    let at = board.layouts.find((entry) => boardNameKey(entry.name) === name);
    if (!at && !make) return { error: 'request-refused', detail: 'The board has no layout ' + name + '; its layouts: ' + board.layouts.map((l) => l.name).join(', ') + '.' };
    if (!at) {
      if (board.layouts.length >= BOARD.layouts) return { error: 'too-many-layouts', detail: 'A board holds at most ' + BOARD.layouts + ' layouts.' };
      at = { name, items: {}, hidden: [], sections: [] };
      board.layouts.push(at);
    }
    return { board, at, name };
  }
  // One entry of a layout's views (optional), set or (null) dropped: a part left empty is dropped, and so is views itself, so a
  // board never given one stays as it was; the last views on the board stays, even empty, as the file's sign that its views were
  // cleared, not never set.
  function putView(board, at, part, key, value) {
    const hadViews = board.layouts.some((l) => l.views !== undefined);
    const views = at.views ?? {}, entries = { ...views[part] };
    if (value === null) delete entries[key]; else entries[key] = value;
    at.views = { ...views, [part]: entries };
    if (!Object.keys(entries).length) delete at.views[part];
    if (!Object.keys(at.views).length && (!hadViews || board.layouts.some((l) => l !== at && l.views !== undefined))) delete at.views;
  }
  // A board section on one layout, as the board's own fold button (sections[].folded) and section view (views.secs) set it.
  // norm is the default view, so it is kept as no entry, the way Bento writes it.
  function setSectionView({ section, view, folded, layout, hash }) {
    if (typeof section !== 'string' || !BOARD_SECTION.test(section) || (view === undefined && folded === undefined) || !(view === undefined || view === null || BOARD_VIEWS.includes(view))
      || !(folded === undefined || typeof folded === 'boolean') || (layout !== undefined && !words(layout))) {
      return { error: 'request-refused', detail: 'section: main, s1, s2, ...; view: min, norm, exp or null; folded: true or false; one of view and folded; layout: a name' };
    }
    return edit('space', hash, (data) => {
      const got = boardLayout(data, layout, false);
      if (got.error) return got;
      const { board, at, name } = got;
      const listed = (at.sections ?? []).find((entry) => entry.id === section);
      if (section !== 'main' && !listed) return { error: 'request-refused', detail: name + ' has no board section ' + section + '.' };
      if (folded !== undefined) {
        // Bento draws a section band only with 2 sections or more, main (Everything else) counted, as cleanSections adds it.
        // main gets its own entry only when it is folded; a missing main is already open (the board check leaves it room).
        const own = at.sections ?? [], hasMain = own.some((entry) => entry.id === 'main');
        if (own.length + (hasMain ? 0 : 1) < 2) return { error: 'request-refused', detail: name + ' has no section of its own, so the board draws no section band to fold; add a section first.' };
        at.sections = (section === 'main' && !hasMain && folded ? [...own, { id: 'main', name: 'Everything else', folded: false }] : own).map((entry) => (entry.id === section ? { ...entry, folded } : entry));
      }
      if (view !== undefined) putView(board, at, 'secs', section, view === 'norm' ? null : view);
      const wrong = boardProblem(board);
      if (wrong) return { error: 'request-refused', detail: wrong };
      data.board = board;
      return { changed: { action: 'section-view', section, layout: name, view: at.views?.secs?.[section] ?? 'norm', folded: (at.sections ?? []).some((entry) => entry.id === section && entry.folded) },
        accepted: (all) => all.board !== null };
    });
  }
  // The layout the board shows (its active field), as Bento's layout pills pick it.
  function showLayout({ layout, hash }) {
    if (!words(layout)) return { error: 'request-refused', detail: 'layout: a name' };
    return edit('space', hash, (data) => {
      const got = boardLayout(data, layout, false);
      if (got.error) return got;
      data.board.active = got.at.name;
      return { changed: { action: 'shown', layout: got.at.name }, accepted: (all) => all.board !== null };
    }, { active: true });
  }
  // Bento saves the user's own board (the desktop's board action): the whole board, or null to drop it, into the space it was drawn
  // from (space: its name, null the main space). The user's drag is the write, so the agent lock does not stop it; File protection
  // does, unless the user confirmed (confirm, as the edit form sends it). base: the file's board the drag started from, checked inside
  // the guarded edit as patch() checks its base, so a board an agent or another machine changed meanwhile is refused, never overwritten.
  // file: the overview's spaceId the board was drawn from (another file now, even under the same name: space-changed).
  async function saveBoard(space, board, base, confirm, file) {
    if (!(space === null || spaceName(space)) || (board !== null && boardProblem(board) !== undefined)) return { error: 'request-refused', ...(board !== null ? { detail: boardProblem(board) } : {}) };
    if ((current()?.space_name ?? null) !== space || (file !== undefined && file !== fileId(current() ? spaceFile(current(), drafts) : null))) return { error: 'space-changed', detail: 'Mission shows another space now.' };
    // A scratch space deleted while Mission still names it is not made again just for a board; Main is made by edit() as any first write makes it.
    if (space !== null && !(draftAt(drafts, space) && await lstat(draftAt(drafts, space)).catch(() => null))) return { error: 'no-space', detail: 'There is no space file yet, so the board stays in this browser.' };
    const done = await drafting.run(space ?? '', () => edit('space', undefined, (data) => {
      // Compared with the board as the overview shows it: a malformed one is shown as none, so a save from none replaces it.
      const shown = data.board === undefined || data.board === null || boardProblem(data.board) !== undefined ? null : data.board;
      if (base !== undefined && !sameJson(shown, base)) return { error: 'board-changed', board: shown, detail: 'The board in the space file changed since this one was drawn.' };
      if (board === null) delete data.board; else data.board = board;
      return { changed: { action: 'board' }, accepted: (all) => (board === null) === (all.board === null) };
    }, { user: true, confirm: confirm === true }));
    return done.error ? done : { ...done, spaceId: fileId(done.file) }; // the file written (a first Main save made it)
  }
  // The new space file: owner-only, never through a link or over another file; a plain file already there is used as is.
  async function makeSpace(file, text, check) {
    await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
    let handle;
    check();
    try { handle = await open(file, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW ?? 0), 0o600); }
    catch (error) {
      if (error.code !== 'EEXIST') return { error: 'save-failed', file, code: error.code };
      return { error: 'changed-since-allowed', file, detail: 'A file appeared at this path. Reopen the change to review the current version.' };
    }
    try { await handle.writeFile(text); await handle.sync(); } finally { await handle.close(); }
    return {};
  }
  // A new owner-only file holding text, never through a link or over another file, synced before it counts.
  async function exclusive(file, text) {
    const handle = await open(file, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW ?? 0), 0o600);
    try { await handle.writeFile(text); await handle.sync(); } finally { await handle.close(); }
  }
  // A new draft: the drafts folder is P9's own (0700) and never a link, then the same O_EXCL, O_NOFOLLOW file as the space.
  async function makeDraft(file, text, check) {
    try {
      await mkdir(drafts, { recursive: true, mode: 0o700 });
      const folder = await lstat(drafts);
      if (folder.isSymbolicLink() || !folder.isDirectory()) return { error: 'request-refused', file: drafts, detail: drafts + ' is not a plain folder, so P9 will not write scratch spaces there.' };
    } catch (error) { return { error: 'save-failed', file: drafts, code: error.code }; }
    return makeSpace(file, text, check);
  }
  // A copy of the space's old text beside it, owner-only, under a new name (never over a file).
  async function keep(file, text) {
    const [root, name] = spaceAt(workspace, file), copy = name + '.' + Date.now() + '.bak';
    try {
      if ((await createFile(root, copy, text)).kind !== 'created') return false;
      // ponytail: created 644 by createFile then narrowed; a planted link in that instant needs write access to the folder already.
      await chmod(path.join(root, copy), 0o600);
      return true;
    } catch { return false; }
  }
  // The list at data[key], made if absent; null when the file holds something else there.
  const list = (data, key) => { if (data[key] === undefined) data[key] = []; return Array.isArray(data[key]) ? data[key] : null; };
  // A section by its id, else by its title while only one section has it (W-C); an ambiguous title names the ids to use.
  function section(data, key) {
    const sections = list(data, 'sections');
    if (!sections) return { error: 'invalid-space' };
    const byId = sections.filter((entry) => object(entry) && entry.id === key);
    if (byId.length === 1) return { entry: byId[0], sections };
    const found = sections.filter((entry) => typeof entry?.title === 'string' && entry.title.trim() === key.trim()), ids = found.map((entry) => entry.id);
    return found.length === 1 ? { entry: found[0], sections } : found.length
      ? { error: 'ambiguous-section', section: key, ids, detail: ids.length + ' sections are titled "' + key.trim() + '": name one by its id (' + ids.join(', ') + ').' } : { error: 'unknown-section', section: key };
  }
  function add(kind, record, sectionTitle, hash) {
    const wrong = problem(record, kind === 'pages' ? PAGE : RECORD, true);
    if (wrong) return { error: 'invalid-record', detail: wrong };
    if (sectionTitle !== undefined && !words(sectionTitle)) return { error: 'request-refused' };
    return edit(sectionTitle === undefined ? 'registry' : 'space', hash, (data) => {
      let target;
      if (sectionTitle === undefined) target = list(data, kind);
      else { const found = section(data, sectionTitle); if (found.error) return found; target = list(found.entry, 'buttons'); }
      if (!target) return { error: 'not-a-list', detail: (sectionTitle === undefined ? kind : 'buttons') + ' is not a list' };
      target.push(record);
      return { changed: { action: 'added', kind, ...(sectionTitle !== undefined ? { section: sectionTitle } : {}), record },
        accepted: (all) => all[kind].some((entry) => entry.id === record.id && entry.title === record.title) };
    });
  }
  function remove(kind, id, sectionTitle, hash) {
    if (!string(id, 200) || (sectionTitle !== undefined && !words(sectionTitle))) return { error: 'request-refused' };
    return edit(sectionTitle === undefined ? 'registry' : 'space', hash, (data) => {
      let target;
      if (sectionTitle === undefined) target = list(data, kind);
      else { const found = section(data, sectionTitle); if (found.error) return found; target = list(found.entry, 'buttons'); }
      const removed = target?.filter((entry) => entry?.id === id) ?? [];
      if (!removed.length) return { error: 'unknown-id', id };
      target.splice(0, target.length, ...target.filter((entry) => entry?.id !== id));
      return { changed: { action: 'removed', kind, ...(sectionTitle !== undefined ? { section: sectionTitle } : {}), records: removed } };
    });
  }

  // Title and icon of one record (kind scripts|apps|pages) or one space section (kind sections, key = its title). icon '' removes it.
  // A section also takes widget, widgets, place, order, refs and notes (threat model row 72 e); any other kind given one is refused. "" or [] removes each.
  const FIELDS = { scripts: RECORD, apps: RECORD, pages: PAGE, sections: SECTION };
  // picture (the name of a stored file, '' removes it) is the desktop form's alone: an agent's tool call is refused if it names one.
  function update(kind, { key, section: sectionTitle, title, icon, picture, widget, place, refs, notes, text, order, widgets, move_to: moveTo, hash }, by) {
    if (!words(key) || ![sectionTitle, title, icon, picture, widget, place, notes, moveTo, text].every((value) => value === undefined || words(value)) || (picture !== undefined && !by?.user) || [refs, order, widgets].some((value) => value !== undefined && !Array.isArray(value))
      || (kind !== 'sections' && [widget, place, refs, notes, text, order, widgets].some((value) => value !== undefined))
      || (moveTo !== undefined && (kind !== 'scripts' || sectionTitle === undefined))) return { error: 'request-refused' };
    if ([title, icon, picture, widget, place, refs, notes, text, order, widgets, moveTo].every((value) => value === undefined)) return { error: 'nothing-to-change', detail: 'Give a title or an icon (a section also takes text, widget, widgets, place, order, refs or notes; a space button move_to).' };
    if (kind !== 'scripts' && sectionTitle !== undefined) return { error: 'request-refused' };
    return edit(kind === 'sections' || sectionTitle !== undefined ? 'space' : 'registry', hash, (data) => {
      let entry, rest;
      if (kind === 'sections') { const found = section(data, key); if (found.error) return found; entry = found.entry; rest = found.sections.filter((other) => other !== entry); }
      else {
        let target;
        if (sectionTitle === undefined) target = list(data, kind);
        else { const found = section(data, sectionTitle); if (found.error) return found; target = list(found.entry, 'buttons'); }
        const hits = target?.filter((item) => item?.id === key) ?? [];
        if (hits.length !== 1) return { error: hits.length ? 'duplicate-id' : 'unknown-id', id: key };
        entry = hits[0];
        // Wall 12: move a space button to another section in the same write.
        if (moveTo !== undefined) {
          const to = section(data, moveTo); if (to.error) return to;
          if (!Array.isArray(to.entry.buttons ?? [])) return { error: 'invalid-space' };
          target.splice(target.indexOf(entry), 1); (to.entry.buttons ??= []).push(entry);
        }
      }
      const before = { ...entry };
      if (kind === 'sections') dropRetired(entry);
      if (title !== undefined) entry.title = title;
      if (icon === '') delete entry.icon; else if (icon !== undefined) entry.icon = icon;
      if (picture === '') delete entry.picture; else if (picture !== undefined) entry.picture = picture;
      // A section's panel, place, references and notes key (threat model row 72 e): "" or [] removes; the SECTION table checks the rest below.
      for (const [field, value] of Object.entries({ text, widget, place, refs, notes, order, widgets })) if (value?.length === 0) delete entry[field]; else if (value !== undefined) entry[field] = value;
      const wrong = problem(entry, FIELDS[kind], false, current()?.page_schemes);
      if (wrong) return { error: 'invalid-record', detail: wrong };
      return { changed: { action: 'updated', kind, [kind === 'sections' ? 'section' : 'id']: key, record: entry, was: before },
        accepted: (all) => (kind === 'sections' ? all.space.some((item) => item.id === entry.id) : all[kind].some((item) => item.id === key)) };
    }, by);
  }

  // The generic patch (W-E, W-N): set names fields and their new values, null removes one. A section takes any field, known or not
  // (an unknown one is kept and named, W-F), and its item lists whole, each item checked as set_section_items checks it. A button, app
  // or page takes only its table's fields, as add_* does; an unknown key the record already has stays. The same rules as the specific
  // tools hold: the field tables, picture from the desktop form only, unique ids, and Mission Control's own merge keeping the result.
  function patch(kind, { key, section: where, set, base, hash, make }, by) { // make: add_section's, which adds the section patched (MC-6)
    const fields = FIELDS[kind];
    if (!fields || !words(key) || (where !== undefined && (kind !== 'scripts' || !words(where))) || !object(set) || !Object.keys(set).length || ('picture' in set && !by?.user)
      || (base !== undefined && (!object(base) || hash === undefined))) {
      return { error: 'request-refused', detail: 'kind: scripts, apps, pages or sections; set: an object of fields (picture only from the desktop form); section only for a space button; base only with hash.' };
    }
    const added = kind !== 'sections' && Object.keys(set).find((name) => !Object.hasOwn(fields, name) && set[name] !== null);
    if (added) return { error: 'invalid-record', detail: unknownFields({ [added]: set[added] }, fields, 'this record')[0] };
    // With base, the hash is checked field by field below instead of whole (the save itself still refuses a file changed after this read).
    return edit(kind === 'sections' || where !== undefined ? 'space' : 'registry', base ? undefined : hash, (data) => {
      let entry, others;
      if (kind === 'sections') { const found = make ? make(data) : section(data, key); if (found.error) return found; entry = found.entry; others = found.sections; }
      else {
        let target;
        if (where === undefined) target = list(data, kind);
        else { const found = section(data, where); if (found.error) return found; target = list(found.entry, 'buttons'); }
        const hits = target?.filter((item) => item?.id === key) ?? [];
        if (hits.length !== 1) return { error: hits.length ? 'duplicate-id' : 'unknown-id', id: key };
        entry = hits[0]; others = target;
      }
      // ponytail: compared as JSON text, so a field whose keys were reordered by hand counts as changed (refused, never lost).
      const moved = base ? Object.keys(set).filter((name) => JSON.stringify(entry[name] ?? null) !== JSON.stringify(base[name] ?? null)) : [];
      if (moved.length) return { error: 'hash-conflict', fields: moved, detail: 'The file changed since it was read, and so did ' + moved.join(', ') + ': nothing was saved.' };
      const before = structuredClone(entry);
      if (kind === 'sections') dropRetired(entry);
      for (const [name, value] of Object.entries(set)) if (value === null) delete entry[name]; else entry[name] = value;
      const wrong = kind === 'sections' && entry.id === undefined ? 'id: a section keeps its id; set a new one instead' : problem(entry, fields, false, current()?.page_schemes);
      if (wrong) return { error: 'invalid-record', detail: wrong };
      if (others.some((other) => other !== entry && other?.id === entry.id)) return { error: kind === 'sections' ? 'duplicate-section' : 'duplicate-id', id: entry.id };
      const unknown = kind === 'sections' ? unknownFields(Object.fromEntries(Object.entries(set).filter(([, value]) => value !== null)), SECTION, 'a section').map((detail) => ({ detail })) : [];
      for (const name of kind === 'sections' ? Object.keys(set).filter((name) => SECTION[name]?.fields && set[name] !== null) : []) {
        for (const [index, item] of entry[name].entries()) {
          const bad = problem(item, SECTION[name].fields, false, current()?.page_schemes), had = (before[name] ?? []).find((old) => object(old) && old.id === item?.id);
          if (bad) return { error: 'invalid-item', kind: name, index, detail: bad };
          // A button is a command: no field add_button would refuse, unless that button already had it.
          const extra = Object.keys(item).find((field) => !Object.hasOwn(RECORD, field) && !(had && Object.hasOwn(had, field)));
          if (name === 'buttons' && extra) return { error: 'invalid-item', kind: name, index, detail: unknownFields({ [extra]: item[extra] }, RECORD, 'a button')[0] };
          if (name !== 'buttons') unknown.push(...unknownFields(item, SECTION[name].fields, 'this record').map((detail) => ({ kind: name, index, detail })));
        }
      }
      return { changed: { action: make ? 'added' : 'patched', kind: make ? 'section' : kind, [kind === 'sections' ? 'section' : 'id']: entry.id, record: entry, ...(make ? {} : { was: before }), ...(unknown.length ? { unknown } : {}) },
        accepted: (all) => {
          if (kind !== 'sections') return all[kind].some((item) => item.id === entry.id);
          const kept = all.space.find((item) => item.id === entry.id);
          return Boolean(kept) && Object.keys(set).filter((name) => SECTION[name]?.fields).every((name) => (name === 'buttons'
            ? (entry.buttons ?? []).every((button) => all.scripts.some((item) => item.id === button.id && item.section === entry.id)) : (kept[name]?.length ?? 0) === (entry[name]?.length ?? 0)));
        } };
    }, by);
  }
  // Reorder (W-E): a section to index in the file, or a space button to index in its section or, with to, in another one.
  function move({ section: key, id, to, index, hash }, by) {
    if (!words(key) || (id !== undefined && !string(id, 200)) || (to !== undefined && (id === undefined || !words(to))) || (index !== undefined && !(Number.isSafeInteger(index) && index >= 0))
      || (id === undefined && index === undefined)) return { error: 'request-refused', detail: 'section; index (0 is first); for a button id, and to for another section.' };
    return edit('space', hash, (data) => {
      const found = section(data, key);
      if (found.error) return found;
      const { entry, sections } = found;
      if (id === undefined) {
        if (index >= sections.length) return { error: 'request-refused', detail: 'index: 0 to ' + (sections.length - 1) };
        sections.splice(sections.indexOf(entry), 1); sections.splice(index, 0, entry);
        return { changed: { action: 'moved', kind: 'section', section: entry.id, index, order: sections.map((item) => item?.id) }, accepted: (all) => all.space.some((item) => item.id === entry.id) };
      }
      const into = to === undefined ? found : section(data, to);
      if (into.error) return into;
      const from = list(entry, 'buttons'), target = list(into.entry, 'buttons');
      if (!from || !target) return { error: 'not-a-list', detail: 'buttons is not a list' };
      const hits = from.filter((item) => item?.id === id);
      if (hits.length !== 1) return { error: hits.length ? 'duplicate-id' : 'unknown-id', id };
      from.splice(from.indexOf(hits[0]), 1);
      const at = index ?? target.length;
      if (at > target.length) return { error: 'request-refused', detail: 'index: 0 to ' + target.length };
      target.splice(at, 0, hits[0]);
      return { changed: { action: 'moved', kind: 'button', id, section: into.entry.id, index: at, order: target.map((item) => item?.id) },
        accepted: (all) => all.scripts.some((item) => item.id === id && item.section === into.entry.id) };
    }, by);
  }

  // A named choices list ("plans") is filled by Mission itself, so argRefusal checks the same values a run does.
  const lookup = async (id) => {
    const { registry, space } = await files(), item = merged(registry.content, space?.content).scripts.find((entry) => entry.id === id);
    return item && (await currentMission().named([item]))[0];
  };
  const tier = () => actor.getStore()?.tier ?? 0;
  // A call whose authority ended may do nothing, even after approval.
  const allowed = async (conversation, request, signal, minimum = 4) => {
    stillAuthorized();
    if (signal?.aborted || tier() === 0) return false;
    if (tier() >= minimum) return true;
    // Only a back lane calls as a chat that is not running (its front chat): nobody could see the ask, so it is refused as such.
    if (chat.front?.(conversation) && !['running', 'turn'].includes(chat.info(conversation)?.state)) throw Object.assign(new Error('front-stopped'), { code: 'front-stopped', detail: FRONT_NAME + ' is stopped, so the user cannot be asked here: ask_user instead.' });
    return await chat.approve(conversation, request, signal) && !signal?.aborted;
  };
  // A folder an agent names on another computer, or one a link on this one leads to: the user is asked with that path before P9
  // looks at it. Not for one inside the workspace or the chat's own folder, nor in Auto for one saved for the same use (scope).
  // there: the linked machine it is seen from. Gives the path to use, false for a no, or null for one that cannot be looked at.
  const looked = new Map(); // a yes to a look, kept 10 minutes: a call its agent gave up on is not asked about the look again
  const askFirst = async (conversation, folder, scope, signal, there) => {
    const own = [workspace, chat.info(conversation)?.folder];
    if (!there && inReach(folder, own)) {
      try { await checkLinks(folder, own); return folder; } catch (error) { if (!error.away) return null; folder = error.away; }
    }
    if (scope && tier() === 3 && chat.folderNamed(conversation, scope, folder)) return folder;
    if (climbs(folder)) throw Object.assign(new Error('request-refused'), { code: 'request-refused', detail: 'folder: write it without .., so the user sees where it leads.' });
    const key = JSON.stringify([conversation, scope, there, folder]), now = Date.now();
    for (const [k, until] of looked) if (until < now) looked.delete(k);
    if (looked.has(key)) return folder;
    const yes = await allowed(conversation, { toolCallId: 'p9-mcp-' + randomUUID(), kind: 'read', title: 'P9: look at the folder ' + quote(folder) + ' on another computer? The agent may have named it through a folder link. '
      + (there ? 'The linked machine ' + quote(there) + ' connects to it with the Windows account P9 uses there.' : 'This computer connects to it with your Windows account.') + ' Nothing is added or started yet.' }, signal);
    if (yes && tier() < 4) looked.set(key, Date.now() + 600_000);
    return yes ? folder : false;
  };
  async function runScript(conversation, { id, args }, signal) {
    const calledAt = Date.now(); // the ask and the run share one wait, under the agent's 60 s call limit
    if (chat.lock().on) return { error: 'agent-lock-on' };
    if (!string(id, 64) || (args !== undefined && !Array.isArray(args))) return { error: 'request-refused' };
    const settings = need(), item = await lookup(id);
    if (!item) return { error: 'unknown-id', id };
    // Mission's own argument rules, before the user is asked: a refused argument never reaches the approval prompt.
    if ((args ?? []).length > (item.args?.length ?? 0)) return { error: 'request-refused', reason: 'too many arguments' };
    const refused = (args ?? []).map((arg, index) => argRefusal(item, arg, index)).find(Boolean);
    if (refused) return { error: 'request-refused', reason: refused };
    const argv = (entry) => argvFor(entry, args ?? [], settings.scripts_root ?? workspace);
    const shown = argv(item).map(quote).join(' ');
    // The user approves exactly what this shows, so it is never cut: a command too long to read is refused instead.
    const title = 'P9 Mission Control: run ' + quote(id) + ' (' + quote(item.title) + '): ' + shown;
    if (tier() < 3 && title.length > 5000) return { error: 'request-refused', reason: 'the command is too long to show the user in full; run it from Mission Control' };
    if (!await allowed(conversation, { toolCallId: 'p9-mcp-' + randomUUID(), title, kind: 'execute' }, signal, 3)) return { error: 'not-allowed', detail: 'The user did not allow it.' };
    const { status: code, ...started } = await currentMission().run(id, { ...(args ? { args } : {}), confirm: true }, (target) =>
      sameJson(target.argv, argv(item)) && target.cwd === path.join(settings.scripts_root ?? workspace, item.cwd ?? '')
      && Boolean(target.item.terminal) === Boolean(item.terminal) && Boolean(target.item.detach) === Boolean(item.detach));
    if (!started.run) return started;
    const until = calledAt + WAIT_MS;
    let output;
    while (!(output = currentMission().output(started.run, 0)).done && Date.now() < until && !signal.aborted) await wait(250);
    const { status: ignored, ...result } = output;
    return { run: started.run, ...result, output: result.output.slice(-20000), ...(result.done ? {} : { detail: 'Still running: call status with run and from = next.' }) };
  }
  // A folder outside the workspace (threat model row M2-b): only after the user's yes in this chat, and the folder the
  // user saw is the one written, through the Settings route's writer. A file changed during the ask is not overwritten.
  async function allowFolder(conversation, { name, folder }, signal) {
    if (chat.lock().on) return { error: 'agent-lock-on' };
    if (!string(name, 64) || !ID.test(name) || !string(folder, 4096) || folder.includes('\0') || !path.isAbsolute(folder)) {
      return { error: 'request-refused', reason: 'name: 1 to 64 of a-z 0-9 -; folder: an absolute path' };
    }
    if (!settingsFile || !changeSettings) return { error: 'settings-missing' };
    const at = await askFirst(conversation, folder, 'notes:' + name, signal);
    if (at === null) return { error: 'folder-not-found', folder };
    if (!at) return { error: 'not-allowed', detail: 'The user did not allow it.' };
    folder = at;
    const real = await realpath(folder).catch(() => null);
    if (!real) return { error: 'folder-not-found', folder };
    if (isGuarded(real) || await rootRefused(real, { workspace, recovery, also: state ? [state] : [], loose: true }))
      return { error: 'root-refused', detail: 'P9 keeps this folder private. Use Project files or Recovery, or choose a project folder.' };
    const identify = async () => {
      if (await realpath(folder).catch(() => null) !== real) return null;
      const found = await stat(real, { bigint: true }).catch(() => null);
      return found?.isDirectory() ? [String(found.dev), String(found.ino)] : null;
    };
    const identity = await identify();
    if (!identity) return { error: 'folder-not-found', folder };
    const wide = await wideFolder(real, workspace);
    const scope = 'notes:' + name;
    const remembered = tier() === 3 && chat.folderConsent(conversation, scope, real, identity);
    let before, roots;
    try { before = await readText(settingsFile, 'utf8'); roots = parseSettings(before).notes_roots ?? {}; }
    catch (error) { return { ...unparsable(error), error: 'settings-invalid' }; }
    if (Object.hasOwn(roots, name)) return { error: 'name-taken', name, folder: roots[name] };
    if (Object.keys(roots).length >= 16) return { error: 'request-refused', reason: 'settings.notes_roots already has 16 folders' };
    // Threat model row M4-a: a checklist can write review and mark lines in a notes root, so the question says so.
    // Review #659 2: and the two writes Mission added since, so a yes covers what the user was told.
    const title = (wide ? 'Open all of ' + quote(real) + ' on ' + chat.machineName + '? P9 can show and change files throughout this folder. P9’s file views hide protected files. ' : '')
      + 'Let Mission list the folder ' + quote(real) + ', named ' + quote(name) + '. Mission reads it, a checklist in your space can change the review and mark lines of files in it, '
      + 'a Quick note can add new files of any type to it, and an Archive button can move a listed file into its archive subfolder and back. Nothing in it is replaced or deleted.';
    if (!remembered && tier() < 4 && title.length > 5000) return { error: 'request-refused', reason: 'the folder is too long to show the user in full' };
    if (!remembered && !await allowed(conversation, { toolCallId: 'p9-mcp-' + randomUUID(), title, kind: 'edit' }, signal)) return { error: 'not-allowed', detail: 'The user did not allow it.' };
    if (!sameJson(await identify(), identity)) return { error: 'changed-since-allowed', detail: 'The folder changed after the user allowed it. Pick it again.' };
    stillAuthorized();
    const saved = await changeSettings((disk, text) => text !== before ? { error: 'hash-conflict', detail: 'settings.json changed while the user was asked; nothing was added.' }
      : { ...disk, notes_roots: { ...disk.notes_roots, [name]: real } }, { name, root: real, identity });
    if (saved.error) return saved;
    if (tier() === 3) chat.folderConsent(conversation, scope, real, identity, true);
    return { name, folder: real, detail: 'Added to settings.notes_roots. Name it as root in a space folders item.' };
  }
  // A skill import that asks shows the staged SKILL.md and file list in full.
  async function readSkill(conversation, { name, file }) {
    if (!string(name, 64) || (file !== undefined && !string(file, 4096))) return { error: 'request-refused' };
    const info = chat.info(conversation);
    return info ? chat.projects.readSkill(info, name, file) : { error: 'unknown-chat' };
  }
  async function addSkill(conversation, { folder }, signal) {
    if (chat.lock().on) return { error: 'agent-lock-on' };
    if (!string(folder, 4096) || folder.includes('\0') || !path.isAbsolute(folder)) return { error: 'request-refused', reason: 'folder: an absolute path to a folder holding SKILL.md, or to one .md file' };
    const id = chat.info(conversation)?.project, project = id && await chat.projects.record(id);
    if (!project) return { error: 'no-project', detail: 'This chat is not in a project. Skills are added to a project; ask the user to move this chat into one.' };
    const at = await askFirst(conversation, folder, null, signal);
    if (at === null) return { error: 'skill-not-found', reason: 'a folder holding SKILL.md, or one .md file' };
    if (!at) return { error: 'not-allowed', detail: 'The user did not allow it.' };
    folder = at;
    // File protection's locked names and P9's own folders hold for an agent's source too, not only for the files under it,
    // so its ask cannot show what is in _private, .git, secrets or P9's state. The resolved path is what is copied. The
    // desktop's own Add skill is the user's pick and is not limited.
    const real = await realpath(folder).catch(() => null);
    if (real && (isGuarded(real) || real.split(path.sep).some((part) => part && lockedName(part)))) return { error: 'skill-refused', reason: 'it is in a folder File protection locks (_private, .git, secrets, .env, .p9-) or in P9\'s own folders' };
    const staged = await chat.projects.stageSkill(id, real ?? folder);
    if (staged.error) return staged;
    try {
      const title = 'P9: add the skill ' + quote(staged.name) + ' to the project ' + quote(project.name) + ' and switch it on, so its chats are told about it. '
        + 'Its files: ' + staged.files.map((f) => f.path + ' (' + f.size + ' bytes)').join(', ') + '. Its SKILL.md:\n\n' + staged.text;
      // Shown whole: the chat keeps an approval event whole up to 64 KB (chat.mjs MAX_EVENT), and only the user answers it.
      if (tier() < 4 && JSON.stringify(title).length > 60_000) return { error: 'request-refused', reason: 'SKILL.md and its file list are too long to show the user in full; ask the user to add it on the project page (Skills).' };
      if (!await allowed(conversation, { toolCallId: 'p9-mcp-' + randomUUID(), title, kind: 'edit' }, signal)) return { error: 'not-allowed', detail: 'The user did not allow it.' };
      if (chat.lock().on) return { error: 'agent-lock-on' };
      stillAuthorized();
      const done = await chat.projects.publishSkill(id, staged);
      return done.error ? done : { name: done.name, detail: 'Added and switched on. This chat\'s next message lists it; read it with read_skill.' };
    } finally { await chat.projects.dropStaged(staged); } // gone already once published
  }
  async function answerItem(conversation, { name, hash, answer }, signal) {
    if (chat.lock().on) return { error: 'agent-lock-on' };
    if (!string(name, 120) || !string(hash, 64) || !string(answer)) return { error: 'request-refused' };
    need();
    const title = 'P9 Mission Control: answer the needs-you item ' + quote(name) + ' with ' + quote(answer); // never cut: the answer is at most 4,000 characters
    if (!await allowed(conversation, { toolCallId: 'p9-mcp-' + randomUUID(), title, kind: 'edit' }, signal, 3)) return { error: 'not-allowed', detail: 'The user did not allow it.' };
    const { status: code, diskContent, content, conflict, ...result } = await currentMission().answer({ name, hash, answer });
    return result.kind === 'saved' ? { action: 'answered', name, hash: result.hash } : result.kind === 'conflict' ? { error: result.reason, name, diskHash: result.diskHash }
      : result.error ? result : { error: result.reason ?? 'save-failed', code: result.code };
  }

  const { ownerStart, ownerClose, ownerDone, ownerScripts, ownerPause, ownerResume, ownerSchedules, allSchedules, jobs, ownerAsks, limitResume, scriptSay, linkChats, ...delegateCalls } = createDelegate({ chat, allowed, askFirst, tier, usage, macros, github, links }); // ownerDone: the Sprint View's own click (not a tool)
  const calls = {
    ...delegateCalls,
    ...(macros && createMacroTools({ chat, macros, allowed, tier, jobs })),
    describe_mission: () => describeMission(),
    validate_registry: (args) => validate('registry', args.text),
    validate_space: (args) => validate('space', args.text),
    add_button: (args) => add('scripts', args.record, args.section, args.hash),
    add_app: (args) => add('apps', args.record, undefined, args.hash),
    add_page: (args) => add('pages', args.record, undefined, args.hash),
    // A title may repeat (W-C): the new section gets its own id, given or made from the title.
    add_section: ({ title, id, text, place, order, widgets, set, hash }) => {
      const record = { ...(id !== undefined ? { id } : {}), title, ...(text !== undefined ? { text } : {}), ...(place !== undefined ? { place } : {}), ...(order !== undefined ? { order } : {}), ...(widgets !== undefined ? { widgets } : {}) };
      const wrong = problem(record, SECTION);
      if (wrong) return { error: 'invalid-section', detail: wrong };
      const make = (data) => {
        const sections = list(data, 'sections');
        if (!sections) return { error: 'invalid-space' };
        // ids are unique among sections (M1); every section has one by now (edit() added any missing).
        const taken = new Set(sections.map((other) => other?.id));
        if (id !== undefined && taken.has(id)) return { error: 'duplicate-section', id, detail: 'Another section already has the id ' + id + '.' };
        const entry = { id: id ?? sectionId(record.title.trim(), taken), ...record };
        sections.push(entry);
        return { entry, sections };
      };
      // MC-6: with set, the new section gets the rest of its fields in this one write, checked as patch_section checks them.
      if (set !== undefined) return patch('sections', { key: title, set, hash, make });
      return edit('space', hash, (data) => { const made = make(data); if (made.error) return made;
        return { changed: { action: 'added', kind: 'section', record: made.entry }, accepted: (all) => all.space.some((item) => item.id === made.entry.id) }; });
    },
    set_section_items: ({ title, kind, items, hash }) => {
      if (!words(title) || !ITEM_KINDS.includes(kind) || !Array.isArray(items)) {
        return { error: 'request-refused', reason: 'title: a section id or title; kind: one of ' + ITEM_KINDS.join(', ') + '; items: a list' };
      }
      // Each item is checked before anything is written, so a javascript: link is named, not dropped. An unknown field is kept, as the parser
      // keeps it (W-F), and named in the reply so a typo shows.
      for (const [index, item] of items.entries()) {
        const wrong = problem(item, SECTION[kind].fields);
        if (wrong) return { error: 'invalid-item', kind, index, detail: wrong };
      }
      const unknown = items.flatMap((item, index) => unknownFields(item, SECTION[kind].fields, 'this record').map((detail) => ({ index, detail })));
      return edit('space', hash, (data) => {
        const found = section(data, title);
        if (found.error) return found;
        if (items.length) found.entry[kind] = items; else delete found.entry[kind];
        return { changed: { action: 'updated', kind, section: found.entry.id, items, ...(unknown.length ? { unknown } : {}) },
          accepted: (all) => (all.space.find((entry) => entry.id === found.entry.id)?.[kind]?.length ?? 0) === items.length };
      });
    },
    update_button: ({ id, section, ...rest }) => update('scripts', { key: id, section, ...rest }),
    update_app: ({ id, ...rest }) => update('apps', { key: id, ...rest }),
    update_page: ({ id, ...rest }) => update('pages', { key: id, ...rest }),
    update_section: ({ title, new_title: newTitle, ...rest }) => update('sections', { key: title, title: newTitle, ...rest }),
    remove_button: (args) => remove('scripts', args.id, args.section, args.hash),
    remove_app: (args) => remove('apps', args.id, undefined, args.hash),
    remove_page: (args) => remove('pages', args.id, undefined, args.hash),
    remove_section: ({ title, hash }) => {
      if (!words(title)) return { error: 'request-refused' };
      return edit('space', hash, (data) => {
        const found = section(data, title);
        if (found.error) return found;
        found.sections.splice(found.sections.indexOf(found.entry), 1);
        return { changed: { action: 'removed', kind: 'section', record: found.entry } };
      });
    },
    patch_section: ({ section: key, set, base, hash }) => patch('sections', { key, set, base, hash }),
    patch_item: ({ kind, id, section: where, set, base, hash }) => (['scripts', 'apps', 'pages'].includes(kind) ? patch(kind, { key: id, section: where, set, base, hash }) : { error: 'request-refused', detail: 'kind: scripts, apps or pages' }),
    preview_card: (args) => previewCard(args),
    move_section: ({ section: key, index, hash }) => (index === undefined ? { error: 'request-refused', detail: 'index: 0 is first' } : move({ section: key, index, hash })),
    move_button: ({ id, section: key, to, index, hash }) => (id === undefined ? { error: 'request-refused' } : move({ section: key, id, to, index, hash })),
    place_tile: (args) => placeTile(args),
    community_widget: (args) => communityWidget(args),
    set_section_view: (args) => setSectionView(args),
    show_layout: (args) => showLayout(args),
    run_script: (args, conversation, signal) => runScript(conversation, args, signal),
    allow_folder: (args, conversation, signal) => allowFolder(conversation, args, signal),
    read_skill: (args, conversation) => readSkill(conversation, args),
    add_skill: (args, conversation, signal) => addSkill(conversation, args, signal),
    list_needs_you: async () => { need(); return { items: (await currentMission().overview()).queue.map(({ name, title, age, hash, answerable, content }) => ({ name, title, age, hash, answerable, content })) }; },
    answer_needs_you: (args, conversation, signal) => answerItem(conversation, args, signal),
    status: (args) => {
      if (args.run === undefined) return status();
      if (!string(args.run, 64)) return { error: 'request-refused' };
      const { status: code, ...result } = currentMission().output(args.run, args.from);
      return result;
    },
    request_restart: ({ reason }, conversation) => {
      if (!string(reason, 500) || !reason.trim()) return { error: 'request-refused', detail: 'reason: 1 to 500 characters' };
      chat.restartRequest(conversation, reason.trim());
      return { asked: true, detail: 'The user sees your reason in this chat. Only the user restarts P9.' };
    },
    pin_card: async (args, conversation, signal) => {
      const data = card(args);
      if (data.error) return data;
      if (!await allowed(conversation, { toolCallId: 'p9-mcp-' + randomUUID(), title: 'Allow this action? Pin card ' + quote(data.title ?? data.id) + ' in this chat.', kind: 'edit' }, signal, 1))
        return { error: 'not-allowed', detail: 'The user did not allow it.' };
      stillAuthorized();
      chat.pin(conversation, data);
      return { pinned: data.id, detail: 'Shown above this chat\'s composer, on the desktop and the phone.' };
    },
    unpin_card: async ({ id }, conversation, signal) => {
      if (typeof id !== 'string' || !CARD_ID.test(id)) return { error: 'request-refused', detail: 'id: 1 to 64 of A-Z a-z 0-9 . _ -' };
      if (!await allowed(conversation, { toolCallId: 'p9-mcp-' + randomUUID(), title: 'Allow this action? Unpin card ' + quote(id) + ' in this chat.', kind: 'edit' }, signal, 1))
        return { error: 'not-allowed', detail: 'The user did not allow it.' };
      stillAuthorized();
      chat.unpin(conversation, id);
      return { unpinned: id };
    },
  };

  async function readResource(uri) {
    const json = (value) => JSON.stringify(value, null, 2);
    if (uri.startsWith('p9://schema/') && Object.hasOwn(SCHEMAS, uri.slice(12))) return json(SCHEMAS[uri.slice(12)]);
    if (uri === 'p9://status') return json(await status());
    if (uri === 'p9://settings') {
      let text;
      try { text = await readText(settingsFile, 'utf8'); } catch (error) { return json({ path: settingsFile ?? null, error: error.code === 'ENOENT' ? 'settings-missing' : 'unreadable' }); }
      try { parseSettings(text); return json({ path: settingsFile, text, ok: true }); }
      catch (error) { return json({ path: settingsFile, text, ok: false, ...unparsable(error), detail: error.detail ?? String(error.message).slice(0, 300) }); }
    }
    if (uri === 'p9://registry' || uri === 'p9://space') {
      // The space Mission shows (W-A), and path names its file.
      const settings = need(), { registry, space, file: where } = await files(settings), file = uri === 'p9://registry' ? registry : space;
      if (!file) return json({ path: where ?? null, ...(uri === 'p9://registry' ? { error: 'unreadable-registry' } : where ? missingSpace(where) : noSpace()) });
      let invalid;
      try { invalid = merged(registry.content, space?.content).invalid; } catch (error) { invalid = [unparsable(error)]; }
      return json({ path: uri === 'p9://registry' ? settings.registry : where, hash: file.hash, text: file.content, invalid });
    }
    if (uri === 'p9://daemon-log') {
      // Windows: the task's daemon.log, next to the state folder (install-windows.ps1). A Mac: the same file (launchd.mjs). Linux: the unit's journal.
      if (process.platform !== 'linux') return (await readText(path.join(state, '..', 'daemon.log'), 'utf8').catch(() => '')).split('\n').slice(-101).join('\n');
      try { return (await run('journalctl', ['--user', '-u', 'p9-foundation.service', '-n', '100', '-o', 'cat', '--no-pager'], { env: childEnv(), timeout: 5000 })).stdout; }
      catch { return ''; }
    }
    throw rpcError(-32002, 'Resource not found');
  }

  async function dispatch(conversation, method, params, signal) {
    const as = chat.laneOf(conversation) ?? conversation;
    if (method === 'initialize') {
      const linked = await chat.actionParent(conversation), frontLinked = as === conversation ? linked : await chat.actionParent(as);
      const initial = Math.min(chat.actionTier(conversation, linked), chat.actionTier(as, frontLinked));
      return { protocolVersion: VERSIONS.includes(params.protocolVersion) ? params.protocolVersion : VERSIONS[1], capabilities: { tools: {}, resources: {} },
        serverInfo: { name: 'p9', title: 'P9 Mission Control', version: pkg.version }, instructions: INSTRUCTIONS + '\nP9 policy now: ' + ['Read-only', 'Manual', 'Accept edits / Workspace access', 'Auto', 'Bypass'][initial] + '.' };
    }
    if (method === 'ping') return {};
    if (method === 'tools/list') return { tools: chat.front(as) ? FRONT_TOOLS : PLAIN_TOOLS };
    if (method === 'resources/list') return { resources: RESOURCES };
    if (method === 'resources/templates/list') return { resourceTemplates: [] };
    if (method === 'resources/read') {
      if (!string(params.uri, 200)) throw rpcError(-32602, 'Invalid params');
      const mimeType = RESOURCES.find((resource) => resource.uri === params.uri)?.mimeType ?? 'application/schema+json';
      return { contents: [{ uri: params.uri, mimeType, text: await readResource(params.uri) }] };
    }
    if (method === 'tools/call') {
      if (!Object.hasOwn(calls, params.name) || (SPRINT_ONLY.has(params.name) ? chat.front(as) : FRONT_ONLY.has(params.name) && !chat.front(as))) throw rpcError(-32602, 'Unknown tool');
      const args = object(params.arguments) ? params.arguments : {};
      let result;
      // A refusal is the tool's answer (isError), never a protocol error, so the agent reads its reason.
      const call = () => calls[params.name](args, as, signal, conversation);
      // Peer help (SECURITY.md § Delegate): while this chat's turn answers another chat's question, only the tools
      // that read run. A list of what may run, so a tool added later is refused until someone puts it here.
      if (chat.answering(conversation) && !ANSWERING.has(params.name)) {
        return { content: [{ type: 'text', text: JSON.stringify({ error: 'answer-only', detail: 'This turn answers another chat\'s question and is read-only: answer in your reply.' }, null, 2) }], isError: true };
      }
      // P9's keep-warm message asks for no tool; one called anyway does nothing.
      if (chat.warmTool?.(conversation)) {
        return { content: [{ type: 'text', text: JSON.stringify({ error: 'keep-warm', detail: 'This is P9\'s keep-warm message: use no tools, reply only: ok.' }, null, 2) }], isError: true };
      }
      try {
        // Agent lock keeps the existing local emergency stop. Delegate will not archive in this case.
        const lockedStop = params.name === 'stop_chat' && chat.lock().on && args.machine === undefined && Boolean(chat.info(args.chat));
        const reads = ANSWERING.has(params.name) || OWNER_REQUESTS.has(params.name) || READ_TOOLS.has(params.name);
        const sameSession = chat.actionAuthority(conversation);
        const linked = reads || lockedStop ? null : await chat.actionParent(conversation);
        const frontLinked = as === conversation ? linked : reads || lockedStop ? null : await chat.actionParent(as);
        const contextTier = () => Math.min(chat.actionTier(conversation, linked), chat.actionTier(as, frontLinked));
        const initial = contextTier();
        const inherited = authority.getStore();
        if (!reads && !lockedStop && initial === 0) {
          result = chat.lock().on
            ? { error: 'agent-lock-on', detail: 'Agent lock is on. Ask the user to make this change in P9.' }
            : { error: 'read-only', detail: 'This chat can only read. Ask the user to make this change in P9.' };
        } else {
          const authorized = () => inherited?.() !== false && (reads || sameSession() && contextTier() >= initial);
          if (params.name === 'send_chat') {
            // A queued message carries its accepted mode beyond the call. Check for a later lock or narrower sender.
            const providerTier = () => Math.min(chat.providerCeiling(conversation, linked), chat.providerCeiling(as, frontLinked));
            const queuedTier = providerTier();
            authorized.afterPromptAccepted = () => !chat.lock().on && (!chat.info(conversation) || providerTier() >= queuedTier);
          }
          if (params.name === 'open_chat') {
            // Only the initial brief accepted by the worker outlives the caller's turn.
            const providerTier = () => Math.min(chat.providerCeiling(conversation, linked), chat.providerCeiling(as, frontLinked));
            const acceptedTier = providerTier();
            authorized.afterBriefAccepted = () => inherited?.() !== false && !chat.lock().on
              && Boolean(chat.info(conversation)) && providerTier() >= acceptedTier;
            // The /goal P9 sends when that brief's turn ends (delegate.mjs) goes by the same check, and not after a Stop of the
            // calling chat. why: what stands in its way, for the note, or null.
            // A Stop that came just before the call, in a turn that is still ending, counts too.
            const callers = [...new Set([conversation, as])], cuts = callers.map((id) => chat.cuts(id)), cutting = callers.some((id) => chat.cutting(id));
            const stopped = () => cutting || callers.some((id, i) => chat.cuts(id) !== cuts[i]);
            const why = () => (chat.lock().on ? 'the agent lock is on'
              : callers.some((id) => !chat.info(id) || chat.info(id).archived) ? 'this chat is archived or gone'
                : stopped() ? 'you were stopped'
                  : providerTier() < acceptedTier ? 'your mode is narrower than when you started it, or a setting is still being applied' : inherited?.() === false ? 'session-ended' : null);
            const afterBriefEnded = () => why() === null;
            // A setting of the caller's that is still being applied reads as the narrowest mode: settled waits for it.
            const settled = () => Promise.all(callers.map((id) => chat.actionParent(id)));
            authorized.afterBriefEnded = Object.assign(afterBriefEnded, { afterBriefAccepted: afterBriefEnded, why, stopped, settled });
          }
          const invoke = () => {
            if (args.space === undefined || !SPACE_TOOLS.has(params.name)) return call();
            return args.space === '' || draftAt(drafts, args.space) ? drafting.run(args.space, call) : badName();
          };
          if (!reads && !authorized()) throw new Error('session-ended');
          result = await authority.run(authorized, () => actor.run({ tier: initial, conversation: as, signal }, invoke));
        }
      }
      catch (error) { result = { error: error.code ?? error.message ?? 'failed', ...(error.detail && { detail: error.detail }) }; }
      return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }], isError: Boolean(result.error) };
    }
    throw rpcError(-32601, 'Method not found');
  }

  // One JSON-RPC message from conversation's relay: the reply, or null for a notification. signal ends with the HTTP request.
  async function handle(conversation, message, signal) {
    if (!object(message) || message.jsonrpc !== '2.0') return { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid Request' } };
    const { id, method } = message, params = object(message.params) ? message.params : {};
    if (typeof method !== 'string') return null; // a response: this server never sends requests
    if (id === undefined || id === null) {
      if (method === 'notifications/cancelled') inflight.get(conversation + '\0' + JSON.stringify(params.requestId))?.abort();
      return null;
    }
    if (!(typeof id === 'string' || Number.isSafeInteger(id))) return { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid Request' } };
    const key = conversation + '\0' + JSON.stringify(id), controller = new AbortController();
    inflight.set(key, controller);
    // A dropped or cancelled call fails the same last-moment check a revoked phone does (authority.mjs): Mission's launch and
    // guarded save and the settings writer call stillAuthorized() right before they act, so a call ended meanwhile acts on nothing.
    const ended = AbortSignal.any([signal, controller.signal]);
    try { return { jsonrpc: '2.0', id, result: await authority.run(() => !ended.aborted, () => dispatch(conversation, method, params, ended)) }; }
    catch (error) { return { jsonrpc: '2.0', id, error: error.rpc ?? { code: -32603, message: String(error.message ?? 'Internal error').slice(0, 200) } }; }
    finally { if (inflight.get(key) === controller) inflight.delete(key); }
  }

  // preview_card (#5): the card's own file, read as the page reads it, with the sample data set before its scripts run and sent as the
  // p9data event once it has loaded, as the page does after each run. The size it gets on the page is said beside it.
  async function previewCard({ id, data }) {
    if (!words(id)) return { error: 'request-refused', detail: 'id: the card\'s id' };
    const { space, file } = await files();
    if (!space) return file ? missingSpace(file) : noSpace();
    let all;
    try { all = parseSpace(space.content); } catch (error) { return { file, ...unparsable(error) }; }
    const where = all.sections.find((entry) => (entry.cards ?? []).some((item) => item.id === id)), card = where?.cards.find((item) => item.id === id);
    if (!card) return { error: 'unknown-id', id, file };
    let html;
    // Review 3 L2: read as the page reads it (P11).
    try { html = (await readFile(workspace, card.html, { space: true })).content; } catch { return { error: 'not-found', detail: 'The card file ' + card.html + ' was not found in the workspace.', file }; }
    if (Buffer.byteLength(html) > CARD_BYTES) return { error: 'too-big', detail: 'The card file ' + card.html + ' is over 256 KiB.', file };
    const json = data === undefined ? 'undefined' : JSON.stringify(data).replace(/</g, '\\u003c');
    const head = `<script>window.p9data = ${json}; addEventListener('load', () => { if (window.p9data !== undefined) dispatchEvent(new CustomEvent('p9data', { detail: window.p9data })); });</script>`;
    return { id, title: card.title, section: where.id, file, html: card.html, frame: card.frame !== false,
      size: 'On the page the card is as wide as its section (a column or the section\'s window) and as tall as its content, 60 to 720 px; a page sized to 100vh grows to 720.'
        + (card.frame === false ? ' frame is false, so it draws with no box or title of its own.' : ' It draws in a box under its title.'),
      document: head + html };
  }
  return { handle, update, patch, move, saveBoard, ownerStart, ownerClose, ownerDone, ownerScripts, ownerPause, ownerResume, ownerSchedules, allSchedules, jobs, ownerAsks, limitResume, scriptSay, linkChats };
}
