import * as React from "react"
import { XIcon } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { referenceParts } from "./github-reference.mjs"
import { refStateWord, refTone, removeRef } from "./github-ref-state.mjs"
import { lookupChatRef, RefSymbol, useChatRefs, type GithubRef } from "./github-refs-store"

const ACROSS = 4

// The PRs and issues named with #N in the draft, under the message box (like link-row.tsx): each existing one shows as
// symbol, number and short title. Click opens the PR view, resting on it shows the hover card (link-preview.tsx), x takes
// that #N out of the draft. Phone (compact): the first and +N.
export default function PrRow({ chat, draft, compact, pane, onRemove, onRefs }: {
  chat: string
  draft: string
  compact: boolean
  pane?: boolean
  onRemove: (nextDraft: string) => void
  onRefs?: (tones: Record<number, string>) => void
}) {
  const onOpen = (n: number) => window.dispatchEvent(new CustomEvent(pane ? "p9-github-pane" : "p9-github", { detail: n }))
  const [listed, setListed] = React.useState(false)
  const store = useChatRefs(chat)
  const numbers = React.useMemo(() => {
    const seen: number[] = []
    for (const p of referenceParts(draft)) {
      if (typeof p === "number" && !seen.includes(p)) {
        seen.push(p)
        if (seen.length === 10) break
      }
    }
    return seen
  }, [draft])

  React.useEffect(() => {
    if (!store) return
    const trailing = /(?:^|\s)#(\d+)$/.exec(draft)?.[1]
    const need = numbers.filter((n) => !store.byNumber.has(n) && !store.missing.has(n) && String(n) !== trailing)
    if (!need.length) return
    const timer = window.setTimeout(() => { for (const n of need) void lookupChatRef(chat, n) }, 300)
    return () => clearTimeout(timer)
  }, [chat, draft, numbers, store?.version]) // eslint-disable-line react-hooks/exhaustive-deps

  const items: GithubRef[] = []
  if (store) {
    for (const n of numbers) {
      const hit = store.byNumber.get(n)
      if (hit) items.push(hit)
    }
  }
  const tonesKey = items.map((r) => `${r.number}:${refTone(r, false)}`).join(",")
  React.useEffect(() => {
    if (!onRefs) return
    const tones: Record<number, string> = {}
    for (const r of items) tones[r.number] = refTone(r, false)
    onRefs(tones)
  }, [tonesKey, onRefs]) // eslint-disable-line react-hooks/exhaustive-deps

  const more = items.length - (compact ? 1 : ACROSS)
  if (listed && !compact && more <= 0) setListed(false)
  if (!items.length) return null

  const chip = (r: GithubRef) => {
    const tone = refTone(r, false), state = refStateWord(r)
    return (
      <Button
        type="button"
        variant="ghost"
        size="xs"
        data-slot="pr-chip"
        data-github-reference={r.number}
        data-pr-tone={tone}
        aria-label={`#${r.number}: ${r.title} (${state})`}
        onClick={(e) => { e.stopPropagation(); setListed(false); onOpen(r.number) }}
        className="h-6 min-w-0 shrink justify-start gap-1 px-1 text-xs font-medium"
      >
        <RefSymbol item={r} className="size-3" />
        <span className="shrink-0 font-semibold tabular-nums">#{r.number}</span>
        <span className="truncate font-normal text-foreground">{r.title}</span>
      </Button>
    )
  }
  const x = (r: GithubRef) => (
    <Button
      type="button"
      variant="ghost"
      size="icon-xs"
      data-slot="pr-remove"
      aria-label={`Remove #${r.number}`}
      title={`Remove #${r.number} from the draft`}
      onClick={() => onRemove(removeRef(draft, r.number))}
      className="size-5 shrink-0 text-muted-foreground hover:text-foreground max-md:size-8"
    >
      <XIcon className="size-3" />
    </Button>
  )
  const across = compact ? [] : items.slice(0, ACROSS)
  return (
    <div data-slot="pr-row" role="group" aria-label="Referenced pull requests and issues" className="flex min-w-0 items-center gap-1.5 px-1">
      {across.map((r) => <span key={r.number} data-slot="pr-item" className="flex max-w-56 min-w-0 items-center">{chip(r)}{x(r)}</span>)}
      {(compact || more > 0) && (
        <Popover open={listed} onOpenChange={setListed}>
          <PopoverTrigger render={
            <Button
              type="button"
              variant="ghost"
              size="xs"
              data-slot="pr-more"
              aria-label={compact ? `Referenced pull requests: ${items.length}` : `${more} more referenced pull requests`}
              className="h-6 min-w-0 shrink gap-1 px-1 text-xs text-muted-foreground max-md:h-8"
            >
              {compact && <>
                <RefSymbol item={items[0]} className="size-3" />
                <span data-pr-tone={refTone(items[0], false)} className="shrink-0 font-semibold tabular-nums">#{items[0].number}</span>
                <span className="truncate text-foreground">{items[0].title}</span>
              </>}
              {more > 0 && <span className="shrink-0 tabular-nums">+{more}</span>}
            </Button>
          } />
          <PopoverContent side="top" align="start" data-slot="pr-list" className="max-h-72 gap-0.5 overflow-y-auto p-1">
            {(compact ? items : items.slice(ACROSS)).map((r) => (
              <div key={r.number} data-slot="pr-item" className="flex min-w-0 items-center justify-between">{chip(r)}{x(r)}</div>
            ))}
          </PopoverContent>
        </Popover>
      )}
    </div>
  )
}
