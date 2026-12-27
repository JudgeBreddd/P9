// Settings on /next: the old screen's six pages and General's plain rows. The saved
// settings come from main (p9:settings); a save sends the whole object back, so the fields this window does not draw
// (the focus modes, the send limits, the New Chat switch) are kept as they are. Pets: pets.tsx, a lazy chunk.
import * as React from "react"
import { lazy } from "./lazy"
import { ChevronDownIcon, CircleCheckIcon } from "lucide-react"
import { Button, buttonVariants } from "@/components/ui/button"
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog"
import { DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { Input } from "@/components/ui/input"
import type { SkillsApi } from "./project-skills"
import { say } from "./say"
import { openSetup } from "./setup-open"
import { MAINTENANCE, NIGHTLY_NOTE, opens, updateLine } from "../maintenance.mjs"
import { WIZ_ERR } from "../wiz-err.mjs"
import { serviceNote } from "./service-note.mjs"
import { PING_NOTE } from "../helpers.mjs"
import { FILE_PROTECTION_RISK, serverUpdateNotice } from "../../../../packages/protocol/index.mjs"
import { read as readUpdate, started, useServerUpdate } from "./server-update"
import { phoneRequest } from "./phone-chat.mjs"
import { SECURITY, warnsLoose, setWarnsLoose, modesKnown, modesNote } from "../security.mjs"
import { applyTheme, spaceArt } from "./look"
import { Box, PAGES, cleanName, focusOn, onIOS, onPhone, save, settings, zoomNow, zoomTo, type Focus, type Runners, type SettingsAt } from "./settings-core"
export { Box, PAGES, cleanName, focusOn, onIOS, onPhone, save, settings, zoomNow, zoomTo, type Focus, type Runners, type SettingsAt }

const ChatFocusPage = lazy(() => import("./settings-chat"))
const GitPage = lazy(() => import("./settings-git"))
const RemotePage = lazy(() => import("./settings-remote"))
const AlertsPage = lazy(() => import("./settings-alerts"))
const Skills = lazy(() => import("./project-skills"))
const Profiles = lazy(() => import("./settings-profiles"))
const Pets = lazy(() => import("./pets").then((m) => ({ default: m.PetsGroup })))
const BentoPage = lazy(() => import("./settings-bento"))
const Sessions = lazy(() => import("./session-controls"))
const Sprints = lazy(() => import("./settings-delegation"))
const EarlierChats = lazy(() => import("./settings-import"))
const p9 = () => (window as any).p9

export function Row({ title, note, bad, children }: { title: string; note?: string; bad?: boolean; children?: React.ReactNode }) {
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

// The two daemon settings General shows: the window's bridge, else a phone's own request; nothing in a page with neither.
const greetingCall = (body?: { show: boolean }): any => p9() ? p9().terminal?.("greeting", body ?? {}) : onPhone() ? phoneRequest(body ? "POST" : "GET", "/terminal-greeting", body) : undefined
const usageCall = (): any => p9() ? p9().usage?.() : onPhone() ? phoneRequest("GET", "/usage") : undefined
function DevFolderTrust() {
  const [skipped, setSkipped] = React.useState(false)
  const [busy, setBusy] = React.useState(false)
  React.useEffect(() => { void p9()?.devFolderTrust?.().then((r: { skipped?: boolean }) => setSkipped(r.skipped === true)).catch(() => {}) }, [])
  const restore = async () => {
    setBusy(true)
    const reply = await p9().devFolderTrust(false).catch(() => null)
    if (reply) setSkipped(reply.skipped === true)
    setBusy(false)
  }
  return skipped && <Row title="Outside folders" note="Dev Focus skips folder warnings on this machine.">
    <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => void restore()}>Restore warnings</Button>
  </Row>
}

function General({ runners, close, stop, show }: { runners: () => Runners; close: () => void; stop?: () => void; show?: boolean }) {
  const s = React.useSyncExternalStore(settings.subscribe, settings.get)
  // null: P9 did not answer, so the row is off until Settings opens again (the old screen's rule).
  const [greet, setGreet] = React.useState<boolean | null | undefined>(undefined)
  const [want, setWant] = React.useState<boolean>() // the value being saved, shown until the daemon answers
  const [tab, setTab] = React.useState<{ on: boolean; busy: boolean; failed: boolean }>({ on: true, busy: true, failed: false })
  const [theme, setTheme] = React.useState(() => document.documentElement.dataset.theme ?? "")
  const art = React.useSyncExternalStore(spaceArt.subscribe, spaceArt.on)
  const [themes, setThemes] = React.useState<[string, string][]>()
  React.useEffect(() => { import("./theme-choices").then((m) => setThemes(m.themeChoices)) }, [])
  React.useEffect(() => {
    greetingCall()?.then((r: any) => setGreet(r?.status === 200 ? r.body.show : null), () => setGreet(null))
    usageCall()?.then((r: any) => setTab({ on: r?.status !== 200 || r.body?.telemetryTab !== false, busy: false, failed: r?.status !== 200 }),
      () => setTab({ on: true, busy: false, failed: true }))
  }, [])
  const greeting = async (show: boolean) => {
    setGreet(undefined); setWant(show)
    const r = await greetingCall({ show }).catch(() => null)
    setGreet(r?.status === 200 ? r.body.show : null); setWant(undefined)
  }
  // One change at a time: the box is off until the daemon answers, so two quick changes cannot land out of order.
  const usageTabs = async (show: boolean) => {
    setTab({ on: show, busy: true, failed: false })
    const r = await (p9() ? p9().telemetryTab(show) : phoneRequest("POST", "/telemetry-tab", { show })).catch(() => null)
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
        <Row title="Zoom" note="Makes everything in this window bigger or smaller. This screen only.">
          <Button variant="outline" size="icon-sm" title="Zoom out" onClick={() => zoomTo(zoomNow() - 0.1)}>−</Button>
          <span className="w-12 text-center font-mono text-xs" data-slot="zoom-value">{Math.round(s.zoom * 100)}%</span>
          <Button variant="outline" size="icon-sm" title="Zoom in" onClick={() => zoomTo(zoomNow() + 0.1)}>+</Button>
          <Button variant="ghost" size="sm" onClick={() => zoomTo(1)}>Reset</Button>
        </Row>
      )}
      {themes && <><Row title="Theme" note="The colours of P9. The Dev Focus editor takes them too. This screen only.">
        <Pick label="Theme" value={theme} choices={themes} off={false} change={(id) => { applyTheme(id); setTheme(id) }} />
      </Row>
      <Box title="Space art in the left bar" on={art} busy={!!theme} change={spaceArt.set}
        note={theme ? "Works with the P9 theme." : "A dim picture of space behind your chats. This screen only."} /></>}
      {s && (
        <Row title="Your name" note={'Items waiting on you put this name after "needs". Empty: no name.'}>
          <Input key={s.name} data-slot="settings-name" aria-label="Your name" className="w-44" maxLength={40} autoComplete="off" spellCheck={false}
            defaultValue={s.name}
            onBlur={(e) => { const name = cleanName(e.target.value); e.target.value = name; if (name !== s.name) save({ name }) }}
            onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur() }} />
        </Row>
      )}
      {(p9()?.terminal || onPhone()) && (
        <Box title="Show the shell's welcome message in terminals" on={want ?? greet !== false} busy={greet == null}
          note={greet === null ? "P9 did not answer; try again in a moment." : "Off: new terminals skip the greeting and get P9_NO_GREETING=1 for your shell config. Terminals already open keep theirs."}
          change={greeting} />
      )}
      {(p9()?.telemetryTab || onPhone()) && (
        <Box title="Show Tokens and Cost in Usage" on={tab.on} busy={tab.busy} change={usageTabs}
          note={tab.failed ? "P9 did not answer; try again in a moment." : "Off: Usage shows Limits alone, on every screen. P9 still records every turn."} />
      )}
      <React.Suspense fallback={null}><EarlierChats /></React.Suspense>
      <React.Suspense fallback={null}><Sprints /></React.Suspense>
      {/* Only a window that keeps pets (a phone has none, as on the old phone page). */}
      {s && p9()?.listPets && <React.Suspense fallback={null}><Pets runners={runners} /></React.Suspense>}
      <Security />
      <Privacy />
      <React.Suspense fallback={null}><Sessions stop={stop} show={show} /></React.Suspense>
      <Maintenance />
    </div>
  )
}

export function Pick({ label, value, choices, off, change }: { label: string; value: string; choices: [string, React.ReactNode][]; off: boolean; change: (v: string) => void }) {
  // A saved value no longer offered (a model the agent dropped) is still shown, as the old screen does.
  const all = value && !choices.some(([v]) => v === value) ? [...choices, [value, value] as [string, React.ReactNode]] : choices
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
type OnOff = boolean | null | undefined // undefined: still reading; null: P9 did not answer
type Key = "lock" | "protect"
const answer = (p: Promise<any>) => p.then((r) => (r?.status === 200 ? r.body : { error: r?.body?.error }), () => ({}))
const onOf = (b: any): boolean | null => (typeof b?.on === "boolean" ? b.on : null)
// A phone has no window bridge: the daemon's own routes, as the old phone page's Settings asks them.
const where = (key: Key) => (key === "protect" ? "/file-protection" : "/agent-lock")
const read = (key: Key) => answer(!p9() ? phoneRequest("GET", where(key)) : key === "protect" ? p9().fileProtection() : p9().chat("lock", {}))
const write = (key: Key, want: boolean, rev?: string) => answer(!p9() ? phoneRequest("POST", where(key), { on: want, ...(rev && { rev }) })
  : key === "protect" ? p9().fileProtection(want, ...(rev ? [rev] : [])) : p9().chat("setLock", { on: want, ...(rev && { rev }) }))
const chatSafety = (body?: { keepAsking: boolean } | { notice: false }) => answer(p9()
  ? p9().chat("chatSafety", body ?? {})
  : phoneRequest(body ? "POST" : "GET", "/chat-safety", body))

export function SafetyUpdateNote() {
  const [shown, setShown] = React.useState(false)
  const [busy, setBusy] = React.useState(false)
  React.useEffect(() => { void chatSafety().then((state) => setShown(state.notice === true)) }, [])
  const choose = async (keep: boolean) => {
    setBusy(true)
    const state = await chatSafety(keep ? { keepAsking: true } : { notice: false })
    setShown(state.notice !== false)
    setBusy(false)
  }
  if (!shown) return null
  return <div role="status" data-slot="safety-update-note" className="flex shrink-0 flex-wrap items-center justify-between gap-x-4 gap-y-1 border-b bg-panel px-3 py-1.5 sm:px-4">
    <p className="text-sm">P9 now follows each chat’s mode. Auto can do routine work without asking. File protection still applies to files.</p>
    <div className="flex flex-wrap justify-end gap-2">
      <Button variant="outline" size="sm" disabled={busy} onClick={() => void choose(true)}>Keep asking</Button>
      <Button variant="ghost" size="sm" disabled={busy} onClick={() => void choose(false)}>Dismiss</Button>
    </div>
  </div>
}

function Security() {
  const [keepAsking, setKeepAsking] = React.useState<boolean | null>(null)
  React.useEffect(() => { void chatSafety().then((state) => setKeepAsking(typeof state.keepAsking === "boolean" ? state.keepAsking : null)) }, [])
  const keep = async (on: boolean) => {
    setBusy(true)
    const state = await chatSafety({ keepAsking: on })
    if (typeof state.keepAsking === "boolean") setKeepAsking(state.keepAsking)
    setBusy(false)
  }
  const [state, setState] = React.useState<{ lock: OnOff; protect: OnOff }>({ lock: undefined, protect: undefined })
  const [busy, setBusy] = React.useState(false)
  const [, redraw] = React.useReducer((n: number) => n + 1, 0)
  const phone = onPhone(), hasLock = phone || !!p9()?.chat, hasProtect = phone || !!p9()?.fileProtection
  const writes = React.useRef(0) // a read that was out during a press shows nothing: the press's answer is newer
  React.useEffect(() => {
    const load = () => {
      const n = writes.current, show = (key: Key) => read(key).then((b) => { if (n === writes.current) setState((s) => ({ ...s, [key]: onOf(b) ?? s[key] ?? null })) })
      if (hasLock) void show("lock")
      if (hasProtect) void show("protect")
      redraw()
    }
    load()
    addEventListener("p9:shared", load) // another machine changed a shared setting (fleet-window.ts)
    return () => removeEventListener("p9:shared", load)
  }, [hasLock, hasProtect])
  // One switch: what the daemon answers is shown; a refusal or no answer keeps what was there (the old screen's rule).
  // A phone asks before protection goes off, in the desktop's warning words (on the desktop, main's own warning asks).
  const one = async (key: Key, on: boolean) => {
    if (phone && key === "protect" && !on && !confirm("Turn off file protection?\n\n" + FILE_PROTECTION_RISK)) return redraw()
    setBusy(true); writes.current++
    const b = await write(key, on)
    setBusy(false)
    setState((s) => ({ ...s, [key]: onOf(b) ?? s[key] }))
  }
  const { lock, protect } = state, known = modesKnown()
  return (
    <div data-slot="settings-security" className="flex flex-col divide-y divide-border">
      <span className="pt-3 pb-1 text-xs font-medium text-muted-foreground">Safety</span>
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
      <Box title="Keep asking" on={keepAsking === true} busy={busy || keepAsking === null}
        change={(on) => void keep(on)} note="Use Manual approvals for P9 tools on this machine. Read-only and Bypass chats keep their own rules." />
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
  const note = serviceNote(r, repair, WIZ_ERR)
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

const HERE = "this server", notice = (e: object) => serverUpdateNotice({ host: HERE, ...e })?.a.txt as string | undefined
// The phone's Update (threat model row 62): the desktop's server update, started here. The daemon picks the release; the
// page follows the steps and loads again once the server answers with the new version.
export function PhoneUpdate() {
  const { o, lost, follow } = useServerUpdate()
  const [busy, setBusy] = React.useState(false)
  React.useEffect(() => { void readUpdate() }, [])
  const running = !!o?.job && o.job.phase !== "failed"
  // A page that saw the update under way loads the new build once the server answers with the new version.
  const from = React.useRef<string | null>(null)
  React.useEffect(() => {
    if (follow) from.current = follow.from
    else if (o && from.current && o.version !== from.current) location.reload()
  }, [o, follow])
  const start = async () => {
    if (!o?.latest || !confirm(`Update P9 on this server to ${o.latest}?\n\nThis server runs P9 ${o.version}. It waits for running turns to finish, then restarts. Cancel leaves it on ${o.version}.`)) return
    setBusy(true)
    const r = await phoneRequest("POST", "/update", {})
    setBusy(false)
    if (r.status === 202) started({ id: r.body.id, from: o.version, to: o.latest, phase: r.body.phase, turns: 0 })
    else say({ kind: "not updated", txt: "Could not update P9 (" + (r.body?.error ?? "HTTP " + r.status) + (r.body?.reason ? ": " + r.body.reason : "") + ")", level: "bad" }, true)
    void readUpdate()
  }
  const failed = o?.job?.phase === "failed" ? o.job : null
  const [note, bad, act]: [string | undefined, boolean, string | null] = !o && !lost ? ["Checking for a newer P9…", false, null]
    : follow && lost ? [o?.job?.phase === "restarting" ? notice({ phase: "restarting", version: follow.to }) : "Lost touch with this server (" + lost + "); still checking.", false, null]
    : follow && !running ? ["Starting the update to P9 " + follow.to + "…", false, null]
    : lost || !o ? ["Could not check for a newer P9 (" + lost + ").", true, "Check again"]
    : running ? [notice(o.job!) ?? "P9 on this server is updating to " + o.job!.version + ".", false, null]
    : o.tried ? [notice({ ...o.tried, error: o.tried.reason, version: o.latest }) + " P9 does not try this version again; the next release it does.", true, null]
    : failed ? [notice({ phase: "failed", version: failed.version, error: failed.error, why: failed.why }), true, o.newer && o.supported ? "Try again" : null]
    : o.error ? ["Could not check for a newer P9 (" + o.error + "). This server runs P9 " + o.version + ".", true, "Check again"]
    : o.newer && !o.supported ? [notice({ phase: "unsupported", server: o.version }), true, null]
    : o.newer ? [`P9 ${o.latest} is out (this server runs ${o.version}). The update waits for running turns to finish, then restarts.`, false, "Update"]
    : ["This server runs P9 " + o.version + "; no newer release is out.", false, null]
  return (
    <Row title="P9" note={note} bad={bad}>
      {act && <Button variant={act === "Update" ? "default" : "outline"} size="sm" disabled={busy} onClick={() => (act === "Check again" ? void readUpdate() : start())}>{busy ? "Starting…" : act}</Button>}
      {!act && (running || follow) && <Button variant="outline" size="sm" disabled>Updating…</Button>}
      {o && !lost && !o.newer && !running && !follow && <UpToDate />}
    </Row>
  )
}

// The desktop's P9 row in the Updates popover: main's updater (p9:updates), as the old Settings row read it.
export function DesktopUpdate({ title = "P9" }: { title?: string }) {
  const [u, setU] = React.useState<Updates | null>(null)
  const ask = React.useCallback((a?: object) => p9().updates(...(a ? [a] : [])).then(setU, () => {}), [])
  React.useEffect(() => { if (p9()?.updates) ask() }, [ask])
  React.useEffect(() => {
    if (!u || !["checking", "downloading"].includes(u.state)) return
    const t = setTimeout(() => ask(), 2000)
    return () => clearTimeout(t)
  }, [u, ask])
  const shown = u ?? (p9()?.openUpdates ? { state: "off" } : null)
  if (!shown) return null
  return (
    <Row title={title} note={updateLine(shown)} bad={shown.state === "error"}>
      {shown.state === "ready" ? <Button size="sm" onClick={() => ask({ install: true })}>Restart to update</Button>
        : opens(shown) ? <Button variant="outline" size="sm" onClick={() => p9().openUpdates()}>Check now</Button>
        : <>{shown.state === "idle" && !shown.available && <UpToDate />}
          <Button variant="outline" size="sm" disabled={["off", "checking", "downloading"].includes(shown.state)} onClick={() => ask({ check: true })}>Check now</Button></>}
    </Row>
  )
}
export const UpToDate = () => <span data-slot="up-to-date" className="flex items-center gap-1 text-xs text-(--status-green)"><CircleCheckIcon className="size-4" />Up to date</span>

// The old screen's Maintenance group (maintenance.mjs): the Nightly switch and the fixes, each where this window offers it.
// Updating P9 and the agents' programs is the sidebar's Updates popover (updates-popover.tsx). Refresh Mission is left out:
// /next has no Mission.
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
  // A phone: Rebuild + reload when the daemon runs from source (GET /rebuild), as the old phone page offers it.
  const phone = onPhone(), [build, setBuild] = React.useState<{ available?: boolean; running?: boolean } | null>(null)
  React.useEffect(() => { if (phone) void phoneRequest("GET", "/rebuild").then((r) => setBuild(r.status === 200 ? r.body : null)) }, [phone])
  const shown = u ?? (p9()?.openUpdates ? { state: "off" } : null)
  const run = Object.fromEntries(Object.entries(MAINTAIN).map(([id, go]) => [id, () => go(setBusy)]))
  return (
    <div data-slot="settings-maintenance" className="flex flex-col divide-y divide-border">
      <span className="pt-3 pb-1 text-xs font-medium text-muted-foreground">Maintenance</span>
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

// Skills for every chat, or for one project: the same list a project's page shows for its own.
type SkillProject = { id: string; name: string; machineId?: string }
export type SkillMachine = { id: string; name: string; local?: boolean; status?: string }
function SkillsPage({ api, projects, machines = [] }: { api?: SkillsApi; projects: SkillProject[]; machines?: SkillMachine[] }) {
  const [picked, setScope] = React.useState("") // a project's id, a linked machine's id for all of its projects, "" for all of this P9's
  if (!api) return null
  const far = machines.filter((m) => !m.local && m.status === "connected")
  const on = (p: SkillProject) => { const m = far.find((x) => x.id === p.machineId); return m ? `${p.name} on ${m.name}` : p.name }
  const choices: [string, string][] = [["", "All projects"], ...far.map((m): [string, string] => [m.id, `${m.name}: all projects`]), ...projects.map((p): [string, string] => [p.id, on(p)])]
  const scope = choices.some(([id]) => id === picked) ? picked : "" // a project deleted elsewhere is no longer a choice
  return (
    <>
      <Row title="Skills for" note="A project's agents get its own skills and the ones for all projects.">
        <Pick label="Skills for" value={scope} choices={choices} off={false} change={setScope} />
      </Row>
      <div className="mt-2"><React.Suspense fallback={null}><Skills key={scope} id={scope || null} api={api} scope={projects.some((p) => p.id === scope) ? "this project" : "every chat"} /></React.Suspense></div>
    </>
  )
}

export function SettingsWindow({ open, close, closed, runners, at, reloadProfiles, stop, skills, projects, machines, lib }: { lib?: import("./library-rows").Lib; open: boolean; close: () => void; closed: () => void; runners: () => Runners; at?: SettingsAt | null; reloadProfiles: () => unknown; stop?: () => void; skills?: SkillsApi; projects: SkillProject[]; machines?: SkillMachine[] }) {
  const [page, setPage] = React.useState<(typeof PAGES)[number]>("General")
  React.useEffect(() => { if (open && at) setPage(at.page) }, [open, at])
  // A phone has every page but Dev Focus, which holds only this computer's own switches; the window has its own notices, so
  // no Alerts; a page with no daemon has General alone.
  const pages = p9()?.chat ? PAGES.filter((n) => n !== "Alerts") : onPhone() ? PAGES.filter((n) => n !== "Dev Focus") : []
  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) close() }} onOpenChangeComplete={(o) => { if (!o) closed() }}>
      <DialogContent data-slot="settings-window" className="h-[min(75vh,45rem)] grid-rows-[auto_minmax(0,1fr)] sm:max-w-4xl">
        <DialogTitle>Settings</DialogTitle>
        <div className="flex min-h-0 flex-col gap-4 sm:flex-row">
          {pages.length > 0 && <nav aria-label="Settings pages" className="flex shrink-0 flex-wrap gap-0.5 sm:w-36 sm:flex-col">
            {pages.map((n) => (
              <Button key={n} variant={n === page ? "secondary" : "ghost"} size="sm" className="justify-start" aria-pressed={n === page} onClick={() => setPage(n)}>
                {n}
              </Button>
            ))}
          </nav>}
          <section aria-label={page} className="next-scroll min-h-0 min-w-0 flex-1 overflow-x-hidden overflow-y-auto pr-3 [scrollbar-gutter:stable]">
            {page === "General" ? <General runners={runners} close={close} stop={stop} show={at?.id === "session-controls"} />
              : page === "Chat Focus" ? <React.Suspense fallback={null}><FocusBox f="chat" /><ChatFocusPage lib={lib} /><Profiles reload={reloadProfiles} /></React.Suspense>
              : page === "Skills" ? <SkillsPage api={skills} projects={projects} machines={machines} />
              : page === "Dev Focus" ? <><FocusBox f="dev" /><DevFolderTrust /></>
              : page === "Git" ? <React.Suspense fallback={null}><GitPage /></React.Suspense>
              : page === "Alerts" ? <React.Suspense fallback={null}><AlertsPage /></React.Suspense>
              : page === "Remote Connect" ? <React.Suspense fallback={null}><RemotePage at={at} /></React.Suspense>
              : <React.Suspense fallback={null}><FocusBox f="bento" /><BentoPage /></React.Suspense>}
          </section>
        </div>
      </DialogContent>
    </Dialog>
  )
}
