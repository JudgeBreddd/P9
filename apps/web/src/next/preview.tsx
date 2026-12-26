// A macro's preview address, as a tab of the side panel or, without room for that, as a card: shown by the desktop's own view
// laid over the area (apps/desktop/preview-ipc.mjs, p9:preview). Like the old panel's, the view draws above the
// page, so it steps aside while a dialog is open or a menu, popover or toast reaches over it. Loaded on first open.
import * as React from "react"

import { Button } from "@/components/ui/button"
import { Panel } from "@/components/ui/panel"
import { PREVIEW_WHY } from "../macro-rules.mjs"
import { reachedOver, shown, underDialog } from "./over-view"

export type PreviewAt = { url: string; name: string }
type Ask = { url: string | null } | { visible: boolean; url?: string; x?: number; y?: number; width?: number; height?: number; reload?: boolean }
const bridge = () => (window as unknown as { p9?: { preview?: (p: Ask) => Promise<{ error?: string } | undefined> } }).p9?.preview

function usePreview(at: { url: string }) {
  const area = React.useRef<HTMLDivElement>(null)
  const [error, setError] = React.useState<string | null>(null)
  const [reloads, setReloads] = React.useState(0)
  const ask = bridge()
  React.useEffect(() => {
    const el = area.current
    if (!ask || !el || error) return
    let sent = "", frame = 0, live = true, reload = true // the first ask after opening, or after Reload, loads the page
    const place = () => {
      const r = shown(el)
      // A dialog the panel is drawn in (the cards' drawer at phone width) does not cover it.
      // While the side panel is dragged wider or narrower it steps aside too, or it would take the pointer.
      const covered = underDialog(el) || reachedOver(el, r) || !!document.querySelector("[data-separator=active]")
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
    page.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["open", "hidden", "data-state", "data-separator"] })
    window.addEventListener("resize", soon)
    window.addEventListener("scroll", soon, true)
    // A popup or notice reaches its place as its entry animation ends, after the last change to the page.
    window.addEventListener("transitionend", soon, true)
    window.addEventListener("animationend", soon, true)
    place()
    return () => {
      live = false; cancelAnimationFrame(frame); size.disconnect(); page.disconnect()
      window.removeEventListener("resize", soon); window.removeEventListener("scroll", soon, true)
      window.removeEventListener("transitionend", soon, true); window.removeEventListener("animationend", soon, true)
      void ask({ visible: false }).catch(() => {})
    }
  }, [ask, at.url, error, reloads])
  // Closing the panel (or leaving the page) ends the view, its storage and its connections.
  React.useEffect(() => () => void bridge()?.({ url: null }).catch(() => {}), [])
  const note = (!ask || error) && (
    <p data-slot="preview-note" className="max-w-60 px-3 text-center text-xs text-muted-foreground">
      {!ask ? "The preview opens in the P9 desktop app." : PREVIEW_WHY[error as keyof typeof PREVIEW_WHY] ?? PREVIEW_WHY["daemon-unavailable"]}
    </p>
  )
  return { area, note, again: () => { setError(null); setReloads((n) => n + 1) } }
}

/** The page at full height, in the side panel. browse: opens it in the browser; left out where the address is another machine's. */
export function PreviewTab({ url, browse }: { url: string; browse?: () => void }) {
  const { area, note, again } = usePreview({ url })
  return (
    <div data-slot="preview-tab" className="flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 items-center gap-1 px-3 py-1.5">
        <code className="min-w-0 flex-1 truncate text-xs text-muted-foreground" title={url}>{url}</code>
        {bridge() && <Button variant="ghost" size="xs" data-slot="preview-reload" onClick={again}>Reload</Button>}
        {browse && <Button variant="ghost" size="xs" onClick={browse}>Open in browser</Button>}
      </div>
      <div ref={area} data-slot="preview-area" className="mx-3 mb-3 flex min-h-0 flex-1 items-center justify-center rounded-lg border border-border bg-background">{note}</div>
    </div>
  )
}

export function PreviewPanel({ at, onClose, className }: { at: PreviewAt; onClose: () => void; className?: string }) {
  const { area, note, again } = usePreview(at)
  return (
    <Panel
      data-slot="preview-panel"
      title={"Preview · " + at.name}
      onClose={onClose}
      className={className}
      actions={<Button variant="ghost" size="xs" data-slot="preview-reload" onClick={again}>Reload</Button>}
    >
      <code className="truncate px-3 pb-1.5 text-xs text-muted-foreground" title={at.url}>{at.url}</code>
      <div ref={area} data-slot="preview-area" className="mx-3 mb-3 flex h-[min(56vh,460px)] items-center justify-center rounded-lg border border-border bg-background">
        {note}
      </div>
    </Panel>
  )
}
