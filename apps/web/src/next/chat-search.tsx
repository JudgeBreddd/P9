// The top search ("Search chats and projects…"): a dropdown under the box, never a filter on the chat list. Chats whose
// title or project holds the words come first, then every place the words were said in a chat, Claude's and Codex's
// alike (the daemon's GET /chat/search hits, chat.mjs search): its chat, project and agent, an Archived mark, and the
// lines around it with the words marked. Picking one hands it to pick, which opens that chat at that message.
import * as React from "react"
import { Command, CommandInput, CommandItem, CommandList } from "@/components/ui/command"
import { cn } from "@/lib/utils"
import { senderName } from "../chat-events.mjs"

type Chat = { id: string; title: string; agent: string; projectName: string; archived: boolean }
// from: a prompt another chat or P9 sent (its id, true when unknown), named as the chat names it.
// at, n: where the words the hit is at start in text, and how long they are.
export type SearchHit = { chat: string; cursor?: number; who?: "you" | "agent"; from?: string | true; fromTitle?: string; text?: string; at?: number; n?: number }
type Answer = { status?: number; body?: { hits?: SearchHit[]; more?: boolean; partial?: boolean } }

// Each searched word marked wherever it is in text, in any order, whatever its case (the daemon matches them so too).
const marked = (text: string, words: string[]) => {
  if (!words.length) return text
  const rx = new RegExp("(" + [...words].sort((a, b) => b.length - a.length).map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|") + ")", "gi")
  return text.split(rx).map((part, k) => k % 2 ? <mark key={k} className="rounded-sm bg-primary/30 text-foreground">{part}</mark> : part)
}

export function ChatSearch({ chats, search, pick, className, autoFocus, onClose }: {
  chats: Chat[]
  search?: (q: string, o?: { warm?: true; quick?: true }) => Promise<Answer>
  pick: (hit: SearchHit, words: string) => void
  className?: string
  autoFocus?: boolean
  onClose?: () => void
}) {
  const [q, setQ] = React.useState("")
  const [open, setOpen] = React.useState(false)
  const [found, setFound] = React.useState<{ words: string; hits: SearchHit[]; note: string } | null>(null)
  const asked = React.useRef(0) // only the newest answer is shown
  const box = React.useRef<HTMLDivElement>(null)
  // One-letter words are left out unless nothing longer was typed, as the daemon does.
  const words = q.trim(), split = [...new Set(words.toLowerCase().split(/\s+/).filter(Boolean))]
  const each = split.some((w) => [...w].length > 1) ? split.filter((w) => [...w].length > 1) : split

  React.useEffect(() => {
    const n = ++asked.current
    if (words.length < 2 || !search) return
    // What is found within a moment shows first; when that was cut short, the full search follows and replaces it.
    const show = (r: Answer, last: boolean) => {
      if (n !== asked.current) return false
      const b = r?.status === 200 ? r.body : undefined
      setFound({ words, hits: b?.hits ?? [], note: !b ? "Search did not answer; only titles are shown." : b.partial ? (last ? "Stopped early, so some matches may be missing." : "Still searching…") : b.more ? "Only the newest matches are shown." : "" })
      return !!b?.partial && !last
    }
    const t = setTimeout(() => {
      void search(words, { quick: true }).catch(() => ({} as Answer)).then((r) => {
        if (show(r, false)) void search(words).catch(() => ({} as Answer)).then((r) => show(r, true))
      })
    }, 250)
    return () => clearTimeout(t)
  }, [words, search])

  React.useEffect(() => {
    if (!open) return
    const away = (e: PointerEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false) }
    document.addEventListener("pointerdown", away)
    return () => document.removeEventListener("pointerdown", away)
  }, [open])

  const byId = new Map(chats.map((c) => [c.id, c]))
  const named: SearchHit[] = !words ? [] : chats.filter((c) => { const name = (c.title + " " + c.projectName).toLowerCase(); return each.every((w) => name.includes(w)) }).slice(0, 8).map((c) => ({ chat: c.id }))
  const fresh = found?.words === words ? found : null
  const said = fresh ? fresh.hits.filter((h) => byId.has(h.chat)) : []
  const entries = [...named, ...said]
  // A row's key is its place in its chat, so the highlighted row stays put when the list above it changes; two matches in one
  // message are told apart by their order there.
  const counts = new Map<string, number>()
  const keyOf = (h: SearchHit) => { const base = h.chat + ":" + (h.cursor ?? "title"), n = counts.get(base) ?? 0; counts.set(base, n + 1); return base + ":" + n }
  const waiting = !!search && words.length >= 2 && !fresh
  const choose = (h: SearchHit) => { setOpen(false); pick(h, words) }

  // Arrows, Enter and the list's roles are the shared Command's (cmdk); its own filter is off, the entries are already found.
  return (
    <div ref={box} className={cn("relative w-full", className)}>
      <Command shouldFilter={false} loop className="size-auto overflow-visible bg-transparent p-0"
        onKeyDown={(e) => { if (e.key === "Escape") { e.preventDefault(); if (open && words) setOpen(false); else onClose?.() } }}>
        <CommandInput
          value={q}
          autoFocus={autoFocus}
          onValueChange={(v) => { setQ(v); setOpen(true) }}
          onFocus={() => { setOpen(true); void search?.("", { warm: true }).catch(() => {}) }}
          placeholder="Search chats and projects..."
          aria-label="Search chats"
          className="text-xs placeholder:text-muted-foreground/75 max-md:text-base"
        />
        {open && !!words && (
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
                      {c.archived && <span className="ml-auto shrink-0 rounded border border-border px-1">Archived</span>}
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
            {(waiting || !entries.length || fresh?.note) && (
              <div className="px-2 py-1.5 text-xs text-muted-foreground">
                {waiting ? "Searching what was said…" : !entries.length ? (words.length < 2 && search ? "Type one more letter to search what was said." : "No chat says that.") : fresh?.note}
              </div>
            )}
          </CommandList>
        )}
      </Command>
    </div>
  )
}
