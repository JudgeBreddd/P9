// The sidebar's Scheduled jobs: a popover, opened from the clock in the sidebar's foot, listing each job with its Add and
// Edit form. A job is set in no chat: at each run P9 starts a new chat in its project, on the agent, model, effort and mode
// it was set up with, and sends its prompt there as the person's own. NextApp loads it lazily. The daemon keeps and
// sends them (delegate.mjs jobs, schedules.mjs) and checks every field again.
import * as React from "react"
import { useCantKeep } from "./cant-keep"
import { Button } from "@/components/ui/button"
import { Popover, PopoverContent, PopoverTitle } from "@/components/ui/popover"
import { Input } from "@/components/ui/input"
import { Textarea } from "@/components/ui/textarea"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import { REPEATS, TEXT_MAX, jobBody, local, plan } from "../schedule-rules.mjs"
import { Pick } from "./settings"
import { modes, LOOSE } from "../helpers.mjs"
import { defaultMode } from "../security.mjs"
import { lastModels, lastPickers, listMark, pickerKind } from "../model-lists.mjs"

type Answer = { status: number; body?: any }
type Start = { provider: string; mode?: string; model?: string; effort?: string; project?: string }
type Job = { id: string; text: string; paused: boolean; nextRun: string; everyMinutes?: number; last?: string; start: Start }
type Opt = { value: string; name: string }
type Store = { jobs: (job?: object | string) => Promise<Answer>; startable: () => { id: string; name: string }[] }
const why = (r: Answer) => r.body?.detail ?? r.body?.error ?? r.status
const effortOf = (a: string) => ((lastPickers as Record<string, any[]>)[a] ?? []).find((p) => pickerKind(p) === "effort")
// What a new job starts on: the agent's Settings > New chats start in, as it is now, so the job keeps it.
const defaults = (a: string) => { const m = (listMark as Record<string, any>)[a], e = effortOf(a)
  return { model: m?.model ?? "", effort: (e && m?.pickers?.[e.id]) ?? "", mode: defaultMode(a) || "" } }

export default function Jobs({ store, projects: all, project, close }: { store: Store; projects: { id: string; name: string; archived?: boolean }[]; project?: string | null; close: () => void }) {
  // The sidebar foot's clock that opened it (the phone drawer's button on a phone): one is drawn at a time.
  const [anchor] = React.useState(() => document.querySelector('[data-slot="sidebar-footer-jobs"]'))
  const projects = all.filter((p) => !p.archived), agents = store.startable(), first = () => agents.find((a) => a.id === localStorage.getItem("p9-agent-last"))?.id ?? agents[0]?.id ?? ""
  const [list, setList] = React.useState<Job[] | null>(null)
  const [readErr, setReadErr] = React.useState(false)
  const [rowErr, setRowErr] = React.useState("")
  const [acting, setActing] = React.useState<string | null>(null)
  // The form: null shows the list; "new" or the job being edited.
  const [form, setForm] = React.useState<Job | "new" | null>(null)
  const [text, setText] = React.useState("")
  useCantKeep(form && text !== (form === "new" ? "" : form.text) ? "the scheduled job you are writing" : null)
  const [proj, setProj] = React.useState("")
  const [at, setAt] = React.useState("")
  const [every, setEvery] = React.useState(0)
  const [agent, setAgent] = React.useState("")
  const [pick, setPick] = React.useState({ model: "", effort: "", mode: "" })
  const [err, setErr] = React.useState("")
  const [busy, setBusy] = React.useState(false)

  const refresh = React.useCallback(async () => {
    const r = await store.jobs(), ok = r.status === 200 && Array.isArray(r.body?.jobs)
    setReadErr(!ok); if (ok) setList(r.body.jobs)
  }, [store])
  React.useEffect(() => { void refresh() }, [refresh])
  const edit = (x: Job | "new") => {
    const j = x === "new" ? null : x, a = j?.start.provider ?? first()
    setForm(x); setErr(""); setText(j?.text ?? ""); setProj(j?.start.project ?? project ?? projects[0]?.id ?? "")
    setAt(local(j ? j.nextRun : Date.now() + 3600000)); setEvery(j?.everyMinutes ?? 0); setAgent(a)
    setPick(j ? { model: j.start.model ?? "", effort: j.start.effort ?? "", mode: j.start.mode ?? "" } : defaults(a))
  }
  const act = async (id: string, go: () => Promise<Answer>, fail: string) => {
    setRowErr(""); setActing(id); const r = await go()
    if (r.status !== 200) setRowErr(`${fail}: ${why(r)}.`)
    await refresh(); setActing(null)
  }
  const submit = async () => {
    if (busy || !form) return
    const { no, job } = jobBody({ x: form === "new" ? null : form, text, at, every, start: { provider: agent, project: proj, ...pick } })
    if (no) return setErr(no)
    setBusy(true)
    const r = await store.jobs(job!).finally(() => setBusy(false))
    if (r.status !== 200) return setErr(`Not saved: ${why(r)}.`)
    setForm(null); void refresh()
  }
  const change = <T,>(set: (v: T) => void) => (v: T) => { setErr(""); set(v) }
  const name = (id?: string) => projects.find((p) => p.id === id)?.name ?? "a project no longer here"
  const agentName = (id: string) => agents.find((a) => a.id === id)?.name ?? id
  const ml: Opt[] = (lastModels as Record<string, { options: Opt[] }>)[agent]?.options ?? [], el: Opt[] = effortOf(agent)?.options ?? []
  const loose = pick.mode && (LOOSE as Record<string, string>)[pick.mode]

  // A press on the clock that opened it is left to the clock, which closes it, so it does not close and open again.
  return (
    <Popover open onOpenChange={(o, d) => { if (!o && !busy && !(d?.event?.target instanceof Node && anchor?.contains(d.event.target))) close() }}>
      <PopoverContent anchor={anchor} side="top" align="start" data-slot="jobs"
        className="h-[min(34rem,calc(100dvh-6rem))] w-[min(26rem,calc(100vw-1rem))] overflow-y-auto">
        {!form ? (<>
          <div className="flex items-center justify-between">
            <PopoverTitle>Scheduled jobs</PopoverTitle>
            <Button type="button" size="xs" disabled={!agents.length || !projects.length} onClick={() => edit("new")}>Add job</Button>
          </div>
          <p className="text-xs text-muted-foreground">Each run starts a new chat, set up the same way every time, while P9 runs.</p>
          {(!agents.length || !projects.length) && <p className="text-xs text-muted-foreground">{!projects.length ? "Add a project first: each run starts its chat in one." : "No agent can start a chat here."}</p>}
          {readErr && <span className="text-xs text-muted-foreground">Couldn't read the jobs; the list may be out of date.</span>}
          {list && !list.length && <p className="text-sm text-muted-foreground">No jobs yet.</p>}
          <ul className="flex flex-col gap-1">
            {(list ?? []).map((x) => (
              <li key={x.id} data-slot="job-row" data-paused={x.paused} className="flex items-start gap-2 rounded-md border border-border px-2 py-1.5 text-sm">
                <span className="flex min-w-0 flex-1 flex-col">
                  <b className="line-clamp-2 font-medium wrap-anywhere" title={x.text}>{x.text}</b>
                  <span className="text-xs text-muted-foreground">{[plan(x),
                    name(x.start.project), agentName(x.start.provider), x.start.mode].filter(Boolean).join(" · ")}</span>
                  {x.last && <span className="truncate text-xs text-muted-foreground" title={x.last}>Last: {x.last.replace(/^\S+ /, "")}</span>}
                </span>
                <span className="flex shrink-0 gap-0.5">
                  <Button type="button" variant="ghost" size="xs" disabled={acting === x.id} onClick={() => edit(x)}>Edit</Button>
                  <Button type="button" variant="ghost" size="xs" disabled={acting === x.id} onClick={() => act(x.id, () => store.jobs({ id: x.id, paused: !x.paused }), "Not changed")}>{x.paused ? "Resume" : "Pause"}</Button>
                  <Button type="button" variant="ghost" size="xs" disabled={acting === x.id} onClick={() => act(x.id, () => store.jobs(x.id), "Not removed")}>Remove</Button>
                </span>
              </li>
            ))}
          </ul>
          {rowErr && <p role="alert" className="text-xs text-destructive">{rowErr}</p>}
        </>) : (
          <form noValidate onSubmit={(e) => { e.preventDefault(); void submit() }} className="contents">
            <fieldset disabled={busy} className="flex min-w-0 flex-col gap-3">
              <PopoverTitle>{form === "new" ? "Add a scheduled job" : "Edit scheduled job"}</PopoverTitle>
              <label className="flex flex-col gap-1 text-sm">Prompt
                <Textarea name="text" maxLength={TEXT_MAX} rows={3} autoFocus value={text} onChange={(e) => change(setText)(e.target.value)} />
              </label>
              <div className="flex items-center justify-between gap-2 text-sm"><span>Project</span>
                <Pick label="Project" value={proj} off={false} change={change(setProj)} choices={projects.map((p) => [p.id, p.name] as [string, string])} />
              </div>
              <label className="flex flex-col gap-1 text-sm">{every ? "First run" : "At"}
                <Input name="at" type="datetime-local" value={at} onChange={(e) => change(setAt)(e.target.value)} />
              </label>
              <div className="flex flex-col gap-1 text-sm"><span>Repeats</span>
                <ToggleGroup aria-label="Repeats" size="sm" variant="outline" className="flex-wrap" value={[String(every)]} onValueChange={(v: string[]) => v[0] && change(setEvery)(Number(v[0]))}>
                  {REPEATS.map(([m, n]) => <ToggleGroupItem key={m} value={String(m)}>{n}</ToggleGroupItem>)}
                </ToggleGroup>
              </div>
              <div className="flex flex-col gap-1 text-sm"><span>Agent</span>
                <ToggleGroup aria-label="Agent" size="sm" variant="outline" className="flex-wrap" value={[agent]} onValueChange={(v: string[]) => { if (v[0]) { change(setAgent)(v[0]); setPick(defaults(v[0])) } }}>
                  {agents.map((a) => <ToggleGroupItem key={a.id} value={a.id}>{a.name}</ToggleGroupItem>)}
                </ToggleGroup>
              </div>
              <div className="flex items-center justify-between gap-2 text-sm"><span>Model</span>
                <Pick label="Model" value={pick.model} off={false} change={(v) => change(setPick)({ ...pick, model: v })} choices={[["", "Agent's default"], ...ml.map((o) => [o.value, o.name] as [string, string])]} />
              </div>
              <div className="flex items-center justify-between gap-2 text-sm"><span>Effort</span>
                <Pick label="Effort" value={pick.effort} off={false} change={(v) => change(setPick)({ ...pick, effort: v })} choices={[["", "Agent's default"], ...el.map((o) => [o.value, o.name] as [string, string])]} />
              </div>
              <div className="flex items-center justify-between gap-2 text-sm"><span>Permissions</span>
                <Pick label="Permissions" value={pick.mode} off={false} change={(v) => change(setPick)({ ...pick, mode: v })}
                  choices={[["", "Agent's default"], ...((modes as Record<string, string[]>)[agent] ?? []).map((m) => [m, m] as [string, string])]} />
              </div>
              {loose && <span role="note" className="text-xs text-destructive">{loose}</span>}
              {!ml.length && <span className="text-xs text-muted-foreground">Start one {agentName(agent)} chat first: its models and efforts are listed here after that.</span>}
              <span className="text-xs text-muted-foreground">It starts the same way at every run until you change it. The agent lock in Settings still wins.</span>
            </fieldset>
            <div className="flex items-center gap-2">
              <p role="alert" className="mr-auto text-xs text-destructive">{err}</p>
              <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={() => setForm(null)}>Cancel</Button>
              <Button type="submit" size="sm" disabled={busy}>{form === "new" ? "Add" : "Save"}</Button>
            </div>
          </form>
        )}
      </PopoverContent>
    </Popover>
  )
}
