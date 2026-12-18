// A started sprint's page on /next (the old screen's Sprint View, sprint-view.mjs statusHtml): where it stands, its chats,
// its plan, Close sprint, and once closed its record with the folder copy's yes. It draws one answer, GET /sprints/<id>/status,
// what sprint_status gives an agent; the words are sprint-view-rules.mjs's, shared with the old screen. Read again every
// 5 s while shown, once when closed (a closed record does not change). The merge switch and Pause or Resume are Sprint
// Setup's (sprint-setup.tsx), drawn from the same answer (with its paused). Its roles, files and Start again
// are its Setup (onSetup). Each chat's Details, what you can do to it and its Model or effort are ChatRow's; Clean up worker
// folders is the header's. NextApp loads it lazily; the desktop only, as the daemon serves these routes to the desktop alone.
import * as React from "react"
import { ChevronLeftIcon } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from "@/components/ui/dialog"
import { Textarea } from "@/components/ui/textarea"
import { liveCall } from "../live-call.mjs"
import { copy } from "../helpers.mjs"
import { lastModels, lastPickers, pickerKind } from "../model-lists.mjs"
import { Pick } from "./settings"
import { SprintControls, type Sprint } from "./sprint-setup"
import { ACTS, CHANGE, CLOSE_ASK, CLOSE_TITLE, NO_EDITOR, NO_MOVE, STOPPED, actPress, applySaid, byPhase, cleanText, closeSaid, closedLine, copyAsk, ctxPct, facts, itemTag, lookFacts, lookItems, notesOf, phaseText, repickLists, repickPress, stands, tally, texted, unnamedText, usedText } from "../sprint-view-rules.mjs"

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
const muted = (text: string, slot?: string) => <p data-slot={slot} className="text-xs text-muted-foreground">{text}</p>

// One chat of the sprint: its row (a press opens it), then Details (what it reads, and what you can do to it with no lead in
// between) and Model or effort, as the old screen's worker window (sprint-view.mjs) with the same rules (sprint-view-rules.mjs).
// Its own state, so what is open, typed and answered stays across the 5 s re-reads. A closed sprint's chat: Details, read only.
function ChatRow({ w, s, end, doneWord, onOpenChat }: { w: any; s: any; end: boolean; doneWord: string; onOpenChat: (id: string) => void }) {
  const [open, setOpen] = React.useState(false)
  const [picking, setPicking] = React.useState(false)
  const [text, setText] = React.useState("")
  const [busy, setBusy] = React.useState(false)
  const [said, setSaid] = React.useState("")
  const [pick, setPick] = React.useState<{ model?: string; effort?: string }>({})
  const [rsaid, setRsaid] = React.useState("")
  const [st, word] = stands(w), q = w.work, pct = ctxPct(w.context), L = w.look, mine = lookItems(w, s) as string[][]
  const name = w.key ?? w.title ?? "this chat"
  // The chat's own call (the old screen's too); a throw answers as a refusal with its message.
  const go = (a: string, b: object): Promise<Answer> => p9().chat(a, { id: w.chat, ...b }).catch((e: Error) => ({ status: 0, body: { error: e?.message || String(e) } }))
  // While one press is out the others wait, so two answers never cross in the line beside them.
  const act = async (a: string) => {
    if (busy) return
    const t = text.trim()
    if (texted(a) && !t) return setSaid("Write a message first.")
    setBusy(true); setSaid("Sending…")
    const r = await actPress(a, t, notesOf(w), go)
    if (r.ok && texted(a)) setText("")
    setBusy(false); setSaid(r.said)
  }
  const lists = repickLists(w, { lastModels, lastPickers, pickerKind }) as { models: [string, string][]; effort: { id: string; choices: [string, string][] } | null }
  const model = pick.model ?? w.model ?? "", effort = pick.effort ?? w.effort ?? ""
  // A chat whose model or effort is not in the status answer shows that, rather than an empty picker.
  const orNone = (v: string, c: [string, string][]): [string, string][] => v ? c : [["", "Not reported"], ...c]
  // Only what was picked and differs from what it runs on is sent; the picks wait (busy) until it answers.
  const repick = async () => {
    if (busy) return
    const m = model !== (w.model ?? "") ? model : "", e = effort !== (w.effort ?? "") ? effort : ""
    setBusy(true); setRsaid(m || e ? "Sending…" : "")
    const r = await repickPress({ model: m, effort: e, effortId: lists.effort?.id, to: [lists.models.length && model, lists.effort && effort].filter(Boolean).join(" · ") }, go)
    if (r.ok) setPick({})
    setBusy(false); setRsaid(r.said)
  }
  const toggle = (on: boolean, set: (v: boolean) => void, label: string, title: string, slot: string) => (
    <Button type="button" variant="ghost" size="xs" data-slot={slot} aria-expanded={on} title={title} onClick={() => set(!on)}>{label}</Button>
  )
  return (
    <div data-slot="sprint-chat-row" data-chat={w.chat} className="flex flex-col gap-1">
      <div className="flex flex-wrap items-center gap-1">
        <Button type="button" variant="ghost" data-slot="sprint-chat" data-status={st} title="Open this chat" className="h-auto min-w-0 flex-1 basis-64 justify-start gap-3 px-2 py-1.5 text-left font-normal" onClick={() => onOpenChat(w.chat)}>
          {q?.total ? <Ring done={q.done} total={q.total} label={`${q.done} of ${q.total} of its items ${doneWord}`} /> : <span aria-hidden="true" className="size-10 shrink-0" />}
          <span className="flex min-w-0 flex-1 flex-col">
            <span className="truncate text-sm text-foreground">{w.key ?? w.title ?? ""}</span>
            <span className="truncate text-xs text-muted-foreground">{[[w.model, w.effort].filter(Boolean).join(" · "), pct !== null && `context ${pct}%`, w.spent && usedText(w.spent, w.budget)].filter(Boolean).join(" · ")}</span>
            <span className="truncate text-xs">{w.task?.item ?? (q?.total ? (q.next ? "Next: " + q.next : q.next === null ? "All its items passed review" : "No item taken yet") : "No items in the plan for this role")}</span>
          </span>
          {pill(word)}
        </Button>
        {toggle(open, setOpen, "Details", "Everything about this chat: role, folder, branch, items, notes, last reply" + (end ? "" : "; and what you can do to it"), "sprint-details")}
        {!end && toggle(picking, setPicking, "Model or effort", "Moves this chat to another model or effort from its next turn, with a message from you", "sprint-repick-btn")}
      </div>

      {picking && !end && (
        <div data-slot="sprint-repick" className="flex flex-wrap items-center gap-2 text-xs sm:ml-12">
          {lists.models.length || lists.effort ? <>
            {lists.models.length > 0 && <Pick label={`${name} model`} value={model} choices={orNone(model, lists.models)} off={busy} change={(v) => setPick((p) => ({ ...p, model: v }))} />}
            {lists.effort && <Pick label={`${name} effort`} value={effort} choices={orNone(effort, lists.effort.choices)} off={busy} change={(v) => setPick((p) => ({ ...p, effort: v }))} />}
            <Button type="button" variant="outline" size="xs" disabled={busy} onClick={() => void repick()}>Send with a message</Button>
          </> : <span className="text-muted-foreground">Start one chat of its agent first: its models and efforts are listed here after that.</span>}
          {rsaid && <span role="status" data-slot="repick-said" className="text-muted-foreground">{rsaid}</span>}
        </div>
      )}

      {open && (
        <div data-slot="sprint-look" className="flex flex-col gap-2 rounded-md border border-border p-3 text-xs sm:ml-12">
          <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
            {(lookFacts(w) as string[][]).map(([k, v]) => <React.Fragment key={k}><dt className="text-muted-foreground">{k}</dt><dd data-look={k} className="min-w-0 break-words">{v}</dd></React.Fragment>)}
          </dl>
          {heading("Its items")}
          {mine.length ? <ul className="flex flex-col gap-0.5">{mine.map(([id, t, tag]) => <li key={id} data-slot="look-item" className="flex items-start gap-2"><span className="min-w-0 flex-1 break-words">{t}</span>{pill(tag)}</li>)}</ul> : muted("No items in the plan for this role.")}
          <div className="flex flex-wrap items-baseline gap-2">{heading("Notes")}{L?.notes && <span className="font-mono text-muted-foreground">{L.notes.file}</span>}</div>
          {L?.notes?.tail.length ? <pre data-slot="look-notes" className="max-h-48 overflow-auto font-mono whitespace-pre-wrap">{L.notes.tail.join("\n")}</pre> : muted(L?.notes ? "The notes file is empty." : "No notes file.")}
          {heading("Last reply")}
          {L?.reply ? <pre data-slot="look-reply" className="max-h-48 overflow-auto font-mono whitespace-pre-wrap">{L.reply}</pre> : muted("No reply yet.")}
          {!end && <>
            {heading("Do")}
            <div data-slot="sprint-acts" className="flex flex-col gap-2">
              {w.state === "stopped" ? muted(STOPPED, "acts-stopped")
                : <Textarea data-acts-text rows={2} maxLength={20000} disabled={busy} value={text} onChange={(e) => setText(e.target.value)} aria-label={`Message or note to ${name}`} placeholder="A message or a note for this chat" />}
              <div className="flex flex-wrap gap-1">
                <Button type="button" variant="outline" size="xs" title="Opens this chat, as a press on its row does" onClick={() => onOpenChat(w.chat)}>Open chat</Button>
                {w.state !== "stopped" && (ACTS as string[][]).map(([a, label, title]) => <Button key={a} type="button" variant="outline" size="xs" data-act={a} disabled={busy} title={title} onClick={() => void act(a)}>{label}</Button>)}
                {w.folder && <Button type="button" variant="outline" size="xs" title="Copies its folder's path, to open it in your editor" onClick={(e) => void copy(w.folder, e.currentTarget)}>Copy path</Button>}
              </div>
              {w.folder && muted(NO_EDITOR)}
              {muted(NO_MOVE)}
              {said && <span role="status" data-slot="acts-said" className="text-muted-foreground">{said}</span>}
            </div>
          </>}
        </div>
      )}
    </div>
  )
}

export default function SprintPage({ lead, project, onBack, onOpenChat, onSetup, onScripts }: {
  lead: string
  project: string // the project's name, for the way back
  onBack: () => void
  onOpenChat: (id: string) => void
  onSetup: () => void // its Sprint Setup, in this place
  onScripts?: () => void
}) {
  const [s, setS] = React.useState<any>(null)
  const [err, setErr] = React.useState("")
  const [asking, setAsking] = React.useState(false)
  const [busy, setBusy] = React.useState(false)
  const [said, setSaid] = React.useState("")
  const [cleaning, setCleaning] = React.useState(false)
  const [cleaned, setCleaned] = React.useState("")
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
  // Clean up worker folders: what it removed and what it kept, and why each was kept; refused while a chat of it runs.
  const clean = async () => {
    setCleaning(true); setCleaned("")
    setCleaned(cleanText(await call("cleanSprint", { lead })))
    setCleaning(false)
  }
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
      <div className="flex flex-wrap items-start gap-3">
        <div className="min-w-0 flex-1 basis-64">
          <Button type="button" variant="ghost" size="xs" className="-ml-2 text-muted-foreground" title="Back to the project's page" onClick={onBack}><ChevronLeftIcon /> {project}</Button>
          <h1 className="truncate text-lg font-medium text-foreground">{end ? "Closed sprint" : "Sprint View"}{s?.sprint?.title ? ": " + s.sprint.title : ""}</h1>
          <p className="mt-1 text-sm text-muted-foreground">{end
            ? "This sprint is closed. Its record is first: what it built and its numbers, as they stood at Close; an agent reads the same with sprint_status."
            : "Where this sprint stands, read again every few seconds; an agent reads the same with sprint_status."}</p>
        </div>
        {!end && onScripts && <Button type="button" variant="ghost" size="sm" title="This sprint's scripts and your library: make one, remove one, keep one for other sprints, run an approved one." onClick={onScripts}>Sprint scripts</Button>}
        <Button type="button" variant="ghost" size="sm" title={end ? "Its files, read only." : "Its roles and files, and Start again."} onClick={onSetup}>{end ? "Files" : "Setup"}</Button>
        <Button type="button" variant="ghost" size="sm" disabled={cleaning} title="Removes this sprint's worker folders with nothing unsaved whose work is merged; the rest stay, each said with why." onClick={() => void clean()}>{cleaning ? "Cleaning…" : "Clean up worker folders"}</Button>
      </div>
      {cleaned && <p role="status" data-slot="sprint-cleaned" className="-mt-4 text-xs text-muted-foreground">{cleaned}</p>}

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
          {s.workers.length ? s.workers.map((w: any) => <ChatRow key={w.chat} w={w} s={s} end={!!end} doneWord={t.doneWord} onOpenChat={onOpenChat} />) : <p className="px-2 text-sm text-muted-foreground">No chats yet.</p>}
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
