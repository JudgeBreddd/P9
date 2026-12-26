// A desktop view laid over part of /next (a preview's tab or card, Dev Focus's editor) draws above the page, so it steps
// aside for what this page opens over it: a dialog anywhere, or a menu, popover, tooltip or toast reaching over its place.
// role$=dialog is dialog and alertdialog. A toast has one of them too, and says it is not modal.
export const MODAL = '[data-slot=dialog-content],[role$=dialog]:not([aria-modal=false])'
// A menu is matched by its role too: one that names its own slot (a chat row's menu) is still a menu. A popover and a
// notice carry the dialog role too, but they are not modal: a popup placed beside its trigger has a side (data-side), and
// a notice is a toast (or a chat row's note: Archived, with its Undo).
export const REACHING = ["context-menu-content", "context-menu-sub-content", "dropdown-menu-content", "dropdown-menu-sub-content", "popover-content", "tooltip-content", "toast-content", "toast", "row-note"]
  .map((s) => `[data-slot="${s}"]`).join(", ") + ", [data-sonner-toast], [role=menu], [role=dialog][data-side]"
// The part of the area on screen: cut to the window and to each ancestor that clips (a stack that scrolls), so the view
// never draws over what lies past them.
export function shown(el: HTMLElement): DOMRect {
  let { left, top, right, bottom } = el.getBoundingClientRect()
  right = Math.min(right, window.innerWidth); bottom = Math.min(bottom, window.innerHeight); left = Math.max(left, 0); top = Math.max(top, 0)
  for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
    if (getComputedStyle(p).overflow === "visible") continue
    const c = p.getBoundingClientRect()
    left = Math.max(left, c.left); top = Math.max(top, c.top); right = Math.min(right, c.right); bottom = Math.min(bottom, c.bottom)
  }
  return new DOMRect(left, top, Math.max(0, right - left), Math.max(0, bottom - top))
}
// Where a view over el stands now: its place on screen, or not visible while something of the page is over it. A dialog the panel is
// drawn in (the cards' drawer at phone width) does not cover it. While the side panel is dragged wider or narrower it steps
// aside too, or it would take the pointer.
export function placeOf(el: HTMLElement) {
  const r = shown(el), covered = underDialog(el) || reachedOver(el, r) || !!document.querySelector("[data-separator=active]")
  return { visible: r.width > 0 && r.height > 0 && !covered, x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height) }
}
/** Calls place now and after each change that may move or cover el, until the returned function is called. */
export function watchPlace(el: HTMLElement, place: () => void) {
  let frame = 0
  const soon = () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(place) }
  const size = new ResizeObserver(soon), page = new MutationObserver(soon), off = new AbortController(), { signal } = off
  size.observe(el)
  page.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["open", "hidden", "data-state", "data-separator"] })
  window.addEventListener("resize", soon, { signal })
  // A popup or notice reaches its place as its entry animation ends, after the last change to the page.
  for (const e of ["scroll", "transitionend", "animationend"]) window.addEventListener(e, soon, { capture: true, signal })
  place()
  return () => { cancelAnimationFrame(frame); size.disconnect(); page.disconnect(); off.abort() }
}
export const over = (a: DOMRect, b: DOMRect) => a.right > b.left && a.left < b.right && a.bottom > b.top && a.top < b.bottom
// A modal dialog open outside el (one el is drawn in does not cover it), and a menu, popover or toast reaching over r.
export const underDialog = (el: HTMLElement) => [...document.querySelectorAll(MODAL)].some((d) => !d.contains(el) && !d.matches(REACHING))
export const reachedOver = (el: HTMLElement, r: DOMRect) => [...document.querySelectorAll(REACHING)].some((p) => !el.contains(p) && over(p.getBoundingClientRect(), r))
