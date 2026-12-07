// Settings on /next: the old screen's six pages (settings-view.mjs settingsPages) and General's plain rows. The saved
// settings come from main (p9:settings); a save sends the whole object back, so the fields this window does not draw
// (the focus modes, pets, the send limits, the New Chat switch) are kept as they are.
import * as React from "react"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { say } from "./say"
import { MAINTENANCE, NIGHTLY_NOTE, opens, updateLine } from "../maintenance.mjs"
import { serviceNote } from "../wiz-err.mjs"
import { SECURITY, warnsLoose, setWarnsLoose, setStarts, unrestricted, freeLocked, modesKnown, modesNote, changeFree } from "../security.mjs"

const PAGES = ["General", "Chat Focus", "Dev Focus", "Git", "Mission Control", "Remote Connect"] as const
type Saved = { zoom: number; name: string } & Record<string, unknown>
const p9 = () => (window as any).p9

let saved: Saved | null = null
const listeners = new Set<() => void>()
const set = (s: Saved) => { saved = s; listeners.forEach((fn) => fn()) }
let loading = false
// One read for the window's life: only this window and the old screen change these, and the old screen is not open.
export const settings = {
  get: () => saved,
  subscribe: (fn: () => void) => {
    if (!loading && p9()?.getSettings) { loading = true; p9().getSettings().then(set, () => { loading = false }) }
    listeners.add(fn)
    return () => void listeners.delete(fn)
  },
}
// Every save builds on the last change asked for, not the last one saved: a second change before the first is back
// (a zoom step, the name saved on blur and then a zoom click) would otherwise send the first one's old value and undo it.
// The newest ask, once answered, clears it.
let want: Saved | null = null, asks = 0
const save = (patch: Partial<Saved>) => {
  const mine = ++asks
  want = { ...(want ?? saved!), ...patch }
  return p9().setSettings(want).then(set, () => say({ kind: "not saved", txt: "P9 did not save that setting; try again in a moment.", level: "warn" }, true))
    .finally(() => { if (mine === asks) want = null })
}
const zoomNow = () => (want ?? saved!).zoom
const zoomTo = (z: number) => save({ zoom: Math.round(Math.min(3, Math.max(0.5, z)) * 10) / 10 })
export const cleanName = (v: string) => v.replace(/[\p{Cc}\p{Cf}]/gu, "").trim().slice(0, 40)

function Row({ title, note, children }: { title: string; note?: string; children: React.ReactNode }) {
  return (
    <div className="flex items-center gap-3 py-2">
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="text-sm font-medium">{title}</span>
        {note && <span className="text-xs text-muted-foreground">{note}</span>}
      </span>
      {children}
    </div>
  )
}
function Box({ title, note, on, busy, change }: { title: string; note: string; on: boolean; busy: boolean; change: (v: boolean) => void }) {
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

function General({ back, follow }: { back: React.ReactNode; follow: (on: boolean) => void }) {
  const s = React.useSyncExternalStore(settings.subscribe, settings.get)
  // null: P9 did not answer, so the row is off until Settings opens again (the old screen's rule).
  const [greet, setGreet] = React.useState<boolean | null | undefined>(undefined)
  const [tab, setTab] = React.useState<{ on: boolean; busy: boolean; failed: boolean }>({ on: true, busy: true, failed: false })
  React.useEffect(() => {
    p9()?.terminal?.("greeting", {}).then((r: any) => setGreet(r?.status === 200 ? r.body.show : null), () => setGreet(null))
    p9()?.usage?.().then((r: any) => setTab({ on: r?.status !== 200 || r.body?.telemetryTab !== false, busy: false, failed: r?.status !== 200 }),
      () => setTab({ on: true, busy: false, failed: true }))
  }, [])
  const greeting = async (show: boolean) => {
    setGreet(undefined)
    const r = await p9().terminal("greeting", { show }).catch(() => null)
    setGreet(r?.status === 200 ? r.body.show : null)
  }
  // One change at a time: the box is off until the daemon answers, so two quick changes cannot land out of order.
  const usageTabs = async (show: boolean) => {
    setTab({ on: show, busy: true, failed: false })
    const r = await p9().telemetryTab(show).catch(() => null)
    setTab((t) => (r?.status === 200 ? { on: r.body.show, busy: false, failed: false } : { on: !t.on, busy: false, failed: true }))
  }
  const docs = () => Promise.resolve().then(() => p9().openDocs())
    .catch(() => say({ kind: "not opened", txt: "The docs did not open.", level: "warn" }, true))
  return (
    <div className="flex flex-col divide-y divide-border">
      <Row title="P9 docs" note="The P9 guide, on GitHub.">
        <Button variant="outline" size="sm" onClick={docs}>P9 docs on GitHub</Button>
      </Row>
      {s && (
        <Row title="Zoom" note="Makes everything in this window bigger or smaller.">
          <Button variant="outline" size="icon-sm" title="Zoom out" onClick={() => zoomTo(zoomNow() - 0.1)}>−</Button>
          <span className="w-12 text-center font-mono text-xs" data-slot="zoom-value">{Math.round(s.zoom * 100)}%</span>
          <Button variant="outline" size="icon-sm" title="Zoom in" onClick={() => zoomTo(zoomNow() + 0.1)}>+</Button>
          <Button variant="ghost" size="sm" onClick={() => zoomTo(1)}>Reset</Button>
        </Row>
      )}
      {s && (
        <Row title="Your name" note={'Items waiting on you put this name after "needs". Empty: no name.'}>
          <Input key={s.name} data-slot="settings-name" aria-label="Your name" className="w-44" maxLength={40} autoComplete="off" spellCheck={false}
            defaultValue={s.name}
            onBlur={(e) => { const name = cleanName(e.target.value); e.target.value = name; if (name !== s.name) save({ name }) }}
            onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur() }} />
        </Row>
      )}
      {p9()?.terminal && (
        <Box title="Show the shell's welcome message in terminals" on={greet !== false} busy={greet == null}
          note={greet === null ? "P9 did not answer; try again in a moment." : "Off: new terminals skip the greeting and get P9_NO_GREETING=1 for your shell config. Terminals already open keep theirs."}
          change={greeting} />
      )}
      {p9()?.telemetryTab && (
        <Box title="Show Tokens and Cost in Usage" on={tab.on} busy={tab.busy} change={usageTabs}
          note={tab.failed ? "P9 did not answer; try again in a moment." : "Off: Usage shows Limits alone, here and on the phone. P9 still records every turn."} />
      )}
      <Security follow={follow} />
      <Maintenance />
      {back}
    </div>
  )
}

// The old screen's Security settings (security.mjs, shared with the phone): the daemon's agent lock and File protection,
// this device's warnings and link question, and Unrestricted mode for all of them at once.
const START = "p9-mode-default:" // Unrestricted mode sets the mode new chats start in, as the old screen
const OPEN_TOO = " On this computer the chats already open switch too, and back when it is turned off."
type OnOff = boolean | null | undefined // undefined: still reading; null: P9 did not answer
type Key = "lock" | "protect"
const answer = (p: Promise<any>) => p.then((r) => (r?.status === 200 ? r.body : { error: r?.body?.error }), () => ({}))
const onOf = (b: any): boolean | null => (typeof b?.on === "boolean" ? b.on : null)
const read = (key: Key) => answer(key === "protect" ? p9().fileProtection() : p9().chat("lock", {}))
const write = (key: Key, want: boolean, rev?: string) =>
  answer(key === "protect" ? p9().fileProtection(want, ...(rev ? [rev] : [])) : p9().chat("setLock", { on: want, ...(rev && { rev }) }))
function Security({ follow }: { follow: (on: boolean) => void }) {
  const [state, setState] = React.useState<{ lock: OnOff; protect: OnOff }>({ lock: undefined, protect: undefined })
  const [busy, setBusy] = React.useState(false)
  const [, redraw] = React.useReducer((n: number) => n + 1, 0)
  const hasLock = !!p9()?.chat, hasProtect = !!p9()?.fileProtection
  React.useEffect(() => {
    if (hasLock) read("lock").then((b) => setState((s) => ({ ...s, lock: onOf(b) })))
    if (hasProtect) read("protect").then((b) => setState((s) => ({ ...s, protect: onOf(b) })))
  }, [hasLock, hasProtect])
  // One switch: what the daemon answers is shown; a refusal or no answer keeps what was there (the old screen's rule).
  const one = async (key: Key, on: boolean) => {
    setBusy(true)
    const b = await write(key, on)
    setBusy(false)
    setState((s) => ({ ...s, [key]: onOf(b) ?? s[key] }))
  }
  const { lock, protect } = state, known = modesKnown()
  const free = async (on: boolean) => {
    if (on && freeLocked(lock ?? null, protect ?? null)) return redraw()
    // With protection already off, main's own warning never shows, so this asks once itself.
    if (on && protect === false && !confirm("Turn on Unrestricted mode?\n\n" + SECURITY.unrestricted[1] + OPEN_TOO)) return redraw()
    setBusy(true)
    const r = await changeFree(on, { lock, protect }, write, read)
    setState({ lock: r.state.lock, protect: r.state.protect })
    setBusy(false)
    if (r.note) say({ kind: "security", txt: "Unrestricted mode: " + r.note, level: "bad" }, true)
    if (!r.ok) return
    setWarnsLoose(!on); setStarts(on, START); follow(on)
    if (!on) localStorage.removeItem("p9-link-ok") // off asks before agent links again
    redraw()
  }
  return (
    <div data-slot="settings-security" className="flex flex-col divide-y divide-border">
      <span className="pt-3 pb-1 text-xs font-medium text-muted-foreground">Security settings</span>
      {hasLock && (
        <Box title={SECURITY.lock[0]} on={lock === true} busy={busy || lock == null} change={(v) => one("lock", v)}
          note={lock === null ? SECURITY.unknown : SECURITY.lock[1]} />
      )}
      {hasProtect && (
        <Box title={SECURITY.protect[0]} on={protect !== false} busy={busy || protect == null} change={(v) => one("protect", v)}
          note={protect === null ? SECURITY.unknown : protect === false ? SECURITY.protectOff : SECURITY.protect[1]} />
      )}
      <Box title={SECURITY.warn[0]} on={warnsLoose()} busy={busy || !known} change={(v) => { setWarnsLoose(v); redraw() }}
        note={known ? SECURITY.warn[1] : modesNote()} />
      {p9()?.openLink && (
        <Box title={SECURITY.links[0]} on={!localStorage.getItem("p9-link-ok")} busy={busy} note={SECURITY.links[1]}
          change={(v) => { if (v) localStorage.removeItem("p9-link-ok"); else localStorage.setItem("p9-link-ok", "1"); redraw() }} />
      )}
      {hasLock && hasProtect && (
        <Box title={SECURITY.unrestricted[0]} on={unrestricted(lock ?? null, protect ?? null, START)} busy={busy || freeLocked(lock ?? null, protect ?? null)}
          change={free} note={(known ? SECURITY.unrestricted[1] : modesNote()) + OPEN_TOO} />
      )}
    </div>
  )
}

// The old screen's Maintenance group (maintenance.mjs): the Updates row, the Nightly switch and the fixes, each where this
// window offers it. Refresh Mission is left out: /next has no Mission.
type Updates = { state: string; nightly?: boolean } & Record<string, unknown>
function Maintenance() {
  const [u, setU] = React.useState<Updates | null>(null)
  const [busy, setBusy] = React.useState<string | null>(null)
  const ask = React.useCallback((a?: object) => p9().updates(...(a ? [a] : [])).then(setU, () => {}), [])
  React.useEffect(() => { if (p9()?.updates) ask() }, [ask])
  // A check or download in progress: its next state, while the window is open.
  React.useEffect(() => {
    if (!u || !["checking", "downloading"].includes(u.state)) return
    const t = setTimeout(() => ask(), 2000)
    return () => clearTimeout(t)
  }, [u, ask])
  const shown = u ?? (p9()?.openUpdates ? { state: "off" } : null)
  // Restart and Repair: the old screen's notice (serviceNote).
  const service = async (repair: boolean) => {
    setBusy(repair ? "mtRepair" : "mtRestart")
    const r = await (repair ? p9().repairService() : p9().restartService()).catch(() => ({ error: (repair ? "repair" : "restart") + "-failed" }))
    setBusy(null)
    const note = serviceNote(r, repair)
    if (note) say(note, true)
  }
  const rebuild = async () => {
    setBusy("mtRebuild")
    const r = await p9().rebuild().catch(() => ({ error: "build-failed" })) // done: the window reloads
    setBusy(null)
    if (r.error) say({ kind: "not rebuilt", txt: "Could not rebuild P9 (" + r.error + (r.detail ? ": " + r.detail : "") + ")", level: "bad" }, true)
  }
  const run: Record<string, () => void> = { mtReload: () => location.reload(), mtRestart: () => service(false), mtRepair: () => service(true), mtRebuild: rebuild }
  return (
    <div data-slot="settings-maintenance" className="flex flex-col divide-y divide-border">
      <span className="pt-3 pb-1 text-xs font-medium text-muted-foreground">Maintenance</span>
      {shown && (
        <Row title="Updates" note={updateLine(shown)}>
          {shown.state === "ready" ? <Button size="sm" onClick={() => ask({ install: true })}>Restart to update</Button>
            : opens(shown) ? <Button variant="outline" size="sm" onClick={() => p9().openUpdates()}>Check now</Button>
            : <Button variant="outline" size="sm" disabled={["off", "checking", "downloading"].includes(shown.state)} onClick={() => ask({ check: true })}>Check now</Button>}
        </Row>
      )}
      {shown && shown.state !== "off" && (
        <Box title="Nightly builds" on={!!shown.nightly} busy={false} change={(nightly) => ask({ nightly })}
          note={NIGHTLY_NOTE} />
      )}
      {MAINTENANCE.filter((m) => run[m.id] && m.when()).map((m) => (
        <Row key={m.id} title={m.label} note={m.tip}>
          <Button variant="outline" size="sm" disabled={busy === m.id} onClick={run[m.id]}>{busy === "mtRebuild" && m.id === "mtRebuild" ? "Rebuilding…" : m.label.split(" ")[0]}</Button>
        </Row>
      ))}
    </div>
  )
}

export function SettingsWindow({ open, close, back, follow }: { open: boolean; close: () => void; back: React.ReactNode; follow: (on: boolean) => void }) {
  const [page, setPage] = React.useState<(typeof PAGES)[number]>("General")
  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) close() }}>
      {open && (
        <DialogContent data-slot="settings-window" className="sm:max-w-2xl">
          <DialogTitle>Settings</DialogTitle>
          <div className="flex min-h-0 gap-4">
            <nav aria-label="Settings pages" className="flex w-36 shrink-0 flex-col gap-0.5">
              {PAGES.map((n) => (
                <Button key={n} variant={n === page ? "secondary" : "ghost"} size="sm" className="justify-start" aria-pressed={n === page} onClick={() => setPage(n)}>
                  {n}
                </Button>
              ))}
            </nav>
            <section aria-label={page} className="max-h-[60vh] min-w-0 flex-1 overflow-y-auto">
              {page === "General" ? <General back={back} follow={follow} /> : <p className="py-2 text-xs text-muted-foreground">Nothing to set here in this window.</p>}
            </section>
          </div>
        </DialogContent>
      )}
    </Dialog>
  )
}
