// The windows the bell's rows open: the waiting folder's review window (its items: waiting.tsx) and one notice's window.
// Their own file, loaded once the page is up (bell.tsx).
import * as React from "react"
import { cantKeep } from "./phone-chat.mjs"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog"
import { Textarea } from "@/components/ui/textarea"
import { SETUP_NAMES, WINDOW_ONLY } from "../helpers.mjs"
import { LEVEL, clock, drop, restart, when, type Chat } from "./bell"
import { alertWindow, notices, say, type Notice } from "./say"
import { settings } from "./settings-core"
import { mission, waiting, type Review } from "./waiting"

const drafts = new Map<string, string>() // an answer is kept if the window closes, as the old r.draft
cantKeep.add(() => (waiting.get().queue.some((it) => drafts.get(it.name)?.trim()) ? "the answer you are writing to an item that needs you" : null))

export function BellWindows({ review, setReview, back, ...notice }: { review: Review; setReview: (r: Review) => void; back: () => void; chats: Chat[]; openChat: (id: string) => void }) {
  return (
    <>
      <ReviewWindow at={review} set={setReview} back={() => { setReview(null); back() }} />
      <AlertWindow back={back} {...notice} />
    </>
  )
}

function ReviewWindow({ at, set: setAt, back }: { at: Review; set: (r: Review) => void; back: () => void }) {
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

function AlertWindow({ chats, openChat, back }: { chats: Chat[]; openChat: (id: string) => void; back: () => void }) {
  const open = React.useSyncExternalStore(notices.subscribe, alertWindow.get)
  const last = React.useRef(open) // the window's words stay through its own fade-out
  if (open) last.current = open
  const win = open ?? last.current
  const leave = (toList: boolean) => { alertWindow.close(); if (toList) back() }
  return (
    <Dialog open={!!open} onOpenChange={(o) => { if (!o) alertWindow.close() }}>
      {win && (
        <DialogContent data-slot="alert-window" data-level={win.a.level ?? ""} className="max-sm:z-[62] sm:max-w-md">
          <DialogTitle className="flex items-center gap-2">
            <span aria-hidden className={"size-2 rounded-full " + (LEVEL[win.a.level ?? ""] ?? "bg-muted-foreground")} />
            {win.a.kind}
          </DialogTitle>
          <DialogDescription className="text-sm whitespace-pre-wrap text-foreground">{win.a.txt}</DialogDescription>
          {win.a.setup && <SetupItems a={win.a} />}
          {win.a.steps && (
            <>
              <ol data-slot="alert-steps" className="list-decimal space-y-1 pl-5 text-sm">{win.a.steps.map((s) => <li key={s}><code className="font-mono text-xs select-all">{s}</code></li>)}</ol>
              {win.a.after && <p className="text-sm">{win.a.after}</p>}
            </>
          )}
          {win.a.start && <p className="text-sm"><span className="font-medium">Where to start:</span> {win.a.start}</p>}
          <span data-slot="alert-when" className="text-xs text-muted-foreground">{clock(win.a)} ({when(win.a)})</span>
          <div className="flex items-center gap-2">
            {win.back && <Button variant="outline" size="sm" onClick={() => leave(true)}>Back</Button>}
            <span className="flex-1" />
            {win.a.chat && chats.some((c) => c.id === win.a.chat) && <Button variant="outline" size="sm" onClick={() => { alertWindow.close(); openChat(win.a.chat!) }}>Open chat</Button>}
            {win.a.command && <Button variant="outline" size="sm" onClick={() => { alertWindow.close(); void import("./stop-command").then((m) => m.stopCommand(win.a)) }}>Stop command</Button>}
            {win.a.restart && (window as any).p9?.restartService && <Button variant="outline" size="sm" onClick={() => { alertWindow.close(); restart() }}>Restart P9</Button>}
            <Button variant="outline" size="sm" onClick={() => { drop(win.a); leave(win.back) }}>Dismiss</Button>
          </div>
        </DialogContent>
      )}
    </Dialog>
  )
}
// A remote's missing setup items (the old screen's setupHtml): each with why, and the command to paste there.
function SetupItems({ a }: { a: Notice }) {
  return (
    <div data-slot="alert-setup" className="flex flex-col gap-2 text-sm">
      <p>P9 never runs an admin command by itself. To add an item, paste its command in a terminal on {a.host}; it asks for that computer's password.</p>
      {a.setup!.map((m) => (
        <div key={m.id} className="flex flex-col gap-1">
          <span className="font-medium">{(SETUP_NAMES as Record<string, string>)[m.id] ?? m.id}</span>
          {m.why && <span>{m.why}</span>}
          {WINDOW_ONLY.has(m.id) && <span className="text-xs text-muted-foreground">Nothing is broken on this connection without it.</span>}
          {m.command ? <pre className="overflow-x-auto rounded-md bg-muted px-2 py-1 font-mono text-xs select-all">{m.command}</pre>
            : m.id !== 'node' && <span className="text-xs text-muted-foreground">P9 knows no install command for this computer.</span>}
        </div>
      ))}
    </div>
  )
}
