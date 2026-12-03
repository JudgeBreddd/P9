import * as React from "react"
import { ChevronDownIcon, ChevronRightIcon, PlusIcon, StarIcon } from "lucide-react"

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
  pinnedThread,
  projects,
  recentThreads,
  archivedCount,
  archivedThreads,
  onSelect,
  onNewProject,
  className,
}: {
  activeId: string
  pinnedThread?: SidebarThread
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

  const toggleProject = (id: string) =>
    setOpenProjects((prev) => ({ ...prev, [id]: !prev[id] }))

  return (
    <div data-slot="sidebar-nav" className={cn("flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto pr-0.5", className)}>
      {pinnedThread && (
        <section className="flex flex-col gap-1.5">
          <div className="px-1 text-[10.5px] font-medium uppercase tracking-[0.07em] text-muted-foreground">
            Active
          </div>
          <Button
            type="button"
            variant="ghost"
            onClick={() => onSelect(pinnedThread.id)}
            className={cn(
              "h-auto w-full flex-col items-stretch gap-0.5 rounded-xl border px-2.5 py-2 text-left transition-colors",
              pinnedThread.id === activeId
                ? "border-ring/70 bg-accent text-foreground"
                : "border-border bg-card text-foreground hover:border-input hover:bg-accent/60"
            )}
          >
            <span className="flex items-center gap-2">
              <StateDot state={pinnedThread.state} />
              <span className="min-w-0 flex-1 truncate text-[13px] font-medium">
                {pinnedThread.title}
              </span>
              <StarIcon className="size-3.5 shrink-0 fill-ring text-ring" />
            </span>
            {pinnedThread.branch && (
              <span className="pl-3.5 font-mono text-[11px] text-muted-foreground">
                {pinnedThread.branch}
              </span>
            )}
          </Button>
        </section>
      )}

      <section className="flex flex-col gap-1">
        <div className="flex items-center justify-between px-1">
          <span className="text-[10.5px] font-medium uppercase tracking-[0.07em] text-muted-foreground">
            Projects
          </span>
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
                    {project.threads.map((t) => (
                      <Button
                        key={t.id}
                        type="button"
                        variant="ghost"
                        size="sm"
                        onClick={() => onSelect(t.id)}
                        className={cn(
                          "h-7 w-full justify-start gap-2 rounded-lg px-2 text-left text-[12.5px] font-normal",
                          t.id === activeId
                            ? "bg-accent text-foreground"
                            : "text-muted-foreground hover:bg-accent/50 hover:text-foreground"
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
                    ))}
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
          {recentThreads.map((t) => (
            <Button
              key={t.id}
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => onSelect(t.id)}
              className={cn(
                "h-7 w-full justify-start gap-2 rounded-lg px-2 text-left text-[12.5px] font-normal",
                t.id === activeId
                  ? "bg-accent text-foreground"
                  : "text-muted-foreground hover:bg-accent/50 hover:text-foreground"
              )}
            >
              <span className="min-w-0 flex-1 truncate text-left">{t.title}</span>
              {t.updated && (
                <span className="shrink-0 text-[11px] text-muted-foreground/80 tabular-nums">
                  {t.updated}
                </span>
              )}
            </Button>
          ))}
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
