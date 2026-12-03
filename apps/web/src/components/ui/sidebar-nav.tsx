import * as React from "react"
import { ActivityIcon, ChevronDownIcon, ChevronRightIcon, PlusIcon, SettingsIcon } from "lucide-react"

import { cn } from "@/lib/utils"
import { Button } from "@/components/ui/button"

export type SidebarThread = {
  id: string
  title: string
  project?: string
  branch?: string
  updated?: string
  state?: "running" | "idle" | "stopped" | "needs-review"
  pinned?: boolean
  archived?: boolean
}

export type SidebarProject = {
  id: string
  name: string
  threads: SidebarThread[]
}

function StateDot({ state }: { state?: SidebarThread["state"] }) {
  if (state === "running") {
    return <span className="size-1.5 shrink-0 rounded-full bg-success" aria-hidden="true" />
  }
  if (state === "needs-review") {
    return <span className="size-1.5 shrink-0 rounded-full bg-status-interrupted" aria-hidden="true" />
  }
  return <span className="size-1.5 shrink-0 rounded-full bg-muted-foreground/40" aria-hidden="true" />
}

export function SidebarNav({
  activeId,
  activeRunningCount = 0,
  projects,
  recentThreads,
  archivedCount,
  archivedThreads,
  onSelect,
  onNewProject,
  className,
}: {
  activeId: string
  activeRunningCount?: number
  projects: SidebarProject[]
  recentThreads: SidebarThread[]
  archivedCount: number
  archivedThreads: SidebarThread[]
  onSelect: (id: string) => void
  onNewProject?: () => void
  className?: string
}) {
  const [openProjects, setOpenProjects] = React.useState<Record<string, boolean>>(() =>
    Object.fromEntries(projects.map((p, idx) => [p.id, idx === 0]))
  )
  const [showArchived, setShowArchived] = React.useState(false)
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

  const toggleProject = (id: string) =>
    setOpenProjects((prev) => ({ ...prev, [id]: !prev[id] }))

  return (
    <div
      data-slot="sidebar-nav"
      data-scrolling={scrolling ? "true" : "false"}
      onScroll={handleScroll}
      className={cn(
        "next-scroll next-scroll-hover next-fade-b flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto pr-0.5 pb-4",
        className
      )}
    >
      <section className="flex flex-col gap-1">
        <div className="flex items-center justify-between gap-2 px-1">
          <div className="flex items-center gap-2">
            <span className="text-[10.5px] font-medium uppercase tracking-[0.07em] text-muted-foreground">
              Projects
            </span>
            {activeRunningCount > 0 && (
              <span
                data-slot="sidebar-active-count"
                className="inline-flex items-center gap-1 rounded-full bg-card px-1.5 py-0.5 text-[10.5px] font-medium text-muted-foreground tabular-nums"
              >
                <span className="size-1.5 rounded-full bg-success" aria-hidden="true" />
                {activeRunningCount} active
              </span>
            )}
          </div>
          {onNewProject && (
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              aria-label="New project"
              onClick={onNewProject}
              className="size-5 text-muted-foreground hover:text-foreground"
            >
              <PlusIcon className="size-3.5" />
            </Button>
          )}
        </div>
        <div className="flex flex-col gap-0.5">
          {projects.map((project) => {
            const expanded = Boolean(openProjects[project.id])
            return (
              <div key={project.id} className="flex flex-col">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  aria-expanded={expanded}
                  onClick={() => toggleProject(project.id)}
                  className="h-7 w-full justify-start gap-1.5 rounded-lg px-1.5 text-left text-[12.5px] font-medium text-foreground hover:bg-accent/60"
                >
                  {expanded ? (
                    <ChevronDownIcon className="size-3.5 shrink-0 text-muted-foreground" />
                  ) : (
                    <ChevronRightIcon className="size-3.5 shrink-0 text-muted-foreground" />
                  )}
                  <span className="min-w-0 flex-1 truncate text-left">{project.name}</span>
                </Button>
                {expanded && project.threads.length > 0 && (
                  <div className="flex flex-col gap-0.5 pl-4">
                    {project.threads.map((t) => {
                      const isActive = t.id === activeId
                      return (
                        <Button
                          key={t.id}
                          type="button"
                          variant="ghost"
                          size="sm"
                          data-slot="sidebar-menu-sub-button"
                          data-active={isActive ? "true" : "false"}
                          onClick={() => onSelect(t.id)}
                          className={cn(
                            "h-7 w-full justify-start gap-2 rounded-lg border px-2 text-left text-[12.5px]",
                            isActive
                              ? "border-ring/50 bg-accent font-medium text-foreground"
                              : "border-transparent font-normal text-muted-foreground hover:bg-accent/50 hover:text-foreground"
                          )}
                        >
                          <StateDot state={t.state} />
                          <span className="min-w-0 flex-1 truncate text-left">{t.title}</span>
                          {t.updated && (
                            <span className="shrink-0 text-[11px] text-muted-foreground/80 tabular-nums">
                              {t.updated}
                            </span>
                          )}
                        </Button>
                      )
                    })}
                  </div>
                )}
              </div>
            )
          })}
        </div>
      </section>

      <section className="flex flex-col gap-1">
        <div className="px-1 text-[10.5px] font-medium uppercase tracking-[0.07em] text-muted-foreground">
          Recent
        </div>
        <div className="flex flex-col gap-0.5">
          {recentThreads.map((t) => {
            const isActive = t.id === activeId
            return (
              <Button
                key={t.id}
                type="button"
                variant="ghost"
                size="sm"
                data-slot="sidebar-menu-button"
                data-active={isActive ? "true" : "false"}
                onClick={() => onSelect(t.id)}
                className={cn(
                  "h-7 w-full justify-start gap-2 rounded-lg border px-2 text-left text-[12.5px]",
                  isActive
                    ? "border-ring/50 bg-accent font-medium text-foreground"
                    : "border-transparent font-normal text-muted-foreground hover:bg-accent/50 hover:text-foreground"
                )}
              >
                <span className="min-w-0 flex-1 truncate text-left">{t.title}</span>
                {t.updated && (
                  <span className="shrink-0 text-[11px] text-muted-foreground/80 tabular-nums">
                    {t.updated}
                  </span>
                )}
              </Button>
            )
          })}
        </div>
      </section>

      <section className="mt-auto border-t border-border pt-2">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          aria-expanded={showArchived}
          onClick={() => setShowArchived((v) => !v)}
          className="h-7 w-full justify-between rounded-lg px-1.5 text-[12px] text-muted-foreground hover:bg-accent/50 hover:text-foreground"
        >
          <span className="flex items-center gap-1.5">
            {showArchived ? (
              <ChevronDownIcon className="size-3.5" />
            ) : (
              <ChevronRightIcon className="size-3.5" />
            )}
            Archived
          </span>
          <span className="tabular-nums">{archivedCount}</span>
        </Button>
        {showArchived && (
          <div className="mt-1 flex flex-col gap-0.5 pl-4">
            {archivedThreads.map((t) => (
              <Button
                key={t.id}
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => onSelect(t.id)}
                className="h-7 w-full justify-start truncate rounded-lg px-2 text-left text-[12px] text-muted-foreground hover:bg-accent/50 hover:text-foreground"
              >
                <span className="min-w-0 flex-1 truncate text-left">{t.title}</span>
              </Button>
            ))}
          </div>
        )}
      </section>
    </div>
  )
}

/* Solid Glass sidebar footer menu pattern (data-slot="sidebar-footer" + "sidebar-menu-button"). */
export function SidebarFooter({
  usageActive,
  onOpenUsage,
  onOpenSettings,
  className,
}: {
  usageActive?: boolean
  onOpenUsage: () => void
  onOpenSettings: () => void
  className?: string
}) {
  return (
    <div
      data-slot="sidebar-footer"
      className={cn("flex shrink-0 flex-col gap-1 border-t border-border pt-2.5", className)}
    >
      <div data-slot="sidebar-menu" className="grid grid-cols-2 gap-1">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          data-slot="sidebar-menu-button"
          data-active={usageActive ? "true" : "false"}
          onClick={onOpenUsage}
          className={cn(
            "h-8 justify-start gap-2 rounded-lg px-2.5 text-left text-[12.5px] font-medium",
            usageActive
              ? "bg-accent text-foreground"
              : "text-muted-foreground hover:bg-accent/60 hover:text-foreground"
          )}
        >
          <ActivityIcon className="size-3.5 shrink-0" />
          <span className="truncate">Usage</span>
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          data-slot="sidebar-menu-button"
          onClick={onOpenSettings}
          className="h-8 justify-start gap-2 rounded-lg px-2.5 text-left text-[12.5px] font-medium text-muted-foreground hover:bg-accent/60 hover:text-foreground"
        >
          <SettingsIcon className="size-3.5 shrink-0" />
          <span className="truncate">Settings</span>
        </Button>
      </div>
    </div>
  )
}
