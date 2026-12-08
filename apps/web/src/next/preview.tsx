// /next's Preview panel (the old screen's preview-panel.mjs): a macro's preview address, shown by the desktop's own view
// laid over the panel's area (apps/desktop/preview-ipc.mjs, p9:preview). Like the old panel's, the view draws above the
// page, so it steps aside while a dialog is open or a menu, popover or toast reaches over it. Loaded on first open.
import * as React from "react"

import { Button } from "@/components/ui/button"
import { Panel } from "@/components/ui/panel"
import { PREVIEW_WHY } from "../preview-words.mjs"

export type PreviewAt = { url: string; name: string }
type Ask = { url: string | null } | { visible: boolean; url?: string; x?: number; y?: number; width?: number; height?: number; reload?: boolean }
const bridge = () => (window as unknown as { p9?: { preview?: (p: Ask) => Promise<{ error?: string } | undefined> } }).p9?.preview

const MODAL = '[data-slot="dialog-content"], [role="dialog"], [role="alertdialog"]'
const REACHING = ["context-menu-content", "context-menu-sub-content", "dropdown-menu-content", "dropdown-menu-sub-content", "popover-content", "tooltip-content", "toast-content"]
  .map((s) => `[data-slot="${s}"]`).join(", ") + ", [data-sonner-toast]"
// The part of the area on screen: cut to the window and to each ancestor that clips (a stack that scrolls), so the view
// never draws over what lies past them.
function shown(el: HTMLElement): DOMRect {
  let { left, top, right, bottom } = el.getBoundingClientRect()
  right = Math.min(right, window.innerWidth); bottom = Math.min(bottom, window.innerHeight); left = Math.max(left, 0); top = Math.max(top, 0)
  for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
    if (getComputedStyle(p).overflow === "visible") continue
    const c = p.getBoundingClientRect()
    left = Math.max(left, c.left); top = Math.max(top, c.top); right = Math.min(right, c.right); bottom = Math.min(bottom, c.bottom)
  }
  return new DOMRect(left, top, Math.max(0, right - left), Math.max(0, bottom - top))
}
const over = (a: DOMRect, b: DOMRect) => a.right > b.left && a.left < b.right && a.bottom > b.top && a.top < b.bottom

export function PreviewPanel({ at, onClose, className }: { at: PreviewAt; onClose: () => void; className?: string }) {
  const area = React.useRef<HTMLDivElement>(null)
  const [error, setError] = React.useState<string | null>(null)
  const [reloads, setReloads] = React.useState(0)
  const ask = bridge()
  React.useEffect(() => setError(null), [at.url])
  React.useEffect(() => {
    const el = area.current
    if (!ask || !el || error) return
    let sent = "", frame = 0, live = true, reload = true // the first ask after opening, or after Reload, loads the page
    const place = () => {
      const r = shown(el)
      // A dialog the panel is drawn in (the cards' drawer at phone width) does not cover it.
      const covered = [...document.querySelectorAll(MODAL)].some((d) => !d.contains(el)) || [...document.querySelectorAll(REACHING)].some((p) => !el.contains(p) && over(p.getBoundingClientRect(), r))
      const visible = r.width > 0 && r.height > 0 && !covered
      const p: Ask = visible ? { visible, url: at.url, x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height), ...(reload && { reload }) } : { visible: false }
      const key = JSON.stringify(p)
      if (key === sent) return // a redraw that moved nothing asks nothing
      sent = reload ? "" : key
      if (visible) reload = false
      ask(p).then((a) => a, () => ({ error: "preview-url-refused" })).then((a) => { if (live && a?.error) setError(a.error) })
    }
    const soon = () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(place) }
    const size = new ResizeObserver(soon), page = new MutationObserver(soon)
    size.observe(el)
    page.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["open", "hidden", "data-state", "style"] })
    window.addEventListener("resize", soon)
    window.addEventListener("scroll", soon, true)
    place()
    return () => {
      live = false; cancelAnimationFrame(frame); size.disconnect(); page.disconnect()
      window.removeEventListener("resize", soon); window.removeEventListener("scroll", soon, true)
      void ask({ visible: false }).catch(() => {})
    }
  }, [ask, at.url, error, reloads])
  // Closing the panel (or leaving the page) ends the view, its storage and its connections.
  React.useEffect(() => () => void bridge()?.({ url: null }).catch(() => {}), [])
  return (
    <Panel
      data-slot="preview-panel"
      title={"Preview · " + at.name}
      onClose={onClose}
      className={className}
      actions={<Button variant="ghost" size="xs" data-slot="preview-reload" onClick={() => { setError(null); setReloads((n) => n + 1) }}>Reload</Button>}
    >
      <code className="truncate px-3 pb-1.5 text-[11.5px] text-muted-foreground" title={at.url}>{at.url}</code>
      <div ref={area} data-slot="preview-area" className="mx-3 mb-3 flex h-[min(56vh,460px)] items-center justify-center rounded-lg border border-border bg-background">
        {(!ask || error) && (
          <p data-slot="preview-note" className="max-w-[240px] px-3 text-center text-[12.5px] text-muted-foreground">
            {!ask ? "The preview opens in the P9 desktop app." : PREVIEW_WHY[error as keyof typeof PREVIEW_WHY] ?? PREVIEW_WHY["daemon-unavailable"]}
          </p>
        )}
      </div>
    </Panel>
  )
}
