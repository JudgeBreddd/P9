// The waiting folder's items; their review window is review-window.tsx. Items there at the first read, and items skipped, are
// quiet: the bell lists them as "N items in waiting/"; the rest are "N items need you". Save & Continue writes the answer
// through the daemon's /mission/answer, as the old answerLive; Skip quiets the item and moves on.
import { say } from "./say"
import { phoneRequest } from "./phone-chat.mjs"

export type Item = { name: string; title: string; project: string; age: string; hash: string; content: string }
type State = { queue: Item[]; dir: string | null; quiet: Set<string>; seen: boolean }
let state: State = { queue: [], dir: null, quiet: new Set(), seen: false }
const listeners = new Set<() => void>()
const set = (s: Partial<State>) => { state = { ...state, ...s }; listeners.forEach((fn) => fn()) }
const p9 = () => (window as any).p9
// A phone's /next has no desktop bridge: it reads and answers through the daemon's phone routes (k9-board PHONE_ROUTES).
export const mission = (action: "overview" | "answer", body?: object): Promise<any> => p9()?.mission ? p9().mission(action, body)
  : !document.querySelector('meta[name="p9-remote"]') ? Promise.resolve(null)
  : action === "overview" ? phoneRequest("GET", "/mission") : phoneRequest("POST", "/mission/answer", body)

// ponytail: the queue rides on the whole Mission overview, read every 20 s while the page is shown (the old screen
// read it on Mission's own poll); a queue-only route would be lighter.
async function load() {
  const r = await mission("overview").catch(() => null)
  if (r?.status !== 200) return
  const queue: Item[] = r.body.queue ?? []
  const quiet = state.seen ? state.quiet : new Set(queue.map((q) => q.name))
  // An item new since the last read gets one notice (as the old screen's notice for a new item), its row staying in the bell.
  const had = new Set(state.queue.map((q) => q.name)), fresh = state.seen ? queue.filter((q) => !had.has(q.name)).length : 0
  set({ queue, dir: r.body.waiting?.split("/").pop() ?? null, quiet, seen: true })
  if (fresh) say({ kind: "waiting", txt: fresh === 1 ? "1 item needs you" : fresh + " items need you" }, true)
}
let polling = false
function poll() {
  if (polling) return
  polling = true
  load()
  setInterval(() => { if (!document.hidden) load() }, 20000)
}
export const waiting = {
  get: () => state,
  subscribe: (fn: () => void) => { poll(); listeners.add(fn); return () => void listeners.delete(fn) },
  skip: (name: string) => set({ quiet: new Set([...state.quiet, name]) }),
  reload: load,
}

// What the window shows: the list (name null) or one item, kept by its file name so an item arriving before it does not
// move the window; back returns to the Notification Center.
export type Review = { name: string | null; back: boolean } | null
