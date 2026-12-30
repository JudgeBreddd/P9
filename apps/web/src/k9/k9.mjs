// K9 entry point. mountK9(outer, { GridStack, bridge, storage }) fills outer with the widget grid.
// GridStack is passed in (the page loads gridstack-all.js; its ESM build has extensionless imports a browser can't load).
// bridge defaults to window.p9: K9 reaches P9 only through it. framePage: the page cards run in ('p9://frame/' inside P9);
// without one, cards say they show inside P9 only.
// Tiles never move in normal use (static grid, so a click can't nudge one). "Edit layout" unlocks drag, resize, hide,
// keyboard moves, the named layouts (New, Rename, Delete, Reset) and sections.
// Sections (phase 4b): a layout may split the board into named sections, each its own gridstack (all accept tiles from
// the others), with a header that folds it. No sections = one grid and no header, the board as it always was.
// "+ Add" (phase 6, in Edit layout) lists the three groups: Makunouchi (built in) that are hidden, Tezukuri (yours) and
// Ekiben (community, ekiben.mjs), each folder widget with a live preview in P9's sandboxed frame. "Share to Ekiben" on one
// of yours makes the files and PR text for P9's community/widgets/ and hands them to the host's saveDraft (nothing pushed).
import { register, instancesOf, renderInstance, mountInstance } from './registry.mjs';
import {
  COLUMNS, NAME_MAX, ROW_PX, MAIN, MAX_SECTIONS, defaultLayout, sizeFor, toSquares, phoneOrder, loadLayouts, saveLayouts, current, nameProblem,
  boardOf, boardText, layoutsKey, wholeLayoutsKey, rowLayoutsKey, oldLayoutKey, spaceKey,
  addLayout, renameLayout, deleteLayout, secOf, sectionProblem, addSection, renameSection, foldSection, moveSection, removeSection, BOTTOM, bottomOf, FAR,
} from './layout.mjs';
import { esc } from './html.mjs';
import { fitArea } from './fit.mjs';
import { icon } from './icons.mjs';
import { attachGuides } from './guides.mjs';
import { runPanelHtml, runScript } from './run.mjs';
import section from './widgets/section.mjs';
import data from './widgets/data.mjs';
import card from './widgets/card.mjs';
import waiting from './widgets/waiting.mjs';
import usage from './widgets/usage.mjs';
import primary from './widgets/primary.mjs';
import apps from './widgets/apps.mjs';
import { frameWithData } from './widgets/card.mjs';
import folder, { FOLDERS, loadFolders, handList, handSave, handDelete, refusedHtml, communityKeyOf } from './folder.mjs';
import { GROUPS, groupOf, onBoard, shareDraft, draftText, withPins, pinSave, pinLoad, pinsTooBig, needsOf, copyBase, copyOf } from './ekiben.mjs';
import { ASK_MAX, AGENTS, loadAgents, askProblem, omakasePrompt, askAgent, firstAnswer, chatTitle, loadAgent, saveAgent, agentName } from './omakase.mjs';
import { tileMenu, openMenu, stepSize, bottomSpot } from './menu.mjs';
import { minLine } from './widgets/data.mjs';
import { WAIT_LIMIT, WAIT_SORT, LIMIT_MIN, LIMIT_MAX, loadLimit, saveLimit, loadSort, saveSort, limitProblem } from './waiting-items.mjs';
import { loadWset, saveWset, valuesOf, keptProblem, readSetting, withSettings, TEXT_MAX } from './settings.mjs';
import { keyText } from '../next/keys.mjs';
import {
  VIEWS, VIEW_NAMES, loadViews, saveViews, boardViews, hasBoardViews, withViews, viewOf, secView, minOf, setMinSize, dropTile, setTileView, setSectionView, copyViews, renameViews, dropViews, dropSection,
  viewSize, pack,
} from './views.mjs';

// The Makunouchi widgets: K9's built-ins, in board order (P9's panels first, then sections, cards and data tiles).
for (const w of [waiting, primary, usage, apps, section, card, data]) register(w);
// Every other widget is a folder (widget.json + card.html, folder.mjs): the host's, then the ones made by hand.
register(folder);

const noStore = { getItem: () => null, setItem: () => {} };
// #667 r5: a layout the space file has not taken yet, per space and file, kept in memory across Bento's own redraws (a widget
// added or deleted, a read drawn), never across a reload. The last save finishes before the next mount reads the board.
const held = new Map();
const heldKey = (space, file) => (space ?? '') + '\n' + (file ?? '');
// A space deleted in Mission (#667 r7): a layout held for it, or held later by a mount drawn before the delete, is never given
// to a new space made under the same name (born: the deletes counted for that name when the mount was drawn).
const deletes = new Map();
globalThis.addEventListener?.('p9:space-deleted', (e) => {
  const name = e.detail?.name ?? '';
  deletes.set(name, (deletes.get(name) ?? 0) + 1);
  for (const k of [...held.keys()]) if (k.startsWith(name + '\n')) held.delete(k);
});
let pending = null; // the save on its way: { key: the space file it writes, done: a promise that ends with its answer }
const SAVE_WAIT_MS = 5000; // a phone's save can go unanswered: Bento then opens with the change held for it
const answered = (save) => new Promise((resolve) => { const t = setTimeout(resolve, SAVE_WAIT_MS); void save.done.then(() => { clearTimeout(t); resolve(); }); });
const browserStore = () => { try { return globalThis.localStorage ?? noStore; } catch { return noStore; } };

// A widget that has no Minimal line of its own gets K9's: its icon and title.
const safeRender = (inst, data, view = 'norm') => {
  try { const html = renderInstance(inst, data, view); return view === 'min' && !html.includes('<div class="k9-min">') ? minLine(inst.title ?? inst.key, inst.mark) : html; }
  catch { return `<header class="k9-head"><h2>${esc(inst.title ?? inst.key)}</h2></header><p class="k9-text">This widget could not draw. The rest of the page is fine.</p>`; }
};

// What a read-only board still answers: another layout, a section folded, a peek, a tile's (i), Try again after a failed load.
const LOOK = new Set(['switch', 'fold', 'peek', 'peek-close', 'about', 'retry']);
// The widgets' controls that only look: Waiting's cards and panel moves, a folder's files, a file, an app's link.
const LOOK_SEL = [...[...LOOK].map((k) => `[data-k9="${k}"]`), ...['open', 'all', 'record', 'close', 'prev', 'next'].map((k) => `[data-k9w="${k}"]`),
  ...['folder', 'file-open', 'back'].map((k) => `[data-k9s="${k}"]`), '[data-k9w="sort"]', '[data-k9a="repo"]', '[data-k9-link]'].join(', ');
// Read-only is an allowlist: every control outside LOOK_SEL is locked, so a widget's new control is locked too. K9's own
// buttons and the draft note are not drawn, everything else (a script button, a note box, a mark) is drawn disabled, and
// Allow says where to allow it.
const locked = new WeakSet();
function lockReadOnly(root) {
  const lock = () => {
    for (const b of root.querySelectorAll('button[data-k9-allow]')) b.replaceWith(Object.assign(document.createElement('p'), { className: 'k9-note', textContent: 'Allow it on the desktop.' }));
    for (const c of root.querySelectorAll('button, input, select, textarea')) {
      if (c.matches(LOOK_SEL)) continue;
      if (c.matches('[data-k9]:not([data-k9="run"]), [data-k9-draft]')) { if (c.style.display !== 'none') c.style.display = 'none'; } else if (!c.disabled) c.disabled = true;
    }
  };
  lock();
  // a widget that turns a control back on (its busy state ends) is locked again
  if (!locked.has(root)) { locked.add(root); new MutationObserver(lock).observe(root, { childList: true, subtree: true, attributes: true, attributeFilter: ['disabled'] }); }
}
const HOST = '.grid-stack-item-content, .k9-peek-box'; // where a tile's content is: on the board, or in a peek
const STEP = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
const clamp = (v, lo, hi) => Math.min(Math.max(v, lo), hi);
const xywh = ({ x, y, w, h }) => ({ x, y, w, h });

// What makes two overviews the same board: everything but a script's last run and a waiting item's age text ("5 min",
// then "6 min": the clock moving; K9 shows neither, and works out its own ages from the file time), and the board, which
// refresh compares itself (K9's own saves come back in it). The day is in it: the Waiting tile counts whole days itself and
// has no timer, so a new day draws the board once.
const REFRESH_MS = 20000, BOARD_SAVE_MS = 1000;
const without = (list, key) => (Array.isArray(list) ? list : []).map((x) => (x && typeof x === 'object' ? { ...x, [key]: undefined } : x));
const keyOf = (b) => JSON.stringify({ ...b, board: undefined, scripts: without(b?.scripts, 'last'), queue: without(b?.queue, 'age'), day: new Date().toDateString() });

export async function mountK9(outer, opts = {}) {
  // widgets: widget folders the host read for K9 ([{ from, json, html, group? }]); K9 itself reads no files.
  // openFolder(path): the host's way to show a workspace folder in P9's file view (the Apps Folder button); without one, no button.
  // openFile(id, path): the host's way to show one of a card's folder files (a card's p9open(path), only right after a click
  // in that card); without one, the card says to open it in P9.
  // openChat(id): the host's way to show a P9 chat (P9's controller openChat); without one, Omakase names the chat instead.
  // startChat({ agent, title, text }): the host's way to start a chat and send it a prompt (P9's New chat path, k9-board.mjs);
  // without one, Omakase uses P9's chat calls (omakase.mjs askAgent).
  // saveDraft(draft) -> { where }: the host keeps a Share to Ekiben draft (files + PR text); without one, K9 shows it to copy.
  // openSetup(): the host's way to show P9's own setup for an empty space (templates or blank): true once it is open, else the
  // words saying why not. Without one, the board only says the space is empty.
  const { GridStack, bridge = globalThis.window?.p9, storage = browserStore(), framePage = null, widgets = [], openChat = null, startChat = null, saveDraft = null, openFolder = null, openFile = null, openSetup = null } = opts;
  // overview: an answer already read (the board's own refresh hands it over, so a remount doesn't ask twice).
  const given = opts.overview && typeof opts.overview === 'object' ? opts.overview : null;
  // readOnly: a board to look at (the phone): no layout saves, Edit layout, Omakase or tile menus; the host's bridge refuses writes.
  const readOnly = opts.readOnly === true;
  if (readOnly) lockReadOnly(outer);
  // The host ends the board (k9:stop on outer) while this first load or Try again still waits on P9: it stops at its next
  // step and draws nothing. A remount (given) never waits, so it always takes and sends a layout held for it.
  let wasStopped = false;
  const end = () => { wasStopped = true; };
  outer.addEventListener('k9:stop', end, { once: true });
  if (!given) outer.innerHTML = '<p class="k9-note" role="status">Loading Bento…</p>';
  const readOverview = () => Promise.resolve().then(() => bridge.mission('overview')).catch(() => null);
  // A save from the mount before this one, on its way to this same file as this read starts: P9 may answer the read from before
  // it, also when the save's own answer comes first. So it is waited for, and P9 is read again.
  const save = pending;
  let r = given ? { status: 200, body: given } : await readOverview();
  if (!wasStopped && !given && save && r?.body && heldKey(r.body.spaceName, r.body.spaceId ?? null) === save.key) {
    await answered(save);
    if (pending === save) pending = null; // no answer: the next board does not wait for it again
    r = await readOverview();
  }
  const fail = (why) => {
    outer.innerHTML = `<div class="k9-error" role="alert"><p>Bento could not load (${esc(why)}). Check that P9 is running, then try again.</p>`
      + '<button type="button" class="k9-action" data-k9="retry">Try again</button></div>';
    outer.querySelector('[data-k9="retry"]').onclick = () => mountK9(outer, { ...opts, overview: null });
    return null;
  };
  // P9's agent list, once per page; a remount does not wait for a read that failed before (Omakase gets it next draw).
  if (!wasStopped && !AGENTS.length && typeof bridge.chat === 'function') { const agents = loadAgents(bridge); if (!given) await agents; }
  outer.removeEventListener('k9:stop', end); // from here the board's own teardown hears k9:stop
  if (wasStopped) return null;
  if (r?.status !== 200 || !r.body || typeof r.body !== 'object') return fail(Number(r?.status) || 'no answer from P9');
  const data = r.body, space = data.spaceName;
  let seen = keyOf(data);
  // Installed community widgets (ekiben.mjs): with the board in the file, the file's pins plus, until this browser's first save
  // to that file, this browser's own (the file's win by slug; the same mark as views below); else this browser's. A board held
  // from the last redraw brings its own (a change the file has not taken yet).
  const early = held.get(heldKey(space, data.spaceId ?? null));
  let pinsInFile = Boolean(data.board && typeof data.board === 'object' && Object.hasOwn(data.board, 'pins')); // kept as an empty field once all are removed
  let fileNow = data.spaceId ?? null;
  const pinsMovedKey = () => 'k9.pins.moved.v1.' + spaceKey(space) + (fileNow ? '.' + fileNow : ''); // per space file, as the views mark
  const pinsMoved = () => { try { return Boolean(storage.getItem(pinsMovedKey())); } catch { return true; } };
  const filePins = pinsInFile && data.board.pins && typeof data.board.pins === 'object' ? data.board.pins : {};
  // Only a widget the file's board still places (on a layout or taken off one) comes from this browser, so one removed in the
  // file (its tile goes with it) is not brought back (a file with no board yet removed nothing, so all of them come); a merge
  // too big for the file keeps the file's pins alone.
  const holds = (layouts, slug) => (Array.isArray(layouts) ? layouts : []).some((l) => Object.hasOwn(l?.items ?? {}, communityKeyOf(slug)) || (Array.isArray(l?.hidden) && l.hidden.includes(communityKeyOf(slug))));
  const placed = (slug) => !data.board || typeof data.board !== 'object' || holds(data.board.layouts, slug);
  const merged = () => { const own = Object.fromEntries(Object.entries(pinLoad(storage)).filter(([slug]) => placed(slug))), all = { ...own, ...filePins }; return pinsTooBig(all) ? filePins : all; };
  let pins = early?.born === (deletes.get(space ?? '') ?? 0) && early.pins ? early.pins
    : !Object.hasOwn(data, 'board') || typeof bridge.mission !== 'function' ? pinLoad(storage) : pinsMoved() ? filePins : merged();
  const folders = loadFolders([...withPins(Array.isArray(widgets) ? widgets : [], pins), ...handList(storage, space)]);
  data[FOLDERS] = folders.ok;
  data[WAIT_LIMIT] = loadLimit(storage, space); // Waiting on you: decide after N days (round 5a), per space
  data[WAIT_SORT] = loadSort(storage, space); // and its order, oldest or newest first (phase 11), kept beside the limit
  const keepSort = (sort) => saveSort(storage, space, sort);
  let insts;
  try { insts = instancesOf(data); } catch { return fail('its answer had an unexpected shape'); }

  const byKey = new Map(insts.map((i) => [i.key, i]));
  const scriptOf = (id) => (Array.isArray(data.scripts) ? data.scripts : []).find((x) => x?.id === id && !x.hidden);
  const titleOf = (key) => byKey.get(key)?.title ?? key;
  // Urgent first (builder 2026-11-29): a red tile, then Waiting when it holds items, then the lead card (the space's first
  // card: Your move), then an amber tile, then the rest. Levels come from the data tiles' answers (onLevel below).
  const levels = new Map(), lead = insts.find((i) => i.type === 'card')?.key;
  const rankOf = (key) => {
    const l = levels.get(key);
    return l === 'bad' ? 0 : key === 'p9:waiting' && Array.isArray(data.queue) && data.queue.length ? 1 : key === lead ? 2 : l === 'warn' ? 3 : 9;
  };
  // A square's size in px: the column width of the full 24-column grid (half sizes) (at least 40, so a narrow load stays sane).
  const sq = () => Math.max(40, Math.round((outer.clientWidth || 1200) / COLUMNS));
  const PHONE_FIT_MAX = 12; // rows: a phone tile grows to its content up to this, then scrolls inside
  // #661: the space file's board when P9 sends one (an overview with a board key), else the browser's (a file with no board yet:
  // the browser's layouts from before, which the first save writes). #667 split (owner, 2026-12-02): no draft is kept between
  // loads; a change the file has not taken is said in the note and kept in memory (held) until it is saved or the page reloads.
  const fileBoard = Object.hasOwn(data, 'board') && typeof bridge.mission === 'function';
  const born = deletes.get(space ?? '') ?? 0;
  const found = fileBoard ? held.get(heldKey(space, data.spaceId ?? null)) ?? null : null;
  // Read-only keeps what was picked only while the file's board is the one it was picked on: a moved file is drawn as it is.
  const kept = found?.born === born && !(readOnly && found.seen !== boardText(data.board)) ? found : null;
  if (found) held.delete(heldKey(space, data.spaceId ?? null));
  const fromFile = fileBoard ? boardOf(data.board, sq()) : null;
  let boardSeen = kept ? kept.seen : boardText(data.board), boardT = null, sending = 0, saves = 0, again = null, theirs = kept?.theirs ?? null;
  // again: a save asked for while one is on its way (sent after it, from the board that one left); theirs: the board a board-changed answer named.
  // The browser's layouts are only read once the file keeps boards: for a file with no board yet, or as an import the user picks.
  const legacyKey = 'k9.board.legacy.v1.' + spaceKey(space);
  const legacyDone = () => { try { return Boolean(storage.getItem(legacyKey)); } catch { return true; } };
  const setLegacyDone = () => { try { storage.setItem(legacyKey, '1'); } catch { /* storage blocked */ } };
  const hasLegacy = () => [layoutsKey, wholeLayoutsKey, rowLayoutsKey, oldLayoutKey].some((k) => { try { return storage.getItem(k(space)) !== null; } catch { return false; } });
  let edited = Boolean(kept); // a layout the user changed (or chose to import): only that is held across a redraw
  // Once the user chose (kept the file's, or imported), the browser's layouts never come back: a file whose board is gone draws the default.
  let fromLegacy = kept ? kept.legacy : fileBoard && !fromFile && hasLegacy() && !legacyDone(); // a save of it brings the browser's layouts into the file
  let st = kept?.st ?? fromFile ?? loadLayouts(fileBoard && legacyDone() ? noStore : storage, space, sq()), editing = false, mode = null, modeSec = null; // mode: null | 'new' | 'rename' | 'delete' | 'sec-add' | 'sec-rename' | 'wdel' (modeSec = the widget key)
  // The copies the layouts place (ekiben.mjs copyOf), as tiles of their own; one whose widget is gone is left out.
  const addCopies = () => {
    for (const l of st.layouts) for (const k of Object.keys(l.items ?? {})) {
      const base = byKey.get(copyBase(k));
      if (base && !base.copy && !byKey.has(k)) { const c = copyOf(base, k); insts.push(c); byKey.set(k, c); }
    }
  };
  addCopies();
  let omk = null; // the Omakase panel: null | { step: 'ask' | 'wait' | 'sent' | 'failed' | 'copy' | 'hand', prompt?, ask?, chat?, title?, error? }
  let agent = loadAgent(storage); // the agent Omakase asks (picked in Edit layout, kept in this browser)
  // Tile views (views.mjs): per layout, saved with the layouts (in the file, each layout's views field). A view never changes
  // the saved (Normal) size. A space file with no views yet, that this browser has not saved to, takes this browser's earlier
  // views on its first save; from then on the browser's are never read for that file, so the file (and an agent's or another
  // machine's change to it) is the only source. A file that has views is never merged with them: a view set back to Normal is
  // no entry, so a merge would bring it back. The mark is per space file (fileNow), so another file of the space can take them.
  const viewsMovedKey = () => 'k9.views.moved.v1.' + spaceKey(space) + (fileNow ? '.' + fileNow : '');
  const viewsMoved = () => { try { return Boolean(storage.getItem(viewsMovedKey())); } catch { return true; } };
  let views = kept ? kept.views : fileBoard && (hasBoardViews(data.board) || viewsMoved()) ? boardViews(data.board) : loadViews(storage, space);
  const setViews = (v) => { views = v; if (fileBoard) persist(); else saveViews(storage, space, views); };
  let viewsInFile = hasBoardViews(data.board); // the file has had views: it keeps an empty one once all are cleared
  // A file that has views is the only source from now on, even if it loses them later, so this browser's are never read for it again.
  if (fileBoard && viewsInFile && !viewsMoved()) { try { storage.setItem(viewsMovedKey(), '1'); } catch { /* storage blocked: the file's views are read anyway while it has some */ } }
  const formOf = (s, v, p) => { const b = withViews(s, v, viewsInFile); return pinsInFile || Object.keys(p).length ? { ...b, pins: p } : b; };
  const fileForm = () => formOf(st, views, pins); // the board as the file should hold it
  // Widget settings and memory (settings.mjs), per space and widget key; folder widgets read them through ctx.mem.
  let wset = loadWset(storage, space);
  const putWset = (key, part) => { const e = { ...wset[key], ...part }; for (const k of Object.keys(e)) if (e[k] === undefined) delete e[k];
    const next = { ...wset }; if (Object.keys(e).length) next[key] = e; else delete next[key]; if (!saveWset(storage, space, next)) return false; wset = next; return true; };
  const repaint = (key) => { const el = tileEl(key), inst = byKey.get(key); if (el && inst) { paint(el, inst); if (el.dataset.view === 'exp') fitSoon(key); } };
  const mem = {
    of: (key) => ({ values: valuesOf(byKey.get(key)?.settings, wset[key]?.set), kept: wset[key]?.kept ?? null }),
    keep: (key, value) => keptProblem(value) ?? (putWset(key, { kept: value }) ? null : 'this browser would not store it.'),
  };
  const viewNow = (key) => { const cur = current(st); return viewOf(views, cur.name, key, secOf(cur, key)); };
  const fitPx = new Map(), fitTimers = new Map(), cardPx = new Map(); // Expanded (and phone): each tile's content height in px, measured after it draws
  const secsNow = () => current(st).sections ?? [];
  const bandList = () => (secsNow().length ? secsNow() : [{ id: MAIN, name: '', folded: false }]);
  // Default spots, packed per section so urgent first holds inside each one. size: the square in px (ROW_PX = the phone's
  // content-fit heights in 64px rows).
  const defaults = (size = sq()) => {
    const cur = current(st), out = {};
    for (const s of bandList()) Object.assign(out, defaultLayout(insts.filter((i) => onBoard(cur, i) && secOf(cur, i.key) === s.id), (i) => rankOf(i.key), size));
    return out;
  };
  let first = {};

  outer.innerHTML = '<div class="k9-bar" role="toolbar" aria-label="Bento layout"></div><p class="k9-note k9-board-note" hidden></p><div class="k9-tray" hidden></div>'
    + '<section class="k9-add" aria-labelledby="k9-add-title" hidden></section>'
    + '<section class="k9-omakase" aria-labelledby="k9-omk-title" hidden></section>'
    + (folders.refused.length ? `<p class="k9-note k9-refused-note">${folders.refused.length === 1 ? 'One widget was' : folders.refused.length + ' widgets were'} not loaded. Edit layout says why.</p>` : '')
    // Built-in widgets come from the space's sections; the bundled community ones are only in Add, so they never fill an empty board.
    + (data.empty ? `<p class="k9-note k9-empty-note">This space is empty. Set it up from a template or start blank, and its sections show here as widgets.${openSetup && !readOnly ? ` <button type="button" class="k9-action is-primary" data-k9="setup">${icon('out')}Set up this space</button>` : ''}</p>`
      : insts.some((i) => groupOf(i) === 'makunouchi') ? '' : '<p class="k9-note k9-empty-note">This space has no sections yet. Add one in P9: it shows here within half a minute.</p>')
    + '<p class="k9-sr" aria-live="polite"></p><div class="k9-bands"></div>';
  const bar = outer.querySelector('.k9-bar'), tray = outer.querySelector('.k9-tray'), omkEl = outer.querySelector('.k9-omakase');
  const addEl = outer.querySelector('.k9-add');
  const live = outer.querySelector('[aria-live]'), bandsEl = outer.querySelector('.k9-bands');
  const say = (t) => { live.textContent = t; };
  const NO_SETUP = 'P9 could not open the setup. Open the space in P9 to set it up.';
  // A short line on screen for a few seconds (a pop-up that closed on save says where it went).
  let toastEl = null, toastTimer = 0;
  const toast = (t) => {
    say(t);
    if (!toastEl?.isConnected) { toastEl = document.createElement('p'); toastEl.className = 'k9-toast'; toastEl.setAttribute('aria-hidden', 'true'); outer.append(toastEl); }
    // Above P9's status line and centred in Bento's pane, not under it; on K9's own page the stylesheet's place.
    const a = fitArea(outer), whole = !a.left && a.right === document.documentElement.clientWidth;
    toastEl.style.bottom = (24 + innerHeight - a.bottom) + 'px';
    toastEl.style.left = whole ? '' : (a.left + a.right) / 2 + 'px'; toastEl.style.maxWidth = whole ? '' : (a.right - a.left - 32) + 'px';
    toastEl.textContent = t; toastEl.hidden = false; clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { if (toastEl) toastEl.hidden = true; }, 4000);
  };
  const still = globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

  // bands: the sections on screen, in board order: { id, name, folded, el, gridEl, grid, guides, cols }; a folded one has no grid.
  let bands = [];
  const grids = () => bands.filter((b) => b.grid);
  const bandOf = (el) => bands.find((b) => b.gridEl?.contains(el));
  const tileEl = (key) => [...bandsEl.querySelectorAll('.grid-stack-item')].find((el) => el.gridstackNode?.id === key);
  const colsNow = () => grids()[0]?.grid.getColumn() ?? (bandsEl.clientWidth <= 700 ? 1 : COLUMNS);
  const wide = () => grids().every((b) => b.grid.getColumn() === COLUMNS);
  // Full grid: a row is as tall as a column is wide, so a 3 x 3 tile is square. Phone: plain 64px rows.
  const fitCells = () => {
    for (const { grid, gridEl } of grids()) {
      const want = grid.getColumn() === 1 ? ROW_PX : Math.round(gridEl.clientWidth / COLUMNS) || sq();
      if (Math.abs(grid.getCellHeight() - want) >= 1) grid.cellHeight(want);
    }
  };

  // #667: a layout the space file has not taken, said on screen with the way to save it (why: null = saved).
  const noteEl = outer.querySelector('.k9-board-note');
  const drawNote = (why, error, quiet = false) => {
    if (!why) { const was = !noteEl.hidden; noteEl.hidden = true; noteEl.textContent = ''; delete noteEl.dataset.why; delete noteEl.dataset.error; if (was && !quiet) toast('Layout saved to the space file.'); return; }
    if (why === 'legacy') {
      // Using them replaces the file's whole board: say which of the file's layouts that removes (#667 r6).
      const names = (b) => new Set((b?.layouts ?? []).map((l) => l.name));
      const theirs = names(loadLayouts(storage, space, sq())), gone = [...names(fromFile)].filter((n) => !theirs.has(n));
      noteEl.innerHTML = 'This browser has Bento layouts from before they were kept in the space file. Using them replaces the file’s layouts'
        + (gone.length ? ` and removes ${gone.map((n) => `<b>${esc(n)}</b>`).join(', ')}, which only the file has. ` : '. ')
        + '<button type="button" class="k9-action" data-k9-draft="legacy">Replace the file’s layouts</button> <button type="button" class="k9-action is-primary" data-k9-draft="skip">Keep the file’s</button>';
      noteEl.dataset.why = why; noteEl.hidden = false; return;
    }
    const words = { protected: 'File protection is on, so P9 has not written it to the space file.',
      changed: 'The layout in the space file changed since this one was drawn (an agent or another machine).',
      'no-space': 'This space has no file yet.',
      failed: 'P9 did not save it to the space file (' + (error ?? 'no answer') + ').' }[why];
    const btn = (act, label) => `<button type="button" class="k9-action is-primary" data-k9-draft="${act}">${label}</button>`;
    const button = { protected: btn('confirm', 'Save to space file'), changed: btn('over', 'Save over it'), failed: btn('retry', 'Try again') }[why] ?? '';
    const was = noteEl.dataset.why; noteEl.dataset.why = why; if (error) noteEl.dataset.error = error;
    noteEl.innerHTML = `<strong>Not saved.</strong> ${esc(words)} This layout is shown until you reload. ${button}`; noteEl.hidden = false;
    if (was !== why) say('Layout not saved: ' + words);
  };
  noteEl.addEventListener('click', (e) => {
    const act = e.target.closest?.('[data-k9-draft]')?.dataset.k9Draft;
    if (!act || sending) return; // a save is on its way: its answer comes first
    if (act === 'skip') { setLegacyDone(); drawNote(null, null, true); return; }
    if (act === 'legacy') { // drawn, then saved over the file's board like any change
      drawNote(null, null, true); fromLegacy = true; edited = true; st = loadLayouts(storage, space, sq()); addCopies();
      // This browser's widgets those layouts place come with them (the file's board may not have had them), if the file has room.
      const more = { ...Object.fromEntries(Object.entries(pinLoad(storage)).filter(([slug]) => holds(st.layouts, slug))), ...pins };
      const fits = !pinsTooBig(more); if (fits) pins = more;
      remount('Bento now shows this browser’s earlier layouts.' + (fits ? '' : ' Its community widgets would be too big for the space file together, so they stay out of it.')); return;
    }
    if (act === 'over') boardSeen = boardText(theirs); // the user's own yes over the file's board, now seen
    void sendBoard(act === 'confirm'); // confirm: the user's own yes past File protection, as the edit form sends it
  });
  // The space file gets a change a second after it (one write for a run of drags). base: the file's board the change started from,
  // so a board an agent or another machine changed meanwhile comes back board-changed, never overwritten. One save at a time:
  // a change made while one is on its way goes after it, from the board that save left (never a conflict with itself).
  const sendBoard = async (confirm = false) => {
    clearTimeout(boardT); boardT = null;
    // The space was deleted since this board was drawn: a space made again under its name is a new one, read afresh.
    if ((deletes.get(space ?? '') ?? 0) !== born) { edited = false; drawNote(null, null, true); return void remount(); }
    if (sending) { again = confirm || again === true; return; }
    const said = loud || confirm; loud = false; // a quiet change alone (a fold outside Edit layout) is not reported as not saved
    const board = structuredClone(fileForm()), text = boardText(board);
    if (text === boardSeen) { drawNote(null); return; }
    sending += 1; saves += 1;
    let landed;
    const mine = heldKey(space, fileNow), save = { key: mine, done: new Promise((resolve) => { landed = resolve; }) }; pending = save;
    for (const b of noteEl.querySelectorAll('button')) b.disabled = true;
    let r = await Promise.resolve().then(() => bridge.mission('board', { space, board, base: JSON.parse(boardSeen),
      ...(Object.hasOwn(data, 'spaceId') ? { file: fileNow } : {}), ...(confirm ? { confirm: true } : {}) })).catch(() => null);
    sending -= 1;
    // Refused because the file already holds this very board (an earlier send of it landed late): that is saved.
    if (r?.body?.error === 'board-changed' && boardText(r.body.board) === text) r = { status: 200, body: {} };
    const error = r?.body?.error, next = again; again = null;
    if (r?.status === 200) {
      boardSeen = text; viewsInFile ||= hasBoardViews(board); pinsInFile ||= Object.hasOwn(board, 'pins');
      if (r.body && Object.hasOwn(r.body, 'spaceId')) fileNow = r.body.spaceId; // a first save makes Main's file: the next one names it
      if (fromLegacy) { setLegacyDone(); fromLegacy = false; }
      if (!viewsMoved()) { try { storage.setItem(viewsMovedKey(), '1'); } catch { /* storage blocked: the file's views are read anyway once it has some */ } }
      if (!pinsMoved()) { try { storage.setItem(pinsMovedKey(), '1'); } catch { /* storage blocked: this browser's pins are read again, the file's still win */ } }
    }
    const h = stopped ? held.get(mine) : null, shout = said || loud; // loud: a change made in Edit layout while this one was on its way
    if (h && r?.status === 200) { h.seen = text; h.legacy = fromLegacy; if (boardText(formOf(h.st, h.views, h.pins)) === text) held.delete(mine); else if (mine !== heldKey(space, fileNow)) { held.delete(mine); held.set(heldKey(space, fileNow), h); } }
    else if (h && error === 'board-changed') { h.why = 'changed'; h.theirs = r.body.board ?? null; }
    else if (h && r?.status === 403 && shout) h.why = 'protected';
    if (pending === save) pending = null;
    landed();
    if (stopped) return;
    for (const b of noteEl.querySelectorAll('button')) b.disabled = false;
    if (r?.status === 200) { drawNote(null); drawAdd(); } // an installed copy the file now holds drops its Not saved yet
    else if (error === 'board-changed') { theirs = r.body.board ?? null; drawNote('changed'); }
    else if (r?.status === 403) { if (shout || noteEl.dataset.why) drawNote('protected'); }
    else if (error === 'no-space') drawNote('no-space');
    else if (error === 'space-changed') void refresh(); // Mission shows another space or file now: draw it
    else drawNote('failed', error ?? 'no answer');
    if (next !== null && r?.status === 200) void sendBoard(next);
  };
  // quiet: a change the user makes in passing, outside Edit layout (a fold): saved when the file takes it, kept on screen
  // until reload when File protection refuses it, without the Not saved note; the next change in Edit layout brings the note.
  let loud = false;
  const persist = (quiet = false) => {
    if (!quiet) loud = true;
    edited = true; // read-only too: a layout picked or a section folded there is held across a redraw, never sent
    if (readOnly) return;
    if (!fileBoard) { try { saveLayouts(storage, space, st); } catch { /* storage full or blocked: the layout just isn't kept */ } return; }
    clearTimeout(boardT); boardT = setTimeout(sendBoard, BOARD_SAVE_MS);
  };
  // What this mount found: a layout held from the last redraw (said again, or sent), or the browser's earlier layouts to offer.
  if (kept) {
    const now = boardText(data.board);
    if (boardText(fileForm()) === now) boardSeen = now; // the file holds it already
    else if (now !== boardSeen) { theirs = data.board ?? null; drawNote('changed'); } // the file moved meanwhile: the user picks
    else if (kept.why) drawNote(kept.why, kept.error);
    else if (!readOnly) boardT = setTimeout(sendBoard, BOARD_SAVE_MS);
  } else if (fromFile && hasLegacy() && !legacyDone() && boardText(loadLayouts(storage, space, sq())) !== boardText(fromFile)) drawNote('legacy');
  const marks = () => { for (const b of grids()) b.el.classList.toggle('is-empty', !b.grid.getGridItems().length); };
  // Only the full-width layout is saved: the phone's one-column view is gridstack's own reflow of it, not a choice to keep.
  // Not while build() draws a layout: that would store every default position, and Reset would stop meaning
  // "back to defaults" (a later change in section sizes would never reach that layout).
  let filling = false;
  const keep = () => {
    if (filling || !wide()) return;
    const cur = current(st);
    for (const b of grids()) {
      // A section holding a Minimal or Expanded tile is packed (target): those spots are not the Normal arrangement, so
      // a tile already saved in this section keeps its saved x and y, one never saved keeps its Normal spot (normal(),
      // in main), and only a tile new to this section takes where it is now.
      const items = b.grid.getGridItems(), packed = items.some((el) => el.dataset.view && el.dataset.view !== 'norm'), norm = packed ? normal(b) : {};
      for (const el of items) {
        const { id } = el.gridstackNode, was = cur.items[id], { w, h } = el.dataset.view && el.dataset.view !== 'norm' ? normOf(id) : el.gridstackNode;
        const base = was ? ((was.s ?? MAIN) === b.id ? was : null) : (b.id === MAIN ? norm[id] ?? first[id] : null);
        const { x, y } = packed && base ? base : el.gridstackNode;
        if (id !== '__proto__') cur.items[id] = b.id === MAIN ? { x, y, w, h } : { x, y, w, h, s: b.id };
      }
    }
    persist(); marks();
  };
  // The user resized a Minimal tile (its handle, Shift and arrows, Bigger or Smaller): its width becomes its own Minimal
  // width (only when it changed, so an unchanged tile keeps following the default), and it stays one row: the board is
  // placed again after gridstack finishes its own resize, so a taller drag is put back and the section is packed as it
  // will be drawn after Done. Only these call it: a tile the board adds at its Normal size (shown again, moved to another
  // section) keeps its Minimal width.
  const minResized = (el) => {
    const n = el.gridstackNode, name = current(st).name;
    if (el.dataset.view !== 'min' || !n || !wide()) return;
    if (n.w !== viewSize('min', null, COLUMNS, null, minOf(views, name, n.id)).w) setViews(setMinSize(views, name, n.id, { w: n.w }));
    setTimeout(placeAll, 0);
  };
  const half = (n) => n / 2; // the board counts half units; people count whole ones (3.5 wide)
  // A tile's Normal size: as saved, else its default spot.
  const normOf = (key) => { const p = current(st).items[key] ?? first[key] ?? { w: 6, h: 4 }; return { w: p.w, h: p.h }; };
  const describe = (el) => {
    const n = el.gridstackNode, b = secsNow().length ? bandOf(el) : null;
    return `${titleOf(n.id)}: ${b ? `in ${b.name}, ` : ''}column ${half(n.x) + 1}, row ${half(n.y) + 1}, ${half(n.w)} wide, ${half(n.h)} tall`;
  };
  const keyboard = (el) => {
    if (editing) {
      el.tabIndex = 0;
      el.setAttribute('aria-label', describe(el) + '. Arrow keys move it; Shift and arrow keys resize it'
        + (secsNow().length ? '; Alt with up or down arrow sends it to the section above or below.' : '.'));
    } else { el.removeAttribute('tabindex'); el.removeAttribute('aria-label'); }
  };
  const stops = new Map(); // tile key -> stop() of its mounted live content
  const unmount = (key) => { stops.get(key)?.(); stops.delete(key); };
  // Draws a tile's content and starts its live parts. Also after a tile moved to another section: the DOM move reloads
  // a card's frame, so its content starts over cleanly.
  const paint = (el, inst) => {
    unmount(inst.key);
    if (inst.tone) el.classList.add('k9-tone-' + inst.tone);
    const v = viewNow(inst.key), box = el.querySelector('.grid-stack-item-content');
    if (!fitting(el, v)) fitPx.delete(inst.key);
    if (peek?.key === inst.key) closePeek(false, false);
    el.dataset.view = v;
    box.innerHTML = safeRender(inst, data, v)
      + `<button type="button" class="k9-hide" data-k9="hide" aria-label="Hide ${esc(inst.title ?? inst.key)}" title="Hide">${icon('hide')}</button>`
      + `<button type="button" class="k9-more" data-k9="menu" aria-haspopup="menu" aria-expanded="false" aria-label="More for ${esc(inst.title ?? inst.key)}" title="More (or right-click the tile)">${icon('more')}</button>`;
    // With sections, a section name is the h2, so a tile title inside it reads as level 3 to a screen reader.
    if (secsNow().length) for (const h of box.querySelectorAll('h2')) h.setAttribute('aria-level', '3');
    // Expanded, and any Normal tile on the phone column: as tall as its content. A card says its height (P9's frame page);
    // anything else is measured when it changes. cardPx keeps the card's last word, for when the window crosses the phone width.
    const onHeight = v === 'min' ? undefined : (px) => {
      cardPx.set(inst.key, px);
      if (!fitting(el, v)) return;
      const f = box.querySelector('.k9-frame'); if (f) f.style.height = px + 'px';
      fitSoon(inst.key);
    };
    const stop = mountInstance(box, inst, { bridge, framePage, view: v, onHeight, onLevel: (l) => onLevel(inst.key, l), data, host: outer, readOnly, openChat, startChat, openFolder, openFile, mem, keepSort });
    let watchBox = null;
    if (v !== 'min' && typeof MutationObserver === 'function') {
      watchBox = new MutationObserver(() => { if (fitting(el, v)) fitSoon(inst.key); });
      watchBox.observe(box, { childList: true, subtree: true, characterData: true });
      if (fitting(el, v)) fitSoon(inst.key);
    }
    stops.set(inst.key, () => { watchBox?.disconnect(); clearTimeout(fitTimers.get(inst.key)); stop(); });
    el.gridstackNode?.grid?.resizable(el, v !== 'exp'); // Expanded is as tall as its content; Minimal keeps its own size
    keyboard(el);
  };
  // Measures an Expanded tile's content (its box let free of the tile's height for a moment) and re-places its section.
  const fitSoon = (key) => { clearTimeout(fitTimers.get(key)); fitTimers.set(key, setTimeout(() => fitExp(key), 80)); };
  // A tile sized by its content: Expanded, or Normal on the phone column (phone tiles kept desktop heights before,
  // so a card's last line, like Moon's caption, was cut, and a short one, like Clock, stood tall and empty).
  const fitting = (el, v = el?.dataset.view) => v === 'exp' || (v === 'norm' && colsNow() === 1);
  // The window crossed the phone width: Normal cards take their reported height on the phone, and fill the tile again
  // (no fixed height) on the full grid.
  const refitFrames = () => {
    for (const b of grids()) for (const el of b.grid.getGridItems()) {
      const key = el.gridstackNode?.id, f = el.querySelector('.k9-frame');
      if (el.dataset.view !== 'norm') continue;
      if (colsNow() === 1) { if (f && cardPx.has(key)) f.style.height = cardPx.get(key) + 'px'; fitSoon(key); }
      else { if (f) f.style.height = ''; fitPx.delete(key); }
    }
  };
  const fitExp = (key) => {
    const el = tileEl(key), b = el && bandOf(el);
    if (!b?.grid || !fitting(el)) return;
    const box = el.querySelector('.grid-stack-item-content'), was = box.style.cssText;
    box.style.height = 'auto'; box.style.bottom = 'auto';
    const px = box.offsetHeight;
    box.style.cssText = was;
    if (!px) return; // the board is out of sight (another focus or tab): nothing to measure, the tile keeps its size
    if (Math.abs((fitPx.get(key) ?? -99) - px) < 4) return;
    fitPx.set(key, px);
    place(b, target(b));
  };
  const add = (b, inst, pos) => {
    const el = b.grid.addWidget({ id: inst.key, ...pos });
    paint(el, inst);
    return el;
  };
  // Where each shown tile of a section goes in the Normal arrangement: its saved or default spot. keep() saves a never-saved
  // tile of a packed section at this spot too, so what is drawn and what is saved agree.
  const normal = (b) => {
    const cur = current(st), hidden = new Set(cur.hidden), pos = {}, spot = (k) => cur.items[k] ?? first[k];
    const mine = insts.filter((i) => !hidden.has(i.key) && onBoard(cur, i) && secOf(cur, i.key) === b.id);
    const bottom = () => Object.values(pos).reduce((m, p) => Math.max(m, p.y + p.h), 0);
    // Default spots are for a section nobody arranged. In one the user arranged, the tiles new to it (made by hand, added
    // by an update) keep their default spots among themselves, moved down under the arranged tiles so none is pushed.
    const arranged = mine.some((i) => cur.items[i.key]);
    for (const i of mine) {
      const s = cur.items[i.key] ?? (arranged ? null : first[i.key]);
      if (s?.y < FAR) pos[i.key] = xywh(s);
    }
    const fresh = arranged ? mine.filter((i) => !cur.items[i.key] && first[i.key]) : [];
    if (fresh.length) {
      const y0 = bottom(), top = Math.min(...fresh.map((i) => first[i.key].y)), left = Math.min(...fresh.map((i) => first[i.key].x));
      for (const i of fresh) pos[i.key] = { ...xywh(first[i.key]), x: first[i.key].x - left, y: first[i.key].y - top + y0 };
    }
    // A tile with no spot, or one saved far down for the grid to float up, goes under the others at its own size.
    for (const i of mine) {
      if (!pos[i.key]) {
        const y = bottom(), s = spot(i.key);
        pos[i.key] = s ? { ...xywh(s), x: 0, y } : { x: 0, y, w: 6, h: 4 };
      }
    }
    return pos;
  };
  // Where each shown tile of a section goes: its Normal spot; on a phone, those spots as one column, urgent first.
  const target = (b) => {
    const cur = current(st), pos = normal(b);
    const cols = b.grid.getColumn(), cell = b.grid.getCellHeight() || sq();
    if (cols === 1) {
      const rows = defaults(ROW_PX);
      for (const k of Object.keys(pos)) {
        const h = rows[k]?.h ?? pos[k].h, fit = fitPx.get(k);
        pos[k] = { ...pos[k], h: fit === undefined || viewNow(k) !== 'norm' ? h : Math.min(PHONE_FIT_MAX, Math.ceil((fit + 10) / cell)) };
      }
    }
    // Minimal and Expanded sizes; a section holding any is packed again in reading order (three Minimal tiles to a row).
    let viewed = false;
    for (const k of Object.keys(pos)) {
      const v = viewNow(k);
      if (v === 'norm') continue;
      viewed = true;
      const fit = fitPx.has(k) ? Math.max(2, Math.ceil((fitPx.get(k) + 10) / cell)) : undefined;
      const z = viewSize(v, pos[k], cols, fit, minOf(views, cur.name, k));
      pos[k] = { ...pos[k], ...z, x: Math.min(pos[k].x, cols - z.w) };
    }
    if (cols === 1) return phoneOrder(pos, rankOf);
    return viewed ? pack(pos, cols) : pos;
  };
  // Moves tiles without redrawing them (cards keep their frames): all of them far down first, then each to its spot, so
  // none pushes another on the way. Not saved: it is the default or the phone order, not something the user arranged.
  const place = (b, pos) => {
    filling = true;
    b.grid.batchUpdate();
    const els = b.grid.getGridItems().filter((el) => pos[el.gridstackNode?.id]);
    for (const el of els) { const p = pos[el.gridstackNode.id]; b.grid.update(el, { ...p, y: p.y + 2000 }); }
    for (const el of els) b.grid.update(el, pos[el.gridstackNode.id]);
    b.grid.batchUpdate(false);
    b.cols = b.grid.getColumn();
    filling = false;
  };
  const placeAll = () => { for (const b of grids()) place(b, target(b)); };
  // The window crossed the phone width: gridstack has reflowed a section its own way; put it in K9's order.
  // Also: an unarranged board refits its default heights when the window width changes by more than 15%.
  let lastSq = sq();
  const sync = () => {
    fitCells();
    if (filling) return;
    const unarranged = !editing && !Object.keys(current(st).items).length && wide();
    const resized = unarranged && Math.abs(sq() - lastSq) > lastSq * 0.15;
    const due = grids().filter((b) => resized || b.grid.getColumn() !== b.cols);
    if (!due.length) return;
    lastSq = sq(); first = defaults();
    const crossed = due.some((b) => b.grid.getColumn() !== b.cols);
    for (const b of due) place(b, target(b));
    if (crossed) refitFrames();
  };
  // A data tile turned red or amber (or back): it moves up, unless this layout was arranged by hand (then only on a phone,
  // whose order is never saved) or is being arranged now. Waits 300 ms so the first answers move the board once.
  let relayout = 0;
  const onLevel = (key, l) => {
    if ((levels.get(key) ?? '') === l) return;
    levels.set(key, l);
    first = defaults();
    clearTimeout(relayout);
    relayout = setTimeout(settle, 300);
  };
  // Also run when Edit layout ends, so a level that changed meanwhile still moves an unarranged board.
  function settle() {
    if (!editing && bandsEl.isConnected && (colsNow() === 1 || !Object.keys(current(st).items).length)) placeAll();
  }

  const gridOpts = () => ({
    column: COLUMNS, cellHeight: sq(), margin: 5, float: true, staticGrid: !editing, // float: a tile stays on the row it is put on
    animate: !still, acceptWidgets: true,
    resizable: { handles: 'n,e,s,w,ne,se,sw,nw' },
    columnOpts: { columnMax: COLUMNS, breakpoints: [{ w: 700, c: 1 }] }, // phones: one column, full-width widgets (columnMax: gridstack's default is 12)
  });
  const wire = (b) => {
    b.grid.on('change', () => { if (b.grid.getColumn() !== b.cols) sync(); else keep(); });
    b.grid.on('resizestop', (_e, el) => minResized(el));
    // A tile dragged in from another section (gridstack moved its element here).
    b.grid.on('dropped', (_e, from, node) => {
      for (const x of grids()) x.guides.clear();
      const inst = byKey.get(node?.id);
      if (!inst || !node.el || from?.grid === b.grid) return;
      const wasView = node.el.dataset.view;
      paint(node.el, inst);
      if (wasView !== 'norm' && node.el.dataset.view === 'norm') { filling = true; b.grid.update(node.el, normOf(inst.key)); filling = false; }
      keep(); placeAll();
      say(`${inst.title ?? inst.key} moved to ${b.name}.`);
    });
  };
  // Section headers: the name folds and opens the section; in Edit layout also rename, move up or down, remove.
  const drawHeads = () => {
    bands.forEach((b, n) => {
      const head = b.el.querySelector('.k9-band-head'), s = secsNow().find((x) => x.id === b.id);
      if (!head || !s) return;
      b.name = s.name;
      b.el.setAttribute('aria-label', s.name);
      const name = esc(s.name);
      const tool = (act, ico, label, off = false) => `<button type="button" class="k9-band-btn" data-k9="${act}" aria-label="${label}: ${name}" title="${label}"${off ? ' disabled' : ''}>${icon(ico)}</button>`;
      const sv = secView(views, current(st).name, s.id);
      const viewSw = `<span class="k9-viewsw" role="group" aria-label="View for every tile in ${name}">${VIEWS.map((v) => `<button type="button" class="k9-viewsw-btn" data-k9="sec-view" data-v="${v}" aria-pressed="${v === sv}">${VIEW_NAMES[v]}</button>`).join('')}</span>`;
      head.innerHTML = `<h2 class="k9-band-title"><button type="button" class="k9-band-fold" data-k9="fold" aria-expanded="${!s.folded}"${s.folded ? '' : ` aria-controls="k9-sec-${s.id}"`}>${icon('chevron')}<span>${name}</span></button></h2>`
        + `<span class="k9-band-tools">${tool('sec-rename', 'pencil', 'Rename section')}${tool('sec-up', 'up', 'Move section up', n === 0)}`
        + `${tool('sec-down', 'down', 'Move section down', n === bands.length - 1)}${tool('sec-tidy', 'tidy', 'Tidy section', !!s.folded)}${s.id === MAIN ? '' : tool('sec-remove', 'trash', 'Remove section')}</span>${viewSw}`;
    });
  };
  // Draws the current layout from scratch: its sections, then every shown tile in its section.
  const build = () => {
    closePeek(false, false); fitPx.clear();
    filling = true;
    for (const k of [...stops.keys()]) unmount(k);
    for (const b of grids()) b.grid.destroy(true);
    const list = bandList(), named = secsNow().length > 0;
    bandsEl.innerHTML = list.map((s) => (named
      ? `<section class="k9-band${s.folded ? ' is-folded' : ''}" data-sec="${s.id}"><header class="k9-band-head"></header>`
        + (s.folded ? '' : `<p class="k9-band-empty">Nothing here yet. In Edit layout, drag tiles into this section.</p><div class="grid-stack k9-grid" id="k9-sec-${s.id}"></div>`)
        + '</section>'
      : `<section class="k9-band" data-sec="${MAIN}"><div class="grid-stack k9-grid"></div></section>`)).join('');
    bands = list.map((s) => ({ id: s.id, name: s.name, folded: s.folded, el: bandsEl.querySelector(`[data-sec="${s.id}"]`) }));
    first = defaults();
    for (const b of bands) {
      if (b.folded) continue;
      b.gridEl = b.el.querySelector('.grid-stack');
      b.grid = GridStack.init(gridOpts(), b.gridEl);
      b.guides = attachGuides(b.grid, b.gridEl);
      b.gridEl.classList.toggle('k9-editing', editing);
      if (editing) b.guides.cells();
      wire(b);
    }
    fitCells();
    for (const b of grids()) {
      b.grid.batchUpdate();
      const at = target(b);
      for (const i of insts) if (at[i.key]) add(b, i, at[i.key]);
      b.grid.batchUpdate(false);
      b.cols = b.grid.getColumn();
    }
    drawHeads(); marks();
    filling = false;
  };

  const drawBar = () => {
    const cur = current(st);
    const pills = st.layouts.map((l, i) => `<button type="button" class="k9-pill" data-k9="switch" data-i="${i}" aria-pressed="${l.name === st.active}">${esc(l.name)}</button>`).join('');
    const btn = (act, ico, label, extra = '') => `<button type="button" class="k9-action${act === 'done' ? ' is-primary' : ''}" data-k9="${act}"${extra}>${icon(ico)}${label}</button>`;
    let tools;
    if (mode === 'new' || mode === 'rename' || mode === 'sec-add' || mode === 'sec-rename') {
      const sec = secsNow().find((x) => x.id === modeSec)?.name ?? '';
      const [label, value, go] = {
        new: ['Name for the new layout', '', 'Create layout'],
        rename: ['New name for ' + cur.name, cur.name, 'Rename'],
        'sec-add': ['Name for the new section', '', 'Add section'],
        'sec-rename': [`New name for the ${sec} section`, sec, 'Rename section'],
      }[mode];
      tools = `<form class="k9-name" data-k9="name-form" novalidate><label class="k9-sr" for="k9-name">${esc(label)}</label>`
        + `<input id="k9-name" class="k9-input" maxlength="${NAME_MAX}" autocomplete="off" placeholder="${mode.startsWith('sec') ? 'Status, Money, School…' : 'Business, Personal, School…'}" value="${esc(value)}" aria-describedby="k9-name-err">`
        + `<button type="submit" class="k9-action is-primary">${icon('check')}${go}</button>`
        + '<button type="button" class="k9-action" data-k9="cancel">Cancel</button><span id="k9-name-err" class="k9-err" role="alert"></span></form>';
    } else if (mode === 'wait-limit') {
      tools = `<form class="k9-name" data-k9="limit-form" novalidate><label for="k9-limit">${esc(titleOf(modeSec))}: decide after</label>`
        + `<input id="k9-limit" class="k9-input k9-input-num" type="number" inputmode="numeric" min="${LIMIT_MIN}" max="${LIMIT_MAX}" step="1" value="${data[WAIT_LIMIT]}" aria-describedby="k9-limit-err"><span>days</span>`
        + `<button type="submit" class="k9-action is-primary">${icon('check')}Save</button>`
        + '<button type="button" class="k9-action" data-k9="cancel">Cancel</button><span id="k9-limit-err" class="k9-err" role="alert"></span></form>';
    } else if (mode === 'wset') { // a widget's settings (settings.mjs): one field each, Save, Defaults, Cancel
      const defs = byKey.get(modeSec)?.settings ?? [], vals = mem.of(modeSec).values;
      const field = (d, i) => {
        const id = `k9-set-${i}`, at = `id="${id}" name="${esc(d.id)}" aria-describedby="k9-set-err"`;
        if (d.type === 'check') return `<label class="k9-set k9-set-check"><input type="checkbox" ${at}${vals[d.id] ? ' checked' : ''}>${esc(d.label)}</label>`;
        const input = d.type === 'choice'
          ? `<select class="k9-input" ${at}>${d.options.map((o) => `<option value="${esc(o)}"${o === vals[d.id] ? ' selected' : ''}>${esc(o)}</option>`).join('')}</select>`
          : d.type === 'number'
            ? `<input class="k9-input k9-input-num" type="number" inputmode="decimal" step="any"${d.min !== undefined ? ` min="${d.min}"` : ''}${d.max !== undefined ? ` max="${d.max}"` : ''} value="${esc(vals[d.id])}" ${at}>`
            : `<input class="k9-input" maxlength="${TEXT_MAX}" autocomplete="off" value="${esc(vals[d.id])}" ${at}>`;
        return `<span class="k9-set"><label for="${id}">${esc(d.label)}</label>${input}</span>`;
      };
      tools = `<form class="k9-name k9-set-form" data-k9="set-form" novalidate aria-label="${esc(titleOf(modeSec))} settings"><b class="k9-set-title">${esc(titleOf(modeSec))}</b>${defs.map(field).join('')}`
        + `<button type="submit" class="k9-action is-primary">${icon('check')}Save</button>`
        + `<button type="button" class="k9-action" data-k9="set-defaults">${icon('reset')}Defaults</button>`
        + '<button type="button" class="k9-action" data-k9="cancel">Cancel</button><span id="k9-set-err" class="k9-err" role="alert"></span></form>';
    } else if (mode === 'delete' || mode === 'reset' || mode === 'sec-remove' || mode === 'wdel') {
      const sec = secsNow().find((x) => x.id === modeSec)?.name ?? '';
      const main = secsNow().find((x) => x.id === MAIN)?.name ?? 'Everything else';
      const [ask, yes, ico] = {
        delete: [`Delete the “${esc(cur.name)}” layout? Its arrangement can't be brought back.`, 'Delete layout', 'trash'],
        reset: [`Reset “${esc(cur.name)}”? Every widget goes back to its starting spot, hidden ones come back, community ones go back to Add widget, and its sections are removed.`, 'Reset layout', 'reset'],
        'sec-remove': [`Remove the “${esc(sec)}” section? Its tiles move to ${esc(main)}.`, 'Remove section', 'trash'],
        wdel: [`Delete the “${esc(titleOf(modeSec))}” widget you made? It is kept only in this browser, so it can't be brought back.`, 'Delete widget', 'trash'],
      }[mode];
      tools = `<p class="k9-confirm">${ask}</p>`
        + `<button type="button" class="k9-action is-danger" data-k9="${mode}-yes">${icon(ico)}${yes}</button>`
        + '<button type="button" class="k9-action" data-k9="cancel">Keep it</button>';
    } else if (editing) {
      tools = btn('add', 'widget', 'Add widget', ` aria-expanded="${adding}" aria-controls="k9-add-list"`) + btn('new', 'plus', 'New layout') + btn('rename', 'pencil', 'Rename')
        + btn('delete', 'trash', 'Delete', st.layouts.length < 2 ? ' disabled title="The last layout can\'t be deleted"' : '')
        + btn('sec-add', 'rows', 'Add section', secsNow().length >= MAX_SECTIONS ? ` disabled title="Up to ${MAX_SECTIONS} sections"` : '')
        + btn('reset', 'reset', 'Reset') + btn('done', 'check', 'Done');
    } else {
      tools = readOnly ? '<span class="k9-note">Read-only here: change, run or answer things on the desktop.</span>' : btn('omakase', 'sparkles', 'Omakase', ` aria-expanded="${!!omk}" aria-controls="k9-omk" title="Build with an agent: an agent makes a widget for you"`) + btn('edit', 'edit', 'Edit layout');
      // A community tile whose widget is neither built in nor installed (dropped from the list, placed by an agent, or from
      // a newer P9): its spot stays in the layout, and this says so with the way back (+ Add lists it from GitHub; adding it fills the kept spot).
      const lost = Object.keys(cur.items).filter((k) => k.startsWith('folder:ekiben:') && !byKey.has(k) && !Object.hasOwn(pins, k.slice(14)));
      if (lost.length) tools += `<span class="k9-note" data-k9-lost>${esc(lost.map((k) => k.slice(14)).join(', '))} ${lost.length === 1 ? 'is' : 'are'} not installed. `
        + (readOnly ? 'Install it from Ekiben on the desktop to bring the tile back.</span>' : `Install from Ekiben to bring the tile back.</span>${btn('lost', 'plus', 'Install from Ekiben')}`);
    }
    bar.classList.toggle('is-pinned', mode === 'wset' || mode === 'wait-limit'); // a tile's own form: stays in view, the page does not jump to the top
    bar.innerHTML = `<h1 class="k9-title">Bento</h1><div class="k9-layouts${st.layouts.length === 1 ? ' is-solo' : ''}" role="group" aria-label="Layouts">${pills}</div><div class="k9-tools">${tools}</div>`;

    const hidden = cur.hidden.filter((k) => byKey.has(k));
    tray.hidden = !editing;
    tray.innerHTML = hidden.length
      ? '<p>Hidden widgets:</p>' + hidden.map((k) => `<button type="button" class="k9-action" data-k9="show" data-i="${insts.indexOf(byKey.get(k))}">${icon('show')}${esc(titleOf(k))}</button>`).join('')
      : '<p>Drag a tile to move it, pull an edge or corner to resize it. The eye button hides a widget; it waits here to come back.'
        + (secsNow().length ? ' Drag a tile onto another section to move it there.' : ' Add section splits the board into named groups.') + '</p>';
    const mine = insts.filter((i) => i.hand && !i.copy); // a copy is not a widget to delete: Hide takes it off
    tray.innerHTML += `<label class="k9-agent" title="The agent Omakase asks to build a widget">Omakase agent <select class="k9-input" data-k9="agent">${AGENTS.map((a) => `<option value="${esc(a.id)}"${a.id === agent ? ' selected' : ''}>${esc(a.name)}</option>`).join('')}</select></label>`;
    tray.innerHTML += (mine.length ? '<p>Made by hand:</p>' + mine.map((i) => `<button type="button" class="k9-action" data-k9="wdel" data-key="${esc(i.key)}">${icon('trash')}Delete ${esc(i.title)}</button>`).join('') : '')
      + refusedHtml(folders.refused);
    drawAdd();
  };

  // + Add: every widget K9 knows, in its group. Redrawn only when what it shows changed (its previews are live frames).
  let adding = false, shared = null, addSig = '', previews = [];
  // The community catalog (catalog.mjs, loaded with the panel): null, { loading }, { say } or { items, same }. Read from
  // GitHub when the panel opens and on Try again, never otherwise; dropped when the panel closes.
  let cat = null, catN = 0;
  const loadCat = () => {
    const n = ++catN;
    cat = { loading: true };
    import('./catalog.mjs').then((m) => m.readCatalog(bridge).then((c) => ({ ...c, same: m.sameWidget })), () => ({ say: 'The community list did not load. Try again.' }))
      .then((c) => { if (n === catN && !stopped) { cat = c; drawAdd(); } });
  };
  // Main's copy differs from the one installed: by tree sha for a copy installed here, by its fields for one that came with P9.
  const moved = (c) => { const i = byKey.get(c.key); return Boolean(i && c.inst && (i.pin ? i.pin.tree !== c.tree : !cat.same(i, c.inst))); };
  const drawAdd = () => {
    const cur = current(st), hidden = new Set(cur.hidden), open = adding && editing;
    if (open && !cat) loadCat();
    const there = (i) => onBoard(cur, i) && !hidden.has(i.key);
    const found = open && cat?.items ? cat.items : [];
    // The tree of each installed copy the space file holds (null: kept in this browser, saved at once).
    const keptTree = fileBoard ? Object.fromEntries(Object.entries(JSON.parse(boardSeen)?.pins ?? {}).map(([s, p]) => [s, p?.tree])) : null;
    const unsaved = (i) => Boolean(keptTree && i.pin && keptTree[i.pin.slug] !== i.pin.tree);
    // A tile of this layout whose community widget is not installed and that Community does not list: Install
    // can't bring it back, so + Add says so and offers Remove tile (the bar's note sends the user here).
    const stray = cat?.items ? Object.keys(cur.items).filter((k) => k.startsWith('folder:ekiben:') && !byKey.has(k) && !Object.hasOwn(pins, k.slice(14)) && !found.some((c) => c.slug === k.slice(14))) : []; // one listed but not loaded: its Try again
    const sig = open ? JSON.stringify([insts.map(there), insts.map(unsaved), shared, cat?.loading ?? null, cat?.say ?? null, Object.keys(pins), found.map((c) => [c.key, byKey.has(c.key), moved(c)]), stray]) : '';
    if (sig === addSig) return;
    addSig = sig;
    for (const stop of previews) stop();
    previews = [];
    addEl.hidden = !open;
    if (!open) { addEl.innerHTML = ''; cat = null; catN++; return; }
    const prevs = [];
    // c: the catalog entry for this widget, if any (an Add that installs it, or an Update when main has a newer copy).
    const item = (i, c = null) => {
      const n = insts.indexOf(i), name = esc(i.title ?? i.key), ci = c ? found.indexOf(c) : -1;
      const act = n < 0 ? `<button type="button" class="k9-action" data-k9="get" data-c="${ci}" aria-label="Add ${name}">${icon('plus')}Add</button>`
        : there(i) ? `<span class="k9-add-on">${icon('check')}On the board</span><button type="button" class="k9-action" data-k9="add-copy" data-i="${n}" aria-label="Add another ${name}">${icon('plus')}Add another</button>`
        : `<button type="button" class="k9-action" data-k9="add-one" data-i="${n}" aria-label="Add ${name}">${icon('plus')}Add</button>`;
      const update = n >= 0 && c && moved(c) ? `<button type="button" class="k9-action" data-k9="get" data-c="${ci}" aria-label="Update ${name} to the newest copy">${icon('check')}Update</button>` : '';
      // One that comes with P9 uses its own copy; Install from Ekiben takes main's copy into the space instead (as Update does).
      const install = n >= 0 && !i.pin && c?.inst && !moved(c) ? `<button type="button" class="k9-action" data-k9="get" data-c="${ci}" aria-label="Install ${name} from Ekiben">${icon('out')}Install from Ekiben</button>` : '';
      // A catalog entry not added yet (n < 0) carries the pin it would get, so only one on the board's list says installed.
      const from = groupOf(i) !== 'ekiben' || n < 0 ? '' : i.pin ? `Installed from Ekiben at ${esc(String(i.pin.commit ?? '').slice(0, 7))}.${unsaved(i) ? ' Not saved yet.' : ''}` : 'Comes with P9.';
      const remove = i.pin && Object.hasOwn(pins, i.pin.slug) && byKey.get(i.key) === i ? `<button type="button" class="k9-action" data-k9="unpin" data-slug="${esc(i.pin.slug)}" data-key="${esc(i.key)}" aria-label="Remove ${name}">${icon('x')}Remove</button>` : '';
      const gone = i.pin && cat?.items && !cat.items.some((x) => x.slug === i.pin.slug) ? '<p class="k9-add-about">No longer on main: this copy keeps working until you remove it.</p>' : '';
      const share = groupOf(i) === 'tezukuri' ? `<button type="button" class="k9-action" data-k9="share" data-i="${n}" aria-label="Share ${name} to Ekiben, the community catalog" title="Share to the community catalog">${icon('out')}Share to Ekiben</button>` : '';
      const needs = needsOf(i);
      if (i.type === 'folder') prevs.push(i);
      return `<li class="k9-add-item" data-key="${esc(i.key)}"><div class="k9-add-head"><h4>${name}</h4>${i.author ? `<span class="k9-add-by">by ${esc(i.author)}</span>` : ''}</div>`
        + (i.text ? `<p class="k9-add-about">${esc(i.text)}</p>` : '') + (needs ? `<p class="k9-add-about">${esc(needs)}</p>` : '')
        + (i.type === 'folder' ? `<div class="k9-cardbox k9-add-prev" data-prev="${prevs.length - 1}" style="--k9-ah:${Number(i.size?.h) || 3}"></div><p class="k9-note" data-k9-cardnote hidden></p>` : '')
        + (from ? `<p class="k9-add-about k9-add-from">${from}</p>` : '') + gone + `<div class="k9-omk-row">${act}${update}${install}${remove}${share}</div></li>`;
    };
    const EMPTY = { makunouchi: 'None in this space yet: built-in widgets come from its sections. Add a section in P9 and it shows here.', tezukuri: 'None yet. Ask an agent for one: Omakase, outside Edit layout.', ekiben: 'No community widgets yet.' };
    const catOf = (i) => found.find((c) => c.key === i.key) ?? null;
    const newOnes = found.filter((c) => c.inst && !byKey.has(c.key)), broken = found.filter((c) => !c.inst).length;
    // An installed copy that no longer loads (withPins left it out): listed so it can still be removed from the file.
    const dead = Object.keys(pins).filter((s) => !insts.some((i) => i.pin?.slug === s)).map((s) => `<li class="k9-add-item"><div class="k9-add-head"><h4>${esc(s)}</h4></div>`
      + `<p class="k9-add-about">This installed copy does not load.</p><div class="k9-omk-row"><button type="button" class="k9-action" data-k9="unpin" data-slug="${esc(s)}" aria-label="Remove ${esc(s)}">${icon('x')}Remove</button></div></li>`);
    const strays = stray.map((k) => `<li class="k9-add-item" data-key="${esc(k)}"><div class="k9-add-head"><h4>${esc(k.slice(14))}</h4></div>`
      + '<p class="k9-add-about">A tile on this layout, but Ekiben has no copy of this widget to install. Remove the tile, or add the widget\'s folder to this space.</p>'
      + `<div class="k9-omk-row"><button type="button" class="k9-action" data-k9="stray-drop" data-key="${esc(k)}" aria-label="Remove the ${esc(k.slice(14))} tile">${icon('x')}Remove tile</button></div></li>`);
    const catNote = cat?.loading ? '<p class="k9-note" role="status">Looking on GitHub for community widgets…</p>'
      : cat?.say ? `<p class="k9-note" role="status">${esc(cat.say)} <button type="button" class="k9-action" data-k9="cat-again">Try again</button></p>`
      : broken ? `<p class="k9-note">${broken === 1 ? 'One community widget' : broken + ' community widgets'} on GitHub did not load. <button type="button" class="k9-action" data-k9="cat-again">Try again</button></p>` : '';
    const lists = GROUPS.map((g) => {
      const mine = insts.filter((i) => groupOf(i) === g.id && !i.copy);
      const rows = [...mine.map((i) => item(i, g.id === 'ekiben' ? catOf(i) : null)), ...(g.id === 'ekiben' ? [...newOnes.map((c) => item(c.inst, c)), ...dead, ...strays] : [])];
      return `<section class="k9-add-group" aria-labelledby="k9-add-${g.id}"><h3 id="k9-add-${g.id}" title="${g.about}">${g.name} <small>${g.sub}</small></h3>` + (g.id === 'ekiben' ? catNote : '')
        + (rows.length ? `<ul class="k9-add-list">${rows.join('')}</ul>` : g.id === 'ekiben' && cat?.loading ? '' : `<p class="k9-note">${EMPTY[g.id]}</p>`) + '</section>';
    }).join('');
    let note = '';
    if (shared) {
      const what = esc(titleOf(shared.key));
      note = shared.where
        ? `<p class="k9-omk-text k9-add-shared" role="status" tabindex="-1">The Ekiben draft for ${what} is saved in <code>${esc(shared.where)}</code>: the two files and the PR text. Nothing was sent; open a pull request on P9 from it when you're ready.</p>`
        : `<div class="k9-add-shared" tabindex="-1"><p class="k9-omk-text" id="k9-share-how">${shared.error ? `The draft could not be saved here (${esc(shared.error)}). ` : ''}The Ekiben draft for ${what}: copy it into a pull request on P9. Nothing was sent.</p>`
          + `<textarea id="k9-share-text" class="k9-input k9-omk-prompt" rows="8" readonly aria-describedby="k9-share-how">${esc(shared.text)}</textarea>`
          + `<div class="k9-omk-row"><button type="button" class="k9-action is-primary" data-k9="share-copy">${icon('copy')}Copy draft</button></div></div>`;
    }
    const had = addEl.contains(document.activeElement);
    addEl.innerHTML = '<div class="k9-add-top"><h2 id="k9-add-title" class="k9-omk-title">Add a widget <small>built in, custom, or from the community</small></h2>'
      + '<button type="button" class="k9-action" data-k9="add">Close</button></div>' + note + `<div id="k9-add-list" class="k9-add-groups">${lists}</div>`;
    for (const box of addEl.querySelectorAll('[data-prev]')) {
      const i = prevs[+box.dataset.prev];
      if (!framePage) { box.innerHTML = '<p class="k9-note">Previews show inside P9 only.</p>'; continue; }
      previews.push(frameWithData(box.closest('li'), box, { page: framePage, title: 'Preview of ' + (i.title ?? i.key), html: withSettings(i.html, valuesOf(i.settings, {}), null), bridge })); // no dataId: a preview never gets P9's data
    }
    // The redraw replaced the focused button (the catalog arriving, a row gone): focus stays in the panel, on Close.
    if (had && !addEl.contains(document.activeElement)) addEl.querySelector('[data-k9="add"]')?.focus();
  };
  // A deleted widget: it and its copies leave every layout, with their views and Minimal widths.
  const dropWidget = (key) => {
    st = { ...st, layouts: st.layouts.map((l) => { const items = { ...l.items }; for (const k of Object.keys(items)) if (k === key || copyBase(k) === key) delete items[k]; return { ...l, items, hidden: l.hidden.filter((k) => k !== key) }; }) };
    setViews(dropTile(views, key)); // saves the board (or the browser's views) with it
    if (!fileBoard) { try { saveLayouts(storage, space, st); } catch { /* storage full or blocked */ } }
  };
  // Keys with a spot in the layout that are not on the board: hidden, or their widget is gone.
  const unseen = (cur) => [...cur.hidden, ...Object.keys(cur.items).filter((k) => !byKey.has(k))];
  // Puts a widget on the board: a hidden one back where it was, a community one at the bottom of its section.
  const putOn = (inst) => {
    const cur = current(st);
    cur.hidden = cur.hidden.filter((k) => k !== inst.key);
    // A copy with no spot yet goes in the section of the widget it copies.
    const sid = secOf(cur, !cur.items[inst.key] && inst.copy ? inst.copy : inst.key), band = bands.find((x) => x.id === sid);
    // A community widget has no spot yet: its own size (12-column units, 64px rows) on this board, not the packer's
    // (a lone tile would widen to fill the row).
    const own = () => { const z = inst.size ?? sizeFor(inst.shape); return { w: clamp(z.w * 2, 1, COLUMNS), h: toSquares(z.h, sq()) }; };
    const { w, h } = cur.items[inst.key] ?? first[inst.key] ?? (inst.copy && cur.items[inst.copy]) ?? own();
    if (band?.grid) {
      const el = add(band, inst, { w, h, autoPosition: true });
      keep(); placeAll();
      return tileEl(inst.key) ?? el;
    }
    // its section is folded: open it
    if (!cur.items[inst.key]) { const y = bottomOf(cur.items, sid, unseen(cur)); cur.items[inst.key] = sid === MAIN ? { x: 0, y, w, h } : { x: 0, y, w, h, s: sid }; }
    Object.assign(cur, foldSection(cur, sid, false));
    persist(); build();
    return tileEl(inst.key);
  };

  // + Omakase: a sentence in, an agent writes the widget (omakase.mjs). Make it by hand is the fallback: name, one line, card.html.
  const drawOmakase = () => {
    omkEl.hidden = !omk;
    if (!omk) { omkEl.innerHTML = ''; return; }
    const top = '<h2 id="k9-omk-title" class="k9-omk-title" title="Build with an agent">Omakase <small>say what it should show; an agent makes it</small></h2>';
    const close = (label = 'Cancel') => `<button type="button" class="k9-action" data-k9="omakase-close">${label}</button>`;
    let body;
    if (omk.step === 'ask' || omk.step === 'wait') {
      body = '<form class="k9-omk-form" data-k9="omakase-form" novalidate><label for="k9-ask">What should the widget show?</label>'
        + `<textarea id="k9-ask" class="k9-input" rows="2" maxlength="${ASK_MAX}" placeholder="Show my open pull requests" aria-describedby="k9-ask-err">${esc(omk.ask ?? '')}</textarea>`
        + `<span id="k9-ask-err" class="k9-err" role="alert"></span><p class="k9-omk-agent">Goes straight to <b>${esc(agentName(agent))}</b> in a new P9 chat. Pick the agent in Edit layout.</p><div class="k9-omk-row">`
        + `<button type="submit" class="k9-action is-primary"${omk.step === 'wait' ? ' disabled' : ''}>${icon('sparkles')}${omk.step === 'wait' ? 'Starting the agent…' : 'Ask an agent'}</button>`
        + `<button type="button" class="k9-action" data-k9="omakase-hand">${icon('pencil')}Make it by hand</button>${close()}</div></form>`;
    } else if (omk.step === 'sent') {
      body = `<p class="k9-omk-text">${esc(agentName(omk.agent))} is making it in the P9 chat “${esc(omk.title)}”. When it says done, reload Bento to see the widget.</p>`
        + `<div class="k9-omk-row">${openChat ? `<button type="button" class="k9-action is-primary" data-k9="omakase-open">${icon('out')}Open the chat</button>` : ''}${close('Done')}</div>`;
    } else if (omk.step === 'failed') {
      const who = esc(agentName(omk.agent));
      body = `<p class="k9-omk-text">${/is not installed/.test(omk.error) ? `${who} is not installed on this computer: pick another agent in Edit layout, or install it and send again in the chat.`
        : `${who} did not start in the P9 chat “${esc(omk.title)}”: ${esc(omk.error)}`}</p>`
        + `<div class="k9-omk-row">${openChat ? `<button type="button" class="k9-action is-primary" data-k9="omakase-open">${icon('out')}Open the chat</button>` : ''}${close('Done')}</div>`;
    } else if (omk.step === 'copy') {
      body = `<p class="k9-omk-text" id="k9-omk-how">${omk.chat ? `P9 made the chat “${esc(omk.title)}” but did not send the prompt. Copy it, paste it into that chat and send it.`
        : 'P9 could not start the chat from here. Copy this prompt, paste it into a new P9 chat and send it.'} When the agent says done, reload Bento.</p>`
        + `<textarea id="k9-omk-prompt" class="k9-input k9-omk-prompt" rows="8" readonly aria-describedby="k9-omk-how">${esc(omk.prompt)}</textarea>`
        + `<div class="k9-omk-row"><button type="button" class="k9-action is-primary" data-k9="omakase-copy">${icon('copy')}Copy prompt</button>${close('Done')}</div>`;
    } else {
      body = '<form class="k9-omk-form" data-k9="hand-form" novalidate><p class="k9-omk-text">Kept in this browser only. The page runs in P9\'s card frame: no network.</p>'
        + '<label for="k9-hand-name">Name</label><input id="k9-hand-name" class="k9-input" maxlength="40" autocomplete="off" aria-describedby="k9-hand-err">'
        + '<label for="k9-hand-about">What it shows</label><input id="k9-hand-about" class="k9-input" maxlength="200" autocomplete="off" aria-describedby="k9-hand-err">'
        + '<label for="k9-hand-html">card.html (inline CSS and JS only)</label><textarea id="k9-hand-html" class="k9-input k9-omk-prompt" rows="8" spellcheck="false" aria-describedby="k9-hand-err"></textarea>'
        + `<span id="k9-hand-err" class="k9-err" role="alert"></span><div class="k9-omk-row"><button type="submit" class="k9-action is-primary">${icon('check')}Add widget</button>${close()}</div></form>`;
    }
    omkEl.innerHTML = top + `<div id="k9-omk">${body}</div>`;
  };
  const omakase = (next) => {
    omk = next; drawOmakase(); drawBar();
    if (!omk) return refocus('omakase');
    (omkEl.querySelector('#k9-ask:not([disabled]), #k9-hand-name, [data-k9="omakase-copy"], [data-k9="omakase-open"]') ?? omkEl.querySelector('button'))?.focus();
  };
  // Draws the board again from P9's answer (a widget was added or deleted here); note is said once it is up.
  let watch = null; // the ResizeObserver below, let go on a remount
  let redrawing = false, stopped = false, pollT = 0; // the refresh below; a remount ends it (the new board starts its own)
  const onAsk = () => void refresh(); // k9:refresh on outer: the host says P9 changed (a space switch)
  // Ends this board: its read timer, cards, previews, grids and watchers. k9:stop on outer: the host turned the board off
  // (P9's Bento switched off in Settings), so nothing of it keeps running or reading.
  const teardown = () => {
    stopped = true; clearTimeout(pollT); outer.removeEventListener('k9:refresh', onAsk); outer.removeEventListener('k9:stop', teardown);
    if (boardT && !redrawing) { clearTimeout(boardT); void sendBoard(); } // Bento switched off: a change waiting for its write goes now
    clearTimeout(boardT); boardT = null;
    if (fileBoard && (sending || (edited && boardText(fileForm()) !== boardSeen))) held.set(heldKey(space, fileNow), { born, st: structuredClone(st), views: structuredClone(views), pins: structuredClone(pins), seen: boardSeen, why: noteEl.dataset.why === 'legacy' ? null : noteEl.dataset.why ?? null, error: noteEl.dataset.error, theirs, legacy: fromLegacy });
    for (const k of [...stops.keys()]) unmount(k);
    for (const stop of previews) stop();
    for (const b of grids()) b.grid.destroy(true);
    bands = []; // a timer or resize already queued now finds no grid to touch
    menu?.close('outside'); closePeek(false, false);
    clearTimeout(relayout);
    watch?.disconnect();
  };
  // overview: an answer already read; focusKey: the tile that had focus, given it back on the new board.
  const remount = (note, overview = null, focusKey = null) => {
    redrawing = true; teardown();
    return mountK9(outer, { ...opts, note, editing, adding, overview, focusKey });
  };

  const setEditing = (on) => {
    if (on && omk) { omk = null; drawOmakase(); }
    editing = on; mode = null; modeSec = null;
    if (!on) { adding = false; shared = null; }
    bandsEl.classList.toggle('is-editing', on);
    for (const b of grids()) {
      b.grid.setStatic(!on);
      b.gridEl.classList.toggle('k9-editing', on);
      if (on) b.guides.cells(); else b.guides.clear();
      for (const el of b.grid.getGridItems()) keyboard(el);
    }
    drawBar();
    if (!on) settle();
  };
  const refocus = (act, sec) => (act === 'wait-limit' || act === 'wset' ? tileEl(sec)?.querySelector('[data-k9="menu"]') : act === 'wdel' ? [...tray.querySelectorAll('[data-k9="wdel"]')].find((x) => x.dataset.key === sec)
    : sec ? bandsEl.querySelector(`[data-sec="${sec}"] [data-k9="${act}"]`) : bar.querySelector(`[data-k9="${act}"]`))?.focus();
  // Moves a tile into section `to` at row y (BOTTOM = under its tiles), keeping its size. On the phone column the move is written
  // straight into the layout (keep() saves only the full grid), then the board is drawn again.
  const moveTo = (el, from, to, y) => {
    const key = el.gridstackNode.id, inst = byKey.get(key);
    if (!inst || !to) return null;
    const cur0 = current(st);
    if (y === BOTTOM) y = to.grid && wide() ? to.grid.getRow() : bottomOf(cur0.items, to.id, [key, ...unseen(cur0)]);
    const { x } = el.gridstackNode, pos = { x, y, ...normOf(key) };
    if (to.grid && wide()) {
      unmount(key);
      from.grid.removeWidget(el);
      const moved = add(to, inst, pos);
      keep(); placeAll();
      // add() drew it with the old section's view; a section shown Minimal or Expanded draws it again in its own.
      if (moved && moved.dataset.view !== viewNow(key)) repaint(key);
      say(`${titleOf(key)} moved to ${to.name}.`);
      return moved;
    }
    const cur = current(st), was = cur.items[key] ?? first[key] ?? pos;
    cur.items[key] = to.id === MAIN ? xywh({ ...was, y }) : { ...xywh({ ...was, y }), s: to.id };
    if (to.folded) Object.assign(cur, foldSection(cur, to.id, false)); // a folded section opens to take it
    persist(); build(); if (wide()) keep();
    say(`${titleOf(key)} moved to ${to.name}.`);
    return tileEl(key);
  };
  // Sends a tile to the section above (dir -1) or below (1): to the bottom of the one above, the top of the one below.
  const sendTo = (el, from, dir) => {
    const key = el.gridstackNode.id, to = bands[bands.indexOf(from) + dir];
    if (!secsNow().length) return say('There are no sections yet. Add one with Add section.');
    if (!to || !byKey.get(key)) return say(`${titleOf(key)} is already in the ${dir < 0 ? 'top' : 'bottom'} section.`);
    moveTo(el, from, to, dir < 0 ? BOTTOM : 0)?.focus();
  };
  // Hides a tile; it comes back from Hidden widgets or Add widget in Edit layout.
  const hideTile = (el) => {
    const key = el?.gridstackNode?.id, band = el && bandOf(el);
    if (!key || !band) return;
    const cur = current(st);
    keep();
    const copy = !!byKey.get(key)?.copy;
    if (copy) delete cur.items[key]; else cur.hidden = [...cur.hidden, key];
    unmount(key);
    band.grid.removeWidget(el);
    if (colsNow() === 1) placeAll(); // the phone column is P9's order, not the user's: no hole is kept
    persist(); marks(); drawBar();
    const edit = bar.querySelector('[data-k9="edit"]'), roomy = !!edit?.offsetParent; // Edit layout is not offered on a phone
    if (editing && !copy) tray.querySelector(`[data-k9="show"][data-i="${insts.indexOf(byKey.get(key))}"]`)?.focus(); // a copy never goes to Hidden widgets
    else if (editing) (adding ? addEl.querySelector('[data-k9="add"]') : bar.querySelector('[data-k9="done"]'))?.focus(); // no Edit button while editing
    else (roomy ? edit : bar.querySelector('[data-k9="omakase"]'))?.focus();
    if (copy) return say(`${titleOf(key)} is off the board.`);
    say(`${titleOf(key)} hidden. ${editing ? 'Show it again from Hidden widgets.' : `Bring it back in Edit layout${roomy ? '' : ' on a wider screen'}, from Hidden widgets or Add widget.`}`);
  };

  // The peek (design round 4): a Minimal tile's Normal view over the board, so the layout never changes. A click on the
  // Minimal line (or Enter on it) opens it; Esc, its close button, a press outside or the same line again closes it.
  // Every Minimal line opens a centred pop-up (round 5a fixes 2 and 3): a dimmed backdrop, Tab stays inside, scrolling or a
  // resize (a phone keyboard) leaves it open, the backdrop closes it only when nothing is typed. A tile without a form opens at
  // its Normal size; one with a form (inst.form: the Brain dump) at the form's size, and a save closes it (ctx.done).
  let peek = null; // { key, el, stop, btn, out, onEsc, veil }
  // restore: the board's copy of the tile, stopped while the pop-up was open, is drawn and started again.
  function closePeek(back, restore = true) {
    if (!peek) return;
    const p = peek; peek = null;
    p.stop(); p.el.remove(); p.veil.remove(); document.documentElement.classList.remove('k9-modal-open');
    removeEventListener('pointerdown', p.out, true); removeEventListener('keydown', p.onEsc); removeEventListener('resize', p.fit);
    p.btn?.setAttribute('aria-expanded', 'false');
    if (restore) repaint(p.key);
    if (back) (p.btn?.isConnected ? p.btn : tileEl(p.key)?.querySelector('[data-k9="peek"]'))?.focus();
  }
  const openPeek = (tile) => {
    const key = tile?.gridstackNode?.id, inst = byKey.get(key), b = tile && bandOf(tile);
    if (!inst || !b) return;
    if (peek?.key === key) return closePeek(true);
    closePeek(false);
    // One live copy at a time: the board's copy stops (no second poller, no draft written twice), the pop-up's starts.
    unmount(key);
    const btn = tile.querySelector('[data-k9="peek"]'), n = normOf(key), form = !!inst.form;
    const el = document.createElement('div');
    el.className = 'k9-peek is-modal' + (form ? ' is-form' : ''); el.setAttribute('role', 'dialog'); el.tabIndex = -1;
    el.setAttribute('aria-label', titleOf(key)); el.setAttribute('aria-modal', 'true');
    el.innerHTML = `<div class="k9-peek-box">${safeRender(inst, data, 'norm')}</div>`
      + `<button type="button" class="k9-peek-close" data-k9="peek-close" aria-label="Close ${esc(titleOf(key))}" title="Close (Esc)">${icon('x')}</button>`;
    // The tile's Normal size, inside the box that clips the board (P9's Bento pane, else the window; a form sizes itself),
    // centred in that box by the stylesheet (--k9-ft its top, --k9-fh its height, --k9-fl its left, --k9-fw its width,
    // --k9-fx its middle); the veil covers that box only.
    const colW = b.gridEl.clientWidth / b.grid.getColumn(), cell = b.grid.getCellHeight() || sq();
    const veil = document.createElement('div'); veil.className = 'k9-veil'; // takes every press outside the pop-up
    const fit = () => {
      const a = fitArea(outer), ah = a.bottom - a.top, aw = a.right - a.left;
      const whole = !a.top && a.bottom === innerHeight && !a.left && a.right === document.documentElement.clientWidth; // K9's own page: CSS as before
      for (const [k, v] of [['--k9-ft', a.top], ['--k9-fh', ah], ['--k9-fl', a.left], ['--k9-fw', aw], ['--k9-fx', a.left + aw / 2]]) whole ? el.style.removeProperty(k) : el.style.setProperty(k, v + 'px');
      for (const [k, v] of [['top', a.top], ['bottom', innerHeight - a.bottom], ['left', a.left], ['right', document.documentElement.clientWidth - a.right]]) veil.style[k] = whole ? '' : v + 'px';
      if (form) return;
      const w = Math.min(Math.max(n.w * colW, 320), aw - 32), h = Math.min(Math.max(n.h * cell, 200), ah - 32);
      el.style.setProperty('--k9-pw', Math.round(w) + 'px'); el.style.setProperty('--k9-ph', Math.round(h) + 'px');
    };
    fit();
    outer.append(veil, el); document.documentElement.classList.add('k9-modal-open');
    const done = (words) => { closePeek(true); toast(words); };
    const stop = mountInstance(el.querySelector('.k9-peek-box'), inst, { bridge, framePage, view: 'norm', data, host: outer, openChat, startChat, openFolder, openFile, done, readOnly, mem, keepSort });
    const typed = () => [...el.querySelectorAll('textarea, input:not([type="file"])')].some((x) => x.value.trim());
    const side = () => outer.querySelector('.k9-side:not([hidden])'); // the Waiting panel opened from inside the pop-up
    const out = (e) => {
      if (e.target !== veil || side()) return;
      if (!typed()) return closePeek(true);
      toast('What you typed is kept here. Press Esc or the close button to leave.'); // a stray press must not lose it
    };
    const onEsc = (e) => {
      if (e.key === 'Escape' && !e.defaultPrevented) { e.preventDefault(); e.stopPropagation(); return closePeek(true); }
      if (e.key === 'Tab' && !side()?.contains(document.activeElement)) { // focus stays in the pop-up (the side panel keeps its own)
        const all = [...el.querySelectorAll('button:not(:disabled), textarea:not(:disabled), input:not(:disabled), [href]')].filter((x) => x.offsetParent !== null || x.type === 'file');
        const first = all[0], last = all[all.length - 1];
        if (e.shiftKey && (document.activeElement === first || document.activeElement === el)) { e.preventDefault(); last?.focus(); }
        else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first?.focus(); }
        else if (!el.contains(document.activeElement)) { e.preventDefault(); first?.focus(); }
      }
    };
    addEventListener('pointerdown', out, true); addEventListener('keydown', onEsc);
    peek = { key, el, stop, btn, out, onEsc, veil, fit };
    addEventListener('resize', fit); // a resized or turned window (or a phone keyboard) fits it again; closePeek removes it
    btn?.setAttribute('aria-expanded', 'true');
    // A mouse goes straight to the first box; a touch screen focuses the pop-up itself (no keyboard until a tap).
    const firstBox = form && globalThis.matchMedia?.('(pointer: fine)').matches ? el.querySelector('input:not([type="file"]), textarea') : null;
    (firstBox ?? el).focus();
    say(`${titleOf(key)}. Esc closes it.`);
  };

  // The tile menu (menu.mjs): right-click, Menu key or Shift+F10, a long press, or the tile's ⋯ button.
  let menu = null, shut = { key: null, at: 0 }; // menu: { key, close }; shut: the last menu closed by a press outside it
  const focusTile = (key, opts) => {
    const el = tileEl(key);
    (editing ? el : el?.querySelector('[data-k9="menu"]'))?.focus(opts);
  };
  // Scrolls by d so el goes back where it was: tries each scrolling parent, then the page, until el actually moves.
  const holdView = (el, d) => {
    const boxes = [];
    for (let p = el.parentElement; p && p !== document.body && p !== document.documentElement; p = p.parentElement) {
      const o = getComputedStyle(p).overflowY;
      if ((o === 'auto' || o === 'scroll') && p.scrollHeight > p.clientHeight) boxes.push(p);
    }
    boxes.push(document.scrollingElement ?? document.documentElement);
    for (const box of boxes) {
      const was = el.getBoundingClientRect().top;
      box.scrollTop += d;
      if (el.getBoundingClientRect().top !== was) return;
    }
  };
  const openTileMenu = (el, at, back) => {
    if (readOnly) return;
    const key = el?.gridstackNode?.id, inst = byKey.get(key), band = el && bandOf(el);
    if (!inst || !band) return;
    menu?.close('outside');
    const title = titleOf(key), more = el.querySelector('[data-k9="menu"]');
    more?.setAttribute('aria-expanded', 'true');
    const items = tileMenu({
      sections: secsNow().map((x) => ({ id: x.id, name: x.name })), here: band.id, wide: wide(),
      about: !!el.querySelector('.k9-about'), own: groupOf(inst) === 'tezukuri' && !inst.copy, hand: !!inst.hand && !inst.copy, view: el.dataset.view,
      wait: inst.type === 'waiting' ? data[WAIT_LIMIT] : undefined, settings: !!inst.settings?.length,
    });
    const m = openMenu(outer, {
      label: `${title}: tile menu`, items, x: at.x, y: at.y, anchor: el,
      onClose: (how) => {
        if (menu?.close === m.close) menu = null;
        more?.setAttribute('aria-expanded', 'false');
        if (how === 'outside') shut = { key, at: Date.now() };
        if (how === 'escape' || how === 'tab') (back?.isConnected && back !== document.body ? back : tileEl(key)?.querySelector('[data-k9="menu"]'))?.focus();
      },
      onPick: (it) => menuPick(it, key),
    });
    menu = { key, close: m.close };
  };
  const menuPick = (it, key) => {
    const el = tileEl(key), band = el && bandOf(el), inst = byKey.get(key), title = titleOf(key);
    if (!el || !band || !inst) return;
    const n = el.gridstackNode;
    switch (it.id) {
      case 'hide': return hideTile(el);
      case 'view': {
        const cur = current(st);
        setViews(setTileView(views, cur.name, key, it.v, secOf(cur, key)));
        paint(el, inst); placeAll(); focusTile(key);
        const follows = viewNow(key) === secView(views, cur.name, secOf(cur, key)) && secsNow().length;
        return say(`${title}: ${VIEW_NAMES[it.v]} view${follows ? `, the same as its section` : ''}.`);
      }
      case 'to-section': {
        const to = bands.find((x) => x.id === it.sec);
        if (!to || to === band) return;
        // The view stays put; it does not follow the tile (builder, 2026-11-29: "When a box is sent to another section, don't
        // follow it. That way I can go through and send everything"). Focus goes to the tile after it, else the one before.
        const order = band.grid.getGridItems().map((x) => x.gridstackNode).filter(Boolean).sort((a, b) => a.y - b.y || a.x - b.x);
        const i = order.findIndex((x) => x.id === key), stay = (order[i + 1] ?? order[i - 1])?.id;
        const anchorOf = () => (stay && tileEl(stay)) || bandsEl.querySelector(`[data-sec="${band.id}"]`) || bandsEl;
        const top0 = anchorOf().getBoundingClientRect().top;
        moveTo(el, band, to, BOTTOM);
        // Grids settle over the next frames (fitCells, and gridstack's 300 ms slide when tiles move), so the view is held
        // on every frame for 600 ms, not at a few set times (a hold at 320 ms let the view drift while tiles slid).
        const t0 = performance.now();
        const hold = () => {
          const a = anchorOf(), d = a.getBoundingClientRect().top - top0;
          if (Math.abs(d) > 1) holdView(a, d);
          if (performance.now() - t0 < 600) requestAnimationFrame(hold);
        };
        hold();
        if (stay) return focusTile(stay, { preventScroll: true });
        return bandsEl.querySelector(`[data-sec="${band.id}"] [data-k9="fold"]`)?.focus({ preventScroll: true });
      }
      case 'top': case 'bottom': {
        if (!wide()) return;
        const others = band.grid.getGridItems().filter((x) => x !== el).map((x) => x.gridstackNode);
        band.grid.update(el, it.id === 'top' ? { x: n.x, y: 0 } : bottomSpot(n, others, COLUMNS));
        keep(); placeAll(); keyboard(el); focusTile(key);
        return say(`${title} moved to the ${it.id} of ${secsNow().length ? band.name : 'the board'}.`);
      }
      case 'bigger': case 'smaller': {
        if (!wide() || el.dataset.view === 'exp') return;
        const z = stepSize(n, it.id === 'bigger' ? 1 : -1, COLUMNS);
        band.grid.update(el, el.dataset.view === 'min' ? { ...z, h: n.h } : z); // Minimal: one row, the width only
        minResized(el); keep(); keyboard(el); focusTile(key);
        return say(`${title} is now ${half(n.w)} wide, ${el.dataset.view === 'min' ? 'one line' : `${half(n.h)} tall`}.`);
      }
      case 'refresh':
        paint(el, inst); focusTile(key);
        return say(`${title} refreshed.`);
      case 'about': {
        const about = el.querySelector('.k9-about'), info = el.querySelector('[data-k9="about"]');
        if (!about) return;
        about.hidden = false; info?.setAttribute('aria-expanded', 'true');
        (info?.offsetParent ? info : el.querySelector('[data-k9="menu"]'))?.focus(); // a narrow tile hides (i) in Edit layout
        return say(about.textContent);
      }
      case 'share': {
        if (!wide()) return;
        if (!editing) setEditing(true);
        adding = true; shared = null; drawBar();
        return addEl.querySelector(`[data-k9="share"][data-i="${insts.indexOf(inst)}"]`)?.click();
      }
      case 'wait-limit': // the bar asks for the number (like a layout's name)
        mode = 'wait-limit'; modeSec = key; drawBar();
        bar.querySelector('#k9-limit')?.focus(); bar.querySelector('#k9-limit')?.select();
        return;
      case 'wset': // the bar asks for each setting (like Decide after N days)
        if (!inst.settings?.length) return;
        mode = 'wset'; modeSec = key; drawBar();
        return bar.querySelector('#k9-set-0')?.focus();
      case 'delete':
        if (!inst.hand || inst.copy) return;
        mode = 'wdel'; modeSec = key; drawBar();
        return bar.querySelector('[data-k9="cancel"]')?.focus();
      default:
    }
  };
  // The tile around target, or null to leave the browser's own menu (fields keep theirs: paste, spelling).
  const menuTarget = (target) => {
    const el = target?.closest?.('.grid-stack-item');
    if (!el || !bandsEl.contains(el) || !el.gridstackNode) return null;
    if (target.closest('input, textarea, select, [contenteditable=""], [contenteditable="true"]')) return null;
    return el;
  };
  let keyMenuAt = 0; // when the Menu key or Shift+F10 opened the menu: the contextmenu event that follows is the same press
  bandsEl.oncontextmenu = (e) => {
    if (keyMenuAt && Date.now() - keyMenuAt < 400) { keyMenuAt = 0; return e.preventDefault(); } // the Menu key / Shift+F10 already opened it
    keyMenuAt = 0;
    const el = readOnly ? null : menuTarget(e.target);
    if (!el || e.shiftKey) return; // Shift+right-click: the browser's own menu
    const sel = globalThis.getSelection?.();
    if (sel && !sel.isCollapsed && el.contains(sel.anchorNode)) return; // selected text: the browser's menu copies it
    e.preventDefault();
    clearTimeout(press?.t); press = null; // a phone's own long-press menu event: the timer below would open it twice
    openTileMenu(el, { x: e.clientX, y: e.clientY }, document.activeElement);
  };
  // A long press on a touch screen (no right button there). Moving the finger first is a scroll, not a press.
  let press = null, swallow = false;
  bandsEl.addEventListener('pointerdown', (e) => {
    clearTimeout(press?.t); press = null; keyMenuAt = 0; swallow = false;
    if (e.pointerType !== 'touch' || editing || readOnly) return;
    const el = menuTarget(e.target);
    if (!el) return;
    const at = { x: e.clientX, y: e.clientY };
    press = { ...at, t: setTimeout(() => { press = null; swallow = true; openTileMenu(el, at, null); }, 550) };
  });
  const unpress = (e) => {
    if (press && (e.type !== 'pointermove' || Math.hypot(e.clientX - press.x, e.clientY - press.y) > 10)) { clearTimeout(press.t); press = null; }
  };
  for (const t of ['pointerup', 'pointercancel', 'pointermove']) bandsEl.addEventListener(t, unpress);
  bandsEl.addEventListener('click', (e) => { if (swallow) { swallow = false; e.preventDefault(); e.stopPropagation(); } }, true); // the press's own click

  outer.onclick = (e) => {
    for (const open of outer.querySelectorAll('.k9-about:not([hidden])')) { // a click anywhere else closes an (i) text that is showing
      const host = open.closest(HOST);
      if (!host?.contains(e.target) || !e.target.closest('[data-k9="about"], .k9-about')) {
        open.hidden = true; host?.querySelector('[data-k9="about"]')?.setAttribute('aria-expanded', 'false');
      }
    }
    const a = e.target.closest?.('a.k9-link[href]');
    if (a && typeof bridge?.openLink === 'function') {
      e.preventDefault();
      Promise.resolve().then(() => bridge.openLink(a.href)).catch(() => say('That link did not open.'));
      return;
    }
    // Anywhere on a Minimal line (not its own buttons) peeks, outside Edit layout (there a press is a drag).
    const b = e.target.closest?.('[data-k9]') ?? (editing ? null : e.target.closest?.('.k9-min')?.querySelector('[data-k9="peek"]'));
    if (!b || b.disabled || !outer.contains(b) || (readOnly && !b.matches(LOOK_SEL))) return;
    const cur = current(st), secId = b.closest('[data-sec]')?.dataset.sec, sec = secsNow().find((x) => x.id === secId);
    switch (b.dataset.k9) {
      case 'switch': {
        const l = st.layouts[+b.dataset.i];
        if (!l || l.name === st.active) return;
        st.active = l.name; mode = null;
        persist(); build(); drawBar();
        bar.querySelector('[aria-pressed="true"]')?.focus();
        return say(`Showing the ${l.name} layout.`);
      }
      case 'edit':
        if (colsNow() !== COLUMNS) return say('Make the window wider to edit the layout.');
        setEditing(true); refocus('done');
        return say('Editing the layout. Drag a tile to move it, or focus one and use the arrow keys.');
      case 'lost':
        if (colsNow() !== COLUMNS) return say('Make the window wider to edit the layout.');
        adding = true; setEditing(true);
        return addEl.querySelector('[data-k9="add"]')?.focus();
      case 'done': setEditing(false); refocus('edit'); return say(`Layout ${cur.name} saved.`);
      case 'new': case 'rename': case 'delete': case 'reset': case 'sec-add': case 'sec-rename': case 'sec-remove':
        mode = b.dataset.k9; modeSec = sec?.id ?? null; drawBar();
        (bar.querySelector('#k9-name') ?? bar.querySelector('[data-k9="cancel"]'))?.focus();
        bar.querySelector('#k9-name')?.select();
        return;
      case 'cancel': { const back = mode, s = modeSec; mode = null; modeSec = null; drawBar(); return refocus(back, s); }
      case 'set-defaults': {
        const key = modeSec;
        if (!putWset(key, { set: undefined })) { bar.querySelector('#k9-set-err').textContent = 'This browser would not keep it (storage is blocked).'; return; }
        mode = null; modeSec = null; drawBar(); repaint(key); refocus('wset', key);
        return say(`${titleOf(key)} is back to its default settings.`);
      }
      case 'delete-yes': {
        const gone = cur.name;
        st = deleteLayout(st, gone); mode = null; setViews(dropViews(views, gone));
        persist(); build(); drawBar(); refocus('new');
        return say(`Deleted the ${gone} layout. Showing ${st.active}.`);
      }
      case 'reset-yes':
        cur.items = {}; cur.hidden = []; cur.sections = []; mode = null; modeSec = null; setViews(dropViews(views, cur.name));
        persist(); build(); drawBar(); refocus('reset');
        return say(`${cur.name} is back to the starting arrangement: every widget shown, no sections, community widgets back in Add widget.`);
      case 'fold': {
        if (!sec) return;
        if (mode) { mode = null; modeSec = null; drawBar(); } // an open rename or remove form would point at a stale section
        Object.assign(cur, foldSection(cur, sec.id, !sec.folded));
        persist(!editing); build(); refocus('fold', sec.id);
        return say(`${sec.name} ${sec.folded ? 'opened' : 'folded'}.`);
      }
      case 'sec-up': case 'sec-down': {
        if (!sec) return;
        mode = null; modeSec = null;
        Object.assign(cur, moveSection(cur, sec.id, b.dataset.k9 === 'sec-up' ? -1 : 1));
        persist(); build(); drawBar();
        (bandsEl.querySelector(`[data-sec="${sec.id}"] [data-k9="${b.dataset.k9}"]:not(:disabled)`) ?? bandsEl.querySelector(`[data-sec="${sec.id}"] [data-k9="fold"]`))?.focus();
        return say(`${sec.name} moved ${b.dataset.k9 === 'sec-up' ? 'up' : 'down'}.`);
      }
      // The board never packs a section on its own (a gap the user left stays); this packs it once, on request, keeping the
      // tiles' reading order (gridstack 'list'), and keep() saves it from the change event.
      case 'sec-tidy': {
        const g = bands.find((x) => x.id === sec?.id)?.grid;
        if (!g) return;
        // keep() saves only the full-width board, and a section with a Minimal or Expanded tile is already drawn packed.
        if (!wide()) return say('Tidy section works on the full-width board. Widen the window to tidy it.');
        if (g.getGridItems().some((el) => el.dataset.view && el.dataset.view !== 'norm')) return say(`${sec.name} is already shown packed. Switch its tiles to Normal to tidy their spots.`);
        if (mode) { mode = null; modeSec = null; drawBar(); }
        g.compact('list');
        return say(`${sec.name} tidied: its tiles moved up and left into the gaps.`);
      }
      case 'sec-remove-yes': {
        const gone = secsNow().find((x) => x.id === modeSec);
        mode = null; modeSec = null;
        if (!gone) { drawBar(); return refocus('sec-add'); }
        const arranged = Object.keys(cur.items).length > 0;
        Object.assign(cur, removeSection(cur, gone.id)); setViews(dropSection(views, cur.name, gone.id));
        persist(); build();
        if (arranged) keep(); // its tiles really moved; an unarranged board stays on the defaults
        drawBar(); refocus('sec-add');
        return say(`Removed the ${gone.name} section. Its tiles are now in ${secsNow().find((x) => x.id === MAIN)?.name ?? 'the board'}.`);
      }
      case 'hide': return hideTile(b.closest('.grid-stack-item'));
      case 'peek': return editing ? undefined : openPeek(b.closest('.grid-stack-item'));
      case 'peek-close': return closePeek(true);
      case 'sec-view': {
        if (!sec || !VIEWS.includes(b.dataset.v)) return;
        setViews(setSectionView(views, cur.name, sec.id, b.dataset.v));
        let own = 0;
        for (const x of grids()) for (const el of x.grid.getGridItems()) {
          const key = el.gridstackNode?.id, inst = byKey.get(key);
          if (inst && el.dataset.view !== viewNow(key)) paint(el, inst);
          if (inst && x.id === sec.id && viewNow(key) !== b.dataset.v) own++;
        }
        placeAll(); drawHeads();
        bandsEl.querySelector(`[data-sec="${sec.id}"] [data-k9="sec-view"][data-v="${b.dataset.v}"]`)?.focus();
        return say(`${sec.name}: ${VIEW_NAMES[b.dataset.v]} view.${own ? ` ${own === 1 ? 'One tile keeps its own view' : own + ' tiles keep their own view'} (set from its tile menu).` : ''}`);
      }
      case 'menu': {
        const key = b.closest('.grid-stack-item')?.gridstackNode?.id;
        if (shut.key === key && Date.now() - shut.at < 400) return; // this press just closed its menu: a toggle, not a reopen
        const r = b.getBoundingClientRect();
        return openTileMenu(b.closest('.grid-stack-item'), { x: r.right - 240, y: r.bottom + 4 }, b);
      }
      case 'show': {
        const inst = insts[+b.dataset.i];
        if (!inst) return;
        const el = putOn(inst);
        drawBar();
        el?.focus?.();
        return say(`${inst.title ?? inst.key} is back on the board.`);
      }
      case 'add':
        adding = !adding; shared = null;
        drawBar();
        return (adding ? addEl.querySelector('[data-k9="add"]') : bar.querySelector('[data-k9="add"]'))?.focus();
      case 'stray-drop': {
        const key = b.dataset.key;
        if (!Object.hasOwn(cur.items, key) || byKey.has(key)) return;
        delete cur.items[key]; cur.hidden = cur.hidden.filter((k) => k !== key);
        const v = views[cur.name]; // its view here goes too (dropTile would clear the other layouts' views of it as well)
        if (v) { const tiles = { ...v.tiles }, mins = { ...v.mins }; delete tiles[key]; delete mins[key]; setViews({ ...views, [cur.name]: { ...v, tiles, mins } }); }
        persist(); drawBar();
        return say(`Removed the ${key.slice(14)} tile.`);
      }
      case 'add-copy': { // the next free ~n on any layout, so a copy keeps its own settings wherever it is placed
        const base = insts[+b.dataset.i];
        if (!base || base.copy) return;
        let n = 2;
        while (byKey.has(base.key + '~' + n) || st.layouts.some((l) => Object.hasOwn(l.items ?? {}, base.key + '~' + n))) n++;
        if (n > 99) return say('That is as many copies as one widget can have.');
        const c = copyOf(base, base.key + '~' + n);
        insts.push(c); byKey.set(c.key, c);
        const el = putOn(c);
        drawBar();
        el?.focus?.();
        return say(`${c.title} is on the board.`);
      }
      case 'add-one': {
        const inst = insts[+b.dataset.i];
        if (!inst || (onBoard(cur, inst) && !cur.hidden.includes(inst.key))) return;
        const el = putOn(inst);
        drawBar();
        el?.focus?.();
        return say(`${inst.title ?? inst.key} is on the board.`);
      }
      // Installs a catalog widget (its copy at that commit, kept in the space file or this browser) and puts it on the board,
      // or replaces an installed copy with main's newer one in place (its spot and settings stay).
      case 'get': {
        const c = cat?.items?.[+b.dataset.c];
        if (!c?.inst) return;
        const more = { ...pins, [c.slug]: { commit: c.commit, tree: c.tree, json: c.json, html: c.html } };
        if (pinsTooBig(more)) return say('The installed community widgets would be too big for the space file together. Remove one first.');
        if (!fileBoard && !pinSave(storage, c)) return say('This browser would not store the widget (storage full or blocked).');
        pins = more;
        const old = byKey.get(c.key);
        if (old) {
          const was = Boolean(old.pin), cur = current(st), off = !onBoard(cur, old) || cur.hidden.includes(old.key);
          for (const k of Object.keys(old)) if (!Object.hasOwn(c.inst, k)) delete old[k];
          Object.assign(old, c.inst); repaint(old.key); drawAdd();
          if (off) { const el = putOn(old); drawBar(); el?.focus?.(); return say(`${old.title} is installed from Ekiben and on the board.`); } // putOn saves the board
          if (fileBoard) persist();
          return say(was ? `${old.title} is updated to the newest copy.` : `${old.title} now uses the copy installed from Ekiben.`);
        }
        insts.push(c.inst); byKey.set(c.key, c.inst); data[FOLDERS].push(c.inst);
        const el = putOn(c.inst);
        drawBar();
        el?.focus?.();
        return say(`${c.inst.title} is on the board.`);
      }
      case 'cat-again': loadCat(); return drawAdd();
      // openSetup answers true once the setup is open, or what to tell the user when it cannot be opened: that takes the
      // button's place in the note, so it is seen as well as read out.
      case 'setup': { const why = (r) => { const text = typeof r === 'string' ? r : NO_SETUP; say(text); const note = Object.assign(document.createElement('span'), { textContent: text, tabIndex: -1 }); b.replaceWith(note); note.focus(); };
        return void Promise.resolve().then(() => openSetup?.()).then((r) => r === true || why(r), why); }
      // Removes an installed community widget: its kept copy and its spot on every layout. One that comes with P9 keeps its
      // spot and goes back to P9's own copy, loaded or not. Any other copy that does not load has no tile: only its kept copy goes.
      case 'unpin': {
        const name = b.dataset.slug, gone = b.dataset.key ? byKey.get(b.dataset.key) : null;
        if (!Object.hasOwn(pins, name) || (gone && gone.pin?.slug !== name)) return;
        pins = { ...pins }; delete pins[name];
        if (!fileBoard) pinSave(storage, name); // a file's pins are its own; this browser's copy stays for the spaces still reading it
        if ((Array.isArray(widgets) ? widgets : []).some((w) => w?.group === 'ekiben' && w.from === name)) {
          if (fileBoard) persist();
          return remount(`${gone?.title ?? name} uses the copy that comes with P9 again.`);
        }
        if (gone) dropWidget(gone.key);
        else if (fileBoard) persist();
        return remount(`Removed the ${gone?.title ?? name} widget.`);
      }
      case 'share': {
        const inst = insts[+b.dataset.i];
        if (!inst || groupOf(inst) !== 'tezukuri') return;
        const d = shareDraft(inst);
        const show = (s) => { shared = s; drawAdd(); addEl.querySelector('.k9-add-shared')?.focus(); };
        if (typeof saveDraft !== 'function') { show({ key: inst.key, text: draftText(d) }); return say(`The Ekiben draft for ${inst.title} is ready to copy.`); }
        b.disabled = true;
        return Promise.resolve().then(() => saveDraft(d)).then(
          (r) => (typeof r?.where === 'string' ? show({ key: inst.key, where: r.where }) : show({ key: inst.key, text: draftText(d), error: String(r?.error ?? 'no answer') })),
          (e) => show({ key: inst.key, text: draftText(d), error: String(e?.message ?? e) }),
        ).then(() => say(shared?.where ? `Ekiben draft for ${inst.title} saved. Nothing was sent.` : `The Ekiben draft for ${inst.title} is ready to copy.`));
      }
      case 'share-copy': {
        const ta = addEl.querySelector('#k9-share-text');
        const pick = () => { ta?.focus(); ta?.select(); say(keyText('Copying was blocked. The draft is selected: press Ctrl+C.')); };
        return Promise.resolve().then(() => globalThis.navigator.clipboard.writeText(shared?.text ?? '')).then(() => say('Draft copied.'), pick);
      }
      case 'run': {
        const s = scriptOf(b.dataset.id);
        const runbox = b.closest(HOST)?.querySelector('[data-k9-runbox]');
        if (!s || !runbox) return;
        if (s.url) return Promise.resolve().then(() => bridge.openLink(s.url)).catch(() => say('That link did not open.'));
        const open = runbox.querySelector('form');
        if (open?.dataset.running) { open.scrollIntoView?.({ block: 'nearest' }); return open.querySelector('pre')?.focus(); } // still running: show it, don't start another
        runbox.innerHTML = runPanelHtml(s);
        const form = runbox.querySelector('form');
        form.scrollIntoView?.({ block: 'nearest' }); // the tile scrolls inside itself; bring the panel into view
        (form.querySelector('input, select') ?? form.querySelector('[type="submit"]')).focus();
        if (!s.args?.length && !s.confirm) runScript(form, s, bridge);
        return;
      }
      case 'about': { // the (i) on a tile's title shows or hides what the tile is for
        const about = b.closest(HOST)?.querySelector('.k9-about');
        if (!about) return;
        about.hidden = !about.hidden;
        return b.setAttribute('aria-expanded', String(!about.hidden));
      }
      case 'omakase': return omakase(omk ? null : { step: 'ask' });
      case 'omakase-close': return omakase(null);
      case 'omakase-hand': return omakase({ step: 'hand' });
      case 'omakase-open': {
        const id = omk?.chat;
        if (!id || !openChat) return;
        omakase(null);
        return Promise.resolve().then(() => openChat(id)).catch(() => say('P9 could not open the chat. It is in your chat list.'));
      }
      case 'omakase-copy': {
        const ta = omkEl.querySelector('#k9-omk-prompt');
        const pick = () => { ta?.focus(); ta?.select(); say(keyText('Copying was blocked. The prompt is selected: press Ctrl+C.')); };
        return Promise.resolve().then(() => globalThis.navigator.clipboard.writeText(omk?.prompt ?? '')).then(() => say('Prompt copied. Paste it into a new P9 chat.'), pick);
      }
      case 'wdel':
        if (!byKey.get(b.dataset.key)?.hand || byKey.get(b.dataset.key).copy) return;
        mode = 'wdel'; modeSec = b.dataset.key; drawBar();
        return bar.querySelector('[data-k9="cancel"]')?.focus();
      case 'wdel-yes': {
        const gone = byKey.get(modeSec);
        mode = null; modeSec = null;
        if (!gone) { drawBar(); return; }
        handDelete(storage, space, gone.key);
        dropWidget(gone.key);
        return remount(`Deleted the ${gone.title} widget.`);
      }
      case 'run-close': {
        const runbox = b.closest('[data-k9-runbox]'), id = b.closest('[data-k9-run]')?.dataset.k9Run ?? '';
        if (runbox) runbox.innerHTML = '';
        return [...outer.querySelectorAll('[data-k9="run"]')].find((x) => x.dataset.id === id)?.focus();
      }
      default:
    }
  };
  // The Omakase agent picker (Edit layout's tray): kept in this browser, used by the next Ask an agent.
  outer.onchange = (e) => {
    if (e.target.dataset?.k9 !== 'agent') return;
    if (!saveAgent(storage, e.target.value)) return say('The agent choice could not be kept in this browser.');
    agent = e.target.value;
    say(`${agentName(agent)} will build new widgets.`);
  };
  outer.onsubmit = (e) => {
    const run = e.target.closest?.('[data-k9-run]');
    if (run) {
      e.preventDefault();
      const s = scriptOf(run.dataset.k9Run);
      return s && runScript(run, s, bridge);
    }
    const omf = e.target.closest?.('[data-k9="omakase-form"]');
    if (omf) {
      e.preventDefault();
      if (omk?.step !== 'ask') return;
      const ta = omf.querySelector('#k9-ask'), problem = askProblem(ta.value);
      if (problem) { omf.querySelector('.k9-err').textContent = problem; ta.setAttribute('aria-invalid', 'true'); return ta.focus(); }
      const ask = ta.value, prompt = omakasePrompt(ask, { spaceName: space }), title = chatTitle(ask), who = agent;
      omakase({ step: 'wait', ask });
      return askAgent(bridge, prompt, { provider: who, title, start: startChat }).then(({ how, chat }) => {
        // Closed meanwhile: the chat may still have started, so say so.
        if (omk?.step !== 'wait') return void (how === 'sent' && say(`Sent to ${agentName(who)} in a new P9 chat.`));
        omakase({ step: how, prompt, ask, chat, title, agent: who });
        say(how === 'sent' ? `Sent to ${agentName(who)} in a new P9 chat.` : 'P9 could not send it. Copy the prompt into a P9 chat.');
        // An agent that did not start answers with an error, not a widget: the panel says so in place of "is making it", or
        // of the copy step when the daemon refused the prompt (a start that fails inside it, as a missing agent does, is a 502).
        if (chat) firstAnswer(bridge, chat).then((error) => {
          if (!error || omk?.step !== how || omk.chat !== chat) return;
          omakase({ ...omk, step: 'failed', error });
          say(omkEl.querySelector('.k9-omk-text')?.textContent ?? '');
        });
      });
    }
    const hf = e.target.closest?.('[data-k9="hand-form"]');
    if (hf) {
      e.preventDefault();
      const name = hf.querySelector('#k9-hand-name').value, about = hf.querySelector('#k9-hand-about').value;
      const made = handSave(storage, space, { name, about }, hf.querySelector('#k9-hand-html').value);
      if (made.error) {
        hf.querySelector('.k9-err').textContent = made.error.replace(/^widget\.json needs a "name"/, 'It needs a name').replace(/^widget\.json needs an "about" line/, 'It needs a line');
        const bad = made.taken || /"name"/.test(made.error) ? '#k9-hand-name' : /"about"/.test(made.error) ? '#k9-hand-about' : '#k9-hand-html';
        for (const f of hf.querySelectorAll('.k9-input')) f.removeAttribute('aria-invalid');
        hf.querySelector(bad).setAttribute('aria-invalid', 'true');
        return hf.querySelector(bad).focus();
      }
      return remount(`${name.trim()} is on the board.`);
    }
    const sf = e.target.closest?.('[data-k9="set-form"]');
    if (sf) {
      e.preventDefault();
      const key = modeSec, defs = byKey.get(key)?.settings ?? [], set = {};
      for (const f of sf.querySelectorAll('.k9-input, input[type="checkbox"]')) f.removeAttribute('aria-invalid');
      for (const [i, d] of defs.entries()) {
        const f = sf.querySelector('#k9-set-' + i), r = readSetting(d, d.type === 'check' ? f.checked : f.value);
        if (r.error) { sf.querySelector('.k9-err').textContent = `${d.label}: ${r.error}`; f.setAttribute('aria-invalid', 'true'); return f.focus(); }
        set[d.id] = r.value;
      }
      if (!putWset(key, { set })) { sf.querySelector('.k9-err').textContent = 'This browser would not keep it (storage is blocked).'; return; }
      mode = null; modeSec = null; drawBar(); repaint(key); refocus('wset', key);
      return say(`${titleOf(key)} settings saved.`);
    }
    const lim = e.target.closest?.('[data-k9="limit-form"]');
    if (lim) { // Waiting on you: decide after N days, kept per space at k9.waiting.v1.<space>
      e.preventDefault();
      const input = lim.querySelector('#k9-limit'), problem = limitProblem(input.value), key = modeSec;
      if (problem) { lim.querySelector('.k9-err').textContent = problem; input.setAttribute('aria-invalid', 'true'); return input.focus(); }
      const n = Number(input.value);
      if (!saveLimit(storage, space, n)) { lim.querySelector('.k9-err').textContent = 'This browser would not keep it (storage is blocked).'; return input.focus(); }
      data[WAIT_LIMIT] = n; mode = null; modeSec = null; drawBar();
      const el = tileEl(key), inst = byKey.get(key);
      if (el && inst) { paint(el, inst); if (el.dataset.view === 'exp') fitSoon(key); }
      refocus('wait-limit', key);
      return say(`Waiting items older than ${n} days now need a decision.`);
    }
    const form = e.target.closest?.('[data-k9="name-form"]');
    if (!form) return;
    e.preventDefault();
    const input = form.querySelector('#k9-name'), cur = current(st), forSec = mode === 'sec-add' || mode === 'sec-rename';
    const problem = forSec
      ? sectionProblem(cur, input.value, mode === 'sec-rename' ? modeSec : undefined)
      : nameProblem(st, input.value, mode === 'rename' ? cur.name : undefined);
    if (problem) {
      form.querySelector('.k9-err').textContent = problem;
      input.setAttribute('aria-invalid', 'true');
      return input.focus();
    }
    const was = mode, id = modeSec;
    mode = null; modeSec = null;
    if (was === 'sec-add') {
      const before = new Set(secsNow().map((x) => x.id));
      Object.assign(cur, addSection(cur, input.value));
      const made = secsNow().find((x) => !before.has(x.id));
      persist(); build(); drawBar(); refocus('fold', made.id);
      return say(`Added the ${made.name} section. Drag tiles into it, or focus a tile and press Alt with an arrow key.`);
    }
    if (was === 'sec-rename') {
      const s = secsNow().find((x) => x.id === id);
      if (!s) { drawBar(); return say('That section is gone; nothing was renamed.'); }
      Object.assign(cur, renameSection(cur, id, input.value));
      persist(); drawHeads(); drawBar(); refocus('sec-rename', id);
      return say(`Renamed the section to ${secsNow().find((x) => x.id === id)?.name}.`);
    }
    if (was === 'new') { keep(); st = addLayout(st, input.value); setViews(copyViews(views, cur.name, st.active)); }
    else { const from = cur.name; st = renameLayout(st, from, input.value); setViews(renameViews(views, from, st.active)); }
    persist(); build(); drawBar(); refocus('new');
    say(was === 'new' ? `Created the ${st.active} layout, a copy of ${cur.name}. Arrange it, then press Done.` : `Renamed to ${st.active}.`);
  };
  bar.onkeydown = (e) => {
    if (e.key === 'Escape' && mode) { const back = mode, s = modeSec; mode = null; modeSec = null; drawBar(); refocus(back, s); }
  };
  omkEl.onkeydown = (e) => { if (e.key === 'Escape') { e.stopPropagation(); omakase(null); } };
  addEl.onkeydown = (e) => { if (e.key === 'Escape') { e.stopPropagation(); adding = false; shared = null; drawBar(); bar.querySelector('[data-k9="add"]')?.focus(); } };
  bandsEl.onkeydown = (e) => {
    if (e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey)) { // the tile menu, from the keyboard
      const el = menuTarget(e.target);
      if (!el) return;
      e.preventDefault(); keyMenuAt = Date.now();
      const r = e.target.getBoundingClientRect();
      return openTileMenu(el, { x: r.left + 12, y: r.top + Math.min(r.height, 40) }, e.target);
    }
    if (e.key === 'Escape' && e.target.closest?.('[data-k9-run]')) { // Esc closes a run panel, like its Close button
      return e.target.closest('[data-k9-run]').querySelector('[data-k9="run-close"]')?.click();
    }
    const about = e.key === 'Escape' && e.target.closest?.(HOST)?.querySelector('.k9-about:not([hidden])');
    if (about) { const i = about.parentElement.querySelector('[data-k9="about"]'); i?.click(); return i?.focus(); } // Esc closes the (i) text
    const el = e.target, step = STEP[e.key], band = el.classList?.contains('grid-stack-item') && bandOf(el);
    if (!editing || !step || !band || (e.altKey && !step[1])) return; // Alt+Left/Right stay the browser's Back/Forward
    e.preventDefault();
    if (e.altKey) return sendTo(el, band, step[1]);
    if (e.shiftKey && el.dataset.view === 'exp') return say(`${titleOf(el.gridstackNode.id)} is in ${VIEW_NAMES.exp} view, as tall as its content. Switch it to Normal or Minimal to resize it.`);
    const n = el.gridstackNode;
    if (e.shiftKey && !step[0] && el.dataset.view === 'min') return say(`${titleOf(n.id)} is in ${VIEW_NAMES.min} view, one line: Shift with left or right changes its width.`);
    band.grid.update(el, e.shiftKey
      ? { w: clamp(n.w + step[0], 1, COLUMNS - n.x), h: clamp(n.h + step[1], 1, 80) }
      : { x: clamp(n.x + step[0], 0, COLUMNS - n.w), y: Math.max(0, n.y + step[1]) });
    if (e.shiftKey) minResized(el);
    keep(); keyboard(el); el.focus();
    say(describe(el));
  };

  // A window narrowed to the phone layout leaves Edit layout: the one-column view isn't something to arrange.
  if (typeof ResizeObserver === 'function') {
    watch = new ResizeObserver(() => {
      setTimeout(sync, 150);
      if (!editing) return;
      if (colsNow() !== COLUMNS) { setEditing(false); say('Edit layout closed: the window is too narrow.'); } else for (const b of grids()) b.guides.cells();
    });
    watch.observe(bandsEl); // kept, so a remount disconnects it (observe returns nothing)
  }

  // Keeps the board in step with P9 (audit A01/F03): while the board can be seen it reads the overview again
  // every 20 s, and at once when it comes back into view or the host sends k9:refresh. Only a change redraws it (a
  // script's last run is not a change). A redraw waits while you are in the middle of something (Edit layout, a menu, a
  // pop-up, the Waiting panel, a script running or armed, a save in flight, a box with focus); a new space never waits,
  // as leaving the board to pick a space is what ended it. Quick-note drafts and Waiting answers live outside the board.
  const shown = typeof opts.shown === 'function' ? opts.shown
    : () => !document.hidden && outer.isConnected && getComputedStyle(outer).visibility !== 'hidden'; // P9 hides a back pane with visibility
  let next = null, nextGen = 0, nextFresh = true, lastRead = Date.now(), wasShown = true, reading = false;
  const busy = () => !!(editing || mode || omk || adding || menu || peek)
    || !!outer.querySelector('.k9-side:not([hidden]), [data-running], [data-armed], [data-k9-busy], [aria-busy="true"]')
    || (outer.contains(document.activeElement) && !!document.activeElement.matches?.('input, textarea, select'));
  // This page's own board: the same space and the same file (Settings can point Main at another file).
  const ownBoard = (b) => b.spaceName === space && (b.spaceId ?? null) === (fileNow ?? b.spaceId ?? null);
  // Only what changed is drawn again: the same tiles on the same board repaint just the tiles
  // whose own part of the overview moved, so the others keep their place, scroll and frames. A tile added or gone, a tile's
  // starting size, the board, a deleted space, a new day or any other field draws the whole board as before.
  const PARTS = { waiting: ['queue', 'space', 'scripts'], section: ['space', 'scripts'], apps: ['apps', 'pages'], primary: ['primary'], usage: [], folder: [] };
  const arr = (v) => (Array.isArray(v) ? v : []);
  const own = (d, i) => arr(d.space).flatMap((x) => [...arr(x?.cards), ...arr(x?.data)]).filter((x) => x?.id === i.id); // a card's or data tile's own entry
  const patch = (body) => {
    if ((fileBoard && boardText(body.board) !== boardSeen) || (deletes.get(space ?? '') ?? 0) !== born) return false; // a space made anew starts clean
    const was = JSON.parse(seen), now = JSON.parse(keyOf(body));
    const moved = [...new Set([...Object.keys(was), ...Object.keys(now)])].filter((f) => JSON.stringify(was[f]) !== JSON.stringify(now[f]));
    if (moved.some((f) => !['queue', 'space', 'scripts', 'apps', 'pages', 'primary'].includes(f))) return false;
    const after = { ...data }; for (const f of moved) after[f] = body[f];
    let fresh; try { fresh = instancesOf(after); } catch { return false; }
    // Widget folders never come from the overview: the board's own (an Update in Add changes them in place) are kept.
    fresh = fresh.map((i) => (i.type === 'folder' && byKey.has(i.key) ? byKey.get(i.key) : i));
    // The tiles, in order, with what sets their starting size (a section's shape: a new link or button makes it taller).
    const shape = (l) => JSON.stringify(l.map((i) => [i.key, i.type, i.place ?? null, i.size ?? null, i.shape ?? null]));
    if (shape(fresh) !== shape(insts)) return false;
    const part = (i, d) => JSON.stringify([i, i.type === 'card' || i.type === 'data' ? own(d, i) : (PARTS[i.type] ?? moved).filter((f) => moved.includes(f)).map((f) => d[f])]);
    const redo = fresh.filter((i) => part(i, after) !== part(byKey.get(i.key), data));
    for (const f of moved) data[f] = body[f];
    seen = keyOf(body);
    insts.splice(0, insts.length, ...fresh); byKey.clear(); for (const i of fresh) byKey.set(i.key, i);
    // Focus in a repainted tile goes back to the same control (same data-* and label), else to the tile, as a remount does.
    const f = document.activeElement, at = outer.contains(f) ? f.closest('.grid-stack-item')?.gridstackNode?.id : null;
    const like = at && [...f.attributes].filter((a) => a.name.startsWith('data-') || a.name === 'aria-label').map((a) => `[${a.name}="${CSS.escape(a.value)}"]`).join('');
    for (const i of redo) { const el = tileEl(i.key); if (el) paint(el, i); }
    if (at && !outer.contains(document.activeElement)) { const el = like && tileEl(at)?.querySelector(f.tagName.toLowerCase() + like); if (el) el.focus({ preventScroll: true }); else focusTile(at, { preventScroll: true }); }
    return true;
  };
  const apply = () => {
    const body = next;
    if (fileBoard && ownBoard(body)) {
      // This page's own board: a save on its way goes first (the read waits); a read that overlapped a save holds the board
      // from before it, so the board that save left is drawn (#667 r4). A layout not saved yet is held across the redraw.
      if (sending || boardT) return;
      if (!nextFresh || nextGen !== saves) body.board = JSON.parse(boardSeen);
    }
    next = null;
    const moved = !ownBoard(body);
    if (!moved && patch(body)) return;
    const at = moved ? null : document.activeElement?.closest?.('.grid-stack-item')?.gridstackNode?.id ?? null;
    return remount(moved ? (body.spaceName !== space ? `Bento now shows ${body.spaceName ?? 'another space'}.` : 'Bento now shows another space file.') : null, body, at);
  };
  async function refresh() {
    if (stopped || reading) return;
    reading = true; lastRead = Date.now();
    const calm = !boardT && !sending, gen = saves;
    const a = await Promise.resolve().then(() => bridge.mission('overview')).catch(() => null);
    reading = false;
    if (stopped || a?.status !== 200 || !a.body || typeof a.body !== 'object') return; // a failed read keeps what is shown
    // A read that began before this page's last save holds the board from before it: keep the board the save left.
    const fresh = calm && gen === saves && !boardT && !sending;
    // Only for this page's own space (#667 r1): another space's overview keeps its own board.
    if (fileBoard && !fresh && ownBoard(a.body)) a.body.board = JSON.parse(boardSeen);
    // The board changed outside this page (an agent's place_tile, another machine): redraw as for any other change.
    const boardMoved = fileBoard && fresh && boardText(a.body.board) !== boardSeen;
    if (keyOf(a.body) === seen && !boardMoved) { data.scripts = a.body.scripts; next = null; return; }
    next = a.body; nextGen = gen; nextFresh = fresh;
    if (!ownBoard(next) || !busy()) apply();
  }
  const tick = () => {
    if (stopped) return;
    const on = shown();
    if (on && (!wasShown || Date.now() - lastRead >= REFRESH_MS)) void refresh();
    else if (on && next && !busy()) apply();
    wasShown = on;
    pollT = setTimeout(tick, 2000);
  };
  outer.addEventListener('k9:refresh', onAsk);
  outer.addEventListener('k9:stop', teardown);
  pollT = setTimeout(tick, 2000);

  build();
  drawBar();
  // A remount from Edit layout stays in it, and one from the Add widget list (a Remove there) keeps the list open, focus on its Close.
  if (opts.editing && colsNow() === COLUMNS) { adding = Boolean(opts.adding); setEditing(true); (adding ? addEl.querySelector('[data-k9="add"]') : bar.querySelector('[data-k9="done"]'))?.focus(); }
  if (opts.focusKey && !editing) focusTile(opts.focusKey, { preventScroll: true }); // a refresh gives focus back where it was
  if (opts.note) setTimeout(() => say(opts.note), 50); // after a remount: what changed
  return { get grid() { return grids()[0]?.grid; }, grids: () => grids().map((b) => b.grid), data, layouts: () => st, refresh };
}
