// React stays imported though no line names it: a file that needs nothing the page has not loaded gets no preload from Vite,
// so its code is asked for only after the card is drawn and the rows come late.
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
type Mark = { commit?: string; at?: number; result?: string } | null
type Queue = { done: number; total: number; items: { id?: string; text?: string; state: string }[] } | null
/** A sprint worker's review record and work queue (the daemon's list, live-store sprintOf). */
export type WorkerSprint = { task: { item?: string } | null; ready: Mark; verdict: Mark; idleSince: number | null; work: Queue; paused: boolean }
export type WorkerRow = { id: string; title: string; agent: string; state: "running" | "idle" | "stopped" | "needs-review"; sprint?: WorkerSprint }

// The old card's statuses: an ask first, then a paused sprint, then P9's review of the commit
// it reported ready (a verdict on an older commit is not one of this version), then ready, then how the chat stands.
const LABEL = { asked: "Asked", paused: "Paused", passed: "Passed", fix: "Fix", ready: "Ready", stopped: "Stopped", idle: "Idle", working: "Working" }
export function workerStatus(w: WorkerRow): keyof typeof LABEL {
  const k = w.sprint, v = k?.verdict?.commit && k.ready?.commit === k.verdict.commit ? k.verdict : null
  if (w.state === "needs-review") return "asked"
  if (k?.paused && w.state !== "stopped") return "paused"
  if (v) return v.result === "pass" ? "passed" : "fix"
  if (k?.ready) return "ready"
  if (w.state === "stopped") return "stopped"
  return w.state === "running" ? "working" : "idle"
}
// Its line under the name: a queue worker names the first item not yet passed; else the item it was given.
const itemLine = (k?: WorkerSprint) => {
  const q = k?.work?.items
  if (!q?.length) return k?.task?.item || "No item set"
  const next = q.find((i) => i.state !== "passed")
  return "Work Queue · " + (next ? next.text || next.id || "next item" : `all ${q.length} passed`)
}

/** done of total as a ring with the count inside (the sprint page and the card's worker rows). */
export function Ring({ done, total, label, big, small }: { done: number; total: number; label: string; big?: boolean; small?: boolean }) {
  const r = 16, around = 2 * Math.PI * r
  return (
    <span role="img" aria-label={label} className={"relative inline-flex shrink-0 items-center justify-center " + (big ? "size-16" : small ? "size-7" : "size-10")}>
      <svg viewBox="0 0 40 40" className="absolute inset-0 size-full -rotate-90 text-primary" aria-hidden="true">
        <circle cx="20" cy="20" r={r} fill="none" stroke="currentColor" strokeOpacity="0.18" strokeWidth="4" />
        {done > 0 && total > 0 && <circle cx="20" cy="20" r={r} fill="none" stroke="currentColor" strokeWidth="4" strokeLinecap="round" strokeDasharray={`${around * Math.min(1, done / total)} ${around}`} />}
      </svg>
      <b className={"tabular-nums " + (big ? "text-sm" : small ? "text-xs scale-75" : "text-xs")}>{done}/{total}</b>
    </span>
  )
}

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
    <Button variant="ghost" size="xs" data-slot="workspace-workers-clear" onClick={() => onClearAll(stopped, self)}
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
            <Button variant="ghost" size="xs" data-slot="workspace-sprint-view" aria-disabled={!onSprintView || undefined} onClick={() => onSprintView?.()}
              title={onSprintView ? "Open this sprint's Sprint View" : "This chat has no project"}
              className="h-6 px-1.5 text-xs font-normal normal-case tracking-normal text-muted-foreground hover:text-foreground aria-disabled:opacity-50 aria-disabled:hover:text-muted-foreground">Sprint view</Button>
          )}
        </span>
      </div>
      {workers.map((w) => { const st = workerStatus(w), k = w.sprint, total = k?.work?.total ?? (k?.task?.item ? 1 : 0), done = k?.work ? k.work.done : st === "passed" ? 1 : 0
        return (
        <div key={w.id} data-key={w.id} data-slot="workspace-worker-row" data-state={w.state} data-status={st} className="flex items-center gap-1">
          <Button variant="ghost" size="sm" title={`Open ${w.title}`} onClick={() => onOpen(w.id)}
            className="h-auto min-h-8 min-w-0 flex-1 justify-start gap-1.5 rounded-lg border border-border bg-card px-2.5 py-1 text-xs font-normal">
            {k ? <Ring small done={done} total={total || 1} label={`${done} of ${total || 1} items merged`} /> : w.state === "running" ? <StatusGlyph activity="running" /> : null}
            <span className="flex min-w-0 flex-col items-start">
              <span className="max-w-full truncate font-medium text-foreground">{w.title}</span>
              {k && <span data-slot="workspace-worker-item" className="max-w-full truncate text-muted-foreground">{itemLine(k)}</span>}
            </span>
            <span className="ml-auto shrink-0 text-xs text-muted-foreground">{w.agent} · {LABEL[st]}</span>
          </Button>
          {w.state === "stopped" && onClear && (
            <Button variant="ghost" size="icon-xs" aria-label={`Clear ${w.title}`} title="Clear from the card (archives the chat)"
              onClick={() => onClear(w.id)} className="size-6 shrink-0 text-muted-foreground hover:text-foreground">
              <XIcon className="size-3" />
            </Button>
          )}
        </div>
      ) })}
      {clearAll}
      {asks.length > 0 && (
        <div data-slot="workspace-worker-asks" className="mt-1 flex flex-col gap-1">
          <h5 className="px-0.5 text-xs font-medium uppercase tracking-wider text-muted-foreground">Waiting on you</h5>
          {asks.map((a) => (
            <Button key={a.id} variant="ghost" size="sm" title="Go to this ask" onClick={() => onAsk?.(a.id)}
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
