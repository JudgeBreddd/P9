// A page left open while P9 updated: the files of its build are gone, so a part it had not loaded yet cannot load. It then
// says so, with Reload, which keeps the drafts and the view, and names first what it cannot keep.
import * as React from "react"
import { keepUnsaved, shownChat, stays, writesOut } from "./phone-chat.mjs"

// The build is told by its entry script, named by the content of all it imports: two builds of one version differ too.
const ENTRY = 'script[type="module"][src^="/_astro/"]'
const entry = (page: ParentNode) => page.querySelector(ENTRY)?.getAttribute("src")
let server = "" // the server's build, as last read
/** Whether the server has another build than this page's; not when it does not answer. */
async function otherBuild() {
  try {
    const r = await fetch(location.pathname, { cache: "no-store", signal: AbortSignal.timeout(3000) })
    const now = r.ok && !r.redirected && entry(new DOMParser().parseFromString(await r.text(), "text/html"))
    if (now) server = now
    return !!now && now !== entry(document)
  } catch { return false }
}

// Every field typed in is marked: the net under those whose own code neither keeps nor names the words. The message box and a
// terminal are kept; a ticked box or a chosen colour is no typing.
globalThis.addEventListener?.("input", (e) => (e.target as Element).setAttribute("data-typed", ""), true)
const TYPED = '[data-typed]:not([type=checkbox],[type=radio],[type=range],[type=color],[type=file],[data-slot="composer"] *,.xterm *)'

const wait = (ms: number) => new Promise<null>((r) => setTimeout(r, ms, null))
const sending = () => (writesOut.n || writesOut.going?.() ? ["what is being sent or stopped right now"] : [])
/** Keeps the drafts, and answers what loading the page again would lose, in words. It always answers. */
export async function look(): Promise<string[]> {
  // Asked before too: what goes back in its box while the drafts are written is not in them.
  const before = sending()
  const kept: string[] = await Promise.race([keepUnsaved(), wait(5000)]).catch(() => null) ?? ["your unsent messages (P9 could not keep them)"]
  return [...new Set([...before, ...sending(), ...(writesOut.picked?.() ? ["the mode, model, effort or speed picked for a next message"] : []), ...kept, ...([...document.querySelectorAll<HTMLInputElement>(TYPED)].some((el) => el.value?.trim()) ? ["what you typed on this page"] : [])])]
}

// What was on screen, by name, for the page that comes after this one. A value is taken once its part is really drawn.
const VIEW = "p9-view-back"
const now = new Map<string, unknown>(), back = new Map<string, unknown>()
try { for (const v of Object.entries(JSON.parse(sessionStorage.getItem(VIEW) ?? "{}"))) back.set(...v); sessionStorage.removeItem(VIEW) } catch { /* no storage: nothing was kept */ }
/** React.useState for what is on screen: it comes back after load. name: null keeps nothing. */
export function useBack<T>(name: string | null, first: T | (() => T)) {
  const [v, set] = React.useState<T>(() => name !== null && back.has(name) ? back.get(name) as T : first instanceof Function ? first() : first)
  const was = React.useRef(v)
  React.useLayoutEffect(() => {
    if (name === null) return
    back.delete(name); now.set(name, v)
    if (was.current !== v) { was.current = v; opened = performance.now() }
    return () => { now.delete(name) }
  }, [name, v])
  return [v, set] as const
}

// The page loads by itself only for a part the user just opened and that comes back (useBack), and never over what look does
// not know: a frame, a terminal, an Undo, an open window, a field changed or in use. It tries each build once.
const TRIED = "p9-build-tried", STAY = 'iframe, .xterm, [data-slot="row-note"], :is([role="dialog"], [role="alertdialog"]):not([data-closed]), [data-typed]:not([data-slot="composer"] *)'
let opened = -Infinity // when a view that comes back last changed
const tried = () => { try { return sessionStorage.getItem(TRIED) === server } catch { return true } }
const noted = () => { try { sessionStorage.setItem(TRIED, server); return true } catch { return false } }
/** Whether the page may load the server's build with no press, for the part whose line this is. */
export const mayLoad = (line: Element | null) => !!line?.getClientRects().length && performance.now() - opened < 10_000 && !tried()
  && !document.activeElement?.matches("input, textarea, select, [contenteditable]") && !document.querySelector(STAY) && ![...stays].some((there) => there())

/** What a line that offers the load says: what that loses, in words, whether it is on its way, and that it did not get through. */
export type Load = { lost: string[]; going?: boolean; late?: boolean }
let loading: Promise<Load> | null = null
/** Loads the page again on the same chat and view, unless that loses something not in said: then it answers all of it, in
 * words, to be said beside the button. The page takes no input meanwhile, so nothing is typed or sent that would be cut off.
 * once: with no press, so this build is noted first; not without room for that. */
export const load = (said: string[] = [], once = false) => loading ??= (async () => {
  const at = document.activeElement as HTMLElement | null, store = sessionStorage
  document.body.inert = true
  try {
    const lost = await look()
    try { store.setItem(VIEW, JSON.stringify(Object.fromEntries([...back, ...now]))) } catch { /* no room: the chat comes back, its windows closed */ }
    if (lost.some((what) => !said.includes(what)) || (once && !noted())) return { lost }
    if (/^[0-9a-f-]{36}$/i.test(shownChat.id ?? "")) history.replaceState(history.state, "", "#chat=" + shownChat.id)
    location.reload()
    await wait(30_000)
    window.stop() // still here: a load that came later would cut off what is typed from now on
    return { lost, late: true }
  } finally {
    try { store.removeItem(VIEW) } catch { /* no storage */ }
    document.body.inert = false; at?.focus?.(); loading = null
  }
})()

/** Whether the server has a new build: null when not, else what loading it would lose, in words. */
export const newBuild = async () => (await otherBuild()) ? look() : null
