// The windows the bell's rows open: the waiting folder's review window (waiting.tsx) and one notice's window.
// Their own file, loaded once the page is up (bell.tsx).
import * as React from "react"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog"
import { SETUP_NAMES, WINDOW_ONLY } from "../helpers.mjs"
import { LEVEL, clock, drop, restart, when, type Chat } from "./bell"
import { alertWindow, notices, type Notice } from "./say"
import { ReviewWindow } from "./waiting"
import type { Review } from "./waiting-items"
import { lazy } from "./lazy"

const JoinNotice = lazy(() => import("./join-machine"), "JoinNotice")

export function BellWindows({ review, setReview, back, ...notice }: { review: Review; setReview: (r: Review) => void; back: () => void; chats: Chat[]; openChat: (id: string) => void }) {
  return (
    <>
      <ReviewWindow at={review} set={setReview} back={() => { setReview(null); back() }} />
      <AlertWindow back={back} {...notice} />
    </>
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
