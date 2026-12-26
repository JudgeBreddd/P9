// A scheduled job's form, new or edited, opened from the Library page and a project's page. A job is set in no chat: at each
// run P9 starts a new chat in its project, on the agent, model, effort and mode it was set up with, and sends its prompt
// there as the person's own. The daemon keeps and sends them (delegate.mjs jobs, schedules.mjs) and checks every field again.
import * as React from "react"
import { useCantKeep } from "./cant-keep"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Textarea } from "@/components/ui/textarea"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import { REPEATS, TEXT_MAX, jobBody, local } from "../schedule-rules.mjs"
import { Pick } from "./settings"
import { modes, LOOSE } from "../helpers.mjs"
import { defaultMode } from "../security.mjs"
import { lastModels, lastPickers, listMark, pickerKind } from "../model-lists.mjs"

type Answer = { status: number; body?: any }
type Start = { provider: string; mode?: string; model?: string; effort?: string; project?: string }
export type Job = { id: string; text: string; paused: boolean; nextRun: string; everyMinutes?: number; last?: string; start: Start }
type Opt = { value: string; name: string }
export type JobStore = { jobs: (job?: object | string) => Promise<Answer>; startable: () => { id: string; name: string }[] }
const why = (r: Answer) => r.body?.detail ?? r.body?.error ?? r.status
const effortOf = (a: string) => ((lastPickers as Record<string, any[]>)[a] ?? []).find((p) => pickerKind(p) === "effort")
// What a new job starts on: the agent's Settings > New chats start in, as it is now, so the job keeps it.
const defaults = (a: string) => { const m = (listMark as Record<string, any>)[a], e = effortOf(a)
  return { model: m?.model ?? "", effort: (e && m?.pickers?.[e.id]) ?? "", mode: defaultMode(a) || "" } }

// projects: those a job can be set in, each with the store of its machine; project: the one a new job starts on.
export default function JobForm({ projects, project, job, close }: { projects: { id: string; name: string; store: JobStore }[]; project?: string | null; job: Job | null; close: (saved: boolean) => void }) {
  const last = (id: string) => { const all = projects.find((p) => p.id === id)?.store.startable() ?? []; return all.find((a) => a.id === localStorage.getItem("p9-agent-last"))?.id ?? all[0]?.id ?? "" }
  const [text, setText] = React.useState(job?.text ?? "")
  useCantKeep(text !== (job?.text ?? "") ? "the scheduled job you are writing" : null)
  const [proj, setProj] = React.useState(() => job?.start.project ?? (projects.some((p) => p.id === project) ? project! : projects[0]?.id ?? ""))
  const [at, setAt] = React.useState(() => local(job ? job.nextRun : Date.now() + 3600000))
  const [every, setEvery] = React.useState(job?.everyMinutes ?? 0)
  const [agent, setAgent] = React.useState(() => job?.start.provider ?? last(proj))
  const [pick, setPick] = React.useState(() => job ? { model: job.start.model ?? "", effort: job.start.effort ?? "", mode: job.start.mode ?? "" } : defaults(agent))
  const [err, setErr] = React.useState("")
  // While a save is out the form is shut (fields off, Escape and outside clicks refused).
  const [busy, setBusy] = React.useState(false)
  const store = (projects.find((p) => p.id === proj) ?? projects[0])?.store, agents = store?.startable() ?? []
  const off = !projects.length ? "Add a project first: each run starts its chat in one." : !agents.length ? "No agent can start a chat here." : ""
  const submit = async () => {
    if (busy || off) return
    const { no, job: body } = jobBody({ x: job, text, at, every, start: { provider: agent, project: proj, ...pick } })
    if (no) return setErr(no)
    setBusy(true)
    const r = await store!.jobs(body!).finally(() => setBusy(false))
    if (r.status !== 200) return setErr(`Not saved: ${why(r)}.`)
    close(true)
  }
  const change = <T,>(set: (v: T) => void) => (v: T) => { setErr(""); set(v) }
  // Another machine's project may have other agents: one it lacks gives way to its own first.
  const toProject = (id: string) => {
    setProj(id)
    if (!projects.find((p) => p.id === id)?.store.startable().some((a) => a.id === agent)) { const a = last(id); setAgent(a); setPick(defaults(a)) }
  }
  const agentName = (id: string) => agents.find((a) => a.id === id)?.name ?? id
  const ml: Opt[] = (lastModels as Record<string, { options: Opt[] }>)[agent]?.options ?? [], el: Opt[] = effortOf(agent)?.options ?? []
  const loose = pick.mode && (LOOSE as Record<string, string>)[pick.mode]

  return (
    <Dialog open onOpenChange={(o) => { if (!o && !busy) close(false) }}>
      <DialogContent data-slot="jobs" showCloseButton={false} className="max-h-[calc(100%-2rem)] overflow-y-auto sm:max-w-md">
          <form noValidate onSubmit={(e) => { e.preventDefault(); void submit() }} className="contents">
            <DialogTitle>{job ? "Edit scheduled job" : "Add a scheduled job"}</DialogTitle>
            <DialogDescription>Each run starts a new chat, set up the same way every time, while P9 runs.</DialogDescription>
            {off && <p className="text-xs text-muted-foreground">{off}</p>}
            <fieldset disabled={busy || !!off} className="flex min-w-0 flex-col gap-3">
              <label className="flex flex-col gap-1 text-sm">Prompt
                <Textarea name="text" maxLength={TEXT_MAX} rows={3} autoFocus value={text} onChange={(e) => change(setText)(e.target.value)} />
              </label>
              <div className="flex items-center justify-between gap-2 text-sm"><span>Project</span>
                <Pick label="Project" value={proj} off={false} change={change(toProject)} choices={projects.map((p) => [p.id, p.name] as [string, string])} />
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
            <DialogFooter className="items-center">
              <p role="alert" className="mr-auto text-xs text-destructive">{err}</p>
              <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={() => close(false)}>Cancel</Button>
              <Button type="submit" size="sm" disabled={busy || !!off}>{job ? "Save" : "Add"}</Button>
            </DialogFooter>
          </form>
      </DialogContent>
    </Dialog>
  )
}
