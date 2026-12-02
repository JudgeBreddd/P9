// K9's layout code is DUWOP's bento (@duwop/bento), copied byte for byte into src/bento/ (bento-sync.test.mjs checks the
// copy against DUWOP's bento part when that folder is there). Edit it in DUWOP, then copy it here.
// This file binds K9's storage names and its board width: K9 uses 24 columns, so tiles size and move in half steps of
// a 12-column unit (builder 2026-11-29: "the grid should have .5 sizings"). Layouts are kept at k9.layouts.v3.<space>.
// A board saved before that (k9.layouts.v2, 12 columns, and the older k9.* keys) is read once and doubled, so nothing
// moves or changes size; the old key is left in place.
import {
  layoutsKey as lk, rowLayoutsKey as rk, oldLayoutKey as ok, loadLayouts as load, defaultLayout as packed,
  readLayouts as read, COLUMNS as UNIT_COLUMNS, ROW_PX,
} from './bento/layout.mjs';

export * from './bento/layout.mjs';
const NS = 'k9';
export const COLUMNS = UNIT_COLUMNS * 2; // 24: half sizes
export const layoutsKey = (space) => 'k9.layouts.v3.' + (space || 'main');
export const wholeLayoutsKey = (space) => lk(space, NS); // v2: 12 columns, read once
export const rowLayoutsKey = (space) => rk(space, NS);
export const oldLayoutKey = (space) => ok(space, NS);

const parse = (s) => { try { return JSON.parse(s ?? 'null'); } catch { return null; } };
const doubled = (st) => ({
  ...st,
  layouts: st.layouts.map((l) => ({ ...l, items: Object.fromEntries(Object.entries(l.items).map(([k, p]) => [k, { ...p, x: p.x * 2, y: p.y * 2, w: p.w * 2, h: p.h * 2 }])) })),
});

// sq: the board's square size in px (a 24-column square).
export function loadLayouts(storage, space, sq = ROW_PX) {
  let raw = null;
  try { raw = storage.getItem(layoutsKey(space)); } catch { /* storage blocked */ }
  // bento's reader reads its v2 key; hand it this board's v3 text under that name, with nothing older behind it.
  // A v3 with no usable layout (junk, or every layout dropped) does not hide an older board: that is read instead.
  const v3 = raw && read({ getItem: (k) => (k === lk(space, NS) ? raw : null) }, space, sq, NS, COLUMNS);
  if (v3) return v3;
  // Older boards are in 12-column units: read them at the whole square size (2 x sq), then double every position.
  return doubled(load(storage, space, sq * 2, NS, UNIT_COLUMNS));
}
export const saveLayouts = (storage, space, st) => storage.setItem(layoutsKey(space), JSON.stringify(st));

// #661: P9 keeps the board in the space file (the overview's board), so it follows the space to another machine. It is read
// as a stored board is, so a hand-edited one never breaks the page: null when it holds no usable layout.
export const boardOf = (board, sq = ROW_PX) => (board && typeof board === 'object'
  ? read({ getItem: (k) => (k === lk('', NS) ? JSON.stringify(board) : null) }, '', sq, NS, COLUMNS) : null);
// Two boards are the same when their JSON is, keys in any order.
const sorted = (v) => (Array.isArray(v) ? v.map(sorted) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sorted(v[k])])) : v);
export const boardText = (board) => JSON.stringify(sorted(board ?? null));
// A change the file has not taken yet (a save in flight, refused, or File protection on): the file's board it started from.
// While the file still holds that board, the browser's copy is newer; once the file changed (an agent, another machine), the file wins.
export const boardBaseKey = (space) => 'k9.board.base.v1.' + (space || 'main');
const boardFileKey = (space) => 'k9.board.file.v1.' + (space || 'main'); // #667 r2: the file (overview spaceId) the draft belongs to
const put = (storage, key, text) => { // '' when the host's storage has no removeItem
  try { if (text !== null) storage.setItem(key, text); else if (storage.removeItem) storage.removeItem(key); else storage.setItem(key, ''); } catch { /* storage blocked */ }
};
export const boardBase = (storage, space) => { try { return storage.getItem(boardBaseKey(space)) || null; } catch { return null; } };
export const boardFile = (storage, space) => { try { return storage.getItem(boardFileKey(space)) || null; } catch { return null; } };
export const setBoardBase = (storage, space, text, file = null) => { put(storage, boardBaseKey(space), text); put(storage, boardFileKey(space), text !== null ? file : null); };
// #667 r2: set once a space's browser layouts were offered to its file (the upgrade's import), whether the file had a board or not.
const importedKey = (space) => 'k9.board.imported.v1.' + (space || 'main');
export const boardImported = (storage, space) => { try { return Boolean(storage.getItem(importedKey(space))); } catch { return true; } };
export const setBoardImported = (storage, space) => put(storage, importedKey(space), '1');
export const defaultLayout = (insts, rank, sq = ROW_PX) => packed(insts, rank, sq, COLUMNS);
