import * as React from "react"
import { XIcon } from "lucide-react"
import { Button } from "@/components/ui/button"
import { StatusGlyph } from "@/components/ui/status-glyph"
import { cn } from "@/lib/utils"
import { ageOf } from "../helpers.mjs"

// The Workspace card's Workers: the chats this chat started (a sprint's workers), as the old card's Sprint section listed
// them. A row opens its chat; a stopped one can be cleared (archived), as there.
export type WorkerRow = { id: string; title: string; agent: string; state: "running" | "idle" | "stopped" | "needs-review" }

const LABEL: Record<WorkerRow["state"], string> = { running: "Working", "needs-review": "Asked", idle: "Idle", stopped: "Stopped" }

export function WorkersSection({ workers, asks = [], onAsk, onOpen, onClear, className }: {
  workers: WorkerRow[]
  asks?: { id: string; kind: "Approval" | "Question"; text: string; at?: number }[] // Waiting on you, oldest first
  onAsk?: (id: string) => void
  onOpen: (id: string) => void
  onClear?: (id: string) => void
  className?: string
}) {
  if (!workers.length) return null
  const asked = workers.filter((w) => w.state === "needs-review").length
  return (
    <div data-slot="workspace-workers" className={cn("flex flex-col gap-1.5", className)}>
      <div className="flex h-6 items-center justify-between px-0.5 text-xs font-medium uppercase tracking-wider text-muted-foreground">
        <span>Workers · {workers.length}</span>
        {asked > 0 && <span className="normal-case tracking-normal text-foreground">{asked} need you</span>}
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
