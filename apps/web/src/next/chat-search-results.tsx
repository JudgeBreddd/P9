// The top search's results: the chats named by the words, then each place they were said, the words marked.
import * as React from "react"
import { Badge } from "@/components/ui/badge"
import { CommandItem, CommandList } from "@/components/ui/command"
import { senderName } from "../chat-events.mjs"
import type { Chat, SearchHit } from "./chat-search"

// Each searched word marked wherever it is in text, in any order, whatever its case (the daemon matches them so too).
const marked = (text: string, words: string[]) => {
  if (!words.length) return text
  const rx = new RegExp("(" + [...words].sort((a, b) => b.length - a.length).map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|") + ")", "gi")
  return text.split(rx).map((part, k) => k % 2 ? <mark key={k} className="rounded-sm bg-primary/30 text-foreground">{part}</mark> : part)
}

export default function SearchResults({ entries, byId, each, note, choose }: {
  entries: SearchHit[]
  byId: Map<string, Chat>
  each: string[]
  note?: string
  choose: (hit: SearchHit) => void
}) {
  // A row's key is its place in its chat, so the highlighted row stays put when the list above it changes; two matches in one
  // message are told apart by their order there.
  const counts = new Map<string, number>()
  const keyOf = (h: SearchHit) => { const base = h.chat + ":" + (h.cursor ?? "title"), n = counts.get(base) ?? 0; counts.set(base, n + 1); return base + ":" + n }
  return (
    <CommandList aria-label="Search results"
      className="absolute inset-x-1 top-full z-50 mt-1 max-h-[70vh] rounded-lg border border-border bg-popover p-1 text-popover-foreground shadow-lg">
      {entries.map((h) => {
        const c = byId.get(h.chat)!, title = c.title || "New chat", project = c.projectName || "No project"
        const key = keyOf(h)
        return (
          <CommandItem key={key} value={key} data-search-hit={h.cursor ?? ""} onSelect={() => choose(h)} className="cursor-pointer items-start">
            <div className="min-w-0 flex-1">
              <div className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
                <span className="truncate font-medium text-foreground">{h.text === undefined ? marked(title, each) : title}</span>
                <span className="shrink-0">·</span>
                <span className="truncate">{h.text === undefined ? marked(project, each) : project}</span>
                <span className="shrink-0">· {c.agent}</span>
                {c.archived && <Badge variant="ghost" className="ml-auto h-4.5 rounded px-1.25 py-0 font-normal text-muted-foreground ring-1 ring-border ring-inset hover:bg-transparent dark:hover:bg-transparent">Archived</Badge>}
              </div>
              {h.text !== undefined && (
                <div className="mt-0.5 break-words whitespace-pre-wrap text-xs text-foreground/90">
                  <span className="text-muted-foreground">{(h.from ? senderName(h.from, h.fromTitle || (typeof h.from === "string" ? byId.get(h.from)?.title : undefined)) : h.who === "you" ? "You" : c.agent) + ": "}</span>
                  {marked(h.text, each)}
                </div>
              )}
            </div>
          </CommandItem>
        )
      })}
      {note && <div className="px-2 py-1.5 text-xs text-muted-foreground">{note}</div>}
    </CommandList>
  )
}
