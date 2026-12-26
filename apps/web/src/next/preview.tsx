// A macro's preview address, as a tab of the side panel or, without room for that, as a card: shown by the desktop's own view
// laid over the area (apps/desktop/preview-ipc.mjs, p9:preview). Like the old panel's, the view draws above the
// page, so it steps aside while a dialog is open or a menu, popover or toast reaches over it. Loaded on first open.
// A tab's page lives as long as the tab: behind another tab, chat or page it is only hidden, so a sign-in or a half-filled
// form in it stays. There is one live page; another preview replaces it.
import * as React from "react"

import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Panel } from "@/components/ui/panel"
import { previewUrl } from "../../../../packages/protocol/index.mjs"
import { PREVIEW_WHY } from "../macro-rules.mjs"
import { placeOf, watchPlace } from "./over-view"
import { panelTabs } from "./panel-tabs.mjs"

export type PreviewAt = { url: string; name: string }
type Ask = { url: string | null } | { visible: boolean; url?: string; x?: number; y?: number; width?: number; height?: number; reload?: boolean; macro?: boolean; on?: string | null }
const bridge = () => (window as unknown as { p9?: { preview?: (p: Ask) => Promise<Answer> } }).p9?.preview

// on: the machine its page was last opened on (panelTabs.openedOn).
type Tab = { chat: string; id: string; n?: number; on?: string }
type Answer = { error?: string; on?: string } | undefined
const end = () => void bridge()?.({ url: null }).catch(() => {})
// held: the tab whose page is live, shown or hidden. opened: the newest opening that has loaded; a tab only shown again
// carries an older one (or none, after a window reload), and its page is not loaded over.
let held: Tab | null = null, opened = 0
const kept = (tab: Tab): Tab | undefined => panelTabs.of(tab.chat).tabs.find((t: { id: string }) => t.id === tab.id)
const drop = () => { if (held && !kept(held)) { held = null; end() } }
panelTabs.subscribe(drop)
// Tabs whose page is still being opened: one shown again meanwhile waits for that answer, which says its machine.
const opening = new Map<string, Promise<Answer>>()

/** tab: the side panel's tab it is drawn in; without one, the card, whose page ends with it. */
function usePreview(at: { url: string }, tab?: Tab) {
  const area = React.useRef<HTMLDivElement>(null)
  const [error, setError] = React.useState<string | null>(null)
  const [reloads, setReloads] = React.useState(0)
  const ask = bridge()
  React.useEffect(() => {
    const el = area.current
    if (!ask || !el || error) return
    // The first ask after opening, or after Reload, loads the page; any other loads it only if it is not the live one.
    // macro: the page is a macro's, not an address typed or offered. on: the machine it was opened on, once known;
    // null for a tab that comes back by itself without one.
    const macro = !tab || !/^preview:https?:/.test(tab.id)
    let sent = "", live = true, reload = !tab || reloads > 0 || (tab.n ?? 0) > opened
    let on: string | null | undefined, stop = () => {}
    const key0 = tab ? tab.chat + " " + tab.id : "", first = reload ? undefined : opening.get(key0)
    const start = () => { on = reload ? undefined : kept(tab!)?.on ?? null; stop = watchPlace(el, () => {
      const { visible, ...where } = placeOf(el)
      const p: Ask = visible ? { visible, url: at.url, macro, ...where, ...(reload && { reload }) } : { visible }
      const key = JSON.stringify(p)
      if (key === sent) return // a redraw that moved nothing asks nothing
      sent = reload ? "" : key
      const loads = reload, was = held
      if (visible) { reload = false; held = tab ?? null; opened = Math.max(opened, tab?.n ?? 0) }
      const answer: Promise<Answer> = ask(visible && on !== undefined ? { ...p, on } : p).then((a) => a, () => ({ error: "preview-url-refused" })).then((a: Answer) => {
        if (opening.get(key0) === answer) opening.delete(key0)
        if (a?.on !== undefined) on = a.on
        if (tab && a?.on !== undefined) panelTabs.openedOn(tab.chat, tab.id, a.on)
        // Refused, so the live page is still the one of the tab that had it.
        if (tab && a?.error === "preview-moved" && held === tab) { held = was; drop() }
        if (live && a?.error) setError(a.error)
        return a
      })
      if (tab && visible && loads) opening.set(key0, answer)
    }) }
    if (first) void first.then((a) => { if (live) { if (a?.error) setError(a.error); else start() } })
    else start()
    return () => {
      live = false; stop()
      if (!tab || held) void ask({ visible: false }).catch(() => {}) // a closed tab's page has already ended
    }
  }, [ask, at.url, error, reloads]) // eslint-disable-line react-hooks/exhaustive-deps
  // Closing the card (or leaving the page) ends the view, its storage and its connections; a tab's ends with the tab, above.
  React.useEffect(() => tab ? undefined : end, []) // eslint-disable-line react-hooks/exhaustive-deps
  const note = (!ask || error) && (
    <p data-slot="preview-note" className="max-w-60 px-3 text-center text-xs text-muted-foreground">
      {!ask ? "The preview opens in the P9 desktop app." : PREVIEW_WHY[error as keyof typeof PREVIEW_WHY] ?? PREVIEW_WHY["daemon-unavailable"]}
    </p>
  )
  return { area, note, again: () => { setError(null); setReloads((n) => n + 1) } }
}

/** The page at full height, in the side panel. host: the remote P9 the address is on. browse: opens it in the browser; left out where the address is another machine's. */
export function PreviewTab({ url, tab, host, browse }: { url: string; tab: Tab; host?: string | null; browse?: () => void }) {
  const { area, note, again } = usePreview({ url }, tab)
  return (
    <div data-slot="preview-tab" className="flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 items-center gap-1 px-3 py-1.5">
        <code className="min-w-0 flex-1 truncate text-xs text-muted-foreground" title={url}>{url}{host && <span data-slot="preview-host" className="font-sans"> on {host}</span>}</code>
        {bridge() && <Button variant="ghost" size="xs" data-slot="preview-reload" onClick={again}>Reload</Button>}
        {browse && <Button variant="ghost" size="xs" onClick={browse}>Open in browser</Button>}
      </div>
      <div ref={area} data-slot="preview-area" className="flex min-h-0 flex-1 items-center justify-center border-t border-border bg-background">{note}</div>
    </div>
  )
}

/** What was typed as the address it opens: a port alone, or an address with or without http://. Null: not on localhost. */
function typed(text: string): string | null {
  const s = text.trim(), port = /^:?(\d+(?:[/?#].*)?)$/.exec(s)?.[1]
  return previewUrl(port ? "http://localhost:" + port : /^[a-z][a-z\d+.-]*:\/\//i.test(s) ? s : "http://" + s)?.url.href ?? null
}

/** The tab where the user types an address on localhost. host: the remote P9's name; its localhost is the one meant. */
export function LocalAddress({ host, pick }: { host?: string | null; pick: (url: string) => void }) {
  const [text, setText] = React.useState(""), [bad, setBad] = React.useState(false)
  return (
    <form data-slot="local-address" className="grid gap-2 p-3" onSubmit={(e) => { e.preventDefault(); const url = typed(text); if (url) pick(url); else setBad(true) }}>
      <label htmlFor="local-address" className="text-xs text-muted-foreground">Port or address on {host || "this computer"}</label>
      <div className="flex items-center gap-2">
        <Input id="local-address" autoFocus autoComplete="off" spellCheck={false} placeholder="localhost:5173" value={text} aria-invalid={bad || undefined} aria-describedby={bad ? "local-address-why" : undefined} onChange={(e) => { setText(e.target.value); setBad(false) }} />
        <Button type="submit" size="sm">Open</Button>
      </div>
      {bad && <p id="local-address-why" role="alert" className="text-xs text-destructive">Only a page on localhost, 127.0.0.1 or [::1] opens here.</p>}
    </form>
  )
}

export function PreviewPanel({ at, onClose, className }: { at: PreviewAt; onClose: () => void; className?: string }) {
  const { area, note, again } = usePreview(at)
  return (
    <Panel
      data-slot="preview-panel"
      title={"Preview · " + at.name}
      onClose={onClose}
      className={className}
      actions={<Button variant="ghost" size="xs" data-slot="preview-reload" onClick={again}>Reload</Button>}
    >
      <code className="truncate px-3 pb-1.5 text-xs text-muted-foreground" title={at.url}>{at.url}</code>
      <div ref={area} data-slot="preview-area" className="mx-3 mb-3 flex h-[min(56vh,460px)] items-center justify-center rounded-lg border border-border bg-background">
        {note}
      </div>
    </Panel>
  )
}
