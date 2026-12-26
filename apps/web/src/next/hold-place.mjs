// Hold the reader's place in a stack of cards: rows that come or go above what is being read (a worker starts, an Ask is
// answered) never move it. For a browser with no scroll anchoring of its own (Safari, so every iPhone); one that has it
// (Chromium: the desktop app) is left to it.
import { gap, restTop } from './stick.mjs';

// What is in view, in order, each with its place in the content: a card reaching out over the top is looked into, so the
// marks are the rows being read and not the card around them. A row taller than the view is a mark itself. What sticks to
// the top is no mark: it stays where it is whatever moves under it.
export function marksIn(el, stack) {
  const { top, bottom } = el.getBoundingClientRect(), marks = [];
  const walk = (box) => {
    const had = marks.length;
    for (const node of box.children) {
      const r = node.getBoundingClientRect();
      if (!r.height || r.bottom <= top || r.top >= bottom) continue;
      if (getComputedStyle(node).position === 'sticky') continue;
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
  if (!el || typeof ResizeObserver === 'undefined' || globalThis.CSS?.supports?.('overflow-anchor', 'auto')) return;
  // top: where the reader is; left: where the view was left, less than top while the content is too short to reach it.
  let top = 0, left = 0, marks = [], wait;
  const record = () => { clearTimeout(wait); wait = 0; top = left = restTop(el); marks = marksIn(el, stack); };
  // The content got shorter and the browser pulled the view up to its new end: not the reader scrolling.
  const clamped = () => restTop(el) < left && gap(el) <= 1;
  const moved = () => Math.abs(restTop(el) - left) > 1 && !clamped();
  const hold = () => {
    const kept = marks.filter((m) => m.node.isConnected);
    // At the top the newest rows show; a view someone just moved (a finger, a scrollIntoView) is where they want it.
    if (!top || !left || !kept.length || moved()) return record();
    const edge = el.getBoundingClientRect().top - el.scrollTop;
    const now = kept.map(({ node }) => ({ node, y: node.getBoundingClientRect().top - edge }));
    // The least any of them moved: a row that opens under another moves nothing. When a row in view leaves for the top of
    // its list, the rows under it stay and those over it move down.
    const by = now.map((m, i) => m.y - kept[i].y).reduce((a, b) => (Math.abs(b) < Math.abs(a) ? b : a));
    top += by;
    // Against where it rests, not where a bounce has it: writing over a bounce stops it dead (stick.mjs).
    const to = Math.max(0, Math.min(top, el.scrollHeight - el.clientHeight));
    if (Math.abs(to - restTop(el)) >= 1) el.scrollTop = to;
    left = restTop(el);
    if (Math.abs(left - top) <= 1) return record();
    // Too short for now: a list being read again brings the place back with it. A card that is closed, or a list that is
    // done, does not: after a moment, or at the next press, the reader is where the view is.
    marks = now;
    wait ||= setTimeout(record, 3000);
  };
  const onScroll = () => { if (moved()) record(); };
  const rows = new MutationObserver(hold), size = new ResizeObserver(hold);
  const onPress = () => { if (wait) record(); };
  el.addEventListener('scroll', onScroll, { passive: true });
  document.addEventListener('pointerdown', onPress, true);
  rows.observe(stack, { childList: true, subtree: true, characterData: true });
  size.observe(stack); size.observe(el); // el: a keyboard that closes, a window made taller
  record();
  return () => {
    clearTimeout(wait); rows.disconnect(); size.disconnect();
    el.removeEventListener('scroll', onScroll); document.removeEventListener('pointerdown', onPress, true);
  };
}

// For a press that opens a panel above the cards (a pinned artifact, a preview): the stack goes to its top to show it, and
// there nothing is held, so a panel that loads late still shows.
export function showTop() {
  const box = document.querySelector('[data-slot="right-panel-stack"]')?.parentElement;
  if (box) box.scrollTop = 0;
}
