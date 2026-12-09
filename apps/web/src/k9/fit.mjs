// Where K9's pop-ups may sit (phases 12 and 13). In P9 the board is drawn inside Bento's pane, which clips it, and P9's
// header and status line sit over that pane's edges; a position: fixed pop-up sized to the window slides under them. So
// every pop-up (the Waiting panel, the card pop-up and its veil, the tile menu, the toast) keeps inside the nearest box
// around the board that clips. On K9's own page nothing clips the board, so the area is the whole window.
import { sideInset } from './waiting-items.mjs';

// The nearest box around el that clips (overflow other than visible), as a rect, or null. A clipping box shorter than half
// the window (a small wrapper) is passed over; the walk stops below html and body.
export function clipBox(el) {
  const doc = el?.ownerDocument, win = doc?.defaultView;
  if (!win) return null;
  const root = doc.documentElement, winH = win.innerHeight;
  for (let p = el; p && p !== root && p !== doc.body; p = p.parentElement) {
    if (win.getComputedStyle(p).overflow === 'visible') continue;
    const r = p.getBoundingClientRect();
    if (r.height >= winH / 2) return r;
  }
  return null;
}

// The area a pop-up may use, as window coordinates { top, bottom, left, right }: the clipping box cut to the window, or
// the whole window. Top and bottom follow sideInset (a box taller than the window, or out of sight, gives the window).
export function areaOf(clip, winW, winH) {
  const v = sideInset(clip, winH);
  let left = 0, right = winW;
  if (clip) {
    const l = Math.max(0, Math.round(clip.left)), r = Math.min(winW, Math.round(clip.right));
    if (r > l) { left = l; right = r; }
  }
  return { top: v.top, bottom: winH - v.bottom, left, right };
}

// The area for pop-ups drawn from el (K9's root), measured now.
export function fitArea(el) {
  const win = el.ownerDocument.defaultView, root = el.ownerDocument.documentElement;
  return areaOf(clipBox(el), root.clientWidth || win.innerWidth, win.innerHeight);
}
