// The bell and the Notification Center: chats that need
// you, the waiting folder's items (waiting.tsx), chats that finished off screen (the unseen mark), then the Set up row while a setup check fails, then notices kept from say() until dismissed. Ctrl+Shift+N
// opens and shuts it, as the old palette's key. A finished or failed chat's x clears its unseen mark, so the side bar's
// too; Dismiss all does that for each of them and for the kept notices, and leaves what is still true (a remote's missing
// setup too, which has its own x). A finished worker under a front chat has no row, since that chat reports it; a failed one
// has, and one under an archived chat, which is told nothing. A chat row opens that chat in Chat focus; a notice row opens its
// one-notice window (the old kind 'alert'), whose Back and Dismiss return here. A notice says how long ago it happened
// (its clock time on hover); one that asks for a restart of P9 has a Restart P9 button where this window can restart it.
import * as React from "react"
import { BellIcon, XIcon } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog"
import { alertWindow, notices, say, type Notice } from "./say"
import { ReviewWindow, waiting, type Review } from "./waiting"
import { openSetup, useSetupRow } from "./setup-open"
import { setupApply } from "./remote-notices"
import { SETUP_NAMES, WINDOW_ONLY } from "../helpers.mjs"
import { ago } from "./live-store.mjs"
import { serviceNote } from "./service-note.mjs"
import { keyText } from "./keys.mjs"
import { lazy } from "./lazy"

const JoinNotice = lazy(() => import("./join-machine"), "JoinNotice")

type Chat = { id: string; title: string; agent: string; state: string; unseen?: string | null; front?: boolean; archived?: boolean; parentId?: string | null }
const LEVEL: Record<string, string> = { ok: "bg-success", warn: "bg-status-interrupted", bad: "bg-destructive" }
const when = (a: Notice) => { const t = ago(a.at); return t === "now" ? "just now" : t + " ago" }
// A remote's setup notice dismissed stays dismissed for those commands (helpers.mjs setupStep), as on the old screen.
const drop = (a: Notice) => { notices.dismiss(a); if (a.kind === "remote setup" && a.host) setupApply(a.host, { type: "dismiss", setup: a.setup }) }
const clock = (a: Notice) => (a.at ? new Date(a.at).toLocaleString() : "")
const p9 = () => (window as any).p9
// The Settings Maintenance restart (serviceNote): main asks first and answers once the new P9 answers.
// Why one failed is in words that load once the page is up (Bell), or at a click before that. The restart never waits for
// them: a failed one gives them two seconds, then says its error's own code.
let words: Record<string, string[]> | undefined
const loadWords = () => import("../wiz-err.mjs").then((m) => { words = m.WIZ_ERR }, () => {})
export const restart = async () => {
  const load = words ? null : loadWords()
  const r = await p9().restartService().catch(() => ({ error: "restart-failed" }))
  if (load && r.error) await Promise.race([load, new Promise((done) => setTimeout(done, 2000))])
  const note = serviceNote(r, false, words)
  if (note) say(note, true)
}

export function Bell({ chats, open: openChat, clear, cmds }: { chats: Chat[]; open: (id: string) => void; clear: (id: string) => void; cmds?: { set: (group: string, entries: unknown[]) => void } }) {
  const [shown, setShown] = React.useState(false)
  const kept = React.useSyncExternalStore(notices.subscribe, notices.get)
  const open = React.useSyncExternalStore(notices.subscribe, alertWindow.get)
  const last = React.useRef(open) // the window's words stay through its own fade-out
  if (open) last.current = open
  const win = open ?? last.current
  const leave = (back: boolean) => { alertWindow.close(); if (back) setShown(true) }
  const q = React.useSyncExternalStore(waiting.subscribe, waiting.get)
  const [review, setReview] = React.useState<Review>(null)
  const needs = chats.filter((c) => c.state === "needs-review").map((c) => ({ c, title: `${c.agent} needs you` }))
  // The waiting folder's rows, between the chats that need you and the finished ones, as the old cardList.
  const fresh = q.queue.filter((x) => !q.quiet.has(x.name)), old = q.queue.length - fresh.length, folder = (q.dir ?? "waiting") + "/"
  const items = [
    ...(fresh.length ? [{ key: "reviews", title: fresh.length === 1 ? "1 item needs you" : fresh.length + " items need you",
      sub: folder + (fresh[0].project ? " · " + fresh[0].project : ""), at: fresh.length === 1 ? fresh[0].name : null }] : []),
    ...(old ? [{ key: "waiting", title: (old === 1 ? "1 item" : old + " items") + " in " + folder, sub: "waiting", at: null }] : []),
  ]
  const byId = new Map(chats.map((c) => [c.id, c]))
  const reported = (c: Chat, seen = new Set<string>()): boolean => {
    const up = seen.has(c.id) ? undefined : byId.get(c.parentId ?? "")
    return !!up && !up.archived && (!!up.front || reported(up, seen.add(c.id)))
  }
  const ended = [
    ...chats.filter((c) => c.unseen === "failed" && c.state !== "needs-review").map((c) => ({ c, title: `${c.agent} failed` })),
    ...chats.filter((c) => c.unseen === "done" && c.state !== "needs-review" && !reported(c)).map((c) => ({ c, title: `${c.agent} finished` })),
  ]
  const rows = [...needs, ...ended], clearable = kept.filter((a: Notice) => a.kind !== "remote setup")
  const setup = useSetupRow() // the Set up row, while a setup check fails (setup-open.tsx)
  const n = rows.length + items.length + (setup ? 1 : 0) + kept.length
  // After the first paint and the first reads; a phone has no Restart P9 button, so it never asks for them.
  React.useEffect(() => { if (!p9()?.restartService) return; const t = setTimeout(loadWords, 2000); return () => clearTimeout(t) }, [])
  React.useEffect(() => { if (shown) waiting.reload() }, [shown]) // the center reads the folder fresh when it opens
  // Its key and its command-list row are one registry entry (the page's Ctrl+K list runs the keys).
  React.useEffect(() => cmds?.set("bell", [["Notification Center", () => setShown((v) => !v), { hint: "Ctrl Shift N", key: (e: KeyboardEvent) => e.ctrlKey && e.shiftKey && !e.altKey && e.code === "KeyN" }]]), [cmds])
  const x = (act: () => void) => (
    <Button variant="ghost" size="icon-sm" aria-label="Dismiss" title="Dismiss" onClick={act}>
      <XIcon className="size-3.5" />
    </Button>
  )
  const chatRow = (c: Chat, title: string, done = false) => (
    <li key={c.id} className={done ? "flex items-start gap-2 pr-2" : undefined}>
      <Button
        variant="ghost"
        data-slot="center-chat"
        className={"h-auto flex-col items-start gap-0 px-2 py-1.5 text-left " + (done ? "min-w-0 flex-1" : "w-full")}
        onClick={() => { setShown(false); openChat(c.id) }}
      >
        <span className="text-[13px] font-medium">{title}</span>
        <span className="w-full truncate text-[12px] font-normal text-muted-foreground">{c.title}</span>
      </Button>
      {done && x(() => clear(c.id))}
    </li>
  )
  return (
    <>
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        data-slot="bell"
        data-items={rows.length}
        aria-label={"Notification Center" + (n ? ` (${n})` : "")}
        title={"Notification Center" + (n ? ` (${n})` : "") + " · " + keyText("Ctrl Shift N")}
        onClick={() => setShown(true)}
        className="relative size-8 shrink-0 rounded-lg text-muted-foreground hover:bg-accent/60 hover:text-foreground"
      >
        <BellIcon className="size-4" />
        {n > 0 && (
          <span className="absolute -top-0.5 -right-0.5 min-w-4 rounded-full bg-primary px-1 text-[10px] leading-4 font-semibold text-primary-foreground">
            {n}
          </span>
        )}
      </Button>
      <Dialog open={shown} onOpenChange={setShown}>
        <DialogContent data-slot="notification-center" className="sm:max-w-md">
          <DialogTitle>Notification Center</DialogTitle>
          {!n ? (
            <DialogDescription>Nothing waiting on you.</DialogDescription>
          ) : (
            <ul className="-mx-2 flex max-h-[60vh] flex-col gap-0.5 overflow-y-auto">
              {needs.map(({ c, title }) => chatRow(c, title))}
              {items.map((x) => (
                <li key={x.key}>
                  <Button
                    variant="ghost"
                    data-slot="center-waiting"
                    className="h-auto w-full flex-col items-start gap-0 px-2 py-1.5 text-left"
                    onClick={() => { setShown(false); setReview({ name: x.at, back: true }) }}
                  >
                    <span className="text-[13px] font-medium">{x.title}</span>
                    <span className="w-full truncate text-[12px] font-normal text-muted-foreground">{x.sub}</span>
                  </Button>
                </li>
              ))}
              {ended.map(({ c, title }) => chatRow(c, title, true))}
              {setup && (
                <li>
                  <Button variant="ghost" data-slot="center-setup" className="h-auto w-full flex-col items-start gap-0 px-2 py-1.5 text-left"
                    onClick={() => { setShown(false); openSetup() }}>
                    <span className="text-sm font-medium">{setup.title}</span>
                    <span className="w-full truncate text-xs font-normal text-muted-foreground">{setup.sub}</span>
                  </Button>
                </li>
              )}
              {kept.map((a: Notice, i) => (
                <li key={i} data-slot="center-notice" data-level={a.level ?? ""} className="flex items-start gap-2 px-2 py-1.5">
                  <Button
                    variant="ghost"
                    data-slot="center-notice-open"
                    className="h-auto min-w-0 flex-1 items-start justify-start gap-2 px-1 py-0.5 text-left font-normal whitespace-normal"
                    onClick={() => { setShown(false); alertWindow.show(a, true) }}
                  >
                    <span aria-hidden className={"mt-1.5 size-2 shrink-0 rounded-full " + (LEVEL[a.level ?? ""] ?? "bg-muted-foreground")} />
                    <span className="flex min-w-0 flex-col">
                      <span className="text-sm">{a.txt}</span>
                      <span className="text-xs text-muted-foreground" title={clock(a)}>{a.kind} · {when(a)}</span>
                    </span>
                  </Button>
                  {x(() => drop(a))}
                </li>
              ))}
            </ul>
          )}
          {ended.length + clearable.length > 0 && (
            <Button variant="outline" size="sm" className="justify-self-end" onClick={() => { ended.forEach(({ c }) => clear(c.id)); clearable.forEach(drop) }}>Dismiss all</Button>
          )}
        </DialogContent>
      </Dialog>
      <ReviewWindow at={review} set={setReview} back={() => { setReview(null); setShown(true) }} />
      <Dialog open={!!open} onOpenChange={(o) => { if (!o) alertWindow.close() }}>
        {win && (
          <DialogContent data-slot="alert-window" data-level={win.a.level ?? ""} className="max-sm:z-[62] sm:max-w-md">
            <DialogTitle className="flex items-center gap-2">
              <span aria-hidden className={"size-2 rounded-full " + (LEVEL[win.a.level ?? ""] ?? "bg-muted-foreground")} />
              {win.a.kind}
            </DialogTitle>
            <DialogDescription className="text-sm whitespace-pre-wrap text-foreground">{win.a.txt}</DialogDescription>
            {win.a.setup && <SetupItems a={win.a} />}
            {win.a.join && <React.Suspense fallback={null}><JoinNotice id={win.a.join} close={() => { drop(win.a); leave(win.back) }} /></React.Suspense>}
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
              {win.a.restart && p9()?.restartService && <Button variant="outline" size="sm" onClick={() => { alertWindow.close(); restart() }}>Restart P9</Button>}
              <Button variant="outline" size="sm" onClick={() => { drop(win.a); leave(win.back) }}>Dismiss</Button>
            </div>
          </DialogContent>
        )}
      </Dialog>
    </>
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
