// A page left open while P9 updated: the files of its build are gone, so a part it had not loaded yet cannot load. It
// then loads the new build once by itself and comes back to the same view, unless that would lose something.
import * as React from "react"
import { keepUnsaved, shownChat, writesOut } from "./phone-chat.mjs"

// The build is told by its entry script, named by the content of all it imports: two builds of one version differ too.
const ENTRY = 'script[type="module"][src^="/_astro/"]'
const entry = (page: ParentNode) => page.querySelector(ENTRY)?.getAttribute("src") ?? null
/** The build the server has now when it is another one than this page's; null when it is the same or did not answer. */
async function otherBuild() {
  try {
    const r = await fetch(location.pathname, { cache: "no-store", signal: AbortSignal.timeout(3000) })
    const now = r.ok && !r.redirected ? entry(new DOMParser().parseFromString(await r.text(), "text/html")) : null
    return now && now !== entry(document) ? now : null
  } catch { return null }
}

// Text typed in a field and still there. What a field's own code keeps or names is told by keepUnsaved; this is the net
// under every other one. The message box and a terminal are kept, so there only a word being typed right now counts.
const typed = new Set<HTMLInputElement | HTMLTextAreaElement>()
let typedAt = 0
globalThis.addEventListener?.("input", (e) => {
  const at = e.target as HTMLElement
  const field = at instanceof HTMLTextAreaElement || (at instanceof HTMLInputElement && !["checkbox", "radio", "range", "color", "file"].includes(at.type))
  if (field || at.isContentEditable) typedAt = Date.now()
  for (const el of typed) if (!el.isConnected) typed.delete(el)
  if (field && !at.closest('[data-slot="composer"], .xterm')) typed.add(at)
}, true)

// Nothing sent for this long: a send's steps (its files, then its words) follow each other well within it.
const QUIET = 300, WAIT = 3000
async function sent() {
  for (let since = Date.now(), end = since + WAIT; Date.now() < end; await new Promise((r) => setTimeout(r, 50))) {
    if (writesOut.n) since = Date.now()
    else if (Date.now() - since >= QUIET) return true
  }
  return false
}
const SENDING = "what is being sent right now"
/** What loading the page again would lose, in words. */
async function left() {
  const going = await sent() ? [] : [SENDING]
  const kept: string[] = await keepUnsaved()
  if (!kept.length && (Date.now() - typedAt < 2000 || [...typed].some((el) => el.isConnected && el.value.trim()))) kept.push("what you typed on this page")
  return [...going, ...kept]
}

// What was on screen, by name, for the page that comes after this one. A value is taken once its part is really drawn.
const VIEW = "p9-view-back", TRIED = "p9-builds-tried"
const read = (key: string) => { try { return JSON.parse(sessionStorage.getItem(key) ?? "null") } catch { return null } }
const now = new Map<string, unknown>(), back = new Map<string, unknown>(Object.entries(typeof sessionStorage === "undefined" ? {} : read(VIEW) ?? {}))
try { sessionStorage.removeItem(VIEW) } catch { /* no storage: nothing was kept */ }
/** React.useState for what is on screen: it comes back after a load by loadNew. name: null keeps nothing. */
export function useBack<T>(name: string | null, first: T | (() => T)) {
  const [v, set] = React.useState<T>(() => name !== null && back.has(name) ? back.get(name) as T : first instanceof Function ? first() : first)
  React.useLayoutEffect(() => {
    if (name === null) return
    back.delete(name); now.set(name, v)
    return () => { now.delete(name) }
  }, [name, v])
  return [v, set] as const
}

// The page takes no input from here until it goes, so nothing is typed or sent that the load would cut off.
function shut() {
  const at = document.activeElement as HTMLElement | null
  document.body.inert = true
  return () => { document.body.inert = false; at?.focus?.() }
}
// Loads the page again on the same chat and view.
function go() {
  try { sessionStorage.setItem(VIEW, JSON.stringify(Object.fromEntries([...back, ...now]))) } catch { /* full: the chat alone comes back */ }
  if (/^[0-9a-f-]{36}$/i.test(shownChat.id ?? "")) history.replaceState(history.state, "", "#chat=" + shownChat.id)
  location.reload()
  return new Promise<never>(() => {}) // the page is going: nothing is drawn in between
}
/** The user's own Reload: what it loses was said beside it. */
export async function loadNew() { shut(); await keepUnsaved(); return go() }

let looking: Promise<string[] | null> | null = null
/** Loads the new build when the server has one, by itself at most once for each. Answers null when there is none, else
 * what stopped it, in words (none: this one was loaded by itself before): then only the user loads it (loadNew). */
export const newBuild = () => looking ??= (async () => {
  const build = await otherBuild(), tried: string[] = read(TRIED) ?? []
  if (!build) return null
  if (tried.includes(build)) return []
  const lost = await left()
  if (lost.length) return lost
  // The last look, with nothing to come after it: no wait between it and the load.
  const unshut = shut(), more: string[] = await keepUnsaved()
  if (writesOut.n) more.push(SENDING)
  // Not written down, it could come again and again: then the user is asked.
  if (!more.length) try { sessionStorage.setItem(TRIED, JSON.stringify([...tried, build])); return go() } catch { /* asked below */ }
  unshut()
  return more
})().finally(() => { looking = null })
// Every part's failed load, also one that is not drawn by lazy.tsx (a terminal, Bento's board).
globalThis.addEventListener?.("vite:preloadError", () => void newBuild())
