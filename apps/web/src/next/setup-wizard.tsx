// The setup wizard on /next (the old screen's setup-wizard.mjs and settings-view.mjs welcome/wizRefresh), loaded on its
// first open by setup-open.tsx: welcome, the workspace folder (Change the folder), your name and done, in the old words.
// It starts on the first check that fails, re-reads /setup every 10 s while one does, and each failure says its cause,
// its fix and Retry (WIZ_ERR).
import * as React from "react"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { WIZ_ERR, setupDone } from "../wiz-err.mjs"
import { cleanName, save, settings } from "./settings"
import { loadSetup, rowsOf, setupStore, skipSetup, type Setup } from "./setup-open"

const p9 = () => (window as any).p9
const STEPS = ["welcome", "workspace", "you", "done"] as const
type Note = { error: string; detail?: string } | null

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
  const [note, setNote] = React.useState<Note>(null)
  const saved = React.useSyncExternalStore(settings.subscribe, settings.get)
  const [name, setName] = React.useState<string | null>(null)
  const refresh = React.useCallback(async () => { const r = await loadSetup(); setS(r); setupStore.set(r); return r }, [])
  // Each open: read /setup, then start on the first step whose check fails.
  React.useEffect(() => {
    if (!open) return
    setNote(null); setName(null)
    void refresh().then((r) => { const d = r && (setupDone(r) as Record<string, boolean>); setI(Math.max(0, d ? STEPS.findIndex((k) => d[k] === false) : 0)) })
  }, [open, refresh])
  const failing = !s || rowsOf(s).some((r) => !r.done)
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
        <Button variant="outline" size="sm" className="self-start" disabled={busy} onClick={() => { setNote(null); void refresh() }}>Retry</Button>
      </div>
    )
  }
  const change = async () => {
    setBusy(true)
    const r = await p9().workspaceChange().catch(() => ({ error: "daemon-unavailable" }))
    setBusy(false)
    setNote(r?.error ? r : null)
    void refresh()
  }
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
      {note?.error && fail(note.error, note.detail)}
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
      <DialogContent data-slot="setup-wizard" data-step={key} className="sm:max-w-lg">
        <DialogTitle>{title}</DialogTitle>
        <DialogDescription className="text-xs">Step {i + 1} of {STEPS.length}</DialogDescription>
        <div className="flex flex-col gap-2">{body}</div>
        <DialogFooter>
          {i > 0 && <Button variant="outline" onClick={() => { keepName(); setI(i - 1) }}>Back</Button>}
          <span className="flex-1" />
          {last ? <Button variant="outline" onClick={leave}>Close</Button>
            : <Button variant="outline" onClick={() => { skipSetup(); leave() }}>Skip</Button>}
          {!last && <Button onClick={() => { keepName(); setI(i + 1) }}>{key === "welcome" ? "Start" : "Next"}</Button>}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
