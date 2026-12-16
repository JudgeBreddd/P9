// A live chat's scheduled prompts on /next: the old card's Scheduled list and its Schedule a prompt form (schedule-card.mjs)
// in one dialog, opened from the clock beside the paperclip. NextApp loads it lazily. The words and checks are
// schedule-rules.mjs's, shared with the old card; the daemon keeps and sends them (schedules.mjs) and checks again.
import * as React from "react"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Textarea } from "@/components/ui/textarea"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import { EVERY_MAX, TEXT_MAX, local, often, schedMeta, schedBody, when } from "../schedule-rules.mjs"
import { say } from "./say"

type Answer = { status: number; body?: any }
type Sched = { id: string; text: string; by: "you" | "agent"; paused: boolean; chat: string; nextRun: string; everyMinutes?: number; last?: string }
export type ScheduleCalls = {
  schedules: (id: string) => Promise<Answer>
  saveSchedule: (id: string, schedule: object) => Promise<Answer>
  removeSchedule: (id: string, schedule: string, by: string) => Promise<Answer>
}
const why = (r: Answer) => r.body?.detail ?? r.body?.error ?? r.status

// chatId: the live chat; start: what was in the box (scheduled, the box is emptied by done(true)). phone: the list with
// Pause and Resume only, as the daemon lets a phone do no more (server.mjs).
export default function ScheduleDialog({ chatId, start, calls, close, phone }: { chatId: string; start: string; calls: ScheduleCalls; close: (sent: boolean) => void; phone?: boolean }) {
  const [list, setList] = React.useState<Sched[] | null>(null)
  const [readErr, setReadErr] = React.useState(false)
  const [edit, setEdit] = React.useState<Sched | null>(null)
  const [text, setText] = React.useState(start)
  const [repeat, setRepeat] = React.useState(false)
  const [at, setAt] = React.useState(() => local(Date.now() + 3600000))
  const [every, setEvery] = React.useState("60")
  const [err, setErr] = React.useState("")
  // While a save is out the form is shut (fields off, Escape and outside clicks refused), as the old dialog.
  const [busy, setBusy] = React.useState(false)
  const [rowErr, setRowErr] = React.useState("")
  const [acting, setActing] = React.useState<string | null>(null) // the row whose Pause or Remove is out: its buttons are off

  const refresh = React.useCallback(async () => {
    const r = await calls.schedules(chatId), ok = r.status === 200 && Array.isArray(r.body?.schedules)
    // A failed read keeps the last list and says so, instead of looking like no schedules.
    setReadErr(!ok); if (ok) setList(r.body.schedules)
  }, [calls, chatId])
  React.useEffect(() => { void refresh() }, [refresh])

  const pick = (x: Sched | null) => {
    setEdit(x); setErr(""); setText(x ? x.text : start); setRepeat(!!x?.everyMinutes)
    setAt(local(x && !x.everyMinutes ? x.nextRun : Date.now() + 3600000)); setEvery(String(x?.everyMinutes ?? 60))
  }
  const act = async (id: string, go: () => Promise<Answer>, fail: string) => {
    setRowErr(""); setActing(id); const r = await go()
    if (r.status !== 200) setRowErr(`${fail}: ${why(r)}.`)
    else if (edit?.id === id && fail === "Not removed") pick(null) // its Edit form would save to a schedule that is gone
    await refresh(); setActing(null)
  }
  const submit = async () => {
    if (busy) return
    const { no, schedule } = schedBody({ x: edit, text, repeat, every, at })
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
        {phone && <DialogTitle>Scheduled prompts</DialogTitle>}
        {phone && <DialogDescription>Pause or resume them here. Set, change or remove them at the desk.</DialogDescription>}
        {phone && list?.length === 0 && <p className="text-sm text-muted-foreground">None on this chat.</p>}
        {(readErr || !!list?.length) && (
          <section aria-label="Scheduled" className="flex flex-col gap-1.5">
            {!phone && <span className="text-xs font-medium text-muted-foreground uppercase">Scheduled</span>}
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
                    {x.by === "you" && !phone && <Button type="button" variant="ghost" size="xs" disabled={busy || acting === x.id} onClick={() => pick(x)}>Edit</Button>}
                    <Button type="button" variant="ghost" size="xs" disabled={busy || acting === x.id} onClick={() => act(x.id, () => calls.saveSchedule(chatId, { id: x.id, by: x.by, paused: !x.paused }), "Not changed")}>{x.paused ? "Resume" : "Pause"}</Button>
                    {!phone && <Button type="button" variant="ghost" size="xs" disabled={busy || acting === x.id} onClick={() => act(x.id, () => calls.removeSchedule(chatId, x.id, x.by), "Not removed")}>Remove</Button>}
                  </span>
                </li>
              ))}
            </ul>
            {rowErr && <p role="alert" className="text-xs text-destructive">{rowErr}</p>}
          </section>
        )}
        {phone ? <DialogFooter><Button type="button" variant="ghost" size="sm" onClick={() => close(false)}>Close</Button></DialogFooter> : <form noValidate onSubmit={(e) => { e.preventDefault(); void submit() }} className="contents">
          <fieldset disabled={busy} className="flex min-w-0 flex-col gap-3">
            <DialogTitle>{edit ? "Edit scheduled prompt" : "Schedule a prompt"}</DialogTitle>
            <DialogDescription>P9 sends it to this chat as your message, after any turn that is running. It goes while P9 runs, even with this window closed.</DialogDescription>
            <label className="flex flex-col gap-1 text-sm">Prompt
              <Textarea name="text" maxLength={TEXT_MAX} rows={4} autoFocus value={text} onChange={(e) => change(setText)(e.target.value)} />
            </label>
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
        </form>}
      </DialogContent>
    </Dialog>
  )
}
