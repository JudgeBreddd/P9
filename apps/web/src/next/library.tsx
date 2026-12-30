// The Library: one page for what P9 keeps on every linked machine, a tab each for projects, schedules, macros and skills,
// with one project filter and one search box over all of them. Its rows and their windows are library-rows.tsx's.
import * as React from "react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { LIBRARY } from "@/components/ui/sidebar-nav"
import { Pick } from "./settings"
import { Rows, ScheduleRows, machineOf, useItems, useWindows, type Lib, type Tab } from "./library-rows"
import { newIdea } from "./memory"

const TABS: [Tab, string][] = [["projects", "Projects"], ["schedules", "Schedules"], ["macros", "Macros"], ["skills", "Skills"], ["ideas", "Ideas"], ["rules", "Rules"]]
const EMPTY: Partial<Record<Tab, string>> = {
  projects: "No projects yet. A project keeps the chats, files, macros and skills of one piece of work together.",
  schedules: "Nothing scheduled. A job sends a prompt to a new chat, or runs a macro, at the times you set.",
  macros: "No macros yet. A macro runs a command or sends a prompt with one press, in any chat of its project.",
  skills: "No skills yet. A skill is a folder holding SKILL.md, or one .md file, that agents read once you switch it on.",
  ideas: "No ideas yet. One you raise in a chat is kept here, or add one yourself.",
  rules: "P9 has learned nothing for it yet. What you write for one project is the Instructions on its page.",
}
const NEW: Partial<Record<Tab, string>> = { projects: "New project", schedules: "New job", macros: "New macro", skills: "Add skill", ideas: "Add idea" }
const KEY = "p9-library-tab"

export default function Library({ lib, onClose }: { lib: Lib | null; onClose: () => void }) {
  const [tab, setTab] = React.useState<Tab>(() => TABS.find(([id]) => id === localStorage.getItem(KEY))?.[0] ?? "projects")
  const [project, setProject] = React.useState("")
  const [q, setQ] = React.useState("")
  const pick = (to: Tab) => { setTab(to); localStorage.setItem(KEY, to); requestAnimationFrame(() => document.getElementById("ltab-" + to)?.focus()) }
  const onTabKey = (e: React.KeyboardEvent) => {
    const at = TABS.findIndex(([id]) => id === tab)
    const to = ({ ArrowRight: at + 1, ArrowLeft: at + TABS.length - 1, Home: 0, End: TABS.length - 1 } as Record<string, number>)[e.key]
    if (to === undefined) return
    e.preventDefault(); pick(TABS[to % TABS.length][0])
  }
  const only = lib?.projects.some((p) => p.id === project) ? project : "" // archived or deleted meanwhile: all of them
  return (
    <div data-slot="footer-page" data-page="library" className="mt-6 rounded-2xl border border-border bg-panel p-5 max-sm:mt-2 max-sm:p-3">
      <div className="flex items-center justify-between gap-2">
        <h1 className="text-sm font-medium text-foreground">{LIBRARY}</h1>
        <Button type="button" variant="ghost" size="xs" onClick={onClose}>Done</Button>
      </div>
      {!lib ? <p className="mt-2 text-xs text-muted-foreground">This page is read from P9: open it in the app or on a signed-in phone.</p> : (<>
        <div role="tablist" aria-label={LIBRARY} className="mt-3 flex gap-1 max-sm:grid max-sm:grid-cols-3" onKeyDown={onTabKey}>
          {TABS.map(([id, label]) => (
            <Button key={id} id={"ltab-" + id} type="button" role="tab" size="xs" variant={tab === id ? "secondary" : "ghost"} className="max-sm:h-9"
              aria-selected={tab === id} aria-controls="lpanel" tabIndex={tab === id ? 0 : -1} onClick={() => pick(id)}>{label}</Button>
          ))}
        </div>
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <Input type="search" aria-label="Search" placeholder="Search" value={q} onChange={(e) => setQ(e.currentTarget.value)} className="h-7 min-w-32 flex-1 text-sm" />
          <Pick label="Project" value={only} off={false} change={setProject}
            choices={[["", "All projects"], ...lib.projects.map((p) => [p.id, p.name + (lib.machines.length > 1 ? " · " + machineOf(lib, p.id).name : "")] as [string, string])]} />
          <NewButton key={tab} tab={tab} lib={lib} project={only} />
        </div>
        <div id="lpanel" role="tabpanel" aria-labelledby={"ltab-" + tab} className="mt-2">
          <Panel key={tab} tab={tab} lib={lib} project={only} q={q} />
        </div>
      </>)}
    </div>
  )
}

function Panel({ tab, lib, project, q }: { tab: Tab; lib: Lib; project: string; q: string }) {
  const { items, say, reading } = useItems(lib, tab, project || null), w = useWindows(lib), List = tab === "schedules" ? ScheduleRows : Rows
  const want = React.useDeferredValue(q.trim().toLowerCase())
  const hits = React.useMemo(() => { const parts = want.split(/\s+/); return want ? items.filter((x) => parts.every((s) => x.hay.includes(s))) : items }, [items, want])
  // A read still out after a second is named, so a slow machine is not mistaken for an empty one.
  const [slow, setSlow] = React.useState(false)
  React.useEffect(() => { const t = setTimeout(() => setSlow(true), 1000); return () => clearTimeout(t) }, [])
  return (<>
    {[...say, w.did].filter(Boolean).map((s) => <p key={s} role="status" data-slot="library-say" {...(s === w.did && { "data-did": "", tabIndex: -1 })} className="py-1 text-xs text-muted-foreground wrap-anywhere">{s}</p>)}
    {!!reading.length && (slow || !items.length) && <p role="status" className="py-1 text-xs text-muted-foreground">{slow ? `Still reading ${reading.length > 2 ? `${reading.length} lists` : reading.join(" and ")}.` : "Reading…"}</p>}
    {hits.length ? <List items={hits} lib={lib} w={w} label={TABS.find(([id]) => id === tab)![1]} />
      : items.length ? <p data-slot="library-empty" className="py-3 text-sm text-muted-foreground">Nothing here matches “{want}”.</p>
      : !reading.length && !say.length && <p data-slot="library-empty" className="py-3 text-sm text-muted-foreground">{project && tab !== "projects" ? `None in ${lib.projects.find((p) => p.id === project)?.name}. ` : ""}{EMPTY[tab]}</p>}
    {w.node}
  </>)
}

// New: at once where it needs no project or one is picked in the filter, else a menu asks which project it is for.
function NewButton({ tab, lib, project }: { tab: Tab; lib: Lib; project: string }) {
  const w = useWindows(lib)
  const [note, setNote] = React.useState("")
  const start = async (id: string) => {
    setNote("")
    const p = lib.projects.find((x) => x.id === id)
    if (tab === "skills") return w.addSkill(id, p ? "this project" : "every chat")
    if (!p) return
    // The form checks a new macro's name and key against the project's others, so they are read first.
    const r = await machineOf(lib, id).store?.projectMacros(id)
    if (r?.status !== 200 || !Array.isArray(r.body?.macros)) return setNote(`${p.name}'s macros could not be read, so none can be added now.`)
    w.macro({ id, name: p.name, macros: r.body.macros }, null)
  }
  const plain = tab === "ideas" ? () => w.words(newIdea(lib, project)) : tab === "projects" ? lib.newProject : tab === "schedules" ? () => w.job(null, project || null) : project ? () => void start(project) : null
  const here = lib.projects.filter((p) => !machineOf(lib, p.id).down), many = lib.machines.length > 1
  if (tab === "rules" || (tab === "skills" && !lib.skills?.add)) return null
  return (<>
    {plain ? <Button type="button" size="sm" data-slot="library-new" onClick={plain}>{NEW[tab]}</Button> : (
      <DropdownMenu>
        <DropdownMenuTrigger render={<Button type="button" size="sm" data-slot="library-new" disabled={tab === "macros" && !here.length} title={tab === "macros" && !here.length ? "Add a project first: a macro belongs to one." : undefined} />}>{NEW[tab]}</DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="max-h-72 max-w-72 min-w-44 overflow-y-auto">
          {tab === "skills" && lib.machines.filter((m) => !m.down).map((m) => (
            <DropdownMenuItem key={"m" + m.id} onClick={() => w.addSkill(m.local ? null : m.id, "every chat")}>Every chat{many ? " · " + m.name : ""}</DropdownMenuItem>
          ))}
          {here.map((p) => <DropdownMenuItem key={p.id} onClick={() => void start(p.id)}><span className="truncate">{p.name}{many ? " · " + machineOf(lib, p.id).name : ""}</span></DropdownMenuItem>)}
        </DropdownMenuContent>
      </DropdownMenu>
    )}
    {note && <p role="alert" className="w-full text-xs text-destructive">{note}</p>}
    {w.node}
  </>)
}
