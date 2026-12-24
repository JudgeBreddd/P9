import * as React from "react"
import {
  ChevronDownIcon,
  Code2Icon,
  CopyIcon,
  FolderOpenIcon,
  GitBranchIcon,
  PlayIcon,
  PlusIcon,
  SquareIcon,
  TerminalIcon,
} from "lucide-react"

import { cn } from "@/lib/utils"
import { Button } from "@/components/ui/button"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Panel } from "@/components/ui/panel"
import { StatusGlyph } from "@/components/ui/status-glyph"

export type WorkspaceScript = {
  id: string
  name: string
  command: string
  running: boolean
}

export type WorkspaceInfo = {
  folder: string
  hasGit: boolean
  branch: string | null
  status: string
  scripts: WorkspaceScript[]
}

/** The card's sections a user can switch off; the rest of the card (macros, buttons, usage) comes in as children. */
export type WorkspaceSection = "machine" | "dev" | "tasks" | "scripts" | "git"

export type WorkspaceTask = {
  id: string
  title: string
  kind: string
  status: string
  elapsed: string
}

function TaskRow({ task, onStop }: { task: WorkspaceTask; onStop?: (id: string) => void }) {
  return (
    <div
      data-slot="workspace-task-row"
      className="flex items-center justify-between gap-2 rounded-xl border border-border bg-card px-2.5 py-1.5"
    >
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-1.5 text-[12px] font-medium text-foreground">
          <StatusGlyph activity="running" />
          <span className="truncate">{task.title}</span>
        </div>
        <div className="truncate font-mono text-[10.5px] text-muted-foreground">
          {task.kind} · {task.elapsed}
        </div>
      </div>
      {onStop && <Button
        type="button"
        variant="ghost"
        size="icon-xs"
        aria-label={`Stop ${task.title}`}
        onClick={() => onStop(task.id)}
        className="size-6 shrink-0 rounded-md text-muted-foreground hover:bg-destructive/15 dark:hover:bg-destructive/15 hover:text-destructive focus-visible:text-destructive active:text-destructive"
      >
        <SquareIcon className="size-3 fill-current" />
      </Button>}
    </div>
  )
}

const sectionTrigger =
  "flex h-6 w-full items-center justify-between rounded-md px-0.5 text-[10.5px] font-medium uppercase tracking-[0.07em] text-muted-foreground outline-none hover:text-foreground focus-visible:text-foreground"

export function WorkspacePanel({
  serverLabel,
  server,
  serverOnline = true,
  workspace,
  onClose,
  onOpenFolder,
  onOpenDev,
  onOpenExternal,
  onToggleScript,
  onAddScript,
  onInitGit,
  git,
  tasks = [],
  onStopTask,
  hidden = [],
  actions,
  children,
  className,
}: {
  serverLabel: string
  /** Drawn in place of the machine's name, where it opens a menu. */
  server?: React.ReactNode
  serverOnline?: boolean
  workspace: WorkspaceInfo
  onClose?: () => void
  /** Background tasks; only running ones show. Hidden when none run, one runs as a row, more as an accordion. */
  tasks?: WorkspaceTask[]
  onStopTask?: (id: string) => void
  onOpenFolder?: () => void
  onOpenDev: () => void
  onOpenExternal?: (kind: "terminal" | "files" | "copy") => void
  onToggleScript: (scriptId: string) => void
  onAddScript: () => void
  /** Left out where nothing can start a repository: the empty state then shows no button. */
  onInitGit?: () => void
  /** Under the git status: its actions, where the screen has them. */
  git?: React.ReactNode
  /** Sections not drawn. */
  hidden?: WorkspaceSection[]
  /** Controls beside the card's name. */
  actions?: React.ReactNode
  /** More sections, drawn after Git, in order. */
  children?: React.ReactNode
  className?: string
}) {
  const shows = (id: WorkspaceSection) => !hidden.includes(id)
  const running = shows("tasks") ? tasks.filter((t) => t.status === "running") : []
  return (
    <Panel
      data-slot="workspace-panel"
      title="Workspace"
      actions={actions}
      onClose={onClose}
      className={className}
    >
      <div className="flex flex-col gap-3 px-3 pt-1 pb-3">
        {/* Machine / server + folder button */}
        {shows("machine") && (
        <div className="flex items-center justify-between gap-2 rounded-xl border border-border bg-card px-2.5 py-2">
          <div className="flex min-w-0 items-center gap-2">
            <span
              className={cn(
                "size-2 shrink-0 rounded-full",
                serverOnline ? "bg-success" : "bg-muted-foreground/40"
              )}
              aria-hidden="true"
            />
            {server ? <span className="flex min-w-0 text-[12.5px]">{server}</span> : (
            <span className="truncate text-[12.5px] font-medium text-foreground">
              {serverLabel}
            </span>
            )}
          </div>
          <Button
            type="button"
            variant="ghost"
            size="xs"
            data-slot="workspace-folder-btn"
            aria-label={`Open folder ${workspace.folder}`}
            onClick={onOpenFolder}
            disabled={!onOpenFolder}
            className="h-6 max-w-[140px] gap-1 rounded-md px-1.5 font-mono text-[11px] text-muted-foreground hover:bg-accent hover:text-foreground"
          >
            <FolderOpenIcon className="size-3 shrink-0 text-ring" />
            <span className="truncate">{workspace.folder.split("/").pop() || workspace.folder}</span>
          </Button>
        </div>
        )}

        {/* Open in Dev split button + dropdown for other ways to open */}
        {shows("dev") && (
        <div className="flex items-center gap-1">
          <Button
            type="button"
            variant="default"
            size="xs"
            data-slot="workspace-open-dev"
            onClick={onOpenDev}
            className="h-8 flex-1 justify-center gap-1.5 rounded-lg bg-primary text-[12px] font-medium text-primary-foreground hover:bg-primary/90"
          >
            <Code2Icon className="size-3.5" />
            Open in Dev
          </Button>
          {onOpenExternal && (
          <DropdownMenu>
            <DropdownMenuTrigger
              render={
                <Button
                  type="button"
                  variant="outline"
                  size="icon-xs"
                  aria-label="More ways to open workspace"
                  className="size-8 shrink-0 rounded-lg border-border bg-card text-muted-foreground hover:bg-accent hover:text-foreground"
                />
              }
            >
              <ChevronDownIcon className="size-3.5" />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" sideOffset={4} className="w-44">
              <DropdownMenuItem onClick={() => onOpenExternal?.("terminal")}>
                <TerminalIcon className="size-3.5" />
                Open in Terminal
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => onOpenExternal?.("files")}>
                <FolderOpenIcon className="size-3.5" />
                Open in Files
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => onOpenExternal?.("copy")}>
                <CopyIcon className="size-3.5" />
                Copy folder path
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
          )}
        </div>
        )}

        {/* Project scripts */}
        {running.length === 1 && <TaskRow task={running[0]} onStop={onStopTask} />}
        {running.length > 1 && (
          <Collapsible data-slot="workspace-tasks" className="flex flex-col gap-1.5">
            <CollapsibleTrigger className={sectionTrigger}>
              <span className="flex items-center gap-1.5 normal-case tracking-normal text-[12px] text-foreground">
                <StatusGlyph activity="running" />
                {running.length} background tasks
              </span>
              <ChevronDownIcon className="size-3.5 transition-transform [[data-panel-open]>&]:rotate-180" />
            </CollapsibleTrigger>
            <CollapsibleContent className="flex flex-col gap-1">
              {running.map((t) => (
                <TaskRow key={t.id} task={t} onStop={onStopTask} />
              ))}
            </CollapsibleContent>
          </Collapsible>
        )}

        {shows("scripts") && (
        <Collapsible defaultOpen data-slot="workspace-scripts" className="flex flex-col gap-1.5">
          <CollapsibleTrigger className={sectionTrigger}>
            <span>Project scripts · {workspace.scripts.length}</span>
            <ChevronDownIcon className="size-3.5 transition-transform [[data-panel-open]>&]:rotate-180" />
          </CollapsibleTrigger>
          <CollapsibleContent className="flex flex-col gap-1.5">
          <div className="flex flex-col gap-1">
            {workspace.scripts.map((sc) => (
              <div
                key={sc.id}
                data-slot="workspace-script-row"
                className="flex items-center justify-between gap-2 rounded-xl border border-border bg-card px-2.5 py-1.5"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5 text-[12px] font-medium text-foreground">
                    {sc.running && <StatusGlyph activity="running" />}
                    <span className="truncate">{sc.name}</span>
                  </div>
                  <div className="truncate font-mono text-[10.5px] text-muted-foreground">
                    {sc.command}
                  </div>
                </div>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  aria-label={sc.running ? `Stop ${sc.name}` : `Run ${sc.name}`}
                  onClick={() => onToggleScript(sc.id)}
                  className={cn(
                    "size-6 shrink-0 rounded-md",
                    sc.running
                      ? "text-muted-foreground hover:bg-destructive/15 dark:hover:bg-destructive/15 hover:text-destructive focus-visible:text-destructive active:text-destructive"
                      : "text-muted-foreground hover:bg-accent hover:text-foreground"
                  )}
                >
                  {sc.running ? (
                    <SquareIcon className="size-3 fill-current" />
                  ) : (
                    <PlayIcon className="size-3 fill-current" />
                  )}
                </Button>
              </div>
            ))}
          </div>
          <Button
            type="button"
            variant="ghost"
            size="xs"
            data-slot="workspace-add-script"
            onClick={onAddScript}
            className="h-7 w-full justify-start gap-1.5 rounded-lg px-2 text-[12px] text-muted-foreground hover:bg-accent/60 hover:text-foreground"
          >
            <PlusIcon className="size-3.5" />
            Add project script
          </Button>
          </CollapsibleContent>
        </Collapsible>
        )}

        {/* Separator + Git status or Initialize Git */}
        {shows("git") && (
        <div className="border-t border-border pt-2.5">
          {workspace.hasGit ? (
            <div data-slot="workspace-git-status" className="flex flex-col gap-0.5 px-0.5">
              <div className="flex items-center gap-1.5 font-mono text-[12px] font-medium text-foreground">
                <GitBranchIcon className="size-3.5 shrink-0 text-ring" />
                <span className="truncate">{workspace.branch ?? "main"}</span>
              </div>
              <div className="pl-5 text-[11.5px] text-muted-foreground">
                {workspace.status}
              </div>
              {git}
            </div>
          ) : (
            <div data-slot="workspace-git-empty" className="flex items-center justify-between gap-2 px-0.5">
              <span className="text-[11.5px] text-muted-foreground">{workspace.status || "No git repository"}</span>
              {onInitGit && (
              <Button
                type="button"
                variant="outline"
                size="xs"
                data-slot="workspace-init-git"
                onClick={onInitGit}
                className="h-7 rounded-lg border-border bg-card px-2.5 text-[11.5px] text-foreground hover:bg-accent"
              >
                Initialize Git
              </Button>
              )}
            </div>
          )}
        </div>
        )}
        {children}
      </div>
    </Panel>
  )
}
