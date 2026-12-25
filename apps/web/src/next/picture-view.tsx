// A chat's pictures (or a pull request artifact's, github-artifacts.tsx) full size, centred on the screen. A click or tap on it or beside it (not zoomed), or Esc, closes
// it. The arrow keys, or a swipe anywhere on the screen, go to the chat's next or previous picture; two fingers zoom
// about the point between them, and a zoomed picture pans under one finger instead of switching. Pointer events only, so
// a mouse, a pen and a touch screen all work.
// ponytail: gestures written here on pointer events, no package: none installed does pinch and swipe, and this is one
// picture with zoom, pan and a sideways step. A double tap to zoom or a fling would be the point to take one.
import * as React from "react"

import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog"

// keys: every picture of the chat, in order; each is drawn by srcOf when shown, so one that finishes reading while the
// viewer is open is drawn when reached.
export type PictureAt = { keys: string[]; at: number; open: boolean }
type View = { s: number; x: number; y: number }
type Point = { x: number; y: number }
const FLAT: View = { s: 1, x: 0, y: 0 }
const MAX_ZOOM = 5
// A swipe is a sideways move of this share of the screen's width, more sideways than up or down.
const SWIPE = 0.12
// A move under this many CSS pixels is still a tap (a finger is never quite still).
const STILL = 4
const middle = (p: Point[]) => (p.length > 1 ? { x: (p[0].x + p[1].x) / 2, y: (p[0].y + p[1].y) / 2 } : p[0])
const spread = (p: Point[]) => (p.length > 1 ? Math.hypot(p[0].x - p[1].x, p[0].y - p[1].y) : 0)

// over: opened from another dialog, where the kit draws no backdrop of its own, so the viewer brings the dimming.
export function PictureView({ at, srcOf, onAt, onClose, label = "Sent picture", over = false }: { label?: string; over?: boolean; at: PictureAt | null; srcOf: (key: string) => string; onAt: (n: number) => void; onClose: () => void }) {
  const [view, setView] = React.useState<View>(FLAT)
  // The view as last set, read by a gesture before React has drawn it.
  const viewNow = React.useRef<View>(FLAT)
  const show = (v: View) => { viewNow.current = v; setView(v) }
  const img = React.useRef<HTMLImageElement>(null)
  const fingers = React.useRef(new Map<number, Point>())
  // The gesture under way: where it started, the spread and the picture's middle then, the view then, whether it moved
  // (a moved one is not a tap) and whether it was ever a pinch (a pinch never ends as a swipe).
  const gesture = React.useRef<{ at: Point; spread: number; centre: Point; view: View; hasMoved: boolean; wasPinch: boolean } | null>(null)
  // Set by the pointer's lift: the click that follows closes the viewer only after a tap.
  const isTap = React.useRef(false)
  const n = at?.at ?? 0, count = at?.keys.length ?? 0
  const src = at ? srcOf(at.keys[n] ?? "") : ""
  // Another picture, or opened again: unzoomed, and no gesture left over from one the closing cut off.
  React.useEffect(() => { show(FLAT); fingers.current.clear(); gesture.current = null }, [n, at?.open])
  const go = (step: number) => { if (n + step >= 0 && n + step < count) onAt(n + step) }
  // The arrows step while it is open, wherever the focus is; with a modifier held they stay the browser's.
  const goRef = React.useRef(go)
  goRef.current = go
  React.useEffect(() => {
    if (!at?.open) return
    const key = (e: KeyboardEvent) => {
      if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return
      if (e.key === "ArrowRight" || e.key === "ArrowLeft") { e.preventDefault(); goRef.current(e.key === "ArrowRight" ? 1 : -1) }
    }
    // Caught on the way down: the dialog's own key handling stops arrows before they reach the window.
    window.addEventListener("keydown", key, true)
    return () => window.removeEventListener("keydown", key, true)
  }, [at?.open])
  // A zoomed picture pans no further than its own edge reaching the middle of where it sits unzoomed.
  const fit = (v: View): View => {
    if (v.s <= 1) return FLAT
    const w = ((v.s - 1) * (img.current?.offsetWidth ?? 0)) / 2, h = ((v.s - 1) * (img.current?.offsetHeight ?? 0)) / 2
    return { s: v.s, x: Math.min(w, Math.max(-w, v.x)), y: Math.min(h, Math.max(-h, v.y)) }
  }
  const start = () => {
    const p = [...fingers.current.values()], r = img.current?.getBoundingClientRect()
    const was = gesture.current
    gesture.current = {
      at: middle(p), spread: spread(p), view: viewNow.current,
      centre: r ? { x: r.x + r.width / 2, y: r.y + r.height / 2 } : middle(p),
      hasMoved: was?.hasMoved ?? false, wasPinch: p.length > 1 || !!was?.wasPinch,
    }
  }
  const down = (e: React.PointerEvent) => {
    e.currentTarget.setPointerCapture?.(e.pointerId)
    if (fingers.current.size === 0) gesture.current = null
    fingers.current.set(e.pointerId, { x: e.clientX, y: e.clientY })
    start()
  }
  const move = (e: React.PointerEvent) => {
    const g = gesture.current
    if (!fingers.current.has(e.pointerId) || !g) return
    fingers.current.set(e.pointerId, { x: e.clientX, y: e.clientY })
    const p = [...fingers.current.values()], m = middle(p)
    g.hasMoved ||= Math.hypot(m.x - g.at.x, m.y - g.at.y) > STILL
    if (p.length > 1) {
      // Zoomed about the point the fingers started between, which then follows them.
      const z = Math.min(MAX_ZOOM, Math.max(1, g.view.s * (g.spread ? spread(p) / g.spread : 1))), k = 1 - z / g.view.s
      g.hasMoved = true
      show(fit({ s: z, x: g.view.x + m.x - g.at.x + (g.at.x - g.centre.x) * k, y: g.view.y + m.y - g.at.y + (g.at.y - g.centre.y) * k }))
    } else if (g.view.s > 1) show(fit({ ...g.view, x: g.view.x + m.x - g.at.x, y: g.view.y + m.y - g.at.y }))
  }
  const up = (e: React.PointerEvent) => {
    const last = fingers.current.get(e.pointerId), g = gesture.current
    if (!fingers.current.delete(e.pointerId) || !g) return
    if (fingers.current.size > 0) return start() // one finger of two lifted: the other carries on from here
    // A tap closes when unzoomed; while zoomed a tap is part of looking, and pinching back out or Esc closes.
    isTap.current = !g.hasMoved && !g.wasPinch && g.view.s === 1
    // A one-finger move that was never a pinch, on an unzoomed picture, is a swipe.
    if (last && g.hasMoved && !g.wasPinch && g.view.s === 1) {
      const dx = last.x - g.at.x, dy = last.y - g.at.y
      if (Math.abs(dx) > window.innerWidth * SWIPE && Math.abs(dx) > Math.abs(dy)) go(dx < 0 ? 1 : -1)
    }
  }
  // A touch the system took over (an edge gesture, a palm) is dropped, never taken as a swipe or a tap.
  const cancel = () => { fingers.current.clear(); gesture.current = null; isTap.current = false }
  return (
    <Dialog open={!!at?.open} onOpenChange={(open) => { if (!open) onClose() }}>
      <DialogContent
        data-slot="picture-view"
        showCloseButton={false}
        onPointerDown={down}
        onPointerMove={move}
        onPointerUp={up}
        onPointerCancel={cancel}
        onClick={() => { if (isTap.current) onClose(); isTap.current = false }}
        // Keep the gesture surface screen-sized throughout the fade.
        className={"data-open:zoom-in-100! data-closed:zoom-out-100! inset-0 flex h-svh w-screen max-w-none translate-x-0 translate-y-0 touch-none items-center justify-center overflow-hidden rounded-none p-0 ring-0 select-none sm:max-w-none " + (over ? "bg-black/80" : "bg-transparent")}
      >
        <DialogTitle className="sr-only">{label}{count > 1 ? `, ${n + 1} of ${count}` : ""}</DialogTitle>
        {src ? (
          <img
            key={n}
            ref={img}
            src={src}
            alt={label + ", full size"}
            draggable={false}
            data-zoom={view.s > 1 ? view.s.toFixed(2) : undefined}
            style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.s})` }}
            className="max-h-[92svh] max-w-[96vw] rounded-md object-contain data-zoom:cursor-grab not-data-zoom:cursor-zoom-out"
          />
        ) : (
          at && <span className="rounded-md bg-popover px-3 py-1.5 text-sm text-muted-foreground">Picture still reading, or gone</span>
        )}
      </DialogContent>
    </Dialog>
  )
}
