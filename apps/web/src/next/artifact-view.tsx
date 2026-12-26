// What an open artifact shows: its frame, and the comments the user writes on it. Loaded when one first opens.
import * as React from "react"
import { XIcon } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Textarea } from "@/components/ui/textarea"
import { cn } from "@/lib/utils"
import { commentsText, noteKind } from "../artifact.mjs"
import { MAX_TEXT } from "../helpers.mjs"
import { artSig } from "./live-card.mjs"
import { cantKeep } from "./phone-chat.mjs"
import { FLAT, useInTab, useKept, View, ViewContent, ViewDescription, ViewTitle } from "./view-frame"

export type Artifact = { kind: string; lang: string; mode: string; title: string; src: string }

// An artifact in a sandboxed frame, with P9's theme put in (artifact-frame.mjs mountVisual: scripts only, no same-origin,
// its own page: p9://frame/ in the window, the server's /frame/ in a browser). It runs nothing in this page; an error it reports shows below it.
function ArtifactFrame({ artifact, onSelection }: { artifact: Artifact; onSelection: (text: string) => void }) {
  const box = React.useRef<HTMLDivElement>(null)
  const pick = React.useRef(onSelection)
  pick.current = onSelection
  const [error, setError] = React.useState(""), inTab = useInTab()
  React.useEffect(() => {
    const el = box.current
    if (!el) return
    setError("")
    const page = location.protocol === "p9:" ? "p9://frame/" : "/frame/"
    let frame: HTMLIFrameElement | undefined, gone = false
    import("../artifact-frame.mjs").then(({ mountVisual }) => {
      if (gone) return
      frame = mountVisual(el, artifact, { page, base: new URL("/frame/", location.href).href, onSelection: (text: string) => pick.current(text), onHeight: undefined, onOpen: undefined, onState: (kind: string, text: string) => setError(kind === "error" ? text || "The artifact could not be drawn." : "") })
      frame.className = cn("h-full w-full bg-background", !inTab && "rounded-md border border-border")
    }, () => setError("The artifact could not be drawn."))
    return () => { gone = true; frame?.remove() }
  }, [artifact, inTab])
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2">
      <div ref={box} className="min-h-0 flex-1" />
      {error && <p role="alert" className={cn("text-xs text-destructive", inTab && "px-4")}>{error}</p>}
    </div>
  )
}

// Comments on an artifact: select text in the frame, write a comment, Add;
// collect several; Send comments sends them as one ordinary message to the artifact's chat, each under its quote. Cancel
// clears them. They stay with the chat and the text they are on (a Plan and its Markdown copy are one) until sent or
// cancelled, so its tab and its full window show the same ones, and closing either loses none.
type ArtNotes = { comments: { quote: string; text: string }[]; sel: string; draft: string; say: string; sent?: boolean }
function ArtifactNotes({ notes, set, onSend }: { notes: ArtNotes; set: (f: (n: ArtNotes) => ArtNotes) => void; onSend: () => void }) {
  const field = React.useRef<HTMLTextAreaElement>(null)
  const add = () => {
    const text = notes.draft.trim()
    if (!text) return field.current?.focus()
    set((n) => ({ ...n, comments: [...n.comments, { quote: n.sel, text }], sel: "", draft: "", say: "" }))
  }
  const count = notes.comments.length
  return (
    <form data-slot="artifact-notes" className="flex shrink-0 flex-col gap-2 in-data-[slot=side-view]:px-4 in-data-[slot=side-view]:pb-4" onSubmit={(e) => { e.preventDefault(); add() }}>
      {notes.sel && <blockquote data-slot="artifact-pick" className="max-h-16 overflow-auto border-l-2 border-ring pl-2 text-xs whitespace-pre-wrap text-muted-foreground">{notes.sel}</blockquote>}
      <Textarea
        ref={field}
        rows={2}
        value={notes.draft}
        aria-label="Comment"
        placeholder="Select text above, then comment on it"
        onChange={(e) => { const draft = e.target.value; set((n) => ({ ...n, draft })) }}
        onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); add() } }}
        className="min-h-0 resize-none text-sm"
      />
      <div className="flex flex-wrap items-center gap-2">
        <Button type="submit" variant="secondary" size="sm">Add comment</Button>
        {notes.say && <p role={notes.sent ? "status" : "alert"} className={cn("min-w-0 truncate text-xs", notes.sent ? "text-muted-foreground" : "text-destructive")}>{notes.say}</p>}
        <span className="flex-1" />
        <Button type="button" variant="ghost" size="sm" disabled={!count} onClick={() => set((n) => ({ ...n, comments: [], sel: "", draft: "", say: "" }))}>Cancel</Button>
        <Button type="button" size="sm" disabled={!count} onClick={onSend}>{count > 1 ? `Send ${count} comments` : "Send comments"}</Button>
      </div>
      {count > 0 && (
        <ol className="flex max-h-32 flex-col gap-1 overflow-auto">
          {notes.comments.map((c, i) => (
            <li key={i} className={cn("flex items-start gap-2 rounded-md border border-border px-2 py-1 text-xs", FLAT)}>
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

const BLANK: ArtNotes = { comments: [], sel: "", draft: "", say: "" }
const kept = new Map<string, ArtNotes>(), heard = new Set<() => void>()
cantKeep.add(() => ([...kept.values()].some((n) => n.comments.length || n.draft.trim()) ? "your comments on an artifact" : null))
const listen = (fn: () => void) => { heard.add(fn); return () => { heard.delete(fn) } }
const setNotes = (key: string, f: (n: ArtNotes) => ArtNotes) => {
  const n = f(kept.get(key) ?? BLANK)
  if (n.comments.length || n.sel || n.draft || n.say) kept.set(key, n); else kept.delete(key)
  for (const fn of heard) fn()
}

/**
 * An artifact of a chat, in its window or as a tab of the side panel (view-frame.tsx).
 * a, n: the one asked for, and which asking it was. versions: what the chat holds under its title now, oldest first; opened
 * at the newest it stays at the newest, except while comments on the one shown are not sent yet.
 */
export function ArtifactShown({ chat, a, n, versions, open = true, close, full, setFull, toList, send }: {
  chat: string; a?: Artifact; n?: number; versions: Artifact[]; open?: boolean; close: () => void
  full?: boolean; setFull: (now: Artifact) => void; toList?: () => void; send: (text: string) => boolean
}) {
  const inTab = useInTab(), newest = versions.at(-1)
  const [at, setAt] = useKept("art-at", () => ({ n, a: (a ?? newest)!, follow: !a || !newest || artSig(a) === artSig(newest) }))
  const key = `${chat}\n${noteKind(at.a.kind)}\n${at.a.src}`
  const notes = React.useSyncExternalStore(listen, () => kept.get(key) ?? BLANK)
  const set = (f: (n: ArtNotes) => ArtNotes) => setNotes(key, f)
  if (a && n !== at.n) setAt({ n, a, follow: !newest || artSig(a) === artSig(newest) })
  else if (at.follow && newest && artSig(newest) !== artSig(at.a) && !notes.comments.length && !notes.draft.trim() && !notes.sel) setAt({ ...at, a: newest })
  React.useEffect(() => { if (kept.get(key)?.say) setNotes(key, (n) => ({ ...n, say: "" })) }, [key, open])
  const i = versions.length > 1 ? versions.findIndex((v) => artSig(v) === artSig(at.a)) : -1
  const step = (to: number) => setAt({ ...at, a: versions[to], follow: to === versions.length - 1 })
  const onSend = () => {
    if (!notes.comments.length) return
    const text = commentsText(at.a.title, notes.comments)
    if (text.length > MAX_TEXT) return set((n) => ({ ...n, say: `Not sent: over the ${MAX_TEXT.toLocaleString()} characters one message can hold.`, sent: false }))
    const sent = send(text) // a live chat answers later; a refusal then comes back in the box, as any send's does
    set((n) => (sent ? { ...n, comments: [], sel: "", say: "Sent to the chat.", sent: true } : { ...n, say: "Not sent: that chat takes no messages now.", sent: false }))
  }
  // Focus starts on its title, not in the frame: a key pressed in the frame goes to the frame's page, so Esc would not close it.
  const title = React.useRef<HTMLHeadingElement>(null)
  return (
    <View open={open} close={close}>
      <ViewContent data-slot="artifact-view" data-full={full || undefined} initialFocus={title}
        className={cn("flex flex-col gap-3", inTab && "p-0", full ? "h-svh w-screen max-w-none rounded-none sm:max-w-none" : "h-[85svh] w-[96vw] max-w-5xl sm:max-w-5xl")}>
        <div className={cn("flex min-w-0 items-center gap-2", inTab ? "px-4 pt-2" : "pr-8")}>
          <ViewTitle ref={title} tabIndex={-1} className="min-w-0 truncate leading-normal outline-none">{at.a.title}{i >= 0 ? ` · version ${i + 1} of ${versions.length}` : ""}</ViewTitle>
          {i > 0 && <Button type="button" variant="outline" size="xs" className="shrink-0" onClick={() => step(i - 1)}>Older version</Button>}
          {i >= 0 && i < versions.length - 1 && <Button type="button" variant="outline" size="xs" className="shrink-0" onClick={() => step(i + 1)}>Newer version</Button>}
          <span className="flex-1" />
          {toList && <Button type="button" variant="ghost" size="xs" className="shrink-0" onClick={toList}>Back to list</Button>}
          <Button type="button" variant={full ? "secondary" : "ghost"} size="xs" aria-pressed={!!full} className="shrink-0" onClick={() => setFull(at.a)}>Full screen</Button>
        </div>
        <ViewDescription className="sr-only">The artifact, drawn in its own sandboxed frame. Select text in it to comment on it.</ViewDescription>
        <ArtifactFrame artifact={at.a} onSelection={(text) => { if (text.trim()) set((n) => ({ ...n, sel: text.trim() })) }} />
        <ArtifactNotes notes={notes} set={set} onSend={onSend} />
      </ViewContent>
    </View>
  )
}
