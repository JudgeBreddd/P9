// The side panel beside the chat: a pull request, a file, the file tree, an artifact, a live preview or a web page, each as a tab. The tabs are the
// chat's own (panel-tabs.mjs); the views are the ones their windows draw (view-frame.tsx). Loaded with the first tab.
import * as React from "react"
import { CircleDashedIcon, DiffIcon, FileTextIcon, FolderIcon, GitPullRequestIcon, GlobeIcon, PanelRightIcon, PlusIcon, ShapesIcon, XIcon } from "lucide-react"

import { cn } from "@/lib/utils"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from "@/components/ui/dialog"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import type { Artifact } from "./artifact-view"
import type { GithubOne as One } from "./github-reference-dialog"
import type { LiveFiles as Tree } from "./files"
import { dropDraft, drafted, onDrafts, placeOn, type Home } from "./files"
import { getChatRef, lookupChatRef, readChatRefs, RefSymbol, useChatRefs } from "./github-refs-store"
import { lazy } from "./lazy"
import { changeDiff } from "./live-card.mjs"
import { fileTab, localTab, panelTabs, refTab, serverOf, tabHome, treeTab } from "./panel-tabs.mjs"
import { InTab } from "./view-frame"

export type SideTab = { id: string; kind: "ref" | "refs" | "file" | "tree" | "artifact" | "change" | "preview" | "web"; name?: string; path?: string; n?: number; on?: string; own?: string; at?: { n: number; line?: number; dir?: string; a?: Artifact }; fresh?: boolean }
export type SideTabs = { tabs: SideTab[]; front: string | null; open: boolean }

const GithubOne = lazy(() => import("./github-reference-dialog"), "GithubOne")
const GithubPulls = lazy(() => import("./github-reference-dialog"), "GithubPulls")
const LiveFiles = lazy(() => import("./files"), "LiveFiles")
const ReplyFile = lazy(() => import("./files"), "ReplyFile")
const PreviewTab = lazy(() => import("./preview"), "PreviewTab")
const LocalAddress = lazy(() => import("./preview"), "LocalAddress")
const WebTab = lazy(() => import("./web-page"), "WebTab")
const ArtifactShown = lazy(() => import("./artifact-view"), "ArtifactShown")

type Props = {
  chat: string
  side: SideTabs
  /** The chat's messages are still being read, so a thing not found yet may still come. */
  loading: boolean
  /** What the pull request views take; null with no linked repository. */
  github: Omit<React.ComponentProps<typeof One>, "number" | "close" | "back" | "carryOn"> | null
  /** The linked repository: with another one, a pull request tab reads its number again there. */
  repo?: string
  files: Omit<React.ComponentProps<typeof Tree>, "onClose" | "onOpen" | "openAt" | "className">
  /** The machine the chat runs on, and this window's own (panel-tabs.mjs fileHome). */
  home: Home
  own: Home
  artifacts: { title: string; versions?: Artifact[] }[]
  changes: { path: string; name: string; diffs: unknown[] }[]
  /** The chat's macros, for a preview's address as it is now. */
  macros: { id: string; url?: string }[]
  /** False while the macros are still being read. */
  macrosRead: boolean
  /** The chat's plan as it stands, for its tab after a reload. */
  plan?: Artifact
  full: (a: Artifact) => void
  send: (text: string) => boolean
  openLink: (url: string) => void
  toBox: () => void
  showCards: () => void
}

const homeOf = (t: SideTab, p: { home: Home; own: Home }): Home | null => tabHome(t, p, drafted("", t.path!))
const base = (path: string) => path.replace(/\/+$/, "").split(/[\\/]/).pop() || path
const none = () => {}
/** No spaces: aria-labelledby reads one as the next id. */
const domId = (t: SideTab) => "side-" + encodeURIComponent(t.id)

const SCROLLS = "[data-keep-scroll], .cm-scroller"
// A tab back in front is where it was scrolled to: its views load again, so the place is put back as their content grows,
// for 3 seconds at most and never against the reader's own hand. n: a new asking (a line, a folder) goes there instead.
function useScrollKept(ref: React.RefObject<HTMLElement | null>, keep: Map<string, unknown>, n?: number) {
  React.useEffect(() => {
    const el = ref.current
    if (!el) return
    const nameOf = (s: Element) => "scroll:" + ((s as HTMLElement).dataset.keepScroll ?? "code")
    const want = new Map([...keep].filter(([k]) => k.startsWith("scroll:")) as [string, number][])
    if (keep.get("asked") !== n) want.clear()
    keep.set("asked", n)
    let frame = 0
    const until = performance.now() + 3000
    const stop = () => { want.clear(); cancelAnimationFrame(frame) }
    const put = () => {
      for (const s of el.querySelectorAll(SCROLLS)) {
        const top = want.get(nameOf(s))
        if (top === undefined) continue
        if (s.scrollHeight - s.clientHeight >= top) { s.scrollTop = top; want.delete(nameOf(s)) }
      }
      if (want.size && performance.now() < until) frame = requestAnimationFrame(put); else want.clear()
    }
    put()
    const scrolled = (e: Event) => { const s = e.target as Element; if (s.matches?.(SCROLLS) && !want.has(nameOf(s))) keep.set(nameOf(s), s.scrollTop) }
    const hands = ["wheel", "pointerdown", "keydown"] as const
    el.addEventListener("scroll", scrolled, true)
    for (const h of hands) el.addEventListener(h, stop, { capture: true, passive: true })
    return () => { stop(); el.removeEventListener("scroll", scrolled, true); for (const h of hands) el.removeEventListener(h, stop, true) }
  }, [ref, keep, n])
}

const ofRepo = (t: SideTab) => t.kind === "ref" || t.kind === "refs"

function TabView({ tab, ...p }: Props & { tab: SideTab }) {
  const { chat } = p, box = React.useRef<HTMLDivElement>(null), keep = panelTabs.keep(chat, tab.id)
  // What was kept (a half-written note) was for the other repository's pull request.
  if (ofRepo(tab) && p.repo && keep.get("repo") !== p.repo) { keep.clear(); keep.set("repo", p.repo) }
  useScrollKept(box, keep, tab.at?.n)
  // A preview's address may have been changed since: the tab keeps the macro's own, so after a window reload it never loads the old one first.
  // Until the macros are read it waits, unless it was found before; a localhost page (its id is its address) has no macro.
  const macro = tab.kind === "preview" && tab.id !== "preview:new" && tab.id !== "preview:" + tab.path
  const found = macro ? p.macros.find((m) => "preview:" + m.id === tab.id)?.url : undefined
  const url = !macro ? tab.kind === "preview" ? tab.path! : null : found || (!p.macrosRead && keep.has("macro") ? tab.path! : null)
  React.useEffect(() => { if (found) keep.set("macro", true) }, [found, keep])
  React.useEffect(() => { if (url && url !== tab.path) panelTabs.show(chat, { ...tab, path: url }) }, [url, tab, chat])
  const gone = (text: string) => <p role="status" data-slot="side-gone" className="m-auto max-w-sm p-6 text-center text-sm text-muted-foreground">{p.loading ? "Loading…" : text}</p>
  const shown = () => {
    if (tab.kind === "ref" || tab.kind === "refs") {
      if (!p.github) return gone("This chat’s project has no linked GitHub repository now.")
      return tab.kind === "ref" ? <GithubOne {...p.github} number={tab.n!} close={none} /> : <GithubPulls chat={chat} pick={(n) => panelTabs.show(chat, refTab(n))} />
    }
    if (tab.kind === "tree") return <LiveFiles {...p.files} openAt={tab.at?.dir !== undefined ? tab.at as { dir: string; n: number } : null} onClose={none} onOpen={(name) => { panelTabs.show(chat, fileTab(name, undefined, p.own) as SideTab); return true }} />
    const home = tab.kind === "file" ? homeOf(tab, p) : null
    if (tab.kind === "file" && !home) return gone("P9 does not know now which machine this file is on. Open it from the chat again.")
    if (home && serverOf(tab.path!) && !tab.at) return (
      <div data-slot="side-share" className="m-auto flex max-w-sm flex-col items-center gap-3 p-6 text-center text-sm text-muted-foreground">
        <p className="font-mono text-xs break-all text-foreground">{tab.path}</p>
        <p className="break-words">This file is on the computer “{serverOf(tab.path!)}”. P9 has not looked at it since this window loaded.</p>
        <Button size="sm" variant="outline" onClick={() => panelTabs.show(chat, fileTab(tab.path, undefined, tab) as SideTab)}>Open</Button>
      </div>
    )
    if (home) return <ReplyFile name={tab.path!} line={tab.at?.line} n={tab.at?.n} host={p.files.host} phone={false} chat={chat} home={home} onClose={none} ask={p.files.ask} />
    if (url) {
      // On a remote P9, or in another machine's browser, the address is not this computer's: here it would be another page, or none.
      const here = !p.files.host && ("p9" in window || ["localhost", "127.0.0.1", "[::1]"].includes(location.hostname))
      return <PreviewTab key={tab.at?.n} url={url} tab={{ chat, id: tab.id, n: tab.at?.n, on: tab.on }} host={p.files.host} browse={here ? () => p.openLink(url) : undefined} />
    }
    if (macro) return p.macrosRead ? gone("This macro is gone, or has no preview address now.") : gone("Loading…")
    if (tab.kind === "preview") return <LocalAddress host={p.files.host} pick={(to) => { panelTabs.show(chat, localTab(to) as SideTab); panelTabs.close(chat, tab.id) }} />
    if (tab.kind === "web") return <WebTab tab={{ chat, id: tab.id, url: tab.path!, name: tab.name, n: tab.at?.n }} openLink={p.openLink} />
    const change = tab.kind === "change" ? p.changes.find((c) => c.path === tab.path) : null
    if (tab.kind === "change" && !change) return gone("This chat has no changes to this file now.")
    const versions = change ? [{ kind: "diff", lang: "diff", mode: "panel", title: change.name, src: changeDiff(change.diffs) } as Artifact] : p.artifacts.find((r) => r.title === tab.name)?.versions ?? []
    const a = tab.at?.a ?? (tab.name === "Plan" && !versions.length ? p.plan : undefined)
    if (!a && !versions.length) return gone("This artifact is no longer in the chat.")
    return <ArtifactShown chat={chat} a={a} n={tab.at?.n} versions={versions} close={none} setFull={p.full} send={p.send} />
  }
  return (
    <InTab value={keep}>
      <div ref={box} role="tabpanel" id="side-tabpanel" aria-labelledby={domId(tab)} data-slot="side-view" className="min-h-0 flex-1 overflow-hidden">
        <React.Suspense fallback={<p role="status" className="p-6 text-center text-sm text-muted-foreground">Loading…</p>}>{shown() ?? null}</React.Suspense>
      </div>
    </InTab>
  )
}

export function SidePanel(props: Props) {
  const { chat, side } = props
  const front = side.tabs.find((t) => t.id === side.front) ?? side.tabs[0]
  useChatRefs(props.github ? chat : null) // the pull requests' names and marks, as they are read
  const [, redraw] = React.useReducer((n: number) => n + 1, 0)
  React.useEffect(() => onDrafts(redraw), [])
  const [asking, setAsking] = React.useState<SideTab | null>(null)
  const bar = React.useRef<HTMLDivElement>(null)
  const tabAt = (id: string | null) => [...(bar.current?.querySelectorAll<HTMLElement>("[role=tab]") ?? [])].find((el) => el.dataset.tab === id)
  const numbers = props.github ? side.tabs.filter((t) => t.kind === "ref").map((t) => t.n!).join() : ""
  // The list first: it has most of them, and only one it lacks is asked for by itself.
  React.useEffect(() => { if (numbers) void readChatRefs(chat).then(() => { for (const n of numbers.split(",")) void lookupChatRef(chat, Number(n)) }) }, [chat, numbers, props.repo])
  React.useEffect(() => { tabAt(side.front)?.scrollIntoView({ block: "nearest", inline: "nearest" }) }, [side.front])
  React.useEffect(() => { if (side.front && panelTabs.takeFocus(side.front)) tabAt(side.front)?.focus() })

  // Text typed before tabs had a machine was for this window's own file: the tab stays with it, also once it is saved.
  React.useEffect(() => { for (const t of side.tabs) if (t.kind === "file" && t.on === undefined && props.own.own && drafted("", t.path!)) panelTabs.openedOn(chat, t.id, "", { own: props.own.own, name: props.own.name }) })

  const unsaved = (t: SideTab) => { const at = t.kind === "file" && homeOf(t, props); return !!at && drafted(placeOn(at.on), t.path!) }
  // keyed: closed from the keyboard, which goes on to the tab that comes to the front, or to the message box after the last.
  const close = (t: SideTab, keyed = false) => {
    if (unsaved(t)) { panelTabs.front(chat, t.id); return setAsking(t) }
    shut(t, keyed)
  }
  const shut = (t: SideTab, keyed: boolean) => {
    if (keyed && side.tabs.length === 1) props.toBox()
    panelTabs.close(chat, t.id)
    const next = panelTabs.of(chat).front
    if (keyed && next) panelTabs.wantFocus(next)
  }
  const label = (t: SideTab) => {
    if (t.kind === "ref") { const r = getChatRef(chat, t.n!); return { text: `#${t.n}`, title: r ? `#${t.n} ${r.title}` : `#${t.n}`, icon: r ? <RefSymbol item={r} /> : <CircleDashedIcon /> } }
    if (t.kind === "refs") return { text: "Pull requests", title: "Pull requests", icon: <GitPullRequestIcon /> }
    if (t.kind === "tree") { const where = props.home?.on ? "Files on " + (props.own.name || "this window's machine") : "Files"; return { text: where, title: where, icon: <FolderIcon /> } }
    if (t.kind === "artifact") return { text: t.name!, title: t.name!, icon: <ShapesIcon /> }
    if (t.kind === "preview") return { text: t.name!, title: t.path ? `${t.name}: ${t.path}` : t.name!, icon: <GlobeIcon /> }
    if (t.kind === "web") return { text: <bdi>{t.name}</bdi>, title: t.name!, icon: <GlobeIcon />, end: true } // a long site name is cut at its start: its end tells whose site it is
    const at = t.kind === "file" ? homeOf(t, props) : null
    return { text: base(t.path!), title: t.kind === "change" ? `Changes to ${t.path}` : t.path! + (at?.on ? " on " + at.name : ""), icon: t.kind === "change" ? <DiffIcon /> : <FileTextIcon /> }
  }
  const keys = (e: React.KeyboardEvent, t: SideTab) => {
    const i = side.tabs.indexOf(t), last = side.tabs.length - 1
    const to = e.key === "ArrowRight" ? (i === last ? 0 : i + 1) : e.key === "ArrowLeft" ? (i ? i - 1 : last) : e.key === "Home" ? 0 : e.key === "End" ? last : -1
    if (to >= 0) { e.preventDefault(); tabAt(side.tabs[to].id)?.focus() }
    if (e.key === "Delete") { e.preventDefault(); close(t, true) }
  }
  if (!front) return null
  return (
    <section aria-label="Side panel" data-slot="side-panel" className="flex h-full min-w-0 flex-col overflow-hidden border-l border-border"
      onKeyDown={(e) => {
        const at = e.target as Element // a window opened from a tab is drawn elsewhere, and a terminal takes its own Escape
        if (e.key === "Escape" && !e.defaultPrevented && e.currentTarget.contains(at) && !at.closest(".xterm")) { e.preventDefault(); props.toBox() }
      }}>
      <div className="flex shrink-0 items-center gap-1 p-1.5">
        <div ref={bar} role="tablist" aria-label="Side panel tabs" className="next-scroll flex min-w-0 flex-1 items-center gap-1 overflow-x-auto">
          {side.tabs.map((t) => {
            const on = t === front, { text, title, icon, end } = label(t), draft = unsaved(t)
            return (
              <div key={t.id} role="presentation" data-slot="side-tab" className={cn("group/tab flex min-w-0 shrink-0 items-center rounded-md", on ? "bg-accent text-accent-foreground" : "text-muted-foreground hover:bg-accent/50")}
                // On Linux a middle click also pastes the selected text wherever the cursor lands, here the message box: all three stop it.
                onMouseDown={(e) => { if (e.button === 1) e.preventDefault() }} onMouseUp={(e) => { if (e.button === 1) e.preventDefault() }} onAuxClick={(e) => { if (e.button === 1) { e.preventDefault(); close(t) } }}>
                <Button type="button" variant="ghost" size="sm" role="tab" id={domId(t)} data-tab={t.id} aria-selected={on} aria-controls={on ? "side-tabpanel" : undefined} tabIndex={on ? 0 : -1} title={title}
                  onClick={() => panelTabs.front(chat, t.id)} onKeyDown={(e) => keys(e, t)} className="min-w-0 max-w-48 justify-start gap-1.5 pr-1 hover:bg-transparent">
                  {icon}<span className={cn("truncate", end && "[direction:rtl]")}>{text}</span>
                  {(draft || t.fresh) && <><span aria-hidden="true" data-slot={draft ? "tab-unsaved" : "tab-fresh"} className={cn("size-1.5 shrink-0 rounded-full", draft ? "bg-(--status-amber)" : "bg-ring")} /><span className="sr-only">{draft ? ", not saved" : ", new"}</span></>}
                </Button>
                {/* For the pointer: from the keyboard, Delete closes the tab. */}
                <Button type="button" variant="ghost" size="icon-xs" tabIndex={-1} aria-hidden="true" data-slot="side-tab-close" title="Close tab (Delete)" onMouseDown={(e) => e.preventDefault()} onClick={() => close(t)}
                  className={cn(!on && "opacity-0 group-hover/tab:opacity-100")}><XIcon /></Button>
              </div>
            )
          })}
        </div>
        <DropdownMenu>
          <DropdownMenuTrigger render={<Button type="button" variant="ghost" size="icon-sm" aria-label="Open in a new tab" title="Open in a new tab" className="text-muted-foreground" />}><PlusIcon /></DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem onClick={() => panelTabs.show(chat, treeTab())}><FolderIcon />Files</DropdownMenuItem>
            {!!(window as unknown as { p9?: { preview?: unknown } }).p9?.preview && <DropdownMenuItem onClick={() => panelTabs.show(chat, localTab() as SideTab)}><GlobeIcon />Localhost page</DropdownMenuItem>}
            {props.github && <DropdownMenuItem onClick={() => panelTabs.show(chat, refTab(0))}><GitPullRequestIcon />Pull requests</DropdownMenuItem>}
          </DropdownMenuContent>
        </DropdownMenu>
        <Button type="button" variant="ghost" size="icon-sm" aria-label="Show the side cards" title="Show the side cards (the tabs stay)" onClick={props.showCards} className="text-muted-foreground"><PanelRightIcon /></Button>
      </div>
      <TabView key={chat + front.id + (ofRepo(front) ? props.repo : "")} {...props} tab={front} />
      <Dialog open={!!asking} onOpenChange={(on) => { if (!on) setAsking(null) }}>
        <DialogContent data-slot="side-unsaved">
          <DialogTitle>Close without saving?</DialogTitle>
          <DialogDescription>{asking && base(asking.path!)} has changes that are not saved.</DialogDescription>
          <DialogFooter>
            <Button variant="outline" onClick={() => setAsking(null)}>Keep editing</Button>
            <Button variant="destructive" onClick={() => { const t = asking!; setAsking(null); dropDraft(placeOn(homeOf(t, props)?.on), t.path!); shut(t, false) }}>Discard and close</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  )
}
