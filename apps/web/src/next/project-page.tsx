import * as React from "react"
import { AlertTriangleIcon, FolderIcon, PlusIcon } from "lucide-react"

import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from "@/components/ui/dialog"
import { Textarea } from "@/components/ui/textarea"

// A project's page on /next: its name and line, where its chats start, its instructions and its chats. The daemon's
// record (GET /projects/:id) as the old page reads it (projects-view.mjs openProject); the chats are the store's own
// rows, so a chat starting or ending shows without reading the project again. The name, the line and the instructions
// are edited in place and saved with POST /projects/:id, as on the old page; Delete asks first.
type Project = {
  id: string
  name: string
  about?: string
  work: { kind: string; folder: string | null }
  found: boolean
  instructions?: string
}
type Row = { id: string; title: string; updated: string; state: string; archived: boolean; projectId: string | null }
type Read = { status?: number; body?: { project?: Project; error?: string; moved?: string[] } }

const STATE: Record<string, string> = { running: "Working", "needs-review": "Needs you" }

// Instructions typed and refused by the daemon, per project: kept for the session and sent again, so a refusal never
// loses text (the old page's instrDrafts).
const drafts = new Map<string, string>()
const SAVE_AFTER_MS = 600

// The name or the line, edited where it is shown: saved when the box is left or Enter is pressed. Escape, an empty
// name or a refused save puts the shown text back.
function Field({ label, value, placeholder, onSave, className }: {
  label: string
  value: string
  placeholder?: string
  onSave: (v: string) => Promise<boolean>
  className: string
}) {
  const [v, setV] = React.useState(value)
  const skip = React.useRef(false)
  React.useEffect(() => setV(value), [value])
  return (
    <Input
      data-slot="inline-edit" // text until hovered or focused, not the kit's filled field
      aria-label={label}
      title="Click to edit"
      placeholder={placeholder}
      maxLength={label === "Project name" ? 120 : 400}
      value={v}
      onChange={(e) => setV(e.currentTarget.value)}
      onKeyDown={(e) => {
        if (e.key === "Enter") e.currentTarget.blur()
        if (e.key === "Escape") { e.stopPropagation(); skip.current = true; setV(value); e.currentTarget.blur() }
      }}
      onBlur={async () => {
        if (skip.current) { skip.current = false; return }
        const tidy = v.replace(/\s+/g, " ").trim()
        setV(tidy)
        if (!(await onSave(tidy))) setV(value)
      }}
      className={"-mx-1 h-auto border-transparent px-1 py-0 hover:border-border focus-visible:border-ring focus-visible:ring-0 dark:bg-transparent " + className}
    />
  )
}

export function ProjectPage({ id, read, update, remove, chats, onOpenChat, onNewChat, onClose }: {
  id: string
  read: (id: string) => Promise<Read>
  update: (id: string, body: Record<string, string>) => Promise<Read>
  remove: (id: string) => Promise<Read>
  chats: Row[]
  onOpenChat: (id: string) => void
  onNewChat: () => void
  onClose: () => void
}) {
  const [got, setGot] = React.useState<{ id: string; project?: Project; gone?: boolean; failed?: boolean; deleted?: { name: string; moved: number } } | null>(null)
  const [all, setAll] = React.useState(false)
  const [tries, setTries] = React.useState(0)
  const [note, setNote] = React.useState("")
  const [editing, setEditing] = React.useState(false)
  const [text, setText] = React.useState("")
  const [saved, setSaved] = React.useState(false)
  const [asking, setAsking] = React.useState(false)
  const [busy, setBusy] = React.useState(false)
  const timer = React.useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  // The text typed but not yet sent, so leaving the page sends it instead of dropping it.
  const pending = React.useRef<{ pid: string; v: string } | null>(null)
  const sendRef = React.useRef(update)
  sendRef.current = update
  React.useEffect(() => {
    let live = true
    setAll(false); setEditing(false); setNote(""); setAsking(false)
    read(id).then((r) => {
      if (!live) return
      if (r?.status === 200 && r.body?.project) setGot({ id, project: r.body.project })
      else setGot({ id, gone: r?.status === 404, failed: r?.status !== 404 })
    })
    return () => { live = false }
  }, [id, read, tries])
  const p = got?.id === id ? got.project : undefined
  const adopt = (project: Project) => setGot((g) => (g?.id === project.id ? { ...g, project } : g))
  const said = (r: Read) => `Not saved: ${r?.body?.error ?? (r?.status ? "P9 answered " + r.status : "no answer from P9")}.`

  const saveField = async (key: "name" | "about", v: string) => {
    if (!p || (key === "name" && !v)) return false
    if (v === (p[key] ?? "")) return true
    const r = await update(p.id, { [key]: v })
    if (r?.status === 200 && r.body?.project) { setNote(""); adopt(r.body.project); return true }
    setNote(said(r)); return false
  }
  // Saves what is in the box; true when nothing is left unsaved. Text typed while a save is out stays a draft.
  const saveText = async (v: string) => {
    if (!p) return true
    clearTimeout(timer.current); pending.current = null
    if (v === (p.instructions ?? "")) { drafts.delete(p.id); return true }
    drafts.set(p.id, v)
    const r = await update(p.id, { instructions: v })
    if (r?.status !== 200 || !r.body?.project) { setNote(said(r)); return false }
    if (drafts.get(p.id) === v) drafts.delete(p.id)
    setNote(""); adopt(r.body.project); setSaved(true); setTimeout(() => setSaved(false), 1500)
    return !drafts.has(p.id)
  }
  const type = (v: string) => {
    setText(v); clearTimeout(timer.current)
    if (p) { drafts.set(p.id, v); pending.current = { pid: p.id, v } }
    timer.current = setTimeout(() => saveText(v), SAVE_AFTER_MS)
  }
  const edit = async () => {
    if (!p) return
    if (!editing) { setText(drafts.get(p.id) ?? p.instructions ?? ""); setEditing(true); return }
    if (await saveText(text)) setEditing(false)
  }
  React.useEffect(() => () => {
    clearTimeout(timer.current)
    const q = pending.current
    if (q) sendRef.current(q.pid, { instructions: q.v }).then((r) => { if (r?.status === 200 && drafts.get(q.pid) === q.v) drafts.delete(q.pid) })
  }, [])
  const kidsAll = chats.filter((c) => c.projectId === id)
  const del = async () => {
    if (!p) return
    setBusy(true)
    const r = await remove(p.id)
    setBusy(false); setAsking(false)
    if (r?.status === 200) { drafts.delete(p.id); setGot({ id, deleted: { name: p.name, moved: r.body?.moved?.length ?? 0 } }) }
    else setNote(`Not deleted: ${r?.body?.error ?? (r?.status ? "P9 answered " + r.status : "no answer from P9")}.`)
  }
  const kids = chats.filter((c) => c.projectId === id && !c.archived)
  const lines = (p?.instructions ?? "").split("\n")
  const rest = lines.length - 3

  return (
    <div data-slot="project-page" className="mt-6 flex flex-col gap-6">
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1">
          {p ? (
            <>
              <h1 className="text-lg font-medium text-foreground">
                <Field label="Project name" value={p.name} onSave={(v) => saveField("name", v)} className="truncate text-lg md:text-lg" />
              </h1>
              <Field label="What it is about" value={p.about ?? ""} placeholder="Add a line about what this project is for" onSave={(v) => saveField("about", v)} className="mt-1 text-sm text-muted-foreground placeholder:text-muted-foreground/60" />
            </>
          ) : (
            <h1 className="truncate text-lg font-medium text-foreground">{got?.id === id && got.deleted ? got.deleted.name : got?.id === id && got.gone ? "Project not found" : "Project"}</h1>
          )}
          {note && <p role="status" className="mt-1 text-xs text-destructive">{note}</p>}
        </div>
        {p && (
          <Button type="button" size="sm" title="Starts in the work folder, with the instructions" onClick={onNewChat}>
            <PlusIcon /> New chat
          </Button>
        )}
        <Button type="button" variant="ghost" size="sm" onClick={onClose}>Done</Button>
      </div>

      {got?.id !== id ? (
        <p role="status" className="text-sm text-muted-foreground">Reading the project…</p>
      ) : got.deleted ? (
        <p role="status" className="text-sm text-muted-foreground">
          Deleted.{got.deleted.moved ? ` Its ${got.deleted.moved} chat${got.deleted.moved > 1 ? "s are" : " is"} now outside any project.` : ""}
        </p>
      ) : got.gone ? (
        <p role="status" className="text-sm text-muted-foreground">This project was deleted or archived.</p>
      ) : got.failed ? (
        <p role="status" className="text-sm text-muted-foreground">
          Could not read this project.{" "}
          <Button type="button" variant="link" size="xs" className="h-auto p-0" onClick={() => setTries((n) => n + 1)}>Try again</Button>
        </p>
      ) : p && (
        <>
          {p.found ? (
            <div data-slot="project-folder" className="flex items-center gap-2 text-sm text-muted-foreground">
              <FolderIcon className="size-4 shrink-0" />
              <span>Work folder</span>
              {p.work.kind === "p9"
                ? <span className="text-foreground">P9's folder for this project</span>
                : <span className="min-w-0 truncate font-mono text-xs text-foreground" title="Chats in this project start here">{p.work.folder}</span>}
            </div>
          ) : (
            <div data-slot="project-folder" role="status" className="flex items-start gap-2 rounded-lg border border-border p-3 text-sm">
              <AlertTriangleIcon className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
              <div>
                <div className="font-medium text-foreground">Folder not found</div>
                <div className="text-muted-foreground">{p.work.folder ?? "Its folder"} was moved or deleted. New chats in this project can't start until P9 knows where it is.</div>
              </div>
            </div>
          )}

          <section aria-labelledby="pj-instr" className="flex flex-col gap-1.5">
            <div className="flex items-center gap-2">
              <h2 id="pj-instr" className="text-xs font-medium tracking-wide text-muted-foreground uppercase">Instructions</h2>
              {saved && <span role="status" className="text-xs text-muted-foreground">Saved</span>}
              <Button type="button" variant="ghost" size="xs" className="ml-auto text-muted-foreground" onClick={edit}>{editing ? "Save" : "Edit"}</Button>
            </div>
            {editing ? (
              <>
                <Textarea aria-label="Instructions" rows={6} maxLength={32000} value={text} placeholder="A few lines every chat in this project should follow" onChange={(e) => type(e.currentTarget.value)} autoFocus />
                {drafts.has(p.id) && note && <p className="text-xs text-muted-foreground">Kept here, not saved yet. It is sent again as you type, or when you press Save.</p>}
              </>
            ) : p.instructions ? (
              <>
                <p className="text-sm whitespace-pre-wrap text-foreground">{(all ? lines : lines.slice(0, 3)).join("\n")}</p>
                {rest > 0 && (
                  <Button type="button" variant="ghost" size="xs" className="self-start px-0 text-muted-foreground" aria-expanded={all} onClick={() => setAll((a) => !a)}>
                    {all ? "Show fewer lines" : `Show ${rest} more line${rest > 1 ? "s" : ""}`}
                  </Button>
                )}
              </>
            ) : (
              <p className="text-sm text-muted-foreground">None yet. Add a few lines every chat in this project should follow.</p>
            )}
          </section>

          <section aria-labelledby="pj-chats" className="flex flex-col gap-1">
            <h2 id="pj-chats" className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
              Chats {kids.length > 0 && <span className="ml-1 font-normal">{kids.length}</span>}
            </h2>
            {kids.length ? kids.map((c) => (
              <Button key={c.id} type="button" variant="ghost" data-slot="project-chat" className="h-auto justify-start gap-3 px-2 py-1.5 text-left font-normal" onClick={() => onOpenChat(c.id)}>
                <span className="min-w-0 flex-1 truncate text-sm text-foreground">{c.title}</span>
                {STATE[c.state] && <span className="shrink-0 text-xs text-muted-foreground">{STATE[c.state]}</span>}
                <span className="shrink-0 text-xs text-muted-foreground">{c.updated}</span>
              </Button>
            )) : (
              <p className="text-sm text-muted-foreground">No chats yet. Start one with New chat.</p>
            )}
          </section>

          <div>
            <Button type="button" variant="ghost" size="xs" className="px-0 text-muted-foreground hover:text-destructive" onClick={() => setAsking(true)}>Delete project…</Button>
          </div>
          <Dialog open={asking} onOpenChange={(o) => { if (!busy) setAsking(o) }}>
            <DialogContent className="sm:max-w-md">
              <DialogTitle>Delete “{p.name}”?</DialogTitle>
              <DialogDescription>
                {p.work.kind === "p9"
                  ? "Deletes the project's instructions, its files and P9's folder for it, with anything its chats saved there."
                  : `Deletes P9's notes and added files for this project. Your folder${p.work.folder ? " at " + p.work.folder : ""} is not touched.`}
                {kidsAll.length > 0 && ` Its ${kidsAll.length} chat${kidsAll.length > 1 ? "s move" : " moves"} out of the project and ${kidsAll.length > 1 ? "are" : "is"} kept.`}
              </DialogDescription>
              <DialogFooter>
                <Button type="button" variant="outline" disabled={busy} onClick={() => setAsking(false)}>Cancel</Button>
                <Button type="button" variant="destructive" disabled={busy} onClick={del}>Delete project</Button>
              </DialogFooter>
            </DialogContent>
          </Dialog>
        </>
      )}
    </div>
  )
}
