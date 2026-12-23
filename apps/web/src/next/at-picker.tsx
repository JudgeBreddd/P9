import * as React from "react"
import { Button } from "@/components/ui/button"
import { cn } from "@/lib/utils"
import { atMatch } from "./at-match.mjs"
import { agentColour } from "./at-names.mjs"

export type AtChat = { id: string; title: string; agentId?: string; projectName: string; usedAt?: number; archived?: boolean; machineId?: string }
type Box = { text: string; names?: { id: string; title: string; agent?: string }[] }

// The @ list above the message box (NextApp mounts it while the draft ends in @word): the chats this one can be linked to,
// by title, from any project: the titles that start with the word, then the ones with a later word that does, each the newest
// first. A row, Tab or Enter replaces the @word with @Title and a space, and the send links the two. Enter only takes a title
// that starts with the word, else it sends: the word may be the user's own ("look at @src"). Esc hides the list until the draft changes. keys: as in hash-picker.tsx.
export default function AtPicker({ me, chats, draft, word, patch, keys }: {
  me: AtChat
  chats: AtChat[]
  draft: string
  word: string
  patch: (change: <D extends Box>(d: D) => D) => void
  keys: React.MutableRefObject<((e: React.KeyboardEvent) => void) | null>
}) {
  const [hidden, setHidden] = React.useState<string | null>(null)
  const pick = (c: AtChat) => patch((d) => ({ ...d, text: d.text.replace(/@[^\s@]*$/, () => `@${c.title} `),
    names: [...(d.names ?? []).filter((n) => n.id !== c.id), { id: c.id, title: c.title, agent: c.agentId }].slice(-20) }))
  const rows = chats.filter((c) => !c.archived && c.id !== me.id && c.machineId === me.machineId && atMatch(c.title, word)).sort((a, b) => atMatch(b.title, word) - atMatch(a.title, word) || (b.usedAt ?? 0) - (a.usedAt ?? 0)).slice(0, 30)
  const enter = rows.length > 0 && atMatch(rows[0].title, word) === 2
  const open = hidden !== draft && rows.length > 0
  keys.current = !open ? null : (e) => {
    if (e.shiftKey || e.altKey || e.ctrlKey || e.metaKey || e.nativeEvent.isComposing) return
    if (e.key === "Escape") setHidden(draft)
    else if (e.key === "Tab" || (enter && e.key === "Enter")) pick(rows[0])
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
            aria-current={(enter && k === 0) || undefined}
            tabIndex={-1}
            onMouseDown={(e) => { e.preventDefault(); pick(c) }}
            className={cn("h-auto shrink-0 justify-start gap-2 px-2.5 py-1.5 text-sm font-normal", enter && k === 0 && "bg-foreground/10")}
          >
            <b className="min-w-0 flex-1 truncate text-left font-semibold" style={{ color: agentColour(c.agentId) }}>{c.title}</b>
            <span className="max-w-[40%] shrink-0 truncate text-xs text-muted-foreground">{c.projectName}</span>
          </Button>
        ))}
      </div>
    </div>
  )
}
