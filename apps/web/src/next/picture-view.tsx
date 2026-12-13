// A chat's pictures full size, centred on the screen. A click or tap on it (not zoomed), a click beside it, or Esc closes
// it. The arrow keys, or a swipe, go to the chat's next or previous picture; two fingers zoom, and a zoomed picture pans
// under one finger instead of switching. Pointer events only, so a mouse, a pen and a touch screen all work.
import * as React from "react"

import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog"

export type PictureAt = { list: string[]; at: number; open: boolean }
type View = { s: number; x: number; y: number }
const FLAT: View = { s: 1, x: 0, y: 0 }
const MAX_ZOOM = 5
// A swipe is a sideways move of this share of the screen's width, more sideways than up or down.
const SWIPE = 0.12

export function PictureView({ at, onAt, onClose }: { at: PictureAt | null; onAt: (n: number) => void; onClose: () => void }) {
  const [view, setView] = React.useState<View>(FLAT)
  const pts = React.useRef(new Map<number, { x: number; y: number }>())
  // The gesture under way: where it started, the view then, and whether it moved (a moved one is not a tap).
  const g = React.useRef<{ x: number; y: number; d: number; v: View; moved: boolean; two: boolean } | null>(null)
  const n = at?.at ?? 0, count = at?.list.length ?? 0
  // Another picture, or opened again: unzoomed, and no gesture left over from one the closing cut off.
  React.useEffect(() => { setView(FLAT); pts.current.clear(); g.current = null }, [n, at?.open])
  const go = (step: number) => { if (n + step >= 0 && n + step < count) onAt(n + step) }
  // The arrows step while it is open, wherever the focus is.
  const goRef = React.useRef(go)
  goRef.current = go
  React.useEffect(() => {
    if (!at?.open) return
    const key = (e: KeyboardEvent) => {
      if (e.key === "ArrowRight" || e.key === "ArrowLeft") { e.preventDefault(); goRef.current(e.key === "ArrowRight" ? 1 : -1) }
    }
    // Caught on the way down: the dialog's own key handling stops arrows before they reach the window.
    window.addEventListener("keydown", key, true)
    return () => window.removeEventListener("keydown", key, true)
  }, [at?.open])
  const start = () => {
    const p = [...pts.current.values()]
    const mid = p.length > 1 ? { x: (p[0].x + p[1].x) / 2, y: (p[0].y + p[1].y) / 2 } : p[0]
    g.current = { ...mid, d: p.length > 1 ? Math.hypot(p[0].x - p[1].x, p[0].y - p[1].y) : 0, v: view, moved: g.current?.moved ?? false, two: p.length > 1 || !!g.current?.two }
  }
  const down = (e: React.PointerEvent) => {
    e.currentTarget.setPointerCapture?.(e.pointerId)
    if (pts.current.size === 0) g.current = null
    pts.current.set(e.pointerId, { x: e.clientX, y: e.clientY })
    start()
  }
  const move = (e: React.PointerEvent) => {
    if (!pts.current.has(e.pointerId) || !g.current) return
    pts.current.set(e.pointerId, { x: e.clientX, y: e.clientY })
    const p = [...pts.current.values()], s = g.current
    if (p.length > 1) {
      const mid = { x: (p[0].x + p[1].x) / 2, y: (p[0].y + p[1].y) / 2 }, d = Math.hypot(p[0].x - p[1].x, p[0].y - p[1].y)
      const z = Math.min(MAX_ZOOM, Math.max(1, s.v.s * (s.d ? d / s.d : 1)))
      s.moved = true
      setView(z === 1 ? FLAT : { s: z, x: s.v.x + mid.x - s.x, y: s.v.y + mid.y - s.y })
    } else if (s.v.s > 1) {
      s.moved ||= Math.hypot(p[0].x - s.x, p[0].y - s.y) > 4
      setView({ ...s.v, x: s.v.x + p[0].x - s.x, y: s.v.y + p[0].y - s.y })
    } else s.moved ||= Math.hypot(p[0].x - s.x, p[0].y - s.y) > 4
  }
  const up = (e: React.PointerEvent) => {
    const last = pts.current.get(e.pointerId)
    if (!pts.current.delete(e.pointerId) || !g.current) return
    if (pts.current.size > 0) return start() // one finger of two lifted: the other carries on from here
    const s = g.current
    // A one-finger move on an unzoomed picture that was never a pinch is a swipe.
    if (last && !s.two && s.v.s === 1) {
      const dx = last.x - s.x, dy = last.y - s.y
      if (Math.abs(dx) > window.innerWidth * SWIPE && Math.abs(dx) > Math.abs(dy)) go(dx < 0 ? 1 : -1)
    }
  }
  return (
    <Dialog open={!!at?.open} onOpenChange={(open) => { if (!open) onClose() }}>
      <DialogContent
        data-slot="picture-view"
        showCloseButton={false}
        onClick={onClose}
        className="inset-0 flex h-svh w-screen max-w-none translate-x-0 translate-y-0 items-center justify-center overflow-hidden rounded-none bg-transparent p-0 ring-0 sm:max-w-none"
      >
        <DialogTitle className="sr-only">Sent picture{count > 1 ? `, ${n + 1} of ${count}` : ""}</DialogTitle>
        {at && (
          <img
            key={n}
            src={at.list[n]}
            alt="Sent picture, full size"
            draggable={false}
            data-zoom={view.s > 1 ? view.s.toFixed(2) : undefined}
            onPointerDown={down}
            onPointerMove={move}
            onPointerUp={up}
            onPointerCancel={up}
            onClick={(e) => { if (g.current?.moved || view.s > 1) e.stopPropagation() }}
            style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.s})` }}
            className="max-h-[92svh] max-w-[96vw] touch-none select-none rounded-md object-contain data-zoom:cursor-grab not-data-zoom:cursor-zoom-out"
          />
        )}
      </DialogContent>
    </Dialog>
  )
}
