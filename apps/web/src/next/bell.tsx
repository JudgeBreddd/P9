// The bell and the Notification Center (the old screen's #rBell and its center window, controller.mjs): chats that need
// you, chats that finished off screen (the unseen mark), then notices kept from say() until dismissed. Ctrl+Shift+N
// opens and shuts it, as the old palette's key. A chat row opens that chat in Chat focus; a notice row opens its
// one-notice window (the old kind 'alert'), whose Back and Dismiss return here.
import * as React from "react"
import { BellIcon, XIcon } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog"
import { alertWindow, notices, type Notice } from "./say"

type Chat = { id: string; title: string; agent: string; state: string; unseen?: string | null }
const LEVEL: Record<string, string> = { ok: "bg-success", warn: "bg-status-interrupted", bad: "bg-destructive" }

export function Bell({ chats, open: openChat }: { chats: Chat[]; open: (id: string) => void }) {
  const [shown, setShown] = React.useState(false)
  const kept = React.useSyncExternalStore(notices.subscribe, notices.get)
  const open = React.useSyncExternalStore(notices.subscribe, alertWindow.get)
  const last = React.useRef(open) // the window's words stay through its own fade-out
  if (open) last.current = open
  const win = open ?? last.current
  const leave = (back: boolean) => { alertWindow.close(); if (back) setShown(true) }
  const rows = [
    ...chats.filter((c) => c.state === "needs-review").map((c) => ({ c, title: `${c.agent} needs you` })),
    ...chats.filter((c) => c.unseen === "failed" && c.state !== "needs-review").map((c) => ({ c, title: `${c.agent} failed` })),
    ...chats.filter((c) => c.unseen === "done" && c.state !== "needs-review").map((c) => ({ c, title: `${c.agent} finished` })),
  ]
  const n = rows.length + kept.length
  React.useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!e.ctrlKey || !e.shiftKey || e.altKey || e.code !== "KeyN") return
      e.preventDefault()
      setShown((v) => !v)
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [])
  return (
    <>
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        data-slot="bell"
        data-items={rows.length}
        aria-label={"Notification Center" + (n ? ` (${n})` : "")}
        title={"Notification Center" + (n ? ` (${n})` : "") + " · Ctrl Shift N"}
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
              {rows.map(({ c, title }) => (
                <li key={c.id}>
                  <Button
                    variant="ghost"
                    data-slot="center-chat"
                    className="h-auto w-full flex-col items-start gap-0 px-2 py-1.5 text-left"
                    onClick={() => { setShown(false); openChat(c.id) }}
                  >
                    <span className="text-[13px] font-medium">{title}</span>
                    <span className="w-full truncate text-[12px] font-normal text-muted-foreground">{c.title}</span>
                  </Button>
                </li>
              ))}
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
                      <span className="text-[13px]">{a.txt}</span>
                      <span className="text-[12px] text-muted-foreground">{a.kind}</span>
                    </span>
                  </Button>
                  <Button variant="ghost" size="icon-sm" aria-label="Dismiss" title="Dismiss" onClick={() => notices.dismiss(a)}>
                    <XIcon className="size-3.5" />
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </DialogContent>
      </Dialog>
      <Dialog open={!!open} onOpenChange={(o) => { if (!o) alertWindow.close() }}>
        {win && (
          <DialogContent data-slot="alert-window" data-level={win.a.level ?? ""} className="sm:max-w-md">
            <DialogTitle className="flex items-center gap-2">
              <span aria-hidden className={"size-2 rounded-full " + (LEVEL[win.a.level ?? ""] ?? "bg-muted-foreground")} />
              {win.a.kind}
            </DialogTitle>
            <DialogDescription className="text-[13px] whitespace-pre-wrap text-foreground">{win.a.txt}</DialogDescription>
            <div className="flex items-center gap-2">
              {win.back && <Button variant="outline" size="sm" onClick={() => leave(true)}>Back</Button>}
              <span className="flex-1" />
              <Button variant="outline" size="sm" onClick={() => { notices.dismiss(win.a); leave(win.back) }}>Dismiss</Button>
            </div>
          </DialogContent>
        )}
      </Dialog>
    </>
  )
}
