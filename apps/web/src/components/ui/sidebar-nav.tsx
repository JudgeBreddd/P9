import * as React from "react"
import {
  BotIcon,
  PinIcon,
  ChartNoAxesColumnIcon,
  LibraryIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  CircleArrowUpIcon,
  CircleIcon,
  Columns2Icon,
  SettingsIcon,
  ShieldIcon,
  TerminalIcon,
  ZapIcon,
  GitPullRequestIcon,
} from "lucide-react"

import { cn } from "@/lib/utils"
import { Spinner } from "@/components/ui/spinner"
import { Button } from "@/components/ui/button"
import { formatDuration, useElapsed } from "@/components/ui/use-now"
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible"
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip"
import { Tooltip as TooltipPrimitive } from "@base-ui/react/tooltip"

export type SidebarThread = {
  id: string
  title: string
  agent?: string
  projectName?: string
  /** The project's picked icon, drawn before its name (the app makes it). */
  projectIcon?: React.ReactNode
  /** The machine's name, said before the age when 2+ machines are connected (the app picks it). */
  machineIcon?: string
  updated?: string
  elapsed?: string
  /** When its turn began (ms since the epoch): the row counts up from it; elapsed is a fixed figure instead. */
  since?: number
  state?: "running" | "idle" | "stopped" | "needs-review"
  archived?: boolean
  pinned?: boolean
  askable?: boolean
  /** A small icon before the title, marking a kind of chat (an app's own, e.g. a headset); the app gives it its label. */
  titleIcon?: React.ReactNode
  canStop?: boolean
  /** Steps in under the chat that started it: the row is indented, at most three steps on screen. */
  depth?: number
  /** The branch's open pull request, where the screen knows it: its number, draft, checks and hover lines. */
  pr?: { number: number; draft: boolean; checks: string | null; tone?: string; title: string } | null
  /** Its agent's open Asks, waiting on the user's answer while it works: a count beside the age. */
  asks?: number
  /** What a pointer resting on the row shows in a card beside it (the app fills it); read only while the card is open. */
  peek?: () => React.ReactNode
}

function AgentIcon({ agent }: { agent?: string }) {
  const lower = (agent ?? "").toLowerCase()
  if (lower.includes("review")) {
    return <ShieldIcon className="size-3.5 shrink-0 text-muted-foreground/80" aria-hidden="true" />
  }
  if (lower.includes("fast")) {
    return <ZapIcon className="size-3.5 shrink-0 text-muted-foreground/80" aria-hidden="true" />
  }
  return <BotIcon className="size-3.5 shrink-0 text-muted-foreground/80" aria-hidden="true" />
}

// "Working" and for how long, on the shared 1 s clock; the time is left out until it is known. Past a minute the row says
// whole minutes, so the time is short and its width changes once a minute: the chat's title beside it keeps its room.
function WorkingFor({ since, fixed }: { since?: number; fixed?: string }) {
  const s = useElapsed(since)
  const time = since === undefined ? fixed : s >= 3600 ? formatDuration(s) : s >= 60 ? Math.floor(s / 60) + "m" : s >= 1 ? formatDuration(s) : ""
  return <span>Working{time ? " " + time : ""}</span>
}

// A row dragged onto a chat pane carries its chat's id as this type (split view opens it in that pane).
export const CHAT_DRAG = "application/x-p9-chat"

function ThreadCard({
  thread,
  active,
  onSelect,
  menu,
  drag,
  onPr,
}: {
  thread: SidebarThread
  active: boolean
  onSelect: (id: string) => void
  menu?: React.ReactNode // the row's ⋯ menu, beside the card (a button cannot hold a button)
  drag?: boolean
  onPr?: (thread: SidebarThread) => void // a click on the row's PR number (keyboard: the ⋯ menu's Open PR)
}) {
  const running = thread.state === "running"
  const row = (
    <div data-slot="sidebar-thread" data-depth={thread.depth || undefined} className="group/thread relative" style={thread.depth ? { marginLeft: Math.min(thread.depth, 3) * 12 } : undefined}
      draggable={drag || undefined} onDragStart={drag ? (e) => { e.dataTransfer.setData(CHAT_DRAG, thread.id); e.dataTransfer.effectAllowed = "move" } : undefined}>
    <Button
      type="button"
      variant="ghost"
      size="sm"
      data-slot="sidebar-thread-card"
      data-active={active ? "true" : "false"}
      onClick={() => onSelect(thread.id)}
      className={cn(
        "h-auto w-full flex-col items-stretch gap-1 rounded-xl border px-2.5 py-2 text-left transition-colors",
        active
          ? "border-ring/45 bg-accent/85 text-foreground hover:bg-accent"
          : "border-border/60 bg-card/[var(--thread-card,45%)] text-foreground hover:border-border hover:bg-accent/45"
      )}
    >
      {/* Line 1: muted project name + Asks, machine name and age on right. Without a mouse the ⋯ button always shows in the
          top-right corner, so the line leaves the button's width free and the age sits beside it, not under it. The full names
          are the whole line's hover text: under a mouse the row's buttons cover the machine name. */}
      <div title={thread.machineIcon && `${thread.projectName ?? "Workspace"} · ${thread.machineIcon}`}
        className={cn("flex w-full items-center gap-1 text-[11px] leading-none text-muted-foreground", menu && "[@media(hover:none)]:pr-6")}>
        <span data-slot="thread-project" className="mr-auto min-w-0 shrink truncate pr-1">{thread.projectIcon}{thread.projectName ?? "Workspace"}</span>
        {!!thread.asks && (
          <span data-slot="thread-asks" className="mr-0.5 shrink-0 whitespace-nowrap rounded-full border border-(--status-amber)/50 px-1.5 py-0.5 font-medium text-(--status-amber) tabular-nums">
            {thread.asks === 1 ? "1 Ask" : `${thread.asks} Asks`}
          </span>
        )}
        {thread.machineIcon && (
          <span data-slot="thread-machine" className="min-w-0 shrink truncate text-muted-foreground/[var(--thread-time,80%)]">{thread.machineIcon}</span>
        )}
        {thread.machineIcon && thread.updated && <span aria-hidden="true" className="shrink-0 text-muted-foreground/[var(--thread-time,80%)]">·</span>}
        {thread.updated && <span data-slot="thread-updated" className="shrink-0 whitespace-nowrap tabular-nums text-muted-foreground/[var(--thread-time,80%)]">{thread.updated}</span>}
      </div>

      {/* Line 2: normal-weight chat title + agent icon or running status */}
      <div className="flex w-full items-center justify-between gap-2">
        <span data-slot="thread-title" className="min-w-0 flex-1 truncate text-[12.5px] font-normal text-foreground">
          {thread.titleIcon && <span data-slot="thread-title-icon" className="mr-1 inline-flex align-[-2px] text-muted-foreground [&_svg]:size-3.5">{thread.titleIcon}</span>}
          {thread.title}
        </span>
        {running ? (
          <span className="inline-flex shrink-0 items-center gap-1 text-[11px] font-medium text-ring tabular-nums">
            <Spinner className="size-3" aria-hidden="true" />
            <WorkingFor since={thread.since} fixed={thread.elapsed} />
          </span>
        ) : thread.state === "needs-review" ? (
          <span data-slot="thread-needs" className="shrink-0 text-[11px] font-medium text-(--status-amber)">Needs you</span>
        ) : (
          <span className="inline-flex shrink-0 items-center gap-1">
            {thread.pr && (
              <span data-slot="thread-pr" data-draft={thread.pr.draft || undefined} data-checks={thread.pr.checks ?? undefined} data-pr-tone={thread.pr.tone ?? "blue"}
                title={thread.pr.title} onClick={onPr && ((e) => { e.stopPropagation(); onPr(thread) })}
                className={cn("text-[11px] tabular-nums", onPr && "hover:underline")}>
                #{thread.pr.number}
              </span>
            )}
            {thread.pinned && <PinIcon data-slot="thread-pinned" className="size-3 text-muted-foreground/80" aria-label="Pinned" />}
            <AgentIcon agent={thread.agent} />
          </span>
        )}
      </div>
    </Button>
    {menu}
    </div>
  )
  return thread.peek ? <PeekCard peek={thread.peek} row={row} /> : row
}

// A chat's hover card on Base UI's Tooltip (already loaded; it adds no role or tab stop to the row): a mouse resting on the
// row opens it beside the sidebar. A press anywhere on the row (select, the More menu, the start of a drag) cancels a
// pending open and closes an open card, so it never pins open, never pops up beside a menu, and never covers a drop.
export function PeekCard({ peek, row, side = "right" }: { peek: () => React.ReactNode; row: React.ReactElement; side?: "right" | "top" }) {
  return (
    <TooltipPrimitive.Root>
      <TooltipPrimitive.Trigger delay={500} closeDelay={100} render={row} />
      <TooltipPrimitive.Portal>
        <TooltipPrimitive.Positioner side={side} align="start" sideOffset={8} className="isolate z-50">
          <TooltipPrimitive.Popup data-slot="thread-peek" className="z-50 flex w-72 flex-col rounded-lg bg-popover p-2.5 text-sm text-popover-foreground shadow-md ring-1 ring-foreground/10 outline-hidden">
            {peek()}
          </TooltipPrimitive.Popup>
        </TooltipPrimitive.Positioner>
      </TooltipPrimitive.Portal>
    </TooltipPrimitive.Root>
  )
}

export function SidebarNav({
  activeId,
  threads,
  archivedThreads,
  onSelect,
  menu,
  drag,
  onPr,
  className,
}: {
  activeId: string
  threads: SidebarThread[]
  archivedThreads: SidebarThread[]
  onSelect: (id: string) => void
  menu?: (thread: SidebarThread) => React.ReactNode
  drag?: boolean // the chats' rows can be dragged onto a chat pane (CHAT_DRAG)
  onPr?: (thread: SidebarThread) => void
  className?: string
}) {
  const [showAll, setShowAll] = React.useState(false)
  const [archivedOpen, setArchivedOpen] = React.useState(false)
  const [scrolling, setScrolling] = React.useState(false)
  const scrollTimer = React.useRef<number | null>(null)

  React.useEffect(() => {
    return () => {
      if (scrollTimer.current !== null) window.clearTimeout(scrollTimer.current)
    }
  }, [])

  const handleScroll = () => {
    setScrolling(true)
    if (scrollTimer.current !== null) window.clearTimeout(scrollTimer.current)
    scrollTimer.current = window.setTimeout(() => setScrolling(false), 600)
  }

  // The cut takes whole families (a top-level row and the workers listed under it), as the old sidebar did: a family shows when
  // its first row is in the first 10, or a row in it is running, waits on you, is pinned or is on screen. A group is never split
  // and a worker never shows without its lead.
  const keep = new Set<number>()
  if (!showAll) for (let i = 0, j = 1; i < threads.length; i = j++) {
    while (j < threads.length && threads[j].depth) j++
    if (i < 10 || threads.slice(i, j).some((t) => t.state === "running" || t.state === "needs-review" || t.pinned || t.id === activeId))
      for (let k = i; k < j; k++) keep.add(k)
  }
  const shown = showAll ? threads : threads.filter((_, i) => keep.has(i))
  const hiddenCount = threads.length - shown.length

  return (
    <div
      data-slot="sidebar-nav"
      data-scrolling={scrolling ? "true" : "false"}
      onScroll={handleScroll}
      className={cn(
        "next-scroll next-scroll-hover next-fade-b flex min-h-0 flex-1 flex-col gap-3.5 overflow-y-auto pr-0.5 pb-4",
        className
      )}
    >
      {/* The chats, one list (first 10, the rest of a group they cut, and any running or waiting on you, then Show N more) */}
      <section data-slot="sidebar-chats" aria-label="Chats" className="flex flex-col gap-1.5">
        {!threads.length && <div className="px-1 text-[11.5px] text-muted-foreground/[var(--thread-time,70%)]">No chats</div>}
        {shown.map((t) => (
          <ThreadCard
            key={t.id}
            thread={t}
            active={t.id === activeId}
            onSelect={onSelect}
            menu={menu?.(t)}
            drag={drag}
            onPr={onPr}
          />
        ))}
        {hiddenCount > 0 && (
          <Button
            type="button"
            variant="ghost"
            size="xs"
            data-slot="sidebar-show-more"
            onClick={() => setShowAll(true)}
            className="h-7 w-full justify-center rounded-lg text-[11.5px] text-muted-foreground hover:bg-accent/50 hover:text-foreground"
          >
            Show {hiddenCount} more
          </Button>
        )}
      </section>

      {/* Archived group (collapsible, last) */}
      <Collapsible
        open={archivedOpen}
        onOpenChange={setArchivedOpen}
        data-slot="sidebar-archived-group"
        className="mt-auto border-t border-border pt-2"
      >
        <CollapsibleTrigger
          render={
            <Button
              type="button"
              variant="ghost"
              size="xs"
              className="h-7 w-full justify-between rounded-lg px-1.5 text-[12px] text-muted-foreground hover:bg-accent/50 hover:text-foreground"
            />
          }
        >
          <span className="flex items-center gap-1.5">
            {archivedOpen ? (
              <ChevronDownIcon className="size-3.5" />
            ) : (
              <ChevronRightIcon className="size-3.5" />
            )}
            Archived
          </span>
          <span data-slot="sidebar-archived-count" className="tabular-nums">
            {archivedThreads.length}
          </span>
        </CollapsibleTrigger>
        <CollapsibleContent className="mt-1.5 flex flex-col gap-1.5">
          {archivedThreads.map((t) => (
            <ThreadCard
              key={t.id}
              thread={t}
              active={t.id === activeId}
              onSelect={onSelect}
            menu={menu?.(t)}
              onPr={onPr}
            />
          ))}
        </CollapsibleContent>
      </Collapsible>
    </div>
  )
}

/* Quiet single-row icon footer: Usage, GitHub, Terminal, Split view, Library, Updates, Settings. The buttons shrink
   together at the narrowest sidebar, so the last one never hangs past its edge. */
// The page of every project, schedule, macro and skill (next/library.tsx): its name everywhere it is shown.
export const LIBRARY = "Library"

export type SidebarFooterAction = "usage" | "github" | "terminal" | "split" | "library" | "updates" | "settings"

const FOOTER_ITEMS: { id: SidebarFooterAction; label: string; Icon: React.ComponentType<{ className?: string }> }[] = [
  { id: "usage", label: "Usage", Icon: ChartNoAxesColumnIcon },
  { id: "github", label: "GitHub", Icon: GitPullRequestIcon },
  { id: "terminal", label: "Terminal", Icon: TerminalIcon },
  { id: "split", label: "Split view", Icon: Columns2Icon },
  { id: "library", label: LIBRARY, Icon: LibraryIcon },
  { id: "updates", label: "Updates", Icon: CircleArrowUpIcon },
  { id: "settings", label: "Settings", Icon: SettingsIcon },
]

// What the Updates arrow says when it is not grey. downloading: the arrow fills from the bottom with percent, or its ring
// pulses while percent is unknown or too small to see. label names the state and not the number, so a screen reader hears it once.
export type UpdateArrow = { tone: "downloading" | "ready" | "waiting"; label: string; percent?: number | null }

// The Updates arrow as its state draws it, for the sidebar's foot and a phone drawer's Updates button.
export function UpdateIcon({ update }: { update?: UpdateArrow | null }) {
  const filled = update?.tone === "downloading" ? update.percent : undefined
  if (update?.tone !== "downloading")
    return <CircleArrowUpIcon className={cn("size-4", update?.tone === "ready" && "text-(--status-green)", update?.tone === "waiting" && "text-(--status-amber)")} />
  return (
    <span className="relative inline-flex">
      <CircleArrowUpIcon className="size-4" />
      {filled == null || filled < 10 // under that the fill cannot be seen
        ? <CircleIcon data-slot="update-pulse" className="absolute inset-0 size-4 animate-pulse text-ring motion-reduce:animate-none" />
        : <CircleArrowUpIcon data-slot="update-fill" className="absolute inset-0 size-4 text-ring transition-[clip-path] duration-500 motion-reduce:transition-none"
            style={{ clipPath: `inset(${100 - filled}% 0 0 0)` }} />}
    </span>
  )
}

export function SidebarFooter({
  active,
  onAction,
  update,
  className,
}: {
  active?: SidebarFooterAction | null
  onAction: (action: SidebarFooterAction) => void
  // The Updates arrow: undefined hides it (a window with no updater), null leaves it grey.
  update?: UpdateArrow | null
  className?: string
}) {
  return (
    <div
      data-slot="sidebar-footer"
      className={cn("flex shrink-0 items-center gap-0.5 border-t border-border pt-2.5", className)}
    >
      {FOOTER_ITEMS.filter(({ id }) => id !== "updates" || update !== undefined).map(({ id, label, Icon }) => {
        const arrow = id === "updates" ? update : null
        const name = arrow?.label ?? label
        const filled = arrow?.tone === "downloading" ? arrow.percent : undefined
        return (
          <Tooltip key={id}>
            <TooltipTrigger
              render={
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  data-slot={`sidebar-footer-${id}`}
                  data-update={arrow?.tone}
                  aria-label={name}
                  aria-pressed={active === id}
                  onClick={() => onAction(id)}
                  className={cn(
                    "h-8 w-8 min-w-0 shrink rounded-lg",
                    // A state's colour stays under the pointer, where its hover text is read.
                    arrow?.tone === "ready" ? "text-(--status-green) hover:bg-accent/60 hover:text-(--status-green)"
                      : arrow?.tone === "waiting" ? "text-(--status-amber) hover:bg-accent/60 hover:text-(--status-amber)"
                      : arrow?.tone === "downloading" ? "text-muted-foreground hover:bg-accent/60 hover:text-muted-foreground"
                      : active === id ? "bg-accent text-foreground"
                      : "text-muted-foreground hover:bg-accent/60 hover:text-foreground"
                  )}
                />
              }
            >
              {id === "updates" ? <UpdateIcon update={arrow} /> : <Icon className="size-4" />}
            </TooltipTrigger>
            <TooltipContent side="top">{filled == null ? name : `${name}: ${filled}%`}</TooltipContent>
          </Tooltip>
        )
      })}
    </div>
  )
}
