// A started sprint's page on /next (the old screen's Sprint View, sprint-view.mjs statusHtml): where it stands, its chats,
// its plan, Close sprint, and once closed its record with the folder copy's yes. It draws one answer, GET /sprints/<id>/status,
// what sprint_status gives an agent; the words are sprint-view-rules.mjs's, shared with the old screen. Read again every
// 5 s while shown, once when closed (a closed record does not change). The merge switch and Pause or Resume are Sprint
// Setup's (sprint-setup.tsx), drawn from the same answer (this route adds paused to it). Its roles, files and Start again
// are its Setup (onSetup); each chat's Details and Clean up worker folders stay on the old screen for now. NextApp loads it
// lazily; the desktop only, as the daemon serves these routes to the desktop alone.
import * as React from "react"
import { ChevronLeftIcon } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from "@/components/ui/dialog"
import { liveCall } from "../live-call.mjs"
import { SprintControls, type Sprint } from "./sprint-setup"
import { CHANGE, CLOSE_ASK, CLOSE_TITLE, applySaid, byPhase, closeSaid, closedLine, copyAsk, ctxPct, facts, itemTag, phaseText, stands, tally, unnamedText, usedText } from "../sprint-view-rules.mjs"

type Answer = { status?: number; body?: any }
type Item = { id: string; text: string; role?: string; ticked?: boolean; phase?: number; review?: { state: string; fixes?: number } }

const p9 = () => (window as any).p9
// Writes carry an operation ID and are asked again under it when unsure (live-call.mjs); the read is a plain call.
const call = (action: string, body: object): Promise<Answer> =>
  liveCall((a: string, b: object) => p9().chat(a, b), action, body).then((x: { r: Answer }) => x.r, () => ({}))
const READ_MS = 5000

// done of total as a ring; none drawn while there is nothing to count.
function Ring({ done, total, label, big }: { done: number; total: number; label: string; big?: boolean }) {
  const r = 16, around = 2 * Math.PI * r
  return (
    <span role="img" aria-label={label} className={"relative inline-flex shrink-0 items-center justify-center " + (big ? "size-16" : "size-10")}>
      <svg viewBox="0 0 40 40" className="absolute inset-0 size-full -rotate-90 text-primary" aria-hidden="true">
        <circle cx="20" cy="20" r={r} fill="none" stroke="currentColor" strokeOpacity="0.18" strokeWidth="4" />
        {done > 0 && total > 0 && <circle cx="20" cy="20" r={r} fill="none" stroke="currentColor" strokeWidth="4" strokeLinecap="round" strokeDasharray={`${around * Math.min(1, done / total)} ${around}`} />}
      </svg>
      <b className={"tabular-nums " + (big ? "text-sm" : "text-xs")}>{done}/{total}</b>
    </span>
  )
}
const heading = (text: string) => <h3 className="text-xs font-medium tracking-wide text-muted-foreground uppercase">{text}</h3>
const pill = (text: string) => <span className="shrink-0 rounded-sm border border-border px-1.5 text-xs text-muted-foreground">{text}</span>

export default function SprintPage({ lead, project, onBack, onOpenChat, onSetup, onOld, onScripts }: {
  lead: string
  project: string // the project's name, for the way back
  onBack: () => void
  onOpenChat: (id: string) => void
  onSetup: () => void // its Sprint Setup, in this place
  onOld?: () => void // the old screen, for each chat's Details; missing where there is no old screen to switch to
  onScripts?: () => void
}) {
  const [s, setS] = React.useState<any>(null)
  const [err, setErr] = React.useState("")
  const [asking, setAsking] = React.useState(false)
  const [busy, setBusy] = React.useState(false)
  const [said, setSaid] = React.useState("")
  const n = React.useRef(0)

  const read = React.useCallback(async () => {
    const mine = ++n.current
    const r: Answer = await p9().chat("sprintStatus", { sprint: lead }).catch(() => ({}))
    if (mine !== n.current) return
    if (r.status === 200) { setS(r.body); setErr("") } else setErr(r.body?.detail || r.body?.error || "P9 did not answer")
  }, [lead])
  // Read now, then every 5 s until its record says closed.
  const closed = !!s?.closed
  React.useEffect(() => {
    void read()
    if (closed) return
    const t = setInterval(() => void read(), READ_MS)
    return () => clearInterval(t)
  }, [read, closed])
  React.useEffect(() => () => { n.current++ }, [])

  // One press: busy while out, its answer said beside it, then the status read again.
  const press = async (go: () => Promise<string>) => {
    if (busy) return
    setBusy(true); setSaid("")
    const text = await go()
    await read(); setBusy(false); setSaid(text)
  }
  const close = () => { setAsking(false); void press(async () => closeSaid(await call("closeSprint", { sprint: lead }))) }
  const ownerDone = (item: string) => press(async () => closeSaid(await call("ownerDone", { sprint: lead, item })))
  // The yes: exactly the change shown (its digest); the daemon checks yes and the digest again.
  const apply = (shown: string) => press(async () => applySaid(await Promise.resolve().then(() => p9().mission("sprintApply", { id: lead, shown })).catch((e: Error) => ({ body: { error: e?.message } }))))

  const t = s && tally(s), end = s?.closed, c = end && s.copy
  const row: Sprint | null = s && { lead, title: "", prep: false, paused: !!s.paused, merge: !!s.standing_merge, closed: end, files: [] }
  const itemRow = (i: Item) => (
    <li key={i.id} data-slot="sprint-item" data-review={i.review?.state ?? ""} className="flex items-start gap-2 px-2 py-1 text-sm">
      <span aria-hidden="true" className="text-muted-foreground">{i.ticked ? "☑" : "☐"}</span>
      <span className="min-w-0 flex-1 break-words">{i.text}</span>
      <span className="shrink-0 text-xs text-muted-foreground">{i.role ?? "no role"}</span>
      {pill(itemTag(i))}
    </li>
  )
  const list = (items: Item[]) => <ul className="flex flex-col">{items.map(itemRow)}</ul>
  const files = (paths: string[]) => paths.length ? <ul className="flex flex-col gap-0.5 text-xs">{paths.map((p) => <li key={p}><code className="font-mono break-all">{p}</code></li>)}</ul> : <p className="text-xs text-muted-foreground">None.</p>

  return (
    <div data-slot="sprint-page" className="mt-6 flex flex-col gap-6">
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1">
          <Button type="button" variant="ghost" size="xs" className="-ml-2 text-muted-foreground" title="Back to the project's page" onClick={onBack}><ChevronLeftIcon /> {project}</Button>
          <h1 className="truncate text-lg font-medium text-foreground">{end ? "Closed sprint" : "Sprint View"}{s?.sprint?.title ? ": " + s.sprint.title : ""}</h1>
          <p className="mt-1 text-sm text-muted-foreground">{end
            ? "This sprint is closed. Its record is first: what it built and its numbers, as they stood at Close; an agent reads the same with sprint_status."
            : "Where this sprint stands, read again every few seconds; an agent reads the same with sprint_status."}</p>
        </div>
        {!end && onScripts && <Button type="button" variant="ghost" size="sm" title="This sprint's scripts and your library: make one, remove one, keep one for other sprints, run an approved one." onClick={onScripts}>Sprint scripts</Button>}
        <Button type="button" variant="ghost" size="sm" title={end ? "Its files, read only." : "Its roles and files, and Start again."} onClick={onSetup}>{end ? "Files" : "Setup"}</Button>
        {onOld && <Button type="button" variant="ghost" size="sm" title="Each chat's Details and Clean up worker folders: on the old screen for now. P9 restarts; running chats carry on." onClick={onOld}>Details on the old screen</Button>}
      </div>

      {err && <p role="alert" className="text-sm text-destructive">{s ? "Not read again: " : "Not read: "}{err}.</p>}
      {!s ? (!err && <p role="status" className="text-sm text-muted-foreground">Reading the sprint…</p>) : <>
        <section aria-label="Where it stands" className="flex flex-wrap items-start gap-4">
          <Ring big done={t.dn} total={t.total} label={`${t.dn} of ${t.total} items ${t.doneWord}`} />
          <div className="flex min-w-0 flex-1 flex-col gap-1">
            <b data-slot="sprint-done" className="text-sm font-medium">{t.head}</b>
            <span className="text-xs text-muted-foreground">{t.line}</span>
            {phaseText(s) && <span data-slot="sprint-phase" className="text-xs">{phaseText(s)}</span>}
          </div>
          <dl className="grid w-full grid-cols-2 gap-x-4 gap-y-1 text-xs sm:grid-cols-3">
            {facts(s).map(([k, label, v]: string[]) => <div key={k}><dt className="text-muted-foreground">{label}</dt><dd data-fact={k} className="tabular-nums">{v}</dd></div>)}
          </dl>
        </section>

        {end ? <p data-slot="sprint-closed" className="text-sm text-muted-foreground">{closedLine(end)}</p> : (
          <div className="flex flex-wrap items-center gap-2">
            <Button type="button" variant="outline" size="sm" disabled={busy} title={CLOSE_TITLE} onClick={() => setAsking(true)}>{busy ? "Working…" : "Close sprint"}</Button>
            {row && <SprintControls sp={row} after={read} />}
            {said && <span role="status" data-slot="sprint-said" className="text-xs text-muted-foreground">{said}</span>}
          </div>
        )}

        {c && (
          <section aria-label="Your folder" data-copy={c.applied ? "applied" : c.refused ? "refused" : "waiting"} className="flex flex-col gap-2 rounded-md border border-border p-3">
            {heading("Your folder")}
            {c.unnamed > 0 && <p className="text-xs">{unnamedText(c)}</p>}
            {c.applied ? <>
              {(c.lines ?? []).map((l: string) => <p key={l} role="status" className="text-xs">{l}</p>)}
              {!c.pending && <>
                {heading("Written")}{files(c.written)}
                {c.rolledBack.length > 0 && <>{heading("Rolled back")}{files(c.rolledBack)}</>}
                {c.left.length > 0 && <>{heading("Left or failed")}{files(c.left.map((l: any) => `${l.path}: ${l.reason}`))}</>}
              </>}
            </> : c.refused ? <p role="status" className="text-sm">This sprint's change is not in your folder, and P9 cannot show it: {c.refused}.</p> : <>
              <p data-slot="copy-ask" className="text-sm">{copyAsk(c.source)}</p>
              {files(c.changes.map((x: any) => `${(CHANGE as Record<string, string>)[x.status] ?? x.status} ${x.path}`))}
              {(c.left ?? []).length > 0 && <>{heading("Not copied from your folder")}{files(c.left.map((l: any) => `${l.path}: ${l.reason}`))}</>}
              {c.changes.length > 0 && <>
                <p className="text-xs text-muted-foreground">A file changed since this was shown is refused.</p>
                <div className="flex items-center gap-2">
                  <Button type="button" size="sm" disabled={busy} onClick={() => apply(c.shown)}>{busy ? "Saving…" : "Yes, save to my folder"}</Button>
                  {said && <span role="status" data-slot="sprint-said" className="text-xs text-muted-foreground">{said}</span>}
                </div>
              </>}
            </>}
          </section>
        )}

        <section aria-label="Chats" className="flex flex-col gap-1">
          {heading("Chats")}
          {s.workers.length ? s.workers.map((w: any) => {
            const [st, word] = stands(w), q = w.work, pct = ctxPct(w.context)
            return (
              <Button key={w.chat} type="button" variant="ghost" data-slot="sprint-chat" data-status={st} title="Open this chat" className="h-auto justify-start gap-3 px-2 py-1.5 text-left font-normal" onClick={() => onOpenChat(w.chat)}>
                {q?.total ? <Ring done={q.done} total={q.total} label={`${q.done} of ${q.total} of its items ${t.doneWord}`} /> : <span aria-hidden="true" className="size-10 shrink-0" />}
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="truncate text-sm text-foreground">{w.key ?? w.title ?? ""}</span>
                  <span className="truncate text-xs text-muted-foreground">{[[w.model, w.effort].filter(Boolean).join(" · "), pct !== null && `context ${pct}%`, w.spent && usedText(w.spent)].filter(Boolean).join(" · ")}</span>
                  <span className="truncate text-xs">{w.task?.item ?? (q?.total ? (q.next ? "Next: " + q.next : q.next === null ? "All its items passed review" : "No item taken yet") : "No items in the plan for this role")}</span>
                </span>
                {pill(word)}
              </Button>
            )
          }) : <p className="px-2 text-sm text-muted-foreground">No chats yet.</p>}
        </section>

        {s.owner?.total > 0 && (
          <section aria-label="Your items" className="flex flex-col gap-1">
            <div className="flex items-center gap-2">{heading("Your items")}<Ring done={s.owner.done} total={s.owner.total} label={`${s.owner.done} of ${s.owner.total} of your items closed`} /></div>
            <ul className="flex flex-col">{s.owner.items.map((i: any) => (
              <li key={i.id} data-slot="owner-item" data-owner={i.done ? "closed" : "open"} className="flex items-center gap-2 px-2 py-1 text-sm">
                <span className="min-w-0 flex-1 break-words">{i.text}</span>
                {i.done ? pill("Closed by you") : end ? pill("Open at Close")
                  : <Button type="button" variant="ghost" size="xs" disabled={busy} title="Closes this item. It is yours: no review and no merge is involved, and the plan's box stays as it is." onClick={() => ownerDone(i.id)}>Close</Button>}
              </li>
            ))}</ul>
          </section>
        )}

        {t.plan.length > 0 && (
          <section aria-label="Plan" className="flex flex-col gap-1">
            {heading("Plan items")}
            {byPhase(s) ? <>
              {[...s.phases.map((p: any, k: number) => [p, t.plan.filter((i: Item) => i.phase === k)]), [null, t.plan.filter((i: Item) => i.phase == null)]]
                .filter(([p, is]: any) => p || is.length).map(([p, is]: any, k: number) => (
                  <div key={k} data-slot="sprint-phase-items" className="flex flex-col">
                    <h4 className="px-2 pt-2 text-sm font-medium">{p ? p.title : "Outside every phase"}</h4>
                    {is.length ? list(is) : <p className="px-2 text-xs text-muted-foreground">No items in this phase.</p>}
                    {typeof p?.text === "string" && (p.text || p.truncated) && (
                      <details className="px-2 text-xs">
                        <summary className="cursor-pointer text-muted-foreground">The phase in full</summary>
                        {p.text && <pre className="mt-1 font-mono whitespace-pre-wrap">{p.text}</pre>}
                        {p.truncated && <p className="text-muted-foreground">Cut at 4000 characters here; the rest is in sprint.md.</p>}
                      </details>
                    )}
                  </div>
                ))}
            </> : list(t.plan)}
          </section>
        )}
      </>}

      <Dialog open={asking} onOpenChange={setAsking}>
        <DialogContent className="sm:max-w-md">
          <DialogTitle>Close this sprint?</DialogTitle>
          <DialogDescription>{CLOSE_ASK}</DialogDescription>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setAsking(false)}>Cancel</Button>
            <Button type="button" variant="destructive" onClick={close}>Close sprint</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
