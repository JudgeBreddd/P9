// K9's layout code is DUWOP's bento (@duwop/bento), copied byte for byte into src/bento/ (bento-sync.test.mjs checks the
// copy against DUWOP's bento part when that folder is there). Edit it in DUWOP, then copy it here.
// This file binds K9's storage names and its board width: K9 uses 24 columns, so tiles size and move in half steps of
// a 12-column unit (builder 2026-11-29: "the grid should have .5 sizings"). Layouts are kept at k9.layouts.v3.<space>.
// A board saved before that (k9.layouts.v2, 12 columns, and the older k9.* keys) is read once and doubled, so nothing
// moves or changes size; the old key is left in place.
import {
  layoutsKey as lk, rowLayoutsKey as rk, oldLayoutKey as ok, loadLayouts as load, defaultLayout as packed,
  readLayouts as read, cleanName, COLUMNS as UNIT_COLUMNS, ROW_PX, MAIN, removeSection as bentoRemoveSection,
} from './bento/layout.mjs';

export * from './bento/layout.mjs';
const NS = 'k9';
export const COLUMNS = UNIT_COLUMNS * 2; // 24: half sizes
// The board's grid does not float tiles up: a tile stays on the row it is put on, so a user can place one lower down. So "the bottom" of a section is worked out here, not left to a far-down
// row the grid used to float up. BOTTOM is what a caller passes to mean it.
export const BOTTOM = -1;
// A row this far down was written by an earlier release for the grid to float up: it is no spot, the tile goes under the others.
export const FAR = 500;
// The first free row under a section's shown tiles (sid MAIN: the tiles with no section). skip: keys not on the board
// (hidden, or a widget that is gone), whose spots are kept in items.
export const bottomOf = (items, sid = MAIN, skip = []) => Object.entries(items ?? {})
  .filter(([k, p]) => (p.s ?? MAIN) === sid && p.y < FAR && !skip.includes(k)).reduce((m, [, p]) => Math.max(m, p.y + p.h), 0);
// Bento's removeSection puts the section's tiles 500 rows down and lets the grid float them up; here they go straight
// under "Everything else"'s tiles, keeping their own order and gaps.
export function removeSection(l, id) {
  const out = bentoRemoveSection(l, id);
  if (out === l) return l;
  const moving = Object.entries(l.items).filter(([, p]) => p.s === id);
  if (!moving.length) return out;
  const top = Math.min(...moving.map(([, p]) => p.y)), base = bottomOf(l.items, MAIN, l.hidden ?? []), items = { ...out.items };
  for (const [k, p] of moving) items[k] = { ...items[k], y: base + p.y - top };
  return { ...out, items };
}
// A space's part of every key the browser keeps: Main (no space) is main, and a scratch space named main gets its own, so
// the two never share layouts, views, widget settings or the import choice. Passed to bento's own key code as the space.
export const spaceKey = (space) => (space === 'main' ? '~main' : space || 'main');
export const layoutsKey = (space) => 'k9.layouts.v3.' + spaceKey(space);
export const wholeLayoutsKey = (space) => lk(spaceKey(space), NS); // v2: 12 columns, read once
export const rowLayoutsKey = (space) => rk(spaceKey(space), NS);
export const oldLayoutKey = (space) => ok(spaceKey(space), NS);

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
  const v3 = raw && read({ getItem: (k) => (k === wholeLayoutsKey(space) ? raw : null) }, spaceKey(space), sq, NS, COLUMNS);
  if (v3) return v3;
  // Older boards are in 12-column units: read them at the whole square size (2 x sq), then double every position.
  return doubled(load(storage, spaceKey(space), sq * 2, NS, UNIT_COLUMNS));
}
export const saveLayouts = (storage, space, st) => storage.setItem(layoutsKey(space), JSON.stringify(st));

// #661: P9 keeps the board in the space file (the overview's board), so it follows the space to another machine. It is read
// as a stored board is, so a hand-edited one never breaks the page: null when it holds no usable layout.
export const boardOf = (board, sq = ROW_PX) => (board && typeof board === 'object'
  ? read({ getItem: (k) => (k === lk('', NS) ? JSON.stringify({ ...board, active: cleanName(board.active) }) : null) }, '', sq, NS, COLUMNS) : null);
// Two boards are the same when their JSON is, keys in any order.
const sorted = (v) => (Array.isArray(v) ? v.map(sorted) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sorted(v[k])])) : v);
export const boardText = (board) => JSON.stringify(sorted(board ?? null));
export const defaultLayout = (insts, rank, sq = ROW_PX) => packed(insts, rank, sq, COLUMNS);
