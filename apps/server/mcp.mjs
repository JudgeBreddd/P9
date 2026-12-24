// The P9 MCP server: Mission Control's schemas, files and buttons for the agent of one P9 chat.
// The adapter starts mcp-relay.mjs (chat.mjs hands it over in ACP's mcpServers), which carries each stdio line to
// POST /mcp with that chat's token; the token says which chat is calling. Writes go through the same guarded save,
// parsers and File protection as the desktop; the agent lock turns every write off; running a script or answering a
// needs-you item asks the user in the chat first.
// ponytail: MCP by hand (JSON-RPC, tools and resources only, no SDK in the daemon); the SDK if P9 needs more of the protocol.
import { FRONT_NAME } from './agents.mjs';
import { DELEGATE_TOOLS, createDelegate } from './delegate.mjs';
import { MACRO_TOOLS, createMacroTools, quote } from './macro-tools.mjs';
import { readFile as readText, open, mkdir, lstat, chmod, realpath } from 'node:fs/promises';
import { constants } from 'node:fs';
import { execFile } from 'node:child_process';
import { isDeepStrictEqual, promisify } from 'node:util';
import { randomUUID } from 'node:crypto';
import { AsyncLocalStorage } from 'node:async_hooks';
import { authority, stillAuthorized } from './authority.mjs';
import path from 'node:path';
import { readFile, guardedSave, createFile, isGuarded, lockedName } from '../../packages/files/index.mjs';
import { parseSettings, parseRegistry, parseSpace, combine, argvFor, argRefusal, stripBom, rootRefused, withIds, dropRetired, spaceAt, draftAt, spaceFile, fileId } from './mission.mjs';
import { problem, unknownFields, jsonSchema, describeMission, sectionId, SCHEMAS, RECORD, PAGE, SECTION, WIDGETS, PLACES, SPACE_FILE, CARD_BYTES, ID, SPACES_DIR, SPACE_NAME_RULE, spaceName, BOARD, BOARD_KEYS, BOARD_VIEWS, boardKey, boardProblem, boardNameKey, activeOnly, between, isBand, pickedText, str, COMMUNITY } from './mission-fields.mjs';
import { childEnv } from './child-env.mjs';
import { Refusal, onRefusal, refusal } from './routes.mjs';
import { count, digest, flag, matching, maybe, object, oneOf, orNull, text, upTo } from '../desktop/route.mjs';
import { card, KINDS, MAX_TEXT, CARD_ID } from './artifacts.mjs';
import pkg from '../../package.json' with { type: 'json' };
import BUILT_IN from '../../community/widgets/built-in.json' with { type: 'json' };

const run = promisify(execFile);
const VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
// Under Codex's 60 s MCP tool timeout: a longer run is followed with status.
const WAIT_MS = 45_000;
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const rpcError = (code, message) => Object.assign(new Error(message), { rpc: { code, message } });
// A refusal is thrown from anywhere in a call and is that call's answer. more: its detail, or its other fields.
const fail = (answer) => { throw new Refusal(answer); };
const no = (error, more) => fail({ error, ...(text(more) ? { detail: more } : more) });
const must = (ok, more) => { if (!ok) no('request-refused', more); };
const bare = ({ status, ...result }) => result; // a result without its HTTP status
const given = (fields) => Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined));
const isView = oneOf(...BOARD_VIEWS);

export const INSTRUCTIONS = 'P9 Mission Control, for this chat. Call describe_mission before building the space (it also reads as p9://schema/space; the registry\'s is p9://schema/registry), '
  + 'and dry-run a whole file with validate_registry or validate_space. Every write tool says what changed and returns the file\'s new '
  + 'hash; pass it back as hash so a file changed meanwhile is reported instead of overwritten. Writes are refused while the agent lock '
  + 'is on, and the registry and space are read-only while File protection is on. run_script, run_macro, answer_needs_you and allow_folder ask the user in this '
  + 'chat first, except in Unrestricted mode (agent lock and File protection both off), where they run without asking; add_skill always asks. request_restart only asks the user; nothing restarts. To show the user a visual (a chart, a table, a diagram, a page), put it in a fenced '
  + 'block whose info string is "<type> artifact [panel|pinned|full] [title]" (type: html, svg, mermaid, jsx, markdown, or any code '
  + 'language). With no placement word, the default, it draws inline at full width where the block sits in your reply; panel, pinned and full open it beside the chat. '
  + 'Use one for numbers, comparisons, timelines and tables of more than a few rows. It runs sandboxed with no network. P9 gives it its theme: '
  + 'use var(--p9-text), --p9-muted, --p9-line, --p9-blue (what matters), --p9-good and --p9-bad, not your own colours; tables come styled, '
  + 'and a td with data-num aligns right. For charts in html, add <script src="p9:charts"></script> and use window.d3 (line, bar, area, heatmap); '
  + 'plain SVG is fine for a simple one. To show a local picture in html, give <img> its absolute path: a PNG, JPEG, GIF or WebP '
  + 'up to 5 MB under the chat\'s real folder, its temp folder or its attachments, copied when the turn ends. '
  + 'React may import only react and react-dom. A visual that throws shows its error, '
  + 'and the error comes back to you as one message; the user\'s comments come back as one message too.';

const hashField = str('The file\'s hash from a resource read or the last write. A file changed since is reported as hash-conflict, not overwritten.');
const sectionName = 'A space section: its id, or its title while only one section has it (two with the same title are named by id).';
const sectionField = str(sectionName + ' Without it the button goes to (or comes from) the registry\'s scripts.');
const placeField = str('Where it draws on the desktop page: ' + PLACES.join(', ') + '. tile (the default) is a top-row tile; col1 to col6 draws it open in that column (span, set with patch_section, sets the column\'s width).');
const orderField = { type: 'array', items: str(), maxItems: 32, description: SECTION.order.doc };
const widgetsField = { type: 'array', items: { type: 'string', enum: WIDGETS }, maxItems: WIDGETS.length, description: SECTION.widgets.doc };
const iconField = str(RECORD.icon.doc + ' An empty string removes it.');
const cardIdField = str('Your name for the card, like status or todo: 1 to 64 of A-Z a-z 0-9 . _ -');
const input = (properties, required = []) => ({ type: 'object', properties, required, additionalProperties: false });
// The space argument: a named scratch space to write instead of the live one.
const spaceField = str('Optional. Without it a tool reads and writes the space Mission shows (the main space, or the scratch space '
  + 'settings.space_name names); every reply names the file. A name (' + SPACE_NAME_RULE + ') writes that scratch space instead, made on the first write; '
  + '"" writes the main space while a scratch space is shown.');
const newLayout = (name) => ({ name, items: {}, hidden: [], sections: [] });
const newBoard = () => ({ active: 'Main', layouts: [newLayout('Main')] }); // a space's first board
const inSpace = { space: spaceField, hash: hashField };
const setField = { type: 'object', description: 'The fields to write, by name, each to its new value; null removes one. Checked by the same tables as the file (describe_mission).' };
// A save racing another edit (the desktop form, or an agent that read the file a while ago): with base, a changed file is no reason to refuse.
const baseField = { type: 'object', description: 'Optional, with hash: each field of set as it was when you read the record (null or left out: it had none). If the file changed since hash, '
  + 'the write still goes ahead when every one of these fields is still as it was (another edit changed only other things); otherwise it is refused as hash-conflict, naming the fields that changed.' };
// The section items an agent sets as a whole list: every SECTION list of records with an example except buttons, which
// have their own tools. A new item type with fields and an example joins this tool with nothing else to change.
const ITEM_KINDS = Object.keys(SECTION).filter((key) => SECTION[key].fields && SECTION[key].example !== undefined && key !== 'buttons' && key !== 'widget');
export const TOOLS = [
  ['describe_mission', 'How to build the Mission space: its format, an example of every item type, and the templates. Reads nothing of yours.', input({})],
  ['validate_registry', 'Dry-run a registry file with Mission Control\'s own parser (the current space included, for IDs shared between them). Nothing is written.',
    input({ text: str('The whole registry JSON. Default: the file on disk.') })],
  ['validate_space', 'Dry-run a space file with Mission Control\'s own parser (the current registry included). Nothing is written.',
    input({ text: str('The whole space JSON. Default: the file on disk.'), space: str('Optional. Check this scratch space\'s file ("" the main space\'s) instead of the space Mission shows.') })],
  ['add_button', 'Add a script button to the registry, or to a space section. Refused if Mission Control would drop it.',
    input({ record: jsonSchema(RECORD, {}, true), section: sectionField, ...inSpace }, ['record'])],
  ['add_app', 'Add an app to the registry.', input({ record: jsonSchema(RECORD, {}, true), hash: hashField }, ['record'])],
  ['add_page', 'Add a link to the registry.', input({ record: jsonSchema(PAGE, {}, true), hash: hashField }, ['record'])],
  ['add_section', 'Add a section to the space. set (as patch_section takes it) gives it any other fields in the same write: icon, widget, buttons, cards, data and the rest, so a section is one write.', input({ title: str(), id: str(SECTION.id.doc), text: str(), place: placeField, order: orderField, widgets: widgetsField, set: { ...setField, description: 'Optional: any other fields of the section, checked as patch_section checks them (MC-6).' }, ...inSpace }, ['title'])],
  ['update_button', 'Change a script button\'s title or icon in the registry, or in a space section. icon "" removes the icon.',
    input({ id: str(), section: sectionField, title: str(), icon: iconField,
      move_to: str('Move the button (with section, its current section) into this space section (its id, or a title only one section has), in one write, so nothing points at a missing ID in between.'),
      ...inSpace }, ['id'])],
  ['update_app', 'Change an app\'s title or icon. icon "" removes the icon.', input({ id: str(), title: str(), icon: iconField, hash: hashField }, ['id'])],
  ['update_page', 'Change a link\'s title or icon. icon "" removes the icon.', input({ id: str(), title: str(), icon: iconField, hash: hashField }, ['id'])],
  ['update_section', 'Change a space section: rename it (new_title), change its icon, draw one of P9\'s built-in panels as it (widget) or inside it (widgets), place it on the page (place), '
    + 'set the order of its parts (order), show registry entries in it (refs) or show a notes folder (notes). "" or [] removes a field.',
    input({ title: str(sectionName), new_title: str(), icon: iconField,
      text: str('The paragraph under the heading. "" removes it.'),
      widget: str('One of ' + WIDGETS.join(', ') + '. "" removes it.'),
      place: { ...placeField, description: placeField.description + ' "" removes it.' },
      refs: { type: 'array', items: str(), description: 'IDs of registry scripts, apps or pages (read them from p9://registry) or of space buttons, at most 64. [] removes them.' },
      notes: str('A key of settings.notes_roots (allow_folder asks the user to add one), never a path. "" removes it.'),
      order: { ...orderField, description: orderField.description + ' [] removes it.' }, widgets: { ...widgetsField, description: widgetsField.description + ' [] removes them.' },
      ...inSpace }, ['title'])],
  ['remove_button', 'Remove a script button by ID from the registry, or from a space section.', input({ id: str(), section: sectionField, ...inSpace }, ['id'])],
  ['remove_app', 'Remove an app by ID.', input({ id: str(), hash: hashField }, ['id'])],
  ['remove_page', 'Remove a link by ID.', input({ id: str(), hash: hashField }, ['id'])],
  ['remove_section', 'Remove a space section and everything in it, by id (or a title only one section has).', input({ title: str(sectionName), ...inSpace }, ['title'])],
  ['allow_folder', 'Ask the user, in this chat, to let Mission Control list a folder outside the workspace: read-only, except that a space checklist can change review and mark lines in it, a section\'s Quick note can add new files of any type to it, and a folders list with archive can move a listed file into its archive subfolder and back (nothing is replaced or deleted). On yes it is added to settings.notes_roots '
    + 'as name: use name as a space folders item\'s root, or as a section\'s notes. A folder holding the workspace, the home folder or P9\'s own files is refused.',
    input({ name: str('The root\'s name: 1 to 64 of a-z 0-9 -, starting with a letter or digit, not already in settings.notes_roots.'),
      folder: str('The folder, as an absolute path.') }, ['name', 'folder'])],
  ['set_section_items', 'Replace one kind of item in a space section with this list ([] removes them): ' + ITEM_KINDS.join(', ')
    + '. describe_mission gives each kind\'s fields and an example (a card or data tile with frame false draws without its own box). A field P9 does not know is kept and named in the reply. '
    + 'A data tile runs only after the user answers Allow on it in Mission.',
    input({ title: str(sectionName), kind: { type: 'string', enum: ITEM_KINDS },
      items: { type: 'array', items: { type: 'object' } }, ...inSpace }, ['title', 'kind', 'items'])],
  ['patch_section', 'Set any fields of a space section in one write (null removes one): every field of describe_mission, quick_note and id included, and its item lists whole. '
    + 'A field P9 does not know is kept and named in the reply.', input({ section: str(sectionName), set: setField, base: baseField, ...inSpace }, ['section', 'set'])],
  ['patch_item', 'Set any fields of a script button, app or page in one write (null removes one), as add_button, add_app and add_page check them. A button in a space section needs section.',
    input({ kind: { type: 'string', enum: ['scripts', 'apps', 'pages'] }, id: str(), section: sectionField, set: setField, base: baseField, ...inSpace }, ['kind', 'id', 'set'])],
  ['preview_card', 'How a space card looks (#5): its HTML file with sample data put in as window.p9data and the p9data event, as one HTML document. Show it to the user in a fenced block whose info string is '
    + '"html artifact panel <title>": the artifact frame is the same sandbox the card runs in. Reads the card\'s file; runs nothing.',
    input({ id: str('The card\'s id in the space.'), data: { description: 'Optional sample JSON, as the card\'s script would print it. Without it window.p9data is undefined, as before the first run.' },
      space: spaceField }, ['id'])],
  ['move_section', 'Move a space section to a place in the file\'s order: index 0 is first. The page draws its tiles and columns in this order.',
    input({ section: str(sectionName), index: { type: 'integer', minimum: 0 }, ...inSpace }, ['section', 'index'])],
  ['move_button', 'Move a space button to index within its section (0 is first), or into another section with to (at index, default last).',
    input({ id: str(), section: str('The button\'s section. ' + sectionName), to: str('The section to move it into. ' + sectionName),
      index: { type: 'integer', minimum: 0 }, ...inSpace }, ['id', 'section'])],
  ['place_tile', 'Move, size or hide one tile of the Bento board, kept in the space\'s board field (#661). The board is ' + BOARD.columns + ' columns wide; x and y count from the top left. '
    + 'A tile is named by its key: ' + BOARD_KEYS + '. The first call on a space with no board makes one, with a layout named Main; every tile not placed keeps the place Bento gives it. '
    + 'A layout named that is not there yet is added. Bento moves a tile that overlaps another down when it draws. '
    + 'view sets how the tile shows on this layout (min one line, norm its place\'s size, exp wide and as tall as its content; null follows its section); min_w is its width while min. Both are kept in the layout\'s views field.',
    input({ tile: str('The tile\'s key, like section:ops or p9:waiting.'), layout: str('The layout\'s name. Default: the one shown.'),
      x: { type: 'integer', minimum: 0 }, y: { type: 'integer', minimum: 0 }, w: { type: 'integer', minimum: 1 }, h: { type: 'integer', minimum: 1 },
      hidden: { type: 'boolean', description: 'true takes the tile off this layout, false puts it back.' },
      section: { type: ['string', 'null'], description: 'The board section it sits in: main or s1, s2, ... of this layout; null takes it out of one.' },
      view: { type: ['string', 'null'], enum: [...BOARD_VIEWS, null], description: 'The tile\'s own view on this layout; null drops it, so the tile follows its section\'s view.' },
      min_w: { type: ['integer', 'null'], minimum: 1, maximum: BOARD.columns, description: 'The tile\'s width while its view is min; null goes back to the default width.' }, ...inSpace }, ['tile'])],
  ['community_widget', 'Install a community widget (community/widgets/<slug> on P9\'s main, read from GitHub) into the space\'s board pins field, or take one out with remove. '
    + 'Install keeps main\'s copy at its current commit, replacing an older one; a widget that comes with P9 keeps its own copy, as Bento\'s Add does, unless update is true. '
    + 'The widget\'s tile key is ' + COMMUNITY.key + '<slug>, and place_tile puts it on a layout. remove drops the copy and the tile from every layout (a widget that comes with P9 goes back to Bento\'s Add panel).',
    input({ slug: str('The widget\'s folder name under community/widgets.'), remove: { type: 'boolean' },
      update: { type: 'boolean', description: 'For a widget that comes with P9: take main\'s copy instead of its own (Bento\'s Update).' }, ...inSpace }, ['slug'])],
  ['set_section_view', 'Fold, open or size one board section of a layout of the Bento board, as the board\'s own fold button and section view do. folded: true folds the section '
    + '(its tiles hidden under its title), false opens it (sections[].folded). view sets how its tiles show: min one line each, norm their place\'s size, exp wide and as tall '
    + 'as their content (views.secs); a tile\'s own view (place_tile view) wins over its section\'s. Give view, folded or both. The layout must be on the board.',
    input({ section: str('The board section: main or s1, s2, ... of this layout. Folding needs one listed in the layout\'s sections.'),
      view: { type: ['string', 'null'], enum: [...BOARD_VIEWS, null], description: 'How the section\'s tiles show: min, norm or exp; null or norm goes back to the default (norm).' },
      folded: { type: 'boolean', description: 'true folds the section, false opens it.' },
      layout: str('The layout\'s name, one already on the board. Default: the one shown.'), ...inSpace }, ['section'])],
  ['show_layout', 'Show one layout of the Bento board, as its layout pills do (the board\'s active field). It changes nothing else, so it works with File protection on.',
    input({ layout: str('The layout\'s name, one already on the board.'), ...inSpace }, ['layout'])],
  ['run_script', 'Run a Mission Control script or space button by ID, after the user allows it in this chat. Waits up to 45 s; follow a longer run with status.',
    input({ id: str(), args: { type: 'array', items: str(), maxItems: 4, description: 'The values for the script\'s args, in order.' } }, ['id'])],
  ['list_needs_you', 'The needs-you items waiting for the user, with each one\'s hash and whether it has an empty answer line.', input({})],
  ['answer_needs_you', 'Write an answer on a needs-you item\'s empty "A." line, after the user allows it in this chat.',
    input({ name: str('The item\'s file name, like project.md.'), hash: str('From list_needs_you.'),
      answer: str('One line, at most 4000 characters.') }, ['name', 'hash', 'answer'])],
  ['status', 'P9\'s state (agent lock, File protection, settings, what Mission Control holds), or with run, a script run\'s output.',
    input({ run: str('A run ID from run_script.'), from: { type: 'integer', minimum: 0, description: 'Output offset: the last call\'s next.' } })],
  ['request_restart', 'Ask the user to restart P9 (after a settings change, say). Shows your reason in the chat; only the user restarts P9.',
    input({ reason: { type: 'string', maxLength: 500 } }, ['reason'])],
  ['pin_card', 'Pin a card above the composer of this chat, for the user to keep in view: Markdown, a checklist (- [ ] and - [x] items) or a table (GitHub '
    + 'Markdown). The same id replaces that card in place. Text only, at most 8 KB; HTML shows as text, a link as its text, an image as its alt text.',
    input({ id: cardIdField, kind: { type: 'string', enum: KINDS }, text: str('Markdown, at most ' + MAX_TEXT + ' bytes of UTF-8.') }, ['id', 'kind', 'text'])],
  ['unpin_card', 'Remove a card pinned in this chat.', input({ id: cardIdField }, ['id'])],
  // Skills (SECURITY.md § Skills).
  ['read_skill', 'Read one of the skills this chat\'s project note lists under Skills: its SKILL.md, or with file one of its files, and its folder (run its scripts from there under the chat\'s normal approvals). '
    + 'Read a skill when the work calls for it, then follow it. Do not read skills the work does not need.',
    input({ name: str('A skill name from the Skills list.'), file: str('A path inside the skill, as its files list gives it, like scripts/run.sh. Without it, SKILL.md.') }, ['name'])],
  ['add_skill', 'Add a skill to this chat\'s project and switch it on, after the user reads it and allows it in this chat (asked every time, Unrestricted too). '
    + 'folder: a folder you prepared holding SKILL.md (front matter with name: and description:, then the instructions) and any files it needs, or one .md file. P9 copies it; later changes to your folder do not reach the copy. '
    + 'Do not add a skill the user did not ask for or agree to when you offered it.',
    input({ folder: str('An absolute path: a folder holding SKILL.md, or one .md file.') }, ['folder'])],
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
// What went wrong, as an answer: a refusal is one already; anything else is a text that would not parse.
const unparsable = (error) => error.answer ?? { error: error instanceof SyntaxError ? 'invalid-json' : error.message, detail: error.detail ?? String(error.message).slice(0, 300) };
// What read gives, or a refusal in the words given for it.
const parsed = (read, words = unparsable) => { try { return read(); } catch (error) { return fail(words(error)); } };
const record = (content) => { const data = JSON.parse(stripBom(content)); return object(data) ? data : no('invalid-registry'); };
// A space's text through parse, or its state in words: what is wrong, then what to do. subject: "The space file <path>" or "The text".
const spaceFrom = (subject, content, parse) => {
  if (!content.trim()) no('empty-space-file', subject + ' is empty. A space is a JSON object such as {"sections": []}; describe_mission shows the format.');
  return parsed(() => parse(content), (error) => (error instanceof SyntaxError
    ? { error: 'invalid-json', detail: subject + ' is not valid JSON (' + String(error.message).slice(0, 200) + '). validate_space checks a whole text before you write it.' }
    : { error: 'invalid-space', detail: subject + ' is JSON but not a space: it must be an object with a "sections" list, such as {"sections": []}.' }));
};
const there = (file) => lstat(file).catch(() => null);
const realOf = (folder) => realpath(folder).catch(() => null);
const isFolder = (value) => upTo(4096)(value) && !value.includes('\0') && path.isAbsolute(value);

// The tools that take a space, each run on the one it names.
const SPACE_TOOLS = new Set(TOOLS.filter((tool) => tool.inputSchema.properties.space).map((tool) => tool.name));
// A front chat runs workers, not sprints, so the sprint tools are hidden from it and refused.
const SPRINT_ONLY = new Set(TOOLS.map((t) => t.name).filter((name) => name.includes('sprint') || ['ready', 'verdict', 'set_rules'].includes(name)));
const FRONT_TOOLS = TOOLS.filter((t) => !SPRINT_ONLY.has(t.name));
// The ledger is the front chat's own: hidden from and refused to every other chat.
const FRONT_ONLY = new Set(['ledger', 'hands_off', 'pass_ask', 'worker_goal']), PLAIN_TOOLS = TOOLS.filter((t) => !FRONT_ONLY.has(t.name));
// The tools a turn that answers another chat's question may call: a list, so a tool added later is refused until someone puts it here.
const ANSWERING = new Set(['describe_mission', 'status', 'validate_registry', 'validate_space', 'list_chats', 'list_providers', 'plan_usage', 'read_chat', 'wait_chat', 'list_macros', 'read_skill']);

// useSpace(file): records file as settings.space (server.mjs, through the settings save queue).
export function createMcp({ workspace, recovery, state, settingsFile, settings: current, mission: currentMission, chat, readOnly, protection, useSpace, changeSettings, usage, macros, community }) {
  const inflight = new Map(); // conversation + request ID -> AbortController, for notifications/cancelled

  const need = () => current() ?? no('settings-missing');
  const unlocked = () => { if (chat.lock().on) no('agent-lock-on', 'The agent lock is on: the user turns it off on the desktop.'); };
  // File protection's answer to a write.
  const guarded = (what = 'makes and writes no space file') => ({ error: 'registry-read-only', detail: 'File protection is on: P9 ' + what + ' then. The user turns it off on the desktop.' });
  const drafts = settingsFile ? path.join(path.dirname(settingsFile), SPACES_DIR) : null;
  // Where P9 makes the space when settings names none: beside settings.json.
  const defaultSpace = settingsFile ? path.join(path.dirname(settingsFile), SPACE_FILE) : null;
  const drafting = new AsyncLocalStorage();
  // The space a call reads and writes: its space argument ("" the main space), else the one Mission shows (settings.space_name).
  const shown = () => drafting.getStore() ?? current()?.space_name ?? '';
  const badName = () => must(false, 'space: ' + SPACE_NAME_RULE + ', or "" for the main space.');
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
    const set = current(), result = { version: pkg.version, agentLock: chat.lock().on, fileProtection: protection(), settings, missionControl: set ? 'on' : 'off' };
    if (!set) return result;
    result.space = spaceFile(set, drafts) ?? 'no space file yet: the first add_section creates one';
    result.spaceName = set.space_name;
    try { const { registry, space } = await files(set, set.space_name ?? ''); result.mission = counts(merged(registry.content, space?.content)); }
    catch (error) { result.mission = unparsable(error); }
    return result;
  }

  const noSpace = () => ({ error: 'no-space-file', detail: 'There is no space file yet. ' + (defaultSpace && useSpace
    ? 'The first add_section creates ' + defaultSpace + ' and names it in settings.' : 'Settings name none, and this P9 has no settings file to record one in.') });
  const missingSpace = (file) => ({ error: 'space-file-missing', file, detail: 'Settings name the space file ' + file + ', but P9 cannot read it there (moved or deleted?). '
    + 'The user can point Settings > Mission Control files at it again.' });

  async function validate(which, given) {
    must(maybe(upTo(6 * 1024 * 1024))(given));
    const settings = need(), draft = shown(), { registry, space, file } = await files(settings, draft);
    try {
      let all;
      if (which === 'registry') all = merged(given ?? registry.content, space?.content);
      else {
        // A scratch space is checked as its own file, so the main space need not exist.
        if (given === undefined && !space) fail(draft ? { file, error: 'no-space-file', detail: 'No scratch space named ' + draft + ' yet: its first write makes it.' } : settings.space ? missingSpace(settings.space) : noSpace());
        const content = given ?? space.content;
        spaceFrom(given === undefined ? 'The space file ' + (draft || settings.space) : 'The text', content, parseSpace);
        all = merged(registry.content, content, true);
      }
      return { ok: !all.invalid.length, file: which === 'space' ? file : undefined, accepted: counts(all), invalid: all.invalid };
    } catch (error) { return { ok: false, ...unparsable(error) }; }
  }

  // One edit of the registry or the space: change(data) edits the parsed file and says what it did (changed); the new file must
  // still parse, and accepted(all) says whether Mission Control keeps what was added. Then the guarded save.
  // owner: the user's own change, not an agent's. The agent lock is about agents, so it does not stop the user; File protection
  // still does, unless the user confirmed first (owner.confirm), or the change picks the board's active layout and nothing else
  // (activeOnly, compared on the file as read and as it would be written).
  async function edit(which, hash, change, owner) {
    if (!owner) unlocked();
    must(maybe(digest)(hash), 'hash: 64 hex characters');
    const isSpace = which === 'space', draft = shown(), guards = !owner?.confirm;
    let settings = need(), file = isSpace ? spaceFile(settings, drafts, draft) : settings.registry;
    let held; // File protection's answer, kept until the change is known
    if (!isSpace) {
      must(file !== undefined, 'No registry file is set in settings.json.');
      must(!drafting.getStore(), 'A scratch space holds sections only. Buttons outside a section, apps and pages go to the registry: leave space out.');
    } else if (draft) {
      // A draft is written under the same rules as the live space; one not made yet has no active layout to pick.
      if (!file) badName();
      if (guards && protection()) { held = guarded(); if (!await there(file)) fail(held); }
      await makeDraft(file);
    } else if (!file) {
      // No space yet: the first write makes one, under the same File protection rule as every space write.
      file = defaultSpace;
      if (!file || !useSpace) fail(noSpace());
      if (guards && protection()) fail(guarded());
      await makeSpace(file);
      await useSpace(file);
      settings = need();
      if (settings.space !== file) no('save-failed', 'P9 made ' + file + ' but could not name it in settings.');
    }
    if (guards && readOnly(file)) {
      held ??= guarded('never writes ' + file);
      if (!isSpace) fail(held);
    }
    try {
      const { registry, space } = await files(settings, draft), disk = isSpace ? space : registry;
      const was = held && parsed(() => JSON.parse(stripBom(disk?.content ?? '')), () => held); // as read: change edits its own copy
      if (!disk) fail(isSpace ? missingSpace(file) : { error: 'file-missing' });
      if (hash !== undefined && hash !== disk.hash) no('hash-conflict', { diskHash: disk.hash });
      const data = isSpace ? spaceFrom('The space file ' + file, disk.content, record) : parsed(() => record(disk.content));
      // An older space gets its sections' ids saved now (the same ids parseSpace gives them on every load), its old text kept first.
      const unnamed = isSpace && Array.isArray(data.sections) && data.sections.some((entry) => object(entry) && entry.id === undefined);
      if (unnamed) data.sections = withIds(data.sections);
      const { changed, accepted } = change(data);
      // ponytail: the file is written back as 2-space JSON, so hand formatting is lost; a text-level splice if that matters.
      let content = JSON.stringify(data, null, 2) + '\n';
      if (held) {
        // Through File protection only the pick goes: compared with the file as read (its ids filled in the same way), and the file
        // is written as it was read with only active changed, so no section id or filled-in default lands while protection is on.
        if (!activeOnly(unnamed ? { ...was, sections: withIds(was.sections) } : was, data)) fail(held);
        const picked = pickedText(was, data);
        must(!picked.problem, picked.problem);
        content = picked.text;
      }
      const all = parsed(() => (isSpace ? merged(registry.content, content, true) : merged(content, space?.content)));
      if (accepted && !accepted(all)) no('not-accepted', { detail: 'Mission Control would drop it.', invalid: all.invalid });
      if (unnamed && !held && !await keep(file, disk.content)) no('save-failed', 'P9 could not keep a copy of the space before adding section ids, so nothing was written.');
      const saved = await guardedSave(...(isSpace ? spaceAt(workspace, file) : [workspace, file]), disk.hash, content, recovery, stillAuthorized);
      if (saved.kind === 'conflict') no(saved.reason, { diskHash: saved.diskHash });
      if (saved.kind !== 'saved') no('save-failed', { code: saved.code });
      return { file, ...changed, hash: saved.hash };
    } catch (error) { return onRefusal((answer) => fail({ file, ...answer }))(error); }
  }

  // One change to the space's board: change(board) edits it and says what it did. A board that is there but bad is named, never
  // replaced; make: a space with none gets one, instead of a refusal.
  const boardEdit = (hash, make, change) => edit('space', hash, (data) => {
    const had = data.board ?? null, wrong = had === null ? undefined : boardProblem(had);
    if (wrong) no('invalid-board', 'The space\'s board is not one Bento can draw (' + wrong + '); fix it in the file first (validate_space names it).');
    must(had || make, 'The space has no board yet: place_tile or Bento makes it first.');
    const board = had ?? newBoard(), changed = change(board), bad = boardProblem(board);
    must(!bad, bad);
    data.board = board;
    return { changed, accepted: (all) => all.board !== null };
  });
  // The board's layout of that name (default: the one shown), added when missing if make, else refused, naming the ones there are.
  function layoutOf(board, layout, make = false) {
    const name = boardNameKey(layout ?? board.active ?? board.layouts[0].name), at = board.layouts.find((entry) => boardNameKey(entry.name) === name);
    if (at) return at;
    must(make, 'The board has no layout ' + name + '; its layouts: ' + board.layouts.map((l) => l.name).join(', ') + '.');
    if (board.layouts.length >= BOARD.layouts) no('too-many-layouts', 'A board holds at most ' + BOARD.layouts + ' layouts.');
    const added = newLayout(name);
    board.layouts.push(added);
    return added;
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
  // place_tile changes one tile's place.
  function placeTile({ tile, layout, x, y, w, h, hidden, section, view, min_w: minW, hash }) {
    const box = given({ x, y, w, h }), sides = Object.keys(box).length;
    must(boardKey(tile) && !(tile in Object.prototype) && maybe(text)(layout) && Object.values(box).every(count) && maybe(flag)(hidden) && maybe(orNull(isBand))(section)
      && maybe(orNull(isView))(view) && maybe(orNull(between(1, BOARD.columns)))(minW),
    'tile: a tile key; layout: a name; x, y, w, h: whole numbers; hidden: true or false; section: main, s1, s2, ... or null; view: min, norm, exp or null; min_w: 1 to ' + BOARD.columns + ' or null');
    return boardEdit(hash, true, (board) => {
      const at = layoutOf(board, layout, true), old = Object.hasOwn(at.items, tile) ? at.items[tile] : undefined;
      if (sides || section !== undefined) {
        must(old || sides === 4, tile + ' has no place on ' + at.name + ' yet: give x, y, w and h.');
        const { s: was = 'main', ...place } = { ...old, ...box }, band = section === undefined ? was : section ?? 'main';
        must(section === undefined || band === 'main' || at.sections?.some((entry) => entry.id === band), at.name + ' has no board section ' + band + '.');
        // Moved to another section with no row: under that section's shown tiles (the board keeps rows, nothing floats up).
        if (band !== was && y === undefined) {
          place.y = Math.max(0, ...Object.entries(at.items).filter(([key, other]) => key !== tile && (other.s ?? 'main') === band && other.y < 500 && !at.hidden?.includes(key)).map(([, other]) => other.y + other.h));
        }
        at.items[tile] = band === 'main' ? place : { ...place, s: band }; // a tile with no s is in main
      }
      if (hidden !== undefined) at.hidden = [...(at.hidden ?? []).filter((key) => key !== tile), ...(hidden ? [tile] : [])];
      if (view !== undefined) putView(board, at, 'tiles', tile, view);
      if (minW !== undefined) putView(board, at, 'mins', tile, minW && { w: minW });
      return { action: 'placed', tile, layout: at.name, place: at.items[tile] ?? null, hidden: at.hidden?.includes(tile) ?? false,
        view: at.views?.tiles?.[tile] ?? null, min_w: at.views?.mins?.[tile]?.w ?? null };
    });
  }
  // Whether the shown space's board already holds a community copy of slug (the user pressed Update in Bento): read only, never made.
  const pinned = async (slug) => {
    try { const pins = JSON.parse(stripBom((await files()).space?.content ?? '{}'))?.board?.pins; return !!pins && Object.hasOwn(pins, slug); } catch { return false; }
  };
  // A community widget into the board's pins (or out): main's copy as the catalog (community.mjs) reads it.
  async function communityWidget({ slug, remove, update, hash }) {
    must(matching(COMMUNITY.slug)(slug) && maybe(flag)(remove) && maybe(flag)(update), 'slug: a community widget\'s folder name; remove and update: true or false');
    let pin;
    if (!remove) {
      // The lock and File protection first, so a refused agent spends none of GitHub's hourly reads (edit checks them again).
      unlocked();
      if (protection()) fail(guarded());
      // A space that already holds main's copy of a widget that comes with P9 gets it refreshed, since that copy is the one the board draws.
      if (!update && BUILT_IN.includes(slug) && !await pinned(slug)) return { unchanged: true, slug, detail: slug + ' comes with P9 and uses its own copy, as Bento\'s Add does; update: true takes main\'s copy instead.' };
      const { widgets, commit, error } = await community?.() ?? {};
      if (!widgets) no('catalog-unavailable', 'The community list did not load from GitHub' + (error ? ' (' + error + ')' : '') + '; try again later.');
      const found = widgets.find((widget) => widget.slug === slug);
      if (!found) no('not-found', 'There is no community widget ' + slug + ' on main.');
      if (found.error) no('not-loaded', slug + ' did not load from GitHub (' + found.error + '); try again later.');
      pin = { commit, tree: found.tree, json: found.json, html: found.html };
    }
    return boardEdit(hash, true, (board) => {
      const pins = { ...board.pins }, tile = COMMUNITY.key + slug;
      if (pin) pins[slug] = pin;
      else {
        if (!Object.hasOwn(pins, slug)) no('not-installed', slug + ' is not installed in this space.');
        delete pins[slug];
        for (const { items, hidden, views } of board.layouts) {
          delete items[tile]; delete views?.tiles?.[tile]; delete views?.mins?.[tile];
          if (hidden?.includes(tile)) hidden.splice(hidden.indexOf(tile), 1);
        }
      }
      board.pins = pins; // kept even when empty: the file's sign that its widgets were removed, not never set
      return { action: pin ? 'installed' : 'removed', slug, tile, commit: pin?.commit };
    });
  }
  // A board section on one layout, as the board's own fold button (sections[].folded) and section view (views.secs) set it.
  // norm is the default view, so it is kept as no entry, the way Bento writes it.
  function setSectionView({ section, view, folded, layout, hash }) {
    must(isBand(section) && (view !== undefined || folded !== undefined) && maybe(orNull(isView))(view) && maybe(flag)(folded) && maybe(text)(layout),
      'section: main, s1, s2, ...; view: min, norm, exp or null; folded: true or false; one of view and folded; layout: a name');
    return boardEdit(hash, false, (board) => {
      const at = layoutOf(board, layout), own = at.sections ?? [], has = (id) => own.some((entry) => entry.id === id);
      must(section === 'main' || has(section), at.name + ' has no board section ' + section + '.');
      if (folded !== undefined) {
        // Bento draws a section band only with 2 sections or more, main (Everything else) counted, as cleanSections adds it.
        // main gets its own entry only when it is folded; a missing main is already open (the board check leaves it room).
        must(own.length > (has('main') ? 1 : 0), at.name + ' has no section of its own, so the board draws no section band to fold; add a section first.');
        at.sections = (folded && !has(section) ? [...own, { id: 'main', name: 'Everything else' }] : own).map((entry) => (entry.id === section ? { ...entry, folded } : entry));
      }
      if (view !== undefined) putView(board, at, 'secs', section, view === 'norm' ? null : view);
      return { action: 'section-view', section, layout: at.name, view: at.views?.secs?.[section] ?? 'norm', folded: at.sections?.find((entry) => entry.id === section)?.folded ?? false };
    });
  }
  // The layout the board shows (its active field), as Bento's layout pills pick it.
  function showLayout({ layout, hash }) {
    must(text(layout), 'layout: a name');
    return boardEdit(hash, false, (board) => { board.active = layoutOf(board, layout).name; return { action: 'shown', layout: board.active }; });
  }
  // Bento saves the user's own board (the desktop's board action): the whole board, or null to drop it, into the space it was drawn
  // from (space: its name, null the main space). The user's drag is the write, so the agent lock does not stop it; File protection
  // does, unless the user confirmed. base: the file's board the drag started from, checked inside the guarded edit as patch() checks
  // its base, so a board an agent or another machine changed meanwhile is refused, never overwritten.
  // file: the overview's spaceId the board was drawn from (another file now, even under the same name: space-changed).
  async function saveBoard(space, board, base, confirm = false, file) {
    try {
      const wrong = board === null ? undefined : boardProblem(board), set = current();
      must((space === null || spaceName(space)) && !wrong, wrong);
      if ((set?.space_name ?? null) !== space || (file !== undefined && file !== fileId(set ? spaceFile(set, drafts) : null))) no('space-changed', 'Mission shows another space now.');
      // A scratch space deleted while Mission still names it is not made again just for a board; the main one is made by edit() as any first write makes it.
      if (space !== null && !(draftAt(drafts, space) && await there(draftAt(drafts, space)))) no('no-space', 'There is no space file yet, so the board stays in this browser.');
      const done = await drafting.run(space ?? '', () => edit('space', undefined, (data) => {
        // Compared with the board as the overview shows it: a malformed one is shown as none, so a save from none replaces it.
        const drawn = boardProblem(data.board) === undefined ? data.board : null;
        if (base !== undefined && !isDeepStrictEqual(drawn, base)) no('board-changed', { board: drawn, detail: 'The board in the space file changed since this one was drawn.' });
        if (board === null) delete data.board; else data.board = board;
        return { changed: { action: 'board' }, accepted: (all) => (board === null) === (all.board === null) };
      }, { confirm }));
      return { ...done, spaceId: fileId(done.file) }; // the file written (a first save made it)
    } catch (error) { return refusal(error); }
  }
  // The new space file: owner-only, never through a link or over another file; a plain file already there is used as is.
  async function makeSpace(file) {
    await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
    let handle;
    try { handle = await open(file, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW ?? 0), 0o600); }
    catch (error) {
      if (error.code !== 'EEXIST') no('save-failed', { file, code: error.code });
      must((await lstat(file)).isFile(), { file, detail: file + ' is there but is not a plain file, so P9 will not write it.' });
      return;
    }
    try { await handle.writeFile('{\n  "sections": []\n}\n'); await handle.sync(); } finally { await handle.close(); }
  }
  // A new draft: the drafts folder is P9's own (0700) and never a link, then the same O_EXCL, O_NOFOLLOW file as the space.
  async function makeDraft(file) {
    const folder = await mkdir(drafts, { recursive: true, mode: 0o700 }).then(() => lstat(drafts)).catch(({ code }) => no('save-failed', { file: drafts, code }));
    must(folder.isDirectory(), { file: drafts, detail: drafts + ' is not a plain folder, so P9 will not write scratch spaces there.' });
    await makeSpace(file);
  }
  // A copy of the space's old text beside it, owner-only, under a new name (never over a file).
  async function keep(file, content) {
    const [root, name] = spaceAt(workspace, file), copy = name + '.' + Date.now() + '.bak';
    try {
      if ((await createFile(root, copy, content)).kind !== 'created') return false;
      // ponytail: created 644 by createFile then narrowed; a planted link in that instant needs write access to the folder already.
      await chmod(path.join(root, copy), 0o600);
      return true;
    } catch { return false; }
  }

  // The list at data[key], made if absent.
  function list(data, key) {
    if (data[key] === undefined) data[key] = [];
    return Array.isArray(data[key]) ? data[key] : no(key === 'sections' ? 'invalid-space' : 'not-a-list', key + ' is not a list');
  }
  // A section by its id, else by its title while only one section has it; an ambiguous title names the ids to use.
  function sectionOf(data, key) {
    const sections = list(data, 'sections'), byId = sections.filter((entry) => object(entry) && entry.id === key);
    if (byId.length === 1) return byId[0];
    const found = sections.filter((entry) => text(entry?.title) && entry.title.trim() === key.trim()), ids = found.map((entry) => entry.id);
    if (!found.length) no('unknown-section', { section: key });
    if (found.length > 1) no('ambiguous-section', { section: key, ids, detail: ids.length + ' sections are titled "' + key.trim() + '": name one by its id (' + ids.join(', ') + ').' });
    return found[0];
  }
  // The file and the list a record sits in: the registry's own, or a space section's buttons.
  const fileOf = (where) => (where === undefined ? 'registry' : 'space');
  const listOf = (data, kind, where) => (where === undefined ? list(data, kind) : list(sectionOf(data, where), 'buttons'));
  function onlyOne(records, id) {
    const found = records.filter((entry) => entry?.id === id);
    if (found.length !== 1) no(found.length ? 'duplicate-id' : 'unknown-id', { id });
    return found[0];
  }
  const holds = (id) => (all) => all.space.some((entry) => entry.id === id);

  const FIELDS = { scripts: RECORD, apps: RECORD, pages: PAGE, sections: SECTION };
  const valid = (entry, wrong, error = 'invalid-record') => { if (wrong) no(error, wrong); return entry; };
  function add(kind, { record: entry, section: where, hash }) {
    valid(entry, problem(entry, FIELDS[kind], true));
    must(maybe(text)(where));
    return edit(fileOf(where), hash, (data) => {
      listOf(data, kind, where).push(entry);
      return { changed: { action: 'added', kind, section: where, record: entry }, accepted: (all) => all[kind].some((item) => item.id === entry.id && item.title === entry.title) };
    });
  }
  function remove(kind, { id, section: where, hash }) {
    must(upTo(200)(id) && maybe(text)(where));
    return edit(fileOf(where), hash, (data) => {
      const from = listOf(data, kind, where), records = from.filter((entry) => entry?.id === id);
      if (!records.length) no('unknown-id', { id });
      from.splice(0, from.length, ...from.filter((entry) => entry?.id !== id));
      return { changed: { action: 'removed', kind, section: where, records } };
    });
  }
  function removeSection({ title, hash }) {
    must(text(title));
    return edit('space', hash, (data) => {
      const entry = sectionOf(data, title);
      data.sections.splice(data.sections.indexOf(entry), 1);
      return { changed: { action: 'removed', kind: 'section', record: entry } };
    });
  }
  // The fields the update tools name, in the order a new one is saved; a section takes them all, a record only the first two.
  const UPDATES = { title: text, icon: text, text, widget: text, place: text, refs: Array.isArray, notes: text, order: Array.isArray, widgets: Array.isArray };
  // The update tools: a patch of the fields they name, where "" or [] removes one (a title is only ever replaced).
  function update(kind, key, { section, move_to: to, hash, ...args }) {
    const names = Object.keys(UPDATES).filter((name) => args[name] !== undefined);
    must(names.every((name) => UPDATES[name](args[name]) && (kind === 'sections' || name === 'title' || name === 'icon')) && args.picture === undefined
      && (section === undefined || kind === 'scripts') && (to === undefined || (text(to) && section !== undefined)));
    if (!names.length && to === undefined) no('nothing-to-change', 'Give a title or an icon (a section also takes text, widget, widgets, place, order, refs or notes; a space button move_to).');
    const set = Object.fromEntries(names.map((name) => [name, name === 'title' || args[name].length ? args[name] : null]));
    return patch(kind, { key, section, to, set, hash }, 'updated');
  }
  // The generic patch: set names fields and their new values, null removes one. A section takes any field, known or not (an unknown
  // one is kept and named), and its item lists whole, each item checked. A button, app or page takes only its table's fields, as
  // add_* does; an unknown key the record already has stays. to: the section a space button moves into in the same write.
  // make: adds the section patched and gives it. picture is no tool's to set.
  function patch(kind, { key, section: where, to, set, base, hash, make }, action = 'patched') {
    const isSection = kind === 'sections', fields = FIELDS[kind], schemes = current()?.page_schemes;
    must(text(key) && (where === undefined || (kind === 'scripts' && text(where))) && object(set) && (make || to !== undefined || Object.keys(set).length) && !('picture' in set)
      && (base === undefined || (object(base) && hash !== undefined)),
    'kind: scripts, apps, pages or sections; set: an object of fields (never picture); section only for a space button; base only with hash.');
    const written = Object.fromEntries(Object.entries(set).filter(([, value]) => value !== null)), strange = unknownFields(written, fields, isSection ? 'a section' : 'this record');
    if (!isSection) valid(set, strange[0]);
    // With base, the hash is checked field by field below instead of whole (the save itself still refuses a file changed after this read).
    return edit(isSection ? 'space' : fileOf(where), base ? undefined : hash, (data) => {
      let others = isSection ? list(data, 'sections') : listOf(data, kind, where);
      const entry = make ? make(others) : isSection ? sectionOf(data, key) : onlyOne(others, key);
      if (to !== undefined) {
        others.splice(others.indexOf(entry), 1);
        others = listOf(data, kind, to);
        others.push(entry);
      }
      // ponytail: compared as JSON text, so a field whose keys were reordered by hand counts as changed (refused, never lost).
      const moved = base ? Object.keys(set).filter((name) => JSON.stringify(entry[name] ?? null) !== JSON.stringify(base[name] ?? null)) : [];
      if (moved.length) no('hash-conflict', { fields: moved, detail: 'The file changed since it was read, and so did ' + moved.join(', ') + ': nothing was saved.' });
      const was = structuredClone(entry);
      if (isSection) dropRetired(entry);
      for (const [name, value] of Object.entries(set)) if (value === null) delete entry[name]; else entry[name] = value;
      valid(entry, isSection && entry.id === undefined ? 'id: a section keeps its id; set a new one instead' : problem(entry, fields, false, schemes));
      if (others.some((other) => other !== entry && other?.id === entry.id)) no(isSection ? 'duplicate-section' : 'duplicate-id', { id: entry.id });
      const unknown = strange.map((detail) => ({ detail })), lists = isSection ? Object.keys(written).filter((name) => SECTION[name]?.fields) : [];
      for (const name of lists) {
        for (const [index, item] of entry[name].entries()) {
          const bad = (detail) => { if (detail) no('invalid-item', { kind: name, index, detail }); };
          bad(problem(item, SECTION[name].fields, false, schemes));
          // A button is a command: no field add_button would refuse, unless that button already had it.
          const had = name === 'buttons' && was[name]?.find((old) => object(old) && old.id === item.id);
          const extra = unknownFields(had ? Object.fromEntries(Object.entries(item).filter(([field]) => !Object.hasOwn(had, field))) : item, SECTION[name].fields, name === 'buttons' ? 'a button' : 'this record');
          if (name === 'buttons') bad(extra[0]);
          else unknown.push(...extra.map((detail) => ({ kind: name, index, detail })));
        }
      }
      return { changed: { action, kind: make ? 'section' : kind, [isSection ? 'section' : 'id']: entry.id, record: entry, was: make ? undefined : was, unknown: unknown.length ? unknown : undefined },
        accepted: (all) => {
          if (!isSection) return all[kind].some((item) => item.id === entry.id);
          const kept = all.space.find((item) => item.id === entry.id);
          return Boolean(kept) && lists.every((name) => (name === 'buttons'
            ? entry.buttons.every((button) => all.scripts.some((item) => item.id === button.id && item.section === entry.id)) : (kept[name]?.length ?? 0) === entry[name].length));
        } };
    });
  }
  // add_section: a new section with its own id, given or made from the title (a title may repeat); set: the rest of its fields.
  function addSection({ title, id, text: words, place, order, widgets, set = {}, hash }) {
    const entry = given({ id, title, text: words, place, order, widgets });
    valid(entry, problem(entry, SECTION), 'invalid-section');
    const make = (sections) => {
      const taken = new Set(sections.map((other) => other?.id));
      if (taken.has(id)) no('duplicate-section', { id, detail: 'Another section already has the id ' + id + '.' });
      const made = { id: id ?? sectionId(title.trim(), taken), ...entry };
      sections.push(made);
      return made;
    };
    return patch('sections', { key: title, set, hash, make }, 'added');
  }
  // set_section_items: a patch of one item list.
  async function setSectionItems({ title, kind, items, hash }) {
    must(text(title) && ITEM_KINDS.includes(kind) && Array.isArray(items), { reason: 'title: a section id or title; kind: one of ' + ITEM_KINDS.join(', ') + '; items: a list' });
    const done = await patch('sections', { key: title, set: { [kind]: items.length ? items : null }, hash }, 'updated');
    return { file: done.file, action: done.action, kind, section: done.section, items, unknown: done.unknown?.map(({ index, detail }) => ({ index, detail })), hash: done.hash };
  }
  // Reorder: a section to index in the file, or a space button to index in its section or, with to, in another one.
  function move({ section: key, id, to, index, hash }) {
    const isSection = id === undefined;
    must(text(key) && maybe(upTo(200))(id) && maybe(text)(to) && maybe(count)(index) && !(isSection && (index === undefined || to !== undefined)), 'section; index (0 is first); for a button id, and to for another section.');
    return edit('space', hash, (data) => {
      const entry = sectionOf(data, key), into = to === undefined ? entry : sectionOf(data, to);
      const from = isSection ? data.sections : list(entry, 'buttons'), target = isSection ? from : list(into, 'buttons'), moving = isSection ? entry : onlyOne(from, id);
      from.splice(from.indexOf(moving), 1);
      const at = index ?? target.length;
      must(at <= target.length, 'index: 0 to ' + target.length);
      target.splice(at, 0, moving);
      return { changed: { action: 'moved', kind: isSection ? 'section' : 'button', id, section: into.id, index: at, order: target.map((item) => item?.id) },
        accepted: isSection ? holds(entry.id) : (all) => all.scripts.some((item) => item.id === id && item.section === into.id) };
    });
  }

  // A named choices list ("plans") is filled by Mission itself, so argRefusal checks the same values a run does.
  const lookup = async (id) => {
    const { registry, space } = await files(), item = merged(registry.content, space?.content).scripts.find((entry) => entry.id === id);
    return item && (await currentMission().named([item]))[0];
  };
  // A call its agent already dropped (signal aborted: the HTTP request or relay closed) acts on nothing, even after a yes.
  const asked = async (conversation, request, signal) => !signal?.aborted && await chat.approve(conversation, request, signal) && !signal?.aborted;
  // Unrestricted mode: the user turned the asks off, so the tool acts; every other check stays.
  const allowed = async (conversation, request, signal) => {
    if (signal?.aborted) return false;
    if (chat.loose(conversation)) return true;
    // Only a back lane calls as a chat that is not running (its front chat): nobody could see the ask, so it is refused as such.
    if (chat.front?.(conversation) && !['running', 'turn'].includes(chat.info(conversation)?.state)) no('front-stopped', FRONT_NAME + ' is stopped, so the user cannot be asked here: ask_user instead.');
    return asked(conversation, request, signal);
  };
  const consent = async (conversation, kind, title, signal, ask = allowed) => {
    if (!await ask(conversation, { toolCallId: 'p9-mcp-' + randomUUID(), title, kind }, signal)) no('not-allowed', 'The user did not allow it.');
  };
  async function runScript(conversation, { id, args }, signal) {
    const calledAt = Date.now(); // the ask and the run share one wait, under the agent's 60 s call limit
    unlocked();
    must(upTo(64)(id) && maybe(Array.isArray)(args));
    const values = args ?? [], settings = need(), item = await lookup(id) ?? no('unknown-id', { id });
    // Mission's own argument rules, before the user is asked: a refused argument never reaches the approval prompt.
    must(values.length <= (item.args?.length ?? 0), { reason: 'too many arguments' });
    const reason = values.map((value, index) => argRefusal(item, value, index)).find(Boolean);
    must(!reason, { reason });
    const argv = (entry) => argvFor(entry, values, settings.scripts_root ?? workspace);
    // The user approves exactly what this shows, so it is never cut: a command too long to read is refused instead.
    const title = 'P9 Mission Control: run ' + quote(id) + ' (' + quote(item.title) + '): ' + argv(item).map(quote).join(' ');
    must(title.length <= 5000, { reason: 'the command is too long to show the user in full; run it from Mission Control' });
    await consent(conversation, 'execute', title, signal);
    // The command the user allowed, not one the file holds now.
    const again = await lookup(id);
    if (!again || JSON.stringify(argv(again)) !== JSON.stringify(argv(item))) no('changed-since-allowed', 'The button changed after the user allowed it; nothing ran.');
    const started = bare(await currentMission().run(id, given({ args, confirm: true })));
    if (!started.run) return started;
    let output;
    while (!(output = currentMission().output(started.run, 0)).done && Date.now() < calledAt + WAIT_MS && !signal.aborted) await wait(250);
    return { run: started.run, ...bare(output), output: output.output.slice(-20000), detail: output.done ? undefined : 'Still running: call status with run and from = next.' };
  }
  // A folder outside the workspace: only after the user's yes in this chat, and the folder the user saw is the one written, through
  // the Settings route's writer. A file changed during the ask is not overwritten.
  async function allowFolder(conversation, { name, folder }, signal) {
    unlocked();
    must(matching(ID)(name) && isFolder(folder), { reason: 'name: 1 to 64 of a-z 0-9 -; folder: an absolute path' });
    if (!settingsFile || !changeSettings) no('settings-missing');
    const real = await realOf(folder) ?? no('folder-not-found', { folder });
    if (await rootRefused(real, { workspace, recovery, also: state ? [state] : [], loose: chat.loose() })) no('root-refused', 'It holds the workspace, the home folder or P9\'s own files.');
    let before, roots;
    try { before = await readText(settingsFile, 'utf8'); roots = parseSettings(before).notes_roots ?? {}; }
    catch (error) { fail({ ...unparsable(error), error: 'settings-invalid' }); }
    if (Object.hasOwn(roots, name)) no('name-taken', { name, folder: roots[name] });
    must(Object.keys(roots).length < 16, { reason: 'settings.notes_roots already has 16 folders' });
    // Every write Mission can make in a notes root is named, so a yes covers what the user was told.
    const title = 'P9 Mission Control: let Mission list the folder ' + quote(real) + ', named ' + quote(name) + '. Mission reads it, a checklist in your space can change the review and mark lines of files in it, '
      + 'a Quick note can add new files of any type to it, and an Archive button can move a listed file into its archive subfolder and back. Nothing in it is replaced or deleted.';
    must(title.length <= 5000, { reason: 'the folder is too long to show the user in full' });
    await consent(conversation, 'edit', title, signal);
    if (await realOf(folder) !== real) no('changed-since-allowed', 'The folder changed after the user allowed it; nothing was added.');
    const saved = await changeSettings((disk, content) => (content !== before ? { error: 'hash-conflict', detail: 'settings.json changed while the user was asked; nothing was added.' }
      : { ...disk, notes_roots: { ...disk.notes_roots, [name]: real } }));
    return saved.error ? saved : { name, folder: real, detail: 'Added to settings.notes_roots. Name it as root in a space folders item.' };
  }
  // read_skill works under the agent lock (it reads); add_skill does not, and asks the user every time, Unrestricted
  // too (the user's yes each time), showing the copy's SKILL.md and file list in full or not at all.
  function readSkill(conversation, { name, file }) {
    must(upTo(64)(name) && maybe(upTo(4096))(file));
    return chat.projects.readSkill(chat.info(conversation) ?? no('unknown-chat'), name, file);
  }
  async function addSkill(conversation, { folder }, signal) {
    unlocked();
    must(isFolder(folder), { reason: 'folder: an absolute path to a folder holding SKILL.md, or to one .md file' });
    const id = chat.info(conversation)?.project, project = id && await chat.projects.record(id);
    if (!project) no('no-project', 'This chat is not in a project. Skills are added to a project; ask the user to move this chat into one.');
    // File protection's locked names and P9's own folders hold for an agent's source too, not only for the files under it,
    // so its ask cannot show what is in _private, .git, secrets or P9's state. The resolved path is what is copied. The
    // desktop's own Add skill is the user's pick and is not limited.
    const real = await realOf(folder);
    if (real && (isGuarded(real) || real.split(path.sep).some((part) => part && lockedName(part)))) no('skill-refused', { reason: 'it is in a folder File protection locks (_private, .git, secrets, .env, .p9-) or in P9\'s own folders' });
    const staged = await chat.projects.stageSkill(id, real ?? folder);
    if (staged.error) return staged;
    try {
      const title = 'P9: add the skill ' + quote(staged.name) + ' to the project ' + quote(project.name) + ' and switch it on, so its chats are told about it. '
        + 'Its files: ' + staged.files.map((f) => f.path + ' (' + f.size + ' bytes)').join(', ') + '. Its SKILL.md:\n\n' + staged.text;
      // Shown whole: the chat keeps an approval event whole up to 64 KB (chat.mjs MAX_EVENT), and only the user answers it.
      must(JSON.stringify(title).length <= 60_000, { reason: 'SKILL.md and its file list are too long to show the user in full; ask the user to add it on the project page (Skills).' });
      await consent(conversation, 'edit', title, signal, asked);
      unlocked();
      const done = await chat.projects.publishSkill(id, staged);
      return done.error ? done : { name: done.name, detail: 'Added and switched on. This chat\'s next message lists it; read it with read_skill.' };
    } finally { await chat.projects.dropStaged(staged); } // gone already once published
  }
  async function answerItem(conversation, { name, hash, answer }, signal) {
    unlocked();
    must(upTo(120)(name) && upTo(64)(hash) && upTo(4000)(answer));
    need();
    await consent(conversation, 'edit', 'P9 Mission Control: answer the needs-you item ' + quote(name) + ' with ' + quote(answer), signal); // never cut: the answer is at most 4,000 characters
    const { diskContent, content, conflict, ...result } = bare(await currentMission().answer({ name, hash, answer }));
    return result.kind === 'saved' ? { action: 'answered', name, hash: result.hash } : result.kind === 'conflict' ? { error: result.reason, name, diskHash: result.diskHash }
      : result.error ? result : { error: result.reason ?? 'save-failed', code: result.code };
  }

  // owner: what the user's own clicks and P9 itself call (not tools).
  const { ownerStart, ownerClose, ownerDone, ownerScripts, ownerPause, ownerResume, ownerSchedules, jobs, ownerAsks, limitResume, scriptSay, ...delegateCalls } = createDelegate({ chat, allowed, usage });
  // The tools that act for the chat calling.
  const forChat = (tool) => (args, conversation, signal) => tool(conversation, args, signal);
  const calls = {
    ...delegateCalls,
    ...(macros && createMacroTools({ chat, macros, allowed, protection })),
    describe_mission: () => describeMission(),
    validate_registry: ({ text: content }) => validate('registry', content),
    validate_space: ({ text: content }) => validate('space', content),
    add_button: (args) => add('scripts', args),
    add_app: ({ record: entry, hash }) => add('apps', { record: entry, hash }),
    add_page: ({ record: entry, hash }) => add('pages', { record: entry, hash }),
    add_section: addSection,
    set_section_items: setSectionItems,
    update_button: ({ id, ...args }) => update('scripts', id, args),
    update_app: ({ id, ...args }) => update('apps', id, args),
    update_page: ({ id, ...args }) => update('pages', id, args),
    update_section: ({ title, new_title: name, ...args }) => update('sections', title, { ...args, title: name }),
    remove_button: (args) => remove('scripts', args),
    remove_app: ({ id, hash }) => remove('apps', { id, hash }),
    remove_page: ({ id, hash }) => remove('pages', { id, hash }),
    remove_section: removeSection,
    patch_section: ({ section: key, set, base, hash }) => patch('sections', { key, set, base, hash }),
    patch_item: ({ kind, id, section, set, base, hash }) => { must(['scripts', 'apps', 'pages'].includes(kind), 'kind: scripts, apps or pages'); return patch(kind, { key: id, section, set, base, hash }); },
    preview_card: previewCard,
    move_section: ({ section, index, hash }) => move({ section, index, hash }),
    move_button: (args) => { must(args.id !== undefined, 'id: the button'); return move(args); },
    place_tile: placeTile,
    community_widget: communityWidget,
    set_section_view: setSectionView,
    show_layout: showLayout,
    run_script: forChat(runScript),
    allow_folder: forChat(allowFolder),
    read_skill: forChat(readSkill),
    add_skill: forChat(addSkill),
    list_needs_you: async () => { need(); return { items: (await currentMission().overview()).queue.map(({ name, title, age, hash, answerable, content }) => ({ name, title, age, hash, answerable, content })) }; },
    answer_needs_you: forChat(answerItem),
    status: ({ run: id, from }) => {
      if (id === undefined) return status();
      must(upTo(64)(id));
      return bare(currentMission().output(id, from));
    },
    request_restart: ({ reason }, conversation) => {
      must(upTo(500)(reason) && reason.trim(), 'reason: 1 to 500 characters');
      chat.restartRequest(conversation, reason.trim());
      return { asked: true, detail: 'The user sees your reason in this chat. Only the user restarts P9.' };
    },
    pin_card: (args, conversation) => {
      const data = card(args);
      if (data.error) return data;
      chat.pin(conversation, data);
      return { pinned: data.id, detail: 'Shown above this chat\'s composer, on the desktop and the phone.' };
    },
    unpin_card: ({ id }, conversation) => {
      must(matching(CARD_ID)(id), 'id: 1 to 64 of A-Z a-z 0-9 . _ -');
      chat.unpin(conversation, id);
      return { unpinned: id };
    },
  };

  const pretty = (value) => JSON.stringify(value, null, 2);
  async function readResource(uri) {
    if (uri.startsWith('p9://schema/') && Object.hasOwn(SCHEMAS, uri.slice(12))) return pretty(SCHEMAS[uri.slice(12)]);
    if (uri === 'p9://status') return pretty(await status());
    if (uri === 'p9://settings') {
      let content;
      try { content = await readText(settingsFile, 'utf8'); } catch (error) { return pretty({ path: settingsFile ?? null, error: error.code === 'ENOENT' ? 'settings-missing' : 'unreadable' }); }
      let wrong;
      try { parseSettings(content); } catch (error) { wrong = unparsable(error); }
      return pretty({ path: settingsFile, text: content, ok: !wrong, ...wrong });
    }
    if (uri === 'p9://registry' || uri === 'p9://space') {
      // The space Mission shows, and path names its file.
      const settings = need(), { registry, space, file: at } = await files(settings), ofRegistry = uri === 'p9://registry', file = ofRegistry ? registry : space;
      if (!file) return pretty({ path: at ?? null, ...(at ? missingSpace(at) : noSpace()) });
      let invalid;
      try { invalid = merged(registry.content, space?.content).invalid; } catch (error) { invalid = [unparsable(error)]; }
      return pretty({ path: ofRegistry ? settings.registry : at, hash: file.hash, text: file.content, invalid });
    }
    if (uri === 'p9://daemon-log') {
      // Windows: the task's daemon.log, next to the state folder (install-windows.ps1). A Mac: the same file (launchd.mjs). Linux: the unit's journal.
      if (process.platform !== 'linux') return (await readText(path.join(state, '..', 'daemon.log'), 'utf8').catch(() => '')).split('\n').slice(-101).join('\n');
      try { return (await run('journalctl', ['--user', '-u', 'p9-foundation.service', '-n', '100', '-o', 'cat', '--no-pager'], { env: childEnv(), timeout: 5000 })).stdout; }
      catch { return ''; }
    }
    throw rpcError(-32002, 'Resource not found');
  }

  // A tool's answer. A refusal is one too (isError), never a protocol error, so the agent reads its reason.
  async function callTool(conversation, as, { name, arguments: sent }, signal) {
    if (!Object.hasOwn(calls, name) || (SPRINT_ONLY.has(name) ? chat.front(as) : FRONT_ONLY.has(name) && !chat.front(as))) throw rpcError(-32602, 'Unknown tool');
    const args = object(sent) ? sent : {}, call = () => calls[name](args, as, signal, conversation);
    let result;
    try {
      if (chat.answering(conversation) && !ANSWERING.has(name)) no('answer-only', 'This turn answers another chat\'s question and is read-only: answer in your reply.');
      // P9's keep-warm message asks for no tool; one called anyway does nothing.
      if (chat.warmTool?.(conversation)) no('keep-warm', 'This is P9\'s keep-warm message: use no tools, reply only: ok.');
      if (args.space === undefined || !SPACE_TOOLS.has(name)) result = await call();
      else result = args.space === '' || draftAt(drafts, args.space) ? await drafting.run(args.space, call) : badName();
    } catch (error) { result = error.answer ?? { error: error.code ?? error.message ?? 'failed', detail: error.detail }; }
    return { content: [{ type: 'text', text: pretty(result) }], isError: Boolean(result.error) };
  }
  async function dispatch(conversation, method, params, signal) {
    if (method === 'initialize') {
      return { protocolVersion: VERSIONS.includes(params.protocolVersion) ? params.protocolVersion : VERSIONS[1], capabilities: { tools: {}, resources: {} },
        serverInfo: { name: 'p9', title: 'P9 Mission Control', version: pkg.version }, instructions: INSTRUCTIONS };
    }
    if (method === 'ping') return {};
    // A front chat's back lane is that front chat to every tool: its list, its workers, its Asks and its ledger.
    const as = chat.laneOf(conversation) ?? conversation;
    if (method === 'tools/list') return { tools: chat.front(as) ? FRONT_TOOLS : PLAIN_TOOLS };
    if (method === 'resources/list') return { resources: RESOURCES };
    if (method === 'resources/templates/list') return { resourceTemplates: [] };
    if (method === 'resources/read') {
      if (!upTo(200)(params.uri)) throw rpcError(-32602, 'Invalid params');
      const mimeType = RESOURCES.find((resource) => resource.uri === params.uri)?.mimeType ?? 'application/schema+json';
      return { contents: [{ uri: params.uri, mimeType, text: await readResource(params.uri) }] };
    }
    if (method === 'tools/call') return callTool(conversation, as, params, signal);
    throw rpcError(-32601, 'Method not found');
  }

  // One JSON-RPC message from conversation's relay: the reply, or null for a notification. signal ends with the HTTP request.
  async function handle(conversation, message, signal) {
    const invalid = { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid Request' } };
    if (!object(message) || message.jsonrpc !== '2.0') return invalid;
    const { id, method } = message, params = object(message.params) ? message.params : {}, keyOf = (request) => conversation + '\0' + JSON.stringify(request);
    if (!text(method)) return null; // a response: this server never sends requests
    if (id === undefined || id === null) {
      if (method === 'notifications/cancelled') inflight.get(keyOf(params.requestId))?.abort();
      return null;
    }
    if (!(text(id) || Number.isSafeInteger(id))) return invalid;
    const key = keyOf(id), controller = new AbortController();
    inflight.set(key, controller);
    // A dropped or cancelled call fails the same last-moment check a revoked phone does (authority.mjs): Mission's launch and
    // guarded save and the settings writer call stillAuthorized() right before they act, so a call ended meanwhile acts on nothing.
    const ended = AbortSignal.any([signal, controller.signal]);
    try { return { jsonrpc: '2.0', id, result: await authority.run(() => !ended.aborted, () => dispatch(conversation, method, params, ended)) }; }
    catch (error) { return { jsonrpc: '2.0', id, error: error.rpc ?? { code: -32603, message: String(error.message ?? 'Internal error').slice(0, 200) } }; }
    finally { if (inflight.get(key) === controller) inflight.delete(key); }
  }

  // preview_card: the card's own file, read as the page reads it, with the sample data set before its scripts run and sent as the
  // p9data event once it has loaded, as the page does after each run. The size it gets on the page is said beside it.
  async function previewCard({ id, data }) {
    must(text(id), 'id: the card\'s id');
    const { space, file } = await files();
    if (!space) fail(file ? missingSpace(file) : noSpace());
    const all = parsed(() => parseSpace(space.content), (error) => ({ file, ...unparsable(error) }));
    const isIt = (item) => item.id === id, where = all.sections.find((entry) => entry.cards?.some(isIt)) ?? no('unknown-id', { id, file }), it = where.cards.find(isIt);
    const html = await readFile(workspace, it.html, { space: true }).then((read) => read.content, () => no('not-found', { detail: 'The card file ' + it.html + ' was not found in the workspace.', file }));
    if (Buffer.byteLength(html) > CARD_BYTES) no('too-big', { detail: 'The card file ' + it.html + ' is over 256 KiB.', file });
    const json = data === undefined ? 'undefined' : JSON.stringify(data).replace(/</g, '\\u003c'), frame = it.frame !== false;
    const head = `<script>window.p9data = ${json}; addEventListener('load', () => { if (window.p9data !== undefined) dispatchEvent(new CustomEvent('p9data', { detail: window.p9data })); });</script>`;
    return { id, title: it.title, section: where.id, file, html: it.html, frame,
      size: 'On the page the card is as wide as its section (a column or the section\'s window) and as tall as its content, 60 to 720 px; a page sized to 100vh grows to 720.'
        + (frame ? ' It draws in a box under its title.' : ' frame is false, so it draws with no box or title of its own.'),
      document: head + html };
  }
  return { handle, saveBoard, ownerStart, ownerClose, ownerDone, ownerScripts, ownerPause, ownerResume, ownerSchedules, jobs, ownerAsks, limitResume, scriptSay };
}
