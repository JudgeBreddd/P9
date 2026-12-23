import * as React from "react"
import { Button } from "@/components/ui/button"
import { Textarea } from "@/components/ui/textarea"
import { noteFor, NOTE_LIMIT } from "./quick-note-state.mjs"

// The open chat's quick note, in the Workspace card: the person's own text, saved on the chat's machine as they type and
// the same on every device. It reaches the agent only through Add to chat. A saved note says nothing; only a failed load
// or save, another device's change over unsaved text, and a full note are said.
type Call = (args: { text?: string; rev?: number }) => Promise<unknown>
type State = { text: string; rev: number | null; conflict: { text: string } | null; error: "read" | "save" | "moved" | null; cleared: string | null }
type Note = {
  get: () => State; subscribe: (fn: () => void) => () => void; read: () => Promise<void>; type: (text: string) => void; save: () => unknown
  retry: () => unknown; clear: () => unknown; undo: () => unknown; keep: (which: "mine" | "theirs" | "both") => unknown; canKeepBoth: () => boolean
}
const useNote = (chatId: string, call: Call) => {
  const note = noteFor(chatId, call) as Note
  return [note, React.useSyncExternalStore(note.subscribe, note.get)] as const
}

export function QuickNote({ chatId, stamp, call, onAttach, phone, className }: {
  chatId: string; stamp: number; call: Call; onAttach: (text: string) => Promise<boolean>; phone?: boolean; className?: string
}) {
  const [note, s] = useNote(chatId, call)
  const [added, setAdded] = React.useState(false)
  React.useEffect(() => { void note.read() }, [note, stamp])
  // Leaving the chat or switching the note off saves what the pause has not yet.
  React.useEffect(() => () => void note.save(), [note])
  React.useEffect(() => { if (!added) return; const t = setTimeout(() => setAdded(false), 2000); return () => clearTimeout(t) }, [added])
  const size = phone ? "sm" : "xs", tall = phone ? "h-9" : undefined
  const press = (label: string, act: () => unknown, variant: "ghost" | "outline" = "ghost", off = false) =>
    <Button type="button" variant={variant} size={size} className={tall} disabled={off} onClick={() => void act()}>{label}</Button>
  return (
    <div data-slot="quick-note" className={"flex flex-col gap-1 " + (className ?? "")}>
      <label className="flex flex-col gap-1">
        <span className="text-[11px] font-medium uppercase tracking-[0.06em] text-muted-foreground">Quick note</span>
        <Textarea name="quick-note" maxLength={NOTE_LIMIT} readOnly={s.rev === null} placeholder="Notes for this chat"
          title="Only you see this; it reaches the agent only if you add it to the chat" className="max-h-54"
          // The card's own menu wraps the box: a right-click or a hold in it is the text's (paste, copy, spelling).
          onContextMenu={(e) => e.stopPropagation()} onTouchStart={(e) => e.stopPropagation()}
          value={s.text} onChange={(e) => { setAdded(false); note.type(e.target.value) }} onBlur={() => void note.save()}
          onKeyDown={(e) => { if (e.key === "Escape") { e.stopPropagation(); e.currentTarget.blur() } }} />
      </label>
      {s.text.length >= NOTE_LIMIT && <p role="status" className="text-xs text-muted-foreground">The note is full (20,000 characters).</p>}
      {s.error && (
        <div role="alert" className="flex items-center justify-between gap-2 text-xs text-destructive">
          <span>{s.error === "read" ? "Could not load the note" : s.error === "moved" ? "Not saved: this chat moved" : "Not saved"}</span>
          {s.error !== "moved" && press("Retry", note.retry, "outline")}
        </div>
      )}
      {s.conflict && (
        <div data-slot="quick-note-conflict" role="alert" className="flex flex-col gap-1 rounded-lg border border-border p-2 text-xs">
          <span className="text-muted-foreground">Changed on another device:</span>
          <p className="max-h-24 overflow-y-auto whitespace-pre-wrap break-words">{s.conflict.text || "(emptied)"}</p>
          <div className="flex flex-wrap gap-1">
            {press("Keep mine", () => note.keep("mine"), "outline")}
            {press("Keep theirs", () => note.keep("theirs"), "outline")}
            {press("Keep both", () => note.keep("both"), "outline", !note.canKeepBoth())}
          </div>
          {!note.canKeepBoth() && <span className="text-muted-foreground">Both together pass 20,000 characters.</span>}
        </div>
      )}
      {(s.text || s.cleared !== null) && (
        <div className="flex items-center justify-between gap-1">
          {s.text ? press(added ? "Added" : "Add to chat", async () => { if (await onAttach(s.text)) setAdded(true) }) : <span />}
          {s.text ? press("Clear", note.clear) : press("Undo", note.undo)}
        </div>
      )}
    </div>
  )
}

// On the card's checklist row: this chat's note holds text, shown or not.
export function NoteDot({ chatId, stamp, call }: { chatId: string; stamp: number; call: Call }) {
  const [note, s] = useNote(chatId, call)
  React.useEffect(() => { void note.read() }, [note, stamp])
  return s.text ? <span data-slot="quick-note-dot" role="img" aria-label="has text" className="size-1.5 rounded-full bg-primary" /> : null
}
