// Settings on /next: the old screen's six pages and General's plain rows. The saved
// settings come from main (p9:settings); a save sends the whole object back, so the fields this window does not draw
// (the focus modes, the send limits, the New Chat switch) are kept as they are. Pets: pets.tsx, a lazy chunk.
import * as React from "react"
import { lazy } from "./lazy"
import { ChevronDownIcon } from "lucide-react"
import { Button, buttonVariants } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog"
import { DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { Input } from "@/components/ui/input"
import type { SkillsApi } from "./project-skills"
import { say } from "./say"
import { openSetup } from "./setup-open"
import { MAINTENANCE, NIGHTLY_NOTE, opens, updateLine } from "../maintenance.mjs"
import { serviceNote } from "../wiz-err.mjs"
import { DELEGATION, SPRINTS } from "../delegation.mjs"
import { lastModels, lastPickers, pickerKind } from "../model-lists.mjs"
import { runnerChoices, profileModel, PING_NOTE } from "../helpers.mjs"
import { FILE_PROTECTION_RISK } from "../../../../packages/protocol/index.mjs"
import { phoneRequest } from "./phone-chat.mjs"
import { SECURITY, warnsLoose, setWarnsLoose, setStarts, unrestricted, freeLocked, modesKnown, modesNote, changeFree } from "../security.mjs"
import { applyTheme } from "./look"

const ChatFocusPage = lazy(() => import("./settings-chat"))
const PhoneAsks = lazy(() => import("./settings-chat").then((m) => ({ default: m.Asks })))
const PhoneFront = lazy(() => import("./settings-chat").then((m) => ({ default: m.Front })))
const GitPage = lazy(() => import("./settings-git"))
const RemotePage = lazy(() => import("./settings-remote"))
const Skills = lazy(() => import("./project-skills"))
const Profiles = lazy(() => import("./settings-profiles"))
const Pets = lazy(() => import("./pets").then((m) => ({ default: m.PetsGroup })))
const BentoPage = lazy(() => import("./settings-bento"))
const Sessions = lazy(() => import("./session-controls"))
// Mission Control's page is Bento's on /next (Bento replaces Mission): its switch and its files.
export const PAGES = ["General", "Chat Focus", "Dev Focus", "Git", "Bento", "Remote Connect"] as const
// Settings opened at one row (a send limit): its page, then that row focused (a new object for each ask).
export type SettingsAt = { page: (typeof PAGES)[number]; id: string }
type Saved = { zoom: number; name: string } & Record<string, unknown>
const p9 = () => (window as any).p9
// A phone: no preload and a remote page (NextApp's onPhone); a plain browser (the preview) has neither the routes nor p9.
const onPhone = () => !p9() && !!document.querySelector('meta[name="p9-remote"]')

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
// A function patch reads that same last change (Pets changes one focus inside the pet object).
export const save = (patch: Partial<Saved> | ((now: Saved) => Partial<Saved>)) => {
  const mine = ++asks, now = want ?? saved!
  want = { ...now, ...(typeof patch === "function" ? patch(now) : patch) }
  return p9().setSettings(want).then(set, () => say({ kind: "not saved", txt: "P9 did not save that setting; try again in a moment.", level: "warn" }, true))
    .finally(() => { if (mine === asks) want = null })
}
export const zoomNow = () => (want ?? saved!).zoom
export const zoomTo = (z: number) => save({ zoom: Math.round(Math.min(3, Math.max(0.5, z)) * 10) / 10 })
export const cleanName = (v: string) => v.replace(/[\p{Cc}\p{Cf}]/gu, "").trim().slice(0, 40)

export function Row({ title, note, bad, children }: { title: string; note?: string; bad?: boolean; children: React.ReactNode }) {
  return (
    <div className="flex flex-wrap items-center gap-3 py-2">
      <span className="flex min-w-0 flex-1 basis-48 flex-col">
        <span className="text-sm font-medium">{title}</span>
        {note && <span className={bad ? "text-xs text-destructive" : "text-xs text-muted-foreground"} role={bad ? "alert" : undefined}>{note}</span>}
      </span>
      {children}
    </div>
  )
}
// The old Focus modes rows, one on each mode's page. /next has no Mission: Bento stands for both, so it
// shows while either is on (an older file has Mission on and no Bento) and its switch sets both. At least one stays on.
export type Focus = "chat" | "dev" | "bento"
export const focusOn = (s: Saved | null, f: Focus) => {
  const on = s?.focus as Record<string, boolean> | undefined
  return !on || (f === "bento" ? !!(on.bento || on.mission) : on[f] !== false)
}
const FOCUS_ROWS: Record<Focus, [string, string]> = {
  chat: ["Chat Focus", "Chats with your agents. Off: the Chat button leaves the top bar."],
  dev: ["Dev Focus", "The editor, its terminal and the file tree. Off: the Dev button leaves the top bar."],
  bento: ["Bento", "The widget board of your spaces. Off: the Bento button leaves the top bar."],
}
export function FocusBox({ f }: { f: Focus }) {
  const s = React.useSyncExternalStore(settings.subscribe, settings.get)
  if (!s?.focus) return null
  const on = focusOn(s, f), last = on && (["chat", "dev", "bento"] as Focus[]).filter((x) => focusOn(s, x)).length === 1
  return (
    <Box title={FOCUS_ROWS[f][0]} note={last ? "The last one on stays on." : FOCUS_ROWS[f][1]} on={on} busy={last}
      change={(v) => save((now) => ({ focus: { ...(now.focus as object), ...(f === "bento" ? { bento: v, mission: v } : { [f]: v }) } }))} />
  )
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

function General({ follow, runners, close, stop, show, updates }: { follow: (on: boolean) => void; runners: () => Runners; close: () => void; stop?: () => void; show?: boolean; updates?: boolean }) {
  const s = React.useSyncExternalStore(settings.subscribe, settings.get)
  // null: P9 did not answer, so the row is off until Settings opens again (the old screen's rule).
  const [greet, setGreet] = React.useState<boolean | null | undefined>(undefined)
  const [want, setWant] = React.useState<boolean>() // the value being saved, shown until the daemon answers
  const [tab, setTab] = React.useState<{ on: boolean; busy: boolean; failed: boolean }>({ on: true, busy: true, failed: false })
  const [theme, setTheme] = React.useState(() => document.documentElement.dataset.theme ?? "")
  const [themes, setThemes] = React.useState<[string, string][]>()
  React.useEffect(() => { import("./theme-choices").then((m) => setThemes(m.themeChoices)) }, [])
  React.useEffect(() => {
    p9()?.terminal?.("greeting", {}).then((r: any) => setGreet(r?.status === 200 ? r.body.show : null), () => setGreet(null))
    p9()?.usage?.().then((r: any) => setTab({ on: r?.status !== 200 || r.body?.telemetryTab !== false, busy: false, failed: r?.status !== 200 }),
      () => setTab({ on: true, busy: false, failed: true }))
  }, [])
  const greeting = async (show: boolean) => {
    setGreet(undefined); setWant(show)
    const r = await p9().terminal("greeting", { show }).catch(() => null)
    setGreet(r?.status === 200 ? r.body.show : null); setWant(undefined)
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
        {/* A phone has no window bridge to open them: a plain link does. */}
        {p9()?.openDocs ? <Button variant="outline" size="sm" onClick={docs}>P9 docs on GitHub</Button>
          : <a className={buttonVariants({ variant: "outline", size: "sm" })} href="https://github.com/JudgeBreddd/P9/blob/main/docs/guide.md" target="_blank" rel="noreferrer">P9 docs on GitHub</a>}
      </Row>
      {p9()?.chat && (
        <Row title="Setup" note="The setup wizard: the workspace folder, your name and what is still to do.">
          <Button variant="outline" size="sm" onClick={() => { close(); openSetup() }}>Setup</Button>
        </Row>
      )}
      {s && (
        <Row title="Zoom" note="Makes everything in this window bigger or smaller.">
          <Button variant="outline" size="icon-sm" title="Zoom out" onClick={() => zoomTo(zoomNow() - 0.1)}>−</Button>
          <span className="w-12 text-center font-mono text-xs" data-slot="zoom-value">{Math.round(s.zoom * 100)}%</span>
          <Button variant="outline" size="icon-sm" title="Zoom in" onClick={() => zoomTo(zoomNow() + 0.1)}>+</Button>
          <Button variant="ghost" size="sm" onClick={() => zoomTo(1)}>Reset</Button>
        </Row>
      )}
      {themes && <Row title="Theme" note="The colours of P9 on this device. The Dev Focus editor takes them too.">
        <Pick label="Theme" value={theme} choices={themes} off={false} change={(id) => { applyTheme(id); setTheme(id) }} />
      </Row>}
      {s && (
        <Row title="Your name" note={'Items waiting on you put this name after "needs". Empty: no name.'}>
          <Input key={s.name} data-slot="settings-name" aria-label="Your name" className="w-44" maxLength={40} autoComplete="off" spellCheck={false}
            defaultValue={s.name}
            onBlur={(e) => { const name = cleanName(e.target.value); e.target.value = name; if (name !== s.name) save({ name }) }}
            onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur() }} />
        </Row>
      )}
      {p9()?.terminal && (
        <Box title="Show the shell's welcome message in terminals" on={want ?? greet !== false} busy={greet == null}
          note={greet === null ? "P9 did not answer; try again in a moment." : "Off: new terminals skip the greeting and get P9_NO_GREETING=1 for your shell config. Terminals already open keep theirs."}
          change={greeting} />
      )}
      {p9()?.telemetryTab && (
        <Box title="Show Tokens and Cost in Usage" on={tab.on} busy={tab.busy} change={usageTabs}
          note={tab.failed ? "P9 did not answer; try again in a moment." : "Off: Usage shows Limits alone, here and on the phone. P9 still records every turn."} />
      )}
      <Delegation runners={runners} />
      <Sprints />
      {/* Only a window that keeps pets (a phone has none, as on the old phone page). */}
      {s && p9()?.listPets && <React.Suspense fallback={null}><Pets runners={runners} /></React.Suspense>}
      <Security follow={follow} />
      {/* A phone shows General alone, so the Asks and front-chat switches from Chat Focus show here too. */}
      {onPhone() && <React.Suspense fallback={null}><PhoneAsks /><PhoneFront /></React.Suspense>}
      <Privacy />
      <React.Suspense fallback={null}><Sessions stop={stop} show={show} /></React.Suspense>
      <Maintenance show={updates} />
    </div>
  )
}

// The old screen's Delegation group: who may start workers, how many, and each worker's
// provider, model and effort. The daemon keeps it (GET and POST /delegation, a phone's straight to them); each change sends
// the whole setting back and shows what P9 answers. A worker's models and efforts are the ones its agent's chats have reported.
export type Runners = { agents: { id: string; name: string }[]; profiles: { id: string; name: string; models: string[]; baseUrl: string; secret?: "key" | "command" | "none" }[] }
type Worker = { agent: string; model: string; effort: string }
type Deleg = { start: string; max: number; workers: Worker[] }
export function Pick({ label, value, choices, off, change }: { label: string; value: string; choices: [string, string][]; off: boolean; change: (v: string) => void }) {
  // A saved value no longer offered (a model the agent dropped) is still shown, as the old screen does.
  const all = value && !choices.some(([v]) => v === value) ? [...choices, [value, value] as [string, string]] : choices
  return (
    <DropdownMenu>
      <DropdownMenuTrigger render={<Button variant="outline" size="sm" aria-label={label} data-value={value} disabled={off} className="max-w-48 justify-between" />}>
        <span className="truncate">{all.find(([v]) => v === value)?.[1] ?? value}</span>
        <ChevronDownIcon className="size-3.5 shrink-0 text-muted-foreground" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="max-h-72 min-w-36 overflow-y-auto">
        <DropdownMenuRadioGroup value={value} onValueChange={(v) => { if (v !== value) change(v as string) }}>
          {all.map(([v, n]) => <DropdownMenuRadioItem key={v} value={v} closeOnClick>{n}</DropdownMenuRadioItem>)}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
const delegation = (next?: Deleg): Promise<any> => (p9() ? p9().chat("delegation", next ?? {}) : phoneRequest(next ? "POST" : "GET", "/delegation", next))
function Delegation({ runners }: { runners: () => Runners }) {
  const [d, setD] = React.useState<Deleg | null>(null)
  const [note, setNote] = React.useState("")
  const [busy, setBusy] = React.useState(false)
  const here = !!p9()?.chat || onPhone()
  React.useEffect(() => { if (here) delegation().then((r) => { if (r?.status === 200) setD(r.body) }, () => {}) }, [here])
  if (!here) return null
  const { agents, profiles } = runners()
  const nameOf = (a: string) => agents.find((x) => x.id === a)?.name ?? a
  // A worker whose provider just changed starts with no model or effort (a profile: its first model): the old ones were the other agent's.
  const send = async (next: Deleg) => {
    setBusy(true)
    const r = await delegation(next).catch(() => null)
    setBusy(false)
    if (r?.status === 200) { setD(r.body); setNote("") } else setNote(DELEGATION.notSaved)
  }
  // No Workers per chat (the front chat, CAPCOM-PLAN phase 3): the rows set so far and one empty row to set next, up to 20. A row
  // left empty is The parent chat's, as every row past the ones saved, so trailing empty rows are not saved.
  const blank = { agent: "", model: "", effort: "" }
  const setRows = (ws: Worker[]) => { let n = ws.length; while (n && !ws[n - 1].agent) n -= 1; return ws.slice(0, n) }
  const shown = d ? (setRows(d.workers).length < 20 ? [...setRows(d.workers), blank] : setRows(d.workers)) : []
  const change = (patch: Partial<Deleg>) => {
    const next = { ...d!, ...patch }, workers = setRows(next.workers)
    send({ ...next, max: Math.max(1, workers.length), workers })
  }
  const setWorker = (i: number, w: Partial<Worker>) => change({ workers: shown.map((x, k) => (k === i ? { ...x, ...w } : x)) })
  const off = !d || busy
  return (
    <div data-slot="settings-delegation" className="flex flex-col divide-y divide-border">
      <span className="pt-3 pb-1 text-xs font-medium text-muted-foreground" title={DELEGATION.info}>Delegation</span>
      <p className="py-2 text-xs text-muted-foreground">{DELEGATION.what}</p>
      <Row title="Who may start workers" note={DELEGATION.who}>
        <Pick label="Who may start workers" value={d?.start ?? "ask"} choices={DELEGATION.starts as [string, string][]} off={off} change={(start) => change({ start })} />
      </Row>
      <p className="py-2 text-xs text-muted-foreground">{DELEGATION.rows}</p>
      {!d && <p className="py-2 text-xs text-muted-foreground">Reading from P9…</p>}
      {shown.map((w, i) => {
        const { a, models, efforts, empty } = runnerChoices({ profiles, lastModels, lastPickers, pickerKind }, w) as { a: string; models: [string, string][]; efforts: [string, string][]; empty: boolean }
        const label = `Worker ${i + 1}`
        return (
          <Row key={i} title={label} note={empty ? DELEGATION.empty(nameOf(a)) : undefined}>
            <Pick label={label + " agent"} value={w.agent} off={off}
              choices={[["", "The parent chat's"], ...agents.map((x) => [x.id, x.name] as [string, string]), ...profiles.map((p) => ["profile:" + p.id, p.name] as [string, string])]}
              change={(agent) => setWorker(i, { agent, model: profileModel({ profiles }, agent), effort: "" })} />
            {w.agent && <Pick label={label + " model"} value={w.model} choices={models} off={off} change={(model) => setWorker(i, { model })} />}
            {w.agent && <Pick label={label + " effort"} value={w.effort} choices={efforts} off={off} change={(effort) => setWorker(i, { effort })} />}
          </Row>
        )
      })}
      {d && <p className="py-2 text-xs text-muted-foreground">{DELEGATION.roles}</p>}
      {note && <p role="alert" className="py-2 text-xs text-destructive">{note}</p>}
    </div>
  )
}
function Sprints() {
  if (!p9()?.chat) return null
  return (
    <div data-slot="settings-sprints" className="flex flex-col divide-y divide-border">
      <span className="pt-3 pb-1 text-xs font-medium text-muted-foreground" title={SPRINTS.info}>Sprints</span>
      <p className="py-2 text-xs text-muted-foreground">{SPRINTS.intro}</p>
      {SPRINTS.rows.map(([t, n]) => <Row key={t} title={t} note={n}>{null}</Row>)}
    </div>
  )
}

// The old screen's Security settings (security.mjs, shared with the phone): the daemon's agent lock and File protection,
// this device's warnings and link question, and Unrestricted mode for all of them at once.
const START = "p9-mode-default:" // Unrestricted mode sets the mode new chats start in, as the old screen
const OPEN_TOO = " On this computer the chats already open switch too, and back when it is turned off."
// A phone switches the chats open on P9's computer the same way (follow), so it says so in its own words.
const OPEN_TOO_PHONE = " The chats already open switch too, and back when it is turned off."
type OnOff = boolean | null | undefined // undefined: still reading; null: P9 did not answer
type Key = "lock" | "protect"
const answer = (p: Promise<any>) => p.then((r) => (r?.status === 200 ? r.body : { error: r?.body?.error }), () => ({}))
const onOf = (b: any): boolean | null => (typeof b?.on === "boolean" ? b.on : null)
// A phone has no window bridge: the daemon's own routes, as the old phone page's Settings asks them.
const where = (key: Key) => (key === "protect" ? "/file-protection" : "/agent-lock")
const read = (key: Key) => answer(!p9() ? phoneRequest("GET", where(key)) : key === "protect" ? p9().fileProtection() : p9().chat("lock", {}))
const write = (key: Key, want: boolean, rev?: string) => answer(!p9() ? phoneRequest("POST", where(key), { on: want, ...(rev && { rev }) })
  : key === "protect" ? p9().fileProtection(want, ...(rev ? [rev] : [])) : p9().chat("setLock", { on: want, ...(rev && { rev }) }))
function Security({ follow }: { follow: (on: boolean) => void }) {
  const [state, setState] = React.useState<{ lock: OnOff; protect: OnOff }>({ lock: undefined, protect: undefined })
  const [busy, setBusy] = React.useState(false)
  const [, redraw] = React.useReducer((n: number) => n + 1, 0)
  const phone = onPhone(), hasLock = phone || !!p9()?.chat, hasProtect = phone || !!p9()?.fileProtection
  React.useEffect(() => {
    if (hasLock) read("lock").then((b) => setState((s) => ({ ...s, lock: onOf(b) })))
    if (hasProtect) read("protect").then((b) => setState((s) => ({ ...s, protect: onOf(b) })))
  }, [hasLock, hasProtect])
  // One switch: what the daemon answers is shown; a refusal or no answer keeps what was there (the old screen's rule).
  // A phone asks before protection goes off, in the desktop's warning words (on the desktop, main's own warning asks).
  const one = async (key: Key, on: boolean) => {
    if (phone && key === "protect" && !on && !confirm("Turn off file protection?\n\n" + FILE_PROTECTION_RISK)) return redraw()
    setBusy(true)
    const b = await write(key, on)
    setBusy(false)
    setState((s) => ({ ...s, [key]: onOf(b) ?? s[key] }))
  }
  const { lock, protect } = state, known = modesKnown()
  const free = async (on: boolean) => {
    if (on && freeLocked(lock ?? null, protect ?? null)) return redraw()
    // With protection already off, main's own warning never shows, so this asks once itself.
    if (on && (protect === false || phone) && !confirm("Turn on Unrestricted mode?\n\n" + SECURITY.unrestricted[1] + (phone ? OPEN_TOO_PHONE + "\n\n" + FILE_PROTECTION_RISK : OPEN_TOO))) return redraw()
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
          change={free} note={(known ? SECURITY.unrestricted[1] : modesNote()) + (phone ? OPEN_TOO_PHONE : OPEN_TOO)} />
      )}
    </div>
  )
}

// The old screen's Privacy group: the usage ping's switch, only in a build with an address (SECURITY.md § Usage ping).
function Privacy() {
  const [ping, setPing] = React.useState<{ address: boolean; on: boolean } | null>(null)
  React.useEffect(() => { p9()?.ping?.().then(setPing, () => {}) }, [])
  if (!ping?.address) return null
  return (
    <div data-slot="settings-privacy" className="flex flex-col divide-y divide-border">
      <span className="pt-3 pb-1 text-xs font-medium text-muted-foreground">Privacy</span>
      <Box title="Send a usage ping" on={ping.on} busy={false} note={PING_NOTE} change={(on) => p9().ping(on).then(setPing, () => {})} />
    </div>
  )
}

// The Maintenance fixes, for this page's buttons and Ctrl K's rows alike: busy
// marks the page's button while one runs. Restart and Repair say the old screen's notice (serviceNote).
type Busy = (id: string | null) => void
const service = async (repair: boolean, setBusy: Busy) => {
  setBusy(repair ? "mtRepair" : "mtRestart")
  const r = await (repair ? p9().repairService() : p9().restartService()).catch(() => ({ error: (repair ? "repair" : "restart") + "-failed" }))
  setBusy(null)
  const note = serviceNote(r, repair)
  if (note) say(note, true)
}
const rebuild = async (setBusy: Busy) => {
  setBusy("mtRebuild")
  // A phone asks the daemon (POST /rebuild); built, the page loads again with the new build. A window's rebuild reloads it.
  const r = await (p9() ? p9().rebuild() : phoneRequest("POST", "/rebuild", {}).then((x) => x.body)).catch(() => ({ error: "build-failed" }))
  if (r.rebuilt && !p9()) return location.reload()
  setBusy(null)
  if (r.error) say({ kind: "not rebuilt", txt: "Could not rebuild P9 (" + r.error + (r.detail ? ": " + r.detail : "") + ")", level: "bad" }, true)
}
const PHONE_REBUILD = "Source checkouts only: rebuilds P9's pages from its source code (pnpm build), then reloads this page with the new build. Chats keep running; nothing restarts."
export const MAINTAIN: Record<string, (busy?: Busy) => unknown> = {
  mtReload: () => location.reload(), mtRestart: (b = () => {}) => service(false, b), mtRepair: (b = () => {}) => service(true, b), mtRebuild: (b = () => {}) => rebuild(b),
}

// The old screen's Maintenance group (maintenance.mjs): the Updates row, the Nightly switch and the fixes, each where this
// window offers it. Refresh Mission is left out: /next has no Mission.
type Updates = { state: string; nightly?: boolean } & Record<string, unknown>
// show: opened from the sidebar's Updates arrow, so the group scrolls into view.
function Maintenance({ show }: { show?: boolean }) {
  const top = React.useRef<HTMLDivElement>(null)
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
  // A phone: Rebuild + reload when the daemon runs from source (GET /rebuild), as the old phone page offers it.
  const phone = onPhone(), [build, setBuild] = React.useState<{ available?: boolean; running?: boolean } | null>(null)
  React.useEffect(() => { if (phone) void phoneRequest("GET", "/rebuild").then((r) => setBuild(r.status === 200 ? r.body : null)) }, [phone])
  const shown = u ?? (p9()?.openUpdates ? { state: "off" } : null)
  React.useEffect(() => { if (show && shown) top.current?.scrollIntoView({ block: "start" }) }, [show, !!shown])
  const run = Object.fromEntries(Object.entries(MAINTAIN).map(([id, go]) => [id, () => go(setBusy)]))
  return (
    <div ref={top} data-slot="settings-maintenance" className="flex flex-col divide-y divide-border">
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
      {MAINTENANCE.filter((m) => run[m.id] && (phone && m.id === "mtRebuild" ? build?.available : m.when())).map((m) => (
        <Row key={m.id} title={m.label} note={phone && m.id === "mtRebuild" ? PHONE_REBUILD : m.tip}>
          <Button variant="outline" size="sm" disabled={busy === m.id || (phone && build?.running)} onClick={run[m.id]}>{(busy === "mtRebuild" || (phone && build?.running)) && m.id === "mtRebuild" ? "Rebuilding…" : m.label.split(" ")[0]}</Button>
        </Row>
      ))}
      {phone && build?.available === false && <Row title={MAINTENANCE.find((m) => m.id === "mtRebuild")!.label} note={"Rebuild + reload is for a P9 that runs from its source code. This machine runs an installed build."}>{null}</Row>}
    </div>
  )
}

export function SettingsWindow({ open, close, follow, runners, at, reloadProfiles, stop, skills }: { open: boolean; close: () => void; follow: (on: boolean) => void; runners: () => Runners; at?: SettingsAt | null; reloadProfiles: () => unknown; stop?: () => void; skills?: SkillsApi }) {
  const [page, setPage] = React.useState<(typeof PAGES)[number]>("General")
  React.useEffect(() => { if (open && at) setPage(at.page) }, [open, at])
  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) close() }}>
      {open && (
        <DialogContent data-slot="settings-window" className="h-[min(75vh,45rem)] grid-rows-[auto_minmax(0,1fr)] sm:max-w-4xl">
          <DialogTitle>Settings</DialogTitle>
          <div className="flex min-h-0 gap-4">
            {/* No window bridge (a phone): every page but General has nothing to set, so it shows alone. */}
            {p9()?.chat && <nav aria-label="Settings pages" className="flex w-36 shrink-0 flex-col gap-0.5">
              {PAGES.map((n) => (
                <Button key={n} variant={n === page ? "secondary" : "ghost"} size="sm" className="justify-start" aria-pressed={n === page} onClick={() => setPage(n)}>
                  {n}
                </Button>
              ))}
            </nav>}
            <section aria-label={page} className="next-scroll min-w-0 flex-1 overflow-x-hidden overflow-y-auto pr-3 [scrollbar-gutter:stable]">
              {page === "General" ? <General follow={follow} runners={runners} close={close} stop={stop} show={at?.id === "session-controls"} updates={at?.id === "updates"} />
                : page === "Chat Focus" ? <React.Suspense fallback={null}><FocusBox f="chat" /><ChatFocusPage />{!onPhone() && <Profiles profiles={runners().profiles} reload={reloadProfiles} />}{skills && <div className="mt-6"><Skills id={null} api={skills} scope="every chat" /></div>}</React.Suspense>
                : page === "Dev Focus" ? <FocusBox f="dev" />
                : page === "Git" ? <React.Suspense fallback={null}><GitPage runners={runners} /></React.Suspense>
                : page === "Remote Connect" ? <React.Suspense fallback={null}><RemotePage at={at} /></React.Suspense>
                : <React.Suspense fallback={null}><FocusBox f="bento" /><BentoPage /></React.Suspense>}
            </section>
          </div>
        </DialogContent>
      )}
    </Dialog>
  )
}
