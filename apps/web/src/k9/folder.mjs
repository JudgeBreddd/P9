// Widget folders (phase 5). Every widget that isn't a Makunouchi built-in is a folder holding two files:
//   widget.json  { "name": "Due count", "about": "What it shows, one line", "author"?: "you", "size"?: { "w": 3, "h": 3 },
//                  "data"?: "<id of a P9 data tile or card>", "settings"?: [up to 8, see settings.mjs], "uses"?: ["asks"] }
//   card.html    a small page with inline CSS and JS only. It runs in P9's card frame (sandbox="allow-scripts", CSP
//                default-src 'none'): no network, no cookies, no window.p9. With data, K9 asks p9.mission('data', { id })
//                every 30 s and hands the answer to the card as a p9data event (event.detail), as P9 does for its cards.
//                Views (views.mjs): <html data-view="min|norm|exp"> is set before the card's own scripts. min = one line
//                (shown only if the card reports a height of 48px or less; else K9's icon and title line), norm = as is,
//                exp = everything (K9 sizes the frame to the height the card reports).
//                uses: what more of P9 it may reach. "asks": the open Asks come as its data and p9answer answers one (card.mjs).
// K9 reads no files: the host passes the folders in (mountK9's widgets: [{ from, json, html }]). Widgets made by hand in
// K9 are the same two parts, kept in this browser (handLoad/handSave). Groups: tezukuri = yours, ekiben = community.
import { esc } from './html.mjs';
import { head, aboutOf, minLine } from './widgets/data.mjs';
import { frameWithData } from './widgets/card.mjs';
import { parseSettings, withSettings } from './settings.mjs';

export const FOLDERS = Symbol('k9 widget folders'); // overview[FOLDERS] = the parsed folders, read by the folder widget type
export const HTML_MAX = 200 * 1024;
const FIELDS = ['name', 'about', 'author', 'size', 'data', 'settings', 'uses'];
export const USES = ['asks'];
const ID = /^[\w-]{1,64}$/;
const str = (v, lo, hi) => typeof v === 'string' && v.trim().length >= lo && v.trim().length <= hi;
const cells = (v) => Number.isInteger(v) && v >= 1 && v <= 12;
const GROUP = /^[\w-]{1,32}$/;
export const handKeyOf = (name) => 'folder:tezukuri:hand-' + slug(name);
export const communityKeyOf = (from) => 'folder:ekiben:' + slug(from); // the key loadFolders gives a community widget
export const slug = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'widget';

// widget.json (text or parsed) + card.html -> { widget } or { error } with a sentence saying what to fix.
export function parseWidget(json, html) {
  let w = json;
  if (typeof json === 'string') {
    try { w = JSON.parse(json); } catch (e) { return { error: `widget.json is not valid JSON (${e.message}).` }; }
  }
  if (!w || typeof w !== 'object' || Array.isArray(w)) return { error: 'widget.json must be one object: { "name": ..., "about": ... }.' };
  const extra = Object.keys(w).filter((k) => !FIELDS.includes(k));
  if (extra.length) return { error: `widget.json has a field Bento does not know: ${extra.join(', ')}. Allowed: ${FIELDS.join(', ')}.` };
  if (!str(w.name, 1, 40)) return { error: 'widget.json needs a "name" of 1 to 40 characters.' };
  if (!str(w.about, 1, 200)) return { error: 'widget.json needs an "about" line saying what the widget shows (up to 200 characters).' };
  if (w.author !== undefined && !str(w.author, 1, 60)) return { error: '"author" in widget.json must be 1 to 60 characters.' };
  if (w.size !== undefined && !(w.size && cells(w.size.w) && cells(w.size.h) && Object.keys(w.size).length === 2))
    return { error: '"size" in widget.json must be { "w": 1 to 12, "h": 1 to 12 }.' };
  if (w.data !== undefined && !(typeof w.data === 'string' && ID.test(w.data)))
    return { error: '"data" in widget.json must be the id of a P9 data tile or card (letters, digits, - and _).' };
  if (w.uses !== undefined && !Array.isArray(w.uses)) return { error: '"uses" in widget.json must be a list, like ["asks"].' };
  const uses = [...new Set(w.uses ?? [])], odd = uses.filter((u) => !USES.includes(u));
  if (odd.length) return { error: `"uses" in widget.json can only list ${USES.map((u) => `"${u}"`).join(', ')}, not ${odd.map((u) => JSON.stringify(u)).join(', ')}.` };
  if (uses.includes('asks') && w.data !== undefined) return { error: 'A widget that uses "asks" gets the Asks as its data, so it cannot also name "data".' };
  let settings;
  if (w.settings !== undefined) { const r = parseSettings(w.settings); if (r.error) return { error: r.error }; settings = r.settings; }
  if (typeof html !== 'string' || !html.trim()) return { error: 'card.html is missing or empty.' };
  if (html.length > HTML_MAX) return { error: `card.html is over ${HTML_MAX / 1024} KB.` };
  return { widget: { name: w.name.trim(), about: w.about.trim(), author: w.author?.trim(), size: w.size ?? { w: 4, h: 4 }, data: w.data, ...(settings ? { settings } : {}), ...(uses.length ? { uses } : {}), html } };
}

// The host's folders plus the hand-made ones -> { ok: [instance], refused: [{ from, error }] }. Keys are folder:<group>:<slug>,
// one per slug (a second folder with the same name is refused, so a saved layout never points at two widgets).
export function loadFolders(list, group = 'tezukuri') {
  const ok = [], refused = [], seen = new Set();
  for (const f of Array.isArray(list) ? list : []) {
    const from = String(f?.from ?? f?.name ?? 'a widget folder').slice(0, 80);
    const { widget, error } = parseWidget(f?.json, f?.html);
    if (error) { refused.push({ from, error }); continue; }
    const g = typeof f.group === 'string' && GROUP.test(f.group) ? f.group : group;
    const key = f.hand ? handKeyOf(widget.name) : `folder:${g}:${slug(f.from ?? widget.name)}`;
    if (seen.has(key)) { refused.push({ from, error: `another widget is already called ${widget.name}.` }); continue; }
    seen.add(key);
    ok.push({ key, title: widget.name, text: widget.about, size: widget.size, data: widget.data, html: widget.html, author: widget.author === 'Omakase' ? 'an agent' : widget.author, settings: widget.settings, uses: widget.uses,
      group: f.hand ? 'tezukuri' : g, hand: !!f.hand, tone: 'live', ...(f.pin ? { pin: f.pin } : {}) });
  }
  return { ok, refused };
}

// Hand-made widgets, kept in this browser per space: [{ json, html }].
const handKey = (space) => 'k9.widgets.v1.' + space;
export function handLoad(storage, space) {
  try { const v = JSON.parse(storage.getItem(handKey(space)) || '[]'); return Array.isArray(v) ? v.filter((x) => x && typeof x === 'object') : []; } catch { return []; }
}
export const handList = (storage, space) => handLoad(storage, space).map((x) => ({ json: x.json, html: x.html, from: 'hand-' + slug(x.json?.name ?? ''), hand: true }));
// Adds one hand-made widget. Returns { error } if it doesn't parse, so nothing bad is ever kept. A name whose key is
// already taken (another widget of yours, or one that only shares its letters: "Budget!" and "Budget?") is refused, so an
// Add never overwrites a widget's only copy; { replace: true } replaces it on purpose.
export function handSave(storage, space, json, html, { replace = false } = {}) {
  const { widget, error } = parseWidget(json, html);
  if (error) return { error };
  const all = handLoad(storage, space), taken = all.find((x) => slug(x.json?.name ?? '') === slug(widget.name));
  if (taken && !replace) return { error: `You already have a widget called ${String(taken.json?.name ?? widget.name).trim()} here (names are matched by their letters and numbers). Pick another name, or delete that one first.`, taken: true };
  const keep = all.filter((x) => x !== taken);
  try { storage.setItem(handKey(space), JSON.stringify([...keep, { json: typeof json === 'string' ? JSON.parse(json) : json, html }])); }
  catch { return { error: 'This browser would not store it (storage full or blocked).' }; }
  return { key: handKeyOf(widget.name) };
}
export function handDelete(storage, space, key) {
  const keep = handLoad(storage, space).filter((x) => handKeyOf(x.json?.name ?? '') !== key);
  try { storage.setItem(handKey(space), JSON.stringify(keep)); } catch { /* nothing kept, nothing lost */ }
}

export default {
  type: 'folder',
  label: 'Widget folder',
  instances: (d) => (Array.isArray(d?.[FOLDERS]) ? d[FOLDERS] : []),
  render: (inst, d, view) => (view === 'min' ? minLine(inst.title, inst.hand ? '✎' : '◇', '', true)
    : head(inst.title, inst.hand ? '✎' : '◇', inst.text) + aboutOf(inst.text) + '<div class="k9-cardbox" data-k9-body><p class="k9-note">Loading…</p></div>')
    + '<p class="k9-note" data-k9-cardnote hidden></p>',
  // ctx.mem (k9.mjs): { of(key) -> { values, kept }, keep(key, value) -> null or a sentence }; settings.mjs says what the card gets.
  mount(el, inst, { bridge, framePage, view, onHeight, mem }) {
    const box = el.querySelector('[data-k9-body]');
    if (!framePage) { box.innerHTML = view === 'min' ? '' : '<p class="k9-note">Widgets show inside P9 only (no card frame here).</p>'; return () => {}; }
    const m = mem?.of(inst.key) ?? { values: {}, kept: null };
    return frameWithData(el, box, { page: framePage, title: inst.title, html: withSettings(inst.html, m.values, m.kept), dataId: inst.data, bridge, view, onHeight,
      onKeep: mem ? (value) => mem.keep(inst.key, value) : undefined, asks: inst.uses?.includes('asks') ? inst.title : undefined });
  },
};

export const refusedHtml = (refused) => (refused.length
  ? '<div class="k9-refused" role="status"><p>Not loaded:</p><ul>' + refused.map((r) => `<li><b>${esc(r.from)}</b>: ${esc(r.error)}</li>`).join('') + '</ul></div>'
  : '');
