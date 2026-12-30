import * as React from "react"
import { AlertTriangleIcon, PlusIcon, SparklesIcon } from "lucide-react"

import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from "@/components/ui/dialog"
import { refusal } from "../helpers.mjs"

// Skills (SECURITY.md § Skills): a project's, on its page beside Instructions and Files, or the all-chats ones in
// Settings (id null). Each is off until the user reads its SKILL.md here and switches it on; a skill whose files changed
// since then is flagged and not handed to agents until it is switched on again. Adding takes a folder on the computer P9
// runs on, browsed to or typed.
export type Skill = { name: string; description: string; on: boolean; changed?: boolean; problem?: string }
type Reply = { status?: number; body?: { skills?: Skill[]; text?: string; files?: { path: string; size: number }[]; digest?: string; changedFiles?: string[]; error?: string; reason?: string; added?: string } }
// A project's skills, or the ones for all projects: null for this P9's, a linked machine's ID for that machine's.
export type SkillsApi = {
  list: (id: string | null) => Promise<Reply>
  add?: (id: string | null, folder: string) => Promise<Reply>
  // The window's or the page's folder picker: a folder, null when the window's folder rules refuse it, undefined on Cancel.
  pick?: () => Promise<string | null | undefined>
  // Whether these skills are kept on the P9 the folder picker shows, not on a linked machine.
  here?: (id: string | null) => boolean
  text: (id: string | null, name: string) => Promise<Reply>
  set: (id: string | null, name: string, on: boolean, digest?: string) => Promise<Reply>
  remove: (id: string | null, name: string) => Promise<Reply>
}

const ERR: Record<string, string> = {
  "skill-exists": "a skill with that name is already here",
  "skill-not-found": "no folder or .md file there",
  "skill-too-large": "it is too large",
  "unknown-skill": "it was already removed",
  "skill-changed": "its files changed while it was open; read it again",
}
export const why = (r: Reply) => (r.body?.reason ?? ERR[r.body?.error ?? ""] ?? refusal(r)).replace(/\.$/, "")

// A skill's window: its SKILL.md and files, Switch on or off, Remove. at: the skill it is open on (null: closed); all: every
// change's answer. Switching on sends the digest of the files shown, so P9 refuses a skill changed since (skill-changed).
export function SkillWindow({ at, api, close, all }: { at: { id: string | null; skill: Skill; scope: string } | null; api: SkillsApi; close: () => void; all: (skills: Skill[]) => void }) {
  type Read = { of: Skill; text?: string; files?: string[]; changed?: string[]; digest?: string; failed?: string }
  const [got, setGot] = React.useState<Read | null>(null)
  const [note, setNote] = React.useState("")
  const [busy, setBusy] = React.useState(false)
  const last = React.useRef(at) // the window's words stay through its own fade-out
  if (at) last.current = at
  const shown = at ?? last.current
  const now = React.useRef(at?.skill); now.current = at?.skill
  const read = async (id: string | null, of: Skill) => {
    setGot({ of })
    const r = await api.text(id, of.name)
    if (now.current === of) setGot(r.status === 200 ? { of, text: r.body?.text ?? "", files: r.body?.files?.map((f) => f.path), changed: r.body?.changedFiles, digest: r.body?.digest } : { of, failed: why(r) })
  }
  React.useEffect(() => { if (at) { setNote(""); void read(at.id, at.skill) } }, [at?.skill]) // eslint-disable-line react-hooks/exhaustive-deps
  const change = async (on: boolean | "remove") => {
    if (!at) return
    const { id, skill } = at, { name } = skill
    setBusy(true)
    const r = on === "remove" ? await api.remove(id, name) : await api.set(id, name, on, on ? it?.digest : undefined)
    setBusy(false)
    if (r.body?.error === "skill-changed") { setNote(`Not switched on: ${name}: ${why(r)}.`); void read(id, skill); return }
    if (r.status !== 200) { setNote(`${on === "remove" ? "Not removed" : "Not switched"}: ${name}: ${why(r)}.`); return }
    if (r.body?.skills) all(r.body.skills)
    close()
  }
  const it = got && got.of === shown?.skill ? got : null
  return (
    <Dialog open={!!at} onOpenChange={(v) => { if (!v) close() }}>
      {shown && (
        <DialogContent data-slot="skill-window" className="sm:max-w-2xl">
          <DialogTitle>{shown.skill.name}</DialogTitle>
          <DialogDescription>
            {shown.skill.changed ? "Its files changed since it was switched on, so agents are not given it. Read it again, then switch it on."
              : shown.skill.on ? "On: agents in " + shown.scope + " see its name and description and read it when the work calls for it."
              : "Off. Read it first: switched on, agents in " + shown.scope + " may follow it and run its scripts under the chat's approvals."}
          </DialogDescription>
          <pre data-slot="skill-text" className="max-h-[50vh] overflow-auto rounded-md bg-muted p-3 text-xs whitespace-pre-wrap">
            {it?.failed ? `Could not read SKILL.md: ${it.failed}.` : it?.text ?? "Reading…"}
          </pre>
          {!!it?.files?.length && (
            <p data-slot="skill-files" className="text-xs text-muted-foreground">
              Files: {it.files.map((f, i) => <React.Fragment key={f}>{i ? ", " : ""}{it.changed?.includes(f) ? <span className="text-destructive">{f} (changed)</span> : f}</React.Fragment>)}
              {it.changed?.filter((f) => !it.files?.includes(f)).map((f) => <span key={f} className="text-destructive">, {f} (removed)</span>)}
            </p>
          )}
          {note && <p role="status" className="text-xs text-destructive">{note}</p>}
          <DialogFooter>
            <Button type="button" variant="ghost" className="mr-auto text-destructive" disabled={busy} onClick={() => void change("remove")}>Remove</Button>
            {shown.skill.on && !shown.skill.changed
              ? <Button type="button" variant="outline" disabled={busy} onClick={() => void change(false)}>Switch off</Button>
              : <Button type="button" disabled={busy || !it?.digest} onClick={() => void change(true)}>{shown.skill.on ? "Switch on again" : "Switch on"}</Button>}
          </DialogFooter>
        </DialogContent>
      )}
    </Dialog>
  )
}

// Adding a skill: a folder on the computer P9 runs on, browsed to or typed. added: the new list and the one that came in.
// away: its machine is lost, so nothing is browsed to; a path typed is refused with the reason and stays.
export function AddSkill({ id, api, away, added }: { id: string | null; api: SkillsApi; away?: boolean; added: (skills: Skill[], skill?: Skill) => void }) {
  const [folder, setFolder] = React.useState("")
  const [note, setNote] = React.useState("")
  const [busy, setBusy] = React.useState(false)
  const add = async (from: string) => {
    if (!api.add || !from || busy) return
    setBusy(true)
    const r = await api.add(id, from)
    setBusy(false)
    if (r.status !== 200) { setNote(`Not added: ${why(r)}.`); return }
    setFolder(""); setNote("")
    if (r.body?.skills) added(r.body.skills, r.body.skills.find((s) => s.name === r.body?.added))
  }
  const browse = async () => {
    const f = await api.pick?.()
    if (f === null) setNote("Not added: P9 may browse only the workspace here. Type the folder's full path instead.")
    else if (f !== undefined) void add(f || ".") // "" is the workspace itself
  }
  return (<>
    <form className="flex flex-wrap items-center gap-2 px-2 pt-1" onSubmit={(e) => { e.preventDefault(); void add(folder.trim()) }}>
      <Input aria-label="Skill folder" value={folder} onChange={(e) => setFolder(e.currentTarget.value)}
        placeholder="Full path, folder or .md" className="h-8 flex-1 basis-48 text-sm" />
      {api.pick && api.here?.(id) !== false && <Button type="button" variant="outline" size="xs" disabled={busy || away} onClick={() => void browse()}>Browse…</Button>}
      <Button type="submit" variant="ghost" size="xs" className="text-muted-foreground" disabled={!folder.trim() || busy}><PlusIcon /> Add skill</Button>
    </form>
    {note && <p role="status" className="px-2 text-xs text-destructive">{note}</p>}
  </>)
}

export default function ProjectSkills({ id, api, initial, scope, away }: { id: string | null; api: SkillsApi; initial?: Skill[]; scope: string; away?: boolean }) {
  const [skills, setSkills] = React.useState<Skill[] | undefined>(initial)
  const [at, setAt] = React.useState<{ id: string | null; skill: Skill; scope: string } | null>(null)
  const show = (skill: Skill) => setAt({ id, skill, scope })

  React.useEffect(() => {
    if (initial) return
    let live = true
    void api.list(id).then((r) => { if (live && r.status === 200) setSkills(r.body?.skills ?? []) })
    return () => { live = false }
  }, [id]) // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <section aria-labelledby={"skills-" + (id ?? "all")} data-slot="project-skills" className="flex flex-col gap-1">
      <h2 id={"skills-" + (id ?? "all")} className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
        Skills {!!skills?.length && <span className="ml-1 font-normal">{skills.filter((s) => s.on).length} of {skills.length} on</span>}
      </h2>
      {skills?.length ? skills.map((s) => (
        <Button key={s.name} type="button" variant="ghost" data-slot="project-skill" data-on={s.on || undefined} disabled={away}
          className="h-auto justify-start gap-3 px-2 py-1 text-left font-normal" onClick={() => show(s)}>
          <SparklesIcon className={s.on ? "size-4 shrink-0 text-foreground" : "size-4 shrink-0 text-muted-foreground"} />
          <span className="flex min-w-0 flex-1 flex-col">
            <span className="truncate text-sm text-foreground">{s.name}</span>
            <span className="truncate text-xs text-muted-foreground">{s.problem ?? s.description}</span>
          </span>
          {s.changed && <span className="flex shrink-0 items-center gap-1 text-xs text-destructive"><AlertTriangleIcon className="size-3.5" /> Changed</span>}
          <span className="shrink-0 text-xs text-muted-foreground">{s.on ? "On" : "Off"}</span>
        </Button>
      )) : skills && (
        <p className="text-sm text-muted-foreground">No skills yet. A skill is a folder holding SKILL.md, or one .md file; agents in {scope} read the ones you switch on.</p>
      )}
      {/* A skill just added opens, to be read before it is switched on. */}
      {api.add && <AddSkill id={id} api={api} away={away} added={(l, s) => { setSkills(l); if (s) show(s) }} />}
      <SkillWindow at={at} api={api} close={() => setAt(null)} all={setSkills} />
    </section>
  )
}
