import * as React from "react"
import {
  BotIcon,
  PinIcon,
  ChartNoAxesColumnIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  Columns2Icon,
  Loader2Icon,
  SettingsIcon,
  ShieldIcon,
  TerminalIcon,
  ZapIcon,
} from "lucide-react"

import { cn } from "@/lib/utils"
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

export type SidebarThread = {
  id: string
  title: string
  agent?: string
  projectName?: string
  updated?: string
  elapsed?: string
  /** When its turn began (ms since the epoch): the row counts up from it; elapsed is a fixed figure instead. */
  since?: number
  state?: "running" | "idle" | "stopped" | "needs-review"
  archived?: boolean
  pinned?: boolean
  askable?: boolean
  canStop?: boolean
  /** Steps in under the chat that started it: the row is indented, at most three steps on screen. */
  depth?: number
  /** The branch's open pull request, where the screen knows it: its number, draft, checks and hover lines. */
  pr?: { number: number; draft: boolean; checks: string | null; title: string } | null
  /** Its agent's open Asks, waiting on the user's answer while it works: a count beside the age. */
  asks?: number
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

function ThreadCard({
  thread,
  active,
  onSelect,
  menu,
}: {
  thread: SidebarThread
  active: boolean
  onSelect: (id: string) => void
  menu?: React.ReactNode // the row's ⋯ menu, beside the card (a button cannot hold a button)
}) {
  const running = thread.state === "running"
  return (
    <div data-slot="sidebar-thread" data-depth={thread.depth || undefined} className="group/thread relative" style={thread.depth ? { marginLeft: Math.min(thread.depth, 3) * 12 } : undefined}>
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
          : "border-border/60 bg-card/45 text-foreground hover:border-border hover:bg-accent/45"
      )}
    >
      {/* Line 1: muted project name + age on right */}
      <div className="flex w-full items-center justify-between gap-2 text-[11px] leading-none text-muted-foreground">
        <span className="min-w-0 truncate">{thread.projectName ?? "Workspace"}</span>
        <span className="inline-flex shrink-0 items-center gap-1.5">
          {!!thread.asks && (
            <span data-slot="thread-asks" className="rounded-full border border-ring/50 px-1.5 py-0.5 font-medium text-ring tabular-nums">
              {thread.asks === 1 ? "1 Ask" : `${thread.asks} Asks`}
            </span>
          )}
          {thread.updated && <span className="tabular-nums text-muted-foreground/80">{thread.updated}</span>}
        </span>
      </div>

      {/* Line 2: normal-weight chat title + agent icon or running status */}
      <div className="flex w-full items-center justify-between gap-2">
        <span data-slot="thread-title" className="min-w-0 flex-1 truncate text-[12.5px] font-normal text-foreground">
          {thread.title}
        </span>
        {running ? (
          <span className="inline-flex shrink-0 items-center gap-1 text-[11px] font-medium text-ring tabular-nums">
            <Loader2Icon className="size-3 animate-spin" aria-hidden="true" />
            <WorkingFor since={thread.since} fixed={thread.elapsed} />
          </span>
        ) : thread.state === "needs-review" ? (
          <span data-slot="thread-needs" className="shrink-0 text-[11px] font-medium text-ring">Needs you</span>
        ) : (
          <span className="inline-flex shrink-0 items-center gap-1">
            {thread.pr && (
              <span data-slot="thread-pr" data-draft={thread.pr.draft || undefined} data-checks={thread.pr.checks ?? undefined} title={thread.pr.title}
                className={cn("text-[11px] tabular-nums", thread.pr.checks === "FAILURE" || thread.pr.checks === "ERROR" ? "text-destructive" : "text-muted-foreground", thread.pr.draft && "opacity-70")}>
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
}

export function SidebarNav({
  activeId,
  workingThreads,
  settledThreads,
  archivedThreads,
  onSelect,
  menu,
  className,
}: {
  activeId: string
  workingThreads: SidebarThread[]
  settledThreads: SidebarThread[]
  archivedThreads: SidebarThread[]
  onSelect: (id: string) => void
  menu?: (thread: SidebarThread) => React.ReactNode
  className?: string
}) {
  const [settledOpen, setSettledOpen] = React.useState(true)
  const [showAllSettled, setShowAllSettled] = React.useState(false)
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

  const visibleSettled = showAllSettled ? settledThreads : settledThreads.slice(0, 10)
  const hiddenSettledCount = Math.max(0, settledThreads.length - visibleSettled.length)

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
      {/* Working group */}
      <section data-slot="sidebar-working-group" className="flex flex-col gap-1.5">
        <div className="flex items-center justify-between px-1">
          <span className="text-[10.5px] font-medium uppercase tracking-[0.07em] text-muted-foreground">
            Working
          </span>
          <span
            data-slot="sidebar-working-count"
            className="text-[11px] text-muted-foreground tabular-nums"
          >
            {workingThreads.length}
          </span>
        </div>
        {workingThreads.length > 0 ? (
          <div className="flex flex-col gap-1.5">
            {workingThreads.map((t) => (
              <ThreadCard
                key={t.id}
                thread={t}
                active={t.id === activeId}
                onSelect={onSelect}
              menu={menu?.(t)}
              />
            ))}
          </div>
        ) : (
          <div className="px-1 text-[11.5px] text-muted-foreground/70">Nothing running</div>
        )}
      </section>

      {/* Settled group (collapsible, first 10 + Show N more) */}
      <Collapsible
        open={settledOpen}
        onOpenChange={setSettledOpen}
        data-slot="sidebar-settled-group"
        className="flex flex-col gap-1.5"
      >
        <CollapsibleTrigger
          render={
            <Button
              type="button"
              variant="ghost"
              size="xs"
              className="h-6 w-full justify-between rounded-md px-1 text-muted-foreground hover:bg-accent/50 hover:text-foreground"
            />
          }
        >
          <span className="flex items-center gap-1 text-[10.5px] font-medium uppercase tracking-[0.07em]">
            {settledOpen ? (
              <ChevronDownIcon className="size-3" />
            ) : (
              <ChevronRightIcon className="size-3" />
            )}
            Settled
          </span>
          <span
            data-slot="sidebar-settled-count"
            className="text-[11px] tabular-nums"
          >
            {settledThreads.length}
          </span>
        </CollapsibleTrigger>

        <CollapsibleContent className="flex flex-col gap-1.5">
          {visibleSettled.map((t) => (
            <ThreadCard
              key={t.id}
              thread={t}
              active={t.id === activeId}
              onSelect={onSelect}
            menu={menu?.(t)}
            />
          ))}
          {hiddenSettledCount > 0 && (
            <Button
              type="button"
              variant="ghost"
              size="xs"
              data-slot="sidebar-show-more"
              onClick={() => setShowAllSettled(true)}
              className="h-7 w-full justify-center rounded-lg text-[11.5px] text-muted-foreground hover:bg-accent/50 hover:text-foreground"
            >
              Show {hiddenSettledCount} more
            </Button>
          )}
        </CollapsibleContent>
      </Collapsible>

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
            />
          ))}
        </CollapsibleContent>
      </Collapsible>
    </div>
  )
}

/* Quiet single-row icon footer: Usage, Terminal, Split view, Settings. */
export type SidebarFooterAction = "usage" | "terminal" | "split" | "settings"

const FOOTER_ITEMS: { id: SidebarFooterAction; label: string; Icon: React.ComponentType<{ className?: string }> }[] = [
  { id: "usage", label: "Usage", Icon: ChartNoAxesColumnIcon },
  { id: "terminal", label: "Terminal", Icon: TerminalIcon },
  { id: "split", label: "Split view", Icon: Columns2Icon },
  { id: "settings", label: "Settings", Icon: SettingsIcon },
]

export function SidebarFooter({
  active,
  onAction,
  className,
}: {
  active?: SidebarFooterAction | null
  onAction: (action: SidebarFooterAction) => void
  className?: string
}) {
  return (
    <div
      data-slot="sidebar-footer"
      className={cn("flex shrink-0 items-center gap-1 border-t border-border pt-2.5", className)}
    >
      {FOOTER_ITEMS.map(({ id, label, Icon }) => (
        <Tooltip key={id}>
          <TooltipTrigger
            render={
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                data-slot={`sidebar-footer-${id}`}
                aria-label={label}
                aria-pressed={active === id}
                onClick={() => onAction(id)}
                className={cn(
                  "size-8 rounded-lg",
                  active === id
                    ? "bg-accent text-foreground"
                    : "text-muted-foreground hover:bg-accent/60 hover:text-foreground"
                )}
              />
            }
          >
            <Icon className="size-4" />
          </TooltipTrigger>
          <TooltipContent side="top">{label}</TooltipContent>
        </Tooltip>
      ))}
    </div>
  )
}
