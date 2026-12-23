import * as React from "react"
import { Button } from "@/components/ui/button"
import { cn } from "@/lib/utils"
import { call, messages, type GithubAnswer } from "./github-reference-dialog"

type Ref = { number: number; title: string; kind: "PR" | "issue" }
type Refs = { refs: Ref[] } | { error: string }

// One read of the linked repo's open PRs and issues per chat, kept for the page's life (the list is a helper for
// typing #N, not a live view; the PR list dialog reads its own).
const read = new Map<string, Promise<Refs>>()
const refsOf = (chat: string) => {
  if (!read.has(chat)) read.set(chat, call("githubPulls", { id: chat }).then((r: GithubAnswer) => {
    const b = r.body as unknown as { pulls?: { number: number; title: string }[]; issues?: { number: number; title: string }[]; error?: string } | undefined
    if (r.status !== 200 || !b?.pulls) { read.delete(chat); return { error: messages[b?.error ?? ""] ?? b?.error ?? "GitHub did not answer." } }
    return { refs: [...b.pulls.map((p) => ({ number: p.number, title: p.title, kind: "PR" as const })), ...(b.issues ?? []).map((i) => ({ number: i.number, title: i.title, kind: "issue" as const }))] }
  }))
  return read.get(chat)!
}

// The # list above the message box (NextApp mounts it while the draft ends in #word and the chat's project is linked):
// digits match a number's start (the exact number first), a word the title. A row, Tab or Enter replaces the #word with
// #N and a space (Enter on an exact #N sends instead); Esc hides the list until the draft changes. keys: NextApp's box key handler calls it first, so Enter here never sends.
export default function HashPicker({ chat, draft, word, setDraft, keys }: {
  chat: string
  draft: string
  word: string
  setDraft: (text: string) => void
  keys: React.MutableRefObject<((e: React.KeyboardEvent) => void) | null>
}) {
  const [refs, setRefs] = React.useState<Refs | null>(null)
  const [hidden, setHidden] = React.useState<string | null>(null)
  React.useEffect(() => { let on = true; refsOf(chat).then((r) => { if (on) setRefs(r) }); return () => { on = false } }, [chat])
  const w = word.toLowerCase()
  const digits = /^\d+$/.test(w)
  const found = refs && "refs" in refs ? refs.refs.filter((r) => digits ? String(r.number).startsWith(w) : r.title.toLowerCase().includes(w)) : []
  // The exact number first, so a typed #2 stays #2 when #21 is open too.
  const rows = [...found.filter((r) => String(r.number) === w), ...found.filter((r) => String(r.number) !== w)].slice(0, 30)
  const open = hidden !== draft && (rows.length > 0 || (!!refs && "error" in refs))
  const pick = (n: number) => setDraft(draft.slice(0, draft.length - word.length - 1) + `#${n} `)
  keys.current = !open ? null : (e) => {
    if (e.shiftKey || e.altKey || e.ctrlKey || e.metaKey || e.nativeEvent.isComposing) return
    if (e.key === "Escape") setHidden(draft)
    // Enter on a complete #N leaves the key to the box, which sends; Tab still adds the space.
    else if (e.key === "Tab" || (e.key === "Enter" && !(digits && String(rows[0]?.number) === w))) { if (!rows[0]) return; pick(rows[0].number) }
    else return
    e.preventDefault(); e.stopPropagation()
  }
  React.useEffect(() => () => { keys.current = null }, [keys])
  if (!open) return null
  return (
    <div className="relative">
      <div data-slot="hash-list" role="group" aria-label="Pull requests and issues" className="absolute inset-x-0 bottom-0 z-10 flex max-h-64 flex-col overflow-auto rounded-lg border border-border bg-popover p-1 text-popover-foreground shadow-md">
        {refs && "error" in refs && <p role="alert" className="px-2.5 py-1.5 text-sm text-destructive">{refs.error}</p>}
        {rows.map((r, k) => (
          <Button
            key={r.number}
            type="button"
            variant="ghost"
            size="sm"
            data-ref={r.number}
            aria-current={k === 0 || undefined}
            tabIndex={-1}
            onMouseDown={(e) => { e.preventDefault(); pick(r.number) }}
            className={cn("h-auto shrink-0 justify-start gap-2 px-2.5 py-1.5 text-sm font-normal", k === 0 && "bg-foreground/10")}
          >
            <b className="shrink-0 font-semibold text-link">#{r.number}</b>
            <span className="min-w-0 flex-1 truncate text-left">{r.title}</span>
            <span className="shrink-0 font-mono text-xs text-muted-foreground">{r.kind}</span>
          </Button>
        ))}
      </div>
    </div>
  )
}
