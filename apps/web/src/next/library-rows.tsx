// The rows of the Library page (library.tsx) and of a project's page: projects, scheduled jobs and prompts, macros and
// skills, each read from the machine that keeps it and changed through P9's own forms (macro-form.tsx, schedule.tsx,
// jobs.tsx, project-skills.tsx). Nothing is kept here: every change goes to the daemon, and the lists are read again.
import * as React from "react"
import { ChevronRightIcon, PlusIcon } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { LIVE, plan, repeat, seen, upper, waits, wentHow, when, wentBad, runsSay } from "../schedule-rules.mjs"
import { ArchivedMark } from "./archived-mark"
import { JobRuns } from "./job-runs"
import JobForm, { type Job, type JobStore } from "./jobs"
import { ORDER, type Macro, type MacroProject } from "./macro-form"
import { Said, WordsWindow, ideaText, memoActs, newIdea, readMemory, type Memo } from "./memory"
import { AddSkill, SkillWindow, why as skillWhy, type Skill, type SkillsApi } from "./project-skills"
import { notDone, refusal } from "../helpers.mjs"

type Answer = { status?: number; body?: any }
type Prompt = { id: string; text: string; paused: boolean; nextRun: string; everyMinutes?: number; last?: string; by: "you" | "agent"; chat: string; home: string; title: string; project: string | null; start?: { provider: string } }
type MacroJob = Extract<Job, { script: object }>
export type LibStore = JobStore & {
  jobs: (job?: object | string) => Promise<Answer & { status: number }>
  allSchedules: () => Promise<Answer>
  runSchedule: (id: string) => Promise<Answer>
  clearSchedules: (ids: string[]) => Promise<Answer>
  jobRuns: (id: string, stop?: true) => Promise<Answer>
  projectMacros: (id: string) => Promise<Answer>
  memory: (body?: object) => Promise<Answer>
  memoryIdeas: () => Promise<Answer>
  memoryLines: (body: object) => Promise<Answer>
  projectMemory: (id: string) => Promise<Answer>
  saveSchedule: (chat: string, schedule: object) => Promise<Answer>
  removeSchedule: (chat: string, id: string, by: string) => Promise<Answer>
}
export type Machine = { id: string | null; name: string; local: boolean; down: boolean; lost?: boolean; listed?: boolean; why?: string; store: LibStore | null } // why: it answers, but cannot be used (its P9 is too old, sign-in needed)
export type Project = { id: string; name: string; folder?: string; machineId?: string }
type Chat = { id: string; title: string; projectId?: string | null; projectName?: string; archived?: boolean; updated?: string; usedAt?: number; worker?: boolean; parentId?: string | null; machineId?: string }
// What NextApp hands the Library page and a project's page. stamp: the lists are read again when it changes; bump changes it.
export type Lib = {
  machines: Machine[]
  projects: Project[]
  archived: Project[] // in no list or picker, but their chats, macros and jobs still name them
  chats: Chat[]
  chatsIn: boolean // every machine's chats are read, so one that is not there is gone
  skills?: SkillsApi
  stamp: number
  bump: () => void
  openProject: (id: string) => void
  openChat: (id: string) => void
  newChat: (project: string) => void
  newProject: () => void
  startChat: (project: string | null, text: string) => void // a new chat with text in its box, not sent
  sendIdea: (m: Memo, project: string | null, machine: Machine, chat: string | null, text: string) => void // text in that chat's box, or a new one's (null), not sent
  archive: (p: Project) => void
  // The macro form. ask: on its Delete question; run: what its Save and run does.
  macroForm: (at: { project: MacroProject; macro: Macro | null; ask?: boolean; run: (m: Macro) => void }) => void
  schedForm: (chat: string, id: string) => void // a chat's Schedule dialog, on that prompt
  runMacro: (project: string, macro: Macro, chat: string | null) => void // null: in a new chat
}
export type Tab = "projects" | "schedules" | "macros" | "skills" | "ideas" | "rules" | PageTab
type PageTab = "decisions" | "pageIdeas" // on a project's page only
type Kind = { kind: "project"; raw: Project } | { kind: "job"; raw: Job } | { kind: "prompt"; raw: Prompt }
  | { kind: "macro"; raw: Macro & { trusted?: boolean }; of: MacroProject; last: boolean } | { kind: "skill"; raw: Skill; of: string | null; scope: string } | { kind: "memo"; raw: Memo }
export type Item = Kind & { key: string; name: string; where: string; project: string | null; machine: Machine; line: string; on?: boolean; bad?: string; at?: number; archived?: boolean; away?: string; hay: string }
type Got = { items?: Item[]; bad?: string }
type Source = { key: string; what: string; machine: Machine; read: () => Promise<Got> }

const one = (s: string) => s.replace(/\s+/g, " ").trim()
const words = refusal
const item = (x: Kind & Omit<Item, "hay" | "kind" | "raw">, text = ""): Item => ({ ...x, hay: `${x.name}\n${x.where}\n${x.machine.name}\n${text}`.toLowerCase() }) as Item
const failed = (last?: string) => (last && /^\S+ not sent/.test(last) ? one(last.replace(/^\S+ /, "")) : undefined)
const projectOf = (lib: Lib, id?: string | null) => lib.projects.find((p) => p.id === id) ?? lib.archived.find((p) => p.id === id)
export const machineOf = (lib: Lib, id: string | null) => {
  const p = projectOf(lib, id)
  return lib.machines.find((m) => m.id === (p?.machineId ?? null)) ?? lib.machines[0]
}

const scheduleItems = (lib: Lib, m: Machine, jobs: Job[], prompts: Prompt[]) => {
  const place = (id?: string | null) => projectOf(lib, id)?.name
  const shared = (x: Job | Prompt) => ({ key: x.id, name: one(x.text), machine: m, on: !x.paused, at: x.paused ? Infinity : Date.parse(x.nextRun) })
  const went = (x: { last?: string }) => x.last && !failed(x.last) && "last: " + one(x.last.replace(/^\S+ /, ""))
  const by = (x: MacroJob) => x.script.by && `set by the chat ${x.script.byTitle ? `“${x.script.byTitle}”` : "that is gone now"}`
  return [
    ...jobs.map((x) => { const of = x.script ? x.script.project : x.start.project; return item({ ...shared(x), kind: "job", raw: x, project: of ?? null, where: place(of) ?? "A project no longer here", bad: x.script ? x.fail && upper(one(x.fail.words)) : failed(x.last),
      line: (x.script ? [plan(x), "runs a macro", x.last && (LIVE.includes(x.last.state) ? "running now" : `${x.fail && wentBad(x.last) ? "last run" : `last: ${wentHow(x.last)},`} ${when(new Date(x.last.started).toISOString())}`), by(x)] : [plan(x), "a new chat each time", went(x)]).filter(Boolean).join(" · ") }, x.text + (x.script ? "\n" + (x.script.byTitle ?? "") : "")) }),
    ...prompts.map((x) => { const bad = failed(x.last), line = (...how: unknown[]) => [...how, x.by === "agent" && "set by its agent", (x.start ? "a new chat each time, from " : "to ") + (x.chat && x.chat !== x.home && !x.start ? lib.chats.find((c) => c.id === x.chat)?.title ?? "another chat" : x.title), went(x)].filter(Boolean).join(" · ")
      return item({ ...shared(x), bad, kind: "prompt", raw: x, project: x.project, where: place(x.project) ?? "No project",
        line: line(plan(x)), away: line("Won't run while archived", !bad?.startsWith("not sent: chat-archived") && bad, repeat(x) || "once") }, x.text + "\n" + x.title) }),
  ].sort((a, b) => a.at! - b.at!)
}

// P9 sends nothing to an archived chat, so its prompts are marked and go last; one still switched on says so (away) in place of its next time.
const archivedLast = (items: Item[], ids: Set<string>) => {
  const [open, shut] = [false, true].map((is) => items.filter((x) => (x.kind === "prompt" && ids.has(x.raw.chat)) === is))
  return [...open, ...shut.map((x): Item => ({ ...x, archived: true, ...(x.on && { bad: undefined, line: x.away! }) }))]
}

// Where a tab's rows come from, this machine's first: one read per machine (schedules, the skills for every chat) or per
// project (macros, its skills), so one that fails or hangs holds up no other.
function sources(lib: Lib, tab: Tab, only: string | null): Source[] {
  if (only && !projectOf(lib, only)) return [] // in no list, as after its machine was unlinked: no other machine is asked for it
  const machines = only ? [machineOf(lib, only)] : lib.machines
  const projects = only ? [projectOf(lib, only) ?? []].flat() : machines.flatMap((m) => lib.projects.filter((p) => machineOf(lib, p.id) === m))
  if (tab === "schedules") return machines.map((m) => ({ key: "m:" + m.id, what: "the schedules", machine: m, read: async () => {
    const [j, s] = await Promise.all([m.store!.jobs(), m.store!.allSchedules()])
    const jobs = j.status === 200 ? j.body?.jobs : null, prompts = s.status === 200 ? s.body?.schedules : null
    const bad = !jobs ? `The scheduled jobs could not be read: ${words(j)}.` : !prompts ? s.status === 404 ? "The chats' own scheduled prompts are not shown: that P9 is too old to list them. Update it."
      : `The chats' scheduled prompts could not be read: ${words(s)}.` : undefined
    if (!jobs && !prompts) return { bad }
    return { items: scheduleItems(lib, m, jobs ?? [], prompts ?? []), bad }
  } }))
  if (tab === "macros") return projects.map((p) => { const m = machineOf(lib, p.id); return { key: p.id, what: p.name + "'s macros", machine: m, read: async () => {
    const r = await m.store!.projectMacros(p.id)
    if (r.status !== 200 || !Array.isArray(r.body?.macros)) return { bad: `${p.name}: its macros could not be read: ${words(r)}.` }
    const of = { id: p.id, name: p.name, macros: r.body.macros as Macro[] }
    return { bad: r.body.damaged ? `${p.name}: some entries in its macros file could not be read. The others still run.` : undefined,
      items: of.macros.map((x: Macro & { trusted?: boolean }) => item({ kind: "macro", raw: x, of, last: r.body.last === x.id, key: p.id + ":" + x.id, name: x.name, where: p.name, project: p.id, machine: m,
        bad: x.trusted === false ? "Changed outside P9" : undefined,
        line: [x.kind === "prompt" ? "Prompt" : "Command", x.key, r.body.last === x.id && "run last", one((x.kind === "prompt" ? x.text : x.command) ?? "").slice(0, 160)].filter(Boolean).join(" · ") }, (x.command ?? "") + (x.text ?? ""))) }
  } } })
  if (tab === "ideas" || tab === "rules" || tab === "decisions" || tab === "pageIdeas") return machines.map((m) => ({ key: "m:" + m.id, what: tab === "rules" ? "the rules" : tab === "decisions" ? "the decisions" : "the ideas", machine: m, read: async () => {
    const { rows, bad } = await readMemory(m.store!, tab, tab === "ideas" || tab === "rules" ? null : only)
    return { bad, items: rows?.map(({ raw, project, line }) => item({ kind: "memo", raw, key: m.id + raw.id, project, line, machine: m, name: raw.what === "own" ? "Your rules for every chat" : one(raw.words),
      where: raw.what === "own" ? "" : project ? tab === "ideas" || tab === "rules" ? projectOf(lib, project)?.name ?? "A project no longer here" : "" : raw.every ? "Every chat" : "No project" }, raw.words + "\n" + (raw.topic ?? ""))) }
  } }))
  if (tab === "skills" && lib.skills) {
    const api = lib.skills
    const from = (id: string | null, name: string | null, m: Machine): Source => ({ key: "s:" + (id ?? "all"), what: name ? name + "'s skills" : "the skills for every chat", machine: m, read: async () => {
      const r = await api.list(id)
      if (r.status !== 200) return { bad: `${name ? name + ": its" : "The"} skills${name ? "" : " for every chat"} could not be read: ${skillWhy(r)}.` }
      return { items: (r.body?.skills ?? []).map((x) => item({ kind: "skill", raw: x, of: id, scope: name ? "this project" : "every chat", key: (id ?? "all") + ":" + x.name, name: x.name, where: name ?? "Every chat", project: name ? id : null, machine: m,
        on: x.on && !x.changed, bad: x.changed ? "Changed since it was switched on" : x.problem, line: [x.on ? "On" : "Off", one(x.description ?? "")].filter(Boolean).join(" · ") }, x.description)) }
    } })
    return [...(only ? [] : machines.map((m) => from(m.local ? null : m.id, null, m))), ...projects.map((p) => from(p.id, p.name, machineOf(lib, p.id)))]
  }
  return []
}

// A tab's rows, in the sources' order. Each source is shown as it answers; a failed read keeps its last rows and says so.
export function useItems(lib: Lib, tab: Tab, only: string | null) {
  const from = tab === "projects" ? [] : sources(lib, tab, only)
  const [got, setGot] = React.useState<Record<string, Got>>({})
  const ref = React.useRef(from); ref.current = from
  const turn = React.useRef(0), late = React.useRef<Record<string, Got>>({}), timer = React.useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const read = React.useCallback(() => {
    const n = ++turn.current
    for (const s of ref.current) if (!s.machine.down && s.machine.store) void s.read().catch(() => ({ bad: `Could not read ${s.what}.` })).then((r: Got) => {
      if (n !== turn.current) return // a newer read is out
      late.current[s.key] = r
      timer.current ??= setTimeout(() => { // answers that come together are drawn together
        timer.current = undefined; const now = late.current; late.current = {}
        setGot((was) => { const next = { ...was }; for (const k in now) next[k] = { items: now[k].items ?? was[k]?.items, bad: now[k].bad }; return next })
      }, 16)
    })
  }, [])
  const shape = from.map((s) => s.key + s.machine.down + !!s.machine.store).join()
  React.useEffect(() => { read() }, [read, shape, lib.stamp])
  React.useEffect(() => {
    window.addEventListener("focus", read)
    const t = tab === "schedules" ? setInterval(read, 60000) : undefined // their next run and last result move on by themselves
    return () => { window.removeEventListener("focus", read); clearInterval(t); clearTimeout(timer.current); turn.current++ }
  }, [read, tab])
  const shut = tab === "schedules" ? lib.chats.filter((c) => c.archived).map((c) => c.id).join() : "" // as the chat list has it now, so a chat brought back changes its rows at once
  const items = React.useMemo(() => {
    if (tab === "projects") return lib.machines.flatMap((m) => lib.projects.filter((p) => machineOf(lib, p.id) === m && (!only || p.id === only)).map((p) => {
      const n = lib.chats.filter((c) => c.projectId === p.id && !c.archived).length
      return item({ kind: "project", raw: p, key: p.id, name: p.name, where: "", project: p.id, machine: m, line: [n === 1 ? "1 chat" : `${n} chats`, p.folder].filter(Boolean).join(" · ") }, p.folder)
    }))
    const all = archivedLast(ref.current.flatMap((s) => got[s.key]?.items ?? []), new Set(shut.split(",")))
    return only ? all.filter((x) => x.project === only) : all
  }, [got, tab, only, shape, shut, tab === "projects" && lib.projects, tab === "projects" && lib.chats]) // eslint-disable-line react-hooks/exhaustive-deps
  const down = (only && tab !== "projects" ? [machineOf(lib, only)] : lib.machines).filter((m) => m.down || m.lost) // not read now: said at once, in quiet words until it is lost. From the machines, not the sources: a lost one lists no projects
  if (only && tab !== "projects" && !projectOf(lib, only)) return { items: [], say: ["This project is no longer listed here."], reading: [] }
  const say = [...down.map((m) => m.why ? `${m.why} ${items.some((x) => x.machine.id === m.id) ? "What it had when last read is shown." : "What it keeps is not shown."}` : !m.lost ? `Connecting to ${m.local ? "P9 on this computer" : m.name}…` : `${m.local ? "P9 on this computer" : m.name} can't be reached. ${items.some((x) => x.machine === m || x.machine.id === m.id) ? "What it had when last read is shown." : "What it keeps is not shown."}`),
    ...from.flatMap((s) => (got[s.key]?.bad && !down.includes(s.machine) ? [(lib.machines.length > 1 && s.key.startsWith("m:") ? s.machine.name + ": " : "") + got[s.key].bad!] : []))]
  return { items, say, reading: from.filter((s) => !got[s.key] && !down.includes(s.machine)).map((s) => s.what) }
}

// The windows a row or New opens. at: which one; node: it, to draw once in the page.
export function useWindows(lib: Lib) {
  const [at, setAt] = React.useState<{ job: Job | null; project: string | null; machine?: Machine; macro?: string } | { run: Macro; project: string } | { idea: Memo; project: string | null; machine: Machine } | { add: string | null; scope: string } | null>(null)
  const [memo, setMemo] = React.useState<Parameters<typeof WordsWindow>[0]["at"] | null>(null)
  const [skill, setSkill] = React.useState<{ id: string | null; skill: Skill; scope: string } | null>(null)
  const [did, setDid] = React.useState("") // what the last press did, where its row cannot show it
  const close = () => setAt(null)
  const run = (project: string, m: Macro) => setAt({ run: m, project })
  const [q, setQ] = React.useState("")
  // Which chats the window offers. An idea may go to any open chat that can be reached, those of its own project first.
  const ofIdea = (c: Chat) => at && "idea" in at && (c.projectId ?? null) === at.project
  const reached = (c: Chat) => !(lib.machines.find((m) => m.id === (c.machineId ?? null)) ?? lib.machines[0]).down
  const chats = at && "run" in at ? lib.chats.filter((c) => c.projectId === at.project && !c.archived)
    : at && "idea" in at ? lib.chats.filter((c) => !c.archived && !c.worker && !c.parentId && reached(c) && `${c.title}\n${c.projectName ?? ""}`.toLowerCase().includes(q.trim().toLowerCase()))
      .sort((a, b) => Number(ofIdea(b)) - Number(ofIdea(a)) || (b.usedAt ?? 0) - (a.usedAt ?? 0)) : []
  const pick = (chat: string | null) => { close(); if (at && "run" in at) lib.runMacro(at.project, at.run, chat); else if (at && "idea" in at) lib.sendIdea(at.idea, at.project, at.machine, chat, ideaText(at.idea, chat, lib)) }
  // An archived project is offered only for its own job, or from its own page.
  const own = at && "job" in at ? at.job?.start?.project ?? at.job?.script?.project ?? at.project : null
  // The job's machine as it is now, once it has listed its projects: only then is one it does not list gone.
  const of = at && "job" in at && at.job && at.machine && lib.machines.find((m) => m.id === at.machine!.id)
  const node = (<>
    {at && "job" in at && <JobForm job={at.job} project={at.project} macro={at.macro} home={of && !of.down && of.listed !== false ? of.store : null} close={(saved) => { close(); if (saved) lib.bump() }}
      projects={[...lib.projects, ...lib.archived.filter((p) => p.id === own)].flatMap((p) => { const m = machineOf(lib, p.id); return m.store && (at.machine ? m.id === at.machine.id : !m.down) ? [{ id: p.id, name: p.name + (lib.machines.length > 1 ? " · " + m.name : ""), store: m.store }] : [] })} />}
    {at && ("run" in at || "idea" in at) && (
      <Dialog open onOpenChange={(o) => { if (!o) close() }}>
        <DialogContent data-slot="run-macro" className="flex max-h-[calc(100%-2rem)] flex-col sm:max-w-md">
          <DialogTitle className="wrap-anywhere">{"run" in at ? `Run ${at.run.name}` : "Send to chat"}</DialogTitle>
          <DialogDescription>{"run" in at ? "In which chat? It runs in that chat's folder, and the chat opens." : "In which chat? It goes in that chat's message box, and nothing is sent until you send it."}</DialogDescription>
          <Button type="button" variant="outline" size="sm" className="shrink-0 justify-start" onClick={() => pick(null)}>{"idea" in at && <PlusIcon />}<span className="truncate">New chat{"idea" in at && at.project && ` in ${projectOf(lib, at.project)?.name ?? "its project"}`}</span></Button>
          {"idea" in at && <Input type="search" aria-label="Search chats" placeholder="Search chats" value={q} onChange={(e) => setQ(e.currentTarget.value)} className="shrink-0 text-sm" />}
          <div className="flex min-h-0 flex-col gap-0.5 overflow-y-auto">
            {chats.map((c) => (
              <Button key={c.id} type="button" variant="ghost" size="sm" className="shrink-0 justify-start gap-3 font-normal" onClick={() => pick(c.id)}>
                <span className="min-w-0 flex-1 truncate text-left">{c.title}</span>{"idea" in at && !ofIdea(c) && <span className="max-w-[40%] truncate text-xs text-muted-foreground">{c.projectName}</span>}<span className="text-xs text-muted-foreground">{c.updated}</span>
              </Button>
            ))}
            {"idea" in at && !chats.length && <p className="px-2 py-1 text-sm text-muted-foreground">{q.trim() ? "No open chat matches." : "No open chats."}</p>}
          </div>
        </DialogContent>
      </Dialog>
    )}
    {lib.skills && at && "add" in at && (
      <Dialog open onOpenChange={(o) => { if (!o) close() }}>
        <DialogContent data-slot="add-skill" className="sm:max-w-lg">
          <DialogTitle>Add a skill</DialogTitle>
          <DialogDescription>For {at.scope}. It comes in switched off, and opens for you to read first.</DialogDescription>
          <AddSkill id={at.add} api={lib.skills} added={(_, s) => { close(); lib.bump(); if (s) setSkill({ id: at.add, skill: s, scope: at.scope }) }} />
        </DialogContent>
      </Dialog>
    )}
    {lib.skills && <SkillWindow at={skill} api={lib.skills} close={() => setSkill(null)} all={() => lib.bump()} />}
    {memo && <WordsWindow at={memo} lib={lib} close={(saved) => { setMemo(null); if (saved) lib.bump() }} />}
  </>)
  return {
    node, run, did, setDid,
    job: (job: Job | null, project: string | null, machine?: Machine, macro?: string) => setAt({ job, project, machine, macro }),
    macro: (project: MacroProject, macro: Macro | null, ask?: boolean) => lib.macroForm({ project, macro, ask, run: (m) => run(project.id, m) }),
    skill: (id: string | null, s: Skill, scope: string) => setSkill({ id, skill: s, scope }),
    words: setMemo,
    send: (idea: Memo, project: string | null, machine: Machine) => { setQ(""); setAt({ idea, project, machine }) },
    addSkill: (id: string | null, scope: string) => setAt({ add: id, scope }),
  }
}
type Windows = ReturnType<typeof useWindows>

// main: always on the row; the rest are on it where it is wide enough, else in the opened row. gone: its row goes with it.
type Act = { label: string; go: () => void | Promise<Answer>; main?: boolean; fail?: string; gone?: boolean; done?: string }
const OPEN: Answer = {} // an act that only opens its row
function acts(x: Item, lib: Lib, w: Windows): Act[] {
  const st = x.machine.store!
  if (x.kind === "project") return [{ label: "Open page", main: true, go: () => lib.openProject(x.key) }, { label: "New chat", go: () => lib.newChat(x.key) }, { label: "Archive", go: () => lib.archive(x.raw) }]
  if (x.kind === "job" && x.raw.script) { const { id, paused, last } = x.raw, live = last && LIVE.includes(last.state)
    return [
      ...(live ? [{ label: "Stop", main: true, fail: "Not stopped", go: () => st.jobRuns(id, true) }] : []),
      ...(waits(x.raw) ? [{ label: "Review", main: true, go: async () => OPEN }] : [...(live ? [] : [{ label: "Run now", fail: "Not run", go: () => st.runSchedule(id) }]), { label: paused ? "Resume" : "Pause", fail: "Not changed", go: () => st.jobs({ id, paused: !paused }) }]),
      { label: "Edit", main: !waits(x.raw), go: () => w.job(x.raw, x.project, x.machine) },
      { label: "Remove", fail: "Not removed", gone: true, go: () => st.jobs(id) }] }
  if (x.kind === "job") return [
    { label: "Run now", fail: "Not sent", go: () => st.runSchedule(x.raw.id) },
    { label: x.raw.paused ? "Resume" : "Pause", fail: "Not changed", go: () => st.jobs({ id: x.raw.id, paused: !x.raw.paused }) },
    { label: "Edit", main: true, go: () => w.job(x.raw, x.project, x.machine) },
    { label: "Remove", fail: "Not removed", gone: true, go: () => st.jobs(x.raw.id) }]
  if (x.kind === "prompt") { const { id, by, home, paused } = x.raw, mine = by === "you"
    return [
      ...(mine ? [{ label: "Run now", fail: "Not sent", go: () => st.runSchedule(id) }] : []),
      { label: paused ? "Resume" : "Pause", fail: "Not changed", go: () => st.saveSchedule(home, { id, by, paused: !paused }) },
      { label: "Open chat", main: !mine, go: () => lib.openChat(home) },
      ...(mine ? [{ label: "Edit", main: true, go: () => lib.schedForm(home, id) }] : []),
      { label: "Remove", fail: "Not removed", gone: true, go: () => st.removeSchedule(home, id, by) }] }
  if (x.kind === "macro") return [{ label: "Run", go: () => w.run(x.of.id, x.raw) }, ...(x.raw.kind === "command" ? [{ label: "Schedule", go: () => w.job(null, x.of.id, x.machine, x.raw.id) }] : []), { label: "Edit", main: true, go: () => w.macro(x.of, x.raw) }, { label: "Delete", go: () => w.macro(x.of, x.raw, true) }]
  if (x.kind === "memo") return memoActs(x.raw, x.project, x.machine, lib, w.words, w.send)
  const api = lib.skills!, open = () => w.skill(x.of, x.raw, x.scope)
  return [
    // Switching on and Remove go through the window: its SKILL.md is read first, and its Remove is the only one.
    x.raw.on && !x.raw.changed ? { label: "Switch off", fail: "Not switched", go: () => api.set(x.of, x.raw.name, false) } : { label: "Switch on", go: open },
    { label: "View", main: true, go: open },
    { label: "Remove", go: open }]
}
const body = (x: Item) => x.kind === "memo" ? x.raw.words : x.kind === "project" ? x.raw.folder ?? "" : x.kind === "skill" ? x.raw.description : x.kind === "macro" ? (x.raw.kind === "prompt" ? x.raw.text : x.raw.command) ?? "" : x.raw.text

const Row = React.memo(function Row({ x, at, many, down }: { x: Item; at: React.RefObject<{ lib: Lib; w: Windows }>; many: boolean; down: boolean }) {
  const [open, setOpen] = React.useState(false)
  const [busy, setBusy] = React.useState(false)
  const [err, setErr] = React.useState("")
  const li = React.useRef<HTMLLIElement>(null)
  const act = async (a: Act) => {
    setErr(""); at.current!.w.setDid("")
    const p = a.go()
    if (!p) return
    setBusy(true)
    const r = await p.catch((): Answer => ({}))
    setBusy(false)
    if (r === OPEN) return setOpen(true)
    if (r.status !== 200) setErr(notDone(a.fail, r))
    else at.current!.w.setDid(a.done ?? "")
    // The row is about to go: the keyboard goes on from the one after it.
    if (r.status === 200 && a.gone) ((li.current?.nextElementSibling ?? li.current?.previousElementSibling)?.querySelector("button"))?.focus()
    at.current!.lib.bump()
  }
  const all = acts(x, at.current!.lib, at.current!.w), off = busy || down
  const button = (a: Act, className: string) => <Button key={a.label} type="button" variant="ghost" size="xs" disabled={off} className={"max-sm:h-9 " + className} aria-label={`${a.label}: ${x.name.slice(0, 80)}`} onClick={() => void act(a)}>{a.label}</Button>
  const place = [x.where, many && x.machine.name].filter(Boolean).join(" · ")
  return (
    <li ref={li} data-slot="library-row" data-kind={x.kind} data-on={x.on || undefined} className="[contain-intrinsic-size:auto_3.25rem] [content-visibility:auto]">
      <div className="flex items-center gap-2">
        <Button type="button" variant="ghost" aria-expanded={open} onClick={() => setOpen(!open)} className="h-auto min-w-0 flex-1 justify-start gap-2 px-1 py-1.5 text-left font-normal">
          <ChevronRightIcon className={"size-3.5 text-muted-foreground transition-transform motion-reduce:transition-none " + (open ? "rotate-90" : "")} />
          <span className="flex min-w-0 flex-1 flex-col">
            <span className="flex min-w-0 items-baseline gap-2">
              <span className={"truncate text-sm text-foreground" + (x.on && !x.archived ? " dark:text-ring" : "")}>{x.name}</span>
              {place && <span className="max-w-[45%] shrink-0 truncate text-xs text-muted-foreground">{place}</span>}
            </span>
            <span className="flex min-w-0 items-center gap-x-1.5 text-xs text-muted-foreground @max-xl:flex-wrap">
              {x.archived && <ArchivedMark>Archived chat</ArchivedMark>}
              <span className="truncate">{x.bad && <span className="text-destructive">{x.bad} · </span>}{x.line}</span>
            </span>
          </span>
        </Button>
        <span className="flex shrink-0 gap-0.5">{all.map((a) => button(a, a.main ? "" : "hidden @xl:inline-flex"))}</span>
      </div>
      {err && <p role="alert" className="pb-1 pl-7 text-xs text-destructive">{err}</p>}
      {open && (
        <div data-slot="library-open" className="flex flex-col gap-2 pt-1 pr-1 pb-3 pl-7 text-xs">
          {/* Not what JobRuns says below: an approval it waits for, with what changed, or how its last run ended. */}
          {x.bad && !(x.kind === "job" && x.raw.script && (runsSay(x.raw.fail?.key) || (waits(x.raw) && ["macro-changed", "not-approved"].includes(x.raw.fail?.key ?? "")))) && <span className="text-destructive wrap-anywhere">{x.bad}</span>}
          {x.kind === "job" && x.raw.script ? <JobRuns job={x.raw} off={off} read={() => x.machine.store!.jobRuns(x.key)} startChat={(text) => at.current!.lib.startChat(x.project!, text)}
            save={(b) => void act({ label: "Approve", fail: "Not approved", go: () => x.machine.store!.jobs(b) })} />
          : body(x) && <pre tabIndex={0} className="max-h-72 overflow-auto font-mono whitespace-pre-wrap text-foreground wrap-anywhere">{body(x)}</pre>}
          <span className="text-muted-foreground wrap-anywhere">{x.kind === "macro" ? [x.raw.kind === "prompt" ? "Prompt" : "Command", x.raw.key, x.raw.url, x.raw.args?.length && `asks for ${x.raw.args.length} ${x.raw.args.length === 1 ? "input" : "inputs"}`, x.last && "run last"].filter(Boolean).join(" · ")
            : x.kind === "job" && x.raw.script ? <>{x.line}{!!x.raw.script.inputs?.length && <> · inputs: <span className={ORDER}>{seen(x.raw.script.inputs.join(", "))}</span></>} · stops after {x.raw.script.minutes} min</>
            : x.kind === "job" && x.raw.start ? [x.line, x.raw.start.provider, x.raw.start.model, x.raw.start.effort, x.raw.start.mode].filter(Boolean).join(" · ")
            : x.kind === "prompt" ? x.line : x.kind === "skill" ? (x.raw.on ? "On" : "Off") + " for " + x.scope : ""}</span>
          {x.kind === "memo" && <Said m={x.raw} lib={at.current!.lib} />}
          <span className="-ml-2 flex flex-wrap gap-1 @xl:hidden">{all.filter((a) => !a.main).map((a) => button(a, ""))}</span>
        </div>
      )}
    </li>
  )
})

// The Schedules list: the rows, and below them, in their own group, those of archived chats, with one button that removes the
// rows of that group. In the group: a prompt an archived chat keeps for an archived chat (none of them runs). One an open
// chat is part of stays above, and so does one on a machine that cannot be read now, whose chats may be open again.
export function ScheduleRows({ items, lib, w, label }: { items: Item[]; lib: Lib; w: Windows; label: string }) {
  const shut = new Set(lib.chats.filter((c) => c.archived).map((c) => c.id)), away = new Set(lib.machines.filter((m) => m.down || m.lost).map((m) => m.id))
  const old = items.filter((x) => x.kind === "prompt" && shut.has(x.raw.home) && shut.has(x.raw.chat) && !away.has(x.machine.id)), set = new Set(old)
  // The rows shown when Remove all was pressed: what the question counts and all that goes, whatever is listed by then.
  const [asked, setAsked] = React.useState<Item[] | null>(null), [open, setOpen] = React.useState(false), [busy, setBusy] = React.useState(false)
  const n = asked?.length ?? 0, some = (k: number) => (k === 1 ? "1 schedule" : `${k} schedules`)
  const remove = async () => {
    setBusy(true)
    const said = await Promise.all([...new Set(asked!.map((x) => x.machine))].map(async (m) => {
      const ids = asked!.filter((x) => x.machine === m).map((x) => x.key), on = lib.machines.length > 1 ? ` on ${m.name}` : ""
      let r: Answer = { status: 200 }, gone = 0, left = ids.length
      for (let i = 0; r.status === 200 && i < ids.length; i += 1000) { // the most one request may name
        r = await m.store!.clearSchedules(ids.slice(i, i + 1000)).catch((): Answer => ({}))
        if (r.status === 200) gone += r.body?.removed?.length ?? 0, left = ids.length - gone
      }
      if (r.status !== 200) return (gone ? `Removed ${some(gone)}${on}, then stopped. ` : "") + (r.body?.error === "outcome-unknown" ? `No answer yet${on}: they may still be removed.` : `Not removed${on}: ${r.status === 404 ? "that P9 is too old for Remove all. Update it, or remove them one by one" : words(r).replace(/\.$/, "")}.`)
      return `Removed ${some(gone)}${on}.${left ? ` ${left === 1 ? "1 was" : `${left} were`} left: gone already, or the chat is open again.` : ""}`
    }))
    setBusy(false); setOpen(false); w.setDid(said.join(" ")); lib.bump()
  }
  const rest = items.filter((x) => !set.has(x))
  return (<>
    {!!rest.length && <Rows items={rest} lib={lib} w={w} label={label} />}
    {!!old.length && (
      <section aria-label="Archived chats" data-slot="schedules-archived" className="mt-4 flex flex-col gap-1">
        <div className="flex items-center gap-2">
          <h3 className="text-xs font-medium tracking-wide text-muted-foreground uppercase">Archived chats <span className="ml-1 font-normal">{old.length}</span></h3>
          <Button type="button" variant="ghost" size="xs" className="ml-auto text-muted-foreground max-sm:h-9" onClick={() => { w.setDid(""); setAsked(old); setOpen(true) }}>Remove all</Button>
        </div>
        <Rows items={old} lib={lib} w={w} label="Archived chats" />
      </section>
    )}
    <Dialog open={open} onOpenChange={(o) => { if (!o && !busy) setOpen(false) }}>
      <DialogContent data-slot="schedules-remove" showCloseButton={false} finalFocus={() => document.querySelector<HTMLElement>("[data-did]") ?? true} className="sm:max-w-md">
        <DialogTitle>Remove {some(n)} of archived chats?</DialogTitle>
        <DialogDescription>{n === 1 ? "It does not run while its chat is archived. The chat stays" : "They do not run while their chats are archived. The chats stay"} in Archived. This can't be undone.</DialogDescription>
        <DialogFooter>
          <Button variant="outline" autoFocus disabled={busy} onClick={() => setOpen(false)}>Cancel</Button>
          <Button variant="destructive" disabled={busy} onClick={() => void remove()}>Remove {some(n)}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  </>)
}

const FIRST = 100 // drawn at once; the rest follow without holding up a press or a key
export function Rows({ items, lib, w, label }: { items: Item[]; lib: Lib; w: Windows; label: string }) {
  const at = React.useRef({ lib, w }); at.current = { lib, w }
  const [all, setAll] = React.useState(false), down = lib.machines.filter((m) => m.down).map((m) => m.id)
  React.useEffect(() => { React.startTransition(() => setAll(true)) }, [])
  return (
    <ul aria-label={label} className="@container flex flex-col divide-y divide-border">
      {(all ? items : items.slice(0, FIRST)).map((x) => <Row key={x.kind + x.key} x={x} at={at} many={lib.machines.length > 1} down={x.kind !== "project" && down.includes(x.machine.id)} />)}
    </ul>
  )
}

// A project's page: its schedules or its macros, the Library's own rows for that one project.
// away: the page says at its top that the project's machine is, so the list does not say it again.
export function ProjectItems({ lib: all, project, tab, away }: { lib: Lib; project: { id: string; name: string }; tab: "schedules" | "macros" | PageTab; away?: boolean }) {
  // A lost machine lists no projects: this one is kept as last listed, so its lists still name its machine and are not read from this computer. Not once that machine is unlinked.
  const now = projectOf(all, project.id), kept = React.useRef(now); if (now) kept.current = now
  const lib = now || !all.machines.some((m) => m.id === kept.current?.machineId) ? all : { ...all, archived: [...all.archived, kept.current!] }
  const { items, say: words, reading } = useItems(lib, tab, project.id), w = useWindows(lib), title = { macros: "Macros", schedules: "Schedules", decisions: "Decisions", pageIdeas: "Ideas" }[tab]
  const say = away ? [] : kept.current ? words : ["Reading…"] // not listed yet, as before the first read of the projects: that is not "no longer"
  const macros = items.flatMap((x) => (x.kind === "macro" ? [x.raw] : [])), List = tab === "schedules" ? ScheduleRows : Rows
  return (
    <section aria-label={title} data-slot={"project-" + tab} className="flex flex-col gap-1">
      <div className="flex items-center gap-2">
        <h2 className="text-xs font-medium tracking-wide text-muted-foreground uppercase">{title} {!!items.length && <span className="ml-1 font-normal">{items.length}</span>}</h2>
        {tab !== "decisions" && <Button type="button" variant="ghost" size="xs" className="ml-auto text-muted-foreground" disabled={away || !projectOf(lib, project.id) || machineOf(lib, project.id).down || (tab === "macros" && !!reading.length)}
          onClick={() => (tab === "pageIdeas" ? w.words(newIdea(lib, project.id)) : tab === "macros" ? w.macro({ ...project, macros }, null) : w.job(null, project.id))}>{tab === "pageIdeas" ? "Add idea" : tab === "macros" ? "New macro" : "New job"}</Button>}
      </div>
      {say.map((s) => <p key={s} role="status" className="text-xs text-muted-foreground">{s}</p>)}
      {tab === "schedules" && w.did && <p role="status" data-did tabIndex={-1} className="text-xs text-muted-foreground">{w.did}</p>}
      {items.length ? <List items={items} lib={lib} w={w} label={title} /> : !reading.length && !say.length && (
        <p className="text-sm text-muted-foreground">{away ? "Not shown." : tab === "decisions" ? "None yet. What you decide in this project's chats is kept here, and new chats read it." : tab === "pageIdeas" ? "No ideas yet. One you raise in a chat is kept here." : tab === "macros" ? "No macros yet. One runs a command or sends a prompt from any chat in this project." : "Nothing scheduled in this project."}</p>
      )}
      {w.node}
    </section>
  )
}
