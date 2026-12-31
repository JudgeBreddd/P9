// Dialogs only a click opens: a worker's notes, Continue on phone, and a chat row's Rename and Delete. NextApp draws this
// after its first paint, so their code is not in the startup JS.
import * as React from "react"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"

const words = (n: number, away: number) =>
  !n ? "" : n === 1 ? `its scheduled prompt${away ? " to another chat" : ""}, ` : `its ${n} scheduled prompts${away ? ` (${away} of them to ${away === 1 ? "another chat" : "other chats"})` : ""}, `
type Chat = { id: string; title: string; state?: string }
export default function ChatDialogs<T extends Chat>({ phone, setPhone, openPhone, workerNotes, setWorkerNotes, renaming, setRenaming, deleting, setDeleting, chatAct, calls }: {
  phone: { id: string; html: string | null } | null
  setPhone: (v: null) => void
  openPhone: (id: string) => void
  workerNotes: { title: string; text: string } | null
  setWorkerNotes: (v: null) => void
  renaming: { id: string; title: string } | null
  setRenaming: (v: null) => void
  deleting: T | null
  setDeleting: (v: null) => void
  chatAct: (t: { id: string; title: string }, what: string, v?: unknown, done?: { text: string }) => void
  calls: { schedules?: (id: string) => Promise<{ status: number; body?: any }> }
}) {
  // The schedules that go with the chat Delete asks about, as words: how many, and how many of
  // them another chat gets; null: not read yet, or not to be read.
  const [planned, setPlanned] = React.useState<string | null>(null), going = deleting?.id
  React.useEffect(() => {
    let on = true
    setPlanned(null)
    if (going) void calls.schedules?.(going).then((r) => { if (on && r.status === 200 && Array.isArray(r.body?.schedules)) setPlanned(words(r.body.schedules.length, r.body.schedules.filter((x: { chat: string }) => x.chat !== going).length)) }, () => {})
    return () => { on = false }
  }, [going]) // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <>
      <Dialog open={!!phone} onOpenChange={(open) => { if (!open) setPhone(null) }}>
        <DialogContent data-slot="phone-link" showCloseButton={false} aria-describedby={undefined} className="sm:max-w-md">
          <DialogTitle>Continue on phone</DialogTitle>
          {phone?.html != null ? (
            <div className="next-phone grid gap-3 text-[13px]" dangerouslySetInnerHTML={{ __html: phone.html }} />
          ) : (
            <p role="status" className="flex items-center gap-2 text-[13px]">
              Cannot show the phone link right now.
              <Button variant="outline" size="xs" onClick={() => phone && openPhone(phone.id)}>Try again</Button>
            </p>
          )}
          <DialogFooter>
            <Button variant="outline" autoFocus onClick={() => setPhone(null)}>Close</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <Dialog open={!!workerNotes} onOpenChange={(open) => { if (!open) setWorkerNotes(null) }}>
        <DialogContent data-slot="worker-notes" aria-describedby={undefined} className="sm:max-w-2xl">
          <DialogTitle className="truncate pr-6 leading-normal">Notes · {workerNotes?.title}</DialogTitle>
          <pre data-notes-text className="h-[50vh] overflow-auto font-mono text-xs leading-relaxed whitespace-pre-wrap text-foreground">{workerNotes?.text}</pre>
        </DialogContent>
      </Dialog>
      <Dialog open={!!renaming} onOpenChange={(open) => { if (!open) setRenaming(null) }}>
        <DialogContent data-slot="rename-chat" className="sm:max-w-md">
          <DialogTitle>Rename chat</DialogTitle>
          <form
            className="flex flex-col gap-3"
            onSubmit={(e) => {
              e.preventDefault()
              const r = renaming, t = String(new FormData(e.currentTarget).get("title") ?? "").trim()
              setRenaming(null)
              if (r && t && t !== r.title) chatAct(r, "rename", t)
            }}
          >
            <Input name="title" aria-label="Chat name" defaultValue={renaming?.title} autoFocus onFocus={(e) => e.currentTarget.select()} />
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setRenaming(null)}>Cancel</Button>
              <Button type="submit">Rename</Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
      <Dialog open={!!deleting} onOpenChange={(open) => { if (!open) setDeleting(null) }}>
        <DialogContent data-slot="delete-chat" showCloseButton={false} className="sm:max-w-md">
          <DialogTitle>Delete “{deleting?.title}”?</DialogTitle>
          <DialogDescription>
            Deletes the chat, {planned ?? "any scheduled prompts it has, "}what P9 remembered from it and its photos no other chat uses; its files and what it spent stay.
            {deleting && (deleting.state === "running" || deleting.state === "needs-review") ? " It stops first." : ""} This can't be undone.
          </DialogDescription>
          <DialogFooter>
            <Button variant="outline" autoFocus onClick={() => setDeleting(null)}>Cancel</Button>
            <Button variant="destructive" onClick={() => { const t = deleting; setDeleting(null); if (t) chatAct(t, "delete", undefined, { text: `Deleted ${t.title}.` }) }}>Delete chat</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}
