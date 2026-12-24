// A desktop view laid over part of /next (the Preview panel's page, Dev Focus's editor) draws above the page, so it steps
// aside for what this page opens over it: a dialog anywhere, or a menu, popover, tooltip or toast reaching over its place.
import { listen } from "../browser.mjs"
export const MODAL = '[data-slot="dialog-content"], [role="dialog"], [role="alertdialog"]'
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
export const over = (a: DOMRect, b: DOMRect) => a.right > b.left && a.left < b.right && a.bottom > b.top && a.top < b.bottom
// A modal dialog open outside el (one el is drawn in does not cover it), and a menu, popover or toast reaching over r.
export const underDialog = (el: HTMLElement) => [...document.querySelectorAll(MODAL)].some((d) => !d.contains(el) && !d.matches(REACHING))
export const reachedOver = (el: HTMLElement, r: DOMRect) => [...document.querySelectorAll(REACHING)].some((p) => !el.contains(p) && over(p.getBoundingClientRect(), r))
// Where a view goes, in whole pixels.
export const box = (r: DOMRect) => ({ x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height) })
// Calls place now, and on the next frame after anything that can move or cover el. soon asks for one more; stop ends it.
export function follow(el: HTMLElement, place: () => void) {
  let frame = 0
  const soon = () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(place) }
  const size = new ResizeObserver(soon), page = new MutationObserver(soon)
  size.observe(el)
  page.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["open", "hidden", "data-state"] })
  // A popup or notice reaches its place as its entry animation ends, after the last change to the page.
  const off = listen(window, "resize scroll transitionend animationend", soon, true)
  place()
  return { soon, stop: () => { cancelAnimationFrame(frame); size.disconnect(); page.disconnect(); off() } }
}
