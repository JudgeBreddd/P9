// /next's live Files panel: the Current project's or
// the workspace's folders, and a file opened in the modal editor (edit, save with the daemon's hash check, the changed-on-disk
// choice) or as an image. FileTree and FileEditor read only through a Files object, so the phone's Files view (PhoneFiles,
// over this origin's /files routes) uses them too. Loaded on first open.
import * as React from "react"
import { oldFileDraft } from "./kept-drafts.mjs"
import { ChevronDownIcon, ChevronRightIcon, CornerLeftUpIcon, FileDiffIcon, FilePlusIcon, FileTextIcon, FolderIcon, FolderInputIcon, FolderOpenIcon, FolderPlusIcon, MoreHorizontalIcon, NotebookPenIcon, PencilIcon, PlayIcon, Trash2Icon, XIcon } from "lucide-react"

import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from "@/components/ui/dialog"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { deletedWords, explorerName, explorerWords } from "../../../desktop/dev-folder.mjs"
import { runsWith } from "../../../../packages/protocol/index.mjs"
import { Input } from "@/components/ui/input"
import { Panel, PanelRow } from "@/components/ui/panel"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import { md, mdParts } from "../helpers.mjs"
import { FILE_IMAGE, fileImageError, fileImageSrc, openWords, readOnlyWords, saveWords } from "../helpers-later.mjs"
import { codeLanguage } from "@/lib/code-languages"
import { CodeView } from "@/components/ui/code-view"
import { cn } from "@/lib/utils"
import { lazy } from "./lazy"
import type { FolderPick } from "./remote-folders"
import { useBack } from "./new-build"
import { subscribeCatalog, type MachineCatalog } from "./machines.mjs"
import { draftAt, panelTabs } from "./panel-tabs.mjs"
import { beforeLogin, phoneRequest, shownChat } from "./phone-chat.mjs"
import { ORDER } from "./macro-form"
import { seen } from "../schedule-rules.mjs"
import { say } from "./say"
import { useInTab, useKept, View, ViewContent, ViewDescription, ViewTitle } from "./view-frame"
import { toast } from "@/components/ui/toast"

import type { Lines } from "./code-editor"
import type { ChangesOf } from "./changes"
import { keyText } from "./keys.mjs"
const loadEditor = () => import("./code-editor")
const CodeEditor = lazy(loadEditor)
const Changes = lazy(() => import("./changes"))
const Terminal = lazy(() => import("./dev").then((m) => ({ default: m.TerminalDrawer })))

export type Entry = { name: string; dir: boolean }
type Failed = { error: string }
export type Files = {
  list: (dir: string) => Promise<{ entries: Entry[] } | Failed>
  read: (name: string) => Promise<{ content: string; hash: string } | Failed>
  image: (name: string) => Promise<{ src: string } | Failed>
  // error: the reason in words; conflict: the file changed on disk (diskHash undefined: it is gone).
  save: (name: string, hash: string, content: string) => Promise<{ hash: string; content?: string } | { conflict: { diskContent?: string; diskHash?: string } } | Failed & { unsure?: boolean }>
  // Which folder the names are in, when it can change under the same names (the phone's outside folder): drafts are kept per place.
  place?: string
  // The machine the files are on, for the words; far: a linked one, not this window's own, for the chat it was opened from.
  on?: { name?: string; far: boolean; chat?: string }
  // A name that opens read-only (P9's own records, a closed sprint's files).
  readOnly?: (name: string) => boolean | string
  // New file or folder, rename and delete of one file, through the daemon's guarded routes (error: the refusal in words); move gives a file a new name, in its folder or another.
  // Absent where the place cannot change files.
  edit?: {
    make: (path: string, folder: boolean) => Promise<Done>
    move: (path: string, to: string) => Promise<Done>
    // permanent: Delete permanently (no system trash, no recovery copy).
    remove: (path: string, hash: string, permanent?: boolean) => Promise<Done>
    // Rename and delete of a whole folder: only in a folder opened outside the workspace (the daemon refuses it in the workspace).
    folder?: { move: (path: string, to: string) => Promise<Done>; remove: (path: string, permanent?: boolean) => Promise<Done> }
  }
  // Run: starts the saved file (hash) in its own terminal, ending its last one. phone: that terminal in its phone form.
  // live: the terminal still running for a file, by its path in the workspace or its whole path outside.
  run?: { phone: boolean; start: (name: string, hash: string) => Promise<{ terminal: string } | Failed>; live: (file: string) => Promise<string | undefined>; stop: (terminal: string) => Promise<Done> }
  // New scratch file: an empty file in one workspace folder, which set changes.
  scratch?: { make: (type: string) => Promise<{ path: string } | Failed>; folder: () => Promise<{ folder: string } | Failed>; set: (folder: string) => Promise<Done> }
}
// where: a delete's place (trash, recovery or gone), for its toast.
type Done = { ok: true; where?: string } | Failed
type Answer = { status: number; body?: Record<string, unknown> & { error?: string } }
type Mission = (action: string, body: Record<string, unknown>) => Promise<Answer>

// A project's own files are named ':project-files/<id>/<path>' and read by its id; they open read-only.
const PROJECT = /^:project-files\/([0-9a-f-]{36})(?:\/(.*))?$/
// A file in a chat's own temp or attachments folder, linked in its reply: ':chat-files/<chat>/<real path>', read by the
// chat's id; it opens read-only, in any mode.
const CHAT = /^:chat-files\/([0-9a-f-]{36})\/(.+)$/
const FULL = /^(?:[/\\]|[a-z]:[/\\])/i
// What a phone asks for a file a chat links: outside the workspace by the chat or project it belongs to, or its full path and
// the chat that linked it. The first two open read-only, and so does the last unless its chat may save it (viewed).
const linked = (name: string, chat?: string): Record<string, string> => {
  const m = PROJECT.exec(name), c = CHAT.exec(name)
  return m ? { project: m[1], path: m[2] || "" } : c ? { chat: c[1], path: c[2] } : chat && FULL.test(name) ? { source: chat, path: name } : { path: name }
}
// save: what the chat's machine said of it; one from before it could does not say.
const viewed = (save?: boolean, on?: string, agent?: string) => (name: string) => FULL.test(name) && !save && (save === false ? readOnlyWords(agent) : "Read-only: P9 on " + (on || "this machine") + " needs an update before a phone can edit this file.")
const why = (r: Answer) => r.body?.error || String(r.status)
// Why a read failed. A P9 from before it said not-found answers a missing file 404 storage-unavailable; a disk fault is a 5xx.
const unread = (r: Answer) => r.status === 404 && r.body?.error === "storage-unavailable" ? "not-found" : why(r)
const textOf = (r: Answer) => r.status === 200 ? { content: r.body?.content as string, hash: r.body?.hash as string } : { error: unread(r) }
const imageOf = (r: Answer, words = why) => {
  const src = r.status === 200 && fileImageSrc(r.body)
  return src ? { src } : { error: r.status === 200 ? "not-an-image" : words(r) }
}
// A save's hash, and the text the daemon wrote when it wrote another than the one sent.
const saved = (r: Answer) => ({ hash: r.body?.hash as string, ...(typeof r.body?.content === "string" && { content: r.body.content }) })
// A guarded route's answer: a refusal by its error, or a delete's by its kind (changed, gone, too-big).
const done = (r: Answer): Done => r.status < 300 ? { ok: true, ...(typeof r.body?.where === "string" && { where: r.body.where }) } : { error: explorerWords(r.body?.error || (typeof r.body?.kind === "string" ? r.body.kind : String(r.status)), r.body?.locked) }

const CHANGED = "file-changed"
const RUN_WORDS: Record<string, string> = {
  "tmux-not-found": "terminals need tmux, and the computer P9 runs on does not have it (Settings, Setup, Terminal)",
  "not-runnable": "its name has a character that cannot be typed in a terminal",
  "stop-failed": "its last run did not stop",
}
const ran = (r: Answer) => r.status === 201 ? { terminal: r.body?.terminal as string }
  : { error: RUN_WORDS[why(r)] ?? (typeof r.body?.reason === "string" ? r.body.reason : r.body?.error === CHANGED ? CHANGED : explorerWords(why(r), r.body?.locked)) }
const liveIn = (r: Answer, file: string) => r.status === 200 ? (r.body?.terminals as { id: string; state: string; file?: string }[]).find((x) => x.file === file && x.state === "running")?.id : undefined
const stopped = (r: Answer): Done => r.status === 200 ? { ok: true } : { error: why(r) }
// send: one call to the scratch routes, POST (type), GET, or PUT (folder).
const scratchFiles = (send: (body: { type?: string; folder?: string }) => Promise<Answer>): Files["scratch"] => ({
  make: async (type) => { const r = await send({ type }); return r.status === 201 ? { path: r.body?.path as string } : { error: explorerWords(why(r), r.body?.locked) } },
  folder: async () => { const r = await send({}); return typeof r.body?.folder === "string" ? { folder: r.body.folder } : { error: why(r) } },
  set: async (folder) => done(await send({ folder })),
})

// A save that found another text. The same text is there: an earlier save whose answer was lost, so it is saved.
const clash = (r: Answer, sent: string) => r.body?.diskContent === sent && typeof r.body.diskHash === "string" ? { hash: r.body.diskHash } : { conflict: { diskContent: r.body?.diskContent as string, diskHash: r.body?.diskHash as string | undefined } }
// unsure: the text may be in the file all the same, so it is not called unsaved.
const unsaved = (r: Answer, host?: string, agent?: string) => ({ error: saveWords(r, host, agent), unsure: r.body?.reason === "durability-uncertain" || r.body?.error === "outcome-unknown" })

// The desktop's Files: the window's mission calls, which main lets through from this page (the daemon's checks decide).
// host: the remote P9's name, for the save words. name: this machine's, for a file it does not have.
export function desktopFiles(mission: Mission, host?: string, name?: string, chat?: string): Files {
  const source = (path: string) => chat && FULL.test(path) ? { source: chat } : {};
  const ask = (a: string, b: Record<string, unknown>) => mission(a, b).catch((): Answer => ({ status: 503, body: { error: "daemon-unavailable" } }))
  const terminal = (a: string, b: Record<string, unknown> = {}) => Promise.resolve().then(() => (window as unknown as { p9: { terminal: Mission } }).p9.terminal(a, b)).catch((): Answer => ({ status: 503, body: { error: "daemon-unavailable" } }))
  const at = (action: string, name: string) => {
    const m = PROJECT.exec(name), c = CHAT.exec(name)
    return m ? ask("project" + action[0].toUpperCase() + action.slice(1), { project: m[1], path: m[2] || "" }) : c ? ask(action, { path: c[2], chat: c[1] }) : ask(action, { path: name, ...source(name) })
  }
  return {
    on: { name: name || host, far: false },
    list: async (dir) => { const r = await at("list", dir); return r.status === 200 ? { entries: [...(r.body?.entries as Entry[])].sort((a, b) => Number(b.dir) - Number(a.dir)) } : { error: why(r) } },
    read: async (name) => textOf(await at("read", name)),
    image: async (name) => imageOf(await at("image", name)),
    save: async (path, hash, content) => {
      const r = await ask("save", { path, hash, content, ...source(path) })
      return r.status === 200 ? saved(r) : r.status === 409 ? clash(r, content) : unsaved(r, host)
    },
    edit: {
      make: async (path, folder) => done(await ask("fileMake", { path, folder })),
      move: async (path, to) => done(await ask("fileRename", { path, to })),
      remove: async (path, hash, permanent) => done(await ask("fileRemove", { path, hash, ...(permanent && { permanent }) })),
    },
    run: {
      phone: false,
      start: async (path, hash) => ran(await ask("fileRun", { path, hash })),
      live: async (file) => liveIn(await terminal("list"), file),
      stop: async (id) => stopped(await terminal("stop", { id })),
    },
    scratch: scratchFiles((body) => ask("scratch", body)),
  }
}

// Files a chat on a linked machine names, on that machine (multi-store.mjs chatFile, which never answers for another one):
// read, shown and saved by its own rules. No list, new file, rename, delete or run.
/** Where drafts of a file on machine on are kept: apart from this window's own of the same name. */
export const placeOn = (on?: string) => on ? "far:" + on : ""
export type Home = { on: string; name?: string; own?: string; asking?: boolean }
// phone: a signed-in phone, which may also save a file outside the workspace; the window only reads one.
const outsideThere = (on?: string) => (name: string) => (FULL.test(name) || CHAT.test(name) || PROJECT.test(name)) && "Read-only: on " + on + ", outside its workspace."
function farFiles({ on, name }: Home, chat: string, phone: boolean, save: boolean | undefined, call: (action: string, body: object) => Promise<Answer> | undefined, agent?: string): Files {
  const chatCall = async (action: string, body: object): Promise<Answer> => {
    const r = await Promise.resolve(call(action, body)).catch(() => undefined) ?? { status: 503, body: { error: "daemon-unavailable" } }
    return r.status === 401 ? { status: 401, body: { error: "not-linked" } } : r
  }
  return {
    place: placeOn(on), on: { name, far: true, chat },
    list: async () => ({ error: "request-refused" }),
    read: async (path) => textOf(await chatCall("fileRead", linked(path, chat))),
    image: async (path) => imageOf(await chatCall("fileImage", linked(path, chat)), unread),
    readOnly: phone ? viewed(save, name, agent) : outsideThere(name),
    save: async (path, hash, content) => {
      const r = await chatCall("fileSave", { ...linked(path, chat), hash, content })
      if (r.status === 200) return saved(r)
      return r.status === 409 && r.body?.kind === "conflict" ? clash(r, content) : unsaved(r, name, agent)
    },
  }
}

const indent = (depth: number, file = false) => ({ paddingLeft: `calc(var(--spacing) * ${2 + depth * 3 + (file ? 4 : 0)})` })
const Note = ({ depth, children }: { depth: number; children: React.ReactNode }) => <p data-slot="file-note" className="py-1 text-xs text-muted-foreground" style={indent(depth)}>{children}</p>

// The tree under root: folders first, each read when opened. query keeps the files whose name has it (folders stay).
// opened: a folder under root shown open, with every folder down to it (a folder linked in a reply). A new reread reads
// the shown folders again, the open ones kept open. show: shows a workspace folder open in the tree (the scratch folder).
export function FileTree({ files, root, query, current, onOpen, opened, reread, show }: { files: Files; root: string; query: string; current?: string | null; onOpen: (name: string) => void; opened?: string; reread?: number; show?: (dir: string) => void }) {
  const [dirs, setDirs] = React.useState<Record<string, { entries: Entry[] } | Failed | "loading">>({})
  const down = opened ? opened.split("/").filter(Boolean).map((_, i, a) => a.slice(0, i + 1).join("/")) : []
  const [open, setOpen] = useKept<Set<string>>("tree-open:" + root, () => new Set(down))
  const asked = React.useRef(new Set<string>())
  const want = (dir: string) => {
    if (asked.current.has(dir)) return
    asked.current.add(dir)
    void files.list(dir).then((r) => setDirs((d) => ({ ...d, [dir]: r })))
  }
  React.useEffect(() => { if (down.some((d) => !open.has(d))) setOpen(new Set([...open, ...down])); [root, ...open, ...down].forEach(want) }, [root]) // eslint-disable-line react-hooks/exhaustive-deps
  // Only a reread asked after this tree was drawn: a tree drawn again (a scope switch) has just read its folders.
  const readAt = React.useRef(reread)
  React.useEffect(() => { if (!reread || reread === readAt.current) return; readAt.current = reread; asked.current.clear(); for (const d of [root, ...open]) want(d) }, [reread]) // eslint-disable-line react-hooks/exhaustive-deps
  // The linked folder scrolled into the tree's view once its row is drawn: every folder above it read.
  const box = React.useRef<HTMLDivElement>(null), at = down[down.length - 1]
  const drawn = !!at && [root, ...down.slice(0, -1)].every((d) => !!dirs[d])
  React.useEffect(() => { if (drawn) box.current?.querySelector(`[data-dir="${CSS.escape(at)}"]`)?.scrollIntoView({ block: "nearest" }) }, [drawn]) // eslint-disable-line react-hooks/exhaustive-deps
  const q = query.trim().toLowerCase()
  // New file or folder, rename and delete: only where files can change them, never on a project's own files.
  const edit = !PROJECT.test(root) ? files.edit : undefined
  const [asking, setAsking] = React.useState<{ kind: "make"; dir: string; folder: boolean } | { kind: "rename" | "remove"; path: string; dir?: boolean } | { kind: "scratch" } | { kind: "move"; path: string; to: string } | null>(null)
  const [typed, setTyped] = React.useState(""), [note, setNote] = React.useState(""), [busy, setBusy] = React.useState(false)
  const going = React.useRef(false) // one request per click, a double click included
  const ask = (a: NonNullable<typeof asking>) => { setAsking(a); setNote(""); setTyped(a.kind === "rename" ? a.path.split("/").pop()! : "") }
  const parentOf = (p: string) => p.split("/").slice(0, -1).join("/")
  const relist = (dir: string) => { asked.current.delete(dir); want(dir) }
  // An open tab of a renamed file, or of one in a renamed folder, follows it.
  const moved = (from: string, to: string) => { if (!files.place) window.dispatchEvent(new CustomEvent("p9-file-moved", { detail: { from, to, own: ownId } })) }
  const keyOf = (p: string) => (files.place ?? "") + "\0" + p
  // What the page keeps by a file's name, which follows a rename: its draft and its run.
  const kept: Map<string, unknown>[] = [docs, runs]
  // Those under a folder that moved or went: moved with it to its new name, or dropped.
  const under = (from: string, to?: string) => {
    if (to !== undefined) moved(from, to)
    for (const m of kept) for (const [k, d] of [...m]) if (k.startsWith(keyOf(from) + "/")) { m.delete(k); if (to !== undefined) m.set(keyOf(to) + k.slice(keyOf(from).length), d) }
    setOpen((s) => new Set([...s].flatMap((o) => (o === from || o.startsWith(from + "/") ? (to === undefined ? [] : [to + o.slice(from.length)]) : [o]))))
  }
  const run = async (send: () => Promise<Done>, failed: string, after: (r: { ok: true; where?: string }) => void) => {
    if (going.current) return
    going.current = true; setBusy(true)
    try {
      const r = await send()
      if ("error" in r) setNote(failed + r.error + ".")
      else { after(r); setAsking(null) }
    } finally { going.current = false; setBusy(false) }
  }
  const submitName = (e: React.FormEvent) => {
    e.preventDefault()
    if (asking?.kind === "scratch") return void run(() => files.scratch!.set(typed.trim()), "Not changed: ", () => {})
    if (!edit || !asking || asking.kind === "remove" || asking.kind === "move") return
    const bad = explorerName(typed)
    if (bad) return setNote(bad)
    if (asking.kind === "make") {
      const { dir, folder } = asking, p = dir ? dir + "/" + typed : typed
      return void run(() => edit.make(p, folder), "Not made: ", () => { relist(dir); if (dir !== root) setOpen((s) => new Set(s).add(dir)) })
    }
    const from = asking.path, dir = parentOf(from), to = dir ? dir + "/" + typed : typed
    if (to === from) return setAsking(null)
    if (asking.dir && edit.folder) return void run(() => edit.folder!.move(from, to), "Not renamed: ", () => { under(from, to); relist(dir) })
    void run(() => edit.move(from, to), "Not renamed: ", () => { renamed(from, to); relist(dir) })
  }
  const renamed = (from: string, to: string) => { moved(from, to); for (const m of kept) { const d = m.get(keyOf(from)); m.delete(keyOf(from)); if (d) m.set(keyOf(to), d) } }
  // Move to: the folder shown in its picker, one press a level, each read again: a folder made since the tree was drawn is there too. The list keeps the focus the pressed row had.
  const moving = asking?.kind === "move" ? asking : null, picker = React.useRef<HTMLDivElement>(null)
  const browse = (path: string, to: string) => { relist(to); setNote(""); setAsking({ kind: "move", path, to }); picker.current?.focus() }
  const move = () => {
    if (!edit || !moving) return
    const from = moving.path, dir = moving.to, to = (dir && dir + "/") + from.split("/").pop()
    void run(() => edit.move(from, to), "Not moved: ", () => { renamed(from, to); relist(parentOf(from)); relist(dir); toast.add({ title: "Moved", description: to, type: "success" }) })
  }
  // The scratch folder open in the tree; before the first scratch file there may be none.
  const showScratch = async () => {
    const r = await files.scratch!.folder(), got = "error" in r ? r : await files.list(r.folder)
    if ("error" in r) return say({ kind: "files", txt: "The scratch folder could not be read: " + r.error + ".", level: "bad" }, true)
    if ("error" in got) return say({ kind: "files", txt: got.error === "not-found" ? "There is no " + r.folder + " folder yet. A new scratch file makes it." : r.folder + " could not be opened: " + got.error + ".", level: "warn" }, true)
    show!(r.folder)
  }
  // A new scratch file opens at once; the shown folders on its way are read again, so it is in the tree too.
  const scratch = async (type: string) => {
    if (going.current) return
    going.current = true
    try {
      const r = await files.scratch!.make(type)
      if ("error" in r) return say({ kind: "files", txt: "No scratch file: " + r.error + ".", level: "bad" }, true)
      for (let p = r.path; p;) { p = parentOf(p); if (asked.current.has(p)) relist(p) }
      onOpen(r.path)
    } finally { going.current = false }
  }
  // The hash of the bytes as they are now: delete refuses a file changed since (the route's check). A picture is read
  // as one; any other file as text.
  const hashNow = async (p: string): Promise<{ hash: string } | Failed> => {
    if (FILE_IMAGE.test(p)) {
      const r = await files.image(p)
      if ("src" in r) {
        const bytes = Uint8Array.from(atob(r.src.slice(r.src.indexOf(",") + 1)), (c) => c.charCodeAt(0))
        return { hash: [...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))].map((b) => b.toString(16).padStart(2, "0")).join("") }
      }
    }
    const r = await files.read(p)
    if ("hash" in r) return { hash: r.hash }
    return { error: r.error === "request-refused" ? "P9 deletes only text files and pictures here; use the terminal" : explorerWords(r.error) }
  }
  // Where it went, said once it is gone: the system trash, P9's recovery folder, or nowhere (Delete permanently).
  const went = (p: string, where?: string) => void toast.add({ title: deletedWords(where), description: p, type: "success" })
  const remove = (permanent: boolean) => {
    if (!edit || asking?.kind !== "remove") return
    const p = asking.path
    if (asking.dir && edit.folder) return void run(() => edit.folder!.remove(p, permanent), "Not deleted: ", (r) => { under(p); relist(parentOf(p)); went(p, r.where) })
    void run(async () => { const h = await hashNow(p); return "error" in h ? h : edit.remove(p, h.hash, permanent) }, "Not deleted: ", (r) => { docs.delete(keyOf(p)); relist(parentOf(p)); went(p, r.where) })
  }
  const removing = asking?.kind === "remove" ? asking.path : null, draft = removing ? docs.get(keyOf(removing)) : undefined
  const more = (p: string, dir: boolean) => edit && (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button variant="ghost" size="icon-xs" aria-label={"More for " + p.split("/").pop()} data-slot="file-more"
            className="absolute top-1/2 right-1 -translate-y-1/2 text-muted-foreground opacity-0 hover:text-foreground focus-visible:opacity-100 group-hover/file:opacity-100 data-[popup-open]:opacity-100 [@media(hover:none)]:opacity-100" />
        }
      >
        <MoreHorizontalIcon className="size-3.5" />
      </DropdownMenuTrigger>
      <DropdownMenuContent data-slot="file-menu" align="end" className="w-44">
        {dir ? (
          <>
            <DropdownMenuItem onClick={() => ask({ kind: "make", dir: p, folder: false })}><FilePlusIcon />New file…</DropdownMenuItem>
            <DropdownMenuItem onClick={() => ask({ kind: "make", dir: p, folder: true })}><FolderPlusIcon />New folder…</DropdownMenuItem>
            {edit.folder && (
              <>
                <DropdownMenuItem onClick={() => ask({ kind: "rename", path: p, dir: true })}><PencilIcon />Rename…</DropdownMenuItem>
                <DropdownMenuItem variant="destructive" onClick={() => ask({ kind: "remove", path: p, dir: true })}><Trash2Icon />Delete…</DropdownMenuItem>
              </>
            )}
          </>
        ) : (
          <>
            <DropdownMenuItem onClick={() => ask({ kind: "rename", path: p })}><PencilIcon />Rename…</DropdownMenuItem>
            <DropdownMenuItem onClick={() => browse(p, parentOf(p))}><FolderInputIcon />Move to…</DropdownMenuItem>
            <DropdownMenuItem variant="destructive" onClick={() => ask({ kind: "remove", path: p })}><Trash2Icon />Delete…</DropdownMenuItem>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  )
  // The folders in one folder, for Move to.
  const inside = (dir: string) => {
    const got = dirs[dir]
    if (!got || got === "loading") return <Note depth={0}>Loading…</Note>
    if ("error" in got) return <Note depth={0}>Not readable: {got.error}</Note>
    const all = got.entries.filter((e) => e.dir)
    if (!all.length) return <Note depth={0}>No folders in it</Note>
    return all.map((e) => <PanelRow key={e.name} data-into={e.name} disabled={busy} onClick={() => browse(moving!.path, (dir && dir + "/") + e.name)} className="gap-2 text-xs max-sm:h-10"><FolderIcon className="size-3.5 shrink-0 text-ring/80" /><span className="truncate">{e.name}</span></PanelRow>)
  }
  const level = (dir: string, depth: number): React.ReactNode => {
    const got = dirs[dir]
    if (!got || got === "loading") return <Note depth={depth}>Loading…</Note>
    if ("error" in got) return <Note depth={depth}>Not readable: {got.error}</Note>
    if (!got.entries.length) return <Note depth={depth}>Empty</Note>
    return got.entries.filter((e) => e.dir || !q || e.name.toLowerCase().includes(q)).map((e) => {
      const p = dir ? dir + "/" + e.name : e.name
      if (!e.dir) return (
        <div key={p} className="group/file relative">
          <PanelRow data-file={p} chosen={p === current} aria-current={p === current || undefined} onClick={() => onOpen(p)} style={indent(depth, true)} className={"gap-2 py-1 text-xs" + (edit ? " pr-7" : "")}>
            <FileTextIcon className="size-3.5 shrink-0 text-muted-foreground" /><span className="truncate">{e.name}</span>
          </PanelRow>
          {more(p, false)}
        </div>
      )
      const on = open.has(p)
      return (
        <div key={p} className="flex flex-col">
          <div className="group/file relative">
            <PanelRow data-dir={p} aria-expanded={on} style={indent(depth)} className={"gap-1.5 py-1 text-xs" + (edit ? " pr-7" : "")}
              onClick={() => { if (!on) want(p); setOpen((s) => { const n = new Set(s); on ? n.delete(p) : n.add(p); return n }) }}>
              {on ? <ChevronDownIcon className="size-3.5 shrink-0 text-muted-foreground" /> : <ChevronRightIcon className="size-3.5 shrink-0 text-muted-foreground" />}
              <FolderIcon className="size-3.5 shrink-0 text-ring/80" /><span className="truncate">{e.name}</span>
            </PanelRow>
            {more(p, true)}
          </div>
          {on && level(p, depth + 1)}
        </div>
      )
    })
  }
  return (
    <div ref={box} data-slot="file-tree" className="flex flex-col">
      {(edit || files.scratch) && (
        <div data-slot="file-tools" className="flex flex-wrap gap-1 px-1 pb-1">
          {edit && <Button variant="ghost" size="xs" onClick={() => ask({ kind: "make", dir: root, folder: false })}><FilePlusIcon />New file</Button>}
          {edit && <Button variant="ghost" size="xs" onClick={() => ask({ kind: "make", dir: root, folder: true })}><FolderPlusIcon />New folder</Button>}
          {files.scratch && (
            <DropdownMenu>
              <DropdownMenuTrigger render={<Button variant="ghost" size="xs" aria-label="New scratch file" title="New scratch file" />}><NotebookPenIcon />Scratch</DropdownMenuTrigger>
              <DropdownMenuContent data-slot="scratch-menu" align="start" className="w-52">
                <DropdownMenuItem onClick={() => void scratch("py")}>Python</DropdownMenuItem>
                <DropdownMenuItem onClick={() => void scratch("ts")}>TypeScript</DropdownMenuItem>
                <DropdownMenuItem onClick={() => void scratch("md")}>Markdown</DropdownMenuItem>
                <DropdownMenuSeparator />
                {show && <DropdownMenuItem onClick={() => void showScratch()}><FolderOpenIcon />Open scratch folder</DropdownMenuItem>}
                <DropdownMenuItem onClick={() => void files.scratch!.folder().then((r) => { if ("error" in r) return say({ kind: "files", txt: "The scratch folder could not be read: " + r.error + ".", level: "bad" }, true); ask({ kind: "scratch" }); setTyped(r.folder) })}><FolderIcon />Change scratch folder…</DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          )}
        </div>
      )}
      {level(root, 0)}
      <Dialog open={!!asking && asking.kind !== "remove" && asking.kind !== "move"} onOpenChange={(o) => { if (!o && !busy) setAsking(null) }}>
        <DialogContent data-slot="file-name-ask" className="max-sm:z-[60] sm:max-w-md">
          <DialogTitle>{asking?.kind === "scratch" ? "Scratch folder" : asking?.kind === "rename" ? "Rename " + asking.path.split("/").pop() : asking?.kind === "make" && asking.folder ? "New folder" : "New file"}</DialogTitle>
          <form className="flex flex-col gap-3" onSubmit={submitName}>
            <Input aria-label={asking?.kind === "scratch" ? "Folder" : "Name"} autoFocus value={typed} onChange={(e) => { setTyped(e.target.value); setNote("") }} />
            <DialogDescription data-slot="file-ask-note" role="status">
              {note || (asking?.kind === "scratch" ? "New scratch files go in this folder of the workspace. P9 makes it if it is not there." : asking?.kind === "make" ? "In " + (asking.dir || "the top folder") + "." : asking?.kind === "rename" ? "In " + (parentOf(asking.path) || "the top folder") + "." : "")}
            </DialogDescription>
            <DialogFooter>
              <Button type="button" variant="outline" disabled={busy} onClick={() => setAsking(null)}>Cancel</Button>
              <Button type="submit" disabled={busy}>{asking?.kind === "scratch" ? "Use this folder" : asking?.kind === "rename" ? "Rename" : "Create"}</Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
      <Dialog open={!!moving} onOpenChange={(o) => { if (!o && !busy) setAsking(null) }}>
        <DialogContent data-slot="file-move" className="max-sm:z-[60] sm:max-w-md">
          {moving && (
            <>
              <DialogTitle className="truncate pr-8 leading-normal">Move {moving.path.split("/").pop()}</DialogTitle>
              <DialogDescription role="status" className="break-words">{note || "To " + (moving.to || "the top folder") + "."}</DialogDescription>
              <div ref={picker} tabIndex={-1} aria-label="Folders" role="group" className="next-scroll flex h-64 flex-col overflow-y-auto rounded-lg border border-border bg-card p-1 outline-none">
                {moving.to && <PanelRow data-up disabled={busy} onClick={() => browse(moving.path, parentOf(moving.to))} className="gap-2 text-xs max-sm:h-10"><CornerLeftUpIcon className="size-3.5 shrink-0 text-muted-foreground" />Up to {parentOf(moving.to).split("/").pop() || "the top folder"}</PanelRow>}
                {inside(moving.to)}
              </div>
              <DialogFooter>
                <Button variant="outline" disabled={busy} onClick={() => setAsking(null)}>Cancel</Button>
                <Button disabled={busy || moving.to === parentOf(moving.path)} onClick={move}>Move here</Button>
              </DialogFooter>
            </>
          )}
        </DialogContent>
      </Dialog>
      <Dialog open={!!removing} onOpenChange={(o) => { if (!o && !busy) setAsking(null) }}>
        <DialogContent data-slot="file-delete-ask" showCloseButton={false} className="max-sm:z-[60] sm:max-w-md">
          <DialogTitle>Delete “{removing?.split("/").pop()}”?</DialogTitle>
          <DialogDescription role="status">
            {note || (asking?.kind === "remove" && asking.dir ? <>Moves {removing} and everything in it to the trash (where there is none, P9's recovery folder keeps it for 2 hours). Delete permanently frees the space now.{[...docs].some(([k, d]) => k.startsWith(keyOf(removing!) + "/") && d.text !== d.saved) ? " Unsaved changes inside go too." : ""}</> : <>Moves {removing} to the trash (where there is none, P9's recovery folder keeps a copy for 2 hours). Delete permanently frees the space now.{draft && draft.text !== draft.saved ? " Its unsaved changes go too." : ""}</>)}
          </DialogDescription>
          <DialogFooter>
            <Button variant="outline" autoFocus disabled={busy} onClick={() => setAsking(null)}>Cancel</Button>
            <Button variant="outline" className="text-destructive" disabled={busy} onClick={() => remove(true)}>Delete permanently</Button>
            <Button variant="destructive" disabled={busy} onClick={() => remove(false)}>Delete</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}

// A file's text while it is open or has a draft: kept across closing the editor, as the old screen's docs. Keyed by
// place and name, so a draft never shows on a file of the same name in another folder.
// from: the chat a linked machine's file was opened from, and that machine's name.
// ok: saved since it was opened, so its chat may.
type Doc = { text: string; saved: string; hash: string; ok?: boolean; from?: { chat: string; name?: string } }
const docs = new Map<string, Doc>()
const saving = new Set<string>()
// Each file's run terminal, by the same key, so closing the editor leaves the program going and opening the file shows it again.
const runs = new Map<string, { id: string; ended: boolean; hidden: boolean }>()
// The phone leaving for the login page keeps every draft and the open file's key (the old phone page's p9-file-draft);
// PhoneFiles puts them back over the version they were read as, so Save still refuses a file changed on disk meanwhile.
const KEPT = "p9-next-file-drafts" // NextApp reads it too (the Files tab opens on it)
let shown: string | null = null
// A draft typed in place and not saved yet, for a list that marks it.
const draftsHeard = new Set<() => void>()
/** fn at each file that got a draft or lost it; the answer ends it. */
export const onDrafts = (fn: () => void) => { draftsHeard.add(fn); return () => { draftsHeard.delete(fn) } }
/** Drops what was typed in a file and not saved. */
export const dropDraft = (place: string, name: string) => { docs.delete(place + "\0" + name) }
export const drafted = (place: string, name: string) => { const d = docs.get(place + "\0" + name); return !!d && d.text !== d.saved }
const DESKTOP = typeof window !== "undefined" && !!(window as { p9?: { mission?: unknown } }).p9?.mission
const wrote = new Set<string>() // the drafts this window kept: one saved or dropped since is not another window's
// This window's own machine, once read. A kept draft names the one it was typed on, as the window can be on another P9 when it
// comes back: "" is then another machine, and its draft goes under that one's place (panel-tabs.mjs draftAt).
let ownId: string | undefined
type Kept = [string, Doc, (string | null)?]
const held: Kept[] = [] // read back, and waiting for ownId, or for the file's other draft to go
const placeHeld = () => {
  for (const row of held.splice(0)) {
    const key = DESKTOP ? draftAt(row[0], row[2], ownId) : row[0]
    const there = DESKTOP && key !== null ? docs.get(key) : undefined
    if (key === null || (there && there.text !== there.saved)) held.push(row); else docs.set(key, row[1])
  }
  for (const heard of draftsHeard) heard()
}
const keepDrafts = () => {
  const mine = [...docs].filter(([, d]) => d.text !== d.saved)
  let others: Kept[] = [] // what another window kept as it closed; this one took its own as it loaded
  if (DESKTOP) try { others = (JSON.parse(localStorage.getItem(KEPT) ?? "null")?.drafts ?? []).filter(([was, , on]: Kept) => { const k = draftAt(was, on, ownId); return k === null || (!docs.has(k) && !wrote.has(k)) }) } catch {}
  others.push(...held)
  for (const [k] of mine) wrote.add(k)
  // On a phone a file outside the workspace is named only for its unsaved words.
  const open = shown && !DESKTOP && FULL.test(shown.slice(shown.indexOf("\0") + 1)) && !mine.some(([k]) => k === shown) ? null : shown
  if (mine.length || others.length) localStorage.setItem(KEPT, JSON.stringify({ drafts: [...others, ...mine.map(([k, d]): Kept => [k, d, ownId])], shown: open }))
  else if (DESKTOP) localStorage.removeItem(KEPT) // a phone's may still wait for its Files tab
}
beforeLogin.add(keepDrafts)
function takeKept(): string | null {
  let kept: { drafts?: unknown; shown?: unknown } | null = null
  try { kept = JSON.parse(localStorage.getItem(KEPT) ?? "null") } catch {}
  localStorage.removeItem(KEPT)
  // The 0.1.8 phone page kept its one open file as p9-file-draft ({path, root, place, hash, content, text}): a workspace
  // file comes in once, as this list's one draft, over the version it was read as, so Save still refuses a file changed
  // on disk meanwhile.
  // ponytail: one from a Mission note (root) or an outside folder (place) stays in storage, unread: /next keys neither.
  try {
    const old = oldFileDraft()
    if (old) {
      localStorage.removeItem("p9-file-draft")
      const key = "\0" + old.path
      kept = { drafts: [...(Array.isArray(kept?.drafts) ? kept.drafts : []), [key, { text: old.text, saved: typeof old.content === "string" ? old.content : "", hash: old.hash }]], shown: kept?.shown ?? key }
    }
  } catch {}
  if (!kept || !Array.isArray(kept.drafts)) return null
  for (const [key, d, on] of kept.drafts as Kept[]) if (typeof key === "string" && typeof d?.text === "string" && typeof d.saved === "string" && typeof d.hash === "string") held.push([key, { text: d.text, saved: d.saved, hash: d.hash, ...(typeof d.from?.chat === "string" && { from: d.from }) }, typeof on === "string" ? on : null])
  placeHeld()
  return typeof kept.shown === "string" ? kept.shown : null
}

// The desktop window reloading, closing or restarting for an update keeps its drafts the same way: its file tabs come back,
// and so does their text; one with no tab is marked in the Files list.
if (DESKTOP) {
  takeKept(); window.addEventListener("pagehide", keepDrafts)
  let stop: (() => void) | undefined
  subscribeCatalog((catalog: MachineCatalog | null) => {
    stop?.()
    const read = () => { const id = catalog?.primary().id; if (id && id !== "local" && id !== ownId) { ownId = id; panelTabs.ownRead(id, catalog!.primary().name); placeHeld() } }
    stop = catalog?.subscribe(read); read()
  })
}

// The editor for name, in a window or as a tab of the side panel: text with line numbers, Ctrl S to save, Discard, and the changed-on-disk bar; an image is shown
// read-only, and so is a project's own file or one files.readOnly names. Preview draws a Markdown file rendered and a code file as a Code Block, Edit goes back; readMd: a Markdown file opens in Preview (the phone's).
// line: open with the cursor on that line, scrolled to it (a `file:line` path from a reply), once per open, and again for a new n (a second click on the same link).
// A P9 reached over the network (the phone, a browser) with this device offline: Save waits, as on the old phone page.
export function useOffline() {
  const remote = typeof document !== "undefined" && !!document.querySelector('meta[name="p9-remote"]')
  const [off, setOff] = React.useState(() => remote && !navigator.onLine)
  React.useEffect(() => {
    if (!remote) return
    const now = () => setOff(!navigator.onLine), stop = new AbortController()
    addEventListener("online", now, { signal: stop.signal }); addEventListener("offline", now, { signal: stop.signal })
    return () => stop.abort()
  }, [remote])
  return off
}

// Undo or redo with the cursor in no field: the browser would undo typing in a field behind the dialog (the file search).
const undoesBehind = (e: React.KeyboardEvent) => (e.ctrlKey || e.metaKey) && /^[zy]$/i.test(e.key)
  && !(e.target as HTMLElement).isContentEditable && !(e.target as HTMLElement).matches("input, textarea")
/** Selected lines as they go in the message box: the file, the line numbers, then the lines in a fence longer than any in them. */
const askText = (file: string, { from, to, text }: Lines, lang: string, note: string) => {
  const fence = "`".repeat(Math.max(3, ...(text.match(/`+/g) ?? []).map((run) => run.length + 1)))
  return "`" + file + "` " + (from === to ? "line " + from : "lines " + from + "-" + to) + (note && " (" + note + ")") + ":\n" + fence + (lang === "text" ? "" : lang) + "\n" + text + "\n" + fence + "\n"
}

// ask: puts text in the open chat's message box and shows that chat; without it (no chat open) Ask the agent is not offered.
export type Ask = (text: string) => void
// The editor's window: on a phone the whole visible screen, above the keyboard. The phone's Changes view opens in the same one.
export const EDITOR_FRAME = "flex h-[min(85vh,48rem)] flex-col gap-2 p-2 *:data-[slot=dialog-close]:top-1 *:data-[slot=dialog-close]:right-1 max-sm:top-[var(--vvtop,0px)] max-sm:h-[var(--vvh,100dvh)] max-sm:max-w-none max-sm:translate-y-0 max-sm:gap-0 max-sm:rounded-none max-sm:p-0 max-sm:pb-[env(safe-area-inset-bottom)] max-sm:[.kbd_&]:pb-0 sm:max-w-4xl pointer-coarse:[.kbd_&]:top-[var(--vvtop,0px)] pointer-coarse:[.kbd_&]:h-[var(--vvh,100dvh)] pointer-coarse:[.kbd_&]:translate-y-0"

export function FileEditor({ files, name, line, n, onClose, readMd, ask }: { files: Files; name: string | null; line?: number; n?: number; onClose: () => void; readMd?: boolean; ask?: Ask }) {
  const [, redraw] = React.useReducer((n: number) => n + 1, 0)
  const offline = useOffline(), inTab = useInTab()
  const [error, setError] = React.useState<string | null>(null)
  const [image, setImage] = React.useState<{ src: string } | Failed | null>(null)
  // Kept with its file's name: a save's answer that lands after another file opened is not shown on that one.
  const [answer, setConflict] = React.useState<{ name: string; diskContent?: string; diskHash?: string } | null>(null)
  const [reads, setReads] = React.useState(0), [loads, setLoads] = React.useState(0)
  const [copied, setCopied] = React.useState("")
  const [jumped, setJumped] = useKept("file-jumped", "")
  const picked = React.useRef<(() => Lines) | null>(null), [hasPick, setHasPick] = React.useState(false)
  const [keysAt, setKeysAt] = React.useState<HTMLElement | null>(null)
  const project = name ? PROJECT.exec(name) : null, own = name ? CHAT.exec(name) : null
  const shownName = project ? project[2] ?? "" : own ? own[2] : name ?? ""
  const isImage = !!name && FILE_IMAGE.test(name)
  // Words typed before the chat's mode was narrowed stay a draft: Save asks the daemon, which says why not.
  const no = name && files.readOnly?.(name), why = typeof no === "string" && (drafted(files.place ?? "", name!) || docs.get((files.place ?? "") + "\0" + name)?.ok) ? false : no, fixed = !!project || !!own || !!why
  const mdFile = !!name && /\.md$/i.test(name), isMd = !!readMd && mdFile
  const lang = name && !isImage ? codeLanguage(name.match(/\.([^./]+)$/)?.[1]) : "text"
  const canRead = mdFile || lang !== "text"
  const [reading, setReading] = useKept("file-reading", isMd)
  const key = name && (files.place ?? "") + "\0" + name
  const pressed = React.useRef("") // the run that Run or Show run opened while the file was open: its terminal takes the cursor
  React.useEffect(() => { shown = key && (DESKTOP || !fixed) ? key : null; if (!key) { setJumped(""); pressed.current = "" } }, [key]) // eslint-disable-line react-hooks/exhaustive-deps
  const readOf = React.useRef(name)
  React.useEffect(() => { if (readOf.current !== name) setReading(isMd); readOf.current = name }, [name, isMd]) // eslint-disable-line react-hooks/exhaustive-deps
  React.useEffect(() => {
    setError(null); setImage(null); setConflict(null); setCopied("")
    if (!name || !key) return
    let live = true
    if (isImage) void files.image(name).then((r) => live && setImage(r))
    // Read again on every open, so a file changed elsewhere shows as it is now; only a draft is kept.
    else {
      // Also for a file that opens to read: Edit then works if the signal is gone by the time it is pressed.
      loadEditor().catch(() => {})
      if (held.length) placeHeld() // one that waited for what was typed here since
      const old = docs.get(key)
      if (old && old.text === old.saved) { docs.delete(key); redraw() }
      void files.read(name).then((r) => {
        if (!live) return
        if ("error" in r) setError(r.error)
        else if (!r.content) setReading(false) // nothing to read yet: a new Markdown file opens to type in
        if (!("error" in r) && !docs.has(key)) docs.set(key, { text: r.content, saved: r.content, hash: r.hash, ...(files.on?.chat && { from: { chat: files.on.chat, name: files.on.name } }) })
        redraw()
      })
    }
    return () => { live = false }
  }, [files, name, key, isImage, reads])
  // Its link clicked again: a file that did not open is read again.
  const asked = React.useRef(n)
  React.useEffect(() => { if (asked.current !== n) { asked.current = n; if (key && (error || (image && "error" in image))) setReads((r) => r + 1) } }, [n]) // eslint-disable-line react-hooks/exhaustive-deps
  const d = key ? docs.get(key) : undefined
  const conflict = answer?.name === name ? answer : null
  const dirty = !!d && d.text !== d.saved
  React.useEffect(() => { for (const heard of draftsHeard) heard() }, [key, dirty])
  React.useEffect(() => onDrafts(redraw), []) // a kept draft put back while its file is open
  const busy = !!key && saving.has(key)
  const far = files.on?.far ? files.on.name || "another machine" : "", there = far && " on " + far
  // Whether the text was saved; it says why when it was not.
  const save = async (over?: string) => {
    if (!name || !key || !d || saving.has(key) || offline || (!over && d.text === d.saved)) return false
    saving.add(key); redraw()
    const text = d.text, r = await files.save(name, over ?? d.hash, text), clear = () => setConflict((c) => c?.name === name ? null : c)
    saving.delete(key)
    if ("hash" in r) { const got = r.content ?? text; if (d.text === text) d.text = got; d.saved = got; d.hash = r.hash; d.ok = true; clear(); say({ kind: "saved", txt: "Saved " + name + there, level: "ok" }, true) }
    else if ("conflict" in r) { setConflict({ name, ...r.conflict }); say({ kind: "not saved", txt: name + (r.conflict.diskHash === undefined ? " is no longer on " + (far || "disk") + "." : there + " changed on disk since you opened it.") + " Your text is still here.", level: "warn" }, true) }
    else say({ kind: r.unsure ? "not sure" : "not saved", txt: (r.unsure ? "Not sure if " + name + there + " was saved: " : "Could not save " + name + there + ": ") + r.error + ". Your text is still here.", level: "bad" }, true)
    redraw()
    return "hash" in r
  }
  const canRun = !!files.run && !!name && !fixed && !!runsWith(name), shownRun = key ? runs.get(key) : undefined
  const [starting, setStarting] = React.useState(false)
  // A page read again has forgotten its runs, and a renamed file's run is under its old name: the daemon knows both.
  React.useEffect(() => {
    if (!canRun || !name || !key || runs.has(key)) return
    void files.run!.live(files.place?.startsWith("/") ? files.place + "/" + name : name).then((id) => {
      if (id && !runs.has(key)) { runs.set(key, { id, ended: false, hidden: false }); redraw() }
    })
  }, [files, name, key, canRun])
  // A draft is saved first; a save that fails or conflicts runs nothing. The daemon runs only the bytes with this hash.
  const start = async () => {
    if (!canRun || !name || !key || !d || starting || busy || offline) return
    setStarting(true)
    try {
      if (dirty && !(await save())) return
      const r = await files.run!.start(name, d.hash)
      if ("terminal" in r) { pressed.current = r.terminal; runs.set(key, { id: r.terminal, ended: false, hidden: false }); setReading(false) }
      else if (r.error === CHANGED) { setReads((n) => n + 1); say({ kind: "not run", txt: name + " changed on disk since you opened it. " + (d.text === d.saved ? "It is read again: look it over, then press Run." : "What you typed is kept: press Save to choose between the two."), level: "warn" }, true) }
      else say({ kind: "not run", txt: "Could not run " + name + ": " + r.error + ".", level: "bad" }, true)
    } finally { setStarting(false) }
  }
  const end = async () => {
    if (!shownRun) return
    const r = await files.run!.stop(shownRun.id)
    if ("error" in r) say({ kind: "not stopped", txt: "Could not stop " + name + ": " + r.error + ".", level: "bad" }, true)
    else { shownRun.ended = true; redraw() }
  }
  const hide = (hidden: boolean) => { if (shownRun) { shownRun.hidden = hidden; pressed.current = shownRun.id; redraw() } }
  const spot = line ? [key, line, n ?? 0].join(":") : ""
  return (
    <View open={!!name} close={onClose}>
      {/* On a phone it is the whole visible screen, above the keyboard (as on any touch screen while its keyboard is up), and the text runs edge to edge: only the rows around it keep a margin. Ctrl S saves from anywhere in the editor, its title and buttons too (the old modal's own keys). */}
      <ViewContent data-slot="file-editor" onKeyDown={(e) => { if (undoesBehind(e)) e.preventDefault(); if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") { e.preventDefault(); if (!fixed && !isImage) void save() } }} className={cn("max-sm:z-[60]", EDITOR_FRAME, inTab && "gap-0 p-0")}>
        <ViewTitle className={cn("truncate pr-8 pl-1 font-mono text-sm max-sm:py-2 max-sm:pr-10 max-sm:pl-2", inTab && "px-4 py-2")}>{shownName}</ViewTitle>
        <ViewDescription className="sr-only">{fixed || isImage ? typeof why === "string" && !isImage ? why : "Read-only" : keyText("Edit, then Ctrl S to save.") + (canRun && !files.run!.phone ? " F6 leaves a run's terminal for its buttons." : "")}</ViewDescription>
        {conflict && (
          <div data-slot="file-conflict" className={cn("flex flex-col gap-2 rounded-md border border-border bg-muted/50 p-3 text-xs max-sm:rounded-none max-sm:border-x-0 max-sm:border-b-0 max-sm:p-2", inTab && "rounded-none border-0 px-4")}>
            {conflict.diskHash !== undefined ? (
              <>
                <p>Changed on disk since you opened it. Your text is still here.</p>
                <div className="flex gap-2">
                  <Button variant="outline" size="sm" onClick={() => { if (d) Object.assign(d, { text: conflict.diskContent ?? "", saved: conflict.diskContent ?? "", hash: conflict.diskHash }); setLoads((n) => n + 1); setConflict(null) }}>Load disk version</Button>
                  <Button size="sm" disabled={offline} title={offline ? "Offline: saves once online" : undefined} onClick={() => void save(conflict.diskHash)}>Save mine over it</Button>
                </div>
              </>
            ) : (
              <>
                <p>This file is no longer on {far && far + "'s "}disk (moved, renamed or deleted elsewhere). Your text is still here: copy it before you close.</p>
                <div className="flex gap-2">
                  <Button size="sm" onClick={() => void navigator.clipboard.writeText(d?.text ?? "").then(() => setCopied("Copied"), () => setCopied("Copy failed"))}>{copied || "Copy my text"}</Button>
                </div>
              </>
            )}
          </div>
        )}
        {/* A phone with its keyboard up has room for one: the code, or the run's terminal while it is typed in. */}
        <div className={cn("flex min-h-0 flex-1 overflow-hidden rounded-md border border-border bg-background max-sm:rounded-none max-sm:border-x-0 max-sm:[.kbd_[data-slot=file-editor]:has([data-slot=file-run]:focus-within)_&]:hidden", inTab && "rounded-none border-0")}>
          {isImage ? (
            !image ? <p className="m-auto text-xs text-muted-foreground">Loading…</p>
              : "error" in image ? <p className="m-auto max-w-sm px-3 text-center text-xs text-muted-foreground">{(image.error !== "not-found" && (fileImageError as Record<string, string>)[image.error]) || openWords(image.error, files.on?.name, !!far)}</p>
              : <img src={image.src} alt={shownName} className="m-auto max-h-full max-w-full object-contain" />
          ) : !d ? (
            <p className="m-auto max-w-sm px-3 text-center text-xs text-muted-foreground">{error ? openWords(error, files.on?.name, !!far) : "Loading…"}</p>
          ) : reading ? (
            // md shows raw HTML as text and links and images as plain text, as the old screens' preview.
            <div data-md data-slot="file-rendered" data-keep-scroll className="min-w-0 flex-1 overflow-auto p-3 text-sm">
              {mdFile ? mdParts(md, d.text).map((p: any, i: number) => p.html === undefined
                ? <CodeView key={i} code={p.code} language={p.lang} className="my-2" />
                : <div key={i} data-run className="contents" dangerouslySetInnerHTML={{ __html: p.html }} />)
                : <CodeView code={d.text} language={lang} fold={false} className="border-0" />}
            </div>
          ) : (
            <React.Suspense fallback={<p className="m-auto text-xs text-muted-foreground">Loading…</p>}>
              {/* The disk's version starts a new editor, so undo cannot bring the old text back over it. */}
              <CodeEditor key={key + "\0" + loads} value={d.text} language={lang} label={shownName} readOnly={fixed}
                line={jumped === spot ? undefined : line} onJumped={() => setJumped(spot)}
                onChange={(text) => { d.text = text; redraw() }} onPick={(lines) => { picked.current = lines; setHasPick(!!lines) }} keysAt={keysAt} />
            </React.Suspense>
          )}
        </div>
        {canRun && shownRun && !shownRun.hidden && (
          <div data-slot="file-run" className="flex min-h-0 flex-col max-sm:flex-1 max-sm:[.kbd_&:not(:focus-within)]:hidden">
            <React.Suspense fallback={null}>
              <Terminal key={shownRun.id} target={shownRun.id} inDialog onHide={files.run!.phone ? undefined : () => hide(true)} run={{ ended: shownRun.ended, pressed: pressed.current === shownRun.id, buttons: <>
                <Button variant="ghost" size="xs" disabled={starting || busy || offline} onClick={() => void start()}><PlayIcon />Run again</Button>
                <Button variant="ghost" size="xs" disabled={shownRun.ended || offline} onClick={() => void end()}>Stop</Button>
                {files.run!.phone && <Button variant="ghost" size="icon-sm" aria-label="Hide the terminal" onClick={() => hide(true)}><XIcon className="size-3.5" /></Button>}
              </> }} />
            </React.Suspense>
          </div>
        )}
        <div data-slot="file-foot" className={cn("flex items-center gap-2 pl-1 text-xs text-muted-foreground max-sm:flex-wrap max-sm:px-2 max-sm:py-1", inTab && "px-4 py-2")}>
          <span className="min-w-0 truncate font-mono max-sm:hidden">{shownName}</span>
          {far && <span data-slot="file-machine" className="min-w-0 truncate">on {far}</span>}
          <span className="flex-1" />
          {ask && hasPick && <Button variant="outline" size="sm" onMouseDown={(e) => e.preventDefault()} title="Puts the selected lines in the message box. You send it." onClick={() => {
            const place = files.place?.startsWith("/") ? files.place + "/" : ""
            if (picked.current) { ask(askText(place + shownName, picked.current(), lang, project ? "a file of this project" : dirty ? "with changes not saved yet" : "")); onClose() }
          }}>Ask the agent</Button>}
          {canRead && d && (fixed || isImage) && <Button variant="outline" size="sm" onClick={() => setReading((r) => !r)}>{reading ? "Text" : "Preview"}</Button>}
          {fixed || isImage ? <span data-slot="file-read-only">{typeof why === "string" && !isImage ? why : "Read-only"}</span> : d && (
            <>
              <span className="max-sm:hidden">{keyText("Ctrl S")}</span>
              {canRun && (!shownRun ? <Button variant="outline" size="sm" disabled={starting || busy || offline} title={offline ? "Offline: runs once online" : "Saves the file, then runs it in a terminal here"} onClick={() => void start()}><PlayIcon />Run</Button>
                : shownRun.hidden && <Button variant="outline" size="sm" onClick={() => hide(false)}>Show run</Button>)}
              {canRead && <Button variant="outline" size="sm" onClick={() => setReading((r) => !r)}>{reading ? "Edit" : "Preview"}</Button>}
              {dirty && <Button variant="outline" size="sm" disabled={busy} onClick={() => { if (key) docs.delete(key); setConflict(null); setReads((n) => n + 1) }}>Discard</Button>}
              {dirty ? <><span className="rounded-md bg-muted px-1.5 py-0.5 text-foreground">draft</span><Button size="sm" disabled={busy || offline} title={offline ? "Offline: saves once online" : undefined} onClick={() => void save()}>Save</Button></> : <span>saved</span>}
            </>
          )}
        </div>
        <div ref={setKeysAt} className="contents [[data-slot=file-editor]:has([data-slot=file-run]:focus-within)_&]:hidden" />
      </ViewContent>
    </View>
  )
}

// A path linked in a chat's reply (chat-paths.mjs marks and finds it; NextApp sets pathAsk): asked again on the click, since
// the file may have gone since the reply, then the name FileEditor opens it by. A workspace file by its path, a project's own
// file by its project, a file outside the workspace (Unrestricted mode) by its real path; the daemon checks each read and save
// again. A phone opens the ones outside its workspace when the machine's P9 says it lets one (view), to edit when it says save. line: a `file:line`
// path's line, where the editor opens. dir: a workspace folder, for the Files panel. A pdf or any other kind goes to main, as
// on the old screen; without main (the phone, a browser) a workspace one opens here (openHere). null: nothing for NextApp to open.
// ask: the path is on another computer (server), and P9 has not looked at it: the user is asked with the path P9 would open.
// Their yes is kept here for that chat and that computer, until the window loads again.
type Found = { type: string; rel?: string; real?: string; project?: boolean; chat?: boolean; line?: number; view?: boolean; save?: boolean; server?: string; path?: string }
export type ShareQuestion = { path: string; server: string; done: (yes: boolean) => void }
// One look at a time (looking: the computer waited for): one that does not answer holds a file thread of the daemon, which has four.
const sharesOk = new Set<string>()
let looking = ""
export function ShareAsk({ path, server, done }: ShareQuestion) {
  return (
    <Dialog open onOpenChange={(open) => { if (!open) done(false) }}>
      <DialogContent data-slot="share-ask" showCloseButton={false} className="sm:max-w-md">
        <DialogTitle>Open this file from another computer?</DialogTitle>
        <DialogDescription className="break-all whitespace-pre-wrap font-mono text-[12.5px] text-foreground">{path}</DialogDescription>
        <p className="text-xs text-muted-foreground">An agent’s reply leads to this path, maybe through a folder link on this computer. Open it only if you know the computer “{server}”: Windows signs in there with your account. After Open, P9 does not ask again about it in this chat until the window reloads.</p>
        <DialogFooter>
          <Button variant="outline" autoFocus onClick={() => done(false)}>Cancel</Button>
          <Button onClick={() => done(true)}>Open</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

// A pdf or listed document linked in a reply, opened on a device with no main (the phone): its pieces from the daemon
// (found-piece, from the machine the chat is on), put together into one file whose type comes from its kind, never from
// its bytes or name. Where the device can share files (the share sheet shows a pdf) it is shared; else a pdf opens in a new
// tab and anything else downloads. A share needs a fresh tap, which a slow fetch has spent: then a toast's button shares it.
// Null once it opened (or the sheet was closed), else the toast's words.
const OPEN_HERE_MAX = 64 * 1024 * 1024 // ponytail: the whole file sits in the phone's memory; a bigger one opens in the desktop app
type Piece = { data?: unknown; size?: unknown; mtimeMs?: unknown; ctimeMs?: unknown; ino?: unknown; name?: unknown; error?: unknown }
// A file that takes a while to come: the message stays, with Stop, until what this gives back is called.
const coming = (title: string, stop: () => void) => {
  const id = toast.add({ title, type: "success", timeout: 0, actionProps: { children: "Stop", onClick: () => { toast.close(id); stop() } } })
  return () => toast.close(id)
}
async function openHere(chat: string, text: string, pdf: boolean, { on, name: machine }: Home): Promise<string | null> {
  const { comingFrom, stoppedWords } = await import("../chat-paths.mjs")
  let stopped = false, close: (() => void) | undefined
  const stop = () => { stopped = true; say({ kind: "chat", txt: stoppedWords(text), level: "ok", plain: true }, true) }
  const began = Date.now(), parts: Uint8Array[] = []
  let size = 0, offset = 0, was = "", name = ""
  const slow = setTimeout(() => { close = coming(on ? comingFrom(text, machine) : text + " is opening.", stop) }, 1500)
  try {
    do {
      const r = await (on ? shownChat.file?.(chat, on, "filePiece", { id: chat, text, offset }) : phoneRequest("POST", "/chat/" + chat + "/found-piece", { text, offset })) ?? { status: 503 } as Answer, b = (r.body ?? {}) as Piece
      if (stopped) return null
      if (r.status === 403 && b.error === "program") return text + " did not open: P9 never runs a program from a link."
      if (b.error === "sign-in-file") return openWords(b.error, machine, !!on)
      if (r.status !== 200 || typeof b.data !== "string" || typeof b.size !== "number" || !Number.isSafeInteger(b.size) || b.size < 0)
        return r.status === 404 ? text + " is not there any more." : text + " did not open."
      // Size, times and inode come with each piece, so a file swapped between two pieces is never opened half old, half new.
      const now = [b.size, b.mtimeMs, b.ctimeMs, b.ino].join()
      if (!was) {
        if (b.size > OPEN_HERE_MAX) return text + " is over 64 MiB, so it opens in the P9 desktop app."
        was = now; size = b.size; name = String(b.name ?? "").split(/[\\/]/).pop() || (pdf ? "file.pdf" : "file")
      }
      const bytes = Uint8Array.from(atob(b.data), (ch) => ch.charCodeAt(0))
      if (now !== was || (!bytes.length && offset < size)) return text + " changed while it came; tap it again."
      parts.push(bytes); offset += bytes.length
    } while (offset < size)
  } finally { clearTimeout(slow); close?.() }
  const file = new File(parts as BlobPart[], name, { type: pdf ? "application/pdf" : "application/octet-stream" })
  // A fetch over a second has used up the tap (a share, or a pdf's new tab, which a browser blocks then): the toast's
  // button is the fresh one.
  const ready = () => void toast.add({ title: name + " is ready.", type: "success", timeout: 20000,
    actionProps: { children: "Open " + name, onClick: () => void hand(file, pdf).then((again) => again && say({ kind: "chat", txt: text + " did not open.", level: "warn" }, true)) } })
  if (Date.now() - began > 1000 && (pdf || navigator.canShare?.({ files: [file] }))) return ready(), null
  if (await hand(file, pdf)) ready()
  return null
}
// Shares the file, or opens it (pdf) or downloads it. True when the share needs a fresh tap.
async function hand(file: File, pdf: boolean): Promise<boolean> {
  if (navigator.canShare?.({ files: [file] })) {
    try { await navigator.share({ files: [file] }); return false } catch (error) {
      const why = (error as { name?: string }).name
      if (why === "AbortError") return false // the sheet was closed
      if (why === "NotAllowedError") return true
    }
  }
  const a = document.createElement("a")
  a.href = URL.createObjectURL(file)
  if (pdf) { a.target = "_blank"; a.rel = "noopener" } else a.download = file.name
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 60_000)
  return false
}
export async function openReplyPath(chat: string, text: string, project: string | null | undefined, phone: boolean, homeNow: () => Home | null, askShare: (q: Omit<ShareQuestion, "done">) => Promise<boolean>): Promise<{ name: string; line?: number; home: Home; share?: boolean; save?: boolean } | { dir: string; outside?: boolean } | null> {
  const home = homeNow()
  const { askAgain, lookAt, missWords, openFound, pathFound } = await import("../chat-paths.mjs")
  // Which machine the chat is on is not known: another one's file of that name is not opened instead.
  if (!home) return say({ kind: "chat", txt: text + " did not open: P9 does not know which machine this chat is on now.", level: "warn" }, true), null
  const was = pathFound(chat, text) as Found | null
  let f = await askAgain(chat, text) as Found | "gone" | null, look: string | undefined
  if (f && f !== "gone" && f.type === "ask") {
    const { path, server } = f as Required<Found>, key = chat + "\0" + server
    if (!sharesOk.has(key) && !await askShare({ path, server })) return null
    sharesOk.add(key)
    if (looking) return say({ kind: "chat", txt: "Still waiting for " + looking + " to answer.", level: "warn" }, true), null
    look = path; looking = server
    const slow = setTimeout(() => say({ kind: "chat", txt: "Waiting for " + server + " to answer.", level: "ok" }, true), 1500)
    f = await lookAt(chat, text, path) as Found | null
    clearTimeout(slow); looking = ""
    if (!f) return say({ kind: "chat", txt: path + " did not open: it is not there, or " + server + " did not answer.", level: "warn" }, true), null
  }
  // The chat moved while its machine was asked: the answer is about the one it left.
  if (homeNow()?.on !== home.on) return say({ kind: "chat", txt: text + " did not open: this chat is not on the same machine any more. Open it again.", level: "warn" }, true), null
  if (!f || f === "gone") return say({ kind: "chat", txt: missWords(text, f, home.name, !phone && !!home.on && !!was && was.rel === undefined && !was.chat), level: "warn" }, true), null
  const away = f.rel === undefined || !!f.project || !!f.chat
  if ((phone || home.on) && f.type !== "dir" && away && !f.view)
    return say({ kind: "chat", txt: text + " did not open: P9 on " + (home.name || "this machine") + " needs an update before it opens this file" + (phone ? " on a phone." : "."), level: "warn" }, true), null
  if (home.on && f.type === "dir") return say({ kind: "chat", txt: text + " is a folder on " + home.name + ". Files shows only the machine this " + (phone ? "phone is signed in to." : "window is on."), level: "warn" }, true), null
  if (f.type === "dir") return f.rel !== undefined ? { dir: f.rel } : phone ? { dir: f.real!, outside: true } : (say({ kind: "chat", txt: text + " is a folder outside the workspace; only its files open from here.", level: "warn" }, true), null)
  // No main (the phone, a browser): the file comes here in pieces and opens here.
  if ((f.type === "pdf" || f.type === "other") && !(window as { p9?: { openFound?: unknown } }).p9?.openFound) {
    const why = await openHere(chat, text, f.type === "pdf", home)
    if (why) say({ kind: "chat", txt: why, level: "warn" }, true)
    return null
  }
  if (f.type === "pdf" || f.type === "other") { const why = await openFound(chat, text, say, { look, on: home.on, name: home.name, coming }); if (why) say({ kind: "chat", txt: why, level: "warn" }, true); return null }
  if (f.project && !project) return say({ kind: "chat", txt: text + " is a project's own file, and this chat is not in a project any more.", level: "warn" }, true), null
  const name = f.chat ? ":chat-files/" + chat + "/" + f.real : f.rel === undefined ? f.real : f.project ? ":project-files/" + project + "/" + f.rel : f.rel
  return name ? { name, line: f.line, home, share: !!look, save: f.save } : null
}

// The editor for a path opened from a reply: the desktop's files or the phone's workspace, as their Files panels read them,
// or the linked machine's the chat is on. home: that machine, as it was when the file was opened, whatever is shown since.
export function ReplyFile({ name, line, n, host, phone, chat, home: { on, name: machine }, save, agent, onClose, ask }: { name: string | null; line?: number; n?: number; host?: string; phone: boolean; chat: string; home: Home; save?: boolean; agent?: string; onClose: () => void; ask?: Ask }) {
  const mission = (window as unknown as { p9?: { mission?: Mission } }).p9?.mission
  const files = React.useMemo(() => on ? farFiles({ on, name: machine }, chat, phone, save, (action, body) => shownChat.file?.(chat, on, action, body), agent)
    : phone ? { ...phoneFiles(null, () => {}, undefined, undefined, chat, agent), readOnly: viewed(save, machine, agent), on: { name: machine, far: false, chat } } : mission ? desktopFiles(mission, host, machine, chat) : null, [phone, mission, host, chat, on, machine, save, agent])
  return files && <FileEditor files={files} name={name} line={line} n={n} onClose={onClose} readMd={phone && !line} ask={ask} />
}

type Scope = "project" | "workspace"
const SCOPE_KEY = "eh-file-scope"
const readScope = (): Scope => localStorage.getItem(SCOPE_KEY) === "workspace" ? "workspace" : "project"

// The desktop panel: the scope switch, the search and the tree, and the editor for the file opened from it.
// openAt: a workspace folder linked in a reply, shown open on the Workspace scope; n tells a second click on it from the first.
// send: Send files (the local desktop window only; move.tsx asks and sends): whether a send ran, null when its code did not
// load; last: the remote it goes to.
// outside: a folder outside the workspace, by its full path (a phone's link).
export type OpenAt = { dir: string; n: number; outside?: boolean }
// Browse files asks once: the search box takes focus when the ask arrives or when Files mounts with it, then clears it.
function useFind(find?: boolean, found?: () => void) {
  const ref = React.useRef<HTMLInputElement>(null)
  React.useEffect(() => { if (find && ref.current) { ref.current.focus(); found?.() } }, [find]) // eslint-disable-line react-hooks/exhaustive-deps
  return ref
}

// The folder shown open in the tree: one linked in a reply, or one the tree asked to show. n below 0 is never a link's.
function useShown(openAt?: OpenAt | null) {
  const [shown, setShown] = useKept("tree-folder", openAt)
  const [asked, setAsked] = useKept("tree-asked", openAt) // a tab that comes back to the front does not go to the linked folder again
  React.useEffect(() => { if (openAt && openAt !== asked) { setAsked(openAt); setShown(openAt) } }, [openAt]) // eslint-disable-line react-hooks/exhaustive-deps
  return [shown, (dir: string) => setShown((s) => ({ dir, n: Math.min(s?.n ?? 0, 0) - 1 }))] as const
}

export function LiveFiles({ at, host, send, last, onClose, className, openAt, find, found, ask, onOpen }: {
  at: { root: string; label: string }; host?: string; send?: (folder: string) => Promise<boolean | null>; last?: string; onClose: () => void; className?: string; openAt?: OpenAt | null; find?: boolean; found?: () => void; ask?: Ask
  /** The side panel, offered each file before a window opens; true once it has it. */
  onOpen?: (name: string) => boolean
}) {
  const inTab = useInTab()
  const findRef = useFind(find, found)
  const mission = (window as unknown as { p9?: { mission?: Mission } }).p9?.mission
  const files = React.useMemo(() => mission && desktopFiles(mission, host), [mission, host])
  const [scope, setScope] = useKept<Scope>("tree-scope", () => openAt ? "workspace" : readScope())
  const [shown, show] = useShown(openAt)
  const [query, setQuery] = useKept("tree-query", "")
  const [did, setDid] = useKept<typeof shown>("tree-shown", null)
  const back = React.useRef(did) // the folder already shown when a tab comes back: the tree keeps it as it was left, closed too
  React.useEffect(() => { if (shown && shown !== did) { setDid(shown); setScope("workspace"); setQuery("") } }, [shown]) // a search would hide the folder's files
  const [openName, setOpenName] = useKept<string | null>("tree-file", null)
  const [sending, setSending] = React.useState(false), [reads, setReads] = React.useState(0)
  const root = scope === "workspace" ? "" : at.root, label = scope === "workspace" ? "Workspace" : at.label
  // A project's own files are not a folder on disk to send (the old screen's #xferBtn, the same).
  const sendButton = send && files && !PROJECT.test(root) && (
    <Button data-slot="files-send" variant="ghost" size="xs" disabled={sending} className="text-muted-foreground hover:text-foreground"
      title={"Copy " + (root || "the workspace") + " to the same folder on " + (last || "your remote (Settings > Remote Connect)") + " over P9's own tunnel: no Syncthing. It asks before writing over anything."}
      onClick={() => {
        setSending(true)
        // After a send the tree reads again: files may have come from the remote, or gone with a delete.
        void send(root).then((ran) => {
          if (ran === null) say({ kind: "files", txt: keyText("Send files did not load. Reload P9 (Ctrl R) to finish loading it."), level: "warn" }, true)
          if (ran) setReads((n) => n + 1)
        }).finally(() => setSending(false))
      }}>Send files</Button>
  )
  const open = (name: string) => { if (!onOpen?.(name)) setOpenName(name) }
  const body = (
    <div className={cn("flex flex-col gap-2 px-3 pt-1 pb-3", inTab && "min-h-0 flex-1 pt-3")}>
      <div className="flex items-center justify-between gap-2">
        <ToggleGroup aria-label="Which files" size="sm" variant="outline" value={[scope]}
          onValueChange={(v: string[]) => { const s = (v[0] as Scope) ?? scope; localStorage.setItem(SCOPE_KEY, s); setScope(s) }}>
          <ToggleGroupItem value="project" className="text-xs">Current project</ToggleGroupItem>
          <ToggleGroupItem value="workspace" className="text-xs">Workspace</ToggleGroupItem>
        </ToggleGroup>
        {inTab && sendButton}
      </div>
      <Input value={query} onChange={(e) => setQuery(e.target.value)} ref={findRef} placeholder="Search files..." aria-label="Search files" className="h-7 rounded-lg border-border bg-card px-2 text-xs" />
      <p data-slot="files-where" className="truncate font-mono text-xs text-muted-foreground" title={label}>{label}</p>
      <div data-keep-scroll className={cn("next-scroll next-fade-b flex flex-col overflow-y-auto pb-5", inTab ? "min-h-0 flex-1" : "max-h-64")}>
        {files ? <FileTree key={root + "\0" + (shown?.n ?? "")} reread={reads} files={files} root={root} query={query} current={openName} onOpen={open} opened={scope === "workspace" && shown !== back.current ? shown?.dir : undefined} show={show} />
          : <p className="text-xs text-muted-foreground">Files open in the P9 desktop app.</p>}
      </div>
    </div>
  )
  const editor = files && <FileEditor files={files} name={openName} onClose={() => setOpenName(null)} ask={ask} />
  // In a tab every file opens as a tab of its own.
  if (inTab) return <div data-slot="files-panel" className="flex h-full min-h-0 flex-col">{body}</div>
  return <Panel data-slot="files-panel" title="Files" actions={sendButton} onClose={onClose} className={className}>{body}{editor}</Panel>
}

// The phone's Files: this origin's /files routes, behind the phone's cookie and CSRF token (phoneRequest; the daemon checks
// every one, as for the old phone page). place: the outside folder the daemon checked (POST /files/root), else the workspace.
// onLost: the daemon no longer has the outside folder (it restarted, or this phone was locked), so the view goes back to the workspace.
type Net = Parameters<typeof phoneRequest>[3]
const LOST = /^dev-root-(unset|changed)$/

// wrote: called after each save, new file or folder, rename and delete that went through.
export function phoneFiles(place: string | null, onLost: () => void, net?: Net, wrote: () => void = () => {}, chat?: string, agent?: string): Files {
  const q = (p: string) => new URLSearchParams(place ? { path: p, root: place } : linked(p, chat))
  const get = async (route: string, p: string) => { const r = await phoneRequest("GET", route + "?" + q(p), undefined, net); if (place && LOST.test(r.body?.error ?? "")) onLost(); return r }
  const change = async (method: string, route: string, body: Record<string, unknown>) => {
    const r = await phoneRequest(method, route, { ...body, ...(place && { root: place }) }, net)
    if (place && LOST.test(r.body?.error ?? "")) onLost()
    // Refused in front of the route (the session or its CSRF token ended): the route itself answers a locked name with a 400.
    if (r.status === 401 || (r.status === 403 && r.body?.error === "request-refused")) return { error: "this phone's sign-in ended; reload the page to sign in again" }
    if (r.status < 300) wrote()
    return done(r)
  }
  return {
    place: place ?? "",
    list: async (dir) => { const r = await get("/files/list", dir); return r.status === 200 ? { entries: [...(r.body?.entries as Entry[])].sort((a, b) => Number(b.dir) - Number(a.dir)) } : { error: ["sign-in-file", "network-path"].includes(why(r)) ? explorerWords(why(r)) : why(r) } },
    read: async (name) => textOf(await get("/files", name)),
    image: async (name) => imageOf(await get("/files/image", name)),
    save: async (path, hash, content) => {
      // A save with no answer (lost, outcome-unknown, or a 5xx not the daemon's) keeps its ID: saving the same again is the
      // same operation, so the daemon replays one that did land instead of calling it a changed file (the old phone page's rule).
      // A failed save is the daemon's own answer, so the next Save is a new try; one that did land comes back as the same text (clash).
      const body = { ...linked(path, chat), hash, content, ...(place && { root: place }) }, key = JSON.stringify(body)
      const op = unsureSaves.get(key) ?? crypto.randomUUID()
      const r = await phoneRequest("PUT", "/files", body, { ...net, op })
      if (r.body?.unsure || r.body?.error === "outcome-unknown" || (r.status >= 500 && typeof r.body?.error !== "string" && r.body?.kind !== "failed")) unsureSaves.set(key, op)
      else unsureSaves.delete(key)
      // A 409 is a changed file only with its kind; the daemon's lost outside folder is a 409 too.
      if (r.status === 409 && r.body?.kind === "conflict") return clash(r, content)
      // Not onLost: the editor stays open with the text, and opening the folder again brings it back under the same place.
      if (place && LOST.test(r.body?.error ?? "")) return { error: "the outside folder closed (P9 restarted, or this phone was locked); open it again with Change folder, then save" }
      if (r.status !== 200) return unsaved(r, undefined, agent)
      wrote()
      return saved(r)
    },
    edit: {
      make: (path, folder) => change("POST", "/files", folder ? { path, folder } : { path, content: "" }),
      move: (path, to) => change("PATCH", "/files", { path, to }),
      remove: (path, hash, permanent) => change("POST", "/files/remove", { path, hash, ...(permanent && { permanent }) }),
      ...(place && { folder: { move: (path: string, to: string) => change("PATCH", "/files", { path, to, folder: true }), remove: (path: string, permanent?: boolean) => change("POST", "/files/remove", { path, folder: true, ...(permanent && { permanent }) }) } }),
    },
    run: {
      phone: true,
      start: async (path, hash) => ran(await phoneRequest("POST", "/files/run", { path, hash, ...(place && { root: place }) }, net)),
      live: async (file) => liveIn(await phoneRequest("GET", "/terminals", undefined, net), file),
      stop: async (id) => stopped(await phoneRequest("POST", "/terminals/" + encodeURIComponent(id) + "/stop", {}, net)),
    },
    // In the workspace only, where the scratch folder is.
    ...(!place && { scratch: scratchFiles(async (body) => {
      const r = await phoneRequest(body.type ? "POST" : body.folder === undefined ? "GET" : "PUT", "/files/scratch", body.type || body.folder !== undefined ? body : undefined, net)
      if (r.status === 201) wrote()
      return r
    }) }),
  }
}

// The IDs of saves still unsure, by what they carry (phoneFiles save). ponytail: kept until answered or the page goes.
const unsureSaves = new Map<string, string>()
const RemoteFolders = lazy(() => import("./remote-folders"))

// The outside folder open last and the last few, kept on this phone only: P9 forgets which is open when it restarts or the phone locks.
const PLACES = "p9-files-folders"
const places = (): { last: string | null; recent: string[] } => { try { const p = JSON.parse(localStorage.getItem(PLACES) ?? "null"); return { last: typeof p?.last === "string" ? p.last : null, recent: Array.isArray(p?.recent) ? p.recent.filter((x: unknown) => typeof x === "string") : [] } } catch { return { last: null, recent: [] } } }
const keepPlaces = (p: { last: string | null; recent: string[] }) => { try { localStorage.setItem(PLACES, JSON.stringify(p)) } catch { /* storage off */ } }
let linkSeen: OpenAt | null = null // a folder link opens once, not again each time Files comes back
const folderWhy = (code: unknown) => FOLDER_REFUSED[code as string] ?? "Try picking the folder again."
// The old phone page's words for a refused folder.
const FOLDER_REFUSED: Record<string, string> = { "root-not-found": "No folder there.", "not-found": "No folder there.", "private-folder": "P9 keeps that folder private.", "not-readable": "P9 cannot open that: it is a file, or P9 may not read it.", "root-refused": "P9 keeps that folder private. Choose a project folder.", "sign-in-file": "P9 keeps the usual sign-in and key files closed on the phone.", "system-file": "The phone does not open the system's own folders (/proc, /sys, /dev).", "network-path": "The phone opens a network folder only in the workspace, your home folder, the chat's folders or a mapped drive whose computer can be found.", "inside-workspace": "That folder is in the workspace: open it from the list.", "request-refused": "Type the full path, starting with /." }

// The phone's Files tab: the workspace (or the outside folder it was changed to), search, the tree, and the editor. The
// daemon keeps the phone's folder until it restarts, so it is read first; then the drafts kept through a sign-in come back,
// and the file that was open opens again if it is in this folder.
export function PhoneFiles({ net, openAt, find, found, ask, changes }: { net?: Net; openAt?: OpenAt | null; find?: boolean; found?: () => void; ask?: Ask; changes?: ChangesOf }) {
  const [reviewing, setReviewing] = React.useState<string | null>(null)
  const changed = changes?.st ? new Set(changes.st.files.map((f) => f.path)).size + (changes.st.more ?? 0) : 0
  // The button's count is read again when this page opens and after each write made here: no turn ends to do it.
  const recount = React.useRef(changes?.refresh)
  recount.current = changes?.refresh
  React.useEffect(() => { recount.current?.() }, [changes?.chatId])
  const findRef = useFind(find, found)
  const [place, setPlace] = React.useState<string | null | undefined>(undefined)
  const [shown, show] = useShown(openAt?.outside ? null : openAt)
  const [query, setQuery] = React.useState("")
  React.useEffect(() => { if (shown) setQuery("") }, [shown]) // a search would hide the folder's files
  const [openName, setOpenName] = useBack<string | null>("files-open", null)
  const [far, setFar] = React.useState<{ name: string; chat: string; home: Home } | null>(null) // a chat's linked file, open when the sign-in ended
  const [pick, setPick] = React.useState<FolderPick | null>(null)
  const root = (body: Record<string, unknown>) => phoneRequest("POST", "/files/root", body, net)
  const allow = async (path: string, grant?: string) => { const r = await root({ path, ...(grant ? { grant } : { check: true }) }), b = r.body ?? {}
    return { status: r.status, body: r.status === 200 ? { folder: b.root as string, token: b.grant as string, machine: b.machine as string, wide: b.wide as boolean, wideKind: b.wideKind as string | null } : { why: folderWhy(b.error) } } }
  // The daemon opens a folder said yes to before with no question; null when it was not, or it is not to be opened.
  const again = async (path: string) => { const r = await root({ path }); return r.status === 200 ? r.body.root as string : null }
  // The last one, as Files opens. Its drive may hang: after 5 seconds the page goes on, as each try holds one of the daemon's few file workers. That one and a refused one are named once, then forgotten.
  const reopen = (last: string) => new Promise<string | null>((ok) => {
    let over = false
    const end = (at: string | null, why?: string) => {
      if (over) return
      over = true
      clearTimeout(late)
      if (why) { keepPlaces({ ...places(), last: null }); say({ kind: "files", txt: seen(last) + " did not open: " + why, level: "warn" }, true) }
      ok(at)
    }
    const late = setTimeout(() => end(null, "it took too long."), 5000)
    void root({ path: last }).then((r) => end(r.status === 200 ? r.body.root as string : null, r.status === 200 ? undefined : FOLDER_REFUSED[r.body?.error]))
  })
  React.useEffect(() => {
    void phoneRequest("GET", "/files/root", undefined, net).then(async (r) => {
      if (r.status === 401) return // on the way to /login: leave the kept drafts for after it
      const at = r.status !== 200 || (openAt && !openAt.outside) ? null : typeof r.body?.root === "string" ? r.body.root : places().last ? await reopen(places().last!) : null, had = new Set(docs.keys()), open = takeKept()
      setPlace(at)
      const linkedHere = (key: string) => key[0] === "\0" && FULL.test(key.slice(1))
      if (open?.startsWith((at ?? "") + "\0") && !linkedHere(open)) setOpenName(open.slice((at ?? "").length + 1))
      const left = []
      for (const [key, { from, text, saved }] of docs) if ((key.startsWith("far:") || linkedHere(key)) && !had.has(key) && from && text !== saved) {
        const cut = key.indexOf("\0"), name = key.slice(cut + 1)
        if (key === open) setFar({ name, chat: from.chat, home: { on: key.slice(4, cut), name: from.name } })
        else left.push(name + (key[0] === "\0" ? "" : " on " + (from.name || "another machine")))
      }
      if (left.length) say({ kind: "not saved", txt: "What you typed in " + left.join(", ") + " is kept, not saved. Open it from its chat to go on.", level: "warn" }, true)
    })
  }, [net])
  const lost = React.useCallback(() => { setPlace(null); setOpenName(null); say({ kind: "files", txt: "Outside folder closed: back in the workspace.", level: "warn" }, true) }, [])
  const files = React.useMemo(() => place === undefined ? null : phoneFiles(place, lost, net, () => recount.current?.()), [place, lost, net])
  const opened = (path: string) => { keepPlaces({ last: path, recent: [path, ...places().recent.filter((p) => p !== path)].slice(0, 4) }); setPlace(path); setOpenName(null) }
  const back = async (dir = "") => { await root({ path: null }); keepPlaces({ last: null, recent: places().recent }); setPlace(null); setOpenName(null); if (dir) show(dir) }
  // Shows the picker, or only its yes for one folder (a link's).
  const choose = (exact?: string, on?: string) => setPick({
    tap: true, title: exact ? "Open this folder" + (on ? " on " + on : "") + "?" : "Open a folder", verb: exact ? "Open folder" : "Opens", exact, workspaceRelative: true, authorize: allow,
    browse: { start: "~", recent: places().recent, why: folderWhy },
    ask: (kind, path) => phoneRequest("GET", "/files/" + kind + "?" + new URLSearchParams({ path, for: "files" }), undefined, net),
    done: (f) => { setPick(null); if (f !== undefined) { if (/^(?:\/|\\|[a-z]:)/i.test(f)) opened(f); else void back(f) } },
  })
  React.useEffect(() => {
    if (!openAt?.outside || place === undefined || linkSeen === openAt) return
    linkSeen = openAt
    void again(openAt.dir).then(async (at) => {
      if (at) return opened(at)
      const shows = await allow(openAt.dir)
      if (shows.status !== 200) return say({ kind: "files", txt: openAt.dir + " did not open: " + shows.body.why, level: "warn" }, true)
      choose(shows.body.folder, shows.body.machine)
    })
  }, [openAt, place === undefined]) // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div data-slot="footer-page" data-page="files" className="mt-6 flex flex-col gap-2 rounded-2xl border border-border bg-panel p-4">
      <div className="flex flex-wrap items-center justify-between gap-x-2">
        <div className="text-sm font-medium text-foreground">Files</div>
        <div className="flex shrink-0 gap-1">
          {place && <Button type="button" variant="ghost" size="xs" onClick={() => void back()}>Back to workspace</Button>}
          <Button type="button" variant="ghost" size="xs" disabled={place === undefined} onClick={() => choose()}><FolderOpenIcon />Change folder</Button>
        </div>
      </div>
      <p data-slot="files-where" className={"font-mono text-xs wrap-anywhere text-muted-foreground " + ORDER}>{seen(place || "Workspace")}</p>
      {changes && changed > 0 && (
        <Button type="button" variant="outline" size="sm" data-slot="files-changes" className="justify-start" onClick={() => { changes.refresh(); setReviewing(changes.chatId) }}>
          <FileDiffIcon /><span className="min-w-0 truncate">{changed} changed {changed === 1 ? "file" : "files"} in {changes.title}</span>
        </Button>
      )}
      {changes && reviewing === changes.chatId && <React.Suspense fallback={null}><Changes key={changes.chatId} {...changes} onClose={() => setReviewing(null)} /></React.Suspense>}
      <Input value={query} onChange={(e) => setQuery(e.target.value)} ref={findRef} placeholder="Search files..." aria-label="Search files" className="h-8 rounded-lg border-border bg-card px-2 text-sm" />
      {files ? <FileTree key={(place ?? "") + "\0" + (shown?.n ?? "")} files={files} root="" query={query} current={openName} onOpen={setOpenName} opened={place ? undefined : shown?.dir} show={show} />
        : <p className="text-xs text-muted-foreground">Loading…</p>}
      {files && <FileEditor files={files} name={openName} onClose={() => setOpenName(null)} readMd ask={ask} />}
      {far && <ReplyFile {...far} save phone onClose={() => setFar(null)} ask={ask} />}
      {pick && <React.Suspense fallback={null}><RemoteFolders pick={pick} /></React.Suspense>}
    </div>
  )
}
