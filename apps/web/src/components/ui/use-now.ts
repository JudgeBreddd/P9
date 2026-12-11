import * as React from "react"

// One 1 s clock for every figure that counts on screen (a turn's time, the cache clock): one interval however many
// subscribe, stopped when none does, and quiet while the window is hidden (the next tick after it shows catches up).
const subs = new Set<() => void>()
let tick = 0
function subscribe(fn: () => void) {
  subs.add(fn)
  if (!tick) tick = window.setInterval(() => { if (!document.hidden) subs.forEach((f) => f()) }, 1000)
  return () => { subs.delete(fn); if (!subs.size) { window.clearInterval(tick); tick = 0 } }
}

/** The time now, kept current each second while on is true. */
function useNow(on = true): number {
  const [now, setNow] = React.useState(() => Date.now())
  // Switched on: start from now, not the time it mounted or was last on, or a clock counting from a later time reads past its end.
  React.useEffect(() => { if (!on) return; setNow(Date.now()); return subscribe(() => setNow(Date.now())) }, [on])
  return now
}

/** 8 → "8s", 75 → "1m 15s", 3700 → "1h 1m". turn-status.tsx's own words; that piece stays as its registry ships it. */
function formatDuration(seconds: number): string {
  if (seconds < 60) return `${seconds}s`
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ${seconds % 60}s`
  return `${Math.floor(seconds / 3600)}h ${Math.floor((seconds % 3600) / 60)}m`
}

/** Whole seconds since a moment, counted for as long as the caller is mounted (turn-status.tsx's, on the shared clock). */
function useElapsed(since: number | undefined): number {
  const now = useNow(since !== undefined)
  return since === undefined ? 0 : Math.max(0, Math.floor((now - since) / 1000))
}

export { useNow, useElapsed, formatDuration }
