// The server's folder walk lists directories. An older daemon can fall back to the workspace list.
// When the picker changes a chat root, the daemon previews and confirms the selected folder before use.
import * as React from "react"
import { ArrowUpIcon, FolderIcon } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from "@/components/ui/dialog"
import { wideFolderWarning } from "../../../desktop/dev-folder.mjs"
import { cn } from "@/lib/utils"
import { FOLDER_WHY, folderRefused } from "../helpers-later.mjs"
import { ORDER } from "./macro-form"
import { seen } from "../schedule-rules.mjs"

type Entry = { path: string; name: string; closed?: string }
export type FolderAnswer = { status?: number; body?: { error?: string; workspace?: string; path?: string; parent?: string | null; dirs?: Entry[]; entries?: { name: string; dir?: boolean }[]; home?: string; drives?: string[]; nearest?: string | null } } | null
export type FolderAsk = (kind: "folders" | "list", path: string) => Promise<FolderAnswer>
// note: why it opened (Send to remote: the plan's words); verb names the foot ("Lands in"). done: the folder, the workspace
// as "", or undefined for Cancel.
export type FolderAuthorize = (path: string, token?: string) => Promise<{ status?: number; body?: { folder?: string; machine?: string; token?: string; wide?: boolean; wideKind?: string | null; bypass?: boolean; why?: string } } | null>
// tap: a phone, where one tap steps into a folder. browse: Files' Change folder, which starts at start and offers shortcuts and the
// last folders opened (recent); why names a refusal.
export type FolderPick = { tap?: boolean; browse?: { start: string; recent: string[]; why: (code: string) => string }; ask: FolderAsk; authorize?: FolderAuthorize; exact?: string; workspaceRelative?: boolean; title?: string; note?: string; verb?: string; done: (folder: string | undefined) => void }

// of: the path the list was asked for, before links on it were followed. no: a path P9 refused, which the button does not send again.
type View = { at: string; of?: string; no?: string; up: string | null; dirs: [string, string, string?][] | null; hint?: boolean; near?: string | null; home?: string; drives?: string[]; picked: string | null; bar: string; why: string; drawn: boolean }
const EMPTY: View = { at: "", up: null, dirs: null, picked: null, bar: "", why: "", drawn: false }
const windowsPath = /^(?:[a-z]:[/\\]|\\\\)/i
const lastPart = (path: string) => path.split(/[/\\]/).pop() ?? ""
const bare = (path: string) => path.replace(/(.)[/\\]+$/, "$1")
// To tell whether two paths are one: on Windows either slash and any case name the same folder.
const plain = (path: string) => bare(windowsPath.test(path) ? path.replaceAll("/", "\\").toLowerCase() : path)
// The folder a typed full path is in so far ("" for a name alone), and the start of the next name.
const split = (bar: string): [string, string] => bar === "~" ? ["~/", ""] : [/^(?:[/\\]|~[/\\]|[a-z]:[/\\])/i.test(bar) ? bar.slice(0, bar.length - lastPart(bar).length) : "", lastPart(bar)]
const CLOSED: Record<string, string> = { "private-folder": "P9's own", "sign-in-file": "sign-ins and keys", "system-file": "system" }


export default function RemoteFolders({ pick }: { pick: FolderPick | null }) {
  // whole: null until the first answer, true for the whole server (full paths), false for the workspace walk (paths
  // relative to it, "" its top). shown: the newest walk, so a slow older answer is not drawn over it.
  const w = React.useRef({ whole: null as boolean | null, ws: "", limit: "", home: "~", shown: 0, edits: 0 })
  const [v, setV] = React.useState<View>(EMPTY)
  const [review, setReview] = React.useState<{ path: string; token: string; machine?: string; wideKind?: string | null } | null>(null)
  const [busy, setBusy] = React.useState(false)
  const note = pick?.note ?? ""
  const whole = !!w.current.whole
  const asWorkspace = (path: string) => {
    if (!pick?.workspaceRelative || !w.current.whole || !w.current.ws) return path
    const windows = windowsPath.test(w.current.ws)
    const slash = (name: string) => windows ? name.replaceAll("\\", "/") : name
    const at = slash(path), ws = slash(w.current.ws).replace(/\/$/, "")
    if (at === ws || at === ws + "/") return ""
    return at.startsWith(ws + "/") ? at.slice(ws.length + 1) : path
  }
  const label = (f: string) => w.current.whole ? f : f ? "Workspace/" + f : "Workspace"
  const typed = () => {
    const t = v.bar.trim()
    if (!whole || !t || /^(?:\/|~(?:[/\\]|$))/.test(t) || windowsPath.test(t)) return whole ? t : t.replace(/^\.\/?/, "")
    return v.at.replace(/[/\\]+$/, "") + "/" + t
  }
  const chosen = () => { const t = typed(), f = v.picked ?? (t && t !== v.at ? t : v.at); return whole && f === w.current.ws ? "" : f } // the workspace stays ""

  // quiet: the folder of a path still being typed; the box and any refusal are left alone. Answers the folder it shows.
  const wait = React.useRef(0), list = React.useRef<HTMLDivElement>(null) // list: takes the focus on a phone, so its keyboard stays down
  const go = async (to: string, quiet = false): Promise<string | undefined> => {
    window.clearTimeout(wait.current)
    if (!pick) return
    const W = w.current, mine = ++W.shown, edits = W.edits
    const say = (why: string, near?: string | null, no?: string) => { if (!quiet) setV((o) => ({ ...o, why, near, no, hint: false })) }
    const draw = (at: string, up: string | null, dirs: View["dirs"], more?: Partial<View>) => setV((o) => { const kept = quiet || W.edits !== edits; return { at, of: bare(to), up, dirs, picked: null, bar: kept ? o.bar : at, hint: kept && !!pick.browse, why: note || (W.whole ? "" : W.limit), drawn: true, ...more } })
    if (W.whole !== false) {
      const r = await pick.ask("folders", to).catch(() => null)
      if (mine !== W.shown) return
      if (r?.status === 200 && r.body) { W.whole = true; W.ws = r.body.workspace ?? ""; W.home = r.body.home ?? W.home; draw(r.body.path ?? to, r.body.parent ?? null, (r.body.dirs ?? []).map((e) => [e.path, e.name, e.closed]), { home: r.body.home, drives: r.body.drives }); return r.body.path ?? to }
      if (W.whole || pick.browse) return void say(pick.browse ? pick.browse.why(r?.body?.error ?? "") : folderRefused(r, to), r?.body?.nearest ?? (W.whole ? undefined : to), pick.browse && (r?.status ?? 500) < 500 ? to : undefined) // stays where it was, and says why
      // The first ask is the workspace itself: 403 means a switch is on; any other refusal, a server P9 without the route.
      W.whole = false; W.limit = r?.body?.error === "unrestricted-only" ? FOLDER_WHY.locked : FOLDER_WHY.old; to = ""
    }
    // A full path cannot be listed in the workspace walk: say why; Select still sends it and the daemon decides.
    if (to.startsWith("/") || windowsPath.test(to)) return void say(W.limit)
    const r = await pick.ask("list", to).catch(() => null)
    if (mine !== W.shown) return
    if (r?.status === 200) return void draw(to, to ? to.split("/").slice(0, -1).join("/") : null, (r.body?.entries ?? []).filter((e) => e.dir).map((e) => e.name).sort().map((n) => [(to ? to + "/" : "") + n, n]))
    setV((o) => o.drawn ? o : { ...EMPTY, at: to, bar: to, drawn: true })
    say(r?.status === 404 ? `There is no folder at ${label(to)}.` : folderRefused(r, label(to)))
  }

  // Each opening starts again at the top (the workspace, or the server's answer for it).
  React.useEffect(() => {
    if (!pick) return
    w.current = { whole: null, ws: "", limit: "", home: "~", shown: w.current.shown + 1, edits: 0 }
    setReview(null)
    setV({ ...EMPTY, why: pick.note ?? "" })
    if (!pick.exact) void go(pick.browse?.start ?? "")
    return () => window.clearTimeout(wait.current)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pick])

  // ponytail: breadcrumbs split on "/", so a Windows server gets one crumb; the bar and Up still work there.
  const parts = v.at.split("/").filter(Boolean)
  const crumbs: [string, string][] = windowsPath.test(v.at) ? [[v.at, v.at]] : [whole ? ["/", "/"] : ["", "Workspace"], ...parts.map((p, i) => [(whole ? "/" : "") + parts.slice(0, i + 1).join("/"), p] as [string, string])]
  const f = chosen(), off = !!pick?.browse && (v.drawn ? !!f && v.no === f : !v.bar.trim()) // nothing chosen yet, or refused as it stands
  const select = async () => {
    if (!pick || busy) return
    // A typed path is looked at first: ~ is the server's to read, and one that is not there says so.
    const path = pick.exact ?? (pick.browse && f && f !== v.at ? await go(f) : f)
    if (path === undefined) return
    // A link on the typed path leads elsewhere: the real folder is shown first, and the next tap is its yes.
    if (pick.browse && f && plain(path) !== plain(f.replace(/^~(?=[/\\]|$)/, () => w.current.home))) return setV((o) => ({ ...o, why: "That path leads to the folder below." }))
    const name = pick.exact ?? asWorkspace(path)
    if (!pick.authorize || (!pick.exact && (path === "" || !w.current.whole || name !== path))) return pick.done(name)
    setBusy(true)
    try {
      const preview = review ? { ...review, warn: false } : await pick.authorize(path).then((r) => {
        if (r?.status !== 200 || !r.body?.token || !r.body.folder) throw new Error(r?.body?.why)
        return { path: r.body.folder, token: r.body.token, machine: r.body.machine, wideKind: r.body.wideKind, warn: r.body.wide && !r.body.bypass }
      })
      if (preview.warn) return setReview(preview)
      const saved = await pick.authorize(preview.path, preview.token)
      if (saved?.status !== 200 || !saved.body?.folder) throw new Error(saved?.body?.why)
      pick.done(saved.body.folder)
    } catch (error) {
      setReview(null)
      setV((old) => ({ ...old, why: (error as Error).message || (pick.exact ? "P9 could not confirm this folder. Check that it is available and try again." : "P9 could not allow that folder. Choose it again or pick a workspace folder.") }))
    } finally {
      setBusy(false)
    }
  }

  // While a path is typed, the folders that go on from it.
  const [over, next] = split(v.bar), part = v.hint ? next.toLowerCase() : "", dirs = v.dirs?.filter(([, name]) => name.toLowerCase().startsWith(part))
  // Its folder is not the one listed: not there, or its list is still on the way.
  const elsewhere = !!pick?.browse && v.bar !== v.at && !!over && ![bare(v.at), v.of].includes(bare(over))
  const type = (bar: string) => {
    w.current.edits++ // a list still on its way does not write over it
    setV((o) => ({ ...o, bar, picked: null, hint: !!pick?.browse && bar !== o.at }))
    window.clearTimeout(wait.current)
    const over = split(bar)[0]
    if (pick?.browse && over && bare(over) !== v.at) wait.current = window.setTimeout(() => void go(over, true), 200)
    else if (pick?.browse && over) w.current.shown++ // back at the folder listed: a list still on its way is not drawn
  }
  // A folder's name, with the folders above it where another shortcut ends the same.
  const quick = pick?.browse ? [...new Set([...(v.drives ?? []), ...pick.browse.recent])] : []
  const short = (at: string) => { const cut = (p: string, n: number) => p.split(/[/\\]/).filter(Boolean).slice(-n).join("/"); let n = 1; while (n < 20 && quick.some((o) => o !== at && cut(o, n) === cut(at, n))) n++; return cut(at, n) || at }
  const shortcuts = !pick?.browse || !v.drawn ? [] : ([[v.home, "Home"], [w.current.ws, "Workspace"], ...quick.map((at) => [at, short(at)])] as [string | undefined, string][])
    .filter(([at], i, all) => at && all.findIndex(([other]) => other === at) === i) as [string, string][]
  const warning = review && wideFolderWarning(review.path, review.machine, review.wideKind, !pick?.browse)
  return (
    <Dialog open={!!pick} onOpenChange={(open) => { if (!open) pick?.done(undefined) }}>
      <DialogContent data-slot="remote-folders" showCloseButton={false} initialFocus={pick?.tap ? list : undefined}
        className={cn("sm:max-w-lg", review && "border-2! border-destructive", pick?.tap && "top-[calc(var(--vvtop,0px)+var(--vvh,100dvh)/2)] max-h-[calc(var(--vvh,100dvh)-1rem)] overflow-y-auto")}>
        {warning ? <>
          <DialogTitle className="wrap-anywhere leading-normal text-destructive">{warning.title}</DialogTitle>
          <DialogDescription className="whitespace-pre-line">{[warning.body, warning.volume, warning.risk, pick?.exact && note].filter(Boolean).join("\n\n")}</DialogDescription>
          <DialogFooter>
            <Button type="button" variant="outline" autoFocus onClick={() => pick?.done(undefined)}>Cancel</Button>
            {!pick?.exact && <Button type="button" variant="outline" disabled={busy} onClick={() => setReview(null)}>Choose a folder instead</Button>}
            <Button type="button" variant="destructive" disabled={busy} className="h-auto min-h-8 whitespace-normal wrap-anywhere" onClick={() => void select()}>{warning.open}</Button>
          </DialogFooter>
        </> : pick?.exact ? <>
          <DialogTitle>{pick.title}</DialogTitle>
          <DialogDescription className={"wrap-anywhere " + ORDER}>{seen(pick.exact)}</DialogDescription>
          {v.why && <p role="status" className="text-sm text-muted-foreground">{v.why}</p>}
          <DialogFooter>
            <Button type="button" variant="outline" autoFocus onClick={() => pick.done(undefined)}>Cancel</Button>
            <Button type="button" disabled={busy} onClick={() => void select()}>{pick.verb}</Button>
          </DialogFooter>
        </> : <>
        <DialogTitle>{pick?.title ?? "Choose a folder on the server"}</DialogTitle>
        <DialogDescription role="status" hidden={!v.why}>{v.why}{v.near && <> <Button type="button" variant="link" className="h-auto p-0 wrap-anywhere" onClick={() => void go(v.near!)}>Go to <span className={ORDER}>{seen(v.near)}</span></Button></>}</DialogDescription>
        {shortcuts.length > 0 && <div role="group" aria-label="Shortcuts" className="flex gap-1 overflow-x-auto">
          {shortcuts.map(([at, name]) => <Button key={at} type="button" variant="outline" size="xs" title={at} className="max-w-40 shrink-0 pointer-coarse:h-9" onClick={() => void go(at)}><span className={"truncate " + ORDER}>{seen(name)}</span></Button>)}
        </div>}
        <div className="flex items-center gap-1">
          <Button type="button" variant="ghost" size="icon-sm" title="Up" aria-label="Up" disabled={v.up === null} onClick={() => { if (v.up !== null) void go(v.up) }}><ArrowUpIcon /></Button>
          <Input aria-label="Folder path" value={v.bar} placeholder={whole ? "" : "Workspace"}
            autoComplete="off" autoCapitalize="off" spellCheck={false} onChange={(e) => type(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); void go(typed()) } }} />
        </div>
        <nav aria-label="Folder" className="flex flex-wrap items-center gap-0.5 text-xs text-muted-foreground">
          {crumbs.map(([key, name], i) => (
            <React.Fragment key={key || "top"}>
              {(i > 1 || (i > 0 && !whole)) && <span aria-hidden="true">›</span>}
              <Button type="button" variant="ghost" size="xs" data-fcrumb={key} aria-current={i === crumbs.length - 1 ? "location" : undefined} className="max-w-full" onClick={() => void go(key)}><span className={"truncate " + ORDER}>{seen(name)}</span></Button>
            </React.Fragment>
          ))}
        </nav>
        <div ref={list} tabIndex={-1} role="group" aria-label="Folders" className="grid max-h-[min(18rem,calc(var(--vvh,100dvh)-22rem))] min-h-24 grid-cols-1 outline-none content-start gap-0.5 overflow-y-auto rounded-md border border-border p-1">
          {!v.drawn ? <p className="p-2 text-sm text-muted-foreground">{v.near ? "" : "Loading…"}</p>
            : elsewhere ? <p className="p-2 text-sm text-muted-foreground">No folders to show for this path.</p>
            : dirs && !dirs.length ? <p className="p-2 text-sm text-muted-foreground">{part ? "No folder here starts with that." : "No folders here."}</p>
            : dirs?.map(([key, name, closed]) => (
              <Button key={key} type="button" variant="ghost" size="sm" aria-pressed={v.picked === key} disabled={!!closed} data-fdir={asWorkspace(key)}
                className="justify-start gap-2 font-normal aria-pressed:bg-foreground/10 pointer-coarse:h-11"
                onClick={() => { if (!pick?.tap) return setV((o) => ({ ...o, picked: key })); setV((o) => ({ ...o, bar: key, picked: null, hint: false })); void go(key) }}
                onDoubleClick={() => void go(key)}
                onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); void go(key) } }}>
                <FolderIcon /><span className={"truncate " + ORDER}>{seen(name)}</span>{closed && <span className="ml-auto text-xs">Closed: {CLOSED[closed] ?? "private"}</span>}
              </Button>
            ))}
        </div>
        <DialogFooter className="items-center sm:justify-between">
          <span data-slot="folder-at" className="w-full min-w-0 wrap-anywhere text-sm text-muted-foreground sm:w-auto">{v.drawn && !off ? <>{pick?.verb ?? "Start in"}: <span className={ORDER}>{seen(asWorkspace(f) || "Workspace")}</span></> : ""}</span>
          <div className="flex shrink-0 gap-2">
            <Button type="button" variant="outline" onClick={() => pick?.done(undefined)}>Cancel</Button>
            <Button type="button" disabled={busy || off} onClick={() => void select()}>{pick?.browse ? "Open this folder" : "Select"}</Button>
          </div>
        </DialogFooter>
        </>}
      </DialogContent>
    </Dialog>
  )
}
