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
        const c = byId.get(h.chat)!, title = c.title || "New chat", project = c.projectName
        const key = keyOf(h)
        return (
          <CommandItem key={key} value={key} data-search-hit={h.cursor ?? ""} onSelect={() => choose(h)} className="cursor-pointer items-start">
            <div className="min-w-0 flex-1">
              <div className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
                <span className="truncate font-medium text-foreground">{h.text === undefined ? marked(title, each) : title}</span>
                {project && <><span className="shrink-0">·</span>
                <span className="truncate">{h.text === undefined ? marked(project, each) : project}</span></>}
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

// A picked hit in its open chat: its message scrolls to the middle with the words flashing. Here, not in NextApp, so the
// startup does not carry it: the results it was picked from have loaded this file.
type Nodes = { n: Text; at: number }[]
export async function showHit(h: SearchHit, words: string, cursor: number, thread: () => HTMLDivElement | null,
  replyNodes: (el: Element) => { nodes: Nodes; full: string }, flash: (nodes: Nodes, i: number, size: number, ms: number) => void) {
  for (let k = 0; k < 120; k++) { // about two seconds for the chat to draw
    await new Promise((r) => requestAnimationFrame(r))
    const view = thread()
    if (view?.dataset.threadChat !== h.chat) continue
    let el: HTMLElement | null = null, best = -1
    // What another chat sent is an entry of the lane's line: the line, its older entries when it is one of them, then the
    // entry are opened, one a frame.
    const line = view.querySelector<HTMLElement>('[data-slot="lane-line"]'), at = line?.dataset.curs?.split(" ").indexOf(String(cursor)) ?? -1
    if (line && at >= 0) {
      el = line.querySelector<HTMLElement>(`[data-cur="${cursor}"]`)
      const rows = line.querySelectorAll<HTMLElement>('[data-slot="step-row"] > button'), row = rows[at - line.dataset.curs!.split(" ").length + rows.length] // the entry's row, when the list reaches back to it
      if (!el) (!rows.length ? line.querySelector<HTMLElement>('button:not([aria-expanded="true"])') : !row ? line.querySelector<HTMLElement>('[data-slot="lane-older"]') : row.ariaExpanded === "true" ? null : row)?.click()
    } else for (const x of view.querySelectorAll<HTMLElement>("[data-cur]")) { const c = Number(x.dataset.cur); if (c <= cursor && c > best) { best = c; el = x } }
    if (!el) continue
    el.scrollIntoView({ block: "center" })
    // The words where the hit's lines are, else their first place in the message (Markdown may have changed the lines).
    const { nodes, full } = replyNodes(el), low = full.toLowerCase(), said = h.text ?? "", lead = said.startsWith("…") ? 1 : 0
    const lines = low.indexOf(said.slice(lead).replace(/…$/, "").toLowerCase())
    // The hit's own words (the daemon's at and n): the query when said whole, else the word the hit is at.
    const n = h.n ?? words.length, own = said ? said.slice(h.at ?? 0, (h.at ?? 0) + n) : words
    flash(nodes, lines >= 0 && said ? lines + (h.at ?? 0) - lead : low.indexOf(own.toLowerCase()), n, 2000)
    return
  }
}
