// DUWOP bento (@duwop/bento): where tiles sit on a 12-column gridstack.js board. Plain JS, no framework, so a React
// app (components/bento.tsx) and a plain-JS page share it.
// The first layout is a bento: each tile asks for a size (or sizeFor works one out from what it holds), and the tiles
// are packed urgent first, then biggest first, each into the first free spot, top-left to bottom-right (defaultLayout).
// phoneOrder lays the same tiles out as one column for phones.
// After that the user keeps named layouts (Main, Business, School, ...) per board in local storage, each with its own
// positions, hidden tiles and optional sections. ns = the storage name prefix ("bento" unless the app picks one).
// <Bento> uses the packing and storage parts; named layouts, sections, sizeFor and phoneOrder are here for plain-JS
// boards such as K9's, which shares this file.
export const COLUMNS = 12;
// cols: a board may use more columns than 12 for finer steps (K9 uses 24 = half sizes). Sizes (sizeFor, inst.size) stay
// in 12-column units and are scaled up; heights still come from the square size sq, which shrinks with the columns.
export const NAME_MAX = 40, MAX_LAYOUTS = 20;
const MAX_H = 40, MAX_Y = 1000;
// Sizes are worked out in 64px rows (ROW_PX); the board shows square units (a row as tall as a column is wide, builder
// 2026-11-29: "3x3 looks like its really a 1x3"), so a height in rows becomes squares at the board's real square size.
export const ROW_PX = 64;
export const toSquares = (h, sq = ROW_PX) => Math.max(1, Math.ceil(h * ROW_PX / Math.max(1, sq) - 0.1));

// Tile size from what a widget holds. Live content (charts, data, checklists) gets the big tiles, link lists
// grow tall, many buttons go wide, a short note stays small. Heights are worked out for 64px rows.
export function sizeFor(shape = {}) {
  const { links = 0, buttons = 0, live = 0, text = 0 } = shape;
  // The bucket picks the width and a minimum height; the height then grows to fit an estimate of the content at that
  // width (header + padding 124px, a text line ~16 chars per column at 20px, a live row 37px, a link 30px, a row of
  // button chips 24px with ~1.2 chips per column), capped at 8 rows.
  const fitH = ({ w, h }) => {
    const px = 124 + Math.ceil(text / (w * 16)) * 20 + live * 37 + links * 30 + Math.ceil(buttons / (w * 1.2)) * 24;
    return { w, h: Math.min(8, Math.max(h, Math.ceil(px / ROW_PX))) };
  };
  if (live >= 2) return fitH({ w: 6, h: 4 });
  if (links >= 5) return fitH({ w: 3, h: 2 });
  if (buttons >= 5) return fitH({ w: 6, h: 2 });
  if (live === 1 || links + buttons >= 3) return fitH({ w: 4, h: 3 });
  if (text > 110 || links + buttons > 0) return fitH({ w: 3, h: 3 });
  return fitH({ w: 3, h: 2 });
}

const fit = ({ w, h }) => ({ w: Math.min(Math.max(1, w | 0), COLUMNS), h: Math.min(Math.max(1, h | 0), MAX_H) });
const per = (cols) => Math.max(1, Math.round(cols / COLUMNS)); // board columns per 12-column unit

// rank(inst) puts what needs the user first (lower = sooner, e.g. a red tile, then an amber one); within a rank,
// biggest first.
// sq = the board's square size in px (column width); 64 keeps plain rows (the phone).
export function defaultLayout(insts, rank = () => 9, sq = ROW_PX, cols = COLUMNS) {
  const order = insts.map((inst, n) => { const s = fit(inst.size ?? sizeFor(inst.shape)); return { key: inst.key, n, r: rank(inst), s: { w: Math.min(cols, s.w * per(cols)), h: toSquares(s.h, sq) } }; })
    .sort((a, b) => a.r - b.r || b.s.w * b.s.h - a.s.w * a.s.h || a.n - b.n);
  const used = [];
  const free = (x, y, w, h) => {
    for (let r = y; r < y + h; r++) for (let c = x; c < x + w; c++) if (used[r]?.[c]) return false;
    return true;
  };
  const out = {};
  for (const { key, s } of order) {
    for (let y = 0; !out[key]; y++) {
      for (let x = 0; x + s.w <= cols; x++) {
        if (!free(x, y, s.w, s.h)) continue;
        for (let r = y; r < y + s.h; r++) for (let c = x; c < x + s.w; c++) (used[r] ??= [])[c] = true;
        out[key] = { x, y, ...s };
        break;
      }
    }
  }
  // Close the holes packing leaves: each tile (in packing order) widens into free columns on its right, then grows down
  // by up to 3 free rows that sit above the board's bottom edge, so the bento comes out solid.
  const bottom = Math.max(0, ...Object.values(out).map((p) => p.y + p.h));
  for (const { key } of order) {
    const p = out[key];
    while (p.x + p.w < cols && free(p.x + p.w, p.y, 1, p.h)) {
      for (let r = p.y; r < p.y + p.h; r++) used[r][p.x + p.w] = true;
      p.w++;
    }
    for (let n = 0; n < 3 && p.y + p.h < bottom && free(p.x, p.y + p.h, p.w, 1); n++) {
      for (let c = p.x; c < p.x + p.w; c++) (used[p.y + p.h] ??= [])[c] = true;
      p.h++;
    }
  }
  return out;
}

// One column for phones: urgent first (same rank as above), then the wide layout's reading order (top row first, left to
// right). pos: key -> {x,y,w,h} in the wide layout; keys missing from it are left out.
export function phoneOrder(pos, rankOf = () => 9) {
  let y = 0;
  const out = {};
  for (const [key, p] of Object.entries(pos).sort(([a, p], [b, q]) => rankOf(a) - rankOf(b) || p.y - q.y || p.x - q.x)) {
    out[key] = { x: 0, y, w: 1, h: p.h };
    y += p.h;
  }
  return out;
}

// ---- Named layouts. Stored as { active, layouts: [{ name, items: { key: {x,y,w,h,s?} }, hidden: [key], sections }] }.
// Sections (optional): sections = [{ id, name, folded }] in board order, or [] for no
// sections (the board as it always was). When there are any, MAIN ("Everything else") is one of them; a tile's section
// is items[key].s, and a missing or unknown one means MAIN, so new tiles land there.
export const MAIN = 'main', MAIN_NAME = 'Everything else', MAX_SECTIONS = 8;
const SEC_ID = /^(main|s[0-9]{1,6})$/;
const mainSection = () => ({ id: MAIN, name: MAIN_NAME, folded: false });

export function cleanSections(v) {
  const seen = new Set();
  const out = (Array.isArray(v) ? v : [])
    .filter((x) => x && typeof x.id === 'string' && SEC_ID.test(x.id) && !seen.has(x.id) && seen.add(x.id))
    .map((x) => ({ id: x.id, name: cleanName(x.name).slice(0, NAME_MAX) || (x.id === MAIN ? MAIN_NAME : 'Section'), folded: x.folded === true }));
  if (!out.some((x) => x.id === MAIN)) out.push(mainSection());
  while (out.length > MAX_SECTIONS) out.splice(out.findLastIndex((x) => x.id !== MAIN), 1);
  return out.length > 1 ? out : [];
}
const sectionsOf = (l) => (l.sections?.length ? l.sections : [mainSection()]);
export const secOf = (l, key) => { const s = l.items[key]?.s; return (l.sections ?? []).some((x) => x.id === s) ? s : MAIN; };

// What is wrong with a section name, or '' when it is fine. except = the id of the section being renamed.
export function sectionProblem(l, raw, except) {
  const name = cleanName(raw), secs = sectionsOf(l);
  if (!name) return 'Type a name for the section.';
  if (name.length > NAME_MAX) return `Keep the name under ${NAME_MAX + 1} characters.`;
  if (secs.some((x) => x.id !== except && x.name === name)) return `There is already a section called “${name}”.`;
  if (!except && secs.length >= MAX_SECTIONS) return `You can have up to ${MAX_SECTIONS} sections. Remove one first.`;
  return '';
}
// A new section goes just above "Everything else" (the first one brings "Everything else" in, below it). Returns the
// changed layout; the new section's id is its last-but-main entry.
export function addSection(l, raw) {
  const secs = sectionsOf(l);
  let n = 1;
  while (secs.some((x) => x.id === 's' + n)) n++;
  const at = secs.findIndex((x) => x.id === MAIN);
  return { ...l, sections: [...secs.slice(0, at), { id: 's' + n, name: cleanName(raw), folded: false }, ...secs.slice(at)] };
}
export const renameSection = (l, id, raw) => ({ ...l, sections: (l.sections ?? []).map((x) => (x.id === id ? { ...x, name: cleanName(raw) } : x)) });
export const foldSection = (l, id, folded) => ({ ...l, sections: (l.sections ?? []).map((x) => (x.id === id ? { ...x, folded } : x)) });
export function moveSection(l, id, by) {
  const secs = [...(l.sections ?? [])], n = secs.findIndex((x) => x.id === id), m = n + by;
  if (n < 0 || m < 0 || m >= secs.length) return l;
  [secs[n], secs[m]] = [secs[m], secs[n]];
  return { ...l, sections: secs };
}
// Removing a section puts its tiles into "Everything else", below what is there (gridstack floats them up under it).
// Removing the last one but "Everything else" goes back to no sections. "Everything else" itself can't be removed.
export function removeSection(l, id) {
  if (id === MAIN || !(l.sections ?? []).some((x) => x.id === id)) return l;
  const left = l.sections.filter((x) => x.id !== id), sections = left.length > 1 ? left : [];
  const items = Object.fromEntries(Object.entries(l.items).map(([k, { s, ...p }]) => [k,
    s === id ? { ...p, y: Math.min(MAX_Y, p.y + 500) } : sections.some((x) => x.id === s) ? { ...p, s } : p]));
  return { ...l, sections, items };
}
export const layoutsKey = (space, ns = 'bento') => ns + '.layouts.v2.' + (space || 'main'); // v2 = heights in squares
export const rowLayoutsKey = (space, ns = 'bento') => ns + '.layouts.v1.' + (space || 'main'); // v1 = 64px rows, read once
export const oldLayoutKey = (space, ns = 'bento') => ns + '.layout.v1.' + (space || 'main'); // early single layout, read once

const isPos = (p, cols = COLUMNS) => p && ['x', 'y', 'w', 'h'].every((k) => Number.isInteger(p[k]) && p[k] >= 0)
  && p.w >= 1 && p.x + p.w <= cols && p.h >= 1 && p.h <= MAX_H * per(cols) && p.y <= MAX_Y * per(cols);

// Junk or a hand-edited value never breaks the page: bad entries are dropped and those widgets fall back to the default.
// Only x/y/w/h come back, so nothing else stored there (content, noMove, ...) reaches gridstack.
export function cleanItems(v, cols = COLUMNS) {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return {};
  return Object.fromEntries(Object.entries(v).filter(([, p]) => isPos(p, cols))
    .map(([k, { x, y, w, h, s }]) => [k, typeof s === 'string' && SEC_ID.test(s) && s !== MAIN ? { x, y, w, h, s } : { x, y, w, h }]));
}
const cleanHidden = (v) => [...new Set((Array.isArray(v) ? v : []).filter((k) => typeof k === 'string' && k.length <= 200))].slice(0, 500);
export const cleanName = (v) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : '');

const parse = (s) => { try { return JSON.parse(s ?? 'null'); } catch { return null; } };

// The saved layouts in one store, or null when it holds none that can be used (missing, junk, or every layout dropped).
// rows: the store is the older 64px-row one, turned into squares of sq px. cols: as loadLayouts.
const readStore = (storage, key, rows, sq, cols) => {
  let v = null;
  try { v = parse(storage.getItem(key)); } catch { /* storage blocked */ }
  const squares = (items) => (rows ? Object.fromEntries(Object.entries(items).map(([k, p]) => [k, { ...p, h: toSquares(p.h, sq) }])) : items);
  const seen = new Set();
  const layouts = (Array.isArray(v?.layouts) ? v.layouts : [])
    .map((l) => ({ name: cleanName(l?.name), items: squares(cleanItems(l?.items, cols)), hidden: cleanHidden(l?.hidden), sections: cleanSections(l?.sections) }))
    .filter((l) => l.name && l.name.length <= NAME_MAX && !seen.has(l.name) && seen.add(l.name))
    .slice(0, MAX_LAYOUTS);
  return layouts.length ? { active: layouts.some((l) => l.name === v.active) ? v.active : layouts[0].name, layouts } : null;
};
// The newest store with a usable layout, or null. A newer store that is unusable never hides a good older one.
export const readLayouts = (storage, space, sq = ROW_PX, ns = 'bento', cols = COLUMNS) =>
  readStore(storage, layoutsKey(space, ns), false, sq, cols) ?? readStore(storage, rowLayoutsKey(space, ns), true, sq, cols);

// sq: the board's square size, to turn an older layout's 64px rows into squares (read only; v1 stays untouched).
// cols: the board's column count (see COLUMNS); positions that don't fit it are dropped.
export function loadLayouts(storage, space, sq = ROW_PX, ns = 'bento', cols = COLUMNS) {
  const st = readLayouts(storage, space, sq, ns, cols);
  if (st) return st;
  let old = null;
  try { old = parse(storage.getItem(oldLayoutKey(space, ns))); } catch { /* storage blocked */ }
  const items = Object.fromEntries(Object.entries(cleanItems(old, cols)).map(([k, p]) => [k, { ...p, h: toSquares(p.h, sq) }]));
  return { active: 'Main', layouts: [{ name: 'Main', items, hidden: [], sections: [] }] };
}

export const saveLayouts = (storage, space, st, ns = 'bento') => storage.setItem(layoutsKey(space, ns), JSON.stringify(st));
export const current = (st) => st.layouts.find((l) => l.name === st.active) ?? st.layouts[0];

// What is wrong with a new name, or '' when it is fine. except = the layout being renamed.
export function nameProblem(st, raw, except) {
  const name = cleanName(raw);
  if (!name) return 'Type a name for the layout.';
  if (name.length > NAME_MAX) return `Keep the name under ${NAME_MAX + 1} characters.`;
  if (name !== except && st.layouts.some((l) => l.name === name)) return `There is already a layout called “${name}”.`;
  if (!except && st.layouts.length >= MAX_LAYOUTS) return `You can keep up to ${MAX_LAYOUTS} layouts. Delete one first.`;
  return '';
}

// A new layout starts as a copy of the one on screen, so you rearrange from where you are.
export function addLayout(st, raw) {
  const name = cleanName(raw), c = current(st);
  return { active: name, layouts: [...st.layouts, { name, items: structuredClone(c.items), hidden: [...c.hidden], sections: structuredClone(c.sections ?? []) }] };
}
export function renameLayout(st, from, raw) {
  const name = cleanName(raw);
  return { active: st.active === from ? name : st.active, layouts: st.layouts.map((l) => (l.name === from ? { ...l, name } : l)) };
}
export function deleteLayout(st, name) {
  if (st.layouts.length <= 1) return st;
  const n = st.layouts.findIndex((l) => l.name === name), layouts = st.layouts.filter((l) => l.name !== name);
  return { active: st.active === name ? layouts[Math.max(0, n - 1)].name : st.active, layouts };
}
