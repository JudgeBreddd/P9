// A scheduled job's form, new or edited, opened from the Library page and a project's page. A job is set in no chat: at each
// run P9 starts a new chat in its project, on the agent, model, effort and mode it was set up with, and sends its prompt
// there as the person's own; or it runs one of the project's command macros, with no chat and no agent. The daemon keeps and sends them (delegate.mjs jobs, schedules.mjs) and checks every field again.
import * as React from "react"
import { useCantKeep } from "./cant-keep"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Textarea } from "@/components/ui/textarea"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import { CLOCK, DAYS, EVERY, EVERY_MAX, REPEATS, STOP_AFTER, STOP_MAX, TEXT_MAX, jobBody, local, repeatOf, seen, waits } from "../schedule-rules.mjs"
import { outsideFiles } from "../../../../packages/protocol/index.mjs"
import { ArgFields, ORDER, type Macro, type MacroArg } from "./macro-form"
import { Pick } from "./settings"
import { modes, notDone, LOOSE } from "../helpers.mjs"
import { defaultMode } from "../security.mjs"
import { lastModels, lastPickers, listMark, pickerKind } from "../model-lists.mjs"

type Answer = { status: number; body?: any }
type Start = { provider: string; mode?: string; model?: string; effort?: string; project?: string }
type Common = { id: string; text: string; paused: boolean; nextRun: string; everyMinutes?: number; clock?: { time: string; days: number[] }; fail?: { key: string; at: number; words: string } }
// A macro job: rev is the macro as it was approved; by: the chat whose agent set it up. last: its last run, without the output.
export type Run = { id: string; state: string; why?: string | null; code?: number | null; started: number; ended?: number | null; due?: number; trigger?: string; command?: string; tail?: string | null }
export type Script = { project: string; macro: string; rev: string; inputs?: string[]; labels?: string[]; minutes: number; approved: boolean; by?: string; byTitle?: string }
export type Job = Common & ({ start: Start; last?: string; script?: undefined } | { start?: undefined; last: Run | null; script: Script })
type Opt = { value: string; name: string }
export type JobStore = { jobs: (job?: object | string) => Promise<Answer>; projectMacros: (id: string) => Promise<{ status?: number; body?: any }>; startable: () => { id: string; name: string }[] }
const effortOf = (a: string) => ((lastPickers as Record<string, any[]>)[a] ?? []).find((p) => pickerKind(p) === "effort")
// What a new job starts on: the agent's Settings > New chats start in, as it is now, so the job keeps it.
const defaults = (a: string) => { const m = (listMark as Record<string, any>)[a], e = effortOf(a)
  return { model: m?.model ?? "", effort: (e && m?.pickers?.[e.id]) ?? "", mode: defaultMode(a) || "" } }

// Why a script that runs other files is named in the form and where it is approved: P9 compares only the macro.
export function OutsideNote({ command }: { command: string }) {
  const files = outsideFiles(command)
  return files.length ? <span role="note" data-slot="outside-files" className="text-xs text-muted-foreground wrap-anywhere">Runs files outside this macro: <span className={ORDER}>{seen(files.join(", "))}</span>. P9 can't tell when those change.</span> : null
}

// projects: those a job can be set in, each with the store of its machine; project: the one a new job starts on; macro: the
// command macro a new one runs (the Library's Schedule). A job keeps its kind.
export default function JobForm({ projects, project, macro, job, home, close }: { projects: { id: string; name: string; store: JobStore }[]; project?: string | null; macro?: string; job: Job | null; home?: JobStore | null; close: (saved: boolean) => void }) {
  const last = (id: string) => { const all = projects.find((p) => p.id === id)?.store.startable() ?? []; return all.find((a) => a.id === localStorage.getItem("p9-agent-last"))?.id ?? all[0]?.id ?? "" }
  const [kind, setKind] = React.useState<"prompt" | "macro">(job?.script || macro ? "macro" : "prompt"), runs = kind === "macro"
  const [text, setText] = React.useState(job && !job.script ? job.text : "")
  useCantKeep(!runs && text !== (job?.text ?? "") ? "the scheduled job you are writing" : null)
  const [proj, setProj] = React.useState(() => job?.start?.project ?? job?.script?.project ?? (project || (projects[0]?.id ?? "")))
  const [at, setAt] = React.useState(() => local(job && !job.clock ? job.nextRun : Date.now() + 3600000))
  const [every, setEvery] = React.useState(() => repeatOf(job))
  const [minutes, setMinutes] = React.useState(String(job?.everyMinutes ?? 30))
  const [clock, setClock] = React.useState(job?.clock ?? { time: "06:00", days: [1, 2, 3, 4, 5] })
  const [agent, setAgent] = React.useState(() => job?.start?.provider ?? last(proj))
  const [pick, setPick] = React.useState(() => job?.start ? { model: job.start.model ?? "", effort: job.start.effort ?? "", mode: job.start.mode ?? "" } : defaults(agent))
  const [err, setErr] = React.useState("")
  // While a save is out the form is shut (fields off, Escape and outside clicks refused).
  const [busy, setBusy] = React.useState(false)
  // The picked project's own machine, never another's: with none, its machine is away. known: its name, once it is not offered.
  const picked0 = projects.find((p) => p.id === proj), known = React.useRef(picked0); if (picked0) known.current = picked0
  // gone: the job's own machine answers (home) and does not list this project.
  const gone = !!proj && !picked0 && !!home, store = picked0?.store ?? (gone ? home : undefined), agents = store?.startable() ?? [], away = !!proj && !store
  // The project's command macros, read again for another project. want: the one picked, by id.
  const [want, setWant] = React.useState(job?.script?.macro ?? macro ?? "")
  const [read, setRead] = React.useState<{ of: string; macros?: Macro[]; bad?: string } | null>(null)
  const [stop, setStop] = React.useState(String(job?.script?.minutes ?? STOP_AFTER))
  const [typed, setTyped] = React.useState<{ of: string; asks: string; vals: string[] }>({ of: job?.script?.macro ?? "", asks: JSON.stringify(job?.script?.labels ?? []), vals: job?.script?.inputs ?? [] })
  React.useEffect(() => {
    if (!runs || !store || !proj) return
    let on = true
    void store.projectMacros(proj).catch(() => ({}) as Answer).then((r) => { if (on) setRead({ of: proj, ...(r.status === 200 && Array.isArray(r.body?.macros) ? { macros: r.body.macros.filter((m: Macro) => m.kind === "command") } : { bad: "This project's macros could not be read." }) }) })
    return () => { on = false }
  }, [runs, proj]) // eslint-disable-line react-hooks/exhaustive-deps
  const list = read?.of === proj ? read.macros : undefined, picked = list?.find((m) => m.id === want), args = (picked?.args ?? []) as MacroArg[]
  // Values given for other inputs (renamed, or in another order) are not filled in under these.
  const asks = JSON.stringify(args.map((a) => (typeof a === "string" ? a : a.label))), given = typed.of === want && typed.asks === asks ? typed.vals : []
  // A choice starts on its first; one kept from before that the macro no longer offers does too.
  const vals = args.map((a, i) => { const v = given[i] ?? ""; return typeof a === "string" || a.choices.includes(v) ? v : a.choices[0] ?? "" })
  const off = away ? "" : !projects.length ? (runs ? "Add a project first: a macro belongs to one." : "Add a project first: each run starts its chat in one.") : !runs && !agents.length ? "No agent can start a chat here." : ""
  const submit = async () => {
    if (busy || off) return
    if (away || gone) return setErr(gone ? "Not saved: pick another project first." : "Not saved: this project's machine is away. What you wrote stays here.")
    const { no, job: body } = jobBody({ x: job, at, every, minutes, clock, ...(runs ? { script: { project: proj, macro: picked, inputs: vals, minutes: stop } } : { text, start: { provider: agent, project: proj, ...pick } }) })
    if (no) return setErr(no)
    setBusy(true)
    const r = await store!.jobs(body!).finally(() => setBusy(false))
    if (r.status !== 200) return setErr(notDone("Not saved", r))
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
            <DialogDescription>{runs ? "Each run is one of the project's command macros, in the project's work folder, with no chat and no AI." : "Each run starts a new chat, set up the same way every time, while P9 runs."}</DialogDescription>
            {!job && (
              <ToggleGroup aria-label="What it does" size="sm" variant="outline" disabled={busy} value={[kind]} onValueChange={(v: string[]) => v[0] && change(setKind)(v[0] as "prompt" | "macro")}>
                <ToggleGroupItem value="prompt">Send a prompt</ToggleGroupItem>
                <ToggleGroupItem value="macro">Run a macro</ToggleGroupItem>
              </ToggleGroup>
            )}
            {(off || away) && <p role="status" className="text-xs text-muted-foreground">{off || "This project's machine is away. The job can be saved once it is back."}</p>}
            {gone && !off && <p role="alert" data-slot="job-project-gone" className="text-xs text-destructive">This project is no longer there. Pick another one.</p>}
            <fieldset disabled={busy || !!off} className="flex min-w-0 flex-col gap-3">
              {!runs && <label className="flex flex-col gap-1 text-sm">Prompt
                <Textarea name="text" maxLength={TEXT_MAX} rows={3} autoFocus value={text} onChange={(e) => change(setText)(e.target.value)} />
              </label>}
              <div className="flex items-center justify-between gap-2 text-sm"><span>Project</span>
                <Pick label="Project" value={proj} off={false} change={change(toProject)} choices={[...(away || gone ? [[proj, known.current?.name ?? (gone ? "A project no longer here" : "Its machine is away")] as [string, string]] : []), ...projects.map((p) => [p.id, p.name] as [string, string])]} />
              </div>
              {runs && <>
                <div className="flex items-center justify-between gap-2 text-sm"><span>Macro</span>
                  {list?.length ? <Pick label="Macro" value={want} off={false} change={change(setWant)} choices={[...(picked ? [] : [[want, "Pick one"] as [string, React.ReactNode]]), ...list.map((m) => [m.id, <span className={ORDER}>{seen(m.name)}</span>] as [string, React.ReactNode])]} />
                    : <span className="text-xs text-muted-foreground">{read?.of !== proj ? "Reading…" : read.bad ?? "No command macros in this project yet. Add one first."}</span>}
                </div>
                {picked && <>
                  <pre tabIndex={0} aria-label="The script it runs" data-slot="job-script" className={"max-h-40 overflow-auto rounded-md border border-border p-2 font-mono text-xs whitespace-pre-wrap wrap-anywhere " + ORDER}>{seen(picked.command ?? "")}</pre>
                  <OutsideNote command={picked.command ?? ""} />
                  {job?.script && (job.script.rev !== picked.rev || !job.script.approved) && <span role="note" className="text-xs text-destructive">Not the script you last approved. Saving approves it as shown here.</span>}
                  {!!args.length && <span className="text-sm text-muted-foreground">This macro asks for</span>}
                  <ArgFields args={args} vals={vals} set={(i, v) => { setErr(""); setTyped({ of: want, asks, vals: vals.map((was, j) => (j === i ? v : was)) }) }} />
                </>}
              </>}
              <div className="flex flex-col gap-1 text-sm"><span>Repeats</span>
                <ToggleGroup aria-label="Repeats" size="sm" variant="outline" className="flex-wrap" value={[String(every)]} onValueChange={(v: string[]) => v[0] && change(setEvery)(Number(v[0]))}>
                  {REPEATS.map(([m, n]) => <ToggleGroupItem key={m} value={String(m)}>{n}</ToggleGroupItem>)}
                </ToggleGroup>
              </div>
              {every === EVERY && <label className="flex flex-col gap-1 text-sm">Every (minutes)
                <Input name="minutes" type="number" min={1} max={EVERY_MAX} step={1} value={minutes} onChange={(e) => change(setMinutes)(e.target.value)} />
              </label>}
              {every === CLOCK ? <>
                <div className="flex flex-col gap-1 text-sm"><span>On</span>
                  <ToggleGroup aria-label="Days" multiple size="sm" variant="outline" className="flex-wrap" value={clock.days.map(String)} onValueChange={(v: string[]) => change(setClock)({ ...clock, days: v.map(Number).sort() })}>
                    {[1, 2, 3, 4, 5, 6, 0].map((d) => <ToggleGroupItem key={d} value={String(d)}>{DAYS[d]}</ToggleGroupItem>)}
                  </ToggleGroup>
                </div>
                <label className="flex flex-col gap-1 text-sm">At
                  <Input name="time" type="time" value={clock.time} onChange={(e) => change(setClock)({ ...clock, time: e.target.value })} />
                  <span className="text-xs text-muted-foreground">By the clock of the computer P9 runs on.</span>
                </label>
              </> : <label className="flex flex-col gap-1 text-sm">{every ? "First run" : "At"}
                <Input name="at" type="datetime-local" value={at} onChange={(e) => change(setAt)(e.target.value)} />
              </label>}
              {runs ? <>
                <label className="flex flex-col gap-1 text-sm">Stop after (minutes)
                  <Input name="stop" type="number" min={1} max={STOP_MAX} step={1} value={stop} onChange={(e) => change(setStop)(e.target.value)} />
                </label>
                <span className="text-xs text-muted-foreground">It runs while P9 runs; a time missed while P9 was off runs once when it is back. For a job that must run with P9 off, before anyone logs in, or as admin, cron is still better.</span>
              </> : <>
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
              </>}
            </fieldset>
            <DialogFooter className="items-center">
              <p role="alert" className="mr-auto text-xs text-destructive">{err}</p>
              <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={() => close(false)}>Cancel</Button>
              <Button type="submit" size="sm" disabled={busy || !!off}>{!job ? "Add" : waits(job) ? "Save and resume" : "Save"}</Button>
            </DialogFooter>
          </form>
      </DialogContent>
    </Dialog>
  )
}
