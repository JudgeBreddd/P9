// A web page beside the chat (SECURITY.md § Web pages): the card an agent's offer is, and the side panel's tab. The page is the
// desktop's own locked view laid over the area (apps/desktop/web-page.mjs, p9:web-page). It loads on the user's click only:
// a tab kept over a window reload, or whose page another web tab replaced, says so and has a Load button. One page is live at a time.
import * as React from "react"

import { Button } from "@/components/ui/button"
import { pageUrl, previewUrl } from "../../../../packages/protocol/index.mjs"
import { placeOf, watchPlace } from "./over-view"
import { LOCAL, panelTabs } from "./panel-tabs.mjs"
import { openTab } from "./phone-chat.mjs"

type State = "loading" | "open" | "home" | "certificate" | "failed" | "address"
type Said = "popup" | "download" | "address"
type Msg = { n: number; url: string; state?: State; said?: Said }
type Bridge = { preview?: unknown; webPage?: (p: object) => Promise<{ n?: number | null; error?: State } | undefined>; onWebPage?: (fn: (m: Msg) => void) => void; openLink?: (url: string) => Promise<unknown> }
const p9 = () => (window as unknown as { p9?: Bridge }).p9

const WHY: Partial<Record<State, string>> = {
  home: "Not opened: this address leads to this computer or your home network.",
  certificate: "Not opened: the site’s certificate is not valid, so it may not be the site it says it is.",
  failed: "The page did not load.",
  address: "Not opened: only https addresses open here.",
}
const SAID: Record<Said, string> = {
  popup: "The page tried to open another window. That is blocked here.",
  download: "The page tried to download a file. That is blocked here.",
  address: "The page tried to go to an address that does not open here: only plain https ones do.",
}

type Tab = { chat: string; id: string; url: string; name?: string; n?: number }
type Live = { chat: string; id: string; n: number | null; url: string; state: State; said?: Said }
let live: Live | null = null, opened = 0, last: Msg | null = null
const heard = new Set<() => void>()
const set = (v: Live | null) => { live = v; for (const fn of heard) fn() }
const hear = (m: Msg) => { last = m; if (live && live.n === m.n) set({ ...live, url: m.url, state: m.state ?? live.state, said: m.state === "open" ? undefined : m.said ?? live.said }) }
p9()?.onWebPage?.(hear)
panelTabs.subscribe(() => { if (live && !panelTabs.of(live.chat).tabs.some((t: { id: string }) => t.id === live!.id)) { set(null); void p9()?.webPage?.({ end: true }).catch(() => {}) } })

function load(tab: Tab, url: string) {
  const mine: Live = { chat: tab.chat, id: tab.id, n: null, url, state: "loading" }
  set(mine)
  p9()!.webPage!({ open: url }).catch(() => ({ error: "failed" as State, n: null })).then((a) => {
    if (live !== mine) return // closed, or another page opened meanwhile
    set({ ...mine, n: a?.n ?? null, state: a?.error ?? "loading" })
    if (last && last.n === live?.n) hear(last) // it was quicker than the answer
  })
}

/** The whole address, wrapped and never cut, the site's name standing out: xn-- for a name in another alphabet. In the tab
 * (scrolls) what follows the name of a long one scrolls by itself: the name must show to its end, which is what tells whose site it is. */
function Address({ url, scrolls }: { url: string; scrolls?: boolean }) {
  const at = new URL(url), start = at.protocol.length + 2
  return <code data-slot="web-address" className="block text-xs break-all text-muted-foreground">{url.slice(0, start)}<b className="font-semibold text-foreground">{at.host}</b><span key={url} className={scrolls && url.length > 160 ? "next-scroll block max-h-16 overflow-y-auto" : undefined}>{url.slice(start + at.host.length)}</span></code>
}

export function WebTab({ tab, openLink }: { tab: Tab; openLink: (url: string) => void }) {
  const now = React.useSyncExternalStore((fn) => { heard.add(fn); return () => heard.delete(fn) }, () => live)
  const mine = now && now.chat === tab.chat && now.id === tab.id ? now : null
  const area = React.useRef<HTMLDivElement>(null), can = !!p9()?.webPage
  // n: the click that opened it; each click loads once.
  React.useEffect(() => { if (can && (tab.n ?? 0) > opened) { opened = tab.n!; load(tab, tab.url) } }, [tab.n]) // eslint-disable-line react-hooks/exhaustive-deps
  const n = mine?.n, shows = mine?.state === "open"
  React.useEffect(() => {
    const el = area.current, ask = p9()?.webPage
    if (!el || !ask || !n || !shows) return
    let sent = ""
    const stop = watchPlace(el, () => {
      const at = placeOf(el), key = JSON.stringify(at)
      if (key === sent) return
      sent = key
      void ask({ n, ...at }).catch(() => {})
    })
    return () => { stop(); void ask({ n, visible: false }).catch(() => {}) }
  }, [n, shows])
  const url = mine?.url ?? tab.url, state = mine?.state, site = new URL(url).hostname
  // The tab is named after the site the page is on now. Only the name is kept: Load opens the address the user clicked.
  React.useEffect(() => { if (site !== tab.name) panelTabs.show(tab.chat, { id: tab.id, name: site }) }, [site, tab.name, tab.chat, tab.id])
  return (
    <div data-slot="web-tab" data-state={state ?? "idle"} className="flex h-full min-h-0 flex-col">
      <div className="shrink-0 px-3 pt-2.5"><Address url={url} scrolls /></div>
      <div className="flex shrink-0 justify-end gap-1 px-3 py-1">
        {shows && <Button variant="ghost" size="xs" onClick={() => void p9()?.webPage?.({ n, go: "back" }).catch(() => {})}>Back</Button>}
        {mine && state !== "loading" && <Button variant="ghost" size="xs" onClick={() => load(tab, url)}>Reload</Button>}
        <Button variant="ghost" size="xs" onClick={() => openLink(url)}>Open in browser</Button>
      </div>
      {mine?.said && <p role="status" data-slot="web-said" className="px-3 pb-1.5 text-xs text-muted-foreground">{SAID[mine.said]} Open in browser has no such limit.</p>}
      <div ref={area} data-slot="web-area" className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 border-t border-border bg-background p-6 text-center text-sm text-muted-foreground">
        {!can ? <p>Web pages open here in the P9 desktop app.</p>
          : !mine ? <><p>This page is not loaded.</p><Button size="sm" onClick={() => load(tab, tab.url)}>Load</Button></>
          : state === "loading" ? <p role="status">Loading…</p>
          : state !== "open" ? <p role="alert">{WHY[state!]}</p> : null}
      </div>
    </div>
  )
}

/** Whose localhost an offer in this chat is: host, the machine P9 runs on ('' for this computer, null not known yet); far, the
 * machine the chat is on when that is another one, whose localhost P9 here does not reach. */
export type LocalAt = { host: string | null; far: string }

/** A page an agent offers (a ```web-page block), on the web or on the localhost of the machine P9 runs on: its whole address and what opens it. Nothing is fetched or looked up for it.
 * local: left out in text that is not this chat's (GitHub's), where no page on localhost is offered. */
export function WebOffer({ text, local: at }: { text: string; local?: LocalAt }) {
  const [room, setRoom] = React.useState(true)
  const url = (pageUrl(text.trim()) ?? previewUrl(text.trim())?.url)?.href, local = !!url && LOCAL.test(url)
  if (!url || (local && !at)) return <p data-slot="web-offer" className="my-2 text-xs text-muted-foreground">An offered web page was left out: its address is neither a plain https one nor on this chat’s localhost.</p>
  const here = (e: React.MouseEvent) => { if (e.isTrusted) setRoom(!dispatchEvent(new CustomEvent("p9-web-open", { detail: url, cancelable: true }))) }
  const out = (e: React.MouseEvent) => { if (e.isTrusted) void Promise.resolve().then(() => (p9()?.openLink ?? openTab)(url)).catch(() => {}) }
  return (
    <div data-slot="web-offer" data-no-quote className="my-2 grid gap-2 rounded-lg bg-muted/40 p-3">
      <Address url={url} />
      {local && (at!.far || at!.host !== null) && <p data-slot="web-offer-host" className="text-xs text-muted-foreground">On {at!.far || at!.host || "this computer"}</p>}
      <div className="flex flex-wrap items-center gap-2">
        {!!(local ? p9()?.preview && !at!.far : p9()?.webPage) && <Button size="sm" variant="secondary" onClick={here}>Open here</Button>}
        {/* This computer's browser would open its own localhost, not the one of the machine P9 runs on. */}
        {!local && <Button size="sm" variant="ghost" onClick={out}>Open in browser</Button>}
        {local && (at!.far || !p9()?.preview) && <span className="text-xs text-muted-foreground">{at!.far ? `Opens in the P9 desktop app on ${at!.far}.` : "Opens in the P9 desktop app."}</span>}
        <span role="status" className="text-xs text-muted-foreground">{room ? "" : "No room beside the chat. Make the window wider or leave split view."}</span>
      </div>
    </div>
  )
}
