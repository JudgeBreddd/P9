// The PR view's Checks tab with its own read (pr-checks.mjs): each check, a GitHub Actions check's log as plain text, and
// Run again after a question. It reads the list again while something runs and the tab is showing.
import * as React from "react"
import { CircleCheck, CircleMinus, CircleX, ExternalLink } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Spinner } from "@/components/ui/spinner"
import { toast } from "@/components/ui/toast"
import { cn } from "@/lib/utils"
import { FLAT, UNDER } from "./view-frame"
import { TAP, TAPS } from "./github-review"

/** job: a GitHub Actions check, whose log opens here and which can run again. */
export type Check = { name: string; state: string; url?: string | null; seconds?: number | null; job?: number; run?: number }
// errors: the server marks the first 500.
type Log = { job: number; step: string | null; text: string; errors: number[]; left: number }
export type ChecksAnswer = { status?: number; body?: { repo?: string; head?: string; checks?: Check[]; missing?: number; started?: number[]; refused?: { names: string[]; error: string; output: string }[]; error?: string; output?: string } & Partial<Log> }

const WHY: Record<string, string> = {
  "check-running": "The log is ready when this check finishes.",
  "check-skipped": "This check was skipped, so it has no log.",
  "log-gone": "GitHub has no log for this check that P9 can read. GitHub deletes logs after a while.",
  "log-too-long": "This log is too long to show here. Open on GitHub shows it.",
  "check-gone": "GitHub no longer has this check.",
  "not-in-this-one": "This check is not on this pull request’s commits any more.",
  "check-not-failed": "GitHub no longer shows it as failed, so nothing was started.",
  "github-link-changed": "The project’s GitHub link changed. Close this and open it again.",
  "github-reference-unavailable": "GitHub could not find this, or the current login cannot read it.",
  "gh-missing": "The GitHub CLI (gh) is not installed on the machine running P9.",
  "gh-signed-out": "GitHub is signed out on the machine running P9: run gh auth login there.",
  "again-unknown": "GitHub did not say whether it started. Look at the list before you press it again.",
  "outcome-unknown": "P9 did not say whether it started. Look at the list before you press it again.",
  busy: "Another Run again here is still going.",
}
const reason = (r: ChecksAnswer) => { const e = r.body?.error ?? ""; return e === "github-refused" ? `GitHub refused it: ${(r.body?.output ?? "").trim().slice(0, 300) || "no reason given"}` : WHY[e] ?? "GitHub did not answer." }
const took = (s?: number | null) => s == null ? "" : s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`
const FAILED = ["FAILURE", "ERROR", "TIMED_OUT", "CANCELLED", "ACTION_REQUIRED", "STARTUP_FAILURE"], QUIET = ["SKIPPED", "NEUTRAL", "STALE"]
const running = (c: Check) => c.state !== "SUCCESS" && !FAILED.includes(c.state) && !QUIET.includes(c.state)
const canRun = (c: Check) => !!c.job && FAILED.includes(c.state) && c.state !== "ACTION_REQUIRED"
const EVERY = 15000, SOON = 120000 // how often a running check is read; how long GitHub may take to show a new run

// Colour by the look's rule: green passed, red failed, plain running or skipped.
function CheckIcon({ state }: { state: string }) {
  const c = "size-4 shrink-0"
  if (state === "SUCCESS") return <CircleCheck aria-label="passed" className={cn(c, "text-success")} />
  if (FAILED.includes(state)) return <CircleX aria-label="failed" className={cn(c, "text-destructive")} />
  if (QUIET.includes(state)) return <CircleMinus aria-label="skipped" className={cn(c, "text-muted-foreground")} />
  return <Spinner aria-label="running" className={cn(c, "text-muted-foreground")} />
}

// Text only: React escapes it, and no address in it becomes a link. Lines between two errors are one piece, so a long log stays light.
// presses: how often the next error was asked for; it goes round.
function LogText({ log, presses }: { log: Log; presses: number }) {
  const at = log.errors.length ? presses % log.errors.length : 0
  const box = React.useRef<HTMLPreElement>(null)
  React.useEffect(() => { const e = box.current; (e?.querySelectorAll("[data-error]")[at] ?? e?.lastElementChild)?.scrollIntoView({ block: log.errors.length ? "center" : "end" }) }, [log, at, presses])
  const parts = React.useMemo(() => {
    const lines = log.text.split("\n"), out: { error: boolean; text: string }[] = []
    let from = 0
    for (const i of [...log.errors, lines.length]) {
      if (i > from) out.push({ error: false, text: lines.slice(from, i).join("\n") })
      if (i < lines.length) out.push({ error: true, text: lines[i] })
      from = i + 1
    }
    return out
  }, [log])
  let n = -1
  return <pre ref={box} data-slot="check-log" className={cn("rounded-lg border border-border bg-muted/20 p-2 font-mono text-xs whitespace-pre-wrap wrap-anywhere", FLAT)}>{parts.map((p, i) => {
    if (p.error) n++
    return <span key={i} data-error={p.error ? "" : undefined} className={cn("block", p.error && "bg-destructive/10 text-destructive", p.error && n === at && "ring-1 ring-destructive ring-inset")}>{p.text}</span>
  })}</pre>
}

export function GithubChecks({ head, checks, call, stamp, showing, refresh, openLink }: {
  /** The commit the view shows, and its checks as the view read them: what shows when this tab's own read is not there. */
  head: string
  checks: Check[] | null
  /** Nothing: the list. A job: its log. An act: Run again. */
  call: (ask?: { job?: number; whole?: true; act?: object }) => Promise<ChecksAnswer>
  /** A new number reads it again. */
  stamp: number
  showing: boolean
  /** Reads the pull request again: newer commits came. */
  refresh: () => void
  openLink: (url: string) => void
}) {
  const [answer, setAnswer] = React.useState<ChecksAnswer | null>(null)
  const [failed, setFailed] = React.useState<ChecksAnswer | null>(null)
  const [moved, setMoved] = React.useState(false)
  const [again, setAgain] = React.useState<Record<number, number>>({})
  const [asking, setAsking] = React.useState<number | "all" | null>(null)
  const [sending, setSending] = React.useState(false)
  const [error, setError] = React.useState("")
  const [open, setOpen] = React.useState<{ check: Check; whole: boolean } | null>(null)
  const [log, setLog] = React.useState<ChecksAnswer | null>(null)
  const [presses, setPresses] = React.useState(0)
  const [tries, setTries] = React.useState(0)
  const callRef = React.useRef(call), headRef = React.useRef(head), up = React.useRef(true), reads = React.useRef(0)
  callRef.current = call; headRef.current = head
  React.useEffect(() => { up.current = true; return () => { up.current = false } }, [])
  const load = async () => {
    const mine = ++reads.current, r = await callRef.current().catch(() => ({}) as ChecksAnswer)
    if (!up.current || mine !== reads.current) return
    setFailed(r.status === 200 ? null : r)
    if (r.status !== 200) { setTries((n) => n + 1); return }
    setMoved(!!headRef.current && r.body?.head !== headRef.current)
    if (r.body?.head === headRef.current) setAnswer(r) // another commit's checks are never shown as this one's
    setTries((n) => n + 1)
  }
  React.useEffect(() => { if (showing) void load() }, [showing, stamp, head]) // eslint-disable-line react-hooks/exhaustive-deps
  const v = answer?.body?.head === head ? answer.body : null
  // A check just started again shows as running until GitHub lists its new run in place of the old one.
  const list = (v?.checks ?? checks)?.map((c) => c.job && Date.now() - (again[c.job] ?? 0) < SOON ? { ...c, state: "QUEUED", seconds: null } : c)
  const wait = showing && !moved && !!v && !!list?.some(running)
  React.useEffect(() => {
    if (!wait) return
    const timer = setTimeout(() => { if (document.hidden) setTries((n) => n + 1); else void load() }, EVERY)
    return () => clearTimeout(timer)
  }, [wait, tries]) // eslint-disable-line react-hooks/exhaustive-deps

  const job = open?.check.job, state = list?.find((c) => c.job === job)?.state ?? open?.check.state
  const readLog = async (on: () => boolean) => {
    setLog(null); setPresses(0)
    const r = await callRef.current({ job, ...(open?.whole && { whole: true }) }).catch(() => ({}) as ChecksAnswer)
    if (on()) setLog(r)
  }
  React.useEffect(() => { if (!job) return; let on = true; void readLog(() => on); return () => { on = false } }, [job, open?.whole, state]) // eslint-disable-line react-hooks/exhaustive-deps

  const run = async (what: number | "all") => {
    setSending(true); setError("")
    const all = list?.filter(canRun) ?? []
    const r = await call({ act: { ...(what === "all" ? { act: "again-failed" } : { act: "again", job: what }), repo: v?.repo, head } }).catch(() => ({}) as ChecksAnswer)
    const partly = (r.body?.refused ?? []).map((x) => `${x.names.join(", ")}${x.error === "github-refused" ? " did not start." : ":"} ${reason({ body: x })}`).join(" ")
    if (!up.current) { if (r.status !== 200 || partly) toast.add({ title: "Run again did not go through", description: partly || reason(r), type: "error" }); return }
    setSending(false); setAsking(null)
    if (r.body?.error === "pr-moved") { setMoved(true); return }
    setError(r.status === 200 ? partly : reason(r))
    if (r.status === 200) {
      const now = Date.now(), started = what === "all" ? r.body?.started ?? all.map((c) => c.job!) : [what]
      setAgain((a) => ({ ...a, ...Object.fromEntries(started.map((j) => [j, now])) })); setOpen(null)
    }
    void load()
  }
  const confirmAgain = (what: number | "all", many: string) => <section aria-label="Confirm Run again" className={cn("my-1.5 flex flex-col gap-2 rounded-lg border border-border p-3", FLAT)}>
    <p className="wrap-anywhere">Run {many} again on <b>{v?.repo}</b>? Checks that depend on {what === "all" ? "them" : "it"} run again too. This uses CI minutes.</p>
    <div className={cn("flex gap-2", TAPS)}>
      <Button type="button" size="sm" disabled={sending} onClick={() => void run(what)}>{sending ? "Starting…" : "Run again"}</Button>
      <Button type="button" variant="ghost" size="sm" disabled={sending} onClick={() => setAsking(null)}>Cancel</Button>
    </div>
  </section>
  const button = (c: Check) => !!v && !moved && canRun(c) && <Button type="button" variant="outline" size="xs" className={TAP} disabled={sending} onClick={() => { setError(""); setAsking(c.job!) }}>Run again</Button>
  const bad = list?.filter(canRun) ?? []
  // A P9 too old for this read has no such route: the list alone, with GitHub's own links.
  const tooOld = failed?.body?.error === "daemon-outdated" || (failed?.status === 404 && !failed.body?.error)
  const notes = <>
    {(moved || (!head && !failed && tries > 0)) && <div role="alert" className="mb-2 flex flex-wrap items-center gap-2 text-destructive"><span>{moved ? "New commits were pushed, so these checks are for an older one." : "The pull request could not be read in full, so logs and Run again are not available here."}</span>
      <Button type="button" variant="outline" size="xs" className={TAP} onClick={refresh}>Refresh</Button></div>}
    {failed && !tooOld && <div role="alert" className="mb-2 flex flex-wrap items-center gap-2 text-xs text-destructive"><span>{reason(failed)} {v ? "This list may be out of date." : "Logs and Run again are not available here."}</span>
      <Button type="button" variant="outline" size="xs" className={TAP} onClick={() => void load()}>Retry</Button></div>}
    {error && <p role="alert" data-slot="checks-error" className="mb-2 text-destructive wrap-anywhere">{error}</p>}
  </>

  if (open) {
    const c = { ...open.check, state: state ?? open.check.state }, l = log?.status === 200 ? log.body as Log : null
    return <div data-slot="github-check" className="flex flex-col gap-2">
      <div className={cn("sticky top-0 z-10 flex flex-wrap items-center gap-2 rounded-lg bg-popover p-1.5", UNDER, TAPS)}>
        <Button type="button" variant="ghost" size="xs" onClick={() => { setOpen(null); setAsking(null) }}>All checks</Button>
        <span className="flex min-w-0 items-center gap-2"><CheckIcon state={c.state} /><b className="font-medium wrap-anywhere">{c.name}</b></span>
        {!!l?.errors.length && <Button type="button" variant="outline" size="xs" onClick={() => setPresses((n) => n + 1)}>{l.errors.length === 1 ? "To the error" : `Next error (${presses % l.errors.length + 1} of ${l.errors.length < 500 ? "" : "the first "}${l.errors.length})`}</Button>}
        {(l?.step || l?.left || open.whole) && <Button type="button" variant="outline" size="xs" onClick={() => setOpen({ ...open, whole: !open.whole })}>{!open.whole ? "Full log" : FAILED.includes(c.state) ? "Failed step only" : "Shorter log"}</Button>}
        {asking === null && button(c)}
        {c.url && <Button type="button" variant="ghost" size="xs" onClick={() => openLink(c.url!)}>Open on GitHub<ExternalLink /></Button>}
      </div>
      {notes}
      {asking === c.job && confirmAgain(c.job!, c.name)}
      {!log ? <p role="status">Reading the log…</p> : !l ? <div className="flex flex-col items-start gap-2">
        <p role="status">{reason(log)}</p>
        {!["check-running", "check-skipped", "log-too-long"].includes(log.body?.error ?? "") && <Button type="button" variant="outline" size="sm" className={TAP} onClick={() => void readLog(() => up.current)}>Retry</Button>}
      </div> : <>
        <p data-slot="check-log-what" className="text-xs text-muted-foreground wrap-anywhere">{l.step ? <>The step that failed: <b className="font-medium text-foreground">{l.step}</b>.</> : open.whole ? "The full log." : "This check’s log."}
          {l.left > 0 && ` The first ${l.left.toLocaleString("en-US")} lines are left out. ${open.whole ? "Open on GitHub shows them." : "Full log shows more."}`}</p>
        {l.text.trim() ? <LogText log={l} presses={presses} /> : <p className="text-muted-foreground">The log is empty.</p>}
      </>}
    </div>
  }
  return <div data-slot="github-checks" className="pointer-coarse:pt-1">
    {notes}
    {!!v && !moved && bad.length > 0 && asking !== "all" && <Button type="button" variant="outline" size="sm" className={cn("mb-1", TAP)} disabled={sending} onClick={() => { setError(""); setAsking("all") }}>Run all failed ({bad.length})</Button>}
    {asking === "all" && confirmAgain("all", bad.length === 1 ? "the failed check" : `the ${bad.length} failed checks`)}
    {!list ? <p className="text-muted-foreground">Checks unavailable.</p> : !list.length ? <p className="text-muted-foreground">No checks.</p>
      : <ul className="flex flex-col">{list.map((c, i) => <li key={`${c.name}-${i}`} data-check={c.name} className="border-b border-border/60 py-1.5">
        <div className="flex items-center gap-2">
          <CheckIcon state={c.state} /><span className="min-w-0 flex-1 truncate">{c.name}</span>
          <span className="font-mono text-xs tabular-nums text-muted-foreground">{took(c.seconds)}</span>
          {button(c)}
          {v && c.job ? <Button type="button" variant="ghost" size="xs" className={TAP} onClick={() => { setAsking(null); setError(""); setOpen({ check: c, whole: false }) }}>Log</Button>
            : c.url && <Button type="button" variant="ghost" size="xs" className={TAP} onClick={() => openLink(c.url!)}>Log<ExternalLink /></Button>}
        </div>
        {asking === c.job && c.job && confirmAgain(c.job, c.name)}
      </li>)}</ul>}
    {!!v?.missing && <p className="pt-2 text-xs text-muted-foreground">{v.missing} more not shown. Open on GitHub shows them.</p>}
  </div>
}
