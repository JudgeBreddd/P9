// /next's live Files panel (the old screen's files-view.mjs tree and mission-view.mjs file modal): the Current project's or
// the workspace's folders, and a file opened in the modal editor (edit, save with the daemon's hash check, the changed-on-disk
// choice) or as an image. FileTree and FileEditor read only through a Files object, so the phone's Files view uses them too.
// Loaded on first open.
import * as React from "react"
import { ChevronDownIcon, ChevronRightIcon, FileTextIcon, FolderIcon } from "lucide-react"

import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Panel, PanelRow } from "@/components/ui/panel"
import { Textarea } from "@/components/ui/textarea"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import { FILE_IMAGE, fileImageError, fileImageSrc, saveWords } from "../helpers.mjs"
import { say } from "./say"

export type Entry = { name: string; dir: boolean }
type Failed = { error: string }
export type Files = {
  list: (dir: string) => Promise<{ entries: Entry[] } | Failed>
  read: (name: string) => Promise<{ content: string; hash: string } | Failed>
  image: (name: string) => Promise<{ src: string } | Failed>
  // error: the reason in words; conflict: the file changed on disk (diskHash undefined: it is gone).
  save: (name: string, hash: string, content: string) => Promise<{ hash: string } | { conflict: { diskContent?: string; diskHash?: string } } | Failed>
}
type Answer = { status: number; body?: Record<string, unknown> & { error?: string } }
type Mission = (action: string, body: Record<string, unknown>) => Promise<Answer>

// A project's own files are named ':project-files/<id>/<path>' and read by its id; they open read-only.
const PROJECT = /^:project-files\/([0-9a-f-]{36})(?:\/(.*))?$/
const why = (r: Answer) => r.body?.error || String(r.status)

// The desktop's Files: the window's mission calls, which main lets through from this page (the daemon's checks decide).
// host: the remote P9's name, for the save words.
export function desktopFiles(mission: Mission, host?: string): Files {
  const ask = (a: string, b: Record<string, unknown>) => mission(a, b).catch((): Answer => ({ status: 503, body: { error: "daemon-unavailable" } }))
  const at = (action: string, name: string) => { const m = PROJECT.exec(name); return m ? ask("project" + action[0].toUpperCase() + action.slice(1), { project: m[1], path: m[2] || "" }) : ask(action, { path: name }) }
  return {
    list: async (dir) => { const r = await at("list", dir); return r.status === 200 ? { entries: [...(r.body?.entries as Entry[])].sort((a, b) => Number(b.dir) - Number(a.dir)) } : { error: why(r) } },
    read: async (name) => { const r = await at("read", name); return r.status === 200 ? { content: r.body?.content as string, hash: r.body?.hash as string } : { error: why(r) } },
    image: async (name) => {
      const r = await at("image", name), src = r.status === 200 && fileImageSrc(r.body)
      return src ? { src } : { error: r.status === 200 ? "not-an-image" : why(r) }
    },
    save: async (path, hash, content) => {
      const r = await ask("save", { path, hash, content })
      return r.status === 200 ? { hash: r.body?.hash as string } : r.status === 409 ? { conflict: { diskContent: r.body?.diskContent as string, diskHash: r.body?.diskHash as string | undefined } } : { error: saveWords(r, host) }
    },
  }
}

const indent = (depth: number, file = false) => ({ paddingLeft: `calc(var(--spacing) * ${2 + depth * 3 + (file ? 4 : 0)})` })
const Note = ({ depth, children }: { depth: number; children: React.ReactNode }) => <p data-slot="file-note" className="py-1 text-xs text-muted-foreground" style={indent(depth)}>{children}</p>

// The tree under root: folders first, each read when opened. query keeps the files whose name has it (folders stay).
export function FileTree({ files, root, query, current, onOpen }: { files: Files; root: string; query: string; current?: string | null; onOpen: (name: string) => void }) {
  const [dirs, setDirs] = React.useState<Record<string, { entries: Entry[] } | Failed | "loading">>({})
  const [open, setOpen] = React.useState<Set<string>>(() => new Set())
  const asked = React.useRef(new Set<string>())
  const want = (dir: string) => {
    if (asked.current.has(dir)) return
    asked.current.add(dir)
    void files.list(dir).then((r) => setDirs((d) => ({ ...d, [dir]: r })))
  }
  React.useEffect(() => { want(root) }, [root]) // eslint-disable-line react-hooks/exhaustive-deps
  const q = query.trim().toLowerCase()
  const level = (dir: string, depth: number): React.ReactNode => {
    const got = dirs[dir]
    if (!got || got === "loading") return <Note depth={depth}>Loading…</Note>
    if ("error" in got) return <Note depth={depth}>Not readable: {got.error}</Note>
    if (!got.entries.length) return <Note depth={depth}>Empty</Note>
    return got.entries.filter((e) => e.dir || !q || e.name.toLowerCase().includes(q)).map((e) => {
      const p = dir ? dir + "/" + e.name : e.name
      if (!e.dir) return (
        <PanelRow key={p} data-file={p} chosen={p === current} aria-current={p === current || undefined} onClick={() => onOpen(p)} style={indent(depth, true)} className="gap-2 py-1 text-xs">
          <FileTextIcon className="size-3.5 shrink-0 text-muted-foreground" /><span className="truncate">{e.name}</span>
        </PanelRow>
      )
      const on = open.has(p)
      return (
        <div key={p} className="flex flex-col">
          <PanelRow data-dir={p} aria-expanded={on} style={indent(depth)} className="gap-1.5 py-1 text-xs"
            onClick={() => { if (!on) want(p); setOpen((s) => { const n = new Set(s); on ? n.delete(p) : n.add(p); return n }) }}>
            {on ? <ChevronDownIcon className="size-3.5 shrink-0 text-muted-foreground" /> : <ChevronRightIcon className="size-3.5 shrink-0 text-muted-foreground" />}
            <FolderIcon className="size-3.5 shrink-0 text-ring/80" /><span className="truncate">{e.name}</span>
          </PanelRow>
          {on && level(p, depth + 1)}
        </div>
      )
    })
  }
  return <div data-slot="file-tree" className="flex flex-col">{level(root, 0)}</div>
}

// A file's text while it is open or has a draft: kept across closing the editor, as the old screen's docs.
type Doc = { text: string; saved: string; hash: string }
const docs = new Map<string, Doc>()
const saving = new Set<string>()

// The modal editor for name: text with line numbers, Ctrl S to save, Discard, and the changed-on-disk bar; an image is shown
// read-only, and so is a project's own file.
export function FileEditor({ files, name, onClose }: { files: Files; name: string | null; onClose: () => void }) {
  const [, redraw] = React.useReducer((n: number) => n + 1, 0)
  const [error, setError] = React.useState<string | null>(null)
  const [image, setImage] = React.useState<{ src: string } | Failed | null>(null)
  // Kept with its file's name: a save's answer that lands after another file opened is not shown on that one.
  const [answer, setConflict] = React.useState<{ name: string; diskContent?: string; diskHash?: string } | null>(null)
  const [reads, setReads] = React.useState(0)
  const [copied, setCopied] = React.useState("")
  const gutter = React.useRef<HTMLPreElement>(null)
  const project = name ? PROJECT.exec(name) : null
  const shownName = project ? project[2] ?? "" : name ?? ""
  const isImage = !!name && FILE_IMAGE.test(name)
  React.useEffect(() => {
    setError(null); setImage(null); setConflict(null); setCopied("")
    if (!name) return
    let live = true
    if (isImage) void files.image(name).then((r) => live && setImage(r))
    // Read again on every open, so a file changed elsewhere shows as it is now; only a draft is kept.
    else {
      const old = docs.get(name)
      if (old && old.text === old.saved) { docs.delete(name); redraw() }
      void files.read(name).then((r) => {
        if (!live) return
        if ("error" in r) setError(r.error)
        else if (!docs.has(name)) docs.set(name, { text: r.content, saved: r.content, hash: r.hash })
        redraw()
      })
    }
    return () => { live = false }
  }, [files, name, isImage, reads])
  const d = name ? docs.get(name) : undefined
  const conflict = answer?.name === name ? answer : null
  const dirty = !!d && d.text !== d.saved
  const busy = !!name && saving.has(name)
  const save = async (over?: string) => {
    if (!name || !d || saving.has(name) || (!over && d.text === d.saved)) return
    saving.add(name); redraw()
    const text = d.text, r = await files.save(name, over ?? d.hash, text), clear = () => setConflict((c) => c?.name === name ? null : c)
    saving.delete(name)
    if ("hash" in r) { d.saved = text; d.hash = r.hash; clear(); say({ kind: "saved", txt: "Saved " + name, level: "ok" }, true) }
    else if ("conflict" in r) { setConflict({ name, ...r.conflict }); say({ kind: "not saved", txt: name + " changed on disk since you opened it. Your text is still here.", level: "warn" }, true) }
    else say({ kind: "not saved", txt: "Could not save " + name + ": " + r.error + ". Your text is still here.", level: "bad" }, true)
    redraw()
  }
  const lines = d ? d.text.split("\n").length : 0
  return (
    <Dialog open={!!name} onOpenChange={(o) => { if (!o) onClose() }}>
      <DialogContent data-slot="file-editor" className="max-sm:z-[60] flex h-[min(85vh,48rem)] flex-col gap-3 max-sm:top-4 max-sm:h-[70dvh] max-sm:translate-y-0 sm:max-w-4xl">
        <DialogTitle className="truncate pr-8 font-mono text-sm">{shownName}</DialogTitle>
        <DialogDescription className="sr-only">{project || isImage ? "Read-only" : "Edit, then Ctrl S to save."}</DialogDescription>
        {conflict && (
          <div data-slot="file-conflict" className="flex flex-col gap-2 rounded-lg border border-border bg-muted/50 p-3 text-xs">
            {conflict.diskHash !== undefined ? (
              <>
                <p>Changed on disk since you opened it. Your text is still here.</p>
                <div className="flex gap-2">
                  <Button variant="outline" size="sm" onClick={() => { if (d) Object.assign(d, { text: conflict.diskContent ?? "", saved: conflict.diskContent ?? "", hash: conflict.diskHash }); setConflict(null) }}>Load disk version</Button>
                  <Button size="sm" onClick={() => void save(conflict.diskHash)}>Save mine over it</Button>
                </div>
              </>
            ) : (
              <>
                <p>This file is no longer on disk (moved, renamed or deleted elsewhere). Your text is still here: copy it before you close.</p>
                <div className="flex gap-2">
                  <Button size="sm" onClick={() => void navigator.clipboard.writeText(d?.text ?? "").then(() => setCopied("Copied"), () => setCopied("Copy failed"))}>{copied || "Copy my text"}</Button>
                </div>
              </>
            )}
          </div>
        )}
        <div className="flex min-h-0 flex-1 overflow-hidden rounded-lg border border-border bg-background">
          {isImage ? (
            !image ? <p className="m-auto text-xs text-muted-foreground">Loading…</p>
              : "error" in image ? <p className="m-auto max-w-sm px-3 text-center text-xs text-muted-foreground">{(fileImageError as Record<string, string>)[image.error] ?? "Not readable: " + image.error}</p>
              : <img src={image.src} alt={shownName} className="m-auto max-h-full max-w-full object-contain" />
          ) : !d ? (
            <p className="m-auto text-xs text-muted-foreground">{error ? "Not readable: " + error : "Loading…"}</p>
          ) : (
            <>
              <pre ref={gutter} aria-hidden className="m-0 overflow-hidden border-r border-border bg-muted/30 px-2 py-2 text-right font-mono text-xs leading-5 text-muted-foreground select-none">
                {Array.from({ length: lines }, (_, i) => i + 1).join("\n")}
              </pre>
              <Textarea
                data-slot="file-text"
                aria-label={shownName}
                value={d.text}
                readOnly={!!project}
                spellCheck={false}
                wrap="off"
                onChange={(e) => { d.text = e.target.value; redraw() }}
                onScroll={(e) => { if (gutter.current) gutter.current.scrollTop = e.currentTarget.scrollTop }}
                onKeyDown={(e) => { if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") { e.preventDefault(); void save() } }}
                className="field-sizing-fixed min-h-0 min-w-0 flex-1 resize-none overflow-auto rounded-none border-0 bg-transparent px-2 py-2 font-mono text-xs leading-5 text-foreground focus-visible:ring-0 md:text-xs dark:bg-transparent"
              />
            </>
          )}
        </div>
        <div data-slot="file-foot" className="flex items-center gap-2 text-xs text-muted-foreground">
          <span className="min-w-0 truncate font-mono">{shownName}</span>
          <span className="flex-1" />
          {project || isImage ? <span>Read-only</span> : d && (
            <>
              <span>Ctrl S</span>
              {dirty && <Button variant="outline" size="sm" disabled={busy} onClick={() => { if (name) docs.delete(name); setConflict(null); setReads((n) => n + 1) }}>Discard</Button>}
              {dirty ? <><span className="rounded-md bg-muted px-1.5 py-0.5 text-foreground">draft</span><Button size="sm" disabled={busy} onClick={() => void save()}>Save</Button></> : <span>saved</span>}
            </>
          )}
        </div>
      </DialogContent>
    </Dialog>
  )
}

type Scope = "project" | "workspace"
const SCOPE_KEY = "eh-file-scope"
const readScope = (): Scope => localStorage.getItem(SCOPE_KEY) === "workspace" ? "workspace" : "project"

// The desktop panel: the scope switch, the search and the tree, and the editor for the file opened from it.
export function LiveFiles({ at, host, onClose, className }: { at: { root: string; label: string }; host?: string; onClose: () => void; className?: string }) {
  const mission = (window as unknown as { p9?: { mission?: Mission } }).p9?.mission
  const files = React.useMemo(() => mission && desktopFiles(mission, host), [mission, host])
  const [scope, setScope] = React.useState<Scope>(readScope)
  const [query, setQuery] = React.useState("")
  const [openName, setOpenName] = React.useState<string | null>(null)
  const root = scope === "workspace" ? "" : at.root, label = scope === "workspace" ? "Workspace" : at.label
  return (
    <Panel data-slot="files-panel" title="Files" onClose={onClose} className={className}>
      <div className="flex flex-col gap-2 px-3 pt-1 pb-3">
        <ToggleGroup aria-label="Which files" size="sm" variant="outline" value={[scope]}
          onValueChange={(v: string[]) => { const s = (v[0] as Scope) ?? scope; localStorage.setItem(SCOPE_KEY, s); setScope(s) }}>
          <ToggleGroupItem value="project" className="text-xs">Current project</ToggleGroupItem>
          <ToggleGroupItem value="workspace" className="text-xs">Workspace</ToggleGroupItem>
        </ToggleGroup>
        <Input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search files..." aria-label="Search files" className="h-7 rounded-lg border-border bg-card px-2 text-xs" />
        <p data-slot="files-where" className="truncate font-mono text-xs text-muted-foreground" title={label}>{label}</p>
        <div className="next-scroll next-fade-b flex max-h-64 flex-col overflow-y-auto pb-5">
          {files ? <FileTree key={root} files={files} root={root} query={query} current={openName} onOpen={setOpenName} />
            : <p className="text-xs text-muted-foreground">Files open in the P9 desktop app.</p>}
        </div>
      </div>
      {files && <FileEditor files={files} name={openName} onClose={() => setOpenName(null)} />}
    </Panel>
  )
}
