// Non-UI settings state and helpers loaded at startup; the full Settings dialog lives in settings.tsx and loads on first open.
import { Checkbox } from "@/components/ui/checkbox"
import { say } from "./say"

export const PAGES = ["General", "Chat Focus", "Skills", "Dev Focus", "Git", "Bento", "Alerts", "Remote Connect"] as const
export type SettingsAt = { page: (typeof PAGES)[number]; id: string }
export type Saved = { zoom: number; name: string } & Record<string, unknown>
export type Focus = "chat" | "dev" | "bento"
export type Runners = { agents: { id: string; name: string }[]; profiles: { id: string; name: string; models: string[]; baseUrl: string; secret?: "key" | "command" | "none" }[] }

const p9 = () => (window as any).p9
// Every iOS browser is WebKit; an iPad asking for the desktop site says Macintosh, with touch.
export const onIOS = () => /iP(hone|ad|od)/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1)
export const onPhone = () => !p9() && !!document.querySelector('meta[name="p9-remote"]')

let saved: Saved | null = null
const listeners = new Set<() => void>()
const set = (s: Saved) => { saved = s; listeners.forEach((fn) => fn()) }
let loading = false
export const settings = {
  get: () => saved,
  subscribe: (fn: () => void) => {
    if (!loading && p9()?.getSettings) { loading = true; p9().getSettings().then(set, () => { loading = false }) }
    listeners.add(fn)
    return () => void listeners.delete(fn)
  },
}

let want: Saved | null = null, asks = 0
export const save = (patch: Partial<Saved> | ((now: Saved) => Partial<Saved>)) => {
  const mine = ++asks, now = want ?? saved!
  want = { ...now, ...(typeof patch === "function" ? patch(now) : patch) }
  return p9().setSettings(want).then(set, () => say({ kind: "not saved", txt: "P9 did not save that setting; try again in a moment.", level: "warn" }, true))
    .finally(() => { if (mine === asks) want = null })
}
export const zoomNow = () => (want ?? saved!).zoom
export const zoomTo = (z: number) => save({ zoom: Math.round(Math.min(3, Math.max(0.5, z)) * 10) / 10 })
export const cleanName = (v: string) => v.replace(/[\p{Cc}\p{Cf}]/gu, "").trim().slice(0, 40)

export const focusOn = (s: Saved | null, f: Focus) => {
  const on = s?.focus as Record<string, boolean> | undefined
  return !on || (f === "bento" ? !!(on.bento || on.mission) : on[f] !== false)
}

export function Box({ title, note, on, busy, change }: { title: string; note: string; on: boolean; busy: boolean; change: (v: boolean) => void }) {
  return (
    <label className="flex items-center gap-3 py-2">
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="text-sm font-medium">{title}</span>
        <span className="text-xs text-muted-foreground">{note}</span>
      </span>
      <Checkbox aria-label={title} checked={on} disabled={busy} onCheckedChange={(v) => change(!!v)} />
    </label>
  )
}
