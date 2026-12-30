// A page left open while P9 updated: the files of its build are gone, so a part it had not loaded yet cannot load. It then
// says so, with Reload, which keeps the drafts, the picks and the view, and names first what it cannot keep.
import * as React from "react"
import { keepUnsaved, shownChat, writesOut } from "./phone-chat.mjs"

// The build is told by its entry script, named by the content of all it imports: two builds of one version differ too.
const ENTRY = 'script[type="module"][src^="/_astro/"]'
const entry = (page: ParentNode) => page.querySelector(ENTRY)?.getAttribute("src")
/** Whether the server has another build than this page's; not when it does not answer. */
async function otherBuild() {
  try {
    const r = await fetch(location.pathname, { cache: "no-store", signal: AbortSignal.timeout(3000) })
    const now = r.ok && !r.redirected && entry(new DOMParser().parseFromString(await r.text(), "text/html"))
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
async function look(): Promise<string[]> {
  // Asked before too: what goes back in its box while the drafts are written is not in them.
  const before = sending()
  const kept: string[] = await Promise.race([keepUnsaved(), wait(5000)]).catch(() => null) ?? ["your unsent messages (P9 could not keep them)"]
  return [...new Set([...before, ...sending(), ...kept, ...([...document.querySelectorAll<HTMLInputElement>(TYPED)].some((el) => el.value?.trim()) ? ["what you typed on this page"] : [])])]
}

// What was on screen, by name, for the page that comes after this one. A value is taken once its part is really drawn.
const VIEW = "p9-view-back", PICKS = "p9-picks-back" // PICKS: read by live-store.mjs
const now = new Map<string, unknown>(), back = new Map<string, unknown>()
try { for (const v of Object.entries(JSON.parse(sessionStorage.getItem(VIEW) ?? "{}"))) back.set(...v); sessionStorage.removeItem(VIEW) } catch { /* no storage: nothing was kept */ }
/** React.useState for what is on screen: it comes back after load. name: null keeps nothing. */
export function useBack<T>(name: string | null, first: T | (() => T)) {
  const [v, set] = React.useState<T>(() => name !== null && back.has(name) ? back.get(name) as T : first instanceof Function ? first() : first)
  React.useLayoutEffect(() => {
    if (name === null) return
    back.delete(name); now.set(name, v)
    return () => { now.delete(name) }
  }, [name, v])
  return [v, set] as const
}

/** The load on its way, and whether one before it did not get through (the lines say both). */
export let loading: Promise<string[]> | null = null, late = false
/** Loads the page again on the same chat and view, unless that loses something not in said: then it answers all of it, in
 * words, to be said beside the button. The page takes no input meanwhile, so nothing is typed or sent that would be cut off. */
export const load = (said: string[] = []) => loading ??= (async () => {
  const at = document.activeElement as HTMLElement | null, store = sessionStorage
  document.body.inert = true
  try {
    const lost = await look()
    try {
      store.setItem(PICKS, JSON.stringify(writesOut.picksNow?.() ?? {}))
      store.setItem(VIEW, JSON.stringify(Object.fromEntries([...back, ...now])))
    } catch { lost.push("the mode, model, effort or speed picked for a next message") }
    if (lost.some((what) => !said.includes(what))) return lost
    if (/^[0-9a-f-]{36}$/i.test(shownChat.id ?? "")) history.replaceState(history.state, "", "#chat=" + shownChat.id)
    location.reload()
    await wait(30_000)
    late = true
    window.stop() // still here: a load that came later would cut off what is typed from now on
    return lost
  } finally {
    for (const key of [PICKS, VIEW]) try { store.removeItem(key) } catch { /* no storage */ }
    document.body.inert = false; at?.focus?.(); loading = null
  }
})()

/** Whether the server has a new build: null when not, else what loading it would lose, in words. */
export const newBuild = async () => (await otherBuild()) ? look() : null
/** After an update the user started here: loads the new build when nothing is lost. show draws the line: with what is lost, or
 * while it loads. Once a load did not get through, only the user's press tries again. */
export async function loadUpdate(show: (lost: string[]) => void) {
  const lost = await look()
  if (lost.length || late) return show(lost)
  const going = load()
  show([])
  show(await going)
}
