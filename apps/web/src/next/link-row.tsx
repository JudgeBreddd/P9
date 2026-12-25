import * as React from "react"
import { XIcon } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { PeekCard } from "@/components/ui/sidebar-nav"
import { agentColour } from "./at-names.mjs"
import PrRow from "./pr-row"
import { ThreadPeek } from "./thread-peek"

type Linked = React.ComponentProps<typeof ThreadPeek>["c"] & { id: string; agentId?: string }
type PrProps = { chat: string; draft: string; pane?: boolean; onRemove: (nextDraft: string) => void; onRefs?: (tones: Record<number, string>) => void }
const ACROSS = 4

// The chats this one is linked to (and any #N PRs/issues in the draft), under the message box: the newest first. Wide: up
// to four names, each with its x, then +N for the rest. Compact (a phone): the newest and how many more, as one button. +N
// and the compact button list the links, each with its x. A name opens that chat; resting on it shows the side bar's hover card.
export default function LinkRow({ links, compact, onOpen, onUnlink, pr }: {
  links: Linked[]
  compact: boolean
  onOpen: (id: string) => void
  onUnlink: (chat: Linked) => void
  pr?: PrProps
}) {
  const [listed, setListed] = React.useState(false)
  const name = (c: Linked, card = true) => {
    const button = (
      <Button type="button" variant="ghost" size="xs" data-slot="link-name" onClick={() => { setListed(false); onOpen(c.id) }}
        className="h-6 min-w-0 shrink justify-start px-1 text-xs font-semibold" style={{ color: agentColour(c.agentId) }}>
        <span className="truncate">@{c.title}</span>
      </Button>
    )
    return card ? <PeekCard peek={() => <ThreadPeek c={c} />} side="top" row={button} /> : button
  }
  const x = (c: Linked) => (
    <Button type="button" variant="ghost" size="icon-xs" aria-label={`Unlink ${c.title}`} title="Unlink: the two chats can no longer read or message each other" onClick={() => onUnlink(c)}
      className="size-5 shrink-0 text-muted-foreground hover:text-foreground max-md:size-8">
      <XIcon className="size-3" />
    </Button>
  )
  const across = compact ? [] : links.slice(0, ACROSS), more = links.length - (compact ? 1 : across.length)
  if (listed && !compact && !more) setListed(false) // its last one unlinked: the next +N starts closed
  return (
    <>
      {pr && <PrRow chat={pr.chat} draft={pr.draft} compact={compact} pane={pr.pane} onRemove={pr.onRemove} onRefs={pr.onRefs} />}
      {links.length > 0 && (
        <div data-slot="link-row" role="group" aria-label="Linked chats" className="flex min-w-0 items-center gap-1.5 px-1">
          {across.map((c) => <span key={c.id} data-slot="link" className="flex max-w-48 min-w-0 items-center">{name(c)}{x(c)}</span>)}
          {(compact || more > 0) && (
            <Popover open={listed} onOpenChange={setListed}>
              <PopoverTrigger render={
                <Button type="button" variant="ghost" size="xs" data-slot="link-more" aria-label={compact ? `Linked chats: ${links.length}` : `${more} more linked chats`} className="h-6 min-w-0 shrink px-1 text-xs text-muted-foreground max-md:h-8">
                  {compact && <span className="truncate font-semibold" style={{ color: agentColour(links[0].agentId) }}>@{links[0].title}</span>}
                  {more > 0 && <span className="shrink-0 tabular-nums">+{more}</span>}
                </Button>
              } />
              <PopoverContent side="top" align="start" data-slot="link-list" className="max-h-72 gap-0.5 overflow-y-auto p-1">
                {(compact ? links : links.slice(ACROSS)).map((c) => <div key={c.id} data-slot="link" className="flex min-w-0 items-center justify-between">{name(c, false)}{x(c)}</div>)}
              </PopoverContent>
            </Popover>
          )}
        </div>
      )}
    </>
  )
}
