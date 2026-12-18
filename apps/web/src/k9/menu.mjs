// The tile menu (design round 3, builder 2026-11-29: "When a box is right clicked, it should give a few options: hide, move to
// section (list current sections in layout), move (top or bottom of current section), and anything else you might feel worth
// having"). Opened by a right-click on a tile, the Menu key or Shift+F10 inside one, a long press on a phone, or the tile's
// ⋯ button. tileMenu() says what the menu holds (pure, unit tested); openMenu() draws a WAI-ARIA menu and runs it.
// A right-click inside a card's own content never gets here: the card is a sandboxed frame, so the browser's menu shows.
import { esc } from './html.mjs';
import { VIEWS, VIEW_NAMES } from './views.mjs';
import { icon } from './icons.mjs';
import { fitArea } from './fit.mjs';

const WIDE_ONLY = 'On a wider screen';

// ctx: { sections: [{ id, name }], here (section id), wide (the full grid, not the phone column), about (the tile
// has an (i) text), own (one of your widgets: Share to Ekiben), hand (made by hand in this browser: Delete),
// view (the tile's view: min, norm, exp; design round 4), wait (the Waiting tile only: its decide-after limit in days),
// settings (a widget folder that lists settings: Settings…) }
// -> [{ id, label, icon?, hint?, disabled?, checked?, danger?, sec?, v? } | { sep: true } | { head: label }]
const VIEW_HINTS = { min: 'one line', norm: '', exp: 'all of it' };
export const VIEW_ITEMS = VIEWS.map((v) => [v, VIEW_NAMES[v], VIEW_HINTS[v]]);
export function tileMenu(ctx) {
  const view = ctx.view ?? 'norm';
  const out = [{ id: 'hide', label: 'Hide', icon: 'hide' }, { sep: true }, { head: 'View' }];
  for (const [v, label, hint] of VIEW_ITEMS) out.push({ id: 'view', v, label, checked: v === view, ...(hint ? { hint } : {}) });
  out.push({ sep: true });
  if (ctx.sections?.length) {
    out.push({ head: 'Move to section' });
    for (const s of ctx.sections) out.push({ id: 'to-section', sec: s.id, label: s.name, checked: s.id === ctx.here, disabled: s.id === ctx.here });
  } else out.push({ id: 'to-section', label: 'Move to section', icon: 'rows', disabled: true, hint: 'Add sections in Edit layout' });
  out.push({ sep: true });
  const wideOnly = (item) => (ctx.wide ? item : { ...item, disabled: true, hint: WIDE_ONLY });
  out.push(wideOnly({ id: 'top', label: ctx.sections?.length ? 'Move to top of section' : 'Move to top', icon: 'up' }));
  out.push(wideOnly({ id: 'bottom', label: ctx.sections?.length ? 'Move to bottom of section' : 'Move to bottom', icon: 'down' }));
  // Expanded is as tall as its content; Bigger and Smaller change the Normal size, or the Minimal width in Minimal view.
  const sized = (item) => (view !== 'exp' ? wideOnly(item) : { ...item, disabled: true, hint: 'Not in Expanded view' });
  out.push(sized({ id: 'bigger', label: 'Bigger', icon: 'grow', hint: 'half a step' }));
  out.push(sized({ id: 'smaller', label: 'Smaller', icon: 'shrink', hint: 'half a step' }));
  out.push({ sep: true }, { id: 'refresh', label: 'Refresh', icon: 'refresh' });
  if (Number.isInteger(ctx.wait)) out.push({ id: 'wait-limit', label: `Decide after ${ctx.wait} days…`, icon: 'clock' }); // the Waiting tile only (round 5a)
  if (ctx.settings) out.push({ id: 'wset', label: 'Settings…', icon: 'sliders' }); // a widget folder's own settings (settings.mjs)
  if (ctx.about) out.push({ id: 'about', label: 'What this tile is for', icon: 'info' });
  if (ctx.own || ctx.hand) out.push({ sep: true });
  if (ctx.own) out.push(wideOnly({ id: 'share', label: 'Share to Ekiben', icon: 'out', hint: 'community' }));
  if (ctx.hand) out.push({ id: 'delete', label: 'Delete widget…', icon: 'trash', danger: true });
  return out;
}

// One half step bigger (dir 1) or smaller (-1) on a cols-wide grid; a tile at the right edge grows to the left.
export function stepSize({ x, w, h }, dir, cols) {
  const nw = Math.min(Math.max(w + dir, 1), cols), nh = Math.max(h + dir, 1);
  return { x: Math.min(x, cols - nw), w: nw, h: nh };
}

// Where "Move to bottom" puts a tile: under the lowest other tile, starting at its column, so float-up can't lift it
// above that tile (the grid floats tiles up into empty rows).
export function bottomSpot(me, others, cols) {
  if (!others.length) return { x: me.x, y: 0 };
  const low = others.reduce((a, b) => (b.y + b.h > a.y + a.h ? b : a));
  return { x: Math.min(low.x, cols - me.w), y: low.y + low.h };
}

// Draws the menu at (x, y) in host and runs it until a pick or a close. onPick(item) gets the picked item;
// onClose(how) runs once: 'pick' | 'escape' | 'tab' | 'outside'. Returns close().
// anchor (optional): the element the menu belongs to (its tile). A page scroll then carries the menu along with it, and
// closes it only once the anchor has left the window; without one, any page scroll closes the menu.
export function openMenu(host, { label, items, x, y, onPick, onClose, anchor }) {
  const el = document.createElement('div');
  el.className = 'k9-menu';
  el.setAttribute('role', 'menu');
  el.setAttribute('aria-label', label);
  el.tabIndex = -1;
  let n = 0;
  el.innerHTML = items.map((it) => {
    if (it.sep) return '<div class="k9-menu-sep" role="separator"></div>';
    if (it.head) return `<div class="k9-menu-head" role="presentation">${esc(it.head)}</div>`;
    const radio = !!(it.sec || it.v), role = radio ? 'menuitemradio' : 'menuitem';
    return `<div class="k9-menu-item${it.danger ? ' is-danger' : ''}" role="${role}" tabindex="-1" data-n="${n++}"`
      + `${radio ? ` aria-checked="${!!it.checked}"` : ''}${it.disabled ? ' aria-disabled="true"' : ''}>`
      + `<span class="k9-menu-ico" aria-hidden="true">${radio ? (it.checked ? icon('check') : '') : it.icon ? icon(it.icon) : ''}</span>`
      + `<span class="k9-menu-label">${esc(it.label)}</span>${it.hint ? `<span class="k9-menu-hint">${esc(it.hint)}</span>` : ''}</div>`;
  }).join('');
  const picks = items.filter((it) => !it.sep && !it.head);
  host.append(el);
  // Inside the box that clips the board (P9's Bento pane, else the window), 8px from every edge; a taller menu scrolls.
  // Also on every move after (a scroll that carries its anchor), so it never slides under P9's header or status line.
  const place = (px, py) => {
    const a = fitArea(host), ah = a.bottom - a.top;
    el.style.maxHeight = (ah - 16) + 'px';
    // Never wider than the area less 8px a side; width is the content box, so padding and border come off first.
    const cs = getComputedStyle(el), frame = ['paddingLeft', 'paddingRight', 'borderLeftWidth', 'borderRightWidth'].reduce((t, k) => t + (parseFloat(cs[k]) || 0), 0);
    const most = Math.max(0, a.right - a.left - 16 - frame);
    el.style.maxWidth = Math.min(320, most) + 'px'; el.style.minWidth = Math.min(230, most) + 'px';
    const r = el.getBoundingClientRect();
    el.style.left = Math.round(Math.max(a.left + 8, Math.min(px, a.right - r.width - 8))) + 'px';
    el.style.top = Math.round(Math.min(Math.max(py, a.top + 8), a.bottom - Math.min(r.height, ah - 16) - 8)) + 'px';
    return a;
  };
  place(x, y);

  const rows = [...el.querySelectorAll('.k9-menu-item')];
  const live = rows.filter((row) => row.getAttribute('aria-disabled') !== 'true');
  const move = (to) => { if (to) to.focus(); };
  let done = false;
  const close = (how) => {
    if (done) return;
    done = true;
    document.removeEventListener('pointerdown', outside, true);
    window.removeEventListener('resize', away);
    window.removeEventListener('blur', away);
    document.removeEventListener('scroll', scrolled, true);
    el.remove();
    onClose?.(how);
  };
  const outside = (e) => { if (!el.contains(e.target)) close('outside'); };
  const away = (e) => { if (!(e?.target instanceof Node && el.contains(e.target))) close('outside'); }; // a resize or blur targets window
  // A scroll inside a tall menu keeps it open; a page scroll moves it with its anchor (gap fixed 2026-12-01: a ⋯ press
  // that scrolled the page used to close the menu it had just opened).
  let was = anchor?.getBoundingClientRect();
  const scrolled = (e) => {
    if (e?.target instanceof Node && el.contains(e.target)) return;
    if (!anchor?.isConnected) return close('outside');
    const now = anchor.getBoundingClientRect(), a = fitArea(host); // out of the pane's sight (or the window's) closes it
    if (now.bottom <= a.top || now.top >= a.bottom || now.right <= a.left || now.left >= a.right) return close('outside');
    const dx = now.left - was.left, dy = now.top - was.top;
    was = now;
    if (!dx && !dy) return;
    const px = parseFloat(el.style.left) + dx, py = parseFloat(el.style.top) + dy;
    const whole = !a.top && !a.left && a.bottom === innerHeight && a.right === document.documentElement.clientWidth;
    if (!whole) return void place(px, py); // in a pane: kept inside it, never under P9's header or status line
    el.style.left = Math.round(px) + 'px'; el.style.top = Math.round(py) + 'px'; // K9's own page: on its tile, as before
  };
  const pick = (row) => {
    if (!row || row.getAttribute('aria-disabled') === 'true') return;
    const it = picks[+row.dataset.n];
    close('pick');
    onPick(it);
  };
  el.onclick = (e) => { e.stopPropagation(); pick(e.target.closest('.k9-menu-item')); }; // not to the page: a pick is not a click on it
  el.oncontextmenu = (e) => e.preventDefault();
  el.onkeydown = (e) => {
    const at = live.indexOf(document.activeElement);
    const go = {
      ArrowDown: () => move(live[(at + 1) % live.length]),
      ArrowUp: () => move(live[(at - 1 + live.length) % live.length]),
      Home: () => move(live[0]),
      End: () => move(live[live.length - 1]),
      Enter: () => pick(document.activeElement),
      ' ': () => pick(document.activeElement),
      Escape: () => close('escape'),
      Tab: () => close('tab'),
    }[e.key];
    if (!go) return;
    if (e.key !== 'Tab') e.preventDefault();
    e.stopPropagation();
    go();
  };
  for (const row of rows) row.onpointermove = () => { if (document.activeElement !== row) row.focus({ preventScroll: true }); };
  document.addEventListener('pointerdown', outside, true);
  window.addEventListener('resize', away);
  window.addEventListener('blur', away);
  document.addEventListener('scroll', scrolled, true);
  (live[0] ?? el).focus();
  return { el, close };
}
