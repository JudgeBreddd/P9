// The setup wizard on /next, loaded on its
// first open by setup-open.tsx: welcome, the workspace folder (Change the folder), which agent (Continue sets up the CLI
// P9 ships), each agent's sign-in, the terminal (tmux, with the admin password ask), your name and done, in the old words. It starts on the first check that fails,
// re-reads /setup every 10 s while one does or a sign-in runs, and each failure says its cause, its fix and Retry (WIZ_ERR).
import * as React from "react"
import { lazy } from "./lazy"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { WIZ_ERR, TOO_OLD, TOO_OLD_FIX } from "../wiz-err.mjs"
import { Box, cleanName, save, settings } from "./settings"
import { PING_NOTE } from "../helpers-later.mjs"
import { clearExpired, loadSetup, rowsOf, setupDone, setupStore, skipSetup, type Setup } from "./setup-open"
import { Remote } from "./settings-remote"
import { AgentSignIn, Row, Yes, type Login, type SignInAgent } from "./agent-sign-in"
import type { MacroOut } from "./macro-form"
import { noLocal } from "./keys.mjs"

const TooOld = lazy(() => import("./updates-popover"), "TooOld")
const AddFromSetup = lazy(() => import("./join-machine"), "AddFromSetup")
const MacroOutput = lazy(() => import("./macro-form").then((m) => ({ default: m.MacroOutput })))

const p9 = () => (window as any).p9
// The terminal step only where P9 uses tmux (null: not on this system).
const stepsOf = (s: Setup) => ["welcome", "workspace", "pick", "agents", ...(s?.tmux === null ? [] : ["terminal"]), "you", "done"]
const ADMIN_NAMES: Record<string, string> = { tmux: "tmux", ssh: "SSH client" }
const PW_ERR = ["wrong-password", "password-empty"] // fixed by Install again, not Retry
type Note = { error?: string; detail?: string; info?: string }
type Agent = SignInAgent & { pick: string }
const refused = { status: 503, body: { error: "daemon-unavailable" } }
// GET /agents, once it answers (an older remote's has no short: its name then).
const readAgents = () => p9().chat("agents", {}).then((r: any) => r?.status === 200 ? r.body.agents.map((a: any) => ({ short: a.name, ...a })) as Agent[] : null, () => null)

export function SetupWizard({ open, close }: { open: boolean; close: () => void }) {
  const [s, setS] = React.useState<Setup>(setupStore.get())
  const [i, setI] = React.useState(0)
  // Set by the user's own Next, Back and Continue: from then on this open's read leaves the step alone.
  const moved = React.useRef(false), go = (n: number) => { moved.current = true; setI(n) }
  const [busy, setBusy] = React.useState(false)
  const [notes, setNotes] = React.useState<Record<string, Note | null>>({})
  const note = (k: string, n: Note | null) => setNotes((o) => ({ ...o, [k]: n }))
  const [agents, setAgents] = React.useState<Agent[] | null>(null)
  const [picked, setPicked] = React.useState<string[] | null>(null)
  const [login, setLogin] = React.useState<Record<string, Login>>({})
  const [code, setCode] = React.useState("")
  const [pw, setPw] = React.useState<Record<string, string>>({})
  const [mode, setMode] = React.useState("")
  const [remote, setRemote] = React.useState(false)
  const [remoteCommand, setRemoteCommand] = React.useState<string | null>(null)
  const saved = React.useSyncExternalStore(settings.subscribe, settings.get)
  const [name, setName] = React.useState<string | null>(null)
  const [ping, setPing] = React.useState<{ address: boolean; on: boolean; asked?: boolean } | null>(null)
  const known = React.useRef<Agent[] | null>(null)
  const started = React.useRef<Record<string, boolean>>({}), termFor = React.useRef("")
  const refresh = React.useCallback(async () => {
    const [r, l, a] = await Promise.all([loadSetup(), p9().agentLogin?.("state").catch(() => null), known.current ?? readAgents()])
    known.current = a; setAgents(a); setLogin(l?.status === 200 ? l.body : {})
    // Only a sign-in started in this open counts: the daemon keeps its last login's exit, and a terminal sign-in never sets one.
    const e = setupStore.expired()
    if (e && started.current[e] && l?.status === 200 && l.body[e]?.exit === 0) clearExpired()
    setS(r); setupStore.set(r); return r
  }, [])
  // Each open: read /setup, then start on the step the opener asked for, else on the first step whose check fails.
  React.useEffect(() => {
    if (!open) return
    setNotes({}); setName(null); setPicked(null); setCode(""); setPw({}); setRemoteCommand(null); started.current = {}; setI(0); moved.current = false
    void p9().getStatus?.().then((st: any) => setMode(st?.mode ?? ""), () => {})
    void p9().ping?.().then(setPing, () => {})
    const at = setupStore.startAt()
    // The read picks the step the wizard opens on, unless the user has already moved on (a slow read must not take them
    // back) or this open has closed (a late read from an earlier open must not pick the next open's step).
    let live = true
    void refresh().then((r) => { if (!live || moved.current) return; const d = r && (setupDone(r) as Record<string, boolean>); setI(Math.max(0, at && stepsOf(r).includes(at) ? stepsOf(r).indexOf(at) : d ? stepsOf(r).findIndex((k) => d[k] === false) : 0)) })
    return () => { live = false }
  }, [open, refresh])
  const signing = Object.values(login).some((l) => l?.running)
  const failing = !s || !agents || signing || rowsOf(s).some((r) => !r.done)
  React.useEffect(() => {
    if (!open || !failing) return
    const t = setInterval(refresh, 10000)
    return () => clearInterval(t)
  }, [open, failing, refresh])

  // The first start with nothing missing (setup-open.tsx): the folder step alone, with Start.
  const only = setupStore.startAt() === "start", startButton = React.useRef<HTMLButtonElement>(null)
  const STEPS = stepsOf(s), key = only ? "workspace" : STEPS[Math.min(i, STEPS.length - 1)]
  // The usage ping, only in a build with an address: shown ticked on the You step and saved as yes when that step shows,
  // never before (a Skip on an earlier step saves nothing), so leaving it ticked is yes and unticking is no. An answer
  // from this round is left as it is.
  React.useEffect(() => {
    if (open && key === "you" && ping?.address && !ping.asked) p9().ping(true).then(setPing, () => {})
  }, [open, key, ping])
  const fail = (error: string, detail = "", retry = !PW_ERR.includes(error)) => {
    const [cause, fix] = (WIZ_ERR as Record<string, string[]>)[error] || ["That did not work (" + error + ").", "Retry."]
    return (
      <div role="alert" data-slot="wiz-fail" className="flex flex-col gap-1 rounded-md border border-status-interrupted/40 p-3">
        <strong className="text-sm">{cause}</strong>
        {detail && <span className="font-mono text-xs">{detail}</span>}
        {TOO_OLD.test(detail) && <React.Suspense fallback={null}><TooOld text={detail} /></React.Suspense>}
        <span className="text-xs text-muted-foreground">{TOO_OLD.test(detail) ? TOO_OLD_FIX(detail) + "Retry." : fix}</span>
        {retry && <Button variant="outline" size="sm" className="self-start" disabled={busy} onClick={() => { setNotes({}); void refresh() }}>Retry</Button>}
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
  const short = (a: string) => all.find((x) => x.id === a)?.short
  // Continue: the daemon checks that each picked agent's own program is installed and new enough; a missing one is named
  // with the command that installs it, a too-old one has Update.
  const install = async () => {
    if (notes.pick?.error) { note("pick", null); return go(i + 1) }
    setBusy(true)
    const r = await p9().chat("installAgents", Object.fromEntries(all.map(({ id }) => [id, on.includes(id)]))).catch(() => refused)
    setBusy(false); setPicked(on)
    note("pick", r.status === 200 ? null : { error: r.body?.error || String(r.status), detail: r.body?.detail })
    if (r.status === 200) go(i + 1)
    void refresh()
  }
  // The agent's own sign-in, run by the daemon: start, open its page, send the pasted code, or stop it.
  const signIn = async (act: "start" | "open" | "code" | "stop", a: string) => {
    setBusy(true)
    const r = await (act === "code" ? p9().agentLogin("code", a, code.trim()) : p9().agentLogin(act, a)).catch(() => refused)
    setBusy(false)
    // The window says a page opened only when main opened it.
    note(a, r.status >= 400 ? { error: r.body?.error || String(r.status), detail: r.body?.detail } : act === "open" && r.body?.opened ? { info: "Opened the sign-in page in your browser. Sign in there, then enter the code." } : null)
    if (act === "code" && r.status < 400) setCode("")
    if (act === "start" && r.status < 400) started.current[a] = true
    if (act === "start" && r.status < 400) for (const ms of [1500, 4000]) setTimeout(refresh, ms) // the page and code come a moment after
    void refresh()
  }
  // A command typed into a new P9 terminal (the agent's own sign-in, or an install that asks for the password there); nothing
  // runs before Enter. The terminal shows over the wizard, and closing it checks again.
  const [term, setTerm] = React.useState<MacroOut | null>(null)
  const inTerminal = async (k: string, ask: () => Promise<any>, name: string, say: string) => {
    setBusy(true)
    const r = await ask().catch(() => refused)
    setBusy(false)
    if (r.body?.terminal) { note(k, null); termFor.current = k; return setTerm({ name, terminal: r.body.terminal, say }) }
    note(k, { error: r.body?.error || String(r.status), detail: r.body?.command ? "Run it yourself in a terminal: " + r.body.command : "" })
  }
  const desk = !!p9()?.adminInstall // the desktop app: a phone's daemon routes have no terminal ones
  const notInstalled = (name: string) => <p className="text-sm text-status-interrupted" data-slot="wiz-not-installed">{name} is not installed. It does not come with P9: install it, then sign in once in a terminal.</p>
  // tmux or ssh on this computer: the password goes to desktop main once, and the field is emptied first.
  const adminInstall = async (id: string) => {
    const password = pw[id] ?? ""
    setPw((o) => ({ ...o, [id]: "" }))
    setBusy(true)
    const r = password ? await p9().adminInstall(id, password).catch(() => ({ error: "admin-failed" })) : { error: "password-empty" }
    setBusy(false)
    note(id, r?.ok ? null : { error: r?.error || "admin-failed" })
    void refresh()
  }
  // On a remote: the remote computes its own command (shown here), then the password runs it there; one check per password.
  const remoteCheck = async () => {
    setBusy(true)
    const r = await p9().remoteDepsCheck().catch(() => ({ error: "remote-deps-failed" }))
    setBusy(false)
    setRemoteCommand(r?.command ?? null)
    note("rdeps", r?.command ? null : { error: r?.error || "remote-deps-failed" })
  }
  const remoteInstall = async () => {
    const password = pw.rdeps ?? ""
    setPw((o) => ({ ...o, rdeps: "" }))
    if (!password) return note("rdeps", { error: "password-empty" })
    setBusy(true)
    const r = await p9().remoteDeps(password).catch(() => ({ error: "admin-failed" }))
    setBusy(false)
    setRemoteCommand(null)
    if (r?.error === "wrong-password") await remoteCheck()
    note("rdeps", r?.ok ? null : { error: r?.error || "admin-failed" })
    void refresh()
  }
  const password = (k: string, label: string, onEnter: () => void) => <>
    <label className="text-xs" htmlFor={"wizPw-" + k}>{label}</label>
    <div className="flex items-center gap-2">
      <Input id={"wizPw-" + k} type="password" maxLength={1024} autoComplete="off" spellCheck={false} value={pw[k] ?? ""}
        onChange={(e) => setPw((o) => ({ ...o, [k]: e.target.value }))} onKeyDown={(e) => { if (e.key === "Enter") onEnter() }} />
      <Button size="sm" aria-label={"Install " + (ADMIN_NAMES[k] || "with admin password")} disabled={busy} onClick={onEnter}>Install</Button>
    </div>
  </>
  const keepName = () => { if (name !== null && saved) void save({ name: cleanName(name) }) }

  let title: string, body: React.ReactNode
  if (!s && key !== "welcome") { title = "Setup"; body = fail("daemon-unavailable") }
  else if (key === "welcome") {
    title = "Welcome to Event Horizon"
    body = <>
      <p className="text-sm">A few checks make P9 yours: a workspace folder it can write to{s?.tmux === null ? " and" : ","} an agent you are signed in to{s?.tmux === null ? "" : " and the terminal"}. About five minutes.</p>
      <p className="text-xs text-muted-foreground">Skip any time. The Set up card then waits in the Notification Center until every check passes.</p>
      {p9()?.server && <Row name="Work on a remote over ssh?" note="This window can use P9 on another machine. Once connected, you choose how P9 runs there: kept running, so your phone and this desktop reach it any time, or only while you are connected. A remote with no P9 yet gets it installed when you say so.">
        <Button variant="outline" size="sm" onClick={() => setRemote((v) => !v)}>{remote ? "Hide" : "Connect to a remote"}</Button>
      </Row>}
      {remote && <Remote />}
    </>
  } else if (key === "workspace") {
    title = "Your workspace"
    body = <>
      <Row name="Folder" note={<span className="font-mono break-all" data-slot="wiz-workspace">{s!.workspace}</span>}><Yes ok={!!s!.writable} good="P9 can write here" bad="P9 cannot write here" /></Row>
      <p className="text-xs text-muted-foreground">{only ? "You can change it any time in Settings." : "This is your main working folder while you use P9. You can change it any time in Settings. If you have no workspace or project folder you prefer, P9 makes one for you. Changing it restarts P9's background service: running chats, scripts and terminals stop."}</p>
      {p9()?.workspaceChange && <div className="py-2"><Button variant="outline" size="sm" disabled={busy} onClick={change}>Change the folder</Button></div>}
      {!s!.writable && fail("workspace-unwritable")}
      {notes.workspace?.error && fail(notes.workspace.error, notes.workspace.detail)}
    </>
  } else if (key === "pick") {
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
      <p className="text-xs text-muted-foreground">P9 runs the copy installed on this computer and comes with none. Continue checks each one you pick, and names the command that installs any that is missing. You can add another later in Settings → Setup.</p>
      {all.filter(({ id, signIn: k }) => k === "external" && on.includes(id) && !s![id + "Cli"]).map(({ id, short: n }) => <React.Fragment key={id}>{notInstalled(n)}</React.Fragment>)}
      {!agents && fail("daemon-unavailable")}
      {notes.pick?.error && fail(notes.pick.error, notes.pick.detail)}
    </>
  } else if (key === "agents") {
    title = "Sign in to an agent"
    const shown = picked || (all.some(({ id }) => s![id + "Cli"] || s![id]) ? on : all.map(({ id }) => id))
    body = <>
      <p className="text-xs text-muted-foreground">Chats need at least one agent signed in. Sign in starts the agent's own sign-in.</p>
      {all.filter(({ id }) => shown.includes(id)).map((agent) => {
        const a = agent.id, info = notes[a]
        const stale = setupStore.expired() === a, signedIn = !!s![a] && !stale
        return (
          <AgentSignIn key={a} slot="wiz-agent" agent={agent} signedIn={signedIn} expired={stale} login={login[a]} busy={busy} code={code} setCode={setCode}
            onSignIn={(what) => signIn(what, a)} info={info?.info}>
            {agent.signIn === "external" && !s![a + "Cli"] && notInstalled(agent.short)}
            {desk && s![a + "Cli"] && !signedIn && !login[a]?.running && agent.signIn !== "external" && <div className="flex items-center gap-2">
              <span className="flex-1 text-xs text-muted-foreground">Or sign in with {agent.short}'s own command in a P9 terminal.</span>
              <Button size="sm" variant="outline" aria-label={"Run " + agent.short + "'s sign-in in a terminal"} disabled={busy}
                onClick={() => inTerminal(a, () => p9().chat("agentTerminal", { agent: a, action: "login" }), "Sign in to " + agent.short, "Follow what " + agent.short + " prints, then close this and Retry:")}>Sign in in a terminal</Button>
            </div>}
            {info?.error && fail(info.error, info.detail)}
          </AgentSignIn>
        )
      })}
    </>
  } else if (key === "terminal") {
    // What P9 cannot carry: the reason first, then why it needs the admin password, then the command. In the desktop app on
    // its own computer the password field and Install run it; on a remote, the remote shows its command and asks there.
    const admin = (s!.dependencies || []).filter((x: any) => x.admin), ours = (id: string) => ["tmux", "ssh"].includes(id)
    const here = !!p9()?.adminInstall && mode !== "server", there = !!p9()?.remoteDeps && mode === "server"
    title = admin.length ? "Admin password required" : "Terminal"
    body = admin.length ? <>
      {admin.map((x: any) => {
        const n = ADMIN_NAMES[x.id] || x.id, info = notes[x.id]
        return (
          <div key={x.id} data-slot="wiz-admin" data-admin={x.id} className="flex flex-col gap-2">
            <Row name={n} note={x.why}><Yes ok={false} good="" bad="Not installed" /></Row>
            <p className="text-xs text-muted-foreground">Everything else P9 needs comes with it or goes into your own folders. This one goes into the system itself, and only an admin can change that, so {there ? "the remote asks for your admin password there" : "your computer asks for your password"}.</p>
            {x.command && here && ours(x.id) ? <>
              <code className="font-mono text-xs" data-slot="wiz-command">{x.command}</code>
              {password(x.id, "Admin password for your account on this computer", () => adminInstall(x.id))}
              <p className="text-xs text-muted-foreground">P9 runs the command above as admin with it. It goes once to sudo on this computer; never saved, never shown in any log.</p>
            </> : there && ours(x.id) ? null : x.command ? <>
              <div className="flex items-center gap-2">
                {/* The desktop types only ssh's command into a P9 terminal; any other is copied. */}
                <code className="flex-1 font-mono text-xs" data-slot="wiz-command">{x.command}</code>
                {desk && x.id === "ssh" ? <Button size="sm" variant="outline" aria-label={"Run the " + n + " command in a terminal"} disabled={busy}
                  onClick={() => inTerminal(x.id, () => p9().chat("adminTerminal", { id: x.id }), "Install " + n, "Read it, press Enter, then type your password there:")}>Run in a terminal</Button>
                  : <Button size="sm" variant="outline" aria-label={"Copy the " + n + " command"} onClick={() => navigator.clipboard?.writeText(x.command).then(() => note(x.id, { info: "Copied." }), () => {})}>Copy</Button>}
              </div>
              <p className="text-xs text-muted-foreground">{x.id === "tmux" ? "P9's terminals need tmux, so run it in your own terminal app, then Retry." : desk && x.id === "ssh" ? "Types it into a P9 terminal. Read it, press Enter, then type your password there." : "Run it in your own terminal app and type your password there, then Retry."}</p>
            </> : <p className="text-xs text-muted-foreground">Install it with your system's package manager, then Retry.</p>}
            {info?.info && <p className="text-xs text-success">{info.info}</p>}
            {info?.error && fail(info.error, info.detail, false)}
          </div>
        )
      })}
      {there && admin.some((x: any) => ours(x.id)) && (remoteCommand ? <>
        <code className="font-mono text-xs" data-slot="wiz-command">{remoteCommand}</code>
        {password("rdeps", "Admin password for your account on this remote", remoteInstall)}
        <p className="text-xs text-muted-foreground">P9 runs the command above there as admin with it. Never saved, never shown in any log.</p>
      </> : <>
        <div><Button size="sm" disabled={busy} onClick={remoteCheck}>Install with admin password</Button></div>
        <p className="text-xs text-muted-foreground">P9 asks for your admin password on this remote and shows the command it runs there. Never saved, never shown in any log.</p>
      </>)}
      {notes.rdeps?.error && fail(notes.rdeps.error, notes.rdeps.detail, false)}
      <div><Button variant="outline" size="sm" disabled={busy} onClick={() => { setNotes({}); void refresh() }}>Retry</Button></div>
    </> : <>
      <Row name="tmux" note="The terminal dock runs real shells in tmux."><Yes ok={!!s!.tmux} good="Found" bad="Not found" /></Row>
      {!s!.tmux && fail("tmux-not-found")}
    </>
  } else if (key === "you") {
    title = "You"
    body = (<>
      <Row name="Your name" note={'Cards waiting on you put this name after "needs". Empty: no name.'}>
        <Input aria-label="Your name" className="w-48" maxLength={40} autoComplete="off" spellCheck={false} disabled={!saved}
          value={name ?? saved?.name ?? ""} onChange={(e) => setName(e.target.value)} onBlur={keepName} />
      </Row>
      {ping?.address && <Box title="Send a usage ping" on={ping.on} busy={false} note={PING_NOTE} change={(on) => p9().ping(on).then(setPing, () => {})} />}
    </>
    )
  } else {
    const rows = rowsOf(s!)
    title = rows.some((r) => !r.done) ? "Almost there" : "You are set"
    body = <>
      {rows.map((r) => <Row key={r.k} name={r.name[0].toUpperCase() + r.name.slice(1)}><Yes ok={r.done} good="Done" bad="Not done yet" /></Row>)}
      <React.Suspense fallback={null}><AddFromSetup /></React.Suspense>
      <p className="text-xs text-muted-foreground">Settings → Setup opens this again.</p>
    </>
  }
  const last = key === "done"
  const leave = () => { keepName(); close() }
  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) leave() }}>
      <DialogContent data-slot="setup-wizard" data-step={key} showCloseButton={false} initialFocus={only ? startButton : undefined} className="sm:max-w-lg">
        <DialogTitle>{title}</DialogTitle>
        <DialogDescription className="text-xs">{only ? (s?.writable ? "P9 is ready. " : "") + "Your agents work in this folder." : `Step ${i + 1} of ${STEPS.length}`}</DialogDescription>
        <div className="flex flex-col gap-2">{body}</div>
        {only ? <DialogFooter><Button ref={startButton} disabled={busy} onClick={leave}>Start</Button></DialogFooter> : <DialogFooter>
          {i > 0 && <Button variant="outline" onClick={() => { keepName(); go(i - 1) }}>Back</Button>}
          <span className="flex-1" />
          {last ? <Button variant="outline" onClick={leave}>Close</Button>
            : <Button variant="outline" onClick={() => { skipSetup(); leave() }}>Skip</Button>}
          {key === "pick" ? <>
            {!on.length && <span className="text-xs text-muted-foreground">Pick one to go on, or Skip.</span>}
            <Button disabled={busy || !on.length} onClick={install}>{notes.pick?.error ? "Continue without it" : "Continue"}</Button>
          </> : key === "agents" && !(s && (setupDone(s) as Record<string, boolean>).agents) ? <>
            <span className="text-xs text-muted-foreground">Sign in to one to go on, or Skip.</span>
            <Button disabled>Next</Button>
          </> : !last && <Button onClick={() => { keepName(); go(i + 1) }}>{key !== "welcome" ? "Next" : p9()?.server && !noLocal() ? "Set up this computer" : "Start"}</Button>}
        </DialogFooter>}
      </DialogContent>
      {term && <React.Suspense fallback={null}><MacroOutput out={term} phone={false} close={() => { setTerm(null); if (termFor.current === setupStore.expired()) clearExpired(); void refresh() }} /></React.Suspense>}
    </Dialog>
  )
}
