import * as React from "react"
import { XIcon } from "lucide-react"
import { Button } from "@/components/ui/button"
import { StatusGlyph } from "@/components/ui/status-glyph"
import { cn } from "@/lib/utils"
import { ageOf } from "../helpers.mjs"

// The Workspace card's Workers: the chats this chat started (a sprint's workers), as the old card's Sprint section listed
// them. A row opens its chat; a stopped one can be cleared (archived), as there. Sprint view opens the sprint's page; with
// more than one stopped, Clear N stopped archives them all. A closed sprint's lead also clears itself (and with no
// workers left the section stays for that), as the old card's.
export type WorkerRow = { id: string; title: string; agent: string; state: "running" | "idle" | "stopped" | "needs-review" }

const LABEL: Record<WorkerRow["state"], string> = { running: "Working", "needs-review": "Asked", idle: "Idle", stopped: "Stopped" }

export function WorkersSection({ workers, asks = [], onAsk, onOpen, onClear, onClearAll, onSprintView, closed, className }: {
  workers: WorkerRow[]
  asks?: { id: string; kind: "Approval" | "Question"; text: string; at?: number }[] // Waiting on you, oldest first
  onAsk?: (id: string) => void
  onOpen: (id: string) => void
  onClear?: (id: string) => void
  /** Clear N stopped: the stopped workers' ids, and true to clear this (a closed sprint's lead) chat after them: only when no
   *  worker is left after the clear, as the label says. */
  onClearAll?: (ids: string[], self: boolean) => void
  /** Sprint view: the sprint's page. Left out: the button shows off and says why (no project); null: no button (the phone). */
  onSprintView?: (() => void) | null
  /** This chat leads a sprint that was closed. */
  closed?: boolean
  className?: string
}) {
  if (!workers.length && !closed) return null
  const asked = workers.filter((w) => w.state === "needs-review").length
  const stopped = workers.filter((w) => w.state === "stopped").map((w) => w.id)
  // As the old card's: with a closed sprint one stopped worker is enough (or none left, to clear the lead); the lead goes
  // only once no worker is left after the clear.
  const self = !!closed && stopped.length === workers.length
  const clearAll = onClearAll && (closed ? stopped.length > 0 || !workers.length : stopped.length > 1) && (
    <Button type="button" variant="ghost" size="xs" data-slot="workspace-workers-clear" onClick={() => onClearAll(stopped, self)}
      title={`Archive ${workers.length ? "every stopped worker" : "this lead chat"}${self && workers.length ? ", then this lead chat" : ""}${closed ? ": the sprint is closed" : ""}`}
      className="self-start text-xs text-muted-foreground hover:text-foreground">
      {!workers.length ? "Clear this chat" : `Clear ${stopped.length} stopped${self ? " and this chat" : ""}`}
    </Button>
  )
  if (!workers.length) return (
    <div data-slot="workspace-workers" className={cn("flex flex-col gap-1.5", className)}>
      <div className="flex h-6 items-center justify-between px-0.5 text-xs font-medium uppercase tracking-wider text-muted-foreground">
        <span>Sprint</span><span className="normal-case tracking-normal">Closed · no workers left</span>
      </div>
      {clearAll}
    </div>
  )
  return (
    <div data-slot="workspace-workers" className={cn("flex flex-col gap-1.5", className)}>
      <div className="flex h-6 items-center justify-between px-0.5 text-xs font-medium uppercase tracking-wider text-muted-foreground">
        <span>Workers · {workers.length}</span>
        <span className="flex items-center gap-2">
          {asked > 0 && <span className="normal-case tracking-normal text-foreground">{asked} need you</span>}
          {onSprintView !== null && (
            <Button type="button" variant="ghost" size="xs" data-slot="workspace-sprint-view" aria-disabled={!onSprintView || undefined} onClick={() => onSprintView?.()}
              title={onSprintView ? "Open this sprint's Sprint View" : "This chat has no project"}
              className="h-6 px-1.5 text-xs font-normal normal-case tracking-normal text-muted-foreground hover:text-foreground aria-disabled:opacity-50 aria-disabled:hover:text-muted-foreground">Sprint view</Button>
          )}
        </span>
      </div>
      {workers.map((w) => (
        <div key={w.id} data-key={w.id} data-slot="workspace-worker-row" data-state={w.state} className="flex items-center gap-1">
          <Button type="button" variant="ghost" size="sm" title={`Open ${w.title}`} onClick={() => onOpen(w.id)}
            className="h-8 min-w-0 flex-1 justify-start gap-1.5 rounded-lg border border-border bg-card px-2.5 text-xs font-normal">
            {w.state === "running" ? <StatusGlyph activity="running" /> : null}
            <span className="truncate font-medium text-foreground">{w.title}</span>
            <span className="ml-auto shrink-0 text-xs text-muted-foreground">{w.agent} · {LABEL[w.state]}</span>
          </Button>
          {w.state === "stopped" && onClear && (
            <Button type="button" variant="ghost" size="icon-xs" aria-label={`Clear ${w.title}`} title="Clear from the card (archives the chat)"
              onClick={() => onClear(w.id)} className="size-6 shrink-0 text-muted-foreground hover:text-foreground">
              <XIcon className="size-3" />
            </Button>
          )}
        </div>
      ))}
      {clearAll}
      {asks.length > 0 && (
        <div data-slot="workspace-worker-asks" className="mt-1 flex flex-col gap-1">
          <h5 className="px-0.5 text-xs font-medium uppercase tracking-wider text-muted-foreground">Waiting on you</h5>
          {asks.map((a) => (
            <Button key={a.id} type="button" variant="ghost" size="sm" title="Go to this ask" onClick={() => onAsk?.(a.id)}
              className="h-8 min-w-0 justify-start gap-1.5 rounded-lg border border-border bg-card px-2.5 text-xs font-normal">
              <span className={cn("shrink-0 font-medium", a.kind === "Approval" ? "text-warning" : "text-foreground")}>{a.kind}</span>
              <span className="truncate text-foreground">{a.text}</span>
              {a.at && <span className="ml-auto shrink-0 text-muted-foreground">waited {ageOf(a.at)}</span>}
            </Button>
          ))}
        </div>
      )}
    </div>
  )
}
