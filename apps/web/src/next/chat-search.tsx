// The top search ("Search chats and projects…"): a dropdown under the box, never a filter on the chat list. Chats whose
// title or project holds the words come first, then every place the words were said in a chat, Claude's and Codex's
// alike (the daemon's GET /chat/search hits, chat.mjs search): its chat, project and agent, an Archived mark, and the
// lines around it with the words marked. Picking one hands it to pick, which opens that chat at that message.
import * as React from "react"
import { Command, CommandInput } from "@/components/ui/command"
import { cn } from "@/lib/utils"
import { lazy } from "./lazy"

// Drawn only once something is typed, so its code is no part of the startup.
const SearchResults = lazy(() => import("./chat-search-results"))

export type Chat = { id: string; title: string; agent: string; projectName: string; archived: boolean }
// from: a prompt another chat or P9 sent (its id, true when unknown), named as the chat names it.
// at, n: where the words the hit is at start in text, and how long they are.
export type SearchHit = { chat: string; cursor?: number; who?: "you" | "agent"; from?: string | true; fromTitle?: string; text?: string; at?: number; n?: number }
type Answer = { status?: number; body?: { hits?: SearchHit[]; more?: boolean; partial?: boolean } }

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
  const words = q.trim(), each = [...new Set(words.toLowerCase().split(/\s+/).filter(Boolean))]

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
          <React.Suspense fallback={null}>
            <SearchResults entries={entries} byId={byId} each={each} choose={choose}
              note={waiting ? "Searching what was said…" : !entries.length ? (words.length < 2 && search ? "Type one more letter to search what was said." : "No chat says that.") : fresh?.note} />
          </React.Suspense>
        )}
      </Command>
    </div>
  )
}
