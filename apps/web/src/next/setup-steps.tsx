// The setup wizard on /next (the old screen's setup-wizard.mjs and settings-view.mjs welcome/wizRefresh), loaded on its
// first open by setup-open.tsx: welcome, the workspace folder (Change the folder), which agent (Continue sets up the CLI
// P9 ships), each agent's sign-in, your name and done, in the old words. It starts on the first check that fails,
// re-reads /setup every 10 s while one does or a sign-in runs, and each failure says its cause, its fix and Retry (WIZ_ERR).
import * as React from "react"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { WIZ_ERR } from "../wiz-err.mjs"
import { cleanName, save, settings } from "./settings"
import { loadSetup, rowsOf, setupDone, setupStore, skipSetup, type Setup } from "./setup-open"

const p9 = () => (window as any).p9
const STEPS = ["welcome", "workspace", "pick", "agents", "you", "done"] as const
type Note = { error?: string; detail?: string; info?: string }
type Agent = { id: string; short: string; pick: string; account: string; signIn: string }
type Login = { running?: boolean; url?: boolean; code?: string | null; unsupported?: boolean; exit?: number | null }
const refused = { status: 503, body: { error: "daemon-unavailable" } }
// GET /agents, once it answers (an older remote's has no short: its name then).
const readAgents = () => p9().chat("agents", {}).then((r: any) => r?.status === 200 ? r.body.agents.map((a: any) => ({ short: a.name, ...a })) as Agent[] : null, () => null)

function Row({ name, note, children }: { name: string; note?: React.ReactNode; children?: React.ReactNode }) {
  return (
    <div className="flex flex-wrap items-center gap-3 py-2">
      <span className="flex min-w-0 flex-1 basis-48 flex-col">
        <span className="text-sm font-medium">{name}</span>
        {note && <span className="text-xs text-muted-foreground">{note}</span>}
      </span>
      {children}
    </div>
  )
}
const Yes = ({ ok, good, bad }: { ok: boolean; good: string; bad: string }) => (
  <span className={"text-sm " + (ok ? "text-success" : "text-status-interrupted")}>{ok ? "✓ " + good : bad}</span>
)

export function SetupWizard({ open, close }: { open: boolean; close: () => void }) {
  const [s, setS] = React.useState<Setup>(setupStore.get())
  const [i, setI] = React.useState(0)
  const [busy, setBusy] = React.useState(false)
  const [notes, setNotes] = React.useState<Record<string, Note | null>>({})
  const note = (k: string, n: Note | null) => setNotes((o) => ({ ...o, [k]: n }))
  const [agents, setAgents] = React.useState<Agent[] | null>(null)
  const [picked, setPicked] = React.useState<string[] | null>(null)
  const [login, setLogin] = React.useState<Record<string, Login>>({})
  const [code, setCode] = React.useState("")
  const saved = React.useSyncExternalStore(settings.subscribe, settings.get)
  const [name, setName] = React.useState<string | null>(null)
  const known = React.useRef<Agent[] | null>(null)
  const refresh = React.useCallback(async () => {
    const [r, l, a] = await Promise.all([loadSetup(), p9().agentLogin?.("state").catch(() => null), known.current ?? readAgents()])
    known.current = a; setAgents(a); setLogin(l?.status === 200 ? l.body : {})
    setS(r); setupStore.set(r); return r
  }, [])
  // Each open: read /setup, then start on the first step whose check fails.
  React.useEffect(() => {
    if (!open) return
    setNotes({}); setName(null); setPicked(null); setCode("")
    void refresh().then((r) => { const d = r && (setupDone(r) as Record<string, boolean>); setI(Math.max(0, d ? STEPS.findIndex((k) => d[k] === false) : 0)) })
  }, [open, refresh])
  const signing = Object.values(login).some((l) => l?.running)
  const failing = !s || !agents || signing || rowsOf(s).some((r) => !r.done)
  React.useEffect(() => {
    if (!open || !failing) return
    const t = setInterval(refresh, 10000)
    return () => clearInterval(t)
  }, [open, failing, refresh])

  const key = STEPS[i]
  const fail = (error: string, detail = "") => {
    const [cause, fix] = (WIZ_ERR as Record<string, string[]>)[error] || ["That did not work (" + error + ").", "Retry."]
    return (
      <div role="alert" data-slot="wiz-fail" className="flex flex-col gap-1 rounded-md border border-status-interrupted/40 p-3">
        <strong className="text-sm">{cause}</strong>
        {detail && <span className="font-mono text-xs">{detail}</span>}
        <span className="text-xs text-muted-foreground">{fix}</span>
        <Button variant="outline" size="sm" className="self-start" disabled={busy} onClick={() => { setNotes({}); void refresh() }}>Retry</Button>
      </div>
    )
  }
  const change = async () => {
    setBusy(true)
    const r = await p9().workspaceChange().catch(() => ({ error: "daemon-unavailable" }))
    setBusy(false)
    note("workspace", r?.error ? r : null)
    void refresh()
  }
  const all = agents || []
  const on = picked ?? all.filter(({ id }) => s?.[id + "Cli"] || s?.[id]).map(({ id }) => id)
  const ready = on.length > 0 && on.every((a) => s?.[a + "Cli"])
  const short = (a: string) => all.find((x) => x.id === a)?.short
  // Continue: the CLIs P9 ships for the agents picked go where its terminals find them; a failure says so and lets you go on.
  const install = async () => {
    if (notes.pick?.error || ready) { note("pick", null); return setI(i + 1) }
    setBusy(true)
    const r = await p9().chat("installAgents", Object.fromEntries(all.map(({ id }) => [id, on.includes(id)]))).catch(() => refused)
    setBusy(false); setPicked(on)
    note("pick", r.status === 200 ? null : { error: r.body?.error || String(r.status), detail: r.body?.detail })
    if (r.status === 200) setI(i + 1)
    void refresh()
  }
  // The agent's own sign-in, run by the daemon: start, open its page, send the pasted code, or stop it.
  const signIn = async (act: "start" | "open" | "code" | "stop", a: string) => {
    setBusy(true)
    const r = await (act === "code" ? p9().agentLogin("code", a, code.trim()) : p9().agentLogin(act, a)).catch(() => refused)
    setBusy(false)
    // The window says a page opened only when main opened it.
    note(a, r.status >= 400 ? { error: r.body?.error || String(r.status) } : act === "open" && r.body?.opened ? { info: "Opened the sign-in page in your browser. Sign in there, then enter the code." } : null)
    if (act === "code" && r.status < 400) setCode("")
    if (act === "start" && r.status < 400) for (const ms of [1500, 4000]) setTimeout(refresh, ms) // the page and code come a moment after
    void refresh()
  }
  const notInstalled = (name: string) => <p className="text-sm text-status-interrupted" data-slot="wiz-not-installed">{name} is not installed. It does not come with P9: install it, then sign in once in a terminal.</p>
  const keepName = () => { if (name !== null && saved) void save({ name: cleanName(name) }) }

  let title: string, body: React.ReactNode
  if (!s && key !== "welcome") { title = "Setup"; body = fail("daemon-unavailable") }
  else if (key === "welcome") {
    title = "Welcome to Event Horizon"
    body = <>
      <p className="text-sm">A few checks make P9 yours: a workspace folder it can write to{s?.tmux === null ? " and" : ","} an agent you are signed in to{s?.tmux === null ? "" : " and the terminal"}. About five minutes.</p>
      <p className="text-xs text-muted-foreground">Skip any time. The Set up card then waits in the Notification Center until every check passes.</p>
    </>
  } else if (key === "workspace") {
    title = "Your workspace"
    body = <>
      <Row name="Folder" note={<span className="font-mono" data-slot="wiz-workspace">{s!.workspace}</span>}><Yes ok={!!s!.writable} good="P9 can write here" bad="P9 cannot write here" /></Row>
      <p className="text-xs text-muted-foreground">This is your main working folder while you use P9. You can change it any time in Settings. If you have no workspace or project folder you prefer, P9 makes one for you. Changing it restarts P9's background service: running chats, scripts and terminals stop.</p>
      {p9()?.workspaceChange && <div className="py-2"><Button variant="outline" size="sm" disabled={busy} onClick={change}>Change the folder</Button></div>}
      {!s!.writable && fail("workspace-unwritable")}
      {notes.workspace?.error && fail(notes.workspace.error, notes.workspace.detail)}
    </>
  } else if (key === "pick") {
    const shipped = on.filter((a) => all.find((x) => x.id === a)?.signIn !== "external")
    title = all.map((x) => x.short).join(", ") + (all.length > 2 ? " or several?" : " or both?")
    body = <>
      <p className="text-sm">P9's chats run on an agent, and you need an account with the one you pick: pick the one you already have.</p>
      {all.map(({ id, short: n, pick: sub }) => (
        <Row key={id} name={n} note={sub}>
          {on.includes(id) && <Yes ok good="Picked" bad="" />}
          <Button size="sm" variant={on.includes(id) ? "outline" : "default"} aria-label={(on.includes(id) ? "Remove " : "Pick ") + n} disabled={busy}
            onClick={() => { setPicked(on.includes(id) ? on.filter((a) => a !== id) : [...on, id]); note("pick", null) }}>{on.includes(id) ? "Remove" : "Pick"}</Button>
        </Row>
      ))}
      {(shipped.length > 0 || !on.length) && <p className="text-xs text-muted-foreground">Continue sets up {shipped.length > 2 ? "all " + shipped.length : shipped.length === 2 ? "both" : shipped.length ? short(shipped[0]) : "the one you pick"} from the copy that comes with P9: nothing is downloaded and no admin password is needed. You can add another later in Settings → Setup.</p>}
      {all.filter(({ id, signIn: k }) => k === "external" && on.includes(id) && !s![id + "Cli"]).map(({ id, short: n }) => <React.Fragment key={id}>{notInstalled(n)}</React.Fragment>)}
      {!agents && fail("daemon-unavailable")}
      {notes.pick?.error && fail(notes.pick.error, notes.pick.detail)}
    </>
  } else if (key === "agents") {
    title = "Sign in to an agent"
    const shown = picked || (all.some(({ id }) => s![id + "Cli"] || s![id]) ? on : all.map(({ id }) => id))
    body = <>
      <p className="text-xs text-muted-foreground">Chats need at least one agent signed in. Sign in starts the agent's own sign-in.</p>
      {all.filter(({ id }) => shown.includes(id)).map(({ id: a, short: n, account, signIn: kind }) => {
        const l = login[a] || {}, yes = !!s![a], ended = !yes && !l.running && l.exit !== null && l.exit !== undefined
        const device = kind === "device-code", external = kind === "external", info = notes[a]
        return (
          <div key={a} data-slot="wiz-agent" data-agent={a} className="flex flex-col gap-1">
            <Row name={n} note={account}>
              {l.running ? <span className="text-xs text-muted-foreground">{device ? (l.code ? "" : "Getting a code…") : "Waiting for the browser…"}</span>
                : <Yes ok={yes} good="Signed in" bad="Not signed in" />}
              {!external && (l.running ? <>
                {l.url && <Button size="sm" variant={device ? "default" : "outline"} disabled={busy} onClick={() => signIn("open", a)}>{device ? "Open the sign-in page" : "Browser didn't open?"}</Button>}
                <Button size="sm" variant="outline" aria-label={"Cancel the " + n + " sign-in"} disabled={busy} onClick={() => signIn("stop", a)}>Cancel</Button>
              </> : <Button size="sm" variant={yes ? "outline" : "default"} aria-label={(ended ? "Retry the " + n + " sign-in" : (yes ? "Sign in again to " : "Sign in to ") + n)} disabled={busy} onClick={() => signIn("start", a)}>{ended ? "Retry" : yes ? "Sign in again" : "Sign in"}</Button>)}
            </Row>
            {l.running && device && l.code && <div className="flex items-center gap-3" data-slot="wiz-device-code"><span className="flex-1 text-xs text-muted-foreground">Your one-time code, for 15 minutes</span><code className="select-all font-mono text-lg font-semibold tracking-widest">{l.code}</code></div>}
            {l.running && !device && <div className="flex items-center gap-2">
              <Input aria-label="Sign-in code" placeholder="Paste the code from the browser" maxLength={512} autoComplete="off" spellCheck={false} value={code} onChange={(e) => setCode(e.target.value)} />
              <Button size="sm" variant="outline" disabled={busy || !code.trim()} onClick={() => signIn("code", a)}>Send</Button>
            </div>}
            {l.running && info?.info && <p className="text-xs text-muted-foreground">{info.info}</p>}
            {l.unsupported && !l.running ? <p className="text-sm text-status-interrupted">This Codex has no sign-in with a code (P9 was built with Codex 0.172.0, which has one). Sign in with Codex's own command in a terminal, then come back here.</p>
              : ended && <p className="text-sm text-status-interrupted">{n} sign-in ended without signing in. Retry starts it again; finish in the browser before closing it.</p>}
            {external && !s![a + "Cli"] && notInstalled(n)}
            {info?.error && fail(info.error, info.detail)}
          </div>
        )
      })}
    </>
  } else if (key === "you") {
    title = "You"
    body = (
      <Row name="Your name" note={'Cards waiting on you put this name after "needs". Empty: no name.'}>
        <Input aria-label="Your name" className="w-48" maxLength={40} autoComplete="off" spellCheck={false} disabled={!saved}
          value={name ?? saved?.name ?? ""} onChange={(e) => setName(e.target.value)} onBlur={keepName} />
      </Row>
    )
  } else {
    const rows = rowsOf(s!)
    title = rows.some((r) => !r.done) ? "Almost there" : "You are set"
    body = <>
      {rows.map((r) => <Row key={r.k} name={r.name[0].toUpperCase() + r.name.slice(1)}><Yes ok={r.done} good="Done" bad="Not done yet" /></Row>)}
      <p className="text-xs text-muted-foreground">Settings → Setup opens this again.</p>
    </>
  }
  const last = i === STEPS.length - 1
  const leave = () => { keepName(); close() }
  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) leave() }}>
      <DialogContent data-slot="setup-wizard" data-step={key} showCloseButton={false} className="sm:max-w-lg">
        <DialogTitle>{title}</DialogTitle>
        <DialogDescription className="text-xs">Step {i + 1} of {STEPS.length}</DialogDescription>
        <div className="flex flex-col gap-2">{body}</div>
        <DialogFooter>
          {i > 0 && <Button variant="outline" onClick={() => { keepName(); setI(i - 1) }}>Back</Button>}
          <span className="flex-1" />
          {last ? <Button variant="outline" onClick={leave}>Close</Button>
            : <Button variant="outline" onClick={() => { skipSetup(); leave() }}>Skip</Button>}
          {key === "pick" ? <>
            {!on.length && <span className="text-xs text-muted-foreground">Pick one to go on, or Skip.</span>}
            <Button disabled={busy || !on.length} onClick={install}>{notes.pick?.error ? "Continue without it" : "Continue"}</Button>
          </> : key === "agents" && !(s && (setupDone(s) as Record<string, boolean>).agents) ? <>
            <span className="text-xs text-muted-foreground">Sign in to one to go on, or Skip.</span>
            <Button disabled>Next</Button>
          </> : !last && <Button onClick={() => { keepName(); setI(i + 1) }}>{key === "welcome" ? "Start" : "Next"}</Button>}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
