import test from 'node:test';
import assert from 'node:assert/strict';
import { atEnd, columnHeight, follow, gap, movedUp, readAt, restTop, trim } from '../apps/web/src/next/stick.mjs';

// A scroller as a browser keeps it: a write clamps to the end, and a touch screen's bounce can report scrollTop past it.
function scroller(scrollTop, scrollHeight = 2000, clientHeight = 800) {
  const el = { scrollHeight, clientHeight, writes: 0, top: scrollTop };
  Object.defineProperty(el, 'scrollTop', {
    get() { return this.top; },
    set(v) { this.writes++; this.top = Math.min(Math.max(0, v), this.scrollHeight - this.clientHeight); },
  });
  return el;
}

test('stick to the bottom: a scrollTop bounced past the end is the end, and the follow leaves the bounce alone', () => {
  const bounced = scroller(1290); // 90 past the end (1200)
  assert.equal(restTop(bounced), 1200, 'the bounce rests at the end');
  assert.equal(gap(bounced), 0, 'a bounce past the end is at the end, not a negative distance');
  assert.equal(follow(bounced), 1200, 'the follow says the view rests at the end');
  assert.equal(bounced.writes, 0, 'the follow never writes scrollTop mid-bounce, so the bounce is not snapped back each frame');
  // The bounce settling back toward the end, past a place read mid-bounce, is not the reader moving up.
  bounced.top = 1240;
  assert.equal(movedUp(bounced, 1290), false, 'settling back from the bounce is not a move up');
  bounced.top = 1200;
  assert.equal(movedUp(bounced, restTop(scroller(1290))), false, 'resting at the end is not a move up');
  // A bounce past the top is the top.
  assert.equal(restTop(scroller(-40)), 0);
});

test('stick to the bottom: a view short of the end is followed, and a real move up still stops the follow', () => {
  const grew = scroller(1200, 2300); // a new line made the page 300 taller
  assert.equal(follow(grew), 1500, 'the follow moves the view to the new end');
  assert.equal(grew.writes, 1);
  const read = scroller(900);
  assert.equal(movedUp(read, 1200), true, 'the reader scrolled up 300');
  assert.equal(gap(read), 300);
});

test('stick to the bottom: only the end itself starts the follow again, a view a little short of it does not', () => {
  assert.equal(atEnd(scroller(1200)), true);
  assert.equal(atEnd(scroller(1250)), true, 'a bounce past the end is the end');
  assert.equal(atEnd(scroller(1185)), false, '15 px short is the reader\'s place');
});

// A thread column in an 800 px scroller, which is as tall as the column or the blank kept under it.
function column(text, scrollTop = 0) {
  const style = { minHeight: '' }, el = scroller(scrollTop);
  const kept = () => style.minHeight ? 800 + parseFloat(style.minHeight.split('+')[1]) : 0;
  const col = { style, text, get offsetHeight() { return Math.max(this.text, kept()); } };
  Object.defineProperty(el, 'scrollHeight', { get: () => Math.max(800, col.offsetHeight) });
  return { el, col };
}

test('stick to the bottom: the blank kept under a short chat is not its height, and goes once the text needs none', () => {
  const { el, col } = column(1000);
  assert.equal(readAt(el, col, 700), 700, 'the view rests past the text, on the blank');
  assert.equal(columnHeight(el, col), 1000, 'the text alone');
  assert.equal(el.scrollTop, 700, 'measuring leaves the view');
  assert.equal(readAt(el, col, restTop(el) - 100), 600, 'text 100 shorter brings the view up with its last line');
  el.top = 400;
  el.writes = 0; trim(el, col);
  assert.equal(gap(el), 0, 'a scroll up leaves only the blank in view');
  el.top = 150;
  trim(el, col);
  assert.deepEqual([el.top, el.writes], [150, 0], 'a scroll up is never written over');
  assert.equal(col.style.minHeight, '', 'no blank in view, none kept');
  assert.equal(gap(el), 50, 'the end is the last line');
  readAt(el, col, 700); col.text = 100;
  assert.equal(readAt(el, col, restTop(el) - 900), 0, 'a reload to a short page shows it from its top');
  assert.equal(col.style.minHeight, '');
});
