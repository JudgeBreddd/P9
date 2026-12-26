// A live chat's scheduled prompts on /next: the old card's Scheduled list and its Schedule a prompt form
// in one dialog, opened from the clock beside the paperclip. NextApp loads it lazily. The words and checks are
// schedule-rules.mjs's, shared with the old card; the daemon keeps and sends them (schedules.mjs) and checks again.
// ScheduledSection is the same list on the Workspace card, as the old card's Scheduled rows; its Edit opens the dialog on that row.
import * as React from "react"
import { useCantKeep } from "./cant-keep"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Textarea } from "@/components/ui/textarea"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import { EVERY_MAX, TEXT_MAX, local, often, schedMeta, schedBody, when } from "../schedule-rules.mjs"
import { say } from "./say"
import { modes, LOOSE } from "../helpers.mjs"

type Answer = { status: number; body?: any }
type Sched = { id: string; text: string; by: "you" | "agent"; paused: boolean; chat: string; nextRun: string; everyMinutes?: number; last?: string; start?: { provider: string; mode?: string } }
export type ScheduleCalls = {
  schedules: (id: string) => Promise<Answer>
  saveSchedule: (id: string, schedule: object) => Promise<Answer>
  removeSchedule: (id: string, schedule: string, by: string) => Promise<Answer>
  startable: (chat?: string) => { id: string; name: string }[]
}
const why = (r: Answer) => r.body?.detail ?? r.body?.error ?? r.status
const STALE = 60000 // the card reads the list again this often, as the old card

// The list and its Pause or Remove, for the dialog and the card. removed: a row Remove took away.
function useScheds(chatId: string, calls: ScheduleCalls, removed?: (id: string) => void) {
  const [list, setList] = React.useState<Sched[] | null>(null)
  const [readErr, setReadErr] = React.useState(false)
  const [rowErr, setRowErr] = React.useState("")
  const [acting, setActing] = React.useState<string | null>(null) // the row whose Pause or Remove is out: its buttons are off
  const refresh = React.useCallback(async () => {
    const r = await calls.schedules(chatId), ok = r.status === 200 && Array.isArray(r.body?.schedules)
    // A failed read keeps the last list and says so, instead of looking like no schedules.
    setReadErr(!ok); if (ok) setList(r.body.schedules)
  }, [calls, chatId])
  React.useEffect(() => { void refresh() }, [refresh])
  const act = async (id: string, go: () => Promise<Answer>, fail: string) => {
    setRowErr(""); setActing(id); const r = await go()
    if (r.status !== 200) setRowErr(`${fail}: ${why(r)}.`)
    else if (fail === "Not removed") removed?.(id)
    await refresh(); setActing(null)
  }
  return { list, readErr, rowErr, acting, act, refresh }
}

function SchedRows({ chatId, calls, busy, edit, s }: { chatId: string; calls: ScheduleCalls; busy?: boolean; edit: (x: Sched) => void; s: ReturnType<typeof useScheds> }) {
  const { list, readErr, rowErr, acting, act } = s
  return (<>
    {readErr && <span className="text-xs text-muted-foreground">Couldn't read the scheduled prompts; the list may be out of date.</span>}
    <ul className="flex flex-col gap-1">
      {(list ?? []).map((x) => (
        <li key={x.id} data-slot="schedule-row" data-paused={x.paused} className="flex items-start gap-2 rounded-md border border-border px-2 py-1.5 text-sm">
          <span className="flex min-w-0 flex-1 flex-col">
            <b className="line-clamp-3 font-medium wrap-anywhere" title={x.text}>{x.text}</b>
            <span className="text-xs text-muted-foreground">{schedMeta(x, chatId)}</span>
            {x.last && <span className="truncate text-xs text-muted-foreground" title={x.last}>Last: {x.last.replace(/^\S+ /, "")}</span>}
          </span>
          <span className="flex shrink-0 gap-0.5">
            {x.by === "you" && <Button type="button" variant="ghost" size="xs" disabled={busy || acting === x.id} onClick={() => edit(x)}>Edit</Button>}
            <Button type="button" variant="ghost" size="xs" disabled={busy || acting === x.id} onClick={() => act(x.id, () => calls.saveSchedule(chatId, { id: x.id, by: x.by, paused: !x.paused }), "Not changed")}>{x.paused ? "Resume" : "Pause"}</Button>
            <Button type="button" variant="ghost" size="xs" disabled={busy || acting === x.id} onClick={() => act(x.id, () => calls.removeSchedule(chatId, x.id, x.by), "Not removed")}>Remove</Button>
          </span>
        </li>
      ))}
    </ul>
    {rowErr && <p role="alert" className="text-xs text-destructive">{rowErr}</p>}
  </>)
}

// The card's Scheduled rows; none: nothing (the clock beside the paperclip adds the first). stamp: read again when it
// changes (the dialog closed). edit: open the dialog on that row. add (a phone, whose clock is small and unnamed): the
// section always shows, with a named button that opens the dialog. pending (the card's Scheduled switched off): without
// add, shows only while one is not paused, and not for a failed read.
export function ScheduledSection({ chatId, calls, stamp, edit, add, pending, className }: { chatId: string; calls: ScheduleCalls; stamp: number; edit: (id: string) => void; add?: () => void; pending?: boolean; className?: string }) {
  const s = useScheds(chatId, calls), { refresh } = s
  const first = React.useRef(true)
  React.useEffect(() => { if (first.current) first.current = false; else void refresh() }, [stamp, refresh])
  React.useEffect(() => { const t = setInterval(() => void refresh(), STALE); return () => clearInterval(t) }, [refresh])
  if (!add && !(s.readErr && !pending) && !s.list?.some((x) => !pending || !x.paused)) return null
  return (
    <section aria-label="Scheduled" data-slot="workspace-scheduled" className={`flex flex-col gap-1.5 ${className ?? ""}`}>
      <span className="flex items-center justify-between px-0.5 text-xs font-medium uppercase tracking-wider text-muted-foreground">Scheduled
        {add && <Button type="button" variant="ghost" size="xs" className="normal-case tracking-normal" onClick={add}>Schedule a prompt</Button>}
      </span>
      <SchedRows chatId={chatId} calls={calls} edit={(x) => edit(x.id)} s={s} />
    </section>
  )
}

// chatId: the live chat; start: what was in the box (scheduled, the box is emptied by done(true)). A phone gets the same
// dialog: the daemon lets it set, change and remove them too (server.mjs).
// editing: the row to open on (the card's Edit), once the list is in.
export default function ScheduleDialog({ chatId, start, calls, close, editing }: { chatId: string; start: string; calls: ScheduleCalls; close: (sent: boolean) => void; editing?: string }) {
  const [edit, setEdit] = React.useState<Sched | null>(null)
  const [text, setText] = React.useState(start)
  useCantKeep(text !== (edit ? edit.text : start) ? "the scheduled prompt you are writing" : null)
  const [repeat, setRepeat] = React.useState(false)
  const [at, setAt] = React.useState(() => local(Date.now() + 3600000))
  const [every, setEvery] = React.useState("60")
  // A new chat each run, on this agent, in this mode ("": the agent's New chats start in, read when it runs).
  const agents = calls.startable(chatId), first = () => agents.find((a) => a.id === localStorage.getItem("p9-agent-last"))?.id ?? agents[0]?.id ?? ""
  const [fresh, setFresh] = React.useState(false)
  const [agent, setAgent] = React.useState(first)
  const [mode, setMode] = React.useState("")
  const [err, setErr] = React.useState("")
  // While a save is out the form is shut (fields off, Escape and outside clicks refused), as the old dialog.
  const [busy, setBusy] = React.useState(false)
  const editRef = React.useRef(edit); editRef.current = edit
  // An Edit form whose schedule was removed would save to one that is gone.
  const sc = useScheds(chatId, calls, (id) => { if (editRef.current?.id === id) pick(null) }), { list, readErr, refresh } = sc

  const pick = (x: Sched | null) => {
    setEdit(x); setErr(""); setText(x ? x.text : start); setRepeat(!!x?.everyMinutes)
    setAt(local(x && !x.everyMinutes ? x.nextRun : Date.now() + 3600000)); setEvery(String(x?.everyMinutes ?? 60))
    setFresh(!!x?.start); setAgent(x?.start?.provider ?? first()); setMode(x?.start?.mode ?? "")
  }
  const opened = React.useRef(false)
  React.useEffect(() => {
    const x = editing && !opened.current && list?.find((y) => y.id === editing)
    if (list && editing && !opened.current) { opened.current = true; if (!x) close(false) } // a row gone meanwhile: Edit does nothing, as the old card's
    if (x) pick(x)
  }, [list, editing]) // eslint-disable-line react-hooks/exhaustive-deps
  const submit = async () => {
    if (busy) return
    if (editing && !opened.current) return setErr("This prompt is still being read. Try again in a moment.") // Save would add a new one
    const { no, schedule } = schedBody({ x: edit, text, repeat, every, at, start: fresh && agent ? { provider: agent, ...(mode && { mode }) } : null })
    if (no) return setErr(no)
    setBusy(true)
    const r = await calls.saveSchedule(chatId, schedule!).finally(() => setBusy(false))
    if (r.status !== 200) return setErr(`Not saved: ${why(r)}.`)
    // The dialog closes and the box empties, so a notice says it went in (the old card showed the new row).
    if (!edit) return say({ kind: "schedule", txt: `Scheduled: ${repeat ? often(Number(every)) : `once · ${when(at)}`}.` }, true), close(true)
    pick(null); void refresh()
  }
  const change = <T,>(set: (v: T) => void) => (v: T) => { setErr(""); set(v) }

  return (
    <Dialog open onOpenChange={(o) => { if (!o && !busy) close(false) }}>
      <DialogContent data-slot="schedule-dialog" showCloseButton={false} className="max-h-[calc(100%-2rem)] overflow-y-auto sm:max-w-lg">
        {(readErr || !!list?.length) && (
          <section aria-label="Scheduled" className="flex flex-col gap-1.5">
            <span className="text-xs font-medium text-muted-foreground uppercase">Scheduled</span>
            <SchedRows chatId={chatId} calls={calls} busy={busy} edit={pick} s={sc} />
          </section>
        )}
        <form noValidate onSubmit={(e) => { e.preventDefault(); void submit() }} className="contents">
          <fieldset disabled={busy} className="flex min-w-0 flex-col gap-3">
            <DialogTitle>{edit ? "Edit scheduled prompt" : "Schedule a prompt"}</DialogTitle>
            <DialogDescription>{fresh ? "Each time, P9 starts a new chat in this chat's project and sends it as your message, as New chat does." : "P9 sends it to this chat as your message, after any turn that is running."} It goes while P9 runs, even with this window closed.</DialogDescription>
            <label className="flex flex-col gap-1 text-sm">Prompt
              <Textarea name="text" maxLength={TEXT_MAX} rows={4} autoFocus value={text} onChange={(e) => change(setText)(e.target.value)} />
            </label>
            <div className="flex flex-col gap-1 text-sm">
              <span>Goes to</span>
              <ToggleGroup aria-label="Goes to" size="sm" variant="outline" value={[fresh ? "new" : "this"]} onValueChange={(v: string[]) => v[0] && change(setFresh)(v[0] === "new")}>
                <ToggleGroupItem value="this">This chat</ToggleGroupItem>
                <ToggleGroupItem value="new" disabled={!agents.length}>A new chat each time</ToggleGroupItem>
              </ToggleGroup>
            </div>
            {fresh && <>
              <div className="flex flex-col gap-1 text-sm">
                <span>Agent</span>
                <ToggleGroup aria-label="Agent" size="sm" variant="outline" className="flex-wrap" value={[agent]} onValueChange={(v: string[]) => v[0] && (change(setAgent)(v[0]), setMode(""))}>
                  {agents.map((a) => <ToggleGroupItem key={a.id} value={a.id}>{a.name}</ToggleGroupItem>)}
                </ToggleGroup>
              </div>
              <div className="flex flex-col gap-1 text-sm">
                <span>Mode</span>
                <ToggleGroup aria-label="Mode" size="sm" variant="outline" className="flex-wrap" value={[mode || "default"]} onValueChange={(v: string[]) => v[0] && change(setMode)(v[0] === "default" ? "" : v[0])}>
                  <ToggleGroupItem value="default">Your default</ToggleGroupItem>
                  {((modes as Record<string, string[]>)[agent] ?? []).map((m) => <ToggleGroupItem key={m} value={m}>{m}</ToggleGroupItem>)}
                </ToggleGroup>
                <span className="text-xs text-muted-foreground">Your default: Settings &gt; New chats start in, as it is when it runs. Model and effort are that agent's defaults there too. The agent lock still wins.</span>
                {mode && (LOOSE as Record<string, string>)[mode] && <span role="note" className="text-xs text-destructive">{(LOOSE as Record<string, string>)[mode]}</span>}
              </div>
            </>}
            <div className="flex flex-col gap-1 text-sm">
              <span>When</span>
              <ToggleGroup aria-label="When" size="sm" variant="outline" value={[repeat ? "every" : "once"]} onValueChange={(v: string[]) => v[0] && change(setRepeat)(v[0] === "every")}>
                <ToggleGroupItem value="once">Once</ToggleGroupItem>
                <ToggleGroupItem value="every">Repeat</ToggleGroupItem>
              </ToggleGroup>
            </div>
            {repeat ? (
              <label className="flex flex-col gap-1 text-sm">Every (minutes)
                <Input name="every" type="number" min={1} max={EVERY_MAX} step={1} value={every} onChange={(e) => change(setEvery)(e.target.value)} />
                <span className="text-xs text-muted-foreground">1 to {EVERY_MAX} (a week). The first goes that long from now.</span>
              </label>
            ) : (
              <label className="flex flex-col gap-1 text-sm">At
                <Input name="at" type="datetime-local" value={at} onChange={(e) => change(setAt)(e.target.value)} />
              </label>
            )}
          </fieldset>
          <DialogFooter className="items-center">
            <p role="alert" className="mr-auto text-xs text-destructive">{err}</p>
            <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={() => (edit ? pick(null) : close(false))}>Cancel</Button>
            <Button type="submit" size="sm" disabled={busy}>{edit ? "Save" : "Schedule"}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
