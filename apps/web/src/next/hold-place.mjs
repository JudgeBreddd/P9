// Hold the reader's place in a stack of cards: rows that come or go above what is being read (a worker starts, an Ask is
// answered) never move it. Safari has no scroll anchoring, so an iPhone's drawer lurched; Chrome's is switched off here,
// so every browser keeps the place the same way.
import { gap, restTop } from './stick.mjs';

// What is in view, in order, each with its place in the content: a card reaching out over the top is looked into, so the
// marks are the rows being read and not the card around them. A row taller than the view is a mark itself.
function marksIn(el, stack) {
  const { top, bottom } = el.getBoundingClientRect(), marks = [];
  const walk = (box) => {
    const had = marks.length;
    for (const node of box.children) {
      const r = node.getBoundingClientRect();
      if (!r.height || r.bottom <= top || r.top >= bottom) continue;
      if (r.top < top && walk(node)) continue;
      marks.push({ node, y: r.top - top + el.scrollTop });
    }
    return marks.length > had;
  };
  walk(stack);
  return marks;
}

// A ref for the stack inside its scroller (a React ref: what it returns stops it).
export function holdPlace(stack) {
  const el = stack?.parentElement;
  if (!el || typeof ResizeObserver === 'undefined') return;
  el.style.overflowAnchor = 'none';
  // top: where the reader is; left: where the view was left, lower than top while the content is too short to reach it.
  let top = 0, left = 0, marks = [];
  const record = () => { top = left = restTop(el); marks = marksIn(el, stack); };
  // The content got shorter and the browser pulled the view up to its new end: not the reader scrolling.
  const clamped = () => restTop(el) < left && gap(el) <= 1;
  const moved = () => Math.abs(restTop(el) - left) > 1 && !clamped();
  const hold = () => {
    const kept = marks.filter((m) => m.node.isConnected);
    // At the top the newest rows show; a view someone just moved (a finger, a scrollIntoView) is where they want it.
    if (top <= 0 || !kept.length || moved()) return record();
    const edge = el.getBoundingClientRect().top - el.scrollTop;
    const now = kept.map(({ node }) => ({ node, y: node.getBoundingClientRect().top - edge }));
    // The least any of them moved: a row that opens under another, or changes places in its list, moves nothing else.
    const by = now.map((m, i) => m.y - kept[i].y).reduce((a, b) => (Math.abs(b) < Math.abs(a) ? b : a));
    top += by;
    if (Math.abs(top - el.scrollTop) >= 1) el.scrollTop = top;
    left = restTop(el);
    if (Math.abs(left - top) <= 1) record();
    else marks = now; // too short for now (a list being read again): the place comes back with the content
  };
  const onScroll = () => { if (moved()) record(); };
  const rows = new MutationObserver(hold), size = new ResizeObserver(hold);
  el.addEventListener('scroll', onScroll, { passive: true });
  rows.observe(stack, { childList: true, subtree: true, characterData: true });
  size.observe(stack);
  record();
  return () => { rows.disconnect(); size.disconnect(); el.removeEventListener('scroll', onScroll); };
}
