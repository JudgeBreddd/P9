import * as React from "react"
import { Button } from "@/components/ui/button"
import { cn } from "@/lib/utils"
import { agentColour } from "./at-names.mjs"

export type AtChat = { id: string; title: string; agentId?: string; projectName: string; usedAt?: number }

// The @ list above the message box (NextApp mounts it while the draft ends in @word): the chats this one can be linked to,
// by title, from any project, the newest first. A row, Tab or Enter replaces the @word with @Title and a space, and the send
// links the two; Esc hides the list until the draft changes. keys: as in hash-picker.tsx.
export default function AtPicker({ chats, draft, word, pick, keys }: {
  chats: AtChat[]
  draft: string
  word: string
  pick: (chat: AtChat) => void
  keys: React.MutableRefObject<((e: React.KeyboardEvent) => void) | null>
}) {
  const [hidden, setHidden] = React.useState<string | null>(null)
  const w = word.toLowerCase()
  const rows = chats.filter((c) => c.title.toLowerCase().includes(w)).sort((a, b) => (b.usedAt ?? 0) - (a.usedAt ?? 0)).slice(0, 30)
  const open = hidden !== draft && rows.length > 0
  keys.current = !open ? null : (e) => {
    if (e.shiftKey || e.altKey || e.ctrlKey || e.metaKey || e.nativeEvent.isComposing) return
    if (e.key === "Escape") setHidden(draft)
    else if (e.key === "Tab" || e.key === "Enter") pick(rows[0])
    else return
    e.preventDefault(); e.stopPropagation()
  }
  React.useEffect(() => () => { keys.current = null }, [keys])
  if (!open) return null
  return (
    <div className="relative">
      <div data-slot="at-list" role="group" aria-label="Chats to link" className="absolute inset-x-0 bottom-0 z-10 flex max-h-64 flex-col overflow-auto rounded-lg border border-border bg-popover p-1 text-popover-foreground shadow-md">
        {rows.map((c, k) => (
          <Button
            key={c.id}
            type="button"
            variant="ghost"
            size="sm"
            data-chat={c.id}
            aria-current={k === 0 || undefined}
            tabIndex={-1}
            onMouseDown={(e) => { e.preventDefault(); pick(c) }}
            className={cn("h-auto shrink-0 justify-start gap-2 px-2.5 py-1.5 text-sm font-normal", k === 0 && "bg-foreground/10")}
          >
            <b className="min-w-0 flex-1 truncate text-left font-semibold" style={{ color: agentColour(c.agentId) }}>{c.title}</b>
            <span className="max-w-[40%] shrink-0 truncate text-xs text-muted-foreground">{c.projectName}</span>
          </Button>
        ))}
      </div>
    </div>
  )
}
