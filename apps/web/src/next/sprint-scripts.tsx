// The Sprint scripts window on /next (the old screen's sprint-scripts-view.mjs; SECURITY.md § Sprint scripts), opened from a
// sprint row of the project page. One window for a sprint's scripts and the user's own library: the rows the agents' tools read
// and write too (sprint_scripts, sprint_script_save, _remove, _add, run_sprint_script). P9 checks every row it is sent; a
// script runs only in a copy that stands (approved at Start, or after it), so Run now is offered on those rows alone.
// NextApp loads it lazily; the desktop only, as the daemon serves these routes to the desktop alone.
import * as React from "react"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { ComposerPick } from "@/components/ui/composer"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { scriptLine, scriptsOf } from "../sprint-scripts-rules.mjs"
import { liveCall } from "../live-call.mjs"
import { say } from "./say"

type Script = { name: string; command: string; point: string; blocking?: boolean; every?: number }
type Sprint = { lead: string; title: string; started?: { scripts?: Script[] }; closed?: unknown; files: { name: string; text: string }[] }
type Answer = { status?: number; body?: any }
type Stands = { allowed: boolean; additional: Script[]; waiting: Script[]; hash: string }
type Form = { name: string; command: string; point: string; blocking: boolean; every: string }

const p9 = () => (window as any).p9
// Writes carry an operation ID and are asked again under it when unsure (live-call.mjs), as the old window's calls.
const call = (action: string, body: object): Promise<Answer> =>
  liveCall((a: string, b: object) => p9().chat(a, b), action, body).then((x: { r: Answer }) => x.r, () => ({}))
const stands = (b: any): Stands => ({ allowed: b.allowed === true, additional: b.additional ?? [], waiting: b.waiting ?? [], hash: b.hash ?? "" })
// An agent's tools write these rows too (sprint_script_save, _add, request_sprint_scripts) and no event says so, so the
// window reads again every few seconds while open, as Sprint Setup does. A read equal to the last keeps the old object.
const READ_MS = 5000
const NOT_LOADED = "This sprint's scripts did not load: "
const keep = <T,>(was: T, now: T): T => (JSON.stringify(was) === JSON.stringify(now) ? was : now)

export default function SprintScripts({ project, lead, read, close }: {
  project: string
  /** null: the project has no sprint, so the window is the user's library alone. */
  lead: string | null
  read: (id: string) => Promise<{ status?: number; body?: { project?: { sprints?: Sprint[] } } }>
  close: () => void
}) {
  const [sp, setSp] = React.useState<Sprint | null>(null)
  const [lib, setLib] = React.useState<{ library: Script[]; points: string[]; blocking: string[] } | null>(null)
  const [st, setSt] = React.useState<Stands>({ allowed: false, additional: [], waiting: [], hash: "" })
  const [form, setForm] = React.useState<Form>({ name: "", command: "", point: "", blocking: false, every: "" })
  const [said, setSaid] = React.useState({ text: "", bad: false })
  const [busy, setBusy] = React.useState(false)
  const [warn, setWarn] = React.useState(false)
  const open = React.useRef(true)
  React.useEffect(() => () => { open.current = false }, [])

  // The sprint's files (hooks.json, what Start approved) from the project; what stands and the library from the daemon.
  // Only the newest read of each is drawn, so a slow timed read never puts back rows a press already read again; a failed
  // read keeps what is drawn.
  const sprintRead = React.useRef(0), standsRead = React.useRef(0)
  const readSprint = React.useCallback(async () => {
    if (lead === null) return ""
    const n = ++sprintRead.current
    const r = await read(project).catch(() => ({} as Answer))
    const got = r.status === 200 ? r.body?.project?.sprints?.find((x: Sprint) => x.lead === lead) : undefined
    if (open.current && n === sprintRead.current && r.status === 200) setSp((was) => keep(was, got || null))
    return got ? "" : r.status === 200 ? "the sprint is gone" : "P9 did not answer" // why it did not load, or ""
  }, [read, project, lead])
  const readStands = React.useCallback(async () => {
    const n = ++standsRead.current
    const r = await call("scriptLibrary", { sprint: lead ?? undefined })
    if (r.status !== 200 || !open.current || n !== standsRead.current) return r
    setLib((was) => keep(was, { library: r.body.library, points: r.body.points, blocking: r.body.blocking })); setSt((was) => keep(was, stands(r.body)))
    setForm((f) => (f.point ? f : { ...f, point: r.body.points[0] }))
    return r
  }, [lead])
  // The first read says why it did not load. A timed read says the sprint is gone once it is (its rows go), and one that
  // loads both takes the not-loaded line away; what a press said stays.
  const both = React.useCallback((first: boolean) => Promise.all([readSprint(), readStands()]).then(([why, r]) => {
    if (!open.current) return
    const no = why || (r.status === 200 ? "" : r.body?.detail || r.body?.error || "P9 did not answer")
    if (no && (first || why === "the sprint is gone")) setSaid((s) => (s.text === NOT_LOADED + no + "." ? s : { text: NOT_LOADED + no + ".", bad: true }))
    else if (!no) setSaid((s) => (s.text.startsWith(NOT_LOADED) ? { text: "", bad: false } : s))
  }), [readSprint, readStands])
  React.useEffect(() => {
    void both(true)
    const t = setInterval(() => void both(false), READ_MS)
    return () => clearInterval(t)
  }, [both])

  const libOnly = lead === null
  const canBlock = !!lib?.blocking.includes(form.point)
  const edit = (s: Script) => { setForm({ name: s.name, command: s.command, point: s.point, blocking: s.blocking === true, every: String(s.every ?? "") }); setSaid({ text: "", bad: false }) }
  const typed = (): Script => ({ name: form.name.trim(), command: form.command.trim(), point: form.point,
    ...(form.blocking && canBlock && { blocking: true }), ...(form.point === "every" && { every: Number(form.every) }) })

  // One press: what it sends, and what it says when P9 took it. Waiting is the daemon's word, read again after.
  const act = async (action: string, body: object, done: (r: Answer, now: Stands) => string, running?: string) => {
    if (busy || (!sp && !libOnly)) return
    setBusy(true); setWarn(false); setSaid({ text: running ?? "", bad: false })
    const r = await call(action, body), good = r.status === 200
    if (good && r.body.library) setLib((l) => l && { ...l, library: r.body.library })
    if (good && !r.body.library) await readSprint() // the sprint's files changed (hooks.json, or hooks.log after a run)
    const again = await readStands() // also after a refusal: the hash may be old
    const now = again.status === 200 ? stands(again.body) : st
    const text = good ? done(r, now) : "Not done: " + (r.body?.detail || r.body?.error || "P9 did not answer") + (r.body?.detail ? "" : ".")
    if (!open.current) { if (running) say({ kind: "Sprint scripts", txt: text, level: good ? "ok" : "warn" }, true); return } // closed while it ran: the answer still shows
    setBusy(false); setSaid({ text, bad: !good })
  }
  const later = (r: Answer, name: string, now: Stands) => !r.body.pending ? "" : !sp?.started ? " Not run until you press Start sprint, which approves it."
    : now.waiting.some((w) => w.name === name) ? " It waits under Added after Start until you approve it." : " It runs from now on."
  const approved = (r: Answer) => r.body.approved.length ? `Approved: ${r.body.approved.map((a: Script) => a.name).join(", ")}. ${r.body.approved.length > 1 ? "They run at their points" : "It runs at its point"} from now on.` : "Nothing was waiting."
  const run = (name: string) => act("runSprintScript", { sprint: lead, name }, (r) => `Ran ${name}: ${r.body.reason || "exit " + r.body.exit} in ${r.body.ms} ms${r.body.line ? ", it said: " + r.body.line : ""}. The run is in hooks.log.`, `Running ${name}…`)

  const rows = (where: string, list: Script[], acts: [string, (s: Script) => void][], none: string) => list.length ? (
    <ul className="flex flex-col gap-1">
      {list.map((s) => (
        <li key={s.name} data-slot="script-row" data-where={where} className="flex items-start gap-2 rounded-md border border-border px-2 py-1.5 text-sm">
          <span className="min-w-0 flex-1 font-mono text-xs break-all">{scriptLine(s)}</span>
          <span className="flex shrink-0 gap-0.5">
            {acts.map(([label, go]) => <Button key={label} type="button" variant="ghost" size="xs" disabled={busy} onClick={() => go(s)}>{label}</Button>)}
          </span>
        </li>
      ))}
    </ul>
  ) : none ? <p className="text-xs text-muted-foreground">{none}</p> : null
  const heading = (text: string) => <h3 className="text-xs font-medium tracking-wide text-muted-foreground uppercase">{text}</h3>
  const file = sp ? scriptsOf(sp) as Script[] | null : [], ok = sp?.started?.scripts ?? []

  return (
    <Dialog open onOpenChange={(o) => { if (!o) close() }}>
      <DialogContent data-slot="sprint-scripts" className="max-h-[calc(100%-2rem)] overflow-y-auto sm:max-w-2xl">
        <DialogTitle>{libOnly ? "Your script library" : "Sprint scripts" + (sp ? ": " + sp.title : "")}</DialogTitle>
        {libOnly && <DialogDescription>A script is a command P9 runs as you at a point in a sprint. This project has no sprint yet: what you save here is ready to add to any sprint you start, in any project.</DialogDescription>}
        {!libOnly && <DialogDescription>A script is a command P9 runs as you at a point in the sprint, outside every agent's mode. P9 runs the copies you approved by pressing Start sprint; what is added later is under Added after Start. You and the sprint's agents can both write these rows.</DialogDescription>}
        {(sp || libOnly) && lib && <>
          {sp && <>
          <section aria-label="Approved at Start" className="flex flex-col gap-1.5">
            {heading("Approved at Start")}
            {rows("approved", ok, [["Run now", (s) => run(s.name)]], sp.started ? "None: the Start you pressed had no scripts." : "None yet: nothing is approved before Start sprint.")}
          </section>
          {sp.started && (
            <section aria-label="Added after Start" className="flex flex-col gap-1.5">
              {heading("Added after Start")}
              <label className="flex items-center gap-2 text-sm">
                <Checkbox checked={st.allowed} disabled={busy} onCheckedChange={() => st.allowed
                  ? act("allowScripts", { on: false }, () => "Allow additional scripts is off. What ran only because it was on now waits.")
                  : (setWarn(true), setSaid({ text: "", bad: false }))} />
                Allow additional scripts
              </label>
              <p className="text-xs text-muted-foreground">{st.allowed ? "On, for every sprint: a script added or changed in a started sprint runs at its point with no question." : "Off: a script added or changed in a started sprint waits here until you approve it. An agent can ask you to; it cannot turn this on."}</p>
              {warn && (
                <div role="alert" data-slot="scripts-warn" className="flex flex-col gap-2 rounded-md border border-destructive/40 p-2 text-sm">
                  <p>With this on, any script an agent adds to a started sprint runs as you, outside every agent's mode, without asking you first. It holds for every sprint until you turn it off.</p>
                  <span className="flex justify-end gap-1">
                    <Button type="button" variant="ghost" size="xs" disabled={busy} onClick={() => setWarn(false)}>Keep off</Button>
                    <Button type="button" variant="outline" size="xs" disabled={busy} onClick={() => act("allowScripts", { on: true }, () => "Allow additional scripts is on, for every sprint.")}>Turn on</Button>
                  </span>
                </div>
              )}
              {!!st.additional.length && <>{heading("Running")}{rows("additional", st.additional, [["Run now", (s) => run(s.name)]], "")}</>}
              {!!st.waiting.length && <>
                {heading("Waiting for you")}
                {rows("waiting", st.waiting, [["Approve", (s) => act("approveScripts", { sprint: lead, hash: st.hash, names: [s.name] }, approved)]], "")}
                {st.waiting.length > 1 && <Button type="button" variant="outline" size="xs" className="self-end" disabled={busy} onClick={() => act("approveScripts", { sprint: lead, hash: st.hash }, approved)}>Approve all</Button>}
              </>}
              {!st.additional.length && !st.waiting.length && <p className="text-xs text-muted-foreground">Nothing added since Start.</p>}
            </section>
          )}
          <section aria-label="In this sprint" className="flex flex-col gap-1.5">
            {heading("In this sprint (hooks.json)")}
            {file === null ? <p role="alert" className="text-xs text-muted-foreground">hooks.json is not a scripts list. Fix or empty the file first.</p>
              : rows("sprint", file, [["Edit", edit],
                ["Save to library", (s) => act("saveScript", { script: s }, () => `In your library: ${s.name}.`)],
                ["Remove", (s) => act("removeScript", { name: s.name, sprint: lead }, () => `Removed from this sprint: ${s.name}. An approved copy still runs until you press Start sprint again.`)]], "No scripts in this sprint.")}
          </section>
          </>}
          <section aria-label="Your library" className="flex flex-col gap-1.5">
            {heading("Your library, for any sprint in any project")}
            {rows("library", lib.library, [["Edit", edit],
              ...(libOnly ? [] : [["Add to sprint", (s: Script) => act("addScript", { name: s.name, sprint: lead }, (r, now) => `In this sprint: ${s.name}.${later(r, s.name, now)}`)] as [string, (s: Script) => void]]),
              ["Remove", (s) => act("removeScript", { name: s.name }, () => `Removed from your library: ${s.name}. Sprints that took a copy keep it.`)]], "Nothing saved yet.")}
          </section>
          <fieldset disabled={busy} aria-label="A script" className="grid grid-cols-2 gap-3 text-sm">
            <label className="flex flex-col gap-1">Name
              <Input name="name" value={form.name} maxLength={60} autoComplete="off" spellCheck={false} onChange={(e) => setForm({ ...form, name: e.target.value })} />
            </label>
            <div className="flex flex-col gap-1">When
              <span className="flex h-8 items-center rounded-md border border-border px-1">
                <ComposerPick label="When" align="start" value={form.point} options={lib.points.map((p) => ({ value: p, label: p }))}
                  onValueChange={(point) => setForm({ ...form, point, blocking: form.blocking && lib.blocking.includes(point) })} />
              </span>
            </div>
            {form.point === "every" && (
              <label className="flex flex-col gap-1">Every (minutes)
                <Input name="every" type="number" min={10} max={120} step={1} value={form.every} onChange={(e) => setForm({ ...form, every: e.target.value })} />
              </label>
            )}
            <label className="col-span-2 flex flex-col gap-1">Command
              <Input name="command" className="font-mono" value={form.command} maxLength={200} autoComplete="off" spellCheck={false} placeholder="/path/to/program argument" onChange={(e) => setForm({ ...form, command: e.target.value })} />
            </label>
            <label className="col-span-2 flex items-center gap-2">
              <Checkbox name="blocking" checked={form.blocking && canBlock} disabled={!canBlock} onCheckedChange={(v) => setForm({ ...form, blocking: !!v })} />
              Blocking: a failure refuses the step (only before a step)
            </label>
          </fieldset>
        </>}
        <DialogFooter className="items-center">
          <p role={said.bad ? "alert" : "status"} data-slot="scripts-said" className={"mr-auto text-xs " + (said.bad ? "text-destructive" : "text-muted-foreground")}>{said.text}</p>
          <Button type="button" variant="ghost" size="sm" onClick={close}>Close</Button>
          <Button type="button" variant={libOnly ? "default" : "outline"} size="sm" disabled={busy || !lib} onClick={() => { const s = typed(); act("saveScript", { script: s }, () => `In your library: ${s.name}.`) }}>Save to library</Button>
          {!libOnly && <Button type="button" size="sm" disabled={busy || !lib} onClick={() => { const s = typed(); act("saveScript", { script: s, sprint: lead }, (r, now) => `In this sprint: ${s.name}.${later(r, s.name, now)}`) }}>Save to sprint</Button>}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
