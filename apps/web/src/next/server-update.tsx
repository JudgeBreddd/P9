// The server's own update as a phone or browser sees it (GET /update): one read, shared by the drawer's Updates button
// and the Updates popover's P9 row. Read when first watched, when the page is shown again and every 30 minutes; every
// 3 s while an update runs; never on a timer while the page is hidden.
import * as React from "react"
import { Button } from "@/components/ui/button"
import { UpdateIcon, type UpdateArrow } from "@/components/ui/sidebar-nav"
import { phoneRequest } from "./phone-chat.mjs"

export type Offer = { version: string; supported: boolean; latest: string | null; newer: boolean; error?: string; tried?: { phase: string; reason?: string; rolledBack?: boolean }
  job?: { id: string; phase: string; version: string; turns: number; error?: string; why?: string }; result?: { id: string; ok: boolean } }
// The update being followed, kept through the restart, while nothing answers.
type Follow = { id: string; from: string; to: string; phase: string; turns: number }
type State = { o: Offer | null; lost: string | null; follow: Follow | null }

let state: State = { o: null, lost: null, follow: null }
const watchers = new Set<() => void>()
let timer: ReturnType<typeof setTimeout> | undefined
// Answers are taken in the order asked: an older one must not undo a newer one.
let asked = 0, taken = 0

const set = (patch: Partial<State>) => { state = { ...state, ...patch }; watchers.forEach((w) => w()) }
// ponytail: a server that comes back from the restart step with neither a new version nor a result stays followed
// until the page reloads.
function take(o: Offer) {
  let f = state.follow
  const job = o.job && o.job.phase !== "failed" ? o.job : null
  if (f && (o.version !== f.from || o.result?.id === f.id || (!job && (o.job?.id === f.id || f.phase !== "restarting")))) f = null
  if (job) f = { id: job.id, from: o.version, to: job.version, phase: job.phase, turns: job.turns }
  set({ o, lost: null, follow: f })
}
export async function read() {
  const n = ++asked
  const r = await phoneRequest("GET", "/update")
  if (n < taken) return
  taken = n
  if (r.status === 200) take(r.body)
  else set({ lost: r.body?.error ?? "HTTP " + r.status })
  clearTimeout(timer)
  if (watchers.size && !document.hidden) timer = setTimeout(read, state.follow ? 3000 : 30 * 60_000)
}
// An update this page just started.
export function started(follow: Follow) { taken = ++asked; set({ follow }) }

const shown = () => { if (document.hidden) clearTimeout(timer); else void read() }
function watch(w: () => void) {
  watchers.add(w)
  if (watchers.size === 1) { document.addEventListener("visibilitychange", shown); shown() }
  return () => {
    watchers.delete(w)
    if (!watchers.size) { document.removeEventListener("visibilitychange", shown); clearTimeout(timer) }
  }
}
export const useServerUpdate = () => React.useSyncExternalStore(watch, () => state)

// The arrow fills by the update's step, not by a percent: the release archive names no size.
const STEPS: Record<string, [number, (f: Follow) => string]> = {
  downloading: [25, (f) => `Downloading P9 ${f.to}`],
  building: [50, (f) => `Building P9 ${f.to}`],
  "waiting-turns": [75, (f) => `Waiting for ${f.turns || ""}${f.turns ? " " : ""}chat${f.turns === 1 ? "" : "s"} to finish`],
  restarting: [100, (f) => `Restarting on P9 ${f.to}`],
}
function arrow({ o, lost, follow }: State): UpdateArrow | null {
  if (follow) {
    const [percent, label] = STEPS[follow.phase] ?? STEPS.downloading
    return { tone: "downloading", percent, label: label(follow) }
  }
  const ready = !lost && o?.newer && o.supported && !o.tried && !(o.job?.phase === "failed" && o.job.version === o.latest)
  return ready ? { tone: "ready", label: `P9 ${o.latest} is out. Tap to update` } : null
}
// The phone drawer's Updates button. It is its own chunk and only mounts with the drawer, so GitHub is asked while the
// drawer is open and not before. The server's update wins over `fallback`, a too-old agent program.
export function UpdatesButton({ fallback, ...props }: { fallback?: UpdateArrow | null } & React.ComponentProps<typeof Button>) {
  const update = arrow(useServerUpdate()) ?? fallback
  return (
    <Button variant="ghost" size="sm" data-slot="sidebar-footer-updates" data-update={update?.tone} aria-label={update?.label} className="text-muted-foreground" {...props}>
      <UpdateIcon update={update} />Updates
    </Button>
  )
}
