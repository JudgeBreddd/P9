// Stick to the bottom: the thread follows its newest line while the reader is at the end. A touch screen bounces a
// scroller past its end (scrollTop over scrollHeight - clientHeight) and back; that bounce is the end, never the reader's
// place, and writing scrollTop during it stops the bounce dead, so the view snaps back each frame and stutters.

// The highest scrollTop the scroller rests at.
const end = (el) => Math.max(0, el.scrollHeight - el.clientHeight)
// Where the view rests: a bounce past either end counts as that end.
export const restTop = (el) => Math.min(Math.max(0, el.scrollTop), end(el))
// How far the resting view is from the end.
export const gap = (el) => end(el) - restTop(el)
// The reader scrolled up since readTop (the last place seen at rest), and its scroll event has not come yet; a view at the
// end (a shorter page clamped it, or a bounce settling back) did not.
export const movedUp = (el, readTop) => restTop(el) < readTop - 1 && gap(el) > 2
// Put the view at the end and say where it rests. A view already there, or bouncing past it, is left alone.
export function follow(el) {
  if (el.scrollTop < end(el)) el.scrollTop = el.scrollHeight
  return restTop(el)
}
// The follow starts again only at the end itself: a view a little short of it is the reader's place, even when a redraw
// (the browser's scroll anchoring as a line above changes height) moved it down without them.
export const atEnd = (el) => gap(el) <= 2
// A blank under the thread column's last line, so the view can rest at top; none without one. Newer lines fill it, and it
// follows the scroller's own height (a phone's keyboard).
export const blank = (column, top) => { if (column) column.style.minHeight = top ? `calc(100% + ${top}px)` : "" }
// The thread column's own height, without its blank.
export function columnHeight(el, column) {
  const kept = column.style.minHeight, top = el.scrollTop
  blank(column)
  const height = column.offsetHeight
  if (kept) {
    column.style.minHeight = kept
    el.scrollTop = top // the shorter column may have clamped it
  }
  return height
}
// Put the view at top, on a blank when the column is too short to scroll that far, and say where it rests.
export function readAt(el, column, top) {
  blank(column)
  if (top > end(el)) blank(column, top)
  el.scrollTop = Math.max(0, top)
  return restTop(el)
}
// The reader scrolled up: only the blank still in view stays, so the end is where the last line shows. It never moves the
// view: a write to scrollTop mid-scroll cuts a wheel's or a finger's scroll short.
export function trim(el, column) {
  if (!column.style.minHeight) return
  blank(column, restTop(el))
  if (gap(el) > 2) blank(column) // the text alone reaches past the view
}
