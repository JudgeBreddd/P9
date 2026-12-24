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
// The thread column's own height, without the blank readAt keeps under it.
export function columnHeight(el, column) {
  const kept = column.style.minHeight, top = el.scrollTop
  if (!kept) return column.offsetHeight
  column.style.minHeight = ""
  const height = column.offsetHeight
  column.style.minHeight = kept
  el.scrollTop = top // the shorter column may have clamped it
  return height
}
// Put the view at top and say where it rests. A column too short to scroll that far keeps the blank it had under its last
// line; newer lines fill it, and it follows the scroller's own height (a phone's keyboard).
export function readAt(el, column, top) {
  column.style.minHeight = ""
  if (top > end(el)) column.style.minHeight = `calc(100% + ${top}px)`
  el.scrollTop = top
  return restTop(el)
}
// The blank never outlasts the place it keeps. Text shorter by less (a reload, steps hidden) brings the view up with its last line.
export const refit = (el, column, less) => column.style.minHeight ? readAt(el, column, Math.max(0, restTop(el) - less)) : restTop(el)
// The reader scrolled up: only the blank still in view stays, so the end is where the last line shows. It never moves the
// view: a write to scrollTop mid-scroll cuts a wheel's or a finger's scroll short.
export function trim(el, column) {
  if (!column.style.minHeight) return
  column.style.minHeight = `calc(100% + ${restTop(el)}px)`
  if (gap(el) > 2) column.style.minHeight = "" // the text alone reaches past the view
}
