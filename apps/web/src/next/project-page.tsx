import * as React from "react"
import { cantKeep } from "./phone-chat.mjs"
import { useCantKeep } from "./cant-keep"
import { lazy } from "./lazy"
import { AlertTriangleIcon, FileIcon, FolderIcon, PinIcon, PlusIcon, XIcon } from "lucide-react"

import { MERGE_NAMES, NEEDS_LABEL } from "./github-rows.mjs"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { cn } from "@/lib/utils"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { PROJECT_COLORS, PROJECT_ICONS, ProjectIcon } from "./project-icon"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from "@/components/ui/dialog"
import { Textarea } from "@/components/ui/textarea"
import { ERR } from "../project-rules.mjs"
import { notDone, refusal, touchScreen } from "../helpers.mjs"
import { pickFiles } from "../pick-files.mjs"
import { useEnterLeaves } from "./enter-leaves"
import type { Skill, SkillsApi } from "./project-skills"
import type { Lib } from "./library-rows"

const FolderSprints = lazy(() => import("./folder-sprints"))
const ProjectSkills = lazy(() => import("./project-skills"))
const ProjectItems = lazy(() => import("./library-rows"), "ProjectItems")

// A project's page on /next: its name and line, where its chats start, its instructions and its chats. The daemon's
// record (GET /projects/:id) as the old page reads it; the chats are the store's own
// rows, so a chat starting or ending shows without reading the project again. The name, the line and the instructions
// are edited in place and saved with POST /projects/:id, as on the old page; Delete asks first.
type Project = {
  id: string
  name: string
  about?: string
  icon?: string
  color?: string
  work: { kind: string; folder: string | null }
  found: boolean
  outside?: "allowed" | "taken" | "unconfirmed" // a folder outside the workspace: the project's one yes for it
  github?: { repo: string; folder: string }
  needsLabel?: string
  prMerge?: string // what Approve on a pull request does about merging; none is "me"
  agentFiles?: string[] // the folder's own agent instruction files (AGENTS.md, CLAUDE.md…), read by the agents themselves
  instructions?: string
  files?: { name: string; size: number }[]
  skills?: Skill[]
  sprints?: { lead: string; title: string; prep: boolean; paused?: boolean; started?: { at: number }; closed?: { at: number } }[]
  sprint?: { source: string; setup: string } // every sprint's Clone from and Setup command
}
type Row = { id: string; title: string; updated: string; state: string; archived: boolean; projectId: string | null; pinned?: boolean }
type Read = { status?: number; body?: { project?: Project; error?: string; detail?: string; moved?: string[]; files?: Project["files"] } }

// What the daemon's refusals mean, in the old page's words.
const FILE_ERR: Record<string, string> = {
  "file-exists": "a file with that name is already added",
  "too-many-files": "this project has the most files it can hold (200)",
  "files-unavailable": "P9's folder for this project's files is missing",
  "unknown-file": "it was already removed",
  "request-refused": "P9 refused that name",
}
const MAX_FILE = 4 * 1024 * 1024
const size = (n: number) => n < 1024 ? n + " B" : n < 1048576 ? Math.round(n / 1024) + " KB" : (n / 1048576).toFixed(1) + " MB"

// A sprint's state in the old page's words.
const day = (at: number) => new Date(at).toLocaleDateString([], { month: "short", day: "numeric" })
const sprintState = (sp: NonNullable<Project["sprints"]>[number]) =>
  sp.prep ? "Not started" : sp.closed ? "Closed " + day(sp.closed.at) : sp.paused ? "Paused" : "Started" + (sp.started ? " " + day(sp.started.at) : "")

const STATE: Record<string, string> = { running: "Working", "needs-review": "Needs you" }

// Instructions typed and refused by the daemon, per project: kept for the session and sent again, so a refusal never
// loses text (the old page's instrDrafts).
const drafts = new Map<string, string>()
cantKeep.add(() => (drafts.size ? "a project's instructions, not saved yet" : null))
// The same for the boxes edited in place, by project and field: typed until saved. kept: why it was
// refused, or "" when left by an earlier visit; the page then says it is not saved.
const typed = new Map<string, { v: string; kept?: string }>()
cantKeep.add(() => (typed.size ? "a project's name, description or label, not saved yet" : null))
const TYPED = { name: "name", about: "description", needsLabel: "label" }
type TypedKey = keyof typeof TYPED
const typedAt = (pid: string, key: string) => pid + " " + key
// Each project's saves still out, so its next visit reads the project after
// they land, not before.
const leaving = new Map<string, Promise<unknown>>()
const track = <T,>(pid: string, sent: Promise<T>) => {
  const all = Promise.allSettled([leaving.get(pid), sent])
  leaving.set(pid, all)
  void all.then(() => { if (leaving.get(pid) === all) leaving.delete(pid) })
  return sent
}
// A save that never answers holds the next visit this long; the page then reads what is saved, and again when it lands.
const LEAVE_WAIT_MS = 2000
const SAVE_AFTER_MS = 600

// A one-row text area made as tall as its text, for a browser with no field-sizing (iOS before 26.2). The message box has
// its own (components/ui/composer.tsx), a pinned file that is not edited here.
function fit(el: HTMLTextAreaElement) {
  // Measured at one row, the page can be too short for a moment and the browser scrolls it: put back after.
  const at: [Element, number][] = []
  for (let p = el.parentElement; p; p = p.parentElement) if (p.scrollTop) at.push([p, p.scrollTop])
  el.style.height = "auto"
  el.style.height = `${el.scrollHeight + el.offsetHeight - el.clientHeight}px` // and its borders
  for (const [p, top] of at) if (p.scrollTop !== top) p.scrollTop = top
}

function useFitText(ref: React.RefObject<HTMLElement | null>, value: string, on: boolean) {
  React.useLayoutEffect(() => { if (on && ref.current) fit(ref.current as HTMLTextAreaElement) }, [ref, value, on])
  React.useLayoutEffect(() => {
    const el = ref.current as HTMLTextAreaElement | null
    if (!on || !el) return
    // A new width wraps it anew. Width alone, so writing the height does not feed back into it.
    let width = -1
    const observer = new ResizeObserver(([entry]) => {
      if (entry.contentRect.width === width) return
      width = entry.contentRect.width
      fit(el)
    })
    observer.observe(el)
    return () => observer.disconnect()
  }, [ref, on])
}

// The name or the line, edited where it is shown: saved when the box is left or Enter is pressed. Escape or an empty
// name puts the saved text back.
function Field({ label, value, draft, onDraft, placeholder, max = 400, wrap, onSave, className }: {
  label: string
  value: string
  draft?: string // typed and not saved yet: shown over value
  onDraft: (v: string | null) => void // null: Escape
  placeholder?: string
  max?: number
  wrap?: boolean // grows to show all of a long value, and keeps its line breaks
  onSave: (v: string) => void
  className: string
}) {
  const v = draft ?? value
  const skip = React.useRef(false), newLine = React.useRef(false)
  const box = React.useRef<HTMLElement | null>(null)
  useFitText(box, v, !!wrap && !CSS.supports("field-sizing", "content"))
  useEnterLeaves(box, newLine)
  const Box = wrap ? Textarea : Input
  return (
    <Box
      ref={(el: HTMLElement | null) => { box.current = el }}
      {...(wrap && { rows: 1 })}
      data-slot="inline-edit" // text until hovered or focused, not the kit's filled field
      aria-label={label}
      title="Click to edit"
      placeholder={placeholder}
      maxLength={max}
      value={v}
      onChange={(e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => onDraft(e.currentTarget.value)}
      onKeyDown={(e: React.KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>) => {
        newLine.current = false
        if (e.nativeEvent.isComposing || e.keyCode === 229) return // the keyboard's own key: it takes or drops the word (229: Safari)
        // Not on a touch screen: its keyboard can hold Shift by itself, for the capital at the start of a sentence.
        if (e.key === "Enter" && e.shiftKey && wrap && !touchScreen()) { newLine.current = true; return }
        if (e.key === "Enter") { e.preventDefault(); e.currentTarget.blur() }
        if (e.key === "Escape") { e.stopPropagation(); skip.current = true; onDraft(null); e.currentTarget.blur() }
      }}
      onBlur={() => {
        if (skip.current) { skip.current = false; return }
        if (draft !== undefined) onSave(v === value ? v : wrap ? v.trim() : v.replace(/\s+/g, " ").trim())
      }}
      className={"-mx-1 h-auto border-transparent px-1 py-0 hover:border-border focus-visible:border-ring focus-visible:ring-0 dark:bg-transparent " + className}
    />
  )
}

export function ProjectPage({ id, read, update, remove, addFile, removeFile, skills, lib, onSprint, onScripts, newSprint, sprintSettings, projectGithub, chats, onOpenChat, onNewChat, onClose, onArchive, locate, folderYes, onOpenFolder, foldersOn, away = null }: {
  id: string
  read: (id: string) => Promise<Read>
  update: (id: string, body: Record<string, string>) => Promise<Read>
  remove: (id: string) => Promise<Read>
  addFile: (id: string, name: string, data: string) => Promise<Read>
  removeFile: (id: string, name: string) => Promise<Read>
  skills?: SkillsApi // the Skills block beside Instructions and Files
  lib?: Lib // the Schedules and Macros blocks: the Library page's rows for this project
  onSprint: (lead: string, prep: boolean) => void // a sprint's Setup (prep) or page here
  onScripts: (lead: string) => void // the Sprint scripts window (sprint-scripts.tsx)
  // New sprint and the project's sprint settings: missing in the demo.
  newSprint?: (id: string, title: string) => Promise<{ status?: number; body?: { sprint?: string; error?: string } }>
  sprintSettings?: (id: string, source: string, setup: string) => Promise<Read>
  projectGithub?: (id: string, unlink: boolean) => Promise<Read | null | undefined>
  // The linked machine the project is on, by name: no folder picker here shows its folders, so none is offered.
  foldersOn?: string
  chats: Row[]
  onOpenChat: (id: string) => void
  onNewChat: () => void
  onClose: () => void
  // Archive project (live): the old page's; NextApp archives it, closes the page and offers Undo.
  onArchive?: (p: { id: string; name: string }) => void
  // Locate… on a missing folder: the folder picker, then POST /projects/:id/locate. undefined: Cancel; null: the picker's
  // folder rules refused the pick.
  locate?: (id: string) => Promise<Read | null | undefined>
  // The yes for a folder outside the workspace: a folder asks for it, null takes it back. undefined: Cancel.
  folderYes?: (id: string, folder: string | null) => Promise<Read | null | undefined>
  // Open: the work folder in the Files pane, for a folder inside the workspace (the pane walks the workspace only).
  onOpenFolder?: (dir: string) => void
  away?: string | null // why nothing can be changed now: the project's machine does not answer or is not linked (multi-store projectAway)
}) {
  const [got, setGot] = React.useState<{ id: string; project?: Project; gone?: boolean; failed?: boolean; deleted?: { name: string; moved: number } } | null>(null)
  const [all, setAll] = React.useState(false)
  const [tries, setTries] = React.useState(0)
  const [note, setNote] = React.useState("")
  const [githubBusy, setGithubBusy] = React.useState(false)
  const [githubError, setGithubError] = React.useState("")
  const [found, setFound] = React.useState("") // Locate…'s answer, under the folder line it fixed
  const [editing, setEditing] = React.useState(false)
  const [text, setText] = React.useState("")
  const [saved, setSaved] = React.useState(false)
  const [asking, setAsking] = React.useState(false)
  const [busy, setBusy] = React.useState(false)
  const [over, setOver] = React.useState(false)
  const timer = React.useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  // The text typed but not yet sent, so leaving the page sends it instead of dropping it.
  const pending = React.useRef<{ pid: string; v: string } | null>(null)
  const sendRef = React.useRef(update)
  sendRef.current = update
  React.useEffect(() => {
    let live = true, cap: ReturnType<typeof setTimeout> | undefined
    setAll(false); setEditing(false); setNote(""); setAsking(false)
    const saving = Promise.allSettled([leaving.get(id)])
    const late = Promise.race([saving.then(() => false), new Promise<boolean>((r) => { cap = setTimeout(() => r(true), LEAVE_WAIT_MS) })])
    late.then(() => (live ? read(id) : null)).then((r) => {
      if (!live || !r) return
      for (const key in TYPED) { const at = typedAt(id, key), d = typed.get(at); if (d) typed.set(at, { ...d, kept: d.kept ?? "" }) }
      if (r?.status === 200 && r.body?.project) setGot({ id, project: r.body.project })
      else setGot({ id, gone: r?.status === 404, failed: r?.status !== 404 })
    })
    // A save that took longer than the wait: read again once it lands, so the page shows what was saved.
    void late.then((was) => (was ? saving.then(() => (live ? read(id) : null)) : null)).then((r) => {
      if (live && r?.status === 200 && r.body?.project) adopt(r.body.project)
    })
    return () => { live = false; clearTimeout(cap) }
  }, [id, read, tries])
  const p = got?.id === id ? got.project : undefined
  // Its machine is back: read again, quietly over what is shown.
  const wasAway = React.useRef(away)
  React.useEffect(() => {
    const back = !!wasAway.current && !away; wasAway.current = away
    if (!back) return
    if (!p) return setTries((n) => n + 1)
    let live = true
    void read(id).then((r) => { if (!live) return; if (r?.status === 200 && r.body?.project) adopt(r.body.project); else if (r?.status === 404) setGot({ id, gone: true }) })
    return () => { live = false }
  }, [away]) // eslint-disable-line react-hooks/exhaustive-deps
  const adopt = (project: Project) => setGot((g) => (g?.id === project.id ? { ...g, project } : g))
  // A save's answer takes only the field it saved: an answer that comes late carries the other fields as they were when
  // it was sent, and would put back instructions (or a name) saved since.
  const adoptKey = (project: Project, k: "name" | "about" | "instructions" | "needsLabel" | "prMerge") => setGot((g) => (g?.id === project.id && g.project ? { ...g, project: { ...g.project, [k]: project[k] } } : g))
  const said = (r: Read) => { const plain = (ERR as Record<string, string>)[r?.body?.error ?? ""]
    return plain ? `Not saved. ${plain}` : r?.body?.detail ? `Not saved. ${r.body.detail}` : notDone("Not saved", r) }

  // Saves of each field still out: a value put back while one is out is sent too, or that save (or its retry, live-store
  // updateProject) would land after it.
  const out = React.useRef<Record<string, number>>({})
  const send = async (pid: string, body: Record<string, string>) => {
    const k = Object.keys(body)[0]
    out.current[k] = (out.current[k] ?? 0) + 1
    try { return await update(pid, body) } finally { out.current[k] -= 1 }
  }
  // Each save's number, and the newest answered with a yes: an older answer that comes after it is not shown over it.
  const nth = React.useRef(0), landed = React.useRef<Record<string, number>>({})
  // Hands back why it was not saved, or null once it is.
  const saveField = async (key: TypedKey | "prMerge", v: string) => {
    if (!p || (v === (p[key] ?? "") && !out.current[key])) return null
    const n = ++nth.current, r = await track(p.id, send(p.id, { [key]: v })), ok = r?.status === 200 && !!r.body?.project
    if (ok && n > (landed.current[key] ?? 0)) { landed.current[key] = n; setNote(""); adoptKey(r!.body!.project!, key) }
    // An older merge choice refused after a newer one was saved is over. A box's text is not: it may be typed in again.
    return ok || (key === "prMerge" && n < (landed.current[key] ?? 0)) ? null : said(r)
  }
  const [, redraw] = React.useReducer((n: number) => n + 1, 0)
  // A box edited in place: what is typed stays until that same text is saved, so neither the answer to an earlier save
  // nor a refusal takes it.
  const field = (project: Project, key: TypedKey) => {
    const at = typedAt(project.id, key)
    return {
      value: project[key] ?? "",
      draft: typed.get(at)?.v,
      onDraft: (v: string | null) => {
        if (v === null) typed.delete(at); else typed.set(at, { ...typed.get(at), v })
        redraw()
      },
      onSave: async (v: string) => {
        if (key === "name" && !v) { typed.delete(at); redraw(); return }
        typed.set(at, { ...typed.get(at), v }); redraw()
        const why = await saveField(key, v)
        if (typed.get(at)?.v === v) { if (why === null) typed.delete(at); else typed.set(at, { v, kept: why.replace("Check the name", `Check the ${TYPED[key]}`) }) }
        redraw()
      },
    }
  }
  const unsaved = (...keys: TypedKey[]) => {
    const kept = keys.flatMap((key) => { const why = p && typed.get(typedAt(p.id, key))?.kept; return why === undefined ? [] : [why] })
    return kept.length > 0 && <>
      {[...new Set(kept)].map((why) => why && <p key={why} role="status" className="mt-1 text-xs text-destructive">{why}</p>)}
      <p data-slot="project-kept" role="status" className="mt-1 text-xs text-muted-foreground">Your text is still here. Press Enter to try again.</p>
    </>
  }
  // The icon or colour picked: saved at once, and the page shows it once P9 has it.
  const pick = async (body: { icon: string } | { color: string }) => {
    if (!p) return
    const r = await send(p.id, body)
    if (r?.status === 200 && r.body?.project) {
      const { icon, color } = r.body.project
      setNote(""); setGot((g) => (g?.id === p.id && g.project ? { ...g, project: { ...g.project, icon, color } } : g))
    } else setNote(said(r))
  }
  // Saves what is in the box; true when nothing is left unsaved. Text typed while a save is out stays a draft.
  const saveText = async (v: string) => {
    if (!p) return true
    clearTimeout(timer.current); pending.current = null
    if (v === (p.instructions ?? "") && !out.current.instructions) { drafts.delete(p.id); return true }
    drafts.set(p.id, v)
    const r = await track(p.id, send(p.id, { instructions: v }))
    if (r?.status !== 200 || !r.body?.project) { setNote(said(r)); return false }
    if (drafts.get(p.id) === v) drafts.delete(p.id)
    setNote(""); adoptKey(r.body.project, "instructions"); setSaved(true); setTimeout(() => setSaved(false), 1500)
    return !drafts.has(p.id)
  }
  const textRef = React.useRef(saveText)
  textRef.current = saveText
  const type = (v: string) => {
    setText(v); clearTimeout(timer.current)
    if (p) { drafts.set(p.id, v); pending.current = { pid: p.id, v } }
    timer.current = setTimeout(() => textRef.current(v), SAVE_AFTER_MS) // the newest saveText: it reads the project as saved by then
  }
  const edit = async () => {
    if (!p) return
    if (!editing) { setText(drafts.get(p.id) ?? p.instructions ?? ""); setEditing(true); return }
    if (await saveText(text)) setEditing(false)
  }
  React.useEffect(() => () => {
    clearTimeout(timer.current)
    const q = pending.current
    if (q) track(q.pid, sendRef.current(q.pid, { instructions: q.v }).then((r) => { if (r?.status === 200 && drafts.get(q.pid) === q.v) drafts.delete(q.pid) }))
  }, [])
  // Instructions still waiting to be sent go first (before Setup opens); a refused save stays here with its note.
  // Text typed while that save was out is no refusal: the sprint opens, and the newer text's own timer saves it.
  const openSprint = async (lead: string, prep?: boolean) => {
    const v = pending.current?.v
    if (v !== undefined && p && !(await saveText(v)) && drafts.get(p.id) === v) return
    onSprint(lead, !!prep)
  }
  // New sprint: a title, then the new sprint's Setup opens (nothing starts until Start sprint there). Instructions still
  // waiting to be sent go first, as the old page's kept().
  const [naming, setNaming] = React.useState<string | null>(null)
  // A refusal shows beside the button that was pressed (the dialog, the settings), not in the header scrolled away.
  const [mkErr, setMkErr] = React.useState(""), [delErr, setDelErr] = React.useState(""), [spErr, setSpErr] = React.useState("")
  const refused = (r: Read) => (ERR as Record<string, string>)[r?.body?.error ?? ""] ?? r?.body?.detail ?? notDone("That did not work", r)
  const pickThere = `To choose a folder, open this project in P9 on ${foldersOn}. Its folders can't be shown here.`
  const [taking, setTaking] = React.useState(false)
  const allow = async (folder: string | null) => {
    setTaking(false); setBusy(true)
    const r = await folderYes!(id, folder).catch(() => null)
    setBusy(false)
    if (r === undefined) return
    if (r?.status !== 200 || !r.body?.project) return setNote(refused(r ?? {}))
    const left = (r.body as { left?: number }).left
    setFound(""); setNote(left ? `${left === 1 ? "1 chat" : left + " chats"} in it may still be running. Stop ${left === 1 ? "it" : "them"} yourself.` : ""); adopt(r.body.project)
  }
  const changeGithub = async (unlink: boolean) => {
    if (!projectGithub) return
    setGithubError("")
    setGithubBusy(true)
    try {
      const r = await projectGithub(id, unlink)
      if (r === undefined) return
      if (r?.status === 200 && r.body?.project) { if (unlink) typed.delete(typedAt(id, "needsLabel")); return adopt(r.body.project) }
      const why: Record<string, string> = {
        "folder-unavailable": "Choose a checkout P9 can access.",
        "checkout-root-required": "Choose the checkout’s top folder.",
        "github-origin-required": "Choose a checkout with a single GitHub origin URL.",
      }
      setGithubError(r === null ? why["folder-unavailable"] : why[r.body?.error ?? ""] ?? refused(r))
    } finally { setGithubBusy(false) }
  }
  const makeSprint = async () => {
    const title = naming?.trim()
    if (!p || !newSprint || !title) return
    if (pending.current && !(await saveText(pending.current.v))) return
    setBusy(true)
    const r = await newSprint(p.id, title)
    setBusy(false)
    if (r?.status !== 201 || !r.body?.sprint) { setMkErr(refused(r as Read)); return }
    setNaming(null); setMkErr(""); setTries((n) => n + 1)
    onSprint(r.body.sprint, true)
  }
  // Clone from and Setup command, saved together with Save.
  const [spSet, setSpSet] = React.useState<{ id: string; source: string; setup: string } | null>(null)
  useCantKeep(spSet ? "a project's sprint settings, not saved yet" : null)
  const [spSaved, setSpSaved] = React.useState(false)
  const set = p?.sprint && (spSet?.id === p.id ? spSet : { id: p.id, ...p.sprint })
  const saveSprintSet = async () => {
    if (!p || !set || !sprintSettings) return
    const r = await sprintSettings(p.id, set.source.trim(), set.setup)
    if (r?.status !== 200 || !r.body?.project) { setSpErr(refused(r)); return }
    setSpErr(""); adopt(r.body.project); setSpSet(null); setSpSaved(true); setTimeout(() => setSpSaved(false), 1200)
  }
  // Added files: read here and sent as base64, one at a time; the daemon never replaces a name already there.
  const takeFiles = (files?: Project["files"]) => { if (files) setGot((g) => (g?.id === id && g.project ? { ...g, project: { ...g.project, files } } : g)) }
  const fileErr = (r: Read) => FILE_ERR[r?.body?.error ?? ""] ?? refusal(r)
  const addFiles = async (list: File[]) => {
    if (!p) return
    const why: string[] = []; let unsure = ""
    for (const file of list) {
      if (file.size > MAX_FILE) { why.push(`${file.name} is over 4 MB, the most one added file can be.`); continue }
      const buf = await file.arrayBuffer().catch(() => null)
      if (!buf) { why.push(`${file.name} could not be read.`); continue }
      const bytes = new Uint8Array(buf); let bin = ""
      for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
      const r = await addFile(p.id, file.name, btoa(bin))
      if (r?.status === 201) takeFiles(r.body?.files)
      else if (r?.body?.error === "outcome-unknown") unsure = notDone("", r)
      else why.push(`${file.name}: ${fileErr(r)}.`)
    }
    setNote([why.length ? `Not added: ${why.join(" ")}` : "", unsure].filter(Boolean).join(" "))
  }
  const dropFiles = (e: React.DragEvent) => {
    e.preventDefault(); e.stopPropagation(); setOver(false)
    const files = [...e.dataTransfer.items].filter((i) => i.kind === "file" && !i.webkitGetAsEntry?.()?.isDirectory).map((i) => i.getAsFile()).filter((f): f is File => !!f)
    if (files.length) void addFiles(files)
  }
  const unFile = async (name: string) => {
    if (!p) return
    const r = await removeFile(p.id, name)
    if (r?.status === 200) { setNote(""); takeFiles(r.body?.files) } else setNote(FILE_ERR[r?.body?.error ?? ""] ? `Not removed: ${name}: ${fileErr(r)}.` : notDone(`Not removed: ${name}`, r))
  }
  const kidsAll = chats.filter((c) => c.projectId === id)
  const del = async () => {
    if (!p) return
    setBusy(true)
    const r = await remove(p.id)
    setBusy(false)
    if (r?.status === 200 || r?.body?.error === "unknown-project") { setAsking(false); drafts.delete(p.id); for (const key in TYPED) typed.delete(typedAt(p.id, key)); setGot({ id, deleted: { name: p.name, moved: r.body?.moved?.length ?? 0 } }) }
    else setDelErr(notDone("Not deleted", r))
  }
  const kids = chats.filter((c) => c.projectId === id && !c.archived)
  const lines = (p?.instructions ?? "").split("\n")
  const rest = lines.length - 3

  return (
    <div data-slot="project-page" className="mt-6 flex flex-col gap-6" onDragOver={(e) => e.stopPropagation()} onDrop={(e) => { e.preventDefault(); e.stopPropagation() }}>
      <div className="flex flex-wrap items-start gap-x-3 gap-y-1">
        {p && <Shut when={!!away}><IconPicker icon={p.icon} color={p.color} onPick={(body) => void pick(body)} /></Shut>}
        <div className="min-w-0 flex-1">
          {p ? (
            <h1 className="text-lg font-medium text-foreground">
              <Field label="Project name" max={120} {...field(p, "name")} className="truncate text-lg md:text-lg" />
            </h1>
          ) : (
            <h1 className="truncate text-lg font-medium text-foreground">{got?.id === id && got.deleted ? got.deleted.name : got?.id === id && got.gone ? "Project not found" : "Project"}</h1>
          )}
        </div>
        {p && (
          <Button type="button" size="sm" title="Starts in the work folder, with the instructions" disabled={!!away} onClick={onNewChat}>
            <PlusIcon /> New chat
          </Button>
        )}
        <Button type="button" variant="ghost" size="sm" onClick={onClose}>Done</Button>
        {(p || note) && (
          <div className="basis-full md:pl-11">
            {p && <Field label="What it is about" wrap max={4000} {...field(p, "about")} placeholder="What it's for" className="min-h-0 resize-none text-sm text-muted-foreground placeholder:text-muted-foreground/60" />}
            {note && <p role="status" className="mt-1 text-xs text-destructive">{note}</p>}
            {unsaved("name", "about")}
          </div>
        )}
      </div>

      {away && !got?.deleted && <p role="status" data-slot="project-away" className="text-sm text-foreground">{away}{p && " What was last read stays here. Nothing can be saved until its machine is back."}</p>}

      {got?.id !== id ? (
        <p role="status" className="text-sm text-muted-foreground">Reading the project…</p>
      ) : got.deleted ? (
        <p role="status" className="text-sm text-muted-foreground">
          Deleted.{got.deleted.moved ? ` Its ${got.deleted.moved} chat${got.deleted.moved > 1 ? "s are" : " is"} now outside any project.` : ""}
        </p>
      ) : got.gone ? (
        <p role="status" className="text-sm text-muted-foreground">This project was deleted or archived.</p>
      ) : got.failed && away ? null : got.failed ? (
        <p role="status" className="text-sm text-muted-foreground">
          Could not read this project.{" "}
          <Button type="button" variant="link" size="xs" className="h-auto p-0" onClick={() => setTries((n) => n + 1)}>Try again</Button>
        </p>
      ) : p && (
        <>
          <Shut when={!!away}>
          {p.found ? (
            <>
            <div data-slot="project-folder" className="flex items-center gap-2 text-sm text-muted-foreground">
              <FolderIcon className="size-4 shrink-0" />
              <span>Work folder</span>
              {p.work.kind === "p9"
                ? <span className="text-foreground">P9's folder for this project</span>
                : <span className="min-w-0 truncate font-mono text-xs text-foreground" title="Chats in this project start here">{p.work.folder === "" ? "Workspace" : p.work.folder}</span>}
              {onOpenFolder && p.work.kind !== "p9" && typeof p.work.folder === "string" && !/^(\/|[A-Za-z]:[\\/]|\\\\)/.test(p.work.folder) && (
                <Button type="button" variant="ghost" size="xs" title="Show it in the Files pane" onClick={() => onOpenFolder(p.work.folder!)}>Open</Button>
              )}
            </div>
              {p.outside && folderYes && (
                <div data-slot="project-folder-yes" className="-mt-2 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                  <span className="min-w-0 basis-64 grow">{taking ? "Chats open in this folder stop, and this project's chats can't start until you allow it again."
                    : p.outside === "allowed" ? "Outside the workspace. Every chat in this project can work in it until you take it back."
                      : "Outside the workspace. You have not allowed it for this project's chats yet."}</span>
                  {p.outside !== "allowed" ? <Button type="button" variant="outline" size="xs" disabled={busy} className="pointer-coarse:h-11" onClick={() => void allow(p.work.folder!)}>Use this folder</Button>
                    : taking ? <div className="flex gap-2"><Button type="button" variant="ghost" size="xs" className="pointer-coarse:h-11" onClick={() => setTaking(false)}>Cancel</Button>
                      <Button type="button" variant="destructive" size="xs" className="pointer-coarse:h-11" onClick={() => void allow(null)}>Take it back</Button></div>
                      : <Button type="button" variant="outline" size="xs" disabled={busy} className="pointer-coarse:h-11" onClick={() => setTaking(true)}>Take it back…</Button>}
                </div>
              )}
              {found && <p role="status" className="-mt-2 text-xs text-muted-foreground">{found}</p>}
              {p.work.kind !== "p9" && !!p.agentFiles?.length && (
                <p data-slot="project-own-instructions" className="-mt-2 text-xs text-muted-foreground">
                  This folder has its own instructions ({p.agentFiles.join(", ")}). Agents read them on their own.
                </p>
              )}
            </>
          ) : (
            <div data-slot="project-folder" role="status" className="flex flex-wrap items-start gap-2 rounded-lg border border-border p-3 text-sm">
              <AlertTriangleIcon className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
              <div className="min-w-0 flex-1 basis-64">
                <div className="font-medium text-foreground">{p.outside === "taken" ? "Folder not allowed" : "Folder not found"}</div>
                <div className="wrap-anywhere text-muted-foreground">{p.outside === "taken" ? `You took back ${p.work.folder}. This project's chats can't start until you allow it again or choose another folder.`
                  : `${p.work.folder === "" ? "Workspace" : p.work.folder ?? "Its folder"} was moved${p.outside ? ", replaced" : ""} or deleted. New chats in this project can't start until P9 knows where it is.`}</div>
                {locate && !foldersOn && p.work.kind !== "p9" && <div className="mt-1 text-xs text-muted-foreground">If you locate a folder outside the workspace, every chat in this project can work in it until you take it back.</div>}
                {foldersOn && p.work.kind !== "p9" && <div className="mt-1 text-xs text-muted-foreground">{pickThere}</div>}
              </div>
              {p.outside === "taken" && folderYes && <Button type="button" size="sm" disabled={busy} className="shrink-0 pointer-coarse:h-11" onClick={() => void allow(p.work.folder!)}>Allow again</Button>}
              {locate && !foldersOn && p.work.kind !== "p9" && (
                <Button type="button" variant="outline" size="sm" className="shrink-0 pointer-coarse:h-11" onClick={async () => {
                  const r = await locate(id)
                  if (r === undefined) return
                  if (r === null) return setNote("P9 can't use that folder. Choose another.")
                  if (r.status !== 200 || !r.body?.project) return setNote(refused(r))
                  setNote(""); adopt(r.body.project); setFound("Found it: " + (r.body.project.work.folder || "Workspace"))
                }}>Locate…</Button>
              )}
            </div>
          )}

          </Shut>
          {(projectGithub || p.github) && (
            <section aria-labelledby="pj-github" className="flex flex-col gap-1.5">
              <h2 id="pj-github" className="text-xs font-medium tracking-wide text-muted-foreground uppercase">GitHub</h2>
              {p.github ? (
                <>
                  <p className="break-all text-sm text-foreground">{p.github.repo}</p>
                  <p className="break-all font-mono text-xs text-muted-foreground">{p.github.folder || "Workspace"}</p>
                  <p className="text-xs text-muted-foreground">Git and pull requests stay inside this repository, not a fork’s parent.</p>
                  <div className="flex items-center gap-2 text-xs text-muted-foreground">
                    <span className="shrink-0">Label for Needs me</span>
                    <Field label="Label for Needs me" max={50} {...field(p, "needsLabel")} placeholder={NEEDS_LABEL} className="min-w-0 flex-1 text-sm text-foreground" />
                  </div>
                  {unsaved("needsLabel")}
                  <p className="text-xs text-muted-foreground">A pull request with this label is under Needs me on the GitHub page.</p>
                  <Shut when={!!away}>
                  <div role="radiogroup" aria-label="When I approve a pull request" className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                    <span>When I approve a pull request</span>
                    {MERGE_NAMES.map(([k, name]) => <Button key={k} type="button" role="radio" size="xs" aria-checked={(p.prMerge ?? "me") === k} variant={(p.prMerge ?? "me") === k ? "default" : "outline"} className="pointer-coarse:h-11" onClick={() => void saveField("prMerge", k).then((why) => { if (why) setNote(why) })}>{name}</Button>)}
                  </div>
                  </Shut>
                  <p className="text-xs text-muted-foreground">You can change it for one pull request when you approve it.</p>
                </>
              ) : <p className="text-sm text-muted-foreground">The Git panel uses each chat’s repository.</p>}
              {projectGithub && <Shut when={!!away}><div className="flex flex-wrap gap-2">
                {foldersOn ? (p.found || p.work.kind === "p9") && <p className="basis-full text-xs text-muted-foreground">{pickThere}</p> : <Button type="button" variant="outline" size="sm" disabled={githubBusy} onClick={() => void changeGithub(false)}>
                  {p.github ? "Change checkout…" : "Link GitHub checkout…"}
                </Button>}
                {p.github && <Button type="button" variant="ghost" size="sm" disabled={githubBusy} onClick={() => void changeGithub(true)}>Unlink</Button>}
              </div></Shut>}
              {githubError && <p role="alert" className="text-xs text-destructive">{githubError}</p>}
            </section>
          )}

          <section aria-labelledby="pj-instr" className="flex flex-col gap-1.5">
            <div className="flex items-center gap-2">
              <h2 id="pj-instr" className="text-xs font-medium tracking-wide text-muted-foreground uppercase">Instructions</h2>
              {saved && <span role="status" className="text-xs text-muted-foreground">Saved</span>}
              <Button type="button" variant="ghost" size="xs" className="ml-auto text-muted-foreground" disabled={!!away && !editing} onClick={edit}>{editing ? "Save" : "Edit"}</Button>
            </div>
            {/* Text whose save was refused after the page closed (the leave-save, or a timer save) is kept in drafts for the next visit: say so, as the page that showed the refusal is gone. */}
            {!editing && drafts.has(p.id) && drafts.get(p.id) !== (p.instructions ?? "") && (
              <p data-slot="project-unsent" role="status" className="text-xs text-muted-foreground">A change to the instructions was not saved. Press Edit to see it and save it.</p>
            )}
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

          <Shut when={!!away}>
          <section aria-labelledby="pj-files" data-slot="project-files" data-over={over || undefined}
            className="-mx-2 flex flex-col gap-1 rounded-lg px-2 py-1 data-[over]:bg-muted"
            onDragOver={(e) => { if (e.dataTransfer?.types?.includes("Files")) { e.preventDefault(); e.stopPropagation(); setOver(true) } }}
            onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(false) }}
            onDrop={dropFiles}>
            <div className="flex items-center gap-2">
              <h2 id="pj-files" className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
                {p.work.kind === "p9" ? "Files" : "Added files"} {!!p.files?.length && <span className="ml-1 font-normal">{p.files.length}</span>}
              </h2>
              <Button type="button" variant="ghost" size="xs" className="ml-auto text-muted-foreground" title="Kept in P9 and handed to every chat in this project" onClick={() => pickFiles(addFiles, setNote)}>
                <PlusIcon /> Add files
              </Button>
            </div>
            {p.files?.length ? p.files.map((f) => (
              <div key={f.name} data-slot="project-file" className="group flex items-center gap-3 px-2 py-1 text-sm">
                <FileIcon className="size-4 shrink-0 text-muted-foreground" />
                <span className="min-w-0 flex-1 truncate text-foreground" title={f.name}>{f.name}</span>
                <span className="shrink-0 text-xs text-muted-foreground tabular-nums">{size(f.size)}</span>
                <Button type="button" variant="ghost" size="icon-xs" className="text-muted-foreground opacity-60 group-hover:opacity-100 focus-visible:opacity-100" aria-label={`Remove ${f.name}`} title={`Remove ${f.name}`} onClick={() => void unFile(f.name)}>
                  <XIcon />
                </Button>
              </div>
            )) : (
              <p className="text-sm text-muted-foreground">Drop files here, or Add files. Every chat in this project gets them.</p>
            )}
          </section>

          </Shut>

          {skills && <React.Suspense fallback={null}><ProjectSkills id={id} api={skills} initial={p.skills} scope="this project" away={!!away} /></React.Suspense>}

          {lib && <React.Suspense fallback={null}><ProjectItems lib={lib} project={p} away={!!away} tab="decisions" /><ProjectItems lib={lib} project={p} away={!!away} tab="pageIdeas" /><ProjectItems lib={lib} project={p} away={!!away} tab="schedules" /><ProjectItems lib={lib} project={p} away={!!away} tab="macros" /></React.Suspense>}

          <section aria-labelledby="pj-chats" className="flex flex-col gap-1">
            <h2 id="pj-chats" className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
              Chats {kids.length > 0 && <span className="ml-1 font-normal">{kids.length}</span>}
            </h2>
            {kids.length ? kids.map((c) => (
              <Button key={c.id} type="button" variant="ghost" data-slot="project-chat" className="h-auto justify-start gap-3 px-2 py-1.5 text-left font-normal" onClick={() => onOpenChat(c.id)}>
                <span className="min-w-0 flex-1 truncate text-sm text-foreground">{c.title}</span>
                {c.pinned && <PinIcon data-slot="project-chat-pinned" className="size-3 shrink-0 text-muted-foreground/80" aria-label="Pinned" />}
                {STATE[c.state] && <span className="shrink-0 text-xs text-muted-foreground">{STATE[c.state]}</span>}
                <span className="shrink-0 text-xs text-muted-foreground">{c.updated}</span>
              </Button>
            )) : (
              <p className="text-sm text-muted-foreground">{away ? "Not shown." : "No chats yet. Start one with New chat."}</p>
            )}
          </section>

          {(!!p.sprints?.length || (!!newSprint && !!p.sprint)) && (
            <section aria-labelledby="pj-sprints" className="flex flex-col gap-1">
              <div className="flex items-center gap-2">
                <h2 id="pj-sprints" className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
                  Sprints {!!p.sprints?.length && <span className="ml-1 font-normal">{p.sprints.length}</span>}
                </h2>
                {newSprint && p.sprint && <Button type="button" variant="outline" size="xs" className="ml-auto" disabled={!!away} onClick={() => setNaming("")}><PlusIcon />New sprint</Button>}
              </div>
              {newSprint && p.sprint && !p.sprints?.length && <p className="px-2 text-xs text-muted-foreground">No sprint yet. New sprint makes one to prepare; nothing starts until you press Start sprint on its page.</p>}
              <Shut when={!!away}>
              {(p.sprints ?? []).map((sp) => {
                const inner = <>
                  <span className="min-w-0 flex-1 truncate text-sm text-foreground">{sp.title}</span>
                  <span className="shrink-0 text-xs text-muted-foreground">{sprintState(sp)}</span>
                </>
                // Sprint scripts opens here, beside the row; a closed sprint has none to change (as the old page).
                const scripts = !sp.closed && <Button type="button" variant="ghost" size="xs" className="shrink-0" title="This sprint's scripts and your library: make one, remove one, keep one for other sprints, run an approved one." onClick={() => onScripts(sp.lead)}>Sprint scripts</Button>
                // A sprint opens here: one not started yet its Sprint Setup, a started or closed one its page.
                return (
                  <div key={sp.lead} className="flex items-center gap-1">
                    <Button type="button" variant="ghost" data-slot="project-sprint" className="h-auto min-w-0 flex-1 justify-start gap-3 px-2 py-1.5 text-left font-normal"
                      title={sp.prep ? "Open its Sprint Setup" : sp.closed ? "Open its record" : "Open its Sprint View"} onClick={() => openSprint(sp.lead, sp.prep)}>{inner}</Button>
                    {scripts}
                  </div>
                )
              })}
              </Shut>
              {sprintSettings && set && (
                <form data-slot="project-sprint-settings" className="mt-2 flex flex-col gap-2 border-t border-border px-2 pt-2" onSubmit={(e) => { e.preventDefault(); void saveSprintSet() }}>
                  <div className="flex items-center gap-2">
                    <span className="text-xs text-muted-foreground">For every sprint in this project</span>
                    <span role="status" className={cn("ml-auto text-xs", spErr ? "text-destructive" : "text-success")}>{spErr || (spSaved ? "Saved" : "")}</span>
                    <Button type="submit" variant="ghost" size="xs">Save</Button>
                  </div>
                  <label className="flex flex-col gap-1 text-xs text-muted-foreground">Clone from
                    <Input className="font-mono" maxLength={2000} spellCheck={false} autoComplete="off" placeholder="https://… or git@host:owner/repo.git"
                      value={set.source} onChange={(e) => setSpSet({ ...set, source: e.target.value })} />
                  </label>
                  <p className="text-xs text-muted-foreground">Empty: each sprint is cloned from the folder its workers would start in{p.work.kind === "p9" ? "" : " (this project's work folder)"}, and that folder is only read. With an address here, P9 clones from the address instead and does not read your folder at all. Signing in is your own git sign-in.</p>
                  <label className="flex flex-col gap-1 text-xs text-muted-foreground">Setup command
                    <Input className="font-mono" maxLength={2000} spellCheck={false} autoComplete="off" placeholder="for example: pnpm install"
                      value={set.setup} onChange={(e) => setSpSet({ ...set, setup: e.target.value })} />
                  </label>
                  <p className="text-xs text-muted-foreground">Runs in each new worker folder before its worker starts. Empty: nothing runs. Only you set these, here; no agent can.</p>
                </form>
              )}
            </section>
          )}
          {!away && <React.Suspense fallback={null}><FolderSprints project={p.id} /></React.Suspense>}
          <Dialog open={naming !== null} onOpenChange={(o) => { if (!o && !busy) { setNaming(null); setMkErr("") } }}>
            <DialogContent data-slot="new-sprint">
              <DialogTitle>New sprint</DialogTitle>
              <DialogDescription>A sprint to prepare: its plan, its roles and each role's files. No chat starts until Start sprint.</DialogDescription>
              <form onSubmit={(e) => { e.preventDefault(); void makeSprint() }} className="flex flex-col gap-3">
                <Input aria-label="Sprint title" autoFocus maxLength={120} value={naming ?? ""} onChange={(e) => setNaming(e.target.value)} />
                {mkErr && <p role="alert" className="text-xs text-destructive">{mkErr}</p>}
                <DialogFooter>
                  <Button type="button" variant="outline" onClick={() => { setNaming(null); setMkErr("") }} disabled={busy}>Cancel</Button>
                  <Button type="submit" disabled={busy || !naming?.trim()}>Make it</Button>
                </DialogFooter>
              </form>
            </DialogContent>
          </Dialog>

          <Shut when={!!away}>
          <div>
            {onArchive && p && <Button type="button" variant="ghost" size="xs" className="mr-4 px-0 text-muted-foreground" title="Leaves the panel with its chats; Archived projects in the sidebar puts it back" onClick={() => onArchive({ id: p.id, name: p.name })}>Archive project</Button>}
            <Button type="button" variant="ghost" size="xs" className="px-0 text-muted-foreground hover:text-destructive" onClick={() => { setDelErr(""); setAsking(true) }}>Delete project…</Button>
          </div>
          </Shut>
          <Dialog open={asking} onOpenChange={(o) => { if (!busy) setAsking(o) }}>
            <DialogContent className="sm:max-w-md">
              <DialogTitle>Delete “{p.name}”?</DialogTitle>
              <DialogDescription>
                {p.work.kind === "p9"
                  ? "Deletes the project's instructions, its files and P9's folder for it, with anything its chats saved there."
                  : `Deletes P9's notes and added files for this project. Your folder${p.work.folder ? " at " + p.work.folder : ""} is not touched.`}
                {kidsAll.length > 0 && ` Its ${kidsAll.length} chat${kidsAll.length > 1 ? "s move" : " moves"} out of the project and ${kidsAll.length > 1 ? "are" : "is"} kept.`}
              </DialogDescription>
              {delErr && <p role="alert" className="text-xs text-destructive">{delErr}</p>}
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

// The page's actions go off while its machine is lost. A box to type in never does: that would take the cursor and what is
// typed next, and a save there is refused with its reason and keeps the words.
function Shut({ when, children }: { when: boolean; children: React.ReactNode }) { return <fieldset disabled={when} className="contents">{children}</fieldset> }

// The project's icon and colour, beside its name: one press picks and saves, and the popover stays open for the other.
function IconPicker({ icon, color, onPick }: { icon?: string; color?: string; onPick: (body: { icon: string } | { color: string }) => void }) {
  const now = { icon: icon || "folder", color: color || "theme" }
  return (
    <Popover>
      <PopoverTrigger render={<Button type="button" variant="outline" size="icon" data-slot="project-icon-picker" aria-label="Project icon and colour" title="Project icon and colour" className="mt-0.5 shrink-0" />}>
        <ProjectIcon icon={icon} color={color} className="size-5 text-ring" />
      </PopoverTrigger>
      <PopoverContent align="start" className="w-auto p-2">
        <div role="group" aria-label="Icon" className="grid grid-cols-6 gap-1">
          {Object.keys(PROJECT_ICONS).map((k) => (
            <Button key={k} type="button" variant={now.icon === k ? "secondary" : "ghost"} size="icon-sm" aria-label={k} aria-pressed={now.icon === k} title={k} onClick={() => onPick({ icon: k })}>
              <ProjectIcon icon={k} color={color} className="text-ring" />
            </Button>
          ))}
        </div>
        <div role="group" aria-label="Colour" className="mt-2 flex gap-1 border-t border-border pt-2">
          {Object.entries(PROJECT_COLORS).map(([k, cls]) => (
            <Button key={k} type="button" variant={now.color === k ? "secondary" : "ghost"} size="icon-sm" aria-label={k} aria-pressed={now.color === k} title={k} onClick={() => onPick({ color: k })}>
              <span aria-hidden="true" className={cn("size-3.5 rounded-full bg-current", cls)} />
            </Button>
          ))}
        </div>
      </PopoverContent>
    </Popover>
  )
}
