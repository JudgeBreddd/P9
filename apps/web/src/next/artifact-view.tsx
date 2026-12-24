// What an open artifact shows: its frame, and the comments the user writes on it. Loaded when one first opens.
import * as React from "react"
import { XIcon } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Textarea } from "@/components/ui/textarea"
import { cn } from "@/lib/utils"

export type Artifact = { kind: string; lang: string; mode: string; title: string; src: string }

// An artifact in a sandboxed frame, with P9's theme put in (artifact-frame.mjs mountVisual: scripts only, no same-origin,
// its own page: p9://frame/ in the window, the server's /frame/ in a browser). It runs nothing in this page; an error it reports shows below it.
function ArtifactFrame({ artifact, onSelection }: { artifact: Artifact; onSelection: (text: string) => void }) {
  const box = React.useRef<HTMLDivElement>(null)
  const pick = React.useRef(onSelection)
  pick.current = onSelection
  const [error, setError] = React.useState("")
  React.useEffect(() => {
    const el = box.current
    if (!el) return
    setError("")
    const page = location.protocol === "p9:" ? "p9://frame/" : "/frame/"
    let frame: HTMLIFrameElement | undefined, gone = false
    import("../artifact-frame.mjs").then(({ mountVisual }) => {
      if (gone) return
      frame = mountVisual(el, artifact, { page, base: new URL("/frame/", location.href).href, onSelection: (text: string) => pick.current(text), onHeight: undefined, onOpen: undefined, onState: (kind: string, text: string) => setError(kind === "error" ? text || "The artifact could not be drawn." : "") })
      frame.className = "h-full w-full rounded-md border border-border bg-background"
    }, () => setError("The artifact could not be drawn."))
    return () => { gone = true; frame?.remove() }
  }, [artifact])
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2">
      <div ref={box} className="min-h-0 flex-1" />
      {error && <p role="alert" className="text-[12px] text-destructive">{error}</p>}
    </div>
  )
}

// Comments on an artifact: select text in the frame, write a comment, Add;
// collect several; Send comments sends them as one ordinary message to the artifact's chat, each under its quote. Cancel
// clears them. They stay while the dialog is closed and opened again, until sent or cancelled, or another artifact opens.
export type ArtNotes = { key: string; comments: { quote: string; text: string }[]; sel: string; draft: string; say: string; sent?: boolean }
function ArtifactNotes({ notes, set, onSend }: { notes: ArtNotes; set: (f: (n: ArtNotes) => ArtNotes) => void; onSend: () => void }) {
  const field = React.useRef<HTMLTextAreaElement>(null)
  const add = () => {
    const text = notes.draft.trim()
    if (!text) return field.current?.focus()
    set((n) => ({ ...n, comments: [...n.comments, { quote: n.sel, text }], sel: "", draft: "", say: "" }))
  }
  const count = notes.comments.length
  return (
    <form data-slot="artifact-notes" className="flex shrink-0 flex-col gap-2" onSubmit={(e) => { e.preventDefault(); add() }}>
      {notes.sel && <blockquote data-slot="artifact-pick" className="max-h-16 overflow-auto border-l-2 border-ring pl-2 text-[12px] whitespace-pre-wrap text-muted-foreground">{notes.sel}</blockquote>}
      <Textarea
        ref={field}
        rows={2}
        value={notes.draft}
        aria-label="Comment"
        placeholder="Select text above, then comment on it"
        onChange={(e) => { const draft = e.target.value; set((n) => ({ ...n, draft })) }}
        onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); add() } }}
        className="min-h-0 resize-none text-[13px]"
      />
      <div className="flex flex-wrap items-center gap-2">
        <Button type="submit" variant="secondary" size="sm">Add comment</Button>
        {notes.say && <p role={notes.sent ? "status" : "alert"} className={cn("min-w-0 truncate text-[12px]", notes.sent ? "text-muted-foreground" : "text-destructive")}>{notes.say}</p>}
        <span className="flex-1" />
        <Button type="button" variant="ghost" size="sm" disabled={!count} onClick={() => set((n) => ({ ...n, comments: [], sel: "", draft: "", say: "" }))}>Cancel</Button>
        <Button type="button" size="sm" disabled={!count} onClick={onSend}>{count > 1 ? `Send ${count} comments` : "Send comments"}</Button>
      </div>
      {count > 0 && (
        <ol className="flex max-h-32 flex-col gap-1 overflow-auto">
          {notes.comments.map((c, i) => (
            <li key={i} className="flex items-start gap-2 rounded-md border border-border px-2 py-1 text-[12.5px]">
              <div className="min-w-0 flex-1">
                {c.quote && <blockquote className="truncate border-l-2 border-ring pl-2 text-muted-foreground">{c.quote}</blockquote>}
                <p className="whitespace-pre-wrap">{c.text}</p>
              </div>
              <Button type="button" variant="ghost" size="icon-xs" aria-label="Remove this comment" title="Remove this comment" onClick={() => set((n) => ({ ...n, comments: n.comments.filter((_, k) => k !== i) }))}>
                <XIcon />
              </Button>
            </li>
          ))}
        </ol>
      )}
    </form>
  )
}

export function ArtifactView({ artifact, notes, set, onSend }: { artifact: Artifact; notes: ArtNotes | null; set: (f: (n: ArtNotes) => ArtNotes) => void; onSend: () => void }) {
  return (
    <>
      <ArtifactFrame artifact={artifact} onSelection={(text) => { if (text.trim()) set((n) => ({ ...n, sel: text.trim() })) }} />
      {notes && <ArtifactNotes notes={notes} set={set} onSend={onSend} />}
    </>
  )
}
