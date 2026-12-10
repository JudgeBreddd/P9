// Tile views (phase 7 design round 4, builder 2026-11-29: "each section or each box should have the option for a
// minimal/normal/expand view? If set to minimal it would be simplified and kept small and clean"). Approved with the mockup
// dev/mock-density.html: "i like it. our own widgets and community widgets will be made to be 100% compatible with everything here."
//   min  = one line, 8 of 24 columns, 1 row (a phone: one 64px row): icon, title, the key number. A click peeks at Normal.
//          Resized in Edit layout, it keeps its own Minimal width (mins below), apart from the Normal size; it stays one row.
//   norm = the tile as it always was, at its saved (dragged) size.
//   exp  = at least 12 columns wide, as tall as its content: nothing scrolls inside it.
// A tile's view: its own (set from the tile menu), else its section's (the section header's switch), else norm.
// Held here per layout name: { [layout name]: { tiles: { key: view }, secs: { id: view }, mins?: { key: { w } } } }.
// Kept in the space file, as each layout's optional views field (boardViews, withViews), so the p9 tools and other machines
// see them. Only a board with no file (an older P9) keeps them in this browser at k9.views.v1.<space>; a file's first save
// takes those in. DUWOP's bento reads only x, y, w, h, s per tile, and K9 runs that code unchanged, so the views are read
// and added beside it. The saved layout always holds the Normal size, so a tile comes back to its own size after Minimal or Expanded.
import { spaceKey, cleanName } from './layout.mjs';
export const VIEWS = ['min', 'norm', 'exp'];
export const VIEW_NAMES = { min: 'Minimal', norm: 'Normal', exp: 'Expanded' };
export const MIN_W = 8, EXP_W = 12; // in 24-column units
const MAX_TILES = 500;
const isView = (v) => VIEWS.includes(v);
const okKey = (k, n) => k.length <= n && k !== '__proto__';
const own = (o, k) => !!o && typeof o === 'object' && Object.hasOwn(o, k);
const plain = (o) => (o && typeof o === 'object' && !Array.isArray(o) ? o : {});
const width = (z) => Number.isInteger(z?.w) && z.w >= 1 && z.w <= 200;

export const viewsKey = (space) => 'k9.views.v1.' + spaceKey(space);

// Anything from storage -> only known views under string keys (a section's norm is the default, so it is not kept).
export function cleanViews(v) {
  return Object.fromEntries(Object.entries(plain(v)).slice(0, 40).map(([name, l]) => [name, {
    tiles: Object.fromEntries(Object.entries(plain(l?.tiles)).filter(([k, x]) => okKey(k, 200) && isView(x)).slice(0, MAX_TILES)),
    secs: Object.fromEntries(Object.entries(plain(l?.secs)).filter(([k, x]) => okKey(k, 64) && isView(x) && x !== 'norm')),
    mins: Object.fromEntries(Object.entries(plain(l?.mins)).filter(([k, z]) => okKey(k, 200) && width(z)).slice(0, MAX_TILES).map(([k, z]) => [k, { w: z.w }])),
  }]));
}
export function loadViews(storage, space) {
  try { return cleanViews(JSON.parse(storage.getItem(viewsKey(space)) || '{}')); } catch { return {}; }
}
export const saveViews = (storage, space, vs) => { try { storage.setItem(viewsKey(space), JSON.stringify(vs)); } catch { /* not kept */ } };
// The views a space file's board holds, by layout name (as Bento names layouts: spacing folded).
export const boardViews = (board) => cleanViews(Object.fromEntries((Array.isArray(board?.layouts) ? board.layouts : [])
  .filter((l) => l && typeof l === 'object' && Object.hasOwn(l, 'views') && typeof l.name === 'string').map((l) => [cleanName(l.name), l.views])));
// A browser's own earlier views under the file's: the file's value wins wherever both set one.
export const mergeViews = (mine, file) => cleanViews(Object.fromEntries([...new Set([...Object.keys(mine), ...Object.keys(file)])].map((name) => [name,
  Object.fromEntries(['tiles', 'secs', 'mins'].map((k) => [k, { ...plain(mine[name]?.[k]), ...plain(file[name]?.[k]) }]))])));
// Does the file's board say anything about views? (Then it is the only source, even when every view is gone.)
export const hasBoardViews = (board) => (Array.isArray(board?.layouts) ? board.layouts : []).some((l) => l && typeof l === 'object' && Object.hasOwn(l, 'views'));
// The board to save: each layout with its views, and none where it has none, so a board with no views is saved as it was.
// keep: the file has had views, so an empty views stays on the first layout once every view is cleared; a browser that
// never moved its old views then cannot read the file as never having had any.
export const withViews = (board, vs, keep = false) => {
  const out = { ...board, layouts: board.layouts.map((l) => {
  const rest = { ...l }, v = own(vs, l.name) ? vs[l.name] : {};
  delete rest.views;
  const parts = Object.fromEntries(['tiles', 'secs', 'mins'].filter((k) => Object.keys(plain(v[k])).length).map((k) => [k, v[k]]));
  return Object.keys(parts).length ? { ...rest, views: parts } : rest;
  }) };
  if (keep && out.layouts.length && !hasBoardViews(out)) out.layouts[0] = { ...out.layouts[0], views: {} };
  return out;
};

const layoutOf = (vs, name) => (own(vs, name) ? vs[name] : { tiles: {}, secs: {} });
export const secView = (vs, name, sec) => { const l = layoutOf(vs, name); return own(l.secs, sec) ? l.secs[sec] : 'norm'; };
export const tileOwn = (vs, name, key) => { const l = layoutOf(vs, name); return own(l.tiles, key) ? l.tiles[key] : null; };
export const viewOf = (vs, name, key, sec) => tileOwn(vs, name, key) ?? secView(vs, name, sec);
// A tile's own Minimal width (it was resized in Minimal view), else null: the default width.
export const minOf = (vs, name, key) => { const m = layoutOf(vs, name).mins; return own(m, key) ? m[key] : null; };
export function setMinSize(vs, name, key, z) {
  if (!width(z) || key === '__proto__') return vs;
  const l = layoutOf(vs, name);
  return put(vs, name, { ...l, mins: { ...l.mins, [key]: { w: z.w } } });
}

const put = (vs, name, l) => ({ ...vs, [name]: l });
// A tile set to its section's view follows the section again (that is how a hand-set tile is let go).
export function setTileView(vs, name, key, v, sec) {
  if (!isView(v) || key === '__proto__') return vs;
  const l = layoutOf(vs, name), tiles = { ...l.tiles };
  if (v === secView(vs, name, sec)) delete tiles[key]; else tiles[key] = v;
  return put(vs, name, { ...l, tiles });
}
// The section switch: every tile in it that has no view of its own takes v. A tile set by hand keeps its own.
export function setSectionView(vs, name, sec, v) {
  if (!isView(v) || sec === '__proto__') return vs;
  const l = layoutOf(vs, name), secs = { ...l.secs };
  if (v === 'norm') delete secs[sec]; else secs[sec] = v;
  return put(vs, name, { ...l, secs });
}
// Following the layouts: New layout copies the current one, Rename moves it, Delete and Reset drop it.
export const copyViews = (vs, from, to) => (own(vs, from) ? put(vs, to, structuredClone(vs[from])) : vs);
export const renameViews = (vs, from, to) => { const out = copyViews(vs, from, to); if (from !== to) delete out[from]; return out; };
// A deleted widget: its own view and Minimal width go from every layout.
export const dropTile = (vs, key) => Object.fromEntries(Object.entries(vs).map(([name, l]) => {
  const tiles = { ...l.tiles }, mins = { ...l.mins };
  delete tiles[key]; delete mins[key];
  return [name, { ...l, tiles, mins }];
}));
export const dropViews = (vs, name) => { const out = { ...vs }; delete out[name]; return out; };
export function dropSection(vs, name, sec) {
  if (!own(vs, name)) return vs;
  const secs = { ...vs[name].secs }; delete secs[sec];
  return put(vs, name, { ...vs[name], secs });
}

// A tile's size in view v: norm = its Normal size; fit = Expanded's content height in rows (when measured); mine = its own
// Minimal width (minOf), if it has one.
export function viewSize(v, norm, cols, fit, mine) {
  if (v === 'min') return { w: Math.min(mine?.w ?? MIN_W, cols), h: 1 };
  if (v === 'exp') return { w: Math.max(norm.w, Math.min(EXP_W, cols)), h: fit ?? norm.h };
  return { w: norm.w, h: norm.h };
}

// Places tiles in reading order (their own y, then x), each at the first free spot after the one before it, so three
// Minimal tiles share a row and nothing jumps ahead of a tile it followed. pos: { key: { x, y, w, h } } -> same keys.
export function pack(pos, cols) {
  const keys = Object.keys(pos).sort((a, b) => pos[a].y - pos[b].y || pos[a].x - pos[b].x);
  const placed = [], out = {};
  const free = (x, y, w, h) => placed.every((p) => x + w <= p.x || p.x + p.w <= x || y + h <= p.y || p.y + p.h <= y);
  let cy = 0, cx = 0;
  for (const k of keys) {
    const w = Math.min(pos[k].w, cols), h = pos[k].h;
    let x = cx, y = cy;
    while (!(x + w <= cols && free(x, y, w, h))) { x++; if (x + w > cols) { x = 0; y++; } }
    out[k] = { x, y, w, h };
    placed.push(out[k]);
    cx = x + w; cy = y;
  }
  return out;
}

// The view a card or widget folder sees: data-view on its html element, set by a script that runs before its own
// (P9's frame page runs a card's inline scripts in order). Goes after a doctype, so the card stays in standards mode.
export function withView(html, v) {
  const tag = `<script>document.documentElement.dataset.view=${JSON.stringify(isView(v) ? v : 'norm')}</script>`;
  const m = /^\s*<!doctype[^>]*>/i.exec(html);
  return m ? m[0] + tag + html.slice(m[0].length) : tag + html;
}
