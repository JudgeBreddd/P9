// /next's Dev Focus (the old screen's Dev pane: placeDev, devFreeze, the files-only width and the docked terminal). The
// editor is the desktop's own view (main.mjs p9:dev-view) laid over the pane's editor area; it draws above the page, so it
// steps aside under a dialog, and a menu, popover, tooltip or toast reaching over it gets a still of the editor (p9:dev-still)
// in its place while it is open. With the chat beside it and no editor tab open, the pane is only as wide as the editor's
// icon strip and file list (files-only) and the chat takes the rest. The terminal docks under the editor, never floats: a
// floating one would be drawn under the view. In a browser there is no view, and the pane says where Dev Focus opens.
// Loaded on first open.
import * as React from "react"
import { ArrowLeftRightIcon, ChevronDownIcon, MessageSquareIcon, PanelBottomIcon, PictureInPicture2Icon, PlusIcon, SquareIcon, SquareTerminalIcon, XIcon } from "lucide-react"

import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog"
import { DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { cn } from "@/lib/utils"
import { copy } from "../helpers.mjs"
import { dragBar as drag } from "../helpers-later.mjs"
import { SIDE_GAP, SIDE_MIN } from "../side.mjs"
import { reachedOver, shown, underDialog } from "./over-view"
import { openTab, phoneRequest } from "./phone-chat.mjs"
import { notices, say } from "./say"

// What the editor page shows: open tabs, its file list's width (0 hidden) and the rest beside it (the icon strip).
type Shows = { tabs: number; list: number; rest: number } | null
type Ask = { visible: false } | { visible: true; x: number; y: number; width: number; height: number; only: boolean; focus?: false }
const p9 = () => (window as any).p9
// helpers.mjs is plain JS: its min and max take a number or a function, which its defaults do not say.
const dragBar = drag as unknown as (el: HTMLElement, o: Record<string, unknown>) => void
// The phone's key row: terminal.mjs's KEYS, in the old phone page's order, then Paste.
const PHONE_KEYS = [["esc", "Esc", "Esc"], ["tab", "Tab", "Tab"], ["ctrlc", "Ctrl C", "Ctrl C"], ["up", "↑", "Up"], ["down", "↓", "Down"], ["left", "←", "Left"], ["right", "→", "Right"], ["paste", "Paste", "Paste"]] as const
const LIST_MIN = 170, LIST_START = 300 // the editor's narrowest file list, and its first width
// The split beside the chat, kept as the editor's share of the stage so a closed sidebar or a wider window widens both sides.
const SPLIT_KEY = "eh-dev-split"
const keptSplit = () => { try { const v = Number(localStorage.getItem(SPLIT_KEY)); return v > 0 && v < 1 ? v : null } catch { return null } }

// The preload's listeners have no off: each is added once, and hands on to the pane while it is open.
let shows: Shows = null, onShows: (s: Shows) => void = () => {}, wired = false
function wire() {
  if (wired || !p9()) return
  wired = true
  p9().onDevFiles?.((s: Shows) => { shows = s; onShows(s) })
}

// clear: how far the floating cards reach in from the stage's right edge. They float only with the chat off (beside the chat
// they are the drawer), and the pane (its header, the view and the terminal) keeps that clear, as the chat's own header does.
export function DevFocus({ chat, setChat, left, setLeft, clear, term, setTerm }: { chat: boolean; setChat: (on: boolean) => void; left: boolean; setLeft: (left: boolean) => void; clear: number; term: boolean; setTerm: (on: boolean) => void }) {
  const root = React.useRef<HTMLDivElement>(null), area = React.useRef<HTMLDivElement>(null), grip = React.useRef<HTMLDivElement>(null)
  const ask = p9()?.devView as ((a: Ask) => Promise<{ files?: Shows } | undefined>) | undefined
  const [files, setFiles] = React.useState<Shows>(shows)
  const [stage, setStage] = React.useState(0)
  const [still, setStill] = React.useState<{ src: string; r: DOMRect } | null>(null)
  // The pane's width beside the chat: files-only's (null: what the editor shows) and the split's share of the stage (null: half).
  const width = React.useRef<{ only: number | null; split: number | null; kept: number | null }>({ only: null, split: keptSplit(), kept: null })
  const [, redraw] = React.useReducer((n: number) => n + 1, 0)
  const only = chat && !!files && files.tabs === 0 && files.rest + files.list > 0

  // Hiding the file list in files-only leaves the icon strip; showing it again brings its width back. A tab opened: the next
  // files-only starts from what the editor shows then. The editor's own edge moved while whole: the same.
  const last = React.useRef<Shows>(shows)
  const chatOn = React.useRef(chat)
  chatOn.current = chat
  const said = React.useCallback((s: Shows) => {
    const had = last.current, w = width.current
    if (JSON.stringify(had) === JSON.stringify(s)) return
    last.current = s
    // A page that is gone (null) changes nothing here: the pane resizing would place the view, and placing it opens the
    // editor again; a page that crashed is rebuilt on the next placement, not at once (the old screen's rule).
    if (!s) return
    if (s?.tabs) w.only = null
    else if (w.only !== null && had && s) {
      if (had.list && !s.list) { w.kept = w.only; w.only = s.rest }
      else if (!had.list && s.list) w.only = w.kept ?? s.rest + Math.max(s.list, LIST_START)
    }
    if (s && (had?.tabs || !chatOn.current) && had?.list && s.list && had.list !== s.list) w.only = null
    setFiles(s)
  }, [])
  React.useEffect(() => {
    wire()
    onShows = said
    return () => { onShows = () => {} }
  }, [said])

  // The stage's width, for the widths beside the chat.
  React.useLayoutEffect(() => {
    const el = root.current?.parentElement
    if (!el) return
    const ro = new ResizeObserver(() => setStage(el.clientWidth))
    ro.observe(el)
    setStage(el.clientWidth)
    return () => ro.disconnect()
  }, [])
  const span = () => {
    if (!chat || !stage) return null
    if (only && files) {
      const least = files.rest + (files.list ? LIST_MIN : 0), most = files.list ? Math.max(least, stage - SIDE_GAP - SIDE_MIN) : least
      // The first files-only width is kept: an editor page rebuilt after a crash takes it, not its own list's start width.
      width.current.only ??= files.rest + files.list
      return { least, most, now: width.current.only, key: "only" as const }
    }
    // A stage too narrow for both sides' least splits in half, so the chat is never squeezed under the editor's least.
    const least = Math.min(SIDE_MIN, stage / 2)
    return { least, most: Math.max(stage - least, least), now: (width.current.split ?? 0.5) * stage, key: "split" as const }
  }
  const s = span()
  const wide = s ? Math.round(Math.max(s.least, Math.min(s.most, s.now))) : null, gripped = wide !== null
  const spanRef = React.useRef(s), leftRef = React.useRef(left)
  spanRef.current = s
  leftRef.current = left
  React.useEffect(() => {
    const el = grip.current
    if (!el) return
    const stop = new AbortController()
    // Swapped, the grip is on the editor's left: dragging left widens it.
    dragBar(el, { axis: "x", dir: () => (leftRef.current ? -1 : 1), get: () => root.current?.offsetWidth ?? 0, min: () => spanRef.current?.least ?? 0, max: () => spanRef.current?.most ?? 0,
      set: (px: number) => { const k = spanRef.current?.key, all = root.current?.parentElement?.clientWidth; if (k === "split" && all) width.current.split = px / all; else if (k === "only") width.current.only = px; redraw() },
      done: () => { const v = width.current.split; if (spanRef.current?.key === "split" && v !== null) try { localStorage.setItem(SPLIT_KEY, String(v)) } catch {} },
      signal: stop.signal })
    return () => stop.abort()
    // The grip comes with the stage's first width, a render after the pane: it is wired when it is there.
  }, [chat, gripped])

  // Files-only changing places the view again without taking it down first.
  const onlyNow = React.useRef(only), kick = React.useRef(() => {})
  onlyNow.current = only
  React.useEffect(() => kick.current(), [only, left]) // a swap moves the pane without resizing it
  // Placing the view: on every resize, scroll and change to the page; a placement that moved nothing asks nothing.
  React.useEffect(() => {
    const el = area.current
    if (!ask || !el) return
    // turn counts each change of reached, so a still that answers after its menu closed is dropped. showed: the view was
    // up once here; shown again (after a menu, popover or dialog), it leaves the keys where the page has them.
    let sent = "", frame = 0, live = true, frozen = false, aim = false, turn = 0, waiting = -1, showed = false
    const place = async () => {
      const r = shown(el)
      const visible = r.width > 0 && r.height > 0 && !underDialog(el)
      const reached = visible && reachedOver(el, r)
      if (reached !== aim) { aim = reached; turn++ }
      if (reached && !frozen) {
        if (waiting === turn) return
        const mine = waiting = turn
        const src = await p9().devStill?.().catch(() => null)
        if (waiting === mine) waiting = -1
        if (!live || mine !== turn) return
        if (src) setStill({ src, r })
        frozen = true
      }
      const thawed = frozen && !reached
      if (thawed) frozen = false
      // One request, after the freeze step: shown only when nothing covers it, whichever way it got here.
      const up = visible && !frozen
      void send(up ? { visible: true, ...box(r), only: onlyNow.current, ...(showed && { focus: false as const }) } : { visible: false })
        // One frame's grace for the view to paint before the still goes.
        .then(() => { if (up && thawed) requestAnimationFrame(() => { if (live && !frozen) setStill(null) }) })
      if (up) showed = true
      if (!visible) setStill(null)
    }
    const box = (r: DOMRect) => ({ x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height) })
    const send = async (a: Ask) => {
      const key = JSON.stringify(a)
      if (key === sent) return
      sent = key
      const answer = await ask(a).catch(() => undefined)
      // What the editor page last said, for a pane opened after it spoke.
      if (live && answer && "files" in answer) said(answer.files ?? null)
    }
    const soon = () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(() => void place()) }
    kick.current = soon
    const size = new ResizeObserver(soon), page = new MutationObserver(soon)
    size.observe(el)
    page.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["open", "hidden", "data-state"] })
    window.addEventListener("resize", soon)
    window.addEventListener("scroll", soon, true)
    // A popup or notice reaches its place as its entry animation ends, after the last change to the page.
    window.addEventListener("transitionend", soon, true)
    window.addEventListener("animationend", soon, true)
    void place()
    return () => {
      live = false; cancelAnimationFrame(frame); size.disconnect(); page.disconnect()
      window.removeEventListener("resize", soon); window.removeEventListener("scroll", soon, true)
      window.removeEventListener("transitionend", soon, true); window.removeEventListener("animationend", soon, true)
      void ask({ visible: false }).catch(() => {})
    }
  }, [ask, said])
  // The terminal hidden here: what still runs is said in the header, for as long as a notice stays.
  const [stays, setStays] = React.useState(""), hadTerm = React.useRef(term)
  React.useEffect(() => {
    notices.forget(HIDDEN) // Chat's own, which would reach over the editor
    setStays("")
    const hidden = hadTerm.current && !term
    hadTerm.current = term
    if (!hidden) return
    let live = true
    const gone = setTimeout(() => { live = false; setStays("") }, 6000) // a list that answers later is not said
    void stillRunning().then((txt) => { if (live) setStays(txt) }, () => {})
    return () => { live = false; clearTimeout(gone) }
  }, [term])

  return (
    <div
      ref={root}
      data-slot="dev-focus"
      data-files-only={only || undefined}
      className={cn("relative flex h-full min-h-0 min-w-0 flex-col bg-background", wide === null ? "flex-1" : "flex-none")}
      style={{ width: wide ?? undefined, paddingRight: clear && !chat ? clear + SIDE_GAP : undefined }}
    >
      <div className="flex h-9 shrink-0 items-center gap-1 px-3">
        <span data-slot="dev-tab" className="text-sm font-medium text-foreground">{only ? "Files" : "Editor"}</span>
        <span data-slot="dev-terminal-left" role="status" title={stays} className="min-w-0 flex-1 truncate text-right text-xs text-muted-foreground">{stays}</span>
        {stays && <Button type="button" variant="ghost" size="xs" aria-label="Open the terminal" onClick={() => setTerm(true)}>Open</Button>}
        <Button type="button" variant="ghost" size="icon-sm" aria-label="Chat beside the editor" aria-pressed={chat} title="Chat beside the editor"
          onClick={() => setChat(!chat)} className={cn("text-muted-foreground hover:text-foreground", chat && "text-foreground")}>
          <MessageSquareIcon className="size-4" />
        </Button>
        {chat && (
          <Button type="button" variant="ghost" size="icon-sm" aria-label="Swap the editor and the chat" title="Swap the editor and the chat"
            onClick={() => setLeft(!left)} className="text-muted-foreground hover:text-foreground">
            <ArrowLeftRightIcon className="size-4" />
          </Button>
        )}
        <Button type="button" variant="ghost" size="icon-sm" aria-label="Terminal" aria-pressed={term} title="Terminal (it keeps running when hidden)"
          disabled={!p9()?.terminalOpen} onClick={() => setTerm(!term)} className={cn("text-muted-foreground hover:text-foreground", term && "text-foreground")}>
          <SquareTerminalIcon className="size-4" />
        </Button>
      </div>
      <div ref={area} data-slot="dev-area" className="flex min-h-0 flex-1 items-center justify-center">
        {!ask && <p className="max-w-60 px-3 text-center text-xs text-muted-foreground">Dev Focus opens in the P9 desktop app.</p>}
      </div>
      {still && (
        <img data-slot="dev-still" alt="" src={still.src} className="pointer-events-none fixed z-0"
          style={{ left: still.r.x, top: still.r.y, width: still.r.width, height: still.r.height }} />
      )}
      {term && <TerminalDrawer onHide={() => setTerm(false)} />}
      {wide !== null && (
        <div ref={grip} data-slot="dev-grip" role="separator" aria-orientation="vertical" aria-label="Resize the editor (arrow keys)" tabIndex={0}
          className={cn("absolute inset-y-0 z-10 w-2", left ? "-left-1" : "-right-1",
            "cursor-col-resize transition-colors hover:bg-ring/30 focus-visible:bg-ring/30 focus-visible:outline-hidden")} />
      )}
    </div>
  )
}

// The docked terminal: one of P9's own tmux sessions (the newest running one, or a new one), with the picker of running
// terminals, New and Stop in its bar.
// onHide: the desktop's dock (its height drags, X hides it). Without it, a phone's Terminal tab: it fills its column, talks to
// the daemon over HTTP and the daemon's socket, and has a row of the keys a phone keyboard lacks with Paste, and the copy
// sheet (a press and hold or double tap).
type Row = { id: string; state: string; created: number; file?: string }
type Running = { id: string; name: string; long: string; file?: string }
// The desktop's terminal last shown, which every reopening goes back to.
let lastShown = ""
// Hiding the desktop's terminal ends nothing, so the shells that still run are said on screen; "" when none does.
const stillRunning = async () => {
  const { runningIn, isShell } = await import("../terminal.mjs")
  const n = (runningIn(await p9().terminal("list")) ?? []).filter(isShell).length
  return n > 1 ? n + " terminals still running" : n ? "Terminal still running" : ""
}
// In Chat and Bento: one notice, whose Open brings the terminal back, gone once it is. Dev Focus says it in its own header,
// since a notice over the editor makes it a still.
const HIDDEN = "terminal-hidden", PICKER = "Choose terminal"
export const sayRunning = async (open: () => void) => {
  const txt = await stillRunning()
  if (!txt || document.querySelector(`[data-slot="dev-terminal"] [aria-label="${PICKER}"]`)) notices.forget(HIDDEN)
  else say({ kind: "", txt, key: HIDDEN }, true, open)
}
// target: a terminal to open on (a macro run's Output) instead of the one last shown (a phone: the newest); the view is
// that one's alone, so it has no picker, New or Stop.
// inDialog: F6 takes the focus out to its X, since the terminal keeps Escape (Claude Code's interrupt) and Tab.
// run: a file's run terminal (the file editor): its own buttons in place of the picker, New and Stop; ended: it was stopped;
// pressed: opened by a press, so it takes the cursor (a file opened with its program going keeps it).
// float: a pop-out over the focus (Chat and Bento), moved by its title bar and sized from its corner, as the old dock.
export function TerminalDrawer({ onHide, target, inDialog, run, float, onFloat }: {
  onHide?: () => void; target?: string; inDialog?: boolean; run?: { buttons: React.ReactNode; ended: boolean; pressed: boolean }; float?: boolean; onFloat?: () => void
}) {
  const phone = !onHide
  const screen = React.useRef<HTMLDivElement>(null), grip = React.useRef<HTMLDivElement>(null)
  const [state, setState] = React.useState({ text: "Loading", on: false })
  const [note, setNote] = React.useState("")
  const [height, setHeight] = React.useState(240)
  const [pos, setPos] = React.useState<{ left: number; top: number } | null>(null)
  // The corner's resize leaves an inline width that docking would keep: each flip starts from the class's width.
  const shell = React.useRef<HTMLElement>(null)
  React.useEffect(() => { setPos(null); shell.current?.style.removeProperty("width") }, [float])
  // Kept inside its holder, with a bit of the bar always left to grab.
  const drag = (e: React.PointerEvent<HTMLDivElement>) => {
    const bar = e.currentTarget, box = bar.parentElement, holder = box?.offsetParent
    if (!float || !box || !holder || e.button !== 0 || (e.target as Element).closest("button") || !bar.contains(e.target as Element)) return // the picker's menu is not in the bar, though its presses reach here
    e.preventDefault(); bar.setPointerCapture(e.pointerId)
    const r = box.getBoundingClientRect(), h = holder.getBoundingClientRect(), dx = e.clientX - r.left, dy = e.clientY - r.top
    const place = (ev: PointerEvent) => setPos({ left: Math.max(0, Math.min(h.width - 80, ev.clientX - dx - h.left)), top: Math.max(0, Math.min(h.height - 30, ev.clientY - dy - h.top)) })
    place(e.nativeEvent)
    bar.onpointermove = place
    bar.onpointerup = bar.onpointercancel = () => { bar.onpointermove = bar.onpointerup = bar.onpointercancel = null }
  }
  const [running, setRunning] = React.useState<Running[]>([]), [at, setAt] = React.useState("")
  const [copyText, setCopyText] = React.useState<string | null>(null)
  const term = React.useRef<{ start: () => void; fit: () => void; key: (k: string, tap: number) => void; attach: (id: string) => void; list: () => void; make: () => void; stop: () => void } | null>(null)
  React.useEffect(() => {
    let live = true, t: any = null, opening: Promise<void> | null = null, current = "" // current: the terminal shown
    const gone = new AbortController()
    const ro = new ResizeObserver(() => t?.fit())
    void import("../terminal.mjs").then(({ createTerminal, desktopSocket, phoneSocket, pickShell, makeShell, pasteClipboard, runningIn, isShell, terminalNames, touchScreen, KEYS, TMUX_MISSING, TMUX_MISSING_HERE, unavailableText }) => {
      if (!live || !screen.current) return
      const call = phone ? (a: string, b?: { id: string }) => a === "list" ? phoneRequest("GET", "/terminals", undefined, { signal: AbortSignal.timeout(10000) })
        : phoneRequest("POST", "/terminals" + (a === "stop" ? "/" + encodeURIComponent(b!.id) + "/stop" : ""), {}) : p9().terminal
      t = (createTerminal as unknown as (o: Record<string, unknown>) => any)({ screen: screen.current, ask: call, one: !!target, connect: phone ? phoneSocket : desktopSocket(p9()),
        state: (text: string, on: boolean) => setState({ text, on }),
        open: phone ? openTab : (url: string) => p9().openLink(url).catch(() => {}) })
      ro.observe(screen.current)
      document.addEventListener("visibilitychange", () => { if (!document.hidden) t.wake() }, { signal: gone.signal })
      // A phone: a tap brings the keyboard up; a press and hold or a double tap opens the copy sheet.
      if (phone) touchScreen(screen.current, { tap: () => t.focus(), copy: () => setCopyText(t.text()) })
      // The picker's rows; a list that failed keeps the ones there.
      let all: Row[] = []
      const list = async () => {
        all = runningIn(await call("list").catch(() => null)) ?? all
        if (live) setRunning(all.map((x) => ({ id: x.id, file: x.file, ...terminalNames(x) })))
        return all
      }
      // A phone offline closes its terminal, as the old phone page does (its bar is too narrow at 390 for the old words, 'Offline:
      // terminal closed'), and opens it again once back online.
      const OFF = "Offline: closed", away = () => phone && !navigator.onLine
      const attach = (id: string) => { setAt(current = id); if (!phone && !target) lastShown = id; if (away()) { t.close(); return t.show(OFF) } t.attach(id); if (!target) void list() }
      if (phone) {
        addEventListener("offline", () => { if (current) { t.close(); t.show(OFF) } }, { signal: gone.signal })
        addEventListener("online", () => { if (current) attach(current) }, { signal: gone.signal })
      }
      // The press that opens a run takes its button away, and the file's dialog takes the cursor back a frame after that.
      const later = requestAnimationFrame
      const use = (shell: Awaited<ReturnType<typeof pickShell>>) => {
        if (!live) return
        if (shell.tmux) { t.show("tmux not found"); setNote(phone ? TMUX_MISSING : TMUX_MISSING_HERE) }
        else if ("unavailable" in shell) { t.show(unavailableText()); setNote(unavailableText(shell.unavailable)) }
        else if (shell.say) t.show(shell.say)
        else { attach(shell.id); if (!phone && !run) t.focus(); else if (!phone && run?.pressed) later(() => later(() => live && t.focus())) } // a phone's keyboard comes up on a tap, not over the screen it opens on
      }
      const start = () => opening ??= (async () => { setNote(""); use(target ? { id: target } : await pickShell(call, phone ? "" : lastShown)) })().finally(() => { opening = null })
      // Stop ends the open terminal, and the desktop asks first; the next running shell opens, as on the old phone page, or none is left open.
      const stop = async () => {
        const id = current
        if (!id) return
        const yes = phone || confirm("Stop this terminal? Whatever runs in it ends.")
        if (!phone) t.focus() // off the button, where a typed space or Enter would stop a terminal again
        if (!yes) return
        const r = await call("stop", { id })
        if (r.status !== 200) return t.show("Stop failed: " + String(r.body.error ?? r.body.result ?? r.status), t.open)
        all = all.filter((x) => x.id !== id)
        const next = (await list()).find(isShell)
        if (!live) return
        if (next) attach(next.id)
        else { t.close(); setAt(current = ""); t.show("No terminal open") }
      }
      term.current = { start, fit: () => t.fit(), attach, stop, list: () => void list(), make: () => void makeShell(call).then(use),
        key: (k, tap) => {
          if (k !== "paste") { t.sendKeys((KEYS as Record<string, string>)[k]); t.focus(); return }
          void pasteClipboard(t, tap).then((said: string) => { if (said) t.show(said, t.open) })
        } }
      start()
    }, () => { if (live) setState({ text: "Terminal did not load. Open it again to retry", on: false }) })
    return () => { live = false; gone.abort(); ro.disconnect(); t?.close() }
  }, [phone, target])
  React.useEffect(() => { if (!phone && !target) notices.forget(HIDDEN) }, [phone, target])
  // A phone offline: New and Stop wait, since neither reaches the daemon. The desktop's daemon needs no network.
  const [online, setOnline] = React.useState(navigator.onLine)
  React.useEffect(() => {
    const now = () => setOnline(navigator.onLine), stop = new AbortController()
    addEventListener("online", now, { signal: stop.signal }); addEventListener("offline", now, { signal: stop.signal })
    return () => stop.abort()
  }, [])
  React.useEffect(() => {
    const el = grip.current
    if (!el) return
    const stop = new AbortController()
    dragBar(el, { axis: "y", dir: -1, get: () => el.parentElement?.offsetHeight ?? 0, set: (px: number) => setHeight(px), min: 120, max: () => window.innerHeight * 0.7, signal: stop.signal })
    return () => stop.abort()
  }, [float])
  // Caught before the terminal sees it.
  const leave = (e: React.KeyboardEvent<HTMLElement>) => {
    if (!inDialog || phone || e.key !== "F6") return
    e.preventDefault(); e.stopPropagation()
    e.currentTarget.querySelector<HTMLElement>('[aria-label="Hide the terminal"]')?.focus()
  }
  const waits = phone && !online, here = running.find((x) => x.id === at)
  return (
    <section ref={shell} data-slot="dev-terminal" data-float={float || undefined} aria-label="Terminal" onKeyDownCapture={leave}
      className={cn("flex flex-col bg-panel", phone ? cn("relative min-h-0 flex-1", !run && "rounded-xl border border-border") : float
        ? "absolute top-1/2 left-1/2 z-40 h-[22.5rem] max-h-full min-h-40 w-[40rem] max-w-full min-w-80 -translate-x-1/2 -translate-y-1/2 resize overflow-hidden rounded-lg border border-border shadow-2xl"
        : run ? "relative shrink-0 rounded-md border border-border" : "relative shrink-0 border-t border-border")}
      style={phone ? undefined : float ? (pos ? { ...pos, translate: "none" } : undefined) : { height }}>
      {!phone && !float && <div ref={grip} role="separator" aria-orientation="horizontal" aria-label="Resize terminal (arrow keys)" tabIndex={0}
        className="absolute inset-x-0 -top-1 z-10 h-2 cursor-row-resize" />}
      <div onPointerDown={drag} className={cn("flex h-8 shrink-0 items-center gap-2 px-3 text-xs", !phone && "@container/bar", float && "cursor-move touch-none select-none")}>
        {!target ? (
          <DropdownMenu onOpenChange={(o) => { if (o) term.current?.list() }}>
            <DropdownMenuTrigger render={<Button type="button" variant="ghost" size="xs" aria-label={PICKER} disabled={!running.length && (phone || !at)} className="-ml-2 shrink-0 font-medium text-foreground" />}>
              {here ? <span className="flex">{!here.file && <span className="whitespace-pre @max-sm/bar:hidden">Terminal · </span>}<span className="max-w-24 truncate @max-sm/bar:max-w-12 @sm/bar:max-w-48">{here.name}</span></span> : "Terminal"}<ChevronDownIcon className="size-3.5 text-muted-foreground" />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" data-slot="terminal-picker" finalFocus={phone ? undefined : () => screen.current?.querySelector("textarea") ?? true} className="max-h-72 w-max max-w-[min(24rem,var(--available-width))] min-w-44 overflow-y-auto">
              <DropdownMenuRadioGroup value={at} onValueChange={(v) => { if (v !== at) term.current?.attach(v as string) }}>
                {running.map((x) => <DropdownMenuRadioItem key={x.id} value={x.id} closeOnClick className="wrap-anywhere">{x.long}</DropdownMenuRadioItem>)}
              </DropdownMenuRadioGroup>
            </DropdownMenuContent>
          </DropdownMenu>
        ) : <span className="font-medium text-foreground">{run ? "Run" : phone ? "Terminal" : "Shell"}</span>}
        <span data-slot="dev-terminal-state" title={state.text} className={cn("min-w-0 flex-1 truncate", state.on || run?.ended ? "text-muted-foreground" : "text-(--status-amber)")}>{run?.ended ? "Stopped" : state.text}</span>
        {!state.on && !run?.ended && state.text !== "Ended" && !waits && <Button type="button" variant="ghost" size="xs" onClick={() => term.current?.start()}>Refresh</Button>}
        {run?.buttons}
        {!target && <>
          <Button type="button" variant="ghost" size="icon-sm" aria-label="New terminal" title="New terminal" disabled={waits} onClick={() => term.current?.make()}><PlusIcon className="size-3.5" /></Button>
          <Button type="button" variant="ghost" size="icon-sm" aria-label="Stop terminal" title="Stop terminal" disabled={!at || waits} onClick={() => term.current?.stop()}
            className={cn(!phone && "text-destructive hover:text-destructive")}><SquareIcon className={cn("size-3.5", !phone && "fill-current")} /></Button>
        </>}
        {onFloat && <Button type="button" variant="ghost" size="icon-sm" aria-label={float ? "Dock the terminal" : "Float the terminal"} title={float ? "Dock the terminal" : "Float the terminal"} onClick={onFloat}>
          {float ? <PanelBottomIcon className="size-3.5" /> : <PictureInPicture2Icon className="size-3.5" />}
        </Button>}
        {onHide && <Button type="button" variant="ghost" size="icon-sm" aria-label="Hide the terminal" title="Hide the terminal (it keeps running)" onClick={onHide}>
          <XIcon className="size-3.5" />
        </Button>}
      </div>
      {note && <p data-slot="dev-terminal-note" className="px-3 py-2 text-xs text-muted-foreground">{note}</p>}
      <div ref={screen} data-slot="dev-terminal-screen" hidden={!!note} className="min-h-0 flex-1 px-2 pb-2" />
      {phone && (
        <div data-slot="terminal-keys" className="flex shrink-0 flex-wrap gap-1 border-t border-border p-1.5">
          {PHONE_KEYS.map(([k, label, name]) => (
            <Button key={k} type="button" variant="outline" size="xs" disabled={!state.on} aria-label={name} onClick={(e) => term.current?.key(k, e.nativeEvent.timeStamp)}>{label}</Button>
          ))}
        </div>
      )}
      {phone && (
        <Dialog open={copyText !== null} onOpenChange={(o) => { if (!o) setCopyText(null) }}>
          <DialogContent data-slot="terminal-copy" className="max-sm:z-[60] sm:max-w-lg">
            <DialogTitle>Copy from terminal</DialogTitle>
            {copyText ? <>
              <pre tabIndex={0} ref={(el) => { if (el) el.scrollTop = el.scrollHeight }}
                className="max-h-[60dvh] min-w-0 overflow-auto rounded-md border border-border bg-background p-2 font-mono text-xs whitespace-pre select-text">{copyText}</pre>
              <Button type="button" onClick={(e) => void copy(copyText, e.currentTarget)}>Copy all</Button>
            </> : <p className="text-sm text-muted-foreground">Nothing on the screen to copy.</p>}
          </DialogContent>
        </Dialog>
      )}
    </section>
  )
}
