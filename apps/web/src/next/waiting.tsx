// The waiting folder's items and their review window. Items there at the first read, and items skipped, are
// quiet: the bell lists them as "N items in waiting/"; the rest are "N items need you". Save & Continue writes the answer
// through the daemon's /mission/answer, as the old answerLive; Skip quiets the item and moves on.
import * as React from "react"
import { cantKeep } from "./phone-chat.mjs"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog"
import { Textarea } from "@/components/ui/textarea"
import { say } from "./say"
import { settings } from "./settings-core"
import { phoneRequest } from "./phone-chat.mjs"

export type Item = { name: string; title: string; project: string; age: string; hash: string; content: string }
type State = { queue: Item[]; dir: string | null; quiet: Set<string>; seen: boolean }
let state: State = { queue: [], dir: null, quiet: new Set(), seen: false }
const listeners = new Set<() => void>()
const set = (s: Partial<State>) => { state = { ...state, ...s }; listeners.forEach((fn) => fn()) }
const p9 = () => (window as any).p9
// A phone's /next has no desktop bridge: it reads and answers through the daemon's phone routes (k9-board PHONE_ROUTES).
const mission = (action: "overview" | "answer", body?: object): Promise<any> => p9()?.mission ? p9().mission(action, body)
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
const drafts = new Map<string, string>() // an answer is kept if the window closes, as the old r.draft
cantKeep.add(() => (waiting.get().queue.some((it) => drafts.get(it.name)?.trim()) ? "the answer you are writing to an item that needs you" : null))

export function ReviewWindow({ at, set: setAt, back }: { at: Review; set: (r: Review) => void; back: () => void }) {
  const { queue, dir } = React.useSyncExternalStore(waiting.subscribe, waiting.get)
  const [, redraw] = React.useReducer((n: number) => n + 1, 0)
  const name = React.useSyncExternalStore(settings.subscribe, settings.get)?.name // Settings' Your name, as the old needsLabel
  const folder = dir ?? "waiting"
  const open = !!at && queue.length > 0
  // An emptied queue ends the window, so a later item only reaches the bell.
  React.useEffect(() => { if (at && !queue.length) setAt(null) }, [at, queue.length, setAt])
  const found = at?.name == null ? -1 : queue.findIndex((q) => q.name === at.name)
  const i = found < 0 ? null : found
  const it = i == null ? null : queue[i]
  // Skip moves to the item after this one, closing after the last.
  const next = () => setAt(queue[i! + 1] ? { ...at!, name: queue[i! + 1].name } : null)
  const save = async () => {
    if (!it) return
    const answer = (drafts.get(it.name) ?? "").split("\n").map((l) => l.trim()).filter(Boolean).join(" ")
    const file = folder + "/" + it.name
    if (!answer) return say({ kind: "not saved", txt: "Write an answer first.", level: "warn" }, true)
    const res = await mission("answer", { name: it.name, hash: it.hash, answer }).catch(() => ({ status: 503, body: { error: "daemon-unavailable" } }))
    if (res.status === 200) {
      say({ kind: "saved", txt: "Answer saved to " + file, level: "ok" }, true)
      drafts.delete(it.name)
      await waiting.reload()
      const left = waiting.get().queue // the saved item has left: what followed it is in its place, else the last one
      return setAt(left.length ? { ...at!, name: left[Math.min(i!, left.length - 1)].name } : null)
    }
    else if (res.body?.error === "no-empty-answer-line") say({ kind: "not saved", txt: file + " has no empty answer line (A. or Answer:), so P9 cannot write your answer. Ask an agent to add one; your answer is still here.", level: "bad" }, true)
    else if (res.status === 409) say({ kind: "not saved", txt: file + " changed on disk since you opened it. Reloaded it; your answer is still here.", level: "warn" }, true)
    else say({ kind: "not saved", txt: "Could not save to " + file + ": " + (res.body?.error ?? res.status) + ". Your answer is still here.", level: "bad" }, true)
    await waiting.reload()
  }
  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) setAt(null) }}>
        <DialogContent data-slot="review-window" className="sm:max-w-xl">
          {!it ? (
            <>
              <DialogTitle>{queue.length === 1 ? "1 item needs you" : queue.length + " items need you"}</DialogTitle>
              <ul className="-mx-2 flex max-h-[60vh] flex-col gap-0.5 overflow-y-auto">
                {queue.map((q) => (
                  <li key={q.name}>
                    <Button variant="ghost" data-slot="review-row" className="h-auto w-full flex-col items-start gap-0 px-2 py-1.5 text-left" onClick={() => setAt({ ...at!, name: q.name })}>
                      <span className="text-[13px] font-medium">{q.title}</span>
                      <span className="w-full truncate text-[12px] font-normal text-muted-foreground">
                        {[q.project, q.age, drafts.get(q.name)?.trim() && "draft"].filter(Boolean).join(" · ")}
                      </span>
                    </Button>
                  </li>
                ))}
              </ul>
              {at?.back && <div className="flex"><Button variant="outline" size="sm" onClick={back}>Back</Button></div>}
            </>
          ) : (
            <>
              <DialogTitle>{`${i! + 1} of ${queue.length}` + (it.project ? ` · ${it.project}` : "")}</DialogTitle>
              <DialogDescription className="flex flex-col gap-1 text-foreground">
                <span className="text-[12px] text-muted-foreground">{name ? "needs " + name : "needs you"} · {it.age}</span>
                <span className="text-[13px]">{it.title}</span>
              </DialogDescription>
              <div className="flex min-h-0 flex-col gap-1 rounded-lg border p-2" aria-label={folder + "/" + it.name}>
                <span className="font-mono text-[11px] text-muted-foreground">{folder + "/" + it.name}</span>
                <pre data-slot="review-file" className="max-h-56 overflow-y-auto text-[12px] whitespace-pre-wrap">{it.content}</pre>
              </div>
              <label className="flex flex-col gap-1 text-[12px] text-muted-foreground">
                Your answer
                <Textarea key={it.name} data-slot="review-answer" defaultValue={drafts.get(it.name) ?? ""} placeholder="Write your answer. It is kept if you close this."
                  onChange={(e) => { drafts.set(it.name, e.target.value); redraw() }} />
              </label>
              <div className="flex items-center gap-2">
                {at!.back && <Button variant="outline" size="sm" onClick={back}>Back</Button>}
                <span className="flex-1 text-[12px] text-muted-foreground">Saved answers go to {folder}/</span>
                <Button variant="outline" size="sm" data-slot="review-skip" onClick={() => { waiting.skip(it.name); next() }}>Skip</Button>
                <Button size="sm" data-slot="review-save" onClick={save}>Save &amp; Continue</Button>
              </div>
            </>
          )}
        </DialogContent>
    </Dialog>
  )
}
