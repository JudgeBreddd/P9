// The server folder picker on /next: the old screen's pickRemoteFolder, the same walk and words.
// A path bar (type or paste, Enter goes there), Up, breadcrumbs, the folder list (a click selects, a double click or Enter
// opens), Select and Cancel. In Unrestricted mode it walks the whole server ('folders'); with either switch on, or a server
// P9 older than that route, it walks the workspace ('list') and says why it stops at the workspace's top. The daemon checks
// the folder again where it is used. Opened by Send to remote's pick-folder (next/move.tsx), and by an empty chat's folder
// button and New project's folder picks when the window's own picker says the agent is on the server, or on a phone, which
// has no picker of its own (live-store pickDir, NextApp).
import * as React from "react"
import { ArrowUpIcon, FolderIcon } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from "@/components/ui/dialog"
import { FOLDER_WHY, folderRefused } from "../helpers.mjs"

type Entry = { path: string; name: string }
export type FolderAnswer = { status?: number; body?: { error?: string; workspace?: string; path?: string; parent?: string | null; dirs?: Entry[]; entries?: { name: string; dir?: boolean }[] } } | null
export type FolderAsk = (kind: "folders" | "list", path: string) => Promise<FolderAnswer>
// note: why it opened (Send to remote: the plan's words); verb names the foot ("Lands in"). done: the folder, the workspace
// as "", or undefined for Cancel.
export type FolderAuthorize = (path: string, token?: string) => Promise<{ status?: number; body?: { folder?: string; machine?: string; token?: string; wide?: boolean; bypass?: boolean } } | null>
export type FolderPick = { ask: FolderAsk; authorize?: FolderAuthorize; workspaceRelative?: boolean; title?: string; note?: string; verb?: string; done: (folder: string | undefined) => void }

type View = { at: string; up: string | null; dirs: [string, string][] | null; picked: string | null; bar: string; why: string; drawn: boolean }
const EMPTY: View = { at: "", up: null, dirs: null, picked: null, bar: "", why: "", drawn: false }

export default function RemoteFolders({ pick }: { pick: FolderPick | null }) {
  // whole: null until the first answer, true for the whole server (full paths), false for the workspace walk (paths
  // relative to it, "" its top). shown: the newest walk, so a slow older answer is not drawn over it.
  const w = React.useRef({ whole: null as boolean | null, ws: "", limit: "", shown: 0 })
  const [v, setV] = React.useState<View>(EMPTY)
  const [review, setReview] = React.useState<{ path: string; token: string; machine?: string } | null>(null)
  const [busy, setBusy] = React.useState(false)
  const note = pick?.note ?? ""
  const whole = !!w.current.whole
  const asWorkspace = (path: string) => {
    if (!pick?.workspaceRelative || !w.current.whole || !w.current.ws) return path
    const ws = w.current.ws.replace(/[/\\]+$/, "")
    if (path === w.current.ws) return ""
    return path.startsWith(ws + "/") || path.startsWith(ws + "\\") ? path.slice(ws.length + 1).replaceAll("\\", "/") : path
  }
  const label = (f: string) => w.current.whole ? f : f ? "Workspace/" + f : "Workspace"
  // A relative path typed in whole-server mode is taken from the folder shown.
  const typed = () => { const t = v.bar.trim().replace(/(.)\/+$/, "$1"); return whole && t && !t.startsWith("/") ? (v.at === "/" ? "" : v.at) + "/" + t : t.replace(/^\.\/?/, "") }
  const chosen = () => { const t = typed(), f = v.picked ?? (t && t !== v.at ? t : v.at); return whole && f === w.current.ws ? "" : f } // the workspace stays ""

  const go = async (to: string) => {
    if (!pick) return
    const W = w.current, mine = ++W.shown
    const say = (why: string) => setV((o) => ({ ...o, why }))
    const draw = (at: string, up: string | null, dirs: [string, string][] | null) => setV({ at, up, dirs, picked: null, bar: at, why: note || (W.whole ? "" : W.limit), drawn: true })
    if (W.whole !== false) {
      const r = await pick.ask("folders", to).catch(() => null)
      if (mine !== W.shown) return
      if (r?.status === 200 && r.body) { W.whole = true; W.ws = r.body.workspace ?? ""; return draw(r.body.path ?? to, r.body.parent ?? null, (r.body.dirs ?? []).map((e) => [e.path, e.name])) }
      if (W.whole) return say(folderRefused(r, to)) // stays where it was, and says why
      // The first ask is the workspace itself: 403 means a switch is on; any other refusal, a server P9 without the route.
      W.whole = false; W.limit = r?.body?.error === "unrestricted-only" ? FOLDER_WHY.locked : FOLDER_WHY.old; to = ""
    }
    // A full path cannot be listed in the workspace walk: say why; Select still sends it and the daemon decides.
    if (to.startsWith("/")) return say(W.limit)
    const r = await pick.ask("list", to).catch(() => null)
    if (mine !== W.shown) return
    if (r?.status === 200) return draw(to, to ? to.split("/").slice(0, -1).join("/") : null, (r.body?.entries ?? []).filter((e) => e.dir).map((e) => e.name).sort().map((n) => [(to ? to + "/" : "") + n, n]))
    setV((o) => o.drawn ? o : { ...EMPTY, at: to, bar: to, drawn: true })
    say(r?.status === 404 ? `There is no folder at ${label(to)}.` : folderRefused(r, label(to)))
  }

  // Each opening starts again at the top (the workspace, or the server's answer for it).
  React.useEffect(() => {
    if (!pick) return
    w.current = { whole: null, ws: "", limit: "", shown: w.current.shown + 1 }
    setReview(null)
    setV({ ...EMPTY, why: pick.note ?? "" })
    void go("")
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pick])

  // ponytail: breadcrumbs split on "/", so a Windows server gets one crumb; the bar and Up still work there.
  const parts = v.at.split("/").filter(Boolean)
  const crumbs: [string, string][] = [whole ? ["/", "/"] : ["", "Workspace"], ...parts.map((p, i) => [(whole ? "/" : "") + parts.slice(0, i + 1).join("/"), p] as [string, string])]
  const f = chosen()
  const select = async () => {
    if (!pick || busy) return
    const name = asWorkspace(f)
    if (!pick.authorize || f === "" || !whole || name !== f) return pick.done(name)
    setBusy(true)
    try {
      const preview = review ?? await pick.authorize(f).then((r) => r?.status === 200 && r.body?.token && r.body?.folder
        ? { path: r.body.folder, token: r.body.token, machine: r.body.machine, warn: r.body.wide && !r.body.bypass } : null)
      if (!preview) throw new Error()
      if (!review && "warn" in preview && preview.warn) return setReview(preview)
      const saved = await pick.authorize(preview.path, preview.token)
      if (saved?.status !== 200 || !saved.body?.folder) throw new Error()
      pick.done(saved.body.folder)
    } catch {
      setReview(null)
      setV((old) => ({ ...old, why: "P9 could not allow that folder. Choose it again or pick a workspace folder." }))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog open={!!pick} onOpenChange={(open) => { if (!open) pick?.done(undefined) }}>
      <DialogContent data-slot="remote-folders" showCloseButton={false} className={review ? "sm:max-w-lg border-2! border-destructive" : "sm:max-w-lg"}>
        {review ? <>
          <DialogTitle className="text-destructive">Open this wide folder?</DialogTitle>
          <DialogDescription>{review.path}{review.machine ? " on " + review.machine : ""} lets this chat work throughout the folder. P9’s file views hide protected files. Terminals and editor extensions have their own access.</DialogDescription>
          <DialogFooter>
            <Button type="button" variant="outline" disabled={busy} onClick={() => setReview(null)}>Choose another folder</Button>
            <Button type="button" variant="destructive" disabled={busy} onClick={() => void select()}>Open folder</Button>
          </DialogFooter>
        </> : <>
        <DialogTitle>{pick?.title ?? "Choose a folder on the server"}</DialogTitle>
        <DialogDescription hidden={!v.why}>{v.why}</DialogDescription>
        <div className="flex items-center gap-1">
          <Button type="button" variant="ghost" size="icon-sm" title="Up" aria-label="Up" disabled={v.up === null} onClick={() => { if (v.up !== null) void go(v.up) }}><ArrowUpIcon /></Button>
          <Input aria-label="Folder path" value={v.bar} placeholder={whole ? "" : "Workspace"}
            onChange={(e) => { const bar = e.target.value; setV((o) => ({ ...o, bar, picked: null })) }}
            onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); void go(typed()) } }} />
        </div>
        <nav aria-label="Folder" className="flex flex-wrap items-center gap-0.5 text-xs text-muted-foreground">
          {crumbs.map(([key, name], i) => (
            <React.Fragment key={key || "top"}>
              {(i > 1 || (i > 0 && !whole)) && <span aria-hidden="true">›</span>}
              <Button type="button" variant="ghost" size="xs" data-fcrumb={key} aria-current={i === crumbs.length - 1 ? "location" : undefined} className="max-w-full" onClick={() => void go(key)}><span className="truncate">{name}</span></Button>
            </React.Fragment>
          ))}
        </nav>
        <div role="group" aria-label="Folders" className="grid max-h-72 min-h-24 grid-cols-1 content-start gap-0.5 overflow-y-auto rounded-md border border-border p-1">
          {!v.drawn ? <p className="p-2 text-sm text-muted-foreground">Loading…</p>
            : v.dirs && !v.dirs.length ? <p className="p-2 text-sm text-muted-foreground">No folders here.</p>
            : v.dirs?.map(([key, name]) => (
              <Button key={key} type="button" variant="ghost" size="sm" aria-pressed={v.picked === key} data-fdir={asWorkspace(key)}
                className="justify-start gap-2 font-normal aria-pressed:bg-foreground/10"
                onClick={() => setV((o) => ({ ...o, picked: key }))}
                onDoubleClick={() => void go(key)}
                onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); void go(key) } }}>
                <FolderIcon /><span className="truncate">{name}</span>
              </Button>
            ))}
        </div>
        <DialogFooter className="items-center sm:justify-between">
          <span data-slot="folder-at" className="min-w-0 wrap-anywhere text-sm text-muted-foreground">{v.drawn ? (pick?.verb ?? "Start in") + ": " + (asWorkspace(f) || "Workspace") : ""}</span>
          <div className="flex shrink-0 gap-2">
            <Button type="button" variant="outline" onClick={() => pick?.done(undefined)}>Cancel</Button>
            <Button type="button" disabled={busy} onClick={() => void select()}>Select</Button>
          </div>
        </DialogFooter>
        </>}
      </DialogContent>
    </Dialog>
  )
}
